import type {
  CatClip,
  CatInputSnapshot,
  CatKeepOutRect,
  CatSimConfig,
  CatSoundCue,
  CatWorldState
} from './catTypes.js';

const TAU = Math.PI * 2;
const REST_YAW = -Math.PI * 0.22; // Iconic -40° 3/4 view showing both eyes & curved tail
const GRAVITY = 1580;
// Keep the ears, lifted tail and sticker edge inside the viewport. Targets at
// the very corners must use the same bounds as steering or a chase never ends.
const SIDE_CLEARANCE = 39;
const TOP_CLEARANCE = 62;

const PET_BUBBLES = ['呼噜呼噜~', '好舒服喵~', '再摸一下嘛', '发出满意的呼噜声'];
const TREAT_BUBBLES = ['真香！🐟', '谢谢投喂喵~', '小鱼干万岁！', '一口炫完！'];
const THROW_BUBBLES = ['起飞啦喵！', '平稳着陆 ✨', '轻一点嘛~', '猫咪空翻！'];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function normalizeAngle(a: number): number {
  let out = ((a + Math.PI) % TAU + TAU) % TAU - Math.PI;
  if (out < -Math.PI) out += TAU;
  return out;
}

function lerpAngle(current: number, target: number, t: number): number {
  const diff = normalizeAngle(target - current);
  return normalizeAngle(current + diff * clamp(t, 0, 1));
}

function pickFrom(list: readonly string[], seed: number): string {
  return list[Math.abs(Math.floor(seed)) % list.length] ?? list[0] ?? '喵~';
}

export function createCatWorldState(viewportWidth = 1280, viewportHeight = 800): CatWorldState {
  const startX = clamp(viewportWidth * 0.78, 80, Math.max(80, viewportWidth - 80));
  const startY = clamp(viewportHeight * 0.76, 80, Math.max(80, viewportHeight - 80));
  return {
    x: startX,
    y: startY,
    vx: 0,
    vy: 0,
    zHeight: 0,
    vz: 0,
    yaw: REST_YAW,
    targetYaw: REST_YAW,
    pitch: 0,
    roll: 0,
    squash: 1,
    clip: 'sit',
    clipTime: 0,
    animPhase: 0,
    tailPhase: 0,
    blinkTimer: 2.6,
    blinkAmount: 0,
    earTwitchTimer: 4.5,
    earTwitchAmount: 0,
    idleSeconds: 0,
    sleepOriginX: startX,
    sleepOriginY: startY,
    rollAngle: 0,
    rollSpeed: 0,
    rollBlend: 0,
    rollRecoverTimer: 0,
    grabSwing: 0,
    grabOffsetX: 0,
    grabOffsetY: 0,
    headLookYaw: 0,
    fxZzz: 0,
    fxHearts: 0,
    fxStars: 0,
    fxMeow: 0,
    fxPhase: 0,
    pointerX: startX - 30,
    pointerY: startY - 24,
    pointerInside: false,
    pointerDown: false,
    lastPointerX: startX - 30,
    lastPointerY: startY - 24,
    samples: [],
    treat: null,
    nextTreatId: 1,
    bubble: null,
    particles: [],
    impacts: [],
    laserTrail: [],
    soundQueue: [],
    pendingClickTarget: null,
    typingNapAnchor: null,
    affection: 0,
    time: 0
  };
}

export function enqueueCatSound(world: CatWorldState, cue: CatSoundCue): void {
  if (world.soundQueue.length < 8) {
    world.soundQueue.push(cue);
  }
}

export function showCatBubble(
  world: CatWorldState,
  text: string,
  opts?: { duration?: number; loud?: boolean }
): void {
  const clean = text.trim();
  if (!clean) return;
  world.bubble = {
    text: clean.slice(0, 48),
    age: 0,
    duration: opts?.duration ?? 3.4,
    loud: Boolean(opts?.loud)
  };
}

