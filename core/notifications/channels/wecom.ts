import { redactSecretsFromText } from '../../connectors/secrets.js';
import type { NotificationChannelDelivery, NotificationLevel } from '../types.js';

export interface WecomDeliveryPayload {
  title: string;
  body: string;
  level: NotificationLevel;
  category: string;
  url?: string;
}

export interface WecomWebhookSendOptions {
  webhookUrl: string;
  payload: WecomDeliveryPayload;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

function resolveWecomColorTag(level: NotificationLevel): 'warning' | 'info' | 'comment' {
  if (level === 'urgent' || level === 'warning') return 'warning';
  if (level === 'success') return 'info';
  return 'comment';
}

function resolveWecomLevelLabel(level: NotificationLevel): string {
  switch (level) {
    case 'urgent':
      return '紧急';
    case 'warning':
      return '提醒';
    case 'success':
      return '完成';
    default:
      return '通知';
  }
}

export function buildWecomWebhookMarkdown(payload: WecomDeliveryPayload): string {
  const color = resolveWecomColorTag(payload.level);
  const lines = [
    `### <font color="${color}">[${resolveWecomLevelLabel(payload.level)}]</font> ${payload.title}`,
    payload.body
  ];
  if (payload.url) {
    lines.push(`[打开工作台查看](${payload.url})`);
  }
  lines.push(`> C-Zero LifeOS · ${payload.category}`);
  return lines.join('\n\n').slice(0, 3800);
}

function resolveWecomWebhookErrorHint(errcode: number | undefined): string | undefined {
  switch (errcode) {
    case 93000:
      return '企业微信群机器人 Webhook 地址无效或 key 已失效，请重新复制群机器人地址。';
    case 45009:
      return '触发了企业微信群机器人频率限制（每分钟上限 20 条），请稍后重试。';
    default:
      return undefined;
  }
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

export async function sendWecomWebhook(
  options: WecomWebhookSendOptions
): Promise<NotificationChannelDelivery> {
  const startedAt = Date.now();
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const secretMap = { webhookUrl: options.webhookUrl };

  try {
    const res = await fetchWithTimeout(
      fetchFn,
      options.webhookUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          msgtype: 'markdown',
          markdown: {
            content: buildWecomWebhookMarkdown(options.payload)
          }
        })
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

    const errcode = typeof parsed.errcode === 'number' ? parsed.errcode : undefined;
    const errmsg = typeof parsed.errmsg === 'string' ? parsed.errmsg : '';
    const ok = res.ok && (errcode === 0 || errcode === undefined);
    const durationMs = Math.max(0, Date.now() - startedAt);

    if (ok) {
      return {
        channelId: 'wecom',
        mode: 'webhook',
        ok: true,
        statusCode: res.status,
        durationMs,
        summary: '已通过企业微信群机器人推送'
      };
    }

    const rawErr = `企业微信群机器人返回错误（${errcode ?? res.status}）${errmsg ? `：${errmsg}` : ''}`;
    return {
      channelId: 'wecom',
      mode: 'webhook',
      ok: false,
      statusCode: res.status,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap),
      errorHint: resolveWecomWebhookErrorHint(errcode)
    };
  } catch (err) {
    const durationMs = Math.max(0, Date.now() - startedAt);
    const rawErr = `请求企业微信群机器人失败：${err instanceof Error ? err.message : String(err)}`;
    return {
      channelId: 'wecom',
      mode: 'webhook',
      ok: false,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap)
    };
  }
}
