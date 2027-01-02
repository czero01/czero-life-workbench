// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LayoutSchema,
  PackManifestSchema,
  PluginManifestSchema,
  ProfileSchema,
  ThemeManifestSchema,
  resolveRepoRoot
} from '../core/schema/index.js';
import type { ResolvedPlugin } from '../core/schema/plugin.js';
import type { ResolvedPack, WorkbenchSnapshot } from '../core/schema/workbench.js';
import { App } from '../core/web/src/App.js';
import { DeepCabinDrawer } from '../core/web/src/components/DeepCabinDrawer.js';
import { PluginWorkspaceHost } from '../core/web/src/components/PluginWorkspaceHost.js';
import { VaultCabin } from '../core/web/src/components/VaultCabin.js';
import { MemoWorkspace } from '../core/web/src/components/memo/MemoWorkspace.js';
import { resetV2ApiCache } from '../core/web/src/hooks/useV2Api.js';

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

function makeExternalPlugin(opts: {
  id: string;
  name: string;
  navLabel: string;
  nav: 'primary' | 'pack';
  url: string;
  enabled?: boolean;
}): ResolvedPlugin {
  const manifest = PluginManifestSchema.parse({
    schemaVersion: '2.0.0',
    id: opts.id,
    name: opts.name,
    version: '1.0.0',
    category: 'plugin',
    icon: 'cinema',
    accentToken: 'coral',
    description: `${opts.name} 外部工作台`,
    slots: {
      nav: opts.nav,
      navLabel: opts.navLabel,
      navOrder: 10,
      workspace: {
        kind: 'remote-url',
        url: opts.url,
        healthUrl: '/health',
        useProxy: false,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      },
      bentoCards: [
        {
          id: `${opts.id}-card`,
          title: `${opts.name}卡片`,
          mold: 'checklist-card',
          dataFile: `${opts.id}-card.json`,
          defaultSize: '2x1',
          homeFeatured: true
        }
      ],
      settingsSchema: [],
      quickPrompts: []
    },
    permissions: ['cards:write:self']
  });

  return {
    id: opts.id,
    source: 'installed',
    category: 'plugin',
    enabled: opts.enabled ?? true,
    manifest,
    effectiveNav: opts.nav,
    effectiveNavLabel: opts.navLabel,
    effectiveWorkspace: manifest.slots.workspace ?? null,
    workspaceSrc: opts.url,
    externalUrl: opts.url,
    ingestEndpoint: `/api/plugins/${opts.id}/ingest`,
    healthEndpoint: `/api/plugins/${opts.id}/health`,
    hasIngestToken: false,
    cardCount: 1,
    editable: false
  };
}

function makePackForPlugin(id: string, name: string): ResolvedPack {
  const manifest = PackManifestSchema.parse({
    id,
    name,
    category: 'plugin',
    icon: '🎯',
    accentToken: 'indigo',
    description: `${name} 摘要`,
    cards: [
      {
        id: `${id}-card`,
        title: `${name}卡片`,
        mold: 'checklist-card',
        dataFile: `${id}-card.json`,
        defaultSize: '2x1',
        homeFeatured: true
      }
    ]
  });

  return {
    manifest,
    source: 'plugin',
    cards: [
      {
        id: `${id}-card`,
        title: `${name}卡片`,
        mold: 'checklist-card',
        dataFile: `${id}-card.json`,
        defaultSize: '2x1',
        homeFeatured: true,
        data: {
          title: `${name}卡片`,
          showProgress: true,
          groups: [{ id: 'g1', label: '队列', items: [] }]
        }
      }
    ]
  };
}

