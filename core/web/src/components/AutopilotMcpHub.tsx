import { PackMark } from './PackMark.js';
import React, { useCallback, useEffect, useState } from 'react';
import {
  copyTextToClipboard,
  fetchDoctorReport,
  fetchLocalClis,
  fetchMcpConfigs,
  fetchSchedulerState,
  triggerBriefingNow,
  updateAutopilotConfig
} from '../hooks/useV2Api.js';
import type {
  BriefingOutcome,
  CliAdapterId,
  CliDetectionReport,
  DoctorCheckStatus,
  DoctorReport,
  GeneratedMcpConfig,
  SchedulerStateResponse,
  SingleMcpClient
} from '../types/v2.js';
import { formatRelativeTime } from '../utils/safeHighlight.js';

export interface AutopilotMcpHubProps {
  sseTick: number;
  onOpenChatWithAdapter?: (adapterId: CliAdapterId) => void;
  onWorkbenchMutated?: () => void;
}

const DOCTOR_STATUS_LABEL: Record<DoctorCheckStatus, string> = {
  pass: '通过',
  warn: '提示',
  fail: '异常'
};

const OVERALL_STATUS_META: Record<
  DoctorReport['overallStatus'],
  { label: string; className: string }
> = {
  healthy: { label: '环境全绿就绪', className: 'is-ok' },
  warning: { label: '核心可用 · 有可优化项', className: 'is-warn' },
  error: { label: '存在待修复项', className: 'is-error' }
};

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const AutopilotMcpHub: React.FC<AutopilotMcpHubProps> = ({
  sseTick,
  onOpenChatWithAdapter,
  onWorkbenchMutated
}) => {
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [schedulerResp, setSchedulerResp] = useState<SchedulerStateResponse | null>(null);
  const [cliReport, setCliReport] = useState<CliDetectionReport | null>(null);
  const [mcpConfigs, setMcpConfigs] = useState<GeneratedMcpConfig | null>(null);
  const [activeMcpClient, setActiveMcpClient] = useState<SingleMcpClient>('codex');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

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
  const [briefingOutcome, setBriefingOutcome] = useState<BriefingOutcome | null>(null);

  const loadAll = useCallback(async () => {
    setError(null);
    const results = await Promise.allSettled([
      fetchDoctorReport(),
      fetchSchedulerState(),
      fetchLocalClis(),
      fetchMcpConfigs('all')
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

    const firstRejected = results.find((r) => r.status === 'rejected');
    if (firstRejected && firstRejected.status === 'rejected') {
      setError(
        firstRejected.reason instanceof Error
          ? firstRejected.reason.message
          : String(firstRejected.reason)
      );
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (sseTick === 0) return;
    void fetchSchedulerState()
      .then((sched) => setSchedulerResp(sched))
      .catch(() => undefined);
  }, [sseTick]);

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
      setSchedulerResp((prev) => (prev ? { ...prev, state: res.state } : prev));
      setAutopilotFeedback('✓ 低频巡航与熔断策略已保存。');
    } catch (err) {
      setAutopilotFeedback(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingAutopilot(false);
    }
  };

  const handleTriggerBriefing = async () => {
    setRunningBriefing(true);
    setBriefingOutcome(null);
    try {
      const res = await triggerBriefingNow(forceBriefing);
      setBriefingOutcome(res.outcome);
      setSchedulerResp((prev) => (prev ? { ...prev, state: res.state } : prev));
      onWorkbenchMutated?.();
    } catch (err) {
      setBriefingOutcome({
        status: 'error',
        trigger: 'manual',
        dailyRunCount: schedulerResp?.state.briefing.dailyRunCount ?? 0,
        maxDailyRuns: schedulerResp?.state.autopilot.maxDailyRuns ?? 2,
        error: err instanceof Error ? err.message : String(err),
        durationMs: 0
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
    <main className="cz-main cz-v2-cabin" aria-label="巡航调度与 MCP 接入中心">
      <div className="cz-cabin-page-head">
        <div>
          <h2 className="cz-cabin-page-title">巡航调度与 MCP 中心</h2>
          <p className="cz-cabin-page-desc">安排每日晨报，检查本机环境，配置 AI 客户端。</p>
        </div>

        <div className="cz-cabin-head-actions">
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
          {/* 1. Tiered Scheduler & Briefing Card */}
          <section className="cz-v2-panel cz-panel-span-2" aria-label="动静分层调度与跨源晨报">
            <div className="cz-v2-panel-head">
              <div>
                <h3 className="cz-v2-panel-title"><PackMark id="core-focus" /> 每日晨报</h3>
              </div>
              {schedulerResp && (
                <span className="cz-badge cz-mono-num">
                  今日晨报额度：{schedulerResp.state.briefing.dailyRunCount} /{' '}
                  {schedulerResp.state.autopilot.maxDailyRuns} 次
                </span>
              )}
            </div>

            <div className="cz-briefing-hero-box">
              <div className="cz-briefing-hero-copy">
                <strong>汇总近期更新</strong>
                <p className="cz-muted-text">
                  用本机 AI 整理邮件、笔记、对话和行业动态，写入「贾维斯情报舱」与「今日主焦」。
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
              <button
                type="button"
                className="cz-btn is-primary cz-briefing-trigger-btn"
                disabled={runningBriefing || schedulerResp?.briefingInFlight}
                onClick={() => void handleTriggerBriefing()}
              >
                {runningBriefing || schedulerResp?.briefingInFlight
                  ? '正在生成今日跨源晨报...'
                  : '✦ 生成今日跨源晨报'}
              </button>
            </div>

            {briefingOutcome && (
              <div
                className={`cz-wizard-result-banner ${
                  briefingOutcome.status === 'success'
                    ? 'is-ok'
                    : briefingOutcome.status === 'skipped'
                      ? 'is-warn'
                      : 'is-error'
                }`}
                role="status"
              >
                <div className="cz-wizard-result-title">
                  {briefingOutcome.status === 'success'
                    ? '✓ 今日跨源晨报已生成'
                    : briefingOutcome.status === 'skipped'
                      ? '⏸ 已省额度跳过本次晨报'
                      : '✕ 晨报生成失败'}
                </div>
                <p>
                  {briefingOutcome.summary ||
                    briefingOutcome.error ||
                    (briefingOutcome.reason === 'no_new_docs'
                      ? '自上次晨报以来暂无新入库文档，已自动省下 CLI 额度（勾选「强制刷新」可手动重跑）。'
                      : briefingOutcome.reason === 'daily_cap_reached'
                        ? '已达到今日每日熔断上限，保护本机 CLI 额度。'
                        : `状态：${briefingOutcome.reason ?? briefingOutcome.status}`)}
                </p>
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
                    开启可选低频每日巡航（默认关闭，保护 CLI 额度）
                  </span>
                </label>

                <label className="cz-wiz-checkbox-row">
                  <input
                    type="checkbox"
                    checked={apOnlyNew}
                    onChange={(e) => setApOnlyNew(e.target.checked)}
                  />
                  <span className="cz-wiz-checkbox-label">
                    新数据门禁：仅当有新入库文档时才唤醒 CLI
                  </span>
                </label>
              </div>

              <div className="cz-autopilot-controls-row">
                <div className="cz-wiz-field">
                  <span className="cz-wiz-label">每日巡航触发时间（24h）</span>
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
                      aria-label="新增巡航时间"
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
                  <span className="cz-wiz-label">每日熔断上限（次/天）</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    aria-label="每日熔断上限"
                    className="cz-input cz-input-compact"
                    value={apMaxRuns}
                    onChange={(e) =>
                      setApMaxRuns(Math.min(10, Math.max(1, Number(e.target.value) || 1)))
                    }
                  />
                </label>

                <label className="cz-wiz-field">
                  <span className="cz-wiz-label">首选本机 CLI 引擎</span>
                  <select
                    aria-label="巡航首选 CLI 引擎"
                    className="cz-select cz-select-compact"
                    value={apAdapter}
                    onChange={(e) => setApAdapter(e.target.value)}
                  >
                    <option value="">自动选择推荐 CLI</option>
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
                  {savingAutopilot ? '保存中...' : '保存巡航策略'}
                </button>
              </div>
            </form>

            {schedulerResp && schedulerResp.state.recentLogs.length > 0 && (
              <div className="cz-scheduler-logs">
                <div className="cz-section-mini-label">最近调度流水</div>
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
          <section className="cz-v2-panel" aria-label="系统环境健康体检">
            <div className="cz-v2-panel-head">
              <div>
                <h3 className="cz-v2-panel-title">运行环境体检报告</h3>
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

          {/* 3. Local CLI Detection Cards */}
          <section className="cz-v2-panel" aria-label="本机 CLI AI 大脑探测">
            <div className="cz-v2-panel-head">
              <div>
                <h3 className="cz-v2-panel-title">本机 AI CLI 探测</h3>
              </div>
              {cliReport && (
                <span className="cz-badge cz-mono-num">
                  可用 {cliReport.availableCount} 个
                </span>
              )}
            </div>

            {cliReport ? (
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
            aria-label="6 大客户端 MCP 一键配置中心"
          >
            <div className="cz-v2-panel-head">
              <div>
                <h3 className="cz-v2-panel-title">6 大客户端 MCP 一键配置中心</h3>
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
                          czero-workbench (9 MCP Tools)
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
        </div>
      )}
    </main>
  );
};
