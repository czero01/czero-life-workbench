import React, { useId } from 'react';
import type { CardSize } from '../schema/layout.js';
import type { ProgressRingPayload } from '../schema/molds.js';

export interface ProgressRingMoldProps {
  data: ProgressRingPayload;
  compact?: boolean;
  cardSize?: CardSize;
}

function formatNumber(val: number): string {
  return Number.isInteger(val) ? val.toLocaleString('zh-CN') : String(val);
}

const RULER_TICKS = Array.from({ length: 21 }, (_, idx) => idx);

export const ProgressRingMold: React.FC<ProgressRingMoldProps> = ({
  data,
  compact = false
}) => {
  const gradId = useId();
  const ratio = data.target > 0 ? Math.min(1, Math.max(0, data.current / data.target)) : 0;
  const pct = Math.round(ratio * 100);
  const remaining = Math.max(0, Number((data.target - data.current).toFixed(2)));

  const radius = 38;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);

  return (
    <div
      className="cz-mold cz-progress-mold"
      data-mold="progress-ring"
      data-variant={data.variant}
    >
      {data.variant === 'bar' ? (
        <div className="cz-progress-bar-layout">
          <div className="cz-progress-bar-hero">
            <div className="cz-progress-bar-titles">
              <span className="cz-progress-label">{data.label}</span>
              <div className="cz-progress-numbers cz-mono-num">
                <strong className="cz-progress-current">{formatNumber(data.current)}</strong>
                <span className="cz-muted-text">
                  {' '}
                  / {formatNumber(data.target)} {data.unit}
                </span>
              </div>
            </div>
            <div className="cz-progress-pct-hero cz-mono-num">
              {pct}
              <span className="cz-progress-pct-sign">%</span>
            </div>
          </div>

          {/* Braun ET66 Calibrated Ruler Gauge */}
          <div className="cz-braun-gauge">
            <div className="cz-braun-track-wrap">
              <div
                className="cz-progress-track is-large"
                role="progressbar"
                aria-valuenow={pct}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div className="cz-progress-fill is-luminous" style={{ width: `${pct}%` }} />
              </div>
              <span
                className="cz-braun-needle"
                style={{ left: `${pct}%` }}
                aria-hidden="true"
              />
            </div>

            <div className="cz-braun-ruler" aria-hidden="true">
              {RULER_TICKS.map((tick) => {
                const isMajor = tick % 5 === 0;
                return (
                  <span
                    key={tick}
                    className={`cz-braun-tick${isMajor ? ' is-major' : ''}${
                      tick * 5 <= pct ? ' is-passed' : ''
                    }`}
                  />
                );
              })}
            </div>

            <div className="cz-braun-scale-labels cz-mono-num" aria-hidden="true">
              <span>0</span>
              <span>25</span>
              <span>50</span>
              <span>75</span>
              <span>100%</span>
            </div>

            {remaining > 0 && (
              <div className="cz-progress-remaining-row">
                <span className="cz-muted-text">
                  距离目标还差{' '}
                  <strong className="cz-mono-num">
                    {formatNumber(remaining)} {data.unit}
                  </strong>
                </span>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="cz-progress-ring-layout">
          <svg
            className="cz-progress-svg"
            viewBox="0 0 100 100"
            width="116"
            height="116"
            role="img"
            aria-label={`${data.label} ${pct}%`}
          >
            <defs>
              <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="var(--cz-card-accent, var(--cz-accent-primary))" />
                <stop
                  offset="100%"
                  stopColor="color-mix(in srgb, var(--cz-card-accent, var(--cz-accent-primary)) 65%, var(--cz-accent-primary))"
                />
              </linearGradient>
            </defs>
            {/* Outer Precision Degree Ring */}
            <circle
              cx="50"
              cy="50"
              r="46"
              strokeWidth="1.5"
              strokeDasharray="1.5 6.5"
              fill="none"
              className="cz-progress-dial-ticks"
            />
            <circle
              className="cz-progress-ring-bg"
              cx="50"
              cy="50"
              r={radius}
              strokeWidth="7.5"
              fill="none"
            />
            <circle
              className="cz-progress-ring-fg"
              cx="50"
              cy="50"
              r={radius}
              strokeWidth="7.5"
              fill="none"
              stroke={`url(#${gradId})`}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 50 50)"
            />
            <text
              x="50"
              y="55"
              textAnchor="middle"
              className="cz-progress-ring-text cz-mono-num"
            >
              {pct}%
            </text>
          </svg>
          <div className="cz-progress-ring-info">
            <div className="cz-progress-label">{data.label}</div>
            <div className="cz-progress-numbers cz-mono-num">
              <strong className="cz-progress-current">{formatNumber(data.current)}</strong>
              <span className="cz-muted-text">
                {' '}
                / {formatNumber(data.target)} {data.unit}
              </span>
            </div>
            {remaining > 0 && (
              <div className="cz-progress-remaining-chip cz-mono-num">
                余 {formatNumber(remaining)} {data.unit}
              </div>
            )}
          </div>
        </div>
      )}

      {data.milestones && data.milestones.length > 0 && (
        <div className="cz-milestone-row">
          {(compact ? data.milestones.slice(0, 3) : data.milestones).map((m, idx) => {
            const reached = m.reached ?? data.current >= m.value;
            return (
              <span
                key={`${m.label}-${idx}`}
                className={`cz-milestone-pill${reached ? ' is-reached' : ''}`}
              >
                <span className="cz-milestone-dot" aria-hidden="true">
                  {reached ? '✓' : '○'}
                </span>
                <span>{m.label}</span>
              </span>
            );
          })}
        </div>
      )}

      {data.caption && <p className="cz-progress-caption">{data.caption}</p>}
    </div>
  );
};
