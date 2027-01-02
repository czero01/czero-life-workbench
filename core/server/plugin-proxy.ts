import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PluginManager } from '../plugins/index.js';
import { SpaceOperationError } from '../schema/index.js';
import {
  isLocalOrLanHostname,
  isLocalOrLanRemoteAddress,
  sendError
} from './http-utils.js';

export const PROXY_TOKEN_QUERY_PARAM = '_czp';
export const PROXY_TOKEN_HEADER = 'x-czero-proxy-token';

const MAX_PROXY_REQ_BYTES = 10 * 1024 * 1024;
const PROXY_CONNECT_TIMEOUT_MS = 30_000;

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
  'accept-encoding',
  'origin',
  'referer',
  'sec-fetch-site',
  'sec-fetch-mode',
  'sec-fetch-dest',
  'sec-fetch-user',
  'x-czero-vault-session',
  'x-czero-plugin-token',
  PROXY_TOKEN_HEADER
]);

const STRIP_UPSTREAM_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'content-encoding',
  'x-frame-options',
  'set-cookie',
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-allow-credentials',
  'access-control-expose-headers'
]);

const REWRITE_HTML_ATTR_RE =
  /(\b(?:src|href|action|poster)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi;

const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s'"]+))\s*\)/gi;

export function createProxySessionToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function isValidProxyToken(
  expected: string,
  candidate: string | null | undefined
): boolean {
  if (!expected || !candidate) return false;
  const a = Buffer.from(expected, 'utf-8');
  const b = Buffer.from(candidate, 'utf-8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function parseHostnameFromHostHeader(hostHeader: string): string | null {
  try {
    return new URL(`http://${hostHeader.trim()}`).hostname;
  } catch {
    return null;
  }
}

function stripFrameAncestorsFromCsp(csp: string): string {
  return csp
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !/^frame-ancestors\b/i.test(part))
    .join('; ');
}

function appendProxyTokenQuery(urlStr: string, proxyToken?: string): string {
  if (!proxyToken) return urlStr;
  const hashIdx = urlStr.indexOf('#');
  const beforeHash = hashIdx >= 0 ? urlStr.slice(0, hashIdx) : urlStr;
  const hashPart = hashIdx >= 0 ? urlStr.slice(hashIdx) : '';
  const queryIdx = beforeHash.indexOf('?');
  const pathPart = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash;
  const rawQuery = queryIdx >= 0 ? beforeHash.slice(queryIdx + 1) : '';
  const params = new URLSearchParams(rawQuery);
  if (params.get(PROXY_TOKEN_QUERY_PARAM) !== proxyToken) {
    params.set(PROXY_TOKEN_QUERY_PARAM, proxyToken);
  }
  const nextQuery = params.toString();
  return `${pathPart}${nextQuery ? `?${nextQuery}` : ''}${hashPart}`;
}

/**
 * Rewrites a root-relative URL (`/api/...`, `/assets/...`) or an explicit upstream-origin
 * URL (`http://127.0.0.1:8766/...`) into the plugin's same-origin proxy mount (`/api/plugins/<id>/proxy/...`).
 * Preserves external URLs, protocol-relative URLs, hash-only URLs, `data:`/`blob:`, and `/api/plugin-sdk/`.
 */
export function rewriteProxiedUrl(
  rawUrl: string,
  proxyBase: string,
  upstreamOrigin: string,
  proxyToken?: string
): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return rawUrl;
  if (
    trimmed.startsWith('#') ||
    trimmed.startsWith('//') ||
    /^(?:data|blob|mailto|tel|javascript|about):/i.test(trimmed)
  ) {
    return rawUrl;
  }

  const normalizedBase = proxyBase.replace(/\/+$/, '');

  // Keep workbench shared offline SDK untouched so plugins can still load CZeroChart/CZeroJarvis
  if (trimmed === '/api/plugin-sdk' || trimmed.startsWith('/api/plugin-sdk/')) {
    return rawUrl;
  }

  if (trimmed === normalizedBase || trimmed.startsWith(`${normalizedBase}/`)) {
    return appendProxyTokenQuery(trimmed, proxyToken);
  }

  if (trimmed.startsWith('/')) {
    return appendProxyTokenQuery(`${normalizedBase}${trimmed}`, proxyToken);
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin === upstreamOrigin) {
        return appendProxyTokenQuery(
          `${normalizedBase}${parsed.pathname}${parsed.search}${parsed.hash}`,
          proxyToken
        );
      }
    } catch {
      return rawUrl;
    }
  }

  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
    return rawUrl;
  }

  // Relative path (e.g. `./assets/app.js` or `assets/app.js`) resolves under the
  // `/api/plugins/:id/proxy/` base URL; attach `_czp` so opaque-origin CORS checks pass.
  return appendProxyTokenQuery(trimmed, proxyToken);
}

