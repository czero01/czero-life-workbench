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
  LayoutSchema,
  PackManifestSchema,
  ProfileSchema,
  ThemeManifestSchema,
  resolveRepoRoot
} from '../core/schema/index.js';
import type { ResolvedPack, WorkbenchSnapshot } from '../core/schema/workbench.js';
import { App } from '../core/web/src/App.js';
import { DeepCabinDrawer } from '../core/web/src/components/DeepCabinDrawer.js';
import { HobbyOnboardingModal } from '../core/web/src/components/HobbyOnboardingModal.js';
import { PackManagerDrawer } from '../core/web/src/components/PackManagerDrawer.js';
import { TopBar } from '../core/web/src/components/TopBar.js';
import {
  NICHE_HOBBY_OPTIONS,
  OFFICIAL_HOBBY_OPTIONS,
  buildUserCustomHobbyBlueprint
} from '../core/web/src/components/hobbyPresets.js';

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

async function buildCleanStartSnapshot(overrides?: {
  greeting?: string;
  isDemoFallback?: boolean;
  todoItems?: Array<{ id: string; text: string; checked: boolean; priority: 'low' | 'normal' | 'high' }>;
  inboxContent?: string;
  onboarding?: {
    completed: boolean;
    cleanStartApplied?: boolean;
    completedSteps: string[];
    dismissedAt?: string;
  };
}): Promise<WorkbenchSnapshot> {
  const rawTheme = await fs.readFile(
    path.join(REPO_ROOT, 'themes', 'czero-editorial', 'theme.json'),
    'utf-8'
  );
  const theme = {
    manifest: ThemeManifestSchema.parse(JSON.parse(rawTheme)),
    source: 'official' as const,
    stylesheetUrl: '/api/themes/czero-editorial/stylesheet'
  };

  const focusManifest = PackManifestSchema.parse({
    id: 'core-focus',
    name: '今日主焦',
    category: 'core',
    icon: '🎯',
    accentToken: 'coral',
    description: '聚焦今天最重要的 3 件事',
    cards: [
      {
        id: 'today-top3',
        title: '今日三件要事',
        mold: 'checklist-card',
        dataFile: 'today-top3.json',
        defaultSize: '2x1',
        homeFeatured: true
      }
    ]
  });

  const inboxManifest = PackManifestSchema.parse({
    id: 'core-inbox',
    name: '灵感速记收件箱',
    category: 'core',
    icon: '📥',
    accentToken: 'indigo',
    description: '随时记下想法',
    cards: [
      {
        id: 'quick-inbox',
        title: '灵感速记收件箱',
        mold: 'markdown-note',
        dataFile: 'quick-inbox.md',
        defaultSize: '1x1',
        homeFeatured: true
      }
    ]
  });

  const jarvisManifest = PackManifestSchema.parse({
    id: 'core-jarvis',
    name: '贾维斯情报舱',
    category: 'core',
    icon: '✦',
    accentToken: 'slate',
    description: '跨源每日晨报与待办',
    cards: [
      {
        id: 'daily-briefing',
        title: '今日跨源晨报',
        mold: 'markdown-note',
        dataFile: 'daily-briefing.md',
        defaultSize: '2x1',
        homeFeatured: true
      }
    ]
  });

  return {
    schemaVersion: '2.0.0',
    generatedAt: new Date().toISOString(),
    isDemoFallback: overrides?.isDemoFallback ?? false,
    spaceDir: '/tmp/clean-space',
    profile: ProfileSchema.parse({
      schemaVersion: '2.0.0',
      nickname: '小林',
      greeting: overrides?.greeting ?? '你好，今天想推进什么？',
      todayInsight: '',
      bio: '',
      lifeTags: [],
      onboarding: overrides?.onboarding ?? {
        completed: false,
        cleanStartApplied: true,
        completedSteps: []
      }
    }),
    layout: LayoutSchema.parse({
      schemaVersion: '2.0.0',
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: ['core-focus', 'core-inbox', 'core-jarvis'],
      bentoCards: [
        { packId: 'core-focus', cardId: 'today-top3', size: '2x1', order: 0, hidden: false },
        { packId: 'core-inbox', cardId: 'quick-inbox', size: '1x1', order: 1, hidden: false },
        { packId: 'core-jarvis', cardId: 'daily-briefing', size: '2x1', order: 2, hidden: false }
      ]
    }),
    activeTheme: theme,
    packs: [
      {
        manifest: focusManifest,
        source: 'core',
        cards: [
          {
            id: 'today-top3',
            title: '今日三件要事',
            mold: 'checklist-card',
            dataFile: 'today-top3.json',
            defaultSize: '2x1',
            homeFeatured: true,
            data: {
              title: '今日三件要事',
              showProgress: true,
              groups: [
                {
                  id: 'today',
                  label: '今日重点',
                  items: overrides?.todoItems ?? []
                }
              ]
            }
          }
        ]
      },
      {
        manifest: inboxManifest,
        source: 'core',
        cards: [
          {
            id: 'quick-inbox',
            title: '灵感速记收件箱',
            mold: 'markdown-note',
            dataFile: 'quick-inbox.md',
            defaultSize: '1x1',
            homeFeatured: true,
            data: {
              title: '灵感速记收件箱',
              tags: [],
              content: overrides?.inboxContent ?? ''
            }
          }
        ]
      },
      {
        manifest: jarvisManifest,
        source: 'core',
        cards: [
          {
            id: 'daily-briefing',
            title: '今日跨源晨报',
            mold: 'markdown-note',
            dataFile: 'daily-briefing.md',
            defaultSize: '2x1',
            homeFeatured: true,
            data: {
              title: '今日跨源晨报',
              tags: [],
              content: ''
            }
          }
        ]
      }
    ],
    themes: [theme],
    crossPackSynergyHints: [],
    warnings: []
  };
}

