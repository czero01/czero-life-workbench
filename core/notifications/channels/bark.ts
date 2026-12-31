import { redactSecretsFromText } from '../../connectors/secrets.js';
import {
  DEFAULT_BARK_SERVER_URL,
  type BarkLevelMode,
  type NotificationChannelDelivery,
  type NotificationLevel
} from '../types.js';

export interface BarkDeliveryPayload {
  title: string;
  body: string;
  level: NotificationLevel;
  category: string;
  url?: string;
}

export interface BarkSendOptions {
  deviceKeyOrUrl: string;
  serverUrl?: string;
  group?: string;
  sound?: string;
  levelMode?: BarkLevelMode;
  payload: BarkDeliveryPayload;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Users often paste either a bare Bark Device Key ("aBcDeF12345") OR the full sample URL
 * copied from Bark App ("https://api.day.app/aBcDeF12345/这里改成你自己的推送内容").
 * Normalize both cleanly so setup never fails due to paste format.
 */
export function normalizeBarkCredentials(
  rawInput: string,
  fallbackServerUrl: string = DEFAULT_BARK_SERVER_URL
): { serverUrl: string; deviceKey: string } {
  const trimmed = rawInput.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const segments = parsed.pathname.split('/').filter(Boolean);
      const deviceKey = segments[0] ?? '';
      return {
        serverUrl: parsed.origin,
        deviceKey
      };
    } catch {
      // fall through to bare key
    }
  }

  return {
    serverUrl: (fallbackServerUrl.trim() || DEFAULT_BARK_SERVER_URL).replace(/\/+$/, ''),
    deviceKey: trimmed.replace(/^\/+|\/+$/g, '')
  };
}

function resolveBarkLevel(
  level: NotificationLevel,
  mode: BarkLevelMode = 'auto'
): 'active' | 'timeSensitive' | 'passive' {
  if (mode !== 'auto') return mode;
  if (level === 'urgent') return 'timeSensitive';
  return 'active';
}

function resolveBarkErrorHint(code: number | undefined, status: number): string | undefined {
  if (code === 400 || status === 400 || status === 404) {
    return 'Bark 推送密钥（Device Key）无效或已被重置：请打开手机 Bark App，直接复制首页显示的推送地址或 Device Key 重新粘贴。';
  }
  if (status === 429) {
    return '触发了 Bark 公共服务器频率限制，请稍后重试或填写自建 Bark 服务器地址。';
  }
  return undefined;
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function sendBarkNotification(
  options: BarkSendOptions
): Promise<NotificationChannelDelivery> {
  const startedAt = Date.now();
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const { serverUrl, deviceKey } = normalizeBarkCredentials(
    options.deviceKeyOrUrl,
    options.serverUrl
  );
  const secretMap = {
    raw: options.deviceKeyOrUrl,
    ...(deviceKey ? { deviceKey } : {})
  };

  if (!deviceKey) {
    return {
      channelId: 'bark',
      mode: 'apns-push',
      ok: false,
      durationMs: 0,
      error: 'Bark Device Key 无效或为空，请从 Bark App 首页复制推送地址或 Device Key。'
    };
  }

  try {
    const bodyObj: Record<string, unknown> = {
      device_key: deviceKey,
      title: options.payload.title,
      body: options.payload.body,
      group: options.group?.trim() || 'C-Zero LifeOS',
      level: resolveBarkLevel(options.payload.level, options.levelMode)
    };
    if (options.sound && options.sound.trim().length > 0) {
      bodyObj.sound = options.sound.trim();
    }
    if (options.payload.url) {
      bodyObj.url = options.payload.url;
    }

    const res = await fetchWithTimeout(
      fetchFn,
      `${serverUrl}/push`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(bodyObj)
      },
      timeoutMs
    );

    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = {};
    }

    const code = typeof parsed.code === 'number' ? parsed.code : undefined;
    const message = typeof parsed.message === 'string' ? parsed.message : '';
    const ok = res.ok && (code === 200 || code === undefined);
    const durationMs = Math.max(0, Date.now() - startedAt);

    if (ok) {
      return {
        channelId: 'bark',
        mode: 'apns-push',
        ok: true,
        statusCode: res.status,
        durationMs,
        summary: '已通过 Bark（APNs）推送至苹果设备'
      };
    }

    const rawErr = `Bark 返回错误（${code ?? res.status}）${message ? `：${message}` : ''}`;
    return {
      channelId: 'bark',
      mode: 'apns-push',
      ok: false,
      statusCode: res.status,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap),
      errorHint: resolveBarkErrorHint(code, res.status)
    };
  } catch (err) {
    const durationMs = Math.max(0, Date.now() - startedAt);
    const rawErr = `请求 Bark 服务失败：${err instanceof Error ? err.message : String(err)}`;
    return {
      channelId: 'bark',
      mode: 'apns-push',
      ok: false,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap)
    };
  }
}