export function spawnCatParticles(
  world: CatWorldState,
  kind: 'heart' | 'crumb' | 'sparkle' | 'ripple',
  x: number,
  y: number,
  count: number
): void {
  for (let i = 0; i < count; i++) {
    if (world.particles.length >= 42) {
      world.particles.shift();
    }
    const angle = (TAU * i) / Math.max(1, count) + (Math.random() - 0.5) * 0.5;
    if (kind === 'heart') {
      world.particles.push({
        kind,
        x: x + (Math.random() - 0.5) * 26,
        y: y - 16 - Math.random() * 10,
        vx: (Math.random() - 0.5) * 18,
        vy: -26 - Math.random() * 20,
        age: 0,
        life: 1.15 + Math.random() * 0.45,
        size: 5 + Math.random() * 3.5,
        color: i % 2 === 0 ? '#f3a83b' : '#f26d7d'
      });
    } else if (kind === 'ripple') {
      world.particles.push({
        kind,
        x,
        y: y - 8,
        vx: 0,
        vy: 0,
        age: 0,
        life: 0.9,
        size: 16,
        color: '#f3b74f'
      });
    } else if (kind === 'crumb') {
      world.particles.push({
        kind,
        x,
        y,
        vx: Math.cos(angle) * (42 + Math.random() * 48),
        vy: Math.sin(angle) * (24 + Math.random() * 36) - 42,
        age: 0,
        life: 0.65 + Math.random() * 0.25,
        size: 2.5 + Math.random() * 2.5,
        color: i % 2 === 0 ? '#f2b857' : '#e08b36'
      });
    } else {
      world.particles.push({
        kind,
        x: x + (Math.random() - 0.5) * 22,
        y: y - 12 + (Math.random() - 0.5) * 14,
        vx: Math.cos(angle) * (28 + Math.random() * 32),
        vy: -22 - Math.random() * 34,
        age: 0,
        life: 0.8 + Math.random() * 0.35,
        size: 3.5 + Math.random() * 2.5,
        color: i % 2 === 0 ? '#f7c548' : '#ff8a5b'
      });
    }
  }
}

export function hitTestCat(world: CatWorldState, px: number, py: number, scale: number): boolean {
  const dx = (px - world.x) / scale;
  const dy = (py - world.y + world.zHeight) / scale;
  if (world.clip === 'sleep' || world.clip === 'lieDown') {
    return (dx / 26) ** 2 + ((dy + 12) / 17) ** 2 <= 1;
  }
  const headX = Math.sin(world.yaw) * 9;
  return (dx / 18) ** 2 + ((dy + 13) / 17) ** 2 <= 1 ||
    ((dx - headX) / 19) ** 2 + ((dy + 34) / 21) ** 2 <= 1;
}

function transitionClip(world: CatWorldState, next: CatClip): void {
  if (world.clip === next) return;
  world.clip = next;
  world.clipTime = 0;
}

export function triggerCatClick(
  world: CatWorldState,
  x: number,
  y: number,
  button: number,
  scale: number
): void {
  world.pointerX = x;
  world.pointerY = y;
  world.pointerInside = true;
  world.idleSeconds = 0;

  if (world.clip === 'grabbed' || world.clip === 'thrown' || world.clip === 'dizzy') {
    return;
  }

  const dx = x - world.x;
  const dy = y - world.y;
  const dist = Math.hypot(dx, dy);

  if (dist > 88 * scale && dist < 460) {
    // Queue a brisk sprint-then-slap when clicking moderately far away
    world.pendingClickTarget = { x, y, button };
    return;
  }

  executePawSlap(world, x, y, button, scale);
}

function executePawSlap(
  world: CatWorldState,
  x: number,
  y: number,
  button: number,
  scale: number
): void {
  world.pendingClickTarget = null;
  const dx = x - world.x;
  const dy = y - world.y;
  if (Math.hypot(dx, dy) > 4) {
    world.targetYaw = Math.atan2(dx, Math.max(12, dy * 0.65));
  }
  const clip: CatClip = button === 1 ? 'bothPaws' : button === 2 ? 'rightPaw' : 'leftPaw';
  transitionClip(world, clip);
  world.clipTime = 0;
  world.squash = 0.88;
  world.impacts.push({
    x: lerp(world.x, x, 0.55),
    y: lerp(world.y - 10 * scale, y, 0.55),
    age: 0,
    duration: 0.34,
    both: clip === 'bothPaws'
  });
  if (world.impacts.length > 6) {
    world.impacts.shift();
  }
  enqueueCatSound(world, clip === 'bothPaws' ? 'pats' : 'pat');
}

export function triggerCatWheel(world: CatWorldState, deltaY: number, deltaX = 0): void {
  if (world.clip === 'grabbed' || world.clip === 'thrown') return;
  const magnitude = Math.hypot(deltaY, deltaX);
  if (magnitude < 2) return;

  const dir = deltaY >= 0 ? 1 : -1;
  const impulse = clamp(magnitude / 60, 0.35, 3.2) * 8.5 * dir;
  world.rollSpeed = clamp(world.rollSpeed + impulse, -22, 22);
  world.rollRecoverTimer = 0.48;
  world.idleSeconds = 0;
  world.pendingClickTarget = null;
  if (world.clip !== 'roll') {
    if (world.rollBlend < .01) world.rollAngle = 0;
    transitionClip(world, 'roll');
  }
}

