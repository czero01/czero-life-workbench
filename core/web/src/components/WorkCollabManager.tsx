import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  LockKeyhole,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  deleteConnectorConfig,
  saveConnectorConfig,
  syncConnector,
  testConnector
} from '../hooks/useV2Api.js';
import type { ConnectorSummary, ConnectorTestResponse, KbStats } from '../types/v2.js';
import { isSafeHttpUrl } from '../utils/safeHighlight.js';
import {
  findConnectorSubEntry,
  getConnectorEntrySpec,
  type ConnectorSubEntry
} from './connectorEntries.js';
import { SourceIcon } from './SourceIcon.js';

export type WorkCollabPlatformId = 'feishu' | 'dingtalk' | 'wecom';
export type WorkCollabWecomMode = 'standard-office' | 'enterprise-archive';
export type WorkCollabEntryId = 'feishu' | 'dingtalk' | 'wecom-office' | 'wecom-archive';

export interface WorkCollabAccountItem {
  id: string;
  label?: string;
  platform: WorkCollabPlatformId;
  wecomMode: WorkCollabWecomMode;
  appId: string;
  secretKey: string;
  archiveKeySecretKey?: string;
  agentId?: string;
  archiveEndpoint?: string;
  apiBaseUrl?: string;
  enableDocs: boolean;
  enableCalendar: boolean;
  enableMessages: boolean;
  chatIds: string[];
  lookbackDays: number;
  enabled: boolean;
}

export interface WorkCollabManagerProps {
  connector: ConnectorSummary;
  initialEntryId?: string | null;
  enabled: boolean;
  intervalMinutes: number;
  schedule: React.ReactNode;
  saving: boolean;
  setSaving: (busy: boolean) => void;
  onClose: () => void;
  onSaved?: (connector?: ConnectorSummary, kbStats?: KbStats) => void;
}

type CollabView = 'list' | 'pick' | 'form';

