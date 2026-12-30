import {
  AgentModelPicker,
  AgentThinkingDepthPicker,
  THINKING_DEPTH_OPTIONS
} from './AgentModelPicker.js';
import { useTheme } from '../../../theme-runtime/index.js';
import { PackMark } from './PackMark.js';
import { FeishuSyncPanel } from './FeishuSyncPanel.js';
import type { FeishuSyncStatusSnapshot } from '../hooks/useFeishuSyncApi.js';
import {
  fetchVaultLanPolicy,
  updateVaultLanPolicy,
  type VaultLanPolicyResponse
} from '../hooks/useVaultApi.js';
import { ArrowRight, Bot, Link2, Palette, RotateCcw, ShieldCheck, Sparkles, User, Wifi, WifiOff } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  copyTextToClipboard,
  fetchAgentsStatus,
  fetchDoctorReport,
  fetchLocalClis,
  fetchMcpConfigs,
  fetchSchedulerState,
  linkLocalAgent,
  resetSpace,
  saveLayoutPatchFallback,
  triggerBriefing,
  updateAgentPreferences,
  updateAutopilotConfig
} from '../hooks/useV2Api.js';
import type {
  AgentsStatusResponse,
  BriefingOutcome,
  BriefingTriggerMode,
  CliAdapterId,
  CliDetectionReport,
  DetectedAgentInfo,
  DoctorCheckStatus,
  DoctorReport,
  GeneratedMcpConfig,
  LinkAgentResponse,
  LocalAgentId,
  SchedulerStateResponse,
  SingleMcpClient,
  ThinkingDepth
} from '../types/v2.js';
import { formatRelativeTime } from '../utils/safeHighlight.js';

export interface AutopilotMcpHubProps {
  sseTick: number;
  syncTick?: number;
  vaultTick?: number;
  agentTick?: number;
  vaultUnlocked?: boolean;
  onFeishuSyncStatusChange?: (snapshot: FeishuSyncStatusSnapshot) => void;
  onOpenChatWithAdapter?: (adapterId: CliAdapterId) => void;
  onWorkbenchMutated?: () => void;
  profile?: { nickname: string; greeting?: string; bio?: string };
  themes?: Array<{ id: string; name: string; description?: string; supportsDark?: boolean }>;
  activeTheme?: string;
  colorMode?: 'light' | 'dark' | 'system';
  onSaveProfile?: (patch: { nickname?: string; greeting?: string; bio?: string }) => Promise<void>;
  onChangeTheme?: (patch: {
    activeTheme?: string;
    colorMode?: 'light' | 'dark' | 'system';
  }) => Promise<void>;
  onResetSpace?: (opts?: {
    mode?: 'clean-start' | 'clear-kb';
    clearKb?: boolean;
    clearChatSessions?: boolean;
    nickname?: string;
  }) => Promise<{ ok: boolean; backupDir?: string } | void>;
  onOpenConnectors?: (connectorId?: string) => void;
  onOpenZeroBarrierOnboarding?: (step?: 1 | 2 | 3) => void;
}

interface BriefingFeedbackState {
  status: 'generated' | 'success' | 'skipped' | 'error';
  engine?: 'ai' | 'local';
  summary?: string;
  error?: string;
  reason?: BriefingOutcome['reason'];
  docCount?: number;
  todoCount?: number;
  noteCount?: number;
  connectorCount?: number;
}

