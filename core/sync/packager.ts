import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { z } from 'zod';
import { resolveSafeChild } from '../schema/paths.js';
import {
  decryptVaultBillsEnvelope,
  decryptVaultEnvelope,
  encryptVaultBillsPayload,
  encryptVaultPayload,
  zeroBuffer
} from '../vault/crypto.js';
import {
  VAULT_DIR_MODE,
  VAULT_FILE_MODE,
  VaultBillsEncryptedEnvelopeSchema,
  VaultEncryptedEnvelopeSchema,
  type VaultBillsEncryptedEnvelope,
  type VaultEncryptedEnvelope
} from '../vault/types.js';
import { resolveVaultBillsFilePath, resolveVaultDir, resolveVaultFilePath } from '../vault/store.js';
import { listSyncableSecretConnectorIds } from './secrets-crypto.js';
import {
  LOCAL_ONLY_MEDIA_DIR_NAME,
  shouldExcludeFromFeishuSync
} from './exclusions.js';
import {
  FEISHU_SYNC_BACKUPS_DIR,
  FEISHU_SYNC_DIR_NAME,
  FeishuSyncError,
  type FeishuLocalEstimate
} from './types.js';

export const CLOUD_FILE_NAMES = {
  manifest: 'czero-sync-manifest.json',
  core: 'czero-core-snapshot.json',
  vault: 'czero-vault.enc.json',
  bills: 'czero-bills.enc.json',
  secrets: 'czero-secrets.enc.json',
  kbPrefix: 'czero-kb-'
} as const;

const MAX_PACK_ICON_BYTES = 512 * 1024;
const MAX_CARD_ASSET_SYNC_BYTES = 8 * 1024 * 1024;

export const CoreSnapshotBundleSchema = z.object({
  format: z.literal('czero-core-snapshot-v1'),
  version: z.literal(1),
  savedAt: z.string(),
  deviceId: z.string(),
  includeChatSessions: z.boolean().default(true),
  stats: z.object({
    fileCount: z.number().int().nonnegative(),
    customPackCount: z.number().int().nonnegative(),
    dataFileCount: z.number().int().nonnegative(),
    chatSessionCount: z.number().int().nonnegative(),
    totalItemCount: z.number().int().nonnegative()
  }),
  files: z.record(z.string(), z.string()),
  binaryFiles: z.record(z.string(), z.string()).default({})
});

export type CoreSnapshotBundle = z.infer<typeof CoreSnapshotBundleSchema>;

export const KbBucketPayloadSchema = z.object({
  format: z.literal('czero-kb-bucket-v1'),
  version: z.literal(1),
  bucketKey: z.string().min(1),
  connectorId: z.string().min(1),
  month: z.string().min(1),
  files: z.record(z.string(), z.string())
});

export type KbBucketPayload = z.infer<typeof KbBucketPayloadSchema>;

export interface BuiltKbBucket {
  bucketKey: string;
  fileName: string;
  connectorId: string;
  month: string;
  sha256: string;
  rawBytes: number;
  fileCount: number;
  gzipBuffer: Buffer;
}

export function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isAllowedCoreRelPath(
  relPath: string,
  extraExcludedExtensions?: readonly string[]
): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('..')) return false;
  if (shouldExcludeFromFeishuSync(norm, { extraExcludedExtensions }).excluded) {
    return false;
  }
  const segs = norm.split('/');
  if (segs.includes('kb')) {
    return false;
  }
  if (
    norm === 'profile.json' ||
    norm === 'layout.json' ||
    norm === 'chat-sessions.json' ||
    norm === 'connectors/configs.json' ||
    norm === 'plugins/state.json' ||
    norm === 'notifications/config.json'
  ) {
    return true;
  }
  if (
    segs.length === 3 &&
    segs[0] === 'plugins' &&
    segs[2] === 'plugin.json' &&
    /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(segs[1])
  ) {
    return true;
  }
  if (norm.startsWith('custom-packs/') && norm.endsWith('.json') && segs.length === 2) {
    return true;
  }
  if (
    norm.startsWith('data/') &&
    segs.length === 3 &&
    (norm.endsWith('.json') || norm.endsWith('.md'))
  ) {
    return true;
  }
  return false;
}