function parseTagList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((v) => String(v).trim()).filter(Boolean);
  if (typeof raw === 'string') {
    return raw
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export function getCollabEntryIdForAccount(acc: Pick<WorkCollabAccountItem, 'platform' | 'wecomMode'>): WorkCollabEntryId {
  if (acc.platform === 'feishu') return 'feishu';
  if (acc.platform === 'dingtalk') return 'dingtalk';
  return acc.wecomMode === 'enterprise-archive' ? 'wecom-archive' : 'wecom-office';
}

function getPlatformTagLabel(acc: Pick<WorkCollabAccountItem, 'platform' | 'wecomMode'>): string {
  if (acc.platform === 'feishu') return '飞书';
  if (acc.platform === 'dingtalk') return '钉钉';
  return acc.wecomMode === 'enterprise-archive' ? '企微存档' : '企业微信';
}

function getLabelPlaceholder(entryId: WorkCollabEntryId): string {
  if (entryId === 'feishu') return '例如：公司主飞书 / 客户项目飞书';
  if (entryId === 'dingtalk') return '例如：研发团队钉钉 / 外部协作钉钉';
  if (entryId === 'wecom-archive') return '例如：集团企微会话存档';
  return '例如：主公司企微 / 子公司企微';
}

export function parseWorkCollabAccounts(connector: ConnectorSummary): WorkCollabAccountItem[] {
  if (connector.id !== 'work-collab') return [];
  const raw = connector.settings ?? {};

  const normalizePlatform = (val: unknown): WorkCollabPlatformId => {
    const s = typeof val === 'string' ? val.trim().toLowerCase() : '';
    if (s === 'dingtalk' || s === 'wecom') return s;
    return 'feishu';
  };
  const normalizeWecomMode = (val: unknown): WorkCollabWecomMode =>
    val === 'enterprise-archive' ? 'enterprise-archive' : 'standard-office';

  if (Array.isArray(raw.accounts)) {
    const list: WorkCollabAccountItem[] = [];
    for (let i = 0; i < raw.accounts.length; i += 1) {
      const item = raw.accounts[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const appId = typeof rec.appId === 'string' ? rec.appId.trim() : '';
      if (!appId) continue;
      const id =
        typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `acc-${i + 1}`;
      const secretKey =
        typeof rec.secretKey === 'string' && rec.secretKey.trim()
          ? rec.secretKey.trim()
          : 'appSecret';
      const platform = normalizePlatform(rec.platform);
      const wecomMode = normalizeWecomMode(rec.wecomMode);
      const archiveKeySecretKey =
        typeof rec.archiveKeySecretKey === 'string' && rec.archiveKeySecretKey.trim()
          ? rec.archiveKeySecretKey.trim()
          : secretKey === 'appSecret'
            ? 'archivePrivateKey'
            : `archivePrivateKey_${id}`;
      const lookbackRaw = Number(rec.lookbackDays);
      list.push({
        id,
        label: typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : undefined,
        platform,
        wecomMode,
        appId,
        secretKey,
        archiveKeySecretKey,
        agentId: typeof rec.agentId === 'string' && rec.agentId.trim() ? rec.agentId.trim() : undefined,
        archiveEndpoint:
          typeof rec.archiveEndpoint === 'string' && rec.archiveEndpoint.trim()
            ? rec.archiveEndpoint.trim()
            : undefined,
        apiBaseUrl:
          typeof rec.apiBaseUrl === 'string' && rec.apiBaseUrl.trim()
            ? rec.apiBaseUrl.trim()
            : undefined,
        enableDocs: rec.enableDocs !== false,
        enableCalendar: rec.enableCalendar !== false,
        enableMessages: rec.enableMessages !== false,
        chatIds: parseTagList(rec.chatIds),
        lookbackDays:
          Number.isFinite(lookbackRaw) && lookbackRaw > 0 ? Math.min(Math.floor(lookbackRaw), 180) : 14,
        enabled: rec.enabled !== false
      });
    }
    return list;
  }

  // Legacy single-account config
  const legacyAppId = typeof raw.appId === 'string' ? raw.appId.trim() : '';
  if (!connector.configured || !legacyAppId) return [];
  const lookbackRaw = Number(raw.lookbackDays);
  return [
    {
      id: 'legacy',
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : undefined,
      platform: normalizePlatform(raw.platform),
      wecomMode: normalizeWecomMode(raw.wecomMode),
      appId: legacyAppId,
      secretKey: 'appSecret',
      archiveKeySecretKey: 'archivePrivateKey',
      agentId: typeof raw.agentId === 'string' && raw.agentId.trim() ? raw.agentId.trim() : undefined,
      archiveEndpoint:
        typeof raw.archiveEndpoint === 'string' && raw.archiveEndpoint.trim()
          ? raw.archiveEndpoint.trim()
          : undefined,
      apiBaseUrl:
        typeof raw.apiBaseUrl === 'string' && raw.apiBaseUrl.trim()
          ? raw.apiBaseUrl.trim()
          : undefined,
      enableDocs: raw.enableDocs !== false,
      enableCalendar: raw.enableCalendar !== false,
      enableMessages: raw.enableMessages !== false,
      chatIds: parseTagList(raw.chatIds),
      lookbackDays:
        Number.isFinite(lookbackRaw) && lookbackRaw > 0 ? Math.min(Math.floor(lookbackRaw), 180) : 14,
      enabled: true
    }
  ];
}

function generateCollabAccountId(existingIds: Set<string>): string {
  for (let i = 0; i < 8; i += 1) {
    const candidate = `acc_${Math.random().toString(36).slice(2, 10)}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `acc_${Date.now().toString(36)}`;
}

function buildMultiCollabSettingsPayload(accounts: WorkCollabAccountItem[]): Record<string, unknown> {
  const primary = accounts[0];
  if (!primary) {
    return { accounts: [] };
  }
  return {
    platform: primary.platform,
    wecomMode: primary.wecomMode,
    appId: primary.appId,
    label: primary.label ?? '',
    agentId: primary.agentId ?? '',
    archiveEndpoint: primary.archiveEndpoint ?? '',
    apiBaseUrl: primary.apiBaseUrl ?? '',
    enableDocs: primary.enableDocs,
    enableCalendar: primary.enableCalendar,
    enableMessages: primary.enableMessages,
    chatIds: primary.chatIds,
    lookbackDays: primary.lookbackDays,
    accounts
  };
}

function buildScopeSummary(acc: WorkCollabAccountItem): string {
  if (acc.platform === 'wecom' && acc.wecomMode === 'enterprise-archive') {
    return '企业会话存档';
  }
  const scopes: string[] = [];
  if (acc.enableDocs) scopes.push(acc.platform === 'wecom' ? '微盘' : '云文档');
  if (acc.enableCalendar) scopes.push('日程');
  if (acc.enableMessages && acc.platform !== 'dingtalk') {
    scopes.push(acc.platform === 'feishu' ? '群消息' : '机器人收件箱');
  }
  return scopes.length > 0 ? scopes.join(' · ') : '只读同步';
}

interface CollabFormState {
  label: string;
  appId: string;
  appSecret: string;
  agentId: string;
  archiveEndpoint: string;
  archivePrivateKey: string;
  apiBaseUrl: string;
  enableDocs: boolean;
  enableCalendar: boolean;
  enableMessages: boolean;
  chatIds: string[];
  chatIdDraft: string;
  lookbackDays: number;
}

function createEmptyFormState(): CollabFormState {
  return {
    label: '',
    appId: '',
    appSecret: '',
    agentId: '',
    archiveEndpoint: '',
    archivePrivateKey: '',
    apiBaseUrl: '',
    enableDocs: true,
    enableCalendar: true,
    enableMessages: true,
    chatIds: [],
    chatIdDraft: '',
    lookbackDays: 14
  };
}

function createFormStateFromAccount(acc: WorkCollabAccountItem): CollabFormState {
  return {
    label: acc.label ?? '',
    appId: acc.appId,
    appSecret: '',
    agentId: acc.agentId ?? '',
    archiveEndpoint: acc.archiveEndpoint ?? '',
    archivePrivateKey: '',
    apiBaseUrl: acc.apiBaseUrl ?? '',
    enableDocs: acc.enableDocs,
    enableCalendar: acc.enableCalendar,
    enableMessages: acc.enableMessages,
    chatIds: [...acc.chatIds],
    chatIdDraft: '',
    lookbackDays: acc.lookbackDays
  };
}

export const WorkCollabManager: React.FC<WorkCollabManagerProps> = ({
  connector,
  initialEntryId,
  enabled,
  intervalMinutes,
  schedule,
  saving,
  setSaving,
  onClose,
  onSaved
}) => {
  const entrySpec = useMemo(() => getConnectorEntrySpec('work-collab'), []);
  const [accounts, setAccounts] = useState<WorkCollabAccountItem[]>([]);
  const [view, setView] = useState<CollabView>('list');
  const [selectedEntryId, setSelectedEntryId] = useState<WorkCollabEntryId>('feishu');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  const [form, setForm] = useState<CollabFormState>(createEmptyFormState);
  const [revealedAppSecret, setRevealedAppSecret] = useState(false);
  const [revealedArchiveKey, setRevealedArchiveKey] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectorTestResponse | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [latestSecrets, setLatestSecrets] = useState<ConnectorSummary['secrets'] | null>(null);
  const [savedSchedule, setSavedSchedule] = useState<{ enabled: boolean; intervalMinutes: number }>({
    enabled: true,
    intervalMinutes: 60
  });

  const initSessionRef = useRef<string | null>(null);

  useEffect(() => {
    const key = `${connector.id}::${initialEntryId ?? ''}`;
    if (initSessionRef.current === key) return;
    initSessionRef.current = key;

    const parsed = parseWorkCollabAccounts(connector);
    const initEnabled = connector.configured ? connector.enabled : true;
    const initInterval = connector.configured
      ? connector.intervalMinutes
      : connector.manifest.defaultIntervalMinutes;

    setAccounts(parsed);
    setLatestSecrets(null);
    setSavedSchedule({ enabled: initEnabled, intervalMinutes: initInterval });
    setConfirmRemoveId(null);
    setNotice(null);
    setErrorMsg(null);
    setFieldErrors({});
    setTestResult(null);
    setAdvancedOpen(false);
    setRevealedAppSecret(false);
    setRevealedArchiveKey(false);

    const validEntries: WorkCollabEntryId[] = ['feishu', 'dingtalk', 'wecom-office', 'wecom-archive'];
    const explicit =
      initialEntryId && validEntries.includes(initialEntryId as WorkCollabEntryId)
        ? (initialEntryId as WorkCollabEntryId)
        : null;

    if (explicit) {
      const matching = parsed.filter((acc) => getCollabEntryIdForAccount(acc) === explicit);
      if (matching.length === 1) {
        setEditingId(matching[0].id);
        setSelectedEntryId(explicit);
        setForm(createFormStateFromAccount(matching[0]));
        setView('form');
      } else if (matching.length > 1) {
        setEditingId(null);
        setView('list');
      } else {
        setEditingId(null);
        setSelectedEntryId(explicit);
        setForm(createEmptyFormState());
        setView('form');
      }
    } else {
      setEditingId(null);
      setView('list');
    }
  }, [connector, initialEntryId]);

  const effectiveSecrets = latestSecrets ?? connector.secrets;
  const editingAccount = useMemo(
    () => (editingId ? accounts.find((a) => a.id === editingId) ?? null : null),
    [editingId, accounts]
  );
  const activeEntry = useMemo(
    () => findConnectorSubEntry('work-collab', selectedEntryId),
    [selectedEntryId]
  );

  const countByEntryId = useMemo(() => {
    const map = new Map<WorkCollabEntryId, number>();
    for (const acc of accounts) {
      const eid = getCollabEntryIdForAccount(acc);
      map.set(eid, (map.get(eid) ?? 0) + 1);
    }
    return map;
  }, [accounts]);

  const groupedEntries = useMemo(() => {
    if (!entrySpec) return [];
    const groups: Array<{ label: string; items: ConnectorSubEntry[] }> = [];
    const idxMap = new Map<string, number>();
    for (const entry of entrySpec.entries) {
      const label = entry.group ?? '';
      const idx = idxMap.get(label);
      if (idx !== undefined) {
        groups[idx].items.push(entry);
      } else {
        idxMap.set(label, groups.length);
        groups.push({ label, items: [entry] });
      }
    }
    return groups;
  }, [entrySpec]);

  const scheduleDirty =
    accounts.length > 0 &&
    (enabled !== savedSchedule.enabled || intervalMinutes !== savedSchedule.intervalMinutes);

  const savedAppSecretMeta = editingAccount
    ? effectiveSecrets?.keys?.[editingAccount.secretKey]
    : undefined;
  const savedArchiveKeyMeta = editingAccount?.archiveKeySecretKey
    ? effectiveSecrets?.keys?.[editingAccount.archiveKeySecretKey]
    : undefined;

  const isFeishu = selectedEntryId === 'feishu';
  const isDingtalk = selectedEntryId === 'dingtalk';
  const isWecomOffice = selectedEntryId === 'wecom-office';
  const isWecomArchive = selectedEntryId === 'wecom-archive';

  const openPicker = () => {
    setEditingId(null);
    setConfirmRemoveId(null);
    setNotice(null);
    setErrorMsg(null);
    setFieldErrors({});
    setTestResult(null);
    setView('pick');
  };

  const openAddForm = (entryId: WorkCollabEntryId) => {
    setEditingId(null);
    setSelectedEntryId(entryId);
    setForm(createEmptyFormState());
    setRevealedAppSecret(false);
    setRevealedArchiveKey(false);
    setAdvancedOpen(false);
    setErrorMsg(null);
    setFieldErrors({});
    setTestResult(null);
    setView('form');
  };

  const openEditForm = (acc: WorkCollabAccountItem) => {
    setEditingId(acc.id);
    setSelectedEntryId(getCollabEntryIdForAccount(acc));
    setForm(createFormStateFromAccount(acc));
    setRevealedAppSecret(false);
    setRevealedArchiveKey(false);
    setAdvancedOpen(false);
    setConfirmRemoveId(null);
    setNotice(null);
    setErrorMsg(null);
    setFieldErrors({});
    setTestResult(null);
    setView('form');
  };

  const backToList = () => {
    setEditingId(null);
    setConfirmRemoveId(null);
    setErrorMsg(null);
    setFieldErrors({});
    setTestResult(null);
    setView('list');
  };

  const commitChatIdDraft = (): string[] => {
    const additions = parseTagList(form.chatIdDraft);
    if (additions.length === 0) return form.chatIds;
    const next = Array.from(new Set([...form.chatIds, ...additions]));
    setForm((prev) => ({ ...prev, chatIds: next, chatIdDraft: '' }));
    return next;
  };

  const buildDraftAccount = (committedChatIds: string[]) => {
    const platform: WorkCollabPlatformId = isFeishu
      ? 'feishu'
      : isDingtalk
        ? 'dingtalk'
        : 'wecom';
    const wecomMode: WorkCollabWecomMode = isWecomArchive
      ? 'enterprise-archive'
      : 'standard-office';

    const existingIds = new Set(accounts.map((a) => a.id));
    const id = editingAccount
      ? editingAccount.id
      : accounts.length === 0
        ? 'legacy'
        : generateCollabAccountId(existingIds);
    const secretKey = editingAccount
      ? editingAccount.secretKey
      : id === 'legacy'
        ? 'appSecret'
        : `appSecret_${id}`;
    const archiveKeySecretKey = editingAccount
      ? editingAccount.archiveKeySecretKey ??
        (secretKey === 'appSecret' ? 'archivePrivateKey' : `archivePrivateKey_${id}`)
      : id === 'legacy'
        ? 'archivePrivateKey'
        : `archivePrivateKey_${id}`;

    const account: WorkCollabAccountItem = {
      id,
      label: form.label.trim() || undefined,
      platform,
      wecomMode,
      appId: form.appId.trim(),
      secretKey,
      archiveKeySecretKey,
      agentId: form.agentId.trim() || undefined,
      archiveEndpoint: isWecomArchive ? form.archiveEndpoint.trim() || undefined : undefined,
      apiBaseUrl: form.apiBaseUrl.trim() || undefined,
      enableDocs: form.enableDocs,
      enableCalendar: form.enableCalendar,
      enableMessages: form.enableMessages,
      chatIds: committedChatIds,
      lookbackDays:
        Number.isFinite(form.lookbackDays) && form.lookbackDays > 0
          ? Math.min(Math.floor(form.lookbackDays), 180)
          : 14,
      enabled: editingAccount?.enabled ?? true
    };

    const secretPatch: Record<string, string> = {};
    if (form.appSecret.trim()) {
      secretPatch[secretKey] = form.appSecret.trim();
    }
    if (isWecomArchive && form.archivePrivateKey.trim()) {
      secretPatch[archiveKeySecretKey] = form.archivePrivateKey.trim();
    }

    return {
      account,
      secrets: Object.keys(secretPatch).length > 0 ? secretPatch : undefined
    };
  };

  const validateForm = (): boolean => {
    const errors: Record<string, string> = {};
    const appIdTrimmed = form.appId.trim();
    const appIdLabel = isFeishu ? '飞书 App ID' : isDingtalk ? 'Client ID (AppKey)' : '企业 CorpID';
    const secretLabel = isFeishu ? '飞书 App Secret' : isDingtalk ? 'Client Secret' : '应用 CorpSecret';

    if (!appIdTrimmed) {
      errors.appId = `请先填写「${appIdLabel}」`;
    } else {
      const targetPlatform: WorkCollabPlatformId = isFeishu
        ? 'feishu'
        : isDingtalk
          ? 'dingtalk'
          : 'wecom';
      const targetWecomMode: WorkCollabWecomMode = isWecomArchive
        ? 'enterprise-archive'
        : 'standard-office';
      const dup = accounts.some(
        (acc) =>
          acc.id !== editingId &&
          acc.platform === targetPlatform &&
          acc.wecomMode === targetWecomMode &&
          acc.appId.toLowerCase() === appIdTrimmed.toLowerCase()
      );
      if (dup) {
        errors.appId = '该应用凭据已在关联列表中，请直接在列表中编辑或填写其他应用';
      }
    }

    if (!savedAppSecretMeta?.hasSecret && !form.appSecret.trim()) {
      errors.appSecret = `请先填写「${secretLabel}」`;
    }

    if (isWecomArchive && !savedArchiveKeyMeta?.hasSecret && !form.archivePrivateKey.trim()) {
      errors.archivePrivateKey = '请先填写「企业会话存档超管私钥」';
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleRunTest = async () => {
    const committedChats = commitChatIdDraft();
    if (!validateForm()) return;
    setTesting(true);
    setErrorMsg(null);
    setTestResult(null);
    try {
      const { account, secrets } = buildDraftAccount(committedChats);
      const result = await testConnector(connector.id, {
        settings: { testAccount: account },
        secrets
      });
      setTestResult(result);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleSaveAccount = async (runSync: boolean) => {
    const committedChats = commitChatIdDraft();
    if (!validateForm()) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const wasEditing = Boolean(editingAccount);
      const { account, secrets } = buildDraftAccount(committedChats);

      if (runSync) {
        const checked = await testConnector(connector.id, {
          settings: { testAccount: account },
          secrets
        });
        setTestResult(checked);
        if (!checked.ok) return;
      }

      const nextAccounts = editingAccount
        ? accounts.map((acc) => (acc.id === editingAccount.id ? account : acc))
        : [...accounts, account];

      const saved = await saveConnectorConfig(connector.id, {
        settings: buildMultiCollabSettingsPayload(nextAccounts),
        secrets,
        enabled,
        intervalMinutes
      });

      setAccounts(nextAccounts);
      if (saved.connector?.secrets) {
        setLatestSecrets(saved.connector.secrets);
      }
      setSavedSchedule({ enabled, intervalMinutes });

      const display = account.label || `${getPlatformTagLabel(account)} (${account.appId})`;
      if (runSync) {
        const synced = await syncConnector(connector.id, 'incremental');
        if (synced.connector?.secrets) {
          setLatestSecrets(synced.connector.secrets);
        }
        onSaved?.(synced.connector ?? saved.connector, synced.kbStats);
        setNotice({
          ok: synced.ok,
          text: synced.ok
            ? `${wasEditing ? '已更新' : '已添加'}并同步 ${display}（新增 ${synced.stats.added} 条，更新 ${synced.stats.updated} 条）`
            : synced.summary
        });
      } else {
        onSaved?.(saved.connector);
        setNotice({ ok: true, text: `已保存 ${display} 的配置` });
      }

      setEditingId(null);
      setTestResult(null);
      setView('list');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveAccount = async (target: WorkCollabAccountItem) => {
    setSaving(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const remaining = accounts.filter((acc) => acc.id !== target.id);
      const display = target.label || `${getPlatformTagLabel(target)} (${target.appId})`;
      if (remaining.length === 0) {
        await deleteConnectorConfig(connector.id);
        setAccounts([]);
        setLatestSecrets({ hasSecret: false, maskedPreview: '', keys: {} });
        setConfirmRemoveId(null);
        setNotice({ ok: true, text: `已移除 ${display}` });
        onSaved?.();
      } else {
        const secretDeletions: Record<string, null> = {
          [target.secretKey]: null
        };
        if (target.archiveKeySecretKey) {
          secretDeletions[target.archiveKeySecretKey] = null;
        }
        const saved = await saveConnectorConfig(connector.id, {
          settings: buildMultiCollabSettingsPayload(remaining),
          secrets: secretDeletions,
          enabled,
          intervalMinutes
        });
        setAccounts(remaining);
        if (saved.connector?.secrets) {
          setLatestSecrets(saved.connector.secrets);
        }
        setConfirmRemoveId(null);
        setNotice({ ok: true, text: `已移除 ${display}` });
        onSaved?.(saved.connector);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSchedule = async () => {
    if (accounts.length === 0) return;
    setSaving(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const saved = await saveConnectorConfig(connector.id, {
        settings: buildMultiCollabSettingsPayload(accounts),
        enabled,
        intervalMinutes
      });
      setSavedSchedule({ enabled, intervalMinutes });
      setNotice({ ok: true, text: '自动同步设置已保存' });
      onSaved?.(saved.connector);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSyncAll = async () => {
    if (accounts.length === 0) return;
    setSaving(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      let savedConnector: ConnectorSummary | undefined;
      if (scheduleDirty) {
        const saved = await saveConnectorConfig(connector.id, {
          settings: buildMultiCollabSettingsPayload(accounts),
          enabled,
          intervalMinutes
        });
        savedConnector = saved.connector;
        setSavedSchedule({ enabled, intervalMinutes });
      }
      const synced = await syncConnector(connector.id, 'incremental');
      if (synced.connector?.secrets) {
        setLatestSecrets(synced.connector.secrets);
      }
      setNotice({
        ok: synced.ok,
        text: synced.ok
          ? `同步完成，新增 ${synced.stats.added} 条，更新 ${synced.stats.updated} 条`
          : synced.summary
      });
      onSaved?.(synced.connector ?? savedConnector, synced.kbStats);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const clearFieldError = (key: string) => {
    setFieldErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  return (
    <>
      {/* Header */}
      <div className="cz-wizard-head cz-wizard-head-clean">
        <div className="cz-wizard-head-left">
          <SourceIcon id={connector.manifest.id} />
          <div className="cz-wizard-head-text">
            {view === 'list' && (
              <>
                <div className="cz-wizard-kicker-row">
                  <span className="cz-wizard-kicker">办公协同</span>
                </div>
                <h2 className="cz-wizard-title">已关联办公协同</h2>
              </>
            )}
            {view === 'pick' && (
              <>
                <div className="cz-wizard-kicker-row">
                  <button
                    type="button"
                    className="cz-wizard-switch-link"
                    disabled={saving || testing}
                    onClick={backToList}
                  >
                    ← 返回已关联列表
                  </button>
                </div>
                <h2 className="cz-wizard-title">新增办公协同</h2>
                <p className="cz-wizard-intro">
                  选择要新增的办公平台；飞书、钉钉、企业微信均支持添加多个应用账号。
                </p>
              </>
            )}
            {view === 'form' && (
              <>
                <div className="cz-wizard-kicker-row">
                  <span className="cz-wizard-kicker">办公协同</span>
                  {!editingAccount && (
                    <button
                      type="button"
                      className="cz-wizard-switch-link"
                      disabled={saving || testing}
                      onClick={openPicker}
                    >
                      切换
                    </button>
                  )}
                  <button
                    type="button"
                    className="cz-wizard-switch-link"
                    disabled={saving || testing}
                    onClick={backToList}
                  >
                    返回列表
                  </button>
                </div>
                <h2 className="cz-wizard-title">{activeEntry?.name ?? '办公协同'}</h2>
              </>
            )}
          </div>
        </div>

        <div className="cz-wizard-head-right">
          <button
            type="button"
            className="cz-wizard-close-btn"
            aria-label="关闭"
            disabled={saving || testing}
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
            <span>关闭</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="cz-wizard-body">
        {errorMsg && (
          <div className="cz-card-error" role="alert">
            {errorMsg}
          </div>
        )}

        {/* View 1: Linked Work-Collab Accounts List */}
        {view === 'list' && (
          <div className="cz-email-list-view">
            {notice && (
              <div
                role="status"
                className={`cz-wizard-result-banner ${notice.ok ? 'is-ok' : 'is-error'}`}
              >
                <strong>{notice.text}</strong>
              </div>
            )}

            <section className="cz-email-accounts-panel" aria-label="已关联办公协同列表">
              <div className="cz-email-accounts-head">
                <div className="cz-email-accounts-title-wrap">
                  <span className="cz-email-accounts-title">
                    {accounts.length > 0
                      ? `已关联 ${accounts.length} 个办公协同`
                      : '当前暂无关联账号'}
                  </span>
                  <span className="cz-local-folders-multi">支持多账号</span>
                </div>
                <button
                  type="button"
                  className="cz-btn cz-btn-compact is-primary"
                  disabled={saving || testing}
                  onClick={openPicker}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>新增办公协同</span>
                </button>
              </div>

              {accounts.length > 0 ? (
                <div className="cz-email-accounts-list">
                  {accounts.map((acc) => {
                    const secretMeta = effectiveSecrets?.keys?.[acc.secretKey];
                    const confirming = confirmRemoveId === acc.id;
                    const displayTitle = acc.label || acc.appId;
                    return (
                      <div key={acc.id} className="cz-email-account-row">
                        <div className="cz-email-account-main">
                          <div className="cz-email-account-top">
                            <span className="cz-email-provider-tag">
                              {getPlatformTagLabel(acc)}
                            </span>
                            <strong className="cz-email-address">{displayTitle}</strong>
                          </div>
                          <div className="cz-email-account-meta">
                            {acc.label && (
                              <span className="cz-email-host-hint cz-mono-num">{acc.appId}</span>
                            )}
                            <span
                              className={`cz-email-secret-state${secretMeta?.hasSecret ? ' is-saved' : ''}`}
                            >
                              <LockKeyhole size={11} aria-hidden="true" />
                              {secretMeta?.hasSecret
                                ? `已保存 ${secretMeta.maskedPreview}`
                                : '未保存密钥'}
                            </span>
                            <span className="cz-email-host-hint">{buildScopeSummary(acc)}</span>
                          </div>
                        </div>

                        <div className="cz-email-account-actions">
                          {confirming ? (
                            <div
                              className="cz-email-remove-confirm"
                              role="group"
                              aria-label={`确认移除 ${displayTitle}`}
                            >
                              <button
                                type="button"
                                className="cz-btn cz-btn-compact cz-btn-danger"
                                disabled={saving}
                                onClick={() => void handleRemoveAccount(acc)}
                              >
                                确认移除
                              </button>
                              <button
                                type="button"
                                className="cz-btn cz-btn-compact"
                                disabled={saving}
                                onClick={() => setConfirmRemoveId(null)}
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="cz-btn cz-btn-compact cz-btn-ghost"
                                aria-label={`编辑 ${displayTitle}`}
                                disabled={saving}
                                onClick={() => openEditForm(acc)}
                              >
                                <Pencil size={13} aria-hidden="true" />
                                <span>编辑</span>
                              </button>
                              <button
                                type="button"
                                className="cz-btn cz-btn-compact cz-btn-ghost cz-email-remove-btn"
                                aria-label={`移除 ${displayTitle}`}
                                disabled={saving}
                                onClick={() => setConfirmRemoveId(acc.id)}
                              >
                                <Trash2 size={13} aria-hidden="true" />
                                <span>移除</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="cz-radar-empty">
                  <p className="cz-radar-empty-title">暂未关联任何办公协同账号</p>
                  <p className="cz-radar-empty-desc">
                    支持同时接入多个飞书、钉钉或企业微信应用（例如不同公司、部门或客户空间），各账号密钥与同步内容相互独立。点击右上角「新增办公协同」开始添加。
                  </p>
                </div>
              )}

              <div className="cz-email-supported-strip">
                支持同时添加多个：飞书 / Lark · 钉钉 DingTalk · 企业微信（常规办公） · 企业微信（会话存档）
              </div>
            </section>

            {accounts.length > 0 && schedule}
          </div>
        )}

        {/* View 2: Platform Picker */}
        {view === 'pick' && entrySpec && (
          <div className="cz-entry-picker">
            {groupedEntries.map((group) => (
              <section key={group.label || 'default'} className="cz-entry-group">
                {group.label && <div className="cz-entry-group-label">{group.label}</div>}
                <div className="cz-entry-grid">
                  {group.items.map((entry) => {
                    const eid = entry.id as WorkCollabEntryId;
                    const linkedCount = countByEntryId.get(eid) ?? 0;
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        className={`cz-entry-option${linkedCount > 0 ? ' is-configured' : ''}`}
                        onClick={() => openAddForm(eid)}
                      >
                        <div className="cz-entry-option-main">
                          <div className="cz-entry-option-title-row">
                            <span className="cz-entry-option-name">{entry.name}</span>
                            {linkedCount > 0 ? (
                              <span className="cz-entry-badge is-active">
                                已关联 {linkedCount} 个
                              </span>
                            ) : entry.badge ? (
                              <span className="cz-entry-badge">{entry.badge}</span>
                            ) : null}
                          </div>
                          <span className="cz-entry-option-hint">{entry.hint}</span>
                        </div>
                        <ChevronRight size={16} className="cz-entry-option-arrow" aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}

        {/* View 3: Add / Edit Single Account Form */}
        {view === 'form' && activeEntry && (
          <div className="cz-wizard-step-panel">
            <div className="cz-wiz-field">
              <label className="cz-wiz-label" htmlFor="cz-collab-label">
                <span>账号备注名称（可选，多账号时便于区分）</span>
              </label>
              <input
                id="cz-collab-label"
                type="text"
                className="cz-input"
                placeholder={getLabelPlaceholder(selectedEntryId)}
                value={form.label}
                onChange={(e) => setForm((prev) => ({ ...prev, label: e.target.value }))}
              />
            </div>

            <div className="cz-wiz-field">
              <label className="cz-wiz-label" htmlFor="cz-collab-appid">
                <span>
                  {isFeishu ? '飞书 App ID' : isDingtalk ? 'Client ID (AppKey)' : '企业 CorpID'}
                </span>
                <span className="cz-wiz-req">*</span>
              </label>
              <input
                id="cz-collab-appid"
                type="text"
                className={`cz-input${fieldErrors.appId ? ' is-invalid' : ''}`}
                aria-invalid={Boolean(fieldErrors.appId)}
                placeholder={
                  isFeishu ? 'cli_xxxxxxxxxx' : isDingtalk ? 'dingxxxxxxxxxx' : 'wwxxxxxxxxxx'
                }
                value={form.appId}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, appId: e.target.value }));
                  if (e.target.value.trim()) clearFieldError('appId');
                }}
              />
              {fieldErrors.appId && (
                <div className="cz-wiz-field-error" role="alert">
                  {fieldErrors.appId}
                </div>
              )}
            </div>

            <div className="cz-wiz-field">
              <div className="cz-wiz-label-row">
                <label className="cz-wiz-label" htmlFor="cz-collab-secret">
                  <span>
                    {isFeishu
                      ? '飞书 App Secret'
                      : isDingtalk
                        ? 'Client Secret'
                        : '应用 CorpSecret'}
                  </span>
                  {!savedAppSecretMeta?.hasSecret && <span className="cz-wiz-req">*</span>}
                </label>
                {savedAppSecretMeta?.hasSecret && (
                  <span className="cz-badge cz-secret-saved-badge">
                    <LockKeyhole size={12} /> 已保存 {savedAppSecretMeta.maskedPreview}
                  </span>
                )}
              </div>
              <div className="cz-wiz-secret-wrap">
                <input
                  id="cz-collab-secret"
                  type={revealedAppSecret ? 'text' : 'password'}
                  autoComplete="off"
                  className={`cz-input${fieldErrors.appSecret ? ' is-invalid' : ''}`}
                  aria-invalid={Boolean(fieldErrors.appSecret)}
                  placeholder={
                    savedAppSecretMeta?.hasSecret
                      ? `已加密保存（${savedAppSecretMeta.maskedPreview}），留空保持不变`
                      : '粘贴应用密钥（本机 .secrets 隔离存储）'
                  }
                  value={form.appSecret}
                  onChange={(e) => {
                    setForm((prev) => ({ ...prev, appSecret: e.target.value }));
                    if (e.target.value.trim()) clearFieldError('appSecret');
                  }}
                />
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  onClick={() => setRevealedAppSecret((v) => !v)}
                >
                  {revealedAppSecret ? '隐藏' : '显示'}
                </button>
              </div>
              {fieldErrors.appSecret && (
                <div className="cz-wiz-field-error" role="alert">
                  {fieldErrors.appSecret}
                </div>
              )}
            </div>

            {isWecomOffice && (
              <div className="cz-wiz-field">
                <label className="cz-wiz-label" htmlFor="cz-collab-agentid">
                  <span>企业微信应用 AgentId（可选）</span>
                </label>
                <input
                  id="cz-collab-agentid"
                  type="text"
                  className="cz-input"
                  placeholder="例如 1000002"
                  value={form.agentId}
                  onChange={(e) => setForm((prev) => ({ ...prev, agentId: e.target.value }))}
                />
              </div>
            )}

            {isWecomArchive && (
              <>
                <div className="cz-wiz-field">
                  <label className="cz-wiz-label" htmlFor="cz-collab-archive-endpoint">
                    <span>企业会话存档官方代理接口地址（可选）</span>
                  </label>
                  <input
                    id="cz-collab-archive-endpoint"
                    type="text"
                    className="cz-input"
                    placeholder="例如 https://internal-archive.company.local/api/messages"
                    value={form.archiveEndpoint}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, archiveEndpoint: e.target.value }))
                    }
                  />
                </div>

                <div className="cz-wiz-field">
                  <div className="cz-wiz-label-row">
                    <label className="cz-wiz-label" htmlFor="cz-collab-archive-key">
                      <span>企业会话存档超管私钥</span>
                      {!savedArchiveKeyMeta?.hasSecret && <span className="cz-wiz-req">*</span>}
                    </label>
                    {savedArchiveKeyMeta?.hasSecret && (
                      <span className="cz-badge cz-secret-saved-badge">
                        <LockKeyhole size={12} /> 已保存 {savedArchiveKeyMeta.maskedPreview}
                      </span>
                    )}
                  </div>
                  <div className="cz-wiz-secret-wrap">
                    <input
                      id="cz-collab-archive-key"
                      type={revealedArchiveKey ? 'text' : 'password'}
                      autoComplete="off"
                      className={`cz-input${fieldErrors.archivePrivateKey ? ' is-invalid' : ''}`}
                      aria-invalid={Boolean(fieldErrors.archivePrivateKey)}
                      placeholder={
                        savedArchiveKeyMeta?.hasSecret
                          ? `已加密保存（${savedArchiveKeyMeta.maskedPreview}），留空保持不变`
                          : 'PEM 私钥或企业存档令牌（本机 0600 隔离）'
                      }
                      value={form.archivePrivateKey}
                      onChange={(e) => {
                        setForm((prev) => ({ ...prev, archivePrivateKey: e.target.value }));
                        if (e.target.value.trim()) clearFieldError('archivePrivateKey');
                      }}
                    />
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      onClick={() => setRevealedArchiveKey((v) => !v)}
                    >
                      {revealedArchiveKey ? '隐藏' : '显示'}
                    </button>
                  </div>
                  {fieldErrors.archivePrivateKey && (
                    <div className="cz-wiz-field-error" role="alert">
                      {fieldErrors.archivePrivateKey}
                    </div>
                  )}
                </div>
              </>
            )}

            {activeEntry.guideStep && (
              <details className="cz-sync-help">
                <summary>{activeEntry.guideStep.title}</summary>
                <ol>
                  {activeEntry.guideStep.steps.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ol>
                {activeEntry.guideStep.actionLink &&
                  isSafeHttpUrl(activeEntry.guideStep.actionLink.url) && (
                    <a
                      href={activeEntry.guideStep.actionLink.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {activeEntry.guideStep.actionLink.label}{' '}
                      <ExternalLink size={13} aria-hidden="true" />
                    </a>
                  )}
              </details>
            )}

            {testResult && (
              <div
                role="status"
                className={`cz-wizard-result-banner ${testResult.ok ? 'is-ok' : 'is-error'}`}
              >
                <strong>{testResult.summary}</strong>
                {testResult.hint && <p>{testResult.hint}</p>}
              </div>
            )}

            <div className="cz-wiz-advanced">
              <button
                type="button"
                className="cz-wiz-advanced-toggle"
                aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen((v) => !v)}
              >
                高级选项 <ChevronDown size={15} className={advancedOpen ? 'is-open' : undefined} />
              </button>
              {advancedOpen && (
                <div className="cz-wiz-advanced-body">
                  {!isWecomArchive && (
                    <>
                      <label className="cz-wiz-checkbox-row">
                        <input
                          type="checkbox"
                          checked={form.enableDocs}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, enableDocs: e.target.checked }))
                          }
                        />
                        <span className="cz-wiz-checkbox-label">同步云文档 / 微盘文件列表</span>
                      </label>
                      <label className="cz-wiz-checkbox-row">
                        <input
                          type="checkbox"
                          checked={form.enableCalendar}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, enableCalendar: e.target.checked }))
                          }
                        />
                        <span className="cz-wiz-checkbox-label">同步主日历近期日程</span>
                      </label>
                      {!isDingtalk && (
                        <label className="cz-wiz-checkbox-row">
                          <input
                            type="checkbox"
                            checked={form.enableMessages}
                            onChange={(e) =>
                              setForm((prev) => ({ ...prev, enableMessages: e.target.checked }))
                            }
                          />
                          <span className="cz-wiz-checkbox-label">
                            同步指定群聊 / 机器人收件箱消息
                          </span>
                        </label>
                      )}
                    </>
                  )}

                  {isFeishu && (
                    <div className="cz-wiz-field">
                      <label className="cz-wiz-label" htmlFor="cz-collab-chatids">
                        指定只读群聊 ID（可选）
                      </label>
                      <div className="cz-wiz-tags-input-row">
                        <input
                          id="cz-collab-chatids"
                          type="text"
                          className="cz-input"
                          placeholder="例如 oc_xxxxx（回车添加）"
                          value={form.chatIdDraft}
                          onChange={(e) =>
                            setForm((prev) => ({ ...prev, chatIdDraft: e.target.value }))
                          }
                          onBlur={() => {
                            commitChatIdDraft();
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitChatIdDraft();
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact"
                          onClick={() => {
                            commitChatIdDraft();
                          }}
                        >
                          添加
                        </button>
                      </div>
                      {form.chatIds.length > 0 && (
                        <div className="cz-wiz-tags-list">
                          {form.chatIds.map((cid) => (
                            <span key={cid} className="cz-wiz-tag-chip">
                              <span>{cid}</span>
                              <button
                                type="button"
                                aria-label={`移除 ${cid}`}
                                onClick={() =>
                                  setForm((prev) => ({
                                    ...prev,
                                    chatIds: prev.chatIds.filter((c) => c !== cid)
                                  }))
                                }
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {!isWecomArchive && (
                    <div className="cz-wiz-field">
                      <label className="cz-wiz-label" htmlFor="cz-collab-lookback">
                        日程与消息回溯天数
                      </label>
                      <input
                        id="cz-collab-lookback"
                        type="number"
                        min={1}
                        max={180}
                        className="cz-input"
                        value={form.lookbackDays}
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          setForm((prev) => ({
                            ...prev,
                            lookbackDays: Number.isFinite(n) && n > 0 ? Math.min(180, Math.floor(n)) : 14
                          }));
                        }}
                      />
                    </div>
                  )}

                  {isWecomArchive && (
                    <div className="cz-wiz-field">
                      <label className="cz-wiz-label" htmlFor="cz-collab-archive-agentid">
                        企业微信应用 AgentId（可选）
                      </label>
                      <input
                        id="cz-collab-archive-agentid"
                        type="text"
                        className="cz-input"
                        placeholder="例如 1000002"
                        value={form.agentId}
                        onChange={(e) => setForm((prev) => ({ ...prev, agentId: e.target.value }))}
                      />
                    </div>
                  )}

                  <div className="cz-wiz-field">
                    <label className="cz-wiz-label" htmlFor="cz-collab-apibase">
                      私有化部署 API 基址（可选，公有云留空）
                    </label>
                    <input
                      id="cz-collab-apibase"
                      type="text"
                      className="cz-input"
                      placeholder="留空自动使用官方公有云 API 地址"
                      value={form.apiBaseUrl}
                      onChange={(e) => setForm((prev) => ({ ...prev, apiBaseUrl: e.target.value }))}
                    />
                  </div>

                  <button
                    type="button"
                    className="cz-btn"
                    disabled={testing || saving}
                    onClick={() => void handleRunTest()}
                  >
                    {testing ? '正在检测…' : '测试连接'}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {view !== 'pick' && (
          <div className="cz-wiz-footnote">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>100% 走官方开放平台只读 API，应用密钥仅隔离保存在本机 .secrets/。</span>
          </div>
        )}
      </div>

      {/* Footer */}
      {view === 'list' && (
        <div className="cz-wizard-foot cz-session-foot">
          {scheduleDirty && (
            <button
              type="button"
              className="cz-btn"
              disabled={saving || testing}
              onClick={() => void handleSaveSchedule()}
            >
              保存同步设置
            </button>
          )}
          {accounts.length > 0 ? (
            <button
              type="button"
              className="cz-btn is-primary"
              disabled={saving || testing}
              onClick={() => void handleSyncAll()}
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>
                {saving
                  ? '正在同步…'
                  : accounts.length > 1
                    ? '立即同步全部'
                    : '立即同步'}
              </span>
            </button>
          ) : (
            <button type="button" className="cz-btn" onClick={onClose}>
              关闭
            </button>
          )}
        </div>
      )}

      {view === 'form' && (
        <div className="cz-wizard-foot cz-session-foot">
          {advancedOpen && (
            <button
              type="button"
              className="cz-btn"
              disabled={saving || testing}
              onClick={() => void handleSaveAccount(false)}
            >
              仅保存
            </button>
          )}
          <button
            type="button"
            className="cz-btn is-primary"
            disabled={saving || testing}
            onClick={() => void handleSaveAccount(true)}
          >
            {saving
              ? '正在同步…'
              : editingAccount
                ? '保存并同步'
                : '添加并同步'}
          </button>
        </div>
      )}
    </>
  );
};
