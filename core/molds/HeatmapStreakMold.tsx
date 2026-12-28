import React, { useState } from 'react';
import type { CardSize } from '../schema/layout.js';
import type { HeatmapStreakPayload } from '../schema/molds.js';

export interface HeatmapStreakMoldProps {
  data: HeatmapStreakPayload;
  compact?: boolean;
  cardSize?: CardSize;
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
  data,
  compact = false,
  cardSize
}) => {
  const [hoveredEntry, setHoveredEntry] = useState<{
    date: string;
    count: number;
    note?: string;
  } | null>(null);

  const isWide = compact && cardSize === '2x1';
  const visibleEntries = compact ? data.entries.slice(-(isWide ? 21 : 14)) : data.entries;
  const activeDays = visibleEntries.filter((e) => e.level > 0).length;
  const activeRate =
    visibleEntries.length > 0
      ? Math.round((activeDays / visibleEntries.length) * 100)
      : 0;

  if (compact) {
    const max = Math.max(data.targetPerDay, ...visibleEntries.map(entry=>entry.count));
    const selected = visibleEntries.find(e => e.date === hoveredEntry?.date);
    return (
      <div className="activity" data-mold="heatmap-streak">
        <div className="activity-stats">
          <span>连续打卡</span>
          <div><strong>{data.currentStreak}</strong> 天</div>
          {data.bestStreak !== undefined && <p>最佳纪录 <b>{data.bestStreak} 天</b></p>}
          <p>近期活跃 <b>{activeRate}%</b></p>
        </div>
        <div className="activity-chart">
          {visibleEntries.length > 0 ? <>
            <div className="activity-plot" role="group" aria-label={data.title || '每日打卡次数'}
              onMouseLeave={() => setHoveredEntry(null)}>
              <div className="activity-target" style={{ bottom: data.targetPerDay/max*100+'%' }} />
              {visibleEntries.map((entry,index) => (
                <button type="button" key={entry.date} className="activity-day"
                  aria-label={entry.date+' · '+entry.count+' '+data.unitLabel+(entry.note ? ' · '+entry.note : '')}
                  aria-pressed={entry.date === selected?.date}
                  onFocus={()=>setHoveredEntry(entry)} onBlur={()=>setHoveredEntry(null)}
                  onMouseEnter={()=>setHoveredEntry(entry)}
                  onClick={event=>{event.stopPropagation();setHoveredEntry(entry)}}>
                  <i style={{'--fill': entry.count/max*100+'%', '--delay': (index*24)+'ms'} as React.CSSProperties}
                    data-level={entry.level} />
                  <span>{entry.date.slice(-2)}</span>
                </button>
              ))}
            </div>
            <div className="activity-caption">
              {selected ? <span>{shortDate(selected.date)} · {selected.count} {data.unitLabel}{selected.note && ' · '+selected.note}</span> :
              <><span>{shortDate(visibleEntries[0].date)} — {shortDate(visibleEntries[visibleEntries.length-1].date)}</span>
                <span>日目标 {data.targetPerDay} {data.unitLabel}</span></>}
            </div>
          </> : <p className="cz-muted-text">还没有打卡记录</p>}
        </div>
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
            const isSelected = hoveredEntry?.date === entry.date;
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
                  setHoveredEntry({
                    date: entry.date,
                    count: entry.count,
                    note: entry.note
                  });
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
            : `共记录 ${data.entries.length} 天`}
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
