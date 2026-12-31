import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import {
  buildDailyDetail,
  buildExerciseMap,
  buildMonthCalendarGrid,
  formatAmount,
  parseIsoDateToLocalNoon,
  resolveExerciseColor
} from '../../../../energy/analytics.js';
import type {
  UpdateWorkoutLogInput,
  UpsertDailyEnergyInput,
  WorkoutLogEntry,
  WorkoutStore
} from '../../../../energy/types.js';

export interface DailyCalendarTimelineProps {
  store: WorkoutStore;
  todayIso: string;
  selectedDate: string;
  busy: boolean;
  onSelectDate: (isoDate: string) => void;
  onQuickBackfillDate: (isoDate: string) => void;
  onUpdateLog: (logId: string, patch: UpdateWorkoutLogInput) => Promise<void>;
  onDeleteLog: (logId: string) => Promise<void>;
  onSaveDailyEnergy: (date: string, input: UpsertDailyEnergyInput) => Promise<void>;
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function formatDateHeading(isoDate: string, todayIso: string): string {
  const dt = parseIsoDateToLocalNoon(isoDate);
  const wd = WEEKDAY_NAMES[dt.getDay()] ?? '';
  const suffix = isoDate === todayIso ? ' · 今天' : '';
  return `${isoDate} · ${wd}${suffix}`;
}

export const DailyCalendarTimeline: React.FC<DailyCalendarTimelineProps> = ({
  store,
  todayIso,
  selectedDate,
  busy,
  onSelectDate,
  onQuickBackfillDate,
  onUpdateLog,
  onDeleteLog,
  onSaveDailyEnergy
}) => {
  const [viewMonth, setViewMonth] = useState<{ year: number; month: number }>(() => {
    const [y, m] = selectedDate.split('-').map((n) => Number.parseInt(n, 10));
    return { year: y || 2026, month: m || 12 };
  });

  // Keep calendar month synchronized when user clicks a chart point from another month
  useEffect(() => {
    const [y, m] = selectedDate.split('-').map((n) => Number.parseInt(n, 10));
    if (y && m) {
      setViewMonth((prev) =>
        prev.year === y && prev.month === m ? prev : { year: y, month: m }
      );
    }
  }, [selectedDate]);

  const exerciseMap = useMemo(
    () => buildExerciseMap(store.exercises),
    [store.exercises]
  );

  const calendarCells = useMemo(
    () => buildMonthCalendarGrid(store, viewMonth.year, viewMonth.month, todayIso),
    [store, viewMonth.year, viewMonth.month, todayIso]
  );

  const detail = useMemo(
    () => buildDailyDetail(store, selectedDate),
    [store, selectedDate]
  );

  // Inline edit state for a timeline log entry
  const [editingLogId, setEditingLogId] = useState<string | null>(null);
  const [editExerciseId, setEditExerciseId] = useState('');
  const [editAmount, setEditAmount] = useState('');
  const [editTime, setEditTime] = useState('');
  const [editDuration, setEditDuration] = useState('');
  const [editNote, setEditNote] = useState('');

  // Inline daily energy editor state
  const [editingEnergy, setEditingEnergy] = useState(false);
  const [energyScoreDraft, setEnergyScoreDraft] = useState('8');
  const [sleepHoursDraft, setSleepHoursDraft] = useState('');
  const [energyNoteDraft, setEnergyNoteDraft] = useState('');

  useEffect(() => {
    setEditingLogId(null);
    setEditingEnergy(false);
  }, [selectedDate]);

  const startEditLog = (log: WorkoutLogEntry) => {
    setEditingLogId(log.id);
    setEditExerciseId(log.exerciseId);
    setEditAmount(String(log.amount));
    setEditTime(log.time);
    setEditDuration(
      typeof log.durationMinutes === 'number' ? String(log.durationMinutes) : ''
    );
    setEditNote(log.note ?? '');
  };

  const handleSaveLogEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLogId) return;
    const amount = Number.parseFloat(editAmount);
    if (!Number.isFinite(amount) || amount <= 0) return;
    const dur = editDuration.trim() ? Number.parseFloat(editDuration) : null;
    await onUpdateLog(editingLogId, {
      exerciseId: editExerciseId || undefined,
      amount,
      time: editTime || undefined,
      durationMinutes: dur !== null && Number.isFinite(dur) ? dur : null,
      note: editNote.trim() || null
    });
    setEditingLogId(null);
  };

  const openEnergyEditor = () => {
    setEnergyScoreDraft(detail.energy ? String(detail.energy.score) : '8');
    setSleepHoursDraft(
      typeof detail.energy?.sleepHours === 'number'
        ? String(detail.energy.sleepHours)
        : ''
    );
    setEnergyNoteDraft(detail.energy?.note ?? '');
    setEditingEnergy(true);
  };

  const handleSaveEnergy = async (e: React.FormEvent) => {
    e.preventDefault();
    const score = Number.parseFloat(energyScoreDraft);
    if (!Number.isFinite(score) || score < 1 || score > 10) return;
    const sleep = sleepHoursDraft.trim() ? Number.parseFloat(sleepHoursDraft) : null;
    await onSaveDailyEnergy(selectedDate, {
      score,
      sleepHours: sleep !== null && Number.isFinite(sleep) ? sleep : null,
      note: energyNoteDraft.trim() || null
    });
    setEditingEnergy(false);
  };

  const shiftMonth = (delta: number) => {
    setViewMonth((prev) => {
      const dt = new Date(prev.year, prev.month - 1 + delta, 1, 12, 0, 0, 0);
      return { year: dt.getFullYear(), month: dt.getMonth() + 1 };
    });
  };

  return (
    <section className="cz-energy-daily-section" aria-label="每日打卡日历与时间轴明细">
      <div className="cz-energy-section-bar">
        <div className="cz-energy-section-title-group">
          <CalendarDays size={16} aria-hidden="true" />
          <h3>每日情况与打卡明细</h3>
        </div>
      </div>

      <div className="cz-energy-daily-grid">
        {/* Left: Monthly Calendar Heatmap */}
        <article className="cz-energy-card cz-energy-cal-card">
          <div className="cz-energy-cal-head">
            <button
              type="button"
              className="cz-energy-icon-btn"
              aria-label="上一个月"
              onClick={() => shiftMonth(-1)}
            >
              <ChevronLeft size={16} />
            </button>
            <strong className="cz-mono-num">
              {viewMonth.year} 年 {String(viewMonth.month).padStart(2, '0')} 月
            </strong>
            <div className="cz-energy-cal-head-right">
              <button
                type="button"
                className="cz-energy-mini-chip"
                onClick={() => onSelectDate(todayIso)}
              >
                今天
              </button>
              <button
                type="button"
                className="cz-energy-icon-btn"
                aria-label="下一个月"
                onClick={() => shiftMonth(1)}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          </div>

          <div className="cz-energy-cal-weekdays" aria-hidden="true">
            {WEEKDAYS.map((wd) => (
              <span key={wd}>{wd}</span>
            ))}
          </div>

          <div className="cz-energy-cal-cells" role="grid" aria-label="月度运动打卡日历">
            {calendarCells.map((cell) => {
              const selected = cell.isoDate === selectedDate;
              return (
                <button
                  key={cell.isoDate}
                  type="button"
                  role="gridcell"
                  aria-selected={selected}
                  aria-label={`${cell.isoDate}，${cell.count} 次打卡${cell.summary ? `，${cell.summary}` : ''}`}
                  title={
                    cell.summary
                      ? `${cell.isoDate} · ${cell.summary}`
                      : `${cell.isoDate} · 暂无打卡`
                  }
                  className={[
                    'cz-energy-cal-cell',
                    `is-level-${cell.level}`,
                    !cell.inCurrentMonth ? 'is-outside' : '',
                    cell.isToday ? 'is-today' : '',
                    selected ? 'is-selected' : ''
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => onSelectDate(cell.isoDate)}
                >
                  <span className="cz-energy-cal-day cz-mono-num">{cell.dayNumber}</span>
                  {cell.count > 0 && (
                    <span className="cz-energy-cal-count cz-mono-num">{cell.count}</span>
                  )}
                  {typeof cell.energyScore === 'number' && cell.count === 0 && (
                    <span className="cz-energy-cal-energy-dot" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>

          <div className="cz-energy-cal-legend" aria-hidden="true">
            <span>少</span>
            <i className="is-level-0" />
            <i className="is-level-1" />
            <i className="is-level-2" />
            <i className="is-level-3" />
            <i className="is-level-4" />
            <span>多</span>
          </div>
        </article>

        {/* Right: Selected Day Timeline & Breakdown */}
        <article className="cz-energy-card cz-energy-day-card">
          <div className="cz-energy-day-head">
            <div>
              <h4 className="cz-mono-num">{formatDateHeading(selectedDate, todayIso)}</h4>
              <p className="cz-muted-text">
                {detail.totalCount > 0
                  ? `共 ${detail.totalCount} 次打卡 · 估算运动 ${formatAmount(detail.totalMinutes)} 分钟`
                  : '这一天还没有运动打卡记录'}
              </p>
            </div>
            <div className="cz-energy-day-head-actions">
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                onClick={openEnergyEditor}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>
                  {detail.energy ? `精力 ${detail.energy.score} 分` : '记精力分'}
                </span>
              </button>
              <button
                type="button"
                className="cz-energy-primary-cta is-compact"
                onClick={() => onQuickBackfillDate(selectedDate)}
              >
                <Plus size={15} strokeWidth={2.5} aria-hidden="true" />
                <span>{selectedDate === todayIso ? '去打卡' : '补录一条'}</span>
              </button>
            </div>
          </div>

          {/* Inline Energy Score Form for Selected Day */}
          {editingEnergy && (
            <form className="cz-energy-inline-panel" onSubmit={handleSaveEnergy}>
              <div className="cz-energy-inline-panel-row">
                <label className="cz-energy-compact-field">
                  <span>精力分 (1–10)</span>
                  <input
                    type="number"
                    className="cz-mono-num"
                    min="1"
                    max="10"
                    step="0.5"
                    value={energyScoreDraft}
                    onChange={(e) => setEnergyScoreDraft(e.target.value)}
                  />
                </label>
                <label className="cz-energy-compact-field">
                  <span>睡眠 (小时)</span>
                  <input
                    type="number"
                    className="cz-mono-num"
                    min="0"
                    max="24"
                    step="0.5"
                    placeholder="如 7.5"
                    value={sleepHoursDraft}
                    onChange={(e) => setSleepHoursDraft(e.target.value)}
                  />
                </label>
                <label className="cz-energy-compact-field is-grow">
                  <span>状态备注</span>
                  <input
                    type="text"
                    maxLength={160}
                    placeholder="如：运动后精神很足"
                    value={energyNoteDraft}
                    onChange={(e) => setEnergyNoteDraft(e.target.value)}
                  />
                </label>
              </div>
              <div className="cz-energy-inline-panel-actions">
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  onClick={() => setEditingEnergy(false)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="cz-btn cz-btn-compact is-primary"
                  disabled={busy}
                >
                  保存当日精力
                </button>
              </div>
            </form>
          )}

          {/* Day Per-Exercise Subtotals */}
          {detail.subtotals.length > 0 && (
            <div className="cz-energy-day-subtotals" aria-label="当日各项运动汇总">
              {detail.subtotals.map((sub) => (
                <span key={sub.exerciseId} className="cz-energy-day-sub-pill">
                  <span
                    className="cz-energy-dot is-xs"
                    style={{ backgroundColor: sub.color }}
                    aria-hidden="true"
                  />
                  <span>{sub.exerciseName}</span>
                  <strong className="cz-mono-num">
                    {formatAmount(sub.totalAmount)} {sub.unit}
                  </strong>
                  <small className="cz-mono-num">· {sub.count} 次</small>
                </span>
              ))}
            </div>
          )}

          {/* Day Energy Note Summary */}
          {detail.energy && !editingEnergy && (
            <div className="cz-energy-day-energy-note">
              <Sparkles size={13} aria-hidden="true" />
              <span>
                当日精力 <strong className="cz-mono-num">{detail.energy.score} 分</strong>
                {typeof detail.energy.sleepHours === 'number' && (
                  <> · 睡眠 {formatAmount(detail.energy.sleepHours)} 小时</>
                )}
                {detail.energy.note && <> · {detail.energy.note}</>}
              </span>
            </div>
          )}

          {/* Timestamped Timeline */}
          {detail.logs.length === 0 ? (
            <div className="cz-energy-day-empty">
              <Clock size={22} aria-hidden="true" />
              <p>这一天暂时没有记录，可以点击右上角「{selectedDate === todayIso ? '去打卡' : '补录一条'}」补充运动明细。</p>
            </div>
          ) : (
            <ul className="cz-energy-timeline" aria-label={`${selectedDate} 运动时间轴`}>
              {detail.logs.map((log) => {
                const color = resolveExerciseColor(log.exerciseId, exerciseMap);
                const isEditing = editingLogId === log.id;

                if (isEditing) {
                  return (
                    <li key={log.id} className="cz-energy-timeline-item is-editing">
                      <form className="cz-energy-inline-panel" onSubmit={handleSaveLogEdit}>
                        <div className="cz-energy-inline-panel-row">
                          <label className="cz-energy-compact-field">
                            <span>运动</span>
                            <select
                              value={editExerciseId}
                              onChange={(e) => setEditExerciseId(e.target.value)}
                            >
                              {store.exercises.map((ex) => (
                                <option key={ex.id} value={ex.id}>
                                  {ex.name} ({ex.unit})
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="cz-energy-compact-field">
                            <span>数量</span>
                            <input
                              type="number"
                              className="cz-mono-num"
                              step="any"
                              min="0.01"
                              value={editAmount}
                              onChange={(e) => setEditAmount(e.target.value)}
                            />
                          </label>
                          <label className="cz-energy-compact-field">
                            <span>时间点</span>
                            <input
                              type="time"
                              className="cz-mono-num"
                              value={editTime}
                              onChange={(e) => setEditTime(e.target.value)}
                            />
                          </label>
                          <label className="cz-energy-compact-field">
                            <span>耗时(分)</span>
                            <input
                              type="number"
                              className="cz-mono-num"
                              step="any"
                              min="0"
                              placeholder="自动"
                              value={editDuration}
                              onChange={(e) => setEditDuration(e.target.value)}
                            />
                          </label>
                          <label className="cz-energy-compact-field is-grow">
                            <span>备注</span>
                            <input
                              type="text"
                              maxLength={160}
                              value={editNote}
                              onChange={(e) => setEditNote(e.target.value)}
                            />
                          </label>
                        </div>
                        <div className="cz-energy-inline-panel-actions">
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact"
                            onClick={() => setEditingLogId(null)}
                          >
                            <X size={13} />
                            <span>取消</span>
                          </button>
                          <button
                            type="submit"
                            className="cz-btn cz-btn-compact is-primary"
                            disabled={busy}
                          >
                            保存修改
                          </button>
                        </div>
                      </form>
                    </li>
                  );
                }

                return (
                  <li key={log.id} className="cz-energy-timeline-item">
                    <span className="cz-energy-timeline-time cz-mono-num">{log.time}</span>
                    <span
                      className="cz-energy-timeline-rail"
                      style={{ '--item-color': color } as React.CSSProperties}
                      aria-hidden="true"
                    />
                    <div className="cz-energy-timeline-body">
                      <div className="cz-energy-timeline-main">
                        <strong>{log.exerciseName}</strong>
                        <span className="cz-energy-timeline-amount cz-mono-num">
                          {formatAmount(log.amount)} {log.unit}
                        </span>
                        {typeof log.durationMinutes === 'number' && log.durationMinutes > 0 && (
                          <span className="cz-energy-tag is-mono">
                            {formatAmount(log.durationMinutes)} 分钟
                          </span>
                        )}
                      </div>
                      {log.note && <p className="cz-energy-timeline-note">{log.note}</p>}
                    </div>
                    <div className="cz-energy-timeline-actions">
                      <button
                        type="button"
                        className="cz-energy-icon-btn"
                        aria-label={`编辑 ${log.time} ${log.exerciseName}`}
                        onClick={() => startEditLog(log)}
                        disabled={busy}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        type="button"
                        className="cz-energy-icon-btn is-danger"
                        aria-label={`删除 ${log.time} ${log.exerciseName}`}
                        onClick={() => void onDeleteLog(log.id)}
                        disabled={busy}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </article>
      </div>
    </section>
  );
};
