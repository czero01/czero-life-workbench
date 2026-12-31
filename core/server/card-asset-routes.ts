import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { z } from 'zod';
import {
  SecurityError,
  SpaceOperationError,
  isSafeExternalLinkUrl,
  resolveSafeChild
} from '../schema/index.js';
import {
  assertLocalOrLanRequest,
  readJsonBody,
  sendError,
  sendJson
} from './http-utils.js';

export const CARD_ASSET_MAX_BYTES = 8 * 1024 * 1024; // 8 MiB per collection image
export const MAX_CARD_ASSET_UPLOAD_BODY_BYTES = 12 * 1024 * 1024; // base64 + JSON envelope

const SAFE_CARD_ASSET_FILENAME_REGEX =
  /^[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?\.(?:png|jpe?g|webp|gif)$/i;

const MAX_PREVIEW_HTML_BYTES = 512 * 1024;
const MAX_PREVIEW_REDIRECTS = 3;
const PREVIEW_TIMEOUT_MS = 6000;

export type CardAssetImageMime =
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'image/gif';

export type BookmarkDnsLookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

export interface HandleCardAssetRequestOptions {
  req: IncomingMessage;
  res: ServerResponse;
  pathname: string;
  spaceDir: string;
  ensureInitializedSpace: () => Promise<void>;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  bookmarkPreviewFetch?: typeof fetch;
  bookmarkPreviewDnsLookup?: BookmarkDnsLookupFn;
}

const UploadCardAssetBodySchema = z.object({
  filename: z.string().trim().min(1).max(160).optional(),
  contentBase64: z.string().trim().min(1, 'Field "contentBase64" is required.')
});

const BookmarkPreviewBodySchema = z.object({
  url: z
    .string()
    .trim()
    .min(1, '请提供有效的网页链接')
    .max(2048, '链接长度不能超过 2048 个字符')
});

export function detectCardImageMime(buffer: Buffer): CardAssetImageMime | null {
  if (buffer.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP: RIFF....WEBP
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }
  // GIF: GIF87a / GIF89a
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    return 'image/gif';
  }
  return null;
}

function extensionForCardImageMime(mime: CardAssetImageMime): string {
  switch (mime) {
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
  }
}

function stripBase64DataUrlPrefix(raw: string): string {
  const match = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/s.exec(raw.trim());
  return match ? match[1] : raw.trim();
}

function decodeStrictBase64(raw: string): Buffer {
  const cleaned = stripBase64DataUrlPrefix(raw).replace(/\s+/g, '');
  if (!cleaned || cleaned.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    throw new SpaceOperationError(
      'VALIDATION_ERROR',
      'Invalid base64 image payload in "contentBase64".',
      { statusCode: 400 }
    );
  }
  return Buffer.from(cleaned, 'base64');
}

function isInsideDirectory(targetPath: string, containerDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedContainer = path.resolve(containerDir);
  if (resolvedTarget === resolvedContainer) return true;
  const prefix = resolvedContainer.endsWith(path.sep)
    ? resolvedContainer
    : `${resolvedContainer}${path.sep}`;
  return resolvedTarget.startsWith(prefix);
}

