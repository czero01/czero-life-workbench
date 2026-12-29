import { studioLayout } from '../schema/appearance.js';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  type ConnectorManager,
  createConnectorManager
} from '../connectors/index.js';
import {
  ChunkRangeSchema,
  KbSearchQuerySchema,
  type KbStats,
  type KnowledgeBase,
  assertSafeKbId,
  createKnowledgeBase
} from '../kb/index.js';
import {
  AccentTokenSchema,
  type AnyMoldPayload,
  CardSizeSchema,
  ChecklistGroupSchema,
  ChecklistItemSchema,
  type ChecklistPayload,
  CountdownEventSchema,
  CrossPackLinkSchema,
  GalleryItemSchema,
  HeatmapEntrySchema,
  type HeatmapStreakPayload,
  type Layout,
  LayoutSchema,
  type MarkdownNotePayload,
  MetricPointSchema,
  type MetricTrendPayload,
  MoldIdSchema,
  type PackCardDef,
  type PackManifest,
  PackManifestSchema,
  type Profile,
  ProfileSchema,
  type ProgressRingPayload,
  type RecipeStepsPayload,
  type ResolvedPack,
  SUPPORTED_MOLD_SCHEMA,
  SpaceOperationError,
  applyLayoutUpdate,
  atomicWriteJson,
  buildCrossPackSynergyHints,
  buildDefaultMoldPayload,
  buildEmptyMoldPayload,
  ensureMinimalSpace,
  isCleanStartSpace,
  listAvailablePacks,
  listCatalog,
  readCardDataFile,
  resolvePackManifest,
  resolveRepoRoot,
  resolveSafeChild,
  resolveSpaceDir,
  resolveThemeManifest,
  safeFileNameSchema,
  safeIdSchema,
  validateMoldPayload,
  withSpaceLock,
  writeCardDataFile,
  type CatalogResponse,
  type CountdownAlertPayload,
  type GalleryShelfPayload
} from '../schema/index.js';

export type ChecklistGroup = z.infer<typeof ChecklistGroupSchema>;
export type ChecklistItem = z.infer<typeof ChecklistItemSchema>;

export const GetContextInputSchema = z.object({
  includeCards: z.boolean().optional(),
  packIds: z.array(safeIdSchema).optional()
});

export const UpsertDataInputSchema = z.object({
  packId: safeIdSchema,
  cardId: safeIdSchema,
  operation: z.enum(['replace', 'append', 'merge', 'toggle']).default('replace'),
  payload: z.unknown()
});

export const CreateCustomPackCardInputSchema = z.object({
  id: safeIdSchema,
  title: z.string().min(1).max(60),
  subtitle: z.string().max(120).optional(),
  mold: MoldIdSchema,
  dataFile: safeFileNameSchema.optional(),
  defaultSize: CardSizeSchema.default('1x1'),
  homeFeatured: z.boolean().default(false),
  description: z.string().max(200).optional(),
  initialData: z.unknown()
});

export const CreateCustomPackInputSchema = z.object({
  id: safeIdSchema,
  name: z.string().min(1).max(50),
  icon: z.string().min(1).max(16),
  accentToken: AccentTokenSchema.default('coral'),
  description: z.string().min(1).max(240),
  crossPackLinks: z.array(CrossPackLinkSchema).default([]),
  cards: z.array(CreateCustomPackCardInputSchema).min(1).max(12),
  enableImmediately: z.boolean().default(true)
});

export const ListCatalogInputSchema = z.object({
  section: z.enum(['all', 'molds', 'packs', 'themes', 'connectors']).default('all')
});

export const KbSearchToolInputSchema = KbSearchQuerySchema;

export const KbGetDocInputSchema = z.object({
  docId: safeIdSchema,
  chunkRange: ChunkRangeSchema.optional(),
  includeContent: z.boolean().default(true)
});

export const ConnectorStatusInputSchema = z.object({
  connectorId: safeIdSchema.optional()
});

export const ConnectorSyncInputSchema = z.object({
  connectorId: safeIdSchema,
  mode: z.enum(['incremental', 'full']).default('incremental')
});

export interface McpStoreContext {
  repoRoot: string;
  spaceDir: string;
  getKnowledgeBase?: () => KnowledgeBase;
  getConnectorManager?: () => ConnectorManager;
  close?: () => void;
}

export function createMcpStoreContext(options?: {
  spaceDir?: string;
  repoRoot?: string;
}): McpStoreContext {
  const repoRoot = options?.repoRoot
    ? path.resolve(options.repoRoot)
    : resolveRepoRoot(import.meta.url);
  const spaceDir = resolveSpaceDir(options?.spaceDir, repoRoot);

  let kbInstance: KnowledgeBase | null = null;
  let connectorManagerInstance: ConnectorManager | null = null;

  return {
    repoRoot,
    spaceDir,
    getKnowledgeBase() {
      if (!kbInstance) {
        kbInstance = createKnowledgeBase(spaceDir);
      }
      return kbInstance;
    },
    getConnectorManager() {
      if (!connectorManagerInstance) {
        connectorManagerInstance = createConnectorManager(spaceDir, repoRoot);
      }
      return connectorManagerInstance;
    },
    close() {
      if (kbInstance) {
        try {
          kbInstance.close();
        } finally {
          kbInstance = null;
        }
      }
    }
  };
}

