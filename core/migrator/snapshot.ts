import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NOTIFICATIONS_DIR_NAME, NOTIFICATIONS_SCHEDULE_FILE } from '../notifications/types.js';
import {
  LOCAL_ONLY_MEDIA_DIR_NAME,
  isSyncExcludedExtension
} from '../sync/exclusions.js';

const schedulePath = `${NOTIFICATIONS_DIR_NAME}/${NOTIFICATIONS_SCHEDULE_FILE}`;

export interface SnapshotResult {
  backupDir: string;
  fileCount: number;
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

export function isBackupExcludedEntry(name: string, relPath?: string): boolean {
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
    name.startsWith('.tmp-') ||
    name.includes('.tmp-') ||
    isSyncExcludedExtension(name)
  ) {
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

async function copyDirectoryFiltered(
  srcDir: string,
  destDir: string,
  relPrefix = ''
): Promise<number> {
  await fs.mkdir(destDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  let count = 0;

  for (const entry of entries) {
    const entryRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (isBackupExcludedEntry(entry.name, entryRel)) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      count += await copyDirectoryFiltered(srcPath, destPath, entryRel);
    } else if (entry.isFile()) {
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
      count += 1;
    } else if (entry.isSymbolicLink()) {
      const linkTarget = await fs.readlink(srcPath);
      await fs.symlink(linkTarget, destPath);
      count += 1;
    }
  }

  return count;
}

export async function snapshotSpace(spaceDir: string): Promise<SnapshotResult> {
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

  const backupsRoot = path.join(resolvedSpaceDir, '.backups');
  const backupDir = await resolveUniqueBackupDir(backupsRoot);

  try {
    const fileCount = await copyDirectoryFiltered(resolvedSpaceDir, backupDir);
    return { backupDir, fileCount };
  } catch (err) {
    await fs.rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
    throw new Error(
      `Backup snapshot failed before migration: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}
