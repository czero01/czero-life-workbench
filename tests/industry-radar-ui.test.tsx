// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectorsHub } from '../core/web/src/components/ConnectorsHub.js';
import { ConnectorWizardModal } from '../core/web/src/components/ConnectorWizardModal.js';
import { resetV2ApiCache } from '../core/web/src/hooks/useV2Api.js';
import type { ConnectorSummary } from '../core/web/src/types/v2.js';
import radarManifest from '../connectors/industry-radar/connector.json';

function makeRadarConnector(overrides?: Partial<ConnectorSummary>): ConnectorSummary {
  return {
    id: 'industry-radar',
    manifest: {
      ...radarManifest,
      source: 'official'
    } as ConnectorSummary['manifest'],
    configured: false,
    enabled: false,
    intervalMinutes: 120,
    status: 'unconfigured',
    settings: {},
    secrets: { hasSecret: false, maskedPreview: '', keys: {} },
    totalSyncedDocs: 0,
    ...overrides
  };
}

function installRadarMockFetch(initialConnector: ConnectorSummary) {
  let connector = structuredClone(initialConnector);
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  const origFetch = globalThis.fetch;

  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });

    const json = (data: unknown) =>
      new Response(JSON.stringify(data), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    if (url === '/api/connectors' && method === 'GET') {
      return json({
        ok: true,
        connectors: [connector],
        healthSummary: {
          totalConnectors: 1,
          configuredCount: connector.configured ? 1 : 0,
          enabledCount: connector.enabled ? 1 : 0,
          healthyCount: connector.status === 'ok' ? 1 : 0,
          errorCount: 0,
          totalSyncedDocs: connector.totalSyncedDocs,
          connectors: []
        }
      });
    }

    if (url === '/api/connectors/industry-radar/test' && method === 'POST') {
      return json({
        ok: true,
        connectorId: 'industry-radar',
        summary: '雷达联通成功！已验证 2/2 个订阅源，共预览到 16 条最新资讯。'
      });
    }

    if (url === '/api/connectors/industry-radar/config' && method === 'POST') {
      const payload = (body ?? {}) as {
        settings?: Record<string, unknown>;
        enabled?: boolean;
        intervalMinutes?: number;
      };
      connector = {
        ...connector,
        configured: true,
        enabled: payload.enabled ?? true,
        intervalMinutes: payload.intervalMinutes ?? 120,
        settings: payload.settings ?? {},
        status: 'idle'
      };
      return json({ ok: true, connector, healthSummary: {} });
    }

    if (url === '/api/connectors/industry-radar/config' && method === 'DELETE') {
      connector = makeRadarConnector();
      return json({ ok: true, connectorId: 'industry-radar', connector, healthSummary: {} });
    }

    if (url === '/api/connectors/industry-radar/sync' && method === 'POST') {
      connector = {
        ...connector,
        status: 'ok',
        totalSyncedDocs: connector.totalSyncedDocs + 5,
        lastSyncAt: new Date().toISOString()
      };
      return json({
        ok: true,
        connectorId: 'industry-radar',
        mode: 'incremental',
        syncedAt: new Date().toISOString(),
        stats: { fetched: 6, added: 5, updated: 0, skipped: 1 },
        summary: '扫描 6 条资讯：新增 5 篇，去重跳过 1 篇',
        connector
      });
    }

    return json({ ok: true });
  }) as typeof fetch;

  return {
    calls,
    restore: () => {
      globalThis.fetch = origFetch;
    }
  };
}

function RadarWizardHarness({ initial }: { initial: ConnectorSummary }) {
  const [connector, setConnector] = React.useState<ConnectorSummary>(initial);
  return (
    <ConnectorWizardModal
      open
      connector={connector}
      onClose={() => {}}
      onSaved={(next) => {
        if (next) setConnector(next);
      }}
    />
  );
}

