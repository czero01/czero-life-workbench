import type { IncomingMessage, ServerResponse } from 'node:http';
import { ZodError, z } from 'zod';
import {
  FeishuSyncConfigPatchSchema,
  FeishuSyncError,
  type FeishuSyncManager
} from '../sync/index.js';
import {
  assertLocalOrLanRequest,
  assertLoopbackRequest,
  isLoopbackRemoteAddress,
  readJsonBody
} from './http-utils.js';

export interface HandleSyncApiRequestParams {
  req: IncomingMessage;
  res: ServerResponse;
  pathname: string;
  method: string;
  searchParams: URLSearchParams;
  syncManager: FeishuSyncManager;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
}

const PushBodySchema = z
  .object({
    force: z.boolean().optional(),
    masterPassword: z.string().max(256).optional()
  })
  .optional();

const PullBodySchema = z
  .object({
    force: z.boolean().optional(),
    masterPassword: z.string().max(256).optional(),
    resolveVaultConflict: z.enum(['merge', 'remote', 'local']).optional()
  })
  .optional();

const SyncAlignBodySchema = z
  .object({
    masterPassword: z.string().max(256).optional()
  })
  .optional();

const ApplySecretsBodySchema = z
  .object({
    masterPassword: z.string().max(256).optional()
  })
  .optional();

function sendSyncJson(
  res: ServerResponse,
  statusCode: number,
  data: unknown
): void {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, private, max-age=0',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(JSON.stringify(data));
}

