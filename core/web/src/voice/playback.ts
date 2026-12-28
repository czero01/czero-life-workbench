import { measureVoice, type VoiceEnergy } from './speech.js';

// Render one sentence ahead of playback. Only reply text goes to the local Mac.
export async function renderSentence(text: string, audio: AudioContext, signal: AbortSignal) {
  try {
    const response = await fetch('/api/voice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
    });
    if (response.ok && response.headers.get('Content-Type') === 'audio/wav')
      return await audio.decodeAudioData(await response.arrayBuffer());
  } catch {
    /* Fall back to a local Web Speech voice when available. */
  }
  return null;
}

export function playBuffer(
  audio: AudioContext,
  buffer: AudioBuffer,
  signal: AbortSignal,
  energy: VoiceEnergy
) {
  return new Promise<void>((resolve, reject) => {
    const player = audio.createBufferSource();
    player.buffer = buffer;
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    player.connect(analyser).connect(audio.destination);
    const frame = new Float32Array(analyser.fftSize);
    let raf = 0;
    function sample() {
      analyser.getFloatTimeDomainData(frame);
      measureVoice(frame, energy);
      raf = requestAnimationFrame(sample);
    }
    function finish() {
      signal.removeEventListener('abort', cancel);
      cancelAnimationFrame(raf);
      player.onended = null;
      player.disconnect();
      analyser.disconnect();
      energy.level = energy.treble = 0;
    }
    function cancel() {
      finish();
      if (player.buffer && started) player.stop();
      resolve();
    }
    let started = false;
    signal.addEventListener('abort', cancel, { once: true });
    player.onended = () => {
      finish();
      resolve();
    };
    audio
      .resume()
      .then(() => {
        if (signal.aborted) return resolve();
        player.start();
        started = true;
        sample();
      })
      .catch((err) => {
        finish();
        reject(err);
      });
  });
}

export function playSystem(
  text: string,
  voice: SpeechSynthesisVoice,
  signal: AbortSignal,
  energy: VoiceEnergy,
  onStart: () => void
) {
  return new Promise<void>((resolve, reject) => {
    const chunk = new SpeechSynthesisUtterance(text);
    chunk.voice = voice;
    chunk.lang = voice.lang;
    chunk.rate = 1.04;
    let started = false;
    const beat = () => {
      if (!signal.aborted) energy.syllable = performance.now();
    };
    const cancel = () => {
      speechSynthesis.cancel();
      finish(false);
    };
    const timer = window.setTimeout(cancel, 12000 + text.length * 600);
    function finish(ok: boolean) {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (ok) resolve();
      else reject(new Error('系统朗读失败，请检查中文语音设置。'));
    }
    signal.addEventListener('abort', cancel, { once: true });
    chunk.onstart = () => {
      started = true;
      beat();
      onStart();
    };
    chunk.onboundary = beat;
    chunk.onend = () => finish(started);
    chunk.onerror = () => finish(false);
    speechSynthesis.speak(chunk);
  });
}
