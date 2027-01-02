import {
  type McpRuntimeInfo,
  createRuntimeVersionTracker,
  normalizePackPluginAliases
} from './contract.js';
import { studioLayout } from '../schema/appearance.js';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  type ConnectorManager,
  type LocalDiscoveryOptions,
  createConnectorManager,
  discoverLocalKnowledgeSources,
  getManifestSecretKeys
} from '../connectors/index.js';
import {
  MODULE_DESIGN_SPEC,
  type ModuleDesignSpec
} from '../prompts/index.js';
import {
  ChunkRangeSchema,
  KbSearchQuerySchema,
  type KbStats,
  type KnowledgeBase,
  assertSafeKbId,
  createKnowledgeBase
} from '../kb/index.js';
import { createPluginEventBus } from '../plugins/event-bus.js';
import {
  CORE_LEDGER_PLUGIN_ID,
  CORE_VAULT_PLUGIN_ID,
  type AnyMoldPayload,
  ChecklistGroupSchema,
  ChecklistItemSchema,
  type ChecklistPayload,
  CountdownEventSchema,
  CustomPackCardInputSchema,
  CustomPackInputSchema,
  GalleryItemSchema,
  HeatmapEntrySchema,
  type HeatmapStreakPayload,
  type Layout,
  LayoutSchema,
  type MarkdownNotePayload,
  MetricPointSchema,
  type MetricTrendPayload,
  type PackAiWritePrompt,
  type PackCardDef,
  type PackQuickPrompt,
  type Profile,
  ProfileSchema,
  type ProgressRingPayload,
  type RecipeStepsPayload,
  type ResolvedPack,
  SpaceOperationError,
  applyKanbanStatusToggle,
  applyLayoutUpdate,
  buildCrossPackSynergyHints,
  buildDefaultMoldPayload,
  buildEmptyMoldPayload,
  buildResolvedPlugin,
  createCustomPackInSpace,
  ensureMinimalSpace,
  isCleanStartProfile,
  isCleanStartSpace,
  listAvailablePacks,
  listAvailablePluginsWithWarnings,
  listCatalog,
  readCardDataFile,
  resolvePackManifest,
  resolveRepoRoot,
  resolveSafeChild,
  resolveSpaceDir,
  resolveThemeManifest,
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
  includeCards: z.boolean().default(true),
  packIds: z.array(safeIdSchema).optional()
});

export const UpsertDataInputSchema = z.object({
  packId: safeIdSchema,
  cardId: safeIdSchema,
  operation: z.enum(['replace', 'append', 'merge', 'toggle']).default('replace'),
  payload: z.unknown()
});

export const CreateCustomPackCardInputSchema = CustomPackCardInputSchema;

export const CreateCustomPackInputSchema = CustomPackInputSchema;

export const ListCatalogInputSchema = z.object({
  section: z
    .enum(['all', 'molds', 'packs', 'plugins', 'themes', 'connectors', 'design-spec'])
    .default('all')
});

export const KbSearchToolInputSchema = KbSearchQuerySchema.extend({
  includeRawText: z.boolean().default(false)
});

export const KbGetDocInputSchema = z.object({
  docId: safeIdSchema,
  chunkRange: ChunkRangeSchema.optional(),
  includeContent: z.boolean().optional()
});

export const ConnectorStatusInputSchema = z.object({
  connectorId: safeIdSchema.optional()
});

export const ConnectorSyncInputSchema = z.object({
  connectorId: safeIdSchema,
  mode: z.enum(['incremental', 'full']).default('incremental')
});

export const ConnectorDiscoverInputSchema = z.object({
  includeExternalPresets: z.boolean().default(true)
});

export const ConnectorConfigureInputSchema = z.object({
  connectorId: safeIdSchema,
  enabled: z.boolean().optional(),
  intervalMinutes: z.number().int().min(0).max(43200).optional(),
  settings: z.record(z.unknown()).default({}),
  testAfterSave: z.boolean().default(false)
});

export interface McpStoreContext {
  repoRoot: string;
  spaceDir: string;
  discoveryOptions?: LocalDiscoveryOptions;
  startedKernelVersion?: string;
  startedSchemaVersion?: string;
  getRuntimeInfo?: () => McpRuntimeInfo;
  getKnowledgeBase?: () => KnowledgeBase;
  getConnectorManager?: () => ConnectorManager;
  close?: () => void;
}

