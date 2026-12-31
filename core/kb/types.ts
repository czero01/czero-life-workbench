import { KbRetrievalSchema } from '../schema/kb-retrieval.js';
import { z } from 'zod';
import { safeIdSchema } from '../schema/ids.js';
import type { ChunkOptions } from './chunker.js';

export class KbValidationError extends Error {
  readonly issues?: unknown;

  constructor(message: string, issues?: unknown) {
    super(message);
    this.name = 'KbValidationError';
    this.issues = issues;
  }
}

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function normalizeIsoTimestamp(raw: string): string {
  const trimmed = raw.trim();
  const dateOnly = DATE_ONLY_REGEX.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!isValidCalendarDate(year, month, day)) {
      throw new KbValidationError(`Invalid calendar date: ${raw}`);
    }
    return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T00:00:00.000Z`;
  }

  const parsedMs = Date.parse(trimmed);
  if (Number.isNaN(parsedMs)) {
    throw new KbValidationError(`Invalid ISO timestamp: ${raw}`);
  }
  return new Date(parsedMs).toISOString();
}

export function normalizeDateRangeStart(raw: string): string {
  const trimmed = raw.trim();
  const dateOnly = DATE_ONLY_REGEX.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!isValidCalendarDate(year, month, day)) {
      throw new KbValidationError(`Invalid dateFrom value: ${raw}`);
    }
    return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T00:00:00.000Z`;
  }
  return normalizeIsoTimestamp(trimmed);
}

export function normalizeDateRangeEnd(raw: string): string {
  const trimmed = raw.trim();
  const dateOnly = DATE_ONLY_REGEX.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (!isValidCalendarDate(year, month, day)) {
      throw new KbValidationError(`Invalid dateTo value: ${raw}`);
    }
    return `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}T23:59:59.999Z`;
  }
  return normalizeIsoTimestamp(trimmed);
}

function dedupeTrimmedStrings(values: string[] | undefined): string[] {
  if (!values || values.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of values) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

const isoTimestampStringSchema = z
  .string()
  .trim()
  .min(1)
  .transform((value, ctx) => {
    try {
      return normalizeIsoTimestamp(value);
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof Error ? err.message : `Invalid timestamp: ${value}`
      });
      return z.NEVER;
    }
  });

const optionalTrimmedStringSchema = z
  .string()
  .trim()
  .transform((val) => (val.length > 0 ? val : undefined))
  .optional();

export const CanonicalDocumentInputSchema = z.object({
  id: safeIdSchema.optional(),
  connectorId: safeIdSchema,
  sourceType: z.string().trim().min(1).max(64),
  externalId: z.string().trim().min(1).max(512),
  title: z.string().trim().min(1).max(500),
  content: z.string(),
  author: optionalTrimmedStringSchema,
  participants: z
    .array(z.string().max(200))
    .optional()
    .transform((items) => dedupeTrimmedStrings(items)),
  occurredAt: isoTimestampStringSchema,
  syncedAt: isoTimestampStringSchema.optional(),
  tags: z
    .array(z.string().max(80))
    .optional()
    .transform((items) => dedupeTrimmedStrings(items)),
  sourceUrl: z
    .string()
    .trim()
    .max(2048)
    .transform((val) => (val.length > 0 ? val : undefined))
    .optional(),
  meta: z.record(z.string(), z.unknown()).optional().default({})
});

export type CanonicalDocumentInput = z.input<typeof CanonicalDocumentInputSchema>;
export type NormalizedDocumentInput = z.output<typeof CanonicalDocumentInputSchema>;

export const StoredDocumentSchema = z.object({
  id: safeIdSchema,
  connectorId: safeIdSchema,
  sourceType: z.string().min(1).max(64),
  externalId: z.string().min(1).max(512),
  title: z.string().min(1).max(500),
  author: z.string().optional(),
  participants: z.array(z.string()),
  occurredAt: z.string().min(1),
  syncedAt: z.string().min(1),
  tags: z.array(z.string()),
  sourceUrl: z.string().optional(),
  canonicalPath: z.string().min(1),
  contentHash: z.string().min(1),
  meta: z.record(z.string(), z.unknown()),
  chunkCount: z.number().int().nonnegative().optional()
});

export type StoredDocument = z.infer<typeof StoredDocumentSchema>;

export const StoredChunkSchema = z.object({
  id: z.string().min(1),
  docId: safeIdSchema,
  chunkIndex: z.number().int().nonnegative(),
  heading: z.string().optional(),
  headingPath: z.string().optional(),
  rawText: z.string(),
  charCount: z.number().int().nonnegative(),
  tokenEstimate: z.number().int().nonnegative()
});

