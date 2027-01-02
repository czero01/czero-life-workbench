import { z } from 'zod';
import { BentoCardPlacementSchema } from './layout.js';
import {
  AccentTokenSchema,
  safeIdSchema,
  safePackIconAssetSchema
} from './ids.js';
import {
  CrossPackLinkSchema,
  PackAestheticSchema,
  type PackAiWritePrompt,
  PackAiWritePromptSchema,
  PackCardDefSchema,
  type PackManifest,
  PackManifestSchema,
  type PackQuickPrompt,
  PackQuickPromptSchema,
  inferCustomPackAccent,
  normalizeCustomPackManifest
} from './pack.js';
import { resolvePackIconId } from './pack-icons.js';
import { SUPPORTED_MOLD_SCHEMA } from './version.js';

export const PLUGIN_SCHEMA_VERSION = '2.0.0' as const;
export const SUPPORTED_PLUGIN_SCHEMA_VERSIONS = ['1.0.0', '2.0.0'] as const;

/**
 * Reserved workbench shell cabin & internal state filenames that cannot be used as a plugin ID.
 * Built-in functional boards (`core-focus`, `core-inbox`) are now official plugins
 * under `plugins/<id>/plugin.json`, so their IDs are naturally protected by official plugin precedence.
 */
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
  'state',
  'registry'
]);

/**
 * Reserved prefixes exclusively owned by official built-in (`core-*`), official
 * free cloud catalog (`official-*`), and paid/trial member (`member-*`) plugins.
 * User/Agent custom plugins cannot use these prefixes so future platform boards
 * never collide with existing user data in `my-space/`.
 */
export const RESERVED_OFFICIAL_PLUGIN_PREFIXES = ['core-', 'official-'] as const;
export const RESERVED_MEMBER_PLUGIN_PREFIX = 'member-' as const;
export const RESERVED_PLATFORM_PLUGIN_PREFIXES = ['core-', 'official-', 'member-'] as const;

export function isReservedOfficialPluginPrefix(id: string): boolean {
  const normalized = id.trim().toLowerCase();
  return RESERVED_OFFICIAL_PLUGIN_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export function isMemberPluginId(id: string): boolean {
  const normalized = id.trim().toLowerCase();
  return normalized.startsWith(RESERVED_MEMBER_PLUGIN_PREFIX) && normalized.length > RESERVED_MEMBER_PLUGIN_PREFIX.length;
}

export function isReservedCatalogPluginPrefix(id: string): boolean {
  const normalized = id.trim().toLowerCase();
  return RESERVED_PLATFORM_PLUGIN_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export const PLUGIN_ACCESS_TIERS = ['free', 'trial_or_paid', 'paid_only'] as const;
export const PluginAccessTierSchema = z.enum(PLUGIN_ACCESS_TIERS);
export type PluginAccessTier = z.infer<typeof PluginAccessTierSchema>;

export const PLUGIN_CATEGORIES = ['core', 'official', 'member', 'custom', 'plugin'] as const;
export const PluginCategorySchema = z.enum(PLUGIN_CATEGORIES);
export type PluginCategory = z.infer<typeof PluginCategorySchema>;

export const PLUGIN_WORKSPACE_KINDS = [
  'remote-url',
  'local-bundle',
  'builtin',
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
  'workbench:read',
  'media:write:self',
  'media:read',
  'events:consume',
  'notifications:send'
] as const;
export const PluginPermissionSchema = z.enum(PLUGIN_PERMISSIONS);
export type PluginPermission = z.infer<typeof PluginPermissionSchema>;

const KNOWN_PLUGIN_PERMISSION_SET = new Set<string>(PLUGIN_PERMISSIONS);

export function isKnownPluginPermission(value: string): value is PluginPermission {
  return KNOWN_PLUGIN_PERMISSION_SET.has(value);
}

/**
 * Forward-compatible permission schema used when loading `plugin.json` from disk.
 * Preserves unknown future permission identifiers (e.g. synced from a newer workbench)
 * without failing manifest load, while runtime authorization remains strictly fail-closed
 * for unrecognized capabilities.
 */
export const PluginManifestPermissionSchema = z
  .string()
  .trim()
  .regex(
    /^[a-z][a-z0-9:._-]{1,63}$/,
    'Permission identifier must be a lowercase capability token (e.g. "kb:read", "media:write:self")'
  );
export type PluginManifestPermission = PluginPermission | (string & {});

export const PLUGIN_MEDIA_REF_PREFIX = 'media://' as const;

/**
 * Canonical namespaced dataType for cross-plugin DataBus contracts
 * (e.g. "media.video", "social.douyin.video", "video.analysis", "web.clip").
 */
export const pluginDataTypeSchema = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/,
    'dataType must be a lowercase namespaced identifier (e.g. "media.video", "video.analysis")'
  );

/**
 * Consumer subscription pattern: either an exact dataType ("media.video")
 * or a safe namespace prefix wildcard ("media.*").
 */
export const pluginDataTypePatternSchema = z
  .string()
  .trim()
  .regex(
    /^[a-z0-9](?:[a-z0-9._-]{0,60}[a-z0-9])?(?:\.\*)?$/,
    'dataType pattern must be a lowercase dataType (e.g. "media.video") or namespace wildcard (e.g. "media.*")'
  );

export function matchesPluginDataType(pattern: string, dataType: string): boolean {
  const normPattern = pattern.trim().toLowerCase();
  const normType = dataType.trim().toLowerCase();
  if (!normPattern || !normType) return false;
  if (normPattern.endsWith('.*')) {
    const prefix = normPattern.slice(0, -1); // keep trailing "."
    return normType.startsWith(prefix) && normType.length > prefix.length;
  }
  return normPattern === normType;
}

export interface ParsedPluginMediaRef {
  pluginId: string;
  assetId: string;
  normalized: string;
}

export function parsePluginMediaRef(raw: string): ParsedPluginMediaRef | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith(PLUGIN_MEDIA_REF_PREFIX)) return null;
  const rest = trimmed.slice(PLUGIN_MEDIA_REF_PREFIX.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx <= 0 || slashIdx !== rest.lastIndexOf('/')) return null;
  const pluginId = rest.slice(0, slashIdx);
  const assetId = rest.slice(slashIdx + 1);
  if (!safeIdSchema.safeParse(pluginId).success) return null;
  if (!safeIdSchema.safeParse(assetId).success) return null;
  return {
    pluginId,
    assetId,
    normalized: `${PLUGIN_MEDIA_REF_PREFIX}${pluginId}/${assetId}`
  };
}

