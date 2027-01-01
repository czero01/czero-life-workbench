import {
  AgentModelPicker,
  AgentThinkingDepthPicker,
  THINKING_DEPTH_OPTIONS
} from './AgentModelPicker.js';
import { useTheme } from '../../../theme-runtime/index.js';
import type {
  CatCursorPreferences,
  CatCursorPreferencesPatch
} from '../../../schema/weather.js';
import { useMobileLayout } from '../hooks/useMobileLayout.js';
import type { HashSettingsAnchor } from '../utils/hashRoute.js';
import { CatCursorSettingsSection } from './cat-cursor/CatCursorSettingsSection.js';
import { FeishuSyncPanel } from './FeishuSyncPanel.js';
import { NotificationsSettingsPanel } from './NotificationsSettingsPanel.js';
import type { FeishuSyncStatusSnapshot } from '../hooks/useFeishuSyncApi.js';
import { UpdaterSettingsPanel } from './UpdaterSettingsPanel.js';
import {
  fetchVaultLanPolicy,
  updateVaultLanPolicy,
  type VaultLanPolicyResponse
} from '../hooks/useVaultApi.js';
import {
  Activity, ArrowUpRight, Bell, Bot, Check, ChevronDown, Cloud, Link2, Monitor, Moon,
  Palette, Puzzle, RefreshCw, RotateCcw, ShieldCheck, Sparkles, Sun, Wifi, WifiOff,
  type LucideIcon
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  copyTextToClipboard,
  fetchAgentsStatus,
  fetchDoctorReport,
  fetchLocalClis,
  fetchMcpConfigs,
  linkLocalAgent,
  resetSpace,
  saveLayoutPatchFallback,
  updateAgentPreferences
} from '../hooks/useV2Api.js';
import type {
  AgentsStatusResponse,
  CliAdapterId,
  CliDetectionReport,
  DetectedAgentInfo,
  DoctorCheckStatus,
  DoctorReport,
  GeneratedMcpConfig,
  LinkAgentResponse,
  LocalAgentId,
  SingleMcpClient,
  ThinkingDepth
} from '../types/v2.js';

export interface AutopilotMcpHubProps {
  sseTick?: number;
  syncTick?: number;
  settingsAnchor?: HashSettingsAnchor | null;
  onSelectSection?: (anchor: HashSettingsAnchor | null) => void;
  liveConnected?: boolean;
  vaultTick?: number;
  agentTick?: number;
  updaterTick?: number;
  notificationTick?: number;
  vaultUnlocked?: boolean;
  vaultPluginEnabled?: boolean;
  onFeishuSyncStatusChange?: (snapshot: FeishuSyncStatusSnapshot) => void;
  onOpenChatWithAdapter?: (adapterId: CliAdapterId) => void;
  onWorkbenchMutated?: () => void;
  themes?: Array<{ id: string; name: string; description?: string; supportsDark?: boolean }>;
  activeTheme?: string;
  colorMode?: 'light' | 'dark' | 'system';
  onChangeTheme?: (patch: {
    activeTheme?: string;
    colorMode?: 'light' | 'dark' | 'system';
  }) => Promise<void>;
  catCursor?: CatCursorPreferences;
  catCursorSaving?: boolean;
  onChangeCatCursor?: (patch: CatCursorPreferencesPatch) => Promise<void>;
  onResetSpace?: (opts?: {
    mode?: 'clean-start' | 'clear-kb';
    clearKb?: boolean;
    clearChatSessions?: boolean;
    nickname?: string;
  }) => Promise<{ ok: boolean; backupDir?: string } | void>;
  onOpenConnectors?: (connectorId?: string) => void;
  onOpenZeroBarrierOnboarding?: (step?: 1 | 2 | 3) => void;
}

const COLOR_MODE_OPTIONS: Array<{ id: 'light' | 'dark' | 'system'; label: string; icon: LucideIcon }> = [
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'dark', label: '深色', icon: Moon },
  { id: 'system', label: '跟随系统', icon: Monitor }
];

const DOCTOR_STATUS_LABEL: Record<DoctorCheckStatus, string> = {
  pass: '通过',
  warn: '提示',
  fail: '异常'
};

const OVERALL_STATUS_META: Record<
  DoctorReport['overallStatus'],
  { label: string; className: string }
> = {
  healthy: { label: '运行正常', className: 'is-ok' },
  warning: { label: '有优化建议', className: 'is-warn' },
  error: { label: '存在待修复项', className: 'is-error' }
};

const SETTINGS_SECTIONS = [
  { id: null, label: '通用', icon: Palette },
  { id: 'notifications', label: '通知', icon: Bell },
  { id: 'feishu-sync', label: '同步与访问', icon: Cloud },
  { id: 'settings/agents', label: 'AI 与 MCP', icon: Bot },
  { id: 'settings/system', label: '系统与数据', icon: Activity }
] as const;

