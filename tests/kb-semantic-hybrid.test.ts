import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAgentSessionBuffer } from '../connectors/agent-logs/parser.js';
import {
  type KbEmbeddingProvider,
  type KbSemanticModelPreset,
  chunkDocumentText,
  createKnowledgeBase,
  dotProductInt8,
  quantizeVectorInt8,
  recommendSemanticPreset,
  resolveSemanticConfigPath
} from '../core/kb/index.js';
import { createMcpStoreContext, searchKnowledgeBase } from '../core/mcp-server/store.js';
import { createWorkbenchServer } from '../core/server/app.js';

const tempDirs: string[] = [];

async function makeTempSpace(prefix = 'czero-kb-hybrid-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

/**
 * Deterministic lightweight concept-space embedding provider for fast CI tests
 * without touching the network or loading 188MB ONNX weights.
 */
function createMockSemanticProvider(preset: KbSemanticModelPreset): KbEmbeddingProvider {
  let loaded = false;
  const dims = 16;

  // Concept dimensions covering completely out-of-dictionary themes (dental, wedding, car-plate, python-venv)
  const concepts: Array<RegExp[]> = [
    [/牙疼|牙医|蛀牙|口腔|根管|智齿|dentist|tooth/i],
    [/婚礼|婚纱|跟拍|摄影师|宴席|wedding/i],
    [/买车|摇号|车牌|新能源指标|购车/i],
    [/python|venv|pip|virtualenv|虚拟环境|依赖冲突/i],
    [/房租|租金|押金|退租|保证金|lease|deposit/i],
    [/合同|报价|王总|455|预算|协议/i],
    [/猫|疫苗|驱虫|宠物|cat|vaccination/i],
    [/失眠|睡眠|作息|褪黑素|insomnia/i]
  ];

  const encode = (text: string): Float32Array => {
    const vec = new Float32Array(dims);
    let matched = false;
    concepts.forEach((patterns, idx) => {
      for (const re of patterns) {
        if (re.test(text)) {
          vec[idx] += 1.0;
          vec[idx + 8] += 0.5;
          matched = true;
        }
      }
    });
    if (!matched) {
      // Deterministic tiny hash fallback so unrelated docs stay orthogonal
      let h = 2166136261;
      for (let i = 0; i < text.length; i += 1) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      vec[Math.abs(h) % dims] = 0.25;
    }
    let norm = 0;
    for (let i = 0; i < dims; i += 1) norm += vec[i] * vec[i];
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < dims; i += 1) vec[i] /= norm;
    return vec;
  };

  return {
    id: `mock:${preset.id}:${dims}`,
    repoId: preset.repoId,
    dims,
    maxLength: preset.maxLength,
    isLoaded: () => loaded,
    async ensureReady(onProgress) {
      onProgress?.({ status: 'download', progress: 50, file: 'model.onnx' });
      onProgress?.({ status: 'ready', progress: 100 });
      loaded = true;
    },
    async embedQuery(query) {
      loaded = true;
      return encode(query);
    },
    async embedDocuments(items) {
      loaded = true;
      return items.map((item) =>
        encode(`${item.title} ${item.headingPath ?? ''} ${item.text}`)
      );
    },
    dispose() {
      loaded = false;
    }
  };
}

