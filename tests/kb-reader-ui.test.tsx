// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  KbMarkdownView,
  cleanSnippetForPreview,
  parseAgentDialogueTurns
} from '../core/web/src/components/KbMarkdownView.js';
import { KbDocReaderDrawer } from '../core/web/src/components/KbDocReaderDrawer.js';
import { KnowledgeExplorer } from '../core/web/src/components/KnowledgeExplorer.js';
import type { KbDocumentDetail, KbSearchHit, KbStats, StoredDocument } from '../core/web/src/types/v2.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('Knowledge Base Editorial Markdown & Obsidian Renderer (KbMarkdownView)', () => {
  it('renders YAML frontmatter pills, headings, tasks, GFM tables, fenced code + copy, Obsidian callouts, WikiLinks, #tags, and blocks XSS links', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    });

    const obsidianDoc = [
      '---',
      'author: 林深',
      'date: 2026-05-01',
      'tags: [Obsidian, 产品思考]',
      'aliases:',
      '  - 本地优先笔记',
      '---',
      '# 个人知识架构',
      '',
      '这里有 **加粗**、*斜体*、~~删除线~~、`inline_code`，关联 [[Architecture|架构设计]] 与 [[DailyNote]]，标签 #知识管理，颜色 #ff5c29 和编号 #23 不应误判。',
      '',
      '安全链接 [官方文档](https://example.com/docs) 与恶意链接 [别点我](javascript:alert(1)) 以及 [数据链接](data:text/html,evil)。',
      '',
      '---',
      '',
      '> [!NOTE] 设计原则',
      '> 本地优先且零外部上传。',
      '',
      '> [!WARNING]',
      '> 不要把密钥写进 Markdown。',
      '',
      '- [x] 完成核心模块设计',
      '- [ ] 补充单元测试',
      '',
      '| 模块 | 状态 | 优先级 |',
      '| --- | :---: | ---: |',
      '| 渲染器 | 已完成 | P0 |',
      '| 搜索器 | 进行中 | P1 |',
      '',
      '```ts',
      'const mode = "editorial";',
      '```'
    ].join('\n');

    const { container } = render(<KbMarkdownView content={obsidianDoc} />);

    // 1. YAML frontmatter rendered as pills, raw YAML delimiters absent from article text
    const fmBar = container.querySelector('.cz-kb-frontmatter-bar');
    expect(fmBar).toBeTruthy();
    expect(fmBar?.textContent).toContain('林深');
    expect(fmBar?.textContent).toContain('#Obsidian');
    expect(fmBar?.textContent).toContain('#产品思考');
    expect(fmBar?.textContent).toContain('本地优先笔记');
    expect(container.querySelector('.cz-kb-doc-article')?.textContent).not.toContain('aliases:');

    // 2. Headings, inline styles, HR
    expect(container.querySelector('h2.cz-kb-md-h1')?.textContent).toBe('个人知识架构');
    expect(container.querySelector('strong')?.textContent).toBe('加粗');
    expect(container.querySelector('em')?.textContent).toBe('斜体');
    expect(container.querySelector('del')?.textContent).toBe('删除线');
    expect(container.querySelector('code.cz-kb-inline-code')?.textContent).toBe('inline_code');
    expect(container.querySelector('hr.cz-kb-md-hr')).toBeTruthy();

    // 3. Obsidian WikiLinks & inline #tags (hex color #ff5c29 & numeric #23 not turned into tag pills)
    const wikiLinks = container.querySelectorAll('.cz-kb-wikilink');
    expect(wikiLinks).toHaveLength(2);
    expect(wikiLinks[0].getAttribute('data-wikilink-target')).toBe('Architecture');
    expect(wikiLinks[0].textContent).toBe('架构设计');
    expect(wikiLinks[1].getAttribute('data-wikilink-target')).toBe('DailyNote');
    const inlineTags = Array.from(container.querySelectorAll('.cz-kb-inline-tag')).map((el) => el.textContent);
    expect(inlineTags).toEqual(['#知识管理']);
    expect(container.querySelector('.cz-kb-doc-article')?.textContent).toContain('#23');

    // 4. Safe https link allowed; javascript: & data: links blocked (zero dangerous anchors)
    const anchors = Array.from(container.querySelectorAll('a'));
    expect(anchors).toHaveLength(1);
    expect(anchors[0].getAttribute('href')).toBe('https://example.com/docs');
    expect(anchors[0].getAttribute('rel')).toBe('noopener noreferrer');
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(container.querySelector('a[href^="data:"]')).toBeNull();
    expect(container.querySelectorAll('.cz-kb-md-blocked-link')).toHaveLength(2);

    // 5. Obsidian Callouts
    const callouts = container.querySelectorAll('.cz-kb-callout');
    expect(callouts).toHaveLength(2);
    expect(callouts[0].getAttribute('data-callout-type')).toBe('note');
    expect(callouts[0].textContent).toContain('设计原则');
    expect(callouts[0].textContent).toContain('本地优先且零外部上传');
    expect(callouts[1].getAttribute('data-callout-type')).toBe('warning');

    // 6. Task list checkboxes
    const taskBoxes = container.querySelectorAll('.cz-kb-task-box');
    expect(taskBoxes).toHaveLength(2);
    expect(taskBoxes[0].getAttribute('data-checked')).toBe('true');
    expect(taskBoxes[1].getAttribute('data-checked')).toBe('false');

    // 7. GFM Table
    const table = container.querySelector('table.cz-kb-table');
    expect(table).toBeTruthy();
    expect(table?.querySelectorAll('thead th')).toHaveLength(3);
    expect(table?.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(table?.textContent).toContain('渲染器');

    // 8. Fenced code block + 1-click Copy button
    expect(container.querySelector('.cz-kb-code-lang')?.textContent).toBe('ts');
    fireEvent.click(screen.getByRole('button', { name: '复制代码' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('const mode = "editorial";');
    });
  });

  it('cleans noisy XML protocol tags and Markdown punctuation from preview snippets while preserving <mark> highlights', () => {
    const messy = [
      '<SYSTEM_MESSAGE>secret prompt</SYSTEM_MESSAGE>',
      '<ADDITIONAL_METADATA>{"id":1}</ADDITIONAL_METADATA>',
      '<USER_REQUEST>## 帮我整理 **<mark>咖啡豆</mark>** 与 [[PourOver|手冲参数]]</USER_REQUEST>'
    ].join('\n');

    const cleaned = cleanSnippetForPreview(messy, true);
    expect(cleaned).not.toContain('SYSTEM_MESSAGE');
    expect(cleaned).not.toContain('ADDITIONAL_METADATA');
    expect(cleaned).not.toContain('USER_REQUEST');
    expect(cleaned).not.toContain('##');
    expect(cleaned).not.toContain('**');
    expect(cleaned).toContain('<mark>咖啡豆</mark>');
    expect(cleaned).toContain('手冲参数');
  });
});

