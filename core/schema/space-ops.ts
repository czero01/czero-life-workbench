import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { AccentTokenSchema, safeFileNameSchema, safeIdSchema } from './ids.js';
import {
  type BentoCardPlacement,
  type CardSize,
  type ColorMode,
  ColorModeSchema,
  CardSizeSchema,
  type Layout,
  LayoutSchema,
  type PackOverride,
  PackOverrideSchema
} from './layout.js';
import { parseMarkdownNoteFile, serializeMarkdownNoteFile } from './markdown.js';
import {
  type AnyMoldPayload,
  MOLD_CATALOG,
  MarkdownNotePayloadSchema,
  type MoldCatalogEntry,
  MoldIdSchema,
  validateMoldPayload
} from './molds.js';
import {
  type CardTone,
  CardToneSchema,
  CrossPackLinkSchema,
  type PackAesthetic,
  PackAestheticSchema,
  type PackCardDef,
  type PackManifest,
  PackManifestSchema,
  inferCustomPackAccent,
  normalizeCustomPackManifest
} from './pack.js';
import {
  PACK_ICON_MAX_BYTES,
  resolvePackIconId,
  safePackIconAssetSchema,
  validatePackIconAssetBytes
} from './pack-icons.js';
import {
  PLUGIN_SCHEMA_VERSION,
  PluginAiWritePromptSchema,
  type PluginCategory,
  type PluginDataBusSlot,
  PluginDataBusSlotSchema,
  PluginKbSlotConfigSchema,
  type PluginManifest,
  PluginManifestSchema,
  PluginNavSlotSchema,
  PluginPermissionSchema,
  PluginQuickPromptSchema,
  type PluginSettingField,
  PluginSettingFieldSchema,
  type PluginSource,
  type PluginWorkspaceConfig,
  PluginWorkspaceConfigSchema,
  RESERVED_PLUGIN_IDS,
  isReservedCatalogPluginPrefix,
  isReservedOfficialPluginPrefix,
  packManifestToPluginManifest,
  pluginToPackManifest,
  pluginToPackSource,
  resolvePluginCategory
} from './plugin.js';
import {
  listAvailablePluginsWithWarnings,
  readPluginStatesFile,
  resolvePluginLookup,
  syncPluginEnabledStatesWithLayout,
  writePluginStatesFile,
  writeUserPluginManifest
} from './plugin-ops.js';
import {
  SecurityError,
  atomicWriteFile,
  atomicWriteJson,
  resolveInstalledAssetsDir,
  resolveSafeChild,
  withSpaceLock
} from './paths.js';
import {
  type Profile,
  ProfileSchema,
  type ThinkingDepth,
  ThinkingDepthSchema
} from './profile.js';
import { type ThemeManifest, ThemeManifestSchema } from './theme.js';
import {
  CURRENT_SCHEMA_VERSION,
  SUPPORTED_MOLD_SCHEMA,
  resolvePreservedSchemaVersion
} from './version.js';
import type { PackSource, ThemeSource } from './workbench.js';

export class SpaceOperationError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly issues?: unknown;
  readonly correctionHint?: string;

  constructor(
    code: string,
    message: string,
    options?: {
      statusCode?: number;
      issues?: unknown;
      correctionHint?: string;
    }
  ) {
    super(message);
    this.name = 'SpaceOperationError';
    this.code = code;
    this.statusCode = options?.statusCode ?? 400;
    this.issues = options?.issues;
    this.correctionHint = options?.correctionHint;
  }
}

export interface PackLookupResult {
  manifest: PackManifest;
  source: PackSource;
  packDir: string | null;
  manifestPath: string;
}

