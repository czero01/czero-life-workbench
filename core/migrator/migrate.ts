import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  CURRENT_SCHEMA_VERSION,
  CrossPackConstraintsSchema,
  LayoutSchema,
  type PackManifest,
  PackManifestSchema,
  type PluginManifest,
  PluginManifestSchema,
  PluginRegistryFileSchema,
  type PluginStateOverride,
  ProfilePreferencesSchema,
  ProfileSchema,
  SchemaVersionSchema,
  atomicWriteJson,
  compareSemver,
  packManifestToPluginManifest,
  readPluginStatesFile,
  resolvePreservedSchemaVersion,
  resolveSafeChild,
  safeIdSchema,
  writePluginStatesFile,
  writeUserPluginManifest
} from '../schema/index.js';
import { snapshotSpace } from './snapshot.js';

export interface MigrateOptions {
  dryRun?: boolean;
  skipBackup?: boolean;
}

export interface MigrateResult {
  status: 'up-to-date' | 'migrated' | 'would-migrate';
  spaceDir: string;
  toVersion: typeof CURRENT_SCHEMA_VERSION;
  backupDir: string | null;
  backupFileCount: number;
  customPacksValidated: number;
  pluginsMigrated?: number;
  changes: string[];
}

const LegacyProfileMigrateSchema = z
  .object({
    schemaVersion: SchemaVersionSchema.default('1.0.0'),
    nickname: z.string().min(1).max(40).optional(),
    greeting: z.string().min(1).max(120).optional(),
    todayInsight: z.string().max(200).optional(),
    bio: z.string().max(300).optional(),
    lifeTags: z.array(z.string().min(1).max(24)).max(12).optional(),
    preferences: ProfilePreferencesSchema.partial().optional(),
    crossPackConstraints: CrossPackConstraintsSchema.partial().optional(),
    updatedAt: z.string().optional()
  })
  .passthrough();

const LegacyLayoutMigrateSchema = LayoutSchema.extend({
  schemaVersion: SchemaVersionSchema.default('1.0.0')
}).passthrough();

const V2_REQUIRED_DIRS = [
  'plugins',
  path.join('kb', 'sources'),
  'connectors',
  '.secrets'
] as const;

async function exists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function ensureV2SpaceDirectories(
  spaceDir: string,
  dryRun: boolean
): Promise<string[]> {
  const missingDirs: string[] = [];

  for (const relDir of V2_REQUIRED_DIRS) {
    const absDir = path.join(spaceDir, relDir);
    const dirExists = await exists(absDir);
    if (!dirExists) {
      missingDirs.push(relDir.split(path.sep).join('/'));
      if (!dryRun) {
        if (relDir === '.secrets') {
          await fs.mkdir(absDir, { recursive: true, mode: 0o700 });
        } else {
          await fs.mkdir(absDir, { recursive: true });
        }
      }
    }
    if (!dryRun && relDir === '.secrets') {
      try {
        await fs.chmod(absDir, 0o700);
      } catch {
        // Windows filesystems may ignore POSIX chmod bits
      }
    }
  }

  return missingDirs;
}

async function readJsonFile(filePath: string): Promise<unknown> {
  const raw = await fs.readFile(filePath, 'utf-8');
  return JSON.parse(raw);
}

interface LegacyPluginMigrationPlan {
  customPacksValidated: number;
  legacyCustomPacks: Array<{ filePath: string; pack: PackManifest; plugin: PluginManifest }>;
  legacyRegistryPath: string | null;
  legacyRegistryPlugins: PluginManifest[];
  legacyRegistryStates: Record<string, PluginStateOverride>;
  existingUserPluginsValidated: number;
}

