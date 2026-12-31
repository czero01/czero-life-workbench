// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { KnowledgeExplorer } from '../core/web/src/components/KnowledgeExplorer.js';
import type { KbSearchHit, KbSemanticStatus, KbStats, StoredDocument } from '../core/web/src/types/v2.js';

const originalFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function makeSemanticStatus(overrides?: Partial<KbSemanticStatus>): KbSemanticStatus {
  return {
    hardware: { memoryGB: 8, cpuThreads: 4 },
    enabled: false,
    presetId: 'embeddinggemma-300m',
    mirror: 'auto',
    autoIndexOnSync: true,
    excludedConnectors: [],
    state: 'disabled',
    modelCached: false,
    modelLoaded: false,
    embeddedChunks: 0,
    totalChunks: 12,
    pendingChunks: 12,
    coveragePercent: 0,
    activeModelId: 'embeddinggemma-300m:q4:512',
    activeDims: 512,
    cacheDir: '/tmp/models',
    lastIndexedAt: null,
    lastError: null,
    presets: [
      {
        id: 'embeddinggemma-300m',
        name: 'EmbeddingGemma 300M',
        badge: '中英双语旗舰',
        repoId: 'onnx-community/embeddinggemma-300m-ONNX',
        dtype: 'q4',
        dims: 512,
        maxLength: 768,
        downloadSizeMb: 188,
        ramDeltaMb: 480,
        avgQueryMs: 7,
        languages: '中文 / 英文 / 100+ 跨语言',
        description: '中英跨语言与近义词检索综合最强。',
        hardwareHint: '推荐 8GB+ 内存笔记本'
      },
      {
        id: 'bge-base-zh',
        name: 'BGE Base ZH v1.5',
        recommended: true,
        badge: '中文高速均衡',
        repoId: 'Xenova/bge-base-zh-v1.5',
        dtype: 'q8',
        dims: 768,
        maxLength: 512,
        downloadSizeMb: 98,
        ramDeltaMb: 300,
        avgQueryMs: 5,
        languages: '中文专精',
        description: '中文语境极速高准。',
        hardwareHint: '8GB 办公本'
      },
      {
        id: 'bge-small-zh',
        name: 'BGE Small ZH v1.5',
        badge: '23MB 极速超轻',
        repoId: 'Xenova/bge-small-zh-v1.5',
        dtype: 'q8',
        dims: 512,
        maxLength: 512,
        downloadSizeMb: 23,
        ramDeltaMb: 130,
        avgQueryMs: 1,
        languages: '中文轻量',
        description: '23MB 极速下载。',
        hardwareHint: '老旧低配机'
      }
    ],
    ...overrides
  };
}

