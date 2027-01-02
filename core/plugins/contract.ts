/**
 * Frozen Plugin HTTP Contract v1 (`Plugin HTTP Contract v1`).
 *
 * Mirroring `core/mcp-server/contract.ts`, this file freezes the external HTTP
 * surface that user-authored and community plugins depend on so future kernel
 * refactors (routing, storage engines, UI rewrites) NEVER break existing user plugins.
 *
 * Evolution Rules:
 * 1. NEVER remove or rename frozen v1 route paths, query params, request/response fields,
 *    or the `X-CZero-Bus-Signature` HMAC format.
 * 2. Only additive optional fields and new endpoints are permitted under v1.
 * 3. If a breaking v2 protocol is ever needed, mount it under `/api/v2/plugins/...`
 *    while preserving `/api/plugins/...` as a permanent compatibility shim.
 * 4. If the event bus storage backend migrates (e.g. JSONL -> SQLite), monotonic `seq`
 *    and opaque `cursor` values MUST continue without resetting to 0/1.
 */

export const PLUGIN_HTTP_CONTRACT_VERSION = '1' as const;
export const PLUGIN_HTTP_API_VERSION_HEADER = 'X-CZero-Plugin-Api-Version' as const;
export const PLUGIN_BUS_CURSOR_PREFIX = 'v1:' as const;

export const PLUGIN_HTTP_FROZEN_ROUTES = {
  capabilities: 'GET /api/plugins/:id/capabilities',
  health: 'GET /api/plugins/:id/health',
  ingest: 'POST /api/plugins/:id/ingest',
  uploadMedia: 'POST /api/plugins/:id/media',
  listMedia: 'GET /api/plugins/:id/media',
  readMedia: 'GET /api/plugins/:id/media/:ownerId/:assetId',
  headMedia: 'HEAD /api/plugins/:id/media/:ownerId/:assetId',
  deleteMedia: 'DELETE /api/plugins/:id/media/:assetId',
  pullBusEvents: 'GET /api/plugins/:id/bus/events',
  ackBusCursor: 'POST /api/plugins/:id/bus/ack',
  queryScopedKb: 'GET /api/plugins/:id/kb/query',
  readScopedKbDoc: 'GET /api/plugins/:id/kb/docs/:docId'
} as const;

export const PLUGIN_HTTP_NOTIFICATION_ROUTES = {
  notify: 'POST /api/plugins/:id/notify',
  listScheduledNotify: 'GET /api/plugins/:id/notify',
  cancelNotify: 'DELETE /api/plugins/:id/notify/:scheduleId'
} as const;

export const PLUGIN_SDK_ROUTES = {
  manifest: 'GET /api/plugin-sdk/manifest.json',
  chartEsm: 'GET /api/plugin-sdk/czero-chart.js',
  chartUmd: 'GET /api/plugin-sdk/czero-chart.umd.js',
  jarvisEsm: 'GET /api/plugin-sdk/czero-jarvis.js',
  jarvisUmd: 'GET /api/plugin-sdk/czero-jarvis.umd.js'
} as const;

export const PLUGIN_SDK_CHART_PRESETS = [
  'line',
  'area',
  'bar',
  'horizontal-bar',
  'pie',
  'donut'
] as const;

export const PLUGIN_HTTP_CAPABILITY_FLAGS = {
  ingest: true,
  localMedia: true,
  mediaRangeRequests: true,
  eventBusPull: true,
  eventBusWebhook: true,
  scopedKbRead: true,
  opaqueCursor: true,
  notificationsSend: true,
  persistentNotifications: true,
  sharedChartSdk: true,
  jarvisTriggerBridge: true,
  autoWakeLocalService: true
} as const;

export type PluginHttpCapabilityFlags = typeof PLUGIN_HTTP_CAPABILITY_FLAGS;

/**
 * Encodes a monotonic bus sequence into an opaque forward-compatible cursor token
 * (e.g. `12` -> `"v1:12"`). Future storage engines can swap internals while keeping
 * the external cursor contract completely stable.
 */
export function encodePluginBusCursor(seq: number): string {
  const safeSeq = Number.isFinite(seq) && seq >= 0 ? Math.floor(seq) : 0;
  return `${PLUGIN_BUS_CURSOR_PREFIX}${safeSeq}`;
}

/**
 * Decodes either an opaque `"v1:<seq>"` cursor token or a raw non-negative integer
 * string back into a sequence number. Returns `null` if malformed.
 */
export function decodePluginBusCursor(raw: string | number | undefined | null): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const numericPart = trimmed.startsWith(PLUGIN_BUS_CURSOR_PREFIX)
    ? trimmed.slice(PLUGIN_BUS_CURSOR_PREFIX.length)
    : trimmed;
  if (!/^\d+$/.test(numericPart)) {
    return null;
  }
  const parsed = Number(numericPart);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}
