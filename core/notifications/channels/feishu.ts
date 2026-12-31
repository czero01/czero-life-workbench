import crypto from 'node:crypto';
import { redactSecretsFromText } from '../../connectors/secrets.js';
import {
  DEFAULT_FEISHU_API_BASE,
  type FeishuReceiveIdType,
  type NotificationChannelDelivery,
  type NotificationLevel
} from '../types.js';

export interface FeishuDeliveryPayload {
  title: string;
  body: string;
  level: NotificationLevel;
  category: string;
  url?: string;
  timestampIso: string;
}

export interface FeishuWebhookSendOptions {
  webhookUrl: string;
  webhookSecret?: string;
  payload: FeishuDeliveryPayload;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  nowSec?: number;
}

export interface FeishuAppSendOptions {
  appId: string;
  appSecret: string;
  apiBaseUrl?: string;
  receiveId: string;
  receiveIdType?: FeishuReceiveIdType;
  payload: FeishuDeliveryPayload;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  nowMs?: number;
}

interface CachedTenantToken {
  token: string;
  expiresAtMs: number;
}

const tenantTokenCache = new Map<string, CachedTenantToken>();

export function clearFeishuTenantTokenCache(): void {
  tenantTokenCache.clear();
}

/**
 * Feishu custom group bot signing spec:
 * stringToSign = `${timestampSec}\n${secret}`
 * sign = base64(HMAC-SHA256(key = stringToSign, data = ""))
 */
export function computeFeishuWebhookSign(timestampSec: string, secret: string): string {
  const stringToSign = `${timestampSec}\n${secret}`;
  return crypto.createHmac('sha256', stringToSign).update('').digest('base64');
}

function resolveFeishuCardHeaderTemplate(level: NotificationLevel): string {
  switch (level) {
    case 'urgent':
      return 'red';
    case 'warning':
      return 'orange';
    case 'success':
      return 'green';
    default:
      return 'blue';
  }
}

