import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NOTIFICATIONS_DIR_NAME, NOTIFICATIONS_SCHEDULE_FILE } from '../notifications/types.js';
import {
  LOCAL_ONLY_MEDIA_DIR_NAME,
  isSyncExcludedExtension
} from '../sync/exclusions.js';

const schedulePath = `${NOTIFICATIONS_DIR_NAME}/${NOTIFICATIONS_SCHEDULE_FILE}`;
const COPY_CONCURRENCY = 8;

export type SnapshotScope = 'full' | 'upgrade';

export interface SnapshotSkippedEntry {
  relPath: string;
  reason: string;
}

export interface SnapshotOptions {
  /**
   * - `'full'` (default): backs up all non-excluded files in `my-space/`, including `kb/sources/`.
   * - `'upgrade'`: fast, kernel-upgrade-scoped backup that preserves `profile.json`, `layout.json`,
   *   `plugins/`, `custom-packs/`, `data/`, `connectors/configs.json`, `desk-preferences.json`, and
   *   `notifications/`, while skipping bulky/re-syncable mirrors (`kb/sources/`, `assets/`, `inbox/`,
   *   `sync/`, `connectors/cursors.json`, `chat-sessions.json`, ephemeral weather/scheduler caches)
   *   that kernel upgrades and schema migrations never modify and always leave untouched in place.
   */
  scope?: SnapshotScope;
  /**
   * When true, unreadable, transient, or host-security-broker-blocked non-critical files
   * (e.g. `EACCES`/`EPERM`/`ENOENT`/`EBUSY` or sandbox sensitive-read blocks) are skipped and
   * recorded in `skippedFiles` instead of aborting the entire backup. Core files (`profile.json`,
   * `layout.json`, `plugins/state.json`, plugin manifests) remain strictly required.
   */
  skipUnreadableNonCritical?: boolean;
}

export interface SnapshotResult {
  backupDir: string;
  fileCount: number;
  skippedFiles?: SnapshotSkippedEntry[];
}

function formatTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `${y}${m}${d}-${hh}${mm}${ss}`;
}

function isSensitiveCredentialFilename(lowerName: string): boolean {
  return (
    lowerName === '.env' ||
    (lowerName.startsWith('.env.') && lowerName !== '.env.example') ||
    lowerName.endsWith('.pem') ||
    lowerName.endsWith('.key') ||
    lowerName.endsWith('.p12') ||
    lowerName.endsWith('.pfx') ||
    lowerName.endsWith('.jks') ||
    lowerName === 'id_rsa' ||
    lowerName.startsWith('id_rsa.') ||
    lowerName === 'id_ed25519' ||
    lowerName.startsWith('id_ed25519.')
  );
}

function isUpgradeScopeExcludedEntry(name: string, normalizedRel?: string): boolean {
  if (normalizedRel) {
    if (
      normalizedRel === 'kb' ||
      normalizedRel.startsWith('kb/') ||
      normalizedRel === 'assets' ||
      normalizedRel.startsWith('assets/') ||
      normalizedRel === 'inbox' ||
      normalizedRel.startsWith('inbox/') ||
      normalizedRel === 'sync' ||
      normalizedRel.startsWith('sync/') ||
      normalizedRel === 'connectors/cursors.json' ||
      normalizedRel === 'chat-sessions.json' ||
      normalizedRel === 'desk-weather.json' ||
      normalizedRel === 'scheduler-state.json'
    ) {
      return true;
    }
    return false;
  }

  return (
    name === 'kb' ||
    name === 'assets' ||
    name === 'inbox' ||
    name === 'sync' ||
    name === 'chat-sessions.json' ||
    name === 'desk-weather.json' ||
    name === 'scheduler-state.json'
  );
}

