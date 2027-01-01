// @vitest-environment jsdom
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
import type { WorkbenchSnapshot } from '../core/schema/workbench.js';
import { App } from '../core/web/src/App.js';
import { resetV2ApiCache } from '../core/web/src/hooks/useV2Api.js';
import {
  parseHashRoute,
  serializeHashRoute
} from '../core/web/src/utils/hashRoute.js';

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

async function buildHashTestSnapshot(): Promise<WorkbenchSnapshot> {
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
    name: '灵感速记',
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

  const vaultPluginManifest = PluginManifestSchema.parse({
    schemaVersion: '2.0.0',
    id: 'core-vault',
    name: '密钥库',
    icon: 'vault',
    accentToken: 'amber',
    description: '本地 AES-256-GCM 加密保存账号密码与 API 密钥，与记账本共用主密码，物理隔离对 AI 不可读。',
    category: 'core',
    slots: {
      nav: 'primary',
      navLabel: '密钥库',
      navOrder: 4,
      workspace: {
        kind: 'builtin',
        builtinKey: 'local-vault'
      },
      bentoCards: [],
      kb: {
        enabled: false,
        defaultSourceType: 'vault',
        defaultTags: []
      },
      settingsSchema: [],
      quickPrompts: []
    },
    permissions: []
  });

  const vaultPlugin: ResolvedPlugin = {
    id: 'core-vault',
    source: 'official',
    category: 'core',
    enabled: true,
    manifest: vaultPluginManifest,
    effectiveNav: 'primary',
    effectiveNavLabel: '密钥库',
    effectiveWorkspace: vaultPluginManifest.slots.workspace ?? null,
    workspaceSrc: null,
    externalUrl: null,
    ingestEndpoint: '/api/plugins/core-vault/ingest',
    healthEndpoint: '/api/plugins/core-vault/health',
    hasIngestToken: false,
    cardCount: 0,
    editable: false
  };

  const ledgerPluginManifest = PluginManifestSchema.parse({
    schemaVersion: '2.0.0',
    id: 'core-ledger',
    name: '记账本',
    icon: 'finance',
    accentToken: 'teal',
    description: '本地 AES-256-GCM 加密保存个人收支账单与消费分析，与密钥库共用主密码。',
    category: 'core',
    slots: {
      nav: 'primary',
      navLabel: '记账本',
      navOrder: 5,
      workspace: {
        kind: 'builtin',
        builtinKey: 'local-ledger'
      },
      bentoCards: [
        {
          id: 'ledger-overview',
          title: '记账本概览',
          mold: 'metric-trend',
          dataFile: 'ledger-overview.json',
          defaultSize: '1x1',
          homeFeatured: true
        }
      ],
      kb: {
        enabled: false,
        defaultSourceType: 'ledger',
        defaultTags: []
      },
      settingsSchema: [],
      quickPrompts: []
    },
    permissions: []
  });

  const ledgerPlugin: ResolvedPlugin = {
    id: 'core-ledger',
    source: 'official',
    category: 'core',
    enabled: true,
    manifest: ledgerPluginManifest,
    effectiveNav: 'primary',
    effectiveNavLabel: '记账本',
    effectiveWorkspace: ledgerPluginManifest.slots.workspace ?? null,
    workspaceSrc: null,
    externalUrl: null,
    ingestEndpoint: '/api/plugins/core-ledger/ingest',
    healthEndpoint: '/api/plugins/core-ledger/health',
    hasIngestToken: false,
    cardCount: 1,
    editable: false
  };

  const customPluginManifest = PluginManifestSchema.parse({
    schemaVersion: '2.0.0',
    id: 'official-studio',
    name: '创作工作台',
    icon: '✨',
    accentToken: 'plum',
    description: '独立插件工作区',
    category: 'official',
    slots: {
      nav: 'primary',
      navLabel: '创作工作台',
      workspace: {
        kind: 'remote-url',
        url: 'http://127.0.0.1:4999',
        useProxy: false
      }
    }
  });

  const customPlugin: ResolvedPlugin = {
    id: 'official-studio',
    source: 'official',
    category: 'official',
    enabled: true,
    manifest: customPluginManifest,
    effectiveNav: 'primary',
    effectiveNavLabel: '创作工作台',
    effectiveWorkspace: customPluginManifest.slots.workspace,
    workspaceSrc: 'http://127.0.0.1:4999',
    cardCount: 0,
    hasToken: false,
    tokenMasked: '',
    settings: {},
    secretsMasked: { hasSecret: false, maskedPreview: '', keys: {} },
    ingestedDocCount: 0
  };

  return {
    schemaVersion: '2.0.0',
    generatedAt: new Date().toISOString(),
    isDemoFallback: false,
    spaceDir: '/tmp/hash-routing-space',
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
      enabledPacks: ['core-focus', 'core-inbox'],
      bentoCards: [
        { packId: 'core-focus', cardId: 'today-top3', size: '2x1', order: 0 },
        { packId: 'core-inbox', cardId: 'quick-inbox', size: '1x1', order: 1 }
      ]
    }),
    activeTheme: theme,
    themes: [theme],
    packs: [
      {
        manifest: focusManifest,
        source: 'official',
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
                  label: '今日',
                  items: [
                    { id: 't1', text: '测试 Hash 路由刷新', checked: false, priority: 'high' }
                  ]
                }
              ]
            }
          }
        ]
      },
      {
        manifest: inboxManifest,
        source: 'official',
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
              content: '随便写点想法'
            }
          }
        ]
      }
    ],
    plugins: [vaultPlugin, ledgerPlugin, customPlugin],
    crossPackSynergyHints: [],
    warnings: []
  };
}

