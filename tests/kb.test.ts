import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type CanonicalDocumentInput,
  type KbReranker,
  type KbRetriever,
  KbValidationError,
  buildFtsMatchExpression,
  buildHighlightedSnippet,
  chunkDocumentText,
  createKnowledgeBase,
  extractQueryTokens,
  parseCanonicalMarkdown,
  resolveStoredCanonicalPath,
  tokenizeForFts
} from '../core/kb/index.js';
import { parseReindexCliArgs, runReindexCli } from '../core/kb/reindex-cli.js';
import { SecurityError } from '../core/schema/paths.js';

const tempDirs: string[] = [];

async function makeTempSpace(prefix = 'czero-kb-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('core/kb tokenizer & snippet highlighter', () => {
  it('emits CJK unigrams + bigrams and lowercase alphanumeric tokens', () => {
    const tokens = tokenizeForFts('王总发来163邮箱合同，AI项目报价455万（ＡＩ）');
    const tokenList = tokens.split(' ');

    expect(tokenList).toContain('王');
    expect(tokenList).toContain('王总');
    expect(tokenList).toContain('邮箱');
    expect(tokenList).toContain('合同');
    expect(tokenList).toContain('报价');
    expect(tokenList).toContain('163');
    expect(tokenList).toContain('ai');
    expect(tokenList).toContain('455');
  });

  it('extracts CJK bigrams for 2+/3+ char words and unigram for 1-char CJK', () => {
    const q2 = extractQueryTokens('合同');
    expect(q2.strictTokens).toEqual(['合同']);

    const q3 = extractQueryTokens('报价单');
    expect(q3.strictTokens).toEqual(['报价', '价单']);

    const qMixed = extractQueryTokens('163邮箱 AI 455 万');
    expect(qMixed.strictTokens).toEqual(['163', '邮箱', 'ai', '455', '万']);
  });

  it('quotes tokens safely so FTS5 operators and punctuation cannot break queries', () => {
    const extracted = extractQueryTokens('NOT (foo:bar) OR "C-Zero" -455');
    const expr = buildFtsMatchExpression(extracted.strictTokens, 'AND');
    expect(expr).toBe('"not" AND "foo" AND "bar" AND "or" AND "c" AND "zero" AND "455"');

    const emptyExpr = buildFtsMatchExpression(extractQueryTokens('--- ??? !!!').strictTokens, 'AND');
    expect(emptyExpr).toBe('');
  });

  it('highlights matched terms cleanly without nested <mark> tags', () => {
    const { snippet, matchedTerms } = buildHighlightedSnippet(
      '昨天王总通过163邮箱发来最新版项目合同报价单，总金额455万元，请本周五前确认。',
      '王总 报价单 455'
    );
    expect(snippet).toContain('<mark>王总</mark>');
    expect(snippet).toContain('<mark>报价单</mark>');
    expect(snippet).toContain('<mark>455</mark>');
    expect(snippet).not.toContain('<mark><mark>');
    expect(matchedTerms).toEqual(expect.arrayContaining(['王总', '报价单', '455']));
  });
});

