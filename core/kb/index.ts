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
import { createDefaultKbReranker } from './reranker.js';
import { LocalSemanticEngine, fuseHybridHits } from './semantic-engine.js';
import { SqliteKbStore, createFtsRetriever } from './sqlite-store.js';
import {
  type CanonicalDocumentInput,
  CanonicalDocumentInputSchema,
  type DeleteByConnectorResult,
  type DeleteDocumentsResult,
  type GetDocumentOptions,
  GetDocumentOptionsSchema,
  type KbDocumentDetail,
  type KbSearchQuery,
  KbSearchQuerySchema,
  type KbSearchResult,
  type KbSemanticConfigPatch,
  type KbSemanticIndexResult,
  type KbSemanticStatus,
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
export * from './synonyms.js';
export * from './tokenizer.js';
export * from './chunker.js';
export * from './canonical-store.js';
export * from './reranker.js';
export * from './semantic-engine.js';
export {
  SqliteKbStore,
  createFtsRetriever,
  quantizeVectorInt8,
  dotProductInt8,
  applyMaxChunksPerDoc,
  KB_SQLITE_SCHEMA_VERSION,
  KB_TOKENIZER_VERSION
} from './sqlite-store.js';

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
  const semanticEngine = new LocalSemanticEngine({
    spaceDir: resolvedSpaceDir,
    store,
    modelCacheDir: options?.modelCacheDir,
    embeddingProviderFactory: options?.embeddingProviderFactory,
    onStatusChange: options?.onSemanticStatusChange
  });
  const hasCustomRetriever = Boolean(options?.retriever);
  const baseRetriever =
    options?.retriever ??
    createFtsRetriever(store, {
      getCustomSynonyms: () => semanticEngine.getCustomSynonymGroups()
    });
  const activeReranker = options?.reranker ?? createDefaultKbReranker();

  const kb: KnowledgeBase = {
    spaceDir: resolvedSpaceDir,
    dbPath,
    sourcesDir,
    retriever: baseRetriever,

    async upsertDocuments(docs: CanonicalDocumentInput[]): Promise<UpsertDocumentsResult> {
      const validatedDocs = validateInputBatch(docs);
      if (validatedDocs.length === 0) {
        return { added: 0, updated: 0, skipped: 0, docIds: [], changedDocIds: [] };
      }

      const result = await withSpaceLock(resolvedSpaceDir, async () => {
        store.ensureOpen();

        let added = 0;
        let updated = 0;
        let skipped = 0;
        const docIds: string[] = [];
        const changedDocIds: string[] = [];

        interface PreparedUpsert {
          storedDoc: StoredDocument;
          content: string;
          relPath: string;
        }
        const toIndex: PreparedUpsert[] = [];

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
          toIndex.push({ storedDoc, content: input.content, relPath });
          docIds.push(docId);
        }

        // Batch all SQLite upserts into one transaction for dramatic throughput gains
        const stalePathsToDelete: string[] = [];
        if (toIndex.length > 0) {
          store.runInTransaction(() => {
            for (const entry of toIndex) {
              const res = store.upsertDocumentRecord(entry.storedDoc, entry.content);
              if (res.previousCanonicalPath && res.previousCanonicalPath !== entry.relPath) {
                stalePathsToDelete.push(res.previousCanonicalPath);
              }
              if (res.status === 'added') {
                added += 1;
                changedDocIds.push(entry.storedDoc.id);
              } else if (res.status === 'updated') {
                updated += 1;
                changedDocIds.push(entry.storedDoc.id);
              } else {
                skipped += 1;
              }
            }
          });

          for (const stalePath of stalePathsToDelete) {
            await deleteCanonicalFile(resolvedSpaceDir, stalePath).catch(() => undefined);
          }
        }

        return { added, updated, skipped, docIds, changedDocIds };
      });

      // Trigger non-blocking background embedding for newly added/updated chunks when L1 is enabled
      if (result.added > 0 || result.updated > 0) {
        const cfg = semanticEngine.getConfig();
        if (cfg.enabled && cfg.autoIndexOnSync) {
          semanticEngine.scheduleBackgroundIndex();
        }
      }

      return result;
    },

    async deleteDocuments(docIds: string[]): Promise<DeleteDocumentsResult> {
      const safeIds = docIds.map((id) => assertSafeKbId(id, 'docId'));
      if (safeIds.length === 0) {
        return { deletedDocuments: 0, deletedChunks: 0, deletedFiles: 0 };
      }
      return withSpaceLock(resolvedSpaceDir, async () => {
        const dbResult = store.deleteDocumentsByIds(safeIds);
        let deletedFiles = 0;
        for (const relPath of dbResult.canonicalPaths) {
          const removed = await deleteCanonicalFile(resolvedSpaceDir, relPath).catch(() => false);
          if (removed) deletedFiles += 1;
        }
        return {
          deletedDocuments: dbResult.deletedDocuments,
          deletedChunks: dbResult.deletedChunks,
          deletedFiles
        };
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

      const startMs = performance.now();

      // Custom injected retriever: preserve direct pluggable behavior
      if (hasCustomRetriever) {
        const result = await baseRetriever.search(parsed.data);
        if (options?.reranker && result.hits.length > 0) {
          const rerankedHits = await options.reranker.rerank(parsed.data, result.hits);
          return {
            ...result,
            hits: rerankedHits,
            tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2)))
          };
        }
        return result;
      }

      const requestedMode = parsed.data.mode ?? 'auto';
      const semStatus = semanticEngine.getConfig();
      const shouldTrySemantic =
        Boolean(parsed.data.query.trim()) &&
        requestedMode !== 'lexical' &&
        semStatus.enabled;

      if (shouldTrySemantic) {
        const candidatePoolSize = Math.min(
          100,
          Math.max(40, parsed.data.limit + parsed.data.offset + 20)
        );
        const candidateQuery = {
          ...parsed.data,
          limit: candidatePoolSize,
          offset: 0
        };

        const [lexicalRes, semanticOut] = await Promise.all([
          requestedMode === 'semantic'
            ? Promise.resolve<KbSearchResult>({
                query: parsed.data.query,
                total: 0,
                tookMs: 0,
                hits: []
              })
            : baseRetriever.search(candidateQuery),
          semanticEngine.trySearchSemantic(candidateQuery, {
            topK: candidatePoolSize,
            relaxedFloor: requestedMode === 'semantic'
          })
        ]);

        if ('hits' in semanticOut && (semanticOut.hits.length > 0 || requestedMode === 'semantic')) {
          if (requestedMode === 'semantic') {
            const reranked =
              semanticOut.hits.length > 0
                ? await activeReranker.rerank(parsed.data, semanticOut.hits)
                : [];
            const paged = reranked.slice(parsed.data.offset, parsed.data.offset + parsed.data.limit);
            return {
              query: parsed.data.query,
              total: reranked.length,
              tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
              hits: paged,
              mode: 'semantic',
              semanticActive: true,
              semanticCoverage: semanticOut.coverage,
              semanticModelId: semanticOut.modelId
            };
          }

          // Hybrid RRF fusion (L0 Lexical + L1 Local Semantic)
          const fused = fuseHybridHits(lexicalRes.hits, semanticOut.hits, {
            maxChunksPerDoc: parsed.data.maxChunksPerDoc,
            limit: candidatePoolSize,
            offset: 0
          });
          const reranked =
            fused.hits.length > 0
              ? await activeReranker.rerank(parsed.data, fused.hits)
              : [];
          const paged = reranked.slice(parsed.data.offset, parsed.data.offset + parsed.data.limit);

          return {
            query: parsed.data.query,
            total: fused.total,
            tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
            hits: paged,
            mode: 'hybrid',
            semanticActive: true,
            semanticCoverage: semanticOut.coverage,
            semanticModelId: semanticOut.modelId
          };
        }

        // Semantic unavailable or still indexing -> fall back cleanly to lexical result
        const fallback = requestedMode === 'semantic' ? await baseRetriever.search(candidateQuery) : lexicalRes;
        const fallbackPaged = fallback.hits.slice(
          parsed.data.offset,
          parsed.data.offset + parsed.data.limit
        );
        const reranked =
          fallbackPaged.length > 0
            ? await activeReranker.rerank(parsed.data, fallbackPaged)
            : [];
        return {
          ...fallback,
          ...('reason' in semanticOut
            ? { semanticReason: semanticOut.reason }
            : {
                semanticReason: 'no-match' as const,
                semanticModelId: semanticOut.modelId,
                semanticCoverage: semanticOut.coverage
              }),
          hits: reranked,
          tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
          mode: 'lexical',
          semanticActive: false
        };
      }

      const result = await baseRetriever.search(parsed.data);
      const hits = result.hits.length ? await activeReranker.rerank(parsed.data, result.hits) : [];
      return {
        ...result,
        hits,
        tookMs: Math.max(0, Number((performance.now() - startMs).toFixed(2))),
        mode: 'lexical',
        semanticActive: false,
        semanticReason: requestedMode === 'lexical' ? 'lexical-only'
          : !parsed.data.query.trim() ? 'no-query' : 'disabled'
      };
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
      const base = store.getStats();
      const sem = semanticEngine.getStatusSync();
      return {
        ...base,
        semantic: {
          enabled: sem.enabled,
          state: sem.state,
          presetId: sem.presetId,
          embeddedChunks: sem.embeddedChunks,
          totalChunks: sem.totalChunks,
          coveragePercent: sem.coveragePercent
        }
      };
    },

    async reindexFromSources(): Promise<ReindexResult> {
      const res = await withSpaceLock(resolvedSpaceDir, async () => {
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
              const upsertRes = store.upsertDocumentRecord(entry.document, entry.content);
              if (upsertRes.status === 'skipped') {
                skippedFiles += 1;
              } else {
                indexedDocuments += 1;
                indexedChunks += upsertRes.chunkCount;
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

      // If semantic mode is enabled, rebuild vectors cleanly in background
      if (semanticEngine.getConfig().enabled && res.indexedChunks > 0) {
        semanticEngine.scheduleBackgroundIndex({ forceRebuild: true });
      }

      return res;
    },

    async getSemanticStatus(): Promise<KbSemanticStatus> {
      return semanticEngine.getStatusSync();
    },

    async configureSemantic(
      patch: KbSemanticConfigPatch,
      cfgOptions?: { autoIndex?: boolean; waitForIndex?: boolean }
    ): Promise<KbSemanticStatus> {
      return semanticEngine.configure(patch, cfgOptions);
    },

    async indexSemanticPending(idxOptions?: {
      batchSize?: number;
      forceRebuild?: boolean;
      maxChunks?: number;
    }): Promise<KbSemanticIndexResult> {
      return semanticEngine.indexPending(idxOptions);
    },

    close(): void {
      semanticEngine.close();
      store.close();
    }
  };

  return kb;
}
