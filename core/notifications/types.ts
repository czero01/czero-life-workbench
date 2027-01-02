import { z } from 'zod';

export const NOTIFICATIONS_DIR_NAME = 'notifications' as const;
export const NOTIFICATIONS_CONFIG_FILE = 'config.json' as const;
export const NOTIFICATIONS_SCHEDULE_FILE = 'scheduled.sqlite' as const;
export const MAX_NOTIFICATION_DELAY_MS = 3650 * 24 * 60 * 60 * 1000;
export const NotificationDelaySchema = z.number().int().min(1000).max(MAX_NOTIFICATION_DELAY_MS);
export const NotificationScheduleIdSchema = z.string().trim().regex(/^[a-zA-Z0-9._-]{1,80}$/);
export const NOTIFICATIONS_HISTORY_FILE = 'history.json' as const;
export const NOTIFICATIONS_SECRET_ID = 'notifications' as const;

export const DEFAULT_FEISHU_API_BASE = 'https://open.feishu.cn' as const;
export const DEFAULT_BARK_SERVER_URL = 'https://api.day.app' as const;
export const DEFAULT_NTFY_SERVER_URL = 'https://ntfy.sh' as const;

export const NOTIFICATION_CHANNEL_IDS = [
  'desktop',
  'bark',
  'ntfy',
  'feishu',
  'wecom',
  'dingtalk'
] as const;
export const NotificationChannelIdSchema = z.enum(NOTIFICATION_CHANNEL_IDS);
export type NotificationChannelId = z.infer<typeof NotificationChannelIdSchema>;

/** Legacy channel IDs kept readable for historical delivery logs and deprecated inputs. */
export const LEGACY_NOTIFICATION_CHANNEL_IDS = ['browser'] as const;
export const NotificationDeliveryChannelIdSchema = z.enum([
  ...NOTIFICATION_CHANNEL_IDS,
  ...LEGACY_NOTIFICATION_CHANNEL_IDS
]);
export type NotificationDeliveryChannelId = z.infer<typeof NotificationDeliveryChannelIdSchema>;

export const NOTIFICATION_LEVELS = ['info', 'success', 'warning', 'urgent'] as const;
export const NotificationLevelSchema = z.enum(NOTIFICATION_LEVELS);
export type NotificationLevel = z.infer<typeof NotificationLevelSchema>;

export const NOTIFICATION_LEVEL_PRIORITY: Record<NotificationLevel, number> = {
  info: 0,
  success: 1,
  warning: 2,
  urgent: 3
};

export const NOTIFICATION_SECRET_KEYS = [
  'feishuWebhookUrl',
  'feishuWebhookSecret',
  'wecomWebhookUrl',
  'dingtalkWebhookUrl',
  'dingtalkWebhookSecret',
  'barkDeviceKey',
  'ntfyAccessToken'
] as const;

export type NotificationSecretKey = (typeof NOTIFICATION_SECRET_KEYS)[number];

const HttpUrlSchema = z
  .string()
  .trim()
  .url()
  .refine(
    (val) => {
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    },
    { message: '仅支持 http:// 或 https:// 协议地址' }
  );

const OptionalHttpUrlSchema = z
  .string()
  .trim()
  .max(512)
  .refine(
    (val) => {
      if (!val) return true;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    },
    { message: '地址格式无效，请填写以 http:// 或 https:// 开头的完整地址' }
  );

const TimeHmSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式必须为 HH:MM（如 23:00）');

export const DesktopChannelConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    sound: z.boolean().default(true)
  })
  .passthrough();

export type DesktopChannelConfig = z.infer<typeof DesktopChannelConfigSchema>;

export const BarkLevelModeSchema = z.enum(['auto', 'active', 'timeSensitive', 'passive']);
export type BarkLevelMode = z.infer<typeof BarkLevelModeSchema>;

export const BarkChannelConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    serverUrl: HttpUrlSchema.default(DEFAULT_BARK_SERVER_URL),
    group: z.string().trim().max(64).default('C-Zero LifeOS'),
    sound: z.string().trim().max(48).default(''),
    levelMode: BarkLevelModeSchema.default('auto')
  })
  .passthrough();

export type BarkChannelConfig = z.infer<typeof BarkChannelConfigSchema>;

const NtfyTopicSchema = z
  .string()
  .trim()
  .max(64)
  .refine(
    (val) => val.length === 0 || /^[a-zA-Z0-9_-]{1,64}$/.test(val),
    { message: 'ntfy 订阅 Topic 仅支持英文字母、数字、下划线和短横线（最长 64 位）' }
  );

export const NtfyChannelConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    serverUrl: HttpUrlSchema.default(DEFAULT_NTFY_SERVER_URL),
    topic: NtfyTopicSchema.default('')
  })
  .passthrough();

export type NtfyChannelConfig = z.infer<typeof NtfyChannelConfigSchema>;

