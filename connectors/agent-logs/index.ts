import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  discoverAgentLogSources,
  type AgentLogPlatformId
} from '../../core/connectors/discovery.js';
import type {
  ConnectorAdapter,
  ConnectorSyncContext,
  ConnectorSyncOutput,
  ConnectorTestResult,
  IngestedDocument
} from '../../core/connectors/types.js';
import {
  isSensitiveAgentFilePath,
  parseAgentSessionBuffer
} from './parser.js';

const DEFAULT_SOURCES: readonly AgentLogPlatformId[] = [
  'codex',
  'claude-code',
  'opencode',
  'antigravity',
  'cursor'
];

const MAX_SCAN = 20_000;
const SUPPORTED_LOG_EXTENSIONS = new Set(['.jsonl', '.json', '.md', '.markdown', '.txt']);

interface FileCursorEntry {
  mtimeMs: number;
  size: number;
  sha256: string;
}

export interface AgentLogTargetDir {
  discovered?: boolean;
  dir: string;
  agentHint?: string;
}

function expandHomeDir(rawPath: string, homeDir: string = os.homedir()): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return homeDir;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(homeDir, trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

function normalizeStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function inferAgentHintFromPath(dirPath: string): AgentLogPlatformId | undefined {
  const norm = dirPath.replace(/\\/g, '/').toLowerCase();
  if (norm.includes('/.gemini/antigravity/') || norm.endsWith('/antigravity/brain')) {
    return 'antigravity';
  }
  if (norm.includes('/.codex/')) {
    return 'codex';
  }
  if (norm.includes('/.claude/')) {
    return 'claude-code';
  }
  if (norm.includes('/opencode/')) {
    return 'opencode';
  }
  if (norm.includes('/cursor/')) {
    return 'cursor';
  }
  if (norm.includes('/.gemini/')) {
    return 'gemini-cli';
  }
  return undefined;
}

export async function resolveAgentLogTargets(
  settings: Record<string, unknown>,
  options?: { homeDir?: string; platform?: NodeJS.Platform }
): Promise<AgentLogTargetDir[]> {
  const homeDir = options?.homeDir ?? os.homedir();
  const explicitDirs = normalizeStringList(settings.directories).map((d) =>
    expandHomeDir(d, homeDir)
  );
  const rawSources = normalizeStringList(settings.sources).map((s) => s.toLowerCase());

  const targets: AgentLogTargetDir[] = [];
  const targetByPath = new Map<string, AgentLogTargetDir>();

  for (const dir of explicitDirs) {
    const resolved = path.resolve(dir);
    if (targetByPath.has(resolved)) continue;
    const entry: AgentLogTargetDir = {
      dir: resolved,
      agentHint: inferAgentHintFromPath(resolved)
    };
    targetByPath.set(resolved, entry);
    targets.push(entry);
  }

  // If explicit directories were NOT supplied (or sources were explicitly requested), discover matching local agent logs
  const requestedSources =
    rawSources.length > 0
      ? new Set(rawSources)
      : explicitDirs.length === 0
        ? new Set<string>(DEFAULT_SOURCES)
        : new Set<string>();

  if (requestedSources.size > 0) {
    const discovered = await discoverAgentLogSources(
      homeDir, options?.platform ?? process.platform, undefined, requestedSources
    );
    for (const src of discovered) {
      const resolved = path.resolve(src.path);
      const existing = targetByPath.get(resolved);
      if (existing) {
        if (!existing.agentHint) {
          existing.agentHint = src.agentId;
        }
        continue;
      }
      const entry: AgentLogTargetDir = { dir: resolved, agentHint: src.agentId, discovered: true };
      targetByPath.set(resolved, entry);
      targets.push(entry);
    }
  }

  return targets;
}

interface ScannedLogFile {
  fullPath: string;
  rootDir: string;
  relativePath: string;
  agentHint?: string;
  mtimeMs: number;
  size: number;
}

interface ScanAgentLogsResult {
  files: ScannedLogFile[];
  limitedSources: string[];
}

async function scanAgentLogFiles(
  targets: AgentLogTargetDir[],
  options: {
    maxBytes: number;
    cutoffMs: number;
    maxPerSource?: number;
  }
): Promise<ScanAgentLogsResult> {
  const maxPerSource = options.maxPerSource ?? MAX_SCAN;
  const files: ScannedLogFile[] = [];
  const seen = new Set<string>();
  const countBySource = new Map<string, number>();
  const limitedSourceSet = new Set<string>();

  for (const target of targets) {
    let stat;
    try {
      if (isSensitiveAgentFilePath(await fs.realpath(target.dir))) continue;
      stat = await fs.lstat(target.dir);
      if (!stat.isDirectory()) continue;
    } catch {
      continue;
    }

    const sourceKey = target.agentHint ?? 'custom';
    const isSourceCapped = () => (countBySource.get(sourceKey) ?? 0) >= maxPerSource;

    const walk = async (currentDir: string, depth: number): Promise<void> => {
      if (depth > 6) return;
      if (isSourceCapped()) {
        limitedSourceSet.add(sourceKey);
        return;
      }
      if (isSensitiveAgentFilePath(currentDir)) return;

      let entries;
      try {
        entries = await fs.readdir(currentDir, { withFileTypes: true });
      } catch {
        return;
      }

      // At the root of a session archive (e.g. ~/.gemini/antigravity/brain or ~/.codex/sessions),
      // prioritize recently modified subdirectories so fresh sessions are visited first even in large archives.
      if (depth === 0 && entries.length > 1) {
        const enriched = await Promise.all(
          entries.map(async (entry) => {
            if (!entry.isDirectory() || entry.isSymbolicLink()) {
              return { entry, mtimeMs: Number.MAX_SAFE_INTEGER };
            }
            try {
              const s = await fs.stat(path.join(currentDir, entry.name));
              return { entry, mtimeMs: s.mtimeMs };
            } catch {
              return { entry, mtimeMs: 0 };
            }
          })
        );
        enriched.sort((a, b) => b.mtimeMs - a.mtimeMs);
        entries = enriched.map((item) => item.entry);
      }

      const inSystemGenerated = path.basename(currentDir) === '.system_generated';

      for (const entry of entries) {
        if (isSourceCapped()) {
          limitedSourceSet.add(sourceKey);
          break;
        }
        if (entry.isSymbolicLink()) continue;
        const fullPath = path.join(currentDir, entry.name);
        if (isSensitiveAgentFilePath(fullPath) || seen.has(fullPath)) continue;

        if (entry.isDirectory()) {
          if (entry.name.startsWith('.') && entry.name !== '.system_generated') {
            continue;
          }
          if (entry.name === 'scratch') continue;
          // Inside Antigravity's .system_generated, only logs/ holds conversation transcripts
          // (skip steps/, messages/, subagents/, tasks/, swarm/ tool-output dumps).
          if (target.agentHint === 'antigravity' && inSystemGenerated && entry.name !== 'logs') {
            continue;
          }
          await walk(fullPath, depth + 1);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (!SUPPORTED_LOG_EXTENSIONS.has(ext)) continue;
          if (target.discovered && target.agentHint === 'cursor' && !fullPath.includes('transcripts')) continue;
          if (target.discovered && target.agentHint === 'gemini-cli' && !fullPath.includes(`${path.sep}chats${path.sep}`)) continue;
          // For Antigravity brain dirs, only index compact transcript.jsonl & markdown notes,
          // skipping raw internal json metadata, verbose transcript_full.jsonl, and .txt tool dumps.
          if (
            target.agentHint === 'antigravity' &&
            entry.name !== 'transcript.jsonl' &&
            ext !== '.md' &&
            ext !== '.markdown'
          ) {
            continue;
          }
          try {
            const fileStat = await fs.stat(fullPath);
            if (fileStat.size <= 0 || fileStat.size > options.maxBytes) continue;
            if (options.cutoffMs > 0 && fileStat.mtimeMs < options.cutoffMs) continue;
            seen.add(fullPath);
            countBySource.set(sourceKey, (countBySource.get(sourceKey) ?? 0) + 1);
            files.push({
              fullPath,
              rootDir: target.dir,
              relativePath: path.relative(target.dir, fullPath).split(path.sep).join('/'),
              agentHint: target.agentHint,
              mtimeMs: Math.floor(fileStat.mtimeMs),
              size: fileStat.size
            });
          } catch {
            // Skip unreadable file
          }
        }
      }
    };

    await walk(target.dir, 0);
  }

  // Most recent sessions first so users see fresh AI discussions immediately
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { files, limitedSources: [...limitedSourceSet] };
}

function resolveAgentLogsLimits(settings: Record<string, unknown>, now: Date) {
  const lookbackDays =
    Number.isFinite(Number(settings.lookbackDays)) && Number(settings.lookbackDays) >= 0
      ? Number(settings.lookbackDays)
      : 90;
  const maxSessionsPerSync =
    Number.isFinite(Number(settings.maxSessionsPerSync)) &&
    Number(settings.maxSessionsPerSync) > 0
      ? Math.max(1, Math.min(Math.floor(Number(settings.maxSessionsPerSync)), 500))
      : 80;
  const maxFileSizeMb =
    Number.isFinite(Number(settings.maxFileSizeMb)) && Number(settings.maxFileSizeMb) > 0
      ? Math.min(Number(settings.maxFileSizeMb), 50)
      : 10;
  const redactSecrets = settings.redactSecrets !== false;
  const cutoffMs =
    lookbackDays > 0 ? now.getTime() - lookbackDays * 24 * 60 * 60 * 1000 : 0;

  return {
    lookbackDays,
    maxSessionsPerSync,
    maxBytes: Math.floor(maxFileSizeMb * 1024 * 1024),
    redactSecrets,
    cutoffMs
  };
}

/** Read-only export uses the same filters as import, always with redaction.
 * Only emit the parsed title, timestamp and conversation summary. */
export async function* exportAgentSessionSummaries(settings: Record<string, unknown>) {
  const targets = await resolveAgentLogTargets(settings);
  const { files } = await scanAgentLogFiles(targets, resolveAgentLogsLimits(settings, new Date()));
  for (const item of files) {
    const buffer = await fs.readFile(item.fullPath).catch(() => null);
    if (!buffer) continue;
    const parsed = parseAgentSessionBuffer(item.fullPath, buffer, {
      fallbackIso: new Date(item.mtimeMs).toISOString(),
      agentHint: item.agentHint,
      redactSecrets: true
    });
    if (parsed) yield `# ${parsed.title}\n\n${parsed.occurredAt}\n\n${parsed.content}\n\n---\n\n`;
  }
}

export const agentLogsAdapter: ConnectorAdapter = {
  id: 'agent-logs',

  async testConnection(settings, _secrets, context): Promise<ConnectorTestResult> {
    const targets = await resolveAgentLogTargets(settings);
    const limits = resolveAgentLogsLimits(settings, new Date());
    const { files, limitedSources } = await scanAgentLogFiles(targets, limits);
    const previous = (context?.cursor?.files ?? {}) as Record<string, FileCursorEntry>;
    const requestedSources = normalizeStringList(settings.sources).map((s) => s.toLowerCase());
    const bySource: Record<string, number> = {};
    const perDir: Record<string, number> = {};
    let pendingCount = 0;
    for (const src of requestedSources) bySource[src] = 0;
    for (const t of targets) {
      perDir[t.dir] = 0;
      const source = t.agentHint ?? 'custom';
      if (!(source in bySource)) bySource[source] = 0;
    }
    for (const f of files) {
      perDir[f.rootDir] += 1;
      const source = f.agentHint ?? 'custom';
      bySource[source] = (bySource[source] ?? 0) + 1;
      const prev = previous[f.fullPath];
      if (!prev || prev.mtimeMs !== f.mtimeMs || prev.size !== f.size) pendingCount += 1;
    }

    return {
      ok: targets.length > 0,
      summary: targets.length
        ? `扫描到 ${targets.length} 个对话目录，共 ${files.length} 个会话文件。`
        : '未找到本机 AI 会话目录',
      details: {
        directories: perDir,
        bySource,
        totalMatched: files.length,
        pendingCount,
        scanLimitReached: limitedSources.length > 0,
        limitedSources,
        maxSessionsPerSync: limits.maxSessionsPerSync,
        redactSecrets: limits.redactSecrets
      }
    };
  },

  async sync(
    settings: Record<string, unknown>,
    _secrets: Record<string, string>,
    cursor: Record<string, unknown>,
    context: ConnectorSyncContext
  ): Promise<ConnectorSyncOutput> {
    const targets = await resolveAgentLogTargets(settings);
    if (targets.length === 0) {
      return {
        documents: [],
        nextCursor: cursor,
        fetchedCount: 0,
        summary: '未找到可扫描的本地 AI 对话目录'
      };
    }

    const limits = resolveAgentLogsLimits(settings, context.now);
    const { files } = await scanAgentLogFiles(targets, limits);

    const prevFiles: Record<string, FileCursorEntry> =
      context.mode === 'full' || !cursor.files || typeof cursor.files !== 'object'
        ? {}
        : { ...(cursor.files as Record<string, FileCursorEntry>) };

    // Always evaluate newly added / updated sessions ahead of unchanged ones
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

    const nextFiles: Record<string, FileCursorEntry> = { ...prevFiles };
    const documents: IngestedDocument[] = [];
    let scannedCount = 0;
    let skippedUnchanged = 0;
    let filteredNoise = 0;

    for (const item of files) {
      if (documents.length >= limits.maxSessionsPerSync) break;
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
        nextFiles[key] = { mtimeMs: item.mtimeMs, size: item.size, sha256 };
        skippedUnchanged += 1;
        continue;
      }

      const fallbackIso = new Date(item.mtimeMs).toISOString();
      const parsed = parseAgentSessionBuffer(item.fullPath, buffer, {
        fallbackIso,
        agentHint: item.agentHint,
        redactSecrets: limits.redactSecrets
      });

      nextFiles[key] = { mtimeMs: item.mtimeMs, size: item.size, sha256 };

      if (!parsed) {
        filteredNoise += 1;
        continue;
      }

      const pathHash = crypto.createHash('sha1').update(item.fullPath).digest('hex').slice(0, 12);
      const externalId = `agentlog:${parsed.agentId}:${pathHash}`;

      documents.push({
        connectorId: 'agent-logs',
        sourceType: 'agent-session',
        externalId,
        title: parsed.title,
        content: parsed.content,
        author: parsed.agentName,
        occurredAt: parsed.occurredAt,
        tags: parsed.tags,
        meta: {
          ...parsed.meta,
          rootDir: item.rootDir,
          relativePath: item.relativePath,
          sizeBytes: item.size,
          sha256
        }
      });
    }

    return {
      documents,
      nextCursor: { files: nextFiles },
      fetchedCount: scannedCount,
      filteredNoise,
      summary: `扫描 ${scannedCount} 个会话文件：新增/更新 ${documents.length} 篇，跳过未变更 ${skippedUnchanged} 篇，过滤空/噪声会话 ${filteredNoise} 个`
    };
  }
};

export * from './parser.js';
