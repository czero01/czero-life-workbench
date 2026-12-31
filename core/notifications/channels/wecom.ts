import crypto from 'node:crypto';
import { redactSecretsFromText } from '../../connectors/secrets.js';
import {
  DEFAULT_WECOM_API_BASE,
  type NotificationChannelDelivery,
  type NotificationLevel,
  type WecomAppMsgType
} from '../types.js';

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

export interface WecomAppSendOptions {
  corpId: string;
  corpSecret: string;
  agentId: string;
  toUser?: string;
  msgType?: WecomAppMsgType;
  apiBaseUrl?: string;
  payload: WecomDeliveryPayload;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  nowMs?: number;
}

interface CachedWecomToken {
  token: string;
  expiresAtMs: number;
}

const wecomTokenCache = new Map<string, CachedWecomToken>();

export function clearWecomAccessTokenCache(): void {
  wecomTokenCache.clear();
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

function resolveWecomErrorHint(errcode: number | undefined): string | undefined {
  switch (errcode) {
    case 60020:
      return '触发了企业微信自建应用「企业可信 IP」校验（errcode 60020）：家庭宽带为动态公网 IP 时，请在企微管理后台 → 应用详情 → 企业可信 IP 更新当前出口 IP，或改用不受 IP 限制的「企微群机器人 Webhook」模式。';
    case 40001:
    case 40013:
      return '企业微信 CorpID 或 CorpSecret 不正确，请核对管理后台对应自建应用的 Secret。';
    case 301002:
    case 40056:
      return '企业微信 AgentId 无效或与当前 CorpSecret 不匹配，请确认填写的是同一自建应用的纯数字 AgentId。';
    case 81013:
      return '接收人 UserID 无效或不在应用可见范围内：可填 @all 或在企微通讯录中核对账号 ID。';
    case 93000:
      return '企业微信群机器人 Webhook 地址无效或 key 已失效，请重新复制群机器人地址。';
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
      errorHint: resolveWecomErrorHint(errcode)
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

async function getWecomAccessToken(params: {
  apiBaseUrl: string;
  corpId: string;
  corpSecret: string;
  fetchFn: typeof fetch;
  timeoutMs: number;
  nowMs: number;
  bypassCache?: boolean;
}): Promise<{ ok: true; token: string } | { ok: false; statusCode?: number; errcode?: number; message: string }> {
  const secretHash = crypto.createHash('sha256').update(params.corpSecret).digest('hex').slice(0, 12);
  const cacheKey = `${params.apiBaseUrl}|${params.corpId}|${secretHash}`;

  if (!params.bypassCache) {
    const cached = wecomTokenCache.get(cacheKey);
    if (cached && cached.expiresAtMs - 120_000 > params.nowMs) {
      return { ok: true, token: cached.token };
    }
  }

  const endpoint = `${params.apiBaseUrl}/cgi-bin/gettoken?corpid=${encodeURIComponent(params.corpId)}&corpsecret=${encodeURIComponent(params.corpSecret)}`;
  const res = await fetchWithTimeout(params.fetchFn, endpoint, { method: 'GET' }, params.timeoutMs);
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }

  const errcode = typeof parsed.errcode === 'number' ? parsed.errcode : undefined;
  const token = typeof parsed.access_token === 'string' ? parsed.access_token : '';
  const expiresIn = typeof parsed.expires_in === 'number' && parsed.expires_in > 0 ? parsed.expires_in : 7200;

  if (!res.ok || (errcode !== undefined && errcode !== 0) || !token) {
    return {
      ok: false,
      statusCode: res.status,
      errcode,
      message: String(parsed.errmsg ?? `HTTP ${res.status}`)
    };
  }

  wecomTokenCache.set(cacheKey, {
    token,
    expiresAtMs: params.nowMs + expiresIn * 1000
  });
  return { ok: true, token };
}

export function buildWecomAppMessageBody(params: {
  agentIdNum: number;
  toUser: string;
  msgType: WecomAppMsgType;
  payload: WecomDeliveryPayload;
}): Record<string, unknown> {
  const { agentIdNum, toUser, payload } = params;
  // textcard requires a valid non-empty URL; fall back cleanly to text when no URL is configured
  const effectiveMsgType: WecomAppMsgType =
    params.msgType === 'textcard' && !payload.url ? 'text' : params.msgType;

  if (effectiveMsgType === 'textcard' && payload.url) {
    const descLines = [
      `<div class="normal">${payload.body.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>`,
      `<div class="gray">C-Zero LifeOS · ${payload.category}</div>`
    ];
    return {
      touser: toUser,
      msgtype: 'textcard',
      agentid: agentIdNum,
      textcard: {
        title: `[${resolveWecomLevelLabel(payload.level)}] ${payload.title}`,
        description: descLines.join('\n').slice(0, 500),
        url: payload.url,
        btntxt: '打开工作台'
      }
    };
  }

  if (effectiveMsgType === 'markdown') {
    return {
      touser: toUser,
      msgtype: 'markdown',
      agentid: agentIdNum,
      markdown: {
        content: buildWecomWebhookMarkdown(payload)
      }
    };
  }

  // Default 'text': natively readable inside personal WeChat via WeCom WeChat Plugin!
  const textParts = [`[${resolveWecomLevelLabel(payload.level)}] ${payload.title}`, payload.body];
  if (payload.url) {
    textParts.push(`查看链接：${payload.url}`);
  }
  return {
    touser: toUser,
    msgtype: 'text',
    agentid: agentIdNum,
    text: {
      content: textParts.join('\n\n').slice(0, 2000)
    }
  };
}

export async function sendWecomAppMessage(
  options: WecomAppSendOptions
): Promise<NotificationChannelDelivery> {
  const startedAt = Date.now();
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const nowMs = options.nowMs ?? Date.now();
  const apiBaseUrl = (options.apiBaseUrl?.trim() || DEFAULT_WECOM_API_BASE).replace(/\/+$/, '');
  const toUser = options.toUser?.trim() || '@all';
  const msgType: WecomAppMsgType = options.msgType ?? 'text';
  const agentIdNum = Number.parseInt(options.agentId.trim(), 10);
  const secretMap = { corpSecret: options.corpSecret };

  if (!Number.isFinite(agentIdNum) || agentIdNum <= 0) {
    return {
      channelId: 'wecom',
      mode: 'app',
      ok: false,
      durationMs: 0,
      error: '企业微信 AgentId 必须为正整数（如 1000002）。'
    };
  }

  try {
    const attemptSend = async (bypassCache: boolean) => {
      const tokenRes = await getWecomAccessToken({
        apiBaseUrl,
        corpId: options.corpId,
        corpSecret: options.corpSecret,
        fetchFn,
        timeoutMs,
        nowMs,
        bypassCache
      });
      if (!tokenRes.ok) {
        return {
          ok: false as const,
          statusCode: tokenRes.statusCode,
          errcode: tokenRes.errcode,
          errmsg: `获取企业微信 access_token 失败：${tokenRes.message}`
        };
      }

      const endpoint = `${apiBaseUrl}/cgi-bin/message/send?access_token=${encodeURIComponent(tokenRes.token)}`;
      const body = buildWecomAppMessageBody({
        agentIdNum,
        toUser,
        msgType,
        payload: options.payload
      });

      const res = await fetchWithTimeout(
        fetchFn,
        endpoint,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify(body)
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
      if (res.ok && errcode === 0) {
        return { ok: true as const, statusCode: res.status };
      }
      return {
        ok: false as const,
        statusCode: res.status,
        errcode,
        errmsg: errmsg || `HTTP ${res.status}`
      };
    };

    let result = await attemptSend(false);
    // Retry once if access_token expired
    if (!result.ok && (result.errcode === 40014 || result.errcode === 42001)) {
      result = await attemptSend(true);
    }

    const durationMs = Math.max(0, Date.now() - startedAt);
    if (result.ok) {
      return {
        channelId: 'wecom',
        mode: 'app',
        ok: true,
        statusCode: result.statusCode,
        durationMs,
        summary: '已通过企业微信自建应用推送'
      };
    }

    const rawErr = `企业微信自建应用发送失败（${result.errcode ?? result.statusCode ?? 'ERR'}）：${result.errmsg}`;
    return {
      channelId: 'wecom',
      mode: 'app',
      ok: false,
      statusCode: result.statusCode,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap),
      errorHint: resolveWecomErrorHint(result.errcode)
    };
  } catch (err) {
    const durationMs = Math.max(0, Date.now() - startedAt);
    const rawErr = `请求企业微信接口失败：${err instanceof Error ? err.message : String(err)}`;
    return {
      channelId: 'wecom',
      mode: 'app',
      ok: false,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap)
    };
  }
}
