import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PluginManager } from '../plugins/index.js';
import { SpaceOperationError, safeIdSchema } from '../schema/index.js';
import {
  MAX_IMPORT_BODY_BYTES,
  assertLocalOrLanRequest,
  isLoopbackHostname,
  readJsonBody,
  sendError,
  sendJson
} from './http-utils.js';

export interface PluginRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  pathname: string;
  searchParams: URLSearchParams;
  pluginManager: PluginManager;
  ensureInitializedSpace: () => Promise<void>;
  broadcastWorkbenchUpdate: (reason: string, relPath?: string | null) => void;
  broadcastEvent: (eventName: string, payload: unknown) => void;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  proxyFetch?: typeof fetch;
}

const MAX_PROXY_REQ_BYTES = 10 * 1024 * 1024;
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
  'x-czero-vault-session',
  'x-czero-plugin-token'
]);

const STRIP_UPSTREAM_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-encoding',
  'content-length',
  'x-frame-options'
]);

function extractIngestToken(req: IncomingMessage): string | null {
  const explicit = req.headers['x-czero-plugin-token'];
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    return explicit.trim();
  }
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  return null;
}

function applyLoopbackCorsIfAllowed(
  req: IncomingMessage,
  res: ServerResponse
): void {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !origin.trim()) return;
  try {
    const parsed = new URL(origin);
    if (isLoopbackHostname(parsed.hostname)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, X-CZero-Plugin-Token'
      );
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    }
  } catch {
    // ignore invalid Origin
  }
}

