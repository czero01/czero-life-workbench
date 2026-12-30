import { SourceIcon } from './SourceIcon.js';
import { FolderUp, MessageSquareText, LockKeyhole, BookOpen, Compass } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteConnectorConfig,
  fetchConnectors,
  importConnectorFiles,
  ingestManualChat,
  seedDemoSandbox,
  syncConnector,
  testConnector
} from '../hooks/useV2Api.js';
import type {
  ConnectorCategory,
  ConnectorHealthSummary,
  ConnectorSummary
} from '../types/v2.js';
import { formatRelativeTime } from '../utils/safeHighlight.js';
import {
  detectConfiguredSubEntry,
  findConnectorSubEntry,
  getConnectorEntrySpec,
  type ConnectorQuickAction
} from './connectorEntries.js';
import { ConnectorWizardModal } from './ConnectorWizardModal.js';

export interface ConnectorsHubProps {
  sseTick: number;
  initialWizardConnectorId?: string | null;
  onClearInitialWizard?: () => void;
  initialConnectorId?: string | null;
  onClearInitialConnector?: () => void;
  onDataMutated?: () => void;
  onGoToKnowledge?: (query?: string) => void;
  onOpenKnowledge?: (connectorId?: string) => void;
}

const CATEGORY_FILTERS: Array<{ id: 'all' | ConnectorCategory; label: string }> = [
  { id: 'all', label: '全部数据源' },
  { id: 'email', label: '邮箱' },
  { id: 'knowledge', label: '本地文档' },
  { id: 'radar', label: '行业雷达' },
  { id: 'creator', label: '自媒体' },
  { id: 'collab', label: '办公协同' },
  { id: 'chat', label: '对话流' },
  { id: 'life', label: '日历账单' }
];

const STATUS_META: Record<
  ConnectorSummary['status'],
  { label: string; className: string }
