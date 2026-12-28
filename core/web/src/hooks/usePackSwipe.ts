import { useRef, type TouchEvent } from 'react';
import { useMobileLayout } from './useMobileLayout.js';

type Swipe = { x: number; y: number; offset: number };

// The scrolling content owns the vertical axis. An intentional horizontal drag
// moves the selected pack and releases into the neighbouring pack.
export function usePackSwipe(onStep: (direction: number) => boolean) {
  const mobile = useMobileLayout();
  const drag = useRef<Swipe | null>(null);

  function reset(panel: HTMLElement) {
    const offset = drag.current?.offset ?? 0;
    panel.style.removeProperty('translate');
    drag.current = null;
    if (offset && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      panel.animate?.([{ translate: offset + 'px' }, { translate: '0' }], {
        duration: 240,
        easing: 'cubic-bezier(.2,.74,.23,1)'
      });
    }
  }

  function onTouchStart(event: TouchEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (drag.current) reset(event.currentTarget);
    if (
      event.touches.length !== 1 ||
      target.closest('input, textarea, select, a, button, [contenteditable]')
    )
      return;
    for (let el: HTMLElement | null = target; el && el !== event.currentTarget; el = el.parentElement) {
      if (el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX)) return;
    }
    const touch = event.touches[0];
    drag.current = { x: touch.clientX, y: touch.clientY, offset: 0 };
  }

  function onTouchMove(event: TouchEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || !event.touches.length) return;
    const touch = event.touches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) return reset(event.currentTarget);
    if (Math.abs(dx) <= Math.max(10, Math.abs(dy) * 2)) return;
    start.offset = Math.sign(dx) * Math.min(100, Math.abs(dx) * 0.42);
    event.currentTarget.style.translate = start.offset + 'px';
  }

  function onTouchEnd(event: TouchEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || !event.changedTouches.length) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (
      Math.abs(dx) >= 65 &&
      Math.abs(dx) > Math.abs(dy) * 2 &&
      !window.getSelection()?.toString() &&
      onStep(dx < 0 ? 1 : -1)
    ) {
      drag.current = null;
    } else {
      reset(event.currentTarget);
    }
  }

  if (!mobile) return {};
  return {
    onTouchStart,
    onTouchMove,
    onTouchEnd,
    onTouchCancel: (event: TouchEvent<HTMLDivElement>) => reset(event.currentTarget)
  };
}
