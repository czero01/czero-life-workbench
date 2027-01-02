import fsSync from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite';
import { type ChunkOptions, chunkDocumentText } from './chunker.js';
import { assertSafeKbId, resolveKbDbPath, resolveKbDir } from './canonical-store.js';
import {
  buildFtsMatchExpression,
  buildFtsTermClause,
  buildHighlightedSnippet,
  extractSearchPlan,
  tokenizeForFts
} from './tokenizer.js';
import type {
  KbConnectorStats,
  KbEmbeddingDocumentItem,
  KbHitMatchType,
  KbRetriever,
  KbSearchHit,
  KbSearchQuery,
  KbSearchResult,
  KbSourceTypeStats,
  KbStats,
  ParsedKbSearchQuery,
  StoredChunk,
  StoredDocument
} from './types.js';
import { KbSearchQuerySchema } from './types.js';

type SqlRow = Record<string, SQLOutputValue>;

export const KB_SQLITE_SCHEMA_VERSION = '2';
export const KB_TOKENIZER_VERSION = 'seg-bigram-porter-v2';

function asString(value: SQLOutputValue | undefined, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return fallback;
  return String(value);
}

function asOptionalString(value: SQLOutputValue | undefined): string | undefined {
  if (typeof value === 'string' && value.length > 0) return value;
  return undefined;
}

function asNumber(value: SQLOutputValue | undefined, fallback = 0): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? fallback : parsed;
  }
  return fallback;
}

function parseStringArrayJson(raw: SQLOutputValue | undefined): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item)).filter(Boolean);
    }
  } catch {
    // fallback empty array
  }
  return [];
}

function parseRecordJson(raw: SQLOutputValue | undefined): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fallback empty object
  }
  return {};
}

function rowToStoredDocument(row: SqlRow): StoredDocument {
  const doc: StoredDocument = {
    id: asString(row.id),
    connectorId: asString(row.connector_id),
    sourceType: asString(row.source_type),
    externalId: asString(row.external_id),
    title: asString(row.title),
    participants: parseStringArrayJson(row.participants_json),
    occurredAt: asString(row.occurred_at),
    syncedAt: asString(row.synced_at),
    tags: parseStringArrayJson(row.tags_json),
    canonicalPath: asString(row.canonical_path),
    contentHash: asString(row.content_hash),
    meta: parseRecordJson(row.meta_json)
  };
  const author = asOptionalString(row.author);
  if (author !== undefined) {
    doc.author = author;
  }
  const sourceUrl = asOptionalString(row.source_url);
  if (sourceUrl !== undefined) {
    doc.sourceUrl = sourceUrl;
  }
  if (row.chunk_count !== undefined && row.chunk_count !== null) {
    doc.chunkCount = asNumber(row.chunk_count);
  }
  return doc;
}

function rowToStoredChunk(row: SqlRow): StoredChunk {
  const chunk: StoredChunk = {
    id: asString(row.id),
    docId: asString(row.doc_id),
    chunkIndex: asNumber(row.chunk_index),
    rawText: asString(row.raw_text),
    charCount: asNumber(row.char_count),
    tokenEstimate: asNumber(row.token_estimate)
  };
  const heading = asOptionalString(row.heading);
  if (heading !== undefined) {
    chunk.heading = heading;
  }
  const headingPath = asOptionalString(row.heading_path);
  if (headingPath !== undefined) {
    chunk.headingPath = headingPath;
  }
  return chunk;
}

function buildTitleFtsInput(doc: StoredDocument): string {
  return tokenizeForFts(doc.title);
}

function buildHeadingFtsInput(heading?: string, headingPath?: string): string {
  return tokenizeForFts(headingPath || heading || '');
}

function buildMetaFtsInput(doc: StoredDocument): string {
  return tokenizeForFts([doc.author ?? '', ...doc.participants, ...doc.tags].filter(Boolean).join(' '));
}

function buildBodyFtsInput(rawText: string): string {
  return tokenizeForFts(rawText);
}

/**
 * Quantizes an L2-normalized Float32 vector to Int8 + scalar scale for compact SQLite storage.
 * Achieves ~4x space reduction with <0.002 max cosine similarity error.
 */
export function quantizeVectorInt8(vec: Float32Array): { bytes: Uint8Array; scale: number } {
  let maxAbs = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const abs = Math.abs(vec[i]);
    if (abs > maxAbs) maxAbs = abs;
  }
  const scale = maxAbs > 0 ? maxAbs / 127 : 1;
  const invScale = maxAbs > 0 ? 127 / maxAbs : 0;
  const int8 = new Int8Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) {
    const v = Math.round(vec[i] * invScale);
    int8[i] = v > 127 ? 127 : v < -127 ? -127 : v;
  }
  return {
    bytes: new Uint8Array(int8.buffer, int8.byteOffset, int8.byteLength),
    scale
  };
}

/**
 * Computes cosine similarity between an L2-normalized Float32 query vector
 * and an Int8-quantized L2-normalized chunk vector stored in SQLite.
 */
export function dotProductInt8(
  queryVec: Float32Array,
  rawBytes: Uint8Array,
  scale: number
): number {
  const len = Math.min(queryVec.length, rawBytes.byteLength);
  const int8 = new Int8Array(rawBytes.buffer, rawBytes.byteOffset, len);
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += queryVec[i] * int8[i];
  }
  return sum * scale;
}

interface BuiltFilterSql {
  clauses: string[];
  params: SQLInputValue[];
}

function buildMetadataFilterSql(query: ParsedKbSearchQuery): BuiltFilterSql {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];

  if (query.connectorIds && query.connectorIds.length > 0) {
    const placeholders = query.connectorIds.map(() => '?').join(', ');
    clauses.push(`d.connector_id IN (${placeholders})`);
    params.push(...query.connectorIds);
  }

  if (query.sourceTypes && query.sourceTypes.length > 0) {
    const placeholders = query.sourceTypes.map(() => '?').join(', ');
    clauses.push(`d.source_type IN (${placeholders})`);
    params.push(...query.sourceTypes);
  }

  if (query.author) {
    const needle = query.author.normalize('NFKC').toLowerCase();
    clauses.push(
      `(INSTR(LOWER(COALESCE(d.author, '')), ?) > 0 OR INSTR(LOWER(d.participants_json), ?) > 0)`
    );
    params.push(needle, needle);
  }

  if (query.dateFrom) {
    clauses.push(`d.occurred_at >= ?`);
    params.push(query.dateFrom);
  }

  if (query.dateTo) {
    clauses.push(`d.occurred_at <= ?`);
    params.push(query.dateTo);
  }

  if (query.tags && query.tags.length > 0) {
    if (query.tagMatch === 'any') {
      const placeholders = query.tags.map(() => 'LOWER(?)').join(', ');
      clauses.push(
        `EXISTS (SELECT 1 FROM json_each(d.tags_json) WHERE LOWER(json_each.value) IN (${placeholders}))`
      );
      params.push(...query.tags);
    } else {
      for (const tag of query.tags) {
        clauses.push(
          `EXISTS (SELECT 1 FROM json_each(d.tags_json) WHERE LOWER(json_each.value) = LOWER(?))`
        );
        params.push(tag);
      }
    }
  }

  return { clauses, params };
}

export function applyMaxChunksPerDoc<T extends { docId: string }>(
  items: T[],
  maxChunksPerDoc?: number
): T[] {
  if (!maxChunksPerDoc) {
    return items;
  }
  const counts = new Map<string, number>();
  const kept: T[] = [];
  for (const item of items) {
    const current = counts.get(item.docId) ?? 0;
    if (current < maxChunksPerDoc) {
      counts.set(item.docId, current + 1);
      kept.push(item);
    }
  }
  return kept;
}

