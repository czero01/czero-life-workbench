import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { safeIdSchema } from '../schema/index.js';
import type { UpdaterManager } from '../updater/index.js';
import {
  assertLocalOrLanRequest,
  assertLoopbackRequest,
  readJsonBody,
  sendError,
  sendJson
} from './http-utils.js';

export interface UpdaterRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  pathname: string;
  updaterManager: UpdaterManager;
  ensureInitializedSpace: () => Promise<void>;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
}

const PreferencesPatchSchema = z.object({
  telemetryEnabled: z.boolean().optional(),
  autoUpdateEnabled: z.boolean().optional()
});

const DismissNoticeSchema = z.object({
  releaseVersion: z.string().trim().max(64).nullable().optional(),
  announcementId: z.string().trim().max(80).nullable().optional(),
  acknowledgeLastUpdate: z.boolean().optional(),
  markBuiltinPluginsSeen: z.boolean().optional()
});

const PluginInstallOptionsSchema = z.object({
  enableOnFirstInstall: z.boolean().optional()
});

export async function handleUpdaterApiRequest(
  ctx: UpdaterRouteContext
): Promise<boolean> {
  const {
    req,
    res,
    method,
    pathname,
    updaterManager,
    ensureInitializedSpace,
    resolveRemoteAddress
  } = ctx;

  if (pathname !== '/api/updater' && !pathname.startsWith('/api/updater/')) {
    return false;
  }

  // GET /api/updater/status (accessible to local desktop & LAN mobile in read-only mode)
  if (method === 'GET' && pathname === '/api/updater/status') {
    const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }
    const status = await updaterManager.getStatus();
    sendJson(res, 200, {
      ok: true,
      canMutate: access.isLoopback,
      status
    });
    return true;
  }

  // All mutating updater operations require host loopback (127.0.0.1 / ::1)
  const loopback = assertLoopbackRequest(req, { resolveRemoteAddress });
  if (!loopback.ok) {
    sendError(res, loopback.status, loopback.code, loopback.message);
    return true;
  }

  // POST /api/updater/check
  if (method === 'POST' && pathname === '/api/updater/check') {
    const status = await updaterManager.checkForUpdates();
    sendJson(res, 200, { ok: true, canMutate: true, status });
    void updaterManager.triggerBackgroundStageIfEligible(status);
    return true;
  }

  // PATCH /api/updater/preferences
  if (method === 'PATCH' && pathname === '/api/updater/preferences') {
    const raw = await readJsonBody(req);
    const parsed = PreferencesPatchSchema.safeParse(raw);
    if (!parsed.success) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
      );
      return true;
    }
    const status = await updaterManager.updatePreferences(parsed.data);
    sendJson(res, 200, { ok: true, canMutate: true, status });
    return true;
  }

  // POST /api/updater/dismiss
  if (method === 'POST' && pathname === '/api/updater/dismiss') {
    const raw = await readJsonBody(req);
    const parsed = DismissNoticeSchema.safeParse(raw);
    if (!parsed.success) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
      );
      return true;
    }
    const status = await updaterManager.dismissNotice(parsed.data);
    sendJson(res, 200, { ok: true, canMutate: true, status });
    return true;
  }

  // POST /api/updater/apply
  if (method === 'POST' && pathname === '/api/updater/apply') {
    await ensureInitializedSpace();
    const outcome = await updaterManager.applyWorkbenchUpdate();
    const status = await updaterManager.getStatus();
    sendJson(res, 200, {
      ...outcome,
      status
    });
    return true;
  }

  // POST /api/updater/plugins/:id/install
  const pluginInstallMatch = /^\/api\/updater\/plugins\/([^/]+)\/install$/.exec(pathname);
  if (method === 'POST' && pluginInstallMatch) {
    const idCheck = safeIdSchema.safeParse(pluginInstallMatch[1]);
    if (!idCheck.success) {
      sendError(res, 400, 'INVALID_PLUGIN_ID', '非法的官方插件 ID 格式。');
      return true;
    }
    const raw = await readJsonBody(req);
    const parsed = PluginInstallOptionsSchema.safeParse(raw ?? {});
    await ensureInitializedSpace();
    const outcome = await updaterManager.installOfficialPlugin(
      idCheck.data,
      parsed.success ? parsed.data : undefined
    );
    const status = await updaterManager.getStatus();
    sendJson(res, 200, {
      ...outcome,
      status
    });
    return true;
  }

  sendError(res, 404, 'NOT_FOUND', `Unknown updater endpoint: ${method} ${pathname}`);
  return true;
}
