import React, { useState } from 'react';
import { Minus, Plus, Settings2, X } from 'lucide-react';
import type { CardSize } from '../schema/layout.js';
import type { HeatmapStreakPayload } from '../schema/molds.js';
import {
  getHeatmapCheckInStep,
  getHeatmapStreakProfile,
  getMoldSemanticMeta
} from './domain-profiles.js';
import {
  addDaysToIsoDate,
  buildMoldSurfaceAttributes,
  getTodayIsoDate,
  handleEditorKeyDown,
  resolveEffectivePackCategory,
  stopCardEvent,
  type MoldAestheticContext,
  type MoldMutationHandler
} from './types.js';

export interface HeatmapStreakMoldProps {
  packId?: string;
  cardId?: string;
  cardTitle?: string;
  data: HeatmapStreakPayload;
  compact?: boolean;
  cardSize?: CardSize;
  aestheticContext?: MoldAestheticContext;
  onMutateCard?: MoldMutationHandler;
}

export function computeHeatmapLevel(
  count: number,
  targetPerDay: number
): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  const target = targetPerDay > 0 ? targetPerDay : 1;
  const ratio = count / target;
  if (ratio < 0.5) return 1;
  if (ratio < 1) return 2;
  if (ratio < 1.5) return 3;
  return 4;
}

export function recomputeHeatmapStreaks(
  entries: HeatmapStreakPayload['entries'],
  previousBest = 0,
  todayIso = getTodayIsoDate()
): { currentStreak: number; bestStreak: number } {
  const activeDates = Array.from(
    new Set(entries.filter((e) => e.count > 0).map((e) => e.date))
  ).sort();

  const activeSet = new Set(activeDates);

  let longest = 0;
  let run = 0;
  for (let i = 0; i < activeDates.length; i += 1) {
    if (i === 0) {
      run = 1;
    } else {
      const expectedNext = addDaysToIsoDate(activeDates[i - 1], 1);
      run = activeDates[i] === expectedNext ? run + 1 : 1;
    }
    if (run > longest) longest = run;
  }

  let current = 0;
  const yesterdayIso = addDaysToIsoDate(todayIso, -1);
  let cursor = activeSet.has(todayIso)
    ? todayIso
    : activeSet.has(yesterdayIso)
      ? yesterdayIso
      : null;

  while (cursor && activeSet.has(cursor)) {
    current += 1;
    cursor = addDaysToIsoDate(cursor, -1);
  }

  return {
    currentStreak: current,
    bestStreak: Math.max(previousBest, longest, current)
  };
}

function getLevelStyle(level: 0 | 1 | 2 | 3 | 4): React.CSSProperties {
  if (level === 0) {
    return {
      backgroundColor: 'var(--cz-bg-surface-muted)',
      borderColor: 'var(--cz-border-subtle)'
    };
  }
  const mixPercent = [0, 24, 48, 76, 100][level];
  return {
    backgroundColor: `color-mix(in srgb, var(--cz-card-accent, var(--cz-accent-primary)) ${mixPercent}%, var(--cz-bg-surface-muted))`,
    borderColor:
      level >= 3
        ? 'color-mix(in srgb, var(--cz-card-accent, var(--cz-accent-primary)) 85%, transparent)'
        : 'transparent'
  };
}

function shortDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length === 3) {
    return `${parts[1]}-${parts[2]}`;
  }
  return isoDate;
}

