import { carryCheck, settleCard } from './boardMotion.js';
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import {
  MoldRenderer,
  type MoldActionContext,
  type MoldMutationHandler,
  type MoldToggleHandler
} from '../../../molds/index.js';
import type { ChecklistPayload } from '../../../schema/molds.js';
import type { BentoCardPlacement, CardSize, Layout } from '../../../schema/layout.js';
import {
  resolveCardAesthetic,
  resolvePackAesthetic
} from '../../../schema/pack.js';
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, EyeOff, GripVertical, LayoutDashboard, Layers, Puzzle, Sparkles } from 'lucide-react';
import { defaultHomeCards } from './homePlacements.js';
import { PackMark } from './PackMark.js';
import type {
  CrossPackSynergyHint,
  ResolvedCard,
  ResolvedPack
} from '../../../schema/workbench.js';
import type { LayoutPatchPayload } from '../hooks/useWorkbench.js';

export interface BentoGridProps {
  layout: Layout;
  packs: ResolvedPack[];
  synergyHints: CrossPackSynergyHint[];
  onSelectPack: (packId: string, cardId: string | undefined, source: HTMLElement) => void;
  onToggleItem: MoldToggleHandler;
  onMutateCard?: MoldMutationHandler;
  actionContext?: MoldActionContext;
  onUpdateLayout?: (patch: LayoutPatchPayload) => Promise<void>;
  onOpenPackManager?: () => void;
  onAskJarvis?: () => void;
  attachedCount?: number;
}

interface BentoRenderItem {
  key: string;
  pack: ResolvedPack;
  card: ResolvedCard;
  size: CardSize;
  order: number;
}

interface ActivePointerDrag {
  key: string;
  width: number;
  initialX: number;
  initialY: number;
}

type CategoryFilter = 'all' | 'core' | 'life';

const CARD_SIZES: Array<{ value: CardSize; label: string }> = [
  { value: '1x1', label: '1×1' },
  { value: '2x1', label: '2×1' },
  { value: '2x2', label: '2×2' }
];

const DRAG_ACTIVATION_PX = 6;

function renderPackMark(pack: ResolvedPack): React.ReactNode {
  return (
    <PackMark
      id={pack.manifest.id}
      icon={pack.manifest.icon}
      iconAsset={pack.manifest.iconAsset}
      name={pack.customTitle || pack.manifest.name}
      description={pack.manifest.description}
      category={pack.manifest.category}
    />
  );
}