export interface ThemeLookupResult {
  manifest: ThemeManifest;
  source: ThemeSource;
  themeDir: string;
  manifestPath: string;
  stylesheetPath: string;
  stylesheetUrl: string;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function listAvailablePacksWithWarnings(
  repoRoot: string,
  spaceDir?: string
): Promise<{ packs: PackLookupResult[]; warnings: string[] }> {
  const packsById = new Map<string, PackLookupResult>();
  const pluginScan = await listAvailablePluginsWithWarnings(repoRoot, spaceDir);
  const warnings: string[] = [...pluginScan.warnings];

  for (const pluginLookup of pluginScan.plugins) {
    const projected = pluginToPackManifest(pluginLookup.manifest, pluginLookup.source);
    if (!projected) continue;
    if (packsById.has(projected.id)) {
      warnings.push(
        `Plugin "${projected.id}" collides with an existing pack ID and its Bento cards were skipped.`
      );
      continue;
    }
    packsById.set(projected.id, {
      manifest: projected,
      source: pluginToPackSource(pluginLookup.manifest, pluginLookup.source),
      packDir: pluginLookup.pluginDir,
      manifestPath: pluginLookup.manifestPath
    });
  }

  return {
    packs: Array.from(packsById.values()),
    warnings
  };
}

export async function listAvailablePacks(
  repoRoot: string,
  spaceDir?: string
): Promise<PackLookupResult[]> {
  const { packs } = await listAvailablePacksWithWarnings(repoRoot, spaceDir);
  return packs;
}

export async function resolvePackManifest(
  repoRoot: string,
  spaceDir: string | undefined,
  packId: string
): Promise<PackLookupResult | null> {
  const idCheck = safeIdSchema.safeParse(packId);
  if (!idCheck.success) {
    return null;
  }

  const pluginLookup = await resolvePluginLookup(repoRoot, spaceDir, packId);
  if (pluginLookup) {
    const projected = pluginToPackManifest(pluginLookup.manifest, pluginLookup.source);
    if (projected) {
      return {
        manifest: projected,
        source: pluginToPackSource(pluginLookup.manifest, pluginLookup.source),
        packDir: pluginLookup.pluginDir,
        manifestPath: pluginLookup.manifestPath
      };
    }
  }

  return null;
}

async function scanThemeDirectories(
  baseDir: string,
  options: { skipNames?: Set<string>; source: ThemeSource }
): Promise<{ themes: ThemeLookupResult[]; warnings: string[] }> {
  const themes: ThemeLookupResult[] = [];
  const warnings: string[] = [];

  if (!(await pathExists(baseDir))) {
    return { themes, warnings };
  }

  const entries = await fs.readdir(baseDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (options.skipNames?.has(entry.name)) continue;

    const dirIdCheck = safeIdSchema.safeParse(entry.name);
    if (!dirIdCheck.success) continue;

    const themeDir = resolveSafeChild(baseDir, entry.name);
    const manifestPath = resolveSafeChild(themeDir, 'theme.json');
    if (!(await pathExists(manifestPath))) continue;

    try {
      const raw = await fs.readFile(manifestPath, 'utf-8');
      const parsed = ThemeManifestSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        warnings.push(
          `Invalid theme manifest at ${manifestPath}: ${parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`
        );
        continue;
      }
      const stylesheetPath = resolveSafeChild(themeDir, parsed.data.stylesheet);
      themes.push({
        manifest: parsed.data,
        source: options.source,
        themeDir,
        manifestPath,
        stylesheetPath,
        stylesheetUrl: `/api/themes/${parsed.data.id}/stylesheet`
      });
    } catch (err) {
      warnings.push(
        `Failed to load theme manifest ${manifestPath}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  return { themes, warnings };
}

export async function listAvailableThemesWithWarnings(
  repoRoot: string
): Promise<{ themes: ThemeLookupResult[]; warnings: string[] }> {
  const themesById = new Map<string, ThemeLookupResult>();
  const warnings: string[] = [];

  const officialResult = await scanThemeDirectories(path.join(repoRoot, 'themes'), {
    skipNames: new Set(['installed']),
    source: 'official'
  });
  for (const t of officialResult.themes) {
    themesById.set(t.manifest.id, t);
  }
  warnings.push(...officialResult.warnings);

  const installedResult = await scanThemeDirectories(
    resolveInstalledAssetsDir(repoRoot, 'themes'),
    { source: 'installed' }
  );
  for (const t of installedResult.themes) {
    if (!themesById.has(t.manifest.id)) {
      themesById.set(t.manifest.id, t);
    }
  }
  warnings.push(...installedResult.warnings);

  return {
    themes: Array.from(themesById.values()),
    warnings
  };
}

export async function listAvailableThemes(
  repoRoot: string
): Promise<ThemeLookupResult[]> {
  const { themes } = await listAvailableThemesWithWarnings(repoRoot);
  return themes;
}

export async function resolveThemeManifest(
  repoRoot: string,
  themeId: string
): Promise<ThemeLookupResult | null> {
  const idCheck = safeIdSchema.safeParse(themeId);
  if (!idCheck.success) {
    return null;
  }

  const candidates: Array<{ dir: string; source: ThemeSource }> = [
    { dir: resolveSafeChild(repoRoot, 'themes', themeId), source: 'official' },
    {
      dir: resolveSafeChild(resolveInstalledAssetsDir(repoRoot, 'themes'), themeId),
      source: 'installed'
    }
  ];

  for (const candidate of candidates) {
    const manifestPath = resolveSafeChild(candidate.dir, 'theme.json');
    if (!(await pathExists(manifestPath))) continue;
    try {
      const raw = await fs.readFile(manifestPath, 'utf-8');
      const parsed = ThemeManifestSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) continue;
      const stylesheetPath = resolveSafeChild(
        candidate.dir,
        parsed.data.stylesheet
      );
      return {
        manifest: parsed.data,
        source: candidate.source,
        themeDir: candidate.dir,
        manifestPath,
        stylesheetPath,
        stylesheetUrl: `/api/themes/${parsed.data.id}/stylesheet`
      };
    } catch {
      continue;
    }
  }

  return null;
}

export type PackSeedMode = 'defaults' | 'empty';

export function isCleanStartProfile(profile: Profile | null | undefined): boolean {
  return profile?.onboarding?.cleanStartApplied === true;
}

export function isCleanStartSpace(spaceDir: string): boolean {
  const profilePath = path.join(spaceDir, 'profile.json');
  if (!fsSync.existsSync(profilePath)) {
    return false;
  }
  try {
    const raw = fsSync.readFileSync(profilePath, 'utf-8');
    const parsed = ProfileSchema.safeParse(JSON.parse(raw));
    return parsed.success && isCleanStartProfile(parsed.data);
  } catch {
    return false;
  }
}

export function buildEmptyMoldPayload(
  card: PackCardDef,
  packId?: string
): AnyMoldPayload {
  const matches = (expectedPackId: string, expectedCardId: string): boolean =>
    card.id === expectedCardId && (!packId || packId === expectedPackId);

  switch (card.mold) {
    case 'checklist-card': {
      if (matches('pack-chef', 'grocery-list')) {
        return {
          title: card.title,
          subtitle: card.subtitle,
          showProgress: true,
          groups: [
            { id: 'produce', label: '生鲜蔬菜', items: [] },
            { id: 'protein-pantry', label: '蛋白与调味', items: [] }
          ]
        };
      }
      if (matches('pack-pet', 'pet-care-checklist')) {
        return {
          title: card.title,
          subtitle: card.subtitle,
          showProgress: true,
          groups: [
            { id: 'daily-care', label: '居家护理', items: [] },
            { id: 'restock', label: '用品补货', items: [] }
          ]
        };
      }
      if (matches('pack-travel', 'packing-checklist')) {
        return {
          title: card.title,
          subtitle: card.subtitle,
          showProgress: true,
          groups: [
            { id: 'essentials', label: '证件与随身', items: [] },
            { id: 'gear', label: '出行装备', items: [] }
          ]
        };
      }

      if (matches('core-focus', 'today-top3')) {
        return {
          title: card.title,
          subtitle: card.subtitle,
          showProgress: true,
          groups: [
            { id: 'todo', label: '待处理', items: [] },
            { id: 'doing', label: '进行中', items: [] },
            { id: 'done', label: '已完成', items: [] }
          ]
        };
      }

      const defaultGroupLabel = matches('core-inbox', 'pending-triage')
        ? '待整理'
        : '待办事项';
      return {
        title: card.title,
        subtitle: card.subtitle,
        showProgress: true,
        groups: [
          {
            id: 'default',
            label: defaultGroupLabel,
            items: []
          }
        ]
      };
    }
    case 'heatmap-streak': {
      if (matches('core-review', 'activity-heatmap')) {
        return {
          title: card.title,
          unitLabel: '次联动打卡',
          currentStreak: 0,
          bestStreak: 0,
          targetPerDay: 2,
          entries: []
        };
      }
      if (matches('pack-fitness', 'workout-streak')) {
        return {
          title: card.title,
          unitLabel: '节训练',
          currentStreak: 0,
          bestStreak: 0,
          targetPerDay: 1,
          entries: []
        };
      }
      return {
        title: card.title,
        unitLabel: '次',
        currentStreak: 0,
        bestStreak: 0,
        targetPerDay: 1,
        entries: []
      };
    }
    case 'progress-ring': {
      if (matches('pack-finance', 'wishlist-saving')) {
        return {
          title: card.title,
          label: '我的心愿基金',
          current: 0,
          target: 3000,
          unit: '元',
          variant: 'bar',
          milestones: []
        };
      }
      if (matches('pack-fitness', 'fat-loss-goal')) {
        return {
          title: card.title,
          label: '本周期减重目标',
          current: 0,
          target: 4,
          unit: 'kg',
          variant: 'ring',
          milestones: []
        };
      }
      if (matches('pack-learning', 'study-progress')) {
        return {
          title: card.title,
          label: '深度阅读与学习时长',
          current: 0,
          target: 20,
          unit: '小时',
          variant: 'ring',
          milestones: []
        };
      }
      return {
        title: card.title,
        label: card.subtitle || card.title,
        current: 0,
        target: 10,
        unit: '次',
        variant: 'ring',
        milestones: []
      };
    }
    case 'recipe-steps': {
      if (matches('pack-chef', 'tonight-recipe')) {
        return {
          title: card.title,
          prepTimeMinutes: 0,
          tags: ['快手私厨'],
          ingredients: [],
          steps: []
        };
      }
      if (matches('pack-fitness', 'split-plan')) {
        return {
          title: card.title,
          prepTimeMinutes: 0,
          tags: ['力量训练'],
          ingredients: [],
          steps: []
        };
      }
      return {
        title: card.title,
        prepTimeMinutes: 0,
        tags: [],
        ingredients: [],
        steps: []
      };
    }
    case 'metric-trend': {
      if (matches('pack-finance', 'monthly-budget')) {
        return {
          title: card.title,
          metricName: '每周可变消费支出',
          unit: '元',
          chartType: 'bar',
          points: []
        };
      }
      if (matches('pack-fitness', 'weight-trend')) {
        return {
          title: card.title,
          metricName: '晨起空腹体重',
          unit: 'kg',
          chartType: 'line',
          points: []
        };
      }
      if (matches('pack-pet', 'pet-weight')) {
        return {
          title: card.title,
          metricName: '毛孩子体重',
          unit: 'kg',
          chartType: 'line',
          points: []
        };
      }
      return {
        title: card.title,
        metricName: card.title,
        unit: '次',
        chartType: 'line',
        points: []
      };
    }
    case 'gallery-shelf': {
      return {
        title: card.title,
        columns: 2,
        items: []
      };
    }
    case 'countdown-alert': {
      return {
        title: card.title,
        events: []
      };
    }
    case 'markdown-note': {
      let tags: string[] = [];
      if (matches('core-review', 'weekly-review')) {
        tags = ['周复盘'];
      } else if (matches('pack-chef', 'fridge-inventory')) {
        tags = ['清库存'];
      } else if (matches('pack-finance', 'expense-notes')) {
        tags = ['记账'];
      } else if (matches('pack-learning', 'reading-quotes')) {
        tags = ['金句', '阅读'];
      }
      return {
        title: card.title,
        content: '',
        tags
      };
    }
  }
}

export function buildDefaultMoldPayload(card: PackCardDef): AnyMoldPayload {
  const today = new Date().toISOString().slice(0, 10);
  switch (card.mold) {
    case 'checklist-card':
      return {
        title: card.title,
        subtitle: card.subtitle,
        showProgress: true,
        groups: [
          {
            id: 'default',
            label: '待办事项',
            items: [
              {
                id: 'item-1',
                text: `开始使用「${card.title}」`,
                checked: false,
                priority: 'normal'
              }
            ]
          }
        ]
      };
    case 'heatmap-streak':
      return {
        title: card.title,
        unitLabel: '次',
        currentStreak: 0,
        bestStreak: 0,
        targetPerDay: 1,
        entries: [
          {
            date: today,
            count: 0,
            level: 0
          }
        ]
      };
    case 'progress-ring':
      return {
        title: card.title,
        label: card.subtitle || card.title,
        current: 0,
        target: 100,
        unit: '%',
        variant: 'ring',
        milestones: []
      };
    case 'recipe-steps':
      return {
        title: card.title,
        prepTimeMinutes: 10,
        tags: [],
        ingredients: [],
        steps: [
          {
            stepNumber: 1,
            title: '准备开始',
            instruction: `请通过 AI 对话或直接编辑完善「${card.title}」步骤。`
          }
        ]
      };
    case 'metric-trend':
      return {
        title: card.title,
        metricName: card.title,
        unit: '分',
        chartType: 'line',
        points: [
          {
            date: today.slice(5),
            value: 0
          }
        ]
      };
    case 'gallery-shelf':
      return {
        title: card.title,
        columns: 2,
        items: []
      };
    case 'countdown-alert':
      return {
        title: card.title,
        events: [
          {
            id: 'event-1',
            label: `${card.title}示例节点`,
            targetDate: today,
            severity: 'info'
          }
        ]
      };
    case 'markdown-note':
      return {
        title: card.title,
        content: `这里是「${card.title}」，随时向 AI 说出你的想法即可自动整理记录。`,
        tags: []
      };
  }
}

export async function readCardDataFile(
  filePath: string,
  card: PackCardDef
): Promise<AnyMoldPayload> {
  const raw = await fs.readFile(filePath, 'utf-8');
  if (card.dataFile.endsWith('.md')) {
    const parsedNote = parseMarkdownNoteFile(raw, card.title);
    const validated = MarkdownNotePayloadSchema.safeParse(parsedNote);
    if (!validated.success) {
      throw new SpaceOperationError('INVALID_CARD_DATA', validated.error.message, {
        issues: validated.error.issues
      });
    }
    return validated.data;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch (err) {
    throw new SpaceOperationError(
      'INVALID_JSON',
      `Failed to parse JSON in ${path.basename(filePath)}: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  const validated = validateMoldPayload(card.mold, parsedJson);
  if (!validated.success) {
    throw new SpaceOperationError('INVALID_CARD_DATA', validated.error.message, {
      issues: validated.error.issues
    });
  }
  return validated.data;
}

export async function writeCardDataFile(
  filePath: string,
  card: PackCardDef,
  payload: AnyMoldPayload
): Promise<void> {
  const validated = validateMoldPayload(card.mold, payload);
  if (!validated.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', validated.error.message, {
      issues: validated.error.issues,
      correctionHint: `Ensure payload matches mold "${card.mold}" schema.`
    });
  }

  if (card.dataFile.endsWith('.md')) {
    const markdown = serializeMarkdownNoteFile(
      validated.data as z.infer<typeof MarkdownNotePayloadSchema>
    );
    await atomicWriteFile(filePath, markdown);
  } else {
    await atomicWriteJson(filePath, validated.data);
  }
}

export async function seedPackDefaultsIfMissing(
  repoRoot: string,
  spaceDir: string,
  packId: string,
  mode: PackSeedMode = 'defaults'
): Promise<string[]> {
  const lookup = await resolvePackManifest(repoRoot, spaceDir, packId);
  if (!lookup) {
    return [];
  }

  const seededFiles: string[] = [];
  for (const card of lookup.manifest.cards) {
    const targetPath = resolveSafeChild(spaceDir, 'data', packId, card.dataFile);
    if (await pathExists(targetPath)) {
      continue;
    }

    let payload: AnyMoldPayload | null = null;
    if (mode === 'empty') {
      payload = buildEmptyMoldPayload(card, packId);
    } else {
      if (lookup.packDir) {
        const defaultPath = resolveSafeChild(
          lookup.packDir,
          'defaults',
          card.dataFile
        );
        if (await pathExists(defaultPath)) {
          try {
            payload = await readCardDataFile(defaultPath, card);
          } catch {
            payload = null;
          }
        }
      }

      if (!payload) {
        payload = buildDefaultMoldPayload(card);
      }
    }

    await writeCardDataFile(targetPath, card, payload);
    seededFiles.push(path.join('data', packId, card.dataFile));
  }

  return seededFiles;
}

const DEFAULT_CORE_PACKS = ['core-focus', 'core-inbox', 'core-obsidian', 'core-ledger'] as const;

export function createMinimalProfile(overrides?: Partial<Profile>): Profile {
  const nickname = overrides?.nickname?.trim() || '我';
  return ProfileSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    nickname,
    greeting:
      overrides?.greeting !== undefined
        ? overrides.greeting
        : '你好，今天想推进什么？',
    todayInsight: overrides?.todayInsight ?? '',
    bio: overrides?.bio ?? '',
    lifeTags: overrides?.lifeTags ?? [],
    preferences: overrides?.preferences ?? {
      currency: 'CNY',
      currencySymbol: '¥',
      weekStartsOn: 'monday',
      locale: 'zh-CN'
    },
    crossPackConstraints: overrides?.crossPackConstraints ?? {
      dailyCaloriesTarget: null,
      dailyProteinGramsTarget: null,
      weeklyGroceryBudget: null,
      monthlyLivingBudget: null,
      dietaryRestrictions: [],
      hasPets: false,
      petNames: [],
      notes: ''
    },
    onboarding: overrides?.onboarding ?? {
      completed: false,
      cleanStartApplied: true,
      completedSteps: []
    },
    updatedAt: new Date().toISOString()
  });
}

