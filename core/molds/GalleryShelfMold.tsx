import React from 'react';
import type { GalleryShelfPayload } from '../schema/molds.js';

export interface GalleryShelfMoldProps {
  data: GalleryShelfPayload;
  compact?: boolean;
}

const FALLBACK_COVERS = [
  'linear-gradient(135deg, color-mix(in srgb, var(--cz-pack-indigo) 26%, var(--cz-bg-surface-muted)), color-mix(in srgb, var(--cz-pack-teal) 18%, var(--cz-bg-surface)))',
  'linear-gradient(135deg, color-mix(in srgb, var(--cz-pack-coral) 24%, var(--cz-bg-surface-muted)), color-mix(in srgb, var(--cz-pack-amber) 18%, var(--cz-bg-surface)))',
  'linear-gradient(135deg, color-mix(in srgb, var(--cz-pack-sage) 26%, var(--cz-bg-surface-muted)), color-mix(in srgb, var(--cz-pack-teal) 18%, var(--cz-bg-surface)))',
  'linear-gradient(135deg, color-mix(in srgb, var(--cz-pack-plum) 26%, var(--cz-bg-surface-muted)), color-mix(in srgb, var(--cz-pack-indigo) 18%, var(--cz-bg-surface)))'
];

export const GalleryShelfMold: React.FC<GalleryShelfMoldProps> = ({
  data,
  compact = false
}) => {
  const items = compact ? data.items.slice(0, 4) : data.items;

  return (
    <div
      className="cz-mold cz-gallery-mold"
      data-mold="gallery-shelf"
      data-columns={data.columns}
    >
      {items.length === 0 ? (
        <div className="cz-empty-state">橱窗暂空，跟 AI 说你想收藏的书影或目的地即可添加。</div>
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
                  </div>
                  {item.subtitle && (
                    <div className="cz-muted-text cz-gallery-subtitle">
                      {item.subtitle}
                    </div>
                  )}
                  {item.comment && (
                    <p className="cz-gallery-comment">{item.comment}</p>
                  )}
                  {item.tags.length > 0 && (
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
