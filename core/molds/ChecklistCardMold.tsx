import React, { useState } from 'react';
import {
  Check,
  Eraser,
  FolderPlus,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  X
} from 'lucide-react';
import type { ChecklistPayload } from '../schema/molds.js';
import { getChecklistCardProfile, getMoldSemanticMeta } from './domain-profiles.js';
import {
  buildMoldSurfaceAttributes,
  generateSafeId,
  handleEditorKeyDown,
  resolveEffectivePackCategory,
  stopCardEvent,
  type MoldActionContext,
  type MoldAestheticContext,
  type MoldMutationHandler
} from './types.js';

export type MoldToggleHandler = (
  packId: string,
  cardId: string,
  itemId: string,
  nextChecked?: boolean
) => void | Promise<void>;

export interface ChecklistCardMoldProps {
  packId: string;
  cardId: string;
  cardTitle?: string;
  data: ChecklistPayload;
  compact?: boolean;
  aestheticContext?: MoldAestheticContext;
  onToggleItem?: MoldToggleHandler;
  onMutateCard?: MoldMutationHandler;
  actionContext?: MoldActionContext;
}

type ChecklistPriority = 'low' | 'normal' | 'high';

const PRIORITY_LABELS: Record<ChecklistPriority, string> = {
  high: '重要',
  normal: '普通',
  low: '顺手'
};