describe('KnowledgeExplorer Dual-Track Local Semantic Search UI', () => {
  const sampleStats: KbStats = {
    totalDocuments: 2,
    totalChunks: 12,
    indexSizeBytes: 8192,
    lastSyncedAt: new Date().toISOString(),
    lastOccurredAt: new Date().toISOString(),
    byConnector: [{ connectorId: 'local-docs', documentCount: 2, chunkCount: 12, lastSyncedAt: null }],
    bySourceType: [{ sourceType: 'obsidian-note', documentCount: 2 }]
  };

  const sampleDoc: StoredDocument = {
    id: 'doc-rent-1',
    connectorId: 'local-docs',
    sourceType: 'obsidian-note',
    externalId: 'rent.md',
    title: '朝阳区两居室房屋租赁合同',
    author: '我',
    participants: [],
    tags: ['租房'],
    occurredAt: new Date().toISOString(),
    syncedAt: new Date().toISOString(),
    canonicalPath: 'kb/sources/local-docs/2026-04/doc-rent-1.md',
    contentHash: 'h1',
    meta: {},
    chunkCount: 2
  };

  const hybridHit: KbSearchHit = {
    chunkId: 'doc-rent-1#c0',
    docId: 'doc-rent-1',
    chunkIndex: 0,
    connectorId: 'local-docs',
    sourceType: 'obsidian-note',
    title: '朝阳区两居室房屋租赁合同',
    author: '我',
    participants: [],
    occurredAt: new Date().toISOString(),
    tags: ['租房'],
    canonicalPath: 'kb/sources/local-docs/2026-04/doc-rent-1.md',
    snippet: '每月<mark>租金</mark> 6800 元，提前 30 天退租退还<mark>保证金</mark>。',
    rawText: '每月租金 6800 元，提前 30 天退租退还保证金。',
    matchedTerms: ['租金', '保证金'],
    matchType: 'hybrid',
    score: 48.2
  };

  it('toggles dual-track semantic mode, switches presets, reflects live SSE progress, and displays hybrid search indicators', async () => {
    let currentSemantic = makeSemanticStatus();
    const configPayloads: unknown[] = [];
    const searchUrls: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/kb/stats')) {
        return new Response(JSON.stringify(sampleStats), { status: 200 });
      }
      if (url.includes('/api/kb/semantic/status')) {
        return new Response(JSON.stringify({ ok: true, status: currentSemantic }), { status: 200 });
      }
      if (url.includes('/api/kb/semantic/config')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        configPayloads.push(body);
        currentSemantic = makeSemanticStatus({
          ...currentSemantic,
          enabled: typeof body.enabled === 'boolean' ? body.enabled : currentSemantic.enabled,
          presetId: (body.presetId as KbSemanticStatus['presetId']) ?? currentSemantic.presetId,
          state: (body.enabled ?? currentSemantic.enabled) ? 'ready' : 'disabled',
          modelCached: true,
          embeddedChunks: (body.enabled ?? currentSemantic.enabled) ? 12 : 0,
          pendingChunks: (body.enabled ?? currentSemantic.enabled) ? 0 : 12,
          coveragePercent: (body.enabled ?? currentSemantic.enabled) ? 100 : 0
        });
        return new Response(JSON.stringify({ ok: true, status: currentSemantic }), { status: 200 });
      }
      if (url.includes('/api/kb/recent')) {
        return new Response(JSON.stringify({ documents: [sampleDoc], total: 1 }), { status: 200 });
      }
      if (url.includes('/api/kb/search')) {
        searchUrls.push(url);
        const isLexical = url.includes('mode=lexical');
        return new Response(
          JSON.stringify({
            query: '房租押金',
            total: 1,
            tookMs: 6,
            mode: isLexical ? 'lexical' : 'hybrid',
            semanticActive: !isLexical,
            ...(isLexical ? { semanticReason: 'lexical-only' } : {
              semanticModelId: 'bge-base-zh:q8:768',
              semanticCoverage: { embeddedChunks: 12, totalChunks: 12 }
            }),
            hits: [isLexical ? { ...hybridHit, matchType: 'synonym' } : hybridHit]
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    render(<KnowledgeExplorer sseTick={0} onOpenDoc={vi.fn()} onAskInChat={vi.fn()} />);

    // Panel is collapsed by default; trigger pill is visible
    const triggerBtn = await screen.findByRole('button', { name: '本地语义检索设置' });
    expect(screen.queryByRole('region', { name: '本地语义检索设置' })).toBeNull();

    // Open semantic panel
    fireEvent.click(triggerBtn);
    const panel = await screen.findByRole('region', { name: '本地语义检索设置' });
    expect(within(panel).getByText('EmbeddingGemma 300M')).toBeTruthy();
    expect(within(panel).getByText('BGE Base ZH v1.5（本机推荐）')).toBeTruthy();
    expect(within(panel).getByText('BGE Small ZH v1.5')).toBeTruthy();

    // Toggle switch ON -> calls POST /api/kb/semantic/config
    fireEvent.click(within(panel).getByRole('switch', { name: '开启本地语义混合检索' }));
    await waitFor(() => {
      expect(configPayloads).toContainEqual(expect.objectContaining({ enabled: true }));
      expect(triggerBtn.textContent).toContain('语义混合 · 就绪');
    });

    // Switch preset -> calls POST /api/kb/semantic/config with presetId
    fireEvent.click(within(panel).getByRole('radio', { name: /BGE Base ZH v1.5/ }));
    await waitFor(() => {
      expect(configPayloads).toContainEqual(expect.objectContaining({ presetId: 'bge-base-zh' }));
    });

    // An empty space can have a saved model without any vectors or downloads yet.
    act(() => {
      window.dispatchEvent(new CustomEvent('czero:kb-semantic-updated', {
        detail: { enabled: true, state: 'idle', totalChunks: 0, embeddedChunks: 0, pendingChunks: 0 }
      }));
    });
    expect(triggerBtn.textContent).toContain('待导入');
    expect(within(panel).getByText(/等待导入资料/)).toBeTruthy();

    // Dispatch live SSE progress event -> pill updates immediately
    act(() => {
      window.dispatchEvent(
        new CustomEvent('czero:kb-semantic-updated', {
          detail: {
            enabled: true,
            state: 'downloading',
            downloadProgress: 64,
            downloadFile: 'onnx/model_q4.onnx'
          }
        })
      );
    });
    expect(triggerBtn.textContent).toContain('下载模型 64%');
    const model = within(panel).getByRole('progressbar', { name: '模型下载' });
    const vectors = within(panel).getByRole('progressbar', { name: '语义向量' });
    expect(model.getAttribute('aria-valuenow')).toBe('64');
    expect(vectors.getAttribute('aria-valuenow')).toBe('0');

    const update = (detail: Partial<KbSemanticStatus>) => act(() => {
      window.dispatchEvent(new CustomEvent('czero:kb-semantic-updated', { detail }));
    });
    update({
      state: 'indexing', modelCached: true, embeddedChunks: 6, totalChunks: 12,
      pendingChunks: 6, indexingProgress: { done: 2, total: 8 }, coveragePercent: 50
    });
    expect(model.getAttribute('aria-valuenow')).toBe('100');
    expect(vectors.getAttribute('aria-valuenow')).toBe('50');
    expect(within(panel).getByText(/已建 6 \/ 12 段.*剩余 6 段.*本次已处理 2 \/ 8 段/)).toBeTruthy();
    expect(within(panel).getByText(/已建好的段落可参与/)).toBeTruthy();
    fireEvent.click(triggerBtn);
    expect(screen.getByText('构建中 50%')).toBeTruthy();
    update({ state: 'error', lastError: '处理失败' });
    expect(screen.getByRole('alert').textContent).toContain('处理失败');
    expect(screen.getByRole('button', { name: '补全 6 段向量' })).toBeTruthy();
    update({
      state: 'idle', lastError: null, embeddedChunks: 0, pendingChunks: 12, coveragePercent: 0,
      otherIndex: { modelId: 'embeddinggemma-300m:q4:512', embeddedChunks: 12 }
    });
    expect(screen.getByText(/已有 12 段向量属于 EmbeddingGemma 300M/)).toBeTruthy();
    expect(screen.getByText(/当前仅支持关键词检索/)).toBeTruthy();
    expect(triggerBtn.textContent).toContain('向量尚未建立');
    fireEvent.click(screen.getByRole('button', { name: '切回 EmbeddingGemma 300M' }));
    await waitFor(() => expect(configPayloads).toContainEqual({
      presetId: 'embeddinggemma-300m', autoIndex: true
    }));
    await waitFor(() => expect(triggerBtn.textContent).toContain('就绪'));
    fireEvent.click(triggerBtn);

    // Return to ready via SSE event and perform search
    act(() => {
      window.dispatchEvent(
        new CustomEvent('czero:kb-semantic-updated', {
          detail: {
            enabled: true,
            state: 'ready',
            embeddedChunks: 12,
            totalChunks: 12,
            pendingChunks: 0,
            coveragePercent: 100
          }
        })
      );
    });

    expect(screen.getByText('已建好 100%')).toBeTruthy();
    const input = screen.getByLabelText('搜索本地知识库');
    fireEvent.change(input, { target: { value: '房租押金' } });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));

    await waitFor(() => {
      expect(screen.getByText('语义混合')).toBeTruthy();
      expect(screen.getByText('本次检索').parentElement?.textContent).toContain('BGE Base ZH v1.5');
      expect(screen.getByText('语义+词法')).toBeTruthy();
    });

    const firstRequestCount = searchUrls.length;
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    await waitFor(() => expect(searchUrls.length).toBeGreaterThan(firstRequestCount));
    await screen.findByText('语义混合');

    // Switch search mode to 精确词法 -> sends mode=lexical
    fireEvent.click(screen.getByRole('button', { name: '精确词法' }));
    await waitFor(() => {
      expect(searchUrls.some((u) => u.includes('mode=lexical'))).toBe(true);
      expect(screen.getByText('近义扩展')).toBeTruthy();
      expect(screen.getByText('仅关键词')).toBeTruthy();
      expect(screen.getByText('本次检索').parentElement?.textContent).not.toContain('BGE Base');
    });
  });

  it('shows byte download progress -> loading state -> strict 99% cap, one-click switch back during mismatch/active job, and transparent fallback reasons', async () => {
    let currentSemantic = makeSemanticStatus({
      enabled: true,
      presetId: 'embeddinggemma-300m',
      state: 'idle',
      modelCached: true,
      modelLoaded: false,
      embeddedChunks: 0,
      totalChunks: 18243,
      pendingChunks: 18243,
      coveragePercent: 0,
      otherIndex: { modelId: 'bge-base-zh:q8:768', embeddedChunks: 18243 }
    });
    const configPayloads: unknown[] = [];
    let nextSearchResponse: Record<string, unknown> = {
      query: '牙医',
      total: 0,
      tookMs: 4,
      mode: 'lexical',
      semanticActive: false,
      semanticReason: 'not-indexed',
      hits: []
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/kb/stats')) {
        return new Response(JSON.stringify({ ...sampleStats, totalChunks: 18243 }), { status: 200 });
      }
      if (url.includes('/api/kb/semantic/status')) {
        return new Response(JSON.stringify({ ok: true, status: currentSemantic }), { status: 200 });
      }
      if (url.includes('/api/kb/semantic/config')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        configPayloads.push(body);
        if (body.presetId === 'bge-base-zh') {
          currentSemantic = makeSemanticStatus({
            ...currentSemantic,
            enabled: true,
            presetId: 'bge-base-zh',
            state: 'ready',
            modelCached: true,
            modelLoaded: true,
            embeddedChunks: 18243,
            totalChunks: 18243,
            pendingChunks: 0,
            coveragePercent: 100,
            otherIndex: undefined,
            activeModelId: 'bge-base-zh:q8:768'
          });
        }
        return new Response(JSON.stringify({ ok: true, status: currentSemantic }), { status: 200 });
      }
      if (url.includes('/api/kb/recent')) {
        return new Response(JSON.stringify({ documents: [sampleDoc], total: 1 }), { status: 200 });
      }
      if (url.includes('/api/kb/search')) {
        return new Response(JSON.stringify(nextSearchResponse), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    render(<KnowledgeExplorer sseTick={0} onOpenDoc={vi.fn()} onAskInChat={vi.fn()} />);

    // 1. Model mismatch (0 / 18,243 EmbeddingGemma vs 18,243 BGE Base ZH): NEVER falsely reports ready
    const triggerBtn = await screen.findByRole('button', { name: '本地语义检索设置' });
    await waitFor(() => {
      expect(triggerBtn.textContent).toContain('向量尚未建立');
      expect(triggerBtn.textContent).not.toContain('就绪');
    });
    expect(screen.getByText(/已建 0 \/ 18,243 段 · 剩余 18,243 段/)).toBeTruthy();
    expect(screen.getByText(/已有 18,243 段向量属于 BGE Base ZH v1\.5，切回该模型可直接复用/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '补全 18,243 段向量' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '切回 BGE Base ZH v1.5' })).toBeTruthy();

    // 2. Download progress with bytes -> loading state (bar stays 100% even if modelCached is false) -> 99% cap while 1 chunk pending
    const dispatch = (detail: Partial<KbSemanticStatus>) =>
      act(() => {
        window.dispatchEvent(new CustomEvent('czero:kb-semantic-updated', { detail }));
      });

    dispatch({
      enabled: true,
      state: 'downloading',
      modelCached: false,
      downloadProgress: 52,
      downloadFile: 'onnx/model_q4.onnx_data',
      downloadLoadedBytes: 98 * 1024 * 1024,
      downloadTotalBytes: 188 * 1024 * 1024,
      otherIndex: { modelId: 'bge-base-zh:q8:768', embeddedChunks: 18243 }
    });
    expect(screen.getByText(/98\.0 MB \/ 188 MB/)).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: '模型下载' }).getAttribute('aria-valuenow')).toBe('52');
    // One-click switch back remains accessible even mid-download!
    expect(screen.getByRole('button', { name: '切回 BGE Base ZH v1.5' })).toBeTruthy();

    dispatch({
      enabled: true,
      state: 'loading',
      modelCached: false,
      downloadProgress: 100,
      downloadFile: undefined,
      downloadLoadedBytes: undefined,
      downloadTotalBytes: undefined,
      otherIndex: { modelId: 'bge-base-zh:q8:768', embeddedChunks: 18243 }
    });
    expect(screen.getByText('已下载 · 加载中')).toBeTruthy();
    expect(screen.getByRole('progressbar', { name: '模型下载' }).getAttribute('aria-valuenow')).toBe('100');

    dispatch({
      enabled: true,
      state: 'indexing',
      modelCached: true,
      embeddedChunks: 18242,
      totalChunks: 18243,
      pendingChunks: 1,
      coveragePercent: 99,
      indexingProgress: { done: 18242, total: 18243 },
      otherIndex: undefined
    });
    expect(triggerBtn.textContent).toContain('构建向量 99%');
    expect(triggerBtn.textContent).not.toContain('100%');
    expect(screen.getByRole('progressbar', { name: '语义向量' }).getAttribute('aria-valuenow')).toBe('99');
    expect(screen.getByText(/已建 18,242 \/ 18,243 段 · 剩余 1 段/)).toBeTruthy();

    // 3. Switch back to BGE Base ZH via one-click button -> instantly reuses all 18,243 vectors
    dispatch({
      enabled: true,
      state: 'idle',
      embeddedChunks: 0,
      totalChunks: 18243,
      pendingChunks: 18243,
      coveragePercent: 0,
      otherIndex: { modelId: 'bge-base-zh:q8:768', embeddedChunks: 18243 }
    });
    fireEvent.click(screen.getByRole('button', { name: '切回 BGE Base ZH v1.5' }));
    await waitFor(() => {
      expect(configPayloads).toContainEqual({ presetId: 'bge-base-zh', autoIndex: true });
      expect(triggerBtn.textContent).toContain('语义混合 · 就绪 100%');
    });

    // 4. Verify transparent retrieval reasons in KnowledgeExplorer search bar: not-indexed, no-match, model-error
    const input = screen.getByLabelText('搜索本地知识库');
    fireEvent.change(input, { target: { value: '牙医' } });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    await waitFor(() => {
      const info = screen.getByText('本次检索').parentElement?.textContent ?? '';
      expect(info).toContain('仅关键词');
      expect(info).toContain('当前模型还没有可用向量');
    });

    nextSearchResponse = {
      query: '牙医',
      total: 1,
      tookMs: 5,
      mode: 'lexical',
      semanticActive: false,
      semanticReason: 'no-match',
      semanticModelId: 'bge-base-zh:q8:768',
      semanticCoverage: { embeddedChunks: 5000, totalChunks: 18243 },
      hits: [hybridHit]
    };
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    await waitFor(() => {
      const info = screen.getByText('本次检索').parentElement?.textContent ?? '';
      expect(info).toContain('关键词结果');
      expect(info).toContain('BGE Base ZH v1.5');
      expect(info).toContain('已查询向量，未命中相关段落');
      expect(info).toContain('向量覆盖 5,000 / 18,243 段');
    });

    nextSearchResponse = {
      query: '牙医',
      total: 0,
      tookMs: 3,
      mode: 'lexical',
      semanticActive: false,
      semanticReason: 'model-error',
      hits: []
    };
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));
    await waitFor(() => {
      const info = screen.getByText('本次检索').parentElement?.textContent ?? '';
      expect(info).toContain('仅关键词');
      expect(info).toContain('本地模型调用失败');
    });
  });
});