async function inspectAndValidateSpacePlugins(
  spaceDir: string
): Promise<LegacyPluginMigrationPlan> {
  const legacyCustomPacks: Array<{
    filePath: string;
    pack: PackManifest;
    plugin: PluginManifest;
  }> = [];

  const customPacksDir = path.join(spaceDir, 'custom-packs');
  if (await exists(customPacksDir)) {
    const entries = await fs.readdir(customPacksDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.startsWith('.')) {
        continue;
      }
      const filePath = path.join(customPacksDir, entry.name);
      const raw = await readJsonFile(filePath);
      const parsed = PackManifestSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(
          `Invalid custom pack manifest ${entry.name}: ${parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`
        );
      }
      legacyCustomPacks.push({
        filePath,
        pack: parsed.data,
        plugin: packManifestToPluginManifest(parsed.data)
      });
    }
  }

  let legacyRegistryPath: string | null = null;
  const legacyRegistryPlugins: PluginManifest[] = [];
  let legacyRegistryStates: Record<string, PluginStateOverride> = {};

  const candidateRegistryPath = path.join(spaceDir, 'plugins', 'registry.json');
  if (await exists(candidateRegistryPath)) {
    const rawReg = await readJsonFile(candidateRegistryPath);
    const parsedReg = PluginRegistryFileSchema.safeParse(rawReg);
    if (!parsedReg.success) {
      throw new Error(
        `Invalid legacy plugin registry plugins/registry.json: ${parsedReg.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`
      );
    }
    legacyRegistryPath = candidateRegistryPath;
    for (const [key, manifest] of Object.entries(parsedReg.data.registered)) {
      if (key !== manifest.id || manifest.slots.workspace?.kind === 'builtin') {
        throw new Error(`旧版注册表插件 ${key} 的 ID 或工作区无效，已保留原文件。`);
      }
      legacyRegistryPlugins.push(manifest);
    }
    legacyRegistryStates = parsedReg.data.states;
  }

  const planned = new Map<string, PluginManifest>();
  for (const manifest of [...legacyCustomPacks.map(p => p.plugin), ...legacyRegistryPlugins]) {
    const previous = planned.get(manifest.id);
    if (previous && !isDeepStrictEqual(previous, manifest)) {
      throw new Error(`旧版插件 ${manifest.id} 有多个不同定义，请先处理同名冲突。`);
    }
    planned.set(manifest.id, manifest);
  }

  let existingUserPluginsValidated = 0;
  const spacePluginsDir = path.join(spaceDir, 'plugins');
  if (await exists(spacePluginsDir)) {
    const entries = await fs.readdir(spacePluginsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (!safeIdSchema.safeParse(entry.name).success) continue;
      const manifestPath = resolveSafeChild(spacePluginsDir, entry.name, 'plugin.json');
      if (!(await exists(manifestPath))) continue;
      const raw = await readJsonFile(manifestPath);
      const parsed = PluginManifestSchema.safeParse(raw);
      if (!parsed.success) {
        throw new Error(
          `Invalid user plugin manifest plugins/${entry.name}/plugin.json: ${parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`
        );
      }
      const legacy = planned.get(entry.name);
      if (legacy && !isDeepStrictEqual(
        { ...legacy, schemaVersion: resolvePreservedSchemaVersion(legacy.schemaVersion) }, parsed.data
      )) {
        throw new Error(`旧版插件 ${entry.name} 与现有清单冲突，已保留两个版本。`);
      }
      existingUserPluginsValidated += 1;
    }
  }

  return {
    customPacksValidated: legacyCustomPacks.length + existingUserPluginsValidated,
    legacyCustomPacks,
    legacyRegistryPath,
    legacyRegistryPlugins,
    legacyRegistryStates,
    existingUserPluginsValidated
  };
}

