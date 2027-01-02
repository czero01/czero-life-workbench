import { z } from 'zod';
import {
  AccentTokenSchema,
  PluginAccessTierSchema,
  PluginCategorySchema,
  PluginWorkspaceKindSchema,
  safeIdSchema
} from '../schema/index.js';
import type { MemberEntitlementReasonCode } from '../member/types.js';

export const UPDATER_PROTOCOL_VERSION = 1 as const;
export const DEFAULT_UPDATE_API_BASE_URL = 'https://api.c-zero.site/workbench/v1';
export const CZERO_RESTART_EXIT_CODE = 75;

const SemverStringSchema = z
  .string()
  .trim()
  .regex(/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'Invalid semver string');

export const InstalledOfficialPluginReportSchema = z.object({
  id: safeIdSchema,
  version: z.string().trim().min(1).max(32),
  source: z.enum(['official', 'installed']),
  enabled: z.boolean()
});

export type InstalledOfficialPluginReport = z.infer<
  typeof InstalledOfficialPluginReportSchema
>;

export const UpdateCheckRequestSchema = z.object({
  protocolVersion: z.number().int().min(1).default(UPDATER_PROTOCOL_VERSION),
  telemetryEnabled: z.boolean(),
  instanceId: z.string().uuid().optional(),
  appVersion: SemverStringSchema,
  schemaVersion: z.string().trim().min(1).max(32),
  osPlatform: z.string().trim().min(1).max(32),
  osArch: z.string().trim().min(1).max(32),
  nodeVersion: z.string().trim().min(1).max(32),
  shellVersion: SemverStringSchema.optional(),
  installMode: z.enum(['zip', 'git', 'desktop']),
  officialPlugins: z.array(InstalledOfficialPluginReportSchema).max(64).default([])
});

export type UpdateCheckRequest = z.infer<typeof UpdateCheckRequestSchema>;

export const ReleaseNewBuiltinPluginSummarySchema = z.object({
  id: safeIdSchema,
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(240).default(''),
  icon: z.string().trim().max(32).optional()
});

export type ReleaseNewBuiltinPluginSummary = z.infer<
  typeof ReleaseNewBuiltinPluginSummarySchema
>;

export const RemoteReleaseManifestSchema = z.object({
  version: SemverStringSchema,
  title: z.string().trim().min(1).max(120),
  notesMd: z.string().max(20000).default(''),
  publishedAt: z.string().trim().min(1).max(64),
  minNodeVersion: SemverStringSchema.default('22.5.0'),
  minShellVersion: SemverStringSchema.optional(),
  schemaVersion: z.string().trim().min(1).max(32).default('2.0.0'),
  dependenciesHash: z.string().trim().min(8).max(128),
  fileSize: z.number().int().positive(),
  sha256: z.string().trim().regex(/^[a-f0-9]{64}$/i, 'Invalid sha256 hex'),
  signatureBase64: z.string().trim().min(16).max(512),
  downloadUrl: z.string().trim().max(2048).optional(),
  downloadPath: z.string().trim().max(1024).optional(),
  newBuiltinPlugins: z
    .array(ReleaseNewBuiltinPluginSummarySchema)
    .max(32)
    .default([])
});

export type RemoteReleaseManifest = z.infer<typeof RemoteReleaseManifestSchema>;

export const CatalogOfficialPluginSchema = z.object({
  id: safeIdSchema,
  name: z.string().trim().min(1).max(60),
  version: SemverStringSchema,
  minWorkbenchVersion: SemverStringSchema.default('0.1.0'),
  icon: z.string().trim().min(1).max(32).default('module'),
  accentToken: AccentTokenSchema.default('indigo'),
  category: PluginCategorySchema.default('official'),
  pluginKind: z.enum(['official', 'member']).default('official'),
  accessTier: PluginAccessTierSchema.default('free'),
  isObfuscated: z.boolean().default(false),
  workspaceKind: PluginWorkspaceKindSchema.default('molds'),
  description: z.string().trim().min(1).max(300),
  changelogMd: z.string().max(8000).default(''),
  author: z.string().trim().max(80).default('C-Zero Official'),
  publishedAt: z.string().trim().min(1).max(64),
  fileSize: z.number().int().positive(),
  sha256: z.string().trim().regex(/^[a-f0-9]{64}$/i, 'Invalid sha256 hex'),
  signatureBase64: z.string().trim().min(16).max(512),
  downloadUrl: z.string().trim().max(2048).optional(),
  downloadPath: z.string().trim().max(1024).optional()
});

