import {
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  BellRing,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Eye,
  FileEdit,
  ListChecks,
  NotebookPen,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Settings,
  SlidersHorizontal,
  Tag,
  Trash2,
  X
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  MEMO_PRESET_CATEGORIES,
  buildQuickReminderOptions,
  formatMemoDateShort,
  formatMemoReminderLabel,
  generateSafeId,
  getMemoCategoryTone,
  localDateTimeInputToIso,
  parseTagList,
  sortMemoItems,
  stripMarkdownPreview,
  toLocalDateTimeInputValue,
  type MemoItem,
  type MoldActionContext,
  type MoldMutationHandler
} from '../../../../molds/index.js';
import type { GalleryShelfPayload } from '../../../../schema/molds.js';
import type { ResolvedPlugin } from '../../../../schema/plugin.js';
import type { ResolvedPack } from '../../../../schema/workbench.js';
import { copyTextToClipboard } from '../../hooks/useV2Api.js';
import { subscribePluginQuickAction } from '../../utils/pluginQuickAction.js';
import { resolvePrimaryPluginAiWritePrompt } from '../../../../prompts/plugin-ai-prompts.js';
import { PluginAiActionBar } from '../PluginAiActionBar.js';
import type { PluginQuickPromptPayload } from '../PluginWorkspaceHost.js';
import '../../styles/memo.css';

export interface MemoWorkspaceProps {
  plugin: ResolvedPlugin;
  pack?: ResolvedPack | null;
  variant?: 'cabin' | 'drawer';
  isActive?: boolean;
  onMutateCard?: MoldMutationHandler;
  onOpenNotifications?: () => void;
  onTriggerQuickPrompt?: (payload: PluginQuickPromptPayload) => void;
  actionContext?: MoldActionContext;
}

type CategoryFilter = '__all__' | '__pinned__' | '__reminders__' | '__archived__' | string;

interface MemoDraft {
  id: string;
  title: string;
  remindEnabled: boolean;
  remindAtInput: string;
  initialRemindAtInput: string;
  subtitle: string;
  status: string;
  customCategory: string;
  source: string;
  tags: string;
  comment: string;
  pinned: boolean;
  archived: boolean;
  createdAt?: string;
  updatedAt?: string;
}

interface CreateMemoDraft {
  title: string;
  remindEnabled: boolean;
  remindAtInput: string;
  status: string;
  customCategory: string;
  comment: string;
  tags: string;
  subtitle: string;
  source: string;
  pinned: boolean;
}

const CUSTOM_CATEGORY_VALUE = '__custom__';
const DEFAULT_MEMO_SOURCE = '手动记录';

function readStringSetting(plugin: ResolvedPlugin, key: string, fallback: string): string {
  const raw =
    plugin.settings?.[key] ??
    plugin.manifest.slots.settingsSchema.find((f) => f.key === key)?.defaultValue;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : fallback;
}

function readBooleanSetting(plugin: ResolvedPlugin, key: string, fallback: boolean): boolean {
  const raw =
    plugin.settings?.[key] ??
    plugin.manifest.slots.settingsSchema.find((f) => f.key === key)?.defaultValue;
  return typeof raw === 'boolean' ? raw : fallback;
}

function renderInlineMarkdown(text: string, keyPrefix: string): React.ReactNode[] {
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code key={key} className="cz-memo-inline-code">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (linkMatch) {
        parts.push(
          <a
            key={key}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="cz-memo-link"
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        parts.push(token);
      }
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function renderMemoMarkdown(content: string): React.ReactNode[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];
  let blockKey = 0;

  const flushList = () => {
    if (listItems.length === 0) return;
    const key = `list-${blockKey++}`;
    blocks.push(
      <ul key={key} className="cz-memo-md-list">
        {listItems.map((item, idx) => (
          <li key={`${key}-${idx}`}>{renderInlineMarkdown(item, `${key}-${idx}`)}</li>
        ))}
      </ul>
    );
    listItems = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      continue;
    }
    if (/^[-*+]\s+/.test(trimmed)) {
      listItems.push(trimmed.replace(/^[-*+]\s+/, ''));
      continue;
    }
    flushList();
    const key = `blk-${blockKey++}`;
    if (trimmed.startsWith('### ')) {
      blocks.push(<h4 key={key}>{renderInlineMarkdown(trimmed.slice(4), key)}</h4>);
    } else if (trimmed.startsWith('## ')) {
      blocks.push(<h3 key={key}>{renderInlineMarkdown(trimmed.slice(3), key)}</h3>);
    } else if (trimmed.startsWith('# ')) {
      blocks.push(<h2 key={key}>{renderInlineMarkdown(trimmed.slice(2), key)}</h2>);
    } else if (trimmed.startsWith('> ')) {
      blocks.push(<blockquote key={key}>{renderInlineMarkdown(trimmed.slice(2), key)}</blockquote>);
    } else {
      blocks.push(<p key={key}>{renderInlineMarkdown(trimmed, key)}</p>);
    }
  }
  flushList();
  return blocks;
}

function itemToDraft(item: MemoItem): MemoDraft {
  const isPreset = (MEMO_PRESET_CATEGORIES as readonly string[]).includes(item.status);
  const remindAtInput = toLocalDateTimeInputValue(item.remindAt);
  return {
    id: item.id,
    title: item.title,
    remindEnabled: Boolean(remindAtInput),
    remindAtInput,
    initialRemindAtInput: remindAtInput,
    subtitle: item.subtitle ?? '',
    status: isPreset ? item.status : CUSTOM_CATEGORY_VALUE,
    customCategory: isPreset ? '' : item.status,
    source: item.source ?? DEFAULT_MEMO_SOURCE,
    tags: (item.tags ?? []).join(' '),
    comment: item.comment ?? '',
    pinned: Boolean(item.pinned),
    archived: Boolean(item.archived),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt
  };
}

function buildCreateDraft(defaultCategory: string, pinned = false): CreateMemoDraft {
  const isPreset = (MEMO_PRESET_CATEGORIES as readonly string[]).includes(defaultCategory);
  return {
    title: '',
    remindEnabled: true,
    remindAtInput: '',
    status: isPreset ? defaultCategory : CUSTOM_CATEGORY_VALUE,
    customCategory: isPreset ? '' : defaultCategory,
    comment: '',
    tags: '',
    subtitle: '',
    source: '',
    pinned
  };
}

