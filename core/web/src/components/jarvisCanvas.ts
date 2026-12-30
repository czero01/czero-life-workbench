import type { FieldInput } from './jarvisField.js';
import type { JarvisGesture } from './jarvisGesture.js';

// Same gestures and data lens on devices without a usable WebGL context.
export function createCanvasField(
  canvas: HTMLCanvasElement,
  read: () => FieldInput,
  gesture: JarvisGesture
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('No 2D context');
  const stage = canvas.parentElement!;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let width = 0,
    height = 0,
    r = 0,
    baseRadius = 0,
    dpr = 1,
    frame = 0,
    time = 0,
    last = performance.now(),
    lens = 0;
  const accents = ['#ff9e60', '#ff7653', '#60c6ff', '#ad86ff'];
  const tau = Math.PI * 2;
  let seed = 507621;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 4294967296;
  };
  const seeds = Array.from({ length: 750 }, () => [rand() - 0.5, rand() - 0.5, rand() * 2 - 1]);
  const hubs: Array<[number, number]> = [];
  const m = gesture.motion;
  function draw(now: number) {
    if (!ctx || !r) return;
    const dt = Math.min(0.075, (now - last) * 0.001);
    last = now;
    const state = read();
    const mode = state.voice?.phase;
    const thinking = mode === 'thinking';
    const energy = state.voice?.energy;
    const beat = energy?.syllable ? Math.exp(-Math.max(0, now - energy.syllable) / 160) : 0;
    const sound = reduced.matches ? 0 : Math.max(energy?.level ?? 0, beat * 0.7);
    gesture.advance(dt);
    r = baseRadius * m.zoom;
    if (!reduced.matches) time += dt * (thinking ? 1.85 : state.phase === 'idle' ? 0.56 : 1.28);
    lens += ((state.lens >= 0 ? 1 : 0) - lens) * (reduced.matches ? 1 : 1 - Math.exp(-dt * 9));
    ctx.setTransform(dpr, 0, 0, -dpr, width * dpr * 0.5, height * dpr * 0.5);
    ctx.clearRect(-width * 0.5, -height * 0.5, width, height);
    ctx.globalCompositeOperation = 'lighter';
    const hue = ctx.createLinearGradient(-r, -0.42 * r, r, 0.42 * r);
    const palette =
      mode === 'listening'
        ? ['#706fff', '#59c5ff', '#75ffe6']
        : thinking
          ? ['#8265ff', '#c593ff', '#f5cbff']
          : mode === 'speaking'
            ? ['#ff583a', '#ff9d60', '#fff399']
            : ['#ff642d', '#ac7aff', '#54e1ff'];
    palette.forEach((color, i) => hue.addColorStop(i / 2, color));
    function distort(x: number, y: number) {
      const dx = x - m.x,
        dy = y - m.y;
      const k = (m.hover * 0.84 - m.charge * 2.2) * Math.exp((-3.6 * (dx * dx + dy * dy)) / (r * r));
      const bx = x - m.burstX,
        by = y - m.burstY;
      const dist = Math.hypot(bx, by);
      const wave =
        (m.power * Math.exp(-30 * (dist / r - 3 * m.wave) ** 2 - 2 * m.wave) * 0.42 * r) /
        Math.max(dist, 1);
      return [x + dx * k + bx * wave, y + dy * k + by * wave];
    }
    ctx.lineWidth = 0.65;
    ctx.fillStyle = hue;
    seeds.forEach(([sx, sy, size], i) => {
      const [x, y] = distort(sx * width, sy * height);
      ctx!.globalAlpha = 0.16 + 0.13 * Math.sin(i + time);
      ctx!.fillRect(x, y, 1.5 + size, 1.5 + size);
    });
    hubs.forEach(([x, y], i) => {
      ctx!.strokeStyle = accents[i];
      ctx!.globalAlpha = state.active === i ? 0.53 : 0.16;
      for (let n = 0; n < 13; n++) {
        ctx!.beginPath();
        ctx!.moveTo(x, y);
        ctx!.bezierCurveTo(
          x * 0.78,
          y + Math.sin(n * 4 + time) * r * 0.26,
          x * 0.48,
          y * 0.31 + r * 0.17 * Math.cos(n + time),
          Math.sign(x) * r * 0.78,
          Math.sign(y) * r * 0.55
        );
        ctx!.stroke();
      }
      ctx!.beginPath();
      for (let j = 0; j < 36; j++) {
        const [ax, ay] = seeds[i * 70 + j];
        const [x2, y2] = distort(x + ax * r * 2, y + ay * r * 1.5);
        if (j % 4 === 0) ctx!.moveTo(x, y);
        ctx!.lineTo(x2, y2);
      }
      ctx!.stroke();
    });
    const color = state.lens >= 0 ? accents[state.lens] : hue;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    if (m.hover > 0.01 || m.wave < 1) {
      for (let j = 0; j < 320; j++) {
        const [angle, shift, seed] = seeds[j];
        const a = tau * angle + time;
        const shock = j < 160;
        const distance = shock
          ? (m.wave * 2.7 + 0.1 * seed) * r
          : r * (0.16 + shift * 0.21) * (1 - 0.65 * m.charge);
        const x = (shock ? m.burstX : m.x) + Math.cos(a) * distance;
        const y = (shock ? m.burstY : m.y) + Math.sin(a) * distance;
        ctx.globalAlpha = shock ? Math.max(0, 1 - m.wave * 1.3) * 0.65 : m.hover * 0.45;
        ctx.fillRect(x, y, 1.7, 1.7);
      }
    }
    const tilt = 0.46 + Math.sin(time * 0.3) * 0.2 + m.spinY + (thinking ? time * 0.42 : 0);
    if (lens < 1) {
      ctx.globalAlpha = (1 - lens) * 0.86;
      ctx.beginPath();
      ctx.arc(0, 0, r * (0.95 + 0.088 * sound - (thinking ? 0.08 : 0)), 0, tau);
      ctx.stroke();
    }
    if (mode === 'listening' || mode === 'speaking') {
      ctx.globalAlpha = 0.21 + sound * 0.28;
      for (let i = -4; i <= 4; i++) {
        ctx.beginPath();
        for (let j = -180; j <= 180; j++) {
          const x = j / 60;
          const y =
            (0.056 + 0.34 * sound) * Math.sin(4 * x - 5 * time + i * 0.23) * Math.exp(-x * x * 0.34);
          ctx.lineTo(x * r, y * r);
        }
        ctx.stroke();
      }
    }
    const c = Math.cos(tilt),
      s = Math.sin(tilt);
    for (let band = 0; band < 78; band++) {
      const v = (band / 77) * 2 - 1;
      ctx.globalAlpha = 0.135 + 0.106 * Math.cos(v * 14 + time);
      ctx.beginPath();
      for (let j = 0; j <= 140; j++) {
        const a = (j / 140) * tau;
        const phi =
          v * 1.46 +
          (0.34 * Math.sin(a * 2 + time + v * 4) + 0.13 * Math.cos(a * 3 + time * 1.7)) * Math.cos(v);
        const radius =
          r *
          (0.93 +
            0.038 * Math.sin(a * 3 + v * 4 + time) +
            sound * (0.11 + 0.071 * Math.sin(a * 6 + time * 5)) -
            (thinking ? 0.085 : 0));
        const x = Math.cos(phi) * Math.cos(a - m.spinX) * radius;
        const y = Math.sin(phi) * radius;
        const ra = a + v * 0.85 + time * 0.38;
        const ring = r * (0.89 + v * 0.1 + 0.055 * Math.sin(a * 3 + time));
        const [u, w] = distort(
          (x * c - y * s) * (1 - lens) + Math.cos(ra) * ring * lens,
          (x * s + y * c) * (1 - lens) + Math.sin(ra) * ring * lens
        );
        if (j === 0) ctx.moveTo(u, w);
        else ctx.lineTo(u, w);
        if (j % 2 === 0) ctx.fillRect(u, w, 1.45, 1.45);
      }
      ctx.stroke();
    }
    if (stage.dataset.expanded === 'true') {
      ctx.save();
      ctx.rotate(0.17 + 0.105 * m.gazeX + 0.09 * Math.sin(m.spinY));
      const inclination = 0.225 + 0.065 * m.gazeY + 0.085 * Math.sin(m.spinY + time * 0.19);
      const scale = Math.min((width * (width <= 650 ? 0.46 : 0.355)) / (2.55 * r), 1);
      const ringRadius = (1 - 0.22 * m.charge) * r;
      for (let i = -10; i <= 10; i++) {
        const edge = (2.13 + i * 0.033) * ringRadius;
        const major = scale * edge;
        const minor = edge * inclination;
        const cutoff = Math.asin(Math.min(1, r / major));
        ctx.globalAlpha = (0.11 + 0.45 * Math.exp(-Math.abs(i) * 0.42)) * (1 + 0.7 * m.speed);
        ctx.beginPath();
        const start = Math.PI / 2 + cutoff;
        ctx.ellipse(0, 0, major, minor, 0, start, 1.5 * Math.PI - cutoff * lens);
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(0, 0, major, minor, 0, 1.5 * Math.PI + cutoff * lens, 2.5 * Math.PI - cutoff);
        ctx.stroke();
      }
      for (const [a, b, size] of seeds) {
        const angle = a * tau + time * (0.4 + b * 0.18) + m.spinX;
        const edge = (2.13 + b * 0.72) * ringRadius;
        const x = edge * scale * Math.cos(angle);
        const y = edge * inclination * Math.sin(angle);
        if (Math.abs(x) < r && (y > 0 || lens > 0.5)) continue;
        ctx.globalAlpha = 0.46 + 0.38 * size;
        ctx.fillRect(x, y + size * 3, 1.7 + size, 1.7 + size);
      }
      ctx.restore();
    }
    for (let i = 0; i < 2; i++) {
      ctx.globalAlpha = 0.29;
      ctx.beginPath();
      ctx.ellipse(
        0,
        0,
        Math.min(width * 0.44, r * 1.6),
        r * 0.53,
        (i ? -0.26 : 0.19) + 0.08 * Math.cos(time) + (thinking ? time * 0.61 : 0),
        0,
        tau
      );
      ctx.stroke();
    }
  }
  function tick(now: number) {
    if (now - last >= 1000 / 32) draw(now);
    frame = requestAnimationFrame(tick);
  }
  function start() {
    cancelAnimationFrame(frame);
    if (document.hidden || !r) return;
    draw(performance.now());
    if (!reduced.matches) frame = requestAnimationFrame(tick);
  }
  function resize() {
    width = stage.clientWidth;
    height = stage.clientHeight;
    dpr = Math.min(1.6, window.devicePixelRatio || 1);
    r = baseRadius = gesture.resize(width, height);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    hubs.length = 0;
    stage
      .querySelectorAll<HTMLElement>('.j-node')
      .forEach((el) => hubs.push([el.offsetLeft - width / 2, height / 2 - el.offsetTop]));
    start();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  resize();
  reduced.addEventListener('change', start);
  document.addEventListener('visibilitychange', start);
  return {
    redraw: () => {
      if (reduced.matches) start();
    },
    destroy: () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      reduced.removeEventListener('change', start);
      document.removeEventListener('visibilitychange', start);
    }
  };
}
