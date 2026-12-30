import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudDownload,
  CloudOff,
  CloudUpload,
  Copy,
  ExternalLink,
  HardDrive,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Unlink
} from 'lucide-react';
import {
  applyPendingFeishuSecrets,
  disconnectFeishuSync,
  fetchFeishuSyncStatus,
  formatBytes,
  formatCountdownSeconds,
  refreshFeishuStorage,
  refreshFeishuTokenNow,
  startFeishuOAuth,
  triggerFeishuPull,
  triggerFeishuPush,
  triggerFeishuSyncAlign,
  updateFeishuSyncConfig,
  type FeishuSyncStatusSnapshot
} from '../hooks/useFeishuSyncApi.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';
import { formatRelativeTime } from '../utils/safeHighlight.js';

export interface FeishuSyncPanelProps {
  syncTick?: number;
  vaultUnlocked?: boolean;
  onStatusChange?: (snapshot: FeishuSyncStatusSnapshot) => void;
  onWorkbenchMutated?: () => void;
}

const PLAN_QUOTA_PRESETS: Array<{ gb: number; label: string; hint: string }> = [
  { gb: 15, label: '15 GB（未认证免费版）', hint: '单文件上限 20 MB' },
  { gb: 100, label: '100 GB（已认证免费版）', hint: '单文件上限 10 GB' },
  { gb: 1500, label: '1500 GB（商业标准版）', hint: '单文件上限 50 GB' }
];

const TOKEN_STATE_META: Record<
  FeishuSyncStatusSnapshot['token']['state'],
  { label: string; tone: 'ok' | 'warn' | 'error' | 'muted' }
> = {
  unconfigured: { label: '未配置应用', tone: 'muted' },
  unauthorized: { label: '待一键授权', tone: 'muted' },
  valid: { label: '令牌有效', tone: 'ok' },
  expiring_soon: { label: '即将过期（将自动续期）', tone: 'warn' },
  access_expired_refreshable: { label: '访问令牌已过期（可自动续期）', tone: 'warn' },
  refresh_expired: { label: '刷新令牌失效 · 需重新授权', tone: 'error' }
};

const REFRESH_SOURCE_LABEL: Record<string, string> = {
  oauth: 'OAuth 授权',
  auto: '到期自动续期',
  manual: '手动刷新',
  probe: '探活续期'
};

const FILE_CATEGORY_LABEL: Record<string, string> = {
  manifest: '清单',
  core: '核心数据',
  vault: '密钥库密文',
  bills: '加密账单',
  secrets: '加密数据源密钥',
  kb: '知识库分包',
  other: '其他'
};