export const FeishuNotificationModeSchema = z.enum(['webhook', 'feishu-sync-app']);
export type FeishuNotificationMode = z.infer<typeof FeishuNotificationModeSchema>;

export const FeishuReceiveIdTypeSchema = z.enum(['open_id', 'chat_id', 'user_id']);
export type FeishuReceiveIdType = z.infer<typeof FeishuReceiveIdTypeSchema>;

export const FeishuChannelConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    mode: FeishuNotificationModeSchema.default('webhook'),
    /** Optional override when mode === 'feishu-sync-app'. Empty uses feishu-sync oauthUser.openId. */
    receiveId: z.string().trim().max(128).default(''),
    receiveIdType: FeishuReceiveIdTypeSchema.default('open_id')
  })
  .passthrough();

export type FeishuChannelConfig = z.infer<typeof FeishuChannelConfigSchema>;

export const WecomChannelConfigSchema = z
  .object({
    enabled: z.boolean().default(false)
  })
  .passthrough();

export type WecomChannelConfig = z.infer<typeof WecomChannelConfigSchema>;

export const DingtalkChannelConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    /** Optional security keyword configured on DingTalk custom robot (auto-included if missing). */
    keyword: z.string().trim().max(64).default('')
  })
  .passthrough();

export type DingtalkChannelConfig = z.infer<typeof DingtalkChannelConfigSchema>;

export const QuietHoursConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    start: TimeHmSchema.default('23:00'),
    end: TimeHmSchema.default('08:00'),
    allowUrgent: z.boolean().default(true)
  })
  .passthrough();

export type QuietHoursConfig = z.infer<typeof QuietHoursConfigSchema>;

export const NotificationTriggersConfigSchema = z
  .object({
    countdownAlerts: z.boolean().default(true),
    connectorSyncErrors: z.boolean().default(true),
    feishuSyncAlerts: z.boolean().default(true)
  })
  .passthrough();

export type NotificationTriggersConfig = z.infer<typeof NotificationTriggersConfigSchema>;

export const NotificationsConfigSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    enabled: z.boolean().default(true),
    publicBaseUrl: OptionalHttpUrlSchema.default(''),
    minLevel: NotificationLevelSchema.default('info'),
    quietHours: QuietHoursConfigSchema.default({}),
    triggers: NotificationTriggersConfigSchema.default({}),
    channels: z
      .object({
        desktop: DesktopChannelConfigSchema.default({}),
        bark: BarkChannelConfigSchema.default({}),
        ntfy: NtfyChannelConfigSchema.default({}),
        feishu: FeishuChannelConfigSchema.default({}),
        wecom: WecomChannelConfigSchema.default({}),
        dingtalk: DingtalkChannelConfigSchema.default({})
      })
      .passthrough()
      .default({})
  })
  .passthrough();

export type NotificationsConfig = z.infer<typeof NotificationsConfigSchema>;

export const NotificationsSecretsPatchSchema = z
  .object({
    feishuWebhookUrl: z.union([OptionalHttpUrlSchema, z.null()]).optional(),
    feishuWebhookSecret: z.union([z.string().trim().max(256), z.null()]).optional(),
    wecomWebhookUrl: z.union([OptionalHttpUrlSchema, z.null()]).optional(),
    dingtalkWebhookUrl: z.union([OptionalHttpUrlSchema, z.null()]).optional(),
    dingtalkWebhookSecret: z.union([z.string().trim().max(256), z.null()]).optional(),
    barkDeviceKey: z.union([z.string().trim().max(2048), z.null()]).optional(),
    ntfyAccessToken: z.union([z.string().trim().max(256), z.null()]).optional()
  })
  .strict();

export type NotificationsSecretsPatch = z.infer<typeof NotificationsSecretsPatchSchema>;

export const NotificationsConfigPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    publicBaseUrl: OptionalHttpUrlSchema.optional(),
    minLevel: NotificationLevelSchema.optional(),
    quietHours: QuietHoursConfigSchema.partial().optional(),
    triggers: NotificationTriggersConfigSchema.partial().optional(),
    channels: z
      .object({
        desktop: DesktopChannelConfigSchema.partial().optional(),
        bark: BarkChannelConfigSchema.partial().optional(),
        ntfy: NtfyChannelConfigSchema.partial().optional(),
        feishu: FeishuChannelConfigSchema.partial().optional(),
        wecom: WecomChannelConfigSchema.partial().optional(),
        dingtalk: DingtalkChannelConfigSchema.partial().optional()
      })
      .strict()
      .optional(),
    secrets: NotificationsSecretsPatchSchema.optional()
  })
  .strict();

export type NotificationsConfigPatch = z.infer<typeof NotificationsConfigPatchSchema>;

