import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ZodError, z } from 'zod';
import {
  NotificationError,
  NotificationDelaySchema,
  NotificationScheduleIdSchema,
  NotificationSendInputSchema,
  NotificationTestInputSchema,
  NotificationsConfigPatchSchema,
  type NotificationHub
} from '../notifications/index.js';
import { safeIdSchema } from '../schema/index.js';
import { assertLocalOrLanRequest, readJsonBody } from './http-utils.js';

const SendRequestSchema = NotificationSendInputSchema.extend({
  delayMs: NotificationDelaySchema.optional(),
  scheduleId: NotificationScheduleIdSchema.optional()
});

const CheckCountdownsInputSchema = z
  .object({
    packId: safeIdSchema.optional(),
    force: z.boolean().optional()
  })
  .optional();

export interface NotificationRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  pathname: string;
  notificationHub: NotificationHub;
  onConfigMutated?: () => void;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
}

function sendNotificationJson(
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

function sendNotificationError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
  details?: Record<string, unknown>
): void {
  sendNotificationJson(res, statusCode, {
    ok: false,
    error: {
      code,
      message,
      ...(details ? { details } : {})
    }
  });
}

export async function handleNotificationApiRequest(
  ctx: NotificationRouteContext
): Promise<boolean> {
  const { req, res, method, pathname, notificationHub, onConfigMutated, resolveRemoteAddress } =
    ctx;

  if (pathname !== '/api/notifications' && !pathname.startsWith('/api/notifications/')) {
    return false;
  }

  const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
  if (!access.ok) {
    sendNotificationError(res, access.status, access.code, access.message);
    return true;
  }

  try {
    // GET /api/notifications/status
    if (method === 'GET' && pathname === '/api/notifications/status') {
      const status = await notificationHub.getStatus();
      sendNotificationJson(res, 200, {
        ok: true,
        status
      });
      return true;
    }

    // PUT /api/notifications/config
    if (method === 'PUT' && pathname === '/api/notifications/config') {
      const raw = await readJsonBody(req);
      const parsed = NotificationsConfigPatchSchema.safeParse(raw ?? {});
      if (!parsed.success) {
        sendNotificationError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
          { issues: parsed.error.issues }
        );
        return true;
      }
      const status = await notificationHub.updateConfig(parsed.data);
      onConfigMutated?.();
      sendNotificationJson(res, 200, {
        ok: true,
        status
      });
      return true;
    }

    // POST /api/notifications/test
    if (method === 'POST' && pathname === '/api/notifications/test') {
      const raw = await readJsonBody(req);
      const parsed = NotificationTestInputSchema.safeParse(raw ?? {});
      if (!parsed.success) {
        sendNotificationError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
          { issues: parsed.error.issues }
        );
        return true;
      }
      const result = await notificationHub.testChannel(parsed.data);
      const status = await notificationHub.getStatus();
      sendNotificationJson(res, 200, {
        ...result,
        status
      });
      return true;
    }

    // POST /api/notifications/send
    if (method === 'POST' && pathname === '/api/notifications/send') {
      const raw = await readJsonBody(req);
      const parsed = SendRequestSchema.safeParse(raw ?? {});
      if (!parsed.success) {
        sendNotificationError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
          { issues: parsed.error.issues }
        );
        return true;
      }
      const { delayMs, scheduleId, ...input } = parsed.data;
      if (delayMs !== undefined) {
        const schedule = notificationHub.scheduleNotification({
          scheduleId: `manual:${scheduleId ?? randomUUID()}`, delayMs, input: { ...input, source: 'manual' }
        });
        sendNotificationJson(res, 200, { ok: true, scheduled: true, schedule });
        return true;
      }
      const result = await notificationHub.send(input);
      sendNotificationJson(res, 200, result);
      return true;
    }

    // Match the deadline shown to the user so a stale page cannot cancel a rescheduled task.
    if (method === 'POST' && pathname === '/api/notifications/scheduled/cancel') {
      const { scheduleId, deliverAt } = z.object({
        scheduleId: z.string().min(1).max(160), deliverAt: z.string().datetime()
      }).parse(await readJsonBody(req));
      const cancelled = notificationHub.cancelScheduledNotification(scheduleId, deliverAt);
      sendNotificationJson(res, 200, { ok: true, cancelled, status: await notificationHub.getStatus() });
      return true;
    }

    // POST /api/notifications/check-countdowns
    if (method === 'POST' && pathname === '/api/notifications/check-countdowns') {
      const raw = await readJsonBody(req);
      const parsed = CheckCountdownsInputSchema.safeParse(raw ?? {});
      if (!parsed.success) {
        sendNotificationError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
          { issues: parsed.error.issues }
        );
        return true;
      }
      const report = await notificationHub.checkCountdownAlerts(parsed.data);
      const status = await notificationHub.getStatus();
      sendNotificationJson(res, 200, {
        ...report,
        status
      });
      return true;
    }

    // DELETE /api/notifications/history
    if (method === 'DELETE' && pathname === '/api/notifications/history') {
      const status = await notificationHub.clearHistory();
      sendNotificationJson(res, 200, {
        ok: true,
        status
      });
      return true;
    }

    sendNotificationError(
      res,
      404,
      'NOT_FOUND',
      `Unknown notification endpoint: ${method} ${pathname}`
    );
    return true;
  } catch (err) {
    if (err instanceof NotificationError) {
      sendNotificationError(res, err.statusCode, err.code, err.message, err.details);
      return true;
    }
    if (err instanceof ZodError) {
      sendNotificationError(res, 400, 'VALIDATION_ERROR', err.message, {
        issues: err.issues
      });
      return true;
    }
    sendNotificationError(
      res,
      500,
      'NOTIFICATION_INTERNAL_ERROR',
      err instanceof Error ? err.message : String(err)
    );
    return true;
  }
}