export function isValidPluginMediaRef(raw: string): boolean {
  return parsePluginMediaRef(raw) !== null;
}

export function isSafePluginWebhookPath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return !trimmed.includes('\0') && !trimmed.includes('\\');
  }
  return isHttpOrHttpsUrl(trimmed);
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]';
}

/**
 * Resolves a consumer plugin's webhook target safely with strict SSRF protection:
 * - Relative "/path": resolved against the plugin's own remote-url workspace origin.
 * - Absolute http(s) URL: permitted ONLY for loopback hosts OR exact same origin
 *   as the plugin's declared remote-url workspace.
 */
export function resolvePluginWebhookTargetUrl(
  webhookPath: string | undefined,
  workspace: PluginWorkspaceConfig | null | undefined
): string | null {
  const trimmed = webhookPath?.trim();
  if (!trimmed || !isSafePluginWebhookPath(trimmed)) {
    return null;
  }

  let workspaceOrigin: string | null = null;
  if (workspace?.kind === 'remote-url' && workspace.url) {
    try {
      workspaceOrigin = new URL(workspace.url).origin;
    } catch {
      workspaceOrigin = null;
    }
  }

  if (trimmed.startsWith('/')) {
    if (!workspace || workspace.kind !== 'remote-url' || !workspace.url || !workspaceOrigin) {
      return null;
    }
    try {
      const resolved = new URL(trimmed, workspace.url);
      if (resolved.origin !== workspaceOrigin) {
        return null;
      }
      return resolved.toString();
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (isLoopbackHost(parsed.hostname)) {
      return parsed.toString();
    }
    if (workspaceOrigin && parsed.origin === workspaceOrigin) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export const PLUGIN_DATA_BUS_DELIVERY_MODES = ['pull', 'webhook', 'both'] as const;
export const PluginDataBusDeliveryModeSchema = z.enum(PLUGIN_DATA_BUS_DELIVERY_MODES);
export type PluginDataBusDeliveryMode = z.infer<typeof PluginDataBusDeliveryModeSchema>;

/**
 * Forward-compatible delivery mode schema for `plugin.json` reads:
 * unknown future delivery modes (e.g. "agent-task") pass through without
 * breaking plugin loading while pull delivery remains operational.
 */
export const PluginDataBusDeliveryModeManifestSchema = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9_-]{0,31}$/, 'delivery mode must be a lowercase identifier')
  .default('pull');

export const PluginDataBusProduceSchema = z
  .object({
    dataType: pluginDataTypeSchema,
    description: z.string().trim().max(200).optional(),
    includesMedia: z.boolean().default(false)
  })
  .passthrough();

export type PluginDataBusProduce = z.infer<typeof PluginDataBusProduceSchema>;

export const PluginDataBusConsumeSchema = z
  .object({
    dataTypes: z.array(pluginDataTypePatternSchema).min(1).max(32),
    fromPlugins: z.array(safeIdSchema).max(32).optional(),
    delivery: PluginDataBusDeliveryModeManifestSchema,
    webhookPath: z
      .string()
      .trim()
      .refine((v) => isSafePluginWebhookPath(v), 'webhookPath must be a /path or http(s) URL')
      .optional(),
    includeMedia: z.boolean().default(false)
  })
  .passthrough();

export type PluginDataBusConsume = z.infer<typeof PluginDataBusConsumeSchema>;

/**
 * Versioned, additive-only cross-plugin DataBus contract slot (`slots.dataBus`).
 * Decouples producers and consumers through canonical dataTypes, durable event cursors,
 * and local-only media references without exposing internal plumbing to end users.
 */
export const PluginDataBusSlotSchema = z
  .object({
    version: z.number().int().min(1).default(1),
    produces: z.array(PluginDataBusProduceSchema).max(32).default([]),
    consumes: z.array(PluginDataBusConsumeSchema).max(16).default([])
  })
  .passthrough();

export type PluginDataBusSlot = z.infer<typeof PluginDataBusSlotSchema>;

export const PLUGIN_SETTING_FIELD_TYPES = [
  'text',
  'number',
  'boolean',
  'select',
  'url'
] as const;
export const PluginSettingFieldTypeSchema = z.enum(PLUGIN_SETTING_FIELD_TYPES);
export type PluginSettingFieldType = z.infer<typeof PluginSettingFieldTypeSchema>;

/**
 * Declarative non-secret configuration schema for plugins.
 * Secret/password fields are strictly prohibited here; tokens and credentials
 * stay physically isolated inside `my-space/.secrets/` and `my-space/.vault/`.
 */
export const PluginSettingFieldSchema = z.object({
  key: z
    .string()
    .regex(
      /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/,
      'Setting key must start with a letter and contain only letters, digits, "_" or "-"'
    ),
  label: z.string().trim().min(1).max(80),
  type: PluginSettingFieldTypeSchema,
  description: z.string().trim().max(240).optional(),
  defaultValue: z.union([z.string(), z.number(), z.boolean()]).optional(),
  options: z
    .array(
      z.object({
        value: z.string().trim().min(1).max(120),
        label: z.string().trim().min(1).max(120)
      })
    )
    .max(32)
    .optional()
});

export type PluginSettingField = z.infer<typeof PluginSettingFieldSchema>;

export const PluginSettingValueSchema = z.union([
  z.string().max(2000),
  z.number(),
  z.boolean(),
  z.null()
]);
export type PluginSettingValue = z.infer<typeof PluginSettingValueSchema>;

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

export const PLUGIN_RESTART_SCRIPT_EXTENSIONS = ['.mjs', '.js', '.sh', '.command'] as const;

export function isSafeRestartScriptRelativePath(raw: string): boolean {
  if (!isSafeBundleRelativePath(raw)) return false;
  const lower = raw.trim().toLowerCase();
  return PLUGIN_RESTART_SCRIPT_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function isLoopbackWorkspaceUrl(raw?: string | null): boolean {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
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
    builtinKey: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'builtinKey must be lowercase letters, digits, or "-"')
      .optional(),
    useProxy: z.boolean().default(false),
    offlineHint: z.string().trim().max(300).optional(),
    startCommandHint: z.string().trim().max(240).optional(),
    restartScript: z.string().trim().max(240).optional(),
    autoStart: z.boolean().optional(),
    defaultPort: z.number().int().min(1).max(65535).optional(),
    openExternalLabel: z.string().trim().max(60).optional(),
    allowPopups: z.boolean().default(true),
    allowForms: z.boolean().default(true),
    allowDownloads: z.boolean().default(true)
  })
  .passthrough()
  .superRefine((ws, ctx) => {
    if (ws.restartScript) {
      if (ws.kind !== 'remote-url') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['restartScript'],
          message: 'restartScript is only supported for "remote-url" workspaces.'
        });
      } else if (!isSafeRestartScriptRelativePath(ws.restartScript)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['restartScript'],
          message:
            'restartScript must be a safe relative path inside the plugin directory ending with .mjs, .js, .sh, or .command.'
        });
      }
    }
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
    } else if (ws.kind === 'builtin') {
      if (!ws.builtinKey) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['builtinKey'],
          message:
            'Workspace kind "builtin" requires a valid builtinKey (e.g. "obsidian-notes").'
        });
      }
    }
  });