async function atomicWriteBuffer(targetPath: string, data: Buffer): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpName = `.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(dir, tmpName);
  try {
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

function isNonPublicIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast / reserved
  return false;
}

export function isNonPublicIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(ip);
  if (version === 4) {
    return isNonPublicIpv4(ip);
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice('::ffff:'.length);
      if (net.isIP(mapped) === 4) return isNonPublicIpv4(mapped);
    }
    // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast)
    const firstHex = ip.split(':')[0] ?? '';
    const firstWord = Number.parseInt(firstHex || '0', 16);
    if (!Number.isFinite(firstWord)) return true;
    if ((firstWord & 0xfe00) === 0xfc00) return true;
    if ((firstWord & 0xffc0) === 0xfe80) return true;
    if ((firstWord & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

async function assertPublicHttpUrl(
  rawUrl: string,
  lookupFn: BookmarkDnsLookupFn
): Promise<URL> {
  if (!isSafeExternalLinkUrl(rawUrl)) {
    throw new SpaceOperationError(
      'VALIDATION_ERROR',
      '仅支持 http:// 或 https:// 外部链接预览。',
      { statusCode: 400 }
    );
  }
  const parsed = new URL(rawUrl.trim());
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new SpaceOperationError(
      'SSRF_BLOCKED',
      '出于安全限制，不允许预览本机或局域网地址。',
      { statusCode: 403 }
    );
  }

  if (net.isIP(host)) {
    if (isNonPublicIpAddress(host)) {
      throw new SpaceOperationError(
        'SSRF_BLOCKED',
        '出于安全限制，不允许预览本机或私网 IP 地址。',
        { statusCode: 403 }
      );
    }
    return parsed;
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await lookupFn(host);
  } catch {
    // DNS failure will be handled gracefully by caller as partial preview
    throw new SpaceOperationError('DNS_FAILED', '域名解析失败', { statusCode: 502 });
  }
  if (!resolved || resolved.length === 0) {
    throw new SpaceOperationError('DNS_FAILED', '域名未解析到有效地址', { statusCode: 502 });
  }
  for (const record of resolved) {
    if (isNonPublicIpAddress(record.address)) {
      throw new SpaceOperationError(
        'SSRF_BLOCKED',
        '出于安全限制，目标域名解析到了私网或本机地址，已拦截预览请求。',
        { statusCode: 403 }
      );
    }
  }
  return parsed;
}

const HTML_ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  middot: '·',
  hellip: '…',
  copy: '©'
};

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return HTML_ENTITY_MAP[lower] ?? match;
  });
}

function cleanText(raw: string | undefined, maxLen: number): string {
  if (!raw) return '';
  return decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function extractMetaTags(html: string): Map<string, string> {
  const map = new Map<string, string>();
  const metaRegex = /<meta\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRegex.exec(html)) !== null) {
    const tag = match[0];
    const attrs = new Map<string, string>();
    const attrRegex = /([a-zA-Z0-9:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRegex.exec(tag)) !== null) {
      const key = attrMatch[1].toLowerCase();
      const value = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '';
      attrs.set(key, value);
    }
    const content = attrs.get('content');
    if (!content) continue;
    const key = (attrs.get('property') ?? attrs.get('name') ?? '').toLowerCase().trim();
    if (key && !map.has(key)) {
      map.set(key, content);
    }
  }
  return map;
}

export function extractHtmlLinkMetadata(html: string, finalUrl: string): {
  title: string;
  description: string;
  siteName: string;
  coverUrl?: string;
} {
  const metas = extractMetaTags(html);
  const titleTagMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const fallbackHost = (() => {
    try {
      return new URL(finalUrl).hostname.replace(/^www\./i, '');
    } catch {
      return '';
    }
  })();

  const title =
    cleanText(metas.get('og:title'), 160) ||
    cleanText(metas.get('twitter:title'), 160) ||
    cleanText(titleTagMatch?.[1], 160) ||
    fallbackHost;

  const description =
    cleanText(metas.get('og:description'), 400) ||
    cleanText(metas.get('twitter:description'), 400) ||
    cleanText(metas.get('description'), 400);

  const siteName =
    cleanText(metas.get('og:site_name'), 80) ||
    fallbackHost;

  const rawCover =
    metas.get('og:image') ||
    metas.get('twitter:image') ||
    metas.get('twitter:image:src');

  let coverUrl: string | undefined;
  if (rawCover) {
    try {
      const resolved = new URL(decodeHtmlEntities(rawCover).trim(), finalUrl).toString();
      if (isSafeExternalLinkUrl(resolved)) {
        coverUrl = resolved;
      }
    } catch {
      // ignore invalid cover URL
    }
  }

  return {
    title,
    description,
    siteName,
    ...(coverUrl ? { coverUrl } : {})
  };
}

async function readResponseTextBounded(
  response: Response,
  maxBytes: number
): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    return text.slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remain = maxBytes - total;
      if (value.byteLength > remain) {
        chunks.push(value.subarray(0, remain));
        total += remain;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf-8');
}

export async function fetchBookmarkPreview(
  rawUrl: string,
  options?: {
    fetchFn?: typeof fetch;
    dnsLookup?: BookmarkDnsLookupFn;
  }
): Promise<{
  ok: true;
  partial?: boolean;
  isImage?: boolean;
  url: string;
  title: string;
  description: string;
  siteName: string;
  coverUrl?: string;
  warning?: string;
}> {
  const fetchFn = options?.fetchFn ?? globalThis.fetch;
  const lookupFn: BookmarkDnsLookupFn =
    options?.dnsLookup ??
    (async (hostname) => await dns.lookup(hostname, { all: true }));

  const fallbackSite = (() => {
    try {
      return new URL(rawUrl.trim()).hostname.replace(/^www\./i, '');
    } catch {
      return '';
    }
  })();

  let currentUrl: URL;
  try {
    currentUrl = await assertPublicHttpUrl(rawUrl, lookupFn);
  } catch (err) {
    if (err instanceof SpaceOperationError && err.code === 'DNS_FAILED') {
      return {
        ok: true,
        partial: true,
        url: rawUrl.trim(),
        title: fallbackSite || rawUrl.trim(),
        description: '',
        siteName: fallbackSite,
        warning: '暂时无法解析该网站域名，已为你保留链接，可手动补充标题。'
      };
    }
    throw err;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PREVIEW_TIMEOUT_MS);

  try {
    let response: Response | null = null;
    for (let hop = 0; hop <= MAX_PREVIEW_REDIRECTS; hop += 1) {
      response = await fetchFn(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (compatible; CZeroLifeOS/2.0; +https://c-zero.site)',
          Accept: 'text/html,application/xhtml+xml,image/*;q=0.8,*/*;q=0.5',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
        }
      });

      if (
        response.status >= 300 &&
        response.status < 400 &&
        hop < MAX_PREVIEW_REDIRECTS
      ) {
        const location = response.headers.get('location');
        if (!location) break;
        const nextUrl = new URL(location, currentUrl).toString();
        currentUrl = await assertPublicHttpUrl(nextUrl, lookupFn);
        continue;
      }
      break;
    }

    const finalUrl = currentUrl.toString();
    const hostLabel = currentUrl.hostname.replace(/^www\./i, '');

    if (!response || !response.ok) {
      return {
        ok: true,
        partial: true,
        url: finalUrl,
        title: hostLabel,
        description: '',
        siteName: hostLabel,
        warning: '目标网站暂未返回预览信息，可手动填写标题和简介。'
      };
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.startsWith('image/')) {
      const pathName = decodeURIComponent(currentUrl.pathname.split('/').pop() || '');
      return {
        ok: true,
        isImage: true,
        url: finalUrl,
        title: pathName || hostLabel,
        description: '',
        siteName: hostLabel,
        coverUrl: finalUrl
      };
    }

    if (
      contentType &&
      !contentType.includes('text/html') &&
      !contentType.includes('application/xhtml')
    ) {
      return {
        ok: true,
        partial: true,
        url: finalUrl,
        title: hostLabel,
        description: '',
        siteName: hostLabel
      };
    }

    const html = await readResponseTextBounded(response, MAX_PREVIEW_HTML_BYTES);
    const meta = extractHtmlLinkMetadata(html, finalUrl);
    return {
      ok: true,
      url: finalUrl,
      ...meta
    };
  } catch (err) {
    if (err instanceof SpaceOperationError && err.code === 'SSRF_BLOCKED') {
      throw err;
    }
    return {
      ok: true,
      partial: true,
      url: currentUrl.toString(),
      title: fallbackSite || currentUrl.hostname.replace(/^www\./i, ''),
      description: '',
      siteName: fallbackSite || currentUrl.hostname.replace(/^www\./i, ''),
      warning: '抓取网页信息超时或被网站限制，已保留网址，可手动补充标题。'
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function handleCardAssetRequest(
  options: HandleCardAssetRequestOptions
): Promise<boolean> {
  const { req, res, pathname, spaceDir } = options;
  const method = (req.method ?? 'GET').toUpperCase();

  // 1. POST /api/bookmarks/preview
  if (pathname === '/api/bookmarks/preview' && method === 'POST') {
    const access = assertLocalOrLanRequest(req, {
      resolveRemoteAddress: options.resolveRemoteAddress
    });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }

    const rawBody = await readJsonBody(req, 16 * 1024);
    const parsed = BookmarkPreviewBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? parsed.error.message);
      return true;
    }

    const preview = await fetchBookmarkPreview(parsed.data.url, {
      fetchFn: options.bookmarkPreviewFetch,
      dnsLookup: options.bookmarkPreviewDnsLookup
    });
    sendJson(res, 200, preview);
    return true;
  }

  // 2. POST /api/card-assets (upload local collection image)
  if (pathname === '/api/card-assets' && method === 'POST') {
    const access = assertLocalOrLanRequest(req, {
      resolveRemoteAddress: options.resolveRemoteAddress
    });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }

    const rawBody = await readJsonBody(req, MAX_CARD_ASSET_UPLOAD_BODY_BYTES);
    const parsed = UploadCardAssetBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }

    const buffer = decodeStrictBase64(parsed.data.contentBase64);
    if (buffer.byteLength === 0) {
      sendError(res, 400, 'VALIDATION_ERROR', '上传的图片内容为空。');
      return true;
    }
    if (buffer.byteLength > CARD_ASSET_MAX_BYTES) {
      sendError(
        res,
        413,
        'PAYLOAD_TOO_LARGE',
        `单张收藏图片不能超过 ${Math.round(CARD_ASSET_MAX_BYTES / (1024 * 1024))} MB。`
      );
      return true;
    }

    const mime = detectCardImageMime(buffer);
    if (!mime) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        '仅支持 PNG、JPEG、WebP 或 GIF 图片格式。'
      );
      return true;
    }

    await options.ensureInitializedSpace();

    const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
    const ext = extensionForCardImageMime(mime);
    const filename = `clip-${hash}.${ext}`;
    const assetsDir = resolveSafeChild(spaceDir, 'assets', 'card-assets');
    const targetPath = resolveSafeChild(assetsDir, filename);

    let deduplicated = false;
    try {
      const existing = await fs.stat(targetPath);
      if (existing.isFile()) {
        deduplicated = true;
      }
    } catch {
      // not present yet
    }

    if (!deduplicated) {
      await atomicWriteBuffer(targetPath, buffer);
    }

    sendJson(res, deduplicated ? 200 : 201, {
      ok: true,
      filename,
      url: `/api/card-assets/${encodeURIComponent(filename)}`,
      mime,
      sizeBytes: buffer.byteLength,
      deduplicated
    });
    return true;
  }

  // 3. GET / HEAD /api/card-assets/:filename
  if (pathname.startsWith('/api/card-assets/')) {
    if (method !== 'GET' && method !== 'HEAD') {
      sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed for /api/card-assets/:filename.');
      return true;
    }

    const rawSegment = pathname.slice('/api/card-assets/'.length);
    if (
      !rawSegment ||
      rawSegment.includes('/') ||
      rawSegment.includes('\\') ||
      !SAFE_CARD_ASSET_FILENAME_REGEX.test(rawSegment)
    ) {
      sendError(res, 400, 'INVALID_CARD_ASSET', 'Invalid card asset filename.');
      return true;
    }

    const assetsDir = resolveSafeChild(spaceDir, 'assets', 'card-assets');
    const candidatePath = resolveSafeChild(assetsDir, rawSegment);

    let realAssetsDir: string;
    let realFilePath: string;
    try {
      realAssetsDir = await fs.realpath(assetsDir);
      realFilePath = await fs.realpath(candidatePath);
    } catch {
      sendError(res, 404, 'ASSET_NOT_FOUND', `Card asset "${rawSegment}" not found.`);
      return true;
    }

    if (!isInsideDirectory(realFilePath, realAssetsDir)) {
      throw new SecurityError(`Card asset "${rawSegment}" escapes assets/card-assets/.`);
    }

    const stat = await fs.stat(realFilePath);
    if (!stat.isFile() || stat.size === 0 || stat.size > CARD_ASSET_MAX_BYTES) {
      sendError(res, 404, 'ASSET_NOT_FOUND', `Card asset "${rawSegment}" is unavailable.`);
      return true;
    }

    const buffer = await fs.readFile(realFilePath);
    const mime = detectCardImageMime(buffer);
    if (!mime) {
      sendError(res, 400, 'INVALID_CARD_ASSET', 'Card asset failed image format verification.');
      return true;
    }

    const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
    const commonHeaders: Record<string, string> = {
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'public, max-age=31536000, immutable',
      ETag: etag
    };

    const ifNoneMatch = req.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string' && ifNoneMatch.trim() === etag) {
      res.writeHead(304, commonHeaders);
      res.end();
      return true;
    }

    res.writeHead(200, {
      ...commonHeaders,
      'Content-Type': mime,
      'Content-Length': String(buffer.byteLength)
    });
    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(buffer);
    }
    return true;
  }

  return false;
}
