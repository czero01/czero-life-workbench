import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HANDOFF_PRESETS,
  buildExternalAgentHandoffPrompt
} from '../core/prompts/jarvis-handoff-prompt.js';
import { JarvisChatDrawer } from '../core/web/src/components/JarvisChatDrawer.js';
import { resetV2ApiCache } from '../core/web/src/hooks/useV2Api.js';
import type { ResolvedPack } from '../core/schema/workbench.js';

const SAMPLE_PACKS: ResolvedPack[] = [
  {
    manifest: {
      schemaVersion: '2.0.0',
      id: 'core-focus',
      name: '今日聚焦',
      icon: 'target',
      category: 'core',
      accentToken: 'coral',
      description: '每日待办',
      crossPackLinks: [],
      cards: []
    },
    source: 'core',
    cards: []
  }
];

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

afterEach(() => {
  cleanup();
  resetV2ApiCache();
  vi.restoreAllMocks();
});

describe('buildExternalAgentHandoffPrompt (browser-safe pure builder)', () => {
  it('generates MCP-aware handoff prompts for all 4 presets with strict on-demand docId-only refs & vault isolation', () => {
    expect(HANDOFF_PRESETS.map((p) => p.id)).toEqual([
      'continue',
      'new-module',
      'manage-todos',
      'kb-briefing'
    ]);

    const continuePrompt = buildExternalAgentHandoffPrompt({
      preset: 'continue',
      targetClientName: 'WorkBuddy',
      draftText: '帮我把明天的产品评审加入今日三件要事',
      recentTurns: [
        { role: 'user', content: '先看看我本周安排' },
        { role: 'assistant', content: '目前有 2 项高优待办待推进。' }
      ],
      attachedDocRefs: [
        { docId: 'doc-obs-42', title: 'Q2 路线图', sourceLabel: 'Obsidian' }
      ],
      enabledPackNames: ['今日聚焦', '手冲咖啡志'],
      nickname: 'Alex'
    });

    expect(continuePrompt).toContain('WorkBuddy');
    expect(continuePrompt).toContain('czero-workbench');
    expect(continuePrompt).toContain('帮我把明天的产品评审加入今日三件要事');
    expect(continuePrompt).toContain('[doc:doc-obs-42]');
    expect(continuePrompt).toContain('kb_get_doc');
    expect(continuePrompt).toContain('my-space/.vault/');
    expect(continuePrompt).toContain('my-space/.secrets/');
    expect(continuePrompt).toContain('热更新');
    expect(continuePrompt).toContain('近期对话摘录');

    const newModulePrompt = buildExternalAgentHandoffPrompt({
      preset: 'new-module',
      targetClientName: 'WorkBuddy',
      draftText: '公路骑行训练'
    });
    expect(newModulePrompt).toContain('workbench_list_catalog');
    expect(newModulePrompt).toContain('workbench_create_custom_pack');
    expect(newModulePrompt).toContain('iconSystem');
    expect(newModulePrompt).toContain('严禁使用原始 Emoji');

    const todosPrompt = buildExternalAgentHandoffPrompt({
      preset: 'manage-todos',
      targetClientName: 'Antigravity'
    });
    expect(todosPrompt).toContain('workbench_get_context({ includeCards: true })');
    expect(todosPrompt).toContain('workbench_upsert_data');

    const kbPrompt = buildExternalAgentHandoffPrompt({
      preset: 'kb-briefing',
      targetClientName: 'Cursor'
    });
    expect(kbPrompt).toContain('kb_search');
    expect(kbPrompt).toContain('chunkRange');
    expect(kbPrompt).toContain('[doc:<docId>]');
  });
});

