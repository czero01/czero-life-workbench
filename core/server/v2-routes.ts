import fsSync from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { exportAgentSessionSummaries } from '../../connectors/agent-logs/index.js';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  AttachedKbSnippetSchema,
  CliAdapterIdSchema,
  LocalAgentIdSchema,
  ThinkingDepthSchema,
  type ThinkingDepth,
  createChatSession,
  deleteChatSession,
  detectLocalAgents,
  detectLocalClis,
  discoverAgentModels,
  getChatSession,
  linkAgentMcp,
  listChatSessions,
  readProfileAgentPreferences,
  resolveSavedDefaultModel,
  resolveSavedThinkingDepth,
  runCliChatTurn
} from '../agent-bridge/index.js';
import {
  type ConnectorManager,
  ConnectorNotFoundError,
  type ConnectorSummary,
  ConnectorValidationError,
  type ImportedFilePayload,
  type IngestDocumentsFn,
  type LocalDiscoveryResult,
  discoverLocalKnowledgeSources,
  discoverDocumentFolders,
  formatDisplayPath as formatDiscoveryDisplayPath
} from '../connectors/index.js';
import {
  type DeleteByConnectorResult,
  KbSearchQuerySchema,
  type KbStats,
  type KnowledgeBase,
  ListRecentDocumentsOptionsSchema,
  assertSafeKbId,
  deleteConnectorSourceFiles
} from '../kb/index.js';
import { emptyKbStats, readKbStatsZeroPollution } from '../mcp-server/store.js';
import {
  AutopilotBriefingPatchSchema,
  type TieredScheduler
} from '../scheduler/index.js';
import type { VaultSessionManager } from '../vault/index.js';
import { VAULT_SESSION_HEADER } from './vault-routes.js';
import { buildAllOnboardingPrompts } from '../prompts/index.js';
import {
  type AgentPreferences,
  LayoutSchema,
  ProfileSchema,
  SecurityError,
  SpaceOperationError,
  applyLayoutUpdate,
  listAvailablePacks,
  safeIdSchema,
  withSpaceLock
} from '../schema/index.js';
import { runDoctor } from '../../scripts/doctor.js';
import {
  MCP_CLIENTS,
  type McpClient,
  getStructuredMcpConfigs
} from '../../scripts/generate-mcp-config.js';
import {
  MAX_IMPORT_BODY_BYTES,
  assertLocalOrLanRequest,
  isLocalOrLanRemoteAddress,
  parseListQueryParam,
  parseOptionalIntQueryParam,
  readJsonBody,
  sendError,
  sendJson
} from './http-utils.js';
import {
  collectSpaceBriefingCounts,
  generateLocalBriefing,
  writeReal7DayKbPulse
} from './local-briefing.js';
import { generateLocalWeeklyReview } from './local-review.js';
import { seedSpaceFromExampleIfNeeded } from './workbench-loader.js';

export interface V2RouteContext {
  repoRoot: string;
  spaceDir: string;
  getPort: () => number;
  kb: KnowledgeBase;
  connectorManager: ConnectorManager;
  scheduler: TieredScheduler;
  vaultManager?: VaultSessionManager;
  ingestDocuments: IngestDocumentsFn;
  broadcastEvent: (eventName: string, payload: unknown) => void;
  broadcastWorkbenchUpdate: (reason: string, relPath?: string | null) => void;
  activeChatAborts: Set<AbortController>;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  hasCustomBriefingRunner?: boolean;
}

const SaveConnectorConfigBodySchema = z.object({
  config: z.record(z.unknown()).optional(),
  settings: z.record(z.unknown()).optional(),
  secrets: z.record(z.union([z.string(), z.null(), z.undefined()])).optional(),
  enabled: z.boolean().optional(),
  intervalMinutes: z.number().int().min(0).max(43200).optional()
});

const TestConnectorBodySchema = z.object({
  config: z.record(z.unknown()).optional(),
  settings: z.record(z.unknown()).optional(),
  secrets: z.record(z.union([z.string(), z.null(), z.undefined()])).optional()
});

const SyncConnectorBodySchema = z.object({
  mode: z.enum(['incremental', 'full']).default('incremental'),
  config: z.record(z.unknown()).optional(),
  settings: z.record(z.unknown()).optional()
});

const ImportFileItemSchema = z
  .object({
    name: z.string().trim().min(1).max(260).optional(),
    filename: z.string().trim().min(1).max(260).optional(),
    contentBase64: z.string().optional(),
    contentText: z.string().optional()
  })
  .refine(
    (item) => Boolean(item.name || item.filename),
    'Each imported file must provide a non-empty "name" or "filename".'
  )
  .refine(
    (item) => item.contentBase64 !== undefined || item.contentText !== undefined,
    'Each imported file must provide either "contentBase64" or "contentText".'
  );

const ImportFilesBodySchema = z.object({
  files: z.array(ImportFileItemSchema).min(1).max(100)
});

const ManualChatBodySchema = z.object({
  title: z.string().max(240).optional(),
  text: z.string().trim().min(1).max(200_000),
  participants: z.array(z.string().min(1).max(120)).max(200).optional(),
  occurredAt: z.string().max(64).optional(),
  tags: z.array(z.string().min(1).max(64)).max(50).optional()
});

const DemoSeedBodySchema = z.object({
  enableJarvisPack: z.boolean().optional(),
  switchTheme: safeIdSchema.optional()
});

const CreateSessionBodySchema = z.object({
  id: safeIdSchema.optional(),
  title: z.string().max(120).optional(),
  adapterId: CliAdapterIdSchema.default('codex'),
  externalSessionId: z.string().max(200).optional()
});

const ChatStreamBodySchema = z
  .object({
    sessionId: safeIdSchema.optional(),
    adapterId: CliAdapterIdSchema,
    message: z.string().max(64_000).optional(),
    prompt: z.string().max(64_000).optional(),
    attachedContext: z.array(AttachedKbSnippetSchema).max(20).optional(),
    model: z.string().trim().min(1).max(160).optional(),
    thinkingDepth: ThinkingDepthSchema.optional(),
    customCommand: z.string().trim().min(1).max(1000).optional(),
    customCommandTemplate: z.string().trim().min(1).max(1000).optional(),
    systemPromptHint: z.string().max(16_000).optional(),
    timeoutMs: z.number().int().min(1000).max(600_000).optional()
  })
  .refine(
    (body) => Boolean((body.message ?? body.prompt)?.trim()),
    'Field "message" (non-empty string) is required.'
  );

const LinkAgentBodySchema = z.object({
  agentId: LocalAgentIdSchema,
  setAsDefault: z.boolean().optional(),
  defaultModel: z.string().trim().max(160).nullable().optional(),
  thinkingDepth: ThinkingDepthSchema.nullable().optional(),
  dryRun: z.boolean().optional(),
  force: z.boolean().optional()
});

const AgentPreferencesPatchBodySchema = z.object({
  defaultAdapter: z.union([z.string().trim().min(1).max(64), z.null()]).optional(),
  defaultModels: z
    .record(z.string().min(1).max(64), z.union([z.string().trim().max(160), z.null()]))
    .optional(),
  defaultThinkingDepth: ThinkingDepthSchema.nullable().optional(),
  thinkingDepthByAgent: z
    .record(z.string().min(1).max(64), ThinkingDepthSchema.nullable())
    .optional(),
  linkedAgents: z.array(z.string().trim().min(1).max(64)).max(32).optional()
});

const TriggerBriefingBodySchema = z.object({
  mode: z.enum(['auto', 'ai', 'local']).optional(),
  force: z.boolean().optional()
});

const WeeklyReviewDraftBodySchema = z.object({
  syncActivityToday: z.boolean().optional(),
  syncOnly: z.boolean().optional()
});

const CheckPathBodySchema = z.object({
  path: z
    .string()
    .trim()
    .min(1, 'Field "path" must be a non-empty string.')
    .max(1024)
    .refine((value) => !value.includes('\0'), 'Path must not contain null bytes.')
});

const VALID_MCP_CLIENTS = new Set<string>(['all', ...MCP_CLIENTS]);

function expandHomePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  const home = os.homedir();
  if (trimmed === '~') {
    return path.resolve(home);
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(home, trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

function formatDisplayPath(resolvedPath: string): string {
  const home = path.resolve(os.homedir());
  if (resolvedPath === home) {
    return '~';
  }
  const homePrefix = home.endsWith(path.sep) ? home : `${home}${path.sep}`;
  if (resolvedPath.startsWith(homePrefix)) {
    const rel = resolvedPath.slice(homePrefix.length).split(path.sep).join('/');
    return `~/${rel}`;
  }
  return resolvedPath;
}

function isPathInsideDir(targetPath: string, containerDir: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedContainer = path.resolve(containerDir);
  if (resolvedTarget === resolvedContainer) {
    return true;
  }
  const prefix = resolvedContainer.endsWith(path.sep)
    ? resolvedContainer
    : `${resolvedContainer}${path.sep}`;
  return resolvedTarget.startsWith(prefix);
}

interface CommonDirItem {
  label: string;
  path: string;
  displayPath: string;
  exists: boolean;
}

function getExistingCommonDirs(): CommonDirItem[] {
  const home = os.homedir();
  const candidates: Array<{ label: string; absPath: string; displayPath: string }> = [
    { label: '文稿 (Documents)', absPath: path.join(home, 'Documents'), displayPath: '~/Documents' },
    { label: '桌面 (Desktop)', absPath: path.join(home, 'Desktop'), displayPath: '~/Desktop' },
    { label: '下载 (Downloads)', absPath: path.join(home, 'Downloads'), displayPath: '~/Downloads' },
    {
      label: 'Obsidian 笔记库',
      absPath: path.join(home, 'Documents', 'Obsidian'),
      displayPath: '~/Documents/Obsidian'
    },
    { label: 'Notes 笔记', absPath: path.join(home, 'Notes'), displayPath: '~/Notes' }
  ];

  if (process.platform === 'darwin') {
    candidates.push({
      label: 'iCloud Obsidian',
      absPath: path.join(
        home,
        'Library',
        'Mobile Documents',
        'iCloud~md~obsidian',
        'Documents'
      ),
      displayPath: '~/Library/Mobile Documents/iCloud~md~obsidian/Documents'
    });
  }

  const dirs: CommonDirItem[] = [];
  for (const candidate of candidates) {
    try {
      const stat = fsSync.statSync(candidate.absPath);
      if (stat.isDirectory()) {
        dirs.push({
          label: candidate.label,
          path: path.resolve(candidate.absPath),
          displayPath: candidate.displayPath,
          exists: true
        });
      }
    } catch {
      // Directory does not exist or is inaccessible; omit from results
    }
  }
  return dirs;
}

async function getSafeKbStats(kb: KnowledgeBase): Promise<KbStats> {
  return readKbStatsZeroPollution(kb);
}

async function readSpaceProfileAndLayoutSafe(spaceDir: string): Promise<{
  nickname?: string;
  enabledPacks: string[];
}> {
  let nickname: string | undefined;
  let enabledPacks: string[] = [];

  try {
    const profilePath = path.join(spaceDir, 'profile.json');
    if (fsSync.existsSync(profilePath)) {
      const parsed = ProfileSchema.safeParse(
        JSON.parse(fsSync.readFileSync(profilePath, 'utf-8'))
      );
      if (parsed.success) {
        nickname = parsed.data.nickname;
      }
    }
  } catch {
    // Missing or malformed profile.json; keep zero-pollution fallback
  }

  try {
    const layoutPath = path.join(spaceDir, 'layout.json');
    if (fsSync.existsSync(layoutPath)) {
      const parsed = LayoutSchema.safeParse(
        JSON.parse(fsSync.readFileSync(layoutPath, 'utf-8'))
      );
      if (parsed.success) {
        enabledPacks = parsed.data.enabledPacks;
      }
    }
  } catch {
    // Missing or malformed layout.json; keep zero-pollution fallback
  }

  return { nickname, enabledPacks };
}

function mergeSettingsAliases(
  config?: Record<string, unknown>,
  settings?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!config && !settings) return undefined;
  return { ...(settings ?? {}), ...(config ?? {}) };
}

function enforceLoopback(
  ctx: V2RouteContext,
  req: IncomingMessage,
  res: ServerResponse
): boolean {
  const check = assertLocalOrLanRequest(req, {
    resolveRemoteAddress: ctx.resolveRemoteAddress
  });
  if (!check.ok) {
    sendError(res, check.status, check.code, check.message);
    return false;
  }
  return true;
}

function formatAgentPreferencesPayload(savedPrefs?: AgentPreferences) {
  return {
    ...(savedPrefs?.defaultAdapter ? { defaultAdapter: savedPrefs.defaultAdapter } : {}),
    defaultModels: savedPrefs?.defaultModels ?? {},
    ...(savedPrefs?.defaultThinkingDepth
      ? { defaultThinkingDepth: savedPrefs.defaultThinkingDepth }
      : {}),
    thinkingDepthByAgent: savedPrefs?.thinkingDepthByAgent ?? {},
    linkedAgents: savedPrefs?.linkedAgents ?? [],
    ...(savedPrefs?.updatedAt ? { updatedAt: savedPrefs.updatedAt } : {})
  };
}

function parseSettingStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value
      .split(/[\r\n,]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function parseSettingUrlList(value: unknown): string[] {
  const items = Array.isArray(value)
    ? value.map((item) => String(item).trim())
    : typeof value === 'string'
      ? value.split(/\r?\n/).map((item) => item.trim())
      : [];
  return items.filter((item) => /^https?:\/\//i.test(item));
}

function normalizeLocalPathWithHome(rawPath: string, homeDir: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  if (trimmed === '~') return path.resolve(homeDir);
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(path.join(homeDir, trimmed.slice(2)));
  }
  return path.resolve(trimmed);
}

function normalizeFeedUrlForMatch(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

function extractSafeConnectorAccountHint(connector: ConnectorSummary): string | undefined {
  const settings = connector.settings ?? {};
  if (connector.id === 'email-imap') {
    const email = typeof settings.email === 'string' ? settings.email.trim() : '';
    if (email) return email;
    const provider = typeof settings.provider === 'string' ? settings.provider.trim() : '';
    return provider || undefined;
  }
  if (connector.id === 'work-collab') {
    const provider = typeof settings.provider === 'string' ? settings.provider.trim() : '';
    return provider || undefined;
  }
  if (connector.id === 'creator-accounts') {
    const platform = typeof settings.platform === 'string' ? settings.platform.trim() : '';
    return platform || undefined;
  }
  return undefined;
}

export function buildOnboardingConfiguredSources(
  discovery: LocalDiscoveryResult,
  connectors: ConnectorSummary[],
  homeDir: string = os.homedir()
) {
  const byId = new Map(connectors.map((c) => [c.id, c]));

  // 1. local-docs (Obsidian vaults + local folders + custom configured folders)
  const localDocsConn = byId.get('local-docs');
  const discoveredLocalPathSet = new Set<string>([
    ...discovery.obsidianVaults.map((v) => path.resolve(v.path)),
    ...discovery.localDocsFolders.map((d) => path.resolve(d.path))
  ]);
  const savedLocalDirs: string[] = [];
  const seenLocalDirs = new Set<string>();
  for (const raw of parseSettingStringList(localDocsConn?.settings?.directories)) {
    const resolved = normalizeLocalPathWithHome(raw, homeDir);
    if (!resolved || seenLocalDirs.has(resolved)) continue;
    seenLocalDirs.add(resolved);
    savedLocalDirs.push(resolved);
  }
  const activeLocalDirs =
    localDocsConn?.configured && localDocsConn.enabled ? savedLocalDirs : [];
  const extraFolders = savedLocalDirs
    .filter((dir) => !discoveredLocalPathSet.has(dir))
    .map((dir, index) => ({
      id: `configured-local-${index}`,
      name: path.basename(dir) || dir,
      path: dir,
      displayPath: formatDiscoveryDisplayPath(dir, homeDir)
    }));

  // 2. agent-logs (Codex / Claude Code / Antigravity / Cursor / OpenCode / Gemini CLI)
  const agentLogsConn = byId.get('agent-logs');
  const rawAgentSources = parseSettingStringList(agentLogsConn?.settings?.sources).map((s) =>
    s.toLowerCase()
  );
  const rawAgentDirs = Array.from(
    new Set(
      parseSettingStringList(agentLogsConn?.settings?.directories)
        .map((dir) => normalizeLocalPathWithHome(dir, homeDir))
        .filter(Boolean)
    )
  );
  const discoveredAgentPathMap = new Map(
    discovery.agentLogSources.map((src) => [path.resolve(src.path), src.agentId])
  );
  const matchedAgentIds: string[] = [];
  if (agentLogsConn?.configured && agentLogsConn.enabled) {
    const rawSourceSet = new Set(rawAgentSources);
    const rawDirSet = new Set(rawAgentDirs);
    const implicitAll = rawSourceSet.size === 0 && rawDirSet.size === 0;
    for (const src of discovery.agentLogSources) {
      if (
        implicitAll ||
        rawSourceSet.has(src.agentId.toLowerCase()) ||
        rawDirSet.has(path.resolve(src.path))
      ) {
        matchedAgentIds.push(src.agentId);
      }
    }
    for (const id of rawAgentSources) {
      if (!matchedAgentIds.includes(id)) {
        matchedAgentIds.push(id);
      }
    }
  }
  const extraAgentDirs = rawAgentDirs.filter((dir) => !discoveredAgentPathMap.has(dir));

  // 3. industry-radar (RSS presets + custom URLs/keywords)
  const radarConn = byId.get('industry-radar');
  const rawRadarUrls = parseSettingUrlList(radarConn?.settings?.rssUrls);
  const rawRadarKeywords = parseSettingStringList(radarConn?.settings?.keywords);
  const normalizedRadarUrlSet = new Set(rawRadarUrls.map(normalizeFeedUrlForMatch));
  const matchedPresetIds: string[] = [];
  const coveredUrls = new Set<string>();
  const coveredKeywords = new Set<string>();

  if (radarConn?.configured && radarConn.enabled) {
    for (const preset of discovery.externalFeedPresets) {
      if (
        preset.rssUrls.length > 0 &&
        preset.rssUrls.every((url) => normalizedRadarUrlSet.has(normalizeFeedUrlForMatch(url)))
      ) {
        matchedPresetIds.push(preset.id);
        for (const url of preset.rssUrls) {
          coveredUrls.add(normalizeFeedUrlForMatch(url));
        }
        for (const kw of preset.keywords) {
          coveredKeywords.add(kw.trim().toLowerCase());
        }
      }
    }
  }

  const customRssUrls = rawRadarUrls.filter(
    (url) => !coveredUrls.has(normalizeFeedUrlForMatch(url))
  );
  const customKeywords = rawRadarKeywords.filter(
    (kw) => !coveredKeywords.has(kw.trim().toLowerCase())
  );

  // 4. Other connectors (email-imap, work-collab, chat-stream, creator-accounts, calendar-bills, ...)
  const primaryOnboardingIds = new Set(['local-docs', 'agent-logs', 'industry-radar']);
  const otherConnectors = connectors
    .filter((conn) => !primaryOnboardingIds.has(conn.id))
    .map((conn) => {
      const accountHint = extractSafeConnectorAccountHint(conn);
      return {
        id: conn.id,
        name: conn.manifest.name,
        category: conn.manifest.category,
        configured: conn.configured,
        enabled: conn.enabled,
        intervalMinutes: conn.intervalMinutes,
        defaultIntervalMinutes: conn.manifest.defaultIntervalMinutes,
        status: conn.status,
        ...(conn.lastSyncAt ? { lastSyncAt: conn.lastSyncAt } : {}),
        ...(conn.lastError ? { lastError: conn.lastError } : {}),
        totalSyncedDocs: conn.totalSyncedDocs,
        hasSecret: conn.secrets.hasSecret,
        ...(accountHint ? { accountHint } : {})
      };
    })
    .sort((a, b) => {
      if (a.configured !== b.configured) return a.configured ? -1 : 1;
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return 0;
    });

  return {
    localDocs: {
      configured: Boolean(localDocsConn?.configured),
      enabled: Boolean(localDocsConn?.enabled),
      intervalMinutes:
        localDocsConn?.intervalMinutes ?? localDocsConn?.manifest.defaultIntervalMinutes ?? 30,
      defaultIntervalMinutes: localDocsConn?.manifest.defaultIntervalMinutes ?? 30,
      directories: activeLocalDirs,
      extraFolders,
      ...(localDocsConn?.lastSyncAt ? { lastSyncAt: localDocsConn.lastSyncAt } : {}),
      totalSyncedDocs: localDocsConn?.totalSyncedDocs ?? 0
    },
    agentLogs: {
      configured: Boolean(agentLogsConn?.configured),
      enabled: Boolean(agentLogsConn?.enabled),
      intervalMinutes:
        agentLogsConn?.intervalMinutes ?? agentLogsConn?.manifest.defaultIntervalMinutes ?? 60,
      defaultIntervalMinutes: agentLogsConn?.manifest.defaultIntervalMinutes ?? 60,
      sources: matchedAgentIds,
      extraDirectories: extraAgentDirs,
      ...(agentLogsConn?.lastSyncAt ? { lastSyncAt: agentLogsConn.lastSyncAt } : {}),
      totalSyncedDocs: agentLogsConn?.totalSyncedDocs ?? 0
    },
    industryRadar: {
      configured: Boolean(radarConn?.configured),
      enabled: Boolean(radarConn?.enabled),
      intervalMinutes:
        radarConn?.intervalMinutes ?? radarConn?.manifest.defaultIntervalMinutes ?? 120,
      defaultIntervalMinutes: radarConn?.manifest.defaultIntervalMinutes ?? 120,
      presetIds: matchedPresetIds,
      customRssUrls,
      customKeywords,
      ...(radarConn?.lastSyncAt ? { lastSyncAt: radarConn.lastSyncAt } : {}),
      totalSyncedDocs: radarConn?.totalSyncedDocs ?? 0
    },
    otherConnectors
  };
}

export async function handleV2ApiRequest(
  ctx: V2RouteContext,
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  searchParams: URLSearchParams
): Promise<boolean> {
  // =========================================================================
  // 1. Connectors Endpoints
  // =========================================================================
  if (method === 'GET' && pathname === '/api/connectors') {
    const [connectors, healthSummary] = await Promise.all([
      ctx.connectorManager.listConnectors(),
      ctx.connectorManager.getHealthSummary()
    ]);
    sendJson(res, 200, {
      ok: true,
      connectors,
      healthSummary
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/connectors/chat-stream/manual') {
    const body = await readJsonBody(req);
    const parsed = ManualChatBodySchema.safeParse(body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }
    const out = await ctx.connectorManager.ingestManualChat(
      parsed.data,
      ctx.ingestDocuments
    );
    const kbStats = await getSafeKbStats(ctx.kb);
    const nowIso = new Date().toISOString();
    ctx.broadcastEvent('connector-synced', {
      connectorId: 'chat-stream',
      mode: 'manual',
      stats: {
        fetched: 1,
        added: out.result.added,
        updated: out.result.updated,
        skipped: out.result.skipped
      },
      timestamp: nowIso
    });
    ctx.broadcastEvent('kb-updated', {
      reason: 'chat-stream-manual',
      connectorId: 'chat-stream',
      added: out.result.added,
      updated: out.result.updated,
      timestamp: nowIso
    });
    sendJson(res, 200, {
      ok: true,
      document: out.document,
      result: out.result,
      kbStats
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/connectors/chat-stream/webhook') {
    const remoteAddress = ctx.resolveRemoteAddress
      ? ctx.resolveRemoteAddress(req)
      : req.socket?.remoteAddress;
    if (!isLocalOrLanRemoteAddress(remoteAddress)) {
      sendError(
        res,
        403,
        'LAN_ONLY',
        'Local chat-stream webhook only accepts loopback or private LAN requests.'
      );
      return true;
    }

    const body = await readJsonBody(req);
    const rawHeader = req.headers['x-czero-webhook-token'];
    const providedToken = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;

    try {
      const out = await ctx.connectorManager.ingestChatWebhook(
        body,
        ctx.ingestDocuments,
        { providedToken }
      );
      const kbStats = await getSafeKbStats(ctx.kb);
      const nowIso = new Date().toISOString();
      ctx.broadcastEvent('connector-synced', {
        connectorId: 'chat-stream',
        mode: 'webhook',
        stats: {
          fetched: out.documents.length,
          added: out.result.added,
          updated: out.result.updated,
          skipped: out.result.skipped
        },
        timestamp: nowIso
      });
      ctx.broadcastEvent('kb-updated', {
        reason: 'chat-stream-webhook',
        connectorId: 'chat-stream',
        added: out.result.added,
        updated: out.result.updated,
        timestamp: nowIso
      });
      sendJson(res, 200, {
        ok: true,
        ingestedCount: out.documents.length,
        result: out.result,
        kbStats
      });
    } catch (err) {
      if (err instanceof ConnectorValidationError) {
        const isAuthOrDisabled =
          err.message.includes('令牌') ||
          err.message.includes('Token') ||
          err.message.includes('禁用');
        sendError(
          res,
          isAuthOrDisabled ? 403 : 400,
          isAuthOrDisabled ? 'WEBHOOK_FORBIDDEN' : 'VALIDATION_ERROR',
          err.message
        );
        return true;
      }
      throw err;
    }
    return true;
  }

  if (pathname === '/api/connectors/agent-logs/export' && method === 'POST') {
    if (!enforceLoopback(ctx, req, res)) return true;
    const parsed = z.object({ settings: z.record(z.unknown()) }).safeParse(await readJsonBody(req));
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', '请提供要导出的会话来源。');
      return true;
    }
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="ai-sessions.md"');
    res.setHeader('Cache-Control', 'no-store');
    await pipeline(exportAgentSessionSummaries(parsed.data.settings), res).catch((err) => {
      if (!res.destroyed) throw err;
    });
    return true;
  }

  const connectorActionMatch = /^\/api\/connectors\/([^/]+)\/(config|test|sync|import)$/.exec(
    pathname
  );
  if (connectorActionMatch) {
    const rawId = connectorActionMatch[1];
    const action = connectorActionMatch[2];
    const idCheck = safeIdSchema.safeParse(rawId);
    if (!idCheck.success) {
      sendError(res, 400, 'INVALID_CONNECTOR_ID', `Invalid connector ID "${rawId}".`);
      return true;
    }
    const connectorId = idCheck.data;

    if (action === 'config' && method === 'POST') {
      if (!enforceLoopback(ctx, req, res)) return true;
      const body = await readJsonBody(req);
      const parsed = SaveConnectorConfigBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
          issues: parsed.error.issues
        });
        return true;
      }
      const connector = await ctx.connectorManager.saveConnectorConfig(connectorId, {
        settings: mergeSettingsAliases(parsed.data.config, parsed.data.settings),
        secrets: parsed.data.secrets,
        enabled: parsed.data.enabled,
        intervalMinutes: parsed.data.intervalMinutes
      });
      await ctx.scheduler
        .syncConnectorScheduleState(connectorId, {
          enabled: connector.enabled,
          intervalMinutes: connector.intervalMinutes,
          lastSyncedAt: connector.lastSyncAt ?? null
        })
        .catch(() => undefined);
      const healthSummary = await ctx.connectorManager.getHealthSummary();
      ctx.broadcastEvent('connector-updated', {
        connectorId,
        enabled: connector.enabled,
        configured: connector.configured,
        timestamp: new Date().toISOString()
      });
      sendJson(res, 200, {
        ok: true,
        connector,
        healthSummary
      });
      return true;
    }

    if (action === 'config' && method === 'DELETE') {
      if (!enforceLoopback(ctx, req, res)) return true;
      const manifest = await ctx.connectorManager.getManifest(connectorId);
      if (!manifest) {
        throw new ConnectorNotFoundError(connectorId);
      }
      const purgeDocs = searchParams.get('purgeDocs') === 'true';
      const deleteCursor = searchParams.get('deleteCursor') === 'true' || purgeDocs;
      await ctx.connectorManager.deleteConnectorConfig(connectorId, {
        deleteSecrets: true,
        deleteCursor
      });
      await ctx.scheduler
        .syncConnectorScheduleState(connectorId, {
          enabled: false,
          intervalMinutes: 0,
          remove: true
        })
        .catch(() => undefined);

      let purgeResult: DeleteByConnectorResult | undefined;
      let kbStats: KbStats | undefined;
      const nowIso = new Date().toISOString();

      if (purgeDocs) {
        if (fsSync.existsSync(ctx.kb.dbPath)) {
          purgeResult = await ctx.kb.deleteByConnector(connectorId);
        } else {
          const deletedFiles = await deleteConnectorSourceFiles(ctx.spaceDir, connectorId);
          purgeResult = {
            connectorId,
            deletedDocuments: 0,
            deletedChunks: 0,
            deletedFiles
          };
        }
        kbStats = await getSafeKbStats(ctx.kb);
        ctx.broadcastEvent('kb-updated', {
          reason: 'connector-purge',
          connectorId,
          deletedDocuments: purgeResult.deletedDocuments,
          deletedFiles: purgeResult.deletedFiles,
          timestamp: nowIso
        });
      }

      const [connector, healthSummary] = await Promise.all([
        ctx.connectorManager.getConnector(connectorId),
        ctx.connectorManager.getHealthSummary()
      ]);
      ctx.broadcastEvent('connector-updated', {
        connectorId,
        deleted: true,
        purgedDocs: purgeDocs,
        timestamp: nowIso
      });
      sendJson(res, 200, {
        ok: true,
        connectorId,
        connector,
        healthSummary,
        purgedDocs: purgeDocs,
        ...(purgeResult ? { purgeResult } : {}),
        ...(kbStats ? { kbStats } : {})
      });
      return true;
    }

    if (action === 'test' && method === 'POST') {
      if (!enforceLoopback(ctx, req, res)) return true;
      const body = await readJsonBody(req);
      const parsed = TestConnectorBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
          issues: parsed.error.issues
        });
        return true;
      }
      const overrideSettings = mergeSettingsAliases(parsed.data.config, parsed.data.settings);
      const result = await ctx.connectorManager.testConnector(
        connectorId,
        overrideSettings || parsed.data.secrets
          ? {
              settings: overrideSettings,
              secrets: parsed.data.secrets
            }
          : undefined
      );
      sendJson(res, 200, {
        ok: result.ok,
        connectorId,
        summary: result.summary,
        ...(result.hint !== undefined ? { hint: result.hint } : {}),
        ...(result.details !== undefined ? { details: result.details } : {}),
        result
      });
      return true;
    }

    if (action === 'sync' && method === 'POST') {
      if (!enforceLoopback(ctx, req, res)) return true;
      const body = await readJsonBody(req);
      const parsed = SyncConnectorBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
          issues: parsed.error.issues
        });
        return true;
      }
      const runResult = await ctx.connectorManager.syncConnector(connectorId, {
        mode: parsed.data.mode,
        ingestDocuments: ctx.ingestDocuments,
        settingsOverride: mergeSettingsAliases(parsed.data.config, parsed.data.settings)
      });
      const [connector, kbStats] = await Promise.all([
        ctx.connectorManager.getConnector(connectorId),
        getSafeKbStats(ctx.kb)
      ]);
      await ctx.scheduler
        .syncConnectorScheduleState(connectorId, {
          enabled: connector?.enabled ?? true,
          intervalMinutes: connector?.intervalMinutes ?? 0,
          lastSyncedAt: runResult.syncedAt,
          lastStatus: runResult.ok ? 'success' : 'error',
          lastAdded: runResult.stats.added,
          lastUpdated: runResult.stats.updated,
          ...(runResult.error ? { lastError: runResult.error } : {})
        })
        .catch(() => undefined);
      const nowIso = new Date().toISOString();
      ctx.broadcastEvent('connector-synced', {
        connectorId,
        ok: runResult.ok,
        mode: runResult.mode,
        stats: runResult.stats,
        syncedAt: runResult.syncedAt,
        summary: runResult.summary,
        timestamp: nowIso
      });
      if (runResult.stats.added > 0 || runResult.stats.updated > 0) {
        ctx.broadcastEvent('kb-updated', {
          reason: 'connector-sync',
          connectorId,
          added: runResult.stats.added,
          updated: runResult.stats.updated,
          timestamp: nowIso
        });
      }
      sendJson(res, 200, {
        ...runResult,
        connector,
        kbStats
      });
      return true;
    }

    if (action === 'import' && method === 'POST') {
      const body = await readJsonBody(req, MAX_IMPORT_BODY_BYTES);
      const parsed = ImportFilesBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
          issues: parsed.error.issues
        });
        return true;
      }

      const filePayloads: ImportedFilePayload[] = parsed.data.files.map((item) => {
        const filename = (item.name ?? item.filename)!;
        const content =
          item.contentBase64 !== undefined
            ? Buffer.from(item.contentBase64, 'base64')
            : item.contentText!;
        return { filename, content };
      });

      const out = await ctx.connectorManager.importFiles(
        connectorId,
        filePayloads,
        ctx.ingestDocuments
      );
      const kbStats = await getSafeKbStats(ctx.kb);
      const nowIso = new Date().toISOString();
      ctx.broadcastEvent('connector-synced', {
        connectorId,
        mode: 'import',
        stats: {
          fetched: out.documents.length,
          added: out.result.added,
          updated: out.result.updated,
          skipped: out.result.skipped
        },
        timestamp: nowIso
      });
      ctx.broadcastEvent('kb-updated', {
        reason: 'connector-import',
        connectorId,
        added: out.result.added,
        updated: out.result.updated,
        timestamp: nowIso
      });
      sendJson(res, 200, {
        ok: true,
        connectorId,
        importedCount: out.documents.length,
        result: out.result,
        documents: out.documents.map((d) => ({
          externalId: d.externalId,
          title: d.title,
          sourceType: d.sourceType,
          occurredAt: d.occurredAt,
          tags: d.tags ?? []
        })),
        kbStats
      });
      return true;
    }
  }

  // =========================================================================
  // 2. Demo Sandbox Seeding
  // =========================================================================
  if (method === 'POST' && pathname === '/api/demo/seed') {
    const body = await readJsonBody(req);
    const parsed = DemoSeedBodySchema.safeParse(body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }

    const seeded = await ctx.connectorManager.seedDemoData(ctx.ingestDocuments);
    let jarvisPackEnabled = false;

    if (parsed.data.enableJarvisPack) {
      await seedSpaceFromExampleIfNeeded(ctx.repoRoot, ctx.spaceDir);
      await applyLayoutUpdate(ctx.repoRoot, ctx.spaceDir, {
        enablePacks: ['core-jarvis'],
        ...(parsed.data.switchTheme ? { activeTheme: parsed.data.switchTheme } : {})
      });
      jarvisPackEnabled = true;
      ctx.broadcastWorkbenchUpdate('demo-seed', 'layout.json');
    }

    const kbStats = await getSafeKbStats(ctx.kb);
    ctx.broadcastEvent('kb-updated', {
      reason: 'demo-seed',
      seededCount: seeded.seededCount,
      added: seeded.result.added,
      updated: seeded.result.updated,
      timestamp: new Date().toISOString()
    });
    sendJson(res, 200, {
      ok: true,
      seededCount: seeded.seededCount,
      connectorsCovered: seeded.connectorsCovered,
      result: seeded.result,
      jarvisPackEnabled,
      kbStats
    });
    return true;
  }

  // =========================================================================
  // 3. Knowledge Base Endpoints (Strictly Local Loopback-Only for Privacy)
  // =========================================================================
  if (pathname === '/api/kb' || pathname.startsWith('/api/kb/')) {
    if (!enforceLoopback(ctx, req, res)) return true;
  }

  if (method === 'GET' && pathname === '/api/kb/stats') {
    const stats = await getSafeKbStats(ctx.kb);
    sendJson(res, 200, {
      ok: true,
      ...stats,
      stats
    });
    return true;
  }

  if ((method === 'GET' || method === 'POST') && pathname === '/api/kb/search') {
    let rawQuery: Record<string, unknown>;
    if (method === 'GET') {
      const qVal = searchParams.get('query') ?? searchParams.get('q') ?? '';
      const connectorIds = parseListQueryParam(searchParams, 'connectorIds', 'connectorId');
      const sourceTypes = parseListQueryParam(searchParams, 'sourceTypes', 'sourceType');
      const tags = parseListQueryParam(searchParams, 'tags', 'tag');
      const author = searchParams.get('author') ?? undefined;
      const dateFrom = searchParams.get('dateFrom') ?? undefined;
      const dateTo = searchParams.get('dateTo') ?? undefined;
      const tagMatch = searchParams.get('tagMatch') ?? undefined;
      const limit = parseOptionalIntQueryParam(searchParams, 'limit');
      const offset = parseOptionalIntQueryParam(searchParams, 'offset');
      const maxChunksPerDoc = parseOptionalIntQueryParam(searchParams, 'maxChunksPerDoc');

      rawQuery = {
        query: qVal,
        ...(connectorIds ? { connectorIds } : {}),
        ...(sourceTypes ? { sourceTypes } : {}),
        ...(author ? { author } : {}),
        ...(dateFrom ? { dateFrom } : {}),
        ...(dateTo ? { dateTo } : {}),
        ...(tags ? { tags } : {}),
        ...(tagMatch ? { tagMatch } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(offset !== undefined ? { offset } : {}),
        ...(maxChunksPerDoc !== undefined ? { maxChunksPerDoc } : {})
      };
    } else {
      const body = await readJsonBody(req);
      if (typeof body !== 'object' || body === null || Array.isArray(body)) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Search body must be a JSON object.');
        return true;
      }
      const obj = body as Record<string, unknown>;
      rawQuery = {
        ...obj,
        query: obj.query ?? obj.q ?? ''
      };
    }

    if (Array.isArray(rawQuery.connectorIds)) {
      for (const cid of rawQuery.connectorIds) {
        assertSafeKbId(typeof cid === 'string' ? cid : String(cid), 'connectorId');
      }
    }

    const parsed = KbSearchQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }

    if (!fsSync.existsSync(ctx.kb.dbPath)) {
      sendJson(res, 200, {
        ok: true,
        query: parsed.data.query,
        total: 0,
        tookMs: 0,
        hits: []
      });
      return true;
    }

    const result = await ctx.kb.search(parsed.data);
    sendJson(res, 200, {
      ok: true,
      ...result
    });
    return true;
  }

  const kbDocMatch = /^\/api\/kb\/docs\/([^/]+)$/.exec(pathname);
  if (method === 'GET' && kbDocMatch) {
    const rawDocId = kbDocMatch[1];
    const idCheck = safeIdSchema.safeParse(rawDocId);
    if (!idCheck.success) {
      sendError(res, 400, 'INVALID_DOC_ID', `Invalid document ID "${rawDocId}".`);
      return true;
    }
    const chunkStart = parseOptionalIntQueryParam(searchParams, 'chunkStart');
    const chunkEnd = parseOptionalIntQueryParam(searchParams, 'chunkEnd');
    const includeContentParam = searchParams.get('includeContent');
    const includeContent = includeContentParam === null ? true : includeContentParam !== 'false';

    const chunkRange =
      chunkStart !== undefined && chunkEnd !== undefined
        ? { start: Math.max(0, chunkStart), end: Math.max(0, chunkEnd) }
        : undefined;

    if (!fsSync.existsSync(ctx.kb.dbPath)) {
      sendError(res, 404, 'DOC_NOT_FOUND', `Document "${idCheck.data}" not found.`);
      return true;
    }

    const detail = await ctx.kb.getDocument(idCheck.data, {
      chunkRange,
      includeContent
    });
    if (!detail) {
      sendError(res, 404, 'DOC_NOT_FOUND', `Document "${idCheck.data}" not found.`);
      return true;
    }

    sendJson(res, 200, {
      ok: true,
      ...detail
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/kb/recent') {
    const connectorIds = parseListQueryParam(searchParams, 'connectorIds', 'connectorId');
    const sourceTypes = parseListQueryParam(searchParams, 'sourceTypes', 'sourceType');
    const limit = parseOptionalIntQueryParam(searchParams, 'limit');
    const offset = parseOptionalIntQueryParam(searchParams, 'offset');

    if (connectorIds) {
      for (const cid of connectorIds) {
        assertSafeKbId(cid, 'connectorId');
      }
    }

    const parsed = ListRecentDocumentsOptionsSchema.safeParse({
      ...(connectorIds ? { connectorIds } : {}),
      ...(sourceTypes ? { sourceTypes } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(offset !== undefined ? { offset } : {})
    });
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }

    if (!fsSync.existsSync(ctx.kb.dbPath)) {
      sendJson(res, 200, {
        ok: true,
        documents: [],
        total: 0
      });
      return true;
    }

    const documents = await ctx.kb.listRecentDocuments(parsed.data);
    sendJson(res, 200, {
      ok: true,
      documents,
      total: documents.length
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/kb/reindex') {
    const result = await ctx.kb.reindexFromSources();
    const stats = await getSafeKbStats(ctx.kb);
    ctx.broadcastEvent('kb-updated', {
      reason: 'reindex',
      indexedDocuments: result.indexedDocuments,
      indexedChunks: result.indexedChunks,
      timestamp: new Date().toISOString()
    });
    sendJson(res, 200, {
      ok: true,
      ...result,
      stats
    });
    return true;
  }

  // =========================================================================
  // 4. Local Agents Detection, One-Click MCP Linking & Chat Endpoints
  // =========================================================================
  if (method === 'GET' && pathname === '/api/agents/models') {
    const parsed = LocalAgentIdSchema.safeParse(searchParams.get('agentId'));
    if (!parsed.success) {
      sendError(res, 400, 'INVALID_AGENT_ID', '请选择已支持的 AI 助手。');
      return true;
    }
    const catalog = await discoverAgentModels(parsed.data, { refresh: searchParams.get('refresh') === '1' });
    sendJson(res, 200, { ok: true, agentId: parsed.data, ...catalog });
    return true;
  }

  if (method === 'GET' && pathname === '/api/agents/status') {
    const customCommand = searchParams.get('customCommand') ?? undefined;
    const [report, savedPrefs] = await Promise.all([
      detectLocalAgents({
        repoRoot: ctx.repoRoot,
        spaceDir: ctx.spaceDir,
        customCommandTemplate: customCommand
      }),
      readProfileAgentPreferences(ctx.spaceDir)
    ]);
    const agentPreferences = formatAgentPreferencesPayload(savedPrefs);
    sendJson(res, 200, {
      ok: true,
      ...report,
      agentPreferences
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/agents/link') {
    if (!enforceLoopback(ctx, req, res)) return true;
    const body = await readJsonBody(req);
    const parsed = LinkAgentBodySchema.safeParse(body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }

    const linkResult = await linkAgentMcp({
      agentId: parsed.data.agentId,
      repoRoot: ctx.repoRoot,
      spaceDir: ctx.spaceDir,
      dryRun: parsed.data.dryRun,
      force: parsed.data.force
    });

    const existingPrefs = await readProfileAgentPreferences(ctx.spaceDir);
    let updatedPrefs = formatAgentPreferencesPayload(existingPrefs);

    const shouldUpdateProfile =
      !parsed.data.dryRun &&
      (linkResult.linked ||
        parsed.data.setAsDefault === true ||
        parsed.data.defaultModel !== undefined ||
        parsed.data.thinkingDepth !== undefined);

    if (shouldUpdateProfile) {
      await seedSpaceFromExampleIfNeeded(ctx.repoRoot, ctx.spaceDir);
      const nextLinked = linkResult.linked
        ? Array.from(new Set([...(existingPrefs?.linkedAgents ?? []), parsed.data.agentId]))
        : existingPrefs?.linkedAgents ?? [];
      const prefsPatch: {
        defaultAdapter?: string | null;
        defaultModels?: Record<string, string | null>;
        thinkingDepthByAgent?: Record<string, ThinkingDepth | null>;
        linkedAgents?: string[];
        updatedAt?: string;
      } = {
        linkedAgents: nextLinked,
        updatedAt: new Date().toISOString()
      };
      if (parsed.data.setAsDefault) {
        prefsPatch.defaultAdapter = parsed.data.agentId;
      }
      if (parsed.data.defaultModel !== undefined) {
        prefsPatch.defaultModels = {
          [parsed.data.agentId]:
            parsed.data.defaultModel === null || parsed.data.defaultModel.trim() === ''
              ? null
              : parsed.data.defaultModel.trim()
        };
      }
      if (parsed.data.thinkingDepth !== undefined) {
        prefsPatch.thinkingDepthByAgent = {
          [parsed.data.agentId]: parsed.data.thinkingDepth
        };
      }

      const applied = await applyLayoutUpdate(ctx.repoRoot, ctx.spaceDir, {
        profilePatch: { agentPreferences: prefsPatch }
      });
      updatedPrefs = formatAgentPreferencesPayload(applied.profile.agentPreferences);
      ctx.broadcastWorkbenchUpdate('agent-linked', 'profile.json');
      ctx.broadcastEvent('agent-updated', {
        agentId: parsed.data.agentId,
        linked: linkResult.linked,
        agentPreferences: updatedPrefs,
        timestamp: new Date().toISOString()
      });
    }

    sendJson(res, 200, {
      ...linkResult,
      agentPreferences: updatedPrefs
    });
    return true;
  }

  if (method === 'PATCH' && pathname === '/api/agents/preferences') {
    if (!enforceLoopback(ctx, req, res)) return true;
    const body = await readJsonBody(req);
    const parsed = AgentPreferencesPatchBodySchema.safeParse(body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }

    await seedSpaceFromExampleIfNeeded(ctx.repoRoot, ctx.spaceDir);
    const applied = await applyLayoutUpdate(ctx.repoRoot, ctx.spaceDir, {
      profilePatch: {
        agentPreferences: {
          ...(parsed.data.defaultAdapter !== undefined
            ? { defaultAdapter: parsed.data.defaultAdapter }
            : {}),
          ...(parsed.data.defaultModels !== undefined
            ? { defaultModels: parsed.data.defaultModels }
            : {}),
          ...(parsed.data.defaultThinkingDepth !== undefined
            ? { defaultThinkingDepth: parsed.data.defaultThinkingDepth }
            : {}),
          ...(parsed.data.thinkingDepthByAgent !== undefined
            ? { thinkingDepthByAgent: parsed.data.thinkingDepthByAgent }
            : {}),
          ...(parsed.data.linkedAgents !== undefined
            ? { linkedAgents: parsed.data.linkedAgents }
            : {}),
          updatedAt: new Date().toISOString()
        }
      }
    });
    const agentPreferences = formatAgentPreferencesPayload(applied.profile.agentPreferences);
    ctx.broadcastWorkbenchUpdate('agent-preferences', 'profile.json');
    ctx.broadcastEvent('agent-updated', {
      agentPreferences,
      timestamp: new Date().toISOString()
    });
    sendJson(res, 200, {
      ok: true,
      agentPreferences
    });
    return true;
  }

  if (
    method === 'GET' &&
    (pathname === '/api/chat/clis' || pathname === '/api/agent/clis')
  ) {
    const customCommand = searchParams.get('customCommand') ?? undefined;
    const [report, savedPrefs] = await Promise.all([
      detectLocalClis({
        repoRoot: ctx.repoRoot,
        spaceDir: ctx.spaceDir,
        customCommandTemplate: customCommand
      }),
      readProfileAgentPreferences(ctx.spaceDir)
    ]);
    const agentPreferences = formatAgentPreferencesPayload(savedPrefs);
    sendJson(res, 200, {
      ok: true,
      ...report,
      agentPreferences
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/chat/sessions') {
    if (!enforceLoopback(ctx, req, res)) return true;
    const sessions = await listChatSessions(ctx.spaceDir);
    sendJson(res, 200, {
      ok: true,
      sessions
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/chat/sessions') {
    if (!enforceLoopback(ctx, req, res)) return true;
    const body = await readJsonBody(req);
    const parsed = CreateSessionBodySchema.safeParse(body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }
    const session = await createChatSession(ctx.spaceDir, parsed.data);
    ctx.broadcastEvent('chat-updated', {
      reason: 'session-created',
      sessionId: session.id,
      timestamp: new Date().toISOString()
    });
    sendJson(res, 200, {
      ok: true,
      session
    });
    return true;
  }

  const chatSessionMatch = /^\/api\/chat\/sessions\/([^/]+)$/.exec(pathname);
  if (chatSessionMatch) {
    if (!enforceLoopback(ctx, req, res)) return true;
    const rawId = chatSessionMatch[1];
    const idCheck = safeIdSchema.safeParse(rawId);
    if (!idCheck.success) {
      sendError(res, 400, 'INVALID_SESSION_ID', `Invalid session ID "${rawId}".`);
      return true;
    }
    const sessionId = idCheck.data;

    if (method === 'GET') {
      const session = await getChatSession(ctx.spaceDir, sessionId);
      if (!session) {
        sendError(res, 404, 'SESSION_NOT_FOUND', `Chat session "${sessionId}" not found.`);
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        session
      });
      return true;
    }

    if (method === 'DELETE') {
      const deleted = await deleteChatSession(ctx.spaceDir, sessionId);
      if (!deleted) {
        sendError(res, 404, 'SESSION_NOT_FOUND', `Chat session "${sessionId}" not found.`);
        return true;
      }
      ctx.broadcastEvent('chat-updated', {
        reason: 'session-deleted',
        sessionId,
        timestamp: new Date().toISOString()
      });
      sendJson(res, 200, {
        ok: true,
        deleted: true,
        sessionId
      });
      return true;
    }
  }

  if (
    method === 'POST' &&
    (pathname === '/api/chat/stream' || pathname === '/api/agent/chat/stream')
  ) {
    if (!enforceLoopback(ctx, req, res)) return true;
    const body = await readJsonBody(req);
    const parsed = ChatStreamBodySchema.safeParse(body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }

    const message = (parsed.data.message ?? parsed.data.prompt)!.trim();
    const customCommandTemplate =
      parsed.data.customCommand ?? parsed.data.customCommandTemplate;
    const [resolvedModel, resolvedThinkingDepth] = await Promise.all([
      parsed.data.model
        ? Promise.resolve(parsed.data.model)
        : resolveSavedDefaultModel(ctx.spaceDir, parsed.data.adapterId),
      parsed.data.thinkingDepth
        ? Promise.resolve(parsed.data.thinkingDepth)
        : resolveSavedThinkingDepth(ctx.spaceDir, parsed.data.adapterId)
    ]);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders?.();
    res.write(': stream-open\n\n');

    const abortController = new AbortController();
    ctx.activeChatAborts.add(abortController);
    let streamFinished = false;

    const handleDisconnect = () => {
      if (!streamFinished && !res.writableEnded) {
        abortController.abort();
      }
    };
    req.on('aborted', handleDisconnect);
    res.on('close', handleDisconnect);

    const rawVaultTokenHeader = req.headers[VAULT_SESSION_HEADER];
    const vaultToken = Array.isArray(rawVaultTokenHeader)
      ? rawVaultTokenHeader[0]?.trim()
      : rawVaultTokenHeader?.trim();
    const authorizedBillsContext = ctx.vaultManager?.getAuthorizedAiBillsContext(
      vaultToken,
      message
    );
    const mergedSystemPromptHint = [
      parsed.data.systemPromptHint?.trim(),
      authorizedBillsContext
    ]
      .filter((part): part is string => Boolean(part && part.length > 0))
      .join('\n\n') || undefined;

    try {
      await runCliChatTurn({
        adapterId: parsed.data.adapterId,
        prompt: message,
        spaceDir: ctx.spaceDir,
        repoRoot: ctx.repoRoot,
        sessionId: parsed.data.sessionId,
        attachedContext: parsed.data.attachedContext,
        model: resolvedModel,
        thinkingDepth: resolvedThinkingDepth,
        customCommandTemplate,
        systemPromptHint: mergedSystemPromptHint,
        timeoutMs: parsed.data.timeoutMs,
        signal: abortController.signal,
        persistSession: true,
        onEvent: (evt) => {
          if (!res.writableEnded) {
            res.write(`event: agent-event\ndata: ${JSON.stringify(evt)}\n\n`);
          }
        }
      });
    } finally {
      streamFinished = true;
      ctx.activeChatAborts.delete(abortController);
      req.off('aborted', handleDisconnect);
      res.off('close', handleDisconnect);
      if (!res.writableEnded) {
        res.end();
      }
      ctx.broadcastEvent('chat-updated', {
        reason: 'turn-completed',
        sessionId: parsed.data.sessionId ?? null,
        timestamp: new Date().toISOString()
      });
    }
    return true;
  }

  // =========================================================================
  // 4b. Zero-Barrier Onboarding Discovery & Context-Hydrated Prompts
  // =========================================================================
  if (method === 'GET' && pathname === '/api/onboarding/discovery') {
    if (!enforceLoopback(ctx, req, res)) return true;
    const [discovery, kbStats, connectors, connectorHealth, availablePacks, spaceState] =
      await Promise.all([
        discoverLocalKnowledgeSources({ spaceDir: ctx.spaceDir }),
        getSafeKbStats(ctx.kb),
        ctx.connectorManager.listConnectors(),
        ctx.connectorManager.getHealthSummary(),
        listAvailablePacks(ctx.repoRoot, ctx.spaceDir),
        readSpaceProfileAndLayoutSafe(ctx.spaceDir)
      ]);

    const configuredSources = buildOnboardingConfiguredSources(
      discovery,
      connectors,
      os.homedir()
    );

    const enabledSet = new Set(spaceState.enabledPacks);
    const officialPacks = availablePacks
      .filter((p) => p.manifest.category === 'official' || p.source === 'installed')
      .map((p) => ({
        id: p.manifest.id,
        name: p.manifest.name,
        icon: p.manifest.icon,
        category: p.source === 'installed' ? ('installed' as const) : ('official' as const),
        accentToken: p.manifest.accentToken,
        description: p.manifest.description,
        enabled: enabledSet.has(p.manifest.id)
      }));
    const customPacks = availablePacks
      .filter((p) => p.source === 'custom' || p.manifest.category === 'custom')
      .map((p) => ({
        id: p.manifest.id,
        name: p.manifest.name,
        icon: p.manifest.icon,
        ...(p.manifest.iconAsset ? { iconAsset: p.manifest.iconAsset } : {}),
        category: 'custom' as const,
        accentToken: p.manifest.accentToken,
        description: p.manifest.description,
        enabled: enabledSet.has(p.manifest.id)
      }));

    sendJson(res, 200, {
      ok: true,
      discoveredAt: discovery.scannedAt,
      discovery,
      configuredSources,
      kbStats,
      connectorHealth,
      packs: {
        enabledPacks: spaceState.enabledPacks,
        officialPacks,
        customPacks
      }
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/onboarding/prompts') {
    const hobby = searchParams.get('hobby')?.trim() || undefined;
    const intent = searchParams.get('intent')?.trim() || undefined;
    const agentName = searchParams.get('agentName')?.trim() || undefined;
    const modeParam = searchParams.get('mode');
    const deliveryMode = modeParam === 'gui' ? 'copy-paste' : 'direct-chat';

    const [discovery, kbStats, connectorHealth, availablePacks, spaceState] =
      await Promise.all([
        discoverLocalKnowledgeSources({ spaceDir: ctx.spaceDir }),
        getSafeKbStats(ctx.kb),
        ctx.connectorManager.getHealthSummary(),
        listAvailablePacks(ctx.repoRoot, ctx.spaceDir),
        readSpaceProfileAndLayoutSafe(ctx.spaceDir)
      ]);

    const availableOfficialPacks = availablePacks
      .filter((p) => p.manifest.category === 'official' || p.source === 'installed')
      .map((p) => ({
        id: p.manifest.id,
        name: p.manifest.name,
        icon: p.manifest.icon,
        description: p.manifest.description
      }));

    const configuredConnectorIds = connectorHealth.connectors
      .filter((c) => c.status !== 'unconfigured')
      .map((c) => c.id);

    const prompts = buildAllOnboardingPrompts({
      userNickname: spaceState.nickname,
      userGoal: intent,
      hobbyRequest: hobby,
      targetAgentName: agentName,
      deliveryMode,
      discovery,
      enabledPackIds: spaceState.enabledPacks,
      availableOfficialPacks,
      kbTotalDocuments: kbStats.totalDocuments,
      configuredConnectorIds
    });

    sendJson(res, 200, {
      ok: true,
      generatedAt: new Date().toISOString(),
      prompts
    });
    return true;
  }

  // =========================================================================
  // 5. Tiered Scheduler Endpoints
  // =========================================================================
  if (method === 'GET' && pathname === '/api/scheduler/state') {
    const state = await ctx.scheduler.getState();
    sendJson(res, 200, {
      ok: true,
      state,
      running: ctx.scheduler.isRunning(),
      briefingInFlight: ctx.scheduler.isBriefingInFlight()
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/scheduler/autopilot') {
    const body = await readJsonBody(req);
    const parsed = AutopilotBriefingPatchSchema.safeParse(body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }
    const autopilot = await ctx.scheduler.updateAutopilotConfig(parsed.data);
    const state = await ctx.scheduler.getState();
    sendJson(res, 200, {
      ok: true,
      autopilot,
      state
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/scheduler/briefing') {
    const body = await readJsonBody(req);
    const parsed = TriggerBriefingBodySchema.safeParse(body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }

    const startedMs = Date.now();
    const requestedMode = parsed.data.mode;
    const effectiveMode =
      requestedMode ?? (ctx.hasCustomBriefingRunner ? 'ai' : 'auto');

    const respondWithLocalBriefing = async () => {
      const localResult = await generateLocalBriefing({
        repoRoot: ctx.repoRoot,
        spaceDir: ctx.spaceDir,
        kb: ctx.kb,
        connectorManager: ctx.connectorManager
      });
      const durationMs = Math.max(0, Date.now() - startedMs);
      ctx.broadcastWorkbenchUpdate(
        'local-briefing',
        'data/core-jarvis/daily-briefing.md'
      );
      const state = await ctx.scheduler.getState();
      const outcome = {
        status: 'success' as const,
        trigger: 'manual' as const,
        dailyRunCount: state.briefing.dailyRunCount,
        maxDailyRuns: state.autopilot.maxDailyRuns,
        summary: localResult.summary,
        durationMs
      };
      sendJson(res, 200, {
        ok: true,
        status: 'generated',
        engine: 'local',
        summary: localResult.summary,
        generatedAt: localResult.generatedAt,
        docCount: localResult.docCount,
        todoCount: localResult.todoCount,
        noteCount: localResult.noteCount,
        connectorCount: localResult.connectorCount,
        outcome,
        state
      });
    };

    if (effectiveMode === 'local') {
      await respondWithLocalBriefing();
      return true;
    }

    if (effectiveMode === 'auto') {
      const kbStats = await getSafeKbStats(ctx.kb);
      const hasKbDocs = kbStats.totalDocuments > 0;
      let canRunAi = false;

      if (hasKbDocs) {
        if (ctx.hasCustomBriefingRunner) {
          canRunAi = true;
        } else {
          const [detection, schedState] = await Promise.all([
            detectLocalClis({
              repoRoot: ctx.repoRoot,
              spaceDir: ctx.spaceDir,
              probeVersion: false
            }),
            ctx.scheduler.getState()
          ]);
          canRunAi =
            Boolean(detection.recommendedAdapter) ||
            schedState.autopilot.preferredAdapter === 'custom';
        }
      }

      if (canRunAi) {
        const outcome = await ctx.scheduler.triggerBriefingNow({
          force: parsed.data.force === true,
          trigger: 'manual'
        });
        if (outcome.status === 'success') {
          await writeReal7DayKbPulse(ctx.repoRoot, ctx.spaceDir, ctx.kb);
          ctx.broadcastWorkbenchUpdate(
            'ai-briefing',
            'data/core-jarvis/daily-briefing.md'
          );
          const [counts, state] = await Promise.all([
            collectSpaceBriefingCounts(ctx.spaceDir, ctx.kb, ctx.connectorManager),
            ctx.scheduler.getState()
          ]);
          sendJson(res, 200, {
            ok: true,
            status: 'generated',
            engine: 'ai',
            summary: outcome.summary ?? '今日跨源晨报已生成。',
            generatedAt: new Date().toISOString(),
            docCount: counts.docCount,
            todoCount: counts.todoCount,
            noteCount: counts.noteCount,
            connectorCount: counts.connectorCount,
            outcome,
            state
          });
          return true;
        }
      }

      // Automatic zero-token local briefing fallback whenever no CLI, no KB docs,
      // or AI run was skipped/unavailable so clicking "生成今日晨报" always succeeds!
      await respondWithLocalBriefing();
      return true;
    }

    // Explicit AI-only mode (or legacy custom runner test mode without explicit `mode`)
    const outcome = await ctx.scheduler.triggerBriefingNow({
      force: parsed.data.force === true,
      trigger: 'manual'
    });
    if (outcome.status === 'success') {
      await writeReal7DayKbPulse(ctx.repoRoot, ctx.spaceDir, ctx.kb);
      ctx.broadcastWorkbenchUpdate(
        'ai-briefing',
        'data/core-jarvis/daily-briefing.md'
      );
    }
    const [counts, state] = await Promise.all([
      collectSpaceBriefingCounts(ctx.spaceDir, ctx.kb, ctx.connectorManager),
      ctx.scheduler.getState()
    ]);
    sendJson(res, 200, {
      ok: outcome.status !== 'error',
      status: outcome.status === 'success' ? 'generated' : outcome.status,
      engine: 'ai',
      summary: outcome.summary ?? outcome.error ?? '',
      generatedAt: new Date().toISOString(),
      docCount: counts.docCount,
      todoCount: counts.todoCount,
      noteCount: counts.noteCount,
      connectorCount: counts.connectorCount,
      outcome,
      state
    });
    return true;
  }

  // =========================================================================
  // 5b. Zero-Token Local Weekly Review & Today Activity Sync Endpoint
  // =========================================================================
  if (method === 'POST' && pathname === '/api/review/weekly-draft') {
    const body = await readJsonBody(req);
    const parsed = WeeklyReviewDraftBodySchema.safeParse(body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }

    const result = await withSpaceLock(ctx.spaceDir, async () =>
      generateLocalWeeklyReview(ctx.spaceDir, {
        syncActivityToday: parsed.data.syncActivityToday,
        syncOnly: parsed.data.syncOnly
      })
    );

    ctx.broadcastWorkbenchUpdate(
      parsed.data.syncOnly ? 'activity-sync' : 'weekly-review-draft',
      parsed.data.syncOnly
        ? 'data/core-review/activity-heatmap.json'
        : 'data/core-review/weekly-review.md'
    );

    sendJson(res, 200, result);
    return true;
  }

  // =========================================================================
  // 6. Local Path Helpers (Loopback-Only, Read-Only statSync, Never Reads .secrets/.vault)
  // =========================================================================
  if (method === 'GET' && pathname === '/api/system/document-folders') {
    if (!enforceLoopback(ctx, req, res)) return true;
    const folders = await discoverDocumentFolders({ spaceDir: ctx.spaceDir });
    sendJson(res, 200, { ok: true, folders });
    return true;
  }

  if (method === 'GET' && pathname === '/api/system/common-dirs') {
    if (!enforceLoopback(ctx, req, res)) return true;
    const dirs = getExistingCommonDirs();
    sendJson(res, 200, {
      ok: true,
      dirs
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/system/check-path') {
    if (!enforceLoopback(ctx, req, res)) return true;
    const body = await readJsonBody(req);
    const parsed = CheckPathBodySchema.safeParse(body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
        issues: parsed.error.issues
      });
      return true;
    }

    const resolvedPath = expandHomePath(parsed.data.path);
    const secretsDir = path.join(ctx.spaceDir, '.secrets');
    const vaultDir = path.join(ctx.spaceDir, '.vault');
    if (
      isPathInsideDir(resolvedPath, secretsDir) ||
      isPathInsideDir(resolvedPath, vaultDir)
    ) {
      throw new SecurityError('Access to .secrets or .vault directory is forbidden.');
    }

    const displayPath = formatDisplayPath(resolvedPath);
    let exists = false;
    let isDirectory = false;
    try {
      const stat = fsSync.statSync(resolvedPath);
      exists = true;
      isDirectory = stat.isDirectory();
    } catch {
      exists = false;
      isDirectory = false;
    }

    sendJson(res, 200, {
      ok: true,
      exists,
      isDirectory,
      resolvedPath,
      displayPath
    });
    return true;
  }

  // =========================================================================
  // 7. MCP Configs & Diagnostics Endpoints
  // =========================================================================
  if (method === 'GET' && pathname === '/api/mcp-configs') {
    if (!enforceLoopback(ctx, req, res)) return true;
    const requestedClient = searchParams.get('client') ?? 'all';
    if (!VALID_MCP_CLIENTS.has(requestedClient)) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        `Unsupported MCP client "${requestedClient}". Expected one of: ${Array.from(VALID_MCP_CLIENTS).join(', ')}.`
      );
      return true;
    }
    const configs = getStructuredMcpConfigs({
      client: requestedClient as McpClient,
      spaceDir: ctx.spaceDir,
      repoRoot: ctx.repoRoot
    });
    sendJson(res, 200, {
      ok: true,
      ...configs
    });
    return true;
  }

  if (method === 'GET' && pathname === '/api/doctor') {
    const report = await runDoctor({
      repoRoot: ctx.repoRoot,
      spaceDir: ctx.spaceDir,
      port: ctx.getPort()
    });
    sendJson(res, 200, {
      ...report
    });
    return true;
  }

  return false;
}

export { emptyKbStats };