async function buildSnapshotWithTwoExternalPlugins(opts?: {
  projectHubNav?: 'primary' | 'pack';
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

  const contentStudio = makeExternalPlugin({
    id: 'content-studio',
    name: '自媒体内容工作台',
    navLabel: '自媒体台',
    nav: 'primary',
    url: 'http://127.0.0.1:8766'
  });
  const projectHub = makeExternalPlugin({
    id: 'project-hub',
    name: '项目管理',
    navLabel: '项目管理',
    nav: opts?.projectHubNav ?? 'primary',
    url: 'http://127.0.0.1:8770'
  });

  const focusPack = makePackForPlugin('core-focus', '今日主焦');
  const contentPack = makePackForPlugin('content-studio', '自媒体内容工作台');
  const projectPack = makePackForPlugin('project-hub', '项目管理');

  return {
    schemaVersion: '2.0.0',
    generatedAt: new Date().toISOString(),
    isDemoFallback: false,
    spaceDir: '/tmp/keepalive-test-space',
    profile: ProfileSchema.parse({
      schemaVersion: '2.0.0',
      nickname: '阿泽',
      greeting: '早安，阿泽',
      todayInsight: '',
      bio: '',
      lifeTags: [],
      onboarding: {
        completed: true,
        cleanStartApplied: true,
        autoLaunchZeroBarrier: false,
        completedSteps: ['profile']
      }
    }),
    layout: LayoutSchema.parse({
      schemaVersion: '2.0.0',
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: ['core-focus', 'content-studio', 'project-hub'],
      bentoCards: [
        { packId: 'core-focus', cardId: 'core-focus-card', size: '2x1', order: 0 }
      ]
    }),
    activeTheme: theme,
    themes: [theme],
    packs: [focusPack, contentPack, projectPack],
    plugins: [contentStudio, projectHub],
    crossPackSynergyHints: [],
    warnings: []
  };
}

function installMockNetwork(initialSnapshot: WorkbenchSnapshot) {
  const origFetch = globalThis.fetch;
  const origWindowFetch = window.fetch;
  const origES = (window as unknown as { EventSource: unknown }).EventSource;
  let currentSnapshot = initialSnapshot;
  const healthCalls: string[] = [];

  const mockFetch: typeof fetch = async (input) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl, window.location.origin);
    const p = url.pathname;

    if (p === '/api/workbench') return Response.json(currentSnapshot);
    if (p === '/api/kb/stats') {
      return Response.json({
        totalDocuments: 3,
        totalChunks: 6,
        indexSizeBytes: 2048,
        lastSyncedAt: null,
        lastOccurredAt: null,
        byConnector: [],
        bySourceType: []
      });
    }
    if (p === '/api/kb/recent') return Response.json({ ok: true, documents: [] });
    if (p === '/api/kb/search') return Response.json({ ok: true, query: '', total: 0, hits: [] });
    if (p === '/api/kb/semantic/status') {
      return Response.json({
        enabled: false,
        presetId: 'embeddinggemma-300m',
        mirror: 'auto',
        autoIndexOnSync: false,
        excludedConnectors: [],
        state: 'disabled',
        modelCached: false,
        modelLoaded: false,
        embeddedChunks: 0,
        totalChunks: 0,
        pendingChunks: 0,
        coveragePercent: 0,
        activeModelId: '',
        activeDims: 0,
        cacheDir: '',
        lastIndexedAt: null,
        lastError: null,
        presets: []
      });
    }
    if (p === '/api/connectors') {
      return Response.json({
        ok: true,
        connectors: [],
        healthSummary: {
          totalConnectors: 0,
          configuredCount: 0,
          enabledCount: 0,
          healthyCount: 0,
          errorCount: 0,
          totalSyncedDocs: 0,
          connectors: []
        }
      });
    }
    if (p === '/api/sync/feishu/status') {
      return Response.json({
        ok: true,
        configured: false,
        authorized: false,
        inFlight: false,
        config: {
          enabled: false,
          appId: '',
          folderName: 'C-Zero',
          planQuotaGb: 15,
          autoSync: true,
          autoSyncDebounceMs: 4000,
          autoRefreshToken: true,
          syncScopes: { core: true, chatSessions: true, vault: true, encryptedSecrets: true, kbSources: false }
        },
        token: { state: 'unconfigured', accessTokenRemainingSeconds: 0 },
        sync: { state: 'idle', isDirty: false, conflict: null, lastSyncAt: null },
        storage: { syncedBytes: 0, quotaBytes: 15 * 1024 ** 3, fileCount: 0, files: [] }
      });
    }
    if (p === '/api/updater/status') return Response.json({ ok: true, canMutate: false, status: null });
    if (p === '/api/member/status') return Response.json({ ok: true, canMutate: false, status: { authenticated: false, user: null } });
    if (p === '/api/desk-preferences') return Response.json({ ok: true, sidebarChecklists: null });
    if (p === '/api/weather') return Response.json({ ok: true, weather: null });
    if (p === '/api/chat/sessions') return Response.json({ ok: true, sessions: [] });
    if (p.startsWith('/api/plugins/') && p.endsWith('/health')) {
      const pluginId = p.split('/')[3] ?? 'unknown';
      healthCalls.push(pluginId);
      return Response.json({
        ok: true,
        pluginId,
        online: true,
        kind: 'remote-url',
        latencyMs: 9,
        checkedAt: new Date().toISOString(),
        message: '外部服务在线'
      });
    }
    return Response.json({ ok: true });
  };

  globalThis.fetch = mockFetch;
  window.fetch = mockFetch;
  (window as unknown as { EventSource: unknown }).EventSource = MockEventSource;

  return {
    healthCalls,
    setSnapshot(next: WorkbenchSnapshot) {
      currentSnapshot = next;
    },
    restore: () => {
      globalThis.fetch = origFetch;
      window.fetch = origWindowFetch;
      (window as unknown as { EventSource: unknown }).EventSource = origES;
    }
  };
}

