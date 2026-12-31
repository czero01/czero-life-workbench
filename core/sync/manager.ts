import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  maskSecretValue,
  readConnectorSecrets,
  writeConnectorSecrets
} from '../connectors/secrets.js';
import type { KnowledgeBase } from '../kb/types.js';
import { resolveSafeChild } from '../schema/paths.js';
import { zeroBuffer } from '../vault/crypto.js';
import type { VaultSessionManager } from '../vault/store.js';
import {
  FeishuDriveClient,
  isFeishuNotFoundError,
  isFeishuRefreshInvalidError,
  isFeishuTokenExpiredError,
  type FeishuDriveFileEntry
} from './feishu-client.js';
import {
  CLOUD_FILE_NAMES,
  applyCoreSnapshotBundle,
  applyKbMonthlyBundle,
  buildCoreSnapshotBundle,
  buildKbMonthlyBundles,
  estimateLocalSpaceUsage,
  mergeVaultEnvelopesInMemory,
  readRawVaultSnapshots,
  sha256Buffer,
  writeRawVaultEnvelopeAtomic,
  writeSyncBackupFile
} from './packager.js';
import {
  applyDecryptedConnectorSecrets,
  computeSyncableSecretsFingerprint,
  decryptConnectorSecretsBundle,
  encryptConnectorSecretsBundle
} from './secrets-crypto.js';
import {
  FEISHU_REAUTH_CEILING_DAYS,
  FEISHU_SYNC_CONFIG_FILE,
  FEISHU_SYNC_DEFAULT_SCOPES,
  FEISHU_SYNC_DIR_NAME,
  FEISHU_SYNC_SECRET_ID,
  FEISHU_SYNC_STATE_FILE,
  FEISHU_UNVERIFIED_SINGLE_FILE_LIMIT_BYTES,
  FEISHU_VERIFIED_SINGLE_FILE_LIMIT_BYTES,
  FeishuCloudManifestSchema,
  FeishuSyncConfigPatchSchema,
  FeishuSyncConfigSchema,
  FeishuSyncError,
  FeishuSyncStateSchema,
  type FeishuCloudManifest,
  type FeishuStorageBreakdown,
  type FeishuStorageFileItem,
  type FeishuStorageSummary,
  type FeishuSyncActionResult,
  type FeishuSyncConfig,
  type FeishuSyncConfigPatch,
  type FeishuSyncState,
  type FeishuSyncStatusSnapshot,
  type FeishuTokenHealthState,
  type FeishuTokenStatusView
} from './types.js';

const TOKEN_PROACTIVE_REFRESH_MARGIN_MS = 10 * 60 * 1000; // 10 min before expiry
const TOKEN_EXPIRING_SOON_MARGIN_MS = 20 * 60 * 1000; // 20 min UI warning threshold
const KEEPALIVE_INTERVAL_MS = 11 * 60 * 60 * 1000; // 11 hours sliding keepalive
const DEFAULT_KEEPALIVE_TICK_MS = 5 * 60 * 1000; // check every 5 min
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_REFRESH_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

interface PendingOAuthState {
  state: string;
  redirectUri: string;
  expiresAtMs: number;
}

export interface FeishuSyncManagerOptions {
  spaceDir: string;
  getPort: () => number;
  kb?: KnowledgeBase;
  vaultManager?: VaultSessionManager;
  fetchFn?: typeof fetch;
  now?: () => number;
  keepaliveTickMs?: number;
  onStatusChanged?: (snapshot: FeishuSyncStatusSnapshot) => void;
  onSpaceMutated?: (reason: string) => void;
}

function maskTokenPreview(token: string | undefined, prefixLen = 3): string | null {
  if (!token || token.length === 0) return null;
  if (token.length <= 8) return maskSecretValue(token);
  const head = token.slice(0, prefixLen);
  const tail = token.slice(-4);
  return `${head}••••${tail}`;
}

function classifyCloudFileName(
  fileName: string
): FeishuStorageFileItem['category'] {
  if (fileName === CLOUD_FILE_NAMES.manifest) return 'manifest';
  if (fileName === CLOUD_FILE_NAMES.core) return 'core';
  if (fileName === CLOUD_FILE_NAMES.vault) return 'vault';
  if (fileName === CLOUD_FILE_NAMES.bills) return 'bills';
  if (fileName === CLOUD_FILE_NAMES.secrets) return 'secrets';
  if (fileName.startsWith(CLOUD_FILE_NAMES.kbPrefix)) return 'kb';
  return 'other';
}

export class FeishuSyncManager {
  readonly spaceDir: string;
  private readonly getPort: () => number;
  private readonly kb?: KnowledgeBase;
  private readonly vaultManager?: VaultSessionManager;
  private readonly fetchFn?: typeof fetch;
  private readonly nowFn: () => number;
  private readonly keepaliveTickMs: number;
  private readonly onStatusChanged?: (snapshot: FeishuSyncStatusSnapshot) => void;
  private readonly onSpaceMutated?: (reason: string) => void;

  private opTail: Promise<void> = Promise.resolve();
  private inFlight = false;
  private pendingOAuthStates = new Map<string, PendingOAuthState>();
  private debounceTimer: NodeJS.Timeout | null = null;
  private keepaliveTimer: NodeJS.Timeout | null = null;
  private pendingRemoteSecretsRaw: unknown | null = null;
  private suppressDirtyUntilMs = 0;

  constructor(options: FeishuSyncManagerOptions) {
    this.spaceDir = path.resolve(options.spaceDir);
    this.getPort = options.getPort;
    this.kb = options.kb;
    this.vaultManager = options.vaultManager;
    this.fetchFn = options.fetchFn;
    this.nowFn = options.now ?? (() => Date.now());
    this.keepaliveTickMs = options.keepaliveTickMs ?? DEFAULT_KEEPALIVE_TICK_MS;
    this.onStatusChanged = options.onStatusChanged;
    this.onSpaceMutated = options.onSpaceMutated;
  }

  private nowMs(): number {
    return this.nowFn();
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  private runSerialized<T>(fn: () => Promise<T>, markInFlight = false): Promise<T> {
    const prev = this.opTail;
    let release!: () => void;
    this.opTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(async () => {
      if (markInFlight) this.inFlight = true;
      try {
        return await fn();
      } finally {
        if (markInFlight) this.inFlight = false;
        release();
      }
    });
  }

  private resolveSyncDir(): string {
    return resolveSafeChild(this.spaceDir, FEISHU_SYNC_DIR_NAME);
  }

  private resolveConfigPath(): string {
    return resolveSafeChild(this.spaceDir, FEISHU_SYNC_DIR_NAME, FEISHU_SYNC_CONFIG_FILE);
  }

  private resolveStatePath(): string {
    return resolveSafeChild(this.spaceDir, FEISHU_SYNC_DIR_NAME, FEISHU_SYNC_STATE_FILE);
  }

  private buildRedirectUri(hostOverride?: string): string {
    const host = hostOverride?.trim() || '127.0.0.1';
    return `http://${host}:${this.getPort()}/api/sync/feishu/oauth/callback`;
  }

  private createClient(config: FeishuSyncConfig): FeishuDriveClient {
    return new FeishuDriveClient({
      apiBaseUrl: config.apiBaseUrl,
      authBaseUrl: config.authBaseUrl,
      fetchFn: this.fetchFn
    });
  }

  private async readConfig(): Promise<FeishuSyncConfig> {
    try {
      const raw = await fs.readFile(this.resolveConfigPath(), 'utf-8');
      const parsed = FeishuSyncConfigSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        return parsed.data;
      }
    } catch {
      // default config
    }
    return FeishuSyncConfigSchema.parse({});
  }

