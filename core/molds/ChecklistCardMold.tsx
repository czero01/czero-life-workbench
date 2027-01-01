import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Eraser,
  FolderPlus,
  GripVertical,
  LayoutGrid,
  ListChecks,
  Pencil,
  Plus,
  SlidersHorizontal,
  Trash2,
  X
} from 'lucide-react';
import {
  applyKanbanStatusToggle,
  hasKanbanStatusColumns,
  isDoingKanbanGroup,
  isDoneKanbanGroup,
  type ChecklistGroup,
  type ChecklistPayload
} from '../schema/molds.js';
import { subscribePluginQuickAction } from '../web/src/utils/pluginQuickAction.js';
import { getChecklistCardProfile, getMoldSemanticMeta } from './domain-profiles.js';
import {
  buildMoldSurfaceAttributes,
  generateSafeId,
  handleEditorKeyDown,
  resolveEffectivePackCategory,
  stopCardEvent,
  toMobileQuickPlaceholder,
  useIsMobileViewport,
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

function resolveKanbanGroups(
  groups: readonly ChecklistGroup[],
  isFocusKanban: boolean
): ChecklistGroup[] {
  if (groups.length === 0) {
    return [
      { id: 'todo', label: '待处理', items: [] },
      { id: 'doing', label: '进行中', items: [] },
      { id: 'done', label: '已完成', items: [] }
    ];
  }
  if (
    isFocusKanban &&
    groups.length === 1 &&
    !['todo', 'doing', 'done'].includes(groups[0].id)
  ) {
    const legacyItems = groups[0].items;
    return [
      {
        id: 'todo',
        label: '待处理',
        items: legacyItems.filter((it) => !it.checked)
      },
      {
        id: 'doing',
        label: '进行中',
        items: []
      },
      {
        id: 'done',
        label: '已完成',
        items: legacyItems.filter((it) => it.checked)
      }
    ];
  }
  return groups.map((g) => ({ ...g, items: [...g.items] }));
}

function getKanbanColumnTone(group: ChecklistGroup): 'todo' | 'doing' | 'done' | 'custom' {
  if (isDoneKanbanGroup(group)) return 'done';
  if (isDoingKanbanGroup(group)) return 'doing';
  if (group.id === 'todo' || group.label.trim() === '待处理') return 'todo';
  return 'custom';
}

function getKanbanEmptyHint(group: ChecklistGroup): string {
  const tone = getKanbanColumnTone(group);
  if (tone === 'doing') return '将正在推进的事项拖到这里';
  if (tone === 'done') return '已完成事项会归档到这里';
  if (tone === 'todo') return '暂无待处理事项，点击下方添加';
  return '暂无卡片，可拖入或直接新建';
}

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
  const isFocusTodo = cardId === 'today-top3' || packId === 'core-focus';
  const effectiveCategory = resolveEffectivePackCategory(aestheticContext, packId);
  const surfaceAttrs = buildMoldSurfaceAttributes(aestheticContext, packId);
  const semanticMeta = getMoldSemanticMeta('checklist-card');
  const profile = getChecklistCardProfile(packId, cardId, {
    packCategory: effectiveCategory,
    packName: aestheticContext?.packName,
    cardTitle
  });

  const [viewMode, setViewMode] = useState<'kanban' | 'list'>(() =>
    isFocusTodo ? 'kanban' : 'list'
  );
  useEffect(() => {
    setViewMode(isFocusTodo ? 'kanban' : 'list');
  }, [isFocusTodo, cardId]);

  const isKanbanView = !compact && viewMode === 'kanban';
  const rawGroups = data.groups ?? [];
  const groups = isKanbanView
    ? resolveKanbanGroups(rawGroups, isFocusTodo)
    : rawGroups;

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

  // Per-column inline add state (Kanban view)
  const [columnAddingId, setColumnAddingId] = useState<string | null>(null);
  const [columnNewText, setColumnNewText] = useState('');

  // Drag-and-drop state (Kanban view)
  const [draggingCard, setDraggingCard] = useState<{
    groupId: string;
    itemId: string;
  } | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    groupId: string;
    beforeItemId?: string;
  } | null>(null);

  // Item inline edit state
  const [editingItem, setEditingItem] = useState<{
    groupId: string;
    targetGroupId: string;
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
  const quickInputRef = useRef<HTMLInputElement | null>(null);
  const isMobile = useIsMobileViewport();

  const preferredDefaultGroup =
    groups.find((g) => g.id === 'todo' || g.label.trim() === '待处理') ?? groups[0];
  const effectiveGroupId = groups.some((g) => g.id === targetGroupId)
    ? targetGroupId
    : (preferredDefaultGroup?.id ?? '');

  const quickActionRef = useRef<(actionId: string) => void>(() => undefined);
  quickActionRef.current = (actionId: string) => {
    if (!canEdit || actionId !== 'checklist:quick-add') return;
    if (isKanbanView && effectiveGroupId) {
      setColumnAddingId(effectiveGroupId);
      setColumnNewText('');
    } else {
      quickInputRef.current?.focus();
    }
  };

  useEffect(() => {
    if (compact || !packId) return;
    return subscribePluginQuickAction(packId, (event) => {
      quickActionRef.current(event.actionId);
    });
  }, [compact, packId]);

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

  const handleToggle = (_groupId: string, itemId: string, nextChecked: boolean) => {
    // If legacy single-group data is being viewed as 3-column Kanban and hasn't been persisted as 3 columns yet, persist via commit
    const isProjectedLegacy = isKanbanView && rawGroups.length !== groups.length;
    if (onToggleItem && !isProjectedLegacy) {
      void onToggleItem(packId, cardId, itemId, nextChecked);
      return;
    }
    if (!onMutateCard) return;
    const toggled = applyKanbanStatusToggle(groups, itemId, nextChecked);
    void commit({ ...data, groups: toggled.groups });
  };

  const handleMoveItemToColumn = async (
    sourceGroupId: string,
    itemId: string,
    destGroupId: string,
    beforeItemId?: string
  ) => {
    if (saving || !onMutateCard) return;
    const srcGroup = groups.find((g) => g.id === sourceGroupId);
    const destGroup = groups.find((g) => g.id === destGroupId);
    const movingItem = srcGroup?.items.find((it) => it.id === itemId);
    if (!srcGroup || !destGroup || !movingItem) return;
    if (sourceGroupId === destGroupId && beforeItemId === itemId) return;

    const statusManaged = hasKanbanStatusColumns(groups);
    const nextChecked = statusManaged
      ? isDoneKanbanGroup(destGroup)
      : movingItem.checked;
    const updatedItem = { ...movingItem, checked: nextChecked };

    const nextGroups = groups.map((g) => {
      const filtered =
        g.id === sourceGroupId
          ? g.items.filter((it) => it.id !== itemId)
          : [...g.items];

      if (g.id !== destGroupId) {
        return { ...g, items: filtered };
      }

      if (beforeItemId) {
        const insertIdx = filtered.findIndex((it) => it.id === beforeItemId);
        if (insertIdx >= 0) {
          const copy = [...filtered];
          copy.splice(insertIdx, 0, updatedItem);
          return { ...g, items: copy };
        }
      }
      return { ...g, items: [...filtered, updatedItem] };
    });

    await commit({ ...data, groups: nextGroups });
  };

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const trimmed = newText.trim().slice(0, 200);
    if (!trimmed) {
      quickInputRef.current?.focus();
      return;
    }
    if (saving || !onMutateCard) return;

    const destGroup = groups.find((g) => g.id === effectiveGroupId);
    const autoChecked = Boolean(
      destGroup && hasKanbanStatusColumns(groups) && isDoneKanbanGroup(destGroup)
    );

    const newItem = {
      id: generateSafeId('item'),
      text: trimmed,
      checked: autoChecked,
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

  const handleColumnQuickAdd = async (e: React.FormEvent, colId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const trimmed = columnNewText.trim().slice(0, 200);
    if (!trimmed || saving || !onMutateCard) return;

    const destGroup = groups.find((g) => g.id === colId);
    if (!destGroup) return;
    const autoChecked = Boolean(
      hasKanbanStatusColumns(groups) && isDoneKanbanGroup(destGroup)
    );

    const newItem = {
      id: generateSafeId('item'),
      text: trimmed,
      checked: autoChecked,
      priority: 'normal' as const
    };

    const nextGroups = groups.map((g) =>
      g.id === colId ? { ...g, items: [...g.items, newItem] } : g
    );

    const ok = await commit({ ...data, groups: nextGroups });
    if (ok) {
      setColumnNewText('');
    }
  };

  const handleSaveItemEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!editingItem || saving) return;
    const trimmed = editingItem.text.trim().slice(0, 200);
    if (!trimmed) return;

    const srcGroup = groups.find((g) => g.id === editingItem.groupId);
    const currentItem = srcGroup?.items.find((it) => it.id === editingItem.itemId);
    if (!currentItem) return;

    const destGroupId = groups.some((g) => g.id === editingItem.targetGroupId)
      ? editingItem.targetGroupId
      : editingItem.groupId;
    const destGroup = groups.find((g) => g.id === destGroupId);
    const movedAcrossColumns = destGroupId !== editingItem.groupId;
    const nextChecked =
      movedAcrossColumns && destGroup && hasKanbanStatusColumns(groups)
        ? isDoneKanbanGroup(destGroup)
        : currentItem.checked;

    const updatedItem = {
      id: currentItem.id,
      text: trimmed,
      checked: nextChecked,
      priority: editingItem.priority,
      ...(editingItem.due.trim() ? { due: editingItem.due.trim().slice(0, 40) } : {}),
      ...(editingItem.meta.trim() ? { meta: editingItem.meta.trim().slice(0, 60) } : {})
    };

    const nextGroups = movedAcrossColumns
      ? groups.map((g) => {
          if (g.id === editingItem.groupId) {
            return { ...g, items: g.items.filter((it) => it.id !== editingItem.itemId) };
          }
          if (g.id === destGroupId) {
            return { ...g, items: [...g.items, updatedItem] };
          }
          return g;
        })
      : groups.map((g) =>
          g.id === editingItem.groupId
            ? {
                ...g,
                items: g.items.map((it) =>
                  it.id === editingItem.itemId ? updatedItem : it
                )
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
    if (columnAddingId === groupId) setColumnAddingId(null);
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

  const parseDragPayload = (
    e: React.DragEvent
  ): { groupId: string; itemId: string } | null => {
    if (draggingCard) return draggingCard;
    try {
      const raw = e.dataTransfer?.getData('text/plain');
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { groupId?: string; itemId?: string };
      if (parsed.groupId && parsed.itemId) {
        return { groupId: parsed.groupId, itemId: parsed.itemId };
      }
    } catch {
      // ignore invalid drag payload
    }
    return null;
  };

  const visibleListGroups =
    compact && groups.length > 1 ? groups.filter((g) => g.items.length > 0) : groups;

  return (
    <div
      className={`cz-mold cz-checklist-mold${isKanbanView ? ' is-kanban-view' : ''}`}
      data-mold="checklist-card"
      data-checklist-view={isKanbanView ? 'kanban' : 'list'}
      {...surfaceAttrs}
    >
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

      {isKanbanView ? (
        <div
          className={`cz-checklist-groups cz-kanban-board${
            groups.length > 3 ? ' is-scrollable-cols' : ''
          }`}
          role="region"
          aria-label="待办进度看板"
          style={
            {
              '--cz-kanban-cols': Math.max(groups.length, 1)
            } as React.CSSProperties
          }
          onClick={stopCardEvent}
        >
          {groups.map((group, colIndex) => {
            const tone = getKanbanColumnTone(group);
            const isRenaming = renamingGroup?.groupId === group.id;
            const isColDropActive =
              dropTarget?.groupId === group.id && !dropTarget.beforeItemId;
            const prevCol = colIndex > 0 ? groups[colIndex - 1] : null;
            const nextCol = colIndex < groups.length - 1 ? groups[colIndex + 1] : null;
            const isAddingInThisCol = columnAddingId === group.id;

            return (
              <section
                key={group.id}
                className={`cz-kanban-column tone-${tone}${
                  isColDropActive ? ' is-drop-over' : ''
                }`}
                data-kanban-column={group.id}
                aria-label={`${group.label}分栏`}
                onDragOver={(e) => {
                  if (!canEdit) return;
                  e.preventDefault();
                  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                  if (
                    dropTarget?.groupId !== group.id ||
                    dropTarget.beforeItemId !== undefined
                  ) {
                    setDropTarget({ groupId: group.id });
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDropTarget((prev) =>
                      prev?.groupId === group.id ? null : prev
                    );
                  }
                }}
                onDrop={(e) => {
                  if (!canEdit) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const payload = parseDragPayload(e);
                  setDraggingCard(null);
                  setDropTarget(null);
                  if (payload) {
                    void handleMoveItemToColumn(payload.groupId, payload.itemId, group.id);
                  }
                }}
              >
                <header className="cz-kanban-col-header">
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
                      <div className="cz-kanban-col-title">
                        <span className={`cz-kanban-dot tone-${tone}`} aria-hidden="true" />
                        <span className="cz-kanban-col-label">{group.label}</span>
                        <span className="cz-kanban-col-count cz-mono-num">
                          {group.items.length}
                        </span>
                      </div>
                      {canEdit && (
                        <div className="cz-kanban-col-actions">
                          <button
                            type="button"
                            className="cz-mold-icon-btn"
                            aria-label={`在${group.label}添加待办`}
                            title={`在「${group.label}」新建卡片`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setColumnAddingId((prev) =>
                                prev === group.id ? null : group.id
                              );
                              setColumnNewText('');
                            }}
                          >
                            <Plus size={14} />
                          </button>
                          <button
                            type="button"
                            className="cz-mold-icon-btn"
                            aria-label={`重命名分组 ${group.label}`}
                            title="重命名分栏"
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
                              title="删除分栏"
                              disabled={saving}
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDeleteGroup(group.id);
                              }}
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </header>

                <ul className="cz-kanban-col-list">
                  {group.items.length === 0 && !isAddingInThisCol && (
                    <li className="cz-kanban-col-empty" aria-hidden="true">
                      <span>{getKanbanEmptyHint(group)}</span>
                    </li>
                  )}

                  {group.items.map((item) => {
                    const priority: ChecklistPriority = item.priority ?? 'normal';
                    const isEditingThis =
                      editingItem?.groupId === group.id && editingItem.itemId === item.id;
                    const isDraggingThis =
                      draggingCard?.groupId === group.id && draggingCard.itemId === item.id;
                    const isDropBeforeThis =
                      dropTarget?.groupId === group.id &&
                      dropTarget.beforeItemId === item.id;

                    if (isEditingThis) {
                      return (
                        <li
                          key={item.id}
                          className="cz-kanban-card is-editing"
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
                                style={{ flex: '1 1 82px' }}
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
                              {groups.length > 1 && (
                                <select
                                  className="cz-mold-select"
                                  aria-label="所属分栏"
                                  value={editingItem.targetGroupId}
                                  style={{ flex: '1 1 98px' }}
                                  onChange={(e) =>
                                    setEditingItem({
                                      ...editingItem,
                                      targetGroupId: e.target.value
                                    })
                                  }
                                >
                                  {groups.map((g) => (
                                    <option key={g.id} value={g.id}>
                                      {g.label}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>
                            <div className="cz-mold-form-row">
                              <input
                                type="text"
                                className="cz-mold-input"
                                aria-label="截止时间"
                                placeholder="时间，如 今天 / 19:00"
                                value={editingItem.due}
                                maxLength={40}
                                style={{ flex: '1 1 100px' }}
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
                                style={{ flex: '1 1 100px' }}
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
                        className={`cz-kanban-card${item.checked ? ' is-checked' : ''}${
                          isDraggingThis ? ' is-dragging' : ''
                        }${isDropBeforeThis ? ' is-drop-before' : ''} is-priority-${priority}`}
                        draggable={canEdit}
                        onDragStart={(e) => {
                          if (!canEdit) return;
                          setDraggingCard({ groupId: group.id, itemId: item.id });
                          if (e.dataTransfer) {
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData(
                              'text/plain',
                              JSON.stringify({ groupId: group.id, itemId: item.id })
                            );
                          }
                        }}
                        onDragEnd={() => {
                          setDraggingCard(null);
                          setDropTarget(null);
                        }}
                        onDragOver={(e) => {
                          if (!canEdit) return;
                          e.preventDefault();
                          e.stopPropagation();
                          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                          if (
                            dropTarget?.groupId !== group.id ||
                            dropTarget.beforeItemId !== item.id
                          ) {
                            setDropTarget({ groupId: group.id, beforeItemId: item.id });
                          }
                        }}
                        onDrop={(e) => {
                          if (!canEdit) return;
                          e.preventDefault();
                          e.stopPropagation();
                          const payload = parseDragPayload(e);
                          setDraggingCard(null);
                          setDropTarget(null);
                          if (payload) {
                            void handleMoveItemToColumn(
                              payload.groupId,
                              payload.itemId,
                              group.id,
                              item.id
                            );
                          }
                        }}
                      >
                        <div className="cz-kanban-card-top">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={item.checked}
                            className="cz-checklist-toggle cz-kanban-check"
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
                            <span className="cz-kanban-card-text">{item.text}</span>
                          </button>

                          {canEdit && (
                            <span className="cz-kanban-grip" title="按住拖动到其他分栏" aria-hidden="true">
                              <GripVertical size={14} />
                            </span>
                          )}
                        </div>

                        {(priority !== 'normal' || item.due || item.meta || canEdit) && (
                          <div className="cz-kanban-card-footer">
                            <div className="cz-kanban-card-tags">
                              {priority !== 'normal' && (
                                <span className={`cz-priority-tag is-${priority}`}>
                                  <span className="cz-priority-dot" aria-hidden="true" />
                                  {PRIORITY_LABELS[priority]}
                                </span>
                              )}
                              {item.due && (
                                <span className="cz-checklist-due cz-mono-num">
                                  {item.due}
                                </span>
                              )}
                              {item.meta && (
                                <span className="cz-meta-tag">{item.meta}</span>
                              )}
                            </div>

                            {canEdit && (
                              <div className="cz-kanban-card-actions" onClick={stopCardEvent}>
                                {prevCol && (
                                  <button
                                    type="button"
                                    className="cz-mold-icon-btn"
                                    aria-label={`移至${prevCol.label} ${item.text}`}
                                    title={`移至「${prevCol.label}」`}
                                    disabled={saving}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleMoveItemToColumn(
                                        group.id,
                                        item.id,
                                        prevCol.id
                                      );
                                    }}
                                  >
                                    <ChevronLeft size={13} />
                                  </button>
                                )}
                                {nextCol && (
                                  <button
                                    type="button"
                                    className="cz-mold-icon-btn"
                                    aria-label={`移至${nextCol.label} ${item.text}`}
                                    title={`移至「${nextCol.label}」`}
                                    disabled={saving}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleMoveItemToColumn(
                                        group.id,
                                        item.id,
                                        nextCol.id
                                      );
                                    }}
                                  >
                                    <ChevronRight size={13} />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="cz-mold-icon-btn"
                                  aria-label={`编辑 ${item.text}`}
                                  title="编辑"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setEditingItem({
                                      groupId: group.id,
                                      targetGroupId: group.id,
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
                              </div>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>

                {canEdit && (
                  <div className="cz-kanban-col-footer" onClick={stopCardEvent}>
                    {isAddingInThisCol ? (
                      <form
                        className="cz-kanban-col-addform"
                        onSubmit={(e) => void handleColumnQuickAdd(e, group.id)}
                      >
                        <input
                          type="text"
                          className="cz-mold-input"
                          aria-label={`在${group.label}输入新待办`}
                          placeholder={`输入${group.label}事项，回车保存…`}
                          value={columnNewText}
                          maxLength={200}
                          autoFocus
                          disabled={saving}
                          onChange={(e) => setColumnNewText(e.target.value)}
                          onKeyDown={(e) =>
                            handleEditorKeyDown(e, () => {
                              setColumnAddingId(null);
                              setColumnNewText('');
                            })
                          }
                        />
                        <div className="cz-kanban-col-addactions">
                          <button
                            type="submit"
                            className="cz-mold-pill-btn is-primary"
                            disabled={saving || !columnNewText.trim()}
                          >
                            添加
                          </button>
                          <button
                            type="button"
                            className="cz-mold-pill-btn"
                            onClick={() => {
                              setColumnAddingId(null);
                              setColumnNewText('');
                            }}
                          >
                            取消
                          </button>
                        </div>
                      </form>
                    ) : (
                      <button
                        type="button"
                        className="cz-kanban-col-addbtn"
                        onClick={() => {
                          setColumnAddingId(group.id);
                          setColumnNewText('');
                        }}
                      >
                        <span className="cz-kanban-col-addbtn-badge" aria-hidden="true">
                          <Plus size={14} strokeWidth={2.5} />
                        </span>
                        <span>添加卡片</span>
                      </button>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      ) : totalCount === 0 ? (
        <div
          className={`cz-mold-empty${effectiveCategory === 'custom' ? ' is-custom-empty' : ''}`}
        >
          {effectiveCategory === 'custom' && (
            <div className="cz-mold-empty-kicker">
              <span className="cz-mold-empty-dot" aria-hidden="true" />
              <span>{semanticMeta.emptyKicker}</span>
            </div>
          )}
          <p className="cz-mold-empty-text">{profile.emptyText}</p>
        </div>
      ) : (
        <div className="cz-checklist-groups">
          {visibleListGroups.map((group) => {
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
                                    targetGroupId: group.id,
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
          className="cz-checklist-quick-dock"
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
          style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
        >
          <form className="cz-mold-quickbar" onSubmit={handleQuickAdd}>
            <input
              ref={quickInputRef}
              type="text"
              className="cz-mold-quickinput"
              placeholder={isMobile ? toMobileQuickPlaceholder(profile.quickAddPlaceholder) : profile.quickAddPlaceholder}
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
              <SlidersHorizontal size={15} />
            </button>
            <button
              type="submit"
              className="cz-mold-quicksubmit"
              aria-label="保存待办"
              disabled={saving}
            >
              <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
              <span>{compact || isMobile ? '添加' : '添加待办'}</span>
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
                <div className="cz-kanban-view-switch" role="group" aria-label="视图切换">
                  <button
                    type="button"
                    className={`cz-mold-pill-btn is-ghost${
                      viewMode === 'kanban' ? ' is-active' : ''
                    }`}
                    aria-pressed={viewMode === 'kanban'}
                    onClick={() => setViewMode('kanban')}
                  >
                    <LayoutGrid size={13} />
                    <span>看板</span>
                  </button>
                  <button
                    type="button"
                    className={`cz-mold-pill-btn is-ghost${
                      viewMode === 'list' ? ' is-active' : ''
                    }`}
                    aria-pressed={viewMode === 'list'}
                    onClick={() => setViewMode('list')}
                  >
                    <ListChecks size={13} />
                    <span>清单</span>
                  </button>
                </div>

                {addingGroup ? (
                  <form className="cz-mold-form-row" onSubmit={handleAddGroup}>
                    <input
                      type="text"
                      className="cz-mold-input"
                      aria-label="新分组名称"
                      placeholder={isKanbanView ? '输入分栏名称' : '输入分组名'}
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
                    <span>{isKanbanView ? '添加分栏' : '添加分组'}</span>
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
