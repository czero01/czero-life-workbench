import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  CheckCircle2,
  ChevronDown,
  Copy,
  Dices,
  Globe,
  Loader2,
  Monitor,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  XCircle
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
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
import '../styles/notifications.css';

export function revealNotifications() {
  const panel = document.getElementById('notifications');
  const group = panel?.closest('details');
  if (group) group.open = true;
  panel?.scrollIntoView?.({ block: 'start' });
}

export interface NotificationsSettingsPanelProps {
  notificationTick?: number;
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
  { label: string; shortDesc: string }
> = {
  browser: {
    label: '浏览器',
    shortDesc: '站内 Toast 提醒 + 浏览器原生系统弹窗（完全免费、开箱即用）'
  },
  desktop: {
    label: '本机桌面',
    shortDesc: '操作系统原生横幅通知（关掉浏览器也能收到）'
  },
  bark: {
    label: 'Bark',
    shortDesc: '苹果全家桶免费 APNs 强提醒（iOS / iPad / Mac / Watch）'
  },
  ntfy: {
    label: 'ntfy',
    shortDesc: '免费开源跨平台推送（Android / iOS / Web，免注册）'
  },
  feishu: {
    label: '飞书',
    shortDesc: '复用飞书同步应用私聊直发 / 群机器人 Webhook'
  },
  wecom: {
    label: '企业微信',
    shortDesc: '群机器人 Webhook（不受企业可信 IP 限制）'
  },
  dingtalk: {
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

function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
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
  syncTick = 0,
  onStatusSummaryChange
}) => {
  const [status, setStatus] = useState<NotificationsStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<NotificationChannelId>('browser');
  const [saving, setSaving] = useState(false);
  const [testingChannel, setTestingChannel] = useState<NotificationChannelId | 'all' | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [browserPermission, setBrowserPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() => getBrowserNotificationPermission());
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'warn' | 'error';
    text: string;
    hint?: string;
  } | null>(null);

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

  const hydrateFromSnapshot = useCallback(
    (snap: NotificationsStatusSnapshot, resetSecretInputs = false) => {
      setStatus(snap);
      onStatusSummaryChange?.({
        enabledCount: snap.enabledChannelCount,
        readyCount: snap.readyChannelCount
      });

      const cfg = snap.config;
      setMasterEnabled(cfg.enabled);
      setPublicBaseUrl(cfg.publicBaseUrl ?? '');
      setMinLevel(cfg.minLevel);
      setQuietEnabled(cfg.quietHours.enabled);
      setQuietStart(cfg.quietHours.start);
      setQuietEnd(cfg.quietHours.end);
      setQuietAllowUrgent(cfg.quietHours.allowUrgent);
      setTriggerCountdown(cfg.triggers.countdownAlerts);
      setTriggerConnectorErrors(cfg.triggers.connectorSyncErrors);
      setTriggerFeishuSyncAlerts(cfg.triggers.feishuSyncAlerts);

      setBrowserEnabled(cfg.channels.browser.enabled);
      setBrowserToastInForeground(cfg.channels.browser.toastInForeground);
      setBrowserNativePopup(cfg.channels.browser.nativePopup);

      setDesktopEnabled(cfg.channels.desktop.enabled);
      setDesktopSound(cfg.channels.desktop.sound);

      setBarkEnabled(cfg.channels.bark.enabled);
      setBarkServerUrl(cfg.channels.bark.serverUrl || 'https://api.day.app');
      setBarkGroup(cfg.channels.bark.group || 'C-Zero LifeOS');
      setBarkSound(cfg.channels.bark.sound ?? '');
      setBarkLevelMode(cfg.channels.bark.levelMode ?? 'auto');

      setNtfyEnabled(cfg.channels.ntfy.enabled);
      setNtfyServerUrl(cfg.channels.ntfy.serverUrl || 'https://ntfy.sh');
      setNtfyTopic(cfg.channels.ntfy.topic ?? '');

      setFeishuEnabled(cfg.channels.feishu.enabled);
      setFeishuMode(cfg.channels.feishu.mode);
      setFeishuReceiveId(cfg.channels.feishu.receiveId ?? '');
      setFeishuReceiveIdType(cfg.channels.feishu.receiveIdType ?? 'open_id');

      setWecomEnabled(cfg.channels.wecom.enabled);

      setDingtalkEnabled(cfg.channels.dingtalk.enabled);
      setDingtalkKeyword(cfg.channels.dingtalk.keyword ?? '');

      if (resetSecretInputs) {
        setBarkDeviceKey('');
        setNtfyAccessToken('');
        setFeishuWebhookUrl('');
        setFeishuWebhookSecret('');
        setWecomWebhookUrl('');
        setDingtalkWebhookUrl('');
        setDingtalkWebhookSecret('');
      }
    },
    [onStatusSummaryChange]
  );

