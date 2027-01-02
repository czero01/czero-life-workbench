import { playBuffer, playSystem, renderSentence } from './playback.js';
import { mandarinVoice, measureVoice, speechQueue, type VoiceEnergy } from './speech.js';
import { isTauriDesktop } from '../utils/desktopBridge.js';

export type VoicePhase = 'connecting' | 'listening' | 'muted' | 'thinking' | 'speaking';
export interface VoiceView {
  phase: VoicePhase;
  caption: string;
  energy: VoiceEnergy;
}
export interface VoiceTurn {
  text: string;
  signal: AbortSignal;
  update: (transcript: string) => void;
}
export type VoiceRequest = (turn: VoiceTurn) => Promise<string>;

const unavailable = '本地语音识别加载失败，请刷新后重试。';
const missingVoice = '没有找到本地普通话语音，请在系统设置中安装中文语音后重试。';
function permissionHint(error: unknown) {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return isTauriDesktop()
      ? '麦克风权限未开启。请在「系统设置 → 隐私与安全性 → 麦克风」中允许 C-Zero LifeOS 访问麦克风。'
      : '麦克风权限未开启。请在地址栏的网站设置和系统隐私设置里允许麦克风访问。';
  if (name === 'NotFoundError') return '没有找到麦克风，请连接后重试。';
  if (name === 'NotReadableError') return '麦克风暂时不可用，请检查输入设备是否被占用。';
  return isTauriDesktop()
    ? '无法启动语音，请检查系统麦克风与音频输出设置。'
    : '无法启动语音，请检查麦克风和浏览器的音频设置。';
}

// A single call owns its microphone, decoder, synthesis queue and pending CLI turn.
// Audio never enters React state or the chat request.
export class VoiceSession {
  private phase: VoicePhase = 'connecting';
  private readonly energy: VoiceEnergy = { level: 0, treble: 0, syllable: 0 };
  private worker?: Worker;
  private audio?: AudioContext;
  private mic?: MediaStream;
  private capture?: AudioWorkletNode;
  private voice?: SpeechSynthesisVoice;
  private generation = 0;
  private turn?: AbortController;
  private native = false;
  private timer?: number;
  private closed = false;
  private continueInText = false;

  constructor(
    private readonly ask: VoiceRequest,
    private readonly show: (view: VoiceView) => void,
    private readonly onClose: (reason?: string) => void
  ) {}

  private display(phase: VoicePhase, caption = '') {
    if (this.closed) return;
    this.phase = phase;
    this.show({ phase, caption, energy: this.energy });
  }

