import { SourceIcon } from './SourceIcon.js';
import { PackMark } from './PackMark.js';
import React, { useCallback, useEffect, useState } from 'react';
import {
  fetchKbStats,
  fetchRecentKbDocs,
  reindexKb,
  searchKb,
  seedDemoSandbox
} from '../hooks/useV2Api.js';
import type {
  AttachedKbSnippet,
  KbSearchHit,
  KbStats,
  StoredDocument
} from '../types/v2.js';
import {
  CONNECTOR_LABELS,
  formatBytes,
  formatRelativeTime,
  getConnectorLabel,
  renderSafeHighlightedSnippet,
  stripMarkTags
} from '../utils/safeHighlight.js';

export interface KnowledgeExplorerProps {
  sseTick: number;
  externalQuery?: string | null;
  onConsumeExternalQuery?: () => void;
  onOpenDoc: (docId: string) => void;
  onAskInChat: (snippet: AttachedKbSnippet) => void;
  onGoToConnectors: () => void;
  onDataMutated?: () => void;
}

type DatePreset = 'all' | '7d' | '30d' | '90d';

const QUICK_SEARCH_TERMS = ['报价单', '会议', '小红书', 'AI Agent', '账单'];

function computeDateFrom(preset: DatePreset): string | undefined {
  if (preset === 'all') return undefined;
  const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
  const d = new Date(Date.now() - days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export const KnowledgeExplorer: React.FC<KnowledgeExplorerProps> = ({
  sseTick,
  externalQuery,
  onConsumeExternalQuery,
  onOpenDoc,
  onAskInChat,
  onGoToConnectors,
  onDataMutated
}) => {
  const [stats, setStats] = useState<KbStats | null>(null);
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [selectedConnector, setSelectedConnector] = useState<string>('all');
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [authorFilter, setAuthorFilter] = useState('');

  const [hits, setHits] = useState<KbSearchHit[]>([]);
  const [recentDocs, setRecentDocs] = useState<StoredDocument[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [tookMs, setTookMs] = useState<number | null>(null);
  const [searching, setSearching] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    try {
      const next = await fetchKbStats();
      setStats(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const executeQuery = useCallback(
    async (
      q: string,
      connector: string,
      preset: DatePreset,
      author: string
    ) => {
      setSearching(true);
      setError(null);
      const trimmed = q.trim();
      const connectorIds = connector === 'all' ? undefined : [connector];

      try {
        if (trimmed || author.trim() || preset !== 'all') {
          const res = await searchKb({
            query: trimmed,
            connectorIds,
            author: author.trim() || undefined,
            dateFrom: computeDateFrom(preset),
            limit: 30
          });
          setHits(res.hits);
          setTotalMatches(res.total);
          setTookMs(res.tookMs);
        } else {
          const recent = await fetchRecentKbDocs({ connectorIds, limit: 24 });
          setRecentDocs(recent.documents);
          setHits([]);
          setTotalMatches(recent.total);
          setTookMs(null);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSearching(false);
      }
    },
    []
  );

  // Consume external search trigger (e.g., from FirstRunTourModal Step 4 "去知识库搜报价单")
  useEffect(() => {
    if (externalQuery === undefined || externalQuery === null) return;
    setQueryInput(externalQuery);
    setActiveQuery(externalQuery);
    onConsumeExternalQuery?.();
  }, [externalQuery, onConsumeExternalQuery]);

  useEffect(() => {
    void loadStats();
  }, [loadStats, sseTick]);

  useEffect(() => {
    void executeQuery(activeQuery, selectedConnector, datePreset, authorFilter);
  }, [activeQuery, selectedConnector, datePreset, authorFilter, sseTick, executeQuery]);

  const handleSubmitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setActiveQuery(queryInput);
  };

  const handleReindex = async () => {
    setReindexing(true);
    setStatusBanner(null);
    setError(null);
    try {
      const res = await reindexKb();
      if (res.stats) setStats(res.stats);
      setStatusBanner(
        `已完成 FTS5 全量索引重建：扫描 ${res.scannedFiles} 份文档，索引 ${res.indexedDocuments} 篇 / ${res.indexedChunks} 个切片（耗时 ${res.tookMs} ms）。`
      );
      await executeQuery(activeQuery, selectedConnector, datePreset, authorFilter);
      onDataMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReindexing(false);
    }
  };

  const handleSeedDemo = async () => {
    setSeeding(true);
    setError(null);
    try {
      const res = await seedDemoSandbox({ enableJarvisPack: true });
      setStatusBanner(`已载入 ${res.seededCount} 条演示知识库文档，试试搜索「报价单」或「小红书」！`);
      await loadStats();
      await executeQuery(activeQuery, selectedConnector, datePreset, authorFilter);
      onDataMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSeeding(false);
    }
  };

  const handleAttachHit = (hit: KbSearchHit) => {
    const connMeta = getConnectorLabel(hit.connectorId);
    onAskInChat({
      docId: hit.docId,
      title: hit.title,
      snippet: stripMarkTags(hit.snippet || hit.rawText).slice(0, 1200),
      sourceLabel: `${connMeta.label} · ${hit.sourceType}`,
      connectorId: hit.connectorId,
      occurredAt: hit.occurredAt,
      sourceUrl: hit.sourceUrl
    });
  };

  const handleAttachRecentDoc = (doc: StoredDocument) => {
    const connMeta = getConnectorLabel(doc.connectorId);
    onAskInChat({
      docId: doc.id,
      title: doc.title,
      snippet: `文档《${doc.title}》（来源：${connMeta.label}${doc.author ? `，作者：${doc.author}` : ''}，标签：${doc.tags.join('、') || '无'}）`,
      sourceLabel: `${connMeta.label} · ${doc.sourceType}`,
      connectorId: doc.connectorId,
      occurredAt: doc.occurredAt,
      sourceUrl: doc.sourceUrl
    });
  };

  const isSearchMode = Boolean(
    activeQuery.trim() || authorFilter.trim() || datePreset !== 'all'
  );
  const connectorFilterEntries = Object.entries(CONNECTOR_LABELS);
  const countByConnector = new Map(
    (stats?.byConnector ?? []).map((c) => [c.connectorId, c.documentCount])
  );

  return (
    <main className="cz-main cz-v2-cabin" aria-label="本地知识库检索中心">
      <div className="cz-cabin-page-head">
        <div>
          <h2 className="cz-cabin-page-title">本地知识库片段检索</h2>
          <p className="cz-cabin-page-desc">搜索邮件、笔记和对话。选中一段内容，就能带给贾维斯继续提问。</p>
        </div>

        <div className="cz-cabin-head-actions">
          <button
            type="button"
            className="cz-btn"
            disabled={reindexing}
            onClick={() => void handleReindex()}
          >
            {reindexing ? '重建索引中...' : '↻ 重建 FTS5 索引'}
          </button>
        </div>
      </div>

      {/* KB Stats Bar */}
      <section className="cz-health-bar" aria-label="知识库统计指标">
        <div className="cz-health-stat">
          <span className="cz-health-num cz-mono-num">{stats?.totalDocuments ?? 0}</span>
          <span className="cz-health-label">文档</span>
        </div>
        <div className="cz-health-stat">
          <span className="cz-health-num cz-mono-num">{stats?.totalChunks ?? 0}</span>
          <span className="cz-health-label">片段</span>
        </div>
        <div className="cz-health-stat">
          <span className="cz-health-num cz-mono-num">
            {formatBytes(stats?.indexSizeBytes ?? 0)}
          </span>
          <span className="cz-health-label">索引大小</span>
        </div>
        <div className="cz-health-stat is-meta">
          <span className="cz-health-time">
            最近更新：{formatRelativeTime(stats?.lastSyncedAt)}
          </span>
        </div>
      </section>

      {statusBanner && (
        <div className="cz-inline-toast is-ok" role="status">
          <span>{statusBanner}</span>
          <button
            type="button"
            className="cz-toast-close"
            aria-label="关闭提示"
            onClick={() => setStatusBanner(null)}
          >
            ×
          </button>
        </div>
      )}

      {error && (
        <div className="cz-card-error" role="alert">
          {error}
        </div>
      )}

      {/* Live FTS5 Search Form */}
      <form className="cz-kb-search-panel" onSubmit={handleSubmitSearch}>
        <div className="cz-kb-search-row">
          <div className="cz-search-wrap cz-kb-search-grow">
            <svg
              className="cz-search-icon"
              viewBox="0 0 16 16"
              width="16"
              height="16"
              fill="none"
              aria-hidden="true"
            >
              <circle cx="7" cy="7" r="4.8" stroke="currentColor" strokeWidth="1.5" />
              <path
                d="M10.8 10.8L14 14"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
            <input
              type="search"
              className="cz-search-input"
              aria-label="搜索本地知识库"
              placeholder="搜索关键词、客户或项目…"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
            />
            {queryInput && (
              <button
                type="button"
                className="cz-search-clear"
                aria-label="清空知识库搜索"
                onClick={() => {
                  setQueryInput('');
                  setActiveQuery('');
                }}
              >
                ×
              </button>
            )}
          </div>
          <button type="submit" className="cz-btn is-primary">
            检索片段
          </button>
        </div>

        {/* Quick Preset Keywords + Author & Date Filters */}
        <div className="cz-kb-subfilters">
          <div className="cz-kb-quick-terms">
            <span className="cz-muted-text">试试</span>
            {QUICK_SEARCH_TERMS.map((term) => (
              <button
                key={term}
                type="button"
                className="cz-quick-term-chip"
                onClick={() => {
                  setQueryInput(term);
                  setActiveQuery(term);
                }}
              >
                {term}
              </button>
            ))}
          </div>

          <div className="cz-kb-extra-filters">
            <input
              type="text"
              className="cz-input cz-input-compact"
              aria-label="按作者筛选"
              placeholder="按作者/发件人筛选..."
              value={authorFilter}
              onChange={(e) => setAuthorFilter(e.target.value)}
            />
            <select
              aria-label="按时间范围筛选"
              className="cz-select cz-select-compact"
              value={datePreset}
              onChange={(e) => setDatePreset(e.target.value as DatePreset)}
            >
              <option value="all">全部时间</option>
              <option value="7d">最近 7 天</option>
              <option value="30d">最近 30 天</option>
              <option value="90d">最近 90 天</option>
            </select>
          </div>
        </div>

        {/* Connector Filter Pills */}
        <div className="cz-filter-pill-row" role="tablist" aria-label="按来源连接器筛选">
          <button
            type="button"
            role="tab"
            aria-selected={selectedConnector === 'all'}
            className={`cz-filter-pill${selectedConnector === 'all' ? ' is-active' : ''}`}
            onClick={() => setSelectedConnector('all')}
          >
            全部来源 ({stats?.totalDocuments ?? 0})
          </button>
          {connectorFilterEntries.map(([id, meta]) => {
            const count = countByConnector.get(id) ?? 0;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selectedConnector === id}
                className={`cz-filter-pill${selectedConnector === id ? ' is-active' : ''}`}
                onClick={() => setSelectedConnector(id)}
              >
                <SourceIcon id={id} small />
                <span>{meta.label}</span>
                {count > 0 && <span className="cz-mono-num">({count})</span>}
              </button>
            );
          })}
        </div>
      </form>

      {/* Empty KB Onboarding State */}
      {stats && stats.totalDocuments === 0 && !searching ? (
        <section className="cz-empty-kb-card">
          <div className="cz-empty-kb-icon" aria-hidden="true">
            <PackMark id="core-inbox" />
          </div>
          <h3>你的本地知识库还没有任何文档</h3>
          <p className="cz-muted-text">
            接入自己的数据源，或先用演示数据试试搜索。
          </p>
          <div className="cz-empty-kb-actions">
            <button
              type="button"
              className="cz-btn is-primary"
              disabled={seeding}
              onClick={() => void handleSeedDemo()}
            >
              {seeding ? '正在载入演示数据...' : '✦ 一键载入 16 条演示数据'}
            </button>
            <button type="button" className="cz-btn" onClick={onGoToConnectors}>
              去连接器中心接入数据源 →
            </button>
          </div>
        </section>
      ) : (
        <section className="cz-kb-results-section" aria-label="检索结果列表">
          <div className="cz-kb-results-bar">
            {searching ? (
              <span className="cz-muted-text">正在检索本地 FTS5 索引...</span>
            ) : isSearchMode ? (
              <span className="cz-muted-text">
                共命中 <strong className="cz-mono-num">{totalMatches}</strong> 条片段
                {tookMs !== null ? ` · 耗时 ${tookMs} ms` : ''}
              </span>
            ) : (
              <span className="cz-muted-text">
                最近入库文档（共 <strong className="cz-mono-num">{recentDocs.length}</strong> 条）
              </span>
            )}
          </div>

          {isSearchMode ? (
            hits.length === 0 && !searching ? (
              <div className="cz-empty-state">
                没有匹配「{activeQuery || authorFilter}」的知识库片段，可尝试更换关键词或清空筛选条件。
              </div>
            ) : (
              <div className="cz-kb-hits-list">
                {hits.map((hit) => {
                  const connMeta = getConnectorLabel(hit.connectorId);
                  return (
                    <article key={hit.chunkId} className="cz-kb-hit-card">
                      <div className="cz-kb-hit-head">
                        <div className="cz-kb-hit-badges">
                          <span className="cz-badge">
                            <SourceIcon id={hit.connectorId} small /> {connMeta.label}
                          </span>
                          <span className="cz-badge cz-mono-num">{hit.sourceType}</span>
                          {hit.author && <span className="cz-muted-text">· {hit.author}</span>}
                          <span className="cz-muted-text">
                            · {formatRelativeTime(hit.occurredAt)}
                          </span>
                        </div>
                        <span className="cz-kb-score cz-mono-num" title="BM25 相关度分">
                          匹配分 {hit.score.toFixed(2)}
                        </span>
                      </div>

                      <h3 className="cz-kb-hit-title">
                        <button
                          type="button"
                          className="cz-kb-title-btn"
                          onClick={() => onOpenDoc(hit.docId)}
                        >
                          {hit.title}
                        </button>
                      </h3>

                      {/* XSS-safe highlighted snippet (zero dangerouslySetInnerHTML) */}
                      <p className="cz-kb-hit-snippet">
                        {renderSafeHighlightedSnippet(hit.snippet || hit.rawText)}
                      </p>

                      <div className="cz-kb-hit-foot">
                        <div className="cz-kb-hit-tags">
                          {hit.tags.slice(0, 5).map((tag) => (
                            <span key={tag} className="cz-hero-tag">
                              #{tag}
                            </span>
                          ))}
                        </div>
                        <div className="cz-kb-hit-actions">
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact"
                            onClick={() => onOpenDoc(hit.docId)}
                          >
                            阅读原文
                          </button>
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact is-primary"
                            onClick={() => handleAttachHit(hit)}
                          >
                            ✦ 带入对话深问
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )
          ) : (
            <div className="cz-kb-hits-list">
              {recentDocs.map((doc) => {
                const connMeta = getConnectorLabel(doc.connectorId);
                return (
                  <article key={doc.id} className="cz-kb-hit-card">
                    <div className="cz-kb-hit-head">
                      <div className="cz-kb-hit-badges">
                        <span className="cz-badge">
                          <SourceIcon id={doc.connectorId} small /> {connMeta.label}
                        </span>
                        <span className="cz-badge cz-mono-num">{doc.sourceType}</span>
                        {doc.author && <span className="cz-muted-text">· {doc.author}</span>}
                        <span className="cz-muted-text">
                          · {formatRelativeTime(doc.occurredAt)}
                        </span>
                      </div>
                      <span className="cz-muted-text cz-mono-num">
                        {doc.chunkCount ?? 1} 切片
                      </span>
                    </div>

                    <h3 className="cz-kb-hit-title">
                      <button
                        type="button"
                        className="cz-kb-title-btn"
                        onClick={() => onOpenDoc(doc.id)}
                      >
                        {doc.title}
                      </button>
                    </h3>

                    <div className="cz-kb-hit-foot">
                      <div className="cz-kb-hit-tags">
                        {doc.tags.slice(0, 6).map((tag) => (
                          <span key={tag} className="cz-hero-tag">
                            #{tag}
                          </span>
                        ))}
                      </div>
                      <div className="cz-kb-hit-actions">
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact"
                          onClick={() => onOpenDoc(doc.id)}
                        >
                          阅读原文
                        </button>
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact is-primary"
                          onClick={() => handleAttachRecentDoc(doc)}
                        >
                          ✦ 带入对话深问
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}
    </main>
  );
};
