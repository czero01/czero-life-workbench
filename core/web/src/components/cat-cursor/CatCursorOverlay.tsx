import React, { useEffect, useRef } from 'react';
import type { CatCursorPreferences } from '../../../../schema/weather.js';
import { useTheme } from '../../../../theme-runtime/index.js';
import { CatAudioEngine } from './catAudio.js';
import {
  createCatWorldState,
  hitTestCat,
  recordCatPointerMove,
  releaseCatGrab,
  startCatGrab,
  stepCatSimulation,
  triggerCatCelebrate,
  triggerCatClick,
  triggerCatMeow,
  triggerCatPet,
  triggerCatTreat,
  triggerCatWheel
} from './catPhysics.js';
import { CatStickerRenderer } from './catRenderer.js';
import { subscribeCatSynergy } from './catSynergy.js';
import type { CatKeepOutRect } from './catTypes.js';

export interface CatCursorOverlayProps {
  preferences: CatCursorPreferences;
  disabled?: boolean;
}

const TODO_CELEBRATIONS = [
  '又搞定一件！太强啦 ✨',
  '喵~ 效率拉满！',
  '离摸鱼又近一步 🐾',
  '干得漂亮喵~'
];

const JARVIS_REPLY_BUBBLES = [
  '贾维斯回消息啦 ✨',
  '喵！新回复已送达~',
  '快看看贾维斯怎么说 🐾'
];

const INTERACTIVE_TARGET_SELECTOR =
  'button, a, input, textarea, select, option, label, summary, [role="button"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="slider"], [role="switch"], [contenteditable="true"], .cm-editor, .cz-mold-item, .cz-btn';

function isEditableElement(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT') {
    const input = el as HTMLInputElement;
    const nonTextTypes = new Set([
      'checkbox',
      'radio',
      'range',
      'button',
      'submit',
      'reset',
      'color',
      'file'
    ]);
    return !nonTextTypes.has(input.type);
  }
  if (tag === 'TEXTAREA') return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest('.cm-editor, [contenteditable="true"]'));
}

function getEditableRect(el: HTMLElement | null): CatKeepOutRect | null {
  if (!el) return null;
  const box = (el.closest('.cm-editor') ?? el).getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return null;
  return {
    left: box.left,
    top: box.top,
    right: box.right,
    bottom: box.bottom
  };
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest(INTERACTIVE_TARGET_SELECTOR));
}

