import type { IncomingMessage, ServerResponse } from 'node:http';
import { SpaceOperationError } from '../schema/index.js';

export const MAX_JSON_BODY_BYTES = 1024 * 1024;
export const MAX_IMPORT_BODY_BYTES = 10 * 1024 * 1024;

export function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body, 'utf-8')),
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    Pragma: 'no-cache',
    ...(statusCode === 413 ? { Connection: 'close' } : {})
  });
  res.end(body);
}

export function sendError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>
): void {
  sendJson(res, statusCode, {
    ok: false,
    error: {
      code,
      message,
      ...(extra ?? {})
    }
  });
}

export async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number = MAX_JSON_BODY_BYTES
): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        const limitLabel =
          maxBytes >= 1024 * 1024
            ? `${Math.round(maxBytes / (1024 * 1024))}MB`
            : `${maxBytes}B`;
        chunks.length = 0;
        fail(
          new SpaceOperationError(
            'PAYLOAD_TOO_LARGE',
            `Request body exceeds ${limitLabel} limit.`,
            { statusCode: 413 }
          )
        );
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(
          new SpaceOperationError(
            'INVALID_JSON',
            `Invalid JSON request body: ${err instanceof Error ? err.message : String(err)}`,
            { statusCode: 400 }
          )
        );
      }
    });

    req.on('error', (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

export function isLoopbackRemoteAddress(remoteAddress?: string | null): boolean {
  if (!remoteAddress || typeof remoteAddress !== 'string') {
    return false;
  }
  const normalized = remoteAddress.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  );
}

export function isLoopbackHostname(rawHostname?: string | null): boolean {
  if (!rawHostname || typeof rawHostname !== 'string') {
    return false;
  }
  let normalized = rawHostname.trim().toLowerCase();
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.slice(1, -1);
  }
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  );
}

function stripBracketsAndZone(raw: string): string {
  let normalized = raw.trim().toLowerCase();
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.slice(1, -1);
  }
  const zoneIdx = normalized.indexOf('%');
  if (zoneIdx >= 0) {
    normalized = normalized.slice(0, zoneIdx);
  }
  return normalized;
}

export function isPrivateLanIpv4(rawIpv4?: string | null): boolean {
  if (!rawIpv4 || typeof rawIpv4 !== 'string') return false;
  const parts = rawIpv4.trim().split('.');
  if (parts.length !== 4) return false;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith('0')) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    octets.push(n);
  }
  const [a, b] = octets;
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  return false;
}

export function isPrivateLanRemoteAddress(remoteAddress?: string | null): boolean {
  if (!remoteAddress || typeof remoteAddress !== 'string') {
    return false;
  }
  const normalized = stripBracketsAndZone(remoteAddress);
  if (!normalized) return false;
  if (isPrivateLanIpv4(normalized)) return true;
  if (normalized.startsWith('::ffff:')) {
    return isPrivateLanIpv4(normalized.slice('::ffff:'.length));
  }
  // IPv6 Unique Local Address (fc00::/7) and Link-Local (fe80::/10)
  if (/^f[cd][0-9a-f]{2}:[0-9a-f:]+$/i.test(normalized)) {
    return true;
  }
  if (/^fe[89ab][0-9a-f]:[0-9a-f:]+$/i.test(normalized)) {
    return true;
  }
  return false;
}

export function isLocalOrLanRemoteAddress(remoteAddress?: string | null): boolean {
  return isLoopbackRemoteAddress(remoteAddress) || isPrivateLanRemoteAddress(remoteAddress);
}

const MDNS_LOCAL_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.local$/i;

export function isLocalOrLanHostname(rawHostname?: string | null): boolean {
  if (!rawHostname || typeof rawHostname !== 'string') {
    return false;
  }
  if (isLoopbackHostname(rawHostname)) {
    return true;
  }
  const normalized = stripBracketsAndZone(rawHostname);
  if (!normalized) return false;
  if (isPrivateLanRemoteAddress(normalized)) {
    return true;
  }
  return MDNS_LOCAL_HOSTNAME_RE.test(normalized);
}

