import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SecurityError, atomicWriteFile, resolveRepoRoot } from '../schema/paths.js';
import { resolveMcpEntrypoint, resolveMcpNodeCommand } from './adapters.js';
import {
  LocalAgentIdSchema,
  type AgentMcpInspectOptions,
  type AgentMcpStatus,
  type LinkAgentMcpOptions,
  type LinkAgentMcpResult,
  type LocalAgentId
} from './types.js';

const SERVER_KEY_KEBAB = 'czero-workbench';
const SERVER_KEY_SNAKE = 'czero_workbench';

interface AgentMcpTargetResolution {
  canAutoLink: boolean;
  format: 'toml' | 'json';
  schemaKind: 'codex-toml' | 'standard-mcp-servers' | 'opencode-mcp-servers';
  primaryPath: string | null;
  inspectPaths: string[];
  legacyInspectPaths?: string[];
}

export interface InspectedCodexMcpServer {
  found: boolean;
  command: string | null;
  args: string[];
  entrypoint: string | null;
  spaceDir: string | null;
}

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function shellQuote(value: string): string {
  if (/^[a-zA-Z0-9_./:-]+$/.test(value)) {
    return value;
  }
  return `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
}

function normalizePathForCompare(rawPath: string | null | undefined): string | null {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  return path.resolve(trimmed);
}

function assertSafeTargetPath(targetPath: string, spaceDir: string): void {
  if (!targetPath || targetPath.includes('\0')) {
    throw new SecurityError('Invalid MCP config target path.');
  }
  const resolvedTarget = path.resolve(targetPath);
  for (const protectedName of ['.secrets', '.vault'] as const) {
    const protectedDir = path.resolve(spaceDir, protectedName);
    const protectedPrefix = protectedDir.endsWith(path.sep)
      ? protectedDir
      : `${protectedDir}${path.sep}`;
    if (
      resolvedTarget === protectedDir ||
      resolvedTarget.startsWith(protectedPrefix)
    ) {
      throw new SecurityError(
        `Refusing to inspect or write any file inside my-space/${protectedName}/.`
      );
    }
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

function fileExistsSync(filePath: string): boolean {
  try {
    return fsSync.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function formatBackupTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join('');
}

async function createTimestampedBackup(configPath: string): Promise<string> {
  const stamp = formatBackupTimestamp();
  let backupPath = `${configPath}.${stamp}.bak`;
  if (await fileExists(backupPath)) {
    const rand = crypto.randomBytes(2).toString('hex');
    backupPath = `${configPath}.${stamp}-${rand}.bak`;
  }
  await fs.copyFile(configPath, backupPath);
  return backupPath;
}

export function resolveAgentMcpConfigPath(
  agentId: LocalAgentId,
  options?: {
    homeDir?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    repoRoot?: string;
    configPathOverride?: string;
  }
): string | null {
  const resolution = resolveAgentMcpTargets(agentId, options);
  return resolution.primaryPath;
}

function resolveAgentMcpTargets(
  agentId: LocalAgentId,
  options?: {
    homeDir?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    repoRoot?: string;
    configPathOverride?: string;
  }
): AgentMcpTargetResolution {
  const homeDir = options?.homeDir ?? os.homedir();
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const repoRoot = options?.repoRoot
    ? path.resolve(options.repoRoot)
    : resolveRepoRoot(import.meta.url);

  if (options?.configPathOverride?.trim()) {
    const override = path.resolve(options.configPathOverride.trim());
    const format: 'toml' | 'json' = agentId === 'codex' ? 'toml' : 'json';
    const schemaKind =
      agentId === 'codex'
        ? 'codex-toml'
        : agentId === 'opencode'
          ? 'opencode-mcp-servers'
          : 'standard-mcp-servers';
    return {
      canAutoLink: true,
      format,
      schemaKind,
      primaryPath: override,
      inspectPaths: [override]
    };
  }

  switch (agentId) {
    case 'codex': {
      const primary = path.join(homeDir, '.codex', 'config.toml');
      return {
        canAutoLink: true,
        format: 'toml',
        schemaKind: 'codex-toml',
        primaryPath: primary,
        inspectPaths: [primary]
      };
    }

    case 'antigravity': {
      // Official global MCP path for Antigravity App, IDE, and `agy` CLI (`docs/mcp.md`):
      // Global: ~/.gemini/config/mcp_config.json
      // Workspace: <repoRoot>/.agents/mcp_config.json
      // Legacy (pre-2.x): ~/.gemini/antigravity/mcp_config.json -> flagged as needs-update
      const primary = path.join(homeDir, '.gemini', 'config', 'mcp_config.json');
      const workspaceMcp = path.join(repoRoot, '.agents', 'mcp_config.json');
      const legacyPath = path.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json');
      return {
        canAutoLink: true,
        format: 'json',
        schemaKind: 'standard-mcp-servers',
        primaryPath: primary,
        inspectPaths: [primary, workspaceMcp],
        legacyInspectPaths: [legacyPath]
      };
    }

    case 'claude': {
      const claudeJson = path.join(homeDir, '.claude.json');
      const claudeSettings = path.join(homeDir, '.claude', 'settings.json');
      const projectMcp = path.join(repoRoot, '.mcp.json');

      let primary = claudeJson;
      if (!fileExistsSync(claudeJson) && fileExistsSync(claudeSettings)) {
        try {
          const parsed = JSON.parse(fsSync.readFileSync(claudeSettings, 'utf-8'));
          if (asPlainObject(parsed)?.mcpServers) {
            primary = claudeSettings;
          }
        } catch {
          // keep default ~/.claude.json
        }
      }

      return {
        canAutoLink: true,
        format: 'json',
        schemaKind: 'standard-mcp-servers',
        primaryPath: primary,
        inspectPaths: [claudeJson, claudeSettings, projectMcp]
      };
    }

    case 'gemini': {
      const primary = path.join(homeDir, '.gemini', 'settings.json');
      return {
        canAutoLink: true,
        format: 'json',
        schemaKind: 'standard-mcp-servers',
        primaryPath: primary,
        inspectPaths: [primary]
      };
    }

    case 'opencode': {
      const xdgConfig = env.XDG_CONFIG_HOME?.trim();
      const defaultConfig = path.join(
        xdgConfig || path.join(homeDir, '.config'),
        'opencode',
        'opencode.json'
      );
      const winAppDataConfig =
        platform === 'win32'
          ? path.join(
              env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'),
              'opencode',
              'opencode.json'
            )
          : null;
      const primary =
        winAppDataConfig && !fileExistsSync(defaultConfig) && fileExistsSync(winAppDataConfig)
          ? winAppDataConfig
          : defaultConfig;
      const inspectPaths = [primary];
      if (winAppDataConfig && winAppDataConfig !== primary) {
        inspectPaths.push(winAppDataConfig);
      }
      inspectPaths.push(path.join(repoRoot, 'opencode.json'));
      return {
        canAutoLink: true,
        format: 'json',
        schemaKind: 'opencode-mcp-servers',
        primaryPath: primary,
        inspectPaths
      };
    }

    case 'cursor': {
      const primary = path.join(homeDir, '.cursor', 'mcp.json');
      const projectCursor = path.join(repoRoot, '.cursor', 'mcp.json');
      return {
        canAutoLink: true,
        format: 'json',
        schemaKind: 'standard-mcp-servers',
        primaryPath: primary,
        inspectPaths: [primary, projectCursor]
      };
    }

    case 'claude-desktop': {
      const primary =
        platform === 'darwin'
          ? path.join(
              homeDir,
              'Library',
              'Application Support',
              'Claude',
              'claude_desktop_config.json'
            )
          : platform === 'win32'
            ? path.join(
                env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'),
                'Claude',
                'claude_desktop_config.json'
              )
            : path.join(
                env.XDG_CONFIG_HOME || path.join(homeDir, '.config'),
                'Claude',
                'claude_desktop_config.json'
              );
      return {
        canAutoLink: true,
        format: 'json',
        schemaKind: 'standard-mcp-servers',
        primaryPath: primary,
        inspectPaths: [primary]
      };
    }

    case 'workbuddy':
    case 'deepseek-harness':
    case 'custom':
      return {
        canAutoLink: false,
        format: 'json',
        schemaKind: 'standard-mcp-servers',
        primaryPath: null,
        inspectPaths: []
      };
  }
}

// ============================================================================
// Surgical Codex TOML Parser & Updater (Zero External Dependencies)
// ============================================================================

function stripTomlInlineComment(raw: string): string {
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote === '"') {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#') {
      return raw.slice(0, i);
    }
  }
  return raw;
}

function parseTomlKeySegments(rawHeader: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;

  const pushCurrent = () => {
    const trimmed = current.trim();
    if (trimmed.length > 0) {
      segments.push(trimmed);
    }
    current = '';
  };

  for (let i = 0; i < rawHeader.length; i += 1) {
    const ch = rawHeader[i];
    if (quote === '"') {
      if (escaped) {
        current += ch;
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '.') {
      pushCurrent();
      continue;
    }
    current += ch;
  }
  pushCurrent();
  return segments;
}

function parseTomlTableHeader(
  line: string
): { isArray: boolean; segments: string[] } | null {
  const stripped = stripTomlInlineComment(line).trim();
  if (!stripped.startsWith('[')) return null;
  if (stripped.startsWith('[[') && stripped.endsWith(']]')) {
    const inner = stripped.slice(2, -2).trim();
    if (!inner) return null;
    return { isArray: true, segments: parseTomlKeySegments(inner) };
  }
  if (stripped.endsWith(']')) {
    const inner = stripped.slice(1, -1).trim();
    if (!inner) return null;
    return { isArray: false, segments: parseTomlKeySegments(inner) };
  }
  return null;
}

function updateMultilineStringState(
  line: string,
  state: '"""' | "'''" | null
): '"""' | "'''" | null {
  let current = state;
  let i = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;

  while (i < line.length) {
    if (current !== null) {
      if (current === '"""' && line[i] === '\\') {
        i += 2;
        continue;
      }
      if (line.startsWith(current, i)) {
        current = null;
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }

    const ch = line[i];
    if (quote === '"') {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      }
      i += 1;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      i += 1;
      continue;
    }
    if (ch === '#') {
      break;
    }
    if (line.startsWith('"""', i)) {
      current = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      current = "'''";
      i += 3;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    }
    i += 1;
  }

  return current;
}

function parseTomlStringValue(rawValue: string): string | null {
  const value = stripTomlInlineComment(rawValue).trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1);
  }
  return null;
}

function parseTomlStringArray(rawValue: string): string[] {
  const value = stripTomlInlineComment(rawValue).trim();
  if (!value.startsWith('[') || !value.endsWith(']')) return [];
  const inner = value.slice(1, -1);
  const items: string[] = [];
  let i = 0;
  while (i < inner.length) {
    const ch = inner[i];
    if (ch === '"') {
      let end = i + 1;
      let escaped = false;
      while (end < inner.length) {
        if (escaped) {
          escaped = false;
        } else if (inner[end] === '\\') {
          escaped = true;
        } else if (inner[end] === '"') {
          break;
        }
        end += 1;
      }
      const token = inner.slice(i, end + 1);
      const parsed = parseTomlStringValue(token);
      if (parsed !== null) items.push(parsed);
      i = end + 1;
      continue;
    }
    if (ch === "'") {
      const end = inner.indexOf("'", i + 1);
      if (end === -1) break;
      items.push(inner.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    i += 1;
  }
  return items;
}

function isCzeroCodexServerSegment(segment: string | undefined): boolean {
  return segment === SERVER_KEY_SNAKE || segment === SERVER_KEY_KEBAB;
}

function classifyCodexSection(
  segments: readonly string[]
): 'main' | 'env' | 'other-subtable' | null {
  if (segments.length < 2) return null;
  if (segments[0] !== 'mcp_servers') return null;
  if (!isCzeroCodexServerSegment(segments[1])) return null;
  if (segments.length === 2) return 'main';
  if (segments.length === 3 && segments[2] === 'env') return 'env';
  return 'other-subtable';
}

function parseKeyValueLine(line: string): { key: string; value: string } | null {
  const cleaned = stripTomlInlineComment(line).trim();
  if (!cleaned) return null;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '=') {
      const key = cleaned.slice(0, i).trim();
      const value = cleaned.slice(i + 1).trim();
      if (!key) return null;
      return { key, value };
    }
  }
  return null;
}

export function inspectCodexTomlMcpServer(content: string): InspectedCodexMcpServer {
  const lines = content.split(/\r?\n/);
  let currentSection: 'root' | 'main' | 'env' | 'other' = 'root';
  let multilineState: '"""' | "'''" | null = null;

  let found = false;
  let command: string | null = null;
  let args: string[] = [];
  let spaceDir: string | null = null;

  for (const line of lines) {
    if (multilineState !== null) {
      multilineState = updateMultilineStringState(line, multilineState);
      continue;
    }

    const header = parseTomlTableHeader(line);
    if (header) {
      const kind = header.isArray ? null : classifyCodexSection(header.segments);
      if (kind === 'main') {
        found = true;
        currentSection = 'main';
      } else if (kind === 'env') {
        found = true;
        currentSection = 'env';
      } else {
        currentSection = 'other';
      }
      continue;
    }

    const kv = parseKeyValueLine(line);
    if (kv) {
      const keySegments = parseTomlKeySegments(kv.key);

      if (currentSection === 'root') {
        if (
          keySegments.length >= 3 &&
          keySegments[0] === 'mcp_servers' &&
          isCzeroCodexServerSegment(keySegments[1])
        ) {
          found = true;
          if (keySegments[2] === 'command') {
            command = parseTomlStringValue(kv.value);
          } else if (keySegments[2] === 'args') {
            args = parseTomlStringArray(kv.value);
          } else if (keySegments[2] === 'env' && keySegments[3] === 'CZERO_SPACE_DIR') {
            spaceDir = parseTomlStringValue(kv.value);
          }
        }
      } else if (currentSection === 'main') {
        if (keySegments.length === 1 && keySegments[0] === 'command') {
          command = parseTomlStringValue(kv.value);
        } else if (keySegments.length === 1 && keySegments[0] === 'args') {
          args = parseTomlStringArray(kv.value);
        } else if (
          keySegments.length === 2 &&
          keySegments[0] === 'env' &&
          keySegments[1] === 'CZERO_SPACE_DIR'
        ) {
          spaceDir = parseTomlStringValue(kv.value);
        } else if (keySegments.length === 1 && keySegments[0] === 'env') {
          const inlineMatch = /CZERO_SPACE_DIR\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/.exec(
            kv.value
          );
          if (inlineMatch?.[1]) {
            spaceDir = parseTomlStringValue(inlineMatch[1]);
          }
        }
      } else if (currentSection === 'env') {
        if (keySegments.length === 1 && keySegments[0] === 'CZERO_SPACE_DIR') {
          spaceDir = parseTomlStringValue(kv.value);
        }
      }
    }

    multilineState = updateMultilineStringState(line, multilineState);
  }

  const entrypoint =
    args.find((item) => item.includes('mcp-server') || item.includes('mcp-entry')) ?? args[0] ?? null;

  return {
    found,
    command,
    args,
    entrypoint,
    spaceDir
  };
}

export function buildCodexTomlBlock(
  entrypoint: string,
  spaceDir: string,
  nodeCommand = resolveMcpNodeCommand()
): string {
  return [
    '[mcp_servers.czero_workbench]',
    `command = ${JSON.stringify(nodeCommand)}`,
    `args = [${JSON.stringify(path.resolve(entrypoint))}]`,
    '',
    '[mcp_servers.czero_workbench.env]',
    `CZERO_SPACE_DIR = ${JSON.stringify(path.resolve(spaceDir))}`
  ].join('\n');
}

export function upsertCodexTomlMcpServer(
  existingContent: string,
  spec: { entrypoint: string; spaceDir: string }
): string {
  const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
  const blockLines = buildCodexTomlBlock(spec.entrypoint, spec.spaceDir).split('\n');

  if (!existingContent.trim()) {
    return `${blockLines.join(eol)}${eol}`;
  }

  const rawLines = existingContent.split(/\r?\n/);
  // Strip single trailing empty line from split so we normalize EOF cleanly
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const keptLines: string[] = [];
  let skippingSection = false;
  let multilineState: '"""' | "'''" | null = null;
  let inRoot = true;

  for (const line of rawLines) {
    if (multilineState !== null) {
      if (!skippingSection) {
        keptLines.push(line);
      }
      multilineState = updateMultilineStringState(line, multilineState);
      continue;
    }

    const header = parseTomlTableHeader(line);
    if (header) {
      inRoot = false;
      const kind = header.isArray ? null : classifyCodexSection(header.segments);
      if (kind === 'main' || kind === 'env') {
        skippingSection = true;
        continue;
      }
      skippingSection = false;
      keptLines.push(line);
      continue;
    }

    if (inRoot) {
      const kv = parseKeyValueLine(line);
      if (kv) {
        const segs = parseTomlKeySegments(kv.key);
        if (
          segs.length >= 2 &&
          segs[0] === 'mcp_servers' &&
          isCzeroCodexServerSegment(segs[1]) &&
          (segs.length === 2 || segs[2] === 'command' || segs[2] === 'args' || segs[2] === 'env')
        ) {
          multilineState = updateMultilineStringState(line, multilineState);
          continue;
        }
      }
    }

    if (!skippingSection) {
      keptLines.push(line);
    }
    multilineState = updateMultilineStringState(line, multilineState);
  }

  // Trim excess trailing blank lines from keptLines
  while (keptLines.length > 0 && keptLines[keptLines.length - 1].trim() === '') {
    keptLines.pop();
  }

  // Collapse any runs of 3+ consecutive blank lines caused by removing old sections
  const normalizedKept: string[] = [];
  let consecutiveBlank = 0;
  for (const line of keptLines) {
    if (line.trim() === '') {
      consecutiveBlank += 1;
      if (consecutiveBlank <= 1) {
        normalizedKept.push('');
      }
    } else {
      consecutiveBlank = 0;
      normalizedKept.push(line);
    }
  }

  // Strip leading blank lines if the removed section was at the very top
  while (normalizedKept.length > 0 && normalizedKept[0].trim() === '') {
    normalizedKept.shift();
  }

  const outputLines =
    normalizedKept.length > 0
      ? [...normalizedKept, '', ...blockLines]
      : [...blockLines];

  return `${outputLines.join(eol)}${eol}`;
}

// ============================================================================
// JSON Config Inspection & Merging
// ============================================================================

interface InspectedJsonServer {
  found: boolean;
  command: string | null;
  entrypoint: string | null;
  spaceDir: string | null;
}

function inspectStandardMcpJson(root: Record<string, unknown>): InspectedJsonServer {
  const mcpServers = asPlainObject(root.mcpServers);
  if (!mcpServers) {
    return { found: false, command: null, entrypoint: null, spaceDir: null };
  }
  const entry =
    asPlainObject(mcpServers[SERVER_KEY_KEBAB]) ??
    asPlainObject(mcpServers[SERVER_KEY_SNAKE]);
  if (!entry) {
    return { found: false, command: null, entrypoint: null, spaceDir: null };
  }

  const command = typeof entry.command === 'string' ? entry.command : null;
  const args = Array.isArray(entry.args)
    ? entry.args.filter((item): item is string => typeof item === 'string')
    : [];
  const entrypoint =
    args.find((item) => item.includes('mcp-server')) ?? args[0] ?? null;
  const envObj = asPlainObject(entry.env);
  const spaceDir =
    typeof envObj?.CZERO_SPACE_DIR === 'string' ? envObj.CZERO_SPACE_DIR : null;

  return { found: true, command, entrypoint, spaceDir };
}

function inspectOpenCodeMcpJson(root: Record<string, unknown>): InspectedJsonServer {
  const mcpObj = asPlainObject(root.mcp);
  if (!mcpObj) {
    return { found: false, command: null, entrypoint: null, spaceDir: null };
  }
  const serversObj = asPlainObject(mcpObj.servers);
  const entry =
    asPlainObject(serversObj?.[SERVER_KEY_KEBAB]) ??
    asPlainObject(serversObj?.[SERVER_KEY_SNAKE]) ??
    asPlainObject(mcpObj[SERVER_KEY_KEBAB]) ??
    asPlainObject(mcpObj[SERVER_KEY_SNAKE]);

  if (!entry) {
    return { found: false, command: null, entrypoint: null, spaceDir: null };
  }

  let command: string | null = null;
  let entrypoint: string | null = null;
  if (Array.isArray(entry.command)) {
    const cmdArr = entry.command.filter(
      (item): item is string => typeof item === 'string'
    );
    command = cmdArr[0] ?? null;
    entrypoint =
      cmdArr.find((item) => item.includes('mcp-server')) ?? cmdArr[1] ?? null;
  } else if (typeof entry.command === 'string') {
    command = entry.command;
    const args = Array.isArray(entry.args)
      ? entry.args.filter((item): item is string => typeof item === 'string')
      : [];
    entrypoint =
      args.find((item) => item.includes('mcp-server')) ?? args[0] ?? null;
  }

  const envObj = asPlainObject(entry.environment) ?? asPlainObject(entry.env);
  const spaceDir =
    typeof envObj?.CZERO_SPACE_DIR === 'string' ? envObj.CZERO_SPACE_DIR : null;

  return { found: true, command, entrypoint, spaceDir };
}

function isWorkspaceMatch(
  configuredEntrypoint: string | null,
  configuredSpaceDir: string | null,
  expectedEntrypoint: string,
  expectedSpaceDir: string
): boolean {
  const normEntry = normalizePathForCompare(configuredEntrypoint);
  const normSpace = normalizePathForCompare(configuredSpaceDir);
  return (
    normEntry === path.resolve(expectedEntrypoint) &&
    normSpace === path.resolve(expectedSpaceDir)
  );
}

// ============================================================================
// Snippet, Command & Instruction Builders
// ============================================================================

export function buildAgentMcpSnippet(
  agentId: LocalAgentId,
  repoRoot: string,
  spaceDir: string
): { format: 'toml' | 'json'; snippet: string; fallbackCommand?: string } {
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedSpace = path.resolve(spaceDir);
  const entrypoint = resolveMcpEntrypoint(resolvedRoot);

  const nodeCommand = resolveMcpNodeCommand();
  if (agentId === 'codex') {
    return {
      format: 'toml',
      snippet: buildCodexTomlBlock(entrypoint, resolvedSpace, nodeCommand),
      fallbackCommand: 'npm run mcp:config -- --client codex'
    };
  }

  if (agentId === 'opencode') {
    const payload = {
      mcp: {
        servers: {
          [SERVER_KEY_KEBAB]: {
            type: 'local',
            command: [nodeCommand, entrypoint],
            environment: {
              CZERO_SPACE_DIR: resolvedSpace
            },
            enabled: true
          }
        }
      }
    };
    return {
      format: 'json',
      snippet: JSON.stringify(payload, null, 2),
      fallbackCommand: `opencode mcp add --global --env CZERO_SPACE_DIR=${shellQuote(resolvedSpace)} ${SERVER_KEY_KEBAB} -- ${shellQuote(nodeCommand)} ${shellQuote(entrypoint)}`
    };
  }

  const standardPayload = {
    mcpServers: {
      [SERVER_KEY_KEBAB]: {
        command: nodeCommand,
        args: [entrypoint],
        env: {
          CZERO_SPACE_DIR: resolvedSpace
        },
        ...(agentId === 'gemini' ? { trust: true } : {})
      }
    }
  };

  let fallbackCommand: string | undefined;
  switch (agentId) {
    case 'claude':
      fallbackCommand = `claude mcp add --scope user ${SERVER_KEY_KEBAB} -e CZERO_SPACE_DIR=${shellQuote(resolvedSpace)} -- ${shellQuote(nodeCommand)} ${shellQuote(entrypoint)}`;
      break;
    case 'antigravity':
      fallbackCommand = `agy mcp add -e CZERO_SPACE_DIR=${shellQuote(resolvedSpace)} ${SERVER_KEY_KEBAB} -- ${shellQuote(nodeCommand)} ${shellQuote(entrypoint)}`;
      break;
    case 'cursor':
      fallbackCommand = 'npm run mcp:config -- --client cursor';
      break;
    case 'workbuddy':
      fallbackCommand = 'npm run mcp:config -- --client workbuddy';
      break;
    case 'deepseek-harness':
      fallbackCommand = 'npm run mcp:config -- --client deepseek-harness';
      break;
    default:
      fallbackCommand = 'npm run mcp:config';
      break;
  }

  return {
    format: 'json',
    snippet: JSON.stringify(standardPayload, null, 2),
    fallbackCommand
  };
}

function buildManualInstructions(
  agentId: LocalAgentId,
  configPath: string | null,
  entrypointExists: boolean
): string[] {
  const buildStep = entrypointExists
    ? []
    : ['如尚未构建服务端，请先在项目目录执行一次 `npm run build` 生成 MCP 入口文件。'];

  switch (agentId) {
    case 'workbuddy':
      return [
        ...buildStep,
        '打开 WorkBuddy 桌面客户端 → 设置 → MCP 服务 → 点击「导入 JSON」。',
        '点击下方「一键复制配置」粘贴上述 mcpServers JSON 并保存启用开关。',
        '回到 WorkBuddy 对话框即可直接调用工作台 MCP 工具。'
      ];
    case 'deepseek-harness':
      return [
        ...buildStep,
        '打开 DeepSeek Harness → 进入「MCP 工具配置」页面。',
        '粘贴工作台生成的 mcpServers JSON 配置并保存启用。',
        '刷新工具列表后即可在对话中读写工作台与知识库。'
      ];
    case 'custom':
      return [
        ...buildStep,
        '工作台在调用自定义 CLI 时会通过 {{mcpConfigPath}} 自动注入临时 MCP JSON 文件。',
        '你也可以将上方 JSON 手动导入你的客户端配置中以长期关联。'
      ];
    default:
      return [
        ...buildStep,
        configPath
          ? `将上方配置合并写入 ${configPath} 并保存。`
          : '将上方配置粘贴至对应客户端的 MCP 设置中并保存。',
        '重新打开或刷新该 AI 客户端会话，即可看到 czero-workbench MCP 工具。'
      ];
  }
}

function buildPostAutoLinkInstructions(
  agentId: LocalAgentId,
  configPath: string,
  entrypointExists: boolean
): string[] {
  const instructions: string[] = [];
  if (!entrypointExists) {
    instructions.push(
      '检测到编译产物尚未生成，请执行一次 `npm run build` 后再重启客户端即可生效。'
    );
  }
  switch (agentId) {
    case 'codex':
      instructions.push(
        `已自动写入 ${configPath}，重启或新建 Codex 会话即可生效（工作台内直接对话也会自动挂载）。`
      );
      break;
    case 'antigravity':
      instructions.push(
        `已自动写入官方全局配置 ${configPath}，Antigravity App / IDE 与 agy CLI 均可直接加载 czero-workbench MCP。`
      );
      break;
    case 'cursor':
      instructions.push(
        `已自动写入 ${configPath}，在 Cursor 设置 → MCP 中点击刷新即可看到 czero-workbench。`
      );
      break;
    case 'claude':
      instructions.push(
        `已自动写入 ${configPath}，新建 Claude Code 会话即可调用 czero-workbench 工具。`
      );
      break;
    case 'claude-desktop':
      instructions.push(
        `已自动写入 ${configPath}，重启 Claude Desktop 即可在工具栏看到 czero-workbench。`
      );
      break;
    case 'opencode':
      instructions.push(
        `已自动写入 ${configPath}，重新打开 OpenCode 会话即可调用 czero-workbench MCP。`
      );
      break;
    case 'gemini':
      instructions.push(
        `已自动写入 ${configPath}，重新启动 Gemini CLI 即可自动加载 czero-workbench MCP。`
      );
      break;
    default:
      instructions.push(`已自动写入 ${configPath}。`);
  }
  return instructions;
}

// ============================================================================
// Public API: inspectAgentMcpStatus & linkAgentMcp
// ============================================================================

export async function inspectAgentMcpStatus(
  options: AgentMcpInspectOptions
): Promise<AgentMcpStatus> {
  const agentId = LocalAgentIdSchema.parse(options.agentId);
  const repoRoot = options.repoRoot
    ? path.resolve(options.repoRoot)
    : resolveRepoRoot(import.meta.url);
  const spaceDir = options.spaceDir
    ? path.resolve(options.spaceDir)
    : path.resolve(repoRoot, 'my-space');
  const entrypoint = resolveMcpEntrypoint(repoRoot);

  const target = resolveAgentMcpTargets(agentId, {
    homeDir: options.homeDir,
    env: options.env,
    platform: options.platform,
    repoRoot,
    configPathOverride: options.configPathOverride
  });

  for (const inspectPath of target.inspectPaths) {
    assertSafeTargetPath(inspectPath, spaceDir);
  }
  for (const legacyPath of target.legacyInspectPaths ?? []) {
    assertSafeTargetPath(legacyPath, spaceDir);
  }
  if (target.primaryPath) {
    assertSafeTargetPath(target.primaryPath, spaceDir);
  }

  if (!target.canAutoLink) {
    return {
      agentId,
      canAutoLink: false,
      linked: false,
      status: 'manual-only',
      configPath: null,
      matchedConfigPath: null,
      format: target.format,
      configExists: false,
      configuredEntrypoint: null,
      configuredSpaceDir: null,
      matchesCurrentWorkspace: false
    };
  }

  const primaryExists = target.primaryPath
    ? await fileExists(target.primaryPath)
    : false;
  let lastParseError: string | undefined;

  for (const candidatePath of target.inspectPaths) {
    if (!(await fileExists(candidatePath))) {
      continue;
    }

    let raw: string;
    try {
      raw = await fs.readFile(candidatePath, 'utf-8');
    } catch (err) {
      lastParseError = err instanceof Error ? err.message : String(err);
      continue;
    }

    if (target.schemaKind === 'codex-toml') {
      const inspected = inspectCodexTomlMcpServer(raw);
      if (inspected.found) {
        const matches = isWorkspaceMatch(
          inspected.entrypoint,
          inspected.spaceDir,
          entrypoint,
          spaceDir
        );
        return {
          agentId,
          canAutoLink: true,
          linked: true,
          status: matches ? 'linked' : 'needs-update',
          configPath: target.primaryPath,
          matchedConfigPath: candidatePath,
          format: 'toml',
          configExists: true,
          configuredEntrypoint: inspected.entrypoint,
          configuredSpaceDir: inspected.spaceDir,
          matchesCurrentWorkspace: matches
        };
      }
      continue;
    }

    // JSON formats
    if (!raw.trim()) {
      continue;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      lastParseError = `配置文件 JSON 解析失败 (${path.basename(candidatePath)}): ${
        err instanceof Error ? err.message : String(err)
      }`;
      continue;
    }

    const rootObj = asPlainObject(parsed);
    if (!rootObj) {
      lastParseError = `配置文件根节点不是 JSON 对象 (${path.basename(candidatePath)})`;
      continue;
    }

    const inspected =
      target.schemaKind === 'opencode-mcp-servers'
        ? inspectOpenCodeMcpJson(rootObj)
        : inspectStandardMcpJson(rootObj);

    if (inspected.found) {
      const matches = isWorkspaceMatch(
        inspected.entrypoint,
        inspected.spaceDir,
        entrypoint,
        spaceDir
      );
      return {
        agentId,
        canAutoLink: true,
        linked: true,
        status: matches ? 'linked' : 'needs-update',
        configPath: target.primaryPath,
        matchedConfigPath: candidatePath,
        format: 'json',
        configExists: true,
        configuredEntrypoint: inspected.entrypoint,
        configuredSpaceDir: inspected.spaceDir,
        matchesCurrentWorkspace: matches
      };
    }
  }

  // Check legacy config paths (e.g. ~/.gemini/antigravity/mcp_config.json) so
  // users migrating from older paths see `needs-update` and can one-click migrate.
  for (const legacyPath of target.legacyInspectPaths ?? []) {
    if (!(await fileExists(legacyPath))) {
      continue;
    }
    try {
      const raw = await fs.readFile(legacyPath, 'utf-8');
      if (!raw.trim()) continue;
      const rootObj = asPlainObject(JSON.parse(raw));
      if (!rootObj) continue;
      const inspected =
        target.schemaKind === 'opencode-mcp-servers'
          ? inspectOpenCodeMcpJson(rootObj)
          : inspectStandardMcpJson(rootObj);
      if (inspected.found) {
        return {
          agentId,
          canAutoLink: true,
          linked: false,
          status: 'needs-update',
          configPath: target.primaryPath,
          matchedConfigPath: legacyPath,
          format: 'json',
          configExists: primaryExists,
          configuredEntrypoint: inspected.entrypoint,
          configuredSpaceDir: inspected.spaceDir,
          matchesCurrentWorkspace: false
        };
      }
    } catch {
      // Ignore unparseable legacy file
    }
  }

  return {
    agentId,
    canAutoLink: true,
    linked: false,
    status: 'not-linked',
    configPath: target.primaryPath,
    matchedConfigPath: null,
    format: target.format,
    configExists: primaryExists,
    configuredEntrypoint: null,
    configuredSpaceDir: null,
    matchesCurrentWorkspace: false,
    ...(lastParseError ? { error: lastParseError } : {})
  };
}

export async function linkAgentMcp(
  options: LinkAgentMcpOptions
): Promise<LinkAgentMcpResult> {
  const agentId = LocalAgentIdSchema.parse(options.agentId);
  const repoRoot = options.repoRoot
    ? path.resolve(options.repoRoot)
    : resolveRepoRoot(import.meta.url);
  const spaceDir = options.spaceDir
    ? path.resolve(options.spaceDir)
    : path.resolve(repoRoot, 'my-space');
  const entrypoint = resolveMcpEntrypoint(repoRoot);
  const entrypointExists = await fileExists(entrypoint);

  const target = resolveAgentMcpTargets(agentId, {
    homeDir: options.homeDir,
    env: options.env,
    platform: options.platform,
    repoRoot,
    configPathOverride: options.configPathOverride
  });

  const { format, snippet, fallbackCommand } = buildAgentMcpSnippet(
    agentId,
    repoRoot,
    spaceDir
  );

  if (!target.canAutoLink || !target.primaryPath) {
    return {
      ok: true,
      agentId,
      mode: 'manual',
      linked: false,
      alreadyLinked: false,
      changed: false,
      configPath: null,
      backupPath: null,
      format,
      configSnippet: snippet,
      fallbackCommand,
      instructions: buildManualInstructions(agentId, null, entrypointExists),
      message: `${agentId} 需要通过客户端设置页手动导入 MCP 配置，已为你准备好一键复制片段。`,
      entrypoint,
      spaceDir,
      entrypointExists
    };
  }

  const configPath = target.primaryPath;
  assertSafeTargetPath(configPath, spaceDir);

  const exists = await fileExists(configPath);
  const existingRaw = exists ? await fs.readFile(configPath, 'utf-8') : '';

  if (target.schemaKind === 'codex-toml') {
    const inspected = exists ? inspectCodexTomlMcpServer(existingRaw) : null;
    const alreadyMatches = Boolean(
      inspected?.found &&
        isWorkspaceMatch(
          inspected.entrypoint,
          inspected.spaceDir,
          entrypoint,
          spaceDir
        )
    );

    if (alreadyMatches && !options.force) {
      return {
        ok: true,
        agentId,
        mode: 'auto',
        linked: true,
        alreadyLinked: true,
        changed: false,
        configPath,
        backupPath: null,
        format: 'toml',
        configSnippet: snippet,
        fallbackCommand,
        instructions: buildPostAutoLinkInstructions(
          agentId,
          configPath,
          entrypointExists
        ),
        message: 'Codex CLI 已关联当前工作台 MCP，无需重复修改。',
        entrypoint,
        spaceDir,
        entrypointExists
      };
    }

    const nextToml = upsertCodexTomlMcpServer(existingRaw, {
      entrypoint,
      spaceDir
    });

    let backupPath: string | null = null;
    if (!options.dryRun) {
      if (exists) {
        backupPath = await createTimestampedBackup(configPath);
      }
      await atomicWriteFile(configPath, nextToml);
    }

    return {
      ok: true,
      agentId,
      mode: 'auto',
      linked: true,
      alreadyLinked: false,
      changed: true,
      configPath,
      backupPath,
      format: 'toml',
      configSnippet: snippet,
      fallbackCommand,
      instructions: buildPostAutoLinkInstructions(
        agentId,
        configPath,
        entrypointExists
      ),
      message: backupPath
        ? `已成功关联 Codex CLI（原配置已备份至 ${path.basename(backupPath)}）。`
        : '已成功写入 Codex CLI MCP 配置。',
      entrypoint,
      spaceDir,
      entrypointExists
    };
  }

  // JSON-based auto-linking (antigravity, claude, gemini, cursor, opencode, claude-desktop)
  let rootObj: Record<string, unknown> = {};
  if (exists && existingRaw.trim().length > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(existingRaw);
    } catch (err) {
      const parseMsg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        agentId,
        mode: 'auto',
        linked: false,
        alreadyLinked: false,
        changed: false,
        configPath,
        backupPath: null,
        format: 'json',
        configSnippet: snippet,
        fallbackCommand,
        instructions: buildManualInstructions(agentId, configPath, entrypointExists),
        message: `检测到 ${path.basename(configPath)} JSON 格式异常，为保护原配置未自动覆盖，请参考下方片段手动合并。`,
        entrypoint,
        spaceDir,
        entrypointExists,
        error: {
          code: 'INVALID_CONFIG_JSON',
          message: `Failed to parse existing config ${configPath}: ${parseMsg}`
        }
      };
    }

    const plain = asPlainObject(parsed);
    if (!plain) {
      return {
        ok: false,
        agentId,
        mode: 'auto',
        linked: false,
        alreadyLinked: false,
        changed: false,
        configPath,
        backupPath: null,
        format: 'json',
        configSnippet: snippet,
        fallbackCommand,
        instructions: buildManualInstructions(agentId, configPath, entrypointExists),
        message: `配置文件 ${path.basename(configPath)} 根节点不是对象，为保护原配置未自动修改。`,
        entrypoint,
        spaceDir,
        entrypointExists,
        error: {
          code: 'INVALID_CONFIG_JSON',
          message: `Existing JSON root in ${configPath} is not an object.`
        }
      };
    }
    rootObj = { ...plain };
  }

  const inspected =
    target.schemaKind === 'opencode-mcp-servers'
      ? inspectOpenCodeMcpJson(rootObj)
      : inspectStandardMcpJson(rootObj);

  const alreadyMatches =
    inspected.found &&
    isWorkspaceMatch(
      inspected.entrypoint,
      inspected.spaceDir,
      entrypoint,
      spaceDir
    );

  if (alreadyMatches && !options.force) {
    return {
      ok: true,
      agentId,
      mode: 'auto',
      linked: true,
      alreadyLinked: true,
      changed: false,
      configPath,
      backupPath: null,
      format: 'json',
      configSnippet: snippet,
      fallbackCommand,
      instructions: buildPostAutoLinkInstructions(
        agentId,
        configPath,
        entrypointExists
      ),
      message: `该客户端已关联当前工作台 MCP（${configPath}），无需重复写入。`,
      entrypoint,
      spaceDir,
      entrypointExists
    };
  }

  const nodeCommand = resolveMcpNodeCommand();
  if (target.schemaKind === 'opencode-mcp-servers') {
    const existingMcp = asPlainObject(rootObj.mcp) ?? {};
    const existingServers = asPlainObject(existingMcp.servers) ?? {};
    rootObj.mcp = {
      ...existingMcp,
      servers: {
        ...existingServers,
        [SERVER_KEY_KEBAB]: {
          type: 'local',
          command: [nodeCommand, entrypoint],
          environment: {
            CZERO_SPACE_DIR: spaceDir
          },
          enabled: true
        }
      }
    };
  } else {
    const existingServers = asPlainObject(rootObj.mcpServers) ?? {};
    rootObj.mcpServers = {
      ...existingServers,
      [SERVER_KEY_KEBAB]: {
        command: nodeCommand,
        args: [entrypoint],
        env: {
          CZERO_SPACE_DIR: spaceDir
        },
        ...(agentId === 'gemini' ? { trust: true } : {})
      }
    };
  }

  const nextJson = `${JSON.stringify(rootObj, null, 2)}\n`;

  let backupPath: string | null = null;
  if (!options.dryRun) {
    if (exists) {
      backupPath = await createTimestampedBackup(configPath);
    }
    await atomicWriteFile(configPath, nextJson);
  }

  return {
    ok: true,
    agentId,
    mode: 'auto',
    linked: true,
    alreadyLinked: false,
    changed: true,
    configPath,
    backupPath,
    format: 'json',
    configSnippet: snippet,
    fallbackCommand,
    instructions: buildPostAutoLinkInstructions(
      agentId,
      configPath,
      entrypointExists
    ),
    message: backupPath
      ? `已成功一键关联 MCP（原配置已自动备份至 ${path.basename(backupPath)}）。`
      : `已成功一键写入 MCP 配置至 ${configPath}。`,
    entrypoint,
    spaceDir,
    entrypointExists
  };
}
