import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isPrivatePath, isReadableFolder, isPersonalBill } from '../../core/connectors/local-files.js';
import { SecurityError } from '../../core/schema/paths.js';
import type {
  ConnectorAdapter,
  ConnectorSyncContext,
  ConnectorSyncOutput,
  ConnectorTestResult,
  IngestedDocument
} from '../../core/connectors/types.js';
import { parseLocalFileBuffer } from './parsers.js';

const DEFAULT_EXTENSIONS = ['.md', '.markdown', '.txt', '.docx', '.pdf', '.html', '.htm', '.json', '.csv'];
const DEFAULT_EXCLUDES = [
  'node_modules',
  '.git',
  '.obsidian',
  '.trash',
  'dist',
  '.DS_Store',
  '.secrets',
  '.vault',
  '.backups',
  '.ssh',
  '.gnupg',
  '.aws'
];
const HARD_EXCLUDES = new Set(['.secrets', '.vault', '.git', '.ssh', '.gnupg', '.aws', '.backups']);

function isProtectedLocalDocsName(name: string): boolean {
  const lower = name.toLowerCase();
  if (HARD_EXCLUDES.has(name) || HARD_EXCLUDES.has(lower)) return true;
  if (
    lower === 'vault.enc.json' ||
    lower === 'bills.enc.json' ||
    lower.endsWith('.vault.enc.json') ||
    lower.endsWith('.bills.enc.json') ||
    /\.vault\.plain\.[a-z0-9]+$/.test(lower) ||
    lower.startsWith('czero-vault-plaintext-')
  ) {
    return true;
  }
  return false;
}

function isProtectedLocalDocsPath(targetPath: string, spaceDir?: string): boolean {
  const resolved = path.resolve(targetPath);
  const segments = resolved.split(/[/\\]/).filter(Boolean);
  for (const seg of segments) {
    if (isProtectedLocalDocsName(seg)) return true;
  }
  if (spaceDir) {
    const resolvedSpace = path.resolve(spaceDir);
    for (const protectedFolder of ['.secrets', '.vault']) {
      const protectedAbs = path.resolve(resolvedSpace, protectedFolder);
      const prefix = protectedAbs.endsWith(path.sep) ? protectedAbs : `${protectedAbs}${path.sep}`;
      if (resolved === protectedAbs || resolved.startsWith(prefix)) {
        return true;
      }
    }
  }
  return false;
}

interface FileCursorEntry {
  mtimeMs: number;
  size: number;
  sha256: string;
}