function installShellMockNetwork(initialSnapshot: WorkbenchSnapshot) {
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
        activeTheme?: string;
        colorMode?: 'light' | 'dark' | 'system';
        profilePatch?: Record<string, unknown>;
      };
      snapshot = {
        ...snapshot,
        layout: {
          ...snapshot.layout,
          ...(patch.activeTheme ? { activeTheme: patch.activeTheme } : {}),
          ...(patch.colorMode ? { colorMode: patch.colorMode } : {})
        },
        profile: {
          ...snapshot.profile,
          ...(patch.profilePatch ?? {})
        } as WorkbenchSnapshot['profile']
      };
      return json({ ok: true, layout: snapshot.layout, profile: snapshot.profile });
    }
    if (url === '/api/space/reset' && method === 'POST') {
      const req = (body ?? {}) as { nickname?: string };
      snapshot = {
        ...snapshot,
        isDemoFallback: false,
        profile: {
          ...snapshot.profile,
          nickname: req.nickname || '朋友',
          onboarding: { completed: false, cleanStartApplied: true, completedSteps: [] }
        }
      };
      return json({
        ok: true,
        mode: 'clean-start',
        backupDir: '/tmp/clean-space/.backups/20261229-230000',
        enabledPacks: ['core-focus', 'core-inbox', 'core-jarvis'],
        clearedKb: true,
        clearedChatSessions: true
      });
    }
    if (url === '/api/scheduler/briefing' && method === 'POST') {
      return json({
        ok: true,
        status: 'generated',
        engine: 'local',
        summary: '已基于当前待办与灵感生成本地晨报（0 额度）',
        docCount: 0,
        todoCount: 1,
        noteCount: 0,
        connectorCount: 0
      });
    }
    return json({ ok: true });
  });

  globalThis.fetch = mockFetch as unknown as typeof fetch;
  window.fetch = mockFetch as unknown as typeof fetch;
  globalThis.EventSource = MockEventSource as unknown as typeof EventSource;

  return {
    calls,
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

describe('Wave 2 Desk / Shell / Drawer / Onboarding UX', () => {
  it('renders single-sentence hero greeting cleanly without duplicate question, shows Quick-Start Strip, and wires direct card upsert without opening drawer', async () => {
    const snap = await buildCleanStartSnapshot({ greeting: '你好，今天想推进什么？' });
    const net = installShellMockNetwork(snap);
    restoreNet = net.restore;

    render(<App />);

    // Hero greeting renders without redundant "今天想完成什么？"
    const heroHeading = await screen.findByRole('heading', { name: /你好，今天想推进什么？/ });
    expect(heroHeading.className).toContain('is-long-greeting');
    expect(screen.queryByText('今天想完成什么？')).toBeNull();

    // Connectors nav visibly displays "数据源" while keeping accessible compatibility
    expect(screen.getByText('数据源')).toBeTruthy();

    // Quick-Start Strip visible with 0/3 progress
    const quickStart = screen.getByRole('region', { name: '新手快速上手清单' });
    expect(within(quickStart).getByText('0/3')).toBeTruthy();

    // Clicking Step 1 focuses quick-add input inside 今日三件要事 card
    fireEvent.click(within(quickStart).getByRole('button', { name: /写下第一条今日待办/ }));
    const todoInput = screen.getByLabelText('添加待办') as HTMLInputElement;
    expect(document.activeElement).toBe(todoInput);

    // Typing and submitting inside card saves via POST /api/cards/upsert AND does NOT open DeepCabinDrawer
    fireEvent.click(todoInput);
    expect(screen.queryByRole('dialog', { name: /深度分舱/ })).toBeNull();
    fireEvent.change(todoInput, { target: { value: '整理本周计划' } });
    fireEvent.submit(todoInput.closest('form')!);

    await waitFor(() => {
      const upsertCall = net.calls.find((c) => c.url === '/api/cards/upsert' && c.method === 'POST');
      expect(upsertCall).toBeTruthy();
      expect((upsertCall?.body as { packId: string; cardId: string }).packId).toBe('core-focus');
      expect((upsertCall?.body as { packId: string; cardId: string }).cardId).toBe('today-top3');
    });
    expect(screen.queryByRole('dialog', { name: /深度分舱/ })).toBeNull();
    expect(await within(quickStart).findByText('1/3')).toBeTruthy();

    // Dismissing Quick-Start Strip persists onboarding.dismissedAt via POST /api/layout
    fireEvent.click(within(quickStart).getByRole('button', { name: '收起新手快速上手提示' }));
    await waitFor(() => {
      const layoutCall = net.calls.find(
        (c) =>
          c.url === '/api/layout' &&
          Boolean((c.body as { profilePatch?: { onboarding?: { dismissedAt?: string } } })?.profilePatch?.onboarding?.dismissedAt)
      );
      expect(layoutCall).toBeTruthy();
    });
    expect(screen.queryByRole('region', { name: '新手快速上手清单' })).toBeNull();
  });

  it('opens Profile & Appearance modal and Clean-Start modal from Profile Menu without overwriting enabledPacks, and supports Escape close', async () => {
    const snap = await buildCleanStartSnapshot({ isDemoFallback: true });
    const net = installShellMockNetwork(snap);
    restoreNet = net.restore;

    render(<App />);
    await screen.findByRole('heading', { name: /你好，今天想推进什么？/ });

    // Demo banner includes one-click clean-start CTA
    const demoBanner = screen.getByText(/my-space\.example/).closest('.cz-demo-banner')!;
    expect(within(demoBanner as HTMLElement).getByRole('button', { name: /清空示例数据/ })).toBeTruthy();

    // Open Profile Menu -> Profile & Appearance modal
    fireEvent.click(screen.getByRole('button', { name: '个人菜单' }));
    fireEvent.click(screen.getByRole('button', { name: /个人资料与主题外观/ }));

    const profileDialog = await screen.findByRole('dialog', { name: '个人资料与主题外观' });
    fireEvent.change(within(profileDialog).getByLabelText('称呼'), {
      target: { value: '星野' }
    });
    fireEvent.change(within(profileDialog).getByLabelText('首页问候语'), {
      target: { value: '早安，星野 · 保持节奏' }
    });
    fireEvent.click(within(profileDialog).getByRole('button', { name: '保存个人资料' }));

    expect(
      await within(profileDialog).findByText(/个人资料已保存/)
    ).toBeTruthy();

    const patchCall = net.calls.find(
      (c) =>
        c.url === '/api/layout' &&
        (c.body as { profilePatch?: { nickname?: string } })?.profilePatch?.nickname === '星野'
    );
    expect(patchCall).toBeTruthy();
    expect(patchCall?.body).not.toHaveProperty('enabledPacks');

    // Escape closes Profile modal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '个人资料与主题外观' })).toBeNull();

    // Open Clean-Start modal from Profile Menu -> submit reset
    const profileBtn = screen.getByRole('button', { name: '个人菜单' });
    fireEvent.click(profileBtn);
    fireEvent.click(
      within(profileBtn.parentElement!).getByRole('button', { name: /清空示例数据 · 从零开始/ })
    );

    const resetDialog = await screen.findByRole('dialog', { name: '清空示例数据并从零开始' });
    expect(within(resetDialog).getByText(/my-space\/\.backups\//)).toBeTruthy();
    fireEvent.change(within(resetDialog).getByLabelText(/你的称呼/), {
      target: { value: '新用户' }
    });
    fireEvent.click(within(resetDialog).getByRole('button', { name: '确认备份并从零开始' }));

    await waitFor(() => {
      const resetCall = net.calls.find((c) => c.url === '/api/space/reset' && c.method === 'POST');
      expect(resetCall).toBeTruthy();
      expect(resetCall?.body).toEqual({
        mode: 'clean-start',
        clearKb: true,
        clearChatSessions: true,
        nickname: '新用户'
      });
    });
    expect(screen.queryByRole('dialog', { name: '清空示例数据并从零开始' })).toBeNull();
  });

  it('renders Jarvis contextual action strip in DeepCabinDrawer and blurs inline input on first Escape', async () => {
    const snap = await buildCleanStartSnapshot();
    const jarvisPack = snap.packs.find((p) => p.manifest.id === 'core-jarvis')!;
    const focusPack = snap.packs.find((p) => p.manifest.id === 'core-focus')!;
    const onClose = vi.fn();
    const onNavigateTab = vi.fn();
    const onTriggerBriefing = vi.fn().mockResolvedValue('已生成本地晨报（0 额度）');

    const { rerender } = render(
      <DeepCabinDrawer
        pack={jarvisPack}
        allPacks={snap.packs}
        onClose={onClose}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={vi.fn().mockResolvedValue(undefined)}
        onTriggerBriefing={onTriggerBriefing}
        actionContext={{
          onNavigateTab,
          onTriggerBriefing,
          connectorSummary: { configuredCount: 2, totalDocs: 14, briefingBusy: false }
        }}
      />
    );

    const strip = screen.getByRole('region', { name: '贾维斯情报舱快捷操作' });
    expect(within(strip).getByText(/已接入/)).toBeTruthy();
    expect(within(strip).getByText('2')).toBeTruthy();
    expect(within(strip).getByText('14')).toBeTruthy();
    // Should render only one 立即生成晨报 button across the entire drawer (no duplicate bar on daily-briefing card)
    expect(screen.getAllByRole('button', { name: /立即生成晨报/ })).toHaveLength(1);

    // Trigger briefing from drawer header strip
    fireEvent.click(within(strip).getByRole('button', { name: /立即生成晨报/ }));
    expect(await within(strip).findByText('已生成本地晨报（0 额度）')).toBeTruthy();
    expect(onTriggerBriefing).toHaveBeenCalledWith('auto');

    // Click 配置数据源 closes drawer and navigates to connectors
    fireEvent.click(within(strip).getByRole('button', { name: /配置数据源/ }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onNavigateTab).toHaveBeenCalledWith('connectors');

    // Switch to focus pack to verify Escape blurs inline quick-add input first before closing
    onClose.mockClear();
    rerender(
      <DeepCabinDrawer
        pack={focusPack}
        allPacks={snap.packs}
        onClose={onClose}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const addInput = screen.getByLabelText('添加待办');
    addInput.focus();
    expect(document.activeElement).toBe(addInput);

    // First Escape blurs input, does not close drawer
    fireEvent.keyDown(addInput, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(addInput);

    // Second Escape closes drawer
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('passes seedMode=empty in clean-start PackManagerDrawer and keeps HobbyOnboardingModal names unified with clean empty defaults', async () => {
    const snap = await buildCleanStartSnapshot();
    const extraPack: ResolvedPack = {
      manifest: PackManifestSchema.parse({
        id: 'pack-chef',
        name: '每日私厨与清库存',
        category: 'official',
        icon: '🍳',
        accentToken: 'sage',
        description: '清库存食谱与买菜清单',
        cards: [
          {
            id: 'tonight-recipe',
            title: '今晚主菜',
            mold: 'recipe-steps',
            dataFile: 'tonight-recipe.json',
            defaultSize: '1x1',
            homeFeatured: true
          }
        ]
      }),
      source: 'official',
      cards: []
    };

    const onUpdateLayout = vi.fn().mockResolvedValue(undefined);
    render(
      <PackManagerDrawer
        open
        isCleanStart
        layout={snap.layout}
        packs={[...snap.packs, extraPack]}
        onClose={vi.fn()}
        onUpdateLayout={onUpdateLayout}
      />
    );

    expect(screen.getByText(/新开启的板块默认空白起步/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '未开启' }));
    await waitFor(() => {
      expect(onUpdateLayout).toHaveBeenCalledWith({
        enabledPacks: ['core-focus', 'core-inbox', 'core-jarvis', 'pack-chef'],
        seedMode: 'empty'
      });
    });

    cleanup();

    // Verify unified official pack names in hobbyPresets
    const labels = OFFICIAL_HOBBY_OPTIONS.map((h) => h.label);
    expect(labels).toContain('每日私厨与清库存');
    expect(labels).toContain('健身减脂活力包');
    expect(labels).toContain('铲屎官养宠包');
    expect(labels).toContain('攒钱记账与心愿单');
    expect(labels).toContain('旅行户外与周末');

    // Verify clean empty defaults by default & opt-in starter examples
    const emptyCoffee = NICHE_HOBBY_OPTIONS.find((h) => h.id === 'pourover')!.customBlueprint!();
    expect((emptyCoffee.cards[0].initialData as { items: unknown[] }).items).toEqual([]);
    const seededCoffee = NICHE_HOBBY_OPTIONS.find((h) => h.id === 'pourover')!.customBlueprint!({
      includeStarterExamples: true
    });
    expect((seededCoffee.cards[0].initialData as { items: unknown[] }).items.length).toBeGreaterThan(0);

    const emptyCustom = buildUserCustomHobbyBlueprint('台钓', '🎣', 'teal');
    expect(
      (emptyCustom.cards[0].initialData as { groups: Array<{ items: unknown[] }> }).groups[0].items
    ).toEqual([]);

    // HobbyOnboardingModal preserves core-jarvis, does not pre-check 3 fake packs, and does not touch nickname
    const onCreateCustomPack = vi.fn().mockResolvedValue(undefined);
    const onApplyLayout = vi.fn().mockResolvedValue(undefined);
    render(
      <HobbyOnboardingModal
        open
        isCleanStart
        profile={snap.profile}
        enabledPacks={['core-focus', 'core-inbox', 'core-jarvis']}
        allPacks={[...snap.packs, extraPack]}
        onClose={vi.fn()}
        onCreateCustomPack={onCreateCustomPack}
        onApplyLayout={onApplyLayout}
      />
    );

    expect(screen.queryByPlaceholderText('输入你的昵称')).toBeNull();
    // Official packs are NOT pre-selected when none are enabled
    expect(
      screen.getByRole('button', { name: /健身减脂活力包/ }).getAttribute('aria-pressed')
    ).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: /每日私厨与清库存/ }));
    fireEvent.click(screen.getByRole('button', { name: /生成我的专属看板/ }));

    await waitFor(() => {
      expect(onApplyLayout).toHaveBeenCalledTimes(1);
    });
    const appliedPatch = onApplyLayout.mock.calls[0][0];
    expect(appliedPatch.enabledPacks).toContain('core-jarvis');
    expect(appliedPatch.enabledPacks).toContain('pack-chef');
    expect(appliedPatch.seedMode).toBe('empty');
    expect(appliedPatch.profilePatch).not.toHaveProperty('nickname');
  });

  it('replaces stale top-bar connector copy in core-jarvis default templates and shows unambiguous sidebar filter button', async () => {
    const briefingMd = await fs.readFile(
      path.join(REPO_ROOT, 'packs', 'core-jarvis', 'defaults', 'daily-briefing.md'),
      'utf-8'
    );
    const actionsJson = await fs.readFile(
      path.join(REPO_ROOT, 'packs', 'core-jarvis', 'defaults', 'cross-source-actions.json'),
      'utf-8'
    );

    expect(briefingMd).not.toContain('顶部「连接器中心」');
    expect(briefingMd).toContain('左侧「数据源」');
    expect(actionsJson).not.toContain('「连接器中心」');
    expect(actionsJson).toContain('左侧「数据源」');

    // Verify TopBar sidebar checklist filter button shows clear "筛选" text
    const snap = await buildCleanStartSnapshot({
      todoItems: [{ id: 'a1', text: '测试待办', checked: false, priority: 'normal' }]
    });
    snap.packs[0].cards.push({
      id: 'second-list',
      title: '第二清单',
      mold: 'checklist-card',
      dataFile: 'second.json',
      defaultSize: '1x1',
      homeFeatured: false,
      data: {
        title: '第二清单',
        showProgress: true,
        groups: [{ id: 'g2', label: '分组', items: [{ id: 'b1', text: '另一项', checked: false, priority: 'normal' }] }]
      }
    });

    render(
      <TopBar
        profile={snap.profile}
        isDemoFallback={false}
        liveConnected
        packs={snap.packs}
        enabledPackIds={snap.layout.enabledPacks}
        onOpenLanQr={vi.fn()}
        onOpenPackManager={vi.fn()}
      />
    );

    const filterBtn = screen.getByRole('button', { name: '选择侧栏清单' });
    expect(filterBtn.textContent).toContain('筛选');
    expect(filterBtn.getAttribute('title')).toContain('筛选侧栏显示的清单进度');
  });
});
