import type { JarvisGesture } from './jarvisGesture.js';
import type { VoiceView } from '../voice/voiceSession.js';
import * as THREE from 'three';

export type JarvisPhase = 'idle' | 'composing' | 'thinking' | 'tools' | 'answering';
export type FieldInput = {
  voice?: VoiceView | null;
  phase: JarvisPhase;
  active: number;
  pulse: number;
  sources: number;
  lens: number;
};

// All the filaments share one continuous surface. The satellite mesh and glints
// use the same coordinates, so they stay attached while the surface undulates.
const uniformsGL = `
  uniform float time, life, intensity, dpr, intro, ripple, branch, sourceCount;
  uniform vec2 screenSize, gaze;
  uniform float radius, hover, charge, shock, strength, lens, speed, zoom;
  uniform vec2 touch, spin, origin;
  uniform vec3 accent;
  uniform vec4 voice; // listening, thinking, speaking, level
  uniform float harmonics;
  uniform vec2 trail[14];
  varying vec4 tint;
  mat2 rotation(float radians) {
    float c=cos(radians), s=sin(radians);
    return mat2(c,s,-s,c);
  }
  // Apply the same force to vertices shared by lines and particles. Drag rotates
  // the model in 3D, while the field distorts only points near the fingertip.
  vec3 orient(vec3 p) {
    p.xz=rotation(-spin.x)*p.xz;
    p.yz=rotation(-spin.y)*p.yz;
    return p;
  }
  float waveAt(vec2 point) {
    float range=length(point-origin)/radius;
    float wavefront=range-3.18*shock;
    return strength*exp(-32.*wavefront*wavefront-2.45*shock);
  }
  vec2 warp(vec2 point,float weight) {
    vec2 delta=(point-touch)/radius;
    float near=exp(-dot(delta,delta)*5.2)*hover;
    vec2 normal=delta/max(.025,length(delta));
    vec2 tangent=vec2(-normal.y,normal.x);
    vec2 push=(.22*normal+.07*tangent)*near*(1.-charge);
    float magnet=charge*exp(-.84*dot(delta,delta));
    vec2 pull=(-.90*delta+.24*tangent*length(delta))*magnet;
    vec2 shockdir=(point-origin)/max(1.,distance(point,origin));
    return point+radius*weight*(push+pull+.4*shockdir*waveAt(point));
  }
  vec2 openIris(vec3 p,vec2 projection,float index) {
    float a=atan(p.y,p.x)+.61*p.z+.16*life;
    float distanceToRim=.87+.067*sin(a*3.+life*.87+p.z*2.)+.052*p.z+.1*index;
    return mix(projection,vec2(cos(a),sin(a))*distanceToRim*radius,lens);
  }
  vec3 spectrum(vec2 p) {
    float d = dot(p,vec2(.69,.70))+.09*sin(p.y*4.+life*.38)-.08*cos(p.x*4.-life*.41);
    vec3 ember=mix(vec3(1.,.17,.053),vec3(1.,.55,.21),smoothstep(-.91,-.48,d));
    vec3 dusk=mix(vec3(1.,.32,.62),vec3(.40,.21,1.),smoothstep(-.23,.17,d));
    vec3 c=mix(ember,dusk,smoothstep(-.49,-.12,d));
    c=mix(c,mix(vec3(.11,.41,1.),vec3(.07,.92,1.),smoothstep(.24,.84,d)),smoothstep(.09,.52,d));
    c=mix(c,mix(vec3(.09,.30,1.),vec3(.16,1.,.86),smoothstep(-.95,.82,d)),voice.x*.91);
    c=mix(c,mix(vec3(.32,.15,1.),vec3(.98,.56,1.),smoothstep(-.79,.85,d)),voice.y*.93);
    c=mix(c,mix(vec3(1.,.18,.09),vec3(1.,.81,.36),smoothstep(-.84,.86,d)),voice.z*.88);
    return mix(c,accent,lens*.76);
  }
`;

