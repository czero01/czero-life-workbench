import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertLocalOrLanRequest, readJsonBody, sendError, sendJson } from './http-utils.js';

let pending = 0;

// The caller supplies plain text only. No shell, arbitrary speaker, SSML, file path,
// audio upload or system audio playback. Temporary output lives outside the workbench.
export async function handleVoice(
  req: IncomingMessage,
  res: ServerResponse,
  options?: { resolveRemoteAddress?: (req: IncomingMessage) => string | undefined }
) {
  const access = assertLocalOrLanRequest(req, {
    resolveRemoteAddress: options?.resolveRemoteAddress
  });
  const local = process.platform === 'darwin' && access.ok;
  if (req.method === 'GET') return sendJson(res, 200, { native: local });
  if (
    !local ||
    req.method !== 'POST' ||
    req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
  ) {
    return sendError(res, 403, 'LOCAL_ONLY', 'Local speech synthesis is unavailable.');
  }
  const body = (await readJsonBody(req, 2048)) as { text?: unknown } | null;
  const text =
    typeof body?.text === 'string' ? body.text.replace(/[\[\]\u0000-\u001f]/g, ' ').trim() : '';
  if (!text || text.length > 180)
    return sendError(res, 400, 'INVALID_TEXT', 'Expected one short sentence.');
  if (pending >= 3) return sendError(res, 429, 'BUSY', 'Speech synthesis is busy.');
  pending++;
  let dir: string | undefined;
  const abort = new AbortController();
  const cancel = () => abort.abort();
  res.once('close', cancel);
  try {
    dir = await mkdtemp(path.join(tmpdir(), 'czero-voice-'));
    const output = path.join(dir, 'utterance.wav');
    await new Promise<void>((resolve, reject) => {
      const child = execFile(
        '/usr/bin/say',
        ['-v', 'Tingting', '-r', '190', '--file-format=WAVE', '--data-format=LEI16@22050', '-o', output],
        { timeout: 12000, signal: abort.signal },
        (err) => (err ? reject(err) : resolve())
      );
      child.stdin?.on('error', reject);
      child.stdin?.end(text);
    });
    const wave = await readFile(output);
    res.writeHead(200, {
      'Content-Type': 'audio/wav',
      'Cache-Control': 'no-store',
      'Content-Length': wave.length
    });
    res.end(wave);
  } catch {
    if (!res.destroyed) sendError(res, 503, 'VOICE_UNAVAILABLE', 'Local voice unavailable.');
  } finally {
    pending--;
    res.off('close', cancel);
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
