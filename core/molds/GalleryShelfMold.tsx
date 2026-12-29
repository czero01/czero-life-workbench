import React, { useState } from 'react';
import { Columns2, Columns3, Pencil, Plus, Trash2 } from 'lucide-react';
import type { GalleryShelfPayload } from '../schema/molds.js';
import {
  generateSafeId,
  handleEditorKeyDown,
  isSafeHttpUrl,
  parseTagList,
  stopCardEvent,
  type MoldMutationHandler
} from './types.js';

export interface GalleryShelfMoldProps {
  packId?: string;
  cardId?: string;
  data: GalleryShelfPayload;
  compact?: boolean;
  onMutateCard?: MoldMutationHandler;
}

type GalleryItem = GalleryShelfPayload['items'][number];

interface GalleryDraft {
  id: string | null;
  title: string;
  subtitle: string;
  status: string;
  rating: string;
  coverEmoji: string;
  coverUrl: string;
  comment: string;
  tags: string;
}

const EMPTY_DRAFT: GalleryDraft = {
  id: null,
  title: '',
  subtitle: '',
  status: '收藏',
  rating: '',
  coverEmoji: '✨',
  coverUrl: '',
  comment: '',
  tags: ''
};

const FALLBACK_COVERS = [
  'linear-gradient(135deg, color-mix(in srgb, var(--cz-pack-indigo) 26%, var(--cz-bg-surface-muted)), color-mix(in srgb, var(--cz-pack-teal) 18%, var(--cz-bg-surface)))',
  'linear-gradient(135deg, color-mix(in srgb, var(--cz-pack-coral) 24%, var(--cz-bg-surface-muted)), color-mix(in srgb, var(--cz-pack-amber) 18%, var(--cz-bg-surface)))',
  'linear-gradient(135deg, color-mix(in srgb, var(--cz-pack-sage) 26%, var(--cz-bg-surface-muted)), color-mix(in srgb, var(--cz-pack-teal) 18%, var(--cz-bg-surface)))',
  'linear-gradient(135deg, color-mix(in srgb, var(--cz-pack-plum) 26%, var(--cz-bg-surface-muted)), color-mix(in srgb, var(--cz-pack-indigo) 18%, var(--cz-bg-surface)))'
];

