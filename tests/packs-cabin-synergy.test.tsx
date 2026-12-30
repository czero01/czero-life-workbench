import fs from 'node:fs/promises';
import path from 'node:path';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChecklistPayloadSchema,
  LayoutSchema,
  MarkdownNotePayloadSchema,
  MetricTrendPayloadSchema,
  PackManifestSchema,
  PluginManifestSchema,
  ProfileSchema,
  ProgressRingPayloadSchema,
  ThemeManifestSchema,
  pluginToPackManifest,
  resolveRepoRoot,
  safeIdSchema
} from '../core/schema/index.js';
import type { ResolvedPack, WorkbenchSnapshot } from '../core/schema/workbench.js';
import { App } from '../core/web/src/App.js';
import { DeepCabinDrawer } from '../core/web/src/components/DeepCabinDrawer.js';
import { HobbyOnboardingModal } from '../core/web/src/components/HobbyOnboardingModal.js';
import { PackManagerDrawer } from '../core/web/src/components/PackManagerDrawer.js';
import { NICHE_HOBBY_OPTIONS } from '../core/web/src/components/hobbyPresets.js';

const REPO_ROOT = resolveRepoRoot();

class MockEventSource {
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  constructor(public url: string) {
    queueMicrotask(() => this.onopen?.(new Event('open')));
  }
  addEventListener() {
    // noop
  }
  removeEventListener() {
    // noop
  }
  close() {
    // noop
  }
}

const OPTIONAL_PACK_MANIFEST_FIXTURES: Record<string, unknown> = {
  'core-review': {
    schemaVersion: '1.0.0',
    id: 'core-review',
    name: '活跃足迹与复盘',
    category: 'core',
    icon: '📊',
    accentToken: 'slate',
    description: '聚合各板块生活足迹热力图与周期复盘。',
    crossPackLinks: [{ targetPackId: 'core-focus', relation: '基于本周完成情况微调下周主焦节奏' }],
    cards: [
      { id: 'activity-heatmap', title: '近期生活活跃足迹', mold: 'heatmap-streak', dataFile: 'activity-heatmap.json', defaultSize: '2x1', homeFeatured: true },
      { id: 'weekly-review', title: '本周生活与热爱复盘信', mold: 'markdown-note', dataFile: 'weekly-review.md', defaultSize: '2x1', homeFeatured: false }
    ]
  },
  'pack-finance': {
    schemaVersion: '1.0.0',
    id: 'pack-finance',
    name: '攒钱记账与心愿单',
    category: 'official',
    icon: '💰',
    accentToken: 'amber',
    description: '心愿单攒钱蓄力条、月度预算水位与一句话流水快记。',
    crossPackLinks: [{ targetPackId: 'pack-chef', relation: '预算与买菜联动' }],
    cards: [
      { id: 'wishlist-saving', title: '心愿单攒钱蓄力条', mold: 'progress-ring', dataFile: 'wishlist-saving.json', defaultSize: '1x1', homeFeatured: true },
      { id: 'monthly-budget', title: '本月日常预算水位', mold: 'metric-trend', dataFile: 'monthly-budget.json', defaultSize: '2x1', homeFeatured: false },
      { id: 'expense-notes', title: '一句话流水快记', mold: 'markdown-note', dataFile: 'expense-notes.md', defaultSize: '1x1', homeFeatured: false }
    ]
  },
  'pack-fitness': {
    schemaVersion: '1.0.0',
    id: 'pack-fitness',
    name: '健身减脂活力包',
    category: 'official',
    icon: '💪',
    accentToken: 'coral',
    description: '体重趋势、训练热力图与分化训练计划联动。',
    crossPackLinks: [{ targetPackId: 'pack-chef', relation: '训练强度联动高蛋白食谱' }],
    cards: [
      { id: 'weight-trend', title: '体重变化趋势', mold: 'metric-trend', dataFile: 'weight-trend.json', defaultSize: '2x1', homeFeatured: true },
      { id: 'workout-streak', title: '训练出勤热力图', mold: 'heatmap-streak', dataFile: 'workout-streak.json', defaultSize: '1x1', homeFeatured: true },
      { id: 'split-plan', title: '本周分化训练计划', mold: 'recipe-steps', dataFile: 'split-plan.json', defaultSize: '1x1', homeFeatured: false },
      { id: 'fat-loss-goal', title: '减脂阶段目标', mold: 'progress-ring', dataFile: 'fat-loss-goal.json', defaultSize: '1x1', homeFeatured: false }
    ]
  },
  'pack-chef': {
    schemaVersion: '1.0.0',
    id: 'pack-chef',
    name: '每日私厨与清库存',
    category: 'official',
    icon: '🍳',
    accentToken: 'sage',
    description: '冰箱清库存与买菜清单联动。',
    crossPackLinks: [{ targetPackId: 'pack-fitness', relation: '营养约束联动' }],
    cards: [
      { id: 'tonight-recipe', title: '今晚快手主菜方案', mold: 'recipe-steps', dataFile: 'tonight-recipe.json', defaultSize: '2x2', homeFeatured: true },
      { id: 'grocery-list', title: '顺路买菜采购单', mold: 'checklist-card', dataFile: 'grocery-list.json', defaultSize: '1x1', homeFeatured: true },
      { id: 'fridge-inventory', title: '冰箱实时余粮池', mold: 'markdown-note', dataFile: 'fridge-inventory.md', defaultSize: '1x1', homeFeatured: false }
    ]
  },
  'pack-learning': {
    schemaVersion: '1.0.0',
    id: 'pack-learning',
    name: '阅读观影与充电',
    category: 'official',
    icon: '📚',
    accentToken: 'plum',
    description: '书影橱窗、技能进度与灵感金句。',
    crossPackLinks: [{ targetPackId: 'core-focus', relation: '25分钟专注联动' }],
    cards: [
      { id: 'media-shelf', title: '近期书影与播客架', mold: 'gallery-shelf', dataFile: 'media-shelf.json', defaultSize: '2x1', homeFeatured: true },
      { id: 'study-progress', title: '充电进度', mold: 'progress-ring', dataFile: 'study-progress.json', defaultSize: '1x1', homeFeatured: false },
      { id: 'reading-quotes', title: '阅读金句与灵感', mold: 'markdown-note', dataFile: 'reading-quotes.md', defaultSize: '1x1', homeFeatured: false }
    ]
  },
  'pack-pet': {
    schemaVersion: '1.0.0',
    id: 'pack-pet',
    name: '铲屎官养宠包',
    category: 'official',
    icon: '🐱',
    accentToken: 'teal',
    description: '毛孩子健康倒计时、体重趋势与护理清单。',
    crossPackLinks: [{ targetPackId: 'pack-travel', relation: '出行宠物照料联动' }],
    cards: [
      { id: 'pet-countdowns', title: '健康与补货倒计时', mold: 'countdown-alert', dataFile: 'pet-countdowns.json', defaultSize: '1x1', homeFeatured: true },
      { id: 'pet-weight', title: '毛孩子体重成长曲线', mold: 'metric-trend', dataFile: 'pet-weight.json', defaultSize: '2x1', homeFeatured: false },
      { id: 'pet-care-checklist', title: '日常照料清单', mold: 'checklist-card', dataFile: 'pet-care-checklist.json', defaultSize: '1x1', homeFeatured: false }
    ]
  },
  'pack-travel': {
    schemaVersion: '1.0.0',
    id: 'pack-travel',
    name: '旅行户外与周末',
    category: 'official',
    icon: '🧭',
    accentToken: 'indigo',
    description: '出发倒计时与装备检查单。',
    crossPackLinks: [{ targetPackId: 'pack-pet', relation: '携宠与留守确认' }],
    cards: [
      { id: 'trip-countdown', title: '下次出发倒计时', mold: 'countdown-alert', dataFile: 'trip-countdown.json', defaultSize: '1x1', homeFeatured: true },
      { id: 'packing-checklist', title: '出行打包清单', mold: 'checklist-card', dataFile: 'packing-checklist.json', defaultSize: '2x1', homeFeatured: false },
      { id: 'weekend-spots', title: '周末好去处清单', mold: 'gallery-shelf', dataFile: 'weekend-spots.json', defaultSize: '2x1', homeFeatured: false }
    ]
  }
};

