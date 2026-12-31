import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  LockKeyhole,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  checkLocalPath,
  deleteConnectorConfig,
  fetchCommonDirs,
  saveConnectorConfig,
  syncConnector,
  testConnector
} from '../hooks/useV2Api.js';
import type {
  CommonDirItem,
  ConnectorSummary,
  ConnectorSyncResponse,
  ConnectorTestResponse,
  KbStats,
  WizardField,
  WizardStep
} from '../types/v2.js';
import { isSafeHttpUrl } from '../utils/safeHighlight.js';
import {
  CALENDAR_FEATURES_TEMPORARILY_DELISTED,
  TEMPORARILY_DELISTED_CALENDAR_FIELD_KEYS
} from './connectorVisibility.js';
import {
  detectConfiguredSubEntry,
  findConnectorSubEntry,
  getConnectorEntrySpec,
  type ConnectorQuickAction,
  type ConnectorSubEntry,
  type EntryConfigStep,
  type EntryFieldOverride
} from './connectorEntries.js';
import { IndustryRadarManager } from './IndustryRadarManager.js';
import { LocalSourceImport, LOCAL_SOURCES } from './LocalSourceImport.js';
import { SourceIcon } from './SourceIcon.js';
import { WorkCollabManager } from './WorkCollabManager.js';

export interface ConnectorWizardModalProps {
  open: boolean;
  connector: ConnectorSummary | null;
  initialEntryId?: string | null;
  onClose: () => void;
  onSaved?: (connector?: ConnectorSummary, kbStats?: KbStats) => void;
  onImportBills?: (scanId: string, count: number) => Promise<void>;
  onQuickAction?: (action: ConnectorQuickAction, connector: ConnectorSummary) => void;
}

const SYNC_INTERVAL_OPTIONS = [
  { value: 0, label: '仅手动同步' },
  { value: 15, label: '每 15 分钟' },
  { value: 30, label: '每 30 分钟（推荐）' },
  { value: 60, label: '每 1 小时' },
  { value: 120, label: '每 2 小时' },
  { value: 180, label: '每 3 小时' },
  { value: 360, label: '每 6 小时' },
  { value: 1440, label: '每天一次' }
];

const AGENT_LOG_SOURCE_PRESETS: ReadonlyArray<{ id: string; label: string; pathHint: string }> = [
  { id: 'codex', label: 'Codex', pathHint: '~/.codex/sessions' },
  { id: 'claude-code', label: 'Claude Code', pathHint: '~/.claude/projects' },
  { id: 'antigravity', label: 'Antigravity', pathHint: '~/.gemini/antigravity/brain' },
  { id: 'opencode', label: 'OpenCode', pathHint: '~/.local/share/opencode' },
  { id: 'cursor', label: 'Cursor', pathHint: '~/.cursor' },
  { id: 'gemini-cli', label: 'Gemini CLI', pathHint: '~/.gemini/tmp' }
];

type RenderStep =
  | { kind: 'config'; id: string; config: EntryConfigStep }
  | { kind: 'manifest'; id: string; step: WizardStep }
  | { kind: 'finish'; id: string };

interface EmailAccountItem {
  id: string;
  provider: string;
  email: string;
  secretKey: string;
  host?: string;
  port?: number;
  tls?: boolean;
  mailboxes?: string[];
  lookbackDays?: number;
  maxPerSync?: number;
  skipNoise?: boolean;
  enabled?: boolean;
}

function parseEmailAccountsFromConnector(connector: ConnectorSummary): EmailAccountItem[] {
  if (connector.id !== 'email-imap') return [];
  const raw = connector.settings ?? {};
  if (Array.isArray(raw.accounts)) {
    const list: EmailAccountItem[] = [];
    for (let i = 0; i < raw.accounts.length; i += 1) {
      const item = raw.accounts[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const email = typeof rec.email === 'string' ? rec.email.trim() : '';
      if (!email) continue;
      const provider =
        typeof rec.provider === 'string' && rec.provider.trim()
          ? rec.provider.trim().toLowerCase()
          : '163';
      const id =
        typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `acc-${i + 1}`;
      const secretKey =
        typeof rec.secretKey === 'string' && rec.secretKey.trim()
          ? rec.secretKey.trim()
          : 'authCode';
      list.push({
        id,
        provider,
        email,
        secretKey,
        host: typeof rec.host === 'string' ? rec.host : undefined,
        port: typeof rec.port === 'number' && Number.isFinite(rec.port) ? rec.port : undefined,
        tls: typeof rec.tls === 'boolean' ? rec.tls : undefined,
        mailboxes: Array.isArray(rec.mailboxes)
          ? rec.mailboxes.map((v) => String(v).trim()).filter(Boolean)
          : undefined,
        lookbackDays:
          typeof rec.lookbackDays === 'number' && Number.isFinite(rec.lookbackDays)
            ? rec.lookbackDays
            : undefined,
        maxPerSync:
          typeof rec.maxPerSync === 'number' && Number.isFinite(rec.maxPerSync)
            ? rec.maxPerSync
            : undefined,
        skipNoise: typeof rec.skipNoise === 'boolean' ? rec.skipNoise : undefined,
        enabled: rec.enabled !== false
      });
    }
    return list;
  }

  const legacyEmail = typeof raw.email === 'string' ? raw.email.trim() : '';
  if (!connector.configured || !legacyEmail) return [];
  const legacyProvider =
    typeof raw.provider === 'string' && raw.provider.trim()
      ? raw.provider.trim().toLowerCase()
      : '163';
  return [
    {
      id: 'legacy',
      provider: legacyProvider,
      email: legacyEmail,
      secretKey: 'authCode',
      host: typeof raw.host === 'string' ? raw.host : undefined,
      port: typeof raw.port === 'number' && Number.isFinite(raw.port) ? raw.port : undefined,
      tls: typeof raw.tls === 'boolean' ? raw.tls : undefined,
      mailboxes: Array.isArray(raw.mailboxes)
        ? raw.mailboxes.map((v) => String(v).trim()).filter(Boolean)
        : undefined,
      lookbackDays:
        typeof raw.lookbackDays === 'number' && Number.isFinite(raw.lookbackDays)
          ? raw.lookbackDays
          : undefined,
      maxPerSync:
        typeof raw.maxPerSync === 'number' && Number.isFinite(raw.maxPerSync)
          ? raw.maxPerSync
          : undefined,
      skipNoise: typeof raw.skipNoise === 'boolean' ? raw.skipNoise : undefined,
      enabled: true
    }
  ];
}

function buildDefaultEmailFormSettings(
  connector: ConnectorSummary,
  entry: ConnectorSubEntry | null
): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const step of connector.manifest.wizard.steps) {
    for (const field of step.fields) {
      if (isSecretField(field)) continue;
      if (field.defaultValue !== undefined) {
        defaults[field.key] = Array.isArray(field.defaultValue)
          ? [...field.defaultValue]
          : field.defaultValue;
      } else if (field.type === 'tags') {
        defaults[field.key] = [];
      } else if (field.type === 'checkbox') {
        defaults[field.key] = false;
      } else {
        defaults[field.key] = '';
      }
    }
  }
  return applyEntryPresets(defaults, entry);
}

function buildEmailAccountFormSettings(
  connector: ConnectorSummary,
  account: EmailAccountItem,
  entry: ConnectorSubEntry | null
): Record<string, unknown> {
  const base = buildDefaultEmailFormSettings(connector, entry);
  return {
    ...base,
    provider: account.provider,
    email: account.email,
    host: account.provider === 'custom' ? (account.host ?? '') : '',
    ...(account.port !== undefined ? { port: account.port } : {}),
    ...(account.tls !== undefined ? { tls: account.tls } : {}),
    ...(account.mailboxes && account.mailboxes.length > 0 ? { mailboxes: [...account.mailboxes] } : {}),
    ...(account.lookbackDays !== undefined ? { lookbackDays: account.lookbackDays } : {}),
    ...(account.maxPerSync !== undefined ? { maxPerSync: account.maxPerSync } : {}),
    ...(account.skipNoise !== undefined ? { skipNoise: account.skipNoise } : {})
  };
}

