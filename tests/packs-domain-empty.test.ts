import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type ChecklistPayload,
  type CountdownAlertPayload,
  type GalleryShelfPayload,
  type HeatmapStreakPayload,
  type MarkdownNotePayload,
  type MetricTrendPayload,
  type PackCardDef,
  type PackManifest,
  PackManifestSchema,
  PluginManifestSchema,
  type ProgressRingPayload,
  type RecipeStepsPayload,
  buildEmptyMoldPayload,
  parseMarkdownNoteFile,
  pluginToPackManifest,
  resolveRepoRoot,
  serializeMarkdownNoteFile,
  validateMoldPayload
} from '../core/schema/index.js';
import { createWorkbenchServer } from '../core/server/index.js';
import { formatLocalDateKey } from '../core/server/local-briefing.js';
import {
  generateLocalWeeklyReview,
  syncTodayActivityHeatmap
} from '../core/server/local-review.js';

const CORE_PACK_IDS = ['core-focus', 'core-inbox', 'core-jarvis'] as const;

const DOMAIN_CARD_FIXTURES: Array<{ packId: string; card: PackCardDef }> = [
  { packId: 'core-review', card: { id: 'activity-heatmap', title: '近期活跃足迹', mold: 'heatmap-streak', dataFile: 'activity-heatmap.json', defaultSize: '2x1', homeFeatured: true } },
  { packId: 'core-review', card: { id: 'weekly-review', title: '本周复盘信', mold: 'markdown-note', dataFile: 'weekly-review.md', defaultSize: '2x1', homeFeatured: false } },
  { packId: 'pack-chef', card: { id: 'tonight-recipe', title: '今晚主菜', mold: 'recipe-steps', dataFile: 'tonight-recipe.json', defaultSize: '2x2', homeFeatured: true } },
  { packId: 'pack-chef', card: { id: 'grocery-list', title: '顺路买菜清单', mold: 'checklist-card', dataFile: 'grocery-list.json', defaultSize: '1x1', homeFeatured: true } },
  { packId: 'pack-chef', card: { id: 'fridge-inventory', title: '冰箱余粮池', mold: 'markdown-note', dataFile: 'fridge-inventory.md', defaultSize: '1x1', homeFeatured: false } },
  { packId: 'pack-finance', card: { id: 'wishlist-saving', title: '心愿蓄力条', mold: 'progress-ring', dataFile: 'wishlist-saving.json', defaultSize: '1x1', homeFeatured: true } },
  { packId: 'pack-finance', card: { id: 'monthly-budget', title: '月度预算水位', mold: 'metric-trend', dataFile: 'monthly-budget.json', defaultSize: '2x1', homeFeatured: false } },
  { packId: 'pack-finance', card: { id: 'expense-notes', title: '流水快记', mold: 'markdown-note', dataFile: 'expense-notes.md', defaultSize: '1x1', homeFeatured: false } },
  { packId: 'pack-fitness', card: { id: 'weight-trend', title: '体重趋势', mold: 'metric-trend', dataFile: 'weight-trend.json', defaultSize: '2x1', homeFeatured: true } },
  { packId: 'pack-fitness', card: { id: 'workout-streak', title: '训练热力图', mold: 'heatmap-streak', dataFile: 'workout-streak.json', defaultSize: '1x1', homeFeatured: true } },
  { packId: 'pack-fitness', card: { id: 'split-plan', title: '分化训练计划', mold: 'recipe-steps', dataFile: 'split-plan.json', defaultSize: '1x1', homeFeatured: false } },
  { packId: 'pack-fitness', card: { id: 'fat-loss-goal', title: '减脂进度环', mold: 'progress-ring', dataFile: 'fat-loss-goal.json', defaultSize: '1x1', homeFeatured: false } },
  { packId: 'pack-learning', card: { id: 'media-shelf', title: '书影架', mold: 'gallery-shelf', dataFile: 'media-shelf.json', defaultSize: '2x1', homeFeatured: true } },
  { packId: 'pack-learning', card: { id: 'study-progress', title: '学习进度', mold: 'progress-ring', dataFile: 'study-progress.json', defaultSize: '1x1', homeFeatured: false } },
  { packId: 'pack-learning', card: { id: 'reading-quotes', title: '读书金句', mold: 'markdown-note', dataFile: 'reading-quotes.md', defaultSize: '1x1', homeFeatured: false } },
  { packId: 'pack-pet', card: { id: 'pet-countdowns', title: '健康倒计时', mold: 'countdown-alert', dataFile: 'pet-countdowns.json', defaultSize: '1x1', homeFeatured: true } },
  { packId: 'pack-pet', card: { id: 'pet-weight', title: '毛孩子体重', mold: 'metric-trend', dataFile: 'pet-weight.json', defaultSize: '2x1', homeFeatured: false } },
  { packId: 'pack-pet', card: { id: 'pet-care-checklist', title: '照料清单', mold: 'checklist-card', dataFile: 'pet-care-checklist.json', defaultSize: '1x1', homeFeatured: false } },
  { packId: 'pack-travel', card: { id: 'trip-countdown', title: '出发倒计时', mold: 'countdown-alert', dataFile: 'trip-countdown.json', defaultSize: '1x1', homeFeatured: true } },
  { packId: 'pack-travel', card: { id: 'packing-checklist', title: '打包清单', mold: 'checklist-card', dataFile: 'packing-checklist.json', defaultSize: '2x1', homeFeatured: false } },
  { packId: 'pack-travel', card: { id: 'weekend-spots', title: '周末好去处', mold: 'gallery-shelf', dataFile: 'weekend-spots.json', defaultSize: '2x1', homeFeatured: false } }
];

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) {
      await fn();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

interface SseClient {
  events: Array<{ event: string; data: Record<string, unknown> }>;
  waitForEvent: (
    eventName: string,
    predicate?: (data: Record<string, unknown>) => boolean,
    timeoutMs?: number
  ) => Promise<{ event: string; data: Record<string, unknown> }>;
  close: () => void;
}

async function openSse(url: string): Promise<SseClient> {
  return await new Promise((resolve, reject) => {
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const listeners = new Set<() => void>();
    let buffer = '';
    let settled = false;

    const req = http.get(url, (res) => {
      res.setEncoding('utf-8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        if (!settled && buffer.includes(': connected')) {
          settled = true;
          resolve({
            events,
            waitForEvent: async (eventName, predicate, timeoutMs = 4000) => {
              const findMatch = () =>
                events.find(
                  (e) =>
                    e.event === eventName && (!predicate || predicate(e.data))
                );
              const existing = findMatch();
              if (existing) return existing;

              return await new Promise((resWait, rejWait) => {
                const timer = setTimeout(() => {
                  listeners.delete(check);
                  rejWait(
                    new Error(
                      `Timed out waiting for SSE event "${eventName}". Received: ${events
                        .map((e) => e.event)
                        .join(', ')}`
                    )
                  );
                }, timeoutMs);
                const check = () => {
                  const found = findMatch();
                  if (found) {
                    clearTimeout(timer);
                    listeners.delete(check);
                    resWait(found);
                  }
                };
                listeners.add(check);
              });
            },
            close: () => {
              req.destroy();
            }
          });
        }

        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          if (!frame.trim() || frame.startsWith(':')) continue;
          let eventName = 'message';
          let dataRaw = '';
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) {
              eventName = line.slice('event:'.length).trim();
            } else if (line.startsWith('data:')) {
              dataRaw += line.slice('data:'.length).trim();
            }
          }
          if (dataRaw) {
            events.push({
              event: eventName,
              data: JSON.parse(dataRaw) as Record<string, unknown>
            });
            for (const fn of listeners) fn();
          }
        }
      });
    });

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