export type PluginWorkspaceConfig = z.infer<typeof PluginWorkspaceConfigSchema>;

export const PluginKbSlotConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    defaultSourceType: z.string().trim().min(1).max(64).default('plugin-note'),
    defaultTags: z.array(z.string().trim().min(1).max(40)).max(20).default([])
  })
  .passthrough();

export type PluginKbSlotConfig = z.infer<typeof PluginKbSlotConfigSchema>;

export const PluginQuickPromptSchema = PackQuickPromptSchema;
export type PluginQuickPrompt = PackQuickPrompt;

export const PluginAiWritePromptSchema = PackAiWritePromptSchema;
export type PluginAiWritePrompt = PackAiWritePrompt;

const RawPluginSlotsSchema = z
  .object({
    nav: PluginNavSlotSchema.default('pack'),
    navLabel: z.string().trim().min(1).max(24).optional(),
    navOrder: z.number().int().min(0).max(999).default(100),
    workspace: PluginWorkspaceConfigSchema.optional(),
    bentoCards: z.array(PackCardDefSchema).max(12).default([]),
    kb: PluginKbSlotConfigSchema.optional(),
    dataBus: PluginDataBusSlotSchema.optional(),
    settingsSchema: z.array(PluginSettingFieldSchema).max(24).default([]),
    quickPrompts: z.array(PluginQuickPromptSchema).max(6).default([]),
    aiWritePrompts: z.array(PluginAiWritePromptSchema).max(6).optional()
  })
  .passthrough();

