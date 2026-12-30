import React, { useId, useState } from 'react';
import { Plug, Plus, Settings2, Trash2, X } from 'lucide-react';
import type { CardSize } from '../schema/layout.js';
import type { MetricTrendPayload } from '../schema/molds.js';
import { getMetricTrendProfile, getMoldSemanticMeta } from './domain-profiles.js';
import {
  buildMoldSurfaceAttributes,
  getTodayShortDate,
  handleEditorKeyDown,
  resolveEffectivePackCategory,
  stopCardEvent,
  type MoldActionContext,
  type MoldAestheticContext,
  type MoldMutationHandler
} from './types.js';

export interface MetricTrendMoldProps {
  packId?: string;
  cardId?: string;
  cardTitle?: string;
  data: MetricTrendPayload;
  compact?: boolean;
  cardSize?: CardSize;
  aestheticContext?: MoldAestheticContext;
  onMutateCard?: MoldMutationHandler;
  actionContext?: MoldActionContext;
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

export const MetricTrendMold: React.FC<MetricTrendMoldProps> = ({
  packId = '',
  cardId = '',
  cardTitle,
  data,
  compact = false,
  aestheticContext,
  onMutateCard,
  actionContext
}) => {
  const areaGradId = useId();
  const canEdit = Boolean(onMutateCard && packId && cardId);
  const effectiveCategory = resolveEffectivePackCategory(aestheticContext, packId);
  const surfaceAttrs = buildMoldSurfaceAttributes(aestheticContext, packId);
  const semanticMeta = getMoldSemanticMeta('metric-trend');
  const profile = getMetricTrendProfile(packId, cardId, data.unit, {
    packCategory: effectiveCategory,
    packName: aestheticContext?.packName,
    cardTitle
  });
  const connectorShortcut = profile.connectorShortcut;

  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editValue, setEditValue] = useState('');
  const [editNote, setEditNote] = useState('');

  const [addingPoint, setAddingPoint] = useState(false);
  const [newDate, setNewDate] = useState(getTodayShortDate);
  const [newValue, setNewValue] = useState('');
  const [newNote, setNewNote] = useState('');

  const [editingSettings, setEditingSettings] = useState(false);
  const [draftName, setDraftName] = useState(data.metricName);
  const [draftUnit, setDraftUnit] = useState(data.unit);
  const [draftTarget, setDraftTarget] = useState(
    typeof data.targetValue === 'number' ? String(data.targetValue) : ''
  );
  const [draftChartType, setDraftChartType] = useState<'line' | 'bar'>(
    data.chartType ?? 'line'
  );

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const points = data.points ?? [];
  const targetVal = data.targetValue;

  const commit = async (nextData: MetricTrendPayload): Promise<boolean> => {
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

  const handleAddPoint = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (saving) return;
    const parsedVal = Number.parseFloat(newValue);
    const trimmedDate = newDate.trim().slice(0, 20) || getTodayShortDate();
    if (!Number.isFinite(parsedVal)) {
      setErrorMsg('请输入有效数值');
      return;
    }
    const nextPoint = {
      date: trimmedDate,
      value: parsedVal,
      ...(newNote.trim() ? { note: newNote.trim().slice(0, 120) } : {})
    };
    const ok = await commit({
      ...data,
      points: [...points, nextPoint]
    });
    if (ok) {
      setNewDate(getTodayShortDate());
      setNewValue('');
      setNewNote('');
      setAddingPoint(false);
    }
  };

  const openPointEditor = (idx: number) => {
    const pt = points[idx];
    if (!pt) return;
    setHoveredIdx(idx);
    if (!canEdit) return;
    setSelectedIdx(idx);
    setEditDate(pt.date);
    setEditValue(String(pt.value));
    setEditNote(pt.note ?? '');
  };

