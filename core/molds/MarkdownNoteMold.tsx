import React, { useEffect, useRef, useState } from 'react';
import {
  Loader2,
  Pencil,
  Plus,
  Sparkles,
  Trash2
} from 'lucide-react';
import type { MarkdownNotePayload } from '../schema/molds.js';
import { subscribePluginQuickAction } from '../web/src/utils/pluginQuickAction.js';
import { getMarkdownNoteProfile, getMoldSemanticMeta } from './domain-profiles.js';
import {
  buildMoldSurfaceAttributes,
  handleEditorKeyDown,
  parseTagList,
  resolveEffectivePackCategory,
  stopCardEvent,
  toMobileQuickPlaceholder,
  useIsMobileViewport,
  type MoldActionContext,
  type MoldAestheticContext,
  type MoldMutationHandler
} from './types.js';

export interface MarkdownNoteMoldProps {
  packId?: string;
  cardId?: string;
  cardTitle?: string;
  data: MarkdownNotePayload;
  compact?: boolean;
  aestheticContext?: MoldAestheticContext;
  onMutateCard?: MoldMutationHandler;
  actionContext?: MoldActionContext;
}

function renderInlineMarkdown(text: string, keyPrefix: string): React.ReactNode[] {
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${tokenIdx++}`;
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code key={key} className="cz-md-inline-code">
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
            className="cz-md-link"
            onClick={(e) => e.stopPropagation()}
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

function toPlainMarkdownLabel(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

export function removeMarkdownLine(content: string, lineIndex: number): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  if (lineIndex < 0 || lineIndex >= lines.length) return content;
  const nextLines = lines.filter((_, idx) => idx !== lineIndex);
  if (nextLines.every((line) => line.trim().length === 0)) {
    return '';
  }
  return nextLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^(?:[ \t]*\n)+/, '')
    .replace(/(?:\n[ \t]*)+$/, '');
}

interface MarkdownBlockRenderOptions {
  canEdit?: boolean;
  saving?: boolean;
  onDeleteLine?: (lineIndex: number) => void;
}

function renderMarkdownBlocks(
  content: string,
  compact: boolean,
  options?: MarkdownBlockRenderOptions
): React.ReactNode[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let listItems: Array<{ text: string; lineIndex: number }> = [];
  let blockKey = 0;
  const canDelete = Boolean(options?.canEdit && options?.onDeleteLine);
  const saving = Boolean(options?.saving);

  const flushList = () => {
    if (listItems.length === 0) return;
    const key = `list-${blockKey++}`;
    blocks.push(
      <ul key={key} className="cz-md-list">
        {(compact ? listItems.slice(0, 3) : listItems).map((item) => {
          const itemKey = `${key}-${item.lineIndex}`;
          const labelText = toPlainMarkdownLabel(item.text) || '此条记录';
          return (
            <li
              key={itemKey}
              className={`cz-md-list-item${canDelete ? ' is-deletable' : ''}`}
            >
              <span className="cz-md-list-bullet" aria-hidden="true" />
              <span className="cz-md-list-text">
                {renderInlineMarkdown(item.text, itemKey)}
              </span>
              {canDelete && (
                <span
                  className="cz-mold-row-actions cz-md-item-actions"
                  onClick={stopCardEvent}
                  onPointerDown={stopCardEvent}
                >
                  <button
                    type="button"
                    className="cz-mold-icon-btn is-danger"
                    aria-label={`删除 ${labelText}`}
                    title="删除"
                    disabled={saving}
                    onClick={(e) => {
                      e.stopPropagation();
                      options?.onDeleteLine?.(item.lineIndex);
                    }}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    );
    listItems = [];
  };

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const rawLine = lines[lineIndex];
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      listItems.push({
        text: trimmed.replace(/^[-*]\s+/, ''),
        lineIndex
      });
      continue;
    }

    flushList();
    const key = `blk-${blockKey++}`;

    if (trimmed.startsWith('### ')) {
      blocks.push(
        <h4 key={key} className="cz-md-h3">
          {renderInlineMarkdown(trimmed.slice(4), key)}
        </h4>
      );
    } else if (trimmed.startsWith('## ')) {
      blocks.push(
        <h3 key={key} className="cz-md-h2">
          {renderInlineMarkdown(trimmed.slice(3), key)}
        </h3>
      );
    } else if (trimmed.startsWith('# ')) {
      blocks.push(
        <h2 key={key} className="cz-md-h1">
          {renderInlineMarkdown(trimmed.slice(2), key)}
        </h2>
      );
    } else if (trimmed.startsWith('> ')) {
      blocks.push(
        <blockquote key={key} className="cz-md-quote">
          {renderInlineMarkdown(trimmed.slice(2), key)}
        </blockquote>
      );
    } else {
      blocks.push(
        <p key={key} className="cz-md-p">
          {renderInlineMarkdown(trimmed, key)}
        </p>
      );
    }
  }

  flushList();
  return compact ? blocks.slice(0, 4) : blocks;
}

export const MarkdownNoteMold: React.FC<MarkdownNoteMoldProps> = ({
  packId = '',
  cardId = '',
  cardTitle,
  data,
  compact = false,
  aestheticContext,
  onMutateCard,
  actionContext
}) => {
  const canEdit = Boolean(onMutateCard && packId && cardId);
  const effectiveCategory = resolveEffectivePackCategory(aestheticContext, packId);
  const surfaceAttrs = buildMoldSurfaceAttributes(aestheticContext, packId);
  const semanticMeta = getMoldSemanticMeta('markdown-note');
  const profile = getMarkdownNoteProfile(packId, cardId, {
    packCategory: effectiveCategory,
    packName: aestheticContext?.packName,
    cardTitle
  });

  const rawContent = data.content ?? '';
  const trimmed = rawContent.trim();
  const effectiveTitle = (cardTitle ?? data.title ?? '').trim();
  const isTitleOnlyDuplicate =
    Boolean(effectiveTitle) &&
    (trimmed === effectiveTitle || trimmed === `# ${effectiveTitle}`);
  const isEmpty = trimmed.length === 0 || isTitleOnlyDuplicate;
  const displayContent = isEmpty ? '' : rawContent;

  const [quickLine, setQuickLine] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const [draftContent, setDraftContent] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [draftMood, setDraftMood] = useState('');
  const [draftQuote, setDraftQuote] = useState('');
  const [saving, setSaving] = useState(false);
  const [reviewLocalBusy, setReviewLocalBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const quickInputRef = useRef<HTMLInputElement | null>(null);
  const isMobile = useIsMobileViewport();

  const quickActionRef = useRef<(actionId: string) => void>(() => undefined);
  quickActionRef.current = (actionId: string) => {
    if (!canEdit || actionId !== 'markdown:quick-add') return;
    if (quickInputRef.current) {
      quickInputRef.current.focus();
    } else {
      setDraftContent(data.content);
      setDraftTags((data.tags ?? []).join(' '));
      setDraftMood(data.mood ?? '');
      setDraftQuote(data.pinnedQuote ?? '');
      setErrorMsg(null);
      setIsEditing(true);
    }
  };

  useEffect(() => {
    if (compact || !packId) return;
    return subscribePluginQuickAction(packId, (event) => {
      quickActionRef.current(event.actionId);
    });
  }, [compact, packId]);

  const reviewBusy = reviewLocalBusy || Boolean(actionContext?.reviewBusy);
  const suppressReviewBar = Boolean(actionContext?.suppressReviewBar);
  const showWeeklyReviewAction = Boolean(
    profile.enableWeeklyReviewAction &&
      actionContext?.onTriggerWeeklyReview &&
      !suppressReviewBar
  );

  const commit = async (nextData: MarkdownNotePayload): Promise<boolean> => {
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

  const openEditor = () => {
    setDraftContent(displayContent);
    setDraftTags((data.tags ?? []).join(' '));
    setDraftMood(data.mood ?? '');
    setDraftQuote(data.pinnedQuote ?? '');
    setErrorMsg(null);
    setIsEditing(true);
  };

  const handleQuickCapture = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const text = quickLine.trim();
    if (!text) {
      quickInputRef.current?.focus();
      return;
    }
    if (saving) return;

    const bullet = `- ${text}`;
    const nextContent = displayContent ? `${displayContent.trimEnd()}\n${bullet}` : bullet;
    const ok = await commit({
      ...data,
      content: nextContent.slice(0, 16000),
      updatedAt: new Date().toISOString()
    });
    if (ok) setQuickLine('');
  };

  const handleDeleteLine = async (lineIndex: number) => {
    if (saving || !canEdit) return;
    const nextContent = removeMarkdownLine(displayContent, lineIndex);
    if (nextContent === displayContent) return;
    await commit({
      ...data,
      content: nextContent,
      updatedAt: new Date().toISOString()
    });
  };

  const handleSaveFullEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (saving) return;

    const nextPayload: MarkdownNotePayload = {
      ...(data.title ? { title: data.title } : {}),
      content: draftContent.slice(0, 16000),
      tags: parseTagList(draftTags, 30),
      ...(draftMood.trim() ? { mood: draftMood.trim().slice(0, 40) } : {}),
      ...(draftQuote.trim() ? { pinnedQuote: draftQuote.trim().slice(0, 240) } : {}),
      updatedAt: new Date().toISOString()
    };

    const ok = await commit(nextPayload);
    if (ok) setIsEditing(false);
  };

  const handleClearContent = async () => {
    if (saving) return;
    const nextPayload: MarkdownNotePayload = {
      ...(data.title ? { title: data.title } : {}),
      content: '',
      tags: parseTagList(draftTags, 30),
      ...(draftMood.trim() ? { mood: draftMood.trim().slice(0, 40) } : {}),
      ...(draftQuote.trim() ? { pinnedQuote: draftQuote.trim().slice(0, 240) } : {}),
      updatedAt: new Date().toISOString()
    };
    const ok = await commit(nextPayload);
    if (ok) {
      setDraftContent('');
      setIsEditing(false);
    }
  };

  const handleTriggerWeeklyReview = async () => {
    if (!actionContext?.onTriggerWeeklyReview || reviewBusy) return;
    setReviewLocalBusy(true);
    setErrorMsg(null);
    try {
      await actionContext.onTriggerWeeklyReview();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '汇总周复盘草稿失败，请稍后重试');
    } finally {
      setReviewLocalBusy(false);
    }
  };

  const handleApplyStarterTemplate = async () => {
    if (!profile.starterTemplate || saving) return;
    const nextTags =
      data.tags && data.tags.length > 0
        ? data.tags
        : (profile.starterTemplate.defaultTags ?? []);
    await commit({
      ...(data.title ? { title: data.title } : {}),
      content: profile.starterTemplate.content,
      tags: nextTags,
      ...(data.mood ? { mood: data.mood } : {}),
      ...(data.pinnedQuote ? { pinnedQuote: data.pinnedQuote } : {}),
      updatedAt: new Date().toISOString()
    });
  };

  return (
    <div className="cz-mold cz-markdown-mold" data-mold="markdown-note" {...surfaceAttrs}>
      {showWeeklyReviewAction && !isEmpty && !isEditing && (
        <div
          className="cz-md-briefing-bar"
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
        >
          <span className="cz-md-status-chip cz-mono-num">
            <span className="cz-md-status-dot" aria-hidden="true" />
            本地跨板块汇总 · 0 Token
          </span>
          <div className="cz-mold-toolbar-group">
            <button
              type="button"
              className="cz-mold-pill-btn is-primary"
              disabled={reviewBusy}
              onClick={() => void handleTriggerWeeklyReview()}
            >
              {reviewBusy ? (
                <Loader2 size={13} className="cz-spin" />
              ) : (
                <Sparkles size={13} />
              )}
              <span>{reviewBusy ? '汇总中…' : '汇总本周复盘草稿'}</span>
            </button>
          </div>
        </div>
      )}

      {errorMsg && (
        <p className="cz-mold-error" role="alert">
          {errorMsg}
        </p>
      )}

      {isEditing ? (
        <form
          className="cz-mold-form"
          onSubmit={handleSaveFullEdit}
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
        >
          <div className="cz-mold-field">
            <label className="cz-mold-field-label" htmlFor={`md-body-${cardId}`}>
              Markdown 正文
            </label>
            <textarea
              id={`md-body-${cardId}`}
              className="cz-mold-textarea"
              rows={compact ? 5 : 9}
              placeholder="支持 # 标题、- 列表、**加粗**、`代码`…"
              value={draftContent}
              maxLength={16000}
              autoFocus
              onChange={(e) => setDraftContent(e.target.value)}
              onKeyDown={(e) => handleEditorKeyDown(e, () => setIsEditing(false))}
            />
          </div>

          <div className="cz-mold-form-grid">
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`md-tags-${cardId}`}>
                标签
              </label>
              <input
                id={`md-tags-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder="空格或逗号分隔，如 灵感 书单"
                value={draftTags}
                onChange={(e) => setDraftTags(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setIsEditing(false))}
              />
            </div>

            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`md-mood-${cardId}`}>
                心境
              </label>
              <input
                id={`md-mood-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder="如 平静、专注、好奇"
                value={draftMood}
                maxLength={40}
                onChange={(e) => setDraftMood(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setIsEditing(false))}
              />
            </div>

            <div className="cz-mold-field is-full">
              <label className="cz-mold-field-label" htmlFor={`md-quote-${cardId}`}>
                置顶金句
              </label>
              <input
                id={`md-quote-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder="放一句想反复看见的话（可选）"
                value={draftQuote}
                maxLength={240}
                onChange={(e) => setDraftQuote(e.target.value)}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setIsEditing(false))}
              />
            </div>
          </div>

          <div className="cz-mold-form-actions">
            {(displayContent.length > 0 || draftContent.length > 0) && (
              <button
                type="button"
                className="cz-mold-pill-btn is-ghost is-danger is-push-left"
                disabled={saving}
                onClick={() => void handleClearContent()}
              >
                <Trash2 size={13} />
                <span>清空内容</span>
              </button>
            )}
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
      ) : (
        <>
          {(data.mood || (data.tags && data.tags.length > 0)) && (
            <div className="cz-md-meta-row">
              {data.mood && (
                <span className="cz-md-mood">
                  <span className="cz-md-mood-dot" aria-hidden="true" />
                  心境 · {data.mood}
                </span>
              )}
              {(data.tags ?? []).map((tag) => (
                <span key={tag} className="cz-md-tag">
                  #{tag}
                </span>
              ))}
            </div>
          )}

          {data.pinnedQuote && (!compact || isEmpty) && (
            <div className="cz-md-pinned-quote">
              <span className="cz-md-quote-mark" aria-hidden="true">
                “
              </span>
              <span>“{data.pinnedQuote}”</span>
            </div>
          )}

          {isEmpty ? (
            <div
              className={`cz-mold-empty${effectiveCategory === 'custom' ? ' is-custom-empty' : ''}`}
            >
              {effectiveCategory === 'custom' && (
                <div className="cz-mold-empty-kicker">
                  <span className="cz-mold-empty-dot" aria-hidden="true" />
                  <span>{semanticMeta.emptyKicker}</span>
                </div>
              )}
              <p className="cz-mold-empty-text">
                {suppressReviewBar && profile.suppressedEmptyText
                  ? profile.suppressedEmptyText
                  : profile.emptyText}
              </p>
              {(showWeeklyReviewAction || (canEdit && profile.starterTemplate)) && (
                <div className="cz-mold-empty-actions">
                  {showWeeklyReviewAction && (
                    <button
                      type="button"
                      className="cz-mold-pill-btn is-primary"
                      disabled={reviewBusy}
                      onClick={() => void handleTriggerWeeklyReview()}
                    >
                      {reviewBusy ? (
                        <Loader2 size={13} className="cz-spin" />
                      ) : (
                        <Sparkles size={13} />
                      )}
                      <span>{reviewBusy ? '汇总中…' : '汇总本周复盘草稿'}</span>
                    </button>
                  )}
                  {canEdit && profile.starterTemplate && (
                    <button
                      type="button"
                      className="cz-mold-pill-btn is-primary"
                      disabled={saving}
                      onClick={() => void handleApplyStarterTemplate()}
                    >
                      <Sparkles size={13} />
                      <span>{profile.starterTemplate.buttonLabel}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className={`cz-md-content${compact ? ' is-compact' : ''}`}>
              {renderMarkdownBlocks(displayContent, compact, {
                canEdit,
                saving,
                onDeleteLine: (lineIndex) => {
                  void handleDeleteLine(lineIndex);
                }
              })}
            </div>
          )}

          {canEdit && (
            <div
              className="cz-md-quickbar-wrap"
              onClick={stopCardEvent}
              onPointerDown={stopCardEvent}
            >
              <form className="cz-mold-quickbar" onSubmit={handleQuickCapture}>
                <input
                  ref={quickInputRef}
                  type="text"
                  className="cz-mold-quickinput"
                  placeholder={
                    compact || isMobile
                      ? toMobileQuickPlaceholder(profile.quickPlaceholder)
                      : profile.quickPlaceholder
                  }
                  aria-label={profile.quickAriaLabel}
                  value={quickLine}
                  disabled={saving}
                  onChange={(e) => setQuickLine(e.target.value)}
                  onKeyDown={(e) => handleEditorKeyDown(e)}
                />
                <button
                  type="submit"
                  className="cz-mold-quicksubmit"
                  aria-label="保存速记"
                  disabled={saving}
                >
                  <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
                  <span>{compact || isMobile ? '记下' : '记一条灵感'}</span>
                </button>
              </form>
              <button
                type="button"
                className="cz-add-cta is-secondary cz-md-edit-btn"
                aria-label="编辑笔记"
                onClick={openEditor}
              >
                <Pencil size={15} aria-hidden="true" />
                <span>{compact ? '编辑' : '完整编辑'}</span>
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
