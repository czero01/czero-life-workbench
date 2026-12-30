import { randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJson } from '../schema/index.js';
import {
  type UpdaterRuntimeState,
  UpdaterRuntimeStateSchema
} from './types.js';

export const UPDATER_RUNTIME_DIR_NAME = '.runtime';
export const UPDATER_STATE_FILE_NAME = 'updater-state.json';

const uninitializedMemoryStateBySpace = new Map<string, UpdaterRuntimeState>();

function isSpaceInitializedOnDisk(spaceDir: string): boolean {
  const resolved = path.resolve(spaceDir);
  return (
    fsSync.existsSync(path.join(resolved, 'profile.json')) &&
    fsSync.existsSync(path.join(resolved, 'layout.json'))
  );
}

export function resolveUpdaterRuntimeDir(spaceDir: string): string {
  return path.join(path.resolve(spaceDir), UPDATER_RUNTIME_DIR_NAME);
}

export function resolveUpdaterStateFilePath(spaceDir: string): string {
  return path.join(resolveUpdaterRuntimeDir(spaceDir), UPDATER_STATE_FILE_NAME);
}

export function maskInstanceId(instanceId: string): string {
  const clean = instanceId.trim();
  if (clean.length < 16) return clean;
  return `${clean.slice(0, 8)}-••••-${clean.slice(-4)}`;
}

export function createInitialUpdaterRuntimeState(
  initialBuiltinPluginIds: string[] = []
): UpdaterRuntimeState {
  return UpdaterRuntimeStateSchema.parse({
    schemaVersion: '1.0.0',
    instanceId: randomUUID(),
    telemetryEnabled: true,
    autoUpdateEnabled: false,
    dismissedReleaseVersion: null,
    dismissedAnnouncementId: null,
    seenBuiltinPluginIds: [...new Set(initialBuiltinPluginIds)],
    lastCheckedAt: null,
    lastCheckError: null,
    lastCheckCache: null,
    lastUpdateRecord: null,
    updatedAt: new Date().toISOString()
  });
}

export async function readOrInitUpdaterRuntimeState(
  spaceDir: string,
  currentBuiltinPluginIds: string[] = []
): Promise<UpdaterRuntimeState> {
  const resolvedSpace = path.resolve(spaceDir);
  const statePath = resolveUpdaterStateFilePath(resolvedSpace);
  try {
    const raw = await fs.readFile(statePath, 'utf-8');
    const parsed = UpdaterRuntimeStateSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      uninitializedMemoryStateBySpace.delete(resolvedSpace);
      if (
        parsed.data.seenBuiltinPluginIds.length === 0 &&
        currentBuiltinPluginIds.length > 0 &&
        !parsed.data.lastUpdateRecord
      ) {
        const next: UpdaterRuntimeState = {
          ...parsed.data,
          seenBuiltinPluginIds: [...new Set(currentBuiltinPluginIds)],
          updatedAt: new Date().toISOString()
        };
        await writeUpdaterRuntimeState(resolvedSpace, next);
        return next;
      }
      return parsed.data;
    }
  } catch {
    // Missing or unreadable runtime state file
  }

  // Zero-pollution guarantee: never touch disk in demo fallback mode before spaceDir is initialized
  if (!isSpaceInitializedOnDisk(resolvedSpace)) {
    const existingMem = uninitializedMemoryStateBySpace.get(resolvedSpace);
    if (existingMem) return existingMem;
    const mem = createInitialUpdaterRuntimeState(currentBuiltinPluginIds);
    uninitializedMemoryStateBySpace.set(resolvedSpace, mem);
    return mem;
  }

  const fresh = uninitializedMemoryStateBySpace.get(resolvedSpace) ??
    createInitialUpdaterRuntimeState(currentBuiltinPluginIds);
  uninitializedMemoryStateBySpace.delete(resolvedSpace);
  await writeUpdaterRuntimeState(resolvedSpace, fresh);
  return fresh;
}

export async function writeUpdaterRuntimeState(
  spaceDir: string,
  state: UpdaterRuntimeState
): Promise<UpdaterRuntimeState> {
  const resolvedSpace = path.resolve(spaceDir);
  const validated = UpdaterRuntimeStateSchema.parse({
    ...state,
    updatedAt: new Date().toISOString()
  });
  if (!isSpaceInitializedOnDisk(resolvedSpace)) {
    uninitializedMemoryStateBySpace.set(resolvedSpace, validated);
    return validated;
  }
  uninitializedMemoryStateBySpace.delete(resolvedSpace);
  const runtimeDir = resolveUpdaterRuntimeDir(resolvedSpace);
  await fs.mkdir(runtimeDir, { recursive: true });
  await atomicWriteJson(resolveUpdaterStateFilePath(resolvedSpace), validated);
  return validated;
}
