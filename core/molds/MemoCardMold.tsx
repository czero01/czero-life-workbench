import React, { useMemo, useRef, useState } from 'react';
import { BellRing, NotebookPen, Pin, Plus, Sparkles } from 'lucide-react';
import type { GalleryShelfPayload } from '../schema/molds.js';
import {
  MEMO_PRESET_CATEGORIES,
  formatMemoDateShort,
  formatMemoReminderLabel,
  getMemoCategoryTone,
  sortMemoItems,
  stripMarkdownPreview,
  type MemoItem
} from './memo-utils.js';
import {
  buildMoldSurfaceAttributes,
  generateSafeId,
  stopCardEvent,
  useIsMobileViewport,
  type MoldAestheticContext,
  type MoldMutationHandler
} from './types.js';
import '../web/src/styles/memo.css';

export interface MemoCardMoldProps {
  packId?: string;
  cardId?: string;
  data: GalleryShelfPayload;
  compact?: boolean;
  aestheticContext?: MoldAestheticContext;
  onMutateCard?: MoldMutationHandler;
}

export const MemoCardMold: React.FC<MemoCardMoldProps> = ({
  packId = 'core-memo',
  cardId = 'memo-list',
  data,
  compact = false,
  aestheticContext,
  onMutateCard
}) => {
  const canEdit = Boolean(onMutateCard && packId && cardId);
  const surfaceAttrs = buildMoldSurfaceAttributes(aestheticContext, packId);

  const [quickText, setQuickText] = useState('');
  const [quickCategory, setQuickCategory] = useState<string>('日常');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const quickInputRef = useRef<HTMLInputElement | null>(null);
  const isMobile = useIsMobileViewport();

  const allItems = data.items ?? [];

  const activeSorted = useMemo(() => {
    const active = allItems.filter((item) => !item.archived);
    return sortMemoItems(active, 'pinned-updated');
  }, [allItems]);

  const pinnedCount = useMemo(
    () => activeSorted.filter((item) => Boolean(item.pinned)).length,
    [activeSorted]
  );

  const visibleItems = compact ? activeSorted.slice(0, 4) : activeSorted;
  const hiddenCount = Math.max(0, activeSorted.length - visibleItems.length);

  const commit = async (nextItems: MemoItem[]): Promise<boolean> => {
    if (!onMutateCard || !packId || !cardId) return false;
    setSaving(true);
    setErrorMsg(null);
    try {
      await onMutateCard(packId, cardId, 'replace', {
        ...data,
        items: nextItems
      });
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存备忘失败，请重试');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const raw = quickText.trim();
    if (!raw) {
      quickInputRef.current?.focus();
      return;
    }
    if (saving || !canEdit) return;

    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const title = (lines[0] ?? raw).slice(0, 160);
    const restComment = lines.length > 1 ? lines.slice(1).join('\n').slice(0, 8000) : undefined;
    const nowIso = new Date().toISOString();

    const nextItem: MemoItem = {
      id: generateSafeId('memo'),
      title,
      status: quickCategory || '日常',
      pinned: false,
      archived: false,
      source: '首页速记',
      ...(restComment ? { comment: restComment } : {}),
      tags: [],
      createdAt: nowIso,
      updatedAt: nowIso
    };

    const ok = await commit([nextItem, ...allItems]);
    if (ok) {
      setQuickText('');
    }
  };

  const handleTogglePin = async (e: React.MouseEvent, item: MemoItem) => {
    stopCardEvent(e);
    if (!canEdit || saving) return;
    const nowIso = new Date().toISOString();
    const nextItems = allItems.map((it) =>
      it.id === item.id ? { ...it, pinned: !it.pinned, updatedAt: nowIso } : it
    );
    await commit(nextItems);
  };

  return (
    <div
      className={`cz-mold cz-memo-card${compact ? ' is-compact' : ''}`}
      data-mold="memo-card"
      {...surfaceAttrs}
    >
      {errorMsg && (
        <p className="cz-mold-error" role="alert">
          {errorMsg}
        </p>
      )}

      {visibleItems.length === 0 ? (
        <div className="cz-memo-card-empty">
          <span className="cz-memo-card-empty-icon" aria-hidden="true">
            <NotebookPen size={18} />
          </span>
          <p className="cz-memo-card-empty-title">还没有备忘记录</p>
          <p className="cz-memo-card-empty-hint">
            在下方随手速记一条，或点开进入完整备忘录复制 AI 提示词快速录入。
          </p>
        </div>
      ) : (
        <ul className="cz-memo-card-list" aria-label="最近备忘">
          {visibleItems.map((item) => {
            const preview = item.subtitle?.trim() || stripMarkdownPreview(item.comment, 76);
            const dateLabel = formatMemoDateShort(item.updatedAt ?? item.createdAt);
            const reminder = formatMemoReminderLabel(item.remindAt);
            const tone = getMemoCategoryTone(item.status);
            return (
              <li
                key={item.id}
                className={`cz-memo-card-row${item.pinned ? ' is-pinned' : ''}`}
              >
                <div className="cz-memo-card-row-top">
                  <span className="cz-memo-cat-badge" data-tone={tone}>
                    {item.status}
                  </span>
                  <span className="cz-memo-card-row-title">{item.title}</span>
                  {reminder ? (
                    <span
                      className={`cz-memo-remind-chip is-${reminder.state}`}
                      title={`提醒时间：${reminder.text}`}
                    >
                      <BellRing size={10} aria-hidden="true" />
                      <span className="cz-mono-num">{reminder.text}</span>
                    </span>
                  ) : (
                    dateLabel && (
                      <span className="cz-memo-card-row-time cz-mono-num">{dateLabel}</span>
                    )
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      className={`cz-memo-card-pin-btn${item.pinned ? ' is-active' : ''}`}
                      aria-label={item.pinned ? `取消置顶 ${item.title}` : `置顶 ${item.title}`}
                      title={item.pinned ? '取消置顶' : '置顶备忘'}
                      disabled={saving}
                      onClick={(e) => void handleTogglePin(e, item)}
                      onPointerDown={stopCardEvent}
                    >
                      <Pin size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>
                {preview && <p className="cz-memo-card-row-preview">{preview}</p>}
              </li>
            );
          })}
        </ul>
      )}

      <div className="cz-memo-card-footer">
        <span className="cz-memo-card-stats">
          {activeSorted.length > 0 ? (
            <>
              共 {activeSorted.length} 条
              {pinnedCount > 0 ? ` · ${pinnedCount} 条置顶` : ''}
              {hiddenCount > 0 ? ` · 还有 ${hiddenCount} 条` : ''}
            </>
          ) : (
            '支持分类整理与置顶检索'
          )}
        </span>
        <span className="cz-memo-card-ai-badge">
          <Sparkles size={11} aria-hidden="true" />
          <span>含 AI 快捷录入提示词</span>
        </span>
      </div>

      {canEdit && (
        <form
          className="cz-memo-card-quick"
          onSubmit={(e) => void handleQuickAdd(e)}
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
        >
          <select
            className="cz-memo-card-cat-select"
            aria-label="备忘分类"
            value={quickCategory}
            disabled={saving}
            onChange={(e) => setQuickCategory(e.target.value)}
          >
            {MEMO_PRESET_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
          <input
            ref={quickInputRef}
            type="text"
            className="cz-memo-card-quick-input"
            aria-label="快速记录备忘"
            placeholder={isMobile ? '记一条备忘…' : '随手记一条备忘，回车保存…'}
            value={quickText}
            maxLength={160}
            disabled={saving}
            onChange={(e) => setQuickText(e.target.value)}
          />
          <button
            type="submit"
            className="cz-memo-card-quick-btn"
            aria-label="保存备忘"
            disabled={saving}
          >
            <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
            <span>速记</span>
          </button>
        </form>
      )}
    </div>
  );
};