describe('KB L0 Upgrades: Intl.Segmenter, Cross-Chunk Recall, Source-Aware Chunking & V1->V2 Migration', () => {
  it('resolves no-space Chinese compound queries, English Porter stems, cross-chunk AND, and L0 synonyms', async () => {
    const spaceDir = await makeTempSpace();
    const kb = createKnowledgeBase(spaceDir);
    try {
      const filler = '例行沟通记录：按双周节奏评审交付物并归档版本变更日志。'.repeat(26);
      const up = await kb.upsertDocuments([
        {
          connectorId: 'email-imap',
          sourceType: 'email',
          externalId: 'boss-long-1',
          title: '年度合作对接备忘',
          author: '王总 <wang@example.com>',
          occurredAt: '2026-04-01T10:00:00Z',
          content: `发件人：王总\n\n第一阶段由王总牵头确认项目范围。\n\n${filler}\n\n最终报价金额确认为 455 万元，请安排签署。\n\n-----Original Message-----\nOn 2026-03-01 someone wrote:\n重复引用噪声关键词：旧版过期废弃价格 999 万。`
        },
        {
          connectorId: 'local-docs',
          sourceType: 'obsidian-note',
          externalId: 'budget-review.md',
          title: 'Q2 季度计划',
          occurredAt: '2026-04-02T10:00:00Z',
          content: '# 2026规划\n\n## Q2预算\n\n本季度针对研发云资源预算进行了深度复盘，整体节约 28%。'
        },
        {
          connectorId: 'local-docs',
          sourceType: 'local-markdown',
          externalId: 'deploy-guide.md',
          title: 'Automated Deployment & SchemaMigration Notes',
          occurredAt: '2026-04-03T10:00:00Z',
          content: 'Zero-downtime deployment pipelines run automated database migrations safely.'
        },
        {
          connectorId: 'local-docs',
          sourceType: 'obsidian-note',
          externalId: 'rent-memo.md',
          title: '朝阳区房屋租赁合同',
          occurredAt: '2026-04-04T10:00:00Z',
          content: '每月租金 6800 元，提前 30 天通知房东结清水电费后退还保证金。'
        }
      ]);

      // 1. No-space Chinese compound + cross-chunk AND ("王总" in chunk 0, "报价" in last chunk)
      const compoundCrossChunk = await kb.search({ query: '王总报价' });
      expect(compoundCrossChunk.total).toBeGreaterThanOrEqual(1);
      expect(compoundCrossChunk.hits[0].docId).toBe(up.docIds[0]);

      // 2. No-space compound "预算复盘" matches "预算进行了深度复盘"
      const budgetRes = await kb.search({ query: '预算复盘' });
      expect(budgetRes.total).toBeGreaterThanOrEqual(1);
      expect(budgetRes.hits[0].docId).toBe(up.docIds[1]);

      // 3. Email quoted reply tail was stripped during chunking (so stale noise isn't indexed)
      //    while canonical .md on disk remains 100% lossless!
      const staleQuoteSearch = await kb.search({ query: '旧版过期废弃价格' });
      expect(staleQuoteSearch.total).toBe(0);
      const rawEmailDoc = await kb.getDocument(up.docIds[0]);
      expect(rawEmailDoc?.content).toContain('旧版过期废弃价格');

      // 4. English Porter stemming & camelCase splitting
      const deployRes = await kb.search({ query: 'deploy' });
      expect(deployRes.hits.map((h) => h.docId)).toContain(up.docIds[2]);
      const migrateRes = await kb.search({ query: 'migrate' });
      expect(migrateRes.hits.map((h) => h.docId)).toContain(up.docIds[2]);

      // 5. L0 bilingual synonym bridge ("房租押金怎么退" -> "租金...保证金")
      const rentRes = await kb.search({ query: '房租押金怎么退' });
      expect(rentRes.total).toBeGreaterThanOrEqual(1);
      expect(rentRes.hits[0].docId).toBe(up.docIds[3]);
      expect(rentRes.hits[0].matchType).toBe('synonym');

      // 6. Single-document deletion cleans DB, FTS, and canonical file
      const del = await kb.deleteDocuments([up.docIds[3]]);
      expect(del.deletedDocuments).toBe(1);
      expect(del.deletedFiles).toBe(1);
      expect(await kb.getDocument(up.docIds[3])).toBeNull();
    } finally {
      kb.close();
    }
  });

  it('preserves Markdown heading breadcrumbs, table/CSV headers across split chunks, and agent-logs head+tail conclusions', () => {
    // 1. Heading breadcrumbs + Markdown table header repetition
    const tableRows = Array.from(
      { length: 28 },
      (_, i) => `| 项目模块-${i + 1} | 负责人-${i + 1} | 预算 ${(i + 1) * 10} 万元 |`
    ).join('\n');
    const md = `# 2026规划\n\n## Q2预算\n\n### 明细表\n\n| 模块 | 负责人 | 预算金额 |\n| --- | --- | --- |\n${tableRows}`;
    const chunks = chunkDocumentText(md, { maxChunkChars: 420, targetChunkChars: 340 });

    expect(chunks.length).toBeGreaterThanOrEqual(3);
    const tableChunks = chunks.filter((c) => c.rawText.includes('项目模块-'));
    expect(tableChunks.length).toBeGreaterThanOrEqual(2);
    for (const tc of tableChunks) {
      expect(tc.heading).toBe('明细表');
      expect(tc.headingPath).toBe('2026规划 > Q2预算 > 明细表');
      expect(tc.rawText).toContain('| 模块 | 负责人 | 预算金额 |');
    }

    // 2. Agent-logs head + tail preservation on long 44-turn session
    const longJsonlLines: string[] = [];
    for (let i = 1; i <= 22; i += 1) {
      longJsonlLines.push(
        JSON.stringify({
          role: 'user',
          content: i === 1
            ? '初始核心诉求：排查线上知识库并发锁超时问题。'
            : i === 22
              ? '请总结最终根因与修复上线结论。'
              : `中间排障步骤第 ${i} 轮：检查 WAL 日志与锁粒度细节。`
        })
      );
      longJsonlLines.push(
        JSON.stringify({
          role: 'assistant',
          content: i === 22
            ? '最终结论：已改为单事务批量写入并开启 WAL，压测零超时且通过全量回归。'
            : `第 ${i} 轮中间分析结果：继续定位慢查询与并发连接状态。`
        })
      );
    }

    const parsed = parseAgentSessionBuffer(
      '/home/u/.codex/sessions/long-debug.jsonl',
      Buffer.from(longJsonlLines.join('\n'), 'utf-8')
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.content).toContain('初始核心诉求：排查线上知识库并发锁超时问题');
    expect(parsed!.content).toContain('最终结论：已改为单事务批量写入并开启 WAL');
    expect(parsed!.content).toContain('保留开头诉求与最终结论');
  });

  it('transparently upgrades legacy v1 SQLite KB index to v2 without data loss', async () => {
    const spaceDir = await makeTempSpace();
    const kbDir = path.join(spaceDir, 'kb');
    await fs.mkdir(kbDir, { recursive: true });
    const dbPath = path.join(kbDir, 'index.sqlite');

    // Seed a legacy v1 SQLite DB directly
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE kb_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE documents (
        id TEXT PRIMARY KEY, connector_id TEXT NOT NULL, source_type TEXT NOT NULL,
        external_id TEXT NOT NULL, title TEXT NOT NULL, author TEXT,
        participants_json TEXT NOT NULL DEFAULT '[]', occurred_at TEXT NOT NULL,
        synced_at TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]',
        source_url TEXT, canonical_path TEXT NOT NULL, content_hash TEXT NOT NULL,
        meta_json TEXT NOT NULL DEFAULT '{}', UNIQUE(connector_id, external_id)
      );
      CREATE TABLE chunks (
        id TEXT PRIMARY KEY, doc_id TEXT NOT NULL, chunk_index INTEGER NOT NULL,
        heading TEXT, raw_text TEXT NOT NULL, char_count INTEGER NOT NULL,
        token_estimate INTEGER NOT NULL
      );
      CREATE VIRTUAL TABLE chunks_fts USING fts5(chunk_id UNINDEXED, doc_id UNINDEXED, title_tokens, body_tokens);
      INSERT INTO kb_meta VALUES ('schema_version', '1'), ('tokenizer_version', 'cjk-bigram-v1');
      INSERT INTO documents VALUES (
        'doc-legacy0000000001', 'local-docs', 'local-markdown', 'legacy.md',
        '历史遗留预算报告', '徐工', '[]', '2026-01-15T00:00:00.000Z',
        '2026-01-15T00:00:00.000Z', '["预算"]', NULL,
        'kb/sources/local-docs/2026-01/doc-legacy0000000001.md', 'hash-legacy', '{}'
      );
      INSERT INTO chunks VALUES (
        'doc-legacy0000000001#c0', 'doc-legacy0000000001', 0, '预算复盘',
        '去年预算执行后做了完整复盘并优化了 automated deployment 流程。', 34, 24
      );
    `);
    legacyDb.close();

    // Opening with v2 KB must auto-migrate FTS5 tables & backfill transparently
    const kb = createKnowledgeBase(spaceDir);
    try {
      const res1 = await kb.search({ query: '预算复盘' });
      expect(res1.total).toBe(1);
      expect(res1.hits[0].docId).toBe('doc-legacy0000000001');

      const res2 = await kb.search({ query: 'deploy' });
      expect(res2.total).toBe(1);
      expect(res2.hits[0].docId).toBe('doc-legacy0000000001');
    } finally {
      kb.close();
    }
  });
});

describe('KB L1 Dual-Track Local Semantic Engine, Quantization & Hybrid RRF + HTTP/MCP Integration', () => {
  it.each([
    [12, 6, 'embeddinggemma-300m'],
    [32, 4, 'bge-base-zh'],
    [8, 8, 'bge-base-zh'],
    [6, 4, 'bge-base-zh'],
    [4, 8, 'bge-small-zh'],
    [16, 2, 'bge-small-zh'],
    [0, 0, 'bge-small-zh']
  ] as const)('recommends a local model for %i GB and %i CPU threads', (memoryGB, cpuThreads, expected) => {
    expect(recommendSemanticPreset({ memoryGB, cpuThreads })).toBe(expected);
  });

  it('keeps the hardware recommendation read-only and respects saved choices without a timestamp', async () => {
    const spaceDir = await makeTempSpace();
    const kb = createKnowledgeBase(spaceDir);
    try {
      const initial = await kb.getSemanticStatus();
      expect(initial.configured).toBe(false);
      expect(initial.presetId).toBe(recommendSemanticPreset(initial.hardware));
      expect(initial.presets.filter((p) => p.recommended).map((p) => p.id)).toEqual([initial.presetId]);
      const file = resolveSemanticConfigPath(spaceDir);
      await expect(fs.access(file)).rejects.toThrow();

      const other = initial.presets.find((preset) => !preset.recommended)!;
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, JSON.stringify({ enabled: false, presetId: other.id }));
      const saved = await kb.getSemanticStatus();
      expect(saved).toMatchObject({ enabled: false, configured: true, presetId: other.id });
      expect(saved.presets).toEqual(initial.presets);
    } finally {
      kb.close();
    }
  });

  it('defers setup on an empty KB and indexes sources imported during the first batch', async () => {
    const spaceDir = await makeTempSpace();
    let start!: () => void;
    let resume!: () => void;
    const started = new Promise<void>((resolve) => { start = resolve; });
    const gate = new Promise<void>((resolve) => { resume = resolve; });
    const factory = vi.fn((preset: KbSemanticModelPreset) => {
      const provider = createMockSemanticProvider(preset);
      return {
        ...provider,
        async embedDocuments(items: Parameters<KbEmbeddingProvider['embedDocuments']>[0]) {
          start();
          await gate;
          return provider.embedDocuments(items);
        }
      };
    });
    const kb = createKnowledgeBase(spaceDir, { embeddingProviderFactory: factory });
    const ingest = (connectorId: string) => kb.upsertDocuments([{
      connectorId, sourceType: 'local-markdown', externalId: 'notes.md',
      title: '笔记', content: '下周三和团队核对预算', occurredAt: '2026-04-10T10:00:00Z'
    }]);
    try {
      await kb.configureSemantic({ enabled: true }, { autoIndex: false });
      expect(factory).not.toHaveBeenCalled();
      await ingest('local-docs');
      await started;
      await ingest('agent-logs');
      resume();
      await vi.waitFor(async () => {
        expect(await kb.getSemanticStatus()).toMatchObject({
          state: 'ready', totalChunks: 2, embeddedChunks: 2, pendingChunks: 0
        });
      });
      expect(factory).toHaveBeenCalledTimes(1);
    } finally {
      resume();
      kb.close();
    }
  });

  it('tracks partial coverage, model mismatch and reuse across web and MCP engines', async () => {
    const spaceDir = await makeTempSpace();
    const factory = (preset: KbSemanticModelPreset) => ({
      ...createMockSemanticProvider(preset),
      id: `${preset.id}:${preset.dtype}:${preset.dims}`
    });
    const kb = createKnowledgeBase(spaceDir, { embeddingProviderFactory: factory });
    const reader = createKnowledgeBase(spaceDir, { embeddingProviderFactory: factory });
    const query = { query: '看牙医' };
    try {
      await kb.upsertDocuments(['a', 'b', 'c'].map((name) => ({
        connectorId: 'local-docs', sourceType: 'local-markdown', externalId: name + '.md',
        title: name, content: '下周去口腔门诊复查', occurredAt: '2026-04-10T10:00:00Z'
      })));
      await kb.configureSemantic({ enabled: true, presetId: 'bge-base-zh' }, { autoIndex: false });
      expect(await reader.search(query)).toMatchObject({ mode: 'lexical', semanticReason: 'not-indexed' });
      await kb.indexSemanticPending({ maxChunks: 1 });
      expect(await kb.getSemanticStatus()).toMatchObject({
        state: 'idle', embeddedChunks: 1, pendingChunks: 2, coveragePercent: 33
      });
      expect(await reader.search(query)).toMatchObject({
        mode: 'hybrid', semanticModelId: 'bge-base-zh:q8:768',
        semanticCoverage: { embeddedChunks: 1, totalChunks: 3 }
      });
      expect((await reader.getSemanticStatus()).state).toBe('idle');
      await kb.indexSemanticPending();
      expect((await reader.getSemanticStatus()).state).toBe('ready');

      await kb.configureSemantic({ presetId: 'embeddinggemma-300m' }, { autoIndex: false });
      expect(await reader.getSemanticStatus()).toMatchObject({
        state: 'idle', embeddedChunks: 0, pendingChunks: 3, modelLoaded: false,
        otherIndex: { modelId: 'bge-base-zh:q8:768', embeddedChunks: 3 }
      });
      expect(await reader.search(query)).toMatchObject({ mode: 'lexical', semanticReason: 'not-indexed' });
      const before = (await kb.getSemanticStatus()).otherIndex;
      expect(before?.embeddedChunks).toBe(3);
      const reused = await kb.configureSemantic({ presetId: 'bge-base-zh' }, { waitForIndex: true });
      expect(reused).toMatchObject({ state: 'ready', pendingChunks: 0, embeddedChunks: 3 });
      expect((await reader.search(query)).mode).toBe('hybrid');
      expect((await reader.getSemanticStatus()).state).toBe('ready');
    } finally {
      reader.close();
      kb.close();
    }
  });

  it('ignores superseded model batches and reports a broken embedding batch without looping', async () => {
    const spaceDir = await makeTempSpace();
    let resume!: () => void;
    let start!: () => void;
    const gate = new Promise<void>((resolve) => { resume = resolve; });
    const started = new Promise<void>((resolve) => { start = resolve; });
    const kb = createKnowledgeBase(spaceDir, {
      embeddingProviderFactory(preset) {
        const provider = createMockSemanticProvider(preset);
        return {
          ...provider,
          async embedDocuments(items) {
            if (preset.id === 'bge-small-zh') return [];
            start();
            await gate;
            return provider.embedDocuments(items);
          }
        };
      }
    });
    try {
      await kb.upsertDocuments([{
        connectorId: 'local-docs', sourceType: 'local-markdown', externalId: 'note.md',
        title: '安排', content: '下周去口腔门诊复查', occurredAt: '2026-04-10T10:00:00Z'
      }]);
      await kb.configureSemantic({ enabled: true, presetId: 'bge-base-zh' });
      await started;
      await kb.configureSemantic({ presetId: 'bge-small-zh' });
      resume();
      await vi.waitFor(async () => {
        expect(await kb.getSemanticStatus()).toMatchObject({
          state: 'error', embeddedChunks: 0, pendingChunks: 1, lastError: '模型返回的向量不完整，请重试'
        });
      });
      expect((await kb.getSemanticStatus()).otherIndex).toBeUndefined();
    } finally {
      resume();
      kb.close();
    }
  });

  it('tracks download bytes -> loading -> indexing -> ready without premature 100% and handles model-error fallback', async () => {
    const spaceDir = await makeTempSpace();
    let failQuery = false;
    const snapshots: Array<{
      state: string;
      downloadProgress?: number;
      downloadFile?: string;
      downloadLoadedBytes?: number;
      downloadTotalBytes?: number;
      coveragePercent: number;
      pendingChunks: number;
    }> = [];
    let releaseDownload!: () => void;
    const downloadGate = new Promise<void>((resolve) => { releaseDownload = resolve; });
    let downloadStarted!: () => void;
    const onDownloadStart = new Promise<void>((resolve) => { downloadStarted = resolve; });

    const kb = createKnowledgeBase(spaceDir, {
      onSemanticStatusChange(s) {
        snapshots.push({
          state: s.state,
          downloadProgress: s.downloadProgress,
          downloadFile: s.downloadFile,
          downloadLoadedBytes: s.downloadLoadedBytes,
          downloadTotalBytes: s.downloadTotalBytes,
          coveragePercent: s.coveragePercent,
          pendingChunks: s.pendingChunks
        });
      },
      embeddingProviderFactory(preset) {
        const base = createMockSemanticProvider(preset);
        let ready = false;
        return {
          ...base,
          id: `${preset.id}:${preset.dtype}:${preset.dims}`,
          isLoaded: () => ready,
          async ensureReady(onProgress) {
            onProgress?.({
              status: 'progress',
              progress: 45,
              file: 'onnx/model_quantized.onnx',
              loadedBytes: 45 * 1024 * 1024,
              totalBytes: 100 * 1024 * 1024
            });
            downloadStarted();
            await downloadGate;
            onProgress?.({ status: 'ready', progress: 100 });
            ready = true;
          },
          async embedQuery(query) {
            if (failQuery) throw new Error('ONNX runtime crashed');
            return base.embedQuery(query);
          }
        };
      }
    });

    try {
      // Seed 101 chunks (docs) so 100/101 = 99.009% stays strictly 99% (never 100% until last chunk lands)
      await kb.upsertDocuments(
        Array.from({ length: 101 }, (_, i) => ({
          connectorId: 'local-docs',
          sourceType: 'local-markdown',
          externalId: `doc-${i}.md`,
          title: `口腔复查记录 ${i}`,
          content: i === 0 ? '下周二上午到口腔门诊复诊处理智齿。' : `日常记录编号 ${i} 归档备忘。`,
          occurredAt: '2026-04-10T10:00:00Z'
        }))
      );

      await kb.configureSemantic({ enabled: true, presetId: 'bge-base-zh' }, { autoIndex: false });
      const idxPromise = kb.indexSemanticPending({ maxChunks: 100, batchSize: 50 });
      await onDownloadStart;

      // Status mid-download shows bytes + progress, and concurrent search must not reset downloadProgress to 0
      const midDownload = await kb.getSemanticStatus();
      expect(midDownload).toMatchObject({
        state: 'downloading',
        downloadProgress: 45,
        downloadLoadedBytes: 45 * 1024 * 1024,
        downloadTotalBytes: 100 * 1024 * 1024,
        coveragePercent: 0
      });
      // Even if a concurrent search runs mid-download (after 1 chunk is indexed in a separate pass),
      // calling indexPending() again while downloading reuses the in-flight readyPromise without resetting progress.
      const dupPromise = kb.indexSemanticPending({ maxChunks: 100, batchSize: 50 });
      expect((await kb.getSemanticStatus()).downloadProgress).toBe(45);

      releaseDownload();
      await Promise.all([idxPromise, dupPromise]);

      // Saw downloading -> loading (with cleared file/bytes) -> indexing -> idle (NOT ready while 1 chunk pending!)
      expect(snapshots.some((s) => s.state === 'downloading' && s.downloadProgress === 45 && s.downloadLoadedBytes === 45 * 1024 * 1024)).toBe(true);
      expect(snapshots.some((s) => s.state === 'loading' && s.downloadProgress === 100 && s.downloadFile === undefined && s.downloadLoadedBytes === undefined)).toBe(true);
      expect(snapshots.some((s) => s.state === 'indexing')).toBe(true);

      const almostDone = await kb.getSemanticStatus();
      expect(almostDone).toMatchObject({
        state: 'idle',
        embeddedChunks: 100,
        totalChunks: 101,
        pendingChunks: 1,
        coveragePercent: 99
      });

      // Finish the final 1 chunk -> now reaches 100% and ready
      await kb.indexSemanticPending();
      expect(await kb.getSemanticStatus()).toMatchObject({
        state: 'ready',
        embeddedChunks: 101,
        pendingChunks: 0,
        coveragePercent: 100
      });

      // When provider fails during search, gracefully falls back to lexical and reports model-error
      failQuery = true;
      const fallback = await kb.search({ query: '看牙医' });
      expect(fallback).toMatchObject({
        mode: 'lexical',
        semanticActive: false,
        semanticReason: 'model-error'
      });
    } finally {
      releaseDownload();
      kb.close();
    }
  });

  it('detaches abandoned download/indexing when switching back to a complete model so late completion never overwrites ready state', async () => {
    const spaceDir = await makeTempSpace();
    let releaseGemma!: () => void;
    let gemmaStarted!: () => void;
    const gemmaGate = new Promise<void>((resolve) => { releaseGemma = resolve; });
    const onGemmaStart = new Promise<void>((resolve) => { gemmaStarted = resolve; });
    let bgeEmbedCalls = 0;

    const kb = createKnowledgeBase(spaceDir, {
      embeddingProviderFactory(preset) {
        const base = createMockSemanticProvider(preset);
        return {
          ...base,
          id: `${preset.id}:${preset.dtype}:${preset.dims}`,
          async embedDocuments(items) {
            if (preset.id === 'embeddinggemma-300m') {
              gemmaStarted();
              await gemmaGate;
              return base.embedDocuments(items);
            }
            bgeEmbedCalls += 1;
            return base.embedDocuments(items);
          }
        };
      }
    });

    try {
      await kb.upsertDocuments(['x', 'y', 'z'].map((name) => ({
        connectorId: 'local-docs',
        sourceType: 'local-markdown',
        externalId: `${name}.md`,
        title: name,
        content: '下周去口腔门诊复查',
        occurredAt: '2026-04-10T10:00:00Z'
      })));

      // 1. Build complete BGE Base ZH index (3 chunks)
      await kb.configureSemantic({ enabled: true, presetId: 'bge-base-zh' }, { waitForIndex: true });
      expect(bgeEmbedCalls).toBe(1);

      // 2. Switch to EmbeddingGemma (blocks mid-embedding while BGE vectors remain in SQLite)
      await kb.configureSemantic({ presetId: 'embeddinggemma-300m' });
      await onGemmaStart;
      expect(await kb.getSemanticStatus()).toMatchObject({
        presetId: 'embeddinggemma-300m',
        state: 'indexing',
        embeddedChunks: 0,
        pendingChunks: 3,
        otherIndex: { modelId: 'bge-base-zh:q8:768', embeddedChunks: 3 }
      });

      // 3. Immediately switch back to BGE Base ZH while Gemma is still stuck — must NOT wait on Gemma and must NOT recompute!
      const switchedBack = await kb.configureSemantic({ presetId: 'bge-base-zh' }, { waitForIndex: true });
      expect(switchedBack).toMatchObject({
        presetId: 'bge-base-zh',
        state: 'ready',
        embeddedChunks: 3,
        pendingChunks: 0,
        coveragePercent: 100
      });
      expect(bgeEmbedCalls).toBe(1); // Zero recomputation!

      // 4. Abandoned Gemma job finally finishes later -> must NOT overwrite BGE vectors or ready state
      releaseGemma();
      await new Promise((r) => setTimeout(r, 30));
      expect(await kb.getSemanticStatus()).toMatchObject({
        presetId: 'bge-base-zh',
        state: 'ready',
        embeddedChunks: 3,
        pendingChunks: 0,
        lastError: null
      });
      expect((await kb.search({ query: '看牙医' })).mode).toBe('hybrid');
    } finally {
      releaseGemma();
      kb.close();
    }
  });

  it('quantizes unit vectors to Int8 with <0.005 max cosine error', () => {
    const dim = 512;
    const makeUnit = (seed: number): Float32Array => {
      const v = new Float32Array(dim);
      let s = seed;
      let norm = 0;
      for (let i = 0; i < dim; i += 1) {
        s = (s * 1664525 + 1013904223) >>> 0;
        v[i] = (s / 0xffffffff) * 2 - 1;
        norm += v[i] * v[i];
      }
      norm = Math.sqrt(norm);
      for (let i = 0; i < dim; i += 1) v[i] /= norm;
      return v;
    };

    const q = makeUnit(42);
    const d = makeUnit(99);
    let exactDot = 0;
    for (let i = 0; i < dim; i += 1) exactDot += q[i] * d[i];

    const { bytes, scale } = quantizeVectorInt8(d);
    expect(bytes.byteLength).toBe(dim);
    const quantDot = dotProductInt8(q, bytes, scale);
    expect(Math.abs(exactDot - quantDot)).toBeLessThan(0.005);
  });

  it('defaults to zero-pollution L0, enables L1 hybrid RRF seamlessly, and finds out-of-dictionary semantic matches', async () => {
    const spaceDir = await makeTempSpace();
    const kb = createKnowledgeBase(spaceDir, {
      embeddingProviderFactory: (preset) => createMockSemanticProvider(preset)
    });

    try {
      // Zero-pollution check: status read must NOT create index.sqlite or semantic-config.json
      const initialStatus = await kb.getSemanticStatus();
      expect(initialStatus.enabled).toBe(false);
      expect(initialStatus.state).toBe('disabled');
      expect(initialStatus.presets).toHaveLength(3);
      expect(initialStatus.presets[0].id).toBe('embeddinggemma-300m');
      await expect(fs.access(kb.dbPath)).rejects.toThrow();

      const up = await kb.upsertDocuments([
        {
          connectorId: 'local-docs',
          sourceType: 'obsidian-note',
          externalId: 'dental.md',
          title: '口腔科根管治疗与智齿拔除复诊记录',
          occurredAt: '2026-04-05T10:00:00Z',
          content: '右下阻生智齿引发蛀牙感染，医生建议消炎后下周二上午到口腔门诊处理。'
        },
        {
          connectorId: 'local-docs',
          sourceType: 'obsidian-note',
          externalId: 'wedding.md',
          title: '秋季草坪婚纱宴席筹备清单',
          occurredAt: '2026-04-06T10:00:00Z',
          content: '已确认婚礼当日双机位跟拍摄影师和晚宴司仪档期。'
        },
        {
          connectorId: 'local-docs',
          sourceType: 'obsidian-note',
          externalId: 'car-plate.md',
          title: '家庭新能源车牌摇号指标进度',
          occurredAt: '2026-04-07T10:00:00Z',
          content: '今年家庭积分排位靠前，预计 5 月下旬可拿到购车指标。'
        },
        {
          connectorId: 'agent-logs',
          sourceType: 'agent-session',
          externalId: 'py-venv.md',
          title: '解决 pip virtualenv 依赖冲突',
          occurredAt: '2026-04-08T10:00:00Z',
          content: '重建干净的 Python 虚拟环境后依赖安装恢复正常。'
        }
      ]);

      // In pure L0, out-of-dictionary paraphrase "牙疼看牙医" has no literal token overlap with dental.md
      const l0Res = await kb.search({ query: '牙疼看牙医' });
      expect(l0Res.mode).toBe('lexical');
      expect(l0Res.semanticActive).toBe(false);
      expect(l0Res.semanticReason).toBe('disabled');
      expect(l0Res.total).toBe(0);

      // Enable L1 semantic search & wait for indexing
      const enabledStatus = await kb.configureSemantic(
        { enabled: true, presetId: 'embeddinggemma-300m', mirror: 'modelscope' },
        { waitForIndex: true }
      );
      expect(enabledStatus.enabled).toBe(true);
      expect(enabledStatus.state).toBe('ready');
      expect(enabledStatus.embeddedChunks).toBe(4);
      expect(enabledStatus.coveragePercent).toBe(100);

      // Now hybrid search finds out-of-dictionary semantic matches immediately!
      const dentalHybrid = await kb.search({ query: '牙疼看牙医' });
      expect(dentalHybrid.mode).toBe('hybrid');
      expect(dentalHybrid.semanticActive).toBe(true);
      expect(dentalHybrid.hits[0].docId).toBe(up.docIds[0]);
      expect(dentalHybrid.hits[0].matchType).toBe('semantic');

      // Query matching BOTH lexical & semantic produces `matchType: 'hybrid'`
      const bothMatch = await kb.search({ query: '婚礼跟拍' });
      expect(bothMatch.mode).toBe('hybrid');
      expect(bothMatch.hits[0].docId).toBe(up.docIds[1]);
      expect(bothMatch.hits[0].matchType).toBe('hybrid');

      // Explicit mode='lexical' bypasses semantic layer cleanly
      const lexicalOnly = await kb.search({ query: '牙疼看牙医', mode: 'lexical' });
      expect(lexicalOnly.mode).toBe('lexical');
      expect(lexicalOnly.semanticActive).toBe(false);
      expect(lexicalOnly.semanticReason).toBe('lexical-only');
      expect(lexicalOnly.semanticModelId).toBeUndefined();
      expect(lexicalOnly.total).toBe(0);

      // Metadata filtering applies to semantic search too
      const filtered = await kb.search({
        query: '牙疼看牙医',
        connectorIds: ['agent-logs']
      });
      expect(filtered.hits).toHaveLength(0);
      expect(filtered).toMatchObject({
        mode: 'lexical', semanticReason: 'no-match', semanticModelId: enabledStatus.activeModelId
      });
      expect(await kb.search({ query: '牙疼看牙医', connectorIds: ['agent-logs'], mode: 'semantic' }))
        .toMatchObject({ mode: 'semantic', semanticActive: true, total: 0 });

      // Switching preset triggers clean re-embedding under the new model ID
      const switched = await kb.configureSemantic(
        { presetId: 'bge-small-zh' },
        { waitForIndex: true }
      );
      expect(switched.presetId).toBe('bge-small-zh');
      expect(switched.embeddedChunks).toBe(4);
      expect(switched.activeModelId).toContain('bge-small-zh');

      // Disabling L1 cleanly returns to L0 without losing docs
      const disabled = await kb.configureSemantic({ enabled: false });
      expect(disabled.enabled).toBe(false);
      expect(disabled.state).toBe('disabled');
      const afterDisable = await kb.search({ query: '婚礼跟拍' });
      expect(afterDisable.mode).toBe('lexical');
      expect(afterDisable.hits[0].docId).toBe(up.docIds[1]);
    } finally {
      kb.close();
    }
  });

  it('exposes /api/kb/semantic/* HTTP endpoints and MCP kb_search mode cleanly', async () => {
    const spaceDir = await makeTempSpace('czero-kb-http-');
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      disableUpdaterBackground: true,
      kbEmbeddingProviderFactory: (preset) => createMockSemanticProvider(preset)
    });

    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      await server.kb.upsertDocuments([
        {
          connectorId: 'local-docs',
          sourceType: 'obsidian-note',
          externalId: 'tooth.md',
          title: '口腔科蛀牙与根管复诊',
          occurredAt: '2026-04-10T10:00:00Z',
          content: '智齿发炎需要到口腔门诊处理。'
        }
      ]);

      // 1. GET /api/kb/semantic/status (default disabled)
      const statusRes = await fetch(`${baseUrl}/api/kb/semantic/status`);
      expect(statusRes.status).toBe(200);
      const statusJson = (await statusRes.json()) as {
        ok: boolean;
        enabled: boolean;
        presets: unknown[];
      };
      expect(statusJson.ok).toBe(true);
      expect(statusJson.enabled).toBe(false);
      expect(statusJson.presets).toHaveLength(3);

      // 2. POST /api/kb/semantic/config -> enable + waitForIndex
      const cfgRes = await fetch(`${baseUrl}/api/kb/semantic/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          presetId: 'embeddinggemma-300m',
          mirror: 'modelscope',
          waitForIndex: true
        })
      });
      expect(cfgRes.status).toBe(200);
      const cfgJson = (await cfgRes.json()) as {
        ok: boolean;
        enabled: boolean;
        state: string;
        embeddedChunks: number;
      };
      expect(cfgJson.ok).toBe(true);
      expect(cfgJson.enabled).toBe(true);
      expect(cfgJson.state).toBe('ready');
      expect(cfgJson.embeddedChunks).toBe(1);

      // 3. GET /api/kb/search finds semantic hit via HTTP
      const searchRes = await fetch(
        `${baseUrl}/api/kb/search?q=${encodeURIComponent('牙疼看牙医')}&mode=auto`
      );
      expect(searchRes.status).toBe(200);
      const searchJson = (await searchRes.json()) as {
        mode: string;
        semanticActive: boolean;
        hits: Array<{ title: string; matchType?: string }>;
      };
      expect(searchJson.mode).toBe('hybrid');
      expect(searchJson.semanticActive).toBe(true);
      expect(searchJson.hits[0].title).toContain('口腔科');

      // 4. POST /api/kb/semantic/index with wait=true
      const idxRes = await fetch(`${baseUrl}/api/kb/semantic/index`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ forceRebuild: true, wait: true })
      });
      expect(idxRes.status).toBe(200);
      const idxJson = (await idxRes.json()) as { ok: boolean; result: { embedded: number } };
      expect(idxJson.ok).toBe(true);
      expect(idxJson.result.embedded).toBe(1);

      // 5. MCP searchKnowledgeBase supports mode='lexical' cleanly
      const mcpCtx = createMcpStoreContext({
        repoRoot: server.repoRoot,
        spaceDir
      });
      try {
        const mcpRes = await searchKnowledgeBase(mcpCtx, {
          query: '口腔科',
          mode: 'lexical'
        });
        expect(mcpRes.ok).toBe(true);
        expect(mcpRes.mode).toBe('lexical');
        expect(mcpRes.semanticReason).toBe('lexical-only');
        expect((mcpRes.hits as unknown[]).length).toBe(1);
      } finally {
        mcpCtx.close?.();
      }
    } finally {
      await server.close();
    }
  });
});
