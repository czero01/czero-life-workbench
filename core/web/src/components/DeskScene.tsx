import React, { useEffect, useRef, useState } from 'react';
import type { Studio } from './studio.js';

const characters = [
  { id: 'core-review', label: '活跃足迹与复盘', x: 21, y: 63 },
  { id: 'core-focus', label: '今日主焦', x: 49, y: 52 },
  { id: 'core-inbox', label: '灵感速记收件箱', x: 76, y: 64 }
];

export function DeskScene({ onSelect, enabled, completed }: {
  onSelect?: (id: string, source: HTMLElement) => void;
  enabled: string[];
  completed: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<Studio | null>(null);
  const [ready, setReady] = useState(false);
  const previous = useRef(completed);
  useEffect(() => {
    if (completed > previous.current) scene.current?.celebrate();
    previous.current = completed;
  }, [completed]);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !window.WebGL2RenderingContext) return;
    let cancelled = false;
    const lost = () => setReady(false);
    const restored = () => setReady(true);
    element.addEventListener('webglcontextlost', lost);
    element.addEventListener('webglcontextrestored', restored);
    void import('./studio.js').then(({ createStudio }) => {
      if (cancelled) return;
      scene.current = createStudio(element);
      setReady(true);
    }).catch(() => {
      // The local poster and native buttons also work on devices without WebGL.
      if (!cancelled) setReady(false);
    });
    return () => {
      cancelled = true;
      element.removeEventListener('webglcontextlost', lost);
      element.removeEventListener('webglcontextrestored', restored);
      scene.current?.dispose();
      scene.current = null;
    };
  }, []);

  return <div className="desk-scene" role="group" aria-label="板块快捷入口">
    {!ready && <img src="/studio.webp" alt="" />}
    <canvas ref={canvas} aria-hidden="true" />
    {characters.map(({ id, label, x, y }, i) =>
      <button key={id} type="button" className="scene-hit"
        style={{ left: x + '%', top: y + '%' }}
        aria-label={enabled.includes(id) ? '打开' + label : '和小伙伴打招呼'}
        onPointerEnter={() => scene.current?.focus(i)} onPointerLeave={() => scene.current?.focus(-1)}
        onFocus={() => scene.current?.focus(i)} onBlur={() => scene.current?.focus(-1)}
        onClick={event => enabled.includes(id) ? onSelect?.(id, event.currentTarget) : scene.current?.celebrate()}>
        <span>{enabled.includes(id) ? label : '打个招呼'}</span>
      </button>
    )}
  </div>;
}
