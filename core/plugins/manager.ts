import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { IngestDocumentsFn, IngestedDocument } from '../connectors/types.js';
import { deriveDocId, type KbDocumentDetail, type KnowledgeBase, type StoredDocument } from '../kb/index.js';
import { upsertCardData } from '../mcp-server/store.js';
import {
  NotificationChannelIdSchema,
  NotificationDelaySchema,
  NotificationScheduleIdSchema,
  NotificationLevelSchema,
  type NotificationDispatchResult,
  type NotificationHub,
  type ScheduledNotificationView
} from '../notifications/index.js';
import {
  AccentTokenSchema,
  type AnyMoldPayload,
  type BentoCardPlacement,
  CardSizeSchema,
  CardToneSchema,
  CrossPackLinkSchema,
  MoldIdSchema,
  PackAestheticSchema,
  type PackCardDef,
  PackCardDefSchema,
  PLUGIN_SCHEMA_VERSION,
  PluginAiWritePromptSchema,
  PluginCategorySchema,
  PluginDataBusSlotSchema,
  type PluginHealthResult,
  type PluginIngestStats,
  PluginKbSlotConfigSchema,
  type PluginLookupResult,
  type PluginManifest,
  PluginManifestSchema,
  PluginNavSlotSchema,
  PluginPermissionSchema,
  PluginQuickPromptSchema,
  type PluginRestartResult,
  type PluginWakeResult,
  PluginSettingFieldSchema,
  PluginSettingValueSchema,
  type PluginStateOverride,
  PluginWorkspaceConfigSchema,
  RESERVED_PLUGIN_IDS,
  type ResolvedPlugin,
  SecurityError,
  SpaceOperationError,
  applyLayoutUpdate,
  buildEmptyMoldPayload,
  buildResolvedPlugin,
  canPluginReadKbDoc,
  canPluginReadMediaAsset,
  deleteUserPluginFiles,
  isCleanStartSpace,
  isHttpOrHttpsUrl,
  isEncryptedLocalPlugin,
  isLoopbackWorkspaceUrl,
  isReservedCatalogPluginPrefix,
  isSafeHealthUrl,
  isSafeRestartScriptRelativePath,
  isValidPluginMediaRef,
  supportsPluginIngest,
  listAvailablePacks,
  listAvailablePluginsWithWarnings,
  parsePluginMediaRef,
  planCustomPackBentoPlacements,
  pluginDataTypeSchema,
  pluginToPackManifest,
  readPluginStatesFile,
  removeLegacyRegistryEntry,
  resolvePluginCategory,
  resolvePluginHealthTargetUrl,
  resolvePluginLookup,
  resolveInstalledAssetsDir,
  resolveSafeChild,
  safeFileNameSchema,
  safeIdSchema,
  safePackIconAssetSchema,
  seedPackDefaultsIfMissing,
  validateMoldPayload,
  withSpaceLock,
  writeCardDataFile,
  writePluginStatesFile,
  writeUserPluginManifest
} from '../schema/index.js';
import {
  PLUGIN_HTTP_CAPABILITY_FLAGS,
  PLUGIN_HTTP_CONTRACT_VERSION,
  PLUGIN_SDK_CHART_PRESETS,
  type PluginHttpCapabilityFlags,
  decodePluginBusCursor,
  encodePluginBusCursor
} from './contract.js';
import {
  type PluginBusCursorRecord,
  type PluginBusEvent,
  PluginEventBus,
  type PullPluginBusEventsResult,
  type WebhookConsumerTarget,
  createPluginEventBus
} from './event-bus.js';
import {
  type PluginMediaAssetMeta,
  PluginMediaStore,
  type PutPluginMediaOptions,
  createPluginMediaStore
} from './media-store.js';
import {
  deletePluginTokenRecord,
  generatePluginIngestToken,
  getPluginTokenMeta,
  readPluginTokenRecord,
  verifyPluginIngestToken,
  writePluginTokenRecord
} from './tokens.js';

export const PluginCardInputSchema = z.object({
  id: safeIdSchema,
  title: z.string().trim().min(1).max(60),
  subtitle: z.string().trim().max(120).optional(),
  eyebrow: z.string().trim().max(32).optional(),
  tone: CardToneSchema.optional(),
  mold: MoldIdSchema,
  dataFile: safeFileNameSchema.optional(),
  defaultSize: CardSizeSchema.default('1x1'),
  homeFeatured: z.boolean().default(true),
  description: z.string().trim().max(200).optional(),
  initialData: z.unknown().optional()
});

const RawRegisterPluginSlotsSchema = z.object({
  nav: PluginNavSlotSchema.optional(),
  navLabel: z.string().trim().min(1).max(24).optional(),
  navOrder: z.number().int().min(0).max(999).default(100),
  workspace: PluginWorkspaceConfigSchema.optional(),
  bentoCards: z.array(PluginCardInputSchema).max(12).default([]),
  kb: PluginKbSlotConfigSchema.optional(),
  dataBus: PluginDataBusSlotSchema.optional(),
  settingsSchema: z.array(PluginSettingFieldSchema).max(24).default([]),
  quickPrompts: z.array(PluginQuickPromptSchema).max(6).default([]),
  aiWritePrompts: z.array(PluginAiWritePromptSchema).max(6).optional()
});

const RegisterPluginSlotsSchema = z.preprocess((raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw;
  }
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj.bentoCards === undefined && Array.isArray(obj.cards)) {
    obj.bentoCards = obj.cards;
    delete obj.cards;
  }
  return obj;
}, RawRegisterPluginSlotsSchema);

const RawRegisterPluginInputSchema = z.object({
  id: safeIdSchema,
  name: z.string().trim().min(1).max(50),
  version: z.string().trim().min(1).max(32).default('1.0.0'),
  category: PluginCategorySchema.optional(),
  icon: z.string().trim().min(1).max(32).default('module'),
  iconAsset: safePackIconAssetSchema.optional(),
  accentToken: AccentTokenSchema.default('indigo'),
  description: z.string().trim().min(1).max(240),
  author: z.string().trim().max(80).optional(),
  homepage: z
    .string()
    .trim()
    .refine((v) => isHttpOrHttpsUrl(v), 'homepage must be http:// or https://')
    .optional(),
  aesthetic: PackAestheticSchema.optional(),
  crossPackLinks: z.array(CrossPackLinkSchema).default([]),
  connectorRefs: z.array(safeIdSchema).max(16).default([]),
  slots: RegisterPluginSlotsSchema.default({}),
  permissions: z
    .array(PluginPermissionSchema)
    .default(['cards:write:self', 'kb:write:self']),
  enabled: z.boolean().default(true),
  autoPlaceOnBento: z.boolean().default(true)
});

export const RegisterPluginInputSchema = z.preprocess((raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw;
  }
  const obj = { ...(raw as Record<string, unknown>) };
  if (Array.isArray(obj.cards) || Array.isArray(obj.quickPrompts) || Array.isArray(obj.aiWritePrompts)) {
    const existingSlots =
      obj.slots && typeof obj.slots === 'object' && !Array.isArray(obj.slots)
        ? { ...(obj.slots as Record<string, unknown>) }
        : {};
    if (Array.isArray(obj.cards) && existingSlots.bentoCards === undefined && existingSlots.cards === undefined) {
      existingSlots.bentoCards = obj.cards;
    }
    if (Array.isArray(obj.quickPrompts) && existingSlots.quickPrompts === undefined) {
      existingSlots.quickPrompts = obj.quickPrompts;
    }
    if (Array.isArray(obj.aiWritePrompts) && existingSlots.aiWritePrompts === undefined) {
      existingSlots.aiWritePrompts = obj.aiWritePrompts;
    }
    obj.slots = existingSlots;
    delete obj.cards;
  }
  return obj;
}, RawRegisterPluginInputSchema);

export type RegisterPluginInput = z.infer<typeof RawRegisterPluginInputSchema>;

const SECRET_SETTING_KEY_PATTERN = /(password|passwd|secret|token|apikey|api_key|auth_code)/i;

export const UpdatePluginInputSchema = z.object({
  enabled: z.boolean().optional(),
  name: z.string().trim().min(1).max(50).optional(),
  description: z.string().trim().min(1).max(240).optional(),
  icon: z.string().trim().min(1).max(32).optional(),
  accentToken: AccentTokenSchema.optional(),
  nav: PluginNavSlotSchema.optional(),
  navLabel: z.string().trim().max(24).nullable().optional(),
  url: z
    .string()
    .trim()
    .refine((v) => isHttpOrHttpsUrl(v), 'url must be http:// or https://')
    .optional(),
  healthUrl: z
    .string()
    .trim()
    .refine((v) => v === '' || isSafeHealthUrl(v), 'healthUrl must be http(s) URL or /path')
    .nullable()
    .optional(),
  useProxy: z.boolean().optional(),
  autoStart: z.boolean().optional(),
  offlineHint: z.string().trim().max(300).nullable().optional(),
  bentoCards: z.array(PluginCardInputSchema).max(12).optional(),
  cards: z.array(PluginCardInputSchema).max(12).optional(),
  kb: PluginKbSlotConfigSchema.optional(),
  dataBus: PluginDataBusSlotSchema.optional(),
  quickPrompts: z.array(PluginQuickPromptSchema).max(6).optional(),
  aiWritePrompts: z.array(PluginAiWritePromptSchema).max(6).optional(),
  settings: z.record(z.string(), PluginSettingValueSchema).optional()
});

export type UpdatePluginInput = z.infer<typeof UpdatePluginInputSchema>;

export const PluginIngestCardItemSchema = z.object({
  cardId: safeIdSchema,
  operation: z.enum(['replace', 'merge', 'append', 'toggle']).default('replace'),
  payload: z.unknown()
});

export const PluginIngestDocItemSchema = z.object({
  externalId: z.string().trim().min(1).max(512),
  title: z.string().trim().min(1).max(300),
  content: z.string().min(1).max(200_000),
  sourceType: z.string().trim().min(1).max(64).optional(),
  author: z.string().trim().max(160).optional(),
  participants: z.array(z.string().trim().min(1).max(160)).max(200).optional(),
  occurredAt: z.string().trim().min(4).max(64).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).max(64).optional(),
  sourceUrl: z.string().trim().max(1024).optional(),
  mediaRefs: z
    .array(
      z
        .string()
        .trim()
        .refine((v) => isValidPluginMediaRef(v), 'Each mediaRef must match "media://<pluginId>/<assetId>".')
    )
    .max(32)
    .optional(),
  derivedFromDocId: safeIdSchema.optional(),
  parentEventId: z.string().trim().min(1).max(128).optional(),
  meta: z.record(z.unknown()).optional()
});

export const PluginIngestBodySchema = z
  .object({
    cards: z.array(PluginIngestCardItemSchema).max(24).default([]),
    documents: z.array(PluginIngestDocItemSchema).max(100).default([])
  })
  .refine(
    (b) => b.cards.length > 0 || b.documents.length > 0,
    'Ingest payload must contain at least one entry in "cards" or "documents".'
  );

export type PluginIngestBody = z.infer<typeof PluginIngestBodySchema>;

export interface PluginIngestResult {
  ok: true;
  pluginId: string;
  ingestedAt: string;
  stats: PluginIngestStats;
  updatedCardIds: string[];
  ingestedDocIds?: string[];
  emittedEventIds?: string[];
}

export const PluginNotifyInputSchema = z.object({
  title: z.string().trim().min(1, '通知标题不能为空').max(120),
  body: z.string().trim().min(1, '通知内容不能为空').max(4000),
  level: NotificationLevelSchema.default('info'),
  category: z.string().trim().max(64).optional(),
  url: z
    .string()
    .trim()
    .max(512)
    .refine((v) => !v || isHttpOrHttpsUrl(v), 'url must be http:// or https://')
    .optional(),
  dedupeKey: z.string().trim().max(120).optional(),
  cooldownMs: z.number().int().min(0).max(7 * 24 * 60 * 60 * 1000).optional(),
  channels: z.array(NotificationChannelIdSchema).min(1).optional(),
  force: z.boolean().default(false),
  delayMs: NotificationDelaySchema.optional(),
  scheduleId: NotificationScheduleIdSchema.optional()
});

export type PluginNotifyInput = z.input<typeof PluginNotifyInputSchema>;