export function triggerCatTreat(
  world: CatWorldState,
  x: number,
  y: number,
  viewportWidth: number,
  viewportHeight: number
): void {
  const clampedX = clamp(x, 36, Math.max(36, viewportWidth - 36));
  const clampedY = clamp(y, 44, Math.max(44, viewportHeight - 36));
  world.treat = {
    id: world.nextTreatId++,
    x: clampedX,
    y: clampedY,
    age: 0,
    hopPhase: 0,
    eaten: false
  };
  world.idleSeconds = 0;
  world.pendingClickTarget = null;
  world.rollSpeed = 0;
  world.rollBlend = 0;
  if (world.clip !== 'grabbed' && world.clip !== 'thrown') {
    transitionClip(world, 'chaseTreat');
    world.vz = 150;
    enqueueCatSound(world, 'mew');
  }
}

export function triggerCatPet(world: CatWorldState, scale: number, withBubble = true): void {
  if (world.clip === 'grabbed' || world.clip === 'thrown') return;
  world.idleSeconds = 0;
  world.affection += 1;
  transitionClip(world, 'purr');
  spawnCatParticles(world, 'heart', world.x, world.y - 12 * scale, 4);
  spawnCatParticles(world, 'ripple', world.x, world.y - 6 * scale, 1);
  if (withBubble) {
    showCatBubble(world, pickFrom(PET_BUBBLES, world.affection + world.time * 3), {
      duration: 2.5
    });
  }
  enqueueCatSound(world, 'mew');
}

export function triggerCatMeow(world: CatWorldState, text = 'MEOW!', loud = true): void {
  if (world.clip !== 'grabbed' && world.clip !== 'thrown') {
    transitionClip(world, 'meow');
  }
  world.idleSeconds = 0;
  world.fxMeow = 1;
  showCatBubble(world, text, { duration: 2.4, loud });
  enqueueCatSound(world, loud ? 'meow' : 'mew');
}

export function triggerCatCelebrate(
  world: CatWorldState,
  text: string,
  scale: number,
  sound: CatSoundCue = 'mew'
): void {
  if (world.clip !== 'grabbed' && world.clip !== 'thrown') {
    transitionClip(world, 'pounce');
    world.vz = 195;
  }
  world.idleSeconds = 0;
  spawnCatParticles(world, 'heart', world.x, world.y - 14 * scale, 3);
  spawnCatParticles(world, 'sparkle', world.x, world.y - 16 * scale, 5);
  showCatBubble(world, text, { duration: 3.4 });
  enqueueCatSound(world, sound);
}

export function startCatGrab(world: CatWorldState, px: number, py: number): void {
  world.grabOffsetX = world.x - px;
  world.grabOffsetY = world.y - py;
  world.vx = 0;
  world.vy = 0;
  world.zHeight = Math.max(world.zHeight, 10);
  world.vz = 0;
  world.rollSpeed = 0;
  world.rollBlend = 0;
  world.pendingClickTarget = null;
  world.idleSeconds = 0;
  transitionClip(world, 'grabbed');
  enqueueCatSound(world, 'rub');
}

export function releaseCatGrab(world: CatWorldState, vx: number, vy: number): void {
  if (world.clip !== 'grabbed') return;
  const speed = Math.hypot(vx, vy);
  if (speed > 210) {
    world.rollAngle = 0;
    world.vx = clamp(vx, -1350, 1350);
    world.vy = clamp(vy, -1100, 900);
    world.vz = clamp(180 + speed * 0.28, 200, 560);
    transitionClip(world, 'thrown');
    enqueueCatSound(world, 'mew');
  } else {
    world.vx = 0;
    world.vy = 0;
    world.zHeight = 0;
    world.vz = 0;
    world.squash = 0.84;
    transitionClip(world, 'sit');
    enqueueCatSound(world, 'drop');
  }
}