export type LoopbackCheckResult =
  | { ok: true }
  | {
      ok: false;
      status: 403;
      code: 'LOOPBACK_ONLY' | 'CROSS_SITE_FORBIDDEN';
      message: string;
    };

export type LocalOrLanCheckResult =
  | { ok: true; isLoopback: boolean; isLan: boolean }
  | {
      ok: false;
      status: 403;
      code: 'LAN_ONLY' | 'CROSS_SITE_FORBIDDEN';
      message: string;
    };

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function parseHostnameFromHostHeader(hostHeader: string): string | null {
  try {
    const parsed = new URL(`http://${hostHeader.trim()}`);
    return parsed.hostname;
  } catch {
    return null;
  }
}

/**
 * Enforces strict loopback-only + anti-CSRF / anti-DNS-rebinding guarantees for
 * host-local endpoints (e.g. `/api/vault/*`, local admin & filesystem routes).
 */
export function assertLoopbackRequest(
  req: IncomingMessage,
  options?: {
    resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  }
): LoopbackCheckResult {
  const remoteAddress = options?.resolveRemoteAddress
    ? options.resolveRemoteAddress(req)
    : req.socket?.remoteAddress;

  if (!isLoopbackRemoteAddress(remoteAddress)) {
    return {
      ok: false,
      status: 403,
      code: 'LOOPBACK_ONLY',
      message:
        '此接口仅允许本机回环访问（127.0.0.1 / ::1），已拒绝来自局域网或外部网络的请求。'
    };
  }

  // If behind a reverse proxy forwarding external clients onto 127.0.0.1, reject non-loopback hops
  const xff = firstHeaderValue(req.headers['x-forwarded-for']);
  if (xff && xff.trim().length > 0) {
    const hops = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (hops.some((hop) => !isLoopbackRemoteAddress(hop))) {
      return {
        ok: false,
        status: 403,
        code: 'LOOPBACK_ONLY',
        message: '检测到非本机代理转发请求，已拒绝访问本机专属接口。'
      };
    }
  }

  const secFetchSite = firstHeaderValue(req.headers['sec-fetch-site'])
    ?.trim()
    .toLowerCase();
  if (secFetchSite === 'cross-site') {
    return {
      ok: false,
      status: 403,
      code: 'CROSS_SITE_FORBIDDEN',
      message: '已拦截跨站请求（Sec-Fetch-Site: cross-site）。'
    };
  }

  const originHeader = firstHeaderValue(req.headers.origin)?.trim();
  if (originHeader) {
    let originHostname: string | null = null;
    try {
      originHostname = new URL(originHeader).hostname;
    } catch {
      originHostname = null;
    }
    if (!originHostname || !isLoopbackHostname(originHostname)) {
      return {
        ok: false,
        status: 403,
        code: 'CROSS_SITE_FORBIDDEN',
        message: '仅允许来自本机回环来源（localhost / 127.0.0.1 / [::1]）的请求。'
      };
    }
  }

  const hostHeader = firstHeaderValue(req.headers.host)?.trim();
  if (hostHeader) {
    const hostHostname = parseHostnameFromHostHeader(hostHeader);
    if (!hostHostname || !isLoopbackHostname(hostHostname)) {
      return {
        ok: false,
        status: 403,
        code: 'LOOPBACK_ONLY',
        message: 'Host 头必须是本机回环地址（localhost / 127.0.0.1 / [::1]）。'
      };
    }
  }

  return { ok: true };
}

/**
 * Allows loopback (127.0.0.1 / ::1) AND trusted private LAN subnets
 * (192.168.0.0/16, 10.0.0.0/8, 172.16.0.0/12, IPv6 ULA/link-local, .local),
 * while strictly rejecting public internet IPs, external proxy hops, and
 * cross-site CSRF / DNS-rebinding requests.
 */
