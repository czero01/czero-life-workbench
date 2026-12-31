import { redactSecretsFromText } from '../../connectors/secrets.js';
import {
  DEFAULT_NTFY_SERVER_URL,
  type NotificationChannelDelivery,
  type NotificationLevel
} from '../types.js';

export interface NtfyDeliveryPayload {
  title: string;
  body: string;
  level: NotificationLevel;
  category: string;
  url?: string;
}

export interface NtfySendOptions {
  serverUrl?: string;
  topic: string;
  accessToken?: string;
  payload: NtfyDeliveryPayload;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

function resolveNtfyPriority(level: NotificationLevel): number {
  switch (level) {
    case 'urgent':
      return 5;
    case 'warning':
      return 4;
    default:
      return 3;
  }
}

function resolveNtfyTags(level: NotificationLevel): string[] {
  switch (level) {
    case 'urgent':
      return ['rotating_light'];
    case 'warning':
      return ['warning'];
    case 'success':
      return ['white_check_mark'];
    default:
      return ['bell'];
  }
}

function resolveNtfyErrorHint(status: number): string | undefined {
  if (status === 401 || status === 403) {
    return '该 ntfy 频道需要鉴权，请在下方填写 Access Token（tk_ 开头），或更换一个未受保护的随机私密 Topic。';
  }
  if (status === 429) {
    return '触发了 ntfy.sh 公共服务器限流（免费约 250 条/天），请稍后重试或配置自建 ntfy 服务器地址。';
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

/**
 * Publishes via ntfy's official JSON root endpoint (`POST ${serverUrl}`),
 * which natively supports full UTF-8 Chinese titles & emojis without RFC 2047 header encoding issues.
 */
export async function sendNtfyNotification(
  options: NtfySendOptions
): Promise<NotificationChannelDelivery> {
  const startedAt = Date.now();
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const serverUrl = (options.serverUrl?.trim() || DEFAULT_NTFY_SERVER_URL).replace(/\/+$/, '');
  const topic = options.topic.trim().replace(/^\/+|\/+$/g, '');
  const secretMap: Record<string, string> = {
    ...(options.accessToken ? { accessToken: options.accessToken } : {})
  };

  if (!topic) {
    return {
      channelId: 'ntfy',
      mode: 'ntfy-json',
      ok: false,
      durationMs: 0,
      error: '尚未填写 ntfy 订阅频道（Topic）。'
    };
  }

  try {
    const bodyObj: Record<string, unknown> = {
      topic,
      title: options.payload.title,
      message: options.payload.body,
      priority: resolveNtfyPriority(options.payload.level),
      tags: resolveNtfyTags(options.payload.level)
    };
    if (options.payload.url) {
      bodyObj.click = options.payload.url;
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json; charset=utf-8'
    };
    if (options.accessToken && options.accessToken.trim().length > 0) {
      headers.Authorization = `Bearer ${options.accessToken.trim()}`;
    }

    const res = await fetchWithTimeout(
      fetchFn,
      serverUrl,
      {
        method: 'POST',
        headers,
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

    const durationMs = Math.max(0, Date.now() - startedAt);
    if (res.ok) {
      return {
        channelId: 'ntfy',
        mode: 'ntfy-json',
        ok: true,
        statusCode: res.status,
        durationMs,
        summary: '已通过 ntfy 推送至已订阅端'
      };
    }

    const errText =
      typeof parsed.error === 'string' && parsed.error
        ? parsed.error
        : text.slice(0, 200) || `HTTP ${res.status}`;
    const rawErr = `ntfy 返回错误（${res.status}）：${errText}`;
    return {
      channelId: 'ntfy',
      mode: 'ntfy-json',
      ok: false,
      statusCode: res.status,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap),
      errorHint: resolveNtfyErrorHint(res.status)
    };
  } catch (err) {
    const durationMs = Math.max(0, Date.now() - startedAt);
    const rawErr = `请求 ntfy 服务失败：${err instanceof Error ? err.message : String(err)}`;
    return {
      channelId: 'ntfy',
      mode: 'ntfy-json',
      ok: false,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap)
    };
  }
}
