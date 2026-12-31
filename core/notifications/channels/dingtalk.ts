import crypto from 'node:crypto';
import { redactSecretsFromText } from '../../connectors/secrets.js';
import type { NotificationChannelDelivery, NotificationLevel } from '../types.js';

export interface DingtalkDeliveryPayload {
  title: string;
  body: string;
  level: NotificationLevel;
  category: string;
  url?: string;
}

export interface DingtalkWebhookSendOptions {
  webhookUrl: string;
  webhookSecret?: string;
  keyword?: string;
  payload: DingtalkDeliveryPayload;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  nowMs?: number;
}

/**
 * DingTalk custom group robot signing spec:
 * stringToSign = `${timestampMs}\n${secret}`
 * sign = base64(HMAC-SHA256(key = secret, data = stringToSign))
 */
export function computeDingtalkWebhookSign(timestampMs: string, secret: string): string {
  const stringToSign = `${timestampMs}\n${secret}`;
  return crypto.createHmac('sha256', secret).update(stringToSign, 'utf8').digest('base64');
}

export function appendDingtalkSignatureToUrl(
  webhookUrl: string,
  secret: string,
  timestampMs: string
): string {
  const url = new URL(webhookUrl);
  const sign = computeDingtalkWebhookSign(timestampMs, secret);
  url.searchParams.set('timestamp', timestampMs);
  url.searchParams.set('sign', sign);
  return url.toString();
}

function resolveDingtalkLevelBadge(level: NotificationLevel): string {
  switch (level) {
    case 'urgent':
      return '🚨 紧急';
    case 'warning':
      return '⚠️ 提醒';
    case 'success':
      return '✅ 完成';
    default:
      return '🔔 通知';
  }
}

export function buildDingtalkPayload(
  payload: DingtalkDeliveryPayload,
  keyword?: string
): Record<string, unknown> {
  const cleanKeyword = keyword?.trim() ?? '';
  const hasKeyword =
    !cleanKeyword ||
    payload.title.includes(cleanKeyword) ||
    payload.body.includes(cleanKeyword);
  const displayTitle = hasKeyword ? payload.title : `[${cleanKeyword}] ${payload.title}`;
  const markdownText = [
    `### ${resolveDingtalkLevelBadge(payload.level)} · ${displayTitle}`,
    payload.body,
    `> C-Zero LifeOS · ${payload.category}`
  ].join('\n\n');

  if (payload.url) {
    return {
      msgtype: 'actionCard',
      actionCard: {
        title: displayTitle,
        text: markdownText,
        singleTitle: '打开工作台查看',
        singleURL: payload.url
      }
    };
  }

  return {
    msgtype: 'markdown',
    markdown: {
      title: displayTitle,
      text: markdownText
    }
  };
}

function resolveDingtalkErrorHint(errcode: number | undefined, errmsg: string): string | undefined {
  if (errcode === 310000) {
    if (errmsg.includes('sign')) {
      return '钉钉加签校验失败：请确认「加签密钥（SEC 开头）」填写正确，并核对本机系统时间误差不超过 1 小时。';
    }
    if (errmsg.includes('keywords')) {
      return '未命中钉钉机器人「自定义关键词」安全设置：请在下方「自定义关键词」中填写你在钉钉机器人中设置的关键词。';
    }
    if (errmsg.includes('ip')) {
      return '当前出口 IP 不在钉钉机器人的 IP 白名单内，建议改用「加签」安全设置。';
    }
    return '未通过钉钉群机器人安全校验（errcode 310000）：请检查加签密钥、自定义关键词或 IP 白名单设置。';
  }
  if (errcode === 300001) {
    return '钉钉 Webhook access_token 无效或机器人已删除，请重新复制群机器人 Webhook URL。';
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

export async function sendDingtalkWebhook(
  options: DingtalkWebhookSendOptions
): Promise<NotificationChannelDelivery> {
  const startedAt = Date.now();
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const secretMap: Record<string, string> = {
    webhookUrl: options.webhookUrl,
    ...(options.webhookSecret ? { webhookSecret: options.webhookSecret } : {})
  };

  try {
    let targetUrl = options.webhookUrl;
    if (options.webhookSecret && options.webhookSecret.trim().length > 0) {
      const ts = String(options.nowMs ?? Date.now());
      targetUrl = appendDingtalkSignatureToUrl(
        options.webhookUrl,
        options.webhookSecret.trim(),
        ts
      );
    }

    const bodyObj = buildDingtalkPayload(options.payload, options.keyword);
    const res = await fetchWithTimeout(
      fetchFn,
      targetUrl,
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

    const errcode = typeof parsed.errcode === 'number' ? parsed.errcode : undefined;
    const errmsg = typeof parsed.errmsg === 'string' ? parsed.errmsg : '';
    const ok = res.ok && (errcode === 0 || errcode === undefined);
    const durationMs = Math.max(0, Date.now() - startedAt);

    if (ok) {
      return {
        channelId: 'dingtalk',
        mode: 'webhook',
        ok: true,
        statusCode: res.status,
        durationMs,
        summary: '已通过钉钉群机器人推送'
      };
    }

    const rawErr = `钉钉群机器人返回错误（${errcode ?? res.status}）${errmsg ? `：${errmsg}` : ''}`;
    return {
      channelId: 'dingtalk',
      mode: 'webhook',
      ok: false,
      statusCode: res.status,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap),
      errorHint: resolveDingtalkErrorHint(errcode, errmsg)
    };
  } catch (err) {
    const durationMs = Math.max(0, Date.now() - startedAt);
    const rawErr = `请求钉钉群机器人失败：${err instanceof Error ? err.message : String(err)}`;
    return {
      channelId: 'dingtalk',
      mode: 'webhook',
      ok: false,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap)
    };
  }
}
