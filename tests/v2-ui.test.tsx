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
  ProfileSchema,
  ThemeManifestSchema,
  resolveRepoRoot
} from '../core/schema/index.js';
import type { WorkbenchSnapshot } from '../core/schema/workbench.js';
import { App } from '../core/web/src/App.js';
import { AutopilotMcpHub } from '../core/web/src/components/AutopilotMcpHub.js';
import { ConnectorsHub } from '../core/web/src/components/ConnectorsHub.js';
import { ConnectorWizardModal } from '../core/web/src/components/ConnectorWizardModal.js';
import { JarvisReply } from '../core/web/src/components/JarvisReply.js';
import { JarvisChatDrawer } from '../core/web/src/components/JarvisChatDrawer.js';
import { KnowledgeExplorer } from '../core/web/src/components/KnowledgeExplorer.js';
import { LanQrModal } from '../core/web/src/components/LanQrModal.js';
import { jarvisBrief } from '../core/web/src/components/jarvisBrief.js';
import { bindJarvisGesture } from '../core/web/src/components/jarvisGesture.js';
import {
  fetchConnectors,
  fetchKbStats,
  resetV2ApiCache
} from '../core/web/src/hooks/useV2Api.js';
import type {
  ChatSession,
  CliDetectionReport,
  ConnectorSummary,
  DoctorReport,
  GeneratedMcpConfig,
  KbSearchHit,
  KbStats,
  SchedulerStateResponse
} from '../core/web/src/types/v2.js';
import { renderSafeHighlightedSnippet } from '../core/web/src/utils/safeHighlight.js';

const REPO_ROOT = resolveRepoRoot();

class MockEventSource {
  static instances: MockEventSource[] = [];
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  private listeners = new Map<string, Set<(ev: MessageEvent) => void>>();

  constructor(public url: string) {
    MockEventSource.instances.push(this);
    queueMicrotask(() => {
      this.onopen?.(new Event('open'));
    });
  }

  addEventListener(type: string, listener: (ev: MessageEvent) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)?.add(listener);
  }

  removeEventListener(type: string, listener: (ev: MessageEvent) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  emit(eventName: string, payload: unknown) {
    const ev = new MessageEvent(eventName, { data: JSON.stringify(payload) });
    this.listeners.get(eventName)?.forEach((fn) => fn(ev));
  }

  close() {
    // noop
  }
}

async function buildMockSnapshot(): Promise<WorkbenchSnapshot> {
  const themeIds = ['czero-editorial'];
  const themes = await Promise.all(
    themeIds.map(async (id) => {
      const raw = await fs.readFile(
        path.join(REPO_ROOT, 'themes', id, 'theme.json'),
        'utf-8'
      );
      return {
        manifest: ThemeManifestSchema.parse(JSON.parse(raw)),
        source: 'official' as const,
        stylesheetUrl: `/api/themes/${id}/stylesheet`
      };
    })
  );

  const focusManifest = PackManifestSchema.parse({
    id: 'core-focus',
    name: '今日主焦',
    category: 'core',
    icon: '🎯',
    accentToken: 'coral',
    description: '今日核心三件事',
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

  return {
    schemaVersion: '2.0.0',
    generatedAt: new Date().toISOString(),
    isDemoFallback: false,
    spaceDir: '/tmp/mock-space',
    profile: ProfileSchema.parse({
      schemaVersion: '2.0.0',
      nickname: '阿泽',
      greeting: '早安，阿泽 · 个人贾维斯已就绪',
      todayInsight: '今日重点：跟进报价单并复盘自媒体选题',
      lifeTags: ['AI工作台', '个人知识库']
    }),
    layout: LayoutSchema.parse({
      schemaVersion: '2.0.0',
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: ['core-focus'],
      bentoCards: [
        {
          packId: 'core-focus',
          cardId: 'today-top3',
          size: '2x1',
          order: 0,
          hidden: false
        }
      ]
    }),
    activeTheme: themes[0],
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
                  id: 'g1',
                  label: '核心任务',
                  items: [
                    { id: 't1', text: '核对华南区 Q1 报价单', checked: false, priority: 'high' }
                  ]
                }
              ]
            }
          }
        ]
      }
    ],
    themes,
    crossPackSynergyHints: [],
    warnings: []
  };
}

async function buildMockConnectors(): Promise<ConnectorSummary[]> {
  const connectorIds = [
    'email-imap',
    'local-docs',
    'industry-radar',
    'work-collab',
    'calendar-bills'
  ];

  return Promise.all(
    connectorIds.map(async (id) => {
      const raw = await fs.readFile(
        path.join(REPO_ROOT, 'connectors', id, 'connector.json'),
        'utf-8'
      );
      const manifest = JSON.parse(raw);
      return {
        id,
        manifest: { ...manifest, source: 'official' },
        configured: false,
        enabled: false,
        intervalMinutes: manifest.defaultIntervalMinutes ?? 60,
        settings: {},
        secrets: { hasSecret: false, maskedPreview: '', keys: {} },
        status: 'unconfigured' as const,
        totalSyncedDocs: 0
      };
    })
  );
}

interface MockServerState {
  snapshot: WorkbenchSnapshot;
  connectors: ConnectorSummary[];
  kbStats: KbStats;
  hits: KbSearchHit[];
  cliReport: CliDetectionReport;
  sessions: ChatSession[];
  doctor: DoctorReport;
  scheduler: SchedulerStateResponse;
  mcpConfigs: GeneratedMcpConfig;
  calls: Array<{ method: string; url: string; body?: unknown }>;
  sseStreamBody?: string;
}

function createDefaultMockState(
  snapshot: WorkbenchSnapshot,
  connectors: ConnectorSummary[]
): MockServerState {
  return {
    snapshot,
    connectors,
    kbStats: {
      totalDocuments: 0,
      totalChunks: 0,
      indexSizeBytes: 4096,
      lastSyncedAt: null,
      lastOccurredAt: null,
      byConnector: [],
      bySourceType: []
    },
    hits: [
      {
        chunkId: 'chunk-quote-1',
        docId: 'doc-quote-001',
        chunkIndex: 0,
        title: '华南区客户 Q1 项目报价单确认邮件',
        connectorId: 'email-imap',
        sourceType: 'email',
        author: '王总 <wang@client.example>',
        participants: ['王总', '阿泽'],
        occurredAt: '2026-12-27T08:00:00.000Z',
        tags: ['报价单', '客户'],
        canonicalPath: 'my-space/kb/sources/email-imap/2026-12/doc-quote-001.md',
        score: 9.84,
        snippet:
          '请确认新版 <mark>报价单</mark> 总价 12.8 万<script>window.__xssTriggered=true</script><img src=x onerror="window.__xssTriggered=true">',
        rawText: '请确认新版报价单总价 12.8 万，周三前盖章回复。',
        matchedTerms: ['报价单']
      }
    ],
    cliReport: {
      ok: true,
      checkedAt: new Date().toISOString(),
      platform: 'darwin',
      availableCount: 2,
      recommendedAdapter: 'codex',
      clis: [
        {
          id: 'codex',
          name: 'Codex',
          binary: 'codex',
          available: true,
          resolvedPath: '/usr/local/bin/codex',
          version: '0.9.0',
          supportsMcpAutoWire: true,
          supportsSessionResume: true,
          installHint: 'npm i -g @openai/codex'
        },
        {
          id: 'claude',
          name: 'Claude Code',
          binary: 'claude',
          available: false,
          resolvedPath: null,
          version: null,
          supportsMcpAutoWire: true,
          supportsSessionResume: true,
          installHint: 'npm i -g @anthropic-ai/claude-code'
        },
        {
          id: 'opencode',
          name: 'OpenCode',
          binary: 'opencode',
          available: true,
          resolvedPath: '/usr/local/bin/opencode',
          version: '1.2.0',
          supportsMcpAutoWire: true,
          supportsSessionResume: false,
          installHint: 'brew install opencode'
        },
        {
          id: 'gemini',
          name: 'Gemini CLI',
          binary: 'gemini',
          available: false,
          resolvedPath: null,
          version: null,
          supportsMcpAutoWire: false,
          supportsSessionResume: false,
          installHint: 'npm i -g @google/gemini-cli'
        },
        {
          id: 'custom',
          name: 'Custom CLI',
          binary: 'custom',
          available: false,
          resolvedPath: null,
          version: null,
          supportsMcpAutoWire: false,
          supportsSessionResume: false,
          installHint: '自定义命令行模板'
        }
      ],
      fallbackAdvice: {
        title: '桌面端 AI 同样零门槛接管',
        summary: '使用 WorkBuddy / DeepSeek Harness / Cursor 挂载 MCP 或直接粘贴带上下文提问。',
        steps: [
          '打开「设置」复制 MCP 客户端配置',
          '或点击下方按钮一键复制上下文与提问'
        ],
        supportedGuiClients: ['WorkBuddy', 'DeepSeek Harness', 'Cursor'],
        mcpConfigCommand: 'npm run mcp:config'
      }
    },
    sessions: [
      {
        id: 'sess-initial',
        title: '晨间跨源速览',
        adapterId: 'codex',
        createdAt: '2026-12-27T08:00:00.000Z',
        updatedAt: '2026-12-27T08:00:00.000Z',
        messages: []
      }
    ],
    doctor: {
      ok: true,
      overallStatus: 'warning',
      timestamp: new Date().toISOString(),
      repoRoot: REPO_ROOT,
      spaceDir: '/tmp/mock-space',
      port: 4310,
      platform: 'darwin',
      nodeVersion: 'v24.18.0',
      summary: { pass: 5, warn: 1, fail: 1, total: 7 },
      checks: [
        {
          id: 'node-sqlite',
          title: 'Node.js 与内置 SQLite FTS5',
          status: 'pass',
          summary: 'Node v24.18.0，node:sqlite 与 FTS5 运行正常。'
        },
        {
          id: 'build-artifacts',
          title: '服务端与前端构建产物',
          status: 'warn',
          summary: '建议重新构建产物以同步最新改动。',
          fixCommand: 'npm run build',
          fixHint: '在终端运行构建命令即可修复。'
        },
        {
          id: 'connectors',
          title: '数据源连接器状态',
          status: 'fail',
          summary: '尚未接入任何外部数据源。',
          fixCommand: 'npm run setup'
        }
      ]
    },
    scheduler: {
      ok: true,
      running: true,
      state: {
        schemaVersion: '1.0.0',
        updatedAt: new Date().toISOString(),
        connectorStates: {},
        recentLogs: []
      }
    },
    mcpConfigs: {
      ok: true,
      repoRoot: REPO_ROOT,
      entrypoint: '/repo/dist/server/core/mcp-server/index.js',
      spaceDir: '/tmp/mock-space',
      buildCommand: 'npm run build',
      buildNote: '首次接入前请先执行一次构建',
      client: 'all',
      clients: [
        {
          id: 'codex',
          displayName: 'Codex',
          targetPath: '~/.codex/config.toml',
          format: 'toml',
          copyContent: '[mcp_servers.czero_workbench]\ncommand = "node"',
          setupHint: '粘贴至 ~/.codex/config.toml'
        },
        {
          id: 'claude',
          displayName: 'Claude Code',
          targetPath: '~/.claude.json',
          format: 'json',
          copyContent: '{"mcpServers":{"czero-workbench":{"command":"node"}}}',
          cliCommand: 'claude mcp add czero-workbench -- node index.js',
          setupHint: '运行终端命令或写入 ~/.claude.json'
        },
        {
          id: 'opencode',
          displayName: 'OpenCode',
          targetPath: '~/.config/opencode/opencode.json',
          format: 'json',
          copyContent: '{"mcp":{"czero-workbench":{"type":"local"}}}',
          setupHint: '写入 opencode.json'
        },
        {
          id: 'cursor',
          displayName: 'Cursor',
          targetPath: '.cursor/mcp.json',
          format: 'json',
          copyContent: '{"mcpServers":{"czero-workbench":{"command":"node"}}}',
          setupHint: '在 Cursor MCP 设置中粘贴'
        },
        {
          id: 'workbuddy',
          displayName: 'WorkBuddy',
          targetPath: 'WorkBuddy MCP Settings',
          format: 'json',
          copyContent: '{"mcpServers":{"czero-workbench":{"command":"node"}}}',
          setupHint: '在 WorkBuddy 插件设置中粘贴'
        },
        {
          id: 'deepseek-harness',
          displayName: 'DeepSeek Harness',
          targetPath: 'deepseek-harness mcp.json',
          format: 'json',
          copyContent: '{"mcpServers":{"czero-workbench":{"command":"node"}}}',
          setupHint: '在 DeepSeek Harness MCP 面板导入'
        }
      ]
    },
    calls: []
  };
}

