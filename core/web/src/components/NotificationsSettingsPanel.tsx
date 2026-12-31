import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Dices,
  Eye,
  EyeOff,
  Globe, History, PanelsTopLeft, Radio, MessagesSquare, SendHorizontal, Feather,
  AppWindow, BellRing, type LucideIcon,
  Loader2,
  Monitor,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  XCircle
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BarkLevelMode,
  FeishuNotificationMode,
  FeishuReceiveIdType,
  NotificationChannelId,
  NotificationLevel,
  NotificationsConfigPatch,
  NotificationsStatusSnapshot
} from '../../../notifications/types.js';
import {
  maskBarkDeviceKey,
  parseBarkCredentials
} from '../../../notifications/channels/barkParser.js';
import {
  cancelScheduledReminder,
  clearNotificationHistoryApi,
  fetchNotificationsStatus,
  testNotificationChannel,
  updateNotificationsConfig
} from '../hooks/useNotificationApi.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';
import { browserPermission as getBrowserNotificationPermission, waitForBrowserTest, type TestFeedback } from '../utils/browserNotification.js';
import { NotificationSetupGuide, type GuideId, type GuidePosition, type GuidedChannel } from './NotificationSetupGuide.js';
import '../styles/notifications.css';

export interface NotificationsSettingsPanelProps {
  notificationTick?: number;
  liveConnected?: boolean;
  syncTick?: number;
  onStatusSummaryChange?: (summary: { enabledCount: number; readyCount: number }) => void;
}

const CHANNEL_ORDER: NotificationChannelId[] = [
  'browser',
  'desktop',
  'bark',
  'ntfy',
  'feishu',
  'wecom',
  'dingtalk'
];

// Temporarily hide WeCom and DingTalk in the UI while keeping backend config/secrets intact.
const HIDDEN_CHANNELS = new Set<NotificationChannelId>(['wecom', 'dingtalk']);

const VISIBLE_CHANNEL_ORDER: NotificationChannelId[] = CHANNEL_ORDER.filter(
  (id) => !HIDDEN_CHANNELS.has(id)
);

const CHANNEL_META: Record<
  NotificationChannelId,
  { label: string; shortDesc: string; icon: LucideIcon }
> = {
  browser: {
    icon: Globe,
    label: '浏览器',
    shortDesc: '工作台打开时接收站内横幅和系统通知'
  },
  desktop: {
    icon: Monitor,
    label: '本机桌面',
    shortDesc: '操作系统原生横幅通知（关掉浏览器也能收到）'
  },
  bark: {
    icon: Smartphone,
    label: 'Bark',
    shortDesc: '通过 Bark 向 Apple 设备推送通知'
  },
  ntfy: {
    icon: Radio,
    label: 'ntfy',
    shortDesc: '通过订阅频道接收跨平台通知'
  },
  feishu: {
    icon: Feather,
    label: '飞书',
    shortDesc: '复用飞书同步应用私聊直发 / 群机器人 Webhook'
  },
  wecom: {
    icon: MessagesSquare,
    label: '企业微信',
    shortDesc: '通过企业微信群机器人发送通知'
  },
  dingtalk: {
    icon: SendHorizontal,
    label: '钉钉',
    shortDesc: '群机器人 Webhook（加签 / 自定义关键词）'
  }
};

interface SetupIssue {
  field: string;
  message: string;
  invalid?: boolean;
}

type SecretFieldId =
  | 'barkDeviceKey'
  | 'ntfyAccessToken'
  | 'feishuWebhookUrl'
  | 'feishuWebhookSecret'
  | 'wecomWebhookUrl'
  | 'dingtalkWebhookUrl'
  | 'dingtalkWebhookSecret';

function webhookIssue(channel: 'feishu' | 'wecom' | 'dingtalk', raw: string, saved?: boolean): SetupIssue | null {
  const field = 'ntf-' + channel + '-webhook';
  const value = raw.trim();
  if (!value) return saved ? null : { field, message: '请粘贴' + CHANNEL_META[channel].label + '群机器人的 Webhook 地址。' };
  if (!/^https?:\/\//i.test(value) || (URL.canParse && !URL.canParse(value))) {
    return { field, invalid: true, message: '请复制完整的机器人网址，包含开头的 https:// 和末尾的所有字符。' };
  }
  if (
    channel === 'feishu' &&
    /^https?:\/\/open\.(feishu\.cn|larksuite\.com)\/app\/cli_/i.test(value)
  ) {
    return {
      field,
      invalid: true,
      message: '这是飞书应用后台地址，不是群机器人 Webhook 地址。若要私聊自己，请切换「私聊自己 · 复用飞书同步应用」。'
    };
  }
  return null;
}

function inspectFeishuWebhookDraft(
  raw: string
): { kind: 'ok' | 'warn' | 'error'; message: string } | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^https?:\/\/open\.(feishu\.cn|larksuite\.com)\/app\/cli_/i.test(value)) {
    return {
      kind: 'error',
      message:
        '这看起来是飞书应用后台网址，不是群机器人 Webhook 地址。若要复用应用私聊自己，请点上方「私聊自己 · 复用飞书同步应用」；群机器人地址应包含 /bot/v2/hook/。'
    };
  }
  if (!/^https?:\/\//i.test(value) || (URL.canParse && !URL.canParse(value))) {
    return null;
  }
  if (/\/open-apis\/bot\/v2\/hook\/[a-zA-Z0-9_-]{6,}/i.test(value)) {
    return {
      kind: 'ok',
      message: '已识别为有效的飞书群机器人 Webhook 地址。'
    };
  }
  return {
    kind: 'warn',
    message:
      '标准飞书群机器人地址通常包含 /open-apis/bot/v2/hook/...，请确认已复制完整地址。'
  };
}

function inspectFeishuReceiveIdMismatch(
  rawId: string,
  receiveIdType: FeishuReceiveIdType
): string | null {
  const value = rawId.trim();
  if (!value) return null;
  if (value.startsWith('oc_') && receiveIdType !== 'chat_id') {
    return '以 oc_ 开头通常是飞书群聊 ID，建议将「接收人 ID 类型」切为「指定群聊 (chat_id)」。';
  }
  if (value.startsWith('ou_') && receiveIdType !== 'open_id') {
    return '以 ou_ 开头通常是成员 open_id，建议将「接收人 ID 类型」切为「私聊成员 (open_id)」。';
  }
  return null;
}