export const NotificationSendInputSchema = z.object({
  title: z.string().trim().min(1, '通知标题不能为空').max(120),
  body: z.string().trim().min(1, '通知内容不能为空').max(4000),
  level: NotificationLevelSchema.default('info'),
  category: z.string().trim().max(64).default('general'),
  source: z.string().trim().max(80).default('manual'),
  url: OptionalHttpUrlSchema.optional(),
  dedupeKey: z.string().trim().max(200).optional(),
  cooldownMs: z.number().int().min(0).max(7 * 24 * 60 * 60 * 1000).optional(),
  channels: z.array(NotificationDeliveryChannelIdSchema).min(1).optional(),
  force: z.boolean().default(false)
});

export type NotificationSendInput = z.input<typeof NotificationSendInputSchema>;
export type ParsedNotificationSendInput = z.infer<typeof NotificationSendInputSchema>;

export const NotificationTestInputSchema = z
  .object({
    channelId: NotificationChannelIdSchema.optional(),
    title: z.string().trim().min(1).max(120).optional(),
    body: z.string().trim().min(1).max(1000).optional()
  })
  .optional();

export type NotificationTestInput = z.infer<typeof NotificationTestInputSchema>;

export const NotificationChannelDeliverySchema = z.object({
  channelId: NotificationDeliveryChannelIdSchema,
  mode: z.string(),
  ok: z.boolean(),
  statusCode: z.number().int().optional(),
  durationMs: z.number().int().nonnegative(),
  summary: z.string().optional(),
  error: z.string().optional(),
  errorHint: z.string().optional()
});

export type NotificationChannelDelivery = z.infer<typeof NotificationChannelDeliverySchema>;

export const NotificationHistoryEntrySchema = z.object({
  scheduleDeliveryId: z.string().optional(),
  id: z.string().min(1),
  title: z.string(),
  body: z.string(),
  level: NotificationLevelSchema,
  category: z.string(),
  source: z.string(),
  createdAt: z.string(),
  suppressedReason: z.string().optional(),
  deliveries: z.array(NotificationChannelDeliverySchema).default([])
});

export type NotificationHistoryEntry = z.infer<typeof NotificationHistoryEntrySchema>;

export const NotificationHistoryStoreSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  updatedAt: z.string(),
  dedupeSentAt: z.record(z.string(), z.number()).default({}),
  entries: z.array(NotificationHistoryEntrySchema).default([])
});

export type NotificationHistoryStore = z.infer<typeof NotificationHistoryStoreSchema>;

export interface MaskedNotificationSecretView {
  hasSecret: boolean;
  maskedPreview: string;
}

export interface FeishuSyncReuseStatus {
  available: boolean;
  configured: boolean;
  authorized: boolean;
  hasAppCredentials: boolean;
  hasOpenId: boolean;
  appId: string | null;
  apiBaseUrl: string;
  userName: string | null;
  openIdMasked: string | null;
  consoleUrl: string | null;
  reason: string;
}

export interface ChannelReadinessView {
  enabled: boolean;
  ready: boolean;
  mode: string;
  missingFields: string[];
}

export interface WorkbenchNotificationAlertEvent {
  id: string;
  title: string;
  body: string;
  level: NotificationLevel;
  category: string;
  source: string;
  url?: string;
  createdAt: string;
}

/** @deprecated Use WorkbenchNotificationAlertEvent. */
export type BrowserNotificationAlertEvent = WorkbenchNotificationAlertEvent;

export interface NotificationsStatusSnapshot {
  config: NotificationsConfig;
  secrets: Record<NotificationSecretKey, MaskedNotificationSecretView>;
  feishuSyncReuse: FeishuSyncReuseStatus;
  readiness: Record<NotificationChannelId, ChannelReadinessView>;
  enabledChannelCount: number;
  readyChannelCount: number;
  desktopPlatform: string;
  recentHistory: NotificationHistoryEntry[];
  scheduled?: ScheduledNotificationView[];
  scheduleError?: string;
  updatedAt: string;
}

export interface NotificationDispatchResult {
  ok: boolean;
  entry: NotificationHistoryEntry;
  sentCount: number;
  failedCount: number;
  suppressed: boolean;
  suppressedReason?: string;
}

export interface ScheduledNotificationView {
  scheduleId: string;
  title: string;
  level: NotificationLevel;
  category: string;
  source: string;
  delayMs: number;
  deliverAt: string;
  createdAt: string;
}

export interface CountdownCheckMatch {
  packId: string;
  packName: string;
  cardId: string;
  eventId: string;
  label: string;
  targetDate: string;
  daysLeft: number;
  advanceNoticeDays: number;
  timingText: string;
  sent: boolean;
  sentChannels: number;
  failedChannels: number;
  suppressedReason?: string;
}

export interface CountdownCheckReport {
  ok: true;
  checkedPacks: number;
  checkedEvents: number;
  matchedCount: number;
  sentCount: number;
  skippedCount: number;
  matches: CountdownCheckMatch[];
}

export class NotificationError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'NotificationError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}