// Intersect a view ray with the front and back of a glass shell. A warped
// coordinate on each hemisphere describes folded sheets of coloured light.
const glassVertex = `
  uniform vec2 screenSize,gaze;
  uniform float radius;
  varying vec2 ray;
  void main(){
    ray=position.xy*1.48;
    gl_Position=vec4((ray+gaze*.044)*radius*2./screenSize,0.,1.);
  }
`;
const glassFragment =
  uniformsGL +
  `
  varying vec2 ray;
  vec3 silk(vec3 p,float t,float side) {
    p.xy=rotation(.39+.22*sin(t*.48)+.1*side-.24*gaze.x)*p.xy;
    p.yz=rotation(.16*sin(t+p.x*1.9)+.2*gaze.y)*p.yz;
    float bend=p.y+.27*sin(2.9*p.x+1.68*p.z+t*.68)
              +.12*sin(4.*p.x-2.3*p.z-t*.74)+.11*p.z;
    float panel=bend+.12*sin(bend*6.1+p.x*2.4-t);
    float rise=.13+.14*cos(p.x*3.1+t*.79);
    float flute=panel-rise+.034*sin(p.z*9.+p.x*4.+t);
    float f=abs(flute);
    float s=abs(bend+.24+.22*cos(p.x*3.9-1.8*p.z-t*.66));
    float wide=exp(-f*5.6)*.39+exp(-s*9.)*.16;
    float hot=exp(-f*63.)*.50+exp(-s*95.)*.28;
    float ridge=.5+.5*sin(flute*100.+p.z*5.+t*.91);
    float fold=.65+.35*cos(.83*t+p.x*3.3+p.z*1.4);
    vec3 c=spectrum(vec2(p.x*.84,p.y*.62+flute*.68));
    vec3 pearl=mix(c,vec3(.91,.95,1.),.46);
    return c*wide*(.7+.3*ridge)*fold+pearl*hot*(.43+.57*fold);
  }
  void main(){
    vec2 q=ray;
    float t=life*.61;
    vec2 nearFinger=q-touch/radius;
    q-=hover*.082*nearFinger*exp(-dot(nearFinger,nearFinger)*4.);
    q+=charge*.40*nearFinger*exp(-dot(nearFinger,nearFinger));
    float a=atan(q.y,q.x);
    float dist=length(q);
    float breath=.934+.017*sin(time*1.38)+.013*sin(a*3.+t)+.007*sin(5.*a-t);
    breath+=voice.w*(.088+.039*sin(6.*a+time*6.)+.017*sin(a*11.-time*9.));
    breath+=.03*ripple-.087*voice.y+.017*voice.z*sin(time*5.7);
    float rim=dist-breath;
    vec3 colour=spectrum(q);
    float sheen=.58+.34*cos(a*3.-t*1.25)+.08*sin(7.*a+t*2.);
    float border=exp(-abs(rim)*125.)*.83+exp(-abs(rim)*19.)*.245;
    vec3 light=mix(colour,vec3(1.),.15)*border*(.45+sheen);
    // A moving highlight catches the edge nearest the cursor.
    float beam=exp(-dot(nearFinger,nearFinger)*3.8)*hover;
    light+=mix(colour,vec3(1.),.35)*beam*(.16+border*.72+speed*.14);
    light+=colour*.12*exp(-abs(rim)*6.)*(.65+sheen);
    if(rim<0.){
      vec2 xy=q/breath;
      float z=sqrt(max(0.,1.-dot(xy,xy)));
      vec3 front=vec3(xy,z);
      vec3 back=vec3(xy,-z);
      front=orient(front);back=orient(back);
      float vert=.68+.2*sin(t*.58);
      front.xz=rotation(t*.19)*front.xz;
      back.xy=rotation(-1.24+.17*cos(t*.6))*back.xy;
      vec3 sheets=silk(front,t,1.)+silk(back,t*.83,-1.)*vert;
      light+=sheets*smoothstep(0.,.22,z);
      light+=colour*.16*pow(1.-z,1.23);
      light+=vec3(.035,.045,.13)*(.34+z);
      float glint=length(xy-vec2(.36,.75));
      light+=vec3(.52,.88,1.)*(.29*exp(-glint*6.8)+.65*exp(-glint*36.));
    }
    float pulse=voice.z*exp(-abs(rim-.34*fract(time*.74))*74.)*(1.-fract(time*.74));
    light+=colour*pulse*(.34+voice.w);
    light*=1.-.39*charge;
    gl_FragColor=vec4(light,(1.-lens)*smoothstep(.04,.85,intro)*(.91+.4*voice.w));
  }
`;

// Fine, phase-offset threads translate speech into a continuous waveform through
// the equator. During inference they close into a pair of precessing orbits.
const soundVertex =
  uniformsGL +
  `
  attribute vec3 detail;
  void main(){
    float x=position.x;
    float u=position.y;
    float wave=voice.x+voice.z;
    float m=exp(-.36*x*x);
    float size=.085+voice.w*.38;
    float a=x*4.2-time*3.4+u*.75;
    float h=(.59*sin(a)+.27*sin(1.7*a-u*2.)+.14*sin(2.45*a+u*2.))*m;
    h+=.13*harmonics*sin(x*14.+time*6.)*m;
    float y=h*size+u*(.035+.085*m+.083*voice.w)*sin(x*2.7+life*.71);
    vec2 p=vec2(x,y);
    float dist=abs(x);
    float vanish=1.-smoothstep(1.35,3.66,dist);
    float beam=(.085+.13*voice.w)*vanish*(.45+.55*(1.-abs(u)));
    if(voice.y>.001){
      float angle=x*.86+time*1.7;
      float r=1.08+u*.115+.06*sin(3.*angle-time*2.);
      vec2 arc=rotation(time*.64+u*.41)*vec2(cos(angle),sin(angle)*.62)*r;
      p=mix(p,arc,voice.y);
      beam=mix(beam,(.028+.17*pow(.5+.5*cos(angle*2.-time*5.+u*2.),4.)),voice.y);
    }
    vec3 c=mix(spectrum(p),vec3(.94,.99,1.),.27);
    gl_Position=vec4(warp(p*radius,.49)*2./screenSize,0.,1.);
    tint=vec4(c,beam*(wave+voice.y)*intro);
  }
`;

