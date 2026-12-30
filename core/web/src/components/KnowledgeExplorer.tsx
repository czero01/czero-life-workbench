import { BookOpen, Bot, Layers3 } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { cleanDocTitle, cleanSnippetForPreview } from './KbMarkdownView.js';
import { PackMark } from './PackMark.js';
import { SourceIcon } from './SourceIcon.js';

export interface KnowledgeExplorerProps {
  sseTick: number;
  externalQuery?: string | null;
  onConsumeExternalQuery?: () => void;
  externalConnectorId?: string | null;
  onClearExternalConnector?: () => void;
  onOpenDoc: (docId: string) => void;
  onAskInChat: (snippet: AttachedKbSnippet) => void;
  onGoToConnectors?: () => void;
  onOpenConnectors?: (connectorId?: string) => void;
  onDataMutated?: () => void;
}

type DatePreset = 'all' | '7d' | '30d' | '90d';
type KbScope = 'core' | 'agent-logs' | 'all';

function computeDateFrom(preset: DatePreset): string | undefined {
  if (preset === 'all') return undefined;
  const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
  const d = new Date(Date.now() - days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function getSourceFormatLabel(connectorId: string, sourceType: string): string {
  if (connectorId === 'agent-logs') return 'AI 会话';
  const lower = sourceType.toLowerCase();
  if (lower === 'markdown' || lower === 'md' || lower === 'obsidian') return 'Markdown / Obsidian';
  if (lower === 'email') return '邮件';
  if (lower === 'rss' || lower === 'feed') return '资讯 RSS';
  if (lower === 'pdf') return 'PDF 文档';
  if (lower === 'docx' || lower === 'doc') return 'Word 文档';
  if (lower === 'chat') return '对话记录';
  if (lower === 'bill' || lower === 'calendar') return '账单日程';
  return sourceType;
}

export const KnowledgeExplorer: React.FC<KnowledgeExplorerProps> = ({
  sseTick,
  externalQuery,
  onConsumeExternalQuery,
  externalConnectorId,
  onClearExternalConnector,
  onOpenDoc,
  onAskInChat,
  onGoToConnectors,
  onOpenConnectors,
  onDataMutated
}) => {
  const [stats, setStats] = useState<KbStats | null>(null);
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [selectedConnector, setSelectedConnector] = useState<string>(
    externalConnectorId || 'all'
  );
  const [scopeOverride, setScopeOverride] = useState<KbScope | null>(null);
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

  const prevExternalConnectorRef = useRef<string | null | undefined>(externalConnectorId);

  useEffect(() => {
    if (externalConnectorId === prevExternalConnectorRef.current) return;
    prevExternalConnectorRef.current = externalConnectorId;
    if (externalConnectorId) {
      setSelectedConnector(externalConnectorId);
      setScopeOverride(externalConnectorId === 'agent-logs' ? 'agent-logs' : null);
    } else if (externalConnectorId === null) {
      setSelectedConnector('all');
    }
  }, [externalConnectorId]);

  const countByConnector = useMemo(
    () => new Map((stats?.byConnector ?? []).map((c) => [c.connectorId, c.documentCount])),
    [stats]
  );

  const agentLogsDocCount = countByConnector.get('agent-logs') ?? 0;
  const totalDocCount = stats?.totalDocuments ?? 0;
  const coreDocCount = Math.max(0, totalDocCount - agentLogsDocCount);

  // Separate personal notes from agent-logs by default whenever personal docs exist;
  // auto-fallback to 'all' if KB only contains agent-logs so users never see an empty screen.
  const activeScope: KbScope = useMemo(() => {
    if (selectedConnector === 'agent-logs') return 'agent-logs';
    if (selectedConnector !== 'all') return 'core';
    if (scopeOverride !== null) return scopeOverride;
    if (totalDocCount > 0 && coreDocCount === 0 && agentLogsDocCount > 0) {
      return 'all';
    }
    return 'core';
  }, [selectedConnector, scopeOverride, totalDocCount, coreDocCount, agentLogsDocCount]);

  const nonAgentConnectorIds = useMemo(() => {
    const ids = new Set<string>(
      Object.keys(CONNECTOR_LABELS).filter((id) => id !== 'agent-logs')
    );
    for (const entry of stats?.byConnector ?? []) {
      if (entry.connectorId !== 'agent-logs') {
        ids.add(entry.connectorId);
      }
    }
    return Array.from(ids);
  }, [stats]);

  const handleOpenConnectors = useCallback(
    (connectorId?: string) => {
      if (onOpenConnectors) {
        onOpenConnectors(connectorId);
      } else {
        onGoToConnectors?.();
      }
    },
    [onOpenConnectors, onGoToConnectors]
  );

  const handleSelectConnector = useCallback(
    (nextConnector: string) => {
      setSelectedConnector(nextConnector);
      if (nextConnector === 'agent-logs') {
        setScopeOverride('agent-logs');
      } else if (nextConnector === 'all') {
        setScopeOverride('all');
        onClearExternalConnector?.();
      } else {
        setScopeOverride('core');
      }
    },
    [onClearExternalConnector]
  );

  const handleSelectScope = useCallback(
    (nextScope: KbScope) => {
      setScopeOverride(nextScope);
      if (nextScope === 'agent-logs') {
        setSelectedConnector('agent-logs');
      } else if (nextScope === 'core') {
        if (selectedConnector === 'agent-logs') {
          setSelectedConnector('all');
          onClearExternalConnector?.();
        }
      } else {
        setSelectedConnector('all');
        onClearExternalConnector?.();
      }
    },
    [selectedConnector, onClearExternalConnector]
  );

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
      scope: KbScope,
      hasAgentLogs: boolean,
      coreConnectors: string[],
      preset: DatePreset,
      author: string
    ) => {
      setSearching(true);
      setError(null);
      const trimmed = q.trim();

      let connectorIds: string[] | undefined;
      if (connector !== 'all') {
        connectorIds = [connector];
      } else if (scope === 'agent-logs') {
        connectorIds = ['agent-logs'];
      } else if (scope === 'core' && hasAgentLogs) {
        connectorIds = coreConnectors;
      }

      try {
        if (trimmed || author.trim() || preset !== 'all') {
          const res = await searchKb({
            query: trimmed,
            connectorIds,
            author: author.trim() || undefined,
            dateFrom: computeDateFrom(preset),
            limit: 30
          });
          const filteredHits =
            scope === 'core' && connector === 'all'
              ? res.hits.filter((h) => h.connectorId !== 'agent-logs')
              : scope === 'agent-logs'
                ? res.hits.filter((h) => h.connectorId === 'agent-logs')
                : res.hits;
          setHits(filteredHits);
          setTotalMatches(filteredHits.length < res.hits.length ? filteredHits.length : res.total);
          setTookMs(res.tookMs);
        } else {
          const recent = await fetchRecentKbDocs({ connectorIds, limit: 24 });
          const filteredDocs =
            scope === 'core' && connector === 'all'
              ? recent.documents.filter((d) => d.connectorId !== 'agent-logs')
              : scope === 'agent-logs'
                ? recent.documents.filter((d) => d.connectorId === 'agent-logs')
                : recent.documents;
          setRecentDocs(filteredDocs);
          setHits([]);
          setTotalMatches(
            filteredDocs.length < recent.documents.length ? filteredDocs.length : recent.total
          );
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

  // Consume external search trigger (e.g., from the guided tour)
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
    void executeQuery(
      activeQuery,
      selectedConnector,
      activeScope,
      agentLogsDocCount > 0,
      nonAgentConnectorIds,
      datePreset,
      authorFilter
    );
  }, [
    activeQuery,
    selectedConnector,
    activeScope,
    agentLogsDocCount,
    nonAgentConnectorIds,
    datePreset,
    authorFilter,
    sseTick,
    executeQuery
  ]);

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
      await executeQuery(
        activeQuery,
        selectedConnector,
        activeScope,
        agentLogsDocCount > 0,
        nonAgentConnectorIds,
        datePreset,
        authorFilter
      );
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
      await executeQuery(
        activeQuery,
        selectedConnector,
        activeScope,
        agentLogsDocCount > 0,
        nonAgentConnectorIds,
        datePreset,
        authorFilter
      );
      onDataMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSeeding(false);
    }
  };

  const handleAttachHit = (hit: KbSearchHit) => {
    const connMeta = getConnectorLabel(hit.connectorId);
    const cleaned = cleanSnippetForPreview(hit.snippet || hit.rawText, false);
    onAskInChat({
      docId: hit.docId,
      title: cleanDocTitle(hit.title),
      snippet: stripMarkTags(cleaned || hit.snippet || hit.rawText).slice(0, 1200),
      sourceLabel: `${connMeta.label} · ${hit.sourceType}`,
      connectorId: hit.connectorId,
      occurredAt: hit.occurredAt,
      sourceUrl: hit.sourceUrl
    });
  };

  const handleAttachRecentDoc = (doc: StoredDocument) => {
    const connMeta = getConnectorLabel(doc.connectorId);
    const cleanTitle = cleanDocTitle(doc.title);
    onAskInChat({
      docId: doc.id,
      title: cleanTitle,
      snippet: `文档《${cleanTitle}》（来源：${connMeta.label}${doc.author ? `，作者：${doc.author}` : ''}，标签：${doc.tags.join('、') || '无'}）`,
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

  // Derive quick search terms ONLY from tags actually present in the user's KB (never show demo terms on 0 docs)
  const dynamicQuickTerms = useMemo(() => {
    if (!stats || stats.totalDocuments === 0) return [];
    const freq = new Map<string, number>();
    for (const doc of recentDocs) {
      for (const rawTag of doc.tags ?? []) {
        const tag = rawTag.trim();
        if (!tag) continue;
        freq.set(tag, (freq.get(tag) ?? 0) + 1);
      }
    }
    for (const hit of hits) {
      for (const rawTag of hit.tags ?? []) {
        const tag = rawTag.trim();
        if (!tag) continue;
        freq.set(tag, (freq.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([tag]) => tag);
  }, [stats, recentDocs, hits]);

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

        {/* Dynamic Quick Terms (hidden on empty KB) + Author & Date Filters */}
        <div className="cz-kb-subfilters">
          {dynamicQuickTerms.length > 0 ? (
            <div className="cz-kb-quick-terms">
              <span className="cz-muted-text">常见标签</span>
              {dynamicQuickTerms.map((term) => (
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
          ) : (
            <div className="cz-kb-quick-terms-spacer" />
          )}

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

        {/* Active Connector Filter Pill (especially clear on cross-cabin filtered jump) */}
        {selectedConnector !== 'all' && (
          <div className="cz-kb-active-filter-row" role="status" aria-live="polite">
            <span className="cz-kb-active-filter-pill">
              <SourceIcon id={selectedConnector} small />
              <span>仅看：{getConnectorLabel(selectedConnector).label}</span>
              <button
                type="button"
                className="cz-kb-active-filter-clear"
                aria-label="清除来源筛选"
                onClick={() => handleSelectConnector('all')}
              >
                ×
              </button>
            </span>
          </div>
        )}

        {/* Connector Filter Pills */}
        <div className="cz-filter-pill-row" role="tablist" aria-label="按来源连接器筛选">
          <button
            type="button"
            role="tab"
            aria-selected={selectedConnector === 'all'}
            className={`cz-filter-pill${selectedConnector === 'all' ? ' is-active' : ''}`}
            onClick={() => handleSelectConnector('all')}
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
                onClick={() => handleSelectConnector(id)}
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
      {stats && stats.totalDocuments === 0 ? (
        <section className="cz-empty-kb-card">
          <div className="cz-empty-kb-icon" aria-hidden="true">
            <PackMark id="core-inbox" />
          </div>
          <h3>你的本地知识库还没有文档</h3>
          <p className="cz-muted-text">
            接入本地文档目录、邮箱收件箱或 RSS 订阅后，所有内容都会离线建立索引，随时检索并带入对话。
          </p>
          <div className="cz-empty-kb-actions">
            <button
              type="button"
              className="cz-btn is-primary"
              onClick={() =>
                handleOpenConnectors(
                  selectedConnector !== 'all' ? selectedConnector : undefined
                )
              }
            >
              前往数据源接入 →
            </button>
            <button
              type="button"
              className="cz-btn cz-btn-ghost cz-btn-compact"
              disabled={seeding}
              onClick={() => void handleSeedDemo()}
            >
              {seeding ? '正在载入演示数据...' : '载入 16 条演示数据'}
            </button>
          </div>
        </section>
      ) : (
        <section className="cz-kb-results-section" aria-label="检索结果列表">
          {/* Anti-Noise Scope Tabs: Core Knowledge vs AI Session Memory vs All */}
          <div className="cz-kb-scope-bar">
            <div className="cz-kb-scope-tabs" role="tablist" aria-label="知识视图分栏">
              <button
                type="button"
                role="tab"
                aria-selected={activeScope === 'core'}
                className={`cz-kb-scope-tab${activeScope === 'core' ? ' is-active' : ''}`}
                onClick={() => handleSelectScope('core')}
              >
                <BookOpen size={14} aria-hidden="true" />
                <span>核心知识</span>
                <span className="cz-kb-scope-count cz-mono-num">{coreDocCount}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeScope === 'agent-logs'}
                className={`cz-kb-scope-tab${activeScope === 'agent-logs' ? ' is-active' : ''}`}
                onClick={() => handleSelectScope('agent-logs')}
              >
                <Bot size={14} aria-hidden="true" />
                <span>AI 会话记忆</span>
                <span className="cz-kb-scope-count cz-mono-num">{agentLogsDocCount}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeScope === 'all'}
                className={`cz-kb-scope-tab${activeScope === 'all' ? ' is-active' : ''}`}
                onClick={() => handleSelectScope('all')}
              >
                <Layers3 size={14} aria-hidden="true" />
                <span>全部来源</span>
                <span className="cz-kb-scope-count cz-mono-num">{totalDocCount}</span>
              </button>
            </div>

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
          </div>

          {activeScope === 'agent-logs' && (
            <div className="cz-kb-agent-tip" role="note">
              <span>
                AI 会话记忆已与个人笔记独立分栏展示，阅读器会自动过滤协议噪声并按问答卡片排版；若想对历史旧日志重新精炼去噪，可在「数据源 → AI 对话记录」中触发全量重同步。
              </span>
              {agentLogsDocCount > 0 && (
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  onClick={() => handleOpenConnectors('agent-logs')}
                >
                  前往重同步
                </button>
              )}
            </div>
          )}

          {isSearchMode ? (
            hits.length === 0 && !searching ? (
              <div className="cz-empty-state">
                没有匹配「{activeQuery || authorFilter}」的知识库片段，可尝试更换关键词或切换知识视图分栏。
              </div>
            ) : (
              <div className="cz-kb-hits-list">
                {hits.map((hit) => {
                  const connMeta = getConnectorLabel(hit.connectorId);
                  const formatLabel = getSourceFormatLabel(hit.connectorId, hit.sourceType);
                  const cleanedSnippet = cleanSnippetForPreview(
                    hit.snippet || hit.rawText,
                    true
                  );
                  return (
                    <article key={hit.chunkId} className="cz-kb-hit-card">
                      <div className="cz-kb-hit-head">
                        <div className="cz-kb-hit-badges">
                          <span className="cz-badge">
                            <SourceIcon id={hit.connectorId} small /> {connMeta.label}
                          </span>
                          <span className="cz-badge cz-kb-format-badge">{formatLabel}</span>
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
                          {cleanDocTitle(hit.title)}
                        </button>
                      </h3>

                      {/* XSS-safe cleaned & highlighted snippet (zero dangerouslySetInnerHTML) */}
                      <p className="cz-kb-hit-snippet">
                        {renderSafeHighlightedSnippet(cleanedSnippet)}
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
          ) : recentDocs.length === 0 && !searching && selectedConnector !== 'all' ? (
            <div className="cz-empty-state cz-kb-filtered-empty">
              <p>
                「{getConnectorLabel(selectedConnector).label}」暂未同步到文档，可清除筛选查看全部或前往数据源同步。
              </p>
              <div className="cz-empty-kb-actions">
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  onClick={() => handleSelectConnector('all')}
                >
                  查看全部来源
                </button>
                <button
                  type="button"
                  className="cz-btn cz-btn-compact is-primary"
                  onClick={() => handleOpenConnectors(selectedConnector)}
                >
                  前往数据源同步 →
                </button>
              </div>
            </div>
          ) : (
            <div className="cz-kb-hits-list">
              {recentDocs.map((doc) => {
                const connMeta = getConnectorLabel(doc.connectorId);
                const formatLabel = getSourceFormatLabel(doc.connectorId, doc.sourceType);
                return (
                  <article key={doc.id} className="cz-kb-hit-card">
                    <div className="cz-kb-hit-head">
                      <div className="cz-kb-hit-badges">
                        <span className="cz-badge">
                          <SourceIcon id={doc.connectorId} small /> {connMeta.label}
                        </span>
                        <span className="cz-badge cz-kb-format-badge">{formatLabel}</span>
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
                        {cleanDocTitle(doc.title)}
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