export const CatCursorOverlay: React.FC<CatCursorOverlayProps> = ({
  preferences,
  disabled = false
}) => {
  const { resolvedColorMode } = useTheme();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const prefsRef = useRef<CatCursorPreferences>(preferences);
  const isDarkRef = useRef<boolean>(resolvedColorMode === 'dark');

  useEffect(() => {
    prefsRef.current = preferences;
  }, [preferences]);

  useEffect(() => {
    isDarkRef.current = resolvedColorMode === 'dark';
  }, [resolvedColorMode]);

  const active = preferences.enabled && !disabled;

  // Toggle optional custom cursor class on root when dot or laser pointer mode is active
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const hideNative = active && preferences.pointerMode !== 'off';
    document.documentElement.classList.toggle('cz-cat-hide-cursor', hideNative);
    return () => {
      document.documentElement.classList.remove('cz-cat-hide-cursor');
    };
  }, [active, preferences.pointerMode]);

  useEffect(() => {
    if (!active) return;
    if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const renderer = new CatStickerRenderer();
    const audio = new CatAudioEngine();
    const world = createCatWorldState(window.innerWidth, window.innerHeight);

    audio.setConfig(
      prefsRef.current.soundEnabled,
      prefsRef.current.soundVolume,
      prefsRef.current.coat
    );

    let dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(vw * dpr));
      canvas.height = Math.max(1, Math.floor(vh * dpr));
      canvas.style.width = `${vw}px`;
      canvas.style.height = `${vh}px`;
    };
    resize();

    const reducedMotionQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let prefersReducedMotion = reducedMotionQuery?.matches ?? false;
    const onMotionChange = (e: MediaQueryListEvent) => {
      prefersReducedMotion = e.matches;
    };
    reducedMotionQuery?.addEventListener?.('change', onMotionChange);

    // Typing detection state
    let lastKeystrokeAt = -1e9;
    let activeEditableEl: HTMLElement | null = isEditableElement(document.activeElement)
      ? document.activeElement
      : null;

    // Grab / fling tracking
    let grabPending = false;
    let grabStartX = 0;
    let grabStartY = 0;
    const flingSamples: Array<{ x: number; y: number; t: number }> = [];

    let settingsPreview: Element | null = null;
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      settingsPreview = e.target instanceof Element
        ? e.target.closest('.cz-cat-settings')?.querySelector('.cz-cat-preview') ?? null
        : null;
      const prefs = prefsRef.current;
      const nowSec = performance.now() / 1000;

      if (grabPending && world.clip !== 'grabbed') {
        if (Math.hypot(e.clientX - grabStartX, e.clientY - grabStartY) >= 7) {
          grabPending = false;
          startCatGrab(world, e.clientX, e.clientY);
          flingSamples.length = 0;
          flingSamples.push({ x: e.clientX, y: e.clientY, t: nowSec });
        }
      }

      if (world.clip === 'grabbed') {
        flingSamples.push({ x: e.clientX, y: e.clientY, t: nowSec });
        while (flingSamples.length > 6) flingSamples.shift();
      }

      recordCatPointerMove(world, e.clientX, e.clientY, nowSec, {
        scale: prefs.scale,
        pointerMode: prefs.pointerMode,
        napWhileTyping: prefs.napWhileTyping,
        interactivePlay: prefs.interactivePlay,
        synergyBubbles: prefs.synergyBubbles
      });
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const prefs = prefsRef.current;
      audio.setConfig(prefs.soundEnabled, prefs.soundVolume, prefs.coat);
      if (prefs.soundEnabled) {
        audio.ensurePreloaded();
      }

      world.pointerDown = true;

      // Grab & toss: only grab if directly on cat AND target is NOT an interactive UI control (or Alt held)
      if (
        prefs.interactivePlay &&
        e.button === 0 &&
        hitTestCat(world, e.clientX, e.clientY, prefs.scale) &&
        (e.altKey || !isInteractiveTarget(e.target))
      ) {
        grabPending = true;
        grabStartX = e.clientX;
        grabStartY = e.clientY;
        return;
      }

      triggerCatClick(world, e.clientX, e.clientY, e.button, prefs.scale);
    };

    const onPointerUp = () => {
      world.pointerDown = false;
      grabPending = false;
      if (world.clip === 'grabbed') {
        let vx = 0;
        let vy = 0;
        if (flingSamples.length >= 2) {
          const first = flingSamples[0];
          const last = flingSamples[flingSamples.length - 1];
          const dt = Math.max(0.016, last.t - first.t);
          vx = (last.x - first.x) / dt;
          vy = (last.y - first.y) / dt;
        }
        flingSamples.length = 0;
        releaseCatGrab(world, vx, vy);
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      triggerCatClick(world, e.clientX, e.clientY, 2, prefsRef.current.scale);
    };

    const onWheel = (e: WheelEvent) => {
      if (prefersReducedMotion) return;
      triggerCatWheel(world, e.deltaY, e.deltaX);
    };

    const onDblClick = (e: MouseEvent) => {
      const prefs = prefsRef.current;
      if (!prefs.interactivePlay) return;
      if (isInteractiveTarget(e.target)) return;
      const selection = window.getSelection()?.toString().trim();
      if (selection) return;
      triggerCatTreat(world, e.clientX, e.clientY, window.innerWidth, window.innerHeight);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableElement(document.activeElement)) {
        activeEditableEl = document.activeElement;
        lastKeystrokeAt = performance.now();
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      if (isEditableElement(e.target as Element | null)) {
        activeEditableEl = e.target as HTMLElement;
        lastKeystrokeAt = performance.now();
      }
    };

    const onFocusOut = () => {
      window.setTimeout(() => {
        if (!isEditableElement(document.activeElement)) {
          activeEditableEl = null;
        }
      }, 60);
    };

    let synergyCount = 0;
    let lastSynergyAt = -1e9;
    const unsubSynergy = subscribeCatSynergy((evt) => {
      const prefs = prefsRef.current;
      const now = performance.now();
      if (evt.type === 'pet-now') {
        triggerCatPet(world, prefs.scale, true);
        return;
      }
      if (evt.type === 'drop-treat') {
        const tx = evt.x ?? Math.max(80, Math.min(window.innerWidth - 80, world.x - 110));
        const ty = evt.y ?? Math.max(90, Math.min(window.innerHeight - 80, world.y - 30));
        triggerCatTreat(world, tx, ty, window.innerWidth, window.innerHeight);
        return;
      }
      if (evt.type === 'test-meow') {
        triggerCatMeow(world, evt.text ?? '喵呜~', true);
        return;
      }
      if (evt.type === 'coat-changed') {
        triggerCatMeow(world, `换上「${evt.coatName}」啦 ✨`, false);
        return;
      }
      if (!prefs.synergyBubbles) return;
      if (now - lastSynergyAt < 1800) return;
      lastSynergyAt = now;
      synergyCount += 1;

      if (evt.type === 'todo-completed') {
        const text =
          evt.label ||
          TODO_CELEBRATIONS[synergyCount % TODO_CELEBRATIONS.length] ||
          '又搞定一件！';
        triggerCatCelebrate(world, text, prefs.scale, 'mew');
      } else if (evt.type === 'jarvis-reply') {
        const text =
          evt.label ||
          JARVIS_REPLY_BUBBLES[synergyCount % JARVIS_REPLY_BUBBLES.length] ||
          '贾维斯回消息啦~';
        triggerCatCelebrate(world, text, prefs.scale, 'mew');
      }
    });

    window.addEventListener('resize', resize);
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    window.addEventListener('pointercancel', onPointerUp, { passive: true });
    window.addEventListener('contextmenu', onContextMenu, { passive: true });
    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('dblclick', onDblClick, { passive: true });
    window.addEventListener('keydown', onKeyDown, { passive: true });
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);

    let rafId = 0;
    let lastTs = performance.now();

    const frame = (ts: number) => {
      rafId = window.requestAnimationFrame(frame);
      if (document.hidden) {
        lastTs = ts;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;

      const prefs = prefsRef.current;
      audio.setConfig(prefs.soundEnabled, prefs.soundVolume, prefs.coat);

      const typingRecently =
        Boolean(activeEditableEl && document.contains(activeEditableEl)) &&
        ts - lastKeystrokeAt < 4500;

      if (prefersReducedMotion) {
        world.clip = 'sleep';
        world.fxZzz = 0.7;
        world.fxPhase += dt * 0.3;
      } else {
        stepCatSimulation(
          world,
          {
            viewportWidth: window.innerWidth,
            viewportHeight: window.innerHeight,
            isTyping: typingRecently,
            typingAvoidRect: typingRecently ? getEditableRect(activeEditableEl) : null
          },
          {
            scale: prefs.scale,
            pointerMode: prefs.pointerMode,
            napWhileTyping: prefs.napWhileTyping,
            interactivePlay: prefs.interactivePlay,
            synergyBubbles: prefs.synergyBubbles
          },
          dt
        );
      }

      // Drain queued one-shot sound cues & sync continuous audio loops
      while (world.soundQueue.length > 0) {
        const cue = world.soundQueue.shift();
        if (cue) audio.playCue(cue);
      }
      audio.syncLoops(world.clip, dt);

      // Clear and render frame
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      // The large in-panel preview takes over while choosing a coat.
      if (settingsPreview?.isConnected && settingsPreview.classList.contains('is-visible')) {
        if (world.pointerInside) renderer.drawPointerOverlay(ctx, world, prefs.pointerMode);
        return;
      }
      renderer.render(
        ctx,
        world,
        prefs.coat,
        prefs.scale,
        prefs.pointerMode,
        dpr,
        isDarkRef.current
      );
    };

    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      unsubSynergy();
      audio.dispose();
      renderer.dispose();
      reducedMotionQuery?.removeEventListener?.('change', onMotionChange);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('dblclick', onDblClick);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
    };
  }, [active]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      className="cz-cat-cursor-canvas"
      data-testid="cat-cursor-overlay"
      aria-hidden="true"
    />
  );
};
