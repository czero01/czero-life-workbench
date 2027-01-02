import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Copy,
  Download,
  Eye,
  EyeOff,
  FileKey2,
  KeyRound,
  LockKeyhole,
  Pencil,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Star,
  StickyNote,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import {
  VaultApiError,
  copySecretToClipboard,
  createVaultEntry,
  deleteVaultEntry,
  exportVaultBackup,
  exportVaultPlaintext,
  listVaultEntries,
  restoreVaultBackup,
  revealVaultEntry,
  updateVaultEntry,
  type VaultCategory,
  type VaultEntrySummary,
  type VaultPlaintextExportFormat,
  type VaultUnlockResponse
} from '../hooks/useVaultApi.js';
import {
  MasterPasswordChangeModal,
  MasterPasswordGate,
  MasterPasswordHeaderActions,
  formatCountdown,
  useMasterPasswordSession
} from './encrypted-auth/index.js';
import { subscribePluginQuickAction } from '../utils/pluginQuickAction.js';

export interface VaultCabinProps {
  /** Shared in-memory-only master-password session token owned by App React state. */
  sessionToken: string | null;
  vaultTick?: number;
  variant?: 'cabin' | 'drawer';
  isActive?: boolean;
  onSessionTokenChange: (token: string | null) => void;
}

const CATEGORY_META: Record<
  VaultCategory,
  { label: string; shortLabel: string; icon: React.ComponentType<{ size?: number }>; multiline?: boolean }
> = {
  'api-key': { label: 'API Key', shortLabel: 'API Key', icon: KeyRound },
  password: { label: '账号密码', shortLabel: '账号密码', icon: LockKeyhole },
  token: { label: 'Token / 令牌', shortLabel: 'Token', icon: ShieldCheck },
  'ssh-cert': { label: 'SSH / 证书', shortLabel: 'SSH / 证书', icon: FileKey2, multiline: true },
  'recovery-note': { label: '自定义', shortLabel: '自定义', icon: StickyNote, multiline: true }
};

const PRIMARY_CATEGORIES: readonly VaultCategory[] = ['password', 'api-key', 'recovery-note'];
const LEGACY_CATEGORIES: readonly VaultCategory[] = ['token', 'ssh-cert'];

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

function formatDateCompact(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}

/** Let Grid place cards in reading order, reserving only the rows each card needs. */
function useVaultMasonry(entries: VaultEntrySummary[]) {
  const gridRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver((changes) => {
      const style = getComputedStyle(grid);
      const row = parseFloat(style.getPropertyValue('--vault-row'));
      const gap = parseFloat(style.columnGap);
      if (!(row > 0) || !Number.isFinite(gap)) return;
      for (const change of changes) {
        const card = change.target as HTMLElement;
        const height = change.borderBoxSize?.[0]?.blockSize ?? card.offsetHeight;
        card.style.setProperty('--vault-span', String(Math.ceil((height + gap) / row)));
      }
      if (!grid.hasAttribute('data-masonry')) grid.setAttribute('data-masonry', '');
    });
    for (const card of grid.children) observer.observe(card, { box: 'border-box' });
    return () => observer.disconnect();
  }, [entries]);

  return gridRef;
}

