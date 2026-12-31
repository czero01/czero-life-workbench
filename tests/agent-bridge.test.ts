import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CZERO_WORKBENCH_MCP_TOOLS,
  adapterNeedsTempMcpConfig,
  appendChatMessages,
  buildCliInvocation,
  buildEffectivePrompt,
  createChatSession,
  createStreamParseState,
  deleteChatSession,
  detectLocalClis,
  getChatSession,
  linkAgentMcp,
  listChatSessions,
  mapAntigravityEffort,
  parseCliStdoutLine,
  readProfileAgentPreferences,
  resolveEffectiveModel,
  resolveSavedDefaultModel,
  resolveSavedThinkingDepth,
  runCliChatTurn,
  tokenizeCommandTemplate,
  type AgentStreamEvent
} from '../core/agent-bridge/index.js';
import {
  MarkdownNotePayloadSchema,
  PackManifestSchema,
  PluginManifestSchema,
  ProfileSchema,
  SecurityError,
  ThemeManifestSchema,
  parseMarkdownNoteFile,
  resolveRepoRoot,
  validateMoldPayload
} from '../core/schema/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeExecutableScript(
  dir: string,
  name: string,
  nodeScriptBody: string
): Promise<string> {
  const scriptPath = path.join(dir, name);
  const content = `#!${process.execPath}\n${nodeScriptBody}\n`;
  await fs.writeFile(scriptPath, content, { encoding: 'utf-8', mode: 0o755 });
  return scriptPath;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('core/agent-bridge command tokenization & prompt builder', () => {
  it('safely tokenizes custom command templates without shell splitting or injection', () => {
    const dangerousPrompt = '查询合同; rm -rf /; $(whoami) `id` "quoted"';
    const tokens = tokenizeCommandTemplate(
      'my-cli run --mcp "{{mcpConfigPath}}" --prompt={{prompt}} --tag "daily brief"',
      {
        prompt: dangerousPrompt,
        mcpConfigPath: '/tmp/my dir/mcp.json'
      }
    );

    expect(tokens).toEqual([
      'my-cli',
      'run',
      '--mcp',
      '/tmp/my dir/mcp.json',
      `--prompt=${dangerousPrompt}`,
      '--tag',
      'daily brief'
    ]);
  });

  it('rejects empty or unterminated custom command templates', () => {
    expect(() => tokenizeCommandTemplate('', {})).toThrow();
    expect(() => tokenizeCommandTemplate('cli --prompt "unterminated', {})).toThrow();
  });

  it('injects attached KB snippets cleanly into effective prompt', () => {
    const prompt = buildEffectivePrompt({
      prompt: '帮我对比两版报价差异',
      attachedContext: [
        {
          docId: 'doc-email-42',
          title: '王总 Q4 合作报价单',
          snippet: '标准版报价 4.8 万元，交付周期 3 周。',
          sourceLabel: '网易 163 邮箱',
          connectorId: 'email-imap',
          occurredAt: '2026-12-26'
        }
      ]
    });

    expect(prompt).toContain('doc-email-42');
    expect(prompt).toContain('王总 Q4 合作报价单');
    expect(prompt).toContain('网易 163 邮箱');
    expect(prompt).toContain('标准版报价 4.8 万元');
    expect(prompt).toContain('帮我对比两版报价差异');
    expect(prompt).toContain('my-space/.vault/');
    expect(prompt).toContain('my-space/.secrets/');
  });

  it('builds verified real CLI flags for codex, antigravity, claude, opencode, gemini, and thinkingDepth', () => {
    const repoRoot = '/repo/czero';
    const spaceDir = '/repo/czero/my-space';
    const mcpEntry = '/repo/czero/dist/server/core/mcp-server/index.js';

    const codexNew = buildCliInvocation({
      adapterId: 'codex',
      binaryPath: '/usr/local/bin/codex',
      effectivePrompt: 'hello',
      repoRoot,
      spaceDir,
      mcpEntrypoint: mcpEntry,
      thinkingDepth: 'high',
      baseEnv: {}
    });
    expect(codexNew.args.slice(0, 4)).toEqual([
      'exec',
      '--json',
      '--skip-git-repo-check',
      '-C'
    ]);
    expect(codexNew.args).toContain('mcp_servers.czero_workbench.command="node"');
    for (const toolName of CZERO_WORKBENCH_MCP_TOOLS) {
      expect(codexNew.args).toContain(
        `mcp_servers.czero_workbench.tools.${toolName}.approval_mode="approve"`
      );
    }
    expect(codexNew.args).toContain('--effort');
    expect(codexNew.args[codexNew.args.indexOf('--effort') + 1]).toBe('high');
    expect(codexNew.env.CZERO_THINKING_DEPTH).toBe('high');
    expect(codexNew.args.at(-1)).toBe('-');
    expect(codexNew.stdinText).toBe('hello');

    const codexAuto = buildCliInvocation({
      adapterId: 'codex',
      binaryPath: '/usr/local/bin/codex',
      effectivePrompt: 'hello',
      repoRoot,
      spaceDir,
      mcpEntrypoint: mcpEntry,
      thinkingDepth: 'auto',
      baseEnv: {}
    });
    expect(codexAuto.args).not.toContain('--effort');
    expect(codexAuto.env.CZERO_THINKING_DEPTH).toBeUndefined();

    const codexResume = buildCliInvocation({
      adapterId: 'codex',
      binaryPath: '/usr/local/bin/codex',
      effectivePrompt: 'follow up',
      repoRoot,
      spaceDir,
      mcpEntrypoint: mcpEntry,
      externalSessionId: 'thread-abc',
      thinkingDepth: 'xhigh',
      baseEnv: {}
    });
    expect(codexResume.args.slice(0, 4)).toEqual([
      'exec',
      'resume',
      '--json',
      '--skip-git-repo-check'
    ]);
    expect(codexResume.args).toContain(
      'mcp_servers.czero_workbench.tools.kb_search.approval_mode="approve"'
    );
    expect(codexResume.args[codexResume.args.indexOf('--effort') + 1]).toBe('xhigh');
    expect(codexResume.args.slice(-2)).toEqual(['thread-abc', '-']);

    // Official Antigravity (`agy`) headless NDJSON invocation + scoped MCP permission + effort safeguards
    const agyRun = buildCliInvocation({
      adapterId: 'antigravity',
      binaryPath: '/usr/local/bin/agy',
      effectivePrompt: '帮我加一条待办',
      repoRoot,
      spaceDir,
      mcpEntrypoint: mcpEntry,
      externalSessionId: 'conv-42',
      model: 'gemini-4-neon-high',
      thinkingDepth: 'xhigh',
      baseEnv: {}
    });
    expect(agyRun.args).toContain('--input-format');
    expect(agyRun.args).toContain('--output-format');
    expect(agyRun.args).toContain('--disable-slash-commands');
    expect(agyRun.args).not.toContain('--dangerously-skip-permissions');
    const settingsIdx = agyRun.args.indexOf('--settings');
    expect(JSON.parse(agyRun.args[settingsIdx + 1])).toEqual({
      permissions: { allow: ['mcp(czero-workbench/*)'] }
    });
    expect(agyRun.args[agyRun.args.indexOf('--conversation') + 1]).toBe('conv-42');
    expect(agyRun.args[agyRun.args.indexOf('--model') + 1]).toBe('gemini-4-neon-high');
    expect(agyRun.args[agyRun.args.indexOf('--effort') + 1]).toBe('xhigh');
    expect(JSON.parse(agyRun.stdinText!.trim())).toEqual({
      event: 'user',
      message: { content: '帮我加一条待办' }
    });

    // Antigravity effort safeguards: omit on Orchestrator; clamp xhigh -> high on Claude/Carbon
    expect(mapAntigravityEffort('high', 'gemini-pro-orchestrator-neon')).toBeUndefined();
    expect(mapAntigravityEffort('xhigh', 'claude-opus-5-5-high')).toBe('high');
    expect(mapAntigravityEffort('xhigh', 'gemini-4-carbon-high')).toBe('high');
    expect(mapAntigravityEffort('xhigh', 'gemini-4-neon-high')).toBe('xhigh');

    const opencodeRun = buildCliInvocation({
      adapterId: 'opencode',
      binaryPath: '/Users/xu/.opencode/bin/opencode',
      effectivePrompt: 'check kb',
      repoRoot,
      spaceDir,
      mcpEntrypoint: mcpEntry,
      externalSessionId: 'ses-123',
      baseEnv: {}
    });
    expect(opencodeRun.args).toEqual([
      '--standalone',
      'run',
      '--format',
      'json',
      '--auto',
      '--session',
      'ses-123',
      '--',
      'check kb'
    ]);
    const opencodeOverlay = JSON.parse(opencodeRun.env.OPENCODE_CONFIG_CONTENT);
    expect(opencodeOverlay.mcp.servers['czero-workbench']).toEqual({
      type: 'local',
      command: ['node', mcpEntry],
      environment: {
        CZERO_SPACE_DIR: spaceDir
      },
      enabled: true
    });

    const claudeRun = buildCliInvocation({
      adapterId: 'claude',
      binaryPath: '/usr/local/bin/claude',
      effectivePrompt: 'summarize',
      repoRoot,
      spaceDir,
      mcpEntrypoint: mcpEntry,
      mcpConfigPath: '/tmp/mcp.json',
      thinkingDepth: 'xhigh',
      baseEnv: {}
    });
    const expectedClaudeAllowed = CZERO_WORKBENCH_MCP_TOOLS.map(
      (t) => `mcp__czero-workbench__${t}`
    ).join(',');
    expect(claudeRun.args).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--allowedTools',
      expectedClaudeAllowed,
      '--mcp-config',
      '/tmp/mcp.json'
    ]);
    expect(claudeRun.stdinText).toBe('summarize');
    expect(claudeRun.env.CLAUDE_CODE_EFFORT_LEVEL).toBe('max');

    // Gemini CLI uses --allowed-mcp-server-names and does not need a temp MCP JSON file
    expect(adapterNeedsTempMcpConfig('gemini')).toBe(false);
    expect(adapterNeedsTempMcpConfig('antigravity')).toBe(false);
    expect(adapterNeedsTempMcpConfig('claude')).toBe(true);
    const geminiRun = buildCliInvocation({
      adapterId: 'gemini',
      binaryPath: '/usr/local/bin/gemini',
      effectivePrompt: 'hi gemini',
      repoRoot,
      spaceDir,
      mcpEntrypoint: mcpEntry,
      model: 'gemini-2.5-pro',
      baseEnv: {}
    });
    expect(geminiRun.args).toEqual([
      '-p',
      'hi gemini',
      '--output-format',
      'stream-json',
      '--allowed-mcp-server-names',
      'czero-workbench',
      '-m',
      'gemini-2.5-pro'
    ]);

    // Verify new MCP tools are included in Codex auto-approval list
    expect(CZERO_WORKBENCH_MCP_TOOLS).toContain('connector_discover');
    expect(CZERO_WORKBENCH_MCP_TOOLS).toContain('connector_configure');

    // Verify defaultModel fallback and explicit model override in buildCliInvocation
    expect(resolveEffectiveModel('  ', 'gpt-5.4')).toBe('gpt-5.4');
    expect(resolveEffectiveModel('o4-mini', 'gpt-5.4')).toBe('o4-mini');

    const codexWithDefault = buildCliInvocation({
      adapterId: 'codex',
      binaryPath: '/usr/local/bin/codex',
      effectivePrompt: 'hello',
      repoRoot,
      spaceDir,
      mcpEntrypoint: mcpEntry,
      defaultModel: 'gpt-5.4',
      baseEnv: {}
    });
    expect(codexWithDefault.args).toContain('-m');
    expect(codexWithDefault.args[codexWithDefault.args.indexOf('-m') + 1]).toBe('gpt-5.4');

    const codexWithOverride = buildCliInvocation({
      adapterId: 'codex',
      binaryPath: '/usr/local/bin/codex',
      effectivePrompt: 'hello',
      repoRoot,
      spaceDir,
      mcpEntrypoint: mcpEntry,
      model: 'o4-mini',
      defaultModel: 'gpt-5.4',
      baseEnv: {}
    });
    expect(codexWithOverride.args[codexWithOverride.args.indexOf('-m') + 1]).toBe('o4-mini');

    const customWithModel = buildCliInvocation({
      adapterId: 'custom',
      binaryPath: '',
      effectivePrompt: 'hi',
      repoRoot,
      spaceDir,
      mcpEntrypoint: mcpEntry,
      defaultModel: 'my-model-v1',
      thinkingDepth: 'medium',
      customCommandTemplate:
        'my-cli --model {{model}} --effort {{thinkingDepth}} --prompt {{prompt}}',
      baseEnv: {}
    });
    expect(customWithModel.args).toEqual([
      '--model',
      'my-model-v1',
      '--effort',
      'medium',
      '--prompt',
      'hi'
    ]);
    expect(customWithModel.env.CZERO_THINKING_DEPTH).toBe('medium');
  });
});