export const PluginSlotsSchema = z.preprocess((raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.bentoCards === undefined && Array.isArray(obj.cards)) {
    const { cards, ...rest } = obj;
    return { ...rest, bentoCards: cards };
  }
  return raw;
}, RawPluginSlotsSchema);

export type PluginSlots = z.infer<typeof RawPluginSlotsSchema>;

const RawPluginManifestSchema = z
  .object({
    schemaVersion: z.string().default(PLUGIN_SCHEMA_VERSION),
    id: safeIdSchema,
    name: z.string().trim().min(1).max(50),
    version: z.string().trim().min(1).max(32).default('1.0.0'),
    minWorkbenchVersion: z
      .string()
      .trim()
      .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'minWorkbenchVersion must be semver (e.g. 2.0.0)')
      .optional(),
    category: PluginCategorySchema.optional(),
    accessTier: PluginAccessTierSchema.optional(),
    isObfuscated: z.boolean().optional(),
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
    connectorRefs: z.array(safeIdSchema).max(16).default([]),
    slots: PluginSlotsSchema,
    permissions: z
      .array(PluginManifestPermissionSchema)
      .default(['cards:write:self', 'kb:write:self'])
  })
  .passthrough()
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

    const seenSettingKeys = new Set<string>();
    for (let i = 0; i < manifest.slots.settingsSchema.length; i += 1) {
      const field = manifest.slots.settingsSchema[i];
      if (seenSettingKeys.has(field.key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['slots', 'settingsSchema', i, 'key'],
          message: `Duplicate settingsSchema key "${field.key}" in plugin "${manifest.id}".`
        });
      }
      seenSettingKeys.add(field.key);
    }

    const seenQuickPromptIds = new Set<string>();
    for (let i = 0; i < manifest.slots.quickPrompts.length; i += 1) {
      const qp = manifest.slots.quickPrompts[i];
      if (seenQuickPromptIds.has(qp.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['slots', 'quickPrompts', i, 'id'],
          message: `Duplicate quickPrompt id "${qp.id}" in plugin "${manifest.id}".`
        });
      }
      seenQuickPromptIds.add(qp.id);
    }

    const aiWritePrompts = manifest.slots.aiWritePrompts ?? [];
    const seenAiWritePromptIds = new Set<string>();
    for (let i = 0; i < aiWritePrompts.length; i += 1) {
      const wp = aiWritePrompts[i];
      if (seenAiWritePromptIds.has(wp.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['slots', 'aiWritePrompts', i, 'id'],
          message: `Duplicate aiWritePrompt id "${wp.id}" in plugin "${manifest.id}".`
        });
      }
      seenAiWritePromptIds.add(wp.id);
    }
  });

