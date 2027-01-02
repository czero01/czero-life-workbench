import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { atomicWriteJson, resolveAddonsDir, resolveSafeChild } from '../schema/paths.js';
import type { SqliteKbStore } from './sqlite-store.js';
import { applyMaxChunksPerDoc } from './sqlite-store.js';
import { extractSearchPlan } from './tokenizer.js';
import {
  type KbEmbeddingDocumentItem,
  type KbEmbeddingProgressEvent,
  type KbEmbeddingProvider,
  type KbSearchHit,
  type KbSemanticConfig,
  type KbSemanticConfigPatch,
  KbSemanticConfigPatchSchema,
  KbSemanticConfigSchema,
  type KbSemanticIndexResult,
  type KbSemanticModelPreset,
  type KbSemanticStatus,
  type ParsedKbSearchQuery,
  type SemanticEngineState,
  type SemanticMirrorMode,
  type SemanticPresetId
} from './types.js';

export interface InternalPresetSpec extends KbSemanticModelPreset {
  kind: 'embeddinggemma' | 'bge';
  pooling?: 'cls' | 'mean';
  minSimilarity: number;
  requiredCacheFileHint: string;
  formatQuery: (query: string) => string;
  formatDocument: (item: { title: string; headingPath?: string; text: string }) => string;
}

// The CPU model runs on the workbench host, which may differ from the browser device.
function detectSemanticHardware(): KbSemanticStatus['hardware'] {
  try {
    const limit = process.constrainedMemory();
    const memory = Math.min(os.totalmem(), limit > 0 ? limit : Infinity);
    return { memoryGB: Math.round(memory / 2 ** 30), cpuThreads: os.availableParallelism() };
  } catch {
    return { memoryGB: 0, cpuThreads: 0 };
  }
}

export function recommendSemanticPreset({
  memoryGB, cpuThreads
}: KbSemanticStatus['hardware']): SemanticPresetId {
  // Leave headroom for other apps during the first bulk import.
  if (memoryGB >= 12 && cpuThreads >= 6) return 'embeddinggemma-300m';
  if (memoryGB >= 6 && cpuThreads >= 4) return 'bge-base-zh';
  return 'bge-small-zh';
}

const semanticHardware = detectSemanticHardware();
const recommendedPresetId = recommendSemanticPreset(semanticHardware);

export const SEMANTIC_MODEL_PRESETS: readonly InternalPresetSpec[] = [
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
    description: 'Google 开源端侧最强轻量语义模型，中英跨语言与近义词检索实测 Top-1 100%，支持标题+正文联合编码。',
    hardwareHint: '适合内存和 CPU 资源充足、需要跨语言检索的电脑',
    kind: 'embeddinggemma',
    minSimilarity: 0.26,
    requiredCacheFileHint: 'onnx/model_q4.onnx',
    formatQuery: (query: string) => `task: search result | query: ${query}`,
    formatDocument: (item) => {
      const title = [item.title, item.headingPath].filter(Boolean).join(' · ') || 'none';
      return `title: ${title} | text: ${item.text}`;
    }
  },
  {
    id: 'bge-base-zh',
    name: 'BGE Base ZH v1.5',
    badge: '中文高速均衡',
    repoId: 'Xenova/bge-base-zh-v1.5',
    dtype: 'q8',
    dims: 768,
    maxLength: 512,
    downloadSizeMb: 98,
    ramDeltaMb: 300,
    avgQueryMs: 5,
    languages: '中文专精（兼顾英文）',
    description: '智源研究院开源中文检索标杆模型，体量仅 98MB、批量入库速度快 2.5 倍，中文近义词准确率极高。',
    hardwareHint: '适合 8GB 内存办公本或以中文知识为主的用户',
    kind: 'bge',
    pooling: 'cls',
    minSimilarity: 0.34,
    requiredCacheFileHint: 'onnx/model_quantized.onnx',
    formatQuery: (query: string) => `为这个句子生成表示以用于检索相关文章：${query}`,
    formatDocument: (item) => {
      const header = [item.title, item.headingPath].filter(Boolean).join(' · ');
      return header ? `${header}\n${item.text}` : item.text;
    }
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
    description: '仅 23MB 极速下载、单次查询 ~1ms、几乎无内存压力，兼顾老旧设备流畅度与基础中文语义召回。',
    hardwareHint: '适合老旧电脑、低配内存或弱网环境',
    kind: 'bge',
    pooling: 'cls',
    minSimilarity: 0.34,
    requiredCacheFileHint: 'onnx/model_quantized.onnx',
    formatQuery: (query: string) => `为这个句子生成表示以用于检索相关文章：${query}`,
    formatDocument: (item) => {
      const header = [item.title, item.headingPath].filter(Boolean).join(' · ');
      return header ? `${header}\n${item.text}` : item.text;
    }
  }
] as const;

export function getSemanticPresetSpec(presetId: SemanticPresetId): InternalPresetSpec {
  return (
    SEMANTIC_MODEL_PRESETS.find((p) => p.id === presetId) ?? SEMANTIC_MODEL_PRESETS[0]
  );
}

