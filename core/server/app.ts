import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type os from 'node:os';
import path from 'node:path';
import { ZodError, z } from 'zod';
import {
  type ConnectorManager,
  ConnectorNotFoundError,
  ConnectorValidationError,
  type IngestDocumentsFn,
  createConnectorManager
} from '../connectors/index.js';
import {
  KbValidationError,
  type KnowledgeBase,
  type KnowledgeBaseOptions,
  createKnowledgeBase
} from '../kb/index.js';
import { createCustomPack, upsertCardData } from '../mcp-server/store.js';
import {
  type MemberAccountManager,
  createMemberAccountManager
} from '../member/index.js';
import {
  type ExecFileFn,
  type NotificationHub,
  NotificationError,
  createNotificationHub
} from '../notifications/index.js';
import {
  type ObsidianVaultService,
  createObsidianVaultService
} from '../obsidian/index.js';
import {
  PLUGIN_HTTP_API_VERSION_HEADER,
  PLUGIN_HTTP_CONTRACT_VERSION,
  PLUGIN_SDK_CHART_PRESETS,
  type PluginManager,
  createPluginManager,
  removeServerRuntimeInfoIfOwned,
  writeServerRuntimeInfo
} from '../plugins/index.js';
import {
  type TieredScheduler,
  createTieredScheduler
} from '../scheduler/index.js';
import {
  CORE_LEDGER_PLUGIN_ID,
  CORE_VAULT_PLUGIN_ID,
  type ChecklistPayload,
  ChecklistPayloadSchema,
  type Layout,
  LayoutSchema,
  LayoutUpdateInputSchema,
  type Profile,
  ProfileSchema,
  SecurityError,
  SpaceOperationError,
  applyKanbanStatusToggle,
  applyLayoutUpdate,
  buildDefaultLayout,
  buildDefaultMoldPayload,
  buildEmptyMoldPayload,
  createMinimalProfile,
  isCleanStartSpace,
  isMemberPluginId,
  listAvailablePacks,
  listAvailableThemes,
  readCardDataFile,
  resolvePackManifest,
  resolvePluginAccessTier,
  resolveRepoRoot,
  resolveSafeChild,
  resolveSpaceDir,
  resolveThemeManifest,
  safeIdSchema,
  withSpaceLock,
  writeCardDataFile
} from '../schema/index.js';
import {
  type FeishuSyncManager,
  createFeishuSyncManager
} from '../sync/index.js';
import {
  type VaultSessionManager,
  createVaultSessionManager
} from '../vault/index.js';
import {
  type GitWorktreeProtectionStatus,
  type UpdaterManager,
  createUpdaterManager,
  resolveWorkbenchVersionDisplay
} from '../updater/index.js';
import { createAddonsRouteHandler } from './addons-routes.js';
import {
  type BookmarkDnsLookupFn,
  handleCardAssetRequest
} from './card-asset-routes.js';
import { createDeskPreferencesRouteHandler } from './desk-preferences-routes.js';
import {
  assertLocalOrLanRequest,
  readJsonBody,
  sendError,
  sendJson
} from './http-utils.js';
import { detectLanInfo } from './lan.js';
import { handleLedgerApiRequest, isLedgerMutationPath } from './ledger-routes.js';
import { handleMemberApiRequest } from './member-routes.js';
import { handleNotificationApiRequest } from './notification-routes.js';
import { handleObsidianApiRequest } from './obsidian-routes.js';
import { handleEnergyApiRequest } from './energy-routes.js';
import { handlePackIconRequest } from './pack-icon-routes.js';
import { handlePluginApiRequest } from './plugin-routes.js';
import { resetWorkbenchSpace } from './space-reset.js';
import { handleSyncApiRequest } from './sync-routes.js';
import {
  type ClientActivitySnapshot,
  type UpdaterIdleCheckSnapshot,
  handleUpdaterApiRequest
} from './updater-routes.js';
import { handleVaultApiRequest } from './vault-routes.js';
import { handleVoice } from './voice.js';
import { createWeatherRouteHandler } from './weather-routes.js';
import { type V2RouteContext, handleV2ApiRequest } from './v2-routes.js';
import {
  type SpaceWatcherHandle,
  type WorkbenchBroadcastEvent,
  createSpaceWatcher
} from './watcher.js';
import {
  hasInitializedSpace,
  loadWorkbenchSnapshot,
  seedSpaceFromExampleIfNeeded
} from './workbench-loader.js';

export interface CreateWorkbenchServerOptions {
  port?: number;
  host?: string;
  spaceDir?: string;
  repoRoot?: string;
  debounceMs?: number;
  networkInterfaces?: () => NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  disableScheduler?: boolean;
  schedulerTickIntervalMs?: number;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  pluginFetch?: typeof fetch;
  pluginWebhookRetryDelaysMs?: readonly number[];
  pluginMaxTotalMediaBytes?: number;
  feishuSyncFetch?: typeof fetch;
  notificationFetch?: typeof fetch;
  notificationExecFile?: ExecFileFn;
  weatherFetch?: typeof fetch;
  weatherNow?: () => number;
  weatherRefreshIntervalMs?: number;
  weatherBackgroundCheckIntervalMs?: number;
  disableWeatherBackground?: boolean;
  disableFeishuSyncBackground?: boolean;
  updaterFetch?: typeof fetch;
  updaterApiBaseUrl?: string;
  updaterShellVersion?: string | null;
  updaterDesktopRuntimeDir?: string | null;
  addonsDir?: string;
  addonsFetch?: typeof fetch;
  memberFetch?: typeof fetch;
  memberApiBaseUrl?: string;
  updaterPublicKeyPem?: string;
  updaterNodeVersion?: string;
  updaterInspectGitWorktree?: (repoRoot: string) => Promise<GitWorktreeProtectionStatus>;
  updaterRunDependencyInstall?: (repoRoot: string) => Promise<void>;
  disableUpdaterBackground?: boolean;
  onRestartRequested?: (info: { fromVersion: string; toVersion: string }) => void;
  kbModelCacheDir?: string;
  kbEmbeddingProviderFactory?: KnowledgeBaseOptions['embeddingProviderFactory'];
  bookmarkPreviewFetch?: typeof fetch;
  bookmarkPreviewDnsLookup?: BookmarkDnsLookupFn;
}

export interface WorkbenchServerHandle {
  start: () => Promise<number>;
  close: () => Promise<void>;
  getPort: () => number;
  spaceDir: string;
  repoRoot: string;
  broadcast: (event: WorkbenchBroadcastEvent) => void;
  broadcastEvent: (eventName: string, data: unknown) => void;
  kb: KnowledgeBase;
  connectorManager: ConnectorManager;
  obsidianService: ObsidianVaultService;
  pluginManager: PluginManager;
  scheduler: TieredScheduler;
  vaultManager: VaultSessionManager;
  feishuSyncManager: FeishuSyncManager;
  updaterManager: UpdaterManager;
  memberAccountManager: MemberAccountManager;
  notificationHub: NotificationHub;
}

const ChecklistToggleRequestSchema = z.object({
  packId: safeIdSchema,
  cardId: safeIdSchema,
  itemId: safeIdSchema,
  checked: z.boolean().optional()
});

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};

