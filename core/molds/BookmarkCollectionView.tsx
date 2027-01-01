import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  Globe,
  Image as ImageIcon,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import {
  isSafeGalleryImageRef,
  type GalleryItemKind,
  type GalleryShelfPayload
} from '../schema/molds.js';
import { subscribePluginQuickAction } from '../web/src/utils/pluginQuickAction.js';
import type { GalleryShelfDomainProfile } from './domain-profiles.js';
import {
  buildMoldSurfaceAttributes,
  generateSafeId,
  getTodayIsoDate,
  getTodayShortDate,
  handleEditorKeyDown,
  isSafeHttpUrl,
  parseTagList,
  stopCardEvent,
  type MoldAestheticContext,
  type MoldMutationHandler
} from './types.js';

export interface BookmarkCollectionViewProps {
  packId: string;
  cardId: string;
  data: GalleryShelfPayload;
  profile: GalleryShelfDomainProfile;
  compact?: boolean;
  aestheticContext?: MoldAestheticContext;
  onMutateCard?: MoldMutationHandler;
}

type GalleryItem = GalleryShelfPayload['items'][number];

interface BookmarkDraft {
  id: string | null;
  kind: GalleryItemKind;
  title: string;
  url: string;
  subtitle: string;
  status: string;
  comment: string;
  tags: string;
  images: string[];
  imageUrlInput: string;
  savedAt?: string;
}

type TypeFilter = 'all' | GalleryItemKind;
type BookmarkViewMode = 'grid' | 'list';

const BOOKMARK_VIEW_MODE_STORAGE_KEY = 'czero.bookmarks.viewMode';

function readStoredBookmarkViewMode(): BookmarkViewMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(BOOKMARK_VIEW_MODE_STORAGE_KEY);
      if (saved === 'list' || saved === 'grid') return saved;
    }
  } catch {
    // Ignore storage access restrictions
  }
  return 'grid';
}

const MAX_IMAGES_PER_ITEM = 9;
const MAX_UPLOAD_CLIENT_BYTES = 8 * 1024 * 1024;

export function resolveBookmarkKind(item: GalleryItem): GalleryItemKind {
  if (item.kind) return item.kind;
  if (item.url) return 'link';
  if (item.coverUrl || (item.images && item.images.length > 0)) return 'image';
  return 'note';
}

export function resolveBookmarkImages(item: GalleryItem): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw?: string) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed) || !isSafeGalleryImageRef(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  push(item.coverUrl);
  for (const img of item.images ?? []) {
    push(img);
  }
  return out.slice(0, MAX_IMAGES_PER_ITEM);
}

export function extractDomainLabel(rawUrl?: string): string {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function normalizeUrlInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/.*)?$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

function deriveFallbackTitle(draft: BookmarkDraft, normalizedUrl?: string): string {
  const trimmedTitle = draft.title.trim();
  if (trimmedTitle) return trimmedTitle.slice(0, 160);
  if (normalizedUrl) {
    const domain = extractDomainLabel(normalizedUrl);
    if (domain) return domain;
  }
  const firstLine = draft.comment
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (firstLine) {
    return firstLine.length > 42 ? `${firstLine.slice(0, 42)}…` : firstLine;
  }
  if (draft.kind === 'image' || draft.images.length > 0) {
    return `图文收藏 · ${getTodayShortDate()}`;
  }
  return `文字摘录 · ${getTodayShortDate()}`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('无法读取图片文件'));
      }
    };
    reader.onerror = () => reject(new Error('读取图片文件失败'));
    reader.readAsDataURL(file);
  });
}

async function uploadCardAssetFile(file: File): Promise<string> {
  if (file.size > MAX_UPLOAD_CLIENT_BYTES) {
    throw new Error('单张图片不能超过 8 MB');
  }
  const dataUrl = await readFileAsDataUrl(file);
  const res = await fetch('/api/card-assets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      filename: file.name || 'clip.png',
      contentBase64: dataUrl
    })
  });
  const body = (await res.json().catch(() => null)) as
    | { ok?: boolean; url?: string; error?: { message?: string } }
    | null;
  if (!res.ok || !body?.url) {
    throw new Error(body?.error?.message || '上传图片失败，请确认图片格式为 PNG/JPG/WebP/GIF');
  }
  return body.url;
}

const KIND_LABELS: Record<GalleryItemKind, string> = {
  link: '网页链接',
  image: '图文',
  note: '文字摘录'
};