function installMockNetwork(snapshot: WorkbenchSnapshot) {
  const origFetch = globalThis.fetch;
  const origWindowFetch = window.fetch;
  const origES = (window as unknown as { EventSource: unknown }).EventSource;

  const mockFetch: typeof fetch = async (input) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl, window.location.origin);
    const p = url.pathname;

    if (p === '/api/workbench') return Response.json(snapshot);
    if (p === '/api/kb/stats') {
      return Response.json({
        totalDocuments: 2,
        totalChunks: 4,
        indexSizeBytes: 2048,
        lastSyncedAt: null,
        lastOccurredAt: null,
        byConnector: [],
        bySourceType: []
      });
    }
    if (p === '/api/kb/recent') return Response.json({ ok: true, documents: [] });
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
    if (p === '/api/vault/status') {
      return Response.json({
        ok: true,
        initialized: true,
        unlocked: false,
        entryCount: 3,
        autoLockMinutes: 10,
        allowLanAccess: true,
        lockedByRateLimit: false
      });
    }
    if (p === '/api/vault/lan-policy') {
      return Response.json({ ok: true, allowLanAccess: true });
    }
    if (p === '/api/doctor') {
      return Response.json({
        ok: true,
        overallStatus: 'healthy',
        summary: { pass: 0, warn: 0, fail: 0 },
        generatedAt: new Date().toISOString(),
        checks: []
      });
    }
    if (p === '/api/chat/clis' || p === '/api/cli/detect') {
      return Response.json({
        ok: true,
        availableCount: 0,
        recommendedAdapter: null,
        clis: [],
        fallbackAdvice: {
          title: '未检测到本机 CLI',
          summary: '可一键复制上下文给外部客户端',
          supportedGuiClients: ['Cursor', 'WorkBuddy']
        }
      });
    }
    if (p === '/api/mcp-configs') {
      return Response.json({ ok: true, clients: [] });
    }
    if (p === '/api/agents/status') {
      return Response.json({ ok: true, agents: [], agentPreferences: {} });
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
          folderName: 'C-Zero LifeOS 工作台',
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
    if (p === '/api/notifications/status') {
      return Response.json({
        ok: true,
        status: {
          enabledChannelCount: 0,
          readyChannelCount: 0,
          config: {
            enabled: true,
            minLevel: 'info',
            quietHours: { enabled: false, start: '23:00', end: '08:00', allowUrgent: true },
            triggers: { countdown: true, connectorErrors: true, feishuSyncAlerts: true },
            channels: {
              browser: { enabled: true, toastInForeground: true, nativePopup: true },
              desktop: { enabled: false },
              feishu: { enabled: false, mode: 'webhook' },
              wecom: { enabled: false },
              dingtalk: { enabled: false },
              bark: { enabled: false },
              ntfy: { enabled: false }
            }
          },
          secrets: {},
          readiness: {},
          recentHistory: []
        }
      });
    }
    if (p === '/api/updater/status') {
      return Response.json({ ok: true, canMutate: false, status: null });
    }
    if (p.startsWith('/api/plugins/') && p.endsWith('/health')) {
      const pluginId = p.split('/')[3] ?? 'unknown';
      return Response.json({
        ok: true,
        pluginId,
        online: true,
        kind: 'remote-url',
        latencyMs: 12,
        checkedAt: new Date().toISOString(),
        message: '在线'
      });
    }
    if (p === '/api/desk-preferences') {
      return Response.json({ ok: true, sidebarChecklists: null });
    }
    if (p === '/api/weather') {
      return Response.json({ ok: true, weather: null });
    }
    if (p === '/api/chat/sessions') {
      return Response.json({ ok: true, sessions: [] });
    }
    return Response.json({ ok: true });
  };

  globalThis.fetch = mockFetch;
  window.fetch = mockFetch;
  (window as unknown as { EventSource: unknown }).EventSource = MockEventSource;

  return {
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
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-color-mode');
});