const COLOR_MODE_OPTIONS: Array<{ id: 'light' | 'dark' | 'system'; label: string }> = [
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' },
  { id: 'system', label: '跟随系统' }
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

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const AutopilotMcpHub: React.FC<AutopilotMcpHubProps> = ({
  sseTick,
  syncTick = 0,
  vaultTick = 0,
  agentTick = 0,
  vaultUnlocked = false,
  onFeishuSyncStatusChange,
  onOpenChatWithAdapter,
  onWorkbenchMutated,
  profile,
  themes,
  activeTheme,
  colorMode,
  onSaveProfile,
  onChangeTheme,
  onResetSpace,
  onOpenConnectors,
  onOpenZeroBarrierOnboarding
}) => {
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [schedulerResp, setSchedulerResp] = useState<SchedulerStateResponse | null>(null);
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

  // Profile & Appearance form state
  const showProfileAppearance = Boolean(
    profile || (themes && themes.length > 0) || onSaveProfile || onChangeTheme
  );
  const [draftNickname, setDraftNickname] = useState(profile?.nickname ?? '');
  const [draftGreeting, setDraftGreeting] = useState(profile?.greeting ?? '');
  const [draftBio, setDraftBio] = useState(profile?.bio ?? '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<{
    type: 'ok' | 'error';
    text: string;
  } | null>(null);
  const [selectedThemeId, setSelectedThemeId] = useState(activeTheme ?? '');
  const [selectedColorMode, setSelectedColorMode] = useState<'light' | 'dark' | 'system'>(
    colorMode ?? 'light'
  );
  const { resolvedColorMode } = useTheme();
  const [themeFeedback, setThemeFeedback] = useState<{
    type: 'ok' | 'error';
    text: string;
  } | null>(null);

  // Autopilot form state
  const [apEnabled, setApEnabled] = useState(false);
  const [apHours, setApHours] = useState<string[]>(['08:00']);
  const [newHourInput, setNewHourInput] = useState('20:00');
  const [apMaxRuns, setApMaxRuns] = useState(2);
  const [apOnlyNew, setApOnlyNew] = useState(true);
  const [apAdapter, setApAdapter] = useState<string>('');
  const [savingAutopilot, setSavingAutopilot] = useState(false);
  const [autopilotFeedback, setAutopilotFeedback] = useState<string | null>(null);

  // Manual Briefing trigger state
  const [forceBriefing, setForceBriefing] = useState(false);
  const [runningBriefing, setRunningBriefing] = useState(false);
  const [briefingResult, setBriefingResult] = useState<BriefingFeedbackState | null>(null);
  const lastLocalSchedulerSyncRef = useRef<number>(0);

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
    if (!profile) return;
    setDraftNickname(profile.nickname ?? '');
    setDraftGreeting(profile.greeting ?? '');
    setDraftBio(profile.bio ?? '');
  }, [profile?.nickname, profile?.greeting, profile?.bio]);

  useEffect(() => {
    if (activeTheme !== undefined) setSelectedThemeId(activeTheme);
  }, [activeTheme]);

  useEffect(() => {
    if (colorMode !== undefined) setSelectedColorMode(colorMode);
  }, [colorMode]);

  const loadAll = useCallback(async () => {
    setError(null);
    const results = await Promise.allSettled([
      fetchDoctorReport(),
      fetchSchedulerState(),
      fetchLocalClis(),
      fetchMcpConfigs('all'),
      fetchAgentsStatus(),
      fetchVaultLanPolicy()
    ]);

    if (results[0].status === 'fulfilled') setDoctor(results[0].value);
    if (results[1].status === 'fulfilled') {
      const sched = results[1].value;
      setSchedulerResp(sched);
      const ap = sched.state.autopilot;
      setApEnabled(ap.enabled);
      setApHours(ap.scheduleHours.length > 0 ? ap.scheduleHours : ['08:00']);
      setApMaxRuns(ap.maxDailyRuns);
      setApOnlyNew(ap.onlyWhenNewDocs);
      setApAdapter(ap.preferredAdapter ?? '');
    }
    if (results[2].status === 'fulfilled') setCliReport(results[2].value);
    if (results[3].status === 'fulfilled') {
      setMcpConfigs(results[3].value);
    }
    if (results[4].status === 'fulfilled') {
      setAgentsStatus(results[4].value);
    }
    if (results[5].status === 'fulfilled') {
      setVaultLanPolicy(results[5].value);
    }

    const coreResults = results.slice(0, 4);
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
    if (sseTick === 0) return;
    // Avoid redundant fetch right after our own briefing/autopilot save already returned fresh state
    if (Date.now() - lastLocalSchedulerSyncRef.current < 800) return;
    void fetchSchedulerState()
      .then((sched) => setSchedulerResp(sched))
      .catch(() => undefined);
  }, [sseTick]);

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

  const handleSaveProfileSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = draftNickname.trim();
    if (!trimmedName) {
      setProfileFeedback({ type: 'error', text: '称呼不能为空。' });
      return;
    }
    setSavingProfile(true);
    setProfileFeedback(null);
    const patch = {
      nickname: trimmedName,
      greeting: draftGreeting.trim(),
      bio: draftBio.trim()
    };
    try {
      if (onSaveProfile) {
        await onSaveProfile(patch);
      } else {
        await saveLayoutPatchFallback({ profilePatch: patch });
        onWorkbenchMutated?.();
      }
      setProfileFeedback({ type: 'ok', text: '✓ 个人资料已保存' });
    } catch (err) {
      setProfileFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setSavingProfile(false);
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

  const handleAddHour = () => {
    const trimmed = newHourInput.trim();
    if (!HHMM_RE.test(trimmed)) {
      setAutopilotFeedback('请输入 24 小时制 HH:MM 格式（如 08:30 或 20:00）。');
      return;
    }
    if (apHours.includes(trimmed) || apHours.length >= 6) return;
    setApHours((prev) => [...prev, trimmed].sort());
    setAutopilotFeedback(null);
  };

  const handleRemoveHour = (hour: string) => {
    if (apHours.length <= 1) return;
    setApHours((prev) => prev.filter((h) => h !== hour));
  };

  const handleSaveAutopilot = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAutopilot(true);
    setAutopilotFeedback(null);
    try {
      const res = await updateAutopilotConfig({
        enabled: apEnabled,
        scheduleHours: apHours,
        maxDailyRuns: apMaxRuns,
        onlyWhenNewDocs: apOnlyNew,
        ...(apAdapter ? { preferredAdapter: apAdapter as CliAdapterId } : {})
      });
      lastLocalSchedulerSyncRef.current = Date.now();
      setSchedulerResp((prev) => (prev ? { ...prev, state: res.state } : prev));
      setAutopilotFeedback('晨报设置已保存。');
    } catch (err) {
      setAutopilotFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingAutopilot(false);
    }
  };

  const handleTriggerBriefing = async (mode: BriefingTriggerMode = 'auto') => {
    setRunningBriefing(true);
    setBriefingResult(null);
    try {
      const res = await triggerBriefing({
        mode,
        force: mode === 'local' ? true : forceBriefing
      });
      lastLocalSchedulerSyncRef.current = Date.now();
      if (res.state) {
        setSchedulerResp((prev) => (prev ? { ...prev, state: res.state } : prev));
      }

      const resolvedStatus: BriefingFeedbackState['status'] =
        res.status ??
        (res.outcome?.status === 'success'
          ? 'generated'
          : res.outcome?.status ?? (res.ok ? 'generated' : 'error'));

      setBriefingResult({
        status: resolvedStatus,
        engine: res.engine,
        summary: res.summary ?? res.outcome?.summary,
        error: res.outcome?.error,
        reason: res.outcome?.reason,
        docCount: res.docCount,
        todoCount: res.todoCount,
        noteCount: res.noteCount,
        connectorCount: res.connectorCount
      });

      if (resolvedStatus === 'generated') {
        onWorkbenchMutated?.();
      }
    } catch (err) {
      setBriefingResult({
        status: 'error',
        error: err instanceof Error ? err.message : String(err)
      });
    } finally {
      setRunningBriefing(false);
    }
  };

  const selectedMcpCard =
    mcpConfigs?.clients.find((c) => c.id === activeMcpClient) ??
    mcpConfigs?.clients[0] ??
    null;

  return (
    <main className="cz-main cz-v2-cabin" aria-label="工作台设置">
      <div className="cz-cabin-page-head">
        <div>
          <h2 className="cz-cabin-page-title">工作台设置</h2>
          <p className="cz-cabin-page-desc">管理每日晨报，检查运行环境和本机 AI 引擎，配置 MCP 客户端。</p>
        </div>

        <div className="cz-cabin-head-actions">
          {onOpenZeroBarrierOnboarding && (
            <>
              <button
                type="button"
                className="cz-btn is-primary"
                onClick={() => onOpenZeroBarrierOnboarding(2)}
              >
                <Sparkles size={15} aria-hidden="true" />
                <span>AI 对话接入知识库</span>
                <ArrowRight size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="cz-btn"
                onClick={() => onOpenZeroBarrierOnboarding(3)}
              >
                <span>现场定制爱好模块</span>
              </button>
              <button
                type="button"
                className="cz-btn"
                onClick={() => onOpenZeroBarrierOnboarding(1)}
              >
                <span>管理 Agent 关联</span>
              </button>
            </>
          )}
          <button
            type="button"
            className="cz-btn"
            onClick={() => void loadAll()}
          >
            ↻ 重新体检与刷新
          </button>
        </div>
      </div>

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
        <div className="cz-autopilot-grid">
          {/* 0. Profile & Appearance Settings (when callbacks/props provided) */}
          {showProfileAppearance && (
            <section
              className="cz-v2-panel cz-panel-span-2"
              aria-label="个人资料与主题外观"
            >
              <div className="cz-v2-panel-head">
                <div>
                  <h3 className="cz-v2-panel-title cz-panel-title-inline">
                    <User size={18} aria-hidden="true" />
                    <span>个人资料与主题外观</span>
                  </h3>
                  <p className="cz-muted-text">
                    修改称呼、问候语或切换主题，不会影响你已开启的板块与个人数据。
                  </p>
                </div>
              </div>

              <div className="cz-settings-profile-grid">
                {(profile || onSaveProfile) && (
                  <form
                    className="cz-settings-subpanel"
                    onSubmit={(e) => void handleSaveProfileSubmit(e)}
                  >
                    <div className="cz-section-mini-label">个人资料</div>
                    <label className="cz-wiz-field">
                      <span className="cz-wiz-label">称呼</span>
                      <input
                        type="text"
                        className="cz-input cz-input-compact"
                        placeholder="你的名字或昵称"
                        value={draftNickname}
                        onChange={(e) => {
                          setDraftNickname(e.target.value);
                          setProfileFeedback(null);
                        }}
                      />
                    </label>
                    <label className="cz-wiz-field">
                      <span className="cz-wiz-label">欢迎问候语</span>
                      <input
                        type="text"
                        className="cz-input cz-input-compact"
                        placeholder="例如：今天先推进最重要的一件事"
                        value={draftGreeting}
                        onChange={(e) => {
                          setDraftGreeting(e.target.value);
                          setProfileFeedback(null);
                        }}
                      />
                    </label>
                    <label className="cz-wiz-field">
                      <span className="cz-wiz-label">简介（可选）</span>
                      <textarea
                        className="cz-textarea"
                        rows={2}
                        placeholder="记录你当前专注的方向或生活关键词..."
                        value={draftBio}
                        onChange={(e) => {
                          setDraftBio(e.target.value);
                          setProfileFeedback(null);
                        }}
                      />
                    </label>
                    <div className="cz-settings-form-foot">
                      {profileFeedback && (
                        <span
                          className={`cz-settings-inline-feedback ${
                            profileFeedback.type === 'ok' ? 'is-ok' : 'is-error'
                          }`}
                          role="status"
                        >
                          {profileFeedback.text}
                        </span>
                      )}
                      <button
                        type="submit"
                        className="cz-btn cz-btn-compact is-primary"
                        disabled={savingProfile}
                      >
                        {savingProfile ? '保存中...' : '保存个人资料'}
                      </button>
                    </div>
                  </form>
                )}

                {((themes && themes.length > 0) || onChangeTheme) && (
                  <div className="cz-settings-subpanel">
                    <div className="cz-section-mini-label cz-panel-title-inline">
                      <Palette size={13} aria-hidden="true" />
                      <span>主题与明暗模式</span>
                    </div>

                    {themes && themes.length > 0 && (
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

                    <div className="cz-wiz-field">
                      <span className="cz-wiz-label">外观明暗</span>
                      <div className="cz-color-mode-row" role="radiogroup" aria-label="选择明暗模式">
                        {COLOR_MODE_OPTIONS.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={selectedColorMode === opt.id}
                            className={`cz-filter-pill${
                              selectedColorMode === opt.id ? ' is-active' : ''
                            }`}
                            onClick={() => void handleApplyThemePatch({ colorMode: opt.id })}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      {(() => {
                        const selectedThemeObj =
                          themes?.find((t) => t.id === selectedThemeId) ?? themes?.[0];
                        if (selectedColorMode === 'light' || !selectedThemeObj) return null;
                        if (selectedThemeObj.supportsDark) {
                          return selectedColorMode === 'system' && (
                            <p className="cz-muted-text cz-settings-theme-note" role="note">
                              系统当前使用{resolvedColorMode === 'dark' ? '深色' : '浅色'}模式。
                            </p>
                          );
                        }
                        return (
                          <p className="cz-muted-text cz-settings-theme-note" role="note">
                            当前主题「{selectedThemeObj.name}」暂仅提供浅色配色，将支持深色模式的扩展主题放入{' '}
                            <code>themes/installed/</code> 后即可完整切换。
                          </p>
                        );
                      })()}
                    </div>

                    {themeFeedback && (
                      <span className={`cz-settings-inline-feedback is-${themeFeedback.type}`} role="status">
                        {themeFeedback.text}
                      </span>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* LAN Access & Vault Sync Policy */}
          {vaultLanPolicy && (
            <section
              className="cz-v2-panel cz-panel-span-2"
              aria-label="局域网访问与实时同步"
            >
              <div className="cz-v2-panel-head">
                <div>
                  <h3 className="cz-v2-panel-title cz-panel-title-inline">
                    {vaultLanPolicy.allowLanAccess ? (
                      <Wifi size={18} aria-hidden="true" />
                    ) : (
                      <WifiOff size={18} aria-hidden="true" />
                    )}
                    <span>局域网多端同步与密钥库权限</span>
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
                            ? '局域网访问密钥库：已开启'
                            : '局域网访问密钥库：已关闭'}
                      </span>
                    </button>
                  ) : (
                    <span className="cz-badge">
                      {vaultLanPolicy.allowLanAccess
                        ? '局域网密钥库：已开启（需在电脑端切换）'
                        : '局域网密钥库：已关闭（需在电脑端开启）'}
                    </span>
                  )}
                </div>
              </div>
              {vaultLanPolicy.allowLanAccess && (
                <p className="cz-muted-text" style={{ marginTop: 8 }}>
                  提示：局域网通过明文 HTTP 通信，仅建议在家庭等可信私密 Wi-Fi 下开启密钥库局域网访问；外出连接公共 Wi-Fi 时建议在电脑端关闭此开关。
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

          {/* Feishu Cloud Sync Panel (Token Auto-Refresh, Storage Usage & Encrypted Sync) */}
          <FeishuSyncPanel
            syncTick={syncTick}
            vaultUnlocked={vaultUnlocked}
            onStatusChange={onFeishuSyncStatusChange}
            onWorkbenchMutated={onWorkbenchMutated}
          />

          {/* 1. Tiered Scheduler & Briefing Card */}
          <section className="cz-v2-panel cz-panel-span-2" aria-label="每日晨报">
            <div className="cz-v2-panel-head">
              <div>
                <h3 className="cz-v2-panel-title"><PackMark id="core-focus" /> 每日晨报</h3>
              </div>
              {schedulerResp && (
                <span className="cz-badge cz-mono-num">
                  今日已运行 {schedulerResp.state.briefing.dailyRunCount} /{' '}
                  {schedulerResp.state.autopilot.maxDailyRuns} 次
                </span>
              )}
            </div>

            <div className="cz-briefing-hero-box">
              <div className="cz-briefing-hero-copy">
                <strong>汇总近期更新</strong>
                <p className="cz-muted-text">
                  有本机 AI 与知识库时自动生成深度跨源晨报；尚未接入外部数据源时，也可 0 额度汇总当前待办与灵感。
                </p>
                <label className="cz-wiz-checkbox-row">
                  <input
                    type="checkbox"
                    checked={forceBriefing}
                    onChange={(e) => setForceBriefing(e.target.checked)}
                  />
                  <span className="cz-muted-text">没有新文档时也生成</span>
                </label>
              </div>
              <div className="cz-briefing-action-col">
                <button
                  type="button"
                  className="cz-btn is-primary cz-briefing-trigger-btn"
                  disabled={runningBriefing || schedulerResp?.briefingInFlight}
                  onClick={() => void handleTriggerBriefing('auto')}
                >
                  {runningBriefing || schedulerResp?.briefingInFlight
                    ? '正在生成今日跨源晨报...'
                    : '✦ 生成今日跨源晨报'}
                </button>
                <button
                  type="button"
                  className="cz-btn cz-btn-ghost cz-btn-compact"
                  disabled={runningBriefing || schedulerResp?.briefingInFlight}
                  onClick={() => void handleTriggerBriefing('local')}
                >
                  仅用本地待办与灵感快速汇总（0 额度）
                </button>
              </div>
            </div>

            {briefingResult && (
              <div
                className={`cz-wizard-result-banner ${
                  briefingResult.status === 'generated' || briefingResult.status === 'success'
                    ? 'is-ok'
                    : briefingResult.status === 'skipped'
                      ? 'is-warn'
                      : 'is-error'
                }`}
                role="status"
              >
                <div className="cz-wizard-result-title">
                  {briefingResult.status === 'generated' || briefingResult.status === 'success'
                    ? briefingResult.engine === 'local'
                      ? '✓ 已生成本地晨报（0 额度）'
                      : '✓ 今日跨源晨报已生成'
                    : briefingResult.status === 'skipped'
                      ? '已跳过本次晨报'
                      : '✕ 晨报生成失败'}
                </div>
                <p>
                  {briefingResult.summary ||
                    briefingResult.error ||
                    (briefingResult.engine === 'local'
                      ? '已基于当前待办、灵感与已接入数据源生成本地晨报（0 额度）。'
                      : briefingResult.reason === 'no_new_docs'
                        ? '上次生成晨报后没有新增文档。你可以直接用当前待办与灵感生成本地晨报，或接入更多数据源。'
                        : briefingResult.reason === 'daily_cap_reached'
                          ? '已达到今天的晨报生成上限。'
                          : `状态：${briefingResult.reason ?? briefingResult.status}`)}
                </p>

                {briefingResult.engine === 'local' &&
                  briefingResult.todoCount !== undefined && (
                    <div className="cz-wizard-sync-stats cz-mono-num">
                      <span>待办 {briefingResult.todoCount} 项</span>
                      <span>灵感 {briefingResult.noteCount ?? 0} 条</span>
                      <span>知识库 {briefingResult.docCount ?? 0} 篇</span>
                      <span>数据源 {briefingResult.connectorCount ?? 0} 个</span>
                    </div>
                  )}

                {((briefingResult.engine === 'local' &&
                  briefingResult.connectorCount === 0) ||
                  briefingResult.status === 'skipped' ||
                  briefingResult.status === 'error') && (
                  <div className="cz-briefing-result-actions">
                    {(briefingResult.status === 'skipped' ||
                      briefingResult.status === 'error') && (
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact"
                        disabled={runningBriefing}
                        onClick={() => void handleTriggerBriefing('local')}
                      >
                        用当前待办与灵感生成本地晨报
                      </button>
                    )}
                    {onOpenConnectors && (
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact cz-btn-ghost"
                        onClick={() => onOpenConnectors()}
                      >
                        去接入更多数据源 →
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Optional Low-Frequency Autopilot Config */}
            <form className="cz-autopilot-form" onSubmit={(e) => void handleSaveAutopilot(e)}>
              <div className="cz-autopilot-form-grid">
                <label className="cz-wiz-checkbox-row">
                  <input
                    type="checkbox"
                    checked={apEnabled}
                    onChange={(e) => setApEnabled(e.target.checked)}
                  />
                  <span className="cz-wiz-checkbox-label">
                    开启自动巡航，定时生成晨报
                  </span>
                </label>

                <label className="cz-wiz-checkbox-row">
                  <input
                    type="checkbox"
                    checked={apOnlyNew}
                    onChange={(e) => setApOnlyNew(e.target.checked)}
                  />
                  <span className="cz-wiz-checkbox-label">
                    仅在有新文档时生成
                  </span>
                </label>
              </div>

              <div className="cz-autopilot-controls-row">
                <div className="cz-wiz-field">
                  <span className="cz-wiz-label">生成时间（24 小时制）</span>
                  <div className="cz-wiz-tags-list">
                    {apHours.map((h) => (
                      <span key={h} className="cz-wiz-tag-chip cz-mono-num">
                        <span>{h}</span>
                        {apHours.length > 1 && (
                          <button
                            type="button"
                            aria-label={`移除时间 ${h}`}
                            onClick={() => handleRemoveHour(h)}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                  <div className="cz-wiz-tags-input-row">
                    <input
                      type="text"
                      aria-label="新增晨报时间"
                      className="cz-input cz-input-compact"
                      placeholder="HH:MM 如 20:00"
                      value={newHourInput}
                      onChange={(e) => setNewHourInput(e.target.value)}
                    />
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      onClick={handleAddHour}
                    >
                      添加时段
                    </button>
                  </div>
                </div>

                <label className="cz-wiz-field">
                  <span className="cz-wiz-label">每日生成上限（次）</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    aria-label="每日生成上限"
                    className="cz-input cz-input-compact"
                    value={apMaxRuns}
                    onChange={(e) =>
                      setApMaxRuns(Math.min(10, Math.max(1, Number(e.target.value) || 1)))
                    }
                  />
                </label>

                <label className="cz-wiz-field">
                  <span className="cz-wiz-label">晨报使用的 AI 引擎</span>
                  <select
                    aria-label="晨报使用的 AI 引擎"
                    className="cz-select cz-select-compact"
                    value={apAdapter}
                    onChange={(e) => setApAdapter(e.target.value)}
                  >
                    <option value="">自动选择</option>
                    {(cliReport?.clis ?? []).map((cli) => (
                      <option key={cli.id} value={cli.id}>
                        {cli.name} {cli.available ? '(已就绪)' : '(未检测到)'}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="cz-autopilot-form-foot">
                {autopilotFeedback && (
                  <span className="cz-muted-text" role="status">
                    {autopilotFeedback}
                  </span>
                )}
                <button
                  type="submit"
                  className="cz-btn"
                  disabled={savingAutopilot}
                >
                  {savingAutopilot ? '保存中...' : '保存晨报设置'}
                </button>
              </div>
            </form>

            {schedulerResp && schedulerResp.state.recentLogs.length > 0 && (
              <div className="cz-scheduler-logs">
                <div className="cz-section-mini-label">最近运行记录</div>
                <ul className="cz-scheduler-log-list">
                  {schedulerResp.state.recentLogs.slice(0, 6).map((log) => (
                    <li key={log.id} className="cz-scheduler-log-item">
                      <span className={`cz-status-pill is-${log.status === 'success' ? 'ok' : log.status === 'skipped' ? 'warn' : 'error'}`}>
                        {log.layer === 'sync' ? '同步' : '晨报'}
                      </span>
                      <span className="cz-scheduler-log-target cz-mono-num">
                        {log.targetId}
                      </span>
                      <span className="cz-scheduler-log-summary">{log.summary}</span>
                      <span className="cz-muted-text cz-mono-num">
                        {formatRelativeTime(log.timestamp)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {/* 2. Live Doctor Diagnostics */}
          <section className="cz-v2-panel" aria-label="运行环境">
            <div className="cz-v2-panel-head">
              <div>
                <h3 className="cz-v2-panel-title">运行环境</h3>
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
                  {doctor.checks.map((item) => (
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

          {/* 3. Local CLI & GUI Agent Detection + One-Click MCP Linking */}
          <section className="cz-v2-panel" aria-label="本机 AI 引擎">
            <div className="cz-v2-panel-head">
              <div>
                <h3 className="cz-v2-panel-title">本机 AI 引擎</h3>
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
                      <div
                        key={agent.id}
                        className={`cz-cli-card${agent.available ? ' is-available' : ''}`}
                      >
                        <div className="cz-cli-card-top">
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
                        </div>

                        <div className="cz-cli-card-meta">
                          {agent.version && (
                            <span className="cz-badge cz-mono-num">{agent.version}</span>
                          )}
                          {agent.canDirectChat && (
                            <span className="cz-badge">工作台直连对话</span>
                          )}
                          {agent.canAutoLinkMcp && (
                            <span className="cz-badge">一键关联 MCP</span>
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
                                <span>用 {agent.name} 开启对话 →</span>
                              </button>
                            )}
                        </div>
                      </div>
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

          {/* 4. 6-Client Copyable MCP Config Hub */}
          <section
            className="cz-v2-panel cz-panel-span-2"
            aria-label="MCP 客户端配置"
          >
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
                          czero-workbench (11 MCP Tools)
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
                  </div>
                )}
              </>
            ) : (
              <div className="cz-muted-text">暂未加载 MCP 配置模板。</div>
            )}
          </section>

          {/* 5. Workspace Data & Clean-Start Reset */}
          <section
            className="cz-v2-panel cz-panel-span-2"
            aria-label="数据空间与重置"
          >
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
      )}
    </main>
  );
};
