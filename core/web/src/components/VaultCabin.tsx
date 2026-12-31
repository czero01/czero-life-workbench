import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileKey2,
  FileSpreadsheet,
  KeyRound,
  Lock,
  LockKeyhole,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Star,
  StickyNote,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  X
} from 'lucide-react';
import {
  VaultApiError,
  changeVaultMasterPassword,
  copySecretToClipboard,
  createVaultEntry,
  deleteVaultEntry,
  exportVaultBackup,
  exportVaultPlaintext,
  fetchVaultStatus,
  generateCryptographicSecret,
  initVault,
  listVaultEntries,
  lockVault,
  restoreVaultBackup,
  revealVaultEntry,
  unlockVault,
  updateVaultEntry,
  updateVaultLanPolicy,
  updateVaultSettings,
  type VaultCategory,
  type VaultEntrySummary,
  type VaultPlaintextExportFormat,
  type VaultStatusResponse
} from '../hooks/useVaultApi.js';
import { VaultBillsPanel } from './VaultBillsPanel.js';

export type VaultCabinSection = 'entries' | 'bills';

export interface VaultCabinProps {
  /** In-memory only session token owned by App React state (NEVER stored in browser storage). */
  sessionToken: string | null;
  vaultTick?: number;
  onSessionTokenChange: (token: string | null) => void;
  initialSection?: VaultCabinSection | null;
  onConsumeInitialSection?: () => void;
  onSectionChange?: (section: VaultCabinSection) => void;
  onBillsPolicySync?: (summary: { billsCount: number; allowAiRead: boolean }) => void;
}

const REVEAL_AUTO_HIDE_SECONDS = 25;
const AUTO_LOCK_PRESETS = [3, 5, 10, 15, 30, 60] as const;

const CATEGORY_META: Record<
  VaultCategory,
  { label: string; shortLabel: string; icon: React.ComponentType<{ size?: number }>; multiline?: boolean }
> = {
  'api-key': { label: 'API Key', shortLabel: 'API Key', icon: KeyRound },
  password: { label: '账号密码', shortLabel: '账号密码', icon: LockKeyhole },
  token: { label: 'Token / 令牌', shortLabel: 'Token', icon: ShieldCheck },
  'ssh-cert': { label: 'SSH / 证书', shortLabel: 'SSH / 证书', icon: FileKey2, multiline: true },
  'recovery-note': { label: '恢复备忘', shortLabel: '恢复备忘', icon: StickyNote, multiline: true }
};

const PRIMARY_CATEGORIES: readonly VaultCategory[] = ['password', 'api-key'];
const LEGACY_CATEGORIES: readonly VaultCategory[] = ['token', 'ssh-cert', 'recovery-note'];

const PLAINTEXT_EXPORT_FORMATS: ReadonlyArray<{
  id: VaultPlaintextExportFormat;
  label: string;
  ext: string;
  desc: string;
}> = [
  { id: 'txt', label: '纯文本清单', ext: '.txt', desc: '直观易读，适合离线查看或打印纸质备份' },
  { id: 'csv', label: '表格文件', ext: '.csv', desc: '适合 Excel / Numbers 或迁移到其他密码工具' },
  { id: 'json', label: '完整结构', ext: '.json', desc: '完整保留多行证书、标签与原始字段' }
];

interface RevealedEntryState {
  secretValue: string;
  notes?: string;
  hideAtMs: number;
}

function evaluatePasswordStrength(pwd: string): {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  className: string;
} {
  if (!pwd) return { score: 0, label: '未输入', className: 'is-empty' };
  let points = 0;
  if (pwd.length >= 8) points += 1;
  if (pwd.length >= 12) points += 1;
  if (/[a-z]/.test(pwd) && /[A-Z]/.test(pwd)) points += 1;
  if (/\d/.test(pwd)) points += 1;
  if (/[^a-zA-Z0-9]/.test(pwd)) points += 1;

  if (pwd.length < 8) return { score: 1, label: '至少 8 位', className: 'is-weak' };
  if (points <= 2) return { score: 2, label: '偏弱', className: 'is-fair' };
  if (points <= 3) return { score: 3, label: '良好', className: 'is-good' };
  return { score: 4, label: '高强度', className: 'is-strong' };
}

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function formatDateCompact(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}