export function emptyKbStats(): KbStats {
  return {
    totalDocuments: 0,
    totalChunks: 0,
    indexSizeBytes: 0,
    lastSyncedAt: null,
    lastOccurredAt: null,
    byConnector: [],
    bySourceType: []
  };
}

async function withContextKb<T>(
  ctx: McpStoreContext,
  fn: (kb: KnowledgeBase) => Promise<T>
): Promise<T> {
  if (ctx.getKnowledgeBase) {
    return fn(ctx.getKnowledgeBase());
  }
  const ephemeral = createKnowledgeBase(ctx.spaceDir);
  try {
    return await fn(ephemeral);
  } finally {
    ephemeral.close();
  }
}

function getContextConnectorManager(ctx: McpStoreContext): ConnectorManager {
  if (ctx.getConnectorManager) {
    return ctx.getConnectorManager();
  }
  return createConnectorManager(ctx.spaceDir, ctx.repoRoot);
}

export async function readKbStatsZeroPollution(kb: KnowledgeBase): Promise<KbStats> {
  if (!fsSync.existsSync(kb.dbPath)) {
    return emptyKbStats();
  }
  return kb.getStats();
}

export function isSpaceInitialized(spaceDir: string): boolean {
  return (
    fsSync.existsSync(path.join(spaceDir, 'profile.json')) &&
    fsSync.existsSync(path.join(spaceDir, 'layout.json'))
  );
}

function summarizeCardPayload(card: PackCardDef, payload: AnyMoldPayload | null): Record<string, unknown> {
  if (!payload) {
    return { status: 'missing' };
  }
  switch (card.mold) {
    case 'checklist-card': {
      const p = payload as ChecklistPayload;
      const items = p.groups.flatMap((g) => g.items);
      const completed = items.filter((i) => i.checked).length;
      return {
        groupsCount: p.groups.length,
        totalItems: items.length,
        completedItems: completed,
        pendingItems: items.slice(0, 5).map((i) => ({ id: i.id, text: i.text, checked: i.checked }))
      };
    }
    case 'heatmap-streak': {
      const p = payload as HeatmapStreakPayload;
      return {
        unitLabel: p.unitLabel,
        currentStreak: p.currentStreak,
        bestStreak: p.bestStreak ?? null,
        entriesCount: p.entries.length,
        latestEntry: p.entries[p.entries.length - 1] ?? null
      };
    }
    case 'progress-ring': {
      const p = payload as ProgressRingPayload;
      const percent = Math.round((p.current / p.target) * 100);
      return {
        label: p.label,
        current: p.current,
        target: p.target,
        unit: p.unit,
        percent
      };
    }
    case 'recipe-steps': {
      const p = payload as RecipeStepsPayload;
      return {
        title: p.title ?? card.title,
        prepTimeMinutes: p.prepTimeMinutes,
        calories: p.calories ?? null,
        ingredientsCount: p.ingredients.length,
        stepsCount: p.steps.length,
        tags: p.tags
      };
    }
    case 'metric-trend': {
      const p = payload as MetricTrendPayload;
      return {
        metricName: p.metricName,
        unit: p.unit,
        pointsCount: p.points.length,
        latestPoint: p.points[p.points.length - 1] ?? null,
        targetValue: p.targetValue ?? null
      };
    }
    case 'gallery-shelf': {
      const p = payload as GalleryShelfPayload;
      return {
        itemsCount: p.items.length,
        recentItems: p.items.slice(0, 4).map((i) => ({ id: i.id, title: i.title, status: i.status }))
      };
    }
    case 'countdown-alert': {
      const p = payload as CountdownAlertPayload;
      return {
        eventsCount: p.events.length,
        events: p.events.slice(0, 4).map((e) => ({
          id: e.id,
          label: e.label,
          targetDate: e.targetDate,
          severity: e.severity
        }))
      };
    }
    case 'markdown-note': {
      const p = payload as MarkdownNotePayload;
      const preview = p.content.length > 140 ? `${p.content.slice(0, 140)}...` : p.content;
      return {
        title: p.title ?? card.title,
        tags: p.tags,
        mood: p.mood ?? null,
        contentLength: p.content.length,
        preview
      };
    }
  }
}

function deduplicate(items: readonly string[]): string[] {
  return Array.from(new Set(items));
}

