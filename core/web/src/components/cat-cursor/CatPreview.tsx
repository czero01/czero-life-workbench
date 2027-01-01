import React, { useEffect, useRef } from 'react';
import type { CatCursorCoat } from '../../../../schema/weather.js';
import {
  createCatWorldState,
  stepCatSimulation,
  triggerCatClick,
  triggerCatMeow,
  triggerCatPet,
  triggerCatTreat,
  triggerCatWheel
} from './catPhysics.js';
import { CatStickerRenderer } from './catRenderer.js';
import { subscribeCatSynergy } from './catSynergy.js';

const width = 180,
  height = 132;
const input = { viewportWidth: width, viewportHeight: height, isTyping: false, typingAvoidRect: null };
const config = {
  scale: 1.6,
  pointerMode: 'off' as const,
  napWhileTyping: false,
  interactivePlay: true,
  synergyBubbles: false
};

export function CatPreview({ coat }: { coat: CatCursorCoat }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const current = useRef(coat);
  useEffect(() => {
    current.current = coat;
  }, [coat]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || /jsdom/i.test(navigator.userAgent)) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const renderer = new CatStickerRenderer();
    const w = createCatWorldState(width, height);
    const x = width * 0.46,
      y = height - 21;
    w.x = x;
    w.y = y;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let glance = 0,
      last = 0,
      raf = 0;
    const onPoint = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      glance = Math.tanh((e.clientX - rect.left - rect.width * 0.5) / 100) * 0.42;
    };
    const onLeave = () => {
      glance = 0;
    };
    const onWheel = (e: WheelEvent) => {
      if (!motion.matches) triggerCatWheel(w, e.deltaY, e.deltaX);
    };
    const onPaw = (e: PointerEvent) => {
      if (!motion.matches) triggerCatClick(w, x - 28, y - 12, e.button, config.scale);
    };
    const unsub = subscribeCatSynergy((evt) => {
      if (motion.matches) return;
      if (evt.type === 'pet-now') triggerCatPet(w, config.scale, false);
      if (evt.type === 'drop-treat') triggerCatTreat(w, x - 28, y - 4, width, height);
      if (evt.type === 'test-meow' || evt.type === 'coat-changed') triggerCatMeow(w);
    });
    const frame = (ts: number) => {
      raf = requestAnimationFrame(frame);
      if (ts - last < (motion.matches ? 120 : 1000 / 30 - 1)) return;
      const dt = Math.min(0.05, (ts - last) / 1000);
      last = ts;
      if (!motion.matches) {
        w.idleSeconds = 0;
        stepCatSimulation(w, input, config, dt);
        w.headLookYaw += (glance - w.headLookYaw) * (1 - Math.exp(-dt * 8));
      }
      w.pointerInside = false;
      w.x = x;
      w.y = y;
      w.bubble = null;
      w.soundQueue.length = 0;
      ctx.setTransform(2, 0, 0, 2, 0, 0);
      ctx.clearRect(0, 0, width, height);
      renderer.render(ctx, w, current.current, config.scale, 'off', 2, false);
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        const visible = entry.intersectionRatio > 0.45;
        canvas.classList.toggle('is-visible', visible);
        cancelAnimationFrame(raf);
        if (visible) raf = requestAnimationFrame(frame);
      },
      { threshold: [0.45, 0.5] }
    );
    observer.observe(canvas);
    const section = canvas.closest<HTMLElement>('.cz-cat-settings');
    section?.addEventListener('pointermove', onPoint);
    section?.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('pointerdown', onPaw);
    canvas.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
      renderer.dispose();
      unsub();
      section?.removeEventListener('pointermove', onPoint);
      section?.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('pointerdown', onPaw);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, []);
  return (
    <div className="cz-cat-scene" aria-hidden="true">
      <svg viewBox="0 0 180 132" fill="none" className="cz-cat-mat">
        <ellipse cx="87" cy="110" rx="71" ry="14" fill="currentColor" opacity=".20" />
        <ellipse
          cx="87"
          cy="109"
          rx="64"
          ry="10"
          stroke="currentColor"
          opacity=".42"
          strokeDasharray="3 4"
        />
        <path
          d="M139 28q1 10 8 11-7 1-8 11-1-10-8-11 7-1 8-11M28 62q1 7 6 8-5 1-6 8-1-7-6-8 5-1 6-8"
          fill="currentColor"
        />
        <circle cx="147" cy="57" r="2.3" fill="currentColor" opacity=".66" />
        <circle cx="35" cy="51" r="2" fill="currentColor" opacity=".55" />
      </svg>
      <canvas className="cz-cat-preview" width={width * 2} height={height * 2} ref={ref} />
    </div>
  );
}