export const BookmarkCollectionView: React.FC<BookmarkCollectionViewProps> = ({
  packId,
  cardId,
  data,
  profile,
  compact = false,
  aestheticContext,
  onMutateCard
}) => {
  const canEdit = Boolean(onMutateCard && packId && cardId);
  const surfaceAttrs = buildMoldSurfaceAttributes(aestheticContext, packId);
  const allItems = data.items ?? [];

  const [draft, setDraft] = useState<BookmarkDraft | null>(null);
  const [showOptionalFields, setShowOptionalFields] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [fetchingPreview, setFetchingPreview] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<BookmarkViewMode>(() => readStoredBookmarkViewMode());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [inspectItem, setInspectItem] = useState<{ item: GalleryItem; imageIndex: number } | null>(
    null
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Capture Escape when the detail lightbox is open so DeepCabinDrawer stays open underneath
  useEffect(() => {
    if (!inspectItem) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        setInspectItem(null);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const imgs = resolveBookmarkImages(inspectItem.item);
        if (imgs.length <= 1) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const delta = event.key === 'ArrowRight' ? 1 : -1;
        setInspectItem((prev) =>
          prev
            ? {
                ...prev,
                imageIndex: (prev.imageIndex + delta + imgs.length) % imgs.length
              }
            : null
        );
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [inspectItem]);

  const counts = useMemo(() => {
    let link = 0;
    let image = 0;
    let note = 0;
    for (const item of allItems) {
      const k = resolveBookmarkKind(item);
      if (k === 'link') link += 1;
      else if (k === 'image') image += 1;
      else note += 1;
    }
    return { all: allItems.length, link, image, note };
  }, [allItems]);

  const allTags = useMemo(() => {
    const freq = new Map<string, number>();
    for (const item of allItems) {
      for (const tag of item.tags ?? []) {
        const trimmed = tag.trim();
        if (!trimmed) continue;
        freq.set(trimmed, (freq.get(trimmed) ?? 0) + 1);
      }
    }
    return Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([tag]) => tag)
      .slice(0, 12);
  }, [allItems]);

  useEffect(() => {
    if (activeTag && !allTags.includes(activeTag)) {
      setActiveTag(null);
    }
  }, [activeTag, allTags]);

  const filteredItems = useMemo(() => {
    if (compact) return allItems.slice(0, 4);
    return allItems.filter((item) => {
      if (typeFilter !== 'all' && resolveBookmarkKind(item) !== typeFilter) {
        return false;
      }
      if (activeTag && !(item.tags ?? []).includes(activeTag)) {
        return false;
      }
      return true;
    });
  }, [allItems, compact, typeFilter, activeTag]);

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

  const closeDraft = () => {
    setDraft(null);
    setShowOptionalFields(false);
    setErrorMsg(null);
    setInfoMsg(null);
  };

  const openCreateForm = (kind: GalleryItemKind) => {
    setErrorMsg(null);
    setInfoMsg(null);
    setShowOptionalFields(false);
    setDraft({
      id: null,
      kind,
      title: '',
      url: '',
      subtitle: '',
      status: profile.defaultStatus,
      comment: '',
      tags: '',
      images: [],
      imageUrlInput: ''
    });
  };

  const quickActionRef = useRef<(actionId: string) => void>(() => undefined);
  quickActionRef.current = (actionId: string) => {
    if (!canEdit) return;
    if (actionId === 'bookmark:new-link') openCreateForm('link');
    else if (actionId === 'bookmark:new-note') openCreateForm('note');
    else if (actionId === 'bookmark:new-image') openCreateForm('image');
  };

  useEffect(() => {
    if (compact || !packId) return;
    return subscribePluginQuickAction(packId, (event) => {
      quickActionRef.current(event.actionId);
    });
  }, [compact, packId]);

  const openEditForm = (item: GalleryItem) => {
    setErrorMsg(null);
    setInfoMsg(null);
    setShowOptionalFields(false);
    setInspectItem(null);
    setDraft({
      id: item.id,
      kind: resolveBookmarkKind(item),
      title: item.title,
      url: item.url ?? '',
      subtitle: item.subtitle ?? '',
      status: item.status,
      comment: item.comment ?? '',
      tags: (item.tags ?? []).join(' '),
      images: resolveBookmarkImages(item),
      imageUrlInput: '',
      savedAt: item.savedAt
    });
  };

  const handleFetchLinkPreview = async (rawInput?: string) => {
    if (!draft || fetchingPreview) return;
    const candidate = normalizeUrlInput(rawInput ?? draft.url);
    if (!candidate || !isSafeHttpUrl(candidate)) {
      setErrorMsg('请输入以 http:// 或 https:// 开头的外部链接');
      return;
    }
    setErrorMsg(null);
    setInfoMsg(null);
    setFetchingPreview(true);
    try {
      const res = await fetch('/api/bookmarks/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: candidate })
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        partial?: boolean;
        isImage?: boolean;
        url?: string;
        title?: string;
        description?: string;
        siteName?: string;
        coverUrl?: string;
        warning?: string;
        error?: { message?: string };
      } | null;

      if (!res.ok || !body?.ok) {
        setErrorMsg(body?.error?.message || '无法识别该链接，可手动填写标题和备注');
        return;
      }

      setDraft((prev) => {
        if (!prev) return prev;
        const nextImages = [...prev.images];
        if (body.coverUrl && isSafeGalleryImageRef(body.coverUrl) && !nextImages.includes(body.coverUrl)) {
          nextImages.unshift(body.coverUrl);
        }
        return {
          ...prev,
          kind: body.isImage ? 'image' : prev.kind,
          url: body.url || candidate,
          title: prev.title.trim() ? prev.title : body.title || prev.title,
          subtitle: prev.subtitle.trim() ? prev.subtitle : body.siteName || prev.subtitle,
          comment: prev.comment.trim() ? prev.comment : body.description || prev.comment,
          images: nextImages.slice(0, MAX_IMAGES_PER_ITEM)
        };
      });

      if (body.warning) {
        setInfoMsg(body.warning);
      } else if (body.isImage) {
        setInfoMsg('已识别为图片链接并添加预览');
      } else if (body.title) {
        setInfoMsg(`已自动识别「${body.title}」，可直接存入或展开选填项修改`);
      } else {
        setInfoMsg('已自动填充网页标题与简介');
      }
    } catch {
      setInfoMsg('暂时无法连接目标网页，已保留链接，可手动补充标题。');
    } finally {
      setFetchingPreview(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
    if (files.length === 0 || !draft) return;

    const remaining = MAX_IMAGES_PER_ITEM - draft.images.length;
    if (remaining <= 0) {
      setErrorMsg(`每条收藏最多添加 ${MAX_IMAGES_PER_ITEM} 张图片`);
      return;
    }

    setUploadingImage(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const uploadedUrls: string[] = [];
      for (const file of files.slice(0, remaining)) {
        const assetUrl = await uploadCardAssetFile(file);
        uploadedUrls.push(assetUrl);
      }
      setDraft((prev) => {
        if (!prev) return prev;
        const merged = Array.from(new Set([...prev.images, ...uploadedUrls])).slice(
          0,
          MAX_IMAGES_PER_ITEM
        );
        return {
          ...prev,
          kind: prev.kind === 'note' ? 'image' : prev.kind,
          images: merged
        };
      });
      setInfoMsg(`已添加 ${uploadedUrls.length} 张图片`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '图片上传失败');
    } finally {
      setUploadingImage(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleComposerPaste = (e: React.ClipboardEvent<HTMLFormElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imageFiles: File[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const entry = items[i];
      if (entry.kind === 'file' && entry.type.startsWith('image/')) {
        const file = entry.getAsFile();
        if (file) imageFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      e.preventDefault();
      void handleUploadFiles(imageFiles);
    }
  };

  const handleAddExternalImageUrl = () => {
    if (!draft) return;
    const raw = draft.imageUrlInput.trim();
    if (!raw) return;
    if (!isSafeGalleryImageRef(raw)) {
      setErrorMsg('图片地址需以 http:// 或 https:// 开头');
      return;
    }
    if (draft.images.length >= MAX_IMAGES_PER_ITEM) {
      setErrorMsg(`每条收藏最多添加 ${MAX_IMAGES_PER_ITEM} 张图片`);
      return;
    }
    setErrorMsg(null);
    setDraft({
      ...draft,
      images: Array.from(new Set([...draft.images, raw])).slice(0, MAX_IMAGES_PER_ITEM),
      imageUrlInput: ''
    });
  };

  const handleRemoveDraftImage = (targetUrl: string) => {
    if (!draft) return;
    setDraft({
      ...draft,
      images: draft.images.filter((img) => img !== targetUrl)
    });
  };

  const handleSetDraftCover = (targetUrl: string) => {
    if (!draft) return;
    setDraft({
      ...draft,
      images: [targetUrl, ...draft.images.filter((img) => img !== targetUrl)]
    });
  };

  const handleSaveDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!draft || saving || uploadingImage) return;

    const normalizedUrl = draft.url.trim() ? normalizeUrlInput(draft.url) : '';
    if (draft.kind === 'link') {
      if (!normalizedUrl || !isSafeHttpUrl(normalizedUrl)) {
        setErrorMsg('请填写有效的外部链接（以 http:// 或 https:// 开头）');
        return;
      }
    } else if (normalizedUrl && !isSafeHttpUrl(normalizedUrl)) {
      setErrorMsg('来源链接需以 http:// 或 https:// 开头');
      return;
    }

    // If user typed an image URL in the inline input and forgot to click "+", include it cleanly
    let finalImages = [...draft.images];
    const pendingImg = draft.imageUrlInput.trim();
    if (pendingImg && isSafeGalleryImageRef(pendingImg) && !finalImages.includes(pendingImg)) {
      finalImages = [...finalImages, pendingImg].slice(0, MAX_IMAGES_PER_ITEM);
    }

    if (
      draft.kind === 'image' &&
      finalImages.length === 0 &&
      !draft.title.trim() &&
      !draft.comment.trim()
    ) {
      setErrorMsg('请上传/粘贴图片，或填写标题与配文');
      return;
    }

    if (draft.kind === 'note' && !draft.title.trim() && !draft.comment.trim()) {
      setErrorMsg('请填写标题或摘录内容');
      return;
    }

    const title = deriveFallbackTitle(draft, normalizedUrl || undefined);
    const status = draft.status.trim().slice(0, 24) || profile.defaultStatus;
    const subtitle =
      draft.subtitle.trim().slice(0, 160) ||
      (normalizedUrl ? extractDomainLabel(normalizedUrl) : '');
    const comment = draft.comment.trim().slice(0, 4000);
    const coverUrl = finalImages[0];

    const nextItem: GalleryItem = {
      id: draft.id ?? generateSafeId(draft.kind === 'link' ? 'bm' : 'clip'),
      kind: draft.kind,
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(normalizedUrl ? { url: normalizedUrl } : {}),
      status,
      ...(coverUrl ? { coverUrl } : {}),
      ...(finalImages.length > 0 ? { images: finalImages } : {}),
      ...(comment ? { comment } : {}),
      tags: parseTagList(draft.tags, 24),
      savedAt: draft.savedAt || getTodayIsoDate()
    };

    const nextItems = draft.id
      ? allItems.map((it) => (it.id === draft.id ? nextItem : it))
      : [nextItem, ...allItems];

    const ok = await commit({ ...data, items: nextItems });
    if (ok) {
      closeDraft();
    }
  };

  const handleCycleStatus = async (item: GalleryItem) => {
    if (!canEdit || saving || profile.statusOptions.length === 0) return;
    const currentIdx = profile.statusOptions.indexOf(item.status);
    const nextStatus = profile.statusOptions[(currentIdx + 1) % profile.statusOptions.length];
    const nextItems = allItems.map((it) =>
      it.id === item.id ? { ...it, status: nextStatus } : it
    );
    await commit({ ...data, items: nextItems });
  };

  const handleDeleteItem = async (id: string) => {
    if (saving) return;
    if (draft?.id === id) closeDraft();
    if (inspectItem?.item.id === id) setInspectItem(null);
    await commit({
      ...data,
      items: allItems.filter((it) => it.id !== id)
    });
  };

  const handleChangeViewMode = (nextMode: BookmarkViewMode) => {
    setViewMode(nextMode);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(BOOKMARK_VIEW_MODE_STORAGE_KEY, nextMode);
      }
    } catch {
      // Ignore storage access restrictions
    }
  };

  const handleCopyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  const filledOptionalCount = draft
    ? [
        Boolean(draft.title.trim()),
        Boolean(draft.subtitle.trim()),
        Boolean(draft.tags.trim()),
        Boolean(draft.status.trim() && draft.status.trim() !== profile.defaultStatus),
        draft.kind !== 'note' ? Boolean(draft.comment.trim()) : false,
        draft.kind === 'link'
          ? draft.images.length > 0 || Boolean(draft.imageUrlInput.trim())
          : Boolean(draft.url.trim())
      ].filter(Boolean).length
    : 0;

  const renderComposer = () => {
    if (!draft || !canEdit) return null;
    return (
      <form
        className="cz-mold-form cz-bm-composer"
        onSubmit={handleSaveDraft}
        onPaste={handleComposerPaste}
        onClick={stopCardEvent}
        onPointerDown={stopCardEvent}
      >
        <div className="cz-bm-kind-tabs" role="tablist" aria-label="收藏类型">
          {(
            [
              { id: 'link', label: '外部链接', icon: Link2 },
              { id: 'image', label: '图文收藏', icon: ImageIcon },
              { id: 'note', label: '文字摘录', icon: FileText }
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={draft.kind === id}
              className={`cz-bm-kind-tab${draft.kind === id ? ' is-active' : ''}`}
              onClick={() => {
                setErrorMsg(null);
                setInfoMsg(null);
                setDraft({ ...draft, kind: id });
              }}
            >
              <Icon size={13} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </div>

        <div className="cz-mold-form-grid">
          {draft.kind === 'link' && (
            <div className="cz-mold-field is-full">
              <label className="cz-mold-field-label" htmlFor={`bm-url-${cardId}`}>
                外部链接 URL *
              </label>
              <div className="cz-bm-url-row">
                <input
                  id={`bm-url-${cardId}`}
                  type="url"
                  className="cz-mold-input"
                  placeholder="https://... 粘贴网址可自动识别标题和预览图"
                  value={draft.url}
                  autoFocus
                  onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  onPaste={(e) => {
                    const text = e.clipboardData?.getData('text/plain')?.trim();
                    if (text && /^https?:\/\//i.test(text) && !draft.title.trim()) {
                      window.setTimeout(() => void handleFetchLinkPreview(text), 40);
                    }
                  }}
                  onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
                />
                <button
                  type="button"
                  className="cz-mold-pill-btn cz-bm-fetch-btn"
                  disabled={fetchingPreview || !draft.url.trim()}
                  onClick={() => void handleFetchLinkPreview()}
                >
                  {fetchingPreview ? (
                    <Loader2 size={13} className="cz-spin" aria-hidden="true" />
                  ) : (
                    <Sparkles size={13} aria-hidden="true" />
                  )}
                  <span>{fetchingPreview ? '识别中…' : '识别网页'}</span>
                </button>
              </div>
              {infoMsg && <p className="cz-bm-info-hint">{infoMsg}</p>}
            </div>
          )}

          {draft.kind === 'image' && (
            <div className="cz-mold-field is-full">
              <label className="cz-mold-field-label">
                图片 *（点击上传、拖拽或直接 Ctrl/Cmd+V 粘贴截图）
              </label>
              <div
                className={`cz-bm-dropzone${dragOver ? ' is-drag-over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  if (e.dataTransfer.files?.length) {
                    void handleUploadFiles(e.dataTransfer.files);
                  }
                }}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  multiple
                  className="cz-sr-only"
                  aria-label="选择收藏图片"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void handleUploadFiles(e.target.files);
                    }
                  }}
                />
                <button
                  type="button"
                  className="cz-add-cta is-secondary is-compact"
                  disabled={uploadingImage || draft.images.length >= MAX_IMAGES_PER_ITEM}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {uploadingImage ? (
                    <Loader2 size={14} className="cz-spin" aria-hidden="true" />
                  ) : (
                    <Upload size={14} aria-hidden="true" />
                  )}
                  <span>{uploadingImage ? '上传中…' : '上传本地图片'}</span>
                </button>
                <span className="cz-bm-dropzone-hint">
                  支持 PNG / JPG / WebP / GIF（≤8MB），也可直接 Cmd+V 粘贴截图
                </span>
              </div>

              <div className="cz-bm-url-row cz-bm-img-url-row">
                <input
                  type="url"
                  className="cz-mold-input"
                  aria-label="外部图片链接"
                  placeholder="或粘贴外部图片地址 https://...（可选）"
                  value={draft.imageUrlInput}
                  autoFocus
                  onChange={(e) => setDraft({ ...draft, imageUrlInput: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddExternalImageUrl();
                    } else {
                      handleEditorKeyDown(e, closeDraft);
                    }
                  }}
                />
                <button
                  type="button"
                  className="cz-mold-pill-btn is-ghost"
                  disabled={!draft.imageUrlInput.trim()}
                  onClick={handleAddExternalImageUrl}
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>添加图片</span>
                </button>
              </div>

              {draft.images.length > 0 && (
                <div className="cz-bm-thumb-strip" aria-label="已选图片预览">
                  {draft.images.map((imgUrl, idx) => (
                    <div key={imgUrl} className="cz-bm-thumb-item">
                      <img src={imgUrl} alt={`已选图片 ${idx + 1}`} />
                      {idx === 0 ? (
                        <span className="cz-bm-thumb-badge">封面</span>
                      ) : (
                        <button
                          type="button"
                          className="cz-bm-thumb-cover-btn"
                          title="设为封面"
                          onClick={() => handleSetDraftCover(imgUrl)}
                        >
                          设封面
                        </button>
                      )}
                      <button
                        type="button"
                        className="cz-bm-thumb-remove"
                        aria-label="移除这张图片"
                        onClick={() => handleRemoveDraftImage(imgUrl)}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {infoMsg && <p className="cz-bm-info-hint">{infoMsg}</p>}
            </div>
          )}

          {draft.kind === 'note' && (
            <div className="cz-mold-field is-full">
              <label className="cz-mold-field-label" htmlFor={`bm-comment-${cardId}`}>
                摘录 / 文字内容 *
              </label>
              <textarea
                id={`bm-comment-${cardId}`}
                className="cz-mold-textarea"
                rows={compact ? 3 : 4}
                maxLength={4000}
                autoFocus
                placeholder="粘贴或写下想长期留存的文字、书摘、灵感片段…"
                value={draft.comment}
                onChange={(e) => setDraft({ ...draft, comment: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
              />
              {infoMsg && <p className="cz-bm-info-hint">{infoMsg}</p>}
            </div>
          )}
        </div>

        {showOptionalFields && (
          <div
            id={`bm-optional-${cardId}`}
            className="cz-mold-form-grid cz-bm-optional-fields"
          >
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`bm-title-${cardId}`}>
                标题
              </label>
              <input
                id={`bm-title-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder={profile.titlePlaceholder}
                maxLength={160}
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
              />
            </div>

            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`bm-sub-${cardId}`}>
                {profile.subtitleLabel}
              </label>
              <input
                id={`bm-sub-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder={profile.subtitlePlaceholder}
                maxLength={160}
                value={draft.subtitle}
                onChange={(e) => setDraft({ ...draft, subtitle: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
              />
            </div>

            {draft.kind !== 'note' && (
              <div className="cz-mold-field is-full">
                <label className="cz-mold-field-label" htmlFor={`bm-comment-${cardId}`}>
                  {draft.kind === 'link' ? '简介 / 收藏理由' : '配文 / 灵感笔记'}
                </label>
                <textarea
                  id={`bm-comment-${cardId}`}
                  className="cz-mold-textarea"
                  rows={draft.kind === 'link' ? 2 : 4}
                  maxLength={4000}
                  placeholder={
                    draft.kind === 'link'
                      ? '记一句核心价值或为什么收藏这个网页（可选）'
                      : '写下这段图片对应的文字说明、摘录或参考要点…'
                  }
                  value={draft.comment}
                  onChange={(e) => setDraft({ ...draft, comment: e.target.value })}
                  onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
                />
              </div>
            )}

            {draft.kind === 'link' && (
              <div className="cz-mold-field is-full">
                <label className="cz-mold-field-label">
                  封面图（可选，自动识别或上传/粘贴截图）
                </label>
                <div className="cz-bm-url-row">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    multiple
                    className="cz-sr-only"
                    aria-label="选择收藏图片"
                    onChange={(e) => {
                      if (e.target.files?.length) {
                        void handleUploadFiles(e.target.files);
                      }
                    }}
                  />
                  <input
                    type="url"
                    className="cz-mold-input"
                    aria-label="外部图片链接"
                    placeholder="https://... 或点右侧上传 / 直接 Cmd+V 粘贴截图"
                    value={draft.imageUrlInput}
                    onChange={(e) => setDraft({ ...draft, imageUrlInput: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddExternalImageUrl();
                      } else {
                        handleEditorKeyDown(e, closeDraft);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="cz-mold-pill-btn is-ghost"
                    disabled={uploadingImage || draft.images.length >= MAX_IMAGES_PER_ITEM}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    {uploadingImage ? (
                      <Loader2 size={13} className="cz-spin" aria-hidden="true" />
                    ) : (
                      <Upload size={13} aria-hidden="true" />
                    )}
                    <span>{uploadingImage ? '上传中…' : '上传图片'}</span>
                  </button>
                  {draft.imageUrlInput.trim() && (
                    <button
                      type="button"
                      className="cz-mold-pill-btn is-ghost"
                      onClick={handleAddExternalImageUrl}
                    >
                      <Plus size={13} aria-hidden="true" />
                      <span>添加</span>
                    </button>
                  )}
                </div>
                {draft.images.length > 0 && (
                  <div className="cz-bm-thumb-strip" aria-label="已选图片预览">
                    {draft.images.map((imgUrl, idx) => (
                      <div key={imgUrl} className="cz-bm-thumb-item">
                        <img src={imgUrl} alt={`已选图片 ${idx + 1}`} />
                        {idx === 0 ? (
                          <span className="cz-bm-thumb-badge">封面</span>
                        ) : (
                          <button
                            type="button"
                            className="cz-bm-thumb-cover-btn"
                            title="设为封面"
                            onClick={() => handleSetDraftCover(imgUrl)}
                          >
                            设封面
                          </button>
                        )}
                        <button
                          type="button"
                          className="cz-bm-thumb-remove"
                          aria-label="移除这张图片"
                          onClick={() => handleRemoveDraftImage(imgUrl)}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {draft.kind !== 'link' && (
              <div className="cz-mold-field is-full">
                <label className="cz-mold-field-label" htmlFor={`bm-source-url-${cardId}`}>
                  来源链接（可选）
                </label>
                <input
                  id={`bm-source-url-${cardId}`}
                  type="url"
                  className="cz-mold-input"
                  placeholder="https://...（可选，记录原网页出处）"
                  value={draft.url}
                  onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
                />
              </div>
            )}

            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`bm-tags-${cardId}`}>
                标签
              </label>
              <input
                id={`bm-tags-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder={profile.tagsPlaceholder}
                value={draft.tags}
                onChange={(e) => setDraft({ ...draft, tags: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
              />
            </div>

            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`bm-status-${cardId}`}>
                分组 / 状态
              </label>
              <input
                id={`bm-status-${cardId}`}
                type="text"
                className="cz-mold-input"
                maxLength={24}
                value={draft.status}
                onChange={(e) => setDraft({ ...draft, status: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
              />
            </div>

            <div className="cz-mold-field is-full">
              <div className="cz-mold-chip-row" role="group" aria-label="快捷分类选择">
                {profile.statusOptions.map((st) => (
                  <button
                    key={st}
                    type="button"
                    className={`cz-mold-chip${draft.status === st ? ' is-active' : ''}`}
                    onClick={() => setDraft({ ...draft, status: st })}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="cz-mold-form-actions">
          <button
            type="button"
            className={`cz-mold-pill-btn is-ghost cz-bm-optional-toggle is-push-left${showOptionalFields ? ' is-active' : ''}`}
            aria-expanded={showOptionalFields}
            aria-controls={`bm-optional-${cardId}`}
            onClick={() => setShowOptionalFields((prev) => !prev)}
          >
            {showOptionalFields ? (
              <ChevronUp size={13} aria-hidden="true" />
            ) : (
              <ChevronDown size={13} aria-hidden="true" />
            )}
            <span>{showOptionalFields ? '收起选填项' : '展开选填项'}</span>
            {!showOptionalFields && filledOptionalCount > 0 && (
              <span className="cz-bm-optional-badge cz-mono-num">
                已填 {filledOptionalCount} 项
              </span>
            )}
          </button>
          <button
            type="button"
            className="cz-mold-pill-btn"
            onClick={closeDraft}
          >
            取消
          </button>
          <button
            type="submit"
            className="cz-add-cta is-compact"
            disabled={saving || uploadingImage}
          >
            <Plus size={15} strokeWidth={2.4} aria-hidden="true" />
            <span>{draft.id ? '保存修改' : '存入收藏夹'}</span>
          </button>
        </div>
      </form>
    );
  };

  // Compact Bento Home View
  if (compact) {
    return (
      <div
        className="cz-mold cz-gallery-mold cz-bm-mold is-compact"
        data-mold="gallery-shelf"
        data-gallery-mode="bookmarks"
        {...surfaceAttrs}
      >
        {errorMsg && (
          <p className="cz-mold-error" role="alert">
            {errorMsg}
          </p>
        )}

        {draft && canEdit ? (
          renderComposer()
        ) : (
          <>
            {allItems.length === 0 ? (
              <div className="cz-mold-empty" onClick={stopCardEvent}>
                <p className="cz-mold-empty-text">{profile.emptyText}</p>
              </div>
            ) : (
              <div className="cz-bm-compact-list">
                {filteredItems.map((item) => {
                  const kind = resolveBookmarkKind(item);
                  const imgs = resolveBookmarkImages(item);
                  const domain = extractDomainLabel(item.url);
                  const metaText =
                    kind === 'link'
                      ? domain || item.subtitle || item.status
                      : kind === 'image'
                        ? item.comment || item.subtitle || (imgs.length > 1 ? `图文 · ${imgs.length} 张` : '图文收藏')
                        : item.comment || item.subtitle || item.status;

                  return (
                    <div key={item.id} className="cz-bm-compact-row" data-bm-kind={kind}>
                      <div className="cz-bm-compact-thumb" aria-hidden="true">
                        {imgs[0] ? (
                          <img src={imgs[0]} alt="" loading="lazy" />
                        ) : kind === 'link' ? (
                          <Globe size={16} />
                        ) : kind === 'image' ? (
                          <ImageIcon size={16} />
                        ) : (
                          <FileText size={16} />
                        )}
                      </div>
                      <div className="cz-bm-compact-body">
                        <div className="cz-bm-compact-title">{item.title}</div>
                        <div className="cz-bm-compact-meta">
                          <span>{metaText}</span>
                        </div>
                      </div>
                      {item.url && isSafeHttpUrl(item.url) && (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="cz-bm-compact-link"
                          aria-label={`打开外部链接：${item.title}`}
                          title={`打开 ${domain || item.url}`}
                          onClick={stopCardEvent}
                        >
                          <ExternalLink size={14} />
                        </a>
                      )}
                    </div>
                  );
                })}
                {allItems.length > 4 && (
                  <div className="cz-bm-compact-more">共 {allItems.length} 条收藏 · 点击展开全部</div>
                )}
              </div>
            )}

            {canEdit && (
              <div
                className="cz-bm-compact-addbar"
                onClick={stopCardEvent}
                onPointerDown={stopCardEvent}
              >
                <button
                  type="button"
                  className="cz-add-cta is-compact is-primary-compact"
                  onClick={() => openCreateForm('link')}
                >
                  <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
                  <span>收藏链接</span>
                </button>
                <button
                  type="button"
                  className="cz-add-cta is-secondary is-compact"
                  aria-label="收藏图文"
                  title="收藏图文"
                  onClick={() => openCreateForm('image')}
                >
                  <ImageIcon size={15} aria-hidden="true" />
                  <span>图文</span>
                </button>
                <button
                  type="button"
                  className="cz-add-cta is-secondary is-compact"
                  aria-label="文字摘录"
                  title="文字摘录"
                  onClick={() => openCreateForm('note')}
                >
                  <FileText size={15} aria-hidden="true" />
                  <span>摘录</span>
                </button>
              </div>
            )}
          </>
        )}
      </div>
    );
  }

  // Full Cabin Bookmark & Visual-Clip View
  const inspectImages = inspectItem ? resolveBookmarkImages(inspectItem.item) : [];

  return (
    <div
      className="cz-mold cz-gallery-mold cz-bm-mold"
      data-mold="gallery-shelf"
      data-gallery-mode="bookmarks"
      data-view-mode={viewMode}
      {...surfaceAttrs}
    >
      {allItems.length > 0 && !draft && (
        <div className="cz-bm-toolbar" onClick={stopCardEvent} onPointerDown={stopCardEvent}>
          {canEdit ? (
            <div className="cz-bm-toolbar-actions">
              <button
                type="button"
                className="cz-add-cta is-compact"
                onClick={() => openCreateForm('link')}
              >
                <Link2 size={15} strokeWidth={2.3} aria-hidden="true" />
                <span>收藏链接</span>
              </button>
              <button
                type="button"
                className="cz-add-cta is-secondary is-compact"
                onClick={() => openCreateForm('image')}
              >
                <ImageIcon size={15} strokeWidth={2.2} aria-hidden="true" />
                <span>收藏图文</span>
              </button>
              <button
                type="button"
                className="cz-add-cta is-secondary is-compact"
                onClick={() => openCreateForm('note')}
              >
                <FileText size={15} strokeWidth={2.2} aria-hidden="true" />
                <span>文字摘录</span>
              </button>
            </div>
          ) : (
            <div />
          )}

          <div className="cz-bm-view-toggle" role="group" aria-label="收藏夹视图切换">
            <button
              type="button"
              className={`cz-bm-view-btn${viewMode === 'grid' ? ' is-active' : ''}`}
              aria-pressed={viewMode === 'grid'}
              aria-label="卡片网格视图"
              title="紧凑卡片视图"
              onClick={() => handleChangeViewMode('grid')}
            >
              <LayoutGrid size={14} aria-hidden="true" />
              <span>卡片</span>
            </button>
            <button
              type="button"
              className={`cz-bm-view-btn${viewMode === 'list' ? ' is-active' : ''}`}
              aria-pressed={viewMode === 'list'}
              aria-label="紧凑列表视图"
              title="紧凑列表视图"
              onClick={() => handleChangeViewMode('list')}
            >
              <List size={14} aria-hidden="true" />
              <span>列表</span>
            </button>
          </div>
        </div>
      )}

      {errorMsg && (
        <p className="cz-mold-error" role="alert">
          {errorMsg}
        </p>
      )}

      {renderComposer()}

      {allItems.length > 0 && (
        <div className="cz-bm-filters" onClick={stopCardEvent}>
          <div className="cz-bm-filter-pills" role="tablist" aria-label="按收藏类型筛选">
            {(
              [
                { id: 'all', label: '全部', count: counts.all },
                { id: 'link', label: '网页链接', count: counts.link },
                { id: 'image', label: '图文', count: counts.image },
                { id: 'note', label: '文字摘录', count: counts.note }
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={typeFilter === tab.id}
                className={`cz-bm-filter-pill${typeFilter === tab.id ? ' is-active' : ''}`}
                onClick={() => setTypeFilter(tab.id)}
              >
                <span>{tab.label}</span>
                <span className="cz-bm-filter-count cz-mono-num">{tab.count}</span>
              </button>
            ))}
          </div>

          {allTags.length > 0 && (
            <div className="cz-bm-tag-filter-row" aria-label="按标签筛选">
              {activeTag && (
                <button
                  type="button"
                  className="cz-bm-tag-filter is-reset"
                  onClick={() => setActiveTag(null)}
                >
                  全部标签
                </button>
              )}
              {allTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className={`cz-bm-tag-filter${activeTag === tag ? ' is-active' : ''}`}
                  onClick={() => setActiveTag(activeTag === tag ? null : tag)}
                >
                  #{tag}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {allItems.length === 0 ? (
        <div className="cz-mold-empty cz-bm-empty" onClick={stopCardEvent}>
          <p className="cz-mold-empty-text">{profile.emptyText}</p>
          {canEdit && !draft && (
            <div className="cz-mold-empty-actions">
              <button
                type="button"
                className="cz-add-cta is-lg"
                onClick={() => openCreateForm('link')}
              >
                <Link2 size={16} strokeWidth={2.3} aria-hidden="true" />
                <span>收藏第一个网页链接</span>
              </button>
              <button
                type="button"
                className="cz-add-cta is-secondary is-lg"
                onClick={() => openCreateForm('image')}
              >
                <ImageIcon size={16} strokeWidth={2.2} aria-hidden="true" />
                <span>收藏图文</span>
              </button>
              <button
                type="button"
                className="cz-add-cta is-secondary is-lg"
                onClick={() => openCreateForm('note')}
              >
                <FileText size={16} strokeWidth={2.2} aria-hidden="true" />
                <span>记一段摘录</span>
              </button>
            </div>
          )}
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="cz-mold-empty" onClick={stopCardEvent}>
          <p className="cz-mold-empty-text">当前筛选条件下暂无收藏。</p>
          <div className="cz-mold-empty-actions">
            <button
              type="button"
              className="cz-mold-pill-btn"
              onClick={() => {
                setTypeFilter('all');
                setActiveTag(null);
              }}
            >
              查看全部收藏
            </button>
          </div>
        </div>
      ) : viewMode === 'list' ? (
        <div className="cz-bm-list" role="list">
          {filteredItems.map((item) => {
            const kind = resolveBookmarkKind(item);
            const imgs = resolveBookmarkImages(item);
            const domain = extractDomainLabel(item.url);
            const hasSafeLink = Boolean(item.url && isSafeHttpUrl(item.url));
            const isCopied = copiedId === item.id;
            const summaryText =
              item.comment ||
              (item.subtitle && item.subtitle !== domain && item.subtitle !== item.title
                ? item.subtitle
                : '');

            return (
              <article
                key={item.id}
                role="listitem"
                className={`cz-bm-row is-kind-${kind}`}
                data-bm-kind={kind}
              >
                <button
                  type="button"
                  className={`cz-bm-row-thumb${imgs.length > 0 ? ' has-img' : ''}`}
                  aria-label={`查看大图与详情：${item.title}`}
                  onClick={() => setInspectItem({ item, imageIndex: 0 })}
                >
                  {imgs.length > 0 ? (
                    <>
                      <img src={imgs[0]} alt={item.title} loading="lazy" />
                      {imgs.length > 1 && (
                        <span className="cz-bm-row-thumb-count cz-mono-num">{imgs.length}</span>
                      )}
                    </>
                  ) : kind === 'link' ? (
                    <Globe size={15} aria-hidden="true" />
                  ) : kind === 'image' ? (
                    <ImageIcon size={15} aria-hidden="true" />
                  ) : (
                    <FileText size={15} aria-hidden="true" />
                  )}
                </button>

                <div className="cz-bm-row-main">
                  <div className="cz-bm-row-headline">
                    {hasSafeLink && item.url ? (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="cz-bm-row-title-link"
                        onClick={stopCardEvent}
                      >
                        <span>{item.title}</span>
                        <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        className="cz-bm-row-title-btn"
                        onClick={() => setInspectItem({ item, imageIndex: 0 })}
                      >
                        {item.title}
                      </button>
                    )}

                    {domain && domain !== item.title && (
                      <span className="cz-bm-row-domain">{domain}</span>
                    )}

                    {canEdit ? (
                      <button
                        type="button"
                        className="cz-gallery-status is-clickable cz-bm-status-chip"
                        aria-label={`切换 ${item.title} 分类（当前：${item.status}）`}
                        title="点按切换分类"
                        disabled={saving}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCycleStatus(item);
                        }}
                      >
                        {item.status}
                      </button>
                    ) : (
                      <span className="cz-gallery-status cz-bm-status-chip">{item.status}</span>
                    )}

                    {(item.tags ?? []).slice(0, 3).map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        className={`cz-bm-tag${activeTag === tag ? ' is-active' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setActiveTag(activeTag === tag ? null : tag);
                        }}
                      >
                        #{tag}
                      </button>
                    ))}
                  </div>

                  {summaryText && (
                    <p
                      className="cz-bm-row-summary"
                      onClick={() => setInspectItem({ item, imageIndex: 0 })}
                    >
                      {summaryText}
                    </p>
                  )}
                </div>

                <div className="cz-bm-row-actions" onClick={stopCardEvent}>
                  {hasSafeLink && item.url && (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="cz-bm-action-link"
                      title={`打开 ${domain || item.url}`}
                    >
                      <ExternalLink size={11} aria-hidden="true" />
                      <span>打开</span>
                    </a>
                  )}
                  {hasSafeLink && item.url ? (
                    <button
                      type="button"
                      className="cz-mold-icon-btn"
                      aria-label={isCopied ? '已复制链接' : `复制链接：${item.title}`}
                      title={isCopied ? '已复制' : '复制链接'}
                      onClick={() => void handleCopyText(item.id, item.url!)}
                    >
                      {isCopied ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  ) : item.comment ? (
                    <button
                      type="button"
                      className="cz-mold-icon-btn"
                      aria-label={isCopied ? '已复制文字' : `复制文字：${item.title}`}
                      title={isCopied ? '已复制' : '复制文字'}
                      onClick={() => void handleCopyText(item.id, item.comment!)}
                    >
                      {isCopied ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="cz-mold-icon-btn"
                    aria-label={`查看详情：${item.title}`}
                    title="查看完整内容"
                    onClick={() => setInspectItem({ item, imageIndex: 0 })}
                  >
                    <Eye size={12} />
                  </button>
                  {canEdit && (
                    <>
                      <button
                        type="button"
                        className="cz-mold-icon-btn"
                        aria-label={`编辑 ${item.title}`}
                        title="编辑"
                        onClick={() => openEditForm(item)}
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        className="cz-mold-icon-btn is-danger"
                        aria-label={`删除 ${item.title}`}
                        title="删除"
                        disabled={saving}
                        onClick={() => void handleDeleteItem(item.id)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="cz-bm-grid">
          {filteredItems.map((item) => {
            const kind = resolveBookmarkKind(item);
            const imgs = resolveBookmarkImages(item);
            const domain = extractDomainLabel(item.url);
            const hasSafeLink = Boolean(item.url && isSafeHttpUrl(item.url));
            const isCopied = copiedId === item.id;

            return (
              <article
                key={item.id}
                className={`cz-bm-card is-kind-${kind}`}
                data-bm-kind={kind}
              >
                {imgs.length > 0 ? (
                  <button
                    type="button"
                    className="cz-bm-media-btn"
                    aria-label={`查看大图与详情：${item.title}`}
                    onClick={() => setInspectItem({ item, imageIndex: 0 })}
                  >
                    <img
                      src={imgs[0]}
                      alt={item.title}
                      className="cz-bm-media-img"
                      loading="lazy"
                    />
                    {imgs.length > 1 && (
                      <span className="cz-bm-media-count cz-mono-num">
                        1/{imgs.length}
                      </span>
                    )}
                    <span className="cz-bm-kind-badge is-over-media">
                      {kind === 'link' ? <Globe size={10} /> : <ImageIcon size={10} />}
                      <span>{KIND_LABELS[kind]}</span>
                    </span>
                  </button>
                ) : (
                  <div className="cz-bm-card-top">
                    <span className="cz-bm-kind-badge">
                      {kind === 'link' ? (
                        <Globe size={10} aria-hidden="true" />
                      ) : kind === 'image' ? (
                        <ImageIcon size={10} aria-hidden="true" />
                      ) : (
                        <FileText size={10} aria-hidden="true" />
                      )}
                      <span>{kind === 'link' && domain ? domain : KIND_LABELS[kind]}</span>
                    </span>
                    {canEdit ? (
                      <button
                        type="button"
                        className="cz-gallery-status is-clickable cz-bm-status-chip"
                        aria-label={`切换 ${item.title} 分类（当前：${item.status}）`}
                        title="点按切换分类"
                        disabled={saving}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleCycleStatus(item);
                        }}
                      >
                        {item.status}
                      </button>
                    ) : (
                      <span className="cz-gallery-status cz-bm-status-chip">{item.status}</span>
                    )}
                  </div>
                )}

                <div className="cz-bm-card-body">
                  {imgs.length > 0 && (
                    <div className="cz-bm-meta-top-row">
                      {domain ? (
                        <span className="cz-bm-domain-chip">{domain}</span>
                      ) : (
                        <span className="cz-bm-date-chip cz-mono-num">{item.savedAt || ''}</span>
                      )}
                      {canEdit ? (
                        <button
                          type="button"
                          className="cz-gallery-status is-clickable cz-bm-status-chip"
                          aria-label={`切换 ${item.title} 分类（当前：${item.status}）`}
                          title="点按切换分类"
                          disabled={saving}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCycleStatus(item);
                          }}
                        >
                          {item.status}
                        </button>
                      ) : (
                        <span className="cz-gallery-status cz-bm-status-chip">{item.status}</span>
                      )}
                    </div>
                  )}

                  <div className="cz-bm-title-row">
                    {hasSafeLink && item.url ? (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="cz-bm-title-link"
                        onClick={stopCardEvent}
                      >
                        <span>{item.title}</span>
                        <ExternalLink size={12} aria-hidden="true" />
                      </a>
                    ) : (
                      <button
                        type="button"
                        className="cz-bm-title-btn"
                        onClick={() => setInspectItem({ item, imageIndex: 0 })}
                      >
                        {item.title}
                      </button>
                    )}
                  </div>

                  {item.subtitle && item.subtitle !== domain && item.subtitle !== item.title && (
                    <div className="cz-muted-text cz-bm-subtitle">{item.subtitle}</div>
                  )}

                  {item.comment && (
                    <p
                      className={`cz-bm-excerpt${kind === 'note' ? ' is-note-excerpt' : ''}`}
                      onClick={() => setInspectItem({ item, imageIndex: 0 })}
                    >
                      {item.comment}
                    </p>
                  )}

                  {(item.tags ?? []).length > 0 && (
                    <div className="cz-bm-tags" onClick={stopCardEvent}>
                      {item.tags.slice(0, 4).map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          className={`cz-bm-tag${activeTag === tag ? ' is-active' : ''}`}
                          onClick={() => setActiveTag(activeTag === tag ? null : tag)}
                        >
                          #{tag}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="cz-bm-card-footer" onClick={stopCardEvent}>
                    <div className="cz-bm-footer-left">
                      {hasSafeLink && item.url && (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="cz-bm-action-link"
                          title={`打开 ${domain || item.url}`}
                        >
                          <ExternalLink size={11} aria-hidden="true" />
                          <span>打开</span>
                        </a>
                      )}
                      {hasSafeLink && item.url ? (
                        <button
                          type="button"
                          className="cz-mold-icon-btn"
                          aria-label={isCopied ? '已复制链接' : `复制链接：${item.title}`}
                          title={isCopied ? '已复制' : '复制链接'}
                          onClick={() => void handleCopyText(item.id, item.url!)}
                        >
                          {isCopied ? <Check size={12} /> : <Copy size={12} />}
                        </button>
                      ) : item.comment ? (
                        <button
                          type="button"
                          className="cz-bm-action-ghost"
                          onClick={() => void handleCopyText(item.id, item.comment!)}
                        >
                          {isCopied ? <Check size={11} /> : <Copy size={11} />}
                          <span>{isCopied ? '已复制' : '复制'}</span>
                        </button>
                      ) : null}
                    </div>

                    <div className="cz-bm-footer-right">
                      <button
                        type="button"
                        className="cz-mold-icon-btn"
                        aria-label={`查看详情：${item.title}`}
                        title="查看完整内容"
                        onClick={() => setInspectItem({ item, imageIndex: 0 })}
                      >
                        <Eye size={12} />
                      </button>
                      {canEdit && (
                        <>
                          <button
                            type="button"
                            className="cz-mold-icon-btn"
                            aria-label={`编辑 ${item.title}`}
                            title="编辑"
                            onClick={() => openEditForm(item)}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="cz-mold-icon-btn is-danger"
                            aria-label={`删除 ${item.title}`}
                            title="删除"
                            disabled={saving}
                            onClick={() => void handleDeleteItem(item.id)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {inspectItem &&
        (typeof document !== 'undefined'
          ? createPortal(
              <div
                className="cz-bm-detail-overlay"
                role="dialog"
                aria-modal="true"
                aria-label={`收藏详情：${inspectItem.item.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setInspectItem(null);
                }}
              >
                <div
                  className="cz-bm-detail-dialog"
                  onClick={(e) => e.stopPropagation()}
                >
                  <header className="cz-bm-detail-head">
                    <div className="cz-bm-detail-badges">
                      <span className="cz-bm-kind-badge">
                        {KIND_LABELS[resolveBookmarkKind(inspectItem.item)]}
                      </span>
                      <span className="cz-gallery-status">{inspectItem.item.status}</span>
                      {inspectItem.item.savedAt && (
                        <span className="cz-bm-date-chip cz-mono-num">
                          {inspectItem.item.savedAt}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="cz-mold-icon-btn"
                      aria-label="关闭详情"
                      onClick={() => setInspectItem(null)}
                    >
                      <X size={16} />
                    </button>
                  </header>

                  <div className="cz-bm-detail-body">
                    {inspectImages.length > 0 && (
                      <div className="cz-bm-lightbox">
                        <div className="cz-bm-lightbox-stage">
                          <img
                            src={inspectImages[inspectItem.imageIndex] ?? inspectImages[0]}
                            alt={inspectItem.item.title}
                            className="cz-bm-lightbox-img"
                          />
                          {inspectImages.length > 1 && (
                            <>
                              <button
                                type="button"
                                className="cz-bm-lightbox-nav is-prev"
                                aria-label="上一张图片"
                                onClick={() =>
                                  setInspectItem((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          imageIndex:
                                            (prev.imageIndex - 1 + inspectImages.length) %
                                            inspectImages.length
                                        }
                                      : null
                                  )
                                }
                              >
                                <ChevronLeft size={18} />
                              </button>
                              <button
                                type="button"
                                className="cz-bm-lightbox-nav is-next"
                                aria-label="下一张图片"
                                onClick={() =>
                                  setInspectItem((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          imageIndex: (prev.imageIndex + 1) % inspectImages.length
                                        }
                                      : null
                                  )
                                }
                              >
                                <ChevronRight size={18} />
                              </button>
                            </>
                          )}
                        </div>
                        {inspectImages.length > 1 && (
                          <div className="cz-bm-lightbox-thumbs">
                            {inspectImages.map((src, idx) => (
                              <button
                                key={src}
                                type="button"
                                className={`cz-bm-lightbox-thumb${idx === inspectItem.imageIndex ? ' is-active' : ''}`}
                                onClick={() =>
                                  setInspectItem((prev) =>
                                    prev ? { ...prev, imageIndex: idx } : null
                                  )
                                }
                              >
                                <img src={src} alt={`图片 ${idx + 1}`} />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <h3 className="cz-bm-detail-title">{inspectItem.item.title}</h3>
                    {inspectItem.item.subtitle && (
                      <p className="cz-bm-detail-subtitle">{inspectItem.item.subtitle}</p>
                    )}

                    {inspectItem.item.url && isSafeHttpUrl(inspectItem.item.url) && (
                      <a
                        href={inspectItem.item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="cz-bm-detail-url"
                      >
                        <ExternalLink size={14} aria-hidden="true" />
                        <span>{inspectItem.item.url}</span>
                      </a>
                    )}

                    {inspectItem.item.comment && (
                      <div className="cz-bm-detail-text">{inspectItem.item.comment}</div>
                    )}

                    {(inspectItem.item.tags ?? []).length > 0 && (
                      <div className="cz-bm-tags">
                        {inspectItem.item.tags.map((tag) => (
                          <span key={tag} className="cz-bm-tag">
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <footer className="cz-bm-detail-footer">
                    {inspectItem.item.url && isSafeHttpUrl(inspectItem.item.url) && (
                      <a
                        href={inspectItem.item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="cz-mold-pill-btn is-primary"
                      >
                        <ExternalLink size={13} aria-hidden="true" />
                        <span>打开外部链接</span>
                      </a>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        className="cz-mold-pill-btn"
                        onClick={() => openEditForm(inspectItem.item)}
                      >
                        <Pencil size={13} aria-hidden="true" />
                        <span>编辑这条收藏</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="cz-mold-pill-btn is-ghost"
                      onClick={() => setInspectItem(null)}
                    >
                      关闭
                    </button>
                  </footer>
                </div>
              </div>,
              document.body
            )
          : null)}
    </div>
  );
};
