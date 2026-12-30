import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ZodError, z } from 'zod';
import {
  ConnectorNotFoundError,
  ConnectorValidationError
} from '../connectors/index.js';
import { KbValidationError } from '../kb/index.js';
import { SecurityError, SpaceOperationError } from '../schema/index.js';
import {
  type McpStoreContext,
  configureConnectorNonSecret,
  createCustomPack,
  discoverLocalSources,
  getCatalogInfo,
  getConnectorStatus,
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
}

export function formatToolSuccess(data: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(data, null, 2)
      }
    ]
  };
}

export function formatToolError(err: unknown): CallToolResult {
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

export function registerWorkbenchTools(
  server: McpServer,
  context: McpStoreContext
): void {
  server.registerTool(
    'workbench_get_context',
    {
      title: 'Get Workbench Context',
      description:
        'Read profile, layout, active theme, all enabled boards/packs and plugins (including external plugins and full card payload data by default), kbStats, and connectorHealthSummary without mutating disk.',
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: {
        includeCards: z
          .unknown()
          .optional()
          .describe('boolean (default true) - Include full card payload data in addition to compact summaries.'),
        packIds: z
          .unknown()
          .optional()
          .describe('string[] - Optional subset of pack/plugin IDs (safeId) to inspect.')
      }
    },
    async (args) => {
      try {
        const result = await getWorkbenchContext(context, args);
        return formatToolSuccess(result);
      } catch (err) {
        return formatToolError(err);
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
      inputSchema: {
        packId: z.unknown().optional().describe('string (required, safeId) - Target pack ID.'),
        cardId: z.unknown().optional().describe('string (required, safeId) - Target card ID inside the pack.'),
        operation: z
          .unknown()
          .optional()
          .describe('"replace" | "append" | "merge" | "toggle" (default "replace").'),
        payload: z
          .unknown()
          .optional()
          .describe('unknown (required) - Mold-conformant payload, partial merge object, append delta, or toggle { itemId, checked? }.')
      }
    },
    async (args) => {
      try {
        const result = await upsertCardData(context, args);
        return formatToolSuccess(result);
      } catch (err) {
        return formatToolError(err);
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
      inputSchema: {
        activeTheme: z.unknown().optional().describe('string (safeId) - Theme ID from themes/ or themes/installed/.'),
        colorMode: z.unknown().optional().describe('"light" | "dark" | "system".'),
        enabledPacks: z.unknown().optional().describe('string[] - Full replacement list of enabled pack IDs. Use [] to disable all card plugins.'),
        enablePacks: z.unknown().optional().describe('string[] (safeIds) - Pack IDs to enable.'),
        disablePacks: z.unknown().optional().describe('string[] (safeIds) - Pack IDs to disable.'),
        bentoCards: z
          .unknown()
          .optional()
          .describe('Array<{ packId, cardId, size, order, hidden? }> - Full bento home card layout.'),
        updateCard: z
          .unknown()
          .optional()
          .describe('{ packId, cardId, size?, order?, hidden? } - Update or add a single bento card.'),
        packOverrides: z
          .unknown()
          .optional()
          .describe('Record<packId, { customTitle?, accentOverride? }> - Per-pack display overrides.'),
        profilePatch: z
          .unknown()
          .optional()
          .describe('{ nickname?, greeting?, todayInsight?, bio?, lifeTags?, crossPackConstraints? } - Update user profile.')
      }
    },
    async (args) => {
      try {
        const result = await manageLayout(context, args);
        return formatToolSuccess(result);
      } catch (err) {
        return formatToolError(err);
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
      inputSchema: {
        id: z.unknown().optional().describe('string (required, safeId) - Must not collide with core/official/installed pack IDs.'),
        name: z.unknown().optional().describe('string (required, 1..50 chars) - Display name.'),
        icon: z
          .unknown()
          .optional()
          .describe('string (1..32 chars, default "module") - Curated semantic icon ID from moduleDesignSpec.iconSystem (e.g. "photography", "coffee", "music", "reading", "coding", "design", "gaming", "cycling", "fitness", "gardening", "cooking", "travel", "finance", "pets", "writing", "cinema", "study", "wellness", "craft", "analytics", "calendar", "collection", "vault", "podcast", or fallback "module").'),
        iconAsset: z
          .unknown()
          .optional()
          .describe('string (optional) - Validated raster filename (.webp/.png/.jpg) already saved under my-space/assets/pack-icons/<packId>.webp continuing the C-Zero matte-clay visual style. Falls back gracefully to curated icon if omitted.'),
        accentToken: z
          .unknown()
          .optional()
          .describe('"coral" | "sage" | "amber" | "indigo" | "plum" | "teal" | "slate" (auto-inferred semantically if omitted).'),
        description: z.unknown().optional().describe('string (required, 1..240 chars) - Pack description.'),
        aesthetic: z
          .unknown()
          .optional()
          .describe('{ style?: "editorial" | "atelier" | "minimal" | "ledger" | "studio", headerSubtitle?: string, badgeLabel?: string, layoutPreset?: "balanced" | "hero-first" | "compact-grid" } - Unified module aesthetic metadata.'),
        crossPackLinks: z
          .unknown()
          .optional()
          .describe('Array<{ targetPackId, relation }> - Optional cross-plugin synergy links.'),
        connectorRefs: z
          .unknown()
          .optional()
          .describe('string[] (safeIds) - Optional KB connector IDs this plugin collaborates with.'),
        slots: z
          .unknown()
          .optional()
          .describe('Optional Plugin v2 capability slots: { nav?: "pack"|"primary"|"hidden", navLabel?: string, navOrder?: number, workspace?: { kind: "molds"|"remote-url", url?: string, healthUrl?: string, useProxy?: boolean, offlineHint?: string }, kb?: { enabled?: boolean, defaultSourceType?: string, defaultTags?: string[] }, settingsSchema?: Array<{ key, label, type: "text"|"number"|"boolean"|"select"|"url", description?, defaultValue?, options? }> }.'),
        cards: z
          .unknown()
          .optional()
          .describe('Array<{ id, title, subtitle?, eyebrow?, tone?: "subtle"|"accent"|"elevated", mold, dataFile?, defaultSize?, homeFeatured?, description?, initialData? }> (1..12 cards for molds boards, 0..12 for remote-url external service plugins).'),
        enableImmediately: z
          .unknown()
          .optional()
          .describe('boolean (default true) - Whether to enable the new pack in layout.json immediately.'),
        autoPlaceOnBento: z
          .unknown()
          .optional()
          .describe('boolean (default true) - Whether to auto-place featured cards cleanly on the Bento home grid with balanced geometry.')
      }
    },
    async (args) => {
      try {
        const result = await createCustomPack(context, args);
        return formatToolSuccess(result);
      } catch (err) {
        return formatToolError(err);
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
      inputSchema: {
        section: z
          .unknown()
          .optional()
          .describe('"all" | "molds" | "packs" | "plugins" | "themes" | "connectors" | "design-spec" (default "all").')
      }
    },
    async (args) => {
      try {
        const result = await getCatalogInfo(context, args);
        return formatToolSuccess(result);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );

  server.registerTool(
    'kb_search',
    {
      title: 'Search Local Knowledge Base',
      description:
        'Search the local SQLite FTS5 knowledge base across synced emails, local docs, industry radar, creator stats, collab notes, chat streams, and bills. Supports CJK bigram matching and metadata filters.',
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: {
        query: z
          .unknown()
          .optional()
          .describe('string - Search keywords or natural-language query (supports Chinese & English).'),
        connectorIds: z
          .unknown()
          .optional()
          .describe('string[] - Optional list of connector IDs (e.g. ["email-imap", "local-docs"]).'),
        sourceTypes: z
          .unknown()
          .optional()
          .describe('string[] - Optional source types (e.g. ["email", "markdown", "rss", "chat"]).'),
        author: z
          .unknown()
          .optional()
          .describe('string - Optional substring filter matching author or participants.'),
        dateFrom: z
          .unknown()
          .optional()
          .describe('string - Optional inclusive lower bound (YYYY-MM-DD or ISO timestamp).'),
        dateTo: z
          .unknown()
          .optional()
          .describe('string - Optional inclusive upper bound (YYYY-MM-DD or ISO timestamp).'),
        tags: z
          .unknown()
          .optional()
          .describe('string[] - Optional tag filters.'),
        tagMatch: z
          .unknown()
          .optional()
          .describe('"all" | "any" (default "all").'),
        limit: z
          .unknown()
          .optional()
          .describe('number (1..100, default 10) - Max chunks to return.'),
        offset: z
          .unknown()
          .optional()
          .describe('number (>=0, default 0) - Pagination offset.'),
        maxChunksPerDoc: z
          .unknown()
          .optional()
          .describe('number (1..50) - Optional cap of returned chunks per document.'),
        includeRawText: z
          .unknown()
          .optional()
          .describe('boolean (default false) - Include raw chunk text and canonicalPath; keep false for compact on-demand previews and call kb_get_doc for deeper reads.')
      }
    },
    async (args) => {
      try {
        const result = await searchKnowledgeBase(context, args);
        return formatToolSuccess(result);
      } catch (err) {
        return formatToolError(err);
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
      inputSchema: {
        docId: z
          .unknown()
          .optional()
          .describe('string (required, safeId) - Document ID returned by kb_search.'),
        chunkRange: z
          .unknown()
          .optional()
          .describe('[start, end] | { start, end } - Optional 0-based inclusive chunk index range.'),
        includeContent: z
          .unknown()
          .optional()
          .describe('boolean (optional) - Defaults to false when chunkRange is provided (strict chunk-scoped reading), true when chunkRange is omitted.')
      }
    },
    async (args) => {
      try {
        const result = await getKnowledgeBaseDoc(context, args);
        return formatToolSuccess(result);
      } catch (err) {
        return formatToolError(err);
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
      inputSchema: {
        connectorId: z
          .unknown()
          .optional()
          .describe('string (safeId) - Optional specific connector ID; omit to inspect all connectors.')
      }
    },
    async (args) => {
      try {
        const result = await getConnectorStatus(context, args);
        return formatToolSuccess(result);
      } catch (err) {
        return formatToolError(err);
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
      inputSchema: {
        connectorId: z
          .unknown()
          .optional()
          .describe('string (required, safeId) - Target connector ID to sync.'),
        mode: z
          .unknown()
          .optional()
          .describe('"incremental" | "full" (default "incremental").')
      }
    },
    async (args) => {
      try {
        const result = await syncConnectorData(context, args);
        return formatToolSuccess(result);
      } catch (err) {
        return formatToolError(err);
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
      inputSchema: {
        includeExternalPresets: z
          .unknown()
          .optional()
          .describe('boolean (default true) - Include curated starter external RSS/industry radar presets.')
      }
    },
    async (args) => {
      try {
        const result = await discoverLocalSources(context, args);
        return formatToolSuccess(result);
      } catch (err) {
        return formatToolError(err);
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
            .unknown()
            .optional()
            .describe(
              'string (required, safeId) - Target connector ID (e.g. "local-docs", "agent-logs", "industry-radar").'
            ),
          enabled: z
            .unknown()
            .optional()
            .describe('boolean - Whether to enable scheduled/incremental sync for this connector.'),
          intervalMinutes: z
            .unknown()
            .optional()
            .describe('number (0..43200) - Optional sync interval in minutes.'),
          settings: z
            .unknown()
            .optional()
            .describe(
              'Record<string, unknown> - Non-secret settings matching the connector manifest wizard fields. Secret fields are strictly forbidden.'
            ),
          testAfterSave: z
            .unknown()
            .optional()
            .describe('boolean (default false) - Run read-only testConnection immediately after saving.')
        })
        .passthrough()
    },
    async (args) => {
      try {
        const result = await configureConnectorNonSecret(context, args);
        return formatToolSuccess(result);
      } catch (err) {
        return formatToolError(err);
      }
    }
  );
}