function installMockNetwork(state: MockServerState) {
  const origFetch = globalThis.fetch;
  const origWindowFetch = window.fetch;
  const origES = globalThis.EventSource;
  const origClipboard = navigator.clipboard;

  const writeTextMock = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: writeTextMock }
  });

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    let parsedBody: unknown;
    if (typeof init?.body === 'string') {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    state.calls.push({ method, url: urlStr, body: parsedBody });

    const jsonRes = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' }
      });

    if (urlStr === '/api/workbench' && method === 'GET') {
      return jsonRes(state.snapshot);
    }

    if (urlStr === '/api/layout' && method === 'POST') {
      const patch = (parsedBody ?? {}) as Record<string, unknown>;
      if (typeof patch.activeTheme === 'string') {
        state.snapshot = {
          ...state.snapshot,
          layout: { ...state.snapshot.layout, activeTheme: patch.activeTheme },
          activeTheme:
            state.snapshot.themes.find((t) => t.manifest.id === patch.activeTheme) ??
            state.snapshot.activeTheme
        };
      }
      if (
        patch.colorMode === 'light' ||
        patch.colorMode === 'dark' ||
        patch.colorMode === 'system'
      ) {
        state.snapshot = {
          ...state.snapshot,
          layout: { ...state.snapshot.layout, colorMode: patch.colorMode }
        };
      }
      return jsonRes({ ok: true, layout: state.snapshot.layout });
    }

    if (urlStr === '/api/connectors' && method === 'GET') {
      const configuredCount = state.connectors.filter((c) => c.configured).length;
      const healthyCount = state.connectors.filter((c) => c.status === 'ok').length;
      return jsonRes({
        ok: true,
        connectors: state.connectors,
        healthSummary: {
          totalConnectors: state.connectors.length,
          configuredCount,
          enabledCount: state.connectors.filter((c) => c.enabled).length,
          healthyCount,
          errorCount: 0,
          totalSyncedDocs: state.connectors.reduce((s, c) => s + c.totalSyncedDocs, 0),
          connectors: []
        }
      });
    }

    if (urlStr === '/api/connectors/email-imap/test' && method === 'POST') {
      return jsonRes({
        ok: true,
        connectorId: 'email-imap',
        summary: '连接成功，检测到 4 个文件夹，INBOX 最近 12 封邮件。'
      });
    }

    if (urlStr === '/api/connectors/email-imap/config' && method === 'POST') {
      const body = (parsedBody ?? {}) as {
        settings?: Record<string, unknown>;
        secrets?: Record<string, string | null | undefined>;
        enabled?: boolean;
        intervalMinutes?: number;
      };
      const target = state.connectors.find((c) => c.id === 'email-imap');
      if (target) {
        target.configured = true;
        target.enabled = body.enabled ?? true;
        target.intervalMinutes = body.intervalMinutes ?? 30;
        target.settings = body.settings ?? {};
        target.status = 'idle';
        const nextKeys = { ...(target.secrets?.keys ?? {}) };
        if (body.secrets) {
          for (const [k, v] of Object.entries(body.secrets)) {
            if (v === null) {
              delete nextKeys[k];
            } else if (typeof v === 'string' && v.trim()) {
              const suffix = v.trim().slice(-4);
              nextKeys[k] = { hasSecret: true, maskedPreview: `••••${suffix}` };
            }
          }
        } else if (Object.keys(nextKeys).length === 0) {
          nextKeys.authCode = { hasSecret: true, maskedPreview: '****9f3a' };
        }
        const previews = Object.values(nextKeys).map((m) => m.maskedPreview);
        target.secrets = {
          hasSecret: previews.length > 0,
          maskedPreview:
            previews.length <= 1 ? (previews[0] ?? '') : `${previews[0]} (+${previews.length - 1})`,
          keys: nextKeys
        };
      }
      return jsonRes({ ok: true, connector: target, healthSummary: {} });
    }

    if (urlStr === '/api/connectors/work-collab/config' && method === 'POST') {
      const body = (parsedBody ?? {}) as {
        settings?: Record<string, unknown>;
        secrets?: Record<string, string | null | undefined>;
        enabled?: boolean;
        intervalMinutes?: number;
      };
      const target = state.connectors.find((c) => c.id === 'work-collab');
      if (target) {
        target.configured = true;
        target.enabled = body.enabled ?? true;
        target.intervalMinutes = body.intervalMinutes ?? 60;
        target.settings = body.settings ?? {};
        target.status = 'idle';
        const nextKeys = { ...(target.secrets?.keys ?? {}) };
        if (body.secrets) {
          for (const [k, v] of Object.entries(body.secrets)) {
            if (v === null) {
              delete nextKeys[k];
            } else if (typeof v === 'string' && v.trim()) {
              const suffix = v.trim().slice(-4);
              nextKeys[k] = { hasSecret: true, maskedPreview: `••••${suffix}` };
            }
          }
        }
        const previews = Object.values(nextKeys).map((m) => m.maskedPreview);
        target.secrets = {
          hasSecret: previews.length > 0,
          maskedPreview:
            previews.length <= 1 ? (previews[0] ?? '') : `${previews[0]} (+${previews.length - 1})`,
          keys: nextKeys
        };
      }
      return jsonRes({ ok: true, connector: target, healthSummary: {} });
    }

    if (urlStr === '/api/connectors/work-collab/sync' && method === 'POST') {
      const target = state.connectors.find((c) => c.id === 'work-collab');
      if (target) {
        target.status = 'ok';
        target.totalSyncedDocs = (target.totalSyncedDocs ?? 0) + 4;
        target.lastSyncAt = new Date().toISOString();
      }
      state.kbStats = { ...state.kbStats, totalDocuments: state.kbStats.totalDocuments + 4 };
      return jsonRes({
        ok: true,
        connectorId: 'work-collab',
        mode: 'incremental',
        syncedAt: new Date().toISOString(),
        stats: { fetched: 4, added: 4, updated: 0, skipped: 0 },
        summary: '已同步办公协同账号，获取 4 条记录',
        connector: target,
        kbStats: state.kbStats
      });
    }

    if (urlStr === '/api/connectors/industry-radar/config' && method === 'POST') {
      const body = (parsedBody ?? {}) as {
        settings?: Record<string, unknown>;
        enabled?: boolean;
        intervalMinutes?: number;
      };
      const target = state.connectors.find((c) => c.id === 'industry-radar');
      if (target) {
        target.configured = true;
        target.enabled = body.enabled ?? true;
        target.intervalMinutes = body.intervalMinutes ?? 120;
        target.settings = body.settings ?? {};
        target.status = 'idle';
      }
      return jsonRes({ ok: true, connector: target, healthSummary: {} });
    }

    if (urlStr === '/api/connectors/industry-radar/sync' && method === 'POST') {
      const target = state.connectors.find((c) => c.id === 'industry-radar');
      if (target) {
        target.status = 'ok';
        target.totalSyncedDocs = (target.totalSyncedDocs ?? 0) + 5;
        target.lastSyncAt = new Date().toISOString();
      }
      state.kbStats = { ...state.kbStats, totalDocuments: state.kbStats.totalDocuments + 5 };
      return jsonRes({
        ok: true,
        connectorId: 'industry-radar',
        mode: 'incremental',
        syncedAt: new Date().toISOString(),
        stats: { fetched: 6, added: 5, updated: 0, skipped: 1 },
        summary: '扫描 6 条资讯：新增 5 篇，去重跳过 1 篇',
        connector: target,
        kbStats: state.kbStats
      });
    }

    if (urlStr === '/api/connectors/email-imap/sync' && method === 'POST') {
      const target = state.connectors.find((c) => c.id === 'email-imap');
      if (target) {
        target.status = 'ok';
        target.totalSyncedDocs = 8;
        target.lastSyncAt = new Date().toISOString();
      }
      state.kbStats = { ...state.kbStats, totalDocuments: state.kbStats.totalDocuments + 8 };
      return jsonRes({
        ok: true,
        connectorId: 'email-imap',
        mode: 'incremental',
        syncedAt: new Date().toISOString(),
        stats: { fetched: 10, added: 8, updated: 0, skipped: 2 },
        summary: '已增量同步 8 封新邮件（过滤 2 封验证码噪声）',
        connector: target,
        kbStats: state.kbStats
      });
    }

    if (urlStr.startsWith('/api/connectors/') && urlStr.includes('/config') && method === 'DELETE') {
      const match = /^\/api\/connectors\/([^/?]+)\/config(?:\?(.*))?$/.exec(urlStr);
      const connectorId = match?.[1] ?? '';
      const qs = new URLSearchParams(match?.[2] ?? '');
      const purgeDocs = qs.get('purgeDocs') === 'true';
      const target = state.connectors.find((c) => c.id === connectorId);
      const prevDocs = target?.totalSyncedDocs ?? 0;
      if (target) {
        target.configured = false;
        target.enabled = false;
        target.status = 'unconfigured';
        target.totalSyncedDocs = 0;
        target.secrets = { hasSecret: false, maskedPreview: '', keys: {} };
      }
      if (purgeDocs) {
        state.kbStats = {
          ...state.kbStats,
          totalDocuments: Math.max(0, state.kbStats.totalDocuments - prevDocs)
        };
      }
      return jsonRes({
        ok: true,
        connectorId,
        connector: target,
        healthSummary: {
          totalConnectors: state.connectors.length,
          configuredCount: state.connectors.filter((c) => c.configured).length,
          enabledCount: state.connectors.filter((c) => c.enabled).length,
          healthyCount: state.connectors.filter((c) => c.status === 'ok').length,
          errorCount: 0,
          totalSyncedDocs: state.connectors.reduce((s, c) => s + c.totalSyncedDocs, 0),
          connectors: []
        },
        purgedDocs: purgeDocs,
        ...(purgeDocs
          ? {
              purgeResult: {
                connectorId,
                deletedDocuments: prevDocs,
                deletedChunks: prevDocs * 2,
                deletedFiles: prevDocs
              },
              kbStats: state.kbStats
            }
          : {})
      });
    }

    if (urlStr === '/api/system/document-folders') {
      return jsonRes({ folders: [
        { name: 'Notes', path: '/demo/Documents/Notes', displayPath: '~/Documents/Notes', kind: 'notes', estimatedFiles: 12 },
        { name: 'Desktop', path: '/demo/Desktop', displayPath: '~/Desktop', kind: 'desktop', estimatedFiles: 4 }
      ] });
    }
    if (urlStr.endsWith('/test') && urlStr.startsWith('/api/connectors/')) {
      return jsonRes({ ok: true, details: { totalMatched: 12, pendingCount: 10 } });
    }

    if (urlStr === '/api/system/common-dirs' && method === 'GET') {
      return jsonRes({
        ok: true,
        dirs: [
          {
            label: '文稿 (Documents)',
            path: '/Users/demo/Documents',
            displayPath: '~/Documents',
            exists: true
          },
          {
            label: '桌面 (Desktop)',
            path: '/Users/demo/Desktop',
            displayPath: '~/Desktop',
            exists: true
          }
        ]
      });
    }

    if (urlStr === '/api/system/check-path' && method === 'POST') {
      const body = (parsedBody ?? {}) as { path?: string };
      const p = String(body.path ?? '');
      const exists = p.includes('Documents') || p.includes('Desktop') || p.includes('ValidDir');
      return jsonRes({
        ok: true,
        exists,
        isDirectory: exists,
        resolvedPath: p.replace(/^~/, '/Users/demo'),
        displayPath: p
      });
    }

    if (urlStr === '/api/space/reset' && method === 'POST') {
      return jsonRes({
        ok: true,
        mode: 'clean-start',
        backupDir: 'my-space/.backups/20261229-231500',
        enabledPacks: ['core-focus', 'core-inbox'],
        clearedKb: true,
        clearedChatSessions: false
      });
    }

    if (urlStr.startsWith('/api/connectors/') && urlStr.endsWith('/import') && method === 'POST') {
      const connectorId = urlStr.split('/')[3];
      state.kbStats = { ...state.kbStats, totalDocuments: state.kbStats.totalDocuments + 1 };
      return jsonRes({
        ok: true,
        connectorId,
        importedCount: 1,
        result: { added: 1, updated: 0, skipped: 0 },
        documents: [
          {
            externalId: 'imp-1',
            title: 'wechat-bill.csv',
            sourceType: 'bill',
            occurredAt: new Date().toISOString(),
            tags: ['账单']
          }
        ],
        kbStats: state.kbStats
      });
    }

    if (urlStr === '/api/demo/seed' && method === 'POST') {
      state.kbStats = {
        totalDocuments: 12,
        totalChunks: 20,
        indexSizeBytes: 65536,
        lastSyncedAt: new Date().toISOString(),
        lastOccurredAt: new Date().toISOString(),
        byConnector: [
          {
            connectorId: 'email-imap',
            documentCount: 4,
            chunkCount: 7,
            lastSyncedAt: new Date().toISOString()
          }
        ],
        bySourceType: [{ sourceType: 'email', documentCount: 4 }]
      };
      return jsonRes({
        ok: true,
        seededCount: 12,
        connectorsCovered: [
          'email-imap',
          'local-docs',
          'industry-radar',
          'calendar-bills'
        ],
        result: { added: 12, updated: 0, skipped: 0 },
        kbStats: state.kbStats
      });
    }

    if (urlStr === '/api/kb/stats' && method === 'GET') {
      return jsonRes({ ok: true, ...state.kbStats, stats: state.kbStats });
    }

    if (urlStr.startsWith('/api/kb/search') && method === 'GET') {
      return jsonRes({
        ok: true,
        query: '报价单',
        total: state.hits.length,
        tookMs: 4,
        hits: state.hits
      });
    }

    if (urlStr.startsWith('/api/kb/recent') && method === 'GET') {
      return jsonRes({ ok: true, documents: [], total: 0 });
    }

    if (urlStr.startsWith('/api/kb/docs/doc-quote-001') && method === 'GET') {
      return jsonRes({
        ok: true,
        document: {
          id: 'doc-quote-001',
          connectorId: 'email-imap',
          sourceType: 'email',
          externalId: 'uid-101',
          title: '华南区客户 Q1 项目报价单确认邮件',
          author: '王总 <wang@client.example>',
          participants: ['王总', '阿泽'],
          occurredAt: '2026-12-27T08:00:00.000Z',
          syncedAt: '2026-12-27T08:05:00.000Z',
          tags: ['报价单', '客户'],
          canonicalPath: 'my-space/kb/sources/email-imap/2026-12/doc-quote-001.md',
          contentHash: 'abc123',
          meta: {}
        },
        content: '# 报价单确认\n\n总价 12.8 万元，交付周期 4 周。',
        chunks: [
          {
            id: 'chunk-quote-1',
            docId: 'doc-quote-001',
            chunkIndex: 0,
            heading: '报价单确认',
            rawText: '总价 12.8 万元，交付周期 4 周。',
            charCount: 20,
            tokenEstimate: 12
          }
        ],
        totalChunks: 1
      });
    }

    if (urlStr === '/api/kb/reindex' && method === 'POST') {
      return jsonRes({
        ok: true,
        scannedFiles: 16,
        indexedDocuments: 16,
        indexedChunks: 28,
        skippedFiles: 0,
        errors: [],
        tookMs: 18,
        stats: state.kbStats
      });
    }

    if (urlStr.startsWith('/api/chat/clis') && method === 'GET') {
      return jsonRes(state.cliReport);
    }

    if (urlStr === '/api/chat/sessions' && method === 'GET') {
      return jsonRes({ ok: true, sessions: state.sessions });
    }

    if (urlStr === '/api/chat/sessions' && method === 'POST') {
      const body = (parsedBody ?? {}) as { adapterId?: 'codex'; title?: string };
      const next: ChatSession = {
        id: `sess-${state.sessions.length + 1}`,
        title: body.title || '新对话',
        adapterId: body.adapterId || 'codex',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messages: []
      };
      state.sessions = [next, ...state.sessions];
      return jsonRes({ ok: true, session: next });
    }

    if (urlStr.startsWith('/api/chat/sessions/') && method === 'DELETE') {
      const id = urlStr.split('/').pop();
      state.sessions = state.sessions.filter((s) => s.id !== id);
      return jsonRes({ ok: true, deleted: true, sessionId: id });
    }

    if (urlStr === '/api/chat/stream' && method === 'POST') {
      const ssePayload =
        state.sseStreamBody ??
        [
          `event: agent-event\ndata: ${JSON.stringify({
            type: 'status',
            phase: 'running',
            message: '正在检索本地知识库...',
            timestamp: new Date().toISOString()
          })}\n\n`,
          `event: agent-event\ndata: ${JSON.stringify({
            type: 'tool_call',
            callId: 'c1',
            toolName: 'kb_search',
            server: 'czero-workbench',
            input: { query: '报价单' },
            timestamp: new Date().toISOString()
          })}\n\n`,
          `event: agent-event\ndata: ${JSON.stringify({
            type: 'tool_result',
            callId: 'c1',
            toolName: 'kb_search',
            summary: '命中 1 篇相关邮件',
            retrieval: { mode: 'hybrid', semanticActive: true, semanticModelId: 'bge-base-zh:q8:768' },
            output: { total: 1 },
            timestamp: new Date().toISOString()
          })}\n\n`,
          `event: agent-event\ndata: ${JSON.stringify({
            type: 'text_delta',
            text: '根据邮件记录，华南区 Q1 报价单总价为 ',
            timestamp: new Date().toISOString()
          })}\n\n`,
          `event: agent-event\ndata: ${JSON.stringify({
            type: 'text_delta',
            text: '12.8 万元，建议周三前确认盖章。',
            timestamp: new Date().toISOString()
          })}\n\n`,
          `event: agent-event\ndata: ${JSON.stringify({
            type: 'citation',
            citation: {
              docId: 'doc-quote-001',
              title: '华南区客户 Q1 项目报价单确认邮件',
              sourceLabel: '邮箱 IMAP'
            },
            timestamp: new Date().toISOString()
          })}\n\n`,
          `event: agent-event\ndata: ${JSON.stringify({
            type: 'done',
            sessionId: 'sess-initial',
            fullText: '根据邮件记录，华南区 Q1 报价单总价为 12.8 万元，建议周三前确认盖章。',
            citations: [
              {
                docId: 'doc-quote-001',
                title: '华南区客户 Q1 项目报价单确认邮件',
                sourceLabel: '邮箱 IMAP'
              }
            ],
            toolCallsCount: 1,
            durationMs: 320,
            exitCode: 0,
            timestamp: new Date().toISOString()
          })}\n\n`
        ].join('');

      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(ssePayload));
          controller.close();
        }
      });

      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' }
      });
    }

    if (urlStr === '/api/doctor' && method === 'GET') {
      return jsonRes(state.doctor);
    }

    if (urlStr === '/api/scheduler/state' && method === 'GET') {
      return jsonRes(state.scheduler);
    }

    if (urlStr.startsWith('/api/mcp-configs') && method === 'GET') {
      return jsonRes(state.mcpConfigs);
    }

    return jsonRes({ ok: false, error: `Unhandled mock route: ${method} ${urlStr}` }, 404);
  });

  globalThis.fetch = mockFetch as unknown as typeof fetch;
  window.fetch = mockFetch as unknown as typeof fetch;
  (globalThis as unknown as { EventSource: unknown }).EventSource = MockEventSource;
  (window as unknown as { EventSource: unknown }).EventSource = MockEventSource;

  return {
    writeTextMock,
    restore: () => {
      globalThis.fetch = origFetch;
      window.fetch = origWindowFetch;
      (globalThis as unknown as { EventSource: unknown }).EventSource = origES;
      (window as unknown as { EventSource: unknown }).EventSource = origES;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: origClipboard
      });
    }
  };
}

