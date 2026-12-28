import React from 'react';
import type { CountdownAlertPayload } from '../schema/molds.js';

export interface CountdownAlertMoldProps {
  data: CountdownAlertPayload;
  compact?: boolean;
}

function computeDaysRemaining(targetDateStr: string): number {
  const parts = targetDateStr.split('-').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return 0;
  }
  const [y, m, d] = parts;
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const targetUtc = Date.UTC(y, m - 1, d);
  return Math.round((targetUtc - todayUtc) / 86_400_000);
}

function formatCountdownParts(
  days: number,
  customLabel?: string
): { digits: string; unit: string; full: string } {
  if (customLabel && customLabel.trim().length > 0) {
    return { digits: customLabel, unit: '', full: customLabel };
  }
  if (days > 0) {
    return {
      digits: days < 10 ? `0${days}` : String(days),
      unit: '天后',
      full: `还有 ${days} 天`
    };
  }
  if (days === 0) return { digits: '00', unit: '今天', full: '就在今天' };
  return {
    digits: String(Math.abs(days)),
    unit: '天前',
    full: `已过 ${Math.abs(days)} 天`
  };
}

const SEVERITY_TEXT: Record<'info' | 'warning' | 'urgent', string> = {
  info: '提醒',
  warning: '临近',
  urgent: '紧急'
};

export const CountdownAlertMold: React.FC<CountdownAlertMoldProps> = ({
  data,
  compact = false
}) => {
  const events = compact ? data.events.slice(0, 3) : data.events;

  return (
    <div className="cz-mold cz-countdown-mold" data-mold="countdown-alert">
      <ul className="cz-countdown-list">
        {events.map((evt) => {
          const days = computeDaysRemaining(evt.targetDate);
          const parts = formatCountdownParts(days, evt.remainingLabel);
          const severity = evt.severity ?? 'info';
          return (
            <li
              key={evt.id}
              className={`cz-countdown-item is-${severity}`}
              data-severity={severity}
            >
              {/* Solari Split-Flap Mechanical Flip Tile */}
              <div
                className={`cz-splitflap-tile is-${severity}`}
                title={parts.full}
                aria-label={parts.full}
              >
                <div className="cz-splitflap-face">
                  <span className="cz-splitflap-digits cz-mono-num">
                    {parts.digits}
                  </span>
                </div>
                {parts.unit && (
                  <span className="cz-splitflap-unit cz-mono-num">
                    {parts.unit}
                  </span>
                )}
              </div>

              <div className="cz-countdown-main">
                <div className="cz-countdown-top-row">
                  <span className={`cz-severity-chip is-${severity}`}>
                    <span className="cz-severity-dot" aria-hidden="true" />
                    {SEVERITY_TEXT[severity]}
                  </span>
                  {evt.category && (
                    <span className="cz-countdown-category">{evt.category}</span>
                  )}
                  {typeof evt.cycleDays === 'number' && (
                    <span className="cz-countdown-cycle cz-mono-num">
                      每 {evt.cycleDays} 天
                    </span>
                  )}
                  <span className="cz-countdown-date cz-mono-num">
                    {evt.targetDate}
                  </span>
                </div>
                <div className="cz-countdown-label">{evt.label}</div>
                {evt.note && (
                  <div className="cz-muted-text cz-countdown-note">{evt.note}</div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
};