export async function migrateSpace(
  spaceDir: string,
  options: MigrateOptions = {}
): Promise<MigrateResult> {
  const resolvedSpaceDir = path.resolve(spaceDir);
  if (!(await exists(resolvedSpaceDir))) {
    throw new Error(
      `Space directory does not exist: ${resolvedSpaceDir}. Run "npm run init:space" first.`
    );
  }

  const profilePath = path.join(resolvedSpaceDir, 'profile.json');
  const layoutPath = path.join(resolvedSpaceDir, 'layout.json');

  if (!(await exists(profilePath)) || !(await exists(layoutPath))) {
    throw new Error(
      `Space directory ${resolvedSpaceDir} is missing profile.json or layout.json. Run "npm run init:space" first.`
    );
  }

  const rawProfile = await readJsonFile(profilePath);
  const rawLayout = await readJsonFile(layoutPath);

  const legacyProfileCheck = LegacyProfileMigrateSchema.safeParse(rawProfile);
  if (!legacyProfileCheck.success) {
    throw new Error(
      `Invalid profile.json: ${legacyProfileCheck.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`
    );
  }

  const legacyLayoutCheck = LegacyLayoutMigrateSchema.safeParse(rawLayout);
  if (!legacyLayoutCheck.success) {
    throw new Error(
      `Invalid layout.json: ${legacyLayoutCheck.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`
    );
  }

  const pluginPlan = await inspectAndValidateSpacePlugins(resolvedSpaceDir);
  const { statesFile, issues } = await readPluginStatesFile(resolvedSpaceDir);
  if (issues.some(issue => issue.code === 'INVALID_STATE' && !issue.id)) {
    throw new Error('插件状态文件无法读取，请先修复 plugins/state.json。');
  }
  const hasPendingPluginMigration =
    pluginPlan.legacyCustomPacks.length > 0 || pluginPlan.legacyRegistryPath !== null;

  const strictProfileCheck = ProfileSchema.safeParse(rawProfile);
  const strictLayoutCheck = LayoutSchema.safeParse(rawLayout);

  const isAlreadyUpToDate =
    !hasPendingPluginMigration &&
    strictProfileCheck.success &&
    strictLayoutCheck.success &&
    compareSemver(strictProfileCheck.data.schemaVersion, CURRENT_SCHEMA_VERSION) >= 0 &&
    compareSemver(strictLayoutCheck.data.schemaVersion, CURRENT_SCHEMA_VERSION) >= 0;

  if (isAlreadyUpToDate) {
    let backupDir: string | null = null;
    let backupFileCount = 0;
    if (!options.dryRun && !options.skipBackup) {
      const snap = await snapshotSpace(resolvedSpaceDir, {
        skipUnreadableNonCritical: true
      });
      backupDir = snap.backupDir;
      backupFileCount = snap.fileCount;
    }
    if (!options.dryRun) {
      await ensureV2SpaceDirectories(resolvedSpaceDir, false);
    }

    return {
      status: 'up-to-date',
      spaceDir: resolvedSpaceDir,
      toVersion: CURRENT_SCHEMA_VERSION,
      backupDir,
      backupFileCount,
      customPacksValidated: pluginPlan.customPacksValidated,
      pluginsMigrated: 0,
      changes: []
    };
  }

  const changes: string[] = [];
  const rawProfileObj = legacyProfileCheck.data;
  const rawLayoutObj = legacyLayoutCheck.data;

  const nickname = rawProfileObj.nickname?.trim() || '工作台主人';
  const backfilledGreeting =
    rawProfileObj.greeting && rawProfileObj.greeting.trim().length > 0
      ? rawProfileObj.greeting
      : rawProfileObj.nickname
        ? `你好，${nickname}`
        : '你好，欢迎回到生活工作台';

  if (!rawProfileObj.greeting) {
    changes.push(`profile.json: backfilled greeting="${backfilledGreeting}"`);
  }
  const targetProfileVersion = resolvePreservedSchemaVersion(rawProfileObj.schemaVersion);
  if (rawProfileObj.schemaVersion !== targetProfileVersion) {
    changes.push(
      `profile.json: schemaVersion ${rawProfileObj.schemaVersion} -> ${targetProfileVersion}`
    );
  }

  const preferences = ProfilePreferencesSchema.parse(rawProfileObj.preferences ?? {});
  const crossPackConstraints = CrossPackConstraintsSchema.parse(
    rawProfileObj.crossPackConstraints ?? {}
  );

  const migratedProfile = {
    ...rawProfileObj,
    schemaVersion: targetProfileVersion,
    nickname,
    greeting: backfilledGreeting,
    todayInsight: rawProfileObj.todayInsight ?? '',
    bio: rawProfileObj.bio ?? '',
    lifeTags: rawProfileObj.lifeTags ?? [],
    preferences,
    crossPackConstraints,
    updatedAt: new Date().toISOString()
  };

  const validatedProfileStrict = ProfileSchema.safeParse(migratedProfile);
  if (!validatedProfileStrict.success) {
    throw new Error(
      `Migrated profile validation failed: ${validatedProfileStrict.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`
    );
  }

  const targetLayoutVersion = resolvePreservedSchemaVersion(rawLayoutObj.schemaVersion);
  if (rawLayoutObj.schemaVersion !== targetLayoutVersion) {
    changes.push(
      `layout.json: schemaVersion ${rawLayoutObj.schemaVersion} -> ${targetLayoutVersion}`
    );
  }

  const migratedLayout = {
    ...rawLayoutObj,
    schemaVersion: targetLayoutVersion,
    activeTheme: rawLayoutObj.activeTheme ?? 'czero-editorial',
    colorMode: rawLayoutObj.colorMode ?? 'light',
    enabledPacks: rawLayoutObj.enabledPacks,
    bentoCards: rawLayoutObj.bentoCards ?? [],
    packOverrides: rawLayoutObj.packOverrides ?? {},
    updatedAt: new Date().toISOString()
  };

  const validatedLayoutStrict = LayoutSchema.safeParse(migratedLayout);
  if (!validatedLayoutStrict.success) {
    throw new Error(
      `Migrated layout validation failed: ${validatedLayoutStrict.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`
    );
  }

  for (const item of pluginPlan.legacyCustomPacks) {
    changes.push(
      `custom-packs/${item.pack.id}.json -> plugins/${item.plugin.id}/plugin.json (Plugin v2.0.0)`
    );
  }
  for (const manifest of pluginPlan.legacyRegistryPlugins) {
    changes.push(
      `plugins/registry.json[${manifest.id}] -> plugins/${manifest.id}/plugin.json (Plugin v2.0.0)`
    );
  }
  if (pluginPlan.legacyRegistryPath) {
    changes.push('plugins/registry.json -> plugins/state.json');
  }

  const missingV2Dirs = await ensureV2SpaceDirectories(resolvedSpaceDir, true);
  for (const relDir of missingV2Dirs) {
    changes.push(`v2 directory: ensure ${relDir}${relDir === '.secrets' ? ' (0700)' : ''}`);
  }

  const pluginsMigratedCount =
    pluginPlan.legacyCustomPacks.length + pluginPlan.legacyRegistryPlugins.length;

  if (options.dryRun) {
    return {
      status: 'would-migrate',
      spaceDir: resolvedSpaceDir,
      toVersion: CURRENT_SCHEMA_VERSION,
      backupDir: null,
      backupFileCount: 0,
      customPacksValidated: pluginPlan.customPacksValidated,
      pluginsMigrated: pluginsMigratedCount,
      changes
    };
  }

  let backupDir: string | null = null;
  let backupFileCount = 0;
  if (!options.skipBackup) {
    const snap = await snapshotSpace(resolvedSpaceDir, {
      skipUnreadableNonCritical: true
    });
    backupDir = snap.backupDir;
    backupFileCount = snap.fileCount;
  }

  await atomicWriteJson(profilePath, migratedProfile);
  await atomicWriteJson(layoutPath, migratedLayout);
  await ensureV2SpaceDirectories(resolvedSpaceDir, false);

  const mergedStates: Record<string, PluginStateOverride> = {
    ...pluginPlan.legacyRegistryStates,
    ...statesFile.states
  };
  const enabledPacksSet = new Set(migratedLayout.enabledPacks);

  for (const item of pluginPlan.legacyCustomPacks) {
    const targetManifestPath = resolveSafeChild(
      resolvedSpaceDir,
      'plugins',
      item.plugin.id,
      'plugin.json'
    );
    if (!(await exists(targetManifestPath))) {
      await writeUserPluginManifest(resolvedSpaceDir, item.plugin);
    }
    if (!mergedStates[item.plugin.id]) {
      mergedStates[item.plugin.id] = {
        enabled: enabledPacksSet.has(item.plugin.id),
        updatedAt: new Date().toISOString()
      };
    }
    await fs.rm(item.filePath, { force: true });
  }

  for (const manifest of pluginPlan.legacyRegistryPlugins) {
    const targetManifestPath = resolveSafeChild(
      resolvedSpaceDir,
      'plugins',
      manifest.id,
      'plugin.json'
    );
    if (!(await exists(targetManifestPath))) {
      await writeUserPluginManifest(resolvedSpaceDir, manifest);
    }
  }

  if (
    pluginPlan.legacyCustomPacks.length > 0 ||
    pluginPlan.legacyRegistryPath !== null ||
    Object.keys(mergedStates).length > 0
  ) {
    await writePluginStatesFile(resolvedSpaceDir, mergedStates);
  }

  if (pluginPlan.legacyRegistryPath) {
    await fs.rm(pluginPlan.legacyRegistryPath, { force: true });
  }

  return {
    status: 'migrated',
    spaceDir: resolvedSpaceDir,
    toVersion: CURRENT_SCHEMA_VERSION,
    backupDir,
    backupFileCount,
    customPacksValidated: pluginPlan.customPacksValidated,
    pluginsMigrated: pluginsMigratedCount,
    changes
  };
}