const coreVertex =
  uniformsGL +
  `
  attribute vec3 detail;
  void main() {
    float a=position.x, b=position.y, layer=position.z;
    float t=life*.44;
    float seed=detail.x;

    float outer=step(1.5,layer);
    a+=t*(.44+outer*.14)+voice.y*.64*sin(t*2.25+2.*b);
    b+=.18*sin(a*2.+t*1.3+b*3.)*cos(b)+.095*sin(a*3.+b*4.-t*1.6)*cos(b);
    vec3 p=vec3(cos(b)*cos(a),sin(b),cos(b)*sin(a));
    p.xz=rotation(.65*p.y+.32*sin(t+2.45*p.y))*p.xz;
    p.yz=rotation(.32*sin(t*.66+1.)+gaze.y*.45)*p.yz;
    float wave=.5*sin(3.5*p.x+2.5*p.y+t*1.9)+.31*cos(p.y*4.+p.z*3.-t)+.19*sin(5.*p.z-3.*p.x+t*1.8);
    float fold=sin(4.1*p.y-2.2*p.x+1.9*p.z+t*1.4+wave*1.5);
    float edge=sin(7.5*p.y+3.*p.z-2.*p.x+wave*1.7-t);
    float r=.937+.029*wave+.014*fold+.008*edge;
    r+=voice.w*(.10+.064*sin(a*7.+time*4.+p.y*5.)+.03*harmonics*cos(b*15.-time*11.));
    r+=voice.y*(-.085+.074*fold)+voice.z*.031*cos(b*6.+time*7.);
    r+=detail.z;
    r+=.022*sin(time*1.4)+ripple*.066*cos(4.*p.y+time*6.);
    p*=r;
    p.xy=rotation(.37+.14*sin(t*.73)-.12*gaze.x)*p.xy;
    p.xz=rotation(.24+gaze.x*.54)*p.xz;
    p=orient(p);
    float nearSide=smoothstep(-.93,.88,p.z);
    float incoming=(1.-intro);
    p.xy*=1.+incoming*(.92+seed*.82);
    p.xy=rotation(incoming*(1.75+.68*seed))*p.xy;
    vec2 offset=p.xy*radius*(1.+p.z*.075);
    offset=openIris(p,offset,detail.z*4.);
    float hand=hover*exp(-6.*pow(length(offset-touch)/radius,2.));
    float flare=waveAt(offset);
    offset=warp(offset,1.-lens*.86);
    gl_Position=vec4(2.*(offset+gaze*radius*.044)/screenSize,0.,1.);
    vec3 color=spectrum(p.xy);
    float current=pow(.5+.5*cos(6.*p.x-4.*p.y+wave*2.-life*1.72),4.);
    float brightness=.32+.58*nearSide+.40*current+.14*intensity;
    float edgeLight=pow(1.-min(abs(p.z),1.),2.);
    brightness+=edgeLight*.55;
    color=mix(color,vec3(1.,.91,.84),.16*current+.18*edgeLight+max(0.,seed-.95)*6.);
    float power=detail.y*brightness*(1.15+.9*hand+flare*2.5+.35*charge);
    color=mix(color,vec3(1.),min(.65,hand*.48+flare*.55));
    power*=mix(layer>1.5?.88:.43,.71,lens)*(1.+voice.w*.88);
    if(layer<1.5)power*=.53+.44*edgeLight+.27*current;
    #ifdef DOTS
      float size=1.15+1.25*seed*seed+.45*nearSide;
      if(layer>1.5) size=seed> .88 ? 18.+seed*5. : 3.+2.*seed;
      if(layer>2.5) size=1.+seed*2.;
      gl_PointSize=max(1.,size*dpr*clamp(radius/180.,.59,1.25));
    #endif
    tint=vec4(color,power*smoothstep(0.,.72,intro));
  }
`;

// Narrow ribbons weave across the nucleus. Each bundle is a family of closed
// curves, so a signal can circulate continuously without a visible seam.
const ribbonVertex =
  uniformsGL +
  `
  attribute vec3 detail;
  void main() {
    float a=position.x;
    float u=position.y;
    float i=position.z;
    float seed=detail.x;
    float t=.52*life;
    float w=u*.24;
    vec3 p=vec3(cos(a),0.,sin(a));
    float phi=.36*sin(a*2.+t*.65+i*1.85)+.21*cos(a*3.-t*.62+i*1.15)
      +w*(.94+.68*cos(a*2.+t*1.7+i))+.12*sin(t*1.1+1.7*i);
    p.xz*=cos(phi);
    p.y=sin(phi);
    p.yz=rotation(.31*sin(.85*t+i)+.28*gaze.y+.23*(i-1.))*p.yz;
    p.xy=rotation(.54-.71*i+.19*sin(.39*t+i)+gaze.x*.11)*p.xy;
    p.xz=rotation(.32*cos(1.8*i-t*.48)+gaze.x*.39)*p.xz;
    float r=.888+.045*sin(3.*a-t+i*1.5)+.036*sin(5.*a+u*.6+t)+w*.13
      +.022*sin(time*1.4)+ripple*.05+detail.z;
    r+=voice.w*(.10+.095*sin(6.*a+t*6.+i))-.11*voice.y;
    p*=r;
    float incoming=1.-intro;
    p.xy=rotation(incoming*(2.+seed*.6))*p.xy*(1.+incoming*1.25);
    p=orient(p);
    float facing=smoothstep(-.9,.87,p.z);
    vec2 offset=p.xy*radius*(1.+p.z*.094)+gaze*radius*.044;
    offset=openIris(p,offset,u*.76);
    float hit=waveAt(offset)+hover*exp(-6.*pow(length(offset-touch)/radius,2.));
    offset=warp(offset,.98-lens*.83);
    gl_Position=vec4(2.*offset/screenSize,0.,1.);
    float along=.5+.5*cos(a*3.+life*2.+i*1.8+.54*u);
    float filaments=.19+.56*pow(.5+.5*cos(u*10.+i*2.4+t),3.)+.46*pow(along,6.);
    float intensityBand=filaments*(.39+.88*facing+.19*intensity)*(.95-.51*u*u);
    vec3 rgb=spectrum(p.xy);
    rgb=mix(rgb,vec3(1.,.9,.85),.16+.25*pow(along,5.));
    #ifdef DOTS
      gl_PointSize=max(1.,(1.5+1.75*seed*seed)*dpr*clamp(radius/180.,.56,1.3));
    #endif
    tint=vec4(rgb,detail.y*intensityBand*smoothstep(0.,.77,intro)*(.60+hit*1.6+voice.w*.6-lens*.08));
  }
`;