function isAllowedPackIconRelPath(
  relPath: string,
  extraExcludedExtensions?: readonly string[]
): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('..')) return false;
  if (shouldExcludeFromFeishuSync(norm, { extraExcludedExtensions }).excluded) {
    return false;
  }
  const segs = norm.split('/');
  if (segs.length !== 3 || segs[0] !== 'assets' || segs[1] !== 'pack-icons') {
    return false;
  }
  return /\.(png|jpe?g|webp|svg)$/i.test(segs[2]);
}

function isAllowedCardAssetRelPath(
  relPath: string,
  extraExcludedExtensions?: readonly string[]
): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('..')) return false;
  if (shouldExcludeFromFeishuSync(norm, { extraExcludedExtensions }).excluded) {
    return false;
  }
  const segs = norm.split('/');
  if (segs.length !== 3 || segs[0] !== 'assets' || segs[1] !== 'card-assets') {
    return false;
  }
  return /\.(png|jpe?g|webp|gif)$/i.test(segs[2]);
}

function countItemsInDataContent(relPath: string, content: string): number {
  if (!relPath.endsWith('.json')) {
    return content.trim().length > 0 ? 1 : 0;
  }
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    let count = 0;
    if (Array.isArray(parsed.groups)) {
      for (const g of parsed.groups) {
        if (g && typeof g === 'object' && Array.isArray((g as { items?: unknown[] }).items)) {
          count += (g as { items: unknown[] }).items.length;
        }
      }
    }
    if (Array.isArray(parsed.items)) count += parsed.items.length;
    if (Array.isArray(parsed.events)) count += parsed.events.length;
    if (Array.isArray(parsed.points)) count += parsed.points.length;
    if (Array.isArray(parsed.entries)) count += parsed.entries.length;
    if (Array.isArray(parsed.steps)) count += parsed.steps.length;
    return Math.max(1, count);
  } catch {
    return 1;
  }
}