function formatMemoToMarkdown(item: MemoItem): string {
  const lines: string[] = [`# ${item.title}`];
  const meta: string[] = [`分类：${item.status}`];
  const reminder = formatMemoReminderLabel(item.remindAt);
  if (reminder) meta.push(`提醒时间：${reminder.text}`);
  if (item.source) meta.push(`来源：${item.source}`);
  if (item.pinned) meta.push('已置顶');
  if (item.tags?.length) meta.push(`标签：${item.tags.map((t) => `#${t}`).join(' ')}`);
  if (item.updatedAt ?? item.createdAt) {
    meta.push(`更新时间：${item.updatedAt ?? item.createdAt}`);
  }
  lines.push(`> ${meta.join(' · ')}`);
  if (item.subtitle) {
    lines.push('', `**摘要**：${item.subtitle}`);
  }
  if (item.comment) {
    lines.push('', item.comment);
  }
  return lines.join('\n');
}

export const MemoWorkspace: React.FC<MemoWorkspaceProps> = ({
  plugin,
  pack,
  variant = 'cabin',
  isActive = true,
  onMutateCard,
  onOpenNotifications,
  onTriggerQuickPrompt,
  actionContext
}) => {
  const defaultCategory = readStringSetting(plugin, 'defaultCategory', '日常');
  const showArchivedInSearch = readBooleanSetting(plugin, 'showArchivedInSearch', false);
  const accentToken = pack?.accentOverride ?? plugin.manifest.accentToken ?? 'plum';

  const memoCard = useMemo(
    () => pack?.cards.find((c) => c.id === 'memo-list') ?? pack?.cards[0] ?? null,
    [pack]
  );

  const cardData = useMemo<GalleryShelfPayload>(() => {
    const raw = memoCard?.data as GalleryShelfPayload | null | undefined;
    return {
      title: raw?.title ?? '备忘录',
      columns: raw?.columns ?? 2,
      items: Array.isArray(raw?.items) ? raw.items : []
    };
  }, [memoCard?.data]);

  const allItems = cardData.items;
  const packId = pack?.manifest.id ?? plugin.id;
  const cardId = memoCard?.id ?? 'memo-list';
  const canEdit = Boolean(onMutateCard);

  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('__all__');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<'pinned-updated' | 'created'>('pinned-updated');

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const firstActive = sortMemoItems(
      allItems.filter((it) => !it.archived),
      'pinned-updated'
    )[0];
    return firstActive?.id ?? null;
  });
  const [draft, setDraft] = useState<MemoDraft | null>(() => {
    const firstActive = sortMemoItems(
      allItems.filter((it) => !it.archived),
      'pinned-updated'
    )[0];
    return firstActive ? itemToDraft(firstActive) : null;
  });
  const [dirty, setDirty] = useState(false);
  const [editorMode, setEditorMode] = useState<'edit' | 'preview'>('edit');
  const [detailOptionalOpen, setDetailOptionalOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Create-memo modal state (isolated from selected detail draft)
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createDraft, setCreateDraft] = useState<CreateMemoDraft>(() =>
    buildCreateDraft(defaultCategory)
  );
  const [createOptionalOpen, setCreateOptionalOpen] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [quickOptionSeed, setQuickOptionSeed] = useState<number>(() => Date.now());

  const [saving, setSaving] = useState(false);
  const [splitBusy, setSplitBusy] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);

  const [copiedUnifiedPrompt, setCopiedUnifiedPrompt] = useState(false);
  const [copiedMemoId, setCopiedMemoId] = useState<string | null>(null);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const detailRemindInputRef = useRef<HTMLInputElement | null>(null);
  const createTitleInputRef = useRef<HTMLInputElement | null>(null);
  const createRemindInputRef = useRef<HTMLInputElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const quickReminderOptions = useMemo(
    () => buildQuickReminderOptions(new Date(quickOptionSeed)),
    [quickOptionSeed]
  );

  const flashNotice = useCallback((kind: 'ok' | 'error', text: string) => {
    setStatusNotice({ kind, text });
    if (noticeTimerRef.current) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setStatusNotice(null);
      noticeTimerRef.current = null;
    }, 3600);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  // Sync external updates (e.g. AI Agent MCP write via SSE hot-reload) when user isn't mid-edit
  useEffect(() => {
    if (dirty) return;
    if (selectedId) {
      const matched = allItems.find((it) => it.id === selectedId);
      if (matched) {
        setDraft(itemToDraft(matched));
        return;
      }
    }
    const firstActive = sortMemoItems(
      allItems.filter((it) => !it.archived),
      sortMode
    )[0];
    if (firstActive) {
      setSelectedId(firstActive.id);
      setDraft(itemToDraft(firstActive));
    } else {
      setSelectedId(null);
      setDraft(null);
    }
  }, [allItems, dirty, selectedId, sortMode]);

  const activeItems = useMemo(() => allItems.filter((it) => !it.archived), [allItems]);
  const archivedItems = useMemo(() => allItems.filter((it) => Boolean(it.archived)), [allItems]);
  const pinnedItems = useMemo(() => activeItems.filter((it) => Boolean(it.pinned)), [activeItems]);
  const reminderItems = useMemo(
    () => activeItems.filter((it) => Boolean(it.remindAt && Number.isFinite(Date.parse(it.remindAt)))),
    [activeItems]
  );

  const allCategories = useMemo(() => {
    const ordered: string[] = [...MEMO_PRESET_CATEGORIES];
    for (const item of activeItems) {
      const cat = item.status.trim();
      if (cat && !ordered.includes(cat)) {
        ordered.push(cat);
      }
    }
    return ordered;
  }, [activeItems]);

  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of activeItems) {
      const cat = item.status.trim();
      map.set(cat, (map.get(cat) ?? 0) + 1);
    }
    return map;
  }, [activeItems]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of activeItems) {
      for (const t of item.tags ?? []) {
        const clean = t.trim();
        if (clean) counts.set(clean, (counts.get(clean) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 14);
  }, [activeItems]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let pool: MemoItem[];
    if (categoryFilter === '__archived__') {
      pool = archivedItems;
    } else if (categoryFilter === '__pinned__') {
      pool = pinnedItems;
    } else if (categoryFilter === '__reminders__') {
      pool = reminderItems;
    } else if (categoryFilter === '__all__') {
      pool = q && showArchivedInSearch ? allItems : activeItems;
    } else {
      pool = activeItems.filter((it) => it.status.trim() === categoryFilter);
    }

    if (tagFilter) {
      pool = pool.filter((it) => (it.tags ?? []).includes(tagFilter));
    }

    if (q) {
      pool = pool.filter((it) => {
        const haystack = [
          it.title,
          it.subtitle ?? '',
          it.comment ?? '',
          it.status,
          it.source ?? '',
          ...(it.tags ?? [])
        ]
          .join(' ')
          .toLowerCase();
        return haystack.includes(q);
      });
    }

    if (categoryFilter === '__reminders__') {
      return [...pool].sort((a, b) => {
        const ta = Date.parse(a.remindAt ?? '') || Number.MAX_SAFE_INTEGER;
        const tb = Date.parse(b.remindAt ?? '') || Number.MAX_SAFE_INTEGER;
        return ta - tb;
      });
    }

    return sortMemoItems(pool, sortMode);
  }, [
    activeItems,
    allItems,
    archivedItems,
    categoryFilter,
    pinnedItems,
    reminderItems,
    searchQuery,
    showArchivedInSearch,
    sortMode,
    tagFilter
  ]);

  const persistItems = useCallback(
    async (
      nextItems: MemoItem[],
      options?: { suppressNotice?: boolean }
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!onMutateCard) return { ok: false, error: '当前处于只读模式' };
      setSaving(true);
      try {
        await onMutateCard(packId, cardId, 'replace', {
          ...cardData,
          items: nextItems
        });
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '保存失败，请重试';
        if (!options?.suppressNotice) {
          flashNotice('error', msg);
        }
        return { ok: false, error: msg };
      } finally {
        setSaving(false);
      }
    },
    [cardData, cardId, flashNotice, onMutateCard, packId]
  );

  const selectMemo = useCallback((item: MemoItem) => {
    setSelectedId(item.id);
    setDraft(itemToDraft(item));
    setDirty(false);
    setDetailOptionalOpen(false);
    setConfirmDeleteId(null);
    setEditorMode('edit');
    setQuickOptionSeed(Date.now());
  }, []);

  const openCreateModal = useCallback(() => {
    if (!canEdit) return;
    const initialCat =
      categoryFilter !== '__all__' &&
      categoryFilter !== '__pinned__' &&
      categoryFilter !== '__reminders__' &&
      categoryFilter !== '__archived__'
        ? categoryFilter
        : defaultCategory;
    setQuickOptionSeed(Date.now());
    setCreateDraft(buildCreateDraft(initialCat, categoryFilter === '__pinned__'));
    setCreateOptionalOpen(false);
    setCreateError(null);
    setCreateModalOpen(true);
    window.setTimeout(() => createTitleInputRef.current?.focus(), 0);
  }, [canEdit, categoryFilter, defaultCategory]);

  const closeCreateModal = useCallback(() => {
    if (saving) return;
    setCreateModalOpen(false);
    setCreateError(null);
  }, [saving]);

  // Capture-phase Escape handler so closing the create modal never dismisses DeepCabinDrawer underneath
  useEffect(() => {
    if (!isActive || !createModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeCreateModal();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isActive, closeCreateModal, createModalOpen]);

  const resolveCategoryValue = useCallback(
    (status: string, customCategory: string): string => {
      if (status === CUSTOM_CATEGORY_VALUE) {
        return customCategory.trim().slice(0, 24) || defaultCategory;
      }
      return status.trim().slice(0, 24) || defaultCategory;
    },
    [defaultCategory]
  );

  const handleConfirmCreateMemo = useCallback(
    async (e?: React.FormEvent) => {
      e?.preventDefault();
      if (!canEdit || saving) return;

      const title = createDraft.title.trim().slice(0, 160);
      if (!title) {
        setCreateError('请先填写备忘事项');
        createTitleInputRef.current?.focus();
        return;
      }

      let remindAtIso: string | undefined;
      if (createDraft.remindEnabled) {
        const parsedIso = localDateTimeInputToIso(createDraft.remindAtInput);
        if (!parsedIso) {
          setCreateError('请选择通知时间，或切换为「不用通知」');
          createRemindInputRef.current?.focus();
          return;
        }
        if (Date.parse(parsedIso) <= Date.now()) {
          setCreateError('通知时间需晚于当前时间');
          createRemindInputRef.current?.focus();
          return;
        }
        remindAtIso = parsedIso;
      }

      setCreateError(null);
      const nowIso = new Date().toISOString();
      const category = resolveCategoryValue(createDraft.status, createDraft.customCategory);
      const tags = parseTagList(createDraft.tags, 24);
      const subtitle = createDraft.subtitle.trim().slice(0, 160);
      const comment = createDraft.comment.trim().slice(0, 8000);
      const source = createDraft.source.trim().slice(0, 40) || DEFAULT_MEMO_SOURCE;

      const nextItem: MemoItem = {
        id: generateSafeId('memo'),
        title,
        ...(remindAtIso ? { remindAt: remindAtIso } : {}),
        ...(subtitle ? { subtitle } : {}),
        status: category,
        ...(comment ? { comment } : {}),
        tags,
        pinned: createDraft.pinned,
        archived: false,
        source,
        createdAt: nowIso,
        updatedAt: nowIso
      };

      const res = await persistItems([nextItem, ...allItems], { suppressNotice: true });
      if (!res.ok) {
        setCreateError(res.error ?? '保存失败，请重试');
        return;
      }

      // Close modal immediately after successful confirmation
      setCreateModalOpen(false);
      setCreateError(null);

      // Ensure active filters do not hide the newly created memo
      if (
        categoryFilter === '__archived__' ||
        (categoryFilter === '__pinned__' && !nextItem.pinned) ||
        (categoryFilter === '__reminders__' && !nextItem.remindAt) ||
        (categoryFilter !== '__all__' &&
          categoryFilter !== '__pinned__' &&
          categoryFilter !== '__reminders__' &&
          categoryFilter !== nextItem.status)
      ) {
        setCategoryFilter('__all__');
      }
      if (tagFilter && !nextItem.tags.includes(tagFilter)) {
        setTagFilter(null);
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matches = [
          nextItem.title,
          nextItem.subtitle ?? '',
          nextItem.comment ?? '',
          nextItem.status,
          nextItem.source ?? '',
          ...nextItem.tags
        ]
          .join(' ')
          .toLowerCase()
          .includes(q);
        if (!matches) setSearchQuery('');
      }

      selectMemo(nextItem);
      const reminderLabel = formatMemoReminderLabel(nextItem.remindAt);
      flashNotice(
        'ok',
        reminderLabel
          ? `已新建备忘，将于 ${reminderLabel.text} 自动提醒`
          : '已新建备忘（不通知）'
      );
    },
    [
      allItems,
      canEdit,
      categoryFilter,
      createDraft,
      flashNotice,
      persistItems,
      resolveCategoryValue,
      saving,
      searchQuery,
      selectMemo,
      tagFilter
    ]
  );

  const handleSaveDraft = useCallback(async () => {
    if (!draft || !canEdit || saving) return;
    const title = draft.title.trim().slice(0, 160);
    if (!title) {
      flashNotice('error', '请先填写备忘事项');
      titleInputRef.current?.focus();
      return;
    }

    let remindAtIso: string | undefined;
    if (draft.remindEnabled) {
      const parsedIso = localDateTimeInputToIso(draft.remindAtInput);
      if (!parsedIso) {
        flashNotice('error', '请选择通知时间，或切换为「不用通知」');
        detailRemindInputRef.current?.focus();
        return;
      }
      const remindChanged = draft.remindAtInput !== draft.initialRemindAtInput;
      if (remindChanged && Date.parse(parsedIso) <= Date.now()) {
        flashNotice('error', '通知时间需晚于当前时间');
        detailRemindInputRef.current?.focus();
        return;
      }
      remindAtIso = parsedIso;
    }

    const nowIso = new Date().toISOString();
    const category = resolveCategoryValue(draft.status, draft.customCategory);
    const existing = allItems.find((it) => it.id === draft.id);

    const nextItem: MemoItem = {
      ...(existing ?? {}),
      id: draft.id,
      title,
      ...(remindAtIso ? { remindAt: remindAtIso } : {}),
      ...(draft.subtitle.trim() ? { subtitle: draft.subtitle.trim().slice(0, 160) } : {}),
      status: category,
      ...(draft.comment.trim() ? { comment: draft.comment.trim().slice(0, 8000) } : {}),
      tags: parseTagList(draft.tags, 24),
      pinned: draft.pinned,
      archived: draft.archived,
      ...(draft.source.trim() ? { source: draft.source.trim().slice(0, 40) } : {}),
      createdAt: existing?.createdAt ?? draft.createdAt ?? nowIso,
      updatedAt: nowIso
    };

    if (!remindAtIso) delete nextItem.remindAt;
    if (!draft.subtitle.trim()) delete nextItem.subtitle;
    if (!draft.comment.trim()) delete nextItem.comment;
    if (!draft.source.trim()) delete nextItem.source;

    const nextItems = existing
      ? allItems.map((it) => (it.id === draft.id ? nextItem : it))
      : [nextItem, ...allItems];

    const res = await persistItems(nextItems);
    if (res.ok) {
      setSelectedId(draft.id);
      setDraft(itemToDraft(nextItem));
      setDirty(false);
      const reminderLabel = formatMemoReminderLabel(nextItem.remindAt);
      flashNotice(
        'ok',
        reminderLabel && reminderLabel.state !== 'due'
          ? `备忘已保存，将于 ${reminderLabel.text} 自动提醒`
          : '备忘已保存'
      );
    }
  }, [allItems, canEdit, draft, flashNotice, persistItems, resolveCategoryValue, saving]);

  const handleResetDraft = useCallback(() => {
    if (!draft) return;
    const original = allItems.find((it) => it.id === draft.id);
    if (original) {
      setDraft(itemToDraft(original));
      setDirty(false);
    }
  }, [allItems, draft]);

  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        !createModalOpen &&
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 's' &&
        draft &&
        dirty
      ) {
        e.preventDefault();
        void handleSaveDraft();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, createModalOpen, dirty, draft, handleSaveDraft]);

  const handleTogglePinSelected = async () => {
    if (!draft) return;
    const nextPinned = !draft.pinned;
    const nowIso = new Date().toISOString();
    const nextItems = allItems.map((it) =>
      it.id === draft.id ? { ...it, pinned: nextPinned, updatedAt: nowIso } : it
    );
    const res = await persistItems(nextItems);
    if (res.ok) {
      setDraft((prev) => (prev ? { ...prev, pinned: nextPinned, updatedAt: nowIso } : prev));
      flashNotice('ok', nextPinned ? '已置顶备忘' : '已取消置顶');
    }
  };

  const handleToggleArchiveSelected = async () => {
    if (!draft) return;
    const nextArchived = !draft.archived;
    const nowIso = new Date().toISOString();
    const nextItems = allItems.map((it) =>
      it.id === draft.id
        ? {
            ...it,
            archived: nextArchived,
            pinned: nextArchived ? false : it.pinned,
            updatedAt: nowIso
          }
        : it
    );
    const res = await persistItems(nextItems);
    if (res.ok) {
      setDraft((prev) =>
        prev
          ? {
              ...prev,
              archived: nextArchived,
              pinned: nextArchived ? false : prev.pinned,
              updatedAt: nowIso
            }
          : prev
      );
      flashNotice('ok', nextArchived ? '已移入归档并暂停提醒' : '已恢复到备忘列表');
    }
  };

  const handleDeleteSelected = async (id: string) => {
    if (!canEdit || saving) return;
    const nextItems = allItems.filter((it) => it.id !== id);
    const res = await persistItems(nextItems);
    if (res.ok) {
      setConfirmDeleteId(null);
      setDirty(false);
      setDetailOptionalOpen(false);
      const nextActive = sortMemoItems(
        nextItems.filter((it) => !it.archived),
        sortMode
      )[0];
      if (nextActive) {
        setSelectedId(nextActive.id);
        setDraft(itemToDraft(nextActive));
      } else {
        setSelectedId(null);
        setDraft(null);
      }
      flashNotice('ok', '备忘已删除');
    }
  };

  const handleSplitToFocus = async () => {
    if (!draft || !actionContext?.onSplitToFocus || splitBusy) return;
    const title = draft.title.trim();
    if (!title) return;
    setSplitBusy(true);
    try {
      await actionContext.onSplitToFocus({
        title,
        ...(draft.subtitle.trim() ? { subtitle: draft.subtitle.trim() } : {})
      });
      flashNotice('ok', `已将「${title}」拆入今日待办`);
    } catch (err) {
      flashNotice('error', err instanceof Error ? err.message : '转入待办失败');
    } finally {
      setSplitBusy(false);
    }
  };

  const handleCopySingleMarkdown = async () => {
    if (!draft) return;
    const remindIso = draft.remindEnabled
      ? localDateTimeInputToIso(draft.remindAtInput) ?? undefined
      : undefined;
    const tempItem: MemoItem = {
      id: draft.id,
      title: draft.title.trim() || '未命名备忘',
      remindAt: remindIso,
      subtitle: draft.subtitle.trim() || undefined,
      status: resolveCategoryValue(draft.status, draft.customCategory),
      comment: draft.comment.trim() || undefined,
      tags: parseTagList(draft.tags, 24),
      pinned: draft.pinned,
      source: draft.source.trim() || undefined,
      updatedAt: draft.updatedAt ?? new Date().toISOString()
    };
    const ok = await copyTextToClipboard(formatMemoToMarkdown(tempItem));
    if (ok) {
      setCopiedMemoId(tempItem.id);
      flashNotice('ok', '已复制当前备忘为 Markdown');
      window.setTimeout(() => setCopiedMemoId(null), 1800);
    } else {
      flashNotice('error', '复制失败，请检查浏览器剪贴板权限');
    }
  };

  const handleExportMarkdown = () => {
    const exportList = filteredItems.length > 0 ? filteredItems : activeItems;
    if (exportList.length === 0) {
      flashNotice('error', '当前没有可导出的备忘');
      return;
    }
    const md = [
      `# C-Zero 备忘录导出 (${new Date().toISOString().slice(0, 10)})`,
      '',
      `共 ${exportList.length} 条备忘`,
      '',
      ...exportList.map((item) => `---\n\n${formatMemoToMarkdown(item)}\n`)
    ].join('\n');

    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `czero-memos-${new Date().toISOString().slice(0, 10)}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    flashNotice('ok', `已导出 ${exportList.length} 条备忘为 Markdown`);
  };

  const memoQuickActionRef = useRef<(actionId: string) => void>(() => undefined);
  memoQuickActionRef.current = (actionId: string) => {
    if (actionId === 'memo:new') {
      if (canEdit) openCreateModal();
    } else if (actionId === 'memo:filter-reminders') {
      setCategoryFilter('__reminders__');
      setTagFilter(null);
    } else if (actionId === 'memo:filter-pinned') {
      setCategoryFilter('__pinned__');
      setTagFilter(null);
    } else if (actionId === 'memo:export-markdown') {
      handleExportMarkdown();
    }
  };

  useEffect(() => {
    return subscribePluginQuickAction(plugin.id, (event) => {
      memoQuickActionRef.current(event.actionId);
    });
  }, [plugin.id]);

  const primaryWritePrompt = useMemo(
    () => resolvePrimaryPluginAiWritePrompt({ plugin, pack }),
    [plugin, pack]
  );

  const handleCopyUnifiedPrompt = async () => {
    if (!primaryWritePrompt) return;
    const ok = await copyTextToClipboard(primaryWritePrompt.prompt);
    if (ok) {
      setCopiedUnifiedPrompt(true);
      flashNotice('ok', '提示词已复制，单条、多条或批量导入粘贴给 AI 均可自动录入');
      window.setTimeout(() => setCopiedUnifiedPrompt(false), 2200);
    } else {
      flashNotice('error', '剪贴板复制失败，请检查浏览器剪贴板权限');
    }
  };

  const createResolvedCategory = resolveCategoryValue(
    createDraft.status,
    createDraft.customCategory
  );
  const createOptionalFilledCount = useMemo(() => {
    let count = 0;
    if (createResolvedCategory !== defaultCategory) count += 1;
    if (createDraft.comment.trim()) count += 1;
    if (createDraft.tags.trim()) count += 1;
    if (createDraft.subtitle.trim()) count += 1;
    if (createDraft.source.trim()) count += 1;
    if (createDraft.pinned) count += 1;
    return count;
  }, [
    createDraft.comment,
    createDraft.pinned,
    createDraft.source,
    createDraft.subtitle,
    createDraft.tags,
    createResolvedCategory,
    defaultCategory
  ]);

  const draftResolvedCategory = draft
    ? resolveCategoryValue(draft.status, draft.customCategory)
    : defaultCategory;
  const draftParsedTags = useMemo(
    () => (draft ? parseTagList(draft.tags, 24) : []),
    [draft?.tags]
  );
  const draftCustomSource =
    draft && draft.source.trim() && draft.source.trim() !== DEFAULT_MEMO_SOURCE
      ? draft.source.trim()
      : '';
  const draftReminderPreview = useMemo(() => {
    if (!draft || !draft.remindEnabled) return null;
    const iso = localDateTimeInputToIso(draft.remindAtInput);
    return iso ? formatMemoReminderLabel(iso) : null;
  }, [draft?.remindAtInput, draft?.remindEnabled]);

  const draftHasOptionalValues = Boolean(
    draft &&
      (draftResolvedCategory !== defaultCategory ||
        draft.comment.trim() ||
        draftParsedTags.length > 0 ||
        draft.subtitle.trim() ||
        draftCustomSource)
  );

  const modalAccentStyle = useMemo(
    () =>
      ({
        '--memo-accent': `var(--cz-pack-${accentToken}, var(--cz-pack-plum, #bc5586))`
      }) as React.CSSProperties,
    [accentToken]
  );

  const createModalNode = createModalOpen ? (
    <div
      className="cz-memo-modal-backdrop"
      style={modalAccentStyle}
      role="presentation"
      onClick={closeCreateModal}
    >
      <div
        className="cz-memo-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cz-memo-create-modal-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="cz-memo-modal-header">
          <div>
            <h3 id="cz-memo-create-modal-title">新建备忘</h3>
            <p>只需填写备忘事项与通知时间（也可选不用通知），确认后自动保存并关闭</p>
          </div>
          <button
            type="button"
            className="cz-memo-close-x"
            aria-label="关闭新建备忘弹窗"
            disabled={saving}
            onClick={closeCreateModal}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <form
          className="cz-memo-modal-form"
          noValidate
          onSubmit={(e) => void handleConfirmCreateMemo(e)}
        >
          <div className="cz-memo-modal-body">
            {createError && (
              <div className="cz-memo-notice is-error" role="alert">
                {createError}
              </div>
            )}

            {/* Required Field 1: 备忘事项 */}
            <label className="cz-memo-modal-field">
              <span className="cz-memo-field-label">
                <span>备忘事项</span>
                <em className="cz-memo-required-badge">必填</em>
              </span>
              <input
                ref={createTitleInputRef}
                type="text"
                className="cz-memo-modal-title-input"
                value={createDraft.title}
                maxLength={160}
                placeholder="如：下午三点给客户发报价、今晚取快递…"
                aria-label="备忘事项"
                disabled={saving}
                onChange={(e) => {
                  setCreateDraft({ ...createDraft, title: e.target.value });
                  if (createError) setCreateError(null);
                }}
              />
            </label>

            {/* Required Field 2: 通知时间 (or 不用通知) */}
            <div className="cz-memo-modal-field">
              <div className="cz-memo-field-label-row">
                <span className="cz-memo-field-label">
                  <span>通知时间</span>
                  <em
                    className={`cz-memo-required-badge${!createDraft.remindEnabled ? ' is-muted' : ''}`}
                  >
                    {createDraft.remindEnabled ? '必填' : '不用通知'}
                  </em>
                </span>

                <div
                  className="cz-memo-remind-switch"
                  role="group"
                  aria-label="新建备忘通知方式"
                >
                  <button
                    type="button"
                    className={`cz-memo-remind-mode-btn${createDraft.remindEnabled ? ' is-active' : ''}`}
                    aria-pressed={createDraft.remindEnabled}
                    disabled={saving}
                    onClick={() => {
                      setCreateDraft({ ...createDraft, remindEnabled: true });
                      if (createError) setCreateError(null);
                    }}
                  >
                    <BellRing size={12} aria-hidden="true" />
                    <span>定时提醒</span>
                  </button>
                  <button
                    type="button"
                    className={`cz-memo-remind-mode-btn${!createDraft.remindEnabled ? ' is-active' : ''}`}
                    aria-pressed={!createDraft.remindEnabled}
                    disabled={saving}
                    onClick={() => {
                      setCreateDraft({ ...createDraft, remindEnabled: false });
                      if (createError) setCreateError(null);
                    }}
                  >
                    <BellOff size={12} aria-hidden="true" />
                    <span>不用通知</span>
                  </button>
                </div>
              </div>

              {createDraft.remindEnabled ? (
                <div className="cz-memo-remind-box">
                  <div className="cz-memo-datetime-row">
                    <Clock size={15} className="cz-memo-datetime-icon" aria-hidden="true" />
                    <input
                      ref={createRemindInputRef}
                      type="datetime-local"
                      className="cz-memo-datetime-input cz-mono-num"
                      value={createDraft.remindAtInput}
                      aria-label="通知时间"
                      disabled={saving}
                      onChange={(e) => {
                        setCreateDraft({ ...createDraft, remindAtInput: e.target.value });
                        if (createError) setCreateError(null);
                      }}
                    />
                  </div>

                  <div className="cz-memo-quick-times" role="group" aria-label="快捷通知时间">
                    {quickReminderOptions.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`cz-memo-quick-time-chip${
                          createDraft.remindAtInput === opt.value ? ' is-active' : ''
                        }`}
                        disabled={saving}
                        onClick={() => {
                          setCreateDraft({
                            ...createDraft,
                            remindEnabled: true,
                            remindAtInput: opt.value
                          });
                          if (createError) setCreateError(null);
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="cz-memo-remind-caption">
                    <span>到点由工作台通知中心自动推送（浏览器/桌面/飞书/Bark）</span>
                    {onOpenNotifications && (
                      <button
                        type="button"
                        className="cz-memo-inline-link"
                        onClick={() => {
                          setCreateModalOpen(false);
                          onOpenNotifications();
                        }}
                      >
                        <Settings size={11} aria-hidden="true" />
                        <span>通道设置</span>
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <p className="cz-memo-remind-off-hint">
                  <BellOff size={13} aria-hidden="true" />
                  <span>仅记录备忘事项，不发送定时通知</span>
                </p>
              )}
            </div>

            {/* All other non-required fields collapsed by default */}
            <div className="cz-memo-optional-box">
              <button
                type="button"
                className={`cz-memo-optional-toggle${createOptionalOpen ? ' is-open' : ''}`}
                aria-expanded={createOptionalOpen}
                aria-controls="cz-memo-create-optional-fields"
                onClick={() => setCreateOptionalOpen((prev) => !prev)}
              >
                <span className="cz-memo-optional-toggle-left">
                  {createOptionalOpen ? (
                    <ChevronDown size={14} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} aria-hidden="true" />
                  )}
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  <span>更多选填项</span>
                </span>
                <span className="cz-memo-optional-summary">
                  {createOptionalFilledCount > 0 ? (
                    <span className="cz-memo-optional-count">
                      已填 {createOptionalFilledCount} 项
                    </span>
                  ) : (
                    <span>分类、详细内容、标签、摘要、来源</span>
                  )}
                </span>
              </button>

              {createOptionalOpen && (
                <div id="cz-memo-create-optional-fields" className="cz-memo-optional-panel">
                  <div className="cz-memo-optional-stack">
                    <div className="cz-memo-meta-field">
                      <span>分类（默认：{defaultCategory}）</span>
                      <div
                        className="cz-memo-modal-cat-pills"
                        role="group"
                        aria-label="选择新建备忘分类"
                      >
                        {MEMO_PRESET_CATEGORIES.map((cat) => (
                          <button
                            key={cat}
                            type="button"
                            className={`cz-memo-modal-cat-pill${
                              createDraft.status === cat ? ' is-active' : ''
                            }`}
                            aria-pressed={createDraft.status === cat}
                            disabled={saving}
                            onClick={() => setCreateDraft({ ...createDraft, status: cat })}
                          >
                            {cat}
                          </button>
                        ))}
                        <button
                          type="button"
                          className={`cz-memo-modal-cat-pill${
                            createDraft.status === CUSTOM_CATEGORY_VALUE ? ' is-active' : ''
                          }`}
                          aria-pressed={createDraft.status === CUSTOM_CATEGORY_VALUE}
                          disabled={saving}
                          onClick={() =>
                            setCreateDraft({ ...createDraft, status: CUSTOM_CATEGORY_VALUE })
                          }
                        >
                          自定义…
                        </button>
                      </div>
                      {createDraft.status === CUSTOM_CATEGORY_VALUE && (
                        <input
                          type="text"
                          value={createDraft.customCategory}
                          maxLength={24}
                          placeholder="输入自定义分类名，如：理财、家庭、项目"
                          aria-label="自定义分类名"
                          disabled={saving}
                          onChange={(e) =>
                            setCreateDraft({ ...createDraft, customCategory: e.target.value })
                          }
                        />
                      )}
                    </div>

                    <label className="cz-memo-meta-field">
                      <span>详细内容（支持 Markdown）</span>
                      <textarea
                        className="cz-memo-modal-textarea"
                        value={createDraft.comment}
                        maxLength={8000}
                        rows={3}
                        placeholder="写下详细备忘内容、列表或链接…"
                        aria-label="新建备忘正文"
                        disabled={saving}
                        onChange={(e) =>
                          setCreateDraft({ ...createDraft, comment: e.target.value })
                        }
                        onKeyDown={(e) => {
                          if (
                            (e.metaKey || e.ctrlKey) &&
                            e.key === 'Enter' &&
                            !e.nativeEvent.isComposing
                          ) {
                            e.preventDefault();
                            void handleConfirmCreateMemo();
                          }
                        }}
                      />
                    </label>

                    <div className="cz-memo-meta-grid">
                      <label className="cz-memo-meta-field is-wide">
                        <span>标签（空格或逗号分隔）</span>
                        <input
                          type="text"
                          value={createDraft.tags}
                          placeholder="如：重要 跟进 客户"
                          aria-label="新建备忘标签"
                          disabled={saving}
                          onChange={(e) => setCreateDraft({ ...createDraft, tags: e.target.value })}
                        />
                      </label>

                      <label className="cz-memo-meta-field is-wide">
                        <span>一句话摘要</span>
                        <input
                          type="text"
                          value={createDraft.subtitle}
                          maxLength={160}
                          placeholder="一句话摘要或核心背景"
                          aria-label="新建备忘摘要"
                          disabled={saving}
                          onChange={(e) =>
                            setCreateDraft({ ...createDraft, subtitle: e.target.value })
                          }
                        />
                      </label>

                      <label className="cz-memo-meta-field">
                        <span>来源</span>
                        <input
                          type="text"
                          value={createDraft.source}
                          maxLength={40}
                          placeholder={`默认：${DEFAULT_MEMO_SOURCE}`}
                          aria-label="新建备忘来源"
                          disabled={saving}
                          onChange={(e) =>
                            setCreateDraft({ ...createDraft, source: e.target.value })
                          }
                        />
                      </label>

                      <label className="cz-memo-pin-checkbox">
                        <input
                          type="checkbox"
                          checked={createDraft.pinned}
                          disabled={saving}
                          onChange={(e) =>
                            setCreateDraft({ ...createDraft, pinned: e.target.checked })
                          }
                        />
                        <Pin size={13} aria-hidden="true" />
                        <span>创建后置顶</span>
                      </label>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <footer className="cz-memo-modal-footer">
            <span className="cz-memo-modal-shortcut">⌘↵ 快捷确认</span>
            <div className="cz-memo-modal-footer-actions">
              <button
                type="button"
                className="cz-memo-icon-btn"
                disabled={saving}
                onClick={closeCreateModal}
              >
                取消
              </button>
              <button type="submit" className="cz-memo-primary-btn" disabled={saving}>
                <Check size={14} aria-hidden="true" />
                <span>{saving ? '保存中…' : '确认新建'}</span>
              </button>
            </div>
          </footer>
        </form>
      </div>
    </div>
  ) : null;

  return (
    <div
      className={`cz-memo-workspace${variant === 'drawer' ? ' is-drawer' : ''}`}
      data-testid="memo-workspace"
    >
      {/* Top Toolbar */}
      <header className="cz-memo-topbar">
        <div className="cz-memo-search-box">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索备忘事项、正文、标签或来源…"
            aria-label="搜索备忘录"
          />
          {searchQuery && (
            <button
              type="button"
              className="cz-memo-search-clear"
              aria-label="清空搜索"
              onClick={() => setSearchQuery('')}
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="cz-memo-topbar-actions">
          <button
            type="button"
            className="cz-memo-icon-btn"
            title="导出当前备忘为 Markdown"
            onClick={handleExportMarkdown}
          >
            <Download size={14} aria-hidden="true" />
            <span>导出</span>
          </button>

          {canEdit && (
            <button
              type="button"
              className="cz-memo-primary-btn is-hero"
              onClick={openCreateModal}
            >
              <Plus size={17} strokeWidth={2.5} aria-hidden="true" />
              <span>新建备忘</span>
            </button>
          )}

          {variant !== 'drawer' && (
            <PluginAiActionBar
              plugin={plugin}
              pack={pack}
              variant="toolbar"
              onTriggerQuickPrompt={onTriggerQuickPrompt}
            />
          )}
        </div>
      </header>

      {statusNotice && (
        <div
          className={`cz-memo-notice is-${statusNotice.kind}`}
          role={statusNotice.kind === 'error' ? 'alert' : 'status'}
        >
          {statusNotice.text}
        </div>
      )}

      {/* Category & Tag Filters — hidden when the entire memo board is empty */}
      {allItems.length > 0 && (
        <div className="cz-memo-filter-bar">
          <div className="cz-memo-cat-pills" role="group" aria-label="备忘分类筛选">
            <button
              type="button"
              className={`cz-memo-filter-pill${categoryFilter === '__all__' ? ' is-active' : ''}`}
              aria-pressed={categoryFilter === '__all__'}
              onClick={() => setCategoryFilter('__all__')}
            >
              <span>全部</span>
              <em className="cz-mono-num">{activeItems.length}</em>
            </button>
            <button
              type="button"
              className={`cz-memo-filter-pill${categoryFilter === '__reminders__' ? ' is-active' : ''}`}
              aria-pressed={categoryFilter === '__reminders__'}
              onClick={() => setCategoryFilter('__reminders__')}
            >
              <Bell size={11} aria-hidden="true" />
              <span>提醒</span>
              <em className="cz-mono-num">{reminderItems.length}</em>
            </button>
            <button
              type="button"
              className={`cz-memo-filter-pill${categoryFilter === '__pinned__' ? ' is-active' : ''}`}
              aria-pressed={categoryFilter === '__pinned__'}
              onClick={() => setCategoryFilter('__pinned__')}
            >
              <Pin size={11} aria-hidden="true" />
              <span>置顶</span>
              <em className="cz-mono-num">{pinnedItems.length}</em>
            </button>

            {allCategories.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`cz-memo-filter-pill${categoryFilter === cat ? ' is-active' : ''}`}
                aria-pressed={categoryFilter === cat}
                onClick={() => setCategoryFilter(cat)}
              >
                <span>{cat}</span>
                <em className="cz-mono-num">{categoryCounts.get(cat) ?? 0}</em>
              </button>
            ))}

            <button
              type="button"
              className={`cz-memo-filter-pill is-archive${categoryFilter === '__archived__' ? ' is-active' : ''}`}
              aria-pressed={categoryFilter === '__archived__'}
              onClick={() => setCategoryFilter('__archived__')}
            >
              <Archive size={11} aria-hidden="true" />
              <span>已归档</span>
              <em className="cz-mono-num">{archivedItems.length}</em>
            </button>
          </div>

          <div className="cz-memo-sort-select-wrap">
            <select
              aria-label="备忘排序方式"
              className="cz-memo-sort-select"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as 'pinned-updated' | 'created')}
            >
              <option value="pinned-updated">置顶优先 · 最近更新</option>
              <option value="created">按创建时间</option>
            </select>
          </div>
        </div>
      )}

      {allItems.length > 0 && allTags.length > 0 && (
        <div className="cz-memo-tag-bar" aria-label="按标签筛选">
          <Tag size={12} aria-hidden="true" className="cz-memo-tag-icon" />
          {allTags.map(([tag, count]) => (
            <button
              key={tag}
              type="button"
              className={`cz-memo-tag-chip${tagFilter === tag ? ' is-active' : ''}`}
              aria-pressed={tagFilter === tag}
              onClick={() => setTagFilter((prev) => (prev === tag ? null : tag))}
            >
              #{tag}
              <span className="cz-mono-num">{count}</span>
            </button>
          ))}
          {tagFilter && (
            <button
              type="button"
              className="cz-memo-tag-clear"
              onClick={() => setTagFilter(null)}
            >
              清除标签
            </button>
          )}
        </div>
      )}

      {/* Main Content: single unified empty stage when board has 0 memos */}
      {allItems.length === 0 ? (
        <section className="cz-memo-empty-stage" aria-label="备忘录空状态">
          <div className="cz-memo-empty-emblem" aria-hidden="true">
            <NotebookPen size={26} />
          </div>
          <h3>备忘录还是空的</h3>
          <p>
            点击「新建备忘」记录事项并设定提醒时间（也可选择不用通知），到点将通过工作台通知中心自动提醒；也支持一键复制 AI 提示词口述录入。
          </p>

          <div className="cz-memo-empty-links">
            {canEdit && (
              <button
                type="button"
                className="cz-memo-primary-btn is-hero"
                onClick={openCreateModal}
              >
                <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
                <span>新建第一条备忘</span>
              </button>
            )}
            {primaryWritePrompt && (
              <button
                type="button"
                className="cz-memo-icon-btn is-tall"
                onClick={() => void handleCopyUnifiedPrompt()}
              >
                {copiedUnifiedPrompt ? (
                  <Check size={14} aria-hidden="true" />
                ) : (
                  <Copy size={14} aria-hidden="true" />
                )}
                <span>{copiedUnifiedPrompt ? '已复制提示词' : '复制 AI 口述/导入提示词'}</span>
              </button>
            )}
          </div>
        </section>
      ) : (
        <div className="cz-memo-split">
          {/* Left List Pane */}
          <section className="cz-memo-list-pane" aria-label="备忘列表">
            {filteredItems.length === 0 ? (
              <div className="cz-memo-list-empty is-compact">
                <p>
                  {categoryFilter === '__archived__'
                    ? '暂无已归档备忘'
                    : categoryFilter === '__reminders__'
                      ? '暂无设置了提醒时间的备忘'
                      : searchQuery || tagFilter || categoryFilter !== '__all__'
                        ? '没有符合条件的备忘'
                        : '当前没有活跃备忘'}
                </p>
                <div className="cz-memo-list-empty-actions">
                  {(searchQuery || tagFilter || categoryFilter !== '__all__') && (
                    <button
                      type="button"
                      className="cz-memo-icon-btn"
                      onClick={() => {
                        setSearchQuery('');
                        setTagFilter(null);
                        setCategoryFilter('__all__');
                      }}
                    >
                      查看全部
                    </button>
                  )}
                  {categoryFilter === '__all__' &&
                    !searchQuery &&
                    !tagFilter &&
                    archivedItems.length > 0 && (
                      <button
                        type="button"
                        className="cz-memo-icon-btn"
                        onClick={() => setCategoryFilter('__archived__')}
                      >
                        查看已归档 ({archivedItems.length})
                      </button>
                    )}
                </div>
              </div>
            ) : (
              <ul className="cz-memo-items">
                {filteredItems.map((item) => {
                  const isSelected = selectedId === item.id && draft?.id === item.id;
                  const preview = item.subtitle?.trim() || stripMarkdownPreview(item.comment, 96);
                  const timeText = formatMemoDateShort(item.updatedAt ?? item.createdAt);
                  const reminder = formatMemoReminderLabel(item.remindAt);
                  const tone = getMemoCategoryTone(item.status);
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={`cz-memo-item-btn${isSelected ? ' is-selected' : ''}${
                          item.pinned ? ' is-pinned' : ''
                        }`}
                        onClick={() => selectMemo(item)}
                      >
                        <div className="cz-memo-item-head">
                          <span className="cz-memo-cat-badge" data-tone={tone}>
                            {item.status}
                          </span>
                          {item.pinned && (
                            <span className="cz-memo-pin-tag" title="已置顶">
                              <Pin size={11} aria-hidden="true" />
                            </span>
                          )}
                          {item.source && item.source !== DEFAULT_MEMO_SOURCE && (
                            <span className="cz-memo-source-pill">{item.source}</span>
                          )}
                          {timeText && (
                            <span className="cz-memo-item-time cz-mono-num">{timeText}</span>
                          )}
                        </div>
                        <strong className="cz-memo-item-title">{item.title}</strong>
                        {reminder && (
                          <div className="cz-memo-item-remind-row">
                            <span className={`cz-memo-remind-chip is-${reminder.state}`}>
                              <BellRing size={10} aria-hidden="true" />
                              <span className="cz-mono-num">
                                {reminder.state === 'due'
                                  ? `已到点 · ${reminder.text}`
                                  : `提醒 · ${reminder.text}`}
                              </span>
                            </span>
                          </div>
                        )}
                        {preview && <p className="cz-memo-item-preview">{preview}</p>}
                        {item.tags && item.tags.length > 0 && (
                          <div className="cz-memo-item-tags">
                            {item.tags.slice(0, 3).map((t) => (
                              <span key={t}>#{t}</span>
                            ))}
                          </div>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Right Detail / Editor Pane */}
          <section className="cz-memo-editor-pane" aria-label="备忘详情编辑">
            {!draft ? (
              <div className="cz-memo-editor-empty is-quiet">
                <NotebookPen size={22} aria-hidden="true" />
                <p>从左侧选择一条备忘查看或编辑，或点击右上角「新建备忘」。</p>
              </div>
            ) : (
              <div className="cz-memo-editor-inner">
                <div className="cz-memo-editor-toolbar">
                  <div className="cz-memo-editor-mode-tabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={editorMode === 'edit'}
                      className={`cz-memo-mode-btn${editorMode === 'edit' ? ' is-active' : ''}`}
                      onClick={() => setEditorMode('edit')}
                    >
                      <FileEdit size={13} aria-hidden="true" />
                      <span>编辑</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={editorMode === 'preview'}
                      className={`cz-memo-mode-btn${editorMode === 'preview' ? ' is-active' : ''}`}
                      onClick={() => setEditorMode('preview')}
                    >
                      <Eye size={13} aria-hidden="true" />
                      <span>预览</span>
                    </button>
                  </div>

                  <div className="cz-memo-editor-actions">
                    {canEdit && (
                      <button
                        type="button"
                        className={`cz-memo-tool-btn${draft.pinned ? ' is-active' : ''}`}
                        onClick={() => void handleTogglePinSelected()}
                        title={draft.pinned ? '取消置顶' : '置顶备忘'}
                      >
                        {draft.pinned ? (
                          <PinOff size={13} aria-hidden="true" />
                        ) : (
                          <Pin size={13} aria-hidden="true" />
                        )}
                        <span>{draft.pinned ? '取消置顶' : '置顶'}</span>
                      </button>
                    )}

                    {actionContext?.onSplitToFocus && draft.title.trim() && (
                      <button
                        type="button"
                        className="cz-memo-tool-btn"
                        disabled={splitBusy}
                        onClick={() => void handleSplitToFocus()}
                        title="把这条备忘拆解进今日待办"
                      >
                        <ListChecks size={13} aria-hidden="true" />
                        <span>{splitBusy ? '转入中…' : '转入待办'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      className="cz-memo-tool-btn"
                      onClick={() => void handleCopySingleMarkdown()}
                      title="复制当前备忘为 Markdown"
                    >
                      {copiedMemoId ? (
                        <Check size={13} aria-hidden="true" />
                      ) : (
                        <Copy size={13} aria-hidden="true" />
                      )}
                      <span>{copiedMemoId ? '已复制' : '复制'}</span>
                    </button>

                    {canEdit && (
                      <button
                        type="button"
                        className="cz-memo-tool-btn"
                        onClick={() => void handleToggleArchiveSelected()}
                        title={draft.archived ? '从归档恢复' : '移入归档'}
                      >
                        {draft.archived ? (
                          <ArchiveRestore size={13} aria-hidden="true" />
                        ) : (
                          <Archive size={13} aria-hidden="true" />
                        )}
                        <span>{draft.archived ? '恢复' : '归档'}</span>
                      </button>
                    )}

                    {canEdit &&
                      (confirmDeleteId === draft.id ? (
                        <span className="cz-memo-confirm-del">
                          <button
                            type="button"
                            className="cz-memo-tool-btn is-danger"
                            disabled={saving}
                            onClick={() => void handleDeleteSelected(draft.id)}
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            className="cz-memo-tool-btn"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            取消
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="cz-memo-tool-btn is-danger-ghost"
                          onClick={() => setConfirmDeleteId(draft.id)}
                          title="删除备忘"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                          <span>删除</span>
                        </button>
                      ))}
                  </div>
                </div>

                {editorMode === 'preview' ? (
                  <div className="cz-memo-reading-view" aria-label="备忘正文预览">
                    <h2 className="cz-memo-reading-title">{draft.title.trim() || '未命名备忘'}</h2>
                    <div className="cz-memo-reading-meta">
                      {draftReminderPreview ? (
                        <span className={`cz-memo-remind-chip is-${draftReminderPreview.state}`}>
                          <BellRing size={11} aria-hidden="true" />
                          <span className="cz-mono-num">
                            {draftReminderPreview.state === 'due'
                              ? `已到点 · ${draftReminderPreview.text}`
                              : `定时提醒 · ${draftReminderPreview.text}`}
                          </span>
                        </span>
                      ) : (
                        <span className="cz-memo-reading-pill">
                          <BellOff size={11} aria-hidden="true" />
                          <span>不通知</span>
                        </span>
                      )}
                      <span
                        className="cz-memo-cat-badge"
                        data-tone={getMemoCategoryTone(draftResolvedCategory)}
                      >
                        {draftResolvedCategory}
                      </span>
                      {draft.pinned && (
                        <span className="cz-memo-reading-pill is-accent">
                          <Pin size={11} aria-hidden="true" />
                          <span>已置顶</span>
                        </span>
                      )}
                      {draft.archived && <span className="cz-memo-reading-pill">已归档</span>}
                      {draft.source.trim() && (
                        <span className="cz-memo-reading-pill">{draft.source.trim()}</span>
                      )}
                      {draft.updatedAt && (
                        <span className="cz-memo-reading-time cz-mono-num">
                          更新于 {formatMemoDateShort(draft.updatedAt)}
                        </span>
                      )}
                    </div>

                    {draftParsedTags.length > 0 && (
                      <div className="cz-memo-reading-tags">
                        {draftParsedTags.map((t) => (
                          <span key={t}>#{t}</span>
                        ))}
                      </div>
                    )}

                    {draft.subtitle.trim() && (
                      <p className="cz-memo-reading-summary">{draft.subtitle.trim()}</p>
                    )}

                    {draft.comment.trim() ? (
                      <div className="cz-memo-body-preview is-reading">
                        {renderMemoMarkdown(draft.comment)}
                      </div>
                    ) : (
                      <div className="cz-memo-preview-empty-block">
                        <p className="cz-memo-preview-empty">暂无补充详细内容</p>
                        {canEdit && (
                          <button
                            type="button"
                            className="cz-memo-tool-btn"
                            onClick={() => {
                              setEditorMode('edit');
                              setDetailOptionalOpen(true);
                            }}
                          >
                            <FileEdit size={13} aria-hidden="true" />
                            <span>去补充详细内容</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="cz-memo-editor-fields">
                    {/* Required Field 1: 备忘事项 */}
                    <div className="cz-memo-detail-field-block">
                      <div className="cz-memo-detail-field-head">
                        <span className="cz-memo-field-label">
                          <span>备忘事项</span>
                          <em className="cz-memo-required-badge">必填</em>
                        </span>
                        {draft.updatedAt && (
                          <span className="cz-memo-compact-time cz-mono-num">
                            更新于 {formatMemoDateShort(draft.updatedAt)}
                          </span>
                        )}
                      </div>
                      <input
                        ref={titleInputRef}
                        type="text"
                        className="cz-memo-title-input"
                        value={draft.title}
                        readOnly={!canEdit}
                        maxLength={160}
                        placeholder="输入备忘事项…"
                        aria-label="备忘事项"
                        onChange={(e) => {
                          setDraft({ ...draft, title: e.target.value });
                          setDirty(true);
                        }}
                      />
                    </div>

                    {/* Required Field 2: 通知时间 (or 不用通知) */}
                    <div className="cz-memo-detail-remind-card">
                      <div className="cz-memo-field-label-row">
                        <span className="cz-memo-field-label">
                          <Bell size={13} aria-hidden="true" />
                          <span>通知时间</span>
                          {draftReminderPreview ? (
                            <span className={`cz-memo-remind-chip is-${draftReminderPreview.state}`}>
                              <span className="cz-mono-num">
                                {draftReminderPreview.state === 'due'
                                  ? `已到点 · ${draftReminderPreview.text}`
                                  : `待提醒 · ${draftReminderPreview.text}`}
                              </span>
                            </span>
                          ) : !draft.remindEnabled ? (
                            <span className="cz-memo-optional-hint">不用通知</span>
                          ) : (
                            <em className="cz-memo-required-badge">请选择时间</em>
                          )}
                        </span>

                        {canEdit && (
                          <div
                            className="cz-memo-remind-switch"
                            role="group"
                            aria-label="编辑备忘通知方式"
                          >
                            <button
                              type="button"
                              className={`cz-memo-remind-mode-btn${
                                draft.remindEnabled ? ' is-active' : ''
                              }`}
                              aria-pressed={draft.remindEnabled}
                              onClick={() => {
                                setDraft({ ...draft, remindEnabled: true });
                                setDirty(true);
                              }}
                            >
                              <BellRing size={12} aria-hidden="true" />
                              <span>定时提醒</span>
                            </button>
                            <button
                              type="button"
                              className={`cz-memo-remind-mode-btn${
                                !draft.remindEnabled ? ' is-active' : ''
                              }`}
                              aria-pressed={!draft.remindEnabled}
                              onClick={() => {
                                setDraft({ ...draft, remindEnabled: false });
                                setDirty(true);
                              }}
                            >
                              <BellOff size={12} aria-hidden="true" />
                              <span>不用通知</span>
                            </button>
                          </div>
                        )}
                      </div>

                      {draft.remindEnabled ? (
                        <div className="cz-memo-remind-box is-detail">
                          <div className="cz-memo-datetime-row">
                            <Clock size={14} className="cz-memo-datetime-icon" aria-hidden="true" />
                            <input
                              ref={detailRemindInputRef}
                              type="datetime-local"
                              className="cz-memo-datetime-input cz-mono-num"
                              value={draft.remindAtInput}
                              readOnly={!canEdit}
                              disabled={!canEdit}
                              aria-label="编辑通知时间"
                              onChange={(e) => {
                                setDraft({ ...draft, remindAtInput: e.target.value });
                                setDirty(true);
                              }}
                            />
                          </div>

                          {canEdit && (
                            <div className="cz-memo-quick-times" role="group" aria-label="快捷调整通知时间">
                              {quickReminderOptions.map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  className={`cz-memo-quick-time-chip${
                                    draft.remindAtInput === opt.value ? ' is-active' : ''
                                  }`}
                                  onClick={() => {
                                    setDraft({
                                      ...draft,
                                      remindEnabled: true,
                                      remindAtInput: opt.value
                                    });
                                    setDirty(true);
                                  }}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                          )}

                          <div className="cz-memo-remind-caption">
                            <span>
                              {draft.archived
                                ? '当前备忘已归档，恢复后才会按时触发提醒'
                                : '保存后自动同步到工作台通知中心，关掉页面到点照常提醒'}
                            </span>
                            {onOpenNotifications && (
                              <button
                                type="button"
                                className="cz-memo-inline-link"
                                onClick={onOpenNotifications}
                              >
                                <Settings size={11} aria-hidden="true" />
                                <span>通知通道设置</span>
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <p className="cz-memo-remind-off-hint">
                          <BellOff size={13} aria-hidden="true" />
                          <span>当前不发送定时提醒，需要提醒时可随时切回「定时提醒」</span>
                        </p>
                      )}
                    </div>

                    {/* All other non-required fields collapsed by default */}
                    <div className="cz-memo-optional-box">
                      <button
                        type="button"
                        className={`cz-memo-optional-toggle${detailOptionalOpen ? ' is-open' : ''}`}
                        aria-expanded={detailOptionalOpen}
                        aria-controls="cz-memo-detail-optional-fields"
                        onClick={() => setDetailOptionalOpen((prev) => !prev)}
                      >
                        <span className="cz-memo-optional-toggle-left">
                          {detailOptionalOpen ? (
                            <ChevronDown size={14} aria-hidden="true" />
                          ) : (
                            <ChevronRight size={14} aria-hidden="true" />
                          )}
                          <SlidersHorizontal size={13} aria-hidden="true" />
                          <span>更多选填项</span>
                        </span>

                        <span className="cz-memo-optional-summary">
                          {draftHasOptionalValues ? (
                            <span className="cz-memo-optional-pills">
                              <span className="cz-memo-optional-pill">{draftResolvedCategory}</span>
                              {draft.comment.trim() && (
                                <span className="cz-memo-optional-pill">含详细内容</span>
                              )}
                              {draftCustomSource && (
                                <span className="cz-memo-optional-pill">{draftCustomSource}</span>
                              )}
                              {draftParsedTags.slice(0, 2).map((t) => (
                                <span key={t} className="cz-memo-optional-pill">
                                  #{t}
                                </span>
                              ))}
                              {draftParsedTags.length > 2 && (
                                <span className="cz-memo-optional-pill">
                                  +{draftParsedTags.length - 2}
                                </span>
                              )}
                              {draft.subtitle.trim() && (
                                <span
                                  className="cz-memo-optional-pill"
                                  title={draft.subtitle.trim()}
                                >
                                  含摘要
                                </span>
                              )}
                            </span>
                          ) : (
                            <span>分类、详细内容、标签、摘要、来源</span>
                          )}
                        </span>
                      </button>

                      {detailOptionalOpen && (
                        <div
                          id="cz-memo-detail-optional-fields"
                          className="cz-memo-optional-panel"
                        >
                          <div className="cz-memo-optional-stack">
                            <div className="cz-memo-meta-grid">
                              <label className="cz-memo-meta-field">
                                <span>分类</span>
                                <select
                                  value={draft.status}
                                  disabled={!canEdit}
                                  aria-label="选择备忘分类"
                                  onChange={(e) => {
                                    setDraft({ ...draft, status: e.target.value });
                                    setDirty(true);
                                  }}
                                >
                                  {MEMO_PRESET_CATEGORIES.map((cat) => (
                                    <option key={cat} value={cat}>
                                      {cat}
                                    </option>
                                  ))}
                                  <option value={CUSTOM_CATEGORY_VALUE}>自定义分类…</option>
                                </select>
                              </label>

                              {draft.status === CUSTOM_CATEGORY_VALUE ? (
                                <label className="cz-memo-meta-field">
                                  <span>自定义分类名</span>
                                  <input
                                    type="text"
                                    value={draft.customCategory}
                                    readOnly={!canEdit}
                                    maxLength={24}
                                    placeholder="如：理财、家庭、项目"
                                    aria-label="自定义分类名"
                                    onChange={(e) => {
                                      setDraft({ ...draft, customCategory: e.target.value });
                                      setDirty(true);
                                    }}
                                  />
                                </label>
                              ) : (
                                <label className="cz-memo-meta-field">
                                  <span>来源</span>
                                  <input
                                    type="text"
                                    value={draft.source}
                                    readOnly={!canEdit}
                                    maxLength={40}
                                    placeholder="如：手动记录 / 飞书导入"
                                    aria-label="备忘来源"
                                    onChange={(e) => {
                                      setDraft({ ...draft, source: e.target.value });
                                      setDirty(true);
                                    }}
                                  />
                                </label>
                              )}

                              {draft.status === CUSTOM_CATEGORY_VALUE && (
                                <label className="cz-memo-meta-field is-wide">
                                  <span>来源</span>
                                  <input
                                    type="text"
                                    value={draft.source}
                                    readOnly={!canEdit}
                                    maxLength={40}
                                    placeholder="如：手动记录 / 飞书导入"
                                    aria-label="备忘来源"
                                    onChange={(e) => {
                                      setDraft({ ...draft, source: e.target.value });
                                      setDirty(true);
                                    }}
                                  />
                                </label>
                              )}

                              <label className="cz-memo-meta-field is-wide">
                                <span>标签（空格或逗号分隔）</span>
                                <input
                                  type="text"
                                  value={draft.tags}
                                  readOnly={!canEdit}
                                  placeholder="如：重要 跟进 客户"
                                  aria-label="备忘标签"
                                  onChange={(e) => {
                                    setDraft({ ...draft, tags: e.target.value });
                                    setDirty(true);
                                  }}
                                />
                              </label>

                              <label className="cz-memo-meta-field is-wide">
                                <span>一句话摘要（可选）</span>
                                <input
                                  type="text"
                                  value={draft.subtitle}
                                  readOnly={!canEdit}
                                  maxLength={160}
                                  placeholder="一句话摘要或核心背景（可选）"
                                  aria-label="备忘摘要"
                                  onChange={(e) => {
                                    setDraft({ ...draft, subtitle: e.target.value });
                                    setDirty(true);
                                  }}
                                />
                              </label>
                            </div>

                            <label className="cz-memo-meta-field">
                              <span>详细内容（支持 Markdown）</span>
                              <textarea
                                className="cz-memo-body-textarea"
                                value={draft.comment}
                                readOnly={!canEdit}
                                maxLength={8000}
                                rows={6}
                                placeholder="写下详细备忘内容（支持 Markdown 标题、列表、**加粗**、引用与链接）…"
                                aria-label="备忘正文"
                                onChange={(e) => {
                                  setDraft({ ...draft, comment: e.target.value });
                                  setDirty(true);
                                }}
                              />
                            </label>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* When optional inputs are collapsed, still surface existing body content cleanly for instant reading */}
                    {!detailOptionalOpen && draft.comment.trim() && (
                      <div className="cz-memo-collapsed-body-card">
                        <div className="cz-memo-collapsed-body-head">
                          <span>详细内容</span>
                          {canEdit && (
                            <button
                              type="button"
                              className="cz-memo-inline-link"
                              onClick={() => setDetailOptionalOpen(true)}
                            >
                              <FileEdit size={11} aria-hidden="true" />
                              <span>编辑内容</span>
                            </button>
                          )}
                        </div>
                        <div className="cz-memo-body-preview is-compact">
                          {renderMemoMarkdown(draft.comment)}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <footer className="cz-memo-editor-footer">
                  <div className="cz-memo-editor-meta-info cz-mono-num">
                    {draft.comment.length > 0 ? (
                      <span>正文 {draft.comment.length} / 8000 字</span>
                    ) : (
                      <span>分类：{draftResolvedCategory}</span>
                    )}
                    {canEdit && dirty && <span className="cz-memo-shortcut-hint">⌘S 快捷保存</span>}
                  </div>

                  {canEdit && (
                    <div className="cz-memo-editor-save-bar">
                      {dirty && (
                        <>
                          <span className="cz-memo-dirty-dot">未保存更改</span>
                          <button
                            type="button"
                            className="cz-memo-tool-btn"
                            disabled={saving}
                            onClick={handleResetDraft}
                          >
                            <RotateCcw size={12} aria-hidden="true" />
                            <span>还原</span>
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="cz-memo-primary-btn"
                        disabled={saving || !dirty}
                        onClick={() => void handleSaveDraft()}
                      >
                        <Check size={14} aria-hidden="true" />
                        <span>{saving ? '保存中…' : '保存更改'}</span>
                      </button>
                    </div>
                  )}
                </footer>
              </div>
            )}
          </section>
        </div>
      )}

      {isActive &&
        createModalNode &&
        (typeof document !== 'undefined'
          ? createPortal(createModalNode, document.body)
          : createModalNode)}
    </div>
  );
};

export default MemoWorkspace;
