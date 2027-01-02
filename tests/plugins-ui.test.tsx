// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolvePluginAiWritePrompts,
  resolvePluginQuickPrompts
} from '../core/prompts/plugin-ai-prompts.js';
import {
  PluginManifestSchema,
  pluginToPackManifest,
  resolveRepoRoot
} from '../core/schema/index.js';
import type { Layout } from '../core/schema/layout.js';
import type { ResolvedPlugin } from '../core/schema/plugin.js';
import type { Profile } from '../core/schema/profile.js';
import type { ResolvedPack } from '../core/schema/workbench.js';
import { DeepCabinDrawer } from '../core/web/src/components/DeepCabinDrawer.js';
import { JarvisChatDrawer } from '../core/web/src/components/JarvisChatDrawer.js';
import { PackManagerDrawer } from '../core/web/src/components/PackManagerDrawer.js';
import { PluginWorkspaceHost } from '../core/web/src/components/PluginWorkspaceHost.js';
import { TopBar } from '../core/web/src/components/TopBar.js';
import {
  PLUGIN_HOST_BRIDGE_PROTOCOL,
  handlePluginBridgeRequest,
  isLanLoopbackRemoteMismatch
} from '../core/web/src/utils/pluginHostBridge.js';

function makeRemotePlugin(overrides?: Partial<ResolvedPlugin>): ResolvedPlugin {
  return {
    id: 'creator-studio',
    source: 'registered',
    category: 'plugin',
    enabled: true,
    manifest: {
      schemaVersion: '2.0.0',
      id: 'creator-studio',
      name: '自媒体运营台',
      version: '1.0.0',
      category: 'plugin',
      icon: 'cinema',
      accentToken: 'coral',
      description: '外部自媒体运营系统',
      crossPackLinks: [],
      connectorRefs: [],
      slots: {
        nav: 'primary',
        navLabel: '自媒体运营',
        navOrder: 10,
        workspace: {
          kind: 'remote-url',
          url: 'http://127.0.0.1:5200',
          healthUrl: '/health',
          useProxy: false,
          offlineHint: '请先启动本地 5200 端口服务',
          allowPopups: true,
          allowForms: true,
          allowDownloads: true
        },
        bentoCards: [
          {
            id: 'publish-queue',
            title: '本周发布排期',
            mold: 'checklist-card',
            dataFile: 'publish-queue.json',
            defaultSize: '2x1',
            homeFeatured: true
          }
        ],
        settingsSchema: [],
        quickPrompts: []
      },
      permissions: ['cards:write:self', 'kb:write:self']
    },
    effectiveNav: 'primary',
    effectiveNavLabel: '自媒体运营',
    effectiveWorkspace: {
      kind: 'remote-url',
      url: 'http://127.0.0.1:5200',
      healthUrl: '/health',
      useProxy: false,
      offlineHint: '请先启动本地 5200 端口服务',
      allowPopups: true,
      allowForms: true,
      allowDownloads: true
    },
    workspaceSrc: 'http://127.0.0.1:5200',
    externalUrl: 'http://127.0.0.1:5200',
    ingestEndpoint: '/api/plugins/creator-studio/ingest',
    healthEndpoint: '/api/plugins/creator-studio/health',
    hasIngestToken: true,
    ingestTokenPreview: 'czp_1234••••abcd',
    cardCount: 1,
    editable: true,
    ...overrides
  };
}

function makeLocalBundlePlugin(): ResolvedPlugin {
  return {
    id: 'local-clipper',
    source: 'installed',
    category: 'plugin',
    enabled: true,
    manifest: {
      schemaVersion: '2.0.0',
      id: 'local-clipper',
      name: '本地剪藏',
      version: '1.0.0',
      category: 'plugin',
      icon: 'craft',
      accentToken: 'teal',
      description: '本地静态扩展包',
      crossPackLinks: [],
      connectorRefs: [],
      slots: {
        nav: 'pack',
        navOrder: 50,
        workspace: {
          kind: 'local-bundle',
          bundleEntry: 'web/index.html',
          useProxy: false,
          allowPopups: true,
          allowForms: true,
          allowDownloads: true
        },
        bentoCards: [],
        settingsSchema: [],
        quickPrompts: []
      },
      permissions: ['cards:write:self', 'kb:write:self']
    },
    effectiveNav: 'pack',
    effectiveNavLabel: '本地剪藏',
    effectiveWorkspace: {
      kind: 'local-bundle',
      bundleEntry: 'web/index.html',
      useProxy: false,
      allowPopups: true,
      allowForms: true,
      allowDownloads: true
    },
    workspaceSrc: '/api/plugins/local-clipper/assets/web/index.html',
    externalUrl: null,
    ingestEndpoint: '/api/plugins/local-clipper/ingest',
    healthEndpoint: '/api/plugins/local-clipper/health',
    hasIngestToken: false,
    cardCount: 0,
    editable: false
  };
}

const SAMPLE_PROFILE: Profile = {
  schemaVersion: '2.0.0',
  nickname: '测试用户',
  greeting: '你好，测试用户',
  bio: '',
  lifeTags: [],
  preferences: {
    locale: 'zh-CN',
    timezone: 'Asia/Shanghai',
    currencySymbol: '¥',
    weekStartsOn: 'monday'
  },
  crossPackConstraints: {
    dietaryRestrictions: [],
    hasPets: false,
    petNames: []
  }
};

const SAMPLE_LAYOUT: Layout = {
  schemaVersion: '2.0.0',
  activeTheme: 'czero-editorial',
  colorMode: 'light',
  enabledPacks: ['core-focus'],
  bentoCards: [],
  packOverrides: {}
};

