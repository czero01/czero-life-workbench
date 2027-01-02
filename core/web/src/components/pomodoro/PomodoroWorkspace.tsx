import {
  Bell,
  Coffee,
  Flame,
  Pause,
  Play,
  RotateCcw,
  Send,
  Settings,
  SkipForward,
  Volume2,
  VolumeX,
  Zap
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MoldMutationHandler } from '../../../../molds/types.js';
import type { HeatmapStreakPayload } from '../../../../schema/molds.js';
import type { ResolvedPlugin } from '../../../../schema/plugin.js';
import type { ResolvedPack } from '../../../../schema/workbench.js';
import { fetchNotificationsStatus } from '../../hooks/useNotificationApi.js';
import {
  cancelPluginNotificationApi,
  sendPluginNotificationApi
} from '../../hooks/usePluginApi.js';
import { subscribePluginQuickAction } from '../../utils/pluginQuickAction.js';
import { isTauriDesktop } from '../../utils/desktopBridge.js';
import { PluginAiActionBar } from '../PluginAiActionBar.js';
import type { PluginQuickPromptPayload } from '../PluginWorkspaceHost.js';
import '../../styles/pomodoro.css';

export interface PomodoroWorkspaceProps {
  plugin: ResolvedPlugin;
  pack?: ResolvedPack | null;
  variant?: 'cabin' | 'drawer';
  onMutateCard?: MoldMutationHandler;
  onOpenNotifications?: () => void;
  onTriggerQuickPrompt?: (payload: PluginQuickPromptPayload) => void;
}

type PomodoroPhase = 'focus' | 'short-break' | 'long-break';

interface SessionLogItem {
  id: string;
  phase: PomodoroPhase;
  task: string;
  durationSec: number;
  finishedAt: string;
}

const SCHEDULE_ID = 'active-timer';
const RING_RADIUS = 104;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function getTodayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.ceil(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function playGentleChime(): void {
  if (typeof window === 'undefined') return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return;
  try {
    const ctx = new AudioCtx();
    const notes = [587.33, 880]; // D5 -> A5 gentle two-tone chime
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.16;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.6);
    });
    window.setTimeout(() => void ctx.close().catch(() => undefined), 1200);
  } catch {
    // Ignore autoplay restriction if user hasn't interacted yet
  }
}

function readNumericSetting(plugin: ResolvedPlugin, key: string, fallback: number): number {
  const raw =
    plugin.settings?.[key] ??
    plugin.manifest.slots.settingsSchema.find((f) => f.key === key)?.defaultValue;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.min(180, Math.round(raw));
  }
  return fallback;
}

