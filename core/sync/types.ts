import { z } from 'zod';
import { VaultCipherParamsSchema, VaultKdfParamsSchema } from '../vault/types.js';
import { normalizeSyncExcludedExtensions } from './exclusions.js';

export const FEISHU_SYNC_DIR_NAME = 'sync' as const;
export const FEISHU_SYNC_CONFIG_FILE = 'feishu-config.json' as const;
export const FEISHU_SYNC_STATE_FILE = 'feishu-state.json' as const;
export const FEISHU_SYNC_BACKUPS_DIR = 'backups' as const;
export const FEISHU_SYNC_SECRET_ID = 'feishu-sync' as const;

export const FEISHU_SYNC_DEFAULT_API_BASE = 'https://open.feishu.cn';
export const FEISHU_SYNC_DEFAULT_AUTH_BASE = 'https://accounts.feishu.cn';
export const FEISHU_SYNC_DEFAULT_FOLDER_NAME = 'C-Zero LifeOS 工作台';
export const FEISHU_SYNC_DEFAULT_SCOPES = ['drive:drive', 'offline_access'] as const;

export const FEISHU_UNVERIFIED_SINGLE_FILE_LIMIT_BYTES = 20 * 1024 * 1024;
export const FEISHU_VERIFIED_SINGLE_FILE_LIMIT_BYTES = 10 * 1024 * 1024 * 1024;
export const FEISHU_UPLOAD_ALL_MAX_BYTES = 20 * 1024 * 1024;
export const FEISHU_MULTIPART_BLOCK_BYTES = 4 * 1024 * 1024;
export const FEISHU_REAUTH_CEILING_DAYS = 365;

export const SECRETS_SYNC_ENVELOPE_FORMAT = 'czero-secrets-sync-v1' as const;
export const SECRETS_SYNC_ENVELOPE_VERSION = 1 as const;

export const FeishuSyncScopesConfigSchema = z.object({
  core: z.boolean().default(true),
  chatSessions: z.boolean().default(true),
  vault: z.boolean().default(true),
  encryptedSecrets: z.boolean().default(true),
  kbSources: z.boolean().default(false)
});

export type FeishuSyncScopesConfig = z.infer<typeof FeishuSyncScopesConfigSchema>;

export const FeishuSyncConfigSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  enabled: z.boolean().default(false),
  appId: z.string().trim().max(128).default(''),
  apiBaseUrl: z
    .string()
    .trim()
    .url()
    .default(FEISHU_SYNC_DEFAULT_API_BASE),
  authBaseUrl: z
    .string()
    .trim()
    .url()
    .default(FEISHU_SYNC_DEFAULT_AUTH_BASE),
  folderName: z.string().trim().min(1).max(120).default(FEISHU_SYNC_DEFAULT_FOLDER_NAME),
  folderToken: z.string().trim().max(128).optional(),
  planQuotaGb: z.number().min(1).max(100_000).default(15),
  autoSync: z.boolean().default(true),
  autoSyncDebounceMs: z.number().int().min(1000).max(60_000).default(4000),
  autoRefreshToken: z.boolean().default(true),
  excludedExtensions: z
    .array(z.string().trim().min(1).max(32))
    .max(64)
    .default([])
    .transform((items) => normalizeSyncExcludedExtensions(items)),
  syncScopes: FeishuSyncScopesConfigSchema.default({
    core: true,
    chatSessions: true,
    vault: true,
    encryptedSecrets: true,
    kbSources: false
  })
});

export type FeishuSyncConfig = z.infer<typeof FeishuSyncConfigSchema>;

export const FeishuSyncConfigPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    appId: z.string().trim().max(128).optional(),
    appSecret: z.union([z.string().max(256), z.null()]).optional(),
    apiBaseUrl: z.string().trim().url().optional(),
    authBaseUrl: z.string().trim().url().optional(),
    folderName: z.string().trim().min(1).max(120).optional(),
    folderToken: z.union([z.string().trim().max(128), z.null()]).optional(),
    planQuotaGb: z.number().min(1).max(100_000).optional(),
    autoSync: z.boolean().optional(),
    autoSyncDebounceMs: z.number().int().min(1000).max(60_000).optional(),
    autoRefreshToken: z.boolean().optional(),
    excludedExtensions: z.array(z.string().trim().min(1).max(32)).max(64).optional(),
    syncScopes: FeishuSyncScopesConfigSchema.partial().optional()
  })
  .strict();

