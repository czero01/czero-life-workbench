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
  listAvailablePluginsWithWarnings,
  readCardDataFile,
  resolveSafeChild,
  withSpaceLock,
  type CountdownAlertPayload,
  type GalleryShelfPayload,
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
import { NotificationSchedules } from './schedules.js';
import {
  maskBarkDeviceKey,
  normalizeBarkCredentials,
  parseBarkCredentials,
  sendBarkNotification,
  type ParsedBarkCredentials
} from './channels/bark.js';
import { sendDesktopNotification, type ExecFileFn } from './channels/desktop.js';
import { sendDingtalkWebhook } from './channels/dingtalk.js';
import { sendFeishuAppMessage, sendFeishuWebhook } from './channels/feishu.js';
import { sendNtfyNotification } from './channels/ntfy.js';
import { sendWecomWebhook } from './channels/wecom.js';
import {
  DEFAULT_BARK_SERVER_URL,
  MAX_NOTIFICATION_DELAY_MS,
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
  type BrowserNotificationAlertEvent,
  type ChannelReadinessView,
  type CountdownCheckMatch,
  type CountdownCheckReport,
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
  type QuietHoursConfig,
  type ParsedNotificationSendInput,
  type ScheduledNotificationView
} from './types.js';

const MAX_HISTORY_ENTRIES = 60;
const DEDUPE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_CONNECTOR_ERROR_COOLDOWN_MS = 60 * 60 * 1000;
const DEFAULT_FEISHU_SYNC_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const COUNTDOWN_ALERT_COOLDOWN_MS = 23 * 60 * 60 * 1000;
const MEMO_PLUGIN_ID = 'core-memo';
const MEMO_SCHEDULE_PREFIX = 'plugin:core-memo:memo:';

