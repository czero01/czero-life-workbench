import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  CheckCircle2,
  ChevronDown,
  Loader2,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import type {
  FeishuNotificationMode,
  FeishuReceiveIdType,
  NotificationChannelId,
  NotificationLevel,
  NotificationsConfigPatch,
  NotificationsStatusSnapshot,
  WecomAppMsgType,
  WecomNotificationMode
} from '../../../notifications/types.js';
import {
  clearNotificationHistoryApi,
  fetchNotificationsStatus,
  testNotificationChannel,
  updateNotificationsConfig
} from '../hooks/useNotificationApi.js';
import '../styles/notifications.css';

export interface NotificationsSettingsPanelProps {
  notificationTick?: number;
  syncTick?: number;
  onStatusSummaryChange?: (summary: { enabledCount: number; readyCount: number }) => void;
}

const CHANNEL_META: Record<
  NotificationChannelId,
  { label: string; shortDesc: string }
> = {
  feishu: {
    label: '飞书',
    shortDesc: '群机器人 Webhook / 复用飞书同步应用私聊直发'
  },
  wecom: {
    label: '企业微信',
    shortDesc: '群机器人 Webhook / 自建应用（可直达个人微信）'
  },
  dingtalk: {
    label: '钉钉',
    shortDesc: '群机器人 Webhook（加签 / 自定义关键词）'
  }
};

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
  const [activeTab, setActiveTab] = useState<NotificationChannelId>('feishu');
  const [saving, setSaving] = useState(false);
  const [testingChannel, setTestingChannel] = useState<NotificationChannelId | 'all' | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'warn' | 'error';
    text: string;
    hint?: string;
  } | null>(null);

  // Feishu draft
  const [feishuEnabled, setFeishuEnabled] = useState(false);
  const [feishuMode, setFeishuMode] = useState<FeishuNotificationMode>('webhook');
  const [feishuWebhookUrl, setFeishuWebhookUrl] = useState('');
  const [feishuWebhookSecret, setFeishuWebhookSecret] = useState('');
  const [feishuReceiveId, setFeishuReceiveId] = useState('');
  const [feishuReceiveIdType, setFeishuReceiveIdType] = useState<FeishuReceiveIdType>('open_id');

  // WeCom draft
  const [wecomEnabled, setWecomEnabled] = useState(false);
  const [wecomMode, setWecomMode] = useState<WecomNotificationMode>('webhook');
  const [wecomWebhookUrl, setWecomWebhookUrl] = useState('');
  const [wecomCorpId, setWecomCorpId] = useState('');
  const [wecomCorpSecret, setWecomCorpSecret] = useState('');
  const [wecomAgentId, setWecomAgentId] = useState('');
  const [wecomToUser, setWecomToUser] = useState('@all');
  const [wecomMsgType, setWecomMsgType] = useState<WecomAppMsgType>('text');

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

      setFeishuEnabled(cfg.channels.feishu.enabled);
      setFeishuMode(cfg.channels.feishu.mode);
      setFeishuReceiveId(cfg.channels.feishu.receiveId ?? '');
      setFeishuReceiveIdType(cfg.channels.feishu.receiveIdType ?? 'open_id');

      setWecomEnabled(cfg.channels.wecom.enabled);
      setWecomMode(cfg.channels.wecom.mode);
      setWecomCorpId(cfg.channels.wecom.corpId ?? '');
      setWecomAgentId(cfg.channels.wecom.agentId ?? '');
      setWecomToUser(cfg.channels.wecom.toUser || '@all');
      setWecomMsgType(cfg.channels.wecom.msgType ?? 'text');

      setDingtalkEnabled(cfg.channels.dingtalk.enabled);
      setDingtalkKeyword(cfg.channels.dingtalk.keyword ?? '');

      if (resetSecretInputs) {
        setFeishuWebhookUrl('');
        setFeishuWebhookSecret('');
        setWecomWebhookUrl('');
        setWecomCorpSecret('');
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

  const buildChannelPatch = (channelId: NotificationChannelId): NotificationsConfigPatch => {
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
      if (wecomCorpSecret.trim()) secrets.wecomCorpSecret = wecomCorpSecret.trim();
      return {
        channels: {
          wecom: {
            enabled: wecomEnabled,
            mode: wecomMode,
            corpId: wecomCorpId.trim(),
            agentId: wecomAgentId.trim(),
            toUser: wecomToUser.trim() || '@all',
            msgType: wecomMsgType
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
        setFeedback({
          type: 'ok',
          text: `✓ 已保存${CHANNEL_META[channelId].label}通知配置（密钥已隔离存储至 .secrets/notifications.json）。`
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
          text: `✓ ${delivery.summary ?? `${CHANNEL_META[channelId].label}测试消息发送成功`}（耗时 ${delivery.durationMs}ms），请查看手机或桌面端通知。`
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

  if (loading && !status) {
    return <div className="cz-muted-text">正在加载多端通知配置…</div>;
  }

  const feishuReuse = status?.feishuSyncReuse;
  const secrets = status?.secrets;

  return (
    <div id="notifications" className="cz-ntf-panel">
      {/* Summary Header Bar */}
      <div className="cz-ntf-hero">
        <div className="cz-ntf-hero-main">
          <div className="cz-ntf-hero-title">
            <Bell size={17} aria-hidden="true" />
            <span>多端 IM 推送（飞书 · 企业微信 · 钉钉）</span>
            <span
              className={`cz-status-pill ${
                (status?.readyChannelCount ?? 0) > 0 && masterEnabled
                  ? 'is-ok'
                  : 'is-unconfigured'
              }`}
            >
              <span className="cz-status-dot" aria-hidden="true" />
              {masterEnabled
                ? `已就绪 ${status?.readyChannelCount ?? 0} / 3 通道`
                : '已暂停推送'}
            </span>
          </div>
          <p className="cz-ntf-help">
            零成本走官方 IM 通道，天然覆盖 iOS / Android / Mac / Windows / 手表；Webhook 与 Secret 仅保存在本机 0600 隔离目录（.secrets/notifications.json）。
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
            <span>测试已启用通道</span>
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
        {(['feishu', 'wecom', 'dingtalk'] as NotificationChannelId[]).map((id) => {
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

      {/* Active Channel Card: Feishu */}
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
                  {feishuReuse?.available && (!feishuEnabled || status?.config.channels.feishu.mode !== 'feishu-sync-app') && (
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

      {/* Active Channel Card: WeCom */}
      {activeTab === 'wecom' && (
        <div className="cz-ntf-card" role="tabpanel" aria-label="企业微信通知配置">
          <div className="cz-ntf-card-head">
            <h4 className="cz-ntf-card-title">
              <span>企业微信通知</span>
              <span className="cz-badge">
                {wecomMode === 'app' ? '自建应用（可直达个人微信）' : '群机器人 Webhook'}
              </span>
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

          <div className="cz-ntf-mode-row" role="radiogroup" aria-label="企业微信推送方式">
            <button
              type="button"
              role="radio"
              aria-checked={wecomMode === 'webhook'}
              className={`cz-ntf-mode-btn${wecomMode === 'webhook' ? ' is-active' : ''}`}
              onClick={() => setWecomMode('webhook')}
            >
              <span>群机器人 Webhook（推荐 · 无可信 IP 限制）</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={wecomMode === 'app'}
              className={`cz-ntf-mode-btn${wecomMode === 'app' ? ' is-active' : ''}`}
              onClick={() => setWecomMode('app')}
            >
              <span>自建应用（配合「微信插件」进个人微信）</span>
            </button>
          </div>

          {wecomMode === 'webhook' ? (
            <>
              <div className="cz-ntf-note">
                在企业微信群聊右上角 → 添加群机器人 → 复制 Webhook 地址即可使用，<strong>不受企业可信 IP 限制</strong>，家庭宽带 / 笔记本切换网络也能稳定送达。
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
            </>
          ) : (
            <>
              <div className="cz-ntf-note is-warn">
                <strong>直达个人微信须知：</strong>
                <ol>
                  <li>在企业微信管理后台 → 我的企业 → 微信插件中扫码关注后，应用消息可直接出现在个人微信中；</li>
                  <li><strong>消息格式请保持「纯文本 (text)」</strong>（个人微信插件不支持直接渲染企微 Markdown 消息）；</li>
                  <li><strong>注意可信 IP 限制：</strong>新建的企微自建应用通常要求配置「企业可信 IP」。若家庭宽带动态 IP 触发 <code>errcode 60020</code>，建议改用不受 IP 限制的「群机器人 Webhook」。</li>
                </ol>
              </div>
              <div className="cz-ntf-form-grid">
                <div className="cz-ntf-field">
                  <label className="cz-ntf-field-label" htmlFor="ntf-wecom-corpid">
                    <span>企业 ID (CorpID)</span>
                  </label>
                  <input
                    id="ntf-wecom-corpid"
                    className="cz-ntf-input"
                    type="text"
                    value={wecomCorpId}
                    onChange={(e) => setWecomCorpId(e.target.value)}
                    placeholder="例如 ww1234567890abcdef"
                  />
                </div>
                <div className="cz-ntf-field">
                  <label className="cz-ntf-field-label" htmlFor="ntf-wecom-agentid">
                    <span>应用 AgentId（纯数字）</span>
                  </label>
                  <input
                    id="ntf-wecom-agentid"
                    className="cz-ntf-input"
                    type="text"
                    value={wecomAgentId}
                    onChange={(e) => setWecomAgentId(e.target.value)}
                    placeholder="例如 1000002"
                  />
                </div>
                <div className="cz-ntf-field is-full">
                  <label className="cz-ntf-field-label" htmlFor="ntf-wecom-secret">
                    <span>自建应用 Secret (CorpSecret)</span>
                    {secrets?.wecomCorpSecret.hasSecret && (
                      <span className="cz-ntf-secret-tag cz-mono-num">
                        <span>已保存：{secrets.wecomCorpSecret.maskedPreview}</span>
                        <button
                          type="button"
                          className="cz-ntf-secret-clear"
                          onClick={() => void handleClearSecret('wecomCorpSecret', '企微应用 Secret')}
                        >
                          清除
                        </button>
                      </span>
                    )}
                  </label>
                  <input
                    id="ntf-wecom-secret"
                    className="cz-ntf-input"
                    type="password"
                    autoComplete="off"
                    value={wecomCorpSecret}
                    onChange={(e) => setWecomCorpSecret(e.target.value)}
                    placeholder={
                      secrets?.wecomCorpSecret.hasSecret
                        ? '已保存，留空保持不变'
                        : '粘贴自建应用详情页的 Secret'
                    }
                  />
                </div>
                <div className="cz-ntf-field">
                  <label className="cz-ntf-field-label" htmlFor="ntf-wecom-touser">
                    <span>接收成员 (ToUser)</span>
                  </label>
                  <input
                    id="ntf-wecom-touser"
                    className="cz-ntf-input"
                    type="text"
                    value={wecomToUser}
                    onChange={(e) => setWecomToUser(e.target.value)}
                    placeholder="@all 或指定账号 ID（多人用 | 分隔）"
                  />
                </div>
                <div className="cz-ntf-field">
                  <label className="cz-ntf-field-label" htmlFor="ntf-wecom-msgtype">
                    <span>消息格式</span>
                  </label>
                  <select
                    id="ntf-wecom-msgtype"
                    className="cz-ntf-select"
                    value={wecomMsgType}
                    onChange={(e) => setWecomMsgType(e.target.value as WecomAppMsgType)}
                  >
                    <option value="text">纯文本 text（推荐 · 个人微信直接可读）</option>
                    <option value="textcard">文本卡片 textcard（需配外部访问链接，否则自动降级纯文本）</option>
                    <option value="markdown">Markdown（仅企业微信 App 内可见）</option>
                  </select>
                </div>
              </div>
            </>
          )}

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

      {/* Active Channel Card: DingTalk */}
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
                <span>外部访问基址（可选，用于卡片按钮跳转）</span>
              </label>
              <input
                id="ntf-public-url"
                className="cz-ntf-input"
                type="url"
                value={publicBaseUrl}
                onChange={(e) => setPublicBaseUrl(e.target.value)}
                placeholder="如 Tailscale / Cloudflare Tunnel 地址，留空则不附跳转按钮"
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
