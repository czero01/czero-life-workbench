import type { CatCursorCoat, CatCursorPointerMode } from '../../../../schema/weather.js';

export type CatFurLength = 'short' | 'medium' | 'long';

export interface CatCoatSpec {
  id: CatCursorCoat;
  name: string;
  englishName: string;
  fur: string;
  furSecondary: string;
  furDark: string;
  rim: string;
  stripe?: string;
  eyeRing: string;
  eyePupil: string;
  hollowEye: boolean;
  lid: string;
  mouth: string;
  sticker: string;
  swatchBg: string;
  furLength: CatFurLength;
  pitchRate: number;
}

export const CAT_COAT_SPECS: readonly CatCoatSpec[] = [
  {
    id: 'black',
    name: '黑猫',
    englishName: 'Black',
    fur: '#14151a',
    furSecondary: '#1f2128',
    furDark: '#0b0c10',
    rim: '#4d505c',
    eyeRing: '#eab73c',
    eyePupil: '#14151a',
    hollowEye: true,
    lid: '#eab73c',
    mouth: '#a32a38',
    sticker: '#f6f6f3',
    swatchBg: '#e8edf5',
    furLength: 'short',
    pitchRate: 1.06
  },
  {
    id: 'orange',
    name: '暖橘',
    englishName: 'Orange',
    fur: '#ee8e35',
    furSecondary: '#f7b96b',
    furDark: '#c55f14',
    rim: '#b4520f',
    stripe: '#c55f14',
    eyeRing: '#fff3d6',
    eyePupil: '#1d0d04',
    hollowEye: false,
    lid: '#4a1f06',
    mouth: '#8c2330',
    sticker: '#f6f6f3',
    swatchBg: '#fdf0df',
    furLength: 'short',
    pitchRate: 0.88
  },
  {
    id: 'tuxedo',
    name: '礼服猫',
    englishName: 'Tuxedo',
    fur: '#121318',
    furSecondary: '#dedfe0',
    furDark: '#090a0e',
    rim: '#4d505c',
    eyeRing: '#eab73c',
    eyePupil: '#121318',
    hollowEye: true,
    lid: '#eab73c',
    mouth: '#a32a38',
    sticker: '#f6f6f3',
    swatchBg: '#e3f0ea',
    furLength: 'short',
    pitchRate: 1.04
  },
  {
    id: 'white',
    name: '雪白',
    englishName: 'Snow',
    fur: '#f7f5f0',
    furSecondary: '#ece8df',
    furDark: '#cbc7be',
    rim: '#cbc7be',
    eyeRing: '#356ea8',
    eyePupil: '#162e47',
    hollowEye: false,
    lid: '#4f4b44',
    mouth: '#b84a5a',
    sticker: '#dfddd6',
    swatchBg: '#e6edf6',
    furLength: 'short',
    pitchRate: 1.08
  },
  {
    id: 'gray',
    name: '银灰虎斑',
    englishName: 'Tabby',
    fur: '#888d96',
    furSecondary: '#a9aeb7',
    furDark: '#4e535e',
    rim: '#5e636c',
    stripe: '#4e535e',
    eyeRing: '#faf6e6',
    eyePupil: '#1b1e22',
    hollowEye: false,
    lid: '#2a2d33',
    mouth: '#8f2d3a',
    sticker: '#f6f6f3',
    swatchBg: '#e3eff0',
    furLength: 'short',
    pitchRate: 0.96
  },
  {
    id: 'ragdoll',
    name: '布偶猫',
    englishName: 'Ragdoll',
    fur: '#fffaf3',
    furSecondary: '#cdb49f',
    furDark: '#604339',
    rim: '#b39c92',
    eyeRing: '#79d4ff',
    eyePupil: '#154377',
    hollowEye: false,
    lid: '#291e27',
    mouth: '#963748',
    sticker: '#e9e2db',
    swatchBg: '#efe9f7',
    furLength: 'long',
    pitchRate: 1.02
  },
  {
    id: 'calico',
    name: '三花猫',
    englishName: 'Calico',
    fur: '#fffaf1',
    furSecondary: '#eb8836',
    furDark: '#2f2c32',
    rim: '#b69b86',
    eyeRing: '#ffda82',
    eyePupil: '#221f24',
    hollowEye: false,
    lid: '#643e28',
    mouth: '#973844',
    sticker: '#ebe3d8',
    swatchBg: '#f9efe3',
    furLength: 'short',
    pitchRate: 1.0
  },
  {
    id: 'golden-shaded',
    name: '金渐层',
    englishName: 'Golden',
    fur: '#ffefd3',
    furSecondary: '#f3ad48',
    furDark: '#885127',
    rim: '#b47232',
    eyeRing: '#3f8a69',
    eyePupil: '#18291e',
    hollowEye: false,
    lid: '#492813',
    mouth: '#912b36',
    sticker: '#fff7ea',
    swatchBg: '#fcf0db',
    furLength: 'medium',
    pitchRate: 0.94
  },
  {
    id: 'silver-shaded',
    name: '银渐层',
    englishName: 'Silver',
    fur: '#f7faff',
    furSecondary: '#b8c4d3',
    furDark: '#455064',
    rim: '#8995a5',
    eyeRing: '#349c91',
    eyePupil: '#142931',
    hollowEye: false,
    lid: '#283042',
    mouth: '#9a374b',
    sticker: '#e4e9ef',
    swatchBg: '#e4edf5',
    furLength: 'medium',
    pitchRate: 1.03
  },
  {
    id: 'siamese',
    name: '暹罗猫',
    englishName: 'Siamese',
    fur: '#ffedd2',
    furSecondary: '#ba9074',
    furDark: '#422c2b',
    rim: '#62413b',
    eyeRing: '#7cdeff',
    eyePupil: '#102944',
    hollowEye: false,
    lid: '#553a34',
    mouth: '#e68f94',
    sticker: '#eee4dc',
    swatchBg: '#f6ebd9',
    furLength: 'short',
    pitchRate: 1.1
  },
  {
    id: 'abyssinian',
    name: '阿比西尼亚',
    englishName: 'Abyssinian',
    fur: '#e68a43',
    furSecondary: '#ffcf88',
    furDark: '#672f21',
    rim: '#723c2d',
    eyeRing: '#c8ec77',
    eyePupil: '#292423',
    hollowEye: false,
    lid: '#371e21',
    mouth: '#752940',
    sticker: '#ffeedf',
    swatchBg: '#fae8db',
    furLength: 'short',
    pitchRate: 0.98
  },
  {
    id: 'black-tabby',
    name: '炭黑虎斑',
    englishName: 'Black Tabby',
    fur: '#494c59',
    furSecondary: '#656978',
    furDark: '#191a22',
    rim: '#20202a',
    stripe: '#191a22',
    eyeRing: '#bdee76',
    eyePupil: '#15161a',
    hollowEye: true,
    lid: '#bdee76',
    mouth: '#ec969e',
    sticker: '#e0e3eb',
    swatchBg: '#e4eceb',
    furLength: 'short',
    pitchRate: 0.92
  }
] as const;