  private async writeConfig(config: FeishuSyncConfig): Promise<void> {
    const validated = FeishuSyncConfigSchema.parse(config);
    const dir = this.resolveSyncDir();
    await fs.mkdir(dir, { recursive: true });
    const target = this.resolveConfigPath();
    const tmp = path.join(dir, `.tmp-cfg-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
    await fs.writeFile(tmp, `${JSON.stringify(validated, null, 2)}\n`, 'utf-8');
    await fs.rename(tmp, target);
  }

  private async readState(): Promise<FeishuSyncState> {
    try {
      const raw = await fs.readFile(this.resolveStatePath(), 'utf-8');
      const parsed = FeishuSyncStateSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        return parsed.data;
      }
    } catch {
      // initialize fresh state
    }
    const fresh = FeishuSyncStateSchema.parse({
      deviceId: `czero-${crypto.randomUUID().slice(0, 12)}`
    });
    await this.writeState(fresh).catch(() => undefined);
    return fresh;
  }

  private async writeState(state: FeishuSyncState): Promise<void> {
    const validated = FeishuSyncStateSchema.parse(state);
    const dir = this.resolveSyncDir();
    await fs.mkdir(dir, { recursive: true });
    const target = this.resolveStatePath();
    const tmp = path.join(dir, `.tmp-st-${process.pid}-${crypto.randomBytes(6).toString('hex')}`);
    await fs.writeFile(tmp, `${JSON.stringify(validated, null, 2)}\n`, 'utf-8');
    await fs.rename(tmp, target);
  }

  private async readFeishuSecrets(): Promise<{
    appSecret?: string;
    accessToken?: string;
    refreshToken?: string;
  }> {
    const map = await readConnectorSecrets(this.spaceDir, FEISHU_SYNC_SECRET_ID);
    return {
      appSecret: map.appSecret || undefined,
      accessToken: map.accessToken || undefined,
      refreshToken: map.refreshToken || undefined
    };
  }

  private async writeFeishuSecrets(patch: {
    appSecret?: string | null;
    accessToken?: string | null;
    refreshToken?: string | null;
  }): Promise<void> {
    const cur = await readConnectorSecrets(this.spaceDir, FEISHU_SYNC_SECRET_ID);
    const next: Record<string, string> = { ...cur };
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) {
        delete next[k];
      } else if (typeof v === 'string' && v.length > 0) {
        next[k] = v;
      }
    }
    await writeConnectorSecrets(this.spaceDir, FEISHU_SYNC_SECRET_ID, next);
  }

  private computeTokenStatusView(
    config: FeishuSyncConfig,
    state: FeishuSyncState,
    secrets: { appSecret?: string; accessToken?: string; refreshToken?: string }
  ): FeishuTokenStatusView {
    const now = this.nowMs();
    const hasAppId = Boolean(config.appId.trim());
    const hasAppSecret = Boolean(secrets.appSecret);
    const hasAccessToken = Boolean(secrets.accessToken);
    const hasRefreshToken = Boolean(secrets.refreshToken);

    const accessExpMs = state.tokenMeta.accessTokenExpiresAt
      ? Date.parse(state.tokenMeta.accessTokenExpiresAt)
      : null;
    const refreshExpMs = state.tokenMeta.refreshTokenExpiresAt
      ? Date.parse(state.tokenMeta.refreshTokenExpiresAt)
      : null;
    const authAtMs = state.tokenMeta.authorizedAt
      ? Date.parse(state.tokenMeta.authorizedAt)
      : null;

    const accessRemainingSec =
      accessExpMs !== null && Number.isFinite(accessExpMs)
        ? Math.floor((accessExpMs - now) / 1000)
        : null;
    const refreshRemainingSec =
      refreshExpMs !== null && Number.isFinite(refreshExpMs)
        ? Math.floor((refreshExpMs - now) / 1000)
        : null;

    const reauthCeilingMs =
      authAtMs !== null && Number.isFinite(authAtMs)
        ? authAtMs + FEISHU_REAUTH_CEILING_DAYS * 86_400_000
        : null;
    const reauthRemainingDays =
      reauthCeilingMs !== null
        ? Math.max(0, Math.ceil((reauthCeilingMs - now) / 86_400_000))
        : null;

    let tokenState: FeishuTokenHealthState;
    if (!hasAppId || !hasAppSecret) {
      tokenState = 'unconfigured';
    } else if (!hasAccessToken && !hasRefreshToken) {
      tokenState = 'unauthorized';
    } else if (
      state.syncStatus.state === 'token_expired' ||
      (refreshRemainingSec !== null && refreshRemainingSec <= 0) ||
      (reauthRemainingDays !== null && reauthRemainingDays <= 0)
    ) {
      tokenState = 'refresh_expired';
    } else if (!hasAccessToken || (accessRemainingSec !== null && accessRemainingSec <= 0)) {
      tokenState = hasRefreshToken ? 'access_expired_refreshable' : 'refresh_expired';
    } else if (
      accessRemainingSec !== null &&
      accessRemainingSec * 1000 <= TOKEN_EXPIRING_SOON_MARGIN_MS
    ) {
      tokenState = 'expiring_soon';
    } else {
      tokenState = 'valid';
    }

    let nextAutoRefreshAt: string | null = null;
    if (config.autoRefreshToken && hasRefreshToken && tokenState !== 'refresh_expired') {
      if (accessExpMs !== null && Number.isFinite(accessExpMs)) {
        const targetMs = Math.max(now, accessExpMs - TOKEN_PROACTIVE_REFRESH_MARGIN_MS);
        nextAutoRefreshAt = new Date(targetMs).toISOString();
      }
    }

    return {
      state: tokenState,
      hasAppSecret,
      appSecretPreview: secrets.appSecret ? maskSecretValue(secrets.appSecret) : '',
      hasAccessToken,
      accessTokenPreview: maskTokenPreview(secrets.accessToken),
      hasRefreshToken,
      refreshTokenPreview: maskTokenPreview(secrets.refreshToken),
      authorizedAt: state.tokenMeta.authorizedAt,
      accessTokenExpiresAt: state.tokenMeta.accessTokenExpiresAt,
      accessTokenRemainingSeconds: accessRemainingSec,
      refreshTokenExpiresAt: state.tokenMeta.refreshTokenExpiresAt,
      refreshTokenRemainingSeconds: refreshRemainingSec,
      reauthCeilingAt: reauthCeilingMs !== null ? new Date(reauthCeilingMs).toISOString() : null,
      reauthRemainingDays,
      lastRefreshedAt: state.tokenMeta.lastRefreshedAt,
      lastRefreshSource: state.tokenMeta.lastRefreshSource,
      lastRefreshError: state.tokenMeta.lastRefreshError,
      refreshCount: state.tokenMeta.refreshCount,
      autoRefreshEnabled: config.autoRefreshToken,
      nextAutoRefreshAt,
      scopes: state.tokenMeta.scopes
    };
  }

  private buildSnapshot(
    config: FeishuSyncConfig,
    state: FeishuSyncState,
    secrets: { appSecret?: string; accessToken?: string; refreshToken?: string },
    localEstimateOverride?: FeishuStorageSummary['localEstimate']
  ): FeishuSyncStatusSnapshot {
    const token = this.computeTokenStatusView(config, state, secrets);
    const configured = Boolean(config.appId.trim() && secrets.appSecret);
    const authorized =
      configured &&
      token.state !== 'unauthorized' &&
      token.state !== 'unconfigured' &&
      (token.hasAccessToken || token.hasRefreshToken);

    const planQuotaBytes = Math.round(config.planQuotaGb * 1024 * 1024 * 1024);
    const singleFileLimitBytes =
      config.planQuotaGb <= 15
        ? FEISHU_UNVERIFIED_SINGLE_FILE_LIMIT_BYTES
        : FEISHU_VERIFIED_SINGLE_FILE_LIMIT_BYTES;

    const storage: FeishuStorageSummary = {
      ...state.storageSummary,
      folderToken: config.folderToken ?? state.storageSummary.folderToken ?? null,
      folderName: config.folderName,
      planQuotaGb: config.planQuotaGb,
      planQuotaBytes,
      singleFileLimitBytes,
      localEstimate: localEstimateOverride ?? state.storageSummary.localEstimate
    };

    const isDirty = Boolean(
      state.syncStatus.dirtyAt &&
        (!state.syncStatus.lastPushAt || state.syncStatus.dirtyAt > state.syncStatus.lastPushAt)
    );

    return {
      configured,
      authorized,
      inFlight: this.inFlight,
      redirectUri: this.buildRedirectUri(),
      requiredScopes: [...FEISHU_SYNC_DEFAULT_SCOPES],
      config,
      oauthUser: state.oauthUser ?? null,
      deviceId: state.deviceId,
      token,
      sync: {
        ...state.syncStatus,
        isDirty
      },
      storage
    };
  }

  private emitSnapshot(snapshot: FeishuSyncStatusSnapshot): void {
    this.onStatusChanged?.(snapshot);
  }

  async getStatus(options?: { includeLocalEstimate?: boolean }): Promise<FeishuSyncStatusSnapshot> {
    const [config, state, secrets] = await Promise.all([
      this.readConfig(),
      this.readState(),
      this.readFeishuSecrets()
    ]);
    const localEstimate =
      options?.includeLocalEstimate !== false
        ? await estimateLocalSpaceUsage(this.spaceDir)
        : undefined;
    return this.buildSnapshot(config, state, secrets, localEstimate);
  }

  async updateConfig(rawPatch: unknown): Promise<FeishuSyncStatusSnapshot> {
    const patch = FeishuSyncConfigPatchSchema.parse(rawPatch) as FeishuSyncConfigPatch;
    return this.runSerialized(async () => {
      const current = await this.readConfig();
      const next: FeishuSyncConfig = FeishuSyncConfigSchema.parse({
        ...current,
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.appId !== undefined ? { appId: patch.appId } : {}),
        ...(patch.apiBaseUrl !== undefined ? { apiBaseUrl: patch.apiBaseUrl } : {}),
        ...(patch.authBaseUrl !== undefined ? { authBaseUrl: patch.authBaseUrl } : {}),
        ...(patch.folderName !== undefined ? { folderName: patch.folderName } : {}),
        ...(patch.folderToken !== undefined
          ? { folderToken: patch.folderToken || undefined }
          : {}),
        ...(patch.planQuotaGb !== undefined ? { planQuotaGb: patch.planQuotaGb } : {}),
        ...(patch.autoSync !== undefined ? { autoSync: patch.autoSync } : {}),
        ...(patch.autoSyncDebounceMs !== undefined
          ? { autoSyncDebounceMs: patch.autoSyncDebounceMs }
          : {}),
        ...(patch.autoRefreshToken !== undefined
          ? { autoRefreshToken: patch.autoRefreshToken }
          : {}),
        ...(patch.excludedExtensions !== undefined
          ? { excludedExtensions: patch.excludedExtensions }
          : {}),
        syncScopes: {
          ...current.syncScopes,
          ...(patch.syncScopes ?? {})
        }
      });

      if (patch.appSecret !== undefined) {
        if (patch.appSecret === null) {
          await this.writeFeishuSecrets({ appSecret: null });
        } else {
          const trimmed = patch.appSecret.trim();
          if (trimmed.length > 0 && !trimmed.startsWith('••••')) {
            await this.writeFeishuSecrets({ appSecret: trimmed });
          }
        }
      }

      // If folderName changed, clear cached folderToken so next sync resolves/creates cleanly
      if (patch.folderName && patch.folderName !== current.folderName && patch.folderToken === undefined) {
        next.folderToken = undefined;
      }

      await this.writeConfig(next);
      const snapshot = await this.getStatus({ includeLocalEstimate: true });
      this.emitSnapshot(snapshot);
      return snapshot;
    });
  }

  async startOAuthFlow(options?: { host?: string }): Promise<{
    authorizeUrl: string;
    redirectUri: string;
    state: string;
    expiresAt: string;
  }> {
    const [config, secrets] = await Promise.all([this.readConfig(), this.readFeishuSecrets()]);
    if (!config.appId.trim() || !secrets.appSecret) {
      throw new FeishuSyncError(
        'NOT_CONFIGURED',
        '请先填写并保存飞书自建应用的 App ID 和 App Secret，再发起一键授权。',
        400
      );
    }

    const now = this.nowMs();
    for (const [k, item] of this.pendingOAuthStates) {
      if (item.expiresAtMs <= now) {
        this.pendingOAuthStates.delete(k);
      }
    }

    const stateToken = crypto.randomBytes(24).toString('base64url');
    const redirectUri = this.buildRedirectUri(options?.host);
    const expiresAtMs = now + OAUTH_STATE_TTL_MS;
    this.pendingOAuthStates.set(stateToken, {
      state: stateToken,
      redirectUri,
      expiresAtMs
    });

    const client = this.createClient(config);
    const authorizeUrl = client.buildAuthorizeUrl({
      appId: config.appId.trim(),
      redirectUri,
      state: stateToken,
      scopes: FEISHU_SYNC_DEFAULT_SCOPES
    });

    return {
      authorizeUrl,
      redirectUri,
      state: stateToken,
      expiresAt: new Date(expiresAtMs).toISOString()
    };
  }

  async completeOAuthCallback(params: {
    code: string;
    state: string;
  }): Promise<FeishuSyncStatusSnapshot> {
    const pending = this.pendingOAuthStates.get(params.state);
    if (!pending || pending.expiresAtMs <= this.nowMs()) {
      this.pendingOAuthStates.delete(params.state);
      throw new FeishuSyncError(
        'OAUTH_STATE_INVALID',
        '授权回调校验失败（state 无效或已超时），请回到工作台重新点击「一键授权飞书」。',
        400
      );
    }
    this.pendingOAuthStates.delete(params.state);

    return this.runSerialized(async () => {
      const [config, state, secrets] = await Promise.all([
        this.readConfig(),
        this.readState(),
        this.readFeishuSecrets()
      ]);
      if (!config.appId.trim() || !secrets.appSecret) {
        throw new FeishuSyncError('NOT_CONFIGURED', '缺少飞书 App ID 或 App Secret。', 400);
      }

      const client = this.createClient(config);
      const tokenRes = await client.exchangeCodeForTokens({
        appId: config.appId.trim(),
        appSecret: secrets.appSecret,
        code: params.code,
        redirectUri: pending.redirectUri
      });

      const now = this.nowMs();
      const nowIso = new Date(now).toISOString();

      await this.writeFeishuSecrets({
        accessToken: tokenRes.accessToken,
        ...(tokenRes.refreshToken ? { refreshToken: tokenRes.refreshToken } : {})
      });

      const userInfo = await client.getUserInfo(tokenRes.accessToken);
      const nextConfig: FeishuSyncConfig = {
        ...config,
        enabled: true
      };

      const nextState: FeishuSyncState = {
        ...state,
        oauthUser: userInfo ?? state.oauthUser,
        tokenMeta: {
          authorizedAt: nowIso,
          accessTokenExpiresAt: new Date(now + tokenRes.expiresIn * 1000).toISOString(),
          refreshTokenExpiresAt: tokenRes.refreshToken
            ? new Date(
                now +
                  (tokenRes.refreshTokenExpiresIn ?? DEFAULT_REFRESH_TOKEN_TTL_SECONDS) * 1000
              ).toISOString()
            : state.tokenMeta.refreshTokenExpiresAt,
          lastRefreshedAt: nowIso,
          lastRefreshSource: 'oauth',
          lastRefreshError: null,
          refreshCount: state.tokenMeta.refreshCount + 1,
          scopes: tokenRes.scope
            ? tokenRes.scope.split(/\s+/).filter(Boolean)
            : [...FEISHU_SYNC_DEFAULT_SCOPES]
        },
        syncStatus: {
          ...state.syncStatus,
          state: state.syncStatus.state === 'token_expired' ? 'idle' : state.syncStatus.state,
          lastError: null,
          lastSummary: `飞书账号${userInfo?.name ? `（${userInfo.name}）` : ''}授权成功。`
        }
      };

      // Best-effort resolve sync folder & measure storage immediately
      try {
        const folder = await this.ensureSyncFolderUnlocked(
          client,
          tokenRes.accessToken,
          nextConfig,
          nextState
        );
        nextConfig.folderToken = folder.token;
        nextState.storageSummary = await this.measureCloudStorageUnlocked(
          client,
          tokenRes.accessToken,
          nextConfig,
          nextState,
          folder.token,
          folder.url
        );
      } catch {
        // Folder resolution can retry on first sync
      }

      await this.writeConfig(nextConfig);
      await this.writeState(nextState);

      const snapshot = await this.getStatus({ includeLocalEstimate: true });
      this.emitSnapshot(snapshot);
      return snapshot;
    }, true);
  }

  async disconnectOAuth(): Promise<FeishuSyncStatusSnapshot> {
    return this.runSerialized(async () => {
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      await this.writeFeishuSecrets({
        accessToken: null,
        refreshToken: null
      });
      const [config, state] = await Promise.all([this.readConfig(), this.readState()]);
      const nextConfig: FeishuSyncConfig = { ...config, enabled: false };
      const nextState: FeishuSyncState = {
        ...state,
        oauthUser: undefined,
        tokenMeta: {
          ...state.tokenMeta,
          accessTokenExpiresAt: null,
          refreshTokenExpiresAt: null,
          lastRefreshError: null
        },
        syncStatus: {
          ...state.syncStatus,
          state: 'idle',
          conflict: null,
          lastError: null,
          lastSummary: '已断开飞书云同步授权（本机数据与云端历史文件未受影响）。'
        }
      };
      await this.writeConfig(nextConfig);
      await this.writeState(nextState);
      const snapshot = await this.getStatus({ includeLocalEstimate: true });
      this.emitSnapshot(snapshot);
      return snapshot;
    });
  }

  private async performTokenRefreshUnlocked(
    config: FeishuSyncConfig,
    state: FeishuSyncState,
    secrets: { appSecret?: string; accessToken?: string; refreshToken?: string },
    source: 'auto' | 'manual' | 'probe'
  ): Promise<{ accessToken: string; state: FeishuSyncState }> {
    if (!config.appId.trim() || !secrets.appSecret) {
      throw new FeishuSyncError('NOT_CONFIGURED', '请先配置飞书 App ID 和 App Secret。', 400);
    }
    if (!secrets.refreshToken) {
      throw new FeishuSyncError(
        'TOKEN_EXPIRED',
        '当前没有可用的 refresh_token，请点击「一键授权飞书」重新登录（请确保应用已开通 offline_access 权限）。',
        401
      );
    }

    const client = this.createClient(config);
    try {
      const refreshed = await client.refreshAccessToken({
        appId: config.appId.trim(),
        appSecret: secrets.appSecret,
        refreshToken: secrets.refreshToken
      });

      const now = this.nowMs();
      const nowIso = new Date(now).toISOString();

      await this.writeFeishuSecrets({
        accessToken: refreshed.accessToken,
        ...(refreshed.refreshToken ? { refreshToken: refreshed.refreshToken } : {})
      });

      const nextState: FeishuSyncState = {
        ...state,
        tokenMeta: {
          ...state.tokenMeta,
          accessTokenExpiresAt: new Date(now + refreshed.expiresIn * 1000).toISOString(),
          refreshTokenExpiresAt: refreshed.refreshToken
            ? new Date(
                now +
                  (refreshed.refreshTokenExpiresIn ?? DEFAULT_REFRESH_TOKEN_TTL_SECONDS) * 1000
              ).toISOString()
            : state.tokenMeta.refreshTokenExpiresAt,
          lastRefreshedAt: nowIso,
          lastRefreshSource: source,
          lastRefreshError: null,
          refreshCount: state.tokenMeta.refreshCount + 1,
          scopes: refreshed.scope
            ? refreshed.scope.split(/\s+/).filter(Boolean)
            : state.tokenMeta.scopes
        },
        syncStatus: {
          ...state.syncStatus,
          state: state.syncStatus.state === 'token_expired' ? 'ok' : state.syncStatus.state,
          lastError: state.syncStatus.state === 'token_expired' ? null : state.syncStatus.lastError
        }
      };

      await this.writeState(nextState);
      return { accessToken: refreshed.accessToken, state: nextState };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const isFatalRefresh = isFeishuRefreshInvalidError(err) || isFeishuTokenExpiredError(err);
      const nextState: FeishuSyncState = {
        ...state,
        tokenMeta: {
          ...state.tokenMeta,
          lastRefreshError: errMsg
        },
        syncStatus: {
          ...state.syncStatus,
          state: isFatalRefresh ? 'token_expired' : state.syncStatus.state,
          lastError: isFatalRefresh
            ? `刷新令牌已失效或已达 365 天授权上限，请重新授权飞书：${errMsg}`
            : errMsg
        }
      };
      await this.writeState(nextState);
      if (isFatalRefresh) {
        throw new FeishuSyncError(
          'TOKEN_EXPIRED',
          `飞书刷新令牌已过期或失效，请点击「重新授权飞书」：${errMsg}`,
          401
        );
      }
      throw err;
    }
  }

  private async runWithAutoRefreshUnlocked<T>(
    config: FeishuSyncConfig,
    stateRef: { current: FeishuSyncState },
    fn: (client: FeishuDriveClient, accessToken: string) => Promise<T>
  ): Promise<T> {
    const client = this.createClient(config);
    let secrets = await this.readFeishuSecrets();
    if (!config.appId.trim() || !secrets.appSecret) {
      throw new FeishuSyncError('NOT_CONFIGURED', '请先配置飞书 App ID 和 App Secret。', 400);
    }

    const now = this.nowMs();
    const expMs = stateRef.current.tokenMeta.accessTokenExpiresAt
      ? Date.parse(stateRef.current.tokenMeta.accessTokenExpiresAt)
      : null;
    const needsProactiveRefresh =
      !secrets.accessToken ||
      (expMs !== null &&
        Number.isFinite(expMs) &&
        expMs - now <= TOKEN_PROACTIVE_REFRESH_MARGIN_MS);

    let accessToken = secrets.accessToken;
    if (needsProactiveRefresh) {
      if (config.autoRefreshToken && secrets.refreshToken) {
        const refreshed = await this.performTokenRefreshUnlocked(
          config,
          stateRef.current,
          secrets,
          'auto'
        );
        accessToken = refreshed.accessToken;
        stateRef.current = refreshed.state;
      } else if (!accessToken) {
        throw new FeishuSyncError('NOT_AUTHORIZED', '尚未完成飞书授权，请先点击「一键授权飞书」。', 401);
      }
    }

    try {
      return await fn(client, accessToken!);
    } catch (err) {
      if (isFeishuTokenExpiredError(err) && config.autoRefreshToken) {
        secrets = await this.readFeishuSecrets();
        if (secrets.refreshToken) {
          const refreshed = await this.performTokenRefreshUnlocked(
            config,
            stateRef.current,
            secrets,
            'auto'
          );
          stateRef.current = refreshed.state;
          return await fn(client, refreshed.accessToken);
        }
      }
      throw err;
    }
  }

  async refreshTokenNow(source: 'manual' | 'auto' | 'probe' = 'manual'): Promise<FeishuSyncActionResult> {
    return this.runSerialized(async () => {
      const [config, state, secrets] = await Promise.all([
        this.readConfig(),
        this.readState(),
        this.readFeishuSecrets()
      ]);

      const refreshed = await this.performTokenRefreshUnlocked(config, state, secrets, source);
      // Lightweight root folder probe to confirm real connectivity after refresh
      const client = this.createClient(config);
      let probeNote = '';
      try {
        await client.getRootFolderMeta(refreshed.accessToken);
        probeNote = '，并已验证云空间连通正常';
      } catch {
        // Token refresh itself succeeded
      }

      const nextState: FeishuSyncState = {
        ...refreshed.state,
        syncStatus: {
          ...refreshed.state.syncStatus,
          lastSummary:
            source === 'manual'
              ? `已手动刷新飞书访问令牌${probeNote}。`
              : `已自动续期飞书访问令牌${probeNote}。`
        }
      };
      await this.writeState(nextState);
      const snapshot = await this.getStatus({ includeLocalEstimate: true });
      this.emitSnapshot(snapshot);

      return {
        ok: true,
        action: 'refresh-token',
        statusCode: 200,
        summary: nextState.syncStatus.lastSummary ?? '飞书 Token 已刷新。',
        snapshot
      };
    }, true);
  }

  private async ensureSyncFolderUnlocked(
    client: FeishuDriveClient,
    accessToken: string,
    config: FeishuSyncConfig,
    state: FeishuSyncState
  ): Promise<{ token: string; url?: string }> {
    if (config.folderToken) {
      try {
        await client.listFolderFiles(accessToken, config.folderToken);
        return {
          token: config.folderToken,
          url: state.storageSummary.folderUrl ?? undefined
        };
      } catch (err) {
        if (!isFeishuNotFoundError(err)) {
          throw err;
        }
      }
    }

    const root = await client.getRootFolderMeta(accessToken);
    const rootItems = await client.listFolderFiles(accessToken, root.token);
    const existing = rootItems.find(
      (f) => f.type === 'folder' && f.name === config.folderName
    );
    if (existing) {
      return { token: existing.token, url: existing.url };
    }

    return await client.createFolder(accessToken, root.token, config.folderName);
  }

  private async measureCloudStorageUnlocked(
    client: FeishuDriveClient,
    accessToken: string,
    config: FeishuSyncConfig,
    state: FeishuSyncState,
    folderToken: string,
    folderUrl?: string
  ): Promise<FeishuStorageSummary> {
    const entries: FeishuDriveFileEntry[] = await client.listFolderFiles(accessToken, folderToken);
    const knownSizes = new Map<string, number>();
    const addKnown = (rec?: { fileToken: string; sizeBytes: number }) => {
      if (rec && rec.sizeBytes > 0) knownSizes.set(rec.fileToken, rec.sizeBytes);
    };
    addKnown(state.remoteFiles.manifest);
    addKnown(state.remoteFiles.core);
    addKnown(state.remoteFiles.vault);
    addKnown(state.remoteFiles.bills);
    addKnown(state.remoteFiles.secrets);
    for (const kbRec of Object.values(state.remoteFiles.kbBundles)) {
      addKnown(kbRec);
    }

    const breakdown: FeishuStorageBreakdown = {
      manifestBytes: 0,
      coreBytes: 0,
      vaultBytes: 0,
      billsBytes: 0,
      secretsBytes: 0,
      kbBytes: 0,
      otherBytes: 0
    };
    const files: FeishuStorageFileItem[] = [];
    let syncedBytes = 0;
    let maxSingleFileBytes = 0;
    let probedUnknownCount = 0;

    for (const entry of entries) {
      if (entry.type === 'folder') continue;
      const category = classifyCloudFileName(entry.name);
      let sizeBytes = knownSizes.get(entry.token) ?? 0;
      if (sizeBytes === 0 && probedUnknownCount < 25) {
        probedUnknownCount += 1;
        const probed = await client.probeFileSize(accessToken, entry.token).catch(() => null);
        if (probed !== null && probed >= 0) {
          sizeBytes = probed;
        }
      }

      syncedBytes += sizeBytes;
      if (sizeBytes > maxSingleFileBytes) maxSingleFileBytes = sizeBytes;
      if (category === 'manifest') breakdown.manifestBytes += sizeBytes;
      else if (category === 'core') breakdown.coreBytes += sizeBytes;
      else if (category === 'vault') breakdown.vaultBytes += sizeBytes;
      else if (category === 'bills') breakdown.billsBytes += sizeBytes;
      else if (category === 'secrets') breakdown.secretsBytes += sizeBytes;
      else if (category === 'kb') breakdown.kbBytes += sizeBytes;
      else breakdown.otherBytes += sizeBytes;

      files.push({
        name: entry.name,
        token: entry.token,
        category,
        sizeBytes,
        modifiedTime: entry.modifiedTime,
        url: entry.url
      });
    }

    files.sort((a, b) => b.sizeBytes - a.sizeBytes);
    const localEstimate = await estimateLocalSpaceUsage(this.spaceDir);
    const planQuotaBytes = Math.round(config.planQuotaGb * 1024 * 1024 * 1024);
    const singleFileLimitBytes =
      config.planQuotaGb <= 15
        ? FEISHU_UNVERIFIED_SINGLE_FILE_LIMIT_BYTES
        : FEISHU_VERIFIED_SINGLE_FILE_LIMIT_BYTES;

    return {
      folderToken,
      folderName: config.folderName,
      folderUrl: folderUrl ?? state.storageSummary.folderUrl ?? null,
      syncedBytes,
      syncedFileCount: files.length,
      planQuotaGb: config.planQuotaGb,
      planQuotaBytes,
      singleFileLimitBytes,
      maxSingleFileBytes,
      breakdown,
      localEstimate,
      files,
      measuredAt: this.nowIso(),
      quotaNote:
        '飞书 OpenAPI 暂不提供全账号云盘总剩余空间查询接口，此处精确展示本工作台云端同步目录实际占用，并与所选飞书套餐参考上限对比。'
    };
  }

  async refreshStorageSummary(): Promise<FeishuSyncActionResult> {
    return this.runSerialized(async () => {
      const [config, state] = await Promise.all([this.readConfig(), this.readState()]);
      const stateRef = { current: state };

      const { folder, summary } = await this.runWithAutoRefreshUnlocked(
        config,
        stateRef,
        async (client, accessToken) => {
          const resolvedFolder = await this.ensureSyncFolderUnlocked(
            client,
            accessToken,
            config,
            stateRef.current
          );
          const measured = await this.measureCloudStorageUnlocked(
            client,
            accessToken,
            config,
            stateRef.current,
            resolvedFolder.token,
            resolvedFolder.url
          );
          return { folder: resolvedFolder, summary: measured };
        }
      );

      if (folder.token !== config.folderToken) {
        await this.writeConfig({ ...config, folderToken: folder.token });
      }
      const nextState: FeishuSyncState = {
        ...stateRef.current,
        storageSummary: summary
      };
      await this.writeState(nextState);
      const snapshot = await this.getStatus({ includeLocalEstimate: true });
      this.emitSnapshot(snapshot);
      return {
        ok: true,
        action: 'storage-refresh',
        statusCode: 200,
        summary: `已更新飞书同步目录空间统计：共 ${summary.syncedFileCount} 个文件。`,
        snapshot
      };
    }, true);
  }

  private async uploadFileResilient(
    client: FeishuDriveClient,
    accessToken: string,
    params: {
      parentNode: string;
      fileName: string;
      content: Buffer;
      existingToken?: string;
    }
  ): Promise<{ fileToken: string; version?: string }> {
    if (params.existingToken) {
      try {
        return await client.uploadFile(accessToken, {
          parentNode: params.parentNode,
          fileName: params.fileName,
          content: params.content,
          fileToken: params.existingToken
        });
      } catch (err) {
        if (!isFeishuNotFoundError(err)) {
          throw err;
        }
      }
    }
    return await client.uploadFile(accessToken, {
      parentNode: params.parentNode,
      fileName: params.fileName,
      content: params.content
    });
  }

  private async fetchRemoteManifestUnlocked(
    client: FeishuDriveClient,
    accessToken: string,
    folderToken: string,
    knownManifestToken?: string
  ): Promise<{
    manifest: FeishuCloudManifest;
    fileToken: string;
    rawBuffer: Buffer;
    folderEntries: FeishuDriveFileEntry[];
  } | null> {
    const folderEntries = await client.listFolderFiles(accessToken, folderToken);
    const manifestEntry =
      folderEntries.find((f) => f.name === CLOUD_FILE_NAMES.manifest && f.type !== 'folder') ??
      (knownManifestToken
        ? folderEntries.find((f) => f.token === knownManifestToken)
        : undefined);

    if (!manifestEntry) {
      return null;
    }

    const dl = await client.downloadFile(accessToken, manifestEntry.token);
    const parsedJson = JSON.parse(dl.buffer.toString('utf-8')) as unknown;
    const checked = FeishuCloudManifestSchema.safeParse(parsedJson);
    if (!checked.success) {
      throw new FeishuSyncError('VALIDATION_ERROR', '云端同步清单文件格式异常。', 502);
    }

    return {
      manifest: checked.data,
      fileToken: manifestEntry.token,
      rawBuffer: dl.buffer,
      folderEntries
    };
  }

  private async withMasterPassword<T>(
    explicitPassword: string | undefined,
    fn: (passwordBuf: Buffer) => Promise<T>
  ): Promise<T | null> {
    if (explicitPassword && explicitPassword.length > 0) {
      const buf = Buffer.from(explicitPassword, 'utf-8');
      try {
        return await fn(buf);
      } finally {
        zeroBuffer(buf);
      }
    }
    if (this.vaultManager) {
      return await this.vaultManager.withUnlockedMasterPassword(fn);
    }
    return null;
  }

  private async executePushUnlocked(options?: {
    force?: boolean;
    masterPassword?: string;
  }): Promise<FeishuSyncActionResult> {
    const [config, initialState] = await Promise.all([this.readConfig(), this.readState()]);
    const stateRef = { current: initialState };

    const result = await this.runWithAutoRefreshUnlocked(
      config,
      stateRef,
      async (client, accessToken) => {
        const folder = await this.ensureSyncFolderUnlocked(
          client,
          accessToken,
          config,
          stateRef.current
        );
        if (folder.token !== config.folderToken) {
          config.folderToken = folder.token;
          await this.writeConfig(config);
        }

        const remoteInfo = await this.fetchRemoteManifestUnlocked(
          client,
          accessToken,
          folder.token,
          stateRef.current.remoteFiles.manifest?.fileToken
        );
        const remoteManifest = remoteInfo?.manifest ?? null;
        const folderFilesByName = new Map<string, FeishuDriveFileEntry>();
        for (const f of remoteInfo?.folderEntries ?? []) {
          if (f.type !== 'folder') folderFilesByName.set(f.name, f);
        }

        // 1. Optimistic Lock Check (409 Conflict)
        if (
          remoteManifest &&
          !options?.force &&
          stateRef.current.syncStatus.lastSeenCloudSavedAt !== remoteManifest.savedAt &&
          remoteManifest.deviceId !== stateRef.current.deviceId
        ) {
          const conflict = {
            detectedAt: this.nowIso(),
            reason: 'remote_ahead' as const,
            localSavedAt: stateRef.current.syncStatus.lastSeenCloudSavedAt,
            remoteSavedAt: remoteManifest.savedAt,
            remoteDeviceId: remoteManifest.deviceId,
            message:
              '云端文件已被其他设备更新（409 版本冲突）。请先选择「从云端拉取合并」或「以本机强制覆盖云端」。',
            channels: ['core', ...(remoteManifest.vault ? ['vault'] : [])]
          };
          stateRef.current = {
            ...stateRef.current,
            syncStatus: {
              ...stateRef.current.syncStatus,
              state: 'conflict',
              conflict,
              lastError: conflict.message
            }
          };
          await this.writeState(stateRef.current);
          return { conflict, uploadedChannels: [], skippedChannels: [] };
        }

        // Build local core snapshot
        const nowIso = this.nowIso();
        const coreBuilt = config.syncScopes.core
          ? await buildCoreSnapshotBundle(this.spaceDir, {
              deviceId: stateRef.current.deviceId,
              includeChatSessions: config.syncScopes.chatSessions,
              savedAt: nowIso,
              excludedExtensions: config.excludedExtensions
            })
          : null;

        // 2. Empty-data safeguard: prevent blank local space from wiping populated cloud space
        if (
          coreBuilt &&
          remoteManifest?.core &&
          remoteManifest.core.totalItemCount > 0 &&
          coreBuilt.totalItemCount === 0 &&
          !options?.force
        ) {
          const conflict = {
            detectedAt: nowIso,
            reason: 'empty_local_guard' as const,
            localSavedAt: stateRef.current.syncStatus.lastSeenCloudSavedAt,
            remoteSavedAt: remoteManifest.savedAt,
            remoteDeviceId: remoteManifest.deviceId,
            message:
              '安全闸已拦截推送：本机业务数据为空，而云端保留有数据。如需恢复请点击「从云端拉取」，或确认后强制覆盖。',
            channels: ['core']
          };
          stateRef.current = {
            ...stateRef.current,
            syncStatus: {
              ...stateRef.current.syncStatus,
              state: 'conflict',
              conflict,
              lastError: conflict.message
            }
          };
          await this.writeState(stateRef.current);
          return { conflict, uploadedChannels: [], skippedChannels: [] };
        }

        // 3. Pre-write cloud backup
        if (remoteInfo) {
          await writeSyncBackupFile(this.spaceDir, 'last-cloud-backup.json', {
            backedUpAt: nowIso,
            manifest: remoteInfo.manifest
          });
        }

        const uploadedChannels: string[] = [];
        const skippedChannels: string[] = [];
        const nextManifest: FeishuCloudManifest = {
          schemaVersion: 1,
          savedAt: nowIso,
          deviceId: stateRef.current.deviceId,
          workbenchVersion: '2.0.0',
          core: remoteManifest?.core,
          vault: remoteManifest?.vault ?? null,
          bills: remoteManifest?.bills ?? null,
          secrets: remoteManifest?.secrets ?? null,
          kbBundles: { ...(remoteManifest?.kbBundles ?? {}) }
        };

        const nextRemoteFiles = {
          ...stateRef.current.remoteFiles,
          kbBundles: { ...stateRef.current.remoteFiles.kbBundles }
        };

        // Channel A: Core plaintext snapshot
        if (coreBuilt) {
          const unchanged =
            !options?.force && remoteManifest?.core?.sha256 === coreBuilt.sha256;
          if (unchanged && remoteManifest?.core) {
            skippedChannels.push('core');
          } else {
            const existingToken =
              remoteManifest?.core?.fileToken ??
              folderFilesByName.get(CLOUD_FILE_NAMES.core)?.token ??
              stateRef.current.remoteFiles.core?.fileToken;
            const up = await this.uploadFileResilient(client, accessToken, {
              parentNode: folder.token,
              fileName: CLOUD_FILE_NAMES.core,
              content: coreBuilt.buffer,
              existingToken
            });
            nextManifest.core = {
              fileToken: up.fileToken,
              fileName: CLOUD_FILE_NAMES.core,
              sha256: coreBuilt.sha256,
              sizeBytes: coreBuilt.sizeBytes,
              savedAt: nowIso,
              totalItemCount: coreBuilt.totalItemCount
            };
            nextRemoteFiles.core = {
              fileToken: up.fileToken,
              name: CLOUD_FILE_NAMES.core,
              sizeBytes: coreBuilt.sizeBytes,
              sha256: coreBuilt.sha256,
              savedAt: nowIso,
              version: up.version
            };
            uploadedChannels.push('core');
          }
        }

        // Channel B: Zero-knowledge encrypted .vault & bills.enc.json (uploaded as-is!)
        if (config.syncScopes.vault) {
          const rawVault = await readRawVaultSnapshots(this.spaceDir);
          if (rawVault.vault) {
            if (!options?.force && remoteManifest?.vault?.sha256 === rawVault.vault.sha256) {
              skippedChannels.push('vault');
            } else {
              const existingToken =
                remoteManifest?.vault?.fileToken ??
                folderFilesByName.get(CLOUD_FILE_NAMES.vault)?.token ??
                stateRef.current.remoteFiles.vault?.fileToken;
              const up = await this.uploadFileResilient(client, accessToken, {
                parentNode: folder.token,
                fileName: CLOUD_FILE_NAMES.vault,
                content: rawVault.vault.buffer,
                existingToken
              });
              nextManifest.vault = {
                fileToken: up.fileToken,
                fileName: CLOUD_FILE_NAMES.vault,
                sha256: rawVault.vault.sha256,
                sizeBytes: rawVault.vault.sizeBytes,
                vaultId: rawVault.vault.envelope.vaultId,
                updatedAt: rawVault.vault.envelope.updatedAt
              };
              nextRemoteFiles.vault = {
                fileToken: up.fileToken,
                name: CLOUD_FILE_NAMES.vault,
                sizeBytes: rawVault.vault.sizeBytes,
                sha256: rawVault.vault.sha256,
                savedAt: rawVault.vault.envelope.updatedAt,
                version: up.version
              };
              uploadedChannels.push('vault');
            }
          }

          if (rawVault.bills) {
            if (!options?.force && remoteManifest?.bills?.sha256 === rawVault.bills.sha256) {
              skippedChannels.push('bills');
            } else {
              const existingToken =
                remoteManifest?.bills?.fileToken ??
                folderFilesByName.get(CLOUD_FILE_NAMES.bills)?.token ??
                stateRef.current.remoteFiles.bills?.fileToken;
              const up = await this.uploadFileResilient(client, accessToken, {
                parentNode: folder.token,
                fileName: CLOUD_FILE_NAMES.bills,
                content: rawVault.bills.buffer,
                existingToken
              });
              nextManifest.bills = {
                fileToken: up.fileToken,
                fileName: CLOUD_FILE_NAMES.bills,
                sha256: rawVault.bills.sha256,
                sizeBytes: rawVault.bills.sizeBytes,
                vaultId: rawVault.bills.envelope.vaultId,
                updatedAt: rawVault.bills.envelope.updatedAt
              };
              nextRemoteFiles.bills = {
                fileToken: up.fileToken,
                name: CLOUD_FILE_NAMES.bills,
                sizeBytes: rawVault.bills.sizeBytes,
                sha256: rawVault.bills.sha256,
                savedAt: rawVault.bills.envelope.updatedAt,
                version: up.version
              };
              uploadedChannels.push('bills');
            }
          }
        }

        // Channel C: Master-password-encrypted .secrets/ (excluding feishu-sync.json)
        let nextSecretsFingerprint = stateRef.current.syncStatus.lastSecretsFingerprint;
        if (config.syncScopes.encryptedSecrets) {
          const fp = await computeSyncableSecretsFingerprint(this.spaceDir);
          if (fp.connectorIds.length > 0) {
            const changed =
              options?.force ||
              !remoteManifest?.secrets ||
              fp.fingerprint !== stateRef.current.syncStatus.lastSecretsFingerprint;
            if (!changed) {
              skippedChannels.push('secrets');
            } else {
              const encrypted = await this.withMasterPassword(
                options?.masterPassword,
                async (passBuf) =>
                  encryptConnectorSecretsBundle(this.spaceDir, passBuf, {
                    updatedAt: nowIso
                  })
              );
              if (encrypted?.envelope) {
                const secBuf = Buffer.from(`${JSON.stringify(encrypted.envelope, null, 2)}\n`, 'utf-8');
                const secSha = sha256Buffer(secBuf);
                const existingToken =
                  remoteManifest?.secrets?.fileToken ??
                  folderFilesByName.get(CLOUD_FILE_NAMES.secrets)?.token ??
                  stateRef.current.remoteFiles.secrets?.fileToken;
                const up = await this.uploadFileResilient(client, accessToken, {
                  parentNode: folder.token,
                  fileName: CLOUD_FILE_NAMES.secrets,
                  content: secBuf,
                  existingToken
                });
                nextManifest.secrets = {
                  fileToken: up.fileToken,
                  fileName: CLOUD_FILE_NAMES.secrets,
                  sha256: secSha,
                  sizeBytes: secBuf.length,
                  updatedAt: nowIso,
                  connectorIds: encrypted.connectorIds
                };
                nextRemoteFiles.secrets = {
                  fileToken: up.fileToken,
                  name: CLOUD_FILE_NAMES.secrets,
                  sizeBytes: secBuf.length,
                  sha256: secSha,
                  savedAt: nowIso,
                  version: up.version
                };
                nextSecretsFingerprint = fp.fingerprint;
                uploadedChannels.push('secrets');
              } else {
                skippedChannels.push('secrets(需解锁主密码)');
              }
            }
          }
        }

        // Channel D: Monthly gzipped KB sources (excluding index.sqlite* and excluded file types)
        if (config.syncScopes.kbSources) {
          const buckets = await buildKbMonthlyBundles(this.spaceDir, {
            excludedExtensions: config.excludedExtensions
          });
          let uploadedKbCount = 0;
          for (const bucket of buckets) {
            const remoteBucket = remoteManifest?.kbBundles?.[bucket.bucketKey];
            if (!options?.force && remoteBucket?.sha256 === bucket.sha256) {
              continue;
            }
            const existingToken =
              remoteBucket?.fileToken ??
              folderFilesByName.get(bucket.fileName)?.token ??
              stateRef.current.remoteFiles.kbBundles[bucket.bucketKey]?.fileToken;
            const up = await this.uploadFileResilient(client, accessToken, {
              parentNode: folder.token,
              fileName: bucket.fileName,
              content: bucket.gzipBuffer,
              existingToken
            });
            nextManifest.kbBundles[bucket.bucketKey] = {
              fileToken: up.fileToken,
              fileName: bucket.fileName,
              sha256: bucket.sha256,
              sizeBytes: bucket.gzipBuffer.length,
              rawBytes: bucket.rawBytes,
              fileCount: bucket.fileCount,
              updatedAt: nowIso
            };
            nextRemoteFiles.kbBundles[bucket.bucketKey] = {
              fileToken: up.fileToken,
              name: bucket.fileName,
              sizeBytes: bucket.gzipBuffer.length,
              sha256: bucket.sha256,
              savedAt: nowIso,
              version: up.version
            };
            uploadedKbCount += 1;
          }
          if (uploadedKbCount > 0) {
            uploadedChannels.push(`kb(${uploadedKbCount}包)`);
          } else if (buckets.length > 0) {
            skippedChannels.push('kb');
          }
        }

        // Upload updated manifest if anything changed or manifest missing
        let finalSavedAt = remoteManifest?.savedAt ?? nowIso;
        if (uploadedChannels.length > 0 || !remoteManifest) {
          finalSavedAt = nowIso;
          nextManifest.savedAt = finalSavedAt;
          const manifestBuf = Buffer.from(`${JSON.stringify(nextManifest, null, 2)}\n`, 'utf-8');
          const manifestUp = await this.uploadFileResilient(client, accessToken, {
            parentNode: folder.token,
            fileName: CLOUD_FILE_NAMES.manifest,
            content: manifestBuf,
            existingToken:
              remoteInfo?.fileToken ??
              folderFilesByName.get(CLOUD_FILE_NAMES.manifest)?.token ??
              stateRef.current.remoteFiles.manifest?.fileToken
          });
          nextRemoteFiles.manifest = {
            fileToken: manifestUp.fileToken,
            name: CLOUD_FILE_NAMES.manifest,
            sizeBytes: manifestBuf.length,
            sha256: sha256Buffer(manifestBuf),
            savedAt: finalSavedAt,
            version: manifestUp.version
          };
        }

        stateRef.current = {
          ...stateRef.current,
          remoteFiles: nextRemoteFiles,
          syncStatus: {
            ...stateRef.current.syncStatus,
            state: 'ok',
            dirtyAt: null,
            lastPushAt: nowIso,
            lastSyncAt: nowIso,
            lastSeenCloudSavedAt: finalSavedAt,
            lastSecretsFingerprint: nextSecretsFingerprint,
            conflict: null,
            lastError: null,
            lastSummary:
              uploadedChannels.length > 0
                ? `已推送到飞书云空间：${uploadedChannels.join('、')}${
                    skippedChannels.length > 0 ? `（跳过未变更：${skippedChannels.join('、')}）` : ''
                  }`
                : '本机与飞书云端数据一致，无需重复上传。'
          }
        };

        stateRef.current.storageSummary = await this.measureCloudStorageUnlocked(
          client,
          accessToken,
          config,
          stateRef.current,
          folder.token,
          folder.url
        );

        await this.writeState(stateRef.current);
        return { conflict: null, uploadedChannels, skippedChannels };
      }
    );

    const snapshot = await this.getStatus({ includeLocalEstimate: true });
    this.emitSnapshot(snapshot);

    if (result.conflict) {
      return {
        ok: false,
        action: 'push',
        statusCode: 409,
        summary: result.conflict.message,
        conflict: result.conflict,
        snapshot
      };
    }

    return {
      ok: true,
      action: 'push',
      statusCode: 200,
      summary: snapshot.sync.lastSummary ?? '推送完成。',
      uploadedChannels: result.uploadedChannels,
      skippedChannels: result.skippedChannels,
      snapshot
    };
  }

  async push(options?: { force?: boolean; masterPassword?: string }): Promise<FeishuSyncActionResult> {
    return this.runSerialized(async () => {
      try {
        return await this.executePushUnlocked(options);
      } catch (err) {
        await this.recordErrorState(err);
        throw err;
      }
    }, true);
  }

  private async executePullUnlocked(options?: {
    force?: boolean;
    masterPassword?: string;
    resolveVaultConflict?: 'merge' | 'remote' | 'local';
  }): Promise<FeishuSyncActionResult> {
    const [config, initialState] = await Promise.all([this.readConfig(), this.readState()]);
    const stateRef = { current: initialState };

    const result = await this.runWithAutoRefreshUnlocked(
      config,
      stateRef,
      async (client, accessToken) => {
        const folder = await this.ensureSyncFolderUnlocked(
          client,
          accessToken,
          config,
          stateRef.current
        );
        if (folder.token !== config.folderToken) {
          config.folderToken = folder.token;
          await this.writeConfig(config);
        }

        const remoteInfo = await this.fetchRemoteManifestUnlocked(
          client,
          accessToken,
          folder.token,
          stateRef.current.remoteFiles.manifest?.fileToken
        );

        if (!remoteInfo) {
          return {
            cloudEmpty: true,
            conflict: null,
            appliedChannels: [] as string[],
            skippedChannels: [] as string[],
            secretsPendingUnlock: false,
            kbReindexedDocs: undefined as number | undefined
          };
        }

        const remoteManifest = remoteInfo.manifest;
        const nowIso = this.nowIso();

        // Item-count anti-wipe safeguard
        if (config.syncScopes.core && remoteManifest.core && !options?.force) {
          const localCore = await buildCoreSnapshotBundle(this.spaceDir, {
            deviceId: stateRef.current.deviceId,
            includeChatSessions: config.syncScopes.chatSessions,
            excludedExtensions: config.excludedExtensions
          });
          if (
            localCore.totalItemCount > 0 &&
            remoteManifest.core.totalItemCount < localCore.totalItemCount &&
            stateRef.current.syncStatus.lastSeenCloudSavedAt !== remoteManifest.savedAt
          ) {
            const conflict = {
              detectedAt: nowIso,
              reason: 'remote_smaller' as const,
              localSavedAt: stateRef.current.syncStatus.lastSeenCloudSavedAt,
              remoteSavedAt: remoteManifest.savedAt,
              remoteDeviceId: remoteManifest.deviceId,
              message: `条数防呆已拦截覆盖：云端条目数（${remoteManifest.core.totalItemCount}）少于本机（${localCore.totalItemCount}）。可确认后强制拉取，或以本机强制推送到云端。`,
              channels: ['core']
            };
            stateRef.current = {
              ...stateRef.current,
              syncStatus: {
                ...stateRef.current.syncStatus,
                state: 'conflict',
                conflict,
                lastError: conflict.message
              }
            };
            await this.writeState(stateRef.current);
            return {
              cloudEmpty: false,
              conflict,
              appliedChannels: [] as string[],
              skippedChannels: [] as string[],
              secretsPendingUnlock: false,
              kbReindexedDocs: undefined as number | undefined
            };
          }
        }

        // Pre-write local backup
        const localCoreBackup = await buildCoreSnapshotBundle(this.spaceDir, {
          deviceId: stateRef.current.deviceId,
          includeChatSessions: config.syncScopes.chatSessions,
          savedAt: nowIso
        });
        const localVaultBackup = await readRawVaultSnapshots(this.spaceDir);
        await writeSyncBackupFile(this.spaceDir, 'last-local-backup.json', {
          backedUpAt: nowIso,
          core: localCoreBackup.bundle,
          vault: localVaultBackup.vault?.envelope ?? null,
          bills: localVaultBackup.bills?.envelope ?? null
        });

        // Suppress chokidar dirty loop while applying downloaded files
        this.suppressDirtyUntilMs = this.nowMs() + 3000;

        const appliedChannels: string[] = [];
        const skippedChannels: string[] = [];
        let secretsPendingUnlock = false;
        let kbReindexedDocs: number | undefined;

        const nextRemoteFiles = {
          ...stateRef.current.remoteFiles,
          manifest: {
            fileToken: remoteInfo.fileToken,
            name: CLOUD_FILE_NAMES.manifest,
            sizeBytes: remoteInfo.rawBuffer.length,
            sha256: sha256Buffer(remoteInfo.rawBuffer),
            savedAt: remoteManifest.savedAt
          },
          kbBundles: { ...stateRef.current.remoteFiles.kbBundles }
        };

        // Channel A: Core snapshot
        if (config.syncScopes.core && remoteManifest.core) {
          if (!options?.force && localCoreBackup.sha256 === remoteManifest.core.sha256) {
            skippedChannels.push('core');
          } else {
            const dl = await client.downloadFile(accessToken, remoteManifest.core.fileToken);
            const coreJson = JSON.parse(dl.buffer.toString('utf-8')) as unknown;
            await applyCoreSnapshotBundle(this.spaceDir, coreJson, {
              includeChatSessions: config.syncScopes.chatSessions
            });
            appliedChannels.push('core');
          }
          nextRemoteFiles.core = {
            fileToken: remoteManifest.core.fileToken,
            name: remoteManifest.core.fileName,
            sizeBytes: remoteManifest.core.sizeBytes,
            sha256: remoteManifest.core.sha256,
            savedAt: remoteManifest.core.savedAt
          };
        }

        // Channel B: Zero-knowledge encrypted .vault & bills.enc.json
        if (config.syncScopes.vault) {
          const vaultMode = options?.resolveVaultConflict ?? 'merge';
          if (remoteManifest.vault && vaultMode !== 'local') {
            if (!options?.force && localVaultBackup.vault?.sha256 === remoteManifest.vault.sha256) {
              skippedChannels.push('vault');
            } else {
              const dl = await client.downloadFile(accessToken, remoteManifest.vault.fileToken);
              const remoteEnv = JSON.parse(dl.buffer.toString('utf-8')) as unknown;
              let envToWrite: unknown = remoteEnv;
              if (vaultMode === 'merge' && localVaultBackup.vault) {
                const merged = await this.withMasterPassword(
                  options?.masterPassword,
                  async (passBuf) =>
                    mergeVaultEnvelopesInMemory(this.spaceDir, 'vault', remoteEnv, passBuf)
                ).catch(() => null);
                if (merged) envToWrite = merged;
              }
              await writeRawVaultEnvelopeAtomic(this.spaceDir, 'vault', envToWrite);
              appliedChannels.push('vault');
            }
            nextRemoteFiles.vault = {
              fileToken: remoteManifest.vault.fileToken,
              name: remoteManifest.vault.fileName,
              sizeBytes: remoteManifest.vault.sizeBytes,
              sha256: remoteManifest.vault.sha256,
              savedAt: remoteManifest.vault.updatedAt
            };
          }

          if (remoteManifest.bills && vaultMode !== 'local') {
            if (!options?.force && localVaultBackup.bills?.sha256 === remoteManifest.bills.sha256) {
              skippedChannels.push('bills');
            } else {
              const dl = await client.downloadFile(accessToken, remoteManifest.bills.fileToken);
              const remoteEnv = JSON.parse(dl.buffer.toString('utf-8')) as unknown;
              let envToWrite: unknown = remoteEnv;
              if (vaultMode === 'merge' && localVaultBackup.bills) {
                const merged = await this.withMasterPassword(
                  options?.masterPassword,
                  async (passBuf) =>
                    mergeVaultEnvelopesInMemory(this.spaceDir, 'bills', remoteEnv, passBuf)
                ).catch(() => null);
                if (merged) envToWrite = merged;
              }
              await writeRawVaultEnvelopeAtomic(this.spaceDir, 'bills', envToWrite);
              appliedChannels.push('bills');
            }
            nextRemoteFiles.bills = {
              fileToken: remoteManifest.bills.fileToken,
              name: remoteManifest.bills.fileName,
              sizeBytes: remoteManifest.bills.sizeBytes,
              sha256: remoteManifest.bills.sha256,
              savedAt: remoteManifest.bills.updatedAt
            };
          }

          if (appliedChannels.includes('vault') || appliedChannels.includes('bills')) {
            await this.vaultManager?.reloadFromDiskIfUnlocked();
          }
        }

        // Channel C: Master-password-encrypted .secrets/
        let nextSecretsFingerprint = stateRef.current.syncStatus.lastSecretsFingerprint;
        if (config.syncScopes.encryptedSecrets && remoteManifest.secrets) {
          const dl = await client.downloadFile(accessToken, remoteManifest.secrets.fileToken);
          const remoteSecEnv = JSON.parse(dl.buffer.toString('utf-8')) as unknown;
          const decrypted = await this.withMasterPassword(
            options?.masterPassword,
            async (passBuf) => decryptConnectorSecretsBundle(remoteSecEnv, passBuf)
          );
          if (decrypted) {
            const appliedIds = await applyDecryptedConnectorSecrets(
              this.spaceDir,
              decrypted.payload.connectors,
              'merge'
            );
            this.pendingRemoteSecretsRaw = null;
            const fp = await computeSyncableSecretsFingerprint(this.spaceDir);
            nextSecretsFingerprint = fp.fingerprint;
            appliedChannels.push(`secrets(${appliedIds.length}个)`);
          } else {
            this.pendingRemoteSecretsRaw = remoteSecEnv;
            secretsPendingUnlock = true;
            skippedChannels.push('secrets(待输主密码解锁)');
          }
          nextRemoteFiles.secrets = {
            fileToken: remoteManifest.secrets.fileToken,
            name: remoteManifest.secrets.fileName,
            sizeBytes: remoteManifest.secrets.sizeBytes,
            sha256: remoteManifest.secrets.sha256,
            savedAt: remoteManifest.secrets.updatedAt
          };
        }

        // Channel D: Monthly gzipped KB sources + automatic reindex
        if (config.syncScopes.kbSources && remoteManifest.kbBundles) {
          const localBuckets = await buildKbMonthlyBundles(this.spaceDir, {
            excludedExtensions: config.excludedExtensions
          });
          const localShaByKey = new Map(localBuckets.map((b) => [b.bucketKey, b.sha256]));
          let downloadedBuckets = 0;

          for (const [bucketKey, remoteBucket] of Object.entries(remoteManifest.kbBundles)) {
            nextRemoteFiles.kbBundles[bucketKey] = {
              fileToken: remoteBucket.fileToken,
              name: remoteBucket.fileName,
              sizeBytes: remoteBucket.sizeBytes,
              sha256: remoteBucket.sha256,
              savedAt: remoteBucket.updatedAt
            };
            if (!options?.force && localShaByKey.get(bucketKey) === remoteBucket.sha256) {
              continue;
            }
            const dl = await client.downloadFile(accessToken, remoteBucket.fileToken);
            await applyKbMonthlyBundle(this.spaceDir, dl.buffer);
            downloadedBuckets += 1;
          }

          if (downloadedBuckets > 0) {
            appliedChannels.push(`kb(${downloadedBuckets}包)`);
            if (this.kb) {
              const reindex = await this.kb.reindexFromSources();
              kbReindexedDocs = reindex.indexedDocuments;
            }
          } else if (Object.keys(remoteManifest.kbBundles).length > 0) {
            skippedChannels.push('kb');
          }
        }

        stateRef.current = {
          ...stateRef.current,
          remoteFiles: nextRemoteFiles,
          syncStatus: {
            ...stateRef.current.syncStatus,
            state: 'ok',
            dirtyAt: null,
            lastPullAt: nowIso,
            lastSyncAt: nowIso,
            lastSeenCloudSavedAt: remoteManifest.savedAt,
            lastSecretsFingerprint: nextSecretsFingerprint,
            pendingEncryptedSecretsApply: secretsPendingUnlock,
            conflict: null,
            lastError: null,
            lastSummary:
              appliedChannels.length > 0
                ? `已从飞书云空间拉取：${appliedChannels.join('、')}${
                    kbReindexedDocs !== undefined ? `（已重建 ${kbReindexedDocs} 篇知识库索引）` : ''
                  }${secretsPendingUnlock ? '；加密连接器密钥待输入主密码后落盘' : ''}`
                : secretsPendingUnlock
                  ? '其余数据已是最新；云端加密连接器密钥待输入主密码后落盘。'
                  : '本机与飞书云端数据一致。'
          }
        };

        stateRef.current.storageSummary = await this.measureCloudStorageUnlocked(
          client,
          accessToken,
          config,
          stateRef.current,
          folder.token,
          folder.url
        );

        await this.writeState(stateRef.current);
        return {
          cloudEmpty: false,
          conflict: null,
          appliedChannels,
          skippedChannels,
          secretsPendingUnlock,
          kbReindexedDocs
        };
      }
    );

    if (result.appliedChannels.length > 0) {
      this.onSpaceMutated?.('feishu-sync-pull');
    }

    const snapshot = await this.getStatus({ includeLocalEstimate: true });
    this.emitSnapshot(snapshot);

    if (result.conflict) {
      return {
        ok: false,
        action: 'pull',
        statusCode: 409,
        summary: result.conflict.message,
        conflict: result.conflict,
        snapshot
      };
    }

    if (result.cloudEmpty) {
      return {
        ok: true,
        action: 'pull',
        statusCode: 200,
        summary: '飞书同步目录里尚无云端快照，请先点击「推送到云端」建立初版。',
        appliedChannels: [],
        snapshot
      };
    }

    return {
      ok: true,
      action: 'pull',
      statusCode: 200,
      summary: snapshot.sync.lastSummary ?? '拉取完成。',
      appliedChannels: result.appliedChannels,
      skippedChannels: result.skippedChannels,
      secretsPendingUnlock: result.secretsPendingUnlock,
      kbReindexedDocs: result.kbReindexedDocs,
      snapshot
    };
  }

  async pull(options?: {
    force?: boolean;
    masterPassword?: string;
    resolveVaultConflict?: 'merge' | 'remote' | 'local';
  }): Promise<FeishuSyncActionResult> {
    return this.runSerialized(async () => {
      try {
        return await this.executePullUnlocked(options);
      } catch (err) {
        await this.recordErrorState(err);
        throw err;
      }
    }, true);
  }

  async applyPendingEncryptedSecrets(masterPassword?: string): Promise<FeishuSyncActionResult> {
    return this.runSerialized(async () => {
      const [config, state] = await Promise.all([this.readConfig(), this.readState()]);
      const stateRef = { current: state };
      let rawEnv = this.pendingRemoteSecretsRaw;

      if (!rawEnv) {
        rawEnv = await this.runWithAutoRefreshUnlocked(
          config,
          stateRef,
          async (client, accessToken) => {
            const folder = await this.ensureSyncFolderUnlocked(
              client,
              accessToken,
              config,
              stateRef.current
            );
            const remote = await this.fetchRemoteManifestUnlocked(
              client,
              accessToken,
              folder.token,
              stateRef.current.remoteFiles.manifest?.fileToken
            );
            if (!remote?.manifest.secrets) {
              throw new FeishuSyncError('VALIDATION_ERROR', '云端尚未存在加密连接器密钥包。', 404);
            }
            const dl = await client.downloadFile(accessToken, remote.manifest.secrets.fileToken);
            return JSON.parse(dl.buffer.toString('utf-8')) as unknown;
          }
        );
      }

      const decrypted = await this.withMasterPassword(masterPassword, async (passBuf) =>
        decryptConnectorSecretsBundle(rawEnv, passBuf)
      );
      if (!decrypted) {
        throw new FeishuSyncError(
          'VAULT_PASSWORD_REQUIRED',
          '请先解锁本地密钥库，或输入主密码以解密并还原连接器密钥。',
          400
        );
      }

      const appliedIds = await applyDecryptedConnectorSecrets(
        this.spaceDir,
        decrypted.payload.connectors,
        'merge'
      );
      this.pendingRemoteSecretsRaw = null;
      const fp = await computeSyncableSecretsFingerprint(this.spaceDir);
      stateRef.current = {
        ...stateRef.current,
        syncStatus: {
          ...stateRef.current.syncStatus,
          pendingEncryptedSecretsApply: false,
          lastSecretsFingerprint: fp.fingerprint,
          lastSummary: `已使用主密码解密并还原 ${appliedIds.length} 个数据源密钥（已自动跳过飞书同步 Token 自身）。`
        }
      };
      await this.writeState(stateRef.current);
      const snapshot = await this.getStatus({ includeLocalEstimate: true });
      this.emitSnapshot(snapshot);
      return {
        ok: true,
        action: 'apply-secrets',
        statusCode: 200,
        summary: snapshot.sync.lastSummary ?? '连接器密钥已还原。',
        appliedChannels: appliedIds,
        snapshot
      };
    }, true);
  }

  /**
   * Smart push-then-pull alignment (mirrors 飞书同步.md workflow):
   * 1) If local is dirty, push first (abort pull on 409 conflict to protect local changes).
   * 2) Pull remote (or push initial snapshot if remote is empty).
   */
  async syncAlign(options?: { masterPassword?: string }): Promise<FeishuSyncActionResult> {
    return this.runSerialized(async () => {
      try {
        const state = await this.readState();
        const isDirty = Boolean(
          state.syncStatus.dirtyAt &&
            (!state.syncStatus.lastPushAt || state.syncStatus.dirtyAt > state.syncStatus.lastPushAt)
        );

        if (isDirty) {
          const pushRes = await this.executePushUnlocked({
            force: false,
            masterPassword: options?.masterPassword
          });
          if (!pushRes.ok) {
            return { ...pushRes, action: 'sync' };
          }
        }

        const pullRes = await this.executePullUnlocked({
          force: false,
          masterPassword: options?.masterPassword
        });
        if (!pullRes.ok) {
          return { ...pullRes, action: 'sync' };
        }

        // If cloud had no manifest yet, push local as initial version
        if (pullRes.summary.includes('尚无云端快照')) {
          const initialPush = await this.executePushUnlocked({
            force: true,
            masterPassword: options?.masterPassword
          });
          return { ...initialPush, action: 'sync' };
        }

        return { ...pullRes, action: 'sync' };
      } catch (err) {
        await this.recordErrorState(err);
        throw err;
      }
    }, true);
  }

  private async recordErrorState(err: unknown): Promise<void> {
    const state = await this.readState();
    const isTokenErr = isFeishuTokenExpiredError(err) || isFeishuRefreshInvalidError(err);
    const msg = err instanceof Error ? err.message : String(err);
    const nextState: FeishuSyncState = {
      ...state,
      syncStatus: {
        ...state.syncStatus,
        state: isTokenErr ? 'token_expired' : 'error',
        lastError: msg
      }
    };
    await this.writeState(nextState).catch(() => undefined);
    const snapshot = await this.getStatus({ includeLocalEstimate: false }).catch(() => null);
    if (snapshot) this.emitSnapshot(snapshot);
  }

  markDirty(reason: string): void {
    if (this.nowMs() < this.suppressDirtyUntilMs) {
      return;
    }
    void this.scheduleAutoPushIfEnabled(reason).catch(() => undefined);
  }

  private async scheduleAutoPushIfEnabled(_reason: string): Promise<void> {
    const [config, secrets] = await Promise.all([
      this.readConfig(),
      this.readFeishuSecrets()
    ]);

    // Zero disk or SSE side effects when Feishu sync is not enabled/configured
    if (!config.enabled || !config.appId.trim() || !secrets.appSecret) {
      return;
    }

    const state = await this.readState();
    const nowMs = this.nowMs();
    const lastPushMs = state.syncStatus.lastPushAt ? Date.parse(state.syncStatus.lastPushAt) : 0;
    const dirtyIso = new Date(Math.max(nowMs, lastPushMs + 1)).toISOString();
    state.syncStatus.dirtyAt = dirtyIso;
    await this.writeState(state);

    const snapshot = this.buildSnapshot(config, state, secrets);
    this.emitSnapshot(snapshot);

    if (
      !config.autoSync ||
      !snapshot.authorized ||
      snapshot.token.state === 'refresh_expired' ||
      state.syncStatus.state === 'conflict'
    ) {
      return;
    }

    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.push().catch(() => undefined);
    }, config.autoSyncDebounceMs);
    this.debounceTimer.unref?.();
  }

  /**
   * Background keepalive tick: proactively refreshes Feishu token before expiry
   * or every 11 hours to keep the 7-day sliding refresh window alive.
   */
  async runKeepaliveTick(): Promise<boolean> {
    const [config, state, secrets] = await Promise.all([
      this.readConfig(),
      this.readState(),
      this.readFeishuSecrets()
    ]);

    if (!config.enabled || !config.autoRefreshToken || !config.appId.trim() || !secrets.appSecret) {
      return false;
    }
    if (!secrets.refreshToken) {
      return false;
    }

    const tokenView = this.computeTokenStatusView(config, state, secrets);
    if (tokenView.state === 'refresh_expired') {
      return false;
    }

    const now = this.nowMs();
    const accessExpMs = state.tokenMeta.accessTokenExpiresAt
      ? Date.parse(state.tokenMeta.accessTokenExpiresAt)
      : null;
    const lastRefreshedMs = state.tokenMeta.lastRefreshedAt
      ? Date.parse(state.tokenMeta.lastRefreshedAt)
      : 0;

    const expiringSoon =
      accessExpMs !== null &&
      Number.isFinite(accessExpMs) &&
      accessExpMs - now <= TOKEN_PROACTIVE_REFRESH_MARGIN_MS;
    const slidingDue = now - lastRefreshedMs >= KEEPALIVE_INTERVAL_MS;

    if (expiringSoon || slidingDue || tokenView.state === 'access_expired_refreshable') {
      await this.refreshTokenNow('auto').catch(() => undefined);
      return true;
    }
    return false;
  }

  startBackgroundTasks(): void {
    if (this.keepaliveTimer) return;
    // Run an initial non-blocking check shortly after startup
    const startupTimer = setTimeout(() => {
      void this.runKeepaliveTick().catch(() => undefined);
    }, 3000);
    startupTimer.unref?.();

    this.keepaliveTimer = setInterval(() => {
      void this.runKeepaliveTick().catch(() => undefined);
    }, this.keepaliveTickMs);
    this.keepaliveTimer.unref?.();
  }

  stopBackgroundTasks(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }
}

export function createFeishuSyncManager(
  options: FeishuSyncManagerOptions
): FeishuSyncManager {
  return new FeishuSyncManager(options);
}
