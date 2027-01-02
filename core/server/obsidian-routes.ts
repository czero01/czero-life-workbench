import fsSync from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  ObsidianConflictError,
  type ObsidianVaultService
} from '../obsidian/index.js';
import {
  MAX_IMPORT_BODY_BYTES,
  assertLocalOrLanRequest,
  assertLoopbackRequest,
  parseOptionalIntQueryParam,
  readJsonBody,
  sendError,
  sendJson
} from './http-utils.js';

function buildSafeContentDisposition(disposition: 'inline' | 'attachment', fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;\r\n]/g, '_') || 'file';
  const encoded = encodeURIComponent(fileName);
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function parseSingleByteRange(
  rangeHeader: string,
  totalSize: number
): { ok: true; start: number; end: number } | { ok: false } {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match || totalSize <= 0) return { ok: false };
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return { ok: false };

  let start: number;
  let end: number;
  if (!rawStart && rawEnd) {
    // Suffix byte range: bytes=-500 -> last 500 bytes
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return { ok: false };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Math.min(totalSize - 1, Number(rawEnd)) : totalSize - 1;
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= totalSize) {
    return { ok: false };
  }
  return { ok: true, start, end };
}

async function pipeObsidianFileStream(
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

const OpenExternalBodySchema = z.object({
  vaultId: z.string().trim().min(1).max(64).optional(),
  path: z.string().trim().min(1).max(1024),
  mode: z.enum(['open', 'reveal']).optional()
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

    // GET /api/obsidian/file
    if (method === 'GET' && pathname === '/api/obsidian/file') {
      const vaultId = searchParams.get('vaultId') ?? undefined;
      const filePath = searchParams.get('path') ?? '';
      if (!filePath) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Missing required query parameter "path".');
        return true;
      }
      const file = await obsidianService.readFileDetail(vaultId, filePath);
      sendJson(res, 200, { ok: true, file });
      return true;
    }

    // POST /api/obsidian/open-external (loopback only!)
    if (method === 'POST' && pathname === '/api/obsidian/open-external') {
      const access = assertLoopbackRequest(req, { resolveRemoteAddress });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return true;
      }
      const body = await readJsonBody(req);
      const parsed = OpenExternalBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message);
        return true;
      }
      const result = await obsidianService.openEntryExternally(parsed.data);
      sendJson(res, 200, result);
      return true;
    }

    // GET /api/obsidian/asset (supports streaming + HTTP Byte-Range 206 for video/audio + ?download=1 + ?transcode=jpeg)
    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/obsidian/asset') {
      const vaultId = searchParams.get('vaultId') ?? undefined;
      const assetPath = searchParams.get('path') ?? undefined;
      const target = searchParams.get('target') ?? undefined;
      const fromPath = searchParams.get('fromPath') ?? undefined;
      const forceDownload =
        searchParams.get('download') === '1' || searchParams.get('download') === 'true';
      const transcode = searchParams.get('transcode')?.trim().toLowerCase();

      if (!assetPath && !target) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Missing "path" or "target" query parameter.');
        return true;
      }

      const asset = await obsidianService.resolveAssetFile({
        vaultId,
        path: assetPath,
        target,
        fromPath
      });

      // Optional macOS sips JPEG preview fallback for HEIC/HEIF/TIFF in Chromium browsers
      if (transcode === 'jpeg' && asset.canTranscodeImageOnDarwin) {
        const jpegBuffer = await obsidianService.transcodeImageToJpegOnDarwin(asset);
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': String(jpegBuffer.byteLength),
          'Cache-Control': 'private, max-age=60',
          'X-Content-Type-Options': 'nosniff',
          'Content-Disposition': buildSafeContentDisposition('inline', `${asset.fileName}.jpg`)
        });
        if (method === 'HEAD') {
          res.end();
        } else {
          res.end(jpegBuffer);
        }
        return true;
      }

      const commonHeaders: Record<string, string | number> = {
        'Content-Type': asset.contentType,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=60',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': buildSafeContentDisposition(
          forceDownload ? 'attachment' : 'inline',
          asset.fileName
        ),
        ...(asset.isSandboxAsset ? { 'Content-Security-Policy': 'sandbox' } : {})
      };

      const rangeHeader = req.headers.range;
      if (typeof rangeHeader === 'string' && rangeHeader.trim().toLowerCase().startsWith('bytes=')) {
        const parsedRange = parseSingleByteRange(rangeHeader, asset.size);
        if (!parsedRange.ok) {
          res.writeHead(416, {
            ...commonHeaders,
            'Content-Range': `bytes */${asset.size}`
          });
          res.end();
          return true;
        }
        const chunkLen = parsedRange.end - parsedRange.start + 1;
        res.writeHead(206, {
          ...commonHeaders,
          'Content-Range': `bytes ${parsedRange.start}-${parsedRange.end}/${asset.size}`,
          'Content-Length': chunkLen
        });
        if (method === 'HEAD') {
          res.end();
          return true;
        }
        await pipeObsidianFileStream(res, asset.absPath, {
          start: parsedRange.start,
          end: parsedRange.end
        });
        return true;
      }

      res.writeHead(200, {
        ...commonHeaders,
        'Content-Length': asset.size
      });
      if (method === 'HEAD') {
        res.end();
        return true;
      }
      await pipeObsidianFileStream(res, asset.absPath);
      return true;
    }

    // POST /api/obsidian/asset
    if (method === 'POST' && pathname === '/api/obsidian/asset') {
      const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return true;
      }
      const body = await readJsonBody(req, 90 * 1024 * 1024);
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
