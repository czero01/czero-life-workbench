import fsSync from 'node:fs';
import path from 'node:path';
import { withSpaceLock } from '../schema/paths.js';
import {
  assertSafeKbId,
  computeContentHash,
  deleteCanonicalFile,
  deleteConnectorSourceFiles,
  deriveDocId,
  readCanonicalDocument,
  resolveCanonicalDocPath,
  resolveKbDbPath,
  resolveKbSourcesDir,
  scanCanonicalSourceFiles,
  writeCanonicalDocument
} from './canonical-store.js';
import { SqliteKbStore, createFtsRetriever } from './sqlite-store.js';
import {
  type CanonicalDocumentInput,
  CanonicalDocumentInputSchema,
  type DeleteByConnectorResult,
  type GetDocumentOptions,
  GetDocumentOptionsSchema,
  type KbDocumentDetail,
  type KbSearchQuery,
  KbSearchQuerySchema,
  type KbSearchResult,
  type KbStats,
  KbValidationError,
  type KnowledgeBase,
  type KnowledgeBaseOptions,
  type ListRecentDocumentsOptions,
  ListRecentDocumentsOptionsSchema,
  type ReindexResult,
  type StoredDocument,
  type UpsertDocumentsResult
} from './types.js';

export * from './types.js';
export * from './tokenizer.js';
export * from './chunker.js';
export * from './canonical-store.js';
export { SqliteKbStore, createFtsRetriever } from './sqlite-store.js';

