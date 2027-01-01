import { Color, ShaderMaterial, Vector2 } from 'three';
import type { CatCoatSpec } from './catTypes.js';

// Paint in the model's own coordinates. The same masks wrap around the moving
// surfaces in profile and in the little portraits in the coat picker.
const patterns = {
  black: 0,
  orange: 1,
  tuxedo: 2,
  white: 3,
  gray: 1,
  ragdoll: 4,
  calico: 5,
  'golden-shaded': 6,
  'silver-shaded': 6,
  siamese: 7,
  abyssinian: 8,
  'black-tabby': 1
};

export function createCatPaint() {
  const uniforms = {
    fur: { value: new Color() },
    secondary: { value: new Color() },
    dark: { value: new Color() },
    iris: { value: new Color() },
    pupil: { value: new Color() },
    lid: { value: new Color() },
    pattern: { value: 0 },
    blink: { value: 0 },
    smile: { value: 0 },
    jaw: { value: 0 },
    look: { value: new Vector2() },
    blush: { value: 0 }
  };
  function material(part: 'HEAD' | 'BODY' | 'LEG' | 'PAW' | 'TAIL') {
    return new ShaderMaterial({
      uniforms,
      defines: { [part]: 1 },
      vertexShader: `
        #include <morphtarget_pars_vertex>
        varying vec3 p, n;
        varying float along;
        void main() {
          vec3 transformed = position;
          #include <morphtarget_vertex>
          p = position;
          n = normalMatrix * normal;
          along = uv.x;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.);
        }
      `,
      fragmentShader: catFragment
    });
  }
  let coatId = '';
  function setCoat(coat: CatCoatSpec) {
    if (coat.id === coatId) return;
    coatId = coat.id;
    uniforms.pattern.value = patterns[coat.id];
    // This unlit illustration shader works directly in display-space palette values.
    uniforms.fur.value.set(coat.fur).convertLinearToSRGB();
    uniforms.secondary.value.set(coat.furSecondary).convertLinearToSRGB();
    uniforms.dark.value.set(coat.furDark).convertLinearToSRGB();
    uniforms.iris.value.set(coat.eyeRing).convertLinearToSRGB();
    uniforms.pupil.value.set(coat.eyePupil).convertLinearToSRGB();
    uniforms.lid.value.set(coat.lid).convertLinearToSRGB();
  }
  return { uniforms, setCoat, material };
}