async function readRawRequestBody(
  req: IncomingMessage,
  maxBytes: number
): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        chunks.length = 0;
        fail(
          new SpaceOperationError(
            'PAYLOAD_TOO_LARGE',
            `Proxy request body exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit.`,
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
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

function stripFrameAncestorsFromCsp(csp: string): string {
  return csp
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^frame-ancestors\b/i.test(part))
    .join('; ');
}

export async function handlePluginApiRequest(
  ctx: PluginRouteContext
): Promise<boolean> {
  const {
    req,
    res,
    method,
    pathname,
    searchParams,
    pluginManager,
    ensureInitializedSpace,
    broadcastWorkbenchUpdate,
    broadcastEvent,
    resolveRemoteAddress
  } = ctx;

  if (pathname !== '/api/plugins' && !pathname.startsWith('/api/plugins/')) {
    return false;
  }

  // GET /api/plugins
  if (method === 'GET' && pathname === '/api/plugins') {
    const result = await pluginManager.listPlugins();
    sendJson(res, 200, {
      ok: true,
      plugins: result.plugins,
      warnings: result.warnings
    });
    return true;
  }

  // POST /api/plugins (loopback or private LAN)
  if (method === 'POST' && pathname === '/api/plugins') {
    const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }
    const body = await readJsonBody(req);
    await ensureInitializedSpace();
    const outcome = await pluginManager.registerPlugin(body);
    const nowIso = new Date().toISOString();
    broadcastWorkbenchUpdate('plugin-registered', `plugins/${outcome.plugin.id}`);
    broadcastEvent('plugin-updated', {
      reason: 'registered',
      pluginId: outcome.plugin.id,
      timestamp: nowIso
    });
    sendJson(res, 201, {
      ok: true,
      plugin: outcome.plugin,
      ingestToken: outcome.ingestToken,
      layoutSynced: outcome.layoutSynced
    });
    return true;
  }

  const subPath = pathname.slice('/api/plugins/'.length);
  const slashIdx = subPath.indexOf('/');
  const rawPluginId = slashIdx === -1 ? subPath : subPath.slice(0, slashIdx);
  const tail = slashIdx === -1 ? '' : subPath.slice(slashIdx + 1);

  let pluginId: string;
  try {
    pluginId = decodeURIComponent(rawPluginId);
  } catch {
    sendError(res, 400, 'VALIDATION_ERROR', 'Malformed plugin ID in URL.');
    return true;
  }

  if (!safeIdSchema.safeParse(pluginId).success) {
    sendError(res, 400, 'VALIDATION_ERROR', `Invalid plugin ID "${pluginId}".`);
    return true;
  }

  // GET /api/plugins/:id
  if (method === 'GET' && tail === '') {
    const plugin = await pluginManager.getPlugin(pluginId);
    if (!plugin) {
      sendError(res, 404, 'UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`);
      return true;
    }
    sendJson(res, 200, { ok: true, plugin });
    return true;
  }

  // PATCH /api/plugins/:id (loopback or private LAN)
  if (method === 'PATCH' && tail === '') {
    const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }
    const body = await readJsonBody(req);
    await ensureInitializedSpace();
    const outcome = await pluginManager.updatePlugin(pluginId, body);
    const nowIso = new Date().toISOString();
    broadcastWorkbenchUpdate('plugin-updated', `plugins/${pluginId}`);
    broadcastEvent('plugin-updated', {
      reason: 'updated',
      pluginId,
      enabled: outcome.plugin.enabled,
      timestamp: nowIso
    });
    sendJson(res, 200, {
      ok: true,
      plugin: outcome.plugin,
      layoutSynced: outcome.layoutSynced
    });
    return true;
  }

  // DELETE /api/plugins/:id (loopback or private LAN)
  if (method === 'DELETE' && tail === '') {
    const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }
    const outcome = await pluginManager.unregisterPlugin(pluginId, searchParams.get('source') ?? 'registered');
    const nowIso = new Date().toISOString();
    broadcastWorkbenchUpdate('plugin-unregistered', `plugins/${pluginId}`);
    broadcastEvent('plugin-updated', {
      reason: 'unregistered',
      pluginId,
      timestamp: nowIso
    });
    sendJson(res, 200, outcome);
    return true;
  }

  // POST /api/plugins/:id/token/rotate (loopback or private LAN)
  if (method === 'POST' && tail === 'token/rotate') {
    const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }
    const outcome = await pluginManager.rotateIngestToken(pluginId);
    broadcastEvent('plugin-updated', {
      reason: 'token-rotated',
      pluginId,
      timestamp: new Date().toISOString()
    });
    sendJson(res, 200, {
      ok: true,
      plugin: outcome.plugin,
      ingestToken: outcome.ingestToken
    });
    return true;
  }

  // DELETE /api/plugins/:id/token (loopback or private LAN)
  if (method === 'DELETE' && tail === 'token') {
    const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }
    const outcome = await pluginManager.revokeIngestToken(pluginId);
    broadcastEvent('plugin-updated', {
      reason: 'token-revoked',
      pluginId,
      timestamp: new Date().toISOString()
    });
    sendJson(res, 200, {
      ok: true,
      plugin: outcome.plugin
    });
    return true;
  }

  // GET /api/plugins/:id/health
  if (method === 'GET' && tail === 'health') {
    const health = await pluginManager.checkHealth(pluginId);
    sendJson(res, 200, health);
    return true;
  }

  // OPTIONS / POST /api/plugins/:id/ingest
  if (tail === 'ingest') {
    applyLoopbackCorsIfAllowed(req, res);
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return true;
    }
    if (method === 'POST') {
      const token = extractIngestToken(req);
      const body = await readJsonBody(req, MAX_IMPORT_BODY_BYTES);
      const outcome = await pluginManager.ingest(pluginId, token, body);
      const nowIso = outcome.ingestedAt;
      if (outcome.stats.cardsUpdated > 0) {
        broadcastWorkbenchUpdate('plugin-ingest', `data/${pluginId}`);
      }
      if (outcome.stats.kbAdded > 0 || outcome.stats.kbUpdated > 0) {
        broadcastEvent('kb-updated', {
          reason: 'plugin-ingest',
          pluginId,
          added: outcome.stats.kbAdded,
          updated: outcome.stats.kbUpdated,
          timestamp: nowIso
        });
      }
      broadcastEvent('plugin-updated', {
        reason: 'ingest',
        pluginId,
        stats: outcome.stats,
        timestamp: nowIso
      });
      sendJson(res, 200, outcome);
      return true;
    }
  }

  // GET / HEAD /api/plugins/:id/assets/* (local-bundle static serving)
  if ((method === 'GET' || method === 'HEAD') && (tail === 'assets' || tail.startsWith('assets/'))) {
    const relPath = tail === 'assets' ? '' : tail.slice('assets/'.length);
    const plugin = await pluginManager.getPlugin(pluginId);
    if (!plugin) {
      sendError(res, 404, 'UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`);
      return true;
    }
    if (!plugin.enabled) {
      sendError(res, 403, 'PLUGIN_DISABLED', `Plugin "${pluginId}" is currently disabled.`);
      return true;
    }
    const effectiveRel =
      relPath.trim() ||
      (plugin.effectiveWorkspace?.bundleEntry ?? 'web/index.html');
    const asset = await pluginManager.resolveLocalBundleAsset(pluginId, effectiveRel);
    const bytes = await fs.readFile(asset.filePath);
    res.writeHead(200, {
      'Content-Type': asset.contentType,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "frame-ancestors 'self'"
    });
    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(bytes);
    }
    return true;
  }

  // Opt-in reverse proxy: /api/plugins/:id/proxy/*
  if (tail === 'proxy' || tail.startsWith('proxy/')) {
    const plugin = await pluginManager.getPlugin(pluginId);
    if (!plugin) {
      sendError(res, 404, 'UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`);
      return true;
    }
    const ws = plugin.effectiveWorkspace;
    if (!plugin.enabled || !ws || ws.kind !== 'remote-url' || !ws.url) {
      sendError(
        res,
        400,
        'PROXY_UNAVAILABLE',
        `Plugin "${pluginId}" is not an enabled remote-url plugin.`
      );
      return true;
    }
    if (!ws.useProxy) {
      sendError(
        res,
        403,
        'PROXY_DISABLED',
        `Proxy mode is disabled for plugin "${pluginId}". Enable "useProxy" in plugin settings to use proxy routing.`
      );
      return true;
    }

    const upstreamBase = new URL(ws.url);
    const proxySuffix = tail === 'proxy' ? '' : tail.slice('proxy/'.length);
    const basePath = upstreamBase.pathname.endsWith('/')
      ? upstreamBase.pathname
      : `${upstreamBase.pathname}/`;
    const targetUrl = new URL(proxySuffix, `${upstreamBase.origin}${basePath}`);
    if (targetUrl.origin !== upstreamBase.origin) {
      sendError(
        res,
        403,
        'PROXY_ORIGIN_ESCAPE',
        'Proxy target path escaped the registered plugin origin.'
      );
      return true;
    }
    const queryStr = searchParams.toString();
    if (queryStr) {
      targetUrl.search = queryStr;
    }

    const forwardHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase();
      if (HOP_BY_HOP_HEADERS.has(lower) || v === undefined) continue;
      forwardHeaders[k] = Array.isArray(v) ? v.join(', ') : v;
    }

    const hasBody = method !== 'GET' && method !== 'HEAD';
    const bodyBuf = hasBody
      ? await readRawRequestBody(req, MAX_PROXY_REQ_BYTES)
      : undefined;

    const fetcher = ctx.proxyFetch ?? globalThis.fetch.bind(globalThis);
    let upstreamRes: Response;
    try {
      upstreamRes = await fetcher(targetUrl.toString(), {
        method,
        headers: forwardHeaders,
        ...(bodyBuf && bodyBuf.length > 0 ? { body: new Uint8Array(bodyBuf) } : {}),
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000)
      });
    } catch (err) {
      sendError(
        res,
        502,
        'PROXY_UPSTREAM_ERROR',
        `无法连接到插件外部服务（${upstreamBase.origin}）：${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return true;
    }

    const resHeaders: Record<string, string> = {};
    upstreamRes.headers.forEach((val, key) => {
      const lower = key.toLowerCase();
      if (STRIP_UPSTREAM_RESPONSE_HEADERS.has(lower)) return;
      if (lower === 'content-security-policy') {
        const cleaned = stripFrameAncestorsFromCsp(val);
        if (cleaned) resHeaders[key] = cleaned;
        return;
      }
      if (lower === 'location') {
        try {
          const locUrl = new URL(val, targetUrl);
          if (locUrl.origin === upstreamBase.origin) {
            const rel = locUrl.pathname.replace(/^\/+/, '');
            resHeaders[key] = `/api/plugins/${encodeURIComponent(pluginId)}/proxy/${rel}${locUrl.search}`;
            return;
          }
        } catch {
          // leave untouched
        }
      }
      resHeaders[key] = val;
    });

    const outBuf = Buffer.from(await upstreamRes.arrayBuffer());
    res.writeHead(upstreamRes.status, resHeaders);
    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(outBuf);
    }
    return true;
  }

  return false;
}