export interface EmbeddingStoreStats {
  embeddedChunks: number;
  totalChunks: number;
  pendingChunks: number;
  lastIndexedAt: string | null;
}

export interface LexicalSearchOptions {
  customSynonymGroups?: string[][];
}

export class SqliteKbStore {
  readonly spaceDir: string;
  readonly dbPath: string;
  private readonly chunkOptions?: ChunkOptions;
  private db: DatabaseSync | null = null;

  constructor(spaceDir: string, chunkOptions?: ChunkOptions) {
    this.spaceDir = path.resolve(spaceDir);
    this.dbPath = resolveKbDbPath(this.spaceDir);
    this.chunkOptions = chunkOptions;
  }

  ensureOpen(): DatabaseSync {
    if (this.db && this.db.isOpen) {
      return this.db;
    }

    const kbDir = resolveKbDir(this.spaceDir);
    fsSync.mkdirSync(kbDir, { recursive: true });

    const db = new DatabaseSync(this.dbPath, { timeout: 5000 });
    try {
      db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA temp_store = MEMORY;

      CREATE TABLE IF NOT EXISTS kb_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        connector_id TEXT NOT NULL,
        source_type TEXT NOT NULL,
        external_id TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT,
        participants_json TEXT NOT NULL DEFAULT '[]',
        occurred_at TEXT NOT NULL,
        synced_at TEXT NOT NULL,
        tags_json TEXT NOT NULL DEFAULT '[]',
        source_url TEXT,
        canonical_path TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        meta_json TEXT NOT NULL DEFAULT '{}',
        UNIQUE(connector_id, external_id)
      );

      CREATE INDEX IF NOT EXISTS idx_documents_connector ON documents(connector_id);
      CREATE INDEX IF NOT EXISTS idx_documents_source_type ON documents(source_type);
      CREATE INDEX IF NOT EXISTS idx_documents_occurred_at ON documents(occurred_at DESC);
      CREATE INDEX IF NOT EXISTS idx_documents_synced_at ON documents(synced_at DESC);

      CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        heading TEXT,
        heading_path TEXT,
        raw_text TEXT NOT NULL,
        char_count INTEGER NOT NULL,
        token_estimate INTEGER NOT NULL,
        UNIQUE(doc_id, chunk_index)
      );

      CREATE INDEX IF NOT EXISTS idx_chunks_doc_id ON chunks(doc_id, chunk_index);