  const handleSavePointEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (selectedIdx === null || saving) return;
    const parsedVal = Number.parseFloat(editValue);
    const trimmedDate = editDate.trim().slice(0, 20);
    if (!trimmedDate || !Number.isFinite(parsedVal)) {
      setErrorMsg('请填写有效日期和数值');
      return;
    }
    const nextPoints = points.map((pt, idx) =>
      idx === selectedIdx
        ? {
            date: trimmedDate,
            value: parsedVal,
            ...(editNote.trim() ? { note: editNote.trim().slice(0, 120) } : {})
          }
        : pt
    );
    const ok = await commit({ ...data, points: nextPoints });
    if (ok) setSelectedIdx(null);
  };

  const handleDeletePoint = async (idx: number) => {
    if (saving) return;
    const nextPoints = points.filter((_, i) => i !== idx);
    const ok = await commit({ ...data, points: nextPoints });
    if (ok) {
      setSelectedIdx(null);
      setHoveredIdx(null);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (saving) return;
    const metricName = draftName.trim().slice(0, 60);
    const unit = draftUnit.trim().slice(0, 20);
    if (!metricName || !unit) {
      setErrorMsg('指标名称和单位不能为空');
      return;
    }
    const parsedTarget = Number.parseFloat(draftTarget);
    const nextPayload: MetricTrendPayload = {
      ...(data.title ? { title: data.title } : {}),
      metricName,
      unit,
      chartType: draftChartType,
      ...(draftTarget.trim() && Number.isFinite(parsedTarget)
        ? { targetValue: parsedTarget }
        : {}),
      points
    };
    const ok = await commit(nextPayload);
    if (ok) setEditingSettings(false);
  };

  const renderSettingsForm = () => {
    if (!editingSettings || !canEdit) return null;
    return (
      <form
        className="cz-mold-form"
        onSubmit={handleSaveSettings}
        onClick={stopCardEvent}
        onPointerDown={stopCardEvent}
      >
        <div className="cz-mold-form-grid">
          <div className="cz-mold-field">
            <label className="cz-mold-field-label" htmlFor={`mt-name-${cardId}`}>
              指标名称
            </label>
            <input
              id={`mt-name-${cardId}`}
              type="text"
              className="cz-mold-input"
              maxLength={60}
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingSettings(false))}
            />
          </div>
          <div className="cz-mold-field">
            <label className="cz-mold-field-label" htmlFor={`mt-unit-${cardId}`}>
              单位
            </label>
            <input
              id={`mt-unit-${cardId}`}
              type="text"
              className="cz-mold-input"
              maxLength={20}
              value={draftUnit}
              onChange={(e) => setDraftUnit(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingSettings(false))}
            />
          </div>
          <div className="cz-mold-field">
            <label className="cz-mold-field-label" htmlFor={`mt-target-${cardId}`}>
              目标参考线（可选）
            </label>
            <input
              id={`mt-target-${cardId}`}
              type="number"
              className="cz-mold-input cz-mono-num"
              step="any"
              placeholder="留空则不显示"
              value={draftTarget}
              onChange={(e) => setDraftTarget(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingSettings(false))}
            />
          </div>
          <div className="cz-mold-field">
            <label className="cz-mold-field-label" htmlFor={`mt-type-${cardId}`}>
              图表类型
            </label>
            <select
              id={`mt-type-${cardId}`}
              className="cz-mold-select"
              value={draftChartType}
              onChange={(e) => setDraftChartType(e.target.value as 'line' | 'bar')}
            >
              <option value="line">折线趋势</option>
              <option value="bar">柱状对比</option>
            </select>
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
          <button type="submit" className="cz-mold-pill-btn is-primary" disabled={saving}>
            保存设置
          </button>
        </div>
      </form>
    );
  };

  const renderAddPointForm = () => {
    if (!addingPoint || !canEdit) return null;
    return (
      <form
        className="cz-mold-form"
        onSubmit={handleAddPoint}
        onClick={stopCardEvent}
        onPointerDown={stopCardEvent}
      >
        <div className="cz-mold-form-row">
          <input
            type="text"
            className="cz-mold-input cz-mono-num"
            aria-label="数据日期"
            placeholder="日期，如 12-29"
            maxLength={20}
            value={newDate}
            style={{ flex: '1 1 90px' }}
            onChange={(e) => setNewDate(e.target.value)}
            onKeyDown={(e) => handleEditorKeyDown(e, () => setAddingPoint(false))}
          />
          <input
            type="number"
            className="cz-mold-input cz-mono-num"
            aria-label="数据数值"
            placeholder={profile.valuePlaceholder}
            step="any"
            value={newValue}
            autoFocus
            style={{ flex: '1 1 95px' }}
            onChange={(e) => setNewValue(e.target.value)}
            onKeyDown={(e) => handleEditorKeyDown(e, () => setAddingPoint(false))}
          />
          <input
            type="text"
            className="cz-mold-input"
            aria-label="数据备注"
            placeholder={profile.notePlaceholder}
            maxLength={120}
            value={newNote}
            style={{ flex: '2 1 130px' }}
            onChange={(e) => setNewNote(e.target.value)}
            onKeyDown={(e) => handleEditorKeyDown(e, () => setAddingPoint(false))}
          />
        </div>
        <div className="cz-mold-form-actions">
          <button
            type="button"
            className="cz-mold-pill-btn"
            onClick={() => setAddingPoint(false)}
          >
            取消
          </button>
          <button
            type="submit"
            className="cz-mold-pill-btn is-primary"
            disabled={saving || newValue.trim() === ''}
          >
            保存记录
          </button>
        </div>
      </form>
    );
  };

  // Safe Empty State (prevents empty-points crash!)
  if (points.length === 0) {
    return (
      <div
        className="cz-mold cz-metric-mold"
        data-mold="metric-trend"
        data-chart-type={data.chartType}
        {...surfaceAttrs}
      >
        <div className="cz-metric-header">
          <div className="cz-metric-kpi-block">
            <div className="cz-metric-name">{data.metricName}</div>
            <div className="cz-metric-latest cz-mono-num">
              <strong className="cz-hero-number">—</strong>
              <span className="cz-hero-unit">{data.unit}</span>
            </div>
          </div>
          <div className="cz-metric-header-actions" onClick={stopCardEvent}>
            {typeof targetVal === 'number' && (
              <span className="cz-metric-target-pill cz-mono-num">
                目标 {targetVal} {data.unit}
              </span>
            )}
            {canEdit && !compact && (
              <button
                type="button"
                className={`cz-mold-pill-btn is-ghost${editingSettings ? ' is-active' : ''}`}
                onClick={() => {
                  setDraftName(data.metricName);
                  setDraftUnit(data.unit);
                  setDraftTarget(typeof targetVal === 'number' ? String(targetVal) : '');
                  setDraftChartType(data.chartType ?? 'line');
                  setEditingSettings((v) => !v);
                }}
              >
                <Settings2 size={13} />
                <span>指标设置</span>
              </button>
            )}
          </div>
        </div>

        {errorMsg && (
          <p className="cz-mold-error" role="alert">
            {errorMsg}
          </p>
        )}

        {renderSettingsForm()}
        {renderAddPointForm()}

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
          <p className="cz-mold-empty-text">{profile.emptyText}</p>
          <div className="cz-mold-empty-actions">
            {connectorShortcut && actionContext?.onNavigateTab && (
              <button
                type="button"
                className={`cz-mold-pill-btn${connectorShortcut.primaryInEmpty ? ' is-primary' : ''}`}
                onClick={() => {
                  if (connectorShortcut.connectorId) {
                    actionContext.onNavigateTab?.('connectors', {
                      connectorId: connectorShortcut.connectorId
                    });
                  } else {
                    actionContext.onNavigateTab?.('connectors');
                  }
                }}
              >
                <Plug size={13} />
                <span>{connectorShortcut.label}</span>
              </button>
            )}
            {canEdit && (
              <button
                type="button"
                className={`cz-mold-pill-btn${connectorShortcut?.primaryInEmpty ? '' : ' is-primary'}`}
                onClick={() => {
                  setNewDate(getTodayShortDate());
                  setAddingPoint(true);
                }}
              >
                <Plus size={13} />
                <span>记录数据点</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Non-empty chart calculations (safe for 1 or more points)
  const values = points.map((p) => p.value);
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
  const focusIdx = hoveredIdx ?? selectedIdx;
  const inspected =
    focusIdx !== null && points[focusIdx] ? points[focusIdx] : latest;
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
      {...surfaceAttrs}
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
            <span
              className={`cz-metric-delta-pill cz-mono-num${
                delta < 0 ? ' is-down' : delta > 0 ? ' is-up' : ''
              }`}
            >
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

      {errorMsg && (
        <p className="cz-mold-error" role="alert">
          {errorMsg}
        </p>
      )}

      {renderSettingsForm()}

      <div className="cz-metric-chart-stage">
        <svg
          className={`cz-metric-svg${compact ? ' is-compact' : ' is-full'}`}
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label={`${data.metricName}趋势图`}
          onMouseLeave={() => setHoveredIdx(null)}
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
              const isFocus =
                focusIdx === idx || (focusIdx === null && idx === points.length - 1);
              return (
                <g
                  key={`${pt.date}-${idx}`}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onClick={(e) => {
                    e.stopPropagation();
                    openPointEditor(idx);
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
                <path
                  d={areaPath}
                  fill={`url(#${areaGradId})`}
                  className="cz-metric-area"
                />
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
                const isActive = focusIdx === idx;
                return (
                  <g
                    key={`${pt.date}-${idx}`}
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onClick={(e) => {
                      e.stopPropagation();
                      openPointEditor(idx);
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

      {selectedIdx !== null && points[selectedIdx] && canEdit && (
        <form
          className="cz-mold-form"
          onSubmit={handleSavePointEdit}
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
        >
          <div className="cz-mold-toolbar">
            <span className="cz-mold-field-label">编辑数据点 #{selectedIdx + 1}</span>
            <button
              type="button"
              className="cz-mold-icon-btn"
              aria-label="关闭数据点编辑"
              onClick={() => setSelectedIdx(null)}
            >
              <X size={14} />
            </button>
          </div>
          <div className="cz-mold-form-row">
            <input
              type="text"
              className="cz-mold-input cz-mono-num"
              aria-label="编辑数据日期"
              maxLength={20}
              value={editDate}
              style={{ flex: '1 1 84px' }}
              onChange={(e) => setEditDate(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setSelectedIdx(null))}
            />
            <input
              type="number"
              className="cz-mold-input cz-mono-num"
              aria-label="编辑数据数值"
              step="any"
              value={editValue}
              style={{ flex: '1 1 84px' }}
              onChange={(e) => setEditValue(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setSelectedIdx(null))}
            />
            <input
              type="text"
              className="cz-mold-input"
              aria-label="编辑数据备注"
              placeholder="备注"
              maxLength={120}
              value={editNote}
              style={{ flex: '2 1 120px' }}
              onChange={(e) => setEditNote(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setSelectedIdx(null))}
            />
          </div>
          <div className="cz-mold-form-actions">
            <button
              type="button"
              className="cz-mold-pill-btn is-ghost is-danger is-push-left"
              disabled={saving}
              onClick={() => void handleDeletePoint(selectedIdx)}
            >
              <Trash2 size={13} />
              <span>删除此点</span>
            </button>
            <button
              type="button"
              className="cz-mold-pill-btn"
              onClick={() => setSelectedIdx(null)}
            >
              取消
            </button>
            <button type="submit" className="cz-mold-pill-btn is-primary" disabled={saving}>
              更新
            </button>
          </div>
        </form>
      )}

      {renderAddPointForm()}

      <div className="cz-metric-footer" onClick={stopCardEvent}>
        <span className="cz-muted-text cz-metric-note">
          {focusIdx !== null
            ? `${inspected.date} · ${inspected.value} ${data.unit}${
                inspected.note ? `（${inspected.note}）` : ''
              }`
            : latest.note
              ? `注：${latest.note}`
              : `最新记录：${latest.date}`}
        </span>
        {(canEdit || Boolean(connectorShortcut?.connectorId && actionContext?.onNavigateTab)) && (
          <div className="cz-metric-header-actions">
            {connectorShortcut?.connectorId && actionContext?.onNavigateTab && (
              <button
                type="button"
                className="cz-mold-pill-btn is-ghost"
                onClick={() =>
                  actionContext.onNavigateTab?.('connectors', {
                    connectorId: connectorShortcut.connectorId
                  })
                }
              >
                <Plug size={13} />
                <span>{connectorShortcut.label}</span>
              </button>
            )}
            {canEdit && (
              <button
                type="button"
                className="cz-mold-pill-btn is-ghost"
                onClick={() => {
                  setNewDate(getTodayShortDate());
                  setAddingPoint((v) => !v);
                }}
              >
                <Plus size={13} />
                <span>记录数据点</span>
              </button>
            )}
            {canEdit && !compact && (
              <button
                type="button"
                className={`cz-mold-pill-btn is-ghost${editingSettings ? ' is-active' : ''}`}
                onClick={() => {
                  setDraftName(data.metricName);
                  setDraftUnit(data.unit);
                  setDraftTarget(typeof targetVal === 'number' ? String(targetVal) : '');
                  setDraftChartType(data.chartType ?? 'line');
                  setEditingSettings((v) => !v);
                }}
              >
                <Settings2 size={13} />
                <span>指标设置</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
