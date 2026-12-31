import type {
  CreateExerciseInput,
  CreateWorkoutLogInput,
  HomeMetricMode,
  UpdateExerciseInput,
  UpdateWorkoutLogInput,
  UpsertDailyEnergyInput,
  WorkoutExercise,
  WorkoutLogEntry,
  WorkoutStore
} from '../../../energy/types.js';

async function parseEnergyError(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `${fallback} (${res.status})`;
    const parsed = JSON.parse(text) as {
      message?: string;
      error?: string | { message?: string };
    };
    if (typeof parsed.error === 'object' && parsed.error?.message) {
      return parsed.error.message;
    }
    if (typeof parsed.error === 'string') return parsed.error;
    if (parsed.message) return parsed.message;
    return `${fallback} (${res.status})`;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

export async function fetchWorkoutStore(): Promise<WorkoutStore> {
  const res = await fetch('/api/energy/workouts', {
    cache: 'no-store',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(await parseEnergyError(res, '加载运动打卡数据失败'));
  }
  const data = (await res.json()) as { ok: true; store: WorkoutStore };
  return data.store;
}

export async function createWorkoutExerciseApi(
  input: CreateExerciseInput
): Promise<{ exercise: WorkoutExercise; store: WorkoutStore }> {
  const res = await fetch('/api/energy/exercises', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input)
  });
  if (!res.ok) {
    throw new Error(await parseEnergyError(res, '新增运动项目失败'));
  }
  return (await res.json()) as { exercise: WorkoutExercise; store: WorkoutStore };
}

export async function updateWorkoutExerciseApi(
  exerciseId: string,
  patch: UpdateExerciseInput
): Promise<{ exercise: WorkoutExercise; store: WorkoutStore }> {
  const res = await fetch(`/api/energy/exercises/${encodeURIComponent(exerciseId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(patch)
  });
  if (!res.ok) {
    throw new Error(await parseEnergyError(res, '保存运动项目设置失败'));
  }
  return (await res.json()) as { exercise: WorkoutExercise; store: WorkoutStore };
}

export async function deleteWorkoutExerciseApi(
  exerciseId: string
): Promise<{ store: WorkoutStore }> {
  const res = await fetch(`/api/energy/exercises/${encodeURIComponent(exerciseId)}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(await parseEnergyError(res, '删除运动项目失败'));
  }
  return (await res.json()) as { store: WorkoutStore };
}

export async function addWorkoutLogApi(
  input: CreateWorkoutLogInput
): Promise<{ log: WorkoutLogEntry; store: WorkoutStore }> {
  const res = await fetch('/api/energy/logs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input)
  });
  if (!res.ok) {
    throw new Error(await parseEnergyError(res, '保存运动打卡失败'));
  }
  return (await res.json()) as { log: WorkoutLogEntry; store: WorkoutStore };
}

export async function updateWorkoutLogApi(
  logId: string,
  patch: UpdateWorkoutLogInput
): Promise<{ log: WorkoutLogEntry; store: WorkoutStore }> {
  const res = await fetch(`/api/energy/logs/${encodeURIComponent(logId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(patch)
  });
  if (!res.ok) {
    throw new Error(await parseEnergyError(res, '更新打卡记录失败'));
  }
  return (await res.json()) as { log: WorkoutLogEntry; store: WorkoutStore };
}

export async function deleteWorkoutLogApi(
  logId: string
): Promise<{ store: WorkoutStore }> {
  const res = await fetch(`/api/energy/logs/${encodeURIComponent(logId)}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(await parseEnergyError(res, '删除打卡记录失败'));
  }
  return (await res.json()) as { store: WorkoutStore };
}

export async function upsertDailyEnergyApi(
  date: string,
  input: UpsertDailyEnergyInput
): Promise<{ store: WorkoutStore }> {
  const res = await fetch(`/api/energy/daily-energy/${encodeURIComponent(date)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(input)
  });
  if (!res.ok) {
    throw new Error(await parseEnergyError(res, '保存每日精力状态失败'));
  }
  return (await res.json()) as { store: WorkoutStore };
}

export async function updateWorkoutPreferencesApi(
  homeMetricMode: HomeMetricMode
): Promise<{ store: WorkoutStore }> {
  const res = await fetch('/api/energy/preferences', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ homeMetricMode })
  });
  if (!res.ok) {
    throw new Error(await parseEnergyError(res, '更新首页统计指标失败'));
  }
  return (await res.json()) as { store: WorkoutStore };
}
