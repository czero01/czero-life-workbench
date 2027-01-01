import {
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  Group,
  Mesh,
  OrthographicCamera,
  Scene,
  SphereGeometry,
  Vector3,
  WebGLRenderer
} from 'three';
import { createCatPaint } from './catMaterials.js';
import type { CatCoatSpec, CatWorldState } from './catTypes.js';

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const saturate = (x: number) => Math.max(0, Math.min(1, x));
const up = new Vector3(0, 1, 0);
const size = 96;
const baseline = 70;
const resolution = 240;

function sculptHead() {
  // A single continuous surface from cheeks to ear tips. Pinching the crown
  // in depth gives the ears a broad face and a narrow, rounded profile.
  const head = new SphereGeometry(1, 96, 64);
  const v = head.attributes.position;
  const flick = new Float32Array(v.count * 3);
  for (let i = 0; i < v.count; i++) {
    const x = v.getX(i),
      y = v.getY(i),
      z = v.getZ(i);
    const u = (Math.abs(x) - 0.735) / 0.255;
    const ear = Math.exp(-u * u - (z * z) / 0.152) * saturate(y * 3.5);
    const px = x * (17.3 - 1.65 * y) + Math.sign(x) * ear * 1.55;
    const py = y * 13.9 + ear * 13.4;
    const pz = z * (14.25 - y) - 0.65 * ear;
    v.setXYZ(i, px, py, pz);
    const bend = x > 0 ? ear : 0;
    flick.set([px + 3.6 * bend, py - 3.8 * bend, pz - bend], 3 * i);
  }
  head.morphAttributes.position = [new BufferAttribute(flick, 3)];
  head.computeVertexNormals();
  return head;
}

function sculptTorso() {
  const torso = new SphereGeometry(1, 40, 32);
  const v = torso.attributes.position;
  for (let i = 0; i < v.count; i++) {
    const y = v.getY(i);
    const width = 1 - 0.27 * y;
    v.setXYZ(i, v.getX(i) * width, y, v.getZ(i) * width);
  }
  torso.computeVertexNormals();
  return torso;
}

// Update a tapered tube in place. Parallel transport keeps the rings from
// twisting at the inflection point as the tail changes from a curl to a hook.
function sculptTail() {
  const rings = 32,
    sides = 12;
  const geometry = new BufferGeometry();
  const pos = new BufferAttribute(new Float32Array((rings + 1) * sides * 3), 3);
  const uv = new BufferAttribute(new Float32Array((rings + 1) * sides * 2), 2);
  const indices: number[] = [];
  for (let i = 0; i <= rings; i++) {
    for (let j = 0; j < sides; j++) {
      const a = i * sides + j,
        b = i * sides + ((j + 1) % sides);
      uv.setXY(a, i / rings, j / sides);
      if (i < rings) indices.push(a, b, a + sides, b, b + sides, a + sides);
    }
  }
  geometry.setIndex(indices);
  geometry.setAttribute('position', pos);
  geometry.setAttribute('uv', uv);
  const points = Array.from({ length: 6 }, () => new Vector3());
  const curve = new CatmullRomCurve3(points, false, 'catmullrom', 0.5);
  const center = new Vector3(),
    tangent = new Vector3(),
    axis = new Vector3();
  const other = new Vector3(),
    offset = new Vector3();
  function update(fluff: number) {
    axis.set(1, 0, 0);
    for (let i = 0; i <= rings; i++) {
      const t = i / rings;
      curve.getPoint(t, center);
      curve.getTangent(t, tangent);
      other.crossVectors(tangent, axis).normalize();
      axis.crossVectors(other, tangent).normalize();
      const radius = (3.54 - 1.26 * t) * fluff * Math.sqrt(1 - saturate((t - 0.946) / 0.054) ** 2);
      for (let j = 0; j < sides; j++) {
        const theta = (Math.PI * 2 * j) / sides;
        offset.copy(axis).multiplyScalar(Math.cos(theta)).addScaledVector(other, Math.sin(theta));
        offset.multiplyScalar(radius).add(center);
        pos.setXYZ(i * sides + j, offset.x, offset.y, offset.z);
      }
    }
    pos.needsUpdate = true;
    geometry.computeVertexNormals();
  }
  return { geometry, points, update };
}