export function listPublicSemanticPresets(): KbSemanticModelPreset[] {
  return SEMANTIC_MODEL_PRESETS.map(
    ({
      id,
      name,
      badge,
      repoId,
      dtype,
      dims,
      maxLength,
      downloadSizeMb,
      ramDeltaMb,
      avgQueryMs,
      languages,
      description,
      hardwareHint
    }) => ({
      id,
      name,
      badge,
      ...(id === recommendedPresetId ? { recommended: true } : {}),
      repoId,
      dtype,
      dims,
      maxLength,
      downloadSizeMb,
      ramDeltaMb,
      avgQueryMs,
      languages,
      description,
      hardwareHint
    })
  );
}

export function resolveModelCacheDir(overrideDir?: string): string {
  if (overrideDir && overrideDir.trim()) {
    return path.resolve(overrideDir.trim());
  }
  const envDir = process.env.CZERO_MODEL_CACHE_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }
  return path.join(os.homedir(), '.czero', 'models');
}

export function resolveSemanticConfigPath(spaceDir: string): string {
  return resolveSafeChild(spaceDir, 'kb', 'semantic-config.json');
}

export function readSemanticConfigSync(spaceDir: string): KbSemanticConfig {
  const cfgPath = resolveSemanticConfigPath(spaceDir);
  try {
    if (!fsSync.existsSync(cfgPath)) {
      return KbSemanticConfigSchema.parse({ presetId: recommendedPresetId });
    }
    const raw = fsSync.readFileSync(cfgPath, 'utf-8');
    return KbSemanticConfigSchema.parse(JSON.parse(raw));
  } catch {
    return KbSemanticConfigSchema.parse({ presetId: recommendedPresetId });
  }
}

export async function writeSemanticConfig(
  spaceDir: string,
  config: KbSemanticConfig
): Promise<KbSemanticConfig> {
  const cfgPath = resolveSemanticConfigPath(spaceDir);
  const validated = KbSemanticConfigSchema.parse({
    ...config,
    updatedAt: new Date().toISOString()
  });
  await atomicWriteJson(cfgPath, validated);
  return validated;
}

export function isModelCachedLocally(cacheDir: string, preset: InternalPresetSpec): boolean {
  const modelDir = path.join(cacheDir, ...preset.repoId.split('/'));
  const files = ['config.json', 'tokenizer.json', 'tokenizer_config.json', preset.requiredCacheFileHint];
  if (preset.kind === 'embeddinggemma') files.push(`${preset.requiredCacheFileHint}_data`);
  try {
    return files.every((file) => fsSync.statSync(path.join(modelDir, file)).size > 0);
  } catch {
    return false;
  }
}

interface MirrorEndpoint {
  name: string;
  remoteHost: string;
  remotePathTemplate: string;
}

const MIRROR_ENDPOINTS: Record<Exclude<SemanticMirrorMode, 'auto'>, MirrorEndpoint> = {
  modelscope: {
    name: 'modelscope',
    remoteHost: 'https://www.modelscope.cn/models/',
    remotePathTemplate: '{model}/resolve/master/'
  },
  huggingface: {
    name: 'huggingface',
    remoteHost: 'https://huggingface.co/',
    remotePathTemplate: '{model}/resolve/{revision}/'
  },
  'hf-mirror': {
    name: 'hf-mirror',
    remoteHost: 'https://hf-mirror.com/',
    remotePathTemplate: '{model}/resolve/{revision}/'
  }
};

