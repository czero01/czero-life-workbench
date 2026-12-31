import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  CheckCircle2,
  ChevronDown,
  Copy,
  Dices,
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
  clearNotificationHistoryApi,
  fetchNotificationsStatus,
  testNotificationChannel,
  updateNotificationsConfig
} from '../hooks/useNotificationApi.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';
import { browserPermission as getBrowserNotificationPermission, waitForBrowserTest, type TestFeedback } from '../utils/browserNotification.js';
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
  const [saving, setSaving] = useState(false);
  const [testingChannel, setTestingChannel] = useState<NotificationChannelId | 'all' | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [browserPermission, setBrowserPermission] = useState(getBrowserNotificationPermission);
  const [feedback, setFeedback] = useState<TestFeedback | null>(null);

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

  // WeCom draft
  const [wecomEnabled, setWecomEnabled] = useState(false);
  const [wecomWebhookUrl, setWecomWebhookUrl] = useState('');

  // DingTalk draft
  const [dingtalkEnabled, setDingtalkEnabled] = useState(false);
  const [dingtalkWebhookUrl, setDingtalkWebhookUrl] = useState('');
  const [dingtalkWebhookSecret, setDingtalkWebhookSecret] = useState('');
  const [dingtalkKeyword, setDingtalkKeyword] = useState('');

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
      const changed = (id: NotificationChannelId) => !prev || id === savedChannel ||
        JSON.stringify(prev.channels[id]) !== JSON.stringify(cfg.channels[id]);
      if (changed('browser')) {
        setBrowserEnabled(cfg.channels.browser.enabled);
        setBrowserToastInForeground(cfg.channels.browser.toastInForeground);
        setBrowserNativePopup(cfg.channels.browser.nativePopup);
      }
      if (changed('desktop')) {
        setDesktopEnabled(cfg.channels.desktop.enabled);
        setDesktopSound(cfg.channels.desktop.sound);
      }
      if (changed('bark')) {
        setBarkEnabled(cfg.channels.bark.enabled);
        setBarkServerUrl(cfg.channels.bark.serverUrl || 'https://api.day.app');
        setBarkGroup(cfg.channels.bark.group || 'C-Zero LifeOS');
        setBarkSound(cfg.channels.bark.sound ?? '');
        setBarkLevelMode(cfg.channels.bark.levelMode ?? 'auto');
      }
      if (changed('ntfy')) {
        setNtfyEnabled(cfg.channels.ntfy.enabled);
        setNtfyServerUrl(cfg.channels.ntfy.serverUrl || 'https://ntfy.sh');
        setNtfyTopic(cfg.channels.ntfy.topic ?? '');
      }
      if (changed('feishu')) {
        setFeishuEnabled(cfg.channels.feishu.enabled);
        setFeishuMode(cfg.channels.feishu.mode);
        setFeishuReceiveId(cfg.channels.feishu.receiveId ?? '');
        setFeishuReceiveIdType(cfg.channels.feishu.receiveIdType ?? 'open_id');
      }
      if (changed('wecom')) {
        setWecomEnabled(cfg.channels.wecom.enabled);
      }
      if (changed('dingtalk')) {
        setDingtalkEnabled(cfg.channels.dingtalk.enabled);
        setDingtalkKeyword(cfg.channels.dingtalk.keyword ?? '');
      }
      if (savedChannel === 'bark') setBarkDeviceKey('');
      if (savedChannel === 'ntfy') setNtfyAccessToken('');
      if (savedChannel === 'feishu') {
        setFeishuWebhookUrl('');
        setFeishuWebhookSecret('');
      }
      if (savedChannel === 'wecom') setWecomWebhookUrl('');
      if (savedChannel === 'dingtalk') {
        setDingtalkWebhookUrl('');
        setDingtalkWebhookSecret('');
      }
    },
    [onStatusSummaryChange]
  );

  useEffect(() => {
    let obsolete = false;
    void fetchNotificationsStatus().then((snap) => {
      if (!obsolete) hydrateFromSnapshot(snap);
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
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    }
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
      const secrets: NonNullable<NotificationsConfigPatch['secrets']> = {};
      if (barkDeviceKey.trim()) secrets.barkDeviceKey = barkDeviceKey.trim();
      return {
        channels: {
          bark: {
            enabled: barkEnabled,
            serverUrl: barkServerUrl.trim() || 'https://api.day.app',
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
      if (feishuWebhookUrl.trim()) secrets.feishuWebhookUrl = feishuWebhookUrl.trim();
      if (feishuWebhookSecret.trim()) secrets.feishuWebhookSecret = feishuWebhookSecret.trim();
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
      if (wecomWebhookUrl.trim()) secrets.wecomWebhookUrl = wecomWebhookUrl.trim();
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
    if (dingtalkWebhookUrl.trim()) secrets.dingtalkWebhookUrl = dingtalkWebhookUrl.trim();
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
    setSaving(true);
    setFeedback(null);
    try {
      const snap = await updateNotificationsConfig(buildChannelPatch(channelId));
      hydrateFromSnapshot(snap, channelId);
      if (!silentSuccess) {
        const needsSecrets = channelId !== 'browser' && channelId !== 'desktop';
        setFeedback({
          type: 'ok',
          text: needsSecrets
            ? `已保存${CHANNEL_META[channelId].label}通知配置，密钥仅保存在本机。`
            : `已保存${CHANNEL_META[channelId].label}通知配置。`
        });
      }
      return snap;
    } catch (err) {
      setFeedback({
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
          type: 'ok',
          text: `✓ ${delivery.summary ?? `${CHANNEL_META[channelId].label}测试消息发送成功`}（耗时 ${delivery.durationMs}ms）。`
        });
      } else {
        setFeedback({
          type: 'error',
          text: delivery?.error ?? '测试发送失败，请检查配置。',
          hint: delivery?.errorHint
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '发送测试通知失败'
      });
    } finally {
      setTestingChannel(null);
    }
  };

  const handleOneClickReuseFeishuSync = async () => {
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
      hydrateFromSnapshot(snap);
      setFeedback({
        type: 'ok',
        text: '✓ 已启用并复用飞书同步应用凭据！请确认飞书开放平台已开启「机器人」能力与「im:message:send_as_bot」权限，再点「保存并发送测试」。'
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
    setSaving(true);
    setFeedback(null);
    try {
      const snap = await updateNotificationsConfig({
        secrets: { [key]: null }
      });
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

  const handleTestAllEnabled = async () => {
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

  const handleClearHistory = async () => {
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
              disabled={saving}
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

      {feedback && (
        <div className={`cz-ntf-result is-${feedback.type}`} role="status">
          {feedback.type === 'ok' ? <CheckCircle2 size={17} /> : <AlertTriangle size={17} />}
          <div>{feedback.text}{feedback.hint && <p>{feedback.hint}</p>}</div>
        </div>
      )}

      <div className="cz-ntf-workspace">
        <div className="cz-ntf-tabs" role="tablist" aria-label="通知通道">
          {CHANNEL_ORDER.map((id) => {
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
                  const index = CHANNEL_ORDER.indexOf(id);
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
                onChange={(e) => setBrowserEnabled(e.target.checked)} />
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
              : !browserEnabled ? '保存后将关闭此通道。' : !masterEnabled ? '自动通知已暂停。' : ''}</span>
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
                onChange={(e) => setDesktopEnabled(e.target.checked)}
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
                onChange={(e) => setBarkEnabled(e.target.checked)}
              />
              <span>启用 Bark 推送</span>
            </label>
          </div>

          <div className="cz-ntf-note">
            在 Apple 设备上打开 Bark，复制首页的推送地址或 Device Key，粘贴到下方。
          </div>

          <div className="cz-ntf-form-grid">
            <div className="cz-ntf-field is-full">
              <label className="cz-ntf-field-label" htmlFor="ntf-bark-key">
                <span>Bark 推送地址或 Device Key</span>
                {secrets?.barkDeviceKey.hasSecret && (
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
              </label>
              <input
                id="ntf-bark-key"
                className="cz-ntf-input"
                type="password"
                autoComplete="off"
                value={barkDeviceKey}
                onChange={(e) => setBarkDeviceKey(e.target.value)}
                placeholder={
                  secrets?.barkDeviceKey.hasSecret
                    ? '已保存，留空保持不变；粘贴新地址或 Key 则覆盖'
                    : '直接粘贴 https://api.day.app/你的Key/... 或纯 Device Key'
                }
              />
            </div>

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

          <div className="cz-ntf-actions-row">
            <span className="cz-ntf-help">
              {status?.readiness.bark.missingFields.length
                ? `待补充：${status.readiness.bark.missingFields.join('、')}`
                : 'Bark 推送凭据已就绪'}
            </span>
            <div className="cz-ntf-btn-group">
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveChannel('bark')}
              >
                保存配置
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveAndTestChannel('bark')}
              >
                {testingChannel === 'bark' ? (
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
                onChange={(e) => setNtfyEnabled(e.target.checked)}
              />
              <span>启用 ntfy 推送</span>
            </label>
          </div>

          <div className="cz-ntf-note is-warn">
            在 ntfy 应用或网页中订阅下方频道。
            <ol>
              <li>公共服务器上，知道频道名的人也能订阅。请生成随机名称并妥善保管。</li>
              <li>没有 Google 服务的安卓设备可开启「即时投递」并允许后台运行。</li>
            </ol>
          </div>

          <div className="cz-ntf-form-grid">
            <div className="cz-ntf-field is-full">
              <div className="cz-ntf-field-label">
                <label htmlFor="ntf-ntfy-topic">私密订阅频道（Topic）</label>
                <div className="cz-ntf-btn-group">
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    onClick={() => setNtfyTopic(generateRandomNtfyTopic())}
                  >
                    <Dices size={13} aria-hidden="true" />
                    <span>生成随机私密 Topic</span>
                  </button>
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
                onChange={(e) => setNtfyTopic(e.target.value)}
                placeholder="输入或生成随机频道名"
              />
              {ntfySubscribeUrl && (
                <p className="cz-ntf-help cz-mono-num">
                  手机 / 网页订阅地址：{ntfySubscribeUrl}
                </p>
              )}
            </div>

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
              <label className="cz-ntf-field-label" htmlFor="ntf-ntfy-token">
                <span>Access Token（可选，私有/自建服鉴权用）</span>
                {secrets?.ntfyAccessToken.hasSecret && (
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
              </label>
              <input
                id="ntf-ntfy-token"
                className="cz-ntf-input"
                type="password"
                autoComplete="off"
                value={ntfyAccessToken}
                onChange={(e) => setNtfyAccessToken(e.target.value)}
                placeholder={
                  secrets?.ntfyAccessToken.hasSecret
                    ? '已保存，留空保持不变'
                    : '公共随机 Topic 留空即可；私有频道填 tk_...'
                }
              />
            </div>
          </div>

          <div className="cz-ntf-actions-row">
            <span className="cz-ntf-help">
              {status?.readiness.ntfy.missingFields.length
                ? `待补充：${status.readiness.ntfy.missingFields.join('、')}`
                : 'ntfy 通道已就绪'}
            </span>
            <div className="cz-ntf-btn-group">
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveChannel('ntfy')}
              >
                保存配置
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveAndTestChannel('ntfy')}
              >
                {testingChannel === 'ntfy' ? (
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
                onChange={(e) => setFeishuEnabled(e.target.checked)}
              />
              <span>启用飞书推送</span>
            </label>
          </div>

          <div className="cz-ntf-mode-row" role="radiogroup" aria-label="飞书推送方式">
            <button
              type="button"
              role="radio"
              aria-checked={feishuMode === 'feishu-sync-app'}
              className={`cz-ntf-mode-btn${feishuMode === 'feishu-sync-app' ? ' is-active' : ''}`}
              onClick={() => setFeishuMode('feishu-sync-app')}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>复用飞书同步应用</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={feishuMode === 'webhook'}
              className={`cz-ntf-mode-btn${feishuMode === 'webhook' ? ' is-active' : ''}`}
              onClick={() => setFeishuMode('webhook')}
            >
              <span>群机器人 Webhook</span>
            </button>
          </div>

          {feishuMode === 'feishu-sync-app' ? (
            <>
              <div
                className={`cz-ntf-reuse-box${feishuReuse?.available ? '' : ' is-missing'}`}
              >
                <div className="cz-ntf-reuse-meta">
                  <strong>
                    {feishuReuse?.available
                      ? '✓ 已检测到飞书云空间同步配置，可直接复用'
                      : '暂未检测到完整的飞书同步配置'}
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
                <p className="cz-ntf-help">{feishuReuse?.reason}</p>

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
                  {feishuReuse?.consoleUrl && (
                    <a
                      href={feishuReuse.consoleUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="cz-btn cz-btn-compact"
                    >
                      <span>打开该飞书应用后台</span>
                      <ArrowUpRight size={13} aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>

              <div className="cz-ntf-note">
                使用已连接的飞书应用向自己发私聊消息。首次使用时，在飞书开放平台完成以下设置并发布版本。

                <ol>
                  <li>在「添加应用能力」中开启机器人。</li>
                  <li>「权限管理 → 应用身份权限」中开通 <code>im:message:send_as_bot</code>（以应用的身份发消息）。</li>
                </ol>
              </div>

              <div className="cz-ntf-form-grid">
                <div className="cz-ntf-field">
                  <label className="cz-ntf-field-label" htmlFor="ntf-feishu-receive-id">
                    <span>自定义接收人 / 群 ID（可选）</span>
                  </label>
                  <input
                    id="ntf-feishu-receive-id"
                    className="cz-ntf-input"
                    type="text"
                    value={feishuReceiveId}
                    onChange={(e) => setFeishuReceiveId(e.target.value)}
                    placeholder={
                      feishuReuse?.openIdMasked
                        ? `留空默认发给本人（${feishuReuse.openIdMasked}）`
                        : '留空使用飞书同步本人 open_id，或填 ou_xxx / oc_xxx'
                    }
                  />
                </div>
                <div className="cz-ntf-field">
                  <label className="cz-ntf-field-label" htmlFor="ntf-feishu-receive-type">
                    <span>自定义 ID 类型</span>
                  </label>
                  <select
                    id="ntf-feishu-receive-type"
                    className="cz-ntf-select"
                    value={feishuReceiveIdType}
                    onChange={(e) => setFeishuReceiveIdType(e.target.value as FeishuReceiveIdType)}
                  >
                    <option value="open_id">本人私聊 (open_id)</option>
                    <option value="chat_id">指定群聊 (chat_id)</option>
                    <option value="user_id">用户 ID (user_id)</option>
                  </select>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="cz-ntf-note">
                在飞书「群设置 → 群机器人」中添加自定义机器人，复制 Webhook 地址。若开启签名校验，请一并填写密钥。
              </div>
              <div className="cz-ntf-form-grid">
                <div className="cz-ntf-field is-full">
                  <label className="cz-ntf-field-label" htmlFor="ntf-feishu-webhook">
                    <span>飞书群机器人 Webhook URL</span>
                    {secrets?.feishuWebhookUrl.hasSecret && (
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
                  </label>
                  <input
                    id="ntf-feishu-webhook"
                    className="cz-ntf-input"
                    type="password"
                    autoComplete="off"
                    value={feishuWebhookUrl}
                    onChange={(e) => setFeishuWebhookUrl(e.target.value)}
                    placeholder={
                      secrets?.feishuWebhookUrl.hasSecret
                        ? '已保存，留空保持不变；输入新地址则覆盖'
                        : 'https://open.feishu.cn/open-apis/bot/v2/hook/...'
                    }
                  />
                </div>
                <div className="cz-ntf-field is-full">
                  <label className="cz-ntf-field-label" htmlFor="ntf-feishu-secret">
                    <span>加签密钥（可选，推荐开启）</span>
                    {secrets?.feishuWebhookSecret.hasSecret && (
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
                  </label>
                  <input
                    id="ntf-feishu-secret"
                    className="cz-ntf-input"
                    type="password"
                    autoComplete="off"
                    value={feishuWebhookSecret}
                    onChange={(e) => setFeishuWebhookSecret(e.target.value)}
                    placeholder={
                      secrets?.feishuWebhookSecret.hasSecret
                        ? '已保存，留空保持不变'
                        : '如在飞书机器人安全设置中开启了签名校验，请粘贴此处'
                    }
                  />
                </div>
              </div>
            </>
          )}

          <div className="cz-ntf-actions-row">
            <span className="cz-ntf-help">
              {status?.readiness.feishu.missingFields.length
                ? `待补充：${status.readiness.feishu.missingFields.join('、')}`
                : '飞书通道凭据已就绪'}
            </span>
            <div className="cz-ntf-btn-group">
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveChannel('feishu')}
              >
                保存配置
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveAndTestChannel('feishu')}
              >
                {testingChannel === 'feishu' ? (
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

      {/* 6. WeCom */}
      {activeTab === 'wecom' && (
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
                onChange={(e) => setWecomEnabled(e.target.checked)}
              />
              <span>启用企微推送</span>
            </label>
          </div>

          <div className="cz-ntf-note">
            在企业微信群聊中添加群机器人，将它的 Webhook 地址粘贴到下方。
          </div>

          <div className="cz-ntf-form-grid">
            <div className="cz-ntf-field is-full">
              <label className="cz-ntf-field-label" htmlFor="ntf-wecom-webhook">
                <span>企业微信群机器人 Webhook URL</span>
                {secrets?.wecomWebhookUrl.hasSecret && (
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
              </label>
              <input
                id="ntf-wecom-webhook"
                className="cz-ntf-input"
                type="password"
                autoComplete="off"
                value={wecomWebhookUrl}
                onChange={(e) => setWecomWebhookUrl(e.target.value)}
                placeholder={
                  secrets?.wecomWebhookUrl.hasSecret
                    ? '已保存，留空保持不变；输入新地址则覆盖'
                    : 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'
                }
              />
            </div>
          </div>

          <div className="cz-ntf-actions-row">
            <span className="cz-ntf-help">
              {status?.readiness.wecom.missingFields.length
                ? `待补充：${status.readiness.wecom.missingFields.join('、')}`
                : '企业微信通道凭据已就绪'}
            </span>
            <div className="cz-ntf-btn-group">
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveChannel('wecom')}
              >
                保存配置
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveAndTestChannel('wecom')}
              >
                {testingChannel === 'wecom' ? (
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

      {/* 7. DingTalk */}
      {activeTab === 'dingtalk' && (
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
                onChange={(e) => setDingtalkEnabled(e.target.checked)}
              />
              <span>启用钉钉推送</span>
            </label>
          </div>

          <div className="cz-ntf-note">
            在钉钉「群设置 → 智能群助手」中添加自定义机器人。按机器人的安全设置填写加签密钥或关键词。
          </div>

          <div className="cz-ntf-form-grid">
            <div className="cz-ntf-field is-full">
              <label className="cz-ntf-field-label" htmlFor="ntf-dingtalk-webhook">
                <span>钉钉群机器人 Webhook URL</span>
                {secrets?.dingtalkWebhookUrl.hasSecret && (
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
              </label>
              <input
                id="ntf-dingtalk-webhook"
                className="cz-ntf-input"
                type="password"
                autoComplete="off"
                value={dingtalkWebhookUrl}
                onChange={(e) => setDingtalkWebhookUrl(e.target.value)}
                placeholder={
                  secrets?.dingtalkWebhookUrl.hasSecret
                    ? '已保存，留空保持不变；输入新地址则覆盖'
                    : 'https://oapi.dingtalk.com/robot/send?access_token=...'
                }
              />
            </div>

            <div className="cz-ntf-field">
              <label className="cz-ntf-field-label" htmlFor="ntf-dingtalk-secret">
                <span>加签密钥（推荐 SEC 开头）</span>
                {secrets?.dingtalkWebhookSecret.hasSecret && (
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
              </label>
              <input
                id="ntf-dingtalk-secret"
                className="cz-ntf-input"
                type="password"
                autoComplete="off"
                value={dingtalkWebhookSecret}
                onChange={(e) => setDingtalkWebhookSecret(e.target.value)}
                placeholder={
                  secrets?.dingtalkWebhookSecret.hasSecret
                    ? '已保存，留空保持不变'
                    : 'SECxxxxxxxxxxxxxxxx...'
                }
              />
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

          <div className="cz-ntf-actions-row">
            <span className="cz-ntf-help">
              {status?.readiness.dingtalk.missingFields.length
                ? `待补充：${status.readiness.dingtalk.missingFields.join('、')}`
                : '钉钉通道凭据已就绪'}
            </span>
            <div className="cz-ntf-btn-group">
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveChannel('dingtalk')}
              >
                保存配置
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveAndTestChannel('dingtalk')}
              >
                {testingChannel === 'dingtalk' ? (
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
                              <span>{d.error}</span>
                              {d.errorHint && (
                                <p className="cz-ntf-hint-text">排查建议：{d.errorHint}</p>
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