function expandHomeDir(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

function normalizeList(value: unknown, fallback: string[]): string[] {
  if (Array.isArray(value)) {
    const items = value.map((v) => String(v).trim()).filter(Boolean);
    return items.length > 0 ? items : fallback;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const items = value
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
    return items.length > 0 ? items : fallback;
  }
  return fallback;
}

function resolveLocalDocsConfig(settings: Record<string, unknown>) {
  const rawDirs = normalizeList(settings.directories, []);
  const directories = rawDirs.map(expandHomeDir);
  const extensions = new Set(
    normalizeList(settings.extensions, DEFAULT_EXTENSIONS).map((ext) =>
      ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`
    )
  );
  const excludePatterns = new Set([
    ...normalizeList(settings.excludePatterns, DEFAULT_EXCLUDES),
    ...HARD_EXCLUDES
  ]);
  const maxFileSizeMb = Number.isFinite(Number(settings.maxFileSizeMb)) && Number(settings.maxFileSizeMb) > 0
    ? Number(settings.maxFileSizeMb)
    : 15;
  const maxFilesPerSync = Number.isFinite(Number(settings.maxFilesPerSync)) && Number(settings.maxFilesPerSync) > 0
    ? Math.max(1, Math.min(Math.floor(Number(settings.maxFilesPerSync)), 1000))
    : 200;

  return {
    directories,
    extensions,
    excludePatterns,
    maxBytes: Math.floor(maxFileSizeMb * 1024 * 1024),
    maxFilesPerSync
  };
}

function shouldExcludeName(name: string, excludePatterns: Set<string>): boolean {
  if (isProtectedLocalDocsName(name) || isPrivatePath(name) || isPersonalBill(name)) return true;
  if (excludePatterns.has(name)) return true;
  return false;
}

async function scanDirectoryRecursive(
  rootDir: string,
  extensions: Set<string>,
  excludePatterns: Set<string>,
  maxBytes: number,
  maxScan: number,
  spaceDir?: string
): Promise<Array<{ fullPath: string; relativePath: string; mtimeMs: number; size: number }>> {
  if (isProtectedLocalDocsPath(rootDir, spaceDir) || !(await isReadableFolder(rootDir))) {
    return [];
  }
  const results: Array<{ fullPath: string; relativePath: string; mtimeMs: number; size: number }> = [];

  const walk = async (currentDir: string, depth: number): Promise<void> => {
    if (depth > 12 || results.length >= maxScan) return;
    if (isProtectedLocalDocsPath(currentDir, spaceDir) || (spaceDir && path.resolve(currentDir) === path.resolve(spaceDir))) return;
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (results.length >= maxScan) break;
      if (entry.isSymbolicLink()) continue;
      if (shouldExcludeName(entry.name, excludePatterns)) continue;

      const fullPath = path.join(currentDir, entry.name);
      if (isProtectedLocalDocsPath(fullPath, spaceDir)) continue;
      if (entry.isDirectory()) {
        if (/^(?:WeChat Files|xwechat_files)$/i.test(entry.name)) continue;
        await walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!extensions.has(ext)) continue;
        try {
          const stat = await fs.stat(fullPath);
          if (stat.size <= 0 || stat.size > maxBytes) continue;
          results.push({
            fullPath,
            relativePath: path.relative(rootDir, fullPath).split(path.sep).join('/'),
            mtimeMs: Math.floor(stat.mtimeMs),
            size: stat.size
          });
        } catch {
          // Skip unreadable file
        }
      }
    }
  };

  await walk(rootDir, 0);
  return results;
}

export const localDocsAdapter: ConnectorAdapter = {
  id: 'local-docs',

  async testConnection(
    settings: Record<string, unknown>,
    _secrets: Record<string, string>,
    context: { spaceDir: string; cursor?: Record<string, unknown> }
  ): Promise<ConnectorTestResult> {
    const cfg = resolveLocalDocsConfig(settings);
    if (cfg.directories.length === 0) {
      return {
        ok: false,
        summary: '请至少配置一个本地文档目录',
        hint: '例如 ~/Documents/Notes 或你的 Obsidian Vault 目录绝对路径。'
      };
    }

    for (const dir of cfg.directories) {
      if (isProtectedLocalDocsPath(dir, context?.spaceDir)) {
        throw new SecurityError('禁止将本地文档扫描目录指向受保护的密钥/凭据目录（.vault / .secrets / .ssh）。');
      }
    }

    const missing: string[] = [];
    const scannedCounts: Record<string, number> = {};
    const seen = new Set<string>();
    const previous = (context?.cursor?.files ?? {}) as Record<string, FileCursorEntry>;
    let pendingCount = 0;
    let scanLimitReached = false;
    const limit = Math.max(cfg.maxFilesPerSync * 40, 10_000);

    for (const dir of cfg.directories) {
      try {
        const stat = await fs.stat(dir);
        if (!stat.isDirectory()) {
          missing.push(`${dir}（不是文件夹）`);
          continue;
        }
        const files = await scanDirectoryRecursive(
          dir,
          cfg.extensions,
          cfg.excludePatterns,
          cfg.maxBytes,
          limit,
          context?.spaceDir
        );
        scanLimitReached ||= files.length >= limit;
        const start = seen.size;
        for (const file of files) {
          if (seen.has(file.fullPath)) continue;
          seen.add(file.fullPath);
          const prev = previous[file.fullPath];
          if (!prev || prev.mtimeMs !== file.mtimeMs || prev.size !== file.size) pendingCount++;
        }
        scannedCounts[dir] = seen.size - start;
      } catch {
        missing.push(dir);
      }
    }

    if (missing.length === cfg.directories.length) {
      return {
        ok: false,
        summary: `未找到可读取的目录：${missing.join('、')}`,
        hint: '请检查目录路径拼写是否正确，并确认当前系统用户对该目录有只读权限。'
      };
    }

    const totalMatched = seen.size;
    const partialWarn = missing.length > 0 ? `（注意：${missing.length} 个目录不存在已忽略）` : '';
    return {
      ok: true,
      summary: `检测成功！扫描到 ${totalMatched} 个可索引文档${partialWarn}。`,
      details: {
        directories: scannedCounts,
        missing,
        totalMatched, pendingCount, scanLimitReached, batchSize: cfg.maxFilesPerSync
      }
    };
  },

  async sync(
    settings: Record<string, unknown>,
    _secrets: Record<string, string>,
    cursor: Record<string, unknown>,
    context: ConnectorSyncContext
  ): Promise<ConnectorSyncOutput> {
    const cfg = resolveLocalDocsConfig(settings);
    if (cfg.directories.length === 0) {
      return {
        documents: [],
        nextCursor: cursor,
        fetchedCount: 0,
        summary: '尚未配置本地文档目录'
      };
    }

    const prevFiles: Record<string, FileCursorEntry> =
      context.mode === 'full' || !cursor.files || typeof cursor.files !== 'object'
        ? {}
        : { ...(cursor.files as Record<string, FileCursorEntry>) };

    const nextFiles: Record<string, FileCursorEntry> = { ...prevFiles };
    const documents: IngestedDocument[] = [];
    let scannedCount = 0;
    let skippedUnchanged = 0;
    const seen = new Set<string>();

    for (const rootDir of cfg.directories) {
      if (isProtectedLocalDocsPath(rootDir, context.spaceDir)) {
        continue;
      }
      let stat;
      try {
        stat = await fs.stat(rootDir);
        if (!stat.isDirectory()) continue;
      } catch {
        continue;
      }

      const files = await scanDirectoryRecursive(
        rootDir,
        cfg.extensions,
        cfg.excludePatterns,
        cfg.maxBytes,
        Math.max(cfg.maxFilesPerSync * 40, 10_000),
        context.spaceDir
      );

      // Prioritize newly added / modified files (newest first) so periodic incremental
      // syncs always capture fresh edits even in large vaults exceeding maxFilesPerSync.
      files.sort((a, b) => {
        const aPrev = prevFiles[a.fullPath];
        const bPrev = prevFiles[b.fullPath];
        const aUnchanged =
          context.mode === 'incremental' &&
          Boolean(aPrev && aPrev.mtimeMs === a.mtimeMs && aPrev.size === a.size);
        const bUnchanged =
          context.mode === 'incremental' &&
          Boolean(bPrev && bPrev.mtimeMs === b.mtimeMs && bPrev.size === b.size);
        if (aUnchanged !== bUnchanged) {
          return aUnchanged ? 1 : -1;
        }
        return b.mtimeMs - a.mtimeMs;
      });

      for (const item of files) {
        if (documents.length >= cfg.maxFilesPerSync) break;
        if (seen.has(item.fullPath)) continue;
        seen.add(item.fullPath);
        scannedCount += 1;

        const key = item.fullPath;
        const prev = prevFiles[key];
        if (
          context.mode === 'incremental' &&
          prev &&
          prev.mtimeMs === item.mtimeMs &&
          prev.size === item.size
        ) {
          skippedUnchanged += 1;
          continue;
        }

        let buffer: Buffer;
        try {
          buffer = await fs.readFile(item.fullPath);
        } catch {
          continue;
        }

        const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
        if (context.mode === 'incremental' && prev && prev.sha256 === sha256) {
          // Content unchanged even though mtime changed; refresh cursor mtime
          nextFiles[key] = { mtimeMs: item.mtimeMs, size: item.size, sha256 };
          skippedUnchanged += 1;
          continue;
        }

        const fallbackIso = new Date(item.mtimeMs).toISOString();
        const parsed = parseLocalFileBuffer(item.fullPath, buffer, fallbackIso);

        const pathHash = crypto.createHash('sha1').update(item.fullPath).digest('hex').slice(0, 12);
        const externalId = `local:${pathHash}:${item.relativePath}`;

        documents.push({
          connectorId: 'local-docs',
          sourceType: parsed.sourceType,
          externalId,
          title: parsed.title,
          content: parsed.content,
          author: parsed.author,
          occurredAt: parsed.occurredAt ?? fallbackIso,
          tags: parsed.tags,
          meta: {
            ...parsed.meta,
            rootDir,
            relativePath: item.relativePath,
            filePath: item.fullPath,
            sizeBytes: item.size,
            sha256
          }
        });

        nextFiles[key] = { mtimeMs: item.mtimeMs, size: item.size, sha256 };
      }
    }

    return {
      documents,
      nextCursor: { files: nextFiles },
      fetchedCount: scannedCount,
      summary: `扫描 ${scannedCount} 个文件：新增/更新 ${documents.length} 篇，跳过未变更 ${skippedUnchanged} 篇`
    };
  }
};

export * from './parsers.js';