function validateInputBatch(docs: CanonicalDocumentInput[]) {
  return docs.map((rawDoc, index) => {
    // Run explicit security checks first so path traversal always throws SecurityError
    assertSafeKbId(rawDoc?.connectorId, 'connectorId');
    if (rawDoc?.id !== undefined) {
      assertSafeKbId(rawDoc.id, 'docId');
    }

    const parsed = CanonicalDocumentInputSchema.safeParse(rawDoc);
    if (!parsed.success) {
      throw new KbValidationError(
        `Invalid document at index ${index}: ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
        parsed.error.issues
      );
    }
    return parsed.data;
  });
}

export function createKnowledgeBase(
  spaceDir: string,
  options?: KnowledgeBaseOptions
): KnowledgeBase {
  const resolvedSpaceDir = path.resolve(spaceDir);
  const sourcesDir = resolveKbSourcesDir(resolvedSpaceDir);
  const dbPath = resolveKbDbPath(resolvedSpaceDir);
  const store = new SqliteKbStore(resolvedSpaceDir, options?.chunkOptions);
  const baseRetriever = options?.retriever ?? createFtsRetriever(store);

  const kb: KnowledgeBase = {
    spaceDir: resolvedSpaceDir,
    dbPath,
    sourcesDir,
    retriever: baseRetriever,

    async upsertDocuments(docs: CanonicalDocumentInput[]): Promise<UpsertDocumentsResult> {
      const validatedDocs = validateInputBatch(docs);
      if (validatedDocs.length === 0) {
        return { added: 0, updated: 0, skipped: 0, docIds: [] };
      }

      return withSpaceLock(resolvedSpaceDir, async () => {
        store.ensureOpen();

        let added = 0;
        let updated = 0;
        let skipped = 0;
        const docIds: string[] = [];

        for (const input of validatedDocs) {
          const existing = store.findByExternalKey(input.connectorId, input.externalId);
          const docId = input.id ?? existing?.id ?? deriveDocId(input.connectorId, input.externalId);
          const syncedAt = input.syncedAt ?? new Date().toISOString();
          const contentHash = computeContentHash({
            connectorId: input.connectorId,
            sourceType: input.sourceType,
            externalId: input.externalId,
            title: input.title,
            author: input.author,
            participants: input.participants,
            occurredAt: input.occurredAt,
            tags: input.tags,
            sourceUrl: input.sourceUrl,
            meta: input.meta,
            content: input.content
          });

          const { absPath, relPath } = resolveCanonicalDocPath(
            resolvedSpaceDir,
            input.connectorId,
            input.occurredAt,
            docId
          );

          // Skip unchanged documents when both SQLite record and canonical file are intact
          if (
            existing &&
            existing.id === docId &&
            existing.contentHash === contentHash &&
            existing.canonicalPath === relPath &&
            fsSync.existsSync(absPath)
          ) {
            skipped += 1;
            docIds.push(docId);
            continue;
          }

          const storedDoc: StoredDocument = {
            id: docId,
            connectorId: input.connectorId,
            sourceType: input.sourceType,
            externalId: input.externalId,
            title: input.title,
            author: input.author,
            participants: input.participants,
            occurredAt: input.occurredAt,
            syncedAt,
            tags: input.tags,
            sourceUrl: input.sourceUrl,
            canonicalPath: relPath,
            contentHash,
            meta: input.meta
          };

          // Write transparent Markdown source atomically BEFORE indexing
          await writeCanonicalDocument(resolvedSpaceDir, storedDoc, input.content);

          const res = store.upsertDocumentRecord(storedDoc, input.content);

          // Clean up previous canonical path if document moved across YYYY-MM or docId
          if (res.previousCanonicalPath && res.previousCanonicalPath !== relPath) {
            await deleteCanonicalFile(resolvedSpaceDir, res.previousCanonicalPath).catch(
              () => undefined
            );
          }

          if (res.status === 'added') {
            added += 1;
          } else if (res.status === 'updated') {
            updated += 1;
          } else {
            skipped += 1;
          }
          docIds.push(docId);
        }

        return { added, updated, skipped, docIds };
      });
    },

    async deleteByConnector(connectorId: string): Promise<DeleteByConnectorResult> {
      const safeConnector = assertSafeKbId(connectorId, 'connectorId');
      return withSpaceLock(resolvedSpaceDir, async () => {
        const dbResult = store.deleteByConnector(safeConnector);
        const deletedFiles = await deleteConnectorSourceFiles(resolvedSpaceDir, safeConnector);
        return {
          connectorId: safeConnector,
          deletedDocuments: dbResult.deletedDocuments,
          deletedChunks: dbResult.deletedChunks,
          deletedFiles
        };
      });
    },

    async search(query: KbSearchQuery): Promise<KbSearchResult> {
      if (query.connectorIds) {
        for (const connectorId of query.connectorIds) {
          assertSafeKbId(connectorId, 'connectorId');
        }
      }
      const parsed = KbSearchQuerySchema.safeParse(query);
      if (!parsed.success) {
        throw new KbValidationError(
          `Invalid search query: ${parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`,
          parsed.error.issues
        );
      }

      const result = await baseRetriever.search(parsed.data);

      if (options?.reranker && result.hits.length > 0) {
        const startRerank = performance.now();
        const rerankedHits = await options.reranker.rerank(parsed.data, result.hits);
        return {
          ...result,
          hits: rerankedHits,
          tookMs: Number((result.tookMs + (performance.now() - startRerank)).toFixed(2))
        };
      }

      return result;
    },

    async getDocument(
      docId: string,
      docOptions?: GetDocumentOptions
    ): Promise<KbDocumentDetail | null> {
      assertSafeKbId(docId, 'docId');
      const parsedOpts = GetDocumentOptionsSchema.parse(docOptions ?? {});

      const record = store.getDocumentRecord(docId, parsedOpts.chunkRange);
      if (!record) {
        return null;
      }

      let content = '';
      const shouldIncludeContent =
        parsedOpts.includeContent !== undefined
          ? parsedOpts.includeContent
          : parsedOpts.chunkRange === undefined;
      if (shouldIncludeContent) {
        try {
          const canonical = await readCanonicalDocument(
            resolvedSpaceDir,
            record.document.canonicalPath
          );
          content = canonical.content;
        } catch {
          // Graceful fallback if canonical file was externally moved/removed
          const allChunksRecord = parsedOpts.chunkRange
            ? store.getDocumentRecord(docId)
            : record;
          content = (allChunksRecord?.chunks ?? record.chunks).map((c) => c.rawText).join('\n\n');
        }
      }

      return {
        document: record.document,
        content,
        chunks: record.chunks,
        totalChunks: record.totalChunks
      };
    },

    async listRecentDocuments(listOptions?: ListRecentDocumentsOptions): Promise<StoredDocument[]> {
      if (listOptions?.connectorIds) {
        for (const connectorId of listOptions.connectorIds) {
          assertSafeKbId(connectorId, 'connectorId');
        }
      }
      const parsed = ListRecentDocumentsOptionsSchema.parse(listOptions ?? {});
      return store.listRecentDocuments(parsed);
    },

    async getStats(): Promise<KbStats> {
      return store.getStats();
    },

    async reindexFromSources(): Promise<ReindexResult> {
      return withSpaceLock(resolvedSpaceDir, async () => {
        const startMs = performance.now();
        const files = await scanCanonicalSourceFiles(resolvedSpaceDir);

        // Recreate a pristine SQLite FTS5 index from scratch
        store.resetAndReopen();

        let indexedDocuments = 0;
        let indexedChunks = 0;
        let skippedFiles = 0;
        const errors: Array<{ path: string; error: string }> = [];

        const parsedEntries: Array<{ document: StoredDocument; content: string; relPath: string }> =
          [];

        for (const file of files) {
          try {
            const parsed = await readCanonicalDocument(resolvedSpaceDir, file.relPath);
            parsedEntries.push({
              document: parsed.document,
              content: parsed.content,
              relPath: file.relPath
            });
          } catch (err) {
            skippedFiles += 1;
            errors.push({
              path: file.relPath,
              error: err instanceof Error ? err.message : String(err)
            });
          }
        }

        store.runInTransaction(() => {
          for (const entry of parsedEntries) {
            try {
              const res = store.upsertDocumentRecord(entry.document, entry.content);
              if (res.status === 'skipped') {
                skippedFiles += 1;
              } else {
                indexedDocuments += 1;
                indexedChunks += res.chunkCount;
              }
            } catch (err) {
              skippedFiles += 1;
              errors.push({
                path: entry.relPath,
                error: err instanceof Error ? err.message : String(err)
              });
            }
          }
        });

        store.checkpointTruncate();

        return {
          scannedFiles: files.length,
          indexedDocuments,
          indexedChunks,
          skippedFiles,
          errors,
          tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2)))
        };
      });
    },

    close(): void {
      store.close();
    }
  };

  return kb;
}
