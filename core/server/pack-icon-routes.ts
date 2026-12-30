import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import {
  PACK_ICON_MAX_BYTES,
  type PackIconMimeType,
  PackManifestSchema,
  PluginManifestSchema,
  SecurityError,
  SpaceOperationError,
  atomicWriteJson,
  detectImageMimeFromMagicBytes,
  extensionForImageMime,
  normalizePackIconAssetName,
  resolveSafeChild,
  safeIdSchema,
  safePackIconAssetSchema,
  validatePackIconAssetBytes,
  withSpaceLock
} from '../schema/index.js';
import {
  isLoopbackRemoteAddress,
  readJsonBody,
  sendError,
  sendJson
} from './http-utils.js';

export const MAX_PACK_ICON_UPLOAD_BODY_BYTES = 4 * 1024 * 1024; // ~2 MiB binary -> ~2.7 MiB base64 + JSON envelope

export interface ValidatedPackIconAssetFile {
  filename: string;
  filePath: string;
  mime: PackIconMimeType;
  sizeBytes: number;
  mtimeMs: number;
  buffer: Buffer;
}

export interface HandlePackIconRequestOptions {
  req: IncomingMessage;
  res: ServerResponse;
  pathname: string;
  spaceDir: string;
  exampleSpaceDir?: string;
  hasInitializedSpace: boolean;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  onPackIconUpdated?: (packId: string, relPath: string) => void;
}

const UploadPackIconBodySchema = z.object({
  filename: z.string().trim().min(1).max(160).optional(),
  contentBase64: z.string().trim().min(1, 'Field "contentBase64" is required.'),
  updateManifest: z.boolean().default(true)
});

function isInsideDirectory(targetPath: string, containerDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedContainer = path.resolve(containerDir);
  if (resolvedTarget === resolvedContainer) {
    return true;
  }
  const prefix = resolvedContainer.endsWith(path.sep)
    ? resolvedContainer
    : `${resolvedContainer}${path.sep}`;
  return resolvedTarget.startsWith(prefix);
}

/**
 * Validates that a pack icon file exists strictly inside `<spaceDir>/assets/pack-icons/`,
 * does not escape via symlinks (`realpath` confinement), is <= 2 MiB, and has raster
 * WebP/PNG/JPEG magic bytes matching its filename extension.
 */
