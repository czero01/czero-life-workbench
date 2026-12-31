// @vitest-environment jsdom
import fs from 'node:fs/promises';
import path from 'node:path';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  PluginManifestSchema,
  pluginToPackManifest,
  resolveRepoRoot,
  type ResolvedPack,
  type ResolvedPlugin
} from '../core/schema/index.js';
import { buildDefaultWorkoutStore } from '../core/energy/types.js';
import { DeepCabinDrawer } from '../core/web/src/components/DeepCabinDrawer.js';
import { EnergyLabWorkspace } from '../core/web/src/components/energy/EnergyLabWorkspace.js';
import { JarvisChatDrawer } from '../core/web/src/components/JarvisChatDrawer.js';
import { MemoWorkspace } from '../core/web/src/components/memo/MemoWorkspace.js';
import { ObsidianWorkspace } from '../core/web/src/components/obsidian/ObsidianWorkspace.js';
import { PomodoroWorkspace } from '../core/web/src/components/pomodoro/PomodoroWorkspace.js';
import { parseHashRoute } from '../core/web/src/utils/hashRoute.js';
import {
  buildJarvisDeepLink,
  subscribeJarvisTrigger,
  triggerJarvis
} from '../core/web/src/utils/jarvisTrigger.js';
import {
  PLUGIN_HOST_BRIDGE_PROTOCOL,
  buildPluginBridgeInitPayload,
  handlePluginBridgeRequest
} from '../core/web/src/utils/pluginHostBridge.js';

const REPO_ROOT = resolveRepoRoot(import.meta.url);
const origFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = origFetch;
  vi.restoreAllMocks();
});

async function loadCorePluginFixture(
  pluginId: string
): Promise<{ plugin: ResolvedPlugin; pack: ResolvedPack }> {
  const raw = JSON.parse(
    await fs.readFile(path.join(REPO_ROOT, 'plugins', pluginId, 'plugin.json'), 'utf-8')
  );
  const manifest = PluginManifestSchema.parse(raw);
  const packManifest = pluginToPackManifest(manifest, 'official')!;
  const plugin: ResolvedPlugin = {
    id: manifest.id,
    source: 'official',
    category: manifest.category ?? 'official',
    enabled: true,
    manifest,
    effectiveNav: manifest.slots.nav,
    effectiveNavLabel: manifest.slots.navLabel ?? manifest.name,
    effectiveWorkspace: manifest.slots.workspace ?? null,
    workspaceSrc: null,
    externalUrl: null,
    ingestEndpoint: `/api/plugins/${manifest.id}/ingest`,
    healthEndpoint: `/api/plugins/${manifest.id}/health`,
    hasIngestToken: false,
    cardCount: manifest.slots.bentoCards.length,
    editable: false
  };
  const pack: ResolvedPack = {
    manifest: packManifest,
    source: manifest.category === 'core' ? 'core' : 'official',
    cards: packManifest.cards.map((c) => ({ ...c, data: null }))
  };
  return { plugin, pack };
}

