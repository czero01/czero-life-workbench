import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Clock,
  Flame,
  Loader2,
  Plus,
  RotateCcw,
  Settings2,
  Sparkles,
  Zap
} from 'lucide-react';
import {
  type WorkoutRangeKey,
  computeWorkoutKpis,
  formatAmount,
  formatLocalClockTime,
  formatLocalIsoDate
} from '../../../../energy/analytics.js';
import {
  type CreateExerciseInput,
  type HomeMetricMode,
  type UpdateExerciseInput,
  type UpdateWorkoutLogInput,
  type UpsertDailyEnergyInput,
  type WorkoutStore,
  buildDefaultWorkoutStore
} from '../../../../energy/types.js';
import type { ResolvedPlugin } from '../../../../schema/plugin.js';
import type { ResolvedPack } from '../../../../schema/workbench.js';
import {
  addWorkoutLogApi,
  createWorkoutExerciseApi,
  deleteWorkoutExerciseApi,
  deleteWorkoutLogApi,
  fetchWorkoutStore,
  updateWorkoutExerciseApi,
  updateWorkoutLogApi,
  updateWorkoutPreferencesApi,
  upsertDailyEnergyApi
} from '../../hooks/useEnergyApi.js';
import { subscribePluginQuickAction } from '../../utils/pluginQuickAction.js';
import { PluginAiActionBar } from '../PluginAiActionBar.js';
import type { PluginQuickPromptPayload } from '../PluginWorkspaceHost.js';
import { DailyCalendarTimeline } from './DailyCalendarTimeline.js';
import { EnergyAnalyticsPanel } from './EnergyAnalyticsPanel.js';
import { ExerciseManagerPanel } from './ExerciseManagerPanel.js';
import '../../styles/energy.css';

export interface EnergyLabWorkspaceProps {
  plugin: ResolvedPlugin;
  pack?: ResolvedPack | null;
  variant?: 'cabin' | 'drawer';
  energyTick?: number;
  onDataMutated?: () => void;
  onTriggerQuickPrompt?: (payload: PluginQuickPromptPayload) => void;
}