export async function validatePackIconAssetFile(
  spaceDir: string,
  rawFilename: string
): Promise<ValidatedPackIconAssetFile> {
  const nameCheck = safePackIconAssetSchema.safeParse(rawFilename);
  if (!nameCheck.success) {
    throw new SecurityError(
      nameCheck.error.issues[0]?.message ?? 'Invalid pack icon asset filename.'
    );
  }
  const filename = nameCheck.data;
  const assetsDir = resolveSafeChild(spaceDir, 'assets', 'pack-icons');
  const candidatePath = resolveSafeChild(assetsDir, filename);

  let realAssetsDir: string;
  try {
    realAssetsDir = await fs.realpath(assetsDir);
  } catch {
    throw new SpaceOperationError(
      'ASSET_NOT_FOUND',
      `Pack icon asset "${filename}" was not found in my-space/assets/pack-icons/.`,
      {
        statusCode: 404,
        correctionHint: `Save the generated WebP/PNG image to "${path.join(
          assetsDir,
          filename
        )}" first, or omit "iconAsset" to use a curated vector icon.`
      }
    );
  }

  let realFilePath: string;
  try {
    realFilePath = await fs.realpath(candidatePath);
  } catch {
    throw new SpaceOperationError(
      'ASSET_NOT_FOUND',
      `Pack icon asset "${filename}" was not found in my-space/assets/pack-icons/.`,
      {
        statusCode: 404,
        correctionHint: `Save the generated WebP/PNG image to "${candidatePath}" first, or omit "iconAsset" to use a curated vector icon.`
      }
    );
  }

  if (!isInsideDirectory(realFilePath, realAssetsDir)) {
    throw new SecurityError(
      `Pack icon asset "${filename}" resolves outside my-space/assets/pack-icons/.`
    );
  }

  const stat = await fs.stat(realFilePath);
  if (!stat.isFile()) {
    throw new SpaceOperationError(
      'VALIDATION_ERROR',
      `Pack icon asset "${filename}" is not a regular file.`,
      { statusCode: 400 }
    );
  }
  if (stat.size > PACK_ICON_MAX_BYTES) {
    throw new SpaceOperationError(
      'PAYLOAD_TOO_LARGE',
      `Pack icon asset "${filename}" exceeds the ${Math.round(
        PACK_ICON_MAX_BYTES / (1024 * 1024)
      )} MiB limit.`,
      { statusCode: 413 }
    );
  }

  const buffer = await fs.readFile(realFilePath);
  const check = validatePackIconAssetBytes(filename, buffer);
  if (!check.ok) {
    if (check.code === 'SECURITY_ERROR') {
      throw new SecurityError(check.message);
    }
    throw new SpaceOperationError(check.code, check.message, {
      statusCode: check.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400
    });
  }

  return {
    filename: check.filename,
    filePath: realFilePath,
    mime: check.mime,
    sizeBytes: check.sizeBytes,
    mtimeMs: stat.mtimeMs,
    buffer
  };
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

export async function handlePackIconRequest(
  options: HandlePackIconRequestOptions
): Promise<boolean> {
  const { req, res, pathname, spaceDir, exampleSpaceDir, hasInitializedSpace } = options;
  const method = (req.method ?? 'GET').toUpperCase();

  if (!pathname.startsWith('/api/pack-icons/')) {
    return false;
  }

  const rawSegment = pathname.slice('/api/pack-icons/'.length);
  if (!rawSegment || rawSegment.includes('/') || rawSegment.includes('\\')) {
    sendError(res, 400, 'BAD_PATH', 'Invalid pack icon path.');
    return true;
  }

  // 1. GET / HEAD /api/pack-icons/:filename (readable on loopback & LAN for mobile QR view)
  if (method === 'GET' || method === 'HEAD') {
    const nameCheck = safePackIconAssetSchema.safeParse(rawSegment);
    if (!nameCheck.success) {
      sendError(
        res,
        400,
        'INVALID_ICON_ASSET',
        nameCheck.error.issues[0]?.message ?? 'Invalid pack icon asset filename.'
      );
      return true;
    }
    const filename = nameCheck.data;

    const searchDirs: string[] = [];
    if (hasInitializedSpace) {
      searchDirs.push(spaceDir);
    } else {
      if (fsSync.existsSync(path.join(spaceDir, 'assets', 'pack-icons', filename))) {
        searchDirs.push(spaceDir);
      }
      if (exampleSpaceDir) {
        searchDirs.push(exampleSpaceDir);
      }
      if (searchDirs.length === 0) {
        searchDirs.push(spaceDir);
      }
    }

    let validated: ValidatedPackIconAssetFile | null = null;
    for (const dir of searchDirs) {
      try {
        validated = await validatePackIconAssetFile(dir, filename);
        break;
      } catch (err) {
        if (err instanceof SpaceOperationError && err.code === 'ASSET_NOT_FOUND') {
          continue;
        }
        throw err;
      }
    }

    if (!validated) {
      sendError(res, 404, 'ASSET_NOT_FOUND', `Pack icon "${filename}" not found.`);
      return true;
    }

    const etag = `W/"${validated.sizeBytes.toString(16)}-${Math.trunc(validated.mtimeMs).toString(16)}"`;
    const headers: Record<string, string> = {
      'Content-Type': validated.mime,
      'Content-Length': String(validated.sizeBytes),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'public, max-age=60, must-revalidate',
      ETag: etag
    };

    const ifNoneMatch = req.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string' && ifNoneMatch.trim() === etag) {
      res.writeHead(304, {
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cache-Control': 'public, max-age=60, must-revalidate',
        ETag: etag
      });
      res.end();
      return true;
    }

    res.writeHead(200, headers);
    if (method === 'HEAD') {
      res.end();
    } else {
      res.end(validated.buffer);
    }
    return true;
  }

  // 2. POST /api/pack-icons/:packId (strictly loopback-only raster upload)
  if (method === 'POST') {
    const remoteAddress = options.resolveRemoteAddress
      ? options.resolveRemoteAddress(req)
      : req.socket?.remoteAddress;
    if (!isLoopbackRemoteAddress(remoteAddress)) {
      sendError(
        res,
        403,
        'LOOPBACK_ONLY',
        'Uploading pack icons is restricted to loopback requests (127.0.0.1 / ::1).'
      );
      return true;
    }

    const secFetchSite = req.headers['sec-fetch-site'];
    if (
      (typeof secFetchSite === 'string' && secFetchSite.toLowerCase() === 'cross-site') ||
      (Array.isArray(secFetchSite) &&
        secFetchSite.some((v) => v.toLowerCase() === 'cross-site'))
    ) {
      sendError(
        res,
        403,
        'CROSS_SITE_FORBIDDEN',
        'Cross-site requests to upload pack icons are forbidden.'
      );
      return true;
    }

    const packIdCheck = safeIdSchema.safeParse(rawSegment);
    if (!packIdCheck.success) {
      sendError(res, 400, 'INVALID_PACK_ID', `Invalid pack ID "${rawSegment}".`);
      return true;
    }
    const packId = packIdCheck.data;

    const rawBody = await readJsonBody(req, MAX_PACK_ICON_UPLOAD_BODY_BYTES);
    const parsedBody = UploadPackIconBodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsedBody.error.message, {
        issues: parsedBody.error.issues
      });
      return true;
    }

    const buffer = decodeStrictBase64(parsedBody.data.contentBase64);
    if (buffer.byteLength === 0) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Uploaded image payload is empty.');
      return true;
    }
    if (buffer.byteLength > PACK_ICON_MAX_BYTES) {
      sendError(
        res,
        413,
        'PAYLOAD_TOO_LARGE',
        `Pack icon exceeds the ${Math.round(PACK_ICON_MAX_BYTES / (1024 * 1024))} MiB limit.`
      );
      return true;
    }

    const detectedMime = detectImageMimeFromMagicBytes(buffer);
    if (!detectedMime) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        'Uploaded file is not a valid WebP, PNG, or JPEG raster image.'
      );
      return true;
    }

    const ext = extensionForImageMime(detectedMime);
    let targetFilename = `${packId}.${ext}`;
    if (parsedBody.data.filename) {
      const candidateName = normalizePackIconAssetName(parsedBody.data.filename);
      const checked = validatePackIconAssetBytes(candidateName, buffer);
      if (!checked.ok) {
        sendError(
          res,
          checked.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400,
          checked.code,
          checked.message
        );
        return true;
      }
      targetFilename = checked.filename;
    } else {
      const checked = validatePackIconAssetBytes(targetFilename, buffer);
      if (!checked.ok) {
        sendError(res, 400, checked.code, checked.message);
        return true;
      }
      targetFilename = checked.filename;
    }

    const outcome = await withSpaceLock(spaceDir, async () => {
      const assetsDir = resolveSafeChild(spaceDir, 'assets', 'pack-icons');
      await fs.mkdir(assetsDir, { recursive: true });
      const targetPath = resolveSafeChild(assetsDir, targetFilename);
      await atomicWriteBuffer(targetPath, buffer);

      let manifestUpdated = false;
      if (parsedBody.data.updateManifest) {
        const pluginManifestPath = resolveSafeChild(
          spaceDir,
          'plugins',
          packId,
          'plugin.json'
        );
        const legacyManifestPath = resolveSafeChild(
          spaceDir,
          'custom-packs',
          `${packId}.json`
        );
        if (fsSync.existsSync(pluginManifestPath)) {
          const rawManifest = await fs.readFile(pluginManifestPath, 'utf-8');
          const parsedManifest = PluginManifestSchema.parse(JSON.parse(rawManifest));
          const updatedManifest = PluginManifestSchema.parse({
            ...parsedManifest,
            iconAsset: targetFilename
          });
          await atomicWriteJson(pluginManifestPath, updatedManifest);
          manifestUpdated = true;
        } else if (fsSync.existsSync(legacyManifestPath)) {
          const rawManifest = await fs.readFile(legacyManifestPath, 'utf-8');
          const parsedManifest = PackManifestSchema.parse(JSON.parse(rawManifest));
          const updatedManifest = PackManifestSchema.parse({
            ...parsedManifest,
            iconAsset: targetFilename
          });
          await atomicWriteJson(legacyManifestPath, updatedManifest);
          manifestUpdated = true;
        }
      }

      return {
        ok: true as const,
        packId,
        iconAsset: targetFilename,
        url: `/api/pack-icons/${encodeURIComponent(targetFilename)}`,
        mime: detectedMime,
        sizeBytes: buffer.byteLength,
        manifestUpdated
      };
    });

    options.onPackIconUpdated?.(packId, path.join('assets', 'pack-icons', outcome.iconAsset));
    sendJson(res, 200, outcome);
    return true;
  }

  sendError(res, 405, 'METHOD_NOT_ALLOWED', `Method ${method} not allowed for ${pathname}.`);
  return true;
}