export function isBackupExcludedEntry(
  name: string,
  relPath?: string,
  options?: { scope?: SnapshotScope }
): boolean {
  const normalizedRel = relPath?.replace(/\\/g, '/');
  // The durable queue is user data. The KB index and other SQLite files remain excluded.
  if (normalizedRel === schedulePath) return false;
  if (normalizedRel?.startsWith(schedulePath + '-')) return true;
  const lowerName = name.toLowerCase();
  if (
    name === '.backups' ||
    name === '.secrets' ||
    name === '.vault' ||
    name === '.runtime' ||
    name === LOCAL_ONLY_MEDIA_DIR_NAME ||
    lowerName === 'bills.enc.json' ||
    lowerName.endsWith('.vault.enc.json') ||
    lowerName.endsWith('.bills.enc.json') ||
    /\.vault\.plain\.[a-z0-9]+$/.test(lowerName) ||
    lowerName.startsWith('czero-vault-plaintext-') ||
    isSensitiveCredentialFilename(lowerName) ||
    name.startsWith('.tmp-') ||
    name.includes('.tmp-') ||
    isSyncExcludedExtension(name)
  ) {
    return true;
  }

  if (options?.scope === 'upgrade' && isUpgradeScopeExcludedEntry(name, normalizedRel)) {
    return true;
  }

  if (normalizedRel) {
    const lowerRel = normalizedRel.toLowerCase();
    if (
      normalizedRel === '.secrets' ||
      normalizedRel.startsWith('.secrets/') ||
      normalizedRel === '.vault' ||
      normalizedRel.startsWith('.vault/') ||
      normalizedRel === '.runtime' ||
      normalizedRel.startsWith('.runtime/') ||
      normalizedRel === LOCAL_ONLY_MEDIA_DIR_NAME ||
      normalizedRel.startsWith(`${LOCAL_ONLY_MEDIA_DIR_NAME}/`) ||
      normalizedRel === 'sync/backups' ||
      normalizedRel.startsWith('sync/backups/') ||
      lowerRel.endsWith('.vault.enc.json') ||
      lowerRel.endsWith('.bills.enc.json') ||
      lowerRel === 'bills.enc.json' ||
      /\.vault\.plain\.[a-z0-9]+$/.test(lowerRel) ||
      normalizedRel === 'kb/index.sqlite' ||
      normalizedRel.startsWith('kb/index.sqlite-') ||
      normalizedRel.startsWith('kb/index.sqlite.')
    ) {
      return true;
    }
  } else if (
    name === 'index.sqlite' ||
    name.startsWith('index.sqlite-') ||
    name.startsWith('index.sqlite.')
  ) {
    return true;
  }

  return false;
}

function isCriticalSnapshotPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/');
  return (
    norm === 'profile.json' ||
    norm === 'layout.json' ||
    norm === 'plugins/state.json' ||
    norm === 'plugins/registry.json' ||
    /^plugins\/[^/]+\/plugin\.json$/.test(norm) ||
    /^custom-packs\/[^/]+\.json$/.test(norm)
  );
}

function isRecoverableSnapshotReadError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (
    code === 'EACCES' ||
    code === 'EPERM' ||
    code === 'ENOENT' ||
    code === 'EBUSY' ||
    code === 'ENOTDIR' ||
    code === 'SQLITE_BUSY' ||
    code === 'SQLITE_LOCKED'
  ) {
    return true;
  }
  const message = err instanceof Error ? err.message : String(err);
  return /broker|敏感|裁决|sensitive|permission|denied|blocked|forbidden|operation not permitted|access is denied/i.test(
    message
  );
}

function formatSnapshotEntryError(entryRel: string, err: unknown): Error {
  const rawMessage = err instanceof Error ? err.message : String(err);
  if (isRecoverableSnapshotReadError(err)) {
    return new Error(
      `读取个人空间文件「${entryRel}」被系统权限或安全策略拦截（${rawMessage}）。请放行该目录读取权限，或在系统终端直接运行 start.command / npm start 完成更新。`
    );
  }
  return new Error(`[${entryRel}] ${rawMessage}`);
}

async function resolveUniqueBackupDir(backupsRoot: string): Promise<string> {
  await fs.mkdir(backupsRoot, { recursive: true });
  const baseName = formatTimestamp(new Date());
  let candidate = path.join(backupsRoot, baseName);
  let suffix = 0;

  while (true) {
    try {
      await fs.access(candidate);
      suffix += 1;
      candidate = path.join(backupsRoot, `${baseName}-${suffix}`);
    } catch {
      return candidate;
    }
  }
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  let index = 0;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const current = index;
        index += 1;
        if (current >= items.length) {
          return;
        }
        await worker(items[current]);
      }
    })
  );
}

