import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { redactSecretsFromText } from '../../core/connectors/secrets.js';
import type {
  ConnectorAdapter,
  ConnectorSyncContext,
  ConnectorSyncOutput,
  ConnectorTestResult,
  IngestedDocument
} from '../../core/connectors/types.js';

export type WorkCollabPlatform = 'feishu' | 'dingtalk' | 'wecom';
export type WecomMode = 'standard-office' | 'enterprise-archive';

const DEFAULT_BASE_URLS: Record<WorkCollabPlatform, string> = {
  feishu: 'https://open.feishu.cn',
  dingtalk: 'https://api.dingtalk.com',
  wecom: 'https://qyapi.weixin.qq.com'
};

interface ResolvedCollabConfig {
  platform: WorkCollabPlatform;
  wecomMode: WecomMode;
  apiBaseUrl: string;
  appId: string;
  appSecret: string;
  agentId?: string;
  archiveEndpoint?: string;
  archivePrivateKey?: string;
  enableDocs: boolean;
  enableCalendar: boolean;
  enableMessages: boolean;
  chatIds: string[];
  lookbackDays: number;
}

function parseTags(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string') {
    return value
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function resolveCollabConfig(
  settings: Record<string, unknown>,
  secrets: Record<string, string>
): ResolvedCollabConfig {
  const rawPlatform = typeof settings.platform === 'string' ? settings.platform.trim().toLowerCase() : 'feishu';
  const platform: WorkCollabPlatform =
    rawPlatform === 'dingtalk' || rawPlatform === 'wecom' ? rawPlatform : 'feishu';
  const wecomMode: WecomMode =
    settings.wecomMode === 'enterprise-archive' ? 'enterprise-archive' : 'standard-office';

  const customBase =
    typeof settings.apiBaseUrl === 'string' && /^https?:\/\//i.test(settings.apiBaseUrl.trim())
      ? settings.apiBaseUrl.trim().replace(/\/+$/, '')
      : DEFAULT_BASE_URLS[platform];

  const lookbackRaw = Number(settings.lookbackDays);
  const lookbackDays =
    Number.isFinite(lookbackRaw) && lookbackRaw > 0 ? Math.min(Math.floor(lookbackRaw), 180) : 14;

  return {
    platform,
    wecomMode,
    apiBaseUrl: customBase,
    appId: typeof settings.appId === 'string' ? settings.appId.trim() : '',
    appSecret: secrets.appSecret ?? '',
    agentId: typeof settings.agentId === 'string' && settings.agentId.trim() ? settings.agentId.trim() : undefined,
    archiveEndpoint:
      typeof settings.archiveEndpoint === 'string' && /^https?:\/\//i.test(settings.archiveEndpoint.trim())
        ? settings.archiveEndpoint.trim()
        : undefined,
    archivePrivateKey: secrets.archivePrivateKey || undefined,
    enableDocs: settings.enableDocs !== false,
    enableCalendar: settings.enableCalendar !== false,
    enableMessages: settings.enableMessages !== false,
    chatIds: parseTags(settings.chatIds),
    lookbackDays
  };
}

async function fetchJson(
  url: string,
  init: RequestInit,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetchFn(url, { ...init, signal: controller.signal });
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    if (!res.ok) {
      const msg = String(parsed.msg ?? parsed.message ?? parsed.errmsg ?? `HTTP ${res.status}`);
      throw new Error(`HTTP ${res.status}: ${msg}`);
    }
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

async function getFeishuToken(cfg: ResolvedCollabConfig, fetchFn: typeof fetch): Promise<string> {
  const res = await fetchJson(
    `${cfg.apiBaseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: cfg.appId, app_secret: cfg.appSecret })
    },
    fetchFn
  );
  if (res.code !== 0 || typeof res.tenant_access_token !== 'string') {
    throw new Error(`飞书鉴权失败 (code=${String(res.code)}): ${String(res.msg ?? '未知错误')}`);
  }
  return res.tenant_access_token;
}

async function getDingtalkToken(cfg: ResolvedCollabConfig, fetchFn: typeof fetch): Promise<string> {
  const res = await fetchJson(
    `${cfg.apiBaseUrl}/v1.0/oauth2/accessToken`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appKey: cfg.appId, appSecret: cfg.appSecret })
    },
    fetchFn
  );
  if (typeof res.accessToken !== 'string' || !res.accessToken) {
    throw new Error(`钉钉鉴权失败：${String(res.message ?? '未返回 accessToken')}`);
  }
  return res.accessToken;
}

async function getWecomToken(cfg: ResolvedCollabConfig, fetchFn: typeof fetch): Promise<string> {
  const url = `${cfg.apiBaseUrl}/cgi-bin/gettoken?corpid=${encodeURIComponent(cfg.appId)}&corpsecret=${encodeURIComponent(cfg.appSecret)}`;
  const res = await fetchJson(url, { method: 'GET' }, fetchFn);
  if (res.errcode !== 0 || typeof res.access_token !== 'string') {
    throw new Error(`企业微信鉴权失败 (errcode=${String(res.errcode)}): ${String(res.errmsg ?? '未知错误')}`);
  }
  return res.access_token;
}

async function readLocalBotInbox(spaceDir: string, platform: string, nowIso: string): Promise<IngestedDocument[]> {
  const inboxDir = path.join(spaceDir, 'inbox', 'work-collab-bot');
  const docs: IngestedDocument[] = [];
  let entries;
  try {
    entries = await fs.readdir(inboxDir, { withFileTypes: true });
  } catch {
    return docs;
  }

  for (const entry of entries) {
    if (!entry.isFile() || !/\.(json|jsonl|md|txt)$/i.test(entry.name)) continue;
    try {
      const raw = await fs.readFile(path.join(inboxDir, entry.name), 'utf-8');
      if (!raw.trim()) continue;
      const hash = crypto.createHash('sha1').update(`${entry.name}:${raw}`).digest('hex').slice(0, 14);
      docs.push({
        connectorId: 'work-collab',
        sourceType: 'collab-bot-inbox',
        externalId: `collab-bot:${platform}:${hash}`,
        title: `办公机器人收件箱：${entry.name}`,
        content: raw.trim(),
        author: `${platform}-bot`,
        occurredAt: nowIso,
        tags: ['work-collab', platform, 'bot-inbox'],
        meta: { platform, fileName: entry.name }
      });
    } catch {
      // skip unreadable
    }
  }
  return docs;
}

export async function syncWorkCollab(
  settings: Record<string, unknown>,
  secrets: Record<string, string>,
  cursor: Record<string, unknown>,
  context: ConnectorSyncContext,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<ConnectorSyncOutput> {
  const cfg = resolveCollabConfig(settings, secrets);
  if (!cfg.appId || !cfg.appSecret) {
    throw new Error('办公协同凭据不完整（缺少 App ID / CorpID 或 Secret）');
  }

  const documents: IngestedDocument[] = [];
  const nextCursor: Record<string, unknown> = {
    ...(context.mode === 'full' ? {} : cursor),
    platform: cfg.platform
  };
  const sinceSec = Math.floor((context.now.getTime() - cfg.lookbackDays * 86_400_000) / 1000);
  const nowIso = context.now.toISOString();

  try {
    if (cfg.platform === 'feishu') {
      const token = await getFeishuToken(cfg, fetchFn);
      const authHeaders = { Authorization: `Bearer ${token}` };

      if (cfg.enableDocs) {
        try {
          const res = await fetchJson(
            `${cfg.apiBaseUrl}/open-apis/drive/v1/files?page_size=50`,
            { method: 'GET', headers: authHeaders },
            fetchFn
          );
          const data = (res.data ?? {}) as { files?: Array<Record<string, unknown>> };
          for (const file of data.files ?? []) {
            const fileToken = String(file.token ?? '');
            const name = String(file.name ?? '未命名飞书文档');
            if (!fileToken) continue;
            const modTs = Number(file.modified_time);
            const occurredAt = Number.isFinite(modTs) && modTs > 0 ? new Date(modTs * 1000).toISOString() : nowIso;
            documents.push({
              connectorId: 'work-collab',
              sourceType: 'collab-doc',
              externalId: `feishu:doc:${fileToken}`,
              title: `【飞书云文档】${name}`,
              content: [
                `文档名称：${name}`,
                `类型：${String(file.type ?? 'doc')}`,
                file.url ? `链接：${String(file.url)}` : '',
                file.summary ? `\n${String(file.summary)}` : ''
              ]
                .filter(Boolean)
                .join('\n'),
              author: typeof file.owner_id === 'string' ? file.owner_id : '飞书文档',
              occurredAt,
              tags: ['work-collab', 'feishu', 'doc'],
              sourceUrl: typeof file.url === 'string' ? file.url : undefined,
              meta: { platform: 'feishu', fileToken, docType: file.type }
            });
          }
        } catch {
          // Scope may not include drive permission; continue other enabled modules
        }
      }

      if (cfg.enableCalendar) {
        try {
          const endSec = Math.floor((context.now.getTime() + 30 * 86_400_000) / 1000);
          const res = await fetchJson(
            `${cfg.apiBaseUrl}/open-apis/calendar/v4/calendars/primary/events?start_time=${sinceSec}&end_time=${endSec}&page_size=50`,
            { method: 'GET', headers: authHeaders },
            fetchFn
          );
          const data = (res.data ?? {}) as { items?: Array<Record<string, unknown>> };
          for (const ev of data.items ?? []) {
            const eventId = String(ev.event_id ?? '');
            const summary = String(ev.summary ?? '未命名飞书日程');
            if (!eventId) continue;
            const startObj = (ev.start_time ?? {}) as { timestamp?: string };
            const startSec = Number(startObj.timestamp);
            const occurredAt = Number.isFinite(startSec) && startSec > 0 ? new Date(startSec * 1000).toISOString() : nowIso;
            documents.push({
              connectorId: 'work-collab',
              sourceType: 'collab-calendar',
              externalId: `feishu:event:${eventId}`,
              title: `【飞书日程】${summary}`,
              content: [
                `日程：${summary}`,
                `时间：${occurredAt}`,
                typeof ev.description === 'string' && ev.description ? `\n${ev.description}` : ''
              ]
                .filter(Boolean)
                .join('\n'),
              author: '飞书日历',
              occurredAt,
              tags: ['work-collab', 'feishu', 'calendar'],
              meta: { platform: 'feishu', eventId }
            });
          }
        } catch {
          // Continue
        }
      }

      if (cfg.enableMessages && cfg.chatIds.length > 0) {
        for (const chatId of cfg.chatIds) {
          try {
            const res = await fetchJson(
              `${cfg.apiBaseUrl}/open-apis/im/v1/messages?container_id_type=chat&container_id=${encodeURIComponent(chatId)}&start_time=${sinceSec}&page_size=30`,
              { method: 'GET', headers: authHeaders },
              fetchFn
            );
            const data = (res.data ?? {}) as { items?: Array<Record<string, unknown>> };
            const items = data.items ?? [];
            if (items.length === 0) continue;
            const lines = items.map((m) => {
              const body = (m.body ?? {}) as { content?: string };
              const sender = (m.sender ?? {}) as { id?: string };
              let text = body.content ?? '';
              try {
                const parsed = JSON.parse(text) as { text?: string };
                if (parsed.text) text = parsed.text;
              } catch {
                // keep raw
              }
              return `${sender.id ?? '成员'}：${text}`;
            });
            documents.push({
              connectorId: 'work-collab',
              sourceType: 'collab-chat',
              externalId: `feishu:chat:${chatId}:${nowIso.slice(0, 10)}`,
              title: `【飞书群聊只读摘录】${chatId}`,
              content: lines.join('\n'),
              author: '飞书群聊',
              occurredAt: nowIso,
              tags: ['work-collab', 'feishu', 'chat'],
              meta: { platform: 'feishu', chatId, messageCount: items.length }
            });
          } catch {
            // Continue next chat
          }
        }
      }
    } else if (cfg.platform === 'dingtalk') {
      const token = await getDingtalkToken(cfg, fetchFn);
      const authHeaders = { 'x-acs-dingtalk-access-token': token };

      if (cfg.enableCalendar) {
        try {
          const minTime = new Date(sinceSec * 1000).toISOString();
          const maxTime = new Date(context.now.getTime() + 30 * 86_400_000).toISOString();
          const res = await fetchJson(
            `${cfg.apiBaseUrl}/v1.0/calendar/users/me/calendars/primary/events?timeMin=${encodeURIComponent(minTime)}&timeMax=${encodeURIComponent(maxTime)}`,
            { method: 'GET', headers: authHeaders },
            fetchFn
          );
          const events = (res.events ?? []) as Array<Record<string, unknown>>;
          for (const ev of events) {
            const id = String(ev.id ?? '');
            const summary = String(ev.summary ?? '未命名钉钉日程');
            if (!id) continue;
            const startObj = (ev.start ?? {}) as { dateTime?: string; date?: string };
            const occurredAt = startObj.dateTime ?? startObj.date ?? nowIso;
            documents.push({
              connectorId: 'work-collab',
              sourceType: 'collab-calendar',
              externalId: `dingtalk:event:${id}`,
              title: `【钉钉日程】${summary}`,
              content: [
                `日程：${summary}`,
                `开始时间：${occurredAt}`,
                typeof ev.description === 'string' && ev.description ? `\n${ev.description}` : ''
              ]
                .filter(Boolean)
                .join('\n'),
              author: '钉钉日历',
              occurredAt,
              tags: ['work-collab', 'dingtalk', 'calendar'],
              meta: { platform: 'dingtalk', eventId: id }
            });
          }
        } catch {
          // Continue
        }
      }

      if (cfg.enableDocs) {
        try {
          const res = await fetchJson(
            `${cfg.apiBaseUrl}/v1.0/doc/workspaces?maxResults=30`,
            { method: 'GET', headers: authHeaders },
            fetchFn
          );
          const spaces = (res.workspaces ?? []) as Array<Record<string, unknown>>;
          for (const ws of spaces) {
            const id = String(ws.workspaceId ?? '');
            const name = String(ws.name ?? '钉钉知识库');
            if (!id) continue;
            documents.push({
              connectorId: 'work-collab',
              sourceType: 'collab-doc',
              externalId: `dingtalk:ws:${id}`,
              title: `【钉钉知识库】${name}`,
              content: `钉钉文档空间：${name}\n描述：${String(ws.description ?? '无')}`,
              author: '钉钉文档',
              occurredAt: nowIso,
              tags: ['work-collab', 'dingtalk', 'doc'],
              sourceUrl: typeof ws.url === 'string' ? ws.url : undefined,
              meta: { platform: 'dingtalk', workspaceId: id }
            });
          }
        } catch {
          // Continue
        }
      }
    } else {
      // Enterprise WeChat (WeCom) — explicitly separated standard-office vs enterprise-archive
      const token = await getWecomToken(cfg, fetchFn);

      if (cfg.wecomMode === 'standard-office') {
        if (cfg.enableDocs) {
          try {
            const res = await fetchJson(
              `${cfg.apiBaseUrl}/cgi-bin/wedrive/file_list?access_token=${encodeURIComponent(token)}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sort_type: 1, start: 0, limit: 50 })
              },
              fetchFn
            );
            const fileList = (res.file_list ?? {}) as { item?: Array<Record<string, unknown>> };
            for (const f of fileList.item ?? []) {
              const fileId = String(f.fileid ?? '');
              const name = String(f.file_name ?? '企微微盘文件');
              if (!fileId) continue;
              const mtime = Number(f.mtime);
              const occurredAt = Number.isFinite(mtime) && mtime > 0 ? new Date(mtime * 1000).toISOString() : nowIso;
              documents.push({
                connectorId: 'work-collab',
                sourceType: 'collab-doc',
                externalId: `wecom:wedrive:${fileId}`,
                title: `【企业微信微盘】${name}`,
                content: `企微微盘文档：${name}\n更新时间：${occurredAt}`,
                author: '企业微信微盘',
                occurredAt,
                tags: ['work-collab', 'wecom', 'standard-office', 'doc'],
                meta: { platform: 'wecom', mode: 'standard-office', fileId }
              });
            }
          } catch {
            // Continue
          }
        }

        if (cfg.enableMessages) {
          const botDocs = await readLocalBotInbox(context.spaceDir, 'wecom', nowIso);
          documents.push(...botDocs);
        }
      } else {
        // enterprise-archive mode: requires official enterprise paid archive & admin private key
        if (!cfg.archivePrivateKey) {
          throw new Error(
            '企业微信「企业会话存档模式」缺少超管私钥：该模式仅限已向腾讯官方付费开通会话内容存档的企业，普通个人账号请切换回「常规办公模式」。'
          );
        }
        if (cfg.archiveEndpoint) {
          const lastSeq = typeof nextCursor.archiveSeq === 'number' ? nextCursor.archiveSeq : 0;
          const res = await fetchJson(
            `${cfg.archiveEndpoint}?seq=${lastSeq}&limit=50`,
            {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${token}`,
                'X-Wecom-Archive-Mode': 'enterprise-archive'
              }
            },
            fetchFn
          );
          const records = (res.records ?? []) as Array<Record<string, unknown>>;
          let maxSeq = lastSeq;
          for (const rec of records) {
            const seq = Number(rec.seq ?? 0);
            if (seq > maxSeq) maxSeq = seq;
            const text = String(rec.content ?? '').trim();
            if (!text) continue;
            documents.push({
              connectorId: 'work-collab',
              sourceType: 'wecom-enterprise-archive',
              externalId: `wecom-archive:seq-${seq}`,
              title: `【企微企业存档】${String(rec.roomName ?? rec.from ?? '企业会话')} #${seq}`,
              content: `${String(rec.from ?? '成员')}：${text}`,
              author: typeof rec.from === 'string' ? rec.from : undefined,
              occurredAt: typeof rec.occurredAt === 'string' ? rec.occurredAt : nowIso,
              tags: ['work-collab', 'wecom', 'enterprise-archive'],
              meta: { platform: 'wecom', mode: 'enterprise-archive', seq }
            });
          }
          nextCursor.archiveSeq = maxSeq;
        }
      }
    }

    return {
      documents,
      nextCursor,
      fetchedCount: documents.length,
      summary: `办公协同（${cfg.platform}${cfg.platform === 'wecom' ? ` · ${cfg.wecomMode}` : ''}）同步完成：获取 ${documents.length} 条记录`
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(redactSecretsFromText(rawMsg, secrets));
  }
}