export async function getWorkbenchContext(
  ctx: McpStoreContext,
  rawInput: unknown
): Promise<Record<string, unknown>> {
  const parsedInput = GetContextInputSchema.safeParse(rawInput ?? {});
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint: 'Provide optional { includeCards?: boolean, packIds?: string[] } with valid safeIds.'
    });
  }
  const input = parsedInput.data;

  const connectorManager = getContextConnectorManager(ctx);
  const [kbStats, connectorHealthSummary] = await Promise.all([
    withContextKb(ctx, (kb) => readKbStatsZeroPollution(kb)),
    connectorManager.getHealthSummary()
  ]);

  if (!isSpaceInitialized(ctx.spaceDir)) {
    return {
      initialized: false,
      spaceDir: ctx.spaceDir,
      profile: null,
      layout: null,
      activeTheme: null,
      enabledPacks: [],
      crossPackSynergyHints: [],
      kbStats,
      connectorHealthSummary,
      hint: 'Space is not initialized yet. Call workbench_manage_layout or workbench_create_custom_pack to initialize automatically, or run "npm run init:space".'
    };
  }

  const profileRaw = await fs.readFile(resolveSafeChild(ctx.spaceDir, 'profile.json'), 'utf-8');
  const layoutRaw = await fs.readFile(resolveSafeChild(ctx.spaceDir, 'layout.json'), 'utf-8');
  const profile: Profile = ProfileSchema.parse(JSON.parse(profileRaw));
  const layout: Layout = studioLayout(LayoutSchema.parse(JSON.parse(layoutRaw)));

  const targetPackIds =
    input.packIds && input.packIds.length > 0
      ? deduplicate(input.packIds)
      : deduplicate(layout.enabledPacks);

  const warnings: string[] = [];
  const resolvedPacksForSynergy: ResolvedPack[] = [];
  const packContexts: Array<Record<string, unknown>> = [];

  const allPackIdsToReadForSynergy = deduplicate([...layout.enabledPacks, ...targetPackIds]);
  const packLookupCache = new Map<string, ResolvedPack>();

  for (const packId of allPackIdsToReadForSynergy) {
    const lookup = await resolvePackManifest(ctx.repoRoot, ctx.spaceDir, packId);
    if (!lookup) {
      warnings.push(`Pack "${packId}" was not found.`);
      continue;
    }

    const cards: ResolvedPack['cards'] = [];
    for (const card of lookup.manifest.cards) {
      const cardPath = resolveSafeChild(ctx.spaceDir, 'data', packId, card.dataFile);
      let data: AnyMoldPayload | null = null;
      let error: string | undefined;
      if (fsSync.existsSync(cardPath)) {
        try {
          data = await readCardDataFile(cardPath, card);
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
          warnings.push(`Card "${packId}/${card.id}": ${error}`);
        }
      }
      cards.push({
        id: card.id,
        title: card.title,
        subtitle: card.subtitle,
        mold: card.mold,
        dataFile: card.dataFile,
        defaultSize: card.defaultSize,
        homeFeatured: card.homeFeatured,
        description: card.description,
        data,
        ...(error ? { error } : {})
      });
    }

    const override = layout.packOverrides[packId];
    const resolvedPack: ResolvedPack = {
      manifest: lookup.manifest,
      source: lookup.source,
      customTitle: override?.customTitle,
      accentOverride: override?.accentOverride,
      cards
    };
    packLookupCache.set(packId, resolvedPack);
    if (layout.enabledPacks.includes(packId)) {
      resolvedPacksForSynergy.push(resolvedPack);
    }
  }

  for (const packId of targetPackIds) {
    const resolved = packLookupCache.get(packId);
    if (!resolved) continue;
    packContexts.push({
      id: resolved.manifest.id,
      name: resolved.customTitle ?? resolved.manifest.name,
      category: resolved.manifest.category,
      source: resolved.source,
      icon: resolved.manifest.icon,
      accentToken: resolved.accentOverride ?? resolved.manifest.accentToken,
      description: resolved.manifest.description,
      crossPackLinks: resolved.manifest.crossPackLinks,
      cards: resolved.cards.map((card) => ({
        id: card.id,
        title: card.title,
        mold: card.mold,
        dataFile: card.dataFile,
        summary: summarizeCardPayload(card, card.data),
        ...(input.includeCards ? { data: card.data } : {}),
        ...(card.error ? { error: card.error } : {})
      }))
    });
  }

  const themeLookup = await resolveThemeManifest(ctx.repoRoot, layout.activeTheme);
  const crossPackSynergyHints = buildCrossPackSynergyHints(
    profile,
    layout.enabledPacks,
    resolvedPacksForSynergy
  );

  return {
    initialized: true,
    spaceDir: ctx.spaceDir,
    profile,
    layout: {
      activeTheme: layout.activeTheme,
      activeThemeName: themeLookup?.manifest.name ?? null,
      colorMode: layout.colorMode,
      enabledPacks: layout.enabledPacks,
      bentoCards: layout.bentoCards
    },
    enabledPacks: packContexts,
    crossPackSynergyHints,
    kbStats,
    connectorHealthSummary,
    warnings
  };
}

function upsertItemsByKey<T>(
  existing: readonly T[],
  incoming: readonly T[],
  getKey: (item: T) => string
): T[] {
  const result = [...existing];
  const indexByKey = new Map<string, number>();
  result.forEach((item, idx) => indexByKey.set(getKey(item), idx));

  for (const item of incoming) {
    const key = getKey(item);
    const idx = indexByKey.get(key);
    if (idx !== undefined) {
      result[idx] = item;
    } else {
      indexByKey.set(key, result.length);
      result.push(item);
    }
  }
  return result;
}

const ChecklistAppendSchema = z
  .object({
    groupId: safeIdSchema.optional(),
    groupLabel: z.string().min(1).max(60).optional(),
    items: z.array(ChecklistItemSchema).optional(),
    groups: z.array(ChecklistGroupSchema).optional()
  })
  .refine(
    (v) => (v.items && v.items.length > 0) || (v.groups && v.groups.length > 0),
    'Checklist append requires non-empty "items" or "groups".'
  );

const HeatmapAppendSchema = z
  .object({
    entries: z.array(HeatmapEntrySchema).optional(),
    currentStreak: z.number().int().min(0).optional(),
    bestStreak: z.number().int().min(0).optional(),
    targetPerDay: z.number().positive().optional()
  })
  .refine(
    (v) =>
      (v.entries && v.entries.length > 0) ||
      v.currentStreak !== undefined ||
      v.bestStreak !== undefined,
    'Heatmap append requires non-empty "entries" or updated streak counters.'
  );

