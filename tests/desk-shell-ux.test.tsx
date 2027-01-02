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
import { BentoGrid } from '../core/web/src/components/BentoGrid.js';
import { DeepCabinDrawer } from '../core/web/src/components/DeepCabinDrawer.js';
import { PackManagerDrawer } from '../core/web/src/components/PackManagerDrawer.js';
import { ExternalAgentConnection } from '../core/web/src/components/ExternalAgentConnection.js';
import { buildMcpConfigs } from '../scripts/generate-mcp-config.js';
import { TopBar } from '../core/web/src/components/TopBar.js';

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
      enabledPacks: ['core-focus', 'core-inbox'],
      bentoCards: [
        { packId: 'core-focus', cardId: 'today-top3', size: '2x1', order: 0, hidden: false },
        { packId: 'core-inbox', cardId: 'quick-inbox', size: '1x1', order: 1, hidden: false }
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
        enabledPacks: ['core-focus', 'core-inbox'],
        clearedKb: true,
        clearedChatSessions: true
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
  window.history.replaceState(null, '', '/');
});

describe('External Agent connection guide', () => {
  afterEach(() => vi.unstubAllGlobals());

  function setup() {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const config = buildMcpConfigs({ client: 'cursor', repoRoot: '/tmp/C Zero', spaceDir: '/tmp/custom-space' });
    const fetchConfig = vi.fn(async () => Response.json(config));
    vi.stubGlobal('fetch', fetchConfig);
    vi.stubGlobal('navigator', { platform: 'MacIntel', clipboard: { writeText } });
    const { container } = render(<ExternalAgentConnection />);
    const dialog = container.querySelector('dialog')!;
    // jsdom models the open attribute but does not implement the modal methods.
    dialog.showModal = () => { dialog.open = true; };
    dialog.close = () => { dialog.open = false; };
    const open = () => fireEvent.click(screen.getByRole('button', { name: '使用外部 Agent 连接' }));
    return { open, writeText, config, fetchConfig, dialog };
  }

  it('copies the local installation request and shows paste, verification and recopy steps', async () => {
    const { open, writeText, config, fetchConfig, dialog } = setup();
    open();
    await screen.findByText('MCP 安装指令已复制');
    expect(screen.getByRole('dialog', { name: '使用外部 Agent 连接' })).toBe(dialog);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText('⌘ V')).toBeTruthy();
    const request = writeText.mock.calls[0][0];
    expect(request).toContain('安装并连接');
    expect(request).toContain(config.clients[0].copyContent);
    expect(request).toContain('workbench_get_context({ includeCards: false })');
    expect(request).toContain('MCP 面板刷新并启用');
    expect(screen.getByText(/Antigravity/)).toBeTruthy();
    expect(screen.getByText(/MCP 面板刷新并启用/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重新复制指令' }));
    await screen.findByText('已重新复制 MCP 安装指令');
    expect(writeText).toHaveBeenNthCalledWith(2, request);
    expect(fetchConfig).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '知道了' }));
    expect(dialog.open).toBe(false);
  });

  it('retries a missing local config and provides selectable text if automatic copying fails', async () => {
    const { open, writeText, fetchConfig } = setup();
    fetchConfig.mockResolvedValueOnce(new Response(null, { status: 403 }));
    writeText.mockRejectedValueOnce(new Error('denied'));
    open();
    await screen.findByText(/无法获取安装配置/);
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    const text = await screen.findByRole('textbox', { name: 'MCP 安装指令' }) as HTMLTextAreaElement;
    expect(text.value).toBe(writeText.mock.calls[0][0]);
    fireEvent.click(text);
    expect(text.selectionEnd - text.selectionStart).toBe(text.value.length);
    expect(screen.queryByText('MCP 安装指令已复制')).toBeNull();
  });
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

    // Quick-Start Strip is removed from the desk home
    expect(screen.queryByRole('region', { name: '新手快速上手清单' })).toBeNull();

    expect(screen.getByRole('button', { name: '使用外部 Agent 连接' })).toBeTruthy();

    // Inline quick-add inside 今日三件要事 card saves via POST /api/cards/upsert AND does NOT open DeepCabinDrawer
    const todoInput = screen.getByLabelText('添加待办') as HTMLInputElement;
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
  });

  it('opens Nickname and Appearance modals from Profile Menu (without bio or duplicate reset/pack entries) and Clean-Start modal from Demo Banner, supporting Escape close', async () => {
    const snap = await buildCleanStartSnapshot({ isDemoFallback: true });
    snap.profile.bio = '旧版个人简介不应在菜单中展示';
    const net = installShellMockNetwork(snap);
    restoreNet = net.restore;

    render(<App />);
    await screen.findByRole('heading', { name: /你好，今天想推进什么？/ });

    // Demo banner includes one-click clean-start CTA
    const demoBanner = screen.getByText(/my-space\.example/).closest('.cz-demo-banner')!;
    const demoResetBtn = within(demoBanner as HTMLElement).getByRole('button', {
      name: /清空示例数据 · 从零开始/
    });
    expect(demoResetBtn).toBeTruthy();

    // Open Profile Menu -> verify bio, redundant reset button, and duplicate pack list are absent
    const profileBtn = screen.getByRole('button', { name: '个人菜单' });
    fireEvent.click(profileBtn);
    const menuSheet = profileBtn.parentElement!.querySelector('.menu-sheet') as HTMLElement;
    expect(menuSheet).toBeTruthy();
    expect(within(menuSheet).queryByText('旧版个人简介不应在菜单中展示')).toBeNull();
    expect(within(menuSheet).queryByRole('button', { name: /清空示例数据 · 从零开始/ })).toBeNull();
    expect(menuSheet.querySelector('.menu-packs')).toBeNull();
    expect(within(menuSheet).queryByRole('button', { name: /个人资料/ })).toBeNull();
    expect(within(menuSheet).queryByRole('button', { name: 'C-Zero LifeOS' })).toBeNull();
    expect(within(menuSheet).getByRole('button', { name: '设置' })).toBeTruthy();

    // Open Nickname modal from Profile Menu -> only nickname field exists (no bio / greeting)
    fireEvent.click(within(menuSheet).getByRole('button', { name: '修改昵称' }));
    const nicknameDialog = await screen.findByRole('dialog', { name: '修改昵称' });
    expect(within(nicknameDialog).queryByLabelText(/简介/)).toBeNull();
    expect(within(nicknameDialog).queryByLabelText(/问候语/)).toBeNull();

    fireEvent.change(within(nicknameDialog).getByLabelText('用户昵称'), {
      target: { value: '星野' }
    });
    fireEvent.click(within(nicknameDialog).getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '修改昵称' })).toBeNull();
    });
    expect(await screen.findByText('昵称已更新')).toBeTruthy();
    expect(within(profileBtn).getByText('星野')).toBeTruthy();

    const nicknamePatchCall = net.calls.find(
      (c) =>
        c.url === '/api/layout' &&
        (c.body as { profilePatch?: { nickname?: string } })?.profilePatch?.nickname === '星野'
    );
    expect(nicknamePatchCall).toBeTruthy();
    expect(nicknamePatchCall?.body).not.toHaveProperty('enabledPacks');

    // Reopen Nickname modal and verify Escape closes it cleanly
    fireEvent.click(profileBtn);
    fireEvent.click(
      within(profileBtn.parentElement!.querySelector('.menu-sheet') as HTMLElement).getByRole(
        'button',
        { name: '修改昵称' }
      )
    );
    expect(await screen.findByRole('dialog', { name: '修改昵称' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '修改昵称' })).toBeNull();

    // Open Appearance modal from Profile Menu -> profile fields are removed, theme/mode switching works
    fireEvent.click(profileBtn);
    fireEvent.click(
      within(profileBtn.parentElement!.querySelector('.menu-sheet') as HTMLElement).getByRole(
        'button',
        { name: '主题外观' }
      )
    );

    const appearanceDialog = await screen.findByRole('dialog', { name: '主题外观' });
    expect(within(appearanceDialog).queryByLabelText('称呼')).toBeNull();
    expect(within(appearanceDialog).queryByLabelText('首页问候语')).toBeNull();
    expect(within(appearanceDialog).queryByLabelText('个人简介')).toBeNull();
    expect(within(appearanceDialog).queryByRole('button', { name: '保存个人资料' })).toBeNull();

    fireEvent.click(within(appearanceDialog).getByRole('button', { name: '深色' }));

    expect(
      await within(appearanceDialog).findByText(/主题外观设置已更新/)
    ).toBeTruthy();

    const patchCall = net.calls.find(
      (c) =>
        c.url === '/api/layout' &&
        (c.body as { colorMode?: string })?.colorMode === 'dark'
    );
    expect(patchCall).toBeTruthy();
    expect(patchCall?.body).not.toHaveProperty('enabledPacks');

    // Escape closes Appearance modal
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '主题外观' })).toBeNull();

    // Open Clean-Start modal from Demo Banner -> submit reset
    fireEvent.click(demoResetBtn);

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

  it('blurs inline input on first Escape in DeepCabinDrawer and opens Jarvis chat from left DeskScene character', async () => {
    const snap = await buildCleanStartSnapshot();
    const focusPack = snap.packs.find((p) => p.manifest.id === 'core-focus')!;
    const onClose = vi.fn();

    render(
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

    cleanup();

    // Verify TopBar DeskScene left character opens Jarvis Chat Drawer directly
    const onOpenJarvisChat = vi.fn();
    render(
      <TopBar
        profile={snap.profile}
        isDemoFallback={false}
        liveConnected
        packs={snap.packs}
        enabledPackIds={snap.layout.enabledPacks}
        activeCabin="desk"
        onOpenJarvisChat={onOpenJarvisChat}
        onOpenLanQr={vi.fn()}
        onOpenPackManager={vi.fn()}
      />
    );
    const jarvisCharBtn = screen.getByRole('button', { name: '打开问问贾维斯' });
    fireEvent.click(jarvisCharBtn);
    expect(onOpenJarvisChat).toHaveBeenCalledTimes(1);
  });

  it('passes seedMode=empty in clean-start PackManagerDrawer and routes trailing board add slot to PackManagerDrawer without legacy hobby modal', async () => {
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
    fireEvent.click(screen.getByRole('switch', { name: '每日私厨与清库存', checked: false }));
    await waitFor(() => {
      expect(onUpdateLayout).toHaveBeenCalledWith({
        enabledPacks: ['core-focus', 'core-inbox', 'pack-chef'],
        seedMode: 'empty'
      });
    });

    cleanup();

    // Verify TopBar profile menu no longer renders the removed hobby customization modal entry
    const onOpenPackManager = vi.fn();
    render(
      <TopBar
        profile={snap.profile}
        isDemoFallback={false}
        liveConnected
        packs={snap.packs}
        enabledPackIds={snap.layout.enabledPacks}
        onOpenLanQr={vi.fn()}
        onOpenPackManager={onOpenPackManager}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '个人菜单' }));
    expect(screen.queryByRole('button', { name: /定制爱好看板/ })).toBeNull();
    cleanup();

    // Verify BentoGrid trailing slot opens PackManagerDrawer and edit mode omits legacy hobby button
    render(
      <BentoGrid
        layout={{
          ...snap.layout,
          bentoCards: [
            { packId: 'core-focus', cardId: 'today-top3', size: '1x1', order: 0, hidden: false },
            { packId: 'core-inbox', cardId: 'quick-inbox', size: '1x1', order: 1, hidden: false }
          ]
        }}
        packs={snap.packs}
        synergyHints={[]}
        onSelectPack={vi.fn()}
        onToggleItem={vi.fn().mockResolvedValue(undefined)}
        onUpdateLayout={vi.fn().mockResolvedValue(undefined)}
        onOpenPackManager={onOpenPackManager}
      />
    );

    expect(screen.queryByText(/添加爱好或更多看板/)).toBeNull();
    const trailingBtn = screen.getByRole('button', { name: /添加插件或更多看板/ });
    fireEvent.click(trailingBtn);
    expect(onOpenPackManager).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '网格编排' }));
    expect(screen.queryByRole('button', { name: /定制爱好看板/ })).toBeNull();
  });

  it('removes built-in core-jarvis plugin and shows unambiguous sidebar filter button', async () => {
    await expect(fs.access(path.join(REPO_ROOT, 'plugins', 'core-jarvis'))).rejects.toThrow();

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

  it('displays workbench version in sidebar status and profile menu footer, linking to Settings', async () => {
    const snap = await buildCleanStartSnapshot();
    const onChangeCabin = vi.fn();

    render(
      <TopBar
        profile={snap.profile}
        workbenchVersion="0.1.2"
        updateAvailable={true}
        latestVersion="0.1.3"
        isDemoFallback={false}
        liveConnected
        packs={snap.packs}
        enabledPackIds={snap.layout.enabledPacks}
        onChangeCabin={onChangeCabin}
        onOpenLanQr={vi.fn()}
        onOpenPackManager={vi.fn()}
      />
    );

    // Status text stays intact alongside compact version badge in sidebar
    expect(screen.getByText('本地在线')).toBeTruthy();
    expect(screen.getByText('v0.1.2')).toBeTruthy();

    // Profile menu shows version footer with update dot and navigates to settings on click
    const profileBtn = screen.getByRole('button', { name: '个人菜单' });
    fireEvent.click(profileBtn);
    const menuSheet = profileBtn.parentElement!.querySelector('.menu-sheet') as HTMLElement;
    expect(within(menuSheet).getByText('当前版本')).toBeTruthy();
    const versionBtn = within(menuSheet).getByRole('button', {
      name: /当前版本 v0\.1\.2，发现新版本 v0\.1\.3/
    });
    expect(versionBtn.querySelector('.menu-version-dot')).toBeTruthy();
    fireEvent.click(versionBtn);
    expect(onChangeCabin).toHaveBeenCalledWith('autopilot');
  });
});
