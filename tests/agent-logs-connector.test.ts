import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  cleanTurnText,
  isSensitiveAgentFilePath,
  isSubstantiveUserText,
  parseAgentSessionBuffer,
  redactSensitiveText
} from '../connectors/agent-logs/index.js';
import {
  ConnectorManager,
  ConnectorRegistry,
  type IngestDocumentsFn,
  type IngestedDocument
} from '../core/connectors/index.js';
import { createKnowledgeBase } from '../core/kb/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'czero-agentlogs-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMemoryIngestor(): {
  docs: Map<string, IngestedDocument>;
  ingest: IngestDocumentsFn;
} {
  const docs = new Map<string, IngestedDocument>();
  const ingest: IngestDocumentsFn = async (incoming) => {
    let added = 0;
    let updated = 0;
    let skipped = 0;
    for (const d of incoming) {
      const key = `${d.connectorId}::${d.externalId}`;
      const existing = docs.get(key);
      if (!existing) {
        docs.set(key, d);
        added += 1;
      } else if (existing.content === d.content && existing.title === d.title) {
        skipped += 1;
      } else {
        docs.set(key, d);
        updated += 1;
      }
    }
    return { added, updated, skipped };
  };
  return { docs, ingest };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('connectors/agent-logs — Parser, Secret Redaction & Security Filtering', () => {
  it('blocks sensitive paths and redacts OpenAI/Anthropic/GitHub/Google/JWT/Bearer/PEM secrets', () => {
    expect(isSensitiveAgentFilePath('/Users/demo/.codex/auth.json')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/demo/.secrets/token.jsonl')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/demo/my-space/.vault/vault.enc.json')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/demo/my-space/.backups/snap/log.jsonl')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/demo/.gemini/antigravity/mcp_oauth_tokens.json')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/demo/.config/antigravity/byok-secrets.json')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/demo/state.sqlite-wal')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/demo/cache.pb')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/demo/project/.env')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/demo/.codex/sessions/rollout-1.jsonl')).toBe(false);

    const dirty = [
      'OPENAI_API_KEY=sk-proj-abcdef1234567890ABCDEF',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456ghi789',
      'GitHub: ghp_1234567890abcdefghij1234567890',
      'Google: AIzaSyD1234567890abcdefghij1234567890ab',
      'AWS: AKIAIOSFODNN7EXAMPLE',
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIB\n-----END PRIVATE KEY-----'
    ].join('\n');

    const { text, redactedCount } = redactSensitiveText(dirty);
    expect(redactedCount).toBeGreaterThanOrEqual(6);
    expect(text).not.toContain('sk-proj-abcdef');
    expect(text).not.toContain('eyJhbGciOiJIUzI1Ni');
    expect(text).not.toContain('ghp_1234567890');
    expect(text).not.toContain('AIzaSyD1234567890');
    expect(text).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(text).not.toContain('MIIEvQIBADANBgkq');
    expect(text).toContain('[REDACTED]');
  });

  it('parses Codex, Claude Code, Antigravity, and OpenCode sessions while stripping tool noise', () => {
    // 1. Codex JSONL (response_item + mirrored event_msg + function_call noise)
    const codexJsonl = [
      JSON.stringify({ type: 'session_meta', timestamp: '2026-03-10T09:00:00Z' }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-03-10T09:01:00Z',
        payload: {
          type: 'message',
          role: 'user',
          content: [{ type: 'input_text', text: '如何优化 SQLite FTS5 的中文双字分词检索速度？' }]
        }
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: '2026-03-10T09:01:05Z',
        payload: { type: 'function_call', name: 'shell', arguments: '{"cmd":"ls"}' }
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-03-10T09:01:10Z',
        payload: {
          type: 'agent_message',
          message: '建议预计算 CJK unigram+bigram 索引列并开启 WAL 模式。不要暴露 sk-ant-secret1234567890abcd！'
        }
      })
    ].join('\n');

    const codexParsed = parseAgentSessionBuffer(
      '/home/u/.codex/sessions/2026/03/10/rollout-fts5.jsonl',
      Buffer.from(codexJsonl, 'utf-8')
    );
    expect(codexParsed).not.toBeNull();
    expect(codexParsed?.agentId).toBe('codex');
    expect(codexParsed?.title).toContain('[Codex]');
    expect(codexParsed?.title).toContain('SQLite FTS5');
    expect(codexParsed?.content).toContain('unigram+bigram');
    expect(codexParsed?.content).not.toContain('function_call');
    expect(codexParsed?.content).not.toContain('sk-ant-secret');
    expect(codexParsed?.content).toContain('[REDACTED]');
    expect(codexParsed?.redactedCount).toBe(1);

    // 2. Claude Code JSONL (strips tool_use / tool_result / isMeta)
    const claudeJsonl = [
      JSON.stringify({
        type: 'user',
        isMeta: true,
        message: { role: 'user', content: 'hidden meta prompt' }
      }),
      JSON.stringify({
        type: 'user',
        timestamp: '2026-03-11T10:00:00Z',
        message: { role: 'user', content: '帮我规划一个手冲咖啡风味追踪工作台模块' }
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-03-11T10:00:15Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', text: 'internal chain of thought' },
            { type: 'tool_use', id: 't1', name: 'read_file', input: { path: 'x' } },
            { type: 'text', text: '推荐使用 gallery-shelf 豆单货架搭配 recipe-steps 冲煮配方卡。' }
          ]
        }
      })
    ].join('\n');

    const claudeParsed = parseAgentSessionBuffer(
      '/home/u/.claude/projects/coffee/sess-1.jsonl',
      Buffer.from(claudeJsonl, 'utf-8')
    );
    expect(claudeParsed).not.toBeNull();
    expect(claudeParsed?.agentId).toBe('claude-code');
    expect(claudeParsed?.content).toContain('gallery-shelf');
    expect(claudeParsed?.content).not.toContain('hidden meta prompt');
    expect(claudeParsed?.content).not.toContain('internal chain of thought');
    expect(claudeParsed?.content).not.toContain('read_file');

    // 3. Antigravity transcript.jsonl
    const agyJsonl = [
      JSON.stringify({
        role: 'user',
        parts: [{ text: '<SYSTEM_MESSAGE>hidden wrapper</SYSTEM_MESSAGE>整理本周跨源简报架构' }]
      }),
      JSON.stringify({
        role: 'model',
        parts: [{ text: '可以先同步 local-docs 和 agent-logs，再由 Jarvis 汇总。' }]
      })
    ].join('\n');

    const agyParsed = parseAgentSessionBuffer(
      '/home/u/.gemini/antigravity/brain/conv-42/.system_generated/logs/transcript.jsonl',
      Buffer.from(agyJsonl, 'utf-8')
    );
    expect(agyParsed).not.toBeNull();
    expect(agyParsed?.agentId).toBe('antigravity');
    expect(agyParsed?.content).toContain('跨源简报架构');
    expect(agyParsed?.content).not.toContain('hidden wrapper');

    // 4. OpenCode JSON session
    const openCodeJson = JSON.stringify({
      title: 'MCP 热重载排错笔记',
      updatedAt: '2026-03-12T08:00:00Z',
      messages: [
        { role: 'user', content: '为什么 chokidar 忽略了 .secrets 目录？' },
        { role: 'assistant', content: '为了避免触发私密凭证目录的无谓重载并确保零泄露。' }
      ]
    });
    const openCodeParsed = parseAgentSessionBuffer(
      '/home/u/.local/share/opencode/storage/session/s1.json',
      Buffer.from(openCodeJson, 'utf-8')
    );
    expect(openCodeParsed?.agentId).toBe('opencode');
    expect(openCodeParsed?.title).toBe('[OpenCode] MCP 热重载排错笔记');

    // 5. Noise-only JSONL returns null
    const noiseOnly = JSON.stringify({ type: 'progress', status: 'running' });
    expect(
      parseAgentSessionBuffer('/home/u/.codex/sessions/empty.jsonl', Buffer.from(noiseOnly, 'utf-8'))
    ).toBeNull();
  });

  it('distills noisy XML/protocol/terminal walls into clean Q&A summaries and skips automated noise sessions', () => {
    const noisyAntigravity = [
      JSON.stringify({
        role: 'user',
        parts: [
          {
            text: [
              '<SYSTEM_MESSAGE>You have just started. [swarm] new board message #8</SYSTEM_MESSAGE>',
              '<ADDITIONAL_METADATA>workspace=/Users/demo/code</ADDITIONAL_METADATA>',
              '<environment_context>OS: macOS, shell: zsh</environment_context>',
              '<INSTRUCTIONS>Internal harness rules do not leak</INSTRUCTIONS>',
              '<user_rules>Global rule wall</user_rules>',
              '<skills>skill-list</skills>',
              '<available_skills>more-skills</available_skills>',
              '<subagents>subagent-spec</subagents>',
              '<attached_context>massive raw file dump</attached_context>',
              '<USER_REQUEST>## 帮我整理一下 **今年 Q2 的产品上线节奏** 和 [关键里程碑](https://example.com)</USER_REQUEST>'
            ].join('\n')
          }
        ]
      }),
      JSON.stringify({
        role: 'model',
        parts: [
          {
            text: [
              '建议按三阶段推进：4 月完成核心闭环，5 月开放内测，6 月正式发布。',
              '',
              '```json',
              '{"tool_use":"run_command","call_id":"c1","arguments":{"cmd":"ls"}}',
              '```',
              '',
              '```bash',
              ...Array.from({ length: 20 }, (_, i) => `echo "verbose build log line ${i + 1}"`),
              '```',
              '',
              'data:image/png;base64,' + 'A'.repeat(180)
            ].join('\n')
          }
        ]
      })
    ].join('\n');

    const distilled = parseAgentSessionBuffer(
      '/home/u/.gemini/antigravity/brain/596eb9c2-0cd8-47c8-9b9e-ad9c80b3c74b/.system_generated/logs/transcript.jsonl',
      Buffer.from(noisyAntigravity, 'utf-8')
    );

    expect(distilled).not.toBeNull();
    // Title is clean human text (no XML tags, no markdown stars, no raw UUID)
    expect(distilled?.title).toBe('[Antigravity] 帮我整理一下 今年 Q2 的产品上线节奏 和 关键里程碑');
    expect(distilled?.title).not.toContain('<USER_REQUEST>');
    expect(distilled?.title).not.toContain('596eb9c2');

    // Structured Q&A markdown output
    expect(distilled?.content).toContain('> 来源：Antigravity · 有效对话 1 轮');
    expect(distilled?.content).toContain('### 🙋 用户提问');
    expect(distilled?.content).toContain('### 🤖 助手结论');
    expect(distilled?.content).toContain('三阶段推进');
    expect(distilled?.content).toContain('[已折叠 bash 片段 · 共 20 行]');
    expect(distilled?.content).toContain('[已省略内联媒体]');

    // Zero leaked internal protocol blocks or raw tool JSON
    for (const forbidden of [
      'SYSTEM_MESSAGE',
      'ADDITIONAL_METADATA',
      'environment_context',
      'Internal harness rules',
      'Global rule wall',
      'skill-list',
      'subagent-spec',
      'massive raw file dump',
      'tool_use',
      'verbose build log line 10'
    ]) {
      expect(distilled?.content).not.toContain(forbidden);
    }

    // Automated stall-monitor / heartbeat / XML-only sessions with zero human text are skipped
    const automatedHeartbeat = [
      JSON.stringify({
        role: 'user',
        content: '<SYSTEM_MESSAGE>[Message] timestamp=2026-12-30 priority=HIGH</SYSTEM_MESSAGE>\n@monitor heartbeat'
      }),
      JSON.stringify({ role: 'assistant', content: 'All workers active.' })
    ].join('\n');
    expect(
      parseAgentSessionBuffer('/home/u/.codex/sessions/auto-heartbeat.jsonl', Buffer.from(automatedHeartbeat, 'utf-8'))
    ).toBeNull();

    const xmlOnlySession = [
      JSON.stringify({
        role: 'user',
        content: '<SYSTEM_MESSAGE>You have just started.</SYSTEM_MESSAGE><environment_context>cwd=/tmp</environment_context>'
      }),
      JSON.stringify({ role: 'assistant', content: 'Waiting for instructions.' })
    ].join('\n');
    expect(
      parseAgentSessionBuffer('/home/u/.codex/sessions/xml-only.jsonl', Buffer.from(xmlOnlySession, 'utf-8'))
    ).toBeNull();

    // Direct helper sanity checks
    expect(cleanTurnText('<USER_REQUEST>保留真实提问</USER_REQUEST><INSTRUCTIONS>过滤</INSTRUCTIONS>')).toBe(
      '保留真实提问'
    );
    expect(isSubstantiveUserText('heartbeat')).toBe(false);
    expect(isSubstantiveUserText('帮我整理本周待办')).toBe(true);
  });
});

