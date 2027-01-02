import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ZodError, z } from 'zod';
import {
  ConnectorNotFoundError,
  ConnectorValidationError
} from '../connectors/index.js';
import { KbValidationError } from '../kb/index.js';
import { PluginPermissionSchema, SecurityError, SpaceOperationError } from '../schema/index.js';
import { type McpVersionDriftInfo, toMcpRuntimeNotice } from './contract.js';
import {
  type McpStoreContext,
  configureConnectorNonSecret,
  createCustomPack,
  discoverLocalSources,
  getCatalogInfo,
  getConnectorStatus,
  getContextRuntimeInfo,
  getKnowledgeBaseDoc,
  getWorkbenchContext,
  manageLayout,
  searchKnowledgeBase,
  syncConnectorData,
  upsertCardData
} from './store.js';

export const WORKBENCH_TOOL_NAMES = [
  'workbench_get_context',
  'workbench_upsert_data',
  'workbench_manage_layout',
  'workbench_create_custom_pack',
  'workbench_list_catalog',
  'kb_search',
  'kb_get_doc',
  'connector_status',
  'connector_sync',
  'connector_discover',
  'connector_configure'
] as const;

export interface StructuredToolErrorPayload {
  code: string;
  message: string;
  issues?: unknown;
  correctionHint: string;
  versionDrift?: McpVersionDriftInfo;
}

export function formatToolSuccess(
  data: unknown,
  versionDrift?: McpVersionDriftInfo
): CallToolResult {
  let output: unknown = data;
  if (
    versionDrift &&
    data !== null &&
    typeof data === 'object' &&
    !Array.isArray(data)
  ) {
    output = {
      ...(data as Record<string, unknown>),
      _mcpNotice: toMcpRuntimeNotice(versionDrift)
    };
  }
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(output, null, 2)
      }
    ]
  };
}

export function formatToolError(
  err: unknown,
  versionDrift?: McpVersionDriftInfo
): CallToolResult {
  let payload: StructuredToolErrorPayload;

  if (err instanceof SpaceOperationError) {
    payload = {
      code: err.code,
      message: err.message,
      ...(err.issues !== undefined ? { issues: err.issues } : {}),
      correctionHint:
        err.correctionHint ??
        'Review the error message and call workbench_list_catalog to inspect valid IDs and mold schemas.'
    };
  } else if (err instanceof KbValidationError) {
    payload = {
      code: 'VALIDATION_ERROR',
      message: err.message,
      ...(err.issues !== undefined ? { issues: err.issues } : {}),
      correctionHint:
        'Check KB query/doc parameters (valid safeId connectorIds, ISO/YYYY-MM-DD dates, and chunkRange).'
    };
  } else if (err instanceof ConnectorNotFoundError) {
    payload = {
      code: 'UNKNOWN_CONNECTOR',
      message: err.message,
      correctionHint:
        'Call connector_status() or workbench_list_catalog({ section: "connectors" }) to list available connector IDs.'
    };
  } else if (err instanceof ConnectorValidationError) {
    payload = {
      code: 'VALIDATION_ERROR',
      message: err.message,
      correctionHint:
        'Inspect connector configuration and parameters via connector_status, then retry.'
    };
  } else if (err instanceof SecurityError) {
    payload = {
      code: 'SECURITY_ERROR',
      message: err.message,
      correctionHint:
        'Use safe lowercase-hyphen IDs and relative filenames without "..", "/", "\\", or leading dots.'
    };
  } else if (err instanceof ZodError) {
    payload = {
      code: 'VALIDATION_ERROR',
      message: err.message,
      issues: err.issues,
      correctionHint: 'Fix the reported schema validation issues and retry.'
    };
  } else {
    payload = {
      code: 'INTERNAL_ERROR',
      message: err instanceof Error ? err.message : String(err),
      correctionHint: 'Inspect arguments and workbench state, then retry.'
    };
  }

  if (versionDrift) {
    payload.versionDrift = versionDrift;
    payload.correctionHint = `[内核版本漂移提醒] ${versionDrift.message}\n${payload.correctionHint}`;
  }

  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2)
      }
    ]
  };
}

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false
} as const;

