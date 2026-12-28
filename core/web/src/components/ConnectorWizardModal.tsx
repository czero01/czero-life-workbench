import { SourceIcon } from './SourceIcon.js';
import { LockKeyhole, ShieldCheck } from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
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
  WizardField
} from '../types/v2.js';
import { isSafeHttpUrl } from '../utils/safeHighlight.js';

export interface ConnectorWizardModalProps {
  open: boolean;
  connector: ConnectorSummary | null;
  onClose: () => void;
  onSaved?: (connector?: ConnectorSummary, kbStats?: KbStats) => void;
}

const SYNC_INTERVAL_OPTIONS = [
  { value: 0, label: '仅手动同步（关闭后台轮询）' },
  { value: 15, label: '每 15 分钟增量同步（0 AI 额度）' },
  { value: 30, label: '每 30 分钟增量同步（推荐 · 0 AI 额度）' },
  { value: 60, label: '每 1 小时增量同步（0 AI 额度）' },
  { value: 120, label: '每 2 小时增量同步（0 AI 额度）' },
  { value: 360, label: '每 6 小时增量同步（0 AI 额度）' },
  { value: 1440, label: '每日同步一次（0 AI 额度）' }
];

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

export const ConnectorWizardModal: React.FC<ConnectorWizardModalProps> = ({
  open,
  connector,
  onClose,
  onSaved
}) => {
  const [stepIndex, setStepIndex] = useState(0);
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

  const wizardSteps = useMemo(() => {
    if (!manifest) return [];
    const baseSteps = manifest.wizard.steps;
    return [
      ...baseSteps.map((s) => ({ kind: 'manifest' as const, step: s })),
      {
        kind: 'finish' as const,
        step: {
          id: 'test-and-sync',
          title: `第 ${baseSteps.length + 1} 步 · 连通测试与首次同步`,
          description:
            '先点击「一键测试连接」确认通道正常，再选择 0 AI 额度的后台增量同步周期并点亮接入。',
          fields: [] as WizardField[]
        }
      }
    ];
  }, [manifest]);

  // Initialize wizard form state whenever connector opens
  useEffect(() => {
    if (!open || !connector) return;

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

    setStepIndex(0);
    setSettingsValues(initSettings);
    setSecretValues(initSecrets);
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
  }, [open, connector]);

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

  const currentStepItem = wizardSteps[stepIndex] ?? wizardSteps[0];
  const isLastStep = stepIndex === wizardSteps.length - 1;

  const commitPendingTagDrafts = (): Record<string, unknown> => {
    const merged: Record<string, unknown> = { ...settingsValues };
    let changed = false;
    for (const [key, draft] of Object.entries(tagDrafts)) {
      const additions = parseTagInput(draft);
      if (additions.length === 0) continue;
      const existing = Array.isArray(merged[key]) ? (merged[key] as string[]) : [];
      const next = Array.from(new Set([...existing, ...additions]));
      merged[key] = next;
      changed = true;
    }
    if (changed) {
      setSettingsValues(merged);
      setTagDrafts({});
    }
    return merged;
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

  const renderField = (field: WizardField) => {
    if (!shouldShowField(field, settingsValues)) return null;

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
            <span className="cz-wiz-checkbox-label">{field.label}</span>
          </label>
          {field.helpText && <p className="cz-wiz-help">{field.helpText}</p>}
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
            <span>{field.label}</span>
            {field.required && <span className="cz-wiz-req">*</span>}
          </label>
          <div className="cz-wiz-tags-input-row">
            <input
              id={fieldId}
              type="text"
              className="cz-input"
              placeholder={field.placeholder ?? '输入后按回车添加'}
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
          {field.helpText && <p className="cz-wiz-help">{field.helpText}</p>}
        </div>
      );
    }

    if (field.type === 'select') {
      const value = String(settingsValues[field.key] ?? field.defaultValue ?? '');
      return (
        <div key={field.key} className="cz-wiz-field">
          <label className="cz-wiz-label" htmlFor={fieldId}>
            <span>{field.label}</span>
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
          {field.helpText && <p className="cz-wiz-help">{field.helpText}</p>}
        </div>
      );
    }

    if (field.type === 'textarea') {
      const value = String(settingsValues[field.key] ?? '');
      return (
        <div key={field.key} className="cz-wiz-field">
          <label className="cz-wiz-label" htmlFor={fieldId}>
            <span>{field.label}</span>
            {field.required && <span className="cz-wiz-req">*</span>}
          </label>
          <textarea
            id={fieldId}
            className="cz-textarea"
            rows={4}
            placeholder={field.placeholder}
            value={value}
            onChange={(e) =>
              setSettingsValues((prev) => ({ ...prev, [field.key]: e.target.value }))
            }
          />
          {field.helpText && <p className="cz-wiz-help">{field.helpText}</p>}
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
              <span>{field.label}</span>
              {field.required && !savedSecretMeta?.hasSecret && (
                <span className="cz-wiz-req">*</span>
              )}
            </label>
            {savedSecretMeta?.hasSecret && (
              <span className="cz-badge cz-secret-saved-badge">
                <LockKeyhole size={14} /> 已保存 {savedSecretMeta.maskedPreview}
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
                  ? `已加密保存 (${savedSecretMeta.maskedPreview})，留空则保持不变`
                  : field.placeholder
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
          {field.helpText && <p className="cz-wiz-help">{field.helpText}</p>}
        </div>
      );
    }

    return (
      <div key={field.key} className="cz-wiz-field">
        <label className="cz-wiz-label" htmlFor={fieldId}>
          <span>{field.label}</span>
          {field.required && <span className="cz-wiz-req">*</span>}
        </label>
        <input
          id={fieldId}
          type={field.type === 'number' ? 'number' : 'text'}
          className="cz-input"
          placeholder={field.placeholder}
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
        {field.helpText && <p className="cz-wiz-help">{field.helpText}</p>}
      </div>
    );
  };

  return (
    <div
      className="cz-backdrop is-center"
      role="dialog"
      aria-modal="true"
      aria-label={`${manifest.name} 接入引导向导`}
      onClick={() => {
        if (!saving && !testing) onClose();
      }}
    >
      <div className="cz-wizard-modal" onClick={(e) => e.stopPropagation()}>
        <div className="cz-wizard-head">
          <div className="cz-wizard-head-left">
            <SourceIcon id={manifest.id} />
            <div>
              <div className="cz-section-mini-label">
                只读接入
              </div>
              <h2 className="cz-wizard-title">{manifest.name}</h2>
              <p className="cz-wizard-intro">{manifest.wizard.intro}</p>
            </div>
          </div>
          <button
            type="button"
            className="cz-btn cz-btn-ghost"
            disabled={saving || testing}
            onClick={onClose}
          >
            关闭
          </button>
        </div>

        {/* Stepper Bar */}
        <div className="cz-wizard-stepper" role="tablist" aria-label="向导步骤">
          {wizardSteps.map((item, idx) => {
            const active = idx === stepIndex;
            const passed = idx < stepIndex;
            return (
              <button
                key={item.step.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`cz-wizard-step-pill${active ? ' is-active' : ''}${
                  passed ? ' is-done' : ''
                }`}
                onClick={() => {
                  commitPendingTagDrafts();
                  setStepIndex(idx);
                }}
              >
                <span className="cz-wizard-step-num cz-mono-num">
                  {passed ? '✓' : idx + 1}
                </span>
                <span className="cz-wizard-step-name">{item.step.title}</span>
              </button>
            );
          })}
        </div>

        <div className="cz-wizard-body">
          {errorMsg && (
            <div className="cz-card-error" role="alert">
              {errorMsg}
            </div>
          )}

          {currentStepItem.kind === 'manifest' ? (
            <div className="cz-wizard-step-panel">
              <h3 className="cz-wizard-step-heading">{currentStepItem.step.title}</h3>
              <p className="cz-wizard-step-desc">{currentStepItem.step.description}</p>

              {currentStepItem.step.tips && currentStepItem.step.tips.length > 0 && (
                <div className="cz-wizard-tips-box">
                  <div className="cz-section-mini-label">操作步骤</div>
                  <ul className="cz-wizard-tips-list">
                    {currentStepItem.step.tips.map((tip, i) => (
                      <li key={i}>{tip}</li>
                    ))}
                  </ul>
                </div>
              )}

              {currentStepItem.step.helpLinks &&
                currentStepItem.step.helpLinks.length > 0 && (
                  <div className="cz-wizard-links-row">
                    {currentStepItem.step.helpLinks
                      .filter((link) => isSafeHttpUrl(link.url))
                      .map((link) => (
                        <a
                          key={link.url}
                          href={link.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="cz-btn cz-btn-compact cz-wizard-ext-link"
                        >
                          <span>{link.label}</span>
                          <span aria-hidden="true">↗</span>
                        </a>
                      ))}
                  </div>
                )}

              {currentStepItem.step.fields.length > 0 && (
                <div className="cz-wizard-fields-grid">
                  {currentStepItem.step.fields.map((field) => renderField(field))}
                </div>
              )}
            </div>
          ) : (
            <div className="cz-wizard-step-panel">
              <h3 className="cz-wizard-step-heading">{currentStepItem.step.title}</h3>
              <p className="cz-wizard-step-desc">{currentStepItem.step.description}</p>

              {/* Step 3: Live Test Connection */}
              <section className="cz-wizard-action-box">
                <div className="cz-wizard-action-head">
                  <div>
                    <strong>一键连通测试（Test Connection）</strong>
                    <p className="cz-muted-text">
                      使用当前填写的参数实时检测连接，不会修改任何远端数据。
                    </p>
                  </div>
                  <button
                    type="button"
                    className="cz-btn"
                    disabled={testing || saving}
                    onClick={() => void handleRunTest()}
                  >
                    {testing ? '正在检测连通性...' : '⚡ 测试连接'}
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
                      {testResult.ok ? '✓ 连通测试通过' : '✕ 连通测试未通过'}
                    </div>
                    <p>{testResult.summary}</p>
                    {testResult.hint && (
                      <p className="cz-wizard-result-hint">排障建议：{testResult.hint}</p>
                    )}
                  </div>
                )}
              </section>

              {/* Step 4: Sync Schedule */}
              <section className="cz-wizard-action-box">
                <strong>定时同步策略（Layer A · 0 AI 额度）</strong>
                <div className="cz-wizard-schedule-grid">
                  <label className="cz-wiz-field">
                    <span className="cz-wiz-label">后台增量拉取频率</span>
                    <select
                      aria-label="后台增量拉取频率"
                      className="cz-select cz-wiz-select"
                      value={intervalMinutes}
                      onChange={(e) => setIntervalMinutes(Number(e.target.value))}
                    >
                      {SYNC_INTERVAL_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="cz-wiz-checkbox-row cz-wiz-enable-row">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) => setEnabled(e.target.checked)}
                    />
                    <span className="cz-wiz-checkbox-label">
                      启用该连接器（允许后台按周期自动增量同步入库）
                    </span>
                  </label>
                </div>
              </section>

              {syncResult && (
                <div
                  className={`cz-wizard-result-banner ${
                    syncResult.ok ? 'is-ok' : 'is-error'
                  }`}
                  role="status"
                >
                  <div className="cz-wizard-result-title">
                    {syncResult.ok ? '✓ 配置已保存并完成首次同步' : '⚠ 配置已保存，但同步遇到问题'}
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

          {manifest.complianceNote && (
            <div className="cz-wizard-compliance">
              <span aria-hidden="true"><ShieldCheck size={16} /></span>
              <span>{manifest.complianceNote}</span>
            </div>
          )}
        </div>

        <div className="cz-wizard-foot">
          <div className="cz-wizard-foot-left">
            {stepIndex > 0 && (
              <button
                type="button"
                className="cz-btn"
                disabled={saving || testing}
                onClick={() => {
                  commitPendingTagDrafts();
                  setStepIndex((i) => Math.max(0, i - 1));
                }}
              >
                ← 上一步
              </button>
            )}
          </div>

          <div className="cz-wizard-foot-right">
            {!isLastStep ? (
              <button
                type="button"
                className="cz-btn is-primary"
                onClick={() => {
                  commitPendingTagDrafts();
                  setStepIndex((i) => Math.min(wizardSteps.length - 1, i + 1));
                }}
              >
                下一步 →
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="cz-btn"
                  disabled={saving || testing}
                  onClick={() => void handleSave(false)}
                >
                  仅保存配置
                </button>
                <button
                  type="button"
                  className="cz-btn is-primary"
                  disabled={saving || testing}
                  onClick={() => void handleSave(true)}
                >
                  {saving ? '正在保存并同步...' : '保存并立即同步 →'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
