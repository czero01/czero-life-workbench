import type { CatCursorCoat } from '../../../../schema/weather.js';
import { CAT_COAT_BY_ID, type CatClip, type CatSoundCue } from './catTypes.js';

type SoundAssetId =
  | 'meow1'
  | 'meow2'
  | 'meow3'
  | 'meow4'
  | 'mew1'
  | 'mew2'
  | 'pat'
  | 'pats'
  | 'rub'
  | 'drop'
  | 'fall'
  | 'roll'
  | 'purr'
  | 'sleep';

const ALL_SOUNDS: readonly SoundAssetId[] = [
  'meow1',
  'meow2',
  'meow3',
  'meow4',
  'mew1',
  'mew2',
  'pat',
  'pats',
  'rub',
  'drop',
  'fall',
  'roll',
  'purr',
  'sleep'
];

const LOOP_WINDOWS: Record<'roll' | 'purr' | 'sleep', { start: number; end: number }> = {
  roll: { start: 0.1, end: 0.56 },
  purr: { start: 0.1, end: 8.13 },
  sleep: { start: 0.1, end: 5.47 }
};

interface ActiveLoop {
  source: AudioBufferSourceNode;
  gain: GainNode;
  targetGain: number;
  currentGain: number;
}

export class CatAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private buffers = new Map<SoundAssetId, AudioBuffer>();
  private loadingPromise: Promise<void> | null = null;
  private activeLoops = new Map<'roll' | 'purr' | 'sleep', ActiveLoop>();
  private lastPlayedAt = new Map<string, number>();
  private meowCursor = 0;
  private mewCursor = 0;
  private enabled = false;
  private volume = 0.6;
  private coat: CatCursorCoat = 'black';
  private disposed = false;

  setConfig(enabled: boolean, volume: number, coat: CatCursorCoat): void {
    this.coat = coat;
    this.volume = Math.max(0, Math.min(1, volume));
    const wasEnabled = this.enabled;
    this.enabled = enabled;

    if (this.masterGain && this.ctx) {
      try {
        this.masterGain.gain.setTargetAtTime(
          enabled ? this.volume : 0,
          this.ctx.currentTime,
          0.03
        );
      } catch {
        // Ignore timing errors on closed context
      }
    }

    if (!enabled && wasEnabled) {
      this.stopAllLoops();
    } else if (enabled && !wasEnabled) {
      this.ensurePreloaded();
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.disposed || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.value = this.enabled ? this.volume : 0;
        this.masterGain.connect(this.ctx.destination);
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {
        // Browser may require user gesture before audio unlocks
      });
    }
    return this.ctx;
  }

  ensurePreloaded(): void {
    if (this.disposed || !this.enabled || this.loadingPromise) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    this.loadingPromise = Promise.all(
      ALL_SOUNDS.map(async (id) => {
        try {
          const res = await fetch(`/cat-cursor-sounds/${id}.mp3`, { cache: 'force-cache' });
          if (!res.ok) return;
          const arrayBuf = await res.arrayBuffer();
          if (this.disposed) return;
          const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
          this.buffers.set(id, decoded);
        } catch {
          // Gracefully ignore decode issues on unsupported environments
        }
      })
    ).then(() => undefined);
  }

  private coatPitch(): number {
    return CAT_COAT_BY_ID[this.coat]?.pitchRate ?? 1.0;
  }

  private playOneShot(
    id: SoundAssetId,
    opts: { rate?: number; vary?: number; gain?: number; group?: string; cooldownMs?: number } = {}
  ): void {
    if (!this.enabled || this.volume <= 0.01 || this.disposed) return;
    const now = performance.now();
    const group = opts.group ?? id;
    const cooldown = opts.cooldownMs ?? 60;
    const prev = this.lastPlayedAt.get(group) ?? -1e9;
    if (now - prev < cooldown) return;
    this.lastPlayedAt.set(group, now);

    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    this.ensurePreloaded();

    const buffer = this.buffers.get(id);
    if (!buffer) return;

    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const baseRate = opts.rate ?? 1.0;
      const vary = opts.vary ?? 0.08;
      const jitter = 1 + (Math.random() * 2 - 1) * vary;
      source.playbackRate.value = Math.max(0.5, Math.min(2.0, baseRate * jitter));

      const gainNode = ctx.createGain();
      gainNode.gain.value = opts.gain ?? 0.85;
      source.connect(gainNode);
      gainNode.connect(this.masterGain);
      source.start();
    } catch {
      // Ignore transient Web Audio playback errors
    }
  }

  playCue(cue: CatSoundCue): void {
    if (!this.enabled || this.volume <= 0.01 || this.disposed) return;
    const pitch = this.coatPitch();

    switch (cue) {
      case 'pat':
        this.playOneShot('pat', { rate: 1.0, vary: 0.14, gain: 0.72, group: 'pat', cooldownMs: 55 });
        break;
      case 'pats':
        this.playOneShot('pats', { rate: 1.0, vary: 0.14, gain: 0.78, group: 'pats', cooldownMs: 55 });
        break;
      case 'meow': {
        const pool: SoundAssetId[] = ['meow1', 'meow2', 'meow3', 'meow4'];
        const pick = pool[this.meowCursor % pool.length];
        this.meowCursor += 1;
        this.playOneShot(pick, { rate: pitch, vary: 0.05, gain: 0.85, group: 'meow', cooldownMs: 420 });
        break;
      }
      case 'mew':
      case 'wake':
      case 'treat': {
        const pool: SoundAssetId[] = ['mew1', 'mew2'];
        const pick = pool[this.mewCursor % pool.length];
        this.mewCursor += 1;
        this.playOneShot(pick, {
          rate: cue === 'treat' ? pitch * 1.06 : pitch,
          vary: 0.06,
          gain: cue === 'wake' ? 0.55 : 0.76,
          group: 'mew',
          cooldownMs: 320
        });
        break;
      }
      case 'rub':
        this.playOneShot('rub', { rate: 1.0, vary: 0.08, gain: 0.65, group: 'rub', cooldownMs: 140 });
        break;
      case 'drop':
        this.playOneShot('drop', { rate: 1.0, vary: 0.08, gain: 0.75, group: 'drop', cooldownMs: 140 });
        break;
      case 'fall':
        this.playOneShot('fall', { rate: pitch, vary: 0.05, gain: 0.82, group: 'fall', cooldownMs: 650 });
        break;
    }
  }

  syncLoops(clip: CatClip, dt: number): void {
    if (!this.enabled || this.volume <= 0.01 || this.disposed) {
      if (this.activeLoops.size > 0) this.stopAllLoops();
      return;
    }

    const targets: Record<'roll' | 'purr' | 'sleep', number> = {
      roll: clip === 'roll' ? 0.68 : 0,
      purr: clip === 'purr' ? 0.65 : 0,
      sleep: clip === 'sleep' ? 0.34 : 0
    };

    for (const id of ['roll', 'purr', 'sleep'] as const) {
      const target = targets[id];
      const active = this.activeLoops.get(id);

      if (target > 0.01 && !active) {
        this.startLoop(id, target);
        continue;
      }
      if (!active) continue;

      active.targetGain = target;
      const step = 1 - Math.exp(-dt * (target > active.currentGain ? 5.5 : 8.5));
      active.currentGain += (active.targetGain - active.currentGain) * step;
      if (this.ctx) {
        try {
          active.gain.gain.setValueAtTime(Math.max(0, active.currentGain), this.ctx.currentTime);
        } catch {
          // Ignore
        }
      }

      if (active.targetGain <= 0.005 && active.currentGain <= 0.01) {
        try {
          active.source.stop();
          active.source.disconnect();
          active.gain.disconnect();
        } catch {
          // Ignore
        }
        this.activeLoops.delete(id);
      }
    }
  }

  private startLoop(id: 'roll' | 'purr' | 'sleep', targetGain: number): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    this.ensurePreloaded();
    const buffer = this.buffers.get(id);
    if (!buffer) return;

    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      const win = LOOP_WINDOWS[id];
      source.loopStart = Math.min(win.start, Math.max(0, buffer.duration - 0.05));
      source.loopEnd = Math.min(win.end, buffer.duration);
      source.playbackRate.value = id === 'roll' ? 1.0 : this.coatPitch();

      const gain = ctx.createGain();
      gain.gain.value = 0.001;
      source.connect(gain);
      gain.connect(this.masterGain);
      source.start(0, source.loopStart);

      this.activeLoops.set(id, {
        source,
        gain,
        targetGain,
        currentGain: 0.001
      });
    } catch {
      // Ignore
    }
  }

  private stopAllLoops(): void {
    for (const active of this.activeLoops.values()) {
      try {
        active.source.stop();
        active.source.disconnect();
        active.gain.disconnect();
      } catch {
        // Ignore
      }
    }
    this.activeLoops.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.stopAllLoops();
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {
        // Ignore
      });
    }
    this.ctx = null;
    this.masterGain = null;
    this.buffers.clear();
  }
}