const MetricTrendAppendSchema = z.object({
  points: z.array(MetricPointSchema).min(1)
});

const GalleryShelfAppendSchema = z.object({
  items: z.array(GalleryItemSchema).min(1)
});

const CountdownAlertAppendSchema = z.object({
  events: z.array(CountdownEventSchema).min(1)
});

const MarkdownNoteAppendSchema = z.object({
  content: z.string().min(1).max(16000),
  tags: z.array(z.string().max(30)).optional(),
  title: z.string().max(80).optional(),
  mood: z.string().max(40).optional(),
  pinnedQuote: z.string().max(240).optional()
});

const ChecklistToggleSchema = z.object({
  itemId: safeIdSchema,
  checked: z.boolean().optional()
});

async function loadExistingPayloadReadOnly(
  targetPath: string,
  packDir: string | null,
  card: PackCardDef,
  options?: { cleanStart?: boolean; fallbackPath?: string }
): Promise<AnyMoldPayload> {
  if (fsSync.existsSync(targetPath)) {
    return await readCardDataFile(targetPath, card);
  }
  if (options?.cleanStart) {
    return buildEmptyMoldPayload(card);
  }
  if (options?.fallbackPath && fsSync.existsSync(options.fallbackPath)) {
    try {
      return await readCardDataFile(options.fallbackPath, card);
    } catch {
      // fall through to pack default
    }
  }
  if (packDir) {
    const defaultPath = resolveSafeChild(packDir, 'defaults', card.dataFile);
    if (fsSync.existsSync(defaultPath)) {
      try {
        return await readCardDataFile(defaultPath, card);
      } catch {
        // fall through to built-in default
      }
    }
  }
  return buildDefaultMoldPayload(card);
}

export interface UpsertCardDataOptions {
  beforeInitSpace?: () => Promise<void>;
  fallbackSpaceDir?: string;
}

export interface UpsertCardDataResult {
  ok: true;
  packId: string;
  cardId: string;
  mold: PackCardDef['mold'];
  dataFile: string;
  data: AnyMoldPayload;
  updatedAt: string;
}