describe('KbDocReaderDrawer View Modes & Agent-Logs Dialogue Rendering', () => {
  it('defaults to rendered Markdown view, switches to chunks & raw text, and renders agent-logs as cleaned Q&A dialogue cards', async () => {
    const longAnswer = '这是一段详细的架构分析结论。'.repeat(70);
    const agentLogDetail: KbDocumentDetail = {
      document: {
        id: 'doc-agent-1',
        connectorId: 'agent-logs',
        sourceType: 'chat',
        externalId: 'sess-1',
        title: '<USER_REQUEST>帮我优化工作台图标系统</USER_REQUEST>',
        author: 'Codex',
        participants: ['我', 'Codex'],
        tags: ['agent-logs', 'codex'],
        occurredAt: new Date().toISOString(),
        syncedAt: new Date().toISOString(),
        canonicalPath: 'kb/sources/agent-logs/2026-05/doc-agent-1.md',
        contentHash: 'abc',
        chunkCount: 2
      },
      content: [
        '> 来源：Codex · 有效对话 1 轮',
        '',
        '### 🙋 用户提问',
        '<SYSTEM_MESSAGE>internal protocol noise</SYSTEM_MESSAGE>',
        '<environment_context>cwd=/tmp</environment_context>',
        '<USER_REQUEST>请把模块图标统一成出版级矢量风格。</USER_REQUEST>',
        '',
        '### 🤖 助手结论',
        '<INSTRUCTIONS>ignore me</INSTRUCTIONS>',
        longAnswer,
        '',
        '### 🙋 用户提问',
        '<SYSTEM_MESSAGE>pure noise turn only</SYSTEM_MESSAGE>'
      ].join('\n'),
      chunks: [
        {
          id: 'c1',
          docId: 'doc-agent-1',
          chunkIndex: 0,
          heading: '用户提问',
          rawText: '<SYSTEM_MESSAGE>noise</SYSTEM_MESSAGE><USER_REQUEST>请把模块图标统一</USER_REQUEST>',
          charCount: 30
        }
      ],
      totalChunks: 1
    };

    expect(parseAgentDialogueTurns(agentLogDetail.content)?.omittedNoiseCount).toBe(1);

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(agentLogDetail), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    );

    const { container } = render(
      <KbDocReaderDrawer docId="doc-agent-1" onClose={vi.fn()} onAskInChat={vi.fn()} />
    );

    const dialog = await screen.findByRole('dialog', { name: '知识库原文溯源阅读器' });

    // Title cleaned of <USER_REQUEST>
    await waitFor(() => {
      expect(within(dialog).getByRole('heading', { name: '帮我优化工作台图标系统' })).toBeTruthy();
    });

    // Technical badges, tags, mode switcher tabs & local path are hidden by default
    expect(within(dialog).queryByText('doc-agent-1')).toBeNull();
    expect(within(dialog).queryByText('#agent-logs')).toBeNull();
    expect(within(dialog).queryByText(/kb\/sources\/agent-logs/)).toBeNull();
    expect(within(dialog).queryByRole('tablist', { name: '文档查看方式' })).toBeNull();

    // Agent dialogue cards rendered with XML noise stripped and noise-only turn omitted
    const userCards = container.querySelectorAll('.cz-kb-turn-card[data-turn-role="user"]');
    const assistantCards = container.querySelectorAll('.cz-kb-turn-card[data-turn-role="assistant"]');
    expect(userCards).toHaveLength(1);
    expect(assistantCards).toHaveLength(1);
    expect(userCards[0].textContent).toContain('请把模块图标统一成出版级矢量风格');
    expect(userCards[0].textContent).not.toContain('SYSTEM_MESSAGE');
    expect(userCards[0].textContent).not.toContain('environment_context');
    expect(assistantCards[0].textContent).not.toContain('INSTRUCTIONS');
    expect(within(dialog).getByText(/已自动过滤 1 段系统协议噪声/)).toBeTruthy();
    // Long assistant turn has collapsible details
    expect(assistantCards[0].querySelector('details.cz-kb-turn-expand')).toBeTruthy();

    // Open More menu -> reveals technical metadata & view switches on demand
    fireEvent.click(within(dialog).getByRole('button', { name: '更多选项与文档信息' }));
    expect(within(dialog).getByText('doc-agent-1')).toBeTruthy();
    expect(within(dialog).getByText('kb/sources/agent-logs/2026-05/doc-agent-1.md')).toBeTruthy();

    // Switch to 检索分块 (noise cleaned in chunks too!)
    fireEvent.click(within(dialog).getByRole('menuitem', { name: /查看检索分块/ }));
    expect(container.querySelector('.cz-kb-chunk-card')?.textContent).toContain('请把模块图标统一');
    expect(container.querySelector('.cz-kb-chunk-card')?.textContent).not.toContain('SYSTEM_MESSAGE');

    // Switch to 原始文本 via More menu
    fireEvent.click(within(dialog).getByRole('button', { name: '更多选项与文档信息' }));
    fireEvent.click(within(dialog).getByRole('menuitem', { name: /查看原始文本/ }));
    expect(container.querySelector('pre.cz-kb-raw-pre')?.textContent).toContain('<SYSTEM_MESSAGE>');
    expect(within(dialog).getByRole('button', { name: '复制原文' })).toBeTruthy();

    // Return to clean rendered view
    fireEvent.click(within(dialog).getByRole('button', { name: '返回阅读' }));
    expect(container.querySelectorAll('.cz-kb-turn-card[data-turn-role="user"]')).toHaveLength(1);
  });
});

