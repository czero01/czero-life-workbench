import type { CatCursorCoat, CatCursorPointerMode } from '../../../../schema/weather.js';
import { acquireCatModel } from './catModelLoader.js';
import type { createCatModel } from './catModel.js';
import { CAT_COAT_BY_ID, type CatCoatSpec, type CatWorldState } from './catTypes.js';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Projected {
  x: number;
  y: number;
  z: number;
}

interface SpherePart {
  kind: 'sphere';
  part: 'body' | 'chest' | 'head' | 'paw';
  p: Projected;
  rx: number;
  ry: number;
  z: number;
  legIdx?: number;
}

interface CapsulePart {
  kind: 'capsule';
  part: 'leg' | 'tail';
  a: Projected;
  b: Projected;
  ra: number;
  rb: number;
  z: number;
  legIdx?: number;
  tailU?: number;
}

interface EarPart {
  kind: 'ear';
  side: -1 | 1;
  baseA: Projected;
  baseB: Projected;
  tip: Projected;
  z: number;
}

type RenderPart = SpherePart | CapsulePart | EarPart;

const ELEV = (23 * Math.PI) / 180;
const SIN_ELEV = Math.sin(ELEV);
const COS_ELEV = Math.cos(ELEV);
const OFFSCREEN_LOGICAL = 210;
const OFFSCREEN_CX = OFFSCREEN_LOGICAL * 0.5;
const OFFSCREEN_CY = OFFSCREEN_LOGICAL * 0.68;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function rotatePoint(v: Vec3, yaw: number, pitch: number, roll: number): Vec3 {
  // Z roll -> X pitch -> Y yaw
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  const x1 = v.x * cr - v.y * sr;
  const y1 = v.x * sr + v.y * cr;
  const z1 = v.z;

  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const y2 = y1 * cp - z1 * sp;
  const z2 = y1 * sp + z1 * cp;

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  return {
    x: x1 * cy + z2 * sy,
    y: y2,
    z: -x1 * sy + z2 * cy
  };
}

function project3D(v: Vec3, scale: number): Projected {
  return {
    x: v.x * scale,
    y: (-v.y * COS_ELEV + v.z * SIN_ELEV) * scale,
    z: v.z * COS_ELEV + v.y * SIN_ELEV
  };
}

