import { useMobileLayout } from '../hooks/useMobileLayout.js';
import {
  MoreHorizontal,
  RefreshCw,
  SlidersHorizontal,
  Plug,
  Sparkles,
  Check,
  Loader2
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchKbSemanticStatus,
  fetchKbStats,
  fetchRecentKbDocs,
  reindexKb,
  searchKb,
  seedDemoSandbox,
  triggerKbSemanticIndex,
  updateKbSemanticConfig
} from '../hooks/useV2Api.js';
import type {
  AttachedKbSnippet,
  KbHitMatchType,
  KbRetrieval,
  KbSearchHit,
  KbSearchMode,
  KbSemanticStatus,
  KbStats,
  SemanticMirrorMode,
  SemanticPresetId,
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
import { KbRetrievalInfo } from './KbRetrievalInfo.js';
import { SemanticProgress } from './SemanticProgress.js';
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
  isActive?: boolean;
}

type DatePreset = 'all' | '7d' | '30d' | '90d';
type KbScope = 'core' | 'agent-logs' | 'all';

const DATE_PRESET_LABELS: Record<DatePreset, string> = {
  all: '全部时间',
  '7d': '最近 7 天',
  '30d': '最近 30 天',
  '90d': '最近 90 天'
};

const MATCH_TYPE_LABELS: Partial<Record<KbHitMatchType, string>> = {
  hybrid: '语义+词法',
  semantic: '语义相关',
  synonym: '近义扩展'
};

