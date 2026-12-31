// @vitest-environment jsdom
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
import { JarvisChatDrawer } from '../core/web/src/components/JarvisChatDrawer.js';
import { ZeroBarrierOnboardingModal } from '../core/web/src/components/ZeroBarrierOnboardingModal.js';
import { resetV2ApiCache } from '../core/web/src/hooks/useV2Api.js';
import type {
  AgentsStatusResponse,
  OnboardingDiscoveryResponse,
  OnboardingPromptsResponse
} from '../core/web/src/types/v2.js';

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

async function buildOnboardingSnapshot(): Promise<WorkbenchSnapshot> {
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

  const filmManifest = PackManifestSchema.parse({
    id: 'film-darkroom',
    name: '胶片暗房工坊',
    category: 'custom',
    icon: '🎞️',
    accentToken: 'amber',
    description: '胶卷库存与冲洗配方记录',
    cards: [
      {
        id: 'film-rolls',
        title: '胶卷清单',
        mold: 'checklist-card',
        dataFile: 'film-rolls.json',
        defaultSize: '2x1',
        homeFeatured: true
      }
    ]
  });

  return {
    schemaVersion: '2.0.0',
    generatedAt: new Date().toISOString(),
    isDemoFallback: false,
    spaceDir: '/tmp/onboarding-space',
    profile: ProfileSchema.parse({
      schemaVersion: '2.0.0',
      nickname: '小林',
      greeting: '早安，小林',
      todayInsight: '',
      bio: '',
      lifeTags: [],
      onboarding: {
        completed: false,
        cleanStartApplied: true,
        completedSteps: []
      }
    }),
    layout: LayoutSchema.parse({
      schemaVersion: '2.0.0',
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: ['core-focus'],
      bentoCards: [
        { packId: 'core-focus', cardId: 'today-top3', size: '2x1', order: 0, hidden: false }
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
              groups: [{ id: 'g1', label: '今日重点', items: [] }]
            }
          }
        ]
      },
      {
        manifest: filmManifest,
        source: 'custom',
        cards: [
          {
            id: 'film-rolls',
            title: '胶卷清单',
            mold: 'checklist-card',
            dataFile: 'film-rolls.json',
            defaultSize: '2x1',
            homeFeatured: true,
            data: {
              title: '胶卷清单',
              showProgress: true,
              groups: [{ id: 'g1', label: '胶卷', items: [] }]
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

function createMockAgentsStatus(): AgentsStatusResponse {
  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    platform: 'darwin',
    availableCount: 3,
    directChatAvailableCount: 2,
    linkedCount: 0,
    recommendedAdapter: 'codex',
    recommendedAgent: 'codex',
    agentPreferences: {
      defaultAdapter: undefined,
      defaultModels: {},
      linkedAgents: []
    },
    agents: [
      {
        id: 'codex',
        name: 'Codex',
        kind: 'cli',
        available: true,
        canDirectChat: true,
        cliAdapterId: 'codex',
        canAutoLinkMcp: true,
        mcpLinked: false,
        mcpLinkStatus: 'not-linked',
        mcpConfigPath: '~/.codex/config.toml',
        mcpConfigFormat: 'toml',
        resolvedPath: '/usr/local/bin/codex',
        detectionSource: 'binary',
        version: '0.14.0',
        recommendedModels: [
          { id: 'gpt-5.4', label: 'GPT-5.4', recommended: true },
          { id: 'o4-mini', label: 'o4-mini' }
        ],
        defaultModelHint: 'gpt-5.4',
        supportsFreeformModel: true,
        installHint: 'npm i -g @openai/codex',
        supportsSessionResume: true
      },
      {
        id: 'antigravity',
        name: 'Antigravity',
        kind: 'gui',
        available: true,
        canDirectChat: false,
        canAutoLinkMcp: true,
        mcpLinked: false,
        mcpLinkStatus: 'not-linked',
        mcpConfigPath: '~/.gemini/antigravity/mcp_config.json',
        mcpConfigFormat: 'json',
        resolvedPath: '/Applications/Antigravity.app',
        detectionSource: 'app-bundle',
        version: null,
        recommendedModels: [
          { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', recommended: true }
        ],
        defaultModelHint: 'gemini-2.5-pro',
        supportsFreeformModel: true,
        installHint: '安装 Google Antigravity 桌面客户端'
      },
      {
        id: 'opencode',
        name: 'OpenCode',
        kind: 'cli',
        available: true,
        canDirectChat: true,
        cliAdapterId: 'opencode',
        canAutoLinkMcp: true,
        mcpLinked: false,
        mcpLinkStatus: 'not-linked',
        mcpConfigPath: '~/.config/opencode/opencode.json',
        mcpConfigFormat: 'json',
        resolvedPath: '/opt/homebrew/bin/opencode',
        detectionSource: 'binary',
        version: '1.3.0',
        recommendedModels: [
          { id: 'anthropic/claude-sonnet-4-5', label: 'Claude Sonnet 4.5', recommended: true }
        ],
        defaultModelHint: 'anthropic/claude-sonnet-4-5',
        supportsFreeformModel: true,
        installHint: 'brew install opencode'
      },
      {
        id: 'workbuddy',
        name: 'WorkBuddy',
        kind: 'gui',
        available: false,
        canDirectChat: false,
        canAutoLinkMcp: false,
        mcpLinked: false,
        mcpLinkStatus: 'manual-only',
        mcpConfigPath: null,
        resolvedPath: null,
        detectionSource: 'none',
        version: null,
        recommendedModels: [],
        defaultModelHint: null,
        supportsFreeformModel: true,
        installHint: '前往 WorkBuddy 官网下载安装'
      }
    ],
    clis: [
      {
        id: 'codex',
        name: 'Codex',
        binary: 'codex',
        available: true,
        resolvedPath: '/usr/local/bin/codex',
        version: '0.14.0',
        supportsMcpAutoWire: true,
        supportsSessionResume: true,
        installHint: 'npm i -g @openai/codex'
      },
      {
        id: 'opencode',
        name: 'OpenCode',
        binary: 'opencode',
        available: true,
        resolvedPath: '/opt/homebrew/bin/opencode',
        version: '1.3.0',
        supportsMcpAutoWire: true,
        supportsSessionResume: false,
        installHint: 'brew install opencode'
      }
    ],
    fallbackAdvice: {
      title: '桌面端 AI 同样零门槛接管',
      summary: '通过 MCP 关联 Antigravity / Cursor / WorkBuddy 即可零配置使用。',
      steps: ['一键关联 MCP', '复制引导指令发给 Agent'],
      supportedGuiClients: ['Antigravity', 'Cursor', 'WorkBuddy'],
      mcpConfigCommand: 'npm run mcp:config'
    }
  };
}

function createMockDiscovery(): OnboardingDiscoveryResponse {
  return {
    ok: true,
    discoveredAt: new Date().toISOString(),
    discovery: {
      obsidianVaults: [
        {
          id: 'vault-main',
          name: 'SecondBrain 笔记库',
          path: '/Users/demo/Documents/SecondBrain',
          displayPath: '~/Documents/SecondBrain',
          estimatedMarkdownFiles: 42
        }
      ],
      localDocsFolders: [
        {
          id: 'docs-main',
          name: '文稿 (Documents)',
          path: '/Users/demo/Documents',
          displayPath: '~/Documents',
          estimatedFiles: 18
        }
      ],
      agentLogSources: [
        {
          id: 'logs-codex',
          agentId: 'codex',
          agentName: 'Codex 对话记录',
          path: '/Users/demo/.codex/sessions',
          displayPath: '~/.codex/sessions',
          estimatedSessions: 12
        },
        {
          id: 'logs-agy',
          agentId: 'antigravity',
          agentName: 'Antigravity 对话记录',
          path: '/Users/demo/.gemini/antigravity/brain',
          displayPath: '~/.gemini/antigravity/brain',
          estimatedSessions: 5
        }
      ],
      externalFeedPresets: [
        {
          id: 'ai-tech',
          name: 'AI 与科技前沿',
          icon: '🤖',
          description: '精选 AI 与开发者动态 RSS'
        }
      ]
    },
    kbStats: {
      totalDocuments: 0,
      totalChunks: 0,
      indexSizeBytes: 0,
      lastSyncedAt: null,
      lastOccurredAt: null,
      byConnector: [],
      bySourceType: []
    },
    connectorHealth: {
      totalConnectors: 8,
      configuredCount: 0,
      enabledCount: 0,
      healthyCount: 0,
      errorCount: 0,
      totalSyncedDocs: 0,
      connectors: []
    },
    packs: {
      enabledPacks: ['core-focus'],
      officialPacks: [
        {
          id: 'pack-fitness',
          name: '健身减脂活力包',
          icon: '💪',
          category: 'official',
          accentToken: 'coral',
          description: '运动打卡与热量蛋白追踪',
          enabled: false
        }
      ],
      customPacks: []
    }
  };
}

function createMockPrompts(): OnboardingPromptsResponse {
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    prompts: {
      'knowledge-onboarding': {
        id: 'knowledge-onboarding',
        title: '对话式接入知识库',
        subtitle: '自动扫描 Obsidian、Agent 日志与外部信息源',
        badge: '知识库',
        systemPrompt: 'SYSTEM_PLAYBOOK_KNOWLEDGE_ONBOARDING_V2',
        copyPrompt: '请通过 czero-workbench MCP 调用 connector_discover 并接入我的 ~/Documents/SecondBrain 笔记库。',
        suggestedUserMessage: '帮我全自动接入本地知识库',
        recommendedTools: ['connector_discover', 'connector_configure', 'connector_sync']
      },
      'hobby-crafting': {
        id: 'hobby-crafting',
        title: '对话式爱好定制',
        subtitle: '启用官方板块或现场捏审美统一模块',
        badge: '爱好定制',
        systemPrompt: 'SYSTEM_PLAYBOOK_HOBBY_CRAFTING_V2',
        copyPrompt: '请调用 workbench_list_catalog 并为我现场捏一个胶片摄影专属模块放到桌面。',
        suggestedUserMessage: '我想现场捏一个专属爱好模块',
        recommendedTools: ['workbench_list_catalog', 'workbench_create_custom_pack']
      },
      'full-zero-barrier-setup': {
        id: 'full-zero-barrier-setup',
        title: '全自动零门槛开箱',
        subtitle: '一站式接入知识库并定制模块',
        badge: '全流程',
        systemPrompt: 'SYSTEM_PLAYBOOK_FULL_SETUP',
        copyPrompt: '请帮我一站式完成知识库接入和桌面爱好定制。',
        suggestedUserMessage: '帮我全自动完成开箱',
        recommendedTools: ['connector_discover', 'workbench_create_custom_pack']
      },
      'craft-single-module': {
        id: 'craft-single-module',
        title: '现场捏一个独立模块',
        subtitle: '审美统一的自定义模块',
        badge: '现场捏模块',
        systemPrompt: 'SYSTEM_PLAYBOOK_CRAFT_SINGLE_MODULE_V2',
        copyPrompt: '请帮我现场捏一个独立模块。',
        suggestedUserMessage: '帮我现场捏一个独立模块',
        recommendedTools: ['workbench_list_catalog', 'workbench_create_custom_pack']
      }
    }
  };
}

function installOnboardingMockNetwork(
  snapshot: WorkbenchSnapshot,
  agentsStatus: AgentsStatusResponse,
  discovery: OnboardingDiscoveryResponse,
  prompts: OnboardingPromptsResponse,
  options?: {
    agentsStatus404?: boolean;
    onSpaceReset?: () => void;
    savedSearch?: { enabled: boolean; presetId: string };
    failSearchSave?: boolean;
  }
) {
  const origFetch = globalThis.fetch;
  const origWindowFetch = window.fetch;
  const origES = globalThis.EventSource;
  const origClipboard = navigator.clipboard;
  const writeTextMock = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: writeTextMock }
  });

  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  let semantic = {
    configured: Boolean(options?.savedSearch),
    enabled: options?.savedSearch?.enabled ?? false,
    presetId: options?.savedSearch?.presetId ?? 'bge-base-zh',
    hardware: { memoryGB: 8, cpuThreads: 4 },
    totalChunks: discovery.kbStats.totalChunks,
    presets: [
      { id: 'embeddinggemma-300m', name: 'EmbeddingGemma 300M', downloadSizeMb: 188 },
      { id: 'bge-base-zh', name: 'BGE Base ZH v1.5', recommended: true, downloadSizeMb: 98 },
      { id: 'bge-small-zh', name: 'BGE Small ZH v1.5', downloadSizeMb: 23 }
    ]
  };

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input.toString();
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url: urlStr, body });

    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' }
      });

    if (urlStr === '/api/workbench' && method === 'GET') return json(snapshot);
    if (urlStr === '/api/kb/semantic/status' && method === 'GET') {
      return json({ status: { ...semantic, state: semantic.enabled ? 'idle' : 'disabled' } });
    }
    if (urlStr === '/api/kb/semantic/config' && method === 'POST') {
      if (options?.failSearchSave) return json({ message: '无法写入' }, 500);
      semantic = { ...semantic, ...body, configured: true };
      return json({ status: { ...semantic, state: semantic.enabled ? 'idle' : 'disabled' } });
    }
    if (urlStr === '/api/layout' && method === 'POST') {
      const patch = (body ?? {}) as {
        profilePatch?: {
          onboarding?: Record<string, unknown>;
          [key: string]: unknown;
        };
      };
      if (patch.profilePatch) {
        const nextOnboarding = patch.profilePatch.onboarding
          ? {
              ...(snapshot.profile.onboarding ?? { completed: false, completedSteps: [] }),
              ...patch.profilePatch.onboarding
            }
          : snapshot.profile.onboarding;
        snapshot = {
          ...snapshot,
          profile: {
            ...snapshot.profile,
            ...patch.profilePatch,
            ...(nextOnboarding ? { onboarding: nextOnboarding } : {})
          } as WorkbenchSnapshot['profile']
        };
      }
      return json({ ok: true, layout: snapshot.layout, profile: snapshot.profile });
    }
    if (urlStr === '/api/space/reset' && method === 'POST') {
      options?.onSpaceReset?.();
      snapshot = {
        ...snapshot,
        profile: {
          ...snapshot.profile,
          onboarding: {
            completed: false,
            cleanStartApplied: true,
            autoLaunchZeroBarrier: true,
            completedSteps: []
          }
        }
      };
      return json({
        ok: true,
        mode: 'clean-start',
        backupDir: '/tmp/onboarding-space/.backups/20261230-033000',
        enabledPacks: ['core-focus'],
        clearedKb: true,
        clearedChatSessions: true,
        clearedConnectors: false
      });
    }
    if (urlStr === '/api/kb/stats' && method === 'GET') return json({ ok: true, ...discovery.kbStats, stats: discovery.kbStats });
    if (urlStr === '/api/connectors' && method === 'GET') {
      return json({ ok: true, connectors: [], healthSummary: discovery.connectorHealth });
    }
    const connectorConfigMatch = /^\/api\/connectors\/([^/]+)\/config$/.exec(urlStr);
    if (connectorConfigMatch && method === 'POST') {
      const connId = decodeURIComponent(connectorConfigMatch[1]);
      const req = (body ?? {}) as {
        enabled?: boolean;
        intervalMinutes?: number;
        settings?: Record<string, unknown>;
      };
      if (discovery.configuredSources) {
        if (connId === 'local-docs') {
          const dirs = Array.isArray(req.settings?.directories)
            ? (req.settings.directories as string[])
            : discovery.configuredSources.localDocs.directories;
          discovery.configuredSources.localDocs.configured = true;
          discovery.configuredSources.localDocs.enabled = req.enabled ?? true;
          discovery.configuredSources.localDocs.intervalMinutes =
            req.intervalMinutes ?? discovery.configuredSources.localDocs.intervalMinutes;
          discovery.configuredSources.localDocs.directories =
            discovery.configuredSources.localDocs.enabled ? dirs : [];
          const knownSet = new Set([
            ...discovery.discovery.obsidianVaults.map((v) => v.path),
            ...discovery.discovery.localDocsFolders.map((d) => d.path)
          ]);
          discovery.configuredSources.localDocs.extraFolders = dirs
            .filter((d) => !knownSet.has(d))
            .map((d, idx) => ({
              id: `extra-${idx}`,
              name: d.split('/').pop() || d,
              path: d,
              displayPath: d.replace('/Users/demo', '~')
            }));
        } else if (connId === 'agent-logs') {
          const srcs = Array.isArray(req.settings?.sources)
            ? (req.settings.sources as string[])
            : discovery.configuredSources.agentLogs.sources;
          discovery.configuredSources.agentLogs.configured = true;
          discovery.configuredSources.agentLogs.enabled = req.enabled ?? true;
          discovery.configuredSources.agentLogs.intervalMinutes =
            req.intervalMinutes ?? discovery.configuredSources.agentLogs.intervalMinutes;
          discovery.configuredSources.agentLogs.sources =
            discovery.configuredSources.agentLogs.enabled ? srcs : [];
        } else {
          const target = discovery.configuredSources.otherConnectors.find((c) => c.id === connId);
          if (target) {
            target.configured = true;
            if (req.enabled !== undefined) target.enabled = req.enabled;
            if (req.intervalMinutes !== undefined) target.intervalMinutes = req.intervalMinutes;
          }
        }
      }
      return json({
        ok: true,
        connector: {
          id: connId,
          configured: true,
          enabled: req.enabled ?? true,
          intervalMinutes: req.intervalMinutes ?? 30,
          settings: req.settings ?? {}
        },
        healthSummary: discovery.connectorHealth
      });
    }
    const connectorSyncMatch = /^\/api\/connectors\/([^/]+)\/sync$/.exec(urlStr);
    if (connectorSyncMatch && method === 'POST') {
      const connId = decodeURIComponent(connectorSyncMatch[1]);
      return json({
        ok: true,
        connectorId: connId,
        mode: 'incremental',
        syncedAt: new Date().toISOString(),
        stats: { fetched: 3, added: 2, updated: 1, skipped: 0 },
        summary: '增量同步完成'
      });
    }
    if (urlStr === '/api/system/check-path' && method === 'POST') {
      const req = (body ?? {}) as { path?: string };
      const raw = (req.path ?? '').trim();
      const resolved = raw.startsWith('~/') ? `/Users/demo/${raw.slice(2)}` : raw;
      return json({
        ok: true,
        exists: !raw.includes('missing'),
        isDirectory: !raw.includes('missing'),
        resolvedPath: resolved,
        displayPath: resolved.replace('/Users/demo', '~')
      });
    }
    if (urlStr.startsWith('/api/agents/models?') && method === 'GET') {
      const params = new URL(urlStr, 'http://localhost').searchParams;
      const agentId = params.get('agentId');
      const models = agentsStatus.agents.find((agent) => agent.id === agentId)?.recommendedModels ?? [];
      return json({ ok: true, agentId, status: models.length ? 'ready' : 'unsupported',
        models: params.has('refresh') ? [...models, { id: 'new-option', label: 'New option' }] : models });
    }
    if (urlStr === '/api/agents/status' && method === 'GET') {
      if (options?.agentsStatus404) {
        return json(
          {
            ok: false,
            error: {
              code: 'NOT_FOUND',
              message: 'API endpoint GET /api/agents/status not found.'
            }
          },
          404
        );
      }
      return json(agentsStatus);
    }
    if (urlStr.startsWith('/api/chat/clis') && method === 'GET') {
      return json({
        ok: true,
        checkedAt: agentsStatus.checkedAt,
        platform: agentsStatus.platform,
        availableCount: agentsStatus.directChatAvailableCount,
        recommendedAdapter: agentsStatus.recommendedAdapter,
        clis: agentsStatus.clis,
        agents: agentsStatus.agents,
        agentPreferences: agentsStatus.agentPreferences,
        fallbackAdvice: agentsStatus.fallbackAdvice
      });
    }
    if (urlStr === '/api/chat/sessions' && method === 'GET') return json({ ok: true, sessions: [] });
    if (urlStr === '/api/agents/link' && method === 'POST') {
      const req = body as { agentId: string; setAsDefault?: boolean; defaultModel?: string };
      const agent = agentsStatus.agents.find((a) => a.id === req.agentId);
      if (agent && agent.canAutoLinkMcp) {
        agent.mcpLinked = true;
        agent.mcpLinkStatus = 'linked';
        agentsStatus.linkedCount = agentsStatus.agents.filter((a) => a.mcpLinked).length;
        if (!agentsStatus.agentPreferences.linkedAgents.includes(agent.id)) {
          agentsStatus.agentPreferences.linkedAgents.push(agent.id);
        }
        if (req.setAsDefault) agentsStatus.agentPreferences.defaultAdapter = agent.id;
        if (req.defaultModel) {
          agentsStatus.agentPreferences.defaultModels[agent.id] = req.defaultModel;
        }
        return json({
          ok: true,
          agentId: agent.id,
          mode: 'auto',
          linked: true,
          alreadyLinked: false,
          changed: true,
          configPath: agent.mcpConfigPath,
          backupPath: `${agent.mcpConfigPath}.bak.20261230`,
          instructions: [],
          message: `已一键关联 ${agent.name} MCP 服务。`,
          agentPreferences: agentsStatus.agentPreferences
        });
      }
      return json({
        ok: true,
        agentId: req.agentId,
        mode: 'manual',
        linked: false,
        alreadyLinked: false,
        changed: false,
        configPath: null,
        backupPath: null,
        configSnippet: '{"mcpServers":{"czero-workbench":{"command":"node"}}}',
        instructions: ['打开桌面端 MCP 设置并粘贴上方 JSON。'],
        message: '该客户端需手动粘贴 MCP 配置。',
        agentPreferences: agentsStatus.agentPreferences
      });
    }
    if (urlStr === '/api/agents/preferences' && method === 'PATCH') {
      const req = body as {
        defaultAdapter?: string | null;
        defaultModels?: Record<string, string | null>;
      };
      if (req.defaultAdapter !== undefined) {
        agentsStatus.agentPreferences.defaultAdapter = req.defaultAdapter || undefined;
      }
      if (req.defaultModels) {
        for (const [k, v] of Object.entries(req.defaultModels)) {
          if (!v) delete agentsStatus.agentPreferences.defaultModels[k];
          else agentsStatus.agentPreferences.defaultModels[k] = v;
        }
      }
      return json({ ok: true, agentPreferences: agentsStatus.agentPreferences });
    }
    if (urlStr === '/api/onboarding/discovery' && method === 'GET') return json(discovery);
    if (urlStr.startsWith('/api/onboarding/prompts') && method === 'GET') return json(prompts);
    if (urlStr === '/api/chat/stream' && method === 'POST') {
      const ssePayload = [
        `event: agent-event\ndata: ${JSON.stringify({
          type: 'tool_call',
          callId: 't1',
          toolName: 'connector_discover',
          server: 'czero-workbench',
          timestamp: new Date().toISOString()
        })}\n\n`,
        `event: agent-event\ndata: ${JSON.stringify({
          type: 'tool_result',
          callId: 't1',
          toolName: 'connector_discover',
          summary: '发现 1 个 Obsidian 笔记库',
          timestamp: new Date().toISOString()
        })}\n\n`,
        `event: agent-event\ndata: ${JSON.stringify({
          type: 'text_delta',
          text: '已完成扫描并为你接入 SecondBrain 笔记库！',
          timestamp: new Date().toISOString()
        })}\n\n`,
        `event: agent-event\ndata: ${JSON.stringify({
          type: 'done',
          sessionId: 'sess-ob',
          fullText: '已完成扫描并为你接入 SecondBrain 笔记库！',
          citations: [],
          toolCallsCount: 1,
          durationMs: 120,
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
      return json({
        ok: true,
        overallStatus: 'healthy',
        timestamp: new Date().toISOString(),
        repoRoot: REPO_ROOT,
        spaceDir: '/tmp/onboarding-space',
        port: 4310,
        platform: 'darwin',
        nodeVersion: 'v24.18.0',
        summary: { pass: 5, warn: 0, fail: 0, total: 5 },
        checks: []
      });
    }
    if (urlStr === '/api/scheduler/state' && method === 'GET') {
      return json({
        ok: true,
        running: true,
        state: {
          schemaVersion: '1.0.0',
          updatedAt: new Date().toISOString(),
          connectorStates: {},
          recentLogs: []
        }
      });
    }
    if (urlStr.startsWith('/api/mcp-configs') && method === 'GET') {
      return json({
        ok: true,
        repoRoot: REPO_ROOT,
        entrypoint: '/repo/dist/server/core/mcp-server/index.js',
        spaceDir: '/tmp/onboarding-space',
        buildCommand: 'npm run build',
        buildNote: '先构建',
        client: 'all',
        clients: []
      });
    }
    return json({ ok: true });
  });

  globalThis.fetch = mockFetch as unknown as typeof fetch;
  window.fetch = mockFetch as unknown as typeof fetch;
  globalThis.EventSource = MockEventSource as unknown as typeof EventSource;

  return {
    calls,
    writeTextMock,
    restore() {
      globalThis.fetch = origFetch;
      window.fetch = origWindowFetch;
      globalThis.EventSource = origES;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: origClipboard
      });
    }
  };
}

let restoreNet: (() => void) | null = null;

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  resetV2ApiCache();
});

afterEach(() => {
  cleanup();
  restoreNet?.();
  restoreNet = null;
  window.history.replaceState(null, '', '/');
  resetV2ApiCache();
});

describe('Zero-Barrier AI Onboarding Studio & Agent Linking UI Flow', () => {
  it('opens the hardware recommendation from the tour, saves an override, and preserves it on reopen', async () => {
    const snap = await buildOnboardingSnapshot();
    const discovery = createMockDiscovery();
    discovery.kbStats.totalChunks = 5;
    const net = installOnboardingMockNetwork(snap, createMockAgentsStatus(), discovery, createMockPrompts());
    restoreNet = net.restore;
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: '个人菜单' }));
    fireEvent.click(screen.getByRole('button', { name: '新手引导' }));
    for (let i = 0; i < 4; i++) fireEvent.keyDown(window, { key: 'ArrowRight' });
    fireEvent.click(screen.getByRole('button', { name: '设置语义检索' }));
    const choice = await screen.findByRole<HTMLSelectElement>('combobox', { name: '本地语义检索' });
    expect(choice.value).toBe('bge-base-zh');
    expect(screen.getByText('本机推荐')).toBeTruthy();
    expect(screen.getByText(/8 GB 内存 · 4 个逻辑核心/).textContent).toContain('98 MB');
    const writes = () => net.calls.filter((c) => c.url === '/api/kb/semantic/config');
    fireEvent.change(choice, { target: { value: 'bge-small-zh' } });
    expect(screen.getByText(/按需下载约 23 MB/)).toBeTruthy();
    expect(writes()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '保存并继续' }));
    await screen.findByRole('heading', { name: '你想在桌面上看到什么？' });
    expect(writes().map((c) => c.body)).toEqual([
      { enabled: true, presetId: 'bge-small-zh', autoIndex: true }
    ]);
    fireEvent.click(screen.getByRole('button', { name: '关闭引导' }));
    fireEvent.click(screen.getByRole('button', { name: '个人菜单' }));
    fireEvent.click(screen.getByRole('button', { name: 'AI 一键开箱' }));
    fireEvent.click(screen.getByRole('tab', { name: '接入知识库' }));
    expect((await screen.findByRole<HTMLSelectElement>('combobox', { name: '本地语义检索' })).value).toBe('bge-small-zh');
    fireEvent.click(screen.getByRole('button', { name: '下一步' }));
    expect(writes()).toHaveLength(1);
  });

  it.each([false, true])('respects keyword-only search, including a previous opt-out (saved: %s)', async (saved) => {
    const snap = await buildOnboardingSnapshot();
    const net = installOnboardingMockNetwork(snap, createMockAgentsStatus(), createMockDiscovery(), createMockPrompts(), {
      savedSearch: saved ? { enabled: false, presetId: 'bge-small-zh' } : undefined
    });
    restoreNet = net.restore;
    render(<ZeroBarrierOnboardingModal open initialStep={2} packs={[]} enabledPackIds={[]}
      kbDocCount={0} connectorsConfiguredCount={0} onClose={vi.fn()} onWorkbenchMutated={vi.fn()} />);
    const choice = await screen.findByRole<HTMLSelectElement>('combobox', { name: '本地语义检索' });
    if (!saved) fireEvent.change(choice, { target: { value: 'off' } });
    expect(choice.value).toBe('off');
    fireEvent.click(screen.getByRole('button', { name: saved ? '下一步' : '保存并继续' }));
    await screen.findByRole('heading', { name: '你想在桌面上看到什么？' });
    expect(net.calls.filter((c) => c.url === '/api/kb/semantic/config').map((c) => c.body))
      .toEqual(saved ? [] : [{ enabled: false }]);
  });

  it('allows skipping a failed semantic configuration', async () => {
    const snap = await buildOnboardingSnapshot();
    const net = installOnboardingMockNetwork(snap, createMockAgentsStatus(), createMockDiscovery(),
      createMockPrompts(), { failSearchSave: true });
    restoreNet = net.restore;
    render(<ZeroBarrierOnboardingModal open initialStep={2} packs={[]} enabledPackIds={[]}
      kbDocCount={0} connectorsConfiguredCount={0} onClose={vi.fn()} onWorkbenchMutated={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: '保存并继续' }));
    expect((await screen.findByRole('alert')).textContent).toContain('检索设置未保存');
    fireEvent.click(screen.getByRole('button', { name: '跳过此步' }));
    expect(screen.getByRole('heading', { name: '你想在桌面上看到什么？' })).toBeTruthy();
    expect(net.calls.filter((c) => c.url === '/api/kb/semantic/config')).toHaveLength(1);
  });

  it('moves onboarding actions into Settings and opens the 3-step studio without hijacking initial render', async () => {
    const snap = await buildOnboardingSnapshot();
    const agentsStatus = createMockAgentsStatus();
    const net = installOnboardingMockNetwork(
      snap,
      agentsStatus,
      createMockDiscovery(),
      createMockPrompts()
    );
    restoreNet = net.restore;

    render(<App />);

    // Initial render does NOT hijack with a modal or show the removed desk banner
    await screen.findByRole('heading', { name: /小林/ });
    expect(screen.queryByRole('dialog', { name: 'AI 零门槛开箱引导' })).toBeNull();
    expect(screen.queryByRole('region', { name: '新手快速上手清单' })).toBeNull();
    expect(document.querySelector('[aria-label="本地 AI 智能体一键开箱引导"]')).toBeNull();

    // Navigate to Settings cabin via profile menu where the onboarding actions now live
    fireEvent.click(screen.getByRole('button', { name: '个人菜单' }));
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    expect(await screen.findByRole('button', { name: /接入知识库/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /定制工作台/ })).toBeTruthy();

    // Clicking "管理 Agent 关联" launches ZeroBarrierOnboardingModal
    fireEvent.click(screen.getByRole('button', { name: /关联 AI 助手/ }));
    const modal = await screen.findByRole('dialog', { name: 'AI 零门槛开箱引导' });

    // Selecting a different assistant switches the single, optional model picker without linking.
    const ui = within(modal);
    expect(await ui.findByText('本机已发现 3 个助手')).toBeTruthy();
    expect(ui.getAllByRole('radio')).toHaveLength(3);
    expect(ui.getByText('模型与连接设置').closest('details')?.open).toBe(false);
    fireEvent.click(ui.getByText('模型与连接设置'));
    fireEvent.click(ui.getByRole('radio', { name: /Antigravity/ }));
    expect(await ui.findByText('Gemini 2.5 Pro')).toBeTruthy();
    expect(ui.getByText('模型与连接设置').closest('details')?.open).toBe(true);
    expect(ui.queryByText('o4-mini')).toBeNull();
    expect(net.calls.some((call) => call.url === '/api/agents/link')).toBe(false);
    fireEvent.click(ui.getByRole('radio', { name: /Codex/ }));
    await ui.findByText('o4-mini');
    fireEvent.click(ui.getByRole('button', {name: '刷新模型'}));
    expect(await ui.findByText('New option')).toBeTruthy();
    expect(net.calls.some((call) => call.url === '/api/agents/preferences')).toBe(false);
    fireEvent.change(ui.getByLabelText('默认模型'), { target: { value: 'o4-mini' } });
    await waitFor(() => {
      const prefCall = net.calls.find(
        (c) => c.method === 'PATCH' && c.url === '/api/agents/preferences'
      );
      expect(prefCall).toBeTruthy();
      expect(prefCall?.body).toMatchObject({ defaultModels: { codex: 'o4-mini' } });
    });

    fireEvent.click(ui.getByRole('button', { name: '连接并继续' }));
    expect(await ui.findByText(/已连接 Codex/)).toBeTruthy();
    expect(net.calls.find((call) => call.url === '/api/agents/link')?.body).toMatchObject({
      agentId: 'codex', defaultModel: 'o4-mini'
    });
    fireEvent.click(ui.getByRole('button', { name: '上一步' }));
    expect(ui.getByText(/已一键关联 Codex MCP 服务/)).toBeTruthy();
    fireEvent.click(ui.getByText('查看配置与备份路径'));
    expect(ui.getByText(/config\.toml\.bak\.20261230/)).toBeTruthy();
    fireEvent.click(ui.getByRole('button', { name: '下一步' }));

    // Step 2: selecting a folder + sync interval directly persists to connector config and triggers incremental sync.
    expect(ui.getByText('Codex 对话记录')).toBeTruthy();
    expect(ui.queryByText('AI 与科技前沿')).toBeNull();
    expect(ui.queryByText('资讯订阅')).toBeNull();
    fireEvent.click(ui.getByText('笔记与文档'));
    fireEvent.click(ui.getByRole('checkbox', { name: /SecondBrain 笔记库/ }));
    fireEvent.change(ui.getByLabelText('笔记与文档自动同步频率'), { target: { value: '15' } });
    expect(net.calls.some((call) => call.url === '/api/connectors/local-docs/config')).toBe(false);
    expect(net.calls.some((call) => call.url === '/api/kb/semantic/config')).toBe(false);
    expect(net.calls.some((call) => call.url === '/api/chat/stream')).toBe(false);
    fireEvent.click(ui.getByRole('button', { name: '保存并同步' }));
    await waitFor(() => {
      const cfgCall = net.calls.find(
        (c) => c.method === 'POST' && c.url === '/api/connectors/local-docs/config'
      );
      expect(cfgCall?.body).toMatchObject({
        enabled: true,
        intervalMinutes: 15,
        settings: { directories: ['/Users/demo/Documents/SecondBrain'] }
      });
      expect(
        net.calls.some((c) => c.method === 'POST' && c.url === '/api/connectors/local-docs/sync')
      ).toBe(true);
      expect(within(modal).getByText(/已保存 1 项配置并完成增量同步/)).toBeTruthy();
    });
    const searchIndex = net.calls.findIndex((c) => c.url === '/api/kb/semantic/config');
    expect(net.calls[searchIndex]?.body).toEqual({
      enabled: true, presetId: 'bge-base-zh', autoIndex: false
    });
    expect(searchIndex).toBeLessThan(net.calls.findIndex((c) => c.url === '/api/connectors/local-docs/sync'));

    // Natural-language supplemental requests still invoke the embedded AI assistant playbook.
    fireEvent.change(ui.getByLabelText('补充资料来源'), {
      target: { value: '帮我再扫描一下工作笔记子目录' }
    });
    fireEvent.click(ui.getByRole('button', { name: '接入知识库' }));
    await waitFor(() => {
      expect(within(modal).getByText(/已完成扫描并为你接入 SecondBrain 笔记库/)).toBeTruthy();
      expect(within(modal).getByText('connector_discover')).toBeTruthy();
    });

    const streamCall = net.calls.find((c) => c.method === 'POST' && c.url === '/api/chat/stream');
    expect(streamCall?.body).toMatchObject({
      adapterId: 'codex',
      model: 'o4-mini',
      message: expect.stringContaining('~/Documents/SecondBrain'),
      systemPromptHint: 'SYSTEM_PLAYBOOK_KNOWLEDGE_ONBOARDING_V2'
    });

    // Step 3: conversational hobby crafting with inspiration tags & live module preview
    fireEvent.click(within(modal).getByRole('button', { name: /下一步/ }));
    expect(net.calls.filter((c) => c.url === '/api/kb/semantic/config')).toHaveLength(1);
    fireEvent.click(within(modal).getByRole('button', { name: '胶片摄影' }));
    fireEvent.click(within(modal).getByRole('button', { name: /定制桌面/ }));

    await waitFor(() => {
      const hobbyStream = net.calls.filter(
        (c) => c.method === 'POST' && c.url === '/api/chat/stream'
      )[1];
      expect(hobbyStream?.body).toMatchObject({
        adapterId: 'codex',
        systemPromptHint: 'SYSTEM_PLAYBOOK_HOBBY_CRAFTING_V2'
      });
    });
  });

  it('keeps a saved model distinct from discovered choices when listing is unsupported', async () => {
    const snap = await buildOnboardingSnapshot();
    const status = createMockAgentsStatus();
    const agent = status.agents.find((item) => item.id === 'codex')!;
    agent.recommendedModels = [];
    status.agentPreferences.defaultModels.codex = 'private-model';
    const net = installOnboardingMockNetwork(snap, status, createMockDiscovery(), createMockPrompts());
    restoreNet = net.restore;
    render(
      <ZeroBarrierOnboardingModal
        open
        packs={snap.packs}
        enabledPackIds={['core-focus']}
        kbDocCount={0}
        connectorsConfiguredCount={0}
        onClose={vi.fn()}
        onWorkbenchMutated={vi.fn()}
      />
    );
    const ui = within(screen.getByRole('dialog'));
    fireEvent.click(await ui.findByText('模型与连接设置'));
    expect(await ui.findByText('此助手未提供模型列表。')).toBeTruthy();
    expect(ui.getByText('private-model（已保存，未验证）')).toBeTruthy();
    expect(ui.getByText('跟随官方默认')).toBeTruthy();
    expect(ui.getByLabelText('自定义模型名称')).toBeTruthy();
    expect(net.calls.some((call) => call.url === '/api/agents/preferences')).toBe(false);
  });

  it('keeps manual connection instructions available and previews quick requests before sending', async () => {
    const snap = await buildOnboardingSnapshot();
    const net = installOnboardingMockNetwork(snap, createMockAgentsStatus(), createMockDiscovery(), createMockPrompts());
    restoreNet = net.restore;
    render(
      <ZeroBarrierOnboardingModal
        open
        packs={snap.packs}
        enabledPackIds={['core-focus']}
        kbDocCount={0}
        connectorsConfiguredCount={0}
        onClose={vi.fn()}
        onWorkbenchMutated={vi.fn()}
      />
    );

    const ui = within(screen.getByRole('dialog'));
    fireEvent.click(await ui.findByRole('button', { name: '更多助手' }));
    fireEvent.click(ui.getByRole('radio', { name: /WorkBuddy/ }));
    fireEvent.click(ui.getByRole('button', { name: '查看连接方法' }));
    expect(await ui.findByText('该客户端需手动粘贴 MCP 配置。')).toBeTruthy();
    expect(ui.getByRole('tab', { name: '连接 AI' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(ui.getByRole('button', { name: '复制 MCP 配置' }));
    await waitFor(() => expect(net.writeTextMock).toHaveBeenCalledWith(expect.stringContaining('czero-workbench')));
    fireEvent.click(ui.getByRole('radio', { name: /Codex/ }));
    expect(ui.queryByText('该客户端需手动粘贴 MCP 配置。')).toBeNull();
    fireEvent.click(ui.getByRole('tab', { name: '接入知识库' }));
    fireEvent.click(ui.getByText('快捷接入'));
    fireEvent.click(ui.getByRole('button', { name: '接入我的 Obsidian 笔记库' }));
    expect(
      (ui.getByRole('textbox', { name: '补充资料来源' }) as HTMLTextAreaElement).value
    ).toContain('Obsidian');
    expect(net.calls.some((call) => call.url === '/api/chat/stream')).toBe(false);
  });

  it('supports GUI-only Agent copy-ready prompt workflow and live SSE refresh indicators in ZeroBarrierOnboardingModal', async () => {
    const snap = await buildOnboardingSnapshot();
    const agentsStatus = createMockAgentsStatus();
    // Simulate GUI-only machine (only Antigravity available, no CLI engines)
    agentsStatus.agents = agentsStatus.agents.map((a) =>
      a.id === 'antigravity' ? { ...a, available: true, mcpLinked: true, mcpLinkStatus: 'linked' } : { ...a, available: false }
    );
    agentsStatus.directChatAvailableCount = 0;
    agentsStatus.recommendedAdapter = null;
    agentsStatus.recommendedAgent = 'antigravity';
    agentsStatus.clis = [];

    const net = installOnboardingMockNetwork(
      snap,
      agentsStatus,
      createMockDiscovery(),
      createMockPrompts()
    );
    restoreNet = net.restore;

    const { rerender } = render(
      <ZeroBarrierOnboardingModal
        open
        initialStep={2}
        packs={snap.packs}
        enabledPackIds={['core-focus']}
        kbDocCount={0}
        connectorsConfiguredCount={0}
        onClose={vi.fn()}
        onWorkbenchMutated={vi.fn()}
      />
    );

    const modal = await screen.findByRole('dialog', { name: 'AI 零门槛开箱引导' });
    const step3TabBefore = within(modal).getByRole('tab', { name: /定制桌面/ });
    expect(step3TabBefore.className).not.toContain('is-done');
    await within(modal).findByText('Antigravity');
    const copyBtn = within(modal).getByRole('button', { name: '保存并复制指令' });
    fireEvent.click(copyBtn);
    expect(net.calls.find((c) => c.url === '/api/kb/semantic/config')?.body).toMatchObject({
      enabled: true, presetId: 'bge-base-zh'
    });
    await waitFor(() => {
      expect(net.writeTextMock).toHaveBeenCalledWith(
        expect.stringContaining('~/Documents/SecondBrain')
      );
    });
    expect(within(modal).getByText(/粘贴到 Antigravity 中发送/)).toBeTruthy();

    // Simulate live SSE update increasing kbDocCount & adding newly crafted custom pack
    rerender(
      <ZeroBarrierOnboardingModal
        open
        initialStep={2}
        packs={snap.packs}
        enabledPackIds={['core-focus', 'film-darkroom']}
        kbDocCount={12}
        connectorsConfiguredCount={1}
        onClose={vi.fn()}
        onWorkbenchMutated={vi.fn()}
      />
    );

    expect(within(modal).getByText(/知识库已更新，新增 12 篇文档/)).toBeTruthy();

    // Jump to Step 3 and verify live newly crafted module badge ONLY appears on newly added pack
    const step3TabAfter = within(modal).getByRole('tab', { name: /定制桌面/ });
    expect(step3TabAfter.className).toContain('is-done');
    fireEvent.click(step3TabAfter);
    expect(within(modal).getByText('胶片暗房工坊')).toBeTruthy();
    expect(within(modal).getAllByText('新上桌')).toHaveLength(1);
    const focusChip = within(modal).getByText('今日主焦').closest('.cz-onboard-pack-chip')!;
    expect(focusChip.textContent).not.toContain('新上桌');
    const filmChip = within(modal).getByText('胶片暗房工坊').closest('.cz-onboard-pack-chip')!;
    expect(filmChip.textContent).toContain('新上桌');
  });

  it('does not show false 新上桌 badges on pre-existing packs or false KB deltas when opening the modal (both initial open and false->true reopen)', async () => {
    const snap = await buildOnboardingSnapshot();
    const agentsStatus = createMockAgentsStatus();
    agentsStatus.agents = agentsStatus.agents.map((a) =>
      a.id === 'antigravity'
        ? { ...a, available: true, mcpLinked: true, mcpLinkStatus: 'linked' }
        : { ...a, available: false }
    );
    agentsStatus.directChatAvailableCount = 0;
    agentsStatus.recommendedAdapter = null;
    agentsStatus.recommendedAgent = 'antigravity';
    agentsStatus.clis = [];

    const net = installOnboardingMockNetwork(
      snap,
      agentsStatus,
      createMockDiscovery(),
      createMockPrompts()
    );
    restoreNet = net.restore;

    // 1. Mounted closed with initial packs, then packs/kb grow before modal opens (like App.tsx)
    const { rerender } = render(
      <ZeroBarrierOnboardingModal
        open={false}
        initialStep={3}
        packs={snap.packs}
        enabledPackIds={['core-focus']}
        kbDocCount={0}
        connectorsConfiguredCount={0}
        onClose={vi.fn()}
        onWorkbenchMutated={vi.fn()}
      />
    );

    // Now open with >3 pre-existing enabled packs and 10 existing docs
    rerender(
      <ZeroBarrierOnboardingModal
        open
        initialStep={3}
        packs={snap.packs}
        enabledPackIds={['core-focus', 'film-darkroom', 'pack-fitness', 'pack-chef']}
        kbDocCount={10}
        connectorsConfiguredCount={2}
        onClose={vi.fn()}
        onWorkbenchMutated={vi.fn()}
      />
    );

    const modal = await screen.findByRole('dialog', { name: 'AI 零门槛开箱引导' });
    // Step 3 stepper tab must show "3" (not completed) until a module is actually customized/crafted
    const step3Tab = within(modal).getByRole('tab', { name: /定制桌面/ });
    expect(step3Tab.className).not.toContain('is-done');
    expect(step3Tab.textContent).toContain('3');

    expect(within(modal).getByText('今日主焦')).toBeTruthy();
    expect(within(modal).getByText('胶片暗房工坊')).toBeTruthy();
    // Pre-existing packs MUST NOT be marked as 新上桌
    expect(within(modal).queryByText('新上桌')).toBeNull();

    // Step 2 must NOT claim new docs were detected yet when kbDocCount hasn't changed since open
    fireEvent.click(within(modal).getByRole('tab', { name: /接入知识库/ }));
    expect(within(modal).queryByText(/知识库已更新/)).toBeNull();

    // When 5 more docs arrive via SSE while modal is open, delta must be +5 (not 15)
    rerender(
      <ZeroBarrierOnboardingModal
        open
        initialStep={3}
        packs={snap.packs}
        enabledPackIds={['core-focus', 'film-darkroom']}
        kbDocCount={15}
        connectorsConfiguredCount={2}
        onClose={vi.fn()}
        onWorkbenchMutated={vi.fn()}
      />
    );
    expect(within(modal).getByText(/知识库已更新，新增 5 篇文档/)).toBeTruthy();
  });

  it('honors saved defaultAdapter/defaultModel in JarvisChatDrawer, supports model switch & magic playbook starters, and upgrades AutopilotMcpHub', async () => {
    const snap = await buildOnboardingSnapshot();
    const agentsStatus = createMockAgentsStatus();
    agentsStatus.agentPreferences = {
      defaultAdapter: 'opencode',
      defaultModels: { opencode: 'anthropic/claude-sonnet-4-5', codex: 'gpt-5.4' },
      linkedAgents: ['opencode']
    };

    const net = installOnboardingMockNetwork(
      snap,
      agentsStatus,
      createMockDiscovery(),
      createMockPrompts()
    );
    restoreNet = net.restore;

    render(
      <JarvisChatDrawer
        open
        nickname="小林"
        packs={snap.packs}
        kbDocCount={0}
        onClose={vi.fn()}
        attachedSnippets={[]}
        onRemoveSnippet={vi.fn()}
        onClearSnippets={vi.fn()}
        onOpenKbDoc={vi.fn()}
        onGoToMcpHub={vi.fn()}
      />
    );

    const chat = await screen.findByRole('dialog', { name: '贾维斯指挥对话舱' });
    await waitFor(() => {
      expect((within(chat).getByLabelText('选择本机 AI CLI 引擎') as HTMLSelectElement).value).toBe('opencode');
      expect((within(chat).getByLabelText('选择对话模型') as HTMLSelectElement).value).toBe(
        'anthropic/claude-sonnet-4-5'
      );
    });

    // Click magic starter "帮我接入知识库" -> injects knowledge-onboarding playbook hint on send
    fireEvent.click(within(chat).getByRole('button', { name: '帮我接入知识库' }));
    await waitFor(() => {
      expect(
        net.calls.some((c) => c.url.startsWith('/api/onboarding/prompts'))
      ).toBe(true);
    });
    fireEvent.click(within(chat).getByRole('button', { name: '发送' }));
    await waitFor(() => {
      const streamCall = net.calls.find((c) => c.method === 'POST' && c.url === '/api/chat/stream');
      expect(streamCall?.body).toMatchObject({
        adapterId: 'opencode',
        model: 'anthropic/claude-sonnet-4-5',
        systemPromptHint: 'SYSTEM_PLAYBOOK_KNOWLEDGE_ONBOARDING_V2'
      });
    });

    cleanup();

    // Verify upgraded AutopilotMcpHub shows CLI + GUI agents, 1-click MCP link, model selector & onboarding CTA
    const onOpenOnboarding = vi.fn();
    render(
      <AutopilotMcpHub
        sseTick={0}
        onOpenZeroBarrierOnboarding={onOpenOnboarding}
      />
    );

    const kbGuideBtn = await screen.findByRole('button', { name: /接入知识库/ });
    fireEvent.click(kbGuideBtn);
    expect(onOpenOnboarding).toHaveBeenCalledWith(2);

    const hobbyGuideBtn = screen.getByRole('button', { name: /定制工作台/ });
    fireEvent.click(hobbyGuideBtn);
    expect(onOpenOnboarding).toHaveBeenCalledWith(3);

    const manageAgentBtn = screen.getByRole('button', { name: /关联 AI 助手/ });
    fireEvent.click(manageAgentBtn);
    expect(onOpenOnboarding).toHaveBeenCalledWith(1);

    fireEvent.click(screen.getByRole('button', { name: 'AI 与 MCP' }));
    const agentPanel = screen.getByRole('region', { name: '本机 AI 引擎' });
    expect(await within(agentPanel).findByText('Antigravity')).toBeTruthy();
    expect(within(agentPanel).getByText('Codex')).toBeTruthy();

    fireEvent.click(within(agentPanel).getAllByRole('button', { name: /一键关联 MCP/ })[0]);
    await waitFor(() => {
      expect(
        net.calls.some((c) => c.method === 'POST' && c.url === '/api/agents/link')
      ).toBe(true);
    });
  });

  it('opens ZeroBarrierOnboardingModal directly via #onboarding hash and TopBar profile menu, and clears hash on Escape', async () => {
    const snap = await buildOnboardingSnapshot();
    const agentsStatus = createMockAgentsStatus();
    const net = installOnboardingMockNetwork(
      snap,
      agentsStatus,
      createMockDiscovery(),
      createMockPrompts()
    );
    restoreNet = net.restore;

    const initialUrl = window.location.href;
    window.history.replaceState(null, '', '/#onboarding');
    try {
      render(<App />);
      expect(await screen.findByRole('dialog', { name: 'AI 零门槛开箱引导' })).toBeTruthy();

      fireEvent.keyDown(window, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'AI 零门槛开箱引导' })).toBeNull();
      });
      expect(window.location.hash).toBe('');

      // Reopen from TopBar profile menu
      fireEvent.click(screen.getByRole('button', { name: '个人菜单' }));
      fireEvent.click(screen.getByRole('button', { name: 'AI 一键开箱' }));
      expect(await screen.findByRole('dialog', { name: 'AI 零门槛开箱引导' })).toBeTruthy();
    } finally {
      window.history.replaceState(null, '', initialUrl);
    }
  });

  it('auto-opens ZeroBarrierOnboardingModal once on first clean-start visit, persists dismissal, marks completion, and re-triggers after clean-start reset', async () => {
    const snap = await buildOnboardingSnapshot();
    snap.profile.onboarding = {
      completed: false,
      cleanStartApplied: true,
      autoLaunchZeroBarrier: true,
      completedSteps: []
    };
    const agentsStatus = createMockAgentsStatus();
    const net = installOnboardingMockNetwork(
      snap,
      agentsStatus,
      createMockDiscovery(),
      createMockPrompts()
    );
    restoreNet = net.restore;

    const firstRender = render(<App />);

    // Automatically opens ZeroBarrierOnboardingModal on first visit
    const modal = await screen.findByRole('dialog', { name: 'AI 零门槛开箱引导' });
    expect(modal).toBeTruthy();

    // Closing via "稍后设置" closes modal & persists autoLaunchZeroBarrier: false + zeroBarrierDismissedAt
    fireEvent.click(within(modal).getByRole('button', { name: '稍后设置' }));
    expect(net.calls.some((c) => c.url === '/api/kb/semantic/config')).toBe(false);
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'AI 零门槛开箱引导' })).toBeNull();
    });

    await waitFor(() => {
      const dismissPatch = net.calls.find(
        (c) =>
          c.method === 'POST' &&
          c.url === '/api/layout' &&
          (c.body as { profilePatch?: { onboarding?: { autoLaunchZeroBarrier?: boolean } } })
            ?.profilePatch?.onboarding?.autoLaunchZeroBarrier === false
      );
      expect(dismissPatch).toBeTruthy();
      const onb = (
        dismissPatch?.body as {
          profilePatch: {
            onboarding: {
              cleanStartApplied?: boolean;
              autoLaunchZeroBarrier?: boolean;
              zeroBarrierCompleted?: boolean;
              zeroBarrierDismissedAt?: string;
            };
          };
        }
      ).profilePatch.onboarding;
      expect(onb.cleanStartApplied).toBe(true);
      expect(onb.autoLaunchZeroBarrier).toBe(false);
      expect(typeof onb.zeroBarrierDismissedAt).toBe('string');
      expect(onb.zeroBarrierCompleted).toBeUndefined();
    });

    // Unmount and remount <App />: persisted onboarding prevents auto-opening a second time
    firstRender.unmount();
    render(<App />);
    await screen.findByRole('heading', { name: /小林/ });
    expect(screen.queryByRole('dialog', { name: 'AI 零门槛开箱引导' })).toBeNull();

    // Triggering a clean-start reset from Settings resets the guard and auto-opens onboarding again upon returning to Desk
    fireEvent.click(screen.getByRole('button', { name: '个人菜单' }));
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    fireEvent.click(await screen.findByRole('button', { name: '系统与数据' }));
    const resetRegion = await screen.findByRole('region', { name: '数据空间与重置' });
    fireEvent.click(within(resetRegion).getByRole('button', { name: '清空示例数据 · 从零开始' }));
    fireEvent.click(within(resetRegion).getByRole('button', { name: '确认清空并从零开始' }));
    await within(resetRegion).findByText(/已清空示例数据/);
    fireEvent.click(screen.getByRole('tab', { name: '工作台' }));

    const reopenedModal = await screen.findByRole('dialog', { name: 'AI 零门槛开箱引导' });
    // Navigate to Step 3 and click "完成，回到桌面" -> persists zeroBarrierCompleted: true
    fireEvent.click(within(reopenedModal).getByRole('tab', { name: /定制桌面/ }));
    fireEvent.click(await within(reopenedModal).findByRole('button', { name: /完成，回到桌面/ }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'AI 零门槛开箱引导' })).toBeNull();
    });
    await waitFor(() => {
      const completePatch = net.calls.find(
        (c) =>
          c.method === 'POST' &&
          c.url === '/api/layout' &&
          (c.body as { profilePatch?: { onboarding?: { zeroBarrierCompleted?: boolean } } })
            ?.profilePatch?.onboarding?.zeroBarrierCompleted === true
      );
      expect(completePatch).toBeTruthy();
      const onb = (
        completePatch?.body as {
          profilePatch: {
            onboarding: {
              autoLaunchZeroBarrier?: boolean;
              zeroBarrierCompleted?: boolean;
              zeroBarrierDismissedAt?: string;
            };
          };
        }
      ).profilePatch.onboarding;
      expect(onb.autoLaunchZeroBarrier).toBe(false);
      expect(onb.zeroBarrierCompleted).toBe(true);
      expect(typeof onb.zeroBarrierDismissedAt).toBe('string');
    });
  });

  it('shows a clear stale-backend restart hint when GET /api/agents/status returns 404', async () => {
    const snap = await buildOnboardingSnapshot();
    const agentsStatus = createMockAgentsStatus();
    const net = installOnboardingMockNetwork(
      snap,
      agentsStatus,
      createMockDiscovery(),
      createMockPrompts(),
      { agentsStatus404: true }
    );
    restoreNet = net.restore;

    render(
      <ZeroBarrierOnboardingModal
        open
        initialStep={1}
        packs={snap.packs}
        enabledPackIds={['core-focus']}
        kbDocCount={0}
        connectorsConfiguredCount={0}
        onClose={vi.fn()}
        onWorkbenchMutated={vi.fn()}
      />
    );

    const modal = await screen.findByRole('dialog', { name: 'AI 零门槛开箱引导' });
    expect(
      await within(modal).findByText(
        '检测到后台工作台服务仍是旧版本（接口返回 404），请重启工作台服务后再点击「重试探测」。'
      )
    ).toBeTruthy();
  });

  it('hydrates saved folders, agent logs, and email auto-sync intervals on reopen and persists custom folders & interval edits', async () => {
    const snap = await buildOnboardingSnapshot();
    const agentsStatus = createMockAgentsStatus();
    const discovery = createMockDiscovery();
    discovery.configuredSources = {
      localDocs: {
        configured: true,
        enabled: true,
        intervalMinutes: 30,
        defaultIntervalMinutes: 30,
        directories: ['/Users/demo/Documents/SecondBrain', '/Users/demo/work/specs'],
        extraFolders: [
          {
            id: 'configured-local-0',
            name: 'specs',
            path: '/Users/demo/work/specs',
            displayPath: '~/work/specs'
          }
        ],
        totalSyncedDocs: 42
      },
      agentLogs: {
        configured: true,
        enabled: true,
        intervalMinutes: 60,
        defaultIntervalMinutes: 60,
        sources: ['antigravity'],
        extraDirectories: [],
        totalSyncedDocs: 120
      },
      industryRadar: {
        configured: false,
        enabled: false,
        intervalMinutes: 120,
        defaultIntervalMinutes: 120,
        presetIds: [],
        customRssUrls: [],
        customKeywords: [],
        totalSyncedDocs: 0
      },
      otherConnectors: [
        {
          id: 'email-imap',
          name: '邮箱收件箱 (IMAP)',
          category: 'email',
          configured: true,
          enabled: true,
          intervalMinutes: 30,
          defaultIntervalMinutes: 30,
          status: 'ok',
          totalSyncedDocs: 18,
          hasSecret: true,
          accountHint: 'demo@163.com'
        }
      ]
    };

    const net = installOnboardingMockNetwork(
      snap,
      agentsStatus,
      discovery,
      createMockPrompts()
    );
    restoreNet = net.restore;

    render(
      <ZeroBarrierOnboardingModal
        open
        initialStep={2}
        packs={snap.packs}
        enabledPackIds={['core-focus']}
        kbDocCount={180}
        connectorsConfiguredCount={3}
        onClose={vi.fn()}
        onWorkbenchMutated={vi.fn()}
        onOpenConnectors={vi.fn()}
      />
    );

    const modal = await screen.findByRole('dialog', { name: 'AI 零门槛开箱引导' });
    const ui = within(modal);

    // Pre-configured folders, agent logs, and email connector are immediately hydrated and checked
    await waitFor(() => {
      expect((ui.getByRole('checkbox', { name: /SecondBrain 笔记库/ }) as HTMLInputElement).checked).toBe(true);
      expect((ui.getByRole('checkbox', { name: /specs/ }) as HTMLInputElement).checked).toBe(true);
      expect((ui.getByRole('checkbox', { name: /Antigravity 对话记录/ }) as HTMLInputElement).checked).toBe(true);
      expect((ui.getByRole('checkbox', { name: /邮箱收件箱/ }) as HTMLInputElement).checked).toBe(true);
    });
    expect(ui.getByText(/已接入 4 项 · 后台定时自动同步/)).toBeTruthy();
    expect((ui.getByLabelText('邮箱收件箱 (IMAP)自动同步频率') as HTMLSelectElement).value).toBe('30');

    // Add a custom folder and change email auto-sync interval to 15 minutes
    fireEvent.change(ui.getByLabelText('添加其他文件夹路径'), {
      target: { value: '~/notes/projects' }
    });
    fireEvent.click(ui.getByRole('button', { name: /添加文件夹/ }));
    await waitFor(() => {
      expect((ui.getByRole('checkbox', { name: /projects/ }) as HTMLInputElement).checked).toBe(true);
    });
    fireEvent.change(ui.getByLabelText('邮箱收件箱 (IMAP)自动同步频率'), {
      target: { value: '15' }
    });

    fireEvent.click(ui.getByRole('button', { name: '保存并同步' }));

    await waitFor(() => {
      const localSave = net.calls.find(
        (c) => c.method === 'POST' && c.url === '/api/connectors/local-docs/config'
      );
      expect(localSave?.body).toMatchObject({
        enabled: true,
        intervalMinutes: 30,
        settings: {
          directories: [
            '/Users/demo/Documents/SecondBrain',
            '/Users/demo/work/specs',
            '/Users/demo/notes/projects'
          ]
        }
      });

      const emailSave = net.calls.find(
        (c) => c.method === 'POST' && c.url === '/api/connectors/email-imap/config'
      );
      expect(emailSave?.body).toEqual({
        enabled: true,
        intervalMinutes: 15
      });

      expect(ui.getByText(/已保存 2 项配置并完成增量同步/)).toBeTruthy();
      expect((ui.getByLabelText('邮箱收件箱 (IMAP)自动同步频率') as HTMLSelectElement).value).toBe('15');
      expect((ui.getByRole('checkbox', { name: /projects/ }) as HTMLInputElement).checked).toBe(true);
    });
  });
});