export async function buildDefaultLayout(
  repoRoot: string,
  spaceDir: string,
  enabledPacksInput?: string[]
): Promise<Layout> {
  const available = await listAvailablePacks(repoRoot, spaceDir);
  const availableIds = new Set(available.map((p) => p.manifest.id));

  let enabledPacks: string[];
  if (enabledPacksInput !== undefined) {
    enabledPacks = enabledPacksInput;
  } else {
    const presentDefaults = DEFAULT_CORE_PACKS.filter((id) =>
      availableIds.has(id)
    );
    enabledPacks =
      presentDefaults.length > 0 ? [...presentDefaults] : [...DEFAULT_CORE_PACKS];
  }

  const bentoCards: BentoCardPlacement[] = [];
  let order = 0;
  for (const packId of enabledPacks) {
    const pack = available.find((p) => p.manifest.id === packId);
    if (!pack) continue;
    for (const card of pack.manifest.cards) {
      if (card.homeFeatured) {
        bentoCards.push({
          packId,
          cardId: card.id,
          size: card.defaultSize,
          order: order++,
          hidden: false
        });
      }
    }
  }

  return LayoutSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    activeTheme: 'czero-editorial',
    colorMode: 'light',
    enabledPacks,
    bentoCards,
    packOverrides: {},
    updatedAt: new Date().toISOString()
  });
}

export async function ensureMinimalSpace(
  repoRoot: string,
  spaceDir: string,
  options?: {
    seedDefaults?: boolean;
    seedMode?: PackSeedMode;
    profileOverrides?: Partial<Profile>;
  }
): Promise<{ created: boolean; profile: Profile; layout: Layout }> {
  return withSpaceLock(spaceDir, async () => {
    await fs.mkdir(spaceDir, { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'plugins'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'data'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'kb', 'sources'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'connectors'), { recursive: true });
    const secretsDir = path.join(spaceDir, '.secrets');
    await fs.mkdir(secretsDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      await fs.chmod(secretsDir, 0o700).catch(() => undefined);
    }

    const profilePath = resolveSafeChild(spaceDir, 'profile.json');
    const layoutPath = resolveSafeChild(spaceDir, 'layout.json');

    const hasProfile = await pathExists(profilePath);
    const hasLayout = await pathExists(layoutPath);

    let created = false;
    let profile: Profile;
    if (hasProfile) {
      const raw = await fs.readFile(profilePath, 'utf-8');
      profile = ProfileSchema.parse(JSON.parse(raw));
    } else {
      profile = createMinimalProfile(options?.profileOverrides);
      await atomicWriteJson(profilePath, profile);
      created = true;
    }

    let layout: Layout;
    if (hasLayout) {
      const raw = await fs.readFile(layoutPath, 'utf-8');
      layout = LayoutSchema.parse(JSON.parse(raw));
    } else {
      layout = await buildDefaultLayout(repoRoot, spaceDir);
      await atomicWriteJson(layoutPath, layout);
      created = true;
    }

    if (options?.seedDefaults !== false) {
      const effectiveSeedMode: PackSeedMode =
        options?.seedMode ?? (isCleanStartProfile(profile) ? 'empty' : 'defaults');
      for (const packId of layout.enabledPacks) {
        await seedPackDefaultsIfMissing(repoRoot, spaceDir, packId, effectiveSeedMode);
      }
    }

    return { created, profile, layout };
  });
}

export const ProfileOnboardingPatchSchema = z.object({
  completed: z.boolean().optional(),
  cleanStartApplied: z.boolean().optional(),
  autoLaunchZeroBarrier: z.boolean().optional(),
  zeroBarrierCompleted: z.boolean().optional(),
  zeroBarrierDismissedAt: z.string().max(64).nullable().optional(),
  completedSteps: z.array(z.string().max(64)).optional(),
  dismissedAt: z.string().nullable().optional()
});

export const ProfileAgentPreferencesPatchSchema = z.object({
  defaultAdapter: z.string().min(1).max(64).nullable().optional(),
  defaultModels: z
    .record(z.string().min(1).max(64), z.string().max(160).nullable())
    .optional(),
  defaultThinkingDepth: ThinkingDepthSchema.nullable().optional(),
  thinkingDepthByAgent: z
    .record(z.string().min(1).max(64), ThinkingDepthSchema.nullable())
    .optional(),
  linkedAgents: z.array(z.string().min(1).max(64)).max(32).optional(),
  updatedAt: z.string().optional()
});

export const ProfilePatchSchema = z.object({
  nickname: z.string().min(1).max(40).optional(),
  greeting: z.string().max(120).optional(),
  todayInsight: z.string().max(200).optional(),
  bio: z.string().max(300).optional(),
  lifeTags: z.array(z.string().min(1).max(24)).max(12).optional(),
  crossPackConstraints: z.record(z.string(), z.unknown()).optional(),
  onboarding: ProfileOnboardingPatchSchema.optional(),
  agentPreferences: ProfileAgentPreferencesPatchSchema.optional()
});

export type ProfilePatch = z.infer<typeof ProfilePatchSchema>;

export const LayoutUpdateInputSchema = z.object({
  activeTheme: safeIdSchema.optional(),
  colorMode: ColorModeSchema.optional(),
  enabledPacks: z.array(safeIdSchema).optional(),
  enablePacks: z.array(safeIdSchema).optional(),
  disablePacks: z.array(safeIdSchema).optional(),
  seedMode: z.enum(['empty', 'defaults']).optional(),
  bentoCards: z
    .array(
      z.object({
        packId: safeIdSchema,
        cardId: safeIdSchema,
        size: CardSizeSchema.default('1x1'),
        order: z.number().int().min(0),
        hidden: z.boolean().default(false)
      })
    )
    .optional(),
  updateCard: z
    .object({
      packId: safeIdSchema,
      cardId: safeIdSchema,
      size: CardSizeSchema.optional(),
      order: z.number().int().min(0).optional(),
      hidden: z.boolean().optional()
    })
    .optional(),
  packOverrides: z.record(safeIdSchema, PackOverrideSchema).optional(),
  profilePatch: ProfilePatchSchema.optional()
});

