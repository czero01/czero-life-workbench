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
  Coffee, CookingPot, Dumbbell, Ellipsis, GalleryHorizontalEnd, LayoutGrid, ListChecks, Maximize2, NotebookPen,
  Search, SearchX, Sparkles, Timer, X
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
import {
  hasDedicatedPluginWorkspace,
  type ResolvedPlugin
} from '../../../schema/plugin.js';
import type { ResolvedCard, ResolvedPack } from '../../../schema/workbench.js';
import { PluginWorkspaceHost } from './PluginWorkspaceHost.js';
import '../styles/cabin-drawer.css';

export interface QuickPromptTriggerPayload {
  packId: string;
  packName: string;
  promptId: string;
  label: string;
  prompt: string;
}

export interface DeepCabinDrawerProps {
  pack: ResolvedPack | null;
  plugin?: ResolvedPlugin | null;
  allPacks: ResolvedPack[];
  initialCardId?: string;
  origin?: CabinOrigin;
  energyTick?: number;
  onClose: () => void;
  onSwitchPack: (packId: string) => void;
  onOpenPluginCabin?: (pluginId: string) => void;
  onOpenPluginManager?: () => void;
  onDataMutated?: () => void;
  onToggleItem: MoldToggleHandler;
  onMutateCard?: MoldMutationHandler;
  actionContext?: MoldActionContext;
  onTriggerWeeklyReview?: (opts?: {
    syncActivityToday?: boolean;
    syncOnly?: boolean;
  }) => Promise<string | void>;
  onSaveConstraints?: (patch: Partial<ProfileConstraintsValue>) => Promise<void>;
  onTriggerQuickPrompt?: (payload: QuickPromptTriggerPayload) => void;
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
  energyTick = 0,
  onClose: dismiss,
  onSwitchPack,
  onOpenPluginCabin,
  onOpenPluginManager,
  onDataMutated,
  onToggleItem,
  onMutateCard,
  actionContext,
  onTriggerWeeklyReview,
  onSaveConstraints,
  onTriggerQuickPrompt
}) => {
  const [keyword, setKeyword] = useState('');
  const [choosing, setChoosing] = useState(false);
  const drawer = useRef<HTMLElement>(null);
  const switcher = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pluginToolsId = React.useId();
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

  const showReviewHeaderStrip =
    keyword.trim().length === 0 && pack?.manifest.id === 'core-review';
  const showDomainActionStrip =
    keyword.trim().length === 0 &&
    Boolean(pack && hasPackCabinActionStrip(pack.manifest.id));
  const quickPrompts = useMemo(
    () =>
      (pack?.manifest.quickPrompts?.length
        ? pack.manifest.quickPrompts
        : plugin?.manifest.slots.quickPrompts) ?? [],
    [pack?.manifest.quickPrompts, plugin?.manifest.slots.quickPrompts]
  );

  const effectiveReviewTrigger =
    onTriggerWeeklyReview ?? actionContext?.onTriggerWeeklyReview;

  const drawerActionContext = useMemo<MoldActionContext | undefined>(() => {
    if (!actionContext && !effectiveReviewTrigger && !showReviewHeaderStrip) {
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
      onTriggerWeeklyReview: effectiveReviewTrigger,
      suppressReviewBar: showReviewHeaderStrip
    };
  }, [
    actionContext,
    dismiss,
    effectiveReviewTrigger,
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
        // Let the native popover close before handling Escape in the drawer.
        if (panel.querySelector('.cz-plugin-tools')?.matches(':popover-open')) return;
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
        const controls = Array.from(panel.querySelectorAll<HTMLElement>(
          'button:enabled, input:enabled, textarea:enabled, select:enabled, a[href], [tabindex="0"]'
        )).filter(el => !el.closest('[hidden], [popover]:not(:popover-open)'));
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
  const workspace = hasDedicatedPluginWorkspace(plugin)
    ? plugin ?? null
    : null;
  const workspaceTitle = workspace && (
    <>
      {renderCabinPackMark(pack)}
      <span className="cabin-workspace-title">{packTitle}</span>
    </>
  );
  const isKanbanCabin =
    pack.manifest.id === 'core-focus' &&
    pack.cards.length === 1 &&
    pack.cards[0].mold === 'checklist-card';
  const portrait = isKanbanCabin ? undefined : portraits.get(pack.manifest.id);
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
        data-kanban-cabin={isKanbanCabin ? 'true' : undefined}
        data-workspace={workspace ? 'true' : undefined}
        style={packColor(pack)}
        tabIndex={-1}
        onClick={event => event.stopPropagation()}
        onPointerDown={event => {
          if (!switcher.current?.contains(event.target as Node)) setChoosing(false);
        }}
      >
        <SheetHandle onClose={dismiss} />
        <header className="cabin-tools">
          {allPacks.length > 1 ? (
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
                {workspaceTitle ?? <><LayoutGrid size={16} /><span>切换板块</span></>}
                <ChevronDown size={14} />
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
          ) : workspace && <div className="cabin-workspace-label">{workspaceTitle}</div>}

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
            ) : !(workspace && onOpenPluginCabin) && (
              <kbd aria-hidden="true">/</kbd>
            )}
          </div>
          {workspace && !query && (
            <button
              type="button"
              className="cabin-workspace-action"
              title="插件操作"
              aria-label="插件操作"
              popoverTarget={pluginToolsId}
            >
              <Ellipsis size={19} aria-hidden="true" />
            </button>
          )}
          {workspace && onOpenPluginCabin && (
            <button
              type="button"
              className="cabin-fullscreen"
              title="全屏打开"
              aria-label="全屏打开"
              onClick={() => {
                dismiss();
                onOpenPluginCabin(workspace.id);
              }}
            >
              <Maximize2 size={16} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="cabin-close" aria-label="关闭分舱" onClick={onClose}>
            <X size={19} />
          </button>
        </header>

        <div className="cz-panel-body cabin-content" ref={content} key={pack.manifest.id} {...swipe}>
          {workspace ? (
            query && <p className="cabin-workspace-results" role="status">找到 {filteredCards.length} 张卡片</p>
          ) : (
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
              {!query && !isKanbanCabin && (
                <div className="cabin-art" aria-hidden="true">
                  {portrait
                    ? <img src={portrait} alt="" width="420" height="250" />
                    : renderCabinPackMark(pack, 'hero')}
                </div>
              )}
            </div>
          )}

          {!query && !workspace && quickPrompts.length > 0 && (
            <section
              className="cabin-quick-prompts"
              aria-label={`${packTitle} AI 快捷指令`}
            >
              <div className="cabin-quick-prompts-head">
                <span className="cabin-quick-prompts-kicker">
                  <Sparkles size={13} aria-hidden="true" />
                  <span>问问贾维斯</span>
                </span>
                <span className="cabin-quick-prompts-hint">点击后带入对话</span>
              </div>
              <div className="cabin-quick-prompts-list">
                {quickPrompts.map((qp) => (
                  <button
                    key={qp.id}
                    type="button"
                    className="cabin-quick-prompt-btn"
                    title={qp.description || qp.prompt}
                    onClick={() =>
                      onTriggerQuickPrompt?.({
                        packId: pack.manifest.id,
                        packName: packTitle,
                        promptId: qp.id,
                        label: qp.label,
                        prompt: qp.prompt
                      })
                    }
                  >
                    <span className="cabin-quick-prompt-copy">
                      <span className="cabin-quick-prompt-label">{qp.label}</span>
                      {qp.description && (
                        <span className="cabin-quick-prompt-desc">{qp.description}</span>
                      )}
                    </span>
                    <ArrowUpRight size={14} className="cabin-quick-prompt-arrow" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </section>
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

          {workspace && (
            <div
              className="cabin-workspace-frame"
              data-workspace-flow={
                workspace.effectiveWorkspace?.kind === 'builtin' &&
                workspace.effectiveWorkspace.builtinKey !== 'obsidian-notes'
                  ? 'scroll'
                  : undefined
              }
              hidden={!!query}
            >
              <PluginWorkspaceHost
                plugin={workspace}
                pack={pack}
                variant="drawer"
                toolsPopoverId={pluginToolsId}
                energyTick={energyTick}
                onOpenPluginManager={onOpenPluginManager}
                onDataMutated={onDataMutated}
                onToggleItem={onToggleItem}
                onMutateCard={onMutateCard}
                onTriggerQuickPrompt={onTriggerQuickPrompt}
                actionContext={drawerActionContext}
              />
            </div>
          )}
          {workspace &&
            !query &&
            pack.cards.length > 0 &&
            workspace.effectiveWorkspace?.builtinKey !== 'memo-board' && (
              <button
                type="button"
                className="cabin-summary-link"
                onClick={() => content.current?.querySelector('.cabin-cards')?.scrollIntoView({ block: 'start' })}
              >
                摘要卡片 · {pack.cards.length} <ChevronDown size={14} aria-hidden="true" />
              </button>
            )}

          {filteredCards.length === 0 && (!workspace || query) && (
            <div className="cabin-empty">
              <SearchX size={28} />
              <strong>没有找到匹配的卡片</strong>
              <button type="button" onClick={clearSearch}>查看全部卡片</button>
            </div>
          )}
          {(!workspace ||
            Boolean(query) ||
            workspace.effectiveWorkspace?.builtinKey !== 'memo-board') && (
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
          )}
        </div>
      </aside>
    </div>
  );
};
