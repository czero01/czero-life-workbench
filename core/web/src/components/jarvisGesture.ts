// Coordinates in CSS pixels from the centre of the field, positive Y upwards.
export function bindJarvisGesture(stage: HTMLElement, invalidate: () => void) {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const motion = {
    x: 0,
    y: 0,
    hover: 0,
    charge: 0,
    spinX: 0,
    spinY: 0,
    burstX: 0,
    burstY: 0,
    wave: 2,
    power: 0,
    velocityX: 0,
    velocityY: 0
  };
  let targetX = 0,
    targetY = 0,
    inside = false,
    dragged = false,
    suppressClick = false;
  let down: { id: number; x: number; y: number; time: number; last: number } | null = null;
  let state = 'idle';
  function describe(gesture: string) {
    if (state === gesture) return;
    state = gesture;
    stage.dataset.gesture = gesture;
  }
  function point(e: PointerEvent) {
    const rect = stage.getBoundingClientRect();
    targetX = e.clientX - rect.left - rect.width / 2;
    targetY = rect.top + rect.height / 2 - e.clientY;
    if (!inside) {
      motion.x = targetX;
      motion.y = targetY;
    }
    inside = true;
  }
  function radius() {
    return Math.max(
      40,
      Math.min(
        stage.clientHeight * 0.38,
        stage.clientWidth * (stage.clientWidth < 650 ? 0.31 : 0.2),
        264
      )
    );
  }
  function move(e: PointerEvent) {
    if (!e.isPrimary || (down && e.pointerId !== down.id)) return;
    const oldX = targetX,
      oldY = targetY;
    point(e);
    if (down) {
      if (Math.hypot(targetX - down.x, targetY - down.y) > 5) dragged = true;
      if (dragged) {
        const rate = 1.68 / radius();
        const dx = (targetX - oldX) * rate,
          dy = (targetY - oldY) * rate;
        motion.spinX += dx;
        motion.spinY += dy;
        const dt = Math.max(0.008, (e.timeStamp - down.last) / 1000);
        motion.velocityX = Math.max(-6, Math.min(6, 0.5 * motion.velocityX + (0.5 * dx) / dt));
        motion.velocityY = Math.max(-6, Math.min(6, 0.5 * motion.velocityY + (0.5 * dy) / dt));
        describe('drag');
      }
      down.last = e.timeStamp;
    } else describe(Math.hypot(targetX, targetY) < radius() * 1.18 ? 'hover' : 'idle');
    if (reduced?.matches && down) invalidate();
  }
  function press(e: PointerEvent) {
    if (
      !e.isPrimary ||
      e.button !== 0 ||
      down ||
      (e.target as Element).closest('.j-node, .j-brief-controls')
    )
      return;
    point(e);
    dragged = false;
    suppressClick = false;
    motion.velocityX = motion.velocityY = 0;
    down = { id: e.pointerId, x: targetX, y: targetY, time: e.timeStamp, last: e.timeStamp };
    const origin = (e.target as Element).closest('button') ?? stage;
    origin.setPointerCapture?.(e.pointerId);
    describe('hold');
    invalidate();
  }
  function release(e: PointerEvent) {
    if (!down || down.id !== e.pointerId) return;
    const duration = e.timeStamp - down.time;
    suppressClick = dragged || duration > 340 || e.type === 'pointercancel';
    if (e.timeStamp - down.last > 100 || e.type === 'pointercancel')
      motion.velocityX = motion.velocityY = 0;
    motion.burstX = targetX;
    motion.burstY = targetY;
    motion.wave = 0;
    motion.power = 0.55 + 0.8 * motion.charge;
    down = null;
    if (e.pointerType !== 'mouse') inside = false;
    describe('idle');
    invalidate();
  }
  function leave() {
    if (!down) {
      inside = false;
      describe('idle');
    }
  }
  function avoidClick(e: MouseEvent) {
    if (suppressClick && e.detail && (e.target as Element).closest('.j-heart')) {
      e.preventDefault();
      e.stopPropagation();
    }
    suppressClick = false;
  }
  function cancel() {
    down = null;
    inside = false;
    motion.velocityX = motion.velocityY = 0;
    describe('idle');
  }
  const abort = new AbortController();
  const signal = abort.signal;
  stage.addEventListener('pointermove', move, { signal, passive: true });
  stage.addEventListener('pointerdown', press, { signal });
  stage.addEventListener('pointerup', release, { signal });
  stage.addEventListener('pointercancel', release, { signal });
  stage.addEventListener('pointerleave', leave, { signal });
  stage.addEventListener('click', avoidClick, { signal, capture: true });
  window.addEventListener('blur', cancel, { signal });
  return {
    motion,
    advance(dt: number) {
      const m = motion;
      const damp = (x: number, v: number, speed: number) => x + (v - x) * (1 - Math.exp(-dt * speed));
      if (reduced?.matches) {
        m.hover = m.charge = m.velocityX = m.velocityY = 0;
        m.wave = 2;
        return;
      }
      m.x = damp(m.x, targetX, 25);
      m.y = damp(m.y, targetY, 25);
      m.hover = damp(m.hover, inside ? 1 : 0, inside ? 18 : 5);
      m.charge = damp(m.charge, down ? (dragged ? 0.58 : 1) : 0, down ? 4 : 8);
      if (!down) {
        m.spinX += m.velocityX * dt;
        m.spinY += m.velocityY * dt;
        m.velocityX *= Math.exp(-dt * 3);
        m.velocityY *= Math.exp(-dt * 3);
      }
      m.wave = Math.min(2, m.wave + dt);
    },
    destroy() {
      abort.abort();
    }
  };
}
export type JarvisGesture = ReturnType<typeof bindJarvisGesture>;
