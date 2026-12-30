import fsSync from 'node:fs';
import path from 'node:path';
import { CURRENT_SCHEMA_VERSION } from '../schema/index.js';

function compareSemverLocal(a: string, b: string): number {
  const re = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/;
  const ma = re.exec(a.trim());
  const mb = re.exec(b.trim());
  if (!ma || !mb) return a.localeCompare(b);
  for (let i = 1; i <= 3; i += 1) {
    const na = Number(ma[i]);
    const nb = Number(mb[i]);
    if (na !== nb) return na > nb ? 1 : -1;
  }
  const pa = ma[4] ?? null;
  const pb = mb[4] ?? null;
  if (pa === pb) return 0;
  if (pa === null) return 1;
  if (pb === null) return -1;
  return pa.localeCompare(pb);
}

/**
 * Semantic version of the additive-only MCP tool & prompt contract.
 * Minor bumps indicate backward-compatible additions; major bumps are reserved
 * for coordinated breaking changes with at least one release cycle of aliases.
 */
export const MCP_CONTRACT_VERSION = '2.0.0' as const;

/**
 * Permanently frozen compiled stdio entrypoint path referenced by external
 * Agent MCP configs (Antigravity, Codex, Claude Code, Cursor, WorkBuddy, OpenCode).
 * Even if internal modules are refactored, this compiled path MUST remain stable.
 */
export const MCP_STABLE_ENTRYPOINT_REL_PATH = 'dist/server/core/mcp-server/index.js' as const;

export const MCP_STABLE_ENTRYPOINT_SEGMENTS = [
  'dist',
  'server',
  'core',
  'mcp-server',
  'index.js'
] as const;

export const MCP_VERSION_FALLBACK = '2.0.0' as const;

export type McpVersionDriftReason =
  | 'kernel-upgraded'
  | 'schema-ahead'
  | 'kernel-and-schema';

export interface McpVersionDriftInfo {
  detected: true;
  reason: McpVersionDriftReason;
  runningVersion: string;
  diskVersion: string;
  startedSchemaVersion: string;
  spaceSchemaVersion?: string;
  reconnectRequired: true;
  message: string;
}

export interface McpRuntimeInfo {
  serverVersion: string;
  diskVersion: string;
  contractVersion: string;
  schemaVersion: string;
  stableEntrypoint: string;
  versionDriftDetected: boolean;
  versionDrift?: McpVersionDriftInfo;
}

export interface McpRuntimeNotice {
  code: 'KERNEL_VERSION_DRIFT';
  runningVersion: string;
  diskVersion: string;
  startedSchemaVersion: string;
  spaceSchemaVersion?: string;
  reconnectRequired: true;
  message: string;
}

interface StatCachedString {
  mtimeMs: number;
  size: number;
  value: string | null;
}

const packageVersionCache = new Map<string, StatCachedString>();
const schemaVersionCache = new Map<string, StatCachedString>();

/**
 * Strictly read-only, stat-cached lookup of `<repoRoot>/package.json` version.
 * Never mutates disk and never throws.
 */
export function readDiskKernelVersion(
  repoRoot: string,
  fallback: string = MCP_VERSION_FALLBACK
): string {
  const pkgPath = path.join(repoRoot, 'package.json');
  try {
    const stat = fsSync.statSync(pkgPath);
    const cached = packageVersionCache.get(pkgPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.value ?? fallback;
    }
    const raw = fsSync.readFileSync(pkgPath, 'utf-8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    const version =
      typeof parsed.version === 'string' && parsed.version.trim().length > 0
        ? parsed.version.trim()
        : null;
    packageVersionCache.set(pkgPath, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      value: version
    });
    return version ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * Strictly read-only, zero-pollution lookup of `schemaVersion` from an initialized
 * user space (`layout.json` / `profile.json`). Returns null when uninitialized.
 */
export function readSpaceSchemaVersionReadOnly(spaceDir: string): string | null {
  for (const filename of ['layout.json', 'profile.json']) {
    const filePath = path.join(spaceDir, filename);
    try {
      if (!fsSync.existsSync(filePath)) continue;
      const stat = fsSync.statSync(filePath);
      const cached = schemaVersionCache.get(filePath);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        if (cached.value) return cached.value;
        continue;
      }
      const raw = fsSync.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as { schemaVersion?: unknown };
      const version =
        typeof parsed.schemaVersion === 'string' && parsed.schemaVersion.trim().length > 0
          ? parsed.schemaVersion.trim()
          : null;
      schemaVersionCache.set(filePath, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        value: version
      });
      if (version) return version;
    } catch {
      // Ignore unreadable or partially written files during passive checks
    }
  }
  return null;
}