export type StoredChunk = z.infer<typeof StoredChunkSchema>;

export const KbSearchModeSchema = z.enum(['auto', 'lexical', 'semantic', 'hybrid']).default('auto');
export type KbSearchMode = z.infer<typeof KbSearchModeSchema>;

export const KbHitMatchTypeSchema = z.enum(['lexical', 'synonym', 'semantic', 'hybrid']);
export type KbHitMatchType = z.infer<typeof KbHitMatchTypeSchema>;

export const KbSearchQuerySchema = z.object({
  query: z.string().trim().default(''),
  mode: KbSearchModeSchema.optional(),
  connectorIds: z.array(safeIdSchema).optional(),
  sourceTypes: z.array(z.string().trim().min(1).max(64)).optional(),
  author: optionalTrimmedStringSchema,
  dateFrom: z
    .string()
    .trim()
    .min(1)
    .transform((value, ctx) => {
      try {
        return normalizeDateRangeStart(value);
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: err instanceof Error ? err.message : `Invalid dateFrom: ${value}`
        });
        return z.NEVER;
      }
    })
    .optional(),
  dateTo: z
    .string()
    .trim()
    .min(1)
    .transform((value, ctx) => {
      try {
        return normalizeDateRangeEnd(value);
      } catch (err) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: err instanceof Error ? err.message : `Invalid dateTo: ${value}`
        });
        return z.NEVER;
      }
    })
    .optional(),
  tags: z
    .array(z.string().max(80))
    .optional()
    .transform((items) => {
      const cleaned = dedupeTrimmedStrings(items);
      return cleaned.length > 0 ? cleaned : undefined;
    }),
  tagMatch: z.enum(['all', 'any']).default('all'),
  limit: z.number().int().min(1).max(100).default(10),
  offset: z.number().int().min(0).default(0),
  maxChunksPerDoc: z.number().int().min(1).max(50).optional(),
  includeRawText: z.boolean().default(true)
});

export type KbSearchQuery = z.input<typeof KbSearchQuerySchema>;
export type ParsedKbSearchQuery = z.output<typeof KbSearchQuerySchema>;

export const KbSearchHitSchema = z.object({
  chunkId: z.string().min(1),
  docId: safeIdSchema,
  chunkIndex: z.number().int().nonnegative(),
  heading: z.string().optional(),
  headingPath: z.string().optional(),
  title: z.string().min(1),
  connectorId: safeIdSchema,
  sourceType: z.string().min(1),
  author: z.string().optional(),
  participants: z.array(z.string()),
  occurredAt: z.string().min(1),
  tags: z.array(z.string()),
  sourceUrl: z.string().optional(),
  canonicalPath: z.string().min(1),
  score: z.number(),
  snippet: z.string(),
  rawText: z.string().optional(),
  matchedTerms: z.array(z.string()),
  matchType: KbHitMatchTypeSchema.optional(),
  lexicalScore: z.number().optional(),
  semanticScore: z.number().optional()
});

export type KbSearchHit = z.infer<typeof KbSearchHitSchema>;

export const KbSearchResultSchema = z.object({
  query: z.string(),
  total: z.number().int().nonnegative(),
  tookMs: z.number().nonnegative(),
  hits: z.array(KbSearchHitSchema),
  ...KbRetrievalSchema.partial().shape
});

export type KbSearchResult = z.infer<typeof KbSearchResultSchema>;

export const KbConnectorStatsSchema = z.object({
  connectorId: safeIdSchema,
  documentCount: z.number().int().nonnegative(),
  chunkCount: z.number().int().nonnegative(),
  lastSyncedAt: z.string().nullable()
});

export type KbConnectorStats = z.infer<typeof KbConnectorStatsSchema>;

export const KbSourceTypeStatsSchema = z.object({
  sourceType: z.string().min(1),
  documentCount: z.number().int().nonnegative()
});

export type KbSourceTypeStats = z.infer<typeof KbSourceTypeStatsSchema>;

export const SemanticPresetIdSchema = z.enum([
  'embeddinggemma-300m',
  'bge-base-zh',
  'bge-small-zh'
]);
export type SemanticPresetId = z.infer<typeof SemanticPresetIdSchema>;

export const SemanticMirrorModeSchema = z.enum([
  'auto',
  'modelscope',
  'huggingface',
  'hf-mirror'
]);
export type SemanticMirrorMode = z.infer<typeof SemanticMirrorModeSchema>;

export const SemanticEngineStateSchema = z.enum([
  'disabled',
  'idle',
  'downloading',
  'loading',
  'indexing',
  'ready',
  'error'
]);
export type SemanticEngineState = z.infer<typeof SemanticEngineStateSchema>;

