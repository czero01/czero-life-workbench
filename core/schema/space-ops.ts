import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { AccentTokenSchema, safeIdSchema } from './ids.js';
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
  validateMoldPayload
} from './molds.js';
import { type PackCardDef, type PackManifest, PackManifestSchema } from './pack.js';
import {
  atomicWriteFile,
  atomicWriteJson,
  resolveSafeChild,
  withSpaceLock
} from './paths.js';
import { type Profile, ProfileSchema } from './profile.js';
import { type ThemeManifest, ThemeManifestSchema } from './theme.js';
import { CURRENT_SCHEMA_VERSION } from './version.js';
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

async function scanPackDirectories(
  baseDir: string,
  options: { skipNames?: Set<string>; forceSource?: PackSource }
): Promise<{ packs: PackLookupResult[]; warnings: string[] }> {
  const packs: PackLookupResult[] = [];
  const warnings: string[] = [];

  if (!(await pathExists(baseDir))) {
    return { packs, warnings };
  }

  const entries = await fs.readdir(baseDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (options.skipNames?.has(entry.name)) continue;

    const dirIdCheck = safeIdSchema.safeParse(entry.name);
    if (!dirIdCheck.success) continue;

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
      const source: PackSource =
        options.forceSource ??
        (parsed.data.category === 'core' ? 'core' : 'official');
      packs.push({
        manifest: parsed.data,
        source,
        packDir,
        manifestPath
      });
    } catch (err) {
      warnings.push(
        `Failed to load pack manifest ${manifestPath}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  return { packs, warnings };
}

export async function listAvailablePacksWithWarnings(
  repoRoot: string,
  spaceDir?: string
): Promise<{ packs: PackLookupResult[]; warnings: string[] }> {
  const packsById = new Map<string, PackLookupResult>();
  const warnings: string[] = [];

  const officialResult = await scanPackDirectories(path.join(repoRoot, 'packs'), {
    skipNames: new Set(['installed'])
  });
  for (const item of officialResult.packs) {
    packsById.set(item.manifest.id, item);
  }
  warnings.push(...officialResult.warnings);

  const installedResult = await scanPackDirectories(
    path.join(repoRoot, 'packs', 'installed'),
    { forceSource: 'installed' }
  );
  for (const item of installedResult.packs) {
    if (!packsById.has(item.manifest.id)) {
      packsById.set(item.manifest.id, item);
    }
  }
  warnings.push(...installedResult.warnings);

  if (spaceDir) {
    const customDir = path.join(spaceDir, 'custom-packs');
    if (await pathExists(customDir)) {
      const entries = await fs.readdir(customDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const manifestPath = resolveSafeChild(customDir, entry.name);
        try {
          const raw = await fs.readFile(manifestPath, 'utf-8');
          const parsed = PackManifestSchema.safeParse(JSON.parse(raw));
          if (!parsed.success) {
            warnings.push(
              `Invalid custom pack ${manifestPath}: ${parsed.error.issues
                .map((i) => `${i.path.join('.')}: ${i.message}`)
                .join('; ')}`
            );
            continue;
          }
          packsById.set(parsed.data.id, {
            manifest: parsed.data,
            source: 'custom',
            packDir: null,
            manifestPath
          });
        } catch (err) {
          warnings.push(
            `Failed to load custom pack ${manifestPath}: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
    }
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

  const candidates: Array<{
    manifestPath: string;
    packDir: string | null;
    forceSource?: PackSource;
  }> = [
    {
      manifestPath: resolveSafeChild(repoRoot, 'packs', packId, 'manifest.json'),
      packDir: resolveSafeChild(repoRoot, 'packs', packId)
    },
    {
      manifestPath: resolveSafeChild(
        repoRoot,
        'packs',
        'installed',
        packId,
        'manifest.json'
      ),
      packDir: resolveSafeChild(repoRoot, 'packs', 'installed', packId),
      forceSource: 'installed'
    }
  ];

  if (spaceDir) {
    candidates.push({
      manifestPath: resolveSafeChild(spaceDir, 'custom-packs', `${packId}.json`),
      packDir: null,
      forceSource: 'custom'
    });
  }

  for (const candidate of candidates) {
    if (!(await pathExists(candidate.manifestPath))) continue;
    try {
      const raw = await fs.readFile(candidate.manifestPath, 'utf-8');
      const parsed = PackManifestSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) continue;
      const source: PackSource =
        candidate.forceSource ??
        (parsed.data.category === 'core' ? 'core' : 'official');
      return {
        manifest: parsed.data,
        source,
        packDir: candidate.packDir,
        manifestPath: candidate.manifestPath
      };
    } catch {
      continue;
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
    path.join(repoRoot, 'themes', 'installed'),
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
      dir: resolveSafeChild(repoRoot, 'themes', 'installed', themeId),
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

      const defaultGroupLabel = matches('core-focus', 'today-top3')
        ? '今日待办'
        : matches('core-jarvis', 'cross-source-actions')
          ? '跟进事项'
          : matches('core-inbox', 'pending-triage')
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
      if (matches('core-jarvis', 'kb-pulse')) {
        return {
          title: card.title,
          metricName: '每日新增文档',
          unit: '篇',
          chartType: 'bar',
          points: []
        };
      }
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

const DEFAULT_CORE_PACKS = ['core-focus', 'core-inbox', 'core-review'] as const;

export function createMinimalProfile(overrides?: Partial<Profile>): Profile {
  const nickname = overrides?.nickname?.trim() || '工作台主人';
  return ProfileSchema.parse({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    nickname,
    greeting:
      overrides?.greeting !== undefined ? overrides.greeting : `你好，${nickname}`,
    todayInsight: overrides?.todayInsight ?? '',
    bio: overrides?.bio ?? '',
    lifeTags: overrides?.lifeTags ?? [],
    preferences: overrides?.preferences,
    crossPackConstraints: overrides?.crossPackConstraints,
    ...(overrides?.onboarding !== undefined
      ? { onboarding: overrides.onboarding }
      : {}),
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
  if (enabledPacksInput && enabledPacksInput.length > 0) {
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
  options?: { seedDefaults?: boolean; seedMode?: PackSeedMode }
): Promise<{ created: boolean; profile: Profile; layout: Layout }> {
  return withSpaceLock(spaceDir, async () => {
    await fs.mkdir(spaceDir, { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'custom-packs'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'data'), { recursive: true });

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
      profile = createMinimalProfile();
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

export const LayoutUpdateInputSchema = z.object({
  activeTheme: safeIdSchema.optional(),
  colorMode: ColorModeSchema.optional(),
  enabledPacks: z.array(safeIdSchema).min(1).optional(),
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
  profilePatch: z
    .object({
      nickname: z.string().min(1).max(40).optional(),
      greeting: z.string().max(120).optional(),
      todayInsight: z.string().max(200).optional(),
      bio: z.string().max(300).optional(),
      lifeTags: z.array(z.string().min(1).max(24)).max(12).optional(),
      crossPackConstraints: z.record(z.string(), z.unknown()).optional(),
      onboarding: z
        .object({
          completed: z.boolean().optional(),
          cleanStartApplied: z.boolean().optional(),
          completedSteps: z.array(z.string().max(64)).optional(),
          dismissedAt: z.string().nullable().optional()
        })
        .optional()
    })
    .optional()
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
          'Check activeTheme, colorMode, enabledPacks (non-empty safeIds), bentoCards, or profilePatch fields.'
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

    if (nextEnabledPacks.length === 0) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        'At least 1 pack must remain in enabledPacks.',
        {
          statusCode: 400,
          correctionHint: 'Keep at least one pack enabled (e.g. "core-focus").'
        }
      );
    }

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
        const available = await listAvailablePacks(repoRoot, spaceDir);
        throw new SpaceOperationError(
          'UNKNOWN_PACK',
          `Pack "${packId}" was not found in packs/, packs/installed/, or custom-packs/.`,
          {
            statusCode: 404,
            correctionHint: `Available packs: ${
              available.map((p) => p.manifest.id).join(', ') || '(none)'
            }`
          }
        );
      }
      packMap.set(packId, lookup);
    }

    const assertCardExists = (packId: string, cardId: string): void => {
      const pack = packMap.get(packId);
      if (!pack || !pack.manifest.cards.some((c) => c.id === cardId)) {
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
        assertCardExists(card.packId, card.cardId);
        const key = `${card.packId}:${card.cardId}`;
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
    } else {
      const enabledSet = new Set(nextEnabledPacks);
      nextBentoCards = existingLayout.bentoCards
        .filter((c) => enabledSet.has(c.packId))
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
      }
    }

    const nextOverrides: Record<string, PackOverride> = {
      ...existingLayout.packOverrides,
      ...(update.packOverrides ?? {})
    };

    const now = new Date().toISOString();
    const nextLayout = LayoutSchema.parse({
      ...existingLayout,
      schemaVersion: CURRENT_SCHEMA_VERSION,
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
          ...(patchOnb.completedSteps !== undefined
            ? { completedSteps: deduplicateStrings(patchOnb.completedSteps) }
            : {})
        };
        if (patchOnb.dismissedAt === null) {
          delete nextOnb.dismissedAt;
        } else if (patchOnb.dismissedAt !== undefined) {
          nextOnb.dismissedAt = patchOnb.dismissedAt;
        }
        mergedOnboarding = nextOnb as Profile['onboarding'];
      }

      const profileCandidate = {
        ...existingProfile,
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

    return {
      layout: nextLayout,
      profile: nextProfile,
      seededFiles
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
    accentToken: z.infer<typeof AccentTokenSchema>;
    description: string;
    crossPackLinks: PackManifest['crossPackLinks'];
    cards: Array<{
      id: string;
      title: string;
      mold: PackCardDef['mold'];
      dataFile: string;
      defaultSize: CardSize;
      homeFeatured: boolean;
    }>;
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
  section: 'all' | 'molds' | 'packs' | 'themes' = 'all'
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
      accentToken: p.manifest.accentToken,
      description: p.manifest.description,
      crossPackLinks: p.manifest.crossPackLinks,
      cards: p.manifest.cards.map((c) => ({
        id: c.id,
        title: c.title,
        mold: c.mold,
        dataFile: c.dataFile,
        defaultSize: c.defaultSize,
        homeFeatured: c.homeFeatured
      }))
    }));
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
