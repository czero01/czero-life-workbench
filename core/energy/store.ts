import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  type MetricTrendPayload,
  MetricTrendPayloadSchema
} from '../schema/molds.js';
import {
  SpaceOperationError,
  atomicWriteJson,
  resolveSafeChild,
  withSpaceLock
} from '../schema/index.js';
import {
  buildEnergyTrendProjection,
  formatLocalClockTime,
  formatLocalIsoDate,
  roundClean
} from './analytics.js';
import {
  type CreateExerciseInput,
  CreateExerciseInputSchema,
  type CreateWorkoutLogInput,
  CreateWorkoutLogInputSchema,
  EXERCISE_PALETTE_COLORS,
  type UpsertDailyEnergyInput,
  UpsertDailyEnergyInputSchema,
  type UpdateExerciseInput,
  UpdateExerciseInputSchema,
  type UpdateWorkoutLogInput,
  UpdateWorkoutLogInputSchema,
  type UpdateWorkoutPreferencesInput,
  UpdateWorkoutPreferencesInputSchema,
  WORKOUT_STORE_SCHEMA_VERSION,
  type WorkoutExercise,
  type WorkoutLogEntry,
  type WorkoutStore,
  WorkoutStoreSchema,
  buildDefaultWorkoutStore
} from './types.js';

export const ENERGY_PACK_ID = 'core-energy-lab' as const;
export const WORKOUT_STORE_FILENAME = 'workout-log.json' as const;
export const ENERGY_TREND_FILENAME = 'energy-trend.json' as const;

function slugifyExerciseId(name: string, existingIds: ReadonlySet<string>): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const base = ascii.length >= 2 ? ascii : `ex-${crypto.randomBytes(3).toString('hex')}`;
  if (!existingIds.has(base)) return base;
  for (let i = 2; i < 99; i += 1) {
    const candidate = `${base}-${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `ex-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
}

