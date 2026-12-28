import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  LockKeyhole,
  ShieldCheck,
  Sparkles,
  Upload,
  X
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  saveConnectorConfig,
  syncConnector,
  testConnector
} from '../hooks/useV2Api.js';
import type {
  ConnectorSummary,
  ConnectorSyncResponse,
  ConnectorTestResponse,
  KbStats,
  WizardField,
  WizardStep
} from '../types/v2.js';
import { isSafeHttpUrl } from '../utils/safeHighlight.js';
import {
  detectConfiguredSubEntry,
  findConnectorSubEntry,
  getConnectorEntrySpec,
  type ConnectorQuickAction,
  type ConnectorSubEntry,
  type EntryConfigStep,
  type EntryFieldOverride,
  type EntryGuideStep
} from './connectorEntries.js';
import { SourceIcon } from './SourceIcon.js';

export interface ConnectorWizardModalProps {
  open: boolean;
  connector: ConnectorSummary | null;
  initialEntryId?: string | null;
  onClose: () => void;
  onSaved?: (connector?: ConnectorSummary, kbStats?: KbStats) => void;
  onQuickAction?: (action: ConnectorQuickAction, connector: ConnectorSummary) => void;
}

const SYNC_INTERVAL_OPTIONS = [
  { value: 0, label: '仅手动同步' },
  { value: 15, label: '每 15 分钟' },
  { value: 30, label: '每 30 分钟（推荐）' },
  { value: 60, label: '每 1 小时' },
  { value: 120, label: '每 2 小时' },
  { value: 360, label: '每 6 小时' },
  { value: 1440, label: '每天一次' }
];