async function probeMirrorEndpoint(
  endpoint: MirrorEndpoint,
  repoId: string,
  timeoutMs = 4500
): Promise<boolean> {
  const resolvedPath = endpoint.remotePathTemplate
    .replace('{model}', repoId)
    .replace('{revision}', 'main');
  const probeUrl = `${endpoint.remoteHost}${resolvedPath}config.json`;
  try {
    const res = await fetch(probeUrl, {
      method: 'HEAD',
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (res.ok || res.status === 301 || res.status === 302) {
      return true;
    }
    // Some CDN mirrors reject HEAD; try small GET range
    const getRes = await fetch(probeUrl, {
      method: 'GET',
      headers: { Range: 'bytes=0-63' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    return getRes.ok || getRes.status === 206;
  } catch {
    return false;
  }
}

async function resolveDownloadMirrors(
  mirror: SemanticMirrorMode,
  repoId: string
): Promise<MirrorEndpoint[]> {
  if (mirror !== 'auto') {
    const primary = MIRROR_ENDPOINTS[mirror];
    const fallbacks = Object.values(MIRROR_ENDPOINTS).filter((m) => m.name !== primary.name);
    return [primary, ...fallbacks];
  }

  // Race ModelScope (fast China CDN) vs HuggingFace (fast global CDN) with hf-mirror fallback
  const [msOk, hfOk] = await Promise.all([
    probeMirrorEndpoint(MIRROR_ENDPOINTS.modelscope, repoId, 4000),
    probeMirrorEndpoint(MIRROR_ENDPOINTS.huggingface, repoId, 4000)
  ]);

  if (msOk && !hfOk) {
    return [MIRROR_ENDPOINTS.modelscope, MIRROR_ENDPOINTS['hf-mirror'], MIRROR_ENDPOINTS.huggingface];
  }
  if (hfOk && !msOk) {
    return [MIRROR_ENDPOINTS.huggingface, MIRROR_ENDPOINTS.modelscope, MIRROR_ENDPOINTS['hf-mirror']];
  }
  return [MIRROR_ENDPOINTS.modelscope, MIRROR_ENDPOINTS.huggingface, MIRROR_ENDPOINTS['hf-mirror']];
}

function normalizeAndTruncateVector(raw: ArrayLike<number>, targetDims: number): Float32Array {
  const n = targetDims > 0 && targetDims < raw.length ? targetDims : raw.length;
  const out = new Float32Array(n);
  let sumSq = 0;
  for (let i = 0; i < n; i += 1) {
    const v = Number(raw[i]) || 0;
    out[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 1e-12) {
    const inv = 1 / norm;
    for (let i = 0; i < n; i += 1) {
      out[i] *= inv;
    }
  }
  return out;
}

/**
 * Dynamically loads `@huggingface/transformers` from either the desktop on-demand
 * `addons/semantic-onnx/` directory or the local repository `node_modules/`.
 */
export async function loadTransformersRuntime(
  addonsDir?: string
): Promise<typeof import('@huggingface/transformers')> {
  const resolvedAddons = addonsDir ?? resolveAddonsDir();
  const addonPkgJson = path.join(
    resolvedAddons,
    'semantic-onnx',
    'node_modules',
    '@huggingface',
    'transformers',
    'package.json'
  );
  if (fsSync.existsSync(addonPkgJson)) {
    try {
      const req = createRequire(addonPkgJson);
      const resolvedEntry = req.resolve('@huggingface/transformers');
      return (await import(
        /* @vite-ignore */ pathToFileURL(resolvedEntry).href
      )) as typeof import('@huggingface/transformers');
    } catch {
      // Fall through to standard resolution
    }
  }

  try {
    return await import('@huggingface/transformers');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `尚未安装本地语义向量检索扩展包（semantic-onnx），请先在知识库设置中点击按需下载，或继续使用内置 SQLite FTS5 极速词法检索。（底层详情：${detail}）`
    );
  }
}

/**
 * Creates a lazy-loaded local ONNX embedding provider powered by `@huggingface/transformers`
 * + `onnxruntime-node` (CPU). Never imports ONNX until `ensureReady()` is invoked.
 */
export function createOnnxEmbeddingProvider(
  preset: InternalPresetSpec,
  options: { cacheDir: string; mirror: SemanticMirrorMode; addonsDir?: string }
): KbEmbeddingProvider {
  let embedFn: ((texts: string[]) => Promise<Float32Array[]>) | null = null;
  let loadPromise: Promise<void> | null = null;
  let disposed = false;

  const loadWithMirror = async (
    endpoint: MirrorEndpoint | null,
    onProgress?: (event: KbEmbeddingProgressEvent) => void
  ): Promise<void> => {
    const transformers = await loadTransformersRuntime(options.addonsDir);
    const { AutoModel, AutoTokenizer, env, pipeline } = transformers;

    await fs.mkdir(options.cacheDir, { recursive: true });
    env.cacheDir = options.cacheDir;
    env.allowLocalModels = true;
    env.allowRemoteModels = endpoint !== null;

    if (endpoint) {
      env.remoteHost = endpoint.remoteHost;
      env.remotePathTemplate = endpoint.remotePathTemplate;
    }

    let hasTotal = false;
    let readyEmitted = false;
    const progressCallback = (info: Record<string, unknown>) => {
      // Transformers also emits "download" while reading files from disk.
      if (!onProgress || !endpoint) return;
      const status = typeof info.status === 'string' ? info.status : undefined;
      const file = typeof info.file === 'string' ? info.file : undefined;
      if (status === 'done') {
        // Enter loading state as soon as all required weights are on disk, before ONNX session init.
        if (!readyEmitted && isModelCachedLocally(options.cacheDir, preset)) {
          readyEmitted = true;
          onProgress({ progress: 100, status: 'ready' });
        }
        return;
      }
      if (status === 'ready') {
        if (readyEmitted) return;
        readyEmitted = true;
        onProgress({ progress: 100, status: 'ready' });
        return;
      }
      if (status === 'progress_total') {
        // Aggregate totals are best-effort. Until they include the actual weights,
        // label progress as belonging to the individual tokenizer/config file.
        const weights = preset.requiredCacheFileHint + (preset.kind === 'embeddinggemma' ? '_data' : '');
        const files = info.files as Record<string, { total?: number }> | undefined;
        if (!files?.[weights]?.total) return;
        hasTotal = true;
      } else if (hasTotal && (status === 'progress' || status === 'download')) {
        return;
      }
      const loadedBytes =
        typeof info.loaded === 'number' && Number.isFinite(info.loaded) && info.loaded >= 0
          ? Math.round(info.loaded)
          : undefined;
      const totalBytes =
        typeof info.total === 'number' && Number.isFinite(info.total) && info.total > 0
          ? Math.round(info.total)
          : undefined;
      let progress = 0;
      if (typeof info.progress === 'number' && Number.isFinite(info.progress)) {
        progress = Math.max(0, Math.min(100, Math.floor(info.progress)));
      } else if (loadedBytes !== undefined && totalBytes !== undefined) {
        progress = Math.max(0, Math.min(100, Math.floor((loadedBytes / totalBytes) * 100)));
      }
      onProgress({
        progress,
        file,
        status: status === 'progress_total' ? 'progress' : status,
        ...(loadedBytes !== undefined ? { loadedBytes } : {}),
        ...(totalBytes !== undefined ? { totalBytes } : {})
      });
    };

    if (preset.kind === 'embeddinggemma') {
      const tokenizer = await AutoTokenizer.from_pretrained(preset.repoId, {
        progress_callback: progressCallback
      });
      const model = await AutoModel.from_pretrained(preset.repoId, {
        dtype: preset.dtype,
        progress_callback: progressCallback
      });
      embedFn = async (texts: string[]) => {
        if (texts.length === 0) return [];
        const inputs = await tokenizer(texts, {
          padding: true,
          truncation: true,
          max_length: preset.maxLength
        });
        const output = (await model(inputs)) as { sentence_embedding?: { tolist: () => number[][] } };
        const rows = output.sentence_embedding?.tolist() ?? [];
        return rows.map((row) => normalizeAndTruncateVector(row, preset.dims));
      };
    } else {
      const extractor = await pipeline('feature-extraction', preset.repoId, {
        dtype: preset.dtype,
        progress_callback: progressCallback
      });
      embedFn = async (texts: string[]) => {
        if (texts.length === 0) return [];
        const output = (await extractor(texts, {
          pooling: preset.pooling ?? 'cls',
          normalize: true
        })) as { tolist: () => number[][] };
        const rows = output.tolist();
        return rows.map((row) => normalizeAndTruncateVector(row, preset.dims));
      };
    }
  };

  return {
    id: `${preset.id}:${preset.dtype}:${preset.dims}`,
    repoId: preset.repoId,
    dims: preset.dims,
    maxLength: preset.maxLength,

    isLoaded(): boolean {
      return embedFn !== null && !disposed;
    },

    async ensureReady(onProgress?: (event: KbEmbeddingProgressEvent) => void): Promise<void> {
      if (embedFn && !disposed) return;
      if (loadPromise) return loadPromise;

      loadPromise = (async () => {
        // Fast offline path: if model weights are already cached on disk, skip remote network entirely
        if (isModelCachedLocally(options.cacheDir, preset)) {
          try {
            await loadWithMirror(null, onProgress);
            return;
          } catch {
            // Incomplete cache; fall through to remote mirror download
          }
        }

        const endpoints = await resolveDownloadMirrors(options.mirror, preset.repoId);
        let lastErr: unknown = null;
        for (const endpoint of endpoints) {
          try {
            await loadWithMirror(endpoint, onProgress);
            return;
          } catch (err) {
            lastErr = err;
          }
        }
        throw lastErr instanceof Error
          ? lastErr
          : new Error(`无法下载本地语义模型 ${preset.repoId}：${String(lastErr)}`);
      })();

      try {
        await loadPromise;
      } finally {
        loadPromise = null;
      }
    },

    async embedQuery(query: string): Promise<Float32Array> {
      if (!embedFn) {
        await this.ensureReady();
      }
      const formatted = preset.formatQuery(query.trim());
      const [vec] = await embedFn!([formatted]);
      if (!vec) {
        throw new Error(`Embedding model ${preset.id} returned empty query vector.`);
      }
      return vec;
    },

    async embedDocuments(
      items: Array<{ title: string; headingPath?: string; text: string }>
    ): Promise<Float32Array[]> {
      if (items.length === 0) return [];
      if (!embedFn) {
        await this.ensureReady();
      }
      const formatted = items.map((item) => preset.formatDocument(item));
      return embedFn!(formatted);
    },

    dispose(): void {
      disposed = true;
      embedFn = null;
    }
  };
}

/**
 * Reciprocal Rank Fusion (RRF) blending L0 lexical hits and L1 dense semantic hits.
 * - Items confirmed by BOTH engines get `matchType: 'hybrid'` and strong combined score.
 * - High-confidence semantic hits surface cleanly even when literal lexical recall missed completely.
 * - Exact keyword hits retain dominance on IDs / numbers / rare proper nouns where semantic scores are weak.
 */
export function fuseHybridHits(
  lexicalHits: KbSearchHit[],
  semanticHits: KbSearchHit[],
  options?: {
    k?: number;
    maxChunksPerDoc?: number;
    limit?: number;
    offset?: number;
  }
): { total: number; hits: KbSearchHit[] } {
  const k = options?.k ?? 42;

  interface Entry {
    hit: KbSearchHit;
    rrfScore: number;
    hasLexical: boolean;
    hasSemantic: boolean;
    lexicalScore?: number;
    semanticScore?: number;
  }

  const merged = new Map<string, Entry>();

  // Top semantic similarity baseline to scale semantic contribution cleanly
  const topSemSim = semanticHits.length > 0 ? semanticHits[0].semanticScore ?? semanticHits[0].score : 0;

  lexicalHits.forEach((hit, rankIdx) => {
    const isExactLexical = hit.matchType !== 'synonym';
    const lexWeight = isExactLexical ? 1.0 : 0.42;
    const contrib = lexWeight / (k + rankIdx + 1);
    merged.set(hit.chunkId, {
      hit: { ...hit },
      rrfScore: contrib,
      hasLexical: isExactLexical,
      hasSemantic: false,
      lexicalScore: hit.lexicalScore ?? hit.score
    });
  });

  semanticHits.forEach((hit, rankIdx) => {
    const sim = hit.semanticScore ?? hit.score;
    // Scale semantic weight smoothly by cosine similarity so strong neural matches lead cleanly
    const qualityBoost = sim >= 0.55 ? 1.35 : sim >= 0.42 ? 1.15 : 0.85;
    const simBonus = topSemSim > 0 ? Math.max(0, sim - 0.3) * 0.045 : 0;
    const contrib = qualityBoost / (k + rankIdx + 1) + simBonus;

    const existing = merged.get(hit.chunkId);
    if (existing) {
      existing.rrfScore += contrib;
      existing.hasSemantic = true;
      existing.semanticScore = sim;
    } else {
      merged.set(hit.chunkId, {
        hit: { ...hit },
        rrfScore: contrib,
        hasLexical: false,
        hasSemantic: true,
        semanticScore: sim
      });
    }
  });

  const fused: KbSearchHit[] = Array.from(merged.values()).map((entry) => {
    const matchType =
      entry.hasLexical && entry.hasSemantic
        ? 'hybrid'
        : entry.hasSemantic
          ? 'semantic'
          : entry.hit.matchType ?? 'lexical';

    // Scale RRF score to human-friendly ~0..100 range while preserving strict ordering
    const displayScore = Number((entry.rrfScore * 1000).toFixed(4));
    return {
      ...entry.hit,
      score: displayScore,
      matchType,
      ...(entry.lexicalScore !== undefined ? { lexicalScore: entry.lexicalScore } : {}),
      ...(entry.semanticScore !== undefined ? { semanticScore: entry.semanticScore } : {})
    };
  });

  fused.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.occurredAt.localeCompare(a.occurredAt);
  });

  const capped = applyMaxChunksPerDoc(fused, options?.maxChunksPerDoc);
  const offset = options?.offset ?? 0;
  const limit = options?.limit ?? 10;
  return {
    total: capped.length,
    hits: capped.slice(offset, offset + limit)
  };
}

export interface SemanticEngineOptions {
  spaceDir: string;
  store: SqliteKbStore;
  modelCacheDir?: string;
  embeddingProviderFactory?: (
    preset: KbSemanticModelPreset,
    options: { cacheDir: string; mirror: SemanticMirrorMode }
  ) => KbEmbeddingProvider;
  onStatusChange?: (status: KbSemanticStatus) => void;
}

export class LocalSemanticEngine {
  readonly spaceDir: string;
  readonly cacheDir: string;
  private readonly store: SqliteKbStore;
  private readonly providerFactory?: SemanticEngineOptions['embeddingProviderFactory'];
  private readonly onStatusChange?: (status: KbSemanticStatus) => void;

  private config: KbSemanticConfig;
  private provider: KbEmbeddingProvider | null = null;
  private providerKey: string | null = null;
  private state: SemanticEngineState;
  private downloadProgress?: number;
  private downloadFile?: string;
  private downloadLoadedBytes?: number;
  private downloadTotalBytes?: number;
  private indexingProgress?: { done: number; total: number };
  private lastError: string | null = null;
  private activeIndexPromise: Promise<KbSemanticIndexResult> | null = null;
  private providerReadyPromise: Promise<KbEmbeddingProvider> | null = null;
  private providerReadyTarget: KbEmbeddingProvider | null = null;
  private queuedIndex: { forceRebuild?: boolean; batchSize?: number } | null = null;
  private closed = false;

  constructor(options: SemanticEngineOptions) {
    this.spaceDir = path.resolve(options.spaceDir);
    this.store = options.store;
    this.cacheDir = resolveModelCacheDir(options.modelCacheDir);
    this.providerFactory = options.embeddingProviderFactory;
    this.onStatusChange = options.onStatusChange;
    this.config = readSemanticConfigSync(this.spaceDir);
    this.state = this.config.enabled ? 'idle' : 'disabled';
  }

  private applyConfig(next: KbSemanticConfig): void {
    if (
      next.presetId !== this.config.presetId ||
      next.enabled !== this.config.enabled ||
      next.mirror !== this.config.mirror
    ) {
      const previous = this.provider;
      this.provider = null;
      this.providerKey = null;
      this.activeIndexPromise = null;
      this.providerReadyPromise = null;
      this.providerReadyTarget = null;
      this.queuedIndex = null;
      this.downloadProgress = undefined;
      this.downloadFile = undefined;
      this.downloadLoadedBytes = undefined;
      this.downloadTotalBytes = undefined;
      this.indexingProgress = undefined;
      this.lastError = null;
      this.state = next.enabled ? 'idle' : 'disabled';
      void previous?.dispose?.();
    }
    this.config = next;
  }

  getConfig(): KbSemanticConfig {
    // MCP and the web server can keep separate engines alive for the same space.
    this.applyConfig(readSemanticConfigSync(this.spaceDir));
    return this.config;
  }

  getCustomSynonymGroups(): string[][] | undefined {
    return this.config.customSynonymGroups.length > 0
      ? this.config.customSynonymGroups
      : undefined;
  }

  private getActivePreset(): InternalPresetSpec {
    return getSemanticPresetSpec(this.config.presetId);
  }

  private getActiveModelId(): string {
    if (this.provider) {
      return this.provider.id;
    }
    const preset = this.getActivePreset();
    return `${preset.id}:${preset.dtype}:${preset.dims}`;
  }

  private emitStatus(): void {
    if (!this.onStatusChange || this.closed) return;
    try {
      this.onStatusChange(this.getStatusSync());
    } catch {
      // non-fatal listener error
    }
  }

  private getOrCreateProvider(): KbEmbeddingProvider {
    const preset = this.getActivePreset();
    const key = `${preset.id}|${this.config.mirror}|${this.cacheDir}`;
    if (this.provider && this.providerKey === key) {
      return this.provider;
    }
    if (this.provider) {
      void this.provider.dispose?.();
      this.provider = null;
    }
    const created = this.providerFactory
      ? this.providerFactory(preset, { cacheDir: this.cacheDir, mirror: this.config.mirror })
      : createOnnxEmbeddingProvider(preset, {
          cacheDir: this.cacheDir,
          mirror: this.config.mirror
        });
    this.provider = created;
    this.providerKey = key;
    return created;
  }

  /**
   * Zero-pollution status read: never creates SQLite DB or config files if absent.
   */
  getStatusSync(): KbSemanticStatus {
    this.getConfig();
    const preset = this.getActivePreset();
    const activeModelId = this.getActiveModelId();
    const modelCached =
      Boolean(this.providerFactory) || isModelCachedLocally(this.cacheDir, preset);
    const modelLoaded = Boolean(this.provider?.isLoaded());

    let embeddedChunks = 0;
    let totalChunks = 0;
    let pendingChunks = 0;
    let lastIndexedAt: string | null = null;

    if (fsSync.existsSync(this.store.dbPath)) {
      const embStats = this.store.getEmbeddingStats(
        activeModelId,
        this.config.excludedConnectors
      );
      embeddedChunks = embStats.embeddedChunks;
      totalChunks = embStats.totalChunks;
      pendingChunks = embStats.pendingChunks;
      lastIndexedAt = embStats.lastIndexedAt;
    }

    const otherCandidate = this.config.enabled && pendingChunks > 0
      ? this.store.findOtherIndex(activeModelId, this.config.excludedConnectors)
      : undefined;
    const otherIndex = otherCandidate && otherCandidate.embeddedChunks > embeddedChunks
      ? otherCandidate
      : undefined;
    const coveragePercent =
      totalChunks > 0
        ? pendingChunks > 0
          ? Math.min(99, Math.floor((embeddedChunks * 100) / totalChunks))
          : 100
        : 0;
    let effectiveState: SemanticEngineState = this.state;
    if (!this.config.enabled) {
      effectiveState = 'disabled';
    } else if (['disabled', 'idle', 'ready'].includes(effectiveState)) {
      effectiveState =
        totalChunks > 0 && pendingChunks === 0 && (modelCached || modelLoaded)
          ? 'ready'
          : 'idle';
    }

    return {
      configured: fsSync.existsSync(resolveSemanticConfigPath(this.spaceDir)),
      hardware: semanticHardware,
      enabled: this.config.enabled,
      presetId: this.config.presetId,
      mirror: this.config.mirror,
      autoIndexOnSync: this.config.autoIndexOnSync,
      excludedConnectors: this.config.excludedConnectors,
      state: effectiveState,
      modelCached,
      modelLoaded,
      ...(this.downloadProgress !== undefined ? { downloadProgress: this.downloadProgress } : {}),
      ...(this.downloadFile ? { downloadFile: this.downloadFile } : {}),
      ...(this.downloadLoadedBytes !== undefined ? { downloadLoadedBytes: this.downloadLoadedBytes } : {}),
      ...(this.downloadTotalBytes !== undefined ? { downloadTotalBytes: this.downloadTotalBytes } : {}),
      ...(this.indexingProgress ? { indexingProgress: this.indexingProgress } : {}),
      embeddedChunks,
      totalChunks,
      pendingChunks,
      coveragePercent,
      otherIndex,
      activeModelId,
      activeDims: this.provider?.dims ?? preset.dims,
      cacheDir: this.cacheDir,
      lastIndexedAt,
      lastError: this.lastError,
      presets: listPublicSemanticPresets()
    };
  }

  async configure(
    rawPatch: KbSemanticConfigPatch,
    options?: { autoIndex?: boolean; waitForIndex?: boolean }
  ): Promise<KbSemanticStatus> {
    const patch = KbSemanticConfigPatchSchema.parse(rawPatch);
    const prev = readSemanticConfigSync(this.spaceDir);

    const nextConfig = await writeSemanticConfig(this.spaceDir, {
      ...prev,
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.presetId !== undefined ? { presetId: patch.presetId } : {}),
      ...(patch.mirror !== undefined ? { mirror: patch.mirror } : {}),
      ...(patch.autoIndexOnSync !== undefined ? { autoIndexOnSync: patch.autoIndexOnSync } : {}),
      ...(patch.excludedConnectors !== undefined
        ? { excludedConnectors: patch.excludedConnectors }
        : {}),
      ...(patch.customSynonymGroups !== undefined
        ? { customSynonymGroups: patch.customSynonymGroups }
        : {})
    });

    this.applyConfig(nextConfig);
    this.emitStatus();
    if (!nextConfig.enabled) return this.getStatusSync();

    const shouldAutoIndex = options?.autoIndex !== false;
    if (shouldAutoIndex) {
      if (options?.waitForIndex) {
        if (this.activeIndexPromise) await this.activeIndexPromise.catch(() => undefined);
        await this.indexPending();
      } else {
        // Kick off non-blocking background model download + embedding build
        this.scheduleBackgroundIndex();
      }
    }

    return this.getStatusSync();
  }

  scheduleBackgroundIndex(options?: { forceRebuild?: boolean; batchSize?: number }): void {
    if (this.closed) return;
    this.getConfig();
    if (!this.config.enabled) return;
    if (this.activeIndexPromise) {
      // The active pass has a fixed chunk count. Coalesce imports that arrive mid-pass.
      this.queuedIndex = {
        batchSize: options?.batchSize ?? this.queuedIndex?.batchSize,
        forceRebuild: options?.forceRebuild || this.queuedIndex?.forceRebuild
      };
      return;
    }

    void this.indexPending(options).catch(() => {
      // Error is captured in `this.lastError` and emitted via status
    });
  }

  private checkProvider(provider: KbEmbeddingProvider): void {
    this.getConfig();
    if (this.closed || this.provider !== provider) throw new Error('语义检索配置已更改');
  }

  private async ensureProviderReady(): Promise<KbEmbeddingProvider> {
    const provider = this.getOrCreateProvider();
    if (provider.isLoaded()) {
      return provider;
    }
    if (this.providerReadyPromise && this.providerReadyTarget === provider) {
      return this.providerReadyPromise;
    }

    const preset = this.getActivePreset();
    const cached = Boolean(this.providerFactory) || isModelCachedLocally(this.cacheDir, preset);
    this.state = cached ? 'loading' : 'downloading';
    this.downloadProgress = cached ? 100 : 0;
    this.downloadFile = undefined;
    this.downloadLoadedBytes = undefined;
    this.downloadTotalBytes = undefined;
    this.lastError = null;
    this.emitStatus();

    let readyPromise: Promise<KbEmbeddingProvider> | null = null;
    readyPromise = (async (): Promise<KbEmbeddingProvider> => {
      try {
        let lastEmitAt = 0;
        let lastFile: string | undefined;
        await provider.ensureReady((ev) => {
          if (this.closed || provider !== this.provider) return;
          if (ev.status === 'download' || ev.status === 'progress') {
            const fileChanged = ev.file !== lastFile;
            lastFile = ev.file;
            this.state = 'downloading';
            this.downloadProgress = ev.progress;
            this.downloadFile = ev.file;
            this.downloadLoadedBytes = ev.loadedBytes;
            this.downloadTotalBytes = ev.totalBytes;
            const now = Date.now();
            if (fileChanged || now - lastEmitAt >= 250 || ev.progress === 100) {
              lastEmitAt = now;
              this.emitStatus();
            }
          } else if (ev.status === 'ready') {
            this.state = 'loading';
            this.downloadProgress = 100;
            this.downloadFile = undefined;
            this.downloadLoadedBytes = undefined;
            this.downloadTotalBytes = undefined;
            this.emitStatus();
          }
        });
        this.checkProvider(provider);
        this.downloadProgress = undefined;
        this.downloadFile = undefined;
        this.downloadLoadedBytes = undefined;
        this.downloadTotalBytes = undefined;
        if (!this.activeIndexPromise) {
          this.state = 'idle';
          this.emitStatus();
        }
        return provider;
      } catch (err) {
        if (this.closed || provider !== this.provider) throw err;
        this.state = 'error';
        this.lastError = err instanceof Error ? err.message : String(err);
        this.downloadProgress = undefined;
        this.downloadFile = undefined;
        this.downloadLoadedBytes = undefined;
        this.downloadTotalBytes = undefined;
        this.emitStatus();
        throw err;
      } finally {
        if (this.providerReadyPromise === readyPromise) {
          this.providerReadyPromise = null;
          this.providerReadyTarget = null;
        }
      }
    })();

    this.providerReadyPromise = readyPromise;
    this.providerReadyTarget = provider;
    return readyPromise;
  }

  async indexPending(options?: {
    batchSize?: number;
    forceRebuild?: boolean;
    maxChunks?: number;
  }): Promise<KbSemanticIndexResult> {
    this.getConfig();
    if (!this.config.enabled) {
      const modelId = this.getActiveModelId();
      return {
        modelId,
        embedded: 0,
        skipped: 0,
        totalChunks: 0,
        pendingChunks: 0,
        tookMs: 0
      };
    }

    if (this.activeIndexPromise) {
      if (options?.forceRebuild) {
        await this.activeIndexPromise.catch(() => undefined);
        if (this.closed) {
          return {
            modelId: this.getActiveModelId(),
            embedded: 0,
            skipped: 0,
            totalChunks: 0,
            pendingChunks: 0,
            tookMs: 0
          };
        }
      } else {
        return this.activeIndexPromise;
      }
    }

    let activeProvider: KbEmbeddingProvider | undefined;
    const runPromise = (async (): Promise<KbSemanticIndexResult> => {
      const startMs = performance.now();
      const provider = await this.ensureProviderReady();
      activeProvider = provider;
      this.checkProvider(provider);
      const modelId = provider.id;

      this.lastError = null;
      if (!fsSync.existsSync(this.store.dbPath)) {
        this.state = 'idle';
        this.indexingProgress = undefined;
        this.emitStatus();
        return {
          modelId,
          embedded: 0,
          skipped: 0,
          totalChunks: 0,
          pendingChunks: 0,
          tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2)))
        };
      }

      // Each successful batch replaces the old vectors for its chunks. Reuse
      // matching rows when switching back, and never clear a usable index on load failure.
      if (options?.forceRebuild) this.store.clearEmbeddings();

      const initialStats = this.store.getEmbeddingStats(
        modelId,
        this.config.excludedConnectors
      );
      const totalPending = options?.maxChunks
        ? Math.min(options.maxChunks, initialStats.pendingChunks)
        : initialStats.pendingChunks;

      if (totalPending === 0) {
        this.state =
          initialStats.totalChunks > 0 && initialStats.pendingChunks === 0 ? 'ready' : 'idle';
        this.indexingProgress = undefined;
        this.emitStatus();
        return {
          modelId,
          embedded: 0,
          skipped: initialStats.embeddedChunks,
          totalChunks: initialStats.totalChunks,
          pendingChunks: initialStats.pendingChunks,
          tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2)))
        };
      }

      const batchSize = Math.max(1, Math.min(options?.batchSize ?? 16, 64));
      let embeddedCount = 0;

      this.state = 'indexing';
      this.indexingProgress = { done: 0, total: totalPending };
      this.lastError = null;
      this.emitStatus();

      while (embeddedCount < totalPending) {
        const remaining = totalPending - embeddedCount;
        const batch: KbEmbeddingDocumentItem[] = this.store.listChunksPendingEmbedding(
          modelId,
          {
            limit: Math.min(batchSize, remaining),
            excludedConnectors: this.config.excludedConnectors
          }
        );
        if (batch.length === 0) break;

        const vectors = await provider.embedDocuments(
          batch.map((item) => ({
            title: item.title,
            headingPath: item.headingPath,
            text: item.text
          }))
        );

        this.checkProvider(provider);
        const toStore = batch.map((item, idx) => {
          const vector = vectors[idx];
          if (!vector || vector.length !== provider.dims) throw new Error('模型返回的向量不完整，请重试');
          return {
            chunkId: item.chunkId,
            docId: item.docId,
            modelId,
            dims: vector.length,
            vector,
            contentHash: item.contentHash
          };
        });

        this.store.upsertChunkEmbeddings(toStore);
        embeddedCount += toStore.length;

        this.indexingProgress = { done: embeddedCount, total: totalPending };
        this.emitStatus();

        // Yield cleanly so HTTP/SSE event loop stays responsive on laptops
        await new Promise<void>((resolve) => setImmediate(resolve));
        this.checkProvider(provider);
      }

      const finalStats = this.store.getEmbeddingStats(
        modelId,
        this.config.excludedConnectors
      );
      this.state =
        finalStats.totalChunks > 0 && finalStats.pendingChunks === 0 ? 'ready' : 'idle';
      this.indexingProgress = undefined;
      this.emitStatus();

      return {
        modelId,
        embedded: embeddedCount,
        skipped: Math.max(0, finalStats.embeddedChunks - embeddedCount),
        totalChunks: finalStats.totalChunks,
        pendingChunks: finalStats.pendingChunks,
        tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2)))
      };
    })();

    this.activeIndexPromise = runPromise;
    try {
      return await runPromise;
    } catch (err) {
      if (!this.closed && activeProvider && activeProvider === this.provider) {
        this.state = 'error';
        this.lastError = err instanceof Error ? err.message : String(err);
        this.indexingProgress = undefined;
        this.emitStatus();
      }
      throw err;
    } finally {
      if (this.activeIndexPromise === runPromise) {
        this.activeIndexPromise = null;
        const queued = this.queuedIndex;
        this.queuedIndex = null;
        if (queued) this.scheduleBackgroundIndex(queued);
      }
    }
  }

  async trySearchSemantic(
    parsedQuery: ParsedKbSearchQuery,
    options?: { topK?: number; relaxedFloor?: boolean }
  ): Promise<
    | { modelId: string; hits: KbSearchHit[]; coverage: { embeddedChunks: number; totalChunks: number } }
    | { reason: 'disabled' | 'no-query' | 'not-indexed' | 'empty' | 'model-error' }
  > {
    this.getConfig();
    if (!this.config.enabled) return { reason: 'disabled' };
    if (!parsedQuery.query.trim()) return { reason: 'no-query' };
    if (!fsSync.existsSync(this.store.dbPath)) return { reason: 'empty' };
    const activeModelId = this.getActiveModelId();
    const { embeddedChunks, totalChunks } = this.store.getEmbeddingStats(activeModelId, this.config.excludedConnectors);
    if (!embeddedChunks) return { reason: totalChunks ? 'not-indexed' : 'empty' };

    try {
      const provider = await this.ensureProviderReady();
      const queryVec = await provider.embedQuery(parsedQuery.query);
      this.checkProvider(provider);
      const preset = this.getActivePreset();
      const baseFloor = this.providerFactory ? 0.2 : preset.minSimilarity;
      const minSimilarity = options?.relaxedFloor ? Math.max(0.12, baseFloor - 0.1) : baseFloor;
      const plan = extractSearchPlan(parsedQuery.query, this.getCustomSynonymGroups());

      const hits = this.store.searchSemanticVectors(queryVec, parsedQuery, {
        modelId: provider.id,
        topK: options?.topK ?? Math.max(40, parsedQuery.limit + parsedQuery.offset + 20),
        minSimilarity,
        extraHighlightTerms: plan.synonymHighlightTerms
      });
      return {
        modelId: provider.id,
        coverage: { embeddedChunks, totalChunks },
        hits
      };
    } catch {
      // Keep lexical search available and report why the semantic path wasn't used.
      return { reason: 'model-error' };
    }
  }

  close(): void {
    this.closed = true;
    if (this.provider) {
      void this.provider.dispose?.();
      this.provider = null;
      this.providerKey = null;
    }
  }
}
