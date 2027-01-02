import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { resolvePreservedSchemaVersion } from './version.js';
import { safeIdSchema } from './ids.js';
import { PackManifestSchema } from './pack.js';
import { atomicWriteJson, resolveInstalledAssetsDir, resolveSafeChild } from './paths.js';
import {
  type PluginLoadIssue,
  type PluginManifest,
  PluginManifestSchema,
  type PluginNavSlot,
  type PluginRegistryFile,
  PluginRegistryFileSchema,
  type PluginSource,
  type PluginStateOverride,
  PluginStateOverrideSchema,
  type PluginStatesFile,
  PluginStatesFileSchema,
  type PluginWorkspaceConfig,
  RESERVED_PLUGIN_IDS,
  type ResolvedPlugin,
  isLoopbackWorkspaceUrl,
  isReservedCatalogPluginPrefix,
  isReservedOfficialPluginPrefix,
  isSafeRestartScriptRelativePath,
  packManifestToPluginManifest,
  resolvePluginCategory,
  resolvePluginWorkspaceSrc
} from './plugin.js';

export interface PluginLookupResult {
  manifest: PluginManifest;
  source: PluginSource;
  pluginDir: string | null;
  manifestPath: string;
  state: PluginStateOverride;
  enabled: boolean;
  isLegacyPack?: boolean;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

const LegacyEnvelope = PluginRegistryFileSchema.extend({
  registered: z.record(z.unknown()).default({}),
  states: z.record(z.unknown()).default({})
}).passthrough();

export async function readPluginRegistryFile(spaceDir?: string) {
  const registry: PluginRegistryFile = PluginRegistryFileSchema.parse({});
  const issues: PluginLoadIssue[] = [];
  const warnings: string[] = [];
  if (!spaceDir) return { registry, warnings, issues };
  const file = resolveSafeChild(spaceDir, 'plugins', 'registry.json');
  const invalid = (key?: string) => {
    const id = safeIdSchema.safeParse(key);
    issues.push({ source: 'registered', code: 'INVALID_REGISTRY', ...(id.success ? { id: id.data } : {}) });
    warnings.push(`Invalid plugin registry plugins/registry.json${id.success ? ' (' + id.data + ')' : ''}`);
  };
  try {
    const raw = LegacyEnvelope.parse(JSON.parse(await fs.readFile(file, 'utf-8')));
    registry.schemaVersion = raw.schemaVersion;
    registry.updatedAt = raw.updatedAt;
    for (const [key, value] of Object.entries(raw.registered)) {
      const manifest = PluginManifestSchema.safeParse(value);
      if (!manifest.success || !safeIdSchema.safeParse(key).success) invalid(key);
      else registry.registered[key] = manifest.data;
    }
    for (const [key, value] of Object.entries(raw.states)) {
      const state = PluginStateOverrideSchema.safeParse(value);
      if (!state.success || !safeIdSchema.safeParse(key).success) invalid(key);
      else registry.states[key] = state.data;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') invalid();
  }
  return { registry, warnings, issues };
}

// Validate overrides independently so a single incompatible setting cannot reset
// every other plugin. Preserve unrecognized records verbatim across unrelated writes.
const StateEnvelope = PluginStatesFileSchema.extend({
  states: z.record(z.unknown()).default({})
});

async function readStateEnvelope(file: string) {
  try {
    return StateEnvelope.parse(JSON.parse(await fs.readFile(file, 'utf-8')));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return StateEnvelope.parse({});
    throw new Error('Invalid plugin state file plugins/state.json. Repair it before writing settings.');
  }
}

export async function readPluginStatesFile(
  spaceDir?: string
): Promise<{ statesFile: PluginStatesFile; warnings: string[]; issues: PluginLoadIssue[] }> {
  const { registry, warnings, issues } = await readPluginRegistryFile(spaceDir);
  const states = { ...registry.states };
  const fallback = { statesFile: PluginStatesFileSchema.parse({ states, updatedAt: registry.updatedAt }), warnings, issues };
  if (!spaceDir) return fallback;
  try {
    const envelope = await readStateEnvelope(resolveSafeChild(spaceDir, 'plugins', 'state.json'));
    for (const [id, raw] of Object.entries(envelope.states)) {
      const parsed = PluginStateOverrideSchema.safeParse(raw);
      const validId = safeIdSchema.safeParse(id).success;
      if (!validId || !parsed.success) {
        issues.push({ source: 'registered', code: 'INVALID_STATE', ...(validId ? { id } : {}) });
        warnings.push(`Invalid plugin state file plugins/state.json (${validId ? id : 'invalid ID'})`);
        // Do not automatically enable a service whose override could not be interpreted.
        if (validId) states[id] = { enabled: false };
        continue;
      }
      states[id] = parsed.data;
    }
    return { statesFile: { ...envelope, states }, warnings, issues };
  } catch {
    warnings.push('Invalid plugin state file plugins/state.json');
    issues.push({ source: 'registered', code: 'INVALID_STATE' });
    return fallback;
  }
}

export async function writePluginStatesFile(
  spaceDir: string,
  states: Record<string, PluginStateOverride>
): Promise<void> {
  const statePath = resolveSafeChild(spaceDir, 'plugins', 'state.json');
  const previous = await readStateEnvelope(statePath);
  const validated = PluginStatesFileSchema.parse({
    ...previous,
    schemaVersion: resolvePreservedSchemaVersion(previous.schemaVersion),
    states,
    updatedAt: new Date().toISOString()
  });
  const preserved = Object.entries(previous.states).filter(([id, record]) =>
    !safeIdSchema.safeParse(id).success || !PluginStateOverrideSchema.safeParse(record).success
  );
  await atomicWriteJson(statePath, {
    ...validated,
    states: { ...validated.states, ...Object.fromEntries(preserved) }
  });
}

/**
 * Keeps `my-space/plugins/state.json` synchronized whenever `layout.json` `enabledPacks` changes,
 * without touching disk if `state.json` doesn't exist yet and nothing differs from defaults.
 */
export async function syncPluginEnabledStatesWithLayout(
  spaceDir: string,
  enabledPackIds: readonly string[],
  knownCardPluginIds: readonly string[],
  options?: {
    preserveUnsetIds?: ReadonlySet<string>;
    forcePersistIds?: ReadonlySet<string>;
  }
): Promise<void> {
  const statePath = resolveSafeChild(spaceDir, 'plugins', 'state.json');
  const stateExists = await pathExists(statePath);
  const { statesFile } = await readPluginStatesFile(spaceDir);
  const enabledSet = new Set(enabledPackIds);
  const now = new Date().toISOString();
  let mutated = false;

  const nextStates: Record<string, PluginStateOverride> = {
    ...statesFile.states
  };

  for (const pluginId of knownCardPluginIds) {
    const shouldEnable = enabledSet.has(pluginId);
    const existing = nextStates[pluginId];
    if (!existing && !shouldEnable && options?.preserveUnsetIds?.has(pluginId)) {
      continue;
    }
    if (existing) {
      if (existing.enabled !== shouldEnable) {
        nextStates[pluginId] = {
          ...existing,
          enabled: shouldEnable,
          updatedAt: now
        };
        mutated = true;
      }
    } else if (stateExists || options?.forcePersistIds?.has(pluginId)) {
      nextStates[pluginId] = {
        enabled: shouldEnable,
        updatedAt: now
      };
      mutated = true;
    }
  }

  if (mutated) {
    await writePluginStatesFile(spaceDir, nextStates);
  }
}

export async function writeUserPluginManifest(
  spaceDir: string,
  manifest: PluginManifest
): Promise<string> {
  const validated = PluginManifestSchema.parse({
    ...manifest,
    schemaVersion: resolvePreservedSchemaVersion(manifest.schemaVersion)
  });
  const pluginDir = resolveSafeChild(spaceDir, 'plugins', validated.id);
  await fs.mkdir(pluginDir, { recursive: true });
  const manifestPath = resolveSafeChild(pluginDir, 'plugin.json');
  await atomicWriteJson(manifestPath, validated);
  return manifestPath;
}

export async function deleteUserPluginFiles(
  spaceDir: string,
  pluginId: string
): Promise<void> {
  const validId = safeIdSchema.parse(pluginId);
  const userPluginDir = resolveSafeChild(spaceDir, 'plugins', validId);
  await fs.rm(userPluginDir, { recursive: true, force: true });

  // Also clean up any unmigrated legacy custom-pack or legacy registry entry with this ID
  const legacyCustomPackPath = resolveSafeChild(spaceDir, 'custom-packs', `${validId}.json`);
  await fs.rm(legacyCustomPackPath, { force: true }).catch(() => undefined);

  await removeLegacyRegistryEntry(spaceDir, validId);
}

/** Only remove the migrated entry, preserving even unrecognized sibling records. */
export async function removeLegacyRegistryEntry(spaceDir: string, pluginId: string) {
  const id = safeIdSchema.parse(pluginId);
  const file = resolveSafeChild(spaceDir, 'plugins', 'registry.json');
  if (!(await pathExists(file))) return;
  const raw = LegacyEnvelope.parse(JSON.parse(await fs.readFile(file, 'utf-8')));
  if (!Object.hasOwn(raw.registered, id) && !Object.hasOwn(raw.states, id)) return;
  delete raw.registered[id];
  delete raw.states[id];
  if (!Object.keys(raw.registered).length && !Object.keys(raw.states).length &&
      Object.keys(raw).every(key => ['registered', 'states', 'updatedAt', 'schemaVersion'].includes(key))) {
    await fs.rm(file, { force: true });
  } else {
    await atomicWriteJson(file, { ...raw, updatedAt: new Date().toISOString() });
  }
}

async function readLayoutEnabledSetIfPresent(
  spaceDir?: string
): Promise<Set<string> | null> {
  if (!spaceDir) return null;
  const layoutPath = resolveSafeChild(spaceDir, 'layout.json');
  if (!(await pathExists(layoutPath))) {
    return null;
  }
  try {
    const raw = JSON.parse(await fs.readFile(layoutPath, 'utf-8')) as {
      enabledPacks?: unknown;
    };
    if (Array.isArray(raw?.enabledPacks)) {
      const validIds = raw.enabledPacks.filter(
        (id): id is string => typeof id === 'string' && id.length > 0
      );
      if (raw.enabledPacks.length === 0 || validIds.length > 0) {
        return new Set(validIds);
      }
    }
  } catch {
    // Fallback to plugin state if layout.json is unreadable
  }
  return null;
}

function computePluginEnabled(
  manifest: PluginManifest,
  source: PluginSource,
  state: PluginStateOverride | undefined,
  layoutEnabledSet: Set<string> | null
): boolean {
  // Built-in core native workspaces (e.g. core-obsidian) stay enabled by default for both
  // fresh and upgrading users unless explicitly toggled off in state.json.
  if (
    source === 'official' &&
    resolvePluginCategory(manifest, source) === 'core' &&
    manifest.slots.workspace?.kind === 'builtin'
  ) {
    if (state?.enabled !== undefined) {
      return state.enabled !== false;
    }
    return true;
  }
  if (manifest.slots.bentoCards.length > 0 && layoutEnabledSet) {
    return layoutEnabledSet.has(manifest.id);
  }
  // Never auto-enable non-core official plugins without explicit user activation.
  if (
    source === 'official' &&
    resolvePluginCategory(manifest, source) !== 'core' &&
    state?.enabled === undefined
  ) {
    return false;
  }
  return (state?.enabled ?? true) !== false;
}

async function scanPluginDirectories(
  baseDir: string,
  options: {
    skipNames?: Set<string>;
    source: PluginSource;
    states: Record<string, PluginStateOverride>;
    layoutEnabledSet: Set<string> | null;
    reservedConflictIds?: ReadonlySet<string>;
    issues: PluginLoadIssue[];
  }
): Promise<{ plugins: PluginLookupResult[]; warnings: string[] }> {
  const plugins: PluginLookupResult[] = [];
  const warnings: string[] = [];

  if (!(await pathExists(baseDir))) {
    return { plugins, warnings };
  }

  const entries = await fs.readdir(baseDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    if (options.skipNames?.has(entry.name)) continue;

    const issue = (code: PluginLoadIssue['code'], fields?: string[]) => {
      options.issues.push({
        source: options.source, code,
        ...(safeIdSchema.safeParse(entry.name).success ? { id: entry.name } : {}),
        ...(fields?.length ? { fields } : {})
      });
    };
    if (!safeIdSchema.safeParse(entry.name).success) {
      issue('INVALID_MANIFEST');
      warnings.push(`Skipped plugin directory "${entry.name}": invalid safeId`);
      continue;
    }

    if (RESERVED_PLUGIN_IDS.has(entry.name) || options.reservedConflictIds?.has(entry.name)) {
      issue('ID_CONFLICT');
      warnings.push(
        `Skipped plugin directory "${entry.name}": ID collides with a built-in workbench cabin or official plugin`
      );
      continue;
    }

    let pluginDir: string;
    let manifestPath: string;
    try {
      pluginDir = resolveSafeChild(baseDir, entry.name);
      manifestPath = resolveSafeChild(pluginDir, 'plugin.json');
    } catch (err) {
      issue('UNREADABLE_MANIFEST');
      warnings.push(
        `Skipped plugin directory "${entry.name}": ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      continue;
    }

    if (!(await pathExists(manifestPath))) {
      issue('MISSING_MANIFEST');
      continue;
    }

    try {
      const raw = await fs.readFile(manifestPath, 'utf-8');
      const parsed = PluginManifestSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        issue('INVALID_MANIFEST', parsed.error.issues.slice(0, 5).map(i => i.path.join('.')));
        warnings.push(`Invalid plugin manifest for ${entry.name}: ${parsed.error.issues.map(i => i.path.join('.')).join(', ')}`);
        continue;
      }
      if (parsed.data.id !== entry.name) {
        issue('ID_MISMATCH');
        warnings.push(
          `Plugin manifest id "${parsed.data.id}" does not match folder name "${entry.name}"`
        );
        continue;
      }
      if (
        RESERVED_PLUGIN_IDS.has(parsed.data.id) ||
        options.reservedConflictIds?.has(parsed.data.id)
      ) {
        issue('ID_CONFLICT');
        warnings.push(
          `Plugin manifest id "${parsed.data.id}" collides with a reserved workbench ID`
        );
        continue;
      }
      if (
        options.source !== 'official' &&
        parsed.data.slots.workspace?.kind === 'builtin'
      ) {
        issue('BUILTIN_RESTRICTED');
        warnings.push(
          `Skipped plugin "${parsed.data.id}": workspace kind "builtin" is restricted to official built-in plugins`
        );
        continue;
      }

      const rawState = options.states[parsed.data.id];
      const enabled = computePluginEnabled(
        parsed.data,
        options.source,
        rawState,
        options.layoutEnabledSet
      );
      const state: PluginStateOverride = {
        ...(rawState ?? {}),
        enabled
      };
      plugins.push({
        manifest: parsed.data,
        source: options.source,
        pluginDir,
        manifestPath,
        state,
        enabled
      });
    } catch (err) {
      issue(err instanceof SyntaxError ? 'INVALID_MANIFEST' : 'UNREADABLE_MANIFEST');
      warnings.push(`Failed to load plugin manifest for ${entry.name}`);
    }
  }

  return { plugins, warnings };
}

/**
 * Legacy fallback scanner for `packs/<id>/manifest.json` and `packs/installed/<id>/manifest.json`,
 * ensuring seamless compatibility with legacy isolated test fixtures or older community packs.
 */
async function scanLegacyPackDirectoriesAsPlugins(
  baseDir: string,
  options: {
    skipNames?: Set<string>;
    source: 'official' | 'installed';
    states: Record<string, PluginStateOverride>;
    layoutEnabledSet: Set<string> | null;
    existingIds: ReadonlySet<string>;
  }
): Promise<{ plugins: PluginLookupResult[]; warnings: string[] }> {
  const plugins: PluginLookupResult[] = [];
  const warnings: string[] = [];

  if (!(await pathExists(baseDir))) {
    return { plugins, warnings };
  }

  const entries = await fs.readdir(baseDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    if (options.skipNames?.has(entry.name)) continue;
    if (!safeIdSchema.safeParse(entry.name).success) continue;
    if (options.existingIds.has(entry.name) || RESERVED_PLUGIN_IDS.has(entry.name)) {
      continue;
    }

    const packDir = resolveSafeChild(baseDir, entry.name);
    const manifestPath = resolveSafeChild(packDir, 'manifest.json');
    if (!(await pathExists(manifestPath))) continue;

    try {
      const raw = await fs.readFile(manifestPath, 'utf-8');
      const parsed = PackManifestSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        warnings.push(
          `Invalid pack manifest at ${manifestPath}: ${parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`
        );
        continue;
      }
      const pluginManifest = packManifestToPluginManifest(parsed.data);
      const rawState = options.states[pluginManifest.id];
      const enabled = computePluginEnabled(
        pluginManifest,
        options.source,
        rawState,
        options.layoutEnabledSet
      );
      plugins.push({
        manifest: pluginManifest,
        source: options.source,
        pluginDir: packDir,
        manifestPath,
        state: { ...(rawState ?? {}), enabled },
        enabled,
        isLegacyPack: true
      });
    } catch (err) {
      warnings.push(
        `Failed to load pack manifest ${manifestPath}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  return { plugins, warnings };
}

export async function listAvailablePluginsWithWarnings(
  repoRoot: string,
  spaceDir?: string
): Promise<{ plugins: PluginLookupResult[]; warnings: string[]; issues: PluginLoadIssue[] }> {
  const pluginsById = new Map<string, PluginLookupResult>();
  const warnings: string[] = [];

  const [{ statesFile, warnings: stateWarnings, issues }, layoutEnabledSet] = await Promise.all([
    readPluginStatesFile(spaceDir),
    readLayoutEnabledSetIfPresent(spaceDir)
  ]);
  warnings.push(...stateWarnings);
  const states = statesFile.states;

  // Pre-scan existing user-space plugin IDs (`my-space/plugins/<id>/plugin.json`) so
  // non-reserved (`!core-*` and `!official-*`) custom boards are never silently hijacked
  // by a later identically named non-prefixed plugin.
  const preExistingUserIds = new Set<string>();
  if (spaceDir) {
    const spacePluginsDir = path.join(spaceDir, 'plugins');
    if (await pathExists(spacePluginsDir)) {
      const entries = await fs.readdir(spacePluginsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        if (!safeIdSchema.safeParse(entry.name).success) continue;
        if (RESERVED_PLUGIN_IDS.has(entry.name) || isReservedCatalogPluginPrefix(entry.name)) {
          continue;
        }
        const manifestPath = resolveSafeChild(spacePluginsDir, entry.name, 'plugin.json');
        if (await pathExists(manifestPath)) {
          preExistingUserIds.add(entry.name);
        }
      }
    }
  }

  // Legacy registrations own their IDs even before the first migration.
  const { registry } = await readPluginRegistryFile(spaceDir);
  for (const issue of issues) {
    if (issue.code === 'INVALID_REGISTRY' && issue.id && !isReservedCatalogPluginPrefix(issue.id)) {
      preExistingUserIds.add(issue.id);
    }
  }
  if (spaceDir) {
    const customDir = resolveSafeChild(spaceDir, 'custom-packs');
    const legacyNames = (await pathExists(customDir)) ? await fs.readdir(customDir) : [];
    for (const id of [...Object.keys(registry.registered), ...legacyNames.filter(n => n.endsWith('.json')).map(n => n.slice(0, -5))]) {
      if (safeIdSchema.safeParse(id).success && !isReservedCatalogPluginPrefix(id)) preExistingUserIds.add(id);
    }
  }

  // 1. Official built-in plugins (`plugins/<id>/plugin.json`)
  const officialResult = await scanPluginDirectories(path.join(repoRoot, 'plugins'), {
    skipNames: new Set(['installed']),
    issues,
    source: 'official',
    states,
    layoutEnabledSet
  });
  for (const item of officialResult.plugins) {
    if (preExistingUserIds.has(item.manifest.id)) {
      issues.push({ id: item.manifest.id, source: item.source, code: 'ID_CONFLICT' });
      warnings.push(
        `Preserved user plugin "my-space/plugins/${item.manifest.id}" over non-prefixed official plugin "${item.manifest.id}" to protect user data.`
      );
      continue;
    }
    pluginsById.set(item.manifest.id, item);
  }
  warnings.push(...officialResult.warnings);

  // 1b. Legacy `packs/<id>/manifest.json` fallback (for isolated fixtures / unmigrated forks)
  const legacyOfficialPacks = await scanLegacyPackDirectoriesAsPlugins(
    path.join(repoRoot, 'packs'),
    {
      skipNames: new Set(['installed']),
      source: 'official',
      states,
      layoutEnabledSet,
      existingIds: new Set([...pluginsById.keys(), ...preExistingUserIds])
    }
  );
  for (const item of legacyOfficialPacks.plugins) {
    pluginsById.set(item.manifest.id, item);
  }
  warnings.push(...legacyOfficialPacks.warnings);

  const officialIds = new Set(pluginsById.keys());

  // 2. Installed directory plugins (`plugins/installed/<id>/plugin.json` or shared `CZERO_INSTALLED_ROOT/plugins`)
  const installedResult = await scanPluginDirectories(
    resolveInstalledAssetsDir(repoRoot, 'plugins'),
    {
      source: 'installed',
      issues,
      states,
      layoutEnabledSet
    }
  );
  for (const item of installedResult.plugins) {
    if (pluginsById.has(item.manifest.id)) {
      issues.push({ id: item.manifest.id, source: item.source, code: 'ID_CONFLICT' });
      warnings.push(
        `Installed plugin "${item.manifest.id}" collides with an official plugin ID and was skipped.`
      );
      continue;
    }
    if (preExistingUserIds.has(item.manifest.id)) {
      issues.push({ id: item.manifest.id, source: item.source, code: 'ID_CONFLICT' });
      warnings.push(
        `Preserved user plugin "my-space/plugins/${item.manifest.id}" over non-prefixed installed plugin "${item.manifest.id}" to protect user data.`
      );
      continue;
    }
    pluginsById.set(item.manifest.id, item);
  }
  warnings.push(...installedResult.warnings);

  // 2a. Optional local maintainer dev mode for closed-source `member-plugins/`
  // Only loads when explicitly enabled via CZERO_LOAD_DEV_MEMBER_PLUGINS=1;
  // installed obfuscated bundles under `plugins/installed/` take precedence if present.
  if (process.env.CZERO_LOAD_DEV_MEMBER_PLUGINS === '1') {
    const devMemberDir = path.join(repoRoot, 'member-plugins');
    if (await pathExists(devMemberDir)) {
      const devMemberResult = await scanPluginDirectories(devMemberDir, {
        source: 'installed',
        issues,
        states,
        layoutEnabledSet
      });
      for (const item of devMemberResult.plugins) {
        if (!pluginsById.has(item.manifest.id)) {
          pluginsById.set(item.manifest.id, item);
        }
      }
      warnings.push(...devMemberResult.warnings);
    }
  }

  // 2b. Legacy `packs/installed/<id>/manifest.json` fallback
  const legacyInstalledPacks = await scanLegacyPackDirectoriesAsPlugins(
    path.join(repoRoot, 'packs', 'installed'),
    {
      source: 'installed',
      states,
      layoutEnabledSet,
      existingIds: new Set([...pluginsById.keys(), ...preExistingUserIds])
    }
  );
  for (const item of legacyInstalledPacks.plugins) {
    pluginsById.set(item.manifest.id, item);
  }
  warnings.push(...legacyInstalledPacks.warnings);

  // 3. User / Agent created space plugins (`my-space/plugins/<id>/plugin.json`)
  if (spaceDir) {
    const spacePluginsDir = path.join(spaceDir, 'plugins');
    const userDirPlugins = await scanPluginDirectories(spacePluginsDir, {
      source: 'registered',
      states,
      layoutEnabledSet,
      issues,
      reservedConflictIds: officialIds
    });
    for (const item of userDirPlugins.plugins) {
      if (pluginsById.has(item.manifest.id)) {
        issues.push({ id: item.manifest.id, source: 'registered', code: 'ID_CONFLICT' });
        warnings.push(
          `User plugin "${item.manifest.id}" collides with an installed/official plugin ID and was skipped.`
        );
        continue;
      }
      pluginsById.set(item.manifest.id, item);
    }
    warnings.push(...userDirPlugins.warnings);

    // 3b. Legacy `my-space/plugins/registry.json` fallback (auto-upgraded on write/migrate)
    const registryPath = resolveSafeChild(spaceDir, 'plugins', 'registry.json');
    for (const [keyId, manifest] of Object.entries(registry.registered)) {
      if (manifest.slots.workspace?.kind === 'builtin') {
        issues.push({ id: keyId, source: 'registered', code: 'BUILTIN_RESTRICTED' });
        warnings.push(`Skipped registered plugin "${keyId}": builtin requires an official source`);
        continue;
      }
      if (keyId !== manifest.id) {
        issues.push({ id: keyId, source: 'registered', code: 'ID_MISMATCH' });
        warnings.push(
          `Registered plugin entry "${keyId}" mismatches manifest.id "${manifest.id}" and was skipped.`
        );
        continue;
      }
      if (RESERVED_PLUGIN_IDS.has(manifest.id)) {
        issues.push({ id: manifest.id, source: 'registered', code: 'ID_CONFLICT' });
        warnings.push(
          `Registered plugin "${manifest.id}" collides with a reserved workbench ID and was skipped.`
        );
        continue;
      }
      if (pluginsById.has(manifest.id)) {
        continue;
      }
      const rawState = states[manifest.id];
      const enabled = computePluginEnabled(manifest, 'registered', rawState, layoutEnabledSet);
      pluginsById.set(manifest.id, {
        manifest,
        source: 'registered',
        pluginDir: null,
        manifestPath: registryPath,
        state: { ...(rawState ?? {}), enabled },
        enabled
      });
    }

    // 3c. Legacy `my-space/custom-packs/<id>.json` fallback (auto-upgraded on write/migrate)
    const customDir = path.join(spaceDir, 'custom-packs');
    if (await pathExists(customDir)) {
      const entries = await fs.readdir(customDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.startsWith('.')) {
          continue;
        }
        const manifestPath = resolveSafeChild(customDir, entry.name);
        const legacyId = safeIdSchema.safeParse(entry.name.slice(0, -5));
        const issue: PluginLoadIssue = {
          id: legacyId.success ? legacyId.data : undefined, source: 'registered', code: 'INVALID_LEGACY_PACK'
        };
        try {
          const raw = await fs.readFile(manifestPath, 'utf-8');
          const parsed = PackManifestSchema.safeParse(JSON.parse(raw));
          if (!parsed.success) {
            issues.push(issue);
            warnings.push(
              `Invalid custom pack ${manifestPath}: ${parsed.error.issues
                .map((i) => `${i.path.join('.')}: ${i.message}`)
                .join('; ')}`
            );
            continue;
          }
          if (pluginsById.has(parsed.data.id) || RESERVED_PLUGIN_IDS.has(parsed.data.id)) {
            continue;
          }
          const pluginManifest = packManifestToPluginManifest(parsed.data);
          const rawState = states[pluginManifest.id];
          const enabled = computePluginEnabled(
            pluginManifest,
            'registered',
            rawState,
            layoutEnabledSet
          );
          pluginsById.set(pluginManifest.id, {
            manifest: pluginManifest,
            source: 'registered',
            pluginDir: null,
            manifestPath,
            state: { ...(rawState ?? {}), enabled },
            enabled,
            isLegacyPack: true
          });
        } catch (err) {
          issues.push(issue);
          warnings.push(
            `Failed to load custom pack ${manifestPath}: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
    }
  }

  const sorted = Array.from(pluginsById.values()).sort((a, b) => {
    const orderDiff = (a.manifest.slots.navOrder ?? 100) - (b.manifest.slots.navOrder ?? 100);
    if (orderDiff !== 0) return orderDiff;
    const aCore = resolvePluginCategory(a.manifest, a.source) === 'core' ? 0 : 1;
    const bCore = resolvePluginCategory(b.manifest, b.source) === 'core' ? 0 : 1;
    if (aCore !== bCore) return aCore - bCore;
    return a.manifest.id.localeCompare(b.manifest.id);
  });

  return {
    plugins: sorted,
    issues,
    warnings
  };
}

export async function resolvePluginLookup(
  repoRoot: string,
  spaceDir: string | undefined,
  pluginId: string
): Promise<PluginLookupResult | null> {
  if (!safeIdSchema.safeParse(pluginId).success) {
    return null;
  }
  const { plugins } = await listAvailablePluginsWithWarnings(repoRoot, spaceDir);
  return plugins.find((p) => p.manifest.id === pluginId) ?? null;
}

function hasLocalRestartScriptFile(pluginDir: string, restartScript: string): boolean {
  const cleaned = restartScript.trim();
  if (!isSafeRestartScriptRelativePath(cleaned)) {
    return false;
  }
  try {
    const candidate = resolveSafeChild(pluginDir, ...cleaned.split('/'));
    const realPluginDir = fsSync.realpathSync(pluginDir);
    const realScriptPath = fsSync.realpathSync(candidate);
    const basePrefix = realPluginDir.endsWith(path.sep)
      ? realPluginDir
      : realPluginDir + path.sep;
    if (!realScriptPath.startsWith(basePrefix)) {
      return false;
    }
    return fsSync.statSync(realScriptPath).isFile();
  } catch {
    return false;
  }
}

export function buildResolvedPlugin(
  lookup: PluginLookupResult,
  tokenMeta?: { hasToken: boolean; preview?: string }
): ResolvedPlugin {
  const { manifest, source, state, enabled } = lookup;
  const category = resolvePluginCategory(manifest, source);
  const effectiveNav: PluginNavSlot = state.navOverride ?? manifest.slots.nav;
  const effectiveNavLabel =
    state.navLabelOverride?.trim() || manifest.slots.navLabel?.trim() || manifest.name;

  const effectiveWorkspace: PluginWorkspaceConfig | null = manifest.slots.workspace
    ? { ...manifest.slots.workspace }
    : {
        kind: 'molds',
        useProxy: false,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      };

  if (effectiveWorkspace && effectiveWorkspace.kind === 'remote-url') {
    if (state.urlOverride) {
      effectiveWorkspace.url = state.urlOverride;
    }
    if (state.healthUrlOverride !== undefined) {
      effectiveWorkspace.healthUrl = state.healthUrlOverride;
    }
    if (state.useProxyOverride !== undefined) {
      effectiveWorkspace.useProxy = state.useProxyOverride;
    }
    if (state.autoStartOverride !== undefined) {
      effectiveWorkspace.autoStart = state.autoStartOverride;
    }
  }

  const workspaceSrc = resolvePluginWorkspaceSrc(manifest.id, effectiveWorkspace);
  const externalUrl =
    effectiveWorkspace?.kind === 'remote-url' && effectiveWorkspace.url
      ? effectiveWorkspace.url
      : null;
  const canRestartService = Boolean(
    lookup.pluginDir &&
      (source === 'installed' || source === 'official' || source === 'registered') &&
      effectiveWorkspace?.kind === 'remote-url' &&
      effectiveWorkspace.restartScript &&
      isSafeRestartScriptRelativePath(effectiveWorkspace.restartScript) &&
      isLoopbackWorkspaceUrl(effectiveWorkspace.url) &&
      hasLocalRestartScriptFile(lookup.pluginDir, effectiveWorkspace.restartScript)
  );
  const canAutoStartService = Boolean(
    canRestartService && effectiveWorkspace?.autoStart !== false
  );

  return {
    id: manifest.id,
    source,
    category,
    enabled,
    manifest,
    effectiveNav,
    effectiveNavLabel,
    effectiveWorkspace,
    workspaceSrc,
    externalUrl,
    ...(canRestartService ? { canRestartService: true } : {}),
    ...(canAutoStartService ? { canAutoStartService: true } : {}),
    ingestEndpoint: `/api/plugins/${encodeURIComponent(manifest.id)}/ingest`,
    healthEndpoint: `/api/plugins/${encodeURIComponent(manifest.id)}/health`,
    hasIngestToken: Boolean(tokenMeta?.hasToken),
    ...(tokenMeta?.preview ? { ingestTokenPreview: tokenMeta.preview } : {}),
    ...(state.lastIngestAt ? { lastIngestAt: state.lastIngestAt } : {}),
    ...(state.lastIngestStats ? { lastIngestStats: state.lastIngestStats } : {}),
    ...(state.settings ? { settings: state.settings } : {}),
    cardCount: manifest.slots.bentoCards.length,
    editable: source === 'registered'
  };
}
