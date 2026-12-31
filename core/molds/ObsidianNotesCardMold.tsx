import React, { useMemo } from 'react';
import { BookOpen, Clock, FileText, FolderOpen } from 'lucide-react';
import type { CardSize } from '../schema/layout.js';
import type { GalleryShelfPayload } from '../schema/molds.js';
import {
  buildMoldSurfaceAttributes,
  type MoldAestheticContext
} from './types.js';
import '../web/src/styles/obsidian-card.css';

export interface ObsidianNotesCardMoldProps {
  packId?: string;
  cardId?: string;
  data: GalleryShelfPayload;
  compact?: boolean;
  cardSize?: CardSize;
  aestheticContext?: MoldAestheticContext;
}

const PLACEHOLDER_ITEM_IDS = new Set(['open-vault-hint', 'empty-vault']);

function extractVaultName(data: GalleryShelfPayload): string | null {
  const title = data.title?.trim() ?? '';
  const match = title.match(/^Obsidian\s*[·•-]\s*(.+)$/i);
  if (match?.[1]?.trim()) {
    return match[1].trim();
  }
  return null;
}

function extractRelativeFolder(
  subtitle: string | undefined,
  vaultName: string | null
): string | null {
  const raw = subtitle?.trim() ?? '';
  if (!raw) return null;
  if (vaultName) {
    if (raw === vaultName) return null;
    const prefixMatch = raw.match(/^(.+?)\s*[·•]\s*(.+)$/);
    if (prefixMatch && prefixMatch[1]?.trim() === vaultName) {
      return prefixMatch[2]?.trim() || null;
    }
  }
  return raw;
}

export const ObsidianNotesCardMold: React.FC<ObsidianNotesCardMoldProps> = ({
  packId = 'core-obsidian',
  data,
  compact = false,
  cardSize,
  aestheticContext
}) => {
  const surfaceAttrs = buildMoldSurfaceAttributes(aestheticContext, packId);
  const allItems = data.items ?? [];

  const vaultName = useMemo(() => extractVaultName(data), [data]);

  const realItems = useMemo(
    () => allItems.filter((item) => !PLACEHOLDER_ITEM_IDS.has(item.id)),
    [allItems]
  );

  const placeholderItem = useMemo(
    () =>
      realItems.length === 0
        ? allItems.find((item) => PLACEHOLDER_ITEM_IDS.has(item.id)) ?? null
        : null,
    [allItems, realItems.length]
  );

  const compactLimit = cardSize === '1x1' ? 5 : 6;
  const visibleItems = compact ? realItems.slice(0, compactLimit) : realItems;
  const hiddenCount = Math.max(0, realItems.length - visibleItems.length);

  if (visibleItems.length === 0) {
    const emptyTitle = placeholderItem?.title || '进入 Obsidian 笔记工作区';
    const emptyHint =
      placeholderItem?.comment ||
      '接入本地 Obsidian 仓库后，这里会自动按修改时间列出最近编辑的笔记，点击进入完整工作区。';

    return (
      <div
        className={`cz-mold cz-obs-card${compact ? ' is-compact' : ''}`}
        data-mold="obsidian-notes-card"
        {...surfaceAttrs}
      >
        <div className="cz-obs-card-empty">
          <span className="cz-obs-card-empty-icon" aria-hidden="true">
            <BookOpen size={18} />
          </span>
          <p className="cz-obs-card-empty-title">{emptyTitle}</p>
          <p className="cz-obs-card-empty-hint">{emptyHint}</p>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`cz-mold cz-obs-card${compact ? ' is-compact' : ''}`}
      data-mold="obsidian-notes-card"
      {...surfaceAttrs}
    >
      <div className="cz-obs-card-meta">
        <div className="cz-obs-card-meta-left">
          <span className="cz-obs-card-badge">
            <Clock size={11} aria-hidden="true" />
            <span>最近修改</span>
          </span>
          {vaultName && (
            <span className="cz-obs-card-vault" title={`仓库：${vaultName}`}>
              <FolderOpen size={12} aria-hidden="true" />
              <span>{vaultName}</span>
            </span>
          )}
        </div>
        <span className="cz-obs-card-count cz-mono-num">
          共 {realItems.length} 篇
        </span>
      </div>

      <ul className="cz-obs-card-list" aria-label="最近修改的 Obsidian 笔记">
        {visibleItems.map((item) => {
          const folder = extractRelativeFolder(item.subtitle, vaultName);
          const showExpandedMeta = !compact;
          const excerpt = showExpandedMeta ? item.comment?.trim() : '';
          const tags = showExpandedMeta ? (item.tags ?? []).slice(0, 3) : [];

          return (
            <li key={item.id} className="cz-obs-card-row">
              <div className="cz-obs-card-row-main">
                <span className="cz-obs-card-row-icon" aria-hidden="true">
                  <FileText size={14} />
                </span>
                <span className="cz-obs-card-row-title" title={item.title}>
                  {item.title}
                </span>
                {folder ? (
                  <span className="cz-obs-card-row-folder" title={folder}>
                    {folder}
                  </span>
                ) : (
                  <span className="cz-obs-card-row-spacer" aria-hidden="true" />
                )}
                {item.status && (
                  <span className="cz-obs-card-row-date cz-mono-num">
                    {item.status}
                  </span>
                )}
              </div>

              {excerpt && (
                <p className="cz-obs-card-row-excerpt">{excerpt}</p>
              )}

              {tags.length > 0 && (
                <div className="cz-obs-card-row-tags">
                  {tags.map((tag) => (
                    <span key={tag} className="cz-obs-card-row-tag">
                      #{tag}
                    </span>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      <div className="cz-obs-card-footer">
        <span>
          {hiddenCount > 0
            ? `还有 ${hiddenCount} 篇最近修改`
            : '按本机文件修改时间自动同步'}
        </span>
        <span className="cz-obs-card-footer-hint">点击进入笔记库</span>
      </div>
    </div>
  );
};