describe('hashRoute pure parser and serializer', () => {
  it('parses all cabins, aliases, anchors, plugins, pack drawers, pack manager, and overlays', () => {
    expect(parseHashRoute('')).toMatchObject({ recognized: true, hasExplicitCabin: true, cabin: 'desk' });
    expect(parseHashRoute('#')).toMatchObject({ recognized: true, hasExplicitCabin: true, cabin: 'desk' });
    expect(parseHashRoute('#/')).toMatchObject({ recognized: true, hasExplicitCabin: true, cabin: 'desk' });
    expect(parseHashRoute('#desk')).toMatchObject({ recognized: true, hasExplicitCabin: true, cabin: 'desk' });

    expect(parseHashRoute('#knowledge')).toMatchObject({ recognized: true, hasExplicitCabin: true, cabin: 'knowledge' });
    expect(parseHashRoute('#/knowledge/')).toMatchObject({ recognized: true, hasExplicitCabin: true, cabin: 'knowledge' });
    expect(parseHashRoute('#connectors')).toMatchObject({ recognized: true, hasExplicitCabin: true, cabin: 'connectors' });

    expect(parseHashRoute('#vault')).toMatchObject({
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'plugin:core-vault'
    });
    expect(parseHashRoute('#plugin/core-vault')).toMatchObject({
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'plugin:core-vault'
    });
    expect(parseHashRoute('#ledger')).toMatchObject({
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'plugin:core-ledger'
    });
    expect(parseHashRoute('#plugin/core-ledger')).toMatchObject({
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'plugin:core-ledger'
    });
    expect(parseHashRoute('#vault/bills')).toMatchObject({
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'plugin:core-ledger'
    });
    expect(parseHashRoute('#plugin/core-vault/bills')).toMatchObject({
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'plugin:core-ledger'
    });

    expect(parseHashRoute('#autopilot')).toMatchObject({ recognized: true, hasExplicitCabin: true, cabin: 'autopilot' });
    expect(parseHashRoute('#settings')).toMatchObject({ recognized: true, hasExplicitCabin: true, cabin: 'autopilot' });
    expect(parseHashRoute('#feishu-sync')).toMatchObject({
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'autopilot',
      settingsAnchor: 'feishu-sync'
    });
    expect(parseHashRoute('#notifications')).toMatchObject({
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'autopilot',
      settingsAnchor: 'notifications'
    });

    expect(parseHashRoute('#plugin/core-obsidian')).toMatchObject({
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'plugin:core-obsidian'
    });
    expect(parseHashRoute('#/plugin/official-studio')).toMatchObject({
      recognized: true,
      hasExplicitCabin: true,
      cabin: 'plugin:official-studio'
    });

    expect(parseHashRoute('#pack/core-focus')).toMatchObject({
      recognized: true,
      hasExplicitCabin: false,
      packDrawer: { packId: 'core-focus' }
    });
    expect(parseHashRoute('#pack/core-focus/today-top3')).toMatchObject({
      recognized: true,
      hasExplicitCabin: false,
      packDrawer: { packId: 'core-focus', cardId: 'today-top3' }
    });

    expect(parseHashRoute('#plugins')).toMatchObject({
      recognized: true,
      hasExplicitCabin: false,
      packManager: {}
    });
    expect(parseHashRoute('#plugins/official-studio')).toMatchObject({
      recognized: true,
      hasExplicitCabin: false,
      packManager: { targetId: 'official-studio' }
    });

    expect(parseHashRoute('#jarvis')).toMatchObject({ recognized: true, hasExplicitCabin: false, overlay: 'jarvis' });
    expect(parseHashRoute('#tour')).toMatchObject({ recognized: true, hasExplicitCabin: false, overlay: 'tour' });
    expect(parseHashRoute('#onboarding')).toMatchObject({ recognized: true, hasExplicitCabin: false, overlay: 'onboarding' });

    expect(parseHashRoute('#obs-fn-1')).toMatchObject({ recognized: false, hasExplicitCabin: false });
  });

  it('serializes route state to canonical hashes with deterministic priority', () => {
    expect(serializeHashRoute({ activeCabin: 'desk' })).toBe('');
    expect(serializeHashRoute({ activeCabin: 'knowledge' })).toBe('#knowledge');
    expect(serializeHashRoute({ activeCabin: 'connectors' })).toBe('#connectors');
    expect(serializeHashRoute({ activeCabin: 'plugin:core-vault' })).toBe('#plugin/core-vault');
    expect(serializeHashRoute({ activeCabin: 'plugin:core-ledger' })).toBe('#plugin/core-ledger');
    expect(serializeHashRoute({ activeCabin: 'autopilot' })).toBe('#autopilot');
    expect(serializeHashRoute({ activeCabin: 'autopilot', settingsAnchor: 'feishu-sync' })).toBe('#feishu-sync');
    expect(serializeHashRoute({ activeCabin: 'autopilot', settingsAnchor: 'notifications' })).toBe('#notifications');
    expect(serializeHashRoute({ activeCabin: 'plugin:core-obsidian' })).toBe('#plugin/core-obsidian');
    expect(
      serializeHashRoute({
        activeCabin: 'knowledge',
        packDrawer: { packId: 'core-focus', cardId: 'today-top3' }
      })
    ).toBe('#pack/core-focus/today-top3');
    expect(
      serializeHashRoute({
        activeCabin: 'knowledge',
        packManager: { targetId: 'official-studio' }
      })
    ).toBe('#plugins/official-studio');
  });
});

