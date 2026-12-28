import React, { useId, useState } from 'react';
import type { CardSize } from '../schema/layout.js';
import type { MetricTrendPayload } from '../schema/molds.js';

export interface MetricTrendMoldProps {
  data: MetricTrendPayload;
  compact?: boolean;
  cardSize?: CardSize;
}

function buildSmoothPath(coords: Array<{ x: number; y: number }>): string {
  if (coords.length === 0) return '';
  if (coords.length === 1) return `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  if (coords.length === 2) {
    return `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)} L ${coords[1].x.toFixed(1)} ${coords[1].y.toFixed(1)}`;
  }

  let d = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i += 1) {
    const p0 = coords[Math.max(0, i - 1)];
    const p1 = coords[i];
    const p2 = coords[i + 1];
    const p3 = coords[Math.min(coords.length - 1, i + 2)];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;

    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

export const MetricTrendMold: React.FC<MetricTrendMoldProps> = ({ data }) => {
  const areaGradId = useId();
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const points = data.points;
  const values = points.map((p) => p.value);
  const targetVal = data.targetValue;
  const allVals = typeof targetVal === 'number' ? [...values, targetVal] : values;
  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const span = rawMax - rawMin || Math.abs(rawMax) * 0.2 || 1;
  const minVal = rawMin - span * 0.18;
  const maxVal = rawMax + span * 0.18;
  const range = maxVal - minVal || 1;

  const width = 360;
  const height = 152;
  const padX = 24;
  const padTop = 20;
  const padBottom = 28;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const baseLineY = padTop + plotH;

  const getX = (idx: number): number => {
    if (points.length === 1) return padX + plotW / 2;
    return padX + (idx / (points.length - 1)) * plotW;
  };
  const getY = (val: number): number => {
    return padTop + (1 - (val - minVal) / range) * plotH;
  };

  const coords = points.map((pt, idx) => ({
    x: getX(idx),
    y: getY(pt.value)
  }));

  const latest = points[points.length - 1];
  const inspected = activeIdx !== null && points[activeIdx] ? points[activeIdx] : latest;
  const prev = points.length >= 2 ? points[points.length - 2] : points[0];
  const delta = Number((latest.value - prev.value).toFixed(2));
  const deltaArrow = delta > 0 ? '↗' : delta < 0 ? '↘' : '→';
  const deltaText = delta > 0 ? `+${delta}` : `${delta}`;

  const smoothPath = buildSmoothPath(coords);
  const areaPath =
    coords.length > 1
      ? `${smoothPath} L ${coords[coords.length - 1].x.toFixed(1)} ${baseLineY.toFixed(1)} L ${coords[0].x.toFixed(1)} ${baseLineY.toFixed(1)} Z`
      : '';

  const targetY = typeof targetVal === 'number' ? getY(targetVal) : null;
  const barWidth = Math.max(14, Math.min(34, plotW / Math.max(points.length * 1.8, 2)));

  const guideYs = [padTop, padTop + plotH * 0.5, baseLineY];

  return (
    <div
      className="cz-mold cz-metric-mold"
      data-mold="metric-trend"
      data-chart-type={data.chartType}
    >
      <div className="cz-metric-header">
        <div className="cz-metric-kpi-block">
          <div className="cz-metric-name">{data.metricName}</div>
          <div className="cz-metric-latest cz-mono-num">
            <strong className="cz-hero-number">{inspected.value}</strong>
            <span className="cz-hero-unit">{data.unit}</span>
          </div>
        </div>
        <div className="cz-metric-badges">
          {points.length > 1 && (
            <span className={`cz-metric-delta-pill cz-mono-num${delta < 0 ? ' is-down' : delta > 0 ? ' is-up' : ''}`}>
              <span>{deltaArrow}</span>
              <span>
                较上次 {deltaText} {data.unit}
              </span>
            </span>
          )}
          {typeof targetVal === 'number' && (
            <span className="cz-metric-target-pill cz-mono-num">
              目标 {targetVal} {data.unit}
            </span>
          )}
        </div>
      </div>

      <div className="cz-metric-chart-stage">
        <svg
          className="cz-metric-svg"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${data.metricName}趋势图`}
          onMouseLeave={() => setActiveIdx(null)}
        >
          <defs>
            <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopColor="var(--cz-card-accent, var(--cz-accent-primary))"
                stopOpacity="0.28"
              />
              <stop
                offset="100%"
                stopColor="var(--cz-card-accent, var(--cz-accent-primary))"
                stopOpacity="0.0"
              />
            </linearGradient>
          </defs>

          {guideYs.map((gy, idx) => (
            <line
              key={idx}
              x1={padX}
              y1={gy}
              x2={width - padX}
              y2={gy}
              className="cz-metric-gridline"
            />
          ))}

          {targetY !== null && (
            <g className="cz-metric-target-group">
              <line
                x1={padX}
                y1={targetY}
                x2={width - padX}
                y2={targetY}
                className="cz-metric-target-line"
                strokeDasharray="4 4"
              />
              <text
                x={width - padX}
                y={Math.max(padTop + 11, targetY - 6)}
                textAnchor="end"
                className="cz-metric-target-label cz-mono-num"
              >
                目标 {targetVal}
              </text>
            </g>
          )}

          {data.chartType === 'bar' ? (
            points.map((pt, idx) => {
              const x = getX(idx) - barWidth / 2;
              const y = getY(pt.value);
              const barH = Math.max(4, baseLineY - y);
              const isFocus = activeIdx === idx || (activeIdx === null && idx === points.length - 1);
              return (
                <g
                  key={`${pt.date}-${idx}`}
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveIdx(idx);
                  }}
                  style={{ cursor: 'pointer' }}
                >
                  <rect
                    x={x}
                    y={padTop}
                    width={barWidth}
                    height={plotH}
                    rx={4}
                    className="cz-metric-bar-track"
                  />
                  <rect
                    x={x}
                    y={y}
                    width={barWidth}
                    height={barH}
                    rx={4}
                    className={`cz-metric-bar${isFocus ? ' is-focus' : ''}`}
                  >
                    <title>{`${pt.date}: ${pt.value} ${data.unit}${
                      pt.note ? ` (${pt.note})` : ''
                    }`}</title>
                  </rect>
                  <text
                    x={getX(idx)}
                    y={height - 6}
                    textAnchor="middle"
                    className="cz-metric-axis-label cz-mono-num"
                  >
                    {pt.date}
                  </text>
                </g>
              );
            })
          ) : (
            <>
              {areaPath && (
                <path d={areaPath} fill={`url(#${areaGradId})`} className="cz-metric-area" />
              )}
              {points.length > 1 && (
                <path
                  d={smoothPath}
                  fill="none"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="cz-metric-line"
                />
              )}
              {points.map((pt, idx) => {
                const isLatest = idx === points.length - 1;
                const isActive = activeIdx === idx;
                return (
                  <g
                    key={`${pt.date}-${idx}`}
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveIdx(idx);
                    }}
                    style={{ cursor: 'pointer' }}
                  >
                    {(isLatest || isActive) && (
                      <circle
                        cx={getX(idx)}
                        cy={getY(pt.value)}
                        r={isActive ? 9 : 7.5}
                        className="cz-metric-dot-halo"
                      />
                    )}
                    <circle
                      cx={getX(idx)}
                      cy={getY(pt.value)}
                      r={isActive ? 5.5 : isLatest ? 5 : 3.8}
                      className={`cz-metric-dot${isActive || isLatest ? ' is-active' : ''}`}
                    >
                      <title>{`${pt.date}: ${pt.value} ${data.unit}${
                        pt.note ? ` (${pt.note})` : ''
                      }`}</title>
                    </circle>
                    {(idx === 0 ||
                      idx === points.length - 1 ||
                      points.length <= 5) && (
                      <text
                        x={getX(idx)}
                        y={height - 6}
                        textAnchor="middle"
                        className="cz-metric-axis-label cz-mono-num"
                      >
                        {pt.date}
                      </text>
                    )}
                  </g>
                );
              })}
            </>
          )}
        </svg>
      </div>

      <div className="cz-metric-footer">
        <span className="cz-muted-text cz-metric-note">
          {activeIdx !== null
            ? `${inspected.date} · ${inspected.value} ${data.unit}${
                inspected.note ? `（${inspected.note}）` : ''
              }`
            : latest.note
              ? `注：${latest.note}`
              : `最新记录：${latest.date}`}
        </span>
      </div>
    </div>
  );
};
