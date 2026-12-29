import React, { useState } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import type { RecipeStepsPayload } from '../schema/molds.js';
import {
  handleEditorKeyDown,
  parseTagList,
  stopCardEvent,
  type MoldMutationHandler
} from './types.js';

export interface RecipeStepsMoldProps {
  packId?: string;
  cardId?: string;
  data: RecipeStepsPayload;
  compact?: boolean;
  onMutateCard?: MoldMutationHandler;
}

export const RecipeStepsMold: React.FC<RecipeStepsMoldProps> = ({
  packId = '',
  cardId = '',
  data,
  compact = false,
  onMutateCard
}) => {
  const canEdit = Boolean(onMutateCard && packId && cardId);
  const [expandedStep, setExpandedStep] = useState<number | null>(compact ? null : 1);

  // Ingredient add state
  const [addingIng, setAddingIng] = useState(false);
  const [ingName, setIngName] = useState('');
  const [ingAmount, setIngAmount] = useState('');
  const [ingInStock, setIngInStock] = useState(true);

  // Step add / edit state
  const [addingStep, setAddingStep] = useState(false);
  const [stepTitle, setStepTitle] = useState('');
  const [stepInstruction, setStepInstruction] = useState('');
  const [stepDuration, setStepDuration] = useState('');

  const [editingStepIdx, setEditingStepIdx] = useState<number | null>(null);
  const [editStepTitle, setEditStepTitle] = useState('');
  const [editStepInstruction, setEditStepInstruction] = useState('');
  const [editStepDuration, setEditStepDuration] = useState('');

  // Meta edit state
  const [editingMeta, setEditingMeta] = useState(false);
  const [draftPrep, setDraftPrep] = useState(String(data.prepTimeMinutes ?? 0));
  const [draftCal, setDraftCal] = useState(
    typeof data.calories === 'number' ? String(data.calories) : ''
  );
  const [draftServings, setDraftServings] = useState(
    typeof data.servings === 'number' ? String(data.servings) : ''
  );
  const [draftTags, setDraftTags] = useState((data.tags ?? []).join(' '));
  const [draftTips, setDraftTips] = useState(data.tips ?? '');

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const ingredients = data.ingredients ?? [];
  const sortedSteps = [...(data.steps ?? [])].sort((a, b) => a.stepNumber - b.stepNumber);
  const stepsToRender = compact ? sortedSteps.slice(0, 4) : sortedSteps;
  const isCompletelyEmpty = ingredients.length === 0 && sortedSteps.length === 0;

  const commit = async (nextData: RecipeStepsPayload): Promise<boolean> => {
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

  const handleToggleIngredientStock = async (idx: number) => {
    if (!canEdit || saving) return;
    const nextIngredients = ingredients.map((ing, i) =>
      i === idx ? { ...ing, inStock: ing.inStock !== true } : ing
    );
    await commit({ ...data, ingredients: nextIngredients });
  };

  const handleDeleteIngredient = async (idx: number) => {
    if (!canEdit || saving) return;
    const nextIngredients = ingredients.filter((_, i) => i !== idx);
    await commit({ ...data, ingredients: nextIngredients });
  };

  const handleAddIngredient = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const name = ingName.trim().slice(0, 60);
    if (!name || saving) return;
    const amount = ingAmount.trim().slice(0, 40) || '适量';
    const nextIngredients = [...ingredients, { name, amount, inStock: ingInStock }];
    const ok = await commit({ ...data, ingredients: nextIngredients });
    if (ok) {
      setIngName('');
      setIngAmount('');
      setIngInStock(true);
      setAddingIng(false);
    }
  };

  const renumberSteps = (steps: RecipeStepsPayload['steps']): RecipeStepsPayload['steps'] =>
    steps.map((s, idx) => ({ ...s, stepNumber: idx + 1 }));

  const handleAddStep = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const instruction = stepInstruction.trim().slice(0, 400);
    if (!instruction || saving) return;
    const dur = Number.parseFloat(stepDuration);
    const newStep = {
      stepNumber: sortedSteps.length + 1,
      ...(stepTitle.trim() ? { title: stepTitle.trim().slice(0, 60) } : {}),
      instruction,
      ...(Number.isFinite(dur) && dur >= 0 ? { durationMinutes: dur } : {})
    };
    const ok = await commit({ ...data, steps: [...sortedSteps, newStep] });
    if (ok) {
      setStepTitle('');
      setStepInstruction('');
      setStepDuration('');
      setAddingStep(false);
    }
  };

  const openStepEdit = (idx: number) => {
    const target = sortedSteps[idx];
    if (!target) return;
    setEditingStepIdx(idx);
    setEditStepTitle(target.title ?? '');
    setEditStepInstruction(target.instruction);
    setEditStepDuration(
      typeof target.durationMinutes === 'number' ? String(target.durationMinutes) : ''
    );
  };

  const handleSaveStepEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (editingStepIdx === null || saving) return;
    const instruction = editStepInstruction.trim().slice(0, 400);
    if (!instruction) return;
    const dur = Number.parseFloat(editStepDuration);
    const nextSteps = sortedSteps.map((s, idx) =>
      idx === editingStepIdx
        ? {
            stepNumber: s.stepNumber,
            ...(editStepTitle.trim() ? { title: editStepTitle.trim().slice(0, 60) } : {}),
            instruction,
            ...(Number.isFinite(dur) && dur >= 0 ? { durationMinutes: dur } : {})
          }
        : s
    );
    const ok = await commit({ ...data, steps: renumberSteps(nextSteps) });
    if (ok) setEditingStepIdx(null);
  };

  const handleDeleteStep = async (idx: number) => {
    if (saving) return;
    const nextSteps = renumberSteps(sortedSteps.filter((_, i) => i !== idx));
    if (editingStepIdx === idx) setEditingStepIdx(null);
    await commit({ ...data, steps: nextSteps });
  };

  const openMetaEditor = () => {
    setDraftPrep(String(data.prepTimeMinutes ?? 0));
    setDraftCal(typeof data.calories === 'number' ? String(data.calories) : '');
    setDraftServings(typeof data.servings === 'number' ? String(data.servings) : '');
    setDraftTags((data.tags ?? []).join(' '));
    setDraftTips(data.tips ?? '');
    setEditingMeta(true);
  };

  const handleSaveMeta = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (saving) return;
    const prep = Math.max(0, Math.round(Number.parseFloat(draftPrep) || 0));
    const cal = Number.parseFloat(draftCal);
    const servings = Number.parseFloat(draftServings);

    const nextPayload: RecipeStepsPayload = {
      ...(data.title ? { title: data.title } : {}),
      prepTimeMinutes: prep,
      ...(draftCal.trim() && Number.isFinite(cal) && cal >= 0 ? { calories: cal } : {}),
      ...(draftServings.trim() && Number.isFinite(servings) && servings > 0
        ? { servings }
        : {}),
      tags: parseTagList(draftTags, 30),
      ingredients,
      steps: sortedSteps,
      ...(draftTips.trim() ? { tips: draftTips.trim().slice(0, 300) } : {})
    };
    const ok = await commit(nextPayload);
    if (ok) setEditingMeta(false);
  };

  return (
    <div className="cz-mold cz-recipe-mold" data-mold="recipe-steps">
      {/* Recessed Culinary Telemetry Strip */}
      <div className="cz-recipe-hud">
        <div className="cz-recipe-hud-cell">
          <span className="cz-recipe-hud-label">预计耗时</span>
          <strong className="cz-recipe-hud-val cz-mono-num">{data.prepTimeMinutes}m</strong>
        </div>
        {typeof data.calories === 'number' && (
          <div className="cz-recipe-hud-cell">
            <span className="cz-recipe-hud-label">估算热量</span>
            <strong className="cz-recipe-hud-val cz-mono-num">{data.calories} kcal</strong>
          </div>
        )}
        {typeof data.servings === 'number' && (
          <div className="cz-recipe-hud-cell">
            <span className="cz-recipe-hud-label">出品分量</span>
            <strong className="cz-recipe-hud-val cz-mono-num">{data.servings} 份</strong>
          </div>
        )}
      </div>

      {canEdit && (
        <div className="cz-mold-toolbar" onClick={stopCardEvent}>
          <div className="cz-mold-toolbar-group">
            <button
              type="button"
              className="cz-mold-pill-btn is-ghost"
              onClick={() => setAddingIng((v) => !v)}
            >
              <Plus size={13} />
              <span>添加食材</span>
            </button>
            <button
              type="button"
              className="cz-mold-pill-btn is-ghost"
              onClick={() => setAddingStep((v) => !v)}
            >
              <Plus size={13} />
              <span>添加步骤</span>
            </button>
          </div>
          {!compact && (
            <button
              type="button"
              className={`cz-mold-pill-btn is-ghost${editingMeta ? ' is-active' : ''}`}
              onClick={() => (editingMeta ? setEditingMeta(false) : openMetaEditor())}
            >
              <Pencil size={13} />
              <span>编辑信息</span>
            </button>
          )}
        </div>
      )}

      {errorMsg && (
        <p className="cz-mold-error" role="alert">
          {errorMsg}
        </p>
      )}

      {editingMeta && canEdit && (
        <form className="cz-mold-form" onSubmit={handleSaveMeta} onClick={stopCardEvent}>
          <div className="cz-mold-form-grid">
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`rc-prep-${cardId}`}>
                预计耗时（分钟）
              </label>
              <input
                id={`rc-prep-${cardId}`}
                type="number"
                className="cz-mold-input cz-mono-num"
                min={0}
                value={draftPrep}
                onChange={(e) => setDraftPrep(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingMeta(false))}
              />
            </div>
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`rc-cal-${cardId}`}>
                估算热量（kcal）
              </label>
              <input
                id={`rc-cal-${cardId}`}
                type="number"
                className="cz-mold-input cz-mono-num"
                min={0}
                placeholder="可选"
                value={draftCal}
                onChange={(e) => setDraftCal(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingMeta(false))}
              />
            </div>
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`rc-serv-${cardId}`}>
                份数
              </label>
              <input
                id={`rc-serv-${cardId}`}
                type="number"
                className="cz-mold-input cz-mono-num"
                min={0.5}
                step="any"
                placeholder="可选"
                value={draftServings}
                onChange={(e) => setDraftServings(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingMeta(false))}
              />
            </div>
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`rc-tags-${cardId}`}>
                标签
              </label>
              <input
                id={`rc-tags-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder="如 高蛋白 快手"
                value={draftTags}
                onChange={(e) => setDraftTags(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingMeta(false))}
              />
            </div>
            <div className="cz-mold-field is-full">
              <label className="cz-mold-field-label" htmlFor={`rc-tips-${cardId}`}>
                小贴士
              </label>
              <input
                id={`rc-tips-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder="可选，如 火候或替换建议"
                maxLength={300}
                value={draftTips}
                onChange={(e) => setDraftTips(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingMeta(false))}
              />
            </div>
          </div>
          <div className="cz-mold-form-actions">
            <button
              type="button"
              className="cz-mold-pill-btn"
              onClick={() => setEditingMeta(false)}
            >
              取消
            </button>
            <button type="submit" className="cz-mold-pill-btn is-primary" disabled={saving}>
              保存
            </button>
          </div>
        </form>
      )}

      {(data.tags ?? []).length > 0 && (
        <div className="cz-recipe-tags">
          {data.tags.map((tag) => (
            <span key={tag} className="cz-recipe-tag">
              #{tag}
            </span>
          ))}
        </div>
      )}

      {addingIng && canEdit && (
        <form className="cz-mold-form" onSubmit={handleAddIngredient} onClick={stopCardEvent}>
          <div className="cz-mold-form-row">
            <input
              type="text"
              className="cz-mold-input"
              aria-label="食材或装备名称"
              placeholder="食材/装备名称（如 鸡胸肉）"
              maxLength={60}
              value={ingName}
              autoFocus
              style={{ flex: '2 1 120px' }}
              onChange={(e) => setIngName(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setAddingIng(false))}
            />
            <input
              type="text"
              className="cz-mold-input"
              aria-label="用量"
              placeholder="用量（默认 适量）"
              maxLength={40}
              value={ingAmount}
              style={{ flex: '1 1 90px' }}
              onChange={(e) => setIngAmount(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setAddingIng(false))}
            />
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                fontSize: '0.8rem',
                color: 'var(--cz-text-secondary)',
                cursor: 'pointer'
              }}
            >
              <input
                type="checkbox"
                checked={ingInStock}
                onChange={(e) => setIngInStock(e.target.checked)}
              />
              <span>已有库存</span>
            </label>
          </div>
          <div className="cz-mold-form-actions">
            <button
              type="button"
              className="cz-mold-pill-btn"
              onClick={() => setAddingIng(false)}
            >
              取消
            </button>
            <button
              type="submit"
              className="cz-mold-pill-btn is-primary"
              disabled={saving || !ingName.trim()}
            >
              添加食材
            </button>
          </div>
        </form>
      )}

      {addingStep && canEdit && (
        <form
          className="cz-mold-form"
          onSubmit={handleAddStep}
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
        >
          <div className="cz-mold-form-row">
            <input
              type="text"
              className="cz-mold-input"
              aria-label="步骤标题"
              placeholder="步骤标题（可选，如 备菜）"
              maxLength={60}
              value={stepTitle}
              autoFocus
              style={{ flex: '2 1 130px' }}
              onChange={(e) => setStepTitle(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setAddingStep(false))}
            />
            <input
              type="number"
              className="cz-mold-input cz-mono-num"
              aria-label="步骤耗时"
              placeholder="分钟（可选）"
              min={0}
              value={stepDuration}
              style={{ flex: '1 1 84px' }}
              onChange={(e) => setStepDuration(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setAddingStep(false))}
            />
          </div>
          <textarea
            className="cz-mold-textarea"
            aria-label="步骤说明"
            placeholder="填写具体操作说明…"
            rows={2}
            maxLength={400}
            value={stepInstruction}
            style={{ minHeight: '64px' }}
            onChange={(e) => setStepInstruction(e.target.value)}
            onKeyDown={(e) => handleEditorKeyDown(e, () => setAddingStep(false))}
          />
          <div className="cz-mold-form-actions">
            <button
              type="button"
              className="cz-mold-pill-btn"
              onClick={() => setAddingStep(false)}
            >
              取消
            </button>
            <button
              type="submit"
              className="cz-mold-pill-btn is-primary"
              disabled={saving || !stepInstruction.trim()}
            >
              添加步骤
            </button>
          </div>
        </form>
      )}

      {isCompletelyEmpty ? (
        <div className="cz-mold-empty">
          <p className="cz-mold-empty-text">
            还没有添加食材和步骤，从第一味食材或第一步开始记录吧。
          </p>
          {canEdit && (
            <div className="cz-mold-empty-actions" onClick={stopCardEvent}>
              <button
                type="button"
                className="cz-mold-pill-btn is-primary"
                onClick={() => setAddingIng(true)}
              >
                <Plus size={13} />
                <span>+ 添加食材</span>
              </button>
              <button
                type="button"
                className="cz-mold-pill-btn"
                onClick={() => setAddingStep(true)}
              >
                <Plus size={13} />
                <span>+ 添加步骤</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          {ingredients.length > 0 && (
            <div className="cz-recipe-ingredients">
              <div className="cz-section-mini-label">
                食材 / 装备清单{canEdit ? '（点按切换库存状态）' : ''}
              </div>
              <div className="cz-ingredient-chips" onClick={stopCardEvent}>
                {ingredients.map((ing, idx) => {
                  const statusClass =
                    ing.inStock === true
                      ? ' is-in-stock'
                      : ing.inStock === false
                        ? ' is-missing'
                        : '';
                  if (!canEdit) {
                    return (
                      <span
                        key={`${ing.name}-${idx}`}
                        className={`cz-ingredient-chip${statusClass}`}
                      >
                        <span className="cz-ingredient-state" aria-hidden="true">
                          {ing.inStock === true ? '✓' : ing.inStock === false ? '缺' : '·'}
                        </span>
                        <span className="cz-ingredient-name">{ing.name}</span>
                        {ing.amount && (
                          <span className="cz-ingredient-amt cz-mono-num">{ing.amount}</span>
                        )}
                      </span>
                    );
                  }
                  return (
                    <span
                      key={`${ing.name}-${idx}`}
                      className={`cz-ingredient-chip-wrap${statusClass}`}
                    >
                      <button
                        type="button"
                        className="cz-ingredient-toggle-btn"
                        aria-pressed={ing.inStock === true}
                        aria-label={`切换 ${ing.name} 库存状态`}
                        disabled={saving}
                        onClick={() => void handleToggleIngredientStock(idx)}
                      >
                        <span className="cz-ingredient-state" aria-hidden="true">
                          {ing.inStock === true ? '✓' : ing.inStock === false ? '缺' : '·'}
                        </span>
                        <span className="cz-ingredient-name">{ing.name}</span>
                        {ing.amount && (
                          <span className="cz-ingredient-amt cz-mono-num">{ing.amount}</span>
                        )}
                      </button>
                      <button
                        type="button"
                        className="cz-ingredient-del-btn"
                        aria-label={`删除食材 ${ing.name}`}
                        disabled={saving}
                        onClick={() => void handleDeleteIngredient(idx)}
                      >
                        <X size={12} />
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          <div className="cz-ticket-perforation" aria-hidden="true">
            <span className="cz-ticket-perf-label cz-mono-num">操作步骤</span>
          </div>

          {stepsToRender.length === 0 ? (
            <div className="cz-mold-empty" onClick={stopCardEvent}>
              <p className="cz-mold-empty-text">还没有步骤记录。</p>
              {canEdit && (
                <button
                  type="button"
                  className="cz-mold-pill-btn is-primary"
                  onClick={() => setAddingStep(true)}
                >
                  <Plus size={13} />
                  <span>+ 添加步骤</span>
                </button>
              )}
            </div>
          ) : (
            <ol className="cz-recipe-steps-list">
              {stepsToRender.map((step, idx) => {
                const isExpanded = !compact || expandedStep === step.stepNumber;
                const isEditingThis = editingStepIdx === idx;

                if (isEditingThis) {
                  return (
                    <li
                      key={`edit-step-${step.stepNumber}`}
                      className="cz-recipe-step is-expanded"
                      onClick={stopCardEvent}
                    >
                      <span className="cz-step-number cz-mono-num">{step.stepNumber}</span>
                      <form className="cz-mold-form" onSubmit={handleSaveStepEdit}>
                        <div className="cz-mold-form-row">
                          <input
                            type="text"
                            className="cz-mold-input"
                            aria-label="编辑步骤标题"
                            placeholder="步骤标题"
                            maxLength={60}
                            value={editStepTitle}
                            autoFocus
                            style={{ flex: '2 1 130px' }}
                            onChange={(e) => setEditStepTitle(e.target.value)}
                            onKeyDown={(e) =>
                              handleEditorKeyDown(e, () => setEditingStepIdx(null))
                            }
                          />
                          <input
                            type="number"
                            className="cz-mold-input cz-mono-num"
                            aria-label="编辑步骤耗时"
                            placeholder="分钟"
                            min={0}
                            value={editStepDuration}
                            style={{ flex: '1 1 80px' }}
                            onChange={(e) => setEditStepDuration(e.target.value)}
                            onKeyDown={(e) =>
                              handleEditorKeyDown(e, () => setEditingStepIdx(null))
                            }
                          />
                        </div>
                        <textarea
                          className="cz-mold-textarea"
                          aria-label="编辑步骤说明"
                          rows={2}
                          maxLength={400}
                          value={editStepInstruction}
                          style={{ minHeight: '64px' }}
                          onChange={(e) => setEditStepInstruction(e.target.value)}
                          onKeyDown={(e) =>
                            handleEditorKeyDown(e, () => setEditingStepIdx(null))
                          }
                        />
                        <div className="cz-mold-form-actions">
                          <button
                            type="button"
                            className="cz-mold-pill-btn"
                            onClick={() => setEditingStepIdx(null)}
                          >
                            取消
                          </button>
                          <button
                            type="submit"
                            className="cz-mold-pill-btn is-primary"
                            disabled={saving || !editStepInstruction.trim()}
                          >
                            保存
                          </button>
                        </div>
                      </form>
                    </li>
                  );
                }

                return (
                  <li
                    key={`${step.stepNumber}-${idx}`}
                    className={`cz-recipe-step${isExpanded ? ' is-expanded' : ''}`}
                  >
                    <div className="cz-recipe-step-top">
                      <button
                        type="button"
                        className="cz-recipe-step-header"
                        onClick={(e) => {
                          if (!compact) return;
                          e.stopPropagation();
                          setExpandedStep((prev) =>
                            prev === step.stepNumber ? null : step.stepNumber
                          );
                        }}
                      >
                        <span className="cz-step-number cz-mono-num">
                          {step.stepNumber}
                        </span>
                        <span className="cz-step-title">
                          {step.title || `步骤 ${step.stepNumber}`}
                        </span>
                        {typeof step.durationMinutes === 'number' && (
                          <span className="cz-step-duration cz-mono-num">
                            {step.durationMinutes}m
                          </span>
                        )}
                      </button>
                      {canEdit && (
                        <span className="cz-mold-row-actions" onClick={stopCardEvent}>
                          <button
                            type="button"
                            className="cz-mold-icon-btn"
                            aria-label={`编辑步骤 ${step.stepNumber}`}
                            onClick={() => openStepEdit(idx)}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            type="button"
                            className="cz-mold-icon-btn is-danger"
                            aria-label={`删除步骤 ${step.stepNumber}`}
                            disabled={saving}
                            onClick={() => void handleDeleteStep(idx)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </span>
                      )}
                    </div>
                    <p
                      className={`cz-recipe-step-instruction${isExpanded ? '' : ' is-clamped'}`}
                    >
                      {step.instruction}
                    </p>
                  </li>
                );
              })}
            </ol>
          )}
        </>
      )}

      {data.tips && (
        <div className="cz-recipe-tips">
          <span className="cz-recipe-tips-icon" aria-hidden="true">
            ✦
          </span>
          <span>{data.tips}</span>
        </div>
      )}
    </div>
  );
};