export interface RuntimeVersionTracker {
  readonly startedKernelVersion: string;
  readonly startedSchemaVersion: string;
  getRuntimeInfo: () => McpRuntimeInfo;
}

export function createRuntimeVersionTracker(options: {
  repoRoot: string;
  spaceDir: string;
  startedKernelVersion?: string;
  startedSchemaVersion?: string;
}): RuntimeVersionTracker {
  const startedKernelVersion =
    options.startedKernelVersion?.trim() || readDiskKernelVersion(options.repoRoot);
  const startedSchemaVersion =
    options.startedSchemaVersion?.trim() || CURRENT_SCHEMA_VERSION;

  return {
    startedKernelVersion,
    startedSchemaVersion,
    getRuntimeInfo(): McpRuntimeInfo {
      const diskVersion = readDiskKernelVersion(options.repoRoot, startedKernelVersion);
      const spaceSchemaVersion = readSpaceSchemaVersionReadOnly(options.spaceDir);

      const kernelDrifted = diskVersion !== startedKernelVersion;
      const schemaAhead = Boolean(
        spaceSchemaVersion && compareSemverLocal(spaceSchemaVersion, startedSchemaVersion) > 0
      );

      if (!kernelDrifted && !schemaAhead) {
        return {
          serverVersion: startedKernelVersion,
          diskVersion,
          contractVersion: MCP_CONTRACT_VERSION,
          schemaVersion: startedSchemaVersion,
          stableEntrypoint: MCP_STABLE_ENTRYPOINT_REL_PATH,
          versionDriftDetected: false
        };
      }

      const reason: McpVersionDriftReason =
        kernelDrifted && schemaAhead
          ? 'kernel-and-schema'
          : kernelDrifted
            ? 'kernel-upgraded'
            : 'schema-ahead';

      const message =
        reason === 'schema-ahead'
          ? `工作台本地数据格式已升级至 schemaVersion ${spaceSchemaVersion}（当前常驻 MCP 进程内置 ${startedSchemaVersion}）。请在本地 AI 客户端中刷新或重连 czero-workbench MCP 服务后再继续操作。`
          : `工作台内核已从 v${startedKernelVersion} 变更至 v${diskVersion}，但当前常驻 MCP 子进程仍在运行旧版代码。请在本地 AI 客户端中刷新/重连 czero-workbench MCP 服务（或重启客户端）以加载新版能力与数据结构。`;

      const versionDrift: McpVersionDriftInfo = {
        detected: true,
        reason,
        runningVersion: startedKernelVersion,
        diskVersion,
        startedSchemaVersion,
        ...(spaceSchemaVersion ? { spaceSchemaVersion } : {}),
        reconnectRequired: true,
        message
      };

      return {
        serverVersion: startedKernelVersion,
        diskVersion,
        contractVersion: MCP_CONTRACT_VERSION,
        schemaVersion: startedSchemaVersion,
        stableEntrypoint: MCP_STABLE_ENTRYPOINT_REL_PATH,
        versionDriftDetected: true,
        versionDrift
      };
    }
  };
}

export function toMcpRuntimeNotice(drift: McpVersionDriftInfo): McpRuntimeNotice {
  return {
    code: 'KERNEL_VERSION_DRIFT',
    runningVersion: drift.runningVersion,
    diskVersion: drift.diskVersion,
    startedSchemaVersion: drift.startedSchemaVersion,
    ...(drift.spaceSchemaVersion ? { spaceSchemaVersion: drift.spaceSchemaVersion } : {}),
    reconnectRequired: true,
    message: drift.message
  };
}

/**
 * Non-breaking additive alias normalizer for `pack*` / `plugin*` terminology evolution.
 * Canonical `pack*` keys always take precedence when both are present.
 */
export function normalizePackPluginAliases(
  rawInput: unknown,
  aliases: ReadonlyArray<{ alias: string; canonical: string }>
): unknown {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return rawInput;
  }
  const source = rawInput as Record<string, unknown>;
  let cloned: Record<string, unknown> | null = null;

  for (const { alias, canonical } of aliases) {
    if (source[canonical] === undefined && source[alias] !== undefined) {
      if (!cloned) {
        cloned = { ...source };
      }
      cloned[canonical] = source[alias];
    }
  }

  return cloned ?? rawInput;
}