function resolveLevelBadge(level: NotificationLevel): string {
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

export function buildFeishuInteractiveCard(
  payload: FeishuDeliveryPayload
): Record<string, unknown> {
  const elements: Array<Record<string, unknown>> = [
    {
      tag: 'markdown',
      content: payload.body
    }
  ];

  if (payload.url) {
    elements.push({
      tag: 'action',
      actions: [
        {
          tag: 'button',
          text: {
            tag: 'plain_text',
            content: '打开工作台查看'
          },
          type: 'primary',
          url: payload.url
        }
      ]
    });
  }

  elements.push({
    tag: 'note',
    elements: [
      {
        tag: 'plain_text',
        content: `C-Zero LifeOS · ${resolveLevelBadge(payload.level)} · ${payload.category}`
      }
    ]
  });

  return {
    config: {
      wide_screen_mode: true
    },
    header: {
      template: resolveFeishuCardHeaderTemplate(payload.level),
      title: {
        tag: 'plain_text',
        content: payload.title
      }
    },
    elements
  };
}

function resolveFeishuAppError(
  code: number | undefined,
  statusCode: number | undefined,
  msg: string,
  appId: string
): { error: string; errorHint?: string } {
  const consoleUrl = `https://open.feishu.cn/app/${encodeURIComponent(appId)}`;
  const authUrl = `${consoleUrl}/auth`;
  const versionUrl = `${consoleUrl}/version/create`;

  switch (code) {
    case 99991672:
      return {
        error:
          '飞书应用发消息权限未生效（99991672）：未开通应用身份权限 im:message:send_as_bot，或开通后尚未发布新版本。',
        errorHint: `请打开 ${authUrl} → 点击「开通权限」→ 在左侧「应用身份权限」下搜索并开通 im:message:send_as_bot（以应用的身份发消息）；然后打开 ${versionUrl} 创建新版本（如 1.0.1）并发布上线。如果刚才已勾选权限但未发布新版本，飞书仍会报此错误。`
      };
    case 230006:
      return {
        error: '飞书应用尚未启用「机器人」能力或开启后未发布生效（230006）。',
        errorHint: `请打开 ${consoleUrl}/capability → 在「添加应用能力」中添加「机器人」，再打开 ${versionUrl} 创建新版本并发布上线。`
      };
    case 230027:
      return {
        error: '当前接收人不在飞书应用的「可用范围」内（230027）。',
        errorHint: `请打开 ${versionUrl} → 确认「可用范围」包含本人（或目标接收人），保存后申请线上发布。`
      };
    case 230002:
    case 230013:
      return {
        error: `飞书机器人尚未加入目标群聊（${code}）。`,
        errorHint:
          '请先在飞书群设置中添加该应用机器人；如果要发给自己私聊，请清空「高级设置」中的自定义接收人 ID。'
      };
    case 230001:
      return {
        error: `飞书接收人 ID 或类型无效（230001）${msg ? `：${msg}` : ''}。`,
        errorHint:
          '请检查自定义接收人 ID 与类型是否匹配（私聊 open_id 以 ou_ 开头，群聊 chat_id 以 oc_ 开头，且需属于当前应用）；发给自己时请将自定义接收人留空。'
      };
    case 99991663:
    case 99991668:
    case 10003:
    case 10014:
      return {
        error: `飞书应用凭证校验失败（${code}）${msg ? `：${msg}` : ''}。`,
        errorHint: '请前往「同步与访问」核对飞书应用的 App ID 和 App Secret 是否正确。'
      };
    default:
      return {
        error: `飞书应用发消息失败（${code ?? statusCode ?? 'ERR'}）：${msg}`
      };
  }
}

function resolveFeishuWebhookErrorHint(code: number | undefined): string | undefined {
  switch (code) {
    case 19021:
      return '飞书群机器人加签校验失败：若飞书机器人未勾选「签名校验」，请清空下方「加签密钥」；若已勾选，请重新复制飞书中的签名密钥并确认本机系统时间准确。';
    case 19024:
      return '消息未命中飞书群机器人设置的「自定义关键词」：请在飞书机器人安全设置中关闭关键词限制或改用「签名校验」。';
    case 19022:
      return '当前出口 IP 不在飞书群机器人设置的 IP 白名单中，请在飞书机器人安全设置中调整或关闭白名单。';
    case 9499:
      return '飞书群机器人 Webhook 地址无效或机器人已被移出群聊，请在飞书群设置中重新复制完整的 Webhook 地址。';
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

export async function sendFeishuWebhook(
  options: FeishuWebhookSendOptions
): Promise<NotificationChannelDelivery> {
  const startedAt = Date.now();
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const secretMap: Record<string, string> = {
    webhookUrl: options.webhookUrl,
    ...(options.webhookSecret ? { webhookSecret: options.webhookSecret } : {})
  };

  try {
    const bodyObj: Record<string, unknown> = {
      msg_type: 'interactive',
      card: buildFeishuInteractiveCard(options.payload)
    };

    if (options.webhookSecret && options.webhookSecret.trim().length > 0) {
      const ts = String(options.nowSec ?? Math.floor(Date.now() / 1000));
      bodyObj.timestamp = ts;
      bodyObj.sign = computeFeishuWebhookSign(ts, options.webhookSecret.trim());
    }

    const res = await fetchWithTimeout(
      fetchFn,
      options.webhookUrl,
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

    const code =
      typeof parsed.code === 'number'
        ? parsed.code
        : typeof parsed.StatusCode === 'number'
          ? parsed.StatusCode
          : undefined;
    const msg =
      typeof parsed.msg === 'string'
        ? parsed.msg
        : typeof parsed.StatusMessage === 'string'
          ? parsed.StatusMessage
          : '';

    const ok = res.ok && (code === 0 || code === undefined);
    const durationMs = Math.max(0, Date.now() - startedAt);
    if (ok) {
      return {
        channelId: 'feishu',
        mode: 'webhook',
        ok: true,
        statusCode: res.status,
        durationMs,
        summary: '已通过飞书群机器人推送'
      };
    }

    const rawErr = `飞书群机器人返回错误（${code ?? res.status}）${msg ? `：${msg}` : ''}`;
    return {
      channelId: 'feishu',
      mode: 'webhook',
      ok: false,
      statusCode: res.status,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap),
      errorHint: resolveFeishuWebhookErrorHint(code)
    };
  } catch (err) {
    const durationMs = Math.max(0, Date.now() - startedAt);
    const rawErr = `请求飞书群机器人失败：${err instanceof Error ? err.message : String(err)}`;
    return {
      channelId: 'feishu',
      mode: 'webhook',
      ok: false,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap)
    };
  }
}

async function getFeishuTenantAccessToken(params: {
  apiBaseUrl: string;
  appId: string;
  appSecret: string;
  fetchFn: typeof fetch;
  timeoutMs: number;
  nowMs: number;
  bypassCache?: boolean;
}): Promise<{ ok: true; token: string } | { ok: false; statusCode?: number; code?: number; message: string }> {
  const secretHash = crypto.createHash('sha256').update(params.appSecret).digest('hex').slice(0, 12);
  const cacheKey = `${params.apiBaseUrl}|${params.appId}|${secretHash}`;

  if (!params.bypassCache) {
    const cached = tenantTokenCache.get(cacheKey);
    if (cached && cached.expiresAtMs - 120_000 > params.nowMs) {
      return { ok: true, token: cached.token };
    }
  }

  const res = await fetchWithTimeout(
    params.fetchFn,
    `${params.apiBaseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        app_id: params.appId,
        app_secret: params.appSecret
      })
    },
    params.timeoutMs
  );

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }

  const code = typeof parsed.code === 'number' ? parsed.code : undefined;
  const token = typeof parsed.tenant_access_token === 'string' ? parsed.tenant_access_token : '';
  const expireSec = typeof parsed.expire === 'number' && parsed.expire > 0 ? parsed.expire : 7200;

  if (!res.ok || (code !== undefined && code !== 0) || !token) {
    return {
      ok: false,
      statusCode: res.status,
      code,
      message: String(parsed.msg ?? `HTTP ${res.status}`)
    };
  }

  tenantTokenCache.set(cacheKey, {
    token,
    expiresAtMs: params.nowMs + expireSec * 1000
  });
  return { ok: true, token };
}

export async function sendFeishuAppMessage(
  options: FeishuAppSendOptions
): Promise<NotificationChannelDelivery> {
  const startedAt = Date.now();
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;
  const nowMs = options.nowMs ?? Date.now();
  const apiBaseUrl = (options.apiBaseUrl?.trim() || DEFAULT_FEISHU_API_BASE).replace(/\/+$/, '');
  const receiveIdType: FeishuReceiveIdType = options.receiveIdType ?? 'open_id';
  const secretMap: Record<string, string> = {
    appSecret: options.appSecret
  };

  try {
    const attemptSend = async (bypassCache: boolean) => {
      const tokenResult = await getFeishuTenantAccessToken({
        apiBaseUrl,
        appId: options.appId,
        appSecret: options.appSecret,
        fetchFn,
        timeoutMs,
        nowMs,
        bypassCache
      });
      if (!tokenResult.ok) {
        return {
          ok: false as const,
          statusCode: tokenResult.statusCode,
          code: tokenResult.code,
          msg: `获取飞书 tenant_access_token 失败：${tokenResult.message}`
        };
      }

      const card = buildFeishuInteractiveCard(options.payload);
      const endpoint = `${apiBaseUrl}/open-apis/im/v1/messages?receive_id_type=${encodeURIComponent(receiveIdType)}`;
      const res = await fetchWithTimeout(
        fetchFn,
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            Authorization: `Bearer ${tokenResult.token}`
          },
          body: JSON.stringify({
            receive_id: options.receiveId,
            msg_type: 'interactive',
            content: JSON.stringify(card)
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

      const code = typeof parsed.code === 'number' ? parsed.code : undefined;
      const msg = typeof parsed.msg === 'string' ? parsed.msg : '';
      if (res.ok && code === 0) {
        return { ok: true as const, statusCode: res.status };
      }
      return {
        ok: false as const,
        statusCode: res.status,
        code,
        msg: msg || `HTTP ${res.status}`
      };
    };

    let result = await attemptSend(false);
    // Retry once with fresh tenant token if token expired
    if (!result.ok && (result.code === 99991663 || result.code === 99991668)) {
      result = await attemptSend(true);
    }

    const durationMs = Math.max(0, Date.now() - startedAt);
    if (result.ok) {
      return {
        channelId: 'feishu',
        mode: 'feishu-sync-app',
        ok: true,
        statusCode: result.statusCode,
        durationMs,
        summary:
          receiveIdType === 'chat_id'
            ? '已通过飞书应用发送到指定群聊'
            : '已复用飞书同步应用私聊直发'
      };
    }

    const diagnosed = resolveFeishuAppError(
      result.code,
      result.statusCode,
      result.msg,
      options.appId
    );
    return {
      channelId: 'feishu',
      mode: 'feishu-sync-app',
      ok: false,
      statusCode: result.statusCode,
      durationMs,
      error: redactSecretsFromText(diagnosed.error, secretMap),
      errorHint: diagnosed.errorHint
    };
  } catch (err) {
    const durationMs = Math.max(0, Date.now() - startedAt);
    const rawErr = `请求飞书开放平台失败：${err instanceof Error ? err.message : String(err)}`;
    return {
      channelId: 'feishu',
      mode: 'feishu-sync-app',
      ok: false,
      durationMs,
      error: redactSecretsFromText(rawErr, secretMap)
    };
  }
}