export function createMcpStoreContext(options?: {
  spaceDir?: string;
  repoRoot?: string;
  discoveryOptions?: LocalDiscoveryOptions;
  startedKernelVersion?: string;
  startedSchemaVersion?: string;
}): McpStoreContext {
  const repoRoot = options?.repoRoot
    ? path.resolve(options.repoRoot)
    : resolveRepoRoot(import.meta.url);
  const spaceDir = resolveSpaceDir(options?.spaceDir, repoRoot);

  const runtimeTracker = createRuntimeVersionTracker({
    repoRoot,
    spaceDir,
    startedKernelVersion: options?.startedKernelVersion,
    startedSchemaVersion: options?.startedSchemaVersion
  });

  let kbInstance: KnowledgeBase | null = null;
  let connectorManagerInstance: ConnectorManager | null = null;

  return {
    repoRoot,
    spaceDir,
    startedKernelVersion: runtimeTracker.startedKernelVersion,
    startedSchemaVersion: runtimeTracker.startedSchemaVersion,
    ...(options?.discoveryOptions ? { discoveryOptions: options.discoveryOptions } : {}),
    getRuntimeInfo() {
      return runtimeTracker.getRuntimeInfo();
    },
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

export function getContextRuntimeInfo(ctx: McpStoreContext): McpRuntimeInfo {
  if (ctx.getRuntimeInfo) {
    return ctx.getRuntimeInfo();
  }
  return createRuntimeVersionTracker({
    repoRoot: ctx.repoRoot,
    spaceDir: ctx.spaceDir,
    startedKernelVersion: ctx.startedKernelVersion,
    startedSchemaVersion: ctx.startedSchemaVersion
  }).getRuntimeInfo();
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

function summarizeCardPayload(card: Pick<PackCardDef, 'mold' | 'title'>, payload: AnyMoldPayload | null): Record<string, unknown> {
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
        recentItems: p.items.slice(0, 6).map((i) => ({
          id: i.id,
          ...(i.kind ? { kind: i.kind } : {}),
          title: i.title,
          status: i.status,
          ...(i.url ? { url: i.url } : {})
        }))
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
  const normalizedInput = normalizePackPluginAliases(rawInput ?? {}, [
    { alias: 'pluginIds', canonical: 'packIds' }
  ]);
  const parsedInput = GetContextInputSchema.safeParse(normalizedInput);
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint: 'Provide optional { includeCards?: boolean, packIds?: string[] } with valid safeIds.'
    });
  }
  const input = parsedInput.data;

  const runtimeInfo = getContextRuntimeInfo(ctx);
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
      enabledPlugins: [],
      crossPackSynergyHints: [],
      kbStats,
      connectorHealthSummary,
      mcpRuntime: runtimeInfo,
      ...(runtimeInfo.versionDrift ? { warnings: [runtimeInfo.versionDrift.message] } : {}),
      hint: 'Space is not initialized yet. Call workbench_manage_layout or workbench_create_custom_pack to initialize automatically, or run "npm run init:space".'
    };
  }

  const profileRaw = await fs.readFile(resolveSafeChild(ctx.spaceDir, 'profile.json'), 'utf-8');
  const layoutRaw = await fs.readFile(resolveSafeChild(ctx.spaceDir, 'layout.json'), 'utf-8');
  const profile: Profile = ProfileSchema.parse(JSON.parse(profileRaw));
  const layout: Layout = studioLayout(LayoutSchema.parse(JSON.parse(layoutRaw)));
  const cleanStart = isCleanStartProfile(profile);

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
      } else if (cleanStart) {
        data = buildEmptyMoldPayload(card, packId);
      } else if (lookup.packDir) {
        const defaultPath = resolveSafeChild(lookup.packDir, 'defaults', card.dataFile);
        if (fsSync.existsSync(defaultPath)) {
          try {
            data = await readCardDataFile(defaultPath, card);
          } catch {
            data = buildEmptyMoldPayload(card, packId);
          }
        } else {
          data = buildEmptyMoldPayload(card, packId);
        }
      } else {
        data = buildEmptyMoldPayload(card, packId);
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
      ...(resolved.manifest.iconAsset ? { iconAsset: resolved.manifest.iconAsset } : {}),
      accentToken: resolved.accentOverride ?? resolved.manifest.accentToken,
      description: resolved.manifest.description,
      crossPackLinks: resolved.manifest.crossPackLinks,
      connectorRefs: resolved.manifest.connectorRefs ?? [],
      quickPrompts: resolved.manifest.quickPrompts ?? [],
      aiWritePrompts: resolved.manifest.aiWritePrompts ?? [],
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

  const pluginScan = await listAvailablePluginsWithWarnings(ctx.repoRoot, ctx.spaceDir);
  warnings.push(...pluginScan.warnings);
  const enabledPackSet = new Set(layout.enabledPacks);
  const requestedFilter =
    input.packIds && input.packIds.length > 0 ? new Set(targetPackIds) : null;
  const enabledPlugins: Array<Record<string, unknown>> = [];

  for (const pluginLookup of pluginScan.plugins) {
    const resolvedPlugin = buildResolvedPlugin(pluginLookup);
    const isPluginActive =
      resolvedPlugin.enabled || enabledPackSet.has(resolvedPlugin.id);
    if (requestedFilter) {
      if (!requestedFilter.has(resolvedPlugin.id)) continue;
    } else if (!isPluginActive) {
      continue;
    }

    const packData = packLookupCache.get(resolvedPlugin.id);
    const override = layout.packOverrides[resolvedPlugin.id];
    enabledPlugins.push({
      id: resolvedPlugin.id,
      name: override?.customTitle ?? resolvedPlugin.manifest.name,
      category: resolvedPlugin.category,
      source: resolvedPlugin.source,
      enabled: isPluginActive,
      description: resolvedPlugin.manifest.description,
      nav: resolvedPlugin.effectiveNav,
      workspace: {
        kind: resolvedPlugin.effectiveWorkspace?.kind ?? 'molds',
        ...(resolvedPlugin.externalUrl ? { url: resolvedPlugin.externalUrl } : {})
      },
      kb: {
        enabled: Boolean(resolvedPlugin.manifest.slots.kb?.enabled),
        connectorId: `plugin-${resolvedPlugin.id}`,
        defaultTags: resolvedPlugin.manifest.slots.kb?.defaultTags ?? []
      },
      ...(resolvedPlugin.manifest.slots.dataBus
        ? { dataBus: resolvedPlugin.manifest.slots.dataBus }
        : {}),
      connectorRefs: resolvedPlugin.manifest.connectorRefs,
      quickPrompts: resolvedPlugin.manifest.slots.quickPrompts,
      aiWritePrompts: resolvedPlugin.manifest.slots.aiWritePrompts ?? [],
      ...(resolvedPlugin.settings ? { settings: resolvedPlugin.settings } : {}),
      ...(resolvedPlugin.lastIngestAt ? { lastIngestAt: resolvedPlugin.lastIngestAt } : {}),
      ...(resolvedPlugin.lastIngestStats
        ? { lastIngestStats: resolvedPlugin.lastIngestStats }
        : {}),
      cards: packData
        ? packData.cards.map((card) => ({
            id: card.id,
            title: card.title,
            mold: card.mold,
            dataFile: card.dataFile,
            summary: summarizeCardPayload(card, card.data),
            ...(input.includeCards ? { data: card.data } : {}),
            ...(card.error ? { error: card.error } : {})
          }))
        : []
    });
  }

  const themeLookup = await resolveThemeManifest(ctx.repoRoot, layout.activeTheme);
  const crossPackSynergyHints = buildCrossPackSynergyHints(
    profile,
    layout.enabledPacks,
    resolvedPacksForSynergy
  );

  // Zero-pollution read-only check for pending cross-plugin DataBus events
  // (enables pure `molds` plugins without a backend process to be consumed seamlessly by local AI Agents)
  const pendingDataBusTasks: Array<Record<string, unknown>> = [];
  const busEventsFile = resolveSafeChild(ctx.spaceDir, '.runtime', 'plugin-events.jsonl');
  if (fsSync.existsSync(busEventsFile)) {
    const bus = createPluginEventBus({ spaceDir: ctx.spaceDir });
    for (const pluginLookup of pluginScan.plugins) {
      const isPluginActive =
        pluginLookup.enabled || enabledPackSet.has(pluginLookup.manifest.id);
      if (!isPluginActive) continue;
      if (requestedFilter && !requestedFilter.has(pluginLookup.manifest.id)) continue;
      const consumes = pluginLookup.manifest.slots.dataBus?.consumes;
      if (!consumes || consumes.length === 0) continue;
      const pulled = await bus
        .pullEventsForConsumer(pluginLookup.manifest, { limit: 10 })
        .catch(() => null);
      if (!pulled) {
        warnings.push(`插件 ${pluginLookup.manifest.id} 读取事件失败，请检查本机事件日志和游标。`);
      } else if (pulled.events.length > 0 || pulled.historyGap) {
        pendingDataBusTasks.push({
          consumerPluginId: pluginLookup.manifest.id,
          consumerName: pluginLookup.manifest.name,
          workspaceKind: pluginLookup.manifest.slots.workspace?.kind ?? 'molds',
          pendingCount: pulled.events.length,
          hasMore: pulled.hasMore,
          nextCursor: pulled.cursor,
          historyGap: pulled.historyGap,
          oldestAvailableSeq: pulled.oldestAvailableSeq,
          events: pulled.events.map((evt) => ({
            seq: evt.seq,
            eventId: evt.eventId,
            dataType: evt.dataType,
            sourcePluginId: evt.sourcePluginId,
            ...(evt.docId ? { docId: evt.docId } : {}),
            ...(evt.title ? { title: evt.title } : {}),
            hasMediaRefs: evt.mediaRefs.length > 0,
            occurredAt: evt.occurredAt
          }))
        });
      }
    }
  }

  if (runtimeInfo.versionDrift) {
    warnings.push(runtimeInfo.versionDrift.message);
  }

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
    enabledPlugins,
    ...(pendingDataBusTasks.length > 0 ? { pendingDataBusTasks } : {}),
    crossPackSynergyHints,
    kbStats,
    connectorHealthSummary,
    mcpRuntime: runtimeInfo,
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
  options?: { cleanStart?: boolean; fallbackPath?: string; packId?: string }
): Promise<AnyMoldPayload> {
  if (fsSync.existsSync(targetPath)) {
    return await readCardDataFile(targetPath, card);
  }
  if (options?.cleanStart) {
    return buildEmptyMoldPayload(card, options.packId);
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
  const normalizedInput = normalizePackPluginAliases(rawInput, [
    { alias: 'pluginId', canonical: 'packId' }
  ]);
  const parsedInput = UpsertDataInputSchema.safeParse(normalizedInput);
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint:
        'Provide valid { packId, cardId, operation: "replace" | "append" | "merge" | "toggle", payload } with safe lowercase-hyphen IDs.'
    });
  }

  const { packId, cardId, operation, payload } = parsedInput.data;

  if (packId === CORE_VAULT_PLUGIN_ID || packId === CORE_LEDGER_PLUGIN_ID) {
    throw new SpaceOperationError(
      'VAULT_ISOLATED',
      `Plugin "${packId}" uses local AES-256-GCM encryption and cannot be mutated via MCP or card upsert.`,
      {
        statusCode: 403,
        correctionHint:
          'Encrypted secrets and personal bills live exclusively in my-space/.vault/ and can only be managed inside the local workbench UI after master-password unlock.'
      }
    );
  }

  return await withSpaceLock(ctx.spaceDir, async () => {
    const initialized = isSpaceInitialized(ctx.spaceDir);
    const cleanStart = !initialized || isCleanStartSpace(ctx.spaceDir);
    const lookupSpaceDir = initialized
      ? ctx.spaceDir
      : options?.fallbackSpaceDir ?? ctx.spaceDir;

    const lookup = await resolvePackManifest(ctx.repoRoot, lookupSpaceDir, packId);
    if (!lookup) {
      const available = await listAvailablePacks(ctx.repoRoot, lookupSpaceDir);
      throw new SpaceOperationError(
        'UNKNOWN_PACK',
        `Board plugin "${packId}" was not found in plugins/, plugins/installed/, or my-space/plugins/.`,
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
    const readOptions = { cleanStart, fallbackPath, packId };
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

      const toggled = applyKanbanStatusToggle(
        existing.groups,
        toggleCheck.data.itemId,
        toggleCheck.data.checked
      );

      if (!toggled.found) {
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

      const check = validateMoldPayload('checklist-card', {
        ...existing,
        groups: toggled.groups
      });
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
      seedMode: cleanStart ? 'empty' : 'defaults'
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
  const normalizedObj: Record<string, unknown> = {
    ...(normalizePackPluginAliases(rawInput, [
      { alias: 'enabledPlugins', canonical: 'enabledPacks' },
      { alias: 'enablePlugins', canonical: 'enablePacks' },
      { alias: 'disablePlugins', canonical: 'disablePacks' },
      { alias: 'pluginOverrides', canonical: 'packOverrides' }
    ]) as Record<string, unknown>)
  };
  delete normalizedObj.enabledPlugins;
  delete normalizedObj.enablePlugins;
  delete normalizedObj.disablePlugins;
  delete normalizedObj.pluginOverrides;

  if (Array.isArray(normalizedObj.bentoCards)) {
    normalizedObj.bentoCards = normalizedObj.bentoCards.map((card) => {
      if (!card || typeof card !== 'object' || Array.isArray(card)) return card;
      const mapped = {
        ...(normalizePackPluginAliases(card, [
          { alias: 'pluginId', canonical: 'packId' }
        ]) as Record<string, unknown>)
      };
      delete mapped.pluginId;
      return mapped;
    });
  }

  if (
    normalizedObj.updateCard &&
    typeof normalizedObj.updateCard === 'object' &&
    !Array.isArray(normalizedObj.updateCard)
  ) {
    const mapped = {
      ...(normalizePackPluginAliases(normalizedObj.updateCard, [
        { alias: 'pluginId', canonical: 'packId' }
      ]) as Record<string, unknown>)
    };
    delete mapped.pluginId;
    normalizedObj.updateCard = mapped;
  }

  const result = await withSpaceLock(ctx.spaceDir, async () =>
    applyLayoutUpdate(ctx.repoRoot, ctx.spaceDir, normalizedObj as never)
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
  const created = await createCustomPackInSpace(
    ctx.repoRoot,
    ctx.spaceDir,
    rawInput,
    options
  );
  return {
    ...created
  };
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

export type ExtendedPackCatalogItem = NonNullable<CatalogResponse['packs']>[number] & {
  connectorRefs: string[];
  quickPrompts: PackQuickPrompt[];
  aiWritePrompts: PackAiWritePrompt[];
};

export type ExtendedPluginCatalogItem = Omit<
  NonNullable<CatalogResponse['plugins']>[number],
  'slots'
> & {
  slots: NonNullable<CatalogResponse['plugins']>[number]['slots'] & {
    quickPrompts: PackQuickPrompt[];
    aiWritePrompts: PackAiWritePrompt[];
  };
};

export interface ExtendedCatalogResponse extends Omit<CatalogResponse, 'packs' | 'plugins'> {
  packs?: ExtendedPackCatalogItem[];
  plugins?: ExtendedPluginCatalogItem[];
  connectors?: ConnectorCatalogItem[];
  moduleDesignSpec?: ModuleDesignSpec;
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
        'Pass optional { section: "all" | "molds" | "packs" | "plugins" | "themes" | "connectors" | "design-spec" }.'
    });
  }
  const section = parsedInput.data.section;

  const rawBase: CatalogResponse =
    section === 'connectors' || section === 'design-spec'
      ? {}
      : await listCatalog(ctx.repoRoot, ctx.spaceDir, section);

  const base: ExtendedCatalogResponse = {
    ...(rawBase.molds ? { molds: rawBase.molds } : {}),
    ...(rawBase.themes ? { themes: rawBase.themes } : {})
  };

  if (rawBase.packs || rawBase.plugins) {
    const { plugins } = await listAvailablePluginsWithWarnings(ctx.repoRoot, ctx.spaceDir);
    const manifestById = new Map(plugins.map((p) => [p.manifest.id, p.manifest]));
    if (rawBase.packs) {
      base.packs = rawBase.packs.map((pack) => {
        const manifest = manifestById.get(pack.id);
        return {
          ...pack,
          connectorRefs: manifest?.connectorRefs ?? [],
          quickPrompts: manifest?.slots.quickPrompts ?? [],
          aiWritePrompts: manifest?.slots.aiWritePrompts ?? []
        };
      });
    }
    if (rawBase.plugins) {
      base.plugins = rawBase.plugins.map((plugin) => {
        const manifest = manifestById.get(plugin.id);
        return {
          ...plugin,
          slots: {
            ...plugin.slots,
            quickPrompts: manifest?.slots.quickPrompts ?? [],
            aiWritePrompts: manifest?.slots.aiWritePrompts ?? []
          }
        };
      });
    }
  }

  if (section === 'all' || section === 'molds' || section === 'design-spec') {
    base.moduleDesignSpec = MODULE_DESIGN_SPEC;
  }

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
    const includeRawText = parsedInput.data.includeRawText === true;
    if (!fsSync.existsSync(kb.dbPath)) {
      return {
        ok: true,
        query: parsedInput.data.query,
        mode: 'lexical',
        semanticActive: false,
        semanticReason: 'empty',
        total: 0,
        tookMs: 0,
        hits: []
      };
    }
    const result = await kb.search({
      ...parsedInput.data,
      includeRawText
    });
    const hits = includeRawText
      ? result.hits
      : result.hits.map(({ rawText: _rawText, canonicalPath: _canonicalPath, ...compact }) => compact);
    return {
      ok: true,
      query: result.query,
      total: result.total,
      tookMs: result.tookMs,
      ...(result.mode ? { mode: result.mode } : {}),
      ...(result.semanticReason ? { semanticReason: result.semanticReason } : {}),
      ...(result.semanticCoverage ? { semanticCoverage: result.semanticCoverage } : {}),
      ...(result.semanticActive !== undefined ? { semanticActive: result.semanticActive } : {}),
      ...(result.semanticModelId ? { semanticModelId: result.semanticModelId } : {}),
      hits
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

const FORBIDDEN_SECRET_KEY_REGEX =
  /(password|passwd|secret|token|authcode|auth_code|apikey|api_key|privatekey|private_key|cookie|credential|passphrase|access_key)/i;

const FORBIDDEN_SECRET_VALUE_REGEX =
  /(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9A-Za-z-]{10,})/;

function assertNoSecretFieldsOrValues(
  obj: Record<string, unknown>,
  manifestSecretKeys: Set<string>,
  declaredNonSecretBooleanKeys: Set<string>,
  keyPrefix = ''
): void {
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = keyPrefix ? `${keyPrefix}.${key}` : key;
    const isSafeNonSecretBooleanFlag =
      !keyPrefix &&
      declaredNonSecretBooleanKeys.has(key) &&
      typeof value === 'boolean';

    if (
      manifestSecretKeys.has(key) ||
      (!isSafeNonSecretBooleanFlag && FORBIDDEN_SECRET_KEY_REGEX.test(key))
    ) {
      throw new SpaceOperationError(
        'SECRET_FIELD_FORBIDDEN',
        `Secret field "${fullKey}" cannot be passed to connector_configure via MCP.`,
        {
          statusCode: 403,
          correctionHint:
            'Secrets (passwords, IMAP auth codes, API tokens, cookies) MUST NEVER be sent through MCP or chat. Instruct the user to enter credentials exclusively in the workbench "连接器中心" secure wizard (saved to 0600 my-space/.secrets/).'
        }
      );
    }

    if (typeof value === 'string') {
      if (value.includes('\0')) {
        throw new SpaceOperationError(
          'SECURITY_ERROR',
          `Setting "${fullKey}" contains an illegal null byte.`,
          { statusCode: 400 }
        );
      }
      if (FORBIDDEN_SECRET_VALUE_REGEX.test(value)) {
        throw new SpaceOperationError(
          'SECRET_FIELD_FORBIDDEN',
          `Setting "${fullKey}" appears to contain a raw credential or private key, which is forbidden via MCP.`,
          {
            statusCode: 403,
            correctionHint:
              'Remove raw credentials from settings and guide the user to enter secrets inside the workbench secure wizard.'
          }
        );
      }
    } else if (Array.isArray(value)) {
      for (const entry of value) {
        if (typeof entry === 'string') {
          if (entry.includes('\0')) {
            throw new SpaceOperationError(
              'SECURITY_ERROR',
              `Setting "${fullKey}" contains an illegal null byte.`,
              { statusCode: 400 }
            );
          }
          if (FORBIDDEN_SECRET_VALUE_REGEX.test(entry)) {
            throw new SpaceOperationError(
              'SECRET_FIELD_FORBIDDEN',
              `Setting "${fullKey}" appears to contain a raw credential or token, which is forbidden via MCP.`,
              { statusCode: 403 }
            );
          }
        } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          assertNoSecretFieldsOrValues(
            entry as Record<string, unknown>,
            manifestSecretKeys,
            declaredNonSecretBooleanKeys,
            fullKey
          );
        }
      }
    } else if (value && typeof value === 'object') {
      assertNoSecretFieldsOrValues(
        value as Record<string, unknown>,
        manifestSecretKeys,
        declaredNonSecretBooleanKeys,
        fullKey
      );
    }
  }
}

const PROTECTED_LOCAL_DIR_SEGMENTS = new Set([
  '.vault',
  '.secrets',
  '.ssh',
  '.gnupg',
  '.aws'
]);

function expandLocalPathForGuard(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '~') return path.resolve(os.homedir());
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

function isInsideProtectedFolder(target: string, container: string): boolean {
  const resolvedTarget = path.resolve(target);
  const resolvedContainer = path.resolve(container);
  if (resolvedTarget === resolvedContainer) return true;
  const prefix = resolvedContainer.endsWith(path.sep)
    ? resolvedContainer
    : `${resolvedContainer}${path.sep}`;
  return resolvedTarget.startsWith(prefix);
}

function assertSafeLocalDirectories(settings: Record<string, unknown>, spaceDir: string): void {
  const pathKeys = ['directories', 'watchDir', 'inboxDir', 'directory', 'exportDir', 'importDir'];
  const protectedVaultDir = path.resolve(spaceDir, '.vault');
  const protectedSecretsDir = path.resolve(spaceDir, '.secrets');

  for (const key of pathKeys) {
    const val = settings[key];
    if (val === undefined) continue;
    const entries = Array.isArray(val) ? val : typeof val === 'string' ? [val] : [];
    for (const item of entries) {
      if (typeof item !== 'string' || !item.trim()) continue;
      const rawSegments = item.split(/[/\\]/).map((s) => s.trim().toLowerCase());
      const resolved = expandLocalPathForGuard(item);
      const resolvedSegments = resolved.split(/[/\\]/).map((s) => s.trim().toLowerCase());
      const allSegments = [...rawSegments, ...resolvedSegments];

      if (
        allSegments.some(
          (seg) =>
            PROTECTED_LOCAL_DIR_SEGMENTS.has(seg) ||
            seg === 'vault.enc.json' ||
            seg === 'bills.enc.json' ||
            seg.endsWith('.vault.enc.json') ||
            seg.endsWith('.bills.enc.json')
        ) ||
        isInsideProtectedFolder(resolved, protectedVaultDir) ||
        isInsideProtectedFolder(resolved, protectedSecretsDir)
      ) {
        throw new SpaceOperationError(
          'SECURITY_ERROR',
          `Directory path in "${key}" cannot target protected folder (.vault / .secrets / .ssh / .gnupg / .aws).`,
          {
            statusCode: 403,
            correctionHint:
              'Provide safe personal notes, Obsidian vaults, or agent session log directories only. Vault & secret directories are physically isolated from MCP.'
          }
        );
      }
    }
  }
}

export async function discoverLocalSources(
  ctx: McpStoreContext,
  rawInput: unknown
): Promise<Record<string, unknown>> {
  const parsedInput = ConnectorDiscoverInputSchema.safeParse(rawInput ?? {});
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint: 'Pass optional { includeExternalPresets?: boolean }.'
    });
  }

  const connectorManager = getContextConnectorManager(ctx);
  const [discovery, connectors] = await Promise.all([
    discoverLocalKnowledgeSources({
      spaceDir: ctx.spaceDir,
      ...(ctx.discoveryOptions ?? {})
    }),
    connectorManager.listConnectors()
  ]);

  return {
    ok: true,
    scannedAt: discovery.scannedAt,
    platform: discovery.platform,
    obsidianVaults: discovery.obsidianVaults,
    localDocsFolders: discovery.localDocsFolders,
    agentLogSources: discovery.agentLogSources,
    externalFeedPresets: parsedInput.data.includeExternalPresets
      ? discovery.externalFeedPresets
      : [],
    summary: discovery.summary,
    configuredConnectorIds: connectors.filter((c) => c.configured).map((c) => c.id),
    enabledConnectorIds: connectors.filter((c) => c.enabled).map((c) => c.id)
  };
}

