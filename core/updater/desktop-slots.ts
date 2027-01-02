import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile, atomicWriteJson, compareSemver, resolveSafeChild } from '../schema/index.js';

export interface ActiveSlotRecord {
  schemaVersion: '1.0.0';
  version: string;
  slotRelPath: string;
  activatedAt: string;
  previousVersion?: string | null;
  previousSlotRelPath?: string | null;
  sha256?: string | null;
}

export interface PendingSlotRecord {
  schemaVersion: '1.0.0';
  version: string;
  slotRelPath: string;
  stagedAt: string;
  sha256: string;
  minShellVersion?: string | null;
}

export interface BadVersionsRecord {
  schemaVersion: '1.0.0';
  versions: Record<
    string,
    {
      failedAt: string;
      reason: string;
    }
  >;
}

export interface DesktopSlotPaths {
  runtimeDir: string;
  releasesDir: string;
  installedDir: string;
  addonsDir: string;
  activeFile: string;
  pendingFile: string;
  badVersionsFile: string;
  mcpShimFile: string;
}

const SAFE_VERSION_RE = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;

export function sanitizeSlotVersion(version: string): string {
  const clean = version.trim().replace(/^v/, '');
  if (!SAFE_VERSION_RE.test(clean)) {
    throw new Error(`Invalid kernel slot version "${version}"`);
  }
  return clean;
}

export function resolveDesktopSlotPaths(runtimeDir: string): DesktopSlotPaths {
  const root = path.resolve(runtimeDir);
  return {
    runtimeDir: root,
    releasesDir: path.join(root, 'releases'),
    installedDir: path.join(root, 'installed'),
    addonsDir: path.join(root, 'addons'),
    activeFile: path.join(root, 'active.json'),
    pendingFile: path.join(root, 'pending.json'),
    badVersionsFile: path.join(root, 'bad-versions.json'),
    mcpShimFile: path.join(root, 'mcp-entry.mjs')
  };
}

export async function ensureDesktopRuntimeLayout(runtimeDir: string): Promise<DesktopSlotPaths> {
  const paths = resolveDesktopSlotPaths(runtimeDir);
  await Promise.all([
    fs.mkdir(paths.releasesDir, { recursive: true }),
    fs.mkdir(path.join(paths.installedDir, 'plugins'), { recursive: true }),
    fs.mkdir(path.join(paths.installedDir, 'themes'), { recursive: true }),
    fs.mkdir(path.join(paths.installedDir, 'connectors'), { recursive: true }),
    fs.mkdir(path.join(paths.installedDir, 'packs'), { recursive: true }),
    fs.mkdir(paths.addonsDir, { recursive: true })
  ]);
  await writeStableMcpEntryShim(runtimeDir);
  return paths;
}

async function readJsonSafe<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function readActiveSlot(runtimeDir: string): Promise<ActiveSlotRecord | null> {
  const paths = resolveDesktopSlotPaths(runtimeDir);
  const parsed = await readJsonSafe<ActiveSlotRecord>(paths.activeFile);
  if (!parsed || typeof parsed.version !== 'string' || typeof parsed.slotRelPath !== 'string') {
    return null;
  }
  return parsed;
}

export async function writeActiveSlotAtomic(
  runtimeDir: string,
  record: ActiveSlotRecord
): Promise<void> {
  const paths = resolveDesktopSlotPaths(runtimeDir);
  await atomicWriteJson(paths.activeFile, record);
}

export async function readPendingSlot(runtimeDir: string): Promise<PendingSlotRecord | null> {
  const paths = resolveDesktopSlotPaths(runtimeDir);
  const parsed = await readJsonSafe<PendingSlotRecord>(paths.pendingFile);
  if (!parsed || typeof parsed.version !== 'string' || typeof parsed.slotRelPath !== 'string') {
    return null;
  }
  return parsed;
}

export async function writePendingSlotAtomic(
  runtimeDir: string,
  record: PendingSlotRecord
): Promise<void> {
  const paths = resolveDesktopSlotPaths(runtimeDir);
  await atomicWriteJson(paths.pendingFile, record);
}

export async function clearPendingSlot(runtimeDir: string): Promise<void> {
  const paths = resolveDesktopSlotPaths(runtimeDir);
  await fs.rm(paths.pendingFile, { force: true }).catch(() => undefined);
}

export async function readBadVersions(runtimeDir: string): Promise<BadVersionsRecord> {
  const paths = resolveDesktopSlotPaths(runtimeDir);
  const parsed = await readJsonSafe<BadVersionsRecord>(paths.badVersionsFile);
  if (parsed && parsed.versions && typeof parsed.versions === 'object') {
    return parsed;
  }
  return { schemaVersion: '1.0.0', versions: {} };
}

export async function isBadKernelVersion(
  runtimeDir: string,
  version: string
): Promise<boolean> {
  const clean = sanitizeSlotVersion(version);
  const record = await readBadVersions(runtimeDir);
  return Boolean(record.versions[clean]);
}

