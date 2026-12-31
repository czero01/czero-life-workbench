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

    const input = screen.getByLabelText('搜索本地知识库');
    fireEvent.change(input, { target: { value: '房租押金' } });
    fireEvent.click(screen.getByRole('button', { name: '搜索' }));

    await waitFor(() => {
      expect(screen.getByText('语义混合')).toBeTruthy();
      expect(screen.getByText('语义+词法')).toBeTruthy();
    });

    // Switch search mode to 精确词法 -> sends mode=lexical
    fireEvent.click(screen.getByRole('button', { name: '精确词法' }));
    await waitFor(() => {
      expect(searchUrls.some((u) => u.includes('mode=lexical'))).toBe(true);
      expect(screen.getByText('近义扩展')).toBeTruthy();
    });
  });
});
