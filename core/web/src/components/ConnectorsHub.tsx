import { parseFeedUrlsInput } from './IndustryRadarManager.js';
import { LOCAL_SOURCES } from './LocalSourceImport.js';
import { SourceIcon } from './SourceIcon.js';
import { getCollabEntryIdForAccount, parseWorkCollabAccounts } from './WorkCollabManager.js';
import { FolderUp, BookOpen, ChevronDown, LockKeyhole } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteConnectorConfig,
  fetchConnectors,
  importConnectorFiles,
  seedDemoSandbox,
  syncConnector,
  testConnector
} from '../hooks/useV2Api.js';
import {
  importLedgerBills,
  importScannedLedgerBills
} from '../hooks/useLedgerApi.js';
import {
  fetchVaultStatus,
  initVault,
  unlockVault
} from '../hooks/useVaultApi.js';
import type {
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
import {
  CALENDAR_FEATURES_TEMPORARILY_DELISTED,
  isConnectorTemporarilyDelisted
} from './connectorVisibility.js';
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
  isActive?: boolean;
}

const SOURCE_COPY: Record<string, [string, string]> = {
  'agent-logs': ['AI 会话', '查找 Codex、Claude Code、Cursor 等工具的本地会话。'],
  'local-docs': ['文档与笔记', '查找 Obsidian、Logseq、微信读书等笔记和本地文档。'],
  'calendar-bills': CALENDAR_FEATURES_TEMPORARILY_DELISTED
    ? ['个人账单', '查找微信支付和支付宝账单。']
    : ['日历与账单', '查找日历文件、微信支付和支付宝账单。'],
  'email-imap': ['邮箱', '连接 QQ、网易、Gmail 等邮箱，读取收件箱。'],
  'industry-radar': ['资讯订阅', '选择推荐资讯源，或追踪自己关心的关键词。'],
  'work-collab': ['办公协同', '授权飞书、钉钉或企业微信，读取文档和日程。']
};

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
  onOpenVaultBills,
  isActive = true
}) => {
  const [connectors, setConnectors] = useState<ConnectorSummary[]>([]);
  const [health, setHealth] = useState<ConnectorHealthSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [moreId, setMoreId] = useState<string | null>(null);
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

  // Quick Modal: File Import
  const [importTarget, setImportTarget] = useState<ConnectorSummary | null>(null);
  const [importDragging, setImportDragging] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Inline Vault master-password gate when importing personal bills while vault is locked
  const [pendingBillPayloads, setPendingBillPayloads] = useState<
    Array<{ name: string; contentBase64: string }>
  >([]);
  const [pendingScan, setPendingScan] = useState<{ id: string; count: number } | null>(null);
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

  const visibleConnectors = useMemo(
    () => connectors.filter((c) => !isConnectorTemporarilyDelisted(c.id)),
    [connectors]
  );

  // Honor deep-link wizard launch from FirstRunTourModal or Desk/Jarvis shortcuts
  const effectiveInitialConnectorId = initialConnectorId ?? initialWizardConnectorId ?? null;
  useEffect(() => {
    if (!effectiveInitialConnectorId || connectors.length === 0) return;
    if (isConnectorTemporarilyDelisted(effectiveInitialConnectorId)) {
      onClearInitialConnector?.();
      onClearInitialWizard?.();
      return;
    }
    const match = visibleConnectors.find((c) => c.id === effectiveInitialConnectorId);
    if (match) {
      setWizardState({ connectorId: match.id, entryId: null });
      onClearInitialConnector?.();
      onClearInitialWizard?.();
    }
  }, [
    effectiveInitialConnectorId,
    connectors.length,
    visibleConnectors,
    onClearInitialConnector,
    onClearInitialWizard
  ]);

  // Close Upload File modal cleanly on Escape
  useEffect(() => {
    if (!isActive || !importTarget) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.key === 'Escape' || e.key === 'Esc') && !e.isComposing) {
        if (importTarget && !importBusy && !billVaultSubmitting) {
          e.preventDefault();
          e.stopPropagation();
          closeImportModal();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, importTarget, importBusy, billVaultSubmitting]);

  const activeWizardConnector = useMemo(
    () => (wizardState ? visibleConnectors.find((c) => c.id === wizardState.connectorId) ?? null : null),
    [visibleConnectors, wizardState]
  );

  const defaultFileImportConnector = useMemo(
    () =>
      visibleConnectors.find((c) => c.id === 'local-docs') ??
      visibleConnectors.find((c) => c.manifest.supportsFileImport) ??
      null,
    [visibleConnectors]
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
      if (action === 'import-file') {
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
      setMoreId(null);
      setWizardState({ connectorId: connector.id, entryId });
    },
    [handleQuickAction]
  );

  const groups = [
    { name: '本机资料', items: visibleConnectors.filter((c) => LOCAL_SOURCES[c.id]) },
    { name: '在线服务', items: visibleConnectors.filter((c) => !LOCAL_SOURCES[c.id]) }
  ];

  const visibleHealth = useMemo(() => {
    if (!health) return null;
    const configuredCount = visibleConnectors.filter((c) => c.configured).length;
    const errorCount = visibleConnectors.filter((c) => c.status === 'error').length;
    const totalSyncedDocs = visibleConnectors.reduce(
      (sum, c) => sum + (c.totalSyncedDocs ?? 0),
      0
    );
    return { configuredCount, errorCount, totalSyncedDocs };
  }, [health, visibleConnectors]);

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
    setPendingScan(null);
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
      const res = await seedDemoSandbox();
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

  const runEncryptedBillImport = async (
    token: string,
    billPayloads: Array<{ name: string; contentBase64: string }>,
    scanId?: string
  ) => {
    const billRes = scanId
      ? await importScannedLedgerBills(token, scanId)
      : await importLedgerBills(token, billPayloads);
    onBillsPolicySync?.({
      billsCount: billRes.totalTransactions,
      allowAiRead: billRes.allowAiRead
    });
    showToast(
      'ok',
      billRes.summary,
      onOpenVaultBills
        ? { label: '前往记账本查看 / 设置 AI 授权 →', onClick: onOpenVaultBills }
        : undefined
    );
    resetBillVaultGate();
    setImportTarget(null);
    onDataMutated?.();
  };

  const handleBillVaultUnlockAndImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingScan && pendingBillPayloads.length === 0) return;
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
      await runEncryptedBillImport(authRes.sessionToken, pendingBillPayloads, pendingScan?.id);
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

      if (isCalendarBills && CALENDAR_FEATURES_TEMPORARILY_DELISTED && billFiles.length === 0) {
        showToast('error', '个人账单目前仅支持导入微信支付或支付宝账单（.xlsx / .csv）。');
        return;
      }

      // 1. Handle non-bill files (e.g. .ics calendar files or other connectors)
      let regularImportedDocs = 0;
      let regularAdded = 0;
      let regularUpdated = 0;
      if (regularFiles.length > 0 && !(isCalendarBills && CALENDAR_FEATURES_TEMPORARILY_DELISTED)) {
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

      // 2. Route personal bills through the shared-master-password Encrypted Vault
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
    <main className="cz-main cz-v2-cabin cz-sources" aria-label="数据源连接器中心">
      <div className="cz-cabin-page-head">
        <div>
          <h2 className="cz-cabin-page-title">数据源</h2>
          <p className="cz-cabin-page-desc">选择本机资料即可自动查找，确认后再导入知识库。</p>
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
        </div>
      </div>

      {visibleHealth && visibleHealth.configuredCount > 0 && (
        <div className="cz-sync-summary">
          <span>已连接 {visibleHealth.configuredCount} 个数据源 · 已同步 {visibleHealth.totalSyncedDocs.toLocaleString()} 份文档</span>
          {visibleHealth.errorCount > 0 && <span className="cz-connector-error-note">{visibleHealth.errorCount} 个同步异常</span>}
          {(onOpenKnowledge || onGoToKnowledge) && (
            <button type="button" className="cz-btn cz-btn-ghost cz-btn-compact" onClick={() => openKnowledgeForConnector()}>
              打开知识库 →
            </button>
          )}
        </div>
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

      {/* Connector Cards Grid */}
      {loading ? (
        <div className="cz-connectors-grid">
          <div className="cz-skeleton-card" />
          <div className="cz-skeleton-card" />
          <div className="cz-skeleton-card" />
        </div>
      ) : (
        groups.map((group) => group.items.length > 0 && (
        <section key={group.name} className="cz-sync-group" aria-label={group.name}>
          <h3>{group.name}</h3>
          <div className="cz-connectors-grid">
          {group.items.map((conn) => {
            const statusInfo = STATUS_META[conn.status];
            const local = Boolean(LOCAL_SOURCES[conn.id]);
            const more = moreId === conn.id;
            const [title, description] = SOURCE_COPY[conn.id] ?? [conn.manifest.name, conn.manifest.tagline];
            const busyAction = busyMap[conn.id];
            const isConfirmingDelete = confirmDisconnectId === conn.id;
            const entrySpec = getConnectorEntrySpec(conn.id);
            const activeSub = detectConfiguredSubEntry(conn.id, conn.configured, conn.settings);
            const linkedEmailAccounts =
              conn.id === 'email-imap' && Array.isArray(conn.settings.accounts)
                ? conn.settings.accounts.filter(
                    (a): a is Record<string, unknown> =>
                      Boolean(a && typeof a === 'object' && !Array.isArray(a) && typeof (a as Record<string, unknown>).email === 'string' && String((a as Record<string, unknown>).email).trim())
                  )
                : [];
            const linkedEmailCount =
              conn.id === 'email-imap'
                ? linkedEmailAccounts.length > 0
                  ? linkedEmailAccounts.length
                  : conn.configured && typeof conn.settings.email === 'string' && conn.settings.email.trim()
                    ? 1
                    : 0
                : 0;
            const linkedEmailProviders = new Set<string>(
              linkedEmailAccounts.length > 0
                ? linkedEmailAccounts.map((a) => String(a.provider ?? '').trim().toLowerCase()).filter(Boolean)
                : activeSub
                  ? [activeSub.id]
                  : []
            );
            const radarFeedCount =
              conn.id === 'industry-radar' && conn.configured
                ? parseFeedUrlsInput(conn.settings.rssUrls).length
                : 0;
            const radarKeywordCount =
              conn.id === 'industry-radar' && conn.configured && Array.isArray(conn.settings.keywords)
                ? conn.settings.keywords.filter((k) => String(k).trim().length > 0).length
                : 0;
            const linkedCollabAccounts =
              conn.id === 'work-collab' ? parseWorkCollabAccounts(conn) : [];
            const linkedCollabEntryIds = new Set<string>(
              linkedCollabAccounts.map((acc) => getCollabEntryIdForAccount(acc))
            );

            return (
              <article
                key={conn.id}
                className={`cz-connector-card ${statusInfo.className}`}
                tabIndex={0}
                role="button"
                aria-label={`配置连接器 ${conn.manifest.name}`}
                onClick={() => openConnectorEntry(conn, null)}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    openConnectorEntry(conn, null);
                  }
                }}
              >
                <div className="cz-sync-card-head">
                  <SourceIcon id={conn.manifest.id} />
                  <h4 className="cz-connector-name">{title}</h4>
                  {conn.configured && (
                    <span className={`cz-status-pill ${statusInfo.className}`}>
                      <span className="cz-status-dot" aria-hidden="true" />
                      {conn.status === 'error' ? '同步异常' : !conn.enabled || !conn.intervalMinutes ? '手动同步' : '已连接'}
                    </span>
                  )}
                </div>
                <p className="cz-connector-tagline">{description}</p>
                {conn.configured && (
                  <span className="cz-sync-meta">
                    {conn.id === 'local-docs' && Array.isArray(conn.settings.directories) && conn.settings.directories.length > 0
                      ? `已关联 ${conn.settings.directories.length} 个文件夹 · `
                      : conn.id === 'email-imap' && linkedEmailCount > 0
                        ? `已关联 ${linkedEmailCount} 个邮箱 · `
                        : conn.id === 'industry-radar' && radarFeedCount > 0
                          ? `已订阅 ${radarFeedCount} 个源 · `
                          : conn.id === 'industry-radar' && conn.settings.enablePublicSearchFeeds === true && radarKeywordCount > 0
                            ? `已追踪 ${radarKeywordCount} 个关键词 · `
                            : conn.id === 'work-collab' && linkedCollabAccounts.length > 0
                              ? `已关联 ${linkedCollabAccounts.length} 个账号 · `
                              : ''}
                    已同步 {conn.totalSyncedDocs.toLocaleString()} 份 · {formatRelativeTime(conn.lastSyncAt)}
                  </span>
                )}
                <div className="cz-connector-card-actions cz-sync-actions" onClick={(e) => e.stopPropagation()}>
                  <button type="button" className="cz-btn cz-btn-compact is-primary"
                    disabled={Boolean(busyAction)}
                    onClick={() => conn.configured && !local ? void handleQuickSync(conn) : openConnectorEntry(conn)}>
                    {busyAction === 'sync' ? '同步中…' : local ? '自动检测' : conn.configured ? '立即同步' :
                      conn.id === 'industry-radar' ? '选择订阅' : '连接账号'}
                  </button>
                  <button type="button" className="cz-btn cz-btn-compact cz-btn-ghost" aria-expanded={more}
                    onClick={() => {
                      setMoreId(more ? null : conn.id);
                      setConfirmDisconnectId(null);
                      setDisconnectPurgeDocs(false);
                    }}>
                    更多 <ChevronDown size={14} aria-hidden="true" />
                  </button>
                </div>
                {more && <div className="cz-sync-more" onClick={(e) => e.stopPropagation()}>
                {/* Fine-grained sub-entry shortcuts */}
                {entrySpec && (
                  <div
                    className="cz-connector-subentries"
                    aria-label={`${conn.manifest.name} 细分入口`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {entrySpec.entries.map((entry) => {
                      const isActive =
                        conn.id === 'email-imap'
                          ? linkedEmailProviders.has(entry.id)
                          : conn.id === 'work-collab'
                            ? linkedCollabEntryIds.has(entry.id)
                            : activeSub?.id === entry.id;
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

                {conn.lastError && (
                  <div className="cz-connector-error-note" role="alert">
                    ⚠ {conn.lastError}
                  </div>
                )}

                <div
                  className="cz-connector-card-actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  {conn.configured && !local && (
                    <>
                      <button type="button" className="cz-btn cz-btn-compact" onClick={() => openConnectorEntry(conn)}>修改配置</button>
                      <button type="button" className="cz-btn cz-btn-compact" disabled={Boolean(busyAction)}
                        onClick={() => void handleQuickTest(conn)}>{busyAction === 'test' ? '检测中…' : '测试连接'}</button>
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
                </div>}
              </article>
            );
          })}
          </div>
        </section>
        ))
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
            {demoSeeding ? '正在载入演示数据...' : '体验示例数据（载入 12 条演示文档）'}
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
        onImportBills={async (id, count) => {
          const status = await fetchVaultStatus(vaultSessionToken);
          if (status.unlocked && vaultSessionToken) {
            await runEncryptedBillImport(vaultSessionToken, [], id);
          } else {
            resetBillVaultGate();
            setPendingScan({ id, count });
            setImportTarget(activeWizardConnector);
            setBillVaultMode(status.initialized ? 'unlock' : 'init');
          }
          setWizardState(null);
        }}
        onSaved={() => {
          void loadConnectors();
          onDataMutated?.();
        }}
      />

      {/* Quick File Drag/Pick Import Modal */}
      {importTarget && (() => {
        const importTargetTitle =
          CALENDAR_FEATURES_TEMPORARILY_DELISTED && importTarget.id === 'calendar-bills'
            ? SOURCE_COPY['calendar-bills']?.[0] ?? '个人账单'
            : importTarget.manifest.name;
        return (
        <div
          className="cz-backdrop is-center"
          role="dialog"
          aria-modal="true"
          aria-label={`向 ${importTargetTitle} 导入文件`}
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
                  向「{importTargetTitle}」导入文件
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
              {!pendingScan && <div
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
                    ? CALENDAR_FEATURES_TEMPORARILY_DELISTED
                      ? '支持微信新版 .xlsx、微信/支付宝 .csv 账单（将使用密钥库主密码加密保存到 bills.enc.json）'
                      : '支持微信新版 .xlsx、微信/支付宝 .csv 账单（将使用密钥库主密码加密保存到 bills.enc.json）以及 .ics 日历文件'
                    : '支持 .md / .txt / .csv / .xlsx / .json / .jsonl / .html / .ics / .docx / .pdf（单次总大小上限 10MB）'}
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={
                    importTarget.id === 'calendar-bills'
                      ? CALENDAR_FEATURES_TEMPORARILY_DELISTED
                        ? '.xlsx,.csv'
                        : '.xlsx,.csv,.ics,.ical'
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
              </div>}

              {billVaultMode !== 'none' && (pendingScan || pendingBillPayloads.length > 0) && (
                <form
                  className="cz-vault-inline-unlock-box"
                  onSubmit={(e) => void handleBillVaultUnlockAndImport(e)}
                >
                  <div>
                    <strong>
                      <LockKeyhole size={14} aria-hidden="true" />{' '}
                      {billVaultMode === 'init'
                        ? '首次加密导入账单：设置统一主密码（与密钥库、记账本共用）'
                        : '请输入统一主密码以解锁并加密导入账单'}
                    </strong>
                    <p className="cz-muted-text" style={{ margin: '4px 0 0', fontSize: '0.8rem' }}>
                      {pendingScan ? `已检测到 ${pendingScan.count} 份账单。` : `已选择 ${pendingBillPayloads.map((f) => f.name).join('、')}。`}
                      账单仅在本机加密保存。你可以在「记账本」中查看分析并设置是否允许 AI 读取。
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
        );
      })()}
    </main>
  );
};
