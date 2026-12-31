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
import type { CliAdapterId, DetectedAgentInfo } from '../core/web/src/types/v2.js';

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

function makeAgent(
  id: DetectedAgentInfo['id'],
  overrides: Partial<DetectedAgentInfo> = {}
): DetectedAgentInfo {
  return {
    id,
    name: id,
    kind: id === 'workbuddy' || id === 'claude-desktop' || id === 'deepseek-harness' ? 'gui' : 'cli',
    available: true,
    canDirectChat: false,
    canAutoLinkMcp: id !== 'workbuddy' && id !== 'deepseek-harness',
    mcpLinked: false,
    mcpLinkStatus: id === 'workbuddy' || id === 'deepseek-harness' ? 'manual-only' : 'not-linked',
    mcpConfigPath: null,
    resolvedPath: `/mock/${id}`,
    version: null,
    recommendedModels: [],
    defaultModelHint: null,
    supportsFreeformModel: true,
    installHint: '',
    ...overrides
  };
}

afterEach(() => {
  cleanup();
  resetV2ApiCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('buildExternalAgentHandoffPrompt (browser-safe pure builder)', () => {
  it('places task first across all 4 presets with strict on-demand docId-only refs & vault isolation', () => {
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

    expect(continuePrompt.startsWith('### 当前任务\n\n帮我把明天的产品评审')).toBe(true);
    expect(continuePrompt.indexOf('### 当前任务')).toBeLessThan(continuePrompt.indexOf('### 工作台'));
    expect(continuePrompt).toContain('WorkBuddy');
    const generic = buildExternalAgentHandoffPrompt({ preset: 'continue' });
    expect(generic).toContain('本地 Agent');
    expect(generic).not.toContain('WorkBuddy');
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
      draftText: '公路骑行训练',
      recentTurns: [{ role: 'user', content: '无关历史' }]
    });
    expect(newModulePrompt.startsWith('### 新建模块\n\n')).toBe(true);
    expect(newModulePrompt).toContain('workbench_list_catalog');
    expect(newModulePrompt).toContain('workbench_create_custom_pack');
    expect(newModulePrompt).toContain('iconSystem');
    expect(newModulePrompt).toContain('严禁使用原始 Emoji');
    expect(newModulePrompt).not.toContain('近期对话摘录');

    const todosPrompt = buildExternalAgentHandoffPrompt({
      preset: 'manage-todos',
      targetClientName: 'Antigravity',
      draftText: '把报销提到第一项'
    });
    expect(todosPrompt.startsWith('### 管理待办\n\n具体需求：把报销提到第一项')).toBe(true);
    expect(todosPrompt).toContain('workbench_get_context({ includeCards: true })');
    expect(todosPrompt).toContain('workbench_upsert_data');

    const kbPrompt = buildExternalAgentHandoffPrompt({
      preset: 'kb-briefing',
      targetClientName: 'Cursor',
      draftText: 'Q2 客户反馈'
    });
    expect(kbPrompt.startsWith('### 知识库简报\n\n聚焦主题：Q2 客户反馈')).toBe(true);
    expect(kbPrompt).toContain('kb_search');
    expect(kbPrompt).toContain('chunkRange');
    expect(kbPrompt).toContain('[doc:<docId>]');
  });
});

