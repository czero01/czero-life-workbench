import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { atomicWriteJson, resolveSafeChild, withSpaceLock } from '../schema/paths.js';
import {
  DEFAULT_CAT_CURSOR_PREFERENCES,
  type DeskPreferences,
  catCursorPreferencesPatchSchema,
  catCursorPreferencesSchema,
  deskPreferencesSchema
} from '../schema/weather.js';
import {
  assertLocalOrLanRequest,
  readJsonBody,
  sendError,
  sendJson
} from './http-utils.js';

export const DESK_PREFERENCES_FILENAME = 'desk-preferences.json';

const PatchDeskPreferencesSchema = z.object({
  sidebarChecklists: z
    .array(z.string().trim().min(1).max(160))
    .max(12)
    .nullable()
    .optional(),
  catCursor: catCursorPreferencesPatchSchema.optional()
});

export interface CreateDeskPreferencesRouteHandlerOptions {
  spaceDir: string;
  broadcastEvent: (eventName: string, data: unknown) => void;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
}

export interface DeskPreferencesRouteHandler {
  handleRequest: (
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    pathname: string
  ) => Promise<boolean>;
}

const EMPTY_PREFERENCES: DeskPreferences = {
  sidebarChecklists: null,
  catCursor: { ...DEFAULT_CAT_CURSOR_PREFERENCES },
  updatedAt: null
};

async function readDeskPreferences(spaceDir: string): Promise<DeskPreferences> {
  const filePath = resolveSafeChild(spaceDir, DESK_PREFERENCES_FILENAME);
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = deskPreferencesSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : { ...EMPTY_PREFERENCES };
  } catch {
    return { ...EMPTY_PREFERENCES };
  }
}

export function createDeskPreferencesRouteHandler(
  options: CreateDeskPreferencesRouteHandlerOptions
): DeskPreferencesRouteHandler {
  const { spaceDir, broadcastEvent, resolveRemoteAddress } = options;

  const handleRequest = async (
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    pathname: string
  ): Promise<boolean> => {
    if (pathname !== '/api/desk-preferences') {
      return false;
    }

    const access = assertLocalOrLanRequest(req, { resolveRemoteAddress });
    if (!access.ok) {
      sendError(res, access.status, access.code, access.message);
      return true;
    }

    if (method === 'GET') {
      const prefs = await readDeskPreferences(spaceDir);
      sendJson(res, 200, { ok: true, ...prefs });
      return true;
    }

    if (method === 'PATCH' || method === 'PUT') {
      const body = await readJsonBody(req);
      const parsed = PatchDeskPreferencesSchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.message, {
          issues: parsed.error.issues
        });
        return true;
      }

      const next = await withSpaceLock(spaceDir, async () => {
        const current = await readDeskPreferences(spaceDir);
        const deduplicated =
          parsed.data.sidebarChecklists === undefined
            ? current.sidebarChecklists
            : parsed.data.sidebarChecklists === null
              ? null
              : Array.from(new Set(parsed.data.sidebarChecklists));
        const mergedCatCursor = catCursorPreferencesSchema.parse({
          ...DEFAULT_CAT_CURSOR_PREFERENCES,
          ...(current.catCursor ?? {}),
          ...(parsed.data.catCursor ?? {})
        });
        const updated: DeskPreferences = {
          sidebarChecklists: deduplicated,
          catCursor: mergedCatCursor,
          updatedAt: new Date().toISOString()
        };
        const filePath = resolveSafeChild(spaceDir, DESK_PREFERENCES_FILENAME);
        await atomicWriteJson(filePath, updated);
        return updated;
      });

      broadcastEvent('desk-preferences-updated', next);
      sendJson(res, 200, { ok: true, ...next });
      return true;
    }

    sendError(res, 405, 'METHOD_NOT_ALLOWED', `Method ${method} not allowed for ${pathname}.`);
    return true;
  };

  return { handleRequest };
}