export interface PluginNotifyAuthContext {
  token?: string | null;
  trustedFirstPartyLocal?: boolean;
}

export interface PluginRestartExecutionContext {
  pluginId: string;
  pluginDir: string;
  scriptPath: string;
  targetUrl: string;
  port: string;
  spaceDir: string;
  launchMode: 'restart' | 'auto-wake';
  env: NodeJS.ProcessEnv;
}

export type PluginRestartExecutor = (
  ctx: PluginRestartExecutionContext
) => Promise<{ stdout?: string; stderr?: string } | void>;

export type LoopbackPortIdleChecker = (
  hostname: string,
  port: number
) => Promise<boolean>;

const execFileAsync = promisify(execFile);
const DEFAULT_RESTART_SCRIPT_TIMEOUT_MS = 30_000;
const DEFAULT_RESTART_HEALTH_TIMEOUT_MS = 20_000;
const DEFAULT_RESTART_HEALTH_POLL_INTERVAL_MS = 350;
const DEFAULT_PORT_PROBE_TIMEOUT_MS = 450;

function parseUrlPortNumber(parsed: URL): number {
  if (parsed.port) {
    const num = Number(parsed.port);
    if (Number.isInteger(num) && num >= 1 && num <= 65535) {
      return num;
    }
  }
  return parsed.protocol === 'https:' ? 443 : 80;
}

async function probeSingleTcpLoopbackHost(
  host: string,
  port: number,
  timeoutMs = DEFAULT_PORT_PROBE_TIMEOUT_MS
): Promise<'occupied' | 'refused' | 'unavailable' | 'timeout'> {
  return await new Promise((resolve) => {
    let settled = false;
    const finish = (result: 'occupied' | 'refused' | 'unavailable' | 'timeout') => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };

    const socket = net.createConnection({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish('occupied'));
    socket.once('timeout', () => finish('timeout'));
    socket.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ECONNREFUSED') {
        finish('refused');
      } else if (
        err.code === 'EADDRNOTAVAIL' ||
        err.code === 'ENETUNREACH' ||
        err.code === 'EAFNOSUPPORT'
      ) {
        finish('unavailable');
      } else {
        finish('timeout');
      }
    });
  });
}

async function defaultCheckLoopbackPortIdle(
  hostname: string,
  port: number
): Promise<boolean> {
  const lower = hostname.toLowerCase();
  const hosts =
    lower === 'localhost'
      ? ['127.0.0.1', '::1']
      : lower === '::1' || lower === '[::1]'
        ? ['::1']
        : [hostname];

  const results = await Promise.all(
    hosts.map((host) => probeSingleTcpLoopbackHost(host, port))
  );
  if (results.some((r) => r === 'occupied' || r === 'timeout')) {
    return false;
  }
  return results.some((r) => r === 'refused');
}

export interface PluginManagerOptions {
  repoRoot: string;
  spaceDir: string;
  ingestDocuments: IngestDocumentsFn;
  kb?: KnowledgeBase;
  notificationHub?: NotificationHub;
  fetchFn?: typeof fetch;
  portIdleChecker?: LoopbackPortIdleChecker;
  restartServiceExecutor?: PluginRestartExecutor;
  restartHealthTimeoutMs?: number;
  restartHealthPollIntervalMs?: number;
  maxMediaBytes?: number;
  maxTotalMediaBytes?: number;
  webhookTimeoutMs?: number;
  webhookRetryDelaysMs?: readonly number[];
}

const ASSET_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};

function normalizeBentoCardsInput(
  cards: ReadonlyArray<z.infer<typeof PluginCardInputSchema>>
): PackCardDef[] {
  return cards.map((card) => {
    const dataFile =
      card.dataFile ??
      (card.mold === 'markdown-note' ? `${card.id}.md` : `${card.id}.json`);
    return PackCardDefSchema.parse({
      id: card.id,
      title: card.title,
      ...(card.subtitle ? { subtitle: card.subtitle } : {}),
      ...(card.eyebrow ? { eyebrow: card.eyebrow } : {}),
      ...(card.tone ? { tone: card.tone } : {}),
      mold: card.mold,
      dataFile,
      defaultSize: card.defaultSize ?? '1x1',
      homeFeatured: card.homeFeatured ?? true,
      ...(card.description ? { description: card.description } : {})
    });
  });
}

function validateSettingsPatch(
  manifest: PluginManifest,
  patchSettings: Record<string, string | number | boolean | null>
): void {
  for (const key of Object.keys(patchSettings)) {
    if (SECRET_SETTING_KEY_PATTERN.test(key)) {
      throw new SpaceOperationError(
        'SECRET_FIELD_FORBIDDEN',
        `Setting key "${key}" appears to be a secret/credential. Secrets cannot be stored in plugin state.json.`,
        { statusCode: 400 }
      );
    }
  }

  if (manifest.slots.settingsSchema.length > 0) {
    const fieldMap = new Map(manifest.slots.settingsSchema.map((f) => [f.key, f]));
    for (const [key, val] of Object.entries(patchSettings)) {
      const def = fieldMap.get(key);
      if (!def) {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          `Unknown setting "${key}" for plugin "${manifest.id}".`,
          { statusCode: 400 }
        );
      }
      if (val === null) continue;
      if (def.type === 'boolean' && typeof val !== 'boolean') {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          `Setting "${key}" must be a boolean.`,
          { statusCode: 400 }
        );
      }
      if (def.type === 'number' && typeof val !== 'number') {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          `Setting "${key}" must be a number.`,
          { statusCode: 400 }
        );
      }
      if (
        (def.type === 'text' || def.type === 'select' || def.type === 'url') &&
        typeof val !== 'string'
      ) {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          `Setting "${key}" must be a string.`,
          { statusCode: 400 }
        );
      }
      if (def.type === 'url' && typeof val === 'string' && val.trim() && !isHttpOrHttpsUrl(val)) {
        throw new SpaceOperationError(
          'VALIDATION_ERROR',
          `Setting "${key}" must be a valid http:// or https:// URL.`,
          { statusCode: 400 }
        );
      }
    }
  }
}

function hasSpaceLayout(spaceDir: string): boolean {
  return (
    fsSync.existsSync(path.join(spaceDir, 'profile.json')) &&
    fsSync.existsSync(path.join(spaceDir, 'layout.json'))
  );
}

export class PluginManager {
  private readonly repoRoot: string;
  private readonly spaceDir: string;
  private readonly ingestDocuments: IngestDocumentsFn;
  private readonly kb?: KnowledgeBase;
  private readonly notificationHub?: NotificationHub;
  private readonly fetchFn: typeof fetch;
  private readonly portIdleChecker?: LoopbackPortIdleChecker;
  private readonly restartServiceExecutor?: PluginRestartExecutor;
  private readonly restartHealthTimeoutMs: number;
  private readonly restartHealthPollIntervalMs: number;
  private readonly activeRestarts = new Map<string, Promise<PluginRestartResult>>();
  private readonly activeWakes = new Map<string, Promise<PluginWakeResult>>();
  readonly mediaStore: PluginMediaStore;
  readonly eventBus: PluginEventBus;

  constructor(options: PluginManagerOptions) {
    this.repoRoot = path.resolve(options.repoRoot);
    this.spaceDir = path.resolve(options.spaceDir);
    this.ingestDocuments = options.ingestDocuments;
    this.kb = options.kb;
    this.notificationHub = options.notificationHub;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.portIdleChecker = options.portIdleChecker;
    this.restartServiceExecutor = options.restartServiceExecutor;
    this.restartHealthTimeoutMs =
      options.restartHealthTimeoutMs ?? DEFAULT_RESTART_HEALTH_TIMEOUT_MS;
    this.restartHealthPollIntervalMs =
      options.restartHealthPollIntervalMs ?? DEFAULT_RESTART_HEALTH_POLL_INTERVAL_MS;
    this.mediaStore = createPluginMediaStore({
      spaceDir: this.spaceDir,
      maxBytes: options.maxMediaBytes,
      maxTotalBytes: options.maxTotalMediaBytes
    });
    this.eventBus = createPluginEventBus({
      spaceDir: this.spaceDir,
      webhookTimeoutMs: options.webhookTimeoutMs,
      webhookRetryDelaysMs: options.webhookRetryDelaysMs
    });
  }

  dispose(): void {
    this.eventBus.dispose();
  }

  private async readStates(pluginId: string): Promise<Record<string, PluginStateOverride>> {
    const { statesFile, issues } = await readPluginStatesFile(this.spaceDir);
    if (issues.some(i => (i.code === 'INVALID_STATE' || i.code === 'INVALID_REGISTRY') && (!i.id || i.id === pluginId))) {
      throw new SpaceOperationError('INVALID_PLUGIN_STATE', '插件配置无法读取，请在插件管理中查看故障详情。', { statusCode: 409 });
    }
    return statesFile.states;
  }

  private async writeStates(states: Record<string, PluginStateOverride>): Promise<void> {
    await writePluginStatesFile(this.spaceDir, states);
  }

  async listPlugins(): Promise<{ plugins: ResolvedPlugin[]; warnings: string[] }> {
    const { plugins: lookups, warnings } = await listAvailablePluginsWithWarnings(
      this.repoRoot,
      this.spaceDir
    );
    const resolved: ResolvedPlugin[] = [];
    for (const lookup of lookups) {
      const tokenMeta = await getPluginTokenMeta(this.spaceDir, lookup.manifest.id);
      resolved.push(buildResolvedPlugin(lookup, tokenMeta));
    }
    return { plugins: resolved, warnings };
  }

  async getPluginLookup(pluginId: string): Promise<PluginLookupResult | null> {
    return resolvePluginLookup(this.repoRoot, this.spaceDir, pluginId);
  }

  async getPlugin(pluginId: string): Promise<ResolvedPlugin | null> {
    const lookup = await this.getPluginLookup(pluginId);
    if (!lookup) return null;
    const tokenMeta = await getPluginTokenMeta(this.spaceDir, lookup.manifest.id);
    return buildResolvedPlugin(lookup, tokenMeta);
  }

  private async seedPluginCardData(
    manifest: PluginManifest,
    initialPayloads?: ReadonlyMap<string, AnyMoldPayload>
  ): Promise<void> {
    if (manifest.slots.bentoCards.length === 0) return;
    for (const card of manifest.slots.bentoCards) {
      const targetPath = resolveSafeChild(
        this.spaceDir,
        'data',
        manifest.id,
        card.dataFile
      );
      if (fsSync.existsSync(targetPath)) continue;
      const explicitPayload = initialPayloads?.get(card.id);
      if (explicitPayload !== undefined) {
        await writeCardDataFile(targetPath, card, explicitPayload);
        continue;
      }
      const initialPayload = buildEmptyMoldPayload(card, manifest.id);
      await writeCardDataFile(targetPath, card, initialPayload);
    }
  }

