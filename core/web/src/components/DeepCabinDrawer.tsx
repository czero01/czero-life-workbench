import { usePackSwipe } from '../hooks/usePackSwipe.js';
import { SheetHandle } from './SheetHandle.js';
import { PackMark } from './PackMark.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MoldRenderer, type MoldToggleHandler } from '../../../molds/index.js';
import type { ResolvedPack } from '../../../schema/workbench.js';

export interface DeepCabinDrawerProps {
  pack: ResolvedPack | null;
  allPacks: ResolvedPack[];
  initialCardId?: string;
  onClose: () => void;
  onSwitchPack: (packId: string) => void;
  onToggleItem: MoldToggleHandler;
}

const SOURCE_LABELS: Record<ResolvedPack['source'], string> = {
  core: '通用底座',
  official: '官方人群包',
  installed: '扩展包',
  custom: 'AI 自造板块'
};

export const DeepCabinDrawer: React.FC<DeepCabinDrawerProps> = ({
  pack,
  allPacks,
  initialCardId,
  onClose,
  onSwitchPack,
  onToggleItem
}) => {
  const [keyword, setKeyword] = useState('');
  const drawer = useRef<HTMLElement>(null);
  const switchTo = (id: string) => {
    const current = allPacks.findIndex(p => p.manifest.id === pack?.manifest.id);
    const next = allPacks.findIndex(p => p.manifest.id === id);
    drawer.current?.style.setProperty('--pack-entry', next > current ? '22%' : '-22%');
    onSwitchPack(id);
  };
  const swipe = usePackSwipe(direction => {
    const current = allPacks.findIndex(p => p.manifest.id === pack?.manifest.id);
    const next = allPacks[current + direction];
    if (current < 0 || !next) return false;
    switchTo(next.manifest.id);
    return true;
  });

  useEffect(() => {
    setKeyword('');
    const rail = drawer.current?.querySelector<HTMLElement>('.cz-drawer-pack-rail');
    const current = rail?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (rail && current) {
      const offset = current.getBoundingClientRect().left - rail.getBoundingClientRect().left;
      rail.scrollLeft += offset - (rail.clientWidth - current.offsetWidth) / 2;
    }
  }, [pack?.manifest.id]);

  useEffect(() => {
    if (!pack) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pack, onClose]);

  const filteredCards = useMemo(() => {
    if (!pack) return [];
    const q = keyword.trim().toLowerCase();
    const sorted = [...pack.cards].sort((a, b) => {
      if (initialCardId) {
        if (a.id === initialCardId) return -1;
        if (b.id === initialCardId) return 1;
      }
      return 0;
    });
    if (!q) return sorted;
    return sorted.filter((card) => {
      const text = JSON.stringify({
        title: card.title,
        subtitle: card.subtitle,
        description: card.description,
        data: card.data
      }).toLowerCase();
      return text.includes(q);
    });
  }, [pack, keyword, initialCardId]);

  if (!pack) return null;

  const packTitle = pack.customTitle || pack.manifest.name;
  const accentToken = pack.accentOverride ?? pack.manifest.accentToken;
  const packStyle = {
    '--cz-card-accent': `var(--cz-pack-${accentToken})`
  } as React.CSSProperties;

  return (
    <div
      className="cz-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${packTitle}深度分舱`}
      onClick={onClose}
    >
      <aside
        ref={drawer}
        className="cz-drawer cz-cabin-drawer"
        style={packStyle}
        onClick={(e) => e.stopPropagation()}
      >
        <SheetHandle onClose={onClose} />
        <div className="cz-panel-header cz-cabin-header">
          <div className="cz-cabin-header-main">
            <div className="cz-cabin-eyebrow">
              <span className="bento-card-icon-badge is-large" aria-hidden="true">
                <PackMark id={pack.manifest.id} />
              </span>
              <span className="cz-badge">{SOURCE_LABELS[pack.source]}</span>
              <span className="cz-muted-text cz-mono-num">
                {pack.cards.length} 张卡片
              </span>
            </div>
            <h2 className="cz-cabin-title">{packTitle}</h2>
            <p className="bento-card-subtitle">{pack.manifest.description}</p>
          </div>
          <button
            type="button"
            className="cz-btn cz-close-btn"
            aria-label="关闭分舱"
            onClick={onClose}
          >
            关闭
          </button>
        </div>

        {/* Quick Pack Switcher Rail */}
        {allPacks.length > 1 && (
          <div className="cz-drawer-pack-rail" role="tablist" aria-label="切换分舱">
            {allPacks.map((p) => {
              const isCurrent = p.manifest.id === pack.manifest.id;
              const pAccent = p.accentOverride ?? p.manifest.accentToken;
              return (
                <button
                  key={p.manifest.id}
                  type="button"
                  role="tab"
                  aria-selected={isCurrent}
                  className={`cz-rail-chip${isCurrent ? ' is-active' : ''}`}
                  style={
                    {
                      '--cz-card-accent': `var(--cz-pack-${pAccent})`
                    } as React.CSSProperties
                  }
                  onClick={() => switchTo(p.manifest.id)}
                >
                  <span aria-hidden="true"><PackMark id={p.manifest.id} /></span>
                  <span>{p.customTitle || p.manifest.name}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="cz-panel-body" key={pack.manifest.id} {...swipe}>
          {pack.manifest.crossPackLinks.length > 0 && (
            <div className="cz-cabin-synergy-box">
              <div className="cz-section-mini-label">跨板块联动</div>
              <div className="cz-synergy-strip is-wrap">
                {pack.manifest.crossPackLinks.map((link) => {
                  const target = allPacks.find(
                    (p) => p.manifest.id === link.targetPackId
                  );
                  return (
                    <button
                      key={link.targetPackId}
                      type="button"
                      className="cz-synergy-pill"
                      onClick={() => switchTo(link.targetPackId)}
                    >
                      <PackMark id={link.targetPackId} />
                      <span className="cz-synergy-text">
                        <strong>{target?.manifest.name ?? link.targetPackId}</strong>：
                        {link.relation}
                      </span>
                      <span className="cz-synergy-arrow" aria-hidden="true">→</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="cz-search-wrap">
            <svg
              className="cz-search-icon"
              viewBox="0 0 16 16"
              width="15"
              height="15"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="7" cy="7" r="4.8" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.8 10.8L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              className="cz-search-input"
              placeholder="搜索当前板块"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              aria-label="关键词筛选分舱卡片"
            />
            {keyword && (
              <button
                type="button"
                className="cz-search-clear"
                aria-label="清空搜索"
                onClick={() => setKeyword('')}
              >
                ×
              </button>
            )}
          </div>

          {filteredCards.length === 0 ? (
            <div className="cz-empty-state">没有匹配「{keyword}」的卡片内容。</div>
          ) : (
            filteredCards.map((card) => (
              <section
                key={card.id}
                className={`cz-cabin-card${initialCardId === card.id ? ' is-highlighted' : ''}`}
              >
                <div className="bento-card-header cz-cabin-card-head">
                  <div>
                    <h3 className="bento-card-title">{card.title}</h3>
                    {card.subtitle && (
                      <p className="bento-card-subtitle">{card.subtitle}</p>
                    )}
                    {card.description && (
                      <p className="cz-muted-text cz-cabin-card-desc">
                        {card.description}
                      </p>
                    )}
                  </div>
                  <span className="cz-badge cz-mono-num">{card.mold}</span>
                </div>

                <MoldRenderer
                  packId={pack.manifest.id}
                  card={card}
                  compact={false}
                  onToggleItem={onToggleItem}
                />
              </section>
            ))
          )}
        </div>
      </aside>
    </div>
  );
};
