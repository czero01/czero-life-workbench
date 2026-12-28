import { usePackSwipe } from '../hooks/usePackSwipe.js';
import { SheetHandle } from './SheetHandle.js';
import { transitionCabin, type CabinOrigin } from './cabinMotion.js';
import { PackMark } from './PackMark.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight, CalendarDays, ChartNoAxesCombined, ChartPie, Check, ChevronDown,
  CookingPot, GalleryHorizontalEnd, LayoutGrid, ListChecks, NotebookPen, Search,
  SearchX, Timer, X
} from 'lucide-react';
import { MoldRenderer, type MoldToggleHandler } from '../../../molds/index.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import '../styles/cabin-drawer.css';

export interface DeepCabinDrawerProps {
  pack: ResolvedPack | null;
  allPacks: ResolvedPack[];
  initialCardId?: string;
  origin?: CabinOrigin;
  onClose: () => void;
  onSwitchPack: (packId: string) => void;
  onToggleItem: MoldToggleHandler;
}

const cardIcons = {
  'checklist-card': ListChecks,
  'heatmap-streak': CalendarDays,
  'progress-ring': ChartPie,
  'recipe-steps': CookingPot,
  'metric-trend': ChartNoAxesCombined,
  'gallery-shelf': GalleryHorizontalEnd,
  'countdown-alert': Timer,
  'markdown-note': NotebookPen
};

const portraits = new Map([
  ['core-focus', '/cabin/focus.webp'],
  ['core-inbox', '/cabin/inbox.webp'],
  ['core-review', '/cabin/review.webp']
]);

function packColor(pack: ResolvedPack) {
  const token = pack.accentOverride ?? pack.manifest.accentToken;
  return { '--cz-card-accent': `var(--cz-pack-${token})` } as React.CSSProperties;
}

