import { useCallback, useEffect, useRef, useState } from 'react';
import {
  VaultApiError,
  fetchVaultStatus,
  lockVault,
  updateVaultLanPolicy,
  updateVaultSettings,
  type VaultStatusResponse,
  type VaultUnlockResponse
} from '../../hooks/useVaultApi.js';

export interface UseMasterPasswordSessionOptions {
  sessionToken: string | null;
  vaultTick?: number;
  hasExtraTimers?: boolean;
  onSessionTokenChange: (token: string | null) => void;
  onStatusLoaded?: (status: VaultStatusResponse, activeToken: string | null) => Promise<void> | void;
  onLockedCleanup?: () => void;
  onTick?: (nowMs: number) => void;
}

export function useMasterPasswordSession({
  sessionToken,
  vaultTick = 0,
  hasExtraTimers = false,
  onSessionTokenChange,
  onStatusLoaded,
  onLockedCleanup,
  onTick
}: UseMasterPasswordSessionOptions) {
  const [status, setStatus] = useState<VaultStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [togglingLanPolicy, setTogglingLanPolicy] = useState(false);
  const [blockedInfo, setBlockedInfo] = useState<{ code: string; message: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [expiresAtMs, setExpiresAtMs] = useState<number | null>(null);
  const [autoLockMinutes, setAutoLockMinutes] = useState<number>(10);
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());
  const [rateLimitUntilMs, setRateLimitUntilMs] = useState<number | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const onStatusLoadedRef = useRef(onStatusLoaded);
  const onLockedCleanupRef = useRef(onLockedCleanup);
  const onTickRef = useRef(onTick);
  onStatusLoadedRef.current = onStatusLoaded;
  onLockedCleanupRef.current = onLockedCleanup;
  onTickRef.current = onTick;

  const showToast = useCallback((msg: string, durationMs = 3200) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, durationMs);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const updateExpiresAtIso = useCallback((iso: string) => {
    const parsed = Date.parse(iso);
    if (!Number.isFinite(parsed)) return;
    setExpiresAtMs((prev) => (prev === parsed ? prev : parsed));
  }, []);

  const handleApiError = useCallback(
    (err: unknown) => {
      if (err instanceof VaultApiError) {
        if (
          err.code === 'LOOPBACK_ONLY' ||
          err.code === 'LAN_ONLY' ||
          err.code === 'VAULT_LAN_DISABLED' ||
          err.code === 'CROSS_SITE_FORBIDDEN'
        ) {
          setBlockedInfo({ code: err.code, message: err.message });
          onSessionTokenChange(null);
          setExpiresAtMs(null);
          onLockedCleanupRef.current?.();
          return;
        }
        if (err.code === 'VAULT_LOCKED' || err.code === 'INVALID_SESSION') {
          onSessionTokenChange(null);
          setExpiresAtMs(null);
          onLockedCleanupRef.current?.();
          setErrorMsg(err.message);
          return;
        }
        if (err.code === 'RATE_LIMITED' && err.retryAfterSeconds) {
          setRateLimitUntilMs(Date.now() + err.retryAfterSeconds * 1000);
        }
        setErrorMsg(err.message);
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : String(err));
    },
    [onSessionTokenChange]
  );

  const loadSessionStatus = useCallback(
    async (tokenOverride?: string | null, silent = false) => {
      const activeToken = tokenOverride !== undefined ? tokenOverride : sessionToken;
      if (!silent) {
        setLoading(true);
      }
      setErrorMsg(null);
      setBlockedInfo(null);
      try {
        const nextStatus = await fetchVaultStatus(activeToken);
        setStatus(nextStatus);
        setAutoLockMinutes(nextStatus.autoLockMinutes);
        if (nextStatus.unlocked && activeToken) {
          setExpiresAtMs(nextStatus.expiresAt ? Date.parse(nextStatus.expiresAt) : null);
          await onStatusLoadedRef.current?.(nextStatus, activeToken);
        } else {
          if (activeToken && !nextStatus.unlocked) {
            onSessionTokenChange(null);
          }
          setExpiresAtMs(null);
          onLockedCleanupRef.current?.();
        }
      } catch (err) {
        handleApiError(err);
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [sessionToken, onSessionTokenChange, handleApiError]
  );

  useEffect(() => {
    void loadSessionStatus();
  }, [loadSessionStatus]);

  useEffect(() => {
    if (vaultTick === 0) return;
    void loadSessionStatus(undefined, true);
  }, [vaultTick, loadSessionStatus]);

  // 1-second ticker for shared auto-lock countdown, rate-limit countdown & optional module timers
  useEffect(() => {
    const hasActiveTimers =
      Boolean(sessionToken && expiresAtMs) ||
      hasExtraTimers ||
      Boolean(rateLimitUntilMs && rateLimitUntilMs > Date.now());
    if (!hasActiveTimers) return;

    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowTickMs(now);
      onTickRef.current?.(now);

      if (expiresAtMs !== null && now >= expiresAtMs) {
        onSessionTokenChange(null);
        setExpiresAtMs(null);
        onLockedCleanupRef.current?.();
        setStatus((prev) =>
          prev
            ? {
                ...prev,
                unlocked: false,
                lockedReason: 'timeout',
                expiresAt: null,
                remainingSeconds: 0
              }
            : prev
        );
      }

      if (rateLimitUntilMs !== null && now >= rateLimitUntilMs) {
        setRateLimitUntilMs(null);
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [sessionToken, expiresAtMs, hasExtraTimers, rateLimitUntilMs, onSessionTokenChange]);

  const applyUnlockSuccess = useCallback(
    (res: VaultUnlockResponse, options?: { entryCount?: number }) => {
      setRateLimitUntilMs(null);
      onSessionTokenChange(res.sessionToken);
      setExpiresAtMs(Date.parse(res.expiresAt));
      setAutoLockMinutes(res.autoLockMinutes);
      setStatus((prev) => ({
        ok: true,
        initialized: true,
        unlocked: true,
        autoLockMinutes: res.autoLockMinutes,
        expiresAt: res.expiresAt,
        remainingSeconds: res.autoLockMinutes * 60,
        loopbackOnly: prev?.loopbackOnly ?? false,
        allowLanAccess: prev?.allowLanAccess ?? true,
        accessMode: prev?.accessMode,
        aiIsolated: true,
        hasBillsFile: prev?.hasBillsFile,
        entryCount: options?.entryCount ?? res.entryCount,
        billsCount: prev?.billsCount,
        billsAllowAiRead: prev?.billsAllowAiRead
      }));
    },
    [onSessionTokenChange]
  );

  const handleManualLock = useCallback(async () => {
    setErrorMsg(null);
    try {
      await lockVault(sessionToken);
    } catch {
      // Always wipe client state even if server already timed out
    } finally {
      onSessionTokenChange(null);
      setExpiresAtMs(null);
      onLockedCleanupRef.current?.();
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              unlocked: false,
              lockedReason: 'manual',
              expiresAt: null,
              remainingSeconds: 0
            }
          : prev
      );
      showToast('已锁定加密空间，内存密钥已立即清零');
    }
  }, [sessionToken, onSessionTokenChange, showToast]);

  const handleChangeAutoLock = useCallback(
    async (nextMinutes: number) => {
      if (!sessionToken) return;
      setErrorMsg(null);
      try {
        const res = await updateVaultSettings(sessionToken, nextMinutes);
        setAutoLockMinutes(res.autoLockMinutes);
        setExpiresAtMs(Date.parse(res.expiresAt));
        showToast(`自动锁定时间已设为 ${res.autoLockMinutes} 分钟（密钥库与记账本共用）`);
      } catch (err) {
        handleApiError(err);
      }
    },
    [sessionToken, showToast, handleApiError]
  );

  const handleToggleLanAccess = useCallback(async () => {
    if (togglingLanPolicy) return;
    const currentAllowed = status?.allowLanAccess !== false;
    const nextAllowed = !currentAllowed;
    setTogglingLanPolicy(true);
    setErrorMsg(null);
    try {
      const updated = await updateVaultLanPolicy(nextAllowed);
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              allowLanAccess: updated.allowLanAccess,
              loopbackOnly: !updated.allowLanAccess
            }
          : prev
      );
      showToast(
        updated.allowLanAccess
          ? '已开启局域网加密访问，同一私密 Wi-Fi 下的手机现可解锁密钥库与记账本'
          : '已关闭局域网加密访问，手机端已断开会话，现仅限本机访问'
      );
    } catch (err) {
      handleApiError(err);
    } finally {
      setTogglingLanPolicy(false);
    }
  }, [togglingLanPolicy, status?.allowLanAccess, showToast, handleApiError]);

  const remainingSessionSeconds =
    expiresAtMs !== null ? Math.max(0, Math.ceil((expiresAtMs - nowTickMs) / 1000)) : 0;
  const rateLimitSeconds =
    rateLimitUntilMs !== null ? Math.max(0, Math.ceil((rateLimitUntilMs - nowTickMs) / 1000)) : 0;
  const isUnlocked = Boolean(status?.unlocked && sessionToken);
  const browserHostname =
    typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : '127.0.0.1';
  const isBrowserLoopback =
    browserHostname === 'localhost' ||
    browserHostname === '127.0.0.1' ||
    browserHostname === '::1' ||
    browserHostname === '[::1]';
  const isLanAccess = status?.accessMode === 'lan' || (!status?.accessMode && !isBrowserLoopback);
  const isLanPlainHttp =
    isLanAccess && typeof window !== 'undefined' && window.location.protocol !== 'https:';
  const allowLanAccess =
    status?.allowLanAccess !== undefined ? status.allowLanAccess : !status?.loopbackOnly;

  return {
    status,
    setStatus,
    loading,
    blockedInfo,
    errorMsg,
    setErrorMsg,
    toast,
    setToast,
    showToast,
    expiresAtMs,
    setExpiresAtMs,
    updateExpiresAtIso,
    autoLockMinutes,
    setAutoLockMinutes,
    nowTickMs,
    rateLimitUntilMs,
    setRateLimitUntilMs,
    remainingSessionSeconds,
    rateLimitSeconds,
    isUnlocked,
    isLanAccess,
    isLanPlainHttp,
    allowLanAccess,
    togglingLanPolicy,
    loadSessionStatus,
    handleApiError,
    applyUnlockSuccess,
    handleManualLock,
    handleChangeAutoLock,
    handleToggleLanAccess
  };
}