export const PluginManifestSchema = z.preprocess((raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw;
  }
  const obj = { ...(raw as Record<string, unknown>) };
  if (obj.crossPackLinks === undefined && Array.isArray(obj.synergyLinks)) {
    obj.crossPackLinks = obj.synergyLinks;
    delete obj.synergyLinks;
  }
  if (Array.isArray(obj.cards)) {
    const existingSlots =
      obj.slots && typeof obj.slots === 'object' && !Array.isArray(obj.slots)
        ? { ...(obj.slots as Record<string, unknown>) }
        : {};
    if (existingSlots.bentoCards === undefined && existingSlots.cards === undefined) {
      existingSlots.bentoCards = obj.cards;
    }
    obj.slots = existingSlots;
    delete obj.cards;
  }
  if (obj.slots === undefined) {
    obj.slots = {};
  }
  return obj;
}, RawPluginManifestSchema);

export type PluginManifest = z.infer<typeof RawPluginManifestSchema>;

export const PluginIngestStatsSchema = z.object({
  cardsUpdated: z.number().int().min(0).default(0),
  kbAdded: z.number().int().min(0).default(0),
  kbUpdated: z.number().int().min(0).default(0),
  kbSkipped: z.number().int().min(0).default(0)
});

export type PluginIngestStats = z.infer<typeof PluginIngestStatsSchema>;

export const PluginStateOverrideSchema = z
  .object({
    enabled: z.boolean().default(true),
    savedBentoCards: z.array(BentoCardPlacementSchema).optional(),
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
    autoStartOverride: z.boolean().optional(),
    settings: z.record(z.string(), PluginSettingValueSchema).optional(),
    lastIngestAt: z.string().optional(),
    lastIngestStats: PluginIngestStatsSchema.optional(),
    updatedAt: z.string().optional()
  })
  .passthrough();

export type PluginStateOverride = z.infer<typeof PluginStateOverrideSchema>;

/**
 * Canonical v2 runtime state file (`my-space/plugins/state.json`).
 * Physically separated from `plugin.json` manifests so upgrading any plugin
 * directory or manifest never overwrites user toggle states, slot overrides, or settings.
 */
export const PluginStatesFileSchema = z
  .object({
    schemaVersion: z.string().default(PLUGIN_SCHEMA_VERSION),
    states: z.record(safeIdSchema, PluginStateOverrideSchema).default({}),
    updatedAt: z.string().optional()
  })
  .passthrough();

export type PluginStatesFile = z.infer<typeof PluginStatesFileSchema>;

/**
 * Legacy v1 combined registry (`my-space/plugins/registry.json`), retained for
 * automatic lossless migration and backward-compatible reads.
 */
export const PluginRegistryFileSchema = z.object({
  schemaVersion: z.string().default(PLUGIN_SCHEMA_VERSION),
  registered: z.record(safeIdSchema, PluginManifestSchema).default({}),
  states: z.record(safeIdSchema, PluginStateOverrideSchema).default({}),
  updatedAt: z.string().optional()
});

export type PluginRegistryFile = z.infer<typeof PluginRegistryFileSchema>;

export interface PluginLoadIssue {
  id?: string;
  source: PluginSource;
  code: 'INVALID_MANIFEST' | 'UNREADABLE_MANIFEST' | 'ID_MISMATCH' | 'ID_CONFLICT'
    | 'BUILTIN_RESTRICTED' | 'INVALID_STATE' | 'INVALID_REGISTRY' | 'INVALID_LEGACY_PACK'
    | 'BUS_CURSOR_UNREADABLE' | 'KERNEL_TOO_OLD' | 'MISSING_MANIFEST';
  fields?: string[];
}

export interface PluginHealthResult {
  ok: boolean;
  pluginId: string;
  online: boolean;
  kind: PluginWorkspaceKind;
  targetUrl?: string;
  statusCode?: number;
  /** For loopback remote-url plugins: true when TCP probe confirms nobody is listening on the target port */
  portIdle?: boolean;
  /** Target TCP port parsed from the loopback remote-url workspace */
  port?: number;
  latencyMs: number;
  checkedAt: string;
  message: string;
}

export interface PluginRestartResult {
  ok: boolean;
  pluginId: string;
  restartedAt: string;
  durationMs: number;
  message: string;
  health: PluginHealthResult;
}

export type PluginWakeAction = 'already-online' | 'started' | 'skipped-port-occupied';

export interface PluginWakeResult {
  ok: boolean;
  pluginId: string;
  action: PluginWakeAction;
  woken: boolean;
  portIdle: boolean;
  port?: number;
  checkedAt: string;
  durationMs: number;
  message: string;
  health: PluginHealthResult;
}