export const DeepCabinDrawer: React.FC<DeepCabinDrawerProps> = ({
  pack,
  allPacks,
  initialCardId,
  origin,
  onClose: dismiss,
  onSwitchPack,
  onToggleItem
}) => {
  const [keyword, setKeyword] = useState('');
  const [choosing, setChoosing] = useState(false);
  const drawer = useRef<HTMLElement>(null);
  const switcher = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const isOpen = !!pack;
  const onClose = () => transitionCabin(origin, 'close', dismiss);
  const currentIndex = allPacks.findIndex(item => item.manifest.id === pack?.manifest.id);

  const switchTo = (id: string) => {
    setChoosing(false);
    trigger.current?.focus({ preventScroll: true });
    if (id === pack?.manifest.id) return;
    const next = allPacks.findIndex(p => p.manifest.id === id);
    drawer.current?.style.setProperty('--pack-entry', next > currentIndex ? '22%' : '-22%');
    onSwitchPack(id);
  };
  const swipe = usePackSwipe(direction => {
    const next = allPacks[currentIndex + direction];
    if (currentIndex < 0 || !next) return false;
    switchTo(next.manifest.id);
    return true;
  });

  useEffect(() => {
    setKeyword('');
    setChoosing(false);
  }, [pack?.manifest.id]);

  useEffect(() => {
    if (content.current) content.current.scrollTop = 0;
  }, [keyword]);

  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement;
    drawer.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      const panel = drawer.current;
      if (!panel || event.isComposing || event.defaultPrevented) return;
      if (event.target instanceof Element && !panel.contains(event.target) && event.target !== document.body) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (choosing) {
          setChoosing(false);
          trigger.current?.focus();
        } else if (keyword) {
          setKeyword('');
          search.current?.focus();
        } else {
          onClose();
        }
      } else if (event.key === '/' && !event.metaKey && !event.ctrlKey && event.target !== search.current) {
        event.preventDefault();
        search.current?.focus();
      } else if (event.key === 'Tab') {
        const controls = panel.querySelectorAll<HTMLElement>(
          'button:enabled, input:enabled, a[href], [tabindex="0"]'
        );
        const first = controls[0];
        const last = controls[controls.length - 1];
        const atStart = document.activeElement === first || document.activeElement === panel;
        if (event.shiftKey ? atStart : document.activeElement === last) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, choosing, keyword, onClose]);

  const query = keyword.trim().toLowerCase();
  const filteredCards = useMemo(() => {
    if (!pack) return [];
    const cards = pack.cards.filter(({ title, subtitle, description, data }) =>
      !query || JSON.stringify({ title, subtitle, description, data }).toLowerCase().includes(query)
    );
    const index = cards.findIndex(card => card.id === initialCardId);
    if (index > 0) cards.unshift(...cards.splice(index, 1));
    return cards;
  }, [pack, query, initialCardId]);

  if (!pack) return null;

  const packTitle = pack.customTitle || pack.manifest.name;
  const portrait = portraits.get(pack.manifest.id);
  const fromCard = origin?.kind === 'card';
  const clearSearch = () => {
    setKeyword('');
    search.current?.focus();
  };

  return (
    <div
      className="cz-backdrop cabin-overlay"
      data-origin={origin?.kind}
      style={origin?.style}
      role="dialog"
      aria-modal="true"
      aria-label={`${packTitle}深度分舱`}
      onClick={onClose}
    >
      <aside
        ref={drawer}
        className="cz-drawer cz-cabin-drawer"
        style={packColor(pack)}
        tabIndex={-1}
        onClick={event => event.stopPropagation()}
        onPointerDown={event => {
          if (!switcher.current?.contains(event.target as Node)) setChoosing(false);
        }}
      >
        <SheetHandle onClose={dismiss} />
        <header className="cabin-tools">
          {allPacks.length > 1 && (
            <div
              ref={switcher}
              className="cabin-switcher"
              onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) setChoosing(false);
              }}
            >
              <button
                ref={trigger}
                className="cabin-switch-trigger"
                type="button"
                aria-label="切换板块"
                aria-expanded={choosing}
                onClick={() => setChoosing(!choosing)}
              >
                <LayoutGrid size={16} /><span>切换板块</span><ChevronDown size={14} />
              </button>
              {choosing && (
                <nav className="cabin-options" aria-label="切换分舱">
                  {allPacks.map(item => {
                    const current = item.manifest.id === pack.manifest.id;
                    return (
                      <button
                        type="button"
                        key={item.manifest.id}
                        style={packColor(item)}
                        aria-current={current ? 'true' : undefined}
                        onClick={() => switchTo(item.manifest.id)}
                      >
                        <PackMark id={item.manifest.id} />
                        <span>{item.customTitle || item.manifest.name}</span>
                        {current ? <Check size={16} /> : <small>{item.cards.length} 张</small>}
                      </button>
                    );
                  })}
                </nav>
              )}
            </div>
          )}

          <div className="cabin-search">
            <Search size={17} aria-hidden="true" />
            <input
              ref={search}
              type="search"
              placeholder="搜索当前板块"
              value={keyword}
              onChange={event => setKeyword(event.target.value)}
              aria-label="关键词筛选分舱卡片"
              aria-keyshortcuts="/"
            />
            {keyword ? (
              <button type="button" aria-label="清空搜索" onClick={clearSearch}><X size={15} /></button>
            ) : (
              <kbd aria-hidden="true">/</kbd>
            )}
          </div>
          <button type="button" className="cabin-close" aria-label="关闭分舱" onClick={onClose}>
            <X size={19} />
          </button>
        </header>

        <div className="cz-panel-body cabin-content" ref={content} key={pack.manifest.id} {...swipe}>
          <div className={`cabin-intro${query ? ' is-searching' : ''}`}>
            <div>
              {pack.source === 'custom' && <small>AI 自造板块</small>}
              {pack.source === 'installed' && <small>扩展包</small>}
              <h2><span className={!initialCardId ? 'cabin-subject' : undefined}>{packTitle}</span></h2>
              {query
                ? <p role="status">找到 {filteredCards.length} 张卡片</p>
                : <p>{pack.manifest.description}</p>}
            </div>
            {!query && (
              <div className="cabin-art" aria-hidden="true">
                {portrait
                  ? <img src={portrait} alt="" width="420" height="250" />
                  : <PackMark id={pack.manifest.id} />}
              </div>
            )}
          </div>

          {filteredCards.length === 0 && (
            <div className="cabin-empty">
              <SearchX size={28} />
              <strong>没有找到匹配的卡片</strong>
              <button type="button" onClick={clearSearch}>查看全部卡片</button>
            </div>
          )}
          <div className="cabin-cards">
            {filteredCards.map(card => {
              const Icon = cardIcons[card.mold];
              const hint = query && card.description?.toLowerCase().includes(query)
                ? card.description : card.subtitle || card.description;
              return (
                <section key={card.id} className="cz-cabin-card">
                  <div className="cabin-heading">
                    <h3>
                      {fromCard && card.id === initialCardId
                        ? <PackMark id={pack.manifest.id} />
                        : <Icon size={21} aria-hidden="true" />}
                      <span className={card.id === initialCardId ? 'cabin-subject' : undefined}>{card.title}</span>
                    </h3>
                    {hint && <p title={card.description}>{hint}</p>}
                  </div>
                  <MoldRenderer
                    packId={pack.manifest.id}
                    card={card}
                    compact={false}
                    onToggleItem={onToggleItem}
                  />
                </section>
              );
            })}
          </div>

          {!query && pack.manifest.crossPackLinks.length > 0 && (
            <section className="cabin-links">
              <h3>跨板块联动</h3>
              {pack.manifest.crossPackLinks.map(link => {
                const target = allPacks.find(item => item.manifest.id === link.targetPackId);
                return (
                  <button
                    key={link.targetPackId}
                    type="button"
                    disabled={!target}
                    style={target && packColor(target)}
                    onClick={() => switchTo(link.targetPackId)}
                  >
                    <PackMark id={link.targetPackId} />
                    <span>
                      <strong>{target?.customTitle || target?.manifest.name || link.targetPackId}</strong>
                      {link.relation}
                    </span>
                    {target && <ArrowUpRight size={17} />}
                  </button>
                );
              })}
            </section>
          )}
        </div>
      </aside>
    </div>
  );
};
