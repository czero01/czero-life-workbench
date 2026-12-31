import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  ENERGY_PACK_ID,
  ENERGY_TREND_FILENAME,
  addWorkoutLog,
  createWorkoutExercise,
  deleteWorkoutExercise,
  deleteWorkoutLog,
  readWorkoutStore,
  updateWorkoutExercise,
  updateWorkoutLog,
  updateWorkoutPreferences,
  upsertDailyEnergy
} from '../energy/index.js';
import { safeIdSchema } from '../schema/ids.js';
import {
  assertLocalOrLanRequest,
  readJsonBody,
  sendError,
  sendJson
} from './http-utils.js';

export interface EnergyRouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  method: string;
  pathname: string;
  spaceDir: string;
  ensureInitializedSpace: () => Promise<void>;
  broadcastEvent: (eventName: string, data: unknown) => void;
  broadcastWorkbenchUpdate: (reason: string, relPath?: string | null) => void;
  onDataMutated?: (reason: string) => void;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export async function handleEnergyApiRequest(
  ctx: EnergyRouteContext
): Promise<boolean> {
  const {
    req,
    res,
    method,
    pathname,
    spaceDir,
    ensureInitializedSpace,
    broadcastEvent,
    broadcastWorkbenchUpdate,
    onDataMutated,
    resolveRemoteAddress
  } = ctx;

  if (pathname !== '/api/energy' && !pathname.startsWith('/api/energy/')) {
    return false;
  }

  const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
  if (!access.ok) {
    sendError(res, access.status, access.code, access.message);
    return true;
  }

  const notifyChange = (reason: string, cardSynced: boolean) => {
    const timestamp = new Date().toISOString();
    broadcastEvent('energy-updated', { reason, timestamp });
    if (cardSynced) {
      broadcastWorkbenchUpdate(
        reason,
        `data/${ENERGY_PACK_ID}/${ENERGY_TREND_FILENAME}`
      );
    }
    onDataMutated?.(reason);
  };

  // GET /api/energy/workouts
  if (method === 'GET' && pathname === '/api/energy/workouts') {
    const store = await readWorkoutStore(spaceDir);
    sendJson(res, 200, { ok: true, store });
    return true;
  }

  // POST /api/energy/exercises
  if (method === 'POST' && pathname === '/api/energy/exercises') {
    const body = await readJsonBody(req);
    await ensureInitializedSpace();
    const outcome = await createWorkoutExercise(spaceDir, body);
    notifyChange('energy-exercise-created', false);
    sendJson(res, 201, {
      ok: true,
      exercise: outcome.exercise,
      store: outcome.store
    });
    return true;
  }

  // PATCH / DELETE /api/energy/exercises/:id
  if (pathname.startsWith('/api/energy/exercises/')) {
    const exerciseId = safeDecode(pathname.slice('/api/energy/exercises/'.length));
    if (!safeIdSchema.safeParse(exerciseId).success) {
      sendError(res, 400, 'VALIDATION_ERROR', `无效的运动项目 ID "${exerciseId}"`);
      return true;
    }

    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      await ensureInitializedSpace();
      const outcome = await updateWorkoutExercise(spaceDir, exerciseId, body);
      notifyChange(
        'energy-exercise-updated',
        outcome.store.homeMetricMode === `exercise:${exerciseId}`
      );
      sendJson(res, 200, {
        ok: true,
        exercise: outcome.exercise,
        store: outcome.store
      });
      return true;
    }

    if (method === 'DELETE') {
      await ensureInitializedSpace();
      const outcome = await deleteWorkoutExercise(spaceDir, exerciseId);
      notifyChange('energy-exercise-deleted', true);
      sendJson(res, 200, { ok: true, store: outcome.store });
      return true;
    }
  }

  // POST /api/energy/logs
  if (method === 'POST' && pathname === '/api/energy/logs') {
    const body = await readJsonBody(req);
    await ensureInitializedSpace();
    const outcome = await addWorkoutLog(spaceDir, body);
    notifyChange('energy-log-created', Boolean(outcome.syncedCard));
    sendJson(res, 201, {
      ok: true,
      log: outcome.log,
      store: outcome.store,
      syncedCard: outcome.syncedCard
    });
    return true;
  }

  // PATCH / DELETE /api/energy/logs/:id
  if (pathname.startsWith('/api/energy/logs/')) {
    const logId = safeDecode(pathname.slice('/api/energy/logs/'.length));
    if (!safeIdSchema.safeParse(logId).success) {
      sendError(res, 400, 'VALIDATION_ERROR', `无效的打卡记录 ID "${logId}"`);
      return true;
    }

    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      await ensureInitializedSpace();
      const outcome = await updateWorkoutLog(spaceDir, logId, body);
      notifyChange('energy-log-updated', Boolean(outcome.syncedCard));
      sendJson(res, 200, {
        ok: true,
        log: outcome.log,
        store: outcome.store,
        syncedCard: outcome.syncedCard
      });
      return true;
    }

    if (method === 'DELETE') {
      await ensureInitializedSpace();
      const outcome = await deleteWorkoutLog(spaceDir, logId);
      notifyChange('energy-log-deleted', Boolean(outcome.syncedCard));
      sendJson(res, 200, {
        ok: true,
        store: outcome.store,
        syncedCard: outcome.syncedCard
      });
      return true;
    }
  }

  // PUT /api/energy/daily-energy/:date
  if (method === 'PUT' && pathname.startsWith('/api/energy/daily-energy/')) {
    const date = safeDecode(pathname.slice('/api/energy/daily-energy/'.length));
    const body = await readJsonBody(req);
    await ensureInitializedSpace();
    const outcome = await upsertDailyEnergy(spaceDir, date, body);
    notifyChange('energy-daily-updated', Boolean(outcome.syncedCard));
    sendJson(res, 200, {
      ok: true,
      store: outcome.store,
      syncedCard: outcome.syncedCard
    });
    return true;
  }

  // PATCH /api/energy/preferences
  if (method === 'PATCH' && pathname === '/api/energy/preferences') {
    const body = await readJsonBody(req);
    await ensureInitializedSpace();
    const outcome = await updateWorkoutPreferences(spaceDir, body);
    notifyChange('energy-preferences-updated', Boolean(outcome.syncedCard));
    sendJson(res, 200, {
      ok: true,
      store: outcome.store,
      syncedCard: outcome.syncedCard
    });
    return true;
  }

  sendError(res, 404, 'NOT_FOUND', `Energy API endpoint ${method} ${pathname} not found.`);
  return true;
}
