import React, { useId, useState } from 'react';
import { Pencil, Plus, X } from 'lucide-react';
import type { CardSize } from '../schema/layout.js';
import type { ProgressRingPayload } from '../schema/molds.js';
import {
  getProgressRingProfile,
  getSmartProgressStep
} from './domain-profiles.js';
import {
  buildMoldSurfaceAttributes,
  handleEditorKeyDown,
  stopCardEvent,
  type MoldAestheticContext,
  type MoldMutationHandler
} from './types.js';

export interface ProgressRingMoldProps {
  packId?: string;
  cardId?: string;
  cardTitle?: string;
  data: ProgressRingPayload;
  compact?: boolean;
  cardSize?: CardSize;
  aestheticContext?: MoldAestheticContext;
  onMutateCard?: MoldMutationHandler;
}

function formatNumber(val: number): string {
  return Number.isInteger(val) ? val.toLocaleString('zh-CN') : String(val);
}

function roundProgressValue(val: number): number {
  return Math.round(val * 100) / 100;
}

const RULER_TICKS = Array.from({ length: 21 }, (_, idx) => idx);

export const ProgressRingMold: React.FC<ProgressRingMoldProps> = ({
  packId = '',
  cardId = '',
  data,
  compact = false,
  aestheticContext,
  onMutateCard
}) => {
  const gradId = useId();
  const canEdit = Boolean(onMutateCard && packId && cardId);
  const surfaceAttrs = buildMoldSurfaceAttributes(aestheticContext, packId);

  const [isEditing, setIsEditing] = useState(false);
  const [draftCurrent, setDraftCurrent] = useState(String(data.current));
  const [draftTarget, setDraftTarget] = useState(String(data.target));
  const [draftLabel, setDraftLabel] = useState(data.label);
  const [draftUnit, setDraftUnit] = useState(data.unit);
  const [draftVariant, setDraftVariant] = useState<'ring' | 'bar'>(data.variant ?? 'ring');
  const [draftCaption, setDraftCaption] = useState(data.caption ?? '');

  const [addingMilestone, setAddingMilestone] = useState(false);
  const [msLabel, setMsLabel] = useState('');
  const [msValue, setMsValue] = useState('');
  const [deltaInput, setDeltaInput] = useState('');

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const step = getSmartProgressStep(data.unit, data.target);
  const profile = getProgressRingProfile(packId, cardId, data.unit);
  const parsedDelta = Number.parseFloat(deltaInput);
  const hasValidDelta =
    deltaInput.trim() !== '' && Number.isFinite(parsedDelta) && parsedDelta > 0;

  const ratio = data.target > 0 ? Math.min(1, Math.max(0, data.current / data.target)) : 0;
  const pct = Math.round(ratio * 100);
  const remaining = Math.max(0, roundProgressValue(data.target - data.current));
  const milestones = data.milestones ?? [];

  const radius = 38;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);

  const commit = async (nextData: ProgressRingPayload): Promise<boolean> => {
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

  const handleStep = async (delta: number) => {
    if (saving) return;
    const nextCurrent = Math.max(0, roundProgressValue(data.current + delta));
    await commit({
      ...data,
      current: nextCurrent
    });
  };

  const handleQuickDelta = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (saving) return;
    const parsed = Number.parseFloat(deltaInput);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setErrorMsg('请输入大于 0 的累加数值');
      return;
    }
    const nextCurrent = Math.max(0, roundProgressValue(data.current + parsed));
    const ok = await commit({
      ...data,
      current: nextCurrent
    });
    if (ok) setDeltaInput('');
  };

  const openEditor = () => {
    setDraftCurrent(String(data.current));
    setDraftTarget(String(data.target));
    setDraftLabel(data.label);
    setDraftUnit(data.unit);
    setDraftVariant(data.variant ?? 'ring');
    setDraftCaption(data.caption ?? '');
    setErrorMsg(null);
    setIsEditing(true);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (saving) return;
    const nextCurrent = Number.parseFloat(draftCurrent);
    const nextTarget = Number.parseFloat(draftTarget);
    if (!Number.isFinite(nextCurrent) || nextCurrent < 0) {
      setErrorMsg('当前进度须为大于等于 0 的数字');
      return;
    }
    if (!Number.isFinite(nextTarget) || nextTarget <= 0) {
      setErrorMsg('目标值须为大于 0 的数字');
      return;
    }
    const nextLabel = draftLabel.trim().slice(0, 80);
    const nextUnit = draftUnit.trim().slice(0, 20);
    if (!nextLabel || !nextUnit) {
      setErrorMsg('名称与单位不能为空');
      return;
    }

    const { caption: _oldCaption, ...rest } = data;
    const ok = await commit({
      ...rest,
      label: nextLabel,
      current: nextCurrent,
      target: nextTarget,
      unit: nextUnit,
      variant: draftVariant,
      ...(draftCaption.trim() ? { caption: draftCaption.trim().slice(0, 160) } : {})
    });
    if (ok) setIsEditing(false);
  };

  const handleToggleMilestone = async (idx: number) => {
    if (saving) return;
    const nextMilestones = milestones.map((m, i) => {
      if (i !== idx) return m;
      const wasReached = m.reached ?? data.current >= m.value;
      return { ...m, reached: !wasReached };
    });
    await commit({ ...data, milestones: nextMilestones });
  };

  const handleDeleteMilestone = async (idx: number) => {
    if (saving) return;
    const nextMilestones = milestones.filter((_, i) => i !== idx);
    await commit({ ...data, milestones: nextMilestones });
  };

  const handleAddMilestone = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (saving) return;
    const label = msLabel.trim().slice(0, 60);
    if (!label) return;
    const parsedVal = Number.parseFloat(msValue);
    const value =
      Number.isFinite(parsedVal) && parsedVal >= 0
        ? parsedVal
        : Math.max(0, Math.round(data.target * 0.5));
    const nextMilestones = [
      ...milestones,
      { label, value, reached: data.current >= value }
    ];
    const ok = await commit({ ...data, milestones: nextMilestones });
    if (ok) {
      setMsLabel('');
      setMsValue('');
      setAddingMilestone(false);
    }
  };

  const visibleMilestones = compact ? milestones.slice(0, 3) : milestones;

  return (
    <div
      className="cz-mold cz-progress-mold"
      data-mold="progress-ring"
      data-variant={data.variant}
      {...surfaceAttrs}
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

      {errorMsg && (
        <p className="cz-mold-error" role="alert">
          {errorMsg}
        </p>
      )}

      {canEdit && (
        <div
          className="cz-progress-controls"
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
        >
          <div className="cz-progress-stepper-row">
            <div className="cz-progress-stepper">
              <button
                type="button"
                className="cz-mold-pill-btn cz-mono-num"
                aria-label={`进度减 ${step}`}
                disabled={saving || data.current <= 0}
                onClick={() => void handleStep(-step)}
              >
                <span>-{step}</span>
              </button>
              <button
                type="button"
                className="cz-mold-pill-btn is-primary cz-mono-num"
                aria-label={`进度加 ${step}`}
                disabled={saving}
                onClick={() => void handleStep(step)}
              >
                <span>+{step}</span>
              </button>
            </div>
            <form className="cz-progress-delta-form" onSubmit={handleQuickDelta}>
              <input
                type="number"
                className="cz-mold-input cz-progress-delta-input cz-mono-num"
                aria-label={profile.deltaAriaLabel}
                placeholder={profile.deltaPlaceholder}
                min={0.01}
                step="any"
                value={deltaInput}
                disabled={saving}
                onChange={(e) => setDeltaInput(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setDeltaInput(''))}
              />
              <button
                type="submit"
                className="cz-mold-pill-btn is-ghost cz-progress-delta-btn"
                disabled={saving || !hasValidDelta}
              >
                <span>+ {profile.deltaActionLabel}</span>
              </button>
            </form>
          </div>
          <div className="cz-mold-toolbar-group">
            {!compact && (
              <button
                type="button"
                className="cz-mold-pill-btn is-ghost"
                onClick={() => {
                  setMsValue(String(Math.round(data.target * 0.5)));
                  setAddingMilestone((v) => !v);
                }}
              >
                <Plus size={13} />
                <span>添加里程碑</span>
              </button>
            )}
            <button
              type="button"
              className={`cz-mold-pill-btn is-ghost${isEditing ? ' is-active' : ''}`}
              aria-label="编辑进度目标"
              onClick={() => (isEditing ? setIsEditing(false) : openEditor())}
            >
              <Pencil size={13} />
              <span>编辑</span>
            </button>
          </div>
        </div>
      )}

      {isEditing && canEdit && (
        <form
          className="cz-mold-form"
          onSubmit={handleSaveSettings}
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
        >
          <div className="cz-mold-form-grid">
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`pr-cur-${cardId}`}>
                当前数值
              </label>
              <input
                id={`pr-cur-${cardId}`}
                type="number"
                className="cz-mold-input cz-mono-num"
                min={0}
                step="any"
                value={draftCurrent}
                onChange={(e) => setDraftCurrent(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setIsEditing(false))}
              />
            </div>
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`pr-tgt-${cardId}`}>
                目标数值
              </label>
              <input
                id={`pr-tgt-${cardId}`}
                type="number"
                className="cz-mold-input cz-mono-num"
                min={0.01}
                step="any"
                value={draftTarget}
                onChange={(e) => setDraftTarget(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setIsEditing(false))}
              />
            </div>
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`pr-label-${cardId}`}>
                目标名称
              </label>
              <input
                id={`pr-label-${cardId}`}
                type="text"
                className="cz-mold-input"
                maxLength={80}
                value={draftLabel}
                onChange={(e) => setDraftLabel(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setIsEditing(false))}
              />
            </div>
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`pr-unit-${cardId}`}>
                单位
              </label>
              <input
                id={`pr-unit-${cardId}`}
                type="text"
                className="cz-mold-input"
                maxLength={20}
                value={draftUnit}
                onChange={(e) => setDraftUnit(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setIsEditing(false))}
              />
            </div>
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`pr-var-${cardId}`}>
                展示样式
              </label>
              <select
                id={`pr-var-${cardId}`}
                className="cz-mold-select"
                value={draftVariant}
                onChange={(e) => setDraftVariant(e.target.value as 'ring' | 'bar')}
              >
                <option value="ring">环形仪表</option>
                <option value="bar">刻度进度条</option>
              </select>
            </div>
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`pr-cap-${cardId}`}>
                底部说明
              </label>
              <input
                id={`pr-cap-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder="可选备注"
                maxLength={160}
                value={draftCaption}
                onChange={(e) => setDraftCaption(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setIsEditing(false))}
              />
            </div>
          </div>
          <div className="cz-mold-form-actions">
            <button
              type="button"
              className="cz-mold-pill-btn"
              onClick={() => setIsEditing(false)}
            >
              取消
            </button>
            <button
              type="submit"
              className="cz-mold-pill-btn is-primary"
              disabled={saving}
            >
              保存
            </button>
          </div>
        </form>
      )}

      {addingMilestone && canEdit && (
        <form
          className="cz-mold-form"
          onSubmit={handleAddMilestone}
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
        >
          <div className="cz-mold-form-row">
            <input
              type="text"
              className="cz-mold-input"
              aria-label="里程碑名称"
              placeholder="里程碑名称（如 过半 / 阶段达标）"
              maxLength={60}
              value={msLabel}
              autoFocus
              style={{ flex: '2 1 140px' }}
              onChange={(e) => setMsLabel(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setAddingMilestone(false))}
            />
            <input
              type="number"
              className="cz-mold-input cz-mono-num"
              aria-label="里程碑节点值"
              placeholder="节点值"
              min={0}
              step="any"
              value={msValue}
              style={{ flex: '1 1 80px' }}
              onChange={(e) => setMsValue(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setAddingMilestone(false))}
            />
          </div>
          <div className="cz-mold-form-actions">
            <button
              type="button"
              className="cz-mold-pill-btn"
              onClick={() => setAddingMilestone(false)}
            >
              取消
            </button>
            <button
              type="submit"
              className="cz-mold-pill-btn is-primary"
              disabled={saving || !msLabel.trim()}
            >
              添加
            </button>
          </div>
        </form>
      )}

      {visibleMilestones.length > 0 && (
        <div className="cz-milestone-row" onClick={stopCardEvent}>
          {visibleMilestones.map((m, idx) => {
            const reached = m.reached ?? data.current >= m.value;
            if (!canEdit) {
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
            }
            return (
              <span key={`${m.label}-${idx}`} className="cz-milestone-chip-wrap">
                <button
                  type="button"
                  className={`cz-milestone-pill-btn${reached ? ' is-reached' : ''}`}
                  aria-pressed={reached}
                  disabled={saving}
                  onClick={() => void handleToggleMilestone(idx)}
                >
                  <span className="cz-milestone-dot" aria-hidden="true">
                    {reached ? '✓' : '○'}
                  </span>
                  <span>{m.label}</span>
                </button>
                <button
                  type="button"
                  className="cz-milestone-del-btn"
                  aria-label={`删除里程碑 ${m.label}`}
                  disabled={saving}
                  onClick={() => void handleDeleteMilestone(idx)}
                >
                  <X size={12} />
                </button>
              </span>
            );
          })}
        </div>
      )}

      {data.caption && <p className="cz-progress-caption">{data.caption}</p>}
    </div>
  );
};