async function copySingleSnapshotEntry(params: {
  entryRel: string;
  srcPath: string;
  destPath: string;
  kind: 'file' | 'symlink';
  skipUnreadableNonCritical: boolean;
  skippedFiles: SnapshotSkippedEntry[];
}): Promise<number> {
  const { entryRel, srcPath, destPath, kind, skipUnreadableNonCritical, skippedFiles } =
    params;
  try {
    if (kind === 'file') {
      if (entryRel === schedulePath) {
        // SQLite snapshots include committed pages even while the workbench is running.
        const db = new DatabaseSync(srcPath, { readOnly: true });
        try {
          await fs.writeFile(destPath, '', { mode: 0o600, flag: 'wx' });
          db.prepare('VACUUM INTO ?').run(destPath);
        } finally {
          db.close();
        }
      } else {
        await fs.copyFile(srcPath, destPath);
      }
      return 1;
    }

    const linkTarget = await fs.readlink(srcPath);
    await fs.symlink(linkTarget, destPath);
    return 1;
  } catch (err) {
    await fs.rm(destPath, { force: true }).catch(() => undefined);
    if (
      skipUnreadableNonCritical &&
      !isCriticalSnapshotPath(entryRel) &&
      isRecoverableSnapshotReadError(err)
    ) {
      skippedFiles.push({
        relPath: entryRel,
        reason: err instanceof Error ? err.message : String(err)
      });
      return 0;
    }
    throw formatSnapshotEntryError(entryRel, err);
  }
}

async function copyDirectoryFiltered(
  srcDir: string,
  destDir: string,
  context: {
    scope: SnapshotScope;
    skipUnreadableNonCritical: boolean;
    skippedFiles: SnapshotSkippedEntry[];
  },
  relPrefix = ''
): Promise<number> {
  let entries;
  try {
    entries = await fs.readdir(srcDir, { withFileTypes: true });
  } catch (err) {
    if (
      relPrefix &&
      context.skipUnreadableNonCritical &&
      !isCriticalSnapshotPath(relPrefix) &&
      isRecoverableSnapshotReadError(err)
    ) {
      context.skippedFiles.push({
        relPath: relPrefix,
        reason: err instanceof Error ? err.message : String(err)
      });
      return 0;
    }
    throw relPrefix ? formatSnapshotEntryError(relPrefix, err) : err;
  }

  await fs.mkdir(destDir, { recursive: true });

  const subDirs: Array<{ entryRel: string; srcPath: string; destPath: string }> = [];
  const leafEntries: Array<{
    entryRel: string;
    srcPath: string;
    destPath: string;
    kind: 'file' | 'symlink';
  }> = [];

  for (const entry of entries) {
    const entryRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (isBackupExcludedEntry(entry.name, entryRel, { scope: context.scope })) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      subDirs.push({ entryRel, srcPath, destPath });
    } else if (entry.isFile()) {
      leafEntries.push({ entryRel, srcPath, destPath, kind: 'file' });
    } else if (entry.isSymbolicLink()) {
      leafEntries.push({ entryRel, srcPath, destPath, kind: 'symlink' });
    }
  }

  let count = 0;
  await runWithConcurrency(leafEntries, COPY_CONCURRENCY, async (item) => {
    const copied = await copySingleSnapshotEntry({
      ...item,
      skipUnreadableNonCritical: context.skipUnreadableNonCritical,
      skippedFiles: context.skippedFiles
    });
    count += copied;
  });

  for (const dir of subDirs) {
    count += await copyDirectoryFiltered(dir.srcPath, dir.destPath, context, dir.entryRel);
  }

  return count;
}

export async function snapshotSpace(
  spaceDir: string,
  options: SnapshotOptions = {}
): Promise<SnapshotResult> {
  const resolvedSpaceDir = path.resolve(spaceDir);
  let stat;
  try {
    stat = await fs.stat(resolvedSpaceDir);
  } catch {
    throw new Error(`Cannot snapshot missing space directory: ${resolvedSpaceDir}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`Space path is not a directory: ${resolvedSpaceDir}`);
  }

  const scope: SnapshotScope = options.scope ?? 'full';
  const skipUnreadableNonCritical = Boolean(options.skipUnreadableNonCritical);
  const skippedFiles: SnapshotSkippedEntry[] = [];

  const backupsRoot = path.join(resolvedSpaceDir, '.backups');
  const backupDir = await resolveUniqueBackupDir(backupsRoot);

  try {
    const fileCount = await copyDirectoryFiltered(resolvedSpaceDir, backupDir, {
      scope,
      skipUnreadableNonCritical,
      skippedFiles
    });
    return {
      backupDir,
      fileCount,
      ...(skippedFiles.length > 0 ? { skippedFiles } : {})
    };
  } catch (err) {
    await fs.rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
    throw new Error(
      `Backup snapshot failed before migration: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}
