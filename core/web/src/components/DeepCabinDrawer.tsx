import { useMobileLayout } from '../hooks/useMobileLayout.js';
import { usePackSwipe } from '../hooks/usePackSwipe.js';
import { SheetHandle } from './SheetHandle.js';
import { transitionCabin, type CabinOrigin } from './cabinMotion.js';
import { PackMark } from './PackMark.js';
import {
  PackCabinActionStrip,
  hasPackCabinActionStrip,
  type ProfileConstraintsValue
} from './PackCabinActionStrip.js';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarDays, ChartNoAxesCombined, ChartPie, Check, ChevronDown,
  Coffee, CookingPot, Dumbbell, Ellipsis, GalleryHorizontalEnd, LayoutGrid, ListChecks, Maximize2, NotebookPen,
  Search, SearchX, Timer, X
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
  type PluginAccessTier,
  type ResolvedPlugin
} from '../../../schema/plugin.js';
import type { MemberAccountStatusSnapshot } from '../../../member/types.js';
import type { ResolvedCard, ResolvedPack } from '../../../schema/workbench.js';
import { PluginAiActionBar } from './PluginAiActionBar.js';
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
  allPlugins?: ResolvedPlugin[];
  activeFullScreenPluginId?: string | null;
  cacheEpoch?: number;
  initialCardId?: string;
  origin?: CabinOrigin;
  energyTick?: number;
  vaultSessionToken?: string | null;
  vaultTick?: number;
  onVaultSessionTokenChange?: (token: string | null) => void;
  onBillsPolicySync?: (summary: { billsCount: number; allowAiRead: boolean }) => void;
  onClose: () => void;
  onSwitchPack: (packId: string) => void;
  onOpenPluginCabin?: (pluginId: string) => void;
  onOpenPluginManager?: () => void;
  onOpenNotifications?: () => void;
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
  memberStatus?: MemberAccountStatusSnapshot | null;
  memberAccessTier?: PluginAccessTier;
  resolveMemberAccessTier?: (pluginId: string) => PluginAccessTier | undefined;
  onOpenMemberAccess?: (opts: {
    mode: 'login' | 'upgrade' | 'account';
    targetPlugin?: { id: string; name: string; accessTier: PluginAccessTier };
  }) => void;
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