  const loadStatus = useCallback(async () => {
    try {
      const snap = await fetchNotificationsStatus();
      hydrateFromSnapshot(snap, false);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '加载通知配置失败'
      });
    } finally {
      setLoading(false);
    }
  }, [hydrateFromSnapshot]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus, notificationTick, syncTick]);

  const handleRequestBrowserPermission = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setBrowserPermission('unsupported');
      return;
    }
    try {
      const result = await Notification.requestPermission();
      setBrowserPermission(result);
      if (result === 'granted') {
        setFeedback({
          type: 'ok',
          text: '✓ 已获得浏览器原生通知权限！点击「保存并发送测试」即可立即预览系统弹窗效果。'
        });
      } else if (result === 'denied') {
        setFeedback({
          type: 'warn',
          text: '浏览器通知权限被拒绝，可在地址栏左侧的站点权限设置中重新允许（站内 Toast 提醒仍正常可用）。'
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
      hydrateFromSnapshot(snap, true);
      if (!silentSuccess) {
        const needsSecrets = channelId !== 'browser' && channelId !== 'desktop';
        setFeedback({
          type: 'ok',
          text: needsSecrets
            ? `✓ 已保存${CHANNEL_META[channelId].label}通知配置（密钥已隔离存储至 .secrets/notifications.json）。`
            : `✓ 已保存${CHANNEL_META[channelId].label}通知配置。`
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
      hydrateFromSnapshot(res.status, false);
      const delivery = res.entry.deliveries[0];
      if (delivery?.ok) {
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
      hydrateFromSnapshot(snap, false);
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
      hydrateFromSnapshot(snap, false);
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
      hydrateFromSnapshot(snap, false);
      setFeedback({
        type: 'ok',
        text: next ? '✓ 已开启多端通知总开关' : '已暂停自动多端通知（手动测试仍可用）'
      });
    } catch (err) {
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
      hydrateFromSnapshot(res.status, false);
      if (res.failedCount === 0 && res.sentCount > 0) {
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
      hydrateFromSnapshot(snap, false);
      setFeedback({ type: 'ok', text: '✓ 已保存推送策略与自动触发规则。' });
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
      hydrateFromSnapshot(snap, false);
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '清空历史记录失败'
      });
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!loading && window.location.hash === '#notifications') {
      revealNotifications();
    }
  }, [loading]);

  if (loading && !status) {
    return (
      <div id="notifications" className="cz-muted-text">
        正在加载多端通知配置…
      </div>
    );
  }

  const feishuReuse = status?.feishuSyncReuse;
  const secrets = status?.secrets;
  const isSecureCtx = typeof window === 'undefined' ? true : window.isSecureContext;
  const ntfySubscribeUrl = ntfyTopic.trim()
    ? `${(ntfyServerUrl.trim() || 'https://ntfy.sh').replace(/\/+$/, '')}/${ntfyTopic.trim()}`
    : '';

  return (
    <div id="notifications" className="cz-ntf-panel">
      {/* Summary Header Bar */}
      <div className="cz-ntf-hero">
        <div className="cz-ntf-hero-main">
          <div className="cz-ntf-hero-title">
            <Bell size={17} aria-hidden="true" />
            <span>全端免费通知中心（浏览器 · 桌面 · 手机）</span>
            <span
              className={`cz-status-pill ${
                (status?.readyChannelCount ?? 0) > 0 && masterEnabled
                  ? 'is-ok'
                  : 'is-unconfigured'
              }`}
            >
              <span className="cz-status-dot" aria-hidden="true" />
              {masterEnabled
                ? `已就绪 ${status?.readyChannelCount ?? 0} / ${CHANNEL_ORDER.length} 通道`
                : '已暂停推送'}
            </span>
          </div>
          <p className="cz-ntf-help">
            全部通道零成本接入，覆盖浏览器、本机桌面与手机多端；外部密钥与 Webhook 仅隔离存储于本机 0600 文件（.secrets/notifications.json）。
          </p>
        </div>

        <div className="cz-ntf-hero-actions">
          <label className="cz-ntf-switch">
            <input
              type="checkbox"
              checked={masterEnabled}
              disabled={saving}
              onChange={(e) => void handleToggleMaster(e.target.checked)}
            />
            <span>总开关</span>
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
            <span>测试全部已启用</span>
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`cz-wizard-result-banner ${
            feedback.type === 'ok'
              ? 'is-ok'
              : feedback.type === 'warn'
                ? 'is-warn'
                : 'is-error'
          }`}
          role="status"
        >
          <p>{feedback.text}</p>
          {feedback.hint && (
            <p className="cz-ntf-hint-text" style={{ marginTop: 4 }}>
              排查建议：{feedback.hint}
            </p>
          )}
        </div>
      )}

      {/* Channel Tabs */}
      <div className="cz-ntf-tabs" role="tablist" aria-label="通知通道">
        {CHANNEL_ORDER.map((id) => {
          const r = status?.readiness[id];
          const dotClass =
            r?.enabled && r.ready
              ? 'is-ready'
              : r?.enabled && !r.ready
                ? 'is-warn'
                : '';
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={activeTab === id}
              className={`cz-ntf-tab${activeTab === id ? ' is-active' : ''}`}
              onClick={() => {
                setActiveTab(id);
                setFeedback(null);
              }}
            >
              <span className={`cz-ntf-tab-dot ${dotClass}`} aria-hidden="true" />
              <span>{CHANNEL_META[id].label}</span>
              {id === 'feishu' && feishuReuse?.available && (
                <span className="cz-badge">可复用同步</span>
              )}
            </button>
          );
        })}
      </div>

      {/* 1. Browser Channel */}
      {activeTab === 'browser' && (
        <div className="cz-ntf-card" role="tabpanel" aria-label="浏览器通知配置">
          <div className="cz-ntf-card-head">
            <h4 className="cz-ntf-card-title">
              <Globe size={16} aria-hidden="true" />
              <span>浏览器通知</span>
              <span className="cz-badge">零配置 · 开箱即用</span>
            </h4>
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={browserEnabled}
                onChange={(e) => setBrowserEnabled(e.target.checked)}
              />
              <span>启用浏览器推送</span>
            </label>
          </div>

          <div className="cz-ntf-note">
            通过工作台现有的 SSE 长连接实时送达所有已打开的电脑与局域网手机标签页。前台弹出精致站内横幅并点亮铃铛角标；标签页切到后台时自动调用浏览器原生系统弹窗。
          </div>

          <div className="cz-ntf-triggers-grid">
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={browserToastInForeground}
                onChange={(e) => setBrowserToastInForeground(e.target.checked)}
              />
              <span>前台显示站内 Toast 提醒横幅</span>
            </label>
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={browserNativePopup}
                onChange={(e) => setBrowserNativePopup(e.target.checked)}
              />
              <span>后台标签页触发浏览器原生系统弹窗</span>
            </label>
          </div>

          <div
            className={`cz-ntf-reuse-box${
              !isSecureCtx || browserPermission === 'denied' ? ' is-missing' : ''
            }`}
          >
            <div className="cz-ntf-reuse-meta">
              <strong>当前浏览器原生弹窗权限：</strong>
              <span className="cz-badge">
                {!isSecureCtx
                  ? '局域网 HTTP 仅支持站内横幅'
                  : browserPermission === 'granted'
                    ? '✓ 已授权'
                    : browserPermission === 'denied'
                      ? '已拒绝（需在地址栏站点设置中恢复）'
                      : browserPermission === 'unsupported'
                        ? '当前浏览器不支持原生弹窗'
                        : '尚未授权'}
              </span>
            </div>
            {!isSecureCtx ? (
              <p className="cz-ntf-help">
                提示：浏览器安全策略禁止在局域网明文 HTTP（如 192.168.x.x）调用原生弹窗，但<strong>站内 Toast 提醒与铃铛红点依然完全正常</strong>；手机端后台强提醒推荐使用 Bark、ntfy 或飞书。
              </p>
            ) : browserPermission === 'default' ? (
              <div className="cz-ntf-btn-group">
                <button
                  type="button"
                  className="cz-btn cz-btn-compact is-primary"
                  onClick={() => void handleRequestBrowserPermission()}
                >
                  <Bell size={13} aria-hidden="true" />
                  <span>一键授权浏览器系统弹窗</span>
                </button>
              </div>
            ) : null}
          </div>

          <div className="cz-ntf-actions-row">
            <span className="cz-ntf-help">浏览器通道随时就绪，点击右侧立即看到站内横幅与弹窗效果。</span>
            <div className="cz-ntf-btn-group">
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={saving || testingChannel !== null}
                onClick={() => void handleSaveChannel('browser')}
              >
                保存配置
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={saving || testingChannel !== null}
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
              <span>本机桌面原生通知</span>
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
            由本地 Node 后端直接调用当前操作系统原生通知中心，<strong>即使关掉浏览器标签页、完全离线也能准时弹窗提醒</strong>，零外部服务依赖、完全免费。
            {status?.desktopPlatform === 'darwin' && (
              <>
                <br />
                macOS 提示：如测试时未看到横幅，请检查「系统设置 → 通知」允许「脚本编辑器」或终端弹窗；如本机已安装 <code>terminal-notifier</code>，将自动优先使用并支持点击直达工作台。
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
              <span>弹窗时播放系统默认提示音</span>
            </label>
          </div>

          <div className="cz-ntf-actions-row">
            <span className="cz-ntf-help">
              {status?.readiness.desktop.missingFields.length
                ? status.readiness.desktop.missingFields.join('、')
                : '本机桌面通知无需额外配置，开启即可使用'}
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
              <span>Bark（苹果全家桶推送）</span>
              <span className="cz-badge">免费开源 · 零注册 · 走 APNs 秒达</span>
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
            <strong>30 秒开通（无需注册任何账号）：</strong>在 iPhone / iPad / Mac 的 App Store 免费下载 <strong>Bark</strong>，打开首页直接复制那条示例推送地址（如 <code>https://api.day.app/你的Key/...</code>）或单独复制 Device Key 粘贴到下方即可——系统会自动识别并隔离保存。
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
                <span>提醒强度（支持穿透专注模式）</span>
              </label>
              <select
                id="ntf-bark-level"
                className="cz-ntf-select"
                value={barkLevelMode}
                onChange={(e) => setBarkLevelMode(e.target.value as BarkLevelMode)}
              >
                <option value="auto">智能匹配（紧急自动走时效性通知 timeSensitive）</option>
                <option value="active">常规响铃亮屏 (active)</option>
                <option value="timeSensitive">全部时效性强提醒 (timeSensitive)</option>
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
              <span>ntfy（跨平台开源推送）</span>
              <span className="cz-badge">Android / iOS / Web · 免费免注册</span>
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
            <strong>隐私与使用提示：</strong>
            <ol>
              <li>在公共服 <code>https://ntfy.sh</code> 上，<strong>Topic 名称等同于密码</strong>，请务必使用下方「生成随机私密 Topic」，不要使用易被猜到的短名称；</li>
              <li>在手机免费安装 <strong>ntfy</strong> App（Android / iOS）或打开网页，订阅同一 Topic 即可秒收提醒；</li>
              <li>无 Google 服务的国产安卓手机，请在 ntfy App 设置中开启「即时投递（Instant Delivery）」并允许后台运行。</li>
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
                placeholder="建议点击右上角生成随机串，例如 czero-k8m3p9x2q7v4n6w1"
              />
              {ntfySubscribeUrl && (
                <p className="cz-ntf-help cz-mono-num">
                  手机 / 网页订阅地址：{ntfySubscribeUrl}
                </p>
              )}
            </div>

            <div className="cz-ntf-field">
              <label className="cz-ntf-field-label" htmlFor="ntf-ntfy-server">
                <span>ntfy 服务器地址（默认官方免费服）</span>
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
              <span className="cz-badge">
                {feishuMode === 'feishu-sync-app' ? '复用飞书同步应用' : '群自定义机器人'}
              </span>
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
              <span>复用飞书同步应用 · 私聊直发</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={feishuMode === 'webhook'}
              className={`cz-ntf-mode-btn${feishuMode === 'webhook' ? ' is-active' : ''}`}
              onClick={() => setFeishuMode('webhook')}
            >
              <span>飞书群自定义机器人 Webhook（免发版审核）</span>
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
                <strong>为什么不是复用成「群自定义机器人」？</strong>
                飞书群自定义机器人 Webhook 与开放平台自建应用是两套体系，无法互相转换；但复用已配置的飞书同步自建应用（App ID + Secret + 你的 open_id）更方便——<strong>不用建群，消息直接以机器人私聊发到你手机和电脑</strong>。首次使用只需在该应用后台确认两件事并发布一次版本：
                <ol>
                  <li>「添加应用能力」中开启 <strong>机器人</strong>；</li>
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
                <strong>30 秒免审核接入：</strong>在飞书里建一个只有你自己的单人群 → 群设置 → 群机器人 → 添加「自定义机器人」→ 复制 Webhook 地址粘贴到下方（建议顺手勾选「签名校验」并复制密钥）。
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
              <span className="cz-badge">Webhook · 无可信 IP 限制</span>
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
            在企业微信群聊右上角 → 添加群机器人 → 复制 Webhook 地址粘贴到下方即可使用，<strong>不受企业可信 IP 限制</strong>，家庭动态宽带与笔记本切换网络均可稳定送达。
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
              <span className="cz-badge">Webhook · 加签 / 关键词</span>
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
            在钉钉群设置 → 智能群助手 → 添加「自定义」机器人。安全设置推荐勾选<strong>「加签」</strong>（复制 <code>SEC...</code> 密钥到下方）；如勾选了「自定义关键词」，请在下方填写同一关键词，发送时会自动确保命中。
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

      {/* Global Routing Policy & Auto-Triggers */}
      <details className="cz-ntf-details">
        <summary>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <ShieldCheck size={15} aria-hidden="true" />
            <span>自动触发规则、免打扰时段与外部跳转地址</span>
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
              <span>倒计时卡片到期提醒（今天 / 明天 / 紧急逾期）</span>
            </label>
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={triggerConnectorErrors}
                onChange={(e) => setTriggerConnectorErrors(e.target.checked)}
              />
              <span>后台数据源同步失败告警（60 分钟内去重）</span>
            </label>
            <label className="cz-ntf-switch">
              <input
                type="checkbox"
                checked={triggerFeishuSyncAlerts}
                onChange={(e) => setTriggerFeishuSyncAlerts(e.target.checked)}
              />
              <span>飞书云同步冲突 / 授权过期提醒</span>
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
                <option value="warning">仅提醒与紧急（warning / urgent）</option>
                <option value="urgent">仅紧急告警（urgent）</option>
              </select>
            </div>

            <div className="cz-ntf-field">
              <label className="cz-ntf-field-label" htmlFor="ntf-public-url">
                <span>外部访问基址（可选，用于手机端跳转）</span>
              </label>
              <input
                id="ntf-public-url"
                className="cz-ntf-input"
                type="url"
                value={publicBaseUrl}
                onChange={(e) => setPublicBaseUrl(e.target.value)}
                placeholder="如 Tailscale / Cloudflare Tunnel 地址，留空则不附跳转链接"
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
              其他本地脚本也可 POST <code>/api/notifications/send</code> 调用此处已配置通道。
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
          <span>最近投递记录（{status?.recentHistory.length ?? 0}）</span>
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
                              {CHANNEL_META[d.channelId]?.label ?? d.channelId} · {d.ok ? `${d.durationMs}ms` : '失败'}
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