export function createWorkbenchServer(
  options: CreateWorkbenchServerOptions = {}
): WorkbenchServerHandle {
  const repoRoot = options.repoRoot
    ? path.resolve(options.repoRoot)
    : resolveRepoRoot(import.meta.url);
  const spaceDir = resolveSpaceDir(options.spaceDir, repoRoot);
  const configuredPort =
    options.port ??
    (process.env.PORT !== undefined && process.env.PORT !== ''
      ? Number(process.env.PORT)
      : 4310);
  const host = options.host ?? process.env.HOST ?? '0.0.0.0';

  let boundPort = Number.isFinite(configuredPort) ? configuredPort : 4310;
  let watcher: SpaceWatcherHandle | null = null;
  let keepaliveTimer: NodeJS.Timeout | null = null;
  let notificationCountdownTimer: NodeJS.Timeout | null = null;
  let notificationCountdownBootTimer: NodeJS.Timeout | null = null;
  let mediaPruneTimer: NodeJS.Timeout | null = null;
  let mediaPruneBootTimer: NodeJS.Timeout | null = null;
  const sseClients = new Set<ServerResponse>();
  const activeChatAborts = new Set<AbortController>();

  const broadcastEvent = (eventName: string, data: unknown): void => {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      if (!client.writableEnded) {
        client.write(frame);
      }
    }
  };

  const broadcast = (event: WorkbenchBroadcastEvent): void => {
    broadcastEvent('workbench-update', event);
  };

  const kb = createKnowledgeBase(spaceDir, {
    modelCacheDir: options.kbModelCacheDir,
    embeddingProviderFactory: options.kbEmbeddingProviderFactory,
    onSemanticStatusChange: (status) => {
      broadcastEvent('kb-semantic-updated', {
        enabled: status.enabled,
        presetId: status.presetId,
        state: status.state,
        modelCached: status.modelCached,
        modelLoaded: status.modelLoaded,
        activeModelId: status.activeModelId,
        otherIndex: status.otherIndex,
        downloadProgress: status.downloadProgress,
        downloadFile: status.downloadFile,
        downloadLoadedBytes: status.downloadLoadedBytes,
        downloadTotalBytes: status.downloadTotalBytes,
        indexingProgress: status.indexingProgress,
        embeddedChunks: status.embeddedChunks,
        totalChunks: status.totalChunks,
        pendingChunks: status.pendingChunks,
        coveragePercent: status.coveragePercent,
        lastError: status.lastError,
        timestamp: new Date().toISOString()
      });
    }
  });
  const connectorManager = createConnectorManager(spaceDir, repoRoot);
  const vaultManager = createVaultSessionManager(spaceDir);

  const ingestDocuments: IngestDocumentsFn = async (docs) => {
    const res = await kb.upsertDocuments(docs);
    return {
      added: res.added,
      updated: res.updated,
      skipped: res.skipped,
      docIds: res.docIds,
      changedDocIds: res.changedDocIds
    };
  };

  const obsidianService = createObsidianVaultService({
    spaceDir,
    connectorManager,
    ingestDocuments,
    hasInitializedSpace: () => hasInitializedSpace(spaceDir)
  });

  const notificationHub = createNotificationHub({
    spaceDir,
    repoRoot,
    fetchFn: options.notificationFetch,
    execFileFn: options.notificationExecFile,
    getLocalWorkbenchUrl: () => `http://127.0.0.1:${boundPort}/#notifications`,
    hasBrowserClient: () => sseClients.size > 0,
    onSchedulesChanged: () => broadcastEvent('notifications-updated', {
      reason: 'schedules-changed', timestamp: new Date().toISOString()
    }),
    onBrowserNotification: (alert) => {
      broadcastEvent('notification-alert', alert);
      let activeCount = 0;
      for (const client of sseClients) {
        if (!client.writableEnded) activeCount += 1;
      }
      return activeCount;
    },
    onStatusChanged: (meta) => {
      broadcastEvent('notifications-updated', meta);
    }
  });

  const pluginManager = createPluginManager({
    repoRoot,
    spaceDir,
    ingestDocuments,
    kb,
    notificationHub,
    fetchFn: options.pluginFetch,
    webhookRetryDelaysMs: options.pluginWebhookRetryDelaysMs,
    maxTotalMediaBytes: options.pluginMaxTotalMediaBytes
  });

  const readServerVersion = (): string => {
    try {
      const parsed = JSON.parse(
        fsSync.readFileSync(path.join(repoRoot, 'package.json'), 'utf-8')
      ) as { version?: unknown };
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // fallback
    }
    return '0.1.0';
  };

  const syncServerRuntimeInfo = async (): Promise<void> => {
    // Strictly obey zero-pollution: only publish `.runtime/server.json` once `my-space/` is initialized
    if (!hasInitializedSpace(spaceDir)) return;
    await writeServerRuntimeInfo(spaceDir, {
      port: boundPort,
      host,
      baseUrl: `http://127.0.0.1:${boundPort}`,
      pid: process.pid,
      workbenchVersion: readServerVersion(),
      startedAt: new Date().toISOString()
    }).catch(() => undefined);
  };

  const memberAccountManager = createMemberAccountManager({
    spaceDir,
    apiBaseUrl: options.memberApiBaseUrl ?? options.updaterApiBaseUrl,
    fetchFn: options.memberFetch ?? options.updaterFetch,
    onStatusChanged: (status) => {
      broadcastEvent('member-updated', {
        authenticated: status.authenticated,
        isVip: status.user?.isVip ?? false,
        isAnnualVip: status.user?.isAnnualVip ?? false,
        isTrialVip: status.user?.isTrialVip ?? false,
        expiresAt: status.user?.expiresAt ?? null,
        timestamp: new Date().toISOString()
      });
    }
  });

  const updaterManager = createUpdaterManager({
    repoRoot,
    spaceDir,
    pluginManager,
    memberAccountManager,
    apiBaseUrl: options.updaterApiBaseUrl,
    publicKeyPem: options.updaterPublicKeyPem,
    fetchFn: options.updaterFetch,
    nodeVersion: options.updaterNodeVersion,
    shellVersion: options.updaterShellVersion,
    desktopRuntimeDir: options.updaterDesktopRuntimeDir,
    inspectGitWorktree: options.updaterInspectGitWorktree,
    runDependencyInstall: options.updaterRunDependencyInstall,
    isBusy: () => activeChatAborts.size > 0,
    onStatusChanged: ({ action, status }) => {
      broadcastEvent('updater-updated', {
        action,
        currentVersion: status.currentVersion,
        updateAvailable: status.updateAvailable,
        latestVersion: status.latestRelease?.version ?? null,
        stagedVersion: status.stagedRelease?.version ?? null,
        pluginUpdatesCount: status.pluginUpdatesCount,
        hasAnnouncement: Boolean(status.announcement),
        inFlight: status.inFlight,
        timestamp: new Date().toISOString()
      });
    },
    onWorkbenchMutated: (reason) => {
      watcher?.scheduleBroadcast(reason, 'plugins');
    },
    onRestartRequested: options.onRestartRequested
  });

  const feishuSyncManager = createFeishuSyncManager({
    spaceDir,
    getPort: () => boundPort,
    kb,
    vaultManager,
    fetchFn: options.feishuSyncFetch,
    onStatusChanged: (snapshot) => {
      // Emit strictly safe metadata over SSE (never include secret or vault filenames)
      broadcastEvent('feishu-sync-updated', {
        configured: snapshot.configured,
        authorized: snapshot.authorized,
        inFlight: snapshot.inFlight,
        tokenState: snapshot.token.state,
        syncState: snapshot.sync.state,
        isDirty: snapshot.sync.isDirty,
        hasConflict: Boolean(snapshot.sync.conflict),
        syncedBytes: snapshot.storage.syncedBytes,
        syncedFileCount: snapshot.storage.syncedFileCount,
        lastSyncAt: snapshot.sync.lastSyncAt,
        timestamp: new Date().toISOString()
      });
      if (snapshot.sync.state === 'conflict' && snapshot.sync.conflict) {
        void notificationHub
          .notifyFeishuSyncAlert({
            state: 'conflict',
            message: snapshot.sync.conflict.message
          })
          .catch(() => undefined);
      } else if (
        snapshot.token.state === 'refresh_expired' ||
        snapshot.sync.state === 'token_expired'
      ) {
        void notificationHub
          .notifyFeishuSyncAlert({
            state: 'token_expired',
            message: '飞书云空间同步授权令牌已过期，请回到电脑端工作台重新授权。'
          })
          .catch(() => undefined);
      }
    },
    onSpaceMutated: (reason) => {
      watcher?.scheduleBroadcast(reason, null);
      broadcastEvent('vault-updated', {
        action: 'changed',
        timestamp: new Date().toISOString()
      });
      broadcastEvent('chat-updated', {
        reason: 'feishu-sync-pull',
        timestamp: new Date().toISOString()
      });
    }
  });

  const scheduler = createTieredScheduler({
    spaceDir,
    tickIntervalMs: options.schedulerTickIntervalMs,
    getConnectorSchedules: async () => {
      const list = await connectorManager.listConnectors();
      return list.map((c) => ({
        connectorId: c.id,
        enabled: c.enabled,
        intervalMinutes: c.intervalMinutes,
        lastSyncedAt: c.lastSyncAt ?? null
      }));
    },
    runConnectorSync: async (connectorId) => {
      const res = await connectorManager.syncConnector(connectorId, {
        mode: 'incremental',
        ingestDocuments
      });
      const nowIso = new Date().toISOString();
      broadcastEvent('connector-synced', {
        connectorId,
        ok: res.ok,
        mode: res.mode,
        stats: res.stats,
        syncedAt: res.syncedAt,
        summary: res.summary,
        timestamp: nowIso
      });
      if (res.stats.added > 0 || res.stats.updated > 0) {
        broadcastEvent('kb-updated', {
          reason: 'scheduled-sync',
          connectorId,
          added: res.stats.added,
          updated: res.stats.updated,
          timestamp: nowIso
        });
      }
      return {
        ok: res.ok,
        added: res.stats.added,
        updated: res.stats.updated,
        skipped: res.stats.skipped,
        summary: res.summary,
        error: res.error
      };
    },
    onEvent: (event) => {
      broadcastEvent('scheduler-event', event);
      if (event.type === 'connector_sync_failed') {
        void notificationHub
          .notifyConnectorSyncError({
            connectorId: event.outcome.connectorId,
            error: event.outcome.error ?? event.outcome.summary ?? '未知同步异常'
          })
          .catch(() => undefined);
      }
    }
  });

  const clientActivity: ClientActivitySnapshot = {
    hasUnsavedEdits: false,
    voiceActive: false,
    lastInteractionAt: Date.now(),
    updatedAt: 0
  };

  const recordClientActivity = (patch: {
    hasUnsavedEdits?: boolean;
    voiceActive?: boolean;
    lastInteractionAt?: number;
  }): ClientActivitySnapshot => {
    if (typeof patch.hasUnsavedEdits === 'boolean') {
      clientActivity.hasUnsavedEdits = patch.hasUnsavedEdits;
    }
    if (typeof patch.voiceActive === 'boolean') {
      clientActivity.voiceActive = patch.voiceActive;
    }
    if (typeof patch.lastInteractionAt === 'number' && Number.isFinite(patch.lastInteractionAt)) {
      clientActivity.lastInteractionAt = patch.lastInteractionAt;
    }
    clientActivity.updatedAt = Date.now();
    return { ...clientActivity };
  };

  const evaluateIdleCheck = async (): Promise<UpdaterIdleCheckSnapshot> => {
    const status = await updaterManager.getStatus();
    const feishuSnapshot = await feishuSyncManager.getStatus().catch(() => null);
    const reasons: string[] = [];
    const activeChatCount = activeChatAborts.size;
    const feishuSyncInFlight = Boolean(feishuSnapshot?.inFlight);
    const staleHeartbeat =
      clientActivity.updatedAt > 0 && Date.now() - clientActivity.updatedAt > 5 * 60 * 1000;
    const clientBusy =
      !staleHeartbeat && (clientActivity.hasUnsavedEdits || clientActivity.voiceActive);
    const idleMs = Math.max(0, Date.now() - clientActivity.lastInteractionAt);

    if (!status.pendingSlotVersion && !status.stagedRelease) {
      reasons.push('no-pending-update');
    }
    if (!status.autoUpdateEnabled) {
      reasons.push('auto-update-disabled');
    }
    if (activeChatCount > 0) {
      reasons.push('active-ai-chat');
    }
    if (feishuSyncInFlight) {
      reasons.push('feishu-sync-in-flight');
    }
    if (status.inFlight.applyingRelease || status.inFlight.stagingRelease || status.inFlight.installingPluginId) {
      reasons.push('updater-busy');
    }
    if (clientBusy) {
      if (clientActivity.voiceActive) reasons.push('voice-session-active');
      if (clientActivity.hasUnsavedEdits) reasons.push('unsaved-client-edits');
    }

    return {
      safeToHotSwap: reasons.length === 0,
      reasons,
      currentVersion: status.currentVersion,
      pendingSlotVersion: status.pendingSlotVersion ?? null,
      stagedReleaseVersion: status.stagedRelease?.version ?? null,
      activeChatCount,
      feishuSyncInFlight,
      clientBusy,
      idleMs
    };
  };

  const addonsRoutes = createAddonsRouteHandler({
    repoRoot,
    spaceDir,
    addonsDir: options.addonsDir,
    apiBaseUrl: options.updaterApiBaseUrl,
    fetchFn: options.addonsFetch ?? options.updaterFetch,
    updaterManager,
    resolveRemoteAddress: options.resolveRemoteAddress,
    onAddonStatusChanged: (event) => {
      broadcastEvent('addons-updated', event);
    }
  });

  const weatherRoutes = createWeatherRouteHandler({
    spaceDir,
    broadcastEvent,
    resolveRemoteAddress: options.resolveRemoteAddress,
    weatherFetch: options.weatherFetch,
    now: options.weatherNow,
    refreshIntervalMs: options.weatherRefreshIntervalMs,
    backgroundCheckIntervalMs: options.weatherBackgroundCheckIntervalMs
  });

  const deskPreferencesRoutes = createDeskPreferencesRouteHandler({
    spaceDir,
    broadcastEvent,
    resolveRemoteAddress: options.resolveRemoteAddress
  });

  const isEncryptedPluginEnabled = async (pluginId: string): Promise<boolean> => {
    const plugin = await pluginManager.getPlugin(pluginId).catch(() => null);
    return plugin ? plugin.enabled : true;
  };
  const isVaultPluginEnabled = () => isEncryptedPluginEnabled(CORE_VAULT_PLUGIN_ID);
  const isLedgerPluginEnabled = () => isEncryptedPluginEnabled(CORE_LEDGER_PLUGIN_ID);

  const reconcileEncryptedPluginsSession = async (changedPluginId?: string): Promise<void> => {
    const [vaultOn, ledgerOn] = await Promise.all([
      isVaultPluginEnabled(),
      isLedgerPluginEnabled()
    ]);
    if (!vaultOn) {
      vaultManager.clearInMemorySecrets();
    }
    if (!ledgerOn) {
      vaultManager.clearInMemoryLedger();
    }
    if (!vaultOn && !ledgerOn) {
      vaultManager.lockAndZero('plugin-disabled');
      broadcastEvent('vault-updated', {
        action: 'locked',
        timestamp: new Date().toISOString()
      });
      return;
    }
    if (
      changedPluginId === CORE_VAULT_PLUGIN_ID ||
      changedPluginId === CORE_LEDGER_PLUGIN_ID
    ) {
      broadcastEvent('vault-updated', {
        action: 'changed',
        timestamp: new Date().toISOString()
      });
    }
  };

  const v2RouteContext: V2RouteContext = {
    repoRoot,
    spaceDir,
    getPort: () => boundPort,
    kb,
    connectorManager,
    scheduler,
    vaultManager,
    isLedgerPluginEnabled,
    ingestDocuments,
    broadcastEvent,
    broadcastWorkbenchUpdate: (reason, relPath = null) => {
      watcher?.scheduleBroadcast(reason, relPath);
    },
    activeChatAborts,
    resolveRemoteAddress: options.resolveRemoteAddress
  };

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    let pathname: string;
    let searchParams: URLSearchParams;
    try {
      const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      pathname = decodeURIComponent(parsedUrl.pathname);
      searchParams = parsedUrl.searchParams;
    } catch {
      sendError(res, 400, 'BAD_PATH', 'Invalid URL encoding');
      return;
    }

    if (pathname === '/api/voice') {
      return handleVoice(req, res, {
        resolveRemoteAddress: options.resolveRemoteAddress
      });
    }

    if (await addonsRoutes.handleRequest(req, res, method, pathname)) {
      return;
    }

    if (
      await weatherRoutes.handleRequest(req, res, method, pathname, searchParams)
    ) {
      return;
    }

    if (await deskPreferencesRoutes.handleRequest(req, res, method, pathname)) {
      return;
    }

    if (method === 'GET' && pathname === '/api/health') {
      const access = assertLocalOrLanRequest(req, {
        resolveRemoteAddress: options.resolveRemoteAddress
      });
      const currentVersion = updaterManager.getCurrentVersion();
      const versionDisplay = await resolveWorkbenchVersionDisplay(repoRoot, {
        pkgVersion: currentVersion,
        spaceDir
      });
      sendJson(res, 200, {
        ok: true,
        version: currentVersion,
        displayVersion: versionDisplay.displayVersion,
        isLocalDevBuild: versionDisplay.isLocalDevBuild,
        shellVersion: updaterManager.getShellVersion(),
        desktopSlotMode: Boolean(updaterManager.getDesktopRuntimeDir()),
        port: boundPort,
        spaceDir,
        isDemoFallback: !hasInitializedSpace(spaceDir),
        requestAccess: access.ok
          ? { isLoopback: access.isLoopback, isLan: access.isLan }
          : { isLoopback: false, isLan: false },
        timestamp: new Date().toISOString()
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/workbench') {
      const snapshot = await loadWorkbenchSnapshot(repoRoot, spaceDir);
      sendJson(res, 200, snapshot);
      return;
    }

    const themeCssMatch = /^\/api\/themes\/([^/]+)\/stylesheet$/.exec(pathname);
    if (method === 'GET' && themeCssMatch) {
      const themeId = themeCssMatch[1];
      const idCheck = safeIdSchema.safeParse(themeId);
      if (!idCheck.success) {
        sendError(res, 400, 'INVALID_THEME_ID', 'Invalid theme ID.');
        return;
      }

      const theme = await resolveThemeManifest(repoRoot, idCheck.data);
      if (!theme || !fsSync.existsSync(theme.stylesheetPath)) {
        sendError(res, 404, 'UNKNOWN_THEME', `Theme stylesheet for "${idCheck.data}" not found.`);
        return;
      }

      const css = await fs.readFile(theme.stylesheetPath, 'utf-8');
      res.writeHead(200, {
        'Content-Type': 'text/css; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.end(css);
      return;
    }

    // Shared offline Plugin Chart SDK (`/api/plugin-sdk/*`)
    // Served with CORS `*` + CORP `cross-origin` so both opaque-origin `local-bundle`
    // sandboxed iframes (`sandbox="allow-scripts"`) and cross-port `remote-url` plugins
    // can load the unified C-Zero ECharts runtime cleanly without external CDNs.
    if (pathname.startsWith('/api/plugin-sdk/')) {
      const sdkCorsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'X-Content-Type-Options': 'nosniff',
        [PLUGIN_HTTP_API_VERSION_HEADER]: PLUGIN_HTTP_CONTRACT_VERSION,
        'Cache-Control': 'no-cache'
      };

      if (method === 'OPTIONS') {
        res.writeHead(204, sdkCorsHeaders);
        res.end();
        return;
      }

      if (method === 'GET' || method === 'HEAD') {
        const sdkDir = path.join(repoRoot, 'dist', 'plugin-sdk');
        const esmPath = path.join(sdkDir, 'czero-chart.js');
        const umdPath = path.join(sdkDir, 'czero-chart.umd.js');
        const jarvisEsmPath = path.join(sdkDir, 'czero-jarvis.js');
        const jarvisUmdPath = path.join(sdkDir, 'czero-jarvis.umd.js');

        if (pathname === '/api/plugin-sdk/manifest.json') {
          const payload = JSON.stringify(
            {
              ok: true,
              sdkVersion: '1.0.0',
              workbenchVersion: updaterManager.getCurrentVersion(),
              bridgeProtocol: 'czero-plugin-bridge-v1',
              jarvisBridge: {
                protocol: 'czero-plugin-bridge-v1',
                action: 'jarvis.trigger',
                deepLinkHash: '#jarvis',
                deepLinkTemplate: '#jarvis?prompt=<prompt>&packId=<pluginId>&label=<label>'
              },
              engine: 'echarts',
              themeName: 'czero-editorial',
              supportedPresets: PLUGIN_SDK_CHART_PRESETS,
              styleStandard: {
                identity: 'C-Zero Editorial Studio',
                defaultRenderer: 'svg',
                canvasThresholdPoints: 300,
                axisLineVisible: false,
                splitLineDash: [2, 3],
                barRadiusPx: 6,
                lineSmooth: 0.34,
                donutRadius: ['54%', '82%'],
                tooltipConfine: true,
                toolboxAllowed: false
              },
              assets: {
                chartEsm: {
                  url: '/api/plugin-sdk/czero-chart.js',
                  format: 'esm',
                  available: fsSync.existsSync(esmPath)
                },
                chartUmd: {
                  url: '/api/plugin-sdk/czero-chart.umd.js',
                  format: 'umd',
                  globalName: 'CZeroChart',
                  available: fsSync.existsSync(umdPath)
                },
                jarvisEsm: {
                  url: '/api/plugin-sdk/czero-jarvis.js',
                  format: 'esm',
                  available: fsSync.existsSync(jarvisEsmPath)
                },
                jarvisUmd: {
                  url: '/api/plugin-sdk/czero-jarvis.umd.js',
                  format: 'umd',
                  globalName: 'CZeroJarvis',
                  available: fsSync.existsSync(jarvisUmdPath)
                }
              }
            },
            null,
            2
          );
          res.writeHead(200, {
            ...sdkCorsHeaders,
            'Content-Type': 'application/json; charset=utf-8'
          });
          res.end(method === 'HEAD' ? undefined : payload);
          return;
        }

        const assetMap: Record<string, string> = {
          '/api/plugin-sdk/czero-chart.js': esmPath,
          '/api/plugin-sdk/czero-chart.umd.js': umdPath,
          '/api/plugin-sdk/czero-jarvis.js': jarvisEsmPath,
          '/api/plugin-sdk/czero-jarvis.umd.js': jarvisUmdPath
        };
        const targetFile = assetMap[pathname];
        if (!targetFile) {
          res.writeHead(404, {
            ...sdkCorsHeaders,
            'Content-Type': 'application/json; charset=utf-8'
          });
          res.end(
            method === 'HEAD'
              ? undefined
              : JSON.stringify({
                  ok: false,
                  error: {
                    code: 'UNKNOWN_SDK_ASSET',
                    message: `Unknown plugin SDK asset "${pathname}".`
                  }
                })
          );
          return;
        }

        if (!fsSync.existsSync(targetFile)) {
          res.writeHead(503, {
            ...sdkCorsHeaders,
            'Content-Type': 'application/json; charset=utf-8'
          });
          res.end(
            method === 'HEAD'
              ? undefined
              : JSON.stringify({
                  ok: false,
                  error: {
                    code: 'PLUGIN_SDK_NOT_BUILT',
                    message:
                      'Shared plugin chart SDK is not built yet. Run "npm run build:plugin-sdk" or "npm run build".'
                  }
                })
          );
          return;
        }

        const bytes = await fs.readFile(targetFile);
        res.writeHead(200, {
          ...sdkCorsHeaders,
          'Content-Type': 'text/javascript; charset=utf-8',
          'Content-Length': String(bytes.byteLength)
        });
        res.end(method === 'HEAD' ? undefined : bytes);
        return;
      }
    }

    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.flushHeaders?.();
      res.write(': connected\n\n');
      sseClients.add(res);
      notificationHub.browserConnected();

      const cleanup = () => {
        sseClients.delete(res);
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
      return;
    }

    if (method === 'GET' && pathname === '/api/lan-info') {
      const lanInfo = await detectLanInfo(boundPort, {
        networkInterfaces: options.networkInterfaces
      });
      sendJson(res, 200, lanInfo);
      return;
    }

    if (method === 'GET' && pathname === '/manifest.webmanifest') {
      res.writeHead(200, {
        'Content-Type': 'application/manifest+json; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.end(
        JSON.stringify(
          {
            name: 'C-Zero LifeOS 工作台',
            short_name: 'C-Zero LifeOS',
            description: '千人千面个人 AI 生活工作台 · 局域网实时联动',
            start_url: '/',
            display: 'standalone',
            background_color: '#f7f7f5',
            theme_color: '#f7f7f5',
            icons: [{ src: '/mark.svg', sizes: 'any', type: 'image/svg+xml' }],
            lang: 'zh-CN'
          },
          null,
          2
        )
      );
      return;
    }

    if (method === 'POST' && pathname === '/api/checklist/toggle') {
      const body = await readJsonBody(req);
      const parsed = ChecklistToggleRequestSchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
          issues: parsed.error.issues
        });
        return;
      }

      const { packId, cardId, itemId, checked } = parsed.data;
      if (isMemberPluginId(packId)) {
        const plugin = await pluginManager.getPlugin(packId);
        const snap = await updaterManager.getStatus().catch(() => null);
        const remoteTier = snap?.memberCatalogPlugins?.find((p) => p.id === packId)?.accessTier;
        const effectiveTier =
          remoteTier === 'trial_or_paid' || remoteTier === 'paid_only'
            ? remoteTier
            : plugin
              ? resolvePluginAccessTier(plugin.manifest)
              : 'paid_only';
        const ent = await memberAccountManager.evaluatePluginEntitlement(packId, effectiveTier);
        if (!ent.allowed) {
          sendError(
            res,
            ent.reasonCode === 'LOGIN_REQUIRED' ? 401 : 403,
            'MEMBERSHIP_READ_ONLY',
            ent.message
          );
          return;
        }
      }
      const toggleOutcome = await withSpaceLock(spaceDir, async () => {
        const exampleDir = path.join(repoRoot, 'my-space.example');
        const lookupSpaceDir = hasInitializedSpace(spaceDir)
          ? spaceDir
          : hasInitializedSpace(exampleDir)
            ? exampleDir
            : undefined;

        const lookup = await resolvePackManifest(repoRoot, lookupSpaceDir, packId);
        if (!lookup) {
          throw new SpaceOperationError('UNKNOWN_PACK', `Pack "${packId}" was not found.`, {
            statusCode: 404
          });
        }

        const card = lookup.manifest.cards.find((c) => c.id === cardId);
        if (!card) {
          throw new SpaceOperationError(
            'UNKNOWN_CARD',
            `Card "${cardId}" does not exist in pack "${packId}".`,
            { statusCode: 404 }
          );
        }
        if (card.mold !== 'checklist-card') {
          throw new SpaceOperationError(
            'UNSUPPORTED_MOLD',
            `Card "${cardId}" uses mold "${card.mold}", expected "checklist-card".`,
            { statusCode: 400 }
          );
        }

        // Pre-validate item presence before seeding spaceDir
        const cleanStart = hasInitializedSpace(spaceDir) && isCleanStartSpace(spaceDir);
        let previewPayload: ChecklistPayload | null = null;
        if (lookupSpaceDir) {
          const previewPath = resolveSafeChild(lookupSpaceDir, 'data', packId, card.dataFile);
          if (fsSync.existsSync(previewPath)) {
            previewPayload = (await readCardDataFile(previewPath, card)) as ChecklistPayload;
          }
        }
        if (!previewPayload && cleanStart) {
          previewPayload = buildEmptyMoldPayload(card, packId) as ChecklistPayload;
        }
        if (!previewPayload && lookup.packDir) {
          const defaultPath = resolveSafeChild(lookup.packDir, 'defaults', card.dataFile);
          if (fsSync.existsSync(defaultPath)) {
            previewPayload = (await readCardDataFile(defaultPath, card)) as ChecklistPayload;
          }
        }
        if (!previewPayload) {
          previewPayload = buildDefaultMoldPayload(card) as ChecklistPayload;
        }

        const previewHasItem = previewPayload.groups.some((g) =>
          g.items.some((i) => i.id === itemId)
        );
        if (!previewHasItem) {
          throw new SpaceOperationError(
            'UNKNOWN_ITEM',
            `Checklist item "${itemId}" was not found in "${packId}/${cardId}".`,
            { statusCode: 404 }
          );
        }

        await seedSpaceFromExampleIfNeeded(repoRoot, spaceDir);

        const targetPath = resolveSafeChild(spaceDir, 'data', packId, card.dataFile);
        let current: ChecklistPayload;
        if (fsSync.existsSync(targetPath)) {
          current = (await readCardDataFile(targetPath, card)) as ChecklistPayload;
        } else {
          current = previewPayload;
        }

        const toggled = applyKanbanStatusToggle(current.groups, itemId, checked);
        if (!toggled.found) {
          throw new SpaceOperationError(
            'UNKNOWN_ITEM',
            `Checklist item "${itemId}" was not found in "${packId}/${cardId}".`,
            { statusCode: 404 }
          );
        }
        const nextCheckedState = toggled.checked;
        const nextGroups = toggled.groups;

        const validated = ChecklistPayloadSchema.parse({
          ...current,
          groups: nextGroups
        });

        await writeCardDataFile(targetPath, card, validated);
        watcher?.scheduleBroadcast('checklist-toggle', path.join('data', packId, card.dataFile));

        return {
          ok: true,
          packId,
          cardId,
          itemId,
          checked: nextCheckedState,
          card: {
            id: card.id,
            title: card.title,
            subtitle: card.subtitle,
            mold: card.mold,
            dataFile: card.dataFile,
            defaultSize: card.defaultSize,
            homeFeatured: card.homeFeatured,
            description: card.description,
            data: validated
          }
        };
      });

      sendJson(res, 200, toggleOutcome);
      return;
    }

    if (method === 'POST' && pathname === '/api/layout') {
      const body = await readJsonBody(req);
      const parsed = LayoutUpdateInputSchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
          issues: parsed.error.issues
        });
        return;
      }

      const layoutOutcome = await withSpaceLock(spaceDir, async () => {
        if (!hasInitializedSpace(spaceDir)) {
          // Pre-validate against fallback example space before seeding spaceDir
          const exampleDir = path.join(repoRoot, 'my-space.example');
          const hasExample = hasInitializedSpace(exampleDir);
          const previewSpaceDir = hasExample ? exampleDir : undefined;

          let fallbackLayout: Layout;
          if (hasExample) {
            const rawLayout = await fs.readFile(path.join(exampleDir, 'layout.json'), 'utf-8');
            fallbackLayout = LayoutSchema.parse(JSON.parse(rawLayout));
          } else {
            fallbackLayout = await buildDefaultLayout(repoRoot, spaceDir);
          }

          let fallbackProfile: Profile;
          if (hasExample) {
            const rawProfile = await fs.readFile(path.join(exampleDir, 'profile.json'), 'utf-8');
            fallbackProfile = ProfileSchema.parse(JSON.parse(rawProfile));
          } else {
            fallbackProfile = createMinimalProfile();
          }

          const update = parsed.data;

          if (update.activeTheme !== undefined) {
            const themeLookup = await resolveThemeManifest(repoRoot, update.activeTheme);
            if (!themeLookup) {
              const themes = await listAvailableThemes(repoRoot);
              throw new SpaceOperationError(
                'UNKNOWN_THEME',
                `Theme "${update.activeTheme}" was not found.`,
                {
                  statusCode: 404,
                  correctionHint: `Available themes: ${themes.map((t) => t.manifest.id).join(', ')}`
                }
              );
            }
          }

          const deduplicate = (vals: readonly string[]) => Array.from(new Set(vals));
          let nextEnabledPacks = update.enabledPacks
            ? deduplicate(update.enabledPacks)
            : [...fallbackLayout.enabledPacks];
          if (update.enablePacks && update.enablePacks.length > 0) {
            nextEnabledPacks = deduplicate([...nextEnabledPacks, ...update.enablePacks]);
          }
          if (update.disablePacks && update.disablePacks.length > 0) {
            const disableSet = new Set(update.disablePacks);
            nextEnabledPacks = nextEnabledPacks.filter((id) => !disableSet.has(id));
          }
          const referencedPacks = deduplicate([
            ...nextEnabledPacks,
            ...(update.enablePacks ?? []),
            ...(update.disablePacks ?? []),
            ...(update.bentoCards?.map((c) => c.packId) ?? []),
            ...(update.updateCard ? [update.updateCard.packId] : []),
            ...Object.keys(update.packOverrides ?? {})
          ]);

          const packMap = new Map<string, NonNullable<Awaited<ReturnType<typeof resolvePackManifest>>>>();
          for (const packId of referencedPacks) {
            const packLookup = await resolvePackManifest(repoRoot, previewSpaceDir, packId);
            if (!packLookup) {
              const available = await listAvailablePacks(repoRoot, previewSpaceDir);
              throw new SpaceOperationError('UNKNOWN_PACK', `Pack "${packId}" was not found.`, {
                statusCode: 404,
                correctionHint: `Available packs: ${available.map((p) => p.manifest.id).join(', ')}`
              });
            }
            packMap.set(packId, packLookup);
          }

          const assertCardExists = (pId: string, cId: string): void => {
            const pack = packMap.get(pId);
            if (!pack || !pack.manifest.cards.some((c) => c.id === cId)) {
              const validCards = pack?.manifest.cards.map((c) => c.id).join(', ') || '(none)';
              throw new SpaceOperationError(
                'UNKNOWN_CARD',
                `Card "${cId}" does not exist in pack "${pId}".`,
                {
                  statusCode: 404,
                  correctionHint: `Valid cards for "${pId}": ${validCards}`
                }
              );
            }
          };

          if (update.bentoCards) {
            for (const c of update.bentoCards) {
              assertCardExists(c.packId, c.cardId);
            }
          }
          if (update.updateCard) {
            assertCardExists(update.updateCard.packId, update.updateCard.cardId);
          }

          if (update.profilePatch) {
            const mergedConstraints = update.profilePatch.crossPackConstraints
              ? {
                  ...fallbackProfile.crossPackConstraints,
                  ...update.profilePatch.crossPackConstraints
                }
              : fallbackProfile.crossPackConstraints;
            let mergedOnboarding = fallbackProfile.onboarding;
            if (update.profilePatch.onboarding) {
              const patchOnb = update.profilePatch.onboarding;
              const baseOnb = fallbackProfile.onboarding ?? {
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
                  ? { completedSteps: deduplicate(patchOnb.completedSteps) }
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
            const profileCandidate = {
              ...fallbackProfile,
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
              crossPackConstraints: mergedConstraints
            };
            const profileCheck = ProfileSchema.safeParse(profileCandidate);
            if (!profileCheck.success) {
              throw new SpaceOperationError('VALIDATION_ERROR', profileCheck.error.message, {
                statusCode: 400,
                issues: profileCheck.error.issues,
                correctionHint: 'Check profilePatch field types and length constraints.'
              });
            }
          }

          const wantsCleanInit =
            update.seedMode === 'empty' ||
            update.profilePatch?.onboarding?.cleanStartApplied === true;
          if (!wantsCleanInit) {
            await seedSpaceFromExampleIfNeeded(repoRoot, spaceDir);
          }
        }

        const result = await applyLayoutUpdate(repoRoot, spaceDir, parsed.data);
        await reconcileEncryptedPluginsSession();
        watcher?.scheduleBroadcast('layout-update', 'layout.json');

        return {
          ok: true,
          layout: result.layout,
          profile: result.profile,
          seededFiles: result.seededFiles
        };
      });

      sendJson(res, 200, layoutOutcome);
      return;
    }

    if (method === 'POST' && pathname === '/api/cards/upsert') {
      const body = await readJsonBody(req);
      const rawPackId =
        body && typeof body === 'object' && !Array.isArray(body) && typeof (body as Record<string, unknown>).packId === 'string'
          ? String((body as Record<string, unknown>).packId).trim().toLowerCase()
          : '';
      if (rawPackId && isMemberPluginId(rawPackId)) {
        const plugin = await pluginManager.getPlugin(rawPackId);
        const snap = await updaterManager.getStatus().catch(() => null);
        const remoteTier = snap?.memberCatalogPlugins?.find((p) => p.id === rawPackId)?.accessTier;
        const effectiveTier =
          remoteTier === 'trial_or_paid' || remoteTier === 'paid_only'
            ? remoteTier
            : plugin
              ? resolvePluginAccessTier(plugin.manifest)
              : 'paid_only';
        const ent = await memberAccountManager.evaluatePluginEntitlement(rawPackId, effectiveTier);
        if (!ent.allowed) {
          sendError(
            res,
            ent.reasonCode === 'LOGIN_REQUIRED' ? 401 : 403,
            'MEMBERSHIP_READ_ONLY',
            ent.message
          );
          return;
        }
      }
      const exampleDir = path.join(repoRoot, 'my-space.example');
      const fallbackSpaceDir = hasInitializedSpace(exampleDir) ? exampleDir : undefined;

      const outcome = await upsertCardData({ repoRoot, spaceDir }, body, {
        fallbackSpaceDir,
        beforeInitSpace: async () => {
          if (!hasInitializedSpace(spaceDir)) {
            await seedSpaceFromExampleIfNeeded(repoRoot, spaceDir);
          }
        }
      });
      if (outcome.packId === 'core-memo') {
        await notificationHub.syncMemoReminders().catch(() => {});
      }
      watcher?.scheduleBroadcast(
        'card-upsert',
        path.join('data', outcome.packId, outcome.dataFile)
      );
      sendJson(res, 200, outcome);
      return;
    }

    if (method === 'POST' && pathname === '/api/space/reset') {
      const access = assertLocalOrLanRequest(req, {
        resolveRemoteAddress: options.resolveRemoteAddress
      });
      if (!access.ok) {
        sendError(res, access.status, access.code, access.message);
        return;
      }
      const body = await readJsonBody(req);
      const outcome = await resetWorkbenchSpace({
        repoRoot,
        spaceDir,
        kb,
        input: body
      });
      if (outcome.mode === 'clean-start') notificationHub.clearScheduledNotifications();
      const nowIso = new Date().toISOString();
      watcher?.scheduleBroadcast('space-reset', null);
      broadcastEvent('kb-updated', {
        reason: 'space-reset',
        mode: outcome.mode,
        clearedKb: outcome.clearedKb,
        timestamp: nowIso
      });
      broadcastEvent('connector-updated', {
        reason: 'space-reset',
        mode: outcome.mode,
        clearedKb: outcome.clearedKb,
        clearedConnectors: outcome.clearedConnectors,
        timestamp: nowIso
      });
      sendJson(res, 200, outcome);
      return;
    }

    if (method === 'POST' && pathname === '/api/custom-packs') {
      const body = await readJsonBody(req);
      const outcome = await createCustomPack({ repoRoot, spaceDir }, body, {
        beforeInitSpace: async () => {
          if (!hasInitializedSpace(spaceDir)) {
            await seedSpaceFromExampleIfNeeded(repoRoot, spaceDir);
          }
        }
      });
      watcher?.scheduleBroadcast('custom-pack', 'plugins');
      feishuSyncManager.markDirty('plugin-created');
      sendJson(res, 200, outcome);
      return;
    }

    if (pathname.startsWith('/api/')) {
      const handledLedger = await handleLedgerApiRequest({
        req,
        res,
        pathname,
        method,
        searchParams,
        vaultManager,
        resolveRemoteAddress: options.resolveRemoteAddress,
        isLedgerPluginEnabled,
        onLedgerChanged: (action) => {
          broadcastEvent('vault-updated', {
            action,
            timestamp: new Date().toISOString()
          });
        }
      });
      if (handledLedger) {
        if (
          res.statusCode >= 200 &&
          res.statusCode < 300 &&
          isLedgerMutationPath(method, pathname)
        ) {
          feishuSyncManager.markDirty('vault-update');
        }
        return;
      }
      const handledVault = await handleVaultApiRequest({
        req,
        res,
        pathname,
        method,
        searchParams,
        vaultManager,
        resolveRemoteAddress: options.resolveRemoteAddress,
        isVaultPluginEnabled,
        isLedgerPluginEnabled,
        onVaultChanged: (action) => {
          // Strictly metadata-only signal: zero secrets, zero titles, zero filenames
          broadcastEvent('vault-updated', {
            action,
            timestamp: new Date().toISOString()
          });
        }
      });
      if (handledVault) {
        if (
          res.statusCode >= 200 &&
          res.statusCode < 300 &&
          (isLedgerMutationPath(method, pathname) ||
            (method === 'POST' &&
              (pathname === '/api/vault/init' ||
                pathname === '/api/vault/entries' ||
                pathname === '/api/vault/change-password' ||
                pathname === '/api/vault/restore')) ||
            (method === 'PATCH' &&
              (pathname === '/api/vault/settings' ||
                /^\/api\/vault\/entries\/[^/]+$/.test(pathname))) ||
            (method === 'DELETE' &&
              /^\/api\/vault\/entries\/[^/]+$/.test(pathname)))
        ) {
          feishuSyncManager.markDirty('vault-update');
        }
        return;
      }
      const handledSync = await handleSyncApiRequest({
        req,
        res,
        pathname,
        method,
        searchParams,
        syncManager: feishuSyncManager,
        resolveRemoteAddress: options.resolveRemoteAddress
      });
      if (handledSync) {
        return;
      }
      const handledNotifications = await handleNotificationApiRequest({
        req,
        res,
        method,
        pathname,
        notificationHub,
        onConfigMutated: () => {
          feishuSyncManager.markDirty('notifications-config');
        },
        resolveRemoteAddress: options.resolveRemoteAddress
      });
      if (handledNotifications) {
        return;
      }
      const handledMember = await handleMemberApiRequest({
        req,
        res,
        method,
        pathname,
        searchParams,
        memberAccountManager,
        updaterManager,
        ensureInitializedSpace: async () => {
          if (!hasInitializedSpace(spaceDir)) {
            await seedSpaceFromExampleIfNeeded(repoRoot, spaceDir);
          }
        },
        resolveRemoteAddress: options.resolveRemoteAddress
      });
      if (handledMember) {
        return;
      }
      const handledUpdater = await handleUpdaterApiRequest({
        req,
        res,
        method,
        pathname,
        updaterManager,
        ensureInitializedSpace: async () => {
          if (!hasInitializedSpace(spaceDir)) {
            await seedSpaceFromExampleIfNeeded(repoRoot, spaceDir);
          }
        },
        resolveRemoteAddress: options.resolveRemoteAddress,
        recordClientActivity,
        evaluateIdleCheck
      });
      if (handledUpdater) {
        return;
      }
      const handledPackIcon = await handlePackIconRequest({
        req,
        res,
        pathname,
        spaceDir,
        exampleSpaceDir: path.join(repoRoot, 'my-space.example'),
        hasInitializedSpace: hasInitializedSpace(spaceDir),
        resolveRemoteAddress: options.resolveRemoteAddress,
        onPackIconUpdated: (_packId, relPath) => {
          watcher?.scheduleBroadcast('pack-icon-updated', relPath);
        }
      });
      if (handledPackIcon) {
        return;
      }
      const handledCardAsset = await handleCardAssetRequest({
        req,
        res,
        pathname,
        spaceDir,
        ensureInitializedSpace: async () => {
          if (!hasInitializedSpace(spaceDir)) {
            await seedSpaceFromExampleIfNeeded(repoRoot, spaceDir);
            await syncServerRuntimeInfo();
          }
        },
        resolveRemoteAddress: options.resolveRemoteAddress,
        bookmarkPreviewFetch: options.bookmarkPreviewFetch,
        bookmarkPreviewDnsLookup: options.bookmarkPreviewDnsLookup
      });
      if (handledCardAsset) {
        return;
      }
      const handledObsidian = await handleObsidianApiRequest({
        req,
        res,
        method,
        pathname,
        searchParams,
        obsidianService,
        broadcastEvent,
        broadcastWorkbenchUpdate: (reason, relPath = null) => {
          watcher?.scheduleBroadcast(reason, relPath);
        },
        resolveRemoteAddress: options.resolveRemoteAddress
      });
      if (handledObsidian) {
        return;
      }
      const handledEnergy = await handleEnergyApiRequest({
        req,
        res,
        method,
        pathname,
        spaceDir,
        ensureInitializedSpace: async () => {
          if (!hasInitializedSpace(spaceDir)) {
            await seedSpaceFromExampleIfNeeded(repoRoot, spaceDir);
          }
        },
        broadcastEvent,
        broadcastWorkbenchUpdate: (reason, relPath = null) => {
          watcher?.scheduleBroadcast(reason, relPath);
        },
        onDataMutated: (reason) => {
          feishuSyncManager.markDirty(reason);
        },
        resolveRemoteAddress: options.resolveRemoteAddress
      });
      if (handledEnergy) {
        return;
      }
      const handledPlugin = await handlePluginApiRequest({
        req,
        res,
        method,
        pathname,
        searchParams,
        pluginManager,
        memberAccountManager,
        updaterManager,
        ensureInitializedSpace: async () => {
          if (!hasInitializedSpace(spaceDir)) {
            await seedSpaceFromExampleIfNeeded(repoRoot, spaceDir);
            await syncServerRuntimeInfo();
          }
        },
        broadcastWorkbenchUpdate: (reason, relPath) => {
          watcher?.scheduleBroadcast(reason, relPath ?? null);
        },
        broadcastEvent,
        onPluginUpdated: async (updatedPluginId) => {
          if (
            updatedPluginId === CORE_VAULT_PLUGIN_ID ||
            updatedPluginId === CORE_LEDGER_PLUGIN_ID
          ) {
            await reconcileEncryptedPluginsSession(updatedPluginId);
          }
        },
        resolveRemoteAddress: options.resolveRemoteAddress,
        proxyFetch: options.pluginFetch
      });
      if (handledPlugin) {
        if (
          res.statusCode >= 200 &&
          res.statusCode < 300 &&
          (method === 'POST' || method === 'PATCH' || method === 'DELETE')
        ) {
          feishuSyncManager.markDirty('plugin-mutation');
        }
        return;
      }
      const handledV2 = await handleV2ApiRequest(
        v2RouteContext,
        req,
        res,
        method,
        pathname,
        searchParams
      );
      if (handledV2) {
        return;
      }
      sendError(res, 404, 'NOT_FOUND', `API endpoint ${method} ${pathname} not found.`);
      return;
    }

    // Production static serving from <repoRoot>/dist/web/
    if (method === 'GET' || method === 'HEAD') {
      const distWebDir = path.join(repoRoot, 'dist', 'web');
      if (fsSync.existsSync(distWebDir)) {
        const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        let targetFile: string | null = null;

        try {
          const candidate = resolveSafeChild(distWebDir, relPath);
          if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) {
            targetFile = candidate;
          }
        } catch {
          sendError(res, 400, 'BAD_PATH', 'Invalid static asset path.');
          return;
        }

        if (!targetFile) {
          const indexFallback = path.join(distWebDir, 'index.html');
          if (fsSync.existsSync(indexFallback) && fsSync.statSync(indexFallback).isFile()) {
            targetFile = indexFallback;
          }
        }

        if (targetFile) {
          const ext = path.extname(targetFile).toLowerCase();
          const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
          const content = await fs.readFile(targetFile);
          res.writeHead(200, {
            'Content-Type': contentType,
            'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600'
          });
          if (method === 'HEAD') {
            res.end();
          } else {
            res.end(content);
          }
          return;
        }
      }
    }

    sendError(res, 404, 'NOT_FOUND', `Resource ${pathname} not found.`);
  };

  const httpServer = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof NotificationError) {
        sendError(res, err.statusCode, err.code, err.message);
        return;
      }
      if (err instanceof SpaceOperationError) {
        sendError(res, err.statusCode, err.code, err.message, {
          ...(err.issues !== undefined ? { issues: err.issues } : {}),
          ...(err.correctionHint ? { correctionHint: err.correctionHint } : {})
        });
        return;
      }
      if (err instanceof SecurityError) {
        sendError(res, 403, 'SECURITY_ERROR', err.message);
        return;
      }
      if (err instanceof ConnectorNotFoundError) {
        sendError(res, 404, 'UNKNOWN_CONNECTOR', err.message);
        return;
      }
      if (err instanceof ConnectorValidationError) {
        sendError(res, 400, 'VALIDATION_ERROR', err.message);
        return;
      }
      if (err instanceof KbValidationError) {
        sendError(res, 400, 'VALIDATION_ERROR', err.message, {
          ...(err.issues !== undefined ? { issues: err.issues } : {})
        });
        return;
      }
      if (err instanceof ZodError) {
        sendError(res, 400, 'VALIDATION_ERROR', err.message, {
          issues: err.issues
        });
        return;
      }
      sendError(
        res,
        500,
        'INTERNAL_ERROR',
        err instanceof Error ? err.message : String(err)
      );
    });
  });

  const start = async (): Promise<number> => {
    await fs.mkdir(spaceDir, { recursive: true });

    watcher = createSpaceWatcher({
      spaceDir,
      debounceMs: options.debounceMs ?? 120,
      onBroadcast: (evt) => {
        broadcast(evt);
        if (evt.reason !== 'feishu-sync-pull') {
          feishuSyncManager.markDirty(evt.reason);
        }
        const normalizedRel = evt.relPath?.replace(/\\/g, '/') ?? '';
        if (normalizedRel.startsWith('connectors/')) {
          broadcastEvent('connector-updated', {
            reason: evt.reason,
            relPath: normalizedRel,
            timestamp: evt.timestamp
          });
        } else if (normalizedRel.startsWith('kb/sources/')) {
          broadcastEvent('kb-updated', {
            reason: evt.reason,
            relPath: normalizedRel,
            timestamp: evt.timestamp
          });
        } else if (normalizedRel.startsWith('plugins/')) {
          broadcastEvent('plugin-updated', {
            reason: evt.reason,
            relPath: normalizedRel,
            timestamp: evt.timestamp
          });
        } else if (normalizedRel.startsWith('notifications/')) {
          broadcastEvent('notifications-updated', {
            reason: evt.reason,
            relPath: normalizedRel,
            timestamp: evt.timestamp
          });
        }
        if (
          normalizedRel === 'data/core-memo/memo-list.json' ||
          normalizedRel === 'layout.json' ||
          normalizedRel === 'plugins/state.json'
        ) {
          void notificationHub.syncMemoReminders().catch(() => {});
        }
      }
    });

    await Promise.all([
      watcher.ready,
      new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          httpServer.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          httpServer.off('error', onError);
          resolve();
        };
        httpServer.once('error', onError);
        httpServer.once('listening', onListening);
        httpServer.listen(boundPort, host);
      })
    ]);

    const addr = httpServer.address();
    if (addr && typeof addr === 'object') {
      boundPort = (addr as AddressInfo).port;
    }

    await syncServerRuntimeInfo();
    notificationHub.restoreScheduledNotifications();
    await notificationHub.syncMemoReminders().catch(() => {});

    keepaliveTimer = setInterval(() => {
      const frame = `event: heartbeat\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`;
      for (const client of sseClients) {
        if (!client.writableEnded) {
          client.write(frame);
        }
      }
    }, 25_000);
    keepaliveTimer.unref?.();

    if (!options.disableScheduler) {
      await scheduler.start({ runCatchUp: false });
      void connectorManager
        .listConnectors()
        .then((list) => {
          if (list.some((c) => c.enabled && c.intervalMinutes > 0)) {
            return scheduler.runStartupCatchUp();
          }
          return [];
        })
        .catch(() => undefined);
    }

    if (!options.disableScheduler && !options.disableFeishuSyncBackground) {
      feishuSyncManager.startBackgroundTasks();
    }

    if (!options.disableScheduler && !process.env.VITEST) {
      notificationCountdownTimer = setInterval(() => {
        void notificationHub.checkCountdownAlerts().catch(() => undefined);
      }, 15 * 60 * 1000);
      notificationCountdownTimer.unref?.();
      notificationCountdownBootTimer = setTimeout(() => {
        void notificationHub.checkCountdownAlerts().catch(() => undefined);
      }, 15_000);
      notificationCountdownBootTimer.unref?.();

      mediaPruneTimer = setInterval(() => {
        void pluginManager.mediaStore.runMaintenance().catch(() => undefined);
      }, 60 * 60 * 1000);
      mediaPruneTimer.unref?.();
      mediaPruneBootTimer = setTimeout(() => {
        void pluginManager.mediaStore.runMaintenance().catch(() => undefined);
      }, 30_000);
      mediaPruneBootTimer.unref?.();
    }

    if (
      options.disableWeatherBackground === false ||
      (!options.disableScheduler &&
        !options.disableWeatherBackground &&
        !process.env.VITEST)
    ) {
      weatherRoutes.startBackgroundRefresh();
    }

    if (
      options.disableUpdaterBackground === false ||
      (!options.disableScheduler &&
        !options.disableUpdaterBackground &&
        !process.env.VITEST)
    ) {
      updaterManager.startBackgroundTasks();
    }

    return boundPort;
  };

  const close = async (): Promise<void> => {
    weatherRoutes.stopBackgroundRefresh();
    updaterManager.stopBackgroundTasks();
    feishuSyncManager.stopBackgroundTasks();
    await notificationHub.dispose();
    vaultManager.lockAndZero('shutdown');
    scheduler.stop();
    pluginManager.dispose();
    await pluginManager.flushBusDispatches().catch(() => undefined);
    await removeServerRuntimeInfoIfOwned(spaceDir, process.pid, boundPort).catch(() => undefined);

    for (const controller of activeChatAborts) {
      try {
        controller.abort();
      } catch {
        // ignore abort errors
      }
    }
    activeChatAborts.clear();

    if (keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
    if (notificationCountdownTimer) {
      clearInterval(notificationCountdownTimer);
      notificationCountdownTimer = null;
    }
    if (notificationCountdownBootTimer) {
      clearTimeout(notificationCountdownBootTimer);
      notificationCountdownBootTimer = null;
    }
    if (mediaPruneTimer) {
      clearInterval(mediaPruneTimer);
      mediaPruneTimer = null;
    }
    if (mediaPruneBootTimer) {
      clearTimeout(mediaPruneBootTimer);
      mediaPruneBootTimer = null;
    }

    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore client socket close errors
      }
    }
    sseClients.clear();

    if (watcher) {
      await watcher.close();
      watcher = null;
    }

    if (httpServer.listening) {
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      });
    }

    kb.close();
  };

  return {
    start,
    close,
    getPort: () => boundPort,
    spaceDir,
    repoRoot,
    broadcast,
    broadcastEvent,
    kb,
    connectorManager,
    obsidianService,
    pluginManager,
    scheduler,
    vaultManager,
    feishuSyncManager,
    updaterManager,
    memberAccountManager,
    notificationHub
  };
}