export interface NotificationHubOptions {
  spaceDir: string;
  repoRoot: string;
  fetchFn?: typeof fetch;
  execFileFn?: ExecFileFn;
  platform?: NodeJS.Platform;
  getLocalWorkbenchUrl?: () => string | undefined;
  hasBrowserClient?: () => boolean;
  onSchedulesChanged?: () => void;
  onBrowserNotification?: (event: BrowserNotificationAlertEvent) => number | void;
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

export function maskWebhookOrSecret(
  key: NotificationSecretKey,
  value: string | undefined,
  barkServerUrl?: string
): string {
  if (!value || value.length === 0) return '';
  if (key === 'barkDeviceKey') {
    const parsed = parseBarkCredentials(value, barkServerUrl);
    if (parsed.deviceKey) {
      const maskedKey = maskBarkDeviceKey(parsed.deviceKey);
      return parsed.hasExplicitServerUrl || barkServerUrl
        ? `${parsed.serverUrl}/${maskedKey}`
        : maskedKey;
    }
    return maskSecretValue(value);
  }
  if (key.endsWith('Url') || /^https?:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      const tail = value.length > 6 ? value.slice(-4) : '';
      const pathSegments = parsed.pathname.split('/').filter(Boolean);
      if (pathSegments.length > 1) {
        const prefix = `/${pathSegments.slice(0, -1).join('/')}/`;
        return `${parsed.origin}${prefix}••••${tail}`;
      }
      return `${parsed.origin}/${parsed.search ? '?' : ''}••••${tail}`;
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
  private readonly execFileFn?: ExecFileFn;
  private readonly platform: NodeJS.Platform;
  private readonly getLocalWorkbenchUrl?: () => string | undefined;
  private readonly onBrowserNotification?: NotificationHubOptions['onBrowserNotification'];
  private readonly nowFn: () => Date;
  private readonly onStatusChanged?: NotificationHubOptions['onStatusChanged'];
  private readonly schedules: NotificationSchedules;
  private readonly hasBrowserClient?: () => boolean;

  constructor(options: NotificationHubOptions) {
    this.spaceDir = options.spaceDir;
    this.repoRoot = options.repoRoot;
    this.fetchFn = options.fetchFn;
    this.execFileFn = options.execFileFn;
    this.platform = options.platform ?? process.platform;
    this.getLocalWorkbenchUrl = options.getLocalWorkbenchUrl;
    this.onBrowserNotification = options.onBrowserNotification;
    this.nowFn = options.now ?? (() => new Date());
    this.onStatusChanged = options.onStatusChanged;
    this.hasBrowserClient = options.hasBrowserClient;
    this.schedules = new NotificationSchedules(this.spaceDir, () => this.now().getTime(),
      (input, deliveryId, current) => this.deliverScheduled(input, deliveryId, current), options.onSchedulesChanged);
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
        ? `已自动读取飞书同步应用与默认接收人（${userName}）。首次启用私聊推送前，请在飞书后台确认已添加「机器人」能力、开通应用身份权限 im:message:send_as_bot 并发布新版本。`
        : '已自动读取飞书同步应用与本人 open_id。首次启用私聊推送前，请在飞书后台确认已添加「机器人」能力、开通应用身份权限 im:message:send_as_bot 并发布新版本。';
    } else if (hasAppCredentials && !hasOpenId) {
      reason =
        '已检测到飞书同步的应用凭据，但尚未完成账号授权（无法自动获取本人 open_id）。请先到「同步与访问」完成飞书授权，或在下方「高级设置」手动填接收人 ID。';
    } else if (configured) {
      reason = '已填写飞书同步 App ID，但尚未保存 App Secret，请先前往「同步与访问」补全凭证并授权。';
    } else {
      reason =
        '尚未配置飞书云空间同步。可先前往「同步与访问」连接飞书（一次配置同时支持云同步与私聊通知），或直接切到「发到群聊 · 群机器人」30 秒免审核接入。';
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
    // Browser permission is per client and can only be verified by the page.
    const browserVisible = config.channels.browser.toastInForeground || config.channels.browser.nativePopup;
    const browserReadiness: ChannelReadinessView = {
      enabled: config.channels.browser.enabled,
      ready: browserVisible,
      mode: config.channels.browser.nativePopup ? 'sse-toast+native' : 'sse-toast',
      missingFields: browserVisible ? [] : ['站内横幅或系统通知']
    };

    // 2. Desktop OS Native (macOS / Windows / Linux, zero external credentials)
    const desktopSupported =
      this.platform === 'darwin' || this.platform === 'win32' || this.platform === 'linux';
    const desktopReadiness: ChannelReadinessView = {
      enabled: config.channels.desktop.enabled,
      ready: desktopSupported,
      mode: this.platform,
      missingFields: desktopSupported ? [] : [`不支持的操作系统 (${this.platform})`]
    };

    // 3. Bark (Apple APNs)
    const barkMissing: string[] = [];
    const barkKeyRaw = secrets.barkDeviceKey?.trim() ?? '';
    const barkCreds = barkKeyRaw
      ? normalizeBarkCredentials(barkKeyRaw, config.channels.bark.serverUrl)
      : { deviceKey: '' };
    if (!barkCreds.deviceKey) {
      barkMissing.push('Bark 推送地址或 Device Key');
    }

    // 4. ntfy (Cross-platform open source)
    const ntfyMissing: string[] = [];
    if (!config.channels.ntfy.topic.trim()) {
      ntfyMissing.push('ntfy 订阅 Topic');
    }

    // 5. Feishu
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

    // 6. WeCom (group bot webhook only)
    const wecomMissing: string[] = [];
    if (!secrets.wecomWebhookUrl) {
      wecomMissing.push('企业微信群机器人 Webhook URL');
    }

    // 7. DingTalk
    const dingtalkMissing: string[] = [];
    if (!secrets.dingtalkWebhookUrl) {
      dingtalkMissing.push('钉钉群机器人 Webhook URL');
    }

    return {
      browser: browserReadiness,
      desktop: desktopReadiness,
      bark: {
        enabled: config.channels.bark.enabled,
        ready: barkMissing.length === 0,
        mode: 'apns-push',
        missingFields: barkMissing
      },
      ntfy: {
        enabled: config.channels.ntfy.enabled,
        ready: ntfyMissing.length === 0,
        mode: 'ntfy-json',
        missingFields: ntfyMissing
      },
      feishu: {
        enabled: config.channels.feishu.enabled,
        ready: feishuMissing.length === 0,
        mode: config.channels.feishu.mode,
        missingFields: feishuMissing
      },
      wecom: {
        enabled: config.channels.wecom.enabled,
        ready: wecomMissing.length === 0,
        mode: 'webhook',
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
    secrets: Record<string, string>,
    config?: NotificationsConfig
  ): Record<NotificationSecretKey, MaskedNotificationSecretView> {
    const out = {} as Record<NotificationSecretKey, MaskedNotificationSecretView>;
    for (const key of NOTIFICATION_SECRET_KEYS) {
      const value = secrets[key];
      if (typeof value === 'string' && value.length > 0) {
        out[key] = {
          hasSecret: true,
          maskedPreview: maskWebhookOrSecret(
            key,
            value,
            key === 'barkDeviceKey' ? config?.channels.bark.serverUrl : undefined
          )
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
      secrets: this.buildMaskedSecrets(secrets, config),
      feishuSyncReuse: feishuReuse.status,
      readiness,
      enabledChannelCount,
      readyChannelCount,
      desktopPlatform: this.platform,
      recentHistory: history.entries.slice(0, 30),
      ...this.scheduleStatus(),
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

    const rawBarkSecret = patch.secrets?.barkDeviceKey;
    let parsedBarkSecret: ParsedBarkCredentials | null = null;
    if (
      typeof rawBarkSecret === 'string' &&
      rawBarkSecret.trim().length > 0 &&
      !isMaskedPlaceholder(rawBarkSecret.trim()) &&
      !rawBarkSecret.includes('••••')
    ) {
      parsedBarkSecret = parseBarkCredentials(
        rawBarkSecret,
        patch.channels?.bark?.serverUrl ?? DEFAULT_BARK_SERVER_URL
      );
      if (!parsedBarkSecret.deviceKey) {
        throw new NotificationError(
          'VALIDATION_ERROR',
          'Bark 推送地址中缺少 Device Key，请粘贴 Bark 首页复制的完整推送地址、curl 示例或纯 Device Key。',
          400
        );
      }
    }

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
          browser: {
            ...current.channels.browser,
            ...(patch.channels?.browser ?? {})
          },
          desktop: {
            ...current.channels.desktop,
            ...(patch.channels?.desktop ?? {})
          },
          bark: {
            ...current.channels.bark,
            ...(patch.channels?.bark ?? {}),
            ...(parsedBarkSecret?.hasExplicitServerUrl
              ? { serverUrl: parsedBarkSecret.serverUrl }
              : {})
          },
          ntfy: {
            ...current.channels.ntfy,
            ...(patch.channels?.ntfy ?? {})
          },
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
          secretPatch[k] = k === 'barkDeviceKey' && parsedBarkSecret
            ? parsedBarkSecret.deviceKey
            : trimmed;
        }
      }
      if (Object.keys(secretPatch).length > 0) {
        await mergeConnectorSecrets(this.spaceDir, NOTIFICATIONS_SECRET_ID, secretPatch);
      }
    }

    const snapshot = await this.getStatus();
    this.schedules.wake('settings');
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
    entryId: string;
    channelId: NotificationChannelId;
    config: NotificationsConfig;
    secrets: Record<string, string>;
    feishuReuse: InternalFeishuSyncReuseData;
    title: string;
    body: string;
    level: NotificationsConfig['minLevel'];
    category: string;
    source: string;
    url?: string;
    nowDate: Date;
  }): Promise<NotificationChannelDelivery> {
    const {
      entryId,
      channelId,
      config,
      secrets,
      feishuReuse,
      title,
      body,
      level,
      category,
      source,
      url,
      nowDate
    } = params;

    if (channelId === 'browser') {
      const startedAt = Date.now();
      const bc = config.channels.browser;
      const deliveredClients =
        this.onBrowserNotification?.({
          id: entryId,
          title,
          body,
          level,
          category,
          source,
          url,
          toastInForeground: bc.toastInForeground,
          nativePopup: bc.nativePopup,
          createdAt: nowDate.toISOString()
        }) ?? 0;
      const clientCount = typeof deliveredClients === 'number' ? deliveredClients : 0;
      return {
        channelId: 'browser',
        mode: bc.nativePopup ? 'sse-toast+native' : 'sse-toast',
        ok: clientCount > 0 && (bc.toastInForeground || bc.nativePopup),
        durationMs: Math.max(0, Date.now() - startedAt),
        ...(clientCount === 0
          ? { error: '没有在线的工作台页面', errorHint: '请打开工作台并检查实时连接后重试。' }
          : !bc.toastInForeground && !bc.nativePopup
            ? { error: '站内横幅和系统通知均已关闭' }
            : { summary: `已向 ${clientCount} 个在线页面广播，系统通知由浏览器控制` })
      };
    }

    if (channelId === 'desktop') {
      const desktopUrl = url || this.getLocalWorkbenchUrl?.();
      return sendDesktopNotification({
        payload: { title, body, level, category, url: desktopUrl },
        sound: config.channels.desktop.sound,
        platform: this.platform,
        execFileFn: this.execFileFn
      });
    }

    if (channelId === 'bark') {
      const barkKeyRaw = secrets.barkDeviceKey?.trim() ?? '';
      if (!barkKeyRaw) {
        return {
          channelId: 'bark',
          mode: 'apns-push',
          ok: false,
          durationMs: 0,
          error: '尚未配置 Bark 推送地址或 Device Key。'
        };
      }
      return sendBarkNotification({
        deviceKeyOrUrl: barkKeyRaw,
        serverUrl: config.channels.bark.serverUrl,
        group: config.channels.bark.group,
        sound: config.channels.bark.sound,
        levelMode: config.channels.bark.levelMode,
        payload: { title, body, level, category, url },
        fetchFn: this.fetchFn
      });
    }

    if (channelId === 'ntfy') {
      const topic = config.channels.ntfy.topic.trim();
      if (!topic) {
        return {
          channelId: 'ntfy',
          mode: 'ntfy-json',
          ok: false,
          durationMs: 0,
          error: '尚未填写 ntfy 订阅 Topic。'
        };
      }
      return sendNtfyNotification({
        serverUrl: config.channels.ntfy.serverUrl,
        topic,
        accessToken: secrets.ntfyAccessToken?.trim() || undefined,
        payload: { title, body, level, category, url },
        fetchFn: this.fetchFn
      });
    }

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

  async send(rawInput: NotificationSendInput, schedule?: {
    deliveryId: string;
    stillCurrent: () => boolean;
  }): Promise<NotificationDispatchResult> {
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

    // A cancellation or replacement may have committed while configuration was loading.
    if (schedule && !schedule.stillCurrent()) return makeSuppressed('cancelled');
    const entryId = makeNotificationId();
    const deliveries = await Promise.all(
      targetChannels.map((channelId) =>
        this.deliverToChannel({
          entryId,
          channelId,
          config,
          secrets,
          feishuReuse,
          title: input.title,
          body: input.body,
          level: input.level,
          category: input.category,
          source: input.source,
          url: resolvedUrl,
          nowDate
        })
      )
    );

    const sentCount = deliveries.filter((d) => d.ok).length;
    const failedCount = deliveries.length - sentCount;

    const entry: NotificationHistoryEntry = {
      id: entryId,
      ...(schedule && sentCount > 0 ? { scheduleDeliveryId: schedule.deliveryId } : {}),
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

  private async deliverScheduled(input: ParsedNotificationSendInput, deliveryId: string, current: () => boolean) {
    // If the process died after recording a successful send but before deleting the
    // leased row, recover the receipt without submitting it to the channel again.
    const history = await this.readHistoryUnlocked();
    if (history.entries.some(entry => entry.scheduleDeliveryId === deliveryId)) return 'complete';
    if (input.source.startsWith('plugin:')) {
      const pluginId = input.source.slice('plugin:'.length);
      const { plugins } = await listAvailablePluginsWithWarnings(this.repoRoot, this.spaceDir);
      const owner = plugins.find(p => p.manifest.id === pluginId);
      if (!owner?.enabled || !owner.manifest.permissions.includes('notifications:send')) return 'plugin';
    }
    const config = await this.readConfig();
    if (!input.force && (!config.enabled ||
        NOTIFICATION_LEVEL_PRIORITY[input.level] < NOTIFICATION_LEVEL_PRIORITY[config.minLevel] ||
        (isWithinQuietHours(config.quietHours, this.now()) &&
          !(input.level === 'urgent' && config.quietHours.allowUrgent)))) return 'settings';
    const channels = (input.channels ?? NOTIFICATION_CHANNEL_IDS).filter(id => config.channels[id].enabled);
    if (!channels.length) return 'settings';
    // On boot, a browser-only reminder must survive until the first page connects.
    if (channels.every(c => c === 'browser') && this.hasBrowserClient && !this.hasBrowserClient()) {
      return 'browser';
    }
    const result = await this.send({ ...input, channels }, { deliveryId, stillCurrent: current });
    if (result.sentCount || result.suppressedReason === 'deduped-cooldown' ||
        result.suppressedReason === 'cancelled') return 'complete';
    return result.suppressed ? 'settings' : 'retry';
  }

  private scheduleStatus() {
    try {
      return { scheduled: this.schedules.list() };
    } catch {
      return { scheduleError: '定时通知读取失败，请检查本机通知数据库。原文件已保留。' };
    }
  }

  restoreScheduledNotifications() {
    this.schedules.start();
  }

  browserConnected() {
    this.schedules.wake('browser');
  }

  runDueNotifications() {
    return this.schedules.runDue();
  }

  dispose() {
    return this.schedules.close();
  }

  scheduleNotification(params: {
    scheduleId: string;
    delayMs: number;
    input: NotificationSendInput;
  }): ScheduledNotificationView {
    return this.schedules.schedule(params);
  }

  cancelScheduledNotification(scheduleId: string, expectedDue?: string): boolean {
    return this.schedules.cancel(scheduleId, expectedDue);
  }

  cancelPluginSchedules(pluginId: string) {
    this.schedules.cancelPrefix(`plugin:${pluginId}:`);
  }

  clearScheduledNotifications() {
    this.schedules.cancelPrefix('');
  }

  listScheduledNotifications(prefix?: string): ScheduledNotificationView[] {
    return this.schedules.list(prefix);
  }

  /**
   * Reconcile timed reminders stored in `my-space/data/core-memo/memo-list.json`
   * against the durable kernel notification schedule store (`scheduled.sqlite`).
   * Ensures reminders survive tab close, server restart, and MCP/file writes.
   */
  async syncMemoReminders(): Promise<{
    scheduled: number;
    cancelled: number;
    kept: number;
  }> {
    const existingList = this.schedules.list(MEMO_SCHEDULE_PREFIX);
    const existingMap = new Map(existingList.map((entry) => [entry.scheduleId, entry]));

    const { plugins } = await listAvailablePluginsWithWarnings(this.repoRoot, this.spaceDir);
    const memoPlugin = plugins.find((p) => p.manifest.id === MEMO_PLUGIN_ID);
    if (
      !memoPlugin?.enabled ||
      !memoPlugin.manifest.permissions.includes('notifications:send')
    ) {
      if (existingList.length > 0) {
        this.schedules.cancelPrefix(MEMO_SCHEDULE_PREFIX);
      }
      return { scheduled: 0, cancelled: existingList.length, kept: 0 };
    }

    const memoCard =
      memoPlugin.manifest.slots.bentoCards.find((c) => c.id === 'memo-list') ??
      memoPlugin.manifest.slots.bentoCards[0];
    if (!memoCard) {
      return { scheduled: 0, cancelled: 0, kept: existingList.length };
    }

    const dataPath = resolveSafeChild(this.spaceDir, 'data', MEMO_PLUGIN_ID, memoCard.dataFile);
    if (!fsSync.existsSync(dataPath)) {
      if (existingList.length > 0) {
        this.schedules.cancelPrefix(MEMO_SCHEDULE_PREFIX);
      }
      return { scheduled: 0, cancelled: existingList.length, kept: 0 };
    }

    let payload: GalleryShelfPayload;
    try {
      payload = (await readCardDataFile(dataPath, memoCard)) as GalleryShelfPayload;
    } catch {
      return { scheduled: 0, cancelled: 0, kept: existingList.length };
    }

    const config = await this.readConfig();
    const rawBaseUrl = config.publicBaseUrl.trim() || this.getLocalWorkbenchUrl?.()?.trim() || '';
    let memoLinkUrl: string | undefined;
    if (rawBaseUrl) {
      try {
        const parsedUrl = new URL(rawBaseUrl);
        if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
          memoLinkUrl = `${rawBaseUrl.replace(/\/+$/, '')}/#pack/core-memo/memo-list`;
        }
      } catch {
        memoLinkUrl = undefined;
      }
    }

    const nowMs = this.now().getTime();
    const activeScheduleIds = new Set<string>();
    let scheduled = 0;
    let kept = 0;

    for (const item of payload.items ?? []) {
      if (item.archived || !item.remindAt) continue;
      const dueMs = Date.parse(item.remindAt);
      if (!Number.isFinite(dueMs)) continue;

      const scheduleId = `${MEMO_SCHEDULE_PREFIX}${item.id}`;
      const existing = existingMap.get(scheduleId);

      // Keep an already-armed overdue reminder (e.g. waiting for browser reconnect),
      // but never freshly schedule historical/past timestamps.
      if (dueMs <= nowMs) {
        if (existing && Math.abs(Date.parse(existing.deliverAt) - dueMs) < 1500) {
          activeScheduleIds.add(scheduleId);
          kept += 1;
        }
        continue;
      }

      const title = `备忘提醒：${item.title}`.slice(0, 120);
      if (
        existing &&
        Math.abs(Date.parse(existing.deliverAt) - dueMs) < 1500 &&
        existing.title === title
      ) {
        activeScheduleIds.add(scheduleId);
        kept += 1;
        continue;
      }

      const dueDate = new Date(dueMs);
      const pad = (n: number) => String(n).padStart(2, '0');
      const timeLabel = `${dueDate.getFullYear()}-${pad(dueDate.getMonth() + 1)}-${pad(dueDate.getDate())} ${pad(dueDate.getHours())}:${pad(dueDate.getMinutes())}`;
      const summaryLine =
        item.subtitle?.trim() ||
        item.comment
          ?.replace(/\r\n/g, '\n')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 220) ||
        '';

      const bodyLines = [`提醒时间：${timeLabel} · 分类：${item.status}`];
      if (summaryLine) {
        bodyLines.push(summaryLine);
      }
      const delayMs = Math.min(MAX_NOTIFICATION_DELAY_MS, Math.max(1000, dueMs - nowMs));
      const dueIso = dueDate.toISOString();

      this.schedules.schedule({
        scheduleId,
        delayMs,
        input: {
          title,
          body: bodyLines.join('\n').slice(0, 4000),
          level: 'warning',
          category: 'memo-reminder',
          source: `plugin:${MEMO_PLUGIN_ID}`,
          ...(memoLinkUrl ? { url: memoLinkUrl } : {}),
          dedupeKey: `${scheduleId}:${dueIso}`,
          cooldownMs: DEDUPE_RETENTION_MS
        }
      });
      activeScheduleIds.add(scheduleId);
      scheduled += 1;
    }

    let cancelled = 0;
    for (const existing of existingList) {
      if (!activeScheduleIds.has(existing.scheduleId)) {
        if (this.schedules.cancel(existing.scheduleId)) {
          cancelled += 1;
        }
      }
    }

    return { scheduled, cancelled, kept };
  }

  async checkCountdownAlerts(options?: {
    packId?: string;
    force?: boolean;
  }): Promise<CountdownCheckReport> {
    const force = Boolean(options?.force);
    const filterPackId = options?.packId?.trim() || undefined;
    const config = await this.readConfig();
    if (!force && (!config.enabled || !config.triggers.countdownAlerts)) {
      return {
        ok: true,
        checkedPacks: 0,
        checkedEvents: 0,
        matchedCount: 0,
        sentCount: 0,
        skippedCount: 0,
        matches: []
      };
    }

    const hasAnyEnabled = NOTIFICATION_CHANNEL_IDS.some((id) => config.channels[id].enabled);
    if (!hasAnyEnabled) {
      return {
        ok: true,
        checkedPacks: 0,
        checkedEvents: 0,
        matchedCount: 0,
        sentCount: 0,
        skippedCount: 0,
        matches: []
      };
    }

    // Read enabled packs from my-space/layout.json (when filterPackId is omitted)
    let enabledPacks: Set<string> | null = null;
    try {
      const layoutRaw = await fs.readFile(resolveSafeChild(this.spaceDir, 'layout.json'), 'utf-8');
      const layout = JSON.parse(layoutRaw) as Partial<Layout>;
      if (Array.isArray(layout.enabledPacks) && layout.enabledPacks.length > 0) {
        enabledPacks = new Set(layout.enabledPacks);
      }
    } catch {
      if (!filterPackId) {
        return {
          ok: true,
          checkedPacks: 0,
          checkedEvents: 0,
          matchedCount: 0,
          sentCount: 0,
          skippedCount: 0,
          matches: []
        };
      }
    }

    // Resolve plugin effective settings (e.g. core-subscriptions advanceNoticeDays)
    const advanceDaysByPlugin = new Map<string, number>();
    try {
      const { plugins } = await listAvailablePluginsWithWarnings(this.repoRoot, this.spaceDir);
      for (const lookup of plugins) {
        const schemaField = lookup.manifest.slots.settingsSchema.find(
          (f) => f.key === 'advanceNoticeDays'
        );
        const stateVal = lookup.state?.settings?.advanceNoticeDays;
        const candidate =
          typeof stateVal === 'number'
            ? stateVal
            : typeof schemaField?.defaultValue === 'number'
              ? schemaField.defaultValue
              : undefined;
        if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) {
          advanceDaysByPlugin.set(lookup.manifest.id, Math.min(90, Math.floor(candidate)));
        }
      }
    } catch {
      // Fallback to default 1-day advance window
    }

    const packs = await listAvailablePacks(this.repoRoot, this.spaceDir);
    const todayYmd = formatLocalYmd(this.now());
    let checkedPacks = 0;
    let checkedEvents = 0;
    let matchedCount = 0;
    let sentCount = 0;
    let skippedCount = 0;
    const matches: CountdownCheckMatch[] = [];

    for (const pack of packs) {
      const packId = pack.manifest.id;
      if (filterPackId && packId !== filterPackId) {
        continue;
      }
      if (!filterPackId && enabledPacks && !enabledPacks.has(packId)) {
        continue;
      }

      const countdownCards = pack.manifest.cards.filter((c) => c.mold === 'countdown-alert');
      if (countdownCards.length === 0) continue;
      checkedPacks += 1;

      const advanceNoticeDays =
        advanceDaysByPlugin.get(packId) ?? (packId === 'core-subscriptions' ? 5 : 1);

      for (const card of countdownCards) {
        const dataPath = resolveSafeChild(this.spaceDir, 'data', packId, card.dataFile);
        if (!fsSync.existsSync(dataPath)) continue;

        let payload: CountdownAlertPayload;
        try {
          payload = (await readCardDataFile(dataPath, card)) as CountdownAlertPayload;
        } catch {
          continue;
        }

        for (const event of payload.events ?? []) {
          checkedEvents += 1;
          const daysLeft = diffCalendarDays(event.targetDate, todayYmd);
          if (daysLeft === null) continue;

          let level: NotificationsConfig['minLevel'] | null = null;
          let timingText = '';
          if (daysLeft === 0) {
            level = event.severity === 'urgent' ? 'urgent' : 'warning';
            timingText = '今天到期';
          } else if (daysLeft > 0 && daysLeft <= advanceNoticeDays) {
            if (daysLeft === 1) {
              level = event.severity === 'urgent' ? 'urgent' : 'warning';
              timingText = '明天到期（还剩 1 天）';
            } else {
              level =
                event.severity === 'urgent' || daysLeft <= 3
                  ? 'warning'
                  : 'info';
              timingText = `还有 ${daysLeft} 天到期`;
            }
          } else if (
            daysLeft < 0 &&
            daysLeft >= -7 &&
            (event.severity === 'urgent' || packId === 'core-subscriptions')
          ) {
            level = 'urgent';
            timingText = `已逾期 ${Math.abs(daysLeft)} 天`;
          }

          if (!level) continue;
          matchedCount += 1;

          const bodyLines = [
            `板块：${pack.manifest.name} · ${card.title}`,
            `目标日期：${event.targetDate}（${timingText}）`
          ];
          if (event.category) {
            bodyLines.push(`分类：${event.category}`);
          }
          if (event.note) {
            bodyLines.push(`备注：${event.note}`);
          }

          const titlePrefix =
            packId === 'core-subscriptions' ? '订阅到期提醒' : `${pack.manifest.name}提醒`;

          const res = await this.send({
            title: `${titlePrefix}：${event.label}（${timingText}）`,
            body: bodyLines.join('\n'),
            level,
            category: packId === 'core-subscriptions' ? 'subscription-renewal' : 'countdown',
            source: `plugin:${packId}`,
            dedupeKey: `plugin:${packId}:countdown:${card.id}:${event.id}:${todayYmd}`,
            cooldownMs: COUNTDOWN_ALERT_COOLDOWN_MS,
            force
          });

          const sent = !res.suppressed && res.sentCount > 0;
          if (sent) {
            sentCount += 1;
          } else {
            skippedCount += 1;
          }

          matches.push({
            packId,
            packName: pack.manifest.name,
            cardId: card.id,
            eventId: event.id,
            label: event.label,
            targetDate: event.targetDate,
            daysLeft,
            advanceNoticeDays,
            timingText,
            sent,
            sentChannels: res.sentCount,
            failedChannels: res.failedCount,
            ...(res.suppressedReason ? { suppressedReason: res.suppressedReason } : {})
          });
        }
      }
    }

    return {
      ok: true,
      checkedPacks,
      checkedEvents,
      matchedCount,
      sentCount,
      skippedCount,
      matches
    };
  }
}

export function createNotificationHub(options: NotificationHubOptions): NotificationHub {
  return new NotificationHub(options);
}