function sendSyncError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
  details?: Record<string, unknown>
): void {
  sendSyncJson(res, statusCode, {
    ok: false,
    error: {
      code,
      message,
      ...(details ? { details } : {})
    }
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderOAuthCallbackHtml(params: { ok: boolean; title: string; message: string }): string {
  const safeTitle = escapeHtml(params.title);
  const safeMessage = escapeHtml(params.message);
  const payloadJson = JSON.stringify({
    type: 'czero-feishu-oauth-done',
    ok: params.ok,
    message: params.message
  });

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeTitle} · C-Zero LifeOS</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f6f6f3; color: #191d23; padding: 24px; }
    .card { max-width: 440px; width: 100%; background: #fff; border-radius: 20px; padding: 28px; box-shadow: 0 18px 48px rgba(18, 24, 34, 0.08); border: 1px solid rgba(25, 29, 35, 0.08); }
    .badge { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: ${params.ok ? '#e7f7ef' : '#fdecec'}; color: ${params.ok ? '#137952' : '#c62828'}; }
    h1 { margin: 14px 0 8px; font-size: 20px; }
    p { margin: 0 0 20px; color: #545d69; line-height: 1.6; font-size: 14px; }
    a { display: inline-block; text-decoration: none; background: #191d23; color: #fff; padding: 10px 18px; border-radius: 12px; font-size: 14px; font-weight: 500; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">${params.ok ? '✓ 飞书授权已完成' : '✕ 飞书授权未完成'}</span>
    <h1>${safeTitle}</h1>
    <p>${safeMessage}</p>
    <a href="/#feishu-sync">返回工作台设置</a>
  </div>
  <script>
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(${payloadJson}, window.location.origin);
        setTimeout(() => window.close(), 1200);
      } else {
        setTimeout(() => { window.location.href = '/#feishu-sync'; }, 1800);
      }
    } catch (_) {}
  </script>
</body>
</html>`;
}

export async function handleSyncApiRequest(
  params: HandleSyncApiRequestParams
): Promise<boolean> {
  const { req, res, pathname, method, searchParams, syncManager, resolveRemoteAddress } = params;

  if (!pathname.startsWith('/api/sync/feishu')) {
    return false;
  }

  const isOAuthCallback = method === 'GET' && pathname === '/api/sync/feishu/oauth/callback';
  const isOAuthStart = method === 'POST' && pathname === '/api/sync/feishu/oauth/start';

  // OAuth callback and OAuth start MUST remain strictly loopback-only because Feishu's
  // configured redirect URI always points to http://127.0.0.1:<port>/api/sync/feishu/oauth/callback.
  // All other Feishu sync routes (status, push, pull, sync, config, storage) are available on private LAN.
  let requestAccess: { isLoopback: boolean; isLan: boolean } = {
    isLoopback: true,
    isLan: false
  };

  if (isOAuthCallback) {
    // Top-level OAuth redirect from accounts.feishu.cn legitimately carries Sec-Fetch-Site: cross-site;
    // still enforce strict loopback IP + single-use cryptographic state token validation.
    const remoteIp = resolveRemoteAddress ? resolveRemoteAddress(req) : req.socket?.remoteAddress;
    if (!isLoopbackRemoteAddress(remoteIp)) {
      sendSyncError(
        res,
        403,
        'LOOPBACK_ONLY',
        '飞书 OAuth 授权回调仅允许本机回环访问（127.0.0.1 / ::1），请在电脑浏览器完成首次授权。'
      );
      return true;
    }
  } else if (isOAuthStart) {
    const loopback = assertLoopbackRequest(req, { resolveRemoteAddress });
    if (!loopback.ok) {
      sendSyncError(
        res,
        loopback.status,
        loopback.code,
        loopback.code === 'LOOPBACK_ONLY'
          ? '飞书首次 OAuth 授权回调固定指向本机 127.0.0.1，请在电脑浏览器打开工作台完成首次授权；授权完成后手机端可直接查看状态并同步。'
          : loopback.message
      );
      return true;
    }
  } else {
    const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendSyncError(res, access.status, access.code, access.message);
      return true;
    }
    requestAccess = { isLoopback: access.isLoopback, isLan: access.isLan };
  }

  try {
    // GET /api/sync/feishu/status
    if (method === 'GET' && pathname === '/api/sync/feishu/status') {
      const snapshot = await syncManager.getStatus({ includeLocalEstimate: true });
      sendSyncJson(res, 200, { ok: true, ...snapshot, requestAccess });
      return true;
    }

    // PUT /api/sync/feishu/config
    if (method === 'PUT' && pathname === '/api/sync/feishu/config') {
      const body = await readJsonBody(req);
      const parsed = FeishuSyncConfigPatchSchema.safeParse(body);
      if (!parsed.success) {
        sendSyncError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message ?? '飞书同步配置校验失败。', {
          issues: parsed.error.issues
        });
        return true;
      }
      const snapshot = await syncManager.updateConfig(parsed.data);
      sendSyncJson(res, 200, { ok: true, ...snapshot });
      return true;
    }

    // POST /api/sync/feishu/oauth/start
    if (method === 'POST' && pathname === '/api/sync/feishu/oauth/start') {
      const hostHeader = String(req.headers.host ?? '');
      const hostname = hostHeader.split(':')[0] || '127.0.0.1';
      const safeHost = hostname === 'localhost' || hostname === '127.0.0.1' ? hostname : '127.0.0.1';
      const started = await syncManager.startOAuthFlow({ host: safeHost });
      sendSyncJson(res, 200, { ok: true, ...started });
      return true;
    }

    // GET /api/sync/feishu/oauth/callback
    if (isOAuthCallback) {
      const errorParam = searchParams.get('error');
      if (errorParam) {
        const desc = searchParams.get('error_description') || errorParam;
        res.writeHead(400, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(
          renderOAuthCallbackHtml({
            ok: false,
            title: '飞书授权已取消或被拒绝',
            message: `飞书返回：${desc}`
          })
        );
        return true;
      }

      const code = searchParams.get('code')?.trim() ?? '';
      const state = searchParams.get('state')?.trim() ?? '';
      if (!code || !state) {
        res.writeHead(400, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(
          renderOAuthCallbackHtml({
            ok: false,
            title: '缺少授权参数',
            message: '回调链接缺少 code 或 state，请返回工作台重新发起授权。'
          })
        );
        return true;
      }

      try {
        const snapshot = await syncManager.completeOAuthCallback({ code, state });
        const userLabel = snapshot.oauthUser?.name ? `（${snapshot.oauthUser.name}）` : '';
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(
          renderOAuthCallbackHtml({
            ok: true,
            title: `飞书云空间已连接${userLabel}`,
            message: '访问令牌与自动续期已就绪，此窗口将自动关闭并返回工作台。'
          })
        );
      } catch (err) {
        res.writeHead(400, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(
          renderOAuthCallbackHtml({
            ok: false,
            title: '完成飞书授权失败',
            message: err instanceof Error ? err.message : String(err)
          })
        );
      }
      return true;
    }

    // POST /api/sync/feishu/token/refresh
    if (method === 'POST' && pathname === '/api/sync/feishu/token/refresh') {
      const result = await syncManager.refreshTokenNow('manual');
      sendSyncJson(res, result.statusCode, result);
      return true;
    }

    // POST /api/sync/feishu/token/disconnect
    if (method === 'POST' && pathname === '/api/sync/feishu/token/disconnect') {
      const snapshot = await syncManager.disconnectOAuth();
      sendSyncJson(res, 200, { ok: true, ...snapshot });
      return true;
    }

    // POST /api/sync/feishu/storage/refresh
    if (method === 'POST' && pathname === '/api/sync/feishu/storage/refresh') {
      const result = await syncManager.refreshStorageSummary();
      sendSyncJson(res, result.statusCode, result);
      return true;
    }

    // POST /api/sync/feishu/push
    if (method === 'POST' && pathname === '/api/sync/feishu/push') {
      const body = await readJsonBody(req).catch(() => ({}));
      const parsed = PushBodySchema.parse(body);
      const result = await syncManager.push({
        force: parsed?.force,
        masterPassword: parsed?.masterPassword
      });
      sendSyncJson(res, result.statusCode, result);
      return true;
    }

    // POST /api/sync/feishu/pull
    if (method === 'POST' && pathname === '/api/sync/feishu/pull') {
      const body = await readJsonBody(req).catch(() => ({}));
      const parsed = PullBodySchema.parse(body);
      const result = await syncManager.pull({
        force: parsed?.force,
        masterPassword: parsed?.masterPassword,
        resolveVaultConflict: parsed?.resolveVaultConflict
      });
      sendSyncJson(res, result.statusCode, result);
      return true;
    }

    // POST /api/sync/feishu/sync
    if (method === 'POST' && pathname === '/api/sync/feishu/sync') {
      const body = await readJsonBody(req).catch(() => ({}));
      const parsed = SyncAlignBodySchema.parse(body);
      const result = await syncManager.syncAlign({
        masterPassword: parsed?.masterPassword
      });
      sendSyncJson(res, result.statusCode, result);
      return true;
    }

    // POST /api/sync/feishu/secrets/apply
    if (method === 'POST' && pathname === '/api/sync/feishu/secrets/apply') {
      const body = await readJsonBody(req).catch(() => ({}));
      const parsed = ApplySecretsBodySchema.parse(body);
      const result = await syncManager.applyPendingEncryptedSecrets(parsed?.masterPassword);
      sendSyncJson(res, result.statusCode, result);
      return true;
    }

    sendSyncError(res, 404, 'NOT_FOUND', `Sync endpoint ${method} ${pathname} not found.`);
    return true;
  } catch (err) {
    if (err instanceof FeishuSyncError) {
      sendSyncError(res, err.statusCode, err.code, err.message, err.details);
      return true;
    }
    if (err instanceof ZodError) {
      sendSyncError(res, 400, 'VALIDATION_ERROR', err.issues[0]?.message ?? err.message, {
        issues: err.issues
      });
      return true;
    }
    throw err;
  }
}