export const FeishuSyncPanel: React.FC<FeishuSyncPanelProps> = ({
  syncTick = 0,
  vaultUnlocked = false,
  onStatusChange,
  onWorkbenchMutated
}) => {
  const [status, setStatus] = useState<FeishuSyncStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    kind: 'ok' | 'warn' | 'error';
    text: string;
  } | null>(null);

  // Form drafts
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [folderName, setFolderName] = useState('C-Zero LifeOS 工作台');
  const [planQuotaGb, setPlanQuotaGb] = useState(15);
  const [autoSync, setAutoSync] = useState(true);
  const [debounceSec, setDebounceSec] = useState(4);
  const [autoRefreshToken, setAutoRefreshToken] = useState(true);
  const [scopeCore, setScopeCore] = useState(true);
  const [scopeChat, setScopeChat] = useState(true);
  const [scopeVault, setScopeVault] = useState(true);
  const [scopeSecrets, setScopeSecrets] = useState(true);
  const [scopeKb, setScopeKb] = useState(false);

  // Optional in-memory master password for .secrets encryption/decryption when Vault is locked
  const [masterPassword, setMasterPassword] = useState('');
  const [showFilesList, setShowFilesList] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [copiedUri, setCopiedUri] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const hydrateDrafts = useCallback((snap: FeishuSyncStatusSnapshot) => {
    setAppId(snap.config.appId);
    setAppSecret('');
    setFolderName(snap.config.folderName);
    setPlanQuotaGb(snap.config.planQuotaGb);
    setAutoSync(snap.config.autoSync);
    setDebounceSec(Math.max(1, Math.round(snap.config.autoSyncDebounceMs / 1000)));
    setAutoRefreshToken(snap.config.autoRefreshToken);
    setScopeCore(snap.config.syncScopes.core);
    setScopeChat(snap.config.syncScopes.chatSessions);
    setScopeVault(snap.config.syncScopes.vault);
    setScopeSecrets(snap.config.syncScopes.encryptedSecrets);
    setScopeKb(snap.config.syncScopes.kbSources);
  }, []);

  const loadStatus = useCallback(
    async (hydrate = false) => {
      try {
        const snap = await fetchFeishuSyncStatus();
        setStatus(snap);
        onStatusChange?.(snap);
        if (hydrate) {
          hydrateDrafts(snap);
        }
      } catch (err) {
        setFeedback({
          kind: 'error',
          text: err instanceof Error ? err.message : String(err)
        });
      } finally {
        setLoading(false);
      }
    },
    [hydrateDrafts, onStatusChange]
  );

  useEffect(() => {
    void loadStatus(true);
  }, [loadStatus]);

  useEffect(() => {
    if (syncTick > 0) {
      void loadStatus(false);
    }
  }, [syncTick, loadStatus]);

  // Live countdown ticker every 30s so remaining token TTL stays fresh
  useEffect(() => {
    const timer = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Listen for OAuth popup completion
  useEffect(() => {
    const onMessage = (evt: MessageEvent) => {
      if (evt.origin !== window.location.origin) return;
      const data = evt.data as { type?: string; ok?: boolean; message?: string } | null;
      if (data?.type !== 'czero-feishu-oauth-done') return;
      setFeedback({
        kind: data.ok ? 'ok' : 'error',
        text: data.message || (data.ok ? '飞书授权成功！' : '飞书授权失败。')
      });
      void loadStatus(true);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [loadStatus]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('save-config');
    setFeedback(null);
    try {
      const snap = await updateFeishuSyncConfig({
        appId: appId.trim(),
        ...(appSecret.trim() ? { appSecret: appSecret.trim() } : {}),
        folderName: folderName.trim() || 'C-Zero LifeOS 工作台',
        planQuotaGb,
        autoSync,
        autoSyncDebounceMs: Math.min(60, Math.max(1, debounceSec)) * 1000,
        autoRefreshToken,
        syncScopes: {
          core: scopeCore,
          chatSessions: scopeChat,
          vault: scopeVault,
          encryptedSecrets: scopeSecrets,
          kbSources: scopeKb
        }
      });
      setStatus(snap);
      hydrateDrafts(snap);
      onStatusChange?.(snap);
      setFeedback({
        kind: 'ok',
        text: '飞书同步配置已保存（App Secret 已隔离存入 my-space/.secrets/feishu-sync.json）。'
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleAutoRefresh = async (checked: boolean) => {
    setAutoRefreshToken(checked);
    setBusyAction('toggle-auto-refresh');
    try {
      const snap = await updateFeishuSyncConfig({ autoRefreshToken: checked });
      setStatus(snap);
      onStatusChange?.(snap);
      setFeedback({
        kind: 'ok',
        text: checked
          ? '已开启 Token 过期前自动续期与后台保活。'
          : '已关闭自动续期（你仍可随时点击「手动刷新 Token」）。'
      });
    } catch (err) {
      setAutoRefreshToken(!checked);
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartOAuth = async () => {
    setBusyAction('oauth');
    setFeedback(null);
    try {
      // Save unsaved App ID / App Secret first if the user just typed them
      if (
        appId.trim() &&
        (appId.trim() !== status?.config.appId || appSecret.trim().length > 0)
      ) {
        const saved = await updateFeishuSyncConfig({
          appId: appId.trim(),
          ...(appSecret.trim() ? { appSecret: appSecret.trim() } : {})
        });
        setStatus(saved);
        setAppSecret('');
        onStatusChange?.(saved);
      }
      const started = await startFeishuOAuth();
      const popup = window.open(
        started.authorizeUrl,
        'czero-feishu-oauth',
        'width=560,height=720,noopener=no'
      );
      if (!popup) {
        window.location.href = started.authorizeUrl;
      } else {
        setFeedback({
          kind: 'ok',
          text: '已打开飞书授权页面，请在弹窗中扫码或确认登录，授权后将自动回传令牌。'
        });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshToken = async () => {
    setBusyAction('refresh-token');
    setFeedback(null);
    try {
      const res = await refreshFeishuTokenNow();
      setStatus(res.snapshot);
      onStatusChange?.(res.snapshot);
      setFeedback({ kind: 'ok', text: res.summary });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err)
      });
      await loadStatus(false);
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async () => {
    setBusyAction('disconnect');
    setFeedback(null);
    try {
      const snap = await disconnectFeishuSync();
      setStatus(snap);
      onStatusChange?.(snap);
      setFeedback({ kind: 'warn', text: '已断开飞书云空间授权，本机和云端已有数据保持不变。' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshStorage = async () => {
    setBusyAction('storage');
    setFeedback(null);
    try {
      const res = await refreshFeishuStorage();
      setStatus(res.snapshot);
      onStatusChange?.(res.snapshot);
      setFeedback({ kind: 'ok', text: res.summary });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSyncAction = async (
    kind: 'sync' | 'push' | 'pull' | 'force-push' | 'force-pull' | 'merge-pull'
  ) => {
    setBusyAction(kind);
    setFeedback(null);
    const pwd = masterPassword.trim() || undefined;
    try {
      let res;
      if (kind === 'sync') {
        res = await triggerFeishuSyncAlign({ masterPassword: pwd });
      } else if (kind === 'push') {
        res = await triggerFeishuPush({ force: false, masterPassword: pwd });
      } else if (kind === 'force-push') {
        res = await triggerFeishuPush({ force: true, masterPassword: pwd });
      } else if (kind === 'pull') {
        res = await triggerFeishuPull({ force: false, masterPassword: pwd });
      } else if (kind === 'force-pull') {
        res = await triggerFeishuPull({
          force: true,
          masterPassword: pwd,
          resolveVaultConflict: 'remote'
        });
      } else {
        res = await triggerFeishuPull({
          force: true,
          masterPassword: pwd,
          resolveVaultConflict: 'merge'
        });
      }
      setStatus(res.snapshot);
      onStatusChange?.(res.snapshot);
      if (res.ok) {
        setFeedback({ kind: 'ok', text: res.summary });
        if (kind !== 'push' && kind !== 'force-push') {
          onWorkbenchMutated?.();
        }
      } else {
        setFeedback({ kind: 'warn', text: res.summary });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err)
      });
      await loadStatus(false);
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplyPendingSecrets = async () => {
    setBusyAction('apply-secrets');
    setFeedback(null);
    try {
      const res = await applyPendingFeishuSecrets(masterPassword.trim() || undefined);
      setStatus(res.snapshot);
      onStatusChange?.(res.snapshot);
      setMasterPassword('');
      setFeedback({ kind: 'ok', text: res.summary });
      onWorkbenchMutated?.();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyRedirectUri = async () => {
    if (!status?.redirectUri) return;
    await copyTextToClipboard(status.redirectUri);
    setCopiedUri(true);
    window.setTimeout(() => setCopiedUri(false), 1800);
  };

  if (loading && !status) {
    return (
      <section
        id="feishu-sync"
        className="cz-v2-panel cz-panel-span-2 cz-feishu-sync-panel"
        aria-label="飞书云空间同步"
      >
        <div className="cz-muted-text">正在加载飞书云空间同步状态...</div>
      </section>
    );
  }

  if (!status || !status.token || !status.config || !status.sync || !status.storage) {
    return null;
  }

  const tokenMeta = TOKEN_STATE_META[status.token.state];
  const liveAccessRemSec = status.token.accessTokenExpiresAt
    ? Math.floor((Date.parse(status.token.accessTokenExpiresAt) - nowTick) / 1000)
    : status.token.accessTokenRemainingSeconds;
  const liveRefreshRemSec = status.token.refreshTokenExpiresAt
    ? Math.floor((Date.parse(status.token.refreshTokenExpiresAt) - nowTick) / 1000)
    : status.token.refreshTokenRemainingSeconds;

  const usedBytes = status.storage.syncedBytes;
  const quotaBytes = Math.max(1, status.storage.planQuotaBytes);
  const usedRatioPct = Math.min(100, (usedBytes / quotaBytes) * 100);
  const maxFileRatioPct = Math.min(
    100,
    (status.storage.maxSingleFileBytes / Math.max(1, status.storage.singleFileLimitBytes)) * 100
  );

  const isBusy = busyAction !== null || status.inFlight;

  return (
    <section
      id="feishu-sync"
      className="cz-v2-panel cz-panel-span-2 cz-feishu-sync-panel"
      aria-label="飞书云空间同步"
    >
      {/* Header */}
      <div className="cz-v2-panel-head">
        <div>
          <h3 className="cz-v2-panel-title cz-panel-title-inline">
            <Cloud size={18} aria-hidden="true" />
            <span>飞书云空间自动同步</span>
          </h3>
          <p className="cz-muted-text">
            以飞书个人云空间为唯一真源，支持核心配置、端到端密文密钥库（.vault）、主密码加密数据源密钥（.secrets）与知识库按月压缩分包同步。
          </p>
        </div>
        <div className="cz-feishu-head-badges">
          {status.oauthUser?.name && (
            <span className="cz-badge">飞书账号：{status.oauthUser.name}</span>
          )}
          <span className={`cz-badge cz-sync-pill is-${tokenMeta.tone}`}>
            {tokenMeta.label}
          </span>
          {status.sync.isDirty && (
            <span className="cz-badge cz-sync-pill is-warn">本机有待推送改动</span>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`cz-wizard-result-banner ${
            feedback.kind === 'ok'
              ? 'is-ok'
              : feedback.kind === 'warn'
                ? 'is-warn'
                : 'is-error'
          }`}
          role="status"
        >
          <p>{feedback.text}</p>
        </div>
      )}

      {/* 409 Conflict Banner */}
      {status.sync.conflict && (
        <div className="cz-sync-conflict-box" role="alert">
          <div className="cz-sync-conflict-head">
            <AlertTriangle size={17} aria-hidden="true" />
            <strong>检测到云端版本冲突（409 安全保护）</strong>
          </div>
          <p>{status.sync.conflict.message}</p>
          <div className="cz-sync-conflict-meta cz-mono-num">
            <span>本机基准：{status.sync.conflict.localSavedAt ? formatRelativeTime(status.sync.conflict.localSavedAt) : '首次同步'}</span>
            <span>云端最新：{status.sync.conflict.remoteSavedAt ? formatRelativeTime(status.sync.conflict.remoteSavedAt) : '未知'}</span>
          </div>
          <div className="cz-sync-conflict-actions">
            <button
              type="button"
              className="cz-btn cz-btn-compact is-primary"
              disabled={isBusy}
              onClick={() => void handleSyncAction('merge-pull')}
            >
              合并密文并拉取云端
            </button>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              disabled={isBusy}
              onClick={() => void handleSyncAction('force-pull')}
            >
              以云端覆盖本机
            </button>
            <button
              type="button"
              className="cz-btn cz-btn-compact cz-btn-danger"
              disabled={isBusy}
              onClick={() => void handleSyncAction('force-push')}
            >
              以本机强制覆盖云端
            </button>
          </div>
        </div>
      )}

      {/* Pending Encrypted Secrets Banner */}
      {status.sync.pendingEncryptedSecretsApply && (
        <div className="cz-sync-secrets-unlock-box" role="status">
          <div className="cz-sync-conflict-head">
            <Lock size={16} aria-hidden="true" />
            <strong>云端加密数据源密钥已拉取，等待主密码解锁还原</strong>
          </div>
          <p className="cz-muted-text">
            你在云端同步了加密的连接器密钥（.secrets，已自动排除飞书同步 Token 自身）。请先在「密钥库」解锁，或在下方输入主密码后点击还原。
          </p>
          <div className="cz-sync-inline-pwd-row">
            <input
              type="password"
              className="cz-input cz-input-compact"
              placeholder={vaultUnlocked ? '密钥库已解锁，可直接点击还原' : '输入主密码解密还原 .secrets'}
              value={masterPassword}
              onChange={(e) => setMasterPassword(e.target.value)}
            />
            <button
              type="button"
              className="cz-btn cz-btn-compact is-primary"
              disabled={isBusy || (!vaultUnlocked && !masterPassword.trim())}
              onClick={() => void handleApplyPendingSecrets()}
            >
              {busyAction === 'apply-secrets' ? '解密还原中...' : '解密并还原数据源密钥'}
            </button>
          </div>
        </div>
      )}

      {/* Primary Action Strip */}
      <div className="cz-sync-hero-bar">
        <div className="cz-sync-hero-summary">
          <strong>
            {status.authorized
              ? status.sync.lastSyncAt
                ? `上次同步：${formatRelativeTime(status.sync.lastSyncAt)}`
                : '已完成飞书授权，尚未执行首次同步'
              : '尚未授权飞书云空间'}
          </strong>
          <span className="cz-muted-text">
            {status.sync.lastSummary ||
              (status.authorized
                ? '点击「立即智能同步」将先推送本地未同步改动，再对齐云端最新快照。'
                : '填写下方自建应用 App ID / App Secret 后点击「一键授权飞书」即可打通。')}
          </span>
        </div>
        <div className="cz-sync-hero-actions">
          {status.authorized ? (
            <>
              <button
                type="button"
                className="cz-btn is-primary cz-btn-compact"
                disabled={isBusy}
                onClick={() => void handleSyncAction('sync')}
              >
                <RefreshCw
                  size={14}
                  className={busyAction === 'sync' ? 'cz-spin' : undefined}
                  aria-hidden="true"
                />
                <span>{busyAction === 'sync' ? '同步中...' : '立即智能同步'}</span>
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={isBusy}
                onClick={() => void handleSyncAction('push')}
              >
                <CloudUpload size={14} aria-hidden="true" />
                <span>{busyAction === 'push' ? '推送中...' : '推送到云端'}</span>
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={isBusy}
                onClick={() => void handleSyncAction('pull')}
              >
                <CloudDownload size={14} aria-hidden="true" />
                <span>{busyAction === 'pull' ? '拉取中...' : '从云端拉取'}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="cz-btn is-primary cz-btn-compact"
              disabled={isBusy}
              onClick={() => void handleStartOAuth()}
            >
              <KeyRound size={14} aria-hidden="true" />
              <span>{busyAction === 'oauth' ? '跳转授权中...' : '一键授权飞书云空间'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Two-Column Core Cards: Token Monitor & Cloud Storage */}
      <div className="cz-sync-two-col">
        {/* Card 1: Token Lifecycle & Auto-Refresh */}
        <div className="cz-sync-subcard" aria-label="飞书令牌与自动续期">
          <div className="cz-sync-subcard-head">
            <div className="cz-section-mini-label cz-panel-title-inline">
              <KeyRound size={14} aria-hidden="true" />
              <span>同步 Token 与自动续期</span>
            </div>
            <span className={`cz-badge cz-sync-pill is-${tokenMeta.tone}`}>
              {tokenMeta.label}
            </span>
          </div>

          <div className="cz-sync-token-grid">
            <div className="cz-sync-kv">
              <span className="cz-sync-kv-label">访问令牌（Access Token）</span>
              <code className="cz-sync-kv-code">
                {status.token.accessTokenPreview ?? '未获取'}
              </code>
              <span className="cz-muted-text cz-mono-num">
                {status.token.accessTokenExpiresAt
                  ? `剩余 ${formatCountdownSeconds(liveAccessRemSec)}`
                  : '有效期 2 小时（自动续期）'}
              </span>
            </div>

            <div className="cz-sync-kv">
              <span className="cz-sync-kv-label">刷新令牌（Refresh Token）</span>
              <code className="cz-sync-kv-code">
                {status.token.refreshTokenPreview ?? '未获取'}
              </code>
              <span className="cz-muted-text cz-mono-num">
                {status.token.refreshTokenExpiresAt
                  ? `滑动窗口剩余 ${formatCountdownSeconds(liveRefreshRemSec)}`
                  : '需开通 offline_access 权限'}
              </span>
            </div>

            <div className="cz-sync-kv">
              <span className="cz-sync-kv-label">上次刷新记录</span>
              <strong>
                {status.token.lastRefreshedAt
                  ? formatRelativeTime(status.token.lastRefreshedAt)
                  : '暂无'}
              </strong>
              <span className="cz-muted-text">
                {status.token.lastRefreshSource
                  ? `${REFRESH_SOURCE_LABEL[status.token.lastRefreshSource] ?? status.token.lastRefreshSource} · 累计 ${status.token.refreshCount} 次`
                  : '尚未刷新'}
              </span>
            </div>

            <div className="cz-sync-kv">
              <span className="cz-sync-kv-label">365 天授权上限提醒</span>
              <strong className="cz-mono-num">
                {status.token.reauthRemainingDays !== null
                  ? `剩余 ${status.token.reauthRemainingDays} 天`
                  : '—'}
              </strong>
              <span className="cz-muted-text">
                {status.token.nextAutoRefreshAt
                  ? `下次自动续期：${formatRelativeTime(status.token.nextAutoRefreshAt)}`
                  : '到期前 10 分钟自动触发'}
              </span>
            </div>
          </div>

          {status.token.lastRefreshError && (
            <div className="cz-sync-inline-error" role="alert">
              上次续期异常：{status.token.lastRefreshError}
            </div>
          )}

          <label className="cz-wiz-checkbox-row cz-sync-auto-toggle">
            <input
              type="checkbox"
              checked={autoRefreshToken}
              disabled={isBusy}
              onChange={(e) => void handleToggleAutoRefresh(e.target.checked)}
            />
            <span>Token 过期前自动续期与后台保活（请求遇 401 自动刷新重试）</span>
          </label>

          <div className="cz-sync-card-actions">
            <button
              type="button"
              className="cz-btn cz-btn-compact is-primary"
              disabled={isBusy || !status.token.hasRefreshToken}
              onClick={() => void handleRefreshToken()}
            >
              <RefreshCw
                size={13}
                className={busyAction === 'refresh-token' ? 'cz-spin' : undefined}
                aria-hidden="true"
              />
              <span>{busyAction === 'refresh-token' ? '刷新中...' : '手动刷新 Token'}</span>
            </button>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              disabled={isBusy}
              onClick={() => void handleStartOAuth()}
            >
              {status.authorized ? '重新授权飞书' : '一键授权飞书'}
            </button>
            {status.authorized && (
              <button
                type="button"
                className="cz-btn cz-btn-ghost cz-btn-compact"
                disabled={isBusy}
                onClick={() => void handleDisconnect()}
              >
                <Unlink size={13} aria-hidden="true" />
                <span>断开授权</span>
              </button>
            )}
          </div>
        </div>

        {/* Card 2: Cloud Storage Usage & Local Size Estimate */}
        <div className="cz-sync-subcard" aria-label="飞书云空间大小统计">
          <div className="cz-sync-subcard-head">
            <div className="cz-section-mini-label cz-panel-title-inline">
              <HardDrive size={14} aria-hidden="true" />
              <span>云空间占用与容量参考</span>
            </div>
            <button
              type="button"
              className="cz-btn cz-btn-ghost cz-btn-compact"
              disabled={isBusy || !status.authorized}
              onClick={() => void handleRefreshStorage()}
            >
              <RefreshCw
                size={12}
                className={busyAction === 'storage' ? 'cz-spin' : undefined}
                aria-hidden="true"
              />
              <span>刷新空间统计</span>
            </button>
          </div>

          <div className="cz-sync-storage-hero">
            <div className="cz-sync-storage-numbers">
              <strong className="cz-mono-num">{formatBytes(usedBytes)}</strong>
              <span className="cz-muted-text cz-mono-num">
                / {status.storage.planQuotaGb} GB 参考上限（{status.storage.syncedFileCount} 个云端文件）
              </span>
            </div>
            <div
              className="cz-sync-meter"
              role="progressbar"
              aria-label="工作台飞书同步目录占用比例"
              aria-valuenow={Number(usedRatioPct.toFixed(2))}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="cz-sync-meter-fill"
                style={{ width: `${usedBytes > 0 ? Math.max(2, usedRatioPct) : 0}%` }}
              />
            </div>
            <div className="cz-sync-storage-subrow cz-mono-num">
              <span>
                最大单文件：{formatBytes(status.storage.maxSingleFileBytes)} /{' '}
                {formatBytes(status.storage.singleFileLimitBytes)}
                {maxFileRatioPct >= 80 ? '（接近上限）' : ''}
              </span>
              {status.storage.measuredAt && (
                <span>统计于 {formatRelativeTime(status.storage.measuredAt)}</span>
              )}
            </div>
          </div>

          <div className="cz-sync-breakdown-grid cz-mono-num">
            <span>核心数据：{formatBytes(status.storage.breakdown.coreBytes)}</span>
            <span>密钥库密文：{formatBytes(status.storage.breakdown.vaultBytes)}</span>
            <span>加密账单：{formatBytes(status.storage.breakdown.billsBytes)}</span>
            <span>加密密钥包：{formatBytes(status.storage.breakdown.secretsBytes)}</span>
            <span>知识库分包：{formatBytes(status.storage.breakdown.kbBytes)}</span>
            <span>
              本机待同步估算：核心 {formatBytes(status.storage.localEstimate.coreBytes)} · 知识库原文{' '}
              {formatBytes(status.storage.localEstimate.kbRawBytes)}（
              {status.storage.localEstimate.kbFileCount} 篇）
            </span>
          </div>

          <div className="cz-sync-sqlite-note">
            <ShieldCheck size={13} aria-hidden="true" />
            <span>
              本机检索索引 <code>index.sqlite</code>（{formatBytes(status.storage.localEstimate.kbSqliteBytes)}）不上传云端，跨设备拉取后自动重建。
            </span>
          </div>

          <p className="cz-muted-text cz-sync-quota-note">{status.storage.quotaNote}</p>

          <div className="cz-sync-card-actions">
            {status.storage.files.length > 0 && (
              <button
                type="button"
                className="cz-btn cz-btn-ghost cz-btn-compact"
                onClick={() => setShowFilesList((v) => !v)}
              >
                {showFilesList ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                <span>
                  {showFilesList
                    ? '收起云端文件明细'
                    : `查看云端文件明细 (${status.storage.files.length})`}
                </span>
              </button>
            )}
            {status.storage.folderUrl && (
              <a
                className="cz-btn cz-btn-ghost cz-btn-compact"
                href={status.storage.folderUrl}
                target="_blank"
                rel="noreferrer"
              >
                <ExternalLink size={12} aria-hidden="true" />
                <span>打开同步目录</span>
              </a>
            )}
            <a
              className="cz-btn cz-btn-ghost cz-btn-compact"
              href="https://feishu.cn/drive/home"
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink size={12} aria-hidden="true" />
              <span>飞书云盘存储管理</span>
            </a>
          </div>

          {showFilesList && status.storage.files.length > 0 && (
            <ul className="cz-sync-file-list">
              {status.storage.files.map((file) => (
                <li key={file.token} className="cz-sync-file-row">
                  <span className="cz-sync-file-tag">
                    {FILE_CATEGORY_LABEL[file.category] ?? file.category}
                  </span>
                  <span className="cz-sync-file-name" title={file.name}>
                    {file.name}
                  </span>
                  <span className="cz-mono-num">{formatBytes(file.sizeBytes)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Configuration & Encryption Scopes Form */}
      <form className="cz-sync-config-card" onSubmit={(e) => void handleSaveConfig(e)}>
        <div className="cz-sync-subcard-head">
          <div className="cz-section-mini-label">应用凭证、加密范围与自动同步策略</div>
          <button
            type="button"
            className="cz-btn cz-btn-ghost cz-btn-compact"
            onClick={() => setShowGuide((v) => !v)}
          >
            {showGuide ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            <span>{showGuide ? '收起飞书配置指南' : '3 步配置飞书开放平台指南'}</span>
          </button>
        </div>

        {showGuide && (
          <div className="cz-sync-guide-box">
            <ol>
              <li>
                打开{' '}
                <a href="https://open.feishu.cn/app" target="_blank" rel="noreferrer">
                  飞书开放平台开发者后台
                </a>{' '}
                创建「企业自建应用」（建议用个人免费租户），复制 <code>App ID</code> 与{' '}
                <code>App Secret</code> 填入下方。
              </li>
              <li>
                在应用「安全设置 → 重定向 URL」中添加以下本机回调地址：
                <div className="cz-sync-copy-row">
                  <code>{status.redirectUri}</code>
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    onClick={() => void handleCopyRedirectUri()}
                  >
                    {copiedUri ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedUri ? '已复制' : '复制'}</span>
                  </button>
                </div>
              </li>
              <li>
                在「权限管理」中为用户身份开通：<code>drive:drive</code>（云空间文件读写）与{' '}
                <code>offline_access</code>（刷新令牌长期保活），发布版本后回到此处点击「一键授权飞书」。
              </li>
            </ol>
          </div>
        )}

        <div className="cz-sync-form-grid">
          <label className="cz-wiz-field">
            <span className="cz-wiz-label">飞书 App ID</span>
            <input
              type="text"
              className="cz-input cz-input-compact"
              placeholder="例如 cli_a1b2c3d4e5f6..."
              value={appId}
              onChange={(e) => setAppId(e.target.value)}
            />
          </label>

          <label className="cz-wiz-field">
            <span className="cz-wiz-label">
              飞书 App Secret
              {status.token.hasAppSecret && (
                <small className="cz-muted-text">（已保存 {status.token.appSecretPreview}，留空保持不变）</small>
              )}
            </span>
            <input
              type="password"
              className="cz-input cz-input-compact"
              placeholder={status.token.hasAppSecret ? '留空保持已保存的密钥' : '输入自建应用 App Secret'}
              value={appSecret}
              onChange={(e) => setAppSecret(e.target.value)}
            />
          </label>

          <label className="cz-wiz-field">
            <span className="cz-wiz-label">云空间同步文件夹名</span>
            <input
              type="text"
              className="cz-input cz-input-compact"
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
            />
          </label>

          <label className="cz-wiz-field">
            <span className="cz-wiz-label">飞书云空间套餐上限参考</span>
            <select
              className="cz-input cz-input-compact"
              value={planQuotaGb}
              onChange={(e) => setPlanQuotaGb(Number(e.target.value))}
            >
              {PLAN_QUOTA_PRESETS.map((preset) => (
                <option key={preset.gb} value={preset.gb}>
                  {preset.label} · {preset.hint}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="cz-sync-scopes-box">
          <span className="cz-wiz-label">同步通道与加密策略</span>
          <div className="cz-sync-scopes-grid">
            <label className="cz-wiz-checkbox-row">
              <input
                type="checkbox"
                checked={scopeCore}
                onChange={(e) => setScopeCore(e.target.checked)}
              />
              <span>核心配置与板块卡片数据（明文 JSON）</span>
            </label>
            <label className="cz-wiz-checkbox-row">
              <input
                type="checkbox"
                checked={scopeChat}
                onChange={(e) => setScopeChat(e.target.checked)}
              />
              <span>历史对话会话（chat-sessions.json）</span>
            </label>
            <label className="cz-wiz-checkbox-row">
              <input
                type="checkbox"
                checked={scopeVault}
                onChange={(e) => setScopeVault(e.target.checked)}
              />
              <span>密钥库与账单密文（.vault/*.enc.json 原样零知识同步）</span>
            </label>
            <label className="cz-wiz-checkbox-row">
              <input
                type="checkbox"
                checked={scopeSecrets}
                onChange={(e) => setScopeSecrets(e.target.checked)}
              />
              <span>数据源密钥加密同步（.secrets 用主密码 AES-256-GCM 加密，自动排除飞书 Token）</span>
            </label>
            <label className="cz-wiz-checkbox-row">
              <input
                type="checkbox"
                checked={scopeKb}
                onChange={(e) => setScopeKb(e.target.checked)}
              />
              <span>知识库原文按月 gzip 分包同步（排除 index.sqlite，拉取后自动重建索引）</span>
            </label>
          </div>
        </div>

        {scopeSecrets && (
          <div className="cz-sync-master-pwd-row">
            <label className="cz-wiz-field">
              <span className="cz-wiz-label">
                数据源密钥加解密主密码（仅用于本次手动推送/拉取，绝不落盘）
              </span>
              <input
                type="password"
                className="cz-input cz-input-compact"
                placeholder={
                  vaultUnlocked
                    ? '✓ 本地密钥库已解锁，同步将自动复用内存主密码，此处可留空'
                    : '未解锁密钥库时可在此临时输入主密码，用于加密推送或解密拉取 .secrets'
                }
                value={masterPassword}
                onChange={(e) => setMasterPassword(e.target.value)}
              />
            </label>
          </div>
        )}

        <div className="cz-sync-form-foot">
          <div className="cz-sync-debounce-group">
            <label className="cz-wiz-checkbox-row">
              <input
                type="checkbox"
                checked={autoSync}
                onChange={(e) => setAutoSync(e.target.checked)}
              />
              <span>数据改动后自动防抖推送</span>
            </label>
            <label className="cz-sync-inline-sec">
              <span className="cz-muted-text">防抖间隔</span>
              <input
                type="number"
                min={1}
                max={60}
                className="cz-input cz-input-compact cz-sync-sec-input"
                value={debounceSec}
                onChange={(e) => setDebounceSec(Number(e.target.value) || 4)}
              />
              <span className="cz-muted-text">秒</span>
            </label>
          </div>

          <button
            type="submit"
            className="cz-btn cz-btn-compact is-primary"
            disabled={isBusy}
          >
            {busyAction === 'save-config' ? '保存中...' : '保存飞书同步配置'}
          </button>
        </div>
      </form>
    </section>
  );
};

export interface FeishuSyncBadgeSummary {
  configured: boolean;
  authorized: boolean;
  enabled: boolean;
  inFlight: boolean;
  tokenState: FeishuSyncStatusSnapshot['token']['state'];
  syncState: FeishuSyncStatusSnapshot['sync']['state'];
  isDirty: boolean;
  hasConflict: boolean;
  syncedBytes: number;
  lastSyncAt: string | null;
}

export function resolveFeishuSyncBadgeInfo(summary: FeishuSyncBadgeSummary | null): {
  tone: 'ok' | 'warn' | 'error' | 'syncing' | 'muted';
  label: string;
  detail: string;
  icon: 'cloud' | 'off' | 'warn';
} {
  if (!summary || (!summary.configured && !summary.authorized)) {
    return {
      tone: 'muted',
      label: '飞书同步',
      detail: '点击前往设置配置飞书云空间同步',
      icon: 'off'
    };
  }
  if (summary.inFlight) {
    return {
      tone: 'syncing',
      label: '同步中',
      detail: '正在与飞书云空间交换数据',
      icon: 'cloud'
    };
  }
  if (summary.hasConflict || summary.syncState === 'conflict') {
    return {
      tone: 'error',
      label: '同步冲突',
      detail: '云端存在新版本（409），点击处理冲突',
      icon: 'warn'
    };
  }
  if (summary.tokenState === 'refresh_expired' || summary.syncState === 'token_expired') {
    return {
      tone: 'error',
      label: 'Token 过期',
      detail: '飞书刷新令牌已失效，点击重新授权',
      icon: 'warn'
    };
  }
  if (summary.syncState === 'error') {
    return {
      tone: 'error',
      label: '同步异常',
      detail: '上次飞书同步失败，点击查看详情',
      icon: 'warn'
    };
  }
  if (!summary.authorized) {
    return {
      tone: 'warn',
      label: '待授权',
      detail: '已配置飞书应用，点击完成一键授权',
      icon: 'cloud'
    };
  }
  if (
    summary.tokenState === 'expiring_soon' ||
    summary.tokenState === 'access_expired_refreshable'
  ) {
    return {
      tone: 'warn',
      label: '待续期',
      detail: '访问令牌即将过期，点击可立即刷新',
      icon: 'cloud'
    };
  }
  if (summary.isDirty) {
    return {
      tone: 'warn',
      label: '待推送',
      detail: '本机有尚未同步到飞书的改动',
      icon: 'cloud'
    };
  }
  return {
    tone: 'ok',
    label: '已同步',
    detail: `飞书云空间已同步 · 占用 ${formatBytes(summary.syncedBytes)}`,
    icon: 'cloud'
  };
}

export const FeishuSyncMiniBadge: React.FC<{
  summary: FeishuSyncBadgeSummary | null;
  compact?: boolean;
  onClick: () => void;
}> = ({ summary, compact = false, onClick }) => {
  const info = resolveFeishuSyncBadgeInfo(summary);
  const Icon =
    info.icon === 'warn' ? AlertTriangle : info.icon === 'off' ? CloudOff : Cloud;

  return (
    <button
      type="button"
      className={`cz-topbar-sync-badge is-${info.tone}${compact ? ' is-compact' : ''}`}
      onClick={onClick}
      aria-label={`飞书云空间同步：${info.label}`}
      title={info.detail}
      data-hint={`飞书云同步 · ${info.label}`}
      data-detail={info.detail}
    >
      <span className="cz-topbar-sync-dot" aria-hidden="true" />
      <Icon
        size={15}
        strokeWidth={1.9}
        className={info.tone === 'syncing' ? 'cz-spin' : undefined}
        aria-hidden="true"
      />
      {!compact && <span className="cz-topbar-sync-label">{info.label}</span>}
    </button>
  );
};