const catFragment = `
  varying vec3 p, n;
  varying float along;
  uniform vec3 fur, secondary, dark, iris, pupil, lid;
  uniform int pattern;
  uniform float blink, smile, jaw, blush;
  uniform vec2 look;

  float ink(float d) {
    float aa = max(0.001, fwidth(d) * 0.55);
    return 1. - smoothstep(-aa, aa, d);
  }
  float oval(vec2 q, vec2 radii) { return ink(length(q/radii) - 1.); }

  vec3 coatColor() {
    vec3 c = fur;
    #ifdef HEAD
      float x = abs(p.x), y = p.y;
      vec2 q = vec2(x, y);
      float face = smoothstep(0., 4., p.z);
      if (pattern == 1) {
        // Three tapered forehead strokes and a pair of curved cheek dashes.
        float m = oval(vec2(x, y-11.), vec2(1.12, 6.1));
        m += oval(vec2(x-4.-.24*(y-8.), y-10.7), vec2(1.08, 5.1));
        m += oval(vec2(x-15.8, y+3.3-.28*(x-15.)), vec2(4., .85));
        m += oval(vec2(x-16., y+6.-.20*(x-15.)), vec2(3.2, .72));
        c = mix(c, dark, min(m,1.) * face * .84);
      } else if (pattern == 2) {
        c = mix(c, vec3(1.,.975,.945), face * ink(x - (1.1 - y*.72) + .54*sin(y*.6)));
      } else if (pattern == 4) {
        float v = ink(2.4 - y - x*1.48 + .035*x*x);
        c = mix(c, mix(secondary, dark, smoothstep(0.,8.,x)), v);
      } else if (pattern == 5) {
        float spot = ink(3. - x - y*.72 + 1.25*sin(.4*p.x + .3*y));
        c = mix(c, p.x < 0. ? secondary : dark, spot);
      } else if (pattern == 6 || pattern == 8) {
        c = mix(c, pattern == 6 ? secondary : mix(fur, dark, .56),
                smoothstep(-5., 9., y + 4.*smoothstep(5.,14.,x)));
        c = mix(c, dark, .60*smoothstep(11.,19.,y));
        if (pattern == 8) c = mix(c, secondary, face * oval(q+vec2(0.,9.),vec2(8.,5.)));
      } else if (pattern == 7) {
        float mask = 1.-smoothstep(.73,1.26,length((q+vec2(0.,3.))/vec2(12.,10.)));
        c = mix(c, dark, max(face * mask, smoothstep(7.,15.,y)));
      }
      // Warm inner ears follow the sculpted tips, even during an ear flick.
      vec2 ear = vec2(x - 11.8 - .25*(y-14.), y-14.2);
      float inset = oval(ear, vec2(max(.15,2.9 - .27*ear.y),5.1));
      c = mix(c, vec3(.99,.545,.485), inset * smoothstep(.4,2.,p.z) * .47);
    #endif
    #ifdef BODY
      if (pattern == 1) {
        float s = p.y * 3.35 + .49*p.z + .23*p.z*p.z;
        float width = .31 - .32*smoothstep(-.86,.36,p.z);
        c = mix(c, dark, ink(abs(fract(s+.5)-.5)-width) * (1.-smoothstep(.14,.45,p.z)) * .74);
      }
      if (pattern == 2) c = mix(c, vec3(1.,.975,.945), ink(.75-p.z-.21*p.y));
      if (pattern == 4 || pattern == 7) c = mix(c, secondary, smoothstep(-.2,.92,-p.z)*.8);
      if (pattern == 5) {
        c = mix(c, secondary, ink(.46+p.z+.24*sin(5.*p.y)));
        c = mix(c, dark, ink(length(p.xy-vec2(.7,-.34))-.48));
      }
      if (pattern == 6 || pattern == 8)
        c = mix(c, pattern == 6 ? secondary : dark, smoothstep(-.6,.9,-p.z)*.76);
    #endif
    #ifdef LEG
      if (pattern == 1) c = mix(c, dark, .65*ink(abs(p.y-.16)-.12));
      if (pattern == 2) c = mix(c, secondary, ink(-p.y+.45));
      if (pattern == 7 || pattern == 4) c = mix(c, dark, smoothstep(-.15,.99,p.y));
    #endif
    #ifdef PAW
      if (pattern == 2) c = vec3(1., .975, .945);
      if (pattern == 7) c = dark;
    #endif
    #ifdef TAIL
      if (pattern == 1 || pattern == 5 || pattern == 6 || pattern == 8) {
        c = pattern == 5 || pattern == 6 ? secondary : fur;
        float band = ink(abs(fract(along*5.2)-.5)-.15);
        c = mix(c, dark, max(.74*band,ink(.88-along)));
      }
      if (pattern == 4 || pattern == 7) c = mix(secondary,dark,smoothstep(.04,.72,along));
    #endif
    return c;
  }

  vec3 expression(vec3 c) {
    // Longitude keeps the far eye correctly foreshortened as the head turns.
    vec2 q = vec2(atan(p.x*.833, p.z)*16.5, p.y);
    vec2 e = vec2(abs(q.x)-6.55, q.y+1.05);
    float front = smoothstep(0.,4.,p.z);
    vec3 original = c;
    float open = 1.-blink;
    float arc = (1. - pow(clamp(e.x/3.5,-1.,1.),2.)) * mix(-1.25,1.55,smile);
    float closed = ink(length(vec2(max(0.,abs(e.x)-3.15),e.y-arc))-.66);
    vec2 eye = vec2(e.x,e.y/max(.025,open));
    float outline = oval(eye,vec2(4.12,4.36));
    vec2 offset = vec2(look.x * sign(q.x), look.y);
    vec2 center = eye-offset;
    vec3 ring = mix(iris*.91, min(vec3(1.),iris*1.14+.04),smoothstep(-2.,3.,-eye.y));
    vec3 lens = mix(ring,pupil*.66,oval(center,vec2(2.76,3.1)));
    lens = mix(lens,vec3(1.),.96 * oval(center+vec2(1.*sign(q.x),-1.52),vec2(.87)));
    lens = mix(lens,ring,.85 * oval(center-vec2(1.45*sign(q.x),-1.3),vec2(.4)));
    c = mix(c,lens,outline*smoothstep(.03,.30,open));
    c = mix(c,lid,closed*(1.-smoothstep(.08,.40,open)));
    float x = abs(q.x);
    float chin = oval(vec2(x-1.62,q.y+5.97),vec2(2.97,2.25));
    c = mix(c, vec3(1.,.96,.87), chin * .098);
    float nose = oval(vec2(x,q.y+4.75),vec2(max(.18,1.26+.69*(q.y+4.75)),.82));
    float mouth = oval(vec2(x,q.y+6.7),vec2(1.92,max(.01,jaw*2.35)));
    c = mix(c,vec3(.235,.075,.103),mouth*min(1.,jaw*6.));
    c = mix(c,vec3(1.,.49,.54),mouth*smoothstep(-.35,.35,-q.y-6.9));
    float lip = abs(length(vec2(x-1.28,q.y+5.21))-1.30);
    float grin = ink(lip-.23) * smoothstep(0.,.55,-q.y-5.3);
    vec3 mouthInk = mix(vec3(.90,.74,.65),vec3(.26,.11,.12),smoothstep(.2,.65,c.r));
    c = mix(c, mouthInk, grin * .77 * (1.-smoothstep(0.,.2,jaw)));
    c = mix(c,vec3(.97,.55,.52),nose);
    float cheek = oval(vec2(x-10.2,q.y+5.7),vec2(2.45,.99));
    c = mix(c,vec3(1.,.53,.47),cheek*blush*.86);
    return mix(original,c,front);
  }
  void main() {
    vec3 normal = normalize(n);
    vec3 base = coatColor();
    float key = dot(normal, normalize(vec3(-.58,.82,.78)));
    float edge = pow(1.-max(normal.z,0.),2.8);
    float top = smoothstep(-.1,.98,key);
    vec3 c = base * mix(vec3(.70,.68,.74),vec3(1.035,1.025,1.),smoothstep(-.75,.8,key));
    c += vec3(.068,.071,.088)*top*top + vec3(.13,.125,.155)*edge*(.5+.5*normal.y);
    #ifdef BODY
      c *= .83 + .17*(1.-smoothstep(-.05,.9,p.y));
    #endif
    #ifdef HEAD
      c = expression(c);
    #endif
    gl_FragColor = vec4(c,1.);
  }
`;
