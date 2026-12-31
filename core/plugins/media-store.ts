import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { z } from 'zod';
import {
  PLUGIN_MEDIA_REF_PREFIX,
  SecurityError,
  SpaceOperationError,
  parsePluginMediaRef,
  pluginDataTypeSchema,
  resolveSafeChild,
  safeIdSchema,
  withSpaceLock
} from '../schema/index.js';
import { LOCAL_ONLY_MEDIA_DIR_NAME } from '../sync/exclusions.js';

export const PLUGIN_MEDIA_SCHEMA_VERSION = 1 as const;
export const DEFAULT_MAX_PLUGIN_MEDIA_BYTES = 512 * 1024 * 1024; // 512 MiB per asset
export const DEFAULT_MAX_TOTAL_PLUGIN_MEDIA_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB local cache quota

/**
 * Active/executable file extensions rejected from the local media store
 * as defense-in-depth alongside Content-Disposition: attachment + nosniff.
 */
const BLOCKED_MEDIA_EXTENSIONS = new Set<string>([
  '.html',
  '.htm',
  '.xhtml',
  '.svg',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.jsx',
  '.tsx',
  '.sh',
  '.bash',
  '.zsh',
  '.bat',
  '.cmd',
  '.ps1',
  '.exe',
  '.msi',
  '.dll',
  '.so',
  '.dylib',
  '.app',
  '.dmg',
  '.pkg',
  '.scr',
  '.com',
  '.jar'
]);

const MIME_TO_EXT: Record<string, string> = {
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/x-matroska': '.mkv',
  'video/webm': '.webm',
  'video/x-flv': '.flv',
  'video/x-msvideo': '.avi',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/flac': '.flac',
  'audio/aac': '.aac',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'application/pdf': '.pdf',
  'text/vtt': '.vtt',
  'application/x-subrip': '.srt',
  'text/plain': '.txt',
  'application/json': '.json',
  'application/octet-stream': '.bin'
};

const EXT_TO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.flv': 'video/x-flv',
  '.m4v': 'video/mp4',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.vtt': 'text/vtt',
  '.srt': 'application/x-subrip',
  '.ass': 'text/plain; charset=utf-8',
  '.lrc': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream'
};

export const PluginMediaAssetMetaSchema = z
  .object({
    schemaVersion: z.number().int().min(1).default(PLUGIN_MEDIA_SCHEMA_VERSION),
    mediaRef: z.string().min(1),
    pluginId: safeIdSchema,
    assetId: safeIdSchema,
    fileName: z.string().min(1).max(240),
    storedFileName: z.string().min(1).max(160),
    mimeType: z.string().min(1).max(120),
    ext: z.string().min(1).max(24),
    sizeBytes: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    dataType: pluginDataTypeSchema.optional(),
    externalId: z.string().trim().min(1).max(512).optional(),
    localOnly: z.literal(true).default(true),
    createdAt: z.string().min(1),
    expiresAt: z.string().min(1).optional()
  })
  .passthrough();

export type PluginMediaAssetMeta = z.infer<typeof PluginMediaAssetMetaSchema>;

export interface PutPluginMediaOptions {
  fileName?: string;
  mimeType?: string;
  dataType?: string;
  externalId?: string;
  ttlHours?: number;
  maxBytes?: number;
}

export interface PluginMediaStoreOptions {
  spaceDir: string;
  maxBytes?: number;
  maxTotalBytes?: number;
  now?: () => Date;
}

export interface PluginMediaUsageStats {
  totalBytes: number;
  totalFiles: number;
  byPlugin: Record<string, { bytes: number; files: number }>;
}

export interface PluginMediaMaintenanceResult {
  expiredRemoved: number;
  quotaRemoved: number;
  freedBytes: number;
  remainingBytes: number;
}

function normalizeMimeType(raw?: string): string {
  if (!raw || typeof raw !== 'string') return 'application/octet-stream';
  const base = raw.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!base || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(base)) {
    return 'application/octet-stream';
  }
  return base;
}