export type LayoutUpdateInput = z.infer<typeof LayoutUpdateInputSchema>;

function deduplicateStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const val of values) {
    if (!seen.has(val)) {
      seen.add(val);
      result.push(val);
    }
  }
  return result;
}

export async function applyLayoutUpdate(
  repoRoot: string,
  spaceDir: string,
  rawUpdate: LayoutUpdateInput
): Promise<{ layout: Layout; profile: Profile; seededFiles: string[] }> {
  return withSpaceLock(spaceDir, async () => {
    const parsedInput = LayoutUpdateInputSchema.safeParse(rawUpdate);
    if (!parsedInput.success) {
      throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
        issues: parsedInput.error.issues,
        correctionHint:
          'Check activeTheme, colorMode, enabledPacks (array of safeIds), bentoCards, or profilePatch fields.'
      });
    }
    const update = parsedInput.data;

    // Read existing space files without creating anything yet (zero-pollution guarantee)
    const profilePath = path.join(spaceDir, 'profile.json');
    const layoutPath = path.join(spaceDir, 'layout.json');
    let existingProfile: Profile;
    if (fsSync.existsSync(profilePath)) {
      const raw = await fs.readFile(profilePath, 'utf-8');
      existingProfile = ProfileSchema.parse(JSON.parse(raw));
    } else {
      existingProfile = createMinimalProfile();
    }

    let existingLayout: Layout;
    if (fsSync.existsSync(layoutPath)) {
      const raw = await fs.readFile(layoutPath, 'utf-8');
      existingLayout = LayoutSchema.parse(JSON.parse(raw));
    } else {
      existingLayout = await buildDefaultLayout(repoRoot, spaceDir);
    }

    // Validate activeTheme against themes/ and themes/installed/
    const nextActiveTheme = update.activeTheme ?? existingLayout.activeTheme;
    if (update.activeTheme !== undefined) {
      const themeLookup = await resolveThemeManifest(repoRoot, update.activeTheme);
      if (!themeLookup) {
        const availableThemes = await listAvailableThemes(repoRoot);
        throw new SpaceOperationError(
          'UNKNOWN_THEME',
          `Theme "${update.activeTheme}" was not found in themes/ or themes/installed/.`,
          {
            statusCode: 404,
            correctionHint: `Available themes: ${
              availableThemes.map((t) => t.manifest.id).join(', ') || '(none)'
            }`
          }
        );
      }
    }

    // Changing appearance must not validate or re-seed unrelated, possibly offline plugins.
    const appearanceOnly = (update.activeTheme !== undefined || update.colorMode !== undefined) &&
      Object.keys(update).every((key) => key === 'activeTheme' || key === 'colorMode');
    if (appearanceOnly && fsSync.existsSync(layoutPath) && fsSync.existsSync(profilePath)) {
      const layout = LayoutSchema.parse({
        ...existingLayout,
        activeTheme: nextActiveTheme,
        colorMode: update.colorMode ?? existingLayout.colorMode,
        updatedAt: new Date().toISOString()
      });
      await atomicWriteJson(resolveSafeChild(spaceDir, 'layout.json'), layout);
      return { layout, profile: existingProfile, seededFiles: [] };
    }

    const existingEnabledSet = new Set(existingLayout.enabledPacks);
    const existingCardKeySet = new Set(
      existingLayout.bentoCards.map((c) => `${c.packId}:${c.cardId}`)
    );
    const existingKnownPackIds = new Set<string>([
      ...existingLayout.enabledPacks,
      ...existingLayout.bentoCards.map((c) => c.packId)
    ]);

    // Compute next enabledPacks with deduplication
    let nextEnabledPacks = update.enabledPacks
      ? deduplicateStrings(update.enabledPacks)
      : [...existingLayout.enabledPacks];

    if (update.enablePacks && update.enablePacks.length > 0) {
      nextEnabledPacks = deduplicateStrings([
        ...nextEnabledPacks,
        ...update.enablePacks
      ]);
    }
    if (update.disablePacks && update.disablePacks.length > 0) {
      const disableSet = new Set(update.disablePacks);
      nextEnabledPacks = nextEnabledPacks.filter((id) => !disableSet.has(id));
    }

    // Track packs that are explicitly targeted or newly introduced by this update.
    // Stale pack/card IDs merely inherited from an older layout.json (e.g. after a plugin
    // was uninstalled or simplified) are pruned gracefully instead of blocking all updates.
    const strictPackIds = new Set<string>([
      ...(update.enablePacks ?? []),
      ...(update.disablePacks ?? []).filter((id) => !existingKnownPackIds.has(id)),
      ...(update.updateCard ? [update.updateCard.packId] : []),
      ...Object.keys(update.packOverrides ?? {}),
      ...(update.enabledPacks ?? []).filter((id) => !existingEnabledSet.has(id)),
      ...(update.bentoCards ?? [])
        .filter((c) => !existingCardKeySet.has(`${c.packId}:${c.cardId}`))
        .map((c) => c.packId)
    ]);

    // Validate every referenced pack & build lookup map BEFORE writing anything
    const packMap = new Map<string, PackLookupResult>();
    const packIdsToValidate = deduplicateStrings([
      ...nextEnabledPacks,
      ...(update.enablePacks ?? []),
      ...(update.disablePacks ?? []),
      ...(update.bentoCards?.map((c) => c.packId) ?? []),
      ...(update.updateCard ? [update.updateCard.packId] : []),
      ...Object.keys(update.packOverrides ?? {})
    ]);

    for (const packId of packIdsToValidate) {
      const lookup = await resolvePackManifest(repoRoot, spaceDir, packId);
      if (!lookup) {
        if (strictPackIds.has(packId)) {
          const available = await listAvailablePacks(repoRoot, spaceDir);
          throw new SpaceOperationError(
            'UNKNOWN_PACK',
            `Pack/plugin "${packId}" was not found in plugins/, plugins/installed/, or my-space/plugins/.`,
            {
              statusCode: 404,
              correctionHint: `Available packs: ${
                available.map((p) => p.manifest.id).join(', ') || '(none)'
              }`
            }
          );
        }
        continue;
      }
      packMap.set(packId, lookup);
    }

    // Prune stale inherited pack IDs that no longer exist on disk
    nextEnabledPacks = nextEnabledPacks.filter((id) => packMap.has(id));

    const hasValidCard = (packId: string, cardId: string): boolean => {
      const pack = packMap.get(packId);
      return Boolean(pack && pack.manifest.cards.some((c) => c.id === cardId));
    };

    const assertCardExists = (packId: string, cardId: string): void => {
      if (!hasValidCard(packId, cardId)) {
        const pack = packMap.get(packId);
        const validCards = pack?.manifest.cards.map((c) => c.id).join(', ') || '(none)';
        throw new SpaceOperationError(
          'UNKNOWN_CARD',
          `Card "${cardId}" does not exist in pack "${packId}".`,
          {
            statusCode: 404,
            correctionHint: `Valid cards for "${packId}": ${validCards}`
          }
        );
      }
    };

    let nextBentoCards: BentoCardPlacement[];
    if (update.bentoCards !== undefined) {
      const seenKeys = new Set<string>();
      nextBentoCards = [];
      for (const card of update.bentoCards) {
        const key = `${card.packId}:${card.cardId}`;
        if (!hasValidCard(card.packId, card.cardId)) {
          if (existingCardKeySet.has(key)) {
            continue;
          }
          assertCardExists(card.packId, card.cardId);
        }
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          nextBentoCards.push({
            packId: card.packId,
            cardId: card.cardId,
            size: card.size ?? '1x1',
            order: card.order,
            hidden: card.hidden ?? false
          });
        }
      }
      if (update.enabledPacks === undefined) {
        const disabledSet = new Set(update.disablePacks ?? []);
        for (const card of nextBentoCards) {
          if (disabledSet.has(card.packId) || nextEnabledPacks.includes(card.packId)) {
            continue;
          }
          const pack = packMap.get(card.packId);
          if (pack?.manifest.category === 'core' && pack.source === 'core') {
            nextEnabledPacks.push(card.packId);
          }
        }
      }
    } else {
      const enabledSet = new Set(nextEnabledPacks);
      nextBentoCards = existingLayout.bentoCards
        .filter((c) => enabledSet.has(c.packId) && hasValidCard(c.packId, c.cardId))
        .map((c) => ({ ...c }));

      // Add newly enabled pack's homeFeatured cards if absent
      const previousEnabledSet = new Set(existingLayout.enabledPacks);
      const existingKeys = new Set(
        nextBentoCards.map((c) => `${c.packId}:${c.cardId}`)
      );
      let maxOrder = nextBentoCards.reduce(
        (max, c) => (c.order > max ? c.order : max),
        -1
      );

      for (const packId of nextEnabledPacks) {
        if (previousEnabledSet.has(packId)) continue;
        const pack = packMap.get(packId);
        if (!pack) continue;
        for (const card of pack.manifest.cards) {
          if (!card.homeFeatured) continue;
          const key = `${packId}:${card.id}`;
          if (!existingKeys.has(key)) {
            existingKeys.add(key);
            maxOrder += 1;
            nextBentoCards.push({
              packId,
              cardId: card.id,
              size: card.defaultSize,
              order: maxOrder,
              hidden: false
            });
          }
        }
      }
    }

    if (update.updateCard) {
      const { packId, cardId, size, order, hidden } = update.updateCard;
      assertCardExists(packId, cardId);
      const existingIdx = nextBentoCards.findIndex(
        (c) => c.packId === packId && c.cardId === cardId
      );
      if (existingIdx !== -1) {
        const target = nextBentoCards[existingIdx];
        nextBentoCards[existingIdx] = {
          ...target,
          ...(size !== undefined ? { size } : {}),
          ...(order !== undefined ? { order } : {}),
          ...(hidden !== undefined ? { hidden } : {})
        };
      } else {
        const pack = packMap.get(packId);
        const cardDef = pack?.manifest.cards.find((c) => c.id === cardId);
        const maxOrder = nextBentoCards.reduce(
          (max, c) => (c.order > max ? c.order : max),
          -1
        );
        nextBentoCards.push({
          packId,
          cardId,
          size: size ?? cardDef?.defaultSize ?? '1x1',
          order: order ?? maxOrder + 1,
          hidden: hidden ?? false
        });
        if (
          pack?.manifest.category === 'core' &&
          pack.source === 'core' &&
          !nextEnabledPacks.includes(packId) &&
          !(update.disablePacks ?? []).includes(packId)
        ) {
          nextEnabledPacks.push(packId);
        }
      }
    }

    const nextOverrides: Record<string, PackOverride> = {
      ...existingLayout.packOverrides,
      ...(update.packOverrides ?? {})
    };

    const now = new Date().toISOString();
    const nextLayout = LayoutSchema.parse({
      ...existingLayout,
      schemaVersion: resolvePreservedSchemaVersion(existingLayout.schemaVersion),
      activeTheme: nextActiveTheme,
      colorMode: update.colorMode ?? existingLayout.colorMode,
      enabledPacks: nextEnabledPacks,
      bentoCards: nextBentoCards,
      packOverrides: nextOverrides,
      updatedAt: now
    });

    let nextProfile = existingProfile;
    if (update.profilePatch) {
      const mergedConstraints = update.profilePatch.crossPackConstraints
        ? {
            ...existingProfile.crossPackConstraints,
            ...update.profilePatch.crossPackConstraints
          }
        : existingProfile.crossPackConstraints;

      let mergedOnboarding = existingProfile.onboarding;
      if (update.profilePatch.onboarding) {
        const patchOnb = update.profilePatch.onboarding;
        const baseOnb = existingProfile.onboarding ?? {
          completed: false,
          completedSteps: []
        };
        const nextOnb: Record<string, unknown> = {
          ...baseOnb,
          ...(patchOnb.completed !== undefined ? { completed: patchOnb.completed } : {}),
          ...(patchOnb.cleanStartApplied !== undefined
            ? { cleanStartApplied: patchOnb.cleanStartApplied }
            : {}),
          ...(patchOnb.autoLaunchZeroBarrier !== undefined
            ? { autoLaunchZeroBarrier: patchOnb.autoLaunchZeroBarrier }
            : {}),
          ...(patchOnb.zeroBarrierCompleted !== undefined
            ? { zeroBarrierCompleted: patchOnb.zeroBarrierCompleted }
            : {}),
          ...(patchOnb.completedSteps !== undefined
            ? { completedSteps: deduplicateStrings(patchOnb.completedSteps) }
            : {})
        };
        if (patchOnb.dismissedAt === null) {
          delete nextOnb.dismissedAt;
        } else if (patchOnb.dismissedAt !== undefined) {
          nextOnb.dismissedAt = patchOnb.dismissedAt;
        }
        if (patchOnb.zeroBarrierDismissedAt === null) {
          delete nextOnb.zeroBarrierDismissedAt;
        } else if (patchOnb.zeroBarrierDismissedAt !== undefined) {
          nextOnb.zeroBarrierDismissedAt = patchOnb.zeroBarrierDismissedAt;
        }
        mergedOnboarding = nextOnb as Profile['onboarding'];
      }

      let mergedAgentPreferences = existingProfile.agentPreferences;
      if (update.profilePatch.agentPreferences) {
        const patchPrefs = update.profilePatch.agentPreferences;
        const basePrefs = mergedAgentPreferences ?? {
          defaultModels: {},
          thinkingDepthByAgent: {},
          linkedAgents: []
        };
        const nextModels: Record<string, string> = {
          ...(basePrefs.defaultModels ?? {})
        };
        if (patchPrefs.defaultModels) {
          for (const [agentKey, modelVal] of Object.entries(patchPrefs.defaultModels)) {
            if (modelVal === null || modelVal.trim() === '') {
              delete nextModels[agentKey];
            } else {
              nextModels[agentKey] = modelVal.trim();
            }
          }
        }
        const nextThinkingByAgent: Record<string, ThinkingDepth> = {
          ...(basePrefs.thinkingDepthByAgent ?? {})
        };
        if (patchPrefs.thinkingDepthByAgent) {
          for (const [agentKey, depthVal] of Object.entries(patchPrefs.thinkingDepthByAgent)) {
            if (depthVal === null) {
              delete nextThinkingByAgent[agentKey];
            } else {
              nextThinkingByAgent[agentKey] = depthVal;
            }
          }
        }
        const nextPrefs: Record<string, unknown> = {
          ...basePrefs,
          defaultModels: nextModels,
          thinkingDepthByAgent: nextThinkingByAgent,
          linkedAgents:
            patchPrefs.linkedAgents !== undefined
              ? deduplicateStrings(patchPrefs.linkedAgents)
              : deduplicateStrings(basePrefs.linkedAgents ?? []),
          updatedAt: patchPrefs.updatedAt ?? now
        };
        if (patchPrefs.defaultAdapter === null) {
          delete nextPrefs.defaultAdapter;
        } else if (patchPrefs.defaultAdapter !== undefined) {
          nextPrefs.defaultAdapter = patchPrefs.defaultAdapter;
        }
        if (patchPrefs.defaultThinkingDepth === null) {
          delete nextPrefs.defaultThinkingDepth;
        } else if (patchPrefs.defaultThinkingDepth !== undefined) {
          nextPrefs.defaultThinkingDepth = patchPrefs.defaultThinkingDepth;
        }
        mergedAgentPreferences = nextPrefs as Profile['agentPreferences'];
      }

      const profileCandidate = {
        ...existingProfile,
        schemaVersion: resolvePreservedSchemaVersion(existingProfile.schemaVersion),
        ...(update.profilePatch.nickname !== undefined
          ? { nickname: update.profilePatch.nickname }
          : {}),
        ...(update.profilePatch.greeting !== undefined
          ? { greeting: update.profilePatch.greeting }
          : {}),
        ...(update.profilePatch.todayInsight !== undefined
          ? { todayInsight: update.profilePatch.todayInsight }
          : {}),
        ...(update.profilePatch.bio !== undefined
          ? { bio: update.profilePatch.bio }
          : {}),
        ...(update.profilePatch.lifeTags !== undefined
          ? { lifeTags: update.profilePatch.lifeTags }
          : {}),
        ...(mergedOnboarding !== undefined ? { onboarding: mergedOnboarding } : {}),
        ...(mergedAgentPreferences !== undefined
          ? { agentPreferences: mergedAgentPreferences }
          : {}),
        crossPackConstraints: mergedConstraints,
        updatedAt: now
      };
      const profileCheck = ProfileSchema.safeParse(profileCandidate);
      if (!profileCheck.success) {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          profileCheck.error.message,
          {
            issues: profileCheck.error.issues,
            correctionHint: 'Check profilePatch field types and length constraints.'
          }
        );
      }
      nextProfile = profileCheck.data;
    }

    // All validations succeeded — now perform atomic disk writes!
    await ensureMinimalSpace(repoRoot, spaceDir, { seedDefaults: false });

    const effectiveSeedMode: PackSeedMode =
      update.seedMode ?? (isCleanStartProfile(nextProfile) ? 'empty' : 'defaults');

    const seededFiles: string[] = [];
    for (const packId of nextLayout.enabledPacks) {
      const seeded = await seedPackDefaultsIfMissing(
        repoRoot,
        spaceDir,
        packId,
        effectiveSeedMode
      );
      seededFiles.push(...seeded);
    }

    await atomicWriteJson(resolveSafeChild(spaceDir, 'layout.json'), nextLayout);
    if (update.profilePatch) {
      await atomicWriteJson(resolveSafeChild(spaceDir, 'profile.json'), nextProfile);
    }

    const allKnownPacks = await listAvailablePacks(repoRoot, spaceDir);
    const allPluginsScan = await listAvailablePluginsWithWarnings(repoRoot, spaceDir);
    const replacedFullEnabledPacks = update.enabledPacks !== undefined;
    const explicitlyMentioned = new Set([
      ...(update.enablePacks ?? []),
      ...(update.disablePacks ?? []),
      ...(update.enabledPacks ?? [])
    ]);
    const preserveUnsetIds = new Set(
      allPluginsScan.plugins
        .filter(
          (p) =>
            p.source === 'official' &&
            p.manifest.slots.workspace?.kind === 'builtin' &&
            !replacedFullEnabledPacks &&
            !explicitlyMentioned.has(p.manifest.id)
        )
        .map((p) => p.manifest.id)
    );
    const forcePersistIds = new Set(
      allPluginsScan.plugins
        .filter(
          (p) =>
            p.source === 'official' &&
            p.manifest.slots.workspace?.kind === 'builtin' &&
            (replacedFullEnabledPacks || explicitlyMentioned.has(p.manifest.id))
        )
        .map((p) => p.manifest.id)
    );
    await syncPluginEnabledStatesWithLayout(
      spaceDir,
      nextLayout.enabledPacks,
      allKnownPacks.map((p) => p.manifest.id),
      { preserveUnsetIds, forcePersistIds }
    );

    return {
      layout: nextLayout,
      profile: nextProfile,
      seededFiles
    };
  });
}

