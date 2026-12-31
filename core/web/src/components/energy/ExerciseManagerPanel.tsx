import React, { useState } from 'react';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  EXERCISE_PALETTE_COLORS,
  WORKOUT_CATEGORIES,
  WORKOUT_CATEGORY_LABELS,
  type CreateExerciseInput,
  type UpdateExerciseInput,
  type WorkoutCategory,
  type WorkoutExercise
} from '../../../../energy/types.js';

export interface ExerciseManagerPanelProps {
  exercises: readonly WorkoutExercise[];
  busy: boolean;
  onCreate: (input: CreateExerciseInput) => Promise<void>;
  onUpdate: (exerciseId: string, patch: UpdateExerciseInput) => Promise<void>;
  onDelete: (exerciseId: string) => Promise<void>;
  onClose: () => void;
}

const COMMON_UNITS = ['公里', '个', '分钟', '组', '米', '千卡'];

function parsePresetNumbers(raw: string): number[] {
  return raw
    .split(/[,，、\s]+/)
    .map((s) => Number.parseFloat(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0)
    .slice(0, 6);
}

interface ExerciseDraft {
  name: string;
  category: WorkoutCategory;
  unit: string;
  presetsText: string;
  dailyTargetText: string;
  minutesPerUnitText: string;
  color: string;
}

function createEmptyDraft(index: number): ExerciseDraft {
  return {
    name: '',
    category: 'cardio',
    unit: '分钟',
    presetsText: '15, 30, 45',
    dailyTargetText: '',
    minutesPerUnitText: '1',
    color: EXERCISE_PALETTE_COLORS[index % EXERCISE_PALETTE_COLORS.length]
  };
}

function draftFromExercise(ex: WorkoutExercise): ExerciseDraft {
  return {
    name: ex.name,
    category: ex.category,
    unit: ex.unit,
    presetsText: ex.quickPresets.join(', '),
    dailyTargetText: typeof ex.dailyTarget === 'number' ? String(ex.dailyTarget) : '',
    minutesPerUnitText:
      typeof ex.minutesPerUnit === 'number' ? String(ex.minutesPerUnit) : '',
    color: ex.color ?? EXERCISE_PALETTE_COLORS[0]
  };
}

export const ExerciseManagerPanel: React.FC<ExerciseManagerPanelProps> = ({
  exercises,
  busy,
  onCreate,
  onUpdate,
  onDelete,
  onClose
}) => {
  const [editingId, setEditingId] = useState<string | 'new' | null>(null);
  const [draft, setDraft] = useState<ExerciseDraft>(() =>
    createEmptyDraft(exercises.length)
  );
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const openNew = () => {
    setError(null);
    setConfirmDeleteId(null);
    setDraft(createEmptyDraft(exercises.length));
    setEditingId('new');
  };

  const openEdit = (ex: WorkoutExercise) => {
    setError(null);
    setConfirmDeleteId(null);
    setDraft(draftFromExercise(ex));
    setEditingId(ex.id);
  };

  const handleUnitChip = (unit: string) => {
    setDraft((prev) => {
      const next = { ...prev, unit };
      if (editingId === 'new') {
        if (unit === '公里') {
          next.presetsText = '2, 3, 5, 10';
          next.minutesPerUnitText = '6';
        } else if (unit === '个') {
          next.presetsText = '15, 20, 30, 50';
          next.minutesPerUnitText = '0.06';
        } else if (unit === '分钟') {
          next.presetsText = '10, 20, 30, 45';
          next.minutesPerUnitText = '1';
        } else if (unit === '米') {
          next.presetsText = '400, 800, 1000, 1500';
          next.minutesPerUnitText = '0.02';
        } else if (unit === '组') {
          next.presetsText = '1, 2, 3, 5';
          next.minutesPerUnitText = '3';
        }
      }
      return next;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const name = draft.name.trim();
    const unit = draft.unit.trim();
    const presets = parsePresetNumbers(draft.presetsText);

    if (!name) {
      setError('请填写运动名称（如跑步、深蹲、游泳）');
      return;
    }
    if (!unit) {
      setError('请填写计量单位（如公里、个、分钟）');
      return;
    }
    if (presets.length === 0) {
      setError('请至少输入一个大于 0 的快捷打卡档位，用逗号隔开');
      return;
    }

    const parsedTarget = draft.dailyTargetText.trim()
      ? Number.parseFloat(draft.dailyTargetText)
      : null;
    if (parsedTarget !== null && (!Number.isFinite(parsedTarget) || parsedTarget <= 0)) {
      setError('每日目标请填写大于 0 的数字，或留空');
      return;
    }

    const parsedMpu = draft.minutesPerUnitText.trim()
      ? Number.parseFloat(draft.minutesPerUnitText)
      : null;
    if (parsedMpu !== null && (!Number.isFinite(parsedMpu) || parsedMpu < 0)) {
      setError('每单位估算耗时不能为负数');
      return;
    }

    try {
      if (editingId === 'new') {
        await onCreate({
          name,
          category: draft.category,
          unit,
          quickPresets: presets,
          dailyTarget: parsedTarget,
          minutesPerUnit: parsedMpu,
          color: draft.color
        });
      } else if (editingId) {
        await onUpdate(editingId, {
          name,
          category: draft.category,
          unit,
          quickPresets: presets,
          dailyTarget: parsedTarget,
          minutesPerUnit: parsedMpu,
          color: draft.color
        });
      }
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败');
    }
  };

  return (
    <section
      className="cz-energy-manager"
      aria-label="自定义运动项目管理"
    >
      <div className="cz-energy-manager-head">
        <div>
          <h3>运动项目与快捷档位设置</h3>
          <p className="cz-muted-text">
            自定义常做运动的名称、单位、一键打卡档位与每日目标，保存后立即可在打卡台使用。
          </p>
        </div>
        <div className="cz-energy-manager-head-actions">
          <button
            type="button"
            className="cz-btn cz-btn-compact is-primary"
            onClick={openNew}
            disabled={busy}
          >
            <Plus size={14} aria-hidden="true" />
            <span>新增运动</span>
          </button>
          <button
            type="button"
            className="cz-btn cz-btn-compact"
            onClick={onClose}
            aria-label="收起运动项目管理"
          >
            <X size={14} aria-hidden="true" />
            <span>完成</span>
          </button>
        </div>
      </div>

      {editingId !== null && (
        <form className="cz-energy-ex-form" onSubmit={handleSubmit}>
          <div className="cz-energy-ex-form-title">
            <strong>{editingId === 'new' ? '新增自定义运动' : `编辑「${draft.name}」`}</strong>
            <button
              type="button"
              className="cz-energy-icon-btn"
              onClick={() => setEditingId(null)}
              aria-label="取消编辑"
            >
              <X size={15} />
            </button>
          </div>

          <div className="cz-energy-ex-form-grid">
            <label className="cz-energy-field">
              <span>运动名称</span>
              <input
                type="text"
                maxLength={32}
                placeholder="如：跑步、深蹲、游泳、平板支撑"
                value={draft.name}
                autoFocus
                onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
              />
            </label>

            <label className="cz-energy-field">
              <span>运动大类</span>
              <select
                value={draft.category}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, category: e.target.value as WorkoutCategory }))
                }
              >
                {WORKOUT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {WORKOUT_CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
            </label>

            <label className="cz-energy-field">
              <span>计量单位</span>
              <input
                type="text"
                maxLength={12}
                placeholder="公里 / 个 / 分钟"
                value={draft.unit}
                onChange={(e) => setDraft((p) => ({ ...p, unit: e.target.value }))}
              />
              <div className="cz-energy-unit-chips">
                {COMMON_UNITS.map((u) => (
                  <button
                    key={u}
                    type="button"
                    className={`cz-energy-mini-chip${draft.unit === u ? ' is-active' : ''}`}
                    onClick={() => handleUnitChip(u)}
                  >
                    {u}
                  </button>
                ))}
              </div>
            </label>

            <label className="cz-energy-field">
              <span>快捷打卡档位（逗号分隔）</span>
              <input
                type="text"
                className="cz-mono-num"
                placeholder="如：15, 20, 30, 50"
                value={draft.presetsText}
                onChange={(e) => setDraft((p) => ({ ...p, presetsText: e.target.value }))}
              />
            </label>

            <label className="cz-energy-field">
              <span>每日目标（可选 · 用于趋势参考线）</span>
              <input
                type="number"
                className="cz-mono-num"
                step="any"
                min="0"
                placeholder={`如：5 ${draft.unit || ''}`}
                value={draft.dailyTargetText}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, dailyTargetText: e.target.value }))
                }
              />
            </label>

            <label className="cz-energy-field">
              <span>每 1 {draft.unit || '单位'} 估算耗时（分钟，可选）</span>
              <input
                type="number"
                className="cz-mono-num"
                step="any"
                min="0"
                placeholder="未填时长时用于统计总时长"
                value={draft.minutesPerUnitText}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, minutesPerUnitText: e.target.value }))
                }
              />
            </label>
          </div>

          <div className="cz-energy-color-row">
            <span className="cz-energy-color-label">图表代表色</span>
            <div className="cz-energy-color-swatches">
              {EXERCISE_PALETTE_COLORS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  className={`cz-energy-swatch${draft.color === hex ? ' is-selected' : ''}`}
                  style={{ backgroundColor: hex }}
                  aria-label={`选择颜色 ${hex}`}
                  aria-pressed={draft.color === hex}
                  onClick={() => setDraft((p) => ({ ...p, color: hex }))}
                >
                  {draft.color === hex && <Check size={12} color="#fff" strokeWidth={2.5} />}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <p className="cz-energy-inline-error" role="alert">
              {error}
            </p>
          )}

          <div className="cz-energy-ex-form-actions">
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => setEditingId(null)}
            >
              取消
            </button>
            <button
              type="submit"
              className="cz-btn cz-btn-compact is-primary"
              disabled={busy}
            >
              {busy ? '保存中…' : '保存运动设置'}
            </button>
          </div>
        </form>
      )}

      <div className="cz-energy-ex-list">
        {exercises.map((ex) => (
          <div key={ex.id} className="cz-energy-ex-row">
            <span
              className="cz-energy-dot"
              style={{ backgroundColor: ex.color ?? EXERCISE_PALETTE_COLORS[0] }}
              aria-hidden="true"
            />
            <div className="cz-energy-ex-row-info">
              <div className="cz-energy-ex-row-head">
                <strong>{ex.name}</strong>
                <span className="cz-energy-tag">{WORKOUT_CATEGORY_LABELS[ex.category]}</span>
                <span className="cz-energy-tag is-mono">单位：{ex.unit}</span>
                {typeof ex.dailyTarget === 'number' && (
                  <span className="cz-energy-tag is-mono">
                    日目标 {ex.dailyTarget} {ex.unit}
                  </span>
                )}
              </div>
              <div className="cz-energy-ex-row-presets">
                快捷档位：
                {ex.quickPresets.map((val) => (
                  <span key={val} className="cz-energy-preset-badge cz-mono-num">
                    +{val} {ex.unit}
                  </span>
                ))}
              </div>
            </div>
            <div className="cz-energy-ex-row-actions">
              <button
                type="button"
                className="cz-energy-icon-btn"
                title={`编辑 ${ex.name}`}
                aria-label={`编辑 ${ex.name}`}
                onClick={() => openEdit(ex)}
                disabled={busy}
              >
                <Pencil size={14} />
              </button>
              {exercises.length > 1 && (
                confirmDeleteId === ex.id ? (
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact cz-energy-danger-btn"
                    disabled={busy}
                    onClick={async () => {
                      await onDelete(ex.id);
                      setConfirmDeleteId(null);
                    }}
                  >
                    确认删除
                  </button>
                ) : (
                  <button
                    type="button"
                    className="cz-energy-icon-btn is-danger"
                    title={`删除 ${ex.name}（保留历史打卡）`}
                    aria-label={`删除 ${ex.name}`}
                    onClick={() => setConfirmDeleteId(ex.id)}
                    disabled={busy}
                  >
                    <Trash2 size={14} />
                  </button>
                )
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
};
