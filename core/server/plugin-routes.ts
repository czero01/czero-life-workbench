import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { MemberAccountManager } from '../member/index.js';
import {
  PLUGIN_HTTP_API_VERSION_HEADER,
  PLUGIN_HTTP_CONTRACT_VERSION,
  type PluginManager
} from '../plugins/index.js';
import {
  type PluginAccessTier,
  SpaceOperationError,
  isMemberPluginId,
  resolvePluginAccessTier,
  safeIdSchema
} from '../schema/index.js';
import type { UpdaterManager } from '../updater/index.js';
import {
  MAX_IMPORT_BODY_BYTES,
  assertLocalOrLanRequest,
  assertLoopbackRequest,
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
  memberAccountManager?: MemberAccountManager;
  updaterManager?: UpdaterManager;
  ensureInitializedSpace: () => Promise<void>;
  broadcastWorkbenchUpdate: (reason: string, relPath?: string | null) => void;
  broadcastEvent: (eventName: string, payload: unknown) => void;
  onPluginUpdated?: (pluginId: string, enabled: boolean) => void | Promise<void>;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  proxyFetch?: typeof fetch;
}

async function resolveEffectiveMemberTier(
  pluginId: string,
  manifestTier: PluginAccessTier,
  updaterManager?: UpdaterManager
): Promise<PluginAccessTier> {
  if (!isMemberPluginId(pluginId)) return 'free';
  if (updaterManager) {
    try {
      const snap = await updaterManager.getStatus();
      const remote = snap.memberCatalogPlugins?.find((p) => p.id === pluginId);
      if (remote && (remote.accessTier === 'trial_or_paid' || remote.accessTier === 'paid_only')) {
        return remote.accessTier;
      }
    } catch {
      // fallback to manifest tier
    }
  }
  return manifestTier === 'trial_or_paid' ? 'trial_or_paid' : 'paid_only';
}

async function assertMemberPluginEntitledForAction(
  ctx: PluginRouteContext,
  pluginId: string
): Promise<boolean> {
  if (!isMemberPluginId(pluginId) || !ctx.memberAccountManager) {
    return true;
  }
  const targetPlugin = await ctx.pluginManager.getPlugin(pluginId);
  if (!targetPlugin) {
    return true;
  }
  const tier = await resolveEffectiveMemberTier(
    pluginId,
    resolvePluginAccessTier(targetPlugin.manifest),
    ctx.updaterManager
  );
  const ent = await ctx.memberAccountManager.evaluatePluginEntitlement(pluginId, tier);
  if (!ent.allowed) {
    sendError(
      ctx.res,
      ent.reasonCode === 'LOGIN_REQUIRED' ? 401 : 403,
      'MEMBERSHIP_READ_ONLY',
      ent.message
    );
    return false;
  }
  return true;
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

function setPluginApiVersionHeader(res: ServerResponse): void {
  res.setHeader(PLUGIN_HTTP_API_VERSION_HEADER, PLUGIN_HTTP_CONTRACT_VERSION);
}

function applyLoopbackCorsIfAllowed(
  req: IncomingMessage,
  res: ServerResponse
): void {
  setPluginApiVersionHeader(res);
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !origin.trim()) return;
  try {
    const parsed = new URL(origin);
    if (isLoopbackHostname(parsed.hostname)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, X-CZero-Plugin-Token, X-CZero-Filename, X-CZero-Data-Type, X-CZero-External-Id, X-CZero-Ttl-Hours'
      );
      res.setHeader(
        'Access-Control-Expose-Headers',
        `${PLUGIN_HTTP_API_VERSION_HEADER}, Content-Disposition, Content-Range, Accept-Ranges`
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, DELETE, OPTIONS');
    }
  } catch {
    // ignore invalid Origin
  }
}

function parseOptionalIntParam(raw: string | null): number | undefined {
  if (!raw || !raw.trim()) return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num)) return undefined;
  return Math.trunc(num);
}