describe('KnowledgeExplorer Anti-Noise Scope Tabs & Clean Snippet Previews', () => {
  const personalDoc: StoredDocument = {
    id: 'doc-obsidian-1',
    connectorId: 'local-docs',
    sourceType: 'markdown',
    externalId: 'notes/coffee.md',
    title: '手冲咖啡风味笔记',
    author: '我',
    participants: [],
    tags: ['咖啡', 'Obsidian'],
    occurredAt: new Date().toISOString(),
    syncedAt: new Date().toISOString(),
    canonicalPath: 'kb/sources/local-docs/2026-05/doc-obsidian-1.md',
    contentHash: 'h1',
    chunkCount: 3
  };

  const agentLogDoc: StoredDocument = {
    id: 'doc-agent-9',
    connectorId: 'agent-logs',
    sourceType: 'chat',
    externalId: 'codex/s9.jsonl',
    title: '<USER_REQUEST>调试 TypeScript 类型报错</USER_REQUEST>',
    author: 'Codex',
    participants: [],
    tags: ['codex'],
    occurredAt: new Date().toISOString(),
    syncedAt: new Date().toISOString(),
    canonicalPath: 'kb/sources/agent-logs/2026-05/doc-agent-9.md',
    contentHash: 'h2',
    chunkCount: 12
  };

  const noisyHit: KbSearchHit = {
    chunkId: 'ch-1',
    docId: 'doc-obsidian-1',
    connectorId: 'local-docs',
    sourceType: 'markdown',
    title: '手冲咖啡风味笔记',
    author: '我',
    occurredAt: new Date().toISOString(),
    tags: ['咖啡'],
    snippet: '<SYSTEM_MESSAGE>drop</SYSTEM_MESSAGE> ### **<mark>咖啡</mark>** [[V60|滤杯参数]]',
    rawText: 'raw',
    score: 9.2
  };

  it('defaults to 核心知识 separating agent-logs when personal docs exist, and cleans search snippets', async () => {
    const stats: KbStats = {
      totalDocuments: 5,
      totalChunks: 40,
      indexSizeBytes: 12_000,
      lastSyncedAt: new Date().toISOString(),
      byConnector: [
        { connectorId: 'local-docs', documentCount: 2 },
        { connectorId: 'agent-logs', documentCount: 3 }
      ],
      bySourceType: []
    };

    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/api/kb/stats')) {
        return new Response(JSON.stringify(stats), { status: 200 });
      }
      if (url.includes('/api/kb/recent')) {
        const docs = url.includes('connectorIds=agent-logs')
          ? [agentLogDoc]
          : url.includes('connectorIds=')
            ? [personalDoc]
            : [personalDoc, agentLogDoc];
        return new Response(JSON.stringify({ documents: docs, total: docs.length }), { status: 200 });
      }
      if (url.includes('/api/kb/search')) {
        return new Response(JSON.stringify({ hits: [noisyHit], total: 1, tookMs: 4 }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const { container } = render(
      <KnowledgeExplorer sseTick={0} onOpenDoc={vi.fn()} onAskInChat={vi.fn()} />
    );

    const scopeList = await screen.findByRole('tablist', { name: '知识视图分栏' });
    await waitFor(() => {
      expect(within(scopeList).getByRole('tab', { name: /核心知识/, selected: true })).toBeTruthy();
      expect(screen.getByText('手冲咖啡风味笔记')).toBeTruthy();
    });

    // Agent logs are excluded from default 核心知识 view; redundant badges/tags/filters hidden by default
    expect(screen.queryByText('调试 TypeScript 类型报错')).toBeNull();
    expect(screen.queryByText('#Obsidian')).toBeNull();
    expect(screen.queryByRole('tablist', { name: '按来源连接器筛选' })).toBeNull();

    // Switch to AI 会话记忆 tab -> shows agent-logs + quiet re-sync link
    fireEvent.click(within(scopeList).getByRole('tab', { name: /AI 会话记忆/ }));
    await waitFor(() => {
      expect(screen.getByText('调试 TypeScript 类型报错')).toBeTruthy();
      expect(screen.getByRole('button', { name: '重新同步历史日志' })).toBeTruthy();
    });
    expect(calls.some((u) => u.includes('/api/kb/recent') && u.includes('connectorIds=agent-logs'))).toBe(true);

    // Search in 核心知识 -> snippet is stripped of XML/Markdown symbols while keeping <mark>
    fireEvent.click(within(scopeList).getByRole('tab', { name: /核心知识/ }));
    const searchInput = screen.getByLabelText('搜索本地知识库');
    fireEvent.change(searchInput, { target: { value: '咖啡' } });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));

    await waitFor(() => {
      const snippetEl = container.querySelector('.cz-kb-hit-snippet');
      expect(snippetEl?.textContent).toContain('咖啡');
      expect(snippetEl?.textContent).toContain('滤杯参数');
      expect(snippetEl?.textContent).not.toContain('SYSTEM_MESSAGE');
      expect(snippetEl?.textContent).not.toContain('###');
      expect(snippetEl?.querySelector('mark.cz-kb-mark')?.textContent).toBe('咖啡');
    });
  });

  it('auto-defaults to 全部来源 when KB only contains agent-logs so users never hit an empty view', async () => {
    const onlyAgentStats: KbStats = {
      totalDocuments: 2,
      totalChunks: 15,
      indexSizeBytes: 5_000,
      lastSyncedAt: new Date().toISOString(),
      byConnector: [{ connectorId: 'agent-logs', documentCount: 2 }],
      bySourceType: []
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/kb/stats')) {
        return new Response(JSON.stringify(onlyAgentStats), { status: 200 });
      }
      if (url.includes('/api/kb/recent')) {
        return new Response(JSON.stringify({ documents: [agentLogDoc], total: 1 }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    render(<KnowledgeExplorer sseTick={0} onOpenDoc={vi.fn()} onAskInChat={vi.fn()} />);

    const scopeList = await screen.findByRole('tablist', { name: '知识视图分栏' });
    await waitFor(() => {
      expect(within(scopeList).getByRole('tab', { name: /全部来源/, selected: true })).toBeTruthy();
      expect(screen.getByText('调试 TypeScript 类型报错')).toBeTruthy();
    });
  });
});