const URL_TOKEN_RE = /(https:\/\/[^\s<>()（）「」【】，。；！、"'`]+)/g;

function renderTextWithLinks(text: string): React.ReactNode {
  const parts = text.split(URL_TOKEN_RE);
  if (parts.length === 1) return text;
  return parts.map((part, index) => {
    if (index % 2 === 1 && part.startsWith('https://')) {
      const cleanHref = part.endsWith('?') ? part.slice(0, -1) : part;
      return (
        <a
          key={`${cleanHref}-${index}`}
          href={cleanHref}
          target="_blank"
          rel="noreferrer"
          className="cz-ntf-inline-link"
        >
          <span>{cleanHref}</span>
          <ArrowUpRight size={12} aria-hidden="true" />
        </a>
      );
    }
    return <React.Fragment key={index}>{part}</React.Fragment>;
  });
}

function generateRandomNtfyTopic(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let token = '';
  for (let i = 0; i < bytes.length; i += 1) {
    token += alphabet[bytes[i] % alphabet.length];
  }
  return `czero-${token}`;
}

function formatPlatformLabel(platform: string | undefined): string {
  if (platform === 'darwin') return 'macOS（原生通知中心）';
  if (platform === 'win32') return 'Windows（系统 Toast 通知）';
  if (platform === 'linux') return 'Linux（libnotify / notify-send）';
  return platform || '当前系统';
}

function formatTimeShort(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
  } catch {
    return iso;
  }
}

export const NotificationsSettingsPanel: React.FC<NotificationsSettingsPanelProps> = ({
  notificationTick = 0,
  liveConnected,
  syncTick = 0,
  onStatusSummaryChange
}) => {
  const [status, setStatus] = useState<NotificationsStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<NotificationChannelId>('browser');
  const [guidePositions, setGuidePositions] = useState<Partial<Record<GuideId, GuidePosition>>>({});
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingChannel, setTestingChannel] = useState<NotificationChannelId | 'all' | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [browserPermission, setBrowserPermission] = useState(getBrowserNotificationPermission);
  const [feedback, setFeedback] = useState<(TestFeedback & { channelId?: NotificationChannelId }) | null>(null);

  useEffect(() => {
    const refresh = () => setBrowserPermission(getBrowserNotificationPermission());
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    let permission: PermissionStatus | undefined;
    let disposed = false;
    void navigator.permissions?.query({ name: 'notifications' }).then((result) => {
      if (disposed) return;
      permission = result;
      permission.addEventListener('change', refresh);
    }).catch(() => { /* Focus events cover browsers without a permission observer. */ });
    return () => {
      disposed = true;
      permission?.removeEventListener('change', refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);

  // Browser draft
  const [browserEnabled, setBrowserEnabled] = useState(true);
  const [browserToastInForeground, setBrowserToastInForeground] = useState(true);
  const [browserNativePopup, setBrowserNativePopup] = useState(true);

  // Desktop draft
  const [desktopEnabled, setDesktopEnabled] = useState(false);
  const [desktopSound, setDesktopSound] = useState(true);

  // Bark draft
  const [barkEnabled, setBarkEnabled] = useState(false);
  const [barkServerUrl, setBarkServerUrl] = useState('https://api.day.app');
  const [barkDeviceKey, setBarkDeviceKey] = useState('');
  const [barkGroup, setBarkGroup] = useState('C-Zero LifeOS');
  const [barkSound, setBarkSound] = useState('');
  const [barkLevelMode, setBarkLevelMode] = useState<BarkLevelMode>('auto');

  // ntfy draft
  const [ntfyEnabled, setNtfyEnabled] = useState(false);
  const [ntfyServerUrl, setNtfyServerUrl] = useState('https://ntfy.sh');
  const [ntfyTopic, setNtfyTopic] = useState('');
  const [ntfyAccessToken, setNtfyAccessToken] = useState('');

  // Feishu draft
  const [feishuEnabled, setFeishuEnabled] = useState(false);
  const [feishuMode, setFeishuMode] = useState<FeishuNotificationMode>('webhook');
  const [feishuWebhookUrl, setFeishuWebhookUrl] = useState('');
  const [feishuWebhookSecret, setFeishuWebhookSecret] = useState('');
  const [feishuReceiveId, setFeishuReceiveId] = useState('');
  const [feishuReceiveIdType, setFeishuReceiveIdType] = useState<FeishuReceiveIdType>('open_id');
  const [feishuAdvancedOpen, setFeishuAdvancedOpen] = useState(false);

  // WeCom draft
  const [wecomEnabled, setWecomEnabled] = useState(false);
  const [wecomWebhookUrl, setWecomWebhookUrl] = useState('');

  // DingTalk draft
  const [dingtalkEnabled, setDingtalkEnabled] = useState(false);
  const [dingtalkWebhookUrl, setDingtalkWebhookUrl] = useState('');
  const [dingtalkWebhookSecret, setDingtalkWebhookSecret] = useState('');
  const [dingtalkKeyword, setDingtalkKeyword] = useState('');

  // Keep pasted Bark & Webhook URLs visible by default so users can verify copied text;
  // pure tokens/signing secrets start masked and can be revealed on demand.
  const [maskedFields, setMaskedFields] = useState<Record<SecretFieldId, boolean>>({
    barkDeviceKey: false,
    feishuWebhookUrl: false,
    wecomWebhookUrl: false,
    dingtalkWebhookUrl: false,
    ntfyAccessToken: true,
    feishuWebhookSecret: true,
    dingtalkWebhookSecret: true
  });
  const [dirtySecrets, setDirtySecrets] = useState<Partial<Record<SecretFieldId, boolean>>>({});

  const toggleMaskField = (field: SecretFieldId) => {
    setMaskedFields((prev) => ({ ...prev, [field]: !prev[field] }));
  };

  // Global policy draft
  const [masterEnabled, setMasterEnabled] = useState(true);
  const [publicBaseUrl, setPublicBaseUrl] = useState('');
  const [minLevel, setMinLevel] = useState<NotificationLevel>('info');
  const [quietEnabled, setQuietEnabled] = useState(false);
  const [quietStart, setQuietStart] = useState('23:00');
  const [quietEnd, setQuietEnd] = useState('08:00');
  const [quietAllowUrgent, setQuietAllowUrgent] = useState(true);
  const [triggerCountdown, setTriggerCountdown] = useState(true);
  const [triggerConnectorErrors, setTriggerConnectorErrors] = useState(true);
  const [triggerFeishuSyncAlerts, setTriggerFeishuSyncAlerts] = useState(true);

  // History, sync and focus events refresh status even while a form is being edited.
  const previousConfig = useRef<NotificationsStatusSnapshot['config'] | null>(null);
  const mutationSeqRef = useRef(0);
  const hydrateFromSnapshot = useCallback(
    (snap: NotificationsStatusSnapshot, savedChannel?: NotificationChannelId) => {
      setStatus(snap);
      onStatusSummaryChange?.({
        enabledCount: snap.enabledChannelCount,
        readyCount: snap.readyChannelCount
      });

      const cfg = snap.config;
      const prev = previousConfig.current;
      previousConfig.current = cfg;
      if (!prev || prev.enabled !== cfg.enabled) setMasterEnabled(cfg.enabled);
      if (!prev || prev.publicBaseUrl !== cfg.publicBaseUrl || prev.minLevel !== cfg.minLevel ||
        JSON.stringify(prev.quietHours) !== JSON.stringify(cfg.quietHours) ||
        JSON.stringify(prev.triggers) !== JSON.stringify(cfg.triggers)) {
        setPublicBaseUrl(cfg.publicBaseUrl ?? '');
        setMinLevel(cfg.minLevel);
        setQuietEnabled(cfg.quietHours.enabled);
        setQuietStart(cfg.quietHours.start);
        setQuietEnd(cfg.quietHours.end);
        setQuietAllowUrgent(cfg.quietHours.allowUrgent);
        setTriggerCountdown(cfg.triggers.countdownAlerts);
        setTriggerConnectorErrors(cfg.triggers.connectorSyncErrors);
        setTriggerFeishuSyncAlerts(cfg.triggers.feishuSyncAlerts);
      }
      const fieldChanged = <T,>(
        id: NotificationChannelId,
        select: (channels: NotificationsStatusSnapshot['config']['channels']) => T
      ) => !prev || id === savedChannel || select(prev.channels) !== select(cfg.channels);
      if (fieldChanged('browser', (c) => c.browser.enabled)) {
        setBrowserEnabled(cfg.channels.browser.enabled);
      }
      if (fieldChanged('browser', (c) => c.browser.toastInForeground)) {
        setBrowserToastInForeground(cfg.channels.browser.toastInForeground);
      }
      if (fieldChanged('browser', (c) => c.browser.nativePopup)) {
        setBrowserNativePopup(cfg.channels.browser.nativePopup);
      }
      if (fieldChanged('desktop', (c) => c.desktop.enabled)) {
        setDesktopEnabled(cfg.channels.desktop.enabled);
      }
      if (fieldChanged('desktop', (c) => c.desktop.sound)) {
        setDesktopSound(cfg.channels.desktop.sound);
      }
      if (fieldChanged('bark', (c) => c.bark.enabled)) {
        setBarkEnabled(cfg.channels.bark.enabled);
      }
      if (fieldChanged('bark', (c) => c.bark.serverUrl)) {
        setBarkServerUrl(cfg.channels.bark.serverUrl || 'https://api.day.app');
      }
      if (fieldChanged('bark', (c) => c.bark.group)) {
        setBarkGroup(cfg.channels.bark.group || 'C-Zero LifeOS');
      }
      if (fieldChanged('bark', (c) => c.bark.sound)) {
        setBarkSound(cfg.channels.bark.sound ?? '');
      }
      if (fieldChanged('bark', (c) => c.bark.levelMode)) {
        setBarkLevelMode(cfg.channels.bark.levelMode ?? 'auto');
      }
      if (fieldChanged('ntfy', (c) => c.ntfy.enabled)) {
        setNtfyEnabled(cfg.channels.ntfy.enabled);
      }
      if (fieldChanged('ntfy', (c) => c.ntfy.serverUrl)) {
        setNtfyServerUrl(cfg.channels.ntfy.serverUrl || 'https://ntfy.sh');
      }
      if (fieldChanged('ntfy', (c) => c.ntfy.topic)) {
        setNtfyTopic(cfg.channels.ntfy.topic ?? '');
      }
      if (fieldChanged('feishu', (c) => c.feishu.enabled)) {
        setFeishuEnabled(cfg.channels.feishu.enabled);
      }
      if (fieldChanged('feishu', (c) => c.feishu.mode)) {
        setFeishuMode(cfg.channels.feishu.mode);
      }
      if (fieldChanged('feishu', (c) => c.feishu.receiveId)) {
        setFeishuReceiveId(cfg.channels.feishu.receiveId ?? '');
      }
      if (fieldChanged('feishu', (c) => c.feishu.receiveIdType)) {
        setFeishuReceiveIdType(cfg.channels.feishu.receiveIdType ?? 'open_id');
      }
      if (
        fieldChanged('feishu', (c) => c.feishu.receiveId) &&
        ((cfg.channels.feishu.receiveId ?? '').trim().length > 0 ||
          (snap.feishuSyncReuse.hasAppCredentials && !snap.feishuSyncReuse.hasOpenId))
      ) {
        setFeishuAdvancedOpen(true);
      }
      if (fieldChanged('wecom', (c) => c.wecom.enabled)) {
        setWecomEnabled(cfg.channels.wecom.enabled);
      }
      if (fieldChanged('dingtalk', (c) => c.dingtalk.enabled)) {
        setDingtalkEnabled(cfg.channels.dingtalk.enabled);
      }
      if (fieldChanged('dingtalk', (c) => c.dingtalk.keyword)) {
        setDingtalkKeyword(cfg.channels.dingtalk.keyword ?? '');
      }
      if (savedChannel === 'bark') {
        setDirtySecrets((prev) => ({ ...prev, barkDeviceKey: false }));
      }
      if (savedChannel === 'ntfy') {
        setNtfyAccessToken('');
        setDirtySecrets((prev) => ({ ...prev, ntfyAccessToken: false }));
      }
      if (savedChannel === 'feishu' && cfg.channels.feishu.mode === 'webhook') {
        setFeishuWebhookSecret('');
        setDirtySecrets((prev) => ({
          ...prev,
          feishuWebhookUrl: false,
          feishuWebhookSecret: false
        }));
      }
      if (savedChannel === 'wecom') {
        setDirtySecrets((prev) => ({ ...prev, wecomWebhookUrl: false }));
      }
      if (savedChannel === 'dingtalk') {
        setDingtalkWebhookSecret('');
        setDirtySecrets((prev) => ({
          ...prev,
          dingtalkWebhookUrl: false,
          dingtalkWebhookSecret: false
        }));
      }
    },
    [onStatusSummaryChange]
  );

  useEffect(() => {
    let obsolete = false;
    const mutationAtStart = mutationSeqRef.current;
    void fetchNotificationsStatus().then((snap) => {
      if (!obsolete && mutationAtStart === mutationSeqRef.current) {
        hydrateFromSnapshot(snap);
      }
    }).catch((err) => {
      if (obsolete) return;
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '加载通知配置失败'
      });
    }).finally(() => {
      if (!obsolete) setLoading(false);
    });
    return () => { obsolete = true; };
  }, [hydrateFromSnapshot, notificationTick, syncTick]);

  const handleRequestBrowserPermission = async () => {
    if (typeof window === 'undefined' || !window.Notification) {
      setBrowserPermission('unsupported');
      return;
    }
    try {
      const result = await Notification.requestPermission();
      setBrowserPermission(result);
      if (result === 'granted') {
        setFeedback({
          type: 'ok',
          text: '已获得通知权限，可以保存并发送测试。'
        });
      } else if (result === 'denied') {
        setFeedback({
          type: 'warn',
          text: '通知权限已被阻止，可在地址栏的站点设置中重新允许。'
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '请求浏览器通知权限失败'
      });
    }
  };

  const handleCopy = async (key: string, value: string) => {
    const ok = await copyTextToClipboard(value);
    if (!ok) {
      setFeedback({ type: 'warn', text: '浏览器没有允许复制，请选中内容后手动复制。' });
      return;
    }
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 2000);
  };

  const buildChannelPatch = (channelId: NotificationChannelId): NotificationsConfigPatch => {
    if (channelId === 'browser') {
      return {
        channels: {
          browser: {
            enabled: browserEnabled,
            toastInForeground: browserToastInForeground,
            nativePopup: browserNativePopup
          }
        }
      };
    }

    if (channelId === 'desktop') {
      return {
        channels: {
          desktop: {
            enabled: desktopEnabled,
            sound: desktopSound
          }
        }
      };
    }

    if (channelId === 'bark') {
      const trimmedBark = barkDeviceKey.trim();
      const parsedBark = trimmedBark ? parseBarkCredentials(trimmedBark, barkServerUrl) : null;
      const secrets: NonNullable<NotificationsConfigPatch['secrets']> = {};
      if (dirtySecrets.barkDeviceKey && trimmedBark) {
        secrets.barkDeviceKey = trimmedBark;
      }
      return {
        channels: {
          bark: {
            enabled: barkEnabled,
            serverUrl:
              dirtySecrets.barkDeviceKey && parsedBark?.hasExplicitServerUrl
                ? parsedBark.serverUrl
                : barkServerUrl.trim() || 'https://api.day.app',
            group: barkGroup.trim() || 'C-Zero LifeOS',
            sound: barkSound.trim(),
            levelMode: barkLevelMode
          }
        },
        ...(Object.keys(secrets).length > 0 ? { secrets } : {})
      };
    }

    if (channelId === 'ntfy') {
      const secrets: NonNullable<NotificationsConfigPatch['secrets']> = {};
      if (ntfyAccessToken.trim()) secrets.ntfyAccessToken = ntfyAccessToken.trim();
      return {
        channels: {
          ntfy: {
            enabled: ntfyEnabled,
            serverUrl: ntfyServerUrl.trim() || 'https://ntfy.sh',
            topic: ntfyTopic.trim()
          }
        },
        ...(Object.keys(secrets).length > 0 ? { secrets } : {})
      };
    }

    if (channelId === 'feishu') {
      const secrets: NonNullable<NotificationsConfigPatch['secrets']> = {};
      if (feishuMode === 'webhook' && dirtySecrets.feishuWebhookUrl && feishuWebhookUrl.trim()) {
        secrets.feishuWebhookUrl = feishuWebhookUrl.trim();
      }
      if (feishuMode === 'webhook' && feishuWebhookSecret.trim()) {
        secrets.feishuWebhookSecret = feishuWebhookSecret.trim();
      }
      return {
        channels: {
          feishu: {
            enabled: feishuEnabled,
            mode: feishuMode,
            receiveId: feishuReceiveId.trim(),
            receiveIdType: feishuReceiveIdType
          }
        },
        ...(Object.keys(secrets).length > 0 ? { secrets } : {})
      };
    }

    if (channelId === 'wecom') {
      const secrets: NonNullable<NotificationsConfigPatch['secrets']> = {};
      if (dirtySecrets.wecomWebhookUrl && wecomWebhookUrl.trim()) {
        secrets.wecomWebhookUrl = wecomWebhookUrl.trim();
      }
      return {
        channels: {
          wecom: {
            enabled: wecomEnabled
          }
        },
        ...(Object.keys(secrets).length > 0 ? { secrets } : {})
      };
    }

    const secrets: NonNullable<NotificationsConfigPatch['secrets']> = {};
    if (dirtySecrets.dingtalkWebhookUrl && dingtalkWebhookUrl.trim()) {
      secrets.dingtalkWebhookUrl = dingtalkWebhookUrl.trim();
    }
    if (dingtalkWebhookSecret.trim()) secrets.dingtalkWebhookSecret = dingtalkWebhookSecret.trim();
    return {
      channels: {
        dingtalk: {
          enabled: dingtalkEnabled,
          keyword: dingtalkKeyword.trim()
        }
      },
      ...(Object.keys(secrets).length > 0 ? { secrets } : {})
    };
  };

  const handleSaveChannel = async (
    channelId: NotificationChannelId,
    silentSuccess = false
  ): Promise<NotificationsStatusSnapshot | null> => {
    mutationSeqRef.current += 1;
    setSaving(true);
    setFeedback(null);
    try {
      const snap = await updateNotificationsConfig(buildChannelPatch(channelId));
      hydrateFromSnapshot(snap, channelId);
      if (!silentSuccess) {
        const needsSecrets = channelId !== 'browser' && channelId !== 'desktop';
        setFeedback({
          channelId,
          type: 'ok',
          text: needsSecrets
            ? `已保存${CHANNEL_META[channelId].label}通知配置，密钥仅保存在本机。`
            : `已保存${CHANNEL_META[channelId].label}通知配置。`
        });
      }
      return snap;
    } catch (err) {
      setFeedback({
        channelId,
        type: 'error',
        text: err instanceof Error ? err.message : '保存通知配置失败'
      });
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAndTestChannel = async (channelId: NotificationChannelId) => {
    const saved = await handleSaveChannel(channelId, true);
    if (!saved) return;

    mutationSeqRef.current += 1;
    setTestingChannel(channelId);
    setFeedback(null);
    try {
      const res = await testNotificationChannel({ channelId });
      hydrateFromSnapshot(res.status);
      const delivery = res.entry.deliveries[0];
      if (delivery?.ok && channelId === 'browser') {
        setBrowserPermission(getBrowserNotificationPermission());
        setFeedback(await waitForBrowserTest(res.entry.id));
      } else if (delivery?.ok) {
        setFeedback({
          channelId,
          type: 'ok',
          text: `✓ ${delivery.summary ?? `${CHANNEL_META[channelId].label}测试消息发送成功`}（耗时 ${delivery.durationMs}ms）。`
        });
      } else {
        setFeedback({
          channelId,
          type: 'error',
          text: delivery?.error ?? '测试发送失败，请检查配置。',
          hint: delivery?.errorHint
        });
      }
    } catch (err) {
      setFeedback({
        channelId,
        type: 'error',
        text: err instanceof Error ? err.message : '发送测试通知失败'
      });
    } finally {
      setTestingChannel(null);
    }
  };

  const handleOneClickReuseFeishuSync = async () => {
    mutationSeqRef.current += 1;
    setSaving(true);
    setFeedback(null);
    try {
      const snap = await updateNotificationsConfig({
        enabled: true,
        channels: {
          feishu: {
            enabled: true,
            mode: 'feishu-sync-app',
            receiveId: '',
            receiveIdType: 'open_id'
          }
        }
      });
      hydrateFromSnapshot(snap, 'feishu');
      setFeedback({
        channelId: 'feishu',
        type: 'ok',
        text: '✓ 已启用并复用飞书同步应用凭据！请按上方指引确认已完成「添加机器人 → 开通 im:message:send_as_bot 应用身份权限 → 发布新版本」，再点「保存并发送测试」。'
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '复用飞书同步配置失败'
      });
    } finally {
      setSaving(false);
    }
  };

  const handleClearSecret = async (
    key: keyof NonNullable<NotificationsConfigPatch['secrets']>,
    label: string
  ) => {
    mutationSeqRef.current += 1;
    setSaving(true);
    setFeedback(null);
    try {
      const snap = await updateNotificationsConfig({
        secrets: { [key]: null }
      });
      if (key === 'barkDeviceKey') setBarkDeviceKey('');
      if (key === 'ntfyAccessToken') setNtfyAccessToken('');
      if (key === 'feishuWebhookUrl') setFeishuWebhookUrl('');
      if (key === 'feishuWebhookSecret') setFeishuWebhookSecret('');
      if (key === 'wecomWebhookUrl') setWecomWebhookUrl('');
      if (key === 'dingtalkWebhookUrl') setDingtalkWebhookUrl('');
      if (key === 'dingtalkWebhookSecret') setDingtalkWebhookSecret('');
      setDirtySecrets((prev) => ({ ...prev, [key]: false }));
      hydrateFromSnapshot(snap);
      setFeedback({ type: 'ok', text: `已清除「${label}」。` });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '清除密钥失败'
      });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleMaster = async (next: boolean) => {
    mutationSeqRef.current += 1;
    setMasterEnabled(next);
    setSaving(true);
    setFeedback(null);
    try {
      const snap = await updateNotificationsConfig({ enabled: next });
      hydrateFromSnapshot(snap);
      setFeedback({
        type: 'ok',
        text: next ? '✓ 已开启多端通知总开关' : '已暂停自动多端通知（手动测试仍可用）'
      });
    } catch (err) {
      setMasterEnabled(!next);
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '更新总开关失败'
      });
    } finally {
      setSaving(false);
    }
  };

  const setChannelEnabledDraft = (channelId: NotificationChannelId, value: boolean) => {
    switch (channelId) {
      case 'browser':
        setBrowserEnabled(value);
        break;
      case 'desktop':
        setDesktopEnabled(value);
        break;
      case 'bark':
        setBarkEnabled(value);
        break;
      case 'ntfy':
        setNtfyEnabled(value);
        break;
      case 'feishu':
        setFeishuEnabled(value);
        break;
      case 'wecom':
        setWecomEnabled(value);
        break;
      case 'dingtalk':
        setDingtalkEnabled(value);
        break;
    }
  };

  const handleToggleChannelEnabled = async (
    channelId: NotificationChannelId,
    next: boolean
  ) => {
    mutationSeqRef.current += 1;
    setChannelEnabledDraft(channelId, next);

    // Turning off a configured channel should not unexpectedly auto-expand its setup guide.
    if (!next && channelId !== 'browser' && channelId !== 'desktop') {
      const targetGuideId: GuideId =
        channelId === 'feishu' && feishuMode === 'feishu-sync-app' ? 'feishu-app' : channelId;
      const reuse = status?.feishuSyncReuse;
      const lastAppDelivery = status?.recentHistory
        .flatMap((entry) => entry.deliveries)
        .find((delivery) => delivery.channelId === 'feishu' && delivery.mode === 'feishu-sync-app');
      const currentDefaultStep = targetGuideId === 'feishu-app' && reuse?.available ? 1 : 0;
      const currentDefaultExpanded =
        !status?.readiness[channelId]?.ready ||
        !status.readiness[channelId].enabled ||
        (channelId === 'feishu' && status.config.channels.feishu.mode !== feishuMode) ||
        (targetGuideId === 'feishu-app' && Boolean(lastAppDelivery && !lastAppDelivery.ok));
      setGuidePositions((prev) =>
        prev[targetGuideId]
          ? prev
          : { ...prev, [targetGuideId]: { step: currentDefaultStep, expanded: currentDefaultExpanded } }
      );
    }

    setSaving(true);
    setFeedback(null);
    try {
      const channelPatch: NonNullable<NotificationsConfigPatch['channels']> =
        channelId === 'feishu' &&
        next &&
        feishuMode === 'feishu-sync-app' &&
        status?.feishuSyncReuse.available
          ? { feishu: { enabled: true, mode: 'feishu-sync-app' } }
          : { [channelId]: { enabled: next } };
      const snap = await updateNotificationsConfig({ channels: channelPatch });
      hydrateFromSnapshot(snap);
      setFeedback({
        channelId,
        type: 'ok',
        text: next
          ? `✓ 已开启${CHANNEL_META[channelId].label}推送`
          : `已关闭${CHANNEL_META[channelId].label}推送`
      });
    } catch (err) {
      setChannelEnabledDraft(channelId, !next);
      setFeedback({
        channelId,
        type: 'error',
        text: err instanceof Error ? err.message : `更新${CHANNEL_META[channelId].label}推送开关失败`
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestAllEnabled = async () => {
    mutationSeqRef.current += 1;
    setTestingChannel('all');
    setFeedback(null);
    try {
      const res = await testNotificationChannel({});
      hydrateFromSnapshot(res.status);
      const browser = res.entry.deliveries.find((item) => item.channelId === 'browser');
      if (browser?.ok) {
        setBrowserPermission(getBrowserNotificationPermission());
        const result = await waitForBrowserTest(res.entry.id);
        const others = res.entry.deliveries.filter((item) => item.channelId !== 'browser');
        const failed = others.filter((item) => !item.ok);
        setFeedback({
          type: failed.length ? 'warn' : result.type,
          text: result.text + (others.length ? ` 其他通道成功 ${others.length - failed.length}，失败 ${failed.length}。` : ''),
          hint: [result.hint, failed[0]?.error].filter(Boolean).join(' ')
        });
      } else if (res.failedCount === 0 && res.sentCount > 0) {
        setFeedback({
          type: 'ok',
          text: `✓ 已向 ${res.sentCount} 个已启用通道成功发送测试通知！`
        });
      } else {
        const failed = res.entry.deliveries.find((d) => !d.ok);
        setFeedback({
          type: res.sentCount > 0 ? 'warn' : 'error',
          text: `测试完成：成功 ${res.sentCount}，失败 ${res.failedCount}${failed?.error ? `（${failed.error}）` : ''}`,
          hint: failed?.errorHint
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '批量测试发送失败'
      });
    } finally {
      setTestingChannel(null);
    }
  };

  const handleSaveGlobalPolicy = async () => {
    mutationSeqRef.current += 1;
    setSaving(true);
    setFeedback(null);
    try {
      const snap = await updateNotificationsConfig({
        enabled: masterEnabled,
        publicBaseUrl: publicBaseUrl.trim(),
        minLevel,
        quietHours: {
          enabled: quietEnabled,
          start: quietStart,
          end: quietEnd,
          allowUrgent: quietAllowUrgent
        },
        triggers: {
          countdownAlerts: triggerCountdown,
          connectorSyncErrors: triggerConnectorErrors,
          feishuSyncAlerts: triggerFeishuSyncAlerts
        }
      });
      hydrateFromSnapshot(snap);
      setFeedback({ type: 'ok', text: '已保存通知规则与免打扰时段。' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存推送策略失败'
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCancelReminder = async (id: string, deliverAt: string) => {
    mutationSeqRef.current += 1;
    setSaving(true);
    try {
      const result = await cancelScheduledReminder(id, deliverAt);
      hydrateFromSnapshot(result.status);
      setFeedback(result.cancelled ? { type: 'ok', text: '已取消定时通知。' }
        : { type: 'error', text: '提醒已发送或改期，列表已刷新。' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : '取消定时通知失败' });
    } finally {
      setCancelTarget(null);
      setSaving(false);
    }
  };

  const handleClearHistory = async () => {
    mutationSeqRef.current += 1;
    setSaving(true);
    try {
      const snap = await clearNotificationHistoryApi();
      hydrateFromSnapshot(snap);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '清空历史记录失败'
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading && !status) {
    return (
      <div id="notifications" className="cz-muted-text">
        正在加载多端通知配置…
      </div>
    );
  }

  const feishuReuse = status?.feishuSyncReuse;
  const secrets = status?.secrets;
  const permissionLabel = {
    granted: '已允许', denied: '已阻止', default: '尚未允许', unsupported: '不支持', insecure: '连接不安全'
  }[browserPermission];
  const permissionHelp = {
    granted: '若未看到弹窗，请检查系统通知设置和专注模式。',
    denied: '请在地址栏的站点设置中允许通知。',
    default: '允许后，浏览器才能发送系统通知。',
    unsupported: '当前浏览器仅支持站内横幅。',
    insecure: '请通过 HTTPS 或本机地址打开工作台。'
  }[browserPermission];
  const noBrowserOutput = browserEnabled && !browserToastInForeground && !browserNativePopup;
  const savedBrowser = status?.config.channels.browser;
  const browserNeedsAttention = liveConnected === false ||
    (!savedBrowser?.toastInForeground && (!savedBrowser?.nativePopup || browserPermission !== 'granted'));
  const ntfySubscribeUrl = ntfyTopic.trim()
    ? `${(ntfyServerUrl.trim() || 'https://ntfy.sh').replace(/\/+$/, '')}/${ntfyTopic.trim()}`
    : '';

  const guidedChannel = activeTab === 'browser' || activeTab === 'desktop' ? null : activeTab;
  const guideId = guidedChannel === 'feishu' && feishuMode === 'feishu-sync-app' ? 'feishu-app' : guidedChannel;
  const enabled: Record<GuidedChannel, boolean> = {
    bark: barkEnabled, ntfy: ntfyEnabled, feishu: feishuEnabled, wecom: wecomEnabled, dingtalk: dingtalkEnabled
  };
  const trimmedBarkInput = barkDeviceKey.trim();
  const parsedBarkPreview = trimmedBarkInput
    ? parseBarkCredentials(trimmedBarkInput, barkServerUrl)
    : null;
  const required: Record<GuideId, SetupIssue | null> = {
    bark: trimmedBarkInput
      ? parsedBarkPreview?.deviceKey
        ? null
        : {
            field: 'ntf-bark-key',
            invalid: true,
            message: '地址中缺少设备密钥，请从 Bark 首页复制完整推送地址、curl 示例或纯 Device Key。'
          }
      : secrets?.barkDeviceKey?.hasSecret && status?.readiness.bark?.ready
        ? null
        : { field: 'ntf-bark-key', message: '请粘贴 Bark 首页的推送地址、curl 示例或 Device Key。' },
    ntfy: /^[a-zA-Z0-9_-]{1,64}$/.test(ntfyTopic.trim()) ? null
      : { field: 'ntf-ntfy-topic', invalid: Boolean(ntfyTopic.trim()), message: ntfyTopic.trim()
        ? '请只填频道名，限 64 位以内的字母、数字、短横线或下划线。' : '请生成或填写频道名，并在手机上订阅。' },
    feishu: webhookIssue('feishu', feishuWebhookUrl, secrets?.feishuWebhookUrl?.hasSecret),
    'feishu-app': !feishuReuse?.hasAppCredentials
      ? { field: 'ntf-feishu-connection', message: '请先在「同步与访问」连接飞书应用。' }
      : feishuReceiveId.trim() || feishuReuse.hasOpenId ? null
      : { field: 'ntf-feishu-receive-id', message: '请完成飞书账号授权，或指定接收人。' },
    wecom: webhookIssue('wecom', wecomWebhookUrl, secrets?.wecomWebhookUrl?.hasSecret),
    dingtalk: webhookIssue('dingtalk', dingtalkWebhookUrl, secrets?.dingtalkWebhookUrl?.hasSecret)
  };
  const missing = guideId && required[guideId];
  const lastFeishuAppDelivery = status?.recentHistory
    .flatMap((entry) => entry.deliveries)
    .find((delivery) => delivery.channelId === 'feishu' && delivery.mode === 'feishu-sync-app');
  const feishuAppVerified = Boolean(lastFeishuAppDelivery?.ok);
  const feishuAppLastFailed = Boolean(lastFeishuAppDelivery && !lastFeishuAppDelivery.ok);
  const feishuWebhookPreview = inspectFeishuWebhookDraft(feishuWebhookUrl);
  const feishuReceiveIdMismatch = inspectFeishuReceiveIdMismatch(
    feishuReceiveId,
    feishuReceiveIdType
  );
  const feishuConsoleBase = feishuReuse?.consoleUrl ?? null;
  const feishuCapabilityUrl = feishuConsoleBase ? `${feishuConsoleBase}/capability` : null;
  const feishuAuthUrl = feishuConsoleBase ? `${feishuConsoleBase}/auth` : null;
  const feishuVersionUrl = feishuConsoleBase ? `${feishuConsoleBase}/version/create` : null;

  const openFeishuAppGuideStep = (stepIndex: number) => {
    setGuidePositions((prev) => ({
      ...prev,
      'feishu-app': { step: stepIndex, expanded: true }
    }));
  };

  const defaultGuidePosition = (gId: GuideId, channel: GuidedChannel): GuidePosition => {
    const defaultStep = gId === 'feishu-app' && feishuReuse?.available ? 1 : 0;
    const defaultExpanded =
      !status?.readiness[channel]?.ready ||
      !status.readiness[channel].enabled ||
      (channel === 'feishu' && status.config.channels.feishu.mode !== feishuMode) ||
      (gId === 'feishu-app' && feishuAppLastFailed);
    return { step: defaultStep, expanded: defaultExpanded };
  };

  const setupGuide = guidedChannel && guideId && (
    <NotificationSetupGuide
      key={guideId}
      id={guideId}
      position={guidePositions[guideId] ?? defaultGuidePosition(guideId, guidedChannel)}
      onChange={(position) => setGuidePositions((prev) => ({ ...prev, [guideId]: position }))}
      enabled={enabled[guidedChannel]}
      missing={missing?.field}
      feishuContext={
        guideId === 'feishu-app'
          ? {
              available: Boolean(feishuReuse?.available),
              hasAppCredentials: Boolean(feishuReuse?.hasAppCredentials),
              hasOpenId: Boolean(feishuReuse?.hasOpenId),
              appId: feishuReuse?.appId ?? null,
              userName: feishuReuse?.userName ?? null,
              openIdMasked: feishuReuse?.openIdMasked ?? null,
              consoleUrl: feishuConsoleBase,
              onSwitchToWebhook: () => {
                setFeishuMode('webhook');
                setFeedback(null);
              }
            }
          : undefined
      }
    />
  );

  const feishuErrorQuickFix = (() => {
    if (
      !feedback ||
      feedback.type !== 'error' ||
      feedback.channelId !== 'feishu' ||
      feishuMode !== 'feishu-sync-app'
    ) {
      return null;
    }
    const combined = `${feedback.text} ${feedback.hint ?? ''}`;
    const isScopeError =
      combined.includes('99991672') || combined.includes('im:message:send_as_bot');
    const isBotAbilityError = combined.includes('230006');
    const isAvailabilityError = combined.includes('230027');
    if (!isScopeError && !isBotAbilityError && !isAvailabilityError) return null;

    return (
      <div className="cz-ntf-fix-bar" role="group" aria-label="快捷排查操作">
        {isScopeError && (
          <>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => void handleCopy('feishu-scope', 'im:message:send_as_bot')}
            >
              {copiedKey === 'feishu-scope' ? (
                <Check size={13} aria-hidden="true" />
              ) : (
                <Copy size={13} aria-hidden="true" />
              )}
              <span>
                {copiedKey === 'feishu-scope' ? '已复制权限名' : '复制 im:message:send_as_bot'}
              </span>
            </button>
            {feishuAuthUrl && (
              <a
                href={feishuAuthUrl}
                target="_blank"
                rel="noreferrer"
                className="cz-btn cz-btn-compact"
              >
                <span>① 前往权限管理</span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
            )}
            {feishuVersionUrl && (
              <a
                href={feishuVersionUrl}
                target="_blank"
                rel="noreferrer"
                className="cz-btn cz-btn-compact"
              >
                <span>② 创建并发布新版本</span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => openFeishuAppGuideStep(2)}
            >
              <span>定位到指引第 3 步</span>
            </button>
          </>
        )}
        {isBotAbilityError && (
          <>
            {feishuCapabilityUrl && (
              <a
                href={feishuCapabilityUrl}
                target="_blank"
                rel="noreferrer"
                className="cz-btn cz-btn-compact"
              >
                <span>① 打开添加应用能力</span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
            )}
            {feishuVersionUrl && (
              <a
                href={feishuVersionUrl}
                target="_blank"
                rel="noreferrer"
                className="cz-btn cz-btn-compact"
              >
                <span>② 创建并发布新版本</span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => openFeishuAppGuideStep(1)}
            >
              <span>定位到指引第 2 步</span>
            </button>
          </>
        )}
        {isAvailabilityError && (
          <>
            {feishuVersionUrl && (
              <a
                href={feishuVersionUrl}
                target="_blank"
                rel="noreferrer"
                className="cz-btn cz-btn-compact"
              >
                <span>前往检查可用范围并发布</span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => openFeishuAppGuideStep(3)}
            >
              <span>定位到指引第 4 步</span>
            </button>
          </>
        )}
      </div>
    );
  })();

  const showInlineResult = guidedChannel && feedback?.channelId === guidedChannel;
  const result = feedback && (
    <div className={`cz-ntf-result is-${feedback.type}`} role="status">
      {feedback.type === 'ok' ? <CheckCircle2 size={17} /> : <AlertTriangle size={17} />}
      <div className="cz-ntf-result-body">
        <div>{renderTextWithLinks(feedback.text)}</div>
        {feedback.hint && <p>{renderTextWithLinks(feedback.hint)}</p>}
        {feishuErrorQuickFix}
      </div>
    </div>
  );
  const guidedActions = guidedChannel && (
    <div className="cz-ntf-actions-row ntf-guided-actions">
      {showInlineResult && result}
      <span className="cz-ntf-help" aria-live="polite">
        {missing?.message ?? (!enabled[guidedChannel] ? '通道未开启，测试后也不会自动推送。'
          : !masterEnabled ? '测试可用。若要日常接收提醒，请打开页顶的「自动通知」。'
          : '测试仅发往当前通道。')}
      </span>
      <div className="cz-ntf-btn-group">
        <button type="button" className="cz-btn cz-btn-compact" disabled={saving || testingChannel !== null || missing?.invalid}
          onClick={() => void handleSaveChannel(guidedChannel)}>
          保存配置
        </button>
        <button type="button" className="cz-btn cz-btn-compact is-primary"
          disabled={saving || testingChannel !== null || Boolean(missing)}
          onClick={() => void handleSaveAndTestChannel(guidedChannel)}>
          {testingChannel === guidedChannel ? <Loader2 size={13} className="cz-spin" aria-hidden="true" />
            : <Send size={13} aria-hidden="true" />}
          保存并发送测试
        </button>
      </div>
    </div>
  );

  return (
    <div id="notifications" className="cz-ntf-panel">
      {/* Summary Header Bar */}
      <div className="cz-ntf-hero">
        <div className="cz-ntf-hero-main">
          <span className="cz-ntf-mark"><Bell size={22} aria-hidden="true" /></span>
          <div>
            <h3>消息通知</h3>
            <p className="cz-ntf-help">
              {masterEnabled ? `已启用 ${status?.enabledChannelCount ?? 0} 个通道` : '已暂停自动通知，仍可手动测试'}
            </p>
          </div>
        </div>

        <div className="cz-ntf-hero-actions">
          <label className="cz-ntf-switch">
            <input
              type="checkbox"
              checked={masterEnabled}
              disabled={saving || testingChannel !== null}
              onChange={(e) => void handleToggleMaster(e.target.checked)}
            />
            <span>自动通知</span>
          </label>

          <button
            type="button"
            className="cz-btn cz-btn-compact"
            disabled={
              testingChannel !== null ||
              saving ||
              (status?.enabledChannelCount ?? 0) === 0
            }
            onClick={() => void handleTestAllEnabled()}
          >
            {testingChannel === 'all' ? (
              <Loader2 size={13} className="cz-spin" aria-hidden="true" />
            ) : (
              <Send size={13} aria-hidden="true" />
            )}
            <span>测试已启用通道</span>
          </button>
        </div>
      </div>

      {!showInlineResult && result}

      <div className="cz-ntf-workspace">
        <div className="cz-ntf-tabs" role="tablist" aria-label="通知通道">
          {VISIBLE_CHANNEL_ORDER.map((id) => {
            const r = status?.readiness[id];
            const ready = r?.ready && (id !== 'browser' || !browserNeedsAttention);
            const Icon = CHANNEL_META[id].icon;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                tabIndex={activeTab === id ? 0 : -1}
                onKeyDown={(event) => {
                  const tabs = event.currentTarget.parentElement!.querySelectorAll('button');
                  const index = VISIBLE_CHANNEL_ORDER.indexOf(id);
                  const next = {
                    ArrowRight: (index + 1) % tabs.length,
                    ArrowDown: (index + 1) % tabs.length,
                    ArrowLeft: (index + tabs.length - 1) % tabs.length,
                    ArrowUp: (index + tabs.length - 1) % tabs.length,
                    Home: 0,
                    End: tabs.length - 1
                  }[event.key];
                  if (next === undefined) return;
                  event.preventDefault();
                  tabs[next].focus();
                  tabs[next].click();
                }}
                title={CHANNEL_META[id].shortDesc}
                aria-selected={activeTab === id}
                aria-label={`${CHANNEL_META[id].label}，${r?.enabled ? ready ? '已启用' : '需要检查' : '未启用'}`}
                className={`cz-ntf-tab${activeTab === id ? ' is-active' : ''}`}
                onClick={() => {
                  setActiveTab(id);
                  setFeedback(null);
                }}
              >
                <Icon size={17} aria-hidden="true" />
                {CHANNEL_META[id].label}
                {r?.enabled && <span className={`cz-ntf-tab-dot ${ready ? 'is-ready' : 'is-warn'}`} aria-hidden="true" />}
              </button>
            );
          })}
        </div>

      {/* 1. Browser Channel */}
      {activeTab === 'browser' && (
        <div className="cz-ntf-card" role="tabpanel" aria-label="浏览器通知配置">
          <div className="cz-ntf-card-head cz-ntf-browser-head">
            <div>
              <h4 className="cz-ntf-card-title">
                浏览器通知
                {liveConnected !== undefined && (
                  <span className={`cz-ntf-connection${liveConnected ? '' : ' is-offline'}`}>
                    {liveConnected ? '实时连接正常' : '等待重新连接'}
                  </span>
                )}
              </h4>
              <p className="cz-ntf-help">请保持工作台页面打开。</p>
            </div>
            <label className="cz-ntf-switch">
              <input type="checkbox" aria-label="启用浏览器推送" checked={browserEnabled}
                disabled={saving || testingChannel !== null}
                onChange={(e) => void handleToggleChannelEnabled('browser', e.target.checked)} />
            </label>
          </div>

          <div className="cz-ntf-options">
            <label className="cz-ntf-switch">
              <PanelsTopLeft size={18} aria-hidden="true" />
              <span>站内横幅<small>在工作台顶部显示新消息。</small></span>
              <input type="checkbox" checked={browserToastInForeground} disabled={!browserEnabled}
                onChange={(e) => setBrowserToastInForeground(e.target.checked)} />
            </label>
            <label className="cz-ntf-switch">
              <BellRing size={18} aria-hidden="true" />
              <span>系统通知<small>{browserToastInForeground
                ? '切换到其他页面或应用时提醒，测试时也会触发。'
                : '通过系统通知中心提醒，包括工作台在前台时。'}</small></span>
              <input type="checkbox" checked={browserNativePopup} disabled={!browserEnabled}
                onChange={(e) => setBrowserNativePopup(e.target.checked)} />
            </label>
            {browserNativePopup && browserEnabled && (
              <div className="cz-ntf-permission">
                <AppWindow size={18} aria-hidden="true" />
                <span>浏览器权限<small>{permissionHelp}</small></span>
                {browserPermission === 'default' ? (
                  <button type="button" className="cz-btn cz-btn-compact" onClick={() => void handleRequestBrowserPermission()}>
                    允许通知
                  </button>
                ) : (
                  <strong className={browserPermission === 'granted' ? 'is-granted' : ''}>
                    {browserPermission === 'granted' && <CheckCircle2 size={14} aria-hidden="true" />}
                    {permissionLabel}
                  </strong>
                )}
              </div>
            )}
          </div>
          <div className="cz-ntf-actions-row">
            <span className="cz-ntf-help">{noBrowserOutput ? '请至少选择一种提醒方式。'
              : !browserEnabled ? '此通道已关闭，开启后才会接收提醒。' : !masterEnabled ? '自动通知已暂停。' : ''}</span>
            <div className="cz-ntf-btn-group">
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={saving || testingChannel !== null || noBrowserOutput}
                onClick={() => void handleSaveChannel('browser')}
              >
                保存配置
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={saving || testingChannel !== null || !browserEnabled || noBrowserOutput}
                onClick={() => void handleSaveAndTestChannel('browser')}
              >
                {testingChannel === 'browser' ? (
                  <Loader2 size={13} className="cz-spin" aria-hidden="true" />
                ) : (
                  <Send size={13} aria-hidden="true" />
                )}
                <span>保存并发送测试</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Desktop Native OS Channel */}
      {activeTab === 'desktop' && (
        <div className="cz-ntf-card" role="tabpanel" aria-label="本机桌面通知配置">
          <div className="cz-ntf-card-head">
            <h4 className="cz-ntf-card-title">
              <Monitor size={16} aria-hidden="true" />
              <span>本机桌面通知</span>
              <span className="cz-badge">{formatPlatformLabel(status?.desktopPlatform)}</span>
            </h4>
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={desktopEnabled}
                disabled={saving || testingChannel !== null}
                onChange={(e) => void handleToggleChannelEnabled('desktop', e.target.checked)}
              />
              <span>启用桌面通知</span>
            </label>
          </div>

          <div className="cz-ntf-note">
            只要工作台服务在运行，关闭浏览器后也能在这台电脑上收到通知。
            {status?.desktopPlatform === 'darwin' && (
              <>
                <br />
                如果未看到横幅，请在「系统设置 → 通知」中检查终端、脚本编辑器或 <code>terminal-notifier</code> 的通知权限。
              </>
            )}
          </div>

          <div className="cz-ntf-triggers-grid">
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={desktopSound}
                onChange={(e) => setDesktopSound(e.target.checked)}
              />
              <span>播放系统提示音</span>
            </label>
          </div>

          <div className="cz-ntf-actions-row">
            <span className="cz-ntf-help">
              {status?.readiness.desktop.missingFields.length
                ? status.readiness.desktop.missingFields.join('、')
                : '仅在运行工作台的电脑上提醒'}
            </span>
            <div className="cz-ntf-btn-group">
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveChannel('desktop')}
              >
                保存配置
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveAndTestChannel('desktop')}
              >
                {testingChannel === 'desktop' ? (
                  <Loader2 size={13} className="cz-spin" aria-hidden="true" />
                ) : (
                  <Send size={13} aria-hidden="true" />
                )}
                <span>保存并发送桌面测试</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 3. Bark (Apple Ecosystem) */}
      {activeTab === 'bark' && (
        <div className="cz-ntf-card" role="tabpanel" aria-label="Bark 通知配置">
          <div className="cz-ntf-card-head">
            <h4 className="cz-ntf-card-title">
              <Smartphone size={16} aria-hidden="true" />
              <span>Bark 通知</span>
              <span className="cz-badge">Apple 设备</span>
            </h4>
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={barkEnabled}
                disabled={saving || testingChannel !== null}
                onChange={(e) => void handleToggleChannelEnabled('bark', e.target.checked)}
              />
              <span>启用 Bark 推送</span>
            </label>
          </div>

          {setupGuide}

          <div className="cz-ntf-form-grid">
            <div className="cz-ntf-field is-full">
              <div className="cz-ntf-field-label">
                <label htmlFor="ntf-bark-key">Bark 推送地址或 Device Key</label>
                {secrets?.barkDeviceKey?.hasSecret && (
                  <span className="cz-ntf-secret-tag cz-mono-num">
                    <span>已保存：{secrets.barkDeviceKey.maskedPreview}</span>
                    <button
                      type="button"
                      className="cz-ntf-secret-clear"
                      onClick={() => void handleClearSecret('barkDeviceKey', 'Bark Device Key')}
                    >
                      清除
                    </button>
                  </span>
                )}
              </div>
              <div className="cz-ntf-input-wrap">
                <input
                  id="ntf-bark-key"
                  className="cz-ntf-input cz-mono-num"
                  type={maskedFields.barkDeviceKey ? 'password' : 'text'}
                  autoComplete="off"
                  spellCheck={false}
                  value={barkDeviceKey}
                  onChange={(e) => {
                    const nextValue = e.target.value;
                    setBarkDeviceKey(nextValue);
                    setDirtySecrets((prev) => ({
                      ...prev,
                      barkDeviceKey: nextValue.trim().length > 0
                    }));
                  }}
                  placeholder={
                    secrets?.barkDeviceKey?.hasSecret
                      ? '已保存，留空保持不变；粘贴新地址、curl 示例或 Key 则覆盖'
                      : '直接粘贴 Bark 复制的 curl 示例、https://api.day.app/你的Key/... 或纯 Device Key'
                  }
                />
                <button
                  type="button"
                  className="cz-ntf-input-toggle"
                  aria-label={maskedFields.barkDeviceKey ? '显示 Bark 地址或密钥' : '隐藏 Bark 地址或密钥'}
                  title={maskedFields.barkDeviceKey ? '显示内容' : '隐藏内容'}
                  onClick={() => toggleMaskField('barkDeviceKey')}
                >
                  {maskedFields.barkDeviceKey ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}
                </button>
              </div>
              {parsedBarkPreview && (
                parsedBarkPreview.deviceKey ? (
                  <p className="cz-ntf-parse-preview is-ok" aria-live="polite">
                    <CheckCircle2 size={13} aria-hidden="true" />
                    <span>
                      已识别服务器：<code className="cz-mono-num">{parsedBarkPreview.serverUrl}</code>
                      {' · '}Device Key：
                      <code className="cz-mono-num">
                        {maskedFields.barkDeviceKey
                          ? maskBarkDeviceKey(parsedBarkPreview.deviceKey)
                          : parsedBarkPreview.deviceKey}
                      </code>
                    </span>
                  </p>
                ) : (
                  <p className="cz-ntf-parse-preview is-error" aria-live="polite">
                    <AlertTriangle size={13} aria-hidden="true" />
                    <span>未识别到 Device Key，请粘贴 Bark 首页复制的完整推送地址、curl 示例或纯 Device Key。</span>
                  </p>
                )
              )}
            </div>
          </div>
          <details className="ntf-advanced">
            <summary>更多设置 · 提醒强度、分组、服务器与铃声<ChevronDown size={15} aria-hidden="true" /></summary>
            <div className="cz-ntf-form-grid">
              <div className="cz-ntf-field">
                <label className="cz-ntf-field-label" htmlFor="ntf-bark-level">
                  <span>提醒强度</span>
                </label>
                <select
                  id="ntf-bark-level"
                  className="cz-ntf-select"
                  value={barkLevelMode}
                  onChange={(e) => setBarkLevelMode(e.target.value as BarkLevelMode)}
                >
                  <option value="auto">自动（紧急消息使用时效性通知）</option>
                  <option value="active">常规响铃亮屏 (active)</option>
                  <option value="timeSensitive">时效性通知 (timeSensitive)</option>
                  <option value="passive">静默收入通知中心 (passive)</option>
                </select>
              </div>

              <div className="cz-ntf-field">
                <label className="cz-ntf-field-label" htmlFor="ntf-bark-group">
                  <span>消息分组名称</span>
                </label>
                <input
                  id="ntf-bark-group"
                  className="cz-ntf-input"
                  type="text"
                  value={barkGroup}
                  onChange={(e) => setBarkGroup(e.target.value)}
                  placeholder="C-Zero LifeOS"
                />
              </div>

              <div className="cz-ntf-field">
                <label className="cz-ntf-field-label" htmlFor="ntf-bark-server">
                  <span>Bark 服务器地址（自建可改）</span>
                </label>
                <input
                  id="ntf-bark-server"
                  className="cz-ntf-input"
                  type="url"
                  value={barkServerUrl}
                  onChange={(e) => setBarkServerUrl(e.target.value)}
                  placeholder="https://api.day.app"
                />
              </div>

              <div className="cz-ntf-field">
                <label className="cz-ntf-field-label" htmlFor="ntf-bark-sound">
                  <span>自定义铃声名（可选）</span>
                </label>
                <input
                  id="ntf-bark-sound"
                  className="cz-ntf-input"
                  type="text"
                  value={barkSound}
                  onChange={(e) => setBarkSound(e.target.value)}
                  placeholder="留空默认，如 minuet / bell / alarm"
                />
              </div>
            </div>
          </details>

          {guidedActions}
        </div>
      )}

      {/* 4. ntfy (Cross-Platform Android / iOS / Web) */}
      {activeTab === 'ntfy' && (
        <div className="cz-ntf-card" role="tabpanel" aria-label="ntfy 通知配置">
          <div className="cz-ntf-card-head">
            <h4 className="cz-ntf-card-title">
              <Smartphone size={16} aria-hidden="true" />
              <span>ntfy 通知</span>
              <span className="cz-badge">Android / iOS / Web</span>
            </h4>
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={ntfyEnabled}
                disabled={saving || testingChannel !== null}
                onChange={(e) => void handleToggleChannelEnabled('ntfy', e.target.checked)}
              />
              <span>启用 ntfy 推送</span>
            </label>
          </div>

          {setupGuide}

          <div className="cz-ntf-form-grid">
            <div className="cz-ntf-field is-full">
              <div className="cz-ntf-field-label">
                <label htmlFor="ntf-ntfy-topic">订阅频道名（Topic）</label>
                <div className="cz-ntf-btn-group">
                  <button
                    id="ntf-generate-topic"
                    type="button"
                    className="cz-btn cz-btn-compact"
                    onClick={() => {
                      setNtfyTopic(generateRandomNtfyTopic());
                      setCopiedKey(null);
                    }}
                  >
                    <Dices size={13} aria-hidden="true" />
                    <span>生成随机频道名</span>
                  </button>
                  {ntfySubscribeUrl && (
                    <button type="button" className="cz-btn cz-btn-compact"
                      onClick={() => void handleCopy('ntfy-topic', ntfyTopic.trim())}>
                      <Copy size={13} aria-hidden="true" />
                      {copiedKey === 'ntfy-topic' ? '已复制频道名' : '复制频道名'}
                    </button>
                  )}
                  {ntfySubscribeUrl && (
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      onClick={() => void handleCopy('ntfy-sub', ntfySubscribeUrl)}
                    >
                      <Copy size={13} aria-hidden="true" />
                      <span>{copiedKey === 'ntfy-sub' ? '✓ 已复制订阅地址' : '复制订阅地址'}</span>
                    </button>
                  )}
                </div>
              </div>
              <input
                id="ntf-ntfy-topic"
                className="cz-ntf-input cz-mono-num"
                type="text"
                value={ntfyTopic}
                onChange={(e) => { setNtfyTopic(e.target.value); setCopiedKey(null); }}
                placeholder="输入或生成随机频道名"
              />
              <p className="cz-ntf-help">使用公共服务器时，知道频道名的人也能订阅。请勿公开分享。</p>
              {ntfySubscribeUrl && (
                <p className="cz-ntf-help cz-mono-num">
                  网页订阅地址：{ntfySubscribeUrl}
                </p>
              )}
            </div>
          </div>
          <details className="ntf-advanced">
            <summary>更多设置 · 服务器与访问令牌<ChevronDown size={15} aria-hidden="true" /></summary>
            <div className="cz-ntf-form-grid">
              <div className="cz-ntf-field">
                <label className="cz-ntf-field-label" htmlFor="ntf-ntfy-server">
                  <span>ntfy 服务器地址</span>
                </label>
                <input
                  id="ntf-ntfy-server"
                  className="cz-ntf-input"
                  type="url"
                  value={ntfyServerUrl}
                  onChange={(e) => setNtfyServerUrl(e.target.value)}
                  placeholder="https://ntfy.sh"
                />
              </div>

              <div className="cz-ntf-field">
                <div className="cz-ntf-field-label">
                  <label htmlFor="ntf-ntfy-token">Access Token（可选，私有/自建服鉴权用）</label>
                  {secrets?.ntfyAccessToken?.hasSecret && (
                    <span className="cz-ntf-secret-tag cz-mono-num">
                      <span>已保存：{secrets.ntfyAccessToken.maskedPreview}</span>
                      <button
                        type="button"
                        className="cz-ntf-secret-clear"
                        onClick={() => void handleClearSecret('ntfyAccessToken', 'ntfy Access Token')}
                      >
                        清除
                      </button>
                    </span>
                  )}
                </div>
                <div className="cz-ntf-input-wrap">
                  <input
                    id="ntf-ntfy-token"
                    className="cz-ntf-input cz-mono-num"
                    type={maskedFields.ntfyAccessToken ? 'password' : 'text'}
                    autoComplete="off"
                    spellCheck={false}
                    value={ntfyAccessToken}
                    onChange={(e) => setNtfyAccessToken(e.target.value)}
                    placeholder={
                      secrets?.ntfyAccessToken?.hasSecret
                        ? '已保存，留空保持不变'
                        : '公共随机 Topic 留空即可；私有频道填 tk_...'
                    }
                  />
                  <button
                    type="button"
                    className="cz-ntf-input-toggle"
                    aria-label={maskedFields.ntfyAccessToken ? '显示 Access Token' : '隐藏 Access Token'}
                    title={maskedFields.ntfyAccessToken ? '显示内容' : '隐藏内容'}
                    onClick={() => toggleMaskField('ntfyAccessToken')}
                  >
                    {maskedFields.ntfyAccessToken ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}
                  </button>
                </div>
              </div>
            </div>
          </details>

          {guidedActions}
        </div>
      )}

      {/* 5. Feishu */}
      {activeTab === 'feishu' && (
        <div className="cz-ntf-card" role="tabpanel" aria-label="飞书通知配置">
          <div className="cz-ntf-card-head">
            <h4 className="cz-ntf-card-title">
              <span>飞书通知</span>
            </h4>
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={feishuEnabled}
                disabled={saving || testingChannel !== null}
                onChange={(e) => void handleToggleChannelEnabled('feishu', e.target.checked)}
              />
              <span>启用飞书推送</span>
            </label>
          </div>

          <div className="cz-ntf-mode-grid" role="radiogroup" aria-label="飞书推送方式">
            <button
              type="button"
              role="radio"
              aria-checked={feishuMode === 'feishu-sync-app'}
              className={`cz-ntf-mode-card${feishuMode === 'feishu-sync-app' ? ' is-active' : ''}`}
              onClick={() => { setFeishuMode('feishu-sync-app'); setFeedback(null); }}
            >
              <span className="cz-ntf-mode-card-head">
                <Sparkles size={14} aria-hidden="true" />
                <strong>私聊自己 · 复用飞书同步应用</strong>
                <span className={`cz-ntf-mode-tag${feishuReuse?.available ? ' is-ready' : ''}`}>
                  {feishuReuse?.available ? '已关联同步' : '需先配飞书同步'}
                </span>
              </span>
              <span className="cz-ntf-mode-card-desc">
                机器人直接私聊发给你；需在飞书后台添加机器人、开通应用身份权限并发布新版本
              </span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={feishuMode === 'webhook'}
              className={`cz-ntf-mode-card${feishuMode === 'webhook' ? ' is-active' : ''}`}
              onClick={() => { setFeishuMode('webhook'); setFeedback(null); }}
            >
              <span className="cz-ntf-mode-card-head">
                <strong>发到群聊 · 群机器人</strong>
                <span className="cz-ntf-mode-tag is-fast">30 秒 · 免审核</span>
              </span>
              <span className="cz-ntf-mode-card-desc">
                发到工作群或专属提醒群；复制群机器人 Webhook 地址即可，无需应用权限与审核
              </span>
            </button>
          </div>

          {setupGuide}

          {feishuMode === 'feishu-sync-app' ? (
            <>
              <div
                id="ntf-feishu-connection"
                tabIndex={-1}
                className={`cz-ntf-reuse-box${feishuReuse?.available ? '' : ' is-missing'}`}
              >
                <div className="cz-ntf-reuse-meta">
                  <strong>
                    {feishuReuse?.available
                      ? feishuAppVerified
                        ? '✓ 已关联飞书同步应用，且已验证可私聊直发'
                        : '已关联飞书同步应用 · 凭据与接收人已就绪'
                      : feishuReuse?.hasAppCredentials
                        ? '已检测到飞书同步应用，但尚未授权默认接收人'
                        : '暂未配置飞书云空间同步'}
                  </strong>
                  {feishuReuse?.appId && (
                    <span className="cz-badge cz-mono-num">App ID: {feishuReuse.appId}</span>
                  )}
                  {feishuReuse?.userName && (
                    <span className="cz-badge">默认接收人：{feishuReuse.userName}</span>
                  )}
                  {feishuReuse?.openIdMasked && (
                    <span className="cz-badge cz-mono-num">
                      open_id: {feishuReuse.openIdMasked}
                    </span>
                  )}
                </div>
                <p className="cz-ntf-help">
                  {feishuReuse?.available
                    ? feishuAppVerified
                      ? `最近一次私聊测试已成功投递给「${feishuReuse.userName ?? '本人'}」。如需调整机器人能力、权限或可用范围，可直达下方飞书应用后台。`
                      : `已自动读取飞书同步应用与默认接收人（${feishuReuse.userName ?? '本人'}）。首次启用私聊推送前，请按上方指引在飞书后台完成「① 添加机器人 → ② 开通应用身份权限 → ③ 发布新版本」，再点下方「保存并发送测试」。`
                    : feishuReuse?.reason}
                </p>

                <div className="cz-ntf-btn-group">
                  {feishuReuse?.available &&
                    (!feishuEnabled || status?.config.channels.feishu.mode !== 'feishu-sync-app') && (
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact is-primary"
                        disabled={saving}
                        onClick={() => void handleOneClickReuseFeishuSync()}
                      >
                        <Sparkles size={13} aria-hidden="true" />
                        <span>一键启用并复用飞书同步应用</span>
                      </button>
                    )}
                  {feishuCapabilityUrl && (
                    <>
                      <a
                        href={feishuCapabilityUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="cz-btn cz-btn-compact"
                      >
                        <span>① 添加机器人</span>
                        <ArrowUpRight size={13} aria-hidden="true" />
                      </a>
                      {feishuAuthUrl && (
                        <a
                          href={feishuAuthUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="cz-btn cz-btn-compact"
                        >
                          <span>② 权限管理</span>
                          <ArrowUpRight size={13} aria-hidden="true" />
                        </a>
                      )}
                      {feishuVersionUrl && (
                        <a
                          href={feishuVersionUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="cz-btn cz-btn-compact"
                        >
                          <span>③ 创建版本</span>
                          <ArrowUpRight size={13} aria-hidden="true" />
                        </a>
                      )}
                    </>
                  )}
                  {!feishuReuse?.available && (
                    <a href="#feishu-sync" className="cz-btn cz-btn-compact is-primary">
                      <span>前往同步与访问</span>
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </a>
                  )}
                  {!feishuReuse?.hasAppCredentials && (
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      onClick={() => {
                        setFeishuMode('webhook');
                        setFeedback(null);
                      }}
                    >
                      <span>改用群机器人（更简单）</span>
                    </button>
                  )}
                </div>
              </div>

              <details
                className="ntf-advanced"
                open={feishuAdvancedOpen}
                onToggle={(e) => setFeishuAdvancedOpen(e.currentTarget.open)}
              >
                <summary>
                  高级设置 · 改发给其他成员或指定群聊（发给自己留空即可）
                  <ChevronDown size={15} aria-hidden="true" />
                </summary>
                <p className="cz-ntf-help ntf-advanced-note">
                  {feishuReuse?.hasOpenId
                    ? `留空时默认私聊发给当前已授权账号（${feishuReuse.userName ? `${feishuReuse.userName} · ` : ''}${feishuReuse.openIdMasked ?? '本人 open_id'}）。只有想改发给其他成员或已拉入机器人的群聊时，才需填写以下两项。`
                    : '尚未自动读取到本人 open_id。完成「同步与访问」飞书授权即可留空私聊自己，也可在此手动填写目标接收人或群聊 ID。'}
                </p>
                <div className="cz-ntf-form-grid">
                  <div className="cz-ntf-field">
                    <label className="cz-ntf-field-label" htmlFor="ntf-feishu-receive-id">
                      <span>自定义接收人 / 群 ID（可选）</span>
                    </label>
                    <input
                      id="ntf-feishu-receive-id"
                      className="cz-ntf-input cz-mono-num"
                      type="text"
                      value={feishuReceiveId}
                      onChange={(e) => setFeishuReceiveId(e.target.value)}
                      placeholder={
                        feishuReuse?.openIdMasked
                          ? `留空默认发给本人（${feishuReuse.openIdMasked}）`
                          : '填 ou_xxx（私聊）或 oc_xxx（群聊），发给自己请留空'
                      }
                    />
                  </div>
                  <div className="cz-ntf-field">
                    <label className="cz-ntf-field-label" htmlFor="ntf-feishu-receive-type">
                      <span>自定义 ID 类型（仅填写上方 ID 时生效）</span>
                    </label>
                    <select
                      id="ntf-feishu-receive-type"
                      className="cz-ntf-select"
                      value={feishuReceiveIdType}
                      onChange={(e) => setFeishuReceiveIdType(e.target.value as FeishuReceiveIdType)}
                    >
                      <option value="open_id">私聊成员 (open_id，ou_ 开头)</option>
                      <option value="chat_id">指定群聊 (chat_id，oc_ 开头)</option>
                      <option value="user_id">企业用户 ID (user_id)</option>
                    </select>
                  </div>
                </div>
                {feishuReceiveIdMismatch && (
                  <p className="cz-ntf-parse-preview is-warn" aria-live="polite">
                    <AlertTriangle size={13} aria-hidden="true" />
                    <span>{feishuReceiveIdMismatch}</span>
                  </p>
                )}
              </details>
            </>
          ) : (
            <>
              <div className="cz-ntf-form-grid">
                <div className="cz-ntf-field is-full">
                  <div className="cz-ntf-field-label">
                    <label htmlFor="ntf-feishu-webhook">
                      飞书群机器人 Webhook URL
                      <span className="cz-ntf-req-tag">必填</span>
                    </label>
                    {secrets?.feishuWebhookUrl?.hasSecret && (
                      <span className="cz-ntf-secret-tag cz-mono-num">
                        <span>已保存：{secrets.feishuWebhookUrl.maskedPreview}</span>
                        <button
                          type="button"
                          className="cz-ntf-secret-clear"
                          onClick={() => void handleClearSecret('feishuWebhookUrl', '飞书 Webhook URL')}
                        >
                          清除
                        </button>
                      </span>
                    )}
                  </div>
                  <div className="cz-ntf-input-wrap">
                    <input
                      id="ntf-feishu-webhook"
                      className="cz-ntf-input cz-mono-num"
                      type={maskedFields.feishuWebhookUrl ? 'password' : 'text'}
                      autoComplete="off"
                      spellCheck={false}
                      value={feishuWebhookUrl}
                      onChange={(e) => {
                        const nextValue = e.target.value;
                        setFeishuWebhookUrl(nextValue);
                        setDirtySecrets((prev) => ({
                          ...prev,
                          feishuWebhookUrl: nextValue.trim().length > 0
                        }));
                      }}
                      placeholder={
                        secrets?.feishuWebhookUrl?.hasSecret
                          ? '已保存，留空保持不变；粘贴新地址则覆盖'
                          : 'https://open.feishu.cn/open-apis/bot/v2/hook/...'
                      }
                    />
                    <button
                      type="button"
                      className="cz-ntf-input-toggle"
                      aria-label={maskedFields.feishuWebhookUrl ? '显示飞书 Webhook URL' : '隐藏飞书 Webhook URL'}
                      title={maskedFields.feishuWebhookUrl ? '显示内容' : '隐藏内容'}
                      onClick={() => toggleMaskField('feishuWebhookUrl')}
                    >
                      {maskedFields.feishuWebhookUrl ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}
                    </button>
                  </div>
                  {feishuWebhookPreview && (
                    <p
                      className={`cz-ntf-parse-preview is-${feishuWebhookPreview.kind}`}
                      aria-live="polite"
                    >
                      {feishuWebhookPreview.kind === 'ok' ? (
                        <CheckCircle2 size={13} aria-hidden="true" />
                      ) : (
                        <AlertTriangle size={13} aria-hidden="true" />
                      )}
                      <span>{feishuWebhookPreview.message}</span>
                    </p>
                  )}
                </div>
                <div className="cz-ntf-field is-full">
                  <div className="cz-ntf-field-label">
                    <label htmlFor="ntf-feishu-secret">
                      加签密钥（选填 · 仅在飞书勾选「签名校验」时填写）
                    </label>
                    {secrets?.feishuWebhookSecret?.hasSecret && (
                      <span className="cz-ntf-secret-tag cz-mono-num">
                        <span>已保存：{secrets.feishuWebhookSecret.maskedPreview}</span>
                        <button
                          type="button"
                          className="cz-ntf-secret-clear"
                          onClick={() => void handleClearSecret('feishuWebhookSecret', '飞书加签密钥')}
                        >
                          清除
                        </button>
                      </span>
                    )}
                  </div>
                  <div className="cz-ntf-input-wrap">
                    <input
                      id="ntf-feishu-secret"
                      className="cz-ntf-input cz-mono-num"
                      type={maskedFields.feishuWebhookSecret ? 'password' : 'text'}
                      autoComplete="off"
                      spellCheck={false}
                      value={feishuWebhookSecret}
                      onChange={(e) => setFeishuWebhookSecret(e.target.value)}
                      placeholder={
                        secrets?.feishuWebhookSecret?.hasSecret
                          ? '已保存，留空保持不变'
                          : '飞书机器人未开启「签名校验」时请留空'
                      }
                    />
                    <button
                      type="button"
                      className="cz-ntf-input-toggle"
                      aria-label={maskedFields.feishuWebhookSecret ? '显示飞书加签密钥' : '隐藏飞书加签密钥'}
                      title={maskedFields.feishuWebhookSecret ? '显示内容' : '隐藏内容'}
                      onClick={() => toggleMaskField('feishuWebhookSecret')}
                    >
                      {maskedFields.feishuWebhookSecret ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}
                    </button>
                  </div>
                  <p className="cz-ntf-help">
                    若飞书机器人安全设置中未开启「签名校验」，请保持此处留空；开启后请粘贴飞书显示的签名密钥。
                  </p>
                </div>
              </div>
            </>
          )}

          {guidedActions}
        </div>
      )}

      {/* 6. WeCom */}
      {!HIDDEN_CHANNELS.has('wecom') && activeTab === 'wecom' && (
        <div className="cz-ntf-card" role="tabpanel" aria-label="企业微信通知配置">
          <div className="cz-ntf-card-head">
            <h4 className="cz-ntf-card-title">
              <span>企业微信群机器人</span>
              <span className="cz-badge">Webhook</span>
            </h4>
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={wecomEnabled}
                disabled={saving || testingChannel !== null}
                onChange={(e) => void handleToggleChannelEnabled('wecom', e.target.checked)}
              />
              <span>启用企微推送</span>
            </label>
          </div>

          {setupGuide}

          <div className="cz-ntf-form-grid">
            <div className="cz-ntf-field is-full">
              <div className="cz-ntf-field-label">
                <label htmlFor="ntf-wecom-webhook">企业微信群机器人 Webhook URL</label>
                {secrets?.wecomWebhookUrl?.hasSecret && (
                  <span className="cz-ntf-secret-tag cz-mono-num">
                    <span>已保存：{secrets.wecomWebhookUrl.maskedPreview}</span>
                    <button
                      type="button"
                      className="cz-ntf-secret-clear"
                      onClick={() => void handleClearSecret('wecomWebhookUrl', '企微 Webhook URL')}
                    >
                      清除
                    </button>
                  </span>
                )}
              </div>
              <div className="cz-ntf-input-wrap">
                <input
                  id="ntf-wecom-webhook"
                  className="cz-ntf-input cz-mono-num"
                  type={maskedFields.wecomWebhookUrl ? 'password' : 'text'}
                  autoComplete="off"
                  spellCheck={false}
                  value={wecomWebhookUrl}
                  onChange={(e) => {
                    const nextValue = e.target.value;
                    setWecomWebhookUrl(nextValue);
                    setDirtySecrets((prev) => ({
                      ...prev,
                      wecomWebhookUrl: nextValue.trim().length > 0
                    }));
                  }}
                  placeholder={
                    secrets?.wecomWebhookUrl?.hasSecret
                      ? '已保存，留空保持不变；输入新地址则覆盖'
                      : 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'
                  }
                />
                <button
                  type="button"
                  className="cz-ntf-input-toggle"
                  aria-label={maskedFields.wecomWebhookUrl ? '显示企微 Webhook URL' : '隐藏企微 Webhook URL'}
                  title={maskedFields.wecomWebhookUrl ? '显示内容' : '隐藏内容'}
                  onClick={() => toggleMaskField('wecomWebhookUrl')}
                >
                  {maskedFields.wecomWebhookUrl ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}
                </button>
              </div>
            </div>
          </div>

          {guidedActions}
        </div>
      )}

      {/* 7. DingTalk */}
      {!HIDDEN_CHANNELS.has('dingtalk') && activeTab === 'dingtalk' && (
        <div className="cz-ntf-card" role="tabpanel" aria-label="钉钉通知配置">
          <div className="cz-ntf-card-head">
            <h4 className="cz-ntf-card-title">
              <span>钉钉群机器人</span>
              <span className="cz-badge">Webhook</span>
            </h4>
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={dingtalkEnabled}
                disabled={saving || testingChannel !== null}
                onChange={(e) => void handleToggleChannelEnabled('dingtalk', e.target.checked)}
              />
              <span>启用钉钉推送</span>
            </label>
          </div>

          {setupGuide}

          <div className="cz-ntf-form-grid">
            <div className="cz-ntf-field is-full">
              <div className="cz-ntf-field-label">
                <label htmlFor="ntf-dingtalk-webhook">钉钉群机器人 Webhook URL</label>
                {secrets?.dingtalkWebhookUrl?.hasSecret && (
                  <span className="cz-ntf-secret-tag cz-mono-num">
                    <span>已保存：{secrets.dingtalkWebhookUrl.maskedPreview}</span>
                    <button
                      type="button"
                      className="cz-ntf-secret-clear"
                      onClick={() => void handleClearSecret('dingtalkWebhookUrl', '钉钉 Webhook URL')}
                    >
                      清除
                    </button>
                  </span>
                )}
              </div>
              <div className="cz-ntf-input-wrap">
                <input
                  id="ntf-dingtalk-webhook"
                  className="cz-ntf-input cz-mono-num"
                  type={maskedFields.dingtalkWebhookUrl ? 'password' : 'text'}
                  autoComplete="off"
                  spellCheck={false}
                  value={dingtalkWebhookUrl}
                  onChange={(e) => {
                    const nextValue = e.target.value;
                    setDingtalkWebhookUrl(nextValue);
                    setDirtySecrets((prev) => ({
                      ...prev,
                      dingtalkWebhookUrl: nextValue.trim().length > 0
                    }));
                  }}
                  placeholder={
                    secrets?.dingtalkWebhookUrl?.hasSecret
                      ? '已保存，留空保持不变；输入新地址则覆盖'
                      : 'https://oapi.dingtalk.com/robot/send?access_token=...'
                  }
                />
                <button
                  type="button"
                  className="cz-ntf-input-toggle"
                  aria-label={maskedFields.dingtalkWebhookUrl ? '显示钉钉 Webhook URL' : '隐藏钉钉 Webhook URL'}
                  title={maskedFields.dingtalkWebhookUrl ? '显示内容' : '隐藏内容'}
                  onClick={() => toggleMaskField('dingtalkWebhookUrl')}
                >
                  {maskedFields.dingtalkWebhookUrl ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}
                </button>
              </div>
            </div>

            <div className="cz-ntf-field">
              <div className="cz-ntf-field-label">
                <label htmlFor="ntf-dingtalk-secret">加签密钥（推荐 SEC 开头）</label>
                {secrets?.dingtalkWebhookSecret?.hasSecret && (
                  <span className="cz-ntf-secret-tag cz-mono-num">
                    <span>已保存：{secrets.dingtalkWebhookSecret.maskedPreview}</span>
                    <button
                      type="button"
                      className="cz-ntf-secret-clear"
                      onClick={() => void handleClearSecret('dingtalkWebhookSecret', '钉钉加签密钥')}
                    >
                      清除
                    </button>
                  </span>
                )}
              </div>
              <div className="cz-ntf-input-wrap">
                <input
                  id="ntf-dingtalk-secret"
                  className="cz-ntf-input cz-mono-num"
                  type={maskedFields.dingtalkWebhookSecret ? 'password' : 'text'}
                  autoComplete="off"
                  spellCheck={false}
                  value={dingtalkWebhookSecret}
                  onChange={(e) => setDingtalkWebhookSecret(e.target.value)}
                  placeholder={
                    secrets?.dingtalkWebhookSecret?.hasSecret
                      ? '已保存，留空保持不变'
                      : 'SECxxxxxxxxxxxxxxxx...'
                  }
                />
                <button
                  type="button"
                  className="cz-ntf-input-toggle"
                  aria-label={maskedFields.dingtalkWebhookSecret ? '显示钉钉加签密钥' : '隐藏钉钉加签密钥'}
                  title={maskedFields.dingtalkWebhookSecret ? '显示内容' : '隐藏内容'}
                  onClick={() => toggleMaskField('dingtalkWebhookSecret')}
                >
                  {maskedFields.dingtalkWebhookSecret ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}
                </button>
              </div>
            </div>

            <div className="cz-ntf-field">
              <label className="cz-ntf-field-label" htmlFor="ntf-dingtalk-keyword">
                <span>自定义关键词（可选）</span>
              </label>
              <input
                id="ntf-dingtalk-keyword"
                className="cz-ntf-input"
                type="text"
                value={dingtalkKeyword}
                onChange={(e) => setDingtalkKeyword(e.target.value)}
                placeholder="例如 工作台（如使用关键词校验）"
              />
            </div>
          </div>

          {guidedActions}
        </div>
      )}

      </div>

      {/* Global Routing Policy & Auto-Triggers */}
      <details className="cz-ntf-details">
        <summary>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <ShieldCheck size={15} aria-hidden="true" />
            <span>通知规则与免打扰</span>
          </span>
          <ChevronDown size={15} aria-hidden="true" />
        </summary>
        <div className="cz-ntf-details-body">
          <div className="cz-ntf-triggers-grid">
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={triggerCountdown}
                onChange={(e) => setTriggerCountdown(e.target.checked)}
              />
              <span>倒计时到期或逾期</span>
            </label>
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={triggerConnectorErrors}
                onChange={(e) => setTriggerConnectorErrors(e.target.checked)}
              />
              <span>数据源同步失败（每小时一次）</span>
            </label>
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={triggerFeishuSyncAlerts}
                onChange={(e) => setTriggerFeishuSyncAlerts(e.target.checked)}
              />
              <span>飞书同步冲突或授权过期</span>
            </label>
          </div>

          <div className="cz-ntf-form-grid">
            <div className="cz-ntf-field">
              <label className="cz-ntf-field-label" htmlFor="ntf-min-level">
                <span>最低推送级别</span>
              </label>
              <select
                id="ntf-min-level"
                className="cz-ntf-select"
                value={minLevel}
                onChange={(e) => setMinLevel(e.target.value as NotificationLevel)}
              >
                <option value="info">全部通知（普通及以上）</option>
                <option value="warning">提醒与紧急通知</option>
                <option value="urgent">仅紧急通知</option>
              </select>
            </div>

            <div className="cz-ntf-field">
              <label className="cz-ntf-field-label" htmlFor="ntf-public-url">
                <span>手机跳转地址（可选）</span>
              </label>
              <input
                id="ntf-public-url"
                className="cz-ntf-input"
                type="url"
                value={publicBaseUrl}
                onChange={(e) => setPublicBaseUrl(e.target.value)}
                placeholder="留空则不附加链接"
              />
            </div>

            <div className="cz-ntf-field is-full">
              <div className="cz-ntf-triggers-grid" style={{ alignItems: 'center' }}>
                <label className="cz-ntf-switch">
                  <input
                    type="checkbox"
                    checked={quietEnabled}
                    onChange={(e) => setQuietEnabled(e.target.checked)}
                  />
                  <span>开启免打扰时段</span>
                </label>
                {quietEnabled && (
                  <>
                    <input
                      aria-label="免打扰开始时间"
                      className="cz-ntf-input"
                      style={{ width: 110 }}
                      type="time"
                      value={quietStart}
                      onChange={(e) => setQuietStart(e.target.value)}
                    />
                    <span className="cz-muted-text">至</span>
                    <input
                      aria-label="免打扰结束时间"
                      className="cz-ntf-input"
                      style={{ width: 110 }}
                      type="time"
                      value={quietEnd}
                      onChange={(e) => setQuietEnd(e.target.value)}
                    />
                    <label className="cz-ntf-switch">
                      <input
                        type="checkbox"
                        checked={quietAllowUrgent}
                        onChange={(e) => setQuietAllowUrgent(e.target.checked)}
                      />
                      <span>紧急通知允许突破免打扰</span>
                    </label>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="cz-ntf-actions-row">
            <span className="cz-ntf-help">
              规则适用于所有已启用的通道，手动测试除外。
            </span>
            <button
              type="button"
              className="cz-btn cz-btn-compact is-primary"
              disabled={saving}
              onClick={() => void handleSaveGlobalPolicy()}
            >
              保存策略设置
            </button>
          </div>
        </div>
      </details>

      {status?.scheduleError && <div className="cz-ntf-result is-error" role="alert">{status.scheduleError}</div>}
      {status?.scheduled && status.scheduled.length > 0 && (
        <details className="cz-ntf-details">
          <summary>
            <span><BellRing size={15} aria-hidden="true" />待发送提醒（{status.scheduled.length}）</span>
            <ChevronDown size={15} aria-hidden="true" />
          </summary>
          <div className="cz-ntf-details-body">
            <p className="cz-ntf-help">已保存在本机。工作台关闭期间到期的提醒会在下次启动后补发。</p>
            <div className="cz-ntf-history-list">
              {status.scheduled.map(item => {
                const key = item.scheduleId + ':' + item.deliverAt;
                return (
                  <div className="cz-ntf-history-item" key={key}>
                    <div className="cz-ntf-history-head">
                      <strong>{item.title}</strong>
                      <time className="cz-muted-text cz-mono-num" dateTime={item.deliverAt}>
                        {new Date(item.deliverAt).toLocaleString('zh-CN', { hour12: false })}
                      </time>
                    </div>
                    <div className="cz-ntf-actions-row">
                      <span className="cz-ntf-help">{item.source === 'manual' ? '手动预约' : item.source}</span>
                      {cancelTarget === key ? (
                        <div>
                          <button type="button" className="cz-btn cz-btn-compact" disabled={saving}
                            onClick={() => setCancelTarget(null)}>保留</button>
                          <button type="button" className="cz-btn cz-btn-compact" disabled={saving}
                            onClick={() => void handleCancelReminder(item.scheduleId, item.deliverAt)}>确认取消</button>
                        </div>
                      ) : (
                        <button type="button" className="cz-btn cz-btn-compact" disabled={saving}
                          aria-label={`取消提醒「${item.title}」`} onClick={() => setCancelTarget(key)}>取消提醒</button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </details>
      )}

      {/* Delivery History */}
      <details className="cz-ntf-details">
        <summary>
          <span><History size={15} aria-hidden="true" />最近投递记录（{status?.recentHistory.length ?? 0}）</span>
          <ChevronDown size={15} aria-hidden="true" />
        </summary>
        <div className="cz-ntf-details-body">
          {status && status.recentHistory.length > 0 ? (
            <>
              <div className="cz-ntf-history-list">
                {status.recentHistory.slice(0, 12).map((item) => (
                  <div key={item.id} className="cz-ntf-history-item">
                    <div className="cz-ntf-history-head">
                      <strong>{item.title}</strong>
                      <span className="cz-muted-text cz-mono-num">
                        {formatTimeShort(item.createdAt)}
                      </span>
                    </div>
                    {item.suppressedReason ? (
                      <div className="cz-ntf-help">
                        <AlertTriangle size={12} style={{ verticalAlign: -2 }} /> 已拦截：{item.suppressedReason}
                      </div>
                    ) : (
                      <div className="cz-ntf-deliveries">
                        {item.deliveries.map((d, idx) => (
                          <span
                            key={`${item.id}-${d.channelId}-${idx}`}
                            className={`cz-ntf-delivery-chip ${d.ok ? 'is-ok' : 'is-error'}`}
                            title={d.error ?? d.summary}
                          >
                            {d.ok ? (
                              <CheckCircle2 size={12} aria-hidden="true" />
                            ) : (
                              <XCircle size={12} aria-hidden="true" />
                            )}
                            <span>
                              {CHANNEL_META[d.channelId]?.label ?? d.channelId} · {d.ok ? d.channelId === 'browser' ? '已广播' : `${d.durationMs}ms` : '失败'}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                    {item.deliveries.some((d) => !d.ok && (d.error || d.errorHint)) && (
                      <div className="cz-ntf-help">
                        {item.deliveries
                          .filter((d) => !d.ok)
                          .map((d, idx) => (
                            <div key={idx}>
                              <span>{d.error ? renderTextWithLinks(d.error) : null}</span>
                              {d.errorHint && (
                                <p className="cz-ntf-hint-text">
                                  排查建议：{renderTextWithLinks(d.errorHint)}
                                </p>
                              )}
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="cz-ntf-actions-row">
                <span />
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  disabled={saving}
                  onClick={() => void handleClearHistory()}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>清空记录</span>
                </button>
              </div>
            </>
          ) : (
            <div className="cz-muted-text">暂无推送记录，配置通道后可点击「保存并发送测试」立即验证。</div>
          )}
        </div>
      </details>
    </div>
  );
};