export async function upsertCardData(
  ctx: McpStoreContext,
  rawInput: unknown,
  options?: UpsertCardDataOptions
): Promise<UpsertCardDataResult> {
  const parsedInput = UpsertDataInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint:
        'Provide valid { packId, cardId, operation: "replace" | "append" | "merge" | "toggle", payload } with safe lowercase-hyphen IDs.'
    });
  }

  const { packId, cardId, operation, payload } = parsedInput.data;

  return await withSpaceLock(ctx.spaceDir, async () => {
    const initialized = isSpaceInitialized(ctx.spaceDir);
    const cleanStart = initialized && isCleanStartSpace(ctx.spaceDir);
    const lookupSpaceDir = initialized
      ? ctx.spaceDir
      : options?.fallbackSpaceDir ?? ctx.spaceDir;

    const lookup = await resolvePackManifest(ctx.repoRoot, lookupSpaceDir, packId);
    if (!lookup) {
      const available = await listAvailablePacks(ctx.repoRoot, lookupSpaceDir);
      throw new SpaceOperationError(
        'UNKNOWN_PACK',
        `Pack "${packId}" was not found in packs/, packs/installed/, or custom-packs/.`,
        {
          statusCode: 404,
          correctionHint: `Available packs: ${available.map((p) => p.manifest.id).join(', ') || '(none)'}`
        }
      );
    }

    const card = lookup.manifest.cards.find((c) => c.id === cardId);
    if (!card) {
      throw new SpaceOperationError(
        'UNKNOWN_CARD',
        `Card "${cardId}" does not exist in pack "${packId}".`,
        {
          statusCode: 404,
          correctionHint: `Valid cards in "${packId}": ${lookup.manifest.cards.map((c) => c.id).join(', ')}`
        }
      );
    }

    const targetPath = resolveSafeChild(ctx.spaceDir, 'data', packId, card.dataFile);
    const fallbackPath =
      !initialized && options?.fallbackSpaceDir
        ? resolveSafeChild(options.fallbackSpaceDir, 'data', packId, card.dataFile)
        : undefined;
    const readOptions = { cleanStart, fallbackPath };
    let nextPayload: AnyMoldPayload;

    if (operation === 'replace') {
      const check = validateMoldPayload(card.mold, payload);
      if (!check.success) {
        throw new SpaceOperationError('VALIDATION_ERROR', check.error.message, {
          issues: check.error.issues,
          correctionHint: `Payload must satisfy the "${card.mold}" mold schema. Call workbench_list_catalog({ section: "molds" }) to inspect requiredFields and examplePayload.`
        });
      }
      nextPayload = check.data;
    } else if (operation === 'merge') {
      if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          'Merge payload must be a plain object.',
          {
            correctionHint: `Pass a JSON object containing fields to shallow-merge into the "${card.mold}" payload.`
          }
        );
      }
      const existing = await loadExistingPayloadReadOnly(
        targetPath,
        lookup.packDir,
        card,
        readOptions
      );
      const merged = { ...(existing as Record<string, unknown>), ...(payload as Record<string, unknown>) };
      const check = validateMoldPayload(card.mold, merged);
      if (!check.success) {
        throw new SpaceOperationError('VALIDATION_ERROR', check.error.message, {
          issues: check.error.issues,
          correctionHint: `Merged payload failed "${card.mold}" validation. Check field types and constraints.`
        });
      }
      nextPayload = check.data;
    } else if (operation === 'toggle') {
      if (card.mold !== 'checklist-card') {
        throw new SpaceOperationError(
          'UNSUPPORTED_OPERATION',
          `Operation "toggle" is only supported for "checklist-card" (card "${cardId}" uses mold "${card.mold}").`,
          {
            correctionHint: `Use "replace" or "merge" for "${card.mold}" cards; "toggle" is only valid on "checklist-card".`
          }
        );
      }

      const toggleCheck = ChecklistToggleSchema.safeParse(payload);
      if (!toggleCheck.success) {
        throw new SpaceOperationError('VALIDATION_ERROR', toggleCheck.error.message, {
          issues: toggleCheck.error.issues,
          correctionHint: 'For "toggle", pass { itemId: "<safe-id>", checked?: boolean }.'
        });
      }

      const existing = (await loadExistingPayloadReadOnly(
        targetPath,
        lookup.packDir,
        card,
        readOptions
      )) as ChecklistPayload;

      let found = false;
      const nextGroups = existing.groups.map((group) => ({
        ...group,
        items: group.items.map((item) => {
          if (item.id !== toggleCheck.data.itemId) {
            return item;
          }
          found = true;
          return {
            ...item,
            checked: toggleCheck.data.checked ?? !item.checked
          };
        })
      }));

      if (!found) {
        const validIds = existing.groups.flatMap((g) => g.items.map((i) => i.id));
        throw new SpaceOperationError(
          'UNKNOWN_ITEM',
          `Checklist item "${toggleCheck.data.itemId}" was not found in "${packId}/${cardId}".`,
          {
            statusCode: 404,
            correctionHint: `Available item IDs: ${validIds.join(', ') || '(none)'}`
          }
        );
      }

      const check = validateMoldPayload('checklist-card', { ...existing, groups: nextGroups });
      if (!check.success) {
        throw new SpaceOperationError('VALIDATION_ERROR', check.error.message, {
          issues: check.error.issues,
          correctionHint: 'Updated checklist failed schema validation.'
        });
      }
      nextPayload = check.data;
    } else {
      // operation === 'append'
      if (card.mold === 'progress-ring' || card.mold === 'recipe-steps') {
        throw new SpaceOperationError(
          'UNSUPPORTED_OPERATION',
          `Operation "append" is not supported for mold "${card.mold}".`,
          {
            correctionHint: `Use operation "replace" or "merge" for "${card.mold}" cards instead of "append".`
          }
        );
      }

      const existing = await loadExistingPayloadReadOnly(
        targetPath,
        lookup.packDir,
        card,
        readOptions
      );
      let candidate: unknown;

      switch (card.mold) {
        case 'checklist-card': {
          const parsed = ChecklistAppendSchema.safeParse(payload);
          if (!parsed.success) {
            throw new SpaceOperationError('VALIDATION_ERROR', parsed.error.message, {
              issues: parsed.error.issues,
              correctionHint:
                'For checklist-card "append", provide { groupId?, groupLabel?, items?: ChecklistItem[], groups?: ChecklistGroup[] }.'
            });
          }
          const current = existing as ChecklistPayload;
          let nextGroups: ChecklistGroup[] = current.groups.map((g) => ({
            ...g,
            items: [...g.items]
          }));

          if (parsed.data.groups && parsed.data.groups.length > 0) {
            for (const incomingGroup of parsed.data.groups) {
              const idx = nextGroups.findIndex((g) => g.id === incomingGroup.id);
              if (idx !== -1) {
                nextGroups[idx] = {
                  ...nextGroups[idx],
                  label: incomingGroup.label,
                  items: upsertItemsByKey<ChecklistItem>(
                    nextGroups[idx].items,
                    incomingGroup.items,
                    (i) => i.id
                  )
                };
              } else {
                nextGroups.push(incomingGroup);
              }
            }
          }

          if (parsed.data.items && parsed.data.items.length > 0) {
            const targetGroupId = parsed.data.groupId ?? nextGroups[0]?.id ?? 'default';
            const idx = nextGroups.findIndex((g) => g.id === targetGroupId);
            if (idx !== -1) {
              nextGroups[idx] = {
                ...nextGroups[idx],
                items: upsertItemsByKey<ChecklistItem>(
                  nextGroups[idx].items,
                  parsed.data.items,
                  (i) => i.id
                )
              };
            } else {
              nextGroups.push({
                id: targetGroupId,
                label: parsed.data.groupLabel ?? targetGroupId,
                items: parsed.data.items
              });
            }
          }

          candidate = { ...current, groups: nextGroups };
          break;
        }

        case 'heatmap-streak': {
          const parsed = HeatmapAppendSchema.safeParse(payload);
          if (!parsed.success) {
            throw new SpaceOperationError('VALIDATION_ERROR', parsed.error.message, {
              issues: parsed.error.issues,
              correctionHint:
                'For heatmap-streak "append", provide { entries: [{ date: "YYYY-MM-DD", count, level: 0..4, note? }], currentStreak?, bestStreak? }.'
            });
          }
          const current = existing as HeatmapStreakPayload;
          const nextEntries = parsed.data.entries
            ? upsertItemsByKey(current.entries, parsed.data.entries, (e) => e.date).sort((a, b) =>
                a.date.localeCompare(b.date)
              )
            : current.entries;
          candidate = {
            ...current,
            ...(parsed.data.currentStreak !== undefined
              ? { currentStreak: parsed.data.currentStreak }
              : {}),
            ...(parsed.data.bestStreak !== undefined
              ? { bestStreak: parsed.data.bestStreak }
              : {}),
            ...(parsed.data.targetPerDay !== undefined
              ? { targetPerDay: parsed.data.targetPerDay }
              : {}),
            entries: nextEntries
          };
          break;
        }

        case 'metric-trend': {
          const parsed = MetricTrendAppendSchema.safeParse(payload);
          if (!parsed.success) {
            throw new SpaceOperationError('VALIDATION_ERROR', parsed.error.message, {
              issues: parsed.error.issues,
              correctionHint:
                'For metric-trend "append", provide { points: [{ date, value, note? }] }.'
            });
          }
          const current = existing as MetricTrendPayload;
          candidate = {
            ...current,
            points: upsertItemsByKey(current.points, parsed.data.points, (p) => p.date)
          };
          break;
        }

        case 'gallery-shelf': {
          const parsed = GalleryShelfAppendSchema.safeParse(payload);
          if (!parsed.success) {
            throw new SpaceOperationError('VALIDATION_ERROR', parsed.error.message, {
              issues: parsed.error.issues,
              correctionHint:
                'For gallery-shelf "append", provide { items: [{ id, title, status, ... }] }.'
            });
          }
          const current = existing as GalleryShelfPayload;
          candidate = {
            ...current,
            items: upsertItemsByKey(current.items, parsed.data.items, (i) => i.id)
          };
          break;
        }

        case 'countdown-alert': {
          const parsed = CountdownAlertAppendSchema.safeParse(payload);
          if (!parsed.success) {
            throw new SpaceOperationError('VALIDATION_ERROR', parsed.error.message, {
              issues: parsed.error.issues,
              correctionHint:
                'For countdown-alert "append", provide { events: [{ id, label, targetDate: "YYYY-MM-DD", severity? }] }.'
            });
          }
          const current = existing as CountdownAlertPayload;
          candidate = {
            ...current,
            events: upsertItemsByKey(current.events, parsed.data.events, (e) => e.id)
          };
          break;
        }

        case 'markdown-note': {
          const parsed = MarkdownNoteAppendSchema.safeParse(payload);
          if (!parsed.success) {
            throw new SpaceOperationError('VALIDATION_ERROR', parsed.error.message, {
              issues: parsed.error.issues,
              correctionHint:
                'For markdown-note "append", provide { content: string, tags?: string[], title?, mood?, pinnedQuote? }.'
            });
          }
          const current = existing as MarkdownNotePayload;
          const baseContent = current.content.trim();
          const appendedContent = parsed.data.content.trim();
          const nextContent = baseContent ? `${baseContent}\n\n${appendedContent}` : appendedContent;
          const nextTags = deduplicate([...(current.tags ?? []), ...(parsed.data.tags ?? [])]);
          candidate = {
            ...current,
            ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
            ...(parsed.data.mood !== undefined ? { mood: parsed.data.mood } : {}),
            ...(parsed.data.pinnedQuote !== undefined
              ? { pinnedQuote: parsed.data.pinnedQuote }
              : {}),
            content: nextContent,
            tags: nextTags,
            updatedAt: new Date().toISOString()
          };
          break;
        }
      }

      const check = validateMoldPayload(card.mold, candidate);
      if (!check.success) {
        throw new SpaceOperationError('VALIDATION_ERROR', check.error.message, {
          issues: check.error.issues,
          correctionHint: `Appended payload failed "${card.mold}" schema validation.`
        });
      }
      nextPayload = check.data;
    }

    // All validations succeeded before any disk mutation.
    if (options?.beforeInitSpace) {
      await options.beforeInitSpace();
    }
    await ensureMinimalSpace(ctx.repoRoot, ctx.spaceDir, {
      seedDefaults: true,
      seedMode: isCleanStartSpace(ctx.spaceDir) ? 'empty' : 'defaults'
    });
    await writeCardDataFile(targetPath, card, nextPayload);

    return {
      ok: true,
      packId,
      cardId,
      mold: card.mold,
      dataFile: card.dataFile,
      data: nextPayload,
      updatedAt: new Date().toISOString()
    };
  });
}