function generateEmailAccountId(existingIds: Set<string>): string {
  for (let i = 0; i < 8; i += 1) {
    const candidate = `acc_${Math.random().toString(36).slice(2, 10)}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `acc_${Date.now().toString(36)}`;
}

function buildMultiEmailSettingsPayload(accounts: EmailAccountItem[]): Record<string, unknown> {
  const primary = accounts[0];
  if (!primary) {
    return { accounts: [] };
  }
  return {
    provider: primary.provider,
    email: primary.email,
    host: primary.provider === 'custom' ? (primary.host ?? '') : '',
    ...(primary.port !== undefined ? { port: primary.port } : {}),
    ...(primary.tls !== undefined ? { tls: primary.tls } : {}),
    mailboxes: primary.mailboxes && primary.mailboxes.length > 0 ? primary.mailboxes : ['INBOX'],
    lookbackDays: primary.lookbackDays ?? 30,
    maxPerSync: primary.maxPerSync ?? 50,
    skipNoise: primary.skipNoise ?? true,
    accounts
  };
}

function isSecretField(field: WizardField): boolean {
  return field.secret === true || field.type === 'password';
}

function shouldShowField(field: WizardField, values: Record<string, unknown>): boolean {
  if (!field.showWhen) return true;
  const current = values[field.showWhen.field];
  const expected = field.showWhen.equals;
  if (Array.isArray(expected)) {
    return expected.includes(String(current ?? ''));
  }
  if (typeof expected === 'boolean') {
    return Boolean(current) === expected;
  }
  return String(current ?? '') === expected;
}

function parseTagInput(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildInitialFormState(connector: ConnectorSummary): {
  settings: Record<string, unknown>;
  secrets: Record<string, string>;
} {
  const initSettings: Record<string, unknown> = { ...(connector.settings ?? {}) };
  const initSecrets: Record<string, string> = {};

  for (const step of connector.manifest.wizard.steps) {
    for (const field of step.fields) {
      if (isSecretField(field)) {
        initSecrets[field.key] = '';
        continue;
      }
      if (initSettings[field.key] === undefined && field.defaultValue !== undefined) {
        initSettings[field.key] = Array.isArray(field.defaultValue)
          ? [...field.defaultValue]
          : field.defaultValue;
      } else if (field.type === 'tags' && typeof initSettings[field.key] === 'string') {
        initSettings[field.key] = parseTagInput(String(initSettings[field.key]));
      } else if (field.type === 'textarea' && Array.isArray(initSettings[field.key])) {
        initSettings[field.key] = (initSettings[field.key] as string[]).join('\n');
      }
    }
  }

  return { settings: initSettings, secrets: initSecrets };
}

function applyEntryPresets(
  base: Record<string, unknown>,
  entry: ConnectorSubEntry | null
): Record<string, unknown> {
  if (!entry?.presetSettings) return base;
  const next = { ...base };
  for (const [key, value] of Object.entries(entry.presetSettings)) {
    next[key] = Array.isArray(value) ? [...value] : value;
  }
  return next;
}

function stripStepPrefix(title: string): string {
  return title.replace(/^第\s*\d+\s*步\s*[·・:：-]\s*/, '').trim() || title;
}

export const ConnectorWizardModal: React.FC<ConnectorWizardModalProps> = ({
  open,
  connector,
  initialEntryId,
  onClose,
  onSaved,
  onImportBills,
  onQuickAction
}) => {
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [settingsValues, setSettingsValues] = useState<Record<string, unknown>>({});
  const [secretValues, setSecretValues] = useState<Record<string, string>>({});
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const [tagDrafts, setTagDrafts] = useState<Record<string, string>>({});
  const [intervalMinutes, setIntervalMinutes] = useState<number>(30);
  const [enabled, setEnabled] = useState<boolean>(true);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectorTestResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncResult, setSyncResult] = useState<ConnectorSyncResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // Multi-account state for email-imap
  const [emailAccounts, setEmailAccounts] = useState<EmailAccountItem[]>([]);
  const [emailView, setEmailView] = useState<'list' | 'pick' | 'form'>('pick');
  const [editingEmailId, setEditingEmailId] = useState<string | null>(null);
  const [confirmRemoveEmailId, setConfirmRemoveEmailId] = useState<string | null>(null);
  const [emailListNotice, setEmailListNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [latestSecrets, setLatestSecrets] = useState<ConnectorSummary['secrets'] | null>(null);
  const [savedSchedule, setSavedSchedule] = useState<{ enabled: boolean; intervalMinutes: number }>({
    enabled: true,
    intervalMinutes: 30
  });

  // Local folder quick-pick & live path validation state
  const [commonDirs, setCommonDirs] = useState<CommonDirItem[]>([]);
  const [draftPathStatus, setDraftPathStatus] = useState<{
    path: string;
    status: 'checking' | 'ok' | 'not-dir' | 'missing';
  } | null>(null);
  const [tagPathStatuses, setTagPathStatuses] = useState<
    Record<string, 'checking' | 'ok' | 'not-dir' | 'missing'>
  >({});

  const manifest = connector?.manifest;
  const isAgentLog = connector?.id === 'agent-logs';
  const isEmailImap = connector?.id === 'email-imap';
  const effectiveSecrets = latestSecrets ?? connector?.secrets;
  const localSource = connector && LOCAL_SOURCES[connector.id];
  const entrySpec = useMemo(
    () => (connector ? getConnectorEntrySpec(connector.id) : null),
    [connector]
  );

  const activeEntry = useMemo(
    () => (connector ? findConnectorSubEntry(connector.id, selectedEntryId) : null),
    [connector, selectedEntryId]
  );

  const configuredEntry = useMemo(
    () =>
      connector
        ? detectConfiguredSubEntry(connector.id, connector.configured, connector.settings)
        : null,
    [connector]
  );

  const editingEmailAccount = useMemo(
    () =>
      isEmailImap && editingEmailId
        ? emailAccounts.find((a) => a.id === editingEmailId) ?? null
        : null,
    [isEmailImap, editingEmailId, emailAccounts]
  );

  const emailCountByProvider = useMemo(() => {
    const map = new Map<string, number>();
    for (const acc of emailAccounts) {
      map.set(acc.provider, (map.get(acc.provider) ?? 0) + 1);
    }
    return map;
  }, [emailAccounts]);

  const manifestFieldMap = useMemo(() => {
    const map = new Map<string, WizardField>();
    if (!manifest) return map;
    for (const step of manifest.wizard.steps) {
      for (const field of step.fields) {
        map.set(field.key, field);
      }
    }
    return map;
  }, [manifest]);

  // Build focused single-step sequence for the active entry (or manifest fallback)
  const steps = useMemo<RenderStep[]>(() => {
    if (!manifest) return [];
    if (entrySpec) {
      if (!activeEntry) return [];
      return activeEntry.configStep
        ? [{ kind: 'config', id: activeEntry.id, config: activeEntry.configStep }]
        : [];
    }

    return [
      ...manifest.wizard.steps.map((step) => ({
        kind: 'manifest' as const,
        id: step.id,
        step
      })),
      { kind: 'finish' as const, id: 'test-and-sync' }
    ];
  }, [manifest, entrySpec, activeEntry]);

  // Group entries for the picker view
  const groupedEntries = useMemo(() => {
    if (!entrySpec) return [];
    const groups: Array<{ label: string; items: ConnectorSubEntry[] }> = [];
    const indexByLabel = new Map<string, number>();

    for (const entry of entrySpec.entries) {
      const label = entry.group ?? '';
      const existingIdx = indexByLabel.get(label);
      if (existingIdx !== undefined) {
        groups[existingIdx].items.push(entry);
      } else {
        indexByLabel.set(label, groups.length);
        groups.push({ label, items: [entry] });
      }
    }
    return groups;
  }, [entrySpec]);

  const initKeyRef = useRef<string | null>(null);
  const callbacksRef = useRef({ onClose, onQuickAction });
  callbacksRef.current = { onClose, onQuickAction };

  // Initialize state cleanly once per modal open session (immune to parent SSE / reload re-renders)
  useEffect(() => {
    if (!open || !connector) {
      initKeyRef.current = null;
      return;
    }

    const sessionKey = `${connector.id}::${initialEntryId ?? ''}`;
    if (initKeyRef.current === sessionKey) return;
    initKeyRef.current = sessionKey;

    const { settings: baseSettings, secrets: baseSecrets } = buildInitialFormState(connector);
    const spec = getConnectorEntrySpec(connector.id);
    const explicitEntry = findConnectorSubEntry(connector.id, initialEntryId);
    const detectedEntry =
      connector.configured
        ? detectConfiguredSubEntry(connector.id, connector.configured, connector.settings)
        : null;

    if (explicitEntry?.quickAction && callbacksRef.current.onQuickAction) {
      callbacksRef.current.onClose();
      callbacksRef.current.onQuickAction(explicitEntry.quickAction, connector);
      return;
    }

    const initInterval = connector.configured
      ? connector.intervalMinutes
      : connector.manifest.defaultIntervalMinutes;
    const initEnabled = connector.configured ? connector.enabled : true;

    setStepIndex(0);
    setAdvancedOpen(false);
    setSecretValues(baseSecrets);
    setRevealedSecrets({});
    setTagDrafts({});
    setIntervalMinutes(initInterval);
    setEnabled(initEnabled);
    setSavedSchedule({ enabled: initEnabled, intervalMinutes: initInterval });
    setLatestSecrets(null);
    setConfirmRemoveEmailId(null);
    setEmailListNotice(null);
    setTestResult(null);
    setSyncResult(null);
    setErrorMsg(null);
    setFieldErrors({});
    setDraftPathStatus(null);
    setTagPathStatuses({});

    if (connector.id === 'email-imap') {
      const parsedAccounts = parseEmailAccountsFromConnector(connector);
      setEmailAccounts(parsedAccounts);
      if (parsedAccounts.length > 0) {
        if (explicitEntry) {
          const matching = parsedAccounts.filter((acc) => acc.provider === explicitEntry.id);
          if (matching.length === 1) {
            setEditingEmailId(matching[0].id);
            setSelectedEntryId(explicitEntry.id);
            setSettingsValues(buildEmailAccountFormSettings(connector, matching[0], explicitEntry));
            setEmailView('form');
          } else if (matching.length > 1) {
            setEditingEmailId(null);
            setSelectedEntryId(null);
            setSettingsValues(baseSettings);
            setEmailView('list');
          } else {
            setEditingEmailId(null);
            setSelectedEntryId(explicitEntry.id);
            setSettingsValues(buildDefaultEmailFormSettings(connector, explicitEntry));
            setEmailView('form');
          }
        } else {
          setEditingEmailId(null);
          setSelectedEntryId(null);
          setSettingsValues(baseSettings);
          setEmailView('list');
        }
      } else {
        setEditingEmailId(null);
        if (explicitEntry) {
          setSelectedEntryId(explicitEntry.id);
          setSettingsValues(buildDefaultEmailFormSettings(connector, explicitEntry));
          setEmailView('form');
        } else {
          setSelectedEntryId(null);
          setSettingsValues(baseSettings);
          setEmailView('pick');
        }
      }
      return;
    }

    setEmailAccounts([]);
    setEditingEmailId(null);
    setEmailView('pick');

    const chosenEntry = explicitEntry ?? detectedEntry ??
      (localSource ? findConnectorSubEntry(connector.id, localSource.entry) : null);
    // A multi-source selection can be a subset of the auto-all preset. Never
    // expand a saved selection or reset a directory-only setup on reopen.
    const reuseSettings = connector.configured &&
      (!explicitEntry || explicitEntry.id === detectedEntry?.id);
    if (isAgentLog && reuseSettings) {
      const hasDirs = Array.isArray(baseSettings.directories) && baseSettings.directories.length > 0;
      if (!connector.settings.sources && hasDirs) baseSettings.sources = [];
      if (!hasDirs && Array.isArray(baseSettings.sources) && !baseSettings.sources.length) {
        baseSettings.sources = manifestFieldMap.get('sources')?.defaultValue;
      }
    }
    const mergedSettings = reuseSettings || (localSource && !explicitEntry && !isAgentLog)
      ? baseSettings
      : applyEntryPresets(baseSettings, chosenEntry);
    if (connector.id === 'local-docs' && explicitEntry && !reuseSettings && !connector.configured) {
      mergedSettings.directories = [];
    }
    if (localSource && !isAgentLog && connector.id !== 'local-docs') {
      mergedSettings.discoverExports ??= !(
        mergedSettings.watchDir || mergedSettings.exportDir || mergedSettings.importDir
      );
    }

    setSelectedEntryId(spec ? chosenEntry?.id ?? null : null);
    setSettingsValues(mergedSettings);
  }, [open, connector, initialEntryId, isAgentLog, manifestFieldMap, localSource]);

  const currentStep = steps[stepIndex] ?? steps[0];
  const hasDirectoriesFieldOnStep = useMemo(() => {
    if (!open || !currentStep) return false;
    if (currentStep.kind === 'config') {
      return currentStep.config.primaryFields.includes('directories');
    }
    if (currentStep.kind === 'manifest') {
      return currentStep.step.fields.some((f) => f.key === 'directories');
    }
    return false;
  }, [open, currentStep]);

  // Fetch common OS directories whenever the local-folder step is active
  useEffect(() => {
    if (!open || !hasDirectoriesFieldOnStep || isAgentLog) return;
    let cancelled = false;
    void fetchCommonDirs()
      .then((res) => {
        if (!cancelled) {
          setCommonDirs(res.dirs ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) setCommonDirs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, hasDirectoriesFieldOnStep, isAgentLog]);

  // Live-check typed directory path draft with short debounce
  const directoriesDraft = tagDrafts.directories ?? '';
  useEffect(() => {
    if (!open || !hasDirectoriesFieldOnStep) {
      setDraftPathStatus(null);
      return;
    }
    const trimmed = directoriesDraft.trim();
    if (!trimmed) {
      setDraftPathStatus(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setDraftPathStatus({ path: trimmed, status: 'checking' });
      void checkLocalPath(trimmed)
        .then((res) => {
          if (cancelled) return;
          setDraftPathStatus({
            path: trimmed,
            status: res.exists ? (res.isDirectory ? 'ok' : 'not-dir') : 'missing'
          });
        })
        .catch(() => {
          if (!cancelled) {
            setDraftPathStatus({ path: trimmed, status: 'missing' });
          }
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, hasDirectoriesFieldOnStep, directoriesDraft]);

  const verifyDirectoryPath = useCallback((dirPath: string) => {
    const trimmed = dirPath.trim();
    if (!trimmed) return;
    setTagPathStatuses((prev) => ({ ...prev, [trimmed]: 'checking' }));
    void checkLocalPath(trimmed)
      .then((res) => {
        setTagPathStatuses((prev) => ({
          ...prev,
          [trimmed]: res.exists ? (res.isDirectory ? 'ok' : 'not-dir') : 'missing'
        }));
      })
      .catch(() => {
        setTagPathStatuses((prev) => ({ ...prev, [trimmed]: 'missing' }));
      });
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.key === 'Escape' || e.key === 'Esc') && !e.isComposing && !saving && !testing) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, saving, testing, onClose]);

  if (!open || !connector || !manifest) return null;

  const isEmailListMode = isEmailImap && emailView === 'list';
  const isPickerMode = isEmailImap ? emailView === 'pick' : Boolean(entrySpec && !activeEntry);
  const emailScheduleDirty =
    isEmailImap &&
    (enabled !== savedSchedule.enabled || intervalMinutes !== savedSchedule.intervalMinutes);
  const isLastStep = steps.length > 0 && stepIndex === steps.length - 1;
  const progressPct = steps.length > 0 ? ((stepIndex + 1) / steps.length) * 100 : 0;

  const getSavedSecretMeta = (fieldKey: string) => {
    if (isEmailImap) {
      if (!editingEmailAccount) return undefined;
      return effectiveSecrets?.keys?.[editingEmailAccount.secretKey];
    }
    return activeEntry?.id === configuredEntry?.id
      ? effectiveSecrets?.keys?.[fieldKey]
      : undefined;
  };

  const clearFieldError = (key: string) => {
    setFieldErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const commitPendingTagDrafts = (): Record<string, unknown> => {
    const merged: Record<string, unknown> = { ...settingsValues };
    let changed = false;
    const newlyAddedDirs: string[] = [];
    for (const [key, draft] of Object.entries(tagDrafts)) {
      const additions = parseTagInput(draft);
      if (additions.length === 0) continue;
      const existing = Array.isArray(merged[key]) ? (merged[key] as string[]) : [];
      const nextList = Array.from(new Set([...existing, ...additions]));
      merged[key] = nextList;
      if (key === 'directories') {
        newlyAddedDirs.push(...additions);
      }
      changed = true;
    }
    if (changed) {
      setSettingsValues(merged);
      setTagDrafts({});
      setDraftPathStatus(null);
      if (newlyAddedDirs.length > 0) {
        clearFieldError('directories');
        for (const dir of newlyAddedDirs) {
          verifyDirectoryPath(dir);
        }
      }
    }
    return merged;
  };

  const validateCurrentStep = (committedSettings: Record<string, unknown>): boolean => {
    if (!currentStep) return true;
    let fieldsToCheck: Array<{ field: WizardField; override?: EntryFieldOverride }> = [];
    if (currentStep.kind === 'config') {
      fieldsToCheck = currentStep.config.primaryFields.flatMap((key) => {
        const field = manifestFieldMap.get(key);
        if (!field) return [];
        const override = currentStep.config.fieldOverrides?.[key];
        return override ? [{ field, override }] : [{ field }];
      });
    } else if (currentStep.kind === 'manifest') {
      fieldsToCheck = currentStep.step.fields.map((field) => ({ field }));
    } else {
      return true;
    }

    const nextErrors: Record<string, string> = {};
    for (const { field, override } of fieldsToCheck) {
      if (!field.required || !shouldShowField(field, committedSettings)) continue;
      const label = override?.label ?? field.label;

      if (field.key === 'directories') {
        const dirs = Array.isArray(committedSettings.directories)
          ? (committedSettings.directories as string[]).filter((d) => String(d).trim().length > 0)
          : [];
        if (dirs.length === 0) {
          nextErrors.directories = '请先填写或选择一个本地目录路径';
        }
        continue;
      }

      if (isSecretField(field)) {
        const savedSecret = getSavedSecretMeta(field.key);
        const typedSecret = (secretValues[field.key] ?? '').trim();
        if (!savedSecret?.hasSecret && typedSecret.length === 0) {
          nextErrors[field.key] = `请先填写「${label}」`;
        }
        continue;
      }

      if (field.type === 'tags') {
        const arr = Array.isArray(committedSettings[field.key])
          ? (committedSettings[field.key] as string[]).filter((v) => String(v).trim().length > 0)
          : [];
        if (arr.length === 0) {
          nextErrors[field.key] = `请先添加至少一项「${label}」`;
        }
        continue;
      }

      const val = committedSettings[field.key];
      if (val === undefined || val === null || String(val).trim() === '') {
        nextErrors[field.key] = `请先填写「${label}」`;
      }
    }

    if (isEmailImap && !nextErrors.email) {
      const normalizedEmail = String(committedSettings.email ?? '').trim().toLowerCase();
      if (
        normalizedEmail &&
        emailAccounts.some(
          (acc) => acc.email.toLowerCase() === normalizedEmail && acc.id !== editingEmailId
        )
      ) {
        nextErrors.email = '该邮箱已在关联列表中，请直接在列表中编辑或填写其他邮箱';
      }
    }

    setFieldErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleSelectEntry = (entry: ConnectorSubEntry) => {
    if (entry.quickAction) {
      onClose();
      onQuickAction?.(entry.quickAction, connector);
      return;
    }

    if (isEmailImap) {
      setEditingEmailId(null);
      setSettingsValues(buildDefaultEmailFormSettings(connector, entry));
      setSecretValues({ authCode: '' });
      setRevealedSecrets({});
      setSelectedEntryId(entry.id);
      setEmailView('form');
      setStepIndex(0);
      setAdvancedOpen(false);
      setTestResult(null);
      setSyncResult(null);
      setErrorMsg(null);
      setFieldErrors({});
      return;
    }

    const committed = commitPendingTagDrafts();
    const isSameConfigured = configuredEntry?.id === entry.id;
    const nextSettings = isSameConfigured
      ? buildInitialFormState(connector).settings
      : applyEntryPresets(committed, entry);
    setSecretValues({});
    setRevealedSecrets({});

    setSettingsValues(nextSettings);
    setSelectedEntryId(entry.id);
    setStepIndex(0);
    setAdvancedOpen(false);
    setTestResult(null);
    setSyncResult(null);
    setErrorMsg(null);
    setFieldErrors({});
  };

  const handleBackToPicker = () => {
    commitPendingTagDrafts();
    setSelectedEntryId(null);
    if (isEmailImap) {
      setEditingEmailId(null);
      setEmailView('pick');
    }
    setStepIndex(0);
    setAdvancedOpen(false);
    setTestResult(null);
    setSyncResult(null);
    setErrorMsg(null);
    setFieldErrors({});
  };

  const handleBackToEmailList = () => {
    setSelectedEntryId(null);
    setEditingEmailId(null);
    setConfirmRemoveEmailId(null);
    setEmailView('list');
    setStepIndex(0);
    setAdvancedOpen(false);
    setTestResult(null);
    setSyncResult(null);
    setErrorMsg(null);
    setFieldErrors({});
  };

  const handleStartAddEmail = () => {
    setEditingEmailId(null);
    setSelectedEntryId(null);
    setConfirmRemoveEmailId(null);
    setEmailListNotice(null);
    setSecretValues({});
    setRevealedSecrets({});
    setTestResult(null);
    setSyncResult(null);
    setErrorMsg(null);
    setFieldErrors({});
    setEmailView('pick');
  };

  const handleEditEmailAccount = (acc: EmailAccountItem) => {
    const entry =
      findConnectorSubEntry('email-imap', acc.provider) ??
      findConnectorSubEntry('email-imap', 'custom');
    setEditingEmailId(acc.id);
    setSelectedEntryId(entry?.id ?? acc.provider);
    setSettingsValues(buildEmailAccountFormSettings(connector, acc, entry));
    setSecretValues({ authCode: '' });
    setRevealedSecrets({});
    setConfirmRemoveEmailId(null);
    setEmailListNotice(null);
    setAdvancedOpen(false);
    setTestResult(null);
    setSyncResult(null);
    setErrorMsg(null);
    setFieldErrors({});
    setEmailView('form');
  };

  const buildSanitizedPayload = (committedSettings = commitPendingTagDrafts()) => {
    const cleanedSettings: Record<string, unknown> = {};
    const cleanedSecrets: Record<string, string> = {};
    if (typeof committedSettings.discoverExports === 'boolean') {
      cleanedSettings.discoverExports = committedSettings.discoverExports;
    }

    for (const step of manifest.wizard.steps) {
      for (const field of step.fields) {
        if (!shouldShowField(field, committedSettings)) continue;

        if (isSecretField(field)) {
          const val = (secretValues[field.key] ?? '').trim();
          if (val.length > 0) {
            cleanedSecrets[field.key] = val;
          }
          continue;
        }

        const raw = committedSettings[field.key];
        if (field.type === 'number') {
          if (raw !== '' && raw !== undefined && raw !== null) {
            const num = Number(raw);
            if (!Number.isNaN(num)) cleanedSettings[field.key] = num;
          }
        } else if (field.type === 'checkbox') {
          cleanedSettings[field.key] = Boolean(raw);
        } else if (field.type === 'tags') {
          cleanedSettings[field.key] = Array.isArray(raw) ? raw : [];
        } else if (typeof raw === 'string') {
          cleanedSettings[field.key] = raw.trim();
        } else if (raw !== undefined) {
          cleanedSettings[field.key] = raw;
        }
      }
    }

    // Ensure preset-controlled keys (including cleared fields like host: '') are preserved
    if (activeEntry?.presetSettings) {
      for (const [key, presetVal] of Object.entries(activeEntry.presetSettings)) {
        if (!(key in cleanedSettings)) {
          const current = committedSettings[key];
          cleanedSettings[key] = current !== undefined ? current : presetVal;
        }
      }
    }

    return {
      settings: cleanedSettings,
      secrets: Object.keys(cleanedSecrets).length > 0 ? cleanedSecrets : undefined
    };
  };

  const handleAddTag = (fieldKey: string) => {
    const raw = tagDrafts[fieldKey] ?? '';
    const additions = parseTagInput(raw);
    if (additions.length === 0) return;
    setSettingsValues((prev) => {
      const existing = Array.isArray(prev[fieldKey]) ? (prev[fieldKey] as string[]) : [];
      return {
        ...prev,
        [fieldKey]: Array.from(new Set([...existing, ...additions]))
      };
    });
    setTagDrafts((prev) => ({ ...prev, [fieldKey]: '' }));
    clearFieldError(fieldKey);
    if (fieldKey === 'directories') {
      setDraftPathStatus(null);
      for (const dir of additions) {
        verifyDirectoryPath(dir);
      }
    }
  };

  const handleAddCommonDir = (dir: CommonDirItem) => {
    const target = dir.displayPath || dir.path;
    setSettingsValues((prev) => {
      const existing = Array.isArray(prev.directories) ? (prev.directories as string[]) : [];
      if (existing.includes(target) || existing.includes(dir.path)) {
        return prev;
      }
      return {
        ...prev,
        directories: [...existing, target]
      };
    });
    setTagPathStatuses((prev) => ({ ...prev, [target]: 'ok' }));
    clearFieldError('directories');
  };

  const handleToggleAgentLogSource = (sourceId: string) => {
    setSettingsValues((prev) => {
      const existing = Array.isArray(prev.sources) ? (prev.sources as string[]) : [];
      const matches = (id: string) => id.trim().toLowerCase() === sourceId;
      const exists = existing.some(matches);
      return {
        ...prev,
        sources: exists ? existing.filter((s) => !matches(s)) : [...existing, sourceId]
      };
    });
    clearFieldError('sources');
  };

  const handleAddAgentLogDirPreset = (dirPath: string) => {
    setSettingsValues((prev) => {
      const existing = Array.isArray(prev.directories) ? (prev.directories as string[]) : [];
      if (existing.includes(dirPath)) return prev;
      return {
        ...prev,
        directories: [...existing, dirPath]
      };
    });
    clearFieldError('directories');
    verifyDirectoryPath(dirPath);
  };

  const handleRemoveTag = (fieldKey: string, tag: string) => {
    setSettingsValues((prev) => {
      const existing = Array.isArray(prev[fieldKey]) ? (prev[fieldKey] as string[]) : [];
      return {
        ...prev,
        [fieldKey]: existing.filter((item) => item !== tag)
      };
    });
  };

  const buildEmailAccountDraft = (committedSettings: Record<string, unknown>) => {
    const payload = buildSanitizedPayload(committedSettings);
    const s = payload.settings;
    const typedAuthCode = (payload.secrets?.authCode ?? '').trim();
    const provider =
      typeof s.provider === 'string' && s.provider.trim()
        ? s.provider.trim().toLowerCase()
        : activeEntry?.id ?? '163';
    const existingIds = new Set(emailAccounts.map((a) => a.id));
    const id = editingEmailAccount
      ? editingEmailAccount.id
      : emailAccounts.length === 0
        ? 'legacy'
        : generateEmailAccountId(existingIds);
    const secretKey = editingEmailAccount
      ? editingEmailAccount.secretKey
      : id === 'legacy'
        ? 'authCode'
        : `authCode_${id}`;

    const mailboxes = Array.isArray(s.mailboxes)
      ? (s.mailboxes as unknown[]).map((v) => String(v).trim()).filter(Boolean)
      : ['INBOX'];
    const account: EmailAccountItem = {
      id,
      provider,
      email: typeof s.email === 'string' ? s.email.trim() : '',
      secretKey,
      host: provider === 'custom' && typeof s.host === 'string' ? s.host.trim() : '',
      ...(typeof s.port === 'number' && Number.isFinite(s.port) ? { port: s.port } : {}),
      ...(typeof s.tls === 'boolean' ? { tls: s.tls } : {}),
      mailboxes: mailboxes.length > 0 ? mailboxes : ['INBOX'],
      ...(typeof s.lookbackDays === 'number' && Number.isFinite(s.lookbackDays)
        ? { lookbackDays: s.lookbackDays }
        : {}),
      ...(typeof s.maxPerSync === 'number' && Number.isFinite(s.maxPerSync)
        ? { maxPerSync: s.maxPerSync }
        : {}),
      ...(typeof s.skipNoise === 'boolean' ? { skipNoise: s.skipNoise } : {}),
      enabled: editingEmailAccount?.enabled ?? true
    };
    return {
      account,
      singleSettings: s,
      typedAuthCode
    };
  };

  const handleRunTest = async () => {
    const committed = commitPendingTagDrafts();
    if (entrySpec && !validateCurrentStep(committed)) return;
    setTesting(true);
    setErrorMsg(null);
    setTestResult(null);
    try {
      if (isEmailImap) {
        const { account, singleSettings, typedAuthCode } = buildEmailAccountDraft(committed);
        const result = await testConnector(connector.id, {
          settings: { ...singleSettings, testAccount: account },
          secrets: typedAuthCode ? { [account.secretKey]: typedAuthCode } : undefined
        });
        setTestResult(result);
      } else {
        const payload = buildSanitizedPayload(committed);
        const result = await testConnector(connector.id, payload);
        setTestResult(result);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (runSyncImmediately: boolean) => {
    const committed = commitPendingTagDrafts();
    if (entrySpec && !validateCurrentStep(committed)) return;
    setSaving(true);
    setErrorMsg(null);
    setSyncResult(null);
    try {
      if (isEmailImap) {
        const hadExistingAccounts = emailAccounts.length > 0;
        const wasEditing = Boolean(editingEmailAccount);
        const { account, singleSettings, typedAuthCode } = buildEmailAccountDraft(committed);
        const secretPatch = typedAuthCode ? { [account.secretKey]: typedAuthCode } : undefined;
        if (runSyncImmediately) {
          const checked = await testConnector(connector.id, {
            settings: { ...singleSettings, testAccount: account },
            secrets: secretPatch
          });
          setTestResult(checked);
          if (!checked.ok) return;
        }
        const nextAccounts = editingEmailAccount
          ? emailAccounts.map((acc) => (acc.id === editingEmailAccount.id ? account : acc))
          : [...emailAccounts, account];

        const saved = await saveConnectorConfig(connector.id, {
          settings: buildMultiEmailSettingsPayload(nextAccounts),
          secrets: secretPatch,
          enabled,
          intervalMinutes
        });

        setEmailAccounts(nextAccounts);
        if (saved.connector?.secrets) {
          setLatestSecrets(saved.connector.secrets);
        }
        setSavedSchedule({ enabled, intervalMinutes });

        if (runSyncImmediately) {
          const synced = await syncConnector(connector.id, 'incremental');
          if (synced.connector?.secrets) {
            setLatestSecrets(synced.connector.secrets);
          }
          onSaved?.(synced.connector ?? saved.connector, synced.kbStats);
          if (!hadExistingAccounts) {
            setSyncResult(synced);
          } else {
            setEditingEmailId(null);
            setSelectedEntryId(null);
            setTestResult(null);
            setEmailView('list');
            setEmailListNotice({
              ok: synced.ok,
              text: synced.ok
                ? `${wasEditing ? '已更新' : '已添加'}并同步 ${account.email}（新增 ${synced.stats.added} 条，更新 ${synced.stats.updated} 条）`
                : synced.summary
            });
          }
        } else {
          onSaved?.(saved.connector);
          if (hadExistingAccounts || wasEditing) {
            setEditingEmailId(null);
            setSelectedEntryId(null);
            setTestResult(null);
            setEmailView('list');
            setEmailListNotice({
              ok: true,
              text: `已保存 ${account.email} 的配置`
            });
          } else {
            onClose();
          }
        }
        return;
      }

      const payload = buildSanitizedPayload(committed);
      if (entrySpec && runSyncImmediately) {
        const checked = await testConnector(connector.id, payload);
        setTestResult(checked);
        if (!checked.ok) return;
      }
      const saved = await saveConnectorConfig(connector.id, {
        settings: payload.settings,
        secrets: payload.secrets,
        enabled,
        intervalMinutes
      });

      if (runSyncImmediately) {
        const synced = await syncConnector(connector.id, 'incremental');
        setSyncResult(synced);
        onSaved?.(synced.connector ?? saved.connector, synced.kbStats);
      } else {
        onSaved?.(saved.connector);
        onClose();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveEmailAccount = async (target: EmailAccountItem) => {
    setSaving(true);
    setErrorMsg(null);
    setEmailListNotice(null);
    try {
      const remaining = emailAccounts.filter((acc) => acc.id !== target.id);
      if (remaining.length === 0) {
        await deleteConnectorConfig(connector.id);
        setEmailAccounts([]);
        setLatestSecrets({ hasSecret: false, maskedPreview: '', keys: {} });
        setConfirmRemoveEmailId(null);
        setEmailView('pick');
        onSaved?.();
      } else {
        const saved = await saveConnectorConfig(connector.id, {
          settings: buildMultiEmailSettingsPayload(remaining),
          secrets: { [target.secretKey]: null },
          enabled,
          intervalMinutes
        });
        setEmailAccounts(remaining);
        if (saved.connector?.secrets) {
          setLatestSecrets(saved.connector.secrets);
        }
        setConfirmRemoveEmailId(null);
        setEmailListNotice({ ok: true, text: `已移除邮箱 ${target.email}` });
        onSaved?.(saved.connector);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEmailSchedule = async () => {
    if (emailAccounts.length === 0) return;
    setSaving(true);
    setErrorMsg(null);
    setEmailListNotice(null);
    try {
      const saved = await saveConnectorConfig(connector.id, {
        settings: buildMultiEmailSettingsPayload(emailAccounts),
        enabled,
        intervalMinutes
      });
      setSavedSchedule({ enabled, intervalMinutes });
      setEmailListNotice({ ok: true, text: '自动同步设置已保存' });
      onSaved?.(saved.connector);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSyncAllEmails = async () => {
    if (emailAccounts.length === 0) return;
    setSaving(true);
    setErrorMsg(null);
    setEmailListNotice(null);
    try {
      let savedConnector: ConnectorSummary | undefined;
      if (emailScheduleDirty) {
        const saved = await saveConnectorConfig(connector.id, {
          settings: buildMultiEmailSettingsPayload(emailAccounts),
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
      setEmailListNotice({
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

  const renderField = (field: WizardField, override?: EntryFieldOverride) => {
    if (!shouldShowField(field, settingsValues)) return null;

    const label = override?.label ?? field.label;
    const placeholder = override?.placeholder ?? field.placeholder;
    const helpText = override?.helpText !== undefined ? override.helpText : field.helpText;
    const fieldId = `cz-wiz-${connector.id}-${field.key}`;
    const isSecret = isSecretField(field);
    const savedSecretMeta = getSavedSecretMeta(field.key);

    if (field.type === 'checkbox') {
      const checked = Boolean(settingsValues[field.key]);
      return (
        <div key={field.key} className="cz-wiz-field cz-wiz-field-checkbox">
          <label className="cz-wiz-checkbox-row" htmlFor={fieldId}>
            <input
              id={fieldId}
              type="checkbox"
              checked={checked}
              onChange={(e) =>
                setSettingsValues((prev) => ({ ...prev, [field.key]: e.target.checked }))
              }
            />
            <span className="cz-wiz-checkbox-label">{label}</span>
          </label>
          {helpText && <p className="cz-wiz-help">{helpText}</p>}
        </div>
      );
    }

    if (field.type === 'tags') {
      const tags = Array.isArray(settingsValues[field.key])
        ? (settingsValues[field.key] as string[])
        : [];
      const draft = tagDrafts[field.key] ?? '';
      const isDirField = field.key === 'directories';
      const fieldErr = fieldErrors[field.key];
      return (
        <div key={field.key} className="cz-wiz-field">
          <label className="cz-wiz-label" htmlFor={fieldId}>
            <span>{label}</span>
            {field.required && <span className="cz-wiz-req">*</span>}
          </label>
          <div className="cz-wiz-tags-input-row">
            <input
              id={fieldId}
              type="text"
              className={`cz-input${fieldErr ? ' is-invalid' : ''}`}
              aria-invalid={Boolean(fieldErr)}
              placeholder={placeholder ?? '输入后按回车添加'}
              value={draft}
              onChange={(e) => {
                setTagDrafts((prev) => ({ ...prev, [field.key]: e.target.value }));
                if (e.target.value.trim()) clearFieldError(field.key);
              }}
              onBlur={() => handleAddTag(field.key)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddTag(field.key);
                }
              }}
            />
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => handleAddTag(field.key)}
            >
              添加
            </button>
          </div>

          {isDirField && draftPathStatus && draft.trim() === draftPathStatus.path && (
            <div
              className={`cz-path-hint ${
                draftPathStatus.status === 'ok'
                  ? 'is-ok'
                  : draftPathStatus.status === 'checking'
                    ? 'is-checking'
                    : 'is-warn'
              }`}
              role="status"
            >
              {draftPathStatus.status === 'checking' && '正在校验目录路径...'}
              {draftPathStatus.status === 'ok' && '✓ 目录存在'}
              {draftPathStatus.status === 'not-dir' && '该路径不是文件夹，请填写目录路径'}
              {draftPathStatus.status === 'missing' && '目录不存在，请检查路径'}
            </div>
          )}

          {fieldErr && (
            <div className="cz-wiz-field-error" role="alert">
              {fieldErr}
            </div>
          )}

          {isDirField && connector.id === 'agent-logs' && (
            <div className="cz-common-dirs-wrap" aria-label="常见 Agent 日志目录快捷填入">
              <span className="cz-common-dirs-label">
                <FolderOpen size={13} aria-hidden="true" />
                常见会话目录（点击填入并校验）：
              </span>
              <div className="cz-common-dirs-list">
                {AGENT_LOG_SOURCE_PRESETS.map((preset) => {
                  const added = tags.includes(preset.pathHint);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`cz-common-dir-chip${added ? ' is-added' : ''}`}
                      onClick={() => handleAddAgentLogDirPreset(preset.pathHint)}
                    >
                      {added && <Check size={12} aria-hidden="true" />}
                      <span>{preset.label}</span>
                      <span className="cz-common-dir-path cz-mono-num">{preset.pathHint}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {isDirField && connector.id !== 'agent-logs' && commonDirs.length > 0 && (
            <div className="cz-common-dirs-wrap" aria-label="常用本地目录快捷选择">
              <span className="cz-common-dirs-label">
                <FolderOpen size={13} aria-hidden="true" />
                常用目录（点击快速添加）：
              </span>
              <div className="cz-common-dirs-list">
                {commonDirs.map((dir) => {
                  const added = tags.includes(dir.displayPath) || tags.includes(dir.path);
                  return (
                    <button
                      key={dir.path}
                      type="button"
                      className={`cz-common-dir-chip${added ? ' is-added' : ''}`}
                      onClick={() => handleAddCommonDir(dir)}
                    >
                      {added && <Check size={12} aria-hidden="true" />}
                      <span>{dir.label}</span>
                      <span className="cz-common-dir-path cz-mono-num">{dir.displayPath}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {tags.length > 0 && (
            <div className="cz-wiz-tags-list">
              {tags.map((tag) => {
                const status = isDirField ? tagPathStatuses[tag] : undefined;
                return (
                  <span
                    key={tag}
                    className={`cz-wiz-tag-chip${
                      status === 'ok'
                        ? ' is-path-ok'
                        : status === 'missing' || status === 'not-dir'
                          ? ' is-path-warn'
                          : ''
                    }`}
                  >
                    <span>{tag}</span>
                    {status === 'ok' && (
                      <span className="cz-tag-path-badge is-ok" title="目录存在">
                        ✓ 目录存在
                      </span>
                    )}
                    {status === 'missing' && (
                      <span className="cz-tag-path-badge is-warn" title="目录不存在，请检查路径">
                        目录不存在
                      </span>
                    )}
                    {status === 'not-dir' && (
                      <span className="cz-tag-path-badge is-warn" title="该路径不是目录">
                        非目录
                      </span>
                    )}
                    <button
                      type="button"
                      aria-label={`移除 ${tag}`}
                      onClick={() => handleRemoveTag(field.key, tag)}
                    >
                      ×
                    </button>
                  </span>
                );
              })}
            </div>
          )}
          {helpText && <p className="cz-wiz-help">{helpText}</p>}
        </div>
      );
    }

    if (field.type === 'select') {
      const value = String(settingsValues[field.key] ?? field.defaultValue ?? '');
      return (
        <div key={field.key} className="cz-wiz-field">
          <label className="cz-wiz-label" htmlFor={fieldId}>
            <span>{label}</span>
            {field.required && <span className="cz-wiz-req">*</span>}
          </label>
          <select
            id={fieldId}
            className="cz-select cz-wiz-select"
            value={value}
            onChange={(e) =>
              setSettingsValues((prev) => ({ ...prev, [field.key]: e.target.value }))
            }
          >
            {(field.options ?? []).map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          {helpText && <p className="cz-wiz-help">{helpText}</p>}
        </div>
      );
    }

    if (field.type === 'textarea') {
      const value = String(settingsValues[field.key] ?? '');
      const fieldErr = fieldErrors[field.key];
      return (
        <div key={field.key} className="cz-wiz-field">
          <label className="cz-wiz-label" htmlFor={fieldId}>
            <span>{label}</span>
            {field.required && <span className="cz-wiz-req">*</span>}
          </label>
          <textarea
            id={fieldId}
            className={`cz-textarea${fieldErr ? ' is-invalid' : ''}`}
            aria-invalid={Boolean(fieldErr)}
            rows={4}
            placeholder={placeholder}
            value={value}
            onChange={(e) => {
              setSettingsValues((prev) => ({ ...prev, [field.key]: e.target.value }));
              if (e.target.value.trim()) clearFieldError(field.key);
            }}
          />
          {fieldErr && (
            <div className="cz-wiz-field-error" role="alert">
              {fieldErr}
            </div>
          )}
          {helpText && <p className="cz-wiz-help">{helpText}</p>}
        </div>
      );
    }

    if (isSecret) {
      const revealed = Boolean(revealedSecrets[field.key]);
      const val = secretValues[field.key] ?? '';
      const fieldErr = fieldErrors[field.key];
      return (
        <div key={field.key} className="cz-wiz-field">
          <div className="cz-wiz-label-row">
            <label className="cz-wiz-label" htmlFor={fieldId}>
              <span>{label}</span>
              {field.required && !savedSecretMeta?.hasSecret && (
                <span className="cz-wiz-req">*</span>
              )}
            </label>
            {savedSecretMeta?.hasSecret && (
              <span className="cz-badge cz-secret-saved-badge">
                <LockKeyhole size={12} /> 已保存 {savedSecretMeta.maskedPreview}
              </span>
            )}
          </div>
          <div className="cz-wiz-secret-wrap">
            <input
              id={fieldId}
              type={revealed ? 'text' : 'password'}
              autoComplete="off"
              className={`cz-input${fieldErr ? ' is-invalid' : ''}`}
              aria-invalid={Boolean(fieldErr)}
              placeholder={
                savedSecretMeta?.hasSecret
                  ? `已加密保存（${savedSecretMeta.maskedPreview}），留空保持不变`
                  : placeholder
              }
              value={val}
              onChange={(e) => {
                setSecretValues((prev) => ({ ...prev, [field.key]: e.target.value }));
                if (e.target.value.trim()) clearFieldError(field.key);
              }}
            />
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() =>
                setRevealedSecrets((prev) => ({ ...prev, [field.key]: !prev[field.key] }))
              }
            >
              {revealed ? '隐藏' : '显示'}
            </button>
          </div>
          {fieldErr && (
            <div className="cz-wiz-field-error" role="alert">
              {fieldErr}
            </div>
          )}
          {helpText && <p className="cz-wiz-help">{helpText}</p>}
        </div>
      );
    }

    const fieldErr = fieldErrors[field.key];
    return (
      <div key={field.key} className="cz-wiz-field">
        <label className="cz-wiz-label" htmlFor={fieldId}>
          <span>{label}</span>
          {field.required && <span className="cz-wiz-req">*</span>}
        </label>
        <input
          id={fieldId}
          type={field.type === 'number' ? 'number' : 'text'}
          className={`cz-input${fieldErr ? ' is-invalid' : ''}`}
          aria-invalid={Boolean(fieldErr)}
          placeholder={placeholder}
          value={
            settingsValues[field.key] === undefined || settingsValues[field.key] === null
              ? ''
              : String(settingsValues[field.key])
          }
          onChange={(e) => {
            setSettingsValues((prev) => ({
              ...prev,
              [field.key]:
                field.type === 'number'
                  ? e.target.value === ''
                    ? ''
                    : Number(e.target.value)
                  : e.target.value
            }));
            if (e.target.value.trim()) clearFieldError(field.key);
          }}
        />
        {fieldErr && (
          <div className="cz-wiz-field-error" role="alert">
            {fieldErr}
          </div>
        )}
        {helpText && <p className="cz-wiz-help">{helpText}</p>}
      </div>
    );
  };

  const renderGuide = (entry: ConnectorSubEntry) => {
    const guide = entry.guideStep;
    if (!guide) return null;
    return (
      <details className="cz-sync-help">
        <summary>{guide.title}</summary>
        <ol>{guide.steps.map((line) => <li key={line}>{line}</li>)}</ol>
        {guide.actionLink && isSafeHttpUrl(guide.actionLink.url) && (
          <a href={guide.actionLink.url} target="_blank" rel="noopener noreferrer">
            {guide.actionLink.label} <ExternalLink size={13} aria-hidden="true" />
          </a>
        )}
      </details>
    );
  };

  const renderConfigStep = (config: EntryConfigStep) => {
    if (!activeEntry) return null;
    const presetFeed = connector.id === 'industry-radar' && ['cn-tech', 'global-ai'].includes(activeEntry.id);
    const primary = presetFeed ? [] : config.primaryFields;
    const advanced = [...(presetFeed ? config.primaryFields : []), ...(config.advancedFields ?? [])];
    const fieldFor = (key: string) => {
      const field = manifestFieldMap.get(key);
      return field && renderField(field, config.fieldOverrides?.[key]);
    };
    return (
      <div className="cz-wizard-step-panel">
        {syncResult?.ok ? (
          <div role="status" className="cz-wizard-result-banner is-ok">
            <strong>同步完成，新增 {syncResult.stats.added} 条，更新 {syncResult.stats.updated} 条</strong>
          </div>
        ) : (
          <>
            {presetFeed && <p className="cz-wizard-step-desc">{activeEntry.hint}，可直接订阅。</p>}
            {primary.map(fieldFor)}
            {renderGuide(activeEntry)}
            {testResult && (!testResult.ok || advancedOpen) && (
              <div role="status" className={`cz-wizard-result-banner ${testResult.ok ? 'is-ok' : 'is-error'}`}>
                <strong>{testResult.summary}</strong>
                {testResult.hint && <p>{testResult.hint}</p>}
              </div>
            )}
            {syncResult && <div role="alert" className="cz-card-error">{syncResult.summary}</div>}
            <div className="cz-wiz-advanced">
              <button type="button" className="cz-wiz-advanced-toggle" aria-expanded={advancedOpen}
                onClick={() => setAdvancedOpen(!advancedOpen)}>
                高级选项 <ChevronDown size={15} className={advancedOpen ? 'is-open' : undefined} />
              </button>
              {advancedOpen && (
                <div className="cz-wiz-advanced-body">
                  {advanced.map(fieldFor)}
                  {schedule}
                  <button type="button" className="cz-btn" disabled={testing || saving}
                    onClick={() => void handleRunTest()}>{testing ? '正在检测…' : '测试连接'}</button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    );
  };

  const schedule = (
    <section className="cz-wizard-action-box cz-wizard-schedule-compact">
      <div className="cz-wizard-schedule-row">
        <label className="cz-wiz-label" htmlFor={`cz-sync-interval-${connector.id}`}>
          后台自动同步
        </label>
        <select
          id={`cz-sync-interval-${connector.id}`}
          aria-label="后台增量拉取频率"
          className="cz-select cz-wiz-interval-select"
          value={intervalMinutes}
          onChange={(e) => setIntervalMinutes(Number(e.target.value))}
        >
          {SYNC_INTERVAL_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      <label className="cz-wiz-checkbox-row">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        <span className="cz-wiz-checkbox-label">
          启用自动同步
        </span>
      </label>
    </section>
  );

  const localPayload = localSource ? buildSanitizedPayload(settingsValues) : null;
  const isIndustryRadar = connector.id === 'industry-radar';
  const isWorkCollab = connector.id === 'work-collab';
  const initialWorkCollabEntry =
    isWorkCollab && initialEntryId ? findConnectorSubEntry('work-collab', initialEntryId) : null;
  const dialogAriaLabel = localSource
    ? localSource.title
    : isIndustryRadar
      ? `${manifest.name} · 管理已订阅资讯`
      : isWorkCollab
        ? initialWorkCollabEntry
          ? `${manifest.name} · ${initialWorkCollabEntry.name} 接入引导向导`
          : `${manifest.name} · 管理已关联办公协同`
        : isEmailListMode
          ? `${manifest.name} · 管理已关联邮箱`
          : activeEntry
            ? `${manifest.name} · ${activeEntry.name} 接入引导向导`
            : `${manifest.name} 接入引导向导`;

  return (
    <div
      className="cz-backdrop is-center"
      role="dialog"
      aria-modal="true"
      aria-label={dialogAriaLabel}
      onClick={() => {
        if (!saving && !testing) onClose();
      }}
    >
      <div className="cz-wizard-modal cz-wizard-compact" onClick={(e) => e.stopPropagation()}>
        {isIndustryRadar ? (
          <IndustryRadarManager
            connector={connector}
            initialEntryId={initialEntryId}
            enabled={enabled}
            intervalMinutes={intervalMinutes}
            schedule={schedule}
            saving={saving}
            setSaving={setSaving}
            onClose={onClose}
            onSaved={onSaved}
          />
        ) : isWorkCollab ? (
          <WorkCollabManager
            connector={connector}
            initialEntryId={initialEntryId}
            enabled={enabled}
            intervalMinutes={intervalMinutes}
            schedule={schedule}
            saving={saving}
            setSaving={setSaving}
            onClose={onClose}
            onSaved={onSaved}
          />
        ) : (
        <>
        {/* Clean Header */}
        <div className="cz-wizard-head cz-wizard-head-clean">
          <div className="cz-wizard-head-left">
            <SourceIcon id={manifest.id} />
            <div className="cz-wizard-head-text">
              {localSource ? (
                <h2 className="cz-wizard-title">{localSource.title}</h2>
              ) : isEmailListMode ? (
                <>
                  <div className="cz-wizard-kicker-row">
                    <span className="cz-wizard-kicker">邮箱</span>
                  </div>
                  <h2 className="cz-wizard-title">已关联邮箱</h2>
                </>
              ) : isPickerMode ? (
                <>
                  {isEmailImap && emailAccounts.length > 0 && (
                    <div className="cz-wizard-kicker-row">
                      <button
                        type="button"
                        className="cz-wizard-switch-link"
                        disabled={saving || testing}
                        onClick={handleBackToEmailList}
                      >
                        ← 返回已关联邮箱
                      </button>
                    </div>
                  )}
                  <h2 className="cz-wizard-title">
                    {isEmailImap && emailAccounts.length > 0
                      ? '新增邮箱'
                      : entrySpec?.pickerTitle ?? manifest.name}
                  </h2>
                  <p className="cz-wizard-intro">
                    {isEmailImap && emailAccounts.length > 0
                      ? '选择要新增关联的邮箱平台，支持同时添加多个邮箱账号。'
                      : entrySpec?.pickerSubtitle ?? manifest.wizard.intro}
                  </p>
                </>
              ) : (
                <>
                  <div className="cz-wizard-kicker-row">
                    <span className="cz-wizard-kicker">{connector.id === 'email-imap' ? '邮箱' : manifest.name}</span>
                    {entrySpec && (!isEmailImap || !editingEmailAccount) && (
                      <button
                        type="button"
                        className="cz-wizard-switch-link"
                        disabled={saving || testing}
                        onClick={handleBackToPicker}
                      >
                        切换
                      </button>
                    )}
                    {isEmailImap && emailAccounts.length > 0 && (
                      <button
                        type="button"
                        className="cz-wizard-switch-link"
                        disabled={saving || testing}
                        onClick={handleBackToEmailList}
                      >
                        返回列表
                      </button>
                    )}
                  </div>
                  <h2 className="cz-wizard-title">
                    {activeEntry ? activeEntry.name : manifest.name}
                  </h2>
                </>
              )}
            </div>
          </div>

          <div className="cz-wizard-head-right">
            {!isPickerMode && !isEmailListMode && steps.length > 1 && (
              <span
                className="cz-wizard-progress-label cz-mono-num"
                aria-label={`第 ${stepIndex + 1} 步，共 ${steps.length} 步`}
              >
                {stepIndex + 1} / {steps.length}
              </span>
            )}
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

        {/* Thin Progress Bar (no future step titles/spoilers) */}
        {!isPickerMode && !isEmailListMode && steps.length > 1 && (
          <div className="cz-wizard-progress-track" aria-hidden="true">
            <div className="cz-wizard-progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
        )}

        {localSource && localPayload && activeEntry?.configStep && (
          <LocalSourceImport
            key={activeEntry.id}
            connectorId={connector.id}
            entryId={initialEntryId}
            settings={localPayload.settings}
            secrets={localPayload.secrets}
            savedDirectories={
              connector.configured && Array.isArray(connector.settings.directories)
                ? connector.settings.directories.map(String)
                : []
            }
            setDirectories={(directories) => setSettingsValues((prev) => ({ ...prev, directories }))}
            onImportBills={connector.id === 'calendar-bills' ? onImportBills : undefined}
            onUpload={manifest.supportsFileImport && onQuickAction ? () => {
              onClose();
              onQuickAction('import-file', connector);
            } : undefined}
            enabled={enabled}
            intervalMinutes={intervalMinutes}
            saving={saving}
            setSaving={setSaving}
            onClose={onClose}
            onSaved={onSaved}
            sourceNames={AGENT_LOG_SOURCE_PRESETS}
            onToggleSource={handleToggleAgentLogSource}
            initialAdvanced={
              CALENDAR_FEATURES_TEMPORARILY_DELISTED
                ? initialEntryId === 'custom-dir'
                : ['custom-dir', 'ics-calendar', 'caldav'].includes(initialEntryId ?? '')
            }
            hasDraft={Object.values(tagDrafts).some((draft) => draft.trim().length > 0)}
          >
            {typeof settingsValues.discoverExports === 'boolean' && (
              <label className="cz-wiz-checkbox-row">
                <input type="checkbox" checked={settingsValues.discoverExports}
                  onChange={(e) => setSettingsValues({ ...settingsValues, discoverExports: e.target.checked })} />
                同时查找下载、文档和桌面中的匹配文件
              </label>
            )}
            {[...manifestFieldMap.values()]
              .filter((field) => {
                if (field.key === 'emitPerTransaction') return false;
                if (
                  CALENDAR_FEATURES_TEMPORARILY_DELISTED &&
                  connector.id === 'calendar-bills' &&
                  TEMPORARILY_DELISTED_CALENDAR_FIELD_KEYS.has(field.key)
                ) {
                  return false;
                }
                return true;
              })
              .map((field) =>
                renderField(field, activeEntry.configStep?.fieldOverrides?.[field.key])
              )}
            {!(CALENDAR_FEATURES_TEMPORARILY_DELISTED && connector.id === 'calendar-bills') && schedule}
            {connector.id !== 'calendar-bills' &&
              entrySpec?.entries.filter((entry) => entry.guideStep).map((entry) => (
                <React.Fragment key={entry.id}>{renderGuide(entry)}</React.Fragment>
              ))}
          </LocalSourceImport>
        )}

        {/* Body */}
        {!localSource && <div className="cz-wizard-body">
          {errorMsg && (
            <div className="cz-card-error" role="alert">
              {errorMsg}
            </div>
          )}

          {isEmailListMode ? (
            <div className="cz-email-list-view">
              {emailListNotice && (
                <div
                  role="status"
                  className={`cz-wizard-result-banner ${emailListNotice.ok ? 'is-ok' : 'is-error'}`}
                >
                  <strong>{emailListNotice.text}</strong>
                </div>
              )}

              <section className="cz-email-accounts-panel" aria-label="已关联邮箱列表">
                <div className="cz-email-accounts-head">
                  <div className="cz-email-accounts-title-wrap">
                    <span className="cz-email-accounts-title">
                      已关联 {emailAccounts.length} 个邮箱
                    </span>
                    <span className="cz-local-folders-multi">支持多邮箱</span>
                  </div>
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact is-primary"
                    disabled={saving || testing}
                    onClick={handleStartAddEmail}
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>新增邮箱</span>
                  </button>
                </div>

                <div className="cz-email-accounts-list">
                  {emailAccounts.map((acc) => {
                    const providerEntry = findConnectorSubEntry('email-imap', acc.provider);
                    const providerLabel = providerEntry?.shortLabel ?? acc.provider;
                    const secretMeta = effectiveSecrets?.keys?.[acc.secretKey];
                    const confirming = confirmRemoveEmailId === acc.id;
                    return (
                      <div key={acc.id} className="cz-email-account-row">
                        <div className="cz-email-account-main">
                          <div className="cz-email-account-top">
                            <span className="cz-email-provider-tag">{providerLabel}</span>
                            <strong className="cz-email-address">{acc.email}</strong>
                          </div>
                          <div className="cz-email-account-meta">
                            <span className={`cz-email-secret-state${secretMeta?.hasSecret ? ' is-saved' : ''}`}>
                              <LockKeyhole size={11} aria-hidden="true" />
                              {secretMeta?.hasSecret
                                ? `已保存 ${secretMeta.maskedPreview}`
                                : '未保存授权码'}
                            </span>
                            {acc.provider === 'custom' && acc.host && (
                              <span className="cz-email-host-hint cz-mono-num">{acc.host}</span>
                            )}
                          </div>
                        </div>

                        <div className="cz-email-account-actions">
                          {confirming ? (
                            <div className="cz-email-remove-confirm" role="group" aria-label={`确认移除 ${acc.email}`}>
                              <button
                                type="button"
                                className="cz-btn cz-btn-compact cz-btn-danger"
                                disabled={saving}
                                onClick={() => void handleRemoveEmailAccount(acc)}
                              >
                                确认移除
                              </button>
                              <button
                                type="button"
                                className="cz-btn cz-btn-compact"
                                disabled={saving}
                                onClick={() => setConfirmRemoveEmailId(null)}
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="cz-btn cz-btn-compact cz-btn-ghost"
                                aria-label={`编辑 ${acc.email}`}
                                disabled={saving}
                                onClick={() => handleEditEmailAccount(acc)}
                              >
                                <Pencil size={13} aria-hidden="true" />
                                <span>编辑</span>
                              </button>
                              <button
                                type="button"
                                className="cz-btn cz-btn-compact cz-btn-ghost cz-email-remove-btn"
                                aria-label={`移除 ${acc.email}`}
                                disabled={saving}
                                onClick={() => setConfirmRemoveEmailId(acc.id)}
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

                <div className="cz-email-supported-strip">
                  支持新增：网易 163 · QQ 邮箱 · 网易 126 · 阿里企业邮 · 腾讯企业邮 · Gmail · Outlook · 自定义 IMAP
                </div>
              </section>

              {schedule}
            </div>
          ) : isPickerMode && entrySpec ? (
            <div className="cz-entry-picker">
              {groupedEntries.map((group) => (
                <section key={group.label || 'default'} className="cz-entry-group">
                  {group.label && <div className="cz-entry-group-label">{group.label}</div>}
                  <div className="cz-entry-grid">
                    {group.items.map((entry) => {
                      const linkedCount = isEmailImap ? (emailCountByProvider.get(entry.id) ?? 0) : 0;
                      const isActiveSaved = isEmailImap
                        ? linkedCount > 0
                        : configuredEntry?.id === entry.id;
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          className={`cz-entry-option${isActiveSaved ? ' is-configured' : ''}`}
                          onClick={() => handleSelectEntry(entry)}
                        >
                          <div className="cz-entry-option-main">
                            <div className="cz-entry-option-title-row">
                              <span className="cz-entry-option-name">{entry.name}</span>
                              {isEmailImap && linkedCount > 0 ? (
                                <span className="cz-entry-badge is-active">
                                  已关联 {linkedCount} 个
                                </span>
                              ) : isActiveSaved ? (
                                <span className="cz-entry-badge is-active">当前使用</span>
                              ) : entry.badge ? (
                                <span className="cz-entry-badge">{entry.badge}</span>
                              ) : null}
                            </div>
                            {(connector.id !== 'email-imap' || entry.id === 'custom') && (
                              <span className="cz-entry-option-hint">{entry.hint}</span>
                            )}
                          </div>
                          <ChevronRight size={16} className="cz-entry-option-arrow" aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          ) : currentStep?.kind === 'config' ? (
            renderConfigStep(currentStep.config)
          ) : currentStep?.kind === 'manifest' ? (
            <div className="cz-wizard-step-panel">
              <div className="cz-wiz-step-intro">
                <h3 className="cz-wizard-step-heading">
                  {stripStepPrefix(currentStep.step.title)}
                </h3>
                <p className="cz-wizard-step-desc">{currentStep.step.description}</p>
              </div>

              {currentStep.step.tips && currentStep.step.tips.length > 0 && (
                <ol className="cz-wiz-numbered-steps">
                  {currentStep.step.tips.map((tip, i) => (
                    <li key={i} className="cz-wiz-numbered-item">
                      <span className="cz-wiz-numbered-dot cz-mono-num">{i + 1}</span>
                      <span>{tip}</span>
                    </li>
                  ))}
                </ol>
              )}

              {/* At most ONE jump button even on generic community manifests */}
              {(() => {
                const primaryLink = (currentStep.step.helpLinks ?? []).find((l) =>
                  isSafeHttpUrl(l.url)
                );
                if (!primaryLink) return null;
                return (
                  <div className="cz-wiz-single-cta-wrap">
                    <a
                      href={primaryLink.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="cz-btn cz-wiz-single-cta"
                    >
                      <span>{primaryLink.label}</span>
                      <ExternalLink size={15} aria-hidden="true" />
                    </a>
                  </div>
                );
              })()}

              {currentStep.step.fields.length > 0 && (
                <div className="cz-wizard-fields-grid">
                  {currentStep.step.fields.map((field) => renderField(field))}
                </div>
              )}
            </div>
          ) : (
            <div className="cz-wizard-step-panel">
              <div className="cz-wiz-step-intro">
                <h3 className="cz-wizard-step-heading">测试并开启同步</h3>
                <p className="cz-wizard-step-desc">先验证连接正常，再保存并开始只读同步。</p>
              </div>

              <section className="cz-wizard-action-box">
                <div className="cz-wizard-action-head">
                  <div>
                    <strong>连通性检测</strong>
                    <p className="cz-muted-text">只读测试，不会改动你的原数据。</p>
                  </div>
                  <button
                    type="button"
                    className="cz-btn"
                    disabled={testing || saving}
                    onClick={() => void handleRunTest()}
                  >
                    <Sparkles size={14} aria-hidden="true" />
                    <span>{testing ? '检测中...' : '测试连接'}</span>
                  </button>
                </div>

                {testResult && (
                  <div
                    className={`cz-wizard-result-banner ${
                      testResult.ok ? 'is-ok' : 'is-error'
                    }`}
                    role="status"
                  >
                    <div className="cz-wizard-result-title">
                      {testResult.ok ? '✓ 连接正常' : '✕ 连接未通过'}
                    </div>
                    <p>{testResult.summary}</p>
                    {testResult.hint && (
                      <p className="cz-wizard-result-hint">建议：{testResult.hint}</p>
                    )}
                  </div>
                )}
              </section>

              {schedule}

              {syncResult && (
                <div
                  className={`cz-wizard-result-banner ${
                    syncResult.ok ? 'is-ok' : 'is-error'
                  }`}
                  role="status"
                >
                  <div className="cz-wizard-result-title">
                    {syncResult.ok ? '✓ 配置已保存并完成首次同步' : '⚠ 已保存，但同步异常'}
                  </div>
                  <p>{syncResult.summary}</p>
                  <div className="cz-wizard-sync-stats cz-mono-num">
                    <span>拉取 {syncResult.stats.fetched}</span>
                    <span>新增 {syncResult.stats.added}</span>
                    <span>更新 {syncResult.stats.updated}</span>
                    <span>跳过 {syncResult.stats.skipped}</span>
                  </div>
                </div>
              )}
            </div>
          )}

          {!isPickerMode && (
            <div className="cz-wiz-footnote">
              <ShieldCheck size={14} aria-hidden="true" />
              <span>
                {connector.id === 'industry-radar'
                  ? '仅订阅公开资讯。'
                  : isEmailListMode
                    ? '凭据仅保存在本机，所有已关联邮箱均为只读同步。'
                    : '凭据仅保存在本机。'}
              </span>
            </div>
          )}
        </div>}

        {/* Footer for email-imap multi-account list view */}
        {!localSource && isEmailListMode && (
          <div className="cz-wizard-foot cz-session-foot">
            {emailScheduleDirty && (
              <button
                type="button"
                className="cz-btn"
                disabled={saving || testing}
                onClick={() => void handleSaveEmailSchedule()}
              >
                保存同步设置
              </button>
            )}
            <button
              type="button"
              className="cz-btn is-primary"
              disabled={saving || testing}
              onClick={() => void handleSyncAllEmails()}
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>
                {saving
                  ? '正在同步…'
                  : emailAccounts.length > 1
                    ? '立即同步全部'
                    : '立即同步'}
              </span>
            </button>
          </div>
        )}

        {/* Footer (hidden on picker screen — clicking any entry immediately enters) */}
        {!localSource && entrySpec && !isPickerMode && !isEmailListMode && (
          <div className="cz-wizard-foot cz-session-foot">
            {syncResult?.ok ? (
              <>
                {isEmailImap && (
                  <button
                    type="button"
                    className="cz-btn"
                    onClick={handleBackToEmailList}
                  >
                    管理已关联邮箱
                  </button>
                )}
                <button type="button" className="cz-btn is-primary" onClick={onClose}>完成</button>
              </>
            ) : (
              <>
                {advancedOpen && <button type="button" className="cz-btn" disabled={saving || testing}
                  onClick={() => void handleSave(false)}>仅保存</button>}
                <button type="button" className="cz-btn is-primary" disabled={saving || testing}
                  onClick={() => void handleSave(true)}>
                  {saving
                    ? '正在同步…'
                    : connector.id === 'industry-radar'
                      ? '一键订阅'
                      : isEmailImap && editingEmailAccount
                        ? '保存并同步'
                        : isEmailImap && emailAccounts.length > 0
                          ? '添加并同步'
                          : '连接并同步'}
                </button>
              </>
            )}
          </div>
        )}
        {!entrySpec && !isPickerMode && !isEmailListMode && (
          <div className="cz-wizard-foot">
            <div className="cz-wizard-foot-left">
              {stepIndex > 0 ? (
                <button
                  type="button"
                  className="cz-btn cz-btn-ghost"
                  disabled={saving || testing}
                  onClick={() => {
                    commitPendingTagDrafts();
                    setStepIndex((i) => Math.max(0, i - 1));
                  }}
                >
                  <ArrowLeft size={15} aria-hidden="true" />
                  <span>上一步</span>
                </button>
              ) : entrySpec ? (
                <button
                  type="button"
                  className="cz-btn cz-btn-ghost"
                  disabled={saving || testing}
                  onClick={handleBackToPicker}
                >
                  <ArrowLeft size={15} aria-hidden="true" />
                  <span>重选类型</span>
                </button>
              ) : null}
            </div>

            <div className="cz-wizard-foot-right">
              {!isLastStep ? (
                <button
                  key="next"
                  type="button"
                  className="cz-btn is-primary"
                  onClick={() => {
                    const committed = commitPendingTagDrafts();
                    if (!validateCurrentStep(committed)) return;
                    setStepIndex((i) => Math.min(steps.length - 1, i + 1));
                  }}
                >
                  <span>
                    下一步
                  </span>
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
              ) : (
                <>
                  <button
                    key="save-only"
                    type="button"
                    className="cz-btn"
                    disabled={saving || testing}
                    onClick={() => void handleSave(false)}
                  >
                    仅保存
                  </button>
                  <button
                    key="save-sync"
                    type="button"
                    className="cz-btn is-primary"
                    disabled={saving || testing}
                    onClick={() => void handleSave(true)}
                  >
                    {saving ? '保存并同步中...' : '保存并立即同步'}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
        </>
        )}
      </div>
    </div>
  );
};