// Project a family of elliptical orbits. Negative depth slips behind the glass,
// while the foreground filaments pass across the lower hemisphere.
const diskVertex =
  uniformsGL +
  `
  attribute vec3 detail;
  void main() {
    float band=position.y;
    float a=position.x+life*(.19-.07*band)+spin.x*.47;
    float tilt=.17+.045*sin(life*.29)+.105*gaze.x+.09*sin(spin.y);
    float inclination=.225+.065*gaze.y+.085*sin(spin.y*.91+life*.19);
    float edge=2.13+band*.36+.058*sin(3.*a+life*.41+band*3.);
    float spread=screenSize.x <= 650. ? .46 : .355;
    float scale=min(1.,screenSize.x*spread/(radius*2.55));
    float wake=strength*exp(-shock*3.6)*sin(shock*9.);
    edge*=1.-.22*charge+.17*wake;
    float depth=-sin(a);
    float thickness=position.z*(.016+.027*abs(band)+.033*speed);
    vec2 p=vec2(edge*cos(a)*scale,edge*sin(a)*inclination+thickness);
    p.y+=.045*sin(2.*a+.5*life+band*3.)+.018*cos(5.*a-life+band);
    p=rotation(tilt)*p;
    float front=smoothstep(-.28,.25,depth);
    float clear=smoothstep(.875,1.01,length(p));
    float visible=mix(clear,1.,front)*(1.-lens*(1.-clear));
    float sweep=pow(.5+.5*cos(2.*a-1.42*life+band*1.7),6.);
    float filament=.52+.48*cos(19.*band+2.2*sin(4.*band));
    float glow=exp(-abs(band)*3.5)+.28*filament+.11;
    float power=detail.y*glow*(.61+.93*sweep+.34*front+.42*speed);
    power*=clamp(radius/211.,.52,1.2)*mix(.74,1.,scale);
    vec3 c=spectrum(vec2(.58*p.x,.27*p.y+.14*sin(a*3.)));
    c=mix(c,vec3(1.,.94,.89),.21+.36*sweep+.16*filament);
    #ifdef DOTS
      gl_PointSize=dpr*detail.z*(1.+.45*sweep);
      if(detail.x>.998) {
        gl_PointSize=dpr*(12.+16.*sweep);
        power*=.23+.28*sweep;
      }
    #endif
    p*=radius*(1.+.45*(1.-intro));
    tint=vec4(c,power*visible*intro*(1.+1.3*waveAt(p)));
    gl_Position=vec4(2.*warp(p,.54)/screenSize,0.,1.);
  }
`;

// Fine oblique orbit lines and their moving beads make the direction of a
// rotation readable even when the core is seen head-on.
const orbitVertex =
  uniformsGL +
  `
  attribute vec3 detail;
  void main() {
    float i=position.y;
    float a=position.x+.14*life;
    #ifdef DOTS
      a+=life*(.30+i*.08)+spin.x;
    #endif
    float angle=mix(-.30,.30,i)+.095*cos(life*.29+i)+.115*sin(spin.y)+voice.y*.87*sin(time*1.3+i);
    float aspect=min(1.62+.16*i,screenSize.x/radius*.455);
    vec2 p=rotation(angle)*vec2(aspect*cos(a),(.48+.12*i)*sin(a));
    p*=radius*(.90+.10*intro+charge*.12);
    float f=pow(.5+.5*sin(2.*a+life*.45+i*2.),3.);
    float clear=smoothstep(.74,1.15,length(p)/radius);
    float opacity=(.12+.54*f)*intro*detail.y*mix(.16,1.,clear);
    vec3 rgb=spectrum(p/radius);
    #ifdef DOTS
      gl_PointSize=max(1.,dpr*detail.z);
      opacity=detail.y*intro*(.51+f*.73);
      rgb=mix(rgb,vec3(1.),.26);
    #endif
    tint=vec4(rgb,opacity*(1.4+waveAt(p)+voice.w*1.6+voice.y));
    gl_Position=vec4(2.*warp(p,.46)/screenSize,0.,1.);
  }
`;

// Each spark follows a short history of the pointer. On release the same
// particles peel away along a travelling shock wave.
const sparkVertex =
  uniformsGL +
  `
  attribute vec3 detail;
  void main(){
    float seed=position.x;
    float a=position.y+time*(.6+position.z*1.4);
    float path=seed*12.99;
    int i=int(path);
    vec2 center=mix(trail[i],trail[i+1],fract(path));
    vec2 axis=vec2(cos(a),sin(a));
    vec2 skew=vec2(-axis.y,axis.x);
    float dist=(.022+.18*position.z+.10*seed)*radius;
    vec2 p=center+axis*dist*(1.-charge*.66)+skew*radius*.1*sin(time*2.+a*2.)*seed;
    float weight=hover*(1.-seed*.9)*(.14+.71*charge+.86*speed);
    if(detail.x>.76){
      float curl=sin(seed*9.-time*3.+detail.z*2.);
      p=center+axis*radius*(.013+.12*seed)*(.45+.55*curl);
      weight*=1.65;
    }
    if(detail.x<.45) {
      p=origin+axis*radius*(shock*2.68+.17*position.z+.045*sin(9.*a+life))*mix(.93,1.12,seed);
      weight=exp(-shock*2.9)*strength*(1.-smoothstep(.78,1.1,shock));
    }
    gl_Position=vec4(2.*p/screenSize,0.,1.);
    vec3 rgb=mix(spectrum(p/radius),vec3(1.,.92,.8),detail.y*.55);
    gl_PointSize=max(1.,(detail.z>.94?17.:2.+detail.z*4.)*dpr);
    tint=vec4(rgb,weight*(.37+.82*detail.y)*(1.-lens*.88));
  }
`;