export const CustomPackCardInputSchema = z.object({
  id: safeIdSchema,
  title: z.string().min(1).max(60),
  subtitle: z.string().max(120).optional(),
  eyebrow: z.string().max(32).optional(),
  tone: CardToneSchema.optional(),
  mold: MoldIdSchema,
  dataFile: safeFileNameSchema.optional(),
  defaultSize: CardSizeSchema.optional(),
  homeFeatured: z.boolean().optional(),
  description: z.string().max(200).optional(),
  initialData: z.unknown().optional()
});

export const CustomPackSlotsInputSchema = z.object({
  nav: PluginNavSlotSchema.optional(),
  navLabel: z.string().trim().min(1).max(24).optional(),
  navOrder: z.number().int().min(0).max(999).optional(),
  workspace: PluginWorkspaceConfigSchema.optional(),
  kb: PluginKbSlotConfigSchema.optional(),
  dataBus: PluginDataBusSlotSchema.optional(),
  settingsSchema: z.array(PluginSettingFieldSchema).max(24).optional(),
  quickPrompts: z.array(PluginQuickPromptSchema).max(6).optional(),
  aiWritePrompts: z.array(PluginAiWritePromptSchema).max(6).optional()
});

export const CustomPackInputSchema = z
  .object({
    id: safeIdSchema,
    name: z.string().min(1).max(50),
    version: z.string().trim().min(1).max(32).default('1.0.0'),
    icon: z.string().min(1).max(32).default('module'),
    iconAsset: safePackIconAssetSchema.optional(),
    accentToken: AccentTokenSchema.optional(),
    description: z.string().min(1).max(240),
    aesthetic: PackAestheticSchema.optional(),
    crossPackLinks: z.array(CrossPackLinkSchema).default([]),
    connectorRefs: z.array(safeIdSchema).max(16).default([]),
    cards: z.array(CustomPackCardInputSchema).max(12).default([]),
    slots: CustomPackSlotsInputSchema.optional(),
    permissions: z.array(PluginPermissionSchema).optional(),
    enableImmediately: z.boolean().default(true),
    autoPlaceOnBento: z.boolean().default(true)
  })
  .superRefine((val, ctx) => {
    const wsKind = val.slots?.workspace?.kind ?? 'molds';
    if (wsKind === 'local-bundle') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['slots', 'workspace', 'kind'],
        message:
          'Local static bundle plugins ("local-bundle") must be placed under plugins/installed/<id>/ with a plugin.json manifest.'
      });
    }
    if (wsKind === 'builtin') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['slots', 'workspace', 'kind'],
        message:
          'Built-in native workspaces ("builtin") are reserved for official core plugins.'
      });
    }
    if (wsKind === 'molds' && val.cards.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['cards'],
        message:
          'Molds-based board plugins require 1-12 cards (or specify slots.workspace.kind = "remote-url" for a pure external workspace).'
      });
    }
  });