const SETUP_ACTIONS = [
  { step: 2, title: '接入知识库', detail: '通过 AI 对话添加数据源', icon: Sparkles },
  { step: 3, title: '定制工作台', detail: '按兴趣创建专属板块', icon: Puzzle },
  { step: 1, title: '关联 AI 助手', detail: '连接本机的 Agent', icon: Link2 }
] as const;

export const AutopilotMcpHub: React.FC<AutopilotMcpHubProps> = ({
  syncTick = 0,
  settingsAnchor,
  onSelectSection,
  liveConnected,
  vaultTick = 0,
  agentTick = 0,
  updaterTick = 0,
  notificationTick = 0,
  vaultUnlocked = false,
  vaultPluginEnabled = true,
  onFeishuSyncStatusChange,
  onOpenChatWithAdapter,
  onWorkbenchMutated,
  themes = [],
  activeTheme,
  colorMode,
  onChangeTheme,
  catCursor,
  catCursorSaving = false,
  onChangeCatCursor,
  onResetSpace,
  onOpenZeroBarrierOnboarding
}) => {
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [cliReport, setCliReport] = useState<CliDetectionReport | null>(null);
  const [agentsStatus, setAgentsStatus] = useState<AgentsStatusResponse | null>(null);
  const [linkingAgentId, setLinkingAgentId] = useState<LocalAgentId | null>(null);
  const [agentFeedback, setAgentFeedback] = useState<{
    type: 'ok' | 'warn' | 'error';
    text: string;
    detail?: LinkAgentResponse;
  } | null>(null);
  const [mcpConfigs, setMcpConfigs] = useState<GeneratedMcpConfig | null>(null);
  const [activeMcpClient, setActiveMcpClient] = useState<SingleMcpClient>('codex');
  const [vaultLanPolicy, setVaultLanPolicy] = useState<VaultLanPolicyResponse | null>(null);
  const [togglingVaultLan, setTogglingVaultLan] = useState(false);
  const [vaultLanFeedback, setVaultLanFeedback] = useState<{
    type: 'ok' | 'error';
    text: string;
  } | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [localSection, setLocalSection] = useState<HashSettingsAnchor | null>(null);
  const section = settingsAnchor === undefined ? localSection : settingsAnchor;

  const [selectedThemeId, setSelectedThemeId] = useState(activeTheme ?? '');
  const [selectedColorMode, setSelectedColorMode] = useState<'light' | 'dark' | 'system'>(
    colorMode ?? 'light'
  );
  const { resolvedColorMode } = useTheme();
  const [themeFeedback, setThemeFeedback] = useState<{
    type: 'ok' | 'error';
    text: string;
  } | null>(null);

  // Workspace clean-start reset state (two-step inline confirmation)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetClearKb, setResetClearKb] = useState(true);
  const [resetClearChats, setResetClearChats] = useState(false);
  const [resetNickname, setResetNickname] = useState('');
  const [resettingSpace, setResettingSpace] = useState(false);
  const [resetFeedback, setResetFeedback] = useState<{
    type: 'ok' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (activeTheme !== undefined) setSelectedThemeId(activeTheme);
  }, [activeTheme]);

  useEffect(() => {
    if (colorMode !== undefined) setSelectedColorMode(colorMode);
  }, [colorMode]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    const results = await Promise.allSettled([
      fetchDoctorReport(),
      fetchLocalClis(),
      fetchMcpConfigs('all'),
      fetchAgentsStatus(),
      fetchVaultLanPolicy()
    ]);

    if (results[0].status === 'fulfilled') setDoctor(results[0].value);
    if (results[1].status === 'fulfilled') setCliReport(results[1].value);
    if (results[2].status === 'fulfilled') {
      setMcpConfigs(results[2].value);
    }
    if (results[3].status === 'fulfilled') {
      setAgentsStatus(results[3].value);
    }
    if (results[4].status === 'fulfilled') {
      setVaultLanPolicy(results[4].value);
    }

    const coreResults = results.slice(0, 3);
    const firstRejected = coreResults.find((r) => r.status === 'rejected');
    if (firstRejected && firstRejected.status === 'rejected') {
      setError(
        firstRejected.reason instanceof Error
          ? firstRejected.reason.message
          : String(firstRejected.reason)
      );
    }
    setLoading(false);
  }, []);

  const handleLinkAgentFromHub = async (agent: DetectedAgentInfo) => {
    setLinkingAgentId(agent.id);
    setAgentFeedback(null);
    try {
      const res = await linkLocalAgent({
        agentId: agent.id,
        setAsDefault: agent.canDirectChat && !agentsStatus?.agentPreferences?.defaultAdapter
      });
      setAgentFeedback({
        type: res.linked ? 'ok' : res.mode === 'manual' ? 'warn' : 'error',
        text: res.message,
        detail: res
      });
      const fresh = await fetchAgentsStatus().catch(() => null);
      if (fresh) setAgentsStatus(fresh);
      if (res.linked) onWorkbenchMutated?.();
    } catch (err) {
      setAgentFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '关联失败'
      });
    } finally {
      setLinkingAgentId(null);
    }
  };

  const handleChangeAgentModelFromHub = async (agentId: LocalAgentId, model: string) => {
    setAgentFeedback(null);
    try {
      const res = await updateAgentPreferences({
        defaultModels: { [agentId]: model.trim() || null }
      });
      setAgentsStatus((prev) =>
        prev ? { ...prev, agentPreferences: res.agentPreferences } : prev
      );
      setAgentFeedback({
        type: 'ok',
        text: model.trim()
          ? `已保存 ${agentId} 默认模型：${model.trim()}`
          : `已恢复 ${agentId} 默认模型`
      });
      onWorkbenchMutated?.();
    } catch (err) {
      setAgentFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存默认模型失败'
      });
    }
  };

  const handleChangeAgentThinkingDepthFromHub = async (
    agentId: LocalAgentId,
    depth: ThinkingDepth
  ) => {
    setAgentFeedback(null);
    try {
      const res = await updateAgentPreferences({
        thinkingDepthByAgent: { [agentId]: depth === 'auto' ? null : depth }
      });
      setAgentsStatus((prev) =>
        prev ? { ...prev, agentPreferences: res.agentPreferences } : prev
      );
      const label =
        THINKING_DEPTH_OPTIONS.find((opt) => opt.id === depth)?.label ?? depth;
      setAgentFeedback({
        type: 'ok',
        text:
          depth === 'auto'
            ? `已恢复 ${agentId} 默认思考深度`
            : `已保存 ${agentId} 思考深度：${label}`
      });
      onWorkbenchMutated?.();
    } catch (err) {
      setAgentFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存思考深度失败'
      });
    }
  };

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (vaultTick === 0) return;
    void fetchVaultLanPolicy()
      .then((policy) => setVaultLanPolicy(policy))
      .catch(() => undefined);
  }, [vaultTick]);

  useEffect(() => {
    if (agentTick === 0) return;
    void fetchAgentsStatus()
      .then((next) => setAgentsStatus(next))
      .catch(() => undefined);
  }, [agentTick]);

  const handleToggleVaultLanPolicy = async () => {
    if (!vaultLanPolicy || togglingVaultLan || !vaultLanPolicy.isLoopback) return;
    const nextAllowed = !vaultLanPolicy.allowLanAccess;
    setTogglingVaultLan(true);
    setVaultLanFeedback(null);
    try {
      const updated = await updateVaultLanPolicy(nextAllowed);
      setVaultLanPolicy(updated);
      setVaultLanFeedback({
        type: 'ok',
        text: updated.allowLanAccess
          ? '已开启局域网密钥库访问：同一私密 Wi-Fi 下的手机现可访问和同步密钥库。'
          : '已关闭局域网密钥库访问：手机端已断开密钥库会话，现仅限本机访问。'
      });
    } catch (err) {
      setVaultLanFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '更新局域网密钥库权限失败'
      });
    } finally {
      setTogglingVaultLan(false);
    }
  };

  const handleApplyThemePatch = async (patch: {
    activeTheme?: string;
    colorMode?: 'light' | 'dark' | 'system';
  }) => {
    setThemeFeedback(null);
    try {
      if (onChangeTheme) {
        await onChangeTheme(patch);
      } else {
        await saveLayoutPatchFallback(patch);
        onWorkbenchMutated?.();
      }
      if (patch.activeTheme !== undefined) setSelectedThemeId(patch.activeTheme);
      if (patch.colorMode !== undefined) setSelectedColorMode(patch.colorMode);
      setThemeFeedback({ type: 'ok', text: '✓ 外观设置已保存' });
    } catch (err) {
      setThemeFeedback({ type: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleConfirmResetSpace = async () => {
    setResettingSpace(true);
    setResetFeedback(null);
    const opts = {
      mode: 'clean-start' as const,
      clearKb: resetClearKb,
      clearChatSessions: resetClearChats,
      ...(resetNickname.trim() ? { nickname: resetNickname.trim() } : {})
    };
    try {
      const res = onResetSpace ? await onResetSpace(opts) : await resetSpace(opts);
      const backupDir = res && typeof res === 'object' ? res.backupDir : undefined;
      setResetConfirmOpen(false);
      setResetFeedback({
        type: 'ok',
        text: backupDir
          ? `✓ 已清空示例数据并从零开始（已自动备份至 ${backupDir}）`
          : '✓ 已清空示例数据并自动完成备份，工作台已焕然一新。'
      });
      onWorkbenchMutated?.();
    } catch (err) {
      setResetFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setResettingSpace(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    }
  };

  const mobile = useMobileLayout();
  const AgentCard = mobile ? 'details' : 'div';
  const AgentHeading = mobile ? 'summary' : 'div';
  const selectedTheme = themes.find((theme) => theme.id === selectedThemeId) ?? themes[0];
  const showThemePicker = themes.some((theme) => theme.id !== selectedThemeId);
  const selectedMcpCard =
    mcpConfigs?.clients.find((c) => c.id === activeMcpClient) ??
    mcpConfigs?.clients[0] ??
    null;

  return (
    <main className="cz-main cz-v2-cabin cz-settings" aria-label="工作台设置">
      <header className="settings-header">
        <h2 className="cz-cabin-page-title">工作台设置</h2>
        <button type="button" className="cz-btn" disabled={loading} onClick={() => {
          (onSelectSection ?? setLocalSection)('settings/system');
          void loadAll();
        }}>
          <RefreshCw className={loading ? 'cz-spin' : undefined} size={15} aria-hidden="true" />
          {loading ? '检查中' : '重新体检'}
        </button>
      </header>
      <nav className="settings-nav" aria-label="设置分类">
        {SETTINGS_SECTIONS.map(({ id, label, icon: Icon }) => (
          <button
            type="button"
            key={label}
            aria-current={section === id ? 'page' : undefined}
            onClick={() => (onSelectSection ?? setLocalSection)(id)}
          >
            <Icon size={17} aria-hidden="true" />{label}
          </button>
        ))}
      </nav>

      {error && (
        <div className="cz-card-error" role="alert">
          {error}
        </div>
      )}

      {loading && !doctor && !mcpConfigs ? (
        <div className="cz-connectors-grid">
          <div className="cz-skeleton-card" />
          <div className="cz-skeleton-card" />
        </div>
      ) : (
        <div className="settings-pages">
          {/* Preserve drafts and running connection checks when switching sections. */}
          <div className="settings-page" hidden={section !== null}>
            {(selectedTheme || onChangeTheme) && (
              <section className="cz-v2-panel" aria-label="主题与明暗模式">
                <div className="cz-settings-appearance">
                  <div>
                    <h3 className="cz-v2-panel-title">
                      <Palette size={18} aria-hidden="true" />
                      主题与明暗模式
                    </h3>
                    <p className="cz-muted-text cz-settings-theme-note">
                      {selectedTheme?.name}
                      {selectedColorMode !== 'light' && selectedTheme?.supportsDark === false
                        ? ' · 当前主题仅提供浅色配色'
                        : selectedColorMode === 'system' && (
                            <>{selectedTheme && ' · '}系统当前使用{resolvedColorMode === 'dark' ? '深色' : '浅色'}模式</>
                          )}
                    </p>
                  </div>
                  <div className="cz-color-mode-row" role="radiogroup" aria-label="选择明暗模式">
                    {COLOR_MODE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={selectedColorMode === opt.id}
                        className={`settings-mode${
                          selectedColorMode === opt.id ? ' is-active' : ''
                        }`}
                        onClick={() => void handleApplyThemePatch({ colorMode: opt.id })}
                      >
                        <span className="settings-preview" data-mode={opt.id} aria-hidden="true">
                          <i /><i /><i />
                        </span>
                        <span className="settings-mode-label">
                          <opt.icon size={16} aria-hidden="true" />{opt.label}
                          <span>{selectedColorMode === opt.id && <Check size={13} strokeWidth={3} aria-hidden="true" />}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {showThemePicker && (
                  <div className="cz-theme-option-grid" role="radiogroup" aria-label="选择工作台主题">
                    {themes.map((t) => {
                      const isSelected = selectedThemeId === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          className={`cz-theme-option-card${isSelected ? ' is-active' : ''}`}
                          onClick={() => void handleApplyThemePatch({ activeTheme: t.id })}
                        >
                          <strong>{t.name}</strong>
                          {t.description && (
                            <span className="cz-muted-text">{t.description}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
                {themeFeedback && (
                  <span className={`cz-settings-inline-feedback is-${themeFeedback.type}`} role="status">
                    {themeFeedback.text}
                  </span>
                )}
              </section>
            )}

            {catCursor && onChangeCatCursor && (
              <section className="cz-v2-panel" aria-label="桌面猫鼠标">
                <CatCursorSettingsSection
                  preferences={catCursor}
                  saving={catCursorSaving}
                  onChange={onChangeCatCursor}
                />
              </section>
            )}

            {onOpenZeroBarrierOnboarding && (
              <section className="cz-v2-panel settings-shortcuts" aria-label="快速设置">
                <h3 className="cz-v2-panel-title">快速设置</h3>
                <div>
                  {SETUP_ACTIONS.map(({ step, title, detail, icon: Icon }) => (
                    <button type="button" key={step} onClick={() => onOpenZeroBarrierOnboarding(step)}>
                      <Icon size={19} aria-hidden="true" />
                      <span><strong>{title}</strong><small>{detail}</small></span>
                      <ArrowUpRight size={16} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>

          <div className="settings-page" hidden={section !== 'feishu-sync'}>
            <FeishuSyncPanel
              syncTick={syncTick}
              vaultUnlocked={vaultUnlocked}
              onStatusChange={onFeishuSyncStatusChange}
              onWorkbenchMutated={onWorkbenchMutated}
            />
            {vaultPluginEnabled && vaultLanPolicy && (
              <section className="cz-v2-panel" aria-label="局域网访问与实时同步">
                <div className="cz-v2-panel-head">
                  <div>
                    <h3 className="cz-v2-panel-title cz-panel-title-inline">
                      {vaultLanPolicy.allowLanAccess ? (
                        <Wifi size={18} aria-hidden="true" />
                      ) : (
                        <WifiOff size={18} aria-hidden="true" />
                      )}
                      <span>局域网多端同步与加密空间权限</span>
                    </h3>
                    <p className="cz-muted-text">
                      同一私有 Wi-Fi 下的手机浏览器与本机共用同一份工作台数据，修改后自动实时同步（仅私有内网网段可访问，已拦截公网与跨站请求）。
                    </p>
                  </div>
                  <div className="cz-cabin-head-actions">
                    {vaultLanPolicy.isLoopback ? (
                      <button
                        type="button"
                        className={`cz-btn cz-btn-compact${
                          vaultLanPolicy.allowLanAccess ? ' cz-vault-lan-toggle-btn is-lan-on' : ''
                        }`}
                        disabled={togglingVaultLan}
                        onClick={() => void handleToggleVaultLanPolicy()}
                      >
                        {vaultLanPolicy.allowLanAccess ? (
                          <Wifi size={14} aria-hidden="true" />
                        ) : (
                          <WifiOff size={14} aria-hidden="true" />
                        )}
                        <span>
                          {togglingVaultLan
                            ? '切换中...'
                            : vaultLanPolicy.allowLanAccess
                              ? '局域网访问密钥库/记账本：已开启'
                              : '局域网访问密钥库/记账本：已关闭'}
                        </span>
                      </button>
                    ) : (
                      <span className="cz-badge">
                        {vaultLanPolicy.allowLanAccess
                          ? '局域网加密访问：已开启（需在电脑端切换）'
                          : '局域网加密访问：已关闭（需在电脑端开启）'}
                      </span>
                    )}
                  </div>
                </div>
                {vaultLanPolicy.allowLanAccess && (
                  <p className="cz-muted-text" style={{ marginTop: 8 }}>
                    提示：局域网通过明文 HTTP 通信，仅建议在家庭等可信私密 Wi-Fi 下开启密钥库与记账本的局域网访问；外出连接公共 Wi-Fi 时建议在电脑端关闭此开关。
                  </p>
                )}
                {vaultLanFeedback && (
                  <div
                    className={`cz-settings-inline-feedback ${
                      vaultLanFeedback.type === 'ok' ? 'is-ok' : 'is-error'
                    }`}
                    style={{ marginTop: 8, display: 'block' }}
                    role="status"
                  >
                    {vaultLanFeedback.text}
                  </div>
                )}
              </section>
            )}
          </div>

          <div className="settings-page" hidden={section !== 'notifications'}>
            <section className="cz-v2-panel settings-notifications" aria-label="多端消息通知">
              <NotificationsSettingsPanel
                notificationTick={notificationTick}
                syncTick={syncTick}
                liveConnected={liveConnected}
              />
            </section>
          </div>

          <div className="settings-page" hidden={section !== 'settings/system'}>
            <section className="cz-v2-panel" aria-label="运行环境">
              <div className="cz-v2-panel-head">
                <div>
                  <h3 className="cz-v2-panel-title"><Activity size={18} aria-hidden="true" />运行环境</h3>
                </div>
                {doctor && (
                  <span
                    className={`cz-status-pill ${OVERALL_STATUS_META[doctor.overallStatus].className}`}
                  >
                    <span className="cz-status-dot" aria-hidden="true" />
                    {OVERALL_STATUS_META[doctor.overallStatus].label}
                  </span>
                )}
              </div>

              {doctor ? (
                <>
                  <div className="cz-doctor-summary-strip cz-mono-num">
                    <span>Node {doctor.nodeVersion}</span>
                    <span>·</span>
                    <span>通过 {doctor.summary.pass}</span>
                    <span>提示 {doctor.summary.warn}</span>
                    <span>异常 {doctor.summary.fail}</span>
                  </div>

                  <ul className="cz-doctor-list">
                    {[...doctor.checks].sort((a, b) => Number(a.status === 'pass') - Number(b.status === 'pass')).map((item) => (
                      <li
                        key={item.id}
                        className={`cz-doctor-item is-${item.status}`}
                      >
                        <div className="cz-doctor-item-head">
                          <strong>{item.title}</strong>
                          <span
                            className={`cz-status-pill ${
                              item.status === 'pass'
                                ? 'is-ok'
                                : item.status === 'warn'
                                  ? 'is-warn'
                                  : 'is-error'
                            }`}
                          >
                            {DOCTOR_STATUS_LABEL[item.status]}
                          </span>
                        </div>
                        <p className="cz-doctor-item-summary">{item.summary}</p>
                        {item.fixHint && (
                          <p className="cz-muted-text">{item.fixHint}</p>
                        )}
                        {item.fixCommand && (
                          <div className="cz-fix-cmd-row">
                            <code className="cz-fix-cmd-code">{item.fixCommand}</code>
                            <button
                              type="button"
                              className="cz-btn cz-btn-compact"
                              onClick={() =>
                                void handleCopy(`fix-${item.id}`, item.fixCommand!)
                              }
                            >
                              {copiedKey === `fix-${item.id}` ? '✓ 已复制' : '复制修复命令'}
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <div className="cz-muted-text">暂未加载体检结果。</div>
              )}
            </section>
            <UpdaterSettingsPanel
              updaterTick={updaterTick}
              onWorkbenchMutated={onWorkbenchMutated}
            />
            <section className="cz-v2-panel" aria-label="数据空间与重置">
              <div className="cz-v2-panel-head">
                <div>
                  <h3 className="cz-v2-panel-title cz-panel-title-inline">
                    <RotateCcw size={17} aria-hidden="true" />
                    <span>数据空间与重置</span>
                  </h3>
                  <p className="cz-muted-text">
                    如果你刚体验完演示内容，可以一键清空内置示例，从干净的空白工作台重新开始。
                  </p>
                </div>
              </div>

              <div className="cz-reset-safety-note">
                <ShieldCheck size={15} aria-hidden="true" />
                <span>自动备份到 my-space/.backups/，保留密钥与数据源配置</span>
              </div>

              {resetFeedback && (
                <div
                  className={`cz-wizard-result-banner ${
                    resetFeedback.type === 'ok' ? 'is-ok' : 'is-error'
                  }`}
                  role="status"
                >
                  <p>{resetFeedback.text}</p>
                </div>
              )}

              {!resetConfirmOpen ? (
                <div className="cz-reset-entry-row">
                  <button
                    type="button"
                    className="cz-btn"
                    onClick={() => {
                      setResetConfirmOpen(true);
                      setResetFeedback(null);
                    }}
                  >
                    清空示例数据 · 从零开始
                  </button>
                </div>
              ) : (
                <div className="cz-reset-confirm-box" role="group" aria-label="确认清空示例数据">
                  <strong>确认要清空示例数据并从零开始吗？</strong>
                  <p className="cz-muted-text">
                    系统会先创建安全快照备份到 <code>my-space/.backups/</code>，所有已保存的数据源凭证与 <code>.secrets/</code> 均会完整保留。
                  </p>

                  <label className="cz-wiz-field">
                    <span className="cz-wiz-label">重置后的称呼（可选）</span>
                    <input
                      type="text"
                      className="cz-input cz-input-compact"
                      placeholder="留空保持默认称呼"
                      value={resetNickname}
                      onChange={(e) => setResetNickname(e.target.value)}
                    />
                  </label>

                  <div className="cz-reset-options-row">
                    <label className="cz-wiz-checkbox-row">
                      <input
                        type="checkbox"
                        checked={resetClearKb}
                        onChange={(e) => setResetClearKb(e.target.checked)}
                      />
                      <span className="cz-wiz-checkbox-label">同时清空演示知识库文档</span>
                    </label>

                    <label className="cz-wiz-checkbox-row">
                      <input
                        type="checkbox"
                        checked={resetClearChats}
                        onChange={(e) => setResetClearChats(e.target.checked)}
                      />
                      <span className="cz-wiz-checkbox-label">同时清空历史对话会话</span>
                    </label>
                  </div>

                  <div className="cz-inline-confirm">
                    <button
                      type="button"
                      className="cz-btn cz-btn-danger"
                      disabled={resettingSpace}
                      onClick={() => void handleConfirmResetSpace()}
                    >
                      {resettingSpace ? '正在备份并重置...' : '确认清空并从零开始'}
                    </button>
                    <button
                      type="button"
                      className="cz-btn"
                      disabled={resettingSpace}
                      onClick={() => setResetConfirmOpen(false)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}
            </section>
          </div>

          <div className="settings-page" hidden={section !== 'settings/agents'}>
            <section className="cz-v2-panel" aria-label="本机 AI 引擎">
              <div className="cz-v2-panel-head">
                <div>
                  <h3 className="cz-v2-panel-title"><Bot size={18} aria-hidden="true" />本机 AI 引擎</h3>
                </div>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  {agentsStatus ? (
                    <span className="cz-badge cz-mono-num">
                      发现 {agentsStatus.availableCount} · 已关联 {agentsStatus.linkedCount}
                    </span>
                  ) : cliReport ? (
                    <span className="cz-badge cz-mono-num">
                      可用 {cliReport.availableCount} 个
                    </span>
                  ) : null}
                </div>
              </div>

              {agentFeedback && (
                <div
                  className={`cz-wizard-result-banner ${
                    agentFeedback.type === 'ok'
                      ? 'is-ok'
                      : agentFeedback.type === 'warn'
                        ? 'is-warn'
                        : 'is-error'
                  }`}
                  role="status"
                >
                  <p>{agentFeedback.text}</p>
                  {agentFeedback.detail?.configPath && (
                    <p className="cz-muted-text cz-mono-num" style={{ fontSize: '0.78rem' }}>
                      配置文件：{agentFeedback.detail.configPath}
                    </p>
                  )}
                </div>
              )}

              {agentsStatus && agentsStatus.agents.length > 0 ? (
                <div className="cz-cli-cards-list">
                  {[...agentsStatus.agents]
                    .sort((a, b) => Number(b.available) - Number(a.available))
                    .map((agent) => {
                      const savedModel =
                        agentsStatus.agentPreferences?.defaultModels?.[agent.id] ?? '';
                      const savedDepth: ThinkingDepth =
                        agentsStatus.agentPreferences?.thinkingDepthByAgent?.[agent.id] ??
                        agentsStatus.agentPreferences?.defaultThinkingDepth ??
                        'auto';
                      const isLinking = linkingAgentId === agent.id;
                      return (
                        <AgentCard
                          key={agent.id}
                          className={`cz-cli-card${agent.available ? ' is-available' : ''}`}
                        >
                          <AgentHeading className="cz-cli-card-top">
                            <div>
                              <strong>{agent.name}</strong>
                              <span className="cz-muted-text">
                                {' '}
                                · {agent.kind === 'cli' ? 'CLI' : agent.kind === 'hybrid' ? '桌面 + CLI' : '桌面 / IDE'}
                              </span>
                            </div>
                            <span
                              className={`cz-status-pill ${
                                agent.mcpLinked
                                  ? 'is-ok'
                                  : agent.available
                                    ? 'is-warn'
                                    : 'is-unconfigured'
                              }`}
                            >
                              <span className="cz-status-dot" aria-hidden="true" />
                              {agent.mcpLinked
                                ? 'MCP 已关联'
                                : agent.available
                                  ? '已就绪 · 待关联'
                                  : '未安装'}
                            </span>
                            {mobile && <ChevronDown size={16} aria-hidden="true" />}
                          </AgentHeading>

                          <div className="cz-cli-card-meta">
                            {agent.version && (
                              <span className="cz-badge cz-mono-num">{agent.version}</span>
                            )}
                            {agent.canDirectChat && (
                              <span className="cz-badge">工作台直连对话</span>
                            )}
                          </div>

                          {!agent.available && agent.installHint && (
                            <p className="cz-muted-text cz-cli-hint">{agent.installHint}</p>
                          )}

                          {agent.resolvedPath && (
                            <div className="cz-cli-path cz-mono-num">{agent.resolvedPath}</div>
                          )}

                          {agent.available && (
                            <div className="cz-agent-prefs-row">
                              <AgentModelPicker
                                agentId={agent.id}
                                value={savedModel}
                                variant="settings"
                                onChange={(value) => void handleChangeAgentModelFromHub(agent.id, value)}
                              />
                              <AgentThinkingDepthPicker
                                agentId={agent.id}
                                value={savedDepth}
                                supported={agent.supportsThinkingDepth}
                                supportedLevels={agent.supportedThinkingDepths}
                                variant="settings"
                                onChange={(depth) =>
                                  void handleChangeAgentThinkingDepthFromHub(agent.id, depth)
                                }
                              />
                            </div>
                          )}

                          <div className="cz-cli-card-foot" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className={`cz-btn cz-btn-compact${
                                agent.available && !agent.mcpLinked ? ' is-primary' : ''
                              }`}
                              disabled={isLinking}
                              onClick={() => void handleLinkAgentFromHub(agent)}
                            >
                              <Link2 size={13} aria-hidden="true" />
                              <span>
                                {isLinking
                                  ? '正在关联…'
                                  : agent.mcpLinked
                                    ? '重新同步 MCP'
                                    : agent.canAutoLinkMcp
                                      ? '一键关联 MCP'
                                      : '查看关联指引'}
                              </span>
                            </button>

                            {agent.available &&
                              agent.canDirectChat &&
                              agent.cliAdapterId &&
                              onOpenChatWithAdapter && (
                                <button
                                  type="button"
                                  className="cz-btn cz-btn-compact"
                                  onClick={() => onOpenChatWithAdapter(agent.cliAdapterId!)}
                                >
                                  <Bot size={13} aria-hidden="true" />
                                  <span>{mobile ? '开启对话' : `用 ${agent.name} 开启对话 →`}</span>
                                </button>
                              )}
                          </div>
                        </AgentCard>
                      );
                    })}
                </div>
              ) : cliReport ? (
                <div className="cz-cli-cards-list">
                  {cliReport.clis.map((cli) => (
                    <div
                      key={cli.id}
                      className={`cz-cli-card${cli.available ? ' is-available' : ''}`}
                    >
                      <div className="cz-cli-card-top">
                        <div>
                          <strong>{cli.name}</strong>
                          <span className="cz-muted-text cz-mono-num"> ({cli.binary})</span>
                        </div>
                        <span
                          className={`cz-status-pill ${
                            cli.available ? 'is-ok' : 'is-unconfigured'
                          }`}
                        >
                          <span className="cz-status-dot" aria-hidden="true" />
                          {cli.available ? '已就绪' : '未安装'}
                        </span>
                      </div>

                      {cli.available ? (
                        <div className="cz-cli-card-meta">
                          {cli.version && (
                            <span className="cz-badge cz-mono-num">{cli.version}</span>
                          )}
                          {cli.supportsMcpAutoWire && (
                            <span className="cz-badge">MCP 自动挂载</span>
                          )}
                          {cli.supportsSessionResume && (
                            <span className="cz-badge">多轮会话续接</span>
                          )}
                        </div>
                      ) : (
                        <p className="cz-muted-text cz-cli-hint">{cli.installHint}</p>
                      )}

                      {cli.resolvedPath && (
                        <div className="cz-cli-path cz-mono-num">{cli.resolvedPath}</div>
                      )}

                      {cli.available && onOpenChatWithAdapter && (
                        <div className="cz-cli-card-foot">
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact is-primary"
                            onClick={() => onOpenChatWithAdapter(cli.id)}
                          >
                            用 {cli.name} 开启对话 →
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="cz-muted-text">正在探测本机 CLI 工具...</div>
              )}
            </section>
            <section className="cz-v2-panel" aria-label="MCP 客户端配置">
              <div className="cz-v2-panel-head">
                <div>
                  <h3 className="cz-v2-panel-title">MCP 客户端配置</h3>
                </div>
                {mcpConfigs && (
                  <span className="cz-badge cz-mono-num">
                    {mcpConfigs.clients.length} 个客户端已适配
                  </span>
                )}
              </div>

              {mcpConfigs && mcpConfigs.clients.length > 0 ? (
                <>
                  <div
                    className="cz-filter-pill-row"
                    role="tablist"
                    aria-label="选择外部 AI 客户端"
                  >
                    {mcpConfigs.clients.map((card) => (
                      <button
                        key={card.id}
                        type="button"
                        role="tab"
                        aria-selected={selectedMcpCard?.id === card.id}
                        className={`cz-filter-pill${
                          selectedMcpCard?.id === card.id ? ' is-active' : ''
                        }`}
                        onClick={() => setActiveMcpClient(card.id)}
                      >
                        {card.displayName}
                      </button>
                    ))}
                  </div>

                  {selectedMcpCard && (
                    <div className="cz-mcp-card-body">
                      <div className="cz-mcp-meta-row">
                        <div>
                          <strong>{selectedMcpCard.displayName}</strong>
                          <span className="cz-badge cz-mono-num">
                            {selectedMcpCard.format.toUpperCase()}
                          </span>
                        </div>
                        <code className="cz-mcp-target-path">
                          目标文件：{selectedMcpCard.targetPath}
                        </code>
                      </div>

                      <p className="cz-muted-text">{selectedMcpCard.setupHint}</p>

                      <div className="cz-mcp-code-wrap">
                        <div className="cz-mcp-code-toolbar">
                          <span className="cz-mono-num">
                            {mobile ? 'czero-workbench' : 'czero-workbench (11 MCP Tools)'}
                          </span>
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact is-primary"
                            onClick={() =>
                              void handleCopy(
                                `mcp-${selectedMcpCard.id}`,
                                selectedMcpCard.copyContent
                              )
                            }
                          >
                            {copiedKey === `mcp-${selectedMcpCard.id}`
                              ? '✓ 已复制配置'
                              : '一键复制配置'}
                          </button>
                        </div>
                        <pre className="cz-mcp-pre">
                          <code>{selectedMcpCard.copyContent}</code>
                        </pre>
                      </div>

                      {selectedMcpCard.cliCommand && (
                        <div className="cz-fix-cmd-row">
                          <code className="cz-fix-cmd-code">
                            {selectedMcpCard.cliCommand}
                          </code>
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact"
                            onClick={() =>
                              void handleCopy(
                                `mcp-cli-${selectedMcpCard.id}`,
                                selectedMcpCard.cliCommand!
                              )
                            }
                          >
                            {copiedKey === `mcp-cli-${selectedMcpCard.id}`
                              ? '✓ 已复制命令'
                              : '复制终端一键挂载命令'}
                          </button>
                        </div>
                      )}

                      <div className="cz-muted-text cz-mcp-build-note">
                        提示：{mcpConfigs.buildNote}（构建命令：<code>{mcpConfigs.buildCommand}</code>）
                      </div>
                      <div className="cz-muted-text cz-mcp-build-note">
                        验证连接：保存配置后，若当前会话未加载 <code>czero-workbench</code>，请先在客户端 MCP 面板刷新并启用（或重启 / 新建对话），再让 AI 调用 <code>workbench_get_context({'{ includeCards: false }'})</code> 列出已启用的看板名称。
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="cz-muted-text">暂未加载 MCP 配置模板。</div>
              )}
            </section>
          </div>
        </div>
      )}
    </main>
  );
};
