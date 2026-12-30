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
import { ArrowUpRight, Check, GripVertical, LayoutDashboard, Layers, Lightbulb, Plus, Sparkles } from 'lucide-react';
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
  onOpenHobbyStudio?: () => void;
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
  height: number;
  offsetX: number;
  offsetY: number;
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

function renderPackEmblem(pack: ResolvedPack): React.ReactNode {
  if (pack.manifest.category === 'custom' && pack.manifest.icon?.trim()) {
    return (
      <span className="pack-icon is-custom-emblem" aria-hidden="true">
        {pack.manifest.icon}
      </span>
    );
  }
  return <PackMark id={pack.manifest.id} />;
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
  synergyHints,
  onSelectPack,
  onToggleItem,
  onMutateCard,
  actionContext,
  onUpdateLayout,
  onOpenPackManager,
  onOpenHobbyStudio,
  onAskJarvis,
  attachedCount
}) => {
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [synergyExpanded, setSynergyExpanded] = useState(false);
  const [editMode, setEditMode] = useState(false);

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
  const lastSwapRef = useRef<{ key: string; at: number } | null>(null);
  const justDraggedRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    dragSessionRef.current = dragSession;
  }, [dragSession]);

  useEffect(() => {
    dragOrderRef.current = dragOrderKeys;
  }, [dragOrderKeys]);

  useEffect(() => {
    return () => {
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
      const fallbackCards = pack.cards.filter((c) => c.homeFeatured);
      const chosen = fallbackCards.length > 0 ? fallbackCards : pack.cards.slice(0, 1);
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
    const movedEls: HTMLElement[] = [];

    for (const [k, el] of cardElsRef.current.entries()) {
      if (!el || k === activeDragKey) continue;
      const prev = prevRects.get(k);
      if (!prev) continue;
      const next = el.getBoundingClientRect();
      const dx = prev.left - next.left;
      const dy = prev.top - next.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      el.style.transition = 'none';
      el.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
      movedEls.push(el);
    }

    if (movedEls.length === 0) return;

    // Force layout flush then smoothly glide into final grid cell
    void document.body.offsetHeight;
    const rafId = window.requestAnimationFrame(() => {
      for (const el of movedEls) {
        el.style.transition = 'transform 240ms cubic-bezier(0.22, 1, 0.36, 1)';
        el.style.transform = '';
      }
    });

    const cleanupTimer = window.setTimeout(() => {
      for (const el of movedEls) {
        el.style.transition = '';
      }
    }, 280);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(cleanupTimer);
    };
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

      await onUpdateLayout({ bentoCards: nextPlacements });
    },
    [baseItems, layout.bentoCards, onUpdateLayout]
  );

  // Move activeKey to targetKey index with FLIP snapshot & anti-oscillation guard
  const reorderLive = useCallback(
    (activeKey: string, targetKey: string, allowMoveToEnd = false) => {
      const current = dragOrderRef.current ?? baseItems.map((i) => i.key);
      const fromIdx = current.indexOf(activeKey);
      const toIdx = allowMoveToEnd ? current.length - 1 : current.indexOf(targetKey);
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
      const next = [...current];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      lastSwapRef.current = { key: targetKey, at: now };
      dragOrderRef.current = next;
      setDragOrderKeys(next);
    },
    [baseItems, captureFlipRects]
  );

  // Tactile Pointer Drag-and-Drop (zero translucent browser ghost, 60fps floating preview)
  const handleCardPointerDown = (e: React.PointerEvent<HTMLElement>, key: string) => {
    if (!onUpdateLayout) return;
    if (e.button !== 0) return;

    const cardEl = e.currentTarget;
    if (isInteractiveDescendant(e.target, cardEl)) return;
    // Leave ordinary one-finger scrolling alone outside edit mode.
    if (e.pointerType === 'touch' && !editMode &&
      !(e.target instanceof Element && e.target.closest('[data-drag-handle]'))) return;

    const startX = e.clientX;
    const startY = e.clientY;
    const rect = cardEl.getBoundingClientRect();
    const offsetX = startX - rect.left;
    const offsetY = startY - rect.top;

    let dragActive = false;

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

      // Check every other rendered card with directional threshold to prevent size-swap flicker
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
        const activeEl = cardElsRef.current.get(key);
        const activeRect = activeEl?.getBoundingClientRect();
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

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;

      if (!dragActive) {
        if (Math.hypot(dx, dy) < DRAG_ACTIVATION_PX) return;
        dragActive = true;
        const initialOrder = baseItems.map((i) => i.key);
        dragOrderRef.current = initialOrder;
        setDragOrderKeys(initialOrder);
        lastSwapRef.current = null;
        document.body.classList.add('cz-is-dragging-card');

        const session: ActivePointerDrag = {
          key,
          width: rect.width,
          height: rect.height,
          offsetX,
          offsetY,
          initialX: moveEvent.clientX - offsetX,
          initialY: moveEvent.clientY - offsetY
        };
        dragSessionRef.current = session;
        setDragSession(session);
      }

      if (floatingPreviewRef.current) {
        const tx = moveEvent.clientX - offsetX;
        const ty = moveEvent.clientY - offsetY;
        floatingPreviewRef.current.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(1.02) rotate(-2deg)`;
      }

      updateHoverTarget(moveEvent.clientX, moveEvent.clientY);
    };

    const cleanupListeners = () => {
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

      if (!cancelled && floatingPreviewRef.current) settleCard(cardEl, floatingPreviewRef.current);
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
        showToast('✓ 看板网格位置已保存');
      }
    };

    const handlePointerUp = () => {
      void finishPointerDrag(false);
    };

    const handlePointerCancel = () => {
      void finishPointerDrag(true);
    };

    const handleKeyCancel = (keyEv: KeyboardEvent) => {
      if (keyEv.key === 'Escape') {
        void finishPointerDrag(true);
      }
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    window.addEventListener('keydown', handleKeyCancel);
  };

  const handleStepMove = async (key: string, delta: -1 | 1) => {
    const current = baseItems.map((i) => i.key);
    const idx = current.indexOf(key);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= current.length) return;
    captureFlipRects();
    const next = [...current];
    const [moved] = next.splice(idx, 1);
    next.splice(nextIdx, 0, moved);
    await persistBentoPlacements(next);
    showToast('✓ 已调整看板顺位');
  };

  const handleResizeCard = async (key: string, nextSize: CardSize) => {
    captureFlipRects();
    const current = baseItems.map((i) => i.key);
    await persistBentoPlacements(current, { resize: { key, size: nextSize } });
    showToast(`✓ 已切换为 ${nextSize.replace('x', '×')} 网格尺寸`);
  };

  const handleHideCard = async (key: string) => {
    captureFlipRects();
    const current = baseItems.map((i) => i.key);
    await persistBentoPlacements(current, { hideKey: key });
    showToast('✓ 已收进深度分舱');
  };

  // True 3-Column Modular Grid Packer:
  // 1x1 => 1 col x 1 row | 2x1 => 2 cols x 1 row | 2x2 => 2 cols x 2 rows.
  // Zero 5/6 orphan holes: 1+2=3, 2+1=3, 1+1+1=3, 2x2 + 1x1 + 1x1 = exact 3x2 block!
  const packedLayout = useMemo(() => {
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

    const placed: Array<{
      item: BentoRenderItem;
      row: number;
      col: number;
      spanCols: number;
      spanRows: number;
    }> = [];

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
      placed.push({ item, row: placedRow, col: placedCol, spanCols: w, spanRows: h });
    }

    const totalRows = Math.max(grid.length, 1);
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

    return { placed, totalRows, trailingOpenCols };
  }, [visibleItems]);

  const exploreSpanCols = packedLayout.trailingOpenCols;

  const showExploreTile =
    !editMode &&
    !dragSession &&
    categoryFilter === 'all' &&
    visibleItems.length >= 2 &&
    exploreSpanCols >= 1 &&
    hiddenCabinCards.length > 0;

  const showTrailingSlot =
    (editMode || Boolean(dragSession) || (!showExploreTile && exploreSpanCols >= 1)) &&
    categoryFilter === 'all' &&
    (exploreSpanCols >= 1 || Boolean(dragSession));

  const trailingSlotSpan = exploreSpanCols >= 1 ? exploreSpanCols : 1;

  const prioritizedSynergyHints = useMemo(() => {
    const warnings = synergyHints.filter((h) => h.severity === 'warning');
    const infos = synergyHints.filter((h) => h.severity !== 'warning');
    return [...warnings, ...infos];
  }, [synergyHints]);


  const isGridBlueprintVisible = editMode || Boolean(dragSession);
  const draggingItem = useMemo(
    () => (dragSession ? items.find((i) => i.key === dragSession.key) ?? null : null),
    [dragSession, items]
  );

  // Build 2D blueprint cells matching the exact active 3-column grid rows
  const blueprintCells = useMemo(() => {
    const rows = Math.max(packedLayout.totalRows, 2);
    const cells: Array<{ id: string; row: number; col: number }> = [];
    for (let r = 1; r <= rows; r += 1) {
      for (let c = 1; c <= 3; c += 1) {
        cells.push({ id: `r${r}-c${c}`, row: r, col: c });
      }
    }
    return { rows, cells };
  }, [packedLayout.totalRows]);

  return (
    <main className="cz-main">
      {/* Board filters and layout */}
      {(hasCoreAndLife || synergyHints.length > 0 || onUpdateLayout) && (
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
              {!editMode && synergyHints.length > 0 && (
                <button type="button" className="board-action" aria-expanded={synergyExpanded}
                  onClick={() => setSynergyExpanded(v => !v)} aria-label="跨板块联动提示">
                  <Lightbulb size={16} /><span>联动提示</span>
                  <b>{synergyHints.length}</b>
                </button>
              )}
              {onUpdateLayout && (
                <button type="button" className="board-action" data-tour="layout" aria-pressed={editMode}
                  onClick={() => setEditMode(v => !v)}>
                  {editMode ? <Check size={16} /> : <LayoutDashboard size={16} />}
                  <span>{editMode ? '完成编排' : '网格编排'}</span>
                </button>
              )}
              {onOpenPackManager && (
                <button type="button" className="board-action add-pack" data-tour="packs" onClick={onOpenPackManager}>
                  <Plus size={17} />板块管理
                </button>
              )}
            </div>
          </div>

          {editMode && (
            <div className="cz-grid-edit-banner" role="status">
              <div className="cz-grid-edit-banner-text">
                <strong>网格编排模式</strong>　拖动卡片调整顺序，或用箭头移动。修改会自动保存。
              </div>
              {onOpenHobbyStudio && (
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  onClick={onOpenHobbyStudio}
                >
                  定制爱好看板
                </button>
              )}
            </div>
          )}

          {synergyHints.length > 0 && synergyExpanded && !editMode && (
            <section className="cz-synergy-grid" aria-label="跨板块 AI 联动提示">
              {prioritizedSynergyHints.map((hint) => (
                <button
                  key={hint.id}
                  type="button"
                  className={`cz-synergy-pill${hint.severity === 'warning' ? ' is-warning' : ''}`}
                  onClick={e => onSelectPack(hint.targetPackId, undefined, e.currentTarget)}
                >
                  <span className="cz-synergy-icon" aria-hidden="true">
                    {hint.severity === 'warning' ? '⚡' : '✦'}
                  </span>
                  <span className="cz-synergy-text">{hint.message}</span>
                  <span className="cz-synergy-arrow" aria-hidden="true">→</span>
                </button>
              ))}
            </section>
          )}
        </div>
      )}

      {visibleItems.length === 0 ? (
        <div className="cz-empty-state">
          这里还没有卡片。打开「板块管理」选择要显示的内容。
        </div>
      ) : (
        <div
          className={`cz-bento-grid-stage${isGridBlueprintVisible ? ' is-grid-active' : ''}`}
        >
          {/* Match the grid footprint without moving cards during a drag. */}
          {isGridBlueprintVisible && (
            <div
              className="cz-grid-blueprint-overlay"
              style={
                {
                  '--cz-blueprint-rows': blueprintCells.rows
                } as React.CSSProperties
              }
              aria-hidden="true"
            >
              {blueprintCells.cells.map((cell) => (
                <div key={cell.id} className="cz-grid-blueprint-cell">
                  <span className="cz-grid-blueprint-label cz-mono-num">
                    R{cell.row} · C{cell.col}
                  </span>
                </div>
              ))}
            </div>
          )}

          <section
            className={`cz-bento-grid${editMode ? ' is-edit-mode' : ''}${
              dragSession ? ' is-dragging-active' : ''
            }`}
            aria-label="Bento 生活总览"
          >
            {packedLayout.placed.map(({ item }, index) => {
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
                '--cz-stagger-index': index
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
                  tabIndex={0}
                  role="button"
                  aria-label={`${packTitle} - ${card.title}，点击进入深度分舱`}
                  onPointerDown={(e) => handleCardPointerDown(e, key)}
                  onClickCapture={(e) => {
                    if (card.mold !== 'checklist-card' || !card.data) return;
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
                      <span className="cz-drop-slot-badge">松手放置到此网格位置</span>
                      <span className="cz-drop-slot-size cz-mono-num">
                        {size.replace('x', ' × ')}
                      </span>
                    </div>
                  )}

                  {/* Inline Grid Control Bar when in Edit Mode */}
                  {editMode && onUpdateLayout && (
                    <div
                      className="cz-card-grid-toolbar"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span
                        className="cz-grid-drag-badge"
                        data-drag-handle="true"
                        title="按住整张卡片拖动即可换位"
                      >
                        <span aria-hidden="true">⠿</span> 拖拽换位
                      </span>

                      <div className="cz-grid-toolbar-controls">
                        <button
                          type="button"
                          className="cz-grid-mini-btn"
                          disabled={index === 0}
                          aria-label={`前移 ${card.title}`}
                          title="向前移动一格"
                          onClick={() => void handleStepMove(key, -1)}
                        >
                          ←
                        </button>
                        <button
                          type="button"
                          className="cz-grid-mini-btn"
                          disabled={index === packedLayout.placed.length - 1}
                          aria-label={`后移 ${card.title}`}
                          title="向后移动一格"
                          onClick={() => void handleStepMove(key, 1)}
                        >
                          →
                        </button>

                        <div className="cz-grid-size-pills" role="group" aria-label="调整占格尺寸">
                          {CARD_SIZES.map((sz) => (
                            <button
                              key={sz.value}
                              type="button"
                              className={`cz-grid-size-btn cz-mono-num${
                                size === sz.value ? ' is-active' : ''
                              }`}
                              onClick={() => void handleResizeCard(key, sz.value)}
                            >
                              {sz.label}
                            </button>
                          ))}
                        </div>

                        <button
                          type="button"
                          className="cz-grid-mini-btn is-hide"
                          aria-label={`将 ${card.title} 移至分舱`}
                          title="移至深度分舱"
                          onClick={() => void handleHideCard(key)}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  )}

                  {isCustomPack && !editMode && (
                    <div className="bento-card-accent-bar is-custom-bar" aria-hidden="true" />
                  )}

                  <div className="bento-card-inner">
                    {isCustomPack ? (
                      <div className="bento-card-header is-custom-header">
                        {renderPackEmblem(pack)}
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
                        {canDrag && !editMode && (
                          <span className="bento-card-drag-grip" data-drag-handle="true" title="拖拽换位" aria-hidden="true">
                            <GripVertical size={17} />
                          </span>
                        )}
                        {!editMode && <span className="bento-card-open-hint" aria-hidden="true"><ArrowUpRight size={18} /></span>}
                      </div>
                    ) : (
                      <div className="bento-card-header">
                        <PackMark id={pack.manifest.id} />
                        <h2 className="bento-card-title"><span>{card.title}</span></h2>
                        {canDrag && !editMode && (
                          <span className="bento-card-drag-grip" data-drag-handle="true" title="拖拽换位" aria-hidden="true">
                            <GripVertical size={17} />
                          </span>
                        )}
                        {!editMode && <span className="bento-card-open-hint" aria-hidden="true"><ArrowUpRight size={18} /></span>}
                      </div>
                    )}
                    <div className="bento-card-body">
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
                            {renderPackEmblem(pack)}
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
                className={`cz-grid-trailing-slot span-${trailingSlotSpan}${
                  dragSession ? ' is-drop-target' : ''
                }`}
              >
                {dragSession ? (
                  <div className="cz-trailing-drop-copy">
                    <span className="cz-drop-slot-badge">拖到此处移至末尾</span>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="cz-trailing-add-btn"
                    onClick={() => {
                      if (onOpenHobbyStudio) onOpenHobbyStudio();
                      else if (onOpenPackManager) onOpenPackManager();
                    }}
                  >
                    <span className="cz-trailing-add-plus" aria-hidden="true">
                      ＋
                    </span>
                    <strong>添加爱好或更多看板</strong>
                    <span>填充这一网格位置，或点击「网格编排」调整尺寸</span>
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Floating Tactile Drag Preview (60fps pointer tracking, zero blurry HTML5 ghost) */}
      {dragSession && draggingItem && (
        <div
          ref={floatingPreviewRef}
          className={`cz-drag-floating-card mold-${draggingItem.card.mold}`}
          style={
            {
              width: `${dragSession.width}px`,
              maxHeight: `${Math.min(dragSession.height, 440)}px`,
              transform: `translate3d(${dragSession.initialX}px, ${dragSession.initialY}px, 0) scale(1.02) rotate(-2deg)`,
              '--cz-card-accent': `var(--cz-pack-${
                draggingItem.pack.accentOverride ?? draggingItem.pack.manifest.accentToken
              })`
            } as React.CSSProperties
          }
          aria-hidden="true"
        >
          <div className="bento-card-accent-bar" />
          <div className="cz-drag-floating-inner">
            <div className="cz-drag-floating-eyebrow">
              {renderPackEmblem(draggingItem.pack)}
              <span>{draggingItem.pack.customTitle || draggingItem.pack.manifest.name}</span>
              <span className="cz-drag-floating-pill cz-mono-num">
                {draggingItem.size.replace('x', '×')} · 移动中
              </span>
            </div>
            <h2 className="bento-card-title">{draggingItem.card.title}</h2>
            {draggingItem.card.subtitle && (
              <p className="bento-card-subtitle">{draggingItem.card.subtitle}</p>
            )}
            <div className="cz-drag-floating-body">
              <MoldRenderer
                packId={draggingItem.pack.manifest.id}
                card={draggingItem.card}
                compact
                cardSize={draggingItem.size}
                onToggleItem={async () => {}}
              />
            </div>
          </div>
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
