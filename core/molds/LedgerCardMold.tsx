import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Eye,
  EyeOff,
  FileSpreadsheet,
  KeyRound,
  Lock,
  LockKeyhole,
  ShieldAlert,
  ShieldCheck
} from 'lucide-react';
import type { CardSize } from '../schema/layout.js';
import {
  fetchLedgerOverview,
  type LedgerOverviewResponse
} from '../web/src/hooks/useLedgerApi.js';
import {
  VaultApiError,
  fetchVaultStatus,
  lockVault,
  unlockVault,
  type VaultStatusResponse
} from '../web/src/hooks/useVaultApi.js';
import {
  buildMoldSurfaceAttributes,
  handleEditorKeyDown,
  stopCardEvent,
  type MoldActionContext,
  type MoldAestheticContext
} from './types.js';
import '../web/src/styles/ledger-card.css';

export interface LedgerCardMoldProps {
  packId?: string;
  cardId?: string;
  compact?: boolean;
  cardSize?: CardSize;
  aestheticContext?: MoldAestheticContext;
  actionContext?: MoldActionContext;
}

const CATEGORY_COLORS = [
  'var(--cz-pack-teal, #0f766e)',
  'var(--cz-pack-coral, #e05d44)',
  'var(--cz-pack-amber, #d97706)',
  'var(--cz-pack-indigo, #4f46e5)',
  'var(--cz-pack-sage, #4d7c59)'
] as const;

