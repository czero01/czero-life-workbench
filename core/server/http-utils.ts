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

export function isLoopbackHostname(rawHostname?: string | null): boolean {
  if (!rawHostname || typeof rawHostname !== 'string') {
    return false;
  }
  let normalized = rawHostname.trim().toLowerCase();
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.slice(1, -1);
  }
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1'
  );
}

export type LoopbackCheckResult =
  | { ok: true }
  | {
      ok: false;
      status: 403;
      code: 'LOOPBACK_ONLY' | 'CROSS_SITE_FORBIDDEN';
      message: string;
    };

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function parseHostnameFromHostHeader(hostHeader: string): string | null {
  try {
    const parsed = new URL(`http://${hostHeader.trim()}`);
    return parsed.hostname;
  } catch {
    return null;
  }
}

/**
 * Enforces strict loopback-only + anti-CSRF / anti-DNS-rebinding guarantees for
 * host-local endpoints (e.g. `/api/vault/*`, local admin & filesystem routes).
 */
export function assertLoopbackRequest(
  req: IncomingMessage,
  options?: {
    resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  }
): LoopbackCheckResult {
  const remoteAddress = options?.resolveRemoteAddress
    ? options.resolveRemoteAddress(req)
    : req.socket?.remoteAddress;

  if (!isLoopbackRemoteAddress(remoteAddress)) {
    return {
      ok: false,
      status: 403,
      code: 'LOOPBACK_ONLY',
      message:
        '此接口仅允许本机回环访问（127.0.0.1 / ::1），已拒绝来自局域网或外部网络的请求。'
    };
  }

  // If behind a reverse proxy forwarding external clients onto 127.0.0.1, reject non-loopback hops
  const xff = firstHeaderValue(req.headers['x-forwarded-for']);
  if (xff && xff.trim().length > 0) {
    const hops = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (hops.some((hop) => !isLoopbackRemoteAddress(hop))) {
      return {
        ok: false,
        status: 403,
        code: 'LOOPBACK_ONLY',
        message: '检测到非本机代理转发请求，已拒绝访问本机专属接口。'
      };
    }
  }

  const secFetchSite = firstHeaderValue(req.headers['sec-fetch-site'])
    ?.trim()
    .toLowerCase();
  if (secFetchSite === 'cross-site') {
    return {
      ok: false,
      status: 403,
      code: 'CROSS_SITE_FORBIDDEN',
      message: '已拦截跨站请求（Sec-Fetch-Site: cross-site）。'
    };
  }

  const originHeader = firstHeaderValue(req.headers.origin)?.trim();
  if (originHeader) {
    let originHostname: string | null = null;
    try {
      originHostname = new URL(originHeader).hostname;
    } catch {
      originHostname = null;
    }
    if (!originHostname || !isLoopbackHostname(originHostname)) {
      return {
        ok: false,
        status: 403,
        code: 'CROSS_SITE_FORBIDDEN',
        message: '仅允许来自本机回环来源（localhost / 127.0.0.1 / [::1]）的请求。'
      };
    }
  }

  const hostHeader = firstHeaderValue(req.headers.host)?.trim();
  if (hostHeader) {
    const hostHostname = parseHostnameFromHostHeader(hostHeader);
    if (!hostHostname || !isLoopbackHostname(hostHostname)) {
      return {
        ok: false,
        status: 403,
        code: 'LOOPBACK_ONLY',
        message: 'Host 头必须是本机回环地址（localhost / 127.0.0.1 / [::1]）。'
      };
    }
  }

  return { ok: true };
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