export const EnergyLabWorkspace: React.FC<EnergyLabWorkspaceProps> = ({
  plugin,
  pack,
  variant = 'cabin',
  energyTick = 0,
  onDataMutated,
  onTriggerQuickPrompt
}) => {
  const [store, setStore] = useState<WorkoutStore | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    text: string;
    undoLogId?: string;
  } | null>(null);

  const todayIso = formatLocalIsoDate();
  const [selectedExerciseId, setSelectedExerciseId] = useState<string>('running');
  const [customAmount, setCustomAmount] = useState<string>('');
  const [customDate, setCustomDate] = useState<string>(todayIso);
  const [customTime, setCustomTime] = useState<string>(() => formatLocalClockTime());
  const [customDuration, setCustomDuration] = useState<string>('');
  const [customNote, setCustomNote] = useState<string>('');

  const [managerOpen, setManagerOpen] = useState(false);
  const [todayEnergyOpen, setTodayEnergyOpen] = useState(false);
  const [todayEnergyScore, setTodayEnergyScore] = useState('8');
  const [todaySleepHours, setTodaySleepHours] = useState('');
  const [todayEnergyNote, setTodayEnergyNote] = useState('');

  const [range, setRange] = useState<WorkoutRangeKey>('14d');
  const [exerciseFilter, setExerciseFilter] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);

  const amountInputRef = useRef<HTMLInputElement | null>(null);
  const checkinSectionRef = useRef<HTMLElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((text: string, undoLogId?: string) => {
    setToast({ text, undoLogId });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, undoLogId ? 6000 : 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const loadStore = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const loaded = await fetchWorkoutStore();
      setStore(loaded);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载运动打卡数据失败');
      setStore((prev) => prev ?? buildDefaultWorkoutStore());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStore(energyTick > 0);
  }, [loadStore, energyTick]);

  const effectiveStore = store ?? buildDefaultWorkoutStore();
  const activeExercises = useMemo(
    () =>
      effectiveStore.exercises
        .filter((e) => !e.archived)
        .sort((a, b) => a.order - b.order),
    [effectiveStore.exercises]
  );

  // Ensure selectedExerciseId always points to an existing exercise
  useEffect(() => {
    if (activeExercises.length === 0) return;
    if (!activeExercises.some((e) => e.id === selectedExerciseId)) {
      setSelectedExerciseId(activeExercises[0].id);
    }
  }, [activeExercises, selectedExerciseId]);

  const selectedExercise = useMemo(
    () =>
      activeExercises.find((e) => e.id === selectedExerciseId) ??
      activeExercises[0] ??
      null,
    [activeExercises, selectedExerciseId]
  );

  const kpis = useMemo(
    () => computeWorkoutKpis(effectiveStore, range, todayIso, exerciseFilter),
    [effectiveStore, range, todayIso, exerciseFilter]
  );

  const todayAmountByExercise = useMemo(() => {
    const map = new Map<string, number>();
    for (const sub of kpis.todaySubtotals) {
      map.set(sub.exerciseId, sub.totalAmount);
    }
    return map;
  }, [kpis.todaySubtotals]);

  const handleInstantCheckin = async (exerciseId: string, amount: number) => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    const nowTime = formatLocalClockTime();
    try {
      const res = await addWorkoutLogApi({
        exerciseId,
        amount,
        date: todayIso,
        time: nowTime
      });
      setStore(res.store);
      setSelectedDate(todayIso);
      setCustomTime(nowTime);
      showToast(
        `已记录 ${res.log.time} ${res.log.exerciseName} +${formatAmount(res.log.amount)} ${res.log.unit}`,
        res.log.id
      );
      onDataMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '快速打卡失败');
    } finally {
      setBusy(false);
    }
  };

  const handleCustomSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !selectedExercise) return;
    const parsedAmount = Number.parseFloat(customAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setErrorMsg(`请输入有效的${selectedExercise.name}数值（${selectedExercise.unit}）`);
      amountInputRef.current?.focus();
      return;
    }

    const parsedDuration = customDuration.trim()
      ? Number.parseFloat(customDuration)
      : undefined;
    if (
      parsedDuration !== undefined &&
      (!Number.isFinite(parsedDuration) || parsedDuration < 0)
    ) {
      setErrorMsg('耗时请填写有效分钟数');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      const targetDate = customDate || todayIso;
      const targetTime = customTime || formatLocalClockTime();
      const res = await addWorkoutLogApi({
        exerciseId: selectedExercise.id,
        amount: parsedAmount,
        date: targetDate,
        time: targetTime,
        durationMinutes: parsedDuration && parsedDuration > 0 ? parsedDuration : undefined,
        note: customNote.trim() || undefined
      });
      setStore(res.store);
      setSelectedDate(targetDate);
      setCustomAmount('');
      setCustomDuration('');
      setCustomNote('');
      setCustomTime(formatLocalClockTime());
      showToast(
        `已记录 ${targetDate === todayIso ? '' : `${targetDate} `}${res.log.time} ${res.log.exerciseName} ${formatAmount(res.log.amount)} ${res.log.unit}`,
        res.log.id
      );
      onDataMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存打卡失败');
    } finally {
      setBusy(false);
    }
  };

  const handleUndoLog = async (logId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await deleteWorkoutLogApi(logId);
      setStore(res.store);
      setToast(null);
      showToast('已撤销刚才那条运动打卡');
      onDataMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '撤销失败');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateExercise = async (input: CreateExerciseInput) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await createWorkoutExerciseApi(input);
      setStore(res.store);
      setSelectedExerciseId(res.exercise.id);
      showToast(`已新增运动项目「${res.exercise.name}」`);
      onDataMutated?.();
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateExercise = async (
    exerciseId: string,
    patch: UpdateExerciseInput
  ) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await updateWorkoutExerciseApi(exerciseId, patch);
      setStore(res.store);
      showToast(`已更新「${res.exercise.name}」设置`);
      onDataMutated?.();
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteExercise = async (exerciseId: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await deleteWorkoutExerciseApi(exerciseId);
      setStore(res.store);
      if (exerciseFilter === exerciseId) setExerciseFilter(null);
      showToast('已移除该运动项目（历史打卡已完整保留）');
      onDataMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '删除运动项目失败');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateLog = async (logId: string, patch: UpdateWorkoutLogInput) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await updateWorkoutLogApi(logId, patch);
      setStore(res.store);
      showToast('打卡记录已更新');
      onDataMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '更新记录失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteLog = async (logId: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await deleteWorkoutLogApi(logId);
      setStore(res.store);
      showToast('已删除该条打卡记录');
      onDataMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '删除记录失败');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveDailyEnergy = async (
    date: string,
    input: UpsertDailyEnergyInput
  ) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await upsertDailyEnergyApi(date, input);
      setStore(res.store);
      showToast(`已保存 ${date} 精力评分（${input.score} 分）`);
      onDataMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存精力状态失败');
    } finally {
      setBusy(false);
    }
  };

  const handleChangeHomeMetric = async (nextMode: HomeMetricMode) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await updateWorkoutPreferencesApi(nextMode);
      setStore(res.store);
      showToast('已同步更新工作台首页曲线显示');
      onDataMutated?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '切换首页曲线失败');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickBackfillDate = (isoDate: string) => {
    setCustomDate(isoDate);
    setCustomTime(isoDate === todayIso ? formatLocalClockTime() : '18:00');
    checkinSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    window.setTimeout(() => amountInputRef.current?.focus(), 180);
  };

  const openTodayEnergyForm = () => {
    const existing = effectiveStore.dailyEnergy[todayIso];
    setTodayEnergyScore(existing ? String(existing.score) : '8');
    setTodaySleepHours(
      typeof existing?.sleepHours === 'number' ? String(existing.sleepHours) : ''
    );
    setTodayEnergyNote(existing?.note ?? '');
    setTodayEnergyOpen((prev) => !prev);
  };

  const pendingEnergyActionRef = useRef<string | null>(null);
  const energyQuickActionRef = useRef<(actionId: string) => void>(() => undefined);
  energyQuickActionRef.current = (actionId: string) => {
    if (loading && !store) {
      pendingEnergyActionRef.current = actionId;
      return;
    }
    if (actionId === 'energy:checkin-today') {
      const existing = effectiveStore.dailyEnergy[todayIso];
      setTodayEnergyScore(existing ? String(existing.score) : '8');
      setTodaySleepHours(
        typeof existing?.sleepHours === 'number' ? String(existing.sleepHours) : ''
      );
      setTodayEnergyNote(existing?.note ?? '');
      setTodayEnergyOpen(true);
    } else if (actionId === 'energy:manage-exercises') {
      setManagerOpen(true);
    } else if (actionId === 'energy:refresh') {
      void loadStore(false);
    }
  };

  useEffect(() => {
    return subscribePluginQuickAction(plugin.id, (event) => {
      energyQuickActionRef.current(event.actionId);
    });
  }, [plugin.id]);

  useEffect(() => {
    if ((loading && !store) || !pendingEnergyActionRef.current) return;
    const queued = pendingEnergyActionRef.current;
    pendingEnergyActionRef.current = null;
    energyQuickActionRef.current(queued);
  }, [loading, store]);

  const handleSaveTodayEnergy = async (e: React.FormEvent) => {
    e.preventDefault();
    const score = Number.parseFloat(todayEnergyScore);
    if (!Number.isFinite(score) || score < 1 || score > 10) {
      setErrorMsg('精力分请填写 1 到 10 之间的数字');
      return;
    }
    const sleep = todaySleepHours.trim() ? Number.parseFloat(todaySleepHours) : null;
    await handleSaveDailyEnergy(todayIso, {
      score,
      sleepHours: sleep !== null && Number.isFinite(sleep) ? sleep : null,
      note: todayEnergyNote.trim() || null
    });
    setTodayEnergyOpen(false);
  };

  const estimatedCustomMinutes = useMemo(() => {
    if (!selectedExercise) return null;
    const amt = Number.parseFloat(customAmount);
    if (!Number.isFinite(amt) || amt <= 0) return null;
    if (selectedExercise.unit === '分钟') return Math.round(amt);
    if (typeof selectedExercise.minutesPerUnit === 'number' && selectedExercise.minutesPerUnit > 0) {
      return Math.max(1, Math.round(amt * selectedExercise.minutesPerUnit));
    }
    return null;
  }, [selectedExercise, customAmount]);

  if (loading && !store) {
    return (
      <div className="cz-energy-loading" role="status" aria-live="polite">
        <Loader2 size={18} className="cz-spin" aria-hidden="true" />
        <span>正在加载运动打卡与统计数据…</span>
      </div>
    );
  }

  return (
    <div className="cz-energy-wrap" aria-label="健康与精力运动打卡工作区">
      {/* Top Toolbar: Quick Actions, Home Metric Sync & Jarvis Prompts */}
      <header className="cz-energy-topbar">
        <div className="cz-energy-topbar-intro">
          <div className="cz-energy-topbar-kicker">
            <Activity size={14} aria-hidden="true" />
            <span>运动打卡 · 多维统计 · 精力复盘</span>
          </div>
          <p className="cz-muted-text">
            随时记录跑步、深蹲等每一次运动时间点与数量，图表与每日日历自动汇总。
          </p>
        </div>

        <div className="cz-energy-topbar-actions">
          <label className="cz-energy-home-sync-select">
            <span>首页曲线</span>
            <select
              aria-label="首页摘要卡片展示指标"
              value={effectiveStore.homeMetricMode}
              disabled={busy}
              onChange={(e) => void handleChangeHomeMetric(e.target.value)}
            >
              <option value="checkins">每日打卡次数</option>
              <option value="minutes">每日运动时长</option>
              <option value="energy">每日精力评分</option>
              {activeExercises.map((ex) => (
                <option key={ex.id} value={`exercise:${ex.id}`}>
                  {ex.name} ({ex.unit})
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className={`cz-btn cz-btn-compact${managerOpen ? ' is-primary' : ''}`}
            onClick={() => setManagerOpen((prev) => !prev)}
          >
            <Settings2 size={14} aria-hidden="true" />
            <span>运动项目设置</span>
          </button>

          {variant !== 'drawer' && (
            <PluginAiActionBar
              plugin={plugin}
              pack={pack}
              variant="toolbar"
              onTriggerQuickPrompt={onTriggerQuickPrompt}
            />
          )}
        </div>
      </header>

      {/* KPI Overview Strip */}
      <section className="cz-energy-kpi-grid" aria-label="运动与精力关键指标">
        <div className="cz-energy-kpi-card is-highlight">
          <span className="cz-energy-kpi-label">今日打卡</span>
          <strong className="cz-energy-kpi-value cz-mono-num">
            {kpis.todayCount} <small>次</small>
          </strong>
          <span className="cz-energy-kpi-sub">
            {kpis.todaySubtotals.length > 0
              ? kpis.todaySubtotals
                  .slice(0, 2)
                  .map((s) => `${s.exerciseName} ${formatAmount(s.totalAmount)}${s.unit}`)
                  .join(' · ')
              : '点下方档位一键记录今天'}
          </span>
        </div>

        <div className="cz-energy-kpi-card">
          <span className="cz-energy-kpi-label">
            <Flame size={13} aria-hidden="true" />
            <span>连续打卡</span>
          </span>
          <strong className="cz-energy-kpi-value cz-mono-num">
            {kpis.currentStreak} <small>天</small>
          </strong>
          <span className="cz-energy-kpi-sub">
            历史最长连续 {kpis.bestStreak} 天
          </span>
        </div>

        <div className="cz-energy-kpi-card">
          <span className="cz-energy-kpi-label">
            {range === '7d'
              ? '近 7 天累计'
              : range === '14d'
                ? '近 14 天累计'
                : range === '30d'
                  ? '近 30 天累计'
                  : '累计运动'}
          </span>
          <strong className="cz-energy-kpi-value cz-mono-num">
            {formatAmount(kpis.rangeMinutes >= 10 ? Math.round(kpis.rangeMinutes) : kpis.rangeMinutes)} <small>分钟</small>
          </strong>
          <span className="cz-energy-kpi-sub">
            活跃 {kpis.rangeActiveDays} 天 · 共 {kpis.rangeCount} 次打卡
          </span>
        </div>

        <button
          type="button"
          className="cz-energy-kpi-card is-interactive"
          onClick={openTodayEnergyForm}
          aria-expanded={todayEnergyOpen}
        >
          <span className="cz-energy-kpi-label">
            <Sparkles size={13} aria-hidden="true" />
            <span>今日精力状态</span>
          </span>
          <strong className="cz-energy-kpi-value cz-mono-num">
            {kpis.todayEnergyScore !== null ? (
              <>
                {kpis.todayEnergyScore} <small>分</small>
              </>
            ) : (
              <span className="cz-energy-kpi-placeholder">点击打分</span>
            )}
          </strong>
          <span className="cz-energy-kpi-sub">
            {effectiveStore.dailyEnergy[todayIso]?.note || '记录今日睡眠与精神状态'}
          </span>
        </button>
      </section>

      {/* Expandable Today Energy Quick Score Form */}
      {todayEnergyOpen && (
        <form className="cz-energy-inline-panel" onSubmit={handleSaveTodayEnergy}>
          <div className="cz-energy-inline-panel-row">
            <label className="cz-energy-compact-field">
              <span>今日精力 (1–10)</span>
              <input
                type="number"
                className="cz-mono-num"
                min="1"
                max="10"
                step="0.5"
                value={todayEnergyScore}
                onChange={(e) => setTodayEnergyScore(e.target.value)}
              />
            </label>
            <label className="cz-energy-compact-field">
              <span>昨晚睡眠 (小时)</span>
              <input
                type="number"
                className="cz-mono-num"
                min="0"
                max="24"
                step="0.5"
                placeholder="如 7.5"
                value={todaySleepHours}
                onChange={(e) => setTodaySleepHours(e.target.value)}
              />
            </label>
            <label className="cz-energy-compact-field is-grow">
              <span>状态简记</span>
              <input
                type="text"
                maxLength={160}
                placeholder="如：晨跑后全天头脑很清醒"
                value={todayEnergyNote}
                onChange={(e) => setTodayEnergyNote(e.target.value)}
              />
            </label>
          </div>
          <div className="cz-energy-inline-panel-actions">
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => setTodayEnergyOpen(false)}
            >
              取消
            </button>
            <button
              type="submit"
              className="cz-btn cz-btn-compact is-primary"
              disabled={busy}
            >
              保存今日精力
            </button>
          </div>
        </form>
      )}

      {/* Expandable Exercise Manager */}
      {managerOpen && (
        <ExerciseManagerPanel
          exercises={activeExercises}
          busy={busy}
          onCreate={handleCreateExercise}
          onUpdate={handleUpdateExercise}
          onDelete={handleDeleteExercise}
          onClose={() => setManagerOpen(false)}
        />
      )}

      {/* Feedback Banner */}
      {errorMsg && (
        <div className="cz-energy-banner is-error" role="alert">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)}>
            关闭
          </button>
        </div>
      )}

      {toast && (
        <div className="cz-energy-banner is-ok" role="status" aria-live="polite">
          <span className="cz-energy-banner-copy">
            <Check size={14} aria-hidden="true" />
            <span>{toast.text}</span>
          </span>
          {toast.undoLogId && (
            <button
              type="button"
              className="cz-energy-undo-btn"
              disabled={busy}
              onClick={() => void handleUndoLog(toast.undoLogId!)}
            >
              <RotateCcw size={12} aria-hidden="true" />
              <span>撤销</span>
            </button>
          )}
        </div>
      )}

      {/* Quick Check-in Studio */}
      <section
        ref={checkinSectionRef}
        className="cz-energy-checkin-card"
        aria-label="快速运动打卡台"
      >
        <div className="cz-energy-checkin-head">
          <div className="cz-energy-checkin-title">
            <Zap size={16} aria-hidden="true" />
            <h3>快速运动打卡</h3>
          </div>
          {selectedExercise && (
            <span className="cz-energy-checkin-today-badge cz-mono-num">
              今日 {selectedExercise.name}：
              <strong>
                {formatAmount(todayAmountByExercise.get(selectedExercise.id) ?? 0)}{' '}
                {selectedExercise.unit}
              </strong>
              {typeof selectedExercise.dailyTarget === 'number' && (
                <> / 目标 {formatAmount(selectedExercise.dailyTarget)} {selectedExercise.unit}</>
              )}
            </span>
          )}
        </div>

        {/* Exercise Selector Pills */}
        <div className="cz-energy-exercise-pills" role="tablist" aria-label="选择运动项目">
          {activeExercises.map((ex) => {
            const active = selectedExercise?.id === ex.id;
            const doneToday = todayAmountByExercise.get(ex.id) ?? 0;
            const targetPct =
              typeof ex.dailyTarget === 'number' && ex.dailyTarget > 0
                ? Math.min(100, Math.round((doneToday / ex.dailyTarget) * 100))
                : 0;
            return (
              <button
                key={ex.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`cz-energy-ex-pill${active ? ' is-active' : ''}`}
                style={{ '--ex-color': ex.color ?? '#359463' } as React.CSSProperties}
                onClick={() => setSelectedExerciseId(ex.id)}
              >
                <span className="cz-energy-dot" style={{ backgroundColor: ex.color ?? '#359463' }} />
                <span className="cz-energy-ex-pill-name">{ex.name}</span>
                {doneToday > 0 && (
                  <span className="cz-energy-ex-pill-done cz-mono-num">
                    {formatAmount(doneToday)}
                    {ex.unit}
                  </span>
                )}
                {targetPct > 0 && (
                  <span
                    className="cz-energy-ex-pill-bar"
                    style={{ width: `${targetPct}%` }}
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
          <button
            type="button"
            className="cz-energy-ex-pill is-add"
            onClick={() => setManagerOpen(true)}
          >
            <Plus size={14} aria-hidden="true" />
            <span>自定义运动</span>
          </button>
        </div>

        {/* 1-Click Instant Check-in Presets */}
        {selectedExercise && (
          <div className="cz-energy-instant-row" aria-label={`${selectedExercise.name}一键快捷打卡`}>
            <span className="cz-energy-instant-label">点一下立即打卡：</span>
            <div className="cz-energy-instant-buttons">
              {selectedExercise.quickPresets.map((presetVal) => (
                <button
                  key={presetVal}
                  type="button"
                  className="cz-energy-preset-btn cz-mono-num"
                  style={
                    { '--ex-color': selectedExercise.color ?? '#359463' } as React.CSSProperties
                  }
                  disabled={busy}
                  onClick={() => void handleInstantCheckin(selectedExercise.id, presetVal)}
                >
                  <Zap size={12} aria-hidden="true" />
                  <span>
                    +{formatAmount(presetVal)} {selectedExercise.unit}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Precise Custom Amount + Timestamp Form */}
        {selectedExercise && (
          <form className="cz-energy-custom-form" onSubmit={handleCustomSubmit}>
            <div className="cz-energy-custom-field is-amount">
              <label htmlFor="energy-amount-input">数量</label>
              <div className="cz-energy-input-suffix">
                <input
                  id="energy-amount-input"
                  ref={amountInputRef}
                  type="number"
                  className="cz-mono-num"
                  step="any"
                  min="0.01"
                  placeholder={`如 ${selectedExercise.quickPresets[0] ?? 10}`}
                  value={customAmount}
                  onChange={(e) => setCustomAmount(e.target.value)}
                />
                <span>{selectedExercise.unit}</span>
              </div>
            </div>

            <div className="cz-energy-custom-field">
              <label htmlFor="energy-date-input">日期</label>
              <input
                id="energy-date-input"
                type="date"
                className="cz-mono-num"
                value={customDate}
                onChange={(e) => setCustomDate(e.target.value)}
              />
            </div>

            <div className="cz-energy-custom-field is-time">
              <label htmlFor="energy-time-input">时间点</label>
              <div className="cz-energy-time-wrap">
                <input
                  id="energy-time-input"
                  type="time"
                  className="cz-mono-num"
                  value={customTime}
                  onChange={(e) => setCustomTime(e.target.value)}
                />
                <button
                  type="button"
                  className="cz-energy-now-btn"
                  title="填入当前时间"
                  onClick={() => {
                    setCustomDate(todayIso);
                    setCustomTime(formatLocalClockTime());
                  }}
                >
                  <Clock size={12} aria-hidden="true" />
                  <span>此刻</span>
                </button>
              </div>
            </div>

            <div className="cz-energy-custom-field is-duration">
              <label htmlFor="energy-duration-input">耗时(分)</label>
              <input
                id="energy-duration-input"
                type="number"
                className="cz-mono-num"
                step="any"
                min="0"
                placeholder={
                  estimatedCustomMinutes ? `约 ${estimatedCustomMinutes}` : '可选'
                }
                value={customDuration}
                onChange={(e) => setCustomDuration(e.target.value)}
              />
            </div>

            <div className="cz-energy-custom-field is-note">
              <label htmlFor="energy-note-input">备注</label>
              <input
                id="energy-note-input"
                type="text"
                maxLength={160}
                placeholder="配速、组数或体感（可选）"
                value={customNote}
                onChange={(e) => setCustomNote(e.target.value)}
              />
            </div>

            <button
              type="submit"
              className="cz-energy-primary-cta cz-energy-submit-btn"
              disabled={busy}
            >
              <Plus size={17} strokeWidth={2.5} aria-hidden="true" />
              <span>记录打卡</span>
            </button>
          </form>
        )}
      </section>

      {/* Multi-Dimensional ECharts Analytics */}
      <EnergyAnalyticsPanel
        store={effectiveStore}
        todayIso={todayIso}
        range={range}
        onRangeChange={setRange}
        exerciseFilter={exerciseFilter}
        onExerciseFilterChange={setExerciseFilter}
        rangeSubtotals={kpis.rangeSubtotals}
        selectedDate={selectedDate}
        onSelectDate={setSelectedDate}
      />

      {/* Monthly Calendar + Daily Detailed Timestamp Timeline */}
      <DailyCalendarTimeline
        store={effectiveStore}
        todayIso={todayIso}
        selectedDate={selectedDate}
        busy={busy}
        onSelectDate={setSelectedDate}
        onQuickBackfillDate={handleQuickBackfillDate}
        onUpdateLog={handleUpdateLog}
        onDeleteLog={handleDeleteLog}
        onSaveDailyEnergy={handleSaveDailyEnergy}
      />
    </div>
  );
};

export default EnergyLabWorkspace;
