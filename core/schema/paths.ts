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