export function recordCatPointerMove(
  world: CatWorldState,
  x: number,
  y: number,
  nowSec: number,
  config: CatSimConfig
): void {
  const prevX = world.pointerX;
  const prevY = world.pointerY;
  world.pointerX = x;
  world.pointerY = y;
  world.pointerInside = true;

  if (config.pointerMode === 'laser') {
    world.laserTrail.push({ x, y, age: 0 });
    if (world.laserTrail.length > 14) {
      world.laserTrail.shift();
    }
  }

  // Wake from sleep only on deliberate movement (> 9px from sleep anchor)
  if (world.clip === 'sleep' || world.clip === 'lieDown') {
    const wakeDist = Math.hypot(x - world.sleepOriginX, y - world.sleepOriginY);
    if (wakeDist < 9.5) {
      return;
    }
    world.idleSeconds = 0;
    transitionClip(world, 'wakeUp');
    enqueueCatSound(world, 'wake');
    return;
  }

  const moveDist = Math.hypot(x - prevX, y - prevY);
  if (moveDist > 1.5) {
    world.idleSeconds = 0;
  }

  // Track pointer gesture history (0.7s sliding window) for petting / teasing / dizzy shake
  world.samples.push({ x, y, t: nowSec });
  const cutoff = nowSec - 0.72;
  while (world.samples.length > 2 && world.samples[0].t < cutoff) {
    world.samples.shift();
  }

  if (world.clip === 'grabbed') {
    const nextX = x + world.grabOffsetX;
    const nextY = y + world.grabOffsetY;
    const dx = nextX - world.x;
    world.grabSwing = clamp(world.grabSwing + dx * 0.032, -0.75, 0.75);
    world.x = nextX;
    world.y = nextY;
    return;
  }

  if (world.clip === 'thrown' || world.clip === 'dizzy' || world.clip === 'eatTreat') {
    return;
  }

  // Analyze gesture reversals
  if (world.samples.length >= 6) {
    let reversals = 0;
    let lastSign = 0;
    let pathLen = 0;
    let maxSpan = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let nearCatCount = 0;
    const petRadius = 46 * config.scale;

    for (let i = 1; i < world.samples.length; i++) {
      const a = world.samples[i - 1];
      const b = world.samples[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      pathLen += Math.hypot(dx, dy);
      if (b.x < minX) minX = b.x;
      if (b.x > maxX) maxX = b.x;
      if (Math.hypot(b.x - world.x, b.y - (world.y - 14 * config.scale)) <= petRadius) {
        nearCatCount++;
      }
      if (Math.abs(dx) > 4) {
        const sign = dx > 0 ? 1 : -1;
        if (lastSign !== 0 && sign !== lastSign) {
          reversals++;
        }
        lastSign = sign;
      }
    }
    maxSpan = maxX - minX;
    const elapsed = Math.max(0.08, world.samples[world.samples.length - 1].t - world.samples[0].t);
    const avgSpeed = pathLen / elapsed;

    // 1. High-speed vigorous shake -> Dizzy spin & fall
    if (reversals >= 4 && avgSpeed > 1350 && maxSpan > 95) {
      world.samples = [];
      transitionClip(world, 'dizzy');
      world.fxStars = 1;
      world.rollSpeed = 0;
      world.rollBlend = 0;
      enqueueCatSound(world, 'fall');
      return;
    }

    // 2. Gentle rub directly over the cat -> Purr + golden hearts
    if (
      config.interactivePlay &&
      reversals >= 2 &&
      nearCatCount >= 4 &&
      avgSpeed >= 45 &&
      avgSpeed <= 680 &&
      world.clip !== 'purr'
    ) {
      world.samples = [];
      triggerCatPet(world, config.scale, world.affection % 2 === 0);
    }
  }
}

function computeTypingSafeAnchor(
  world: CatWorldState,
  rect: CatKeepOutRect,
  vw: number,
  vh: number,
  scale: number
): { x: number; y: number } {
  const pad = 44 * scale;
  const margin = 48;
  // If cat is already comfortably outside the typing input rect, nap right where it is!
  const overlapsInput =
    world.x >= rect.left - pad &&
    world.x <= rect.right + pad &&
    world.y >= rect.top - pad &&
    world.y <= rect.bottom + pad;

  if (!overlapsInput) {
    return {
      x: clamp(world.x, margin, Math.max(margin, vw - margin)),
      y: clamp(world.y, margin, Math.max(margin, vh - margin))
    };
  }

  // Pick nearest comfortable corner outside the active input box
  const candidates = [
    { x: rect.right + pad, y: rect.bottom },
    { x: rect.right + pad, y: rect.top + 20 },
    { x: rect.left - pad, y: rect.bottom },
    { x: rect.right - 20, y: rect.top - pad },
    { x: rect.right - 20, y: rect.bottom + pad }
  ]
    .map((c) => ({
      x: clamp(c.x, margin, Math.max(margin, vw - margin)),
      y: clamp(c.y, margin, Math.max(margin, vh - margin))
    }))
    .filter(
      (c) =>
        !(
          c.x >= rect.left - 18 &&
          c.x <= rect.right + 18 &&
          c.y >= rect.top - 18 &&
          c.y <= rect.bottom + 18
        )
    );

  if (candidates.length === 0) {
    return {
      x: clamp(vw - 72, margin, Math.max(margin, vw - margin)),
      y: clamp(vh - 58, margin, Math.max(margin, vh - margin))
    };
  }

  candidates.sort(
    (a, b) =>
      Math.hypot(a.x - world.x, a.y - world.y) - Math.hypot(b.x - world.x, b.y - world.y)
  );
  return candidates[0];
}

export function stepCatSimulation(
  world: CatWorldState,
  input: CatInputSnapshot,
  config: CatSimConfig,
  rawDt: number
): void {
  const dt = clamp(rawDt, 0.001, 0.05);
  world.time += dt;
  world.clipTime += dt;
  world.fxPhase += dt * 0.72;
  world.tailPhase += dt * (world.clip === 'run' ? 9.5 : world.clip === 'walk' ? 6.0 : 2.8);

  const vw = Math.max(320, input.viewportWidth);
  const vh = Math.max(240, input.viewportHeight);
  const scale = config.scale;
  const edgePad = SIDE_CLEARANCE * scale;
  const top = TOP_CLEARANCE * scale;
  const limitX = (x: number) => clamp(x, edgePad, vw - edgePad);
  const limitY = (y: number) => clamp(y, top, vh - edgePad);
  if (world.clip !== 'grabbed' && world.clip !== 'thrown') {
    world.x = limitX(world.x);
    world.y = limitY(world.y);
  }

  // Recover squash toward 1 smoothly
  world.squash = lerp(world.squash, 1, 1 - Math.exp(-dt * 12));

  // Natural blinking
  world.blinkTimer -= dt;
  if (world.blinkTimer <= 0) {
    world.blinkTimer = 2.6 + ((Math.sin(world.time * 13.7) + 1) * 0.5) * 3.4;
  }
  const blinkWindow = 0.14;
  if (world.blinkTimer < blinkWindow) {
    const u = world.blinkTimer / blinkWindow;
    world.blinkAmount = Math.sin(u * Math.PI);
  } else {
    world.blinkAmount = 0;
  }

  // Subtle ear twitch
  world.earTwitchTimer -= dt;
  if (world.earTwitchTimer <= 0) {
    world.earTwitchTimer = 4.2 + ((Math.cos(world.time * 7.3) + 1) * 0.5) * 5.0;
  }
  world.earTwitchAmount =
    world.earTwitchTimer < 0.22 ? Math.sin((world.earTwitchTimer / 0.22) * Math.PI) : 0;

  // Advance bubble
  if (world.bubble) {
    world.bubble.age += dt;
    if (world.bubble.age >= world.bubble.duration) {
      world.bubble = null;
    }
  }

  // Advance particles
  for (let i = world.particles.length - 1; i >= 0; i--) {
    const p = world.particles[i];
    p.age += dt;
    if (p.age >= p.life) {
      world.particles.splice(i, 1);
      continue;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.kind === 'crumb') {
      p.vy += 180 * dt;
    } else if (p.kind === 'ripple') {
      p.size += 38 * dt;
    }
  }

  // Advance paw impacts
  for (let i = world.impacts.length - 1; i >= 0; i--) {
    world.impacts[i].age += dt;
    if (world.impacts[i].age >= world.impacts[i].duration) {
      world.impacts.splice(i, 1);
    }
  }

  // Advance laser trail
  for (let i = world.laserTrail.length - 1; i >= 0; i--) {
    world.laserTrail[i].age += dt;
    if (world.laserTrail[i].age > 0.22) {
      world.laserTrail.splice(i, 1);
    }
  }

  // Advance fish treat hop
  if (world.treat) {
    world.treat.age += dt;
    world.treat.hopPhase += dt * 7;
  }

  // Vertical hop / gravity outside thrown state
  if (world.clip !== 'grabbed' && world.clip !== 'thrown') {
    if (world.zHeight > 0 || world.vz !== 0) {
      world.zHeight += world.vz * dt;
      world.vz -= GRAVITY * dt;
      if (world.zHeight <= 0) {
        world.zHeight = 0;
        world.vz = 0;
        world.squash = 0.85;
      }
    }
  }

  // === STATE MACHINE ===

  // 1. Grabbed
  if (world.clip === 'grabbed') {
    world.grabSwing *= Math.exp(-dt * 7);
    world.roll = lerp(world.roll, clamp(-world.grabSwing * 0.55, -0.45, 0.45), 1 - Math.exp(-dt * 14));
    world.yaw = lerpAngle(world.yaw, 0, 1 - Math.exp(-dt * 8));
    world.pitch = lerp(world.pitch, 0.14, 1 - Math.exp(-dt * 10));
    world.animPhase += dt * 4.5;
    updateFX(world, dt);
    return;
  }

  // 2. Thrown ballistic flight + viewport bounce
  if (world.clip === 'thrown') {
    world.x += world.vx * dt;
    world.y += world.vy * dt;
    world.vx *= Math.exp(-dt * 0.65);
    world.vy *= Math.exp(-dt * 0.65);
    world.zHeight += world.vz * dt;
    world.vz -= GRAVITY * dt;
    world.rollAngle += (world.vx >= 0 ? 1 : -1) * Math.max(8, Math.hypot(world.vx, world.vy) * 0.025) * dt;
    world.rollBlend = lerp(world.rollBlend, 0.85, 1 - Math.exp(-dt * 14));

    if (world.x < edgePad) {
      world.x = edgePad;
      world.vx = Math.abs(world.vx) * 0.62;
    } else if (world.x > vw - edgePad) {
      world.x = vw - edgePad;
      world.vx = -Math.abs(world.vx) * 0.62;
    }
    if (world.y < top) {
      world.y = top;
      world.vy = Math.abs(world.vy) * 0.62;
    } else if (world.y > vh - edgePad) {
      world.y = vh - edgePad;
      world.vy = -Math.abs(world.vy) * 0.62;
    }

    if (world.zHeight <= 0) {
      world.zHeight = 0;
      if (Math.abs(world.vz) > 155) {
        world.vz = Math.abs(world.vz) * 0.45;
        world.vx *= 0.65;
        world.vy *= 0.65;
        world.squash = 0.78;
        enqueueCatSound(world, 'pat');
      } else {
        world.vz = 0;
        world.vx = 0;
        world.vy = 0;
        world.rollBlend = 0;
        world.squash = 0.8;
        transitionClip(world, 'sit');
        spawnCatParticles(world, 'sparkle', world.x, world.y - 10 * scale, 4);
        showCatBubble(world, pickFrom(THROW_BUBBLES, world.time * 5), { duration: 2.3 });
        enqueueCatSound(world, 'drop');
      }
    }
    updateFX(world, dt);
    return;
  }

  // 3. Scroll-wheel 3D furball Roll (3-stage: spin -> inertial slow -> spring uncurl)
  if (world.clip === 'roll') {
    world.rollBlend = lerp(world.rollBlend, 1, 1 - Math.exp(-dt * 15));
    world.rollAngle += world.rollSpeed * dt;
    world.rollSpeed *= Math.exp(-dt * 4.4);
    world.x = clamp(world.x + world.rollSpeed * 3.2 * dt, edgePad, vw - edgePad);
    world.rollRecoverTimer -= dt;
    if (Math.abs(world.rollSpeed) < 0.75 && world.rollRecoverTimer <= 0) {
      world.rollSpeed = 0;
      world.vz = 135;
      world.squash = 1.18;
      transitionClip(world, 'sit');
    }
    updateFX(world, dt);
    return;
  } else {
    world.rollBlend = lerp(world.rollBlend, 0, 1 - Math.exp(-dt * 14));
  }

  // 4. Fish Treat Chase & Eat (high priority fun interaction)
  if (world.treat && !world.treat.eaten) {
    const dx = limitX(world.treat.x) - world.x;
    const dy = limitY(world.treat.y) - world.y;
    const dist = Math.hypot(dx, dy);
    if (world.clip !== 'eatTreat') {
      if (dist <= 22 * scale) {
        world.vx = 0;
        world.vy = 0;
        transitionClip(world, 'eatTreat');
        world.affection += 2;
        spawnCatParticles(world, 'crumb', world.treat.x, world.treat.y, 7);
        spawnCatParticles(world, 'heart', world.x, world.y - 16 * scale, 4);
        showCatBubble(world, pickFrom(TREAT_BUBBLES, world.treat.id), { duration: 2.7 });
        enqueueCatSound(world, 'treat');
      } else {
        transitionClip(world, 'chaseTreat');
        steerToward(world, limitX(world.treat.x), limitY(world.treat.y), 520 * scale, dt, vw, vh, edgePad, top);
        world.animPhase += dt * 15;
      }
      updateFX(world, dt);
      return;
    } else {
      world.animPhase += dt * 10;
      if (world.clipTime >= 1.05) {
        world.treat = null;
        transitionClip(world, 'sit');
      }
      updateFX(world, dt);
      return;
    }
  }

  // 5. Typing Auto-Nap + Input Keep-Out Avoidance (办公防打扰)
  if (config.napWhileTyping && input.isTyping) {
    if (!world.typingNapAnchor) {
      world.typingNapAnchor = input.typingAvoidRect
        ? computeTypingSafeAnchor(world, input.typingAvoidRect, vw, vh, scale)
        : { x: world.x, y: world.y };
    }
    world.typingNapAnchor.x = limitX(world.typingNapAnchor.x);
    world.typingNapAnchor.y = limitY(world.typingNapAnchor.y);
    const dx = world.typingNapAnchor.x - world.x;
    const dy = world.typingNapAnchor.y - world.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 10) {
      transitionClip(world, 'walk');
      steerToward(world, world.typingNapAnchor.x, world.typingNapAnchor.y, 210 * scale, dt, vw, vh, edgePad, top);
      world.animPhase += dt * 8.5;
    } else {
      world.vx = 0;
      world.vy = 0;
      world.roll = lerp(world.roll, 0, 1 - Math.exp(-dt * 10));
      world.targetYaw = REST_YAW;
      world.yaw = lerpAngle(world.yaw, REST_YAW, 1 - Math.exp(-dt * 5));
      if (world.clip !== 'sleep') {
        transitionClip(world, 'sleep');
        world.sleepOriginX = world.pointerX;
        world.sleepOriginY = world.pointerY;
      }
      world.animPhase += dt * 2.2;
    }
    updateFX(world, dt);
    return;
  } else {
    world.typingNapAnchor = null;
  }

  // 6. One-shot action clips (paw slaps, dizzy, purr, wakeUp, meow, pounce)
  const oneShotDurations: Partial<Record<CatClip, number>> = {
    leftPaw: 0.42,
    rightPaw: 0.42,
    bothPaws: 0.5,
    dizzy: 2.6,
    purr: 2.1,
    wakeUp: 0.68,
    meow: 1.05,
    pounce: 0.55
  };
  const oneShotLen = oneShotDurations[world.clip];
  if (oneShotLen !== undefined) {
    world.vx *= Math.exp(-dt * 10);
    world.vy *= Math.exp(-dt * 10);
    world.roll = lerp(world.roll, 0, 1 - Math.exp(-dt * 10));
    world.yaw = lerpAngle(world.yaw, world.targetYaw, 1 - Math.exp(-dt * 12));
    world.animPhase += dt * (world.clip === 'dizzy' ? 9 : 6.5);
    if (world.clip === 'purr' && Math.floor(world.clipTime * 2.5) > Math.floor((world.clipTime - dt) * 2.5)) {
      spawnCatParticles(world, 'heart', world.x, world.y - 14 * scale, 1);
    }
    if (world.clipTime >= oneShotLen) {
      transitionClip(world, 'sit');
    }
    updateFX(world, dt);
    return;
  }

  // 7. Pending click sprint-and-slap
  if (world.pendingClickTarget) {
    const tgt = world.pendingClickTarget;
    const dist = Math.hypot(limitX(tgt.x) - world.x, limitY(tgt.y) - world.y);
    if (dist <= 38 * scale) {
      executePawSlap(world, tgt.x, tgt.y, tgt.button, scale);
    } else {
      transitionClip(world, 'run');
      steerToward(world, limitX(tgt.x), limitY(tgt.y), 620 * scale, dt, vw, vh, edgePad, top);
      world.animPhase += dt * 16;
    }
    updateFX(world, dt);
    return;
  }

  // 8. Companion Target Follow (offset gently so cat never covers the cursor hotspot!)
  const laser = config.pointerMode === 'laser';
  const offsetX = (laser ? 26 : 36) * scale;
  const offsetY = (laser ? 20 : 27) * scale;
  const onLeft = world.pointerX > vw - edgePad - offsetX;
  const targetX = limitX(world.pointerX + (onLeft ? -offsetX : offsetX));
  const targetY = limitY(world.pointerY + offsetY);
  const distToTarget = Math.hypot(targetX - world.x, targetY - world.y);

  const stopThreshold = 7 * scale;
  const isSleepingState = world.clip === 'sleep' || world.clip === 'lieDown';

  if (world.pointerInside && distToTarget > stopThreshold && !isSleepingState) {
    world.idleSeconds = 0;
    // A long sweep across a wide monitor should catch up in one short sprint.
    const maxSpeed = Math.max(620 * scale, distToTarget * 3.2);
    const desiredSpeed = clamp(distToTarget * (laser ? 6.5 : 5.2), 64 * scale, maxSpeed);
    steerToward(world, targetX, targetY, desiredSpeed, dt, vw, vh, edgePad, top);

    const speed = Math.hypot(world.vx, world.vy);
    if (world.pointerDown && speed > 45) {
      transitionClip(world, 'drag');
      world.animPhase += dt * 11;
    } else if (speed > 215 * scale) {
      transitionClip(world, 'run');
      world.animPhase += dt * 15;
    } else {
      transitionClip(world, 'walk');
      world.animPhase += dt * 9.5;
    }
  } else {
    // Settle down smoothly -> sit -> drowsy -> lieDown -> sleep
    world.vx *= Math.exp(-dt * 14);
    world.vy *= Math.exp(-dt * 14);
    world.roll = lerp(world.roll, 0, 1 - Math.exp(-dt * 10));
    world.pitch = lerp(world.pitch, 0, 1 - Math.exp(-dt * 8));
    world.idleSeconds += dt;

    // Turn back toward the pointer when sitting to its left at the right edge.
    world.targetYaw = onLeft && world.pointerInside ? -REST_YAW : REST_YAW;
    world.yaw = lerpAngle(world.yaw, world.targetYaw, 1 - Math.exp(-dt * 5.2));

    // Gentle head glance toward pointer while sitting awake
    if (world.idleSeconds < 4.5 && world.pointerInside) {
      const lookDx = world.pointerX - world.x;
      world.headLookYaw = lerp(
        world.headLookYaw,
        clamp(lookDx / 260, -0.35, 0.35),
        1 - Math.exp(-dt * 6)
      );
    } else {
      world.headLookYaw = lerp(world.headLookYaw, 0, 1 - Math.exp(-dt * 4));
    }

    if (world.idleSeconds >= 10.8) {
      if (world.clip !== 'sleep') {
        transitionClip(world, 'sleep');
        world.sleepOriginX = world.pointerX;
        world.sleepOriginY = world.pointerY;
      }
      world.animPhase += dt * 2.1;
    } else if (world.idleSeconds >= 9.0) {
      transitionClip(world, 'lieDown');
      world.animPhase += dt * 3.0;
    } else if (world.idleSeconds >= 4.2) {
      transitionClip(world, 'drowsy');
      world.animPhase += dt * 2.6;
    } else {
      transitionClip(world, 'sit');
      world.animPhase += dt * 3.2;
    }
  }

  updateFX(world, dt);
}