async function readIfFile(absPath: string): Promise<string | null> {
  try {
    return await fs.readFile(absPath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export async function buildCoreSnapshotBundle(
  spaceDir: string,
  options: {
    deviceId: string;
    includeChatSessions: boolean;
    savedAt?: string;
    excludedExtensions?: readonly string[];
  }
): Promise<{
  bundle: CoreSnapshotBundle;
  buffer: Buffer;
  sha256: string;
  sizeBytes: number;
  totalItemCount: number;
}> {
  const files: Record<string, string> = {};
  const binaryFiles: Record<string, string> = {};
  let customPackCount = 0;
  let dataFileCount = 0;
  let chatSessionCount = 0;
  let totalItemCount = 0;

  const directFiles = [
    'profile.json',
    'layout.json',
    'connectors/configs.json',
    'plugins/state.json',
    'notifications/config.json'
  ];
  if (options.includeChatSessions) {
    directFiles.push('chat-sessions.json');
  }

  for (const rel of directFiles) {
    const abs = resolveSafeChild(spaceDir, ...rel.split('/'));
    const content = await readIfFile(abs);
    if (content !== null) {
      files[rel] = content;
      if (rel === 'chat-sessions.json') {
        try {
          const parsed = JSON.parse(content) as { sessions?: unknown[] } | unknown[];
          const list = Array.isArray(parsed)
            ? parsed
            : Array.isArray(parsed?.sessions)
              ? parsed.sessions
              : [];
          chatSessionCount = list.length;
          totalItemCount += chatSessionCount;
        } catch {
          // ignore count parse error
        }
      }
    }
  }

  // plugins/<pluginId>/plugin.json (canonical v2 user/Agent plugins)
  const capturedPluginIds = new Set<string>();
  const spacePluginsDir = resolveSafeChild(spaceDir, 'plugins');
  if (fsSync.existsSync(spacePluginsDir)) {
    const entries = await fs.readdir(spacePluginsDir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) {
        continue;
      }
      const rel = `plugins/${entry.name}/plugin.json`;
      if (!isAllowedCoreRelPath(rel, options.excludedExtensions)) continue;
      const manifestAbs = path.join(spacePluginsDir, entry.name, 'plugin.json');
      const content = await readIfFile(manifestAbs);
      if (content === null) continue;
      files[rel] = content;
      capturedPluginIds.add(entry.name);
      customPackCount += 1;
      totalItemCount += 1;
    }
  }

  // Legacy custom-packs/*.json (only if not yet migrated to plugins/<id>/plugin.json)
  const customPacksDir = resolveSafeChild(spaceDir, 'custom-packs');
  if (fsSync.existsSync(customPacksDir)) {
    const entries = await fs.readdir(customPacksDir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.startsWith('.')) {
        continue;
      }
      const idGuess = entry.name.slice(0, -'.json'.length);
      if (capturedPluginIds.has(idGuess)) continue;
      const rel = `custom-packs/${entry.name}`;
      if (!isAllowedCoreRelPath(rel, options.excludedExtensions)) continue;
      const content = await fs.readFile(path.join(customPacksDir, entry.name), 'utf-8');
      files[rel] = content;
      customPackCount += 1;
      totalItemCount += 1;
    }
  }

  // data/<packId>/*.(json|md)
  const dataDir = resolveSafeChild(spaceDir, 'data');
  if (fsSync.existsSync(dataDir)) {
    const packEntries = await fs.readdir(dataDir, { withFileTypes: true });
    for (const packEntry of packEntries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!packEntry.isDirectory() || packEntry.name.startsWith('.')) continue;
      const packSubDir = path.join(dataDir, packEntry.name);
      const cardEntries = await fs.readdir(packSubDir, { withFileTypes: true });
      for (const cardEntry of cardEntries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!cardEntry.isFile() || cardEntry.name.startsWith('.')) continue;
        const rel = `data/${packEntry.name}/${cardEntry.name}`;
        if (!isAllowedCoreRelPath(rel, options.excludedExtensions)) continue;
        const content = await fs.readFile(path.join(packSubDir, cardEntry.name), 'utf-8');
        files[rel] = content;
        dataFileCount += 1;
        totalItemCount += countItemsInDataContent(rel, content);
      }
    }
  }

  // assets/pack-icons/*
  const iconsDir = resolveSafeChild(spaceDir, 'assets', 'pack-icons');
  if (fsSync.existsSync(iconsDir)) {
    const entries = await fs.readdir(iconsDir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const rel = `assets/pack-icons/${entry.name}`;
      if (!isAllowedPackIconRelPath(rel, options.excludedExtensions)) continue;
      const abs = path.join(iconsDir, entry.name);
      const stat = await fs.stat(abs);
      if (stat.size > 0 && stat.size <= MAX_PACK_ICON_BYTES) {
        const buf = await fs.readFile(abs);
        binaryFiles[rel] = buf.toString('base64');
      }
    }
  }

  // assets/card-assets/* (collection / bookmark uploaded images)
  const cardAssetsDir = resolveSafeChild(spaceDir, 'assets', 'card-assets');
  if (fsSync.existsSync(cardAssetsDir)) {
    const entries = await fs.readdir(cardAssetsDir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const rel = `assets/card-assets/${entry.name}`;
      if (!isAllowedCardAssetRelPath(rel, options.excludedExtensions)) continue;
      const abs = path.join(cardAssetsDir, entry.name);
      const stat = await fs.stat(abs);
      if (stat.size > 0 && stat.size <= MAX_CARD_ASSET_SYNC_BYTES) {
        const buf = await fs.readFile(abs);
        binaryFiles[rel] = buf.toString('base64');
      }
    }
  }

  // Deterministic key order for stable SHA-256 comparison
  const sortedFiles: Record<string, string> = {};
  for (const key of Object.keys(files).sort()) {
    sortedFiles[key] = files[key];
  }
  const sortedBinary: Record<string, string> = {};
  for (const key of Object.keys(binaryFiles).sort()) {
    sortedBinary[key] = binaryFiles[key];
  }

  // Content hash excludes volatile savedAt/deviceId so identical content skips upload
  const contentSha256 = sha256Buffer(
    JSON.stringify({ files: sortedFiles, binaryFiles: sortedBinary })
  );

  const bundle: CoreSnapshotBundle = {
    format: 'czero-core-snapshot-v1',
    version: 1,
    savedAt: options.savedAt ?? new Date().toISOString(),
    deviceId: options.deviceId,
    includeChatSessions: options.includeChatSessions,
    stats: {
      fileCount: Object.keys(sortedFiles).length + Object.keys(sortedBinary).length,
      customPackCount,
      dataFileCount,
      chatSessionCount,
      totalItemCount
    },
    files: sortedFiles,
    binaryFiles: sortedBinary
  };

  const buffer = Buffer.from(`${JSON.stringify(bundle, null, 2)}\n`, 'utf-8');
  return {
    bundle,
    buffer,
    sha256: contentSha256,
    sizeBytes: buffer.length,
    totalItemCount
  };
}