describe('connectors/agent-logs — End-to-End ConnectorManager & FTS5 KB Integration', () => {
  it('registers officially, skips secret files, tracks incremental cursor, and indexes into SQLite FTS5', async () => {
    const spaceDir = await makeTempDir('czero-al-space-');
    const logsDir = await makeTempDir('czero-al-logs-');

    const codexSub = path.join(logsDir, 'codex');
    await fs.mkdir(codexSub, { recursive: true });
    await fs.writeFile(
      path.join(codexSub, 'rollout-1.jsonl'),
      [
        JSON.stringify({
          type: 'event_msg',
          timestamp: '2026-03-12T08:00:00Z',
          payload: { type: 'user_message', message: '探讨星辰工作台零门槛引导设计' }
        }),
        JSON.stringify({
          type: 'event_msg',
          timestamp: '2026-03-12T08:00:10Z',
          payload: {
            type: 'agent_message',
            message: '使用 connector_discover 自动发现本地知识库并安全跳过 sk-proj-topsecret9988776655。'
          }
        })
      ].join('\n'),
      'utf-8'
    );
    // Decoy noise file + decoy auth file
    await fs.writeFile(path.join(codexSub, 'noise.jsonl'), '{"type":"system","text":"noop"}\n', 'utf-8');
    await fs.writeFile(path.join(codexSub, 'auth.json'), '{"password":"DO_NOT_INDEX"}', 'utf-8');

    const registry = new ConnectorRegistry();
    const manifest = await registry.getManifest('agent-logs');
    expect(manifest).not.toBeNull();
    expect(manifest?.source).toBe('official');

    const manager = new ConnectorManager({ spaceDir, registry });
    await manager.saveConnectorConfig('agent-logs', {
      enabled: true,
      settings: {
        directories: [logsDir],
        lookbackDays: 0,
        redactSecrets: true
      }
    });

    const testRes = await manager.testConnector('agent-logs');
    expect(testRes.ok).toBe(true);
    expect(testRes.details?.totalMatched).toBe(2); // auth.json excluded!
    expect(testRes.details?.pendingCount).toBe(2);
    expect(testRes.details?.bySource).toEqual({ custom: 2 });
    const overlap = await manager.testConnector('agent-logs', {
      settings: { directories: [logsDir, codexSub] }
    });
    expect(overlap.details?.totalMatched).toBe(2);

    // Sync directly into real SQLite FTS5 KnowledgeBase
    const kb = createKnowledgeBase(spaceDir);
    try {
      const sync1 = await manager.syncConnector('agent-logs', {
        ingestDocuments: async (docs) => {
          const res = await kb.upsertDocuments(docs);
          return { added: res.added, updated: res.updated, skipped: res.skipped };
        }
      });
      expect(sync1.ok).toBe(true);
      expect(sync1.stats.added).toBe(1);
      expect(sync1.stats.filteredNoise).toBe(1);
      const preview = await manager.testConnector('agent-logs');
      expect(preview.details?.totalMatched).toBe(2);
      expect(preview.details?.pendingCount).toBe(0);

      const searchRes = await kb.search({
        query: '星辰工作台 零门槛',
        connectorIds: ['agent-logs'],
        limit: 5
      });
      expect(searchRes.hits.length).toBeGreaterThanOrEqual(1);
      const docDetail = await kb.getDocument(searchRes.hits[0].docId);
      expect(docDetail?.content).toContain('[REDACTED]');
      expect(docDetail?.content).not.toContain('sk-proj-topsecret9988776655');
      expect(docDetail?.content).not.toContain('DO_NOT_INDEX');

      // Incremental re-sync skips unchanged files
      const { ingest } = createMemoryIngestor();
      const sync2 = await manager.syncConnector('agent-logs', { ingestDocuments: ingest });
      expect(sync2.ok).toBe(true);
      expect(sync2.stats.added).toBe(0);
      expect(sync2.stats.updated).toBe(0);

      // Adding a brand-new session file is picked up on the next incremental sync
      await fs.writeFile(
        path.join(codexSub, 'rollout-2.jsonl'),
        [
          JSON.stringify({
            type: 'event_msg',
            timestamp: '2026-03-13T09:00:00Z',
            payload: { type: 'user_message', message: '新增会话定时同步回归测试' }
          }),
          JSON.stringify({
            type: 'event_msg',
            timestamp: '2026-03-13T09:00:05Z',
            payload: { type: 'agent_message', message: '确认新会话能够被定时增量同步自动拉取。' }
          })
        ].join('\n'),
        'utf-8'
      );
      const sync3 = await manager.syncConnector('agent-logs', { ingestDocuments: ingest });
      expect(sync3.ok).toBe(true);
      expect(sync3.stats.added).toBe(1);
    } finally {
      kb.close();
    }
  });

  it('infers antigravity hint for explicit brain directories, skips internal json & transcript_full, and captures new sessions', async () => {
    const spaceDir = await makeTempDir('czero-al-agy-space-');
    const fakeHome = await makeTempDir('czero-al-agy-home-');
    const brainDir = path.join(fakeHome, '.gemini', 'antigravity', 'brain');
    const convA = path.join(brainDir, 'conv-aaa', '.system_generated', 'logs');
    await fs.mkdir(convA, { recursive: true });

    await fs.writeFile(
      path.join(convA, 'transcript.jsonl'),
      [
        JSON.stringify({ role: 'user', content: '请帮我设计个人知识库定时同步方案' }),
        JSON.stringify({ role: 'assistant', content: '建议使用 TieredScheduler 配合增量游标。' })
      ].join('\n'),
      'utf-8'
    );
    // Internal metadata & full duplicate transcript should be skipped when antigravity hint is inferred
    await fs.writeFile(
      path.join(convA, 'transcript_full.jsonl'),
      JSON.stringify({ role: 'user', content: 'duplicate full transcript' }) + '\n',
      'utf-8'
    );
    await fs.writeFile(
      path.join(brainDir, 'conv-aaa', 'metadata.json'),
      JSON.stringify({ messages: [{ role: 'user', content: 'internal metadata json' }] }),
      'utf-8'
    );
    // Antigravity tool-output dumps in .system_generated/steps/ must never be counted as sessions
    const stepsDir = path.join(brainDir, 'conv-aaa', '.system_generated', 'steps', '12');
    await fs.mkdir(stepsDir, { recursive: true });
    await fs.writeFile(path.join(stepsDir, 'output.txt'), 'truncated shell output dump\n', 'utf-8');

    const manager = new ConnectorManager({ spaceDir });
    await manager.saveConnectorConfig('agent-logs', {
      enabled: true,
      settings: {
        directories: [brainDir],
        lookbackDays: 0,
        redactSecrets: true
      }
    });

    const preview1 = await manager.testConnector('agent-logs');
    expect(preview1.details?.totalMatched).toBe(1);
    expect(preview1.details?.bySource).toEqual({ antigravity: 1 });

    // Multi-source preview always reports every requested app individually (including 0-count apps)
    const multiPreview = await manager.testConnector('agent-logs', {
      settings: {
        sources: ['antigravity', 'codex', 'opencode'],
        directories: [brainDir],
        lookbackDays: 0
      }
    });
    const multiBySource = multiPreview.details?.bySource as Record<string, number>;
    expect(multiBySource.antigravity).toBeGreaterThanOrEqual(1);
    expect(typeof multiBySource.codex).toBe('number');
    expect(typeof multiBySource.opencode).toBe('number');

    const { docs, ingest } = createMemoryIngestor();
    const sync1 = await manager.syncConnector('agent-logs', { ingestDocuments: ingest });
    expect(sync1.ok).toBe(true);
    expect(sync1.stats.added).toBe(1);
    expect(Array.from(docs.values())[0]?.title).toContain('个人知识库定时同步');

    // Add a newly created Antigravity conversation and verify incremental sync immediately ingests it
    const convB = path.join(brainDir, 'conv-zzz', '.system_generated', 'logs');
    await fs.mkdir(convB, { recursive: true });
    await fs.writeFile(
      path.join(convB, 'transcript.jsonl'),
      [
        JSON.stringify({ role: 'user', content: '新对话是否会自动入库？' }),
        JSON.stringify({ role: 'assistant', content: '是的，按设定间隔增量同步。' })
      ].join('\n'),
      'utf-8'
    );

    const sync2 = await manager.syncConnector('agent-logs', { ingestDocuments: ingest });
    expect(sync2.ok).toBe(true);
    expect(sync2.stats.added).toBe(1);
    expect(docs.size).toBe(2);
  });
});
