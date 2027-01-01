import {
  CZERO_CHART_SUPPORTED_PRESETS,
  type CZeroChartThemeTokens,
  resolveChartThemeTokens
} from '../../../charts/tokens.js';
import type { MemberPluginEntitlement } from '../../../member/types.js';
import type { MoldMutationHandler } from '../../../molds/index.js';
import { type ResolvedPlugin, isMemberPluginId } from '../../../schema/plugin.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import {
  JARVIS_BRIDGE_ACTION,
  JARVIS_DEEP_LINK_HASH,
  type NormalizedJarvisTriggerPayload,
  normalizeJarvisTriggerPayload,
  triggerJarvis
} from './jarvisTrigger.js';

export const PLUGIN_HOST_BRIDGE_PROTOCOL = 'czero-plugin-bridge-v1' as const;

export interface HostThemeSnapshot {
  activeTheme: string;
  colorMode: string;
  accentToken: string;
  tokens: CZeroChartThemeTokens;
}

export interface PluginBridgeRequestMessage {
  protocol: typeof PLUGIN_HOST_BRIDGE_PROTOCOL;
  type: 'bridge:request';
  requestId: string;
  action:
    | 'theme.get'
    | 'self.cards.list'
    | 'self.card.mutate'
    | 'kb.query'
    | 'kb.getDoc'
    | 'bus.pull'
    | 'bus.ack'
    | 'jarvis.trigger'
    | 'member.status'
    | 'member.cloudRequest';
  params?: Record<string, unknown>;
}

export interface PluginBridgeResponseMessage {
  protocol: typeof PLUGIN_HOST_BRIDGE_PROTOCOL;
  type: 'bridge:response';
  requestId: string;
  ok: boolean;
  data?: unknown;
  error?: {
    code: string;
    message: string;
  };
}

function isLoopbackHostName(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return (
    lower === '127.0.0.1' ||
    lower === 'localhost' ||
    lower === '::1' ||
    lower === '[::1]'
  );
}

/**
 * Returns true when the workbench UI is opened from a non-loopback LAN device
 * (e.g. a phone at `http://192.168.1.10:4310`), while a `remote-url` plugin
 * targets `127.0.0.1`/`localhost` with `useProxy: false`.
 */
export function isLanLoopbackRemoteMismatch(
  pageHostname: string | undefined,
  remoteTargetUrl: string | null | undefined,
  useProxy?: boolean
): boolean {
  if (useProxy) return false;
  if (!pageHostname || !remoteTargetUrl) return false;
  if (isLoopbackHostName(pageHostname)) return false;
  try {
    const targetHost = new URL(remoteTargetUrl).hostname;
    return isLoopbackHostName(targetHost);
  } catch {
    return false;
  }
}

export function readHostThemeSnapshot(accentToken: string): HostThemeSnapshot {
  if (typeof document === 'undefined') {
    const tokens = resolveChartThemeTokens(null, accentToken);
    return {
      activeTheme: tokens.themeId,
      colorMode: tokens.colorMode,
      accentToken,
      tokens
    };
  }
  const root = document.documentElement;
  const tokens = resolveChartThemeTokens(null, accentToken);
  return {
    activeTheme: root.dataset.theme || tokens.themeId,
    colorMode: root.dataset.colorMode || tokens.colorMode,
    accentToken,
    tokens
  };
}

export function buildPluginBridgeInitPayload(
  plugin: ResolvedPlugin,
  pack?: ResolvedPack | null,
  memberEntitlement?: MemberPluginEntitlement | null
): Record<string, unknown> {
  return {
    protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
    type: 'bridge:init',
    contractVersion: '1',
    pluginId: plugin.id,
    theme: readHostThemeSnapshot(plugin.manifest.accentToken),
    sdk: {
      manifestUrl: '/api/plugin-sdk/manifest.json',
      chartEsmUrl: '/api/plugin-sdk/czero-chart.js',
      chartUmdUrl: '/api/plugin-sdk/czero-chart.umd.js',
      chartPresets: [...CZERO_CHART_SUPPORTED_PRESETS],
      jarvisEsmUrl: '/api/plugin-sdk/czero-jarvis.js',
      jarvisUmdUrl: '/api/plugin-sdk/czero-jarvis.umd.js'
    },
    jarvis: {
      protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
      action: JARVIS_BRIDGE_ACTION,
      deepLinkHash: JARVIS_DEEP_LINK_HASH
    },
    membership: memberEntitlement
      ? {
          isMemberPlugin: isMemberPluginId(plugin.id),
          accessTier: memberEntitlement.accessTier,
          entitled: memberEntitlement.allowed,
          readOnly: memberEntitlement.readOnly,
          reasonCode: memberEntitlement.reasonCode,
          message: memberEntitlement.message
        }
      : {
          isMemberPlugin: isMemberPluginId(plugin.id),
          accessTier: 'free',
          entitled: true,
          readOnly: false,
          reasonCode: null,
          message: ''
        },
    permissions: plugin.manifest.permissions,
    cardIds: pack?.cards.map((c) => c.id) ?? []
  };
}