export type CustomPackCardInput = z.infer<typeof CustomPackCardInputSchema>;
export type CustomPackInput = z.infer<typeof CustomPackInputSchema>;

export function planCustomPackBentoPlacements(
  existingBentoCards: readonly BentoCardPlacement[],
  manifest: PackManifest,
  options?: { fallbackFirstCard?: boolean }
): { nextBentoCards: BentoCardPlacement[]; addedPlacements: BentoCardPlacement[] } {
  const validCardIds = new Set(manifest.cards.map((c) => c.id));
  const nextBentoCards = existingBentoCards
    .filter((c) => c.packId !== manifest.id || validCardIds.has(c.cardId))
    .map((c) => ({ ...c }));
  const existingKeys = new Set(nextBentoCards.map((c) => `${c.packId}:${c.cardId}`));
  let maxOrder = nextBentoCards.reduce((max, c) => (c.order > max ? c.order : max), -1);

  const featuredCards = manifest.cards.filter((c) => c.homeFeatured);
  const candidates =
    featuredCards.length > 0
      ? featuredCards
      : options?.fallbackFirstCard
        ? manifest.cards.slice(0, 1)
        : [];

  const addedPlacements: BentoCardPlacement[] = [];
  for (const card of candidates) {
    const key = `${manifest.id}:${card.id}`;
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    maxOrder += 1;
    const placement: BentoCardPlacement = {
      packId: manifest.id,
      cardId: card.id,
      size: card.defaultSize,
      order: maxOrder,
      hidden: false
    };
    nextBentoCards.push(placement);
    addedPlacements.push(placement);
  }

  return { nextBentoCards, addedPlacements };
}

export interface CreateCustomPackInSpaceOptions {
  beforeInitSpace?: () => Promise<void>;
  seedMode?: PackSeedMode;
}

export interface CreateCustomPackInSpaceResult {
  ok: true;
  packId: string;
  pluginId: string;
  manifest: PackManifest | null;
  pluginManifest: PluginManifest;
  manifestPath: string;
  dataFiles: string[];
  enabled: boolean;
  autoPlaced: boolean;
  reusedExisting?: boolean;
  placedBentoCards: BentoCardPlacement[];
  layout?: Layout;
}