async function writeFileAtomic(targetPath: string, data: Buffer | string, mode?: number): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.tmp-sync-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  );
  try {
    await fs.writeFile(tmpPath, data, mode !== undefined ? { mode } : undefined);
    if (mode !== undefined) {
      await fs.chmod(tmpPath, mode).catch(() => undefined);
    }
    await fs.rename(tmpPath, targetPath);
    if (mode !== undefined) {
      await fs.chmod(targetPath, mode).catch(() => undefined);
    }
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export async function applyCoreSnapshotBundle(
  spaceDir: string,
  rawBundle: unknown,
  options?: { includeChatSessions?: boolean }
): Promise<{ appliedFiles: number }> {
  const parsed = CoreSnapshotBundleSchema.safeParse(rawBundle);
  if (!parsed.success) {
    throw new FeishuSyncError('VALIDATION_ERROR', '云端核心快照文件格式校验失败。', 400, {
      issues: parsed.error.issues
    });
  }

  const bundle = parsed.data;
  let appliedFiles = 0;

  for (const [relPath, content] of Object.entries(bundle.files)) {
    if (!isAllowedCoreRelPath(relPath)) continue;
    if (relPath === 'chat-sessions.json' && options?.includeChatSessions === false) {
      continue;
    }
    const targetPath = resolveSafeChild(spaceDir, ...relPath.split('/'));
    await writeFileAtomic(targetPath, content);
    appliedFiles += 1;
  }

  for (const [relPath, b64] of Object.entries(bundle.binaryFiles)) {
    const isIcon = isAllowedPackIconRelPath(relPath);
    const isCardAsset = !isIcon && isAllowedCardAssetRelPath(relPath);
    if (!isIcon && !isCardAsset) continue;
    const buf = Buffer.from(b64, 'base64');
    const maxBytes = isIcon ? MAX_PACK_ICON_BYTES : MAX_CARD_ASSET_SYNC_BYTES;
    if (buf.length === 0 || buf.length > maxBytes) continue;
    const targetPath = resolveSafeChild(spaceDir, ...relPath.split('/'));
    await writeFileAtomic(targetPath, buf);
    appliedFiles += 1;
  }

  return { appliedFiles };
}

export interface RawVaultFileSnapshot<T> {
  envelope: T;
  buffer: Buffer;
  sha256: string;
  sizeBytes: number;
}

export async function readRawVaultSnapshots(spaceDir: string): Promise<{
  vault: RawVaultFileSnapshot<VaultEncryptedEnvelope> | null;
  bills: RawVaultFileSnapshot<VaultBillsEncryptedEnvelope> | null;
}> {
  let vault: RawVaultFileSnapshot<VaultEncryptedEnvelope> | null = null;
  let bills: RawVaultFileSnapshot<VaultBillsEncryptedEnvelope> | null = null;

  const vaultRaw = await readIfFile(resolveVaultFilePath(spaceDir));
  if (vaultRaw) {
    const parsed = VaultEncryptedEnvelopeSchema.safeParse(JSON.parse(vaultRaw));
    if (parsed.success) {
      const buf = Buffer.from(vaultRaw, 'utf-8');
      vault = {
        envelope: parsed.data,
        buffer: buf,
        sha256: sha256Buffer(buf),
        sizeBytes: buf.length
      };
    }
  }

  const billsRaw = await readIfFile(resolveVaultBillsFilePath(spaceDir));
  if (billsRaw) {
    const parsed = VaultBillsEncryptedEnvelopeSchema.safeParse(JSON.parse(billsRaw));
    if (parsed.success) {
      const buf = Buffer.from(billsRaw, 'utf-8');
      bills = {
        envelope: parsed.data,
        buffer: buf,
        sha256: sha256Buffer(buf),
        sizeBytes: buf.length
      };
    }
  }

  return { vault, bills };
}

export async function writeRawVaultEnvelopeAtomic(
  spaceDir: string,
  kind: 'vault' | 'bills',
  rawEnvelope: unknown
): Promise<void> {
  const dir = resolveVaultDir(spaceDir);
  await fs.mkdir(dir, { recursive: true, mode: VAULT_DIR_MODE });
  await fs.chmod(dir, VAULT_DIR_MODE).catch(() => undefined);

  if (kind === 'vault') {
    const checked = VaultEncryptedEnvelopeSchema.safeParse(rawEnvelope);
    if (!checked.success) {
      throw new FeishuSyncError('VALIDATION_ERROR', '云端密钥库密文信封校验失败。', 400);
    }
    const target = resolveVaultFilePath(spaceDir);
    await writeFileAtomic(target, `${JSON.stringify(checked.data, null, 2)}\n`, VAULT_FILE_MODE);
  } else {
    const checked = VaultBillsEncryptedEnvelopeSchema.safeParse(rawEnvelope);
    if (!checked.success) {
      throw new FeishuSyncError('VALIDATION_ERROR', '云端加密账单密文信封校验失败。', 400);
    }
    const target = resolveVaultBillsFilePath(spaceDir);
    await writeFileAtomic(target, `${JSON.stringify(checked.data, null, 2)}\n`, VAULT_FILE_MODE);
  }
}

export async function mergeVaultEnvelopesInMemory(
  spaceDir: string,
  kind: 'vault' | 'bills',
  remoteRawEnvelope: unknown,
  passwordBuf: Buffer
): Promise<VaultEncryptedEnvelope | VaultBillsEncryptedEnvelope> {
  const passCopy = Buffer.from(passwordBuf);
  try {
    if (kind === 'vault') {
      const remoteDec = await decryptVaultEnvelope(remoteRawEnvelope, passCopy);
      const localRaw = await readIfFile(resolveVaultFilePath(spaceDir));
      if (!localRaw) {
        return remoteDec.envelope;
      }
      const localDec = await decryptVaultEnvelope(JSON.parse(localRaw), passCopy);

      const byId = new Map<string, (typeof localDec.payload.entries)[number]>();
      for (const e of remoteDec.payload.entries) {
        byId.set(e.id, e);
      }
      for (const e of localDec.payload.entries) {
        const existing = byId.get(e.id);
        if (!existing || e.updatedAt >= existing.updatedAt) {
          byId.set(e.id, e);
        }
      }

      const mergedEntries = Array.from(byId.values()).sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt)
      );
      const nowIso = new Date().toISOString();
      return await encryptVaultPayload(
        {
          schemaVersion: 1,
          autoLockMinutes: localDec.payload.autoLockMinutes,
          entries: mergedEntries
        },
        passCopy,
        {
          vaultId: localDec.envelope.vaultId,
          createdAt: localDec.envelope.createdAt,
          updatedAt: nowIso
        }
      );
    } else {
      const remoteDec = await decryptVaultBillsEnvelope(remoteRawEnvelope, passCopy);
      const localRaw = await readIfFile(resolveVaultBillsFilePath(spaceDir));
      if (!localRaw) {
        return remoteDec.envelope;
      }
      const localDec = await decryptVaultBillsEnvelope(JSON.parse(localRaw), passCopy);

      const txById = new Map<string, (typeof localDec.payload.transactions)[number]>();
      for (const tx of remoteDec.payload.transactions) txById.set(tx.id, tx);
      for (const tx of localDec.payload.transactions) txById.set(tx.id, tx);

      const batchById = new Map<string, (typeof localDec.payload.imports)[number]>();
      for (const b of remoteDec.payload.imports) batchById.set(b.id, b);
      for (const b of localDec.payload.imports) batchById.set(b.id, b);

      const nowIso = new Date().toISOString();
      return await encryptVaultBillsPayload(
        {
          schemaVersion: 1,
          allowAiRead: localDec.payload.allowAiRead || remoteDec.payload.allowAiRead,
          imports: Array.from(batchById.values()).sort((a, b) =>
            b.importedAt.localeCompare(a.importedAt)
          ),
          transactions: Array.from(txById.values()).sort((a, b) =>
            b.occurredAt.localeCompare(a.occurredAt)
          )
        },
        passCopy,
        {
          vaultId: localDec.envelope.vaultId,
          createdAt: localDec.envelope.createdAt,
          updatedAt: nowIso
        }
      );
    }
  } finally {
    zeroBuffer(passCopy);
  }
}