export function rewriteProxiedCss(
  css: string,
  options: { proxyBase: string; upstreamOrigin: string; proxyToken?: string }
): string {
  const { proxyBase, upstreamOrigin, proxyToken } = options;
  return css.replace(CSS_URL_RE, (full, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
    const raw = dq ?? sq ?? bare ?? '';
    const next = rewriteProxiedUrl(raw, proxyBase, upstreamOrigin, proxyToken);
    if (next === raw) return full;
    if (dq !== undefined) return `url("${next}")`;
    if (sq !== undefined) return `url('${next}')`;
    return `url(${next})`;
  });
}

export function buildProxyBootstrapScript(options: {
  proxyBase: string;
  proxyToken: string;
  upstreamOrigin: string;
}): string {
  const safeJson = (val: string) => JSON.stringify(val).replace(/<\//g, '<\\/');
  const baseLiteral = safeJson(options.proxyBase.replace(/\/+$/, ''));
  const tokenLiteral = safeJson(options.proxyToken);
  const upstreamLiteral = safeJson(options.upstreamOrigin);

  return `(function(){
  if (window.__czeroProxyBootstrapInstalled) return;
  window.__czeroProxyBootstrapInstalled = true;
  var PROXY_BASE = ${baseLiteral};
  var PROXY_TOKEN = ${tokenLiteral};
  var UPSTREAM_ORIGIN = ${upstreamLiteral};
  var TOKEN_PARAM = ${safeJson(PROXY_TOKEN_QUERY_PARAM)};
  var HOST_ORIGIN = '';
  try { HOST_ORIGIN = new URL(window.location.href).origin; } catch (_) {}

  function createMemoryStorage() {
    var store = Object.create(null);
    return {
      get length() { return Object.keys(store).length; },
      key: function(i) { var keys = Object.keys(store); return i >= 0 && i < keys.length ? keys[i] : null; },
      getItem: function(k) { var key = String(k); return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null; },
      setItem: function(k, v) { store[String(k)] = String(v); },
      removeItem: function(k) { delete store[String(k)]; },
      clear: function() { store = Object.create(null); }
    };
  }
  function ensureSafeStorage(name) {
    try {
      var s = window[name];
      if (s) { s.getItem('__cz_probe__'); return; }
    } catch (_) {}
    try {
      Object.defineProperty(window, name, {
        value: createMemoryStorage(),
        configurable: true,
        writable: true
      });
    } catch (_) {}
  }
  ensureSafeStorage('localStorage');
  ensureSafeStorage('sessionStorage');

  if (window.history) {
    ['pushState', 'replaceState'].forEach(function(method) {
      var orig = window.history[method];
      if (typeof orig !== 'function') return;
      window.history[method] = function(state, title, url) {
        try {
          return orig.call(this, state, title, url);
        } catch (err) {
          if (typeof url === 'string') {
            var hashIdx = url.indexOf('#');
            if (hashIdx >= 0) {
              var nextHash = url.slice(hashIdx);
              if (window.location.hash !== nextHash) {
                try { window.location.hash = nextHash; } catch (_) {}
              }
              return;
            }
          }
          if (err && (err.name === 'SecurityError' || /insecure|origin/i.test(String(err.message || '')))) {
            return;
          }
          throw err;
        }
      };
    });
  }

  function withToken(urlStr) {
    if (!PROXY_TOKEN) return urlStr;
    var hashIdx = urlStr.indexOf('#');
    var beforeHash = hashIdx >= 0 ? urlStr.slice(0, hashIdx) : urlStr;
    var hashPart = hashIdx >= 0 ? urlStr.slice(hashIdx) : '';
    var qIdx = beforeHash.indexOf('?');
    var pathPart = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash;
    var rawQuery = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : '';
    var params = new URLSearchParams(rawQuery);
    if (params.get(TOKEN_PARAM) !== PROXY_TOKEN) {
      params.set(TOKEN_PARAM, PROXY_TOKEN);
    }
    var qs = params.toString();
    return pathPart + (qs ? '?' + qs : '') + hashPart;
  }

  function toAbs(pathWithQuery) {
    return (HOST_ORIGIN && HOST_ORIGIN !== 'null' ? HOST_ORIGIN : '') + pathWithQuery;
  }

  function rewriteUrl(raw) {
    if (typeof raw !== 'string') return raw;
    var trimmed = raw.trim();
    if (!trimmed || trimmed.charAt(0) === '#' || trimmed.slice(0, 2) === '//') return raw;
    if (/^(?:data|blob|mailto|tel|javascript|about):/i.test(trimmed)) return raw;
    if (trimmed === '/api/plugin-sdk' || trimmed.indexOf('/api/plugin-sdk/') === 0) return raw;
    if (trimmed === PROXY_BASE || trimmed.indexOf(PROXY_BASE + '/') === 0) {
      return toAbs(withToken(trimmed));
    }
    if (trimmed.charAt(0) === '/') {
      return toAbs(withToken(PROXY_BASE + trimmed));
    }
    if (/^https?:\\/\\//i.test(trimmed)) {
      try {
        var parsed = new URL(trimmed);
        if (parsed.origin === UPSTREAM_ORIGIN) {
          return toAbs(withToken(PROXY_BASE + parsed.pathname + parsed.search + parsed.hash));
        }
        if (HOST_ORIGIN && HOST_ORIGIN !== 'null' && parsed.origin === HOST_ORIGIN) {
          if (parsed.pathname === '/api/plugin-sdk' || parsed.pathname.indexOf('/api/plugin-sdk/') === 0) {
            return raw;
          }
          if (parsed.pathname === PROXY_BASE || parsed.pathname.indexOf(PROXY_BASE + '/') === 0) {
            return toAbs(withToken(parsed.pathname + parsed.search + parsed.hash));
          }
          return toAbs(withToken(PROXY_BASE + parsed.pathname + parsed.search + parsed.hash));
        }
      } catch (_) {}
      return raw;
    }
    try {
      var resolved = new URL(trimmed, window.location.href);
      if (HOST_ORIGIN && HOST_ORIGIN !== 'null' && resolved.origin === HOST_ORIGIN) {
        if (resolved.pathname === PROXY_BASE || resolved.pathname.indexOf(PROXY_BASE + '/') === 0) {
          return toAbs(withToken(resolved.pathname + resolved.search + resolved.hash));
        }
      }
    } catch (_) {}
    return raw;
  }

  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch.bind(window);
    window.fetch = function(input, init) {
      if (typeof input === 'string') {
        return origFetch(rewriteUrl(input), init);
      }
      if (input instanceof URL) {
        return origFetch(rewriteUrl(input.href), init);
      }
      if (typeof Request !== 'undefined' && input instanceof Request) {
        var nextUrl = rewriteUrl(input.url);
        if (nextUrl !== input.url) {
          try {
            return origFetch(new Request(nextUrl, input), init);
          } catch (_) {
            return origFetch(nextUrl, init);
          }
        }
      }
      return origFetch(input, init);
    };
  }

  if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype && XMLHttpRequest.prototype.open) {
    var origXhrOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url) {
      var args = Array.prototype.slice.call(arguments);
      if (typeof url === 'string') {
        args[1] = rewriteUrl(url);
      } else if (url && typeof url.href === 'string') {
        args[1] = rewriteUrl(url.href);
      }
      return origXhrOpen.apply(this, args);
    };
  }

  if (typeof window.EventSource === 'function') {
    var OrigEventSource = window.EventSource;
    var PatchedEventSource = function(url, eventSourceInitDict) {
      var target = typeof url === 'string' ? rewriteUrl(url) : (url && typeof url.href === 'string' ? rewriteUrl(url.href) : url);
      return eventSourceInitDict !== undefined
        ? new OrigEventSource(target, eventSourceInitDict)
        : new OrigEventSource(target);
    };
    PatchedEventSource.prototype = OrigEventSource.prototype;
    PatchedEventSource.CONNECTING = OrigEventSource.CONNECTING;
    PatchedEventSource.OPEN = OrigEventSource.OPEN;
    PatchedEventSource.CLOSED = OrigEventSource.CLOSED;
    window.EventSource = PatchedEventSource;
  }

  function patchAttrProp(ctor, prop) {
    if (!ctor || !ctor.prototype) return;
    var desc = Object.getOwnPropertyDescriptor(ctor.prototype, prop);
    if (!desc || !desc.set || !desc.configurable) return;
    Object.defineProperty(ctor.prototype, prop, {
      configurable: true,
      enumerable: desc.enumerable,
      get: desc.get,
      set: function(val) {
        return desc.set.call(this, typeof val === 'string' ? rewriteUrl(val) : val);
      }
    });
  }
  patchAttrProp(typeof HTMLImageElement !== 'undefined' ? HTMLImageElement : null, 'src');
  patchAttrProp(typeof HTMLMediaElement !== 'undefined' ? HTMLMediaElement : null, 'src');
  patchAttrProp(typeof HTMLVideoElement !== 'undefined' ? HTMLVideoElement : null, 'poster');
  patchAttrProp(typeof HTMLSourceElement !== 'undefined' ? HTMLSourceElement : null, 'src');
  patchAttrProp(typeof HTMLScriptElement !== 'undefined' ? HTMLScriptElement : null, 'src');
  patchAttrProp(typeof HTMLLinkElement !== 'undefined' ? HTMLLinkElement : null, 'href');
  patchAttrProp(typeof HTMLIFrameElement !== 'undefined' ? HTMLIFrameElement : null, 'src');
  patchAttrProp(typeof HTMLAnchorElement !== 'undefined' ? HTMLAnchorElement : null, 'href');
  patchAttrProp(typeof HTMLFormElement !== 'undefined' ? HTMLFormElement : null, 'action');

  if (typeof Element !== 'undefined' && Element.prototype && Element.prototype.setAttribute) {
    var origSetAttr = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function(name, value) {
      var lower = String(name || '').toLowerCase();
      if ((lower === 'src' || lower === 'href' || lower === 'poster' || lower === 'action') && typeof value === 'string') {
        return origSetAttr.call(this, name, rewriteUrl(value));
      }
      return origSetAttr.call(this, name, value);
    };
  }
})();`;
}

function rewriteHtmlTagAttributes(
  htmlTag: string,
  options: { proxyBase: string; upstreamOrigin: string; proxyToken: string }
): string {
  return htmlTag.replace(
    REWRITE_HTML_ATTR_RE,
    (full, prefix: string, dq: string | undefined, sq: string | undefined) => {
      const raw = dq ?? sq ?? '';
      const next = rewriteProxiedUrl(
        raw,
        options.proxyBase,
        options.upstreamOrigin,
        options.proxyToken
      );
      if (next === raw) return full;
      return dq !== undefined ? `${prefix}"${next}"` : `${prefix}'${next}'`;
    }
  );
}

/**
 * Rewrites root-relative asset URLs inside proxied HTML documents and injects
 * the synchronous runtime proxy bootstrap into `<head>` so SPAs (Vite/React/Vue)
 * run cleanly inside the opaque-origin sandboxed iframe without touching workbench origin.
 */
export function rewriteProxiedHtml(
  html: string,
  options: { proxyBase: string; proxyToken: string; upstreamOrigin: string }
): string {
  const parts = html.split(/(<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>)/gi);
  const rewrittenParts = parts.map((segment) => {
    if (!segment) return segment;
    if (/^<script\b/i.test(segment)) {
      const openEnd = segment.indexOf('>');
      if (openEnd === -1) return segment;
      const openTag = segment.slice(0, openEnd + 1);
      const rest = segment.slice(openEnd + 1);
      return `${rewriteHtmlTagAttributes(openTag, options)}${rest}`;
    }
    if (/^<style\b/i.test(segment)) {
      const openEnd = segment.indexOf('>');
      const closeStart = segment.toLowerCase().lastIndexOf('</style>');
      if (openEnd === -1 || closeStart === -1) return segment;
      const openTag = segment.slice(0, openEnd + 1);
      const cssBody = segment.slice(openEnd + 1, closeStart);
      const closeTag = segment.slice(closeStart);
      return `${openTag}${rewriteProxiedCss(cssBody, options)}${closeTag}`;
    }
    return segment.replace(/<[a-zA-Z][^>]*>/g, (tag) => rewriteHtmlTagAttributes(tag, options));
  });

  const rewrittenHtml = rewrittenParts.join('');
  const bootstrapTag = `<script data-czero-proxy-bootstrap="1">${buildProxyBootstrapScript(options)}</script>`;

  if (/<head\b[^>]*>/i.test(rewrittenHtml)) {
    return rewrittenHtml.replace(/<head\b[^>]*>/i, (match) => `${match}${bootstrapTag}`);
  }
  if (/<html\b[^>]*>/i.test(rewrittenHtml)) {
    return rewrittenHtml.replace(/<html\b[^>]*>/i, (match) => `${match}<head>${bootstrapTag}</head>`);
  }
  return `${bootstrapTag}${rewrittenHtml}`;
}

async function readRawRequestBody(
  req: IncomingMessage,
  maxBytes: number
): Promise<Buffer> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        chunks.length = 0;
        fail(
          new SpaceOperationError(
            'PAYLOAD_TOO_LARGE',
            `Proxy request body exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit.`,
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
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

function applyProxyCorsHeaders(
  headers: Record<string, string>,
  req: IncomingMessage
): void {
  headers['Access-Control-Allow-Origin'] = '*';
  headers['Cross-Origin-Resource-Policy'] = 'cross-origin';
  headers['Access-Control-Expose-Headers'] =
    'Content-Type, Content-Disposition, Content-Range, Accept-Ranges, Content-Length';
  const reqMethod = firstHeaderValue(req.headers['access-control-request-method']);
  headers['Access-Control-Allow-Methods'] = reqMethod
    ? Array.from(
        new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', reqMethod.toUpperCase()])
      ).join(', ')
    : 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS';
  const reqHeaders = firstHeaderValue(req.headers['access-control-request-headers']);
  headers['Access-Control-Allow-Headers'] = reqHeaders || 'Content-Type, Authorization, X-Requested-With, Range';
}

export async function handlePluginProxyRequest(options: {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  pluginId: string;
  tail: string;
  searchParams: URLSearchParams;
  pluginManager: PluginManager;
  proxyToken: string;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  proxyFetch?: typeof fetch;
}): Promise<boolean> {
  const {
    req,
    res,
    method,
    pluginId,
    tail,
    searchParams,
    pluginManager,
    proxyToken,
    resolveRemoteAddress,
    proxyFetch
  } = options;

  // 1. Strict local/private-LAN network + Host check (prevents public internet / DNS rebinding)
  const remoteAddress = resolveRemoteAddress
    ? resolveRemoteAddress(req)
    : req.socket?.remoteAddress;
  if (!isLocalOrLanRemoteAddress(remoteAddress)) {
    sendError(
      res,
      403,
      'LAN_ONLY',
      '插件同源代理仅允许本机或私有局域网访问，已拒绝来自公网或外部网络的请求。'
    );
    return true;
  }

  const hostHeader = firstHeaderValue(req.headers.host)?.trim();
  if (hostHeader) {
    const hostHostname = parseHostnameFromHostHeader(hostHeader);
    if (!hostHostname || !isLocalOrLanHostname(hostHostname)) {
      sendError(res, 403, 'LAN_ONLY', 'Host 头必须是本机或私有局域网地址。');
      return true;
    }
  }

  // 2. Determine whether request carries the per-server ephemeral proxy session token
  //    (embedded only into HTML responses served to same-origin workbench iframes).
  const candidateToken =
    firstHeaderValue(req.headers[PROXY_TOKEN_HEADER])?.trim() ??
    searchParams.get(PROXY_TOKEN_QUERY_PARAM)?.trim() ??
    null;
  const hasValidToken = isValidProxyToken(proxyToken, candidateToken);

  const secFetchSite = firstHeaderValue(req.headers['sec-fetch-site'])?.trim().toLowerCase();
  const originHeader = firstHeaderValue(req.headers.origin)?.trim();
  if (!hasValidToken) {
    if (secFetchSite === 'cross-site') {
      sendError(res, 403, 'CROSS_SITE_FORBIDDEN', '已拦截未授权的跨站代理请求。');
      return true;
    }
    if (originHeader && originHeader !== 'null') {
      let originHost: string | null = null;
      try {
        originHost = new URL(originHeader).hostname;
      } catch {
        originHost = null;
      }
      if (!originHost || !isLocalOrLanHostname(originHost)) {
        sendError(res, 403, 'CROSS_SITE_FORBIDDEN', '仅允许来自本机或私有局域网来源的代理请求。');
        return true;
      }
    }
  }

  const plugin = await pluginManager.getPlugin(pluginId);
  if (!plugin) {
    sendError(res, 404, 'UNKNOWN_PLUGIN', `Plugin "${pluginId}" was not found.`);
    return true;
  }
  const ws = plugin.effectiveWorkspace;
  if (!plugin.enabled || !ws || ws.kind !== 'remote-url' || !ws.url) {
    sendError(
      res,
      400,
      'PROXY_UNAVAILABLE',
      `Plugin "${pluginId}" is not an enabled remote-url plugin.`
    );
    return true;
  }
  if (!ws.useProxy) {
    sendError(
      res,
      403,
      'PROXY_DISABLED',
      `Proxy mode is disabled for plugin "${pluginId}". Enable "useProxy" in plugin settings to use proxy routing.`
    );
    return true;
  }

  // Handle CORS preflight triggered by opaque-origin sandboxed iframe (`Origin: null`)
  // only when authenticated with the per-server proxy token.
  if (method === 'OPTIONS') {
    if (!hasValidToken) {
      sendError(res, 403, 'PROXY_TOKEN_REQUIRED', '缺少有效的代理会话令牌，已拒绝跨域预检请求。');
      return true;
    }
    const corsHeaders: Record<string, string> = {
      'Access-Control-Max-Age': '600'
    };
    applyProxyCorsHeaders(corsHeaders, req);
    res.writeHead(204, corsHeaders);
    res.end();
    return true;
  }

  const encodedPluginId = encodeURIComponent(pluginId);
  const proxyBase = `/api/plugins/${encodedPluginId}/proxy`;
  const upstreamBase = new URL(ws.url);
  const proxySuffix = tail === 'proxy' ? '' : tail.slice('proxy/'.length);
  const basePath = upstreamBase.pathname.endsWith('/')
    ? upstreamBase.pathname
    : `${upstreamBase.pathname}/`;
  const targetUrl = new URL(proxySuffix, `${upstreamBase.origin}${basePath}`);
  if (targetUrl.origin !== upstreamBase.origin) {
    sendError(
      res,
      403,
      'PROXY_ORIGIN_ESCAPE',
      'Proxy target path escaped the registered plugin origin.'
    );
    return true;
  }

  // Strip internal `_czp` token before forwarding query parameters to upstream
  const forwardedParams = new URLSearchParams(searchParams);
  forwardedParams.delete(PROXY_TOKEN_QUERY_PARAM);
  const queryStr = forwardedParams.toString();
  if (queryStr) {
    targetUrl.search = queryStr;
  }

  const forwardHeaders: Record<string, string> = {
    'accept-encoding': 'identity'
  };
  for (const [k, v] of Object.entries(req.headers)) {
    const lower = k.toLowerCase();
    if (HOP_BY_HOP_REQUEST_HEADERS.has(lower) || v === undefined) continue;
    forwardHeaders[k] = Array.isArray(v) ? v.join(', ') : v;
  }
  if (originHeader) {
    // Normalize `Origin: null` (opaque sandbox) or LAN origin to upstream's own origin
    forwardHeaders.origin = upstreamBase.origin;
  }

  const hasBody = method !== 'GET' && method !== 'HEAD';
  const bodyBuf = hasBody
    ? await readRawRequestBody(req, MAX_PROXY_REQ_BYTES)
    : undefined;

  const fetcher = proxyFetch ?? globalThis.fetch.bind(globalThis);
  const abortController = new AbortController();
  let connectTimedOut = false;
  const connectTimer = setTimeout(() => {
    connectTimedOut = true;
    abortController.abort();
  }, PROXY_CONNECT_TIMEOUT_MS);
  connectTimer.unref?.();

  const onResponseClose = () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  };
  res.on('close', onResponseClose);

  let upstreamRes: Response;
  try {
    upstreamRes = await fetcher(targetUrl.toString(), {
      method,
      headers: forwardHeaders,
      ...(bodyBuf && bodyBuf.length > 0 ? { body: new Uint8Array(bodyBuf) } : {}),
      redirect: 'manual',
      signal: abortController.signal
    });
  } catch (err) {
    clearTimeout(connectTimer);
    res.off('close', onResponseClose);
    if (res.writableEnded || res.destroyed) return true;
    const reason = connectTimedOut
      ? '连接超时（30s）'
      : err instanceof Error
        ? err.message
        : String(err);
    sendError(
      res,
      502,
      'PROXY_UPSTREAM_ERROR',
      `无法连接到插件外部服务（${upstreamBase.origin}）：${reason}`
    );
    return true;
  }
  clearTimeout(connectTimer);

  try {
    const contentType = (upstreamRes.headers.get('content-type') ?? '').toLowerCase();
    const hasContentEncoding = Boolean(upstreamRes.headers.get('content-encoding'));
    const isHtml = contentType.includes('text/html');
    const isCss = contentType.includes('text/css');
    const isSse = contentType.includes('text/event-stream');
    const isEmptyStatus = upstreamRes.status === 204 || upstreamRes.status === 304;
    const willRewriteBody = method !== 'HEAD' && !isEmptyStatus && (isHtml || isCss);

    const resHeaders: Record<string, string> = {};
    upstreamRes.headers.forEach((val, key) => {
      const lower = key.toLowerCase();
      if (STRIP_UPSTREAM_RESPONSE_HEADERS.has(lower)) return;
      if (lower === 'content-length' && (hasContentEncoding || willRewriteBody)) {
        return;
      }
      if (lower === 'content-security-policy') {
        const cleaned = stripFrameAncestorsFromCsp(val);
        if (cleaned) resHeaders[key] = cleaned;
        return;
      }
      if (lower === 'location') {
        try {
          const locUrl = new URL(val, targetUrl);
          if (locUrl.origin === upstreamBase.origin) {
            const rel = locUrl.pathname.replace(/^\/+/, '');
            const nextLoc = `${proxyBase}/${rel}${locUrl.search}${locUrl.hash}`;
            resHeaders[key] = hasValidToken
              ? appendProxyTokenQuery(nextLoc, proxyToken)
              : nextLoc;
            return;
          }
        } catch {
          // leave untouched
        }
      }
      resHeaders[key] = val;
    });

    if (hasValidToken) {
      applyProxyCorsHeaders(resHeaders, req);
    }

    if (method === 'HEAD') {
      await upstreamRes.body?.cancel?.().catch(() => undefined);
      res.writeHead(upstreamRes.status, resHeaders);
      res.end();
      return true;
    }

    if (willRewriteBody) {
      const rawText = await upstreamRes.text();
      const rewrittenText = isHtml
        ? rewriteProxiedHtml(rawText, {
            proxyBase,
            proxyToken,
            upstreamOrigin: upstreamBase.origin
          })
        : rewriteProxiedCss(rawText, {
            proxyBase,
            upstreamOrigin: upstreamBase.origin,
            proxyToken: hasValidToken ? proxyToken : undefined
          });
      const outBuf = Buffer.from(rewrittenText, 'utf-8');
      resHeaders['Content-Length'] = String(outBuf.byteLength);
      res.writeHead(upstreamRes.status, resHeaders);
      res.end(outBuf);
      return true;
    }

    // Stream SSE, video/audio Range chunks, JS/JSON, and binary assets without buffering
    if (isSse) {
      resHeaders['Cache-Control'] = 'no-cache, no-transform';
      resHeaders['X-Accel-Buffering'] = 'no';
      delete resHeaders['content-length'];
      delete resHeaders['Content-Length'];
    }

    res.writeHead(upstreamRes.status, resHeaders);
    if (isSse) {
      res.flushHeaders?.();
    }

    if (!upstreamRes.body) {
      res.end();
      return true;
    }

    const reader = upstreamRes.body.getReader();
    try {
      while (true) {
        if (res.writableEnded || res.destroyed) {
          await reader.cancel().catch(() => undefined);
          break;
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          const canContinue = res.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
          if (!canContinue && !res.writableEnded && !res.destroyed) {
            await new Promise<void>((resolve) => {
              const onDrain = () => {
                res.off('close', onDrain);
                resolve();
              };
              res.once('drain', onDrain);
              res.once('close', onDrain);
            });
          }
        }
      }
    } catch {
      await reader.cancel().catch(() => undefined);
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
    return true;
  } finally {
    res.off('close', onResponseClose);
  }
}
