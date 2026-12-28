import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  CURRENT_SCHEMA_VERSION,
  CrossPackConstraintsSchema,
  LayoutSchema,
  PackManifestSchema,
  ProfilePreferencesSchema,
  ProfileSchema,
  SUPPORTED_SCHEMA_VERSIONS,
  atomicWriteJson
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
  changes: string[];
}

const LegacyProfileMigrateSchema = z
  .object({
    schemaVersion: z.enum(SUPPORTED_SCHEMA_VERSIONS).default('1.0.0'),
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
  schemaVersion: z.enum(SUPPORTED_SCHEMA_VERSIONS).default('1.0.0')
}).passthrough();

const V2_REQUIRED_DIRS = [
  path.join('kb', 'sources'),
  'connectors',
  path.join('inbox', 'chat-stream'),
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

async function validateCustomPacks(spaceDir: string): Promise<number> {
  const customPacksDir = path.join(spaceDir, 'custom-packs');
  if (!(await exists(customPacksDir))) {
    return 0;
  }

  const entries = await fs.readdir(customPacksDir, { withFileTypes: true });
  let count = 0;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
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
    count += 1;
  }
  return count;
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

  const customPacksValidated = await validateCustomPacks(resolvedSpaceDir);

  const strictProfileCheck = ProfileSchema.safeParse(rawProfile);
  const strictLayoutCheck = LayoutSchema.safeParse(rawLayout);

  const isAlreadyUpToDate =
    strictProfileCheck.success &&
    strictLayoutCheck.success &&
    strictProfileCheck.data.schemaVersion === CURRENT_SCHEMA_VERSION &&
    strictLayoutCheck.data.schemaVersion === CURRENT_SCHEMA_VERSION;

  if (isAlreadyUpToDate) {
    let backupDir: string | null = null;
    let backupFileCount = 0;
    if (!options.dryRun && !options.skipBackup) {
      const snap = await snapshotSpace(resolvedSpaceDir);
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
      customPacksValidated,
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
  if (rawProfileObj.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    changes.push(
      `profile.json: schemaVersion ${rawProfileObj.schemaVersion} -> ${CURRENT_SCHEMA_VERSION}`
    );
  }

  const preferences = ProfilePreferencesSchema.parse(rawProfileObj.preferences ?? {});
  const crossPackConstraints = CrossPackConstraintsSchema.parse(
    rawProfileObj.crossPackConstraints ?? {}
  );

  // Validate core profile shape while keeping unknown passthrough properties intact
  const migratedProfile = {
    ...rawProfileObj,
    schemaVersion: CURRENT_SCHEMA_VERSION,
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

  if (rawLayoutObj.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    changes.push(
      `layout.json: schemaVersion ${rawLayoutObj.schemaVersion} -> ${CURRENT_SCHEMA_VERSION}`
    );
  }

  const migratedLayout = {
    ...rawLayoutObj,
    schemaVersion: CURRENT_SCHEMA_VERSION,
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

  const missingV2Dirs = await ensureV2SpaceDirectories(resolvedSpaceDir, true);
  for (const relDir of missingV2Dirs) {
    changes.push(`v2 directory: ensure ${relDir}${relDir === '.secrets' ? ' (0700)' : ''}`);
  }

  if (options.dryRun) {
    return {
      status: 'would-migrate',
      spaceDir: resolvedSpaceDir,
      toVersion: CURRENT_SCHEMA_VERSION,
      backupDir: null,
      backupFileCount: 0,
      customPacksValidated,
      changes
    };
  }

  let backupDir: string | null = null;
  let backupFileCount = 0;
  if (!options.skipBackup) {
    const snap = await snapshotSpace(resolvedSpaceDir);
    backupDir = snap.backupDir;
    backupFileCount = snap.fileCount;
  }

  await atomicWriteJson(profilePath, migratedProfile);
  await atomicWriteJson(layoutPath, migratedLayout);
  await ensureV2SpaceDirectories(resolvedSpaceDir, false);

  return {
    status: 'migrated',
    spaceDir: resolvedSpaceDir,
    toVersion: CURRENT_SCHEMA_VERSION,
    backupDir,
    backupFileCount,
    customPacksValidated,
    changes
  };
}