> = {
  unconfigured: { label: '未接入', className: 'is-unconfigured' },
  idle: { label: '已配置 · 待同步', className: 'is-idle' },
  ok: { label: '已接入 · 正常', className: 'is-ok' },
  error: { label: '同步异常', className: 'is-error' }
};

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error(`读取文件失败: ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(`读取文本文件失败: ${file.name}`));
    reader.readAsText(file);
  });
}

export const ConnectorsHub: React.FC<ConnectorsHubProps> = ({
  sseTick,
  initialWizardConnectorId,
  onClearInitialWizard,
  initialConnectorId,
  onClearInitialConnector,
  onDataMutated,
  onGoToKnowledge,
  onOpenKnowledge
}) => {
  const [connectors, setConnectors] = useState<ConnectorSummary[]>([]);
  const [health, setHealth] = useState<ConnectorHealthSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<'all' | ConnectorCategory>('all');
  const [wizardState, setWizardState] = useState<{
    connectorId: string;
    entryId: string | null;
  } | null>(null);
  const [busyMap, setBusyMap] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [confirmDisconnectId, setConfirmDisconnectId] = useState<string | null>(null);
  const [disconnectPurgeDocs, setDisconnectPurgeDocs] = useState(false);

  // Quick Modals: Manual Chat Paste & File Import
  const [pasteModalOpen, setPasteModalOpen] = useState(false);
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteParticipants, setPasteParticipants] = useState('');
  const [pasteTags, setPasteTags] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [pasteSubmitting, setPasteSubmitting] = useState(false);

  const [importTarget, setImportTarget] = useState<ConnectorSummary | null>(null);
  const [importDragging, setImportDragging] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [demoSeeding, setDemoSeeding] = useState(false);

  const loadConnectors = useCallback(async () => {
    try {
      const res = await fetchConnectors();
      setConnectors(res.connectors);
      setHealth(res.healthSummary);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadConnectors();
  }, [loadConnectors, sseTick]);

  // Honor deep-link wizard launch from FirstRunTourModal or Desk/Jarvis shortcuts
  const effectiveInitialConnectorId = initialConnectorId ?? initialWizardConnectorId ?? null;
  useEffect(() => {
    if (!effectiveInitialConnectorId || connectors.length === 0) return;
    const match = connectors.find((c) => c.id === effectiveInitialConnectorId);
    if (match) {
      setWizardState({ connectorId: match.id, entryId: null });
      onClearInitialConnector?.();
      onClearInitialWizard?.();
    }
  }, [
    effectiveInitialConnectorId,
    connectors,
    onClearInitialConnector,
    onClearInitialWizard
  ]);

  // Close Paste Chat or Upload File modals cleanly on Escape
  useEffect(() => {
    if (!pasteModalOpen && !importTarget) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.key === 'Escape' || e.key === 'Esc') && !e.isComposing) {
        if (importTarget && !importBusy) {
          e.preventDefault();
          e.stopPropagation();
          setImportTarget(null);
        } else if (pasteModalOpen && !pasteSubmitting) {
          e.preventDefault();
          e.stopPropagation();
          setPasteModalOpen(false);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pasteModalOpen, pasteSubmitting, importTarget, importBusy]);

  const activeWizardConnector = useMemo(
    () => (wizardState ? connectors.find((c) => c.id === wizardState.connectorId) ?? null : null),
    [connectors, wizardState]
  );

  const defaultFileImportConnector = useMemo(
    () =>
      connectors.find((c) => c.id === 'local-docs') ??
      connectors.find((c) => c.manifest.supportsFileImport) ??
      null,
    [connectors]
  );

  const openKnowledgeForConnector = useCallback(
    (connectorId?: string) => {
      if (onOpenKnowledge) {
        onOpenKnowledge(connectorId);
      } else {
        onGoToKnowledge?.();
      }
    },
    [onOpenKnowledge, onGoToKnowledge]
  );

  const handleQuickAction = useCallback(
    (action: ConnectorQuickAction, connector: ConnectorSummary) => {
      if (action === 'paste-chat') {
        setPasteModalOpen(true);
      } else if (action === 'import-file') {
        setImportTarget(connector);
      }
    },
    []
  );

  const openConnectorEntry = useCallback(
    (connector: ConnectorSummary, entryId: string | null = null) => {
      const subEntry = findConnectorSubEntry(connector.id, entryId);
      if (subEntry?.quickAction) {
        handleQuickAction(subEntry.quickAction, connector);
        return;
      }
      setWizardState({ connectorId: connector.id, entryId });
    },
    [handleQuickAction]
  );

  const filteredConnectors = useMemo(() => {
    if (categoryFilter === 'all') return connectors;
    return connectors.filter((c) => c.manifest.category === categoryFilter);
  }, [connectors, categoryFilter]);

  const showToast = (type: 'ok' | 'error', text: string) => {
    setToast({ type, text });
  };

  const handleSeedDemo = async () => {
    setDemoSeeding(true);
    try {
      const res = await seedDemoSandbox({ enableJarvisPack: true });
      showToast(
        'ok',
        `已一键载入 ${res.seededCount} 条演示文档（覆盖 ${res.connectorsCovered.length} 类数据源），可直接去知识库体验检索！`
      );
      await loadConnectors();
      onDataMutated?.();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setDemoSeeding(false);
    }
  };

  const handleQuickSync = async (connector: ConnectorSummary) => {
    setBusyMap((prev) => ({ ...prev, [connector.id]: 'sync' }));
    try {
      const res = await syncConnector(connector.id, 'incremental');
      showToast(
        res.ok ? 'ok' : 'error',
        `${connector.manifest.name}：${res.summary}（新增 ${res.stats.added} / 更新 ${res.stats.updated}）`
      );
      await loadConnectors();
      onDataMutated?.();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => {
        const next = { ...prev };
        delete next[connector.id];
        return next;
      });
    }
  };

  const handleQuickTest = async (connector: ConnectorSummary) => {
    setBusyMap((prev) => ({ ...prev, [connector.id]: 'test' }));
    try {
      const res = await testConnector(connector.id);
      showToast(
        res.ok ? 'ok' : 'error',
        `${connector.manifest.name}：${res.summary}${res.hint ? `（${res.hint}）` : ''}`
      );
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => {
        const next = { ...prev };
        delete next[connector.id];
        return next;
      });
    }
  };

  const handleDisconnect = async (connector: ConnectorSummary) => {
    setBusyMap((prev) => ({ ...prev, [connector.id]: 'delete' }));
    try {
      const purge = disconnectPurgeDocs;
      const res = await deleteConnectorConfig(connector.id, { purgeDocs: purge });
      setConfirmDisconnectId(null);
      setDisconnectPurgeDocs(false);
      if (purge) {
        const deletedDocs = res.purgeResult?.deletedDocuments ?? 0;
        showToast(
          'ok',
          `已断开「${connector.manifest.name}」，并清理了 ${deletedDocs} 篇已入库知识库文档。`
        );
      } else {
        showToast('ok', `已断开「${connector.manifest.name}」并清理本地密钥配置。`);
      }
      onDataMutated?.();
      await loadConnectors();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMap((prev) => {
        const next = { ...prev };
        delete next[connector.id];
        return next;
      });
    }
  };

  const handleManualChatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteText.trim()) return;
    setPasteSubmitting(true);
    try {
      const participants = pasteParticipants
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const tags = pasteTags
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await ingestManualChat({
        title: pasteTitle.trim() || undefined,
        text: pasteText.trim(),
        participants: participants.length > 0 ? participants : undefined,
        tags: tags.length > 0 ? tags : undefined
      });
      showToast(
        'ok',
        `对话「${res.document.title}」已入库（新增 ${res.result.added} / 更新 ${res.result.updated}）`
      );
      setPasteModalOpen(false);
      setPasteTitle('');
      setPasteParticipants('');
      setPasteTags('');
      setPasteText('');
      await loadConnectors();
      onDataMutated?.();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setPasteSubmitting(false);
    }
  };

  const handleImportFilesList = async (fileList: FileList | File[]) => {
    if (!importTarget) return;
    const filesArr = Array.from(fileList);
    if (filesArr.length === 0) return;

    setImportBusy(true);
    try {
      const payloads: Array<{ name: string; contentText?: string; contentBase64?: string }> = [];
      for (const file of filesArr) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.pdf') || lower.endsWith('.docx')) {
          const contentBase64 = await readFileAsBase64(file);
          payloads.push({ name: file.name, contentBase64 });
        } else {
          const contentText = await readFileAsText(file);
          payloads.push({ name: file.name, contentText });
        }
      }

      const res = await importConnectorFiles(importTarget.id, payloads);
      showToast(
        'ok',
        `已向「${importTarget.manifest.name}」导入 ${res.importedCount} 份文档（新增 ${res.result.added} / 更新 ${res.result.updated}）`
      );
      setImportTarget(null);
      await loadConnectors();
      onDataMutated?.();
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(false);
    }
  };

  return (
    <main className="cz-main cz-v2-cabin" aria-label="数据源连接器中心">
      <div className="cz-cabin-page-head">
        <div>
          <h2 className="cz-cabin-page-title">数据源连接器中心</h2>
          <p className="cz-cabin-page-desc">选择数据源，设置只读同步。凭据单独保存在本机。</p>
        </div>

        <div className="cz-cabin-head-actions">
          <button
            type="button"
            className="cz-btn is-primary"
            disabled={!defaultFileImportConnector}
            onClick={() => {
              if (defaultFileImportConnector) {
                setImportTarget(defaultFileImportConnector);
              }
            }}
          >
            <FolderUp size={16} /> 导入本地文件
          </button>
          <button
            type="button"
            className="cz-btn"
            onClick={() => setPasteModalOpen(true)}
          >
            <MessageSquareText size={16} /> 粘贴对话摘录
          </button>
        </div>
      </div>

      {/* Zero-Source Beginner Guide Strip */}
      {!loading && health && health.configuredCount === 0 && connectors.length > 0 && (
        <section className="cz-zero-source-strip" aria-label="新手数据源接入建议">
          <div className="cz-zero-source-head">
            <Compass size={16} aria-hidden="true" />
            <span>推荐从最容易的一步开始接入你的真实资料：</span>
          </div>
          <div className="cz-zero-source-steps">
            <button
              type="button"
              className="cz-zero-step-btn"
              onClick={() => {
                const localDocs = connectors.find((c) => c.id === 'local-docs');
                if (localDocs) openConnectorEntry(localDocs, null);
              }}
            >
              ① 导入本地文件 / 接入本地笔记目录
            </button>
            <button
              type="button"
              className="cz-zero-step-btn"
              onClick={() => {
                const email = connectors.find((c) => c.id === 'email-imap');
                if (email) openConnectorEntry(email, null);
              }}
            >
              ② 连接邮箱收件箱
            </button>
            <button
              type="button"
              className="cz-zero-step-btn"
              onClick={() => {
                const radar = connectors.find((c) => c.id === 'industry-radar');
                if (radar) openConnectorEntry(radar, null);
              }}
            >
              ③ 订阅行业 RSS 雷达
            </button>
            {connectors.some((c) => c.id === 'agent-logs') && (
              <button
                type="button"
                className="cz-zero-step-btn"
                onClick={() => {
                  const agentLogs = connectors.find((c) => c.id === 'agent-logs');
                  if (agentLogs) openConnectorEntry(agentLogs, null);
                }}
              >
                ④ 同步本地 AI 对话记录
              </button>
            )}
          </div>
        </section>
      )}

      {/* Health Summary Bar */}
      {health && (
        <section className="cz-health-bar" aria-label="连接器健康状态总览">
          <div className="cz-health-stat">
            <span className="cz-health-num cz-mono-num">{health.totalConnectors}</span>
            <span className="cz-health-label">数据源</span>
          </div>
          <div className="cz-health-stat">
            <span className="cz-health-num cz-mono-num">{health.configuredCount}</span>
            <span className="cz-health-label">已配置</span>
          </div>
          <div className="cz-health-stat is-ok">
            <span className="cz-health-num cz-mono-num">{health.healthyCount}</span>
            <span className="cz-health-label">运行健康</span>
          </div>
          <div className={`cz-health-stat${health.errorCount > 0 ? ' is-error' : ''}`}>
            <span className="cz-health-num cz-mono-num">{health.errorCount}</span>
            <span className="cz-health-label">异常告警</span>
          </div>
          <div className="cz-health-stat">
            <span className="cz-health-num cz-mono-num">{health.totalSyncedDocs}</span>
            <span className="cz-health-label">已同步文档</span>
          </div>
          <div className="cz-health-stat is-meta">
            <span className="cz-health-time">
              最近同步：{formatRelativeTime(health.lastSyncAt)}
            </span>
            {(onOpenKnowledge || onGoToKnowledge) && (
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                onClick={() => openKnowledgeForConnector()}
              >
                去知识库检索 →
              </button>
            )}
          </div>
        </section>
      )}

      {toast && (
        <div
          className={`cz-inline-toast ${toast.type === 'ok' ? 'is-ok' : 'is-error'}`}
          role="status"
        >
          <span>{toast.text}</span>
          <button
            type="button"
            className="cz-toast-close"
            aria-label="关闭提示"
            onClick={() => setToast(null)}
          >
            ×
          </button>
        </div>
      )}

      {error && (
        <div className="cz-card-error" role="alert">
          <p>{error}</p>
          <button type="button" className="cz-btn" onClick={() => void loadConnectors()}>
            重新加载
          </button>
        </div>
      )}

      {/* Category Filter Pills */}
      <div className="cz-filter-pill-row" role="tablist" aria-label="按类别筛选连接器">
        {CATEGORY_FILTERS.map((cat) => (
          <button
            key={cat.id}
            type="button"
            role="tab"
            aria-selected={categoryFilter === cat.id}
            className={`cz-filter-pill${categoryFilter === cat.id ? ' is-active' : ''}`}
            onClick={() => setCategoryFilter(cat.id)}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {/* Connector Cards Grid */}
      {loading ? (
        <div className="cz-connectors-grid">
          <div className="cz-skeleton-card" />
          <div className="cz-skeleton-card" />
          <div className="cz-skeleton-card" />
        </div>
      ) : (
        <div className="cz-connectors-grid">
          {filteredConnectors.map((conn) => {
            const statusInfo = STATUS_META[conn.status];
            const busyAction = busyMap[conn.id];
            const isConfirmingDelete = confirmDisconnectId === conn.id;
            const entrySpec = getConnectorEntrySpec(conn.id);
            const activeSub = detectConfiguredSubEntry(conn.id, conn.configured, conn.settings);

            return (
              <article
                key={conn.id}
                className={`cz-connector-card ${statusInfo.className}`}
                tabIndex={0}
                role="button"
                aria-label={`配置连接器 ${conn.manifest.name}`}
                onClick={() => openConnectorEntry(conn, null)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openConnectorEntry(conn, null);
                  }
                }}
              >
                <div className="cz-connector-card-top">
                  <div className="cz-connector-title-wrap">
                    <SourceIcon id={conn.manifest.id} />
                    <div>
                      <h3 className="cz-connector-name">{conn.manifest.name}</h3>
                      <div className="cz-connector-badges">
                        <span className={`cz-status-pill ${statusInfo.className}`}>
                          <span className="cz-status-dot" aria-hidden="true" />
                          {statusInfo.label}
                        </span>
                        {activeSub && (
                          <span className="cz-badge">当前：{activeSub.shortLabel}</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <p className="cz-connector-tagline">
                  {entrySpec?.cardSummary ?? conn.manifest.tagline}
                </p>

                {/* Fine-grained sub-entry shortcuts */}
                {entrySpec && (
                  <div
                    className="cz-connector-subentries"
                    aria-label={`${conn.manifest.name} 细分入口`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {entrySpec.entries.map((entry) => {
                      const isActive = activeSub?.id === entry.id;
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          className={`cz-subentry-chip${isActive ? ' is-active' : ''}`}
                          onClick={() => openConnectorEntry(conn, entry.id)}
                        >
                          {isActive && <span className="cz-subentry-dot" aria-hidden="true" />}
                          <span>{entry.shortLabel}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="cz-connector-meta-row">
                  <span className="cz-mono-num">
                    文档 {conn.totalSyncedDocs} ·{' '}
                    {conn.intervalMinutes > 0 ? `每 ${conn.intervalMinutes} 分钟` : '手动同步'}
                  </span>
                  <span>{formatRelativeTime(conn.lastSyncAt)}</span>
                </div>

                {conn.secrets?.hasSecret && (
                  <div className="cz-connector-secret-note">
                    <LockKeyhole size={14} /> 凭据已保存在本机 ({conn.secrets.maskedPreview})
                  </div>
                )}

                {conn.lastError && (
                  <div className="cz-connector-error-note" role="alert">
                    ⚠ {conn.lastError}
                  </div>
                )}

                <div
                  className="cz-connector-card-actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className={`cz-btn cz-btn-compact${conn.configured ? '' : ' is-primary'}`}
                    onClick={() => openConnectorEntry(conn, null)}
                  >
                    {conn.id === 'agent-logs' ? '同步会话' : conn.configured ? '修改配置' : '选择接入 →'}
                  </button>

                  {conn.configured && conn.id !== 'agent-logs' && (
                    <>
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact is-primary"
                        disabled={Boolean(busyAction)}
                        onClick={() => void handleQuickSync(conn)}
                      >
                        {busyAction === 'sync' ? '同步中...' : '立即同步'}
                      </button>
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact"
                        disabled={Boolean(busyAction)}
                        onClick={() => void handleQuickTest(conn)}
                      >
                        {busyAction === 'test' ? '检测中...' : '测试'}
                      </button>
                    </>
                  )}

                  {(conn.configured || conn.totalSyncedDocs > 0) &&
                    (onOpenKnowledge || onGoToKnowledge) && (
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact"
                        onClick={() => openKnowledgeForConnector(conn.id)}
                      >
                        <BookOpen size={13} aria-hidden="true" /> 查看已同步文档
                      </button>
                    )}

                  {conn.manifest.supportsFileImport && (
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      onClick={() => setImportTarget(conn)}
                    >
                      导入文件
                    </button>
                  )}

                  {conn.configured &&
                    (isConfirmingDelete ? (
                      <div className="cz-disconnect-confirm" role="group" aria-label={`确认断开 ${conn.manifest.name}`}>
                        <label className="cz-disconnect-purge-label">
                          <input
                            type="checkbox"
                            checked={disconnectPurgeDocs}
                            onChange={(e) => setDisconnectPurgeDocs(e.target.checked)}
                          />
                          <span>同时清理该数据源已入库的知识库文档</span>
                        </label>
                        <div className="cz-inline-confirm">
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact cz-btn-danger"
                            disabled={Boolean(busyAction)}
                            onClick={() => void handleDisconnect(conn)}
                          >
                            确认断开
                          </button>
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact"
                            onClick={() => {
                              setConfirmDisconnectId(null);
                              setDisconnectPurgeDocs(false);
                            }}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact cz-btn-ghost"
                        onClick={() => {
                          setConfirmDisconnectId(conn.id);
                          setDisconnectPurgeDocs(false);
                        }}
                      >
                        断开
                      </button>
                    ))}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Subtle Secondary Demo Data Footnote (Demoted from primary CTA) */}
      {!loading && (
        <div className="cz-demo-seed-foot">
          <span className="cz-muted-text">还没准备好连接真实账号？可先用示例内容预览检索体验：</span>
          <button
            type="button"
            className="cz-btn cz-btn-ghost cz-btn-compact"
            disabled={demoSeeding}
            onClick={() => void handleSeedDemo()}
          >
            {demoSeeding ? '正在载入演示数据...' : '体验示例数据（载入 16 条演示文档）'}
          </button>
        </div>
      )}

      {/* Fine-grained Single-Step Guided Onboarding Wizard */}
      <ConnectorWizardModal
        open={Boolean(activeWizardConnector)}
        connector={activeWizardConnector}
        initialEntryId={wizardState?.entryId ?? null}
        onClose={() => setWizardState(null)}
        onQuickAction={handleQuickAction}
        onSaved={() => {
          void loadConnectors();
          onDataMutated?.();
        }}
      />

      {/* Quick Manual Chat Paste Modal */}
      {pasteModalOpen && (
        <div
          className="cz-backdrop is-center"
          role="dialog"
          aria-modal="true"
          aria-label="粘贴对话摘录入库"
          onClick={() => {
            if (!pasteSubmitting) setPasteModalOpen(false);
          }}
        >
          <div className="cz-modal cz-modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="cz-panel-header">
              <div>
                <div className="cz-section-mini-label">对话流</div>
                <h3 className="cz-modal-title">粘贴重要聊天 / 合并转发入库</h3>
              </div>
              <button
                type="button"
                className="cz-btn cz-btn-ghost"
                disabled={pasteSubmitting}
                onClick={() => setPasteModalOpen(false)}
              >
                关闭
              </button>
            </div>

            <form className="cz-panel-body" onSubmit={(e) => void handleManualChatSubmit(e)}>
              <label className="cz-wiz-field">
                <span className="cz-wiz-label">对话标题（可选）</span>
                <input
                  type="text"
                  className="cz-input"
                  placeholder="例如：华南区客户 Q1 报价沟通纪要"
                  value={pasteTitle}
                  onChange={(e) => setPasteTitle(e.target.value)}
                />
              </label>

              <div className="cz-two-col-fields">
                <label className="cz-wiz-field">
                  <span className="cz-wiz-label">参与人（逗号分隔，可选）</span>
                  <input
                    type="text"
                    className="cz-input"
                    placeholder="王总, 陈经理, 我"
                    value={pasteParticipants}
                    onChange={(e) => setPasteParticipants(e.target.value)}
                  />
                </label>

                <label className="cz-wiz-field">
                  <span className="cz-wiz-label">标签（逗号分隔，可选）</span>
                  <input
                    type="text"
                    className="cz-input"
                    placeholder="客户, 报价, 跟进"
                    value={pasteTags}
                    onChange={(e) => setPasteTags(e.target.value)}
                  />
                </label>
              </div>

              <label className="cz-wiz-field">
                <span className="cz-wiz-label">
                  对话正文 <span className="cz-wiz-req">*</span>
                </span>
                <textarea
                  className="cz-textarea"
                  rows={7}
                  required
                  placeholder="直接粘贴微信合并转发、飞书讨论记录或会议聊天精华..."
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                />
              </label>

              <div className="cz-modal-foot-actions">
                <button
                  type="button"
                  className="cz-btn"
                  disabled={pasteSubmitting}
                  onClick={() => setPasteModalOpen(false)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="cz-btn is-primary"
                  disabled={pasteSubmitting || !pasteText.trim()}
                >
                  {pasteSubmitting ? '正在写入知识库...' : '立即入库并建立索引'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick File Drag/Pick Import Modal */}
      {importTarget && (
        <div
          className="cz-backdrop is-center"
          role="dialog"
          aria-modal="true"
          aria-label={`向 ${importTarget.manifest.name} 导入文件`}
          onClick={() => {
            if (!importBusy) setImportTarget(null);
          }}
        >
          <div className="cz-modal cz-modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="cz-panel-header">
              <div>
                <div className="cz-section-mini-label">本地导入</div>
                <h3 className="cz-modal-title">
                  向「{importTarget.manifest.name}」导入文件
                </h3>
              </div>
              <button
                type="button"
                className="cz-btn cz-btn-ghost"
                disabled={importBusy}
                onClick={() => setImportTarget(null)}
              >
                关闭
              </button>
            </div>

            <div className="cz-panel-body">
              <div
                className={`cz-dropzone${importDragging ? ' is-dragging' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setImportDragging(true);
                }}
                onDragLeave={() => setImportDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setImportDragging(false);
                  if (e.dataTransfer.files?.length) {
                    void handleImportFilesList(e.dataTransfer.files);
                  }
                }}
              >
                <div className="cz-dropzone-icon" aria-hidden="true">
                  <FolderUp />
                </div>
                <strong>拖拽文件到此处，或点击选择本地文件</strong>
                <p className="cz-muted-text">
                  支持 .md / .txt / .csv / .json / .jsonl / .html / .ics / .docx / .pdf（单次总大小上限 10MB）
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="cz-sr-only"
                  aria-label="选择要导入的文件"
                  onChange={(e) => {
                    if (e.target.files?.length) {
                      void handleImportFilesList(e.target.files);
                    }
                  }}
                />
                <button
                  type="button"
                  className="cz-btn is-primary"
                  disabled={importBusy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {importBusy ? '正在解析并入库...' : '选择本地文件'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
