import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkbenchMcpServer } from '../core/mcp-server/index.js';
import { initSpace, migrateSpace } from '../core/migrator/index.js';
import { MOLD_IDS, atomicWriteJson, resolveRepoRoot } from '../core/schema/index.js';
import { createWorkbenchServer } from '../core/server/index.js';
import { App } from '../core/web/src/App.js';
import { buildMcpConfigs, runMcpConfigCli } from '../scripts/generate-mcp-config.js';

const EXPECTED_PACK_IDS = [
  'core-focus',
  'core-inbox',
  'core-obsidian',
  'core-ledger'
] as const;

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

async function makeTempSpaceDir(prefix = 'czero-e2e-'): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(root);
  return path.join(root, 'my-space');
}

afterEach(async () => {
  cleanup();

  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) {
      await fn();
    }
  }

  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-color-mode');
  document.documentElement.removeAttribute('data-checkbox-style');
  if (typeof window !== 'undefined') {
    window.history.replaceState(null, '', '/');
  }
  document.documentElement.removeAttribute('data-badge-style');
  document.documentElement.removeAttribute('data-divider-style');
  document.documentElement.removeAttribute('data-check-animation');
  document.head.querySelectorAll('link[data-cz-theme-css]').forEach((el) => el.remove());

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

interface SseStreamHandle {
  events: Array<{ event: string; data: Record<string, unknown> }>;
  waitForEventCount: (count: number, timeoutMs?: number) => Promise<void>;
  close: () => void;
}