function buildRig() {
  const paint = createCatPaint();
  const root = new Group(),
    body = new Group();
  const head = new Mesh(sculptHead(), paint.material('HEAD'));
  const torso = new Mesh(sculptTorso(), paint.material('BODY'));
  const tail = sculptTail();
  const plume = new Mesh(tail.geometry, paint.material('TAIL'));
  plume.frustumCulled = false;
  const ball = new SphereGeometry(1, 24, 16);
  const legPaint = paint.material('LEG'),
    pawPaint = paint.material('PAW');
  const legs = Array.from({ length: 4 }, () => {
    const leg = new Mesh(ball, legPaint),
      paw = new Mesh(ball, pawPaint);
    body.add(leg, paw);
    return { leg, paw };
  });
  body.add(torso, plume);
  root.add(body, head);
  const shoulder = new Vector3(),
    axis = new Vector3();
  const face = paint.uniforms;
  const poses = new WeakMap<CatWorldState, { time: number; moving: number; rest: number }>();

  function pose(w: CatWorldState, coat: CatCoatSpec, portrait: boolean) {
    const { clip, clipTime: t, animPhase: phase } = w;
    paint.setCoat(coat);
    body.visible = !portrait;
    const fast = clip === 'run' || clip === 'chaseTreat';
    const moving = fast || clip === 'walk' || clip === 'drag';
    const flail = clip === 'grabbed',
      dizzy = clip === 'dizzy',
      eat = clip === 'eatTreat';
    const sleepy = clip === 'sleep' || clip === 'lieDown';
    const purr = clip === 'purr',
      meow = clip === 'meow',
      drag = clip === 'drag';
    const drowse = clip === 'drowsy' ? saturate(t * 0.65) : 0;
    const curl = w.rollBlend;
    const targetRest = clip === 'lieDown' ? saturate(t / 1.45) : sleepy || eat ? 1 : 0;
    const state = poses.get(w) ?? { time: w.time, moving: +moving, rest: targetRest };
    const dt = Math.max(0, w.time - state.time);
    state.time = w.time;
    state.moving = mix(state.moving, +moving, 1 - Math.exp(-dt * 15));
    state.rest = mix(state.rest, targetRest, 1 - Math.exp(-dt * 10));
    poses.set(w, state);
    const walk = state.moving * (1 - curl),
      rest = state.rest * (1 - curl);
    const fluff = coat.furLength === 'long' ? 1.12 : coat.furLength === 'medium' ? 1.055 : 1;
    const breath = Math.sin(w.time * (sleepy ? 2.15 : 3.1));
    const bob = Math.abs(Math.sin(phase)) * walk * (fast ? 3.1 : 1.35);
    const strike = clip === 'leftPaw' || clip === 'rightPaw' || clip === 'bothPaws';
    const swat = strike ? Math.sin(saturate(t / (clip === 'bothPaws' ? 0.5 : 0.42)) * Math.PI) : 0;
    const leap = clip === 'pounce' ? Math.sin(saturate(t / 0.55) * Math.PI) : 0;
    const rollAngle = Math.atan2(Math.sin(w.rollAngle), Math.cos(w.rollAngle));
    const tumble = w.roll * (1 - curl) - rollAngle * (clip === 'roll' || clip === 'thrown' ? 1 : curl);
    const yaw = mix(w.yaw, -0.51, curl);
    const tilt = dizzy ? 1.2 * Math.sin(Math.min(1, t / 2.6) * Math.PI) : 0;
    // Pivot the somersault through the tucked belly, keeping the paws above ground.
    const pivot = 19 * curl + 11 * Math.abs(tilt);
    root.position.set(Math.sin(tumble + tilt) * pivot, pivot * (1 - Math.cos(tumble + tilt)), 0);
    root.rotation.set(w.pitch, yaw, tilt + tumble, 'ZXY');
    root.scale.set(1 / Math.sqrt(w.squash), w.squash, 1);

    const glance = -0.44 * Math.sin(yaw) * (1 - 0.26 * walk) + w.headLookYaw;
    const nod = purr
      ? 0.12 * Math.sin(t * 8)
      : meow
        ? -0.18 * Math.sin(t * 3)
        : eat
          ? 0.12 * Math.sin(phase * 2)
          : 0;
    const curious =
      0.053 * Math.sin(w.time * 1.8) + 0.135 * (1 - walk) + (purr ? 0.18 * Math.sin(t * 4.3) : 0);
    const hy =
      32.8 -
      6.25 * walk -
      19.1 * rest -
      2.4 * drowse -
      12 * curl +
      bob +
      0.52 * breath +
      1.45 * swat +
      (eat ? 2.8 + 1.8 * Math.sin(phase * 2) : 0);
    head.position.set(2.8 * rest, hy, 7.1 + 9.2 * walk + 6.5 * rest + 3.6 * swat + 3 * curl);
    head.rotation.set(
      -0.12 + drowse * 0.23 + rest * 0.17 + nod + 0.58 * curl + (eat ? 0.36 : 0),
      glance + 0.24 * rest,
      curious + 0.22 * rest + (dizzy ? 0.32 * Math.sin(phase) : 0),
      'YXZ'
    );
    head.scale.setScalar(1 + 0.5 * (fluff - 1) - 0.22 * curl);
    head.morphTargetInfluences![0] = w.earTwitchAmount;
    face.blink.value = Math.max(
      w.blinkAmount,
      sleepy ? rest : drowse * 0.52,
      purr || eat || dizzy ? 1 : 0,
      curl * 0.95
    );
    face.smile.value = purr || eat || meow ? 1 : 0;
    face.jaw.value = meow ? 0.82 + 0.18 * Math.sin(t * 12) : eat ? 0.45 + 0.4 * Math.sin(phase * 2) : 0;
    face.blush.value = purr || meow ? 1 : 0;
    face.look.value.set(
      Math.sin(yaw) * 0.47,
      w.pointerInside ? Math.tanh((w.y - w.pointerY - 26) / 57) * 0.47 : 0
    );
    if (portrait) {
      root.position.set(0, 0, 0);
      root.rotation.set(0, 0, 0);
      head.position.set(0, 0, 0);
      head.rotation.set(-0.16, -0.09, 0.049);
      face.look.value.set(0, 0);
      return;
    }

    torso.position.set(
      0,
      14.9 + 3.4 * walk - 4.6 * rest + 2.1 * curl + bob + 0.23 * breath,
      -2.6 + 0.9 * walk
    );
    torso.scale.set(
      12.25 * fluff,
      (16.8 + 3.1 * walk + 2 * rest) * (1 + breath * 0.022),
      (12.3 - 1.6 * walk - 2.4 * rest + 1.7 * curl) * fluff
    );
    torso.rotation.x = 0.31 + 1.13 * walk + 1.1 * rest + 0.5 * curl - 0.16 * swat + (drag ? 0.2 : 0);
    for (let i = 0; i < 4; i++) {
      const { leg, paw } = legs[i];
      const side = i % 2 ? 1 : -1;
      const front = i < 2;
      const beat = phase + (i % 2 ? Math.PI : 0) + (front ? 0 : Math.PI * 0.82);
      const step = Math.sin(beat) * walk,
        lift = Math.max(0, Math.cos(beat)) * walk;
      const pawUp =
        front && (clip === 'bothPaws' || (i === 0 ? clip === 'leftPaw' : clip === 'rightPaw'));
      const reach = pawUp ? swat : front ? leap : 0;
      const width = front ? 4.55 : 7.9 - 2.9 * walk;
      shoulder.set(
        side * (front ? 5.2 : 6.6),
        (front ? 18 : 11) + walk * (front ? 0 : 6) + bob - rest * 7,
        front ? 6.6 + 3 * walk : -6.2 - 4.8 * walk
      );
      const foot = paw.position;
      foot.set(
        side * (width + reach * 8),
        3.1 + lift * (fast ? 7.7 : 5.2) + reach * 19,
        (front ? 11.8 : -2.2 - 8 * walk) + step * (fast ? 10 : 6.3) + reach * 12 + (front ? rest * 9 : 0)
      );
      if (drag && front) foot.z += 10;
      if (flail) {
        foot.y -= 3;
        foot.z += Math.sin(phase * 2 + side) * 4;
      }
      foot.y = mix(foot.y, front ? 15 : 8, curl);
      foot.z = mix(foot.z, front ? 12 : 3, curl);
      axis.subVectors(foot, shoulder);
      leg.position.lerpVectors(foot, shoulder, 0.5);
      const radius = front ? 3.92 : 5.7 - 1.36 * walk;
      leg.scale.set(radius, axis.length() * 0.5 + 2.68, radius * 1.11);
      leg.quaternion.setFromUnitVectors(up, axis.normalize());
      paw.scale.set(4.22, 3.19 + reach, 5.2);
      paw.rotation.x = 0.15 * step + reach * 0.53;
    }

    // Curl around the paws for sleep and lift into a reverse J on the move.
    const sway = Math.sin(w.tailPhase * 0.8);
    const lift = Math.max(walk, swat * 0.68, flail ? 0.48 : 0, leap);
    const points = tail.points;
    // Sweep behind the haunches when facing the opposite edge.
    const turnTail = saturate((yaw + 0.24) / 0.94) * Math.PI;
    const set = (i: number, x: number, y: number, z: number, ax: number, ay: number, az: number) => {
      points[i].set(
        mix(x * Math.cos(turnTail), ax, lift),
        mix(y, ay, lift),
        mix(z - x * Math.sin(turnTail), az, lift)
      );
    };
    set(0, 0, 9, -8, 0, 17, -11);
    set(1, 9, 4, -13, 0, 19, -19);
    set(2, 16, 3.3, -13, 2 * sway, 27, -26);
    set(3, 24, 3.3, -10, 4 * sway, 37, -28);
    set(4, 31, 4.5, -8 + 2 * sway, 6 * sway, 43, -26);
    set(5, 34 + sway * 2, 10 + sway * 3.1, -7 + sway * 2, 7 * sway, 45 + sway * 2, -21);
    if (rest > 0 || curl > 0) {
      const fold = Math.max(rest, curl);
      points[1].lerp(axis.set(13, 5, -9), fold);
      points[2].lerp(axis.set(18, 4, 0), fold);
      points[3].lerp(axis.set(17, 4, 9), fold);
      points[4].lerp(axis.set(10, 4, 18), fold);
      points[5].lerp(axis.set(-2, 5, 20), fold);
    }
    tail.update(fluff * fluff);
  }
  return { root, pose };
}