export const KbSemanticConfigSchema = z
  .object({
    schemaVersion: z.string().default('1.0.0'),
    enabled: z.boolean().default(false),
    presetId: SemanticPresetIdSchema.default('embeddinggemma-300m'),
    mirror: SemanticMirrorModeSchema.default('auto'),
    autoIndexOnSync: z.boolean().default(true),
    excludedConnectors: z.array(safeIdSchema).default([]),
    customSynonymGroups: z.array(z.array(z.string().trim().min(1).max(40)).min(2).max(20)).max(100).default([]),
    updatedAt: z.string().optional()
  })
  .passthrough();

export type KbSemanticConfig = z.infer<typeof KbSemanticConfigSchema>;

export const KbSemanticConfigPatchSchema = z.object({
  enabled: z.boolean().optional(),
  presetId: SemanticPresetIdSchema.optional(),
  mirror: SemanticMirrorModeSchema.optional(),
  autoIndexOnSync: z.boolean().optional(),
  excludedConnectors: z.array(safeIdSchema).optional(),
  customSynonymGroups: z
    .array(z.array(z.string().trim().min(1).max(40)).min(2).max(20))
    .max(100)
    .optional()
});

export type KbSemanticConfigPatch = z.infer<typeof KbSemanticConfigPatchSchema>;

export interface KbSemanticModelPreset {
  id: SemanticPresetId;
  name: string;
  badge: string;
  recommended?: boolean;
  repoId: string;
  dtype: 'q4' | 'q8';
  dims: number;
  maxLength: number;
  downloadSizeMb: number;
  ramDeltaMb: number;
  avgQueryMs: number;
  languages: string;
  description: string;
  hardwareHint: string;
}

export interface KbSemanticStatus {
  /** An explicit choice, including a saved opt-out, takes priority over hardware defaults. */
  configured: boolean;
  hardware: { memoryGB: number; cpuThreads: number };
  enabled: boolean;
  presetId: SemanticPresetId;
  mirror: SemanticMirrorMode;
  autoIndexOnSync: boolean;
  excludedConnectors: string[];
  state: SemanticEngineState;
  modelCached: boolean;
  modelLoaded: boolean;
  downloadProgress?: number;
  downloadFile?: string;
  downloadLoadedBytes?: number;
  downloadTotalBytes?: number;
  indexingProgress?: { done: number; total: number };
  embeddedChunks: number;
  totalChunks: number;
  pendingChunks: number;
  coveragePercent: number;
  otherIndex?: { modelId: string; embeddedChunks: number };
  activeModelId: string;
  activeDims: number;
  cacheDir: string;
  lastIndexedAt: string | null;
  lastError: string | null;
  presets: KbSemanticModelPreset[];
}

export interface KbSemanticIndexResult {
  modelId: string;
  embedded: number;
  skipped: number;
  totalChunks: number;
  pendingChunks: number;
  tookMs: number;
}

export const KbStatsSemanticSummarySchema = z.object({
  enabled: z.boolean(),
  state: SemanticEngineStateSchema,
  presetId: SemanticPresetIdSchema,
  embeddedChunks: z.number().int().nonnegative(),
  totalChunks: z.number().int().nonnegative(),
  coveragePercent: z.number().min(0).max(100)
});

export type KbStatsSemanticSummary = z.infer<typeof KbStatsSemanticSummarySchema>;

export const KbStatsSchema = z.object({
  totalDocuments: z.number().int().nonnegative(),
  totalChunks: z.number().int().nonnegative(),
  indexSizeBytes: z.number().int().nonnegative(),
  lastSyncedAt: z.string().nullable(),
  lastOccurredAt: z.string().nullable(),
  byConnector: z.array(KbConnectorStatsSchema),
  bySourceType: z.array(KbSourceTypeStatsSchema),
  semantic: KbStatsSemanticSummarySchema.optional()
});

export type KbStats = z.infer<typeof KbStatsSchema>;

export const ChunkRangeSchema = z
  .union([
    z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]),
    z.object({
      start: z.number().int().nonnegative(),
      end: z.number().int().nonnegative()
    })
  ])
  .transform((value) => {
    const start = Array.isArray(value) ? value[0] : value.start;
    const end = Array.isArray(value) ? value[1] : value.end;
    return start <= end ? { start, end } : { start: end, end: start };
  });

export type ChunkRangeInput = z.input<typeof ChunkRangeSchema>;

export const GetDocumentOptionsSchema = z.object({
  chunkRange: ChunkRangeSchema.optional(),
  includeContent: z.boolean().optional()
});

