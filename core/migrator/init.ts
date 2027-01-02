import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CURRENT_SCHEMA_VERSION,
  SUPPORTED_SCHEMA_VERSIONS,
  atomicWriteJson,
  ensureMinimalSpace,
  resolveRepoRoot
} from '../schema/index.js';
import { isBackupExcludedEntry, snapshotSpace } from './snapshot.js';

export interface InitSpaceOptions {
  force?: boolean;
  repoRoot?: string;
  exampleDir?: string;
}

export interface InitSpaceResult {
  spaceDir: string;
  exampleDir: string;
  fileCount: number;
  backupDir: string | null;
}

async function exists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function copyExampleTree(srcDir: string, destDir: string): Promise<number> {
  await fs.mkdir(destDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  let count = 0;

  for (const entry of entries) {
    if (isBackupExcludedEntry(entry.name)) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      count += await copyExampleTree(srcPath, destPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, destPath);
      count += 1;
    }
  }

  return count;
}

async function countFilesRecursive(dirPath: string): Promise<number> {
  if (!(await exists(dirPath))) {
    return 0;
  }
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  let count = 0;
  for (const entry of entries) {
    if (isBackupExcludedEntry(entry.name)) {
      continue;
    }
    const childPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      count += await countFilesRecursive(childPath);
    } else if (entry.isFile()) {
      count += 1;
    }
  }
  return count;
}

export async function initSpace(
  spaceDir: string,
  options: InitSpaceOptions = {}
): Promise<InitSpaceResult> {
  const resolvedSpaceDir = path.resolve(spaceDir);
  const repoRoot = options.repoRoot ?? resolveRepoRoot(import.meta.url);
  const explicitExampleDir = options.exampleDir
    ? path.resolve(options.exampleDir)
    : null;

  if (explicitExampleDir && !(await exists(explicitExampleDir))) {
    throw new Error(
      `Seed directory my-space.example was not found at: ${explicitExampleDir}`
    );
  }

  const alreadyInitialized =
    (await exists(path.join(resolvedSpaceDir, 'profile.json'))) ||
    (await exists(path.join(resolvedSpaceDir, 'layout.json')));

  if (alreadyInitialized && !options.force) {
    throw new Error(
      `Space directory ${resolvedSpaceDir} is already initialized. Re-run with --force to create a backup snapshot and reinitialize.`
    );
  }

  let backupDir: string | null = null;
  if (alreadyInitialized && options.force) {
    const snap = await snapshotSpace(resolvedSpaceDir);
    backupDir = snap.backupDir;
  }

  if (!explicitExampleDir) {
    if (alreadyInitialized && options.force) {
      await fs.rm(path.join(resolvedSpaceDir, 'profile.json'), { force: true });
      await fs.rm(path.join(resolvedSpaceDir, 'layout.json'), { force: true });
      await fs.rm(path.join(resolvedSpaceDir, 'data'), { recursive: true, force: true });
    }
    await ensureMinimalSpace(repoRoot, resolvedSpaceDir, {
      seedDefaults: true,
      seedMode: 'empty'
    });
    const fileCount = await countFilesRecursive(resolvedSpaceDir);
    return {
      spaceDir: resolvedSpaceDir,
      exampleDir: '',
      fileCount,
      backupDir
    };
  }

  const fileCount = await copyExampleTree(explicitExampleDir, resolvedSpaceDir);
  await fs.mkdir(path.join(resolvedSpaceDir, 'plugins'), { recursive: true });
  await fs.mkdir(path.join(resolvedSpaceDir, 'data'), { recursive: true });

  // Only the new copy receives first-run settings. Respect explicit onboarding state in templates.
  const supportedSet = new Set<string>(SUPPORTED_SCHEMA_VERSIONS);
  for (const jsonName of ['profile.json', 'layout.json']) {
    const filePath = path.join(resolvedSpaceDir, jsonName);
    if (!(await exists(filePath))) continue;
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, 'utf-8')) as Record<string, unknown>;
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        typeof parsed.schemaVersion === 'string' &&
        supportedSet.has(parsed.schemaVersion)
      ) {
        const firstRun = jsonName === 'profile.json' && !alreadyInitialized && !parsed.onboarding;
        if (!firstRun && parsed.schemaVersion === CURRENT_SCHEMA_VERSION) continue;
        await atomicWriteJson(filePath, {
          ...parsed,
          ...(firstRun ? { onboarding: { autoLaunchZeroBarrier: true } } : {}),
          schemaVersion: CURRENT_SCHEMA_VERSION
        });
      }
    } catch {
      // Leave unparseable seed fixtures untouched
    }
  }

  return {
    spaceDir: resolvedSpaceDir,
    exampleDir: explicitExampleDir,
    fileCount,
    backupDir
  };
}