export async function buildKbMonthlyBundles(
  spaceDir: string,
  options?: { excludedExtensions?: readonly string[] }
): Promise<BuiltKbBucket[]> {
  const sourcesDir = resolveSafeChild(spaceDir, 'kb', 'sources');
  if (!fsSync.existsSync(sourcesDir)) {
    return [];
  }

  const buckets = new Map<
    string,
    { connectorId: string; month: string; files: Record<string, string>; rawBytes: number }
  >();

  const walk = async (dir: string, relPrefix: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.')) continue;
      const abs = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(abs, rel);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const fullRel = `kb/sources/${rel}`;
        if (
          shouldExcludeFromFeishuSync(fullRel, {
            extraExcludedExtensions: options?.excludedExtensions
          }).excluded
        ) {
          continue;
        }
        const segs = rel.split('/');
        const connectorId = segs[0] || 'misc';
        const month = segs.length >= 3 ? segs[1] : 'general';
        const safeKey = `${connectorId}--${month}`.replace(/[^a-zA-Z0-9._-]/g, '_');
        const content = await fs.readFile(abs, 'utf-8');
        let bucket = buckets.get(safeKey);
        if (!bucket) {
          bucket = { connectorId, month, files: {}, rawBytes: 0 };
          buckets.set(safeKey, bucket);
        }
        bucket.files[fullRel] = content;
        bucket.rawBytes += Buffer.byteLength(content, 'utf-8');
      }
    }
  };

  await walk(sourcesDir, '');

  const built: BuiltKbBucket[] = [];
  for (const bucketKey of Array.from(buckets.keys()).sort()) {
    const b = buckets.get(bucketKey)!;
    const sortedFiles: Record<string, string> = {};
    for (const k of Object.keys(b.files).sort()) {
      sortedFiles[k] = b.files[k];
    }
    const payload: KbBucketPayload = {
      format: 'czero-kb-bucket-v1',
      version: 1,
      bucketKey,
      connectorId: b.connectorId,
      month: b.month,
      files: sortedFiles
    };
    const canonicalJson = JSON.stringify(payload);
    const sha256 = sha256Buffer(canonicalJson);
    const gzipBuffer = zlib.gzipSync(Buffer.from(canonicalJson, 'utf-8'), { level: 6 });

    built.push({
      bucketKey,
      fileName: `${CLOUD_FILE_NAMES.kbPrefix}${bucketKey}.json.gz`,
      connectorId: b.connectorId,
      month: b.month,
      sha256,
      rawBytes: b.rawBytes,
      fileCount: Object.keys(sortedFiles).length,
      gzipBuffer
    });
  }

  return built;
}