function drawTaperedCapsule(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  ra: number,
  bx: number,
  by: number,
  rb: number
): void {
  const dx = bx - ax;
  const dy = by - ay;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.2) {
    ctx.beginPath();
    ctx.arc(ax, ay, Math.max(ra, rb), 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const nx = -dy / dist;
  const ny = dx / dist;
  ctx.beginPath();
  ctx.moveTo(ax + nx * ra, ay + ny * ra);
  ctx.lineTo(bx + nx * rb, by + ny * rb);
  ctx.lineTo(bx - nx * rb, by - ny * rb);
  ctx.lineTo(ax - nx * ra, ay - ny * ra);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(ax, ay, ra, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(bx, by, rb, 0, Math.PI * 2);
  ctx.fill();
}

function drawEarShape(
  ctx: CanvasRenderingContext2D,
  part: EarPart,
  inflate: number
): void {
  const { baseA, baseB, tip } = part;
  const midX = (baseA.x + baseB.x) * 0.5;
  const midY = (baseA.y + baseB.y) * 0.5;
  const ctrlAx = baseA.x * 0.62 + tip.x * 0.38;
  const ctrlAy = baseA.y * 0.58 + tip.y * 0.42;
  const ctrlBx = baseB.x * 0.62 + tip.x * 0.38;
  const ctrlBy = baseB.y * 0.58 + tip.y * 0.42;

  ctx.beginPath();
  ctx.moveTo(baseA.x, baseA.y);
  ctx.quadraticCurveTo(ctrlAx, ctrlAy, tip.x, tip.y);
  ctx.quadraticCurveTo(ctrlBx, ctrlBy, baseB.x, baseB.y);
  ctx.quadraticCurveTo(midX, midY + 1.5, baseA.x, baseA.y);
  ctx.closePath();
  ctx.fill();
  if (inflate > 0) {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = inflate * 2;
    ctx.stroke();
  }
}

export class CatStickerRenderer {
  private stickerCanvas: HTMLCanvasElement;
  private stickerCtx: CanvasRenderingContext2D | null;
  private bodyCanvas: HTMLCanvasElement;
  private bodyCtx: CanvasRenderingContext2D | null;
  private lastDpr = 0;
  private model: ReturnType<typeof createCatModel> = null;
  private releaseModel: () => void;
  private modelFrame = document.createElement('canvas');
  private lastFrameTime = -Infinity;
  private lastFrameKey = '';

  constructor() {
    this.stickerCanvas = document.createElement('canvas');
    this.bodyCanvas = document.createElement('canvas');
    this.stickerCtx = this.stickerCanvas.getContext('2d');
    this.bodyCtx = this.bodyCanvas.getContext('2d');
    this.releaseModel = acquireCatModel(model => { this.model = model; });
  }

  dispose(): void {
    this.releaseModel();
    this.model = null;
  }

  private drawModel(ctx: CanvasRenderingContext2D, world: CatWorldState, coat: CatCoatSpec, scale: number, dark: boolean): boolean {
    if (!this.model) return false;
    const key = coat.id + world.clip;
    const fps = world.clip === 'sleep' ? 12 : world.clip === 'sit' ? 30 : 60;
    if (key !== this.lastFrameKey || world.time - this.lastFrameTime >= 1/fps - .001) {
      let frame: HTMLCanvasElement | null;
      try {
        frame = this.model.render(world, coat);
      } catch {
        this.model = null;
        return false;
      }
      if (!frame) return false;
      const cache = this.modelFrame;
      if (cache.width !== frame.width) cache.width = cache.height = frame.width;
      const surface = cache.getContext('2d')!;
      surface.clearRect(0, 0, cache.width, cache.height);
      surface.drawImage(frame, 0, 0);
      this.lastFrameTime = world.time;
      this.lastFrameKey = key;
    }
    const side = this.model.size * scale;
    const pixelScale = scale * ctx.getTransform().a;
    ctx.save();
    ctx.shadowColor = dark ? 'rgba(0,0,0,.44)' : 'rgba(41,28,21,.19)';
    ctx.shadowBlur = 3.6 * pixelScale;
    ctx.shadowOffsetY = 1.8 * pixelScale;
    ctx.drawImage(this.modelFrame, world.x - side/2, world.y - world.zHeight - this.model.baseline*scale, side, side);
    ctx.restore();
    return true;
  }

  private ensureBufferSize(dpr: number): void {
    const clampedDpr = clamp(dpr, 1, 2.5);
    if (
      Math.abs(clampedDpr - this.lastDpr) < 0.01 &&
      this.stickerCanvas.width > 0
    ) {
      return;
    }
    this.lastDpr = clampedDpr;
    const px = Math.ceil(OFFSCREEN_LOGICAL * clampedDpr);
    this.stickerCanvas.width = px;
    this.stickerCanvas.height = px;
    this.bodyCanvas.width = px;
    this.bodyCanvas.height = px;
  }

  render(
    ctx: CanvasRenderingContext2D,
    world: CatWorldState,
    coatId: CatCursorCoat,
    scale: number,
    pointerMode: CatCursorPointerMode,
    dpr: number,
    isDark: boolean
  ): void {
    const coat = CAT_COAT_BY_ID[coatId] ?? CAT_COAT_BY_ID.black;

    // 1. Fish treat (under cat so cat overlaps nicely when eating)
    if (world.treat && !world.treat.eaten) {
      this.drawFishTreat(ctx, world.treat.x, world.treat.y, world.treat.hopPhase, scale);
    }

    // 2. Paw-slap radial comic impact bursts
    for (const impact of world.impacts) {
      this.drawPawImpact(ctx, impact.x, impact.y, impact.age / impact.duration, impact.both, scale, isDark);
    }

    // 3. Soft ground contact shadow
    const shadowLift = clamp(1 - world.zHeight / 170, 0.28, 1);
    const shadowRx = (world.rollBlend > 0.35 ? 19 : world.clip === 'sleep' ? 29 : 24) * scale * shadowLift;
    ctx.save();
    ctx.translate(world.x, world.y + 3 * scale);
    ctx.scale(shadowRx, 8.5 * scale * shadowLift);
    const shadowGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    const shadowAlpha = (isDark ? 0.58 : 0.29) * shadowLift;
    shadowGrad.addColorStop(0, `rgba(30, 22, 20, ${shadowAlpha})`);
    shadowGrad.addColorStop(.55, `rgba(30, 22, 20, ${shadowAlpha*.52})`);
    shadowGrad.addColorStop(1, 'rgba(30, 22, 20, 0)');
    ctx.fillStyle = shadowGrad;
    ctx.fillRect(-1,-1,2,2);
    ctx.restore();

    // 4. Orbiting dizzy stars BEHIND cat
    if (world.fxStars > 0.03) {
      this.drawDizzyStars(ctx, world, scale, false);
    }

    // Keep all interactions available while the 3D chunk loads or WebGL is unavailable.
    if (!this.drawModel(ctx, world, coat, scale, isDark)) {
      this.ensureBufferSize(dpr);
      if (world.rollBlend > 0.55) this.drawRollingFurball(ctx, world, coat, scale, isDark);
      else this.drawProceduralStickerCat(ctx, world, coat, scale, isDark);
    }

    // 6. Orbiting dizzy stars IN FRONT OF cat
    if (world.fxStars > 0.03) {
      this.drawDizzyStars(ctx, world, scale, true);
    }

    // 7. Floating Zzz during sleep/nap
    if (world.fxZzz > 0.04) {
      this.drawFloatingZzz(ctx, world, scale);
    }

    // 8. Particles (hearts, purr ripples, treat crumbs, celebration sparkles)
    this.drawParticles(ctx, world);

    // 9. Speech / synergy bubble (clamped inside viewport)
    if (world.bubble) {
      this.drawSpeechBubble(ctx, world, scale, isDark);
    }

    // 10. Zero-lag Pointer Dot / Glowing Red Laser
    if (world.pointerInside && pointerMode !== 'off') {
      this.drawPointerOverlay(ctx, world, pointerMode);
    }
  }

  private drawProceduralStickerCat(
    mainCtx: CanvasRenderingContext2D,
    world: CatWorldState,
    coat: CatCoatSpec,
    scale: number,
    isDark: boolean
  ): void {
    const sCtx = this.stickerCtx;
    const bCtx = this.bodyCtx;
    if (!sCtx || !bCtx) return;

    const dpr = this.lastDpr;
    const pxSize = this.stickerCanvas.width;
    sCtx.setTransform(1, 0, 0, 1, 0, 0);
    sCtx.clearRect(0, 0, pxSize, pxSize);
    bCtx.setTransform(1, 0, 0, 1, 0, 0);
    bCtx.clearRect(0, 0, pxSize, pxSize);

    const clip = world.clip;
    const phase = world.animPhase;
    const breath = Math.sin(world.time * (clip === 'sleep' ? 2.1 : 3.2));
    const isLongFur = coat.furLength === 'long';
    const isMedFur = coat.furLength === 'medium';
    const fluff = isLongFur ? 1.14 : isMedFur ? 1.06 : 1.0;

    // Squash & stretch root transform
    const sqY = world.squash * (1 + breath * 0.025);
    const sqXZ = 1 / Math.sqrt(Math.max(0.55, sqY));

    // Pose parameters (calibrated for crisp leg clearance, proud head, and graceful curved tail)
    let bodyLift = 0;
    let bodyPitch = world.pitch;
    let bodyLen = 18.5;
    let headPos: Vec3 = { x: 0, y: 26.5, z: 12.2 };
    let headPitch = 0;
    let headYawLocal = world.headLookYaw;
    let tailLift = 0.72;
    let tailCurlUp = 1.05;
    let tailCurlSide = 0.14;
    let tailWave = 0.24;
    let sleepFactor = 0;

    if (clip === 'walk' || clip === 'run' || clip === 'chaseTreat' || clip === 'drag') {
      const fast = clip === 'run' || clip === 'chaseTreat';
      bodyLift = Math.abs(Math.sin(phase)) * (fast ? 5.0 : 2.2);
      bodyPitch = Math.sin(phase) * (fast ? 0.16 : 0.06);
      bodyLen = fast ? 22 : 19.5;
      headPos = { x: 0, y: 25.2 + bodyLift * 0.35, z: fast ? 15.8 : 13.8 };
      tailLift = fast ? 0.42 : 0.72;
      tailCurlUp = fast ? 0.65 : 1.08;
      tailWave = fast ? 0.34 : 0.22;
    } else if (clip === 'sit' || clip === 'drowsy' || clip === 'meow' || clip === 'purr') {
      bodyLen = 14.5;
      headPos = {
        x: 0,
        y: (clip === 'drowsy' ? 27.2 : 29.0) + breath * 0.5,
        z: 9.2
      };
      headPitch = clip === 'drowsy' ? 0.16 : clip === 'purr' ? -0.06 : 0;
      tailLift = 0.78;
      tailCurlUp = 1.15;
      tailCurlSide = 0.42;
      tailWave = clip === 'purr' ? 0.36 : 0.18;
    } else if (clip === 'lieDown' || clip === 'sleep') {
      sleepFactor = clip === 'sleep' ? 1 : clamp(world.clipTime / 1.4, 0, 1);
      bodyLen = 15.5;
      bodyLift = -6.8 * sleepFactor;
      headPos = {
        x: 3.8 * sleepFactor,
        y: 13.8 + (1 - sleepFactor) * 14 + breath * 0.55,
        z: 11.2 - 2 * sleepFactor
      };
      headPitch = 0.24 * sleepFactor;
      headYawLocal = 0.38 * sleepFactor;
      tailLift = 0.08;
      tailCurlUp = 0.08;
      tailCurlSide = 2.45 * sleepFactor + 0.4;
      tailWave = 0.04;
    } else if (clip === 'wakeUp') {
      const u = clamp(world.clipTime / 0.68, 0, 1);
      const arch = Math.sin(u * Math.PI);
      bodyLen = 18.5 + arch * 5.0;
      headPos = { x: 0, y: 18.5 + (1 - arch) * 9, z: 13.5 + arch * 3 };
      tailLift = 1.18;
      tailCurlUp = 1.05;
    } else if (clip === 'leftPaw' || clip === 'rightPaw' || clip === 'bothPaws') {
      const u = clamp(world.clipTime / 0.44, 0, 1);
      const strike = Math.sin(u * Math.PI);
      bodyLen = 15.5;
      headPos = { x: 0, y: 28.5 + strike * 2.8, z: 11 + strike * 2.8 };
      bodyPitch = -0.18 * strike;
      tailLift = 0.95;
      tailCurlUp = 0.95;
      tailWave = 0.32;
    } else if (clip === 'grabbed') {
      bodyLen = 20;
      bodyLift = 6;
      headPos = { x: 0, y: 31, z: 7.5 };
      tailLift = -0.52;
      tailCurlUp = -0.15;
      tailWave = 0.3;
    } else if (clip === 'dizzy') {
      bodyLift = -3;
      bodyLen = 16;
      headPos = {
        x: Math.sin(phase * 1.4) * 3.8,
        y: 22.5 + Math.cos(phase * 1.4) * 1.6,
        z: 10.5
      };
      tailLift = 0.45;
      tailCurlUp = 0.65;
      tailWave = 0.42;
    } else if (clip === 'eatTreat') {
      const munch = Math.abs(Math.sin(phase * 1.8));
      bodyLen = 18;
      headPos = { x: 0, y: 14.5 + munch * 2.8, z: 17.5 };
      headPitch = 0.35;
      tailLift = 0.95;
      tailCurlUp = 1.15;
      tailWave = 0.45;
    } else if (clip === 'pounce') {
      bodyLen = 19.5;
      headPos = { x: 0, y: 27.5, z: 14.5 };
      tailLift = 0.92;
      tailCurlUp = 0.95;
      tailWave = 0.38;
    }

    const yaw = world.yaw;
    const roll = world.roll;

    const toWorld = (local: Vec3): Vec3 => {
      const scaled: Vec3 = {
        x: local.x * sqXZ,
        y: local.y * sqY + bodyLift,
        z: local.z * sqXZ
      };
      return rotatePoint(scaled, yaw, bodyPitch, roll);
    };

    const parts: RenderPart[] = [];

    // Torso spheres (pelvis, mid, chest) elevated cleanly above legs
    const pelvisLocal: Vec3 = { x: 0, y: 15.8 - sleepFactor * 5.2, z: -bodyLen * 0.54 };
    const midLocal: Vec3 = { x: 0, y: 16.5 - sleepFactor * 5.4, z: 0 };
    const chestLocal: Vec3 = { x: 0, y: 17.6 - sleepFactor * 5.0, z: bodyLen * 0.48 };

    const pelvisW = toWorld(pelvisLocal);
    const midW = toWorld(midLocal);
    const chestW = toWorld(chestLocal);

    const pelvisP = project3D(pelvisW, scale);
    const midP = project3D(midW, scale);
    const chestP = project3D(chestW, scale);

    parts.push({
      kind: 'sphere',
      part: 'body',
      p: pelvisP,
      rx: 10.6 * fluff * scale,
      ry: (9.6 - sleepFactor * 1.1) * fluff * scale,
      z: pelvisP.z
    });
    parts.push({
      kind: 'sphere',
      part: 'body',
      p: midP,
      rx: 10.4 * fluff * scale,
      ry: (9.5 - sleepFactor * 1.2) * fluff * scale,
      z: midP.z
    });
    parts.push({
      kind: 'sphere',
      part: 'chest',
      p: chestP,
      rx: 10.5 * fluff * scale,
      ry: (9.8 - sleepFactor * 1.0) * fluff * scale,
      z: chestP.z
    });

    // 4 Legs (FL=0, FR=1, BL=2, BR=3) with clear adorable standing height
    const legSpecs = [
      { idx: 0, hip: { x: -5.4, y: 14.2, z: bodyLen * 0.44 }, phaseOff: 0 },
      { idx: 1, hip: { x: 5.4, y: 14.2, z: bodyLen * 0.44 }, phaseOff: Math.PI },
      { idx: 2, hip: { x: -5.6, y: 13.8, z: -bodyLen * 0.46 }, phaseOff: Math.PI * 0.85 },
      { idx: 3, hip: { x: 5.6, y: 13.8, z: -bodyLen * 0.46 }, phaseOff: Math.PI * 1.85 }
    ];

    for (const leg of legSpecs) {
      const isFront = leg.idx < 2;
      let footLocal: Vec3 = { x: leg.hip.x, y: 2.0, z: leg.hip.z + (isFront ? 1.8 : -1.2) };

      if (clip === 'walk' || clip === 'run' || clip === 'chaseTreat' || clip === 'drag') {
        const fast = clip === 'run' || clip === 'chaseTreat';
        const stride = fast ? 10.5 : 6.6;
        const liftH = fast ? 6.8 : 3.6;
        const s = Math.sin(phase + leg.phaseOff);
        const c = Math.max(0, Math.cos(phase + leg.phaseOff));
        footLocal = {
          x: leg.hip.x,
          y: 2.0 + c * liftH,
          z: leg.hip.z + s * stride
        };
      } else if (clip === 'sit' || clip === 'drowsy' || clip === 'meow' || clip === 'purr') {
        footLocal = isFront
          ? { x: leg.hip.x * 0.82, y: 1.8, z: leg.hip.z + 3.2 }
          : { x: leg.hip.x * 1.04, y: 2.2, z: leg.hip.z + 2.4 };
      } else if (clip === 'sleep' || clip === 'lieDown') {
        footLocal = isFront
          ? { x: leg.hip.x * 0.72, y: 2.2, z: leg.hip.z + 4.8 }
          : { x: leg.hip.x * 0.9, y: 2.6, z: leg.hip.z + 2.0 };
      } else if (clip === 'leftPaw' && leg.idx === 0) {
        const u = Math.sin(clamp(world.clipTime / 0.42, 0, 1) * Math.PI);
        footLocal = { x: -4.4, y: 15.5 * u + 2.5, z: leg.hip.z + 17.5 * u + 2 };
      } else if (clip === 'rightPaw' && leg.idx === 1) {
        const u = Math.sin(clamp(world.clipTime / 0.42, 0, 1) * Math.PI);
        footLocal = { x: 4.4, y: 15.5 * u + 2.5, z: leg.hip.z + 17.5 * u + 2 };
      } else if (clip === 'bothPaws' && isFront) {
        const u = Math.sin(clamp(world.clipTime / 0.5, 0, 1) * Math.PI);
        footLocal = { x: leg.hip.x * 0.8, y: 16.5 * u + 2.5, z: leg.hip.z + 17 * u + 2 };
      } else if (clip === 'grabbed') {
        const sway = Math.sin(phase * 1.2 + leg.phaseOff) * 2.5 + world.grabSwing * 9;
        footLocal = { x: leg.hip.x + sway * 0.4, y: -5.5, z: leg.hip.z + (isFront ? 2 : -2) };
      }

      const hipP = project3D(toWorld(leg.hip), scale);
      const footP = project3D(toWorld(footLocal), scale);
      parts.push({
        kind: 'capsule',
        part: 'leg',
        a: hipP,
        b: footP,
        ra: 4.4 * fluff * scale,
        rb: 3.4 * scale,
        z: (hipP.z + footP.z) * 0.5 + 0.5,
        legIdx: leg.idx
      });
    }

    // 12-segment smooth curved procedural tail rising cheerfully upward
    const tailSegs = 12;
    const tailLen = 30;
    const segStep = tailLen / tailSegs;
    const tailPts: Vec3[] = [];
    let cur: Vec3 = { x: 0, y: 17.2 - sleepFactor * 9.5, z: -bodyLen * 0.56 - 4.2 };
    let angleUp = tailLift;
    let angleSide = 0;
    tailPts.push(cur);

    for (let i = 1; i <= tailSegs; i++) {
      const u = i / tailSegs;
      const wave = Math.sin(world.tailPhase - 3.0 * u) * tailWave * (0.2 + 0.8 * u);
      angleUp = clamp(angleUp + (tailCurlUp / tailSegs) * (1 - u * 0.15), -0.9, Math.PI * 0.49);
      angleSide += tailCurlSide / tailSegs + wave * 0.18;
      const horiz = Math.cos(angleUp);
      const dy = Math.sin(angleUp) * segStep;
      const dx = Math.sin(angleSide) * horiz * segStep;
      const dz = -Math.cos(angleSide) * horiz * segStep;
      cur = {
        x: cur.x + dx,
        y: Math.max(2.8, cur.y + dy),
        z: cur.z + dz
      };
      tailPts.push(cur);
    }

    for (let i = 0; i < tailSegs; i++) {
      const u = i / tailSegs;
      const uNext = (i + 1) / tailSegs;
      const pA = project3D(toWorld(tailPts[i]), scale);
      const pB = project3D(toWorld(tailPts[i + 1]), scale);
      const plumeA = isLongFur
        ? 3.1 + Math.sin(Math.PI * u) * 3.4
        : isMedFur
          ? 2.9 + Math.sin(Math.PI * u) * 1.9
          : 3.1 - u * 0.85;
      const plumeB = isLongFur
        ? 3.1 + Math.sin(Math.PI * uNext) * 3.4
        : isMedFur
          ? 2.9 + Math.sin(Math.PI * uNext) * 1.9
          : 3.1 - uNext * 0.85;
      parts.push({
        kind: 'capsule',
        part: 'tail',
        a: pA,
        b: pB,
        ra: plumeA * scale,
        rb: plumeB * scale,
        z: (pA.z + pB.z) * 0.5,
        tailU: (u + uNext) * 0.5
      });
    }

    // Head & Prominent Pointed Ears (matching Cat Cursor iconic proportions)
    const headCenterW = toWorld(headPos);
    const headP = project3D(headCenterW, scale);
    const headRx = 14.2 * fluff * scale;
    const headRy = 12.8 * fluff * scale;

    const headWorldPoint = (localOffset: Vec3): Vec3 => {
      const rotated = rotatePoint(localOffset, headYawLocal, headPitch, 0);
      return toWorld({
        x: headPos.x + rotated.x,
        y: headPos.y + rotated.y,
        z: headPos.z + rotated.z
      });
    };

    parts.push({
      kind: 'sphere',
      part: 'head',
      p: headP,
      rx: headRx,
      ry: headRy,
      z: headP.z + 2.5
    });

    // Left (-1) and Right (+1) ears
    const earFlat = clip === 'dizzy' ? 0.35 : clip === 'sleep' ? 0.22 : 0;
    for (const side of [-1, 1] as const) {
      const twitch = side === 1 ? world.earTwitchAmount * 2.2 : 0;
      const baseA = project3D(headWorldPoint({ x: side * 3.6, y: 9.2, z: 2.2 }), scale);
      const baseB = project3D(headWorldPoint({ x: side * 12.6, y: 5.8, z: -1.8 }), scale);
      const tip = project3D(
        headWorldPoint({
          x: side * (11.6 + earFlat * 4.5 + twitch),
          y: 25.0 - earFlat * 5.2 - twitch * 0.7,
          z: 0.8
        }),
        scale
      );
      parts.push({
        kind: 'ear',
        side,
        baseA,
        baseB,
        tip,
        z: (baseA.z + baseB.z + tip.z) / 3 + 2.1
      });
    }

    // Sort all parts back-to-front by projected depth z
    parts.sort((a, b) => a.z - b.z);

    // === PASS 1: Die-Cut Paper Sticker Silhouette ===
    const stickerBorder = Math.max(2.3, 2.75 * scale);
    sCtx.save();
    sCtx.scale(dpr, dpr);
    sCtx.translate(OFFSCREEN_CX, OFFSCREEN_CY);
    sCtx.fillStyle = coat.sticker;
    sCtx.strokeStyle = coat.sticker;

    for (const part of parts) {
      if (part.kind === 'sphere') {
        sCtx.beginPath();
        sCtx.ellipse(
          part.p.x,
          part.p.y,
          part.rx + stickerBorder,
          part.ry + stickerBorder,
          0,
          0,
          Math.PI * 2
        );
        sCtx.fill();
      } else if (part.kind === 'capsule') {
        drawTaperedCapsule(
          sCtx,
          part.a.x,
          part.a.y,
          part.ra + stickerBorder,
          part.b.x,
          part.b.y,
          part.rb + stickerBorder
        );
      } else {
        drawEarShape(sCtx, part, stickerBorder);
      }
    }
    sCtx.restore();

    // === PASS 2: Inner Fur Silhouette + Coat Markings ===
    bCtx.save();
    bCtx.scale(dpr, dpr);
    bCtx.translate(OFFSCREEN_CX, OFFSCREEN_CY);

    // Draw each part back-to-front with coat-aware shading
    for (const part of parts) {
      const partColor = this.resolvePartColor(coat, part);
      bCtx.fillStyle = partColor;
      if (part.kind === 'sphere') {
        bCtx.beginPath();
        bCtx.ellipse(part.p.x, part.p.y, part.rx, part.ry, 0, 0, Math.PI * 2);
        bCtx.fill();
      } else if (part.kind === 'capsule') {
        drawTaperedCapsule(bCtx, part.a.x, part.a.y, part.ra, part.b.x, part.b.y, part.rb);
      } else {
        drawEarShape(bCtx, part, 0);
      }
    }

    // Apply clipped coat patterns (stripes, tuxedo bib/socks, calico patches, ragdoll/siamese mask, shaded gradients)
    bCtx.save();
    bCtx.globalCompositeOperation = 'source-atop';
    this.drawCoatMarkings(bCtx, coat, headP, chestP, midP, pelvisP, parts, scale, yaw + headYawLocal);

    // Subtle soft rim lighting for volumetric 2.5D clay/sticker feel
    const rimGrad = bCtx.createRadialGradient(
      headP.x - 4 * scale,
      headP.y - 6 * scale,
      2 * scale,
      midP.x,
      midP.y + 4 * scale,
      36 * scale
    );
    rimGrad.addColorStop(0, 'rgba(255, 255, 255, 0.10)');
    rimGrad.addColorStop(0.65, 'rgba(0, 0, 0, 0)');
    rimGrad.addColorStop(1, 'rgba(15, 12, 18, 0.16)');
    bCtx.fillStyle = rimGrad;
    bCtx.fillRect(-OFFSCREEN_CX, -OFFSCREEN_CY, OFFSCREEN_LOGICAL, OFFSCREEN_LOGICAL);
    bCtx.restore();

    // === PASS 3: Expressive 3D-Projected Eyes & Face ===
    const faceForwardVec = rotatePoint({ x: 0, y: 0, z: 1 }, yaw + headYawLocal, headPitch + bodyPitch, roll);
    if (faceForwardVec.z > -0.22) {
      this.drawFace(bCtx, world, coat, headWorldPoint, headP, scale);
    }

    bCtx.restore();

    // === COMPOSITE ONTO MAIN VIEWPORT CANVAS ===
    const drawX = world.x - OFFSCREEN_CX;
    const drawY = world.y - OFFSCREEN_CY - world.zHeight;

    mainCtx.save();
    mainCtx.shadowColor = isDark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(24, 20, 18, 0.18)';
    mainCtx.shadowBlur = 7 * scale;
    mainCtx.shadowOffsetY = 2.5 * scale;
    mainCtx.drawImage(this.stickerCanvas, drawX, drawY, OFFSCREEN_LOGICAL, OFFSCREEN_LOGICAL);
    mainCtx.restore();

    mainCtx.drawImage(this.bodyCanvas, drawX, drawY, OFFSCREEN_LOGICAL, OFFSCREEN_LOGICAL);
  }

  private resolvePartColor(coat: CatCoatSpec, part: RenderPart): string {
    if (coat.id === 'calico') {
      if (part.kind === 'ear') {
        return part.side === -1 ? coat.furSecondary : coat.furDark;
      }
      if (part.kind === 'capsule' && part.part === 'tail') {
        const u = part.tailU ?? 0;
        if (u > 0.62) return coat.furDark;
        if (u > 0.25) return coat.furSecondary;
        return coat.fur;
      }
    }
    if (coat.id === 'siamese') {
      if (part.kind === 'ear') return coat.furDark;
      if (part.kind === 'capsule' && part.part === 'tail') {
        return (part.tailU ?? 0) > 0.25 ? coat.furDark : coat.furSecondary;
      }
      if (part.kind === 'capsule' && part.part === 'leg') return coat.furDark;
    }
    if (coat.id === 'ragdoll') {
      if (part.kind === 'ear') return coat.furDark;
      if (part.kind === 'capsule' && part.part === 'tail') {
        return (part.tailU ?? 0) > 0.28 ? coat.furDark : coat.furSecondary;
      }
    }
    if (coat.id === 'tuxedo') {
      if (part.kind === 'capsule' && part.part === 'tail' && (part.tailU ?? 0) > 0.72) {
        return coat.furSecondary;
      }
    }
    if (coat.id === 'golden-shaded' || coat.id === 'silver-shaded') {
      if (part.kind === 'ear') return coat.furDark;
      if (part.kind === 'capsule' && part.part === 'tail' && (part.tailU ?? 0) > 0.48) {
        return coat.furDark;
      }
    }
    if (coat.id === 'abyssinian') {
      if (part.kind === 'ear') return coat.furDark;
      if (part.kind === 'capsule' && part.part === 'tail' && (part.tailU ?? 0) > 0.65) {
        return coat.furDark;
      }
    }
    return coat.fur;
  }

  private drawCoatMarkings(
    ctx: CanvasRenderingContext2D,
    coat: CatCoatSpec,
    headP: Projected,
    chestP: Projected,
    midP: Projected,
    pelvisP: Projected,
    parts: RenderPart[],
    scale: number,
    facingYaw: number
  ): void {
    // 1. Tabby stripes (orange, gray, black-tabby)
    if (coat.stripe) {
      ctx.save();
      ctx.strokeStyle = coat.stripe;
      ctx.lineCap = 'round';
      // Forehead M stripes
      const faceShift = Math.sin(facingYaw) * 5 * scale;
      ctx.lineWidth = 1.65 * scale;
      for (const ox of [-3.4, 0, 3.4]) {
        ctx.beginPath();
        ctx.moveTo(headP.x + faceShift + ox * scale, headP.y - 9.8 * scale);
        ctx.lineTo(headP.x + faceShift + ox * 0.85 * scale, headP.y - 5.2 * scale);
        ctx.stroke();
      }
      // Body saddle stripes
      ctx.lineWidth = 2.1 * scale;
      const bodyDx = chestP.x - pelvisP.x;
      const bodyDy = chestP.y - pelvisP.y;
      for (const t of [0.22, 0.48, 0.74]) {
        const bx = pelvisP.x + bodyDx * t;
        const by = pelvisP.y + bodyDy * t;
        ctx.beginPath();
        ctx.moveTo(bx - 1.5 * scale, by - 9.5 * scale);
        ctx.quadraticCurveTo(bx + 1.5 * scale, by - 2 * scale, bx - 0.5 * scale, by + 5.5 * scale);
        ctx.stroke();
      }
      // Tail rings
      ctx.lineWidth = 1.7 * scale;
      for (const part of parts) {
        if (part.kind === 'capsule' && part.part === 'tail') {
          const u = part.tailU ?? 0;
          if (Math.floor(u * 6) % 2 === 1) {
            ctx.beginPath();
            ctx.moveTo(part.a.x, part.a.y);
            ctx.lineTo(part.b.x, part.b.y);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
      return;
    }

    // 2. Tuxedo white bib & 4 white socks
    if (coat.id === 'tuxedo') {
      ctx.save();
      ctx.fillStyle = coat.furSecondary;
      ctx.beginPath();
      ctx.ellipse(chestP.x, chestP.y + 3.2 * scale, 5.8 * scale, 6.8 * scale, 0, 0, Math.PI * 2);
      ctx.fill();
      for (const part of parts) {
        if (part.kind === 'capsule' && part.part === 'leg') {
          ctx.beginPath();
          ctx.arc(part.b.x, part.b.y, 3.6 * scale, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
      return;
    }

    // 3. Calico asymmetric ginger & black patches
    if (coat.id === 'calico') {
      ctx.save();
      ctx.fillStyle = coat.furSecondary;
      ctx.beginPath();
      ctx.ellipse(headP.x - 6.5 * scale, headP.y - 3.5 * scale, 7.5 * scale, 8.2 * scale, -0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(pelvisP.x - 2 * scale, pelvisP.y - 3 * scale, 8.2 * scale, 6.5 * scale, 0.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = coat.furDark;
      ctx.beginPath();
      ctx.ellipse(headP.x + 7.2 * scale, headP.y - 2.5 * scale, 7.8 * scale, 8.4 * scale, 0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(midP.x + 2 * scale, midP.y - 4.5 * scale, 8.5 * scale, 6.5 * scale, -0.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    // 4. Ragdoll dark mask with white inverted-V blaze & warm saddle
    if (coat.id === 'ragdoll') {
      ctx.save();
      // Soft saddle
      const bodyGrad = ctx.createLinearGradient(midP.x, midP.y - 12 * scale, midP.x, midP.y + 10 * scale);
      bodyGrad.addColorStop(0, coat.furSecondary);
      bodyGrad.addColorStop(0.65, coat.fur);
      ctx.fillStyle = bodyGrad;
      ctx.beginPath();
      ctx.ellipse(midP.x, midP.y - 2 * scale, 16 * scale, 11 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      // Chocolate upper mask + white inverted V
      const faceShift = Math.sin(facingYaw) * 4 * scale;
      ctx.fillStyle = coat.furDark;
      ctx.beginPath();
      ctx.ellipse(headP.x + faceShift, headP.y - 3.5 * scale, 13.5 * scale, 9.5 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = coat.fur;
      ctx.beginPath();
      ctx.moveTo(headP.x + faceShift, headP.y - 3.2 * scale);
      ctx.lineTo(headP.x + faceShift - 7.8 * scale, headP.y + 10.5 * scale);
      ctx.lineTo(headP.x + faceShift + 7.8 * scale, headP.y + 10.5 * scale);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return;
    }

    // 5. Siamese seal-point face mask
    if (coat.id === 'siamese') {
      ctx.save();
      const faceShift = Math.sin(facingYaw) * 5 * scale;
      const maskGrad = ctx.createRadialGradient(
        headP.x + faceShift,
        headP.y + 1 * scale,
        2.5 * scale,
        headP.x + faceShift,
        headP.y + 1 * scale,
        11.5 * scale
      );
      maskGrad.addColorStop(0, coat.furDark);
      maskGrad.addColorStop(0.55, coat.furSecondary);
      maskGrad.addColorStop(1, 'rgba(255, 237, 210, 0)');
      ctx.fillStyle = maskGrad;
      ctx.beginPath();
      ctx.ellipse(headP.x + faceShift, headP.y + 1 * scale, 11.5 * scale, 8.8 * scale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    // 6. Golden / Silver shaded top-to-belly smooth gradient
    if (coat.id === 'golden-shaded' || coat.id === 'silver-shaded') {
      ctx.save();
      const topY = headP.y - 16 * scale;
      const botY = midP.y + 14 * scale;
      const grad = ctx.createLinearGradient(0, topY, 0, botY);
      grad.addColorStop(0, coat.furDark);
      grad.addColorStop(0.36, coat.furSecondary);
      grad.addColorStop(0.82, coat.fur);
      grad.addColorStop(1, coat.fur);
      ctx.fillStyle = grad;
      ctx.fillRect(-OFFSCREEN_CX, -OFFSCREEN_CY, OFFSCREEN_LOGICAL, OFFSCREEN_LOGICAL);
      ctx.restore();
      return;
    }

    // 7. Abyssinian warm ticked dorsal stripe & pale muzzle
    if (coat.id === 'abyssinian') {
      ctx.save();
      const grad = ctx.createLinearGradient(0, headP.y - 15 * scale, 0, midP.y + 13 * scale);
      grad.addColorStop(0, coat.furDark);
      grad.addColorStop(0.45, coat.fur);
      grad.addColorStop(1, coat.furSecondary);
      ctx.fillStyle = grad;
      ctx.fillRect(-OFFSCREEN_CX, -OFFSCREEN_CY, OFFSCREEN_LOGICAL, OFFSCREEN_LOGICAL);
      ctx.restore();
    }
  }

  private drawFace(
    ctx: CanvasRenderingContext2D,
    world: CatWorldState,
    coat: CatCoatSpec,
    headWorldPoint: (offset: Vec3) => Vec3,
    headP: Projected,
    scale: number
  ): void {
    const clip = world.clip;
    const isSleep = clip === 'sleep';
    const isDrowsy = clip === 'drowsy' || clip === 'lieDown';
    const isPurr = clip === 'purr' || clip === 'eatTreat';
    const isDizzy = clip === 'dizzy';
    const blink = world.blinkAmount;

    const headCenterP = headP;

    for (const side of [-1, 1] as const) {
      const eyeW = headWorldPoint({ x: side * 5.6, y: 0.6, z: 13.0 });
      const eyeP = project3D(eyeW, scale);
      const normalZ = (eyeP.z - headCenterP.z) / Math.max(1, 13.0 * scale);
      if (normalZ < 0.06) continue;

      const foreshorten = clamp(normalZ * 1.2, 0.38, 1);
      const rx = 3.75 * scale * foreshorten;
      const ry = 3.9 * scale;

      ctx.save();
      ctx.translate(eyeP.x, eyeP.y);

      if (isSleep || blink > 0.72) {
        // Cozy closed sleeping eyelid curve
        ctx.strokeStyle = coat.lid;
        ctx.lineWidth = 1.65 * scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, -0.4 * scale, Math.max(2.1, rx), Math.PI * 0.15, Math.PI * 0.85, false);
        ctx.stroke();
      } else if (isPurr) {
        // Happy smiling ^ ^ eyes
        ctx.strokeStyle = coat.lid;
        ctx.lineWidth = 1.75 * scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(0, 1.3 * scale, Math.max(2.2, rx), Math.PI * 1.18, Math.PI * 1.82, false);
        ctx.stroke();
      } else if (isDizzy) {
        // Comic spiral/X dizzy eyes
        ctx.strokeStyle = coat.eyeRing;
        ctx.lineWidth = 1.6 * scale;
        ctx.lineCap = 'round';
        const r = 2.6 * scale;
        ctx.beginPath();
        ctx.moveTo(-r, -r);
        ctx.lineTo(r, r);
        ctx.moveTo(r, -r);
        ctx.lineTo(-r, r);
        ctx.stroke();
      } else {
        // Iconic luminous ring eye from Cat Cursor reference!
        const openScale = isDrowsy ? 0.56 : 1 - blink * 0.85;
        const effRy = Math.max(1.0, ry * openScale);

        if (coat.hollowEye) {
          // Black / Tuxedo / Black-Tabby signature bright amber/green ring
          ctx.fillStyle = coat.eyePupil;
          ctx.beginPath();
          ctx.ellipse(0, 0, rx, effRy, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = coat.eyeRing;
          ctx.lineWidth = 1.45 * scale;
          ctx.beginPath();
          ctx.ellipse(0, 0, rx, effRy, 0, 0, Math.PI * 2);
          ctx.stroke();
          // Tiny catchlight dot
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(-rx * 0.28, -effRy * 0.3, 0.72 * scale, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Colored sclera/iris ring + dark pupil + tiny highlight
          ctx.fillStyle = coat.eyeRing;
          ctx.beginPath();
          ctx.ellipse(0, 0, rx * 1.06, effRy * 1.06, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = coat.eyePupil;
          ctx.beginPath();
          ctx.ellipse(0, 0, rx * 0.68, effRy * 0.74, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(-rx * 0.24, -effRy * 0.28, 0.75 * scale, 0, Math.PI * 2);
          ctx.fill();
        }

        // Half-droopy lid when drowsy
        if (isDrowsy) {
          ctx.strokeStyle = coat.lid;
          ctx.lineWidth = 1.3 * scale;
          ctx.beginPath();
          ctx.moveTo(-rx * 1.05, -effRy * 0.8);
          ctx.lineTo(rx * 1.05, -effRy * 0.8);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Little open meow mouth when meowing / eating
    if (clip === 'meow' || clip === 'eatTreat') {
      const mouthW = headWorldPoint({ x: 0, y: -4.2, z: 13.0 });
      const mouthP = project3D(mouthW, scale);
      if (mouthP.z > headCenterP.z) {
        const open = clip === 'eatTreat'
          ? 0.45 + 0.55 * Math.abs(Math.sin(world.animPhase * 1.8))
          : Math.sin(clamp(world.clipTime / 0.85, 0, 1) * Math.PI);
        if (open > 0.1) {
          ctx.save();
          ctx.fillStyle = coat.mouth;
          ctx.beginPath();
          ctx.ellipse(mouthP.x, mouthP.y, 2.2 * scale, (1.1 + open * 2.1) * scale, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
    }
  }

  private drawRollingFurball(
    ctx: CanvasRenderingContext2D,
    world: CatWorldState,
    coat: CatCoatSpec,
    scale: number,
    isDark: boolean
  ): void {
    const cx = world.x;
    const cy = world.y - 16 * scale - world.zHeight;
    const r = 17.5 * scale;
    const stickerR = r + 2.8 * scale;
    const spin = world.rollAngle;

    ctx.save();
    ctx.translate(cx, cy);
    // Squash slightly when bouncing
    ctx.scale(1 / Math.sqrt(world.squash), world.squash);

    // Die-cut sticker border + soft shadow
    ctx.save();
    ctx.shadowColor = isDark ? 'rgba(0,0,0,0.45)' : 'rgba(24,20,18,0.18)';
    ctx.shadowBlur = 7 * scale;
    ctx.shadowOffsetY = 2.5 * scale;
    ctx.fillStyle = coat.sticker;
    ctx.beginPath();
    ctx.arc(0, 0, stickerR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Inner spinning furball
    ctx.save();
    ctx.rotate(spin);
    const ballGrad = ctx.createRadialGradient(-4 * scale, -5 * scale, 2 * scale, 0, 0, r);
    ballGrad.addColorStop(0, coat.furSecondary);
    ballGrad.addColorStop(0.55, coat.fur);
    ballGrad.addColorStop(1, coat.furDark);
    ctx.fillStyle = ballGrad;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();

    // Motion swirl stripes inside furball
    ctx.strokeStyle = coat.stripe ?? coat.furDark;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 2.3 * scale;
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const a = (i * Math.PI * 2) / 3;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.62, a, a + 1.15);
      ctx.stroke();
    }

    // Tiny peeking ear nubs spinning around perimeter
    ctx.globalAlpha = 1;
    ctx.fillStyle = coat.fur;
    for (const a of [0.2, 0.72]) {
      ctx.beginPath();
      ctx.arc(Math.cos(a) * (r * 0.85), Math.sin(a) * (r * 0.85), 3.2 * scale, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Outer kinetic motion arcs around furball
    ctx.strokeStyle = coat.sticker;
    ctx.lineWidth = 2.2 * scale;
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.75;
    for (let i = 0; i < 2; i++) {
      const a = spin * 1.4 + i * Math.PI;
      ctx.beginPath();
      ctx.arc(0, 0, stickerR + 4.5 * scale, a, a + 0.85);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawPawImpact(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    u: number,
    both: boolean,
    scale: number,
    isDark: boolean
  ): void {
    const alpha = Math.sin(clamp(u, 0, 1) * Math.PI);
    const rays = both ? 8 : 5;
    const inner = (6 + u * 8) * scale;
    const outer = (13 + u * 16) * scale;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    for (let i = 0; i < rays; i++) {
      const a = -Math.PI * 0.85 + (i / Math.max(1, rays - 1)) * Math.PI * 1.7;
      const x1 = x + Math.cos(a) * inner;
      const y1 = y + Math.sin(a) * inner;
      const x2 = x + Math.cos(a) * outer;
      const y2 = y + Math.sin(a) * outer;
      ctx.strokeStyle = '#f6f6f3';
      ctx.lineWidth = 4.2 * scale;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.strokeStyle = isDark ? '#f5c04f' : '#26262b';
      ctx.lineWidth = 1.8 * scale;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawDizzyStars(
    ctx: CanvasRenderingContext2D,
    world: CatWorldState,
    scale: number,
    front: boolean
  ): void {
    const alpha = clamp(world.fxStars * 1.4, 0, 1);
    const orbit = 21 * scale * (0.72 + 0.28 * world.fxStars);
    const headX = world.x;
    const headY = world.y - 34 * scale - world.zHeight;

    for (let i = 0; i < 5; i++) {
      const a = (i / 5 + world.fxPhase * 1.1) * Math.PI * 2;
      const sz = Math.sin(a);
      if ((sz >= 0) !== front) continue;
      const sx = headX + Math.cos(a) * orbit;
      const sy = headY + sz * orbit * 0.34;
      const r = 4.4 * scale * (0.82 + 0.22 * sz) * (0.5 + 0.5 * world.fxStars);

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      for (let d = 0; d < 10; d++) {
        const sa = -Math.PI * 0.5 + (d * Math.PI) / 5;
        const rad = d % 2 === 1 ? r * 0.48 : r;
        const px = sx + Math.cos(sa) * rad;
        const py = sy + Math.sin(sa) * rad;
        if (d === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = '#f6f6f3';
      ctx.lineWidth = 2.4 * scale;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.fillStyle = '#eab73c';
      ctx.fill();
      ctx.restore();
    }
  }

  private drawFloatingZzz(
    ctx: CanvasRenderingContext2D,
    world: CatWorldState,
    scale: number
  ): void {
    const baseX = world.x + 14 * scale;
    const baseY = world.y - 24 * scale - world.zHeight;
    for (let i = 0; i < 3; i++) {
      const u = (world.fxPhase * 0.55 + i / 3) % 1;
      const fade = Math.min(1, u / 0.18) * Math.min(1, (1 - u) / 0.28);
      const alpha = fade * world.fxZzz;
      if (alpha < 0.03) continue;
      const s = (3.2 + 3.4 * u) * scale;
      const x = baseX + u * 18 * scale + Math.sin(u * 6.5) * 2.5 * scale;
      const y = baseY - u * 28 * scale;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(x, y);
      ctx.rotate(-0.14 + 0.1 * Math.sin(u * 6));
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const drawZ = () => {
        ctx.beginPath();
        ctx.moveTo(-s * 0.7, -s);
        ctx.lineTo(s * 0.7, -s);
        ctx.lineTo(-s * 0.7, s);
        ctx.lineTo(s * 0.7, s);
      };
      drawZ();
      ctx.strokeStyle = '#f6f6f3';
      ctx.lineWidth = (3.8 + 0.6 * u) * scale;
      ctx.stroke();
      drawZ();
      ctx.strokeStyle = '#3a3a40';
      ctx.lineWidth = (1.5 + 0.4 * u) * scale;
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawFishTreat(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    hopPhase: number,
    scale: number
  ): void {
    const hop = Math.abs(Math.sin(hopPhase)) * 3.5 * scale;
    ctx.save();
    ctx.translate(x, y - hop);
    ctx.rotate(Math.sin(hopPhase * 0.5) * 0.08);

    const drawFishPath = () => {
      ctx.beginPath();
      ctx.ellipse(-1.5 * scale, 0, 8.5 * scale, 4.8 * scale, 0, 0, Math.PI * 2);
      ctx.moveTo(5.8 * scale, 0);
      ctx.lineTo(11.8 * scale, -4.6 * scale);
      ctx.lineTo(10.5 * scale, 0);
      ctx.lineTo(11.8 * scale, 4.6 * scale);
      ctx.closePath();
    };

    // Sticker outline + shadow
    ctx.save();
    ctx.shadowColor = 'rgba(20,18,16,0.22)';
    ctx.shadowBlur = 4 * scale;
    ctx.shadowOffsetY = 2 * scale;
    drawFishPath();
    ctx.strokeStyle = '#f6f6f3';
    ctx.lineWidth = 4.4 * scale;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();

    // Golden crispy fish fill
    drawFishPath();
    ctx.fillStyle = '#e79b42';
    ctx.fill();

    // Little stripes & eye
    ctx.strokeStyle = '#b46218';
    ctx.lineWidth = 1.2 * scale;
    ctx.beginPath();
    ctx.moveTo(-1 * scale, -3.2 * scale);
    ctx.lineTo(0.2 * scale, 3.2 * scale);
    ctx.moveTo(2.4 * scale, -2.6 * scale);
    ctx.lineTo(3.4 * scale, 2.6 * scale);
    ctx.stroke();

    ctx.fillStyle = '#26262b';
    ctx.beginPath();
    ctx.arc(-5.6 * scale, -0.8 * scale, 1.15 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawParticles(ctx: CanvasRenderingContext2D, world: CatWorldState): void {
    for (const p of world.particles) {
      const u = clamp(p.age / p.life, 0, 1);
      const alpha = Math.min(1, u / 0.15) * (1 - u);
      if (alpha <= 0.02) continue;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(p.x, p.y);

      if (p.kind === 'heart') {
        const s = p.size * (0.75 + 0.35 * (1 - u));
        ctx.beginPath();
        ctx.moveTo(0, s * 0.35);
        ctx.bezierCurveTo(-s, -s * 0.45, -s * 0.85, -s * 1.1, 0, -s * 0.35);
        ctx.bezierCurveTo(s * 0.85, -s * 1.1, s, -s * 0.45, 0, s * 0.35);
        ctx.closePath();
        ctx.strokeStyle = '#f6f6f3';
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.fillStyle = p.color;
        ctx.fill();
      } else if (p.kind === 'ripple') {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(0, 0, p.size, p.size * 0.45, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.kind === 'crumb') {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, p.size, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // 4-point sparkle
        const s = p.size;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.moveTo(0, -s);
        ctx.quadraticCurveTo(0, 0, s, 0);
        ctx.quadraticCurveTo(0, 0, 0, s);
        ctx.quadraticCurveTo(0, 0, -s, 0);
        ctx.quadraticCurveTo(0, 0, 0, -s);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private drawSpeechBubble(
    ctx: CanvasRenderingContext2D,
    world: CatWorldState,
    scale: number,
    isDark: boolean
  ): void {
    const b = world.bubble;
    if (!b) return;
    const enter = clamp(b.age / 0.18, 0, 1);
    const exit = clamp((b.duration - b.age) / 0.28, 0, 1);
    const alpha = Math.min(enter, exit);
    if (alpha <= 0.02) return;

    const pop = 0.85 + 0.15 * Math.sin(enter * Math.PI * 0.5);
    const fontSize = Math.round(clamp(12.5 * Math.min(scale, 1.25), 11, 15));
    ctx.save();
    ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif`;
    const metrics = ctx.measureText(b.text);
    const padX = 11;
    const padY = 6;
    const w = Math.ceil(metrics.width + padX * 2);
    const h = Math.ceil(fontSize + padY * 2);

    const vw = ctx.canvas.clientWidth || window.innerWidth;
    const rawCx = world.x + 12 * scale;
    const rawCy = world.y - 69 * scale - world.zHeight - h * 0.5;
    const cx = clamp(rawCx, w * 0.5 + 12, Math.max(w * 0.5 + 12, vw - w * 0.5 - 12));
    const cy = Math.max(h * 0.5 + 12, rawCy);

    ctx.globalAlpha = alpha;
    ctx.translate(cx, cy);
    ctx.scale(pop, pop);

    // Tiny comic thought dots connecting bubble to cat head
    const fill = isDark ? '#2c2d33' : '#ffffff';
    const stroke = isDark ? '#efeee9' : '#232327';
    const dotX = clamp(world.x - cx, -w * 0.35, w * 0.35);

    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.6;
    for (const [ox, oy, r] of [
      [dotX * 0.45, h * 0.5 + 5, 3.3],
      [dotX * 0.72, h * 0.5 + 11.5, 2.0]
    ] as const) {
      ctx.beginPath();
      ctx.arc(ox, oy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    // Rounded pill bubble
    const radius = Math.min(12, h * 0.48);
    ctx.save();
    ctx.shadowColor = isDark ? 'rgba(0,0,0,0.4)' : 'rgba(20,18,16,0.12)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    ctx.beginPath();
    ctx.roundRect(-w * 0.5, -h * 0.5, w, h, radius);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = b.loud ? 2.1 : 1.7;
    ctx.strokeStyle = stroke;
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = isDark ? '#f5f4ef' : '#202124';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(b.text, 0, 0.5);
    ctx.restore();
  }

  drawPointerOverlay(
    ctx: CanvasRenderingContext2D,
    world: CatWorldState,
    mode: CatCursorPointerMode
  ): void {
    const x = world.pointerX;
    const y = world.pointerY;

    if (mode === 'laser') {
      // Silky glowing red laser trail
      if (world.laserTrail.length >= 2) {
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 1; i < world.laserTrail.length; i++) {
          const prev = world.laserTrail[i - 1];
          const cur = world.laserTrail[i];
          const alpha = clamp(1 - cur.age / 0.22, 0, 1) * 0.45;
          ctx.strokeStyle = `rgba(255, 59, 48, ${alpha})`;
          ctx.lineWidth = 3.2 * (i / world.laserTrail.length);
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(cur.x, cur.y);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Outer crimson halo + intense white-pink core
      ctx.save();
      const grad = ctx.createRadialGradient(x, y, 1, x, y, 13);
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
      grad.addColorStop(0.28, 'rgba(255, 56, 48, 0.95)');
      grad.addColorStop(0.62, 'rgba(255, 45, 38, 0.35)');
      grad.addColorStop(1, 'rgba(255, 45, 38, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    if (mode === 'dot') {
      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(0,0,0,0.22)';
      ctx.shadowBlur = 4;
      ctx.beginPath();
      ctx.arc(x, y, 6.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#18191e';
      ctx.beginPath();
      ctx.arc(x, y, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}
