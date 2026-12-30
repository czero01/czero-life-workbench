import { z } from 'zod';
import {
  AccentTokenSchema,
  safeIdSchema,
  safePackIconAssetSchema
} from './ids.js';
import {
  CrossPackLinkSchema,
  PackAestheticSchema,
  PackCardDefSchema,
  type PackManifest,
  PackManifestSchema,
  inferCustomPackAccent,
  normalizeCustomPackManifest
} from './pack.js';
import { resolvePackIconId } from './pack-icons.js';
import { SUPPORTED_MOLD_SCHEMA } from './version.js';

export const PLUGIN_SCHEMA_VERSION = '1.0.0' as const;

export const RESERVED_PLUGIN_IDS = new Set<string>([
  'desk',
  'connectors',
  'knowledge',
  'vault',
  'autopilot',
  'plugins',
  'installed',
  'settings',
  'jarvis',
  'onboarding',
  'tour',
  'core-focus',
  'core-inbox',
  'core-jarvis',
  'core-review',
  'pack-chef',
  'pack-finance',
  'pack-fitness',
  'pack-learning',
  'pack-pet',
  'pack-travel'
]);

export const PLUGIN_WORKSPACE_KINDS = [
  'remote-url',
  'local-bundle',
  'molds'
] as const;
export const PluginWorkspaceKindSchema = z.enum(PLUGIN_WORKSPACE_KINDS);
export type PluginWorkspaceKind = z.infer<typeof PluginWorkspaceKindSchema>;

export const PLUGIN_NAV_SLOTS = ['primary', 'pack', 'hidden'] as const;
export const PluginNavSlotSchema = z.enum(PLUGIN_NAV_SLOTS);
export type PluginNavSlot = z.infer<typeof PluginNavSlotSchema>;

export const PLUGIN_SOURCES = ['official', 'installed', 'registered'] as const;
export const PluginSourceSchema = z.enum(PLUGIN_SOURCES);
export type PluginSource = z.infer<typeof PluginSourceSchema>;

export const PLUGIN_PERMISSIONS = [
  'cards:write:self',
  'kb:write:self',
  'kb:read',
  'workbench:read'
] as const;
export const PluginPermissionSchema = z.enum(PLUGIN_PERMISSIONS);
export type PluginPermission = z.infer<typeof PluginPermissionSchema>;

export function isHttpOrHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSafeBundleRelativePath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 240) return false;
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  ) {
    return false;
  }
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.startsWith('.')) {
      return false;
    }
  }
  return true;
}

export function isSafeHealthUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return !trimmed.includes('\0') && !trimmed.includes('\\');
  }
  return isHttpOrHttpsUrl(trimmed);
}

export const PluginWorkspaceConfigSchema = z
  .object({
    kind: PluginWorkspaceKindSchema,
    url: z.string().trim().max(1024).optional(),
    healthUrl: z.string().trim().max(512).optional(),
    bundleEntry: z.string().trim().max(240).optional(),
    useProxy: z.boolean().default(false),
    offlineHint: z.string().trim().max(300).optional(),
    openExternalLabel: z.string().trim().max(60).optional(),
    allowPopups: z.boolean().default(true),
    allowForms: z.boolean().default(true),
    allowDownloads: z.boolean().default(true)
  })
  .superRefine((ws, ctx) => {
    if (ws.kind === 'remote-url') {
      if (!ws.url || !isHttpOrHttpsUrl(ws.url)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['url'],
          message:
            'Workspace kind "remote-url" requires a valid http:// or https:// url.'
        });
      }
      if (ws.healthUrl && !isSafeHealthUrl(ws.healthUrl)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['healthUrl'],
          message:
            'healthUrl must be an http:// or https:// URL, or a relative path starting with "/".'
        });
      }
    } else if (ws.kind === 'local-bundle') {
      const entry = ws.bundleEntry ?? 'web/index.html';
      if (!isSafeBundleRelativePath(entry)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['bundleEntry'],
          message:
            'Workspace kind "local-bundle" requires a safe relative bundleEntry path (e.g. "web/index.html").'
        });
      }
    }
  });

export type PluginWorkspaceConfig = z.infer<typeof PluginWorkspaceConfigSchema>;

export const PluginKbSlotConfigSchema = z.object({
  enabled: z.boolean().default(true),
  defaultSourceType: z.string().trim().min(1).max(64).default('plugin-note'),
  defaultTags: z.array(z.string().trim().min(1).max(40)).max(20).default([])
});