export interface ResolvedPlugin {
  workbenchVersion?: string;
  busDiagnostics?: {
    lastSeq: number;
    lastAckedSeq: number;
    lastWebhookStatus?: number;
    webhookFailed: boolean;
  };
  id: string;
  source: PluginSource;
  category: PluginCategory;
  enabled: boolean;
  manifest: PluginManifest;
  effectiveNav: PluginNavSlot;
  effectiveNavLabel: string;
  effectiveWorkspace: PluginWorkspaceConfig | null;
  /** Resolved iframe src (either remote URL, proxy URL, or local-bundle assets URL) */
  workspaceSrc: string | null;
  /** Direct external URL for "open in new tab" when kind === 'remote-url' */
  externalUrl: string | null;
  /** True when a loopback remote-url plugin has an existing safe local restartScript inside its directory */
  canRestartService?: boolean;
  /** True when opening this plugin may automatically launch its local service once if offline and port is idle */
  canAutoStartService?: boolean;
  /** Relative ingest API path */
  ingestEndpoint: string;
  /** Relative health check API path */
  healthEndpoint: string;
  hasIngestToken: boolean;
  ingestTokenPreview?: string;
  lastIngestAt?: string;
  lastIngestStats?: PluginIngestStats;
  settings?: Record<string, PluginSettingValue>;
  /** Number of bento cards configured by this plugin */
  cardCount: number;
  /** True when user/Agent created this plugin in `my-space/plugins/` and can edit/delete it */
  editable: boolean;
}

export function resolvePluginCategory(
  manifest: PluginManifest,
  source: PluginSource
): PluginCategory {
  if (isMemberPluginId(manifest.id) || manifest.category === 'member') {
    return 'member';
  }
  if (manifest.category) {
    return manifest.category;
  }
  const wsKind = manifest.slots.workspace?.kind;
  if (wsKind === 'remote-url' || wsKind === 'local-bundle') {
    return 'plugin';
  }
  if (source === 'official') {
    return 'official';
  }
  if (source === 'installed') {
    return 'plugin';
  }
  return 'custom';
}

export function resolvePluginAccessTier(manifest: Pick<PluginManifest, 'id' | 'accessTier'>): PluginAccessTier {
  if (isMemberPluginId(manifest.id)) {
    if (manifest.accessTier === 'trial_or_paid' || manifest.accessTier === 'paid_only') {
      return manifest.accessTier;
    }
    return 'paid_only';
  }
  return 'free';
}