const MIRROR_OPTIONS: Array<{ value: SemanticMirrorMode; label: string }> = [
  { value: 'auto', label: '自动优选（国内优先 ModelScope）' },
  { value: 'modelscope', label: 'ModelScope 魔搭镜像（国内推荐）' },
  { value: 'huggingface', label: 'HuggingFace 官方源' },
  { value: 'hf-mirror', label: 'HF-Mirror 镜像' }
];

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
  externalConnectorId,
  onClearExternalConnector,
  onOpenDoc,
  onAskInChat,
  onGoToConnectors,
  onOpenConnectors,
  onDataMutated,
  isActive = true
}) => {
  const mobile = useMobileLayout();
  const [stats, setStats] = useState<KbStats | null>(null);
  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [selectedConnector, setSelectedConnector] = useState<string>(
    externalConnectorId || 'all'
  );
  const [scopeOverride, setScopeOverride] = useState<KbScope | null>(null);
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [authorFilter, setAuthorFilter] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [semanticPanelOpen, setSemanticPanelOpen] = useState(false);
  const [semanticStatus, setSemanticStatus] = useState<KbSemanticStatus | null>(null);
  const [semanticBusy, setSemanticBusy] = useState(false);
  const [searchMode, setSearchMode] = useState<KbSearchMode>('auto');
  const [retrieval, setRetrieval] = useState<KbRetrieval | null>(null);
  const [searchRevision, setSearchRevision] = useState(0);
  const queryRequest = useRef(0);
  const statusRequest = useRef(0);

  const [hits, setHits] = useState<KbSearchHit[]>([]);
  const [recentDocs, setRecentDocs] = useState<StoredDocument[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [searching, setSearching] = useState(false);
  const [reindexing, setReindexing] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const prevExternalConnectorRef = useRef<string | null | undefined>(externalConnectorId);
  const toolsWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isActive) {
      setToolsOpen(false);
    }
  }, [isActive]);

  useEffect(() => {
    if (!isActive || !toolsOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (!toolsWrapRef.current?.contains(e.target as Node)) {
        setToolsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setToolsOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isActive, toolsOpen]);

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

  // Only show connectors that actually contain documents (or are explicitly selected)
  const visibleConnectorOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: Array<{ id: string; label: string; count: number }> = [];
    for (const [id, meta] of Object.entries(CONNECTOR_LABELS)) {
      const count = countByConnector.get(id) ?? 0;
      if (count > 0 || id === selectedConnector) {
        seen.add(id);
        list.push({ id, label: meta.label, count });
      }
    }
    for (const entry of stats?.byConnector ?? []) {
      if (!seen.has(entry.connectorId) && entry.documentCount > 0) {
        list.push({
          id: entry.connectorId,
          label: getConnectorLabel(entry.connectorId).label,
          count: entry.documentCount
        });
      }
    }
    return list;
  }, [countByConnector, selectedConnector, stats]);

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

  const loadSemanticStatus = useCallback(async () => {
    const request = ++statusRequest.current;
    const next = await fetchKbSemanticStatus();
    if (next && request === statusRequest.current) {
      setSemanticStatus(next);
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
      author: string,
      mode: KbSearchMode
    ) => {
      const request = ++queryRequest.current;
      setRetrieval(null);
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
            mode,
            connectorIds,
            author: author.trim() || undefined,
            dateFrom: computeDateFrom(preset),
            limit: 30,
            maxChunksPerDoc: 2
          });
          if (request !== queryRequest.current) return;
          const filteredHits =
            scope === 'core' && connector === 'all'
              ? res.hits.filter((h) => h.connectorId !== 'agent-logs')
              : scope === 'agent-logs'
                ? res.hits.filter((h) => h.connectorId === 'agent-logs')
                : res.hits;
          setHits(filteredHits);
          if (res.mode) {
            const { mode, semanticActive, semanticModelId, semanticReason, semanticCoverage } = res;
            setRetrieval({ mode, semanticActive, semanticModelId, semanticReason, semanticCoverage });
          }
          setTotalMatches(filteredHits.length < res.hits.length ? filteredHits.length : res.total);
        } else {
          const recent = await fetchRecentKbDocs({ connectorIds, limit: 24 });
          if (request !== queryRequest.current) return;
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
        }
      } catch (err) {
        if (request !== queryRequest.current) return;
        setHits([]);
        setTotalMatches(0);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (request === queryRequest.current) setSearching(false);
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
    void loadSemanticStatus();
  }, [loadStats, loadSemanticStatus, sseTick]);

  const hasSemanticStatus = semanticStatus !== null;
  // Listen to live SSE semantic progress updates without forcing full list reloads
  useEffect(() => {
    const onSemanticEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<Partial<KbSemanticStatus>>).detail;
      if (detail && typeof detail.state === 'string') {
        if (hasSemanticStatus) ++statusRequest.current;
        setSemanticStatus((prev) =>
          prev
            ? {
                ...prev,
                enabled: detail.enabled ?? prev.enabled,
                presetId: detail.presetId ?? prev.presetId,
                state: detail.state!,
                modelCached: detail.modelCached ?? prev.modelCached,
                modelLoaded: detail.modelLoaded ?? prev.modelLoaded,
                activeModelId: detail.activeModelId ?? prev.activeModelId,
                otherIndex: detail.otherIndex,
                downloadProgress: detail.downloadProgress,
                downloadFile: detail.downloadFile,
                downloadLoadedBytes: detail.downloadLoadedBytes,
                downloadTotalBytes: detail.downloadTotalBytes,
                indexingProgress: detail.indexingProgress,
                embeddedChunks: detail.embeddedChunks ?? prev.embeddedChunks,
                totalChunks: detail.totalChunks ?? prev.totalChunks,
                pendingChunks: detail.pendingChunks ?? prev.pendingChunks,
                coveragePercent: detail.coveragePercent ?? prev.coveragePercent,
                lastError: detail.lastError !== undefined ? detail.lastError : prev.lastError
              }
            : prev
        );
      } else {
        void loadSemanticStatus();
      }
    };
    window.addEventListener('czero:kb-semantic-updated', onSemanticEvent);
    return () => {
      window.removeEventListener('czero:kb-semantic-updated', onSemanticEvent);
    };
  }, [loadSemanticStatus, hasSemanticStatus]);

  // Poll slowly while incomplete, since MCP may be indexing in another process.
  const isSemanticActiveJob =
    semanticStatus?.state === 'downloading' ||
    semanticStatus?.state === 'loading' ||
    semanticStatus?.state === 'indexing';

  useEffect(() => {
    if (!isSemanticActiveJob && !(semanticStatus?.enabled && semanticStatus.pendingChunks)) return;
    const timer = window.setInterval(() => {
      void loadSemanticStatus();
    }, isSemanticActiveJob ? 1500 : 15000);
    return () => window.clearInterval(timer);
  }, [isSemanticActiveJob, loadSemanticStatus, semanticStatus?.enabled, semanticStatus?.pendingChunks]);

  useEffect(() => {
    void executeQuery(
      activeQuery,
      selectedConnector,
      activeScope,
      agentLogsDocCount > 0,
      nonAgentConnectorIds,
      datePreset,
      authorFilter,
      searchMode
    );
  }, [
    activeQuery,
    selectedConnector,
    activeScope,
    agentLogsDocCount,
    nonAgentConnectorIds,
    datePreset,
    authorFilter,
    searchMode,
    searchRevision,
    sseTick,
    executeQuery
  ]);

  const handleToggleSemantic = async () => {
    if (!semanticStatus || semanticBusy) return;
    setSemanticBusy(true);
    setError(null);
    try {
      const nextEnabled = !semanticStatus.enabled;
      const updated = await updateKbSemanticConfig({
        enabled: nextEnabled,
        autoIndex: nextEnabled
      });
      ++statusRequest.current;
      setSemanticStatus(updated);
      if (!nextEnabled) {
        setSearchMode('auto');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSemanticBusy(false);
    }
  };

  const handleSelectPreset = async (presetId: SemanticPresetId) => {
    if (!semanticStatus || semanticBusy || semanticStatus.presetId === presetId) return;
    setSemanticBusy(true);
    setError(null);
    try {
      const updated = await updateKbSemanticConfig({
        presetId,
        autoIndex: semanticStatus.enabled
      });
      ++statusRequest.current;
      setSemanticStatus(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSemanticBusy(false);
    }
  };

  const handleSelectMirror = async (mirror: SemanticMirrorMode) => {
    if (!semanticStatus || semanticBusy || semanticStatus.mirror === mirror) return;
    setSemanticBusy(true);
    setError(null);
    try {
      const updated = await updateKbSemanticConfig({ mirror, autoIndex: false });
      ++statusRequest.current;
      setSemanticStatus(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSemanticBusy(false);
    }
  };

  const handleTriggerSemanticIndex = async (forceRebuild = false) => {
    if (!semanticStatus?.enabled || semanticBusy) return;
    setSemanticBusy(true);
    setError(null);
    try {
      const res = await triggerKbSemanticIndex({ forceRebuild, wait: false });
      ++statusRequest.current;
      setSemanticStatus(res.status);
      void loadSemanticStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSemanticBusy(false);
    }
  };

  const handleSubmitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (activeQuery === queryInput) setSearchRevision((v) => v + 1);
    else setActiveQuery(queryInput);
  };

  const handleReindex = async () => {
    setReindexing(true);
    setToolsOpen(false);
    setStatusBanner(null);
    setError(null);
    try {
      const res = await reindexKb();
      if (res.stats) setStats(res.stats);
      setStatusBanner(`已完成索引重建：更新 ${res.indexedDocuments} 篇文档。`);
      await executeQuery(
        activeQuery,
        selectedConnector,
        activeScope,
        agentLogsDocCount > 0,
        nonAgentConnectorIds,
        datePreset,
        authorFilter,
        searchMode
      );
      void loadSemanticStatus();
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
      const res = await seedDemoSandbox();
      setStatusBanner(`已载入 ${res.seededCount} 条演示知识库文档。`);
      await loadStats();
      await executeQuery(
        activeQuery,
        selectedConnector,
        activeScope,
        agentLogsDocCount > 0,
        nonAgentConnectorIds,
        datePreset,
        authorFilter,
        searchMode
      );
      void loadSemanticStatus();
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
      snippet: `文档《${cleanTitle}》（来源：${connMeta.label}${doc.author ? `，作者：${doc.author}` : ''}）`,
      sourceLabel: `${connMeta.label} · ${doc.sourceType}`,
      connectorId: doc.connectorId,
      occurredAt: doc.occurredAt,
      sourceUrl: doc.sourceUrl
    });
  };

  const isSearchMode = Boolean(
    activeQuery.trim() || authorFilter.trim() || datePreset !== 'all'
  );
  const showConnectorFilterPill =
    selectedConnector !== 'all' &&
    !(selectedConnector === 'agent-logs' && externalConnectorId !== 'agent-logs');
  const activeFilterCount =
    (datePreset !== 'all' ? 1 : 0) +
    (authorFilter.trim() ? 1 : 0) +
    (showConnectorFilterPill ? 1 : 0);

  const semanticPillLabel = useMemo(() => {
    if (!semanticStatus?.enabled) return '语义增强';
    if (semanticStatus.state === 'downloading') {
      return `下载模型 ${semanticStatus.downloadProgress ?? 0}%`;
    }
    if (semanticStatus.state === 'loading') return '加载模型...';
    if (semanticStatus.state === 'indexing') {
      return `构建向量 ${semanticStatus.coveragePercent}%`;
    }
    if (semanticStatus.state === 'error') return '语义异常';
    if (semanticStatus.totalChunks === 0) return '语义检索 · 待导入';
    if (semanticStatus.pendingChunks > 0) {
      return semanticStatus.embeddedChunks ? `向量待补全 · ${semanticStatus.coveragePercent}%` : '向量尚未建立';
    }
    return semanticStatus.modelCached || semanticStatus.modelLoaded
      ? '语义混合 · 就绪 100%' : '向量已建好 · 待下载模型';
  }, [semanticStatus]);

  const progress = semanticStatus?.enabled && (
    <>
      <SemanticProgress status={semanticStatus} />
      {semanticStatus.lastError && (
        <div className="cz-kb-semantic-err" role="alert">{semanticStatus.lastError}</div>
      )}
    </>
  );
  const reusablePreset = semanticStatus?.presets.find(
    (preset) => `${preset.id}:${preset.dtype}:${preset.dims}` === semanticStatus.otherIndex?.modelId
  );
  const canTriggerIndex = Boolean(
    semanticStatus?.enabled &&
      !isSemanticActiveJob &&
      (semanticStatus.pendingChunks > 0 ||
        semanticStatus.state === 'error' ||
        (semanticStatus.totalChunks > 0 && !semanticStatus.modelLoaded && !semanticStatus.modelCached))
  );
  const indexActions = semanticStatus?.enabled && (canTriggerIndex || Boolean(reusablePreset)) && (
      <>
        {reusablePreset && (
          <button
            type="button"
            className="cz-btn cz-btn-compact"
            disabled={semanticBusy}
            onClick={() => void handleSelectPreset(reusablePreset.id)}
          >
            切回 {reusablePreset.name}
          </button>
        )}
        {canTriggerIndex && (
          <button
            type="button"
            className="cz-btn cz-btn-compact is-primary"
            disabled={semanticBusy}
            onClick={() => void handleTriggerSemanticIndex(false)}
          >
            {semanticStatus.pendingChunks ? `补全 ${semanticStatus.pendingChunks.toLocaleString('en-US')} 段向量`
              : semanticStatus.state === 'error' ? '重试加载模型' : '下载模型'}
          </button>
        )}
      </>
    );

  return (
    <main className="cz-main cz-v2-cabin cz-knowledge" aria-label="本地知识库检索中心">
      <div className="cz-cabin-page-head">
        <div>
          <h2 className="cz-cabin-page-title">本地知识库</h2>
          <p className="cz-cabin-page-desc">
            {totalDocCount > 0
              ? `共 ${totalDocCount} 篇本地文档 · 更新于 ${formatRelativeTime(stats?.lastSyncedAt)}`
              : '搜索邮件、笔记和对话，点开阅读或带入对话深问。'}
          </p>
        </div>

        <div className="cz-cabin-head-actions">
          {semanticStatus && (
            <button
              type="button"
              className={`cz-kb-semantic-trigger${semanticStatus.enabled ? ' is-enabled' : ''}${semanticPanelOpen ? ' is-open' : ''}${semanticStatus.state === 'error' ? ' is-error' : ''}`}
              aria-label="本地语义检索设置"
              aria-expanded={semanticPanelOpen}
              onClick={() => setSemanticPanelOpen((prev) => !prev)}
            >
              {isSemanticActiveJob ? (
                <Loader2 size={13} className="cz-spin" aria-hidden="true" />
              ) : (
                <Sparkles size={13} aria-hidden="true" />
              )}
              <span>{semanticPillLabel}</span>
            </button>
          )}

          <div ref={toolsWrapRef} className="cz-kb-popover-wrap">
            <button
              type="button"
              className={`cz-kb-icon-btn${toolsOpen ? ' is-open' : ''}`}
              aria-label="知识库工具与统计"
              aria-expanded={toolsOpen}
              aria-haspopup="menu"
              title="知识库工具与统计"
              onClick={() => setToolsOpen((prev) => !prev)}
            >
              <MoreHorizontal size={16} aria-hidden="true" />
            </button>

            {toolsOpen && (
              <div className="cz-kb-popover-panel" role="menu" aria-label="知识库更多工具">
                <div className="cz-kb-popover-actions">
                  <button
                    type="button"
                    role="menuitem"
                    className="cz-kb-popover-item"
                    disabled={reindexing}
                    onClick={() => void handleReindex()}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    <span>{reindexing ? '重建索引中...' : '重建本地索引'}</span>
                  </button>
                  {(onOpenConnectors || onGoToConnectors) && (
                    <button
                      type="button"
                      role="menuitem"
                      className="cz-kb-popover-item"
                      onClick={() => {
                        setToolsOpen(false);
                        handleOpenConnectors();
                      }}
                    >
                      <Plug size={14} aria-hidden="true" />
                      <span>管理数据源</span>
                    </button>
                  )}
                </div>

                <div className="cz-kb-popover-divider" />

                <dl className="cz-kb-popover-meta" aria-label="知识库统计指标">
                  <div className="cz-kb-popover-meta-row">
                    <dt>文档</dt>
                    <dd className="cz-mono-num">{stats?.totalDocuments ?? 0} 篇</dd>
                  </div>
                  <div className="cz-kb-popover-meta-row">
                    <dt>片段</dt>
                    <dd className="cz-mono-num">{stats?.totalChunks ?? 0} 段</dd>
                  </div>
                  <div className="cz-kb-popover-meta-row">
                    <dt>索引体积</dt>
                    <dd className="cz-mono-num">{formatBytes(stats?.indexSizeBytes ?? 0)}</dd>
                  </div>
                  <div className="cz-kb-popover-meta-row">
                    <dt>最近更新</dt>
                    <dd>{formatRelativeTime(stats?.lastSyncedAt)}</dd>
                  </div>
                </dl>
              </div>
            )}
          </div>
        </div>
      </div>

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

      {!semanticPanelOpen && semanticStatus?.enabled && (isSemanticActiveJob || indexActions) && (
        <section className="cz-kb-semantic-panel" aria-label="语义检索状态">
          {progress}
          {indexActions && <div className="cz-kb-semantic-btn-group">{indexActions}</div>}
        </section>
      )}
      {semanticPanelOpen && semanticStatus && (
        <section
          className="cz-kb-semantic-panel"
          role="region"
          aria-label="本地语义检索设置"
        >
          <div className="cz-kb-semantic-head">
            <div className="cz-kb-semantic-head-copy">
              <div className="cz-kb-semantic-title-row">
                <Sparkles size={15} aria-hidden="true" />
                <h3>本地语义检索</h3>
              </div>
              <p className="cz-kb-semantic-desc">
                开启后，工作台会结合关键词和语义搜索，换个说法也能找到相关资料。模型在本机运行，推荐方案根据内存和 CPU 配置选择。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={semanticStatus.enabled}
              aria-label="开启本地语义混合检索"
              className={`cz-kb-switch${semanticStatus.enabled ? ' is-on' : ''}`}
              disabled={semanticBusy}
              onClick={() => void handleToggleSemantic()}
            >
              <span className="cz-kb-switch-thumb" />
            </button>
          </div>

          {progress}
          {/* Model Preset Cards */}
          <div className="cz-kb-semantic-presets" role="radiogroup" aria-label="选择本地语义模型">
            {semanticStatus.presets.map((preset) => {
              const selected = semanticStatus.presetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={semanticBusy}
                  className={`cz-kb-preset-card${selected ? ' is-selected' : ''}`}
                  onClick={() => void handleSelectPreset(preset.id)}
                >
                  <div className="cz-kb-preset-top">
                    <span className="cz-kb-preset-name">
                      {preset.name}{preset.recommended && semanticStatus.hardware && '（本机推荐）'}
                    </span>
                    <span className={`cz-kb-preset-badge${preset.recommended ? ' is-rec' : ''}`}>
                      {preset.badge}
                    </span>
                  </div>
                  <p className="cz-kb-preset-desc">{preset.description}</p>
                  <div className="cz-kb-preset-meta">
                    <span className="cz-mono-num">{preset.downloadSizeMb} MB</span>
                    <span>·</span>
                    <span className="cz-mono-num">~{preset.avgQueryMs}ms/次</span>
                    <span>·</span>
                    <span>{preset.hardwareHint}</span>
                    {selected && semanticStatus.modelCached && semanticStatus.state !== 'downloading' && (
                      <>
                        <span>·</span>
                        <span className="cz-kb-preset-cached">
                          <Check size={11} aria-hidden="true" /> 已缓存
                        </span>
                      </>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Live Progress / Coverage / Mirror Footer */}
          <div className="cz-kb-semantic-foot">
            <div className="cz-kb-semantic-controls">
              <label className="cz-kb-mirror-label">
                <span>下载源</span>
                <select
                  aria-label="语义模型下载镜像源"
                  className="cz-select cz-select-compact"
                  value={semanticStatus.mirror}
                  disabled={semanticBusy || isSemanticActiveJob}
                  onChange={(e) => void handleSelectMirror(e.target.value as SemanticMirrorMode)}
                >
                  {MIRROR_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              {semanticStatus.enabled && semanticStatus.totalChunks > 0 && (
                <div className="cz-kb-semantic-btn-group">
                  {indexActions}
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    disabled={semanticBusy || isSemanticActiveJob}
                    onClick={() => void handleTriggerSemanticIndex(true)}
                  >
                    重建语义向量
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Minimal Search Bar + On-Demand Filters */}
      <form className="cz-kb-search-panel is-minimal" onSubmit={handleSubmitSearch}>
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
              placeholder={mobile ? '搜索知识库' : '搜索关键词、笔记或对话…'}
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

          <button
            type="button"
            className={`cz-btn cz-kb-filter-toggle${filtersOpen || activeFilterCount > 0 ? ' is-filtered' : ''}`}
            aria-label={activeFilterCount ? `筛选，已选 ${activeFilterCount} 项` : '筛选'}
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((prev) => !prev)}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>筛选</span>
            {activeFilterCount > 0 && (
              <span className="cz-kb-filter-dot cz-mono-num">{activeFilterCount}</span>
            )}
          </button>

          <button type="submit" className="cz-btn is-primary">
            搜索
          </button>
        </div>

        {/* Active filter indicators (only shown when actually filtering) */}
        {(showConnectorFilterPill || datePreset !== 'all' || authorFilter.trim()) && (
          <div className="cz-kb-active-filter-row" role="status" aria-live="polite">
            {showConnectorFilterPill && (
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
            )}
            {datePreset !== 'all' && (
              <span className="cz-kb-active-filter-pill">
                <span>{DATE_PRESET_LABELS[datePreset]}</span>
                <button
                  type="button"
                  className="cz-kb-active-filter-clear"
                  aria-label="清除时间筛选"
                  onClick={() => setDatePreset('all')}
                >
                  ×
                </button>
              </span>
            )}
            {authorFilter.trim() && (
              <span className="cz-kb-active-filter-pill">
                <span>作者：{authorFilter.trim()}</span>
                <button
                  type="button"
                  className="cz-kb-active-filter-clear"
                  aria-label="清除作者筛选"
                  onClick={() => setAuthorFilter('')}
                >
                  ×
                </button>
              </span>
            )}
          </div>
        )}

        {/* Collapsible Advanced Filters (hidden by default) */}
        {filtersOpen && (
          <div className="cz-kb-advanced-filters">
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

            {visibleConnectorOptions.length > 1 && (
              <div className="cz-filter-pill-row" role="tablist" aria-label="按来源连接器筛选">
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedConnector === 'all'}
                  className={`cz-filter-pill${selectedConnector === 'all' ? ' is-active' : ''}`}
                  onClick={() => handleSelectConnector('all')}
                >
                  全部来源
                </button>
                {visibleConnectorOptions.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={selectedConnector === item.id}
                    className={`cz-filter-pill${selectedConnector === item.id ? ' is-active' : ''}`}
                    onClick={() => handleSelectConnector(item.id)}
                  >
                    <SourceIcon id={item.id} small />
                    <span>{item.label}</span>
                    {item.count > 0 && <span className="cz-mono-num">({item.count})</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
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
              {seeding ? '正在载入演示数据...' : '载入 12 条演示数据'}
            </button>
          </div>
        </section>
      ) : (
        <section className="cz-kb-results-section" aria-label="检索结果列表">
          {/* Lightweight Editorial Scope Tabs */}
          <div className="cz-kb-scope-bar">
            <div className="cz-editorial-tabs" role="tablist" aria-label="知识视图分栏">
              <button
                type="button"
                role="tab"
                aria-selected={activeScope === 'core'}
                className={`cz-editorial-tab${activeScope === 'core' ? ' is-active' : ''}`}
                onClick={() => handleSelectScope('core')}
              >
                <span>核心知识</span>
                <span className="cz-editorial-tab-count cz-mono-num">{coreDocCount}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeScope === 'agent-logs'}
                className={`cz-editorial-tab${activeScope === 'agent-logs' ? ' is-active' : ''}`}
                onClick={() => handleSelectScope('agent-logs')}
              >
                <span>AI 会话记忆</span>
                <span className="cz-editorial-tab-count cz-mono-num">{agentLogsDocCount}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeScope === 'all'}
                className={`cz-editorial-tab${activeScope === 'all' ? ' is-active' : ''}`}
                onClick={() => handleSelectScope('all')}
              >
                <span>全部来源</span>
                <span className="cz-editorial-tab-count cz-mono-num">{totalDocCount}</span>
              </button>
            </div>

            <div className="cz-kb-results-bar">
              {searching ? (
                <span className="cz-muted-text">搜索中...</span>
              ) : isSearchMode ? (
                <span className="cz-muted-text cz-kb-results-summary">
                  <span>
                    命中 <strong className="cz-mono-num">{totalMatches}</strong> 条
                  </span>
                  {semanticStatus?.enabled && semanticStatus.embeddedChunks > 0 && (
                    <span className="cz-kb-mode-switch" role="group" aria-label="检索模式切换">
                      <button
                        type="button"
                        className={`cz-kb-mode-btn${searchMode === 'auto' || searchMode === 'hybrid' ? ' is-active' : ''}`}
                        onClick={() => setSearchMode('auto')}
                      >
                        自动
                      </button>
                      <button
                        type="button"
                        className={`cz-kb-mode-btn${searchMode === 'lexical' ? ' is-active' : ''}`}
                        onClick={() => setSearchMode('lexical')}
                      >
                        精确词法
                      </button>
                    </span>
                  )}
                </span>
              ) : (
                <span className="cz-muted-text">
                  最近 <strong className="cz-mono-num">{recentDocs.length}</strong> 篇
                </span>
              )}
            </div>
          </div>

          {retrieval && !searching && <KbRetrievalInfo label="本次检索" retrieval={retrieval} />}

          {activeScope === 'agent-logs' && agentLogsDocCount > 0 && (
            <div className="cz-kb-subtle-hint" role="note">
              <span>已自动过滤协议噪声并按对话排版</span>
              <button
                type="button"
                className="cz-kb-text-btn"
                onClick={() => handleOpenConnectors('agent-logs')}
              >
                重新同步历史日志
              </button>
            </div>
          )}

          {isSearchMode ? (
            hits.length === 0 && !searching ? (
              <div className="cz-empty-state">
                没有匹配「{activeQuery || authorFilter}」的内容，可尝试更换关键词或切换分栏。
              </div>
            ) : (
              <div className="cz-kb-hits-list">
                {hits.map((hit) => {
                  const connMeta = getConnectorLabel(hit.connectorId);
                  const cleanedSnippet = cleanSnippetForPreview(
                    hit.snippet || hit.rawText,
                    true
                  );
                  const showAuthor = Boolean(
                    hit.author && hit.author.trim() && hit.author.trim() !== connMeta.label
                  );
                  return (
                    <article
                      key={hit.chunkId}
                      className="cz-kb-hit-card is-minimal"
                      onClick={() => onOpenDoc(hit.docId)}
                    >
                      <div className="cz-kb-card-main">
                        <h3 className="cz-kb-hit-title">
                          <button
                            type="button"
                            className="cz-kb-title-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenDoc(hit.docId);
                            }}
                          >
                            {cleanDocTitle(hit.title)}
                          </button>
                        </h3>

                        {/* XSS-safe cleaned & highlighted snippet (zero dangerouslySetInnerHTML) */}
                        <p className="cz-kb-hit-snippet">
                          {renderSafeHighlightedSnippet(cleanedSnippet)}
                        </p>

                        <div className="cz-kb-doc-meta-line is-compact">
                          <span className="cz-kb-meta-source">
                            <SourceIcon id={hit.connectorId} small />
                            <span>{connMeta.label}</span>
                          </span>
                          {showAuthor && (
                            <>
                              <span className="cz-kb-meta-dot" aria-hidden="true">·</span>
                              <span>{hit.author}</span>
                            </>
                          )}
                          <span className="cz-kb-meta-dot" aria-hidden="true">·</span>
                          <span>{formatRelativeTime(hit.occurredAt)}</span>
                          {hit.matchType && MATCH_TYPE_LABELS[hit.matchType] && (
                            <>
                              <span className="cz-kb-meta-dot" aria-hidden="true">·</span>
                              <span className={`cz-kb-match-badge is-${hit.matchType}`}>
                                {MATCH_TYPE_LABELS[hit.matchType]}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="cz-kb-card-side">
                        <button
                          type="button"
                          className="cz-kb-subtle-action"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAttachHit(hit);
                          }}
                        >
                          带入对话
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )
          ) : recentDocs.length === 0 && !searching && selectedConnector !== 'all' ? (
            <div className="cz-empty-state cz-kb-filtered-empty">
              <p>
                「{getConnectorLabel(selectedConnector).label}」暂未同步到文档，可清除筛选或前往数据源同步。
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
                const showAuthor = Boolean(
                  doc.author && doc.author.trim() && doc.author.trim() !== connMeta.label
                );
                return (
                  <article
                    key={doc.id}
                    className="cz-kb-hit-card is-minimal"
                    onClick={() => onOpenDoc(doc.id)}
                  >
                    <div className="cz-kb-card-main">
                      <h3 className="cz-kb-hit-title">
                        <button
                          type="button"
                          className="cz-kb-title-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenDoc(doc.id);
                          }}
                        >
                          {cleanDocTitle(doc.title)}
                        </button>
                      </h3>

                      <div className="cz-kb-doc-meta-line is-compact">
                        <span className="cz-kb-meta-source">
                          <SourceIcon id={doc.connectorId} small />
                          <span>{connMeta.label}</span>
                        </span>
                        {showAuthor && (
                          <>
                            <span className="cz-kb-meta-dot" aria-hidden="true">·</span>
                            <span>{doc.author}</span>
                          </>
                        )}
                        <span className="cz-kb-meta-dot" aria-hidden="true">·</span>
                        <span>{formatRelativeTime(doc.occurredAt)}</span>
                      </div>
                    </div>

                    <div className="cz-kb-card-side">
                      <button
                        type="button"
                        className="cz-kb-subtle-action"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleAttachRecentDoc(doc);
                        }}
                      >
                        带入对话
                      </button>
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