export async function markBadKernelVersion(
  runtimeDir: string,
  version: string,
  reason: string
): Promise<void> {
  const clean = sanitizeSlotVersion(version);
  const paths = resolveDesktopSlotPaths(runtimeDir);
  const current = await readBadVersions(runtimeDir);
  current.versions[clean] = {
    failedAt: new Date().toISOString(),
    reason: reason.slice(0, 400)
  };
  await atomicWriteJson(paths.badVersionsFile, current);
}

/**
 * Prevents a shell installer re-install or shell-only upgrade from accidentally downgrading
 * a newer hot-updated kernel already active in `runtime/active.json`.
 */
export function shouldPreferSeedOverActive(
  seedVersion: string,
  activeVersion: string | null | undefined
): boolean {
  if (!activeVersion) return true;
  try {
    return compareSemver(seedVersion, activeVersion) > 0;
  } catch {
    return false;
  }
}

export function resolveSlotAbsDir(runtimeDir: string, slotRelPath: string): string {
  const normalized = slotRelPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new Error('Empty slot relative path');
  }
  return resolveSafeChild(runtimeDir, ...segments);
}

/**
 * Installs an extracted & verified kernel release directory into its isolated A/B slot
 * (`runtime/releases/v<version>/`) and records `pending.json` atomically.
 * Never modifies the currently running slot in place.
 */
export async function stageExtractedKernelIntoSlot(options: {
  runtimeDir: string;
  version: string;
  extractedDir: string;
  sha256: string;
  minShellVersion?: string | null;
}): Promise<PendingSlotRecord> {
  const cleanVersion = sanitizeSlotVersion(options.version);
  const paths = await ensureDesktopRuntimeLayout(options.runtimeDir);
  const slotName = `v${cleanVersion}`;
  const slotRelPath = `releases/${slotName}`;
  const targetSlotDir = resolveSafeChild(paths.releasesDir, slotName);
  const tempSlotDir = resolveSafeChild(
    paths.releasesDir,
    `.tmp-${slotName}-${process.pid}-${Date.now()}`
  );

  await fs.rm(tempSlotDir, { recursive: true, force: true }).catch(() => undefined);
  await fs.cp(options.extractedDir, tempSlotDir, { recursive: true });

  // Verify the required server & MCP entrypoints exist inside the staged slot
  const requiredEntries = [
    path.join(tempSlotDir, 'package.json'),
    path.join(tempSlotDir, 'dist', 'server', 'core', 'server', 'index.js'),
    path.join(tempSlotDir, 'dist', 'server', 'core', 'mcp-server', 'index.js'),
    path.join(tempSlotDir, 'dist', 'web', 'index.html')
  ];
  for (const reqFile of requiredEntries) {
    if (!fsSync.existsSync(reqFile)) {
      await fs.rm(tempSlotDir, { recursive: true, force: true }).catch(() => undefined);
      throw new Error(`Staged kernel slot missing required artifact: ${path.relative(tempSlotDir, reqFile)}`);
    }
  }

  // Replace any stale unused slot of the same version cleanly
  if (fsSync.existsSync(targetSlotDir)) {
    const active = await readActiveSlot(options.runtimeDir);
    if (active && path.resolve(resolveSlotAbsDir(options.runtimeDir, active.slotRelPath)) === path.resolve(targetSlotDir)) {
      await fs.rm(tempSlotDir, { recursive: true, force: true }).catch(() => undefined);
      throw new Error(`Cannot overwrite currently active slot v${cleanVersion}`);
    }
    await fs.rm(targetSlotDir, { recursive: true, force: true });
  }
  await fs.rename(tempSlotDir, targetSlotDir);

  const pending: PendingSlotRecord = {
    schemaVersion: '1.0.0',
    version: cleanVersion,
    slotRelPath,
    stagedAt: new Date().toISOString(),
    sha256: options.sha256.toLowerCase(),
    ...(options.minShellVersion ? { minShellVersion: options.minShellVersion } : {})
  };
  await writePendingSlotAtomic(options.runtimeDir, pending);
  return pending;
}

/**
 * Atomically promotes `pending.json` to `active.json`, keeping the prior active slot
 * recorded as `previousVersion` / `previousSlotRelPath` for instant zero-copy rollback.
 */
export async function promotePendingSlot(runtimeDir: string): Promise<ActiveSlotRecord | null> {
  const pending = await readPendingSlot(runtimeDir);
  if (!pending) return null;

  const pendingAbs = resolveSlotAbsDir(runtimeDir, pending.slotRelPath);
  if (!fsSync.existsSync(path.join(pendingAbs, 'dist', 'server', 'core', 'server', 'index.js'))) {
    await clearPendingSlot(runtimeDir);
    return null;
  }

  const current = await readActiveSlot(runtimeDir);
  const nextActive: ActiveSlotRecord = {
    schemaVersion: '1.0.0',
    version: pending.version,
    slotRelPath: pending.slotRelPath,
    activatedAt: new Date().toISOString(),
    previousVersion: current && current.version !== pending.version ? current.version : current?.previousVersion ?? null,
    previousSlotRelPath:
      current && current.slotRelPath !== pending.slotRelPath
        ? current.slotRelPath
        : current?.previousSlotRelPath ?? null,
    sha256: pending.sha256
  };

  await writeActiveSlotAtomic(runtimeDir, nextActive);
  await clearPendingSlot(runtimeDir);
  await writeStableMcpEntryShim(runtimeDir);
  return nextActive;
}