export function assertLocalOrLanRequest(
  req: IncomingMessage,
  options?: {
    resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  }
): LocalOrLanCheckResult {
  const remoteAddress = options?.resolveRemoteAddress
    ? options.resolveRemoteAddress(req)
    : req.socket?.remoteAddress;

  if (!isLocalOrLanRemoteAddress(remoteAddress)) {
    return {
      ok: false,
      status: 403,
      code: 'LAN_ONLY',
      message:
        '此接口仅允许本机或私有局域网访问（127.0.0.1 / 192.168.x.x / 10.x.x.x / 172.16-31.x.x），已拒绝来自公网或外部网络的请求。'
    };
  }

  const xff = firstHeaderValue(req.headers['x-forwarded-for']);
  let xffAllLoopback = true;
  if (xff && xff.trim().length > 0) {
    const hops = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (hops.some((hop) => !isLocalOrLanRemoteAddress(hop))) {
      return {
        ok: false,
        status: 403,
        code: 'LAN_ONLY',
        message: '检测到来自公网或非私有局域网的代理转发请求，已拒绝访问。'
      };
    }
    xffAllLoopback = hops.every((hop) => isLoopbackRemoteAddress(hop));
  }

  const secFetchSite = firstHeaderValue(req.headers['sec-fetch-site'])
    ?.trim()
    .toLowerCase();
  if (secFetchSite === 'cross-site') {
    return {
      ok: false,
      status: 403,
      code: 'CROSS_SITE_FORBIDDEN',
      message: '已拦截跨站请求（Sec-Fetch-Site: cross-site）。'
    };
  }

  const originHeader = firstHeaderValue(req.headers.origin)?.trim();
  let originHostname: string | null = null;
  if (originHeader) {
    try {
      originHostname = new URL(originHeader).hostname;
    } catch {
      originHostname = null;
    }
    if (!originHostname || !isLocalOrLanHostname(originHostname)) {
      return {
        ok: false,
        status: 403,
        code: 'CROSS_SITE_FORBIDDEN',
        message: '仅允许来自本机或私有局域网来源的请求。'
      };
    }
  }

  const hostHeader = firstHeaderValue(req.headers.host)?.trim();
  let hostHostname: string | null = null;
  if (hostHeader) {
    hostHostname = parseHostnameFromHostHeader(hostHeader);
    if (!hostHostname || !isLocalOrLanHostname(hostHostname)) {
      return {
        ok: false,
        status: 403,
        code: 'LAN_ONLY',
        message: 'Host 头必须是本机或私有局域网地址。'
      };
    }
  }

  const isLoopback =
    isLoopbackRemoteAddress(remoteAddress) &&
    xffAllLoopback &&
    (!originHostname || isLoopbackHostname(originHostname)) &&
    (!hostHostname || isLoopbackHostname(hostHostname));

  return {
    ok: true,
    isLoopback,
    isLan: !isLoopback
  };
}

export function parseListQueryParam(
  searchParams: URLSearchParams,
  ...keys: string[]
): string[] | undefined {
  const items: string[] = [];
  for (const key of keys) {
    const values = searchParams.getAll(key);
    for (const raw of values) {
      for (const part of raw.split(',')) {
        const trimmed = part.trim();
        if (trimmed) {
          items.push(trimmed);
        }
      }
    }
  }
  if (items.length === 0) return undefined;
  return Array.from(new Set(items));
}

export function parseOptionalIntQueryParam(
  searchParams: URLSearchParams,
  key: string
): number | undefined {
  const raw = searchParams.get(key);
  if (raw === null || raw.trim() === '') return undefined;
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new SpaceOperationError(
      'VALIDATION_ERROR',
      `Query parameter "${key}" must be an integer.`,
      { statusCode: 400 }
    );
  }
  return Number.parseInt(raw.trim(), 10);
}