  async start() {
    (globalThis as unknown as { __CZERO_VOICE_ACTIVE__?: boolean }).__CZERO_VOICE_ACTIVE__ = true;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
      return this.end('请用本机 localhost、127.0.0.1 或 HTTPS 打开工作台，才能使用麦克风。');
    if (!window.AudioContext || !window.AudioWorkletNode || !window.Worker)
      return this.end('当前浏览器不支持本地语音对话，请使用新版 Chrome 或 Edge。');
    this.display('connecting', '请允许访问麦克风');
    document.addEventListener('visibilitychange', this.visibility);
    window.addEventListener('pagehide', this.leave);
    window.speechSynthesis?.getVoices();
    const native = fetch('/api/voice', { signal: AbortSignal.timeout(4000) })
      .then((res) => res.json())
      .then((data) => data.native === true)
      .catch(() => false);
    try {
      const audio = (this.audio = new AudioContext({ latencyHint: 'interactive' }));
      void audio.resume().catch(() => this.end('请允许此页面播放声音，再开启语音对话。'));
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1
        }
      });
      if (this.closed) {
        mic.getTracks().forEach((t) => t.stop());
        return;
      }
      this.mic = mic;
      for (const track of mic.getAudioTracks()) {
        track.enabled = false;
        track.onended = () => this.end('麦克风已断开，请重新连接。');
      }
      this.display('connecting', '正在准备本地语音识别…');
      // In slim desktop installs the 37 MB voice ASR addon is downloaded on first use.
      const addonStatus = await fetch('/api/addons/voice-asr/status', {
        cache: 'no-store',
        signal: AbortSignal.timeout(4000)
      })
        .then((res) => (res && typeof res.json === 'function' ? res.json() : null))
        .catch(() => null);
      if (this.closed) return;
      if (
        addonStatus &&
        typeof addonStatus === 'object' &&
        (addonStatus as { ready?: unknown }).ready === false
      ) {
        const canDownload = (addonStatus as { canDownload?: unknown }).canDownload !== false;
        if (!canDownload) {
          return this.end('本地中文语音引擎尚未安装，请联网后重试或前往设置下载。');
        }
        this.display('connecting', '首次使用正在下载本地中文语音引擎（约 26 MB）…');
        const installRes = await fetch('/api/addons/voice-asr/install', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        }).catch(() => null);
        if (this.closed) return;
        if (!installRes || !installRes.ok) {
          return this.end('本地中文语音引擎下载失败，请检查网络后重试。');
        }
        this.display('connecting', '语音引擎已就绪，正在初始化识别…');
      }
      this.timer = window.setTimeout(() => this.end(unavailable), 45000);
      await audio.audioWorklet.addModule(new URL('./capture.js', import.meta.url));
      if (this.closed) return;
      const node = (this.capture = new AudioWorkletNode(audio, 'jarvis-capture'));
      audio.createMediaStreamSource(mic).connect(node);
      node.connect(audio.destination);
      node.onprocessorerror = () => this.end('音频输入中断，请重试。');
      const worker = (this.worker = new Worker(new URL('./recognize.worker.ts', import.meta.url), {
        type: 'module'
      }));
      worker.onerror = () => this.end(unavailable);
      node.port.onmessage = ({ data: samples }: MessageEvent<Float32Array<ArrayBuffer>>) => {
        if (this.closed || this.phase !== 'listening') return;
        measureVoice(samples, this.energy);
        worker.postMessage({ id: this.generation, rate: audio.sampleRate, samples }, [samples.buffer]);
      };
      worker.onmessage = async ({ data }) => {
        if (this.closed) return;
        if (data.type === 'error') return this.end(unavailable);
        if (data.type === 'ready') {
          window.clearTimeout(this.timer);
          this.native = await native;
          if (this.closed) return;
          this.voice = mandarinVoice(window.speechSynthesis?.getVoices() ?? []);
          if (!this.native && !this.voice) return this.end(missingVoice);
          this.listen();
        } else if (data.id === this.generation && this.phase === 'listening') {
          if (data.final) void this.reply(data.text);
          else this.display('listening', data.text);
        }
      };
    } catch (error) {
      this.end(this.mic ? unavailable : permissionHint(error));
    }
  }

  private visibility = () => {
    if (document.hidden) this.end();
  };
  private leave = () => this.end();
  private setListening(active: boolean) {
    for (const track of this.mic?.getAudioTracks() ?? []) track.enabled = active;
    this.energy.level = this.energy.treble = this.energy.syllable = 0;
    this.capture?.port.postMessage('reset');
    this.worker?.postMessage({ type: 'reset', id: active ? ++this.generation : -1 });
  }
  private listen() {
    if (this.closed) return;
    this.turn = undefined;
    this.setListening(true);
    this.display('listening');
  }
  private cancelTurn() {
    window.clearTimeout(this.timer);
    this.turn?.abort();
    this.turn = undefined;
  }
  action = () => {
    if (this.closed || this.phase === 'connecting') return;
    if (this.phase === 'listening') {
      this.setListening(false);
      this.display('muted');
    } else {
      this.cancelTurn();
      this.listen();
    }
  };
  private async reply(text: string) {
    if (/^(结束语音(对话)?|挂断(电话)?)$/.test(text)) return this.end();
    this.setListening(false);
    this.display('thinking', text);
    const controller = (this.turn = new AbortController());
    const request = new AbortController();
    controller.signal.addEventListener(
      'abort',
      () => {
        if (!this.continueInText) request.abort();
      },
      { once: true }
    );
    const current = () => !this.closed && this.turn === controller && !controller.signal.aborted;
    const parse = speechQueue();
    const audio = this.audio!;
    const pending: string[] = [];
    let done = false;
    let speaking = false;
    let spoken = false;
    let prepared: Promise<AudioBuffer | null> | undefined;
    const prepare = () => {
      if (this.native && pending.length && !prepared) {
        prepared = renderSentence(pending[0], audio, controller.signal);
      }
    };
    const pump = async () => {
      if (!current()) return;
      prepare();
      if (speaking) return;
      speaking = true;
      try {
        while (pending.length && current()) {
          const sentence = pending.shift()!;
          const buffer = await prepared;
          prepared = undefined;
          if (!current()) return;
          prepare();
          const start = () => {
            if (current()) this.display('speaking', sentence);
          };
          if (buffer) {
            start();
            await playBuffer(audio, buffer, controller.signal, this.energy);
          } else if (this.voice) {
            await playSystem(sentence, this.voice, controller.signal, this.energy, start);
          } else throw new Error(missingVoice);
          spoken = true;
        }
        if (!current()) return;
        if (done) {
          if (!spoken) return this.end('没有收到可朗读的回答，请查看文字对话。');
          this.timer = window.setTimeout(() => this.listen(), 330);
        } else this.display('thinking', text);
      } catch (error) {
        if (current()) this.end(error instanceof Error ? error.message : '朗读失败，请查看文字回复。');
      } finally {
        speaking = false;
      }
    };
    try {
      const answer = await this.ask({
        text,
        signal: request.signal,
        update: (source) => {
          if (!current()) return;
          pending.push(...parse(source));
          void pump();
        }
      });
      if (!current()) return;
      done = true;
      pending.push(...parse(answer, true));
      void pump();
    } catch (err) {
      if (current()) this.end(err instanceof Error ? err.message : '对话连接中断，请重试。');
    }
  }
  transfer = () => {
    this.continueInText = true;
    this.end();
  };
  end = (reason?: string) => {
    if (this.closed) return;
    this.closed = true;
    (globalThis as unknown as { __CZERO_VOICE_ACTIVE__?: boolean }).__CZERO_VOICE_ACTIVE__ = false;
    this.cancelTurn();
    document.removeEventListener('visibilitychange', this.visibility);
    window.removeEventListener('pagehide', this.leave);
    this.worker?.terminate();
    this.capture?.port.close();
    this.capture?.disconnect();
    this.mic?.getTracks().forEach((track) => track.stop());
    void this.audio?.close().catch(() => {});
    this.onClose(reason);
  };
}
