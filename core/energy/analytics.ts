import type { MetricTrendPayload } from '../schema/molds.js';
import {
  type DailyEnergyRecord,
  EXERCISE_PALETTE_COLORS,
  type HomeMetricMode,
  WORKOUT_CATEGORY_LABELS,
  type WorkoutCategory,
  type WorkoutExercise,
  type WorkoutLogEntry,
  type WorkoutStore
} from './types.js';

export type WorkoutRangeKey = '7d' | '14d' | '30d' | 'all';
export type WorkoutPieDimension = 'count' | 'minutes' | 'category';
export type WorkoutTrendMetric = 'checkins' | 'minutes' | 'energy' | `exercise:${string}`;

export interface ExerciseSubtotal {
  exerciseId: string;
  exerciseName: string;
  unit: string;
  category: WorkoutCategory;
  color: string;
  totalAmount: number;
  count: number;
  totalMinutes: number;
}

export interface PieBreakdownSlice {
  id: string;
  name: string;
  value: number;
  ratio: number;
  color: string;
  note: string;
  unit: string;
}

export interface TimeSlotBucket {
  id: 'dawn' | 'morning' | 'afternoon' | 'evening';
  label: string;
  rangeLabel: string;
  count: number;
  minutes: number;
}

export interface TrendSeriesResult {
  title: string;
  unit: string;
  targetValue?: number;
  points: Array<{
    isoDate: string;
    date: string;
    value: number;
    note?: string;
  }>;
}

export interface CalendarDayCell {
  isoDate: string;
  dayNumber: number;
  inCurrentMonth: boolean;
  isToday: boolean;
  isFuture: boolean;
  count: number;
  minutes: number;
  level: 0 | 1 | 2 | 3 | 4;
  energyScore?: number;
  summary: string;
}

export interface DailyDetailSummary {
  date: string;
  logs: WorkoutLogEntry[];
  totalCount: number;
  totalMinutes: number;
  subtotals: ExerciseSubtotal[];
  energy: DailyEnergyRecord | null;
}

export interface WorkoutKpiSummary {
  todayDate: string;
  todayCount: number;
  todayMinutes: number;
  todaySubtotals: ExerciseSubtotal[];
  todayEnergyScore: number | null;
  currentStreak: number;
  bestStreak: number;
  rangeCount: number;
  rangeActiveDays: number;
  rangeMinutes: number;
  rangeSubtotals: ExerciseSubtotal[];
}