export type GetDocumentOptions = z.input<typeof GetDocumentOptionsSchema>;

export const KbDocumentDetailSchema = z.object({
  document: StoredDocumentSchema,
  content: z.string(),
  chunks: z.array(StoredChunkSchema),
  totalChunks: z.number().int().nonnegative()
});

export type KbDocumentDetail = z.infer<typeof KbDocumentDetailSchema>;

export const ListRecentDocumentsOptionsSchema = z.object({
  connectorIds: z.array(safeIdSchema).optional(),
  sourceTypes: z.array(z.string().trim().min(1).max(64)).optional(),
  limit: z.number().int().min(1).max(200).default(20),
  offset: z.number().int().min(0).default(0)
});

export type ListRecentDocumentsOptions = z.input<typeof ListRecentDocumentsOptionsSchema>;

export interface UpsertDocumentsResult {
  added: number;
  updated: number;
  skipped: number;
  docIds: string[];
  changedDocIds?: string[];
}

export interface DeleteDocumentsResult {
  deletedDocuments: number;
  deletedChunks: number;
  deletedFiles: number;
}

export interface DeleteByConnectorResult {
  connectorId: string;
  deletedDocuments: number;
  deletedChunks: number;
  deletedFiles: number;
}

export interface ReindexResult {
  scannedFiles: number;
  indexedDocuments: number;
  indexedChunks: number;
  skippedFiles: number;
  errors: Array<{ path: string; error: string }>;
  tookMs: number;
}

export interface KbEmbeddingDocumentItem {
  chunkId: string;
  docId: string;
  title: string;
  headingPath?: string;
  text: string;
  contentHash: string;
}

export interface KbEmbeddingProgressEvent {
  progress: number;
  file?: string;
  status?: string;
  loadedBytes?: number;
  totalBytes?: number;
}

export interface KbEmbeddingProvider {
  readonly id: string;
  readonly repoId: string;
  readonly dims: number;
  readonly maxLength: number;
  ensureReady(onProgress?: (event: KbEmbeddingProgressEvent) => void): Promise<void>;
  embedQuery(query: string): Promise<Float32Array>;
  embedDocuments(items: Array<{ title: string; headingPath?: string; text: string }>): Promise<Float32Array[]>;
  isLoaded(): boolean;
  dispose?(): Promise<void> | void;
}

export interface KbRetriever {
  readonly name: string;
  search(query: KbSearchQuery): Promise<KbSearchResult>;
}

export interface KbReranker {
  readonly name: string;
  rerank(
    query: ParsedKbSearchQuery,
    hits: KbSearchHit[]
  ): Promise<KbSearchHit[]> | KbSearchHit[];
}

export interface KnowledgeBaseOptions {
  chunkOptions?: ChunkOptions;
  retriever?: KbRetriever;
  reranker?: KbReranker;
  /** Optional override for model cache directory (defaults to ~/.czero/models or CZERO_MODEL_CACHE_DIR). */
  modelCacheDir?: string;
  /** Optional injected embedding provider factory (used in tests or custom runtimes). */
  embeddingProviderFactory?: (preset: KbSemanticModelPreset, options: {
    cacheDir: string;
    mirror: SemanticMirrorMode;
  }) => KbEmbeddingProvider;
  /** Optional status listener fired when semantic download/indexing progress changes. */
  onSemanticStatusChange?: (status: KbSemanticStatus) => void;
}

export interface KnowledgeBase {
  readonly spaceDir: string;
  readonly dbPath: string;
  readonly sourcesDir: string;
  readonly retriever: KbRetriever;
  upsertDocuments(docs: CanonicalDocumentInput[]): Promise<UpsertDocumentsResult>;
  deleteDocuments(docIds: string[]): Promise<DeleteDocumentsResult>;
  deleteByConnector(connectorId: string): Promise<DeleteByConnectorResult>;
  search(query: KbSearchQuery): Promise<KbSearchResult>;
  getDocument(docId: string, options?: GetDocumentOptions): Promise<KbDocumentDetail | null>;
  listRecentDocuments(options?: ListRecentDocumentsOptions): Promise<StoredDocument[]>;
  getStats(): Promise<KbStats>;
  reindexFromSources(): Promise<ReindexResult>;
  getSemanticStatus(): Promise<KbSemanticStatus>;
  configureSemantic(
    patch: KbSemanticConfigPatch,
    options?: { autoIndex?: boolean; waitForIndex?: boolean }
  ): Promise<KbSemanticStatus>;
  indexSemanticPending(options?: {
    batchSize?: number;
    forceRebuild?: boolean;
    maxChunks?: number;
  }): Promise<KbSemanticIndexResult>;
  close(): void;
}
