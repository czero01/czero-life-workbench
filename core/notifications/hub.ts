import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import {
  isMaskedPlaceholder,
  maskSecretValue,
  mergeConnectorSecrets,
  readConnectorSecrets
} from '../connectors/secrets.js';
import {
  atomicWriteJson,
  listAvailablePacks,
  readCardDataFile,
  resolveSafeChild,
  withSpaceLock,
  type CountdownAlertPayload,
  type Layout
} from '../schema/index.js';
import {
  FEISHU_SYNC_CONFIG_FILE,
  FEISHU_SYNC_DEFAULT_API_BASE,
  FEISHU_SYNC_DIR_NAME,
  FEISHU_SYNC_SECRET_ID,
  FEISHU_SYNC_STATE_FILE,
  FeishuSyncConfigSchema,
  FeishuSyncStateSchema
} from '../sync/types.js';
import { sendDingtalkWebhook } from './channels/dingtalk.js';
import { sendFeishuAppMessage, sendFeishuWebhook } from './channels/feishu.js';
import { sendWecomAppMessage, sendWecomWebhook } from './channels/wecom.js';
import {
  NOTIFICATION_CHANNEL_IDS,
  NOTIFICATION_LEVEL_PRIORITY,
  NOTIFICATION_SECRET_KEYS,
  NOTIFICATIONS_CONFIG_FILE,
  NOTIFICATIONS_DIR_NAME,
  NOTIFICATIONS_HISTORY_FILE,
  NOTIFICATIONS_SECRET_ID,
  NotificationError,
  NotificationHistoryStoreSchema,
  NotificationSendInputSchema,
  NotificationTestInputSchema,
  NotificationsConfigPatchSchema,
  NotificationsConfigSchema,
  type ChannelReadinessView,
  type FeishuSyncReuseStatus,
  type MaskedNotificationSecretView,
  type NotificationChannelDelivery,
  type NotificationChannelId,
  type NotificationDispatchResult,
  type NotificationHistoryEntry,
  type NotificationHistoryStore,
  type NotificationSecretKey,
  type NotificationSendInput,
  type NotificationTestInput,
  type NotificationsConfig,
  type NotificationsConfigPatch,
  type NotificationsStatusSnapshot,
  type QuietHoursConfig
} from './types.js';

const MAX_HISTORY_ENTRIES = 60;
const DEDUPE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_CONNECTOR_ERROR_COOLDOWN_MS = 60 * 60 * 1000;
const DEFAULT_FEISHU_SYNC_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const COUNTDOWN_ALERT_COOLDOWN_MS = 23 * 60 * 60 * 1000;

export interface NotificationHubOptions {
  spaceDir: string;
  repoRoot: string;
  fetchFn?: typeof fetch;
  now?: () => Date;
  onStatusChanged?: (meta: {
    reason: string;
    enabledChannelCount: number;
    readyChannelCount: number;
    timestamp: string;
  }) => void;
}

interface InternalFeishuSyncReuseData {
  status: FeishuSyncReuseStatus;
  appId: string;
  appSecret: string;
  apiBaseUrl: string;
  openId: string;
}

