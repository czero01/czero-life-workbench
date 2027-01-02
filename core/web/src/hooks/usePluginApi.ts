import type { AccentToken } from '../../../schema/ids.js';
import type { CardSize } from '../../../schema/layout.js';
import type { MoldId } from '../../../schema/molds.js';
import type {
  PluginHealthResult,
  PluginNavSlot,
  PluginRestartResult,
  PluginWakeResult,
  PluginWorkspaceKind,
  ResolvedPlugin
} from '../../../schema/plugin.js';

export interface PluginCardRegistrationInput {
  id: string;
  title: string;
  subtitle?: string;
  mold: MoldId;
  defaultSize?: CardSize;
  homeFeatured?: boolean;
  description?: string;
}

export interface RegisterPluginRequest {
  id: string;
  name: string;
  version?: string;
  icon?: string;
  accentToken?: AccentToken;
  description: string;
  slots: {
    nav: PluginNavSlot;
    navLabel?: string;
    navOrder?: number;
    workspace?: {
      kind: PluginWorkspaceKind;
      url?: string;
      healthUrl?: string;
      useProxy?: boolean;
      autoStart?: boolean;
      offlineHint?: string;
      openExternalLabel?: string;
    };
    bentoCards?: PluginCardRegistrationInput[];
    kb?: {
      enabled: boolean;
      defaultSourceType?: string;
      defaultTags?: string[];
    };
  };
  enabled?: boolean;
  autoPlaceOnBento?: boolean;
}

export interface UpdatePluginRequest {
  enabled?: boolean;
  name?: string;
  description?: string;
  icon?: string;
  accentToken?: AccentToken;
  nav?: PluginNavSlot;
  navLabel?: string | null;
  url?: string;
  healthUrl?: string | null;
  useProxy?: boolean;
  autoStart?: boolean;
  offlineHint?: string | null;
  bentoCards?: PluginCardRegistrationInput[];
}

export interface PluginsListResponse {
  ok: true;
  plugins: ResolvedPlugin[];
  warnings: string[];
}

export interface RegisterPluginResponse {
  ok: true;
  plugin: ResolvedPlugin;
  ingestToken: string;
  layoutSynced: boolean;
}

export interface UpdatePluginResponse {
  ok: true;
  plugin: ResolvedPlugin;
  layoutSynced: boolean;
}

export interface RotatePluginTokenResponse {
  ok: true;
  plugin: ResolvedPlugin;
  ingestToken: string;
}

export interface RevokePluginTokenResponse {
  ok: true;
  plugin: ResolvedPlugin;
}

async function parseApiError(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `${fallback} (${res.status})`;
    const parsed = JSON.parse(text) as {
      message?: string;
      error?: string | { message?: string };
    };
    if (typeof parsed.error === 'object' && parsed.error?.message) {
      return parsed.error.message;
    }
    if (typeof parsed.error === 'string') {
      return parsed.error;
    }
    if (parsed.message) {
      return parsed.message;
    }
    return `${fallback} (${res.status}): ${text.slice(0, 180)}`;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

const NETWORK_ERROR_MESSAGE =
  '无法连接到工作台服务，请确认手机与电脑仍在同一 Wi-Fi；如刚重启桌面端，请刷新页面或重新扫码后再试。';

function isTransientNetworkFetchError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError') return false;
  const msg = err.message.toLowerCase();
  return (
    err instanceof TypeError ||
    msg.includes('load failed') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('the internet connection appears to be offline')
  );
}

export async function fetchPlugins(): Promise<PluginsListResponse> {
  const res = await fetch('/api/plugins', {
    cache: 'no-store',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(await parseApiError(res, '加载板块列表失败'));
  }
  return (await res.json()) as PluginsListResponse;
}

export async function registerPluginApi(
  payload: RegisterPluginRequest
): Promise<RegisterPluginResponse> {
  const res = await fetch('/api/plugins', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    throw new Error(await parseApiError(res, '注册板块失败'));
  }
  return (await res.json()) as RegisterPluginResponse;
}

export async function updatePluginApi(
  pluginId: string,
  patch: UpdatePluginRequest
): Promise<UpdatePluginResponse> {
  const encodedId = encodeURIComponent(pluginId);
  const body = JSON.stringify(patch);
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };

  let res: Response;
  try {
    res = await fetch(`/api/plugins/${encodedId}`, {
      method: 'PATCH',
      cache: 'no-store',
      headers,
      body
    });
  } catch (err) {
    if (!isTransientNetworkFetchError(err)) {
      throw err;
    }
    // iOS Safari / WeChat WKWebView can fail non-idempotent PATCH with "TypeError: Load failed"
    // on a stale keep-alive socket or restrictive LAN proxy. Retry once over POST /update.
    try {
      res = await fetch(`/api/plugins/${encodedId}/update`, {
        method: 'POST',
        cache: 'no-store',
        headers,
        body
      });
    } catch (retryErr) {
      if (isTransientNetworkFetchError(retryErr)) {
        throw new Error(NETWORK_ERROR_MESSAGE);
      }
      throw retryErr;
    }
  }
  if (!res.ok) {
    throw new Error(await parseApiError(res, '更新板块配置失败'));
  }
  return (await res.json()) as UpdatePluginResponse;
}

export async function deletePluginApi(
  pluginId: string,
  source: ResolvedPlugin['source'] = 'registered'
): Promise<{ ok: true; pluginId: string }> {
  const query = source === 'registered' ? '' : `?source=${source}`;
  const res = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}${query}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(await parseApiError(res, '删除插件失败'));
  }
  return (await res.json()) as { ok: true; pluginId: string };
}