export async function createCustomPackInSpace(
  repoRoot: string,
  spaceDir: string,
  rawInput: unknown,
  options?: CreateCustomPackInSpaceOptions
): Promise<CreateCustomPackInSpaceResult> {
  const preNormalizedInput = (() => {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
      return rawInput;
    }
    const obj = { ...(rawInput as Record<string, unknown>) };
    if (
      obj.cards === undefined &&
      obj.slots &&
      typeof obj.slots === 'object' &&
      !Array.isArray(obj.slots)
    ) {
      const sl = obj.slots as Record<string, unknown>;
      if (Array.isArray(sl.cards)) {
        obj.cards = sl.cards;
      } else if (Array.isArray(sl.bentoCards)) {
        obj.cards = sl.bentoCards;
      }
    }
    if (Array.isArray(obj.quickPrompts) || Array.isArray(obj.aiWritePrompts)) {
      const sl =
        obj.slots && typeof obj.slots === 'object' && !Array.isArray(obj.slots)
          ? { ...(obj.slots as Record<string, unknown>) }
          : {};
      if (sl.quickPrompts === undefined && Array.isArray(obj.quickPrompts)) {
        sl.quickPrompts = obj.quickPrompts;
      }
      if (sl.aiWritePrompts === undefined && Array.isArray(obj.aiWritePrompts)) {
        sl.aiWritePrompts = obj.aiWritePrompts;
      }
      obj.slots = sl;
    }
    return obj;
  })();

  const parsedInput = CustomPackInputSchema.safeParse(preNormalizedInput);
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint:
        'Check plugin id (safeId), name, icon, description, aesthetic, optional slots, and cards[] (1-12 cards using one of the 8 trusted molds, .md only for markdown-note, and valid initialData).'
    });
  }
  const input = parsedInput.data;

  if (RESERVED_PLUGIN_IDS.has(input.id)) {
    throw new SpaceOperationError(
      'PACK_ID_CONFLICT',
      `Plugin ID "${input.id}" is reserved by the workbench kernel.`,
      {
        statusCode: 409,
        correctionHint: `Choose a unique plugin ID (e.g. "hobby-${input.id}") that does not collide with reserved workbench cabins.`
      }
    );
  }

  if (isReservedCatalogPluginPrefix(input.id)) {
    throw new SpaceOperationError(
      'PACK_ID_CONFLICT',
      `Plugin ID "${input.id}" uses a reserved platform prefix ("core-", "official-", or "member-").`,
      {
        statusCode: 409,
        correctionHint:
          'Prefixes "core-", "official-", and "member-" are reserved for built-in, official catalog, and member plugins. Choose a custom ID such as "hobby-..." or "my-...".'
      }
    );
  }

  // Must NOT collide with core/official/installed plugin IDs
  const builtInPlugins = await listAvailablePluginsWithWarnings(repoRoot);
  if (builtInPlugins.plugins.some((p) => p.manifest.id === input.id)) {
    throw new SpaceOperationError(
      'PACK_ID_CONFLICT',
      `Plugin ID "${input.id}" collides with an existing core, official, or installed plugin.`,
      {
        statusCode: 409,
        correctionHint: `Choose a unique plugin ID (e.g. "custom-${input.id}" or "hobby-...") that is not in: ${builtInPlugins.plugins
          .map((p) => p.manifest.id)
          .join(', ')}`
      }
    );
  }

  const seenCardIds = new Set<string>();
  const seenDataFiles = new Set<string>();
  const explicitSizes = new Set<string>();
  const explicitHomeFeatured = new Map<string, boolean>();
  const rawNormalizedCards: PackCardDef[] = [];

  for (const card of input.cards) {
    if (seenCardIds.has(card.id)) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        `Duplicate card ID "${card.id}" in custom pack "${input.id}".`,
        {
          correctionHint: 'Each card inside a pack must have a unique safeId.'
        }
      );
    }
    seenCardIds.add(card.id);

    const dataFile =
      card.dataFile ??
      (card.mold === 'markdown-note' ? `${card.id}.md` : `${card.id}.json`);

    if (seenDataFiles.has(dataFile)) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        `Duplicate dataFile "${dataFile}" in custom pack "${input.id}".`,
        {
          correctionHint: 'Each card inside a pack must map to a unique dataFile.'
        }
      );
    }
    seenDataFiles.add(dataFile);

    if (card.defaultSize !== undefined) {
      explicitSizes.add(card.id);
    }
    if (card.homeFeatured !== undefined) {
      explicitHomeFeatured.set(card.id, card.homeFeatured);
    }

    rawNormalizedCards.push({
      id: card.id,
      title: card.title,
      ...(card.subtitle !== undefined ? { subtitle: card.subtitle } : {}),
      ...(card.eyebrow !== undefined ? { eyebrow: card.eyebrow } : {}),
      ...(card.tone !== undefined ? { tone: card.tone } : {}),
      mold: card.mold,
      dataFile,
      defaultSize: card.defaultSize ?? '1x1',
      homeFeatured: card.homeFeatured ?? false,
      ...(card.description !== undefined ? { description: card.description } : {})
    });
  }

  const resolvedAccent =
    input.accentToken ?? inferCustomPackAccent(input.id, input.name, input.description);

  const resolvedIcon = resolvePackIconId({
    icon: input.icon,
    packId: input.id,
    name: input.name,
    description: input.description
  });

  // Validate supplied iconAsset existence, realpath containment, size <= 2 MiB & raster magic bytes BEFORE disk writes
  if (input.iconAsset) {
    const assetsDir = resolveSafeChild(spaceDir, 'assets', 'pack-icons');
    const candidatePath = resolveSafeChild(assetsDir, input.iconAsset);
    let realAssetsDir: string;
    let realFilePath: string;
    try {
      realAssetsDir = await fs.realpath(assetsDir);
      realFilePath = await fs.realpath(candidatePath);
    } catch {
      throw new SpaceOperationError(
        'ASSET_NOT_FOUND',
        `Pack icon asset "${input.iconAsset}" was not found in my-space/assets/pack-icons/.`,
        {
          statusCode: 404,
          correctionHint: `Save the generated WebP/PNG/JPEG icon to "${candidatePath}" first, or omit "iconAsset" to use curated vector icon "${resolvedIcon}".`
        }
      );
    }
    const assetsPrefix = realAssetsDir.endsWith(path.sep)
      ? realAssetsDir
      : `${realAssetsDir}${path.sep}`;
    if (realFilePath !== realAssetsDir && !realFilePath.startsWith(assetsPrefix)) {
      throw new SecurityError(
        `Pack icon asset "${input.iconAsset}" escapes my-space/assets/pack-icons/.`
      );
    }
    const stat = await fs.stat(realFilePath);
    if (!stat.isFile()) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        `Pack icon asset "${input.iconAsset}" is not a regular file.`,
        { statusCode: 400 }
      );
    }
    if (stat.size > PACK_ICON_MAX_BYTES) {
      throw new SpaceOperationError(
        'PAYLOAD_TOO_LARGE',
        `Pack icon asset "${input.iconAsset}" exceeds the ${Math.round(
          PACK_ICON_MAX_BYTES / (1024 * 1024)
        )} MiB limit.`,
        { statusCode: 413 }
      );
    }
    const bytes = await fs.readFile(realFilePath);
    const assetCheck = validatePackIconAssetBytes(input.iconAsset, bytes);
    if (!assetCheck.ok) {
      if (assetCheck.code === 'SECURITY_ERROR') {
        throw new SecurityError(assetCheck.message);
      }
      throw new SpaceOperationError(assetCheck.code, assetCheck.message, {
        statusCode: assetCheck.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400
      });
    }
  }

  const isRemoteWorkspace = input.slots?.workspace?.kind === 'remote-url';
  const pluginCategory: PluginCategory = isRemoteWorkspace ? 'plugin' : 'custom';

  let normalizedPackManifest: PackManifest | null = null;
  let finalCards: PackCardDef[] = [];

  if (rawNormalizedCards.length > 0) {
    const manifestCandidate = {
      schemaVersion: SUPPORTED_MOLD_SCHEMA,
      id: input.id,
      name: input.name,
      category: pluginCategory,
      icon: resolvedIcon,
      ...(input.iconAsset ? { iconAsset: input.iconAsset } : {}),
      accentToken: resolvedAccent,
      description: input.description,
      ...(input.aesthetic ? { aesthetic: input.aesthetic } : {}),
      crossPackLinks: input.crossPackLinks,
      cards: rawNormalizedCards
    };

    const manifestCheck = PackManifestSchema.safeParse(manifestCandidate);
    if (!manifestCheck.success) {
      throw new SpaceOperationError('VALIDATION_ERROR', manifestCheck.error.message, {
        issues: manifestCheck.error.issues,
        correctionHint:
          'Ensure plugin card definitions conform to PackCardDefSchema and .md dataFiles are only used for "markdown-note" cards.'
      });
    }

    const normalizedCustom = normalizeCustomPackManifest(manifestCheck.data, {
      explicitSizes,
      explicitHomeFeatured,
      explicitAccent: input.accentToken !== undefined,
      autoPlaceOnBento: input.autoPlaceOnBento
    });
    normalizedPackManifest = PackManifestSchema.parse({
      ...normalizedCustom,
      category: pluginCategory
    });
    finalCards = normalizedPackManifest.cards;
  }

  const pluginManifest = PluginManifestSchema.parse({
    schemaVersion: PLUGIN_SCHEMA_VERSION,
    id: input.id,
    name: input.name,
    version: input.version,
    category: pluginCategory,
    icon: resolvedIcon,
    ...(input.iconAsset ? { iconAsset: input.iconAsset } : {}),
    accentToken: resolvedAccent,
    description: input.description,
    ...(normalizedPackManifest?.aesthetic
      ? { aesthetic: normalizedPackManifest.aesthetic }
      : input.aesthetic
        ? { aesthetic: input.aesthetic }
        : {}),
    crossPackLinks: input.crossPackLinks,
    connectorRefs: input.connectorRefs,
    slots: {
      nav: input.slots?.nav ?? (isRemoteWorkspace ? 'primary' : 'pack'),
      ...(input.slots?.navLabel ? { navLabel: input.slots.navLabel } : {}),
      navOrder: input.slots?.navOrder ?? (isRemoteWorkspace ? 50 : 100),
      workspace: input.slots?.workspace ?? {
        kind: 'molds',
        useProxy: false,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      },
      bentoCards: finalCards,
      kb: input.slots?.kb ?? {
        enabled: true,
        defaultSourceType: `${input.id}-note`,
        defaultTags: [input.name]
      },
      ...(input.slots?.dataBus ? { dataBus: input.slots.dataBus } : {}),
      settingsSchema: input.slots?.settingsSchema ?? [],
      ...(input.slots?.quickPrompts && input.slots.quickPrompts.length > 0
        ? { quickPrompts: input.slots.quickPrompts }
        : {}),
      ...(input.slots?.aiWritePrompts && input.slots.aiWritePrompts.length > 0
        ? { aiWritePrompts: input.slots.aiWritePrompts }
        : {})
    },
    permissions: input.permissions ?? ['cards:write:self', 'kb:write:self']
  });

  // Validate every card's initialData BEFORE touching disk (zero-pollution guarantee)
  const validatedPayloads: Array<{ card: PackCardDef; payload: AnyMoldPayload }> = [];
  for (let i = 0; i < input.cards.length; i += 1) {
    const rawCard = input.cards[i];
    const cardDef = finalCards[i];
    const payloadInput =
      rawCard.initialData !== undefined
        ? rawCard.initialData
        : buildEmptyMoldPayload(cardDef, pluginManifest.id);
    const dataCheck = validateMoldPayload(cardDef.mold, payloadInput);
    if (!dataCheck.success) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        `Card "${cardDef.id}" initialData failed "${cardDef.mold}" validation: ${dataCheck.error.message}`,
        {
          issues: dataCheck.error.issues,
          correctionHint: `Fix initialData for card "${cardDef.id}" (mold "${cardDef.mold}"). Call workbench_list_catalog({ section: "molds" }) for schema & examplePayload.`
        }
      );
    }
    validatedPayloads.push({ card: cardDef, payload: dataCheck.data });
  }

  return await withSpaceLock(spaceDir, async () => {
    // Recheck inside the lock. Retries must never re-seed existing records,
    // reset user settings, or replace a manifest that failed to load.
    const scan = await listAvailablePluginsWithWarnings(repoRoot, spaceDir);
    const existing = scan.plugins.find(p => p.manifest.id === input.id);
    const blocked = scan.issues.some(i => i.id === input.id ||
      (!i.id && (i.code === 'INVALID_STATE' || i.code === 'INVALID_REGISTRY')));
    if (existing && !blocked && existing.source === 'registered' && existing.pluginDir &&
        existing.manifest.name === input.name &&
        (existing.manifest.slots.workspace?.kind ?? 'molds') === 'molds' && !isRemoteWorkspace &&
        finalCards.every(c => existing.manifest.slots.bentoCards.some(old =>
          old.id === c.id && old.dataFile === c.dataFile && old.mold === c.mold))) {
      const layoutFile = resolveSafeChild(spaceDir, 'layout.json');
      const layout = (await pathExists(layoutFile))
        ? LayoutSchema.parse(JSON.parse(await fs.readFile(layoutFile, 'utf-8'))) : undefined;
      return {
        ok: true, packId: input.id, pluginId: input.id, enabled: existing.enabled,
        manifest: pluginToPackManifest(existing.manifest, existing.source),
        pluginManifest: existing.manifest,
        manifestPath: path.join('plugins', input.id, 'plugin.json'),
        dataFiles: [], autoPlaced: false, placedBentoCards: [], layout, reusedExisting: true
      };
    }
    if (existing || blocked) {
      throw new SpaceOperationError('PACK_ID_CONFLICT', '存在同名插件或异常配置，已保留原文件。请先检查插件管理。', { statusCode: 409 });
    }
    if (options?.beforeInitSpace) {
      await options.beforeInitSpace();
    }
    await ensureMinimalSpace(repoRoot, spaceDir, {
      seedDefaults: true,
      seedMode: options?.seedMode ?? (isCleanStartSpace(spaceDir) ? 'empty' : 'defaults')
    });

    await writeUserPluginManifest(spaceDir, pluginManifest);
    const shouldEnable = input.enableImmediately !== false;
    const { statesFile } = await readPluginStatesFile(spaceDir);
    await writePluginStatesFile(spaceDir, {
      ...statesFile.states,
      [pluginManifest.id]: {
        ...(statesFile.states[pluginManifest.id] ?? {}),
        enabled: shouldEnable,
        updatedAt: new Date().toISOString()
      }
    });

    const writtenDataFiles: string[] = [];
    for (const { card, payload } of validatedPayloads) {
      const dataPath = resolveSafeChild(
        spaceDir,
        'data',
        pluginManifest.id,
        card.dataFile
      );
      if (await pathExists(dataPath)) continue;
      await writeCardDataFile(dataPath, card, payload);
      writtenDataFiles.push(path.join('data', pluginManifest.id, card.dataFile));
    }

    let layout: Layout | undefined;
    let placedBentoCards: BentoCardPlacement[] = [];
    const shouldAutoPlace =
      shouldEnable && input.autoPlaceOnBento !== false && normalizedPackManifest !== null;

    if (shouldEnable && normalizedPackManifest) {
      const layoutPath = resolveSafeChild(spaceDir, 'layout.json');
      const existingRaw = await fs.readFile(layoutPath, 'utf-8');
      const existingLayout = LayoutSchema.parse(JSON.parse(existingRaw));

      if (shouldAutoPlace) {
        const planned = planCustomPackBentoPlacements(
          existingLayout.bentoCards,
          normalizedPackManifest,
          { fallbackFirstCard: true }
        );
        placedBentoCards = planned.addedPlacements;
        const updated = await applyLayoutUpdate(repoRoot, spaceDir, {
          enablePacks: [pluginManifest.id],
          bentoCards: planned.nextBentoCards
        });
        layout = updated.layout;
      } else {
        const validCardIds = new Set(normalizedPackManifest.cards.map((c) => c.id));
        const prunedBentoCards = existingLayout.bentoCards.filter(
          (c) => c.packId !== pluginManifest.id || validCardIds.has(c.cardId)
        );
        const updated = await applyLayoutUpdate(repoRoot, spaceDir, {
          enablePacks: [pluginManifest.id],
          bentoCards: prunedBentoCards
        });
        layout = updated.layout;
      }
    }

    return {
      ok: true,
      packId: pluginManifest.id,
      pluginId: pluginManifest.id,
      manifest: normalizedPackManifest,
      pluginManifest,
      manifestPath: path.join('plugins', pluginManifest.id, 'plugin.json'),
      dataFiles: writtenDataFiles,
      enabled: shouldEnable,
      autoPlaced: shouldAutoPlace && placedBentoCards.length > 0,
      placedBentoCards,
      ...(layout ? { layout } : {})
    };
  });
}