async function loadOfficialManifest(packId: string) {
  if (OPTIONAL_PACK_MANIFEST_FIXTURES[packId]) {
    return PackManifestSchema.parse(OPTIONAL_PACK_MANIFEST_FIXTURES[packId]);
  }
  const raw = await fs.readFile(
    path.join(REPO_ROOT, 'plugins', packId, 'plugin.json'),
    'utf-8'
  );
  const pluginManifest = PluginManifestSchema.parse(JSON.parse(raw));
  return pluginToPackManifest(pluginManifest, 'official')!;
}

async function buildPackFixture(
  packId: string,
  cardDataOverrides: Record<string, unknown> = {}
): Promise<ResolvedPack> {
  const manifest = await loadOfficialManifest(packId);
  return {
    manifest,
    source: manifest.category === 'core' ? 'core' : 'official',
    cards: manifest.cards.map((card) => ({
      ...card,
      data: (cardDataOverrides[card.id] ?? null) as never
    }))
  };
}

async function buildFullSynergySnapshot(): Promise<WorkbenchSnapshot> {
  const rawTheme = await fs.readFile(
    path.join(REPO_ROOT, 'themes', 'czero-editorial', 'theme.json'),
    'utf-8'
  );
  const theme = {
    manifest: ThemeManifestSchema.parse(JSON.parse(rawTheme)),
    source: 'official' as const,
    stylesheetUrl: '/api/themes/czero-editorial/stylesheet'
  };

  const focusPack = await buildPackFixture('core-focus', {
    'today-top3': {
      title: '今日三件要事',
      showProgress: true,
      groups: [{ id: 'default', label: '今日待办', items: [] }]
    }
  });

  const reviewPack = await buildPackFixture('core-review', {
    'activity-heatmap': {
      title: '近期生活活跃足迹',
      unitLabel: '次联动打卡',
      currentStreak: 3,
      bestStreak: 5,
      targetPerDay: 2,
      entries: []
    },
    'weekly-review': {
      title: '本周生活与热爱复盘信',
      content: '',
      tags: ['周复盘']
    }
  });

  const financePack = await buildPackFixture('pack-finance', {
    'wishlist-saving': {
      title: '心愿单攒钱蓄力条',
      label: '我的心愿基金',
      current: 500,
      target: 3000,
      unit: '元',
      variant: 'bar',
      milestones: [{ label: '起步', value: 600, reached: false }]
    },
    'monthly-budget': {
      title: '本月日常预算水位',
      metricName: '每周可变消费支出',
      unit: '元',
      chartType: 'bar',
      points: []
    },
    'expense-notes': {
      title: '一句话流水快记',
      content: '',
      tags: ['记账']
    }
  });

  const fitnessPack = await buildPackFixture('pack-fitness', {
    'weight-trend': {
      title: '体重变化趋势',
      metricName: '晨起空腹体重',
      unit: 'kg',
      chartType: 'line',
      points: [{ date: '12-20', value: 66.5 }]
    },
    'workout-streak': {
      title: '训练出勤热力图',
      unitLabel: '节训练',
      currentStreak: 2,
      bestStreak: 4,
      targetPerDay: 1,
      entries: []
    },
    'split-plan': {
      title: '三分化核心训练模板',
      prepTimeMinutes: 0,
      tags: ['力量训练'],
      ingredients: [],
      steps: []
    },
    'fat-loss-goal': {
      title: '阶段减脂里程碑',
      label: '本周期减重目标',
      current: 1,
      target: 4,
      unit: 'kg',
      variant: 'ring',
      milestones: []
    }
  });

  const chefPack = await buildPackFixture('pack-chef', {
    'tonight-recipe': {
      title: '今晚快手主菜方案',
      prepTimeMinutes: 15,
      tags: ['高蛋白'],
      ingredients: [
        { name: '鸡胸肉', amount: '200g', inStock: true },
        { name: '西兰花', amount: '1 颗', inStock: false },
        { name: '蒜末', amount: '10g', inStock: false }
      ],
      steps: [{ stepNumber: 1, title: '焯水', instruction: '西兰花焯水 1 分钟' }]
    },
    'grocery-list': {
      title: '顺路买菜采购单',
      showProgress: true,
      groups: [
        {
          id: 'fresh',
          label: '生鲜蔬菜',
          items: [{ id: 'item-existing', text: '蒜末', checked: false, priority: 'normal' }]
        },
        { id: 'pantry', label: '蛋白与调味', items: [] }
      ]
    },
    'fridge-inventory': {
      title: '冰箱实时余粮池',
      content: '',
      tags: ['清库存']
    }
  });

  const learningPack = await buildPackFixture('pack-learning', {
    'media-shelf': {
      title: '近期在读与观影橱窗',
      columns: 2,
      items: [
        {
          id: 'book-1',
          title: '置身事内',
          subtitle: '兰小欢',
          status: '在读',
          coverEmoji: '📘',
          tags: ['经济']
        }
      ]
    },
    'study-progress': {
      title: '本月充电进度',
      label: '深度阅读与学习时长',
      current: 4,
      target: 20,
      unit: '小时',
      variant: 'ring',
      milestones: []
    },
    'reading-quotes': {
      title: '阅读与播客金句本',
      content: '',
      tags: ['金句']
    }
  });

  const petPack = await buildPackFixture('pack-pet', {
    'pet-countdowns': { title: '毛孩子健康与口粮倒计时', events: [] },
    'pet-weight': {
      title: '毛孩子体重成长曲线',
      metricName: '毛孩子体重',
      unit: 'kg',
      chartType: 'line',
      points: []
    },
    'pet-care-checklist': {
      title: '本周护理与囤货清单',
      showProgress: true,
      groups: [{ id: 'care', label: '日常护理', items: [] }]
    }
  });

  const travelPack = await buildPackFixture('pack-travel', {
    'trip-countdown': { title: '下一次出发倒计时', events: [] },
    'packing-checklist': {
      title: '出行与徒步装备清单',
      showProgress: true,
      groups: [
        {
          id: 'essentials',
          label: '证件与随身',
          items: [{ id: 'user-pass', text: '自定义折叠伞', checked: false, priority: 'normal' }]
        },
        { id: 'gear', label: '出行装备', items: [] }
      ]
    },
    'weekend-spots': { title: '周边放风灵感目的地墙', columns: 2, items: [] }
  });

  const packs = [
    focusPack,
    reviewPack,
    financePack,
    fitnessPack,
    chefPack,
    learningPack,
    petPack,
    travelPack
  ];

  return {
    spaceDir: '/tmp/synergy-space',
    isDemoFallback: false,
    timestamp: new Date().toISOString(),
    profile: ProfileSchema.parse({
      schemaVersion: '2.0.0',
      nickname: '小林',
      greeting: '你好，小林',
      crossPackConstraints: {
        dailyCaloriesTarget: 1800,
        dailyProteinGramsTarget: 130,
        weeklyGroceryBudget: 400,
        monthlyLivingBudget: 3200,
        dietaryRestrictions: ['少油盐'],
        hasPets: false,
        petNames: [],
        notes: ''
      },
      onboarding: {
        completed: true,
        cleanStartApplied: true,
        completedSteps: []
      }
    }),
    layout: LayoutSchema.parse({
      schemaVersion: '2.0.0',
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: packs.map((p) => p.manifest.id),
      bentoCards: [
        { packId: 'core-focus', cardId: 'today-top3', size: '2x1', order: 0, hidden: false },
        { packId: 'core-review', cardId: 'activity-heatmap', size: '2x1', order: 1, hidden: false },
        { packId: 'pack-chef', cardId: 'tonight-recipe', size: '2x2', order: 2, hidden: false },
        { packId: 'pack-learning', cardId: 'media-shelf', size: '2x1', order: 3, hidden: false },
        { packId: 'pack-fitness', cardId: 'weight-trend', size: '2x1', order: 4, hidden: false }
      ]
    }),
    activeTheme: theme,
    themes: [theme],
    packs,
    crossPackSynergyHints: [],
    warnings: []
  };
}