describe('App hash routing persistence across browser refresh and history navigation', () => {
  it('syncs every cabin, plugin, pack drawer, and pack manager to window.location.hash and preserves the exact page after refresh', async () => {
    const snap = await buildHashTestSnapshot();
    restoreNet = installMockNetwork(snap).restore;

    let view = render(<App />);
    const nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(window.location.hash).toBe('');

    // 1. Knowledge cabin -> refresh stays on Knowledge
    fireEvent.click(within(nav).getByRole('tab', { name: '知识库' }));
    expect(window.location.hash).toBe('#knowledge');
    expect(within(nav).getByRole('tab', { name: '知识库', selected: true })).toBeTruthy();

    view.unmount();
    view = render(<App />);
    const navAfterKnowledgeReload = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(window.location.hash).toBe('#knowledge');
    expect(
      within(navAfterKnowledgeReload).getByRole('tab', { name: '知识库', selected: true })
    ).toBeTruthy();

    // 2. Connectors cabin -> refresh stays on Connectors
    fireEvent.click(within(navAfterKnowledgeReload).getByRole('tab', { name: '连接器' }));
    expect(window.location.hash).toBe('#connectors');

    view.unmount();
    view = render(<App />);
    const navAfterConnReload = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(
      within(navAfterConnReload).getByRole('tab', { name: '连接器', selected: true })
    ).toBeTruthy();

    // 3. Vault core plugin cabin -> refresh stays on Vault
    fireEvent.click(within(navAfterConnReload).getByRole('tab', { name: '密钥库' }));
    expect(window.location.hash).toBe('#plugin/core-vault');

    view.unmount();
    view = render(<App />);
    const navAfterVaultReload = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(
      within(navAfterVaultReload).getByRole('tab', { name: '密钥库', selected: true })
    ).toBeTruthy();

    // 4. Settings (Autopilot) cabin via profile menu -> refresh stays on Settings
    expect(within(navAfterVaultReload).queryByRole('tab', { name: '设置' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '个人菜单' }));
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    expect(window.location.hash).toBe('#autopilot');

    view.unmount();
    view = render(<App />);
    const navAfterSettingsReload = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(navAfterSettingsReload.getAttribute('data-has-active')).toBe('false');
    expect(await screen.findByRole('heading', { name: '工作台设置' })).toBeTruthy();

    // 5. Primary Plugin cabin -> refresh stays on Plugin workspace
    fireEvent.click(within(navAfterSettingsReload).getByRole('tab', { name: '创作工作台' }));
    expect(window.location.hash).toBe('#plugin/official-studio');

    view.unmount();
    view = render(<App />);
    const navAfterPluginReload = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(
      within(navAfterPluginReload).getByRole('tab', { name: '创作工作台', selected: true })
    ).toBeTruthy();
    expect(screen.getByRole('region', { name: '创作工作台板块工作区' })).toBeTruthy();

    // 6. Pack Manager drawer -> refresh keeps Pack Manager open
    const sidebar = within(screen.getByRole('complementary', { name: '工作台侧边栏' }));
    fireEvent.click(sidebar.getByRole('button', { name: '插件管理' }));
    expect(window.location.hash).toBe('#plugins');
    expect(screen.getByRole('dialog', { name: '插件管理' })).toBeTruthy();

    view.unmount();
    view = render(<App />);
    expect(await screen.findByRole('dialog', { name: '插件管理' })).toBeTruthy();
    expect(window.location.hash).toBe('#plugins');

    // Close Pack Manager -> returns to Desk (clean empty hash)
    fireEvent.click(screen.getByRole('button', { name: '关闭插件管理' }));
    expect(screen.queryByRole('dialog', { name: '插件管理' })).toBeNull();
    expect(window.location.hash).toBe('');

    // 7. DeepCabinDrawer (我的板块) -> refresh stays on the exact pack drawer
    fireEvent.click(screen.getByRole('button', { name: /今日主焦，1 张卡片/ }));
    expect(window.location.hash).toBe('#pack/core-focus');
    expect(screen.getByRole('dialog', { name: '今日主焦深度分舱' })).toBeTruthy();

    view.unmount();
    view = render(<App />);
    expect(await screen.findByRole('dialog', { name: '今日主焦深度分舱' })).toBeTruthy();
    expect(window.location.hash).toBe('#pack/core-focus');

    // Closing DeepCabinDrawer returns to Desk with empty hash
    fireEvent.click(screen.getByRole('button', { name: '关闭分舱' }));
    expect(screen.queryByRole('dialog', { name: '今日主焦深度分舱' })).toBeNull();
    expect(window.location.hash).toBe('');
  });

  it('responds to hashchange and popstate navigation (including returning to Desk), ignores unknown anchors, and cleans invalid pack routes', async () => {
    const snap = await buildHashTestSnapshot();
    restoreNet = installMockNetwork(snap).restore;

    render(<App />);
    const nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });

    // Navigate via hashchange to #knowledge
    act(() => {
      window.history.pushState(null, '', '/#knowledge');
      window.dispatchEvent(new Event('popstate'));
    });
    expect(within(nav).getByRole('tab', { name: '知识库', selected: true })).toBeTruthy();

    // Foreign in-page anchor (e.g. Obsidian footnote #obs-fn-1) must NOT kick user back to Desk
    act(() => {
      window.history.replaceState(null, '', '/#obs-fn-1');
      window.dispatchEvent(new Event('hashchange'));
    });
    expect(within(nav).getByRole('tab', { name: '知识库', selected: true })).toBeTruthy();

    // Opening #jarvis over #knowledge and pressing Escape restores #knowledge instead of clearing to ''
    act(() => {
      window.history.replaceState(null, '', '/#jarvis');
      window.dispatchEvent(new Event('hashchange'));
    });
    expect(await screen.findByRole('dialog', { name: '贾维斯指挥对话舱' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '贾维斯指挥对话舱' })).toBeNull();
    });
    expect(window.location.hash).toBe('#knowledge');
    expect(within(nav).getByRole('tab', { name: '知识库', selected: true })).toBeTruthy();

    // Back to root '' restores Desk cabin
    act(() => {
      window.history.replaceState(null, '', '/');
      window.dispatchEvent(new Event('popstate'));
    });
    expect(within(nav).getByRole('tab', { name: '工作台', selected: true })).toBeTruthy();

    // Invalid / disabled #pack/non-existent is gracefully cleared back to clean Desk hash
    cleanup();
    window.history.replaceState(null, '', '/#pack/non-existent');
    render(<App />);
    await screen.findByRole('tablist', { name: '四大工作舱导航' });
    await waitFor(() => {
      expect(window.location.hash).toBe('');
    });
    expect(screen.queryByRole('dialog', { name: /深度分舱/ })).toBeNull();
  });

  it('preserves #feishu-sync, #notifications, and #vault/bills across refreshes and normalizes alias hashes', async () => {
    const snap = await buildHashTestSnapshot();
    restoreNet = installMockNetwork(snap).restore;

    // #feishu-sync stays in Settings with #feishu-sync hash intact
    window.history.replaceState(null, '', '/#feishu-sync');
    let view = render(<App />);
    let nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(nav.getAttribute('data-has-active')).toBe('false');
    expect(await screen.findByRole('heading', { name: '工作台设置' })).toBeTruthy();
    expect(window.location.hash).toBe('#feishu-sync');

    // #notifications stays in Settings with #notifications hash intact
    view.unmount();
    window.history.replaceState(null, '', '/#notifications');
    view = render(<App />);
    nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(nav.getAttribute('data-has-active')).toBe('false');
    expect(await screen.findByRole('heading', { name: '工作台设置' })).toBeTruthy();
    expect(window.location.hash).toBe('#notifications');
    expect(await screen.findByRole('tabpanel', { name: '浏览器通知配置' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: '飞书云空间同步' })).toBeNull();

    // Legacy #vault/bills and #ledger aliases navigate to 记账本 and normalize cleanly to #plugin/core-ledger
    view.unmount();
    window.history.replaceState(null, '', '/#vault/bills');
    view = render(<App />);
    nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(within(nav).getByRole('tab', { name: '记账本', selected: true })).toBeTruthy();
    expect(window.location.hash).toBe('#plugin/core-ledger');

    view.unmount();
    window.history.replaceState(null, '', '/#ledger');
    view = render(<App />);
    nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(within(nav).getByRole('tab', { name: '记账本', selected: true })).toBeTruthy();
    expect(window.location.hash).toBe('#plugin/core-ledger');

    // Alias #vault normalizes cleanly to #plugin/core-vault
    view.unmount();
    window.history.replaceState(null, '', '/#vault');
    view = render(<App />);
    nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(within(nav).getByRole('tab', { name: '密钥库', selected: true })).toBeTruthy();
    expect(window.location.hash).toBe('#plugin/core-vault');

    // Alias #/knowledge normalizes cleanly to #knowledge
    view.unmount();
    window.history.replaceState(null, '', '/#/knowledge');
    view = render(<App />);
    nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(within(nav).getByRole('tab', { name: '知识库', selected: true })).toBeTruthy();
    expect(window.location.hash).toBe('#knowledge');
  });

  it('hides 密钥库 from navigation when core-vault plugin is disabled and offers one-click recovery on #vault', async () => {
    const snap = await buildHashTestSnapshot();
    const disabledSnap: WorkbenchSnapshot = {
      ...snap,
      plugins: (snap.plugins ?? []).map((p) =>
        p.id === 'core-vault' ? { ...p, enabled: false } : p
      )
    };
    restoreNet = installMockNetwork(disabledSnap).restore;

    window.history.replaceState(null, '', '/#vault');
    render(<App />);
    const nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(within(nav).queryByRole('tab', { name: '密钥库' })).toBeNull();
    expect(within(nav).getByRole('tab', { name: '记账本' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /板块「密钥库」未开启/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: '立即开启「密钥库」' })).toBeTruthy();
  });

  it('hides 记账本 from navigation when core-ledger plugin is disabled while keeping 密钥库 visible and offering recovery on #ledger', async () => {
    const snap = await buildHashTestSnapshot();
    const disabledSnap: WorkbenchSnapshot = {
      ...snap,
      plugins: (snap.plugins ?? []).map((p) =>
        p.id === 'core-ledger' ? { ...p, enabled: false } : p
      )
    };
    restoreNet = installMockNetwork(disabledSnap).restore;

    window.history.replaceState(null, '', '/#ledger');
    render(<App />);
    const nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    expect(within(nav).queryByRole('tab', { name: '记账本' })).toBeNull();
    expect(within(nav).getByRole('tab', { name: '密钥库' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /板块「记账本」未开启/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: '立即开启「记账本」' })).toBeTruthy();
  });
});