export const VaultCabin: React.FC<VaultCabinProps> = ({
  sessionToken,
  vaultTick = 0,
  onSessionTokenChange,
  initialSection,
  onConsumeInitialSection,
  onSectionChange,
  onBillsPolicySync
}) => {
  const [status, setStatus] = useState<VaultStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [togglingLanPolicy, setTogglingLanPolicy] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const [activeSection, setActiveSection] = useState<VaultCabinSection>(
    initialSection === 'bills' ? 'bills' : 'entries'
  );
  const [billsSummary, setBillsSummary] = useState<{ billsCount: number; allowAiRead: boolean }>({
    billsCount: 0,
    allowAiRead: false
  });
  const [blockedInfo, setBlockedInfo] = useState<{ code: string; message: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Unlocked entries & filters
  const [entries, setEntries] = useState<VaultEntrySummary[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<VaultCategory | 'all'>('all');
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [expiresAtMs, setExpiresAtMs] = useState<number | null>(null);
  const [autoLockMinutes, setAutoLockMinutes] = useState<number>(10);
  const [nowTickMs, setNowTickMs] = useState<number>(() => Date.now());

  // Ephemeral single-item reveal state (strictly RAM-only, cleared on lock / unmount / 25s timer)
  const [revealedMap, setRevealedMap] = useState<Record<string, RevealedEntryState>>({});
  const [busyEntryId, setBusyEntryId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Setup (init) form state
  const [initPassword, setInitPassword] = useState('');
  const [initConfirm, setInitConfirm] = useState('');
  const [initAutoLock, setInitAutoLock] = useState(10);
  const [initShowPwd, setInitShowPwd] = useState(false);
  const [initAckNoRecovery, setInitAckNoRecovery] = useState(false);
  const [initGeneratedOnce, setInitGeneratedOnce] = useState(false);
  const [initCopied, setInitCopied] = useState(false);
  const [submittingAuth, setSubmittingAuth] = useState(false);

  // Unlock form state
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockShowPwd, setUnlockShowPwd] = useState(false);
  const [rateLimitUntilMs, setRateLimitUntilMs] = useState<number | null>(null);

  // Add / Edit entry modal
  const [entryModalOpen, setEntryModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<VaultEntrySummary | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formCategory, setFormCategory] = useState<VaultCategory>('password');
  const [formSecret, setFormSecret] = useState('');
  const [formSecretVisible, setFormSecretVisible] = useState(false);
  const [formUsername, setFormUsername] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [formNotesOpen, setFormNotesOpen] = useState(false);
  const [savingEntry, setSavingEntry] = useState(false);

  // Change password modal
  const [changePwdOpen, setChangePwdOpen] = useState(false);
  const [currentPwd, setCurrentPwd] = useState('');
  const [nextPwd, setNextPwd] = useState('');
  const [nextPwdConfirm, setNextPwdConfirm] = useState('');
  const [showChangePwds, setShowChangePwds] = useState(false);
  const [changingPwd, setChangingPwd] = useState(false);

  // Restore backup modal
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreFileName, setRestoreFileName] = useState('');
  const [restoreEnvelope, setRestoreEnvelope] = useState<unknown>(null);
  const [restorePassword, setRestorePassword] = useState('');
  const [restoreOverwrite, setRestoreOverwrite] = useState(false);
  const [restoring, setRestoring] = useState(false);

  // Plaintext export modal (requires master password re-verification + explicit risk ack)
  const [plaintextExportOpen, setPlaintextExportOpen] = useState(false);
  const [plaintextFormat, setPlaintextFormat] = useState<VaultPlaintextExportFormat>('txt');
  const [plaintextPassword, setPlaintextPassword] = useState('');
  const [plaintextShowPwd, setPlaintextShowPwd] = useState(false);
  const [plaintextAckRisk, setPlaintextAckRisk] = useState(false);
  const [plaintextError, setPlaintextError] = useState<string | null>(null);
  const [exportingPlaintext, setExportingPlaintext] = useState(false);

  const toastTimerRef = useRef<number | null>(null);
  const lastSyncedBillsRef = useRef<{ billsCount: number; allowAiRead: boolean } | null>(null);

  const syncBillsSummary = useCallback(
    (summary: { billsCount: number; allowAiRead: boolean }) => {
      setBillsSummary((prev) =>
        prev.billsCount === summary.billsCount &&
        prev.allowAiRead === summary.allowAiRead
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

  const handleBillsSessionExpiresUpdate = useCallback((iso: string) => {
    const parsed = Date.parse(iso);
    if (!Number.isFinite(parsed)) return;
    setExpiresAtMs((prev) => (prev === parsed ? prev : parsed));
  }, []);

  const showToast = useCallback((msg: string, durationMs = 3200) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, durationMs);
  }, []);

  const clearEphemeralSecrets = useCallback(() => {
    setRevealedMap({});
    setFormSecret('');
    setInitPassword('');
    setInitConfirm('');
    setUnlockPassword('');
    setCurrentPwd('');
    setNextPwd('');
    setNextPwdConfirm('');
    setRestorePassword('');
    setPlaintextPassword('');
    setPlaintextAckRisk(false);
    setPlaintextShowPwd(false);
    setPlaintextError(null);
    setPlaintextExportOpen(false);
  }, []);

  // Immediately wipe any revealed plaintext secrets when user switches away from Vault cabin
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setRevealedMap({});
    };
  }, []);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handlePointerDown = (evt: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(evt.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === 'Escape') {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [moreMenuOpen]);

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
          setEntries([]);
          clearEphemeralSecrets();
          return;
        }
        if (err.code === 'VAULT_LOCKED' || err.code === 'INVALID_SESSION') {
          onSessionTokenChange(null);
          setEntries([]);
          setExpiresAtMs(null);
          clearEphemeralSecrets();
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
    [onSessionTokenChange, clearEphemeralSecrets]
  );

  const loadVaultState = useCallback(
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
          const nextBillsSummary = {
            billsCount: nextStatus.billsCount ?? 0,
            allowAiRead: Boolean(nextStatus.billsAllowAiRead)
          };
          syncBillsSummary(nextBillsSummary);
          const list = await listVaultEntries(activeToken);
          setEntries(list.entries);
          if (list.expiresAt) setExpiresAtMs(Date.parse(list.expiresAt));
        } else {
          if (activeToken && !nextStatus.unlocked) {
            onSessionTokenChange(null);
          }
          setEntries([]);
          syncBillsSummary({ billsCount: 0, allowAiRead: false });
          setExpiresAtMs(null);
          setRevealedMap({});
        }
      } catch (err) {
        handleApiError(err);
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [sessionToken, onSessionTokenChange, syncBillsSummary, handleApiError]
  );

  useEffect(() => {
    if (initialSection) {
      setActiveSection(initialSection);
      onConsumeInitialSection?.();
    }
  }, [initialSection, onConsumeInitialSection]);

  useEffect(() => {
    void loadVaultState();
  }, [loadVaultState]);

  useEffect(() => {
    if (vaultTick === 0) return;
    void loadVaultState(undefined, true);
  }, [vaultTick, loadVaultState]);

  const handleToggleLanAccess = async () => {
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
          ? '已开启局域网密钥库访问，同一私密 Wi-Fi 下的手机现可解锁并同步密钥库'
          : '已关闭局域网密钥库访问，手机端已断开密钥库会话，现仅限本机访问'
      );
    } catch (err) {
      handleApiError(err);
    } finally {
      setTogglingLanPolicy(false);
    }
  };

  // 1-second ticker for session auto-lock countdown, rate-limit countdown & 25s auto-hide
  useEffect(() => {
    const hasActiveTimers =
      Boolean(sessionToken && expiresAtMs) ||
      Object.keys(revealedMap).length > 0 ||
      Boolean(rateLimitUntilMs && rateLimitUntilMs > Date.now());
    if (!hasActiveTimers) return;

    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowTickMs(now);

      // Auto-hide expired single-item reveals
      setRevealedMap((prev) => {
        let changed = false;
        const next: Record<string, RevealedEntryState> = {};
        for (const [id, item] of Object.entries(prev)) {
          if (item.hideAtMs > now) {
            next[id] = item;
          } else {
            changed = true;
          }
        }
        return changed ? next : prev;
      });

      // Auto-clear expired session on client side too
      if (expiresAtMs !== null && now >= expiresAtMs) {
        onSessionTokenChange(null);
        setEntries([]);
        setExpiresAtMs(null);
        setRevealedMap({});
        setStatus((prev) =>
          prev ? { ...prev, unlocked: false, lockedReason: 'timeout', expiresAt: null, remainingSeconds: 0 } : prev
        );
      }

      if (rateLimitUntilMs !== null && now >= rateLimitUntilMs) {
        setRateLimitUntilMs(null);
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [sessionToken, expiresAtMs, revealedMap, rateLimitUntilMs, onSessionTokenChange]);

  const handleGenerateMasterKey = (target: 'init' | 'change') => {
    try {
      const generated = generateCryptographicSecret(28);
      if (target === 'init') {
        setInitPassword(generated);
        setInitConfirm(generated);
        setInitShowPwd(true);
        setInitGeneratedOnce(true);
        setInitCopied(false);
      } else {
        setNextPwd(generated);
        setNextPwdConfirm(generated);
        setShowChangePwds(true);
      }
      showToast('已生成 28 位高强度随机主密钥，请务必复制妥善保存');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '生成随机密钥失败');
    }
  };

  const handleInitSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingAuth) return;
    setErrorMsg(null);
    if (initPassword.length < 8) {
      setErrorMsg('主密码至少需要 8 位字符。');
      return;
    }
    if (initPassword !== initConfirm) {
      setErrorMsg('两次输入的主密码不一致，请核对。');
      return;
    }
    if (!initAckNoRecovery) {
      setErrorMsg('请先确认已了解「主密码不落盘且无法找回」的安全机制。');
      return;
    }
    setSubmittingAuth(true);
    try {
      const res = await initVault({
        masterPassword: initPassword,
        autoLockMinutes: initAutoLock
      });
      setInitPassword('');
      setInitConfirm('');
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
        entryCount: 0
      }));
      setEntries([]);
      showToast('本地加密密钥库已创建并解锁');
    } catch (err) {
      handleApiError(err);
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingAuth || !unlockPassword) return;
    setErrorMsg(null);
    setSubmittingAuth(true);
    try {
      const res = await unlockVault(unlockPassword);
      setUnlockPassword('');
      setRateLimitUntilMs(null);
      onSessionTokenChange(res.sessionToken);
      setExpiresAtMs(Date.parse(res.expiresAt));
      setAutoLockMinutes(res.autoLockMinutes);
      const list = await listVaultEntries(res.sessionToken);
      setEntries(list.entries);
      setStatus((prev) => ({
        ok: true,
        initialized: true,
        unlocked: true,
        autoLockMinutes: res.autoLockMinutes,
        expiresAt: list.expiresAt,
        remainingSeconds: res.autoLockMinutes * 60,
        loopbackOnly: prev?.loopbackOnly ?? false,
        allowLanAccess: prev?.allowLanAccess ?? true,
        accessMode: prev?.accessMode,
        aiIsolated: true,
        entryCount: list.entries.length
      }));
      showToast('密钥库已解锁');
    } catch (err) {
      handleApiError(err);
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleManualLock = async () => {
    setErrorMsg(null);
    try {
      await lockVault(sessionToken);
    } catch {
      // Always wipe client state even if server already timed out
    } finally {
      onSessionTokenChange(null);
      setEntries([]);
      setExpiresAtMs(null);
      clearEphemeralSecrets();
      setEntryModalOpen(false);
      setChangePwdOpen(false);
      setPlaintextExportOpen(false);
      setMoreMenuOpen(false);
      setStatus((prev) =>
        prev
          ? { ...prev, unlocked: false, lockedReason: 'manual', expiresAt: null, remainingSeconds: 0 }
          : prev
      );
      showToast('密钥库已锁定，内存密钥已立即清零');
    }
  };

  const handleChangeAutoLock = async (nextMinutes: number) => {
    if (!sessionToken) return;
    setErrorMsg(null);
    try {
      const res = await updateVaultSettings(sessionToken, nextMinutes);
      setAutoLockMinutes(res.autoLockMinutes);
      setExpiresAtMs(Date.parse(res.expiresAt));
      showToast(`自动锁定时间已设为 ${res.autoLockMinutes} 分钟`);
    } catch (err) {
      handleApiError(err);
    }
  };

  const openCreateModal = () => {
    setEditingEntry(null);
    setFormTitle('');
    setFormCategory(categoryFilter === 'api-key' ? 'api-key' : 'password');
    setFormSecret('');
    setFormSecretVisible(false);
    setFormUsername('');
    setFormNotes('');
    setFormNotesOpen(false);
    setEntryModalOpen(true);
  };

  const openEditModal = async (entry: VaultEntrySummary) => {
    setEditingEntry(entry);
    setFormTitle(entry.title);
    setFormCategory(entry.category);
    setFormSecret('');
    setFormSecretVisible(false);
    setFormUsername(entry.username ?? '');
    setFormNotes(revealedMap[entry.id]?.notes ?? '');
    setFormNotesOpen(false);
    setEntryModalOpen(true);

    // If entry has notes and isn't currently revealed, load notes cleanly for editing
    if (entry.hasNotes && !revealedMap[entry.id] && sessionToken) {
      try {
        const revealed = await revealVaultEntry(sessionToken, entry.id);
        setFormNotes(revealed.notes ?? '');
        setExpiresAtMs(Date.parse(revealed.expiresAt));
      } catch {
        // Non-fatal; user can still edit other fields
      }
    }
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionToken || savingEntry) return;
    setErrorMsg(null);

    const trimmedTitle = formTitle.trim();
    if (!trimmedTitle) {
      setErrorMsg('请填写标题。');
      return;
    }
    if (formCategory === 'password' && !formUsername.trim()) {
      setErrorMsg('请填写账号。');
      return;
    }
    if (!editingEntry && !formSecret) {
      setErrorMsg(formCategory === 'password' ? '请填写密码。' : '请填写内容。');
      return;
    }

    setSavingEntry(true);
    try {
      if (editingEntry) {
        const res = await updateVaultEntry(sessionToken, editingEntry.id, {
          title: trimmedTitle,
          category: formCategory,
          ...(formSecret ? { secretValue: formSecret } : {}),
          ...(formCategory === 'password' ? { username: formUsername.trim() } : {}),
          notes: formNotes.trim() ? formNotes : null
        });
        setEntries((prev) =>
          prev.map((item) => (item.id === editingEntry.id ? res.entry : item))
        );
        setExpiresAtMs(Date.parse(res.expiresAt));
        setRevealedMap((prev) => {
          if (!prev[editingEntry.id]) return prev;
          const next = { ...prev };
          delete next[editingEntry.id];
          return next;
        });
        showToast('密钥已重新加密保存（新盐值 + 新 IV）');
      } else {
        const res = await createVaultEntry(sessionToken, {
          title: trimmedTitle,
          category: formCategory,
          secretValue: formSecret,
          username: formCategory === 'password' ? formUsername.trim() : undefined,
          notes: formNotes.trim() ? formNotes : undefined
        });
        setEntries((prev) => [res.entry, ...prev]);
        setExpiresAtMs(Date.parse(res.expiresAt));
        showToast('已加密存入本地密钥库');
      }
      setFormSecret('');
      setEntryModalOpen(false);
    } catch (err) {
      handleApiError(err);
    } finally {
      setSavingEntry(false);
    }
  };

  const handleToggleFavorite = async (entry: VaultEntrySummary) => {
    if (!sessionToken || busyEntryId) return;
    setBusyEntryId(entry.id);
    try {
      const res = await updateVaultEntry(sessionToken, entry.id, {
        favorite: !entry.favorite
      });
      setEntries((prev) => prev.map((it) => (it.id === entry.id ? res.entry : it)));
      setExpiresAtMs(Date.parse(res.expiresAt));
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleToggleReveal = async (entryId: string) => {
    if (!sessionToken) return;
    if (revealedMap[entryId]) {
      setRevealedMap((prev) => {
        const next = { ...prev };
        delete next[entryId];
        return next;
      });
      return;
    }
    setBusyEntryId(entryId);
    setErrorMsg(null);
    try {
      const res = await revealVaultEntry(sessionToken, entryId);
      setExpiresAtMs(Date.parse(res.expiresAt));
      setRevealedMap((prev) => ({
        ...prev,
        [entryId]: {
          secretValue: res.secretValue,
          notes: res.notes,
          hideAtMs: Date.now() + REVEAL_AUTO_HIDE_SECONDS * 1000
        }
      }));
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleCopyEntrySecret = async (entry: VaultEntrySummary) => {
    if (!sessionToken) return;
    setBusyEntryId(entry.id);
    setErrorMsg(null);
    try {
      let secretText = revealedMap[entry.id]?.secretValue;
      if (!secretText) {
        const res = await revealVaultEntry(sessionToken, entry.id);
        secretText = res.secretValue;
        setExpiresAtMs(Date.parse(res.expiresAt));
      }
      const ok = await copySecretToClipboard(secretText);
      showToast(
        ok
          ? `已复制「${entry.title}」密钥（建议粘贴后及时清空剪贴板）`
          : '剪贴板复制失败，请点「显示」手动复制'
      );
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleDeleteEntry = async (entryId: string) => {
    if (!sessionToken) return;
    setBusyEntryId(entryId);
    setErrorMsg(null);
    try {
      const res = await deleteVaultEntry(sessionToken, entryId);
      setEntries((prev) => prev.filter((item) => item.id !== entryId));
      setExpiresAtMs(Date.parse(res.expiresAt));
      setConfirmDeleteId(null);
      setRevealedMap((prev) => {
        if (!prev[entryId]) return prev;
        const next = { ...prev };
        delete next[entryId];
        return next;
      });
      showToast('密钥已永久删除并重新加密归档');
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleExportBackup = async () => {
    if (!sessionToken) return;
    setErrorMsg(null);
    try {
      const res = await exportVaultBackup(sessionToken);
      const blob = new Blob([`${JSON.stringify(res.envelope, null, 2)}\n`], {
        type: 'application/json;charset=utf-8'
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = res.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      showToast(`已导出加密备份 ${res.filename}（仅含 AES-256-GCM 密文）`);
    } catch (err) {
      handleApiError(err);
    }
  };

  const openPlaintextExportModal = () => {
    setPlaintextFormat('txt');
    setPlaintextPassword('');
    setPlaintextShowPwd(false);
    setPlaintextAckRisk(false);
    setPlaintextError(null);
    setPlaintextExportOpen(true);
  };

  const closePlaintextExportModal = () => {
    if (exportingPlaintext) return;
    setPlaintextExportOpen(false);
    setPlaintextPassword('');
    setPlaintextShowPwd(false);
    setPlaintextAckRisk(false);
    setPlaintextError(null);
  };

  const handleExportPlaintextSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionToken || exportingPlaintext) return;
    setPlaintextError(null);
    setErrorMsg(null);
    if (!plaintextAckRisk) {
      setPlaintextError('导出明文前，请先勾选确认已阅读并理解安全风险提示。');
      return;
    }
    if (!plaintextPassword) {
      setPlaintextError('请输入当前锁定密码（主密码）以二次确认。');
      return;
    }
    setExportingPlaintext(true);
    try {
      const res = await exportVaultPlaintext(sessionToken, {
        masterPassword: plaintextPassword,
        acknowledgePlaintextRisk: true,
        format: plaintextFormat
      });
      const blob = new Blob([res.content], { type: res.mimeType });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = res.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      setExpiresAtMs(Date.parse(res.expiresAt));
      setPlaintextExportOpen(false);
      setPlaintextPassword('');
      setPlaintextShowPwd(false);
      setPlaintextAckRisk(false);
      setPlaintextError(null);
      showToast(
        `已导出未加密明文文件 ${res.filename}（共 ${res.entryCount} 条）— 请离线保管并在用完后立即彻底删除！`,
        6500
      );
    } catch (err) {
      if (
        err instanceof VaultApiError &&
        err.code !== 'VAULT_LOCKED' &&
        err.code !== 'INVALID_SESSION' &&
        err.code !== 'LOOPBACK_ONLY' &&
        err.code !== 'CROSS_SITE_FORBIDDEN'
      ) {
        if (err.code === 'RATE_LIMITED' && err.retryAfterSeconds) {
          setRateLimitUntilMs(Date.now() + err.retryAfterSeconds * 1000);
        }
        setPlaintextError(err.message);
      } else {
        setPlaintextExportOpen(false);
        handleApiError(err);
      }
    } finally {
      setExportingPlaintext(false);
    }
  };

  const handleRestoreFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      setRestoreEnvelope(parsed);
      setRestoreFileName(file.name);
    } catch {
      setRestoreEnvelope(null);
      setRestoreFileName('');
      setErrorMsg('无法解析所选备份文件，请选择有效的 .vault.enc.json 加密备份。');
    }
  };

  const handleRestoreSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreEnvelope || !restorePassword || restoring) return;
    setRestoring(true);
    setErrorMsg(null);
    try {
      const res = await restoreVaultBackup({
        envelope: restoreEnvelope,
        masterPassword: restorePassword,
        overwriteExisting: restoreOverwrite || !status?.initialized
      });
      setRestoreOpen(false);
      setRestoreEnvelope(null);
      setRestoreFileName('');
      setRestorePassword('');
      setRestoreOverwrite(false);
      onSessionTokenChange(res.sessionToken);
      setExpiresAtMs(Date.parse(res.expiresAt));
      setAutoLockMinutes(res.autoLockMinutes);
      const list = await listVaultEntries(res.sessionToken);
      setEntries(list.entries);
      setStatus((prev) => ({
        ok: true,
        initialized: true,
        unlocked: true,
        autoLockMinutes: res.autoLockMinutes,
        expiresAt: list.expiresAt,
        remainingSeconds: res.autoLockMinutes * 60,
        loopbackOnly: prev?.loopbackOnly ?? false,
        allowLanAccess: prev?.allowLanAccess ?? true,
        accessMode: prev?.accessMode,
        aiIsolated: true,
        entryCount: list.entries.length
      }));
      showToast(`已验证解密并恢复 ${list.entries.length} 条加密密钥`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setRestoring(false);
    }
  };

  const handleChangePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionToken || changingPwd) return;
    setErrorMsg(null);
    if (nextPwd.length < 8) {
      setErrorMsg('新主密码至少需要 8 位字符。');
      return;
    }
    if (nextPwd !== nextPwdConfirm) {
      setErrorMsg('两次输入的新主密码不一致。');
      return;
    }
    setChangingPwd(true);
    try {
      const res = await changeVaultMasterPassword(sessionToken, {
        currentPassword: currentPwd,
        newPassword: nextPwd
      });
      onSessionTokenChange(res.sessionToken);
      setExpiresAtMs(Date.parse(res.expiresAt));
      setCurrentPwd('');
      setNextPwd('');
      setNextPwdConfirm('');
      setChangePwdOpen(false);
      showToast('主密码已更换，全部密钥已使用新盐值与新密钥重新加密');
    } catch (err) {
      handleApiError(err);
    } finally {
      setChangingPwd(false);
    }
  };

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (favoriteOnly && !item.favorite) return false;
      if (q) {
        const hay = [item.title, item.username ?? '', item.serviceUrl ?? '', ...item.tags]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [entries, categoryFilter, favoriteOnly, searchQuery]);

  const countByCategory = useMemo(() => {
    const map = new Map<VaultCategory, number>();
    for (const entry of entries) {
      map.set(entry.category, (map.get(entry.category) ?? 0) + 1);
    }
    return map;
  }, [entries]);

  const visibleFilterCategories = useMemo(() => {
    const legacyVisible = LEGACY_CATEGORIES.filter(
      (cat) => (countByCategory.get(cat) ?? 0) > 0 || categoryFilter === cat
    );
    return [...PRIMARY_CATEGORIES, ...legacyVisible];
  }, [countByCategory, categoryFilter]);

  const modalCategories = useMemo(() => {
    if (
      editingEntry &&
      !PRIMARY_CATEGORIES.includes(editingEntry.category)
    ) {
      return [...PRIMARY_CATEGORIES, editingEntry.category];
    }
    return [...PRIMARY_CATEGORIES];
  }, [editingEntry]);

  const hasNoteContent = Boolean(formNotes.trim() || editingEntry?.hasNotes);

  const remainingSessionSeconds =
    expiresAtMs !== null ? Math.max(0, Math.ceil((expiresAtMs - nowTickMs) / 1000)) : 0;
  const rateLimitSeconds =
    rateLimitUntilMs !== null ? Math.max(0, Math.ceil((rateLimitUntilMs - nowTickMs) / 1000)) : 0;
  const initStrength = evaluatePasswordStrength(initPassword);
  const nextPwdStrength = evaluatePasswordStrength(nextPwd);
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
  const allowLanAccess = status?.allowLanAccess !== undefined ? status.allowLanAccess : !status?.loopbackOnly;
  const activeCategoryShortLabel =
    categoryFilter === 'all' ? '密钥' : CATEGORY_META[categoryFilter].shortLabel;
  const addEntryCtaLabel =
    categoryFilter === 'all' ? '添加账号密码 / 密钥' : `添加${activeCategoryShortLabel}`;
  const showMoreMenuTrigger = isUnlocked || (!isLanAccess && Boolean(status) && !blockedInfo);

  return (
    <main className="cz-main cz-v2-cabin cz-vault-cabin" aria-label="本地加密密钥库">
      <div className="cz-cabin-page-head cz-vault-head">
        <div>
          <h2 className="cz-cabin-page-title">密钥库</h2>
          <p className="cz-cabin-page-desc cz-vault-subline">
            {isUnlocked ? (
              <>
                <span className="cz-vault-live-dot" aria-hidden="true" />
                <span>
                  {billsSummary.allowAiRead
                    ? '本地加密 · 密钥 AI 不可读 · 账单临时授权 AI'
                    : '本地加密 · AI 不可读'}
                </span>
                <span className="cz-vault-subline-sep" aria-hidden="true">·</span>
                <span className="cz-mono-num">{formatCountdown(remainingSessionSeconds)} 后自动锁定</span>
              </>
            ) : (
              '本地加密保存，AI 不可读。'
            )}
          </p>
        </div>

        {(isUnlocked || showMoreMenuTrigger) && (
          <div className="cz-cabin-head-actions cz-vault-head-actions">
            {isUnlocked && (
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                onClick={() => void handleManualLock()}
              >
                <Lock size={14} aria-hidden="true" />
                锁定
              </button>
            )}
            {showMoreMenuTrigger && (
              <div ref={moreMenuRef} className="cz-kb-popover-wrap">
                <button
                  type="button"
                  className={`cz-kb-icon-btn${moreMenuOpen ? ' is-open' : ''}`}
                  aria-label="更多密钥库操作"
                  aria-expanded={moreMenuOpen}
                  aria-haspopup="menu"
                  title="更多操作"
                  onClick={() => setMoreMenuOpen((prev) => !prev)}
                >
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>

                {moreMenuOpen && (
                  <div className="cz-kb-popover-panel cz-vault-popover-panel" role="menu" aria-label="密钥库更多操作">
                    {isUnlocked && (
                      <div className="cz-vault-menu-setting">
                        <span className="cz-vault-menu-setting-label">
                          <Clock size={14} aria-hidden="true" />
                          自动锁定
                        </span>
                        <select
                          aria-label="自动锁定时间"
                          className="cz-select cz-select-compact cz-vault-menu-select"
                          value={autoLockMinutes}
                          onChange={(e) => void handleChangeAutoLock(Number(e.target.value))}
                        >
                          {AUTO_LOCK_PRESETS.map((m) => (
                            <option key={m} value={m}>
                              {m} 分钟
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {!isLanAccess && status && (
                      <button
                        type="button"
                        role="menuitem"
                        className="cz-kb-popover-item"
                        disabled={togglingLanPolicy}
                        onClick={() => {
                          setMoreMenuOpen(false);
                          void handleToggleLanAccess();
                        }}
                      >
                        {allowLanAccess ? (
                          <Wifi size={14} aria-hidden="true" />
                        ) : (
                          <WifiOff size={14} aria-hidden="true" />
                        )}
                        <span>局域网访问</span>
                        <span className={`cz-vault-menu-state${allowLanAccess ? ' is-on' : ''}`}>
                          {allowLanAccess ? '已开启' : '已关闭'}
                        </span>
                      </button>
                    )}

                    {isUnlocked && (
                      <>
                        <div className="cz-kb-popover-divider" />
                        <div className="cz-kb-popover-actions">
                          <button
                            type="button"
                            role="menuitem"
                            className="cz-kb-popover-item"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              setChangePwdOpen(true);
                            }}
                          >
                            <KeyRound size={14} aria-hidden="true" />
                            <span>修改主密码</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="cz-kb-popover-item"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              void handleExportBackup();
                            }}
                          >
                            <Download size={14} aria-hidden="true" />
                            <span>导出加密备份</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="cz-kb-popover-item"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              setRestoreOpen(true);
                            }}
                          >
                            <Upload size={14} aria-hidden="true" />
                            <span>恢复备份</span>
                          </button>
                        </div>

                        <div className="cz-kb-popover-divider" />
                        <div className="cz-kb-popover-actions">
                          <button
                            type="button"
                            role="menuitem"
                            className="cz-kb-popover-item is-danger"
                            onClick={() => {
                              setMoreMenuOpen(false);
                              openPlaintextExportModal();
                            }}
                          >
                            <ShieldAlert size={14} aria-hidden="true" />
                            <span>导出明文</span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {isLanPlainHttp && !blockedInfo && (
        <div className="cz-vault-lan-warning" role="note">
          <ShieldAlert size={16} aria-hidden="true" />
          <p>当前为局域网 HTTP 连接，请仅在可信私密 Wi-Fi 下解锁。</p>
        </div>
      )}

      {toast && (
        <div className="cz-inline-toast is-ok" role="status">
          <span>{toast}</span>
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

      {errorMsg && (
        <div className="cz-inline-toast is-error" role="alert">
          <span>{errorMsg}</span>
          <button
            type="button"
            className="cz-toast-close"
            aria-label="关闭错误"
            onClick={() => setErrorMsg(null)}
          >
            ×
          </button>
        </div>
      )}

      {/* State 0: LAN Vault disabled by desktop OR non-LAN external network blocked */}
      {blockedInfo ? (
        <section className="cz-vault-gate-card is-blocked" role="alert">
          <div className="cz-vault-gate-icon is-danger" aria-hidden="true">
            <ShieldAlert size={28} />
          </div>
          <h3>
            {blockedInfo.code === 'VAULT_LAN_DISABLED'
              ? '电脑端已关闭局域网密钥库访问'
              : '已阻断未授权网络访问'}
          </h3>
          <p>{blockedInfo.message}</p>
          <p className="cz-muted-text">
            {blockedInfo.code === 'VAULT_LAN_DISABLED' ? (
              <>
                如需在手机上查看和同步密钥库，请在电脑浏览器打开工作台（<code>http://127.0.0.1</code>），在「密钥库」顶部或「设置」页面开启「允许局域网访问密钥库」即可自动恢复。
              </>
            ) : (
              <>
                密钥库仅允许在电脑本机或同一私有局域网内访问，已拒绝来自公网或跨站来源的请求。
              </>
            )}
          </p>
        </section>
      ) : loading && !status ? (
        <section className="cz-vault-gate-card">
          <p className="cz-muted-text">正在检测本机加密密钥库状态…</p>
        </section>
      ) : status && !status.initialized ? (
        /* State 1: Uninitialized First-Time Setup */
        <section className="cz-vault-gate-card">
          <div className="cz-vault-gate-icon" aria-hidden="true">
            <LockKeyhole size={26} />
          </div>
          <h3>创建密钥库</h3>
          <p className="cz-muted-text">设置一个主密码，仅在本地加密使用，不落盘、不可找回。</p>

          <form className="cz-vault-auth-form" onSubmit={(e) => void handleInitSubmit(e)}>
            <div className="cz-vault-field">
              <div className="cz-vault-field-head">
                <label htmlFor="vault-init-pwd">主密码</label>
                <div className="cz-vault-inline-tools">
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    onClick={() => handleGenerateMasterKey('init')}
                  >
                    <Sparkles size={13} aria-hidden="true" />
                    随机生成
                  </button>
                  {initPassword && (
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      onClick={async () => {
                        const ok = await copySecretToClipboard(initPassword);
                        if (ok) {
                          setInitCopied(true);
                          showToast('主密码已复制，请妥善保存');
                        }
                      }}
                    >
                      {initCopied ? <Check size={13} /> : <Copy size={13} />}
                      {initCopied ? '已复制' : '复制'}
                    </button>
                  )}
                </div>
              </div>
              <div className="cz-vault-pwd-input-wrap">
                <input
                  id="vault-init-pwd"
                  type={initShowPwd ? 'text' : 'password'}
                  className="cz-input cz-mono-num"
                  autoComplete="new-password"
                  spellCheck={false}
                  placeholder="至少 8 位主密码"
                  value={initPassword}
                  onChange={(e) => setInitPassword(e.target.value)}
                  required
                />
                <button
                  type="button"
                  className="cz-vault-eye-btn"
                  aria-label={initShowPwd ? '隐藏主密码' : '显示主密码'}
                  onClick={() => setInitShowPwd((v) => !v)}
                >
                  {initShowPwd ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <div className="cz-vault-strength-row">
                <div className={`cz-vault-strength-bar ${initStrength.className}`}>
                  <span style={{ width: `${(initStrength.score / 4) * 100}%` }} />
                </div>
                <span className="cz-muted-text">强度：{initStrength.label}</span>
              </div>
            </div>

            <div className="cz-vault-field">
              <label htmlFor="vault-init-confirm">确认主密码</label>
              <input
                id="vault-init-confirm"
                type={initShowPwd ? 'text' : 'password'}
                className="cz-input cz-mono-num"
                autoComplete="new-password"
                spellCheck={false}
                placeholder="再次输入主密码"
                value={initConfirm}
                onChange={(e) => setInitConfirm(e.target.value)}
                required
              />
            </div>

            <div className="cz-vault-field">
              <label htmlFor="vault-init-ttl">自动锁定</label>
              <select
                id="vault-init-ttl"
                className="cz-select"
                value={initAutoLock}
                onChange={(e) => setInitAutoLock(Number(e.target.value))}
              >
                {AUTO_LOCK_PRESETS.map((m) => (
                  <option key={m} value={m}>
                    {m} 分钟后自动锁定
                  </option>
                ))}
              </select>
            </div>

            {initGeneratedOnce && (
              <div className="cz-vault-warning-box">
                <ShieldAlert size={16} aria-hidden="true" />
                <p>请务必先将生成的随机主密码备份到离线位置。</p>
              </div>
            )}

            <label className="cz-vault-ack-check">
              <input
                type="checkbox"
                checked={initAckNoRecovery}
                onChange={(e) => setInitAckNoRecovery(e.target.checked)}
              />
              <span>我已记牢主密码，知晓遗忘后无法找回</span>
            </label>

            <div className="cz-vault-gate-actions">
              <button
                type="submit"
                className="cz-btn is-primary cz-vault-add-btn-lg"
                disabled={submittingAuth || !initAckNoRecovery || initPassword.length < 8}
              >
                {submittingAuth ? '正在创建…' : '创建密钥库'}
              </button>
              <button
                type="button"
                className="cz-btn"
                onClick={() => setRestoreOpen(true)}
              >
                <Upload size={14} aria-hidden="true" />
                从备份恢复
              </button>
            </div>
          </form>
        </section>
      ) : !isUnlocked ? (
        /* State 2: Locked Screen */
        <section className="cz-vault-gate-card">
          <div className="cz-vault-gate-icon" aria-hidden="true">
            <Lock size={26} />
          </div>
          <h3>密钥库已锁定</h3>
          <p className="cz-muted-text">
            {status?.lockedReason === 'timeout'
              ? '长时间未操作已自动锁定，输入主密码解锁。'
              : '输入主密码解锁。'}
          </p>

          <form className="cz-vault-auth-form" onSubmit={(e) => void handleUnlockSubmit(e)}>
            <div className="cz-vault-field">
              <label htmlFor="vault-unlock-pwd">主密码</label>
              <div className="cz-vault-pwd-input-wrap">
                <input
                  id="vault-unlock-pwd"
                  type={unlockShowPwd ? 'text' : 'password'}
                  className="cz-input cz-mono-num"
                  autoComplete="current-password"
                  spellCheck={false}
                  autoFocus
                  placeholder="输入主密码"
                  value={unlockPassword}
                  disabled={submittingAuth || rateLimitSeconds > 0}
                  onChange={(e) => setUnlockPassword(e.target.value)}
                  required
                />
                <button
                  type="button"
                  className="cz-vault-eye-btn"
                  aria-label={unlockShowPwd ? '隐藏主密码' : '显示主密码'}
                  onClick={() => setUnlockShowPwd((v) => !v)}
                >
                  {unlockShowPwd ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {rateLimitSeconds > 0 && (
              <div className="cz-inline-toast is-error" role="status">
                密码错误过多，请等待 <strong className="cz-mono-num">{rateLimitSeconds}s</strong> 后重试。
              </div>
            )}

            <div className="cz-vault-gate-actions">
              <button
                type="submit"
                className="cz-btn is-primary cz-vault-add-btn-lg"
                disabled={submittingAuth || !unlockPassword || rateLimitSeconds > 0}
              >
                {submittingAuth ? '正在解锁…' : '解锁密钥库'}
              </button>
              <button
                type="button"
                className="cz-btn"
                onClick={() => setRestoreOpen(true)}
              >
                <Upload size={14} aria-hidden="true" />
                从备份恢复
              </button>
            </div>
          </form>
        </section>
      ) : (
        /* State 3: Unlocked Vault Workspace */
        <>
          <nav className="cz-vault-section-tabs" role="tablist" aria-label="密钥库功能分区">
            <button
              type="button"
              role="tab"
              aria-selected={activeSection === 'entries'}
              className={`cz-vault-section-tab${activeSection === 'entries' ? ' is-active' : ''}`}
              onClick={() => {
                setActiveSection('entries');
                onSectionChange?.('entries');
              }}
            >
              <KeyRound size={15} aria-hidden="true" />
              <span>密钥条目</span>
              <span className="cz-vault-tab-count cz-mono-num">{entries.length}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeSection === 'bills'}
              className={`cz-vault-section-tab${activeSection === 'bills' ? ' is-active' : ''}`}
              onClick={() => {
                setActiveSection('bills');
                onSectionChange?.('bills');
              }}
            >
              <FileSpreadsheet size={15} aria-hidden="true" />
              <span>加密账单</span>
              <span className="cz-vault-tab-count cz-mono-num">{billsSummary.billsCount}</span>
              {billsSummary.allowAiRead && (
                <span className="cz-vault-tab-tag is-ai-on">AI 已授权</span>
              )}
            </button>
          </nav>

          {activeSection === 'bills' && sessionToken ? (
            <VaultBillsPanel
              sessionToken={sessionToken}
              vaultTick={vaultTick}
              onSessionExpiresUpdate={handleBillsSessionExpiresUpdate}
              onStatusSummarySync={syncBillsSummary}
              onToast={showToast}
              onError={handleApiError}
            />
          ) : (
            <>
          <section className="cz-vault-filter-bar" aria-label="筛选与搜索密钥">
            <div className="cz-vault-search-wrap">
              <Search size={15} className="cz-vault-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="cz-input cz-vault-search-input"
                aria-label="筛选密钥条目"
                placeholder="搜索标题或账号…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="cz-filter-pill-row" role="tablist" aria-label="按密钥分类筛选">
              <button
                type="button"
                role="tab"
                aria-selected={categoryFilter === 'all'}
                className={`cz-filter-pill${categoryFilter === 'all' ? ' is-active' : ''}`}
                onClick={() => setCategoryFilter('all')}
              >
                全部 ({entries.length})
              </button>
              {visibleFilterCategories.map((cat) => {
                const meta = CATEGORY_META[cat];
                const Icon = meta.icon;
                const count = countByCategory.get(cat) ?? 0;
                return (
                  <button
                    key={cat}
                    type="button"
                    role="tab"
                    aria-selected={categoryFilter === cat}
                    className={`cz-filter-pill${categoryFilter === cat ? ' is-active' : ''}`}
                    onClick={() => setCategoryFilter(cat)}
                  >
                    <Icon size={13} />
                    <span>{meta.shortLabel}</span>
                    {count > 0 && <span className="cz-mono-num">({count})</span>}
                  </button>
                );
              })}
              <button
                type="button"
                className={`cz-filter-pill${favoriteOnly ? ' is-active' : ''}`}
                aria-pressed={favoriteOnly}
                onClick={() => setFavoriteOnly((v) => !v)}
              >
                <Star size={13} />
                <span>仅看常用</span>
              </button>
            </div>
          </section>

          {filteredEntries.length === 0 ? (
            <section className="cz-vault-empty-card">
              <LockKeyhole size={28} aria-hidden="true" />
              <h3>
                {searchQuery.trim() || favoriteOnly
                  ? '没有匹配的条目'
                  : categoryFilter === 'all'
                    ? '还没有密钥'
                    : `还没有${activeCategoryShortLabel}`}
              </h3>
              <div className="cz-vault-empty-actions">
                <button
                  type="button"
                  className="cz-btn is-primary cz-vault-add-btn-lg"
                  onClick={openCreateModal}
                >
                  <Plus size={18} aria-hidden="true" />
                  <span>{addEntryCtaLabel}</span>
                </button>
                {(searchQuery.trim() || favoriteOnly) && (
                  <button
                    type="button"
                    className="cz-btn"
                    onClick={() => {
                      setSearchQuery('');
                      setFavoriteOnly(false);
                    }}
                  >
                    清空筛选
                  </button>
                )}
              </div>
            </section>
          ) : (
            <>
              <section className="cz-vault-grid" aria-label="密钥列表">
              {filteredEntries.map((entry) => {
                const meta = CATEGORY_META[entry.category];
                const Icon = meta.icon;
                const revealed = revealedMap[entry.id];
                const revealRemaining = revealed
                  ? Math.max(0, Math.ceil((revealed.hideAtMs - nowTickMs) / 1000))
                  : 0;
                const isBusy = busyEntryId === entry.id;
                const isConfirmingDelete = confirmDeleteId === entry.id;

                return (
                  <article key={entry.id} className="cz-vault-entry-card">
                    <div className="cz-vault-entry-head">
                      <div className="cz-vault-entry-title-group">
                        <span className="cz-vault-cat-pill">
                          <Icon size={13} />
                          {meta.shortLabel}
                        </span>
                        <h3 className="cz-vault-entry-title">{entry.title}</h3>
                      </div>
                      <button
                        type="button"
                        className={`cz-vault-star-btn${entry.favorite ? ' is-fav' : ''}`}
                        aria-label={entry.favorite ? '取消常用收藏' : '标记为常用'}
                        aria-pressed={entry.favorite}
                        disabled={isBusy}
                        onClick={() => void handleToggleFavorite(entry)}
                      >
                        <Star size={15} fill={entry.favorite ? 'currentColor' : 'none'} />
                      </button>
                    </div>

                    {(entry.username || entry.serviceUrl) && (
                      <div className="cz-vault-entry-meta">
                        {entry.username && (
                          <div className="cz-vault-meta-row">
                            <span className="cz-muted-text">账号 / ID</span>
                            <code className="cz-mono-num">{entry.username}</code>
                            <button
                              type="button"
                              className="cz-vault-mini-copy"
                              aria-label={`复制账号 ${entry.username}`}
                              onClick={async () => {
                                if (await copySecretToClipboard(entry.username!)) {
                                  showToast('已复制账号');
                                }
                              }}
                            >
                              <Copy size={12} />
                            </button>
                          </div>
                        )}
                        {entry.serviceUrl && (
                          <div className="cz-vault-meta-row">
                            <span className="cz-muted-text">服务 / 地址</span>
                            <span className="cz-vault-url-text">{entry.serviceUrl}</span>
                          </div>
                        )}
                      </div>
                    )}

                    <div className={`cz-vault-secret-box${revealed ? ' is-revealed' : ''}`}>
                      {revealed ? (
                        <>
                          <pre className="cz-vault-secret-plain cz-mono-num">
                            {revealed.secretValue}
                          </pre>
                          <div className="cz-vault-reveal-hint cz-mono-num">
                            {revealRemaining}s 后自动隐藏
                          </div>
                          {revealed.notes && (
                            <div className="cz-vault-revealed-notes">
                              <strong>备注：</strong>
                              <span>{revealed.notes}</span>
                            </div>
                          )}
                        </>
                      ) : (
                        <code className="cz-vault-secret-masked cz-mono-num">
                          {entry.maskedPreview}
                        </code>
                      )}
                    </div>

                    {entry.tags.length > 0 && (
                      <div className="cz-vault-tags-row">
                        {entry.tags.map((tag) => (
                          <span key={tag} className="cz-hero-tag">
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}

                    <div className="cz-vault-entry-foot">
                      <span className="cz-muted-text cz-mono-num">
                        更新于 {formatDateCompact(entry.updatedAt)}
                      </span>
                      <div className="cz-vault-entry-actions">
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact"
                          disabled={isBusy}
                          onClick={() => void handleToggleReveal(entry.id)}
                        >
                          {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
                          {revealed ? '隐藏' : '显示'}
                        </button>
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact is-primary"
                          disabled={isBusy}
                          onClick={() => void handleCopyEntrySecret(entry)}
                        >
                          <Copy size={13} />
                          复制
                        </button>
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact"
                          aria-label={`编辑 ${entry.title}`}
                          disabled={isBusy}
                          onClick={() => void openEditModal(entry)}
                        >
                          <Pencil size={13} />
                        </button>
                        {isConfirmingDelete ? (
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact cz-btn-danger"
                            disabled={isBusy}
                            onClick={() => void handleDeleteEntry(entry.id)}
                          >
                            确认删除
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="cz-btn cz-btn-compact"
                            aria-label={`删除 ${entry.title}`}
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(entry.id)}
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
              </section>

              <div className="cz-vault-bottom-add">
                <button
                  type="button"
                  className="cz-btn is-primary cz-vault-add-btn-lg"
                  onClick={openCreateModal}
                >
                  <Plus size={18} aria-hidden="true" />
                  <span>{addEntryCtaLabel}</span>
                </button>
              </div>
            </>
          )}
            </>
          )}
        </>
      )}

      {/* Modal 1: Add / Edit Secret Entry */}
      {entryModalOpen && (
        <div
          className="cz-backdrop is-center rail-popup"
          role="dialog"
          aria-modal="true"
          aria-label={editingEntry ? '编辑加密密钥' : '新增加密密钥'}
          onClick={() => !savingEntry && setEntryModalOpen(false)}
        >
          <div className="cz-modal cz-shell-modal cz-vault-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cz-panel-header">
              <div>
                <h2 className="cz-cabin-title">
                  {editingEntry
                    ? `编辑${formCategory === 'api-key' ? ' API Key' : CATEGORY_META[formCategory].shortLabel}`
                    : `新增${formCategory === 'api-key' ? ' API Key' : CATEGORY_META[formCategory].shortLabel}`}
                </h2>
              </div>
              <button
                type="button"
                className="cz-btn cz-close-btn"
                aria-label="关闭密钥编辑窗口"
                disabled={savingEntry}
                onClick={() => setEntryModalOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            <form className="cz-panel-body cz-vault-modal-form" onSubmit={(e) => void handleSaveEntry(e)}>
              <div className="cz-vault-type-switch" role="radiogroup" aria-label="类型">
                {modalCategories.map((cat) => {
                  const meta = CATEGORY_META[cat];
                  const Icon = meta.icon;
                  const active = formCategory === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`cz-vault-type-option${active ? ' is-active' : ''}`}
                      onClick={() => setFormCategory(cat)}
                    >
                      <Icon size={15} />
                      <span>{meta.shortLabel}</span>
                    </button>
                  );
                })}
              </div>

              <div className="cz-vault-field">
                <label htmlFor="vault-entry-title">标题 *</label>
                <input
                  id="vault-entry-title"
                  type="text"
                  className="cz-input"
                  maxLength={120}
                  placeholder={
                    formCategory === 'password'
                      ? '如：GitHub / 阿里云 / 邮箱'
                      : '如：OpenAI API Key / DeepSeek'
                  }
                  value={formTitle}
                  onChange={(e) => setFormTitle(e.target.value)}
                  required
                />
              </div>

              {formCategory === 'password' && (
                <div className="cz-vault-field">
                  <label htmlFor="vault-entry-user">账号 *</label>
                  <input
                    id="vault-entry-user"
                    type="text"
                    className="cz-input"
                    maxLength={200}
                    placeholder="邮箱、手机号或用户名"
                    value={formUsername}
                    onChange={(e) => setFormUsername(e.target.value)}
                    required
                  />
                </div>
              )}

              <div className="cz-vault-field">
                <div className="cz-vault-field-head">
                  <label htmlFor="vault-entry-secret">
                    {formCategory === 'password' ? '密码' : '内容'}{' '}
                    {editingEntry ? '（留空则保留原内容）' : '*'}
                  </label>
                  <div className="cz-vault-inline-tools">
                    {formCategory === 'password' && (
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact"
                        onClick={() => {
                          setFormSecret(generateCryptographicSecret(20));
                          setFormSecretVisible(true);
                        }}
                      >
                        <RefreshCw size={12} aria-hidden="true" />
                        生成强密码
                      </button>
                    )}
                    {!CATEGORY_META[formCategory].multiline && (
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact"
                        onClick={() => setFormSecretVisible((v) => !v)}
                      >
                        {formSecretVisible ? '隐藏' : '显示'}
                      </button>
                    )}
                  </div>
                </div>
                {CATEGORY_META[formCategory].multiline ? (
                  <textarea
                    id="vault-entry-secret"
                    className="cz-textarea cz-mono-num"
                    rows={5}
                    spellCheck={false}
                    placeholder={editingEntry ? '留空保留原内容' : '粘贴密钥内容…'}
                    value={formSecret}
                    onChange={(e) => setFormSecret(e.target.value)}
                    required={!editingEntry}
                  />
                ) : (
                  <input
                    id="vault-entry-secret"
                    type={formSecretVisible ? 'text' : 'password'}
                    className="cz-input cz-mono-num"
                    autoComplete="new-password"
                    spellCheck={false}
                    placeholder={
                      editingEntry
                        ? '留空保留原内容'
                        : formCategory === 'password'
                          ? '输入或粘贴密码'
                          : '粘贴 API Key'
                    }
                    value={formSecret}
                    onChange={(e) => setFormSecret(e.target.value)}
                    required={!editingEntry}
                  />
                )}
              </div>

              <div className="cz-vault-optional-block">
                <button
                  type="button"
                  className={`cz-vault-optional-toggle${formNotesOpen ? ' is-open' : ''}`}
                  aria-expanded={formNotesOpen}
                  onClick={() => setFormNotesOpen((v) => !v)}
                >
                  <ChevronRight size={15} className="cz-vault-optional-chevron" aria-hidden="true" />
                  <span>备注（可选）</span>
                  {hasNoteContent ? (
                    <span className="cz-vault-optional-count">已填写</span>
                  ) : (
                    <span className="cz-vault-optional-hint">可填网址或说明</span>
                  )}
                </button>

                {formNotesOpen && (
                  <div className="cz-vault-optional-body">
                    <div className="cz-vault-field">
                      <textarea
                        id="vault-entry-notes"
                        aria-label="备注"
                        className="cz-textarea"
                        rows={3}
                        maxLength={4000}
                        placeholder="可填写登录网址、用途说明或备忘"
                        value={formNotes}
                        onChange={(e) => setFormNotes(e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="cz-shell-modal-actions">
                <button
                  type="button"
                  className="cz-btn"
                  disabled={savingEntry}
                  onClick={() => setEntryModalOpen(false)}
                >
                  取消
                </button>
                <button type="submit" className="cz-btn is-primary" disabled={savingEntry}>
                  {savingEntry ? '保存中…' : editingEntry ? '保存更改' : '加密保存'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 2: Change Master Password */}
      {changePwdOpen && (
        <div
          className="cz-backdrop is-center rail-popup"
          role="dialog"
          aria-modal="true"
          aria-label="修改密钥库主密码"
          onClick={() => !changingPwd && setChangePwdOpen(false)}
        >
          <div className="cz-modal cz-shell-modal cz-vault-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cz-panel-header">
              <div>
                <h2 className="cz-cabin-title">修改主密码</h2>
              </div>
              <button
                type="button"
                className="cz-btn cz-close-btn"
                aria-label="关闭修改主密码窗口"
                disabled={changingPwd}
                onClick={() => setChangePwdOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            <form
              className="cz-panel-body cz-vault-modal-form"
              onSubmit={(e) => void handleChangePasswordSubmit(e)}
            >
              <div className="cz-vault-field">
                <label htmlFor="vault-cur-pwd">当前主密码</label>
                <input
                  id="vault-cur-pwd"
                  type={showChangePwds ? 'text' : 'password'}
                  className="cz-input cz-mono-num"
                  autoComplete="current-password"
                  value={currentPwd}
                  onChange={(e) => setCurrentPwd(e.target.value)}
                  required
                />
              </div>
              <div className="cz-vault-field">
                <div className="cz-vault-field-head">
                  <label htmlFor="vault-new-pwd">新主密码（至少 8 位）</label>
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    onClick={() => handleGenerateMasterKey('change')}
                  >
                    <Sparkles size={13} aria-hidden="true" />
                    生成高强度随机主密钥
                  </button>
                </div>
                <input
                  id="vault-new-pwd"
                  type={showChangePwds ? 'text' : 'password'}
                  className="cz-input cz-mono-num"
                  autoComplete="new-password"
                  value={nextPwd}
                  onChange={(e) => setNextPwd(e.target.value)}
                  required
                />
                <div className="cz-vault-strength-row">
                  <div className={`cz-vault-strength-bar ${nextPwdStrength.className}`}>
                    <span style={{ width: `${(nextPwdStrength.score / 4) * 100}%` }} />
                  </div>
                  <span className="cz-muted-text">强度：{nextPwdStrength.label}</span>
                </div>
              </div>
              <div className="cz-vault-field">
                <label htmlFor="vault-new-pwd-confirm">确认新主密码</label>
                <input
                  id="vault-new-pwd-confirm"
                  type={showChangePwds ? 'text' : 'password'}
                  className="cz-input cz-mono-num"
                  autoComplete="new-password"
                  value={nextPwdConfirm}
                  onChange={(e) => setNextPwdConfirm(e.target.value)}
                  required
                />
              </div>
              <label className="cz-vault-ack-check">
                <input
                  type="checkbox"
                  checked={showChangePwds}
                  onChange={(e) => setShowChangePwds(e.target.checked)}
                />
                <span>显示密码便于核对</span>
              </label>

              <div className="cz-shell-modal-actions">
                <button
                  type="button"
                  className="cz-btn"
                  disabled={changingPwd}
                  onClick={() => setChangePwdOpen(false)}
                >
                  取消
                </button>
                <button type="submit" className="cz-btn is-primary" disabled={changingPwd}>
                  {changingPwd ? '正在重新加密…' : '确认更换主密码'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 3: Restore Encrypted Backup */}
      {restoreOpen && (
        <div
          className="cz-backdrop is-center rail-popup"
          role="dialog"
          aria-modal="true"
          aria-label="从加密备份恢复密钥库"
          onClick={() => !restoring && setRestoreOpen(false)}
        >
          <div className="cz-modal cz-shell-modal cz-vault-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cz-panel-header">
              <div>
                <h2 className="cz-cabin-title">从备份恢复</h2>
              </div>
              <button
                type="button"
                className="cz-btn cz-close-btn"
                aria-label="关闭恢复备份窗口"
                disabled={restoring}
                onClick={() => setRestoreOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            <form
              className="cz-panel-body cz-vault-modal-form"
              onSubmit={(e) => void handleRestoreSubmit(e)}
            >
              <div className="cz-vault-field">
                <label htmlFor="vault-restore-file">选择 .vault.enc.json 加密备份文件</label>
                <input
                  id="vault-restore-file"
                  type="file"
                  accept=".json,.vault.enc.json,application/json"
                  className="cz-input"
                  onChange={(e) => void handleRestoreFileChange(e)}
                  required
                />
                {restoreFileName && (
                  <span className="cz-muted-text">已载入加密文件：{restoreFileName}</span>
                )}
              </div>

              <div className="cz-vault-field">
                <label htmlFor="vault-restore-pwd">备份文件对应的主密码</label>
                <input
                  id="vault-restore-pwd"
                  type="password"
                  className="cz-input cz-mono-num"
                  autoComplete="off"
                  placeholder="系统将先在内存中校验解密，确认无误后再写入本机"
                  value={restorePassword}
                  onChange={(e) => setRestorePassword(e.target.value)}
                  required
                />
              </div>

              {status?.initialized && (
                <label className="cz-vault-ack-check">
                  <input
                    type="checkbox"
                    checked={restoreOverwrite}
                    onChange={(e) => setRestoreOverwrite(e.target.checked)}
                    required
                  />
                  <span>确认使用此备份覆盖当前本机密钥库文件</span>
                </label>
              )}

              <div className="cz-shell-modal-actions">
                <button
                  type="button"
                  className="cz-btn"
                  disabled={restoring}
                  onClick={() => setRestoreOpen(false)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="cz-btn is-primary"
                  disabled={
                    restoring ||
                    !restoreEnvelope ||
                    !restorePassword ||
                    Boolean(status?.initialized && !restoreOverwrite)
                  }
                >
                  {restoring ? '正在校验解密并恢复…' : '验证并恢复密钥库'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 4: Export Plaintext Secrets (High-Risk with Mandatory Master Password Re-verification) */}
      {plaintextExportOpen && (
        <div
          className="cz-backdrop is-center rail-popup"
          role="dialog"
          aria-modal="true"
          aria-label="导出明文密码（高危操作）"
          onClick={closePlaintextExportModal}
        >
          <div className="cz-modal cz-shell-modal cz-vault-modal is-plaintext-export" onClick={(e) => e.stopPropagation()}>
            <div className="cz-panel-header">
              <div>
                <div className="cz-section-mini-label cz-vault-danger-label">
                  HIGH RISK · PLAINTEXT EXPORT
                </div>
                <h2 className="cz-cabin-title">导出明文密码（高危操作）</h2>
              </div>
              <button
                type="button"
                className="cz-btn cz-close-btn"
                aria-label="关闭导出明文窗口"
                disabled={exportingPlaintext}
                onClick={closePlaintextExportModal}
              >
                <X size={16} />
              </button>
            </div>

            <form
              className="cz-panel-body cz-vault-modal-form"
              onSubmit={(e) => void handleExportPlaintextSubmit(e)}
            >
              <div className="cz-vault-danger-box" role="alert">
                <ShieldAlert size={20} aria-hidden="true" />
                <div>
                  <strong>高危安全提醒：即将导出未加密的明文密码文件</strong>
                  <ul>
                    <li>
                      导出文件<strong>没有任何加密保护</strong>，包含当前密钥库全部{' '}
                      <strong className="cz-mono-num">{entries.length}</strong>{' '}
                      条密钥、账号密码、SSH 私钥与私密备注明文，任何人或程序打开即可直接读取。
                    </li>
                    <li>
                      <strong>严禁</strong>保存到 <code>my-space/</code>、Obsidian / 本地笔记目录、iCloud / 网盘云同步文件夹或任何 AI 助手可访问路径。
                    </li>
                    <li>
                      仅建议用于离线纸质抄录或临时迁移；<strong>使用后请立即永久删除该文件并清空废纸篓</strong>。
                    </li>
                    <li>
                      若只需日常备份本工作台，强烈建议改用安全的「导出加密备份（<code>.vault.enc.json</code>）」。
                    </li>
                  </ul>
                </div>
              </div>

              <div className="cz-vault-field">
                <label>选择明文导出格式</label>
                <div className="cz-vault-format-grid" role="radiogroup" aria-label="明文导出格式">
                  {PLAINTEXT_EXPORT_FORMATS.map((opt) => (
                    <label
                      key={opt.id}
                      className={`cz-vault-format-option${plaintextFormat === opt.id ? ' is-selected' : ''}`}
                    >
                      <input
                        type="radio"
                        name="vault-plaintext-format"
                        value={opt.id}
                        checked={plaintextFormat === opt.id}
                        onChange={() => setPlaintextFormat(opt.id)}
                      />
                      <div>
                        <strong>
                          {opt.label} <code className="cz-mono-num">{opt.ext}</code>
                        </strong>
                        <span>{opt.desc}</span>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              <div className="cz-vault-field">
                <label htmlFor="vault-plaintext-pwd">确认锁定密码（主密码） *</label>
                <div className="cz-vault-pwd-input-wrap">
                  <input
                    id="vault-plaintext-pwd"
                    type={plaintextShowPwd ? 'text' : 'password'}
                    className="cz-input cz-mono-num"
                    autoComplete="current-password"
                    spellCheck={false}
                    autoFocus
                    placeholder="请重新输入当前主密码，验证通过后才会导出明文"
                    value={plaintextPassword}
                    disabled={exportingPlaintext || rateLimitSeconds > 0}
                    onChange={(e) => {
                      setPlaintextPassword(e.target.value);
                      if (plaintextError) setPlaintextError(null);
                    }}
                    required
                  />
                  <button
                    type="button"
                    className="cz-vault-eye-btn"
                    aria-label={plaintextShowPwd ? '隐藏主密码' : '显示主密码'}
                    onClick={() => setPlaintextShowPwd((v) => !v)}
                  >
                    {plaintextShowPwd ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              {plaintextError && (
                <div className="cz-inline-toast is-error" role="alert">
                  <span>{plaintextError}</span>
                </div>
              )}

              {rateLimitSeconds > 0 && (
                <div className="cz-inline-toast is-error" role="status">
                  主密码连续错误过多，请等待 <strong className="cz-mono-num">{rateLimitSeconds}s</strong> 后再试。
                </div>
              )}

              <label className="cz-vault-ack-check cz-vault-ack-danger">
                <input
                  id="vault-plaintext-ack"
                  type="checkbox"
                  checked={plaintextAckRisk}
                  onChange={(e) => {
                    setPlaintextAckRisk(e.target.checked);
                    if (plaintextError) setPlaintextError(null);
                  }}
                />
                <span>
                  我已明确知晓导出的文件为<strong>未加密明文</strong>，承诺不存入云同步或 AI 可访问目录，并在使用后立即彻底删除
                </span>
              </label>

              <div className="cz-shell-modal-actions">
                <button
                  type="button"
                  className="cz-btn"
                  disabled={exportingPlaintext}
                  onClick={closePlaintextExportModal}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="cz-btn"
                  disabled={exportingPlaintext}
                  onClick={() => {
                    closePlaintextExportModal();
                    void handleExportBackup();
                  }}
                >
                  <Download size={14} aria-hidden="true" />
                  改用加密备份
                </button>
                <button
                  type="submit"
                  className="cz-btn cz-btn-danger-solid"
                  disabled={
                    exportingPlaintext ||
                    !plaintextAckRisk ||
                    !plaintextPassword ||
                    rateLimitSeconds > 0
                  }
                >
                  <ShieldAlert size={14} aria-hidden="true" />
                  {exportingPlaintext ? '正在校验主密码并导出…' : '确认密码并导出明文'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </main>
  );
};