function generateLogId(): string {
  return `wl-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

function inferIsoDateFromShortOrIso(raw: string, now: Date): string | null {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }
  const mmdd = /^(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (!mmdd) return null;
  const month = Number.parseInt(mmdd[1], 10);
  const day = Number.parseInt(mmdd[2], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let year = now.getFullYear();
  const candidate = new Date(year, month - 1, day, 12, 0, 0, 0);
  // If MM-DD is > 60 days ahead of today, assume previous calendar year (e.g. Jan viewing Dec)
  if (candidate.getTime() - now.getTime() > 60 * 86_400_000) {
    year -= 1;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function workoutStorePath(spaceDir: string): string {
  return resolveSafeChild(spaceDir, 'data', ENERGY_PACK_ID, WORKOUT_STORE_FILENAME);
}

function energyTrendCardPath(spaceDir: string): string {
  return resolveSafeChild(spaceDir, 'data', ENERGY_PACK_ID, ENERGY_TREND_FILENAME);
}

async function importLegacyEnergyScoresIfPresent(
  spaceDir: string,
  base: WorkoutStore,
  now: Date
): Promise<WorkoutStore> {
  const trendPath = energyTrendCardPath(spaceDir);
  if (!fsSync.existsSync(trendPath)) return base;

  try {
    const raw = await fs.readFile(trendPath, 'utf-8');
    const parsed = MetricTrendPayloadSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return base;
    if (parsed.data.unit !== '分') return base;

    const dailyEnergy = { ...base.dailyEnergy };
    for (const pt of parsed.data.points) {
      if (!Number.isFinite(pt.value) || pt.value < 1 || pt.value > 10) continue;
      const iso = inferIsoDateFromShortOrIso(pt.date, now);
      if (!iso) continue;
      dailyEnergy[iso] = {
        date: iso,
        score: roundClean(pt.value, 1),
        ...(pt.note ? { note: pt.note.slice(0, 160) } : {})
      };
    }
    return { ...base, dailyEnergy };
  } catch {
    return base;
  }
}

export async function readWorkoutStore(
  spaceDir: string,
  now: Date = new Date()
): Promise<WorkoutStore> {
  const filePath = workoutStorePath(spaceDir);
  if (fsSync.existsSync(filePath)) {
    try {
      const raw = await fs.readFile(filePath, 'utf-8');
      const parsed = WorkoutStoreSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        const store = parsed.data;
        if (store.exercises.length === 0) {
          const fallback = buildDefaultWorkoutStore(now);
          return { ...store, exercises: fallback.exercises };
        }
        return store;
      }
    } catch {
      // Fall through to clean default store without crashing read
    }
  }

  const defaults = buildDefaultWorkoutStore(now);
  return await importLegacyEnergyScoresIfPresent(spaceDir, defaults, now);
}

async function persistWorkoutStoreAndSyncCard(
  spaceDir: string,
  store: WorkoutStore,
  options: { syncCard?: boolean; forceSyncCard?: boolean; now?: Date } = {}
): Promise<{ store: WorkoutStore; syncedCard: MetricTrendPayload | null }> {
  const now = options.now ?? new Date();
  const normalized: WorkoutStore = WorkoutStoreSchema.parse({
    ...store,
    schemaVersion: WORKOUT_STORE_SCHEMA_VERSION,
    updatedAt: now.toISOString()
  });

  const filePath = workoutStorePath(spaceDir);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await atomicWriteJson(filePath, normalized);

  let syncedCard: MetricTrendPayload | null = null;
  if (options.syncCard !== false) {
    const hasWorkoutData =
      normalized.logs.length > 0 || Object.keys(normalized.dailyEnergy).length > 0;
    if (options.forceSyncCard || hasWorkoutData) {
      const projected = buildEnergyTrendProjection(normalized, formatLocalIsoDate(now));
      const trendPath = energyTrendCardPath(spaceDir);
      await atomicWriteJson(trendPath, projected);
      syncedCard = projected;
    }
  }

  return { store: normalized, syncedCard };
}

function normalizeQuickPresets(values: readonly number[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const raw of values) {
    const clean = roundClean(raw, 2);
    if (!Number.isFinite(clean) || clean <= 0 || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  out.sort((a, b) => a - b);
  return out.slice(0, 6);
}

export async function createWorkoutExercise(
  spaceDir: string,
  rawInput: unknown,
  now: Date = new Date()
): Promise<{ store: WorkoutStore; exercise: WorkoutExercise }> {
  const parsed = CreateExerciseInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new SpaceOperationError(
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message || '运动项目参数不合法',
      { statusCode: 400, issues: parsed.error.issues }
    );
  }
  const input: CreateExerciseInput = parsed.data;

  return await withSpaceLock(spaceDir, async () => {
    const current = await readWorkoutStore(spaceDir, now);
    const existingIds = new Set(current.exercises.map((e) => e.id));
    const id = input.id && !existingIds.has(input.id)
      ? input.id
      : slugifyExerciseId(input.name, existingIds);

    const presets = normalizeQuickPresets(input.quickPresets);
    if (presets.length === 0) {
      throw new SpaceOperationError('VALIDATION_ERROR', '至少设置一个大于 0 的快捷档位', {
        statusCode: 400
      });
    }

    const nextOrder =
      current.exercises.reduce((max, ex) => Math.max(max, ex.order), -1) + 1;
    const exercise: WorkoutExercise = {
      id,
      name: input.name.trim(),
      category: input.category ?? 'cardio',
      unit: input.unit.trim(),
      quickPresets: presets,
      ...(typeof input.dailyTarget === 'number' ? { dailyTarget: roundClean(input.dailyTarget, 2) } : {}),
      ...(typeof input.minutesPerUnit === 'number'
        ? { minutesPerUnit: roundClean(input.minutesPerUnit, 3) }
        : {}),
      color:
        input.color ??
        EXERCISE_PALETTE_COLORS[current.exercises.length % EXERCISE_PALETTE_COLORS.length],
      icon: input.icon ?? 'activity',
      archived: false,
      order: nextOrder
    };

    const nextStore: WorkoutStore = {
      ...current,
      exercises: [...current.exercises, exercise]
    };

    const saved = await persistWorkoutStoreAndSyncCard(spaceDir, nextStore, {
      syncCard: false,
      now
    });
    return { store: saved.store, exercise };
  });
}

export async function updateWorkoutExercise(
  spaceDir: string,
  exerciseId: string,
  rawPatch: unknown,
  now: Date = new Date()
): Promise<{ store: WorkoutStore; exercise: WorkoutExercise }> {
  const parsed = UpdateExerciseInputSchema.safeParse(rawPatch);
  if (!parsed.success) {
    throw new SpaceOperationError(
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message || '更新运动项目参数不合法',
      { statusCode: 400, issues: parsed.error.issues }
    );
  }
  const patch: UpdateExerciseInput = parsed.data;

  return await withSpaceLock(spaceDir, async () => {
    const current = await readWorkoutStore(spaceDir, now);
    const idx = current.exercises.findIndex((e) => e.id === exerciseId);
    if (idx === -1) {
      throw new SpaceOperationError('NOT_FOUND', `未找到运动项目 "${exerciseId}"`, {
        statusCode: 404
      });
    }

    const prev = current.exercises[idx];
    const nextPresets =
      patch.quickPresets !== undefined
        ? normalizeQuickPresets(patch.quickPresets)
        : prev.quickPresets;
    if (nextPresets.length === 0) {
      throw new SpaceOperationError('VALIDATION_ERROR', '至少保留一个快捷档位', {
        statusCode: 400
      });
    }

    const updated: WorkoutExercise = {
      ...prev,
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.category !== undefined ? { category: patch.category } : {}),
      ...(patch.unit !== undefined ? { unit: patch.unit.trim() } : {}),
      quickPresets: nextPresets,
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
      ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
      ...(patch.order !== undefined ? { order: patch.order } : {})
    };

    if (patch.dailyTarget === null) {
      delete updated.dailyTarget;
    } else if (typeof patch.dailyTarget === 'number') {
      updated.dailyTarget = roundClean(patch.dailyTarget, 2);
    }

    if (patch.minutesPerUnit === null) {
      delete updated.minutesPerUnit;
    } else if (typeof patch.minutesPerUnit === 'number') {
      updated.minutesPerUnit = roundClean(patch.minutesPerUnit, 3);
    }

    const nextExercises = current.exercises.map((ex, i) => (i === idx ? updated : ex));
    const shouldSyncCard = current.homeMetricMode === `exercise:${exerciseId}`;
    const saved = await persistWorkoutStoreAndSyncCard(
      spaceDir,
      { ...current, exercises: nextExercises },
      { syncCard: shouldSyncCard, now }
    );
    return { store: saved.store, exercise: updated };
  });
}

export async function deleteWorkoutExercise(
  spaceDir: string,
  exerciseId: string,
  now: Date = new Date()
): Promise<{ store: WorkoutStore }> {
  return await withSpaceLock(spaceDir, async () => {
    const current = await readWorkoutStore(spaceDir, now);
    const exists = current.exercises.some((e) => e.id === exerciseId);
    if (!exists) {
      throw new SpaceOperationError('NOT_FOUND', `未找到运动项目 "${exerciseId}"`, {
        statusCode: 404
      });
    }
    const remaining = current.exercises.filter((e) => e.id !== exerciseId);
    if (remaining.filter((e) => !e.archived).length === 0) {
      throw new SpaceOperationError('VALIDATION_ERROR', '至少保留一个运动项目', {
        statusCode: 400
      });
    }
    const nextHomeMode =
      current.homeMetricMode === `exercise:${exerciseId}`
        ? 'checkins'
        : current.homeMetricMode;

    const saved = await persistWorkoutStoreAndSyncCard(
      spaceDir,
      { ...current, exercises: remaining, homeMetricMode: nextHomeMode },
      { syncCard: nextHomeMode !== current.homeMetricMode, now }
    );
    return { store: saved.store };
  });
}

export async function addWorkoutLog(
  spaceDir: string,
  rawInput: unknown,
  now: Date = new Date()
): Promise<{ store: WorkoutStore; log: WorkoutLogEntry; syncedCard: MetricTrendPayload | null }> {
  const parsed = CreateWorkoutLogInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new SpaceOperationError(
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message || '打卡记录参数不合法',
      { statusCode: 400, issues: parsed.error.issues }
    );
  }
  const input: CreateWorkoutLogInput = parsed.data;

  return await withSpaceLock(spaceDir, async () => {
    const current = await readWorkoutStore(spaceDir, now);
    const exercise = current.exercises.find((e) => e.id === input.exerciseId);
    if (!exercise) {
      throw new SpaceOperationError('NOT_FOUND', `未找到运动项目 "${input.exerciseId}"`, {
        statusCode: 404
      });
    }

    const date = input.date ?? formatLocalIsoDate(now);
    const time = input.time ?? formatLocalClockTime(now);
    const entry: WorkoutLogEntry = {
      id: generateLogId(),
      exerciseId: exercise.id,
      exerciseName: exercise.name,
      unit: exercise.unit,
      category: exercise.category,
      amount: roundClean(input.amount, 2),
      date,
      time,
      ...(typeof input.durationMinutes === 'number' && input.durationMinutes > 0
        ? { durationMinutes: roundClean(input.durationMinutes, 1) }
        : {}),
      ...(input.note && input.note.trim() ? { note: input.note.trim() } : {}),
      ...(typeof input.energyAfter === 'number'
        ? { energyAfter: roundClean(input.energyAfter, 1) }
        : {}),
      createdAt: now.toISOString()
    };

    const nextDailyEnergy = { ...current.dailyEnergy };
    if (typeof input.energyAfter === 'number') {
      const existingDay = nextDailyEnergy[date];
      nextDailyEnergy[date] = {
        ...(existingDay ?? { date }),
        date,
        score: roundClean(input.energyAfter, 1),
        updatedAt: now.toISOString()
      };
    }

    const nextStore: WorkoutStore = {
      ...current,
      logs: [...current.logs, entry],
      dailyEnergy: nextDailyEnergy
    };

    const saved = await persistWorkoutStoreAndSyncCard(spaceDir, nextStore, {
      syncCard: true,
      now
    });
    return { store: saved.store, log: entry, syncedCard: saved.syncedCard };
  });
}

export async function updateWorkoutLog(
  spaceDir: string,
  logId: string,
  rawPatch: unknown,
  now: Date = new Date()
): Promise<{ store: WorkoutStore; log: WorkoutLogEntry; syncedCard: MetricTrendPayload | null }> {
  const parsed = UpdateWorkoutLogInputSchema.safeParse(rawPatch);
  if (!parsed.success) {
    throw new SpaceOperationError(
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message || '修改打卡记录参数不合法',
      { statusCode: 400, issues: parsed.error.issues }
    );
  }
  const patch: UpdateWorkoutLogInput = parsed.data;

  return await withSpaceLock(spaceDir, async () => {
    const current = await readWorkoutStore(spaceDir, now);
    const idx = current.logs.findIndex((l) => l.id === logId);
    if (idx === -1) {
      throw new SpaceOperationError('NOT_FOUND', `未找到打卡记录 "${logId}"`, {
        statusCode: 404
      });
    }

    const prev = current.logs[idx];
    let targetExercise: WorkoutExercise | undefined;
    if (patch.exerciseId && patch.exerciseId !== prev.exerciseId) {
      targetExercise = current.exercises.find((e) => e.id === patch.exerciseId);
      if (!targetExercise) {
        throw new SpaceOperationError('NOT_FOUND', `未找到运动项目 "${patch.exerciseId}"`, {
          statusCode: 404
        });
      }
    }

    const updated: WorkoutLogEntry = {
      ...prev,
      ...(targetExercise
        ? {
            exerciseId: targetExercise.id,
            exerciseName: targetExercise.name,
            unit: targetExercise.unit,
            category: targetExercise.category
          }
        : {}),
      ...(patch.amount !== undefined ? { amount: roundClean(patch.amount, 2) } : {}),
      ...(patch.date !== undefined ? { date: patch.date } : {}),
      ...(patch.time !== undefined ? { time: patch.time } : {}),
      updatedAt: now.toISOString()
    };

    if (patch.durationMinutes === null || patch.durationMinutes === 0) {
      delete updated.durationMinutes;
    } else if (typeof patch.durationMinutes === 'number') {
      updated.durationMinutes = roundClean(patch.durationMinutes, 1);
    }

    if (patch.note === null || (typeof patch.note === 'string' && !patch.note.trim())) {
      delete updated.note;
    } else if (typeof patch.note === 'string') {
      updated.note = patch.note.trim();
    }

    if (patch.energyAfter === null) {
      delete updated.energyAfter;
    } else if (typeof patch.energyAfter === 'number') {
      updated.energyAfter = roundClean(patch.energyAfter, 1);
    }

    const nextLogs = current.logs.map((item, i) => (i === idx ? updated : item));
    const saved = await persistWorkoutStoreAndSyncCard(
      spaceDir,
      { ...current, logs: nextLogs },
      { syncCard: true, now }
    );
    return { store: saved.store, log: updated, syncedCard: saved.syncedCard };
  });
}

export async function deleteWorkoutLog(
  spaceDir: string,
  logId: string,
  now: Date = new Date()
): Promise<{ store: WorkoutStore; syncedCard: MetricTrendPayload | null }> {
  return await withSpaceLock(spaceDir, async () => {
    const current = await readWorkoutStore(spaceDir, now);
    const exists = current.logs.some((l) => l.id === logId);
    if (!exists) {
      throw new SpaceOperationError('NOT_FOUND', `未找到打卡记录 "${logId}"`, {
        statusCode: 404
      });
    }
    const nextLogs = current.logs.filter((l) => l.id !== logId);
    const saved = await persistWorkoutStoreAndSyncCard(
      spaceDir,
      { ...current, logs: nextLogs },
      { syncCard: true, forceSyncCard: true, now }
    );
    return { store: saved.store, syncedCard: saved.syncedCard };
  });
}

export async function upsertDailyEnergy(
  spaceDir: string,
  date: string,
  rawInput: unknown,
  now: Date = new Date()
): Promise<{ store: WorkoutStore; syncedCard: MetricTrendPayload | null }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new SpaceOperationError('VALIDATION_ERROR', '日期格式需为 YYYY-MM-DD', {
      statusCode: 400
    });
  }
  const parsed = UpsertDailyEnergyInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new SpaceOperationError(
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message || '精力评分参数不合法',
      { statusCode: 400, issues: parsed.error.issues }
    );
  }
  const input: UpsertDailyEnergyInput = parsed.data;

  return await withSpaceLock(spaceDir, async () => {
    const current = await readWorkoutStore(spaceDir, now);
    const prev = current.dailyEnergy[date];
    const nextRecord = {
      ...(prev ?? {}),
      date,
      score: roundClean(input.score, 1),
      updatedAt: now.toISOString()
    };
    if (input.sleepHours === null) {
      delete nextRecord.sleepHours;
    } else if (typeof input.sleepHours === 'number') {
      nextRecord.sleepHours = roundClean(input.sleepHours, 1);
    }
    if (input.note === null || (typeof input.note === 'string' && !input.note.trim())) {
      delete nextRecord.note;
    } else if (typeof input.note === 'string') {
      nextRecord.note = input.note.trim();
    }

    const nextDailyEnergy = {
      ...current.dailyEnergy,
      [date]: nextRecord
    };

    const saved = await persistWorkoutStoreAndSyncCard(
      spaceDir,
      { ...current, dailyEnergy: nextDailyEnergy },
      { syncCard: current.homeMetricMode === 'energy' || current.logs.length > 0, now }
    );
    return { store: saved.store, syncedCard: saved.syncedCard };
  });
}

export async function updateWorkoutPreferences(
  spaceDir: string,
  rawInput: unknown,
  now: Date = new Date()
): Promise<{ store: WorkoutStore; syncedCard: MetricTrendPayload | null }> {
  const parsed = UpdateWorkoutPreferencesInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new SpaceOperationError(
      'VALIDATION_ERROR',
      parsed.error.issues[0]?.message || '偏好设置参数不合法',
      { statusCode: 400, issues: parsed.error.issues }
    );
  }
  const input = parsed.data;

  return await withSpaceLock(spaceDir, async () => {
    const current = await readWorkoutStore(spaceDir, now);
    const saved = await persistWorkoutStoreAndSyncCard(
      spaceDir,
      { ...current, homeMetricMode: input.homeMetricMode },
      { syncCard: true, now }
    );
    return { store: saved.store, syncedCard: saved.syncedCard };
  });
}