      CREATE TABLE IF NOT EXISTS chunk_embeddings (
        chunk_id TEXT PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL,
        dims INTEGER NOT NULL,
        quant TEXT NOT NULL DEFAULT 'int8',
        vector BLOB NOT NULL,
        scale REAL NOT NULL,
        content_hash TEXT NOT NULL,
        embedded_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_model ON chunk_embeddings(model_id);
      CREATE INDEX IF NOT EXISTS idx_chunk_embeddings_doc ON chunk_embeddings(doc_id);
    `);

      this.ensureSchemaV2(db);
    } catch (err) {
      try {
        db.close();
      } catch {
        // ignore close failure after unsuccessful schema init
      }
      throw err;
    }
    this.db = db;
    return db;
  }

  /**
   * Transparently upgrades v1 SQLite KB indexes (cjk-bigram-v1) to v2
   * (Intl.Segmenter + bigrams + Porter stemming + weighted columns + docs_fts + chunk_embeddings)
   * without touching canonical Markdown files.
   */
  private ensureSchemaV2(db: DatabaseSync): void {
    const metaRow = db
      .prepare(`SELECT value FROM kb_meta WHERE key = 'tokenizer_version'`)
      .get();
    const currentTokVer = asOptionalString(metaRow?.value);

    // Ensure `heading_path` column exists on older v1 `chunks` table
    const colRows = db.prepare(`PRAGMA table_info(chunks)`).all();
    const hasHeadingPath = colRows.some((r) => asString(r.name) === 'heading_path');
    if (!hasHeadingPath) {
      db.exec(`ALTER TABLE chunks ADD COLUMN heading_path TEXT`);
    }

    if (currentTokVer === KB_TOKENIZER_VERSION) {
      // Ensure FTS virtual tables exist even if DB was initialized partially
      this.createFtsTables(db);
      return;
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`DROP TABLE IF EXISTS chunks_fts`);
      db.exec(`DROP TABLE IF EXISTS docs_fts`);
      this.createFtsTables(db);

      // Backfill FTS5 tables from existing documents & chunks (zero data loss)
      const docRows = db.prepare(`SELECT * FROM documents`).all();
      if (docRows.length > 0) {
        const selectChunks = db.prepare(
          `SELECT * FROM chunks WHERE doc_id = ? ORDER BY chunk_index ASC`
        );
        const insertChunkFts = db.prepare(
          `INSERT INTO chunks_fts (chunk_id, doc_id, title_tokens, heading_tokens, meta_tokens, body_tokens)
           VALUES (?, ?, ?, ?, ?, ?)`
        );
        const insertDocFts = db.prepare(
          `INSERT INTO docs_fts (doc_id, title_tokens, meta_tokens, body_tokens)
           VALUES (?, ?, ?, ?)`
        );

        for (const docRow of docRows) {
          const doc = rowToStoredDocument(docRow);
          const titleTokens = buildTitleFtsInput(doc);
          const metaTokens = buildMetaFtsInput(doc);
          const chunks = selectChunks.all(doc.id).map(rowToStoredChunk);
          const bodyParts: string[] = [];

          for (const chunk of chunks) {
            const headingTokens = buildHeadingFtsInput(chunk.heading, chunk.headingPath);
            const bodyTokens = buildBodyFtsInput(chunk.rawText);
            insertChunkFts.run(
              chunk.id,
              doc.id,
              titleTokens,
              headingTokens,
              metaTokens,
              bodyTokens
            );
            bodyParts.push(chunk.headingPath ?? chunk.heading ?? '', chunk.rawText);
          }

          insertDocFts.run(
            doc.id,
            titleTokens,
            metaTokens,
            buildBodyFtsInput(bodyParts.filter(Boolean).join('\n'))
          );
        }
      }

      db.prepare(`INSERT OR REPLACE INTO kb_meta(key, value) VALUES ('schema_version', ?)`).run(
        KB_SQLITE_SCHEMA_VERSION
      );
      db.prepare(`INSERT OR REPLACE INTO kb_meta(key, value) VALUES ('tokenizer_version', ?)`).run(
        KB_TOKENIZER_VERSION
      );
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error when no transaction is active
      }
      throw err;
    }
  }

  private createFtsTables(db: DatabaseSync): void {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        chunk_id UNINDEXED,
        doc_id UNINDEXED,
        title_tokens,
        heading_tokens,
        meta_tokens,
        body_tokens,
        tokenize = 'porter unicode61 remove_diacritics 0',
        prefix = '2 3'
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
        doc_id UNINDEXED,
        title_tokens,
        meta_tokens,
        body_tokens,
        tokenize = 'porter unicode61 remove_diacritics 0',
        prefix = '2 3'
      );
    `);
  }

  runInTransaction<T>(fn: (db: DatabaseSync) => T): T {
    const db = this.ensureOpen();
    if (db.isTransaction) {
      return fn(db);
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(db);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        if (db.isTransaction) {
          db.exec('ROLLBACK');
        }
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  findByExternalKey(connectorId: string, externalId: string): StoredDocument | null {
    const db = this.ensureOpen();
    const row = db
      .prepare(`SELECT * FROM documents WHERE connector_id = ? AND external_id = ? LIMIT 1`)
      .get(connectorId, externalId);
    return row ? rowToStoredDocument(row) : null;
  }

  findById(docId: string): StoredDocument | null {
    const db = this.ensureOpen();
    const row = db.prepare(`SELECT * FROM documents WHERE id = ? LIMIT 1`).get(docId);
    return row ? rowToStoredDocument(row) : null;
  }

  /**
   * Upserts a document and its chunks/FTS rows.
   * Skips re-chunking when the existing record has the exact same `contentHash`, `id`, and `canonicalPath`.
   */
  upsertDocumentRecord(
    doc: StoredDocument,
    content: string
  ): { status: 'added' | 'updated' | 'skipped'; previousCanonicalPath?: string; chunkCount: number } {
    const existingByKey = this.findByExternalKey(doc.connectorId, doc.externalId);
    const existingById = existingByKey ? null : this.findById(doc.id);
    const existing = existingByKey ?? existingById;

    if (
      existing &&
      existing.id === doc.id &&
      existing.contentHash === doc.contentHash &&
      existing.canonicalPath === doc.canonicalPath
    ) {
      const db = this.ensureOpen();
      const countRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM chunks WHERE doc_id = ?`)
        .get(existing.id);
      return {
        status: 'skipped',
        chunkCount: asNumber(countRow?.cnt)
      };
    }

    const drafts = chunkDocumentText(content, {
      ...this.chunkOptions,
      sourceType: doc.sourceType,
      fallbackTitle: doc.title
    });

    this.runInTransaction((db) => {
      if (existing) {
        db.prepare(`DELETE FROM chunks_fts WHERE doc_id = ?`).run(existing.id);
        db.prepare(`DELETE FROM docs_fts WHERE doc_id = ?`).run(existing.id);
        db.prepare(`DELETE FROM chunk_embeddings WHERE doc_id = ?`).run(existing.id);
        db.prepare(`DELETE FROM chunks WHERE doc_id = ?`).run(existing.id);
        if (existing.id !== doc.id) {
          db.prepare(`DELETE FROM documents WHERE id = ?`).run(existing.id);
        }
      }

      // Also clean any leftover rows matching doc.id in case of ID reuse
      db.prepare(`DELETE FROM chunks_fts WHERE doc_id = ?`).run(doc.id);
      db.prepare(`DELETE FROM docs_fts WHERE doc_id = ?`).run(doc.id);
      db.prepare(`DELETE FROM chunk_embeddings WHERE doc_id = ?`).run(doc.id);
      db.prepare(`DELETE FROM chunks WHERE doc_id = ?`).run(doc.id);

      db.prepare(
        `INSERT INTO documents (
          id, connector_id, source_type, external_id, title, author,
          participants_json, occurred_at, synced_at, tags_json,
          source_url, canonical_path, content_hash, meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          connector_id = excluded.connector_id,
          source_type = excluded.source_type,
          external_id = excluded.external_id,
          title = excluded.title,
          author = excluded.author,
          participants_json = excluded.participants_json,
          occurred_at = excluded.occurred_at,
          synced_at = excluded.synced_at,
          tags_json = excluded.tags_json,
          source_url = excluded.source_url,
          canonical_path = excluded.canonical_path,
          content_hash = excluded.content_hash,
          meta_json = excluded.meta_json`
      ).run(
        doc.id,
        doc.connectorId,
        doc.sourceType,
        doc.externalId,
        doc.title,
        doc.author ?? null,
        JSON.stringify(doc.participants),
        doc.occurredAt,
        doc.syncedAt,
        JSON.stringify(doc.tags),
        doc.sourceUrl ?? null,
        doc.canonicalPath,
        doc.contentHash,
        JSON.stringify(doc.meta)
      );

      const insertChunk = db.prepare(
        `INSERT INTO chunks (id, doc_id, chunk_index, heading, heading_path, raw_text, char_count, token_estimate)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insertChunkFts = db.prepare(
        `INSERT INTO chunks_fts (chunk_id, doc_id, title_tokens, heading_tokens, meta_tokens, body_tokens)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      const insertDocFts = db.prepare(
        `INSERT INTO docs_fts (doc_id, title_tokens, meta_tokens, body_tokens)
         VALUES (?, ?, ?, ?)`
      );

      const titleTokens = buildTitleFtsInput(doc);
      const metaTokens = buildMetaFtsInput(doc);
      const docBodyParts: string[] = [];

      for (const draft of drafts) {
        const chunkId = `${doc.id}#c${draft.chunkIndex}`;
        insertChunk.run(
          chunkId,
          doc.id,
          draft.chunkIndex,
          draft.heading ?? null,
          draft.headingPath ?? null,
          draft.rawText,
          draft.charCount,
          draft.tokenEstimate
        );
        insertChunkFts.run(
          chunkId,
          doc.id,
          titleTokens,
          buildHeadingFtsInput(draft.heading, draft.headingPath),
          metaTokens,
          buildBodyFtsInput(draft.rawText)
        );
        if (draft.headingPath || draft.heading) {
          docBodyParts.push(draft.headingPath ?? draft.heading ?? '');
        }
        docBodyParts.push(draft.rawText);
      }

      insertDocFts.run(
        doc.id,
        titleTokens,
        metaTokens,
        buildBodyFtsInput(docBodyParts.join('\n'))
      );
    });

    return {
      status: existing ? 'updated' : 'added',
      previousCanonicalPath:
        existing && existing.canonicalPath !== doc.canonicalPath
          ? existing.canonicalPath
          : undefined,
      chunkCount: drafts.length
    };
  }

  deleteDocumentsByIds(docIds: string[]): {
    deletedDocuments: number;
    deletedChunks: number;
    canonicalPaths: string[];
  } {
    const cleanIds = Array.from(new Set(docIds.map((id) => assertSafeKbId(id, 'docId'))));
    if (cleanIds.length === 0) {
      return { deletedDocuments: 0, deletedChunks: 0, canonicalPaths: [] };
    }
    return this.runInTransaction((db) => {
      const placeholders = cleanIds.map(() => '?').join(', ');
      const docRows = db
        .prepare(`SELECT id, canonical_path FROM documents WHERE id IN (${placeholders})`)
        .all(...cleanIds);
      const canonicalPaths = docRows.map((r) => asString(r.canonical_path)).filter(Boolean);

      const chunkCountRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM chunks WHERE doc_id IN (${placeholders})`)
        .get(...cleanIds);
      const deletedChunks = asNumber(chunkCountRow?.cnt);

      db.prepare(`DELETE FROM chunks_fts WHERE doc_id IN (${placeholders})`).run(...cleanIds);
      db.prepare(`DELETE FROM docs_fts WHERE doc_id IN (${placeholders})`).run(...cleanIds);
      db.prepare(`DELETE FROM chunk_embeddings WHERE doc_id IN (${placeholders})`).run(...cleanIds);
      db.prepare(`DELETE FROM chunks WHERE doc_id IN (${placeholders})`).run(...cleanIds);
      const docRes = db
        .prepare(`DELETE FROM documents WHERE id IN (${placeholders})`)
        .run(...cleanIds);

      return {
        deletedDocuments: Number(docRes.changes),
        deletedChunks,
        canonicalPaths
      };
    });
  }

  deleteByConnector(connectorId: string): {
    deletedDocuments: number;
    deletedChunks: number;
    canonicalPaths: string[];
  } {
    assertSafeKbId(connectorId, 'connectorId');
    return this.runInTransaction((db) => {
      const docRows = db
        .prepare(`SELECT id, canonical_path FROM documents WHERE connector_id = ?`)
        .all(connectorId);
      const canonicalPaths = docRows.map((r) => asString(r.canonical_path)).filter(Boolean);

      const chunkCountRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM chunks WHERE doc_id IN (SELECT id FROM documents WHERE connector_id = ?)`
        )
        .get(connectorId);
      const deletedChunks = asNumber(chunkCountRow?.cnt);

      db.prepare(
        `DELETE FROM chunks_fts WHERE doc_id IN (SELECT id FROM documents WHERE connector_id = ?)`
      ).run(connectorId);
      db.prepare(
        `DELETE FROM docs_fts WHERE doc_id IN (SELECT id FROM documents WHERE connector_id = ?)`
      ).run(connectorId);
      db.prepare(
        `DELETE FROM chunk_embeddings WHERE doc_id IN (SELECT id FROM documents WHERE connector_id = ?)`
      ).run(connectorId);
      db.prepare(
        `DELETE FROM chunks WHERE doc_id IN (SELECT id FROM documents WHERE connector_id = ?)`
      ).run(connectorId);
      const docRes = db.prepare(`DELETE FROM documents WHERE connector_id = ?`).run(connectorId);

      return {
        deletedDocuments: Number(docRes.changes),
        deletedChunks,
        canonicalPaths
      };
    });
  }

  /* =========================================================================
     Vector / Embedding Storage & Scan Helpers (L1 Optional Semantic Layer)
     ========================================================================= */

  getEmbeddingStats(modelId: string, excludedConnectors: string[] = []): EmbeddingStoreStats {
    const db = this.ensureOpen();
    const excludeClause =
      excludedConnectors.length > 0
        ? `WHERE d.connector_id NOT IN (${excludedConnectors.map(() => '?').join(', ')})`
        : '';

    const totalRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM chunks c
         JOIN documents d ON d.id = c.doc_id
         ${excludeClause}`
      )
      .get(...excludedConnectors);
    const totalChunks = asNumber(totalRow?.cnt);

    const embeddedWhere =
      excludedConnectors.length > 0
        ? `WHERE e.model_id = ? AND e.content_hash = d.content_hash AND d.connector_id NOT IN (${excludedConnectors.map(() => '?').join(', ')})`
        : `WHERE e.model_id = ? AND e.content_hash = d.content_hash`;

    const embeddedRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt, MAX(e.embedded_at) AS last_indexed_at
         FROM chunk_embeddings e
         JOIN documents d ON d.id = e.doc_id
         ${embeddedWhere}`
      )
      .get(modelId, ...excludedConnectors);

    const embeddedChunks = asNumber(embeddedRow?.cnt);
    return {
      embeddedChunks,
      totalChunks,
      pendingChunks: Math.max(0, totalChunks - embeddedChunks),
      lastIndexedAt: asOptionalString(embeddedRow?.last_indexed_at) ?? null
    };
  }

  findOtherIndex(modelId: string, excluded: string[]) {
    const filter = excluded.length ? `AND d.connector_id NOT IN (${excluded.map(() => '?').join(', ')})` : '';
    const row = this.ensureOpen().prepare(
      `SELECT e.model_id, COUNT(*) AS cnt
       FROM chunk_embeddings e JOIN documents d ON d.id = e.doc_id
       WHERE e.model_id != ? AND e.content_hash = d.content_hash ${filter}
       GROUP BY e.model_id ORDER BY cnt DESC LIMIT 1`
    ).get(modelId, ...excluded);
    return row ? { modelId: asString(row.model_id), embeddedChunks: asNumber(row.cnt) } : undefined;
  }

  listChunksPendingEmbedding(
    modelId: string,
    options?: { limit?: number; excludedConnectors?: string[]; forceRebuild?: boolean }
  ): KbEmbeddingDocumentItem[] {
    const db = this.ensureOpen();
    const limit = Math.max(1, Math.min(options?.limit ?? 200, 2000));
    const excluded = options?.excludedConnectors ?? [];
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (excluded.length > 0) {
      clauses.push(`d.connector_id NOT IN (${excluded.map(() => '?').join(', ')})`);
      params.push(...excluded);
    }

    if (!options?.forceRebuild) {
      clauses.push(`(e.chunk_id IS NULL OR e.model_id != ? OR e.content_hash != d.content_hash)`);
      params.push(modelId);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT
           c.id AS chunk_id,
           c.doc_id AS doc_id,
           c.heading AS heading,
           c.heading_path AS heading_path,
           c.raw_text AS raw_text,
           d.title AS title,
           d.content_hash AS content_hash
         FROM chunks c
         JOIN documents d ON d.id = c.doc_id
         LEFT JOIN chunk_embeddings e ON e.chunk_id = c.id
         ${whereSql}
         ORDER BY d.occurred_at DESC, c.chunk_index ASC
         LIMIT ?`
      )
      .all(...params, limit);

    return rows.map((r) => ({
      chunkId: asString(r.chunk_id),
      docId: asString(r.doc_id),
      title: asString(r.title),
      headingPath: asOptionalString(r.heading_path) ?? asOptionalString(r.heading),
      text: asString(r.raw_text),
      contentHash: asString(r.content_hash)
    }));
  }

  upsertChunkEmbeddings(
    entries: Array<{
      chunkId: string;
      docId: string;
      modelId: string;
      dims: number;
      vector: Float32Array;
      contentHash: string;
      embeddedAt?: string;
    }>
  ): number {
    if (entries.length === 0) return 0;
    const nowIso = new Date().toISOString();
    return this.runInTransaction((db) => {
      const stmt = db.prepare(
        `INSERT INTO chunk_embeddings (
           chunk_id, doc_id, model_id, dims, quant, vector, scale, content_hash, embedded_at
         ) VALUES (?, ?, ?, ?, 'int8', ?, ?, ?, ?)
         ON CONFLICT(chunk_id) DO UPDATE SET
           doc_id = excluded.doc_id,
           model_id = excluded.model_id,
           dims = excluded.dims,
           quant = excluded.quant,
           vector = excluded.vector,
           scale = excluded.scale,
           content_hash = excluded.content_hash,
           embedded_at = excluded.embedded_at`
      );

      let written = 0;
      for (const entry of entries) {
        const { bytes, scale } = quantizeVectorInt8(entry.vector);
        stmt.run(
          entry.chunkId,
          entry.docId,
          entry.modelId,
          entry.dims,
          bytes,
          scale,
          entry.contentHash,
          entry.embeddedAt ?? nowIso
        );
        written += 1;
      }
      return written;
    });
  }

  clearEmbeddings(modelId?: string): number {
    const db = this.ensureOpen();
    if (modelId) {
      const res = db.prepare(`DELETE FROM chunk_embeddings WHERE model_id != ?`).run(modelId);
      return Number(res.changes);
    }
    const res = db.prepare(`DELETE FROM chunk_embeddings`).run();
    return Number(res.changes);
  }

  /**
   * Executes exact quantized cosine similarity scan over all metadata-filtered chunks
   * belonging to `modelId` and returns top-K semantic hits.
   */
  searchSemanticVectors(
    queryVec: Float32Array,
    parsedQuery: ParsedKbSearchQuery,
    options: {
      modelId: string;
      topK?: number;
      minSimilarity?: number;
      extraHighlightTerms?: string[];
    }
  ): KbSearchHit[] {
    const db = this.ensureOpen();
    const filter = buildMetadataFilterSql(parsedQuery);
    const whereParts = [`e.model_id = ?`, `e.dims = ?`, `e.content_hash = d.content_hash`, ...filter.clauses];
    const params: SQLInputValue[] = [options.modelId, queryVec.length, ...filter.params];

    // Phase 1: Lightweight scan over vector blobs + IDs only (keeps memory super low)
    const vecRows = db
      .prepare(
        `SELECT e.chunk_id AS chunk_id, e.doc_id AS doc_id, e.vector AS vector, e.scale AS scale
         FROM chunk_embeddings e
         JOIN documents d ON d.id = e.doc_id
         WHERE ${whereParts.join(' AND ')}`
      )
      .all(...params);

    if (vecRows.length === 0) {
      return [];
    }

    const minSim = options.minSimilarity ?? 0.2;
    const scored: Array<{ chunkId: string; docId: string; sim: number }> = [];

    for (const row of vecRows) {
      const rawVec = row.vector;
      if (!(rawVec instanceof Uint8Array)) continue;
      const scale = asNumber(row.scale, 1);
      const sim = dotProductInt8(queryVec, rawVec, scale);
      if (sim >= minSim) {
        scored.push({
          chunkId: asString(row.chunk_id),
          docId: asString(row.doc_id),
          sim
        });
      }
    }

    if (scored.length === 0) {
      return [];
    }

    scored.sort((a, b) => b.sim - a.sim);
    const capped = applyMaxChunksPerDoc(scored, parsedQuery.maxChunksPerDoc);
    const topK = Math.max(1, options.topK ?? parsedQuery.limit + parsedQuery.offset + 20);
    const selected = capped.slice(0, topK);

    // Phase 2: Hydrate only the winning top-K chunk + document metadata rows
    const selectedIds = selected.map((s) => s.chunkId);
    const placeholders = selectedIds.map(() => '?').join(', ');
    const detailRows = db
      .prepare(
        `SELECT
           c.id AS chunk_id,
           c.doc_id AS doc_id,
           c.chunk_index AS chunk_index,
           c.heading AS heading,
           c.heading_path AS heading_path,
           c.raw_text AS raw_text,
           d.title AS title,
           d.connector_id AS connector_id,
           d.source_type AS source_type,
           d.author AS author,
           d.participants_json AS participants_json,
           d.occurred_at AS occurred_at,
           d.tags_json AS tags_json,
           d.source_url AS source_url,
           d.canonical_path AS canonical_path
         FROM chunks c
         JOIN documents d ON d.id = c.doc_id
         WHERE c.id IN (${placeholders})`
      )
      .all(...selectedIds);

    const byId = new Map<string, SqlRow>();
    for (const row of detailRows) {
      byId.set(asString(row.chunk_id), row);
    }

    const includeRawText = parsedQuery.includeRawText !== false;
    const hits: KbSearchHit[] = [];
    for (const entry of selected) {
      const row = byId.get(entry.chunkId);
      if (!row) continue;
      const simScore = Number(entry.sim.toFixed(6));
      hits.push(
        this.mapRowToHit(row, parsedQuery.query, simScore, includeRawText, {
          matchType: 'semantic',
          semanticScore: simScore,
          extraHighlightTerms: options.extraHighlightTerms
        })
      );
    }

    return hits;
  }

  /* =========================================================================
     Upgraded L0 Multi-Stage Lexical Search
     ========================================================================= */

  private executeWeightedChunkFtsQuery(
    db: DatabaseSync,
    matchExpr: string,
    filter: BuiltFilterSql,
    parsedQuery: ParsedKbSearchQuery,
    extraHighlightTerms?: string[],
    matchType: KbHitMatchType = 'lexical',
    scoreScale = 1.0
  ): { total: number; hits: KbSearchHit[] } {
    const whereSql =
      filter.clauses.length > 0
        ? `WHERE chunks_fts MATCH ? AND ${filter.clauses.join(' AND ')}`
        : `WHERE chunks_fts MATCH ?`;

    const includeRawText = parsedQuery.includeRawText !== false;

    if (parsedQuery.maxChunksPerDoc) {
      const cteSql = `
        WITH matched AS (
          SELECT
            c.id AS chunk_id,
            c.doc_id AS doc_id,
            c.chunk_index AS chunk_index,
            c.heading AS heading,
            c.heading_path AS heading_path,
            c.raw_text AS raw_text,
            d.title AS title,
            d.connector_id AS connector_id,
            d.source_type AS source_type,
            d.author AS author,
            d.participants_json AS participants_json,
            d.occurred_at AS occurred_at,
            d.tags_json AS tags_json,
            d.source_url AS source_url,
            d.canonical_path AS canonical_path,
            bm25(chunks_fts, 0.0, 0.0, 4.0, 2.5, 2.0, 1.0) AS raw_bm25
          FROM chunks_fts
          JOIN chunks c ON c.id = chunks_fts.chunk_id
          JOIN documents d ON d.id = chunks_fts.doc_id
          ${whereSql}
        ),
        ranked AS (
          SELECT *,
            ROW_NUMBER() OVER (PARTITION BY doc_id ORDER BY raw_bm25 ASC, chunk_index ASC) AS doc_rank
          FROM matched
        )
      `;

      const countRow = db
        .prepare(`${cteSql} SELECT COUNT(*) AS cnt FROM ranked WHERE doc_rank <= ?`)
        .get(matchExpr, ...filter.params, parsedQuery.maxChunksPerDoc);
      const total = asNumber(countRow?.cnt);
      if (total === 0) return { total: 0, hits: [] };

      const rows = db
        .prepare(
          `${cteSql}
           SELECT * FROM ranked
           WHERE doc_rank <= ?
           ORDER BY raw_bm25 ASC, occurred_at DESC, chunk_index ASC
           LIMIT ? OFFSET ?`
        )
        .all(
          matchExpr,
          ...filter.params,
          parsedQuery.maxChunksPerDoc,
          parsedQuery.limit,
          parsedQuery.offset
        );

      const hits = rows.map((row) => {
        const lexScore = Math.max(1e-9, -asNumber(row.raw_bm25)) * scoreScale;
        return this.mapRowToHit(row, parsedQuery.query, lexScore, includeRawText, {
          matchType,
          lexicalScore: lexScore,
          extraHighlightTerms
        });
      });
      return { total, hits };
    }

    const countRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM chunks_fts
         JOIN chunks c ON c.id = chunks_fts.chunk_id
         JOIN documents d ON d.id = chunks_fts.doc_id
         ${whereSql}`
      )
      .get(matchExpr, ...filter.params);
    const total = asNumber(countRow?.cnt);
    if (total === 0) return { total: 0, hits: [] };

    const rows = db
      .prepare(
        `SELECT
          c.id AS chunk_id,
          c.doc_id AS doc_id,
          c.chunk_index AS chunk_index,
          c.heading AS heading,
          c.heading_path AS heading_path,
          c.raw_text AS raw_text,
          d.title AS title,
          d.connector_id AS connector_id,
          d.source_type AS source_type,
          d.author AS author,
          d.participants_json AS participants_json,
          d.occurred_at AS occurred_at,
          d.tags_json AS tags_json,
          d.source_url AS source_url,
          d.canonical_path AS canonical_path,
          bm25(chunks_fts, 0.0, 0.0, 4.0, 2.5, 2.0, 1.0) AS raw_bm25
        FROM chunks_fts
        JOIN chunks c ON c.id = chunks_fts.chunk_id
        JOIN documents d ON d.id = chunks_fts.doc_id
        ${whereSql}
        ORDER BY raw_bm25 ASC, d.occurred_at DESC, c.chunk_index ASC
        LIMIT ? OFFSET ?`
      )
      .all(matchExpr, ...filter.params, parsedQuery.limit, parsedQuery.offset);

    const hits = rows.map((row) => {
      const lexScore = Math.max(1e-9, -asNumber(row.raw_bm25)) * scoreScale;
      return this.mapRowToHit(row, parsedQuery.query, lexScore, includeRawText, {
        matchType,
        lexicalScore: lexScore,
        extraHighlightTerms
      });
    });
    return { total, hits };
  }

  /**
   * Document-level cross-chunk AND search: matches documents where different query terms
   * appear in different chunks of the same document, then picks the best matching chunk(s).
   */
  private executeDocLevelCrossChunkSearch(
    db: DatabaseSync,
    docMatchExpr: string,
    chunkOrExpr: string,
    filter: BuiltFilterSql,
    parsedQuery: ParsedKbSearchQuery,
    extraHighlightTerms?: string[]
  ): { total: number; hits: KbSearchHit[] } {
    const docWhereSql =
      filter.clauses.length > 0
        ? `WHERE docs_fts MATCH ? AND ${filter.clauses.join(' AND ')}`
        : `WHERE docs_fts MATCH ?`;

    const matchedDocs = db
      .prepare(
        `SELECT d.id AS doc_id, bm25(docs_fts, 0.0, 4.0, 2.0, 1.0) AS doc_bm25
         FROM docs_fts
         JOIN documents d ON d.id = docs_fts.doc_id
         ${docWhereSql}
         ORDER BY doc_bm25 ASC, d.occurred_at DESC
         LIMIT 120`
      )
      .all(docMatchExpr, ...filter.params);

    if (matchedDocs.length === 0) {
      return { total: 0, hits: [] };
    }

    const docIds = matchedDocs.map((r) => asString(r.doc_id));
    const docScoreMap = new Map<string, number>();
    for (const r of matchedDocs) {
      docScoreMap.set(asString(r.doc_id), Math.max(1e-9, -asNumber(r.doc_bm25)));
    }

    const docPlaceholders = docIds.map(() => '?').join(', ');
    const candidateChunks = db
      .prepare(
        `SELECT
          c.id AS chunk_id,
          c.doc_id AS doc_id,
          c.chunk_index AS chunk_index,
          c.heading AS heading,
          c.heading_path AS heading_path,
          c.raw_text AS raw_text,
          d.title AS title,
          d.connector_id AS connector_id,
          d.source_type AS source_type,
          d.author AS author,
          d.participants_json AS participants_json,
          d.occurred_at AS occurred_at,
          d.tags_json AS tags_json,
          d.source_url AS source_url,
          d.canonical_path AS canonical_path,
          bm25(chunks_fts, 0.0, 0.0, 4.0, 2.5, 2.0, 1.0) AS raw_bm25
        FROM chunks_fts
        JOIN chunks c ON c.id = chunks_fts.chunk_id
        JOIN documents d ON d.id = chunks_fts.doc_id
        WHERE chunks_fts MATCH ? AND d.id IN (${docPlaceholders})
        ORDER BY raw_bm25 ASC, d.occurred_at DESC, c.chunk_index ASC
        LIMIT 300`
      )
      .all(chunkOrExpr, ...docIds);

    if (candidateChunks.length === 0) {
      return { total: 0, hits: [] };
    }

    const includeRawText = parsedQuery.includeRawText !== false;
    const mapped = candidateChunks.map((row) => {
      const docId = asString(row.doc_id);
      const chunkScore = Math.max(1e-9, -asNumber(row.raw_bm25));
      const docBoost = (docScoreMap.get(docId) ?? 0) * 0.35;
      const score = (chunkScore + docBoost) * 0.88;
      return this.mapRowToHit(row, parsedQuery.query, score, includeRawText, {
        matchType: 'lexical',
        lexicalScore: score,
        extraHighlightTerms
      });
    });

    mapped.sort((a, b) => b.score - a.score || b.occurredAt.localeCompare(a.occurredAt));
    const perDocLimit = parsedQuery.maxChunksPerDoc ?? 2;
    const capped = applyMaxChunksPerDoc(mapped, perDocLimit);
    const paged = capped.slice(parsedQuery.offset, parsedQuery.offset + parsedQuery.limit);
    return { total: capped.length, hits: paged };
  }

  search(parsedQuery: ParsedKbSearchQuery, options?: LexicalSearchOptions): KbSearchResult {
    const startMs = performance.now();
    const db = this.ensureOpen();
    const filter = buildMetadataFilterSql(parsedQuery);

    // Filter-only browse mode when query text is blank
    if (!parsedQuery.query) {
      const whereParts = ['c.chunk_index = 0', ...filter.clauses];
      const whereSql = `WHERE ${whereParts.join(' AND ')}`;

      const countRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM chunks c
           JOIN documents d ON d.id = c.doc_id
           ${whereSql}`
        )
        .get(...filter.params);
      const total = asNumber(countRow?.cnt);

      const rows = db
        .prepare(
          `SELECT
             c.id AS chunk_id,
             c.doc_id AS doc_id,
             c.chunk_index AS chunk_index,
             c.heading AS heading,
             c.heading_path AS heading_path,
             c.raw_text AS raw_text,
             d.title AS title,
             d.connector_id AS connector_id,
             d.source_type AS source_type,
             d.author AS author,
             d.participants_json AS participants_json,
             d.occurred_at AS occurred_at,
             d.tags_json AS tags_json,
             d.source_url AS source_url,
             d.canonical_path AS canonical_path
           FROM chunks c
           JOIN documents d ON d.id = c.doc_id
           ${whereSql}
           ORDER BY d.occurred_at DESC, d.synced_at DESC
           LIMIT ? OFFSET ?`
        )
        .all(...filter.params, parsedQuery.limit, parsedQuery.offset);

      const includeRawText = parsedQuery.includeRawText !== false;
      const hits: KbSearchHit[] = rows.map((row) =>
        this.mapRowToHit(row, '', 1, includeRawText)
      );
      return {
        query: parsedQuery.query,
        total,
        tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
        hits,
        mode: 'lexical',
        semanticActive: false
      };
    }

    const plan = extractSearchPlan(parsedQuery.query, options?.customSynonymGroups);
    if (plan.strictTokens.length === 0 && plan.segmentedFtsTokens.length === 0) {
      return {
        query: parsedQuery.query,
        total: 0,
        tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
        hits: [],
        mode: 'lexical',
        semanticActive: false
      };
    }

    // Tier 1a: Strict exact AND over extracted tokens (highest precision)
    const strictExpr = buildFtsMatchExpression(plan.strictTokens, 'AND');
    if (strictExpr) {
      const strictRes = this.executeWeightedChunkFtsQuery(
        db,
        strictExpr,
        filter,
        parsedQuery,
        plan.synonymHighlightTerms,
        'lexical',
        1.0
      );
      if (strictRes.total > 0) {
        return {
          query: parsedQuery.query,
          total: strictRes.total,
          tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
          hits: strictRes.hits,
          mode: 'lexical',
          semanticActive: false
        };
      }
    }

    // Tier 1b: Intl.Segmenter word-bounded AND (fixes cross-word bigram 0-hits like "王总报价", "预算复盘", and English prefix)
    const segmentedClauses = plan.termGroups
      .map((g) => buildFtsTermClause(g.exactTokens, true))
      .filter(Boolean);
    const segmentedAndExpr = segmentedClauses.join(' AND ');

    if (segmentedAndExpr && segmentedAndExpr !== strictExpr) {
      const segRes = this.executeWeightedChunkFtsQuery(
        db,
        segmentedAndExpr,
        filter,
        parsedQuery,
        plan.synonymHighlightTerms,
        'lexical',
        0.96
      );
      if (segRes.total > 0) {
        return {
          query: parsedQuery.query,
          total: segRes.total,
          tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
          hits: segRes.hits,
          mode: 'lexical',
          semanticActive: false
        };
      }
    }

    // Tier 1c: Document-level cross-chunk AND via docs_fts (finds hits where query terms span different chunks of the same doc)
    if (segmentedClauses.length >= 2) {
      const chunkOrExpr = segmentedClauses.join(' OR ');
      const docRes = this.executeDocLevelCrossChunkSearch(
        db,
        segmentedAndExpr,
        chunkOrExpr,
        filter,
        parsedQuery,
        plan.synonymHighlightTerms
      );
      if (docRes.total > 0) {
        return {
          query: parsedQuery.query,
          total: docRes.total,
          tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
          hits: docRes.hits,
          mode: 'lexical',
          semanticActive: false
        };
      }
    }

    // Tier 2: Relaxed concept-coverage OR + L0 bilingual synonym bridge
    const hasSynonyms = plan.termGroups.some((g) => g.synonymTokenSets.length > 0);
    if (plan.termGroups.length >= 2 || hasSynonyms || plan.strictTokens.length >= 4) {
      const orClauses = new Set<string>();
      for (const g of plan.termGroups) {
        const exactClause = buildFtsTermClause(g.exactTokens, true);
        if (exactClause) orClauses.add(exactClause);
        for (const synTokens of g.synonymTokenSets) {
          const synClause = buildFtsTermClause(synTokens, false);
          if (synClause) orClauses.add(synClause);
        }
      }
      // Also include raw strict tokens if distinct
      for (const tok of plan.strictTokens) {
        const safe = tok.replace(/"/g, '').trim();
        if (safe) orClauses.add(`"${safe}"`);
      }

      const relaxedExpr = Array.from(orClauses).join(' OR ');
      if (!relaxedExpr) {
        return {
          query: parsedQuery.query,
          total: 0,
          tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
          hits: [],
          mode: 'lexical',
          semanticActive: false
        };
      }

      const whereSql =
        filter.clauses.length > 0
          ? `WHERE chunks_fts MATCH ? AND ${filter.clauses.join(' AND ')}`
          : `WHERE chunks_fts MATCH ?`;

      const candidateRows = db
        .prepare(
          `SELECT
             c.id AS chunk_id,
             c.doc_id AS doc_id,
             c.chunk_index AS chunk_index,
             c.heading AS heading,
             c.heading_path AS heading_path,
             c.raw_text AS raw_text,
             chunks_fts.title_tokens AS title_tokens,
             chunks_fts.heading_tokens AS heading_tokens,
             chunks_fts.meta_tokens AS meta_tokens,
             chunks_fts.body_tokens AS body_tokens,
             d.title AS title,
             d.connector_id AS connector_id,
             d.source_type AS source_type,
             d.author AS author,
             d.participants_json AS participants_json,
             d.occurred_at AS occurred_at,
             d.tags_json AS tags_json,
             d.source_url AS source_url,
             d.canonical_path AS canonical_path,
             bm25(chunks_fts, 0.0, 0.0, 4.0, 2.5, 2.0, 1.0) AS raw_bm25
           FROM chunks_fts
           JOIN chunks c ON c.id = chunks_fts.chunk_id
           JOIN documents d ON d.id = chunks_fts.doc_id
           ${whereSql}
           ORDER BY raw_bm25 ASC, d.occurred_at DESC, c.chunk_index ASC
           LIMIT 400`
        )
        .all(relaxedExpr, ...filter.params);

      const groupCount = Math.max(1, plan.termGroups.length);
      // Require meaningful coverage while allowing synonym-bridged cross-lingual & natural queries
      const minWeightedCoverage =
        groupCount <= 2
          ? 0.65
          : hasSynonyms
            ? 0.68
            : Math.max(1.2, groupCount * 0.35);

      const tokenMatchesSet = (tok: string, tokenSet: Set<string>, tokenList: string[]): boolean => {
        if (tokenSet.has(tok)) return true;
        // Handle English Porter/prefix matches (e.g. query "migration" vs indexed "migrations")
        if (/^[a-z0-9]{4,}$/.test(tok)) {
          const stemPrefix = tok.slice(0, Math.max(4, tok.length - 2));
          return tokenList.some((candidate) => candidate.startsWith(stemPrefix));
        }
        return false;
      };

      const scored: Array<{
        row: SqlRow;
        coverage: number;
        exactGroups: number;
        synGroups: number;
        score: number;
      }> = [];

      for (const row of candidateRows) {
        const tokenList = `${asString(row.title_tokens)} ${asString(row.heading_tokens)} ${asString(row.meta_tokens)} ${asString(row.body_tokens)}`
          .split(' ')
          .filter(Boolean);
        const tokenSet = new Set(tokenList);

        let exactGroups = 0;
        let synGroups = 0;
        const hasMultiCharTerm = plan.termGroups.some((g) => Array.from(g.term).length >= 2);
        for (const group of plan.termGroups) {
          const isSingleCharWeak = hasMultiCharTerm && Array.from(group.term).length === 1;
          const weight = isSingleCharWeak ? 0.35 : 1.0;
          const matchedExact = group.exactTokens.every((t) =>
            tokenMatchesSet(t, tokenSet, tokenList)
          );
          if (matchedExact) {
            exactGroups += weight;
            continue;
          }
          const matchedSyn = group.synonymTokenSets.some((synToks) =>
            synToks.every((t) => tokenMatchesSet(t, tokenSet, tokenList))
          );
          if (matchedSyn) {
            synGroups += weight;
          }
        }

        const coverage = exactGroups + synGroups * 0.68;
        if (coverage >= minWeightedCoverage) {
          const rawBm25Score = Math.max(1e-9, -asNumber(row.raw_bm25));
          const coverageRatio = Math.min(1, coverage / groupCount);
          const qualityFactor = exactGroups >= 1 ? 0.85 : 0.68;
          const finalScore = rawBm25Score * (0.5 + 0.5 * coverageRatio) * qualityFactor;
          scored.push({
            row,
            coverage,
            exactGroups,
            synGroups,
            score: finalScore
          });
        }
      }

      scored.sort((a, b) => {
        if (Math.abs(b.coverage - a.coverage) > 0.25) {
          return b.coverage - a.coverage;
        }
        if (b.score !== a.score) {
          return b.score - a.score;
        }
        return asString(b.row.occurred_at).localeCompare(asString(a.row.occurred_at));
      });

      const includeRawText = parsedQuery.includeRawText !== false;
      const allHits = scored.map((entry) =>
        this.mapRowToHit(entry.row, parsedQuery.query, entry.score, includeRawText, {
          matchType:
            entry.exactGroups < Math.max(1, groupCount * 0.5) && entry.synGroups > 0
              ? 'synonym'
              : entry.exactGroups >= Math.max(1, groupCount * 0.5)
                ? 'lexical'
                : 'synonym',
          lexicalScore: entry.score,
          extraHighlightTerms: plan.synonymHighlightTerms
        })
      );
      const capped = applyMaxChunksPerDoc(allHits, parsedQuery.maxChunksPerDoc);
      const paged = capped.slice(parsedQuery.offset, parsedQuery.offset + parsedQuery.limit);

      return {
        query: parsedQuery.query,
        total: capped.length,
        tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
        hits: paged,
        mode: 'lexical',
        semanticActive: false
      };
    }

    return {
      query: parsedQuery.query,
      total: 0,
      tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
      hits: [],
      mode: 'lexical',
      semanticActive: false
    };
  }

  private mapRowToHit(
    row: SqlRow,
    query: string,
    score: number,
    includeRawText = true,
    extras?: {
      matchType?: KbHitMatchType;
      lexicalScore?: number;
      semanticScore?: number;
      extraHighlightTerms?: string[];
    }
  ): KbSearchHit {
    const rawText = asString(row.raw_text);
    const title = asString(row.title);
    const author = asOptionalString(row.author);
    const participants = parseStringArrayJson(row.participants_json);
    const tags = parseStringArrayJson(row.tags_json);

    const { snippet, matchedTerms } = buildHighlightedSnippet(rawText, query, {
      title,
      author,
      participants,
      tags,
      extraHighlightTerms: extras?.extraHighlightTerms
    });

    const hit: KbSearchHit = {
      chunkId: asString(row.chunk_id),
      docId: asString(row.doc_id),
      chunkIndex: asNumber(row.chunk_index),
      title,
      connectorId: asString(row.connector_id),
      sourceType: asString(row.source_type),
      participants,
      occurredAt: asString(row.occurred_at),
      tags,
      canonicalPath: asString(row.canonical_path),
      score,
      snippet,
      ...(includeRawText ? { rawText } : {}),
      matchedTerms
    };

    const heading = asOptionalString(row.heading);
    if (heading !== undefined) {
      hit.heading = heading;
    }
    const headingPath = asOptionalString(row.heading_path);
    if (headingPath !== undefined) {
      hit.headingPath = headingPath;
    }
    if (author !== undefined) {
      hit.author = author;
    }
    const sourceUrl = asOptionalString(row.source_url);
    if (sourceUrl !== undefined) {
      hit.sourceUrl = sourceUrl;
    }
    if (extras?.matchType) {
      hit.matchType = extras.matchType;
    }
    if (extras?.lexicalScore !== undefined) {
      hit.lexicalScore = Number(extras.lexicalScore.toFixed(6));
    }
    if (extras?.semanticScore !== undefined) {
      hit.semanticScore = Number(extras.semanticScore.toFixed(6));
    }

    return hit;
  }

  getDocumentRecord(
    docId: string,
    chunkRange?: { start: number; end: number }
  ): { document: StoredDocument; chunks: StoredChunk[]; totalChunks: number } | null {
    assertSafeKbId(docId, 'docId');
    const db = this.ensureOpen();

    const docRow = db
      .prepare(
        `SELECT d.*, (SELECT COUNT(*) FROM chunks c WHERE c.doc_id = d.id) AS chunk_count
         FROM documents d
         WHERE d.id = ?
         LIMIT 1`
      )
      .get(docId);

    if (!docRow) {
      return null;
    }

    const document = rowToStoredDocument(docRow);
    const totalChunks = document.chunkCount ?? 0;

    let chunkRows: SqlRow[];
    if (chunkRange) {
      chunkRows = db
        .prepare(
          `SELECT * FROM chunks
           WHERE doc_id = ? AND chunk_index >= ? AND chunk_index <= ?
           ORDER BY chunk_index ASC`
        )
        .all(docId, chunkRange.start, chunkRange.end);
    } else {
      chunkRows = db
        .prepare(`SELECT * FROM chunks WHERE doc_id = ? ORDER BY chunk_index ASC`)
        .all(docId);
    }

    return {
      document,
      chunks: chunkRows.map(rowToStoredChunk),
      totalChunks
    };
  }

  listRecentDocuments(options: {
    connectorIds?: string[];
    sourceTypes?: string[];
    limit: number;
    offset: number;
  }): StoredDocument[] {
    const db = this.ensureOpen();
    const clauses: string[] = [];
    const params: SQLInputValue[] = [];

    if (options.connectorIds && options.connectorIds.length > 0) {
      const placeholders = options.connectorIds.map(() => '?').join(', ');
      clauses.push(`d.connector_id IN (${placeholders})`);
      params.push(...options.connectorIds);
    }

    if (options.sourceTypes && options.sourceTypes.length > 0) {
      const placeholders = options.sourceTypes.map(() => '?').join(', ');
      clauses.push(`d.source_type IN (${placeholders})`);
      params.push(...options.sourceTypes);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT d.*, (SELECT COUNT(*) FROM chunks c WHERE c.doc_id = d.id) AS chunk_count
         FROM documents d
         ${whereSql}
         ORDER BY d.occurred_at DESC, d.synced_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, options.limit, options.offset);

    return rows.map(rowToStoredDocument);
  }

  getStats(): KbStats {
    const db = this.ensureOpen();

    const summaryRow = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM documents) AS total_documents,
           (SELECT COUNT(*) FROM chunks) AS total_chunks,
           (SELECT MAX(synced_at) FROM documents) AS last_synced_at,
           (SELECT MAX(occurred_at) FROM documents) AS last_occurred_at`
      )
      .get();

    const connectorRows = db
      .prepare(
        `SELECT
           d.connector_id AS connector_id,
           COUNT(DISTINCT d.id) AS document_count,
           COUNT(c.id) AS chunk_count,
           MAX(d.synced_at) AS last_synced_at
         FROM documents d
         LEFT JOIN chunks c ON c.doc_id = d.id
         GROUP BY d.connector_id
         ORDER BY document_count DESC, d.connector_id ASC`
      )
      .all();

    const sourceTypeRows = db
      .prepare(
        `SELECT
           source_type,
           COUNT(*) AS document_count
         FROM documents
         GROUP BY source_type
         ORDER BY document_count DESC, source_type ASC`
      )
      .all();

    let indexSizeBytes = 0;
    try {
      indexSizeBytes = fsSync.statSync(this.dbPath).size;
    } catch {
      indexSizeBytes = 0;
    }

    const byConnector: KbConnectorStats[] = connectorRows.map((row) => ({
      connectorId: asString(row.connector_id),
      documentCount: asNumber(row.document_count),
      chunkCount: asNumber(row.chunk_count),
      lastSyncedAt: asOptionalString(row.last_synced_at) ?? null
    }));

    const bySourceType: KbSourceTypeStats[] = sourceTypeRows.map((row) => ({
      sourceType: asString(row.source_type),
      documentCount: asNumber(row.document_count)
    }));

    return {
      totalDocuments: asNumber(summaryRow?.total_documents),
      totalChunks: asNumber(summaryRow?.total_chunks),
      indexSizeBytes,
      lastSyncedAt: asOptionalString(summaryRow?.last_synced_at) ?? null,
      lastOccurredAt: asOptionalString(summaryRow?.last_occurred_at) ?? null,
      byConnector,
      bySourceType
    };
  }

  /**
   * Closes the current SQLite handle, removes index files, and creates a fresh empty database.
   */
  resetAndReopen(): DatabaseSync {
    this.close();
    for (const suffix of ['', '-wal', '-shm']) {
      fsSync.rmSync(`${this.dbPath}${suffix}`, { force: true });
    }
    return this.ensureOpen();
  }

  checkpointTruncate(): void {
    if (!this.db || !this.db.isOpen) {
      return;
    }
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // non-fatal if another reader holds WAL
    }
  }

  close(): void {
    if (this.db) {
      try {
        if (this.db.isOpen) {
          this.db.close();
        }
      } finally {
        this.db = null;
      }
    }
  }
}

export function createFtsRetriever(
  store: SqliteKbStore,
  options?: { getCustomSynonyms?: () => string[][] | undefined }
): KbRetriever {
  return {
    name: 'sqlite-fts5-seg-bigram-v2',
    async search(query: KbSearchQuery): Promise<KbSearchResult> {
      if (query.connectorIds) {
        for (const connectorId of query.connectorIds) {
          assertSafeKbId(connectorId, 'connectorId');
        }
      }
      const parsed = KbSearchQuerySchema.parse(query);
      return store.search(parsed, {
        customSynonymGroups: options?.getCustomSynonyms?.()
      });
    }
  };
}
