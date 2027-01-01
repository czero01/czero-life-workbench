import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import {
  MasterPasswordChangeModal,
  MasterPasswordGate,
  MasterPasswordHeaderActions,
  formatCountdown,
  useMasterPasswordSession
} from '../encrypted-auth/index.js';
import { subscribePluginQuickAction } from '../../utils/pluginQuickAction.js';
import { VaultBillsPanel, type VaultBillsPanelHandle } from '../VaultBillsPanel.js';

export interface LedgerCabinProps {
  /** Shared in-memory-only master-password session token owned by App React state. */
  sessionToken: string | null;
  vaultTick?: number;
  variant?: 'cabin' | 'drawer';
  onSessionTokenChange: (token: string | null) => void;
  onBillsPolicySync?: (summary: { billsCount: number; allowAiRead: boolean }) => void;
}

export const LedgerCabin: React.FC<LedgerCabinProps> = ({
  sessionToken,
  vaultTick = 0,
  variant = 'cabin',
  onSessionTokenChange,
  onBillsPolicySync
}) => {
  const [changePwdOpen, setChangePwdOpen] = useState(false);
  const billsPanelRef = useRef<VaultBillsPanelHandle | null>(null);
  const pendingImportRef = useRef(false);
  const [billsSummary, setBillsSummary] = useState<{
    billsCount: number;
    allowAiRead: boolean;
  }>({ billsCount: 0, allowAiRead: false });

  const lastSyncedBillsRef = useRef<{ billsCount: number; allowAiRead: boolean } | null>(null);

  const syncBillsSummary = useCallback(
    (summary: { billsCount: number; allowAiRead: boolean }) => {
      setBillsSummary((prev) =>
        prev.billsCount === summary.billsCount && prev.allowAiRead === summary.allowAiRead
          ? prev
          : summary
      );
      const prevSynced = lastSyncedBillsRef.current;
      if (
        !prevSynced ||
        prevSynced.billsCount !== summary.billsCount ||
        prevSynced.allowAiRead !== summary.allowAiRead
      ) {
        lastSyncedBillsRef.current = summary;
        onBillsPolicySync?.(summary);
      }
    },
    [onBillsPolicySync]
  );

  const handleStatusLoaded = useCallback(
    (nextStatus: { billsCount?: number; billsAllowAiRead?: boolean }) => {
      syncBillsSummary({
        billsCount: nextStatus.billsCount ?? 0,
        allowAiRead: Boolean(nextStatus.billsAllowAiRead)
      });
    },
    [syncBillsSummary]
  );

  const handleLockedCleanup = useCallback(() => {
    setChangePwdOpen(false);
    syncBillsSummary({ billsCount: 0, allowAiRead: false });
  }, [syncBillsSummary]);

  const session = useMasterPasswordSession({
    sessionToken,
    vaultTick,
    onSessionTokenChange,
    onStatusLoaded: handleStatusLoaded,
    onLockedCleanup: handleLockedCleanup
  });

  const handleInitialized = useCallback(
    (res: Parameters<typeof session.applyUnlockSuccess>[0]) => {
      session.applyUnlockSuccess(res);
      session.showToast('统一主密码已设置，记账本与密钥库已同步解锁');
    },
    [session]
  );

  const handleUnlocked = useCallback(
    (res: Parameters<typeof session.applyUnlockSuccess>[0]) => {
      session.applyUnlockSuccess(res);
      session.showToast('记账本已解锁（与密钥库共用本次解锁会话）');
    },
    [session]
  );

  const handlePasswordChanged = useCallback(
    (res: Parameters<typeof session.applyUnlockSuccess>[0]) => {
      session.applyUnlockSuccess(res);
    },
    [session]
  );

  const pendingLedgerActionRef = useRef<string | null>(null);
  const ledgerQuickActionRef = useRef<(actionId: string) => void>(() => undefined);
  ledgerQuickActionRef.current = (actionId: string) => {
    if (session.loading) {
      pendingLedgerActionRef.current = actionId;
      return;
    }
    if (!session.isUnlocked || !sessionToken) {
      session.showToast('请先输入主密码解锁记账本');
      return;
    }
    if (actionId === 'ledger:change-password') {
      setChangePwdOpen(true);
    } else if (actionId === 'ledger:import-bills') {
      if (billsPanelRef.current) {
        billsPanelRef.current.triggerImport();
      } else {
        pendingImportRef.current = true;
      }
    }
  };

  useEffect(() => {
    return subscribePluginQuickAction('core-ledger', (event) => {
      ledgerQuickActionRef.current(event.actionId);
    });
  }, []);

  useEffect(() => {
    if (session.loading || !pendingLedgerActionRef.current) return;
    const queued = pendingLedgerActionRef.current;
    pendingLedgerActionRef.current = null;
    ledgerQuickActionRef.current(queued);
  }, [session.loading, session.isUnlocked, sessionToken]);

  useEffect(() => {
    if (session.isUnlocked && sessionToken && pendingImportRef.current && billsPanelRef.current) {
      pendingImportRef.current = false;
      billsPanelRef.current.triggerImport();
    }
  }, [session.isUnlocked, sessionToken]);

  return (
    <main
      className={`cz-main cz-v2-cabin cz-vault-cabin cz-ledger-cabin${
        variant === 'drawer' ? ' is-drawer-variant' : ''
      }`}
      aria-label="本地加密记账本"
    >
      <div className="cz-cabin-page-head cz-vault-head">
        <div>
          <h2 className="cz-cabin-page-title">记账本</h2>
          <p className="cz-cabin-page-desc cz-vault-subline">
            {session.isUnlocked ? (
              <>
                <span className="cz-vault-live-dot" aria-hidden="true" />
                <span>
                  {billsSummary.allowAiRead
                    ? '本地加密 · 账单临时授权 AI'
                    : '本地加密 · 默认对 AI 不可读'}
                </span>
                <span className="cz-vault-subline-sep" aria-hidden="true">
                  ·
                </span>
                <span className="cz-mono-num">
                  {formatCountdown(session.remainingSessionSeconds)} 后自动锁定
                </span>
              </>
            ) : (
              '本地加密保存个人账单，与密钥库共用统一主密码。'
            )}
          </p>
        </div>

        <MasterPasswordHeaderActions
          moduleName="记账本"
          isUnlocked={session.isUnlocked}
          isLanAccess={session.isLanAccess}
          allowLanAccess={session.allowLanAccess}
          hasStatus={Boolean(session.status)}
          isBlocked={Boolean(session.blockedInfo)}
          autoLockMinutes={session.autoLockMinutes}
          togglingLanPolicy={session.togglingLanPolicy}
          onLock={() => void session.handleManualLock()}
          onChangeAutoLock={(minutes) => void session.handleChangeAutoLock(minutes)}
          onToggleLanAccess={() => void session.handleToggleLanAccess()}
          onOpenChangePassword={() => setChangePwdOpen(true)}
        />
      </div>

      {session.isLanPlainHttp && !session.blockedInfo && (
        <div className="cz-vault-lan-warning" role="note">
          <ShieldAlert size={16} aria-hidden="true" />
          <p>当前为局域网 HTTP 连接，请仅在可信私密 Wi-Fi 下解锁。</p>
        </div>
      )}

      {session.toast && (
        <div className="cz-inline-toast is-ok" role="status">
          <span>{session.toast}</span>
          <button
            type="button"
            className="cz-toast-close"
            aria-label="关闭提示"
            onClick={() => session.setToast(null)}
          >
            ×
          </button>
        </div>
      )}

      {session.errorMsg && (
        <div className="cz-inline-toast is-error" role="alert">
          <span>{session.errorMsg}</span>
          <button
            type="button"
            className="cz-toast-close"
            aria-label="关闭错误"
            onClick={() => session.setErrorMsg(null)}
          >
            ×
          </button>
        </div>
      )}

      {!session.isUnlocked || session.blockedInfo ? (
        <MasterPasswordGate
          moduleName="记账本"
          companionName="密钥库"
          idPrefix="ledger"
          status={session.status}
          loading={session.loading}
          blockedInfo={session.blockedInfo}
          rateLimitSeconds={session.rateLimitSeconds}
          onInitialized={handleInitialized}
          onUnlocked={handleUnlocked}
          onError={session.handleApiError}
          onValidationError={session.setErrorMsg}
          onToast={session.showToast}
        />
      ) : (
        sessionToken && (
          <VaultBillsPanel
            ref={billsPanelRef}
            sessionToken={sessionToken}
            vaultTick={vaultTick}
            onSessionExpiresUpdate={session.updateExpiresAtIso}
            onStatusSummarySync={syncBillsSummary}
            onToast={session.showToast}
            onError={session.handleApiError}
          />
        )
      )}

      <MasterPasswordChangeModal
        open={changePwdOpen}
        sessionToken={sessionToken}
        idPrefix="ledger"
        onClose={() => setChangePwdOpen(false)}
        onSuccess={handlePasswordChanged}
        onError={session.handleApiError}
        onValidationError={session.setErrorMsg}
        onToast={session.showToast}
      />
    </main>
  );
};

export default LedgerCabin;