let restoreNetwork: (() => void) | null = null;

beforeEach(() => {
  MockEventSource.instances = [];
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  resetV2ApiCache();
});

afterEach(() => {
  cleanup();
  restoreNetwork?.();
  restoreNetwork = null;
  window.history.replaceState(null, '', '/');
  resetV2ApiCache();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-color-mode');
  document.head.querySelectorAll('link[data-cz-theme-css]').forEach((el) => el.remove());
});

describe('C-Zero LifeOS v2.0 Frontend UI Suite', () => {
  it('opens the sync section after settings load and on repeat sidebar visits', async () => {
    const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    const fetchMock = window.fetch;
    const gate = Promise.withResolvers<void>();
    window.fetch = async (input, init) => {
      if (String(input) === '/api/doctor') await gate.promise;
      return fetchMock(input, init);
    };
    const startUrl = window.location.href;
    try {
      render(<App />);
      const sidebar = within(await screen.findByRole('complementary', { name: '工作台侧边栏' }));
      const sync = sidebar.getByRole('button', { name: /飞书云空间同步/ });
      fireEvent.click(sync);
      expect(window.location.hash).toBe('#feishu-sync');
      expect(sidebar.queryByRole('tab', { name: '设置' })).toBeNull();
      expect(
        sidebar.getByRole('tablist', { name: '四大工作舱导航' }).getAttribute('data-has-active')
      ).toBe('false');
      expect(document.getElementById('feishu-sync')).toBeNull();
      gate.resolve();
      const panel = await screen.findByRole('region', { name: '飞书云空间同步' });
      expect(panel.id).toBe('feishu-sync');
      fireEvent.click(screen.getByRole('button', { name: '通用' }));
      expect(screen.queryByRole('region', { name: '飞书云空间同步' })).toBeNull();
      fireEvent.click(sync);
      expect(screen.getByRole('region', { name: '飞书云空间同步' })).toBe(panel);
      fireEvent.click(sidebar.getByRole('tab', { name: '工作台' }));
      expect(window.location.hash).toBe('');
    } finally {
      gate.resolve();
      window.history.replaceState(null, '', startUrl);
    }
  });

  it('keeps mobile settings compact and reveals Feishu on repeat visits without losing drafts', async () => {
    const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    const viewport = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal('matchMedia', (query: string) =>
      query.includes('max-width') ? viewport : { matches: false }
    );
    const startUrl = window.location.href;
    try {
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: '个人菜单' }));
      fireEvent.click(screen.getByRole('button', { name: '设置' }));
      const sync = await screen.findByRole('button', { name: /飞书云空间同步：/ });
      expect(screen.queryByRole('region', { name: '数据空间与重置' })).toBeNull();
      fireEvent.click(sync);
      await screen.findByRole('region', { name: '飞书云空间同步' });
      fireEvent.click(screen.getByRole('button', { name: '系统与数据' }));
      const reset = screen.getByRole('region', { name: '数据空间与重置' });
      fireEvent.click(within(reset).getByRole('button', { name: /重置为空白空间/ }));
      const nickname = within(reset).getByRole('textbox');
      fireEvent.change(nickname, { target: { value: '小泽' } });
      fireEvent.click(sync);
      expect(screen.queryByRole('region', { name: '数据空间与重置' })).toBeNull();
      act(() => {
        viewport.matches = false;
        viewport.dispatchEvent(new Event('change'));
      });
      fireEvent.click(screen.getByRole('button', { name: '系统与数据' }));
      expect(within(reset).getByDisplayValue('小泽')).toBe(nickname);
    } finally {
      window.history.replaceState(null, '', startUrl);
      vi.unstubAllGlobals();
    }
  });

  it('changes the QR with the selected LAN address and discards stale codes after a network change', async () => {
    const wifi = 'http://192.168.1.42:4310';
    const ethernet = 'http://10.0.0.5:4310';
    const fetchLanInfo = vi.fn().mockResolvedValueOnce({
      port: 4310, preferredUrl: wifi, qrSvg: '<svg id="wifi"/>', qrDataUrl: null,
      interfaces: [
        { name: 'en0', address: '192.168.1.42', url: wifi },
        { name: 'en5', address: '10.0.0.5', url: ethernet, qrSvg: '<svg id="wired"/>' }
      ]
    }).mockRejectedValueOnce(new Error('网络已断开'));
    render(<LanQrModal open onClose={vi.fn()} fetchLanInfo={fetchLanInfo} />);
    const qr = await screen.findByRole('img', { name: '工作台局域网访问二维码' });
    expect(qr.getAttribute('src')).toContain('wifi');
    expect(screen.getByText(wifi)).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '1' } });
    expect(qr.getAttribute('src')).toContain('wired');
    expect(screen.getByText(ethernet)).toBeTruthy();
    expect(screen.queryByText(wifi)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重新检测' }));
    expect(await screen.findByText('网络已断开')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText(ethernet)).toBeNull();
  });

  it('keeps appearance and sync shortcuts available without checklists and omits the page-width toggle', async () => {
    const snapshot = await buildMockSnapshot();
    snapshot.packs[0].cards = [];
    const state = createDefaultMockState(snapshot, await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    render(<App />);
    const shortcuts = within(await screen.findByRole('group', { name: '快捷操作' }));
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.queryByRole('group', { name: '页面宽度' })).toBeNull();
    expect(shortcuts.queryByRole('button', { name: '标准' })).toBeNull();
    expect(shortcuts.queryByRole('button', { name: '宽屏' })).toBeNull();
    fireEvent.click(shortcuts.getByRole('button', { name: '主题外观' }));
    expect(screen.getByRole('dialog', { name: '主题外观' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '关闭主题外观' }));
    expect(shortcuts.getByRole('button', { name: '手机扫码看' })).toBeTruthy();
    expect(shortcuts.getByRole('button', { name: /飞书云空间同步/ })).toBeTruthy();
    expect(document.querySelector('.work-rail .bar-tools .cz-topbar-sync-badge')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '收起侧边栏' }));
    expect(screen.queryByRole('group', { name: '页面宽度' })).toBeNull();
    expect(screen.queryByRole('button', { name: /切换到(标准宽度|宽屏)/ })).toBeNull();
    const sidebarCss = await fs.readFile(
      path.join(resolveRepoRoot(), 'core', 'web', 'src', 'styles', 'sidebar.css'),
      'utf8'
    );
    expect(sidebarCss).toContain('--page-width: 100%;');
    expect(sidebarCss).toContain('--rail-edge: 16px;');
    expect(sidebarCss).toContain('--rail-gap: 20px;');
    expect(sidebarCss).not.toContain('.rail-width');
    expect(state.calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('keeps desktop shortcuts usable when folded and opens a specific checklist over the current cabin', async () => {
    const snapshot = await buildMockSnapshot();
    const cards = snapshot.packs[0].cards;
    cards.push({ ...cards[0], id: 'follow-up', title: '跟进清单', data: {
      groups: [{ id: 'today', label: '今天', items: [
        { id: 'quote', text: '检查报价', checked: true, priority: 'normal' },
        { id: 'confirm', text: '确认时间', checked: false, priority: 'normal' }
      ] }], showProgress: true
    } });
    const state = createDefaultMockState(snapshot, await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    const view = render(<App />);
    const sidebar = within(await screen.findByRole('complementary', { name: '工作台侧边栏' }));
    expect(sidebar.getByRole('meter').getAttribute('aria-valuenow')).toBe('33');
    fireEvent.click(sidebar.getByRole('button', { name: '收起侧边栏' }));
    expect(sidebar.getByRole('button', { name: '我的板块' }).getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(sidebar.getByRole('button', { name: '插件管理' }));
    const manager = screen.getByRole('dialog', { name: '插件管理' });
    expect(within(manager).getByRole('switch', { name: '今日主焦', checked: true })).toBeTruthy();
    fireEvent.click(within(manager).getByRole('button', { name: '关闭插件管理' }));
    const desk = sidebar.getByRole('tab', { name: '工作台' });
    fireEvent.keyDown(desk, { key: 'ArrowDown' });
    const knowledge = sidebar.getByRole('tab', { name: '知识库', selected: true });
    expect(document.activeElement).toBe(knowledge);
    const shortcut = sidebar.getByRole('button', { name: /跟进清单，已完成 1 项/ });
    fireEvent.pointerOver(shortcut);
    expect(sidebar.getByRole('tooltip').textContent).toContain('1/2');
    fireEvent.click(shortcut);
    const drawer = screen.getByRole('dialog', { name: '今日主焦深度分舱' });
    expect(within(drawer).getAllByRole('heading', { level: 3 })[0].textContent).toBe('跟进清单');
    fireEvent.click(within(drawer).getByRole('button', { name: '关闭分舱' }));
    expect(knowledge.getAttribute('aria-selected')).toBe('true');
    view.unmount();
    render(<App />);
    expect(await screen.findByRole('button', { name: '展开侧边栏' })).toBeTruthy();
    expect(state.calls.every(call => call.method === 'GET')).toBe(true);
  });

  it('pairs the original board card and sidebar shortcut with the selected detail in both directions', async () => {
    const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    const transitions: [string | undefined, Element | null][] = [];
    const start = (update: () => void) => {
      transitions.push([document.documentElement.dataset.cabinMotion, document.querySelector('[data-cabin-source]')]);
      update();
      return { finished: Promise.resolve(), skipTransition: vi.fn() };
    };
    const previous = Object.getOwnPropertyDescriptor(document, 'startViewTransition');
    Object.defineProperty(document, 'startViewTransition', { configurable: true, value: start });
    try {
      render(<App />);
      const card = await screen.findByRole('region', { name: /今日主焦 - 今日三件要事/ });
      const shortcut = screen.getByRole('button', { name: /今日三件要事，已完成/ });
      for (const source of [card, shortcut]) {
        source.focus();
        fireEvent.click(within(source).getByText('今日三件要事'));
        const dialog = screen.getByRole('dialog', { name: '今日主焦深度分舱' });
        expect(dialog.dataset.origin).toBe(source === card ? 'card' : 'rail');
        expect(dialog.querySelector('.cabin-subject')?.textContent).toBe('今日三件要事');
        expect(source.isConnected).toBe(true);
        await waitFor(() => expect(document.querySelector('[data-cabin-source]')).toBeNull());
        fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
        await waitFor(() => expect(document.documentElement.dataset.cabinMotion).toBeUndefined());
        expect(document.activeElement).toBe(source);
        expect(dialog.isConnected).toBe(false);
      }
      expect(transitions).toEqual([['open', card], ['close', card], ['open', shortcut], ['close', shortcut]]);
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
      fireEvent.keyDown(card, { key: 'Enter' });
      expect(screen.getByRole('dialog', { name: '今日主焦深度分舱' })).toBeTruthy();
      expect(transitions).toHaveLength(4);
    } finally {
      vi.unstubAllGlobals();
      if (previous) Object.defineProperty(document, 'startViewTransition', previous);
      else Reflect.deleteProperty(document, 'startViewTransition');
    }
  });

  it('keeps the sidebar interactive while a detail panel is open', async () => {
    const snapshot = await buildMockSnapshot();
    const cards = snapshot.packs[0].cards;
    cards.push({
      ...cards[0],
      id: 'extra-list',
      title: '第二清单',
      data: {
        showProgress: true,
        groups: [{ id: 'g', label: '日常', items: [{ id: 'item', text: '测试待办', checked: false, priority: 'normal' }] }]
      }
    });
    const state = createDefaultMockState(snapshot, await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    render(<App />);
    const first = await screen.findByRole('button', { name: /今日三件要事，已完成/ });
    const second = screen.getByRole('button', { name: /第二清单，已完成/ });
    fireEvent.click(first);
    const dialog = screen.getByRole('dialog', { name: '今日主焦深度分舱' });
    expect(dialog.querySelector('.cabin-subject')?.textContent).toBe('今日三件要事');
    const shell = document.querySelector('.cz-desk-layout') as HTMLElement;
    const gutter = shell.style.getPropertyValue('--cabin-gutter');

    fireEvent.click(second);
    expect(screen.getByRole('dialog', { name: '今日主焦深度分舱' }).querySelector('.cabin-subject')?.textContent).toBe('第二清单');
    expect(shell.style.getPropertyValue('--cabin-gutter')).toBe(gutter);

    const nav = screen.getByRole('tablist', { name: '四大工作舱导航' });
    fireEvent.click(within(nav).getByRole('tab', { name: /知识库/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '今日主焦深度分舱' })).toBeNull());
    expect(shell.dataset.cabin).toBe('knowledge');
  });

  it('remembers checklist choices, recomputes progress on sync and drops unavailable shortcuts', async () => {
    const snapshot = await buildMockSnapshot();
    const cards = snapshot.packs[0].cards;
    for (let i = 1; i <= 3; i++) {
      cards.push({ ...cards[0], id: 'list-' + i, title: '清单' + i, data: {
        showProgress: true, groups: [{ id: 'g', label: '日常', items: [
          { id: 'item', text: '待办' + i, checked: true, priority: 'normal' }
        ] }]
      } });
    }
    const state = createDefaultMockState(snapshot, await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    const view = render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '选择侧栏清单' }));
    const picker = within(screen.getByRole('region', { name: '清单进度' }));
    expect(picker.getByRole('checkbox', { name: '清单3' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(picker.getByRole('checkbox', { name: '今日三件要事' }));
    fireEvent.click(picker.getByRole('checkbox', { name: '清单3' }));
    fireEvent.click(picker.getByRole('button', { name: '完成清单选择' }));
    view.unmount();
    render(<App />);
    expect((await screen.findByRole('meter')).getAttribute('aria-valuenow')).toBe('100');
    expect(screen.getByRole('button', { name: /清单3，已完成/ })).toBeTruthy();
    state.snapshot.packs[0].cards = [cards[0]];
    act(() => MockEventSource.instances.at(-1)!.emit('workbench-update', {}));
    await waitFor(() => expect(screen.getByRole('meter').getAttribute('aria-valuenow')).toBe('0'));
    expect(screen.queryByRole('button', { name: /清单3，已完成/ })).toBeNull();
    state.snapshot.packs[0].cards = [{ ...cards[0], data: null, error: '无法读取' }];
    act(() => MockEventSource.instances.at(-1)!.emit('workbench-update', {}));
    await waitFor(() => expect(screen.queryByRole('meter')).toBeNull());
    expect(screen.getByRole('tab', { name: '工作台', selected: true })).toBeTruthy();
  });

  it('opens a temporary sidebar on narrower screens and adapts to phone layout', async () => {
    const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    const narrow = Object.assign(new EventTarget(), { matches: true });
    const phone = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal('matchMedia', (query: string) => query.includes('1099px') ? narrow : phone);
    try {
      render(<App />);
      const toggle = await screen.findByRole('button', { name: '展开侧边栏' });
      expect(screen.queryByRole('group', { name: '页面宽度' })).toBeNull();
      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      fireEvent.keyDown(toggle, { key: 'Escape' });
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      act(() => {
        narrow.matches = false;
        narrow.dispatchEvent(new Event('change'));
      });
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      act(() => {
        phone.matches = true;
        phone.dispatchEvent(new Event('change'));
      });
      expect(screen.queryByRole('complementary', { name: '工作台侧边栏' })).toBeNull();
      expect(screen.getByRole('tablist', { name: '四大工作舱导航' }).getAttribute('aria-orientation')).toBe('horizontal');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('places Settings inside the profile menu and omits the redundant C-Zero LifeOS shortcut', async () => {
    const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    render(React.createElement(App));
    const profile = await screen.findByRole('button', { name: '个人菜单' });
    expect(screen.queryByRole('tab', { name: '设置' })).toBeNull();
    const shortcuts = ['设置', 'AI 一键开箱', '新手引导'];
    for (const name of shortcuts) expect(screen.queryByText(name)).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: '知识库' }));
    expect(screen.getByRole('tab', { name: '知识库', selected: true })).toBeTruthy();
    fireEvent.click(profile);
    const menu = within(profile.parentElement!);
    expect(menu.queryByRole('button', { name: 'C-Zero LifeOS' })).toBeNull();
    for (const name of shortcuts) expect(menu.getByRole('button', { name })).toBeTruthy();
    fireEvent.click(menu.getByRole('button', { name: '设置' }));
    expect(await screen.findByRole('heading', { name: '工作台设置' })).toBeTruthy();
    expect(profile.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(profile);
    expect(
      within(profile.parentElement!).getByRole('button', { name: '设置' }).getAttribute('aria-current')
    ).toBe('page');
  });

  it('guides the user through real controls without changing tabs or writing data', async () => {
    const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    render(React.createElement(App));
    await screen.findByRole('heading', { name: /阿泽/ });
    expect(screen.queryByRole('dialog')).toBeNull();

    const profile = screen.getByRole('button', { name: '个人菜单' });
    fireEvent.click(profile);
    const launcher = screen.getByRole('button', { name: '新手引导' });
    launcher.focus();
    fireEvent.click(launcher);
    const dialog = await screen.findByRole('dialog', { name: '新手初次使用引导' });
    const ui = within(dialog);
    const highlighted = () => document.querySelector('[aria-describedby="tour-description"][data-tour]');
    const next = () => fireEvent.click(ui.getByRole('button', { name: '下一步' }));
    expect(highlighted()).toBe(screen.getByRole('button', { name: /打开贾维斯对话舱/ }));
    expect(document.activeElement).toBe(ui.getByRole('button', { name: '下一步' }));
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(highlighted());
    next();
    expect(highlighted()).toBe(screen.getByRole('button', { name: '网格编排' }));
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(highlighted()?.getAttribute('data-tour')).toBe('packs');
    expect(highlighted()?.textContent).toContain('插件管理');
    fireEvent.click(ui.getByRole('button', { name: '上一步' }));
    expect(highlighted()?.getAttribute('data-tour')).toBe('layout');
    next();
    for (const name of ['连接器', '知识库']) {
      next();
      expect(highlighted()).toBe(screen.getByRole('tab', { name }));
    }
    next();
    expect(ui.getByLabelText('第 6 步，共 6 步')).toBeTruthy();
    expect(highlighted()).toBe(screen.getByRole('button', { name: '个人菜单' }));
    expect(ui.getByRole('heading', { name: '快捷入口与工作台设置' })).toBeTruthy();
    expect(ui.getByText(/MCP 客户端配置/, { selector: 'p' })).toBeTruthy();
    expect(await ui.findByText(/Codex \/ OpenCode/)).toBeTruthy();
    fireEvent.click(ui.getByRole('button', { name: '完成' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(highlighted()).toBeNull();
    expect(document.activeElement).toBe(profile);
    expect(screen.getByRole('tab', { name: '工作台', selected: true })).toBeTruthy();
    expect(state.calls.filter(c => c.method !== 'GET')).toHaveLength(0);
  });

  it('keeps demo seeding explicit, opens a knowledge search and replays from the profile menu', async () => {
    const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    render(React.createElement(App));
    const profile = await screen.findByRole('button', { name: '个人菜单' });
    fireEvent.click(profile);
    fireEvent.click(screen.getByRole('button', { name: '新手引导' }));
    const ui = within(screen.getByRole('dialog', { name: '新手初次使用引导' }));
    for (let i = 0; i < 4; i++) fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(state.calls.some(c => c.url === '/api/demo/seed')).toBe(false);
    fireEvent.click(ui.getByRole('button', { name: /载入 12 条演示数据/ }));
    expect(await ui.findByText(/已收录 12 篇/)).toBeTruthy();
    fireEvent.click(ui.getByRole('button', { name: /试搜.*报价单/ }));
    expect(await screen.findByText('华南区客户 Q1 项目报价单确认邮件')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(profile);
    fireEvent.click(within(profile.parentElement!).getByRole('button', { name: '新手引导' }));
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByRole('heading', { name: '回到工作台' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('tab', { name: '知识库', selected: true })).toBeTruthy();
    expect(document.activeElement).toBe(profile);
  });

  it('hands a click on the spotlighted control to its normal action, including via #tour', async () => {
    const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    const initialUrl = window.location.href;
    window.history.replaceState(null, '', '/#tour');
    try {
      render(React.createElement(App));
      await screen.findByRole('dialog', { name: '新手初次使用引导' });
      fireEvent.click(screen.getByRole('button', { name: /打开贾维斯对话舱/ }));
      expect(await screen.findByRole('dialog', { name: '贾维斯指挥对话舱' })).toBeTruthy();
      expect(screen.queryByRole('dialog', { name: '新手初次使用引导' })).toBeNull();
      expect(window.location.hash).toBe('');
    } finally {
      window.history.replaceState(null, '', initialUrl);
    }
  });

  it('keeps a single live Jarvis shortcut and its tour target across phone rotation', async () => {
    const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    const viewport = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal('matchMedia', (q: string) => q.includes('max-width') ? viewport : { matches: false });
    try {
      render(React.createElement(App));
      const prompt = () => screen.getByRole('button', { name: /打开贾维斯对话舱/ });
      fireEvent.click(await screen.findByRole('button', { name: '个人菜单' }));
      fireEvent.click(screen.getByRole('button', { name: '新手引导' }));
      expect(prompt().closest('.cz-subbar-right')).toBeTruthy();
      expect(prompt().getAttribute('aria-describedby')).toBe('tour-description');
      act(() => {
        viewport.matches = false;
        viewport.dispatchEvent(new Event('change'));
      });
      expect(prompt().closest('.hero-copy')).toBeTruthy();
      expect(prompt().getAttribute('aria-describedby')).toBe('tour-description');
      act(() => {
        viewport.matches = true;
        viewport.dispatchEvent(new Event('change'));
      });
      fireEvent.click(prompt());
      expect(await screen.findByRole('dialog', { name: '贾维斯指挥对话舱' })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('changes packs only for deliberate horizontal swipes outside mobile sheet controls', async () => {
    const snapshot = await buildMockSnapshot();
    const focus = snapshot.packs[0];
    snapshot.layout.enabledPacks.push('core-inbox');
    snapshot.packs.push({
      ...focus,
      manifest: { ...focus.manifest, id: 'disabled-pack', name: '已关闭板块' }
    }, {
      ...focus,
      manifest: { ...focus.manifest, id: 'core-inbox', name: '灵感速记' }
    });
    const state = createDefaultMockState(snapshot, await buildMockConnectors());
    restoreNetwork = installMockNetwork(state).restore;
    vi.stubGlobal('matchMedia', (q: string) => ({
      matches: q.includes('max-width'), addEventListener: vi.fn(), removeEventListener: vi.fn()
    }));
    try {
      render(React.createElement(App));
      fireEvent.click(await screen.findByRole('button', { name: /今日主焦 - 今日三件要事/ }));
      const swipe = (el: HTMLElement, dx: number, dy: number) => {
        const touch = { clientX: 180 + dx, clientY: 300 + dy };
        fireEvent.touchStart(el, { touches: [{ clientX: 180, clientY: 300 }] });
        fireEvent.touchMove(el, { touches: [touch] });
        fireEvent.touchEnd(el, { changedTouches: [touch] });
      };
      const dialog = screen.getByRole('dialog', { name: '今日主焦深度分舱' });
      const panel = dialog.querySelector<HTMLElement>('.cz-panel-body')!;
      swipe(panel, -90, 190);
      swipe(panel, -20, 0);
      swipe(within(dialog).getByRole('searchbox'), -120, 0);
      expect(screen.getByRole('dialog', { name: '今日主焦深度分舱' })).toBeTruthy();
      swipe(panel, -110, 2);
      const inbox = screen.getByRole('dialog', { name: '灵感速记深度分舱' });
      swipe(inbox.querySelector<HTMLElement>('.cz-panel-body')!, 150, 8);
      expect(screen.getByRole('dialog', { name: '今日主焦深度分舱' })).toBeTruthy();
      expect(state.calls.some(c => c.method === 'POST')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('2. navigates 4 cabins, runs email-imap Guided Wizard (showWhen, Test Connection, Save & Sync) + SSE reactivity', async () => {
    const state = createDefaultMockState(
      await buildMockSnapshot(),
      await buildMockConnectors()
    );
    const net = installMockNetwork(state);
    restoreNetwork = net.restore;

    render(React.createElement(App));
    await waitFor(() => {
      expect(screen.getByRole('tablist', { name: '四大工作舱导航' })).toBeTruthy();
    });

    // Switch to Connectors cabin
    const nav = screen.getByRole('tablist', { name: '四大工作舱导航' });
    fireEvent.click(within(nav).getByRole('tab', { name: /连接器/ }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '数据源' })).toBeTruthy();
      expect(screen.getByRole('heading', { name: '邮箱' })).toBeTruthy();
      expect(screen.getByRole('heading', { name: '个人账单' })).toBeTruthy();
      expect(screen.queryByRole('heading', { name: '资讯订阅' })).toBeNull();
      expect(screen.queryByRole('heading', { name: '办公协同' })).toBeNull();
    });

    // Click email-imap card -> opens fine-grained provider picker first (no next-step spoilers)
    fireEvent.click(screen.getByRole('button', { name: /配置连接器 邮箱收件箱/ }));
    const wizard = await screen.findByRole('dialog', { name: /邮箱收件箱.*接入引导向导/ });
    expect(within(wizard).getByText('选择你的邮箱')).toBeTruthy();
    expect(within(wizard).getByText('国内常用邮箱')).toBeTruthy();
    expect(within(wizard).queryByLabelText(/邮箱账号/)).toBeNull();
    expect(within(wizard).queryByText(/测试并开启同步/)).toBeNull();

    // The credentials and collapsible help are on the same page
    fireEvent.click(within(wizard).getByRole('button', { name: /网易 163 邮箱/ }));
    expect(within(wizard).getByText('获取网易 163 授权码')).toBeTruthy();
    fireEvent.click(within(wizard).getByText('获取网易 163 授权码'));
    const step1Links = within(wizard).getAllByRole('link');
    expect(step1Links).toHaveLength(1);
    expect(step1Links[0].textContent).toContain('打开网易 163 邮箱');
    expect(within(wizard).getByLabelText(/163 邮箱账号/)).toBeTruthy();
    expect(within(wizard).queryByText(/测试并开启同步/)).toBeNull();

    // Switch back to picker -> pick 自定义 IMAP -> reveals host/port/tls fields directly
    fireEvent.click(within(wizard).getByRole('button', { name: '切换' }));
    fireEvent.click(within(wizard).getByRole('button', { name: /自定义 IMAP 服务器/ }));
    expect(within(wizard).getByLabelText(/IMAP 服务器地址/)).toBeTruthy();

    // Switch to QQ 邮箱 -> single jump button -> fill credentials -> verify advanced fields collapsed by default
    fireEvent.click(within(wizard).getByRole('button', { name: '切换' }));
    fireEvent.click(within(wizard).getByRole('button', { name: /QQ 邮箱/ }));
    fireEvent.click(wizard.querySelector('summary')!);
    const qqLinks = within(wizard).getAllByRole('link');
    expect(qqLinks).toHaveLength(1);
    expect(qqLinks[0].textContent).toContain('打开 QQ 邮箱');

    expect(within(wizard).queryByRole('button', { name: /下一步/ })).toBeNull();
    expect(within(wizard).queryByLabelText(/IMAP 服务器地址/)).toBeNull();
    expect(within(wizard).queryByLabelText(/首次同步回溯天数/)).toBeNull();
    fireEvent.change(within(wizard).getByLabelText(/QQ 邮箱账号/), {
      target: { value: 'demo@qq.com' }
    });
    fireEvent.change(within(wizard).getByLabelText(/16 位授权码/), {
      target: { value: 'SECRET_AUTH_1234' }
    });

    // One action checks credentials before saving and starting the sync.
    fireEvent.click(within(wizard).getByRole('button', { name: '连接并同步' }));
    expect(await within(wizard).findByText('同步完成，新增 8 条，更新 0 条')).toBeTruthy();
    expect(state.calls.filter((c) => c.url.startsWith('/api/connectors/email-imap/')).map((c) => c.url))
      .toEqual(['/api/connectors/email-imap/test', '/api/connectors/email-imap/config', '/api/connectors/email-imap/sync']);
    const saveCall = state.calls.find(
      (c) => c.method === 'POST' && c.url.includes('/api/connectors/email-imap/config')
    );
    const savedSettings = (saveCall?.body as { settings?: Record<string, unknown> })?.settings;
    expect(savedSettings?.provider).toBe('qq');
    expect(savedSettings?.host).toBe('');

    // Close wizard, verify fine-grained sub-entry chips on 个人账单 omit delisted ICS/CalDAV options
    fireEvent.click(within(wizard).getByRole('button', { name: '关闭' }));
    const billsCard = screen.getByRole('button', { name: /配置连接器 日历与个人账单/ });
    fireEvent.click(within(billsCard).getByRole('button', { name: '更多' }));
    expect(within(billsCard).getByRole('button', { name: '微信账单' })).toBeTruthy();
    expect(within(billsCard).getByRole('button', { name: '支付宝账单' })).toBeTruthy();
    expect(within(billsCard).getByRole('button', { name: '上传账单' })).toBeTruthy();
    expect(within(billsCard).queryByRole('button', { name: 'ICS 日历' })).toBeNull();
    expect(within(billsCard).queryByRole('button', { name: 'CalDAV' })).toBeNull();
    fireEvent.click(within(billsCard).getByRole('button', { name: '支付宝账单' }));
    const alipayWizard = await screen.findByRole('dialog', { name: '同步个人账单' });
    expect(within(alipayWizard).getByRole('tab', { name: /支付宝账单/ }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(within(alipayWizard).getByRole('button', { name: '关闭' }));

    // Verify live SSE kb-updated refreshes badge count automatically
    state.kbStats = { ...state.kbStats, totalDocuments: 25 };
    act(() => {
      MockEventSource.instances[0]?.emit('kb-updated', { reason: 'connector-sync' });
    });
    await waitFor(() => {
      expect(within(nav).getByText('25')).toBeTruthy();
    });
  });

  it('3. renders XSS-safe highlighted snippets in Knowledge Explorer, opens Doc Reader, and attaches context chip to Jarvis Chat Drawer', async () => {
    const state = createDefaultMockState(
      await buildMockSnapshot(),
      await buildMockConnectors()
    );
    state.kbStats.totalDocuments = 16;
    const net = installMockNetwork(state);
    restoreNetwork = net.restore;

    // Direct unit check on XSS safety of renderSafeHighlightedSnippet
    const safeNodes = renderSafeHighlightedSnippet(
      '前缀 <mark>重点</mark> <script>alert(1)</script>'
    );
    expect(safeNodes).toHaveLength(3);

    const { container } = render(React.createElement(App));
    const nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    fireEvent.click(within(nav).getByRole('tab', { name: /知识库/ }));

    const searchInput = await screen.findByLabelText('搜索本地知识库');
    fireEvent.change(searchInput, { target: { value: '报价单' } });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));

    await waitFor(() => {
      expect(screen.getByText('华南区客户 Q1 项目报价单确认邮件')).toBeTruthy();
    });

    // Verify <mark> rendered safely AND zero <script> or <img> XSS execution
    const marks = container.querySelectorAll('mark.cz-kb-mark');
    expect(marks.length).toBeGreaterThanOrEqual(1);
    expect(marks[0].textContent).toBe('报价单');
    expect(container.querySelectorAll('script')).toHaveLength(0);
    expect(container.querySelectorAll('img[onerror]')).toHaveLength(0);
    expect((window as unknown as { __xssTriggered?: boolean }).__xssTriggered).toBeUndefined();

    // Open slide-over Document Detail Reader by clicking the document title directly
    fireEvent.click(screen.getByRole('button', { name: '华南区客户 Q1 项目报价单确认邮件' }));
    const reader = await screen.findByRole('dialog', { name: '知识库原文溯源阅读器' });
    await waitFor(() => {
      expect(within(reader).getByText(/总价 12\.8 万元，交付周期 4 周/)).toBeTruthy();
    });
    fireEvent.click(within(reader).getByRole('button', { name: '关闭' }));

    // Click "带入对话" -> opens Jarvis Chat Drawer with removable context chip!
    fireEvent.click(screen.getByRole('button', { name: '带入对话' }));
    const chatDialog = await screen.findByRole('dialog', { name: '贾维斯指挥对话舱' });
    const chipsBar = within(chatDialog).getByLabelText('已附加的知识库上下文片段');
    expect(within(chipsBar).getByText('华南区客户 Q1 项目报价单确认邮件')).toBeTruthy();

    // Remove context chip
    fireEvent.click(
      within(chipsBar).getByRole('button', { name: /移除上下文 华南区客户 Q1 项目报价单确认邮件/ })
    );
    expect(within(chatDialog).queryByLabelText('已附加的知识库上下文片段')).toBeNull();
  });

  it('zooms only the expanded Jarvis globe and returns to its starting radius on leave', () => {
    const stage = document.createElement('div');
    stage.dataset.expanded = 'true';
    stage.dataset.preview = 'off';
    const heart = document.createElement('button');
    heart.className = 'j-heart';
    stage.append(heart);
    const gesture = bindJarvisGesture(stage, () => {});
    const wheel = (target: HTMLElement, ctrlKey = false) => {
      const e = new WheelEvent('wheel', { deltaY: -360, bubbles: true, cancelable: true, ctrlKey });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    };
    try {
      const radius = gesture.resize(1600, 500);
      expect(wheel(stage)).toBe(false);
      expect(wheel(heart, true)).toBe(false);
      expect(wheel(heart)).toBe(true);
      gesture.advance(1);
      expect(gesture.motion.zoom).toBeGreaterThan(1);
      expect(radius * gesture.motion.zoom).toBeLessThan(250);
      fireEvent.pointerLeave(stage);
      gesture.advance(1);
      expect(gesture.motion.zoom).toBe(1);
      stage.dataset.preview = '2';
      expect(wheel(heart)).toBe(false);
      stage.dataset.preview = 'off';
      stage.dataset.expanded = 'false';
      expect(wheel(heart)).toBe(false);
    } finally {
      gesture.destroy();
    }
    stage.dataset.expanded = 'true';
    expect(wheel(heart)).toBe(false);
  });

  it('rotates the Jarvis field and suppresses the trailing click only after a drag', () => {
    const stage = document.createElement('div');
    const heart = document.createElement('button');
    heart.className = 'j-heart';
    stage.append(heart);
    const clicked = vi.fn();
    heart.addEventListener('click', clicked);
    const gesture = bindJarvisGesture(stage, () => {});
    const pointer = (type: string, clientX: number) => {
      const event = new MouseEvent(type, { bubbles: true, clientX, button: 0 });
      Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 1 } });
      heart.dispatchEvent(event);
    };
    try {
      pointer('pointerdown', 10);
      gesture.advance(0.1);
      expect(gesture.motion.charge).toBeGreaterThan(0);
      pointer('pointermove', 42);
      expect(stage.dataset.gesture).toBe('drag');
      expect(gesture.motion.spinX).toBeGreaterThan(0);
      pointer('pointerup', 42);
      expect(gesture.motion.wave).toBe(0);
      fireEvent.click(heart, { detail: 1 });
      expect(clicked).not.toHaveBeenCalled();
      pointer('pointerdown', 40);
      pointer('pointerup', 40);
      fireEvent.click(heart, { detail: 1 });
      expect(clicked).toHaveBeenCalledTimes(1);
    } finally {
      gesture.destroy();
    }
  });

  it('opens a live brief from the Jarvis link without staging a prompt or sending a message', async () => {
    const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
    state.kbStats.totalDocuments = 17;
    const net = installMockNetwork(state);
    restoreNetwork = net.restore;
    const initialUrl = window.location.href;
    window.history.replaceState(null, '', '/#jarvis');
    try {
      render(React.createElement(App));
      const chat = await screen.findByRole('dialog', { name: '贾维斯指挥对话舱' });
      const ui = within(chat);
      await ui.findByText('本机就绪');
      const kb = ui.getByRole('button', { name: '询问贾维斯 · 个人知识库' });
      fireEvent.pointerOver(kb, { pointerType: 'mouse' });
      await waitFor(() => expect(chat.querySelector('.j-metric strong')?.textContent).toBe('17'));
      expect(kb.getAttribute('aria-pressed')).toBe('false');
      expect(ui.queryByRole('button', { name: '结束简报' })).toBeNull();
      expect((ui.getByLabelText('输入给贾维斯的指令或问题') as HTMLTextAreaElement).value).toBe('');
      fireEvent.pointerOut(kb);
      expect(chat.querySelector('.j-metric')).toBeNull();
      fireEvent.click(ui.getByRole('button', { name: '打开实时简报' }));
      expect(ui.getByText('核对华南区 Q1 报价单')).toBeTruthy();
      expect(chat.querySelector('.j-metric strong')?.textContent).toBe('1');
      fireEvent.click(ui.getByRole('button', { name: '暂停简报' }));
      fireEvent.click(ui.getByRole('button', { name: '查看个人知识库简报' }));
      await waitFor(() => expect(chat.querySelector('.j-metric strong')?.textContent).toBe('17'));
      expect((ui.getByLabelText('输入给贾维斯的指令或问题') as HTMLTextAreaElement).value).toBe('');
      expect(state.sessions).toHaveLength(1);
      expect(state.calls.some(c => c.method === 'POST' && c.url.includes('/chat'))).toBe(false);
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(ui.getByRole('button', { name: '打开实时简报' })).toBeTruthy();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(window.location.hash).toBe('');
    } finally {
      window.history.replaceState(null, '', initialUrl);
    }
  });

  it('keeps Jarvis prompts editable, handles Chinese IME input, and restores a session on request', async () => {
    const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
    state.sessions[0].messages.push({
      id: 'example-answer', role: 'assistant', content: '这是一条历史回复。',
      createdAt: '2026-12-27T08:00:00.000Z'
    });
    const net = installMockNetwork(state);
    restoreNetwork = net.restore;
    render(React.createElement(App));
    fireEvent.click(await screen.findByRole('button', { name: /打开贾维斯对话舱/ }));
    const chat = await screen.findByRole('dialog', { name: '贾维斯指挥对话舱' });
    const ui = within(chat);
    await ui.findByText('本机就绪');
    expect(chat.dataset.compact).toBe('false');
    expect(ui.queryByText('这是一条历史回复。')).toBeNull();
    expect(ui.getAllByRole('button', { name: /询问贾维斯 ·/ })).toHaveLength(4);
    const input = ui.getByLabelText('输入给贾维斯的指令或问题') as HTMLTextAreaElement;
    fireEvent.click(ui.getByRole('button', {name:'询问贾维斯 · 待办'}));
    expect(input.value).toContain('优先级');
    expect(chat.dataset.state).toBe('composing');
    fireEvent.change(input,{target:{value:'保留我的问题'}});
    fireEvent.click(ui.getByRole('button', {name:'询问贾维斯 · 个人知识库'}));
    expect(input.value).toContain('保留我的问题');
    expect(input.value).toContain('知识库');
    fireEvent.keyDown(input,{key:'Enter',isComposing:true,keyCode:229});
    expect(chat.dataset.compact).toBe('false');
    const history=ui.getByRole('button',{name:'切换对话会话'});
    fireEvent.click(history);
    fireEvent.keyDown(window, {key:'Escape'});
    expect(history.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(history);
    fireEvent.click(await ui.findByRole('button',{name:/晨间跨源速览/}));
    expect(await ui.findByText('这是一条历史回复。')).toBeTruthy();
    expect(chat.dataset.compact).toBe('true');
  });

  it('keeps process details folded across deltas and preserves manual toggles', () => {
    const onOpenKbDoc = vi.fn();
    const traces = [
      { toolName: 'read_file', summary: '读取失败', isError: true },
      { toolName: 'kb_search', summary: '命中 3 篇资料' }
    ];
    const { rerender } = render(
      <JarvisReply content="<think>核对资料" statusText="正在检索" onOpenKbDoc={onOpenKbDoc} />
    );
    expect(screen.queryByText('核对资料')).toBeNull();
    rerender(
      <JarvisReply content="<think>核对资料中" traces={traces} statusText="检索完成" onOpenKbDoc={onOpenKbDoc} />
    );
    const process = screen.getByRole('button', { name: /2 次工具调用.*1 次失败/ });
    expect(process.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('read_file')).toBeNull();
    expect(screen.getByText(/工具未返回检索方式/)).toBeTruthy();
    fireEvent.click(process);
    expect(screen.getByText('核对资料中')).toBeTruthy();
    expect(screen.getByText('读取失败')).toBeTruthy();
    // A summary-only step from a persisted session must not expand into an empty pane.
    expect(screen.queryByRole('button', { name: /read_file/ })).toBeNull();
    rerender(
      <JarvisReply content="<think>核对资料中</think>**已核对**" traces={traces} onOpenKbDoc={onOpenKbDoc} />
    );
    expect(process.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('已核对').tagName).toBe('STRONG');
    fireEvent.click(process);
    expect(screen.queryByText('核对资料中')).toBeNull();
    expect(screen.getByText('已核对')).toBeTruthy();

    // Transparent retrieval visibility even when tool disclosure stays collapsed across all modes/reasons
    rerender(
      <JarvisReply
        content="已帮你检索本地资料。"
        traces={[
          {
            toolName: 'mcp__czero-workbench__kb_search',
            summary: '检索命中 2 条',
            retrieval: {
              mode: 'hybrid',
              semanticActive: true,
              semanticModelId: 'bge-base-zh:q8:768',
              semanticCoverage: { embeddedChunks: 6, totalChunks: 12 }
            }
          },
          {
            toolName: 'kb_search',
            summary: '检索命中 1 条',
            retrieval: {
              mode: 'lexical',
              semanticActive: false,
              semanticReason: 'no-match',
              semanticModelId: 'embeddinggemma-300m:q4:512'
            }
          },
          {
            toolName: 'kb_search',
            summary: '调用失败',
            isError: true
          }
        ]}
        onOpenKbDoc={onOpenKbDoc}
      />
    );
    const statuses = screen.getAllByRole('status').map((el) => el.textContent ?? '');
    expect(statuses.some((s) => s.includes('语义混合') && s.includes('BGE Base ZH v1.5') && s.includes('向量覆盖 6 / 12 段'))).toBe(true);
    expect(statuses.some((s) => s.includes('关键词结果') && s.includes('EmbeddingGemma 300M') && s.includes('已查询向量，未命中相关段落'))).toBe(true);
  });

  it('formats Markdown safely and numbers both plain and backticked document citations in reading order', () => {
    const onOpenKbDoc = vi.fn();
    const content = [
      '## 到期安排',
      '',
      '1. **今天**备份 `[doc:doc-b]`',
      '   - 明天再看 [doc:doc-a] 和 [doc:doc-b]',
      '',
      '| 项目 | 金额 |',
      '| --- | ---: |',
      '| `云服务` | 39 |',
      '',
      '> **提醒：**今天*按需续费* [doc:other:1]',
      '',
      '---',
      '',
      '```txt',
      '[doc:example] <think>请保留代码</think>',
      '```',
      '',
      '[说明](https://example.com) [危险](javascript:alert(1))',
      '',
      '<img src="https://example.com/pixel" onerror="alert(1)">'
    ].join('\n');
    const { container } = render(
      <JarvisReply
        content={content}
        citations={[
          { docId: 'doc-a', title: '账单' },
          { docId: 'doc-b', title: '续费通知' },
          { docId: 'doc-a', title: '账单' }
        ]}
        onOpenKbDoc={onOpenKbDoc}
      />
    );
    expect(screen.getByRole('heading', { name: '到期安排', level: 2 })).toBeTruthy();
    expect(container.querySelector('ol ul')).toBeTruthy();
    expect(container.querySelector('blockquote em')?.textContent).toBe('按需续费');
    expect(container.querySelector('blockquote strong')?.textContent).toBe('提醒：');
    expect(container.querySelector('td code')?.textContent).toBe('云服务');
    expect(container.querySelector('hr')).toBeTruthy();
    expect(container.querySelector('pre code')?.textContent).toBe('[doc:example] <think>请保留代码</think>');
    expect(screen.getByRole('button', { name: '复制代码' })).toBeTruthy();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link').getAttribute('rel')).toContain('noopener');
    const references = screen.getAllByRole('button', { name: /查看引用/ });
    expect(references.map((btn) => btn.textContent)).toEqual(['1', '2', '1', '3']);
    fireEvent.click(references[2]);
    expect(onOpenKbDoc).toHaveBeenCalledWith('doc-b');
    const sources = screen.getByRole('button', { name: '3 条引用' });
    expect(screen.queryByText('续费通知')).toBeNull();
    fireEvent.click(sources);
    fireEvent.click(screen.getByRole('button', { name: '2 账单' }));
    expect(onOpenKbDoc).toHaveBeenLastCalledWith('doc-a');
    fireEvent.click(sources);
    expect(screen.queryByText('账单')).toBeNull();
  });

  it('4. toggles Jarvis Chat Drawer via Orb & Cmd/Ctrl+K, streams SSE tool calls + citations, and handles Zero-CLI GUI fallback', async () => {
    const state = createDefaultMockState(
      await buildMockSnapshot(),
      await buildMockConnectors()
    );
    const net = installMockNetwork(state);
    restoreNetwork = net.restore;

    render(React.createElement(App));
    await screen.findByRole('tablist', { name: '四大工作舱导航' });

    // Open via floating Jarvis Orb button
    fireEvent.click(screen.getByRole('button', { name: /打开贾维斯对话舱/ }));
    let chatDialog = await screen.findByRole('dialog', { name: '贾维斯指挥对话舱' });

    // Close via ESC
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '贾维斯指挥对话舱' })).toBeNull();
    });

    // Re-open via Cmd/Ctrl + K
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    chatDialog = await screen.findByRole('dialog', { name: '贾维斯指挥对话舱' });

    // Verify CLI selector dropdown populated & send streaming message
    const cliSelect = await within(chatDialog).findByLabelText('选择本机 AI CLI 引擎');
    await waitFor(() => {
      expect((cliSelect as HTMLSelectElement).value).toBe('codex');
    });

    const input = within(chatDialog).getByLabelText('输入给贾维斯的指令或问题');
    fireEvent.change(input, { target: { value: '帮我查华南区报价单金额' } });
    fireEvent.click(within(chatDialog).getByRole('button', { name: /发送/ }));

    const chat = within(chatDialog);
    await chat.findByText(/华南区 Q1 报价单总价为 12\.8 万元/);
    expect(chat.getByText('语义混合')).toBeTruthy();
    expect(chat.getByText(/BGE Base ZH v1.5/)).toBeTruthy();
    const process = chat.getByRole('button', { name: '1 次工具调用' });
    const sources = chat.getByRole('button', { name: '1 条引用' });
    expect(process.getAttribute('aria-expanded')).toBe('false');
    expect(sources.getAttribute('aria-expanded')).toBe('false');
    expect(chat.queryByText('kb_search')).toBeNull();
    expect(chat.queryByText('华南区客户 Q1 项目报价单确认邮件')).toBeNull();

    fireEvent.click(process);
    expect(chat.getByText('命中 1 篇相关邮件')).toBeTruthy();
    const step = chat.getByRole('button', { name: /kb_search/ });
    expect(step.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(step);
    expect(chat.getByText(/"query": "报价单"/)).toBeTruthy();
    expect(chat.getByText(/"total": 1/)).toBeTruthy();
    fireEvent.click(process);
    expect(chat.queryByText('kb_search')).toBeNull();
    fireEvent.click(sources);

    // Clicking citation opens KB Doc Reader
    const citationBtn = within(chatDialog).getByRole('button', {
      name: /华南区客户 Q1 项目报价单确认邮件/
    });
    fireEvent.click(citationBtn);
    const reader = await screen.findByRole('dialog', { name: '知识库原文溯源阅读器' });
    expect(await within(reader).findByText(/交付周期 4 周/)).toBeTruthy();
    fireEvent.click(within(reader).getByRole('button', { name: '关闭' }));

    // Test Zero-CLI Graceful Fallback card
    cleanup();
    state.cliReport = {
      ...state.cliReport,
      availableCount: 0,
      recommendedAdapter: null,
      clis: state.cliReport.clis.map((c) => ({ ...c, available: false }))
    };

    render(React.createElement(App));
    await screen.findByRole('tablist', { name: '四大工作舱导航' });
    fireEvent.click(screen.getByRole('button', { name: /打开贾维斯对话舱/ }));
    const fallbackChat = await screen.findByRole('dialog', { name: '贾维斯指挥对话舱' });

    const fallbackCard = await within(fallbackChat).findByLabelText(
      '桌面端 GUI Agent 优雅降级指引'
    );
    expect(within(fallbackCard).getByText('WorkBuddy')).toBeTruthy();
    expect(within(fallbackCard).getByText('DeepSeek Harness')).toBeTruthy();
    expect(within(fallbackCard).getByText('Cursor')).toBeTruthy();

    fireEvent.click(within(fallbackCard).getByRole('button', { name: /复制上下文 \+ 提问/ }));
    await waitFor(() => {
      expect(net.writeTextMock).toHaveBeenCalled();
    });

    fireEvent.click(within(fallbackCard).getByRole('button', { name: /前往 MCP 一键配置/ }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '工作台设置' })).toBeTruthy();
    });
  });

  it('5. renders Settings Hub (Live Doctor + fix copy and all 6 MCP client tabs, without removed daily briefing panel)', async () => {
    const state = createDefaultMockState(
      await buildMockSnapshot(),
      await buildMockConnectors()
    );
    const net = installMockNetwork(state);
    restoreNetwork = net.restore;

    render(React.createElement(App));
    await screen.findByRole('tablist', { name: '四大工作舱导航' });
    fireEvent.click(screen.getByRole('button', { name: '个人菜单' }));
    fireEvent.click(screen.getByRole('button', { name: '设置' }));

    fireEvent.click(await screen.findByRole('button', { name: '系统与数据' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: '工作台设置' })).toBeTruthy();
      expect(screen.getByRole('region', { name: '运行环境' })).toBeTruthy();
      expect(window.location.hash).toBe('#settings/system');
      expect(screen.queryByRole('region', { name: '每日晨报' })).toBeNull();
      expect(screen.getByText('Node.js 与内置 SQLite FTS5')).toBeTruthy();
    });

    // Copy doctor fix command
    const copyFixBtns = screen.getAllByRole('button', { name: '复制修复命令' });
    fireEvent.click(copyFixBtns[0]);
    await waitFor(() => {
      expect(net.writeTextMock).toHaveBeenCalledWith('npm run build');
    });

    fireEvent.click(screen.getByRole('button', { name: 'AI 与 MCP' }));
    expect(window.location.hash).toBe('#settings/agents');
    for (const name of ['本机 AI 引擎', 'MCP 客户端配置']) {
      expect(screen.getByRole('region', { name })).toBeTruthy();
    }
    // Verify all 6 MCP client tabs & copy functionality
    const mcpTabList = screen.getByRole('tablist', { name: '选择外部 AI 客户端' });
    for (const label of [
      'Codex',
      'Claude Code',
      'OpenCode',
      'Cursor',
      'WorkBuddy',
      'DeepSeek Harness'
    ]) {
      expect(within(mcpTabList).getByRole('tab', { name: label })).toBeTruthy();
    }

    fireEvent.click(within(mcpTabList).getByRole('tab', { name: 'DeepSeek Harness' }));
    expect(screen.getByText(/deepseek-harness mcp\.json/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '一键复制配置' }));
    await waitFor(() => {
      expect(net.writeTextMock).toHaveBeenCalledWith(
        '{"mcpServers":{"czero-workbench":{"command":"node"}}}'
      );
    });
  });

  it('6. supports connector file import, chat session create/delete, and mid-stream abort', async () => {
    const state = createDefaultMockState(
      await buildMockSnapshot(),
      await buildMockConnectors()
    );
    const net = installMockNetwork(state);
    restoreNetwork = net.restore;

    render(React.createElement(App));
    const nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    fireEvent.click(within(nav).getByRole('tab', { name: /连接器/ }));

    // Trigger file import on a supportsFileImport connector (local-docs)
    const localDocsCard = await screen.findByRole('button', {
      name: /配置连接器 本地文档与笔记/
    });
    fireEvent.click(within(localDocsCard).getByRole('button', { name: '更多' }));
    fireEvent.click(within(localDocsCard).getByRole('button', { name: '导入文件' }));
    const importDialog = await screen.findByRole('dialog', {
      name: /向 本地文档与笔记 导入文件/
    });

    const fileInput = within(importDialog).getByLabelText('选择要导入的文件');
    const mockFile = new File(['# 测试笔记\n核心结论'], 'note.md', {
      type: 'text/markdown'
    });
    fireEvent.change(fileInput, { target: { files: [mockFile] } });

    await waitFor(() => {
      expect(screen.getByText(/已向「本地文档与笔记」导入 1 份文档/)).toBeTruthy();
    });

    // Open Jarvis Chat Drawer and create + delete a session
    fireEvent.click(screen.getByRole('button', { name: /打开贾维斯对话舱/ }));
    const chatDialog = await screen.findByRole('dialog', { name: '贾维斯指挥对话舱' });
    await within(chatDialog).findByLabelText('切换对话会话');

    fireEvent.click(within(chatDialog).getByRole('button', { name: /新对话/ }));
    await waitFor(() => {
      expect(state.sessions.length).toBe(2);
    });

    fireEvent.click(within(chatDialog).getByRole('button', { name: '删除当前会话' }));
    await waitFor(() => {
      expect(state.sessions.length).toBe(1);
    });
  });

  it('7. demotes demo seed in ConnectorsHub, shows zero-source guide, supports 查看已同步文档, purgeDocs disconnect & Escape modal close', async () => {
    const connectors = await buildMockConnectors();
    const state = createDefaultMockState(await buildMockSnapshot(), connectors);
    restoreNetwork = installMockNetwork(state).restore;

    const onOpenKnowledge = vi.fn();
    const onDataMutated = vi.fn();

    render(
      <ConnectorsHub
        sseTick={0}
        onOpenKnowledge={onOpenKnowledge}
        onDataMutated={onDataMutated}
      />
    );

    // Primary header CTA is 导入本地文件; demo seed is demoted to a quiet ghost button
    const importBtn = await screen.findByRole('button', { name: /导入本地文件/ });
    expect(importBtn.className).toContain('is-primary');
    const demoBtn = screen.getByRole('button', { name: /体验示例数据（载入 12 条演示文档）/ });
    expect(demoBtn.className).not.toContain('is-primary');
    expect(demoBtn.className).toContain('cz-btn-ghost');
    expect(screen.queryByText('自媒体报表')).toBeNull();
    expect(screen.queryByText('聊天记录')).toBeNull();
    expect(screen.queryByRole('button', { name: /粘贴对话摘录/ })).toBeNull();

    expect(screen.getByRole('region', { name: '本机资料' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '在线服务' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '测试连接' })).toBeNull();
    expect(screen.queryByRole('button', { name: '断开' })).toBeNull();

    // Open Upload File dialog via header CTA and close with Escape
    fireEvent.click(importBtn);
    expect(await screen.findByRole('dialog', { name: /导入文件/ })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /导入文件/ })).toBeNull();
    });

    // Now test a configured connector with synced docs -> 查看已同步文档 + disconnect with purgeDocs
    cleanup();
    const emailConn = connectors.find((c) => c.id === 'email-imap')!;
    emailConn.configured = true;
    emailConn.enabled = true;
    emailConn.status = 'ok';
    emailConn.totalSyncedDocs = 6;
    state.kbStats.totalDocuments = 6;

    render(
      <ConnectorsHub
        sseTick={1}
        onOpenKnowledge={onOpenKnowledge}
        onDataMutated={onDataMutated}
      />
    );

    const emailCard = await screen.findByRole('button', { name: /配置连接器 邮箱收件箱/ });
    // Beginner zero-source banner disappears once at least 1 connector is configured
    expect(screen.queryByRole('region', { name: '新手数据源接入建议' })).toBeNull();

    fireEvent.click(within(emailCard).getByRole('button', { name: '更多' }));
    fireEvent.click(within(emailCard).getByRole('button', { name: /查看已同步文档/ }));
    expect(onOpenKnowledge).toHaveBeenCalledWith('email-imap');

    // Disconnect with purgeDocs checkbox checked
    fireEvent.click(within(emailCard).getByRole('button', { name: '断开' }));
    const purgeCheckbox = within(emailCard).getByLabelText('同时清理该数据源已入库的知识库文档');
    fireEvent.click(purgeCheckbox);
    fireEvent.click(within(emailCard).getByRole('button', { name: '确认断开' }));

    await waitFor(() => {
      expect(
        state.calls.some(
          (c) =>
            c.method === 'DELETE' &&
            c.url === '/api/connectors/email-imap/config?purgeDocs=true'
        )
      ).toBe(true);
    });
    expect(onDataMutated).toHaveBeenCalled();
    expect(await screen.findByText(/清理了 6 篇已入库知识库文档/)).toBeTruthy();
  });

  it.each(['calendar-bills'])(
    'previews %s locally without saving, going online or showing delisted calendar options', async (id) => {
      const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
      restoreNetwork = installMockNetwork(state).restore;
      render(<ConnectorsHub sseTick={0} initialConnectorId={id} />);
      const dialog = await screen.findByRole('dialog', { name: '同步个人账单' });
      expect(await within(dialog).findByText(/本机暂未自动检测到微信或支付宝账单文件/)).toBeTruthy();
      expect(within(dialog).queryByRole('textbox')).toBeNull();
      expect(within(dialog).queryByRole('button', { name: '一键导入' })).toBeNull();
      expect(within(dialog).getByRole('button', { name: '选择账单文件' })).toBeTruthy();
      const calls = state.calls.filter((c) => c.url.startsWith(`/api/connectors/${id}/`));
      expect(calls.map((c) => c.url)).toEqual([`/api/connectors/${id}/test`]);
      const { settings } = calls[0].body as { settings: Record<string, unknown> };
      expect(settings.discoverExports).toBe(true);
      if (id === 'calendar-bills') expect(settings.icsUrls).toBe('');
      // Only bill platforms are shown while ICS & CalDAV calendar options are temporarily delisted
      expect(within(dialog).getByRole('tab', { name: /微信支付账单/ }).getAttribute('aria-selected')).toBe('true');
      expect(within(dialog).getByText(/导入微信支付账单/)).toBeTruthy();
      expect(within(dialog).getByText(/用于个人对账/)).toBeTruthy();
      expect(within(dialog).getByRole('button', { name: '选择微信账单文件' })).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('tab', { name: /支付宝账单/ }));
      expect(within(dialog).getByText(/导入支付宝账单/)).toBeTruthy();
      expect(within(dialog).getByText(/开具交易流水证明/)).toBeTruthy();
      expect(within(dialog).queryByRole('tab', { name: /ICS 日历/ })).toBeNull();
      expect(within(dialog).queryByRole('tab', { name: /CalDAV 日历/ })).toBeNull();
      fireEvent.click(within(dialog).getByRole('button', { name: '高级选项' }));
      expect(within(dialog).getByLabelText(/本地账单扫描目录/)).toBeTruthy();
      expect(within(dialog).queryByLabelText(/ICS/)).toBeNull();
      expect(within(dialog).queryByLabelText(/CalDAV/)).toBeNull();
      expect(within(dialog).queryByLabelText('后台增量拉取频率')).toBeNull();
    }
  );

  it('7b. lists detected bill provider, filename, and location in calendar-bills modal', async () => {
    const state = createDefaultMockState(await buildMockSnapshot(), await buildMockConnectors());
    const net = installMockNetwork(state);
    const baseFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr === '/api/connectors/calendar-bills/test') {
        return new Response(
          JSON.stringify({
            ok: true,
            details: {
              totalMatched: 0,
              pendingCount: 0,
              billCount: 1,
              billScanId: 'scan-bill-1',
              detectedBills: [
                { name: '微信支付账单(202612).xlsx', location: '微信文件', provider: 'wechat-pay' }
              ],
              detectedCalendars: []
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return baseFetch(input, init);
    }) as typeof fetch;
    restoreNetwork = net.restore;

    render(<ConnectorsHub sseTick={0} initialConnectorId="calendar-bills" />);
    const dialog = await screen.findByRole('dialog', { name: '同步个人账单' });
    const detectedList = await within(dialog).findByRole('list', { name: '本机检测到的账单文件' });
    expect(detectedList.textContent).toContain('微信支付');
    expect(detectedList.textContent).toContain('微信支付账单(202612).xlsx');
    expect(detectedList.textContent).toContain('来自 微信文件');
    expect(within(dialog).getByRole('button', { name: '加密导入账单' })).toBeTruthy();
  });

  it('8. validates local-docs folder step, loads common-dirs quick chips, live-checks path, and closes wizard on Escape', async () => {
    const state = createDefaultMockState(
      await buildMockSnapshot(),
      await buildMockConnectors()
    );
    restoreNetwork = installMockNetwork(state).restore;

    render(<ConnectorsHub sseTick={0} />);

    const localCard = await screen.findByRole('button', { name: /配置连接器 本地文档与笔记/ });
    fireEvent.click(within(localCard).getByRole('button', { name: '自动检测' }));
    const wizard = await screen.findByRole('dialog', { name: '同步文档与笔记' });
    expect(await within(wizard).findByText('12')).toBeTruthy();
    expect(within(wizard).queryByLabelText(/文档目录路径/)).toBeNull();
    expect(within(wizard).getByRole('checkbox', { name: /Notes/ })).toHaveProperty('checked', true);
    expect(within(wizard).getByRole('checkbox', { name: /桌面/ })).toHaveProperty('checked', false);
    expect(within(wizard).getByText('待导入')).toBeTruthy();
    expect(within(wizard).getByText('可导入')).toBeTruthy();
    expect(within(wizard).getByRole('button', { name: '一键导入' })).toBeTruthy();
    expect(within(wizard).queryByText('下一步')).toBeNull();
    fireEvent.click(within(wizard).getByRole('button', { name: '高级选项' }));
    expect(await within(wizard).findByRole('button', { name: /文稿 \(Documents\)/ })).toBeTruthy();
    // Live check shows amber hint for missing path and green hint for existing path
    const dirInput = within(wizard).getByLabelText(/文档目录路径/);
    fireEvent.change(dirInput, { target: { value: '~/NoSuchFolderXYZ' } });
    expect(await within(wizard).findByText('目录不存在，请检查路径')).toBeTruthy();

    fireEvent.change(dirInput, { target: { value: '~/Documents/ValidDir' } });
    expect(await within(wizard).findByText('✓ 目录存在')).toBeTruthy();

    fireEvent.keyDown(dirInput, { key: 'Enter' });
    expect(within(wizard).getByRole('button', { name: '移除 ~/Documents/ValidDir' })).toBeTruthy();
    fireEvent.click(await within(wizard).findByRole('button', { name: /桌面 \(Desktop\)/ }));
    expect(within(wizard).getByRole('button', { name: '移除 ~/Desktop' })).toBeTruthy();

    // Escape closes wizard cleanly
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /同步文档与笔记/ })).toBeNull();
    });
  });

  it('8b. distinguishes linked vs available local-docs folders, supports inline multi-folder addition, and saves removals cleanly', async () => {
    const connectors = await buildMockConnectors();
    const localDocs = connectors.find((c) => c.id === 'local-docs')!;
    localDocs.configured = true;
    localDocs.enabled = true;
    localDocs.status = 'ok';
    localDocs.totalSyncedDocs = 363;
    localDocs.settings = {
      directories: ['/demo/Documents/Notes', '/Users/demo/CustomSpecs']
    };

    const state = createDefaultMockState(await buildMockSnapshot(), connectors);
    const origFetch = installMockNetwork(state);
    const baseFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr === '/api/connectors/local-docs/test') {
        const body = init?.body ? JSON.parse(String(init.body)) as { settings?: { directories?: string[] } } : {};
        const selectedDirs = body.settings?.directories ?? [];
        const directories: Record<string, number> = {};
        for (const d of selectedDirs) directories[d] = d.includes('Desktop') ? 4 : 180;
        const hasNewDir = selectedDirs.some((d) => d.includes('Desktop') || d.includes('ValidDir'));
        return new Response(
          JSON.stringify({
            ok: true,
            details: {
              totalMatched: selectedDirs.length * 180,
              pendingCount: hasNewDir ? 4 : 0,
              directories
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return baseFetch(input, init);
    }) as typeof fetch;
    restoreNetwork = origFetch.restore;

    render(<ConnectorsHub sseTick={0} />);
    const localCard = await screen.findByRole('button', { name: /配置连接器 本地文档与笔记/ });
    expect(within(localCard).getByText(/已关联 2 个文件夹/)).toBeTruthy();

    fireEvent.click(within(localCard).getByRole('button', { name: '自动检测' }));
    const wizard = await screen.findByRole('dialog', { name: '同步文档与笔记' });

    // Both linked folders (including custom folder not returned by auto-discovery) appear in linked section
    expect(await within(wizard).findByText('已关联 · 正在同步')).toBeTruthy();
    expect(within(wizard).getByText('可导入的本机文件夹')).toBeTruthy();
    expect(within(wizard).getByRole('checkbox', { name: /Notes/ })).toHaveProperty('checked', true);
    expect(within(wizard).getByRole('checkbox', { name: /CustomSpecs/ })).toHaveProperty('checked', true);
    expect(within(wizard).getByRole('checkbox', { name: /桌面/ })).toHaveProperty('checked', false);
    expect(within(wizard).getByText(/~\/Desktop · 约 4 份/)).toBeTruthy();

    // Unchecking a linked folder marks it as 将移除 and switches primary button to 保存更改
    fireEvent.click(within(wizard).getByRole('checkbox', { name: /CustomSpecs/ }));
    expect(within(wizard).getByText('将移除')).toBeTruthy();
    expect(await within(wizard).findByRole('button', { name: '保存更改' })).toBeTruthy();

    // Inline add custom folder validates path and appends it checked as 待导入
    const addInput = within(wizard).getByLabelText('添加其他文件夹路径');
    fireEvent.change(addInput, { target: { value: '~/MissingDir' } });
    fireEvent.click(within(wizard).getByRole('button', { name: '添加文件夹' }));
    expect(await within(wizard).findByText(/未找到该文件夹/)).toBeTruthy();

    fireEvent.change(addInput, { target: { value: '~/Documents/ValidDir' } });
    fireEvent.click(within(wizard).getByRole('button', { name: '添加文件夹' }));
    expect(await within(wizard).findByRole('checkbox', { name: /ValidDir/ })).toHaveProperty('checked', true);
    expect(within(wizard).getByText('待导入')).toBeTruthy();
    expect(await within(wizard).findByRole('button', { name: '一键导入' })).toBeTruthy();
  });

  it('9. renders clean zero-state in KnowledgeExplorer and honors externalConnectorId filter with clear pill', async () => {
    const state = createDefaultMockState(
      await buildMockSnapshot(),
      await buildMockConnectors()
    );
    restoreNetwork = installMockNetwork(state).restore;

    const onOpenConnectors = vi.fn();
    const onClearExternalConnector = vi.fn();

    render(
      <KnowledgeExplorer
        sseTick={0}
        externalConnectorId="local-docs"
        onClearExternalConnector={onClearExternalConnector}
        onOpenDoc={vi.fn()}
        onAskInChat={vi.fn()}
        onOpenConnectors={onOpenConnectors}
      />
    );

    // Zero-state promotes real source setup over demo seed and hides demo search chips
    const setupBtn = await screen.findByRole('button', { name: /前往数据源接入/ });
    expect(setupBtn.className).toContain('is-primary');
    const demoBtn = screen.getByRole('button', { name: '载入 12 条演示数据' });
    expect(demoBtn.className).not.toContain('is-primary');
    expect(demoBtn.className).toContain('cz-btn-ghost');
    expect(screen.queryByRole('button', { name: '报价单' })).toBeNull();
    expect(screen.queryByRole('button', { name: '小红书' })).toBeNull();

    // Active connector filter pill from externalConnectorId is displayed and clearable
    expect(screen.getByText('仅看：本地文档')).toBeTruthy();
    expect(
      state.calls.some((c) => c.url.includes('/api/kb/recent') && c.url.includes('connectorIds=local-docs'))
    ).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '清除来源筛选' }));
    expect(onClearExternalConnector).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('仅看：本地文档')).toBeNull();

    fireEvent.click(setupBtn);
    expect(onOpenConnectors).toHaveBeenCalledTimes(1);
  });

  it('10. supports theme controls and clean-start reset in AutopilotMcpHub (without daily briefing card)', async () => {
    const state = createDefaultMockState(
      await buildMockSnapshot(),
      await buildMockConnectors()
    );
    restoreNetwork = installMockNetwork(state).restore;

    const onChangeTheme = vi.fn().mockResolvedValue(undefined);
    const onResetSpace = vi
      .fn()
      .mockResolvedValue({ ok: true, backupDir: 'my-space/.backups/20261229-231500' });
    const onOpenConnectors = vi.fn();

    render(
      <AutopilotMcpHub
        sseTick={0}
        themes={[
          { id: 'czero-editorial', name: '编辑部白昼', description: '暖白纸感', supportsDark: true },
          { id: 'jarvis-hud', name: '贾维斯指挥舱', description: '深空雷达', supportsDark: true }
        ]}
        activeTheme="czero-editorial"
        colorMode="light"
        onChangeTheme={onChangeTheme}
        onResetSpace={onResetSpace}
        onOpenConnectors={onOpenConnectors}
      />
    );

    const appearance = await screen.findByRole('region', { name: '主题与明暗模式' });
    expect(screen.queryByLabelText('欢迎问候语')).toBeNull();
    expect(screen.queryByRole('button', { name: '保存个人资料' })).toBeNull();
    expect(screen.queryByRole('region', { name: '每日晨报' })).toBeNull();
    // Switch theme and dark mode
    fireEvent.click(within(appearance).getByRole('radio', { name: /贾维斯指挥舱/ }));
    expect(onChangeTheme).toHaveBeenCalledWith({ activeTheme: 'jarvis-hud' });
    fireEvent.click(within(appearance).getByRole('radio', { name: '深色' }));
    expect(onChangeTheme).toHaveBeenCalledWith({ colorMode: 'dark' });

    fireEvent.click(screen.getByRole('button', { name: '系统与数据' }));
    // Two-step clean-start workspace reset
    const resetRegion = screen.getByRole('region', { name: '数据空间与重置' });
    expect(within(resetRegion).getByText(/自动备份到 my-space\/\.backups\//)).toBeTruthy();
    fireEvent.click(within(resetRegion).getByRole('button', { name: '重置为空白空间' }));
    fireEvent.click(within(resetRegion).getByRole('button', { name: '确认备份并重置' }));
    await waitFor(() => {
      expect(onResetSpace).toHaveBeenCalledWith({
        mode: 'clean-start',
        clearKb: true,
        clearChatSessions: false
      });
      expect(within(resetRegion).getByText(/20261229-231500/)).toBeTruthy();
    });
  });

  it('11. reports 0 条灵感 on empty inbox, 3 张卡片 on custom board, neutral beginner prompts, clickable KB badge & Escape close in JarvisChatDrawer', async () => {
    const emptyInboxPack = {
      manifest: PackManifestSchema.parse({
        id: 'core-inbox',
        name: '灵感速记',
        category: 'core',
        icon: '💡',
        accentToken: 'amber',
        description: '快速捕捉灵感',
        cards: [
          {
            id: 'quick-inbox',
            title: '灵感速记收件箱',
            mold: 'markdown-note',
            dataFile: 'quick-inbox.md',
            defaultSize: '2x1'
          }
        ]
      }),
      source: 'core' as const,
      cards: [
        {
          id: 'quick-inbox',
          title: '灵感速记收件箱',
          mold: 'markdown-note' as const,
          dataFile: 'quick-inbox.md',
          defaultSize: '2x1' as const,
          homeFeatured: true,
          data: { title: '灵感速记收件箱', content: '', tags: [] }
        }
      ]
    };

    const customBoardPack = {
      manifest: PackManifestSchema.parse({
        id: 'hobby-studio',
        name: '创作工作室',
        category: 'custom',
        icon: 'writing',
        accentToken: 'indigo',
        description: '内容创作看板',
        cards: [
          {
            id: 'script-notes',
            title: '选题草稿',
            mold: 'markdown-note',
            dataFile: 'script-notes.md',
            defaultSize: '2x2'
          },
          {
            id: 'publish-tasks',
            title: '发布清单',
            mold: 'checklist-card',
            dataFile: 'publish-tasks.json',
            defaultSize: '2x1'
          },
          {
            id: 'views-trend',
            title: '近 7 日趋势',
            mold: 'metric-trend',
            dataFile: 'views-trend.json',
            defaultSize: '1x1'
          }
        ]
      }),
      source: 'custom' as const,
      cards: [
        {
          id: 'script-notes',
          title: '选题草稿',
          mold: 'markdown-note' as const,
          dataFile: 'script-notes.md',
          defaultSize: '2x2' as const,
          homeFeatured: true,
          data: { title: '选题草稿', content: '', tags: [] }
        },
        {
          id: 'publish-tasks',
          title: '发布清单',
          mold: 'checklist-card' as const,
          dataFile: 'publish-tasks.json',
          defaultSize: '2x1' as const,
          homeFeatured: true,
          data: { groups: [{ id: 'g1', label: '待发布', items: [] }], showProgress: true }
        },
        {
          id: 'views-trend',
          title: '近 7 日趋势',
          mold: 'metric-trend' as const,
          dataFile: 'views-trend.json',
          defaultSize: '1x1' as const,
          homeFeatured: false,
          data: { metricName: '阅读量', unit: '次', points: [] }
        }
      ]
    };

    // Unit-check jarvisBrief on empty content, whitespace/headings-only, and custom board
    for (const emptyText of ['', '   \n\t ', '# 灵感记录\n\n- ', '灵感速记收件箱']) {
      emptyInboxPack.cards[0].data.content = emptyText;
      const items = jarvisBrief([emptyInboxPack, customBoardPack], 0);
      const inboxBrief = items.find((i) => i.label === '灵感记录');
      expect(inboxBrief?.value).toBe('0');
      expect(inboxBrief?.summary).toBe('0 条灵感');
      const customItem = items.find((i) => i.label === '创作工作室');
      expect(customItem?.value).toBe('3');
      expect(customItem?.summary).toBe('3 张卡片');
    }

    const state = createDefaultMockState(
      await buildMockSnapshot(),
      await buildMockConnectors()
    );
    restoreNetwork = installMockNetwork(state).restore;

    const onClose = vi.fn();
    const onOpenConnectors = vi.fn();

    render(
      <JarvisChatDrawer
        open
        nickname="小许"
        packs={[emptyInboxPack, customBoardPack]}
        kbDocCount={0}
        onOpenKnowledge={vi.fn()}
        onOpenConnectors={onOpenConnectors}
        onClose={onClose}
        attachedSnippets={[]}
        onRemoveSnippet={vi.fn()}
        onClearSnippets={vi.fn()}
        onOpenKbDoc={vi.fn()}
        onGoToMcpHub={vi.fn()}
      />
    );

    const dialog = await screen.findByRole('dialog', { name: '贾维斯指挥对话舱' });
    // Neutral beginner starter prompts shown on 0 KB docs (no demo prompts)
    const suggestions = within(dialog).getByLabelText('推荐问题');
    expect(within(suggestions).getByRole('button', { name: '排列今日待办' })).toBeTruthy();
    expect(within(suggestions).getByRole('button', { name: '整理灵感清单' })).toBeTruthy();
    expect(within(suggestions).getByRole('button', { name: '推荐接入数据源' })).toBeTruthy();
    expect(within(suggestions).queryByRole('button', { name: '跟进项目' })).toBeNull();

    // Clickable "个人知识库 · 待接入" badge jumps straight to connectors
    const kbBadgeBtn = within(dialog).getByRole('button', { name: /个人知识库 · 待接入/ });
    fireEvent.click(kbBadgeBtn);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenConnectors).toHaveBeenCalledTimes(1);

    // Escape closes JarvisChatDrawer cleanly
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('12. deduplicates concurrent in-flight /api/kb/stats and /api/connectors fetches', async () => {
    const state = createDefaultMockState(
      await buildMockSnapshot(),
      await buildMockConnectors()
    );
    restoreNetwork = installMockNetwork(state).restore;

    const beforeStats = state.calls.filter((c) => c.url === '/api/kb/stats').length;
    const beforeConns = state.calls.filter((c) => c.url === '/api/connectors').length;

    await Promise.all([fetchKbStats(), fetchKbStats(), fetchConnectors(), fetchConnectors()]);

    const afterStats = state.calls.filter((c) => c.url === '/api/kb/stats').length;
    const afterConns = state.calls.filter((c) => c.url === '/api/connectors').length;

    expect(afterStats - beforeStats).toBe(1);
    expect(afterConns - beforeConns).toBe(1);
  });

  it('13. opens linked email manager list for configured email-imap, supports adding a second mailbox via platform picker with isolated secrets, and removes an account', async () => {
    const connectors = await buildMockConnectors();
    const emailConn = connectors.find((c) => c.id === 'email-imap')!;
    emailConn.configured = true;
    emailConn.enabled = true;
    emailConn.status = 'ok';
    emailConn.totalSyncedDocs = 19;
    emailConn.settings = {
      provider: '163',
      email: '18665003093@163.com',
      host: '',
      mailboxes: ['INBOX'],
      lookbackDays: 30,
      maxPerSync: 50,
      skipNoise: true
    };
    emailConn.secrets = {
      hasSecret: true,
      maskedPreview: '••••9YJh',
      keys: {
        authCode: { hasSecret: true, maskedPreview: '••••9YJh' }
      }
    };

    const state = createDefaultMockState(await buildMockSnapshot(), connectors);
    restoreNetwork = installMockNetwork(state).restore;

    render(React.createElement(App));
    const nav = await screen.findByRole('tablist', { name: '四大工作舱导航' });
    fireEvent.click(within(nav).getByRole('tab', { name: /连接器/ }));

    const emailCard = await screen.findByRole('button', { name: /配置连接器 邮箱收件箱/ });
    expect(within(emailCard).getByText(/已关联 1 个邮箱/)).toBeTruthy();

    // Clicking the configured email card opens the linked-mailbox manager list directly
    fireEvent.click(emailCard);
    const dialog = await screen.findByRole('dialog', { name: /邮箱收件箱.*管理已关联邮箱/ });
    expect(within(dialog).getByText('已关联邮箱')).toBeTruthy();
    expect(within(dialog).getByText('已关联 1 个邮箱')).toBeTruthy();
    expect(within(dialog).getByText('18665003093@163.com')).toBeTruthy();
    expect(within(dialog).getByText(/已保存 ••••9YJh/)).toBeTruthy();

    // Click "+ 新增邮箱" -> opens 8-platform picker showing 163 already linked
    fireEvent.click(within(dialog).getByRole('button', { name: /新增邮箱/ }));
    expect(within(dialog).getByText('新增邮箱')).toBeTruthy();
    expect(within(dialog).getByText('已关联 1 个')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /QQ 邮箱/ })).toBeTruthy();

    // Pick QQ 邮箱 -> opens fresh form without leaking 163's saved secret badge
    fireEvent.click(within(dialog).getByRole('button', { name: /QQ 邮箱/ }));
    expect(within(dialog).getByLabelText(/QQ 邮箱账号/)).toBeTruthy();
    expect(within(dialog).queryByText(/已保存 ••••9YJh/)).toBeNull();

    // Reject duplicate email address already in the linked list
    fireEvent.change(within(dialog).getByLabelText(/QQ 邮箱账号/), {
      target: { value: '18665003093@163.com' }
    });
    fireEvent.change(within(dialog).getByLabelText(/16 位授权码/), {
      target: { value: 'QQ_AUTH_9988' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '添加并同步' }));
    expect(await within(dialog).findByText(/该邮箱已在关联列表中/)).toBeTruthy();

    // Enter a distinct second mailbox and add + sync
    fireEvent.change(within(dialog).getByLabelText(/QQ 邮箱账号/), {
      target: { value: 'second@qq.com' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '添加并同步' }));

    // Returns to the linked list with both mailboxes visible
    expect(await within(dialog).findByText('已关联 2 个邮箱')).toBeTruthy();
    expect(within(dialog).getByText('18665003093@163.com')).toBeTruthy();
    expect(within(dialog).getByText('second@qq.com')).toBeTruthy();
    expect(within(dialog).getByText(/已保存 ••••9988/)).toBeTruthy();

    // Verify API payloads used targeted testAccount + multi-account accounts[] + isolated secretKey
    const testCall = state.calls.find(
      (c) => c.method === 'POST' && c.url === '/api/connectors/email-imap/test'
    );
    const testBody = testCall?.body as {
      settings?: { testAccount?: { email?: string; secretKey?: string } };
      secrets?: Record<string, string>;
    };
    expect(testBody?.settings?.testAccount?.email).toBe('second@qq.com');
    const secondSecretKey = testBody?.settings?.testAccount?.secretKey ?? '';
    expect(secondSecretKey.startsWith('authCode_acc_')).toBe(true);
    expect(testBody?.secrets?.[secondSecretKey]).toBe('QQ_AUTH_9988');

    const saveAddCall = state.calls.find(
      (c) => c.method === 'POST' && c.url === '/api/connectors/email-imap/config'
    );
    const savedAddAccounts = (
      saveAddCall?.body as { settings?: { accounts?: Array<{ email: string }> } }
    )?.settings?.accounts;
    expect(savedAddAccounts?.map((a) => a.email)).toEqual([
      '18665003093@163.com',
      'second@qq.com'
    ]);

    // Remove the second mailbox -> confirms inline, sends null secret deletion, returns to 1 linked account
    fireEvent.click(within(dialog).getByRole('button', { name: '移除 second@qq.com' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '确认移除' }));
    expect(await within(dialog).findByText('已关联 1 个邮箱')).toBeTruthy();
    expect(within(dialog).queryByText('second@qq.com')).toBeNull();

    const saveCalls = state.calls.filter(
      (c) => c.method === 'POST' && c.url === '/api/connectors/email-imap/config'
    );
    const removePayload = saveCalls[saveCalls.length - 1]?.body as {
      settings?: { accounts?: Array<{ email: string }> };
      secrets?: Record<string, string | null>;
    };
    expect(removePayload?.settings?.accounts?.map((a) => a.email)).toEqual([
      '18665003093@163.com'
    ]);
    expect(removePayload?.secrets?.[secondSecretKey]).toBeNull();
  });

  it('14. preserves industry-radar subscription manager when mounted directly (temporarily delisted from ConnectorsHub)', async () => {
    const connectors = await buildMockConnectors();
    const radarConn = connectors.find((c) => c.id === 'industry-radar')!;
    radarConn.configured = true;
    radarConn.enabled = true;
    radarConn.status = 'ok';
    radarConn.totalSyncedDocs = 12;
    radarConn.settings = {
      rssUrls: 'https://www.ruanyifeng.com/blog/atom.xml',
      keywords: ['AI Agent'],
      matchMode: 'all',
      enablePublicSearchFeeds: false
    };

    const state = createDefaultMockState(await buildMockSnapshot(), connectors);
    const net = installMockNetwork(state);
    restoreNetwork = net.restore;

    function DirectWizardHarness({ initial }: { initial: ConnectorSummary }) {
      const [current, setCurrent] = React.useState(initial);
      return (
        <ConnectorWizardModal
          open
          connector={current}
          onClose={() => {}}
          onSaved={(updated) => {
            if (updated) setCurrent(updated);
          }}
        />
      );
    }

    render(<DirectWizardHarness initial={radarConn} />);

    // Opens existing subscriptions manager list first with formats & Agent prompt copy button
    const dialog = await screen.findByRole('dialog', { name: /行业资讯雷达.*管理已订阅资讯/ });
    expect(within(dialog).getByText('已订阅资讯')).toBeTruthy();
    expect(within(dialog).getByText('已订阅 1 个资讯源')).toBeTruthy();
    expect(within(dialog).getByText('阮一峰的网络日志')).toBeTruthy();
    expect(within(dialog).getByText('JSON Feed 1.1')).toBeTruthy();
    expect(within(dialog).getByText('OPML 批量导入')).toBeTruthy();

    // Copy Agent import prompt
    fireEvent.click(within(dialog).getByRole('button', { name: /复制 Agent 帮添提示词/ }));
    expect(await within(dialog).findByText('已复制提示词')).toBeTruthy();
    expect(net.writeTextMock).toHaveBeenCalledTimes(1);
    const copiedPrompt = String(net.writeTextMock.mock.calls[0]?.[0] ?? '');
    expect(copiedPrompt).toContain('connector_configure');
    expect(copiedPrompt).toContain('industry-radar');
    expect(copiedPrompt).toContain('https://www.ruanyifeng.com/blog/atom.xml');

    // Click "+ 新增订阅" -> shows preset & custom subscription options
    fireEvent.click(within(dialog).getByRole('button', { name: /新增订阅/ }));
    expect(within(dialog).getByText('新增资讯订阅')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /海外 AI 与开发者动态/ })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /手动添加 RSS \/ OPML/ })).toBeTruthy();

    // Select preset -> merges into existing feed without overwriting
    fireEvent.click(within(dialog).getByRole('button', { name: /海外 AI 与开发者动态/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: '添加并同步' }));
    expect(await within(dialog).findByText('已订阅 3 个资讯源')).toBeTruthy();
    expect(within(dialog).getByText('阮一峰的网络日志')).toBeTruthy();
    expect(within(dialog).getByText('Hacker News 首页')).toBeTruthy();
    expect(within(dialog).getByText('OpenAI News')).toBeTruthy();

    // Add a custom JSON Feed via OPML paste -> merges to 4 feeds
    fireEvent.click(within(dialog).getByRole('button', { name: /新增订阅/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: /手动添加 RSS \/ OPML/ }));
    const urlInput = within(dialog).getByLabelText(/订阅链接/);
    fireEvent.change(urlInput, {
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

  it('15. preserves work-collab multi-account manager when mounted directly (temporarily delisted from ConnectorsHub)', async () => {
    const connectors = await buildMockConnectors();
    const collabConn = connectors.find((c) => c.id === 'work-collab')!;
    const state = createDefaultMockState(
      await buildMockSnapshot(),
      connectors
    );
    restoreNetwork = installMockNetwork(state).restore;

    function DirectCollabWizardHarness({ initial }: { initial: ConnectorSummary }) {
      const [current, setCurrent] = React.useState(initial);
      return (
        <ConnectorWizardModal
          open
          connector={current}
          onClose={() => {}}
          onSaved={(updated) => {
            if (updated) setCurrent(updated);
          }}
        />
      );
    }

    render(<DirectCollabWizardHarness initial={collabConn} />);

    // Opens linked list view first even when 0 accounts configured
    const dialog = await screen.findByRole('dialog', { name: /办公协同.*管理已关联办公协同/ });
    expect(within(dialog).getByText('已关联办公协同')).toBeTruthy();
    expect(within(dialog).getByText('当前暂无关联账号')).toBeTruthy();

    // Add 1st Feishu account
    fireEvent.click(within(dialog).getByRole('button', { name: /新增办公协同/ }));
    expect(within(dialog).getByText('新增办公协同')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /飞书 \/ Lark/ }));
    fireEvent.change(within(dialog).getByLabelText(/账号备注名称/), {
      target: { value: '主公司飞书' }
    });
    fireEvent.change(within(dialog).getByLabelText(/飞书 App ID/), {
      target: { value: 'cli_company_a' }
    });
    fireEvent.change(within(dialog).getByLabelText(/飞书 App Secret/), {
      target: { value: 'FS_SECRET_AAA1' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '添加并同步' }));

    expect(await within(dialog).findByText('已关联 1 个办公协同')).toBeTruthy();
    expect(within(dialog).getByText('主公司飞书')).toBeTruthy();
    expect(within(dialog).getByText('cli_company_a')).toBeTruthy();
    expect(within(dialog).getByText(/已保存 ••••AAA1/)).toBeTruthy();

    // Add 2nd Feishu account -> picker shows "已关联 1 个", form does NOT leak 1st secret, blocks duplicate appId
    fireEvent.click(within(dialog).getByRole('button', { name: /新增办公协同/ }));
    expect(within(dialog).getByText('已关联 1 个')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /飞书 \/ Lark/ }));
    expect(within(dialog).queryByText(/已保存 ••••AAA1/)).toBeNull();

    fireEvent.change(within(dialog).getByLabelText(/飞书 App ID/), {
      target: { value: 'cli_company_a' }
    });
    fireEvent.change(within(dialog).getByLabelText(/飞书 App Secret/), {
      target: { value: 'FS_SECRET_BBB2' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '添加并同步' }));
    expect(await within(dialog).findByText(/该应用凭据已在关联列表中/)).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText(/账号备注名称/), {
      target: { value: '客户项目飞书' }
    });
    fireEvent.change(within(dialog).getByLabelText(/飞书 App ID/), {
      target: { value: 'cli_client_b' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '添加并同步' }));
    expect(await within(dialog).findByText('已关联 2 个办公协同')).toBeTruthy();
    expect(within(dialog).getByText('客户项目飞书')).toBeTruthy();
    expect(within(dialog).getByText(/已保存 ••••BBB2/)).toBeTruthy();

    // Add a DingTalk account alongside the 2 Feishu accounts
    fireEvent.click(within(dialog).getByRole('button', { name: /新增办公协同/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: /钉钉 DingTalk/ }));
    fireEvent.change(within(dialog).getByLabelText(/账号备注名称/), {
      target: { value: '研发部钉钉' }
    });
    fireEvent.change(within(dialog).getByLabelText(/Client ID/), {
      target: { value: 'ding_dev_1' }
    });
    fireEvent.change(within(dialog).getByLabelText(/Client Secret/), {
      target: { value: 'DT_SECRET_CCC3' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '添加并同步' }));
    expect(await within(dialog).findByText('已关联 3 个办公协同')).toBeTruthy();
    expect(within(dialog).getByText('研发部钉钉')).toBeTruthy();

    // Remove the 2nd Feishu account -> deletes its isolated secret key, keeps the remaining 2 accounts
    fireEvent.click(within(dialog).getByRole('button', { name: '移除 客户项目飞书' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '确认移除' }));
    expect(await within(dialog).findByText('已关联 2 个办公协同')).toBeTruthy();
    expect(within(dialog).queryByText('客户项目飞书')).toBeNull();
    expect(within(dialog).getByText('主公司飞书')).toBeTruthy();
    expect(within(dialog).getByText('研发部钉钉')).toBeTruthy();

    const saveCalls = state.calls.filter(
      (c) => c.method === 'POST' && c.url === '/api/connectors/work-collab/config'
    );
    const removeBody = saveCalls[saveCalls.length - 1]?.body as {
      settings?: { accounts?: Array<{ appId: string }> };
      secrets?: Record<string, string | null>;
    };
    expect(removeBody?.settings?.accounts?.map((a) => a.appId)).toEqual([
      'cli_company_a',
      'ding_dev_1'
    ]);
    const nulledKeys = Object.entries(removeBody?.secrets ?? {})
      .filter(([, v]) => v === null)
      .map(([k]) => k);
    expect(nulledKeys.some((k) => k.startsWith('appSecret_acc_'))).toBe(true);
  });
});