async function loadManifest(repoRoot: string, packId: string): Promise<PackManifest> {
  const raw = await fs.readFile(
    path.join(repoRoot, 'plugins', packId, 'plugin.json'),
    'utf-8'
  );
  const pluginManifest = PluginManifestSchema.parse(JSON.parse(raw));
  return pluginToPackManifest(pluginManifest, 'official')!;
}

describe('Core official plugin manifests: zero demo persona leakage', () => {
  it('validates all 3 core plugin manifests and confirms zero persona/jargon leakage', async () => {
    const repoRoot = resolveRepoRoot();
    const forbiddenTokens = ['煤球', '富士 35mm', '跨年短途计划', '18 分钟'];

    for (const packId of CORE_PACK_IDS) {
      const manifest = await loadManifest(repoRoot, packId);
      expect(manifest.id).toBe(packId);
      expect(manifest.cards.length).toBeGreaterThanOrEqual(1);
      const raw = await fs.readFile(
        path.join(repoRoot, 'plugins', packId, 'plugin.json'),
        'utf-8'
      );
      for (const token of forbiddenTokens) {
        expect(raw, `${packId}/plugin.json must not contain "${token}"`).not.toContain(
          token
        );
      }
      // Every crossPackLink in shipped core plugins must target an existing core plugin
      for (const link of manifest.crossPackLinks) {
        expect(CORE_PACK_IDS).toContain(link.targetPackId);
      }
    }
  });
});