export const CAT_COAT_BY_ID: Readonly<Record<CatCursorCoat, CatCoatSpec>> = Object.fromEntries(
  CAT_COAT_SPECS.map((spec) => [spec.id, spec])
) as Record<CatCursorCoat, CatCoatSpec>;

export type CatClip =
  | 'idle'
  | 'walk'
  | 'run'
  | 'sit'
  | 'drowsy'
  | 'lieDown'
  | 'sleep'
  | 'wakeUp'
  | 'leftPaw'
  | 'rightPaw'
  | 'bothPaws'
  | 'drag'
  | 'roll'
  | 'purr'
  | 'dizzy'
  | 'grabbed'
  | 'thrown'
  | 'chaseTreat'
  | 'eatTreat'
  | 'meow'
  | 'pounce';

export type CatSoundCue =
  | 'pat'
  | 'pats'
  | 'meow'
  | 'mew'
  | 'rub'
  | 'drop'
  | 'fall'
  | 'wake'
  | 'treat';

export interface CatKeepOutRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface FishTreat {
  id: number;
  x: number;
  y: number;
  age: number;
  hopPhase: number;
  eaten: boolean;
}

export interface CatBubble {
  text: string;
  age: number;
  duration: number;
  loud: boolean;
}

export interface CatParticle {
  kind: 'heart' | 'crumb' | 'sparkle' | 'ripple';
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  color: string;
}

export interface CatPawImpact {
  x: number;
  y: number;
  age: number;
  duration: number;
  both: boolean;
}

export interface LaserTrailPoint {
  x: number;
  y: number;
  age: number;
}

export interface CatSimConfig {
  scale: number;
  pointerMode: CatCursorPointerMode;
  napWhileTyping: boolean;
  interactivePlay: boolean;
  synergyBubbles: boolean;
}

export interface CatPointerSample {
  x: number;
  y: number;
  t: number;
}

export interface CatWorldState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  zHeight: number;
  vz: number;
  yaw: number;
  targetYaw: number;
  pitch: number;
  roll: number;
  squash: number;
  clip: CatClip;
  clipTime: number;
  animPhase: number;
  tailPhase: number;
  blinkTimer: number;
  blinkAmount: number;
  earTwitchTimer: number;
  earTwitchAmount: number;
  idleSeconds: number;
  sleepOriginX: number;
  sleepOriginY: number;
  rollAngle: number;
  rollSpeed: number;
  rollBlend: number;
  rollRecoverTimer: number;
  grabSwing: number;
  grabOffsetX: number;
  grabOffsetY: number;
  headLookYaw: number;
  fxZzz: number;
  fxHearts: number;
  fxStars: number;
  fxMeow: number;
  fxPhase: number;
  pointerX: number;
  pointerY: number;
  pointerInside: boolean;
  pointerDown: boolean;
  lastPointerX: number;
  lastPointerY: number;
  samples: CatPointerSample[];
  treat: FishTreat | null;
  nextTreatId: number;
  bubble: CatBubble | null;
  particles: CatParticle[];
  impacts: CatPawImpact[];
  laserTrail: LaserTrailPoint[];
  soundQueue: CatSoundCue[];
  pendingClickTarget: { x: number; y: number; button: number } | null;
  typingNapAnchor: { x: number; y: number } | null;
  affection: number;
  time: number;
}

export interface CatInputSnapshot {
  viewportWidth: number;
  viewportHeight: number;
  isTyping: boolean;
  typingAvoidRect: CatKeepOutRect | null;
}