function parseListParam(
  searchParams: URLSearchParams,
  pluralKey: string,
  singularKey: string
): string[] | undefined {
  const values: string[] = [];
  for (const raw of [...searchParams.getAll(pluralKey), ...searchParams.getAll(singularKey)]) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (trimmed) values.push(trimmed);
    }
  }
  return values.length > 0 ? Array.from(new Set(values)) : undefined;
}

function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function safeDownloadHeaderFilename(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(fileName);
  return `attachment; filename="${ascii || 'media.bin'}"; filename*=UTF-8''${encoded}`;
}

async function pipeFileStreamToResponse(
  res: ServerResponse,
  filePath: string,
  range?: { start: number; end: number }
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const stream = range
      ? fsSync.createReadStream(filePath, { start: range.start, end: range.end })
      : fsSync.createReadStream(filePath);
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (err) {
        stream.destroy();
        reject(err);
      } else {
        resolve();
      }
    };
    stream.on('error', (err) => finish(err instanceof Error ? err : new Error(String(err))));
    res.on('finish', () => finish());
    res.on('close', () => {
      if (!res.writableEnded) {
        stream.destroy();
      }
      finish();
    });
    stream.pipe(res);
  });
}

async function streamMediaFileResponse(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  mimeType: string,
  fileName: string,
  method: string
): Promise<void> {
  const stat = await fs.stat(filePath);
  const totalSize = stat.size;
  const commonHeaders: Record<string, string | number> = {
    [PLUGIN_HTTP_API_VERSION_HEADER]: PLUGIN_HTTP_CONTRACT_VERSION,
    'Content-Type': mimeType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': safeDownloadHeaderFilename(fileName)
  };

  const rangeHeader = req.headers.range;
  if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      res.writeHead(416, {
        ...commonHeaders,
        'Content-Range': `bytes */${totalSize}`
      });
      res.end();
      return;
    }
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(totalSize - 1, Number(match[2])) : totalSize - 1;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end < start ||
      start >= totalSize
    ) {
      res.writeHead(416, {
        ...commonHeaders,
        'Content-Range': `bytes */${totalSize}`
      });
      res.end();
      return;
    }
    const chunkLen = end - start + 1;
    res.writeHead(206, {
      ...commonHeaders,
      'Content-Range': `bytes ${start}-${end}/${totalSize}`,
      'Content-Length': chunkLen
    });
    if (method === 'HEAD') {
      res.end();
      return;
    }
    await pipeFileStreamToResponse(res, filePath, { start, end });
    return;
  }

  res.writeHead(200, {
    ...commonHeaders,
    'Content-Length': totalSize
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  await pipeFileStreamToResponse(res, filePath);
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
    await ctx.onPluginUpdated?.(pluginId, outcome.plugin.enabled);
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
    setPluginApiVersionHeader(res);
    const health = await pluginManager.checkHealth(pluginId);
    sendJson(res, 200, health);
    return true;
  }

  // POST /api/plugins/:id/wake (strictly loopback-only + anti-CSRF; wakes local service only when offline & port idle)
  if (method === 'POST' && tail === 'wake') {
    const access = assertLoopbackRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }
    if (!(await assertMemberPluginEntitledForAction(ctx, pluginId))) {
      return true;
    }
    const outcome = await pluginManager.wakeService(pluginId);
    if (outcome.woken) {
      broadcastEvent('plugin-updated', {
        reason: 'woken',
        pluginId,
        timestamp: outcome.checkedAt
      });
    }
    sendJson(res, 200, outcome);
    return true;
  }

  // POST /api/plugins/:id/restart (strictly loopback-only + anti-CSRF; local-script loopback plugins only)
  if (method === 'POST' && tail === 'restart') {
    const access = assertLoopbackRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }
    if (!(await assertMemberPluginEntitledForAction(ctx, pluginId))) {
      return true;
    }
    const outcome = await pluginManager.restartService(pluginId);
    broadcastEvent('plugin-updated', {
      reason: 'restarted',
      pluginId,
      timestamp: outcome.restartedAt
    });
    sendJson(res, 200, outcome);
    return true;
  }

  // OPTIONS / GET /api/plugins/:id/capabilities (Plugin HTTP Contract v1 capability probe)
  if (tail === 'capabilities') {
    applyLoopbackCorsIfAllowed(req, res);
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return true;
    }
    if (method === 'GET') {
      const token = extractIngestToken(req);
      const outcome = await pluginManager.getCapabilities(pluginId, token);
      sendJson(res, 200, outcome);
      return true;
    }
  }

  // Kernel Plugin Notification routes (capability: notifications:send):
  // - POST   /api/plugins/:id/notify              (immediate or delayed via delayMs + scheduleId)
  // - GET    /api/plugins/:id/notify              (list active scheduled timers owned by this plugin)
  // - DELETE /api/plugins/:id/notify/:scheduleId  (cancel scheduled notification timer)
  if (tail === 'notify' || tail.startsWith('notify/')) {
    applyLoopbackCorsIfAllowed(req, res);
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return true;
    }
    const token = extractIngestToken(req);
    const localAccess = assertLocalOrLanRequest(req, { resolveRemoteAddress });
    const auth = {
      token,
      trustedFirstPartyLocal: localAccess.ok
    };

    if (tail === 'notify' && method === 'POST') {
      const body = await readJsonBody(req);
      const outcome = await pluginManager.sendPluginNotification(pluginId, auth, body);
      sendJson(res, 200, outcome);
      return true;
    }

    if (tail === 'notify' && method === 'GET') {
      const outcome = await pluginManager.listPluginScheduledNotifications(pluginId, auth);
      sendJson(res, 200, outcome);
      return true;
    }

    if (tail.startsWith('notify/') && method === 'DELETE') {
      const scheduleId = safeDecodeSegment(tail.slice('notify/'.length));
      const outcome = await pluginManager.cancelPluginNotification(pluginId, auth, scheduleId);
      sendJson(res, 200, outcome);
      return true;
    }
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
      if (!(await assertMemberPluginEntitledForAction(ctx, pluginId))) {
        return true;
      }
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

  // Local-only Media Asset Store routes (never synced to Feishu):
  // - POST   /api/plugins/:id/media                   (streaming upload, media:write:self)
  // - GET    /api/plugins/:id/media                   (list own assets)
  // - DELETE /api/plugins/:id/media/:assetId          (delete own asset)
  // - GET/HEAD /api/plugins/:id/media/:ownerId/:assetId (scoped streaming read with Range)
  if (tail === 'media' || tail.startsWith('media/')) {
    applyLoopbackCorsIfAllowed(req, res);
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return true;
    }
    const token = extractIngestToken(req);

    if (tail === 'media' && method === 'POST') {
      const headerFilename = req.headers['x-czero-filename'];
      const rawFileName =
        typeof headerFilename === 'string' && headerFilename.trim()
          ? safeDecodeSegment(headerFilename.trim())
          : (searchParams.get('filename') ?? undefined);
      const rawDataType =
        (typeof req.headers['x-czero-data-type'] === 'string'
          ? req.headers['x-czero-data-type']
          : undefined) ??
        searchParams.get('dataType') ??
        undefined;
      const rawExternalId =
        (typeof req.headers['x-czero-external-id'] === 'string'
          ? req.headers['x-czero-external-id']
          : undefined) ??
        searchParams.get('externalId') ??
        undefined;
      const rawTtl =
        (typeof req.headers['x-czero-ttl-hours'] === 'string'
          ? req.headers['x-czero-ttl-hours']
          : undefined) ??
        searchParams.get('ttlHours') ??
        undefined;
      const ttlHours = rawTtl !== undefined ? Number(rawTtl) : undefined;
      const mimeType =
        typeof req.headers['content-type'] === 'string'
          ? req.headers['content-type']
          : undefined;

      const outcome = await pluginManager.uploadMediaFromStream(pluginId, token, req, {
        fileName: rawFileName,
        mimeType,
        dataType: rawDataType,
        externalId: rawExternalId,
        ttlHours: ttlHours !== undefined && Number.isFinite(ttlHours) ? ttlHours : undefined
      });
      sendJson(res, outcome.deduplicated ? 200 : 201, outcome);
      return true;
    }

    if (tail === 'media' && method === 'GET') {
      const limit = parseOptionalIntParam(searchParams.get('limit'));
      const outcome = await pluginManager.listOwnMedia(pluginId, token, { limit });
      sendJson(res, 200, outcome);
      return true;
    }

    const mediaTail = tail.slice('media/'.length);
    const mediaSegs = mediaTail.split('/').filter(Boolean);
    if (mediaSegs.length === 1 && method === 'DELETE') {
      const assetId = safeDecodeSegment(mediaSegs[0]);
      const outcome = await pluginManager.deleteOwnMedia(pluginId, token, assetId);
      sendJson(res, 200, outcome);
      return true;
    }

    if (mediaSegs.length === 2 && (method === 'GET' || method === 'HEAD')) {
      const ownerPluginId = safeDecodeSegment(mediaSegs[0]);
      const assetId = safeDecodeSegment(mediaSegs[1]);
      const asset = await pluginManager.getMediaForRead(
        pluginId,
        token,
        ownerPluginId,
        assetId
      );
      await streamMediaFileResponse(
        req,
        res,
        asset.filePath,
        asset.meta.mimeType,
        asset.meta.fileName,
        method
      );
      return true;
    }
  }

  // Cross-plugin Event Bus routes (consumer pull + cursor ack):
  // - GET  /api/plugins/:id/bus/events?since=<seq>&limit=50&dataTypes=media.video
  // - POST /api/plugins/:id/bus/ack  { seq }
  if (tail === 'bus/events' || tail === 'bus/ack') {
    applyLoopbackCorsIfAllowed(req, res);
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return true;
    }
    const token = extractIngestToken(req);

    if (tail === 'bus/events' && method === 'GET') {
      const since = parseOptionalIntParam(searchParams.get('since'));
      const cursor = searchParams.get('cursor') ?? undefined;
      const limit = parseOptionalIntParam(searchParams.get('limit'));
      const dataTypes = parseListParam(searchParams, 'dataTypes', 'dataType');
      const outcome = await pluginManager.pullBusEvents(pluginId, token, {
        since,
        cursor,
        limit,
        dataTypes
      });
      sendJson(res, 200, outcome);
      return true;
    }

    if (tail === 'bus/ack' && method === 'POST') {
      const body = await readJsonBody(req);
      const obj =
        body && typeof body === 'object' && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : {};
      const seqOrCursor: number | string =
        typeof obj.cursor === 'string' && obj.cursor.trim().length > 0
          ? obj.cursor
          : Number(obj.seq);
      const outcome = await pluginManager.ackBusCursor(pluginId, token, seqOrCursor);
      sendJson(res, 200, outcome);
      return true;
    }
  }

  // Scoped Plugin KB Read routes (strictly bounded by slots.dataBus.consumes & connectorRefs):
  // - GET /api/plugins/:id/kb/query?connectorIds=...&sourceTypes=...&limit=20&offset=0
  // - GET /api/plugins/:id/kb/docs/:docId?includeContent=true&chunkStart=0&chunkEnd=10
  if (tail === 'kb/query' || tail.startsWith('kb/docs/')) {
    applyLoopbackCorsIfAllowed(req, res);
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return true;
    }
    const token = extractIngestToken(req);

    if (tail === 'kb/query' && method === 'GET') {
      const connectorIds = parseListParam(searchParams, 'connectorIds', 'connectorId');
      const sourceTypes = parseListParam(searchParams, 'sourceTypes', 'sourceType');
      const limit = parseOptionalIntParam(searchParams.get('limit'));
      const offset = parseOptionalIntParam(searchParams.get('offset'));
      const outcome = await pluginManager.queryScopedKbDocs(pluginId, token, {
        connectorIds,
        sourceTypes,
        limit,
        offset
      });
      sendJson(res, 200, outcome);
      return true;
    }

    if (tail.startsWith('kb/docs/') && method === 'GET') {
      const docId = safeDecodeSegment(tail.slice('kb/docs/'.length));
      const includeContentParam = searchParams.get('includeContent');
      const includeContent =
        includeContentParam === null ? true : includeContentParam !== 'false';
      const chunkStart = parseOptionalIntParam(searchParams.get('chunkStart'));
      const chunkEnd = parseOptionalIntParam(searchParams.get('chunkEnd'));
      const chunkRange =
        chunkStart !== undefined && chunkEnd !== undefined
          ? { start: Math.max(0, chunkStart), end: Math.max(0, chunkEnd) }
          : undefined;
      const outcome = await pluginManager.readScopedKbDoc(pluginId, token, docId, {
        includeContent,
        chunkRange
      });
      sendJson(res, 200, outcome);
      return true;
    }
  }

  // Host-mediated bridge endpoints for sandboxed `local-bundle` iframes (loopback/LAN only).
  // Allows the workbench host UI to fulfill scoped `postMessage` requests WITHOUT exposing
  // any plugin token or relaxing `sandbox="allow-scripts"` on the opaque-origin iframe.
  if (tail.startsWith('bridge/')) {
    const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }
    setPluginApiVersionHeader(res);
    const bridgeTail = tail.slice('bridge/'.length);

    if (bridgeTail === 'bus/events' && method === 'GET') {
      const since = parseOptionalIntParam(searchParams.get('since'));
      const cursor = searchParams.get('cursor') ?? undefined;
      const limit = parseOptionalIntParam(searchParams.get('limit'));
      const dataTypes = parseListParam(searchParams, 'dataTypes', 'dataType');
      const outcome = await pluginManager.pullBridgeBusEvents(pluginId, {
        since,
        cursor,
        limit,
        dataTypes
      });
      sendJson(res, 200, outcome);
      return true;
    }

    if (bridgeTail === 'bus/ack' && method === 'POST') {
      const body = await readJsonBody(req);
      const obj =
        body && typeof body === 'object' && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : {};
      const seqOrCursor: number | string =
        typeof obj.cursor === 'string' && obj.cursor.trim().length > 0
          ? obj.cursor
          : Number(obj.seq);
      const outcome = await pluginManager.ackBridgeBusCursor(pluginId, seqOrCursor);
      sendJson(res, 200, outcome);
      return true;
    }

    if (bridgeTail === 'kb/query' && method === 'GET') {
      const connectorIds = parseListParam(searchParams, 'connectorIds', 'connectorId');
      const sourceTypes = parseListParam(searchParams, 'sourceTypes', 'sourceType');
      const limit = parseOptionalIntParam(searchParams.get('limit'));
      const offset = parseOptionalIntParam(searchParams.get('offset'));
      const outcome = await pluginManager.queryBridgeKbDocs(pluginId, {
        connectorIds,
        sourceTypes,
        limit,
        offset
      });
      sendJson(res, 200, outcome);
      return true;
    }

    if (bridgeTail.startsWith('kb/docs/') && method === 'GET') {
      const docId = safeDecodeSegment(bridgeTail.slice('kb/docs/'.length));
      const includeContentParam = searchParams.get('includeContent');
      const includeContent =
        includeContentParam === null ? true : includeContentParam !== 'false';
      const chunkStart = parseOptionalIntParam(searchParams.get('chunkStart'));
      const chunkEnd = parseOptionalIntParam(searchParams.get('chunkEnd'));
      const chunkRange =
        chunkStart !== undefined && chunkEnd !== undefined
          ? { start: Math.max(0, chunkStart), end: Math.max(0, chunkEnd) }
          : undefined;
      const outcome = await pluginManager.readBridgeKbDoc(pluginId, docId, {
        includeContent,
        chunkRange
      });
      sendJson(res, 200, outcome);
      return true;
    }

    if (bridgeTail === 'member/status' && method === 'GET') {
      const targetPlugin = await pluginManager.getPlugin(pluginId);
      if (!targetPlugin) {
        sendError(res, 404, 'UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`);
        return true;
      }
      const isMember = isMemberPluginId(pluginId);
      const tier = isMember
        ? await resolveEffectiveMemberTier(
            pluginId,
            resolvePluginAccessTier(targetPlugin.manifest),
            ctx.updaterManager
          )
        : 'free';
      if (!isMember || !ctx.memberAccountManager) {
        sendJson(res, 200, {
          ok: true,
          isMemberPlugin: isMember,
          accessTier: tier,
          entitled: !isMember,
          readOnly: isMember,
          reasonCode: isMember ? 'LOGIN_REQUIRED' : null,
          message: isMember ? '请先登录 C-Zero 会员账号' : '免费插件',
          user: null
        });
        return true;
      }
      const accountStatus = await ctx.memberAccountManager.getStatus({ refresh: false });
      const entitlement = await ctx.memberAccountManager.evaluatePluginEntitlement(pluginId, tier);
      sendJson(res, 200, {
        ok: true,
        isMemberPlugin: true,
        accessTier: tier,
        entitled: entitlement.allowed,
        readOnly: entitlement.readOnly,
        reasonCode: entitlement.reasonCode,
        message: entitlement.message,
        user: accountStatus.user
          ? {
              maskedContact: accountStatus.user.maskedContact,
              isVip: accountStatus.user.isVip,
              isAnnualVip: accountStatus.user.isAnnualVip,
              isTrialVip: accountStatus.user.isTrialVip,
              plan: accountStatus.user.membership?.plan ?? null,
              expiresAt: accountStatus.user.expiresAt
            }
          : null
      });
      return true;
    }

    if (bridgeTail === 'member/cloud' && method === 'POST') {
      if (!isMemberPluginId(pluginId)) {
        sendError(res, 400, 'NOT_A_MEMBER_PLUGIN', '仅会员插件可调用云端会员网关。');
        return true;
      }
      if (!ctx.memberAccountManager) {
        sendError(res, 503, 'MEMBER_SERVICE_UNAVAILABLE', '会员服务暂不可用。');
        return true;
      }
      const targetPlugin = await pluginManager.getPlugin(pluginId);
      if (!targetPlugin || !targetPlugin.enabled) {
        sendError(res, 403, 'PLUGIN_DISABLED', `会员插件 "${pluginId}" 未启用。`);
        return true;
      }
      const tier = await resolveEffectiveMemberTier(
        pluginId,
        resolvePluginAccessTier(targetPlugin.manifest),
        ctx.updaterManager
      );
      const raw = await readJsonBody(req);
      const obj =
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {};
      const actionPath =
        typeof obj.action === 'string'
          ? obj.action
          : typeof obj.path === 'string'
            ? obj.path
            : '';
      const reqMethod = obj.method === 'GET' ? 'GET' : 'POST';
      const query =
        obj.query && typeof obj.query === 'object' && !Array.isArray(obj.query)
          ? (obj.query as Record<string, string>)
          : undefined;
      const body =
        obj.body && typeof obj.body === 'object' && !Array.isArray(obj.body)
          ? (obj.body as Record<string, unknown>)
          : undefined;

      const cloudOutcome = await ctx.memberAccountManager.proxyMemberCloudRequest({
        pluginId,
        accessTier: tier,
        actionPath,
        method: reqMethod,
        query,
        body
      });
      sendJson(res, cloudOutcome.status, cloudOutcome.data);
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