export type CatalogOfficialPlugin = z.infer<typeof CatalogOfficialPluginSchema>;

export const RemoteAnnouncementSchema = z.object({
  id: z.string().trim().min(1).max(80),
  level: z.enum(['info', 'recommend', 'warning']).default('info'),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(600),
  actionLabel: z.string().trim().max(40).optional(),
  actionUrl: z.string().trim().max(1024).optional(),
  minVersion: SemverStringSchema.optional(),
  maxVersion: SemverStringSchema.optional(),
  updatedAt: z.string().trim().min(1).max(64)
});

export type RemoteAnnouncement = z.infer<typeof RemoteAnnouncementSchema>;

export const AddonManifestEntrySchema = z.object({
  version: SemverStringSchema.default('1.0.0'),
  fileSize: z.number().int().positive(),
  sha256: z.string().trim().regex(/^[a-f0-9]{64}$/i, 'Invalid sha256 hex'),
  downloadUrl: z.string().trim().max(2048).optional(),
  downloadPath: z.string().trim().max(1024).optional()
});

export type AddonManifestEntry = z.infer<typeof AddonManifestEntrySchema>;

export const UpdateCheckResponseSchema = z.object({
  ok: z.literal(true),
  checkedAt: z.string(),
  latestRelease: RemoteReleaseManifestSchema.nullable().default(null),
  officialPlugins: z.array(CatalogOfficialPluginSchema).max(200).default([]),
  memberPlugins: z.array(CatalogOfficialPluginSchema).max(200).default([]),
  addons: z.record(z.string(), AddonManifestEntrySchema).optional().default({}),
  announcement: RemoteAnnouncementSchema.nullable().default(null)
});

export type UpdateCheckResponse = z.infer<typeof UpdateCheckResponseSchema>;

export const UpdateOutcomeReportSchema = z.object({
  protocolVersion: z.number().int().min(1).default(UPDATER_PROTOCOL_VERSION),
  telemetryEnabled: z.boolean(),
  instanceId: z.string().uuid().optional(),
  event: z.enum([
    'release_applied',
    'release_rolled_back',
    'plugin_installed',
    'plugin_updated'
  ]),
  fromVersion: z.string().trim().max(32).optional(),
  toVersion: z.string().trim().min(1).max(32),
  pluginId: safeIdSchema.optional(),
  osPlatform: z.string().trim().max(32).optional(),
  errorCode: z.string().trim().max(64).optional()
});

export type UpdateOutcomeReport = z.infer<typeof UpdateOutcomeReportSchema>;

export const LastUpdateRecordSchema = z.object({
  fromVersion: z.string(),
  toVersion: z.string(),
  appliedAt: z.string(),
  status: z.enum(['applied', 'rolled_back']),
  backupDir: z.string().nullable().default(null),
  newPluginIds: z.array(safeIdSchema).default([]),
  linkedAgentsRequiringMcpReconnect: z.array(z.string().trim().min(1).max(64)).default([]),
  acknowledged: z.boolean().default(false),
  message: z.string().optional()
});

export type LastUpdateRecord = z.infer<typeof LastUpdateRecordSchema>;

export const StagedReleaseRecordSchema = z.object({
  version: SemverStringSchema,
  title: z.string().trim().min(1).max(120),
  notesMd: z.string().max(20000).default(''),
  publishedAt: z.string().trim().min(1).max(64).default(''),
  minNodeVersion: SemverStringSchema.default('22.5.0'),
  minShellVersion: SemverStringSchema.optional(),
  schemaVersion: z.string().trim().min(1).max(32).default('2.0.0'),
  dependenciesHash: z.string().trim().min(8).max(128),
  fileSize: z.number().int().positive(),
  sha256: z.string().trim().regex(/^[a-f0-9]{64}$/i, 'Invalid sha256 hex'),
  signatureBase64: z.string().trim().min(16).max(512),
  /** Relative archive path inside `my-space/.runtime/` (e.g. `staged-releases/0.1.3/bundle.tar.gz`) */
  stagedArchiveRelPath: z.string().trim().min(1).max(240),
  stagedAt: z.string()
});

export type StagedReleaseRecord = z.infer<typeof StagedReleaseRecordSchema>;

export const ManagedGitOverlaySchema = z.object({
  version: SemverStringSchema,
  recordedAt: z.string(),
  fileHashes: z.record(z.string(), z.string())
});