function formatYuan(amount: number): string {
  return `¥${amount.toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function formatCompactYuan(amount: number): string {
  if (Math.abs(amount) >= 100_000) {
    return `¥${(amount / 10_000).toFixed(2)}万`;
  }
  return formatYuan(amount);
}

export const LedgerCardMold: React.FC<LedgerCardMoldProps> = ({
  packId = 'core-ledger',
  compact = false,
  cardSize = '1x1',
  aestheticContext,
  actionContext
}) => {
  const surfaceAttrs = buildMoldSurfaceAttributes(aestheticContext, packId);
  const sessionToken = actionContext?.vaultSessionToken ?? null;
  const vaultTick = actionContext?.vaultTick ?? 0;

  const [status, setStatus] = useState<VaultStatusResponse | null>(null);
  const [overview, setOverview] = useState<LedgerOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [blockedMsg, setBlockedMsg] = useState<string | null>(null);

  // Inline quick-unlock form state (strictly ephemeral RAM state)
  const [unlockOpen, setUnlockOpen] = useState(false);
  const [unlockPwd, setUnlockPwd] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [locking, setLocking] = useState(false);

  const loadSeqRef = useRef(0);
  const onTokenChangeRef = useRef(actionContext?.onVaultSessionTokenChange);
  const onBillsPolicySyncRef = useRef(actionContext?.onBillsPolicySync);
  onTokenChangeRef.current = actionContext?.onVaultSessionTokenChange;
  onBillsPolicySyncRef.current = actionContext?.onBillsPolicySync;

  const loadCardState = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setBlockedMsg(null);
    try {
      const nextStatus = await fetchVaultStatus(sessionToken);
      if (seq !== loadSeqRef.current) return;
      setStatus(nextStatus);

      if (nextStatus.unlocked && sessionToken) {
        const nextOverview = await fetchLedgerOverview(sessionToken, { limit: 20 });
        if (seq !== loadSeqRef.current) return;
        setOverview(nextOverview);
        setUnlockOpen(false);
        setUnlockPwd('');
        setUnlockError(null);
        onBillsPolicySyncRef.current?.({
          billsCount: nextOverview.totalTransactions,
          allowAiRead: nextOverview.allowAiRead
        });
      } else {
        setOverview(null);
        if (sessionToken && !nextStatus.unlocked) {
          onTokenChangeRef.current?.(null);
        }
      }
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setOverview(null);
      if (err instanceof VaultApiError) {
        if (
          err.code === 'VAULT_LAN_DISABLED' ||
          err.code === 'LOOPBACK_ONLY' ||
          err.code === 'LAN_ONLY' ||
          err.code === 'CROSS_SITE_FORBIDDEN'
        ) {
          setBlockedMsg(err.message);
          return;
        }
        if (err.code === 'VAULT_LOCKED' || err.code === 'INVALID_SESSION') {
          onTokenChangeRef.current?.(null);
          setStatus((prev) => (prev ? { ...prev, unlocked: false } : prev));
        }
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [sessionToken]);

  useEffect(() => {
    void loadCardState();
  }, [loadCardState, vaultTick]);

  // Clear unlocked financial overview immediately whenever shared session token is cleared
  useEffect(() => {
    if (!sessionToken) {
      setOverview(null);
    }
  }, [sessionToken]);

  const handleQuickUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    stopCardEvent(e);
    if (!unlockPwd || unlockBusy) return;
    setUnlockBusy(true);
    setUnlockError(null);
    try {
      const res = await unlockVault(unlockPwd);
      setUnlockPwd('');
      setShowPwd(false);
      setUnlockOpen(false);
      onTokenChangeRef.current?.(res.sessionToken);
      const nextOverview = await fetchLedgerOverview(res.sessionToken, { limit: 20 });
      setStatus((prev) =>
        prev
          ? { ...prev, initialized: true, unlocked: true, expiresAt: res.expiresAt }
          : {
              ok: true,
              initialized: true,
              unlocked: true,
              autoLockMinutes: res.autoLockMinutes,
              expiresAt: res.expiresAt,
              remainingSeconds: res.autoLockMinutes * 60,
              loopbackOnly: false,
              allowLanAccess: true,
              aiIsolated: true
            }
      );
      setOverview(nextOverview);
      onBillsPolicySyncRef.current?.({
        billsCount: nextOverview.totalTransactions,
        allowAiRead: nextOverview.allowAiRead
      });
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : '解锁失败，请检查主密码');
    } finally {
      setUnlockBusy(false);
    }
  };

  const handleQuickLock = async (e: React.MouseEvent) => {
    stopCardEvent(e);
    if (locking) return;
    setLocking(true);
    try {
      await lockVault(sessionToken);
    } catch {
      // Always wipe client state even if already expired
    } finally {
      setOverview(null);
      onTokenChangeRef.current?.(null);
      onBillsPolicySyncRef.current?.({ billsCount: 0, allowAiRead: false });
      setStatus((prev) => (prev ? { ...prev, unlocked: false, lockedReason: 'manual' } : prev));
      setLocking(false);
    }
  };

  const latestSummary = useMemo(() => {
    if (!overview) return null;
    const latestMonth = overview.monthlySummaries[0] ?? null;
    if (latestMonth) {
      const catEntries = Object.entries(latestMonth.byCategory)
        .sort(([, a], [, b]) => b - a)
        .map(([category, amount]) => ({
          category,
          amount,
          ratio: latestMonth.totalExpense > 0 ? amount / latestMonth.totalExpense : 0
        }));
      return {
        scopeLabel: latestMonth.month,
        expense: latestMonth.totalExpense,
        income: latestMonth.totalIncome,
        net: latestMonth.net,
        scopeCount: latestMonth.transactionCount,
        categories: catEntries
      };
    }
    return {
      scopeLabel: '全部汇总',
      expense: overview.totalExpense,
      income: overview.totalIncome,
      net: overview.net,
      scopeCount: overview.totalTransactions,
      categories: overview.topCategories
    };
  }, [overview]);

  const isUnlocked = Boolean(status?.unlocked && sessionToken);
  const categoryLimit = !compact ? 5 : cardSize === '2x2' ? 4 : cardSize === '2x1' ? 3 : 2;
  const isWide = !compact || cardSize === '2x1' || cardSize === '2x2';

  if (blockedMsg) {
    return (
      <div
        className={`cz-mold cz-ledger-card${compact ? ' is-compact' : ''}`}
        data-mold="ledger-card"
        data-state="blocked"
        {...surfaceAttrs}
      >
        <div className="cz-ledger-card-empty is-blocked">
          <span className="cz-ledger-card-icon is-danger" aria-hidden="true">
            <ShieldAlert size={18} />
          </span>
          <p className="cz-ledger-card-empty-title">局域网访问已关闭</p>
          <p className="cz-ledger-card-empty-hint">{blockedMsg}</p>
        </div>
      </div>
    );
  }

  if (loading && !status) {
    return (
      <div
        className={`cz-mold cz-ledger-card${compact ? ' is-compact' : ''}`}
        data-mold="ledger-card"
        data-state="loading"
        {...surfaceAttrs}
      >
        <div className="cz-ledger-card-empty">
          <span className="cz-ledger-card-icon" aria-hidden="true">
            <LockKeyhole size={18} />
          </span>
          <p className="cz-ledger-card-empty-hint">正在检测加密记账本状态…</p>
        </div>
      </div>
    );
  }

  if (status && !status.initialized) {
    return (
      <div
        className={`cz-mold cz-ledger-card${compact ? ' is-compact' : ''}`}
        data-mold="ledger-card"
        data-state="uninitialized"
        {...surfaceAttrs}
      >
        <div className="cz-ledger-card-head">
          <span className="cz-ledger-card-pill">
            <LockKeyhole size={11} aria-hidden="true" />
            <span>本地加密</span>
          </span>
          <span className="cz-ledger-card-sub">与密钥库共用密码</span>
        </div>

        <div className="cz-ledger-card-empty">
          <p className="cz-ledger-card-empty-title">设置主密码开始记账</p>
          <p className="cz-ledger-card-empty-hint">
            支持导入微信 / 支付宝账单，AES-256-GCM 本地加密保存。
          </p>
        </div>

        <div className="cz-ledger-card-footer">
          <span>首次使用需设置统一主密码</span>
          <span className="cz-ledger-card-cta-hint">点击前往设置</span>
        </div>
      </div>
    );
  }

  if (!isUnlocked) {
    return (
      <div
        className={`cz-mold cz-ledger-card${compact ? ' is-compact' : ''}`}
        data-mold="ledger-card"
        data-state="locked"
        {...surfaceAttrs}
      >
        <div className="cz-ledger-card-head">
          <span className="cz-ledger-card-pill">
            <Lock size={11} aria-hidden="true" />
            <span>已锁定</span>
          </span>
          <span className="cz-ledger-card-sub">
            {status?.hasBillsFile ? '已存本地加密账单' : '与密钥库共用主密码'}
          </span>
        </div>

        {unlockOpen ? (
          <form
            className="cz-ledger-card-unlock-form"
            data-mold-interactive="true"
            onClick={stopCardEvent}
            onPointerDown={stopCardEvent}
            onSubmit={(e) => void handleQuickUnlock(e)}
          >
            <div className="cz-ledger-card-pwd-wrap">
              <input
                type={showPwd ? 'text' : 'password'}
                className="cz-input cz-mono-num cz-ledger-card-pwd-input"
                aria-label="输入主密码解锁记账本"
                autoComplete="current-password"
                spellCheck={false}
                autoFocus
                placeholder="输入统一主密码"
                value={unlockPwd}
                disabled={unlockBusy}
                onChange={(e) => {
                  setUnlockPwd(e.target.value);
                  if (unlockError) setUnlockError(null);
                }}
                onKeyDown={(e) =>
                  handleEditorKeyDown(e, () => {
                    setUnlockOpen(false);
                    setUnlockPwd('');
                    setUnlockError(null);
                  })
                }
              />
              <button
                type="button"
                className="cz-ledger-card-eye"
                aria-label={showPwd ? '隐藏主密码' : '显示主密码'}
                onClick={() => setShowPwd((v) => !v)}
              >
                {showPwd ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>

            {unlockError && (
              <p className="cz-ledger-card-error" role="alert">
                {unlockError}
              </p>
            )}

            <div className="cz-ledger-card-unlock-actions">
              <button
                type="submit"
                className="cz-btn cz-btn-compact is-primary"
                disabled={unlockBusy || !unlockPwd}
              >
                {unlockBusy ? '解锁中…' : '解锁查看'}
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={unlockBusy}
                onClick={() => {
                  setUnlockOpen(false);
                  setUnlockPwd('');
                  setUnlockError(null);
                }}
              >
                取消
              </button>
            </div>
          </form>
        ) : (
          <div className="cz-ledger-card-locked-body">
            <div className="cz-ledger-card-masked-kpis" aria-hidden="true">
              <div className="cz-ledger-card-kpi">
                <span>近期支出</span>
                <strong className="cz-mono-num">¥ •••••</strong>
              </div>
              <div className="cz-ledger-card-kpi">
                <span>近期结余</span>
                <strong className="cz-mono-num">¥ •••••</strong>
              </div>
            </div>

            <div className="cz-ledger-card-locked-actions">
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary cz-ledger-card-unlock-trigger"
                data-mold-interactive="true"
                onClick={(e) => {
                  stopCardEvent(e);
                  setUnlockOpen(true);
                  setUnlockError(null);
                }}
              >
                <KeyRound size={13} aria-hidden="true" />
                <span>输入主密码解锁</span>
              </button>
            </div>
          </div>
        )}

        <div className="cz-ledger-card-footer">
          <span>本地加密 · 解锁同步密钥库</span>
          <span className="cz-ledger-card-cta-hint">进入记账本</span>
        </div>
      </div>
    );
  }

  // Unlocked state
  if (!overview || overview.totalTransactions === 0 || !latestSummary) {
    return (
      <div
        className={`cz-mold cz-ledger-card${compact ? ' is-compact' : ''}`}
        data-mold="ledger-card"
        data-state="unlocked-empty"
        {...surfaceAttrs}
      >
        <div className="cz-ledger-card-head">
          <span className="cz-ledger-card-pill is-unlocked">
            <span className="cz-ledger-live-dot" aria-hidden="true" />
            <span>已解锁</span>
          </span>
          <button
            type="button"
            className="cz-ledger-card-lock-btn"
            data-mold-interactive="true"
            aria-label="锁定加密记账本"
            title="立即锁定（同步锁定密钥库）"
            disabled={locking}
            onClick={(e) => void handleQuickLock(e)}
          >
            <Lock size={12} aria-hidden="true" />
            <span>锁定</span>
          </button>
        </div>

        <div className="cz-ledger-card-empty">
          <span className="cz-ledger-card-icon" aria-hidden="true">
            <FileSpreadsheet size={18} />
          </span>
          <p className="cz-ledger-card-empty-title">还没有账单记录</p>
          <p className="cz-ledger-card-empty-hint">
            点击进入记账本，导入微信支付或支付宝账单（.xlsx / .csv）。
          </p>
        </div>

        <div className="cz-ledger-card-footer">
          <span>已就绪 · 本地加密存储</span>
          <span className="cz-ledger-card-cta-hint">前往导入</span>
        </div>
      </div>
    );
  }

  const visibleCategories = latestSummary.categories.slice(0, categoryLimit);

  return (
    <div
      className={`cz-mold cz-ledger-card${compact ? ' is-compact' : ''}${isWide ? ' is-wide' : ''}`}
      data-mold="ledger-card"
      data-state="unlocked"
      {...surfaceAttrs}
    >
      <div className="cz-ledger-card-head">
        <div className="cz-ledger-card-head-left">
          <span className="cz-ledger-card-pill is-unlocked">
            <span className="cz-ledger-live-dot" aria-hidden="true" />
            <span className="cz-mono-num">{latestSummary.scopeLabel}</span>
          </span>
          {overview.allowAiRead && (
            <span className="cz-ledger-card-ai-pill" title="已开启临时 AI 读取授权">
              <ShieldCheck size={11} aria-hidden="true" />
              <span>AI</span>
            </span>
          )}
        </div>
        <button
          type="button"
          className="cz-ledger-card-lock-btn"
          data-mold-interactive="true"
          aria-label="锁定加密记账本"
          title="立即锁定（同步锁定密钥库）"
          disabled={locking}
          onClick={(e) => void handleQuickLock(e)}
        >
          <Lock size={12} aria-hidden="true" />
          <span>锁定</span>
        </button>
      </div>

      <div className={`cz-ledger-card-kpis${isWide ? ' is-three-col' : ''}`}>
        <div className="cz-ledger-card-kpi">
          <span>支出</span>
          <strong className="cz-mono-num is-expense">
            {formatCompactYuan(latestSummary.expense)}
          </strong>
        </div>
        <div className="cz-ledger-card-kpi">
          <span>收入</span>
          <strong className="cz-mono-num is-income">
            {formatCompactYuan(latestSummary.income)}
          </strong>
        </div>
        {isWide && (
          <div className="cz-ledger-card-kpi">
            <span>净结余</span>
            <strong className="cz-mono-num">
              {latestSummary.net >= 0
                ? `+${formatCompactYuan(latestSummary.net)}`
                : `-${formatCompactYuan(Math.abs(latestSummary.net))}`}
            </strong>
          </div>
        )}
      </div>

      {visibleCategories.length > 0 && (
        <ul className="cz-ledger-card-cats" aria-label="近期主要支出分类">
          {visibleCategories.map((cat, idx) => {
            const pct =
              cat.ratio > 0 && cat.ratio < 0.01 ? '<1%' : `${Math.round(cat.ratio * 100)}%`;
            const color = CATEGORY_COLORS[idx % CATEGORY_COLORS.length];
            return (
              <li key={cat.category} className="cz-ledger-card-cat-row">
                <div className="cz-ledger-card-cat-top">
                  <span className="cz-ledger-card-cat-name">
                    <span
                      className="cz-ledger-card-cat-dot"
                      style={{ backgroundColor: color }}
                      aria-hidden="true"
                    />
                    <span>{cat.category}</span>
                  </span>
                  <span className="cz-mono-num cz-ledger-card-cat-val">
                    {formatCompactYuan(cat.amount)}
                    {isWide && <small> · {pct}</small>}
                  </span>
                </div>
                <div className="cz-ledger-card-cat-bar">
                  <span
                    style={{
                      width: `${Math.max(5, Math.round(cat.ratio * 100))}%`,
                      backgroundColor: color
                    }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <div className="cz-ledger-card-footer">
        <span className="cz-mono-num">共 {overview.totalTransactions} 笔流水</span>
        <span className="cz-ledger-card-cta-hint">进入记账本</span>
      </div>
    </div>
  );
};
