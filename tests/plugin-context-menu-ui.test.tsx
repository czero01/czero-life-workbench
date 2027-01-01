// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginContextMenu } from '../core/web/src/components/PluginContextMenu.js';
import { PluginWorkspaceHost } from '../core/web/src/components/PluginWorkspaceHost.js';
import { TopBar } from '../core/web/src/components/TopBar.js';
import type { ResolvedPlugin } from '../core/schema/plugin.js';
import type { Profile } from '../core/schema/profile.js';
import type { ResolvedPack } from '../core/schema/workbench.js';
import {
  __resetPluginQuickActionBusForTests,
  dispatchPluginQuickAction,
  subscribePluginQuickAction
} from '../core/web/src/utils/pluginQuickAction.js';

function makePlugin(overrides: Partial<ResolvedPlugin> & { id: string; name: string }): ResolvedPlugin {
  const { id, name, ...rest } = overrides;
  return {
    id,
    source: 'official',
    category: 'core',
    enabled: true,
    manifest: {
      schemaVersion: '2.0.0',
      id,
      name,
      version: '1.0.0',
      category: rest.category ?? 'core',
      icon: 'module',
      accentToken: 'indigo',
      description: `${name} 描述`,
      crossPackLinks: [],
      connectorRefs: [],
      slots: {
        nav: rest.effectiveNav ?? 'pack',
        navLabel: rest.effectiveNavLabel ?? name,
        navOrder: 10,
        bentoCards: [],
        settingsSchema: [],
        quickPrompts: []
      },
      permissions: ['cards:write:self', 'kb:write:self']
    },
    effectiveNav: rest.effectiveNav ?? 'pack',
    effectiveNavLabel: rest.effectiveNavLabel ?? name,
    effectiveWorkspace: rest.effectiveWorkspace ?? null,
    workspaceSrc: rest.workspaceSrc ?? null,
    externalUrl: rest.externalUrl ?? null,
    ingestEndpoint: `/api/plugins/${id}/ingest`,
    healthEndpoint: `/api/plugins/${id}/health`,
    hasIngestToken: false,
    cardCount: rest.cardCount ?? 1,
    editable: false,
    ...rest
  };
}

const SAMPLE_PROFILE: Profile = {
  schemaVersion: '2.0.0',
  nickname: 'c-zero',
  greeting: '你好，c-zero',
  bio: '',
  todayInsight: '',
  timezone: 'Asia/Shanghai',
  language: 'zh-CN',
  crossPackConstraints: {}
};

const SAMPLE_PACK: ResolvedPack = {
  source: 'official',
  manifest: {
    schemaVersion: '2.0.0',
    id: 'core-memo',
    name: '备忘录',
    version: '1.0.0',
    category: 'official',
    icon: 'note',
    accentToken: 'plum',
    description: '随手记与定时提醒',
    crossPackLinks: [],
    connectorRefs: [],
    cards: [
      {
        id: 'memo-list',
        title: '备忘录',
        mold: 'gallery-shelf',
        dataFile: 'memo-list.json',
        defaultSize: '1x1',
        homeFeatured: true
      }
    ],
    quickPrompts: []
  },
  cards: [
    {
      id: 'memo-list',
      title: '备忘录',
      mold: 'gallery-shelf',
      dataFile: 'memo-list.json',
      defaultSize: '1x1',
      homeFeatured: true,
      data: { title: '备忘录', items: [] }
    }
  ]
};