export function createCatModel() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' });
  if (!gl) return null;
  const renderer = new WebGLRenderer({ canvas, context: gl, alpha: true, antialias: true });
  renderer.setSize(resolution, resolution, false);
  // Shader failures do not throw by default. Let the caller fall back to 2D
  // instead of displaying just the meshes whose programs happened to link.
  let shadersReady = true;
  renderer.debug.onShaderError = () => {
    shadersReady = false;
  };
  const scene = new Scene();
  const rig = buildRig();
  scene.add(rig.root);
  const camera = new OrthographicCamera(-48, 48, 70, -26, 0.1, 400);
  camera.position.set(0, 42, 200);
  camera.lookAt(0, 0, 0);
  const source = document.createElement('canvas');
  source.width = source.height = resolution;
  const sourceCtx = source.getContext('2d')!;
  sourceCtx.globalCompositeOperation = 'copy';
  const stamp = document.createElement('canvas');
  stamp.width = stamp.height = resolution;
  const ctx = stamp.getContext('2d')!;
  function render(world: CatWorldState, coat: CatCoatSpec, portrait = false) {
    if (!shadersReady || renderer.getContext().isContextLost()) return null;
    rig.pose(world, coat, portrait);
    const span = portrait ? 46 : size;
    const top = portrait ? 27.5 : baseline;
    camera.left = -span / 2;
    camera.right = span / 2;
    camera.top = top;
    camera.bottom = top - span;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    if (!shadersReady) return null;
    // Dilate the *combined* silhouette, so the keyline never cuts between limbs.
    sourceCtx.drawImage(canvas, 0, 0);
    ctx.clearRect(0, 0, resolution, resolution);
    const radius = ((portrait ? 1.24 : 1.85) * resolution) / span;
    for (let i = 0; i < 12; i++) {
      const a = (i * Math.PI) / 6;
      ctx.drawImage(source, Math.cos(a) * radius, Math.sin(a) * radius);
    }
    ctx.globalCompositeOperation = 'source-in';
    ctx.fillStyle = '#fffdf8';
    ctx.fillRect(0, 0, resolution, resolution);
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(source, 0, 0);
    return stamp;
  }
  function dispose() {
    const resources = new Set<{ dispose(): void }>();
    rig.root.traverse((obj) => {
      if (obj instanceof Mesh) {
        resources.add(obj.geometry);
        resources.add(obj.material);
      }
    });
    resources.forEach((resource) => resource.dispose());
    renderer.dispose();
    renderer.forceContextLoss();
  }
  return { render, dispose, size, baseline };
}
