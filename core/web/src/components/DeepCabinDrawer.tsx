import { usePackSwipe } from '../hooks/usePackSwipe.js';
import { SheetHandle } from './SheetHandle.js';
import { transitionCabin, type CabinOrigin } from './cabinMotion.js';
import { PackMark } from './PackMark.js';
import {
  PackCabinActionStrip,
  hasPackCabinActionStrip,
  type ProfileConstraintsValue
} from './PackCabinActionStrip.js';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight, CalendarDays, ChartNoAxesCombined, ChartPie, Check, ChevronDown,
  Coffee, CookingPot, Dumbbell, GalleryHorizontalEnd, LayoutGrid, ListChecks, Loader2, NotebookPen,
  Plug, Search, SearchX, Sparkles, Timer, X
} from 'lucide-react';
import {
  MoldRenderer,
  type MoldActionContext,
  type MoldMutationHandler,
  type MoldToggleHandler
} from '../../../molds/index.js';
import {
  resolveCardAesthetic,
  resolvePackAesthetic
} from '../../../schema/pack.js';
import type { ResolvedPlugin } from '../../../schema/plugin.js';
import type { ResolvedCard, ResolvedPack } from '../../../schema/workbench.js';
import { PluginWorkspaceHost } from './PluginWorkspaceHost.js';
import '../styles/cabin-drawer.css';