  private async syncPluginLayoutMembership(
    manifest: PluginManifest,
    source: PluginLookupResult['source'],
    enabled: boolean,
    autoPlaceOnBento = true,
    nextState?: PluginStateOverride
  ): Promise<boolean> {
    const hasCards = manifest.slots.bentoCards.length > 0;
    const seedMode = isCleanStartSpace(this.spaceDir) ? 'empty' : 'defaults';

    if (!hasSpaceLayout(this.spaceDir)) {
      if (enabled && hasCards && source !== 'registered') {
        await seedPackDefaultsIfMissing(this.repoRoot, this.spaceDir, manifest.id, seedMode);
      }
      return false;
    }

    const layoutPath = resolveSafeChild(this.spaceDir, 'layout.json');
    let currentLayoutRaw: {
      enabledPacks?: string[];
      bentoCards?: BentoCardPlacement[];
    };
    try {
      currentLayoutRaw = JSON.parse(await fs.readFile(layoutPath, 'utf-8'));
    } catch {
      return false;
    }

    const enabledPacks = Array.isArray(currentLayoutRaw.enabledPacks)
      ? currentLayoutRaw.enabledPacks
      : [];
    const bentoCards = Array.isArray(currentLayoutRaw.bentoCards)
      ? currentLayoutRaw.bentoCards
      : [];

    if (enabled && hasCards) {
      // Only pre-seed empty card files for user-registered plugins (which have no defaults/ dir).
      // Official and installed plugins rely on applyLayoutUpdate -> seedPackDefaultsIfMissing
      // so `plugins/<id>/defaults/*` seed files are copied into `my-space/data/<id>/` if missing.
      if (source === 'registered') {
        await this.seedPluginCardData(manifest);
      }
      const projected = pluginToPackManifest(manifest, source);
      if (!projected) return false;

      const patch: Parameters<typeof applyLayoutUpdate>[2] = {
        enablePacks: [manifest.id],
        seedMode
      };
      if (autoPlaceOnBento) {
        // Restore only this plugin's cards that still exist after an upgrade.
        const saved = nextState?.savedBentoCards?.filter(
          (card) => card.packId === manifest.id && projected.cards.some((c) => c.id === card.cardId)
        );
        patch.bentoCards = saved?.length && !enabledPacks.includes(manifest.id)
          ? [...bentoCards.filter((c) => c.packId !== manifest.id), ...saved]
          : planCustomPackBentoPlacements(bentoCards, projected, {
              fallbackFirstCard: false
            }).nextBentoCards;
        if (nextState) delete nextState.savedBentoCards;
      }
      await applyLayoutUpdate(this.repoRoot, this.spaceDir, patch);
      return true;
    }

    // Disabling or 0-card plugin: remove from enabledPacks & bentoCards cleanly if present
    const isInEnabled = enabledPacks.includes(manifest.id);
    const hasBentoEntries = bentoCards.some((c) => c.packId === manifest.id);
    if (!isInEnabled && !hasBentoEntries) {
      return false;
    }

    if (nextState && hasCards && isInEnabled) {
      nextState.savedBentoCards = bentoCards.filter((c) => c.packId === manifest.id);
    }
    const remainingEnabled = enabledPacks.filter((id) => id !== manifest.id);
    await applyLayoutUpdate(this.repoRoot, this.spaceDir, {
      enabledPacks: remainingEnabled,
      bentoCards: bentoCards.filter((c) => c.packId !== manifest.id)
    });
    return true;
  }