export async function rotatePluginTokenApi(
  pluginId: string
): Promise<RotatePluginTokenResponse> {
  const res = await fetch(
    `/api/plugins/${encodeURIComponent(pluginId)}/token/rotate`,
    {
      method: 'POST',
      headers: { Accept: 'application/json' }
    }
  );
  if (!res.ok) {
    throw new Error(await parseApiError(res, '重置板块 Token 失败'));
  }
  return (await res.json()) as RotatePluginTokenResponse;
}

export async function revokePluginTokenApi(
  pluginId: string
): Promise<RevokePluginTokenResponse> {
  const res = await fetch(
    `/api/plugins/${encodeURIComponent(pluginId)}/token`,
    {
      method: 'DELETE',
      headers: { Accept: 'application/json' }
    }
  );
  if (!res.ok) {
    throw new Error(await parseApiError(res, '关闭板块 Token 失败'));
  }
  return (await res.json()) as RevokePluginTokenResponse;
}

export async function checkPluginHealthApi(
  pluginId: string
): Promise<PluginHealthResult> {
  const res = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}/health`, {
    cache: 'no-store',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(await parseApiError(res, '探测板块状态失败'));
  }
  return (await res.json()) as PluginHealthResult;
}

export async function restartPluginServiceApi(
  pluginId: string
): Promise<PluginRestartResult> {
  const res = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}/restart`, {
    method: 'POST',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(await parseApiError(res, '重启插件本地服务失败'));
  }
  return (await res.json()) as PluginRestartResult;
}

export async function wakePluginServiceApi(
  pluginId: string
): Promise<PluginWakeResult> {
  const res = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}/wake`, {
    method: 'POST',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(await parseApiError(res, '自动唤起插件本地服务失败'));
  }
  return (await res.json()) as PluginWakeResult;
}

export function buildPluginIngestCurlExample(
  plugin: ResolvedPlugin,
  token = '<YOUR_PLUGIN_TOKEN>'
): string {
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://127.0.0.1:4310';
  const firstCard = plugin.manifest.slots.bentoCards[0];
  const sampleBody: Record<string, unknown> = {};
  if (firstCard) {
    sampleBody.cards = [
      {
        cardId: firstCard.id,
        operation: 'replace',
        payload:
          firstCard.mold === 'metric-trend'
            ? {
                title: firstCard.title,
                metricName: firstCard.title,
                unit: '次',
                chartType: 'line',
                points: [{ date: '12-30', value: 1200 }]
              }
            : firstCard.mold === 'markdown-note'
              ? {
                  title: firstCard.title,
                  content: '来自外部系统的最新摘要内容。',
                  tags: plugin.manifest.slots.kb?.defaultTags ?? []
                }
              : {
                  title: firstCard.title,
                  showProgress: true,
                  groups: [
                    {
                      id: 'main',
                      label: '同步事项',
                      items: [
                        {
                          id: 'item-1',
                          text: '来自外部系统的最新任务',
                          checked: false,
                          priority: 'high'
                        }
                      ]
                    }
                  ]
                }
      }
    ];
  }
  sampleBody.documents = [
    {
      externalId: `${plugin.id}-sample-1`,
      title: `${plugin.manifest.name} · 同步文档示例`,
      content: `# ${plugin.manifest.name}\n\n这里是由外部系统推送进本地知识库的 Markdown 正文。`,
      tags: plugin.manifest.slots.kb?.defaultTags ?? [plugin.manifest.name]
    }
  ];

  return `curl -X POST "${origin}${plugin.ingestEndpoint}" \\\n  -H "Authorization: Bearer ${token}" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(sampleBody, null, 2)}'`;
}

export interface PluginNotifyRequestPayload {
  title: string;
  body: string;
  level?: 'info' | 'success' | 'warning' | 'urgent';
  category?: string;
  url?: string;
  dedupeKey?: string;
  cooldownMs?: number;
  channels?: Array<'desktop' | 'bark' | 'ntfy' | 'feishu' | 'wecom' | 'dingtalk'>;
  force?: boolean;
  delayMs?: number;
  scheduleId?: string;
}

export interface PluginNotifyResponse {
  ok: boolean;
  pluginId: string;
  scheduled: boolean;
  sentCount?: number;
  failedCount?: number;
  suppressed?: boolean;
  suppressedReason?: string;
  schedule?: {
    scheduleId: string;
    title: string;
    deliverAt: string;
    delayMs: number;
  };
}

export async function sendPluginNotificationApi(
  pluginId: string,
  payload: PluginNotifyRequestPayload
): Promise<PluginNotifyResponse> {
  const res = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}/notify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    throw new Error(await parseApiError(res, '调用插件内核通知失败'));
  }
  return (await res.json()) as PluginNotifyResponse;
}

export async function cancelPluginNotificationApi(
  pluginId: string,
  scheduleId: string
): Promise<{ ok: true; pluginId: string; scheduleId: string; cancelled: boolean }> {
  const res = await fetch(
    `/api/plugins/${encodeURIComponent(pluginId)}/notify/${encodeURIComponent(scheduleId)}`,
    {
      method: 'DELETE',
      headers: { Accept: 'application/json' }
    }
  );
  if (!res.ok) {
    throw new Error(await parseApiError(res, '取消插件定时通知失败'));
  }
  return (await res.json()) as {
    ok: true;
    pluginId: string;
    scheduleId: string;
    cancelled: boolean;
  };
}