export async function configureConnectorNonSecret(
  ctx: McpStoreContext,
  rawInput: unknown
): Promise<Record<string, unknown>> {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new SpaceOperationError('VALIDATION_ERROR', 'Input must be a JSON object.', {
      correctionHint:
        'Provide { connectorId, enabled?, intervalMinutes?, settings: { ... }, testAfterSave? } with non-secret settings only.'
    });
  }

  const rawRecord = rawInput as Record<string, unknown>;
  for (const [topKey, topVal] of Object.entries(rawRecord)) {
    if (
      topVal !== undefined &&
      (topKey === 'secrets' || FORBIDDEN_SECRET_KEY_REGEX.test(topKey))
    ) {
      throw new SpaceOperationError(
        'SECRET_FIELD_FORBIDDEN',
        `MCP connector_configure strictly forbids secret parameter "${topKey}".`,
        {
          statusCode: 403,
          correctionHint:
            'NEVER submit passwords, IMAP auth codes, or API tokens via MCP. Guide the user to enter secrets exclusively inside the workbench "连接器中心" secure wizard.'
        }
      );
    }
  }

  const parsedInput = ConnectorConfigureInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsedInput.error.message, {
      issues: parsedInput.error.issues,
      correctionHint:
        'Provide { connectorId: "<safe-id>", enabled?: boolean, intervalMinutes?: 0..43200, settings: Record<string, unknown>, testAfterSave?: boolean }.'
    });
  }

  const { connectorId, enabled, intervalMinutes, settings, testAfterSave } = parsedInput.data;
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

  // 1. Strict secret field & value rejection BEFORE any disk access
  const fieldDefs = new Map(
    manifest.wizard.steps.flatMap((s) => s.fields).map((f) => [f.key, f])
  );
  const manifestSecretKeys = getManifestSecretKeys(manifest);
  const declaredNonSecretBooleanKeys = new Set(
    Array.from(fieldDefs.values())
      .filter((f) => !f.secret && f.type === 'checkbox')
      .map((f) => f.key)
  );
  assertNoSecretFieldsOrValues(settings, manifestSecretKeys, declaredNonSecretBooleanKeys);
  assertSafeLocalDirectories(settings, ctx.spaceDir);

  // 2. Validate non-secret settings against manifest wizard field types
  const allowedNonSecretKeys = Array.from(fieldDefs.values())
    .filter((f) => !f.secret && f.type !== 'password')
    .map((f) => f.key);

  for (const [key, value] of Object.entries(settings)) {
    const def = fieldDefs.get(key);
    if (!def) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        `Unknown setting key "${key}" for connector "${connectorId}".`,
        {
          correctionHint: `Allowed non-secret settings for "${connectorId}": ${
            allowedNonSecretKeys.join(', ') || '(none)'
          }`
        }
      );
    }

    if (def.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          `Setting "${key}" on "${connectorId}" must be a finite number.`,
          { correctionHint: `Provide a numeric value for "${key}".` }
        );
      }
    } else if (def.type === 'checkbox') {
      if (typeof value !== 'boolean') {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          `Setting "${key}" on "${connectorId}" must be a boolean.`,
          { correctionHint: `Provide true or false for "${key}".` }
        );
      }
    } else if (def.type === 'select') {
      if (typeof value !== 'string') {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          `Setting "${key}" on "${connectorId}" must be a string.`,
          { correctionHint: `Provide one of: ${(def.options ?? []).map((o) => o.value).join(', ')}` }
        );
      }
      if (def.options && def.options.length > 0 && !def.options.some((o) => o.value === value)) {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          `Invalid option "${value}" for setting "${key}" on "${connectorId}".`,
          {
            correctionHint: `Valid values for "${key}": ${def.options.map((o) => o.value).join(', ')}`
          }
        );
      }
    } else if (def.type === 'tags') {
      const validTags =
        typeof value === 'string' ||
        (Array.isArray(value) && value.every((v) => typeof v === 'string'));
      if (!validTags) {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          `Setting "${key}" on "${connectorId}" must be a string[] or string.`,
          { correctionHint: `Provide an array of strings for "${key}".` }
        );
      }
    } else if (def.type === 'text' || def.type === 'textarea' || def.type === 'path') {
      const validText =
        typeof value === 'string' ||
        (def.type === 'textarea' &&
          Array.isArray(value) &&
          value.every((v) => typeof v === 'string'));
      if (!validText) {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          `Setting "${key}" on "${connectorId}" must be a string.`,
          { correctionHint: `Provide a string value for "${key}".` }
        );
      }
    }
  }

  // Normalize string[] passed to textarea (e.g. rssUrls: string[]) into newline-delimited string
  const normalizedSettings: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings)) {
    const def = fieldDefs.get(key);
    if (def?.type === 'textarea' && Array.isArray(value)) {
      normalizedSettings[key] = value.map((v) => String(v).trim()).filter(Boolean).join('\n');
    } else {
      normalizedSettings[key] = value;
    }
  }

  const saved = await connectorManager.saveConnectorConfig(connectorId, {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(intervalMinutes !== undefined ? { intervalMinutes } : {}),
    settings: normalizedSettings
  });

  if (testAfterSave) {
    const testResult = await connectorManager.testConnector(connectorId);
    return {
      ok: true,
      connector: saved,
      testResult
    };
  }

  return {
    ok: true,
    connector: saved
  };
}