describe('core/agent-bridge streaming JSON parsers', () => {
  it('parses Codex JSONL stream including MCP tool calls, KB citations, and deduplicated text', () => {
    const state = createStreamParseState();
    const lines = [
      JSON.stringify({ type: 'thread.started', thread_id: 'th-99' }),
      JSON.stringify({ type: 'turn.started' }),
      JSON.stringify({
        type: 'item.started',
        item: {
          id: 'call-1',
          type: 'mcp_tool_call',
          server: 'czero_workbench',
          tool: 'kb_search',
          arguments: { query: '报价' }
        }
      }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'call-1',
          type: 'mcp_tool_call',
          server: 'czero_workbench',
          tool: 'kb_search',
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  hits: [
                    {
                      docId: 'email-163-001',
                      title: '项目二期报价确认',
                      connectorId: 'email-imap',
                      snippet: '总价 12.5 万元'
                    }
                  ]
                })
              }
            ]
          }
        }
      }),
      JSON.stringify({ type: 'agent_message_delta', delta: '根据邮件记录，' }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'msg-1',
          type: 'agent_message',
          text: '根据邮件记录，总价为 12.5 万元 [doc:email-163-001]。'
        }
      })
    ];

    const emitted: AgentStreamEvent[] = [];
    for (const line of lines) {
      emitted.push(...parseCliStdoutLine(line, 'codex', state));
    }

    expect(state.externalSessionId).toBe('th-99');
    expect(emitted.some((e) => e.type === 'tool_call' && e.toolName === 'kb_search')).toBe(
      true
    );
    expect(
      emitted.some(
        (e) => e.type === 'tool_result' && e.summary?.includes('检索命中 1 条')
      )
    ).toBe(true);
    const citations = emitted.filter((e) => e.type === 'citation');
    expect(citations).toHaveLength(1);
    expect(citations[0].type === 'citation' && citations[0].citation.docId).toBe(
      'email-163-001'
    );
    expect(state.streamedTextBuffer).toBe(
      '根据邮件记录，总价为 12.5 万元 [doc:email-163-001]。'
    );
  });

  it('parses Claude and OpenCode JSONL events cleanly', () => {
    const claudeState = createStreamParseState();
    const claudeEvents = [
      ...parseCliStdoutLine(
        JSON.stringify({ type: 'system', session_id: 'cl-1' }),
        'claude',
        claudeState
      ),
      ...parseCliStdoutLine(
        JSON.stringify({
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: '已查询到' }
          }
        }),
        'claude',
        claudeState
      ),
      ...parseCliStdoutLine(
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', id: 'tu-1', name: 'kb_get_doc', input: { docId: 'd-9' } }
            ]
          }
        }),
        'claude',
        claudeState
      ),
      ...parseCliStdoutLine(
        JSON.stringify({
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'tu-1',
                content: JSON.stringify({
                  document: {
                    id: 'd-9',
                    connectorId: 'local-docs',
                    title: '周会纪要'
                  }
                })
              }
            ]
          }
        }),
        'claude',
        claudeState
      )
    ];

    expect(claudeState.externalSessionId).toBe('cl-1');
    expect(claudeEvents.some((e) => e.type === 'text_delta' && e.text === '已查询到')).toBe(
      true
    );
    expect(
      claudeEvents.some((e) => e.type === 'citation' && e.citation.docId === 'd-9')
    ).toBe(true);

    // Claude multi-block MCP content (leading plain text + JSON retrieval payload) on kb_search
    const claudeSearchEvents = [
      ...parseCliStdoutLine(
        JSON.stringify({
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tu-kb-1',
                name: 'mcp__czero-workbench__kb_search',
                input: { query: '看牙医' }
              }
            ]
          }
        }),
        'claude',
        claudeState
      ),
      ...parseCliStdoutLine(
        JSON.stringify({
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'tu-kb-1',
                content: [
                  { type: 'text', text: '检索完成' },
                  {
                    type: 'text',
                    text: JSON.stringify({
                      mode: 'lexical',
                      semanticActive: false,
                      semanticReason: 'no-match',
                      semanticModelId: 'embeddinggemma-300m:q4:512',
                      semanticCoverage: { embeddedChunks: 50, totalChunks: 100 },
                      hits: []
                    })
                  }
                ]
              }
            ]
          }
        }),
        'claude',
        claudeState
      )
    ];
    expect(claudeSearchEvents.find((e) => e.type === 'tool_result')).toMatchObject({
      toolName: 'kb_search',
      retrieval: {
        mode: 'lexical',
        semanticActive: false,
        semanticReason: 'no-match',
        semanticModelId: 'embeddinggemma-300m:q4:512',
        semanticCoverage: { embeddedChunks: 50, totalChunks: 100 }
      }
    });

    // Antigravity step_update tool_result with structuredContent
    const agyState = createStreamParseState();
    const agyEvents = parseCliStdoutLine(
      JSON.stringify({
        event: 'step_update',
        step_update: {
          step_type: 'tool',
          step_index: 2,
          state: 'DONE',
          tool_info: {
            name: 'mcp_czero-workbench_kb_search',
            output: {
              structuredContent: {
                mode: 'hybrid',
                semanticActive: true,
                semanticModelId: 'bge-small-zh:q8:512',
                hits: []
              }
            }
          }
        }
      }),
      'antigravity',
      agyState
    );
    expect(agyEvents.find((e) => e.type === 'tool_result')).toMatchObject({
      toolName: 'kb_search',
      retrieval: {
        mode: 'hybrid',
        semanticActive: true,
        semanticModelId: 'bge-small-zh:q8:512'
      }
    });

    const ocState = createStreamParseState();
    const ocEvents = [
      ...parseCliStdoutLine(
        JSON.stringify({ type: 'step_start', sessionID: 'oc-77' }),
        'opencode',
        ocState
      ),
      ...parseCliStdoutLine(
        JSON.stringify({
          type: 'tool_use',
          part: {
            callID: 'c1',
            tool: 'kb_search',
            state: {
              status: 'completed',
              input: { query: 'AI' },
              output: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    hits: [{ docId: 'radar-1', title: '行业快讯', connectorId: 'industry-radar' }]
                  })
                }
              ]
            }
          }
        }),
        'opencode',
        ocState
      ),
      ...parseCliStdoutLine(
        JSON.stringify({ type: 'text', part: { text: '找到 1 篇行业快讯。' } }),
        'opencode',
        ocState
      )
    ];
    expect(ocState.externalSessionId).toBe('oc-77');
    expect(
      ocEvents.some(
        (e) => e.type === 'tool_result' && e.summary?.includes('检索命中 1 条')
      )
    ).toBe(true);
    expect(ocEvents.some((e) => e.type === 'citation' && e.citation.docId === 'radar-1')).toBe(
      true
    );
    expect(ocState.streamedTextBuffer).toBe('找到 1 篇行业快讯。');
  });

  it('parses Antigravity (`agy`) official stream-json NDJSON events and normalizes lazy & eager MCP tools', () => {
    const agyState = createStreamParseState();
    const agyLines = [
      JSON.stringify({
        event: 'init',
        conversation_id: 'agy-conv-88',
        init: { cwd: '/repo', permission_mode: 'request-review', tools: ['call_mcp_tool'] }
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'agy-conv-88',
          step_index: 1,
          state: 'ACTIVE',
          step_type: 'tool',
          tool_name: 'call_mcp_tool',
          tool_info: {
            name: 'call_mcp_tool',
            parameters: {
              ServerName: 'czero-workbench',
              ToolName: 'kb_search',
              Arguments: { query: '咖啡' }
            }
          }
        }
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'agy-conv-88',
          step_index: 1,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'call_mcp_tool',
          tool_info: {
            name: 'call_mcp_tool',
            parameters: {
              ServerName: 'czero-workbench',
              ToolName: 'kb_search',
              Arguments: { query: '咖啡' }
            },
            output: JSON.stringify({
              hits: [{ docId: 'note-coffee-1', title: '手冲配方', connectorId: 'local-docs' }]
            })
          }
        }
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'agy-conv-88',
          step_index: 2,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'mcp_czero-workbench_workbench_upsert_data',
          tool_info: {
            name: 'mcp_czero-workbench_workbench_upsert_data',
            parameters: { packId: 'core-focus', cardId: 'today-top3' },
            output: JSON.stringify({ ok: true })
          }
        }
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'agy-conv-88',
          step_index: 3,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: '已为你更新今日待办'
        }
      }),
      JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'agy-conv-88',
          step_index: 3,
          state: 'DONE',
          step_type: 'agent_response',
          text_delta: '并参考了手冲笔记。'
        }
      }),
      JSON.stringify({
        event: 'result',
        result: {
          conversation_id: 'agy-conv-88',
          status: 'SUCCESS',
          response: '已为你更新今日待办并参考了手冲笔记。'
        }
      })
    ];

    const emitted: AgentStreamEvent[] = [];
    for (const line of agyLines) {
      emitted.push(...parseCliStdoutLine(line, 'antigravity', agyState));
    }

    expect(agyState.externalSessionId).toBe('agy-conv-88');
    const toolCalls = emitted.filter((e) => e.type === 'tool_call');
    expect(toolCalls).toHaveLength(2);
    expect(toolCalls[0].type === 'tool_call' && toolCalls[0].toolName).toBe('kb_search');
    expect(toolCalls[0].type === 'tool_call' && toolCalls[0].server).toBe('czero-workbench');
    expect(toolCalls[1].type === 'tool_call' && toolCalls[1].toolName).toBe('workbench_upsert_data');
    expect(emitted.some((e) => e.type === 'citation' && e.citation.docId === 'note-coffee-1')).toBe(
      true
    );
    expect(agyState.streamedTextBuffer).toBe('已为你更新今日待办并参考了手冲笔记。');

    // Error result status emits structured error event
    const errState = createStreamParseState();
    const errEvts = parseCliStdoutLine(
      JSON.stringify({
        event: 'result',
        result: { status: 'ERROR', error: 'unknown model' }
      }),
      'antigravity',
      errState
    );
    expect(errEvts).toEqual([
      expect.objectContaining({ type: 'error', code: 'AGY_ERROR', message: 'unknown model' })
    ]);
  });
});

