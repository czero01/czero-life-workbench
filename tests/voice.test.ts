import { afterEach, describe, expect, it, vi } from 'vitest';
import { mandarinVoice, measureVoice, normalizeAddress, speechQueue } from '../core/web/src/voice/speech.js';
import { VoiceSession, type VoiceRequest, type VoiceView } from '../core/web/src/voice/voiceSession.js';

afterEach(() => vi.unstubAllGlobals());

describe('local voice conversations', () => {
  it('repairs a clipped greeting without changing names inside a request', () => {
    expect(normalizeAddress('你好维斯帮我看一下日程')).toBe('你好，贾维斯，帮我看一下日程');
    expect(normalizeAddress('帮我找维斯今天的记录')).toBe('帮我找维斯今天的记录');
    expect(normalizeAddress('你好维斯特')).toBe('你好维斯特');
  });
  it('only speaks complete sentences once and skips citations and code blocks', () => {
    const take = speechQueue();
    expect(take('你好，')).toEqual([]);
    const a = '你好，今天有两件事。先看**日程**[doc:test]。';
    expect(take(a)).toEqual(['你好，今天有两件事。', '先看日程。']);
    expect(take(a + '\n```ts\nconst a=1;')).toEqual([]);
    const b = a + '\n```ts\nconst a=1;\n```\n然后看[笔记](https://example.com)';
    expect(take(b, true)).toEqual(['然后看笔记']);
    expect(take(b, true)).toEqual([]);
  });
  it('does not use a network voice or another language when Mandarin is missing', () => {
    const voices = [
      { lang: 'zh-CN', localService: false },
      { lang: 'en', localService: true }
    ] as SpeechSynthesisVoice[];
    expect(mandarinVoice(voices)).toBeUndefined();
    const local = { lang: 'zh-CN', name: '婷婷', localService: true } as SpeechSynthesisVoice;
    expect(mandarinVoice([...voices, local])).toBe(local);
  });
  it('drives particles from the signal and smooths the fall back to silence', () => {
    const energy = { level: 0, treble: 0, syllable: 0 };
    const frame = new Float32Array(512);
    measureVoice(frame, energy);
    expect(energy.level).toBe(0);
    measureVoice(
      frame.map((_, i) => 0.2 * Math.sin(i * 0.5)),
      energy
    );
    const loud = energy.level;
    expect(loud).toBeGreaterThan(0.5);
    expect(energy.treble).toBeGreaterThan(0);
    measureVoice(frame, energy);
    expect(energy.level).toBeLessThan(loud);
    expect(energy.level).toBeGreaterThan(0);
  });

  function fixture(ask: VoiceRequest) {
    const track = { enabled: true, stop: vi.fn() };
    const mic = { getAudioTracks: () => [track], getTracks: () => [track] };
    const getUserMedia = vi.fn().mockResolvedValue(mic);
    const states: VoiceView[] = [];
    const closed = vi.fn();
    const worker = {
      onmessage: (_e: { data: unknown }) => {},
      postMessage: vi.fn(),
      terminate: vi.fn()
    };
    const model = (text: string, final: boolean, id = 1) =>
      worker.onmessage({ data: { type: 'result', text, final, id } });
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ json: async () => ({ native: true }) }));
    vi.stubGlobal(
      'AudioContext',
      class {
        resume = async () => {};
        close = async () => {};
        audioWorklet = { addModule: async () => {} };
        createMediaStreamSource() {
          return { connect: vi.fn() };
        }
      }
    );
    vi.stubGlobal(
      'AudioWorkletNode',
      class {
        connect = vi.fn();
        disconnect = vi.fn();
        port = { close: vi.fn(), postMessage: vi.fn() };
      }
    );
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          return worker;
        }
      }
    );
    const session = new VoiceSession(ask, (view) => states.push(view), closed);
    const ready = async () => {
      await session.start();
      await worker.onmessage({ data: { type: 'ready' } });
    };
    return { session, track, getUserMedia, closed, states, worker, model, ready, mic };
  }
  it('holds partial speech locally, ignores stale results and aborts an interrupted reply', async () => {
    const ask = vi.fn<VoiceRequest>(() => new Promise(() => {}));
    const { session, track, states, worker, model, ready } = fixture(ask);
    await ready();
    expect(track.enabled).toBe(true);
    model('今天', false);
    expect(states.at(-1)?.caption).toBe('今天');
    expect(ask).not.toHaveBeenCalled();
    session.action();
    expect(track.enabled).toBe(false);
    session.action();
    model('过期的识别', true);
    expect(ask).not.toHaveBeenCalled();
    model('今天有什么安排', true, 2);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0].text).toBe('今天有什么安排');
    expect(track.enabled).toBe(false);
    expect(states.at(-1)?.phase).toBe('thinking');
    session.action();
    expect(ask.mock.calls[0][0].signal.aborted).toBe(true);
    expect(states.at(-1)?.phase).toBe('listening');
    expect(track.enabled).toBe(true);
    session.end();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
  it('can switch to text without aborting a pending reply', async () => {
    const ask = vi.fn<VoiceRequest>(() => new Promise(() => {}));
    const { session, track, ready, model } = fixture(ask);
    await ready();
    model('我想问一个问题', true);
    session.transfer();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0][0].signal.aborted).toBe(false);
  });
  it('returns to text with a clear message if microphone access is refused', async () => {
    const { session, getUserMedia, closed } = fixture(vi.fn());
    getUserMedia.mockRejectedValue(Object.assign(new Error(), { name: 'NotAllowedError' }));
    await session.start();
    expect(closed).toHaveBeenCalledWith(expect.stringContaining('麦克风权限'));
  });
  it('releases a late microphone grant when a pending call is ended', async () => {
    const { session, getUserMedia, track, mic } = fixture(vi.fn());
    let allow!: (value: unknown) => void;
    getUserMedia.mockImplementation(
      () =>
        new Promise((r) => {
          allow = r;
        })
    );
    const pending = session.start();
    session.end();
    allow(mic);
    await pending;
    expect(track.stop).toHaveBeenCalledOnce();
  });
});