export interface CatalogResponse {
  molds?: readonly MoldCatalogEntry[];
  packs?: Array<{
    id: string;
    name: string;
    category: PackManifest['category'];
    source: PackSource;
    icon: string;
    iconAsset?: string;
    accentToken: z.infer<typeof AccentTokenSchema>;
    description: string;
    aesthetic?: PackAesthetic;
    crossPackLinks: PackManifest['crossPackLinks'];
    cards: Array<{
      id: string;
      title: string;
      subtitle?: string;
      eyebrow?: string;
      tone?: CardTone;
      mold: PackCardDef['mold'];
      dataFile: string;
      defaultSize: CardSize;
      homeFeatured: boolean;
    }>;
  }>;
  plugins?: Array<{
    id: string;
    schemaVersion: string;
    name: string;
    version: string;
    category: PluginCategory;
    source: PluginSource;
    enabled: boolean;
    editable: boolean;
    icon: string;
    iconAsset?: string;
    accentToken: z.infer<typeof AccentTokenSchema>;
    description: string;
    connectorRefs: string[];
    slots: {
      nav: z.infer<typeof PluginNavSlotSchema>;
      navLabel?: string;
      navOrder: number;
      workspaceKind: PluginWorkspaceConfig['kind'];
      externalUrl?: string;
      cardCount: number;
      kbEnabled: boolean;
      dataBus?: PluginDataBusSlot;
      settingsSchema: PluginSettingField[];
    };
  }>;
  themes?: Array<{
    id: string;
    name: string;
    description: string;
    author: string;
    source: ThemeSource;
    stylesheetUrl: string;
    controls: ThemeManifest['dimensions']['controls'];
  }>;
}

export async function listCatalog(
  repoRoot: string,
  spaceDir?: string,
  section: 'all' | 'molds' | 'packs' | 'plugins' | 'themes' = 'all'
): Promise<CatalogResponse> {
  const result: CatalogResponse = {};

  if (section === 'all' || section === 'molds') {
    result.molds = MOLD_CATALOG;
  }

  if (section === 'all' || section === 'packs') {
    const packs = await listAvailablePacks(repoRoot, spaceDir);
    result.packs = packs.map((p) => ({
      id: p.manifest.id,
      name: p.manifest.name,
      category: p.manifest.category,
      source: p.source,
      icon: p.manifest.icon,
      ...(p.manifest.iconAsset ? { iconAsset: p.manifest.iconAsset } : {}),
      accentToken: p.manifest.accentToken,
      description: p.manifest.description,
      ...(p.manifest.aesthetic ? { aesthetic: p.manifest.aesthetic } : {}),
      crossPackLinks: p.manifest.crossPackLinks,
      cards: p.manifest.cards.map((c) => ({
        id: c.id,
        title: c.title,
        ...(c.subtitle ? { subtitle: c.subtitle } : {}),
        ...(c.eyebrow ? { eyebrow: c.eyebrow } : {}),
        ...(c.tone ? { tone: c.tone } : {}),
        mold: c.mold,
        dataFile: c.dataFile,
        defaultSize: c.defaultSize,
        homeFeatured: c.homeFeatured
      }))
    }));
  }

  if (section === 'all' || section === 'plugins') {
    const { plugins } = await listAvailablePluginsWithWarnings(repoRoot, spaceDir);
    result.plugins = plugins.map((p) => {
      const ws = p.manifest.slots.workspace;
      return {
        id: p.manifest.id,
        schemaVersion: p.manifest.schemaVersion,
        name: p.manifest.name,
        version: p.manifest.version,
        category: resolvePluginCategory(p.manifest, p.source),
        source: p.source,
        enabled: p.enabled,
        editable: p.source === 'registered',
        icon: p.manifest.icon,
        ...(p.manifest.iconAsset ? { iconAsset: p.manifest.iconAsset } : {}),
        accentToken: p.manifest.accentToken,
        description: p.manifest.description,
        connectorRefs: p.manifest.connectorRefs,
        slots: {
          nav: p.state.navOverride ?? p.manifest.slots.nav,
          ...(p.manifest.slots.navLabel ? { navLabel: p.manifest.slots.navLabel } : {}),
          navOrder: p.manifest.slots.navOrder,
          workspaceKind: ws?.kind ?? 'molds',
          ...(ws?.kind === 'remote-url' && ws.url ? { externalUrl: ws.url } : {}),
          cardCount: p.manifest.slots.bentoCards.length,
          kbEnabled: p.manifest.slots.kb?.enabled !== false,
          ...(p.manifest.slots.dataBus ? { dataBus: p.manifest.slots.dataBus } : {}),
          settingsSchema: p.manifest.slots.settingsSchema
        }
      };
    });
  }

  if (section === 'all' || section === 'themes') {
    const themes = await listAvailableThemes(repoRoot);
    result.themes = themes.map((t) => ({
      id: t.manifest.id,
      name: t.manifest.name,
      description: t.manifest.description,
      author: t.manifest.author,
      source: t.source,
      stylesheetUrl: t.stylesheetUrl,
      controls: t.manifest.dimensions.controls
    }));
  }

  return result;
}
