import { randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { atomicWriteJson } from '../schema/index.js';
import {
  type UpdaterRuntimeState,
  UpdaterRuntimeStateSchema
} from './types.js';

export const UPDATER_RUNTIME_DIR_NAME = '.runtime';
export const UPDATER_STATE_FILE_NAME = 'updater-state.json';
export const UPDATER_STAGED_RELEASES_DIR_NAME = 'staged-releases';
export const MACHINE_INSTANCE_ID_DIR_NAME = '.czero-life-workbench';
export const MACHINE_INSTANCE_ID_FILE_NAME = 'instance-id';

const INSTANCE_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const uninitializedMemoryStateBySpace = new Map<string, UpdaterRuntimeState>();

function isValidInstanceUuid(value: unknown): value is string {
  return typeof value === 'string' && INSTANCE_UUID_RE.test(value.trim());
}

export function isSpaceInitializedOnDisk(spaceDir: string): boolean {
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

export function resolveStagedReleasesRootDir(spaceDir: string): string {
  return path.join(resolveUpdaterRuntimeDir(spaceDir), UPDATER_STAGED_RELEASES_DIR_NAME);
}

export function resolveStagedArchiveAbsPath(
  spaceDir: string,
  stagedArchiveRelPath: string
): string | null {
  const runtimeDir = path.resolve(resolveUpdaterRuntimeDir(spaceDir));
  const resolved = path.resolve(runtimeDir, stagedArchiveRelPath);
  const rel = path.relative(runtimeDir, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return resolved;
}

/**
 * Resolves the user-level machine anonymous ID file path (`~/.czero-life-workbench/instance-id`).
 * Sharing one random anonymous UUID across folders on the same computer ensures:
 * - Deploying into two folders on the same machine counts as 1 user
 * - Restarting in uninitialized demo mode never mints duplicate random UUIDs
 * - Distinct computers on the same LAN/Wi-Fi keep separate IDs
 * - Unit tests under VITEST stay isolated unless an explicit path override is provided
 */
export function resolveMachineInstanceIdFilePath(overridePath?: string): string | null {
  const explicit =
    overridePath?.trim() || process.env.CZERO_UPDATER_MACHINE_ID_PATH?.trim();
  if (explicit) {
    return path.resolve(explicit);
  }
  if (process.env.VITEST) {
    return null;
  }
  try {
    const home = os.homedir();
    if (!home) return null;
    return path.join(home, MACHINE_INSTANCE_ID_DIR_NAME, MACHINE_INSTANCE_ID_FILE_NAME);
  } catch {
    return null;
  }
}

async function readOrInitMachineInstanceId(
  preferredExistingId?: string,
  overridePath?: string
): Promise<{ instanceId: string; persisted: boolean }> {
  const fallbackId = isValidInstanceUuid(preferredExistingId)
    ? preferredExistingId.trim().toLowerCase()
    : randomUUID();
  const machineFilePath = resolveMachineInstanceIdFilePath(overridePath);
  if (!machineFilePath) {
    return { instanceId: fallbackId, persisted: false };
  }

  try {
    const raw = (await fs.readFile(machineFilePath, 'utf-8')).trim();
    if (isValidInstanceUuid(raw)) {
      return { instanceId: raw.toLowerCase(), persisted: true };
    }
  } catch {
    // Missing or unreadable machine ID file — initialize below
  }

  try {
    await fs.mkdir(path.dirname(machineFilePath), { recursive: true, mode: 0o700 });
    const tmpPath = `${machineFilePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmpPath, `${fallbackId}\n`, { encoding: 'utf-8', mode: 0o600 });
    await fs.rename(tmpPath, machineFilePath);
    return { instanceId: fallbackId, persisted: true };
  } catch {
    // Best-effort persistence: read-only environments fall back gracefully
    return { instanceId: fallbackId, persisted: false };
  }
}

export function maskInstanceId(instanceId: string): string {
  const clean = instanceId.trim();
  if (clean.length < 16) return clean;
  return `${clean.slice(0, 8)}-••••-${clean.slice(-4)}`;
}

export function createInitialUpdaterRuntimeState(
  initialBuiltinPluginIds: string[] = [],
  instanceId?: string
): UpdaterRuntimeState {
  return UpdaterRuntimeStateSchema.parse({
    schemaVersion: '1.0.0',
    instanceId: isValidInstanceUuid(instanceId) ? instanceId.trim().toLowerCase() : randomUUID(),
    telemetryEnabled: true,
    autoUpdateEnabled: true,
    autoUpdateUserConfigured: false,
    dismissedReleaseVersion: null,
    dismissedAnnouncementId: null,
    seenBuiltinPluginIds: [...new Set(initialBuiltinPluginIds)],
    lastCheckedAt: null,
    lastCheckError: null,
    lastCheckCache: null,
    stagedRelease: null,
    managedGitOverlay: null,
    lastUpdateRecord: null,
    updatedAt: new Date().toISOString()
  });
}

export async function readOrInitUpdaterRuntimeState(
  spaceDir: string,
  currentBuiltinPluginIds: string[] = [],
  options?: { machineIdFilePath?: string }
): Promise<UpdaterRuntimeState> {
  const resolvedSpace = path.resolve(spaceDir);
  const statePath = resolveUpdaterStateFilePath(resolvedSpace);
  try {
    const raw = await fs.readFile(statePath, 'utf-8');
    const rawJson = JSON.parse(raw) as Record<string, unknown>;
    const parsed = UpdaterRuntimeStateSchema.safeParse(rawJson);
    if (parsed.success) {
      uninitializedMemoryStateBySpace.delete(resolvedSpace);
      const machine = await readOrInitMachineInstanceId(
        parsed.data.instanceId,
        options?.machineIdFilePath
      );
      const idChanged =
        machine.persisted && machine.instanceId !== parsed.data.instanceId;
      const shouldSeedBuiltins =
        parsed.data.seenBuiltinPluginIds.length === 0 &&
        currentBuiltinPluginIds.length > 0 &&
        !parsed.data.lastUpdateRecord;
      // Seamless default migration: legacy state files from v0.1.0-v0.1.2 lacked
      // `autoUpdateUserConfigured` and wrote `autoUpdateEnabled: false` as the old default.
      // Upgrade those untouched files to the new Chrome/VS Code default (`true`) once, while
      // strictly respecting any explicit user choice (`autoUpdateUserConfigured: true`).
      const shouldMigrateLegacyAutoUpdateDefault =
        rawJson.autoUpdateUserConfigured === undefined &&
        parsed.data.autoUpdateEnabled === false;

      if (idChanged || shouldSeedBuiltins || shouldMigrateLegacyAutoUpdateDefault) {
        const next: UpdaterRuntimeState = {
          ...parsed.data,
          ...(idChanged ? { instanceId: machine.instanceId } : {}),
          ...(shouldSeedBuiltins
            ? { seenBuiltinPluginIds: [...new Set(currentBuiltinPluginIds)] }
            : {}),
          ...(shouldMigrateLegacyAutoUpdateDefault
            ? { autoUpdateEnabled: true, autoUpdateUserConfigured: false }
            : {}),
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

  // Zero-pollution guarantee: never touch spaceDir on disk before it is initialized.
  // Reusing the user-level machine ID prevents uninitialized demo restarts from minting
  // duplicate anonymous instances in telemetry.
  if (!isSpaceInitializedOnDisk(resolvedSpace)) {
    const existingMem = uninitializedMemoryStateBySpace.get(resolvedSpace);
    const machine = await readOrInitMachineInstanceId(
      existingMem?.instanceId,
      options?.machineIdFilePath
    );
    if (existingMem) {
      if (machine.persisted && existingMem.instanceId !== machine.instanceId) {
        const synced: UpdaterRuntimeState = {
          ...existingMem,
          instanceId: machine.instanceId,
          updatedAt: new Date().toISOString()
        };
        uninitializedMemoryStateBySpace.set(resolvedSpace, synced);
        return synced;
      }
      return existingMem;
    }
    const mem = createInitialUpdaterRuntimeState(
      currentBuiltinPluginIds,
      machine.instanceId
    );
    uninitializedMemoryStateBySpace.set(resolvedSpace, mem);
    return mem;
  }

  const existingMem = uninitializedMemoryStateBySpace.get(resolvedSpace);
  const machine = await readOrInitMachineInstanceId(
    existingMem?.instanceId,
    options?.machineIdFilePath
  );
  const fresh: UpdaterRuntimeState = existingMem
    ? {
        ...existingMem,
        instanceId: machine.instanceId,
        updatedAt: new Date().toISOString()
      }
    : createInitialUpdaterRuntimeState(currentBuiltinPluginIds, machine.instanceId);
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

export function resetUninitializedUpdaterStateCacheForTests(): void {
  uninitializedMemoryStateBySpace.clear();
}