export type PluginKbSlotConfig = z.infer<typeof PluginKbSlotConfigSchema>;

export const PluginSlotsSchema = z.object({
  nav: PluginNavSlotSchema.default('pack'),
  navLabel: z.string().trim().min(1).max(24).optional(),
  navOrder: z.number().int().min(0).max(999).default(100),
  workspace: PluginWorkspaceConfigSchema.optional(),
  bentoCards: z.array(PackCardDefSchema).max(12).default([]),
  kb: PluginKbSlotConfigSchema.optional()
});

export type PluginSlots = z.infer<typeof PluginSlotsSchema>;

export const PluginManifestSchema = z
  .object({
    schemaVersion: z.string().default(PLUGIN_SCHEMA_VERSION),
    id: safeIdSchema,
    name: z.string().trim().min(1).max(50),
    version: z.string().trim().min(1).max(32).default('1.0.0'),
    icon: z.string().trim().min(1).max(32).default('module'),
    iconAsset: safePackIconAssetSchema.optional(),
    accentToken: AccentTokenSchema.default('indigo'),
    description: z.string().trim().min(1).max(240),
    author: z.string().trim().max(80).optional(),
    homepage: z
      .string()
      .trim()
      .refine((v) => isHttpOrHttpsUrl(v), 'homepage must be an http:// or https:// URL')
      .optional(),
    aesthetic: PackAestheticSchema.optional(),
    crossPackLinks: z.array(CrossPackLinkSchema).default([]),
    slots: PluginSlotsSchema,
    permissions: z
      .array(PluginPermissionSchema)
      .default(['cards:write:self', 'kb:write:self'])
  })
  .superRefine((manifest, ctx) => {
    const seenCardIds = new Set<string>();
    const seenDataFiles = new Set<string>();
    for (let i = 0; i < manifest.slots.bentoCards.length; i += 1) {
      const card = manifest.slots.bentoCards[i];
      if (seenCardIds.has(card.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['slots', 'bentoCards', i, 'id'],
          message: `Duplicate bentoCard id "${card.id}" in plugin "${manifest.id}".`
        });
      }
      seenCardIds.add(card.id);
      if (seenDataFiles.has(card.dataFile)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['slots', 'bentoCards', i, 'dataFile'],
          message: `Duplicate dataFile "${card.dataFile}" in plugin "${manifest.id}".`
        });
      }
      seenDataFiles.add(card.dataFile);
    }
  });

export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export const PluginIngestStatsSchema = z.object({
  cardsUpdated: z.number().int().min(0).default(0),
  kbAdded: z.number().int().min(0).default(0),
  kbUpdated: z.number().int().min(0).default(0),
  kbSkipped: z.number().int().min(0).default(0)
});

export type PluginIngestStats = z.infer<typeof PluginIngestStatsSchema>;

export const PluginStateOverrideSchema = z.object({
  enabled: z.boolean().default(true),
  navOverride: PluginNavSlotSchema.optional(),
  navLabelOverride: z.string().trim().min(1).max(24).optional(),
  urlOverride: z
    .string()
    .trim()
    .refine((v) => isHttpOrHttpsUrl(v), 'urlOverride must be http:// or https://')
    .optional(),
  healthUrlOverride: z
    .string()
    .trim()
    .refine((v) => isSafeHealthUrl(v), 'healthUrlOverride must be http(s) URL or /path')
    .optional(),
  useProxyOverride: z.boolean().optional(),
  lastIngestAt: z.string().optional(),
  lastIngestStats: PluginIngestStatsSchema.optional(),
  updatedAt: z.string().optional()
});

export type PluginStateOverride = z.infer<typeof PluginStateOverrideSchema>;

export const PluginRegistryFileSchema = z.object({
  schemaVersion: z.string().default(PLUGIN_SCHEMA_VERSION),
  registered: z.record(safeIdSchema, PluginManifestSchema).default({}),
  states: z.record(safeIdSchema, PluginStateOverrideSchema).default({}),
  updatedAt: z.string().optional()
});

export type PluginRegistryFile = z.infer<typeof PluginRegistryFileSchema>;

export interface PluginHealthResult {
  ok: boolean;
  pluginId: string;
  online: boolean;
  kind: PluginWorkspaceKind;
  targetUrl?: string;
  statusCode?: number;
  latencyMs: number;
  checkedAt: string;
  message: string;
}