type RenderStep =
  | { kind: 'guide'; id: string; guide: EntryGuideStep }
  | { kind: 'config'; id: string; config: EntryConfigStep }
  | { kind: 'manifest'; id: string; step: WizardStep }
  | { kind: 'finish'; id: string };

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
  entry: ConnectorSubEntry | null,
  preserveExistingTextKeys: boolean
): Record<string, unknown> {
  if (!entry?.presetSettings) return base;
  const next = { ...base };
  for (const [key, value] of Object.entries(entry.presetSettings)) {
    const existing = next[key];
    // Preserve user's already-configured RSS/keywords/directories when editing existing config
    if (
      preserveExistingTextKeys &&
      (key === 'rssUrls' || key === 'keywords' || key === 'directories') &&
      ((typeof existing === 'string' && existing.trim().length > 0) ||
        (Array.isArray(existing) && existing.length > 0))
    ) {
      continue;
    }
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

  const manifest = connector?.manifest;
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
      const list: RenderStep[] = [];
      if (activeEntry.guideStep) {
        list.push({ kind: 'guide', id: `${activeEntry.id}-guide`, guide: activeEntry.guideStep });
      }
      if (activeEntry.configStep) {
        list.push({ kind: 'config', id: `${activeEntry.id}-config`, config: activeEntry.configStep });
      }
      list.push({ kind: 'finish', id: `${activeEntry.id}-finish` });
      return list;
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
      !explicitEntry && connector.configured
        ? detectConfiguredSubEntry(connector.id, connector.configured, connector.settings)
        : null;

    if (explicitEntry?.quickAction && callbacksRef.current.onQuickAction) {
      callbacksRef.current.onClose();
      callbacksRef.current.onQuickAction(explicitEntry.quickAction, connector);
      return;
    }

    const chosenEntry = explicitEntry ?? detectedEntry ?? null;
    const mergedSettings = applyEntryPresets(
      baseSettings,
      chosenEntry,
      Boolean(detectedEntry && !explicitEntry)
    );

    // When editing an already-configured entry directly, land on the form step so users don't re-read setup tips
    const initialStep =
      detectedEntry && !explicitEntry && detectedEntry.guideStep ? 1 : 0;

    setSelectedEntryId(spec ? chosenEntry?.id ?? null : null);
    setStepIndex(initialStep);
    setAdvancedOpen(false);
    setSettingsValues(mergedSettings);
    setSecretValues(baseSecrets);
    setRevealedSecrets({});
    setTagDrafts({});
    setIntervalMinutes(
      connector.configured
        ? connector.intervalMinutes
        : connector.manifest.defaultIntervalMinutes
    );
    setEnabled(connector.configured ? connector.enabled : true);
    setTestResult(null);
    setSyncResult(null);
    setErrorMsg(null);
  }, [open, connector, initialEntryId]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving && !testing) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, saving, testing, onClose]);

  if (!open || !connector || !manifest) return null;

  const isPickerMode = Boolean(entrySpec && !activeEntry);
  const currentStep = steps[stepIndex] ?? steps[0];
  const isLastStep = steps.length > 0 && stepIndex === steps.length - 1;
  const progressPct = steps.length > 0 ? ((stepIndex + 1) / steps.length) * 100 : 0;

  const commitPendingTagDrafts = (): Record<string, unknown> => {
    const merged: Record<string, unknown> = { ...settingsValues };
    let changed = false;
    for (const [key, draft] of Object.entries(tagDrafts)) {
      const additions = parseTagInput(draft);
      if (additions.length === 0) continue;
      const existing = Array.isArray(merged[key]) ? (merged[key] as string[]) : [];
      merged[key] = Array.from(new Set([...existing, ...additions]));
      changed = true;
    }
    if (changed) {
      setSettingsValues(merged);
      setTagDrafts({});
    }
    return merged;
  };

  const handleSelectEntry = (entry: ConnectorSubEntry) => {
    if (entry.quickAction) {
      onClose();
      onQuickAction?.(entry.quickAction, connector);
      return;
    }

    const committed = commitPendingTagDrafts();
    const isSameConfigured = configuredEntry?.id === entry.id;
    const nextSettings = applyEntryPresets(committed, entry, isSameConfigured);

    setSettingsValues(nextSettings);
    setSelectedEntryId(entry.id);
    setStepIndex(0);
    setAdvancedOpen(false);
    setTestResult(null);
    setSyncResult(null);
    setErrorMsg(null);
  };

  const handleBackToPicker = () => {
    commitPendingTagDrafts();
    setSelectedEntryId(null);
    setStepIndex(0);
    setAdvancedOpen(false);
    setTestResult(null);
    setSyncResult(null);
    setErrorMsg(null);
  };

  const buildSanitizedPayload = () => {
    const committedSettings = commitPendingTagDrafts();
    const cleanedSettings: Record<string, unknown> = {};
    const cleanedSecrets: Record<string, string> = {};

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

  const handleRunTest = async () => {
    setTesting(true);
    setErrorMsg(null);
    setTestResult(null);
    try {
      const payload = buildSanitizedPayload();
      const result = await testConnector(connector.id, payload);
      setTestResult(result);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (runSyncImmediately: boolean) => {
    setSaving(true);
    setErrorMsg(null);
    setSyncResult(null);
    try {
      const payload = buildSanitizedPayload();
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

  const renderField = (field: WizardField, override?: EntryFieldOverride) => {
    if (!shouldShowField(field, settingsValues)) return null;

    const label = override?.label ?? field.label;
    const placeholder = override?.placeholder ?? field.placeholder;
    const helpText = override?.helpText !== undefined ? override.helpText : field.helpText;
    const fieldId = `cz-wiz-${connector.id}-${field.key}`;
    const isSecret = isSecretField(field);
    const savedSecretMeta = connector.secrets?.keys?.[field.key];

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
              className="cz-input"
              placeholder={placeholder ?? '输入后按回车添加'}
              value={draft}
              onChange={(e) =>
                setTagDrafts((prev) => ({ ...prev, [field.key]: e.target.value }))
              }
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
          {tags.length > 0 && (
            <div className="cz-wiz-tags-list">
              {tags.map((tag) => (
                <span key={tag} className="cz-wiz-tag-chip">
                  <span>{tag}</span>
                  <button
                    type="button"
                    aria-label={`移除 ${tag}`}
                    onClick={() => handleRemoveTag(field.key, tag)}
                  >
                    ×
                  </button>
                </span>
              ))}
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
      return (
        <div key={field.key} className="cz-wiz-field">
          <label className="cz-wiz-label" htmlFor={fieldId}>
            <span>{label}</span>
            {field.required && <span className="cz-wiz-req">*</span>}
          </label>
          <textarea
            id={fieldId}
            className="cz-textarea"
            rows={4}
            placeholder={placeholder}
            value={value}
            onChange={(e) =>
              setSettingsValues((prev) => ({ ...prev, [field.key]: e.target.value }))
            }
          />
          {helpText && <p className="cz-wiz-help">{helpText}</p>}
        </div>
      );
    }

    if (isSecret) {
      const revealed = Boolean(revealedSecrets[field.key]);
      const val = secretValues[field.key] ?? '';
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
              className="cz-input"
              placeholder={
                savedSecretMeta?.hasSecret
                  ? `已加密保存（${savedSecretMeta.maskedPreview}），留空保持不变`
                  : placeholder
              }
              value={val}
              onChange={(e) =>
                setSecretValues((prev) => ({ ...prev, [field.key]: e.target.value }))
              }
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
          {helpText && <p className="cz-wiz-help">{helpText}</p>}
        </div>
      );
    }

    return (
      <div key={field.key} className="cz-wiz-field">
        <label className="cz-wiz-label" htmlFor={fieldId}>
          <span>{label}</span>
          {field.required && <span className="cz-wiz-req">*</span>}
        </label>
        <input
          id={fieldId}
          type={field.type === 'number' ? 'number' : 'text'}
          className="cz-input"
          placeholder={placeholder}
          value={
            settingsValues[field.key] === undefined || settingsValues[field.key] === null
              ? ''
              : String(settingsValues[field.key])
          }
          onChange={(e) =>
            setSettingsValues((prev) => ({
              ...prev,
              [field.key]:
                field.type === 'number'
                  ? e.target.value === ''
                    ? ''
                    : Number(e.target.value)
                  : e.target.value
            }))
          }
        />
        {helpText && <p className="cz-wiz-help">{helpText}</p>}
      </div>
    );
  };

  const renderConfigStep = (config: EntryConfigStep) => {
    const primaryList = config.primaryFields
      .map((key) => manifestFieldMap.get(key))
      .filter((f): f is WizardField => Boolean(f) && shouldShowField(f!, settingsValues));

    const advancedList = (config.advancedFields ?? [])
      .map((key) => manifestFieldMap.get(key))
      .filter((f): f is WizardField => Boolean(f) && shouldShowField(f!, settingsValues));

    return (
      <div className="cz-wizard-step-panel">
        <div className="cz-wiz-step-intro">
          <h3 className="cz-wizard-step-heading">{config.title}</h3>
          {config.subtitle && <p className="cz-wizard-step-desc">{config.subtitle}</p>}
        </div>

        <div className="cz-wizard-fields-grid">
          {primaryList.map((field) => renderField(field, config.fieldOverrides?.[field.key]))}
        </div>

        {config.secondaryQuickAction && onQuickAction && (
          <button
            type="button"
            className="cz-wiz-quick-link"
            onClick={() => {
              onClose();
              onQuickAction(config.secondaryQuickAction!.action, connector);
            }}
          >
            <Upload size={14} aria-hidden="true" />
            <span>{config.secondaryQuickAction.label}</span>
          </button>
        )}

        {advancedList.length > 0 && (
          <div className="cz-wiz-advanced">
            <button
              type="button"
              className="cz-wiz-advanced-toggle"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((prev) => !prev)}
            >
              <span>更多设置（可选）</span>
              <ChevronDown
                size={15}
                className={advancedOpen ? 'is-open' : undefined}
                aria-hidden="true"
              />
            </button>
            {advancedOpen && (
              <div className="cz-wiz-advanced-body">
                {advancedList.map((field) =>
                  renderField(field, config.fieldOverrides?.[field.key])
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const dialogAriaLabel = activeEntry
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
        {/* Clean Header */}
        <div className="cz-wizard-head cz-wizard-head-clean">
          <div className="cz-wizard-head-left">
            <SourceIcon id={manifest.id} />
            <div className="cz-wizard-head-text">
              {isPickerMode ? (
                <>
                  <h2 className="cz-wizard-title">{entrySpec?.pickerTitle ?? manifest.name}</h2>
                  <p className="cz-wizard-intro">{entrySpec?.pickerSubtitle ?? manifest.wizard.intro}</p>
                </>
              ) : (
                <>
                  <div className="cz-wizard-kicker-row">
                    <span className="cz-wizard-kicker">{manifest.name}</span>
                    {entrySpec && (
                      <button
                        type="button"
                        className="cz-wizard-switch-link"
                        disabled={saving || testing}
                        onClick={handleBackToPicker}
                      >
                        切换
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
            {!isPickerMode && steps.length > 1 && (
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
        {!isPickerMode && steps.length > 1 && (
          <div className="cz-wizard-progress-track" aria-hidden="true">
            <div className="cz-wizard-progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
        )}

        {/* Body */}
        <div className="cz-wizard-body">
          {errorMsg && (
            <div className="cz-card-error" role="alert">
              {errorMsg}
            </div>
          )}

          {isPickerMode && entrySpec ? (
            <div className="cz-entry-picker">
              {groupedEntries.map((group) => (
                <section key={group.label || 'default'} className="cz-entry-group">
                  {group.label && <div className="cz-entry-group-label">{group.label}</div>}
                  <div className="cz-entry-grid">
                    {group.items.map((entry) => {
                      const isActiveSaved = configuredEntry?.id === entry.id;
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
                              {isActiveSaved ? (
                                <span className="cz-entry-badge is-active">当前使用</span>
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
          ) : currentStep?.kind === 'guide' ? (
            <div className="cz-wizard-step-panel">
              <div className="cz-wiz-step-intro">
                <h3 className="cz-wizard-step-heading">{currentStep.guide.title}</h3>
                {currentStep.guide.subtitle && (
                  <p className="cz-wizard-step-desc">{currentStep.guide.subtitle}</p>
                )}
              </div>

              <ol className="cz-wiz-numbered-steps">
                {currentStep.guide.steps.map((line, i) => (
                  <li key={i} className="cz-wiz-numbered-item">
                    <span className="cz-wiz-numbered-dot cz-mono-num">{i + 1}</span>
                    <span>{line}</span>
                  </li>
                ))}
              </ol>

              {/* Single clear external jump button */}
              {currentStep.guide.actionLink && isSafeHttpUrl(currentStep.guide.actionLink.url) && (
                <div className="cz-wiz-single-cta-wrap">
                  <a
                    href={currentStep.guide.actionLink.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cz-btn cz-wiz-single-cta"
                  >
                    <span>{currentStep.guide.actionLink.label}</span>
                    <ExternalLink size={15} aria-hidden="true" />
                  </a>
                </div>
              )}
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
                    启用该连接器（后台 0 AI 额度增量同步）
                  </span>
                </label>
              </section>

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
              <span>只读接入 · 密钥仅以 0600 权限保存在本机 .secrets/</span>
            </div>
          )}
        </div>

        {/* Footer (hidden on picker screen — clicking any entry immediately enters) */}
        {!isPickerMode && (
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
                    commitPendingTagDrafts();
                    setStepIndex((i) => Math.min(steps.length - 1, i + 1));
                  }}
                >
                  <span>
                    {currentStep?.kind === 'guide' && currentStep.guide.nextLabel
                      ? currentStep.guide.nextLabel
                      : '下一步'}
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
      </div>
    </div>
  );
};
