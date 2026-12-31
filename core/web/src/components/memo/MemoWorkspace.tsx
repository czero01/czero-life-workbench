import {
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eye,
  FileEdit,
  ListChecks,
  NotebookPen,
  Pin,
  PinOff,
  Plus,
  Search,
  Send,
  Sparkles,
  Tag,
  Trash2,
  X
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MEMO_PRESET_CATEGORIES,
  formatMemoDateShort,
  generateSafeId,
  getMemoCategoryTone,
  parseTagList,
  sortMemoItems,
  stripMarkdownPreview,
  type MemoItem,
  type MoldActionContext,
  type MoldMutationHandler
} from '../../../../molds/index.js';
import type { GalleryShelfPayload } from '../../../../schema/molds.js';
import type { ResolvedPlugin } from '../../../../schema/plugin.js';
import type { ResolvedPack } from '../../../../schema/workbench.js';
import { copyTextToClipboard } from '../../hooks/useV2Api.js';
import { triggerJarvis } from '../../utils/jarvisTrigger.js';
import { resolvePluginQuickPrompts } from '../../../../prompts/plugin-ai-prompts.js';
import type { PluginQuickPromptPayload } from '../PluginWorkspaceHost.js';
import {
  MEMO_IMPORT_PLATFORMS,
  MEMO_PROMPT_SCENARIOS,
  buildMemoAgentPrompt,
  type MemoImportPlatformId,
  type MemoPromptScenarioId
} from './memoPrompts.js';
import '../../styles/memo.css';

export interface MemoWorkspaceProps {
  plugin: ResolvedPlugin;
  pack?: ResolvedPack | null;
  variant?: 'cabin' | 'drawer';
  onMutateCard?: MoldMutationHandler;
  onTriggerQuickPrompt?: (payload: PluginQuickPromptPayload) => void;
  actionContext?: MoldActionContext;
}

type CategoryFilter = '__all__' | '__pinned__' | '__archived__' | string;

interface MemoDraft {
  id: string | null;
  title: string;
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

const CUSTOM_CATEGORY_VALUE = '__custom__';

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
  return {
    id: item.id,
    title: item.title,
    subtitle: item.subtitle ?? '',
    status: isPreset ? item.status : CUSTOM_CATEGORY_VALUE,
    customCategory: isPreset ? '' : item.status,
    source: item.source ?? '手动记录',
    tags: (item.tags ?? []).join(' '),
    comment: item.comment ?? '',
    pinned: Boolean(item.pinned),
    archived: Boolean(item.archived),
    createdAt: item.createdAt,
    updatedAt: item.updatedAt
  };
}

function buildEmptyDraft(defaultCategory: string): MemoDraft {
  const isPreset = (MEMO_PRESET_CATEGORIES as readonly string[]).includes(defaultCategory);
  return {
    id: null,
    title: '',
    subtitle: '',
    status: isPreset ? defaultCategory : CUSTOM_CATEGORY_VALUE,
    customCategory: isPreset ? '' : defaultCategory,
    source: '手动记录',
    tags: '',
    comment: '',
    pinned: false,
    archived: false
  };
}