describe('IndustryRadarManager UI (Subscriptions List, Presets Merge, OPML/JSON Feed & Agent Prompt)', () => {
  let restoreFetch: (() => void) | null = null;

  afterEach(() => {
    cleanup();
    resetV2ApiCache();
    restoreFetch?.();
    restoreFetch = null;
  });

  it('hides industry-radar from ConnectorsHub while temporarily delisted', async () => {
    const mock = installRadarMockFetch(makeRadarConnector());
    restoreFetch = mock.restore;

    render(<ConnectorsHub sseTick={0} />);
    await screen.findByRole('heading', { name: '数据源' });
    expect(screen.queryByRole('button', { name: /配置连接器 行业资讯雷达/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: '资讯订阅' })).toBeNull();
  });

  it('shows empty subscriptions list, supported formats, and Agent import prompt copy when unconfigured', async () => {
    const initial = makeRadarConnector();
    const mock = installRadarMockFetch(initial);
    restoreFetch = mock.restore;

    const copiedTexts: string[] = [];
    const origClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn(async (text: string) => {
          copiedTexts.push(text);
        })
      }
    });

    try {
      render(<RadarWizardHarness initial={initial} />);

      const dialog = await screen.findByRole('dialog', { name: /行业资讯雷达.*管理已订阅资讯/ });
      expect(within(dialog).getByText('已订阅资讯')).toBeTruthy();
      expect(within(dialog).getByText('当前暂无订阅')).toBeTruthy();
      expect(within(dialog).getByText('暂未添加任何资讯订阅')).toBeTruthy();
      expect(within(dialog).getByText('RSS 2.0 / 1.0')).toBeTruthy();
      expect(within(dialog).getByText('Atom 1.0')).toBeTruthy();
      expect(within(dialog).getByText('JSON Feed 1.1')).toBeTruthy();
      expect(within(dialog).getByText('OPML 批量导入')).toBeTruthy();

      // Copy Agent import prompt
      fireEvent.click(within(dialog).getByRole('button', { name: /复制 Agent 帮添提示词/ }));
      expect(await within(dialog).findByText('已复制提示词')).toBeTruthy();
      expect(copiedTexts).toHaveLength(1);
      expect(copiedTexts[0]).toContain('connector_configure');
      expect(copiedTexts[0]).toContain('industry-radar');
      expect(copiedTexts[0]).toContain('JSON Feed 1.1');

      // Click "+ 新增订阅" -> shows all 4 preset packs + 2 custom options
      fireEvent.click(within(dialog).getByRole('button', { name: /新增订阅/ }));
      expect(within(dialog).getByText('新增资讯订阅')).toBeTruthy();
      expect(within(dialog).getByRole('button', { name: /中文科技与效率媒体/ })).toBeTruthy();
      expect(within(dialog).getByRole('button', { name: /海外 AI 与开发者动态/ })).toBeTruthy();
      expect(within(dialog).getByRole('button', { name: /独立开发与创作者增长/ })).toBeTruthy();
      expect(within(dialog).getByRole('button', { name: /商业科技与创投洞察/ })).toBeTruthy();
      expect(within(dialog).getByRole('button', { name: /手动添加 RSS \/ OPML/ })).toBeTruthy();
      expect(within(dialog).getByRole('button', { name: /关键词公开新闻追踪/ })).toBeTruthy();
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: origClipboard
      });
    }
  });

  it('displays existing feeds & keywords, merges presets and OPML feeds without overwriting, and removes feeds cleanly', async () => {
    const initial = makeRadarConnector({
      configured: true,
      enabled: true,
      status: 'ok',
      totalSyncedDocs: 12,
      settings: {
        rssUrls: 'https://www.ruanyifeng.com/blog/atom.xml',
        keywords: ['AI Agent'],
        matchMode: 'all',
        enablePublicSearchFeeds: false
      }
    });
    const mock = installRadarMockFetch(initial);
    restoreFetch = mock.restore;

    render(<RadarWizardHarness initial={initial} />);
    const dialog = await screen.findByRole('dialog', { name: /行业资讯雷达.*管理已订阅资讯/ });
    expect(within(dialog).getByText('已订阅 1 个资讯源')).toBeTruthy();
    expect(within(dialog).getByText('阮一峰的网络日志')).toBeTruthy();
    expect(within(dialog).getByText('AI Agent')).toBeTruthy();

    // Add preset -> merges rather than overwriting existing ruanyifeng feed
    fireEvent.click(within(dialog).getByRole('button', { name: /新增订阅/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: /海外 AI 与开发者动态/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: '添加并同步' }));

    expect(await within(dialog).findByText('已订阅 3 个资讯源')).toBeTruthy();
    expect(within(dialog).getByText('阮一峰的网络日志')).toBeTruthy();
    expect(within(dialog).getByText('Hacker News 首页')).toBeTruthy();
    expect(within(dialog).getByText('OpenAI News')).toBeTruthy();

    // Verify targeted testUrls only tested the newly added URLs
    const testCall = mock.calls.find((c) => c.url === '/api/connectors/industry-radar/test');
    const testedUrls = (testCall?.body as { settings?: { testUrls?: string[] } })?.settings?.testUrls;
    expect(testedUrls).toEqual([
      'https://hnrss.org/frontpage',
      'https://openai.com/news/rss.xml'
    ]);

    // Add custom feed via OPML paste -> merges to 4 feeds
    fireEvent.click(within(dialog).getByRole('button', { name: /新增订阅/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: /手动添加 RSS \/ OPML/ }));
    fireEvent.change(within(dialog).getByLabelText(/订阅链接/), {
      target: {
        value: '<opml><body><outline xmlUrl="https://blog.example.com/feed.json" /></body></opml>'
      }
    });
    expect(within(dialog).getByText(/已识别 1 条有效链接/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '添加并同步' }));

    expect(await within(dialog).findByText('已订阅 4 个资讯源')).toBeTruthy();
    expect(within(dialog).getByText('blog.example.com')).toBeTruthy();

    // Remove the custom feed -> returns to 3 feeds
    fireEvent.click(
      within(dialog).getByRole('button', { name: '移除 https://blog.example.com/feed.json' })
    );
    expect(await within(dialog).findByText('已订阅 3 个资讯源')).toBeTruthy();
    expect(within(dialog).queryByText('blog.example.com')).toBeNull();
  });
});