export const GalleryShelfMold: React.FC<GalleryShelfMoldProps> = ({
  packId = '',
  cardId = '',
  data,
  compact = false,
  onMutateCard
}) => {
  const canEdit = Boolean(onMutateCard && packId && cardId);
  const allItems = data.items ?? [];
  const items = compact ? allItems.slice(0, 4) : allItems;

  const [draft, setDraft] = useState<GalleryDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const commit = async (nextData: GalleryShelfPayload): Promise<boolean> => {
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

  const openCreateForm = () => {
    setErrorMsg(null);
    setDraft({ ...EMPTY_DRAFT });
  };

  const openEditForm = (item: GalleryItem) => {
    setErrorMsg(null);
    setDraft({
      id: item.id,
      title: item.title,
      subtitle: item.subtitle ?? '',
      status: item.status,
      rating: typeof item.rating === 'number' ? String(item.rating) : '',
      coverEmoji: item.coverEmoji ?? '',
      coverUrl: item.coverUrl ?? '',
      comment: item.comment ?? '',
      tags: (item.tags ?? []).join(' ')
    });
  };

  const handleSaveDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!draft || saving) return;

    const title = draft.title.trim().slice(0, 80);
    const status = draft.status.trim().slice(0, 24) || '收藏';
    if (!title) {
      setErrorMsg('请填写名称');
      return;
    }

    let rating: number | undefined;
    if (draft.rating.trim() !== '') {
      const parsed = Number.parseFloat(draft.rating);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 5) {
        setErrorMsg('评分须在 0 到 5 之间');
        return;
      }
      rating = Number(parsed.toFixed(1));
    }

    let coverUrl: string | undefined;
    if (draft.coverUrl.trim() !== '') {
      if (!isSafeHttpUrl(draft.coverUrl)) {
        setErrorMsg('封面链接需以 http:// 或 https:// 开头');
        return;
      }
      coverUrl = draft.coverUrl.trim();
    }

    const nextItem: GalleryItem = {
      id: draft.id ?? generateSafeId('item'),
      title,
      ...(draft.subtitle.trim() ? { subtitle: draft.subtitle.trim().slice(0, 80) } : {}),
      status,
      ...(typeof rating === 'number' ? { rating } : {}),
      ...(draft.coverEmoji.trim() ? { coverEmoji: draft.coverEmoji.trim().slice(0, 16) } : {}),
      ...(coverUrl ? { coverUrl } : {}),
      ...(draft.comment.trim() ? { comment: draft.comment.trim().slice(0, 200) } : {}),
      tags: parseTagList(draft.tags, 24)
    };

    const nextItems = draft.id
      ? allItems.map((it) => (it.id === draft.id ? { ...nextItem, accentColor: it.accentColor } : it))
      : [...allItems, nextItem];

    const ok = await commit({ ...data, items: nextItems });
    if (ok) setDraft(null);
  };

  const handleDeleteItem = async (id: string) => {
    if (saving) return;
    if (draft?.id === id) setDraft(null);
    await commit({
      ...data,
      items: allItems.filter((it) => it.id !== id)
    });
  };

  const handleToggleColumns = async () => {
    if (saving) return;
    await commit({
      ...data,
      columns: data.columns === 3 ? 2 : 3
    });
  };

  return (
    <div
      className="cz-mold cz-gallery-mold"
      data-mold="gallery-shelf"
      data-columns={data.columns}
    >
      {canEdit && (allItems.length > 0 || draft) && (
        <div className="cz-mold-toolbar" onClick={stopCardEvent}>
          <button
            type="button"
            className="cz-mold-pill-btn is-ghost"
            onClick={() => (draft && !draft.id ? setDraft(null) : openCreateForm())}
          >
            <Plus size={13} />
            <span>添加收藏</span>
          </button>
          <button
            type="button"
            className="cz-mold-pill-btn is-ghost"
            aria-label={data.columns === 3 ? '切换为 2 列展示' : '切换为 3 列展示'}
            disabled={saving}
            onClick={() => void handleToggleColumns()}
          >
            {data.columns === 3 ? <Columns2 size={13} /> : <Columns3 size={13} />}
            <span>{data.columns === 3 ? '切换 2 列' : '切换 3 列'}</span>
          </button>
        </div>
      )}

      {errorMsg && (
        <p className="cz-mold-error" role="alert">
          {errorMsg}
        </p>
      )}

      {draft && canEdit && (
        <form
          className="cz-mold-form"
          onSubmit={handleSaveDraft}
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
        >
          <div className="cz-mold-form-grid">
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`gal-title-${cardId}`}>
                名称 *
              </label>
              <input
                id={`gal-title-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder="书名、影片、豆单或目的地"
                maxLength={80}
                value={draft.title}
                autoFocus
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setDraft(null))}
              />
            </div>

            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`gal-sub-${cardId}`}>
                副标题 / 作者
              </label>
              <input
                id={`gal-sub-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder="可选，如作者或产地"
                maxLength={80}
                value={draft.subtitle}
                onChange={(e) => setDraft({ ...draft, subtitle: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setDraft(null))}
              />
            </div>

            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`gal-status-${cardId}`}>
                状态
              </label>
              <input
                id={`gal-status-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder="如 在读 / 想看 / 已打卡"
                maxLength={24}
                value={draft.status}
                onChange={(e) => setDraft({ ...draft, status: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setDraft(null))}
              />
            </div>

            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`gal-rating-${cardId}`}>
                评分 (0-5)
              </label>
              <input
                id={`gal-rating-${cardId}`}
                type="number"
                className="cz-mold-input cz-mono-num"
                min={0}
                max={5}
                step="0.1"
                placeholder="可选，如 4.8"
                value={draft.rating}
                onChange={(e) => setDraft({ ...draft, rating: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setDraft(null))}
              />
            </div>

            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`gal-emoji-${cardId}`}>
                图标 Emoji
              </label>
              <input
                id={`gal-emoji-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder="如 📘 ☕ 🎬"
                maxLength={16}
                value={draft.coverEmoji}
                onChange={(e) => setDraft({ ...draft, coverEmoji: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setDraft(null))}
              />
            </div>

            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`gal-url-${cardId}`}>
                封面图片 URL
              </label>
              <input
                id={`gal-url-${cardId}`}
                type="url"
                className="cz-mold-input"
                placeholder="https://...（可选）"
                value={draft.coverUrl}
                onChange={(e) => setDraft({ ...draft, coverUrl: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setDraft(null))}
              />
            </div>

            <div className="cz-mold-field is-full">
              <label className="cz-mold-field-label" htmlFor={`gal-tags-${cardId}`}>
                标签
              </label>
              <input
                id={`gal-tags-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder="空格或逗号分隔，如 社科 推荐"
                value={draft.tags}
                onChange={(e) => setDraft({ ...draft, tags: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setDraft(null))}
              />
            </div>

            <div className="cz-mold-field is-full">
              <label className="cz-mold-field-label" htmlFor={`gal-comment-${cardId}`}>
                短评 / 备忘
              </label>
              <input
                id={`gal-comment-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder="写一句感受或收藏理由（可选）"
                maxLength={200}
                value={draft.comment}
                onChange={(e) => setDraft({ ...draft, comment: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, () => setDraft(null))}
              />
            </div>
          </div>
          <div className="cz-mold-form-actions">
            <button
              type="button"
              className="cz-mold-pill-btn"
              onClick={() => setDraft(null)}
            >
              取消
            </button>
            <button
              type="submit"
              className="cz-mold-pill-btn is-primary"
              disabled={saving || !draft.title.trim()}
            >
              {draft.id ? '保存修改' : '添加到橱窗'}
            </button>
          </div>
        </form>
      )}

      {items.length === 0 ? (
        <div className="cz-mold-empty" onClick={stopCardEvent}>
          <p className="cz-mold-empty-text">
            橱窗还是空的，放进第一件你想收藏的书影、好物或灵感吧。
          </p>
          {canEdit && !draft && (
            <div className="cz-mold-empty-actions">
              <button
                type="button"
                className="cz-mold-pill-btn is-primary"
                onClick={openCreateForm}
              >
                <Plus size={13} />
                <span>+ 添加第一条</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <div
          className="cz-gallery-grid"
          style={{
            gridTemplateColumns: `repeat(${data.columns === 3 ? 3 : 2}, minmax(0, 1fr))`
          }}
        >
          {items.map((item, idx) => {
            const coverStyle: React.CSSProperties = item.accentColor
              ? {
                  background: `linear-gradient(135deg, color-mix(in srgb, ${item.accentColor} 34%, var(--cz-bg-surface-muted)), color-mix(in srgb, ${item.accentColor} 14%, var(--cz-bg-surface)))`
                }
              : {
                  background: FALLBACK_COVERS[idx % FALLBACK_COVERS.length]
                };

            return (
              <article key={item.id} className="cz-gallery-item">
                <div className="cz-shelf-stage">
                  <div className="cz-gallery-cover" style={coverStyle}>
                    {item.coverUrl ? (
                      <img
                        src={item.coverUrl}
                        alt={item.title}
                        className="cz-gallery-img"
                        loading="lazy"
                      />
                    ) : (
                      <span className="cz-gallery-emoji" aria-hidden="true">
                        {item.coverEmoji || '✨'}
                      </span>
                    )}
                  </div>
                  <span className="cz-gallery-status">{item.status}</span>
                </div>

                <div className="cz-gallery-body">
                  <div className="cz-gallery-title-row">
                    <strong className="cz-gallery-title">{item.title}</strong>
                    {typeof item.rating === 'number' && (
                      <span className="cz-gallery-rating cz-mono-num">
                        ★ {item.rating.toFixed(1)}
                      </span>
                    )}
                    {canEdit && (
                      <span className="cz-mold-row-actions cz-gallery-item-actions" onClick={stopCardEvent}>
                        <button
                          type="button"
                          className="cz-mold-icon-btn"
                          aria-label={`编辑 ${item.title}`}
                          onClick={() => openEditForm(item)}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          className="cz-mold-icon-btn is-danger"
                          aria-label={`删除 ${item.title}`}
                          disabled={saving}
                          onClick={() => void handleDeleteItem(item.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </span>
                    )}
                  </div>
                  {item.subtitle && (
                    <div className="cz-muted-text cz-gallery-subtitle">{item.subtitle}</div>
                  )}
                  {item.comment && <p className="cz-gallery-comment">{item.comment}</p>}
                  {(item.tags ?? []).length > 0 && (
                    <div className="cz-gallery-tags">
                      {item.tags.slice(0, 3).map((tag) => (
                        <span key={tag} className="cz-gallery-tag">
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
