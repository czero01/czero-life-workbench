// The small Mandarin CTC model sometimes drops 贾 after a greeting. Only
// normalise a direct address, never a name inside the actual request.
export function normalizeAddress(text: string) {
  return text.replace(
    /^(你好|嗨|早上好|晚上好)[，, ]*(?:维斯|贾维思|加维斯|甲维斯|贾维斯)(?=帮我|请|今天|我想|我有|你能|能不能|$)/,
    (match, greeting: string) => greeting + '，贾维斯' + (match.length < text.length ? '，' : '')
  );
}

/** Select a native Mandarin voice. Never implicitly upload replies to a network voice. */
export function mandarinVoice(voices: SpeechSynthesisVoice[]) {
  const local = voices.filter((v) => v.localService && /^zh[-_](CN|Hans)/i.test(v.lang));
  return (
    local.find((v) => v.default) ??
    local.find((v) => /Ting.?Ting|婷婷|Xiaoxiao|晓晓|普通话/i.test(v.name)) ??
    local[0]
  );
}

export function spokenText(source: string) {
  return source
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/\[doc:[^\]]*\]|【[^】]*?来源[^】]*】|\[\d+\]/gi, '')
    .replace(/!?\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/[^\s，。！？]+/gi, '')
    .replace(/^[\t ]*[-+>]+\s*/gm, '')
    .replace(/[*_#`~|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Retain an unfinished sentence between SSE deltas. A final fullText may repeat
// the preceding deltas, so advance a cursor through the original transcript.
export function speechQueue() {
  let offset = 0;
  return (source: string, done = false) => {
    const sentences: string[] = [];
    while (offset < source.length) {
      const rest = source.slice(offset);
      const code = rest.indexOf('```');
      let end = rest.search(/[。！？!?；\n]|\.(?=\s)/);
      if (code >= 0 && (end < 0 || code <= end)) {
        const close = rest.indexOf('```', code + 3);
        if (close === -1 && !done) break;
        end = close < 0 ? rest.length - 1 : close + 2;
      } else if (end < 0 || end > 90) {
        const pause = rest.slice(0, 90).search(/[，,、：]/);
        if (pause >= 0 && rest.length > 40) end = pause;
        else if (rest.length > 90) end = 89;
        else if (done) end = rest.length - 1;
        else break;
      }
      const sentence = spokenText(rest.slice(0, end + 1));
      if (sentence) sentences.push(sentence);
      offset += end + 1;
    }
    return sentences;
  };
}

export interface VoiceEnergy {
  level: number;
  treble: number;
  syllable: number;
}
// A soft noise gate, RMS loudness and first differences for the brighter harmonics.
export function measureVoice(samples: Float32Array, meter: VoiceEnergy) {
  let power = 0,
    edges = 0;
  for (let i = 0; i < samples.length; i++) {
    power += samples[i] * samples[i];
    if (i) edges += (samples[i] - samples[i - 1]) ** 2;
  }
  const level = Math.min(1, Math.sqrt(Math.max(0, Math.sqrt(power / samples.length) - 0.003) * 8));
  meter.level += (level - meter.level) * (level > meter.level ? 0.69 : 0.24);
  meter.treble = Math.min(1, Math.sqrt(edges / samples.length) * 35);
}