describe('JarvisChatDrawer — One-Click Handoff to WorkBuddy / External MCP Clients', () => {
  it('defaults to detected WorkBuddy, switches presets, copies MCP config & handoff prompt, and triggers one-click link for auto-linkable clients', async () => {
    const clipboardSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardSpy }
    });

    const linkCalls: Array<{ agentId: string }> = [];
    let agyLinked = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/chat/clis')) {
        return jsonResponse({
          ok: true,
          checkedAt: '2026-12-30T00:00:00Z',
          platform: 'darwin',
          availableCount: 0,
          recommendedAdapter: null,
          clis: [
            { id: 'codex', name: 'OpenAI Codex CLI', binary: 'codex', available: false, resolvedPath: null, version: null, supportsMcpAutoWire: true, supportsSessionResume: true, installHint: '' }
          ],
          fallbackAdvice: {
            title: 'gui',
            summary: 'gui',
            steps: [],
            supportedGuiClients: ['WorkBuddy', 'Antigravity', 'Cursor'],
            mcpConfigCommand: 'npm run mcp:config'
          }
        });
      }
      if (url.startsWith('/api/chat/sessions')) {
        return jsonResponse({ ok: true, sessions: [] });
      }
      if (url.startsWith('/api/agents/status')) {
        return jsonResponse({
          ok: true,
          checkedAt: '2026-12-30T00:00:00Z',
          platform: 'darwin',
          availableCount: 2,
          directChatAvailableCount: 0,
          linkedCount: agyLinked ? 1 : 0,
          recommendedAdapter: null,
          recommendedAgent: 'antigravity',
          agentPreferences: { defaultModels: {}, linkedAgents: agyLinked ? ['antigravity'] : [] },
          clis: [],
          fallbackAdvice: {
            title: 'gui',
            summary: 'gui',
            steps: [],
            supportedGuiClients: ['WorkBuddy', 'Antigravity'],
            mcpConfigCommand: 'npm run mcp:config'
          },
          agents: [
            {
              id: 'workbuddy',
              name: 'WorkBuddy',
              kind: 'gui',
              available: true,
              canDirectChat: false,
              canAutoLinkMcp: false,
              mcpLinked: false,
              mcpLinkStatus: 'manual-only',
              mcpConfigPath: null,
              resolvedPath: '/Applications/WorkBuddy.app',
              version: null,
              recommendedModels: [],
              defaultModelHint: null,
              supportsFreeformModel: true,
              installHint: ''
            },
            {
              id: 'antigravity',
              name: 'Antigravity',
              kind: 'hybrid',
              available: true,
              canDirectChat: false,
              canAutoLinkMcp: true,
              mcpLinked: agyLinked,
              mcpLinkStatus: agyLinked ? 'linked' : 'not-linked',
              mcpConfigPath: '/Users/demo/.gemini/config/mcp_config.json',
              resolvedPath: '/Applications/Antigravity.app',
              version: null,
              recommendedModels: [],
              defaultModelHint: null,
              supportsFreeformModel: true,
              installHint: ''
            }
          ]
        });
      }
      if (url.startsWith('/api/mcp-configs')) {
        return jsonResponse({
          ok: true,
          repoRoot: '/repo',
          entrypoint: '/repo/dist/server/core/mcp-server/index.js',
          spaceDir: '/repo/my-space',
          buildCommand: 'npm run build',
          buildNote: 'build first',
          client: 'workbuddy',
          clients: [
            {
              id: 'workbuddy',
              displayName: 'WorkBuddy',
              targetPath: 'WorkBuddy MCP Settings (mcpServers JSON)',
              format: 'json',
              copyContent: JSON.stringify(
                { mcpServers: { 'czero-workbench': { command: 'node', args: ['/repo/dist/server/core/mcp-server/index.js'] } } },
                null,
                2
              ),
              setupHint: '打开 WorkBuddy → 设置 → MCP 服务 → 导入 JSON，粘贴后开启开关即可连接。'
            }
          ]
        });
      }
      if (url === '/api/agents/link' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as { agentId: string };
        linkCalls.push(body);
        if (body.agentId === 'antigravity') {
          agyLinked = true;
          return jsonResponse({
            ok: true,
            agentId: 'antigravity',
            mode: 'auto',
            linked: true,
            alreadyLinked: false,
            changed: true,
            configPath: '/Users/demo/.gemini/config/mcp_config.json',
            backupPath: null,
            instructions: [],
            message: '已成功一键写入官方 MCP 配置至 ~/.gemini/config/mcp_config.json。'
          });
        }
      }
      return jsonResponse({ ok: true });
    });

    vi.stubGlobal('fetch', fetchMock);

    const onMutated = vi.fn();
    render(
      <JarvisChatDrawer
        open
        nickname="小徐"
        packs={SAMPLE_PACKS}
        kbDocCount={12}
        onClose={vi.fn()}
        attachedSnippets={[
          {
            docId: 'doc-secret-free-1',
            title: '产品架构设计',
            snippet: 'NEVER_DUMP_THIS_RAW_SNIPPET_INTO_HANDOFF',
            sourceLabel: 'Obsidian'
          }
        ]}
        onRemoveSnippet={vi.fn()}
        onClearSnippets={vi.fn()}
        onOpenKbDoc={vi.fn()}
        onGoToMcpHub={vi.fn()}
        onWorkbenchMutated={onMutated}
      />
    );

    // Trigger button is immediately discoverable in Jarvis header even when no CLI is available
    const triggerBtn = await screen.findByRole('button', { name: /发给 WorkBuddy/ });
    fireEvent.click(triggerBtn);

    const sheet = await screen.findByRole('region', { name: '外部 MCP 客户端接力' });
    const ui = within(sheet);

    // Draft + attached docId (never raw snippet body!) appear in preview
    const promptTextarea = ui.getByLabelText('接力提示词预览') as HTMLTextAreaElement;
    expect(promptTextarea.value).toContain('WorkBuddy');
    expect(promptTextarea.value).toContain('[doc:doc-secret-free-1]');
    expect(promptTextarea.value).not.toContain('NEVER_DUMP_THIS_RAW_SNIPPET_INTO_HANDOFF');
    expect(promptTextarea.value).toContain('my-space/.vault/');

    // Switch scenario chip to 新建模块
    fireEvent.click(ui.getByRole('button', { name: '新建模块' }));
    expect(promptTextarea.value).toContain('workbench_create_custom_pack');
    expect(promptTextarea.value).toContain('iconSystem');

    // Copy WorkBuddy MCP JSON config on demand
    fireEvent.click(ui.getByRole('button', { name: '复制 MCP JSON 配置' }));
    await waitFor(() => {
      expect(clipboardSpy).toHaveBeenCalledWith(expect.stringContaining('czero-workbench'));
    });
    expect(await ui.findByText(/导入 JSON/)).toBeTruthy();

    // Copy primary handoff prompt
    fireEvent.click(ui.getByRole('button', { name: /一键复制提示词/ }));
    await waitFor(() => {
      expect(clipboardSpy).toHaveBeenLastCalledWith(expect.stringContaining('workbench_create_custom_pack'));
    });

    // Switch target to Antigravity (auto-linkable) and verify one-click MCP linking works
    fireEvent.change(ui.getByLabelText('选择目标外部客户端'), {
      target: { value: 'antigravity' }
    });
    const autoLinkBtn = await ui.findByRole('button', { name: '一键接入 MCP' });
    fireEvent.click(autoLinkBtn);

    await waitFor(() => {
      expect(linkCalls).toEqual([{ agentId: 'antigravity' }]);
      expect(ui.getByText('已接入 MCP')).toBeTruthy();
    });
    expect(onMutated).toHaveBeenCalled();
  });
});