function isInteractiveDescendant(target: EventTarget | null, boundary: HTMLElement): boolean {
  let node = target instanceof Element ? target : null;
  while (node && node !== boundary) {
    if (node.getAttribute('data-drag-handle') === 'true') return false;
    const tag = node.tagName;
    if (
      tag === 'BUTTON' ||
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      tag === 'A' ||
      tag === 'LABEL' ||
      tag === 'FORM' ||
      node.hasAttribute('data-mold-interactive') ||
      node.getAttribute('contenteditable') === 'true' ||
      node.getAttribute('role') === 'checkbox' ||
      node.getAttribute('role') === 'button'
    ) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

export const BentoGrid: React.FC<BentoGridProps> = ({
  layout,
  packs,
  onSelectPack,
  onToggleItem,
  onMutateCard,
  actionContext,
  onUpdateLayout,
  onOpenPackManager,
  onAskJarvis,
  attachedCount
}) => {
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [editMode, setEditMode] = useState(false);
  // Moving keyed nodes can restart their staggered fade, briefly hiding entire rows.
  const [animateEntry, setAnimateEntry] = useState(true);

  // Tactile pointer drag-and-drop state
  const [dragSession, setDragSession] = useState<ActivePointerDrag | null>(null);
  const [dragOrderKeys, setDragOrderKeys] = useState<string[] | null>(null);
  const [gridToast, setGridToast] = useState<string | null>(null);

  const cardElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const trailingSlotElRef = useRef<HTMLDivElement | null>(null);
  const floatingPreviewRef = useRef<HTMLDivElement | null>(null);
  const flipRectsRef = useRef<Map<string, DOMRect> | null>(null);
  const dragSessionRef = useRef<ActivePointerDrag | null>(null);
  const dragOrderRef = useRef<string[] | null>(null);
  const cancelDragRef = useRef<(() => void) | null>(null);
  const finishButtonRef = useRef<HTMLButtonElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const lastSwapRef = useRef<{ key: string; at: number } | null>(null);
  const justDraggedRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      cancelDragRef.current?.();
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      document.body.classList.remove('cz-is-dragging-card');
    };
  }, []);

  const showToast = useCallback((message: string) => {
    setGridToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setGridToast(null);
    }, 2000);
  }, []);

  const packMap = useMemo(
    () => new Map(packs.map((p) => [p.manifest.id, p])),
    [packs]
  );
  const enabledSet = useMemo(
    () => new Set(layout.enabledPacks),
    [layout.enabledPacks]
  );

  const enabledPacks = useMemo(
    () =>
      layout.enabledPacks
        .map((id) => packMap.get(id))
        .filter((p): p is ResolvedPack => Boolean(p)),
    [layout.enabledPacks, packMap]
  );

  const baseItems = useMemo(() => {
    const list: BentoRenderItem[] = [];
    const placedKeys = new Set<string>();

    const sortedPlacements = [...layout.bentoCards].sort((a, b) => a.order - b.order);
    for (const placement of sortedPlacements) {
      if (placement.hidden || !enabledSet.has(placement.packId)) continue;
      const pack = packMap.get(placement.packId);
      if (!pack) continue;
      const card = pack.cards.find((c) => c.id === placement.cardId);
      if (!card) continue;
      const key = `${placement.packId}:${placement.cardId}`;
      if (placedKeys.has(key)) continue;
      placedKeys.add(key);
      list.push({
        key,
        pack,
        card,
        size: placement.size || card.defaultSize || '1x1',
        order: placement.order
      });
    }

    for (const packId of layout.enabledPacks) {
      const pack = packMap.get(packId);
      if (!pack) continue;
      const alreadyHasCard = list.some((i) => i.pack.manifest.id === packId);
      if (alreadyHasCard || layout.bentoCards.some(c => c.packId === packId)) continue;
      const chosen = defaultHomeCards(pack);
      for (const card of chosen) {
        const key = `${packId}:${card.id}`;
        list.push({
          key,
          pack,
          card,
          size: card.defaultSize || '1x1',
          order: list.length
        });
      }
    }
    return list;
  }, [layout.bentoCards, layout.enabledPacks, enabledSet, packMap]);

  // Apply live optimistic drag order while user is dragging
  const items = useMemo(() => {
    if (!dragOrderKeys) return baseItems;
    const byKey = new Map(baseItems.map((it) => [it.key, it]));
    const ordered: BentoRenderItem[] = [];
    for (const k of dragOrderKeys) {
      const found = byKey.get(k);
      if (found) {
        ordered.push(found);
        byKey.delete(k);
      }
    }
    for (const rest of byKey.values()) {
      ordered.push(rest);
    }
    return ordered;
  }, [baseItems, dragOrderKeys]);

  const hasCoreAndLife = useMemo(() => {
    const hasCore = items.some((i) => i.pack.manifest.category === 'core');
    const hasLife = items.some((i) => i.pack.manifest.category !== 'core');
    return hasCore && hasLife;
  }, [items]);

  useEffect(() => {
    if (!hasCoreAndLife) setCategoryFilter('all');
  }, [hasCoreAndLife]);

  const visibleItems = useMemo(() => {
    if (categoryFilter === 'all') return items;
    if (categoryFilter === 'core') {
      return items.filter((i) => i.pack.manifest.category === 'core');
    }
    return items.filter((i) => i.pack.manifest.category !== 'core');
  }, [items, categoryFilter]);

  const hiddenCabinCards = useMemo(() => {
    const visibleKeys = new Set(items.map((i) => i.key));
    const list: Array<{ pack: ResolvedPack; card: ResolvedCard }> = [];
    for (const pack of enabledPacks) {
      for (const card of pack.cards) {
        if (!visibleKeys.has(`${pack.manifest.id}:${card.id}`)) {
          list.push({ pack, card });
        }
      }
    }
    return list;
  }, [enabledPacks, items]);

  const captureFlipRects = useCallback(() => {
    const rects = new Map<string, DOMRect>();
    for (const [k, el] of cardElsRef.current.entries()) {
      if (el) {
        rects.set(k, el.getBoundingClientRect());
      }
    }
    flipRectsRef.current = rects;
  }, []);

  // Smooth FLIP layout transition whenever card order or sizes change
  useLayoutEffect(() => {
    const prevRects = flipRectsRef.current;
    if (!prevRects || prevRects.size === 0) return;
    flipRectsRef.current = null;

    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }

    const activeDragKey = dragSessionRef.current?.key ?? null;
    const animations: Animation[] = [];
    for (const [k, el] of cardElsRef.current) {
      const prev = prevRects.get(k);
      if (!prev || k === activeDragKey || !el.animate) continue;
      const next = el.getBoundingClientRect();
      const dx = prev.left - next.left;
      const dy = prev.top - next.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      animations.push(el.animate([
        { transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }
      ], { duration: 200, easing: 'cubic-bezier(.22,1,.36,1)' }));
    }
    return () => animations.forEach(animation => animation.cancel());
  }, [dragOrderKeys, baseItems, categoryFilter]);

  const persistBentoPlacements = useCallback(
    async (
      orderedKeys: string[],
      overrides?: { resize?: { key: string; size: CardSize }; hideKey?: string }
    ) => {
      if (!onUpdateLayout) return;
      const byKey = new Map(baseItems.map((it) => [it.key, it]));
      const nextPlacements: BentoCardPlacement[] = [];
      const emittedKeys = new Set<string>();
      let orderIdx = 0;

      for (const key of orderedKeys) {
        const item = byKey.get(key);
        if (!item) continue;
        emittedKeys.add(key);
        const isHidden = overrides?.hideKey === key;
        const size =
          overrides?.resize?.key === key ? overrides.resize.size : item.size;
        nextPlacements.push({
          packId: item.pack.manifest.id,
          cardId: item.card.id,
          size,
          order: orderIdx++,
          hidden: isHidden
        });
      }

      // Preserve previously hidden cards in layout.bentoCards
      for (const existing of layout.bentoCards) {
        const k = `${existing.packId}:${existing.cardId}`;
        if (emittedKeys.has(k)) continue;
        emittedKeys.add(k);
        nextPlacements.push({
          ...existing,
          order: orderIdx++
        });
      }

      try {
        await onUpdateLayout({ bentoCards: nextPlacements });
        if (!editMode) showToast('看板顺序已保存');
      } catch {
        showToast('布局保存失败，请重试');
      }
    },
    [baseItems, layout.bentoCards, onUpdateLayout, editMode, showToast]
  );

  // Only reorder visible slots so a filtered move never displaces another category.
  const visibleKeys = useMemo(() => new Set(visibleItems.map(item => item.key)), [visibleItems]);
  const moveVisible = useCallback((order: string[], from: number, to: number) => {
    const visible = order.filter(key => visibleKeys.has(key));
    const [moved] = visible.splice(from, 1);
    visible.splice(to, 0, moved);
    let index = 0;
    return order.map(key => visibleKeys.has(key) ? visible[index++] : key);
  }, [visibleKeys]);

  const reorderLive = useCallback(
    (activeKey: string, targetKey: string, allowMoveToEnd = false) => {
      const current = dragOrderRef.current ?? baseItems.map((i) => i.key);
      const visible = current.filter(key => visibleKeys.has(key));
      const fromIdx = visible.indexOf(activeKey);
      const toIdx = allowMoveToEnd ? visible.length - 1 : visible.indexOf(targetKey);
      if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;

      const now = Date.now();
      if (
        lastSwapRef.current &&
        lastSwapRef.current.key === targetKey &&
        now - lastSwapRef.current.at < 260
      ) {
        return;
      }

      captureFlipRects();
      const next = moveVisible(current, fromIdx, toIdx);
      lastSwapRef.current = { key: targetKey, at: now };
      dragOrderRef.current = next;
      setDragOrderKeys(next);
    },
    [baseItems, captureFlipRects, moveVisible, visibleKeys]
  );

  const handleCardPointerDown = (e: React.PointerEvent<HTMLElement>, key: string) => {
    if (!onUpdateLayout || e.button !== 0 || e.isPrimary === false || cancelDragRef.current) return;
    const cardEl = e.currentTarget;
    if (isInteractiveDescendant(e.target, cardEl)) return;
    // Keep vertical swipes native, including over the card title and edit controls.
    const touch = e.pointerType === 'touch';
    if (touch && !(e.target instanceof Element && e.target.closest('[data-drag-handle]'))) return;

    const { clientX: startX, clientY: startY, pointerId } = e;
    const width = Math.min(268, cardEl.getBoundingClientRect().width, window.innerWidth - 24);
    let x = startX;
    let y = startY;
    let dragActive = false;
    let scrollFrame = 0;
    const previewBottom = finishButtonRef.current?.getBoundingClientRect().top || window.innerHeight;
    const previewPosition = () => ({
      initialX: Math.max(12, Math.min(x - width / 2, window.innerWidth - width - 12)),
      initialY: Math.max(8, Math.min(y - (touch ? 80 : 28), previewBottom - 68))
    });

    const updateHoverTarget = (clientX: number, clientY: number) => {
      const current = dragOrderRef.current ?? baseItems.map((i) => i.key);
      const fromIdx = current.indexOf(key);
      if (fromIdx === -1) return;

      // Check trailing empty drop slot first
      const trailingEl = trailingSlotElRef.current;
      if (trailingEl) {
        const tRect = trailingEl.getBoundingClientRect();
        if (
          clientX >= tRect.left &&
          clientX <= tRect.right &&
          clientY >= tRect.top &&
          clientY <= tRect.bottom
        ) {
          reorderLive(key, '__trailing__', true);
          return;
        }
      }

      // Ignore cards still animating through the pointer after a move.
      const activeRect = cardElsRef.current.get(key)?.getBoundingClientRect();
      if (activeRect && clientX >= activeRect.left && clientX <= activeRect.right &&
          clientY >= activeRect.top && clientY <= activeRect.bottom) return;

      for (const [candidateKey, el] of cardElsRef.current.entries()) {
        if (candidateKey === key || !el) continue;
        const cRect = el.getBoundingClientRect();
        if (
          clientX < cRect.left ||
          clientX > cRect.right ||
          clientY < cRect.top ||
          clientY > cRect.bottom
        ) {
          continue;
        }

        const toIdx = current.indexOf(candidateKey);
        if (toIdx === -1) continue;

        // Directional penetration check (avoids back-and-forth flicker when 1x1 swaps with 2x1)
        const movingForward = fromIdx < toIdx;
        const sameRow = activeRect
          ? Math.abs(activeRect.top - cRect.top) < Math.min(activeRect.height, cRect.height) * 0.5
          : false;

        if (sameRow) {
          const xRatio = (clientX - cRect.left) / Math.max(cRect.width, 1);
          if (movingForward && xRatio < 0.34) continue;
          if (!movingForward && xRatio > 0.66) continue;
        } else {
          const yRatio = (clientY - cRect.top) / Math.max(cRect.height, 1);
          if (movingForward && yRatio < 0.25) continue;
          if (!movingForward && yRatio > 0.75) continue;
        }

        reorderLive(key, candidateKey, false);
        break;
      }
    };

    // Continue sorting with a stationary finger near either edge. The phone dock
    // covers part of the viewport, so scrolling starts above it.
    const grid = cardEl.parentElement;
    const scrollEdge = () => {
      scrollFrame = 0;
      const bottom = finishButtonRef.current?.getBoundingClientRect().bottom || window.innerHeight;
      const edge = Math.min(80, bottom / 4);
      const speed = Math.min(1, Math.max(0, (y - bottom + edge) / edge))
        - Math.min(1, Math.max(0, (edge - y) / edge));
      if (!speed || (speed < 0 && grid && grid.getBoundingClientRect().top >= 0)) return;
      const before = window.scrollY;
      window.scrollBy({ top: Math.sign(speed) * Math.ceil(13 * speed ** 2), behavior: 'instant' });
      if (before === window.scrollY) return;
      updateHoverTarget(x, Math.min(y, bottom - 1));
      scrollFrame = window.requestAnimationFrame(scrollEdge);
    };

    const handlePointerMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      x = moveEvent.clientX;
      y = moveEvent.clientY;
      if (!dragActive) {
        if (Math.hypot(x - startX, y - startY) < DRAG_ACTIVATION_PX) return;
        dragActive = true;
        setAnimateEntry(false);
        const initialOrder = baseItems.map(i => i.key);
        dragOrderRef.current = initialOrder;
        setDragOrderKeys(initialOrder);
        lastSwapRef.current = null;
        document.body.classList.add('cz-is-dragging-card');
        const session = { key, width, ...previewPosition() };
        dragSessionRef.current = session;
        setDragSession(session);
      }
      if (floatingPreviewRef.current) {
        const { initialX, initialY } = previewPosition();
        floatingPreviewRef.current.style.transform = `translate3d(${initialX}px, ${initialY}px, 0)`;
      }
      updateHoverTarget(x, y);
      if (!scrollFrame) scrollFrame = window.requestAnimationFrame(scrollEdge);
    };

    const cleanupListeners = () => {
      cancelDragRef.current = null;
      window.cancelAnimationFrame(scrollFrame);
      window.removeEventListener('blur', cancelDrag);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      window.removeEventListener('keydown', handleKeyCancel);
    };

    const finishPointerDrag = async (cancelled: boolean) => {
      cleanupListeners();
      if (!dragActive) return;

      document.body.classList.remove('cz-is-dragging-card');
      const finalOrder = dragOrderRef.current ?? baseItems.map((i) => i.key);
      const originalOrder = baseItems.map((i) => i.key);
      const changed =
        !cancelled &&
        finalOrder.length === originalOrder.length &&
        finalOrder.some((k, idx) => k !== originalOrder[idx]);

      if (!cancelled) settleCard(cardEl);
      dragSessionRef.current = null;
      setDragSession(null);
      setDragOrderKeys(null);
      dragOrderRef.current = null;
      lastSwapRef.current = null;

      justDraggedRef.current = true;
      window.setTimeout(() => {
        justDraggedRef.current = false;
      }, 220);

      if (changed) {
        await persistBentoPlacements(finalOrder);
      }
    };

    const cancelDrag = () => void finishPointerDrag(true);
    const handlePointerUp = (event: PointerEvent) => {
      if (event.pointerId === pointerId) void finishPointerDrag(false);
    };
    const handlePointerCancel = (event: PointerEvent) => {
      if (event.pointerId === pointerId) cancelDrag();
    };
    const handleKeyCancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancelDrag();
    };

    cancelDragRef.current = cancelDrag;
    window.addEventListener('blur', cancelDrag);
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    window.addEventListener('keydown', handleKeyCancel);
  };

  const handleStepMove = async (key: string, delta: -1 | 1) => {
    const current = baseItems.map((i) => i.key);
    const idx = visibleItems.findIndex(item => item.key === key);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= visibleItems.length) return;
    captureFlipRects();
    await persistBentoPlacements(moveVisible(current, idx, nextIdx));
  };

  const handleResizeCard = async (key: string, nextSize: CardSize) => {
    captureFlipRects();
    const current = baseItems.map((i) => i.key);
    await persistBentoPlacements(current, { resize: { key, size: nextSize } });
  };

  const handleHideCard = async (key: string) => {
    captureFlipRects();
    const current = baseItems.map((i) => i.key);
    await persistBentoPlacements(current, { hideKey: key });
  };

  // A spare desktop cell can host shortcuts in normal mode.
  const exploreSpanCols = useMemo(() => {
    if (editMode || dragSession || categoryFilter !== 'all') return 0;
    const COLS = 3;
    const grid: boolean[][] = [];
    const ensureRow = (r: number) => {
      while (grid.length <= r) grid.push(new Array<boolean>(COLS).fill(false));
    };
    const canPlace = (r: number, c: number, w: number, h: number) => {
      if (c + w > COLS) return false;
      for (let dr = 0; dr < h; dr += 1) {
        ensureRow(r + dr);
        for (let dc = 0; dc < w; dc += 1) {
          if (grid[r + dr][c + dc]) return false;
        }
      }
      return true;
    };
    const occupy = (r: number, c: number, w: number, h: number) => {
      for (let dr = 0; dr < h; dr += 1) {
        ensureRow(r + dr);
        for (let dc = 0; dc < w; dc += 1) {
          grid[r + dr][c + dc] = true;
        }
      }
    };

    for (const item of visibleItems) {
      const w = item.size === '1x1' ? 1 : 2;
      const h = item.size === '2x2' ? 2 : 1;
      let placedRow = 0;
      let placedCol = 0;
      let found = false;
      for (let r = 0; !found; r += 1) {
        ensureRow(r);
        for (let c = 0; c <= COLS - w; c += 1) {
          if (canPlace(r, c, w, h)) {
            placedRow = r;
            placedCol = c;
            found = true;
            break;
          }
        }
      }
      occupy(placedRow, placedCol, w, h);
    }

    const lastRowIdx = grid.length - 1;
    let trailingOpenCols = 0;
    if (lastRowIdx >= 0) {
      const lastRow = grid[lastRowIdx];
      let c = COLS - 1;
      while (c >= 0 && !lastRow[c]) {
        trailingOpenCols += 1;
        c -= 1;
      }
    }

    return trailingOpenCols;
  }, [visibleItems, editMode, dragSession, categoryFilter]);

  const showExploreTile =
    !editMode &&
    !dragSession &&
    categoryFilter === 'all' &&
    visibleItems.length >= 2 &&
    exploreSpanCols >= 1 &&
    hiddenCabinCards.length > 0;

  const showTrailingSlot = dragSession
    ? visibleItems.at(-1)?.key !== dragSession.key
    : onOpenPackManager && !showExploreTile && exploreSpanCols > 0;

  const draggingItem = useMemo(
    () => (dragSession ? items.find((i) => i.key === dragSession.key) ?? null : null),
    [dragSession, items]
  );

  const toggleEditing = () => {
    cancelDragRef.current?.();
    // Compact phone cards expand on exit. Keep the first visible title in place.
    const anchor = editMode && window.matchMedia?.('(max-width: 720px)').matches
      ? visibleItems.map(item => cardElsRef.current.get(item.key))
          .find(el => el && el.getBoundingClientRect().top >= 0)
      : undefined;
    const top = anchor?.getBoundingClientRect().top;
    setAnimateEntry(false);
    setEditMode(!editMode);
    window.requestAnimationFrame(() => {
      if (anchor?.isConnected && top !== undefined && top < 140) {
        window.scrollBy({ top: anchor.getBoundingClientRect().top - top, behavior: 'instant' });
      }
      (editMode ? editButtonRef : finishButtonRef).current?.focus({ preventScroll: true });
    });
  };

  return (
    <main className={`cz-main${editMode ? ' is-arranging' : ''}`}>
      {/* Board filters and layout */}
      {(hasCoreAndLife || onUpdateLayout || onAskJarvis || onOpenPackManager) && (
        <div className="cz-desk-subbar">
          <div className="cz-desk-subbar-row">
            <div className="cz-subbar-left">
              <h2 className="board-title">我的看板 <span>{visibleItems.length}</span></h2>
              {hasCoreAndLife && (
                <div className="cz-editorial-tabs" role="tablist" aria-label="视图筛选">
                  {[
                    { id: 'all' as const, label: '全部' },
                    { id: 'core' as const, label: '专注' },
                    { id: 'life' as const, label: '生活' }
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={categoryFilter === tab.id}
                      className={`cz-editorial-tab${categoryFilter === tab.id ? ' is-active' : ''}`}
                      onClick={() => { captureFlipRects(); setCategoryFilter(tab.id); }}
                    >
                      <span>{tab.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="cz-subbar-right">
              {onAskJarvis && (
                <button className="board-action board-jarvis" data-tour="jarvis" type="button"
                  aria-label="打开贾维斯对话舱 (Cmd/Ctrl+K)" onClick={onAskJarvis}>
                  <Sparkles size={22} strokeWidth={1.8} /><span>贾维斯</span>
                  {!!attachedCount && <b>{attachedCount}</b>}
                </button>
              )}
              {onUpdateLayout && !editMode && (
                <button type="button" className="board-action board-arrange" data-tour="layout"
                  ref={editButtonRef} onClick={toggleEditing}>
                  <LayoutDashboard size={15} />
                  <span>网格编排</span>
                </button>
              )}
              {onOpenPackManager && (
                <button type="button" className="board-action add-pack" data-tour="packs" aria-haspopup="dialog" onClick={onOpenPackManager}>
                  <Puzzle size={17} />插件管理
                </button>
              )}
            </div>
          </div>

          {editMode && (
            <div className="cz-grid-edit-banner" role="status">
              <GripVertical size={16} aria-hidden="true" />
              拖动手柄或用箭头调整顺序，修改自动保存
            </div>
          )}
        </div>
      )}

      {visibleItems.length === 0 ? (
        <div className="cz-empty-state">
          打开「插件管理」启用插件，或选择要在首页展示的卡片。
        </div>
      ) : (
        <div className="cz-bento-grid-stage">
          <section
            className={`cz-bento-grid${editMode ? ' is-edit-mode' : ''}${
              dragSession ? ' is-dragging-active' : ''
            }`}
            aria-label="Bento 生活总览"
          >
            {visibleItems.map((item, index) => {
              const { pack, card, size, key } = item;
              const accentToken = pack.accentOverride ?? pack.manifest.accentToken;
              const packTitle = pack.customTitle || pack.manifest.name;
              const isDropSlot = dragSession?.key === key;
              const canDrag = Boolean(onUpdateLayout);
              const isCustomPack = pack.manifest.category === 'custom';
              const cardIndex = pack.manifest.cards.findIndex((c) => c.id === card.id);
              const cardDef = cardIndex >= 0 ? pack.manifest.cards[cardIndex] : undefined;
              const resolvedPackAesthetic = resolvePackAesthetic(pack.manifest);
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
              const cardSubtitle =
                card.subtitle ??
                cardDef?.subtitle ??
                (isCustomPack && cardIndex === 0
                  ? pack.manifest.aesthetic?.headerSubtitle?.trim() || undefined
                  : undefined);
              const customBadge =
                isCustomPack &&
                pack.manifest.aesthetic?.badgeLabel?.trim() &&
                pack.manifest.aesthetic.badgeLabel.trim() !== '定制模块' &&
                pack.manifest.aesthetic.badgeLabel.trim() !== packTitle
                  ? pack.manifest.aesthetic.badgeLabel.trim()
                  : null;

              const cardStyle = {
                '--cz-card-accent': `var(--cz-pack-${accentToken})`,
                '--cz-stagger-index': index,
                animation: animateEntry ? undefined : 'none'
              } as React.CSSProperties;

              return (
                <article
                  key={key}
                  ref={(el) => {
                    if (el) {
                      cardElsRef.current.set(key, el);
                    } else {
                      cardElsRef.current.delete(key);
                    }
                  }}
                  className={`bento-card size-${size} mold-${card.mold}${
                    isCustomPack ? ' is-custom-module' : ''
                  } tone-${resolvedCardAesthetic.tone} aesthetic-${resolvedPackAesthetic.style}${
                    isDropSlot ? ' is-drop-slot' : ''
                  }${editMode ? ' is-editable' : ''}`}
                  data-size={size}
                  data-artifact={card.mold}
                  data-pack={pack.manifest.id}
                  data-pack-category={pack.manifest.category}
                  data-aesthetic-style={resolvedPackAesthetic.style}
                  data-aesthetic-badge={resolvedPackAesthetic.badgeLabel}
                  data-card-tone={resolvedCardAesthetic.tone}
                  data-card-key={key}
                  style={cardStyle}
                  tabIndex={editMode ? undefined : 0}
                  role={editMode ? 'group' : 'region'}
                  aria-label={editMode ? card.title : `${packTitle} - ${card.title}`}
                  onPointerDown={(e) => handleCardPointerDown(e, key)}
                  onClickCapture={(e) => {
                    if (editMode || card.mold !== 'checklist-card' || !card.data) return;
                    const tasks = (card.data as ChecklistPayload).groups.flatMap(group => group.items);
                    if (tasks.length) {
                      const progress = (tasks.filter(item => item.checked).length + 1) / tasks.length;
                      carryCheck(e.currentTarget, e.target, progress);
                    }
                  }}
                  onClick={e => {
                    if (editMode || justDraggedRef.current) return;
                    if (isInteractiveDescendant(e.target, e.currentTarget)) return;
                    onSelectPack(pack.manifest.id, card.id, e.currentTarget);
                  }}
                  onKeyDown={(e) => {
                    if (editMode || e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectPack(pack.manifest.id, card.id, e.currentTarget);
                    }
                  }}
                >
                  {isDropSlot && (
                    <div className="cz-drop-slot-indicator" aria-hidden="true">
                      <span className="cz-drop-slot-badge">松开放在这里</span>
                      <span className="cz-drop-slot-size cz-mono-num">
                        {size.replace('x', ' × ')}
                      </span>
                    </div>
                  )}

                  {isCustomPack && !editMode && (
                    <div className="bento-card-accent-bar is-custom-bar" aria-hidden="true" />
                  )}

                  <div className="bento-card-inner">
                    {editMode ? (
                      <div className="bento-card-header">
                        {renderPackMark(pack)}
                        <h2 className="bento-card-title">{card.title}</h2>
                        <span className="cz-grid-drag-badge" data-drag-handle="true"
                          title="按住拖动换位" aria-hidden="true">
                          <GripVertical size={21} />
                        </span>
                      </div>
                    ) : isCustomPack ? (
                      <div className="bento-card-header is-custom-header">
                        {renderPackMark(pack)}
                        <div className="bento-card-header-stack">
                          <div className="bento-card-eyebrow-row">
                            <span className="bento-card-eyebrow">
                              {resolvedCardAesthetic.eyebrow}
                            </span>
                            {resolvedCardAesthetic.eyebrow !== packTitle && (
                              <>
                                <span className="bento-card-eyebrow-sep" aria-hidden="true">
                                  ·
                                </span>
                                <span className="bento-card-pack-chip">{packTitle}</span>
                              </>
                            )}
                            {customBadge && (
                              <span className="bento-card-custom-badge">{customBadge}</span>
                            )}
                            <span className="bento-card-mold-pill">
                              {resolvedCardAesthetic.roleLabel}
                            </span>
                          </div>
                          <h2 className="bento-card-title"><span>{card.title}</span></h2>
                          {cardSubtitle && (
                            <p className="bento-card-subtitle is-custom-subtitle">
                              {cardSubtitle}
                            </p>
                          )}
                        </div>
                        {canDrag && (
                          <span className="bento-card-drag-grip" data-drag-handle="true" title="拖拽换位" aria-hidden="true">
                            <GripVertical size={17} />
                          </span>
                        )}
                        <button
                          type="button"
                          className="bento-card-open-hint"
                          aria-label={`${packTitle} - ${card.title}，点击进入深度分舱`}
                          onClick={(e) => {
                            e.stopPropagation();
                            const cardEl = e.currentTarget.closest<HTMLElement>('article') ?? e.currentTarget;
                            onSelectPack(pack.manifest.id, card.id, cardEl);
                          }}
                        >
                          <ArrowUpRight size={18} aria-hidden="true" />
                        </button>
                      </div>
                    ) : (
                      <div className="bento-card-header">
                        {renderPackMark(pack)}
                        <h2 className="bento-card-title"><span>{card.title}</span></h2>
                        {canDrag && (
                          <span className="bento-card-drag-grip" data-drag-handle="true" title="拖拽换位" aria-hidden="true">
                            <GripVertical size={17} />
                          </span>
                        )}
                        <button
                          type="button"
                          className="bento-card-open-hint"
                          aria-label={`${packTitle} - ${card.title}，点击进入深度分舱`}
                          onClick={(e) => {
                            e.stopPropagation();
                            const cardEl = e.currentTarget.closest<HTMLElement>('article') ?? e.currentTarget;
                            onSelectPack(pack.manifest.id, card.id, cardEl);
                          }}
                        >
                          <ArrowUpRight size={18} aria-hidden="true" />
                        </button>
                      </div>
                    )}
                    {editMode && (
                      <div className="cz-card-grid-toolbar">
                        <div className="cz-grid-size-pills" role="group" aria-label="调整占格尺寸">
                          {CARD_SIZES.map(sz => (
                            <button key={sz.value} type="button"
                              className={`cz-grid-size-btn cz-mono-num${size === sz.value ? ' is-active' : ''}`}
                              aria-pressed={size === sz.value}
                              onClick={() => size !== sz.value && void handleResizeCard(key, sz.value)}>
                              {sz.label}
                            </button>
                          ))}
                        </div>
                        <button type="button" className="cz-grid-mini-btn" disabled={index === 0}
                          aria-label={`前移 ${card.title}`} title="向前移动一格"
                          onClick={() => void handleStepMove(key, -1)}>
                          <ArrowLeft size={16} />
                        </button>
                        <button type="button" className="cz-grid-mini-btn" disabled={index === visibleItems.length - 1}
                          aria-label={`后移 ${card.title}`} title="向后移动一格"
                          onClick={() => void handleStepMove(key, 1)}>
                          <ArrowRight size={16} />
                        </button>
                        <button type="button" className="cz-grid-mini-btn is-hide"
                          aria-label={`将 ${card.title} 移至分舱`} title="从看板隐藏，保留在分舱"
                          onClick={() => void handleHideCard(key)}>
                          <EyeOff size={16} />
                        </button>
                      </div>
                    )}
                    <div className="bento-card-body" inert={editMode}>
                      <MoldRenderer
                        packId={pack.manifest.id}
                        card={card}
                        compact
                        cardSize={size}
                        aestheticContext={{
                          packCategory: pack.manifest.category,
                          aestheticStyle: resolvedPackAesthetic.style,
                          cardTone: resolvedCardAesthetic.tone,
                          packName: packTitle
                        }}
                        onToggleItem={onToggleItem}
                        onMutateCard={onMutateCard}
                        actionContext={actionContext}
                      />
                    </div>
                  </div>
                </article>
              );
            })}

            {showExploreTile && (
              <aside
                className={`cz-bento-explore-tile span-${exploreSpanCols}`}
                aria-label="深度分舱快捷入口"
              >
                <div className="cz-explore-header">
                  <Layers size={20} />
                  <h2 className="cz-explore-title">更多卡片</h2>
                  {onOpenPackManager && <button type="button" onClick={onOpenPackManager}>管理 <ArrowUpRight size={14} /></button>}
                </div>
                <div
                  className={`cz-explore-grid${exploreSpanCols === 1 ? ' is-single-col' : ''}`}
                >
                  {hiddenCabinCards
                    .slice(0, exploreSpanCols >= 2 ? 4 : 3)
                    .map(({ pack, card }) => {
                      const accentToken = pack.accentOverride ?? pack.manifest.accentToken;
                      return (
                        <button
                          key={`${pack.manifest.id}:${card.id}`}
                          type="button"
                          className="cz-explore-link"
                          style={
                            {
                              '--cz-card-accent': `var(--cz-pack-${accentToken})`
                            } as React.CSSProperties
                          }
                          onClick={e => onSelectPack(pack.manifest.id, card.id, e.currentTarget)}
                        >
                          <span className="cz-explore-link-icon" aria-hidden="true">
                            {renderPackMark(pack)}
                          </span>
                          <span className="cz-explore-link-text">
                            <strong className="cz-explore-link-title">{card.title}</strong>
                            <span className="cz-explore-link-pack">
                              {pack.customTitle || pack.manifest.name}
                            </span>
                          </span>
                          <span className="cz-explore-link-arrow" aria-hidden="true">
                            <ArrowUpRight size={16} />
                          </span>
                        </button>
                      );
                    })}
                </div>
              </aside>
            )}

            {showTrailingSlot && (
              <div
                ref={trailingSlotElRef}
                className={`cz-grid-trailing-slot ${dragSession ? 'is-drop-target' : `span-${exploreSpanCols}`}`}
              >
                {dragSession ? (
                  <div className="cz-trailing-drop-copy">
                    <span className="cz-drop-slot-badge">拖到此处移至末尾</span>
                  </div>
                ) : onOpenPackManager ? (
                  <button
                    type="button"
                    className="cz-trailing-add-btn"
                    onClick={onOpenPackManager}
                  >
                    <span className="cz-trailing-add-plus" aria-hidden="true">
                      ＋
                    </span>
                    <strong>添加插件或更多看板</strong>
                    <span>前往「插件管理」选择要展示的卡片</span>
                  </button>
                ) : null}
              </div>
            )}
          </section>
        </div>
      )}

      {editMode && (
        <div className="cz-grid-finish-anchor">
          <button type="button" className="cz-grid-finish" ref={finishButtonRef} onClick={toggleEditing}>
            <Check size={17} strokeWidth={2.5} /> 完成编排
          </button>
        </div>
      )}

      {dragSession && draggingItem && (
        <div ref={floatingPreviewRef} className="cz-drag-floating-card" aria-hidden="true"
          style={{
            width: dragSession.width,
            transform: `translate3d(${dragSession.initialX}px, ${dragSession.initialY}px, 0)`,
            '--cz-card-accent': `var(--cz-pack-${draggingItem.pack.accentOverride ?? draggingItem.pack.manifest.accentToken})`
          } as React.CSSProperties}>
          {renderPackMark(draggingItem.pack)}
          <strong>{draggingItem.card.title}</strong>
          <GripVertical size={18} />
        </div>
      )}

      {gridToast && (
        <div className="cz-grid-toast" role="status" aria-live="polite">
          {gridToast}
        </div>
      )}
    </main>
  );
};
