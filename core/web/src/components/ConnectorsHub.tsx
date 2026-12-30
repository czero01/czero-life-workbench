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
import {
  fetchVaultStatus,
  importVaultBills,
  initVault,
  unlockVault
} from '../hooks/useVaultApi.js';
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
  vaultSessionToken?: string | null;
  onVaultSessionTokenChange?: (token: string | null) => void;
  onBillsPolicySync?: (summary: { billsCount: number; allowAiRead: boolean }) => void;
  onOpenVaultBills?: () => void;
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
  onOpenKnowledge,
  vaultSessionToken,
  onVaultSessionTokenChange,
  onBillsPolicySync,
  onOpenVaultBills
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
  const [toast, setToast] = useState<{
    type: 'ok' | 'error';
    text: string;
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);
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

  // Inline Vault master-password gate when importing personal bills while vault is locked
  const [pendingBillPayloads, setPendingBillPayloads] = useState<
    Array<{ name: string; contentBase64: string }>
  >([]);
  const [billVaultMode, setBillVaultMode] = useState<'none' | 'unlock' | 'init'>('none');
  const [billVaultPassword, setBillVaultPassword] = useState('');
  const [billVaultConfirm, setBillVaultConfirm] = useState('');
  const [billVaultError, setBillVaultError] = useState<string | null>(null);
  const [billVaultSubmitting, setBillVaultSubmitting] = useState(false);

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

  const showToast = (
    type: 'ok' | 'error',
    text: string,
    action?: { label: string; onClick: () => void }
  ) => {
    setToast({
      type,
      text,
      actionLabel: action?.label,
      onAction: action?.onClick
    });
  };

  const resetBillVaultGate = () => {
    setPendingBillPayloads([]);
    setBillVaultMode('none');
    setBillVaultPassword('');
    setBillVaultConfirm('');
    setBillVaultError(null);
    setBillVaultSubmitting(false);
  };

  const closeImportModal = () => {
    resetBillVaultGate();
    setImportTarget(null);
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

  const runEncryptedBillImport = async (
    token: string,
    billPayloads: Array<{ name: string; contentBase64: string }>
  ) => {
    const billRes = await importVaultBills(token, billPayloads);
    onBillsPolicySync?.({
      billsCount: billRes.totalTransactions,
      allowAiRead: billRes.allowAiRead
    });
    showToast(
      'ok',
      billRes.summary,
      onOpenVaultBills
        ? { label: '前往加密账单查看 / 设置 AI 授权 →', onClick: onOpenVaultBills }
        : undefined
    );
    resetBillVaultGate();
    setImportTarget(null);
    onDataMutated?.();
  };

  const handleBillVaultUnlockAndImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pendingBillPayloads.length === 0) return;
    setBillVaultError(null);

    if (billVaultMode === 'init') {
      if (billVaultPassword.length < 8) {
        setBillVaultError('主密码至少需要 8 位字符。');
        return;
      }
      if (billVaultPassword !== billVaultConfirm) {
        setBillVaultError('两次输入的主密码不一致，请重新确认。');
        return;
      }
    } else if (!billVaultPassword) {
      setBillVaultError('请输入密钥库主密码。');
      return;
    }

    setBillVaultSubmitting(true);
    try {
      const authRes =
        billVaultMode === 'init'
          ? await initVault({ masterPassword: billVaultPassword })
          : await unlockVault(billVaultPassword);
      onVaultSessionTokenChange?.(authRes.sessionToken);
      setBillVaultPassword('');
      setBillVaultConfirm('');
      await runEncryptedBillImport(authRes.sessionToken, pendingBillPayloads);
    } catch (err) {
      setBillVaultError(err instanceof Error ? err.message : String(err));
    } finally {
      setBillVaultSubmitting(false);
    }
  };

  const handleImportFilesList = async (fileList: FileList | File[]) => {
    if (!importTarget) return;
    const filesArr = Array.from(fileList);
    if (filesArr.length === 0) return;

    setImportBusy(true);
    setBillVaultError(null);
    try {
      const isCalendarBills = importTarget.id === 'calendar-bills';
      const billFiles: File[] = [];
      const regularFiles: File[] = [];

      for (const file of filesArr) {
        const lower = file.name.toLowerCase();
        const looksLikePersonalBill =
          /(?:微信|支付宝|wechat|alipay).*\.(?:xlsx|csv|xls|zip)$/i.test(file.name) ||
          /(?:账单|交易流水).*\.(?:xlsx|csv|xls|zip)$/i.test(file.name);
        if (
          (isCalendarBills &&
            (lower.endsWith('.xlsx') ||
              lower.endsWith('.csv') ||
              lower.endsWith('.xls') ||
              lower.endsWith('.zip'))) ||
          looksLikePersonalBill
        ) {
          billFiles.push(file);
        } else {
          regularFiles.push(file);
        }
      }

      let regularImportedDocs = 0;
      let regularAdded = 0;
      let regularUpdated = 0;
      if (regularFiles.length > 0) {
        const payloads: Array<{ name: string; contentText?: string; contentBase64?: string }> = [];
        for (const file of regularFiles) {
          const lower = file.name.toLowerCase();
          if (
            lower.endsWith('.pdf') ||
            lower.endsWith('.docx') ||
            lower.endsWith('.xlsx') ||
            lower.endsWith('.csv')
          ) {
            const contentBase64 = await readFileAsBase64(file);
            payloads.push({ name: file.name, contentBase64 });
          } else {
            const contentText = await readFileAsText(file);
            payloads.push({ name: file.name, contentText });
          }
        }

        const res = await importConnectorFiles(importTarget.id, payloads);
        regularImportedDocs = res.importedCount;
        regularAdded = res.result.added;
        regularUpdated = res.result.updated;
      }

      if (billFiles.length > 0) {
        const billPayloads: Array<{ name: string; contentBase64: string }> = [];
        for (const file of billFiles) {
          const contentBase64 = await readFileAsBase64(file);
          billPayloads.push({ name: file.name, contentBase64 });
        }

        const vaultStatus = await fetchVaultStatus(vaultSessionToken);
        if (vaultStatus.unlocked && vaultSessionToken) {
          await runEncryptedBillImport(vaultSessionToken, billPayloads);
        } else {
          if (vaultSessionToken && !vaultStatus.unlocked) {
            onVaultSessionTokenChange?.(null);
          }
          setPendingBillPayloads(billPayloads);
          setBillVaultMode(vaultStatus.initialized ? 'unlock' : 'init');
          setBillVaultPassword('');
          setBillVaultConfirm('');
        }
        await loadConnectors();
        return;
      }

      if (regularImportedDocs === 0) {
        showToast(
          'error',
          `未能从所选文件中解析出有效内容（已解析 0 篇）。请确认文件格式受支持且表头完整。`
        );
      } else {
        showToast(
          'ok',
          `已向「${importTarget.manifest.name}」导入 ${regularImportedDocs} 份文档（新增 ${regularAdded} / 更新 ${regularUpdated}）`
        );
        closeImportModal();
      }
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
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => {
                const fn = toast.onAction;
                setToast(null);
                fn?.();
              }}
            >
              {toast.actionLabel}
            </button>
          )}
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
            if (!importBusy && !billVaultSubmitting) closeImportModal();
          }}
        >
          <div className="cz-modal cz-modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="cz-panel-header">
              <div>
                <div className="cz-section-mini-label">
                  {importTarget.id === 'calendar-bills' ? '本地加密导入' : '本地导入'}
                </div>
                <h3 className="cz-modal-title">
                  向「{importTarget.manifest.name}」导入文件
                </h3>
              </div>
              <button
                type="button"
                className="cz-btn cz-btn-ghost"
                disabled={importBusy || billVaultSubmitting}
                onClick={() => closeImportModal()}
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
                  {importTarget.id === 'calendar-bills'
                    ? '支持微信新版 .xlsx、微信/支付宝 .csv 账单（将使用密钥库主密码加密保存到 bills.enc.json）以及 .ics 日历文件'
                    : '支持 .md / .txt / .csv / .xlsx / .json / .jsonl / .html / .ics / .docx / .pdf（单次总大小上限 10MB）'}
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={
                    importTarget.id === 'calendar-bills'
                      ? '.xlsx,.csv,.ics,.ical'
                      : undefined
                  }
                  className="cz-sr-only"
                  aria-label="选择要导入的文件"
                  onChange={(e) => {
                    const files = e.target.files ? Array.from(e.target.files) : [];
                    e.target.value = '';
                    if (files.length > 0) {
                      void handleImportFilesList(files);
                    }
                  }}
                />
                <button
                  type="button"
                  className="cz-btn is-primary"
                  disabled={importBusy || billVaultSubmitting}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {importBusy ? '正在解析并入库...' : '选择本地文件'}
                </button>
              </div>

              {billVaultMode !== 'none' && pendingBillPayloads.length > 0 && (
                <form
                  className="cz-vault-inline-unlock-box"
                  onSubmit={(e) => void handleBillVaultUnlockAndImport(e)}
                >
                  <div>
                    <strong>
                      <LockKeyhole size={14} aria-hidden="true" />{' '}
                      {billVaultMode === 'init'
                        ? '首次加密导入账单：设置统一主密码（与本地加密密钥库共用）'
                        : '请输入密钥库主密码以解锁并加密导入账单'}
                    </strong>
                    <p className="cz-muted-text" style={{ margin: '4px 0 0', fontSize: '0.8rem' }}>
                      待加密文件：{pendingBillPayloads.map((f) => f.name).join('、')}。账单将直接用 AES-256-GCM 加密写入 <code>my-space/.vault/bills.enc.json</code>，不在知识库留存明文；解锁后可在密钥库自主开关是否授权 AI 读取。
                    </p>
                  </div>

                  {billVaultError && (
                    <div className="cz-connector-error-note" role="alert">
                      ⚠ {billVaultError}
                    </div>
                  )}

                  <div className="cz-vault-inline-unlock-row">
                    <input
                      type="password"
                      className="cz-input"
                      autoComplete={billVaultMode === 'init' ? 'new-password' : 'current-password'}
                      placeholder={
                        billVaultMode === 'init'
                          ? '设置主密码（至少 8 位，与密钥库共用）'
                          : '输入你的密钥库主密码'
                      }
                      value={billVaultPassword}
                      onChange={(e) => setBillVaultPassword(e.target.value)}
                      required
                    />
                    {billVaultMode === 'init' && (
                      <input
                        type="password"
                        className="cz-input"
                        autoComplete="new-password"
                        placeholder="再次确认主密码"
                        value={billVaultConfirm}
                        onChange={(e) => setBillVaultConfirm(e.target.value)}
                        required
                      />
                    )}
                    <button
                      type="submit"
                      className="cz-btn is-primary"
                      disabled={billVaultSubmitting}
                    >
                      {billVaultSubmitting
                        ? '正在加密入库…'
                        : billVaultMode === 'init'
                          ? '初始化并加密导入'
                          : '解锁并加密导入'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