const lineFragment = `
  varying vec4 tint;
  void main() { gl_FragColor=tint; }
`;

const dotFragment = `
  varying vec4 tint;
  void main() {
    vec2 uv=gl_PointCoord-.5;
    float r=dot(uv,uv);
    if(r>.25) discard;
    float light=.78*exp(-r*21.)+.22*exp(-r*8.);
    gl_FragColor=vec4(tint.rgb,tint.a*light);
  }
`;

const starFragment = `
  varying vec4 tint;
  void main() {
    vec2 uv=gl_PointCoord-.5;
    float r=dot(uv,uv);
    if(r>.25) discard;
    float hot=exp(-r*320.);
    gl_FragColor=vec4(tint.rgb+.44*hot,tint.a*(hot+.29*exp(-r*39.)+.065*exp(-r*10.)));
  }
`;

const skyVertex =
  uniformsGL +
  `
  attribute vec3 detail;
  attribute vec3 hue;
  void main() {
    float group=position.z;
    float chosen=step(abs(branch-group),.3)*step(-.1,group);
    float seed=detail.x;
    vec2 base=position.xy;
    float k=length(base)/radius;
    vec2 p=base+(vec2(sin(life*.26+base.y*.016),cos(life*.19+base.x*.012))*3.+gaze*7.)*min(1.,k);
    p*=1.+(1.-intro)*.23;
    float wave=.5+.5*cos(k*6.+life*1.8+group*2.);
    float pointerLight=hover*exp(-5.*pow(distance(p,touch)/radius,2.));
    float ambient=mix(.56,.24,lens);
    float energy=ambient+chosen*2.06+intensity*.38+sourceCount*.035+pointerLight*3.8+waveAt(p)*4.;
    p=warp(p,.73);
    float voiceMix=voice.x+voice.y+voice.z;
    vec3 dye=mix(hue,spectrum(base/radius),.74*voiceMix);
    tint=vec4(dye,detail.y*energy*(.77+.23*wave)*intro*(1.-.42*voiceMix));
    #ifdef TRAIL
      float v=detail.z;
      p*=mix(1.,zoom,v*v);
      float flowing=fract(life*.25-v+group*.37);
      float crest=pow(1.-flowing,17.);
      tint.a*=.86+4.24*crest+.54*chosen;
      tint.rgb+=vec3(.2,.14,.1)*crest;
      p.y+=sin(v*3.14159)*sin(v*5.+life*.5+group)*10.;
    #endif
    #ifdef DOTS
      #ifdef TRAIL
        float comet=pow(1.-flowing,76.);
        gl_PointSize=dpr*(4.+comet*23.);
        tint.a*=comet*(.7+.4*chosen);
      #else
        gl_PointSize=max(1.,detail.z*dpr*(1.+chosen*.26));
        tint.a*=.79+.32*sin(seed*27.+time*1.55);
      #endif
    #endif
    gl_Position=vec4(2.*p/screenSize,0.,1.);
  }
`;

function seededRandom() {
  let seed = 507621;
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 4294967296;
  };
}

type Vertex = [number, number, number, number, number, number];
type Color = [number, number, number];
const tau = Math.PI * 2;