function makeNotificationId(): string {
  return `ntf-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

export function maskWebhookOrSecret(key: NotificationSecretKey, value: string | undefined): string {
  if (!value || value.length === 0) return '';
  if (key.endsWith('Url')) {
    try {
      const parsed = new URL(value);
      const tail = value.length > 6 ? value.slice(-4) : '';
      const pathSegments = parsed.pathname.split('/').filter(Boolean);
      if (pathSegments.length > 1) {
        const prefix = `/${pathSegments.slice(0, -1).join('/')}/`;
        return `${parsed.origin}${prefix}••••${tail}`;
      }
      return `${parsed.origin}${parsed.pathname}?••••${tail}`;
    } catch {
      return maskSecretValue(value);
    }
  }
  return maskSecretValue(value);
}

function parseMinutesOfDay(hm: string): number {
  const [hStr, mStr] = hm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

export function isWithinQuietHours(quietHours: QuietHoursConfig, nowDate: Date): boolean {
  if (!quietHours.enabled) return false;
  const startMin = parseMinutesOfDay(quietHours.start);
  const endMin = parseMinutesOfDay(quietHours.end);
  if (startMin === endMin) return false;
  const nowMin = nowDate.getHours() * 60 + nowDate.getMinutes();
  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  // Overnight window (e.g. 23:00 -> 08:00)
  return nowMin >= startMin || nowMin < endMin;
}

function formatLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function diffCalendarDays(targetYmd: string, todayYmd: string): number | null {
  const tMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(targetYmd);
  const nMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayYmd);
  if (!tMatch || !nMatch) return null;
  const tUtc = Date.UTC(Number(tMatch[1]), Number(tMatch[2]) - 1, Number(tMatch[3]));
  const nUtc = Date.UTC(Number(nMatch[1]), Number(nMatch[2]) - 1, Number(nMatch[3]));
  return Math.round((tUtc - nUtc) / (24 * 60 * 60 * 1000));
}

export class NotificationHub {
  readonly spaceDir: string;
  readonly repoRoot: string;
  private readonly fetchFn?: typeof fetch;
  private readonly nowFn: () => Date;
  private readonly onStatusChanged?: NotificationHubOptions['onStatusChanged'];

  constructor(options: NotificationHubOptions) {
    this.spaceDir = options.spaceDir;
    this.repoRoot = options.repoRoot;
    this.fetchFn = options.fetchFn;
    this.nowFn = options.now ?? (() => new Date());
    this.onStatusChanged = options.onStatusChanged;
  }

  private now(): Date {
    return this.nowFn();
  }

  private configPath(): string {
    return resolveSafeChild(this.spaceDir, NOTIFICATIONS_DIR_NAME, NOTIFICATIONS_CONFIG_FILE);
  }

  private historyPath(): string {
    return resolveSafeChild(this.spaceDir, NOTIFICATIONS_DIR_NAME, NOTIFICATIONS_HISTORY_FILE);
  }

  async readConfig(): Promise<NotificationsConfig> {
    try {
      const raw = await fs.readFile(this.configPath(), 'utf-8');
      const parsed = NotificationsConfigSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        return parsed.data;
      }
      return NotificationsConfigSchema.parse({});
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return NotificationsConfigSchema.parse({});
      }
      return NotificationsConfigSchema.parse({});
    }
  }

  private async readHistoryUnlocked(): Promise<NotificationHistoryStore> {
    try {
      const raw = await fs.readFile(this.historyPath(), 'utf-8');
      const parsed = NotificationHistoryStoreSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        return parsed.data;
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Recover cleanly from corrupt history without blocking notifications
      }
    }
    return {
      schemaVersion: 1,
      updatedAt: this.now().toISOString(),
      dedupeSentAt: {},
      entries: []
    };
  }

  private async inspectFeishuSyncReuse(): Promise<InternalFeishuSyncReuseData> {
    const configFile = resolveSafeChild(
      this.spaceDir,
      FEISHU_SYNC_DIR_NAME,
      FEISHU_SYNC_CONFIG_FILE
    );
    const stateFile = resolveSafeChild(
      this.spaceDir,
      FEISHU_SYNC_DIR_NAME,
      FEISHU_SYNC_STATE_FILE
    );

    let appId = '';
    let apiBaseUrl: string = FEISHU_SYNC_DEFAULT_API_BASE;
    let configured = false;
    try {
      const raw = await fs.readFile(configFile, 'utf-8');
      const parsed = FeishuSyncConfigSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        appId = parsed.data.appId.trim();
        apiBaseUrl = parsed.data.apiBaseUrl.trim() || FEISHU_SYNC_DEFAULT_API_BASE;
        configured = appId.length > 0;
      }
    } catch {
      // Feishu sync not configured
    }

    let openId = '';
    let userName: string | null = null;
    try {
      const raw = await fs.readFile(stateFile, 'utf-8');
      const parsed = FeishuSyncStateSchema.safeParse(JSON.parse(raw));
      if (parsed.success && parsed.data.oauthUser) {
        openId = parsed.data.oauthUser.openId?.trim() ?? '';
        userName = parsed.data.oauthUser.name?.trim() || null;
      }
    } catch {
      // No state yet
    }

    let appSecret = '';
    let hasAccessToken = false;
    try {
      const syncSecrets = await readConnectorSecrets(this.spaceDir, FEISHU_SYNC_SECRET_ID);
      appSecret = syncSecrets.appSecret?.trim() ?? '';
      hasAccessToken = Boolean(syncSecrets.accessToken || syncSecrets.refreshToken);
    } catch {
      // No secrets yet
    }

    const hasAppCredentials = Boolean(appId && appSecret);
    const hasOpenId = Boolean(openId);
    const authorized = hasAppCredentials && (hasAccessToken || hasOpenId);
    const available = hasAppCredentials && hasOpenId;
    const consoleUrl = appId ? `https://open.feishu.cn/app/${encodeURIComponent(appId)}` : null;

    let reason: string;
    if (available) {
      reason = userName
        ? `已检测到飞书云空间同步应用（${userName}），可直接复用 App 凭据与本人 open_id 私聊直发。`
        : '已检测到飞书云空间同步应用与本人 open_id，可直接复用私聊直发。';
    } else if (hasAppCredentials && !hasOpenId) {
      reason =
        '已检测到飞书同步的 App ID / Secret，但尚未完成飞书账号授权（缺少本人 open_id）；请先完成飞书同步授权，或在下方手动填写接收人 ID。';
    } else if (configured) {
      reason = '已填写飞书同步 App ID，但尚未保存 App Secret，请先在「飞书云空间同步」完成配置。';
    } else {
      reason =
        '尚未配置飞书云空间同步。你可以先配置飞书同步后一键复用，或直接使用下方的「飞书群自定义机器人 Webhook」。';
    }

    return {
      status: {
        available,
        configured,
        authorized,
        hasAppCredentials,
        hasOpenId,
        appId: appId || null,
        apiBaseUrl,
        userName,
        openIdMasked: openId ? maskSecretValue(openId) : null,
        consoleUrl,
        reason
      },
      appId,
      appSecret,
      apiBaseUrl,
      openId
    };
  }

  private evaluateReadiness(
    config: NotificationsConfig,
    secrets: Record<string, string>,
    feishuReuse: InternalFeishuSyncReuseData
  ): Record<NotificationChannelId, ChannelReadinessView> {
    // 1. Feishu
    const feishuMissing: string[] = [];
    if (config.channels.feishu.mode === 'feishu-sync-app') {
      if (!feishuReuse.appId || !feishuReuse.appSecret) {
        feishuMissing.push('飞书同步 App ID / App Secret');
      }
      const effectiveReceiveId =
        config.channels.feishu.receiveId.trim() || feishuReuse.openId;
      if (!effectiveReceiveId) {
        feishuMissing.push('接收人 open_id（完成飞书同步授权或手动填写）');
      }
    } else {
      if (!secrets.feishuWebhookUrl) {
        feishuMissing.push('飞书群机器人 Webhook URL');
      }
    }

    // 2. WeCom
    const wecomMissing: string[] = [];
    if (config.channels.wecom.mode === 'app') {
      if (!config.channels.wecom.corpId.trim()) wecomMissing.push('企业 ID (CorpID)');
      if (!secrets.wecomCorpSecret) wecomMissing.push('自建应用 Secret');
      if (!/^\d+$/.test(config.channels.wecom.agentId.trim())) {
        wecomMissing.push('应用 AgentId（纯数字）');
      }
    } else {
      if (!secrets.wecomWebhookUrl) {
        wecomMissing.push('企业微信群机器人 Webhook URL');
      }
    }

    // 3. DingTalk
    const dingtalkMissing: string[] = [];
    if (!secrets.dingtalkWebhookUrl) {
      dingtalkMissing.push('钉钉群机器人 Webhook URL');
    }

    return {
      feishu: {
        enabled: config.channels.feishu.enabled,
        ready: feishuMissing.length === 0,
        mode: config.channels.feishu.mode,
        missingFields: feishuMissing
      },
      wecom: {
        enabled: config.channels.wecom.enabled,
        ready: wecomMissing.length === 0,
        mode: config.channels.wecom.mode,
        missingFields: wecomMissing
      },
      dingtalk: {
        enabled: config.channels.dingtalk.enabled,
        ready: dingtalkMissing.length === 0,
        mode: 'webhook',
        missingFields: dingtalkMissing
      }
    };
  }

  private buildMaskedSecrets(
    secrets: Record<string, string>
  ): Record<NotificationSecretKey, MaskedNotificationSecretView> {
    const out = {} as Record<NotificationSecretKey, MaskedNotificationSecretView>;
    for (const key of NOTIFICATION_SECRET_KEYS) {
      const value = secrets[key];
      if (typeof value === 'string' && value.length > 0) {
        out[key] = {
          hasSecret: true,
          maskedPreview: maskWebhookOrSecret(key, value)
        };
      } else {
        out[key] = {
          hasSecret: false,
          maskedPreview: ''
        };
      }
    }
    return out;
  }

  private emitStatusChanged(
    reason: string,
    snapshot: Pick<NotificationsStatusSnapshot, 'enabledChannelCount' | 'readyChannelCount'>
  ): void {
    try {
      this.onStatusChanged?.({
        reason,
        enabledChannelCount: snapshot.enabledChannelCount,
        readyChannelCount: snapshot.readyChannelCount,
        timestamp: this.now().toISOString()
      });
    } catch {
      // Never break notification operations due to listener errors
    }
  }

  async getStatus(): Promise<NotificationsStatusSnapshot> {
    const [config, secrets, feishuReuse, history] = await Promise.all([
      this.readConfig(),
      readConnectorSecrets(this.spaceDir, NOTIFICATIONS_SECRET_ID),
      this.inspectFeishuSyncReuse(),
      this.readHistoryUnlocked()
    ]);

    const readiness = this.evaluateReadiness(config, secrets, feishuReuse);
    let enabledChannelCount = 0;
    let readyChannelCount = 0;
    for (const id of NOTIFICATION_CHANNEL_IDS) {
      if (readiness[id].enabled) enabledChannelCount += 1;
      if (readiness[id].enabled && readiness[id].ready) readyChannelCount += 1;
    }

    return {
      config,
      secrets: this.buildMaskedSecrets(secrets),
      feishuSyncReuse: feishuReuse.status,
      readiness,
      enabledChannelCount,
      readyChannelCount,
      recentHistory: history.entries.slice(0, 30),
      updatedAt: this.now().toISOString()
    };
  }

  async updateConfig(rawPatch: NotificationsConfigPatch): Promise<NotificationsStatusSnapshot> {
    const parsed = NotificationsConfigPatchSchema.safeParse(rawPatch);
    if (!parsed.success) {
      throw new NotificationError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        400,
        { issues: parsed.error.issues }
      );
    }
    const patch = parsed.data;

    await withSpaceLock(this.spaceDir, async () => {
      const current = await this.readConfig();
      const next: NotificationsConfig = NotificationsConfigSchema.parse({
        ...current,
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.publicBaseUrl !== undefined ? { publicBaseUrl: patch.publicBaseUrl } : {}),
        ...(patch.minLevel !== undefined ? { minLevel: patch.minLevel } : {}),
        quietHours: {
          ...current.quietHours,
          ...(patch.quietHours ?? {})
        },
        triggers: {
          ...current.triggers,
          ...(patch.triggers ?? {})
        },
        channels: {
          ...current.channels,
          feishu: {
            ...current.channels.feishu,
            ...(patch.channels?.feishu ?? {})
          },
          wecom: {
            ...current.channels.wecom,
            ...(patch.channels?.wecom ?? {})
          },
          dingtalk: {
            ...current.channels.dingtalk,
            ...(patch.channels?.dingtalk ?? {})
          }
        }
      });

      await atomicWriteJson(this.configPath(), next);
    });

    if (patch.secrets) {
      const secretPatch: Record<string, string | null | undefined> = {};
      for (const [k, v] of Object.entries(patch.secrets)) {
        if (v === null) {
          secretPatch[k] = null;
        } else if (typeof v === 'string') {
          const trimmed = v.trim();
          if (trimmed.length === 0 || isMaskedPlaceholder(trimmed) || trimmed.includes('••••')) {
            continue;
          }
          secretPatch[k] = trimmed;
        }
      }
      if (Object.keys(secretPatch).length > 0) {
        await mergeConnectorSecrets(this.spaceDir, NOTIFICATIONS_SECRET_ID, secretPatch);
      }
    }

    const snapshot = await this.getStatus();
    this.emitStatusChanged('config-updated', snapshot);
    return snapshot;
  }

  async clearHistory(): Promise<NotificationsStatusSnapshot> {
    await withSpaceLock(this.spaceDir, async () => {
      const store = await this.readHistoryUnlocked();
      const next: NotificationHistoryStore = {
        schemaVersion: 1,
        updatedAt: this.now().toISOString(),
        dedupeSentAt: store.dedupeSentAt,
        entries: []
      };
      await atomicWriteJson(this.historyPath(), next);
    });
    const snapshot = await this.getStatus();
    this.emitStatusChanged('history-cleared', snapshot);
    return snapshot;
  }

  private async deliverToChannel(params: {
    channelId: NotificationChannelId;
    config: NotificationsConfig;
    secrets: Record<string, string>;
    feishuReuse: InternalFeishuSyncReuseData;
    title: string;
    body: string;
    level: NotificationsConfig['minLevel'];
    category: string;
    url?: string;
    nowDate: Date;
  }): Promise<NotificationChannelDelivery> {
    const { channelId, config, secrets, feishuReuse, title, body, level, category, url, nowDate } =
      params;

    if (channelId === 'feishu') {
      const fc = config.channels.feishu;
      if (fc.mode === 'feishu-sync-app') {
        const receiveId = fc.receiveId.trim() || feishuReuse.openId;
        if (!feishuReuse.appId || !feishuReuse.appSecret) {
          return {
            channelId: 'feishu',
            mode: 'feishu-sync-app',
            ok: false,
            durationMs: 0,
            error: '未检测到飞书云空间同步的应用凭据（App ID / App Secret）。',
            errorHint:
              '请先在上方「飞书云空间同步」保存 App ID 和 App Secret 并完成授权，或切换为「飞书群机器人 Webhook」模式。'
          };
        }
        if (!receiveId) {
          return {
            channelId: 'feishu',
            mode: 'feishu-sync-app',
            ok: false,
            durationMs: 0,
            error: '缺少飞书消息接收人 ID（open_id）。',
            errorHint:
              '请先完成「飞书云空间同步」账号授权以自动读取本人 open_id，或在下方手动填写接收人 ID。'
          };
        }
        return sendFeishuAppMessage({
          appId: feishuReuse.appId,
          appSecret: feishuReuse.appSecret,
          apiBaseUrl: feishuReuse.apiBaseUrl,
          receiveId,
          receiveIdType: fc.receiveId.trim() ? fc.receiveIdType : 'open_id',
          payload: {
            title,
            body,
            level,
            category,
            url,
            timestampIso: nowDate.toISOString()
          },
          fetchFn: this.fetchFn,
          nowMs: nowDate.getTime()
        });
      }

      const webhookUrl = secrets.feishuWebhookUrl?.trim() ?? '';
      if (!webhookUrl) {
        return {
          channelId: 'feishu',
          mode: 'webhook',
          ok: false,
          durationMs: 0,
          error: '尚未配置飞书群机器人 Webhook URL。'
        };
      }
      return sendFeishuWebhook({
        webhookUrl,
        webhookSecret: secrets.feishuWebhookSecret?.trim() || undefined,
        payload: {
          title,
          body,
          level,
          category,
          url,
          timestampIso: nowDate.toISOString()
        },
        fetchFn: this.fetchFn,
        nowSec: Math.floor(nowDate.getTime() / 1000)
      });
    }

    if (channelId === 'wecom') {
      const wc = config.channels.wecom;
      if (wc.mode === 'app') {
        const corpSecret = secrets.wecomCorpSecret?.trim() ?? '';
        if (!wc.corpId.trim() || !corpSecret || !wc.agentId.trim()) {
          return {
            channelId: 'wecom',
            mode: 'app',
            ok: false,
            durationMs: 0,
            error: '企业微信自建应用配置不完整（需填写 CorpID、CorpSecret 与 AgentId）。'
          };
        }
        return sendWecomAppMessage({
          corpId: wc.corpId.trim(),
          corpSecret,
          agentId: wc.agentId.trim(),
          toUser: wc.toUser.trim() || '@all',
          msgType: wc.msgType,
          apiBaseUrl: wc.apiBaseUrl,
          payload: { title, body, level, category, url },
          fetchFn: this.fetchFn,
          nowMs: nowDate.getTime()
        });
      }

      const webhookUrl = secrets.wecomWebhookUrl?.trim() ?? '';
      if (!webhookUrl) {
        return {
          channelId: 'wecom',
          mode: 'webhook',
          ok: false,
          durationMs: 0,
          error: '尚未配置企业微信群机器人 Webhook URL。'
        };
      }
      return sendWecomWebhook({
        webhookUrl,
        payload: { title, body, level, category, url },
        fetchFn: this.fetchFn
      });
    }

    // dingtalk
    const webhookUrl = secrets.dingtalkWebhookUrl?.trim() ?? '';
    if (!webhookUrl) {
      return {
        channelId: 'dingtalk',
        mode: 'webhook',
        ok: false,
        durationMs: 0,
        error: '尚未配置钉钉群机器人 Webhook URL。'
      };
    }
    return sendDingtalkWebhook({
      webhookUrl,
      webhookSecret: secrets.dingtalkWebhookSecret?.trim() || undefined,
      keyword: config.channels.dingtalk.keyword,
      payload: { title, body, level, category, url },
      fetchFn: this.fetchFn,
      nowMs: nowDate.getTime()
    });
  }

  async send(rawInput: NotificationSendInput): Promise<NotificationDispatchResult> {
    const parsed = NotificationSendInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new NotificationError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        400,
        { issues: parsed.error.issues }
      );
    }

    const input = parsed.data;
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    const [config, secrets, feishuReuse] = await Promise.all([
      this.readConfig(),
      readConnectorSecrets(this.spaceDir, NOTIFICATIONS_SECRET_ID),
      this.inspectFeishuSyncReuse()
    ]);

    const recordEntry = async (
      entry: NotificationHistoryEntry,
      dedupeKey?: string
    ): Promise<void> => {
      await withSpaceLock(this.spaceDir, async () => {
        const store = await this.readHistoryUnlocked();
        // Prune expired dedupe keys
        const nextDedupe: Record<string, number> = {};
        for (const [k, ts] of Object.entries(store.dedupeSentAt)) {
          if (nowMs - ts < DEDUPE_RETENTION_MS) {
            nextDedupe[k] = ts;
          }
        }
        if (dedupeKey && entry.deliveries.some((d) => d.ok)) {
          nextDedupe[dedupeKey] = nowMs;
        }
        const entries = [entry, ...store.entries].slice(0, MAX_HISTORY_ENTRIES);
        await atomicWriteJson(this.historyPath(), {
          schemaVersion: 1,
          updatedAt: nowIso,
          dedupeSentAt: nextDedupe,
          entries
        });
      });
    };

    const makeSuppressed = async (
      reason: string,
      persist = false
    ): Promise<NotificationDispatchResult> => {
      const entry: NotificationHistoryEntry = {
        id: makeNotificationId(),
        title: input.title,
        body: input.body,
        level: input.level,
        category: input.category,
        source: input.source,
        createdAt: nowIso,
        suppressedReason: reason,
        deliveries: []
      };
      if (persist) {
        await recordEntry(entry);
      }
      return {
        ok: true,
        entry,
        sentCount: 0,
        failedCount: 0,
        suppressed: true,
        suppressedReason: reason
      };
    };

    if (!input.force) {
      if (!config.enabled) {
        return makeSuppressed('notifications-disabled', false);
      }
      if (
        NOTIFICATION_LEVEL_PRIORITY[input.level] <
        NOTIFICATION_LEVEL_PRIORITY[config.minLevel]
      ) {
        return makeSuppressed('below-min-level', false);
      }
      if (isWithinQuietHours(config.quietHours, nowDate)) {
        const canBreakQuiet = input.level === 'urgent' && config.quietHours.allowUrgent;
        if (!canBreakQuiet) {
          return makeSuppressed('quiet-hours', true);
        }
      }
      if (input.dedupeKey) {
        const store = await this.readHistoryUnlocked();
        const prevMs = store.dedupeSentAt[input.dedupeKey];
        const cooldownMs = input.cooldownMs ?? DEFAULT_CONNECTOR_ERROR_COOLDOWN_MS;
        if (typeof prevMs === 'number' && nowMs - prevMs < cooldownMs) {
          return makeSuppressed('deduped-cooldown', false);
        }
      }
    }

    const targetChannels: NotificationChannelId[] = input.channels
      ? [...new Set(input.channels)]
      : NOTIFICATION_CHANNEL_IDS.filter((id) => config.channels[id].enabled);

    if (targetChannels.length === 0) {
      return makeSuppressed('no-enabled-channels', false);
    }

    const resolvedUrl =
      input.url && input.url.trim().length > 0
        ? input.url.trim()
        : config.publicBaseUrl.trim() || undefined;

    const deliveries = await Promise.all(
      targetChannels.map((channelId) =>
        this.deliverToChannel({
          channelId,
          config,
          secrets,
          feishuReuse,
          title: input.title,
          body: input.body,
          level: input.level,
          category: input.category,
          url: resolvedUrl,
          nowDate
        })
      )
    );

    const sentCount = deliveries.filter((d) => d.ok).length;
    const failedCount = deliveries.length - sentCount;

    const entry: NotificationHistoryEntry = {
      id: makeNotificationId(),
      title: input.title,
      body: input.body,
      level: input.level,
      category: input.category,
      source: input.source,
      createdAt: nowIso,
      deliveries
    };

    await recordEntry(entry, input.dedupeKey);
    const snapshot = await this.getStatus();
    this.emitStatusChanged('notification-sent', snapshot);

    return {
      ok: sentCount > 0 && failedCount === 0,
      entry,
      sentCount,
      failedCount,
      suppressed: false
    };
  }

  async testChannel(rawInput?: NotificationTestInput): Promise<NotificationDispatchResult> {
    const parsed = NotificationTestInputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new NotificationError(
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        400
      );
    }

    const input = parsed.data ?? {};
    const nowStr = this.now().toLocaleString('zh-CN', { hour12: false });
    const channels = input.channelId ? [input.channelId] : undefined;

    const result = await this.send({
      title: input.title ?? 'C-Zero LifeOS 多端通知测试',
      body:
        input.body ??
        `你好！这是一条来自本地工作台的测试通知。\n发送时间：${nowStr}\n当你看到这条消息时，说明该端推送通道已配置成功。`,
      level: 'info',
      category: 'test',
      source: 'test',
      channels,
      force: true
    });

    if (result.suppressed && result.suppressedReason === 'no-enabled-channels') {
      throw new NotificationError(
        'NO_ENABLED_CHANNELS',
        '尚未启用任何通知通道，请先开启至少一个通道或指定要测试的通道。',
        400
      );
    }

    return result;
  }

  async notifyConnectorSyncError(params: {
    connectorId: string;
    error: string;
  }): Promise<NotificationDispatchResult | null> {
    const config = await this.readConfig();
    if (!config.enabled || !config.triggers.connectorSyncErrors) {
      return null;
    }
    return this.send({
      title: `数据源同步失败：${params.connectorId}`,
      body: `后台定时同步连接器「${params.connectorId}」时发生异常：\n${params.error}`,
      level: 'warning',
      category: 'connector-sync',
      source: 'scheduler',
      dedupeKey: `connector-error:${params.connectorId}`,
      cooldownMs: DEFAULT_CONNECTOR_ERROR_COOLDOWN_MS
    });
  }

  async notifyFeishuSyncAlert(params: {
    state: 'conflict' | 'token_expired';
    message: string;
  }): Promise<NotificationDispatchResult | null> {
    const config = await this.readConfig();
    if (!config.enabled || !config.triggers.feishuSyncAlerts) {
      return null;
    }
    const title =
      params.state === 'conflict'
        ? '飞书云空间同步发现多端冲突'
        : '飞书云空间同步授权已过期';
    return this.send({
      title,
      body: params.message,
      level: params.state === 'token_expired' ? 'urgent' : 'warning',
      category: 'feishu-sync',
      source: 'feishu-sync',
      dedupeKey: `feishu-sync:${params.state}`,
      cooldownMs: DEFAULT_FEISHU_SYNC_ALERT_COOLDOWN_MS
    });
  }

  async checkCountdownAlerts(): Promise<number> {
    const config = await this.readConfig();
    if (!config.enabled || !config.triggers.countdownAlerts) {
      return 0;
    }
    const hasAnyEnabled = NOTIFICATION_CHANNEL_IDS.some((id) => config.channels[id].enabled);
    if (!hasAnyEnabled) {
      return 0;
    }

    // Read enabled packs from my-space/layout.json
    let enabledPacks: Set<string> | null = null;
    try {
      const layoutRaw = await fs.readFile(resolveSafeChild(this.spaceDir, 'layout.json'), 'utf-8');
      const layout = JSON.parse(layoutRaw) as Partial<Layout>;
      if (Array.isArray(layout.enabledPacks) && layout.enabledPacks.length > 0) {
        enabledPacks = new Set(layout.enabledPacks);
      }
    } catch {
      return 0;
    }

    const packs = await listAvailablePacks(this.repoRoot, this.spaceDir);
    const todayYmd = formatLocalYmd(this.now());
    let triggered = 0;

    for (const pack of packs) {
      if (enabledPacks && !enabledPacks.has(pack.manifest.id)) {
        continue;
      }
      for (const card of pack.manifest.cards) {
        if (card.mold !== 'countdown-alert') continue;
        const dataPath = resolveSafeChild(this.spaceDir, 'data', pack.manifest.id, card.dataFile);
        if (!fsSync.existsSync(dataPath)) continue;

        let payload: CountdownAlertPayload;
        try {
          payload = (await readCardDataFile(dataPath, card)) as CountdownAlertPayload;
        } catch {
          continue;
        }

        for (const event of payload.events ?? []) {
          const daysLeft = diffCalendarDays(event.targetDate, todayYmd);
          if (daysLeft === null) continue;

          let level: NotificationsConfig['minLevel'] | null = null;
          let timingText = '';
          if (daysLeft === 0) {
            level = event.severity === 'urgent' ? 'urgent' : 'warning';
            timingText = '今天到期';
          } else if (daysLeft === 1) {
            level = event.severity === 'urgent' ? 'warning' : 'info';
            timingText = '明天到期（还剩 1 天）';
          } else if (daysLeft < 0 && daysLeft >= -3 && event.severity === 'urgent') {
            level = 'urgent';
            timingText = `已逾期 ${Math.abs(daysLeft)} 天`;
          }

          if (!level) continue;

          const bodyLines = [
            `板块：${pack.manifest.name} · ${card.title}`,
            `目标日期：${event.targetDate}（${timingText}）`
          ];
          if (event.note) {
            bodyLines.push(`备注：${event.note}`);
          }

          const res = await this.send({
            title: `倒计时提醒：${event.label}（${timingText}）`,
            body: bodyLines.join('\n'),
            level,
            category: 'countdown',
            source: 'scheduler',
            dedupeKey: `countdown:${pack.manifest.id}:${card.id}:${event.id}:${todayYmd}`,
            cooldownMs: COUNTDOWN_ALERT_COOLDOWN_MS
          });
          if (!res.suppressed && res.sentCount > 0) {
            triggered += 1;
          }
        }
      }
    }

    return triggered;
  }
}

export function createNotificationHub(options: NotificationHubOptions): NotificationHub {
  return new NotificationHub(options);
}