describe('core/kb smart chunker', () => {
  it('chunks long multi-section Markdown into 300-600 char chunks with ~60 char overlap and headings', () => {
    const section1 = Array.from(
      { length: 18 },
      (_, i) => `第一阶段实施细则第${i + 1}条：王总要求在163邮箱确认合同核心条款并同步报价单数据。`
    ).join('');
    const section2 = Array.from(
      { length: 18 },
      (_, i) => `第二阶段交付规范第${i + 1}条：AI智能体工作台需支持离线检索与455万级预算拆解审计。`
    ).join('');

    const content = `# 合同评审纪要\n\n${section1}\n\n## 技术交付与预算\n\n${section2}`;
    const chunks = chunkDocumentText(content);

    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const chunk of chunks) {
      expect(chunk.charCount).toBeLessThanOrEqual(600);
      expect(chunk.charCount).toBe(chunk.rawText.length);
      expect(chunk.tokenEstimate).toBeGreaterThan(0);
    }

    // Middle chunks should sit comfortably in 300-600 range
    for (let i = 0; i < chunks.length - 1; i += 1) {
      expect(chunks[i].charCount).toBeGreaterThanOrEqual(200);
      expect(chunks[i].charCount).toBeLessThanOrEqual(600);
    }

    // Verify overlap between consecutive chunks
    const prevTail = chunks[0].rawText.slice(-30);
    expect(chunks[1].rawText).toContain(prevTail);

    // Verify headings are captured
    expect(chunks[0].heading).toBe('合同评审纪要');
    expect(chunks.some((c) => c.heading === '技术交付与预算')).toBe(true);
  });

  it('handles unbroken long strings and empty bodies safely', () => {
    const unbroken = '测'.repeat(1350);
    const chunks = chunkDocumentText(unbroken);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const chunk of chunks) {
      expect(chunk.charCount).toBeLessThanOrEqual(600);
    }

    const emptyBodyChunks = chunkDocumentText('', { fallbackTitle: '仅标题邮件通知' });
    expect(emptyBodyChunks).toHaveLength(1);
    expect(emptyBodyChunks[0].rawText).toBe('仅标题邮件通知');
  });
});

