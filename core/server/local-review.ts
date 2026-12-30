import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import {
  type ChecklistPayload,
  ChecklistPayloadSchema,
  type CountdownAlertPayload,
  CountdownAlertPayloadSchema,
  type GalleryShelfPayload,
  GalleryShelfPayloadSchema,
  type HeatmapStreakPayload,
  HeatmapStreakPayloadSchema,
  type MarkdownNotePayload,
  type MetricTrendPayload,
  MetricTrendPayloadSchema,
  type PackCardDef,
  type ProgressRingPayload,
  ProgressRingPayloadSchema,
  type RecipeStepsPayload,
  RecipeStepsPayloadSchema,
  buildEmptyMoldPayload,
  parseMarkdownNoteFile,
  resolveSafeChild,
  withSpaceLock,
  writeCardDataFile
} from '../schema/index.js';
export function formatLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const ACTIVITY_HEATMAP_CARD: PackCardDef = {
  id: 'activity-heatmap',
  title: '近期生活活跃足迹',
  subtitle: '过去 4 周跨板块连续记录热力图',
  mold: 'heatmap-streak',
  dataFile: 'activity-heatmap.json',
  defaultSize: '2x1',
  homeFeatured: true
};

const WEEKLY_REVIEW_CARD: PackCardDef = {
  id: 'weekly-review',
  title: '本周生活与热爱复盘信',
  subtitle: '每周一次有温度的回顾，不做冰冷绩效考核',
  mold: 'markdown-note',
  dataFile: 'weekly-review.md',
  defaultSize: '2x1',
  homeFeatured: false
};

export interface TodayActivityBreakdown {
  completedTodos: number;
  inboxLines: number;
  workoutToday: number;
  weightLoggedToday: number;
  budgetLoggedToday: number;
  expenseNotesToday: number;
  studyProgressCurrent: number;
  readingQuotesToday: number;
  computedTotal: number;
  previousCount: number;
  finalCount: number;
  signals: string[];
}

export interface SyncTodayActivityOptions {
  now?: Date;
}

export interface SyncTodayActivityResult {
  todayDate: string;
  todayCount: number;
  previousCount: number;
  computedCount: number;
  currentStreak: number;
  bestStreak: number;
  unitLabel: string;
  breakdown: TodayActivityBreakdown;
}

export interface GenerateLocalWeeklyReviewOptions {
  syncActivityToday?: boolean;
  syncOnly?: boolean;
  now?: Date;
}

export interface LocalWeeklyReviewResult {
  ok: true;
  mode: 'draft' | 'sync-only';
  summary: string;
  generatedAt: string;
  activityCountToday: number;
  breakdown: TodayActivityBreakdown;
  weeklyReviewUpdated: boolean;
  populatedPacks: string[];
}

export function computeHeatmapLevel(
  count: number,
  targetPerDay: number
): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  const target = targetPerDay > 0 ? targetPerDay : 1;
  const ratio = count / target;
  if (ratio < 0.5) return 1;
  if (ratio < 1) return 2;
  if (ratio < 1.5) return 3;
  return 4;
}

function addDaysToIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map((n) => Number.parseInt(n, 10));
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return isoDate;
  }
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const year = utc.getUTCFullYear();
  const month = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const day = String(utc.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function recomputeHeatmapStreaks(
  entries: HeatmapStreakPayload['entries'],
  previousBest = 0,
  todayIso: string = formatLocalDateKey(new Date())
): { currentStreak: number; bestStreak: number } {
  const activeDates = Array.from(
    new Set(entries.filter((e) => e.count > 0).map((e) => e.date))
  ).sort();

  const activeSet = new Set(activeDates);

  let longest = 0;
  let run = 0;
  for (let i = 0; i < activeDates.length; i += 1) {
    if (i === 0) {
      run = 1;
    } else {
      const expectedNext = addDaysToIsoDate(activeDates[i - 1], 1);
      run = activeDates[i] === expectedNext ? run + 1 : 1;
    }
    if (run > longest) longest = run;
  }

  let current = 0;
  const yesterdayIso = addDaysToIsoDate(todayIso, -1);
  let cursor = activeSet.has(todayIso)
    ? todayIso
    : activeSet.has(yesterdayIso)
      ? yesterdayIso
      : null;

  while (cursor && activeSet.has(cursor)) {
    current += 1;
    cursor = addDaysToIsoDate(cursor, -1);
  }

  return {
    currentStreak: current,
    bestStreak: Math.max(previousBest, longest, current)
  };
}

function isDateMatchingToday(rawDate: string, now: Date): boolean {
  const trimmed = rawDate.trim();
  if (!trimmed) return false;
  const todayIso = formatLocalDateKey(now);
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const m = String(now.getMonth() + 1);
  const d = String(now.getDate());

  const normalized = trimmed.replace(/\//g, '-');
  return (
    normalized === todayIso ||
    normalized === `${mm}-${dd}` ||
    normalized === `${m}-${d}` ||
    normalized === `${yyyy}-${m}-${d}` ||
    trimmed === '今日' ||
    trimmed === '今天'
  );
}

function toLocalDateKeyFromIso(iso: string | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return formatLocalDateKey(new Date(ms));
}

function extractNoteLines(content: string): string[] {
  const trimmed = content.trim();
  if (!trimmed) return [];
  return trimmed
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^#{1,6}\s/.test(line) && !/^---+$/.test(line))
    .map((line) => line.replace(/^[-*+]\s+/, '').replace(/^\d+\.\s+/, '').trim())
    .filter(Boolean);
}

async function readJsonCardSafe<T>(
  spaceDir: string,
  packId: string,
  fileName: string,
  parser: { safeParse: (input: unknown) => { success: true; data: T } | { success: false } }
): Promise<T | null> {
  const filePath = resolveSafeChild(spaceDir, 'data', packId, fileName);
  if (!fsSync.existsSync(filePath)) {
    return null;
  }
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = parser.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function readMarkdownCardSafe(
  spaceDir: string,
  packId: string,
  fileName: string,
  fallbackTitle: string
): Promise<MarkdownNotePayload | null> {
  const filePath = resolveSafeChild(spaceDir, 'data', packId, fileName);
  if (!fsSync.existsSync(filePath)) {
    return null;
  }
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return parseMarkdownNoteFile(raw, fallbackTitle);
  } catch {
    return null;
  }
}

function diffDaysFromToday(targetIso: string, todayIso: string): number | null {
  const [ty, tm, td] = targetIso.split('-').map((n) => Number.parseInt(n, 10));
  const [ny, nm, nd] = todayIso.split('-').map((n) => Number.parseInt(n, 10));
  if (
    !Number.isFinite(ty) ||
    !Number.isFinite(tm) ||
    !Number.isFinite(td) ||
    !Number.isFinite(ny) ||
    !Number.isFinite(nm) ||
    !Number.isFinite(nd)
  ) {
    return null;
  }
  const targetMs = Date.UTC(ty, tm - 1, td);
  const todayMs = Date.UTC(ny, nm - 1, nd);
  return Math.round((targetMs - todayMs) / 86_400_000);
}

function formatNumberClean(val: number): string {
  return Number.isInteger(val) ? String(val) : String(Number(val.toFixed(1)));
}

export async function computeTodayActivityBreakdown(
  spaceDir: string,
  now: Date = new Date()
): Promise<TodayActivityBreakdown> {
  const todayIso = formatLocalDateKey(now);
  const todayMonthDay = todayIso.slice(5);

  const [
    top3,
    inboxNote,
    workoutStreak,
    weightTrend,
    monthlyBudget,
    expenseNote,
    studyProgress,
    readingQuotes,
    existingHeatmap
  ] = await Promise.all([
    readJsonCardSafe(spaceDir, 'core-focus', 'today-top3.json', ChecklistPayloadSchema),
    readMarkdownCardSafe(spaceDir, 'core-inbox', 'quick-inbox.md', '灵感记录'),
    readJsonCardSafe(spaceDir, 'pack-fitness', 'workout-streak.json', HeatmapStreakPayloadSchema),
    readJsonCardSafe(spaceDir, 'pack-fitness', 'weight-trend.json', MetricTrendPayloadSchema),
    readJsonCardSafe(spaceDir, 'pack-finance', 'monthly-budget.json', MetricTrendPayloadSchema),
    readMarkdownCardSafe(spaceDir, 'pack-finance', 'expense-notes.md', '一句话流水快记'),
    readJsonCardSafe(spaceDir, 'pack-learning', 'study-progress.json', ProgressRingPayloadSchema),
    readMarkdownCardSafe(spaceDir, 'pack-learning', 'reading-quotes.md', '阅读与播客金句本'),
    readJsonCardSafe(spaceDir, 'core-review', 'activity-heatmap.json', HeatmapStreakPayloadSchema)
  ]);

  const completedTodos = top3
    ? top3.groups.flatMap((g) => g.items).filter((item) => item.checked).length
    : 0;

  const inboxLines = inboxNote ? extractNoteLines(inboxNote.content).length : 0;

  const todayWorkoutEntry = workoutStreak?.entries.find((e) => e.date === todayIso);
  const workoutToday =
    todayWorkoutEntry && todayWorkoutEntry.count > 0 ? todayWorkoutEntry.count : 0;

  const weightLoggedToday = weightTrend
    ? weightTrend.points.filter((p) => isDateMatchingToday(p.date, now)).length
    : 0;

  const budgetLoggedToday = monthlyBudget
    ? monthlyBudget.points.filter((p) => isDateMatchingToday(p.date, now)).length
    : 0;

  const expenseLines = expenseNote ? extractNoteLines(expenseNote.content) : [];
  const expenseUpdatedToday = toLocalDateKeyFromIso(expenseNote?.updatedAt) === todayIso;
  const expenseTodayLines = expenseLines.filter(
    (line) => line.includes(todayIso) || line.includes(todayMonthDay)
  );
  const expenseNotesToday =
    expenseTodayLines.length > 0
      ? expenseTodayLines.length
      : expenseUpdatedToday
        ? expenseLines.length
        : 0;

  const studyProgressCurrent =
    studyProgress && studyProgress.current > 0 ? studyProgress.current : 0;

  const quoteLines = readingQuotes ? extractNoteLines(readingQuotes.content) : [];
  const quotesUpdatedToday = toLocalDateKeyFromIso(readingQuotes?.updatedAt) === todayIso;
  const readingQuotesToday =
    quoteLines.length > 0 && (!readingQuotes?.updatedAt || quotesUpdatedToday)
      ? quoteLines.length
      : 0;

  let computedTotal = 0;
  const signals: string[] = [];

  if (completedTodos > 0) {
    computedTotal += completedTodos;
    signals.push(`完成 ${completedTodos} 项待办`);
  }
  if (inboxLines > 0) {
    computedTotal += 1;
    signals.push(`记下 ${inboxLines} 条灵感`);
  }
  if (workoutToday > 0) {
    computedTotal += Math.max(1, Math.round(workoutToday));
    signals.push(`训练打卡 ${formatNumberClean(workoutToday)} 节`);
  }
  if (weightLoggedToday > 0) {
    computedTotal += 1;
    signals.push('记录今日体重');
  }
  if (budgetLoggedToday > 0 || expenseNotesToday > 0) {
    computedTotal += 1;
    signals.push('记录消费流水');
  }
  if (studyProgressCurrent > 0 || readingQuotesToday > 0) {
    computedTotal += 1;
    signals.push(
      studyProgressCurrent > 0
        ? `累计学习 ${formatNumberClean(studyProgressCurrent)} ${studyProgress?.unit ?? '小时'}`
        : `摘录 ${readingQuotesToday} 条金句`
    );
  }

  const existingEntry = existingHeatmap?.entries.find((e) => e.date === todayIso);
  const previousCount = existingEntry ? existingEntry.count : 0;
  const finalCount = Math.max(previousCount, computedTotal);

  return {
    completedTodos,
    inboxLines,
    workoutToday,
    weightLoggedToday,
    budgetLoggedToday,
    expenseNotesToday,
    studyProgressCurrent,
    readingQuotesToday,
    computedTotal,
    previousCount,
    finalCount,
    signals
  };
}

/**
 * Computes today's real activity count from actual `my-space/data/` files,
 * upserts today's `YYYY-MM-DD` entry in `core-review/activity-heatmap.json`
 * without ever wiping manual higher check-ins, and recomputes streaks.
 */
export async function syncTodayActivityHeatmap(
  spaceDir: string,
  options?: SyncTodayActivityOptions
): Promise<SyncTodayActivityResult> {
  const now = options?.now ?? new Date();
  const todayIso = formatLocalDateKey(now);

  return withSpaceLock(spaceDir, async () => {
    const breakdown = await computeTodayActivityBreakdown(spaceDir, now);
    const existing = await readJsonCardSafe(
      spaceDir,
      'core-review',
      'activity-heatmap.json',
      HeatmapStreakPayloadSchema
    );

    const basePayload: HeatmapStreakPayload =
      existing ??
      (buildEmptyMoldPayload(
        ACTIVITY_HEATMAP_CARD,
        'core-review'
      ) as HeatmapStreakPayload);

    const targetPerDay = basePayload.targetPerDay > 0 ? basePayload.targetPerDay : 2;
    const unitLabel = basePayload.unitLabel || '次联动打卡';
    const nextEntries = [...basePayload.entries];
    const existingIdx = nextEntries.findIndex((e) => e.date === todayIso);
    const existingEntry = existingIdx >= 0 ? nextEntries[existingIdx] : undefined;
    const previousCount = existingEntry ? existingEntry.count : 0;
    const finalCount = Math.max(previousCount, breakdown.computedTotal);
    const nextLevel = computeHeatmapLevel(finalCount, targetPerDay);

    const autoNote =
      breakdown.signals.length > 0
        ? breakdown.signals.join(' · ').slice(0, 160)
        : undefined;
    const preservedNote =
      existingEntry?.note && existingEntry.note.trim().length > 0
        ? existingEntry.note
        : undefined;
    const nextNote =
      finalCount > previousCount
        ? (autoNote ?? preservedNote)
        : (preservedNote ?? autoNote);

    const nextEntry = {
      date: todayIso,
      count: finalCount,
      level: nextLevel,
      ...(nextNote ? { note: nextNote } : {})
    };

    if (existingIdx >= 0) {
      nextEntries[existingIdx] = nextEntry;
    } else if (finalCount > 0) {
      nextEntries.push(nextEntry);
    }
    nextEntries.sort((a, b) => a.date.localeCompare(b.date));

    const { currentStreak, bestStreak } = recomputeHeatmapStreaks(
      nextEntries,
      basePayload.bestStreak ?? 0,
      todayIso
    );

    const nextPayload: HeatmapStreakPayload = {
      ...basePayload,
      title: basePayload.title ?? ACTIVITY_HEATMAP_CARD.title,
      unitLabel,
      targetPerDay,
      currentStreak,
      bestStreak,
      entries: nextEntries
    };

    const heatmapPath = resolveSafeChild(
      spaceDir,
      'data',
      'core-review',
      ACTIVITY_HEATMAP_CARD.dataFile
    );
    await writeCardDataFile(heatmapPath, ACTIVITY_HEATMAP_CARD, nextPayload);

    return {
      todayDate: todayIso,
      todayCount: finalCount,
      previousCount,
      computedCount: breakdown.computedTotal,
      currentStreak,
      bestStreak,
      unitLabel,
      breakdown: {
        ...breakdown,
        previousCount,
        finalCount
      }
    };
  });
}

function summarizeChecklist(payload: ChecklistPayload | null): {
  total: number;
  done: number;
  pending: number;
  doneTexts: string[];
  pendingTexts: string[];
} {
  if (!payload) {
    return { total: 0, done: 0, pending: 0, doneTexts: [], pendingTexts: [] };
  }
  const items = payload.groups.flatMap((g) => g.items);
  const doneItems = items.filter((i) => i.checked);
  const pendingItems = items.filter((i) => !i.checked);
  return {
    total: items.length,
    done: doneItems.length,
    pending: pendingItems.length,
    doneTexts: doneItems.map((i) => i.text),
    pendingTexts: pendingItems.map((i) => i.text)
  };
}

function getNearestEvent(
  payload: CountdownAlertPayload | null,
  todayIso: string
): { label: string; targetDate: string; daysRemaining: number | null } | null {
  if (!payload || payload.events.length === 0) return null;
  const enriched = payload.events.map((evt) => ({
    label: evt.label,
    targetDate: evt.targetDate,
    daysRemaining: diffDaysFromToday(evt.targetDate, todayIso)
  }));
  const upcoming = enriched
    .filter((e) => e.daysRemaining === null || e.daysRemaining >= 0)
    .sort((a, b) => (a.daysRemaining ?? 9999) - (b.daysRemaining ?? 9999));
  return upcoming[0] ?? enriched[0];
}

function formatDaysHint(daysRemaining: number | null): string {
  if (daysRemaining === null) return '';
  if (daysRemaining === 0) return '（就在今天）';
  if (daysRemaining > 0) return `（还有 ${daysRemaining} 天）`;
  return `（已过 ${Math.abs(daysRemaining)} 天）`;
}

/**
 * Zero-token local weekly review synthesizer across all 9 official packs.
 * Reads ONLY real files in `my-space/data/`, never invents fake data.
 *
 * - `syncOnly: true`: ONLY updates `core-review/activity-heatmap.json` and leaves
 *   `core-review/weekly-review.md` completely untouched.
 * - `syncActivityToday: true`: updates today's heatmap first, then writes the
 *   Markdown weekly review draft to `core-review/weekly-review.md`.
 */
export async function generateLocalWeeklyReview(
  spaceDir: string,
  opts?: GenerateLocalWeeklyReviewOptions
): Promise<LocalWeeklyReviewResult> {
  const now = opts?.now ?? new Date();
  const todayIso = formatLocalDateKey(now);
  const generatedAt = now.toISOString();

  return withSpaceLock(spaceDir, async () => {
    if (opts?.syncOnly) {
      const syncRes = await syncTodayActivityHeatmap(spaceDir, { now });
      const summary =
        syncRes.todayCount > 0
          ? `已同步今日活跃度：今日累计 ${syncRes.todayCount} ${syncRes.unitLabel}（当前连续 ${syncRes.currentStreak} 天）。`
          : `已同步今日活跃度：今天暂未检测到新的完成记录（今日 0 ${syncRes.unitLabel}）。`;
      return {
        ok: true,
        mode: 'sync-only',
        summary,
        generatedAt,
        activityCountToday: syncRes.todayCount,
        breakdown: syncRes.breakdown,
        weeklyReviewUpdated: false,
        populatedPacks: []
      };
    }

    let syncResult: SyncTodayActivityResult | null = null;
    if (opts?.syncActivityToday) {
      syncResult = await syncTodayActivityHeatmap(spaceDir, { now });
    }

    const breakdown =
      syncResult?.breakdown ?? (await computeTodayActivityBreakdown(spaceDir, now));
    const activityCountToday = syncResult?.todayCount ?? breakdown.finalCount;

    const [
      top3,
      inboxNote,
      triageChecklist,
      activityHeatmap,
      existingWeeklyReview,
      weightTrend,
      workoutStreak,
      splitPlan,
      fatLossGoal,
      wishlistSaving,
      monthlyBudget,
      expenseNote,
      mediaShelf,
      studyProgress,
      readingQuotes,
      tonightRecipe,
      groceryList,
      fridgeNote,
      petCountdowns,
      petWeight,
      petCareChecklist,
      tripCountdown,
      packingChecklist,
      weekendSpots
    ] = await Promise.all([
      readJsonCardSafe(spaceDir, 'core-focus', 'today-top3.json', ChecklistPayloadSchema),
      readMarkdownCardSafe(spaceDir, 'core-inbox', 'quick-inbox.md', '灵感记录'),
      readJsonCardSafe(spaceDir, 'core-inbox', 'pending-triage.json', ChecklistPayloadSchema),
      readJsonCardSafe(spaceDir, 'core-review', 'activity-heatmap.json', HeatmapStreakPayloadSchema),
      readMarkdownCardSafe(spaceDir, 'core-review', 'weekly-review.md', WEEKLY_REVIEW_CARD.title),
      readJsonCardSafe(spaceDir, 'pack-fitness', 'weight-trend.json', MetricTrendPayloadSchema),
      readJsonCardSafe(spaceDir, 'pack-fitness', 'workout-streak.json', HeatmapStreakPayloadSchema),
      readJsonCardSafe(spaceDir, 'pack-fitness', 'split-plan.json', RecipeStepsPayloadSchema),
      readJsonCardSafe(spaceDir, 'pack-fitness', 'fat-loss-goal.json', ProgressRingPayloadSchema),
      readJsonCardSafe(spaceDir, 'pack-finance', 'wishlist-saving.json', ProgressRingPayloadSchema),
      readJsonCardSafe(spaceDir, 'pack-finance', 'monthly-budget.json', MetricTrendPayloadSchema),
      readMarkdownCardSafe(spaceDir, 'pack-finance', 'expense-notes.md', '一句话流水快记'),
      readJsonCardSafe(spaceDir, 'pack-learning', 'media-shelf.json', GalleryShelfPayloadSchema),
      readJsonCardSafe(spaceDir, 'pack-learning', 'study-progress.json', ProgressRingPayloadSchema),
      readMarkdownCardSafe(spaceDir, 'pack-learning', 'reading-quotes.md', '阅读与播客金句本'),
      readJsonCardSafe(spaceDir, 'pack-chef', 'tonight-recipe.json', RecipeStepsPayloadSchema),
      readJsonCardSafe(spaceDir, 'pack-chef', 'grocery-list.json', ChecklistPayloadSchema),
      readMarkdownCardSafe(spaceDir, 'pack-chef', 'fridge-inventory.md', '冰箱实时余粮池'),
      readJsonCardSafe(spaceDir, 'pack-pet', 'pet-countdowns.json', CountdownAlertPayloadSchema),
      readJsonCardSafe(spaceDir, 'pack-pet', 'pet-weight.json', MetricTrendPayloadSchema),
      readJsonCardSafe(spaceDir, 'pack-pet', 'pet-care-checklist.json', ChecklistPayloadSchema),
      readJsonCardSafe(spaceDir, 'pack-travel', 'trip-countdown.json', CountdownAlertPayloadSchema),
      readJsonCardSafe(spaceDir, 'pack-travel', 'packing-checklist.json', ChecklistPayloadSchema),
      readJsonCardSafe(spaceDir, 'pack-travel', 'weekend-spots.json', GalleryShelfPayloadSchema)
    ]);

    const sevenDaysAgoIso = addDaysToIsoDate(todayIso, -6);
    const populatedPacks: string[] = [];
    const packLines: string[] = [];
    const highlights: string[] = [];
    const followUps: string[] = [];

    // 1. core-focus
    const focusStats = summarizeChecklist(top3);
    if (focusStats.total > 0) {
      populatedPacks.push('core-focus');
      const parts = [`已完成 ${focusStats.done}/${focusStats.total} 项`];
      if (focusStats.doneTexts.length > 0) {
        parts.push(`已完成：${focusStats.doneTexts.slice(0, 3).join('、')}`);
        highlights.push(`今日主焦已完成 ${focusStats.done} 项要事`);
      }
      if (focusStats.pendingTexts.length > 0) {
        parts.push(`待推进：${focusStats.pendingTexts.slice(0, 2).join('、')}`);
        followUps.push(`继续推进待办「${focusStats.pendingTexts[0]}」`);
      }
      packLines.push(`- **今日主焦**：${parts.join('；')}`);
    }

    // 2. core-inbox
    const inboxLines = inboxNote ? extractNoteLines(inboxNote.content) : [];
    const triageStats = summarizeChecklist(triageChecklist);
    if (inboxLines.length > 0 || triageStats.total > 0) {
      populatedPacks.push('core-inbox');
      const parts: string[] = [];
      if (inboxLines.length > 0) {
        parts.push(`灵感速记 ${inboxLines.length} 条`);
      }
      if (triageStats.total > 0) {
        parts.push(`待整理清单已完成 ${triageStats.done}/${triageStats.total} 项`);
      }
      packLines.push(`- **灵感收件箱**：${parts.join('，')}`);
      if (triageStats.pending > 0) {
        followUps.push(`抽空清理收件箱里剩余的 ${triageStats.pending} 项待整理事项`);
      }
    }

    // 3. core-review (activity heatmap)
    const recentActivityEntries = (activityHeatmap?.entries ?? []).filter(
      (e) => e.date >= sevenDaysAgoIso && e.date <= todayIso && e.count > 0
    );
    const recentActivitySum = recentActivityEntries.reduce((sum, e) => sum + e.count, 0);
    if (recentActivityEntries.length > 0) {
      populatedPacks.push('core-review');
      const unitLabel = activityHeatmap?.unitLabel || '次联动打卡';
      const streak = activityHeatmap?.currentStreak ?? 0;
      packLines.push(
        `- **活跃足迹**：近 7 天活跃 ${recentActivityEntries.length} 天（累计 ${formatNumberClean(recentActivitySum)} ${unitLabel}，当前连续 ${streak} 天）`
      );
      if (streak >= 2) {
        highlights.push(`保持了连续 ${streak} 天的生活活跃节奏`);
      }
    }

    // 4. pack-fitness
    const fitnessParts: string[] = [];
    const recentWorkouts = (workoutStreak?.entries ?? []).filter(
      (e) => e.date >= sevenDaysAgoIso && e.date <= todayIso && e.count > 0
    );
    if (recentWorkouts.length > 0) {
      const unit = workoutStreak?.unitLabel || '节训练';
      const totalSessions = recentWorkouts.reduce((sum, e) => sum + e.count, 0);
      fitnessParts.push(
        `近 7 天训练 ${recentWorkouts.length} 天（共 ${formatNumberClean(totalSessions)} ${unit}）`
      );
      highlights.push(`本周完成 ${recentWorkouts.length} 天运动训练打卡`);
    }
    if (weightTrend && weightTrend.points.length > 0) {
      const pts = weightTrend.points;
      const latest = pts[pts.length - 1];
      const first = pts[0];
      const delta = pts.length > 1 ? latest.value - first.value : null;
      const deltaText =
        delta !== null && delta !== 0
          ? `（较早期 ${delta > 0 ? '+' : ''}${formatNumberClean(delta)} ${weightTrend.unit}）`
          : '';
      fitnessParts.push(`最新体重 ${formatNumberClean(latest.value)} ${weightTrend.unit}${deltaText}`);
    }
    if (fatLossGoal && fatLossGoal.current > 0) {
      const pct = Math.min(100, Math.round((fatLossGoal.current / fatLossGoal.target) * 100));
      fitnessParts.push(
        `${fatLossGoal.label} ${formatNumberClean(fatLossGoal.current)}/${formatNumberClean(fatLossGoal.target)} ${fatLossGoal.unit}（${pct}%）`
      );
    }
    if (splitPlan && splitPlan.steps.length > 0) {
      fitnessParts.push(`训练计划含 ${splitPlan.steps.length} 个动作环节`);
    }
    if (fitnessParts.length > 0) {
      populatedPacks.push('pack-fitness');
      packLines.push(`- **健身减脂**：${fitnessParts.join('；')}`);
    }

    // 5. pack-finance
    const financeParts: string[] = [];
    if (wishlistSaving && wishlistSaving.current > 0) {
      const pct = Math.min(100, Math.round((wishlistSaving.current / wishlistSaving.target) * 100));
      financeParts.push(
        `${wishlistSaving.label} ${formatNumberClean(wishlistSaving.current)}/${formatNumberClean(wishlistSaving.target)} ${wishlistSaving.unit}（${pct}%）`
      );
      highlights.push(`心愿基金已蓄力至 ${pct}%`);
    }
    if (monthlyBudget && monthlyBudget.points.length > 0) {
      const latest = monthlyBudget.points[monthlyBudget.points.length - 1];
      const total = monthlyBudget.points.reduce((sum, p) => sum + p.value, 0);
      financeParts.push(
        `预算趋势已记 ${monthlyBudget.points.length} 笔（最近「${latest.date}」${formatNumberClean(latest.value)} ${monthlyBudget.unit}，累计 ${formatNumberClean(total)} ${monthlyBudget.unit}）`
      );
    }
    const expenseLines = expenseNote ? extractNoteLines(expenseNote.content) : [];
    if (expenseLines.length > 0) {
      financeParts.push(`花销流水快记 ${expenseLines.length} 条`);
    }
    if (financeParts.length > 0) {
      populatedPacks.push('pack-finance');
      packLines.push(`- **攒钱与预算**：${financeParts.join('；')}`);
    }

    // 6. pack-learning
    const learningParts: string[] = [];
    if (mediaShelf && mediaShelf.items.length > 0) {
      const finished = mediaShelf.items.filter((i) =>
        ['已读完', '已看完', '已听完', '已完成'].includes(i.status)
      );
      const ongoing = mediaShelf.items.filter((i) =>
        ['在读', '在看', '在听'].includes(i.status)
      );
      const sample = (ongoing.length > 0 ? ongoing : mediaShelf.items)
        .slice(0, 2)
        .map((i) => `《${i.title}》`)
        .join('、');
      learningParts.push(
        `书影架收录 ${mediaShelf.items.length} 部（进行中 ${ongoing.length} / 已完成 ${finished.length}，如 ${sample}）`
      );
      if (finished.length > 0) {
        highlights.push(`完成了 ${finished.length} 部书影/播客输入`);
      }
    }
    if (studyProgress && studyProgress.current > 0) {
      learningParts.push(
        `${studyProgress.label} ${formatNumberClean(studyProgress.current)}/${formatNumberClean(studyProgress.target)} ${studyProgress.unit}`
      );
    }
    const quoteLines = readingQuotes ? extractNoteLines(readingQuotes.content) : [];
    if (quoteLines.length > 0) {
      learningParts.push(`金句摘录 ${quoteLines.length} 条`);
    }
    if (learningParts.length > 0) {
      populatedPacks.push('pack-learning');
      packLines.push(`- **阅读与充电**：${learningParts.join('；')}`);
    }

    // 7. pack-chef
    const chefParts: string[] = [];
    if (tonightRecipe && (tonightRecipe.steps.length > 0 || tonightRecipe.ingredients.length > 0)) {
      const missingCount = tonightRecipe.ingredients.filter((i) => i.inStock === false).length;
      const missingHint = missingCount > 0 ? `（缺料 ${missingCount} 项）` : '';
      chefParts.push(`已安排菜谱「${tonightRecipe.title || '今晚菜谱'}」${missingHint}`);
    }
    const groceryStats = summarizeChecklist(groceryList);
    if (groceryStats.total > 0) {
      chefParts.push(`买菜清单已完成 ${groceryStats.done}/${groceryStats.total} 项`);
      if (groceryStats.pending > 0) {
        followUps.push(`顺路补齐买菜清单剩余 ${groceryStats.pending} 项食材`);
      }
    }
    const fridgeLines = fridgeNote ? extractNoteLines(fridgeNote.content) : [];
    if (fridgeLines.length > 0) {
      chefParts.push(`冰箱余粮记录 ${fridgeLines.length} 条`);
    }
    if (chefParts.length > 0) {
      populatedPacks.push('pack-chef');
      packLines.push(`- **每日私厨**：${chefParts.join('；')}`);
    }

    // 8. pack-pet
    const petParts: string[] = [];
    const nearestPetEvent = getNearestEvent(petCountdowns, todayIso);
    if (nearestPetEvent) {
      petParts.push(
        `最近提醒「${nearestPetEvent.label}」${nearestPetEvent.targetDate}${formatDaysHint(nearestPetEvent.daysRemaining)}`
      );
      if (nearestPetEvent.daysRemaining !== null && nearestPetEvent.daysRemaining <= 7) {
        followUps.push(`关注养宠节点「${nearestPetEvent.label}」（${nearestPetEvent.targetDate}）`);
      }
    }
    if (petWeight && petWeight.points.length > 0) {
      const latest = petWeight.points[petWeight.points.length - 1];
      petParts.push(`最新体重 ${formatNumberClean(latest.value)} ${petWeight.unit}`);
    }
    const petCareStats = summarizeChecklist(petCareChecklist);
    if (petCareStats.total > 0) {
      petParts.push(`护理与补货已完成 ${petCareStats.done}/${petCareStats.total} 项`);
    }
    if (petParts.length > 0) {
      populatedPacks.push('pack-pet');
      packLines.push(`- **养宠照护**：${petParts.join('；')}`);
    }

    // 9. pack-travel
    const travelParts: string[] = [];
    const nearestTrip = getNearestEvent(tripCountdown, todayIso);
    if (nearestTrip) {
      travelParts.push(
        `下一次出发「${nearestTrip.label}」${nearestTrip.targetDate}${formatDaysHint(nearestTrip.daysRemaining)}`
      );
      if (nearestTrip.daysRemaining !== null && nearestTrip.daysRemaining <= 14) {
        followUps.push(`行前核对「${nearestTrip.label}」所需装备与行程细节`);
      }
    }
    const packingStats = summarizeChecklist(packingChecklist);
    if (packingStats.total > 0) {
      travelParts.push(`装备清单已备 ${packingStats.done}/${packingStats.total} 项`);
    }
    if (weekendSpots && weekendSpots.items.length > 0) {
      const spotTitles = weekendSpots.items
        .slice(0, 2)
        .map((s) => s.title)
        .join('、');
      travelParts.push(`收藏周末目的地 ${weekendSpots.items.length} 处（如 ${spotTitles}）`);
    }
    if (travelParts.length > 0) {
      populatedPacks.push('pack-travel');
      packLines.push(`- **旅行与周末**：${travelParts.join('；')}`);
    }

    const sections: string[] = [];
    sections.push(`## 本周生活复盘草稿（${todayIso} · 本地零额度汇总）`);

    if (populatedPacks.length === 0) {
      sections.push(
        '',
        '目前工作台里还没有记录下真实的生活数据，因此这份草稿先保持诚实留白，不为你编造任何示例进展。',
        '',
        '### 从哪一步开始最轻松',
        '- 在「今日三件要事」写下今天最想推进的 1 件事并勾选完成；',
        '- 或在灵感速记、训练打卡、体重、花销或书影架里随手记录一笔；',
        '- 积累几次记录后再点「汇总本周复盘草稿」，这里会自动按你的真实数据整理周报。',
        '',
        '### 本周随手记',
        '- （可以直接在这里写下这一周的一句话感受）'
      );
    } else {
      sections.push(
        `已扫描并汇总 **${populatedPacks.length}** 个有真实记录的生活板块（全部基于本地真实数据，0 AI 额度）。`,
        '',
        '### 各板块真实进展',
        ...packLines
      );

      if (highlights.length > 0) {
        sections.push('', '### 本周做得不错的几件小事');
        for (const h of highlights.slice(0, 4)) {
          sections.push(`- ${h}`);
        }
      }

      sections.push('', '### 下周温柔调整与小期待');
      if (followUps.length > 0) {
        for (const f of followUps.slice(0, 4)) {
          sections.push(`- ${f}`);
        }
      } else {
        sections.push('- 保持现在的轻盈节奏，挑一件下周最想慢慢做好的小事写在这里。');
      }
    }

    const preservedTags =
      existingWeeklyReview && existingWeeklyReview.tags.length > 0
        ? existingWeeklyReview.tags
        : ['周复盘'];
    const preservedTitle =
      existingWeeklyReview?.title?.trim() || WEEKLY_REVIEW_CARD.title;

    const notePayload: MarkdownNotePayload = {
      title: preservedTitle,
      content: sections.join('\n'),
      tags: preservedTags,
      mood: populatedPacks.length > 0 ? '踏实回顾' : '轻装起步',
      pinnedQuote:
        populatedPacks.length > 0
          ? `本周共汇总 ${populatedPacks.length} 个板块的真实足迹，看见自己认真生活过的证据。`
          : '从今天的第一笔真实记录开始，慢慢积累属于自己的生活复盘。',
      updatedAt: generatedAt
    };

    const reviewPath = resolveSafeChild(
      spaceDir,
      'data',
      'core-review',
      WEEKLY_REVIEW_CARD.dataFile
    );
    await writeCardDataFile(reviewPath, WEEKLY_REVIEW_CARD, notePayload);

    const summary =
      populatedPacks.length > 0
        ? `已生成本周复盘草稿（0 额度）：基于 ${populatedPacks.length} 个有数据的板块汇总${
            opts?.syncActivityToday ? `，并同步今日活跃度为 ${activityCountToday}` : ''
          }。`
        : `已生成空白引导版周复盘草稿（0 额度）：当前暂无已记录的板块数据，未编造任何示例内容${
            opts?.syncActivityToday ? `，今日活跃度已同步为 ${activityCountToday}` : ''
          }。`;

    return {
      ok: true,
      mode: 'draft',
      summary,
      generatedAt,
      activityCountToday,
      breakdown,
      weeklyReviewUpdated: true,
      populatedPacks
    };
  });
}