export const ChecklistCardMold: React.FC<ChecklistCardMoldProps> = ({
  packId,
  cardId,
  cardTitle,
  data,
  compact = false,
  aestheticContext,
  onToggleItem,
  onMutateCard,
  actionContext
}) => {
  const canEdit = Boolean(onMutateCard);
  const effectiveCategory = resolveEffectivePackCategory(aestheticContext, packId);
  const surfaceAttrs = buildMoldSurfaceAttributes(aestheticContext, packId);
  const semanticMeta = getMoldSemanticMeta('checklist-card');
  const profile = getChecklistCardProfile(packId, cardId, {
    packCategory: effectiveCategory,
    packName: aestheticContext?.packName,
    cardTitle
  });
  const groups = data.groups ?? [];
  const allItems = groups.flatMap((g) => g.items);
  const totalCount = allItems.length;
  const completedCount = allItems.filter((i) => i.checked).length;
  const percentage = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  // Quick-add state
  const [newText, setNewText] = useState('');
  const [newPriority, setNewPriority] = useState<ChecklistPriority>('normal');
  const [newDue, setNewDue] = useState('');
  const [newMeta, setNewMeta] = useState('');
  const [targetGroupId, setTargetGroupId] = useState<string>('');
  const [showAddOptions, setShowAddOptions] = useState(false);

  // Item inline edit state
  const [editingItem, setEditingItem] = useState<{
    groupId: string;
    itemId: string;
    text: string;
    priority: ChecklistPriority;
    due: string;
    meta: string;
  } | null>(null);

  // Group management state (full mode)
  const [renamingGroup, setRenamingGroup] = useState<{
    groupId: string;
    label: string;
  } | null>(null);
  const [addingGroup, setAddingGroup] = useState(false);
  const [newGroupLabel, setNewGroupLabel] = useState('');

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const effectiveGroupId =
    groups.some((g) => g.id === targetGroupId) ? targetGroupId : (groups[0]?.id ?? '');

  const commit = async (nextData: ChecklistPayload): Promise<boolean> => {
    if (!onMutateCard) return false;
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

  const handleToggle = (groupId: string, itemId: string, nextChecked: boolean) => {
    if (onToggleItem) {
      void onToggleItem(packId, cardId, itemId, nextChecked);
      return;
    }
    if (!onMutateCard) return;
    const nextGroups = groups.map((g) =>
      g.id === groupId
        ? {
            ...g,
            items: g.items.map((it) =>
              it.id === itemId ? { ...it, checked: nextChecked } : it
            )
          }
        : g
    );
    void commit({ ...data, groups: nextGroups });
  };

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const trimmed = newText.trim().slice(0, 200);
    if (!trimmed || saving || !onMutateCard) return;

    const newItem = {
      id: generateSafeId('item'),
      text: trimmed,
      checked: false,
      priority: newPriority,
      ...(newDue.trim() ? { due: newDue.trim().slice(0, 40) } : {}),
      ...(newMeta.trim() ? { meta: newMeta.trim().slice(0, 60) } : {})
    };

    const nextGroups =
      groups.length > 0
        ? groups.map((g) =>
            g.id === effectiveGroupId ? { ...g, items: [...g.items, newItem] } : g
          )
        : [
            {
              id: generateSafeId('group'),
              label: profile.defaultGroupLabel,
              items: [newItem]
            }
          ];

    const ok = await commit({ ...data, groups: nextGroups });
    if (ok) {
      setNewText('');
      setNewPriority('normal');
      setNewDue('');
      setNewMeta('');
    }
  };

  const handleSaveItemEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!editingItem || saving) return;
    const trimmed = editingItem.text.trim().slice(0, 200);
    if (!trimmed) return;

    const nextGroups = groups.map((g) =>
      g.id === editingItem.groupId
        ? {
            ...g,
            items: g.items.map((it) => {
              if (it.id !== editingItem.itemId) return it;
              const next = {
                id: it.id,
                text: trimmed,
                checked: it.checked,
                priority: editingItem.priority,
                ...(editingItem.due.trim() ? { due: editingItem.due.trim().slice(0, 40) } : {}),
                ...(editingItem.meta.trim() ? { meta: editingItem.meta.trim().slice(0, 60) } : {})
              };
              return next;
            })
          }
        : g
    );
    const ok = await commit({ ...data, groups: nextGroups });
    if (ok) setEditingItem(null);
  };

  const handleDeleteItem = async (groupId: string, itemId: string) => {
    if (saving) return;
    const nextGroups = groups.map((g) =>
      g.id === groupId
        ? { ...g, items: g.items.filter((it) => it.id !== itemId) }
        : g
    );
    if (editingItem?.itemId === itemId) setEditingItem(null);
    await commit({ ...data, groups: nextGroups });
  };

  const handleAddGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const label = newGroupLabel.trim().slice(0, 60);
    if (!label || saving) return;
    const newGroup = {
      id: generateSafeId('group'),
      label,
      items: []
    };
    const ok = await commit({ ...data, groups: [...groups, newGroup] });
    if (ok) {
      setNewGroupLabel('');
      setAddingGroup(false);
      setTargetGroupId(newGroup.id);
    }
  };

  const handleSaveRenameGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!renamingGroup || saving) return;
    const label = renamingGroup.label.trim().slice(0, 60);
    if (!label) return;
    const nextGroups = groups.map((g) =>
      g.id === renamingGroup.groupId ? { ...g, label } : g
    );
    const ok = await commit({ ...data, groups: nextGroups });
    if (ok) setRenamingGroup(null);
  };

  const handleDeleteGroup = async (groupId: string) => {
    if (groups.length <= 1 || saving) return;
    const nextGroups = groups.filter((g) => g.id !== groupId);
    if (renamingGroup?.groupId === groupId) setRenamingGroup(null);
    await commit({ ...data, groups: nextGroups });
  };

  const handleClearCompleted = async () => {
    if (completedCount === 0 || saving) return;
    const nextGroups = groups.map((g) => ({
      ...g,
      items: g.items.filter((it) => !it.checked)
    }));
    await commit({ ...data, groups: nextGroups });
  };

  return (
    <div className="cz-mold cz-checklist-mold" data-mold="checklist-card" {...surfaceAttrs}>
      {data.showProgress !== false && !compact && (
        <div
          className="cz-checklist-dial"
          role="progressbar"
          aria-label="完成进度"
          aria-valuenow={percentage}
          aria-valuetext={`已完成 ${completedCount} 项，共 ${totalCount} 项`}
          title={`已完成 ${percentage}%`}
        >
          <svg viewBox="0 0 52 52" fill="none" strokeWidth="4" aria-hidden="true">
            <circle cx="26" cy="26" r="23" stroke="var(--cz-bg-surface-muted)" />
            {completedCount > 0 && (
              <circle
                cx="26"
                cy="26"
                r="23"
                stroke="var(--cz-card-accent)"
                strokeLinecap="round"
                pathLength="100"
                strokeDasharray="100"
                strokeDashoffset={100 - percentage}
                transform="rotate(-90 26 26)"
              />
            )}
          </svg>
          {totalCount > 99 ? (
            <span>{percentage}%</span>
          ) : (
            <span>
              <strong>{completedCount}</strong>/{totalCount}
            </span>
          )}
        </div>
      )}

      {data.showProgress !== false && compact && totalCount > 0 && (
        <div className="cz-checklist-progress">
          <div className="cz-checklist-progress-meta">
            <span className="cz-checklist-progress-label">完成进度</span>
            <span className="cz-checklist-progress-stat cz-mono-num">
              <strong>{completedCount}</strong>
              <span className="cz-muted-text">/{totalCount}</span>
              <span className="cz-checklist-pct">{percentage}%</span>
            </span>
          </div>
          <div
            className="cz-progress-track"
            role="progressbar"
            aria-valuenow={percentage}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="cz-progress-fill" style={{ width: `${percentage}%` }} />
          </div>
        </div>
      )}

      {errorMsg && (
        <p className="cz-mold-error" role="alert">
          {errorMsg}
        </p>
      )}

      {totalCount === 0 ? (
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
          {cardId === 'cross-source-actions' && actionContext?.onNavigateTab && (
            <div className="cz-mold-empty-actions">
              <button
                type="button"
                className="cz-mold-pill-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  actionContext.onNavigateTab?.('connectors');
                }}
              >
                去配置数据源
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="cz-checklist-groups">
          {groups.map((group) => {
            const itemsToShow = compact ? group.items.slice(0, 5) : group.items;
            const groupDone = group.items.filter((i) => i.checked).length;
            const isRenaming = renamingGroup?.groupId === group.id;
            return (
              <div key={group.id} className="cz-checklist-group">
                <div className="cz-checklist-group-header">
                  {isRenaming ? (
                    <form
                      className="cz-checklist-group-rename"
                      onSubmit={handleSaveRenameGroup}
                      onClick={stopCardEvent}
                    >
                      <input
                        type="text"
                        className="cz-mold-input"
                        value={renamingGroup.label}
                        aria-label="重命名分组"
                        maxLength={60}
                        autoFocus
                        onChange={(e) =>
                          setRenamingGroup({ ...renamingGroup, label: e.target.value })
                        }
                        onKeyDown={(e) => handleEditorKeyDown(e, () => setRenamingGroup(null))}
                      />
                      <button
                        type="submit"
                        className="cz-mold-icon-btn"
                        aria-label="保存分组名称"
                        disabled={saving || !renamingGroup.label.trim()}
                      >
                        <Check size={14} />
                      </button>
                      <button
                        type="button"
                        className="cz-mold-icon-btn"
                        aria-label="取消重命名"
                        onClick={() => setRenamingGroup(null)}
                      >
                        <X size={14} />
                      </button>
                    </form>
                  ) : (
                    <>
                      <span className="cz-checklist-group-label">{group.label}</span>
                      <span className="cz-checklist-group-count cz-mono-num">
                        {groupDone}/{group.items.length}
                      </span>
                      {!compact && canEdit && (
                        <span className="cz-mold-row-actions">
                          <button
                            type="button"
                            className="cz-mold-icon-btn"
                            aria-label={`重命名分组 ${group.label}`}
                            title="重命名分组"
                            onClick={(e) => {
                              e.stopPropagation();
                              setRenamingGroup({ groupId: group.id, label: group.label });
                            }}
                          >
                            <Pencil size={13} />
                          </button>
                          {groups.length > 1 && (
                            <button
                              type="button"
                              className="cz-mold-icon-btn is-danger"
                              aria-label={`删除分组 ${group.label}`}
                              title="删除分组"
                              disabled={saving}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDeleteGroup(group.id);
                              }}
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </span>
                      )}
                    </>
                  )}
                </div>

                <ul className="cz-checklist-list">
                  {itemsToShow.map((item) => {
                    const priority: ChecklistPriority = item.priority ?? 'normal';
                    const isEditingThis =
                      editingItem?.groupId === group.id && editingItem.itemId === item.id;

                    if (isEditingThis) {
                      return (
                        <li
                          key={item.id}
                          className="cz-checklist-item cz-checklist-inline-edit"
                          onClick={stopCardEvent}
                          onPointerDown={stopCardEvent}
                        >
                          <form className="cz-mold-form" onSubmit={handleSaveItemEdit}>
                            <input
                              type="text"
                              className="cz-mold-input"
                              aria-label="编辑待办内容"
                              value={editingItem.text}
                              maxLength={200}
                              autoFocus
                              onChange={(e) =>
                                setEditingItem({ ...editingItem, text: e.target.value })
                              }
                              onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingItem(null))}
                            />
                            <div className="cz-mold-form-row">
                              <select
                                className="cz-mold-select"
                                aria-label="优先级"
                                value={editingItem.priority}
                                style={{ flex: '0 0 88px' }}
                                onChange={(e) =>
                                  setEditingItem({
                                    ...editingItem,
                                    priority: e.target.value as ChecklistPriority
                                  })
                                }
                              >
                                <option value="normal">普通</option>
                                <option value="high">重要</option>
                                <option value="low">顺手</option>
                              </select>
                              <input
                                type="text"
                                className="cz-mold-input"
                                aria-label="截止时间"
                                placeholder="时间，如 今天 / 19:00"
                                value={editingItem.due}
                                maxLength={40}
                                style={{ flex: '1 1 110px' }}
                                onChange={(e) =>
                                  setEditingItem({ ...editingItem, due: e.target.value })
                                }
                                onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingItem(null))}
                              />
                              <input
                                type="text"
                                className="cz-mold-input"
                                aria-label="备注标签"
                                placeholder="备注标签"
                                value={editingItem.meta}
                                maxLength={60}
                                style={{ flex: '1 1 110px' }}
                                onChange={(e) =>
                                  setEditingItem({ ...editingItem, meta: e.target.value })
                                }
                                onKeyDown={(e) => handleEditorKeyDown(e, () => setEditingItem(null))}
                              />
                            </div>
                            <div className="cz-mold-form-actions">
                              <button
                                type="button"
                                className="cz-mold-pill-btn"
                                onClick={() => setEditingItem(null)}
                              >
                                取消
                              </button>
                              <button
                                type="submit"
                                className="cz-mold-pill-btn is-primary"
                                disabled={saving || !editingItem.text.trim()}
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
                        key={item.id}
                        className={`cz-checklist-item${item.checked ? ' is-checked' : ''} is-priority-${priority}`}
                      >
                        <div className="cz-checklist-item-row">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={item.checked}
                            className="cz-checklist-toggle"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggle(group.id, item.id, !item.checked);
                            }}
                          >
                            <span
                              className="cz-checkbox-box"
                              data-checked={item.checked ? 'true' : 'false'}
                              aria-hidden="true"
                            >
                              {item.checked ? '✓' : ''}
                            </span>
                            <span className="cz-checklist-text-wrap">
                              <span className="cz-checklist-line">
                                <span className="cz-checklist-text">{item.text}</span>
                                {item.due && (
                                  <span className="cz-checklist-due cz-mono-num">
                                    {item.due}
                                  </span>
                                )}
                              </span>
                              {(item.meta || priority !== 'normal') && (
                                <span className="cz-checklist-meta-row">
                                  {priority !== 'normal' && (
                                    <span className={`cz-priority-tag is-${priority}`}>
                                      <span className="cz-priority-dot" aria-hidden="true" />
                                      {PRIORITY_LABELS[priority]}
                                    </span>
                                  )}
                                  {item.meta && (
                                    <span className="cz-meta-tag">{item.meta}</span>
                                  )}
                                </span>
                              )}
                            </span>
                          </button>
                          {canEdit && (
                            <span className="cz-mold-row-actions" onClick={stopCardEvent}>
                              <button
                                type="button"
                                className="cz-mold-icon-btn"
                                aria-label={`编辑 ${item.text}`}
                                title="编辑"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingItem({
                                    groupId: group.id,
                                    itemId: item.id,
                                    text: item.text,
                                    priority,
                                    due: item.due ?? '',
                                    meta: item.meta ?? ''
                                  });
                                }}
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                className="cz-mold-icon-btn is-danger"
                                aria-label={`删除 ${item.text}`}
                                title="删除"
                                disabled={saving}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleDeleteItem(group.id, item.id);
                                }}
                              >
                                <Trash2 size={13} />
                              </button>
                            </span>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>

                {compact && group.items.length > itemsToShow.length && (
                  <div className="cz-muted-text cz-more-hint">
                    还有 {group.items.length - itemsToShow.length} 项（点开查看全部）
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {canEdit && (
        <div
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
          style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
        >
          <form className="cz-mold-quickbar" onSubmit={handleQuickAdd}>
            <input
              type="text"
              className="cz-mold-quickinput"
              placeholder={profile.quickAddPlaceholder}
              aria-label="添加待办"
              value={newText}
              maxLength={200}
              disabled={saving}
              onChange={(e) => setNewText(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e)}
            />
            <button
              type="button"
              className={`cz-mold-icon-btn${showAddOptions ? ' is-active' : ''}`}
              aria-label="展开待办选项"
              aria-expanded={showAddOptions}
              title="设置优先级、时间或分组"
              onClick={() => setShowAddOptions((v) => !v)}
            >
              <SlidersHorizontal size={14} />
            </button>
            <button
              type="submit"
              className="cz-mold-quicksubmit"
              aria-label="保存待办"
              disabled={saving || !newText.trim()}
            >
              <Plus size={15} />
            </button>
          </form>

          {showAddOptions && (
            <div className="cz-checklist-quick-options">
              <select
                className="cz-mold-select"
                aria-label="新待办优先级"
                value={newPriority}
                onChange={(e) => setNewPriority(e.target.value as ChecklistPriority)}
              >
                <option value="normal">普通</option>
                <option value="high">重要</option>
                <option value="low">顺手</option>
              </select>
              <input
                type="text"
                className="cz-mold-input"
                aria-label="新待办时间"
                placeholder="时间，如 今天 / 19:00"
                value={newDue}
                maxLength={40}
                onChange={(e) => setNewDue(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e)}
              />
              <input
                type="text"
                className="cz-mold-input"
                aria-label="新待办备注"
                placeholder="备注标签"
                value={newMeta}
                maxLength={60}
                onChange={(e) => setNewMeta(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e)}
              />
              {groups.length > 1 && (
                <select
                  className="cz-mold-select"
                  aria-label="目标分组"
                  value={effectiveGroupId}
                  onChange={(e) => setTargetGroupId(e.target.value)}
                >
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.label}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {!compact && (
            <div className="cz-mold-toolbar">
              <div className="cz-mold-toolbar-group">
                {addingGroup ? (
                  <form className="cz-mold-form-row" onSubmit={handleAddGroup}>
                    <input
                      type="text"
                      className="cz-mold-input"
                      aria-label="新分组名称"
                      placeholder="输入分组名"
                      value={newGroupLabel}
                      maxLength={60}
                      autoFocus
                      style={{ width: '140px', height: '28px' }}
                      onChange={(e) => setNewGroupLabel(e.target.value)}
                      onKeyDown={(e) => handleEditorKeyDown(e, () => setAddingGroup(false))}
                    />
                    <button
                      type="submit"
                      className="cz-mold-pill-btn is-primary"
                      disabled={saving || !newGroupLabel.trim()}
                    >
                      确定
                    </button>
                    <button
                      type="button"
                      className="cz-mold-pill-btn"
                      onClick={() => {
                        setAddingGroup(false);
                        setNewGroupLabel('');
                      }}
                    >
                      取消
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="cz-mold-pill-btn is-ghost"
                    onClick={() => setAddingGroup(true)}
                  >
                    <FolderPlus size={13} />
                    <span>添加分组</span>
                  </button>
                )}

                {cardId === 'cross-source-actions' &&
                  totalCount > 0 &&
                  actionContext?.onNavigateTab && (
                    <button
                      type="button"
                      className="cz-mold-pill-btn is-ghost"
                      onClick={() => actionContext.onNavigateTab?.('connectors')}
                    >
                      去配置数据源
                    </button>
                  )}
              </div>

              {completedCount > 0 && (
                <button
                  type="button"
                  className="cz-mold-pill-btn is-ghost is-danger"
                  disabled={saving}
                  onClick={() => void handleClearCompleted()}
                >
                  <Eraser size={13} />
                  <span>清理已完成 ({completedCount})</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