export type FeishuSyncConfigPatch = z.infer<typeof FeishuSyncConfigPatchSchema>;

export const RemoteFileRecordSchema = z.object({
  fileToken: z.string().min(1),
  name: z.string().min(1),
  sizeBytes: z.number().int().nonnegative().default(0),
  sha256: z.string().optional(),
  savedAt: z.string().optional(),
  modifiedTime: z.string().optional(),
  version: z.string().optional(),
  url: z.string().optional()
});

export type RemoteFileRecord = z.infer<typeof RemoteFileRecordSchema>;

export const FeishuTokenMetaSchema = z.object({
  authorizedAt: z.string().nullable().default(null),
  accessTokenExpiresAt: z.string().nullable().default(null),
  refreshTokenExpiresAt: z.string().nullable().default(null),
  lastRefreshedAt: z.string().nullable().default(null),
  lastRefreshSource: z.enum(['oauth', 'auto', 'manual', 'probe']).nullable().default(null),
  lastRefreshError: z.string().nullable().default(null),
  refreshCount: z.number().int().nonnegative().default(0),
  scopes: z.array(z.string()).default([])
});

export type FeishuTokenMeta = z.infer<typeof FeishuTokenMetaSchema>;

export const FeishuSyncConflictSchema = z.object({
  detectedAt: z.string(),
  reason: z.enum(['remote_ahead', 'remote_smaller', 'empty_local_guard', 'vault_diverged']),
  localSavedAt: z.string().nullable(),
  remoteSavedAt: z.string().nullable(),
  remoteDeviceId: z.string().optional(),
  message: z.string(),
  channels: z.array(z.string()).default([])
});

export type FeishuSyncConflict = z.infer<typeof FeishuSyncConflictSchema>;

export const FeishuStorageBreakdownSchema = z.object({
  manifestBytes: z.number().int().nonnegative().default(0),
  coreBytes: z.number().int().nonnegative().default(0),
  vaultBytes: z.number().int().nonnegative().default(0),
  billsBytes: z.number().int().nonnegative().default(0),
  secretsBytes: z.number().int().nonnegative().default(0),
  kbBytes: z.number().int().nonnegative().default(0),
  otherBytes: z.number().int().nonnegative().default(0)
});

export type FeishuStorageBreakdown = z.infer<typeof FeishuStorageBreakdownSchema>;

export const FeishuStorageFileItemSchema = z.object({
  name: z.string(),
  token: z.string(),
  category: z.enum(['manifest', 'core', 'vault', 'bills', 'secrets', 'kb', 'other']),
  sizeBytes: z.number().int().nonnegative(),
  modifiedTime: z.string().optional(),
  url: z.string().optional()
});

export type FeishuStorageFileItem = z.infer<typeof FeishuStorageFileItemSchema>;

export const FeishuLocalEstimateSchema = z.object({
  coreBytes: z.number().int().nonnegative().default(0),
  vaultBytes: z.number().int().nonnegative().default(0),
  billsBytes: z.number().int().nonnegative().default(0),
  secretsCount: z.number().int().nonnegative().default(0),
  kbRawBytes: z.number().int().nonnegative().default(0),
  kbFileCount: z.number().int().nonnegative().default(0),
  kbSqliteBytes: z.number().int().nonnegative().default(0),
  localMediaBytes: z.number().int().nonnegative().default(0),
  localMediaFileCount: z.number().int().nonnegative().default(0)
});

export type FeishuLocalEstimate = z.infer<typeof FeishuLocalEstimateSchema>;

