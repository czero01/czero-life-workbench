import type { IncomingMessage, ServerResponse } from 'node:http';
import { SpaceOperationError } from '../schema/index.js';

export const MAX_JSON_BODY_BYTES = 1024 * 1024;
export const MAX_IMPORT_BODY_BYTES = 10 * 1024 * 1024;

export function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
    ...(statusCode === 413 ? { Connection: 'close' } : {})
  });
  res.end(body);
}

export function sendError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>
): void {
  sendJson(res, statusCode, {
    ok: false,
    error: {
      code,
      message,
      ...(extra ?? {})
    }
  });
}

export async function readJsonBody(
  req: IncomingMessage,
  maxBytes: number = MAX_JSON_BODY_BYTES
): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        const limitLabel =
          maxBytes >= 1024 * 1024
            ? `${Math.round(maxBytes / (1024 * 1024))}MB`
            : `${maxBytes}B`;
        chunks.length = 0;
        fail(
          new SpaceOperationError(
            'PAYLOAD_TOO_LARGE',
            `Request body exceeds ${limitLabel} limit.`,
            { statusCode: 413 }
          )
        );
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(
          new SpaceOperationError(
            'INVALID_JSON',
            `Invalid JSON request body: ${err instanceof Error ? err.message : String(err)}`,
            { statusCode: 400 }
          )
        );
      }
    });

    req.on('error', (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

export function isLoopbackRemoteAddress(remoteAddress?: string | null): boolean {
  if (!remoteAddress || typeof remoteAddress !== 'string') {
    return false;
  }
  const normalized = remoteAddress.trim().toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  );
}

export function parseListQueryParam(
  searchParams: URLSearchParams,
  ...keys: string[]
): string[] | undefined {
  const items: string[] = [];
  for (const key of keys) {
    const values = searchParams.getAll(key);
    for (const raw of values) {
      for (const part of raw.split(',')) {
        const trimmed = part.trim();
        if (trimmed) {
          items.push(trimmed);
        }
      }
    }
  }
  if (items.length === 0) return undefined;
  return Array.from(new Set(items));
}

export function parseOptionalIntQueryParam(
  searchParams: URLSearchParams,
  key: string
): number | undefined {
  const raw = searchParams.get(key);
  if (raw === null || raw.trim() === '') return undefined;
  if (!/^-?\d+$/.test(raw.trim())) {
    throw new SpaceOperationError(
      'VALIDATION_ERROR',
      `Query parameter "${key}" must be an integer.`,
      { statusCode: 400 }
    );
  }
  return Number.parseInt(raw.trim(), 10);
}