export function pluginToPackSource(
  manifest: PluginManifest,
  source: PluginSource
): 'core' | 'official' | 'member' | 'installed' | 'custom' | 'plugin' {
  const category = resolvePluginCategory(manifest, source);
  if (category === 'core') {
    return 'core';
  }
  if (category === 'member') {
    return 'member';
  }
  if (category === 'plugin') {
    return 'plugin';
  }
  if (source === 'official') {
    return 'official';
  }
  if (source === 'installed') {
    return 'installed';
  }
  return 'custom';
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
  if (!workspace || workspace.kind === 'molds' || workspace.kind === 'builtin') {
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

export function hasDedicatedPluginWorkspace(plugin: ResolvedPlugin | null | undefined): boolean {
  if (!plugin?.effectiveWorkspace) return false;
  const kind = plugin.effectiveWorkspace.kind;
  if (kind === 'builtin') {
    return Boolean(plugin.effectiveWorkspace.builtinKey);
  }
  if (kind === 'remote-url' || kind === 'local-bundle') {
    return Boolean(plugin.workspaceSrc);
  }
  return false;
}

export const CORE_VAULT_PLUGIN_ID = 'core-vault' as const;
export const LOCAL_VAULT_BUILTIN_KEY = 'local-vault' as const;
export const CORE_LEDGER_PLUGIN_ID = 'core-ledger' as const;
export const LOCAL_LEDGER_BUILTIN_KEY = 'local-ledger' as const;

export function isLocalVaultPlugin(
  input: Pick<PluginManifest, 'id' | 'slots'> | ResolvedPlugin | null | undefined
): boolean {
  if (!input) return false;
  if (input.id === CORE_VAULT_PLUGIN_ID) return true;
  const ws = 'effectiveWorkspace' in input ? input.effectiveWorkspace : input.slots?.workspace;
  return ws?.kind === 'builtin' && ws?.builtinKey === LOCAL_VAULT_BUILTIN_KEY;
}

export function isLocalLedgerPlugin(
  input: Pick<PluginManifest, 'id' | 'slots'> | ResolvedPlugin | null | undefined
): boolean {
  if (!input) return false;
  if (input.id === CORE_LEDGER_PLUGIN_ID) return true;
  const ws = 'effectiveWorkspace' in input ? input.effectiveWorkspace : input.slots?.workspace;
  return ws?.kind === 'builtin' && ws?.builtinKey === LOCAL_LEDGER_BUILTIN_KEY;
}

export function isEncryptedLocalPlugin(
  input: Pick<PluginManifest, 'id' | 'slots'> | ResolvedPlugin | null | undefined
): boolean {
  return isLocalVaultPlugin(input) || isLocalLedgerPlugin(input);
}

export function supportsPluginIngest(
  input: Pick<PluginManifest, 'id' | 'slots' | 'permissions'> | ResolvedPlugin | null | undefined
): boolean {
  if (!input || isEncryptedLocalPlugin(input)) return false;
  const manifest = 'manifest' in input ? input.manifest : input;
  const perms = manifest.permissions ?? [];
  const hasCardsOrKb =
    manifest.slots.bentoCards.length > 0 || manifest.slots.kb?.enabled !== false;
  return perms.length > 0 && hasCardsOrKb;
}

export interface PluginConsumeMatchResult {
  allowed: boolean;
  includeMedia: boolean;
  matchingRules: PluginDataBusConsume[];
}

/**
 * Evaluates whether a consumer plugin's `slots.dataBus.consumes` matches an event or document
 * produced by `sourcePluginId` with `dataType`. Self-consumption is always suppressed to prevent loops.
 */
export function matchPluginDataBusConsume(
  manifest: PluginManifest,
  sourcePluginId: string,
  dataType: string
): PluginConsumeMatchResult {
  if (sourcePluginId === manifest.id) {
    return { allowed: false, includeMedia: false, matchingRules: [] };
  }
  const consumes = manifest.slots.dataBus?.consumes;
  if (!consumes || consumes.length === 0) {
    return { allowed: false, includeMedia: false, matchingRules: [] };
  }

  const matchingRules: PluginDataBusConsume[] = [];
  let includeMedia = false;

  for (const rule of consumes) {
    if (
      rule.fromPlugins &&
      rule.fromPlugins.length > 0 &&
      !rule.fromPlugins.includes(sourcePluginId)
    ) {
      continue;
    }
    const typeMatched = rule.dataTypes.some((pattern) =>
      matchesPluginDataType(pattern, dataType)
    );
    if (!typeMatched) {
      continue;
    }
    matchingRules.push(rule);
    if (rule.includeMedia) {
      includeMedia = true;
    }
  }

  return {
    allowed: matchingRules.length > 0,
    includeMedia,
    matchingRules
  };
}

/**
 * Zero-trust scoped KB read authorization for plugin tokens:
 * - Self documents (`doc.connectorId === manifest.id`): allowed with `kb:read`, `kb:write:self`, or `events:consume`.
 * - Cross-plugin / connector documents: requires `kb:read` or `events:consume`, AND must match either
 *   a declared `slots.dataBus.consumes` rule or `connectorRefs`. Never exposes unrelated private sources.
 */
export function canPluginReadKbDoc(
  manifest: PluginManifest,
  doc: { connectorId: string; sourceType: string }
): boolean {
  const perms = new Set(manifest.permissions);
  if (doc.connectorId === manifest.id) {
    return perms.has('kb:read') || perms.has('kb:write:self') || perms.has('events:consume');
  }
  if (!perms.has('kb:read') && !perms.has('events:consume')) {
    return false;
  }
  if (manifest.connectorRefs.includes(doc.connectorId)) {
    return true;
  }
  return matchPluginDataBusConsume(manifest, doc.connectorId, doc.sourceType).allowed;
}

/**
 * Zero-trust scoped local media read authorization for plugin tokens:
 * - Self assets: allowed with `media:write:self` or `media:read`.
 * - Cross-plugin assets: requires `media:read` AND a declared `slots.dataBus.consumes` rule
 *   with `includeMedia: true` matching the producer & dataType.
 */
export function canPluginReadMediaAsset(
  manifest: PluginManifest,
  asset: { pluginId: string; dataType?: string }
): boolean {
  const perms = new Set(manifest.permissions);
  if (asset.pluginId === manifest.id) {
    return perms.has('media:write:self') || perms.has('media:read');
  }
  if (!perms.has('media:read')) {
    return false;
  }
  const consumes = manifest.slots.dataBus?.consumes;
  if (!consumes || consumes.length === 0) {
    return false;
  }
  for (const rule of consumes) {
    if (!rule.includeMedia) continue;
    if (
      rule.fromPlugins &&
      rule.fromPlugins.length > 0 &&
      !rule.fromPlugins.includes(asset.pluginId)
    ) {
      continue;
    }
    if (asset.dataType) {
      if (rule.dataTypes.some((pattern) => matchesPluginDataType(pattern, asset.dataType!))) {
        return true;
      }
    } else if (rule.fromPlugins && rule.fromPlugins.includes(asset.pluginId)) {
      // Untagged cross-plugin assets require explicit producer allowlist
      return true;
    }
  }
  return false;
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

  const category = resolvePluginCategory(manifest, source);

  // Official core & official board plugins preserve their exact authored card definitions
  if (category === 'core' || category === 'official') {
    return PackManifestSchema.parse({
      schemaVersion: SUPPORTED_MOLD_SCHEMA,
      id: manifest.id,
      name: manifest.name,
      category,
      icon: manifest.icon,
      ...(manifest.iconAsset ? { iconAsset: manifest.iconAsset } : {}),
      accentToken: manifest.accentToken,
      description: manifest.description,
      ...(manifest.aesthetic ? { aesthetic: manifest.aesthetic } : {}),
      crossPackLinks: manifest.crossPackLinks,
      connectorRefs: manifest.connectorRefs,
      quickPrompts: manifest.slots.quickPrompts,
      ...(manifest.slots.aiWritePrompts && manifest.slots.aiWritePrompts.length > 0
        ? { aiWritePrompts: manifest.slots.aiWritePrompts }
        : {}),
      cards: manifest.slots.bentoCards
    });
  }

  const defaultBadge =
    category === 'member'
      ? '会员插件'
      : manifest.slots.workspace?.kind === 'remote-url'
        ? '外部服务'
        : manifest.slots.workspace?.kind === 'local-bundle'
          ? '本地扩展包'
          : category === 'custom'
            ? '定制模块'
            : '扩展板块';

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
    category,
    icon: normalizedIcon,
    ...(manifest.iconAsset ? { iconAsset: manifest.iconAsset } : {}),
    accentToken,
    description: manifest.description,
    aesthetic: {
      ...(manifest.aesthetic ?? {}),
      badgeLabel: manifest.aesthetic?.badgeLabel?.trim() || defaultBadge
    },
    crossPackLinks: manifest.crossPackLinks,
    connectorRefs: manifest.connectorRefs,
    quickPrompts: manifest.slots.quickPrompts,
    ...(manifest.slots.aiWritePrompts && manifest.slots.aiWritePrompts.length > 0
      ? { aiWritePrompts: manifest.slots.aiWritePrompts }
      : {}),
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
    category
  });
}