describe('core/kb KnowledgeBase end-to-end search, filters, dedupe, and recovery', () => {
  const sampleDocs: CanonicalDocumentInput[] = [
    {
      connectorId: 'email-imap',
      sourceType: 'email',
      externalId: 'imap:INBOX:101',
      title: '王总发来项目合同与最终报价单确认',
      author: '王总 <wang@example.com>',
      participants: ['王总 <wang@example.com>', '我 <me@163.com>'],
      occurredAt: '2026-03-10T09:15:00Z',
      tags: ['合同', '报价', '重要'],
      sourceUrl: 'imap://imap.163.com/INBOX/101',
      meta: { uid: 101, folder: 'INBOX', priority: 'high' },
      content:
        '你好，附件是通过163邮箱发送的最新合同版本与报价单，AI智能体年度合作总预算为455万元。请尽快审阅合同付款条款并在本周反馈。'
    },
    {
      connectorId: 'email-imap',
      sourceType: 'email',
      externalId: 'imap:INBOX:102',
      title: '合作进展与同学聚会通知',
      author: '李明 <liming@qq.com>',
      participants: ['李明 <liming@qq.com>', '张敏'],
      occurredAt: '2026-03-18T14:00:00Z',
      tags: ['社交', '聚会'],
      meta: { uid: 102, folder: 'INBOX' },
      content:
        '本周六晚上大家一起聚餐，顺便聊聊近期合作机会，老同学都会到场，地点定在静安寺附近。'
    },
    {
      connectorId: 'local-docs',
      sourceType: 'local-doc',
      externalId: 'notes/ai-architecture.md',
      title: 'AI 智能体本地知识库设计方案',
      author: '徐工',
      participants: ['徐工', '陈总'],
      occurredAt: '2026-03-22T08:30:00Z',
      tags: ['AI', '架构', '合同'],
      meta: { path: 'notes/ai-architecture.md' },
      content:
        '本方案采用 SQLite FTS5 与中文二元分词，零外部 API Key 即可毫秒级检索个人邮件、合同与技术笔记。\n\n---\n\n支持 455 条以上高频查询基准测试，内存占用控制在 30MB 以内。'
    },
    {
      connectorId: 'industry-radar',
      sourceType: 'rss',
      externalId: 'rss:ai-news:2026-04-02',
      title: '2026 行业动态：轻量本地 Agent 工作台兴起',
      author: 'AI前沿观察',
      occurredAt: '2026-04-02T11:00:00Z',
      tags: ['行业动态', 'AI'],
      sourceUrl: 'https://example.com/news/agent-workbench',
      content:
        '越来越多开发者放弃重型云端向量库，转向本地透明 Markdown 与 SQLite FTS5，兼顾隐私安全与低延迟检索。'
    }
  ];

  it('writes transparent canonical Markdown with full YAML frontmatter and supports CJK 2-char/3-char/mixed search', async () => {
    const spaceDir = await makeTempSpace();
    const kb = createKnowledgeBase(spaceDir);
    try {
      const upsertRes = await kb.upsertDocuments(sampleDocs);
      expect(upsertRes.added).toBe(4);
      expect(upsertRes.updated).toBe(0);
      expect(upsertRes.skipped).toBe(0);
      expect(upsertRes.docIds).toHaveLength(4);

      // Verify canonical file path format & YAML frontmatter round-trip
      const docDetail = await kb.getDocument(upsertRes.docIds[0]);
      expect(docDetail).not.toBeNull();
      expect(docDetail!.document.canonicalPath).toMatch(
        /^kb\/sources\/email-imap\/2026-03\/doc-[a-f0-9]{16}\.md$/
      );

      const rawFile = await fs.readFile(
        path.join(spaceDir, docDetail!.document.canonicalPath),
        'utf-8'
      );
      expect(rawFile).toContain('connectorId: "email-imap"');
      expect(rawFile).toContain('externalId: "imap:INBOX:101"');
      expect(rawFile).toContain('contentHash: "');
      expect(rawFile).toContain('meta: {"uid":101,"folder":"INBOX","priority":"high"}');

      const parsedBack = parseCanonicalMarkdown(rawFile, docDetail!.document.canonicalPath);
      expect(parsedBack.document.id).toBe(docDetail!.document.id);
      expect(parsedBack.document.tags).toEqual(['合同', '报价', '重要']);
      expect(parsedBack.document.participants).toEqual([
        '王总 <wang@example.com>',
        '我 <me@163.com>'
      ]);
      expect(parsedBack.content).toBe(sampleDocs[0].content);

      // 2-char CJK search: "合同" must NOT falsely match doc2 ("合作...同学")
      const contractSearch = await kb.search({ query: '合同' });
      expect(contractSearch.hits.map((h) => h.docId)).toContain(upsertRes.docIds[0]);
      expect(contractSearch.hits.map((h) => h.docId)).not.toContain(upsertRes.docIds[1]);
      expect(contractSearch.hits[0].snippet).toContain('<mark>合同</mark>');

      // 2-char CJK: "邮箱", "王总"
      const mailboxSearch = await kb.search({ query: '邮箱' });
      expect(mailboxSearch.total).toBe(1);
      expect(mailboxSearch.hits[0].docId).toBe(upsertRes.docIds[0]);

      const bossSearch = await kb.search({ query: '王总' });
      expect(bossSearch.total).toBe(1);
      expect(bossSearch.hits[0].docId).toBe(upsertRes.docIds[0]);

      // 3-char CJK: "报价单", "智能体"
      const quoteSearch = await kb.search({ query: '报价单' });
      expect(quoteSearch.total).toBe(1);
      expect(quoteSearch.hits[0].docId).toBe(upsertRes.docIds[0]);

      const agentSearch = await kb.search({ query: '智能体' });
      expect(agentSearch.total).toBe(2);

      // English & numeric search: "163", "AI", "455"
      const num163 = await kb.search({ query: '163' });
      expect(num163.total).toBe(1);
      expect(num163.hits[0].docId).toBe(upsertRes.docIds[0]);

      const aiSearch = await kb.search({ query: 'AI' });
      expect(aiSearch.total).toBe(3);

      const num455 = await kb.search({ query: '455' });
      expect(num455.total).toBe(2);

      // Mixed CJK + alphanumeric query
      const mixed = await kb.search({ query: '163邮箱 455' });
      expect(mixed.total).toBe(1);
      expect(mixed.hits[0].docId).toBe(upsertRes.docIds[0]);

      // Longer natural-language Chinese phrase fallback
      const natural = await kb.search({ query: '王总昨天用163邮箱发的合同报价单' });
      expect(natural.total).toBeGreaterThanOrEqual(1);
      expect(natural.hits[0].docId).toBe(upsertRes.docIds[0]);

      // Punctuation / FTS5 operator query safety
      const safeOp = await kb.search({ query: 'NOT (合同:测试) OR "455"' });
      expect(safeOp.hits).toBeDefined();
      const punctOnly = await kb.search({ query: '--- ???' });
      expect(punctOnly.total).toBe(0);
      expect(punctOnly.hits).toEqual([]);
    } finally {
      kb.close();
    }
  });

  it('ranks higher-relevance title + high-TF hits above single body mentions via BM25', async () => {
    const spaceDir = await makeTempSpace();
    const kb = createKnowledgeBase(spaceDir);
    try {
      const res = await kb.upsertDocuments([
        {
          connectorId: 'local-docs',
          sourceType: 'local-doc',
          externalId: 'low-rel.md',
          title: '日常周报记录',
          occurredAt: '2026-03-20T10:00:00Z',
          content:
            '本周完成了多项杂项任务，整理了桌面文档，顺带提了一下合同归档的事宜，其余时间都在处理客户回访与日常运维。'
        },
        {
          connectorId: 'local-docs',
          sourceType: 'local-doc',
          externalId: 'high-rel.md',
          title: '合同审批与合同条款修订清单',
          occurredAt: '2026-03-10T10:00:00Z',
          content:
            '本次合同审核重点包括合同金额、合同付款节点、合同违约责任以及合同附件清单，所有合同问题需在签署前闭环。'
        },
        {
          connectorId: 'local-docs',
          sourceType: 'local-doc',
          externalId: 'noise-1.md',
          title: '周末菜谱备忘',
          occurredAt: '2026-03-11T10:00:00Z',
          content: '番茄炒蛋、红烧肉、清蒸鲈鱼以及冬瓜排骨汤的食材采购清单。'
        },
        {
          connectorId: 'local-docs',
          sourceType: 'local-doc',
          externalId: 'noise-2.md',
          title: '健身训练计划',
          occurredAt: '2026-03-12T10:00:00Z',
          content: '周一胸肌卧推，周三背部引体向上，周五腿部深蹲与核心拉伸训练。'
        }
      ]);

      const searchRes = await kb.search({ query: '合同' });
      expect(searchRes.total).toBe(2);
      expect(searchRes.hits[0].docId).toBe(res.docIds[1]);
      expect(searchRes.hits[1].docId).toBe(res.docIds[0]);
      expect(searchRes.hits[0].score).toBeGreaterThan(searchRes.hits[1].score);
    } finally {
      kb.close();
    }
  });

  it('filters accurately by connectorIds, sourceTypes, author/participants, dateFrom/dateTo, and tags', async () => {
    const spaceDir = await makeTempSpace();
    const kb = createKnowledgeBase(spaceDir);
    try {
      const res = await kb.upsertDocuments(sampleDocs);

      // Filter by connectorIds
      const byConnector = await kb.search({
        query: 'AI',
        connectorIds: ['local-docs']
      });
      expect(byConnector.total).toBe(1);
      expect(byConnector.hits[0].docId).toBe(res.docIds[2]);

      // Filter by sourceTypes
      const bySourceType = await kb.search({
        query: 'AI',
        sourceTypes: ['rss']
      });
      expect(bySourceType.total).toBe(1);
      expect(bySourceType.hits[0].docId).toBe(res.docIds[3]);

      // Filter by author (matches author field AND participants field)
      const byAuthor = await kb.search({
        query: '合同',
        author: '王总'
      });
      expect(byAuthor.total).toBe(1);
      expect(byAuthor.hits[0].docId).toBe(res.docIds[0]);

      const byParticipant = await kb.search({
        query: 'AI',
        author: '陈总'
      });
      expect(byParticipant.total).toBe(1);
      expect(byParticipant.hits[0].docId).toBe(res.docIds[2]);

      // Filter by inclusive dateFrom / dateTo (YYYY-MM-DD)
      const byDate = await kb.search({
        query: 'AI',
        dateFrom: '2026-03-15',
        dateTo: '2026-03-31'
      });
      expect(byDate.total).toBe(1);
      expect(byDate.hits[0].docId).toBe(res.docIds[2]);

      const sameDayDate = await kb.search({
        query: '合同',
        dateFrom: '2026-03-10',
        dateTo: '2026-03-10'
      });
      expect(sameDayDate.total).toBe(1);
      expect(sameDayDate.hits[0].docId).toBe(res.docIds[0]);

      // Filter by tags (all vs any, case-insensitive)
      const byTagsAll = await kb.search({
        query: '合同',
        tags: ['ai', '架构']
      });
      expect(byTagsAll.total).toBe(1);
      expect(byTagsAll.hits[0].docId).toBe(res.docIds[2]);

      const byTagsAny = await kb.search({
        query: 'AI',
        tags: ['报价', '行业动态'],
        tagMatch: 'any'
      });
      expect(byTagsAny.total).toBe(2);

      // Filter-only empty query browse mode
      const browse = await kb.search({
        query: '',
        connectorIds: ['email-imap']
      });
      expect(browse.total).toBe(2);
      expect(browse.hits[0].docId).toBe(res.docIds[1]); // newer occurredAt first
    } finally {
      kb.close();
    }
  });

  it('dedupes by (connectorId, externalId), skips unchanged contentHash, and cleanly replaces chunks on update', async () => {
    const spaceDir = await makeTempSpace();
    const kb = createKnowledgeBase(spaceDir);
    try {
      const first = await kb.upsertDocuments([
        {
          connectorId: 'email-imap',
          sourceType: 'email',
          externalId: 'uid-999',
          title: '季度预算初稿',
          occurredAt: '2026-03-05T10:00:00Z',
          syncedAt: '2026-03-05T10:05:00Z',
          content: '初版报价包含独有关键词：星海蓝图，总金额300万。'
        }
      ]);
      expect(first.added).toBe(1);
      expect(first.updated).toBe(0);
      expect(first.skipped).toBe(0);
      const docId = first.docIds[0];

      // Re-sync identical content with a newer syncedAt -> MUST skip
      const second = await kb.upsertDocuments([
        {
          connectorId: 'email-imap',
          sourceType: 'email',
          externalId: 'uid-999',
          title: '季度预算初稿',
          occurredAt: '2026-03-05T10:00:00Z',
          syncedAt: '2026-03-06T12:00:00Z',
          content: '初版报价包含独有关键词：星海蓝图，总金额300万。'
        }
      ]);
      expect(second.added).toBe(0);
      expect(second.updated).toBe(0);
      expect(second.skipped).toBe(1);
      expect(second.docIds[0]).toBe(docId);

      // Update content + move occurredAt to a new month -> MUST update chunks & move canonical file
      const oldDoc = await kb.getDocument(docId);
      const oldPath = path.join(spaceDir, oldDoc!.document.canonicalPath);

      const third = await kb.upsertDocuments([
        {
          connectorId: 'email-imap',
          sourceType: 'email',
          externalId: 'uid-999',
          title: '季度预算终稿',
          occurredAt: '2026-04-08T10:00:00Z',
          content: '终版报价替换为全新关键词：极光计划，总金额455万。'
        }
      ]);
      expect(third.added).toBe(0);
      expect(third.updated).toBe(1);
      expect(third.skipped).toBe(0);
      expect(third.docIds[0]).toBe(docId);

      // Old term should no longer match; new term must match
      const oldTermRes = await kb.search({ query: '星海蓝图' });
      expect(oldTermRes.total).toBe(0);

      const newTermRes = await kb.search({ query: '极光计划' });
      expect(newTermRes.total).toBe(1);
      expect(newTermRes.hits[0].docId).toBe(docId);

      // Old canonical path should be cleaned up and new path should exist
      const newDoc = await kb.getDocument(docId);
      expect(newDoc!.document.canonicalPath).toContain('/2026-04/');
      await expect(fs.access(oldPath)).rejects.toThrow();
      await expect(fs.access(path.join(spaceDir, newDoc!.document.canonicalPath))).resolves.toBeUndefined();
    } finally {
      kb.close();
    }
  });

  it('supports getDocument with chunkRange, listRecentDocuments, getStats, and deleteByConnector', async () => {
    const spaceDir = await makeTempSpace();
    const kb = createKnowledgeBase(spaceDir);
    try {
      const longBody = Array.from(
        { length: 4 },
        (_, sectionIdx) =>
          `## 章节${sectionIdx + 1}\n\n` +
          `第${sectionIdx + 1}部分详细记录了项目里程碑与客户沟通纪要。`.repeat(14)
      ).join('\n\n');

      const res = await kb.upsertDocuments([
        {
          connectorId: 'local-docs',
          sourceType: 'local-doc',
          externalId: 'long-spec.md',
          title: '长篇产品规格说明书',
          occurredAt: '2026-03-25T09:00:00Z',
          content: longBody
        },
        sampleDocs[0]
      ]);

      const longDocId = res.docIds[0];
      const full = await kb.getDocument(longDocId);
      expect(full).not.toBeNull();
      expect(full!.totalChunks).toBeGreaterThanOrEqual(4);
      expect(full!.chunks.length).toBe(full!.totalChunks);
      expect(full!.content).toBe(longBody);

      // Slice with object chunkRange
      const slicedObj = await kb.getDocument(longDocId, { chunkRange: { start: 1, end: 2 } });
      expect(slicedObj!.chunks.map((c) => c.chunkIndex)).toEqual([1, 2]);
      expect(slicedObj!.totalChunks).toBe(full!.totalChunks);

      // Slice with tuple chunkRange and includeContent: false
      const slicedTuple = await kb.getDocument(longDocId, {
        chunkRange: [0, 1],
        includeContent: false
      });
      expect(slicedTuple!.chunks.map((c) => c.chunkIndex)).toEqual([0, 1]);
      expect(slicedTuple!.content).toBe('');

      // Missing doc returns null
      expect(await kb.getDocument('doc-0000000000000000')).toBeNull();

      // listRecentDocuments sorted by occurredAt DESC
      const recent = await kb.listRecentDocuments({ limit: 10 });
      expect(recent).toHaveLength(2);
      expect(recent[0].id).toBe(longDocId);
      expect(recent[0].chunkCount).toBe(full!.totalChunks);

      // getStats
      const stats = await kb.getStats();
      expect(stats.totalDocuments).toBe(2);
      expect(stats.totalChunks).toBe(full!.totalChunks + 1);
      expect(stats.indexSizeBytes).toBeGreaterThan(0);
      expect(stats.byConnector).toHaveLength(2);
      expect(stats.bySourceType).toHaveLength(2);

      // deleteByConnector removes SQLite rows + files for that connector only
      const del = await kb.deleteByConnector('email-imap');
      expect(del.deletedDocuments).toBe(1);
      expect(del.deletedChunks).toBe(1);
      expect(del.deletedFiles).toBe(1);

      const afterStats = await kb.getStats();
      expect(afterStats.totalDocuments).toBe(1);
      const emailSearch = await kb.search({ query: '163' });
      expect(emailSearch.total).toBe(0);
    } finally {
      kb.close();
    }
  });

  it('recovers 100% via reindexFromSources() & reindex-cli after deleting index.sqlite while ignoring .secrets/', async () => {
    const spaceDir = await makeTempSpace();

    // Seed a decoy secret file and symlink inside kb/sources/ to verify it is NEVER indexed
    const secretsDir = path.join(spaceDir, '.secrets');
    await fs.mkdir(secretsDir, { recursive: true });
    await fs.writeFile(
      path.join(secretsDir, 'email-imap.json'),
      JSON.stringify({ authCode: 'SUPER-SECRET-TOKEN-9999' }),
      'utf-8'
    );

    const kb1 = createKnowledgeBase(spaceDir);
    let insertedIds: string[] = [];
    try {
      const res = await kb1.upsertDocuments(sampleDocs);
      insertedIds = res.docIds;
    } finally {
      kb1.close();
    }

    // Add a symlink pointing to .secrets inside kb/sources/ (must be ignored!)
    await fs.symlink(
      path.join(secretsDir, 'email-imap.json'),
      path.join(spaceDir, 'kb', 'sources', 'leaked-secret.md')
    );

    // Delete index.sqlite (+ WAL/SHM) completely to simulate index loss
    for (const suffix of ['', '-wal', '-shm']) {
      await fs.rm(path.join(spaceDir, 'kb', `index.sqlite${suffix}`), { force: true });
    }

    // Recover using a fresh handle
    const kb2 = createKnowledgeBase(spaceDir);
    try {
      const reindex = await kb2.reindexFromSources();
      expect(reindex.scannedFiles).toBe(4);
      expect(reindex.indexedDocuments).toBe(4);
      expect(reindex.errors).toEqual([]);

      const stats = await kb2.getStats();
      expect(stats.totalDocuments).toBe(4);
      expect(stats.indexSizeBytes).toBeGreaterThan(0);

      const quoteHit = await kb2.search({ query: '王总 报价单 455' });
      expect(quoteHit.total).toBe(1);
      expect(quoteHit.hits[0].docId).toBe(insertedIds[0]);

      // Confirm secret token was NEVER indexed
      const secretProbe = await kb2.search({ query: 'SUPER SECRET TOKEN 9999' });
      expect(secretProbe.total).toBe(0);
    } finally {
      kb2.close();
    }

    // Also test standalone CLI entrypoint
    const parsedArgs = parseReindexCliArgs(['--space-dir', spaceDir, '--json']);
    expect(parsedArgs.spaceDir).toBe(path.resolve(spaceDir));
    expect(parsedArgs.json).toBe(true);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const exitCode = await runReindexCli(['--space-dir', spaceDir, '--json']);
      expect(exitCode).toBe(0);
      expect(logSpy).toHaveBeenCalledTimes(1);
      const cliOutput = JSON.parse(String(logSpy.mock.calls[0][0]));
      expect(cliOutput.result.indexedDocuments).toBe(4);
      expect(cliOutput.stats.totalDocuments).toBe(4);
    } finally {
      logSpy.mockRestore();
    }
  });

  it('recovers while handle stays open, isolates malformed canonical files, and handles pagination & concurrency', async () => {
    const spaceDir = await makeTempSpace();
    const kb = createKnowledgeBase(spaceDir);
    try {
      // Concurrent upserts across multiple connectors
      const [r1, r2] = await Promise.all([
        kb.upsertDocuments([sampleDocs[0], sampleDocs[1]]),
        kb.upsertDocuments([sampleDocs[2], sampleDocs[3]])
      ]);
      expect(r1.added).toBe(2);
      expect(r2.added).toBe(2);

      // Pagination & maxChunksPerDoc on a multi-chunk document
      const multiChunkBody = Array.from(
        { length: 4 },
        (_, i) => `## 第${i + 1}节 协议细则\n\n` + `本段落重点讨论跨境合同审核与455万专项预算执行方案。`.repeat(14)
      ).join('\n\n');

      await kb.upsertDocuments([
        {
          connectorId: 'local-docs',
          sourceType: 'local-doc',
          externalId: 'multi-chunk-contract.md',
          title: '跨境合同专项手册',
          occurredAt: '2026-04-05T10:00:00Z',
          content: multiChunkBody
        }
      ]);

      const allMulti = await kb.search({ query: '跨境合同', limit: 20 });
      expect(allMulti.total).toBeGreaterThanOrEqual(4);

      const capped = await kb.search({ query: '跨境合同', maxChunksPerDoc: 1, limit: 20 });
      expect(capped.total).toBe(1);
      expect(capped.hits).toHaveLength(1);

      const page2 = await kb.search({ query: '跨境合同', limit: 2, offset: 2 });
      expect(page2.hits.length).toBeGreaterThanOrEqual(1);
      expect(page2.hits[0].chunkId).not.toBe(allMulti.hits[0].chunkId);

      // Validation error fails atomically before any writes
      await expect(
        kb.upsertDocuments([
          {
            connectorId: 'local-docs',
            sourceType: 'local-doc',
            externalId: 'bad-date.md',
            title: 'Bad Date Doc',
            occurredAt: 'not-a-valid-date',
            content: 'hello'
          }
        ])
      ).rejects.toThrow(KbValidationError);

      // Delete index.sqlite while handle is still open + add 1 malformed .md file
      for (const suffix of ['', '-wal', '-shm']) {
        await fs.rm(path.join(spaceDir, 'kb', `index.sqlite${suffix}`), { force: true });
      }
      await fs.writeFile(
        path.join(spaceDir, 'kb', 'sources', 'local-docs', '2026-04', 'broken.md'),
        'not valid frontmatter without delimiters',
        'utf-8'
      );

      const recovered = await kb.reindexFromSources();
      expect(recovered.indexedDocuments).toBe(5);
      expect(recovered.errors).toHaveLength(1);
      expect(recovered.errors[0].path).toContain('broken.md');

      const searchAfter = await kb.search({ query: '跨境合同' });
      expect(searchAfter.total).toBeGreaterThanOrEqual(4);
    } finally {
      kb.close();
    }
  });

  it('supports pluggable KbRetriever and KbReranker interfaces', async () => {
    const spaceDir = await makeTempSpace();

    const customReranker: KbReranker = {
      name: 'reverse-test-reranker',
      rerank(_query, hits) {
        return [...hits].reverse().map((h, i) => ({ ...h, score: 100 - i }));
      }
    };

    const kb = createKnowledgeBase(spaceDir, { reranker: customReranker });
    try {
      const res = await kb.upsertDocuments(sampleDocs);
      const searchRes = await kb.search({ query: 'AI' });
      expect(searchRes.hits.length).toBeGreaterThanOrEqual(2);
      expect(searchRes.hits[0].score).toBe(100);
      expect(res.docIds).toContain(searchRes.hits[0].docId);
    } finally {
      kb.close();
    }

    const mockRetriever: KbRetriever = {
      name: 'mock-semantic-retriever',
      async search(query) {
        return {
          query: query.query ?? '',
          total: 0,
          tookMs: 0,
          hits: []
        };
      }
    };

    const kbWithMock = createKnowledgeBase(spaceDir, { retriever: mockRetriever });
    try {
      expect(kbWithMock.retriever.name).toBe('mock-semantic-retriever');
      const res = await kbWithMock.search({ query: '合同' });
      expect(res.total).toBe(0);
    } finally {
      kbWithMock.close();
    }
  });

  it('blocks path traversal and .secrets access with SecurityError', async () => {
    const spaceDir = await makeTempSpace();
    const kb = createKnowledgeBase(spaceDir);
    try {
      await expect(
        kb.upsertDocuments([
          {
            connectorId: '../.secrets',
            sourceType: 'email',
            externalId: 'evil-1',
            title: 'Evil',
            occurredAt: '2026-03-01T00:00:00Z',
            content: 'attempt'
          }
        ])
      ).rejects.toThrow(SecurityError);

      await expect(
        kb.upsertDocuments([
          {
            connectorId: '.secrets',
            sourceType: 'email',
            externalId: 'evil-2',
            title: 'Evil',
            occurredAt: '2026-03-01T00:00:00Z',
            content: 'attempt'
          }
        ])
      ).rejects.toThrow(SecurityError);

      await expect(
        kb.upsertDocuments([
          {
            id: '../../etc/passwd',
            connectorId: 'email-imap',
            sourceType: 'email',
            externalId: 'evil-3',
            title: 'Evil',
            occurredAt: '2026-03-01T00:00:00Z',
            content: 'attempt'
          }
        ])
      ).rejects.toThrow(SecurityError);

      await expect(kb.deleteByConnector('../.secrets')).rejects.toThrow(SecurityError);
      await expect(kb.getDocument('../.secrets')).rejects.toThrow(SecurityError);
      await expect(
        kb.search({ query: 'test', connectorIds: ['../.secrets'] })
      ).rejects.toThrow(SecurityError);

      expect(() =>
        resolveStoredCanonicalPath(spaceDir, 'kb/sources/../../.secrets/token.md')
      ).toThrow(SecurityError);
      expect(() => resolveStoredCanonicalPath(spaceDir, '.secrets/email.json')).toThrow(
        SecurityError
      );
      expect(() => resolveStoredCanonicalPath(spaceDir, '/etc/passwd')).toThrow(SecurityError);
    } finally {
      kb.close();
    }
  });
});
