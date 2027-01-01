import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { MemberAccountManager } from '../member/index.js';
import type { UpdaterManager } from '../updater/index.js';
import {
  assertLocalOrLanRequest,
  assertLoopbackRequest,
  readJsonBody,
  sendError,
  sendJson
} from './http-utils.js';

export interface MemberRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  pathname: string;
  searchParams: URLSearchParams;
  memberAccountManager: MemberAccountManager;
  updaterManager?: UpdaterManager;
  ensureInitializedSpace: () => Promise<void>;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
}

const SendCodeSchema = z.object({
  target: z.string().trim().min(1).max(120),
  channel: z.enum(['EMAIL', 'SMS']).optional()
});

const VerifyLoginSchema = z.object({
  target: z.string().trim().min(1).max(120),
  code: z.string().trim().min(4).max(12),
  channel: z.enum(['EMAIL', 'SMS']).optional()
});

const RedeemTrialSchema = z.object({
  code: z.string().trim().min(1).max(64)
});

export async function handleMemberApiRequest(
  ctx: MemberRouteContext
): Promise<boolean> {
  const {
    req,
    res,
    method,
    pathname,
    searchParams,
    memberAccountManager,
    updaterManager,
    ensureInitializedSpace,
    resolveRemoteAddress
  } = ctx;

  if (pathname !== '/api/member' && !pathname.startsWith('/api/member/')) {
    return false;
  }

  // GET /api/member/status (readable by local desktop & LAN mobile; zero secrets exposed)
  if (method === 'GET' && pathname === '/api/member/status') {
    const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }
    const refresh =
      searchParams.get('refresh') === '1' || searchParams.get('refresh') === 'true';
    const status = await memberAccountManager.getStatus({ refresh });
    sendJson(res, 200, {
      ok: true,
      canMutate: access.isLoopback,
      status
    });
    return true;
  }

  // All mutating auth operations require host loopback (127.0.0.1 / ::1)
  const loopback = assertLoopbackRequest(req, { resolveRemoteAddress });
  if (!loopback.ok) {
    sendError(res, loopback.status, loopback.code, loopback.message);
    return true;
  }

  // POST /api/member/auth/send-code
  if (method === 'POST' && pathname === '/api/member/auth/send-code') {
    const raw = await readJsonBody(req);
    const parsed = SendCodeSchema.safeParse(raw);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', '请输入有效的邮箱地址或 11 位手机号');
      return true;
    }
    const outcome = await memberAccountManager.sendCode(
      parsed.data.target,
      parsed.data.channel
    );
    sendJson(res, 200, outcome);
    return true;
  }

  // POST /api/member/auth/verify
  if (method === 'POST' && pathname === '/api/member/auth/verify') {
    const raw = await readJsonBody(req);
    const parsed = VerifyLoginSchema.safeParse(raw);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', '请输入账号和 6 位验证码');
      return true;
    }
    await ensureInitializedSpace();
    const status = await memberAccountManager.verifyLogin(
      parsed.data.target,
      parsed.data.code,
      parsed.data.channel
    );
    const updaterStatus = updaterManager
      ? await updaterManager.getStatus().catch(() => null)
      : null;
    sendJson(res, 200, {
      ok: true,
      canMutate: true,
      status,
      ...(updaterStatus ? { updaterStatus } : {})
    });
    return true;
  }

  // POST /api/member/auth/redeem
  if (method === 'POST' && pathname === '/api/member/auth/redeem') {
    const raw = await readJsonBody(req);
    const parsed = RedeemTrialSchema.safeParse(raw);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', '请输入有效的 3 天体验码');
      return true;
    }
    const outcome = await memberAccountManager.redeemTrialCode(parsed.data.code);
    const updaterStatus = updaterManager
      ? await updaterManager.getStatus().catch(() => null)
      : null;
    sendJson(res, 200, {
      ok: true,
      canMutate: true,
      plan: outcome.plan,
      durationDays: outcome.durationDays,
      expiresAt: outcome.expiresAt,
      status: outcome.status,
      ...(updaterStatus ? { updaterStatus } : {})
    });
    return true;
  }

  // POST /api/member/auth/logout
  if (method === 'POST' && pathname === '/api/member/auth/logout') {
    const status = await memberAccountManager.logout();
    const updaterStatus = updaterManager
      ? await updaterManager.getStatus().catch(() => null)
      : null;
    sendJson(res, 200, {
      ok: true,
      canMutate: true,
      status,
      ...(updaterStatus ? { updaterStatus } : {})
    });
    return true;
  }

  sendError(res, 404, 'NOT_FOUND', `Unknown member endpoint: ${method} ${pathname}`);
  return true;
}