function installMockAppNetwork(initialSnapshot: WorkbenchSnapshot) {
  let snapshot = initialSnapshot;
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  const origFetch = globalThis.fetch;
  const origES = globalThis.EventSource;

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });

    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' }
      });

    if (url === '/api/workbench' && method === 'GET') {
      return json(snapshot);
    }
    if (url === '/api/kb/stats' && method === 'GET') {
      return json({
        ok: true,
        totalDocuments: 0,
        totalChunks: 0,
        indexSizeBytes: 0,
        lastSyncedAt: null,
        lastOccurredAt: null,
        byConnector: [],
        bySourceType: []
      });
    }
    if (url === '/api/connectors' && method === 'GET') {
      return json({
        ok: true,
        connectors: [],
        healthSummary: {
          totalConnectors: 7,
          configuredCount: 0,
          enabledCount: 0,
          healthyCount: 0,
          errorCount: 0,
          totalSyncedDocs: 0,
          connectors: []
        }
      });
    }
    if (url === '/api/cards/upsert' && method === 'POST') {
      const req = body as { packId: string; cardId: string; payload: unknown };
      snapshot = {
        ...snapshot,
        packs: snapshot.packs.map((p) =>
          p.manifest.id !== req.packId
            ? p
            : {
                ...p,
                cards: p.cards.map((c) =>
                  c.id === req.cardId ? ({ ...c, data: req.payload } as typeof c) : c
                )
              }
        )
      };
      return json({ ok: true, packId: req.packId, cardId: req.cardId, data: req.payload });
    }
    if (url === '/api/layout' && method === 'POST') {
      const patch = (body ?? {}) as {
        profilePatch?: { crossPackConstraints?: Record<string, unknown> };
      };
      if (patch.profilePatch?.crossPackConstraints) {
        snapshot = {
          ...snapshot,
          profile: {
            ...snapshot.profile,
            crossPackConstraints: {
              ...snapshot.profile.crossPackConstraints,
              ...patch.profilePatch.crossPackConstraints
            }
          } as WorkbenchSnapshot['profile']
        };
      }
      return json({ ok: true, layout: snapshot.layout, profile: snapshot.profile });
    }
    if (url === '/api/review/weekly-draft' && method === 'POST') {
      const req = (body ?? {}) as { syncOnly?: boolean };
      return json({
        ok: true,
        mode: req.syncOnly ? 'sync-only' : 'draft',
        summary: req.syncOnly
          ? '已同步今日活跃度：今日累计 3 次联动打卡'
          : '已生成本周复盘草稿（覆盖 4 个板块）',
        generatedAt: new Date().toISOString(),
        activityCountToday: 3,
        weeklyReviewUpdated: !req.syncOnly,
        populatedPacks: ['core-focus', 'pack-chef']
      });
    }
    return json({ ok: true });
  });

  globalThis.fetch = mockFetch as unknown as typeof fetch;
  window.fetch = mockFetch as unknown as typeof fetch;
  globalThis.EventSource = MockEventSource as unknown as typeof EventSource;

  return {
    calls,
    getSnapshot: () => snapshot,
    restore() {
      globalThis.fetch = origFetch;
      window.fetch = origFetch;
      globalThis.EventSource = origES;
    }
  };
}

