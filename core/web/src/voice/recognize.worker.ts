/// <reference types="vite/client" />
import { createOnlineRecognizer, initASRModule, OnlineRecognizerTypes } from '@sherpaw/asr';
import modelUrl from 'ptmaker-asr-zh-ctc/model.int8.onnx?url';
import tokensUrl from 'ptmaker-asr-zh-ctc/tokens.txt?url';
import { normalizeAddress } from './speech.js';

// Keep audio inside this tab. Only decoded text ever leaves the recognizer.
async function readAsset(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Voice model unavailable');
  return new Uint8Array(await response.arrayBuffer());
}
async function init() {
  const [wasm, model, tokens] = await Promise.all([
    initASRModule(),
    readAsset(modelUrl),
    readAsset(tokensUrl)
  ]);
  wasm.FS_createDataFile('/', 'encoder.onnx', model, true, false, false);
  wasm.FS_createDataFile('/', 'tokens.txt', tokens, true, false, false);
  const recognizer = createOnlineRecognizer(wasm, {
    type: OnlineRecognizerTypes.Zipformer2CTC,
    modelConfig: { debug: 0 },
    rule2MinTrailingSilence: 0.86,
    rule3MinUtteranceLength: 55
  });
  let stream = recognizer.createStream();
  let active = -1;
  self.onmessage = ({ data }) => {
    try {
      if (data.type === 'reset') {
        active = data.id;
        stream.free();
        stream = recognizer.createStream();
        return;
      }
      if (active < 0 || data.id !== active) return;
      stream.acceptWaveform(data.rate, data.samples);
      while (recognizer.isReady(stream)) {
        recognizer.decode(stream);
        const text = normalizeAddress(String(recognizer.getResult(stream).text || '').trim());
        const final = recognizer.isEndpoint(stream);
        if (text) self.postMessage({ type: 'result', id: active, text, final });
        if (final) {
          if (text) active = -1;
          recognizer.reset(stream);
          break;
        }
      }
    } catch {
      self.postMessage({ type: 'error' });
    }
  };
  self.postMessage({ type: 'ready' });
}
void init().catch(() => self.postMessage({ type: 'error' }));