export const FeishuStorageSummarySchema = z.object({
  folderToken: z.string().nullable().default(null),
  folderName: z.string().default(FEISHU_SYNC_DEFAULT_FOLDER_NAME),
  folderUrl: z.string().nullable().default(null),
  syncedBytes: z.number().int().nonnegative().default(0),
  syncedFileCount: z.number().int().nonnegative().default(0),
  planQuotaGb: z.number().min(1).default(15),
  planQuotaBytes: z.number().int().nonnegative().default(15 * 1024 * 1024 * 1024),
  singleFileLimitBytes: z
    .number()
    .int()
    .nonnegative()
    .default(FEISHU_UNVERIFIED_SINGLE_FILE_LIMIT_BYTES),
  maxSingleFileBytes: z.number().int().nonnegative().default(0),
  breakdown: FeishuStorageBreakdownSchema.default({}),
  localEstimate: FeishuLocalEstimateSchema.default({}),
  files: z.array(FeishuStorageFileItemSchema).default([]),
  measuredAt: z.string().nullable().default(null),
  quotaNote: z
    .string()
    .default(
      '飞书 OpenAPI 暂不提供全账号云盘总剩余空间查询接口，此处精确展示本工作台云端同步目录实际占用，并与所选飞书套餐参考上限对比。'
    )
});

export type FeishuStorageSummary = z.infer<typeof FeishuStorageSummarySchema>;

export const FeishuSyncRunStateSchema = z.enum([
  'idle',
  'syncing',
  'ok',
  'conflict',
  'token_expired',
  'error'
]);

export type FeishuSyncRunState = z.infer<typeof FeishuSyncRunStateSchema>;

export const FeishuSyncStateSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  deviceId: z.string().min(8),
  oauthUser: z
    .object({
      name: z.string().optional(),
      openId: z.string().optional(),
      avatarUrl: z.string().optional()
    })
    .optional(),
  tokenMeta: FeishuTokenMetaSchema.default({}),
  remoteFiles: z
    .object({
      manifest: RemoteFileRecordSchema.optional(),
      core: RemoteFileRecordSchema.optional(),
      vault: RemoteFileRecordSchema.optional(),
      bills: RemoteFileRecordSchema.optional(),
      secrets: RemoteFileRecordSchema.optional(),
      kbBundles: z.record(z.string(), RemoteFileRecordSchema).default({})
    })
    .default({ kbBundles: {} }),
  syncStatus: z
    .object({
      state: FeishuSyncRunStateSchema.default('idle'),
      dirtyAt: z.string().nullable().default(null),
      lastPushAt: z.string().nullable().default(null),
      lastPullAt: z.string().nullable().default(null),
      lastSyncAt: z.string().nullable().default(null),
      lastSeenCloudSavedAt: z.string().nullable().default(null),
      lastSecretsFingerprint: z.string().nullable().default(null),
      pendingEncryptedSecretsApply: z.boolean().default(false),
      lastError: z.string().nullable().default(null),
      lastSummary: z.string().nullable().default(null),
      conflict: FeishuSyncConflictSchema.nullable().default(null)
    })
    .default({}),
  storageSummary: FeishuStorageSummarySchema.default({})
});

export type FeishuSyncState = z.infer<typeof FeishuSyncStateSchema>;

export const SecretsSyncEncryptedEnvelopeSchema = z.object({
  format: z.literal(SECRETS_SYNC_ENVELOPE_FORMAT),
  version: z.literal(SECRETS_SYNC_ENVELOPE_VERSION),
  vaultId: z.string().min(8).max(128),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  connectorIds: z.array(z.string()).default([]),
  kdf: VaultKdfParamsSchema,
  cipher: VaultCipherParamsSchema,
  ciphertext: z.string().min(1)
});

export type SecretsSyncEncryptedEnvelope = z.infer<typeof SecretsSyncEncryptedEnvelopeSchema>;

export const SecretsSyncPlaintextPayloadSchema = z.object({
  schemaVersion: z.literal(1),
  updatedAt: z.string().min(1),
  connectors: z.record(z.string(), z.record(z.string(), z.string()))
});

export type SecretsSyncPlaintextPayload = z.infer<typeof SecretsSyncPlaintextPayloadSchema>;