export const VaultCabin: React.FC<VaultCabinProps> = ({
  sessionToken,
  vaultTick = 0,
  variant = 'cabin',
  isActive = true,
  onSessionTokenChange
}) => {
  // Unlocked entries & filters
  const [entries, setEntries] = useState<VaultEntrySummary[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<VaultCategory | 'all'>('all');
  const [favoriteOnly, setFavoriteOnly] = useState(false);

  // Unlocked previews use plaintext until hidden via the header switch.
  const [allSecretsHidden, setAllSecretsHidden] = useState(false);
  const [busyEntryId, setBusyEntryId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const hydrateSeqRef = useRef(0);
  const hydrateInFlightIdsRef = useRef<Set<string>>(new Set());
  const hydrateAttemptedIdsRef = useRef<Set<string>>(new Set());

  // Add / Edit entry modal
  const [entryModalOpen, setEntryModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<VaultEntrySummary | null>(null);
  const [formTitle, setFormTitle] = useState('');
  const [formCategory, setFormCategory] = useState<VaultCategory>('password');
  const [formSecret, setFormSecret] = useState('');
  const [formUsername, setFormUsername] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [loadingEditEntry, setLoadingEditEntry] = useState(false);
  const [editRevealFailed, setEditRevealFailed] = useState(false);
  const [savingEntry, setSavingEntry] = useState(false);
  const editRevealSeqRef = useRef(0);
  const editSecretDirtyRef = useRef(false);
  const editNotesDirtyRef = useRef(false);

  // Shared master-password change modal
  const [changePwdOpen, setChangePwdOpen] = useState(false);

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

  const clearEphemeralSecrets = useCallback(() => {
    editRevealSeqRef.current += 1;
    hydrateSeqRef.current += 1;
    hydrateInFlightIdsRef.current.clear();
    hydrateAttemptedIdsRef.current.clear();
    setEntries([]);
    setAllSecretsHidden(false);
    setEditingEntry(null);
    setFormSecret('');
    setFormNotes('');
    setLoadingEditEntry(false);
    setEditRevealFailed(false);
    setRestorePassword('');
    setPlaintextPassword('');
    setPlaintextAckRisk(false);
    setPlaintextShowPwd(false);
    setPlaintextError(null);
    setPlaintextExportOpen(false);
    setEntryModalOpen(false);
    setChangePwdOpen(false);
  }, []);

  // Immediately wipe any loaded plaintext secrets when user switches away from Vault cabin
  useEffect(() => {
    return () => {
      hydrateSeqRef.current += 1;
      hydrateInFlightIdsRef.current.clear();
      hydrateAttemptedIdsRef.current.clear();
      setEntries([]);
    };
  }, []);

  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;

  const sessionRefExpiresUpdate = useCallback(async (_status: unknown, activeToken: string | null) => {
    if (!activeToken || !isActiveRef.current) return;
    hydrateSeqRef.current += 1;
    hydrateInFlightIdsRef.current.clear();
    hydrateAttemptedIdsRef.current.clear();
    const list = await listVaultEntries(activeToken, { includeSecrets: true });
    if (!isActiveRef.current) return;
    setEntries(list.entries);
  }, []);

  const session = useMasterPasswordSession({
    sessionToken,
    vaultTick,
    hasExtraTimers: false,
    onSessionTokenChange,
    onStatusLoaded: sessionRefExpiresUpdate,
    onLockedCleanup: clearEphemeralSecrets
  });

  // Preserve security invariant when kept-alive VaultCabin becomes inactive:
  // wipe loaded plaintext secrets from DOM/memory while retaining non-sensitive filter state,
  // and transparently re-hydrate on return if the session is still unlocked.
  const wasActiveRef = useRef(isActive);
  useEffect(() => {
    const prevActive = wasActiveRef.current;
    wasActiveRef.current = isActive;
    if (prevActive && !isActive) {
      hydrateSeqRef.current += 1;
      hydrateInFlightIdsRef.current.clear();
      hydrateAttemptedIdsRef.current.clear();
      setEntries([]);
      setFormSecret('');
      setFormNotes('');
      setRestorePassword('');
      setPlaintextPassword('');
    } else if (!prevActive && isActive && sessionToken) {
      void sessionRefExpiresUpdate(null, sessionToken).catch((err) => {
        session.handleApiError(err);
      });
    }
  }, [isActive, sessionToken, sessionRefExpiresUpdate, session.handleApiError]);

  // Fallback hydration: if the running backend hasn't restarted to support `?includeSecrets=true`
  // or Vite HMR kept stale entries without inline secrets, transparently hydrate via `/reveal`.
  const hydrateMissingSecrets = useCallback(
    async (activeToken: string, candidateEntries: VaultEntrySummary[]) => {
      const toFetch = candidateEntries.filter(
        (item) =>
          item.secretValue === undefined &&
          !hydrateInFlightIdsRef.current.has(item.id) &&
          !hydrateAttemptedIdsRef.current.has(item.id)
      );
      if (toFetch.length === 0) return;

      const seq = hydrateSeqRef.current;
      for (const item of toFetch) {
        hydrateInFlightIdsRef.current.add(item.id);
      }

      const BATCH_SIZE = 8;
      let latestExpiresAt: string | null = null;

      try {
        for (let i = 0; i < toFetch.length; i += BATCH_SIZE) {
          if (hydrateSeqRef.current !== seq) return;
          const batch = toFetch.slice(i, i + BATCH_SIZE);
          const resolved = new Map<string, { secretValue: string; notes?: string }>();
          let authError: VaultApiError | null = null;

          await Promise.all(
            batch.map(async (item) => {
              try {
                const res = await revealVaultEntry(activeToken, item.id);
                resolved.set(item.id, {
                  secretValue: res.secretValue,
                  ...(res.notes !== undefined ? { notes: res.notes } : {})
                });
                if (res.expiresAt) {
                  latestExpiresAt = res.expiresAt;
                }
              } catch (err) {
                if (
                  err instanceof VaultApiError &&
                  (err.code === 'VAULT_LOCKED' || err.code === 'INVALID_SESSION')
                ) {
                  authError = err;
                }
              } finally {
                hydrateAttemptedIdsRef.current.add(item.id);
                hydrateInFlightIdsRef.current.delete(item.id);
              }
            })
          );

          if (hydrateSeqRef.current !== seq) return;
          if (authError) {
            session.handleApiError(authError);
            return;
          }
          if (resolved.size > 0) {
            setEntries((prev) =>
              prev.map((item) => {
                const hit = resolved.get(item.id);
                if (!hit) return item;
                return {
                  ...item,
                  secretValue: hit.secretValue,
                  ...(hit.notes !== undefined ? { notes: hit.notes } : {})
                };
              })
            );
          }
        }

        if (hydrateSeqRef.current === seq && latestExpiresAt) {
          session.updateExpiresAtIso(latestExpiresAt);
        }
      } finally {
        for (const item of toFetch) {
          hydrateInFlightIdsRef.current.delete(item.id);
        }
      }
    },
    [session.handleApiError, session.updateExpiresAtIso]
  );

  useEffect(() => {
    if (!isActive || !session.isUnlocked || !sessionToken || allSecretsHidden) return;
    const hasMissing = entries.some(
      (item) =>
        item.secretValue === undefined &&
        !hydrateInFlightIdsRef.current.has(item.id) &&
        !hydrateAttemptedIdsRef.current.has(item.id)
    );
    if (!hasMissing) return;
    void hydrateMissingSecrets(sessionToken, entries);
  }, [isActive, session.isUnlocked, sessionToken, allSecretsHidden, entries, hydrateMissingSecrets]);

  const handleToggleAllSecretsHidden = useCallback(() => {
    const nextHidden = !allSecretsHidden;
    setAllSecretsHidden(nextHidden);
    if (!nextHidden && sessionToken) {
      hydrateAttemptedIdsRef.current.clear();
      const hasMissing = entries.some((item) => item.secretValue === undefined);
      if (hasMissing) {
        void hydrateMissingSecrets(sessionToken, entries);
      }
    }
  }, [allSecretsHidden, sessionToken, entries, hydrateMissingSecrets]);

  const handleInitialized = useCallback(
    (res: VaultUnlockResponse) => {
      hydrateSeqRef.current += 1;
      hydrateInFlightIdsRef.current.clear();
      hydrateAttemptedIdsRef.current.clear();
      session.applyUnlockSuccess(res, { entryCount: 0 });
      setEntries([]);
      setAllSecretsHidden(false);
      session.showToast('本地加密密钥库已创建并解锁（与记账本共用主密码）');
    },
    [session]
  );

  const handleUnlocked = useCallback(
    async (res: VaultUnlockResponse) => {
      hydrateSeqRef.current += 1;
      hydrateInFlightIdsRef.current.clear();
      hydrateAttemptedIdsRef.current.clear();
      const list = await listVaultEntries(res.sessionToken, { includeSecrets: true });
      setEntries(list.entries);
      setAllSecretsHidden(false);
      session.applyUnlockSuccess(res, { entryCount: list.entries.length });
      if (list.expiresAt) {
        session.updateExpiresAtIso(list.expiresAt);
      }
      session.showToast('密钥库已解锁');
    },
    [session]
  );

  const handlePasswordChanged = useCallback(
    (res: VaultUnlockResponse) => {
      session.applyUnlockSuccess(res, { entryCount: entries.length });
    },
    [session, entries.length]
  );

  const closeEntryModal = useCallback(() => {
    if (savingEntry) return;
    editRevealSeqRef.current += 1;
    setEntryModalOpen(false);
    setEditingEntry(null);
    setFormSecret('');
    setFormNotes('');
    setLoadingEditEntry(false);
    setEditRevealFailed(false);
  }, [savingEntry]);

  const openCreateModal = () => {
    editRevealSeqRef.current += 1;
    editSecretDirtyRef.current = false;
    editNotesDirtyRef.current = false;
    setEditingEntry(null);
    setFormTitle('');
    setFormCategory(
      categoryFilter === 'api-key' || categoryFilter === 'recovery-note'
        ? categoryFilter
        : 'password'
    );
    setFormSecret('');
    setFormUsername('');
    setFormNotes('');
    setLoadingEditEntry(false);
    setEditRevealFailed(false);
    setEntryModalOpen(true);
  };

  const openEditModal = async (entry: VaultEntrySummary) => {
    const reqSeq = ++editRevealSeqRef.current;
    editSecretDirtyRef.current = false;
    editNotesDirtyRef.current = false;

    const hasInlineSecret = entry.secretValue !== undefined;
    setEditingEntry(entry);
    setFormTitle(entry.title);
    setFormCategory(entry.category);
    setFormSecret(entry.secretValue ?? '');
    setFormUsername(entry.username ?? '');
    setFormNotes(entry.notes ?? '');
    setEditRevealFailed(false);
    setLoadingEditEntry(!hasInlineSecret && Boolean(sessionToken));
    setEntryModalOpen(true);

    if (!hasInlineSecret && sessionToken) {
      try {
        const revealed = await revealVaultEntry(sessionToken, entry.id);
        if (editRevealSeqRef.current !== reqSeq) return;
        if (!editSecretDirtyRef.current) {
          setFormSecret(revealed.secretValue);
        }
        if (!editNotesDirtyRef.current) {
          setFormNotes(revealed.notes ?? '');
        }
        session.updateExpiresAtIso(revealed.expiresAt);
      } catch (err) {
        if (editRevealSeqRef.current !== reqSeq) return;
        setEditRevealFailed(true);
        session.handleApiError(err);
      } finally {
        if (editRevealSeqRef.current === reqSeq) {
          setLoadingEditEntry(false);
        }
      }
    }
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionToken || savingEntry || loadingEditEntry) return;
    session.setErrorMsg(null);

    const trimmedTitle = formTitle.trim();
    if (!trimmedTitle) {
      session.setErrorMsg('请填写标题。');
      return;
    }
    if (formCategory === 'password' && !formUsername.trim()) {
      session.setErrorMsg('请填写账号。');
      return;
    }
    if ((!editingEntry || !editRevealFailed) && !formSecret) {
      session.setErrorMsg(formCategory === 'password' ? '请填写密码。' : '请填写内容。');
      return;
    }

    setSavingEntry(true);
    try {
      if (editingEntry) {
        const shouldPatchNotes = !editRevealFailed || editNotesDirtyRef.current;
        const nextNotes = shouldPatchNotes
          ? formNotes.trim()
            ? formNotes
            : undefined
          : editingEntry.notes;
        const res = await updateVaultEntry(sessionToken, editingEntry.id, {
          title: trimmedTitle,
          category: formCategory,
          ...(formSecret ? { secretValue: formSecret } : {}),
          ...(formCategory === 'password' ? { username: formUsername.trim() } : {}),
          ...(shouldPatchNotes ? { notes: nextNotes ?? null } : {})
        });
        const nextSecretValue = formSecret || editingEntry.secretValue;
        setEntries((prev) =>
          prev.map((item) =>
            item.id === editingEntry.id
              ? {
                  ...res.entry,
                  ...(nextSecretValue !== undefined ? { secretValue: nextSecretValue } : {}),
                  ...(nextNotes !== undefined ? { notes: nextNotes } : {})
                }
              : item
          )
        );
        session.updateExpiresAtIso(res.expiresAt);
        session.showToast('密钥已重新加密保存（新盐值 + 新 IV）');
      } else {
        const createdNotes =
          formCategory !== 'recovery-note' && formNotes.trim() ? formNotes : undefined;
        const res = await createVaultEntry(sessionToken, {
          title: trimmedTitle,
          category: formCategory,
          secretValue: formSecret,
          username: formCategory === 'password' ? formUsername.trim() : undefined,
          notes: createdNotes
        });
        setEntries((prev) => [
          {
            ...res.entry,
            secretValue: formSecret,
            ...(createdNotes !== undefined ? { notes: createdNotes } : {})
          },
          ...prev
        ]);
        session.updateExpiresAtIso(res.expiresAt);
        session.showToast('已加密存入本地密钥库');
      }
      editRevealSeqRef.current += 1;
      setEditingEntry(null);
      setFormSecret('');
      setFormNotes('');
      setLoadingEditEntry(false);
      setEditRevealFailed(false);
      setEntryModalOpen(false);
    } catch (err) {
      session.handleApiError(err);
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
      setEntries((prev) =>
        prev.map((it) =>
          it.id === entry.id
            ? {
                ...res.entry,
                ...(it.secretValue !== undefined ? { secretValue: it.secretValue } : {}),
                ...(it.notes !== undefined ? { notes: it.notes } : {})
              }
            : it
        )
      );
      session.updateExpiresAtIso(res.expiresAt);
    } catch (err) {
      session.handleApiError(err);
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleCopyEntrySecret = async (entry: VaultEntrySummary) => {
    if (!sessionToken) return;
    setBusyEntryId(entry.id);
    session.setErrorMsg(null);
    try {
      let secretText = entry.secretValue;
      if (secretText === undefined) {
        const res = await revealVaultEntry(sessionToken, entry.id);
        secretText = res.secretValue;
        session.updateExpiresAtIso(res.expiresAt);
      }
      const ok = await copySecretToClipboard(secretText);
      session.showToast(
        ok
          ? `已复制「${entry.title}」密钥（建议粘贴后及时清空剪贴板）`
          : '剪贴板复制失败，请手动选中复制'
      );
    } catch (err) {
      session.handleApiError(err);
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleDeleteEntry = async (entryId: string) => {
    if (!sessionToken) return;
    setBusyEntryId(entryId);
    session.setErrorMsg(null);
    try {
      const res = await deleteVaultEntry(sessionToken, entryId);
      setEntries((prev) => prev.filter((item) => item.id !== entryId));
      session.updateExpiresAtIso(res.expiresAt);
      setConfirmDeleteId(null);
      session.showToast('密钥已永久删除并重新加密归档');
    } catch (err) {
      session.handleApiError(err);
    } finally {
      setBusyEntryId(null);
    }
  };

  const handleExportBackup = async () => {
    if (!sessionToken) return;
    session.setErrorMsg(null);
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
      session.showToast(`已导出加密备份 ${res.filename}（仅含 AES-256-GCM 密文）`);
    } catch (err) {
      session.handleApiError(err);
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
    session.setErrorMsg(null);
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

      session.updateExpiresAtIso(res.expiresAt);
      setPlaintextExportOpen(false);
      setPlaintextPassword('');
      setPlaintextShowPwd(false);
      setPlaintextAckRisk(false);
      setPlaintextError(null);
      session.showToast(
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
          session.setRateLimitUntilMs(Date.now() + err.retryAfterSeconds * 1000);
        }
        setPlaintextError(err.message);
      } else {
        setPlaintextExportOpen(false);
        session.handleApiError(err);
      }
    } finally {
      setExportingPlaintext(false);
    }
  };

  const handleRestoreFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    session.setErrorMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      setRestoreEnvelope(parsed);
      setRestoreFileName(file.name);
    } catch {
      setRestoreEnvelope(null);
      setRestoreFileName('');
      session.setErrorMsg('无法解析所选备份文件，请选择有效的 .vault.enc.json 加密备份。');
    }
  };

  const handleRestoreSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreEnvelope || !restorePassword || restoring) return;
    setRestoring(true);
    session.setErrorMsg(null);
    try {
      const res = await restoreVaultBackup({
        envelope: restoreEnvelope,
        masterPassword: restorePassword,
        overwriteExisting: restoreOverwrite || !session.status?.initialized
      });
      setRestoreOpen(false);
      setRestoreEnvelope(null);
      setRestoreFileName('');
      setRestorePassword('');
      setRestoreOverwrite(false);
      hydrateSeqRef.current += 1;
      hydrateInFlightIdsRef.current.clear();
      hydrateAttemptedIdsRef.current.clear();
      const list = await listVaultEntries(res.sessionToken, { includeSecrets: true });
      setEntries(list.entries);
      setAllSecretsHidden(false);
      session.applyUnlockSuccess(res, { entryCount: list.entries.length });
      if (list.expiresAt) {
        session.updateExpiresAtIso(list.expiresAt);
      }
      session.showToast(`已验证解密并恢复 ${list.entries.length} 条加密密钥`);
    } catch (err) {
      session.handleApiError(err);
    } finally {
      setRestoring(false);
    }
  };

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (favoriteOnly && !item.favorite) return false;
      if (q) {
        const hay = [
          item.title,
          item.username ?? '',
          item.serviceUrl ?? '',
          item.notes ?? '',
          ...item.tags
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [entries, categoryFilter, favoriteOnly, searchQuery]);

  const gridRef = useVaultMasonry(filteredEntries);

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
    if (editingEntry && !PRIMARY_CATEGORIES.includes(editingEntry.category)) {
      return [...PRIMARY_CATEGORIES, editingEntry.category];
    }
    return [...PRIMARY_CATEGORIES];
  }, [editingEntry]);

  const hasNoteContent = Boolean(formNotes.trim() || editingEntry?.hasNotes);
  const activeCategoryShortLabel =
    categoryFilter === 'all' ? '密钥' : CATEGORY_META[categoryFilter].shortLabel;
  const addEntryCtaLabel =
    categoryFilter === 'all'
      ? '添加账号密码 / 密钥'
      : categoryFilter === 'recovery-note'
        ? '添加自定义条目'
        : `添加${activeCategoryShortLabel}`;

  const pendingVaultActionRef = useRef<string | null>(null);
  const vaultQuickActionRef = useRef<(actionId: string) => void>(() => undefined);
  vaultQuickActionRef.current = (actionId: string) => {
    if (actionId === 'vault:restore-backup') {
      setRestoreOpen(true);
      return;
    }
    if (session.loading) {
      pendingVaultActionRef.current = actionId;
      return;
    }
    if (!session.isUnlocked || !sessionToken) {
      session.showToast('请先输入主密码解锁密钥库');
      return;
    }
    if (actionId === 'vault:new-entry') {
      openCreateModal();
    } else if (actionId === 'vault:toggle-hide') {
      handleToggleAllSecretsHidden();
    } else if (actionId === 'vault:export-backup') {
      void handleExportBackup();
    } else if (actionId === 'vault:change-password') {
      setChangePwdOpen(true);
    }
  };

  useEffect(() => {
    return subscribePluginQuickAction('core-vault', (event) => {
      vaultQuickActionRef.current(event.actionId);
    });
  }, []);

  useEffect(() => {
    if (session.loading || !pendingVaultActionRef.current) return;
    const queued = pendingVaultActionRef.current;
    pendingVaultActionRef.current = null;
    vaultQuickActionRef.current(queued);
  }, [session.loading, session.isUnlocked, sessionToken]);

  return (
    <main
      className={`cz-main cz-v2-cabin cz-vault-cabin cz-vault-library${
        variant === 'drawer' ? ' is-drawer-variant' : ''
      }`}
      aria-label="本地加密密钥库"
    >
      <div className="cz-cabin-page-head cz-vault-head">
        <div>
          <h2 className="cz-cabin-page-title">密钥库</h2>
          <p className="cz-cabin-page-desc cz-vault-subline">
            {session.isUnlocked ? (
              <>
                <ShieldCheck size={16} aria-hidden="true" />
                <span>本地加密 · AI 不可读</span>
                <span className="cz-vault-countdown">
                  <span className="cz-mono-num">{formatCountdown(session.remainingSessionSeconds)}</span> 后自动锁定
                </span>
              </>
            ) : (
              '本地加密保存账号密码与密钥，与记账本共用统一主密码，AI 不可读。'
            )}
          </p>
        </div>

        <MasterPasswordHeaderActions
          moduleName="密钥库"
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
          extraUnlockedActions={
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              aria-pressed={allSecretsHidden}
              onClick={handleToggleAllSecretsHidden}
            >
              {allSecretsHidden ? (
                <Eye size={14} aria-hidden="true" />
              ) : (
                <EyeOff size={14} aria-hidden="true" />
              )}
              {allSecretsHidden ? '全部展示' : '全部隐藏'}
            </button>
          }
          renderExtraUnlockedMenuItems={(closeMenu) => (
            <>
              <div className="cz-kb-popover-actions">
                <button
                  type="button"
                  role="menuitem"
                  className="cz-kb-popover-item"
                  onClick={() => {
                    closeMenu();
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
                    closeMenu();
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
                    closeMenu();
                    openPlaintextExportModal();
                  }}
                >
                  <ShieldAlert size={14} aria-hidden="true" />
                  <span>导出明文</span>
                </button>
              </div>
            </>
          )}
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
          moduleName="密钥库"
          companionName="记账本"
          idPrefix="vault"
          status={session.status}
          loading={session.loading}
          blockedInfo={session.blockedInfo}
          rateLimitSeconds={session.rateLimitSeconds}
          extraGateActions={
            <button type="button" className="cz-btn" onClick={() => setRestoreOpen(true)}>
              <Upload size={14} aria-hidden="true" />
              从备份恢复
            </button>
          }
          onInitialized={handleInitialized}
          onUnlocked={handleUnlocked}
          onError={session.handleApiError}
          onValidationError={session.setErrorMsg}
          onToast={session.showToast}
        />
      ) : (
        <>
          <section className="cz-vault-toolbar" aria-label="筛选与搜索密钥">
            <div className="cz-vault-categories" role="tablist" aria-label="按密钥分类筛选">
              {(['all', ...visibleFilterCategories] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={categoryFilter === cat}
                  onClick={() => setCategoryFilter(cat)}
                >
                  {cat === 'all' ? '全部' : CATEGORY_META[cat].shortLabel}
                  <span>{cat === 'all' ? entries.length : countByCategory.get(cat) ?? 0}</span>
                </button>
              ))}
            </div>
            <div className="cz-vault-tools">
              <div className="cz-vault-search-wrap">
                <Search size={16} className="cz-vault-search-icon" aria-hidden="true" />
                <input
                  type="search"
                  className="cz-input cz-vault-search-input"
                  aria-label="筛选密钥条目"
                  placeholder="搜索标题、账号或备注"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="cz-btn cz-vault-favorites"
                aria-label="仅看常用"
                title="仅看常用"
                aria-pressed={favoriteOnly}
                onClick={() => setFavoriteOnly((v) => !v)}
              >
                <Star size={16} fill={favoriteOnly ? 'currentColor' : 'none'} />
                <span>常用</span>
              </button>
              <button
                type="button"
                className="cz-btn is-primary cz-vault-create"
                aria-label={addEntryCtaLabel}
                onClick={openCreateModal}
              >
                <Plus size={17} aria-hidden="true" />
                添加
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
                {searchQuery.trim() || favoriteOnly ? (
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
                ) : (
                  <button type="button" className="cz-btn" onClick={openCreateModal}>
                    {entries.length ? '在此分类新建' : '新建第一条密钥'}
                  </button>
                )}
              </div>
            </section>
          ) : (
            <section ref={gridRef} className="cz-vault-grid" aria-label="密钥列表">
              {filteredEntries.map((entry) => {
                const meta = CATEGORY_META[entry.category];
                const Icon = meta.icon;
                const showSecret = !allSecretsHidden && entry.secretValue !== undefined;
                const isBusy = busyEntryId === entry.id;
                const isConfirmingDelete = confirmDeleteId === entry.id;

                return (
                  <article key={entry.id} className="cz-vault-entry-card" data-category={entry.category}>
                    <div className="cz-vault-entry-head">
                      <span className="cz-vault-category-icon" aria-hidden="true">
                        <Icon size={20} />
                      </span>
                      <div className="cz-vault-entry-title-group">
                        <h3 className="cz-vault-entry-title">{entry.title}</h3>
                        <div className="cz-vault-entry-caption">
                          <span>{meta.shortLabel}</span>
                          <time dateTime={entry.updatedAt}>{formatDateCompact(entry.updatedAt)}更新</time>
                        </div>
                      </div>
                      <button
                        type="button"
                        className={`cz-vault-icon-btn${entry.favorite ? ' is-fav' : ''}`}
                        aria-label={entry.favorite ? '取消常用收藏' : '标记为常用'}
                        aria-pressed={entry.favorite}
                        disabled={isBusy}
                        onClick={() => void handleToggleFavorite(entry)}
                      >
                        <Star size={18} fill={entry.favorite ? 'currentColor' : 'none'} />
                      </button>
                    </div>

                    {(entry.username || entry.serviceUrl) && (
                      <div className="cz-vault-entry-meta">
                        {entry.username && (
                          <div className="cz-vault-meta-row">
                            <span>账号</span>
                            <span className="cz-vault-account">{entry.username}</span>
                            <button
                              type="button"
                              className="cz-vault-icon-btn"
                              title="复制账号"
                              aria-label={`复制账号 ${entry.username}`}
                              onClick={async () => {
                                if (await copySecretToClipboard(entry.username!)) {
                                  session.showToast('已复制账号');
                                }
                              }}
                            >
                              <Copy size={15} />
                            </button>
                          </div>
                        )}
                        {entry.serviceUrl && (
                          <div className="cz-vault-meta-row">
                            <span>地址</span>
                            <span className="cz-vault-url-text">{entry.serviceUrl}</span>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="cz-vault-secret-box">
                      {entry.category === 'password' && <span className="cz-vault-field-label">密码</span>}
                      {showSecret ? (
                        <pre className={`cz-vault-secret-plain${meta.multiline ? ' is-multiline' : ' cz-mono-num'}`}>
                          {entry.secretValue}
                        </pre>
                      ) : (
                        <code className="cz-vault-secret-masked cz-mono-num">{entry.maskedPreview}</code>
                      )}
                    </div>
                    {showSecret && entry.notes && (
                      <div className="cz-vault-secret-box cz-vault-notes">
                        <span className="cz-vault-field-label">备注</span>
                        <div className="cz-vault-revealed-notes">{entry.notes}</div>
                      </div>
                    )}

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
                      <button
                        type="button"
                        className="cz-vault-copy-btn"
                        disabled={isBusy}
                        onClick={() => void handleCopyEntrySecret(entry)}
                      >
                        <Copy size={15} />
                        {entry.category === 'password' ? '复制密码' : meta.multiline ? '复制内容' : '复制密钥'}
                      </button>
                      <div className="cz-vault-entry-actions">
                        <button
                          type="button"
                          className="cz-vault-icon-btn"
                          title="编辑"
                          aria-label={`编辑 ${entry.title}`}
                          disabled={isBusy}
                          onClick={() => void openEditModal(entry)}
                        >
                          <Pencil size={16} />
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
                            className="cz-vault-icon-btn is-delete"
                            title="删除"
                            aria-label={`删除 ${entry.title}`}
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(entry.id)}
                          >
                            <Trash2 size={16} />
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </section>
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
          onClick={closeEntryModal}
        >
          <div className="cz-modal cz-shell-modal cz-vault-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cz-panel-header">
              <div>
                <h2 className="cz-cabin-title">
                  {editingEntry
                    ? `编辑${
                        formCategory === 'api-key'
                          ? ' API Key'
                          : formCategory === 'recovery-note'
                            ? '自定义条目'
                            : CATEGORY_META[formCategory].shortLabel
                      }`
                    : `新增${
                        formCategory === 'api-key'
                          ? ' API Key'
                          : formCategory === 'recovery-note'
                            ? '自定义条目'
                            : CATEGORY_META[formCategory].shortLabel
                      }`}
                </h2>
              </div>
              <button
                type="button"
                className="cz-btn cz-close-btn"
                aria-label="关闭密钥编辑窗口"
                disabled={savingEntry}
                onClick={closeEntryModal}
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
                      : formCategory === 'recovery-note'
                        ? '如：虚拟卡 / 助记词 / 恢复码 / 税务信息'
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
                <label htmlFor="vault-entry-secret">
                  {formCategory === 'password' ? '密码' : '内容'}{' '}
                  {editingEntry && editRevealFailed ? '（留空则保留原内容）' : '*'}
                </label>
                {CATEGORY_META[formCategory].multiline ? (
                  <textarea
                    id="vault-entry-secret"
                    className="cz-textarea cz-mono-num"
                    rows={5}
                    spellCheck={false}
                    disabled={loadingEditEntry}
                    placeholder={
                      loadingEditEntry
                        ? '正在读取原内容…'
                        : editingEntry && editRevealFailed
                          ? '留空保留原内容'
                          : formCategory === 'recovery-note'
                            ? '直接粘贴或输入任意文本内容（如虚拟卡号/有效期/CVV、助记词、恢复码、SSH 私钥等）…'
                            : '粘贴密钥内容…'
                    }
                    value={formSecret}
                    onChange={(e) => {
                      editSecretDirtyRef.current = true;
                      setFormSecret(e.target.value);
                    }}
                    required={!editingEntry || !editRevealFailed}
                  />
                ) : (
                  <input
                    id="vault-entry-secret"
                    type="text"
                    className="cz-input cz-mono-num"
                    autoComplete="new-password"
                    spellCheck={false}
                    disabled={loadingEditEntry}
                    placeholder={
                      loadingEditEntry
                        ? '正在读取原内容…'
                        : editingEntry && editRevealFailed
                          ? '留空保留原内容'
                          : formCategory === 'password'
                            ? '输入或粘贴密码'
                            : '粘贴 API Key'
                    }
                    value={formSecret}
                    onChange={(e) => {
                      editSecretDirtyRef.current = true;
                      setFormSecret(e.target.value);
                    }}
                    required={!editingEntry || !editRevealFailed}
                  />
                )}
              </div>

              {(formCategory !== 'recovery-note' || hasNoteContent) && (
                <div className="cz-vault-field">
                  <label htmlFor="vault-entry-notes">备注（可选）</label>
                  <textarea
                    id="vault-entry-notes"
                    className="cz-textarea"
                    rows={3}
                    maxLength={4000}
                    disabled={loadingEditEntry}
                    placeholder={
                      loadingEditEntry ? '正在读取备注…' : '可填写登录网址、用途说明或备忘'
                    }
                    value={formNotes}
                    onChange={(e) => {
                      editNotesDirtyRef.current = true;
                      setFormNotes(e.target.value);
                    }}
                  />
                </div>
              )}

              <div className="cz-shell-modal-actions">
                <button
                  type="button"
                  className="cz-btn"
                  disabled={savingEntry}
                  onClick={closeEntryModal}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="cz-btn is-primary"
                  disabled={savingEntry || loadingEditEntry}
                >
                  {savingEntry ? '保存中…' : editingEntry ? '保存更改' : '加密保存'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 2: Shared Master Password Change */}
      <MasterPasswordChangeModal
        open={changePwdOpen}
        sessionToken={sessionToken}
        idPrefix="vault"
        onClose={() => setChangePwdOpen(false)}
        onSuccess={handlePasswordChanged}
        onError={session.handleApiError}
        onValidationError={session.setErrorMsg}
        onToast={session.showToast}
      />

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

              {session.status?.initialized && (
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
                    Boolean(session.status?.initialized && !restoreOverwrite)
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
                    disabled={exportingPlaintext || session.rateLimitSeconds > 0}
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

              {session.rateLimitSeconds > 0 && (
                <div className="cz-inline-toast is-error" role="status">
                  主密码连续错误过多，请等待{' '}
                  <strong className="cz-mono-num">{session.rateLimitSeconds}s</strong> 后再试。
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
                    session.rateLimitSeconds > 0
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