export async function manageLayout(
  ctx: McpStoreContext,
  rawInput: unknown
): Promise<Record<string, unknown>> {
  if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
    throw new SpaceOperationError('VALIDATION_ERROR', 'Input must be a JSON object.', {
      correctionHint:
        'Provide layout update fields such as activeTheme, colorMode, enablePacks, disablePacks, bentoCards, updateCard, or profilePatch.'
    });
  }
  const result = await withSpaceLock(ctx.spaceDir, async () =>
    applyLayoutUpdate(ctx.repoRoot, ctx.spaceDir, rawInput as never)
  );
  return {
    ok: true,
    layout: result.layout,
    profile: result.profile,
    seededFiles: result.seededFiles
  };
}

export async function createCustomPack(
  ctx: McpStoreContext,
  rawInput: unknown,
  options?: { beforeInitSpace?: () => Promise<void> }
): Promise<Record<string, unknown>> {
  const parsedInput = CreateCustomPackInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint:
        'Check custom pack id (safeId), name, icon, description, and cards[] (1-12 cards using one of the 8 trusted molds, .md only for markdown-note, and valid initialData).'
    });
  }
  const input = parsedInput.data;

  // Must NOT collide with core/official/installed pack IDs
  const builtInPacks = await listAvailablePacks(ctx.repoRoot);
  if (builtInPacks.some((p) => p.manifest.id === input.id)) {
    throw new SpaceOperationError(
      'PACK_ID_CONFLICT',
      `Custom pack ID "${input.id}" collides with an existing core, official, or installed pack.`,
      {
        statusCode: 409,
        correctionHint: `Choose a unique custom pack ID (e.g. "custom-${input.id}" or "hobby-...") that is not in: ${builtInPacks
          .map((p) => p.manifest.id)
          .join(', ')}`
      }
    );
  }

  // Check duplicate card IDs and duplicate dataFiles
  const seenCardIds = new Set<string>();
  const seenDataFiles = new Set<string>();
  const normalizedCards: PackCardDef[] = [];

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

    normalizedCards.push({
      id: card.id,
      title: card.title,
      ...(card.subtitle !== undefined ? { subtitle: card.subtitle } : {}),
      mold: card.mold,
      dataFile,
      defaultSize: card.defaultSize,
      homeFeatured: card.homeFeatured,
      ...(card.description !== undefined ? { description: card.description } : {})
    });
  }

  // Validate full PackManifestSchema (includes .md restriction to markdown-note)
  const manifestCandidate: PackManifest = {
    schemaVersion: SUPPORTED_MOLD_SCHEMA,
    id: input.id,
    name: input.name,
    category: 'custom',
    icon: input.icon,
    accentToken: input.accentToken,
    description: input.description,
    crossPackLinks: input.crossPackLinks,
    cards: normalizedCards
  };

  const manifestCheck = PackManifestSchema.safeParse(manifestCandidate);
  if (!manifestCheck.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', manifestCheck.error.message, {
      issues: manifestCheck.error.issues,
      correctionHint:
        'Ensure pack manifest conforms to PackManifestSchema and .md dataFiles are only used for "markdown-note" cards.'
    });
  }

  // Validate every card's initialData BEFORE touching disk
  const validatedPayloads: Array<{ card: PackCardDef; payload: AnyMoldPayload }> = [];
  for (let i = 0; i < input.cards.length; i += 1) {
    const rawCard = input.cards[i];
    const cardDef = manifestCheck.data.cards[i];
    const dataCheck = validateMoldPayload(cardDef.mold, rawCard.initialData);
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

  // All validations succeeded — perform serialized atomic writes!
  return await withSpaceLock(ctx.spaceDir, async () => {
    if (options?.beforeInitSpace) {
      await options.beforeInitSpace();
    }
    await ensureMinimalSpace(ctx.repoRoot, ctx.spaceDir, {
      seedDefaults: true,
      seedMode: isCleanStartSpace(ctx.spaceDir) ? 'empty' : 'defaults'
    });

    const manifestPath = resolveSafeChild(
      ctx.spaceDir,
      'custom-packs',
      `${manifestCheck.data.id}.json`
    );
    await atomicWriteJson(manifestPath, manifestCheck.data);

    const writtenDataFiles: string[] = [];
    for (const { card, payload } of validatedPayloads) {
      const dataPath = resolveSafeChild(
        ctx.spaceDir,
        'data',
        manifestCheck.data.id,
        card.dataFile
      );
      await writeCardDataFile(dataPath, card, payload);
      writtenDataFiles.push(path.join('data', manifestCheck.data.id, card.dataFile));
    }

    let layout: Layout | undefined;
    if (input.enableImmediately !== false) {
      const updated = await applyLayoutUpdate(ctx.repoRoot, ctx.spaceDir, {
        enablePacks: [manifestCheck.data.id]
      });
      layout = updated.layout;
    }

    return {
      ok: true,
      packId: manifestCheck.data.id,
      manifestPath: path.join('custom-packs', `${manifestCheck.data.id}.json`),
      dataFiles: writtenDataFiles,
      enabled: input.enableImmediately !== false,
      ...(layout ? { layout } : {})
    };
  });
}