export interface DeepCabinDrawerProps {
  pack: ResolvedPack | null;
  plugin?: ResolvedPlugin | null;
  allPacks: ResolvedPack[];
  initialCardId?: string;
  origin?: CabinOrigin;
  onClose: () => void;
  onSwitchPack: (packId: string) => void;
  onOpenPluginCabin?: (pluginId: string) => void;
  onOpenPluginManager?: () => void;
  onToggleItem: MoldToggleHandler;
  onMutateCard?: MoldMutationHandler;
  actionContext?: MoldActionContext;
  onTriggerBriefing?: (mode?: 'auto' | 'local') => Promise<string | void>;
  onTriggerWeeklyReview?: (opts?: {
    syncActivityToday?: boolean;
    syncOnly?: boolean;
  }) => Promise<string | void>;
  onSaveConstraints?: (patch: Partial<ProfileConstraintsValue>) => Promise<void>;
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

function getCardIcon(card: ResolvedCard) {
  if (card.id === 'split-plan') return Dumbbell;
  if (card.id === 'brew-guide') return Coffee;
  return cardIcons[card.mold];
}

const portraits = new Map([
  ['core-focus', '/cabin/focus.webp'],
  ['core-inbox', '/cabin/inbox.webp'],
  ['core-review', '/cabin/review.webp']
]);

function packColor(pack: ResolvedPack) {
  const token = pack.accentOverride ?? pack.manifest.accentToken;
  return { '--cz-card-accent': `var(--cz-pack-${token})` } as React.CSSProperties;
}

function renderCabinPackMark(pack: ResolvedPack, size: 'md' | 'hero' = 'md') {
  return (
    <PackMark
      id={pack.manifest.id}
      icon={pack.manifest.icon}
      iconAsset={pack.manifest.iconAsset}
      name={pack.customTitle || pack.manifest.name}
      description={pack.manifest.description}
      category={pack.manifest.category}
      size={size}
    />
  );
}

export const DeepCabinDrawer: React.FC<DeepCabinDrawerProps> = ({
  pack,
  plugin,
  allPacks,
  initialCardId,
  origin,
  onClose: dismiss,
  onSwitchPack,
  onOpenPluginCabin,
  onOpenPluginManager,
  onToggleItem,
  onMutateCard,
  actionContext,
  onTriggerBriefing,
  onTriggerWeeklyReview,
  onSaveConstraints
}) => {
  const [keyword, setKeyword] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [briefingBusy, setBriefingBusy] = useState(false);
  const [briefingNotice, setBriefingNotice] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);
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
    setBriefingNotice(null);
  }, [pack?.manifest.id]);

  const handleRunBriefing = async (mode: 'auto' | 'local' = 'auto') => {
    const runner = onTriggerBriefing ?? actionContext?.onTriggerBriefing;
    if (!runner || briefingBusy) return;
    setBriefingBusy(true);
    setBriefingNotice(null);
    try {
      const summary = await runner(mode);
      setBriefingNotice({
        kind: 'ok',
        text: typeof summary === 'string' && summary.trim()
          ? summary.trim()
          : '今日晨报已生成并写入卡片'
      });
    } catch (err) {
      setBriefingNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '生成晨报失败，请稍后重试'
      });
    } finally {
      setBriefingBusy(false);
    }
  };

  const showJarvisHeaderStrip =
    keyword.trim().length === 0 && pack?.manifest.id === 'core-jarvis';
  const showReviewHeaderStrip =
    keyword.trim().length === 0 && pack?.manifest.id === 'core-review';
  const showDomainActionStrip =
    keyword.trim().length === 0 &&
    Boolean(pack && hasPackCabinActionStrip(pack.manifest.id));

  const effectiveReviewTrigger =
    onTriggerWeeklyReview ?? actionContext?.onTriggerWeeklyReview;

  const drawerActionContext = useMemo<MoldActionContext | undefined>(() => {
    if (!actionContext && !onTriggerBriefing && !effectiveReviewTrigger && !showReviewHeaderStrip) {
      return undefined;
    }
    return {
      ...actionContext,
      onNavigateTab: actionContext?.onNavigateTab
        ? (tab, opts) => {
            dismiss();
            if (opts !== undefined) actionContext.onNavigateTab?.(tab, opts);
            else actionContext.onNavigateTab?.(tab);
          }
        : undefined,
      onTriggerBriefing:
        onTriggerBriefing || actionContext?.onTriggerBriefing
          ? async (mode) => {
              await handleRunBriefing(mode ?? 'auto');
            }
          : undefined,
      onTriggerWeeklyReview: effectiveReviewTrigger,
      connectorSummary: actionContext?.connectorSummary
        ? {
            ...actionContext.connectorSummary,
            briefingBusy:
              briefingBusy || Boolean(actionContext.connectorSummary.briefingBusy)
          }
        : undefined,
      suppressBriefingBar: showJarvisHeaderStrip,
      suppressReviewBar: showReviewHeaderStrip
    };
  }, [
    actionContext,
    briefingBusy,
    dismiss,
    effectiveReviewTrigger,
    onTriggerBriefing,
    showJarvisHeaderStrip,
    showReviewHeaderStrip
  ]);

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
      const activeEl = event.target instanceof HTMLElement ? event.target : null;
      const inInlineInput = Boolean(
        activeEl &&
          activeEl !== search.current &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.tagName === 'SELECT' ||
            activeEl.isContentEditable)
      );
      if (event.key === 'Escape') {
        event.preventDefault();
        if (inInlineInput && activeEl) {
          activeEl.blur();
          return;
        }
        if (choosing) {
          setChoosing(false);
          trigger.current?.focus();
        } else if (keyword) {
          setKeyword('');
          search.current?.focus();
        } else {
          onClose();
        }
      } else if (
        event.key === '/' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !inInlineInput &&
        event.target !== search.current
      ) {
        event.preventDefault();
        search.current?.focus();
      } else if (event.key === 'Tab') {
        const controls = panel.querySelectorAll<HTMLElement>(
          'button:enabled, input:enabled, textarea:enabled, select:enabled, a[href], [tabindex="0"]'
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
  const isCustomPack = pack.manifest.category === 'custom';
  const resolvedPackAesthetic = resolvePackAesthetic(pack.manifest);
  const customCabinBadge =
    isCustomPack &&
    pack.manifest.aesthetic?.badgeLabel?.trim() &&
    pack.manifest.aesthetic.badgeLabel.trim() !== '定制模块'
      ? pack.manifest.aesthetic.badgeLabel.trim()
      : null;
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
        className={`cz-drawer cz-cabin-drawer${isCustomPack ? ' is-custom-cabin' : ''}`}
        data-pack-category={pack.manifest.category}
        data-aesthetic-style={resolvedPackAesthetic.style}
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
                        {renderCabinPackMark(item)}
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
              {pack.source === 'custom' && (
                <div className="cabin-intro-kicker">
                  <small>AI 自造板块</small>
                  {customCabinBadge && (
                    <span className="cabin-custom-badge-pill">{customCabinBadge}</span>
                  )}
                </div>
              )}
              {pack.source === 'installed' && <small>扩展包</small>}
              {pack.source === 'plugin' && <small>外部板块</small>}
              <h2><span className={!initialCardId ? 'cabin-subject' : undefined}>{packTitle}</span></h2>
              {query
                ? <p role="status">找到 {filteredCards.length} 张卡片</p>
                : <p>{isCustomPack ? resolvedPackAesthetic.headerSubtitle : pack.manifest.description}</p>}
            </div>
            {!query && (
              <div className="cabin-art" aria-hidden="true">
                {portrait
                  ? <img src={portrait} alt="" width="420" height="250" />
                  : renderCabinPackMark(pack, 'hero')}
              </div>
            )}
          </div>

          {!query && pack.manifest.id === 'core-jarvis' && (
            <div className="cabin-jarvis-strip" role="region" aria-label="贾维斯情报舱快捷操作">
              <div className="cabin-jarvis-strip-row">
                <div className="cabin-jarvis-status">
                  <span
                    className={`cabin-jarvis-dot${
                      (drawerActionContext?.connectorSummary?.configuredCount ?? 0) > 0
                        ? ' is-live'
                        : ''
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    已接入{' '}
                    <strong className="cz-mono-num">
                      {drawerActionContext?.connectorSummary?.configuredCount ?? 0}
                    </strong>{' '}
                    个数据源 · 已同步{' '}
                    <strong className="cz-mono-num">
                      {drawerActionContext?.connectorSummary?.totalDocs ?? 0}
                    </strong>{' '}
                    篇文档
                  </span>
                </div>
                <div className="cabin-jarvis-actions">
                  {drawerActionContext?.onNavigateTab && (
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      onClick={() => drawerActionContext.onNavigateTab?.('connectors')}
                    >
                      <Plug size={14} />
                      <span>配置数据源</span>
                    </button>
                  )}
                  {(onTriggerBriefing || actionContext?.onTriggerBriefing) && (
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact is-primary"
                      disabled={briefingBusy}
                      onClick={() => void handleRunBriefing('auto')}
                    >
                      {briefingBusy ? (
                        <Loader2 size={14} className="cz-spin" />
                      ) : (
                        <Sparkles size={14} />
                      )}
                      <span>{briefingBusy ? '正在生成晨报…' : '立即生成晨报'}</span>
                    </button>
                  )}
                </div>
              </div>
              {briefingNotice && (
                <div
                  className={`cabin-jarvis-toast${briefingNotice.kind === 'error' ? ' is-error' : ''}`}
                  role="status"
                >
                  {briefingNotice.text}
                </div>
              )}
            </div>
          )}

          {showDomainActionStrip && (
            <PackCabinActionStrip
              pack={pack}
              profileConstraints={drawerActionContext?.profileConstraints}
              enabledPackIds={drawerActionContext?.enabledPackIds}
              onMutateCard={onMutateCard}
              onSaveConstraints={onSaveConstraints}
              onTriggerWeeklyReview={effectiveReviewTrigger}
              reviewBusy={drawerActionContext?.reviewBusy}
              onSplitToFocus={drawerActionContext?.onSplitToFocus}
              onAddMissingIngredientsToGrocery={
                drawerActionContext?.onAddMissingIngredientsToGrocery
              }
              onNavigateTab={drawerActionContext?.onNavigateTab}
            />
          )}

          {!query &&
            plugin &&
            plugin.workspaceSrc &&
            plugin.effectiveWorkspace?.kind !== 'molds' && (
              <PluginWorkspaceHost
                plugin={plugin}
                pack={pack}
                variant="drawer"
                onOpenPluginManager={onOpenPluginManager}
                onOpenFullCabin={
                  onOpenPluginCabin
                    ? (pid) => {
                        dismiss();
                        onOpenPluginCabin(pid);
                      }
                    : undefined
                }
              />
            )}

          {filteredCards.length === 0 && (
            <div className="cabin-empty">
              <SearchX size={28} />
              <strong>没有找到匹配的卡片</strong>
              <button type="button" onClick={clearSearch}>查看全部卡片</button>
            </div>
          )}
          <div className="cabin-cards">
            {filteredCards.map(card => {
              const Icon = getCardIcon(card);
              const cardIndex = pack.manifest.cards.findIndex((c) => c.id === card.id);
              const cardDef = cardIndex >= 0 ? pack.manifest.cards[cardIndex] : undefined;
              const resolvedCardAesthetic = resolveCardAesthetic(
                {
                  id: card.id,
                  title: card.title,
                  mold: card.mold,
                  eyebrow: cardDef?.eyebrow,
                  tone: cardDef?.tone,
                  subtitle: card.subtitle ?? cardDef?.subtitle
                },
                {
                  index: cardIndex >= 0 ? cardIndex : 0,
                  packCategory: pack.manifest.category,
                  packAestheticStyle: resolvedPackAesthetic.style
                }
              );
              const hint = query && card.description?.toLowerCase().includes(query)
                ? card.description : card.subtitle || cardDef?.subtitle || card.description;
              return (
                <section
                  key={card.id}
                  className={`cz-cabin-card${isCustomPack ? ' is-custom-cabin-card' : ''}`}
                  data-pack-category={pack.manifest.category}
                  data-aesthetic-style={resolvedPackAesthetic.style}
                  data-card-tone={resolvedCardAesthetic.tone}
                >
                  <div className="cabin-heading">
                    {isCustomPack && (
                      <div className="cabin-card-eyebrow-row">
                        <span className="cabin-card-eyebrow">{resolvedCardAesthetic.eyebrow}</span>
                        <span className="cabin-card-mold-pill">{resolvedCardAesthetic.roleLabel}</span>
                      </div>
                    )}
                    <h3>
                      {fromCard && card.id === initialCardId
                        ? renderCabinPackMark(pack)
                        : <Icon size={21} aria-hidden="true" />}
                      <span className={card.id === initialCardId ? 'cabin-subject' : undefined}>{card.title}</span>
                    </h3>
                    {hint && <p title={card.description}>{hint}</p>}
                  </div>
                  <MoldRenderer
                    packId={pack.manifest.id}
                    card={card}
                    compact={false}
                    aestheticContext={{
                      packCategory: pack.manifest.category,
                      aestheticStyle: resolvedPackAesthetic.style,
                      cardTone: resolvedCardAesthetic.tone,
                      packName: packTitle
                    }}
                    onToggleItem={onToggleItem}
                    onMutateCard={onMutateCard}
                    actionContext={drawerActionContext}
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
                    {target ? renderCabinPackMark(target) : <PackMark id={link.targetPackId} />}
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