export async function applyKbMonthlyBundle(
  spaceDir: string,
  gzipBuffer: Buffer
): Promise<{ writtenFiles: number }> {
  let rawText: string;
  try {
    rawText = zlib.gunzipSync(gzipBuffer).toString('utf-8');
  } catch {
    throw new FeishuSyncError('VALIDATION_ERROR', '解压云端知识库分包失败（gzip 数据损坏）。', 400);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch {
    throw new FeishuSyncError('VALIDATION_ERROR', '云端知识库分包 JSON 解析失败。', 400);
  }

  const checked = KbBucketPayloadSchema.safeParse(parsedJson);
  if (!checked.success) {
    throw new FeishuSyncError('VALIDATION_ERROR', '云端知识库分包结构校验失败。', 400);
  }

  let writtenFiles = 0;
  for (const [relPath, content] of Object.entries(checked.data.files)) {
    const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (
      !norm.startsWith('kb/sources/') ||
      !norm.endsWith('.md') ||
      norm.includes('..') ||
      shouldExcludeFromFeishuSync(norm).excluded
    ) {
      continue;
    }
    const target = resolveSafeChild(spaceDir, ...norm.split('/'));
    await writeFileAtomic(target, content);
    writtenFiles += 1;
  }

  return { writtenFiles };
}

async function measureDirRecursive(
  dir: string,
  filter?: (name: string) => boolean
): Promise<{ bytes: number; count: number }> {
  if (!fsSync.existsSync(dir)) return { bytes: 0, count: 0 };
  let bytes = 0;
  let count = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = await measureDirRecursive(abs, filter);
      bytes += sub.bytes;
      count += sub.count;
    } else if (entry.isFile() && (!filter || filter(entry.name))) {
      const st = await fs.stat(abs);
      bytes += st.size;
      count += 1;
    }
  }
  return { bytes, count };
}