export function roundClean(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

export function formatAmount(value: number): string {
  const clean = roundClean(value, 2);
  if (Number.isInteger(clean)) return clean.toLocaleString('zh-CN');
  return clean.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

export function formatLocalIsoDate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatLocalClockTime(date: Date = new Date()): string {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

export function toShortDateLabel(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length === 3) {
    return `${parts[1]}-${parts[2]}`;
  }
  return isoDate;
}

export function parseIsoDateToLocalNoon(isoDate: string): Date {
  const [y, m, d] = isoDate.split('-').map((n) => Number.parseInt(n, 10));
  return new Date(y || 2026, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const dt = parseIsoDateToLocalNoon(isoDate);
  dt.setDate(dt.getDate() + deltaDays);
  return formatLocalIsoDate(dt);
}

export function enumerateIsoDates(startIso: string, endIso: string): string[] {
  if (startIso > endIso) return [];
  const out: string[] = [];
  let cursor = startIso;
  let guard = 0;
  while (cursor <= endIso && guard < 400) {
    out.push(cursor);
    cursor = shiftIsoDate(cursor, 1);
    guard += 1;
  }
  return out;
}

export function estimateLogMinutes(
  log: WorkoutLogEntry,
  exerciseMap: ReadonlyMap<string, WorkoutExercise>
): number {
  if (typeof log.durationMinutes === 'number' && Number.isFinite(log.durationMinutes) && log.durationMinutes > 0) {
    return roundClean(log.durationMinutes, 1);
  }
  const ex = exerciseMap.get(log.exerciseId);
  const unit = log.unit.trim();
  if (unit === '分钟' || unit.toLowerCase() === 'min') {
    return roundClean(log.amount, 1);
  }
  if (ex && typeof ex.minutesPerUnit === 'number' && ex.minutesPerUnit > 0) {
    return roundClean(Math.max(1, log.amount * ex.minutesPerUnit), 1);
  }
  return 5;
}

export function resolveExerciseColor(
  exerciseId: string,
  exerciseMap: ReadonlyMap<string, WorkoutExercise>,
  fallbackIndex = 0
): string {
  const explicit = exerciseMap.get(exerciseId)?.color;
  if (explicit) return explicit;
  let hash = fallbackIndex;
  for (let i = 0; i < exerciseId.length; i += 1) {
    hash = (hash * 31 + exerciseId.charCodeAt(i)) >>> 0;
  }
  return EXERCISE_PALETTE_COLORS[hash % EXERCISE_PALETTE_COLORS.length];
}

export function buildExerciseMap(
  exercises: readonly WorkoutExercise[]
): Map<string, WorkoutExercise> {
  return new Map(exercises.map((ex) => [ex.id, ex]));
}

export function getRangeDates(
  store: WorkoutStore,
  range: WorkoutRangeKey,
  todayIso: string
): string[] {
  if (range === '7d') {
    return enumerateIsoDates(shiftIsoDate(todayIso, -6), todayIso);
  }
  if (range === '14d') {
    return enumerateIsoDates(shiftIsoDate(todayIso, -13), todayIso);
  }
  if (range === '30d') {
    return enumerateIsoDates(shiftIsoDate(todayIso, -29), todayIso);
  }

  // 'all'
  const allDates: string[] = [];
  for (const log of store.logs) {
    allDates.push(log.date);
  }
  for (const dateKey of Object.keys(store.dailyEnergy)) {
    allDates.push(dateKey);
  }
  if (allDates.length === 0) {
    return enumerateIsoDates(shiftIsoDate(todayIso, -13), todayIso);
  }
  allDates.sort();
  const earliest = allDates[0];
  const latest = allDates[allDates.length - 1] > todayIso ? allDates[allDates.length - 1] : todayIso;
  const maxSpanStart = shiftIsoDate(latest, -179);
  const effectiveStart = earliest < maxSpanStart ? maxSpanStart : earliest;
  return enumerateIsoDates(effectiveStart, latest);
}

export function filterLogsByRangeAndExercise(
  logs: readonly WorkoutLogEntry[],
  dates: readonly string[],
  exerciseIdFilter?: string | null
): WorkoutLogEntry[] {
  if (dates.length === 0) return [];
  const start = dates[0];
  const end = dates[dates.length - 1];
  return logs.filter((log) => {
    if (log.date < start || log.date > end) return false;
    if (exerciseIdFilter && exerciseIdFilter !== 'all' && log.exerciseId !== exerciseIdFilter) {
      return false;
    }
    return true;
  });
}

export function aggregateExerciseSubtotals(
  logs: readonly WorkoutLogEntry[],
  exerciseMap: ReadonlyMap<string, WorkoutExercise>
): ExerciseSubtotal[] {
  const buckets = new Map<string, ExerciseSubtotal>();
  for (const log of logs) {
    const minutes = estimateLogMinutes(log, exerciseMap);
    const existing = buckets.get(log.exerciseId);
    if (existing) {
      existing.totalAmount = roundClean(existing.totalAmount + log.amount, 2);
      existing.count += 1;
      existing.totalMinutes = roundClean(existing.totalMinutes + minutes, 1);
    } else {
      const ex = exerciseMap.get(log.exerciseId);
      buckets.set(log.exerciseId, {
        exerciseId: log.exerciseId,
        exerciseName: ex?.name ?? log.exerciseName,
        unit: ex?.unit ?? log.unit,
        category: ex?.category ?? log.category,
        color: resolveExerciseColor(log.exerciseId, exerciseMap, buckets.size),
        totalAmount: roundClean(log.amount, 2),
        count: 1,
        totalMinutes: minutes
      });
    }
  }
  return Array.from(buckets.values()).sort(
    (a, b) => b.count - a.count || b.totalMinutes - a.totalMinutes
  );
}

export function computeWorkoutStreaks(
  logs: readonly WorkoutLogEntry[],
  todayIso: string
): { currentStreak: number; bestStreak: number } {
  const activeDates = Array.from(new Set(logs.map((l) => l.date))).sort();
  if (activeDates.length === 0) {
    return { currentStreak: 0, bestStreak: 0 };
  }

  let bestStreak = 1;
  let running = 1;
  for (let i = 1; i < activeDates.length; i += 1) {
    if (shiftIsoDate(activeDates[i - 1], 1) === activeDates[i]) {
      running += 1;
      if (running > bestStreak) bestStreak = running;
    } else {
      running = 1;
    }
  }

  const activeSet = new Set(activeDates);
  const yesterdayIso = shiftIsoDate(todayIso, -1);
  let anchor: string | null = null;
  if (activeSet.has(todayIso)) {
    anchor = todayIso;
  } else if (activeSet.has(yesterdayIso)) {
    anchor = yesterdayIso;
  }

  let currentStreak = 0;
  if (anchor) {
    let cursor = anchor;
    while (activeSet.has(cursor)) {
      currentStreak += 1;
      cursor = shiftIsoDate(cursor, -1);
    }
  }

  return { currentStreak, bestStreak };
}

export function computeWorkoutKpis(
  store: WorkoutStore,
  range: WorkoutRangeKey,
  todayIso: string,
  exerciseFilter?: string | null
): WorkoutKpiSummary {
  const exerciseMap = buildExerciseMap(store.exercises);
  const todayLogs = store.logs.filter((l) => l.date === todayIso);
  const todaySubtotals = aggregateExerciseSubtotals(todayLogs, exerciseMap);
  const todayMinutes = roundClean(
    todayLogs.reduce((acc, l) => acc + estimateLogMinutes(l, exerciseMap), 0),
    1
  );

  const rangeDates = getRangeDates(store, range, todayIso);
  const rangeLogs = filterLogsByRangeAndExercise(store.logs, rangeDates, exerciseFilter);
  const rangeSubtotals = aggregateExerciseSubtotals(rangeLogs, exerciseMap);
  const rangeMinutes = roundClean(
    rangeLogs.reduce((acc, l) => acc + estimateLogMinutes(l, exerciseMap), 0),
    1
  );
  const rangeActiveDays = new Set(rangeLogs.map((l) => l.date)).size;
  const { currentStreak, bestStreak } = computeWorkoutStreaks(store.logs, todayIso);

  return {
    todayDate: todayIso,
    todayCount: todayLogs.length,
    todayMinutes,
    todaySubtotals,
    todayEnergyScore: store.dailyEnergy[todayIso]?.score ?? null,
    currentStreak,
    bestStreak,
    rangeCount: rangeLogs.length,
    rangeActiveDays,
    rangeMinutes,
    rangeSubtotals
  };
}

export function buildPieBreakdown(
  store: WorkoutStore,
  range: WorkoutRangeKey,
  dimension: WorkoutPieDimension,
  todayIso: string
): { slices: PieBreakdownSlice[]; total: number; unit: string; centerLabel: string } {
  const exerciseMap = buildExerciseMap(store.exercises);
  const dates = getRangeDates(store, range, todayIso);
  const logs = filterLogsByRangeAndExercise(store.logs, dates);

  if (logs.length === 0) {
    return {
      slices: [],
      total: 0,
      unit: dimension === 'minutes' ? '分钟' : '次',
      centerLabel: dimension === 'minutes' ? '估算总时长' : '总打卡'
    };
  }

  if (dimension === 'category') {
    const byCat = new Map<WorkoutCategory, { count: number; minutes: number }>();
    for (const log of logs) {
      const cat = exerciseMap.get(log.exerciseId)?.category ?? log.category;
      const mins = estimateLogMinutes(log, exerciseMap);
      const curr = byCat.get(cat) ?? { count: 0, minutes: 0 };
      curr.count += 1;
      curr.minutes = roundClean(curr.minutes + mins, 1);
      byCat.set(cat, curr);
    }
    const total = logs.length;
    const catColors: Record<WorkoutCategory, string> = {
      cardio: '#359463',
      strength: '#df6b3b',
      flexibility: '#8b6ad9',
      sports: '#1d9b94',
      other: '#d69229'
    };
    const slices: PieBreakdownSlice[] = Array.from(byCat.entries())
      .map(([cat, stats]) => ({
        id: cat,
        name: WORKOUT_CATEGORY_LABELS[cat],
        value: stats.count,
        ratio: total > 0 ? stats.count / total : 0,
        color: catColors[cat],
        unit: '次',
        note: `共 ${stats.count} 次 · 约 ${formatAmount(stats.minutes)} 分钟`
      }))
      .sort((a, b) => b.value - a.value);
    return { slices, total, unit: '次', centerLabel: '分类打卡' };
  }

  const subtotals = aggregateExerciseSubtotals(logs, exerciseMap);
  if (dimension === 'minutes') {
    const total = roundClean(
      subtotals.reduce((acc, s) => acc + s.totalMinutes, 0),
      1
    );
    const slices: PieBreakdownSlice[] = subtotals
      .map((s) => ({
        id: s.exerciseId,
        name: s.exerciseName,
        value: roundClean(s.totalMinutes, 1),
        ratio: total > 0 ? s.totalMinutes / total : 0,
        color: s.color,
        unit: '分钟',
        note: `${formatAmount(s.totalAmount)} ${s.unit} · ${s.count} 次打卡`
      }))
      .sort((a, b) => b.value - a.value);
    return { slices, total, unit: '分钟', centerLabel: '估算总时长' };
  }

  const total = subtotals.reduce((acc, s) => acc + s.count, 0);
  const slices: PieBreakdownSlice[] = subtotals.map((s) => ({
    id: s.exerciseId,
    name: s.exerciseName,
    value: s.count,
    ratio: total > 0 ? s.count / total : 0,
    color: s.color,
    unit: '次',
    note: `累计 ${formatAmount(s.totalAmount)} ${s.unit} · 约 ${formatAmount(s.totalMinutes)} 分钟`
  }));
  return { slices, total, unit: '次', centerLabel: '总打卡' };
}

export function buildTrendSeries(
  store: WorkoutStore,
  range: WorkoutRangeKey,
  metric: WorkoutTrendMetric,
  todayIso: string,
  exerciseFilter?: string | null
): TrendSeriesResult {
  const exerciseMap = buildExerciseMap(store.exercises);
  const dates = getRangeDates(store, range, todayIso);

  if (metric === 'energy') {
    const points: TrendSeriesResult['points'] = [];
    for (const isoDate of dates) {
      const rec = store.dailyEnergy[isoDate];
      if (!rec) continue;
      const parts: string[] = [];
      if (typeof rec.sleepHours === 'number') parts.push(`睡眠 ${formatAmount(rec.sleepHours)}h`);
      if (rec.note) parts.push(rec.note);
      points.push({
        isoDate,
        date: toShortDateLabel(isoDate),
        value: roundClean(rec.score, 1),
        ...(parts.length > 0 ? { note: parts.join(' · ') } : {})
      });
    }
    return {
      title: '每日精力评分',
      unit: '分',
      targetValue: 7.5,
      points
    };
  }

  if (metric.startsWith('exercise:')) {
    const exId = metric.slice('exercise:'.length);
    const ex = exerciseMap.get(exId);
    const exLogs = store.logs.filter((l) => l.exerciseId === exId);
    const name = ex?.name ?? exLogs[0]?.exerciseName ?? '单项运动';
    const unit = ex?.unit ?? exLogs[0]?.unit ?? '次';

    const byDate = new Map<string, { amount: number; count: number; times: string[] }>();
    for (const log of exLogs) {
      const curr = byDate.get(log.date) ?? { amount: 0, count: 0, times: [] };
      curr.amount = roundClean(curr.amount + log.amount, 2);
      curr.count += 1;
      curr.times.push(log.time);
      byDate.set(log.date, curr);
    }

    const points = dates.map((isoDate) => {
      const entry = byDate.get(isoDate);
      const timesText = entry
        ? entry.times.sort().slice(0, 4).join('、')
        : '';
      return {
        isoDate,
        date: toShortDateLabel(isoDate),
        value: entry ? entry.amount : 0,
        ...(entry
          ? {
              note: `${name} ${formatAmount(entry.amount)} ${unit}（${entry.count} 次 · ${timesText}）`
            }
          : {})
      };
    });

    return {
      title: `${name}每日趋势`,
      unit,
      ...(typeof ex?.dailyTarget === 'number' ? { targetValue: ex.dailyTarget } : {}),
      points
    };
  }

  const scopedLogs = filterLogsByRangeAndExercise(store.logs, dates, exerciseFilter);
  const byDate = new Map<string, WorkoutLogEntry[]>();
  for (const log of scopedLogs) {
    const arr = byDate.get(log.date) ?? [];
    arr.push(log);
    byDate.set(log.date, arr);
  }

  const isMinutes = metric === 'minutes';
  const points = dates.map((isoDate) => {
    const dayLogs = byDate.get(isoDate) ?? [];
    if (dayLogs.length === 0) {
      return {
        isoDate,
        date: toShortDateLabel(isoDate),
        value: 0
      };
    }
    const subtotals = aggregateExerciseSubtotals(dayLogs, exerciseMap);
    const totalMinutes = roundClean(
      dayLogs.reduce((acc, l) => acc + estimateLogMinutes(l, exerciseMap), 0),
      1
    );
    const noteSummary = subtotals
      .slice(0, 3)
      .map((s) => `${s.exerciseName} ${formatAmount(s.totalAmount)}${s.unit}`)
      .join(' · ');
    return {
      isoDate,
      date: toShortDateLabel(isoDate),
      value: isMinutes ? totalMinutes : dayLogs.length,
      note: `${noteSummary}（${dayLogs.length} 次 · 约 ${formatAmount(totalMinutes)} 分钟）`
    };
  });

  const filterName =
    exerciseFilter && exerciseFilter !== 'all'
      ? exerciseMap.get(exerciseFilter)?.name
      : undefined;

  return {
    title: isMinutes
      ? filterName
        ? `${filterName}每日时长`
        : '每日运动时长'
      : filterName
        ? `${filterName}每日打卡`
        : '每日运动打卡',
    unit: isMinutes ? '分钟' : '次',
    ...(isMinutes ? { targetValue: 30 } : {}),
    points
  };
}

export function buildTimeOfDayDistribution(
  store: WorkoutStore,
  range: WorkoutRangeKey,
  todayIso: string,
  exerciseFilter?: string | null
): TimeSlotBucket[] {
  const exerciseMap = buildExerciseMap(store.exercises);
  const dates = getRangeDates(store, range, todayIso);
  const logs = filterLogsByRangeAndExercise(store.logs, dates, exerciseFilter);

  const buckets: TimeSlotBucket[] = [
    { id: 'dawn', label: '清晨', rangeLabel: '05:00–08:59', count: 0, minutes: 0 },
    { id: 'morning', label: '上午', rangeLabel: '09:00–12:59', count: 0, minutes: 0 },
    { id: 'afternoon', label: '下午', rangeLabel: '13:00–17:59', count: 0, minutes: 0 },
    { id: 'evening', label: '晚间', rangeLabel: '18:00–04:59', count: 0, minutes: 0 }
  ];

  for (const log of logs) {
    const hour = Number.parseInt(log.time.slice(0, 2), 10);
    const mins = estimateLogMinutes(log, exerciseMap);
    let idx = 3;
    if (hour >= 5 && hour < 9) idx = 0;
    else if (hour >= 9 && hour < 13) idx = 1;
    else if (hour >= 13 && hour < 18) idx = 2;
    buckets[idx].count += 1;
    buckets[idx].minutes = roundClean(buckets[idx].minutes + mins, 1);
  }
  return buckets;
}

export function buildMonthCalendarGrid(
  store: WorkoutStore,
  year: number,
  month1Based: number,
  todayIso: string
): CalendarDayCell[] {
  const exerciseMap = buildExerciseMap(store.exercises);
  const byDate = new Map<string, WorkoutLogEntry[]>();
  for (const log of store.logs) {
    const list = byDate.get(log.date) ?? [];
    list.push(log);
    byDate.set(log.date, list);
  }

  const firstOfMonth = new Date(year, month1Based - 1, 1, 12, 0, 0, 0);
  // Monday-first grid (0 = Mon .. 6 = Sun)
  const weekdayMon0 = (firstOfMonth.getDay() + 6) % 7;
  const gridStart = new Date(firstOfMonth);
  gridStart.setDate(firstOfMonth.getDate() - weekdayMon0);

  const daysInMonth = new Date(year, month1Based, 0).getDate();
  const totalCells = weekdayMon0 + daysInMonth <= 35 ? 35 : 42;

  const cells: CalendarDayCell[] = [];
  for (let i = 0; i < totalCells; i += 1) {
    const dt = new Date(gridStart);
    dt.setDate(gridStart.getDate() + i);
    const isoDate = formatLocalIsoDate(dt);
    const inCurrentMonth = dt.getMonth() === month1Based - 1 && dt.getFullYear() === year;
    const dayLogs = byDate.get(isoDate) ?? [];
    const count = dayLogs.length;
    const minutes = roundClean(
      dayLogs.reduce((acc, l) => acc + estimateLogMinutes(l, exerciseMap), 0),
      1
    );

    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (count > 0) {
      if (count >= 4 || minutes >= 50) level = 4;
      else if (count >= 3 || minutes >= 30) level = 3;
      else if (count >= 2 || minutes >= 15) level = 2;
      else level = 1;
    }

    const subtotals = aggregateExerciseSubtotals(dayLogs, exerciseMap);
    const summary =
      subtotals.length > 0
        ? subtotals
            .slice(0, 2)
            .map((s) => `${s.exerciseName} ${formatAmount(s.totalAmount)}${s.unit}`)
            .join(' · ')
        : '';

    cells.push({
      isoDate,
      dayNumber: dt.getDate(),
      inCurrentMonth,
      isToday: isoDate === todayIso,
      isFuture: isoDate > todayIso,
      count,
      minutes,
      level,
      energyScore: store.dailyEnergy[isoDate]?.score,
      summary
    });
  }
  return cells;
}

export function buildDailyDetail(
  store: WorkoutStore,
  isoDate: string
): DailyDetailSummary {
  const exerciseMap = buildExerciseMap(store.exercises);
  const logs = store.logs
    .filter((l) => l.date === isoDate)
    .sort((a, b) => a.time.localeCompare(b.time) || a.createdAt.localeCompare(b.createdAt));

  const subtotals = aggregateExerciseSubtotals(logs, exerciseMap);
  const totalMinutes = roundClean(
    logs.reduce((acc, l) => acc + estimateLogMinutes(l, exerciseMap), 0),
    1
  );

  return {
    date: isoDate,
    logs,
    totalCount: logs.length,
    totalMinutes,
    subtotals,
    energy: store.dailyEnergy[isoDate] ?? null
  };
}

/**
 * Projects `workout-log.json` onto the Home Bento Card `energy-trend.json`
 * (`metric-trend` mold) so the homepage card and Jarvis MCP context stay
 * synchronized without breaking existing `MetricTrendPayloadSchema`.
 */
export function buildEnergyTrendProjection(
  store: WorkoutStore,
  todayIso: string = formatLocalIsoDate()
): MetricTrendPayload {
  const mode: HomeMetricMode = store.homeMetricMode || 'checkins';
  const metric: WorkoutTrendMetric =
    mode === 'minutes' || mode === 'energy' || mode.startsWith('exercise:')
      ? (mode as WorkoutTrendMetric)
      : 'checkins';

  const series = buildTrendSeries(store, '14d', metric, todayIso);
  const isEnergy = metric === 'energy';

  // For energy mode, preserve only recorded days; for workout modes, show recent 14 days
  const points = isEnergy
    ? series.points.map((p) => ({
        date: p.date,
        value: p.value,
        ...(p.note ? { note: p.note.slice(0, 120) } : {})
      }))
    : series.points.map((p) => ({
        date: p.date,
        value: p.value,
        ...(p.note ? { note: p.note.slice(0, 120) } : {})
      }));

  return {
    title: series.title,
    metricName: series.title,
    unit: series.unit,
    chartType: isEnergy ? 'line' : 'bar',
    ...(typeof series.targetValue === 'number' ? { targetValue: series.targetValue } : {}),
    points
  };
}