function formatMemoToMarkdown(item: MemoItem): string {
  const lines: string[] = [`# ${item.title}`];
  const meta: string[] = [`分类：${item.status}`];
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
  onMutateCard,
  onTriggerQuickPrompt,
  actionContext
}) => {
  const defaultCategory = readStringSetting(plugin, 'defaultCategory', '日常');
  const showArchivedInSearch = readBooleanSetting(plugin, 'showArchivedInSearch', false);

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
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const [quickTitle, setQuickTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [splitBusy, setSplitBusy] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);

  // Agent one-click copy prompt studio state
  const [promptPanelOpen, setPromptPanelOpen] = useState(false);
  const [promptScenario, setPromptScenario] = useState<MemoPromptScenarioId>('dictate-quick');
  const [importPlatform, setImportPlatform] = useState<MemoImportPlatformId>('feishu');
  const [copiedPromptKey, setCopiedPromptKey] = useState<string | null>(null);
  const [copiedMemoId, setCopiedMemoId] = useState<string | null>(null);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const quickTitleInputRef = useRef<HTMLInputElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  const flashNotice = useCallback((kind: 'ok' | 'error', text: string) => {
    setStatusNotice({ kind, text });
    if (noticeTimerRef.current) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setStatusNotice(null);
      noticeTimerRef.current = null;
    }, 3200);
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
    if (draft && draft.id === null) {
      // User explicitly clicked "+ 新建备忘"
      return;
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

    return sortMemoItems(pool, sortMode);
  }, [
    activeItems,
    allItems,
    archivedItems,
    categoryFilter,
    pinnedItems,
    searchQuery,
    showArchivedInSearch,
    sortMode,
    tagFilter
  ]);

  const persistItems = useCallback(
    async (nextItems: MemoItem[]): Promise<boolean> => {
      if (!onMutateCard) return false;
      setSaving(true);
      try {
        await onMutateCard(packId, cardId, 'replace', {
          ...cardData,
          items: nextItems
        });
        return true;
      } catch (err) {
        flashNotice('error', err instanceof Error ? err.message : '保存失败，请重试');
        return false;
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
    setConfirmDeleteId(null);
    setEditorMode('edit');
  }, []);

  const startCreateMemo = useCallback(() => {
    const initialCat =
      categoryFilter !== '__all__' &&
      categoryFilter !== '__pinned__' &&
      categoryFilter !== '__archived__'
        ? categoryFilter
        : defaultCategory;
    setSelectedId(null);
    setDraft(buildEmptyDraft(initialCat));
    setDirty(true);
    setConfirmDeleteId(null);
    setEditorMode('edit');
    window.setTimeout(() => titleInputRef.current?.focus(), 0);
  }, [categoryFilter, defaultCategory]);

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = quickTitle.trim();
    if (!raw) {
      quickTitleInputRef.current?.focus();
      return;
    }
    if (!canEdit || saving) return;

    const category =
      categoryFilter !== '__all__' &&
      categoryFilter !== '__pinned__' &&
      categoryFilter !== '__archived__'
        ? categoryFilter
        : defaultCategory;
    const nowIso = new Date().toISOString();
    const nextItem: MemoItem = {
      id: generateSafeId('memo'),
      title: raw.slice(0, 160),
      status: category,
      pinned: categoryFilter === '__pinned__',
      archived: false,
      source: '手动记录',
      tags: tagFilter ? [tagFilter] : [],
      createdAt: nowIso,
      updatedAt: nowIso
    };
    const ok = await persistItems([nextItem, ...allItems]);
    if (ok) {
      setQuickTitle('');
      selectMemo(nextItem);
      flashNotice('ok', `已记入「${category}」备忘`);
    }
  };

  const resolveDraftCategory = (d: MemoDraft): string => {
    if (d.status === CUSTOM_CATEGORY_VALUE) {
      return d.customCategory.trim().slice(0, 24) || defaultCategory;
    }
    return d.status.trim().slice(0, 24) || defaultCategory;
  };

  const handleSaveDraft = useCallback(async () => {
    if (!draft || !canEdit || saving) return;
    const title = draft.title.trim().slice(0, 160);
    if (!title) {
      flashNotice('error', '请先填写备忘标题');
      titleInputRef.current?.focus();
      return;
    }

    const nowIso = new Date().toISOString();
    const category = resolveDraftCategory(draft);
    const id = draft.id ?? generateSafeId('memo');
    const existing = draft.id ? allItems.find((it) => it.id === draft.id) : undefined;

    const nextItem: MemoItem = {
      ...(existing ?? {}),
      id,
      title,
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

    if (!draft.subtitle.trim()) delete nextItem.subtitle;
    if (!draft.comment.trim()) delete nextItem.comment;
    if (!draft.source.trim()) delete nextItem.source;

    const nextItems = existing
      ? allItems.map((it) => (it.id === id ? nextItem : it))
      : [nextItem, ...allItems];

    const ok = await persistItems(nextItems);
    if (ok) {
      setSelectedId(id);
      setDraft(itemToDraft(nextItem));
      setDirty(false);
      flashNotice('ok', existing ? '备忘已保存' : '已创建新备忘');
    }
  }, [allItems, canEdit, defaultCategory, draft, flashNotice, persistItems, saving]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && draft && dirty) {
        e.preventDefault();
        void handleSaveDraft();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dirty, draft, handleSaveDraft]);

  const handleTogglePinSelected = async () => {
    if (!draft) return;
    const nextPinned = !draft.pinned;
    if (!draft.id) {
      setDraft({ ...draft, pinned: nextPinned });
      setDirty(true);
      return;
    }
    const nowIso = new Date().toISOString();
    const nextItems = allItems.map((it) =>
      it.id === draft.id ? { ...it, pinned: nextPinned, updatedAt: nowIso } : it
    );
    const ok = await persistItems(nextItems);
    if (ok) {
      setDraft((prev) => (prev ? { ...prev, pinned: nextPinned, updatedAt: nowIso } : prev));
      flashNotice('ok', nextPinned ? '已置顶备忘' : '已取消置顶');
    }
  };

  const handleToggleArchiveSelected = async () => {
    if (!draft || !draft.id) return;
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
    const ok = await persistItems(nextItems);
    if (ok) {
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
      flashNotice('ok', nextArchived ? '已移入归档' : '已恢复到备忘列表');
    }
  };

  const handleDeleteSelected = async (id: string) => {
    if (!canEdit || saving) return;
    const nextItems = allItems.filter((it) => it.id !== id);
    const ok = await persistItems(nextItems);
    if (ok) {
      setConfirmDeleteId(null);
      setDirty(false);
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
    const tempItem: MemoItem = {
      id: draft.id ?? 'memo-draft',
      title: draft.title.trim() || '未命名备忘',
      subtitle: draft.subtitle.trim() || undefined,
      status: resolveDraftCategory(draft),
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

  const activePromptText = useMemo(
    () =>
      buildMemoAgentPrompt(promptScenario, {
        platformId: importPlatform,
        defaultCategory
      }),
    [defaultCategory, importPlatform, promptScenario]
  );

  const activeScenarioMeta = useMemo(
    () =>
      MEMO_PROMPT_SCENARIOS.find((s) => s.id === promptScenario) ?? MEMO_PROMPT_SCENARIOS[0],
    [promptScenario]
  );

  const quickPrompts = useMemo(
    () => resolvePluginQuickPrompts({ plugin, pack }),
    [plugin, pack]
  );

  const dispatchJarvisPrompt = useCallback(
    (payload: { promptId: string; label: string; prompt: string }) => {
      const fullPayload: PluginQuickPromptPayload = {
        packId,
        packName: pack?.customTitle?.trim() || pack?.manifest.name || plugin.manifest.name,
        promptId: payload.promptId,
        label: payload.label,
        prompt: payload.prompt
      };
      if (onTriggerQuickPrompt) {
        onTriggerQuickPrompt(fullPayload);
      } else {
        triggerJarvis({
          ...fullPayload,
          mode: 'prefill',
          source: 'builtin-workspace'
        });
      }
    },
    [onTriggerQuickPrompt, pack?.customTitle, pack?.manifest.name, packId, plugin.manifest.name]
  );

  const handleCopyPrompt = async (
    scenarioId: MemoPromptScenarioId = promptScenario,
    platformId: MemoImportPlatformId = importPlatform
  ) => {
    const text = buildMemoAgentPrompt(scenarioId, {
      platformId,
      defaultCategory
    });
    const key = `${scenarioId}:${platformId}`;
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedPromptKey(key);
      flashNotice('ok', '提示词已复制，粘贴给 AI Agent 后直接口述或粘贴原文即可录入');
      window.setTimeout(() => {
        setCopiedPromptKey((prev) => (prev === key ? null : prev));
      }, 2400);
    } else {
      flashNotice('error', '剪贴板复制失败，请选中下方提示词手动复制');
    }
  };

  const isCurrentPromptCopied = copiedPromptKey === `${promptScenario}:${importPlatform}`;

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
            placeholder="搜索标题、正文、标签或来源…"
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
            title="一键复制当前场景的 AI 写入提示词给外部 Agent"
            onClick={() => void handleCopyPrompt()}
          >
            {isCurrentPromptCopied ? (
              <>
                <Check size={14} aria-hidden="true" />
                <span>已复制写入提示词</span>
              </>
            ) : (
              <>
                <Copy size={14} aria-hidden="true" />
                <span>复制写入提示词</span>
              </>
            )}
          </button>

          <button
            type="button"
            className={`cz-memo-prompt-toggle${promptPanelOpen ? ' is-open' : ''}`}
            aria-expanded={promptPanelOpen}
            onClick={() => setPromptPanelOpen((v) => !v)}
          >
            <Sparkles size={14} aria-hidden="true" />
            <span>AI 快捷录入提示词</span>
            {promptPanelOpen ? (
              <ChevronUp size={13} aria-hidden="true" />
            ) : (
              <ChevronDown size={13} aria-hidden="true" />
            )}
          </button>

          {quickPrompts.length > 0 && (
            <button
              type="button"
              className="cz-memo-icon-btn"
              title={quickPrompts[0].description || quickPrompts[0].prompt}
              onClick={() =>
                dispatchJarvisPrompt({
                  promptId: quickPrompts[0].id,
                  label: quickPrompts[0].label,
                  prompt: quickPrompts[0].prompt
                })
              }
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>问贾维斯</span>
              <ArrowUpRight size={13} aria-hidden="true" />
            </button>
          )}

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
              onClick={startCreateMemo}
            >
              <Plus size={17} strokeWidth={2.5} aria-hidden="true" />
              <span>新建备忘</span>
            </button>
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

      {/* One-Click Copy AI Agent Prompt Studio */}
      {promptPanelOpen && (
        <section
          className="cz-memo-prompt-studio"
          aria-label="AI Agent 快捷录入与多平台导入提示词"
        >
          <div className="cz-memo-prompt-head">
            <div>
              <h3>
                <Sparkles size={15} aria-hidden="true" />
                <span>复制提示词给 AI Agent · 口述或跨平台导入</span>
              </h3>
              <p>
                复制后粘贴到任意已接入工作台 MCP 的 AI（Antigravity、Codex、Claude Code、Cursor 等），口述内容或粘贴飞书、苹果备忘录原文，AI 会按固定格式自动存入并实时刷新。
              </p>
            </div>
            <button
              type="button"
              className="cz-memo-close-x"
              aria-label="收起提示词面板"
              onClick={() => setPromptPanelOpen(false)}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>

          <div className="cz-memo-prompt-tabs" role="tablist" aria-label="提示词场景">
            {MEMO_PROMPT_SCENARIOS.map((sc) => (
              <button
                key={sc.id}
                type="button"
                role="tab"
                aria-selected={promptScenario === sc.id}
                className={`cz-memo-prompt-tab${promptScenario === sc.id ? ' is-active' : ''}`}
                onClick={() => setPromptScenario(sc.id)}
              >
                <span>{sc.shortLabel}</span>
                {sc.badge && <em className="cz-memo-prompt-tab-badge">{sc.badge}</em>}
              </button>
            ))}
          </div>

          <div className="cz-memo-prompt-body">
            <div className="cz-memo-prompt-meta-row">
              <div>
                <strong>{activeScenarioMeta.title}</strong>
                <p>{activeScenarioMeta.summary}</p>
              </div>
              <div style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className={`cz-memo-copy-prompt-btn${isCurrentPromptCopied ? ' is-copied' : ''}`}
                  onClick={() => void handleCopyPrompt()}
                >
                  {isCurrentPromptCopied ? (
                    <>
                      <Check size={14} aria-hidden="true" />
                      <span>已复制提示词</span>
                    </>
                  ) : (
                    <>
                      <Copy size={14} aria-hidden="true" />
                      <span>一键复制提示词</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="cz-memo-icon-btn"
                  onClick={() =>
                    dispatchJarvisPrompt({
                      promptId: `memo-${promptScenario}`,
                      label: activeScenarioMeta.shortLabel,
                      prompt: activePromptText
                    })
                  }
                >
                  <Send size={13} aria-hidden="true" />
                  <span>直接带入贾维斯</span>
                </button>
              </div>
            </div>

            {promptScenario === 'platform-import' && (
              <div className="cz-memo-platform-row" role="group" aria-label="选择要导入的外部平台">
                <span className="cz-memo-platform-label">目标来源：</span>
                {MEMO_IMPORT_PLATFORMS.map((plat) => (
                  <button
                    key={plat.id}
                    type="button"
                    aria-pressed={importPlatform === plat.id}
                    className={`cz-memo-platform-chip${importPlatform === plat.id ? ' is-active' : ''}`}
                    onClick={() => setImportPlatform(plat.id)}
                  >
                    {plat.label}
                  </button>
                ))}
              </div>
            )}

            <pre className="cz-memo-prompt-preview" tabIndex={0}>
              {activePromptText}
            </pre>
          </div>
        </section>
      )}

      {/* Category & Tag Filters */}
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

      {allTags.length > 0 && (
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

      {/* Main Split Workspace */}
      <div className="cz-memo-split">
        {/* Left List Pane */}
        <section className="cz-memo-list-pane" aria-label="备忘列表">
          {canEdit && categoryFilter !== '__archived__' && (
            <form className="cz-memo-inline-add" onSubmit={(e) => void handleQuickAdd(e)}>
              <input
                ref={quickTitleInputRef}
                type="text"
                value={quickTitle}
                onChange={(e) => setQuickTitle(e.target.value)}
                placeholder="快速记一条标题，回车保存…"
                aria-label="工作区快速新建备忘"
                maxLength={160}
                disabled={saving}
              />
              <button
                type="submit"
                disabled={saving}
                aria-label="快速添加"
              >
                <Plus size={15} strokeWidth={2.5} aria-hidden="true" />
                <span>添加</span>
              </button>
            </form>
          )}

          {filteredItems.length === 0 ? (
            <div className="cz-memo-list-empty">
              <NotebookPen size={24} aria-hidden="true" />
              <strong>
                {searchQuery || tagFilter || categoryFilter !== '__all__'
                  ? '没有符合条件的备忘'
                  : '备忘录还是空的'}
              </strong>
              <p>
                {searchQuery || tagFilter || categoryFilter !== '__all__'
                  ? '试试切换分类、清空搜索词，或新建一条备忘。'
                  : '你可以直接点「新建备忘」，或复制 AI 快捷提示词口述/导入飞书等平台记录。'}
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
                <button
                  type="button"
                  className="cz-memo-icon-btn"
                  onClick={() => setPromptPanelOpen(true)}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>打开 AI 提示词</span>
                </button>
              </div>
            </div>
          ) : (
            <ul className="cz-memo-items">
              {filteredItems.map((item) => {
                const isSelected = selectedId === item.id && draft?.id === item.id;
                const preview = item.subtitle?.trim() || stripMarkdownPreview(item.comment, 96);
                const timeText = formatMemoDateShort(item.updatedAt ?? item.createdAt);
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
                        {item.source && (
                          <span className="cz-memo-source-pill">{item.source}</span>
                        )}
                        {timeText && (
                          <span className="cz-memo-item-time cz-mono-num">{timeText}</span>
                        )}
                      </div>
                      <strong className="cz-memo-item-title">{item.title}</strong>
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
            <div className="cz-memo-editor-empty">
              <div className="cz-memo-empty-emblem" aria-hidden="true">
                <NotebookPen size={26} />
              </div>
              <h3>选择一条备忘查看，或开启新记录</h3>
              <p>
                支持 Markdown 正文、分类整理、置顶与一键转入今日待办；也支持一键复制提示词给 AI Agent，口述或导入飞书、苹果备忘录、Flomo 的内容。
              </p>
              <div className="cz-memo-editor-empty-actions">
                {canEdit && (
                  <button
                    type="button"
                    className="cz-memo-primary-btn is-hero"
                    onClick={startCreateMemo}
                  >
                    <Plus size={17} strokeWidth={2.5} aria-hidden="true" />
                    <span>新建第一条备忘</span>
                  </button>
                )}
                <button
                  type="button"
                  className="cz-memo-icon-btn is-tall"
                  onClick={() => {
                    setPromptScenario('dictate-quick');
                    setPromptPanelOpen(true);
                  }}
                >
                  <Sparkles size={15} aria-hidden="true" />
                  <span>复制 AI 口述/导入提示词</span>
                </button>
              </div>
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

                  {canEdit && draft.id && (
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

                  {canEdit && draft.id && (
                    confirmDeleteId === draft.id ? (
                      <span className="cz-memo-confirm-del">
                        <button
                          type="button"
                          className="cz-memo-tool-btn is-danger"
                          disabled={saving}
                          onClick={() => void handleDeleteSelected(draft.id!)}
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
                    )
                  )}
                </div>
              </div>

              <div className="cz-memo-editor-fields">
                <input
                  ref={titleInputRef}
                  type="text"
                  className="cz-memo-title-input"
                  value={draft.title}
                  readOnly={!canEdit}
                  maxLength={160}
                  placeholder="输入备忘标题…"
                  aria-label="备忘标题"
                  onChange={(e) => {
                    setDraft({ ...draft, title: e.target.value });
                    setDirty(true);
                  }}
                />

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

                  {draft.status === CUSTOM_CATEGORY_VALUE && (
                    <label className="cz-memo-meta-field">
                      <span>自定义分类名</span>
                      <input
                        type="text"
                        value={draft.customCategory}
                        readOnly={!canEdit}
                        maxLength={24}
                        placeholder="如：理财、家庭、项目"
                        onChange={(e) => {
                          setDraft({ ...draft, customCategory: e.target.value });
                          setDirty(true);
                        }}
                      />
                    </label>
                  )}

                  <label className="cz-memo-meta-field">
                    <span>来源</span>
                    <input
                      type="text"
                      value={draft.source}
                      readOnly={!canEdit}
                      maxLength={40}
                      placeholder="如：手动记录 / 飞书导入 / 口述录入"
                      onChange={(e) => {
                        setDraft({ ...draft, source: e.target.value });
                        setDirty(true);
                      }}
                    />
                  </label>

                  <label className="cz-memo-meta-field is-wide">
                    <span>标签（空格或逗号分隔）</span>
                    <input
                      type="text"
                      value={draft.tags}
                      readOnly={!canEdit}
                      placeholder="如：重要 跟进 客户"
                      onChange={(e) => {
                        setDraft({ ...draft, tags: e.target.value });
                        setDirty(true);
                      }}
                    />
                  </label>
                </div>

                <input
                  type="text"
                  className="cz-memo-subtitle-input"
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

                {editorMode === 'edit' ? (
                  <textarea
                    className="cz-memo-body-textarea"
                    value={draft.comment}
                    readOnly={!canEdit}
                    maxLength={8000}
                    rows={11}
                    placeholder="写下详细备忘内容（支持 Markdown 标题、列表、**加粗**、引用与链接）…"
                    aria-label="备忘正文"
                    onChange={(e) => {
                      setDraft({ ...draft, comment: e.target.value });
                      setDirty(true);
                    }}
                  />
                ) : (
                  <div className="cz-memo-body-preview" aria-label="备忘正文预览">
                    {draft.comment.trim() ? (
                      renderMemoMarkdown(draft.comment)
                    ) : (
                      <p className="cz-memo-preview-empty">暂无正文内容</p>
                    )}
                  </div>
                )}
              </div>

              <footer className="cz-memo-editor-footer">
                <div className="cz-memo-editor-meta-info cz-mono-num">
                  <span>{draft.comment.length} / 8000 字</span>
                  {draft.updatedAt && (
                    <span>更新于 {formatMemoDateShort(draft.updatedAt)}</span>
                  )}
                </div>

                {canEdit && (
                  <div className="cz-memo-editor-save-bar">
                    {dirty && <span className="cz-memo-dirty-dot">未保存更改</span>}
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
    </div>
  );
};

export default MemoWorkspace;