describe('Domain-accurate buildEmptyMoldPayload() across all 21 official cards', () => {
  it('produces valid, domain-accurate empty payloads for all 21 official cards (both 2-arg and 1-arg)', async () => {
    const cardsByKey = new Map<string, { packId: string; card: PackCardDef }>();

    for (const { packId, card } of DOMAIN_CARD_FIXTURES) {
      const payload2Arg = buildEmptyMoldPayload(card, packId);
      const payload1Arg = buildEmptyMoldPayload(card);
      expect(payload1Arg).toEqual(payload2Arg);

      const validated = validateMoldPayload(card.mold, payload2Arg);
      expect(
        validated.success,
        `Empty payload for ${packId}/${card.id} (${card.mold}) must pass Zod validation`
      ).toBe(true);

      cardsByKey.set(`${packId}/${card.id}`, { packId, card });
    }

    expect(cardsByKey.size).toBe(21);

    const getEmpty = <T>(key: string): T => {
      const entry = cardsByKey.get(key);
      expect(entry, `Missing card ${key}`).toBeDefined();
      return buildEmptyMoldPayload(entry!.card, entry!.packId) as T;
    };

    // 1. core-review (2 cards)
    const activityHeatmap = getEmpty<HeatmapStreakPayload>('core-review/activity-heatmap');
    expect(activityHeatmap).toMatchObject({
      unitLabel: '次联动打卡',
      targetPerDay: 2,
      currentStreak: 0,
      bestStreak: 0,
      entries: []
    });
    const weeklyReview = getEmpty<MarkdownNotePayload>('core-review/weekly-review');
    expect(weeklyReview).toMatchObject({
      content: '',
      tags: ['周复盘']
    });

    // 2. pack-chef (3 cards)
    const tonightRecipe = getEmpty<RecipeStepsPayload>('pack-chef/tonight-recipe');
    expect(tonightRecipe).toMatchObject({
      prepTimeMinutes: 0,
      tags: ['快手私厨'],
      ingredients: [],
      steps: []
    });
    const groceryList = getEmpty<ChecklistPayload>('pack-chef/grocery-list');
    expect(groceryList.groups).toEqual([
      { id: 'produce', label: '生鲜蔬菜', items: [] },
      { id: 'protein-pantry', label: '蛋白与调味', items: [] }
    ]);
    const fridgeInventory = getEmpty<MarkdownNotePayload>('pack-chef/fridge-inventory');
    expect(fridgeInventory).toMatchObject({
      content: '',
      tags: ['清库存']
    });

    // 3. pack-finance (3 cards)
    const wishlistSaving = getEmpty<ProgressRingPayload>('pack-finance/wishlist-saving');
    expect(wishlistSaving).toMatchObject({
      label: '我的心愿基金',
      current: 0,
      target: 3000,
      unit: '元',
      variant: 'bar',
      milestones: []
    });
    const monthlyBudget = getEmpty<MetricTrendPayload>('pack-finance/monthly-budget');
    expect(monthlyBudget).toMatchObject({
      metricName: '每周可变消费支出',
      unit: '元',
      chartType: 'bar',
      points: []
    });
    const expenseNotes = getEmpty<MarkdownNotePayload>('pack-finance/expense-notes');
    expect(expenseNotes).toMatchObject({
      content: '',
      tags: ['记账']
    });

    // 4. pack-fitness (4 cards)
    const weightTrend = getEmpty<MetricTrendPayload>('pack-fitness/weight-trend');
    expect(weightTrend).toMatchObject({
      metricName: '晨起空腹体重',
      unit: 'kg',
      chartType: 'line',
      points: []
    });
    const workoutStreak = getEmpty<HeatmapStreakPayload>('pack-fitness/workout-streak');
    expect(workoutStreak).toMatchObject({
      unitLabel: '节训练',
      targetPerDay: 1,
      currentStreak: 0,
      bestStreak: 0,
      entries: []
    });
    const splitPlan = getEmpty<RecipeStepsPayload>('pack-fitness/split-plan');
    expect(splitPlan).toMatchObject({
      prepTimeMinutes: 0,
      tags: ['力量训练'],
      ingredients: [],
      steps: []
    });
    const fatLossGoal = getEmpty<ProgressRingPayload>('pack-fitness/fat-loss-goal');
    expect(fatLossGoal).toMatchObject({
      label: '本周期减重目标',
      current: 0,
      target: 4,
      unit: 'kg',
      variant: 'ring',
      milestones: []
    });

    // 5. pack-learning (3 cards)
    const mediaShelf = getEmpty<GalleryShelfPayload>('pack-learning/media-shelf');
    expect(mediaShelf).toMatchObject({
      columns: 2,
      items: []
    });
    const studyProgress = getEmpty<ProgressRingPayload>('pack-learning/study-progress');
    expect(studyProgress).toMatchObject({
      label: '深度阅读与学习时长',
      current: 0,
      target: 20,
      unit: '小时',
      variant: 'ring',
      milestones: []
    });
    const readingQuotes = getEmpty<MarkdownNotePayload>('pack-learning/reading-quotes');
    expect(readingQuotes).toMatchObject({
      content: '',
      tags: ['金句', '阅读']
    });

    // 6. pack-pet (3 cards)
    const petCountdowns = getEmpty<CountdownAlertPayload>('pack-pet/pet-countdowns');
    expect(petCountdowns).toMatchObject({ events: [] });
    const petWeight = getEmpty<MetricTrendPayload>('pack-pet/pet-weight');
    expect(petWeight).toMatchObject({
      metricName: '毛孩子体重',
      unit: 'kg',
      chartType: 'line',
      points: []
    });
    const petCareChecklist = getEmpty<ChecklistPayload>('pack-pet/pet-care-checklist');
    expect(petCareChecklist.groups).toEqual([
      { id: 'daily-care', label: '居家护理', items: [] },
      { id: 'restock', label: '用品补货', items: [] }
    ]);

    // 7. pack-travel (3 cards)
    const tripCountdown = getEmpty<CountdownAlertPayload>('pack-travel/trip-countdown');
    expect(tripCountdown).toMatchObject({ events: [] });
    const packingChecklist = getEmpty<ChecklistPayload>('pack-travel/packing-checklist');
    expect(packingChecklist.groups).toEqual([
      { id: 'essentials', label: '证件与随身', items: [] },
      { id: 'gear', label: '出行装备', items: [] }
    ]);
    const weekendSpots = getEmpty<GalleryShelfPayload>('pack-travel/weekend-spots');
    expect(weekendSpots).toMatchObject({
      columns: 2,
      items: []
    });
  });

  it('preserves generic fallback for unknown card IDs and custom packs', () => {
    const genericRing = buildEmptyMoldPayload({
      id: 'empty-progress-ring',
      title: '自定义目标',
      mold: 'progress-ring',
      dataFile: 'empty-progress-ring.json',
      defaultSize: '1x1',
      homeFeatured: false
    }) as ProgressRingPayload;
    expect(genericRing).toMatchObject({
      target: 10,
      unit: '次',
      variant: 'ring',
      current: 0
    });

    const genericChecklist = buildEmptyMoldPayload({
      id: 'empty-checklist-card',
      title: '自定义清单',
      mold: 'checklist-card',
      dataFile: 'empty-checklist.json',
      defaultSize: '1x1',
      homeFeatured: false
    }) as ChecklistPayload;
    expect(genericChecklist.groups).toEqual([
      { id: 'default', label: '待办事项', items: [] }
    ]);

    // Custom pack reusing an official card ID does NOT inherit official pack defaults when packId is passed
    const customPackRing = buildEmptyMoldPayload(
      {
        id: 'wishlist-saving',
        title: '手工预算',
        mold: 'progress-ring',
        dataFile: 'wishlist-saving.json',
        defaultSize: '1x1',
        homeFeatured: false
      },
      'hobby-custom'
    ) as ProgressRingPayload;
    expect(customPackRing.target).toBe(10);
    expect(customPackRing.unit).toBe('次');
  });

  it('seeds domain-accurate empty payloads on clean-start reset and clean-start workbench fallback', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-domain-reset-'), 'my-space');

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 40,
      disableScheduler: true
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const resetRes = await fetch(`${baseUrl}/api/space/reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'clean-start',
        keepPacks: [...CORE_PACK_IDS]
      })
    });
    expect(resetRes.status).toBe(200);

    // Delete one card file to verify workbench-loader fallback also passes packId
    await fs.rm(path.join(spaceDir, 'data', 'core-jarvis', 'kb-pulse.json'));

    const wb = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as {
      warnings: string[];
      packs: Array<{
        manifest: { id: string };
        cards: Array<{ id: string; data: Record<string, unknown> }>;
      }>;
    };
    expect(wb.warnings).toEqual([]);

    const findCardData = (packId: string, cardId: string) =>
      wb.packs
        .find((p) => p.manifest.id === packId)
        ?.cards.find((c) => c.id === cardId)?.data;

    expect(findCardData('core-jarvis', 'kb-pulse')).toMatchObject({
      metricName: '每日新增文档',
      unit: '篇',
      chartType: 'bar',
      points: []
    });
    expect(findCardData('core-focus', 'today-top3')).toMatchObject({
      groups: [
        { id: 'todo', label: '待处理', items: [] },
        { id: 'doing', label: '进行中', items: [] },
        { id: 'done', label: '已完成', items: [] }
      ]
    });
    expect(findCardData('core-inbox', 'quick-inbox')).toMatchObject({
      content: '',
      tags: []
    });
  });
});

describe('Zero-token weekly review synthesizer & POST /api/review/weekly-draft', () => {
  it('generates honest empty draft and syncs activity without overwriting user note when syncOnly=true', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-review-empty-'), 'my-space');

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 40,
      disableScheduler: true
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    await fetch(`${baseUrl}/api/space/reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'clean-start',
        keepPacks: ['core-focus', 'core-inbox', 'core-jarvis']
      })
    });

    const sse = await openSse(`${baseUrl}/api/events`);
    cleanups.push(() => sse.close());

    // 1. Empty space weekly draft -> honest guidance, 0 fake items, preserves ['周复盘'] tag
    const draftRes = await fetch(`${baseUrl}/api/review/weekly-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ syncActivityToday: true })
    });
    expect(draftRes.status).toBe(200);
    const draftJson = (await draftRes.json()) as {
      ok: boolean;
      summary: string;
      generatedAt: string;
      activityCountToday: number;
      breakdown: { computedTotal: number; finalCount: number };
      populatedPacks: string[];
    };
    expect(draftJson.ok).toBe(true);
    expect(draftJson.activityCountToday).toBe(0);
    expect(draftJson.breakdown.computedTotal).toBe(0);
    expect(draftJson.populatedPacks).toEqual([]);
    expect(draftJson.summary).toContain('0 额度');

    await sse.waitForEvent('workbench-update');

    const reviewMd = parseMarkdownNoteFile(
      await fs.readFile(path.join(spaceDir, 'data', 'core-review', 'weekly-review.md'), 'utf-8')
    );
    expect(reviewMd.tags).toEqual(['周复盘']);
    expect(reviewMd.content).toContain('不为你编造任何示例进展');
    expect(reviewMd.content).not.toContain('煤球');
    expect(reviewMd.content).not.toContain('富士');

    // When today's activity count is 0 and today has no entry, heatmap stays genuinely empty (no 0-count dummy cell)
    const emptyHeatmap = JSON.parse(
      await fs.readFile(
        path.join(spaceDir, 'data', 'core-review', 'activity-heatmap.json'),
        'utf-8'
      )
    ) as HeatmapStreakPayload;
    expect(emptyHeatmap.entries).toEqual([]);

    // 2. Edit weekly-review.md manually, then call syncOnly: true -> MUST NOT overwrite user's note!
    const customNote = serializeMarkdownNoteFile({
      title: '我的手工周记',
      content: '这是我自己认真写的一段周复盘，绝对不能被 syncOnly 覆盖。',
      tags: ['周复盘', '手工随笔']
    });
    await fs.writeFile(
      path.join(spaceDir, 'data', 'core-review', 'weekly-review.md'),
      customNote,
      'utf-8'
    );

    // Complete 2 todos in core-focus/today-top3
    await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'core-focus',
        cardId: 'today-top3',
        operation: 'append',
        payload: {
          items: [
            { id: 'done-1', text: '完成接口联调', checked: true, priority: 'high' },
            { id: 'done-2', text: '整理本周发票', checked: true, priority: 'normal' }
          ]
        }
      })
    });

    const syncOnlyRes = await fetch(`${baseUrl}/api/review/weekly-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ syncOnly: true })
    });
    expect(syncOnlyRes.status).toBe(200);
    const syncOnlyJson = (await syncOnlyRes.json()) as {
      ok: boolean;
      mode: string;
      activityCountToday: number;
      weeklyReviewUpdated: boolean;
      breakdown: { completedTodos: number; finalCount: number };
    };
    expect(syncOnlyJson.ok).toBe(true);
    expect(syncOnlyJson.mode).toBe('sync-only');
    expect(syncOnlyJson.weeklyReviewUpdated).toBe(false);
    expect(syncOnlyJson.activityCountToday).toBe(2);
    expect(syncOnlyJson.breakdown.completedTodos).toBe(2);

    // Verify user's edited weekly-review.md was NOT overwritten
    const preservedNote = parseMarkdownNoteFile(
      await fs.readFile(path.join(spaceDir, 'data', 'core-review', 'weekly-review.md'), 'utf-8')
    );
    expect(preservedNote.content).toBe('这是我自己认真写的一段周复盘，绝对不能被 syncOnly 覆盖。');
    expect(preservedNote.tags).toEqual(['周复盘', '手工随笔']);

    // Verify activity-heatmap.json recorded today's count = 2 and currentStreak = 1
    const todayIso = formatLocalDateKey(new Date());
    const heatmap = JSON.parse(
      await fs.readFile(
        path.join(spaceDir, 'data', 'core-review', 'activity-heatmap.json'),
        'utf-8'
      )
    ) as HeatmapStreakPayload;
    expect(heatmap.currentStreak).toBe(1);
    expect(heatmap.entries.find((e) => e.date === todayIso)?.count).toBe(2);

    // 3. Invalid request body returns 400
    const badRes = await fetch(`${baseUrl}/api/review/weekly-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ syncOnly: 'invalid-bool' })
    });
    expect(badRes.status).toBe(400);
  });

  it('synthesizes real cross-pack progress, preserves manual higher check-ins, and keeps custom review tags', async () => {
    const spaceDir = path.join(await makeTempDir('czero-review-pop-'), 'my-space');
    const fixedNow = new Date(2026, 11, 29, 20, 30, 0); // 2026-12-29 local time
    const todayIso = formatLocalDateKey(fixedNow);
    const yesterdayIso = '2026-12-28';

    const writeData = async (packId: string, file: string, content: unknown) => {
      const target = path.join(spaceDir, 'data', packId, file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(
        target,
        typeof content === 'string' ? content : JSON.stringify(content, null, 2),
        'utf-8'
      );
    };

    // Populate real data across multiple packs
    await writeData('core-focus', 'today-top3.json', {
      title: '今日三件要事',
      showProgress: true,
      groups: [
        {
          id: 'default',
          label: '今日待办',
          items: [
            { id: 't1', text: '交付周复盘接口', checked: true, priority: 'high' },
            { id: 't2', text: '预约牙科复诊', checked: false, priority: 'normal' }
          ]
        }
      ]
    });

    await writeData(
      'core-inbox',
      'quick-inbox.md',
      serializeMarkdownNoteFile({
        title: '灵感速记收件箱',
        content: '- 整理一份冬季徒步清单\n- 周末试试埃塞日晒手冲',
        tags: ['灵感']
      })
    );

    await writeData('core-review', 'activity-heatmap.json', {
      title: '近期生活活跃足迹',
      unitLabel: '次联动打卡',
      currentStreak: 1,
      bestStreak: 3,
      targetPerDay: 2,
      entries: [{ date: yesterdayIso, count: 2, level: 3, note: '昨日稳步打卡' }]
    });

    await writeData(
      'core-review',
      'weekly-review.md',
      serializeMarkdownNoteFile({
        title: '本周生活与热爱复盘信',
        content: '旧草稿',
        tags: ['周复盘', '个人成长']
      })
    );

    await writeData('pack-fitness', 'workout-streak.json', {
      title: '训练出勤热力图',
      unitLabel: '节训练',
      currentStreak: 2,
      bestStreak: 5,
      targetPerDay: 1,
      entries: [
        { date: yesterdayIso, count: 1, level: 3, note: '推日' },
        { date: todayIso, count: 1, level: 3, note: '拉日 + 爬坡' }
      ]
    });

    await writeData('pack-fitness', 'weight-trend.json', {
      title: '体重变化趋势',
      metricName: '晨起空腹体重',
      unit: 'kg',
      chartType: 'line',
      points: [
        { date: '12-22', value: 67.4 },
        { date: '12-29', value: 66.8 }
      ]
    });

    await writeData('pack-finance', 'wishlist-saving.json', {
      title: '心愿单攒钱蓄力条',
      label: '我的心愿基金',
      current: 1500,
      target: 3000,
      unit: '元',
      variant: 'bar',
      milestones: []
    });

    await writeData('pack-finance', 'monthly-budget.json', {
      title: '本月日常预算水位',
      metricName: '每周可变消费支出',
      unit: '元',
      chartType: 'bar',
      points: [{ date: '12-29', value: 320 }]
    });

    await writeData('pack-learning', 'media-shelf.json', {
      title: '近期在读与观影橱窗',
      columns: 2,
      items: [
        { id: 'b1', title: '系统之美', status: '在读', tags: [] },
        { id: 'b2', title: '设计心理学', status: '已读完', tags: [] }
      ]
    });

    await writeData('pack-learning', 'study-progress.json', {
      title: '本月充电进度',
      label: '深度阅读与学习时长',
      current: 6.5,
      target: 20,
      unit: '小时',
      variant: 'ring',
      milestones: []
    });

    await writeData('pack-chef', 'grocery-list.json', {
      title: '顺路买菜采购单',
      showProgress: true,
      groups: [
        {
          id: 'produce',
          label: '生鲜蔬菜',
          items: [{ id: 'g1', text: '西兰花', checked: true, priority: 'normal' }]
        },
        {
          id: 'protein-pantry',
          label: '蛋白与调味',
          items: [{ id: 'g2', text: '鸡蛋', checked: false, priority: 'normal' }]
        }
      ]
    });

    await writeData('pack-pet', 'pet-weight.json', {
      title: '毛孩子体重成长曲线',
      metricName: '毛孩子体重',
      unit: 'kg',
      chartType: 'line',
      points: [{ date: '12-26', value: 4.5 }]
    });

    await writeData('pack-travel', 'trip-countdown.json', {
      title: '下一次出发倒计时',
      events: [{ id: 'tr-1', label: '莫干山周末轻徒步', targetDate: '2027-01-03', severity: 'info' }]
    });

    // Run weekly review with today activity sync
    const res = await generateLocalWeeklyReview(spaceDir, {
      syncActivityToday: true,
      now: fixedNow
    });

    expect(res.ok).toBe(true);
    expect(res.weeklyReviewUpdated).toBe(true);
    // completedTodos(1) + inbox(1) + workout(1) + weight(1) + budget(1) + study(1) = 6
    expect(res.activityCountToday).toBe(6);
    expect(res.breakdown.completedTodos).toBe(1);
    expect(res.breakdown.inboxLines).toBe(2);
    expect(res.breakdown.workoutToday).toBe(1);
    expect(res.breakdown.weightLoggedToday).toBe(1);
    expect(res.breakdown.budgetLoggedToday).toBe(1);
    expect(res.breakdown.studyProgressCurrent).toBe(6.5);
    expect(res.populatedPacks).toEqual([
      'core-focus',
      'core-inbox',
      'core-review',
      'pack-fitness',
      'pack-finance',
      'pack-learning',
      'pack-chef',
      'pack-pet',
      'pack-travel'
    ]);

    const reviewMd = parseMarkdownNoteFile(
      await fs.readFile(path.join(spaceDir, 'data', 'core-review', 'weekly-review.md'), 'utf-8')
    );
    expect(reviewMd.tags).toEqual(['周复盘', '个人成长']);
    expect(reviewMd.content).toContain('交付周复盘接口');
    expect(reviewMd.content).toContain('66.8 kg');
    expect(reviewMd.content).toContain('1500/3000 元');
    expect(reviewMd.content).toContain('《系统之美》');
    expect(reviewMd.content).toContain('4.5 kg');
    expect(reviewMd.content).toContain('莫干山周末轻徒步');

    const heatmap = JSON.parse(
      await fs.readFile(
        path.join(spaceDir, 'data', 'core-review', 'activity-heatmap.json'),
        'utf-8'
      )
    ) as HeatmapStreakPayload;
    expect(heatmap.currentStreak).toBe(2); // yesterday + today
    expect(heatmap.bestStreak).toBe(3); // preserved previous best >= 2
    expect(heatmap.entries.find((e) => e.date === todayIso)?.count).toBe(6);

    // Manual higher check-in protection: manually raise today to 10 with custom note, re-sync must NOT downgrade!
    await writeData('core-review', 'activity-heatmap.json', {
      ...heatmap,
      entries: heatmap.entries.map((e) =>
        e.date === todayIso ? { ...e, count: 10, level: 4, note: '手动记录充实的一天' } : e
      )
    });

    const resync = await syncTodayActivityHeatmap(spaceDir, { now: fixedNow });
    expect(resync.todayCount).toBe(10);
    expect(resync.previousCount).toBe(10);
    expect(resync.computedCount).toBe(6);

    const heatmapAfterResync = JSON.parse(
      await fs.readFile(
        path.join(spaceDir, 'data', 'core-review', 'activity-heatmap.json'),
        'utf-8'
      )
    ) as HeatmapStreakPayload;
    const todayAfter = heatmapAfterResync.entries.find((e) => e.date === todayIso);
    expect(todayAfter?.count).toBe(10);
    expect(todayAfter?.note).toBe('手动记录充实的一天');
  });
});