describe('JarvisChatDrawer — local Agent handoff', () => {
  it('chooses an available Agent, previews Markdown, preserves edits, loads MCP setup on demand and restores focus on close', async () => {
    const clipboardSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardSpy }
    });

    const linkCalls: Array<{ agentId: string; dryRun?: boolean }> = [];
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
            makeAgent('workbuddy', {
              name: 'WorkBuddy',
              kind: 'gui',
              resolvedPath: '/Applications/WorkBuddy.app'
            }),
            makeAgent('antigravity', {
              name: 'Antigravity',
              kind: 'hybrid',
              canAutoLinkMcp: true,
              mcpLinked: agyLinked,
              mcpLinkStatus: agyLinked ? 'linked' : 'not-linked',
              mcpConfigPath: '/Users/demo/.gemini/config/mcp_config.json',
              resolvedPath: '/Applications/Antigravity.app'
            })
          ]
        });
      }
      if (url.startsWith('/api/mcp-configs')) {
        const client = new URL(url, 'http://localhost').searchParams.get('client');
        return jsonResponse({
          ok: true,
          repoRoot: '/repo',
          entrypoint: '/repo/dist/server/core/mcp-server/index.js',
          spaceDir: '/repo/my-space',
          buildCommand: 'npm run build',
          buildNote: 'build first',
          client,
          clients: [
            {
              id: client,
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
        const body = JSON.parse(String(init.body ?? '{}')) as { agentId: string; dryRun?: boolean };
        linkCalls.push(body);
        if (body.dryRun) {
          return jsonResponse({ agentId: body.agentId, format: 'json', configSnippet: 'mock Gemini config' });
        }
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
    const onClose = vi.fn();
    render(
      <JarvisChatDrawer
        open
        nickname="小徐"
        packs={SAMPLE_PACKS}
        kbDocCount={12}
        onClose={onClose}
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

    await screen.findByText('桌面端模式');
    const trigger = screen.getByRole('button', { name: '发给本地 Agent' });
    fireEvent.click(trigger);
    const sheet = await screen.findByRole('dialog', { name: '发给本地 Agent' });
    const ui = within(sheet);
    const preview = () => ui.getByLabelText('接力提示词预览');
    const button = (name: string) => ui.getByRole('button', { name });
    const receiver = ui.getByLabelText('选择本地 Agent') as HTMLSelectElement;

    expect(receiver.value).toBe('antigravity');
    expect(receiver.options).toHaveLength(9);
    expect(button('Antigravity').getAttribute('aria-pressed')).toBe('true');
    expect(preview().querySelector('h3')?.textContent).toBe('当前任务');
    expect(preview().textContent).toContain('Antigravity');
    expect(preview().textContent).toContain('[doc:doc-secret-free-1]');
    expect(preview().textContent).not.toContain('NEVER_DUMP_THIS_RAW_SNIPPET_INTO_HANDOFF');
    expect(preview().textContent).toContain('my-space/.vault/');

    fireEvent.click(button('WorkBuddy'));
    expect(receiver.value).toBe('workbuddy');
    expect(preview().textContent).toContain('WorkBuddy');
    expect(sheet.querySelector('.j-handoff-foot')?.textContent).toContain('复制后粘贴到 WorkBuddy 发送');
    expect(button('未接入 MCP').getAttribute('aria-expanded')).toBe('false');
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/mcp-configs'))).toBe(false);
    expect(linkCalls).toEqual([]);

    fireEvent.click(button('编辑'));
    const editor = ui.getByLabelText('编辑接力提示词');
    expect(document.activeElement).toBe(editor);
    fireEvent.change(editor, { target: { value: '**我的任务**' } });
    fireEvent.click(button('完成'));
    expect(preview().querySelector('strong')?.textContent).toBe('我的任务');
    fireEvent.click(button('复制提示词'));
    await ui.findByRole('button', { name: '已复制' });
    expect(clipboardSpy).toHaveBeenLastCalledWith('**我的任务**');
    expect(sheet.querySelector('.j-handoff-foot')?.textContent).toContain('已复制，请粘贴到 WorkBuddy 发送');

    fireEvent.click(button('新建模块'));
    expect(preview().textContent).toContain('workbench_create_custom_pack');
    expect(preview().textContent).toContain('iconSystem');
    fireEvent.click(button('复制提示词'));
    await waitFor(() => {
      expect(clipboardSpy).toHaveBeenLastCalledWith(expect.stringContaining('workbench_create_custom_pack'));
    });
    fireEvent.click(button('继续对话'));
    expect(preview().textContent).toBe('我的任务');
    fireEvent.click(button('还原'));
    expect(preview().textContent).toContain('WorkBuddy');
    expect(ui.queryByRole('button', { name: '还原' })).toBeNull();

    fireEvent.click(button('未接入 MCP'));
    fireEvent.click(await ui.findByRole('button', { name: '复制 JSON 配置' }));
    await waitFor(() => {
      expect(clipboardSpy).toHaveBeenLastCalledWith(expect.stringContaining('czero-workbench'));
    });
    expect(ui.getByText(/导入 JSON/)).toBeTruthy();

    fireEvent.change(receiver, { target: { value: 'gemini' } });
    expect(preview().textContent).toContain('Gemini CLI');
    expect(ui.queryByText(/导入 JSON/)).toBeNull();
    expect(linkCalls).toEqual([]);
    fireEvent.click(button('未检测到应用'));
    await ui.findByText('mock Gemini config');
    expect(linkCalls).toEqual([{ agentId: 'gemini', dryRun: true }]);

    fireEvent.change(receiver, { target: { value: 'antigravity' } });
    expect(ui.queryByText('mock Gemini config')).toBeNull();
    fireEvent.click(button('未接入 MCP'));
    fireEvent.click(button('一键接入 MCP'));
    await ui.findByRole('button', { name: '已接入 MCP' });
    expect(linkCalls).toEqual([{ agentId: 'gemini', dryRun: true }, { agentId: 'antigravity' }]);
    expect(onMutated).toHaveBeenCalledOnce();

    // Dragging selection from inside panel onto backdrop must not dismiss the modal
    fireEvent.pointerDown(preview());
    fireEvent.click(sheet);
    expect(screen.getByRole('dialog', { name: '发给本地 Agent' })).toBeTruthy();

    // Escape closes handoff only and restores focus to trigger
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '发给本地 Agent' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onClose).not.toHaveBeenCalled();

    // Backdrop click closes handoff only and restores focus
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('dialog', { name: '发给本地 Agent' }));
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    expect(onClose).not.toHaveBeenCalled();

    // Close button (X) closes handoff only and restores focus
    fireEvent.click(trigger);
    const reopened = await screen.findByRole('dialog', { name: '发给本地 Agent' });
    fireEvent.click(within(reopened).getByRole('button', { name: '关闭本地 Agent 弹窗' }));
    expect(screen.queryByRole('dialog', { name: '发给本地 Agent' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('prefers the active MCP-linked chat adapter, supports Codex TOML & Claude CLI commands, and handles needs-update & clipboard failure', async () => {
    let clipboardFail = false;
    const clipboardSpy = vi.fn(async () => {
      if (clipboardFail) throw new Error('denied');
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardSpy }
    });

    let codexStatus: 'needs-update' | 'linked' = 'needs-update';

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/chat/clis')) {
        return jsonResponse({
          ok: true,
          checkedAt: '2026-12-31T00:00:00Z',
          platform: 'darwin',
          availableCount: 2,
          recommendedAdapter: 'claude' as CliAdapterId,
          clis: [
            { id: 'codex', name: 'OpenAI Codex CLI', binary: 'codex', available: true, resolvedPath: '/usr/local/bin/codex', version: '1.0', supportsMcpAutoWire: true, supportsSessionResume: true, installHint: '' },
            { id: 'claude', name: 'Claude Code', binary: 'claude', available: true, resolvedPath: '/usr/local/bin/claude', version: '1.0', supportsMcpAutoWire: true, supportsSessionResume: true, installHint: '' }
          ],
          fallbackAdvice: { title: '', summary: '', steps: [], supportedGuiClients: [], mcpConfigCommand: '' }
        });
      }
      if (url.startsWith('/api/chat/sessions')) {
        return jsonResponse({ ok: true, sessions: [] });
      }
      if (url.startsWith('/api/agents/status')) {
        return jsonResponse({
          ok: true,
          checkedAt: '2026-12-31T00:00:00Z',
          platform: 'darwin',
          availableCount: 3,
          directChatAvailableCount: 2,
          linkedCount: 2,
          recommendedAdapter: 'claude',
          recommendedAgent: 'claude',
          agentPreferences: { defaultAdapter: 'claude', defaultModels: {}, linkedAgents: ['claude', 'codex'] },
          clis: [],
          fallbackAdvice: { title: '', summary: '', steps: [], supportedGuiClients: [], mcpConfigCommand: '' },
          agents: [
            makeAgent('codex', {
              name: 'Codex',
              mcpLinked: true,
              mcpLinkStatus: codexStatus,
              mcpConfigPath: '/Users/demo/.codex/config.toml'
            }),
            makeAgent('claude', {
              name: 'Claude Code',
              mcpLinked: true,
              mcpLinkStatus: 'linked',
              mcpConfigPath: '/Users/demo/.claude.json'
            }),
            makeAgent('workbuddy', {
              name: 'WorkBuddy',
              kind: 'gui',
              mcpLinked: false,
              mcpLinkStatus: 'manual-only'
            })
          ]
        });
      }
      if (url.startsWith('/api/mcp-configs')) {
        const client = new URL(url, 'http://localhost').searchParams.get('client');
        if (client === 'codex') {
          return jsonResponse({
            ok: true,
            repoRoot: '/repo',
            entrypoint: '/repo/dist/server/core/mcp-server/index.js',
            spaceDir: '/repo/my-space',
            buildCommand: 'npm run build',
            buildNote: '',
            client,
            clients: [
              {
                id: 'codex',
                displayName: 'Codex CLI',
                targetPath: '~/.codex/config.toml',
                format: 'toml',
                copyContent: '[mcp_servers.czero_workbench]\ncommand = "node"',
                setupHint: '将以上 TOML 片段追加粘贴到 ~/.codex/config.toml 末尾并重启 Codex 即可。'
              }
            ]
          });
        }
        return jsonResponse({
          ok: true,
          repoRoot: '/repo',
          entrypoint: '/repo/dist/server/core/mcp-server/index.js',
          spaceDir: '/repo/my-space',
          buildCommand: 'npm run build',
          buildNote: '',
          client,
          clients: [
            {
              id: 'claude',
              displayName: 'Claude Code',
              targetPath: '.mcp.json',
              format: 'json',
              copyContent: '{"mcpServers":{"czero-workbench":{"command":"node"}}}',
              cliCommand: 'claude mcp add --scope user czero-workbench -- node /repo/dist/server/core/mcp-server/index.js',
              setupHint: '可直接运行一键 CLI 命令全局注册，或将 JSON 写入项目根目录 .mcp.json。'
            }
          ]
        });
      }
      if (url === '/api/agents/link' && init?.method === 'POST') {
        codexStatus = 'linked';
        return jsonResponse({
          ok: true,
          agentId: 'codex',
          mode: 'auto',
          linked: true,
          alreadyLinked: false,
          changed: true,
          configPath: '/Users/demo/.codex/config.toml',
          backupPath: null,
          instructions: [],
          message: '已更新 Codex CLI MCP 配置。'
        });
      }
      return jsonResponse({ ok: true });
    });

    vi.stubGlobal('fetch', fetchMock);

    render(
      <JarvisChatDrawer
        open
        preferredAdapterId="claude"
        nickname="小徐"
        packs={SAMPLE_PACKS}
        kbDocCount={5}
        onClose={vi.fn()}
        attachedSnippets={[]}
        onRemoveSnippet={vi.fn()}
        onClearSnippets={vi.fn()}
        onOpenKbDoc={vi.fn()}
        onGoToMcpHub={vi.fn()}
      />
    );

    await screen.findByText('本机就绪');
    fireEvent.click(screen.getByRole('button', { name: '发给本地 Agent' }));
    const sheet = await screen.findByRole('dialog', { name: '发给本地 Agent' });
    const ui = within(sheet);
    const receiver = ui.getByLabelText('选择本地 Agent') as HTMLSelectElement;

    // Defaults to current active MCP-linked chat engine (Claude Code), not Codex or WorkBuddy
    expect(receiver.value).toBe('claude');
    expect(ui.getByRole('button', { name: 'Claude Code' }).getAttribute('aria-pressed')).toBe('true');
    expect(ui.getByRole('button', { name: '已接入 MCP' }).getAttribute('data-linked')).toBe('true');

    // Expand Claude MCP config -> shows both CLI command and JSON copy actions
    fireEvent.click(ui.getByRole('button', { name: '已接入 MCP' }));
    const copyCliBtn = await ui.findByRole('button', { name: '复制 CLI 命令' });
    expect(ui.getByRole('button', { name: '复制 JSON 配置' })).toBeTruthy();
    fireEvent.click(copyCliBtn);
    await waitFor(() => {
      expect(clipboardSpy).toHaveBeenLastCalledWith(
        'claude mcp add --scope user czero-workbench -- node /repo/dist/server/core/mcp-server/index.js'
      );
    });
    expect(ui.getByText('已复制 CLI 命令')).toBeTruthy();
    expect(ui.getByText('CLI 命令')).toBeTruthy();
    expect(ui.getByText('JSON 配置')).toBeTruthy();

    // Switch to Codex with mcpLinked:true & mcpLinkStatus:'needs-update' -> must show 更新 MCP 配置 + TOML + 一键更新 MCP
    fireEvent.click(ui.getByRole('button', { name: 'Codex' }));
    const needsUpdateBtn = ui.getByRole('button', { name: '更新 MCP 配置' });
    expect(needsUpdateBtn.getAttribute('data-linked')).toBe('false');
    fireEvent.click(needsUpdateBtn);
    expect(await ui.findByRole('button', { name: '复制 TOML 配置' })).toBeTruthy();
    expect(ui.getByText('~/.codex/config.toml')).toBeTruthy();
    expect(ui.getByText(/\[mcp_servers\.czero_workbench\]/)).toBeTruthy();
    fireEvent.click(ui.getByRole('button', { name: '一键更新 MCP' }));
    await ui.findByRole('button', { name: '已接入 MCP' });

    // Clipboard failure gracefully falls back to editing textarea with clear status message
    clipboardFail = true;
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: vi.fn(() => false)
    });
    fireEvent.click(ui.getByRole('button', { name: '复制提示词' }));
    expect(await ui.findByText('复制失败，请手动复制选中的提示词。')).toBeTruthy();
    expect(ui.getByLabelText('编辑接力提示词')).toBeTruthy();
  });

  it('falls back to another MCP-ready Agent when the active chat adapter needs MCP update', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/chat/clis')) {
        return jsonResponse({
          ok: true,
          checkedAt: '2026-12-31T00:00:00Z',
          platform: 'darwin',
          availableCount: 2,
          recommendedAdapter: 'codex',
          clis: [
            { id: 'codex', name: 'OpenAI Codex CLI', binary: 'codex', available: true, resolvedPath: '/usr/local/bin/codex', version: '1.0', supportsMcpAutoWire: true, supportsSessionResume: true, installHint: '' },
            { id: 'claude', name: 'Claude Code', binary: 'claude', available: true, resolvedPath: '/usr/local/bin/claude', version: '1.0', supportsMcpAutoWire: true, supportsSessionResume: true, installHint: '' }
          ],
          fallbackAdvice: { title: '', summary: '', steps: [], supportedGuiClients: [], mcpConfigCommand: '' }
        });
      }
      if (url.startsWith('/api/chat/sessions')) {
        return jsonResponse({ ok: true, sessions: [] });
      }
      if (url.startsWith('/api/agents/status')) {
        return jsonResponse({
          ok: true,
          checkedAt: '2026-12-31T00:00:00Z',
          platform: 'darwin',
          availableCount: 2,
          directChatAvailableCount: 2,
          linkedCount: 2,
          recommendedAdapter: 'codex',
          recommendedAgent: 'claude',
          agentPreferences: { defaultAdapter: 'codex', defaultModels: {}, linkedAgents: ['codex', 'claude'] },
          clis: [],
          fallbackAdvice: { title: '', summary: '', steps: [], supportedGuiClients: [], mcpConfigCommand: '' },
          agents: [
            makeAgent('codex', { name: 'Codex', mcpLinked: true, mcpLinkStatus: 'needs-update' }),
            makeAgent('claude', { name: 'Claude Code', mcpLinked: true, mcpLinkStatus: 'linked' })
          ]
        });
      }
      return jsonResponse({ ok: true });
    });

    vi.stubGlobal('fetch', fetchMock);

    render(
      <JarvisChatDrawer
        open
        preferredAdapterId="codex"
        packs={SAMPLE_PACKS}
        kbDocCount={0}
        onClose={vi.fn()}
        attachedSnippets={[]}
        onRemoveSnippet={vi.fn()}
        onClearSnippets={vi.fn()}
        onOpenKbDoc={vi.fn()}
        onGoToMcpHub={vi.fn()}
      />
    );

    await screen.findByText('本机就绪');
    fireEvent.click(screen.getByRole('button', { name: '发给本地 Agent' }));
    const sheet = await screen.findByRole('dialog', { name: '发给本地 Agent' });
    const receiver = within(sheet).getByLabelText('选择本地 Agent') as HTMLSelectElement;
    expect(receiver.value).toBe('claude');
  });
});