export interface ConnectorCatalogItem {
  id: string;
  name: string;
  icon: string;
  category: string;
  phase: string;
  source: 'official' | 'installed';
  tagline: string;
  description: string;
  defaultIntervalMinutes: number;
  supportsWebhook: boolean;
  supportsFileImport: boolean;
  configured: boolean;
  enabled: boolean;
  status: string;
  intervalMinutes: number;
  hasSecret: boolean;
  totalSyncedDocs: number;
  lastSyncAt: string | null;
}

export interface ExtendedCatalogResponse extends CatalogResponse {
  connectors?: ConnectorCatalogItem[];
}

export async function getCatalogInfo(
  ctx: McpStoreContext,
  rawInput: unknown
): Promise<ExtendedCatalogResponse> {
  const parsedInput = ListCatalogInputSchema.safeParse(rawInput ?? {});
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint:
        'Pass optional { section: "all" | "molds" | "packs" | "themes" | "connectors" }.'
    });
  }
  const section = parsedInput.data.section;

  const base: ExtendedCatalogResponse =
    section === 'connectors'
      ? {}
      : await listCatalog(ctx.repoRoot, ctx.spaceDir, section);

  if (section === 'all' || section === 'connectors') {
    const connectorManager = getContextConnectorManager(ctx);
    const connectors = await connectorManager.listConnectors();
    base.connectors = connectors.map((c) => ({
      id: c.id,
      name: c.manifest.name,
      icon: c.manifest.icon,
      category: c.manifest.category,
      phase: c.manifest.phase,
      source: c.manifest.source,
      tagline: c.manifest.tagline,
      description: c.manifest.description,
      defaultIntervalMinutes: c.manifest.defaultIntervalMinutes,
      supportsWebhook: Boolean(c.manifest.supportsWebhook),
      supportsFileImport: Boolean(c.manifest.supportsFileImport),
      configured: c.configured,
      enabled: c.enabled,
      status: c.status,
      intervalMinutes: c.intervalMinutes,
      hasSecret: c.secrets.hasSecret,
      totalSyncedDocs: c.totalSyncedDocs,
      lastSyncAt: c.lastSyncAt ?? null
    }));
  }

  return base;
}