export const HeatmapStreakMold: React.FC<HeatmapStreakMoldProps> = ({
  packId = '',
  cardId = '',
  cardTitle,
  data,
  compact = false,
  cardSize,
  aestheticContext,
  onMutateCard
}) => {
  const canEdit = Boolean(onMutateCard && packId && cardId);
  const effectiveCategory = resolveEffectivePackCategory(aestheticContext, packId);
  const surfaceAttrs = buildMoldSurfaceAttributes(aestheticContext, packId);
  const semanticMeta = getMoldSemanticMeta('heatmap-streak');
  const profile = getHeatmapStreakProfile(packId, cardId, {
    packCategory: effectiveCategory,
    packName: aestheticContext?.packName,
    cardTitle
  });
  const checkInStep = getHeatmapCheckInStep(data.targetPerDay);
  const checkInButtonLabel =
    checkInStep > 1 ? `+${checkInStep} ${data.unitLabel} 今日打卡` : '+1 今日打卡';
  const [hoveredEntry, setHoveredEntry] = useState<{
    date: string;
    count: number;
    note?: string;
  } | null>(null);
  const [editingCell, setEditingCell] = useState<{
    date: string;
    count: string;
    note: string;
  } | null>(null);
  const [editingSettings, setEditingSettings] = useState(false);
  const [draftTarget, setDraftTarget] = useState(String(data.targetPerDay));
  const [draftUnit, setDraftUnit] = useState(data.unitLabel);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const entries = data.entries ?? [];
  const isWide = compact && cardSize === '2x1';
  const visibleEntries = compact ? entries.slice(-(isWide ? 21 : 14)) : entries;
  const activeDays = visibleEntries.filter((e) => e.level > 0).length;
  const activeRate =
    visibleEntries.length > 0
      ? Math.round((activeDays / visibleEntries.length) * 100)
      : 0;

  const todayIso = getTodayIsoDate();
  const todayEntry = entries.find((e) => e.date === todayIso);

  const commit = async (nextData: HeatmapStreakPayload): Promise<boolean> => {
    if (!onMutateCard || !packId || !cardId) return false;
    setSaving(true);
    setErrorMsg(null);
    try {
      await onMutateCard(packId, cardId, 'replace', nextData);
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存失败，请重试');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const applyDateUpdate = async (
    dateIso: string,
    nextCountRaw: number,
    noteRaw?: string
  ): Promise<boolean> => {
    const nextCount = Math.max(0, Number.isFinite(nextCountRaw) ? nextCountRaw : 0);
    const trimmedNote = noteRaw?.trim().slice(0, 160);
    const nextLevel = computeHeatmapLevel(nextCount, data.targetPerDay);

    const nextEntries = [...entries];
    const existingIdx = nextEntries.findIndex((e) => e.date === dateIso);
    const nextEntry = {
      date: dateIso,
      count: nextCount,
      level: nextLevel,
      ...(trimmedNote ? { note: trimmedNote } : {})
    };

    if (existingIdx >= 0) {
      nextEntries[existingIdx] = nextEntry;
    } else {
      nextEntries.push(nextEntry);
    }
    nextEntries.sort((a, b) => a.date.localeCompare(b.date));

    const { currentStreak, bestStreak } = recomputeHeatmapStreaks(
      nextEntries,
      data.bestStreak ?? 0,
      todayIso
    );

    return commit({
      ...data,
      currentStreak,
      bestStreak,
      entries: nextEntries
    });
  };

  const handleCheckInToday = async () => {
    if (saving) return;
    const nextCount = (todayEntry?.count ?? 0) + checkInStep;
    await applyDateUpdate(todayIso, nextCount, todayEntry?.note);
  };

  const openCellEditor = (entry: { date: string; count: number; note?: string }) => {
    setHoveredEntry(entry);
    if (!canEdit) return;
    setEditingCell({
      date: entry.date,
      count: String(entry.count),
      note: entry.note ?? ''
    });
  };

  const handleSaveCellEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!editingCell || saving) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(editingCell.date)) {
      setErrorMsg('日期格式需为 YYYY-MM-DD');
      return;
    }
    const parsed = Number.parseFloat(editingCell.count);
    const safeCount = Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
    const ok = await applyDateUpdate(editingCell.date, safeCount, editingCell.note);
    if (ok) setEditingCell(null);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (saving) return;
    const parsedTarget = Number.parseFloat(draftTarget);
    const nextTarget =
      Number.isFinite(parsedTarget) && parsedTarget > 0 ? parsedTarget : 1;
    const nextUnit = draftUnit.trim().slice(0, 30) || data.unitLabel || '次';

    const nextEntries = entries.map((entry) => ({
      ...entry,
      level: computeHeatmapLevel(entry.count, nextTarget)
    }));

    const ok = await commit({
      ...data,
      targetPerDay: nextTarget,
      unitLabel: nextUnit,
      entries: nextEntries
    });
    if (ok) setEditingSettings(false);
  };

  const renderCellEditor = () => {
    if (!editingCell || !canEdit) return null;
    const numericCount = Number.parseFloat(editingCell.count);
    const safeNumeric = Number.isFinite(numericCount) ? numericCount : 0;

    return (
      <form
        className="cz-heatmap-cell-editor"
        onSubmit={handleSaveCellEdit}
        onClick={stopCardEvent}
        onPointerDown={stopCardEvent}
      >
        <div className="cz-mold-toolbar">
          {!compact ? (
            <input
              type="date"
              className="cz-mold-input cz-mono-num"
              aria-label="打卡日期"
              value={editingCell.date}
              style={{ width: '148px', height: '28px' }}
              onChange={(e) =>
                setEditingCell({ ...editingCell, date: e.target.value })
              }
              onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingCell(null))}
            />
          ) : (
            <strong className="cz-mono-num" style={{ fontSize: '0.82rem' }}>
              {editingCell.date}
            </strong>
          )}
          <button
            type="button"
            className="cz-mold-icon-btn"
            aria-label="关闭日期编辑"
            onClick={() => setEditingCell(null)}
          >
            <X size={14} />
          </button>
        </div>

        <div className="cz-mold-form-row">
          <div className="cz-heatmap-stepper">
            <button
              type="button"
              className="cz-mold-icon-btn"
              aria-label="减少次数"
              disabled={saving || safeNumeric <= 0}
              onClick={() =>
                setEditingCell({
                  ...editingCell,
                  count: String(Math.max(0, safeNumeric - 1))
                })
              }
            >
              <Minus size={14} />
            </button>
            <input
              type="number"
              className="cz-mold-input cz-mono-num"
              aria-label="当日打卡数值"
              min={0}
              step="any"
              value={editingCell.count}
              onChange={(e) =>
                setEditingCell({ ...editingCell, count: e.target.value })
              }
              onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingCell(null))}
            />
            <button
              type="button"
              className="cz-mold-icon-btn"
              aria-label="增加次数"
              disabled={saving}
              onClick={() =>
                setEditingCell({
                  ...editingCell,
                  count: String(safeNumeric + 1)
                })
              }
            >
              <Plus size={14} />
            </button>
            <span className="cz-muted-text" style={{ fontSize: '0.78rem' }}>
              {data.unitLabel}
            </span>
          </div>

          <input
            type="text"
            className="cz-mold-input"
            aria-label="当日打卡备注"
            placeholder={profile.notePlaceholder}
            value={editingCell.note}
            maxLength={160}
            style={{ flex: '1 1 130px' }}
            onChange={(e) =>
              setEditingCell({ ...editingCell, note: e.target.value })
            }
            onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingCell(null))}
          />

          <button
            type="submit"
            className="cz-mold-pill-btn is-primary"
            disabled={saving}
          >
            保存
          </button>
        </div>
      </form>
    );
  };

  if (compact) {
    const max = Math.max(data.targetPerDay || 1, ...visibleEntries.map((entry) => entry.count), 1);
    const selected = visibleEntries.find((e) => e.date === hoveredEntry?.date);
    return (
      <div className="cz-heatmap-compact-wrap" data-mold="heatmap-streak" {...surfaceAttrs}>
        <div className="activity">
          <div className="activity-stats">
            <span>连续打卡</span>
            <div>
              <strong>{data.currentStreak}</strong> 天
            </div>
            {data.bestStreak !== undefined && (
              <p>
                最佳纪录 <b>{data.bestStreak} 天</b>
              </p>
            )}
            <p>
              近期活跃 <b>{activeRate}%</b>
            </p>
          </div>
          <div className="activity-chart">
            {visibleEntries.length > 0 ? (
              <>
                <div
                  className="activity-plot"
                  role="group"
                  aria-label={data.title || '每日打卡次数'}
                  onMouseLeave={() => setHoveredEntry(null)}
                >
                  <div
                    className="activity-target"
                    style={{ bottom: (data.targetPerDay / max) * 100 + '%' }}
                  />
                  {visibleEntries.map((entry, index) => (
                    <button
                      type="button"
                      key={entry.date}
                      className="activity-day"
                      aria-label={
                        entry.date +
                        ' · ' +
                        entry.count +
                        ' ' +
                        data.unitLabel +
                        (entry.note ? ' · ' + entry.note : '')
                      }
                      aria-pressed={entry.date === selected?.date}
                      onFocus={() => setHoveredEntry(entry)}
                      onBlur={() => setHoveredEntry(null)}
                      onMouseEnter={() => setHoveredEntry(entry)}
                      onClick={(event) => {
                        event.stopPropagation();
                        openCellEditor(entry);
                      }}
                    >
                      <i
                        style={
                          {
                            '--fill': (entry.count / max) * 100 + '%',
                            '--delay': index * 24 + 'ms'
                          } as React.CSSProperties
                        }
                        data-level={entry.level}
                      />
                      <span>{entry.date.slice(-2)}</span>
                    </button>
                  ))}
                </div>
                <div className="activity-caption">
                  {selected ? (
                    <span>
                      {shortDate(selected.date)} · {selected.count} {data.unitLabel}
                      {selected.note && ' · ' + selected.note}
                    </span>
                  ) : (
                    <>
                      <span>
                        {shortDate(visibleEntries[0].date)} —{' '}
                        {shortDate(visibleEntries[visibleEntries.length - 1].date)}
                      </span>
                      <span>
                        日目标 {data.targetPerDay} {data.unitLabel}
                      </span>
                    </>
                  )}
                </div>
              </>
            ) : (
              <div
                className={`cz-mold-empty${effectiveCategory === 'custom' ? ' is-custom-empty' : ''}`}
                onClick={stopCardEvent}
              >
                {effectiveCategory === 'custom' && (
                  <div className="cz-mold-empty-kicker">
                    <span className="cz-mold-empty-dot" aria-hidden="true" />
                    <span>{semanticMeta.emptyKicker}</span>
                  </div>
                )}
                <p className="cz-mold-empty-text">{profile.emptyCompactText}</p>
              </div>
            )}
          </div>
        </div>

        {errorMsg && (
          <p className="cz-mold-error" role="alert">
            {errorMsg}
          </p>
        )}

        {renderCellEditor()}

        {canEdit && (
          <div className="cz-heatmap-action-row" onClick={stopCardEvent}>
            <button
              type="button"
              className="cz-mold-pill-btn is-primary"
              disabled={saving}
              onClick={() => void handleCheckInToday()}
            >
              <span>{checkInButtonLabel}</span>
            </button>
            {todayEntry && todayEntry.count > 0 && (
              <span className="cz-muted-text cz-mono-num" style={{ fontSize: '0.76rem' }}>
                今日已记 {todayEntry.count} {data.unitLabel}
              </span>
            )}
          </div>
        )}
      </div>
    );
  }

  const annotatedEntries = [...visibleEntries]
    .reverse()
    .filter((e) => Boolean(e.note && e.note.trim().length > 0));
  const highlightLogs = annotatedEntries.slice(0, 5);

  const firstDate = visibleEntries[0]?.date;
  const lastDate = visibleEntries[visibleEntries.length - 1]?.date;

  return (
    <div
      className={`cz-mold cz-heatmap-mold${isWide ? ' is-wide' : ''}`}
      data-mold="heatmap-streak"
      {...surfaceAttrs}
    >
      <div className="cz-heatmap-hero">
        <div className="cz-heatmap-streak-hero">
          <div className="cz-heatmap-streak-num cz-mono-num">
            <span className="cz-hero-number">{data.currentStreak}</span>
            <span className="cz-hero-unit">天</span>
          </div>
          <div className="cz-heatmap-streak-caption">当前连续打卡</div>
        </div>

        <div className="cz-heatmap-substats">
          {typeof data.bestStreak === 'number' && (
            <div className="cz-heatmap-mini-stat">
              <span className="cz-mini-stat-label">最佳纪录</span>
              <strong className="cz-mono-num">{data.bestStreak} 天</strong>
            </div>
          )}
          <div className="cz-heatmap-mini-stat">
            <span className="cz-mini-stat-label">日目标</span>
            <strong className="cz-mono-num">
              {data.targetPerDay} {data.unitLabel}
            </strong>
          </div>
          <div className="cz-heatmap-mini-stat">
            <span className="cz-mini-stat-label">近期活跃</span>
            <strong className="cz-mono-num">{activeRate}%</strong>
          </div>
        </div>
      </div>

      {canEdit && (
        <div className="cz-mold-toolbar" onClick={stopCardEvent}>
          <div className="cz-mold-toolbar-group">
            <button
              type="button"
              className="cz-mold-pill-btn is-primary"
              disabled={saving}
              onClick={() => void handleCheckInToday()}
            >
              <span>{checkInButtonLabel}</span>
            </button>
            <button
              type="button"
              className="cz-mold-pill-btn"
              onClick={() =>
                setEditingCell({
                  date: todayIso,
                  count: String(todayEntry?.count ?? checkInStep),
                  note: todayEntry?.note ?? ''
                })
              }
            >
              编辑今日/补卡
            </button>
          </div>
          <button
            type="button"
            className={`cz-mold-pill-btn is-ghost${editingSettings ? ' is-active' : ''}`}
            onClick={() => {
              setDraftTarget(String(data.targetPerDay));
              setDraftUnit(data.unitLabel);
              setEditingSettings((v) => !v);
            }}
          >
            <Settings2 size={13} />
            <span>目标设置</span>
          </button>
        </div>
      )}

      {errorMsg && (
        <p className="cz-mold-error" role="alert">
          {errorMsg}
        </p>
      )}

      {editingSettings && canEdit && (
        <form className="cz-mold-form" onSubmit={handleSaveSettings} onClick={stopCardEvent}>
          <div className="cz-mold-form-grid">
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`hm-target-${cardId}`}>
                每日目标值
              </label>
              <input
                id={`hm-target-${cardId}`}
                type="number"
                className="cz-mold-input cz-mono-num"
                min={0.1}
                step="any"
                value={draftTarget}
                onChange={(e) => setDraftTarget(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingSettings(false))}
              />
            </div>
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`hm-unit-${cardId}`}>
                计量单位
              </label>
              <input
                id={`hm-unit-${cardId}`}
                type="text"
                className="cz-mold-input"
                value={draftUnit}
                maxLength={30}
                onChange={(e) => setDraftUnit(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingSettings(false))}
              />
            </div>
          </div>
          <div className="cz-mold-form-actions">
            <button
              type="button"
              className="cz-mold-pill-btn"
              onClick={() => setEditingSettings(false)}
            >
              取消
            </button>
            <button
              type="submit"
              className="cz-mold-pill-btn is-primary"
              disabled={saving || !draftUnit.trim()}
            >
              保存设置
            </button>
          </div>
        </form>
      )}

      {visibleEntries.length === 0 ? (
        <div
          className={`cz-mold-empty${effectiveCategory === 'custom' ? ' is-custom-empty' : ''}`}
          onClick={stopCardEvent}
        >
          {effectiveCategory === 'custom' && (
            <div className="cz-mold-empty-kicker">
              <span className="cz-mold-empty-dot" aria-hidden="true" />
              <span>{semanticMeta.emptyKicker}</span>
            </div>
          )}
          <p className="cz-mold-empty-text">{profile.emptyFullText}</p>
        </div>
      ) : (
        <div className="cz-heatmap-matrix-wrap">
          {firstDate && lastDate && (
            <div className="cz-heatmap-range-row cz-mono-num">
              <span>{shortDate(firstDate)}</span>
              <span>{visibleEntries.length} 天窗口</span>
              <span>{shortDate(lastDate)}</span>
            </div>
          )}
          <div
            className={`cz-heatmap-grid${isWide ? ' is-wide-grid' : ''}`}
            role="list"
            aria-label={data.title || '活跃热力图'}
          >
            {visibleEntries.map((entry) => {
              const tooltip = `${entry.date} · ${entry.count} ${data.unitLabel}${
                entry.note ? ` · ${entry.note}` : ''
              }`;
              const isSelected =
                editingCell?.date === entry.date || hoveredEntry?.date === entry.date;
              return (
                <button
                  key={entry.date}
                  type="button"
                  role="listitem"
                  title={tooltip}
                  aria-label={tooltip}
                  data-level={entry.level}
                  className={`cz-heatmap-cell${isSelected ? ' is-selected' : ''}`}
                  style={getLevelStyle(entry.level)}
                  onClick={(e) => {
                    e.stopPropagation();
                    openCellEditor(entry);
                  }}
                  onMouseEnter={() =>
                    setHoveredEntry({
                      date: entry.date,
                      count: entry.count,
                      note: entry.note
                    })
                  }
                />
              );
            })}
          </div>
        </div>
      )}

      {renderCellEditor()}

      {highlightLogs.length > 0 && (
        <div className="cz-heatmap-highlights">
          <div className="cz-heatmap-highlights-label">
            {isWide ? '近期高光足迹' : '最新记录'}
          </div>
          <ul className="cz-heatmap-highlights-list">
            {highlightLogs.map((entry) => (
              <li key={entry.date} className="cz-heatmap-highlight-item">
                <span
                  className="cz-heatmap-highlight-dot"
                  style={getLevelStyle(entry.level)}
                  aria-hidden="true"
                />
                <span className="cz-heatmap-highlight-date cz-mono-num">
                  {shortDate(entry.date)}
                </span>
                <span className="cz-heatmap-highlight-note">{entry.note}</span>
                <span className="cz-heatmap-highlight-val cz-mono-num">
                  {entry.count}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="cz-heatmap-footer">
        <span className="cz-muted-text cz-heatmap-tooltip-line">
          {hoveredEntry
            ? `${hoveredEntry.date} · ${hoveredEntry.count} ${data.unitLabel}${
                hoveredEntry.note ? `（${hoveredEntry.note}）` : ''
              }`
            : `共记录 ${entries.length} 天`}
        </span>
        <span className="cz-heatmap-legend" aria-hidden="true">
          <span className="cz-muted-text">少</span>
          {([0, 1, 2, 3, 4] as const).map((lvl) => (
            <span
              key={lvl}
              className="cz-heatmap-legend-dot"
              style={getLevelStyle(lvl)}
            />
          ))}
          <span className="cz-muted-text">多</span>
        </span>
      </div>
    </div>
  );
};