export function createJarvisField(
  canvas: HTMLCanvasElement,
  read: () => FieldInput,
  gesture: JarvisGesture
) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'low-power'
  });
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  const stage = canvas.parentElement!;
  const uniforms = {
    time: { value: 0 },
    life: { value: 0 },
    intensity: { value: 0 },
    voice: { value: new THREE.Vector4() },
    harmonics: { value: 0 },
    intro: { value: 0 },
    dpr: { value: 1 },
    screenSize: { value: new THREE.Vector2() },
    radius: { value: 1 },
    gaze: { value: new THREE.Vector2() },
    ripple: { value: 0 },
    branch: { value: -2 },
    sourceCount: { value: 0 },
    touch: { value: new THREE.Vector2() },
    spin: { value: new THREE.Vector2() },
    origin: { value: new THREE.Vector2() },
    hover: { value: 0 },
    charge: { value: 0 },
    speed: { value: 0 },
    zoom: { value: 1 },
    trail: { value: Array.from({ length: 14 }, () => new THREE.Vector2()) },
    shock: { value: 2 },
    strength: { value: 0 },
    lens: { value: 0 },
    accent: { value: new THREE.Vector3(1, 0.52, 0.25) }
  };
  function addLayer(vertexShader: string, fragmentShader: string, trail = false) {
    const dots = fragmentShader !== lineFragment;
    const material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader,
      fragmentShader,
      defines: { ...(dots ? { DOTS: 1 } : {}), ...(trail ? { TRAIL: 1 } : {}) },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false
    });
    const geometry = new THREE.BufferGeometry();
    const layer = dots
      ? new THREE.Points(geometry, material)
      : new THREE.LineSegments(geometry, material);
    layer.frustumCulled = false;
    scene.add(layer);
    return layer;
  }
  type Layer = ReturnType<typeof addLayer>;
  function setData(layer: Layer, data: number[], colored = false) {
    // Swap complete buffers on resize. Disposing the old geometry releases its GPU attributes.
    const geometry = new THREE.BufferGeometry();
    const buffer = new THREE.InterleavedBuffer(new Float32Array(data), colored ? 9 : 6);
    geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0));
    geometry.setAttribute('detail', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
    if (colored) geometry.setAttribute('hue', new THREE.InterleavedBufferAttribute(buffer, 3, 6));
    layer.geometry.dispose();
    layer.geometry = geometry;
  }

  const glass = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({
      uniforms,
      vertexShader: glassVertex,
      fragmentShader: glassFragment,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: false
    })
  );
  glass.frustumCulled = false;
  scene.add(glass);
  const voiceLines: number[] = [];
  for (let band = -13; band <= 13; band++) {
    for (let n = -240; n < 240; n++) {
      voiceLines.push(n / 65, band / 13, 0, 0, 0, 0, (n + 1) / 65, band / 13, 0, 0, 0, 0);
    }
  }
  const acoustics = addLayer(soundVertex, lineFragment);
  setData(acoustics, voiceLines);

  const random = seededRandom();
  const surface: number[] = [],
    threads: number[] = [],
    mesh: number[] = [],
    stars: number[] = [];
  // A family of slowly twisting latitude bands, with airy wisps between folds.
  const mobile = window.innerWidth < 700;
  const samples = mobile ? 245 : 395;
  for (let i = 0; i < 114; i++) {
    const b = Math.asin((i + 0.5) / 57 - 1);
    const band = 0.5 + 0.5 * Math.sin(b * 13.7 + Math.cos(6 * b) * 1.25);
    const weight = 0.031 + 0.067 * band ** 3;
    let previous: Vertex | undefined;
    for (let j = 0; j <= samples; j++) {
      const a = (tau * j) / samples;
      const v: Vertex = [a, b, 1, 0.4, weight, 0.008 * Math.sin(b * 12)];
      if (previous) threads.push(...previous, ...v);
      previous = v;
      const s = random();
      surface.push(
        a + random() * 0.012,
        b + (random() - 0.5) * 0.024,
        0,
        s,
        (0.12 + 0.48 * s ** 3) * (0.32 + band),
        0.018 * (random() - 0.5)
      );
    }
  }
  for (let i = 0; i < (mobile ? 6700 : 14700); i++) {
    const s = random();
    surface.push(
      tau * random(),
      Math.asin(2 * random() - 1),
      0,
      s,
      0.07 + 0.36 * s ** 3,
      (random() - 0.68) * 0.23
    );
  }
  // Connect nearby points on a second, slightly larger spherical shell.
  const shell: Array<{ v: Vertex; point: THREE.Vector3 }> = [];
  for (let i = 0; i < 410; i++) {
    const a = tau * random(),
      b = Math.asin(2 * random() - 1);
    const v: Vertex = [a, b, 2, random(), 0.5 + random() * 0.83, 0.06 + random() * 0.16];
    const point = new THREE.Vector3(Math.cos(a) * Math.cos(b), Math.sin(b), Math.sin(a) * Math.cos(b));
    stars.push(...v);
    for (const other of shell) {
      const d = point.distanceTo(other.point);
      if (d > 0.225) continue;
      const opacity = 0.025 + 0.18 * (1 - d / 0.225);
      mesh.push(...v.slice(0, 4), opacity, v[5], ...other.v.slice(0, 4), opacity, other.v[5]);
    }
    shell.push({ v, point });
  }
  for (let i = 0; i < 1900; i++) {
    const s = random();
    surface.push(
      random() * tau,
      Math.asin(2 * random() - 1),
      3,
      s,
      0.22 + 0.56 * s ** 3,
      0.07 + random() ** 3 * 0.46
    );
  }
  setData(addLayer(coreVertex, lineFragment), threads);
  setData(addLayer(coreVertex, dotFragment), surface);
  setData(addLayer(coreVertex, lineFragment), mesh);
  setData(addLayer(coreVertex, starFragment), stars);

  const ribbons: number[] = [],
    grains: number[] = [];
  for (let i = 0; i < 3; i++) {
    const steps = mobile ? 190 : 255;
    for (let k = 0; k < 52; k++) {
      const u = (k - 25.5) / 26;
      const strength = 0.34 + 0.24 * random() ** 3;
      let last: Vertex | undefined;
      for (let j = 0; j <= steps; j++) {
        const a = (j * tau) / steps;
        const v: Vertex = [a, u, i, 0.4, strength, 0];
        if (last) ribbons.push(...last, ...v);
        last = v;
        if (random() > 0.43)
          grains.push(
            a + random() * 0.016,
            u,
            i,
            random(),
            0.43 + 0.89 * random(),
            (random() - 0.5) * 0.038
          );
      }
    }
  }
  setData(addLayer(ribbonVertex, lineFragment), ribbons);
  setData(addLayer(ribbonVertex, dotFragment), grains);

  const diskLines: number[] = [], diskDust: number[] = [];
  const lanes = mobile ? 22 : 38;
  const steps = mobile ? 136 : 232;
  for (let i = 0; i < lanes; i++) {
    const band = (2 * i) / (lanes - 1) - 1;
    const alpha = i % 7 === 0 ? 0.74 : 0.13 + random() * 0.19;
    for (let j = 0; j < steps; j++) {
      diskLines.push(
        (j * tau) / steps, band, 0, 0, alpha, 0,
        ((j + 1) * tau) / steps, band, 0, 0, alpha, 0
      );
    }
  }
  for (let i = 0; i < (mobile ? 3600 : 10800); i++) {
    const size = random();
    diskDust.push(random() * tau, random() * 2 - 1, (random() - 0.5) * 3,
      size, 0.32 + size ** 4, 1.2 + size ** 5 * 3.4);
  }
  const disk = addLayer(diskVertex, lineFragment);
  const dust = addLayer(diskVertex, dotFragment);
  setData(disk, diskLines);
  setData(dust, diskDust);

  const orbits: number[] = [],
    beads: number[] = [];
  for (let i = 0; i < 2; i++) {
    for (let k = 0; k < 460; k++) {
      orbits.push((k * tau) / 460, i, 0, 0, 1, 0, ((k + 1) * tau) / 460, i, 0, 0, 1, 0);
    }
    for (let j = 0; j < 80; j++) {
      const a = random() * tau;
      beads.push(a, i, 0, 0, j < 5 ? 1.45 : 0.78, j < 5 ? 20 + random() * 22 : 3 + random() * 7);
    }
  }
  setData(addLayer(orbitVertex, lineFragment), orbits);
  setData(addLayer(orbitVertex, starFragment), beads);

  const sparks: number[] = [];
  for (let j = 0; j < 1850; j++)
    sparks.push(random(), random() * tau, random(), random(), random(), random());
  setData(addLayer(sparkVertex, starFragment), sparks);

  const sky = addLayer(skyVertex, starFragment);
  const paths = addLayer(skyVertex, lineFragment);
  const strands = addLayer(skyVertex, lineFragment, true);
  const signals = addLayer(skyVertex, starFragment, true);
  const hues = [
    new THREE.Vector3(1, 0.48, 0.16),
    new THREE.Vector3(1, 0.29, 0.19),
    new THREE.Vector3(0.25, 0.68, 1),
    new THREE.Vector3(0.67, 0.4, 1)
  ];
  function mapSky(width: number, height: number, r: number) {
    const rand = seededRandom(),
      dots: number[] = [],
      links: number[] = [],
      flows: number[] = [],
      pulses: number[] = [];
    const accents: Color[] = [
      [1, 0.57, 0.34],
      [1, 0.4, 0.26],
      [0.42, 0.64, 1],
      [0.68, 0.53, 1]
    ];
    const mid = width * 0.5;
    const H = height * 0.5;
    const anchors = Array.from(stage.querySelectorAll<HTMLElement>('.j-node'));
    for (let i = 0; i < Math.min(1900, (width * height) / 470); i++) {
      const x = (rand() - 0.5) * width,
        y = (rand() - 0.5) * height,
        s = rand();
      dots.push(x, y, -1, s, 0.28 + 0.75 * rand(), s > 0.96 ? 11 : 1 + rand() * 4, 0.74, 0.79, 1);
    }
    anchors.forEach((el, i) => {
      const x = el.offsetLeft - mid,
        y = H - el.offsetTop;
      const sign = Math.sign(x);
      const shade = accents[i];
      // Local branching networks, with the interface labels pinned to their hubs.
      const nodes = [{ x, y }];
      for (let j = 0; j < (width < 650 ? 44 : 88); j++) {
        const a = rand() * tau;
        const dist = 0.08 + rand() ** 1.2;
        const u = x + dist * Math.cos(a) * Math.min(width * 0.27, 500);
        const v = y + dist * Math.sin(a) * height * 0.45;
        if (Math.hypot(u, v) < r * 0.96 || Math.abs(v) > H || Math.abs(u) > mid) continue;
        const brightness = 0.28 + rand() * 0.86;
        const s = rand();
        const fade = Math.min(1, (H - Math.abs(v)) / (H * 0.28));
        const candidates = nodes
          .map((n) => ({ n, d: Math.hypot(n.x - u, n.y - v) }))
          .sort((a, b) => a.d - b.d);
        for (const { n, d } of candidates.slice(0, rand() > 0.36 ? 2 : 3)) {
          if (d > Math.max(78, width * 0.131)) continue;
          const opacity = (0.04 + rand() * 0.125) * fade;
          links.push(u, v, i, s, opacity, 0, ...shade, n.x, n.y, i, s, opacity, 0, ...shade);
        }
        nodes.push({ x: u, y: v });
        const size = s > 0.86 ? 12 + rand() * 23 : 3 + rand() * 7;
        dots.push(u, v, i, s, brightness * fade, size, ...shade);
      }
      // Smooth, phased strands convey signals from the outer network to the nucleus.
      for (let j = 0; j < 25; j++) {
        const spread = rand() - 0.5;
        let last: number[] | undefined;
        for (let k = 0; k <= 68; k++) {
          const v = k / 68;
          const f = Math.sin(v * Math.PI);
          const dx = x + (sign * r * (0.79 + spread * 0.32) - x) * v;
          const dy =
            y +
            (Math.sign(y) * r * (0.51 + spread * 0.85) - y) * v +
            f * (spread * r * 0.24 + Math.sin(v * 4 + i * 2.3) * r * 0.24);
          const point = [dx, dy, i, spread, 0.138 + 0.172 * rand(), v, ...shade];
          if (last) flows.push(...last, ...point);
          if (j === 1 || j === 6 || j === 14) pulses.push(...point);
          last = point;
        }
      }
    });
    setData(sky, dots, true);
    setData(paths, links, true);
    setData(strands, flows, true);
    setData(signals, pulses, true);
  }

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let baseRadius = 0;
  const start = performance.now();
  let last = start,
    raf = 0,
    lastPulse = read().pulse,
    disposed = false,
    visible = false;
  const soundTarget = new THREE.Vector4();
  const levels: Record<JarvisPhase, number> = {
    idle: 0,
    composing: 0.24,
    thinking: 0.74,
    tools: 1,
    answering: 0.52
  };
  function render(now: number) {
    const input = read();
    const u = uniforms;
    const dt = Math.min((now - last) * 0.001, 0.06);
    last = now;
    gesture.advance(dt);
    const hand = gesture.motion;
    u.radius.value = baseRadius * hand.zoom;
    u.gaze.value.set(hand.gazeX, hand.gazeY);
    u.speed.value = hand.speed;
    u.zoom.value = hand.zoom;
    disk.visible = dust.visible = stage.dataset.expanded === 'true';
    u.touch.value.set(hand.x, hand.y);
    const trail = u.trail.value;
    if (hand.hover < 0.02 || u.hover.value < 0.02) {
      for (const point of trail) point.copy(u.touch.value);
    } else {
      for (let i = trail.length - 1; i > 0; i--) trail[i].lerp(trail[i - 1], 1 - Math.exp(-dt * 48));
      trail[0].copy(u.touch.value);
    }
    u.spin.value.set(hand.spinX, hand.spinY);
    u.origin.value.set(hand.burstX, hand.burstY);
    u.hover.value = hand.hover;
    u.charge.value = hand.charge;
    u.shock.value = hand.wave;
    u.strength.value = hand.power;
    const easing = reduced.matches ? 1 : 1 - Math.exp(-dt * 9);
    u.lens.value += ((input.lens >= 0 ? 1 : 0) - u.lens.value) * easing;
    if (input.lens >= 0) u.accent.value.lerp(hues[input.lens], easing);
    const mode = input.voice?.phase;
    const audio = input.voice?.energy;
    const thinking = mode ? mode === 'thinking' : input.phase === 'thinking' || input.phase === 'tools';
    const speaking = mode ? mode === 'speaking' : input.phase === 'answering';
    const beat = audio?.syllable ? Math.exp(-Math.max(0, now - audio.syllable) / 165) : 0;
    const level = Math.min(1, (audio?.level ?? 0) + beat * 0.74);
    soundTarget.set(
      Number(mode === 'listening'),
      Number(thinking),
      Number(speaking),
      reduced.matches ? 0 : level
    );
    const previous = u.voice.value.w;
    u.voice.value.lerp(soundTarget, easing);
    u.voice.value.w =
      previous +
      (soundTarget.w - previous) *
        (reduced.matches ? 1 : 1 - Math.exp(-dt * (level > previous ? 26 : 13)));
    u.harmonics.value = audio?.treble ?? 0;
    acoustics.visible = u.voice.value.x + u.voice.value.y + u.voice.value.z > 0.002;
    u.branch.value = input.active;
    u.sourceCount.value = Math.min(input.sources, 5);
    if (reduced.matches) {
      u.intensity.value = levels[input.phase];
      u.intro.value = 1;
      u.ripple.value = 0;
      u.gaze.value.set(0, 0);
    } else {
      u.intro.value = 1 - Math.pow(1 - Math.min(1, (now - start) / 1250), 3.5);
      u.intensity.value += (levels[input.phase] - u.intensity.value) * (1 - Math.exp(-dt * 4));
      u.time.value += dt;
      u.life.value += dt * (0.72 + 1.68 * u.intensity.value + hand.charge * 1.45);
      if (lastPulse !== input.pulse) u.ripple.value = 1;
      u.ripple.value *= Math.exp(-dt * 2.6);
    }
    lastPulse = input.pulse;
    renderer.render(scene, camera);
  }
  function tick(now: number) {
    const fps =
      gesture.motion.hover > 0.05 || gesture.motion.wave < 1 || uniforms.voice.value.w > 0.07
        ? 60
        : uniforms.radius.value < 90 && read().phase === 'idle'
          ? 24
          : 36;
    if (now - last >= 1000 / fps - 0.75) render(now);
    raf = requestAnimationFrame(tick);
  }
  function resume() {
    cancelAnimationFrame(raf);
    if (disposed || document.hidden || !visible) return;
    render(performance.now());
    if (!reduced.matches) raf = requestAnimationFrame(tick);
  }
  function resize() {
    const width = stage.clientWidth,
      height = stage.clientHeight;
    visible = !!width && !!height;
    if (!visible) {
      cancelAnimationFrame(raf);
      return;
    }
    const dpr = Math.min(2, devicePixelRatio || 1, Math.sqrt(3900000 / (width * height)));
    uniforms.dpr.value = dpr;
    uniforms.screenSize.value.set(width, height);
    baseRadius = gesture.resize(width, height);
    if (renderer.getPixelRatio() !== dpr) renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    mapSky(width, height, baseRadius);
    resume();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  reduced.addEventListener('change', resume);
  document.addEventListener('visibilitychange', resume);
  canvas.addEventListener('webglcontextrestored', resume);
  resize();
  return {
    redraw: () => {
      if (reduced.matches) resume();
    },
    destroy: () => {
      disposed = true;
      cancelAnimationFrame(raf);
      observer.disconnect();
      document.removeEventListener('visibilitychange', resume);
      canvas.removeEventListener('webglcontextrestored', resume);
      reduced.removeEventListener('change', resume);
      for (const obj of scene.children) {
        if (
          obj instanceof THREE.Points ||
          obj instanceof THREE.LineSegments ||
          obj instanceof THREE.Mesh
        ) {
          obj.geometry.dispose();
          obj.material.dispose();
        }
      }
      renderer.dispose();
    }
  };
}