export async function searchKnowledgeBase(
  ctx: McpStoreContext,
  rawInput: unknown
): Promise<Record<string, unknown>> {
  const candidate =
    rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
      ? (rawInput as Record<string, unknown>)
      : {};

  if (Array.isArray(candidate.connectorIds)) {
    for (const cid of candidate.connectorIds) {
      assertSafeKbId(typeof cid === 'string' ? cid : String(cid), 'connectorId');
    }
  }

  const parsedInput = KbSearchToolInputSchema.safeParse(candidate);
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint:
        'Provide { query, connectorIds?, sourceTypes?, author?, dateFrom?, dateTo?, tags?, tagMatch?, limit?, offset?, maxChunksPerDoc? } with valid safeId connectorIds and ISO/YYYY-MM-DD dates.'
    });
  }

  return withContextKb(ctx, async (kb) => {
    if (!fsSync.existsSync(kb.dbPath)) {
      return {
        ok: true,
        query: parsedInput.data.query,
        total: 0,
        tookMs: 0,
        hits: []
      };
    }
    const result = await kb.search(parsedInput.data);
    return {
      ok: true,
      ...result
    };
  });
}

export async function getKnowledgeBaseDoc(
  ctx: McpStoreContext,
  rawInput: unknown
): Promise<Record<string, unknown>> {
  const parsedInput = KbGetDocInputSchema.safeParse(rawInput ?? {});
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint:
        'Provide { docId: "<safe-id>", chunkRange?: [start, end] | { start, end }, includeContent?: boolean }.'
    });
  }
  const { docId, chunkRange, includeContent } = parsedInput.data;

  return withContextKb(ctx, async (kb) => {
    if (!fsSync.existsSync(kb.dbPath)) {
      throw new SpaceOperationError(
        'DOC_NOT_FOUND',
        `Document "${docId}" was not found because the knowledge base index is empty.`,
        {
          statusCode: 404,
          correctionHint: 'Run connector_sync or seed demo data first, then call kb_search to find docIds.'
        }
      );
    }

    const detail = await kb.getDocument(docId, {
      chunkRange,
      includeContent
    });
    if (!detail) {
      throw new SpaceOperationError(
        'DOC_NOT_FOUND',
        `Document "${docId}" was not found in the knowledge base.`,
        {
          statusCode: 404,
          correctionHint: 'Call kb_search to discover valid docId values.'
        }
      );
    }

    return {
      ok: true,
      ...detail
    };
  });
}

export async function getConnectorStatus(
  ctx: McpStoreContext,
  rawInput: unknown
): Promise<Record<string, unknown>> {
  const parsedInput = ConnectorStatusInputSchema.safeParse(rawInput ?? {});
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint: 'Provide optional { connectorId?: "<safe-id>" }.'
    });
  }

  const connectorManager = getContextConnectorManager(ctx);
  if (parsedInput.data.connectorId) {
    const connector = await connectorManager.getConnector(parsedInput.data.connectorId);
    if (!connector) {
      const available = await connectorManager.listConnectors();
      throw new SpaceOperationError(
        'UNKNOWN_CONNECTOR',
        `Connector "${parsedInput.data.connectorId}" was not found.`,
        {
          statusCode: 404,
          correctionHint: `Available connectors: ${available.map((c) => c.id).join(', ') || '(none)'}`
        }
      );
    }
    return {
      ok: true,
      connector
    };
  }

  const [connectors, healthSummary] = await Promise.all([
    connectorManager.listConnectors(),
    connectorManager.getHealthSummary()
  ]);

  return {
    ok: true,
    healthSummary,
    connectors
  };
}

export async function syncConnectorData(
  ctx: McpStoreContext,
  rawInput: unknown
): Promise<Record<string, unknown>> {
  const parsedInput = ConnectorSyncInputSchema.safeParse(rawInput ?? {});
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint:
        'Provide { connectorId: "<safe-id>", mode?: "incremental" | "full" }.'
    });
  }

  const { connectorId, mode } = parsedInput.data;
  const connectorManager = getContextConnectorManager(ctx);
  const manifest = await connectorManager.getManifest(connectorId);
  if (!manifest) {
    const available = await connectorManager.listConnectors();
    throw new SpaceOperationError(
      'UNKNOWN_CONNECTOR',
      `Connector "${connectorId}" was not found.`,
      {
        statusCode: 404,
        correctionHint: `Available connectors: ${available.map((c) => c.id).join(', ') || '(none)'}`
      }
    );
  }

  return withContextKb(ctx, async (kb) => {
    const runResult = await connectorManager.syncConnector(connectorId, {
      mode,
      ingestDocuments: async (docs) => {
        const res = await kb.upsertDocuments(docs);
        return {
          added: res.added,
          updated: res.updated,
          skipped: res.skipped
        };
      }
    });
    return {
      ...runResult
    };
  });
}