let restoreNet: (() => void) | null = null;

afterEach(() => {
  cleanup();
  restoreNet?.();
  restoreNet = null;
});

describe('Wave 2 Pack Cabin Action Strips & Cross-Pack Synergies', () => {
  it('core-review renders a single review trigger (suppressReviewBar) and runs both draft & activity sync actions', async () => {
    const snap = await buildFullSynergySnapshot();
    const reviewPack = snap.packs.find((p) => p.manifest.id === 'core-review')!;
    const onTriggerWeeklyReview = vi
      .fn()
      .mockResolvedValueOnce('已汇总本周复盘草稿（覆盖 3 个板块）')
      .mockResolvedValueOnce('已同步今日活跃度：今日累计 2 次联动打卡');

    render(
      <DeepCabinDrawer
        pack={reviewPack}
        allPacks={snap.packs}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={vi.fn().mockResolvedValue(undefined)}
        onTriggerWeeklyReview={onTriggerWeeklyReview}
        actionContext={{
          onTriggerWeeklyReview,
          reviewBusy: false
        }}
      />
    );

    const strip = screen.getByRole('region', { name: '活跃足迹与复盘快捷操作' });
    // Only ONE 汇总本周复盘草稿 button across the entire drawer (no duplicate bar on weekly-review card)
    expect(screen.getAllByRole('button', { name: /汇总本周复盘草稿/ })).toHaveLength(1);

    fireEvent.click(within(strip).getByRole('button', { name: /汇总本周复盘草稿/ }));
    expect(
      await within(strip).findByText('已汇总本周复盘草稿（覆盖 3 个板块）')
    ).toBeTruthy();
    expect(onTriggerWeeklyReview).toHaveBeenNthCalledWith(1, { syncActivityToday: true });

    fireEvent.click(within(strip).getByRole('button', { name: /同步今日活跃度/ }));
    expect(
      await within(strip).findByText('已同步今日活跃度：今日累计 2 次联动打卡')
    ).toBeTruthy();
    expect(onTriggerWeeklyReview).toHaveBeenNthCalledWith(2, { syncOnly: true });

    // Busy state disables buttons and shows loading indicator
    cleanup();
    const { container: busyContainer } = render(
      <DeepCabinDrawer
        pack={reviewPack}
        allPacks={snap.packs}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={vi.fn().mockResolvedValue(undefined)}
        onTriggerWeeklyReview={onTriggerWeeklyReview}
        actionContext={{
          onTriggerWeeklyReview,
          reviewBusy: true
        }}
      />
    );
    const busyStrip = screen.getByRole('region', { name: '活跃足迹与复盘快捷操作' });
    expect(
      (within(busyStrip).getByRole('button', { name: /正在汇总复盘/ }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    expect(busyContainer.querySelector('.cz-spin')).toBeTruthy();
  });

  it('pack-finance supports 记一笔 (支出 & 存入心愿), 预算设置 constraint save, and calendar-bills connector shortcut', async () => {
    const snap = await buildFullSynergySnapshot();
    const financePack = snap.packs.find((p) => p.manifest.id === 'pack-finance')!;
    const onMutateCard = vi.fn().mockResolvedValue(undefined);
    const onSaveConstraints = vi.fn().mockResolvedValue(undefined);
    const onNavigateTab = vi.fn();
    const onClose = vi.fn();

    render(
      <DeepCabinDrawer
        pack={financePack}
        allPacks={snap.packs}
        onClose={onClose}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={onMutateCard}
        onSaveConstraints={onSaveConstraints}
        actionContext={{
          profileConstraints: snap.profile.crossPackConstraints,
          enabledPackIds: snap.layout.enabledPacks,
          onNavigateTab
        }}
      />
    );

    const strip = screen.getByRole('region', { name: '攒钱与预算快捷操作' });
    expect(within(strip).getByText('¥400')).toBeTruthy();
    expect(within(strip).getByText('¥3200')).toBeTruthy();

    // 1. 记一笔 -> 支出 mode
    fireEvent.click(within(strip).getByRole('button', { name: /记一笔/ }));
    fireEvent.change(within(strip).getByLabelText('记账金额'), { target: { value: '68.5' } });
    fireEvent.change(within(strip).getByLabelText('记账说明'), { target: { value: '超市买菜' } });
    fireEvent.click(within(strip).getByRole('button', { name: /记入支出/ }));

    await waitFor(() => {
      expect(onMutateCard).toHaveBeenCalledTimes(2);
    });
    const [expPack, expCard, expOp, expPayload] = onMutateCard.mock.calls[0];
    expect(expPack).toBe('pack-finance');
    expect(expCard).toBe('expense-notes');
    expect(expOp).toBe('replace');
    const validExp = MarkdownNotePayloadSchema.parse(expPayload);
    expect(validExp.content).toContain('支出 ¥68.5');
    expect(validExp.content).toContain('超市买菜');

    const [budPack, budCard, , budPayload] = onMutateCard.mock.calls[1];
    expect(budPack).toBe('pack-finance');
    expect(budCard).toBe('monthly-budget');
    const validBud = MetricTrendPayloadSchema.parse(budPayload);
    expect(validBud.points).toHaveLength(1);
    expect(validBud.points[0].value).toBe(68.5);

    // 2. Switch mode -> 存入心愿
    onMutateCard.mockClear();
    fireEvent.click(within(strip).getByRole('button', { name: '存入心愿' }));
    fireEvent.change(within(strip).getByLabelText('记账金额'), { target: { value: '200' } });
    fireEvent.change(within(strip).getByLabelText('记账说明'), { target: { value: '省下外卖' } });
    fireEvent.submit(within(strip).getByLabelText('记账金额').closest('form')!);

    await waitFor(() => {
      expect(onMutateCard).toHaveBeenCalledTimes(2);
    });
    const [, wishCard, , wishPayload] = onMutateCard.mock.calls[0];
    expect(wishCard).toBe('wishlist-saving');
    const validWish = ProgressRingPayloadSchema.parse(wishPayload);
    expect(validWish.current).toBe(700);
    expect(validWish.milestones[0].reached).toBe(true);

    const [, wishNoteCard, , wishNotePayload] = onMutateCard.mock.calls[1];
    expect(wishNoteCard).toBe('expense-notes');
    expect((wishNotePayload as { content: string }).content).toContain('存入心愿 +¥200');

    // 3. 预算设置
    fireEvent.click(within(strip).getByRole('button', { name: /预算设置/ }));
    fireEvent.change(within(strip).getByLabelText('每周买菜预算'), { target: { value: '500' } });
    fireEvent.change(within(strip).getByLabelText('每月生活预算'), { target: { value: '4000' } });
    fireEvent.click(within(strip).getByRole('button', { name: /保存预算/ }));

    await waitFor(() => {
      expect(onSaveConstraints).toHaveBeenCalledWith({
        weeklyGroceryBudget: 500,
        monthlyLivingBudget: 4000
      });
    });

    // 4. 导入账单数据源 -> connectors / calendar-bills
    fireEvent.click(within(strip).getByRole('button', { name: /导入账单数据源/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onNavigateTab).toHaveBeenCalledWith('connectors', {
      connectorId: 'calendar-bills'
    });
  });

  it('pack-fitness saves nutrition constraints, logs weight point, and uses Dumbbell/Coffee contextual icons instead of CookingPot', async () => {
    const snap = await buildFullSynergySnapshot();
    const fitnessPack = snap.packs.find((p) => p.manifest.id === 'pack-fitness')!;
    const onMutateCard = vi.fn().mockResolvedValue(undefined);
    const onSaveConstraints = vi.fn().mockResolvedValue(undefined);

    const { container, rerender } = render(
      <DeepCabinDrawer
        pack={fitnessPack}
        allPacks={snap.packs}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={onMutateCard}
        onSaveConstraints={onSaveConstraints}
        actionContext={{
          profileConstraints: snap.profile.crossPackConstraints,
          enabledPackIds: snap.layout.enabledPacks
        }}
      />
    );

    // Contextual icon check: split-plan gets Dumbbell, NOT CookingPot
    expect(container.querySelector('.lucide-dumbbell')).toBeTruthy();
    expect(container.querySelector('.lucide-cooking-pot')).toBeNull();

    const strip = screen.getByRole('region', { name: '健身减脂快捷操作' });
    expect(within(strip).getByText('1800 kcal')).toBeTruthy();
    expect(within(strip).getByText('130 g')).toBeTruthy();

    // Save nutrition targets
    fireEvent.click(within(strip).getByRole('button', { name: /设目标/ }));
    fireEvent.change(within(strip).getByLabelText('每日热量目标'), { target: { value: '1950' } });
    fireEvent.change(within(strip).getByLabelText('每日蛋白质目标'), { target: { value: '145' } });
    fireEvent.click(within(strip).getByRole('button', { name: /保存目标/ }));

    await waitFor(() => {
      expect(onSaveConstraints).toHaveBeenCalledWith({
        dailyCaloriesTarget: 1950,
        dailyProteinGramsTarget: 145
      });
    });

    // Quick-log today weight
    fireEvent.click(within(strip).getByRole('button', { name: /记今日体重/ }));
    fireEvent.change(within(strip).getByLabelText('今日体重'), { target: { value: '65.8' } });
    fireEvent.change(within(strip).getByLabelText('体重备注'), { target: { value: '晨起空腹' } });
    fireEvent.click(within(strip).getByRole('button', { name: /记录体重/ }));

    await waitFor(() => {
      expect(onMutateCard).toHaveBeenCalledTimes(1);
    });
    const [wPack, wCard, , wPayload] = onMutateCard.mock.calls[0];
    expect(wPack).toBe('pack-fitness');
    expect(wCard).toBe('weight-trend');
    const validWeight = MetricTrendPayloadSchema.parse(wPayload);
    expect(validWeight.points.some((p) => p.value === 65.8 && p.note === '晨起空腹')).toBe(true);

    // Verify hobby-pourover brew-guide gets Coffee icon, NOT CookingPot
    const coffeePack: ResolvedPack = {
      manifest: PackManifestSchema.parse({
        id: 'hobby-pourover',
        name: '精品手冲咖啡馆',
        category: 'custom',
        icon: '☕',
        accentToken: 'amber',
        description: 'V60 萃取参数',
        cards: [
          {
            id: 'brew-guide',
            title: 'V60 萃取参数卡',
            mold: 'recipe-steps',
            dataFile: 'brew-guide.json',
            defaultSize: '1x1',
            homeFeatured: true
          }
        ]
      }),
      source: 'custom',
      cards: [
        {
          id: 'brew-guide',
          title: 'V60 萃取参数卡',
          mold: 'recipe-steps',
          dataFile: 'brew-guide.json',
          defaultSize: '1x1',
          homeFeatured: true,
          data: { prepTimeMinutes: 0, tags: ['手冲'], ingredients: [], steps: [] }
        }
      ]
    };

    rerender(
      <DeepCabinDrawer
        pack={coffeePack}
        allPacks={[...snap.packs, coffeePack]}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={onMutateCard}
      />
    );
    expect(container.querySelector('.lucide-coffee')).toBeTruthy();
    expect(container.querySelector('.lucide-cooking-pot')).toBeNull();
  });

  it('pack-chef displays Fitness/Finance linked constraints, edits dietary tags, and syncs missing ingredients to grocery', async () => {
    const snap = await buildFullSynergySnapshot();
    const chefPack = snap.packs.find((p) => p.manifest.id === 'pack-chef')!;
    const onSaveConstraints = vi.fn().mockResolvedValue(undefined);
    const onAddMissing = vi.fn().mockResolvedValue(1);

    render(
      <DeepCabinDrawer
        pack={chefPack}
        allPacks={snap.packs}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={vi.fn().mockResolvedValue(undefined)}
        onSaveConstraints={onSaveConstraints}
        actionContext={{
          profileConstraints: snap.profile.crossPackConstraints,
          enabledPackIds: snap.layout.enabledPacks,
          onAddMissingIngredientsToGrocery: onAddMissing
        }}
      />
    );

    const strip = screen.getByRole('region', { name: '每日私厨快捷操作' });
    expect(within(strip).getByText(/1800 kcal/)).toBeTruthy();
    expect(within(strip).getByText(/130g 蛋白/)).toBeTruthy();
    expect(within(strip).getByText('¥400')).toBeTruthy();
    expect(within(strip).getByText('少油盐')).toBeTruthy();

    // Missing ingredients push from strip
    fireEvent.click(within(strip).getByRole('button', { name: /同步 2 项缺料到买菜清单/ }));
    await waitFor(() => {
      expect(onAddMissing).toHaveBeenCalledWith([
        { name: '西兰花', amount: '1 颗' },
        { name: '蒜末', amount: '10g' }
      ]);
    });
    expect(await within(strip).findByText(/已将 1 项缺料同步至买菜清单/)).toBeTruthy();

    // Dietary editor saves tags
    fireEvent.click(within(strip).getByRole('button', { name: /忌口\/偏好/ }));
    fireEvent.change(within(strip).getByLabelText('添加忌口或偏好标签'), {
      target: { value: '不吃香菜 控糖' }
    });
    fireEvent.click(within(strip).getByRole('button', { name: /保存偏好/ }));

    await waitFor(() => {
      expect(onSaveConstraints).toHaveBeenCalledWith({
        dietaryRestrictions: ['少油盐', '不吃香菜', '控糖']
      });
    });
  });

  it('pack-learning picks from media-shelf or custom topic and pushes 25m task to Focus with toast', async () => {
    const snap = await buildFullSynergySnapshot();
    const learningPack = snap.packs.find((p) => p.manifest.id === 'pack-learning')!;
    const onSplitToFocus = vi.fn().mockResolvedValue(undefined);

    render(
      <DeepCabinDrawer
        pack={learningPack}
        allPacks={snap.packs}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={vi.fn().mockResolvedValue(undefined)}
        actionContext={{
          onSplitToFocus
        }}
      />
    );

    const strip = screen.getByRole('region', { name: '阅读学习快捷操作' });

    // Pick item from media-shelf
    fireEvent.click(within(strip).getByRole('button', { name: /置身事内/ }));
    fireEvent.click(within(strip).getByRole('button', { name: /拆 25m 到今日待办/ }));

    await waitFor(() => {
      expect(onSplitToFocus).toHaveBeenCalledWith({
        title: '置身事内',
        subtitle: '兰小欢'
      });
    });
    expect(await within(strip).findByText(/25 分钟专注：置身事内/)).toBeTruthy();

    // Custom study topic
    onSplitToFocus.mockClear();
    fireEvent.change(within(strip).getByLabelText('拆解学习主题到今日待办'), {
      target: { value: '英语精听第 3 单元' }
    });
    fireEvent.click(within(strip).getByRole('button', { name: /拆 25m 到今日待办/ }));

    await waitFor(() => {
      expect(onSplitToFocus).toHaveBeenCalledWith({
        title: '英语精听第 3 单元',
        subtitle: '阅读学习联动'
      });
    });
  });

  it('pack-pet saves real petNames + hasPets:true and pack-travel merges packing templates with automatic Travel × Pet pet-care group', async () => {
    const snap = await buildFullSynergySnapshot();
    const petPack = snap.packs.find((p) => p.manifest.id === 'pack-pet')!;
    const travelPack = snap.packs.find((p) => p.manifest.id === 'pack-travel')!;
    const onSaveConstraints = vi.fn().mockResolvedValue(undefined);
    const onMutateCard = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <DeepCabinDrawer
        pack={petPack}
        allPacks={snap.packs}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={onMutateCard}
        onSaveConstraints={onSaveConstraints}
        actionContext={{
          profileConstraints: snap.profile.crossPackConstraints,
          enabledPackIds: snap.layout.enabledPacks
        }}
      />
    );

    const petStrip = screen.getByRole('region', { name: '养宠档案快捷操作' });
    expect(within(petStrip).getByText('未设置昵称')).toBeTruthy();
    expect(petStrip.textContent).not.toContain('煤球');

    fireEvent.click(within(petStrip).getByRole('button', { name: /设置宠物昵称/ }));
    fireEvent.change(within(petStrip).getByLabelText('宠物昵称'), {
      target: { value: '年糕 豆包' }
    });
    fireEvent.click(within(petStrip).getByRole('button', { name: /保存档案/ }));

    await waitFor(() => {
      expect(onSaveConstraints).toHaveBeenCalledWith({
        petNames: ['年糕', '豆包'],
        hasPets: true
      });
    });

    // Switch to pack-travel with petNames=['年糕'] and pack-pet enabled
    rerender(
      <DeepCabinDrawer
        pack={travelPack}
        allPacks={snap.packs}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={onMutateCard}
        actionContext={{
          profileConstraints: {
            ...snap.profile.crossPackConstraints,
            hasPets: true,
            petNames: ['年糕']
          },
          enabledPackIds: ['core-focus', 'pack-pet', 'pack-travel']
        }}
      />
    );

    const travelStrip = screen.getByRole('region', { name: '旅行出行快捷操作' });
    expect(within(travelStrip).getByText(/已自动联动养宠照护（年糕）/)).toBeTruthy();

    fireEvent.click(within(travelStrip).getByRole('button', { name: /套用长途清单/ }));
    await waitFor(() => {
      expect(onMutateCard).toHaveBeenCalledTimes(1);
    });

    const [tPack, tCard, tOp, tPayload] = onMutateCard.mock.calls[0];
    expect(tPack).toBe('pack-travel');
    expect(tCard).toBe('packing-checklist');
    expect(tOp).toBe('replace');
    const validChecklist = ChecklistPayloadSchema.parse(tPayload);

    // Preserved existing user item
    const essentialsGroup = validChecklist.groups.find((g) => g.id === 'essentials')!;
    expect(essentialsGroup.items.some((i) => i.text === '自定义折叠伞')).toBe(true);
    // All newly added items are unchecked and have valid safeIds
    for (const g of validChecklist.groups) {
      expect(safeIdSchema.safeParse(g.id).success).toBe(true);
      for (const item of g.items) {
        expect(safeIdSchema.safeParse(item.id).success).toBe(true);
        expect(item.checked).toBe(false);
      }
    }
    // Dedicated pet-care group with real pet name 「年糕」
    const petCareGroup = validChecklist.groups.find((g) => g.id === 'pet-care');
    expect(petCareGroup).toBeTruthy();
    expect(petCareGroup?.label).toBe('宠物照护（养宠联动）');
    expect(petCareGroup?.items.some((i) => i.text.includes('「年糕」'))).toBe(true);
    expect(JSON.stringify(petCareGroup)).not.toContain('煤球');

    // Without pack-pet or hasPets, short template does NOT add pet-care group
    onMutateCard.mockClear();
    rerender(
      <DeepCabinDrawer
        pack={travelPack}
        allPacks={snap.packs}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={onMutateCard}
        actionContext={{
          profileConstraints: {
            ...snap.profile.crossPackConstraints,
            hasPets: false,
            petNames: []
          },
          enabledPackIds: ['core-focus', 'pack-travel']
        }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /套用短途清单/ }));
    await waitFor(() => {
      expect(onMutateCard).toHaveBeenCalledTimes(1);
    });
    const noPetChecklist = ChecklistPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
    expect(noPetChecklist.groups.some((g) => g.id === 'pet-care')).toBe(false);
    expect(noPetChecklist.groups[0].items.some((i) => i.text === '自定义折叠伞')).toBe(true);
  });

  it('App wires /api/review/weekly-draft, 25m Learning -> Focus split, Chef missing-ingredients deduplication, and constraint saving', async () => {
    const snap = await buildFullSynergySnapshot();
    const net = installMockAppNetwork(snap);
    restoreNet = net.restore;

    render(<App />);
    await screen.findByRole('heading', { name: /你好，小林/ });

    // 1. Learning -> Focus 25m split via BentoGrid card action
    const learningCard = document.querySelector('[data-card-key="pack-learning:media-shelf"]') as HTMLElement;
    expect(learningCard).toBeTruthy();
    fireEvent.click(within(learningCard).getByRole('button', { name: /拆 25m 到待办/ }));

    await waitFor(() => {
      const focusUpsert = net.calls.find(
        (c) =>
          c.url === '/api/cards/upsert' &&
          (c.body as { packId: string; cardId: string }).packId === 'core-focus' &&
          (c.body as { packId: string; cardId: string }).cardId === 'today-top3'
      );
      expect(focusUpsert).toBeTruthy();
      const payload = (focusUpsert!.body as { payload: unknown }).payload;
      const parsed = ChecklistPayloadSchema.parse(payload);
      expect(parsed.groups[0].items.some((i) => i.text === '25 分钟专注：置身事内')).toBe(true);
    });

    // 2. Chef missing ingredients push deduplicates 蒜末 (already in grocery-list) and adds 西兰花
    const chefCard = document.querySelector('[data-card-key="pack-chef:tonight-recipe"]') as HTMLElement;
    expect(chefCard).toBeTruthy();
    fireEvent.click(within(chefCard).getByRole('button', { name: /把 2 项缺料加入买菜清单/ }));

    await waitFor(() => {
      const groceryUpsert = net.calls.find(
        (c) =>
          c.url === '/api/cards/upsert' &&
          (c.body as { packId: string; cardId: string }).packId === 'pack-chef' &&
          (c.body as { packId: string; cardId: string }).cardId === 'grocery-list'
      );
      expect(groceryUpsert).toBeTruthy();
      const parsed = ChecklistPayloadSchema.parse(
        (groceryUpsert!.body as { payload: unknown }).payload
      );
      const texts = parsed.groups.flatMap((g) => g.items.map((i) => i.text));
      expect(texts).toContain('西兰花');
      expect(texts.filter((t) => t === '蒜末')).toHaveLength(1);
    });

    // 3. Open core-review drawer -> trigger weekly review API
    const reviewCard = document.querySelector('[data-card-key="core-review:activity-heatmap"]') as HTMLElement;
    fireEvent.click(within(reviewCard).getByText('近期生活活跃足迹'));
    const reviewStrip = await screen.findByRole('region', { name: '活跃足迹与复盘快捷操作' });
    fireEvent.click(within(reviewStrip).getByRole('button', { name: /汇总本周复盘草稿/ }));

    await waitFor(() => {
      const reviewCall = net.calls.find(
        (c) => c.url === '/api/review/weekly-draft' && c.method === 'POST'
      );
      expect(reviewCall).toBeTruthy();
      expect(reviewCall?.body).toEqual({ syncActivityToday: true, syncOnly: false });
    });

    // 4. Switch to pack-fitness inside drawer -> save nutrition constraints via /api/layout
    fireEvent.click(screen.getByRole('button', { name: '切换板块' }));
    const switchNav = screen.getByRole('navigation', { name: '切换分舱' });
    fireEvent.click(within(switchNav).getByRole('button', { name: /健身减脂活力包/ }));
    const fitStrip = await screen.findByRole('region', { name: '健身减脂快捷操作' });
    fireEvent.click(within(fitStrip).getByRole('button', { name: /设目标/ }));
    fireEvent.change(within(fitStrip).getByLabelText('每日热量目标'), { target: { value: '1750' } });
    fireEvent.click(within(fitStrip).getByRole('button', { name: /保存目标/ }));

    await waitFor(() => {
      const layoutCall = net.calls.find(
        (c) =>
          c.url === '/api/layout' &&
          (c.body as { profilePatch?: { crossPackConstraints?: { dailyCaloriesTarget?: number } } })
            ?.profilePatch?.crossPackConstraints?.dailyCaloriesTarget === 1750
      );
      expect(layoutCall).toBeTruthy();
      // Preserves existing weeklyGroceryBudget when merging constraints
      expect(
        (layoutCall?.body as { profilePatch: { crossPackConstraints: { weeklyGroceryBudget: number } } })
          .profilePatch.crossPackConstraints.weeklyGroceryBudget
      ).toBe(400);
    });
  });

  it('PackManagerDrawer sets hasPets:true ONLY when enabling pack-pet (not pack-chef)', async () => {
    const snap = await buildFullSynergySnapshot();
    const baseLayout = LayoutSchema.parse({
      ...snap.layout,
      enabledPacks: ['core-focus']
    });
    const focusPack = snap.packs.find((p) => p.manifest.id === 'core-focus')!;
    const chefPack = snap.packs.find((p) => p.manifest.id === 'pack-chef')!;
    const petPack = snap.packs.find((p) => p.manifest.id === 'pack-pet')!;

    const onUpdateLayout = vi.fn().mockResolvedValue(undefined);
    render(
      <PackManagerDrawer
        open
        isCleanStart
        layout={baseLayout}
        packs={[focusPack, chefPack, petPack]}
        profileConstraints={snap.profile.crossPackConstraints}
        onClose={vi.fn()}
        onUpdateLayout={onUpdateLayout}
      />
    );

    const toggleButtons = screen.getAllByRole('switch', { checked: false });
    // First disabled pack is pack-chef
    fireEvent.click(toggleButtons[0]);
    await waitFor(() => {
      expect(onUpdateLayout).toHaveBeenCalledWith({
        enabledPacks: ['core-focus', 'pack-chef'],
        seedMode: 'empty'
      });
    });

    // Second disabled pack is pack-pet
    onUpdateLayout.mockClear();
    fireEvent.click(toggleButtons[1]);
    await waitFor(() => {
      expect(onUpdateLayout).toHaveBeenCalledWith({
        enabledPacks: ['core-focus', 'pack-pet'],
        seedMode: 'empty',
        profilePatch: {
          crossPackConstraints: {
            ...snap.profile.crossPackConstraints,
            hasPets: true
          }
        }
      });
    });
  });

  it('HobbyOnboardingModal always passes seedMode based on includeStarterExamples (even when isCleanStart is false) and hobbyPresets copy matches real cards', async () => {
    const snap = await buildFullSynergySnapshot();
    const onApplyLayout = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <HobbyOnboardingModal
        open
        isCleanStart={false}
        profile={snap.profile}
        enabledPacks={['core-focus']}
        allPacks={snap.packs}
        onClose={vi.fn()}
        onCreateCustomPack={vi.fn().mockResolvedValue(undefined)}
        onApplyLayout={onApplyLayout}
      />
    );

    // Unchecked includeStarterExamples -> MUST pass seedMode: 'empty' even with isCleanStart={false}
    fireEvent.click(screen.getByRole('button', { name: /生成我的专属看板/ }));
    await waitFor(() => {
      expect(onApplyLayout).toHaveBeenCalledTimes(1);
    });
    expect(onApplyLayout.mock.calls[0][0].seedMode).toBe('empty');

    // Checked includeStarterExamples -> passes seedMode: 'defaults'
    onApplyLayout.mockClear();
    rerender(
      <HobbyOnboardingModal
        open={false}
        isCleanStart={false}
        profile={snap.profile}
        enabledPacks={['core-focus']}
        allPacks={snap.packs}
        onClose={vi.fn()}
        onCreateCustomPack={vi.fn().mockResolvedValue(undefined)}
        onApplyLayout={onApplyLayout}
      />
    );
    rerender(
      <HobbyOnboardingModal
        open
        isCleanStart={false}
        profile={snap.profile}
        enabledPacks={['core-focus']}
        allPacks={snap.packs}
        onClose={vi.fn()}
        onCreateCustomPack={vi.fn().mockResolvedValue(undefined)}
        onApplyLayout={onApplyLayout}
      />
    );
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /生成我的专属看板/ }));
    await waitFor(() => {
      expect(onApplyLayout).toHaveBeenCalledTimes(1);
    });
    expect(onApplyLayout.mock.calls[0][0].seedMode).toBe('defaults');

    // hobbyPresets copy accuracy checks
    const gaming = NICHE_HOBBY_OPTIONS.find((h) => h.id === 'gaming')!;
    expect(gaming.tagline).not.toContain('大作发售翻页牌');
    expect(gaming.previewBoards).toEqual(['陈列架 · 在玩清单', '灵感手记 · 通关备忘']);

    const pourover = NICHE_HOBBY_OPTIONS.find((h) => h.id === 'pourover')!;
    expect(pourover.previewBoards.join(' ')).not.toContain('书影陈列架');
    expect(pourover.previewBoards.join(' ')).not.toContain('厨房食谱票');

    const photo = NICHE_HOBBY_OPTIONS.find((h) => h.id === 'photo')!;
    expect(photo.previewBoards.join(' ')).not.toContain('书影陈列架');
  });
});