let restoreNet: (() => void) | null = null;

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  resetV2ApiCache();
});

afterEach(() => {
  cleanup();
  restoreNet?.();
  restoreNet = null;
  window.history.replaceState(null, '', '/');
  resetV2ApiCache();
  vi.restoreAllMocks();
});

describe('Plugin & Cabin Keep-Alive Preservation', () => {
  it('keeps both external plugin iframes mounted without reloading when switching between them and other cabins', async () => {
    const snap = await buildSnapshotWithTwoExternalPlugins({ projectHubNav: 'primary' });
    const net = installMockNetwork(snap);
    restoreNet = net.restore;

    const { container } = render(<App />);
    const nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });

    // Visit first external plugin (content-studio)
    fireEvent.click(within(nav).getByRole('tab', { name: '自媒体台' }));
    const studioFrame = (await screen.findByTitle('自媒体内容工作台 外部工作区')) as HTMLIFrameElement;
    expect(studioFrame).toBeVisible();
    await waitFor(() => expect(net.healthCalls).toEqual(['content-studio']));

    // Switch to second external plugin (project-hub)
    fireEvent.click(within(nav).getByRole('tab', { name: '项目管理' }));
    const projectFrame = (await screen.findByTitle('项目管理 外部工作区')) as HTMLIFrameElement;
    expect(projectFrame).toBeVisible();
    expect(studioFrame.isConnected).toBe(true);
    expect(studioFrame).not.toBeVisible();
    await waitFor(() => expect(net.healthCalls).toEqual(['content-studio', 'project-hub']));

    // Verify append-only DOM order so sibling nodes never shift/reparent iframes
    const orderBefore = Array.from(container.querySelectorAll('[data-keepalive-cabin]')).map((el) =>
      el.getAttribute('data-keepalive-cabin')
    );
    expect(orderBefore).toEqual(['desk', 'plugin:content-studio', 'plugin:project-hub']);

    // Switch to Knowledge cabin, then back to content-studio, then back to project-hub
    fireEvent.click(within(nav).getByRole('tab', { name: '知识库' }));
    expect(projectFrame.isConnected).toBe(true);
    expect(projectFrame).not.toBeVisible();

    fireEvent.click(within(nav).getByRole('tab', { name: '自媒体台' }));
    expect(screen.getByTitle('自媒体内容工作台 外部工作区')).toBe(studioFrame);
    expect(studioFrame).toBeVisible();

    fireEvent.click(within(nav).getByRole('tab', { name: '项目管理' }));
    expect(screen.getByTitle('项目管理 外部工作区')).toBe(projectFrame);
    expect(projectFrame).toBeVisible();

    // Neither external plugin re-ran mount health check or remounted its iframe
    expect(net.healthCalls).toEqual(['content-studio', 'project-hub']);
    const orderAfter = Array.from(container.querySelectorAll('[data-keepalive-cabin]')).map((el) =>
      el.getAttribute('data-keepalive-cabin')
    );
    expect(orderAfter).toEqual(['desk', 'plugin:content-studio', 'plugin:project-hub', 'knowledge']);
  });

  it('preserves window scroll position per cabin when switching away and back', async () => {
    const snap = await buildSnapshotWithTwoExternalPlugins({ projectHubNav: 'primary' });
    restoreNet = installMockNetwork(snap).restore;

    let simulatedScrollY = 0;
    const origScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY');
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => simulatedScrollY
    });
    const scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation((arg: unknown) => {
      if (typeof arg === 'object' && arg !== null && 'top' in arg) {
        simulatedScrollY = Number((arg as { top?: number }).top ?? 0);
      }
    });

    try {
      render(<App />);
      const nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });

      // Scroll down on Desk
      simulatedScrollY = 480;
      fireEvent.scroll(window);

      // Navigate to content-studio -> scrolls to saved position (0)
      fireEvent.click(within(nav).getByRole('tab', { name: '自媒体台' }));
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 0, behavior: 'instant' });
      expect(simulatedScrollY).toBe(0);

      // Return to Desk -> restores 480px immediately
      fireEvent.click(within(nav).getByRole('tab', { name: '工作台' }));
      expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 480, behavior: 'instant' });
      expect(simulatedScrollY).toBe(480);
    } finally {
      if (origScrollY) Object.defineProperty(window, 'scrollY', origScrollY);
      else Reflect.deleteProperty(window, 'scrollY');
    }
  });

  it('keeps external iframe mounted without reload when toggling between workspace and 摘要卡片 inside PluginWorkspaceHost', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true, online: true, latencyMs: 7 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    const plugin = makeExternalPlugin({
      id: 'content-studio',
      name: '自媒体内容工作台',
      navLabel: '自媒体台',
      nav: 'primary',
      url: 'http://127.0.0.1:8766'
    });
    const pack = makePackForPlugin('content-studio', '自媒体内容工作台');

    const { container } = render(
      <PluginWorkspaceHost plugin={plugin} pack={pack} variant="cabin" toolsPopoverId="plugin-tools-cs" />
    );

    const frame = (await screen.findByTitle('自媒体内容工作台 外部工作区')) as HTMLIFrameElement;
    expect(frame).toBeVisible();

    fireEvent.click(screen.getByRole('tab', { name: /摘要卡片/ }));
    expect(container.querySelector('.cz-plugin-cards-view')).toBeInTheDocument();
    expect(frame.isConnected).toBe(true);
    expect(frame).not.toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '返回自媒体台' }));
    expect(screen.getByTitle('自媒体内容工作台 外部工作区')).toBe(frame);
    expect(frame).toBeVisible();
  });

  it('keeps external plugins mounted in DeepCabinDrawer across pack switches and close/reopen, and evicts cleanly on full-screen promotion', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true, online: true, latencyMs: 6 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    const projectPlugin = makeExternalPlugin({
      id: 'project-hub',
      name: '项目管理',
      navLabel: '项目管理',
      nav: 'pack',
      url: 'http://127.0.0.1:8770'
    });
    const projectPack = makePackForPlugin('project-hub', '项目管理');
    const focusPack = makePackForPlugin('core-focus', '今日主焦');

    const { rerender, container } = render(
      <DeepCabinDrawer
        pack={projectPack}
        plugin={projectPlugin}
        allPacks={[projectPack, focusPack]}
        allPlugins={[projectPlugin]}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
      />
    );

    const drawerFrame = (await screen.findByTitle('项目管理 外部工作区')) as HTMLIFrameElement;
    expect(drawerFrame).toBeVisible();

    // Switch to another pack inside the drawer -> project-hub iframe stays alive & hidden
    rerender(
      <DeepCabinDrawer
        pack={focusPack}
        plugin={null}
        allPacks={[projectPack, focusPack]}
        allPlugins={[projectPlugin]}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
      />
    );
    expect(screen.getByRole('dialog', { name: '今日主焦深度分舱' })).toBeInTheDocument();
    expect(drawerFrame.isConnected).toBe(true);
    expect(drawerFrame).not.toBeVisible();

    // Close drawer -> no dialog/overlay in DOM, yet project-hub iframe stays parked & connected
    rerender(
      <DeepCabinDrawer
        pack={null}
        plugin={null}
        allPacks={[projectPack, focusPack]}
        allPlugins={[projectPlugin]}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(container.querySelector('.cabin-overlay')).toBeNull();
    expect(drawerFrame.isConnected).toBe(true);
    expect(drawerFrame).not.toBeVisible();

    // Reopen project-hub -> exact same iframe restored immediately
    rerender(
      <DeepCabinDrawer
        pack={projectPack}
        plugin={projectPlugin}
        allPacks={[projectPack, focusPack]}
        allPlugins={[projectPlugin]}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
      />
    );
    expect(screen.getByTitle('项目管理 外部工作区')).toBe(drawerFrame);
    expect(drawerFrame).toBeVisible();

    // Promote to full-screen -> drawer copy is evicted so no duplicate iframe exists
    rerender(
      <DeepCabinDrawer
        pack={null}
        plugin={null}
        allPacks={[projectPack, focusPack]}
        allPlugins={[projectPlugin]}
        activeFullScreenPluginId="project-hub"
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
      />
    );
    expect(drawerFrame.isConnected).toBe(false);
  });

  it('returns to the live full-screen plugin cabin when clicking a promoted pack-nav plugin in sidebar', async () => {
    const snap = await buildSnapshotWithTwoExternalPlugins({ projectHubNav: 'pack' });
    restoreNet = installMockNetwork(snap).restore;

    render(<App />);
    const nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });

    // Open project-hub from "我的板块" -> drawer opens
    fireEvent.click(screen.getByRole('button', { name: /项目管理，1 张卡片/ }));
    expect(await screen.findByTitle('项目管理 外部工作区')).toBeVisible();

    // Promote project-hub to full screen
    fireEvent.click(screen.getByRole('button', { name: '全屏打开' }));
    const fullScreenFrame = (await screen.findByTitle('项目管理 外部工作区')) as HTMLIFrameElement;
    expect(fullScreenFrame).toBeVisible();
    expect(screen.queryByRole('dialog', { name: '项目管理深度分舱' })).toBeNull();

    // Switch to content-studio (primary nav)
    fireEvent.click(within(nav).getByRole('tab', { name: '自媒体台' }));
    expect(await screen.findByTitle('自媒体内容工作台 外部工作区')).toBeVisible();
    expect(fullScreenFrame.isConnected).toBe(true);
    expect(fullScreenFrame).not.toBeVisible();

    // Click project-hub in "我的板块" -> jumps directly back to live full-screen project-hub without reload
    fireEvent.click(screen.getByRole('button', { name: /项目管理，1 张卡片/ }));
    expect(screen.getByTitle('项目管理 外部工作区')).toBe(fullScreenFrame);
    expect(fullScreenFrame).toBeVisible();
    expect(screen.queryByRole('dialog', { name: '项目管理深度分舱' })).toBeNull();
  });

  it('wipes VaultCabin plaintext secrets when inactive while preserving filters, and re-hydrates on return', async () => {
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    let entriesFetches = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/vault/status') {
        return new Response(
          JSON.stringify({
            ok: true,
            initialized: true,
            unlocked: true,
            autoLockMinutes: 10,
            expiresAt,
            remainingSeconds: 600,
            loopbackOnly: true,
            aiIsolated: true,
            entryCount: 1
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/vault/entries')) {
        entriesFetches += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            entries: [
              {
                id: 'sec-1',
                title: 'Prod API Token',
                category: 'api-key',
                tags: [],
                favorite: false,
                hasNotes: false,
                maskedPreview: '••••••9999',
                secretValue: 'sk-super-secret-9999',
                createdAt: '2027-01-01T00:00:00.000Z',
                updatedAt: '2027-01-01T00:00:00.000Z'
              }
            ],
            total: 1,
            expiresAt
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const { rerender } = render(
      <VaultCabin sessionToken="tok-1" isActive={true} onSessionTokenChange={() => undefined} />
    );

    expect(await screen.findByText('sk-super-secret-9999')).toBeInTheDocument();
    const searchInput = screen.getByPlaceholderText(/搜索/) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'Prod' } });
    expect(searchInput.value).toBe('Prod');

    // Switch away -> plaintext secret is immediately wiped from DOM, search filter preserved
    rerender(
      <VaultCabin sessionToken="tok-1" isActive={false} onSessionTokenChange={() => undefined} />
    );
    await waitFor(() => expect(screen.queryByText('sk-super-secret-9999')).toBeNull());
    expect(searchInput.value).toBe('Prod');

    // Switch back -> secrets transparently re-hydrate with search filter intact
    rerender(
      <VaultCabin sessionToken="tok-1" isActive={true} onSessionTokenChange={() => undefined} />
    );
    expect(await screen.findByText('sk-super-secret-9999')).toBeInTheDocument();
    expect(searchInput.value).toBe('Prod');
    expect(entriesFetches).toBeGreaterThanOrEqual(2);
  });

  it('hides MemoWorkspace document.body portal and suspends global Cmd+S shortcut when inactive, then restores draft on return', async () => {
    const onMutateCard = vi.fn().mockResolvedValue(undefined);
    const memoPlugin = makeExternalPlugin({
      id: 'core-memo',
      name: '备忘录',
      navLabel: '备忘录',
      nav: 'pack',
      url: 'http://127.0.0.1:4310'
    });
    memoPlugin.effectiveWorkspace = {
      kind: 'builtin',
      builtinKey: 'memo-board',
      useProxy: false,
      allowPopups: true,
      allowForms: true,
      allowDownloads: true
    };
    const memoPack: ResolvedPack = {
      source: 'official',
      manifest: PackManifestSchema.parse({
        id: 'core-memo',
        name: '备忘录',
        category: 'official',
        icon: 'note',
        accentToken: 'plum',
        description: '备忘录',
        cards: [
          {
            id: 'memo-list',
            title: '备忘录',
            mold: 'gallery-shelf',
            dataFile: 'memo-list.json',
            defaultSize: '1x1',
            homeFeatured: true
          }
        ]
      }),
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

    const { rerender } = render(
      <MemoWorkspace plugin={memoPlugin} pack={memoPack} isActive={true} onMutateCard={onMutateCard} />
    );

    // Open create modal and type draft text
    fireEvent.click(screen.getByRole('button', { name: /新建备忘/ }));
    const titleInput = await screen.findByPlaceholderText(/下午三点给客户发报价/);
    fireEvent.change(titleInput, { target: { value: '未保存的备忘草稿' } });
    expect((titleInput as HTMLInputElement).value).toBe('未保存的备忘草稿');

    // Switch away -> portal is hidden from document.body
    rerender(
      <MemoWorkspace plugin={memoPlugin} pack={memoPack} isActive={false} onMutateCard={onMutateCard} />
    );
    expect(screen.queryByPlaceholderText(/下午三点给客户发报价/)).toBeNull();

    // Pressing Escape/Cmd+S while inactive must NOT affect MemoWorkspace
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
      fireEvent.keyDown(window, { key: 's', metaKey: true });
    });
    expect(onMutateCard).not.toHaveBeenCalled();

    // Switch back -> portal reappears with the exact unsaved draft intact
    rerender(
      <MemoWorkspace plugin={memoPlugin} pack={memoPack} isActive={true} onMutateCard={onMutateCard} />
    );
    const restoredInput = (await screen.findByPlaceholderText(/下午三点给客户发报价/)) as HTMLInputElement;
    expect(restoredInput.value).toBe('未保存的备忘草稿');
  });

  it('evicts and unmounts a previously cached plugin immediately when it becomes disabled', async () => {
    const snap = await buildSnapshotWithTwoExternalPlugins({ projectHubNav: 'primary' });
    const net = installMockNetwork(snap);
    restoreNet = net.restore;

    render(<App />);
    const nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });

    fireEvent.click(within(nav).getByRole('tab', { name: '自媒体台' }));
    const studioFrame = (await screen.findByTitle('自媒体内容工作台 外部工作区')) as HTMLIFrameElement;
    expect(studioFrame.isConnected).toBe(true);

    // Switch away to Desk -> studioFrame stays cached
    fireEvent.click(within(nav).getByRole('tab', { name: '工作台' }));
    expect(studioFrame.isConnected).toBe(true);

    // Disable content-studio in snapshot and trigger a workbench refresh (via hash + reload event / SSE)
    const disabledSnap: WorkbenchSnapshot = {
      ...snap,
      plugins: (snap.plugins ?? []).map((p) =>
        p.id === 'content-studio' ? { ...p, enabled: false } : p
      )
    };
    net.setSnapshot(disabledSnap);

    // Trigger refresh by opening PackManager or dispatching visibility/focus; easiest is via hash to disabled plugin then verifying recovery card
    // Actually trigger workbench refresh via custom event or PackManager toggle: simulate navigating to plugin:content-studio after disabling in snapshot
    // Use PluginManager's built-in refresh hook by opening PackManager and closing? Better: trigger window focus or directly check disabled snapshot reload
    // Let's toggle via PackManager switch API so App calls refresh()!
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/plugins/content-studio') && init?.method === 'PATCH') {
        return Response.json({ ok: true, plugin: disabledSnap.plugins![0] });
      }
      return origFetch(input, init);
    }) as typeof fetch;
    window.fetch = globalThis.fetch;

    const sidebar = within(screen.getByRole('complementary', { name: '工作台侧边栏' }));
    fireEvent.click(sidebar.getByRole('button', { name: '插件管理' }));
    const manager = await screen.findByRole('dialog', { name: '插件管理' });
    const studioSwitch = within(manager).getByRole('switch', { name: /自媒体内容工作台/ });
    fireEvent.click(studioSwitch);

    await waitFor(() => {
      expect(studioFrame.isConnected).toBe(false);
    });
  });
});