const HIDE_DRAWER_SUMMARY_BUILTIN_KEYS = new Set([
  'memo-board',
  'local-ledger',
  'obsidian-notes'
]);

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
  allPlugins,
  activeFullScreenPluginId = null,
  cacheEpoch = 0,
  initialCardId,
  origin,
  energyTick = 0,
  vaultSessionToken = null,
  vaultTick = 0,
  onVaultSessionTokenChange,
  onBillsPolicySync,
  onClose: dismiss,
  onSwitchPack,
  onOpenPluginCabin,
  onOpenPluginManager,
  onOpenNotifications,
  onDataMutated,
  onToggleItem,
  onMutateCard,
  actionContext,
  onTriggerWeeklyReview,
  onSaveConstraints,
  onTriggerQuickPrompt,
  memberStatus = null,
  memberAccessTier,
  resolveMemberAccessTier,
  onOpenMemberAccess
}) => {
  const [keyword, setKeyword] = useState('');
  const [choosing, setChoosing] = useState(false);
  const mobile = useMobileLayout();
  const drawer = useRef<HTMLElement>(null);
  const switcher = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const paneRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const paneScrollTops = useRef<Map<string, number>>(new Map());
  const prevKeywordRef = useRef('');
  const pluginFallbackCacheRef = useRef<Map<string, ResolvedPlugin>>(new Map());
  const pluginToolsIdPrefix = React.useId();
  const isOpen = !!pack;
  const activePackId = pack?.manifest.id ?? null;
  const onClose = () => transitionCabin(origin, 'close', dismiss);
  const currentIndex = allPacks.findIndex(item => item.manifest.id === activePackId);

  if (pack && plugin && plugin.id === pack.manifest.id) {
    pluginFallbackCacheRef.current.set(pack.manifest.id, plugin);
  }

  // Append-only keep-alive list of visited drawer packs (never reordered so iframes never reload).
  const [visitedPackIds, setVisitedPackIds] = useState<string[]>(() =>
    activePackId ? [activePackId] : []
  );

  const prevCacheEpochRef = useRef(cacheEpoch);
  useEffect(() => {
    if (prevCacheEpochRef.current === cacheEpoch) return;
    prevCacheEpochRef.current = cacheEpoch;
    paneScrollTops.current.clear();
    pluginFallbackCacheRef.current.clear();
    setVisitedPackIds(activePackId ? [activePackId] : []);
  }, [cacheEpoch, activePackId]);

  const packById = useMemo(() => {
    const map = new Map<string, ResolvedPack>();
    for (const item of allPacks) {
      map.set(item.manifest.id, item);
    }
    if (pack) {
      map.set(pack.manifest.id, pack);
    }
    return map;
  }, [allPacks, pack]);

  const pluginById = useMemo(() => {
    const map = new Map<string, ResolvedPlugin>();
    if (allPlugins) {
      for (const p of allPlugins) {
        map.set(p.id, p);
      }
    }
    if (plugin) {
      map.set(plugin.id, plugin);
    }
    return map;
  }, [allPlugins, plugin]);

  // Keep visitedPackIds synchronized: append newly opened packs, evict disabled/removed packs
  // or any plugin promoted to full-screen cabin (single-instance ownership per pluginId).
  useEffect(() => {
    setVisitedPackIds((prev) => {
      const next = prev.filter((id) => {
        if (id === activePackId) return true;
        if (!packById.has(id)) return false;
        if (activeFullScreenPluginId && id === activeFullScreenPluginId) return false;
        const matchedPlugin = pluginById.get(id);
        if (matchedPlugin && !matchedPlugin.enabled) return false;
        return true;
      });
      if (activePackId && !next.includes(activePackId)) {
        next.push(activePackId);
      }
      if (next.length === prev.length && next.every((id, idx) => id === prev[idx])) {
        return prev;
      }
      return next;
    });
  }, [activePackId, packById, pluginById, activeFullScreenPluginId]);

  // Synchronously include activePackId on its first render (always appended at the end)
  // and exclude disabled/promoted packs immediately so DOM order never shifts.
  const mountedPacks = useMemo(() => {
    const ids: string[] = [];
    for (const id of visitedPackIds) {
      if (id !== activePackId) {
        if (!packById.has(id)) continue;
        if (activeFullScreenPluginId && id === activeFullScreenPluginId) continue;
        const matchedPlugin = pluginById.get(id);
        if (matchedPlugin && !matchedPlugin.enabled) continue;
      }
      ids.push(id);
    }
    if (activePackId && !ids.includes(activePackId)) {
      ids.push(activePackId);
    }
    return ids
      .map((id) => packById.get(id))
      .filter((item): item is ResolvedPack => Boolean(item));
  }, [visitedPackIds, activePackId, packById, pluginById, activeFullScreenPluginId]);

  const switchTo = (id: string) => {
    setChoosing(false);
    trigger.current?.focus({ preventScroll: true });
    if (id === activePackId) return;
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
  }, [activePackId]);

  const showReviewHeaderStrip =
    keyword.trim().length === 0 && activePackId === 'core-review';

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
    if (prevKeywordRef.current === keyword) return;
    prevKeywordRef.current = keyword;
    if (activePackId) {
      const activePane = paneRefs.current.get(activePackId);
      if (activePane) activePane.scrollTop = 0;
    }
  }, [keyword, activePackId]);

  // Restore saved scrollTop when switching back to or reopening a cached pack pane.
  useLayoutEffect(() => {
    if (!isOpen || !activePackId) return;
    const activePane = paneRefs.current.get(activePackId);
    if (!activePane) return;
    const saved = paneScrollTops.current.get(activePackId);
    if (typeof saved === 'number' && activePane.scrollTop !== saved) {
      activePane.scrollTop = saved;
    }
  }, [isOpen, activePackId]);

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
        const hasOpenPopover = Array.from(panel.querySelectorAll('.cz-plugin-tools')).some((el) => {
          try {
            return el.matches(':popover-open');
          } catch {
            return false;
          }
        });
        if (hasOpenPopover) return;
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
        )).filter(
          (el) => !el.closest('[hidden], [inert], [aria-hidden="true"], [popover]:not(:popover-open)')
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

  const hasCachedWorkspacePack = useMemo(
    () =>
      mountedPacks.some((entryPack) => {
        const entryPlugin =
          pluginById.get(entryPack.manifest.id) ??
          pluginFallbackCacheRef.current.get(entryPack.manifest.id) ??
          null;
        return hasDedicatedPluginWorkspace(entryPlugin);
      }),
    [mountedPacks, pluginById]
  );

  // When closed, keep the parked DOM alive whenever any dedicated workspace (external iframe or
  // built-in workspace) is cached so closing & reopening never reloads or discards its state.
  // Pure mold-card packs restore their scroll position via paneScrollTops and unmount cleanly.
  if (mountedPacks.length === 0 || (!isOpen && !hasCachedWorkspacePack)) return null;

  const activePack = pack;
  const activePlugin = activePack
    ? pluginById.get(activePack.manifest.id) ??
      (plugin?.id === activePack.manifest.id ? plugin : null) ??
      pluginFallbackCacheRef.current.get(activePack.manifest.id) ??
      null
    : null;
  const packTitle = activePack ? activePack.customTitle || activePack.manifest.name : '';
  const activeWorkspace = hasDedicatedPluginWorkspace(activePlugin)
    ? activePlugin ?? null
    : null;
  const activeToolsId = activePack ? `${pluginToolsIdPrefix}-${activePack.manifest.id}` : undefined;
  const workspaceTitle =
    activePack && activeWorkspace && (
      <>
        {renderCabinPackMark(activePack)}
        <span className="cabin-workspace-title">{packTitle}</span>
      </>
    );
  const isKanbanCabin = Boolean(
    activePack &&
      activePack.manifest.id === 'core-focus' &&
      activePack.cards.length === 1 &&
      activePack.cards[0].mold === 'checklist-card'
  );
  const fromCard = origin?.kind === 'card';
  const isCustomPack = activePack?.manifest.category === 'custom';
  const resolvedActivePackAesthetic = activePack
    ? resolvePackAesthetic(activePack.manifest)
    : null;
  const clearSearch = () => {
    setKeyword('');
    search.current?.focus();
  };

  return (
    <div
      className={isOpen ? 'cz-backdrop cabin-overlay' : 'cz-cabin-drawer-parked'}
      data-origin={isOpen ? origin?.kind : undefined}
      style={isOpen ? origin?.style : { visibility: 'hidden' }}
      role={isOpen ? 'dialog' : undefined}
      aria-modal={isOpen ? 'true' : undefined}
      aria-label={isOpen ? `${packTitle}深度分舱` : undefined}
      aria-hidden={!isOpen || undefined}
      inert={!isOpen || undefined}
      onClick={isOpen ? onClose : undefined}
    >
      <aside
        ref={drawer}
        className={`cz-drawer cz-cabin-drawer${isCustomPack ? ' is-custom-cabin' : ''}${
          isOpen ? '' : ' is-parked'
        }`}
        data-pack-category={activePack?.manifest.category}
        data-aesthetic-style={resolvedActivePackAesthetic?.style}
        data-kanban-cabin={isKanbanCabin ? 'true' : undefined}
        data-workspace={activeWorkspace ? 'true' : undefined}
        style={activePack ? packColor(activePack) : undefined}
        tabIndex={isOpen ? -1 : undefined}
        onClick={event => event.stopPropagation()}
        onPointerDown={event => {
          if (!switcher.current?.contains(event.target as Node)) setChoosing(false);
        }}
      >
        {isOpen && activePack && (
          <>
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
                        const current = item.manifest.id === activePack.manifest.id;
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
              ) : activeWorkspace && <div className="cabin-workspace-label">{workspaceTitle}</div>}

              <div className="cabin-search">
                <Search size={17} aria-hidden="true" />
                <input
                  ref={search}
                  type="search"
                  placeholder={mobile ? '搜索板块' : '搜索当前板块'}
                  value={keyword}
                  onChange={event => setKeyword(event.target.value)}
                  aria-label="关键词筛选分舱卡片"
                  aria-keyshortcuts="/"
                />
                {keyword ? (
                  <button type="button" aria-label="清空搜索" onClick={clearSearch}><X size={15} /></button>
                ) : !(activeWorkspace && onOpenPluginCabin) && (
                  <kbd aria-hidden="true">/</kbd>
                )}
              </div>
              <PluginAiActionBar
                plugin={activePlugin}
                pack={activePack}
                variant="toolbar"
                ariaLabel={`${packTitle} AI 快捷指令`}
                onTriggerQuickPrompt={onTriggerQuickPrompt}
              />
              <div className="cabin-tools-end">
                {activeWorkspace && !query && activeToolsId && (
                  <button
                    type="button"
                    className="cabin-workspace-action"
                    title="插件操作"
                    aria-label="插件操作"
                    popoverTarget={activeToolsId}
                  >
                    <Ellipsis size={19} aria-hidden="true" />
                  </button>
                )}
                {activeWorkspace && onOpenPluginCabin && (
                  <button
                    type="button"
                    className="cabin-fullscreen"
                    title="全屏打开"
                    aria-label="全屏打开"
                    onClick={() => {
                      dismiss();
                      onOpenPluginCabin(activeWorkspace.id);
                    }}
                  >
                    <Maximize2 size={16} aria-hidden="true" />
                  </button>
                )}
                <button type="button" className="cabin-close" aria-label="关闭分舱" onClick={onClose}>
                  <X size={19} />
                </button>
              </div>
            </header>
          </>
        )}

        <div className="cabin-panes-stage" {...(isOpen ? swipe : undefined)}>
          {mountedPacks.map((entryPack) => {
            const entryId = entryPack.manifest.id;
            const isPaneActive = isOpen && entryId === activePackId;
            const paneQuery = isPaneActive ? query : '';
            const entryPlugin =
              pluginById.get(entryId) ??
              pluginFallbackCacheRef.current.get(entryId) ??
              null;
            const entryWorkspace = hasDedicatedPluginWorkspace(entryPlugin)
              ? entryPlugin ?? null
              : null;
            const entryTitle = entryPack.customTitle || entryPack.manifest.name;
            const entryToolsId = `${pluginToolsIdPrefix}-${entryId}`;
            const entryHideSummaryCards = Boolean(
              entryWorkspace?.effectiveWorkspace?.builtinKey &&
                HIDE_DRAWER_SUMMARY_BUILTIN_KEYS.has(entryWorkspace.effectiveWorkspace.builtinKey)
            );
            const entryIsKanban =
              entryId === 'core-focus' &&
              entryPack.cards.length === 1 &&
              entryPack.cards[0].mold === 'checklist-card';
            const entryPortrait = entryIsKanban ? undefined : portraits.get(entryId);
            const entryIsCustom = entryPack.manifest.category === 'custom';
            const entryAesthetic = resolvePackAesthetic(entryPack.manifest);
            const entryCustomBadge =
              entryIsCustom &&
              entryPack.manifest.aesthetic?.badgeLabel?.trim() &&
              entryPack.manifest.aesthetic.badgeLabel.trim() !== '定制模块'
                ? entryPack.manifest.aesthetic.badgeLabel.trim()
                : null;
            const entryShowDomainStrip =
              paneQuery.length === 0 && hasPackCabinActionStrip(entryId);
            const entryInitialCardId = isPaneActive ? initialCardId : undefined;
            const entryFilteredCards = (() => {
              const cards = entryPack.cards.filter(({ title, subtitle, description, data }) =>
                !paneQuery ||
                JSON.stringify({ title, subtitle, description, data }).toLowerCase().includes(paneQuery)
              );
              const idx = cards.findIndex((card) => card.id === entryInitialCardId);
              if (idx > 0) cards.unshift(...cards.splice(idx, 1));
              return cards;
            })();
            const entryMemberAccessTier =
              resolveMemberAccessTier?.(entryId) ??
              (entryId === activePackId ? memberAccessTier : undefined);

            return (
              <div
                key={entryId}
                ref={(el) => {
                  if (el) paneRefs.current.set(entryId, el);
                  else paneRefs.current.delete(entryId);
                }}
                className={
                  isPaneActive
                    ? 'cz-panel-body cabin-content is-active'
                    : 'cabin-content is-inactive'
                }
                data-drawer-pack={entryId}
                style={isPaneActive ? packColor(entryPack) : { ...packColor(entryPack), visibility: 'hidden' }}
                aria-hidden={!isPaneActive || undefined}
                inert={!isPaneActive || undefined}
                onScroll={(event) => {
                  if (isPaneActive) {
                    paneScrollTops.current.set(entryId, event.currentTarget.scrollTop);
                  }
                }}
              >
                {entryWorkspace ? (
                  paneQuery && (
                    <p className="cabin-workspace-results" role="status">
                      找到 {entryFilteredCards.length} 张卡片
                    </p>
                  )
                ) : (
                  <div className={`cabin-intro${paneQuery ? ' is-searching' : ''}`}>
                    <div>
                      {entryPack.source === 'custom' && (
                        <div className="cabin-intro-kicker">
                          <small>AI 自造板块</small>
                          {entryCustomBadge && (
                            <span className="cabin-custom-badge-pill">{entryCustomBadge}</span>
                          )}
                        </div>
                      )}
                      {entryPack.source === 'installed' && <small>扩展包</small>}
                      {entryPack.source === 'plugin' && <small>外部板块</small>}
                      <h2>
                        <span className={isPaneActive && !entryInitialCardId ? 'cabin-subject' : undefined}>
                          {entryTitle}
                        </span>
                      </h2>
                      {paneQuery
                        ? <p role="status">找到 {entryFilteredCards.length} 张卡片</p>
                        : <p>{entryIsCustom ? entryAesthetic.headerSubtitle : entryPack.manifest.description}</p>}
                    </div>
                    {!paneQuery && (
                      <div
                        className={`cabin-art${entryIsKanban ? ' is-compact-buddy' : ''}`}
                        aria-hidden="true"
                      >
                        {entryPortrait
                          ? <img src={entryPortrait} alt="" width="420" height="250" />
                          : renderCabinPackMark(entryPack, 'hero')}
                      </div>
                    )}
                  </div>
                )}

                {entryShowDomainStrip && (
                  <PackCabinActionStrip
                    pack={entryPack}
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

                {entryWorkspace && (
                  <div
                    className={`cabin-workspace-frame${paneQuery ? ' is-search-hidden' : ''}`}
                    data-workspace-flow={
                      entryWorkspace.effectiveWorkspace?.kind === 'builtin' &&
                      entryWorkspace.effectiveWorkspace.builtinKey !== 'obsidian-notes'
                        ? 'scroll'
                        : undefined
                    }
                    aria-hidden={Boolean(paneQuery) || undefined}
                    inert={Boolean(paneQuery) || undefined}
                    style={paneQuery ? { visibility: 'hidden' } : undefined}
                  >
                    <PluginWorkspaceHost
                      plugin={entryWorkspace}
                      pack={entryPack}
                      variant="drawer"
                      isActive={isPaneActive && !paneQuery}
                      toolsPopoverId={entryToolsId}
                      energyTick={energyTick}
                      vaultSessionToken={vaultSessionToken}
                      vaultTick={vaultTick}
                      onVaultSessionTokenChange={onVaultSessionTokenChange}
                      onBillsPolicySync={onBillsPolicySync}
                      onOpenPluginManager={onOpenPluginManager}
                      onOpenNotifications={onOpenNotifications}
                      onDataMutated={onDataMutated}
                      onToggleItem={onToggleItem}
                      onMutateCard={onMutateCard}
                      onTriggerQuickPrompt={onTriggerQuickPrompt}
                      actionContext={drawerActionContext}
                      memberStatus={memberStatus}
                      memberAccessTier={entryMemberAccessTier}
                      onOpenMemberAccess={onOpenMemberAccess}
                    />
                  </div>
                )}
                {entryWorkspace &&
                  !paneQuery &&
                  entryPack.cards.length > 0 &&
                  !entryHideSummaryCards && (
                    <button
                      type="button"
                      className="cabin-summary-link"
                      onClick={() =>
                        paneRefs.current
                          .get(entryId)
                          ?.querySelector('.cabin-cards')
                          ?.scrollIntoView({ block: 'start' })
                      }
                    >
                      摘要卡片 · {entryPack.cards.length} <ChevronDown size={14} aria-hidden="true" />
                    </button>
                  )}

                {entryFilteredCards.length === 0 && (!entryWorkspace || paneQuery) && (
                  <div className="cabin-empty">
                    <SearchX size={28} />
                    <strong>没有找到匹配的卡片</strong>
                    <button type="button" onClick={clearSearch}>查看全部卡片</button>
                  </div>
                )}
                {(!entryWorkspace || Boolean(paneQuery) || !entryHideSummaryCards) && (
                  <div className="cabin-cards">
                    {entryFilteredCards.map(card => {
                      const Icon = getCardIcon(card);
                      const cardIndex = entryPack.manifest.cards.findIndex((c) => c.id === card.id);
                      const cardDef = cardIndex >= 0 ? entryPack.manifest.cards[cardIndex] : undefined;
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
                          packCategory: entryPack.manifest.category,
                          packAestheticStyle: entryAesthetic.style
                        }
                      );
                      const hint = paneQuery && card.description?.toLowerCase().includes(paneQuery)
                        ? card.description : card.subtitle || cardDef?.subtitle || card.description;
                      return (
                        <section
                          key={card.id}
                          className={`cz-cabin-card${entryIsCustom ? ' is-custom-cabin-card' : ''}`}
                          data-pack-category={entryPack.manifest.category}
                          data-aesthetic-style={entryAesthetic.style}
                          data-card-tone={resolvedCardAesthetic.tone}
                        >
                          <div className="cabin-heading">
                            {entryIsCustom && (
                              <div className="cabin-card-eyebrow-row">
                                <span className="cabin-card-eyebrow">{resolvedCardAesthetic.eyebrow}</span>
                                <span className="cabin-card-mold-pill">{resolvedCardAesthetic.roleLabel}</span>
                              </div>
                            )}
                            <h3>
                              {fromCard && isPaneActive && card.id === entryInitialCardId
                                ? renderCabinPackMark(entryPack)
                                : <Icon size={21} aria-hidden="true" />}
                              <span
                                className={
                                  isPaneActive && card.id === entryInitialCardId ? 'cabin-subject' : undefined
                                }
                              >
                                {card.title}
                              </span>
                            </h3>
                            {hint && <p title={card.description}>{hint}</p>}
                          </div>
                          <MoldRenderer
                            packId={entryPack.manifest.id}
                            card={card}
                            compact={false}
                            aestheticContext={{
                              packCategory: entryPack.manifest.category,
                              aestheticStyle: entryAesthetic.style,
                              cardTone: resolvedCardAesthetic.tone,
                              packName: entryTitle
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
            );
          })}
        </div>
      </aside>
    </div>
  );
};
