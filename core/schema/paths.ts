import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const spaceLockStorage = new AsyncLocalStorage<Set<string>>();
const spaceLockTails = new Map<string, Promise<void>>();

export async function withSpaceLock<T>(
  spaceDir: string,
  fn: () => Promise<T>
): Promise<T> {
  const key = path.resolve(spaceDir);
  const held = spaceLockStorage.getStore();
  if (held?.has(key)) {
    return fn();
  }

  const prevTail = spaceLockTails.get(key) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const currentTail = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  spaceLockTails.set(key, currentTail);

  await prevTail;

  const nextHeld = new Set(held);
  nextHeld.add(key);

  try {
    return await spaceLockStorage.run(nextHeld, fn);
  } finally {
    releaseCurrent();
    if (spaceLockTails.get(key) === currentTail) {
      spaceLockTails.delete(key);
    }
  }
}

export class SecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityError';
  }
}

export function resolveSafeChild(baseDir: string, ...segments: string[]): string {
  if (segments.length === 0) {
    throw new SecurityError('At least one child path segment is required');
  }
  for (const segment of segments) {
    if (!segment || segment.includes('\0')) {
      throw new SecurityError(`Invalid path segment: ${JSON.stringify(segment)}`);
    }
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  const prefix = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep;
  if (!resolvedTarget.startsWith(prefix)) {
    throw new SecurityError(
      `Path traversal detected: ${segments.join('/')} escapes ${resolvedBase}`
    );
  }
  return resolvedTarget;
}

function isRepoRoot(dir: string): boolean {
  const pkgPath = path.join(dir, 'package.json');
  if (!fsSync.existsSync(pkgPath)) {
    return false;
  }
  try {
    const raw = fsSync.readFileSync(pkgPath, 'utf-8');
    const parsed = JSON.parse(raw) as { name?: unknown };
    return parsed.name === 'czero-life-workbench';
  } catch {
    return false;
  }
}

export function resolveRepoRoot(fromUrl?: string): string {
  const envRoot = process.env.CZERO_ROOT;
  if (envRoot) {
    const resolvedEnvRoot = path.resolve(envRoot);
    if (isRepoRoot(resolvedEnvRoot)) {
      return resolvedEnvRoot;
    }
  }

  let current = path.dirname(fileURLToPath(fromUrl ?? import.meta.url));
  while (true) {
    if (isRepoRoot(current)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  throw new Error(
    'Unable to locate czero-life-workbench repository root (package.json with name "czero-life-workbench" not found)'
  );
}

export function resolveSpaceDir(explicitSpaceDir?: string, repoRoot?: string): string {
  if (explicitSpaceDir && explicitSpaceDir.trim().length > 0) {
    return path.resolve(explicitSpaceDir);
  }
  if (process.env.CZERO_SPACE_DIR && process.env.CZERO_SPACE_DIR.trim().length > 0) {
    return path.resolve(process.env.CZERO_SPACE_DIR);
  }
  const root = repoRoot ?? resolveRepoRoot();
  return path.resolve(root, 'my-space');
}

export type InstalledAssetKind = 'plugins' | 'themes' | 'connectors' | 'packs';

/**
 * Resolves the writable directory for user/cloud installed extensions (`plugins`, `themes`,
 * `connectors`, `packs`). Under the Tauri desktop A/B slot runtime (`CZERO_INSTALLED_ROOT`),
 * installed extensions live outside versioned kernel slots so hot updates never discard
 * installed cloud/member plugins or themes.
 */
export function resolveInstalledAssetsDir(
  repoRoot: string,
  kind: InstalledAssetKind
): string {
  const overrideRoot = process.env.CZERO_INSTALLED_ROOT?.trim();
  if (overrideRoot) {
    return path.resolve(overrideRoot, kind);
  }
  return path.join(path.resolve(repoRoot), kind, 'installed');
}

/**
 * Returns the writable desktop A/B slot runtime directory when hosted by the Tauri desktop shell
 * (`CZERO_RUNTIME_DIR`), or `null` in standard standalone/CLI mode.
 */
export function resolveDesktopRuntimeDir(): string | null {
  const raw = process.env.CZERO_RUNTIME_DIR?.trim();
  return raw ? path.resolve(raw) : null;
}

/**
 * Returns whether the current server is running inside the desktop client shell.
 */
export function isDesktopShellRuntime(): boolean {
  return process.env.CZERO_DESKTOP_SHELL === '1' || Boolean(process.env.CZERO_RUNTIME_DIR?.trim());
}

/**
 * Resolves the directory storing on-demand heavy AI addons (`voice-asr`, `semantic-onnx`).
 */
export function resolveAddonsDir(spaceDir?: string, repoRoot?: string): string {
  const explicit = process.env.CZERO_ADDONS_DIR?.trim();
  if (explicit) {
    return path.resolve(explicit);
  }
  const runtimeDir = resolveDesktopRuntimeDir();
  if (runtimeDir) {
    return path.join(runtimeDir, 'addons');
  }
  if (spaceDir && spaceDir.trim().length > 0) {
    return path.join(path.resolve(spaceDir), '.runtime', 'addons');
  }
  const root = repoRoot ?? resolveRepoRoot();
  return path.join(path.resolve(root), '.runtime', 'addons');
}

export async function atomicWriteFile(targetPath: string, content: string): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpName = `.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(dir, tmpName);
  try {
    await fs.writeFile(tmpPath, content, 'utf-8');
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export async function atomicWriteJson(targetPath: string, data: unknown): Promise<void> {
  await atomicWriteFile(targetPath, `${JSON.stringify(data, null, 2)}\n`);
}
