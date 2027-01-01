import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileSpreadsheet,
  FolderUp,
  Search,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import {
  CZeroChart,
  type CZeroChartPresetSpec
} from '../../../charts/index.js';
import {
  buildVaultBillsJarvisPrompt,
  buildVaultBillsLocalAgentPrompt,
  type VaultBillsPromptFilters
} from '../../../prompts/vault-bills-prompts.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';
import {
  clearAllLedgerBills,
  deleteLedgerImportBatch,
  fetchLedgerOverview,
  importLedgerBills,
  updateLedgerAiPolicy,
  type LedgerBillDirection,
  type LedgerBillProvider,
  type LedgerOverviewResponse
} from '../hooks/useLedgerApi.js';
import { triggerJarvis } from '../utils/jarvisTrigger.js';
import '../styles/plugin-ai-bar.css';

export interface VaultBillsPanelHandle {
  triggerImport: () => void;
}

export interface VaultBillsPanelProps {
  sessionToken: string;
  vaultTick?: number;
  onSessionExpiresUpdate: (expiresAt: string) => void;
  onStatusSummarySync?: (summary: { billsCount: number; allowAiRead: boolean }) => void;
  onToast: (msg: string, durationMs?: number) => void;
  onError: (err: unknown) => void;
}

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

function providerBadgeLabel(provider: LedgerBillProvider): string {
  if (provider === 'wechat-pay') return '微信支付';
  if (provider === 'alipay') return '支付宝';
  return '个人账单';
}

function directionLabel(direction: LedgerBillDirection): string {
  if (direction === 'expense') return '支出';
  if (direction === 'income') return '收入';
  return '中性';
}

const CATEGORY_ACCENT_TOKENS = [
  'coral',
  'sage',
  'amber',
  'indigo',
  'plum',
  'teal'
] as const;

