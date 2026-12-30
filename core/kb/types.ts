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
  rawText: z.string(),
  charCount: z.number().int().nonnegative(),
  tokenEstimate: z.number().int().nonnegative()
});

export type StoredChunk = z.infer<typeof StoredChunkSchema>;

export const KbSearchQuerySchema = z.object({
  query: z.string().trim().default(''),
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
  matchedTerms: z.array(z.string())
});

export type KbSearchHit = z.infer<typeof KbSearchHitSchema>;

export const KbSearchResultSchema = z.object({
  query: z.string(),
  total: z.number().int().nonnegative(),
  tookMs: z.number().nonnegative(),
  hits: z.array(KbSearchHitSchema)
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

export const KbStatsSchema = z.object({
  totalDocuments: z.number().int().nonnegative(),
  totalChunks: z.number().int().nonnegative(),
  indexSizeBytes: z.number().int().nonnegative(),
  lastSyncedAt: z.string().nullable(),
  lastOccurredAt: z.string().nullable(),
  byConnector: z.array(KbConnectorStatsSchema),
  bySourceType: z.array(KbSourceTypeStatsSchema)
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
}

export interface KnowledgeBase {
  readonly spaceDir: string;
  readonly dbPath: string;
  readonly sourcesDir: string;
  readonly retriever: KbRetriever;
  upsertDocuments(docs: CanonicalDocumentInput[]): Promise<UpsertDocumentsResult>;
  deleteByConnector(connectorId: string): Promise<DeleteByConnectorResult>;
  search(query: KbSearchQuery): Promise<KbSearchResult>;
  getDocument(docId: string, options?: GetDocumentOptions): Promise<KbDocumentDetail | null>;
  listRecentDocuments(options?: ListRecentDocumentsOptions): Promise<StoredDocument[]>;
  getStats(): Promise<KbStats>;
  reindexFromSources(): Promise<ReindexResult>;
  close(): void;
}