export const PomodoroWorkspace: React.FC<PomodoroWorkspaceProps> = ({
  plugin,
  pack,
  variant = 'cabin',
  onMutateCard,
  onOpenNotifications,
  onTriggerQuickPrompt
}) => {
  const focusMinutes = readNumericSetting(plugin, 'focusMinutes', 25);
  const shortBreakMinutes = readNumericSetting(plugin, 'shortBreakMinutes', 5);
  const longBreakMinutes = readNumericSetting(plugin, 'longBreakMinutes', 15);
  const notifyOnBreakEnd = plugin.settings?.notifyOnBreakEnd !== false;

  const [phase, setPhase] = useState<PomodoroPhase>('focus');
  const [durationSec, setDurationSec] = useState<number>(focusMinutes * 60);
  const [remainingSec, setRemainingSec] = useState<number>(focusMinutes * 60);
  const [running, setRunning] = useState<boolean>(false);
  const [taskTitle, setTaskTitle] = useState<string>('');
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [completedInCycle, setCompletedInCycle] = useState<number>(0);
  const [recentSessions, setRecentSessions] = useState<SessionLogItem[]>([]);
  const [readyChannelCount, setReadyChannelCount] = useState<number | null>(null);
  const [serverScheduledAt, setServerScheduledAt] = useState<string | null>(null);
  const [sendingTest, setSendingTest] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'info' | 'error';
    text: string;
  } | null>(null);

  const targetEndMsRef = useRef<number | null>(null);
  const serverScheduledRef = useRef<boolean>(false);
  const completingRef = useRef<boolean>(false);

  const logCard = useMemo(() => {
    return pack?.cards.find((c) => c.mold === 'heatmap-streak') ?? null;
  }, [pack]);

  const heatmapData = (logCard?.data ?? null) as HeatmapStreakPayload | null;
  const todayYmd = getTodayYmd();
  const todayCompletedCount = useMemo(() => {
    const entry = heatmapData?.entries?.find((e) => e.date === todayYmd);
    return entry?.count ?? 0;
  }, [heatmapData, todayYmd]);

  useEffect(() => {
    let cancelled = false;
    void fetchNotificationsStatus()
      .then((snap) => {
        if (!cancelled) {
          setReadyChannelCount(snap.readyChannelCount);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const buildCompletionMessage = useCallback(
    (finishedPhase: PomodoroPhase, totalSec: number, task: string) => {
      const labelDuration =
        totalSec < 60 ? `${totalSec} 秒` : `${Math.max(1, Math.round(totalSec / 60))} 分钟`;
      const cleanTask = task.trim();
      if (finishedPhase === 'focus') {
        return {
          title: cleanTask ? `🍅 番茄专注完成：${cleanTask}` : '🍅 本轮番茄专注已完成',
          body: cleanTask
            ? `已完成 ${labelDuration} 专注「${cleanTask}」，起来活动一下、喝口水休息 ${shortBreakMinutes} 分钟吧。`
            : `已完成 ${labelDuration} 深度专注，建议休息 ${shortBreakMinutes} 分钟恢复精力。`,
          level: 'success' as const,
          category: 'pomodoro-focus'
        };
      }
      return {
        title: finishedPhase === 'long-break' ? '🌿 长休息结束，准备开启新一轮专注' : '☕ 短休息结束，回到专注状态',
        body: cleanTask
          ? `${labelDuration} 休息结束，可以继续推进「${cleanTask}」啦。`
          : `${labelDuration} 休息结束，点击开始下一轮番茄专注吧。`,
        level: 'warning' as const,
        category: 'pomodoro-break'
      };
    },
    [shortBreakMinutes]
  );

  const recordFocusCompletionToCard = useCallback(
    async (task: string) => {
      if (!onMutateCard || !logCard) return;
      const base: HeatmapStreakPayload = heatmapData ?? {
        title: '专注番茄记录',
        unitLabel: '个番茄',
        currentStreak: 0,
        bestStreak: 0,
        targetPerDay: 4,
        entries: []
      };
      const today = getTodayYmd();
      const existingEntries = Array.isArray(base.entries) ? [...base.entries] : [];
      const idx = existingEntries.findIndex((e) => e.date === today);
      const nextCount = idx >= 0 ? existingEntries[idx].count + 1 : 1;
      const target = base.targetPerDay || 4;
      const ratio = nextCount / target;
      const level: 0 | 1 | 2 | 3 | 4 =
        nextCount <= 0 ? 0 : ratio >= 1 ? 4 : ratio >= 0.75 ? 3 : ratio >= 0.5 ? 2 : 1;
      const note = task.trim() ? `最近完成：${task.trim().slice(0, 60)}` : existingEntries[idx]?.note;

      if (idx >= 0) {
        existingEntries[idx] = { ...existingEntries[idx], count: nextCount, level, ...(note ? { note } : {}) };
      } else {
        existingEntries.push({ date: today, count: nextCount, level, ...(note ? { note } : {}) });
      }
      existingEntries.sort((a, b) => a.date.localeCompare(b.date));

      const nextStreak = idx >= 0 ? Math.max(1, base.currentStreak || 1) : (base.currentStreak || 0) + 1;
      const nextBest = Math.max(base.bestStreak ?? 0, nextStreak);

      try {
        await onMutateCard(plugin.id, logCard.id, 'replace', {
          ...base,
          currentStreak: nextStreak,
          bestStreak: nextBest,
          entries: existingEntries
        });
      } catch {
        // Non-fatal: keep timer UX smooth even if card write failed
      }
    },
    [heatmapData, logCard, onMutateCard, plugin.id]
  );

  const cancelServerTimer = useCallback(async () => {
    if (!serverScheduledRef.current) return;
    serverScheduledRef.current = false;
    setServerScheduledAt(null);
    await cancelPluginNotificationApi(plugin.id, SCHEDULE_ID).catch(() => undefined);
  }, [plugin.id]);

  const finishCurrentPhase = useCallback(
    async (skipped = false) => {
      if (completingRef.current) return;
      completingRef.current = true;
      setRunning(false);
      targetEndMsRef.current = null;

      const finishedPhase = phase;
      const finishedDuration = durationSec;
      const cleanTask = taskTitle.trim();

      if (skipped) {
        await cancelServerTimer();
      } else {
        if (soundEnabled) {
          playGentleChime();
        }
        const shouldNotify = finishedPhase === 'focus' || notifyOnBreakEnd;
        const alreadyScheduledOnServer = serverScheduledRef.current;
        serverScheduledRef.current = false;
        setServerScheduledAt(null);

        if (shouldNotify && !alreadyScheduledOnServer) {
          // Fallback immediate kernel notify if server scheduling wasn't active
          const msg = buildCompletionMessage(finishedPhase, finishedDuration, cleanTask);
          try {
            const res = await sendPluginNotificationApi(plugin.id, {
              ...msg,
              force: true
            });
            setFeedback({
              type: 'ok',
              text:
                (res.sentCount ?? 0) > 0
                  ? `✓ ${msg.title} · 已通过内核通知接口推送至 ${res.sentCount} 个通道`
                  : `✓ ${msg.title}`
            });
          } catch (err) {
            setFeedback({
              type: 'error',
              text: err instanceof Error ? err.message : '内核通知发送失败'
            });
          }
        } else if (shouldNotify) {
          const msg = buildCompletionMessage(finishedPhase, finishedDuration, cleanTask);
          setFeedback({
            type: 'ok',
            text: `✓ ${msg.title} · 已由内核定时通知触发多端提醒`
          });
        }

        setRecentSessions((prev) =>
          [
            {
              id: `pomo-${Date.now().toString(36)}`,
              phase: finishedPhase,
              task: cleanTask || (finishedPhase === 'focus' ? '番茄专注' : '休息恢复'),
              durationSec: finishedDuration,
              finishedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false })
            },
            ...prev
          ].slice(0, 8)
        );

        if (finishedPhase === 'focus') {
          void recordFocusCompletionToCard(cleanTask);
        }
      }

      // Advance phase automatically (ready to start next phase)
      if (finishedPhase === 'focus') {
        const nextCount = skipped ? completedInCycle : completedInCycle + 1;
        setCompletedInCycle(nextCount);
        const nextPhase: PomodoroPhase =
          nextCount > 0 && nextCount % 4 === 0 ? 'long-break' : 'short-break';
        const nextSec = (nextPhase === 'long-break' ? longBreakMinutes : shortBreakMinutes) * 60;
        setPhase(nextPhase);
        setDurationSec(nextSec);
        setRemainingSec(nextSec);
      } else {
        setPhase('focus');
        setDurationSec(focusMinutes * 60);
        setRemainingSec(focusMinutes * 60);
      }

      completingRef.current = false;
    },
    [
      buildCompletionMessage,
      cancelServerTimer,
      completedInCycle,
      durationSec,
      focusMinutes,
      longBreakMinutes,
      notifyOnBreakEnd,
      phase,
      plugin.id,
      recordFocusCompletionToCard,
      shortBreakMinutes,
      soundEnabled,
      taskTitle
    ]
  );

  useEffect(() => {
    if (!running) return;
    const tick = () => {
      if (targetEndMsRef.current === null) return;
      const diffSec = Math.max(0, Math.ceil((targetEndMsRef.current - Date.now()) / 1000));
      setRemainingSec(diffSec);
      if (diffSec <= 0) {
        void finishCurrentPhase(false);
      }
    };
    tick();
    const interval = window.setInterval(tick, 250);
    return () => window.clearInterval(interval);
  }, [running, finishCurrentPhase]);

  const handleStart = async () => {
    const startSec = remainingSec > 0 ? remainingSec : durationSec;
    const delayMs = Math.max(1000, startSec * 1000);
    targetEndMsRef.current = Date.now() + delayMs;
    setRemainingSec(startSec);
    setRunning(true);
    setFeedback(null);

    const shouldNotify = phase === 'focus' || notifyOnBreakEnd;
    if (shouldNotify) {
      const msg = buildCompletionMessage(phase, durationSec, taskTitle);
      try {
        const scheduled = await sendPluginNotificationApi(plugin.id, {
          ...msg,
          delayMs,
          scheduleId: SCHEDULE_ID,
          force: true
        });
        if (scheduled.scheduled) {
          serverScheduledRef.current = true;
          setServerScheduledAt(scheduled.schedule?.deliverAt ?? null);
          setFeedback({
            type: 'info',
            text: isTauriDesktop()
              ? '已向工作台内核预约到点通知（即使关闭窗口到托盘也会准时推送桌面/手机）。'
              : '已向工作台内核预约到点通知（即使关闭浏览器标签页也会准时推送桌面/手机）。'
          });
        }
      } catch {
        // If scheduling fails (e.g. offline/test), fallback to immediate notification at 00:00
        serverScheduledRef.current = false;
        setServerScheduledAt(null);
      }
    }
  };

  const handlePause = async () => {
    if (targetEndMsRef.current !== null) {
      const left = Math.max(1, Math.ceil((targetEndMsRef.current - Date.now()) / 1000));
      setRemainingSec(left);
    }
    targetEndMsRef.current = null;
    setRunning(false);
    await cancelServerTimer();
    setFeedback({ type: 'info', text: '已暂停计时，并取消本次内核定时通知预约。' });
  };

  const handleReset = async () => {
    targetEndMsRef.current = null;
    setRunning(false);
    setRemainingSec(durationSec);
    await cancelServerTimer();
    setFeedback(null);
  };

  const switchPhase = (nextPhase: PomodoroPhase, customSec?: number) => {
    targetEndMsRef.current = null;
    setRunning(false);
    const sec =
      customSec ??
      (nextPhase === 'focus'
        ? focusMinutes * 60
        : nextPhase === 'short-break'
          ? shortBreakMinutes * 60
          : longBreakMinutes * 60);
    setPhase(nextPhase);
    setDurationSec(sec);
    setRemainingSec(sec);
    setFeedback(null);
    void cancelServerTimer();
  };

  const startPhaseImmediately = async (nextPhase: PomodoroPhase) => {
    const sec =
      nextPhase === 'focus'
        ? focusMinutes * 60
        : nextPhase === 'short-break'
          ? shortBreakMinutes * 60
          : longBreakMinutes * 60;
    const delayMs = Math.max(1000, sec * 1000);
    await cancelServerTimer();
    setPhase(nextPhase);
    setDurationSec(sec);
    setRemainingSec(sec);
    targetEndMsRef.current = Date.now() + delayMs;
    setRunning(true);
    setFeedback(null);

    const shouldNotify = nextPhase === 'focus' || notifyOnBreakEnd;
    if (shouldNotify) {
      const msg = buildCompletionMessage(nextPhase, sec, taskTitle);
      try {
        const scheduled = await sendPluginNotificationApi(plugin.id, {
          ...msg,
          delayMs,
          scheduleId: SCHEDULE_ID,
          force: true
        });
        if (scheduled.scheduled) {
          serverScheduledRef.current = true;
          setServerScheduledAt(scheduled.schedule?.deliverAt ?? null);
          setFeedback({
            type: 'info',
            text: isTauriDesktop()
              ? '已向工作台内核预约到点通知（即使关闭窗口到托盘也会准时推送桌面/手机）。'
              : '已向工作台内核预约到点通知（即使关闭浏览器标签页也会准时推送桌面/手机）。'
          });
        }
      } catch {
        serverScheduledRef.current = false;
        setServerScheduledAt(null);
      }
    }
  };

  const pomodoroQuickActionRef = useRef<(actionId: string) => void>(() => undefined);
  pomodoroQuickActionRef.current = (actionId: string) => {
    if (actionId === 'pomodoro:start-focus') {
      void startPhaseImmediately('focus');
    } else if (actionId === 'pomodoro:start-short-break') {
      void startPhaseImmediately('short-break');
    } else if (actionId === 'pomodoro:reset') {
      void handleReset();
    }
  };

  useEffect(() => {
    return subscribePluginQuickAction(plugin.id, (event) => {
      pomodoroQuickActionRef.current(event.actionId);
    });
  }, [plugin.id]);

  const handleSendImmediateTestNotify = async () => {
    setSendingTest(true);
    setFeedback(null);
    try {
      const msg = buildCompletionMessage('focus', durationSec, taskTitle || '测试番茄任务');
      const res = await sendPluginNotificationApi(plugin.id, {
        ...msg,
        force: true
      });
      if ((res.sentCount ?? 0) > 0) {
        setFeedback({
          type: 'ok',
          text: `✓ 已通过插件内核接口（/api/plugins/core-pomodoro/notify）推送至 ${res.sentCount} 个通道！`
        });
      } else {
        setFeedback({
          type: 'info',
          text: '内核接口调用成功，但当前没有已启用的通知通道，请先在「设置 → 多端消息通知」开启。'
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '发送番茄通知失败'
      });
    } finally {
      setSendingTest(false);
    }
  };

  const progress = durationSec > 0 ? Math.min(1, Math.max(0, 1 - remainingSec / durationSec)) : 0;
  const dashOffset = RING_CIRCUMFERENCE * (1 - progress);
  const isBreak = phase !== 'focus';

  return (
    <div className="cz-pomo-wrap" aria-label="番茄专注工作区">
      {variant !== 'drawer' && (
        <div className="cz-pomo-ai-row">
          <PluginAiActionBar
            plugin={plugin}
            pack={pack}
            variant="toolbar"
            onTriggerQuickPrompt={onTriggerQuickPrompt}
          />
        </div>
      )}

      {/* Main Timer Card */}
      <section className="cz-pomo-main-card">
        <div className="cz-pomo-phase-tabs" role="tablist" aria-label="番茄阶段">
          <button
            type="button"
            role="tab"
            aria-selected={phase === 'focus'}
            className={`cz-pomo-phase-btn${phase === 'focus' ? ' is-active' : ''}`}
            onClick={() => void switchPhase('focus')}
          >
            <Flame size={14} aria-hidden="true" />
            <span>专注 {focusMinutes}m</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={phase === 'short-break'}
            className={`cz-pomo-phase-btn${phase === 'short-break' ? ' is-active' : ''}`}
            onClick={() => void switchPhase('short-break')}
          >
            <Coffee size={14} aria-hidden="true" />
            <span>短休息 {shortBreakMinutes}m</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={phase === 'long-break'}
            className={`cz-pomo-phase-btn${phase === 'long-break' ? ' is-active' : ''}`}
            onClick={() => void switchPhase('long-break')}
          >
            <Coffee size={14} aria-hidden="true" />
            <span>长休息 {longBreakMinutes}m</span>
          </button>
        </div>

        <div className="cz-pomo-dial-stage">
          <div className="cz-pomo-ring-box">
            <svg className="cz-pomo-ring-svg" viewBox="0 0 236 236" aria-hidden="true">
              <circle className="cz-pomo-ring-track" cx="118" cy="118" r={RING_RADIUS} />
              <circle
                className={`cz-pomo-ring-progress${isBreak ? ' is-break' : ''}`}
                cx="118"
                cy="118"
                r={RING_RADIUS}
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={dashOffset}
              />
            </svg>
            <div className="cz-pomo-dial-center">
              <div className="cz-pomo-time cz-mono-num" aria-live="off">
                {formatClock(remainingSec)}
              </div>
              <span className="cz-pomo-phase-caption">
                {phase === 'focus'
                  ? running
                    ? '深度专注中…'
                    : '准备开始专注'
                  : running
                    ? '放松休息中…'
                    : '准备休息恢复'}
              </span>
            </div>
          </div>

          <input
            type="text"
            className="cz-pomo-task-input"
            aria-label="当前专注任务名称"
            value={taskTitle}
            onChange={(e) => setTaskTitle(e.target.value)}
            maxLength={60}
            placeholder="输入本轮专注事项（可选，将附带在结束通知中）"
          />

          <div className="cz-pomo-controls">
            {running ? (
              <button
                type="button"
                className="cz-btn cz-pomo-main-btn"
                onClick={() => void handlePause()}
              >
                <Pause size={15} aria-hidden="true" />
                <span>暂停</span>
              </button>
            ) : (
              <button
                type="button"
                className="cz-btn is-primary cz-pomo-main-btn"
                onClick={() => void handleStart()}
              >
                <Play size={15} aria-hidden="true" />
                <span>{remainingSec < durationSec && remainingSec > 0 ? '继续计时' : '开始专注'}</span>
              </button>
            )}

            <button
              type="button"
              className="cz-btn"
              onClick={() => void handleReset()}
              title="重置当前倒计时"
            >
              <RotateCcw size={15} aria-hidden="true" />
              <span>重置</span>
            </button>

            <button
              type="button"
              className="cz-btn"
              onClick={() => void finishCurrentPhase(true)}
              title="跳过当前阶段"
            >
              <SkipForward size={15} aria-hidden="true" />
              <span>跳过</span>
            </button>

            <button
              type="button"
              className="cz-btn"
              aria-label={soundEnabled ? '关闭结束提示音' : '开启结束提示音'}
              onClick={() => setSoundEnabled((prev) => !prev)}
            >
              {soundEnabled ? <Volume2 size={15} /> : <VolumeX size={15} />}
            </button>
          </div>

          <div className="cz-pomo-presets" aria-label="快捷时长预设">
            <button
              type="button"
              className="cz-pomo-preset-pill is-test"
              onClick={() => void switchPhase('focus', 5)}
            >
              <Zap size={11} style={{ verticalAlign: -1, marginRight: 3 }} aria-hidden="true" />
              5 秒快速体验
            </button>
            <button
              type="button"
              className="cz-pomo-preset-pill is-test"
              onClick={() => void switchPhase('focus', 10)}
            >
              10 秒体验
            </button>
            <button
              type="button"
              className="cz-pomo-preset-pill"
              onClick={() => void switchPhase('focus', 15 * 60)}
            >
              15 分钟
            </button>
            <button
              type="button"
              className="cz-pomo-preset-pill"
              onClick={() => void switchPhase('focus', 25 * 60)}
            >
              25 分钟
            </button>
            <button
              type="button"
              className="cz-pomo-preset-pill"
              onClick={() => void switchPhase('focus', 45 * 60)}
            >
              45 分钟
            </button>
          </div>
        </div>

        {feedback && (
          <div
            className={`cz-wizard-result-banner ${
              feedback.type === 'ok' ? 'is-ok' : feedback.type === 'error' ? 'is-error' : 'is-warn'
            }`}
            role="status"
          >
            <p>{feedback.text}</p>
          </div>
        )}
      </section>

      {/* Right Column: Stats & Kernel Notification Bridge */}
      <aside className="cz-pomo-side-card">
        <div className="cz-pomo-stat-grid">
          <div className="cz-pomo-stat-tile">
            <span className="cz-pomo-stat-value cz-mono-num">{todayCompletedCount}</span>
            <span className="cz-pomo-stat-label">今日已完成番茄</span>
          </div>
          <div className="cz-pomo-stat-tile">
            <span className="cz-pomo-stat-value cz-mono-num">
              {heatmapData?.currentStreak ?? 0} 天
            </span>
            <span className="cz-pomo-stat-label">连续专注打卡</span>
          </div>
        </div>

        <div className="cz-pomo-notify-box">
          <div className="cz-pomo-notify-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Bell size={15} aria-hidden="true" />
              <span>内核多端通知联动</span>
            </span>
            <span className="cz-badge">
              {readyChannelCount === null
                ? '检测中…'
                : `已就绪 ${readyChannelCount} 通道`}
            </span>
          </div>
          <p className="cz-muted-text" style={{ margin: 0, fontSize: '0.8rem', lineHeight: 1.5 }}>
            本插件已声明 <code>notifications:send</code> 权限，开始计时自动向内核预约定时提醒，
            <strong>
              {isTauriDesktop() ? '关闭窗口到托盘到点照样响' : '关掉浏览器标签页到点照样响'}
            </strong>。
            {serverScheduledAt && (
              <>
                <br />
                已预约推送时刻：
                <span className="cz-mono-num">
                  {new Date(serverScheduledAt).toLocaleTimeString('zh-CN', { hour12: false })}
                </span>
              </>
            )}
          </p>
          <div className="cz-pomo-side-actions">
            <button
              type="button"
              className="cz-btn cz-btn-compact is-primary"
              disabled={sendingTest}
              onClick={() => void handleSendImmediateTestNotify()}
            >
              <Send size={13} aria-hidden="true" />
              <span>{sendingTest ? '推送中…' : '立即试推一条通知'}</span>
            </button>
            {onOpenNotifications && (
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                onClick={onOpenNotifications}
              >
                <Settings size={13} aria-hidden="true" />
                <span>配置通知通道</span>
              </button>
            )}
          </div>
        </div>

        <div>
          <h4 style={{ margin: '0 0 8px', fontSize: '0.86rem' }}>本次会话记录</h4>
          {recentSessions.length === 0 ? (
            <p className="cz-muted-text" style={{ margin: 0, fontSize: '0.8rem' }}>
              点上方「5 秒快速体验 → 开始专注」，5 秒后即可体验全端到期提醒与自动打卡。
            </p>
          ) : (
            <ul className="cz-pomo-recent-list">
              {recentSessions.map((item) => (
                <li key={item.id} className="cz-pomo-recent-item">
                  <span>
                    {item.phase === 'focus' ? '🍅' : '☕'} {item.task}
                  </span>
                  <span className="cz-muted-text cz-mono-num">{item.finishedAt}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
};

export default PomodoroWorkspace;