function formatMoney(amount: number): string {
  return `¥${amount.toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

export const VaultBillsPanel = React.forwardRef<VaultBillsPanelHandle, VaultBillsPanelProps>(({
  sessionToken,
  vaultTick = 0,
  onSessionExpiresUpdate,
  onStatusSummarySync,
  onToast,
  onError
}, ref) => {
  const [overview, setOverview] = useState<LedgerOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [togglingAi, setTogglingAi] = useState(false);
  const [busyBatchId, setBusyBatchId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [copyPromptState, setCopyPromptState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [copyFallbackOpen, setCopyFallbackOpen] = useState(false);

  // Filters
  const [monthFilter, setMonthFilter] = useState<string>('all');
  const [providerFilter, setProviderFilter] = useState<LedgerBillProvider | 'all'>('all');
  const [directionFilter, setDirectionFilter] = useState<LedgerBillDirection | 'all'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [categoryChartMode, setCategoryChartMode] = useState<'donut' | 'bar'>('donut');
  const [listHoveredCategoryIdx, setListHoveredCategoryIdx] = useState<number | null>(null);
  const [chartHoveredCategoryIdx, setChartHoveredCategoryIdx] = useState<number | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const promptActionRef = useRef<HTMLDivElement | null>(null);

  useImperativeHandle(
    ref,
    () => ({
      triggerImport: () => {
        fileInputRef.current?.click();
      }
    }),
    []
  );
  const copyTimerRef = useRef<number | null>(null);
  const loadSeqRef = useRef(0);
  const onSessionExpiresUpdateRef = useRef(onSessionExpiresUpdate);
  const onStatusSummarySyncRef = useRef(onStatusSummarySync);
  const onErrorRef = useRef(onError);
  onSessionExpiresUpdateRef.current = onSessionExpiresUpdate;
  onStatusSummarySyncRef.current = onStatusSummarySync;
  onErrorRef.current = onError;

  const loadBills = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const data = await fetchLedgerOverview(sessionToken, {
        month: monthFilter,
        provider: providerFilter,
        direction: directionFilter,
        category: categoryFilter,
        query: searchQuery,
        limit: 300
      });
      if (seq !== loadSeqRef.current) return;
      setOverview(data);
      onSessionExpiresUpdateRef.current(data.expiresAt);
      onStatusSummarySyncRef.current?.({
        billsCount: data.totalTransactions,
        allowAiRead: data.allowAiRead
      });
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      onErrorRef.current(err);
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [
    sessionToken,
    monthFilter,
    providerFilter,
    directionFilter,
    categoryFilter,
    searchQuery
  ]);

  useEffect(() => {
    void loadBills();
  }, [loadBills, vaultTick]);

  const handleImportFiles = async (fileList: FileList | File[]) => {
    const filesArr = Array.from(fileList);
    if (filesArr.length === 0) return;

    setImporting(true);
    try {
      const payloads: Array<{ name: string; contentBase64: string }> = [];
      for (const file of filesArr) {
        const contentBase64 = await readFileAsBase64(file);
        payloads.push({ name: file.name, contentBase64 });
      }
      const res = await importLedgerBills(sessionToken, payloads);
      onSessionExpiresUpdate(res.expiresAt);
      onStatusSummarySync?.({
        billsCount: res.totalTransactions,
        allowAiRead: res.allowAiRead
      });
      onToast(res.summary, 4800);
      await loadBills();
    } catch (err) {
      onError(err);
    } finally {
      setImporting(false);
    }
  };

  const handleToggleAiRead = async () => {
    if (!overview || togglingAi) return;
    const nextValue = !overview.allowAiRead;
    setTogglingAi(true);
    try {
      const res = await updateLedgerAiPolicy(sessionToken, nextValue);
      onSessionExpiresUpdate(res.expiresAt);
      setOverview((prev) => (prev ? { ...prev, allowAiRead: res.allowAiRead } : prev));
      onStatusSummarySync?.({
        billsCount: overview.totalTransactions,
        allowAiRead: res.allowAiRead
      });
      onToast(
        res.allowAiRead
          ? '已开启账单 AI 读取授权（仅当前解锁会话有效），可复制提示词或直接问问贾维斯'
          : '已关闭授权：AI 助手现已无法读取任何加密账单数据',
        3600
      );
    } catch (err) {
      onError(err);
    } finally {
      setTogglingAi(false);
    }
  };

  const handleDeleteBatch = async (importId: string, filename: string) => {
    setBusyBatchId(importId);
    try {
      const res = await deleteLedgerImportBatch(sessionToken, importId);
      onSessionExpiresUpdate(res.expiresAt);
      onToast(`已删除批次「${filename}」（移除 ${res.removedTransactions} 笔流水）`);
      await loadBills();
    } catch (err) {
      onError(err);
    } finally {
      setBusyBatchId(null);
    }
  };

  const handleClearAll = async () => {
    setBusyBatchId('__all__');
    try {
      const res = await clearAllLedgerBills(sessionToken);
      onSessionExpiresUpdate(res.expiresAt);
      setConfirmClearAll(false);
      onToast(`已清空全部 ${res.clearedTransactions} 笔加密账单`);
      await loadBills();
    } catch (err) {
      onError(err);
    } finally {
      setBusyBatchId(null);
    }
  };

  const allowAiRead = Boolean(overview?.allowAiRead);
  const hasBills = Boolean(overview && overview.totalTransactions > 0);

  const activePromptFilters = useMemo<VaultBillsPromptFilters>(
    () => ({
      month: monthFilter,
      provider: providerFilter,
      direction: directionFilter,
      category: categoryFilter,
      query: searchQuery
    }),
    [monthFilter, providerFilter, directionFilter, categoryFilter, searchQuery]
  );

  const localAgentPrompt = useMemo(() => {
    if (!allowAiRead || !overview || overview.totalTransactions === 0) return '';
    return buildVaultBillsLocalAgentPrompt(overview, activePromptFilters);
  }, [allowAiRead, overview, activePromptFilters]);

  const jarvisPrompt = useMemo(() => {
    if (!allowAiRead || !overview || overview.totalTransactions === 0) return '';
    return buildVaultBillsJarvisPrompt(overview, activePromptFilters);
  }, [allowAiRead, overview, activePromptFilters]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!allowAiRead) {
      setCopyPromptState('idle');
      setCopyFallbackOpen(false);
    }
  }, [allowAiRead]);

  useEffect(() => {
    if (!copyFallbackOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!promptActionRef.current?.contains(event.target as Node)) {
        setCopyFallbackOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setCopyFallbackOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [copyFallbackOpen]);

  const handleCopyBillsPrompt = async () => {
    if (!localAgentPrompt) return;
    const ok = await copyTextToClipboard(localAgentPrompt);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    if (ok) {
      setCopyPromptState('copied');
      setCopyFallbackOpen(false);
      onToast('已复制收支分析提示词，可直接粘贴到本地 Agent 提问', 3400);
      copyTimerRef.current = window.setTimeout(() => {
        setCopyPromptState('idle');
      }, 2200);
    } else {
      setCopyPromptState('failed');
      setCopyFallbackOpen(true);
    }
  };

  const handleAskJarvisBills = () => {
    if (!jarvisPrompt) return;
    setCopyFallbackOpen(false);
    triggerJarvis({
      prompt: jarvisPrompt,
      label: '记账本 · 收支分析',
      packId: 'core-ledger',
      packName: '记账本',
      promptId: 'ledger-bills-analysis',
      mode: 'prefill',
      source: 'builtin-workspace'
    });
  };

  const topCategories = overview?.topCategories ?? [];
  const topSixCategories = useMemo(() => topCategories.slice(0, 6), [topCategories]);
  const activeHoveredCategoryIdx = listHoveredCategoryIdx ?? chartHoveredCategoryIdx;

  useEffect(() => {
    setListHoveredCategoryIdx(null);
    setChartHoveredCategoryIdx(null);
  }, [topSixCategories.length, categoryChartMode]);

  const categoryChartSpec = useMemo<CZeroChartPresetSpec | null>(() => {
    if (topSixCategories.length === 0) return null;
    if (categoryChartMode === 'bar') {
      return {
        kind: 'trend',
        chartType: 'horizontal-bar',
        metricName: '分类支出',
        unit: '¥',
        categories: topSixCategories.map((c) => c.category),
        series: [
          {
            name: '支出金额',
            type: 'bar',
            data: topSixCategories.map((c) => Number(c.amount.toFixed(2)))
          }
        ],
        showLegend: false,
        showValueLabels: true,
        valueFormatter: (val: number) =>
          val.toLocaleString('zh-CN', {
            minimumFractionDigits: 0,
            maximumFractionDigits: 0
          })
      };
    }
    const items = topSixCategories.map((c) => ({
      name: c.category,
      value: Number(c.amount.toFixed(2)),
      note: `占总支出 ${c.ratio > 0 && c.ratio < 0.005 ? '<1' : Math.round(c.ratio * 100)}%`
    }));
    if (topCategories.length > 6) {
      const restCategories = topCategories.slice(6);
      const restAmount = restCategories.reduce((sum, c) => sum + c.amount, 0);
      const restRatio = restCategories.reduce((sum, c) => sum + c.ratio, 0);
      if (restAmount > 0) {
        items.push({
          name: '其他分类',
          value: Number(restAmount.toFixed(2)),
          note: `其余 ${restCategories.length} 个分类合计 · 占总支出 ${
            restRatio > 0 && restRatio < 0.005 ? '<1' : Math.round(restRatio * 100)
          }%`
        });
      }
    }
    return {
      kind: 'pie',
      donut: true,
      title: '支出分类占比',
      unit: '¥',
      centerLabel: '总支出',
      centerValue: formatMoney(overview?.totalExpense ?? 0),
      showLegend: true,
      items,
      valueFormatter: (val: number) =>
        val.toLocaleString('zh-CN', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2
        })
    };
  }, [topCategories, topSixCategories, categoryChartMode, overview?.totalExpense]);

  return (
    <div className="cz-vault-bills-panel">
      {/* AI Read Authorization Control Strip */}
      <section
        className={`cz-vault-ai-policy-card${allowAiRead ? ' is-allowed' : ''}`}
        aria-label="加密账单 AI 读取授权控制"
      >
        <div className="cz-vault-ai-policy-main">
          <div
            className={`cz-vault-ai-policy-icon${allowAiRead ? ' is-allowed' : ''}`}
            aria-hidden="true"
          >
            {allowAiRead ? <ShieldCheck size={17} /> : <ShieldOff size={17} />}
          </div>
          <div className="cz-vault-ai-policy-info">
            <div className="cz-vault-ai-policy-title">
              <strong>允许 AI 读取账单</strong>
              <span className={`cz-vault-ai-state-pill${allowAiRead ? ' is-allowed' : ''}`}>
                <span className="cz-vault-ai-state-dot" aria-hidden="true" />
                {allowAiRead ? '已授权' : '未开启'}
              </span>
            </div>
            <p className="cz-muted-text">
              {allowAiRead
                ? hasBills
                  ? '仅本次解锁会话有效，锁定后自动关闭。可复制提示词给本地 Agent，或直接问问贾维斯。'
                  : '仅本次解锁会话有效，锁定后自动关闭。导入账单后可复制提示词或问问贾维斯。'
                : '默认关闭，开启后仅在本次解锁期间允许 AI 只读分析你的支出与收益。'}
            </p>
          </div>
        </div>

        <div className="cz-vault-ai-policy-controls">
          {allowAiRead && (
            <div
              ref={promptActionRef}
              className="cz-ai-actions cz-vault-ai-quick-actions"
              role="group"
              aria-label="账单 AI 收支分析快捷操作"
            >
              <button
                type="button"
                className={`cz-ai-btn is-copy${copyPromptState === 'copied' ? ' is-copied' : ''}`}
                disabled={!hasBills}
                title={
                  hasBills
                    ? '复制含当前已授权账单汇总与流水的提示词，粘贴到本地 Agent 询问支出与收益'
                    : '请先导入微信或支付宝账单后再复制提示词'
                }
                onClick={() => void handleCopyBillsPrompt()}
              >
                {copyPromptState === 'copied' ? (
                  <>
                    <Check size={13.5} strokeWidth={2.4} aria-hidden="true" />
                    <span>已复制</span>
                  </>
                ) : (
                  <>
                    <Copy size={13.5} strokeWidth={2} aria-hidden="true" />
                    <span>复制提示词</span>
                  </>
                )}
              </button>

              <button
                type="button"
                className="cz-ai-btn is-jarvis"
                disabled={!hasBills}
                title={
                  hasBills
                    ? '打开贾维斯对话舱，直接基于已授权加密账单分析支出与收益'
                    : '请先导入微信或支付宝账单后再向贾维斯提问'
                }
                onClick={handleAskJarvisBills}
              >
                <Sparkles size={13.5} strokeWidth={2.1} aria-hidden="true" />
                <span>问问贾维斯</span>
              </button>

              {copyFallbackOpen && localAgentPrompt && (
                <div
                  className="cz-ai-copy-fallback"
                  role="region"
                  aria-label="手动复制账单分析提示词"
                >
                  <div className="cz-ai-copy-fallback-head">
                    <span>自动复制受限，请选中下方提示词手动复制</span>
                    <button
                      type="button"
                      className="cz-ai-copy-fallback-close"
                      aria-label="关闭手动复制提示词"
                      onClick={() => setCopyFallbackOpen(false)}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </div>
                  <pre className="cz-ai-copy-fallback-pre" tabIndex={0}>
                    {localAgentPrompt}
                  </pre>
                </div>
              )}
            </div>
          )}

          {allowAiRead && <span className="cz-vault-ai-divider" aria-hidden="true" />}

          <label
            className={`cz-vault-ai-switch${allowAiRead ? ' is-checked' : ''}`}
            title={allowAiRead ? '点击关闭 AI 读取账单授权' : '点击开启 AI 读取账单授权'}
          >
            <input
              type="checkbox"
              role="switch"
              aria-label="允许 AI 读取已解锁账单"
              checked={allowAiRead}
              disabled={togglingAi || !overview}
              onChange={() => void handleToggleAiRead()}
            />
            <span className="cz-vault-ai-switch-track" aria-hidden="true" />
          </label>
        </div>
      </section>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".xlsx,.csv"
        className="cz-sr-only"
        aria-label="选择微信或支付宝账单文件"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length > 0) {
            void handleImportFiles(files);
          }
        }}
      />

      {loading && !overview ? (
        <section className="cz-vault-empty-card">
          <p className="cz-muted-text">正在加载账单…</p>
        </section>
      ) : !overview || overview.totalTransactions === 0 ? (
        <section
          className={`cz-vault-empty-card${dragging ? ' is-dragging' : ''}`}
          aria-label="导入微信或支付宝加密账单"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (e.dataTransfer.files?.length) {
              void handleImportFiles(e.dataTransfer.files);
            }
          }}
        >
          <FileSpreadsheet size={28} aria-hidden="true" />
          <h3>还没有账单</h3>
          <p className="cz-muted-text">支持拖拽或选择微信支付 / 支付宝账单（.xlsx / .csv）</p>
          <div className="cz-vault-empty-actions">
            <button
              type="button"
              className="cz-btn is-primary cz-vault-add-btn-lg"
              disabled={importing}
              onClick={() => fileInputRef.current?.click()}
            >
              <FolderUp size={18} aria-hidden="true" />
              <span>{importing ? '正在导入…' : '导入微信 / 支付宝账单'}</span>
            </button>
          </div>
        </section>
      ) : (
        <>
          {/* Upload / Dropzone Strip */}
          <section
            className={`cz-vault-bills-dropzone${dragging ? ' is-dragging' : ''}`}
            aria-label="导入微信或支付宝加密账单"
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (e.dataTransfer.files?.length) {
                void handleImportFiles(e.dataTransfer.files);
              }
            }}
          >
            <div className="cz-vault-bills-drop-copy">
              <div className="cz-vault-bills-drop-icon" aria-hidden="true">
                <FileSpreadsheet size={17} />
              </div>
              <div>
                <strong>导入微信 / 支付宝账单</strong>
                <p className="cz-muted-text">支持 .xlsx / .csv，本地加密保存并自动去重。</p>
              </div>
            </div>

            <button
              type="button"
              className="cz-btn is-primary"
              disabled={importing}
              onClick={() => fileInputRef.current?.click()}
            >
              <FolderUp size={15} aria-hidden="true" />
              {importing ? '正在导入…' : '导入账单'}
            </button>
          </section>
          {/* Summary KPI Strip */}
          <section className="cz-vault-bills-kpis" aria-label="筛选范围内收支统计">
            <div className="cz-vault-bill-kpi">
              <span className="cz-muted-text">累计支出</span>
              <strong className="cz-mono-num is-expense">{formatMoney(overview.totalExpense)}</strong>
            </div>
            <div className="cz-vault-bill-kpi">
              <span className="cz-muted-text">累计收入</span>
              <strong className="cz-mono-num is-income">{formatMoney(overview.totalIncome)}</strong>
            </div>
            <div className="cz-vault-bill-kpi">
              <span className="cz-muted-text">净结余</span>
              <strong className="cz-mono-num">
                {overview.net >= 0 ? `+${formatMoney(overview.net)}` : `-${formatMoney(Math.abs(overview.net))}`}
              </strong>
            </div>
            <div className="cz-vault-bill-kpi">
              <span className="cz-muted-text">当前流水 / 总笔数</span>
              <strong className="cz-mono-num">
                {overview.filteredTotal} / {overview.totalTransactions} 笔
              </strong>
            </div>
          </section>

          {/* Top Categories & Top Merchants */}
          {(overview.topCategories.length > 0 || overview.topMerchants.length > 0) && (
            <section className="cz-vault-bills-insights">
              <div className="cz-vault-bills-insight-box">
                <div className="cz-vault-bills-insight-head">
                  <h4>支出分类排行</h4>
                  {overview.topCategories.length > 0 && (
                    <div className="cz-vault-chart-switch" role="tablist" aria-label="支出分类图表模式">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={categoryChartMode === 'donut'}
                        className={`cz-vault-chart-tab${categoryChartMode === 'donut' ? ' is-active' : ''}`}
                        onClick={() => setCategoryChartMode('donut')}
                      >
                        环形占比
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={categoryChartMode === 'bar'}
                        className={`cz-vault-chart-tab${categoryChartMode === 'bar' ? ' is-active' : ''}`}
                        onClick={() => setCategoryChartMode('bar')}
                      >
                        柱状对比
                      </button>
                    </div>
                  )}
                </div>
                {overview.topCategories.length === 0 ? (
                  <p className="cz-muted-text">当前筛选范围内无支出记录</p>
                ) : (
                  <>
                    {categoryChartSpec && (
                      <div className="cz-vault-bills-chart-stage">
                        <CZeroChart
                          spec={categoryChartSpec}
                          height={196}
                          accentToken="coral"
                          ariaLabel="支出分类占比图表"
                          highlightedIndex={listHoveredCategoryIdx}
                          onDataPointHover={(idx) =>
                            setChartHoveredCategoryIdx(
                              idx !== null && idx < topSixCategories.length ? idx : null
                            )
                          }
                          onDataPointClick={(evt) => {
                            const clicked = topSixCategories[evt.dataIndex]?.category;
                            if (!clicked) return;
                            setCategoryFilter((prev) => (prev === clicked ? 'all' : clicked));
                          }}
                        />
                      </div>
                    )}
                    <ul className="cz-vault-bills-rank-list is-interactive">
                      {topSixCategories.map((c, idx) => {
                        const token =
                          CATEGORY_ACCENT_TOKENS[idx % CATEGORY_ACCENT_TOKENS.length];
                        const colorVar = `var(--cz-pack-${token}, var(--cz-accent-primary))`;
                        const isFiltered = categoryFilter === c.category;
                        const isHovered = activeHoveredCategoryIdx === idx;
                        const pctText =
                          c.ratio > 0 && c.ratio < 0.005
                            ? '<1%'
                            : `${Math.round(c.ratio * 100)}%`;
                        return (
                          <li key={c.category}>
                            <button
                              type="button"
                              className={`cz-vault-bills-rank-item${isFiltered ? ' is-active' : ''}${isHovered ? ' is-hovered' : ''}`}
                              aria-pressed={isFiltered}
                              title={
                                isFiltered
                                  ? `当前已按「${c.category}」筛选，点击恢复全部分类`
                                  : `点击按「${c.category}」筛选流水`
                              }
                              onMouseEnter={() => setListHoveredCategoryIdx(idx)}
                              onMouseLeave={() =>
                                setListHoveredCategoryIdx((prev) => (prev === idx ? null : prev))
                              }
                              onFocus={() => setListHoveredCategoryIdx(idx)}
                              onBlur={() =>
                                setListHoveredCategoryIdx((prev) => (prev === idx ? null : prev))
                              }
                              onClick={() =>
                                setCategoryFilter((prev) =>
                                  prev === c.category ? 'all' : c.category
                                )
                              }
                            >
                              <div className="cz-vault-bills-rank-row">
                                <span className="cz-vault-bills-rank-label">
                                  <span
                                    className="cz-vault-bills-rank-dot"
                                    style={{ backgroundColor: colorVar }}
                                    aria-hidden="true"
                                  />
                                  <span>{c.category}</span>
                                </span>
                                <span className="cz-mono-num">
                                  {formatMoney(c.amount)} ({pctText})
                                </span>
                              </div>
                              <div className="cz-vault-bills-rank-bar">
                                <span
                                  style={{
                                    width: `${Math.max(4, Math.round(c.ratio * 100))}%`,
                                    backgroundColor: colorVar
                                  }}
                                />
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>

              <div className="cz-vault-bills-insight-box">
                <h4>高频 / 高额商户 Top 6</h4>
                {overview.topMerchants.length === 0 ? (
                  <p className="cz-muted-text">当前筛选范围内无支出商户</p>
                ) : (
                  <ul className="cz-vault-bills-rank-list">
                    {overview.topMerchants.slice(0, 6).map((m) => (
                      <li key={m.merchant} className="cz-vault-bills-merchant-row">
                        <span className="cz-vault-bills-merchant-name">{m.merchant}</span>
                        <span className="cz-mono-num">
                          {formatMoney(m.amount)} · {m.count} 笔
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}

          {/* Filters */}
          <section className="cz-vault-filter-bar" aria-label="筛选加密账单流水">
            <div className="cz-vault-bills-filter-controls">
              <div className="cz-vault-search-wrap">
                <Search size={15} className="cz-vault-search-icon" aria-hidden="true" />
                <input
                  type="search"
                  className="cz-input cz-vault-search-input"
                  aria-label="搜索账单商户或商品"
                  placeholder="搜索商户、商品、分类或备注…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>

              <select
                className="cz-input cz-vault-bill-select"
                aria-label="按月份筛选"
                value={monthFilter}
                onChange={(e) => setMonthFilter(e.target.value)}
              >
                <option value="all">全部月份 ({overview.months.length})</option>
                {overview.months.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>

              <select
                className="cz-input cz-vault-bill-select"
                aria-label="按渠道筛选"
                value={providerFilter}
                onChange={(e) => setProviderFilter(e.target.value as LedgerBillProvider | 'all')}
              >
                <option value="all">全部渠道</option>
                <option value="wechat-pay">微信支付</option>
                <option value="alipay">支付宝</option>
                <option value="generic">其他账单</option>
              </select>

              <select
                className="cz-input cz-vault-bill-select"
                aria-label="按收支筛选"
                value={directionFilter}
                onChange={(e) => setDirectionFilter(e.target.value as LedgerBillDirection | 'all')}
              >
                <option value="all">全部收支</option>
                <option value="expense">仅看支出</option>
                <option value="income">仅看收入</option>
                <option value="neutral">中性交易</option>
              </select>

              <select
                className="cz-input cz-vault-bill-select"
                aria-label="按分类筛选"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
              >
                <option value="all">全部分类</option>
                {overview.categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          </section>

          {/* Transactions Table */}
          <section className="cz-vault-bills-table-wrap" aria-label="加密账单流水明细">
            {overview.transactions.length === 0 ? (
              <p className="cz-muted-text cz-vault-bills-table-empty">当前筛选条件下没有匹配流水。</p>
            ) : (
              <table className="cz-vault-bills-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>渠道</th>
                    <th>交易对方 / 商品</th>
                    <th>分类</th>
                    <th className="is-right">金额</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.transactions.map((tx) => (
                    <tr key={tx.id}>
                      <td className="cz-mono-num cz-vault-bill-time">
                        {tx.occurredAt.slice(0, 16).replace('T', ' ')}
                      </td>
                      <td>
                        <span className="cz-badge">{providerBadgeLabel(tx.provider)}</span>
                      </td>
                      <td>
                        <div className="cz-vault-bill-merchant">{tx.merchant}</div>
                        {tx.item && tx.item !== tx.merchant && (
                          <div className="cz-muted-text cz-vault-bill-item">{tx.item}</div>
                        )}
                      </td>
                      <td>{tx.category}</td>
                      <td
                        className={`cz-mono-num is-right ${
                          tx.direction === 'expense'
                            ? 'is-expense'
                            : tx.direction === 'income'
                              ? 'is-income'
                              : ''
                        }`}
                      >
                        {tx.direction === 'expense' ? '-' : tx.direction === 'income' ? '+' : ''}
                        {formatMoney(tx.amount)}
                        <span className="cz-vault-bill-dir-tag">{directionLabel(tx.direction)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {overview.filteredTotal > overview.transactions.length && (
              <p className="cz-muted-text cz-vault-bills-table-foot">
                已显示最新 {overview.transactions.length} 笔，共 {overview.filteredTotal} 笔匹配流水（可通过月份或关键词进一步筛选）。
              </p>
            )}
          </section>

          {/* Import Batches Management */}
          {overview.imports.length > 0 && (
            <section className="cz-vault-bills-batches" aria-label="已导入的账单批次">
              <div className="cz-vault-bills-batches-head">
                <h4>导入记录（{overview.imports.length} 个文件）</h4>
                {confirmClearAll ? (
                  <div className="cz-inline-confirm">
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact cz-btn-danger-solid"
                      disabled={busyBatchId !== null}
                      onClick={() => void handleClearAll()}
                    >
                      确认清空全部账单
                    </button>
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      onClick={() => setConfirmClearAll(false)}
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact cz-btn-danger-outline"
                    onClick={() => setConfirmClearAll(true)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    清空全部账单
                  </button>
                )}
              </div>

              <div className="cz-vault-bills-batch-list">
                {overview.imports.map((batch) => (
                  <div key={batch.id} className="cz-vault-bills-batch-row">
                    <div>
                      <strong>{batch.filename}</strong>
                      <div className="cz-muted-text cz-mono-num">
                        {providerBadgeLabel(batch.provider)} · 新增 {batch.addedCount} 笔
                        {batch.skippedDuplicateCount > 0
                          ? `（去重 ${batch.skippedDuplicateCount} 笔）`
                          : ''}
                        {batch.months.length > 0 ? ` · ${batch.months.join(', ')}` : ''} · 支出{' '}
                        {formatMoney(batch.totalExpense)}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      disabled={busyBatchId !== null}
                      onClick={() => void handleDeleteBatch(batch.id, batch.filename)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      移除批次
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
});
VaultBillsPanel.displayName = 'VaultBillsPanel';