export async function estimateLocalSpaceUsage(spaceDir: string): Promise<FeishuLocalEstimate> {
  const safeStat = async (p: string): Promise<number> => {
    try {
      const st = await fs.stat(p);
      return st.isFile() ? st.size : 0;
    } catch {
      return 0;
    }
  };

  let coreBytes = 0;
  for (const rel of ['profile.json', 'layout.json', 'chat-sessions.json', 'connectors/configs.json']) {
    coreBytes += await safeStat(resolveSafeChild(spaceDir, ...rel.split('/')));
  }
  const userPlugins = await measureDirRecursive(resolveSafeChild(spaceDir, 'plugins'));
  const customPacks = await measureDirRecursive(resolveSafeChild(spaceDir, 'custom-packs'));
  const dataDir = await measureDirRecursive(resolveSafeChild(spaceDir, 'data'));
  coreBytes += userPlugins.bytes + customPacks.bytes + dataDir.bytes;

  const vaultBytes = await safeStat(resolveVaultFilePath(spaceDir));
  const billsBytes = await safeStat(resolveVaultBillsFilePath(spaceDir));
  const secretIds = await listSyncableSecretConnectorIds(spaceDir);
  const kbSources = await measureDirRecursive(resolveSafeChild(spaceDir, 'kb', 'sources'), (n) =>
    n.endsWith('.md')
  );
  const kbSqliteBytes =
    (await safeStat(resolveSafeChild(spaceDir, 'kb', 'index.sqlite'))) +
    (await safeStat(resolveSafeChild(spaceDir, 'kb', 'index.sqlite-wal'))) +
    (await safeStat(resolveSafeChild(spaceDir, 'kb', 'index.sqlite-shm')));
  const localMedia = await measureDirRecursive(
    resolveSafeChild(spaceDir, LOCAL_ONLY_MEDIA_DIR_NAME),
    (n) => !n.endsWith('.meta.json')
  );

  return {
    coreBytes,
    vaultBytes,
    billsBytes,
    secretsCount: secretIds.length,
    kbRawBytes: kbSources.bytes,
    kbFileCount: kbSources.count,
    kbSqliteBytes,
    localMediaBytes: localMedia.bytes,
    localMediaFileCount: localMedia.count
  };
}

export async function writeSyncBackupFile(
  spaceDir: string,
  fileName: string,
  content: unknown
): Promise<string> {
  const backupDir = resolveSafeChild(spaceDir, FEISHU_SYNC_DIR_NAME, FEISHU_SYNC_BACKUPS_DIR);
  await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
  await fs.chmod(backupDir, 0o700).catch(() => undefined);
  const targetPath = resolveSafeChild(backupDir, fileName);
  const serialized =
    typeof content === 'string' || Buffer.isBuffer(content)
      ? content
      : `${JSON.stringify(content, null, 2)}\n`;
  await writeFileAtomic(targetPath, serialized, 0o600);
  return targetPath;
}