describe('Unified Jarvis Trigger Foundation — event bus, hash deep links & iframe bridge', () => {
  it('dispatches normalized payloads through the global triggerJarvis substrate', () => {
    const received: unknown[] = [];
    const unsubscribe = subscribeJarvisTrigger((payload) => {
      received.push(payload);
    });

    const ok = triggerJarvis({
      prompt: '  帮我记一条待办：周五提交评审稿  ',
      packId: 'core-focus',
      packName: '待办',
      promptId: 'add-todo-quickly',
      label: '口述记待办'
    });
    unsubscribe();

    expect(ok).toBe(true);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      prompt: '帮我记一条待办：周五提交评审稿',
      packId: 'core-focus',
      packName: '待办',
      promptId: 'add-todo-quickly',
      label: '口述记待办',
      mode: 'prefill'
    });
  });

  it('builds and parses #jarvis?prompt=... deep links while clamping mode to safe prefill', () => {
    const link = buildJarvisDeepLink({
      prompt: '帮我看看最近快到期的会员订阅',
      packId: 'core-subscriptions',
      packName: '订阅管理',
      label: '盘点续费',
      promptId: 'check-upcoming-renewals'
    });
    expect(link.startsWith('#jarvis?')).toBe(true);

    const parsed = parseHashRoute(link);
    expect(parsed.recognized).toBe(true);
    expect(parsed.overlay).toBe('jarvis');
    expect(parsed.jarvisTrigger).toMatchObject({
      prompt: '帮我看看最近快到期的会员订阅',
      packId: 'core-subscriptions',
      packName: '订阅管理',
      label: '盘点续费',
      promptId: 'check-upcoming-renewals',
      mode: 'prefill',
      source: 'deep-link'
    });

    // Even if an untrusted link passes mode=send, parser forces prefill
    const untrusted = parseHashRoute('#jarvis?prompt=hello&mode=send');
    expect(untrusted.jarvisTrigger?.mode).toBe('prefill');
  });

  it('handles czero-plugin-bridge-v1 jarvis.trigger with host-pinned packId and safe remote-url action allowlist', async () => {
    const { plugin, pack } = await loadCorePluginFixture('core-focus');
    const initPayload = buildPluginBridgeInitPayload(plugin, pack) as {
      sdk: { jarvisEsmUrl: string; jarvisUmdUrl: string };
      jarvis: { protocol: string; action: string; deepLinkHash: string };
    };
    expect(initPayload.sdk.jarvisEsmUrl).toBe('/api/plugin-sdk/czero-jarvis.js');
    expect(initPayload.jarvis).toEqual({
      protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
      action: 'jarvis.trigger',
      deepLinkHash: '#jarvis'
    });

    const onTriggerJarvis = vi.fn();
    const okRes = await handlePluginBridgeRequest({
      plugin,
      pack,
      request: {
        protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
        type: 'bridge:request',
        requestId: 'req-j-1',
        action: 'jarvis.trigger',
        params: {
          prompt: '帮我总结今天进度',
          label: '总结今日',
          promptId: 'summary-today'
        }
      },
      onTriggerJarvis,
      allowedActions: new Set(['theme.get', 'jarvis.trigger'])
    });

    expect(okRes.ok).toBe(true);
    expect(onTriggerJarvis).toHaveBeenCalledWith(
      expect.objectContaining({
        packId: 'core-focus',
        packName: '待办',
        prompt: '帮我总结今天进度',
        label: '总结今日',
        mode: 'prefill',
        source: 'bridge-iframe'
      })
    );

    // Remote-url allowlist blocks non-UI bridge actions cleanly
    const blockedRes = await handlePluginBridgeRequest({
      plugin,
      pack,
      request: {
        protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
        type: 'bridge:request',
        requestId: 'req-j-2',
        action: 'kb.query',
        params: {}
      },
      allowedActions: new Set(['theme.get', 'jarvis.trigger'])
    });
    expect(blockedRes.ok).toBe(false);
    expect(blockedRes.error?.code).toBe('PERMISSION_DENIED');
  });
});