describe('core/agent-bridge subprocess runner, abort, and session persistence', () => {
  it('executes mock Codex CLI, streams events, attaches KB context, persists & resumes session', async () => {
    const tmp = await makeTempDir('czero-bridge-codex-');
    const spaceDir = path.join(tmp, 'space');
    const argsCaptureFile = path.join(tmp, 'captured-args.json');

    const mockCodex = await writeExecutableScript(
      tmp,
      'mock-codex.mjs',
      `
      import fs from 'node:fs';
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      const stdinText = Buffer.concat(chunks).toString('utf-8');
      fs.writeFileSync(${JSON.stringify(argsCaptureFile)}, JSON.stringify({
        argv: process.argv.slice(2),
        stdinText,
        spaceDir: process.env.CZERO_SPACE_DIR
      }));
      console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thread-live-01' }));
      console.log(JSON.stringify({ type: 'turn.started' }));
      console.log(JSON.stringify({
        type: 'item.started',
        item: { id: 'tc1', type: 'mcp_tool_call', server: 'czero_workbench', tool: 'kb_search', arguments: { query: '合同' } }
      }));
      console.log(JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'tc1',
          type: 'mcp_tool_call',
          server: 'czero_workbench',
          tool: 'kb_search',
          result: { structuredContent: {
            mode: 'hybrid', semanticActive: true, semanticModelId: 'bge-base-zh:q8:768',
            semanticCoverage: { embeddedChunks: 7, totalChunks: 12 },
            hits: [{ docId: 'doc-100', title: '合同草稿', connectorId: 'local-docs', snippet: '签约金额 8 万元' }] } }
        }
      }));
      console.log(JSON.stringify({ type: 'agent_message_delta', delta: '合同金额为 8 万元。' }));
      console.log(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: '合同金额为 8 万元。' } }));
      `
    );

    const events: AgentStreamEvent[] = [];
    const result = await runCliChatTurn({
      adapterId: 'codex',
      binaryPath: mockCodex,
      prompt: '查一下合同金额',
      spaceDir,
      repoRoot: resolveRepoRoot(),
      attachedContext: [
        {
          docId: 'doc-attached-1',
          title: '客户备注',
          snippet: '王总希望周五前敲定。',
          sourceLabel: '本地笔记'
        }
      ],
      onEvent: (evt) => events.push(evt)
    });

    expect(result.ok).toBe(true);
    expect(result.aborted).toBe(false);
    expect(result.externalSessionId).toBe('thread-live-01');
    expect(result.fullText).toBe('合同金额为 8 万元。');
    expect(result.citations.map((c) => c.docId)).toContain('doc-100');
    expect(result.toolCalls).toHaveLength(1);
    expect(events.some((e) => e.type === 'done')).toBe(true);

    const captured = JSON.parse(await fs.readFile(argsCaptureFile, 'utf-8'));
    expect(captured.spaceDir).toBe(spaceDir);
    expect(captured.stdinText).toContain('doc-attached-1');
    expect(captured.stdinText).toContain('查一下合同金额');
    expect(captured.stdinText).toContain('workbench_get_context');
    expect(captured.stdinText).toContain('my-space/.vault/');
    expect(captured.argv).toContain('--json');
    expect(captured.argv).toContain('--skip-git-repo-check');

    // Verify persisted session in chat-sessions.json
    const persisted = await getChatSession(spaceDir, result.sessionId);
    expect(persisted).not.toBeNull();
    expect(persisted?.externalSessionId).toBe('thread-live-01');
    expect(persisted?.messages).toHaveLength(2);
    expect(persisted?.messages[0].attachedContext?.[0].docId).toBe('doc-attached-1');
    expect(persisted?.messages[1].citations?.[0].docId).toBe('doc-100');
    const retrieval = {
      mode: 'hybrid', semanticActive: true, semanticModelId: 'bge-base-zh:q8:768',
      semanticCoverage: { embeddedChunks: 7, totalChunks: 12 }
    };
    expect(events.find((evt) => evt.type === 'tool_result')).toMatchObject({ retrieval });
    expect(persisted?.messages[1].toolTraces?.[0].retrieval).toEqual(retrieval);
    expect(persisted?.messages[1].toolTraces?.[0]).not.toHaveProperty('output');

    // Turn 2 on the same local sessionId should automatically invoke `codex exec resume`
    const turn2 = await runCliChatTurn({
      adapterId: 'codex',
      binaryPath: mockCodex,
      sessionId: result.sessionId,
      prompt: '继续追踪付款节点',
      spaceDir,
      repoRoot: resolveRepoRoot()
    });
    expect(turn2.ok).toBe(true);
    const captured2 = JSON.parse(await fs.readFile(argsCaptureFile, 'utf-8'));
    expect(captured2.argv.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(captured2.argv).toContain('thread-live-01');
  });

  it('wires temporary MCP JSON for Claude/Custom adapters and cleans it up afterwards', async () => {
    const tmp = await makeTempDir('czero-bridge-custom-');
    const spaceDir = path.join(tmp, 'space');
    const seenMcpPathFile = path.join(tmp, 'seen-mcp.json');

    const mockCustom = await writeExecutableScript(
      tmp,
      'mock-custom.mjs',
      `
      import fs from 'node:fs';
      const mcpIdx = process.argv.indexOf('--mcp');
      const promptIdx = process.argv.indexOf('--prompt');
      const mcpPath = process.argv[mcpIdx + 1];
      const prompt = process.argv[promptIdx + 1];
      const mcpJson = JSON.parse(fs.readFileSync(mcpPath, 'utf-8'));
      fs.writeFileSync(${JSON.stringify(seenMcpPathFile)}, JSON.stringify({ mcpPath, mcpJson, prompt }));
      console.log(JSON.stringify({ type: 'text_delta', text: '收到: ' + prompt }));
      `
    );

    const trickyPrompt = '测试 $(echo hacked); ls -la';
    const result = await runCliChatTurn({
      adapterId: 'custom',
      customCommandTemplate: `"${mockCustom}" --mcp {{mcpConfigPath}} --prompt {{prompt}}`,
      prompt: trickyPrompt,
      spaceDir,
      repoRoot: resolveRepoRoot()
    });

    expect(result.ok).toBe(true);
    expect(result.fullText).toContain(`收到:`);
    expect(result.fullText).toContain(trickyPrompt);
    expect(result.fullText).toContain('workbench_get_context');

    const seen = JSON.parse(await fs.readFile(seenMcpPathFile, 'utf-8'));
    expect(seen.prompt).toContain(trickyPrompt);
    expect(seen.prompt).toContain('my-space/.vault/');
    expect(seen.mcpJson.mcpServers['czero-workbench'].env.CZERO_SPACE_DIR).toBe(spaceDir);
    expect(seen.mcpJson.mcpServers['czero-workbench'].args[0]).toContain(
      path.join('dist', 'server', 'core', 'mcp-server', 'index.js')
    );

    // Temp MCP config file must be cleaned up automatically
    await expect(fs.access(seen.mcpPath)).rejects.toThrow();
  });

  it('aborts in-flight CLI subprocess cleanly via AbortController and handles timeout', async () => {
    const tmp = await makeTempDir('czero-bridge-abort-');
    const spaceDir = path.join(tmp, 'space');

    const slowCli = await writeExecutableScript(
      tmp,
      'slow-cli.mjs',
      `
      console.log(JSON.stringify({ type: 'text_delta', text: '开始处理...' }));
      setTimeout(() => {
        console.log(JSON.stringify({ type: 'text_delta', text: '不应该输出' }));
      }, 30000);
      `
    );

    const controller = new AbortController();
    const events: AgentStreamEvent[] = [];
    const runPromise = runCliChatTurn({
      adapterId: 'custom',
      customCommandTemplate: `"${slowCli}"`,
      prompt: '长任务测试',
      spaceDir,
      repoRoot: resolveRepoRoot(),
      signal: controller.signal,
      onEvent: (evt) => {
        events.push(evt);
        if (evt.type === 'text_delta') {
          controller.abort();
        }
      }
    });

    const abortedRes = await runPromise;
    expect(abortedRes.ok).toBe(false);
    expect(abortedRes.aborted).toBe(true);
    expect(abortedRes.error?.code).toBe('ABORTED');
    expect(events.some((e) => e.type === 'status' && e.phase === 'aborted')).toBe(true);

    // Timeout test
    const timeoutRes = await runCliChatTurn({
      adapterId: 'custom',
      customCommandTemplate: `"${slowCli}"`,
      prompt: '超时测试',
      spaceDir,
      repoRoot: resolveRepoRoot(),
      timeoutMs: 250,
      persistSession: false
    });
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.error?.code).toBe('TIMEOUT');
  });

  it('supports session-store CRUD and rejects unsafe session IDs', async () => {
    const spaceDir = await makeTempDir('czero-sessions-');
    const created = await createChatSession(spaceDir, {
      id: 'session-alpha',
      title: '初始会话',
      adapterId: 'opencode'
    });
    expect(created.id).toBe('session-alpha');

    const longSnippet = '摘'.repeat(900);
    await appendChatMessages(spaceDir, 'session-alpha', [
      {
        id: 'm1',
        role: 'user',
        content: '今天有哪些重要邮件？',
        createdAt: new Date().toISOString(),
        attachedContext: [
          {
            docId: 'doc-long-1',
            title: '长文档',
            snippet: longSnippet,
            sourceLabel: '本地笔记'
          }
        ]
      }
    ]);

    const list = await listChatSessions(spaceDir);
    expect(list).toHaveLength(1);
    expect(list[0].messages).toHaveLength(1);
    const savedSnippet = list[0].messages[0].attachedContext?.[0].snippet ?? '';
    expect(savedSnippet.length).toBeLessThanOrEqual(400);
    expect(savedSnippet.endsWith('…')).toBe(true);

    await expect(getChatSession(spaceDir, '../escape')).rejects.toThrow();

    expect(await deleteChatSession(spaceDir, 'session-alpha')).toBe(true);
    expect(await listChatSessions(spaceDir)).toEqual([]);
  });

  it('persists optional agentPreferences in ProfileSchema and falls back to saved default model in runCliChatTurn', async () => {
    const tmp = await makeTempDir('czero-bridge-default-model-');
    const spaceDir = path.join(tmp, 'space');
    await fs.mkdir(spaceDir, { recursive: true });
    const argsCaptureFile = path.join(tmp, 'model-args.json');

    // Backward-compatible across 1.0.0 / 1.1.0 / 2.0.0 profiles
    const legacyV1 = ProfileSchema.parse({
      schemaVersion: '1.0.0',
      nickname: 'LegacyUser'
    });
    expect(legacyV1.agentPreferences).toBeUndefined();

    const profileWithPrefs = ProfileSchema.parse({
      schemaVersion: '2.0.0',
      nickname: 'ModelUser',
      agentPreferences: {
        defaultAdapter: 'codex',
        defaultModels: {
          codex: 'gpt-5.4',
          claude: 'claude-sonnet-4-5'
        },
        defaultThinkingDepth: 'medium',
        thinkingDepthByAgent: {
          codex: 'high'
        },
        linkedAgents: ['codex', 'antigravity']
      }
    });
    await fs.writeFile(
      path.join(spaceDir, 'profile.json'),
      JSON.stringify(profileWithPrefs, null, 2),
      'utf-8'
    );

    const readPrefs = await readProfileAgentPreferences(spaceDir);
    expect(readPrefs?.defaultAdapter).toBe('codex');
    expect(await resolveSavedDefaultModel(spaceDir, 'codex')).toBe('gpt-5.4');
    expect(await resolveSavedDefaultModel(spaceDir, 'gemini')).toBeUndefined();
    expect(await resolveSavedThinkingDepth(spaceDir, 'codex')).toBe('high');
    expect(await resolveSavedThinkingDepth(spaceDir, 'claude')).toBe('medium');

    const mockCodex = await writeExecutableScript(
      tmp,
      'mock-codex-model.mjs',
      `
      import fs from 'node:fs';
      for await (const _ of process.stdin) { /* drain */ }
      fs.writeFileSync(${JSON.stringify(argsCaptureFile)}, JSON.stringify(process.argv.slice(2)));
      console.log(JSON.stringify({ type: 'text_delta', text: 'model ok' }));
      `
    );

    // 1. Omitting `model` & `thinkingDepth` falls back to saved preferences
    const fallbackTurn = await runCliChatTurn({
      adapterId: 'codex',
      binaryPath: mockCodex,
      prompt: '测试默认模型与思考深度',
      spaceDir,
      repoRoot: resolveRepoRoot(),
      persistSession: false
    });
    expect(fallbackTurn.ok).toBe(true);
    expect(fallbackTurn.model).toBe('gpt-5.4');
    expect(fallbackTurn.thinkingDepth).toBe('high');
    const capturedFallback = JSON.parse(
      await fs.readFile(argsCaptureFile, 'utf-8')
    ) as string[];
    expect(capturedFallback[capturedFallback.indexOf('-m') + 1]).toBe('gpt-5.4');
    expect(capturedFallback[capturedFallback.indexOf('--effort') + 1]).toBe('high');

    // 2. Explicit `model` & `thinkingDepth` override saved preferences
    const overrideTurn = await runCliChatTurn({
      adapterId: 'codex',
      binaryPath: mockCodex,
      prompt: '测试显式覆盖模型与思考深度',
      model: 'o4-mini',
      thinkingDepth: 'low',
      spaceDir,
      repoRoot: resolveRepoRoot(),
      persistSession: false
    });
    expect(overrideTurn.ok).toBe(true);
    expect(overrideTurn.model).toBe('o4-mini');
    expect(overrideTurn.thinkingDepth).toBe('low');
    const capturedOverride = JSON.parse(
      await fs.readFile(argsCaptureFile, 'utf-8')
    ) as string[];
    expect(capturedOverride[capturedOverride.indexOf('-m') + 1]).toBe('o4-mini');
    expect(capturedOverride[capturedOverride.indexOf('--effort') + 1]).toBe('low');
  });

  it('guards missing MCP build entrypoint and unlinked Antigravity/Gemini MCP, and runs linked Antigravity turn', async () => {
    const tmp = await makeTempDir('czero-bridge-guards-');
    const unbuiltRepo = path.join(tmp, 'unbuilt-repo');
    const spaceDir = path.join(tmp, 'space');
    const fakeHome = path.join(tmp, 'home');
    await fs.mkdir(unbuiltRepo, { recursive: true });
    await fs.mkdir(spaceDir, { recursive: true });
    await fs.mkdir(fakeHome, { recursive: true });

    const mockBin = await writeExecutableScript(
      tmp,
      'mock-agy.mjs',
      `
      const chunks = [];
      for await (const c of process.stdin) chunks.push(c);
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      const req = JSON.parse(raw);
      console.log(JSON.stringify({ event: 'init', conversation_id: 'agy-live-1', init: { cwd: process.cwd() } }));
      console.log(JSON.stringify({
        event: 'step_update',
        step_update: {
          conversation_id: 'agy-live-1',
          step_index: 1,
          state: 'DONE',
          step_type: 'agent_response',
          text_delta: '已收到: ' + (req.message.content.includes('workbench_get_context') ? '有系统指令' : '无')
        }
      }));
      console.log(JSON.stringify({
        event: 'result',
        result: { conversation_id: 'agy-live-1', status: 'SUCCESS', response: 'ok' }
      }));
      `
    );

    // 1. Missing dist/server/core/mcp-server/index.js fails cleanly with MCP_ENTRYPOINT_MISSING
    const missingBuildRes = await runCliChatTurn({
      adapterId: 'codex',
      binaryPath: mockBin,
      prompt: 'hi',
      spaceDir,
      repoRoot: unbuiltRepo,
      persistSession: false
    });
    expect(missingBuildRes.ok).toBe(false);
    expect(missingBuildRes.error?.code).toBe('MCP_ENTRYPOINT_MISSING');

    // 2. Unlinked Antigravity returns recoverable MCP_NOT_LINKED
    const unlinkedRes = await runCliChatTurn({
      adapterId: 'antigravity',
      binaryPath: mockBin,
      prompt: '帮我加待办',
      spaceDir,
      repoRoot: resolveRepoRoot(),
      customEnv: { HOME: fakeHome },
      persistSession: false
    });
    expect(unlinkedRes.ok).toBe(false);
    expect(unlinkedRes.error?.code).toBe('MCP_NOT_LINKED');

    // 3. After linking official ~/.gemini/config/mcp_config.json, Antigravity turn succeeds
    const linked = await linkAgentMcp({
      agentId: 'antigravity',
      repoRoot: resolveRepoRoot(),
      spaceDir,
      homeDir: fakeHome
    });
    expect(linked.ok).toBe(true);
    expect(linked.linked).toBe(true);

    const okRes = await runCliChatTurn({
      adapterId: 'antigravity',
      binaryPath: mockBin,
      prompt: '帮我加待办',
      spaceDir,
      repoRoot: resolveRepoRoot(),
      customEnv: { HOME: fakeHome },
      thinkingDepth: 'high',
      persistSession: false
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.externalSessionId).toBe('agy-live-1');
    expect(okRes.fullText).toContain('有系统指令');
    expect(okRes.thinkingDepth).toBe('high');
  });
});

describe('core/agent-bridge local CLI detector', () => {
  it('detects installed mock CLIs with versions and returns Chinese GUI fallback when none exist', async () => {
    const tmpBin = await makeTempDir('czero-detect-bin-');
    const emptyHome = await makeTempDir('czero-empty-home-');

    await writeExecutableScript(
      tmpBin,
      'codex',
      `console.log('codex-cli 0.154.0-mock');`
    );
    await writeExecutableScript(
      tmpBin,
      'opencode',
      `console.log('opencode v2.6.3-mock');`
    );

    const foundReport = await detectLocalClis({
      env: { PATH: tmpBin },
      homeDir: emptyHome,
      platform: 'darwin',
      extraSearchDirs: [tmpBin],
      versionTimeoutMs: 10000
    });

    const codexInfo = foundReport.clis.find((c) => c.id === 'codex');
    const opencodeInfo = foundReport.clis.find((c) => c.id === 'opencode');
    expect(codexInfo?.available).toBe(true);
    expect(codexInfo?.resolvedPath).toBe(path.join(tmpBin, 'codex'));
    expect(codexInfo?.version).toContain('0.154.0-mock');
    expect(opencodeInfo?.available).toBe(true);
    expect(opencodeInfo?.version).toContain('2.6.3-mock');
    expect(foundReport.recommendedAdapter).toBe('codex');

    // Empty PATH with no matching binaries in a fresh directory should still provide rich Chinese GUI advice
    const emptyBin = await makeTempDir('czero-no-cli-');
    const emptyReport = await detectLocalClis({
      env: { PATH: emptyBin },
      homeDir: emptyHome,
      platform: 'win32',
      probeVersion: false
    });
    expect(emptyReport.availableCount).toBe(0);
    expect(emptyReport.recommendedAdapter).toBeNull();
    expect(emptyReport.fallbackAdvice.supportedGuiClients).toEqual(
      expect.arrayContaining(['WorkBuddy', 'DeepSeek Harness', 'Cursor'])
    );
    expect(emptyReport.fallbackAdvice.summary).toContain('零内置 API Key');
  });
});

describe('v2.0 core official plugins and LifeOS theme validation', () => {
  it('validates plugins/core-focus and plugins/core-inbox plugin.json and default mold payloads (without core-jarvis)', async () => {
    const repoRoot = resolveRepoRoot();
    await expect(fs.access(path.join(repoRoot, 'plugins', 'core-jarvis'))).rejects.toThrow();

    for (const coreId of ['core-focus', 'core-inbox'] as const) {
      const pluginDir = path.join(repoRoot, 'plugins', coreId);
      const manifestRaw = await fs.readFile(path.join(pluginDir, 'plugin.json'), 'utf-8');
      const manifest = PluginManifestSchema.parse(JSON.parse(manifestRaw));

      expect(manifest.id).toBe(coreId);
      expect(manifest.schemaVersion).toBe('2.0.0');
      expect(manifest.category).toBe('core');

      for (const card of manifest.slots.bentoCards) {
        const raw = await fs.readFile(path.join(pluginDir, 'defaults', card.dataFile), 'utf-8');
        if (card.dataFile.endsWith('.md')) {
          const md = parseMarkdownNoteFile(raw, card.title);
          expect(MarkdownNotePayloadSchema.safeParse(md).success).toBe(true);
        } else {
          const res = validateMoldPayload(card.mold, JSON.parse(raw));
          expect(res.success).toBe(true);
        }
      }
    }
  });

  it('validates themes/czero-editorial manifest and studio CSS', async () => {
    const repoRoot = resolveRepoRoot();
    const themeDir = path.join(repoRoot, 'themes', 'czero-editorial');
    const themeRaw = await fs.readFile(path.join(themeDir, 'theme.json'), 'utf-8');
    const manifest = ThemeManifestSchema.parse(JSON.parse(themeRaw));
    expect(manifest.id).toBe('czero-editorial');

    const css = await fs.readFile(path.join(themeDir, manifest.stylesheet), 'utf-8');
    expect(css).toContain('data-theme="czero-editorial"');
    expect(css).toContain('color-scheme: light');
    expect(css).toContain('color-scheme: dark');
    const { light, dark } = manifest.dimensions.palette;
    expect(dark.bgCanvas).not.toBe(light.bgCanvas);
    expect(dark.bgSurface).not.toBe(light.bgSurface);
    expect(dark.textPrimary).not.toBe(light.textPrimary);
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(SecurityError).toBeDefined();
  });
});