const WRITE_NON_DESTRUCTIVE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: false
} as const;

const ACCENT_TOKEN_ENUM = z.enum([
  'coral',
  'sage',
  'amber',
  'indigo',
  'plum',
  'teal',
  'slate'
]);

const CARD_SIZE_ENUM = z.enum(['1x1', '2x1', '2x2']);

const MOLD_ID_ENUM = z.enum([
  'checklist-card',
  'heatmap-streak',
  'progress-ring',
  'recipe-steps',
  'metric-trend',
  'gallery-shelf',
  'countdown-alert',
  'markdown-note'
]);

function getActiveDrift(context: McpStoreContext): McpVersionDriftInfo | undefined {
  return getContextRuntimeInfo(context).versionDrift;
}

export function registerWorkbenchTools(
  server: McpServer,
  context: McpStoreContext
): void {
  server.registerTool(
    'workbench_get_context',
    {
      title: 'Get Workbench Context',
      description:
        'Read profile, layout, active theme, all enabled boards/packs and plugins (including external plugins and full card payload data by default), kbStats, connectorHealthSummary, and mcpRuntime without mutating disk.',
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: z
        .object({
          includeCards: z
            .boolean()
            .optional()
            .describe(
              'boolean (default true) - Include full card payload data in addition to compact summaries.'
            ),
          packIds: z
            .array(z.string())
            .optional()
            .describe('string[] - Optional subset of pack/plugin IDs (safeId) to inspect.'),
          pluginIds: z
            .array(z.string())
            .optional()
            .describe('string[] - Optional alias for packIds.')
        })
        .passthrough()
    },
    async (args) => {
      const drift = getActiveDrift(context);
      try {
        const result = await getWorkbenchContext(context, args);
        return formatToolSuccess(result, drift);
      } catch (err) {
        return formatToolError(err, drift);
      }
    }
  );

  server.registerTool(
    'workbench_upsert_data',
    {
      title: 'Upsert Workbench Card Data',
      description:
        'Validate and atomically update a card data file in my-space/data/<packId>/<dataFile>. Supports replace, merge, append (checklist/heatmap/metric/gallery/countdown/markdown), and toggle (checklist-card only).',
      annotations: WRITE_NON_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: z
        .object({
          packId: z
            .string()
            .optional()
            .describe('string (required unless pluginId is provided, safeId) - Target pack/plugin ID.'),
          pluginId: z
            .string()
            .optional()
            .describe('string (optional alias for packId, safeId) - Target plugin ID.'),
          cardId: z
            .string()
            .describe('string (required, safeId) - Target card ID inside the pack.'),
          operation: z
            .enum(['replace', 'append', 'merge', 'toggle'])
            .optional()
            .describe('"replace" | "append" | "merge" | "toggle" (default "replace").'),
          payload: z
            .unknown()
            .describe(
              'object (required) - Mold-conformant payload, partial merge object, append delta, or toggle { itemId, checked? }.'
            )
        })
        .passthrough()
    },
    async (args) => {
      const drift = getActiveDrift(context);
      try {
        const result = await upsertCardData(context, args);
        return formatToolSuccess(result, drift);
      } catch (err) {
        return formatToolError(err, drift);
      }
    }
  );

  server.registerTool(
    'workbench_manage_layout',
    {
      title: 'Manage Workbench Layout & Profile',
      description:
        'Switch activeTheme or colorMode, enable/disable packs (seeding defaults), reorder or resize bentoCards, or patch profile/crossPackConstraints.',
      annotations: WRITE_NON_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: z
        .object({
          activeTheme: z
            .string()
            .optional()
            .describe('string (safeId) - Theme ID from themes/ or themes/installed/.'),
          colorMode: z
            .enum(['light', 'dark', 'system'])
            .optional()
            .describe('"light" | "dark" | "system".'),
          enabledPacks: z
            .array(z.string())
            .optional()
            .describe('string[] - Full replacement list of enabled pack IDs. Use [] to disable all card plugins.'),
          enablePacks: z
            .array(z.string())
            .optional()
            .describe('string[] (safeIds) - Pack/plugin IDs to enable.'),
          disablePacks: z
            .array(z.string())
            .optional()
            .describe('string[] (safeIds) - Pack/plugin IDs to disable.'),
          seedMode: z
            .enum(['empty', 'defaults'])
            .optional()
            .describe('"empty" | "defaults" - Optional seed strategy when enabling packs.'),
          bentoCards: z
            .array(
              z
                .object({
                  packId: z.string().optional(),
                  pluginId: z.string().optional(),
                  cardId: z.string(),
                  size: CARD_SIZE_ENUM.optional(),
                  order: z.number(),
                  hidden: z.boolean().optional()
                })
                .passthrough()
            )
            .optional()
            .describe('Array<{ packId, cardId, size?, order, hidden? }> - Full bento home card layout.'),
          updateCard: z
            .object({
              packId: z.string().optional(),
              pluginId: z.string().optional(),
              cardId: z.string(),
              size: CARD_SIZE_ENUM.optional(),
              order: z.number().optional(),
              hidden: z.boolean().optional()
            })
            .passthrough()
            .optional()
            .describe('{ packId, cardId, size?, order?, hidden? } - Update or add a single bento card.'),
          packOverrides: z
            .record(
              z
                .object({
                  customTitle: z.string().optional(),
                  accentOverride: ACCENT_TOKEN_ENUM.optional()
                })
                .passthrough()
            )
            .optional()
            .describe('Record<packId, { customTitle?, accentOverride? }> - Per-pack display overrides.'),
          profilePatch: z
            .object({
              nickname: z.string().optional(),
              greeting: z.string().optional(),
              todayInsight: z.string().optional(),
              bio: z.string().optional(),
              lifeTags: z.array(z.string()).optional(),
              crossPackConstraints: z.record(z.unknown()).optional(),
              onboarding: z.record(z.unknown()).optional(),
              agentPreferences: z.record(z.unknown()).optional()
            })
            .passthrough()
            .optional()
            .describe(
              '{ nickname?, greeting?, todayInsight?, bio?, lifeTags?, crossPackConstraints?, onboarding?, agentPreferences? } - Update user profile.'
            )
        })
        .passthrough()
    },
    async (args) => {
      const drift = getActiveDrift(context);
      try {
        const result = await manageLayout(context, args);
        return formatToolSuccess(result, drift);
      } catch (err) {
        return formatToolError(err, drift);
      }
    }
  );

  server.registerTool(
    'workbench_create_custom_pack',
    {
      title: 'Create or Register Workbench Board Plugin',
      description:
        'Validate and register a unified v2 board plugin in my-space/plugins/<id>/plugin.json. Supports pure mold-card boards (workspace.kind="molds") AND external web service / webhook push plugins (slots.workspace.kind="remote-url", slots.kb, slots.nav, slots.settingsSchema, connectorRefs), using curated semantic icon IDs (or optional style-matched iconAsset raster in my-space/assets/pack-icons/) and balanced Bento placement.',
      annotations: WRITE_NON_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: z
        .object({
          id: z
            .string()
            .describe('string (required, safeId) - Must not collide with core/official/installed pack IDs.'),
          name: z
            .string()
            .describe('string (required, 1..50 chars) - Display name.'),
          icon: z
            .string()
            .optional()
            .describe(
              'string (1..32 chars, default "module") - Curated semantic icon ID from moduleDesignSpec.iconSystem (e.g. "photography", "coffee", "music", "reading", "coding", "design", "gaming", "cycling", "fitness", "gardening", "cooking", "travel", "finance", "pets", "writing", "cinema", "study", "wellness", "craft", "analytics", "calendar", "collection", "vault", "podcast", or fallback "module").'
            ),
          iconAsset: z
            .string()
            .optional()
            .describe(
              'string (optional) - Validated raster filename (.webp/.png/.jpg) already saved under my-space/assets/pack-icons/<packId>.webp continuing the C-Zero matte-clay visual style. Falls back gracefully to curated icon if omitted.'
            ),
          accentToken: ACCENT_TOKEN_ENUM.optional().describe(
            '"coral" | "sage" | "amber" | "indigo" | "plum" | "teal" | "slate" (auto-inferred semantically if omitted).'
          ),
          description: z
            .string()
            .describe('string (required, 1..240 chars) - Pack description.'),
          aesthetic: z
            .object({
              style: z
                .enum(['editorial', 'atelier', 'minimal', 'ledger', 'studio'])
                .optional(),
              headerSubtitle: z.string().optional(),
              badgeLabel: z.string().optional(),
              layoutPreset: z
                .enum(['balanced', 'hero-first', 'compact-grid'])
                .optional()
            })
            .passthrough()
            .optional()
            .describe(
              '{ style?: "editorial" | "atelier" | "minimal" | "ledger" | "studio", headerSubtitle?: string, badgeLabel?: string, layoutPreset?: "balanced" | "hero-first" | "compact-grid" } - Unified module aesthetic metadata.'
            ),
          crossPackLinks: z
            .array(
              z
                .object({
                  targetPackId: z.string(),
                  relation: z.string()
                })
                .passthrough()
            )
            .optional()
            .describe('Array<{ targetPackId, relation }> - Optional cross-plugin synergy links.'),
          connectorRefs: z
            .array(z.string())
            .optional()
            .describe('string[] (safeIds) - Optional KB connector IDs this plugin collaborates with.'),
          slots: z
            .object({
              nav: z.enum(['pack', 'primary', 'hidden']).optional(),
              navLabel: z.string().optional(),
              navOrder: z.number().optional(),
              workspace: z
                .object({
                  kind: z.enum(['molds', 'remote-url']),
                  url: z.string().optional(),
                  healthUrl: z.string().optional(),
                  useProxy: z.boolean().optional(),
                  autoStart: z.boolean().optional(),
                  offlineHint: z.string().optional()
                })
                .passthrough()
                .optional(),
              kb: z
                .object({
                  enabled: z.boolean().optional(),
                  defaultSourceType: z.string().optional(),
                  defaultTags: z.array(z.string()).optional()
                })
                .passthrough()
                .optional(),
              dataBus: z
                .object({
                  version: z.number().optional(),
                  produces: z
                    .array(
                      z
                        .object({
                          dataType: z.string(),
                          description: z.string().optional(),
                          includesMedia: z.boolean().optional()
                        })
                        .passthrough()
                    )
                    .optional(),
                  consumes: z
                    .array(
                      z
                        .object({
                          dataTypes: z.array(z.string()),
                          fromPlugins: z.array(z.string()).optional(),
                          delivery: z.enum(['pull', 'webhook', 'both']).optional(),
                          webhookPath: z.string().optional(),
                          includeMedia: z.boolean().optional()
                        })
                        .passthrough()
                    )
                    .optional()
                })
                .passthrough()
                .optional(),
              settingsSchema: z
                .array(
                  z
                    .object({
                      key: z.string(),
                      label: z.string(),
                      type: z.enum(['text', 'number', 'boolean', 'select', 'url']),
                      description: z.string().optional(),
                      defaultValue: z.unknown().optional(),
                      options: z
                        .array(
                          z
                            .object({
                              value: z.string(),
                              label: z.string()
                            })
                            .passthrough()
                        )
                        .optional()
                    })
                    .passthrough()
                )
                .optional(),
              quickPrompts: z
                .array(
                  z
                    .object({
                      id: z.string(),
                      label: z.string(),
                      description: z.string().optional(),
                      prompt: z.string()
                    })
                    .passthrough()
                )
                .optional(),
              aiWritePrompts: z
                .array(
                  z
                    .object({
                      id: z.string(),
                      label: z.string(),
                      description: z.string().optional(),
                      badge: z.string().optional(),
                      prompt: z.string()
                    })
                    .passthrough()
                )
                .optional()
            })
            .passthrough()
            .optional()
            .describe(
              'Optional Plugin v2 capability slots: { nav?: "pack"|"primary"|"hidden", navLabel?: string, navOrder?: number, workspace?: { kind: "molds"|"remote-url", url?: string, healthUrl?: string, useProxy?: boolean, offlineHint?: string }, kb?: { enabled?: boolean, defaultSourceType?: string, defaultTags?: string[] }, dataBus?: { version?: 1, produces?: Array<{ dataType, description?, includesMedia? }>, consumes?: Array<{ dataTypes, fromPlugins?, delivery?: "pull"|"webhook"|"both", webhookPath?, includeMedia? }> }, settingsSchema?: Array<{ key, label, type: "text"|"number"|"boolean"|"select"|"url", description?, defaultValue?, options? }>, quickPrompts?: Array<{ id, label, description?, prompt }> (plain-language Jarvis triggers), aiWritePrompts?: Array<{ id, label, description?, badge?, prompt }> (one-click copy prompts for external AI Agents to write structured data into this plugin) }.'
            ),
          permissions: z
            .array(PluginPermissionSchema)
            .optional()
            .describe(
              'Optional minimal plugin permissions (defaults to ["cards:write:self", "kb:write:self"]). Add "media:write:self" for local-only media producers, or "kb:read", "media:read", "events:consume" for downstream DataBus consumers. Add "notifications:send" for /notify.'
            ),
          cards: z
            .array(
              z
                .object({
                  id: z.string(),
                  title: z.string(),
                  subtitle: z.string().optional(),
                  eyebrow: z.string().optional(),
                  tone: z.enum(['subtle', 'accent', 'elevated']).optional(),
                  mold: MOLD_ID_ENUM,
                  dataFile: z.string().optional(),
                  defaultSize: CARD_SIZE_ENUM.optional(),
                  homeFeatured: z.boolean().optional(),
                  description: z.string().optional(),
                  initialData: z.unknown().optional()
                })
                .passthrough()
            )
            .optional()
            .describe(
              'Array<{ id, title, subtitle?, eyebrow?, tone?: "subtle"|"accent"|"elevated", mold, dataFile?, defaultSize?, homeFeatured?, description?, initialData? }> (1..12 cards for molds boards, 0..12 for remote-url external service plugins).'
            ),
          enableImmediately: z
            .boolean()
            .optional()
            .describe('boolean (default true) - Whether to enable the new pack in layout.json immediately.'),
          autoPlaceOnBento: z
            .boolean()
            .optional()
            .describe(
              'boolean (default true) - Whether to auto-place featured cards cleanly on the Bento home grid with balanced geometry.'
            )
        })
        .passthrough()
    },
    async (args) => {
      const drift = getActiveDrift(context);
      try {
        const result = await createCustomPack(context, args);
        return formatToolSuccess(result, drift);
      } catch (err) {
        return formatToolError(err, drift);
      }
    }
  );

  server.registerTool(
    'workbench_list_catalog',
    {
      title: 'List Workbench Catalog',
      description:
        'List the 8 standard mold schemas/examples, unified moduleDesignSpec, available unified board plugins (core/official/installed/user), projected card packs, themes, and data connectors (masked).',
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: z
        .object({
          section: z
            .enum(['all', 'molds', 'packs', 'plugins', 'themes', 'connectors', 'design-spec'])
            .optional()
            .describe(
              '"all" | "molds" | "packs" | "plugins" | "themes" | "connectors" | "design-spec" (default "all").'
            )
        })
        .passthrough()
    },
    async (args) => {
      const drift = getActiveDrift(context);
      try {
        const result = await getCatalogInfo(context, args);
        return formatToolSuccess(result, drift);
      } catch (err) {
        return formatToolError(err, drift);
      }
    }
  );

  server.registerTool(
    'kb_search',
    {
      title: 'Search Local Knowledge Base',
      description:
        'Search the local SQLite FTS5 + optional local ONNX semantic hybrid knowledge base across synced emails, local docs, agent logs, industry radar, collab notes, and bills. Uses Intl.Segmenter Chinese word segmentation, Porter stemming, document+chunk two-stage recall, L0 bilingual synonyms, and RRF hybrid semantic fusion when enabled.',
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: z
        .object({
          query: z
            .string()
            .optional()
            .describe('string - Search keywords or natural-language query (supports Chinese, English, synonyms & cross-lingual; omit or pass "" to list newest entries).'),
          mode: z
            .enum(['auto', 'lexical', 'semantic', 'hybrid'])
            .optional()
            .describe('"auto" | "lexical" | "semantic" | "hybrid" (default "auto": uses L0+L1 hybrid when local semantic model is enabled, else upgraded L0 lexical).'),
          connectorIds: z
            .array(z.string())
            .optional()
            .describe('string[] - Optional list of connector IDs (e.g. ["email-imap", "local-docs"]).'),
          sourceTypes: z
            .array(z.string())
            .optional()
            .describe('string[] - Optional source types (e.g. ["email", "markdown", "rss", "chat"]).'),
          author: z
            .string()
            .optional()
            .describe('string - Optional substring filter matching author or participants.'),
          dateFrom: z
            .string()
            .optional()
            .describe('string - Optional inclusive lower bound (YYYY-MM-DD or ISO timestamp).'),
          dateTo: z
            .string()
            .optional()
            .describe('string - Optional inclusive upper bound (YYYY-MM-DD or ISO timestamp).'),
          tags: z
            .array(z.string())
            .optional()
            .describe('string[] - Optional tag filters.'),
          tagMatch: z
            .enum(['all', 'any'])
            .optional()
            .describe('"all" | "any" (default "all").'),
          limit: z
            .number()
            .optional()
            .describe('number (1..100, default 10) - Max chunks to return.'),
          offset: z
            .number()
            .optional()
            .describe('number (>=0, default 0) - Pagination offset.'),
          maxChunksPerDoc: z
            .number()
            .optional()
            .describe('number (1..50) - Optional cap of returned chunks per document.'),
          includeRawText: z
            .boolean()
            .optional()
            .describe(
              'boolean (default false) - Include raw chunk text and canonicalPath; keep false for compact on-demand previews and call kb_get_doc for deeper reads.'
            )
        })
        .passthrough()
    },
    async (args) => {
      const drift = getActiveDrift(context);
      try {
        const result = await searchKnowledgeBase(context, args);
        return formatToolSuccess(result, drift);
      } catch (err) {
        return formatToolError(err, drift);
      }
    }
  );

  server.registerTool(
    'kb_get_doc',
    {
      title: 'Get Knowledge Base Document',
      description:
        'Retrieve full canonical document content, metadata, and chunks by docId (optionally sliced by chunkRange) for source verification.',
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: z
        .object({
          docId: z
            .string()
            .describe('string (required, safeId) - Document ID returned by kb_search.'),
          chunkRange: z
            .union([
              z.tuple([z.number(), z.number()]),
              z.object({ start: z.number(), end: z.number() })
            ])
            .optional()
            .describe('[start, end] | { start, end } - Optional 0-based inclusive chunk index range.'),
          includeContent: z
            .boolean()
            .optional()
            .describe(
              'boolean (optional) - Defaults to false when chunkRange is provided (strict chunk-scoped reading), true when chunkRange is omitted.'
            )
        })
        .passthrough()
    },
    async (args) => {
      const drift = getActiveDrift(context);
      try {
        const result = await getKnowledgeBaseDoc(context, args);
        return formatToolSuccess(result, drift);
      } catch (err) {
        return formatToolError(err, drift);
      }
    }
  );

  server.registerTool(
    'connector_status',
    {
      title: 'Inspect Connector Status',
      description:
        'Inspect configured status, sync schedule, last sync timestamps/stats, errors, and masked secret presence for one or all connectors. NEVER returns plaintext secrets.',
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: z
        .object({
          connectorId: z
            .string()
            .optional()
            .describe('string (safeId) - Optional specific connector ID; omit to inspect all connectors.')
        })
        .passthrough()
    },
    async (args) => {
      const drift = getActiveDrift(context);
      try {
        const result = await getConnectorStatus(context, args);
        return formatToolSuccess(result, drift);
      } catch (err) {
        return formatToolError(err, drift);
      }
    }
  );

  server.registerTool(
    'connector_sync',
    {
      title: 'Trigger Read-Only Connector Sync',
      description:
        'Run a read-only incremental or full sync for a configured connector and ingest fetched documents into the local SQLite FTS5 knowledge base.',
      annotations: WRITE_NON_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: z
        .object({
          connectorId: z
            .string()
            .describe('string (required, safeId) - Target connector ID to sync.'),
          mode: z
            .enum(['incremental', 'full'])
            .optional()
            .describe('"incremental" | "full" (default "incremental").')
        })
        .passthrough()
    },
    async (args) => {
      const drift = getActiveDrift(context);
      try {
        const result = await syncConnectorData(context, args);
        return formatToolSuccess(result, drift);
      } catch (err) {
        return formatToolError(err, drift);
      }
    }
  );

  server.registerTool(
    'connector_discover',
    {
      title: 'Discover Local Knowledge & External Feed Sources',
      description:
        'Safely discover local Obsidian vaults, local docs/notes folders, local AI Agent conversation log directories (Codex/Claude Code/OpenCode/Antigravity/Cursor), and curated starter external RSS presets. Strictly read-only with zero secret access.',
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: z
        .object({
          includeExternalPresets: z
            .boolean()
            .optional()
            .describe('boolean (default true) - Include curated starter external RSS/industry radar presets.')
        })
        .passthrough()
    },
    async (args) => {
      const drift = getActiveDrift(context);
      try {
        const result = await discoverLocalSources(context, args);
        return formatToolSuccess(result, drift);
      } catch (err) {
        return formatToolError(err, drift);
      }
    }
  );

  server.registerTool(
    'connector_configure',
    {
      title: 'Configure Non-Secret Connector Settings',
      description:
        'Validate and save non-secret connector settings (such as local-docs directories, agent-logs sources/directories, industry-radar keywords/rssUrls, enabled, intervalMinutes). Strictly rejects any password, auth code, token, or secret fields.',
      annotations: WRITE_NON_DESTRUCTIVE_ANNOTATIONS,
      inputSchema: z
        .object({
          connectorId: z
            .string()
            .describe(
              'string (required, safeId) - Target connector ID (e.g. "local-docs", "agent-logs", "industry-radar").'
            ),
          enabled: z
            .boolean()
            .optional()
            .describe('boolean - Whether to enable scheduled/incremental sync for this connector.'),
          intervalMinutes: z
            .number()
            .optional()
            .describe('number (0..43200) - Optional sync interval in minutes.'),
          settings: z
            .record(z.unknown())
            .optional()
            .describe(
              'Record<string, unknown> - Non-secret settings matching the connector manifest wizard fields. Secret fields are strictly forbidden.'
            ),
          testAfterSave: z
            .boolean()
            .optional()
            .describe('boolean (default false) - Run read-only testConnection immediately after saving.')
        })
        .passthrough()
    },
    async (args) => {
      const drift = getActiveDrift(context);
      try {
        const result = await configureConnectorNonSecret(context, args);
        return formatToolSuccess(result, drift);
      } catch (err) {
        return formatToolError(err, drift);
      }
    }
  );
}