const SAMPLE_PACK: ResolvedPack = {
  manifest: {
    schemaVersion: '1.0.0',
    id: 'core-focus',
    name: '今日主焦',
    category: 'core',
    icon: 'calendar',
    accentToken: 'coral',
    description: '专注今天的三件要事',
    crossPackLinks: [],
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
  },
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
        groups: [{ id: 'g1', label: '今日', items: [] }]
      }
    }
  ]
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Plugin Slot UI (Dynamic Nav, Workspace Host & Registration Manager)', () => {
  it('mounts primary-nav plugins into TopBar navigation tabs and 0-card pack plugins into sidebar packs', () => {
    const onChangeCabin = vi.fn();
    const onSelectPlugin = vi.fn();
    const primaryPlugin = makeRemotePlugin();
    const packPlugin = makeLocalBundlePlugin();
    const primaryPack: ResolvedPack = {
      ...SAMPLE_PACK,
      source: 'plugin',
      manifest: { ...SAMPLE_PACK.manifest, id: primaryPlugin.id, name: primaryPlugin.manifest.name }
    };

    render(
      <TopBar
        profile={SAMPLE_PROFILE}
        liveConnected={true}
        packs={[SAMPLE_PACK, primaryPack]}
        plugins={[primaryPlugin, packPlugin]}
        enabledPackIds={['core-focus', primaryPlugin.id]}
        activeCabin="desk"
        onChangeCabin={onChangeCabin}
        onSelectPlugin={onSelectPlugin}
        onOpenLanQr={() => undefined}
        onOpenPackManager={() => undefined}
      />
    );

    const primaryTab = screen.getByRole('tab', { name: '自媒体运营' });
    expect(primaryTab).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /自媒体运营台，/ })).not.toBeInTheDocument();
    fireEvent.click(primaryTab);
    expect(onChangeCabin).toHaveBeenCalledWith('plugin:creator-studio', expect.anything());

    const sidebarPackPluginBtn = screen.getByRole('button', { name: /本地剪藏，外部板块/ });
    expect(sidebarPackPluginBtn).toBeInTheDocument();
    fireEvent.click(sidebarPackPluginBtn);
    expect(onSelectPlugin).toHaveBeenCalledWith('local-clipper', expect.anything());
  });

  it('shares the drawer toolbar and keeps the embedded app mounted during card searches', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      ok: true, online: true, latencyMs: 12
    })));
    const plugin = makeRemotePlugin({ effectiveNav: 'pack' });
    const pack: ResolvedPack = {
      ...SAMPLE_PACK,
      source: 'plugin',
      manifest: { ...SAMPLE_PACK.manifest, id: plugin.id, name: plugin.manifest.name }
    };
    const close = vi.fn();
    const open = vi.fn();
    const { container } = render(
      <DeepCabinDrawer pack={pack} plugin={plugin} allPacks={[pack, SAMPLE_PACK]}
        onClose={close} onSwitchPack={vi.fn()} onOpenPluginCabin={open} onToggleItem={vi.fn()} />
    );
    await waitFor(() => expect(container.querySelector('.cz-plugin-tools')).toHaveTextContent('在线 · 12ms'));
    expect(container.querySelector('.cabin-intro, .cz-plugin-host-header')).toBeNull();
    expect(screen.getByRole('button', { name: '切换板块' })).toHaveTextContent(plugin.manifest.name);
    expect(screen.getByRole('button', { name: '插件操作' })).toHaveAttribute(
      'popovertarget', container.querySelector('.cz-plugin-tools')!.id
    );
    const frame = screen.getByTitle('自媒体运营台 外部工作区');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: pack.cards[0].title } });
    expect(screen.getByText('找到 1 张卡片')).toBeVisible();
    expect(frame).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '清空搜索' }));
    expect(screen.getByTitle('自媒体运营台 外部工作区')).toBe(frame);
    expect(frame).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '全屏打开' }));
    expect(close).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith(plugin.id);
  });

  it('keeps the workspace header out of the layout when the footer hosts plugin actions', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      ok: true, online: true, latencyMs: 12
    })));
    const { container } = render(
      <PluginWorkspaceHost plugin={makeRemotePlugin()} pack={SAMPLE_PACK} toolsPopoverId="plugin-tools" />
    );
    const tools = container.querySelector('#plugin-tools')!;
    expect(tools).toHaveAttribute('popover', 'auto');
    expect(container.querySelector('.cz-plugin-host-header')).toBeNull();
    await waitFor(() => expect(tools).toHaveTextContent('在线 · 12ms'));
    const cards = screen.getByRole('tab', { name: /摘要卡片/ });
    expect(cards).toHaveAttribute('popovertarget', 'plugin-tools');
    fireEvent.click(cards);
    expect(container.querySelector('.cz-plugin-cards-view')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '返回自媒体运营' }));
    expect(screen.getByTitle('自媒体运营台 外部工作区')).toBeInTheDocument();
  });

  it('renders cross-origin remote-url iframe when online, isolates local-bundle without allow-same-origin, and shows offline fallback when down', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          pluginId: 'creator-studio',
          online: true,
          kind: 'remote-url',
          statusCode: 200,
          latencyMs: 12,
          checkedAt: new Date().toISOString(),
          message: '外部服务在线（HTTP 200，12ms）'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const plugin = makeRemotePlugin();
    const { rerender } = render(<PluginWorkspaceHost plugin={plugin} variant="cabin" />);

    await waitFor(() => {
      expect(screen.getByText(/在线 · 12ms/)).toBeInTheDocument();
    });

    const iframe = screen.getByTitle('自媒体运营台 外部工作区') as HTMLIFrameElement;
    expect(iframe.getAttribute('src')).toBe('http://127.0.0.1:5200');
    expect(iframe.getAttribute('sandbox')).toContain('allow-scripts');
    expect(iframe.getAttribute('sandbox')).toContain('allow-same-origin');

    // Local bundle MUST omit allow-same-origin so same-origin bundle scripts remain strictly isolated from parent Vault
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          pluginId: 'local-clipper',
          online: true,
          kind: 'local-bundle',
          latencyMs: 2,
          checkedAt: new Date().toISOString(),
          message: '本地静态包入口 web/index.html 就绪'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    rerender(<PluginWorkspaceHost plugin={makeLocalBundlePlugin()} variant="cabin" />);
    await waitFor(() => {
      const localFrame = screen.getByTitle('本地剪藏 外部工作区') as HTMLIFrameElement;
      expect(localFrame.getAttribute('sandbox')).toContain('allow-scripts');
      expect(localFrame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    });

    // Offline state shows helpful offlineHint & force-load override
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          pluginId: 'creator-studio',
          online: false,
          kind: 'remote-url',
          latencyMs: 5,
          checkedAt: new Date().toISOString(),
          message: '外部服务离线或不可达：ECONNREFUSED'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    rerender(<PluginWorkspaceHost plugin={plugin} variant="cabin" />);
    await waitFor(() => {
      expect(screen.getByText('外部服务当前未启动或不可达')).toBeInTheDocument();
      expect(screen.getByText(/请先启动本地 5200 端口服务/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '仍然尝试加载页面' }));
    expect(screen.getByTitle('自媒体运营台 外部工作区')).toBeInTheDocument();
  });

  it('copies an offline diagnosis without secrets, settings, endpoint URLs or server text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const plugin = makeRemotePlugin({
      settings: { privateField: 'private-value' }, workbenchVersion: '2.3.0',
      ingestTokenPreview: 'sensitive-preview',
      busDiagnostics: { lastSeq: 18, lastAckedSeq: 7, lastWebhookStatus: 503, webhookFailed: true }
    });
    plugin.manifest.slots.dataBus = { version: 1, produces: [], consumes: [{
      dataTypes: ['media.video'], includeMedia: true, delivery: 'both', webhookPath: '/hook?secret=do-not-copy'
    }] };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      ok: true, online: false, pluginId: plugin.id, kind: 'remote-url', latencyMs: 42,
      checkedAt: '2026-05-01T00:00:00Z', message: 'ECONNREFUSED do-not-copy /Users/personal',
      targetUrl: 'https://private-host.example/?token=secret'
    })));
    render(<PluginWorkspaceHost plugin={plugin} />);
    await screen.findByText('外部服务当前未启动或不可达');
    fireEvent.click(screen.getByRole('button', { name: '复制 AI 修复提示词' }));
    expect(await screen.findByText('已复制，粘贴给 AI 助手')).toBeVisible();
    const prompt = writeText.mock.calls[0][0];
    for (const item of ['creator-studio', 'remote-url', '2.3.0', 'ECONNREFUSED', 'media.video',
      'lastAckedSeq', '503', 'publish-queue.json']) expect(prompt).toContain(item);
    expect(prompt).not.toMatch(/sensitive-preview|private-value|private-host|do-not-copy|127\.0\.0\.1|\/Users|本周发布排期/);
  });

  it('keeps a manual repair handoff for rejected manifests even with no loaded plugins', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    render(<PackManagerDrawer open layout={SAMPLE_LAYOUT} packs={[]} onClose={vi.fn()}
      pluginIssues={[{ id: 'old-plugin', source: 'registered', code: 'INVALID_MANIFEST', fields: ['slots.workspace.kind'] }]}
      onUpdateLayout={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '复制 AI 修复提示词' }));
    const area = await screen.findByRole('textbox', { name: 'AI 修复提示词' }) as HTMLTextAreaElement;
    expect(area.value).toContain('my-space/plugins/old-plugin/plugin.json');
    expect(area.value).toContain('slots.workspace.kind');
    expect(area.value).toContain('INVALID_MANIFEST');
    expect(area.readOnly).toBe(true);
  });

  it('hides the AI repair button for healthy plugins in plugin settings and workspace host, and shows it on actual errors', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          pluginId: 'creator-studio',
          online: true,
          kind: 'remote-url',
          statusCode: 200,
          latencyMs: 12,
          checkedAt: new Date().toISOString(),
          message: '外部服务在线（HTTP 200，12ms）'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const healthyPlugin = makeRemotePlugin();

    const { rerender, unmount } = render(
      <PackManagerDrawer
        open
        targetId={healthyPlugin.id}
        layout={SAMPLE_LAYOUT}
        packs={[SAMPLE_PACK]}
        plugins={[healthyPlugin]}
        onClose={vi.fn()}
        onUpdateLayout={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: '复制 AI 修复提示词' })).not.toBeInTheDocument();

    // Online health probe keeps the button hidden
    fireEvent.click(screen.getByRole('button', { name: '探测连接' }));
    await screen.findByText('外部服务在线（HTTP 200，12ms）');
    expect(screen.queryByRole('button', { name: '复制 AI 修复提示词' })).not.toBeInTheDocument();

    // Offline health probe reveals the repair button
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          pluginId: 'creator-studio',
          online: false,
          kind: 'remote-url',
          latencyMs: 5,
          checkedAt: new Date().toISOString(),
          message: '外部服务离线：ECONNREFUSED'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    fireEvent.click(screen.getByRole('button', { name: '探测连接' }));
    await screen.findByText('外部服务离线：ECONNREFUSED');
    expect(screen.getByRole('button', { name: '复制 AI 修复提示词' })).toBeInTheDocument();

    // Webhook failure also reveals the repair button
    rerender(
      <PackManagerDrawer
        open
        targetId="core-focus"
        layout={SAMPLE_LAYOUT}
        packs={[SAMPLE_PACK]}
        plugins={[{
          ...healthyPlugin,
          id: 'core-focus',
          busDiagnostics: { lastSeq: 3, lastAckedSeq: 2, lastWebhookStatus: 500, webhookFailed: true }
        }]}
        onClose={vi.fn()}
        onUpdateLayout={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: '复制 AI 修复提示词' })).toBeInTheDocument();
    unmount();

    // Healthy workspace host also hides the repair button
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          pluginId: 'creator-studio',
          online: true,
          kind: 'remote-url',
          statusCode: 200,
          latencyMs: 8,
          checkedAt: new Date().toISOString(),
          message: '外部服务在线'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    render(<PluginWorkspaceHost plugin={healthyPlugin} pack={SAMPLE_PACK} variant="cabin" />);
    await screen.findByText(/在线 · 8ms/);
    expect(screen.queryByRole('button', { name: '复制 AI 修复提示词' })).not.toBeInTheDocument();
  });

  it('identifies the failed card in plugin settings without copying raw data or exceptions', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    render(<PackManagerDrawer open layout={SAMPLE_LAYOUT} targetId="core-focus"
      packs={[{ ...SAMPLE_PACK, cards: [{ ...SAMPLE_PACK.cards[0], error: 'Failed to parse JSON in confidential-text' }] }]}
      onClose={vi.fn()} onUpdateLayout={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: '复制 AI 修复提示词' }));
    await screen.findByText('已复制，粘贴给 AI 助手');
    const prompt = writeText.mock.calls[0][0];
    expect(prompt).toContain('INVALID_JSON');
    expect(prompt).toContain('today-top3.json');
    expect(prompt).not.toMatch(/confidential-text|今日三件要事/);
  });

  it('opens the AI plugin guide and copies the creation prompt in a single click without writing data', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const update = vi.fn();
    render(
      <PackManagerDrawer open layout={SAMPLE_LAYOUT} packs={[SAMPLE_PACK]}
        onClose={vi.fn()} onUpdateLayout={update} />
    );

    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'AI创造插件' }));
    const guide = within(screen.getByRole('region', { name: 'AI创造插件指引' }));
    expect(guide.getAllByRole('listitem')).toHaveLength(3);
    expect(guide.getByText(/Codex、Claude Code/)).toBeVisible();
    expect(guide.queryByRole('button', { name: '手动接入已有网页应用' })).not.toBeInTheDocument();
    expect(await guide.findByText('提示词已复制')).toBeVisible();
    expect(writeText).toHaveBeenCalledTimes(1);
    const prompt = writeText.mock.calls[0][0];
    expect(prompt).toContain('请先问我');
    expect(prompt).toContain('workbench_create_custom_pack');
    expect(prompt).toContain('my-space/plugins/<id>/plugin.json');
    expect(prompt).toContain('autoPlaceOnBento: true');
    expect(prompt).toContain('POST /api/plugins');
    expect(prompt).toContain('POST /api/custom-packs');
    expect(prompt).not.toContain(SAMPLE_PACK.manifest.name);
    fireEvent.click(guide.getByRole('button', { name: '重新复制提示词' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText).toHaveBeenLastCalledWith(prompt);
    expect(update).not.toHaveBeenCalled();
  });

  it('exposes selectable prompt text when neither clipboard method works', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    render(
      <PackManagerDrawer open layout={SAMPLE_LAYOUT} packs={[SAMPLE_PACK]}
        onClose={vi.fn()} onUpdateLayout={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'AI创造插件' }));
    const text = await screen.findByRole('textbox', { name: 'AI创造插件提示词' }) as HTMLTextAreaElement;
    expect(text.value).toContain('workbench_create_custom_pack');
    expect(text.readOnly).toBe(true);
    expect(document.querySelectorAll('textarea')).toHaveLength(1);
    expect(screen.queryByText('提示词已复制')).not.toBeInTheDocument();
  });

  it('lists each board once, including projected cards, standalone workspaces and disabled services', () => {
    const remote = makeRemotePlugin();
    const projected: ResolvedPack = {
      source: 'plugin',
      pluginId: remote.id,
      manifest: { ...SAMPLE_PACK.manifest, id: remote.id, category: 'plugin', name: remote.manifest.name },
      cards: remote.manifest.slots.bentoCards.map(card => ({ ...card, data: null }))
    };
    const update = vi.fn();
    const disabled = makeRemotePlugin({
      id: 'paused', enabled: false, manifest: { ...remote.manifest, id: 'paused', name: '暂停的板块' }
    });
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { value: scrollIntoView, configurable: true });
    const { container } = render(
      <PackManagerDrawer open targetId={remote.id} layout={{ ...SAMPLE_LAYOUT, enabledPacks: ['core-focus', remote.id] }}
        packs={[SAMPLE_PACK, projected]} plugins={[remote, makeLocalBundlePlugin(), disabled]}
        onClose={vi.fn()} onUpdateLayout={update} />
    );
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    expect(scrollIntoView.mock.contexts[0]).toBe(screen.getByText(remote.manifest.name).closest('section'));
    expect(container.querySelector('.cz-section-mini-label')).toHaveTextContent('已开启 3 / 4 个插件');
    expect(container.querySelectorAll('.cz-pack-manager-item')).toHaveLength(4);
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.getByText('本地剪藏')).toBeVisible();
    expect(screen.getByRole('switch', { name: '暂停的板块', checked: false })).toBeEnabled();
    const row = within(screen.getByText(remote.manifest.name).closest('section')!);
    expect(row.getByRole('switch', { name: remote.manifest.name, checked: true })).toBeEnabled();
    expect(row.getByRole('button', { name: '数据推送与 Token' })).toBeInTheDocument();
    expect(row.getByRole('radio', { name: '宽幅 2 × 1' })).toBeChecked();
    fireEvent.click(row.getByRole('radio', { name: '大号 2 × 2' }));
    expect(update).toHaveBeenCalledWith({
      bentoCards: [{ packId: remote.id, cardId: 'publish-queue', size: '2x2', hidden: false, order: 0 }]
    });
  });

  it('edits one default card without hiding its siblings or disabling the plugin', async () => {
    const focus = SAMPLE_PACK.cards[0];
    const pack: ResolvedPack = {
      ...SAMPLE_PACK,
      cards: [focus, { ...focus, id: 'later', title: '稍后处理' }]
    };
    const update = vi.fn().mockResolvedValue(undefined);
    const props = { open: true, packs: [pack], onClose: vi.fn(), onUpdateLayout: update };
    const view = render(<PackManagerDrawer {...props} layout={SAMPLE_LAYOUT} />);
    const group = () => within(screen.getByRole('group', { name: focus.title }));
    fireEvent.click(group().getByRole('radio', { name: '不显示' }));
    const bentoCards = [
      { packId: 'core-focus', cardId: focus.id, size: '2x1' as const, order: 0, hidden: true },
      { packId: 'core-focus', cardId: 'later', size: '2x1' as const, order: 1, hidden: false }
    ];
    expect(update).toHaveBeenCalledWith({ bentoCards });
    await waitFor(() => expect(screen.getByText('自动保存')).toBeVisible());
    view.rerender(<PackManagerDrawer {...props} layout={{ ...SAMPLE_LAYOUT, bentoCards }} />);
    expect(group().getByRole('radio', { name: '不显示' })).toBeChecked();
    expect(screen.getByRole('switch', { name: '今日主焦' })).toBeChecked();
    fireEvent.click(group().getByRole('radio', { name: '标准 1 × 1' }));
    await waitFor(() => expect(update).toHaveBeenLastCalledWith({
      bentoCards: [{ ...bentoCards[0], size: '1x1', hidden: false }, bentoCards[1]]
    }));
  });

  it('keeps the selection and reports a failed layout save, then allows a retry', async () => {
    const update = vi.fn().mockRejectedValueOnce(new Error('布局未保存')).mockResolvedValue(undefined);
    render(<PackManagerDrawer open layout={SAMPLE_LAYOUT} packs={[SAMPLE_PACK]}
      onClose={vi.fn()} onUpdateLayout={update} />);
    const hide = screen.getByRole('radio', { name: '不显示' });
    fireEvent.click(hide);
    expect(await screen.findByRole('alert')).toHaveTextContent('布局未保存');
    expect(screen.getByRole('radio', { name: '宽幅 2 × 1' })).toBeChecked();
    fireEvent.click(hide);
    await waitFor(() => expect(screen.getByText('自动保存')).toBeVisible());
    expect(update).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('warns when both entry points are hidden and keeps the settings accessible', () => {
    const plugin = makeRemotePlugin({ effectiveNav: 'hidden' });
    render(<PackManagerDrawer open targetId={plugin.id} layout={SAMPLE_LAYOUT}
      packs={[SAMPLE_PACK]} plugins={[plugin]} onClose={vi.fn()} onUpdateLayout={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('首页和导航都已隐藏');
    expect(screen.getByRole('button', { name: '隐藏入口', pressed: true })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '今日主焦设置' }));
    expect(screen.getByRole('button', { name: '自媒体运营台设置', expanded: false })).toBeVisible();
    expect(screen.queryByText(/首页和导航都已隐藏/)).toBeNull();
    expect(screen.getByRole('radio', { name: '宽幅 2 × 1' })).toBeChecked();
  });

  it('requires confirmation to delete a disabled installed service and refreshes the list', async () => {
    const plugin = makeRemotePlugin({ source: 'installed', enabled: false, editable: false });
    const refresh = vi.fn();
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true, pluginId: plugin.id }))
    );
    render(
      <PackManagerDrawer open layout={SAMPLE_LAYOUT} packs={[SAMPLE_PACK]} plugins={[plugin]}
        onClose={vi.fn()} onUpdateLayout={vi.fn()} onRefreshWorkbench={refresh} />
    );
    fireEvent.click(screen.getByRole('button', { name: '自媒体运营台设置' }));
    const remove = screen.getByRole('button', { name: '删除插件 自媒体运营台' });
    fireEvent.click(remove);
    expect(screen.getByText(/插件文件将归档/)).toHaveTextContent('卡片数据会保留');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('button', { name: '确认删除' })).toBeNull();
    expect(request).not.toHaveBeenCalled();

    fireEvent.click(remove);
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(request).toHaveBeenCalledWith('/api/plugins/creator-studio?source=installed',
      expect.objectContaining({ method: 'DELETE' }));
    expect(screen.getByText(/已删除插件/)).toBeVisible();
  });

  it('rotates an existing plugin ingest token via PackManagerDrawer and displays the one-time token banner', async () => {
    const plugin = makeRemotePlugin();
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          plugin,
          ingestToken: 'czp_test_secret_token_999988887777'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const onRefreshWorkbench = vi.fn();

    render(
      <PackManagerDrawer
        open={true}
        targetId={plugin.id}
        layout={SAMPLE_LAYOUT}
        packs={[SAMPLE_PACK]}
        plugins={[plugin]}
        onClose={() => undefined}
        onUpdateLayout={async () => undefined}
        onRefreshWorkbench={onRefreshWorkbench}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '数据推送与 Token' }));
    fireEvent.click(screen.getByRole('button', { name: '轮换 Token' }));

    await waitFor(() => {
      expect(screen.getByText('czp_test_secret_token_999988887777')).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/plugins/creator-studio/token/rotate',
      expect.objectContaining({ method: 'POST' })
    );
    expect(onRefreshWorkbench).toHaveBeenCalledTimes(1);
  });

  it('hides the revoke token action when no token is active and renders 未开启', () => {
    const plugin = makeRemotePlugin({
      hasIngestToken: false,
      ingestTokenPreview: undefined
    });

    render(
      <PackManagerDrawer
        open={true}
        targetId={plugin.id}
        layout={SAMPLE_LAYOUT}
        packs={[SAMPLE_PACK]}
        plugins={[plugin]}
        onClose={() => undefined}
        onUpdateLayout={async () => undefined}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '数据推送与 Token' }));
    expect(screen.getByText('未开启')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '生成 Token' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '关闭 Token' })).not.toBeInTheDocument();
  });

  it('requires confirmation to close an active token, calls DELETE, and clears the revealed token banner', async () => {
    const plugin = makeRemotePlugin();
    const revokedPlugin = makeRemotePlugin({
      hasIngestToken: false,
      ingestTokenPreview: undefined
    });
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            plugin,
            ingestToken: 'czp_live_one_time_token_111122223333'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            plugin: revokedPlugin
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
    const onRefreshWorkbench = vi.fn();

    const view = render(
      <PackManagerDrawer
        open={true}
        targetId={plugin.id}
        layout={SAMPLE_LAYOUT}
        packs={[SAMPLE_PACK]}
        plugins={[plugin]}
        onClose={() => undefined}
        onUpdateLayout={async () => undefined}
        onRefreshWorkbench={onRefreshWorkbench}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '数据推送与 Token' }));
    fireEvent.click(screen.getByRole('button', { name: '轮换 Token' }));
    await waitFor(() => {
      expect(screen.getByText('czp_live_one_time_token_111122223333')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '关闭 Token' }));
    expect(screen.getByText(/确认关闭「自媒体运营台」的推送 Token/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('button', { name: '确认关闭' })).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '关闭 Token' }));
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        2,
        '/api/plugins/creator-studio/token',
        expect.objectContaining({ method: 'DELETE' })
      );
    });
    expect(screen.queryByText('czp_live_one_time_token_111122223333')).not.toBeInTheDocument();
    expect(screen.getByText(/已关闭「自媒体运营台」的推送 Token/)).toBeInTheDocument();
    expect(onRefreshWorkbench).toHaveBeenCalledTimes(2);

    view.rerender(
      <PackManagerDrawer
        open={true}
        targetId={plugin.id}
        layout={SAMPLE_LAYOUT}
        packs={[SAMPLE_PACK]}
        plugins={[revokedPlugin]}
        onClose={() => undefined}
        onUpdateLayout={async () => undefined}
        onRefreshWorkbench={onRefreshWorkbench}
      />
    );
    expect(screen.getByText('未开启')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '生成 Token' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '关闭 Token' })).not.toBeInTheDocument();
  });

  it('shows an error alert when revoking a plugin token fails', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const plugin = makeRemotePlugin();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { message: '撤销 Token 失败：权限不足' } }),
        { status: 403, headers: { 'Content-Type': 'application/json' } }
      )
    );

    render(
      <PackManagerDrawer
        open={true}
        targetId={plugin.id}
        layout={SAMPLE_LAYOUT}
        packs={[SAMPLE_PACK]}
        plugins={[plugin]}
        onClose={() => undefined}
        onUpdateLayout={async () => undefined}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '数据推送与 Token' }));
    fireEvent.click(screen.getByRole('button', { name: '关闭 Token' }));
    fireEvent.click(screen.getByRole('button', { name: '确认关闭' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('撤销 Token 失败：权限不足');
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: '复制 AI 修复提示词' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(writeText.mock.calls[0][0]).toContain('关闭 Token');
    expect(writeText.mock.calls[0][0]).not.toContain('权限不足');
  });

  it('protects official core plugins from removal, allows removing Agent-created custom plugins, and embeds draft idea in copied prompt', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const corePlugin: ResolvedPlugin = {
      id: 'core-focus',
      source: 'official',
      category: 'core',
      enabled: true,
      manifest: {
        schemaVersion: '2.0.0',
        id: 'core-focus',
        name: '今日主焦',
        version: '2.0.0',
        category: 'core',
        icon: 'calendar',
        accentToken: 'coral',
        description: '专注今天的三件要事',
        crossPackLinks: [],
        connectorRefs: [],
        slots: {
          nav: 'pack',
          navOrder: 1,
          workspace: {
            kind: 'molds',
            useProxy: false,
            allowPopups: true,
            allowForms: true,
            allowDownloads: true
          },
          bentoCards: SAMPLE_PACK.manifest.cards,
          settingsSchema: [],
          quickPrompts: []
        },
        permissions: ['cards:write:self', 'kb:write:self']
      },
      effectiveNav: 'pack',
      effectiveNavLabel: '今日主焦',
      effectiveWorkspace: {
        kind: 'molds',
        useProxy: false,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      },
      workspaceSrc: null,
      externalUrl: null,
      ingestEndpoint: '/api/plugins/core-focus/ingest',
      healthEndpoint: '/api/plugins/core-focus/health',
      hasIngestToken: false,
      cardCount: 1,
      editable: false
    };

    const customAgentPlugin: ResolvedPlugin = {
      ...corePlugin,
      id: 'hobby-podcast',
      source: 'registered',
      category: 'custom',
      editable: true,
      manifest: {
        ...corePlugin.manifest,
        id: 'hobby-podcast',
        name: '播客制作间',
        category: 'custom',
        icon: 'podcast',
        accentToken: 'plum',
        description: '播客排期与嘉宾提纲',
        slots: {
          ...corePlugin.manifest.slots,
          navOrder: 60
        }
      },
      effectiveNavLabel: '播客制作间',
      ingestEndpoint: '/api/plugins/hobby-podcast/ingest',
      healthEndpoint: '/api/plugins/hobby-podcast/health'
    };

    render(
      <PackManagerDrawer
        open={true}
        layout={{ ...SAMPLE_LAYOUT, enabledPacks: ['core-focus', 'hobby-podcast'] }}
        packs={[SAMPLE_PACK]}
        plugins={[corePlugin, customAgentPlugin]}
        onClose={() => undefined}
        onUpdateLayout={async () => undefined}
      />
    );

    const coreRow = within(screen.getByText('今日主焦').closest('section')!);
    expect(coreRow.getByText('核心插件')).toBeInTheDocument();
    expect(coreRow.queryByRole('button', { name: /删除插件/ })).not.toBeInTheDocument();

    const customRow = within(screen.getByText('播客制作间').closest('section')!);
    expect(customRow.getByText('自建插件')).toBeInTheDocument();
    fireEvent.click(customRow.getByRole('button', { name: '播客制作间设置' }));
    expect(customRow.getByRole('button', { name: '删除插件 播客制作间' })).toBeInTheDocument();

    // Editing the draft invalidates the previous copy and includes the idea on the next click.
    fireEvent.click(screen.getByRole('button', { name: 'AI创造插件' }));
    fireEvent.change(
      screen.getByRole('textbox', { name: /把你的想法写进提示词/ }),
      { target: { value: '独立开发产品发布看板' } }
    );
    expect(screen.queryByText('提示词已复制')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '一键复制提示词' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('独立开发产品发布看板'));
    });
  });

  it('renders quickPrompts strip in DeepCabinDrawer and hands off plain-language prompt to JarvisChatDrawer without auto-sending', async () => {
    const repoRoot = resolveRepoRoot();
    const rawManifest = JSON.parse(
      await fs.readFile(path.join(repoRoot, 'plugins', 'core-subscriptions', 'plugin.json'), 'utf-8')
    );
    const pluginManifest = PluginManifestSchema.parse(rawManifest);
    const packManifest = pluginToPackManifest(pluginManifest, 'official')!;

    const pack: ResolvedPack = {
      manifest: packManifest,
      source: 'official',
      cards: packManifest.cards.map((c) => ({
        ...c,
        data: null
      }))
    };

    const onTriggerQuickPrompt = vi.fn();
    const { unmount } = render(
      <DeepCabinDrawer
        pack={pack}
        allPacks={[pack]}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
        onTriggerQuickPrompt={onTriggerQuickPrompt}
      />
    );

    const strip = screen.getByRole('region', { name: '订阅管理 AI 快捷指令' });
    const firstQuickPrompt = packManifest.quickPrompts![0];
    expect(within(strip).getByRole('button', { name: '复制提示词' })).toBeInTheDocument();
    const btn = within(strip).getByRole('button', { name: '贾维斯' });
    fireEvent.click(btn);

    expect(onTriggerQuickPrompt).toHaveBeenCalledTimes(1);
    expect(onTriggerQuickPrompt).toHaveBeenCalledWith({
      packId: 'core-subscriptions',
      packName: '订阅管理',
      promptId: firstQuickPrompt.id,
      label: firstQuickPrompt.label,
      prompt: firstQuickPrompt.prompt
    });
    unmount();

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/api/chat/clis')) {
        return new Response(
          JSON.stringify({
            clis: [{ id: 'codex', name: 'OpenAI Codex', available: true }],
            availableCount: 1,
            recommendedAdapter: 'codex',
            fallbackAdvice: { supportedGuiClients: ['WorkBuddy'] }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/chat/sessions')) {
        return new Response(JSON.stringify({ sessions: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/api/agents/status')) {
        return new Response(
          JSON.stringify({ agents: [], agentPreferences: { defaultModels: {}, linkedAgents: [] } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const onConsumePendingPrompt = vi.fn();
    render(
      <JarvisChatDrawer
        open={true}
        packs={[pack]}
        onClose={vi.fn()}
        attachedSnippets={[]}
        onRemoveSnippet={vi.fn()}
        onClearSnippets={vi.fn()}
        onOpenKbDoc={vi.fn()}
        onGoToMcpHub={vi.fn()}
        pendingPrompt={{
          id: 42,
          label: `订阅管理 · ${firstQuickPrompt.label}`,
          prompt: firstQuickPrompt.prompt
        }}
        onConsumePendingPrompt={onConsumePendingPrompt}
      />
    );

    const composer = screen.getByRole('textbox', {
      name: '输入给贾维斯的指令或问题'
    }) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(composer.value).toBe(firstQuickPrompt.prompt);
    });
    expect(onConsumePendingPrompt).toHaveBeenCalledTimes(1);
    expect(
      fetchMock.mock.calls.some(([url]) => typeof url === 'string' && url.includes('/api/chat/stream'))
    ).toBe(false);
  });

  it('renders all 6 official plugins cleanly in PackManagerDrawer with search & status filtering', async () => {
    const repoRoot = resolveRepoRoot();
    const officialIds = [
      'core-focus',
      'core-inbox',
      'core-subscriptions',
      'core-memo',
      'core-reading-digest',
      'core-energy-lab'
    ] as const;

    const plugins: ResolvedPlugin[] = [];
    const packs: ResolvedPack[] = [];

    for (const pluginId of officialIds) {
      const raw = JSON.parse(
        await fs.readFile(path.join(repoRoot, 'plugins', pluginId, 'plugin.json'), 'utf-8')
      );
      const manifest = PluginManifestSchema.parse(raw);
      const packManifest = pluginToPackManifest(manifest, 'official')!;
      const enabled = pluginId === 'core-focus' || pluginId === 'core-inbox';

      plugins.push({
        id: pluginId,
        source: 'official',
        category: manifest.category ?? 'official',
        enabled,
        manifest,
        effectiveNav: 'pack',
        effectiveNavLabel: manifest.slots.navLabel ?? manifest.name,
        effectiveWorkspace: {
          kind: 'molds',
          useProxy: false,
          allowPopups: true,
          allowForms: true,
          allowDownloads: true
        },
        workspaceSrc: null,
        externalUrl: null,
        ingestEndpoint: `/api/plugins/${pluginId}/ingest`,
        healthEndpoint: `/api/plugins/${pluginId}/health`,
        hasIngestToken: false,
        cardCount: manifest.slots.bentoCards.length,
        editable: false
      });

      packs.push({
        manifest: packManifest,
        source: manifest.category === 'core' ? 'core' : 'official',
        cards: packManifest.cards.map((c) => ({ ...c, data: null }))
      });
    }

    render(
      <PackManagerDrawer
        open={true}
        layout={{ ...SAMPLE_LAYOUT, enabledPacks: ['core-focus', 'core-inbox'] }}
        packs={packs}
        plugins={plugins}
        onClose={vi.fn()}
        onUpdateLayout={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByText('已开启 2 / 6 个插件')).toBeInTheDocument();
    const searchInput = screen.getByRole('searchbox', { name: '搜索插件' });
    const filterGroup = screen.getByRole('group', { name: '按开启状态筛选' });

    expect(screen.getAllByRole('switch')).toHaveLength(6);

    fireEvent.click(within(filterGroup).getByRole('button', { name: /未开启/ }));
    expect(screen.getAllByRole('switch')).toHaveLength(4);
    expect(screen.getByRole('switch', { name: '订阅管理' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('switch', { name: '健康与精力' })).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(within(filterGroup).getByRole('button', { name: /已开启/ }));
    expect(screen.getAllByRole('switch')).toHaveLength(2);

    fireEvent.click(within(filterGroup).getByRole('button', { name: /全部/ }));
    fireEvent.change(searchInput, { target: { value: '订阅' } });
    expect(screen.getAllByRole('switch')).toHaveLength(1);
    expect(screen.getByRole('switch', { name: '订阅管理' })).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: '不存在的关键词xyz' } });
    expect(screen.getByText('没有找到匹配的插件')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '显示全部插件' }));
    expect(screen.getAllByRole('switch')).toHaveLength(6);
  });

  it('detects LAN-to-loopback mismatch with 1-click proxy enable, shows offline startCommandHint, and mediates local-bundle Host Bridge safely', async () => {
    // 1. LAN loopback mismatch detection
    expect(isLanLoopbackRemoteMismatch('192.168.1.25', 'http://127.0.0.1:5301', false)).toBe(true);
    expect(isLanLoopbackRemoteMismatch('192.168.1.25', 'http://127.0.0.1:5301', true)).toBe(false);
    expect(isLanLoopbackRemoteMismatch('127.0.0.1', 'http://127.0.0.1:5301', false)).toBe(false);
    expect(isLanLoopbackRemoteMismatch('192.168.1.25', 'https://example.com/app', false)).toBe(false);

    // 2. Offline card renders declarative startCommandHint with copy button
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            pluginId: 'creator-studio',
            online: false,
            kind: 'remote-url',
            latencyMs: 5,
            checkedAt: new Date().toISOString(),
            message: '外部服务离线'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/plugins/creator-studio') && init?.method === 'PATCH') {
        return new Response(JSON.stringify({ ok: true, plugin: makeRemotePlugin(), layoutSynced: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true, events: [{ seq: 3, eventId: 'evt-3' }], cursor: 'v1:3' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const offlinePlugin = makeRemotePlugin({
      effectiveWorkspace: {
        kind: 'remote-url',
        url: 'http://127.0.0.1:5301',
        useProxy: false,
        offlineHint: '请先在本机启动抖音采集脚本',
        startCommandHint: 'python3 douyin_collector.py',
        defaultPort: 5301,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      }
    });

    render(<PluginWorkspaceHost plugin={offlinePlugin} />);
    await waitFor(() => {
      expect(screen.getByText('python3 douyin_collector.py')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: '复制启动命令' })).toBeInTheDocument();

    // 3. local-bundle Host Bridge mediates scoped theme/cards/bus requests without exposing tokens
    const bundlePlugin = makeRemotePlugin({
      id: 'bundle-viewer',
      effectiveWorkspace: {
        kind: 'local-bundle',
        bundleEntry: 'web/index.html',
        useProxy: false,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      },
      workspaceSrc: '/api/plugins/bundle-viewer/assets/web/index.html',
      manifest: {
        ...makeRemotePlugin().manifest,
        id: 'bundle-viewer',
        permissions: ['cards:write:self', 'kb:read', 'events:consume']
      }
    });
    const mutateSpy = vi.fn().mockResolvedValue(undefined);
    const samplePack: ResolvedPack = {
      source: 'plugin',
      manifest: {
        schemaVersion: '2.0.0',
        id: 'bundle-viewer',
        name: '本地拆解',
        category: 'plugin',
        icon: 'analytics',
        accentToken: 'indigo',
        description: 'test',
        crossPackLinks: [],
        cards: [
          {
            id: 'notes',
            title: '笔记',
            mold: 'markdown-note',
            dataFile: 'notes.md',
            defaultSize: '1x1',
            homeFeatured: true
          }
        ]
      },
      cards: [
        {
          id: 'notes',
          title: '笔记',
          mold: 'markdown-note',
          dataFile: 'notes.md',
          defaultSize: '1x1',
          homeFeatured: true,
          data: { title: '笔记', content: 'hello', tags: [] }
        }
      ]
    };

    const themeReply = await handlePluginBridgeRequest({
      plugin: bundlePlugin,
      pack: samplePack,
      request: { protocol: PLUGIN_HOST_BRIDGE_PROTOCOL, type: 'bridge:request', requestId: 'r1', action: 'theme.get' }
    });
    expect(themeReply.ok).toBe(true);

    const cardsReply = await handlePluginBridgeRequest({
      plugin: bundlePlugin,
      pack: samplePack,
      request: { protocol: PLUGIN_HOST_BRIDGE_PROTOCOL, type: 'bridge:request', requestId: 'r2', action: 'self.cards.list' }
    });
    expect(cardsReply.ok).toBe(true);
    expect((cardsReply.data as { cards: Array<{ id: string }> }).cards[0]?.id).toBe('notes');

    // Mutation of undeclared card is strictly rejected
    const badMutate = await handlePluginBridgeRequest({
      plugin: bundlePlugin,
      pack: samplePack,
      onMutateCard: mutateSpy,
      request: {
        protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
        type: 'bridge:request',
        requestId: 'r3',
        action: 'self.card.mutate',
        params: { cardId: 'other-card', operation: 'replace', payload: {} }
      }
    });
    expect(badMutate.ok).toBe(false);
    expect(badMutate.error?.code).toBe('UNKNOWN_CARD');

    // bus.pull proxies through /api/plugins/:id/bridge/bus/events (zero token exposed!)
    const busReply = await handlePluginBridgeRequest({
      plugin: bundlePlugin,
      pack: samplePack,
      fetchFn: fetchMock as unknown as typeof fetch,
      request: {
        protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
        type: 'bridge:request',
        requestId: 'r4',
        action: 'bus.pull',
        params: { cursor: 'v1:0', limit: 10 }
      }
    });
    expect(busReply.ok).toBe(true);
    expect(
      fetchMock.mock.calls.some(
        ([url]) => typeof url === 'string' && url.includes('/api/plugins/bundle-viewer/bridge/bus/events')
      )
    ).toBe(true);
  });

  it('renders core-vault as a toggleable core plugin without ingest/AI write surfaces and respects nav slots in TopBar/Sidebar', async () => {
    const rawManifest = await fs.readFile(
      path.join(resolveRepoRoot(), 'plugins', 'core-vault', 'plugin.json'),
      'utf-8'
    );
    const manifest = PluginManifestSchema.parse(JSON.parse(rawManifest));
    const vaultPlugin: ResolvedPlugin = {
      id: 'core-vault',
      source: 'official',
      category: 'core',
      enabled: true,
      manifest,
      effectiveNav: 'primary',
      effectiveNavLabel: '密钥库',
      effectiveWorkspace: manifest.slots.workspace ?? null,
      workspaceSrc: null,
      externalUrl: null,
      ingestEndpoint: '/api/plugins/core-vault/ingest',
      healthEndpoint: '/api/plugins/core-vault/health',
      hasIngestToken: false,
      cardCount: 0,
      editable: false
    };

    // AI write prompts & Jarvis quick triggers must stay strictly empty for core-vault
    expect(resolvePluginQuickPrompts({ plugin: vaultPlugin })).toEqual([]);
    expect(resolvePluginAiWritePrompts({ plugin: vaultPlugin })).toEqual([]);

    // 1. PackManagerDrawer: shows core badge, switch, 进入板块 button, isolation note — NEVER 数据推送与 Token
    const openWorkspaceSpy = vi.fn();
    render(
      <PackManagerDrawer
        open={true}
        targetId="core-vault"
        layout={{
          schemaVersion: '2.0.0',
          activeTheme: 'czero-editorial',
          colorMode: 'light',
          enabledPacks: [],
          bentoCards: []
        }}
        packs={[]}
        plugins={[vaultPlugin]}
        onClose={vi.fn()}
        onUpdateLayout={vi.fn().mockResolvedValue(undefined)}
        onOpenPluginWorkspace={openWorkspaceSpy}
      />
    );
    expect(screen.getByRole('switch', { name: '密钥库' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('button', { name: /数据推送与 Token/ })).toBeNull();
    expect(screen.getByText(/本地 AES-256-GCM 加密物理隔离/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /进入板块/ }));
    expect(openWorkspaceSpy).toHaveBeenCalledWith('core-vault');

    // 2. TopBar: primary nav shows 密钥库 (with 已解锁 badge when unlocked), disappears when disabled, and moves to 我的板块 with 核心 badge when nav='pack'
    cleanup();
    const profile: Profile = {
      schemaVersion: '2.0.0',
      nickname: '阿泽',
      greeting: '早安，阿泽',
      todayInsight: '',
      bio: '',
      lifeTags: []
    };
    const { rerender } = render(
      <TopBar
        profile={profile}
        liveConnected={true}
        packs={[]}
        plugins={[vaultPlugin]}
        enabledPackIds={[]}
        activeCabin="desk"
        vaultUnlocked={true}
        onOpenLanQr={vi.fn()}
        onOpenPackManager={vi.fn()}
      />
    );
    const nav = screen.getByRole('tablist', { name: '四大工作舱导航' });
    const vaultTab = within(nav).getByRole('tab', { name: '密钥库' });
    expect(vaultTab).toHaveTextContent('已解锁');

    // When disabled, 密钥库 disappears completely from sidebar
    rerender(
      <TopBar
        profile={profile}
        liveConnected={true}
        packs={[]}
        plugins={[{ ...vaultPlugin, enabled: false }]}
        enabledPackIds={[]}
        activeCabin="desk"
        vaultUnlocked={false}
        onOpenLanQr={vi.fn()}
        onOpenPackManager={vi.fn()}
      />
    );
    expect(within(nav).queryByRole('tab', { name: '密钥库' })).toBeNull();

    // When moved to 我的板块 (nav='pack'), renders under 我的板块 with 核心 badge (not 外部)
    rerender(
      <TopBar
        profile={profile}
        liveConnected={true}
        packs={[]}
        plugins={[{ ...vaultPlugin, enabled: true, effectiveNav: 'pack' }]}
        enabledPackIds={[]}
        activeCabin="desk"
        vaultUnlocked={false}
        onOpenLanQr={vi.fn()}
        onOpenPackManager={vi.fn()}
      />
    );
    expect(within(nav).queryByRole('tab', { name: '密钥库' })).toBeNull();
    const packBtn = screen.getByRole('button', { name: '密钥库，核心板块' });
    expect(packBtn).toHaveTextContent('核心');
  });

  it('renders one-click start/restart buttons for restart-capable remote-url plugins and reloads the iframe', async () => {
    let online = false;
    let shouldFailNextRestart = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/restart') && init?.method === 'POST') {
        if (shouldFailNextRestart) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: { code: 'RESTART_FAILED', message: '端口 5210 被其他进程占用' }
            }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
          );
        }
        online = true;
        return new Response(
          JSON.stringify({
            ok: true,
            pluginId: 'local-studio',
            restartedAt: new Date().toISOString(),
            durationMs: 420,
            message: '「本地内容台」服务已重启并在线（端口 5210）',
            health: {
              ok: true,
              pluginId: 'local-studio',
              online: true,
              kind: 'remote-url',
              targetUrl: 'http://127.0.0.1:5210/api/system',
              statusCode: 200,
              latencyMs: 12,
              checkedAt: new Date().toISOString(),
              message: '外部服务在线（HTTP 200，12ms）'
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            pluginId: 'local-studio',
            online,
            kind: 'remote-url',
            latencyMs: 8,
            checkedAt: new Date().toISOString(),
            message: online ? '外部服务在线' : '外部服务离线或不可达'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const restartablePlugin = makeRemotePlugin({
      id: 'local-studio',
      source: 'installed',
      canRestartService: true,
      workspaceSrc: 'http://127.0.0.1:5210',
      externalUrl: 'http://127.0.0.1:5210',
      manifest: {
        ...makeRemotePlugin().manifest,
        id: 'local-studio',
        name: '本地内容台'
      },
      effectiveWorkspace: {
        kind: 'remote-url',
        url: 'http://127.0.0.1:5210',
        healthUrl: '/api/system',
        useProxy: false,
        restartScript: 'restart.mjs',
        defaultPort: 5210,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      }
    });

    render(
      <PluginWorkspaceHost
        plugin={restartablePlugin}
        variant="cabin"
        toolsPopoverId="plugin-tools-local-studio"
      />
    );

    // Offline initially: offline card shows primary one-click start button
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '一键启动服务' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '一键启动服务' }));

    // After restart succeeds: iframe mounts and topbar switches to 重新启动 with success feedback
    await waitFor(() => {
      expect(screen.getByTitle('本地内容台 外部工作区')).toHaveAttribute(
        'src',
        'http://127.0.0.1:5210'
      );
    });
    expect(
      screen.getByText('「本地内容台」服务已重启并在线（端口 5210）')
    ).toBeInTheDocument();

    const restartButtons = screen.getAllByRole('button', { name: '重新启动' });
    expect(restartButtons.length).toBeGreaterThanOrEqual(1);

    // Failed restart surfaces clear alert error message
    shouldFailNextRestart = true;
    fireEvent.click(restartButtons[restartButtons.length - 1]!);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('端口 5210 被其他进程占用');
    });
  });

  it('auto-wakes a loopback remote-url plugin once on open when offline and port is idle, skips when occupied, and respects member read-only mode', async () => {
    let wakeCalls = 0;
    let healthPortIdle = true;
    let wakeShouldFail = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/plugins/local-studio/wake') && init?.method === 'POST') {
        wakeCalls += 1;
        if (wakeShouldFail) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: { code: 'WAKE_FAILED', message: '启动脚本执行失败' }
            }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            pluginId: 'local-studio',
            action: 'started',
            woken: true,
            portIdle: false,
            port: 5210,
            checkedAt: new Date().toISOString(),
            durationMs: 320,
            message: '已自动唤起「本地内容台」本地服务（端口 5210）',
            health: {
              ok: true,
              pluginId: 'local-studio',
              online: true,
              kind: 'remote-url',
              targetUrl: 'http://127.0.0.1:5210/api/system',
              statusCode: 200,
              portIdle: false,
              port: 5210,
              latencyMs: 12,
              checkedAt: new Date().toISOString(),
              message: '外部服务在线（HTTP 200，12ms）'
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            pluginId: 'local-studio',
            online: false,
            kind: 'remote-url',
            targetUrl: 'http://127.0.0.1:5210/api/system',
            portIdle: healthPortIdle,
            port: 5210,
            latencyMs: 4,
            checkedAt: new Date().toISOString(),
            message: '外部服务离线或不可达'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const autoWakePlugin = makeRemotePlugin({
      id: 'local-studio',
      source: 'registered',
      canRestartService: true,
      canAutoStartService: true,
      workspaceSrc: 'http://127.0.0.1:5210',
      externalUrl: 'http://127.0.0.1:5210',
      manifest: {
        ...makeRemotePlugin().manifest,
        id: 'local-studio',
        name: '本地内容台'
      },
      effectiveWorkspace: {
        kind: 'remote-url',
        url: 'http://127.0.0.1:5210',
        healthUrl: '/api/system',
        useProxy: false,
        restartScript: 'restart.mjs',
        autoStart: true,
        defaultPort: 5210,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      }
    });

    // 1. Offline + portIdle=true -> automatically calls /wake once and mounts iframe
    const { unmount } = render(
      <PluginWorkspaceHost
        plugin={autoWakePlugin}
        variant="cabin"
        toolsPopoverId="plugin-tools-auto-wake"
      />
    );

    await waitFor(() => {
      expect(screen.getByTitle('本地内容台 外部工作区')).toHaveAttribute(
        'src',
        'http://127.0.0.1:5210'
      );
    });
    expect(wakeCalls).toBe(1);
    expect(
      screen.getByText('已自动唤起「本地内容台」本地服务（端口 5210）')
    ).toBeInTheDocument();
    unmount();

    // 2. Offline + portIdle=false (occupied) -> skips /wake and shows clear port-occupied guidance
    wakeCalls = 0;
    healthPortIdle = false;
    const occupiedView = render(
      <PluginWorkspaceHost plugin={autoWakePlugin} variant="cabin" />
    );
    await waitFor(() => {
      expect(screen.getByText(/检测到端口 5210 当前已被占用，已跳过自动唤起/)).toBeInTheDocument();
    });
    expect(wakeCalls).toBe(0);
    occupiedView.unmount();

    // 3. Offline + portIdle=true + wake fails -> attempts ONLY ONCE and falls back to offline card
    wakeCalls = 0;
    healthPortIdle = true;
    wakeShouldFail = true;
    const failView = render(
      <PluginWorkspaceHost plugin={autoWakePlugin} variant="cabin" />
    );
    await waitFor(() => {
      const alerts = screen.getAllByRole('alert');
      expect(alerts.some((el) => el.textContent?.includes('启动脚本执行失败'))).toBe(true);
    });
    expect(wakeCalls).toBe(1);
    expect(screen.getByRole('button', { name: '一键启动服务' })).toBeInTheDocument();
    failView.unmount();

    // 4. Member remote-url plugin in read-only (unauthenticated) state must NOT auto-wake
    wakeCalls = 0;
    wakeShouldFail = false;
    const memberRemotePlugin = makeRemotePlugin({
      id: 'member-local-studio',
      source: 'installed',
      category: 'member',
      canRestartService: true,
      canAutoStartService: true,
      workspaceSrc: 'http://127.0.0.1:5210',
      externalUrl: 'http://127.0.0.1:5210',
      manifest: {
        ...makeRemotePlugin().manifest,
        id: 'member-local-studio',
        name: '会员工作台',
        category: 'member',
        accessTier: 'trial_or_paid'
      },
      effectiveWorkspace: {
        kind: 'remote-url',
        url: 'http://127.0.0.1:5210',
        healthUrl: '/api/system',
        useProxy: false,
        restartScript: 'scripts/restart.mjs',
        autoStart: true,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      }
    });
    render(
      <PluginWorkspaceHost
        plugin={memberRemotePlugin}
        variant="cabin"
        memberStatus={{ authenticated: false, user: null }}
        memberAccessTier="trial_or_paid"
      />
    );
    await waitFor(() => {
      expect(screen.getByText(/当前为只读查看模式/)).toBeInTheDocument();
    });
    expect(wakeCalls).toBe(0);
    expect(screen.queryByRole('button', { name: '一键启动服务' })).not.toBeInTheDocument();
  });

  it('recovers from WebKit "Load failed" on LAN proxy enable via POST /update fallback and keeps loaded iframe visible after parent refresh', async () => {
    const origLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...origLocation,
        hostname: '192.168.1.152',
        origin: 'http://192.168.1.152:4310',
        href: 'http://192.168.1.152:4310/#plugin:creator-studio'
      }
    });

    try {
      const methodsCalled: string[] = [];
      let failBothNetwork = false;
      const pluginBase = makeRemotePlugin({
        externalUrl: 'http://127.0.0.1:8766',
        workspaceSrc: 'http://127.0.0.1:8766',
        effectiveWorkspace: {
          kind: 'remote-url',
          url: 'http://127.0.0.1:8766',
          useProxy: false,
          allowPopups: true,
          allowForms: true,
          allowDownloads: true
        }
      });

      const updatedPlugin = makeRemotePlugin({
        externalUrl: 'http://127.0.0.1:8766',
        workspaceSrc: '/api/plugins/creator-studio/proxy/',
        effectiveWorkspace: {
          kind: 'remote-url',
          url: 'http://127.0.0.1:8766',
          useProxy: true,
          allowPopups: true,
          allowForms: true,
          allowDownloads: true
        }
      });

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input.toString();
          const method = (init?.method ?? 'GET').toUpperCase();
          if (url.includes('/health')) {
            return new Response(
              JSON.stringify({
                ok: true,
                pluginId: 'creator-studio',
                online: true,
                kind: 'remote-url',
                statusCode: 200,
                latencyMs: 8,
                checkedAt: new Date().toISOString(),
                message: '在线'
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (url.endsWith('/api/plugins/creator-studio') && method === 'PATCH') {
            methodsCalled.push('PATCH');
            throw new TypeError('Load failed');
          }
          if (url.endsWith('/api/plugins/creator-studio/update') && method === 'POST') {
            methodsCalled.push('POST:/update');
            if (failBothNetwork) {
              throw new TypeError('Load failed');
            }
            return new Response(
              JSON.stringify({ ok: true, plugin: updatedPlugin, layoutSynced: true }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        })
      );

      // 1. Both PATCH and fallback POST fail -> displays clear Chinese guidance (never raw "Load failed")
      failBothNetwork = true;
      const failView = render(<PluginWorkspaceHost plugin={pluginBase} variant="cabin" />);
      await waitFor(() => {
        expect(screen.getByText('局域网访问需开启同源代理')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole('button', { name: '开启局域网代理并加载' }));
      await waitFor(() => {
        expect(screen.getByText(/无法连接到工作台服务/)).toBeInTheDocument();
      });
      expect(screen.queryByText('Load failed')).not.toBeInTheDocument();
      expect(methodsCalled).toEqual(['PATCH', 'POST:/update']);
      failView.unmount();

      // 2. PATCH throws "Load failed" -> POST /update retry succeeds -> iframe loads & stays loaded after parent rerender
      methodsCalled.length = 0;
      failBothNetwork = false;
      const onDataMutated = vi.fn();
      const { rerender } = render(
        <PluginWorkspaceHost plugin={pluginBase} variant="cabin" onDataMutated={onDataMutated} />
      );
      await waitFor(() => {
        expect(screen.getByText('局域网访问需开启同源代理')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByRole('button', { name: '开启局域网代理并加载' }));

      await waitFor(() => {
        const frame = screen.getByTitle('自媒体运营台 外部工作区') as HTMLIFrameElement;
        expect(frame.getAttribute('src')).toBe('/api/plugins/creator-studio/proxy/');
        expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
      });
      expect(methodsCalled).toEqual(['PATCH', 'POST:/update']);
      expect(onDataMutated).toHaveBeenCalledTimes(1);

      const frameBeforeRefresh = screen.getByTitle('自媒体运营台 外部工作区') as HTMLIFrameElement;
      fireEvent.load(frameBeforeRefresh);
      expect(frameBeforeRefresh.className).toContain('is-loaded');

      // Parent refreshes plugin snapshot with useProxy=true & workspaceSrc='/api/plugins/creator-studio/proxy/'
      rerender(
        <PluginWorkspaceHost plugin={updatedPlugin} variant="cabin" onDataMutated={onDataMutated} />
      );
      const frameAfterRefresh = screen.getByTitle('自媒体运营台 外部工作区') as HTMLIFrameElement;
      expect(frameAfterRefresh.className).toContain('is-loaded');
      expect(screen.queryByText(/正在加载「自媒体运营台」工作区/)).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: origLocation
      });
    }
  });
});
