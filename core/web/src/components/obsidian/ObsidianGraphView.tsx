import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LocateFixed, RefreshCw, Search, ZoomIn, ZoomOut } from 'lucide-react';
import type { ObsidianGraphData, ObsidianGraphNode } from '../../../../obsidian/types.js';

export interface ObsidianGraphViewProps {
  data: ObsidianGraphData | null;
  loading?: boolean;
  activePath?: string | null;
  variant?: 'global' | 'local';
  onSelectNode: (node: ObsidianGraphNode) => void;
  onRefresh?: () => void;
}

interface SimNode extends ObsidianGraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
}

const FOLDER_PALETTE = [
  '#7c3aed',
  '#2563eb',
  '#0d9488',
  '#d97706',
  '#db2777',
  '#4f46e5',
  '#059669',
  '#e11d48'
];

function colorForFolder(folder: string): string {
  if (!folder) return '#64748b';
  const top = folder.split('/')[0];
  let hash = 0;
  for (let i = 0; i < top.length; i += 1) {
    hash = (hash * 31 + top.charCodeAt(i)) | 0;
  }
  return FOLDER_PALETTE[Math.abs(hash) % FOLDER_PALETTE.length];
}

export const ObsidianGraphView: React.FC<ObsidianGraphViewProps> = ({
  data,
  loading = false,
  activePath,
  variant = 'global',
  onSelectNode,
  onRefresh
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [showOrphans, setShowOrphans] = useState(true);
  const [showUnresolved, setShowUnresolved] = useState(true);
  const [filterText, setFilterText] = useState('');
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const transformRef = useRef({ x: 0, y: 0, scale: 1 });
  const simNodesRef = useRef<SimNode[]>([]);
  const draggingNodeRef = useRef<SimNode | null>(null);
  const panningRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);
  const hoveredIdRef = useRef<string | null>(null);
  hoveredIdRef.current = hoveredId;

  const filtered = useMemo(() => {
    if (!data) return { nodes: [] as ObsidianGraphNode[], edges: [] as ObsidianGraphData['edges'] };
    const q = filterText.trim().toLowerCase();
    const nodes = data.nodes.filter((n) => {
      if (!showOrphans && n.exists && n.degree === 0 && n.id !== activePath) return false;
      if (!showUnresolved && !n.exists) return false;
      if (q) {
        const matchesSelf =
          n.label.toLowerCase().includes(q) ||
          n.folder.toLowerCase().includes(q) ||
          n.tags.some((t) => t.toLowerCase().includes(q));
        if (!matchesSelf) return false;
      }
      return true;
    });
    const allowed = new Set(nodes.map((n) => n.id));
    const edges = data.edges.filter((e) => allowed.has(e.source) && allowed.has(e.target));
    return { nodes, edges };
  }, [data, showOrphans, showUnresolved, filterText, activePath]);

  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const e of filtered.edges) {
      if (!map.has(e.source)) map.set(e.source, new Set());
      if (!map.has(e.target)) map.set(e.target, new Set());
      map.get(e.source)!.add(e.target);
      map.get(e.target)!.add(e.source);
    }
    return map;
  }, [filtered.edges]);

  // Initialize simulation nodes whenever filtered set changes
  useEffect(() => {
    const count = filtered.nodes.length;
    const spread = Math.max(120, Math.sqrt(count) * (variant === 'local' ? 46 : 62));
    const prevById = new Map(simNodesRef.current.map((n) => [n.id, n]));

    simNodesRef.current = filtered.nodes.map((n, idx) => {
      const prev = prevById.get(n.id);
      const angle = (idx / Math.max(1, count)) * Math.PI * 2;
      const dist = n.id === activePath ? 0 : spread * (0.35 + ((idx * 37) % 65) / 100);
      return {
        ...n,
        x: prev ? prev.x : Math.cos(angle) * dist,
        y: prev ? prev.y : Math.sin(angle) * dist,
        vx: 0,
        vy: 0,
        radius: Math.min(variant === 'local' ? 11 : 14, (variant === 'local' ? 4.5 : 4) + Math.sqrt(n.degree + 1) * 1.9),
        color: n.exists ? colorForFolder(n.folder) : '#94a3b8'
      };
    });

    transformRef.current = { x: 0, y: 0, scale: variant === 'local' ? 0.92 : 0.85 };
  }, [filtered.nodes, activePath, variant]);

  // Physics + Canvas Render Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let rafId = 0;
    let ticks = 0;
    const maxActiveTicks = 280;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(200, Math.floor(rect.width));
      const h = Math.max(180, Math.floor(rect.height));
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
      }
    };
    resize();

    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const stepPhysics = () => {
      const nodes = simNodesRef.current;
      const nCount = nodes.length;
      if (nCount === 0) return;

      const byId = new Map(nodes.map((n) => [n.id, n]));
      const repulsion = variant === 'local' ? 1800 : 2400;
      const springLen = variant === 'local' ? 74 : 92;
      const springK = 0.032;
      const gravity = 0.014;
      const damping = 0.84;

      // Pairwise repulsion (capped cleanly for large vaults)
      const stride = nCount > 350 ? Math.ceil(nCount / 350) : 1;
      for (let i = 0; i < nCount; i += 1) {
        const a = nodes[i];
        for (let j = i + 1; j < nCount; j += stride) {
          const b = nodes[j];
          const dx = b.x - a.x || 0.01;
          const dy = b.y - a.y || 0.01;
          const distSq = Math.max(64, dx * dx + dy * dy);
          const force = repulsion / distSq;
          const dist = Math.sqrt(distSq);
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }

      // Edge springs
      for (const edge of filtered.edges) {
        const s = byId.get(edge.source);
        const t = byId.get(edge.target);
        if (!s || !t) continue;
        const dx = t.x - s.x;
        const dy = t.y - s.y;
        const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
        const delta = (dist - springLen) * springK;
        const fx = (dx / dist) * delta;
        const fy = (dy / dist) * delta;
        s.vx += fx;
        s.vy += fy;
        t.vx -= fx;
        t.vy -= fy;
      }

      // Gravity + integrate
      for (const node of nodes) {
        if (draggingNodeRef.current === node) {
          node.vx = 0;
          node.vy = 0;
          continue;
        }
        node.vx = (node.vx - node.x * gravity) * damping;
        node.vy = (node.vy - node.y * gravity) * damping;
        node.x += Math.max(-18, Math.min(18, node.vx));
        node.y += Math.max(-18, Math.min(18, node.vy));
      }
    };

    const draw = () => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const dpr = window.devicePixelRatio || 1;
      const width = canvas.width / dpr;
      const height = canvas.height / dpr;
      const isDark = document.documentElement.getAttribute('data-color-mode') === 'dark';

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const { x: tx, y: ty, scale } = transformRef.current;
      ctx.translate(width / 2 + tx, height / 2 + ty);
      ctx.scale(scale, scale);

      const nodes = simNodesRef.current;
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const hovered = hoveredIdRef.current;
      const hoveredNeighbors = hovered ? adjacency.get(hovered) : null;

      // Draw edges
      for (const edge of filtered.edges) {
        const s = byId.get(edge.source);
        const t = byId.get(edge.target);
        if (!s || !t) continue;
        const isHighlighted =
          hovered !== null && (edge.source === hovered || edge.target === hovered);
        const isDimmed = hovered !== null && !isHighlighted;

        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(t.x, t.y);
        ctx.lineWidth = isHighlighted ? 1.8 / scale : 1 / scale;
        ctx.strokeStyle = isHighlighted
          ? '#8b5cf6'
          : isDimmed
            ? isDark
              ? 'rgba(148,163,184,0.08)'
              : 'rgba(100,116,139,0.1)'
            : isDark
              ? 'rgba(148,163,184,0.26)'
              : 'rgba(100,116,139,0.28)';
        ctx.stroke();
      }

      // Draw nodes
      for (const node of nodes) {
        const isActive = node.id === activePath;
        const isHovered = node.id === hovered;
        const isNeighbor = Boolean(hoveredNeighbors?.has(node.id));
        const isDimmed = hovered !== null && !isHovered && !isNeighbor;

        ctx.beginPath();
        ctx.arc(node.x, node.y, node.radius, 0, Math.PI * 2);
        ctx.fillStyle = isActive ? '#8b5cf6' : node.color;
        ctx.globalAlpha = isDimmed ? 0.2 : node.exists ? 0.92 : 0.45;
        ctx.fill();

        if (isActive || isHovered) {
          ctx.lineWidth = 2.4 / scale;
          ctx.strokeStyle = isDark ? '#f8fafc' : '#1e1b4b';
          ctx.stroke();
        } else if (!node.exists) {
          ctx.setLineDash([3 / scale, 2 / scale]);
          ctx.lineWidth = 1.1 / scale;
          ctx.strokeStyle = isDark ? '#94a3b8' : '#64748b';
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.globalAlpha = 1;

        // Labels
        const showLabel =
          isActive ||
          isHovered ||
          isNeighbor ||
          variant === 'local' ||
          scale > 0.95 ||
          node.degree >= 3 ||
          nodes.length <= 40;
        if (showLabel && !isDimmed) {
          const fontSize = Math.max(9.5, Math.min(13, 11.5 / Math.sqrt(scale)));
          ctx.font = `${isActive || isHovered ? '600' : '400'} ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'top';
          ctx.fillStyle = isDark
            ? isActive || isHovered
              ? '#f8fafc'
              : 'rgba(226,232,240,0.82)'
            : isActive || isHovered
              ? '#1a1917'
              : 'rgba(51,65,85,0.85)';
          const shortLabel = node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label;
          ctx.fillText(shortLabel, node.x, node.y + node.radius + 4 / scale);
        }
      }

      ctx.restore();
    };

    const tick = () => {
      if (ticks < maxActiveTicks || draggingNodeRef.current) {
        stepPhysics();
        ticks += 1;
      }
      draw();
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [filtered.edges, filtered.nodes, adjacency, activePath, variant]);

  const clientToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const cx = clientX - rect.left - rect.width / 2;
    const cy = clientY - rect.top - rect.height / 2;
    const { x: tx, y: ty, scale } = transformRef.current;
    return { x: (cx - tx) / scale, y: (cy - ty) / scale };
  };

  const hitTestNode = (worldX: number, worldY: number): SimNode | null => {
    const nodes = simNodesRef.current;
    const pad = 5 / transformRef.current.scale;
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const n = nodes[i];
      const dx = worldX - n.x;
      const dy = worldY - n.y;
      const r = n.radius + pad;
      if (dx * dx + dy * dy <= r * r) return n;
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
    const world = clientToWorld(e.clientX, e.clientY);
    const hit = hitTestNode(world.x, world.y);
    if (hit) {
      draggingNodeRef.current = hit;
    } else {
      panningRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origX: transformRef.current.x,
        origY: transformRef.current.y
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const world = clientToWorld(e.clientX, e.clientY);
    if (draggingNodeRef.current) {
      draggingNodeRef.current.x = world.x;
      draggingNodeRef.current.y = world.y;
      return;
    }
    if (panningRef.current) {
      transformRef.current = {
        ...transformRef.current,
        x: panningRef.current.origX + (e.clientX - panningRef.current.startX),
        y: panningRef.current.origY + (e.clientY - panningRef.current.startY)
      };
      return;
    }
    const hit = hitTestNode(world.x, world.y);
    setHoveredId(hit ? hit.id : null);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const down = pointerDownPosRef.current;
    const dist = down ? Math.hypot(e.clientX - down.x, e.clientY - down.y) : 999;
    const dragged = draggingNodeRef.current;
    draggingNodeRef.current = null;
    panningRef.current = null;
    pointerDownPosRef.current = null;

    if (dragged && dist < 5) {
      onSelectNode(dragged);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 0.9 : 1.11;
    const nextScale = Math.max(0.22, Math.min(3.4, transformRef.current.scale * factor));
    transformRef.current = { ...transformRef.current, scale: nextScale };
  };

  const adjustZoom = (delta: number) => {
    transformRef.current = {
      ...transformRef.current,
      scale: Math.max(0.22, Math.min(3.4, transformRef.current.scale * delta))
    };
  };

  const resetView = () => {
    transformRef.current = { x: 0, y: 0, scale: variant === 'local' ? 0.92 : 0.85 };
  };

  const hoveredNode = useMemo(
    () => (hoveredId ? filtered.nodes.find((n) => n.id === hoveredId) ?? null : null),
    [hoveredId, filtered.nodes]
  );

  return (
    <div className={`obs-graph-root is-${variant}`}>
      {variant === 'global' && (
        <div className="obs-graph-toolbar">
          <div className="obs-graph-search">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              placeholder="筛选节点、文件夹或标签…"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
            />
          </div>
          <label className="obs-graph-check">
            <input
              type="checkbox"
              checked={showOrphans}
              onChange={(e) => setShowOrphans(e.target.checked)}
            />
            <span>孤立笔记</span>
          </label>
          <label className="obs-graph-check">
            <input
              type="checkbox"
              checked={showUnresolved}
              onChange={(e) => setShowUnresolved(e.target.checked)}
            />
            <span>待创建双链</span>
          </label>
          <div className="obs-graph-stats cz-mono-num">
            {filtered.nodes.length} 节点 · {filtered.edges.length} 连线
          </div>
        </div>
      )}

      <div ref={containerRef} className="obs-graph-canvas-wrap">
        {loading ? (
          <div className="obs-graph-empty">正在构建双链关系图谱…</div>
        ) : filtered.nodes.length === 0 ? (
          <div className="obs-graph-empty">
            {variant === 'local'
              ? '当前笔记还没有双链关系，输入 [[笔记名]] 建立关联。'
              : '没有符合条件的图谱节点。'}
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            className="obs-graph-canvas"
            style={{ cursor: hoveredId ? 'pointer' : 'grab' }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerLeave={() => {
              draggingNodeRef.current = null;
              panningRef.current = null;
              setHoveredId(null);
            }}
            onWheel={handleWheel}
          />
        )}

        <div className="obs-graph-zoom-controls">
          <button type="button" title="放大" onClick={() => adjustZoom(1.2)}>
            <ZoomIn size={14} />
          </button>
          <button type="button" title="缩小" onClick={() => adjustZoom(0.84)}>
            <ZoomOut size={14} />
          </button>
          <button type="button" title="重置视角" onClick={resetView}>
            <LocateFixed size={14} />
          </button>
          {onRefresh && (
            <button type="button" title="刷新图谱" onClick={onRefresh}>
              <RefreshCw size={14} />
            </button>
          )}
        </div>

        {hoveredNode && (
          <div className="obs-graph-tooltip">
            <strong>{hoveredNode.label}</strong>
            <span>
              {hoveredNode.exists
                ? `${hoveredNode.folder || '根目录'} · ${hoveredNode.degree} 条关联`
                : '未创建笔记（点击可创建）'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};