export const workCollabAdapter: ConnectorAdapter = {
  id: 'work-collab',

  async testConnection(
    settings: Record<string, unknown>,
    secrets: Record<string, string>
  ): Promise<ConnectorTestResult> {
    const cfg = resolveCollabConfig(settings, secrets);
    if (!cfg.appId || !cfg.appSecret) {
      return {
        ok: false,
        summary: '缺少应用凭据（App ID / CorpID 或 Secret）',
        hint: '请先在对应开放平台创建只读企业自建应用并填写凭据。'
      };
    }

    if (cfg.platform === 'wecom' && cfg.wecomMode === 'enterprise-archive' && !cfg.archivePrivateKey) {
      return {
        ok: false,
        summary: '企业微信「企业会话存档模式」缺少超管私钥',
        hint: '该模式仅限已向腾讯官方付费开通会话存档的企业使用；如为日常办公请切换为「常规办公模式（文档/日程/机器人收件箱）」。'
      };
    }

    try {
      if (cfg.platform === 'feishu') {
        await getFeishuToken(cfg, globalThis.fetch);
        return {
          ok: true,
          summary: '飞书开放平台只读鉴权成功（tenant_access_token 获取正常）。',
          details: { platform: 'feishu', apiBaseUrl: cfg.apiBaseUrl }
        };
      }
      if (cfg.platform === 'dingtalk') {
        await getDingtalkToken(cfg, globalThis.fetch);
        return {
          ok: true,
          summary: '钉钉开放平台只读鉴权成功（accessToken 获取正常）。',
          details: { platform: 'dingtalk', apiBaseUrl: cfg.apiBaseUrl }
        };
      }

      await getWecomToken(cfg, globalThis.fetch);
      const modeDesc =
        cfg.wecomMode === 'standard-office'
          ? '常规办公模式（仅同步文档、日程与机器人收件箱，不拉取员工私聊）'
          : '企业会话存档模式（需企业已官方付费开通并对接企业内部存档只读端点）';
      return {
        ok: true,
        summary: `企业微信只读鉴权成功！当前模式：${modeDesc}。`,
        details: { platform: 'wecom', wecomMode: cfg.wecomMode, apiBaseUrl: cfg.apiBaseUrl }
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        summary: `鉴权失败：${redactSecretsFromText(rawMsg, secrets)}`,
        hint: '请核对 App ID / CorpID、Secret 是否匹配，以及应用是否已启用并开通只读权限。'
      };
    }
  },

  async sync(
    settings: Record<string, unknown>,
    secrets: Record<string, string>,
    cursor: Record<string, unknown>,
    context: ConnectorSyncContext
  ): Promise<ConnectorSyncOutput> {
    return syncWorkCollab(settings, secrets, cursor, context);
  }
};