function steerToward(
  world: CatWorldState,
  tx: number,
  ty: number,
  desiredSpeed: number,
  dt: number,
  vw: number,
  vh: number,
  edgePad: number,
  top: number
): void {
  const dx = tx - world.x;
  const dy = ty - world.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.001) return;

  const dvx = (dx / dist) * desiredSpeed;
  const dvy = (dy / dist) * desiredSpeed;
  const accel = 1 - Math.exp(-dt * 11);
  world.vx = lerp(world.vx, dvx, accel);
  world.vy = lerp(world.vy, dvy, accel);

  world.x = clamp(world.x + world.vx * dt, edgePad, vw - edgePad);
  world.y = clamp(world.y + world.vy * dt, top, vh - edgePad);

  // Compute natural 3D yaw & turn banking lean
  const targetYaw = Math.atan2(world.vx, Math.max(-180, world.vy * 0.72 + 12));
  const yawDelta = normalizeAngle(targetYaw - world.yaw);
  world.targetYaw = targetYaw;
  world.yaw = lerpAngle(world.yaw, targetYaw, 1 - Math.exp(-dt * 11));
  world.roll = lerp(world.roll, clamp(-yawDelta * 0.28, -0.26, 0.26), 1 - Math.exp(-dt * 10));
}

function updateFX(world: CatWorldState, dt: number): void {
  const rate = 1 - Math.exp(-dt * 7);
  world.fxZzz = lerp(world.fxZzz, world.clip === 'sleep' ? 1 : 0, rate);
  world.fxHearts = lerp(world.fxHearts, world.clip === 'purr' ? 1 : 0, rate);
  world.fxStars = lerp(world.fxStars, world.clip === 'dizzy' ? 1 : 0, rate);
  world.fxMeow = lerp(world.fxMeow, world.clip === 'meow' ? 1 : 0, rate);
}