  async registerPlugin(rawInput: unknown): Promise<{
    plugin: ResolvedPlugin;
    ingestToken: string;
    layoutSynced: boolean;
  }> {
    const parsed = RegisterPluginInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        {
          statusCode: 400,
          issues: parsed.error.issues,
          correctionHint:
            '检查插件 ID（小写字母/数字/短横线）、工作区配置（molds 或 remote-url http/https）和卡片配置。'
        }
      );
    }

    const input = parsed.data;
    if (RESERVED_PLUGIN_IDS.has(input.id)) {
      throw new SpaceOperationError(
        'PLUGIN_ID_CONFLICT',
        `Plugin ID "${input.id}" is reserved by the workbench kernel.`,
        { statusCode: 409 }
      );
    }

    if (isReservedCatalogPluginPrefix(input.id)) {
      throw new SpaceOperationError(
        'PLUGIN_ID_CONFLICT',
        `Plugin ID "${input.id}" uses a reserved platform prefix ("core-", "official-", or "member-"). Choose a custom ID such as "hobby-..." or "my-...".`,
        { statusCode: 409 }
      );
    }

    const wsKind = input.slots.workspace?.kind ?? 'molds';
    if (wsKind === 'local-bundle') {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        'Local static bundle plugins ("local-bundle") must be placed under plugins/installed/<id>/ with a plugin.json manifest.',
        { statusCode: 400 }
      );
    }
    if (wsKind === 'builtin') {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        'Built-in native workspaces ("builtin") are reserved for official core plugins.',
        { statusCode: 400 }
      );
    }
    if (input.slots.workspace?.restartScript) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        'Workspace "restartScript" cannot be injected via HTTP registration; place the script and manifest directly in the local plugin directory.',
        { statusCode: 400 }
      );
    }

    if (wsKind === 'molds' && input.slots.bentoCards.length === 0) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        'Molds-based plugins must declare at least 1 card in slots.bentoCards (or configure slots.workspace.kind = "remote-url").',
        { statusCode: 400 }
      );
    }

    const normalizedCards = normalizeBentoCardsInput(input.slots.bentoCards);

    // Pre-validate any initialData payloads before acquiring lock or touching disk
    const initialPayloads = new Map<string, AnyMoldPayload>();
    for (let i = 0; i < input.slots.bentoCards.length; i += 1) {
      const rawCard = input.slots.bentoCards[i];
      const normCard = normalizedCards[i];
      if (rawCard.initialData !== undefined) {
        const check = validateMoldPayload(normCard.mold, rawCard.initialData);
        if (!check.success) {
          throw new SpaceOperationError(
            'VALIDATION_ERROR',
            `Card "${normCard.id}" initialData failed "${normCard.mold}" validation: ${check.error.message}`,
            { statusCode: 400, issues: check.error.issues }
          );
        }
        initialPayloads.set(normCard.id, check.data);
      }
    }

    return withSpaceLock(this.spaceDir, async () => {
      const scan = await listAvailablePluginsWithWarnings(this.repoRoot, this.spaceDir);
      const existingPlugin = scan.plugins.find(p => p.manifest.id === input.id);
      if (scan.issues.some(i => i.id === input.id || (!i.id && ['INVALID_STATE', 'INVALID_REGISTRY'].includes(i.code)))) {
        throw new SpaceOperationError('PLUGIN_ID_CONFLICT', '请先修复已有插件清单或状态文件，原数据已保留。', { statusCode: 409 });
      }
      if (existingPlugin) {
        throw new SpaceOperationError(
          'PLUGIN_ID_CONFLICT',
          `Plugin "${input.id}" already exists (source: ${existingPlugin.source}).`,
          { statusCode: 409 }
        );
      }

      const existingPacks = await listAvailablePacks(this.repoRoot, this.spaceDir);
      if (existingPacks.some((p) => p.manifest.id === input.id)) {
        throw new SpaceOperationError(
          'PLUGIN_ID_CONFLICT',
          `Plugin ID "${input.id}" collides with an existing board plugin.`,
          { statusCode: 409 }
        );
      }

      const defaultNav =
        input.slots.nav ?? (wsKind === 'remote-url' ? 'primary' : 'pack');
      const inferredCategory =
        input.category ?? (wsKind === 'remote-url' ? 'plugin' : 'custom');

      const manifest = PluginManifestSchema.parse({
        schemaVersion: PLUGIN_SCHEMA_VERSION,
        id: input.id,
        name: input.name,
        version: input.version,
        category: inferredCategory,
        icon: input.icon,
        ...(input.iconAsset ? { iconAsset: input.iconAsset } : {}),
        accentToken: input.accentToken,
        description: input.description,
        ...(input.author ? { author: input.author } : {}),
        ...(input.homepage ? { homepage: input.homepage } : {}),
        ...(input.aesthetic ? { aesthetic: input.aesthetic } : {}),
        crossPackLinks: input.crossPackLinks,
        connectorRefs: input.connectorRefs,
        slots: {
          nav: defaultNav,
          ...(input.slots.navLabel ? { navLabel: input.slots.navLabel } : {}),
          navOrder: input.slots.navOrder,
          workspace: input.slots.workspace ?? {
            kind: 'molds',
            useProxy: false,
            allowPopups: true,
            allowForms: true,
            allowDownloads: true
          },
          bentoCards: normalizedCards,
          ...(input.slots.kb ? { kb: input.slots.kb } : {}),
          ...(input.slots.dataBus ? { dataBus: input.slots.dataBus } : {}),
          settingsSchema: input.slots.settingsSchema,
          quickPrompts: input.slots.quickPrompts,
          ...(input.slots.aiWritePrompts && input.slots.aiWritePrompts.length > 0
            ? { aiWritePrompts: input.slots.aiWritePrompts }
            : {})
        },
        permissions: input.permissions
      });

      const states = await this.readStates(manifest.id);
      // Write canonical individual manifest `my-space/plugins/<id>/plugin.json`
      await writeUserPluginManifest(this.spaceDir, manifest);

      const now = new Date().toISOString();
      states[manifest.id] = {
        ...(states[manifest.id] ?? {}),
        enabled: input.enabled,
        updatedAt: now
      };
      await this.writeStates(states);

      await this.seedPluginCardData(manifest, initialPayloads);

      const ingestToken = generatePluginIngestToken();
      await writePluginTokenRecord(this.spaceDir, manifest.id, ingestToken);

      const layoutSynced = await this.syncPluginLayoutMembership(
        manifest,
        'registered',
        input.enabled,
        input.autoPlaceOnBento
      );

      const plugin = await this.getPlugin(manifest.id);
      if (!plugin) {
        throw new SpaceOperationError(
          'INTERNAL_ERROR',
          `Failed to load newly registered plugin "${manifest.id}".`,
          { statusCode: 500 }
        );
      }

      return { plugin, ingestToken, layoutSynced };
    });
  }

  async updatePlugin(
    pluginId: string,
    rawPatch: unknown
  ): Promise<{ plugin: ResolvedPlugin; layoutSynced: boolean }> {
    const idCheck = safeIdSchema.safeParse(pluginId);
    if (!idCheck.success) {
      throw new SpaceOperationError('VALIDATION_ERROR', `Invalid plugin ID "${pluginId}".`, {
        statusCode: 400
      });
    }

    const parsed = UpdatePluginInputSchema.safeParse(rawPatch);
    if (!parsed.success) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        { statusCode: 400, issues: parsed.error.issues }
      );
    }
    const patch = parsed.data;

    return withSpaceLock(this.spaceDir, async () => {
      const lookup = await this.getPluginLookup(pluginId);
      if (!lookup) {
        throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`, {
          statusCode: 404
        });
      }

      if (patch.settings !== undefined) {
        validateSettingsPatch(lookup.manifest, patch.settings);
      }

      const states = await this.readStates(pluginId);
      const now = new Date().toISOString();
      const prevState: PluginStateOverride = states[pluginId] ?? {
        enabled: lookup.enabled
      };
      const nextEnabled = patch.enabled ?? lookup.enabled;

      const mergedSettings =
        patch.settings !== undefined
          ? { ...(prevState.settings ?? {}), ...patch.settings }
          : prevState.settings;

      const nextState: PluginStateOverride = {
        ...prevState,
        enabled: nextEnabled,
        ...(mergedSettings ? { settings: mergedSettings } : {}),
        updatedAt: now
      };

      let updatedManifest = lookup.manifest;
      const incomingCards = patch.bentoCards ?? patch.cards;

      if (lookup.source === 'registered') {
        const nextCards =
          incomingCards !== undefined
            ? normalizeBentoCardsInput(incomingCards)
            : lookup.manifest.slots.bentoCards;

        let nextWorkspace = lookup.manifest.slots.workspace
          ? { ...lookup.manifest.slots.workspace }
          : undefined;

        if (nextWorkspace && nextWorkspace.kind === 'remote-url') {
          if (patch.url !== undefined) nextWorkspace.url = patch.url;
          if (patch.healthUrl === null || patch.healthUrl === '') {
            delete nextWorkspace.healthUrl;
          } else if (patch.healthUrl !== undefined) {
            nextWorkspace.healthUrl = patch.healthUrl;
          }
          if (patch.useProxy !== undefined) nextWorkspace.useProxy = patch.useProxy;
          if (patch.autoStart !== undefined) nextWorkspace.autoStart = patch.autoStart;
          if (patch.offlineHint === null || patch.offlineHint === '') {
            delete nextWorkspace.offlineHint;
          } else if (patch.offlineHint !== undefined) {
            nextWorkspace.offlineHint = patch.offlineHint;
          }
        } else if (patch.url) {
          nextWorkspace = {
            kind: 'remote-url',
            url: patch.url,
            ...(patch.healthUrl ? { healthUrl: patch.healthUrl } : {}),
            useProxy: patch.useProxy ?? false,
            ...(patch.autoStart !== undefined ? { autoStart: patch.autoStart } : {}),
            ...(patch.offlineHint ? { offlineHint: patch.offlineHint } : {}),
            allowPopups: true,
            allowForms: true,
            allowDownloads: true
          };
        }

        const nextCategory =
          nextWorkspace?.kind === 'remote-url'
            ? 'plugin'
            : resolvePluginCategory(lookup.manifest, lookup.source);

        const nextSlots = {
          ...lookup.manifest.slots,
          ...(patch.nav !== undefined ? { nav: patch.nav } : {}),
          ...(patch.navLabel === null || patch.navLabel === ''
            ? { navLabel: undefined }
            : patch.navLabel !== undefined
              ? { navLabel: patch.navLabel }
              : {}),
          ...(nextWorkspace ? { workspace: nextWorkspace } : {}),
          bentoCards: nextCards,
          ...(patch.kb !== undefined ? { kb: patch.kb } : {}),
          ...(patch.dataBus !== undefined ? { dataBus: patch.dataBus } : {}),
          ...(patch.quickPrompts !== undefined ? { quickPrompts: patch.quickPrompts } : {}),
          ...(patch.aiWritePrompts !== undefined ? { aiWritePrompts: patch.aiWritePrompts } : {})
        };

        updatedManifest = PluginManifestSchema.parse({
          ...lookup.manifest,
          category: nextCategory,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
          ...(patch.accentToken !== undefined ? { accentToken: patch.accentToken } : {}),
          slots: nextSlots
        });

        // Clear redundant overrides on registered plugins since manifest holds canonical values
        delete nextState.navOverride;
        delete nextState.navLabelOverride;
        delete nextState.urlOverride;
        delete nextState.healthUrlOverride;
        delete nextState.useProxyOverride;
        delete nextState.autoStartOverride;

        // Upgrade any legacy custom-pack or legacy registry entry transparently to `my-space/plugins/<id>/plugin.json`
        await writeUserPluginManifest(this.spaceDir, updatedManifest);
        if (lookup.isLegacyPack) {
          await fs
            .rm(resolveSafeChild(this.spaceDir, 'custom-packs', `${pluginId}.json`), {
              force: true
            })
            .catch(() => undefined);
        }
      } else {
        // Official / installed directory plugins store user overrides exclusively in `my-space/plugins/state.json`
        if (patch.nav !== undefined) nextState.navOverride = patch.nav;
        if (patch.navLabel === null || patch.navLabel === '') {
          delete nextState.navLabelOverride;
        } else if (patch.navLabel !== undefined) {
          nextState.navLabelOverride = patch.navLabel;
        }
        if (patch.url !== undefined) nextState.urlOverride = patch.url;
        if (patch.healthUrl === null || patch.healthUrl === '') {
          delete nextState.healthUrlOverride;
        } else if (patch.healthUrl !== undefined) {
          nextState.healthUrlOverride = patch.healthUrl;
        }
        if (patch.useProxy !== undefined) nextState.useProxyOverride = patch.useProxy;
        if (patch.autoStart !== undefined) nextState.autoStartOverride = patch.autoStart;
      }

      // Commit the matching state only after the layout update succeeds.
      const layoutSynced = await this.syncPluginLayoutMembership(
        updatedManifest,
        lookup.source,
        nextEnabled,
        true,
        nextState
      );

      states[pluginId] = nextState;
      await this.writeStates(states);
      if (lookup.source === 'registered' && !lookup.pluginDir && !lookup.isLegacyPack) {
        await removeLegacyRegistryEntry(this.spaceDir, pluginId);
      }

      const plugin = await this.getPlugin(pluginId);
      if (!plugin) {
        throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`, {
          statusCode: 404
        });
      }
      return { plugin, layoutSynced };
    });
  }

  async unregisterPlugin(
    pluginId: string,
    expectedSource = 'registered'
  ): Promise<{ ok: true; pluginId: string }> {
    const idCheck = safeIdSchema.safeParse(pluginId);
    if (!idCheck.success) {
      throw new SpaceOperationError('VALIDATION_ERROR', `Invalid plugin ID "${pluginId}".`, {
        statusCode: 400
      });
    }

    return withSpaceLock(this.spaceDir, async () => {
      const lookup = await this.getPluginLookup(pluginId);
      if (!lookup) {
        throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`, {
          statusCode: 404
        });
      }
      // A stale request for a user board must never uninstall a same-ID extension.
      if (lookup.source === 'official' || lookup.source !== expectedSource) {
        throw new SpaceOperationError(
          'PLUGIN_NOT_REMOVABLE',
          lookup.source === 'official' ? '官方内置插件只能关闭。' : '插件来源不匹配，请刷新后重试。',
          { statusCode: 400 }
        );
      }

      const states = await this.readStates(pluginId);
      await this.eventBus.checkCursorStore();
      // Discovery skips dot directories. Keep the full extension recoverable and
      // free up its original directory for a future installation.
      let archivedDir: string | undefined;
      if (lookup.source === 'installed') {
        const parent = resolveInstalledAssetsDir(
          this.repoRoot,
          lookup.isLegacyPack ? 'packs' : 'plugins'
        );
        const installedDir = resolveSafeChild(parent, pluginId);
        if (lookup.pluginDir !== installedDir) {
          throw new SecurityError('插件目录与插件 ID 不匹配。');
        }
        archivedDir = resolveSafeChild(parent, `.removed-${pluginId}-${randomUUID()}`);
        await fs.rename(installedDir, archivedDir);
      }

      try {
        await this.syncPluginLayoutMembership(lookup.manifest, lookup.source, false, false);
        if (lookup.source === 'registered') {
          await deleteUserPluginFiles(this.spaceDir, pluginId);
        }

        delete states[pluginId];
        await this.writeStates(states);
        await deletePluginTokenRecord(this.spaceDir, pluginId);
        await this.eventBus.deleteCursor(pluginId);
        this.notificationHub?.cancelPluginSchedules(pluginId);
      } catch (err) {
        if (archivedDir && lookup.pluginDir) await fs.rename(archivedDir, lookup.pluginDir);
        throw err;
      }

      return { ok: true, pluginId };
    });
  }

  async rotateIngestToken(
    pluginId: string
  ): Promise<{ plugin: ResolvedPlugin; ingestToken: string }> {
    const lookup = await this.getPluginLookup(pluginId);
    if (!lookup) {
      throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`, {
        statusCode: 404
      });
    }
    if (!supportsPluginIngest(lookup.manifest) || isEncryptedLocalPlugin(lookup.manifest)) {
      throw new SpaceOperationError(
        'INGEST_NOT_SUPPORTED',
        `插件「${lookup.manifest.name}」为本地物理隔离工作区，不支持外部数据推送与 Token。`,
        { statusCode: 400 }
      );
    }
    const ingestToken = generatePluginIngestToken();
    await writePluginTokenRecord(this.spaceDir, pluginId, ingestToken);
    const plugin = await this.getPlugin(pluginId);
    if (!plugin) {
      throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`, {
        statusCode: 404
      });
    }
    return { plugin, ingestToken };
  }

  async revokeIngestToken(
    pluginId: string
  ): Promise<{ plugin: ResolvedPlugin }> {
    const idCheck = safeIdSchema.safeParse(pluginId);
    if (!idCheck.success) {
      throw new SpaceOperationError('VALIDATION_ERROR', `Invalid plugin ID "${pluginId}".`, {
        statusCode: 400
      });
    }
    const lookup = await this.getPluginLookup(pluginId);
    if (!lookup) {
      throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`, {
        statusCode: 404
      });
    }
    await deletePluginTokenRecord(this.spaceDir, pluginId);
    const plugin = await this.getPlugin(pluginId);
    if (!plugin) {
      throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`, {
        statusCode: 404
      });
    }
    return { plugin };
  }

  async checkHealth(pluginId: string): Promise<PluginHealthResult> {
    const startedAt = Date.now();
    const checkedAt = new Date().toISOString();
    const lookup = await this.getPluginLookup(pluginId);
    if (!lookup) {
      throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`, {
        statusCode: 404
      });
    }

    const tokenMeta = await getPluginTokenMeta(this.spaceDir, pluginId);
    const resolved = buildResolvedPlugin(lookup, tokenMeta);
    const ws = resolved.effectiveWorkspace;

    if (!ws || ws.kind === 'molds') {
      return {
        ok: true,
        pluginId,
        online: true,
        kind: 'molds',
        latencyMs: Date.now() - startedAt,
        checkedAt,
        message: '内置模具视图就绪'
      };
    }

    if (ws.kind === 'builtin') {
      return {
        ok: true,
        pluginId,
        online: true,
        kind: 'builtin',
        latencyMs: Date.now() - startedAt,
        checkedAt,
        message: '内置核心工作区就绪'
      };
    }

    if (ws.kind === 'local-bundle') {
      try {
        const entry = ws.bundleEntry ?? 'web/index.html';
        await this.resolveLocalBundleAsset(pluginId, entry);
        return {
          ok: true,
          pluginId,
          online: true,
          kind: 'local-bundle',
          targetUrl: resolved.workspaceSrc ?? undefined,
          latencyMs: Date.now() - startedAt,
          checkedAt,
          message: `本地静态包入口 ${entry} 就绪`
        };
      } catch (err) {
        return {
          ok: true,
          pluginId,
          online: false,
          kind: 'local-bundle',
          latencyMs: Date.now() - startedAt,
          checkedAt,
          message: err instanceof Error ? err.message : '本地静态包入口文件缺失'
        };
      }
    }

    const targetUrl = resolvePluginHealthTargetUrl(ws);
    if (!targetUrl) {
      return {
        ok: true,
        pluginId,
        online: false,
        kind: 'remote-url',
        latencyMs: Date.now() - startedAt,
        checkedAt,
        message: '未配置有效的外部服务 URL'
      };
    }

    const loopbackInfo =
      ws.url && isLoopbackWorkspaceUrl(ws.url)
        ? (() => {
            try {
              const parsed = new URL(ws.url);
              return { hostname: parsed.hostname, port: parseUrlPortNumber(parsed) };
            } catch {
              return null;
            }
          })()
        : null;

    const probePortIdleIfLoopback = async (): Promise<{
      portIdle?: boolean;
      port?: number;
    }> => {
      if (!loopbackInfo) return {};
      const idle = await this.checkLoopbackPortIdle(loopbackInfo.hostname, loopbackInfo.port);
      return { portIdle: idle, port: loopbackInfo.port };
    };

    try {
      const response = await this.fetchFn(targetUrl, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(4000)
      });
      const latencyMs = Date.now() - startedAt;
      const status = response.status;
      // Drain body quietly to avoid dangling sockets
      await response.body?.cancel?.().catch(() => undefined);

      if (status >= 200 && status < 400) {
        return {
          ok: true,
          pluginId,
          online: true,
          kind: 'remote-url',
          targetUrl,
          statusCode: status,
          ...(loopbackInfo ? { portIdle: false, port: loopbackInfo.port } : {}),
          latencyMs,
          checkedAt,
          message: `外部服务在线（HTTP ${status}，${latencyMs}ms）`
        };
      }

      if (status === 401 || status === 403) {
        return {
          ok: true,
          pluginId,
          online: true,
          kind: 'remote-url',
          targetUrl,
          statusCode: status,
          ...(loopbackInfo ? { portIdle: false, port: loopbackInfo.port } : {}),
          latencyMs,
          checkedAt,
          message: `外部服务在线（需认证，HTTP ${status}）`
        };
      }

      const portMeta = await probePortIdleIfLoopback();
      return {
        ok: true,
        pluginId,
        online: false,
        kind: 'remote-url',
        targetUrl,
        statusCode: status,
        ...portMeta,
        latencyMs,
        checkedAt,
        message: `外部服务返回异常状态（HTTP ${status}）`
      };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      const reason =
        err instanceof Error && err.name === 'TimeoutError'
          ? '连接超时（4s）'
          : err instanceof Error
            ? err.message
            : '无法连接到外部服务';
      const portMeta = await probePortIdleIfLoopback();
      return {
        ok: true,
        pluginId,
        online: false,
        kind: 'remote-url',
        targetUrl,
        ...portMeta,
        latencyMs,
        checkedAt,
        message: `外部服务离线或不可达：${reason}`
      };
    }
  }

  private async checkLoopbackPortIdle(hostname: string, port: number): Promise<boolean> {
    if (this.portIdleChecker) {
      return this.portIdleChecker(hostname, port);
    }
    return defaultCheckLoopbackPortIdle(hostname, port);
  }

  async resolveLocalBundleAsset(
    pluginId: string,
    relAssetPath: string
  ): Promise<{ filePath: string; contentType: string }> {
    const lookup = await this.getPluginLookup(pluginId);
    if (!lookup) {
      throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`, {
        statusCode: 404
      });
    }
    if (!lookup.pluginDir || lookup.manifest.slots.workspace?.kind !== 'local-bundle') {
      throw new SpaceOperationError(
        'NOT_LOCAL_BUNDLE',
        `Plugin "${pluginId}" is not a local-bundle plugin.`,
        { statusCode: 400 }
      );
    }

    const cleaned = relAssetPath.replace(/^\/+/, '').trim();
    if (!cleaned || cleaned.includes('\0') || cleaned.includes('\\')) {
      throw new SecurityError(`Invalid plugin asset path "${relAssetPath}".`);
    }

    const segments = cleaned.split('/');
    for (const seg of segments) {
      if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) {
        throw new SecurityError(`Unsafe plugin asset segment "${seg}".`);
      }
    }
    if (segments.length === 1 && segments[0] === 'plugin.json') {
      throw new SecurityError('Direct access to plugin.json via assets endpoint is forbidden.');
    }

    const candidate = resolveSafeChild(lookup.pluginDir, ...segments);
    let realBase: string;
    let realTarget: string;
    try {
      [realBase, realTarget] = await Promise.all([
        fs.realpath(lookup.pluginDir),
        fs.realpath(candidate)
      ]);
    } catch {
      throw new SpaceOperationError(
        'ASSET_NOT_FOUND',
        `Asset "${cleaned}" not found for plugin "${pluginId}".`,
        { statusCode: 404 }
      );
    }

    const basePrefix = realBase.endsWith(path.sep) ? realBase : realBase + path.sep;
    if (!realTarget.startsWith(basePrefix)) {
      throw new SecurityError(`Plugin asset symlink escapes directory of "${pluginId}".`);
    }

    const stat = await fs.stat(realTarget);
    if (!stat.isFile()) {
      throw new SpaceOperationError(
        'ASSET_NOT_FOUND',
        `Asset "${cleaned}" is not a file.`,
        { statusCode: 404 }
      );
    }

    const ext = path.extname(realTarget).toLowerCase();
    return {
      filePath: realTarget,
      contentType: ASSET_MIME_TYPES[ext] ?? 'application/octet-stream'
    };
  }

  private async resolveRestartScriptPath(
    pluginId: string,
    pluginDir: string,
    restartScript: string
  ): Promise<{ realPluginDir: string; realScriptPath: string }> {
    const cleaned = restartScript.trim();
    if (!isSafeRestartScriptRelativePath(cleaned)) {
      throw new SecurityError(
        `Unsafe plugin restartScript "${restartScript}" for plugin "${pluginId}".`
      );
    }

    const segments = cleaned.split('/');
    const candidate = resolveSafeChild(pluginDir, ...segments);
    let realPluginDir: string;
    let realScriptPath: string;
    try {
      [realPluginDir, realScriptPath] = await Promise.all([
        fs.realpath(pluginDir),
        fs.realpath(candidate)
      ]);
    } catch {
      throw new SpaceOperationError(
        'RESTART_SCRIPT_NOT_FOUND',
        `未找到插件「${pluginId}」声明的重启脚本：${cleaned}`,
        { statusCode: 404 }
      );
    }

    const basePrefix = realPluginDir.endsWith(path.sep)
      ? realPluginDir
      : realPluginDir + path.sep;
    if (!realScriptPath.startsWith(basePrefix)) {
      throw new SecurityError(
        `Plugin restartScript symlink escapes directory of "${pluginId}".`
      );
    }

    const stat = await fs.stat(realScriptPath);
    if (!stat.isFile()) {
      throw new SpaceOperationError(
        'RESTART_SCRIPT_NOT_FOUND',
        `插件「${pluginId}」的重启脚本路径不是普通文件：${cleaned}`,
        { statusCode: 404 }
      );
    }

    return { realPluginDir, realScriptPath };
  }

  private async executeRestartScript(
    ctx: PluginRestartExecutionContext
  ): Promise<void> {
    if (this.restartServiceExecutor) {
      await this.restartServiceExecutor(ctx);
      return;
    }

    const ext = path.extname(ctx.scriptPath).toLowerCase();
    let command: string;
    let args: string[];
    if (ext === '.mjs' || ext === '.js') {
      command = process.execPath;
      args = [ctx.scriptPath];
    } else if (ext === '.sh' || ext === '.command') {
      if (process.platform === 'win32') {
        throw new SpaceOperationError(
          'RESTART_UNSUPPORTED_PLATFORM',
          `当前系统（Windows）不支持直接执行 ${ext} 重启脚本，请改为提供 .mjs 脚本。`,
          { statusCode: 400 }
        );
      }
      command = '/bin/bash';
      args = [ctx.scriptPath];
    } else {
      throw new SecurityError(`Unsupported restartScript extension "${ext}".`);
    }

    await execFileAsync(command, args, {
      cwd: ctx.pluginDir,
      env: ctx.env,
      timeout: DEFAULT_RESTART_SCRIPT_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
      windowsHide: true
    });
  }

  private async waitForPluginOnline(pluginId: string): Promise<PluginHealthResult> {
    const deadline = Date.now() + Math.max(0, this.restartHealthTimeoutMs);
    let lastHealth = await this.checkHealth(pluginId);
    while (!lastHealth.online && Date.now() < deadline) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.max(25, this.restartHealthPollIntervalMs))
      );
      lastHealth = await this.checkHealth(pluginId);
    }
    return lastHealth;
  }

  private async resolveLocalServiceLaunchTarget(
    pluginId: string,
    mode: 'restart' | 'auto-wake'
  ): Promise<{
    lookup: PluginLookupResult;
    targetUrl: string;
    hostname: string;
    port: number;
    realPluginDir: string;
    realScriptPath: string;
    autoStartDisabled: boolean;
  }> {
    const lookup = await this.getPluginLookup(pluginId);
    if (!lookup) {
      throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`, {
        statusCode: 404
      });
    }
    if (!lookup.enabled) {
      throw new SpaceOperationError(
        'PLUGIN_DISABLED',
        `插件「${lookup.manifest.name}」当前未启用，无法${mode === 'auto-wake' ? '唤起' : '重启'}其本地服务。`,
        { statusCode: 400 }
      );
    }

    const tokenMeta = await getPluginTokenMeta(this.spaceDir, pluginId);
    const resolved = buildResolvedPlugin(lookup, tokenMeta);
    const ws = resolved.effectiveWorkspace;

    if (
      !lookup.pluginDir ||
      (lookup.source !== 'installed' &&
        lookup.source !== 'official' &&
        lookup.source !== 'registered') ||
      !ws ||
      ws.kind !== 'remote-url' ||
      !ws.url ||
      !ws.restartScript
    ) {
      throw new SpaceOperationError(
        'RESTART_NOT_SUPPORTED',
        `插件「${lookup.manifest.name}」未配置本机启动/重启脚本。`,
        { statusCode: 400 }
      );
    }

    if (!isLoopbackWorkspaceUrl(ws.url)) {
      throw new SecurityError(
        `Only loopback remote-url plugins may execute a local restartScript (plugin "${pluginId}").`
      );
    }

    if (mode === 'auto-wake' && ws.autoStart === false) {
      throw new SpaceOperationError(
        'AUTO_START_DISABLED',
        `插件「${lookup.manifest.name}」已关闭进入时自动唤起，请手动点击「一键启动服务」。`,
        { statusCode: 409 }
      );
    }

    const { realPluginDir, realScriptPath } = await this.resolveRestartScriptPath(
      pluginId,
      lookup.pluginDir,
      ws.restartScript
    );

    const parsedUrl = new URL(ws.url);
    const port = parseUrlPortNumber(parsedUrl);
    return {
      lookup,
      targetUrl: ws.url,
      hostname: parsedUrl.hostname,
      port,
      realPluginDir,
      realScriptPath,
      autoStartDisabled: ws.autoStart === false
    };
  }

  private async runLocalServiceScript(
    target: {
      lookup: PluginLookupResult;
      targetUrl: string;
      port: number;
      realPluginDir: string;
      realScriptPath: string;
    },
    launchMode: 'restart' | 'auto-wake'
  ): Promise<void> {
    const pluginId = target.lookup.manifest.id;
    const portStr = String(target.port);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CZERO_PLUGIN_ID: pluginId,
      CZERO_PLUGIN_DIR: target.realPluginDir,
      CZERO_PLUGIN_URL: target.targetUrl,
      CZERO_PLUGIN_PORT: portStr,
      CZERO_PLUGIN_LAUNCH_MODE: launchMode,
      CZERO_WORKBENCH_SPACE_DIR: this.spaceDir
    };

    try {
      await this.executeRestartScript({
        pluginId,
        pluginDir: target.realPluginDir,
        scriptPath: target.realScriptPath,
        targetUrl: target.targetUrl,
        port: portStr,
        spaceDir: this.spaceDir,
        launchMode,
        env
      });
    } catch (err) {
      if (err instanceof SpaceOperationError || err instanceof SecurityError) {
        throw err;
      }
      const execErr = err as Error & { stderr?: string | Buffer; stdout?: string | Buffer };
      const rawDetail =
        (typeof execErr.stderr === 'string'
          ? execErr.stderr
          : Buffer.isBuffer(execErr.stderr)
            ? execErr.stderr.toString('utf-8')
            : '') ||
        (typeof execErr.stdout === 'string'
          ? execErr.stdout
          : Buffer.isBuffer(execErr.stdout)
            ? execErr.stdout.toString('utf-8')
            : '') ||
        execErr.message ||
        String(err);
      const detail = rawDetail.trim().slice(-300);
      const verb = launchMode === 'auto-wake' ? '自动唤起' : '重启';
      throw new SpaceOperationError(
        launchMode === 'auto-wake' ? 'WAKE_FAILED' : 'RESTART_FAILED',
        `${verb}「${target.lookup.manifest.name}」本地服务失败${detail ? `：${detail}` : ''}`,
        { statusCode: 500 }
      );
    }
  }

  async wakeService(pluginId: string): Promise<PluginWakeResult> {
    const idCheck = safeIdSchema.safeParse(pluginId);
    if (!idCheck.success) {
      throw new SpaceOperationError('VALIDATION_ERROR', `Invalid plugin ID "${pluginId}".`, {
        statusCode: 400
      });
    }

    const inFlightWake = this.activeWakes.get(pluginId);
    if (inFlightWake) {
      return inFlightWake;
    }

    const inFlightRestart = this.activeRestarts.get(pluginId);
    if (inFlightRestart) {
      const startedAt = Date.now();
      const restartOutcome = await inFlightRestart;
      return {
        ok: true,
        pluginId,
        action: 'started',
        woken: true,
        portIdle: false,
        port: restartOutcome.health.port,
        checkedAt: restartOutcome.restartedAt,
        durationMs: Date.now() - startedAt,
        message: restartOutcome.message,
        health: restartOutcome.health
      };
    }

    const task = (async (): Promise<PluginWakeResult> => {
      const startedAt = Date.now();
      const target = await this.resolveLocalServiceLaunchTarget(pluginId, 'auto-wake');

      const initialHealth = await this.checkHealth(pluginId);
      if (initialHealth.online) {
        return {
          ok: true,
          pluginId,
          action: 'already-online',
          woken: false,
          portIdle: false,
          port: target.port,
          checkedAt: new Date().toISOString(),
          durationMs: Date.now() - startedAt,
          message: `「${target.lookup.manifest.name}」服务已在线（端口 ${target.port}）`,
          health: initialHealth
        };
      }

      const portIdle = await this.checkLoopbackPortIdle(target.hostname, target.port);
      if (!portIdle) {
        return {
          ok: true,
          pluginId,
          action: 'skipped-port-occupied',
          woken: false,
          portIdle: false,
          port: target.port,
          checkedAt: new Date().toISOString(),
          durationMs: Date.now() - startedAt,
          message: `端口 ${target.port} 当前已被其他进程或异常服务占用，已跳过自动唤起以免影响现有进程；如确认需要重启，请手动点击「重新启动」。`,
          health: {
            ...initialHealth,
            portIdle: false,
            port: target.port
          }
        };
      }

      await this.runLocalServiceScript(target, 'auto-wake');

      const health = await this.waitForPluginOnline(pluginId);
      const durationMs = Date.now() - startedAt;
      if (!health.online) {
        throw new SpaceOperationError(
          'WAKE_HEALTH_TIMEOUT',
          `自动唤起脚本已执行，但「${target.lookup.manifest.name}」（端口 ${target.port}）仍未就绪：${health.message}`,
          { statusCode: 503 }
        );
      }

      return {
        ok: true,
        pluginId,
        action: 'started',
        woken: true,
        portIdle: false,
        port: target.port,
        checkedAt: new Date().toISOString(),
        durationMs,
        message: `已自动唤起「${target.lookup.manifest.name}」本地服务（端口 ${target.port}）`,
        health
      };
    })();

    this.activeWakes.set(pluginId, task);
    try {
      return await task;
    } finally {
      this.activeWakes.delete(pluginId);
    }
  }

  async restartService(pluginId: string): Promise<PluginRestartResult> {
    const idCheck = safeIdSchema.safeParse(pluginId);
    if (!idCheck.success) {
      throw new SpaceOperationError('VALIDATION_ERROR', `Invalid plugin ID "${pluginId}".`, {
        statusCode: 400
      });
    }

    const inFlight = this.activeRestarts.get(pluginId);
    if (inFlight) {
      return inFlight;
    }

    const task = (async (): Promise<PluginRestartResult> => {
      const startedAt = Date.now();
      const target = await this.resolveLocalServiceLaunchTarget(pluginId, 'restart');

      // Wait briefly for any concurrent auto-wake to settle before forcing a manual restart
      const activeWake = this.activeWakes.get(pluginId);
      if (activeWake) {
        await activeWake.catch(() => undefined);
      }

      await this.runLocalServiceScript(target, 'restart');

      const health = await this.waitForPluginOnline(pluginId);
      const durationMs = Date.now() - startedAt;
      if (!health.online) {
        throw new SpaceOperationError(
          'RESTART_HEALTH_TIMEOUT',
          `重启脚本已执行，但「${target.lookup.manifest.name}」（端口 ${target.port}）仍未就绪：${health.message}`,
          { statusCode: 503 }
        );
      }

      return {
        ok: true,
        pluginId,
        restartedAt: new Date().toISOString(),
        durationMs,
        message: `「${target.lookup.manifest.name}」服务已重启并在线（端口 ${target.port}）`,
        health
      };
    })();

    this.activeRestarts.set(pluginId, task);
    try {
      return await task;
    } finally {
      this.activeRestarts.delete(pluginId);
    }
  }

  private async authenticatePlugin(
    pluginId: string,
    token: string | null | undefined
  ): Promise<PluginLookupResult> {
    const idCheck = safeIdSchema.safeParse(pluginId);
    if (!idCheck.success) {
      throw new SpaceOperationError('VALIDATION_ERROR', `Invalid plugin ID "${pluginId}".`, {
        statusCode: 400
      });
    }

    const lookup = await this.getPluginLookup(pluginId);
    if (!lookup) {
      throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`, {
        statusCode: 404
      });
    }

    const tokenOk = await verifyPluginIngestToken(this.spaceDir, pluginId, token);
    if (!tokenOk) {
      throw new SpaceOperationError(
        'INVALID_PLUGIN_TOKEN',
        `Invalid or missing ingest token for plugin "${pluginId}".`,
        { statusCode: 401 }
      );
    }

    if (!lookup.enabled) {
      throw new SpaceOperationError(
        'PLUGIN_DISABLED',
        `Plugin "${pluginId}" is currently disabled.`,
        { statusCode: 403 }
      );
    }

    return lookup;
  }

  private async dispatchBusEventToWebhooks(event: PluginBusEvent): Promise<void> {
    const { plugins } = await listAvailablePluginsWithWarnings(this.repoRoot, this.spaceDir);
    const targets: WebhookConsumerTarget[] = [];

    for (const candidate of plugins) {
      if (!candidate.enabled) continue;
      if (candidate.manifest.id === event.sourcePluginId) continue;
      const consumes = candidate.manifest.slots.dataBus?.consumes;
      if (!consumes || consumes.length === 0) continue;
      const hasWebhookRule = consumes.some(
        (rule) => (rule.delivery === 'webhook' || rule.delivery === 'both') && Boolean(rule.webhookPath)
      );
      if (!hasWebhookRule) continue;

      const tokenRec = await readPluginTokenRecord(this.spaceDir, candidate.manifest.id).catch(
        () => null
      );
      const resolved = buildResolvedPlugin(candidate);
      targets.push({
        manifest: candidate.manifest,
        effectiveWorkspace: resolved.effectiveWorkspace,
        token: tokenRec?.token ?? null
      });
    }

    if (targets.length > 0) {
      this.eventBus.dispatchWebhooks(event, targets, this.fetchFn);
    }
  }

  private sanitizeDocMetaForCaller(
    callerManifest: PluginManifest,
    doc: StoredDocument
  ): StoredDocument {
    const rawRefs = doc.meta?.mediaRefs;
    if (!Array.isArray(rawRefs) || rawRefs.length === 0) {
      return doc;
    }
    const filteredRefs: string[] = [];
    for (const item of rawRefs) {
      if (typeof item !== 'string') continue;
      const parsed = parsePluginMediaRef(item);
      if (!parsed) continue;
      if (
        canPluginReadMediaAsset(callerManifest, {
          pluginId: parsed.pluginId,
          dataType: doc.sourceType
        })
      ) {
        filteredRefs.push(parsed.normalized);
      }
    }
    if (filteredRefs.length === rawRefs.length) {
      return doc;
    }
    const nextMeta = { ...doc.meta };
    if (filteredRefs.length > 0) {
      nextMeta.mediaRefs = filteredRefs;
    } else {
      delete nextMeta.mediaRefs;
    }
    return {
      ...doc,
      meta: nextMeta
    };
  }

  async uploadMediaFromStream(
    pluginId: string,
    token: string | null | undefined,
    stream: NodeJS.ReadableStream,
    options: PutPluginMediaOptions = {}
  ): Promise<{ ok: true; asset: PluginMediaAssetMeta; deduplicated: boolean }> {
    const lookup = await this.authenticatePlugin(pluginId, token);
    const perms = new Set(lookup.manifest.permissions);
    if (!perms.has('media:write:self')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not have "media:write:self" permission.`,
        { statusCode: 403 }
      );
    }
    const result = await this.mediaStore.putFromStream(pluginId, stream, options);
    return {
      ok: true,
      asset: result.asset,
      deduplicated: result.deduplicated
    };
  }

  async listOwnMedia(
    pluginId: string,
    token: string | null | undefined,
    options?: { limit?: number }
  ): Promise<{ ok: true; pluginId: string; assets: PluginMediaAssetMeta[] }> {
    const lookup = await this.authenticatePlugin(pluginId, token);
    const perms = new Set(lookup.manifest.permissions);
    if (!perms.has('media:write:self') && !perms.has('media:read')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not have media read/write permission.`,
        { statusCode: 403 }
      );
    }
    const assets = await this.mediaStore.listAssets(pluginId, options);
    return { ok: true, pluginId, assets };
  }

  async getMediaForRead(
    callerPluginId: string,
    token: string | null | undefined,
    ownerPluginId: string,
    assetId: string
  ): Promise<{ meta: PluginMediaAssetMeta; filePath: string }> {
    const lookup = await this.authenticatePlugin(callerPluginId, token);
    const found = await this.mediaStore.getAssetByParts(ownerPluginId, assetId);
    if (!found) {
      throw new SpaceOperationError(
        'MEDIA_NOT_FOUND',
        `Media asset "${ownerPluginId}/${assetId}" was not found.`,
        { statusCode: 404 }
      );
    }
    if (!canPluginReadMediaAsset(lookup.manifest, found.meta)) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${callerPluginId}" is not authorized to read media asset "${found.meta.mediaRef}".`,
        { statusCode: 403 }
      );
    }
    return found;
  }

  async deleteOwnMedia(
    pluginId: string,
    token: string | null | undefined,
    assetId: string
  ): Promise<{ ok: true; deleted: boolean; freedBytes: number }> {
    const lookup = await this.authenticatePlugin(pluginId, token);
    const perms = new Set(lookup.manifest.permissions);
    if (!perms.has('media:write:self')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not have "media:write:self" permission.`,
        { statusCode: 403 }
      );
    }
    const outcome = await this.mediaStore.deleteAsset(pluginId, assetId);
    return { ok: true, ...outcome };
  }

  private readWorkbenchVersion(): string {
    try {
      const pkgPath = path.join(this.repoRoot, 'package.json');
      const parsed = JSON.parse(fsSync.readFileSync(pkgPath, 'utf-8')) as {
        version?: unknown;
      };
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // fallback below
    }
    return '2.0.0';
  }

  private async authorizeNotificationPlugin(
    pluginId: string,
    auth: PluginNotifyAuthContext
  ): Promise<PluginLookupResult> {
    let lookup: PluginLookupResult;
    if (auth.token && auth.token.trim().length > 0) {
      lookup = await this.authenticatePlugin(pluginId, auth.token);
    } else if (auth.trustedFirstPartyLocal) {
      const validId = safeIdSchema.parse(pluginId);
      const found = await this.getPluginLookup(validId);
      if (!found) {
        throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${validId}" was not found.`, {
          statusCode: 404
        });
      }
      if (!found.enabled) {
        throw new SpaceOperationError(
          'PLUGIN_DISABLED',
          `Plugin "${validId}" is currently disabled.`,
          { statusCode: 403 }
        );
      }
      const wsKind = found.manifest.slots.workspace?.kind ?? 'molds';
      const isTrustedFirstParty =
        found.source === 'official' || wsKind === 'builtin' || wsKind === 'molds';
      if (!isTrustedFirstParty) {
        throw new SpaceOperationError(
          'UNAUTHORIZED',
          `External plugin "${validId}" must authenticate with X-CZero-Plugin-Token to send notifications.`,
          { statusCode: 401 }
        );
      }
      lookup = found;
    } else {
      throw new SpaceOperationError(
        'UNAUTHORIZED',
        'Missing plugin token (X-CZero-Plugin-Token or Authorization: Bearer).',
        { statusCode: 401 }
      );
    }

    if (!lookup.manifest.permissions.includes('notifications:send')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${lookup.manifest.id}" does not have "notifications:send" permission.`,
        { statusCode: 403 }
      );
    }
    return lookup;
  }

  async sendPluginNotification(
    pluginId: string,
    auth: PluginNotifyAuthContext,
    rawBody: unknown
  ): Promise<
    | ({
        ok: true;
        pluginId: string;
        scheduled: true;
        schedule: ScheduledNotificationView;
      })
    | ({
        pluginId: string;
        scheduled: false;
      } & NotificationDispatchResult)
  > {
    if (!this.notificationHub) {
      throw new SpaceOperationError(
        'NOTIFICATIONS_UNAVAILABLE',
        'Kernel NotificationHub is not configured on this server.',
        { statusCode: 503 }
      );
    }
    const lookup = await this.authorizeNotificationPlugin(pluginId, auth);
    const parsed = PluginNotifyInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        { statusCode: 400 }
      );
    }
    const input = parsed.data;
    const hubInput = {
      title: input.title,
      body: input.body,
      level: input.level,
      category: input.category || lookup.manifest.id,
      source: `plugin:${lookup.manifest.id}`,
      ...(input.url ? { url: input.url } : {}),
      ...(input.dedupeKey ? { dedupeKey: `plugin:${lookup.manifest.id}:${input.dedupeKey}` } : {}),
      ...(input.cooldownMs !== undefined ? { cooldownMs: input.cooldownMs } : {}),
      ...(input.channels ? { channels: input.channels } : {}),
      force: input.force
    };

    if (typeof input.delayMs === 'number' && input.delayMs > 0) {
      const localKey = input.scheduleId ?? `timer-${randomUUID().slice(0, 8)}`;
      const namespacedScheduleId = `plugin:${lookup.manifest.id}:${localKey}`;
      const schedule = this.notificationHub.scheduleNotification({
        scheduleId: namespacedScheduleId,
        delayMs: input.delayMs,
        input: hubInput
      });
      return {
        ok: true,
        pluginId: lookup.manifest.id,
        scheduled: true,
        schedule: {
          ...schedule,
          scheduleId: localKey
        }
      };
    }

    const result = await this.notificationHub.send(hubInput);
    return {
      pluginId: lookup.manifest.id,
      scheduled: false,
      ...result
    };
  }

  async cancelPluginNotification(
    pluginId: string,
    auth: PluginNotifyAuthContext,
    rawScheduleId: string
  ): Promise<{ ok: true; pluginId: string; scheduleId: string; cancelled: boolean }> {
    if (!this.notificationHub) {
      throw new SpaceOperationError(
        'NOTIFICATIONS_UNAVAILABLE',
        'Kernel NotificationHub is not configured on this server.',
        { statusCode: 503 }
      );
    }
    const lookup = await this.authorizeNotificationPlugin(pluginId, auth);
    const cleanScheduleId = rawScheduleId.trim();
    const cancelled = this.notificationHub.cancelScheduledNotification(
      `plugin:${lookup.manifest.id}:${cleanScheduleId}`
    );
    return {
      ok: true,
      pluginId: lookup.manifest.id,
      scheduleId: cleanScheduleId,
      cancelled
    };
  }

  async listPluginScheduledNotifications(
    pluginId: string,
    auth: PluginNotifyAuthContext
  ): Promise<{ ok: true; pluginId: string; scheduled: ScheduledNotificationView[] }> {
    if (!this.notificationHub) {
      throw new SpaceOperationError(
        'NOTIFICATIONS_UNAVAILABLE',
        'Kernel NotificationHub is not configured on this server.',
        { statusCode: 503 }
      );
    }
    const lookup = await this.authorizeNotificationPlugin(pluginId, auth);
    const prefix = `plugin:${lookup.manifest.id}:`;
    const list = this.notificationHub.listScheduledNotifications(prefix).map((item) => ({
      ...item,
      scheduleId: item.scheduleId.slice(prefix.length)
    }));
    return {
      ok: true,
      pluginId: lookup.manifest.id,
      scheduled: list
    };
  }

  async getCapabilities(
    pluginId: string,
    token: string | null | undefined
  ): Promise<{
    ok: true;
    pluginId: string;
    contractVersion: typeof PLUGIN_HTTP_CONTRACT_VERSION;
    workbenchVersion: string;
    features: PluginHttpCapabilityFlags;
    permissions: string[];
    dataBus: PluginManifest['slots']['dataBus'] | null;
    sdk: {
      manifestUrl: string;
      chartEsmUrl: string;
      chartUmdUrl: string;
      chartPresets: readonly string[];
      jarvisEsmUrl: string;
      jarvisUmdUrl: string;
      jarvisBridgeAction: 'jarvis.trigger';
      jarvisDeepLinkHash: '#jarvis';
    };
  }> {
    const lookup = await this.authenticatePlugin(pluginId, token);
    return {
      ok: true,
      pluginId,
      contractVersion: PLUGIN_HTTP_CONTRACT_VERSION,
      workbenchVersion: this.readWorkbenchVersion(),
      features: PLUGIN_HTTP_CAPABILITY_FLAGS,
      permissions: lookup.manifest.permissions,
      dataBus: lookup.manifest.slots.dataBus ?? null,
      sdk: {
        manifestUrl: '/api/plugin-sdk/manifest.json',
        chartEsmUrl: '/api/plugin-sdk/czero-chart.js',
        chartUmdUrl: '/api/plugin-sdk/czero-chart.umd.js',
        chartPresets: PLUGIN_SDK_CHART_PRESETS,
        jarvisEsmUrl: '/api/plugin-sdk/czero-jarvis.js',
        jarvisUmdUrl: '/api/plugin-sdk/czero-jarvis.umd.js',
        jarvisBridgeAction: 'jarvis.trigger',
        jarvisDeepLinkHash: '#jarvis'
      }
    };
  }

  async pullBusEvents(
    pluginId: string,
    token: string | null | undefined,
    options?: { since?: number; cursor?: string; limit?: number; dataTypes?: string[] }
  ): Promise<{ ok: true; pluginId: string } & PullPluginBusEventsResult> {
    const lookup = await this.authenticatePlugin(pluginId, token);
    const perms = new Set(lookup.manifest.permissions);
    if (!perms.has('events:consume') && !perms.has('kb:read')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not have "events:consume" or "kb:read" permission.`,
        { statusCode: 403 }
      );
    }
    if (options?.cursor !== undefined && decodePluginBusCursor(options.cursor) === null) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        `Invalid bus cursor "${options.cursor}". Expected "v1:<seq>" or a non-negative integer.`,
        { statusCode: 400 }
      );
    }
    const pulled = await this.eventBus.pullEventsForConsumer(lookup.manifest, options);
    return {
      ok: true,
      pluginId,
      ...pulled
    };
  }

  async ackBusCursor(
    pluginId: string,
    token: string | null | undefined,
    seqOrCursor: number | string
  ): Promise<{
    ok: true;
    pluginId: string;
    cursor: PluginBusCursorRecord;
    cursorToken: string;
  }> {
    const lookup = await this.authenticatePlugin(pluginId, token);
    const perms = new Set(lookup.manifest.permissions);
    if (!perms.has('events:consume') && !perms.has('kb:read')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not have "events:consume" or "kb:read" permission.`,
        { statusCode: 403 }
      );
    }
    const decoded = decodePluginBusCursor(seqOrCursor);
    if (decoded === null) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        'Cursor "seq" or "cursor" must be a non-negative integer or "v1:<seq>".',
        { statusCode: 400 }
      );
    }
    const cursor = await this.eventBus.ackCursor(pluginId, decoded);
    return {
      ok: true,
      pluginId,
      cursor,
      cursorToken: encodePluginBusCursor(cursor.lastAckedSeq)
    };
  }

  async readScopedKbDoc(
    pluginId: string,
    token: string | null | undefined,
    docId: string,
    options?: { includeContent?: boolean; chunkRange?: { start: number; end: number } }
  ): Promise<{ ok: true } & KbDocumentDetail> {
    const lookup = await this.authenticatePlugin(pluginId, token);
    const perms = new Set(lookup.manifest.permissions);
    if (!perms.has('kb:read') && !perms.has('events:consume') && !perms.has('kb:write:self')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not have KB read permission.`,
        { statusCode: 403 }
      );
    }
    const validDocId = safeIdSchema.safeParse(docId);
    if (!validDocId.success) {
      throw new SpaceOperationError('VALIDATION_ERROR', `Invalid document ID "${docId}".`, {
        statusCode: 400
      });
    }
    if (!this.kb || !fsSync.existsSync(this.kb.dbPath)) {
      throw new SpaceOperationError('DOC_NOT_FOUND', `Document "${validDocId.data}" was not found.`, {
        statusCode: 404
      });
    }

    const detail = await this.kb.getDocument(validDocId.data, {
      includeContent: options?.includeContent ?? true,
      chunkRange: options?.chunkRange
    });
    if (!detail) {
      throw new SpaceOperationError('DOC_NOT_FOUND', `Document "${validDocId.data}" was not found.`, {
        statusCode: 404
      });
    }
    if (!canPluginReadKbDoc(lookup.manifest, detail.document)) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" is not authorized to read KB document "${validDocId.data}" (source: ${detail.document.connectorId}, type: ${detail.document.sourceType}).`,
        { statusCode: 403 }
      );
    }

    return {
      ok: true,
      ...detail,
      document: this.sanitizeDocMetaForCaller(lookup.manifest, detail.document)
    };
  }

  async queryScopedKbDocs(
    pluginId: string,
    token: string | null | undefined,
    options?: {
      connectorIds?: string[];
      sourceTypes?: string[];
      limit?: number;
      offset?: number;
    }
  ): Promise<{ ok: true; documents: StoredDocument[]; total: number }> {
    const lookup = await this.authenticatePlugin(pluginId, token);
    const perms = new Set(lookup.manifest.permissions);
    if (!perms.has('kb:read') && !perms.has('events:consume') && !perms.has('kb:write:self')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not have KB read permission.`,
        { statusCode: 403 }
      );
    }
    if (!this.kb || !fsSync.existsSync(this.kb.dbPath)) {
      return { ok: true, documents: [], total: 0 };
    }

    const limit = Math.min(100, Math.max(1, Math.floor(options?.limit ?? 20)));
    const offset = Math.max(0, Math.floor(options?.offset ?? 0));
    const fetchLimit = Math.min(200, Math.max(50, (offset + limit) * 3));

    const candidates = await this.kb.listRecentDocuments({
      ...(options?.connectorIds && options.connectorIds.length > 0
        ? { connectorIds: options.connectorIds }
        : {}),
      ...(options?.sourceTypes && options.sourceTypes.length > 0
        ? { sourceTypes: options.sourceTypes }
        : {}),
      limit: fetchLimit,
      offset: 0
    });

    const authorized = candidates
      .filter((doc) => canPluginReadKbDoc(lookup.manifest, doc))
      .map((doc) => this.sanitizeDocMetaForCaller(lookup.manifest, doc));

    const page = authorized.slice(offset, offset + limit);
    return {
      ok: true,
      documents: page,
      total: authorized.length
    };
  }

  async flushBusDispatches(): Promise<void> {
    await this.eventBus.flushPendingDispatches();
  }

  private async resolveEnabledLocalBundlePlugin(
    pluginId: string
  ): Promise<PluginLookupResult> {
    const idCheck = safeIdSchema.safeParse(pluginId);
    if (!idCheck.success) {
      throw new SpaceOperationError('VALIDATION_ERROR', `Invalid plugin ID "${pluginId}".`, {
        statusCode: 400
      });
    }
    const lookup = await this.getPluginLookup(pluginId);
    if (!lookup) {
      throw new SpaceOperationError('UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`, {
        statusCode: 404
      });
    }
    if (!lookup.enabled) {
      throw new SpaceOperationError(
        'PLUGIN_DISABLED',
        `Plugin "${pluginId}" is currently disabled.`,
        { statusCode: 403 }
      );
    }
    if (lookup.manifest.slots.workspace?.kind !== 'local-bundle') {
      throw new SpaceOperationError(
        'NOT_LOCAL_BUNDLE',
        `Bridge endpoints are reserved for enabled local-bundle plugins.`,
        { statusCode: 403 }
      );
    }
    return lookup;
  }

  async pullBridgeBusEvents(
    pluginId: string,
    options?: { since?: number; cursor?: string; limit?: number; dataTypes?: string[] }
  ): Promise<{ ok: true; pluginId: string } & PullPluginBusEventsResult> {
    const lookup = await this.resolveEnabledLocalBundlePlugin(pluginId);
    const perms = new Set(lookup.manifest.permissions);
    if (!perms.has('events:consume') && !perms.has('kb:read')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not have "events:consume" or "kb:read" permission.`,
        { statusCode: 403 }
      );
    }
    if (options?.cursor !== undefined && decodePluginBusCursor(options.cursor) === null) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        `Invalid bus cursor "${options.cursor}".`,
        { statusCode: 400 }
      );
    }
    const pulled = await this.eventBus.pullEventsForConsumer(lookup.manifest, options);
    return { ok: true, pluginId, ...pulled };
  }

  async ackBridgeBusCursor(
    pluginId: string,
    seqOrCursor: number | string
  ): Promise<{
    ok: true;
    pluginId: string;
    cursor: PluginBusCursorRecord;
    cursorToken: string;
  }> {
    const lookup = await this.resolveEnabledLocalBundlePlugin(pluginId);
    const perms = new Set(lookup.manifest.permissions);
    if (!perms.has('events:consume') && !perms.has('kb:read')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not have "events:consume" or "kb:read" permission.`,
        { statusCode: 403 }
      );
    }
    const decoded = decodePluginBusCursor(seqOrCursor);
    if (decoded === null) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        'Cursor "seq" or "cursor" must be a non-negative integer or "v1:<seq>".',
        { statusCode: 400 }
      );
    }
    const cursor = await this.eventBus.ackCursor(pluginId, decoded);
    return {
      ok: true,
      pluginId,
      cursor,
      cursorToken: encodePluginBusCursor(cursor.lastAckedSeq)
    };
  }

  async queryBridgeKbDocs(
    pluginId: string,
    options?: {
      connectorIds?: string[];
      sourceTypes?: string[];
      limit?: number;
      offset?: number;
    }
  ): Promise<{ ok: true; documents: StoredDocument[]; total: number }> {
    const lookup = await this.resolveEnabledLocalBundlePlugin(pluginId);
    const perms = new Set(lookup.manifest.permissions);
    if (!perms.has('kb:read') && !perms.has('events:consume') && !perms.has('kb:write:self')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not have KB read permission.`,
        { statusCode: 403 }
      );
    }
    if (!this.kb || !fsSync.existsSync(this.kb.dbPath)) {
      return { ok: true, documents: [], total: 0 };
    }

    const limit = Math.min(100, Math.max(1, Math.floor(options?.limit ?? 20)));
    const offset = Math.max(0, Math.floor(options?.offset ?? 0));
    const fetchLimit = Math.min(200, Math.max(50, (offset + limit) * 3));

    const candidates = await this.kb.listRecentDocuments({
      ...(options?.connectorIds && options.connectorIds.length > 0
        ? { connectorIds: options.connectorIds }
        : {}),
      ...(options?.sourceTypes && options.sourceTypes.length > 0
        ? { sourceTypes: options.sourceTypes }
        : {}),
      limit: fetchLimit,
      offset: 0
    });

    const authorized = candidates
      .filter((doc) => canPluginReadKbDoc(lookup.manifest, doc))
      .map((doc) => this.sanitizeDocMetaForCaller(lookup.manifest, doc));

    return {
      ok: true,
      documents: authorized.slice(offset, offset + limit),
      total: authorized.length
    };
  }

  async readBridgeKbDoc(
    pluginId: string,
    docId: string,
    options?: { includeContent?: boolean; chunkRange?: { start: number; end: number } }
  ): Promise<{ ok: true } & KbDocumentDetail> {
    const lookup = await this.resolveEnabledLocalBundlePlugin(pluginId);
    const perms = new Set(lookup.manifest.permissions);
    if (!perms.has('kb:read') && !perms.has('events:consume') && !perms.has('kb:write:self')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not have KB read permission.`,
        { statusCode: 403 }
      );
    }
    const validDocId = safeIdSchema.safeParse(docId);
    if (!validDocId.success) {
      throw new SpaceOperationError('VALIDATION_ERROR', `Invalid document ID "${docId}".`, {
        statusCode: 400
      });
    }
    if (!this.kb || !fsSync.existsSync(this.kb.dbPath)) {
      throw new SpaceOperationError('DOC_NOT_FOUND', `Document "${validDocId.data}" was not found.`, {
        statusCode: 404
      });
    }
    const detail = await this.kb.getDocument(validDocId.data, {
      includeContent: options?.includeContent ?? true,
      chunkRange: options?.chunkRange
    });
    if (!detail) {
      throw new SpaceOperationError('DOC_NOT_FOUND', `Document "${validDocId.data}" was not found.`, {
        statusCode: 404
      });
    }
    if (!canPluginReadKbDoc(lookup.manifest, detail.document)) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" is not authorized to read KB document "${validDocId.data}".`,
        { statusCode: 403 }
      );
    }
    return {
      ok: true,
      ...detail,
      document: this.sanitizeDocMetaForCaller(lookup.manifest, detail.document)
    };
  }

  async ingest(
    pluginId: string,
    token: string | null | undefined,
    rawBody: unknown
  ): Promise<PluginIngestResult> {
    const lookup = await this.authenticatePlugin(pluginId, token);

    const parsedBody = PluginIngestBodySchema.safeParse(rawBody);
    if (!parsedBody.success) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        parsedBody.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        { statusCode: 400, issues: parsedBody.error.issues }
      );
    }

    const body = parsedBody.data;
    const perms = new Set(lookup.manifest.permissions);

    if (body.cards.length > 0 && !perms.has('cards:write:self')) {
      throw new SpaceOperationError(
        'PERMISSION_DENIED',
        `Plugin "${pluginId}" does not have "cards:write:self" permission.`,
        { statusCode: 403 }
      );
    }
    if (body.documents.length > 0) {
      if (!perms.has('kb:write:self')) {
        throw new SpaceOperationError(
          'PERMISSION_DENIED',
          `Plugin "${pluginId}" does not have "kb:write:self" permission.`,
          { statusCode: 403 }
        );
      }
      if (lookup.manifest.slots.kb && lookup.manifest.slots.kb.enabled === false) {
        throw new SpaceOperationError(
          'KB_INGEST_DISABLED',
          `Knowledge base ingestion is disabled for plugin "${pluginId}".`,
          { statusCode: 403 }
        );
      }
    }

    const allowedCardIds = new Set(lookup.manifest.slots.bentoCards.map((c) => c.id));
    for (const cardUpdate of body.cards) {
      if (!allowedCardIds.has(cardUpdate.cardId)) {
        throw new SpaceOperationError(
          'UNKNOWN_CARD',
          `Card "${cardUpdate.cardId}" is not declared in plugin "${pluginId}" slots.bentoCards.`,
          {
            statusCode: 404,
            correctionHint: `Declared cards: ${Array.from(allowedCardIds).join(', ') || '(none)'}`
          }
        );
      }
    }

    const kbCfg = lookup.manifest.slots.kb;
    const defaultSourceType = kbCfg?.defaultSourceType ?? 'plugin-note';
    const defaultTags = kbCfg?.defaultTags ?? [];

    await this.readStates(pluginId);
    if (body.documents.length) await this.eventBus.checkCursorStore();

    // Pre-validate every attached mediaRef before mutating any cards or KB files
    const validatedDocMediaRefs: string[][] = [];
    for (const doc of body.documents) {
      const resolvedSourceType = doc.sourceType ?? defaultSourceType;
      const metaRefs = Array.isArray(doc.meta?.mediaRefs)
        ? (doc.meta!.mediaRefs as unknown[]).filter((x): x is string => typeof x === 'string')
        : [];
      const mergedRawRefs = Array.from(new Set([...(doc.mediaRefs ?? []), ...metaRefs]));
      const normalizedRefs: string[] = [];

      for (const rawRef of mergedRawRefs) {
        const parsedRef = parsePluginMediaRef(rawRef);
        if (!parsedRef) {
          throw new SpaceOperationError(
            'VALIDATION_ERROR',
            `Invalid mediaRef "${rawRef}" in document "${doc.externalId}".`,
            { statusCode: 400 }
          );
        }
        const asset = await this.mediaStore.getAssetByParts(
          parsedRef.pluginId,
          parsedRef.assetId
        );
        if (!asset) {
          throw new SpaceOperationError(
            'MEDIA_NOT_FOUND',
            `Attached mediaRef "${parsedRef.normalized}" does not exist in local media store.`,
            { statusCode: 404 }
          );
        }
        if (
          parsedRef.pluginId !== pluginId &&
          !canPluginReadMediaAsset(lookup.manifest, asset.meta)
        ) {
          throw new SpaceOperationError(
            'PERMISSION_DENIED',
            `Plugin "${pluginId}" cannot attach unauthorized mediaRef "${parsedRef.normalized}".`,
            { statusCode: 403 }
          );
        }
        if (parsedRef.pluginId === pluginId && !asset.meta.dataType) {
          await this.mediaStore.ensureDataType(pluginId, parsedRef.assetId, resolvedSourceType);
        }
        normalizedRefs.push(parsedRef.normalized);
      }

      validatedDocMediaRefs.push(normalizedRefs);
    }

    const updatedCardIds: string[] = [];
    for (const cardUpdate of body.cards) {
      await upsertCardData(
        { repoRoot: this.repoRoot, spaceDir: this.spaceDir },
        {
          packId: pluginId,
          cardId: cardUpdate.cardId,
          operation: cardUpdate.operation,
          payload: cardUpdate.payload
        }
      );
      updatedCardIds.push(cardUpdate.cardId);
    }

    let kbAdded = 0;
    let kbUpdated = 0;
    let kbSkipped = 0;
    const ingestedDocIds: string[] = [];
    const emittedEventIds: string[] = [];
    const nowIso = new Date().toISOString();

    if (body.documents.length > 0) {
      const docsToIngest: IngestedDocument[] = await Promise.all(
        body.documents.map(async (doc, idx) => {
          const mergedTags = Array.from(
            new Set([...defaultTags, ...(doc.tags ?? [])])
          ).slice(0, 64);
          const docMediaRefs = validatedDocMediaRefs[idx] ?? [];
          const baseMeta: Record<string, unknown> = {
            ...(doc.meta ?? {}),
            pluginId,
            pluginName: lookup.manifest.name
          };
          if (docMediaRefs.length > 0) {
            baseMeta.mediaRefs = docMediaRefs;
          }
          if (doc.derivedFromDocId) {
            baseMeta.derivedFromDocId = doc.derivedFromDocId;
          }
          if (doc.parentEventId) {
            baseMeta.parentEventId = doc.parentEventId;
          }

          let resolvedOccurredAt = doc.occurredAt;
          if (!resolvedOccurredAt && this.kb && fsSync.existsSync(this.kb.dbPath)) {
            const existingDetail = await this.kb
              .getDocument(deriveDocId(pluginId, doc.externalId), { includeContent: false })
              .catch(() => null);
            if (existingDetail?.document.occurredAt) {
              resolvedOccurredAt = existingDetail.document.occurredAt;
            }
          }

          return {
            connectorId: pluginId,
            sourceType: doc.sourceType ?? defaultSourceType,
            externalId: doc.externalId,
            title: doc.title,
            content: doc.content,
            ...(doc.author ? { author: doc.author } : {}),
            ...(doc.participants ? { participants: doc.participants } : {}),
            occurredAt: resolvedOccurredAt ?? nowIso,
            ...(mergedTags.length > 0 ? { tags: mergedTags } : {}),
            ...(doc.sourceUrl ? { sourceUrl: doc.sourceUrl } : {}),
            meta: baseMeta
          };
        })
      );

      const res = await this.ingestDocuments(docsToIngest);
      kbAdded = res.added;
      kbUpdated = res.updated;
      kbSkipped = res.skipped;

      const resolvedDocIds = docsToIngest.map(
        (d, i) => res.docIds?.[i] ?? deriveDocId(pluginId, d.externalId)
      );
      ingestedDocIds.push(...resolvedDocIds);

      const changedSet =
        res.changedDocIds !== undefined
          ? new Set(res.changedDocIds)
          : res.added + res.updated > 0
            ? new Set(resolvedDocIds)
            : new Set<string>();

      for (let i = 0; i < body.documents.length; i += 1) {
        const docId = resolvedDocIds[i];
        if (!changedSet.has(docId)) {
          continue;
        }
        const rawDoc = body.documents[i];
        const preparedDoc = docsToIngest[i];
        const dataTypeCheck = pluginDataTypeSchema.safeParse(preparedDoc.sourceType);
        if (!dataTypeCheck.success) {
          continue;
        }
        const event = await this.eventBus.publish({
          kind: 'kb.ingested',
          dataType: dataTypeCheck.data,
          sourcePluginId: pluginId,
          occurredAt: preparedDoc.occurredAt,
          docId,
          externalId: preparedDoc.externalId,
          title: preparedDoc.title,
          tags: preparedDoc.tags ?? [],
          mediaRefs: validatedDocMediaRefs[i] ?? [],
          payload: {
            ...(preparedDoc.sourceUrl ? { sourceUrl: preparedDoc.sourceUrl } : {}),
            ...(preparedDoc.author ? { author: preparedDoc.author } : {})
          },
          ...(rawDoc.parentEventId ? { parentEventId: rawDoc.parentEventId } : {}),
          ...(rawDoc.derivedFromDocId ? { derivedFromDocId: rawDoc.derivedFromDocId } : {})
        });
        emittedEventIds.push(event.eventId);
        await this.dispatchBusEventToWebhooks(event);
      }
    }

    const stats: PluginIngestStats = {
      cardsUpdated: updatedCardIds.length,
      kbAdded,
      kbUpdated,
      kbSkipped
    };

    await withSpaceLock(this.spaceDir, async () => {
      const states = await this.readStates(pluginId);
      const prevState = states[pluginId] ?? { enabled: lookup.enabled };
      states[pluginId] = {
        ...prevState,
        lastIngestAt: nowIso,
        lastIngestStats: stats,
        updatedAt: nowIso
      };
      await this.writeStates(states);
    });

    return {
      ok: true,
      pluginId,
      ingestedAt: nowIso,
      stats,
      updatedCardIds,
      ...(ingestedDocIds.length > 0 ? { ingestedDocIds } : {}),
      ...(emittedEventIds.length > 0 ? { emittedEventIds } : {})
    };
  }
}

export function createPluginManager(options: PluginManagerOptions): PluginManager {
  return new PluginManager(options);
}