function sanitizeFileName(raw: string | undefined, fallbackExt: string): string {
  const base = path.posix.basename((raw ?? '').replace(/\\/g, '/').trim());
  const cleaned = base
    .replace(/[\0-\x1f\x7f<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 180)
    .trim();
  if (!cleaned) {
    return `asset${fallbackExt}`;
  }
  return cleaned;
}

function resolveSafeMediaExt(fileName: string | undefined, mimeType: string): string {
  const base = path.posix.basename((fileName ?? '').replace(/\\/g, '/').trim());
  const rawExt = path.posix.extname(base).toLowerCase();
  if (rawExt) {
    if (BLOCKED_MEDIA_EXTENSIONS.has(rawExt)) {
      throw new SpaceOperationError(
        'UNSUPPORTED_MEDIA_TYPE',
        `File extension "${rawExt}" is blocked for security in the local media store.`,
        { statusCode: 400 }
      );
    }
    if (/^\.[a-z0-9]{1,12}$/.test(rawExt)) {
      return rawExt;
    }
  }
  const fromMime = MIME_TO_EXT[mimeType];
  if (fromMime && !BLOCKED_MEDIA_EXTENSIONS.has(fromMime)) {
    return fromMime;
  }
  return '.bin';
}

function isAssetExpired(meta: PluginMediaAssetMeta, nowMs: number): boolean {
  if (!meta.expiresAt) return false;
  const expMs = Date.parse(meta.expiresAt);
  if (Number.isNaN(expMs)) return false;
  return expMs <= nowMs;
}

async function writeJsonAtomic(filePath: string, payload: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.tmp-media-meta-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  );
  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Local-only binary media asset pool (`my-space/media/<pluginId>/`).
 *
 * Strictly isolated from Feishu Cloud Sync, local upgrade snapshots, and Chokidar
 * workbench reload loops. Uses streaming SHA-256 content addressing for constant
 * memory overhead and automatic deduplication.
 */
export class PluginMediaStore {
  private readonly spaceDir: string;
  private readonly defaultMaxBytes: number;
  private readonly defaultMaxTotalBytes: number;
  private readonly now: () => Date;

  constructor(options: PluginMediaStoreOptions) {
    this.spaceDir = path.resolve(options.spaceDir);
    this.defaultMaxBytes = options.maxBytes ?? DEFAULT_MAX_PLUGIN_MEDIA_BYTES;
    this.defaultMaxTotalBytes =
      options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_PLUGIN_MEDIA_BYTES;
    this.now = options.now ?? (() => new Date());
  }

  resolveMediaRootDir(): string {
    return resolveSafeChild(this.spaceDir, LOCAL_ONLY_MEDIA_DIR_NAME);
  }

  resolvePluginMediaDir(pluginId: string): string {
    const validId = safeIdSchema.parse(pluginId);
    return resolveSafeChild(this.spaceDir, LOCAL_ONLY_MEDIA_DIR_NAME, validId);
  }

  async putFromBuffer(
    pluginId: string,
    buffer: Buffer,
    options: PutPluginMediaOptions = {}
  ): Promise<{ asset: PluginMediaAssetMeta; deduplicated: boolean }> {
    return this.putFromStream(pluginId, Readable.from([buffer]), options);
  }

  async putFromStream(
    pluginId: string,
    inputStream: NodeJS.ReadableStream,
    options: PutPluginMediaOptions = {}
  ): Promise<{ asset: PluginMediaAssetMeta; deduplicated: boolean }> {
    const validPluginId = safeIdSchema.parse(pluginId);
    const maxBytes = options.maxBytes ?? this.defaultMaxBytes;

    let validatedDataType: string | undefined;
    if (options.dataType !== undefined && options.dataType.trim().length > 0) {
      const check = pluginDataTypeSchema.safeParse(options.dataType);
      if (!check.success) {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          `Invalid media dataType "${options.dataType}".`,
          { statusCode: 400, issues: check.error.issues }
        );
      }
      validatedDataType = check.data;
    }

    const normalizedMime = normalizeMimeType(options.mimeType);
    const ext = resolveSafeMediaExt(options.fileName, normalizedMime);
    const finalMime =
      normalizedMime !== 'application/octet-stream'
        ? normalizedMime
        : (EXT_TO_MIME[ext] ?? 'application/octet-stream');
    const safeDisplayName = sanitizeFileName(options.fileName, ext);

    const pluginDir = this.resolvePluginMediaDir(validPluginId);
    await fs.mkdir(pluginDir, { recursive: true });

    const tmpName = `.tmp-media-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
    const tmpPath = path.join(pluginDir, tmpName);

    const hash = crypto.createHash('sha256');
    let sizeBytes = 0;

    try {
      await new Promise<void>((resolve, reject) => {
        const writeStream = fsSync.createWriteStream(tmpPath);
        let settled = false;

        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          writeStream.destroy();
          if ('resume' in inputStream && typeof inputStream.resume === 'function') {
            inputStream.resume();
          }
          reject(err);
        };

        inputStream.on('data', (chunk: Buffer | string) => {
          if (settled) return;
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          sizeBytes += buf.length;
          if (sizeBytes > maxBytes) {
            fail(
              new SpaceOperationError(
                'PAYLOAD_TOO_LARGE',
                `Media asset exceeds maximum size limit (${Math.round(
                  maxBytes / (1024 * 1024)
                )} MiB).`,
                { statusCode: 413 }
              )
            );
            return;
          }
          hash.update(buf);
          if (!writeStream.write(buf)) {
            inputStream.pause?.();
          }
        });

        writeStream.on('drain', () => {
          if (!settled) {
            inputStream.resume?.();
          }
        });

        inputStream.on('end', () => {
          if (settled) return;
          writeStream.end();
        });

        inputStream.on('error', (err) => {
          fail(err instanceof Error ? err : new Error(String(err)));
        });

        writeStream.on('finish', () => {
          if (settled) return;
          settled = true;
          resolve();
        });

        writeStream.on('error', (err) => {
          fail(err instanceof Error ? err : new Error(String(err)));
        });
      });

      if (sizeBytes === 0) {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          'Media upload body cannot be empty.',
          { statusCode: 400 }
        );
      }

      const sha256 = hash.digest('hex');
      const assetId = `m-${sha256.slice(0, 24)}`;
      const storedFileName = `${assetId}${ext}`;
      const mediaRef = `${PLUGIN_MEDIA_REF_PREFIX}${validPluginId}/${assetId}`;
      const targetBinaryPath = resolveSafeChild(pluginDir, storedFileName);
      const targetMetaPath = resolveSafeChild(pluginDir, `${assetId}.meta.json`);
      const nowDate = this.now();
      const nowIso = nowDate.toISOString();
      const expiresAt =
        options.ttlHours && Number.isFinite(options.ttlHours) && options.ttlHours > 0
          ? new Date(nowDate.getTime() + options.ttlHours * 3600 * 1000).toISOString()
          : undefined;

      return await withSpaceLock(this.spaceDir, async () => {
        const existingMeta = await this.readMetaFileUnsafe(targetMetaPath);
        if (existingMeta && fsSync.existsSync(resolveSafeChild(pluginDir, existingMeta.storedFileName))) {
          await fs.rm(tmpPath, { force: true }).catch(() => undefined);

          let updatedMeta = existingMeta;
          let metaDirty = false;
          if (validatedDataType && existingMeta.dataType !== validatedDataType) {
            updatedMeta = { ...updatedMeta, dataType: validatedDataType };
            metaDirty = true;
          }
          if (expiresAt && existingMeta.expiresAt !== expiresAt) {
            updatedMeta = { ...updatedMeta, expiresAt };
            metaDirty = true;
          }
          if (metaDirty) {
            await writeJsonAtomic(targetMetaPath, updatedMeta);
          }
          return { asset: updatedMeta, deduplicated: true };
        }

        await fs.rename(tmpPath, targetBinaryPath);
        const meta: PluginMediaAssetMeta = PluginMediaAssetMetaSchema.parse({
          schemaVersion: PLUGIN_MEDIA_SCHEMA_VERSION,
          mediaRef,
          pluginId: validPluginId,
          assetId,
          fileName: safeDisplayName,
          storedFileName,
          mimeType: finalMime,
          ext,
          sizeBytes,
          sha256,
          ...(validatedDataType ? { dataType: validatedDataType } : {}),
          ...(options.externalId?.trim() ? { externalId: options.externalId.trim() } : {}),
          localOnly: true,
          createdAt: nowIso,
          ...(expiresAt ? { expiresAt } : {})
        });
        await writeJsonAtomic(targetMetaPath, meta);
        return { asset: meta, deduplicated: false };
      });
    } catch (err) {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  private async readMetaFileUnsafe(metaPath: string): Promise<PluginMediaAssetMeta | null> {
    try {
      const raw = await fs.readFile(metaPath, 'utf-8');
      const parsed = PluginMediaAssetMetaSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      return null;
    }
  }

  async getAssetByParts(
    pluginId: string,
    assetId: string
  ): Promise<{ meta: PluginMediaAssetMeta; filePath: string } | null> {
    const validPluginId = safeIdSchema.safeParse(pluginId);
    const validAssetId = safeIdSchema.safeParse(assetId);
    if (!validPluginId.success || !validAssetId.success) {
      return null;
    }

    const pluginDir = this.resolvePluginMediaDir(validPluginId.data);
    const metaPath = resolveSafeChild(pluginDir, `${validAssetId.data}.meta.json`);
    const meta = await this.readMetaFileUnsafe(metaPath);
    if (!meta) return null;

    if (isAssetExpired(meta, this.now().getTime())) {
      await this.deleteAsset(validPluginId.data, validAssetId.data).catch(() => undefined);
      return null;
    }

    const candidatePath = resolveSafeChild(pluginDir, meta.storedFileName);
    let realBase: string;
    let realTarget: string;
    try {
      [realBase, realTarget] = await Promise.all([
        fs.realpath(pluginDir),
        fs.realpath(candidatePath)
      ]);
    } catch {
      return null;
    }

    const prefix = realBase.endsWith(path.sep) ? realBase : `${realBase}${path.sep}`;
    if (!realTarget.startsWith(prefix)) {
      throw new SecurityError(`Media asset path escaped plugin directory "${validPluginId.data}".`);
    }

    const stat = await fs.stat(realTarget).catch(() => null);
    if (!stat || !stat.isFile()) {
      return null;
    }

    return { meta, filePath: realTarget };
  }

  async getAssetByRef(
    mediaRef: string
  ): Promise<{ meta: PluginMediaAssetMeta; filePath: string } | null> {
    const parsed = parsePluginMediaRef(mediaRef);
    if (!parsed) return null;
    return this.getAssetByParts(parsed.pluginId, parsed.assetId);
  }

  /**
   * Associates a logical `dataType` with an existing media asset if not yet tagged
   * (e.g., when a producer attaches `mediaRefs` inside `POST /api/plugins/:id/ingest`).
   */
  async ensureDataType(
    pluginId: string,
    assetId: string,
    dataType: string
  ): Promise<PluginMediaAssetMeta | null> {
    const validType = pluginDataTypeSchema.safeParse(dataType);
    if (!validType.success) return null;

    return withSpaceLock(this.spaceDir, async () => {
      const pluginDir = this.resolvePluginMediaDir(pluginId);
      const metaPath = resolveSafeChild(pluginDir, `${assetId}.meta.json`);
      const meta = await this.readMetaFileUnsafe(metaPath);
      if (!meta) return null;
      if (meta.dataType) return meta;
      const next: PluginMediaAssetMeta = {
        ...meta,
        dataType: validType.data
      };
      await writeJsonAtomic(metaPath, next);
      return next;
    });
  }

  async listAssets(
    pluginId: string,
    options?: { limit?: number }
  ): Promise<PluginMediaAssetMeta[]> {
    const validPluginId = safeIdSchema.parse(pluginId);
    const pluginDir = this.resolvePluginMediaDir(validPluginId);
    if (!fsSync.existsSync(pluginDir)) {
      return [];
    }

    const entries = await fs.readdir(pluginDir, { withFileTypes: true });
    const nowMs = this.now().getTime();
    const assets: PluginMediaAssetMeta[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.meta.json')) continue;
      const meta = await this.readMetaFileUnsafe(path.join(pluginDir, entry.name));
      if (!meta) continue;
      if (isAssetExpired(meta, nowMs)) continue;
      assets.push(meta);
    }

    assets.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const limit = Math.min(200, Math.max(1, options?.limit ?? 50));
    return assets.slice(0, limit);
  }

  async deleteAsset(
    pluginId: string,
    assetId: string
  ): Promise<{ deleted: boolean; freedBytes: number }> {
    const validPluginId = safeIdSchema.parse(pluginId);
    const validAssetId = safeIdSchema.parse(assetId);

    return withSpaceLock(this.spaceDir, async () => {
      const pluginDir = this.resolvePluginMediaDir(validPluginId);
      const metaPath = resolveSafeChild(pluginDir, `${validAssetId}.meta.json`);
      const meta = await this.readMetaFileUnsafe(metaPath);
      if (!meta) {
        return { deleted: false, freedBytes: 0 };
      }

      const binaryPath = resolveSafeChild(pluginDir, meta.storedFileName);
      await fs.rm(binaryPath, { force: true }).catch(() => undefined);
      await fs.rm(metaPath, { force: true }).catch(() => undefined);
      return { deleted: true, freedBytes: meta.sizeBytes };
    });
  }

  async pruneExpired(now?: Date): Promise<{ removedCount: number; freedBytes: number }> {
    const rootDir = this.resolveMediaRootDir();
    if (!fsSync.existsSync(rootDir)) {
      return { removedCount: 0, freedBytes: 0 };
    }
    const nowMs = (now ?? this.now()).getTime();
    let removedCount = 0;
    let freedBytes = 0;

    const pluginDirs = await fs.readdir(rootDir, { withFileTypes: true });
    for (const dirEntry of pluginDirs) {
      if (!dirEntry.isDirectory() || dirEntry.name.startsWith('.')) continue;
      if (!safeIdSchema.safeParse(dirEntry.name).success) continue;
      const pluginDir = path.join(rootDir, dirEntry.name);
      const files = await fs.readdir(pluginDir, { withFileTypes: true });
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.meta.json')) continue;
        const meta = await this.readMetaFileUnsafe(path.join(pluginDir, file.name));
        if (!meta || !isAssetExpired(meta, nowMs)) continue;
        const res = await this.deleteAsset(dirEntry.name, meta.assetId);
        if (res.deleted) {
          removedCount += 1;
          freedBytes += res.freedBytes;
        }
      }
    }

    return { removedCount, freedBytes };
  }

  private async listAllMetaRecords(): Promise<PluginMediaAssetMeta[]> {
    const rootDir = this.resolveMediaRootDir();
    if (!fsSync.existsSync(rootDir)) {
      return [];
    }
    const records: PluginMediaAssetMeta[] = [];
    const pluginDirs = await fs.readdir(rootDir, { withFileTypes: true });
    for (const dirEntry of pluginDirs) {
      if (!dirEntry.isDirectory() || dirEntry.name.startsWith('.')) continue;
      if (!safeIdSchema.safeParse(dirEntry.name).success) continue;
      const pluginDir = path.join(rootDir, dirEntry.name);
      const files = await fs.readdir(pluginDir, { withFileTypes: true });
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.meta.json')) continue;
        const meta = await this.readMetaFileUnsafe(path.join(pluginDir, file.name));
        if (meta) {
          records.push(meta);
        }
      }
    }
    return records;
  }

  async getUsageStats(): Promise<PluginMediaUsageStats> {
    const records = await this.listAllMetaRecords();
    const byPlugin: Record<string, { bytes: number; files: number }> = {};
    let totalBytes = 0;
    let totalFiles = 0;

    for (const meta of records) {
      totalBytes += meta.sizeBytes;
      totalFiles += 1;
      const entry = byPlugin[meta.pluginId] ?? { bytes: 0, files: 0 };
      entry.bytes += meta.sizeBytes;
      entry.files += 1;
      byPlugin[meta.pluginId] = entry;
    }

    return { totalBytes, totalFiles, byPlugin };
  }

  /**
   * Evicts oldest local media assets (by `createdAt` ascending) until total local
   * media usage fits within `maxTotalBytes`. Prevents unbounded disk growth when
   * plugins upload large videos without setting per-asset TTL.
   */
  async pruneToQuota(
    maxTotalBytes = this.defaultMaxTotalBytes
  ): Promise<{ removedCount: number; freedBytes: number; remainingBytes: number }> {
    const records = await this.listAllMetaRecords();
    let totalBytes = records.reduce((sum, r) => sum + r.sizeBytes, 0);
    if (totalBytes <= maxTotalBytes) {
      return { removedCount: 0, freedBytes: 0, remainingBytes: totalBytes };
    }

    // Evict oldest first (deterministic tie-breaker by assetId)
    records.sort((a, b) => {
      const cmp = a.createdAt.localeCompare(b.createdAt);
      return cmp !== 0 ? cmp : a.assetId.localeCompare(b.assetId);
    });

    let removedCount = 0;
    let freedBytes = 0;
    for (const meta of records) {
      if (totalBytes <= maxTotalBytes) break;
      const res = await this.deleteAsset(meta.pluginId, meta.assetId);
      if (res.deleted) {
        removedCount += 1;
        freedBytes += res.freedBytes;
        totalBytes = Math.max(0, totalBytes - res.freedBytes);
      }
    }

    return { removedCount, freedBytes, remainingBytes: totalBytes };
  }

  async runMaintenance(options?: {
    now?: Date;
    maxTotalBytes?: number;
  }): Promise<PluginMediaMaintenanceResult> {
    const expired = await this.pruneExpired(options?.now);
    const quota = await this.pruneToQuota(options?.maxTotalBytes);
    return {
      expiredRemoved: expired.removedCount,
      quotaRemoved: quota.removedCount,
      freedBytes: expired.freedBytes + quota.freedBytes,
      remainingBytes: quota.remainingBytes
    };
  }
}

export function createPluginMediaStore(options: PluginMediaStoreOptions): PluginMediaStore {
  return new PluginMediaStore(options);
}
