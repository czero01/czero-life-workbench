import type { CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { isTauriDesktop } from '../utils/desktopBridge.js';

export interface CabinOrigin {
  kind: 'rail' | 'card' | 'scene';
  element: HTMLElement;
  gutter: number;
  style: CSSProperties & { '--source-rect': string };
}

export function cabinOrigin(element: HTMLElement): CabinOrigin {
  const rect = element.getBoundingClientRect();
  const kind = element.closest('.work-rail') ? 'rail' : element.closest('.desk-scene') ? 'scene' : 'card';
  return {
    kind,
    element,
    gutter: window.innerWidth - document.body.clientWidth,
    style: {
      '--source-x': rect.left + rect.width / 2 + 'px',
      '--source-y': rect.top + rect.height / 2 + 'px',
      '--source-rect': `inset(${rect.top}px ${innerWidth - rect.right}px ${innerHeight - rect.bottom}px ${rect.left}px round 18px)`
    } as CabinOrigin['style']
  };
}

let cancelMotion: (() => void) | undefined;

// Keep the real source mounted. The browser pairs its surface and title with
// the live detail view, so the return trip targets the current grid position.
export function transitionCabin(origin: CabinOrigin | undefined, direction: 'open' | 'close' | 'navigate', update: () => void) {
  cancelMotion?.();
  const source = origin?.element;
  const documentUnfocused =
    typeof document !== 'undefined' &&
    (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()));
  if (
    !origin ||
    !source?.isConnected ||
    !document.startViewTransition ||
    isTauriDesktop() ||
    documentUnfocused ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  ) {
    update();
    return;
  }

  const root = document.documentElement;
  if (direction === 'navigate') {
    root.dataset.railNavigation = '';
    root.style.setProperty('--rail-from', origin.style['--source-rect']);
  } else {
    root.dataset.cabinMotion = direction;
    source.dataset.cabinSource = origin.kind;
  }
  const transition = document.startViewTransition(() => flushSync(update));
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    try {
      transition.skipTransition();
    } catch {
      // ignore if already finished
    }
    cleanup();
  };
  const cleanup = () => {
    if (watchdog !== undefined) {
      clearTimeout(watchdog);
      watchdog = undefined;
    }
    if (cancelMotion !== cancel) return;
    delete source.dataset.cabinSource;
    delete root.dataset.cabinMotion;
    delete root.dataset.railNavigation;
    root.style.removeProperty('--rail-from');
    cancelMotion = undefined;
  };
  cancelMotion = cancel;
  watchdog = setTimeout(cancel, 650);
  void transition.finished.then(cleanup, cleanup);
}
