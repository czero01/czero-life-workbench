import * as T from 'three';
import type { Sky } from '../utils/weather.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export interface Studio {
  focus: (index: number) => void;
  celebrate: () => void;
  setSky: (sky?: Sky) => void;
  dispose: () => void;
}

// Stage units are pixels on a 720 × 280 artboard, with the origin at bottom left.
export function createStudio(canvas: HTMLCanvasElement): Studio {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setClearColor(0x000000, 0);
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(0, 720, 280, 0, 1, 1500);
  camera.position.z = 700;
  const root = new T.Group();
  scene.add(root);
  const materials = new Map<string, T.MeshStandardMaterial>();
  function clay(color: string) {
    if (!materials.has(color)) {
      const material = new T.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.015 });
      material.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <dithering_fragment>', `
          #include <dithering_fragment>
          float grain = fract(52.982 * fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
          gl_FragColor.rgb += (grain - .5) * .033;
        `);
      };
      materials.set(color, material);
    }
    return materials.get(color)!;
  }
  scene.add(new T.HemisphereLight(0xffffff, 0xffeee3, 1.87));
  function light(x: number, y: number, z: number, color: number, intensity: number) {
    const key = new T.DirectionalLight(color, intensity);
    key.position.set(x, y, z);
    scene.add(key);
  }
  light(-3, 5, 3, 0xfffaf2, 1.93);
  light(3, 2, -3, 0xddeaff, 2.85);
  light(-4, -1, -2, 0xffe2be, 1.3);

  const ink = '#26262b', orange = '#ff601d', white = '#ffffff', purple = '#9665fa', blue = '#448aff';
  const sphere = new T.SphereGeometry(1, 48, 32);
  function place<M extends T.Object3D>(parent: T.Object3D, obj: M, x = 0, y = 0, z = 0) {
    parent.add(obj);
    obj.position.set(x,y,z);
    return obj;
  }
  function ball(parent: T.Object3D, color: string, x: number, y: number, z: number, w: number, h = w, d = w) {
    const obj = place(parent, new T.Mesh(sphere, clay(color)), x, y, z);
    obj.scale.set(w/2, h/2, d/2);
    return obj;
  }
  function box(parent: T.Object3D, color: string, x: number, y: number, z: number,
    w: number, h: number, d: number, r: number) {
    return place(parent, new T.Mesh(new RoundedBoxGeometry(w,h,d,6,r),clay(color)),x,y,z);
  }
  function tube(parent: T.Object3D, color: string, path: T.Curve<T.Vector3>, radius: number, segments = 60) {
    return place(parent, new T.Mesh(new T.TubeGeometry(path, segments, radius, 16, false), clay(color)));
  }
  function stroke(parent: T.Object3D, color: string, from: number[], to: number[], radius: number) {
    const a = new T.Vector3().fromArray(from), b = new T.Vector3().fromArray(to);
    for (const p of [a,b]) ball(parent, color, p.x,p.y,p.z,radius*2);
    tube(parent,color,new T.LineCurve3(a,b),radius,2);
  }

  // Contact shadows live in the same coordinates as their objects. Never render a full shadow map.
  const shadowMap = document.createElement('canvas');
  shadowMap.width = shadowMap.height = 128;
  const ctx = shadowMap.getContext('2d')!;
  const fade = ctx.createRadialGradient(64,64,0,64,64,64);
  fade.addColorStop(0,'rgba(46,31,28,1)');
  fade.addColorStop(.38,'rgba(46,31,28,.54)');
  fade.addColorStop(.75,'rgba(46,31,28,.1)');
  fade.addColorStop(1,'rgba(46,31,28,0)');
  ctx.fillStyle = fade;
  ctx.fillRect(0,0,128,128);
  const texture = new T.CanvasTexture(shadowMap);
  texture.colorSpace = T.SRGBColorSpace;
  const plane = new T.PlaneGeometry();
  function shade(parent: T.Object3D, x: number, y: number, z: number, w: number, h: number, opacity: number) {
    const obj = place(parent, new T.Mesh(plane, new T.MeshBasicMaterial({
      map: texture, transparent: true, opacity, depthWrite: false
    })),x,y,z);
    obj.scale.set(w,h,1);
    return obj;
  }

  const curve = new T.CatmullRomCurve3([
    [30,72,-54],[76,58,-58],[141,79,-55],[201,85,-40],[239,124,-47],
    [227,153,-58],[198,139,-66],[215,94,-75],[290,64,-72],[358,82,-68],
    [446,113,-70],[523,79,-74],[592,92,-65],[625,147,-68],[647,190,-66],[683,188,-58]
  ].map(v=>new T.Vector3().fromArray(v)));
  const cord = tube(root,ink,curve,4.1,240);
  ball(root,ink,30,72,-54,8.2);
  const plug = place(root,new T.Group(),32,72,-54);
  plug.rotation.z = -.42;
  box(plug,ink,0,0,0,27,18,17,6);
  box(plug,'#e1e0dd',-17,0,0,12,11,9,2);
  box(plug,orange,10,0,0,4,18.5,17.5,2);
  const end = box(root,orange,683,188,-58,21,21,21,6);
  end.rotation.set(.3,-.4,-.32);
  const bead = ball(root,orange,0,0,0,16);
  const people = [
    place(root,new T.Group(),151,106,5),
    place(root,new T.Group(),353,128,12),
    place(root,new T.Group(),548,99,4)
  ];
  const [review, focus, inbox] = people;
  const shadows = people.map((p,i) => {
    const width = [155,240,176][i];
    shade(root,p.position.x+15,34,-90,width*1.32,44,.13);
    return shade(root,p.position.x+4,38,-82,width,24,.21);
  });
  const faces = people.map(p=>place(p,new T.Group()));
  function eyes(i: number, space: number, y: number, z: number, w: number, h: number) {
    for (const dir of [-1,1]) {
      const x = dir*space/2;
      shade(faces[i],x+1,y-2,z,w*2,h*1.5,.42);
      box(faces[i],white,x,y,z+1,w,h,w,w/2);
    }
  }

  // Blue pebble with a little sprout.
  ball(review,blue,0,0,0,106,91,93);
  eyes(0,27,2,44,9.5,21);
  ball(review,'#242329',-6,51,0,10,27,10).rotation.z = .42;
  ball(review,blue,-16,59,2,24,12,12).rotation.z = -.48;
  ball(review,blue,4,62,-1,13,25,14).rotation.z = -.8;
  for (const side of [-1,1]) {
    ball(review,blue,side*21,-40,3,29,20,33);
    ball(review,blue,side*49,-12,10,19,27,23).rotation.z=side*.38;
  }

  // Terracotta soft cube with a two-piece padded headset.
  box(focus,orange,0,0,0,144,122,109,43);
  eyes(1,41,1,54,13.5,31);
  const band = new T.CatmullRomCurve3([[-77,1],[-74,45],[-52,72],[0,81],[52,72],[74,45],[77,1]]
    .map(([x,y])=>new T.Vector3(x,y,-3)));
  tube(focus,ink,band,7);
  for (const side of [-1,1]) {
    const pad = place(focus,new T.Group(),side*76,2,0);
    pad.rotation.z = side*.09;
    box(pad,'#17171b',0,0,0,24,65,60,12);
    box(pad,'#3e3d40',side*13,1,0,16,53,51,8);
    box(pad,ink,side*20,1,0,10,38,37,5);
    ball(focus,'#ff782c',side*34,-60,8,41,24,46).rotation.y = -.25;
    shade(focus,side*33,-53,28,52,17,.24);
  }

  // A fluted, rounded jelly. The lower edge has six soft scallops.
  const domeGeometry = new T.SphereGeometry(1,72,48);
  const vertices = domeGeometry.getAttribute('position');
  for (let i=0;i<vertices.count;i++) {
    const x=vertices.getX(i), y=vertices.getY(i), z=vertices.getZ(i);
    const sway=Math.cos(6*Math.atan2(z,x)) * Math.max(0,-y) * (1+y);
    const radius=(1-y*.2) * (1+sway*.25);
    vertices.setXYZ(i,x*56*radius,y<0 ? y*38-sway*15 : y*55,z*51*radius);
  }
  domeGeometry.computeVertexNormals();
  place(inbox,new T.Mesh(domeGeometry,clay(purple)));
  for (let i=-1;i<=1;i++) ball(inbox,purple,i*32,-29,16,38,33,43);
  eyes(2,29,6,48.8,10,22);

  // Floating die-cut icons.
  const check = place(root,new T.Group(),256,193,-30);
  box(check,'#efeeec',0,0,0,76,70,24,12);
  box(check,white,0,1,4,74,69,22,11);
  stroke(check,ink,[-16,2,16],[-4,-10,16],5);
  stroke(check,ink,[-4,-10,16],[18,13,16],5);
  shade(check,4,-8,-16,108,95,.29);
  const memo = place(root,new T.Group(),485,171,-34);
  box(memo,'#edebe8',0,0,-4,92,73,18,9);
  box(memo,white,0,0,0,91,73,17,8);
  for (let i=0;i<3;i++) {
    ball(memo,i===0 ? orange : ink,-26,15-i*15,9,7);
    box(memo,ink,i===2 ? 0 : 7,15-i*15,9,i===2 ? 28 : 42,5,4,2);
  }
  shade(memo,4,-9,-16,142,94,.3);
  const stars = [[89,165,12],[587,188,16],[610,205,7],[440,59,9]] as const;
  const glints = stars.map(([x,y,r],i)=>{
    const group=place(root,new T.Group(),x,y,35);
    const shape=new T.Shape();
    shape.moveTo(0,r);
    for (let j=0;j<4;j++) {
      const a=(j+1)*Math.PI/2;
      shape.quadraticCurveTo(0,0,Math.sin(a)*r,Math.cos(a)*r);
    }
    place(group,new T.Mesh(new T.ExtrudeGeometry(shape,{depth:2,bevelThickness:1,bevelSize:1,bevelSegments:3}),clay(i===2?ink:'#ffad18')));
    return group;
  });
  const dots = [[185,192,11,orange],[642,90,18,orange],[62,113,9,ink],[418,215,9,purple]] as const;
  dots.forEach(([x,y,r,c])=>ball(root,c,x,y,0,r));

  let sky: Sky | undefined;
  let umbrellas: T.Group[] = [];
  function makeUmbrellas() {
    const canopy = new T.SphereGeometry(1, 64, 16, 0, Math.PI * 2, 0, Math.PI / 2);
    const pos = canopy.getAttribute('position');
    for (let j = 0; j < pos.count; j++) {
      const angle = Math.atan2(pos.getZ(j), pos.getX(j));
      const dip = (1 + Math.cos(8 * angle)) * .095 * (1 - pos.getY(j)) ** 2;
      pos.setY(j, pos.getY(j) - dip);
    }
    canopy.computeVertexNormals();
    return people.map((person, i) => {
      const umbrella = place(root, new T.Group(), person.position.x, 0, -12);
      const radius = [62, 85, 66][i];
      const color = ['#ffba34', '#45baba', '#ff836e'][i];
      const roof = place(umbrella, new T.Mesh(canopy, clay(color)));
      roof.scale.set(radius, 32, radius);
      roof.rotation.x = .1;
      ball(umbrella, ink, 0, 33, 0, 7, 10, 7);
      stroke(umbrella, ink, [0, 0, 0], [0, -61, 0], 2.1);
      return umbrella;
    });
  }

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let active=-1, visible=true, request=0, last=-100, elapsed=0, jump=-10;
  let px=0, py=0, mx=0, my=0;
  const lift=[0,0,0];
  const baseline=people.map(p=>p.position.y);
  function pointer(e: PointerEvent) {
    const r=canvas.getBoundingClientRect();
    px=T.MathUtils.clamp((e.clientX-r.left)/r.width*2-1,-1,1);
    py=T.MathUtils.clamp((e.clientY-r.top)/r.height*2-1,-1,1);
  }
  function render(time: number) {
    const still=reduced.matches;
    const dt=still ? 0 : Math.min(.05,(time-last)/1000);
    elapsed+=dt;
    last=time;
    const t=still ? 0 : elapsed;
    mx+=(px-mx)*.095;
    my+=(py-my)*.095;
    const intro=still ? 1 : Math.min(1,t/1.05);
    cord.geometry.setDrawRange(0,Math.ceil(intro*240)*16*6);
    bead.position.copy(curve.getPointAt(((t*.102+.06)%1)*intro));
    const beat=still ? 0 : Math.max(0,1-(elapsed-jump)/.8);
    people.forEach((p,i)=>{
      const a=t*1.87+i*2.2;
      lift[i]+=((active===i?1:0)-lift[i])*.16;
      const u=still ? 1 : T.MathUtils.clamp((t-i*.085)/.67,0,1);
      const appear=1-Math.pow(1-u,3)*Math.cos(u*5.5);
      const hop=Math.abs(Math.sin(beat*Math.PI*1.8))*beat;
      // Layer each reaction over the normal entrance, pointer tracking and task celebration.
      const phase = t * 2.4 - i * .8;
      let bounce = 0, lean = 0, look = 0, tilt = 0, eyesOpen = 1;
      switch (sky) {
        case 'sun':
          bounce = 13 * Math.max(0, Math.sin(phase)) ** 3;
          lean = .1 * Math.sin(phase);
          break;
        case 'night':
          tilt = .09 * Math.cos(phase * .5);
          eyesOpen = active === i ? 1 : .15 + .85 * Math.max(0, Math.sin(phase * .45)) ** 2;
          break;
        case 'cloud':
          bounce = 7 * Math.sin(phase * .55);
          look = .19 * Math.sin(phase * .55);
          tilt = -.13;
          break;
        case 'rain':
        case 'storm': {
          const startle = sky === 'storm' ? Math.max(0, 1 - ((t + 4 - i * .07) % 4) * 1.7) : 0;
          lean = .09 * Math.sin(phase) + startle * .12 * Math.sin(t * 34);
          bounce = 4 * Math.cos(phase) + 14 * startle;
          eyesOpen = 1 - startle * .85;
          break;
        }
        case 'snow':
          tilt = -.18 + .08 * Math.sin(phase);
          lean = .15 * Math.cos(phase * .6);
          bounce = 7 * Math.abs(Math.sin(phase));
          break;
        case 'fog':
          look = .38 * Math.sin(phase * .7);
          eyesOpen = .76 + .24 * Math.sin(phase);
          break;
        case 'wind':
          lean = -.22 - .11 * Math.sin(phase * 1.5);
          look = -.16;
          break;
      }
      const dy=Math.sin(a)*4+lift[i]*12+hop*33+bounce;
      p.scale.setScalar(.76+.24*appear+lift[i]*.055);
      p.position.y=baseline[i]+dy+60*(1-appear);
      p.rotation.set(-.12+tilt+(still?0:my*.09), [.32,-.33,-.3][i]+look+(still?0:mx*.19),
        [.13,-.10,-.16][i]+.046*Math.sin(a)+hop*.15+lean);
      const umbrella = umbrellas[i];
      if (umbrella?.visible) {
        umbrella.position.y = Math.min(238, p.position.y + [82, 98, 67][i]);
        umbrella.rotation.z = [.1, -.06, -.12][i] + lean * .7;
      }
      const blink=(t+i*1.1)%4.7;
      faces[i].scale.y=blink>4.51 ? .1+.9*Math.abs((blink-4.605)/.095) : eyesOpen;
      shadows[i].material.opacity=.17-dy*.002;
    });
    check.rotation.set(.11,-.33+Math.sin(t*.9)*.12,.3+Math.cos(t)*.065);
    memo.rotation.set(.04,-.34+Math.sin(t)*.15,-.24+Math.sin(t)*.08);
    check.position.y=193+Math.sin(t*1.5)*5+beat*10;
    memo.position.y=177+Math.cos(t*1.6)*4;
    glints.forEach((g,i)=>{
      g.rotation.z=Math.sin(t+i)*.17;
      g.scale.setScalar(.91+.11*Math.sin(t*2+i)+beat*.5);
    });
    renderer.render(scene,camera);
  }
  function frame(now: number) {
    if (now-last>=1000/45) render(now);
    request=requestAnimationFrame(frame);
  }
  function resume() {
    cancelAnimationFrame(request);
    if (document.hidden || !visible) return;
    render(performance.now());
    if (!reduced.matches) request=requestAnimationFrame(frame);
  }
  function resize() {
    const w=Math.min(960,canvas.clientWidth);
    if (!w) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,2));
    renderer.setSize(w,Math.round(w*280/720),false);
    resume();
  }
  const resizeObserver=new ResizeObserver(resize);
  resizeObserver.observe(canvas);
  const intersection=new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;resume();});
  intersection.observe(canvas);
  document.addEventListener('visibilitychange',resume);
  reduced.addEventListener('change',resume);
  window.addEventListener('pointermove',pointer,{passive:true});
  resize();
  return {
    focus: i => { active=i; },
    celebrate: () => { jump=elapsed; },
    setSky(next) {
      sky = next;
      const wet = sky === 'rain' || sky === 'storm';
      if (wet && !umbrellas.length) umbrellas = makeUmbrellas();
      umbrellas.forEach(umbrella => { umbrella.visible = wet; });
      check.visible = memo.visible = !wet;
      resume();
    },
    dispose() {
      cancelAnimationFrame(request);
      resizeObserver.disconnect();
      intersection.disconnect();
      window.removeEventListener('pointermove',pointer);
      document.removeEventListener('visibilitychange',resume);
      reduced.removeEventListener('change',resume);
      const geometries=new Set<T.BufferGeometry>(), paints=new Set<T.Material>();
      scene.traverse(o=>{if(o instanceof T.Mesh){geometries.add(o.geometry);paints.add(o.material);}});
      geometries.forEach(g=>g.dispose());
      paints.forEach(m=>m.dispose());
      texture.dispose();
      renderer.dispose();
    }
  };
}