async function openSseStream(url: string): Promise<SseStreamHandle> {
  return await new Promise((resolve, reject) => {
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const waiters: Array<() => void> = [];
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
            waitForEventCount: async (count: number, timeoutMs = 5000) => {
              if (events.length >= count) return;
              await new Promise<void>((resWait, rejWait) => {
                const timer = setTimeout(() => {
                  rejWait(
                    new Error(
                      `Timed out waiting for ${count} SSE event(s); received ${events.length}`
                    )
                  );
                }, timeoutMs);
                waiters.push(() => {
                  if (events.length >= count) {
                    clearTimeout(timer);
                    resWait();
                  }
                });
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
            waiters.forEach((fn) => fn());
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

function createBridgedEventSourceClass(baseUrl: string) {
  const activeReqs = new Set<http.ClientRequest>();

  class BridgedEventSource {
    onopen: ((ev: Event) => void) | null = null;
    onerror: ((ev: Event) => void) | null = null;
    private listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
    private req: http.ClientRequest;
    private closed = false;

    constructor(url: string) {
      const target = url.startsWith('/') ? `${baseUrl}${url}` : url;
      let buffer = '';
      let opened = false;

      this.req = http.get(target, (res) => {
        res.setEncoding('utf-8');
        res.on('data', (chunk: string) => {
          if (this.closed) return;
          buffer += chunk;
          if (!opened && buffer.includes(': connected')) {
            opened = true;
            this.onopen?.(new Event('open'));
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
              const ev = new MessageEvent(eventName, { data: dataRaw });
              this.listeners.get(eventName)?.forEach((fn) => fn(ev));
            }
          }
        });
      });

      this.req.on('error', () => {
        if (!this.closed) {
          this.onerror?.(new Event('error'));
        }
      });

      activeReqs.add(this.req);
    }

    addEventListener(type: string, listener: (ev: MessageEvent) => void): void {
      if (!this.listeners.has(type)) {
        this.listeners.set(type, new Set());
      }
      this.listeners.get(type)?.add(listener);
    }

    removeEventListener(type: string, listener: (ev: MessageEvent) => void): void {
      this.listeners.get(type)?.delete(listener);
    }

    close(): void {
      this.closed = true;
      this.req.destroy();
      activeReqs.delete(this.req);
    }
  }

  return {
    BridgedEventSource,
    closeAll: () => {
      for (const req of activeReqs) {
        req.destroy();
      }
      activeReqs.clear();
    }
  };
}

async function mountLiveApp(baseUrl: string) {
  const origFetch = globalThis.fetch;
  const origWindowFetch = window.fetch;
  const origEventSource = globalThis.EventSource;

  const bridgedFetch: typeof fetch = (input, init) => {
    if (typeof input === 'string' && input.startsWith('/')) {
      return origFetch(`${baseUrl}${input}`, init);
    }
    if (input instanceof URL && input.origin === window.location.origin) {
      return origFetch(`${baseUrl}${input.pathname}${input.search}`, init);
    }
    return origFetch(input, init);
  };

  const sseBridge = createBridgedEventSourceClass(baseUrl);
  globalThis.fetch = bridgedFetch;
  window.fetch = bridgedFetch;
  (globalThis as unknown as { EventSource: unknown }).EventSource =
    sseBridge.BridgedEventSource;
  (window as unknown as { EventSource: unknown }).EventSource =
    sseBridge.BridgedEventSource;

  const consoleErrors: unknown[] = [];
  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    consoleErrors.push(args);
    origConsoleError(...args);
  };

  const rendered = render(React.createElement(App));

  const restore = () => {
    rendered.unmount();
    sseBridge.closeAll();
    globalThis.fetch = origFetch;
    window.fetch = origWindowFetch;
    (globalThis as unknown as { EventSource: unknown }).EventSource = origEventSource;
    (window as unknown as { EventSource: unknown }).EventSource = origEventSource;
    console.error = origConsoleError;
  };
  cleanups.push(restore);

  return {
    ...rendered,
    consoleErrors,
    restore
  };
}

async function connectMcp(repoRoot: string, spaceDir: string) {
  const { server } = createWorkbenchMcpServer({ repoRoot, spaceDir });
  const client = new Client({ name: 'e2e-mcp-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const close = async () => {
    await client.close();
    await server.close();
  };
  cleanups.push(close);
  return { client, close };
}

describe('C-Zero LifeOS Workbench E2E Acceptance Suite', () => {
  it('E2E 1: loads a clean blank space directly (no my-space.example fallback), renders the core packs and DeepCabinDrawer', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = await makeTempSpaceDir('czero-e2e-1-');

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 60
    });
    cleanups.push(() => srv.close());

    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1A. Fresh blank space (empty spaceDir -> serves blank space directly without demo banner or mutating disk)
    const appBlank = await mountLiveApp(baseUrl);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /你好，今天想推进什么？/ })).toBeTruthy();
    });
    expect(screen.queryByText(/my-space\.example/)).toBeNull();
    expect(screen.queryByText(/当前正在预览内置示例空间/)).toBeNull();

    // Confirm core molds render on Bento home
    expect(appBlank.container.querySelector('[data-mold="checklist-card"]')).not.toBeNull();
    expect(appBlank.container.querySelector('[data-mold="markdown-note"]')).not.toBeNull();
    expect(MOLD_IDS.length).toBe(8);

    // Confirm core packs are present via /api/workbench & represented on Bento home with isDemoFallback=false
    const wbRes = await fetch(`${baseUrl}/api/workbench`);
    expect(wbRes.status).toBe(200);
    const wb = (await wbRes.json()) as {
      isDemoFallback: boolean;
      packs: Array<{ manifest: { id: string; name: string } }>;
    };
    expect(wb.isDemoFallback).toBe(false);
    expect(wb.packs.map((p) => p.manifest.id)).toEqual(
      expect.arrayContaining([...EXPECTED_PACK_IDS])
    );

    const renderedCards = Array.from(
      appBlank.container.querySelectorAll('.bento-card')
    ).map((el) => el.getAttribute('aria-label') ?? '');
    expect(renderedCards.length).toBe(4);
    expect(renderedCards.some((l) => l.includes('待办 - 待办'))).toBe(true);
    expect(renderedCards.some((l) => l.includes('灵感记录 - 灵感记录'))).toBe(true);
    expect(renderedCards.some((l) => l.includes('Obsidian 笔记'))).toBe(true);
    expect(renderedCards.some((l) => l.includes('记账本'))).toBe(true);
    expect(renderedCards.some((l) => l.includes('贾维斯情报舱'))).toBe(false);
    expect(screen.queryByRole('button', { name: '跨板块联动提示' })).toBeNull();

    // Click the 待办 Bento card to open DeepCabinDrawer in 3-column Kanban view
    const todoCardBtn = screen.getByRole('button', {
      name: '待办 - 待办，点击进入深度分舱'
    });
    fireEvent.click(todoCardBtn);

    const dialog = await screen.findByRole('dialog', { name: /待办深度分舱/ });
    expect(within(dialog).getByRole('region', { name: '待办进度看板' })).toBeTruthy();
    expect(within(dialog).getByRole('region', { name: '待处理分栏' })).toBeTruthy();
    expect(within(dialog).getByRole('region', { name: '进行中分栏' })).toBeTruthy();
    expect(within(dialog).getByRole('region', { name: '已完成分栏' })).toBeTruthy();
    expect(within(dialog).queryByText('跨板块联动')).toBeNull();
    expect(within(dialog).getByRole('progressbar', { name: '完成进度' }).getAttribute('aria-valuenow')).toBe('0');

    // Switch pack inside drawer to 灵感记录 -> 待办
    const switcher = within(dialog).getByRole('button', { name: '切换板块' });
    fireEvent.click(switcher);
    const firstMenu = within(dialog).getByRole('navigation', { name: '切换分舱' });
    fireEvent.click(within(firstMenu).getByRole('button', { name: /灵感记录/ }));
    await waitFor(() => {
      expect(
        screen.getByRole('dialog', { name: /灵感记录深度分舱/ })
      ).toBeTruthy();
    });

    fireEvent.click(switcher);
    const options = within(dialog).getByRole('navigation', { name: '切换分舱' });
    expect(options.querySelector('[aria-current]')?.textContent).toContain('灵感记录');
    fireEvent.keyDown(switcher, { key: 'Escape' });
    expect(switcher.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(switcher);
    const search = within(dialog).getByRole('searchbox');
    fireEvent.change(search, { target: { value: '灵感' } });
    fireEvent.click(switcher);
    const menu = within(dialog).getByRole('navigation', { name: '切换分舱' });
    fireEvent.click(within(menu).getByRole('button', { name: /待办/ }));
    expect(dialog.getAttribute('aria-label')).toBe('待办深度分舱');
    expect(within(dialog).queryByRole('navigation')).toBeNull();
    expect((search as HTMLInputElement).value).toBe('');

    expect(appBlank.consoleErrors).toHaveLength(0);
    appBlank.restore();

    // 1B. Initialized blank space via real initSpace + migrateSpace
    const initRes = await initSpace(spaceDir, { repoRoot });
    expect(initRes.fileCount).toBeGreaterThanOrEqual(5);
    const migrateRes = await migrateSpace(spaceDir);
    expect(migrateRes.status).toBe('up-to-date');
    expect(migrateRes.backupDir).toBeTruthy();

    await mountLiveApp(baseUrl);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /你好，今天想推进什么？/ })).toBeTruthy();
    });
    expect(screen.queryByText(/当前正在预览内置示例空间/)).toBeNull();
  });

  it('E2E 2: creates a dynamic custom pack via MCP and renders it in BentoGrid & DeepCabinDrawer with zero React edits', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = await makeTempSpaceDir('czero-e2e-2-');
    await initSpace(spaceDir, { repoRoot });

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 60
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const mcp = await connectMcp(repoRoot, spaceDir);
    const app = await mountLiveApp(baseUrl);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /你好，今天想推进什么？/ })).toBeTruthy();
    });

    const createRes = await mcp.client.callTool({
      name: 'workbench_create_custom_pack',
      arguments: {
        id: 'pour-over-coffee',
        name: '手冲咖啡风味志',
        icon: '☕',
        accentToken: 'amber',
        description: '记录咖啡豆单与手冲参数',
        crossPackLinks: [
          { targetPackId: 'core-focus', relation: '晨间手冲开启深度专注' }
        ],
        cards: [
          {
            id: 'coffee-beans',
            title: '咖啡豆单架',
            mold: 'gallery-shelf',
            defaultSize: '2x1',
            homeFeatured: true,
            initialData: {
              columns: 2,
              items: [
                {
                  id: 'yirgacheffe-1',
                  title: '耶加雪菲·果丁丁',
                  subtitle: '水洗 · 柑橘茉莉花香',
                  status: '在喝',
                  rating: 4.9,
                  coverEmoji: '☕'
                }
              ]
            }
          },
          {
            id: 'brew-recipe-log',
            title: '冲煮笔记',
            mold: 'markdown-note',
            homeFeatured: false,
            initialData: {
              content: 'V60 滤杯，91℃ 水温，15g 粉对 225g 水，总萃取 2 分 10 秒。',
              tags: ['手冲', 'V60']
            }
          }
        ],
        enableImmediately: true
      }
    });
    expect(createRes.isError).toBeFalsy();

    // Verify custom pack renders automatically on BentoGrid & opens in DeepCabinDrawer
    await waitFor(
      () => {
        expect(screen.getByText('咖啡豆单架')).toBeTruthy();
        expect(screen.getByText('耶加雪菲·果丁丁')).toBeTruthy();
      },
      { timeout: 5000 }
    );

    const customCardBtn = screen.getByRole('button', {
      name: /手冲咖啡风味志 - 咖啡豆单架，点击进入深度分舱/
    });
    fireEvent.click(customCardBtn);

    const drawer = await screen.findByRole('dialog', { name: /手冲咖啡风味志深度分舱/ });
    expect(within(drawer).getByText('AI 自造板块')).toBeTruthy();
    expect(within(drawer).getByText('冲煮笔记')).toBeTruthy();
    expect(within(drawer).getByText(/V60 滤杯/)).toBeTruthy();
    expect(app.consoleErrors).toHaveLength(0);
  });

  it('E2E 3: resolves legacy layouts to the single studio without rewriting user data', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = await makeTempSpaceDir('czero-e2e-3-');
    await initSpace(spaceDir, { repoRoot });

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 60
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const cssRes = await fetch(baseUrl + '/api/themes/czero-editorial/stylesheet');
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get('content-type')).toContain('text/css');
    expect(await cssRes.text()).toContain('data-theme="czero-editorial"');

    const file = path.join(spaceDir, 'layout.json');
    const original = JSON.parse(await fs.readFile(file, 'utf-8'));
    for (const activeTheme of ['cozy-journal', 'teenage-synth', 'jarvis-hud', 'obsidian-glass']) {
      const legacy = { ...original, activeTheme, colorMode: 'dark' };
      await atomicWriteJson(file, legacy);
      const result = await (await fetch(baseUrl + '/api/workbench')).json();
      expect(result.layout.activeTheme).toBe('czero-editorial');
      expect(result.layout.colorMode).toBe('dark');
      expect(result.layout.bentoCards).toEqual(original.bentoCards);
      expect(result.warnings.filter((w: string) => w.includes('activeTheme'))).toEqual([]);
      expect(JSON.parse(await fs.readFile(file, 'utf-8'))).toEqual(legacy);
    }
    // An unavailable plugin must not block an appearance change or lose its placements.
    const enabledPacks = [...original.enabledPacks, 'offline-pack'];
    const bentoCards = [...original.bentoCards, {
      packId: 'offline-pack', cardId: 'notes', order: 99, size: '1x1', hidden: false
    }];
    await atomicWriteJson(file, { ...original, enabledPacks, bentoCards });
    for (const colorMode of ['system', 'light', 'dark']) {
      const response = await fetch(baseUrl + '/api/layout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activeTheme: 'czero-editorial', colorMode })
      });
      expect(response.ok).toBe(true);
      const saved = JSON.parse(await fs.readFile(file, 'utf-8'));
      expect(saved).toMatchObject({ colorMode, enabledPacks, bentoCards });
      const snapshot = await (await fetch(baseUrl + '/api/workbench')).json();
      expect(snapshot.layout.colorMode).toBe(colorMode);
    }
    const root = document.documentElement;
    await mountLiveApp(baseUrl);
    await waitFor(() => expect(root.getAttribute('data-theme')).toBe('czero-editorial'));
    expect(screen.queryByLabelText('切换视觉主题')).toBeNull();
    expect(root.getAttribute('data-color-mode')).toBe('dark');
    expect(root.style.getPropertyValue('--cz-bg-canvas')).toBe('#161719');
    expect(document.head.querySelector('link[data-cz-theme-css]')?.getAttribute('href'))
      .toBe('/api/themes/czero-editorial/stylesheet');
  });

  it('E2E 4: pushes SSE updates on both MCP write & direct file edit, and persists mobile checklist toggle to desktop view', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = await makeTempSpaceDir('czero-e2e-4-');
    await initSpace(spaceDir, { repoRoot });

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 60
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const sse = await openSseStream(`${baseUrl}/api/events`);
    cleanups.push(() => sse.close());

    const mcp = await connectMcp(repoRoot, spaceDir);
    const desktopApp = await mountLiveApp(baseUrl);
    const expectSidebarProgress = (done: number, total: number) => {
      const rail = within(screen.getByRole('complementary', { name: '工作台侧边栏' }));
      expect(rail.getByRole('button', { name: `待办，已完成 ${done} 项，共 ${total} 项` })).toBeTruthy();
    };

    await waitFor(() => {
      expect(screen.getByText('本地在线')).toBeTruthy();
    });
    // Blank space has 0 tasks initially so sidebar checklist progress widget is hidden
    expect(
      within(screen.getByRole('complementary', { name: '工作台侧边栏' })).queryByRole('button', {
        name: /待办，已完成/
      })
    ).toBeNull();

    // (a) MCP upsert triggers SSE workbench-update -> live DOM update without manual reload
    const mcpUpsertRes = await mcp.client.callTool({
      name: 'workbench_upsert_data',
      arguments: {
        packId: 'core-focus',
        cardId: 'today-top3',
        operation: 'append',
        payload: {
          groupId: 'todo',
          items: [
            {
              id: 'mcp-sync-task',
              text: 'MCP 实时推送验证任务',
              checked: false,
              priority: 'high'
            }
          ]
        }
      }
    });
    expect(mcpUpsertRes.isError).toBeFalsy();
    await sse.waitForEventCount(1);
    expect(sse.events[0].event).toBe('workbench-update');
    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: /MCP 实时推送验证任务/ })).toBeTruthy();
      expectSidebarProgress(0, 1);
    });

    // (b) Direct file edit inside spaceDir triggers chokidar -> SSE -> live DOM update
    const focusFilePath = path.join(spaceDir, 'data', 'core-focus', 'today-top3.json');
    const currentJson = JSON.parse(await fs.readFile(focusFilePath, 'utf-8')) as {
      title?: string;
      subtitle?: string;
      showProgress?: boolean;
      groups: Array<{
        id: string;
        label: string;
        items: Array<{ id: string; text: string; checked: boolean; priority?: string }>;
      }>;
    };
    currentJson.groups[0].items.push({
      id: 'fs-watch-task',
      text: '直接改文件热更新任务',
      checked: false,
      priority: 'normal'
    });
    await atomicWriteJson(focusFilePath, currentJson);

    await sse.waitForEventCount(2);
    expect(sse.events[1].event).toBe('workbench-update');
    await waitFor(() => {
      expect(screen.getByText('直接改文件热更新任务')).toBeTruthy();
      expectSidebarProgress(0, 2);
    });

    // (c) Simulate mobile viewport (390px) checklist toggle -> POST /api/checklist/toggle -> disk persistence -> fresh desktop load
    desktopApp.restore();

    const origInnerWidth = window.innerWidth;
    // jsdom does not evaluate media queries when innerWidth changes.
    vi.stubGlobal('matchMedia', (query: string) => {
      const maxWidth = /max-width:\s*(\d+)px/.exec(query);
      return Object.assign(new EventTarget(), { matches: !!maxWidth && window.innerWidth <= Number(maxWidth[1]) });
    });
    cleanups.push(() => vi.unstubAllGlobals());
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 390
    });
    window.dispatchEvent(new Event('resize'));
    cleanups.push(() => {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: origInnerWidth
      });
    });

    const mobileApp = await mountLiveApp(baseUrl);
    const targetCheckbox = await screen.findByRole('checkbox', {
      name: /MCP 实时推送验证任务/
    });
    expect(targetCheckbox.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('complementary', { name: '工作台侧边栏' })).toBeNull();

    fireEvent.click(targetCheckbox);

    await waitFor(async () => {
      const saved = JSON.parse(await fs.readFile(focusFilePath, 'utf-8')) as {
        groups: Array<{ items: Array<{ id: string; checked: boolean }> }>;
      };
      const item = saved.groups.flatMap((g) => g.items).find((i) => i.id === 'mcp-sync-task');
      expect(item?.checked).toBe(true);
    });

    mobileApp.restore();

    // Fresh desktop view load reflects the persisted toggle
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1280
    });
    window.dispatchEvent(new Event('resize'));

    await mountLiveApp(baseUrl);
    await waitFor(() => {
      const freshCheckbox = screen.getByRole('checkbox', {
        name: /MCP 实时推送验证任务/
      });
      expect(freshCheckbox.getAttribute('aria-checked')).toBe('true');
      expectSidebarProgress(1, 2);
    });
  });

  it('E2E 5: verifies LAN QR/fallback API, MCP config generator, docs/4 skills, and repo scope boundaries', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = await makeTempSpaceDir('czero-e2e-5-');

    // 1. Live LAN info endpoint with simulated LAN interface
    const lanSrv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      networkInterfaces: () => ({
        en0: [
          {
            address: '192.168.31.88',
            netmask: '255.255.255.0',
            family: 'IPv4',
            mac: '00:11:22:33:44:55',
            internal: false,
            cidr: '192.168.31.88/24'
          }
        ]
      })
    });
    cleanups.push(() => lanSrv.close());
    const lanPort = await lanSrv.start();

    const lanRes = await fetch(`http://127.0.0.1:${lanPort}/api/lan-info`);
    expect(lanRes.status).toBe(200);
    const lanJson = (await lanRes.json()) as {
      port: number;
      preferredUrl: string;
      qrSvg: string;
      qrDataUrl: string;
      troubleshootingHints: string[];
    };
    expect(lanJson.port).toBe(lanPort);
    expect(lanJson.preferredUrl).toBe(`http://192.168.31.88:${lanPort}`);
    expect(lanJson.qrSvg).toContain('<svg');
    expect(lanJson.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(lanJson.troubleshootingHints).toHaveLength(2);

    // 2. Live LAN info endpoint fallback when no physical LAN interface exists
    const noLanSrv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      networkInterfaces: () => ({})
    });
    cleanups.push(() => noLanSrv.close());
    const noLanPort = await noLanSrv.start();

    const noLanRes = await fetch(`http://127.0.0.1:${noLanPort}/api/lan-info`);
    expect(noLanRes.status).toBe(200);
    const noLanJson = (await noLanRes.json()) as {
      port: number;
      preferredUrl: string | null;
      fallbackHint: string;
      troubleshootingHints: string[];
    };
    expect(noLanJson.preferredUrl).toBeNull();
    expect(noLanJson.fallbackHint).toContain(`http://127.0.0.1:${noLanPort}`);
    expect(noLanJson.troubleshootingHints).toHaveLength(2);

    // 3. MCP config generator produces valid JSON/TOML pointing to compiled dist entrypoint
    const generated = buildMcpConfigs({ client: 'all', spaceDir, repoRoot });
    expect(generated.entrypoint).toBe(
      path.join(repoRoot, 'dist', 'server', 'core', 'mcp-server', 'index.js')
    );
    expect(generated.configs.codex?.content).toContain('[mcp_servers.czero_workbench]');
    expect(generated.configs.codex?.content).toContain(generated.entrypoint);
    expect(generated.configs.claude?.mcpJson).toMatchObject({
      mcpServers: {
        'czero-workbench': {
          command: 'node',
          args: [generated.entrypoint],
          env: { CZERO_SPACE_DIR: spaceDir }
        }
      }
    });
    expect(generated.configs.cursor?.mcpJson).toEqual(generated.configs.claude?.mcpJson);
    expect(generated.configs.workbuddy?.mcpJson).toEqual(generated.configs.claude?.mcpJson);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      expect(runMcpConfigCli(['--client', 'all', '--space-dir', spaceDir, '--json'])).toBe(
        0
      );
      const cliOut = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as {
        entrypoint: string;
      };
      expect(cliOut.entrypoint).toBe(generated.entrypoint);
    } finally {
      logSpy.mockRestore();
    }

    // 4. Docs (plain files, NOT symlinks) and 4 built-in skills exist & are non-empty
    for (const docName of ['AGENTS.md', 'CLAUDE.md', 'README.md']) {
      const docPath = path.join(repoRoot, docName);
      const stat = await fs.lstat(docPath);
      expect(stat.isFile(), `${docName} must be a regular file`).toBe(true);
      expect(stat.isSymbolicLink(), `${docName} must NOT be a symlink`).toBe(false);
      const text = await fs.readFile(docPath, 'utf-8');
      expect(text.trim().length).toBeGreaterThan(100);
    }

    const expectedSkills = [
      'onboarding-interview',
      'create-hobby-pack',
      'install-theme-or-pack',
      'upgrade-workbench',
      'publish-workbench-release'
    ];
    for (const skill of expectedSkills) {
      const skillPath = path.join(repoRoot, '.codex', 'skills', skill, 'SKILL.md');
      const text = await fs.readFile(skillPath, 'utf-8');
      expect(text.trim().length).toBeGreaterThan(100);
    }

    // 5. Boundary checks: .gitignore rules & zero free-knowledge-base / EdgeOne preview artifacts
    const gitignore = await fs.readFile(path.join(repoRoot, '.gitignore'), 'utf-8');
    expect(gitignore).toContain('my-space/');
    expect(gitignore).toContain('packs/installed/*');
    expect(gitignore).toContain('themes/installed/*');

    expect(fsSync.existsSync(path.join(repoRoot, 'free-knowledge-base'))).toBe(false);
    expect(fsSync.existsSync(path.join(repoRoot, 'edgeone.json'))).toBe(false);
    expect(fsSync.existsSync(path.join(repoRoot, 'functions'))).toBe(false);
  });
});