export type ManagedGitOverlay = z.infer<typeof ManagedGitOverlaySchema>;

export const UpdaterRuntimeStateSchema = z
  .object({
    schemaVersion: z.literal('1.0.0').default('1.0.0'),
    instanceId: z.string().uuid(),
    telemetryEnabled: z.boolean().default(true),
    autoUpdateEnabled: z.boolean().default(true),
    /** True once the user explicitly toggled auto-update in Settings; distinguishes user opt-out from legacy v0.1.0-v0.1.2 default `false` */
    autoUpdateUserConfigured: z.boolean().default(false),
    dismissedReleaseVersion: z.string().nullable().default(null),
    dismissedAnnouncementId: z.string().nullable().default(null),
    seenBuiltinPluginIds: z.array(safeIdSchema).default([]),
    lastCheckedAt: z.string().nullable().default(null),
    lastCheckError: z.string().nullable().default(null),
    lastCheckCache: UpdateCheckResponseSchema.nullable().default(null),
    stagedRelease: StagedReleaseRecordSchema.nullable().default(null),
    managedGitOverlay: ManagedGitOverlaySchema.nullable().default(null),
    lastUpdateRecord: LastUpdateRecordSchema.nullable().default(null),
    updatedAt: z.string()
  })
  .passthrough();

export type UpdaterRuntimeState = z.infer<typeof UpdaterRuntimeStateSchema>;

export interface StagedReleaseSummary {
  version: string;
  title: string;
  notesMd: string;
  fileSize: number;
  sha256: string;
  stagedAt: string;
}

export interface CatalogOfficialPluginStatus extends CatalogOfficialPlugin {
  installState: 'not-installed' | 'installed' | 'update-available' | 'builtin';
  installedVersion: string | null;
  compatibleWithWorkbench: boolean;
  incompatibilityReason?: string;
}

export interface CatalogMemberPluginStatus extends CatalogOfficialPluginStatus {
  entitled: boolean;
  readOnly: boolean;
  entitlementReasonCode: MemberEntitlementReasonCode;
  entitlementMessage: string;
}

export interface GitWorktreeProtectionStatus {
  isGitRepo: boolean;
  blocked: boolean;
  dirtyFiles: string[];
  reason?: string;
}

export interface UpdaterStatusSnapshot {
  currentVersion: string;
  /** Human-visible version (automatically appends `-dev` on next patch when local Git is ahead of the release tag) */
  displayVersion?: string;
  isLocalDevBuild?: boolean;
  devVersionHint?: string | null;
  schemaVersion: string;
  nodeVersion: string;
  osPlatform: string;
  osArch: string;
  installMode: 'zip' | 'git' | 'desktop';
  shellVersion?: string | null;
  desktopSlotMode?: boolean;
  pendingSlotVersion?: string | null;
  availableAddons?: Record<string, AddonManifestEntry>;
  apiBaseUrl: string;
  telemetryEnabled: boolean;
  autoUpdateEnabled: boolean;
  /** Masked short preview of local anonymous UUID (e.g. "a3f9c2d1-...-89b0") */
  instanceIdPreview: string;
  /** Exact transparent payload sent during update checks so users can audit every field */
  telemetryPayloadPreview: UpdateCheckRequest;
  updateAvailable: boolean;
  updateCompatible: boolean;
  updateBlockedReason: string | null;
  gitProtection: GitWorktreeProtectionStatus;
  latestRelease: RemoteReleaseManifest | null;
  /** Non-null when a newer release bundle has already been silently downloaded, signature-verified, and staged locally */
  stagedRelease: StagedReleaseSummary | null;
  dismissedReleaseVersion: string | null;
  announcement: RemoteAnnouncement | null;
  dismissedAnnouncementId: string | null;
  catalogPlugins: CatalogOfficialPluginStatus[];
  memberCatalogPlugins?: CatalogMemberPluginStatus[];
  pluginUpdatesCount: number;
  unseenNewBuiltinPlugins: Array<{
    id: string;
    name: string;
    description: string;
    enabled: boolean;
  }>;
  lastCheckedAt: string | null;
  lastCheckError: string | null;
  lastUpdateRecord: LastUpdateRecord | null;
  inFlight: {
    checking: boolean;
    stagingRelease: boolean;
    applyingRelease: boolean;
    installingPluginId: string | null;
    stage: string | null;
  };
}