function makeErrorResponse(
  requestId: string,
  code: string,
  message: string
): PluginBridgeResponseMessage {
  return {
    protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
    type: 'bridge:response',
    requestId,
    ok: false,
    error: { code, message }
  };
}

async function fetchJsonBridge(
  fetchFn: typeof fetch,
  url: string,
  init?: RequestInit
): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const res = await fetchFn(url, init);
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  return { ok: res.ok, status: res.status, body };
}

/**
 * Mediates scoped `postMessage` requests from a strictly sandboxed `local-bundle` iframe
 * (`sandbox="allow-scripts"`, NO `allow-same-origin`).
 *
 * Security Invariants:
 * - Never exposes any plugin token, `.vault/`, `.secrets/`, or another plugin's cards.
 * - All KB & DataBus operations delegate to `/api/plugins/:id/bridge/*`, where the kernel
 *   enforces `plugin.manifest.permissions` and `slots.dataBus.consumes`.
 */
export async function handlePluginBridgeRequest(options: {
  plugin: ResolvedPlugin;
  pack?: ResolvedPack | null;
  request: PluginBridgeRequestMessage;
  memberEntitlement?: MemberPluginEntitlement | null;
  onMutateCard?: MoldMutationHandler;
  onTriggerJarvis?: (payload: NormalizedJarvisTriggerPayload) => void;
  /** Restricts untrusted remote-url iframes to safe UI-only actions (`theme.get`, `jarvis.trigger`). */
  allowedActions?: ReadonlySet<PluginBridgeRequestMessage['action']>;
  fetchFn?: typeof fetch;
}): Promise<PluginBridgeResponseMessage> {
  const {
    plugin,
    pack,
    request,
    memberEntitlement,
    onMutateCard,
    onTriggerJarvis,
    allowedActions
  } = options;
  const fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  const requestId = request.requestId;
  const params = request.params ?? {};
  const perms = new Set(plugin.manifest.permissions);
  const encodedId = encodeURIComponent(plugin.id);

  if (allowedActions && !allowedActions.has(request.action)) {
    return makeErrorResponse(
      requestId,
      'PERMISSION_DENIED',
      `Bridge action "${String(request.action)}" is not permitted in this workspace mode.`
    );
  }

  try {
    switch (request.action) {
      case 'jarvis.trigger': {
        const promptText = typeof params.prompt === 'string' ? params.prompt : '';
        const normalized = normalizeJarvisTriggerPayload(
          {
            prompt: promptText,
            label: typeof params.label === 'string' ? params.label : undefined,
            promptId: typeof params.promptId === 'string' ? params.promptId : undefined,
            mode: 'prefill',
            source: 'bridge-iframe'
          },
          {
            forcePrefill: true,
            overridePackId: plugin.id,
            overridePackName: plugin.manifest.name,
            defaultSource: 'bridge-iframe'
          }
        );
        if (!normalized) {
          return makeErrorResponse(
            requestId,
            'VALIDATION_ERROR',
            'Missing non-empty "prompt" string for jarvis.trigger.'
          );
        }
        if (onTriggerJarvis) {
          onTriggerJarvis(normalized);
        } else {
          triggerJarvis(normalized);
        }
        return {
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:response',
          requestId,
          ok: true,
          data: {
            triggered: true,
            mode: normalized.mode,
            packId: normalized.packId,
            ...(normalized.label ? { label: normalized.label } : {})
          }
        };
      }

      case 'theme.get':
        return {
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:response',
          requestId,
          ok: true,
          data: readHostThemeSnapshot(plugin.manifest.accentToken)
        };

      case 'self.cards.list':
        return {
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:response',
          requestId,
          ok: true,
          data: {
            pluginId: plugin.id,
            cards: (pack?.cards ?? []).map((card) => ({
              id: card.id,
              title: card.title,
              mold: card.mold,
              data: card.data
            }))
          }
        };

      case 'self.card.mutate': {
        if (memberEntitlement?.readOnly) {
          return makeErrorResponse(
            requestId,
            'MEMBERSHIP_READ_ONLY',
            memberEntitlement.message || '会员已到期，当前仅支持只读查看本地历史数据。'
          );
        }
        if (!perms.has('cards:write:self')) {
          return makeErrorResponse(
            requestId,
            'PERMISSION_DENIED',
            'Plugin does not have "cards:write:self" permission.'
          );
        }
        if (!onMutateCard) {
          return makeErrorResponse(
            requestId,
            'UNAVAILABLE',
            'Card mutation handler is unavailable in current host view.'
          );
        }
        const cardId = typeof params.cardId === 'string' ? params.cardId.trim() : '';
        const operation =
          params.operation === 'replace' ||
          params.operation === 'merge' ||
          params.operation === 'append' ||
          params.operation === 'toggle'
            ? params.operation
            : 'replace';
        const allowedCard = pack?.cards.some((c) => c.id === cardId);
        if (!cardId || !allowedCard) {
          return makeErrorResponse(
            requestId,
            'UNKNOWN_CARD',
            `Card "${cardId}" is not declared in plugin "${plugin.id}".`
          );
        }
        await onMutateCard(plugin.id, cardId, operation, params.payload);
        return {
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:response',
          requestId,
          ok: true,
          data: { pluginId: plugin.id, cardId, operation }
        };
      }

      case 'kb.query': {
        const qs = new URLSearchParams();
        if (Array.isArray(params.sourceTypes)) {
          const vals = params.sourceTypes.filter((v): v is string => typeof v === 'string');
          if (vals.length > 0) qs.set('sourceTypes', vals.join(','));
        }
        if (Array.isArray(params.connectorIds)) {
          const vals = params.connectorIds.filter((v): v is string => typeof v === 'string');
          if (vals.length > 0) qs.set('connectorIds', vals.join(','));
        }
        if (typeof params.limit === 'number' && Number.isFinite(params.limit)) {
          qs.set('limit', String(Math.trunc(params.limit)));
        }
        if (typeof params.offset === 'number' && Number.isFinite(params.offset)) {
          qs.set('offset', String(Math.trunc(params.offset)));
        }
        const querySuffix = qs.toString() ? `?${qs.toString()}` : '';
        const res = await fetchJsonBridge(
          fetchFn,
          `/api/plugins/${encodedId}/bridge/kb/query${querySuffix}`
        );
        if (!res.ok) {
          const errObj = (res.body.error as { code?: string; message?: string } | undefined) ?? {};
          return makeErrorResponse(
            requestId,
            errObj.code ?? `HTTP_${res.status}`,
            errObj.message ?? 'Scoped KB query failed.'
          );
        }
        return {
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:response',
          requestId,
          ok: true,
          data: res.body
        };
      }

      case 'kb.getDoc': {
        const docId = typeof params.docId === 'string' ? params.docId.trim() : '';
        if (!docId) {
          return makeErrorResponse(requestId, 'VALIDATION_ERROR', 'Missing "docId".');
        }
        const res = await fetchJsonBridge(
          fetchFn,
          `/api/plugins/${encodedId}/bridge/kb/docs/${encodeURIComponent(docId)}`
        );
        if (!res.ok) {
          const errObj = (res.body.error as { code?: string; message?: string } | undefined) ?? {};
          return makeErrorResponse(
            requestId,
            errObj.code ?? `HTTP_${res.status}`,
            errObj.message ?? 'Scoped KB doc read failed.'
          );
        }
        return {
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:response',
          requestId,
          ok: true,
          data: res.body
        };
      }

      case 'bus.pull': {
        const qs = new URLSearchParams();
        if (typeof params.cursor === 'string' && params.cursor.trim()) {
          qs.set('cursor', params.cursor.trim());
        } else if (typeof params.since === 'number' && Number.isFinite(params.since)) {
          qs.set('since', String(Math.trunc(params.since)));
        }
        if (typeof params.limit === 'number' && Number.isFinite(params.limit)) {
          qs.set('limit', String(Math.trunc(params.limit)));
        }
        if (Array.isArray(params.dataTypes)) {
          const vals = params.dataTypes.filter((v): v is string => typeof v === 'string');
          if (vals.length > 0) qs.set('dataTypes', vals.join(','));
        }
        const querySuffix = qs.toString() ? `?${qs.toString()}` : '';
        const res = await fetchJsonBridge(
          fetchFn,
          `/api/plugins/${encodedId}/bridge/bus/events${querySuffix}`
        );
        if (!res.ok) {
          const errObj = (res.body.error as { code?: string; message?: string } | undefined) ?? {};
          return makeErrorResponse(
            requestId,
            errObj.code ?? `HTTP_${res.status}`,
            errObj.message ?? 'Failed to pull DataBus events.'
          );
        }
        return {
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:response',
          requestId,
          ok: true,
          data: res.body
        };
      }

      case 'bus.ack': {
        const ackPayload: Record<string, unknown> = {};
        if (typeof params.cursor === 'string' && params.cursor.trim()) {
          ackPayload.cursor = params.cursor.trim();
        } else if (typeof params.seq === 'number' && Number.isFinite(params.seq)) {
          ackPayload.seq = Math.trunc(params.seq);
        }
        const res = await fetchJsonBridge(
          fetchFn,
          `/api/plugins/${encodedId}/bridge/bus/ack`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(ackPayload)
          }
        );
        if (!res.ok) {
          const errObj = (res.body.error as { code?: string; message?: string } | undefined) ?? {};
          return makeErrorResponse(
            requestId,
            errObj.code ?? `HTTP_${res.status}`,
            errObj.message ?? 'Failed to acknowledge DataBus cursor.'
          );
        }
        return {
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:response',
          requestId,
          ok: true,
          data: res.body
        };
      }

      case 'member.status': {
        const res = await fetchJsonBridge(
          fetchFn,
          `/api/plugins/${encodedId}/bridge/member/status`
        );
        if (!res.ok) {
          const errObj = (res.body.error as { code?: string; message?: string } | undefined) ?? {};
          return makeErrorResponse(
            requestId,
            errObj.code ?? `HTTP_${res.status}`,
            errObj.message ?? '读取会员状态失败'
          );
        }
        return {
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:response',
          requestId,
          ok: true,
          data: res.body
        };
      }

      case 'member.cloudRequest': {
        if (!isMemberPluginId(plugin.id)) {
          return makeErrorResponse(
            requestId,
            'NOT_A_MEMBER_PLUGIN',
            'Only member-* plugins can invoke member.cloudRequest.'
          );
        }
        if (memberEntitlement?.readOnly) {
          return makeErrorResponse(
            requestId,
            'MEMBERSHIP_READ_ONLY',
            memberEntitlement.message || '会员已到期，云端功能已暂停，本地历史数据保留只读。'
          );
        }
        const action = typeof params.action === 'string' ? params.action.trim() : '';
        if (!action) {
          return makeErrorResponse(
            requestId,
            'VALIDATION_ERROR',
            'Missing "action" path for member.cloudRequest.'
          );
        }
        const res = await fetchJsonBridge(
          fetchFn,
          `/api/plugins/${encodedId}/bridge/member/cloud`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action,
              method: params.method === 'GET' ? 'GET' : 'POST',
              ...(params.query && typeof params.query === 'object' ? { query: params.query } : {}),
              ...(params.body && typeof params.body === 'object' ? { body: params.body } : {})
            })
          }
        );
        if (!res.ok) {
          const errObj = (res.body.error as { code?: string; message?: string } | undefined) ?? {};
          const msg =
            typeof res.body.error === 'string'
              ? res.body.error
              : errObj.message ?? '调用会员云端接口失败';
          const code =
            typeof res.body.code === 'string'
              ? res.body.code
              : errObj.code ?? `HTTP_${res.status}`;
          return makeErrorResponse(requestId, code, msg);
        }
        return {
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:response',
          requestId,
          ok: true,
          data: res.body
        };
      }

      default:
        return makeErrorResponse(
          requestId,
          'UNSUPPORTED_ACTION',
          `Unsupported bridge action "${String((request as { action?: unknown }).action)}".`
        );
    }
  } catch (err) {
    return makeErrorResponse(
      requestId,
      'BRIDGE_ERROR',
      err instanceof Error ? err.message : 'Unexpected plugin bridge error.'
    );
  }
}