export interface ResolvedPlugin {
  id: string;
  source: PluginSource;
  enabled: boolean;
  manifest: PluginManifest;
  effectiveNav: PluginNavSlot;
  effectiveNavLabel: string;
  effectiveWorkspace: PluginWorkspaceConfig | null;
  /** Resolved iframe src (either remote URL, proxy URL, or local-bundle assets URL) */
  workspaceSrc: string | null;
  /** Direct external URL for "open in new tab" when kind === 'remote-url' */
  externalUrl: string | null;
  /** Relative ingest API path */
  ingestEndpoint: string;
  /** Relative health check API path */
  healthEndpoint: string;
  hasIngestToken: boolean;
  ingestTokenPreview?: string;
  lastIngestAt?: string;
  lastIngestStats?: PluginIngestStats;
  /** Number of bento cards configured by this plugin */
  cardCount: number;
  /** True when user registered this plugin via UI/API and can edit/delete its full manifest */
  editable: boolean;
}

export function resolvePluginHealthTargetUrl(
  workspace: PluginWorkspaceConfig | null | undefined
): string | null {
  if (!workspace || workspace.kind !== 'remote-url' || !workspace.url) {
    return null;
  }
  const health = workspace.healthUrl?.trim();
  if (!health) {
    return workspace.url;
  }
  if (health.startsWith('/')) {
    try {
      return new URL(health, workspace.url).toString();
    } catch {
      return workspace.url;
    }
  }
  return health;
}

export function resolvePluginWorkspaceSrc(
  pluginId: string,
  workspace: PluginWorkspaceConfig | null | undefined
): string | null {
  if (!workspace || workspace.kind === 'molds') {
    return null;
  }
  if (workspace.kind === 'local-bundle') {
    const entry = (workspace.bundleEntry ?? 'web/index.html').replace(/^\/+/, '');
    return `/api/plugins/${encodeURIComponent(pluginId)}/assets/${entry}`;
  }
  if (workspace.kind === 'remote-url' && workspace.url) {
    if (workspace.useProxy) {
      return `/api/plugins/${encodeURIComponent(pluginId)}/proxy/`;
    }
    return workspace.url;
  }
  return null;
}

/**
 * Projects a plugin manifest with 1+ bentoCards into a standard PackManifest
 * so BentoGrid, DeepCabinDrawer, MCP context, and card upsert work seamlessly.
 */
export function pluginToPackManifest(
  manifest: PluginManifest,
  source: PluginSource
): PackManifest | null {
  if (manifest.slots.bentoCards.length === 0) {
    return null;
  }
  const defaultBadge =
    manifest.slots.workspace?.kind === 'remote-url'
      ? '外部插件'
      : manifest.slots.workspace?.kind === 'local-bundle'
        ? '本地插件'
        : source === 'official'
          ? '官方插件'
          : '扩展插件';

  const normalizedIcon = resolvePackIconId({
    icon: manifest.icon,
    packId: manifest.id,
    name: manifest.name,
    description: manifest.description
  });

  const accentToken =
    manifest.accentToken ||
    inferCustomPackAccent(manifest.id, manifest.name, manifest.description);

  const explicitSizes = new Set<string>(manifest.slots.bentoCards.map((c) => c.id));
  const explicitHomeFeatured = new Map<string, boolean>(
    manifest.slots.bentoCards.map((c) => [c.id, c.homeFeatured])
  );

  const rawPack: PackManifest = PackManifestSchema.parse({
    schemaVersion: SUPPORTED_MOLD_SCHEMA,
    id: manifest.id,
    name: manifest.name,
    category: 'plugin',
    icon: normalizedIcon,
    ...(manifest.iconAsset ? { iconAsset: manifest.iconAsset } : {}),
    accentToken,
    description: manifest.description,
    aesthetic: {
      ...(manifest.aesthetic ?? {}),
      badgeLabel: manifest.aesthetic?.badgeLabel?.trim() || defaultBadge
    },
    crossPackLinks: manifest.crossPackLinks,
    cards: manifest.slots.bentoCards
  });

  const normalized = normalizeCustomPackManifest(rawPack, {
    explicitSizes,
    explicitHomeFeatured,
    explicitAccent: true,
    autoPlaceOnBento: true
  });

  return PackManifestSchema.parse({
    ...normalized,
    category: 'plugin'
  });
}