describe('All 8 core plugins UI — AI write prompt copy & unified Jarvis trigger buttons', () => {
  it('renders both AI write prompt quick-copy and Jarvis trigger buttons in DeepCabinDrawer for core-focus, core-inbox, core-subscriptions, and core-reading-digest', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    });

    for (const id of [
      'core-focus',
      'core-inbox',
      'core-subscriptions',
      'core-reading-digest'
    ] as const) {
      const { plugin, pack } = await loadCorePluginFixture(id);
      const onTriggerQuickPrompt = vi.fn();
      const { unmount } = render(
        <DeepCabinDrawer
          pack={pack}
          plugin={plugin}
          allPacks={[pack]}
          onClose={vi.fn()}
          onSwitchPack={vi.fn()}
          onToggleItem={vi.fn()}
          onTriggerQuickPrompt={onTriggerQuickPrompt}
        />
      );

      const bar = screen.getByRole('region', {
        name: `${pack.manifest.name} AI 快捷指令`
      });

      // 1-click copy AI write prompt
      const copyBtn = within(bar).getByRole('button', { name: '复制 AI 写入提示词' });
      fireEvent.click(copyBtn);
      await waitFor(() => {
        expect(writeText).toHaveBeenLastCalledWith(
          plugin.manifest.slots.aiWritePrompts![0].prompt
        );
      });

      // Expand preview and switch to 2nd write scenario
      fireEvent.click(
        within(bar).getByRole('button', { name: '预览或切换 AI 写入提示词' })
      );
      expect(
        screen.getByRole('region', { name: `${pack.manifest.name} AI 写入提示词预览` })
      ).toBeTruthy();

      // Trigger Jarvis via quickPrompt button
      const firstQp = plugin.manifest.slots.quickPrompts[0];
      fireEvent.click(within(bar).getByRole('button', { name: new RegExp(firstQp.label) }));
      expect(onTriggerQuickPrompt).toHaveBeenCalledWith({
        packId: id,
        packName: pack.manifest.name,
        promptId: firstQp.id,
        label: firstQp.label,
        prompt: firstQp.prompt
      });

      unmount();
    }
  });

  it('renders AI write prompt copy & Jarvis triggers in EnergyLabWorkspace, PomodoroWorkspace, ObsidianWorkspace, and MemoWorkspace', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    });

    // 1. EnergyLabWorkspace
    {
      const { plugin, pack } = await loadCorePluginFixture('core-energy-lab');
      globalThis.fetch = vi.fn(async () =>
        new Response(JSON.stringify({ ok: true, store: buildDefaultWorkoutStore() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      ) as typeof fetch;
      const onTriggerQuickPrompt = vi.fn();
      const { unmount } = render(
        <EnergyLabWorkspace
          plugin={plugin}
          pack={pack}
          onTriggerQuickPrompt={onTriggerQuickPrompt}
        />
      );
      const copyBtn = await screen.findByRole('button', { name: '复制 AI 写入提示词' });
      fireEvent.click(copyBtn);
      await waitFor(() => {
        expect(writeText).toHaveBeenLastCalledWith(
          plugin.manifest.slots.aiWritePrompts![0].prompt
        );
      });
      fireEvent.click(screen.getByRole('button', { name: /记一下今天的运动与状态/ }));
      expect(onTriggerQuickPrompt).toHaveBeenCalledWith(
        expect.objectContaining({ packId: 'core-energy-lab', promptId: 'log-today-energy' })
      );
      unmount();
    }

    // 2. PomodoroWorkspace
    {
      const { plugin, pack } = await loadCorePluginFixture('core-pomodoro');
      globalThis.fetch = vi.fn(async () =>
        new Response(JSON.stringify({ ok: true, readyChannelCount: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      ) as typeof fetch;
      const onTriggerQuickPrompt = vi.fn();
      const { unmount } = render(
        <PomodoroWorkspace
          plugin={plugin}
          pack={pack}
          onTriggerQuickPrompt={onTriggerQuickPrompt}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: '复制 AI 写入提示词' }));
      await waitFor(() => {
        expect(writeText).toHaveBeenLastCalledWith(
          plugin.manifest.slots.aiWritePrompts![0].prompt
        );
      });
      fireEvent.click(screen.getByRole('button', { name: /帮我挑一件最适合现在专注的事/ }));
      expect(onTriggerQuickPrompt).toHaveBeenCalledWith(
        expect.objectContaining({ packId: 'core-pomodoro', promptId: 'pick-next-pomodoro' })
      );
      unmount();
    }

    // 3. ObsidianWorkspace (empty vault onboarding state still exposes both actions)
    {
      const { plugin } = await loadCorePluginFixture('core-obsidian');
      globalThis.fetch = vi.fn(async () =>
        new Response(JSON.stringify({ ok: true, vaults: [], candidates: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      ) as typeof fetch;
      const onTriggerQuickPrompt = vi.fn();
      const { unmount } = render(
        <ObsidianWorkspace
          plugin={plugin}
          onTriggerQuickPrompt={onTriggerQuickPrompt}
        />
      );
      const copyBtn = await screen.findByRole('button', { name: '复制 AI 写入提示词' });
      fireEvent.click(copyBtn);
      await waitFor(() => {
        expect(writeText).toHaveBeenLastCalledWith(
          plugin.manifest.slots.aiWritePrompts![0].prompt
        );
      });
      fireEvent.click(screen.getByRole('button', { name: /梳理我最近的笔记重点/ }));
      expect(onTriggerQuickPrompt).toHaveBeenCalledWith(
        expect.objectContaining({ packId: 'core-obsidian', promptId: 'summarize-recent-obsidian' })
      );
      unmount();
    }

    // 4. MemoWorkspace
    {
      const { plugin, pack } = await loadCorePluginFixture('core-memo');
      const onTriggerQuickPrompt = vi.fn();
      const { unmount } = render(
        <MemoWorkspace
          plugin={plugin}
          pack={pack}
          onTriggerQuickPrompt={onTriggerQuickPrompt}
        />
      );
      fireEvent.click(screen.getByRole('button', { name: /复制写入提示词/ }));
      await waitFor(() => {
        expect(writeText).toHaveBeenLastCalledWith(
          expect.stringContaining('packId: "core-memo"')
        );
      });
      fireEvent.click(screen.getByRole('button', { name: /问贾维斯/ }));
      expect(onTriggerQuickPrompt).toHaveBeenCalledWith(
        expect.objectContaining({ packId: 'core-memo', promptId: 'dictate-memo' })
      );
      unmount();
    }
  });

  it('displays origin badge chip in JarvisChatDrawer when triggered from a plugin prompt without auto-sending', async () => {
    const { pack } = await loadCorePluginFixture('core-focus');
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const s = String(url);
      if (s.includes('/api/chat/clis')) {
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
      if (s.includes('/api/chat/sessions')) {
        return new Response(JSON.stringify({ sessions: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(
        JSON.stringify({ agents: [], agentPreferences: { defaultModels: {}, linkedAgents: [] } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    globalThis.fetch = fetchMock as typeof fetch;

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
          id: 99,
          packId: 'core-focus',
          packName: '待办',
          label: '待办 · 梳理今天最关键的 3 件事',
          prompt: '帮我看看今天的待办列表，挑出最关键的 3 件事。',
          mode: 'prefill',
          source: 'plugin-action-bar'
        }}
        onConsumePendingPrompt={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('来自：待办 · 梳理今天最关键的 3 件事')).toBeTruthy();
    });
    const composer = screen.getByRole('textbox', {
      name: '输入给贾维斯的指令或问题'
    }) as HTMLTextAreaElement;
    expect(composer.value).toBe('帮我看看今天的待办列表，挑出最关键的 3 件事。');
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes('/api/chat/stream'))
    ).toBe(false);
  });
});