/**
 * Rolls back `active.json` to `previousSlotRelPath` and records the failed version
 * in `bad-versions.json` so auto-update will never boot-loop on a broken release.
 */
export async function rollbackActiveSlot(
  runtimeDir: string,
  reason: string
): Promise<ActiveSlotRecord | null> {
  const current = await readActiveSlot(runtimeDir);
  if (!current || !current.previousVersion || !current.previousSlotRelPath) {
    return null;
  }

  const prevAbs = resolveSlotAbsDir(runtimeDir, current.previousSlotRelPath);
  if (!fsSync.existsSync(path.join(prevAbs, 'dist', 'server', 'core', 'server', 'index.js'))) {
    return null;
  }

  await markBadKernelVersion(runtimeDir, current.version, reason);
  const restored: ActiveSlotRecord = {
    schemaVersion: '1.0.0',
    version: current.previousVersion,
    slotRelPath: current.previousSlotRelPath,
    activatedAt: new Date().toISOString(),
    previousVersion: null,
    previousSlotRelPath: null
  };
  await writeActiveSlotAtomic(runtimeDir, restored);
  await clearPendingSlot(runtimeDir);
  return restored;
}

/**
 * Removes old unused release directories under `runtime/releases/`, always preserving
 * the active slot, previous rollback slot, and any pending slot.
 */
export async function pruneOldKernelSlots(runtimeDir: string): Promise<string[]> {
  const paths = resolveDesktopSlotPaths(runtimeDir);
  const [active, pending] = await Promise.all([
    readActiveSlot(runtimeDir),
    readPendingSlot(runtimeDir)
  ]);

  const keepDirs = new Set<string>();
  for (const rel of [active?.slotRelPath, active?.previousSlotRelPath, pending?.slotRelPath]) {
    if (rel) {
      try {
        keepDirs.add(path.resolve(resolveSlotAbsDir(runtimeDir, rel)));
      } catch {
        // ignore invalid relative path
      }
    }
  }

  const removed: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(paths.releasesDir, { withFileTypes: true });
  } catch {
    return removed;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const abs = path.resolve(paths.releasesDir, entry.name);
    if (keepDirs.has(abs)) continue;
    await fs.rm(abs, { recursive: true, force: true }).catch(() => undefined);
    removed.push(entry.name);
  }
  return removed;
}

/**
 * Writes a stable, version-independent MCP launcher shim (`runtime/mcp-entry.mjs`)
 * so external AI clients (Antigravity, Claude Code, Codex, Cursor, OpenCode, WorkBuddy)
 * NEVER break when A/B kernel slots rotate during hot updates.
 */
export async function writeStableMcpEntryShim(runtimeDir: string): Promise<string> {
  const paths = resolveDesktopSlotPaths(runtimeDir);
  const shimSource = `#!/usr/bin/env node
// Auto-generated by C-Zero LifeOS Desktop Runtime.
// Always resolves the currently active A/B kernel slot so external AI Agent MCP
// configs stay permanently valid across silent hot updates.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const runtimeDir = path.dirname(fileURLToPath(import.meta.url));
const activePath = path.join(runtimeDir, 'active.json');
if (!fs.existsSync(activePath)) {
  console.error('[czero-mcp-shim] Missing active.json; please launch C-Zero LifeOS desktop app once first.');
  process.exit(1);
}

const active = JSON.parse(fs.readFileSync(activePath, 'utf-8'));
const slotDir = path.resolve(runtimeDir, active.slotRelPath);
const mcpEntry = path.join(slotDir, 'dist', 'server', 'core', 'mcp-server', 'index.js');
if (!fs.existsSync(mcpEntry)) {
  console.error('[czero-mcp-shim] Active kernel MCP entrypoint not found:', mcpEntry);
  process.exit(1);
}

process.env.CZERO_ROOT = slotDir;
process.env.CZERO_RUNTIME_DIR = runtimeDir;
if (!process.env.CZERO_INSTALLED_ROOT) {
  process.env.CZERO_INSTALLED_ROOT = path.join(runtimeDir, 'installed');
}
if (!process.env.CZERO_ADDONS_DIR) {
  process.env.CZERO_ADDONS_DIR = path.join(runtimeDir, 'addons');
}

const mod = await import(pathToFileURL(mcpEntry).href);
if (typeof mod.startMcpStdioServer === 'function') {
  await mod.startMcpStdioServer();
}
`;
  await atomicWriteFile(paths.mcpShimFile, shimSource);
  try {
    await fs.chmod(paths.mcpShimFile, 0o755);
  } catch {
    // ignore on Windows
  }
  return paths.mcpShimFile;
}
