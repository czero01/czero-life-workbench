import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  ObsidianConflictError,
  type ObsidianVaultService
} from '../obsidian/index.js';
import {
  MAX_IMPORT_BODY_BYTES,
  assertLocalOrLanRequest,
  parseOptionalIntQueryParam,
  readJsonBody,
  sendError,
  sendJson
} from './http-utils.js';

export interface ObsidianRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  pathname: string;
  searchParams: URLSearchParams;
  obsidianService: ObsidianVaultService;
  broadcastEvent: (eventName: string, payload: unknown) => void;
  broadcastWorkbenchUpdate: (reason: string, relPath?: string | null) => void;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
}

const ConnectVaultBodySchema = z.object({
  path: z.string().trim().min(1).max(1024)
});

const SaveNoteBodySchema = z.object({
  vaultId: z.string().trim().min(1).max(64).optional(),
  path: z.string().trim().min(1).max(1024),
  content: z.string().max(10 * 1024 * 1024),
  expectedSha256: z.string().trim().max(128).optional(),
  force: z.boolean().optional()
});

const CreateNoteBodySchema = z.object({
  vaultId: z.string().trim().min(1).max(64).optional(),
  path: z.string().trim().min(1).max(1024),
  content: z.string().max(10 * 1024 * 1024).optional()
});

const CreateFolderBodySchema = z.object({
  vaultId: z.string().trim().min(1).max(64).optional(),
  path: z.string().trim().min(1).max(1024)
});

const RenameEntryBodySchema = z.object({
  vaultId: z.string().trim().min(1).max(64).optional(),
  oldPath: z.string().trim().min(1).max(1024),
  newPath: z.string().trim().min(1).max(1024),
  updateLinks: z.boolean().optional()
});

const UploadAssetBodySchema = z.object({
  vaultId: z.string().trim().min(1).max(64).optional(),
  fileName: z.string().trim().min(1).max(240),
  base64Data: z.string().min(1),
  fromPath: z.string().trim().max(1024).optional()
});