export const FeishuCloudManifestSchema = z.object({
  schemaVersion: z.literal(1),
  savedAt: z.string().min(1),
  deviceId: z.string().min(1),
  workbenchVersion: z.string().default('2.0.0'),
  core: z
    .object({
      fileToken: z.string().min(1),
      fileName: z.string().min(1),
      sha256: z.string().min(1),
      sizeBytes: z.number().int().nonnegative(),
      savedAt: z.string().min(1),
      totalItemCount: z.number().int().nonnegative().default(0)
    })
    .optional(),
  vault: z
    .object({
      fileToken: z.string().min(1),
      fileName: z.string().min(1),
      sha256: z.string().min(1),
      sizeBytes: z.number().int().nonnegative(),
      vaultId: z.string().min(1),
      updatedAt: z.string().min(1)
    })
    .nullable()
    .optional(),
  bills: z
    .object({
      fileToken: z.string().min(1),
      fileName: z.string().min(1),
      sha256: z.string().min(1),
      sizeBytes: z.number().int().nonnegative(),
      vaultId: z.string().min(1),
      updatedAt: z.string().min(1)
    })
    .nullable()
    .optional(),
  secrets: z
    .object({
      fileToken: z.string().min(1),
      fileName: z.string().min(1),
      sha256: z.string().min(1),
      sizeBytes: z.number().int().nonnegative(),
      updatedAt: z.string().min(1),
      connectorIds: z.array(z.string()).default([])
    })
    .nullable()
    .optional(),
  kbBundles: z
    .record(
      z.string(),
      z.object({
        fileToken: z.string().min(1),
        fileName: z.string().min(1),
        sha256: z.string().min(1),
        sizeBytes: z.number().int().nonnegative(),
        rawBytes: z.number().int().nonnegative().default(0),
        fileCount: z.number().int().nonnegative().default(0),
        updatedAt: z.string().min(1)
      })
    )
    .default({})
});

export type FeishuCloudManifest = z.infer<typeof FeishuCloudManifestSchema>;

export type FeishuTokenHealthState =
  | 'unconfigured'
  | 'unauthorized'
  | 'valid'
  | 'expiring_soon'
  | 'access_expired_refreshable'
  | 'refresh_expired';

export interface FeishuTokenStatusView {
  state: FeishuTokenHealthState;
  hasAppSecret: boolean;
  appSecretPreview: string;
  hasAccessToken: boolean;
  accessTokenPreview: string | null;
  hasRefreshToken: boolean;
  refreshTokenPreview: string | null;
  authorizedAt: string | null;
  accessTokenExpiresAt: string | null;
  accessTokenRemainingSeconds: number | null;
  refreshTokenExpiresAt: string | null;
  refreshTokenRemainingSeconds: number | null;
  reauthCeilingAt: string | null;
  reauthRemainingDays: number | null;
  lastRefreshedAt: string | null;
  lastRefreshSource: FeishuTokenMeta['lastRefreshSource'];
  lastRefreshError: string | null;
  refreshCount: number;
  autoRefreshEnabled: boolean;
  nextAutoRefreshAt: string | null;
  scopes: string[];
}

export interface FeishuSyncStatusSnapshot {
  configured: boolean;
  authorized: boolean;
  inFlight: boolean;
  redirectUri: string;
  requiredScopes: string[];
  config: FeishuSyncConfig;
  oauthUser: FeishuSyncState['oauthUser'] | null;
  deviceId: string;
  token: FeishuTokenStatusView;
  sync: FeishuSyncState['syncStatus'] & {
    isDirty: boolean;
  };
  storage: FeishuStorageSummary;
  requestAccess?: {
    isLoopback: boolean;
    isLan: boolean;
  };
}

export interface FeishuSyncActionResult {
  ok: boolean;
  action: 'push' | 'pull' | 'sync' | 'refresh-token' | 'storage-refresh' | 'apply-secrets';
  statusCode: number;
  summary: string;
  uploadedChannels?: string[];
  appliedChannels?: string[];
  skippedChannels?: string[];
  secretsPendingUnlock?: boolean;
  kbReindexedDocs?: number;
  conflict?: FeishuSyncConflict | null;
  snapshot: FeishuSyncStatusSnapshot;
}

export type FeishuSyncErrorCode =
  | 'NOT_CONFIGURED'
  | 'NOT_AUTHORIZED'
  | 'TOKEN_EXPIRED'
  | 'OAUTH_STATE_INVALID'
  | 'OAUTH_EXCHANGE_FAILED'
  | 'CONFLICT'
  | 'VAULT_PASSWORD_REQUIRED'
  | 'INVALID_MASTER_PASSWORD'
  | 'FEISHU_API_ERROR'
  | 'RATE_LIMITED'
  | 'VALIDATION_ERROR';

export class FeishuSyncError extends Error {
  readonly code: FeishuSyncErrorCode;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: FeishuSyncErrorCode,
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'FeishuSyncError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}