describe('PluginContextMenu, Sidebar Right-Click & Full-Height Embedded Host', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    __resetPluginQuickActionBusForTests();
  });

  it('delivers plugin quick actions synchronously when mounted, survives StrictMode remount, and respects match filters', async () => {
    const received: string[] = [];
    const unsub1 = subscribePluginQuickAction('core-memo', (e) => received.push(e.actionId));
    dispatchPluginQuickAction('core-memo', 'memo:new');
    expect(received).toEqual(['memo:new']);
    unsub1();

    // Container host with `workspace:*` filter must NOT swallow domain actions meant for lazy child
    const hostHandled: string[] = [];
    const unsubHost = subscribePluginQuickAction(
      'core-memo',
      (e) => hostHandled.push(e.actionId),
      { match: (id) => id.startsWith('workspace:') }
    );
    dispatchPluginQuickAction('core-memo', 'memo:new');
    expect(hostHandled).toEqual([]);

    // Simulate React StrictMode synchronous mount -> unmount -> remount before microtask flushes
    const strictReceived: string[] = [];
    const firstUnsub = subscribePluginQuickAction('core-memo', (e) => strictReceived.push(`m1:${e.actionId}`));
    firstUnsub();
    const secondUnsub = subscribePluginQuickAction('core-memo', (e) => strictReceived.push(`m2:${e.actionId}`));

    await waitFor(() => expect(strictReceived).toEqual(['m2:memo:new']));
    secondUnsub();
    unsubHost();
  });

  it('removes wasted cabin topbar and applies full-height class on embedded external workspaces', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true, online: true, latencyMs: 8 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    const extPlugin = makePlugin({
      id: 'content-studio',
      name: '自媒体内容工作台',
      category: 'plugin',
      source: 'installed',
      effectiveNav: 'primary',
      effectiveNavLabel: '自媒体台',
      canRestartService: true,
      workspaceSrc: 'http://127.0.0.1:8766',
      externalUrl: 'http://127.0.0.1:8766',
      effectiveWorkspace: {
        kind: 'remote-url',
        url: 'http://127.0.0.1:8766',
        healthUrl: '/api/system',
        useProxy: false,
        restartScript: 'restart.mjs',
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      }
    });

    const pack: ResolvedPack = {
      ...SAMPLE_PACK,
      source: 'plugin',
      manifest: { ...SAMPLE_PACK.manifest, id: extPlugin.id, name: extPlugin.manifest.name }
    };

    const { container } = render(
      <PluginWorkspaceHost
        plugin={extPlugin}
        pack={pack}
        variant="cabin"
        toolsPopoverId="plugin-tools-content-studio"
      />
    );

    const host = container.querySelector('.cz-plugin-host')!;
    expect(host).toHaveClass('is-embedded', 'is-full-height');
    expect(container.querySelector('.cz-plugin-cabin-topbar')).toBeNull();
    await waitFor(() =>
      expect(screen.getByTitle('自媒体内容工作台 外部工作区')).toBeInTheDocument()
    );

    // Quick action toggles into summary cards view (and only then shows the compact return button)
    dispatchPluginQuickAction('content-studio', 'workspace:toggle-cards');
    await waitFor(() => expect(container.querySelector('.cz-plugin-cards-view')).toBeInTheDocument());
    expect(host).not.toHaveClass('is-full-height');
    fireEvent.click(screen.getByRole('button', { name: '返回自媒体台' }));
    await waitFor(() => expect(host).toHaveClass('is-full-height'));
  });

  it('triggers onPluginContextMenu on sidebar primary nav plugins and pack items, but not core shell tabs', () => {
    const onPluginContextMenu = vi.fn();
    const vaultPlugin = makePlugin({
      id: 'core-vault',
      name: '密钥库',
      effectiveNav: 'primary',
      effectiveNavLabel: '密钥库',
      effectiveWorkspace: { kind: 'builtin', builtinKey: 'local-vault', useProxy: false, allowPopups: true, allowForms: true, allowDownloads: true }
    });
    const studioPlugin = makePlugin({
      id: 'content-studio',
      name: '自媒体内容工作台',
      category: 'plugin',
      source: 'installed',
      effectiveNav: 'primary',
      effectiveNavLabel: '自媒体台',
      effectiveWorkspace: { kind: 'remote-url', url: 'http://127.0.0.1:8766', useProxy: false, allowPopups: true, allowForms: true, allowDownloads: true }
    });
    const memoPlugin = makePlugin({
      id: 'core-memo',
      name: '备忘录',
      category: 'official',
      effectiveNav: 'pack',
      effectiveNavLabel: '备忘录'
    });
    const projectPlugin = makePlugin({
      id: 'project-hub',
      name: '项目管理',
      category: 'plugin',
      source: 'installed',
      effectiveNav: 'pack',
      effectiveNavLabel: '项目管理'
    });

    render(
      <TopBar
        profile={SAMPLE_PROFILE}
        mobile={false}
        isDemoFallback={false}
        liveConnected={true}
        packs={[SAMPLE_PACK]}
        plugins={[vaultPlugin, studioPlugin, memoPlugin, projectPlugin]}
        enabledPackIds={['core-memo']}
        activeCabin="plugin:content-studio"
        onPluginContextMenu={onPluginContextMenu}
        onOpenLanQr={vi.fn()}
        onOpenPackManager={vi.fn()}
      />
    );

    // Non-plugin shell tabs should NOT invoke plugin context menu
    fireEvent.contextMenu(screen.getByRole('tab', { name: '工作台' }));
    expect(onPluginContextMenu).not.toHaveBeenCalled();

    // Primary nav core & external plugins trigger context menu
    fireEvent.contextMenu(screen.getByRole('tab', { name: '密钥库' }));
    expect(onPluginContextMenu).toHaveBeenLastCalledWith('core-vault', expect.anything());

    fireEvent.contextMenu(screen.getByRole('tab', { name: '自媒体台' }));
    expect(onPluginContextMenu).toHaveBeenLastCalledWith('content-studio', expect.anything());

    // Pack items and extra plugins under 我的板块 trigger context menu
    fireEvent.contextMenu(screen.getByRole('button', { name: /备忘录，1 张卡片/ }));
    expect(onPluginContextMenu).toHaveBeenLastCalledWith('core-memo', expect.anything());

    fireEvent.contextMenu(screen.getByRole('button', { name: /项目管理，外部板块/ }));
    expect(onPluginContextMenu).toHaveBeenLastCalledWith('project-hub', expect.anything());
  });

  it('renders dedicated quick buttons for all core plugins and external plugins in PluginContextMenu', () => {
    const baseHandlers = {
      activeCabin: 'desk',
      vaultUnlocked: true,
      restartingPluginId: null,
      onClose: vi.fn(),
      onOpenPluginFullScreen: vi.fn(),
      onOpenPackDrawer: vi.fn(),
      onDispatchQuickAction: vi.fn(),
      onRestartService: vi.fn(),
      onLockEncryptedSession: vi.fn(),
      onCopyAiPrompt: vi.fn(),
      onAskJarvis: vi.fn(),
      onChangeNavSlot: vi.fn(),
      onOpenPluginManager: vi.fn(),
      onOpenNotifications: vi.fn()
    };

    const cases: Array<{
      plugin: ResolvedPlugin;
      expectedQuickButtons: string[];
      clickLabel: string;
      assertCalled: () => void;
    }> = [
      {
        plugin: makePlugin({
          id: 'core-vault',
          name: '密钥库',
          effectiveNav: 'primary',
          effectiveWorkspace: { kind: 'builtin', builtinKey: 'local-vault', useProxy: false, allowPopups: true, allowForms: true, allowDownloads: true }
        }),
        expectedQuickButtons: ['新增密钥', '隐/显明文', '立即锁定'],
        clickLabel: '立即锁定',
        assertCalled: () => expect(baseHandlers.onLockEncryptedSession).toHaveBeenCalledOnce()
      },
      {
        plugin: makePlugin({
          id: 'core-ledger',
          name: '记账本',
          effectiveNav: 'primary',
          effectiveWorkspace: { kind: 'builtin', builtinKey: 'local-ledger', useProxy: false, allowPopups: true, allowForms: true, allowDownloads: true }
        }),
        expectedQuickButtons: ['导入账单', '改主密码', '立即锁定'],
        clickLabel: '导入账单',
        assertCalled: () =>
          expect(baseHandlers.onDispatchQuickAction).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'core-ledger' }),
            'ledger:import-bills',
            { openMode: 'fullscreen' }
          )
      },
      {
        plugin: makePlugin({
          id: 'core-memo',
          name: '备忘录',
          effectiveNav: 'pack',
          effectiveWorkspace: { kind: 'builtin', builtinKey: 'memo-board', useProxy: false, allowPopups: true, allowForms: true, allowDownloads: true }
        }),
        expectedQuickButtons: ['新建备忘', '看提醒', '全屏打开'],
        clickLabel: '新建备忘',
        assertCalled: () =>
          expect(baseHandlers.onDispatchQuickAction).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'core-memo' }),
            'memo:new',
            { openMode: 'auto' }
          )
      },
      {
        plugin: makePlugin({
          id: 'core-obsidian',
          name: 'Obsidian 笔记',
          effectiveNav: 'primary',
          effectiveWorkspace: { kind: 'builtin', builtinKey: 'obsidian-notes', useProxy: false, allowPopups: true, allowForms: true, allowDownloads: true }
        }),
        expectedQuickButtons: ['新建笔记', '关系图谱', '刷新库'],
        clickLabel: '新建笔记',
        assertCalled: () =>
          expect(baseHandlers.onDispatchQuickAction).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'core-obsidian' }),
            'obsidian:new-note',
            { openMode: 'fullscreen' }
          )
      },
      {
        plugin: makePlugin({
          id: 'core-pomodoro',
          name: '番茄专注',
          effectiveNav: 'pack',
          effectiveWorkspace: { kind: 'builtin', builtinKey: 'pomodoro-timer', useProxy: false, allowPopups: true, allowForms: true, allowDownloads: true }
        }),
        expectedQuickButtons: ['开始专注', '短休息', '全屏打开'],
        clickLabel: '开始专注',
        assertCalled: () =>
          expect(baseHandlers.onDispatchQuickAction).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'core-pomodoro' }),
            'pomodoro:start-focus',
            { openMode: 'auto' }
          )
      },
      {
        plugin: makePlugin({
          id: 'core-energy-lab',
          name: '健康与精力',
          effectiveNav: 'pack',
          effectiveWorkspace: { kind: 'builtin', builtinKey: 'energy-lab', useProxy: false, allowPopups: true, allowForms: true, allowDownloads: true }
        }),
        expectedQuickButtons: ['记今日精力', '运动项目', '全屏打开'],
        clickLabel: '记今日精力',
        assertCalled: () =>
          expect(baseHandlers.onDispatchQuickAction).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'core-energy-lab' }),
            'energy:checkin-today',
            { openMode: 'auto' }
          )
      },
      {
        plugin: makePlugin({ id: 'core-focus', name: '待办', effectiveNav: 'pack' }),
        expectedQuickButtons: ['加待办', '问贾维斯'],
        clickLabel: '加待办',
        assertCalled: () =>
          expect(baseHandlers.onDispatchQuickAction).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'core-focus' }),
            'checklist:quick-add',
            { openMode: 'drawer' }
          )
      },
      {
        plugin: makePlugin({ id: 'core-reading-digest', name: '收藏夹', effectiveNav: 'pack' }),
        expectedQuickButtons: ['存网址', '存摘录', '存图片'],
        clickLabel: '存网址',
        assertCalled: () =>
          expect(baseHandlers.onDispatchQuickAction).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'core-reading-digest' }),
            'bookmark:new-link',
            { openMode: 'drawer' }
          )
      },
      {
        plugin: makePlugin({ id: 'core-inbox', name: '灵感记录', effectiveNav: 'pack' }),
        expectedQuickButtons: ['记灵感', '问贾维斯'],
        clickLabel: '记灵感',
        assertCalled: () =>
          expect(baseHandlers.onDispatchQuickAction).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'core-inbox' }),
            'markdown:quick-add',
            { openMode: 'drawer' }
          )
      },
      {
        plugin: makePlugin({ id: 'core-subscriptions', name: '订阅管理', effectiveNav: 'pack' }),
        expectedQuickButtons: ['新增订阅', '问贾维斯'],
        clickLabel: '新增订阅',
        assertCalled: () =>
          expect(baseHandlers.onDispatchQuickAction).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'core-subscriptions' }),
            'countdown:new',
            { openMode: 'drawer' }
          )
      },
      {
        plugin: makePlugin({
          id: 'content-studio',
          name: '自媒体内容工作台',
          category: 'plugin',
          source: 'installed',
          effectiveNav: 'primary',
          effectiveNavLabel: '自媒体台',
          canRestartService: true,
          workspaceSrc: 'http://127.0.0.1:8766',
          externalUrl: 'http://127.0.0.1:8766',
          effectiveWorkspace: {
            kind: 'remote-url',
            url: 'http://127.0.0.1:8766',
            useProxy: false,
            restartScript: 'restart.mjs',
            allowPopups: true,
            allowForms: true,
            allowDownloads: true
          }
        }),
        expectedQuickButtons: ['刷新页面', '重新启动', '新窗口'],
        clickLabel: '重新启动',
        assertCalled: () =>
          expect(baseHandlers.onRestartService).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'content-studio' })
          )
      }
    ];

    for (const c of cases) {
      vi.clearAllMocks();
      const { unmount } = render(
        <PluginContextMenu
          {...baseHandlers}
          target={{ plugin: c.plugin, x: 180, y: 240 }}
        />
      );
      for (const label of c.expectedQuickButtons) {
        expect(screen.getByRole('menuitem', { name: label })).toBeInTheDocument();
      }
      fireEvent.click(screen.getByRole('menuitem', { name: c.clickLabel }));
      expect(baseHandlers.onClose).toHaveBeenCalledOnce();
      c.assertCalled();
      unmount();
    }
  });
});