export async function handleObsidianApiRequest(
  ctx: ObsidianRouteContext
): Promise<boolean> {
  const {
    req,
    res,
    method,
    pathname,
    searchParams,
    obsidianService,
    broadcastEvent,
    broadcastWorkbenchUpdate,
    resolveRemoteAddress
  } = ctx;

  if (pathname !== '/api/obsidian' && !pathname.startsWith('/api/obsidian/')) {
    return false;
  }

  try {
    // GET /api/obsidian/vaults
    if (method === 'GET' && pathname === '/api/obsidian/vaults') {
      const result = await obsidianService.listVaults();
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    // POST /api/obsidian/vaults
    if (method === 'POST' && pathname === '/api/obsidian/vaults') {
      const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return true;
      }
      const body = await readJsonBody(req);
      const parsed = ConnectVaultBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message);
        return true;
      }
      const vault = await obsidianService.connectVaultDirectory(parsed.data.path);
      broadcastEvent('connector-updated', {
        connectorId: 'local-docs',
        reason: 'obsidian-vault-connected',
        timestamp: new Date().toISOString()
      });
      broadcastEvent('obsidian-updated', {
        reason: 'vault-connected',
        vaultId: vault.id,
        timestamp: new Date().toISOString()
      });
      sendJson(res, 201, { ok: true, vault });
      return true;
    }

    // GET /api/obsidian/tree
    if (method === 'GET' && pathname === '/api/obsidian/tree') {
      const vaultId = searchParams.get('vaultId') ?? undefined;
      const forceRefresh = searchParams.get('refresh') === '1' || searchParams.get('refresh') === 'true';
      const result = await obsidianService.getVaultTree(vaultId, { forceRefresh });
      sendJson(res, 200, result);
      return true;
    }

    // GET /api/obsidian/note
    if (method === 'GET' && pathname === '/api/obsidian/note') {
      const vaultId = searchParams.get('vaultId') ?? undefined;
      const notePath = searchParams.get('path') ?? '';
      if (!notePath) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Missing required query parameter "path".');
        return true;
      }
      const note = await obsidianService.readNote(vaultId, notePath);
      sendJson(res, 200, { ok: true, note });
      return true;
    }

    // PUT /api/obsidian/note
    if (method === 'PUT' && pathname === '/api/obsidian/note') {
      const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return true;
      }
      const body = await readJsonBody(req, MAX_IMPORT_BODY_BYTES);
      const parsed = SaveNoteBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message);
        return true;
      }
      const note = await obsidianService.saveNote(parsed.data);
      const nowIso = new Date().toISOString();
      broadcastEvent('obsidian-updated', {
        reason: 'note-saved',
        vaultId: note.vaultId,
        path: note.path,
        timestamp: nowIso
      });
      broadcastEvent('kb-updated', {
        reason: 'obsidian-note-saved',
        connectorId: 'local-docs',
        added: 0,
        updated: 1,
        timestamp: nowIso
      });
      broadcastWorkbenchUpdate('obsidian-note-saved', 'data/core-obsidian/recent-notes.json');
      sendJson(res, 200, { ok: true, note });
      return true;
    }

    // POST /api/obsidian/note
    if (method === 'POST' && pathname === '/api/obsidian/note') {
      const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return true;
      }
      const body = await readJsonBody(req, MAX_IMPORT_BODY_BYTES);
      const parsed = CreateNoteBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message);
        return true;
      }
      const note = await obsidianService.createNote(parsed.data);
      const nowIso = new Date().toISOString();
      broadcastEvent('obsidian-updated', {
        reason: 'note-created',
        vaultId: note.vaultId,
        path: note.path,
        timestamp: nowIso
      });
      broadcastEvent('kb-updated', {
        reason: 'obsidian-note-created',
        connectorId: 'local-docs',
        added: 1,
        updated: 0,
        timestamp: nowIso
      });
      broadcastWorkbenchUpdate('obsidian-note-created', 'data/core-obsidian/recent-notes.json');
      sendJson(res, 201, { ok: true, note });
      return true;
    }

    // POST /api/obsidian/folder
    if (method === 'POST' && pathname === '/api/obsidian/folder') {
      const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return true;
      }
      const body = await readJsonBody(req);
      const parsed = CreateFolderBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message);
        return true;
      }
      const result = await obsidianService.createFolder(parsed.data);
      broadcastEvent('obsidian-updated', {
        reason: 'folder-created',
        vaultId: parsed.data.vaultId,
        path: result.path,
        timestamp: new Date().toISOString()
      });
      sendJson(res, 201, result);
      return true;
    }

    // POST /api/obsidian/rename
    if (method === 'POST' && pathname === '/api/obsidian/rename') {
      const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return true;
      }
      const body = await readJsonBody(req);
      const parsed = RenameEntryBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message);
        return true;
      }
      const result = await obsidianService.renameEntry(parsed.data);
      broadcastEvent('obsidian-updated', {
        reason: 'entry-renamed',
        vaultId: parsed.data.vaultId,
        oldPath: result.oldPath,
        newPath: result.newPath,
        timestamp: new Date().toISOString()
      });
      sendJson(res, 200, result);
      return true;
    }

    // DELETE /api/obsidian/entry
    if (method === 'DELETE' && pathname === '/api/obsidian/entry') {
      const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return true;
      }
      const vaultId = searchParams.get('vaultId') ?? undefined;
      const targetPath = searchParams.get('path') ?? '';
      const permanent = searchParams.get('permanent') === 'true';
      if (!targetPath) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Missing required query parameter "path".');
        return true;
      }
      const result = await obsidianService.deleteEntry({
        vaultId,
        path: targetPath,
        permanent
      });
      broadcastEvent('obsidian-updated', {
        reason: 'entry-deleted',
        vaultId,
        path: result.path,
        timestamp: new Date().toISOString()
      });
      sendJson(res, 200, result);
      return true;
    }

    // GET /api/obsidian/search
    if (method === 'GET' && pathname === '/api/obsidian/search') {
      const vaultId = searchParams.get('vaultId') ?? undefined;
      const query = searchParams.get('q') ?? undefined;
      const tag = searchParams.get('tag') ?? undefined;
      const limit = parseOptionalIntQueryParam(searchParams, 'limit');
      const result = await obsidianService.searchVault({ vaultId, query, tag, limit });
      sendJson(res, 200, result);
      return true;
    }

    // GET /api/obsidian/graph
    if (method === 'GET' && pathname === '/api/obsidian/graph') {
      const vaultId = searchParams.get('vaultId') ?? undefined;
      const focusPath = searchParams.get('focusPath') ?? undefined;
      const depth = parseOptionalIntQueryParam(searchParams, 'depth');
      const result = await obsidianService.buildGraph({ vaultId, focusPath, depth });
      sendJson(res, 200, result);
      return true;
    }

    // GET /api/obsidian/resolve-link
    if (method === 'GET' && pathname === '/api/obsidian/resolve-link') {
      const vaultId = searchParams.get('vaultId') ?? undefined;
      const target = searchParams.get('target') ?? '';
      const fromPath = searchParams.get('fromPath') ?? undefined;
      if (!target) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Missing required query parameter "target".');
        return true;
      }
      const result = await obsidianService.resolveLink({ vaultId, target, fromPath });
      sendJson(res, 200, result);
      return true;
    }

    // GET /api/obsidian/asset
    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/obsidian/asset') {
      const vaultId = searchParams.get('vaultId') ?? undefined;
      const assetPath = searchParams.get('path') ?? undefined;
      const target = searchParams.get('target') ?? undefined;
      const fromPath = searchParams.get('fromPath') ?? undefined;
      if (!assetPath && !target) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Missing "path" or "target" query parameter.');
        return true;
      }
      const asset = await obsidianService.readAsset({
        vaultId,
        path: assetPath,
        target,
        fromPath
      });
      res.writeHead(200, {
        'Content-Type': asset.contentType,
        'Content-Length': String(asset.buffer.byteLength),
        'Cache-Control': 'private, max-age=60',
        'X-Content-Type-Options': 'nosniff',
        ...(asset.isSvg ? { 'Content-Security-Policy': 'sandbox' } : {})
      });
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(asset.buffer);
      }
      return true;
    }

    // POST /api/obsidian/asset
    if (method === 'POST' && pathname === '/api/obsidian/asset') {
      const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return true;
      }
      const body = await readJsonBody(req, 45 * 1024 * 1024);
      const parsed = UploadAssetBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message);
        return true;
      }
      const result = await obsidianService.uploadAsset(parsed.data);
      sendJson(res, 201, result);
      return true;
    }

    return false;
  } catch (err) {
    if (err instanceof ObsidianConflictError) {
      sendJson(res, 409, {
        ok: false,
        error: err.conflict.message,
        ...err.conflict
      });
      return true;
    }
    throw err;
  }
}
