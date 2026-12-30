import fsSync from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite';
import { type ChunkOptions, chunkDocumentText } from './chunker.js';
import { assertSafeKbId, resolveKbDbPath, resolveKbDir } from './canonical-store.js';
import {
  buildFtsMatchExpression,
  buildHighlightedSnippet,
  extractQueryTokens,
  tokenizeForFts
} from './tokenizer.js';
import type {
  KbConnectorStats,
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
  return chunk;
}

function buildTitleFtsInput(doc: StoredDocument, heading?: string): string {
  return tokenizeForFts([doc.title, heading ?? ''].filter(Boolean).join(' '));
}

function buildBodyFtsInput(doc: StoredDocument, rawText: string): string {
  return tokenizeForFts(
    [rawText, doc.author ?? '', ...doc.participants, ...doc.tags].filter(Boolean).join(' ')
  );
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

function applyMaxChunksPerDoc<T extends { docId: string }>(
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
        raw_text TEXT NOT NULL,
        char_count INTEGER NOT NULL,
        token_estimate INTEGER NOT NULL,
        UNIQUE(doc_id, chunk_index)
      );

      CREATE INDEX IF NOT EXISTS idx_chunks_doc_id ON chunks(doc_id, chunk_index);

      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        chunk_id UNINDEXED,
        doc_id UNINDEXED,
        title_tokens,
        body_tokens,
        tokenize = 'unicode61 remove_diacritics 0'
      );

      INSERT OR REPLACE INTO kb_meta(key, value) VALUES ('schema_version', '1');
      INSERT OR REPLACE INTO kb_meta(key, value) VALUES ('tokenizer_version', 'cjk-bigram-v1');
    `);

    this.db = db;
    return db;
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
      .prepare(
        `SELECT * FROM documents WHERE connector_id = ? AND external_id = ? LIMIT 1`
      )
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
      fallbackTitle: doc.title
    });

    this.runInTransaction((db) => {
      if (existing) {
        db.prepare(`DELETE FROM chunks_fts WHERE doc_id = ?`).run(existing.id);
        db.prepare(`DELETE FROM chunks WHERE doc_id = ?`).run(existing.id);
        if (existing.id !== doc.id) {
          db.prepare(`DELETE FROM documents WHERE id = ?`).run(existing.id);
        }
      }

      // Also clean any leftover rows matching doc.id in case of ID reuse
      db.prepare(`DELETE FROM chunks_fts WHERE doc_id = ?`).run(doc.id);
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
        `INSERT INTO chunks (id, doc_id, chunk_index, heading, raw_text, char_count, token_estimate)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      );
      const insertFts = db.prepare(
        `INSERT INTO chunks_fts (chunk_id, doc_id, title_tokens, body_tokens)
         VALUES (?, ?, ?, ?)`
      );

      for (const draft of drafts) {
        const chunkId = `${doc.id}#c${draft.chunkIndex}`;
        insertChunk.run(
          chunkId,
          doc.id,
          draft.chunkIndex,
          draft.heading ?? null,
          draft.rawText,
          draft.charCount,
          draft.tokenEstimate
        );
        insertFts.run(
          chunkId,
          doc.id,
          buildTitleFtsInput(doc, draft.heading),
          buildBodyFtsInput(doc, draft.rawText)
        );
      }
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

  search(parsedQuery: ParsedKbSearchQuery): KbSearchResult {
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
        hits
      };
    }

    const extracted = extractQueryTokens(parsedQuery.query);
    if (extracted.strictTokens.length === 0) {
      return {
        query: parsedQuery.query,
        total: 0,
        tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
        hits: []
      };
    }

    // Tier 1: Strict AND over extracted tokens
    const strictExpr = buildFtsMatchExpression(extracted.strictTokens, 'AND');
    const strictWhereSql =
      filter.clauses.length > 0
        ? `WHERE chunks_fts MATCH ? AND ${filter.clauses.join(' AND ')}`
        : `WHERE chunks_fts MATCH ?`;

    const strictCountRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM chunks_fts
         JOIN chunks c ON c.id = chunks_fts.chunk_id
         JOIN documents d ON d.id = chunks_fts.doc_id
         ${strictWhereSql}`
      )
      .get(strictExpr, ...filter.params);
    const strictTotal = asNumber(strictCountRow?.cnt);

    if (strictTotal > 0) {
      const baseSelect = `
        SELECT
          c.id AS chunk_id,
          c.doc_id AS doc_id,
          c.chunk_index AS chunk_index,
          c.heading AS heading,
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
          bm25(chunks_fts, 0.0, 0.0, 3.0, 1.0) AS raw_bm25
        FROM chunks_fts
        JOIN chunks c ON c.id = chunks_fts.chunk_id
        JOIN documents d ON d.id = chunks_fts.doc_id
        ${strictWhereSql}
        ORDER BY raw_bm25 ASC, d.occurred_at DESC, c.chunk_index ASC
      `;

      const includeRawText = parsedQuery.includeRawText !== false;
      if (parsedQuery.maxChunksPerDoc) {
        const allRows = db.prepare(baseSelect).all(strictExpr, ...filter.params);
        const allHits = allRows.map((row) =>
          this.mapRowToHit(
            row,
            parsedQuery.query,
            Math.max(1e-9, -asNumber(row.raw_bm25)),
            includeRawText
          )
        );
        const capped = applyMaxChunksPerDoc(allHits, parsedQuery.maxChunksPerDoc);
        const paged = capped.slice(parsedQuery.offset, parsedQuery.offset + parsedQuery.limit);
        return {
          query: parsedQuery.query,
          total: capped.length,
          tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
          hits: paged
        };
      }

      const rows = db
        .prepare(`${baseSelect} LIMIT ? OFFSET ?`)
        .all(strictExpr, ...filter.params, parsedQuery.limit, parsedQuery.offset);
      const hits = rows.map((row) =>
        this.mapRowToHit(
          row,
          parsedQuery.query,
          Math.max(1e-9, -asNumber(row.raw_bm25)),
          includeRawText
        )
      );
      return {
        query: parsedQuery.query,
        total: strictTotal,
        tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
        hits
      };
    }

    // Tier 2: Relaxed OR fallback for longer natural-language queries (>= 4 distinct tokens)
    if (extracted.strictTokens.length >= 4) {
      const relaxedExpr = buildFtsMatchExpression(extracted.strictTokens, 'OR');
      const minMatchedTokens = Math.max(2, Math.ceil(extracted.strictTokens.length * 0.4));

      const candidateRows = db
        .prepare(
          `SELECT
             c.id AS chunk_id,
             c.doc_id AS doc_id,
             c.chunk_index AS chunk_index,
             c.heading AS heading,
             c.raw_text AS raw_text,
             chunks_fts.title_tokens AS title_tokens,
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
             bm25(chunks_fts, 0.0, 0.0, 3.0, 1.0) AS raw_bm25
           FROM chunks_fts
           JOIN chunks c ON c.id = chunks_fts.chunk_id
           JOIN documents d ON d.id = chunks_fts.doc_id
           ${strictWhereSql}
           ORDER BY raw_bm25 ASC, d.occurred_at DESC, c.chunk_index ASC
           LIMIT 400`
        )
        .all(relaxedExpr, ...filter.params);

      const scored: Array<{ row: SqlRow; matchedTokenCount: number; score: number }> = [];
      for (const row of candidateRows) {
        const tokenSet = new Set(
          `${asString(row.title_tokens)} ${asString(row.body_tokens)}`.split(' ').filter(Boolean)
        );
        let matchedCount = 0;
        for (const token of extracted.strictTokens) {
          if (tokenSet.has(token)) {
            matchedCount += 1;
          }
        }
        if (matchedCount >= minMatchedTokens) {
          scored.push({
            row,
            matchedTokenCount: matchedCount,
            score: Math.max(1e-9, -asNumber(row.raw_bm25))
          });
        }
      }

      scored.sort((a, b) => {
        if (b.matchedTokenCount !== a.matchedTokenCount) {
          return b.matchedTokenCount - a.matchedTokenCount;
        }
        if (b.score !== a.score) {
          return b.score - a.score;
        }
        return asString(b.row.occurred_at).localeCompare(asString(a.row.occurred_at));
      });

      const includeRawText = parsedQuery.includeRawText !== false;
      const allHits = scored.map((entry) =>
        this.mapRowToHit(entry.row, parsedQuery.query, entry.score, includeRawText)
      );
      const capped = applyMaxChunksPerDoc(allHits, parsedQuery.maxChunksPerDoc);
      const paged = capped.slice(parsedQuery.offset, parsedQuery.offset + parsedQuery.limit);

      return {
        query: parsedQuery.query,
        total: capped.length,
        tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
        hits: paged
      };
    }

    return {
      query: parsedQuery.query,
      total: 0,
      tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
      hits: []
    };
  }

  private mapRowToHit(
    row: SqlRow,
    query: string,
    score: number,
    includeRawText = true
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
      tags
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
    if (author !== undefined) {
      hit.author = author;
    }
    const sourceUrl = asOptionalString(row.source_url);
    if (sourceUrl !== undefined) {
      hit.sourceUrl = sourceUrl;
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

export function createFtsRetriever(store: SqliteKbStore): KbRetriever {
  return {
    name: 'sqlite-fts5-cjk-bigram',
    async search(query: KbSearchQuery): Promise<KbSearchResult> {
      if (query.connectorIds) {
        for (const connectorId of query.connectorIds) {
          assertSafeKbId(connectorId, 'connectorId');
        }
      }
      const parsed = KbSearchQuerySchema.parse(query);
      return store.search(parsed);
    }
  };
}