/**
 * Losslessly upgrades a legacy PackManifest (`packs/*` or `my-space/custom-packs/*.json`)
 * into a canonical v2.0.0 PluginManifest.
 */
export function packManifestToPluginManifest(
  pack: PackManifest,
  options?: {
    navOrder?: number;
    version?: string;
    connectorRefs?: string[];
  }
): PluginManifest {
  const defaultOrder =
    pack.id === 'core-focus'
      ? 1
      : pack.id === 'core-inbox'
        ? 2
        : pack.category === 'core'
          ? 10
          : pack.category === 'official'
            ? 40
            : 100;

  return PluginManifestSchema.parse({
    schemaVersion: PLUGIN_SCHEMA_VERSION,
    id: pack.id,
    name: pack.name,
    version: options?.version ?? '2.0.0',
    category: pack.category,
    icon: pack.icon,
    ...(pack.iconAsset ? { iconAsset: pack.iconAsset } : {}),
    accentToken: pack.accentToken,
    description: pack.description,
    ...(pack.aesthetic ? { aesthetic: pack.aesthetic } : {}),
    crossPackLinks: pack.crossPackLinks,
    connectorRefs: options?.connectorRefs ?? pack.connectorRefs ?? [],
    slots: {
      nav: 'pack',
      navOrder: options?.navOrder ?? defaultOrder,
      workspace: {
        kind: 'molds',
        useProxy: false,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      },
      bentoCards: pack.cards,
      kb: {
        enabled: true,
        defaultSourceType: `${pack.id}-note`,
        defaultTags: [pack.name]
      },
      settingsSchema: [],
      quickPrompts: pack.quickPrompts ?? [],
      ...(pack.aiWritePrompts && pack.aiWritePrompts.length > 0
        ? { aiWritePrompts: pack.aiWritePrompts }
        : {})
    },
    permissions: ['cards:write:self', 'kb:write:self']
  });
}
