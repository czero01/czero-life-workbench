import React, { useEffect, useRef, useState } from 'react';
import {
  BellRing,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Pencil,
  Plus,
  Trash2
} from 'lucide-react';
import type { CountdownAlertPayload } from '../schema/molds.js';
import { subscribePluginQuickAction } from '../web/src/utils/pluginQuickAction.js';
import {
  getCountdownAlertProfile,
  getMoldSemanticMeta,
  type CountdownRecurringPreset
} from './domain-profiles.js';
import {
  addDaysToIsoDate,
  buildMoldSurfaceAttributes,
  generateSafeId,
  getTodayIsoDate,
  handleEditorKeyDown,
  resolveEffectivePackCategory,
  stopCardEvent,
  type MoldAestheticContext,
  type MoldMutationHandler
} from './types.js';

export interface CountdownAlertMoldProps {
  packId?: string;
  cardId?: string;
  cardTitle?: string;
  data: CountdownAlertPayload;
  compact?: boolean;
  aestheticContext?: MoldAestheticContext;
  onMutateCard?: MoldMutationHandler;
}

type CountdownEvent = CountdownAlertPayload['events'][number];
type SeverityLevel = 'info' | 'warning' | 'urgent';

interface CountdownDraft {
  id: string | null;
  label: string;
  targetDate: string;
  cycleDays: string;
  severity: SeverityLevel;
  category: string;
  note: string;
}

function computeDaysRemaining(targetDateStr: string): number {
  const parts = targetDateStr.split('-').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return 0;
  }
  const [y, m, d] = parts;
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const targetUtc = Date.UTC(y, m - 1, d);
  return Math.round((targetUtc - todayUtc) / 86_400_000);
}

function formatCountdownParts(
  days: number,
  customLabel?: string
): { digits: string; unit: string; full: string } {
  if (customLabel && customLabel.trim().length > 0) {
    return { digits: customLabel, unit: '', full: customLabel };
  }
  if (days > 0) {
    return {
      digits: days < 10 ? `0${days}` : String(days),
      unit: '天后',
      full: `还有 ${days} 天`
    };
  }
  if (days === 0) return { digits: '00', unit: '今天', full: '就在今天' };
  return {
    digits: String(Math.abs(days)),
    unit: '天前',
    full: `已过 ${Math.abs(days)} 天`
  };
}

const SEVERITY_TEXT: Record<SeverityLevel, string> = {
  info: '提醒',
  warning: '临近',
  urgent: '紧急'
};

export const CountdownAlertMold: React.FC<CountdownAlertMoldProps> = ({
  packId = '',
  cardId = '',
  cardTitle,
  data,
  compact = false,
  aestheticContext,
  onMutateCard
}) => {
  const canEdit = Boolean(onMutateCard && packId && cardId);
  const effectiveCategory = resolveEffectivePackCategory(aestheticContext, packId);
  const surfaceAttrs = buildMoldSurfaceAttributes(aestheticContext, packId);
  const semanticMeta = getMoldSemanticMeta('countdown-alert');
  const profile = getCountdownAlertProfile(packId, cardId, {
    packCategory: effectiveCategory,
    packName: aestheticContext?.packName,
    cardTitle
  });
  const allEvents = data.events ?? [];
  const events = compact ? allEvents.slice(0, 3) : allEvents;

  const [draft, setDraft] = useState<CountdownDraft | null>(null);
  const [showOptionalFields, setShowOptionalFields] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checkingNotify, setCheckingNotify] = useState(false);
  const [notifyFeedback, setNotifyFeedback] = useState<{
    type: 'ok' | 'info' | 'error';
    text: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const commit = async (nextData: CountdownAlertPayload): Promise<boolean> => {
    if (!onMutateCard || !packId || !cardId) return false;
    setSaving(true);
    setErrorMsg(null);
    try {
      await onMutateCard(packId, cardId, 'replace', nextData);
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存失败，请重试');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const closeDraft = () => {
    setDraft(null);
    setShowOptionalFields(false);
    setErrorMsg(null);
  };

  const openCreateForm = () => {
    setErrorMsg(null);
    setShowOptionalFields(false);
    setDraft({
      id: null,
      label: '',
      targetDate: addDaysToIsoDate(getTodayIsoDate(), 7),
      cycleDays: '',
      severity: 'info',
      category: '',
      note: ''
    });
  };

  const quickActionRef = useRef<(actionId: string) => void>(() => undefined);
  quickActionRef.current = (actionId: string) => {
    if (!canEdit) return;
    if (actionId === 'countdown:new') {
      openCreateForm();
    }
  };

  useEffect(() => {
    if (compact || !packId) return;
    return subscribePluginQuickAction(packId, (event) => {
      quickActionRef.current(event.actionId);
    });
  }, [compact, packId]);

  const openEditForm = (evt: CountdownEvent) => {
    setErrorMsg(null);
    setShowOptionalFields(false);
    setDraft({
      id: evt.id,
      label: evt.label,
      targetDate: evt.targetDate,
      cycleDays: typeof evt.cycleDays === 'number' ? String(evt.cycleDays) : '',
      severity: evt.severity ?? 'info',
      category: evt.category ?? '',
      note: evt.note ?? ''
    });
  };

  const handleSaveDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!draft || saving) return;

    const label = draft.label.trim().slice(0, 80);
    if (!label) {
      setErrorMsg('请填写提醒名称');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.targetDate)) {
      setErrorMsg('请选择有效的目标日期');
      return;
    }

    let cycleDays: number | undefined;
    if (draft.cycleDays.trim() !== '') {
      const parsed = Number.parseInt(draft.cycleDays, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setShowOptionalFields(true);
        setErrorMsg('重复周期须为正整数天数');
        return;
      }
      cycleDays = parsed;
    }

    const nextEvent: CountdownEvent = {
      id: draft.id ?? generateSafeId('evt'),
      label,
      targetDate: draft.targetDate,
      ...(typeof cycleDays === 'number' ? { cycleDays } : {}),
      severity: draft.severity,
      ...(draft.category.trim() ? { category: draft.category.trim().slice(0, 30) } : {}),
      ...(draft.note.trim() ? { note: draft.note.trim().slice(0, 160) } : {})
    };

    const nextEvents = draft.id
      ? allEvents.map((ev) => (ev.id === draft.id ? nextEvent : ev))
      : [...allEvents, nextEvent];

    const ok = await commit({ ...data, events: nextEvents });
    if (ok) closeDraft();
  };

  const handleDeleteEvent = async (id: string) => {
    if (saving) return;
    if (draft?.id === id) closeDraft();
    await commit({
      ...data,
      events: allEvents.filter((ev) => ev.id !== id)
    });
  };

  const handleAddPreset = async (preset: CountdownRecurringPreset) => {
    if (!canEdit || saving) return;
    const newEvent: CountdownEvent = {
      id: generateSafeId('evt'),
      label: preset.label,
      targetDate: addDaysToIsoDate(getTodayIsoDate(), preset.cycleDays),
      cycleDays: preset.cycleDays,
      severity: preset.severity,
      category: preset.category,
      ...(preset.note ? { note: preset.note } : {})
    };
    const ok = await commit({ ...data, events: [...allEvents, newEvent] });
    if (ok) closeDraft();
  };

  const handleCompleteCycle = async (evt: CountdownEvent) => {
    if (saving || typeof evt.cycleDays !== 'number' || evt.cycleDays <= 0) return;
    const days = computeDaysRemaining(evt.targetDate);
    const baseDate = days <= 0 ? getTodayIsoDate() : evt.targetDate;
    const nextDate = addDaysToIsoDate(baseDate, evt.cycleDays);

    const nextEvents = allEvents.map((ev) => {
      if (ev.id !== evt.id) return ev;
      const { remainingLabel: _removed, ...rest } = ev;
      return {
        ...rest,
        targetDate: nextDate
      };
    });
    await commit({ ...data, events: nextEvents });
  };

  const handleCheckDueNotifications = async () => {
    if (!packId || checkingNotify) return;
    setCheckingNotify(true);
    setNotifyFeedback(null);
    try {
      const res = await fetch('/api/notifications/check-countdowns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ packId, force: true })
      });
      const json = (await res.json()) as {
        ok?: boolean;
        matchedCount?: number;
        sentCount?: number;
        matches?: Array<{
          label: string;
          timingText: string;
          sentChannels: number;
          advanceNoticeDays: number;
        }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(json?.error?.message || `触发到期提醒失败 (${res.status})`);
      }
      const matched = json.matchedCount ?? 0;
      const sent = json.sentCount ?? 0;
      if (matched === 0) {
        setNotifyFeedback({
          type: 'info',
          text: '当前暂无进入提前提醒窗口的到期项（可新增或将某项日期改到未来 5 天内再点此立即测试推送）。'
        });
      } else if (sent > 0) {
        const preview = (json.matches ?? [])
          .slice(0, 2)
          .map((m) => `「${m.label}」${m.timingText}`)
          .join('、');
        setNotifyFeedback({
          type: 'ok',
          text: `✓ 已触发 ${sent} 条到期提醒（${preview}${matched > 2 ? ' 等' : ''}），请查收浏览器/桌面/手机通知。`
        });
      } else {
        setNotifyFeedback({
          type: 'info',
          text: `检测到 ${matched} 项临近到期，但当前未启用可用通知通道，请在「设置 → 多端消息通知」开启。`
        });
      }
    } catch (err) {
      setNotifyFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '检查到期提醒失败'
      });
    } finally {
      setCheckingNotify(false);
    }
  };

  const filledOptionalCount = draft
    ? [
        Boolean(draft.cycleDays.trim()),
        draft.severity !== 'info',
        Boolean(draft.category.trim()),
        Boolean(draft.note.trim())
      ].filter(Boolean).length
    : 0;

  const renderActionBar = () => {
    if (!canEdit || (allEvents.length === 0 && !draft)) return null;
    return (
      <div className="cz-countdown-action-bar" onClick={stopCardEvent} onPointerDown={stopCardEvent}>
        <button
          type="button"
          className={compact ? 'cz-add-cta is-compact is-grow' : 'cz-add-cta is-lg'}
          onClick={() => (draft && !draft.id ? closeDraft() : openCreateForm())}
        >
          <Plus size={compact ? 16 : 17} strokeWidth={2.5} aria-hidden="true" />
          <span>添加倒计时</span>
        </button>
        {allEvents.length > 0 && (
          <button
            type="button"
            className={
              compact
                ? 'cz-add-cta is-soft is-compact is-icon-only'
                : 'cz-add-cta is-soft is-compact'
            }
            disabled={checkingNotify || saving}
            aria-label="检查并推送到期提醒"
            title="按提前提醒天数立即检查到期事项并通过内核通知中心推送"
            onClick={() => void handleCheckDueNotifications()}
          >
            <BellRing size={15} aria-hidden="true" />
            {!compact && <span>{checkingNotify ? '检查推送中…' : '检查并推送到期提醒'}</span>}
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="cz-mold cz-countdown-mold" data-mold="countdown-alert" {...surfaceAttrs}>
      {!compact && renderActionBar()}

      {notifyFeedback && (
        <p
          className={notifyFeedback.type === 'error' ? 'cz-mold-error' : 'cz-muted-text'}
          style={{ margin: '0 0 8px', fontSize: '0.8rem', lineHeight: 1.45 }}
          role="status"
        >
          {notifyFeedback.text}
        </p>
      )}

      {errorMsg && (
        <p className="cz-mold-error" role="alert">
          {errorMsg}
        </p>
      )}

      {draft && canEdit && (
        <form
          className="cz-mold-form"
          onSubmit={handleSaveDraft}
          onClick={stopCardEvent}
          onPointerDown={stopCardEvent}
        >
          {!draft.id &&
            profile.recurringPresets &&
            profile.recurringPresets.length > 0 && (
              <div className="cz-mold-preset-block">
                <span className="cz-mold-preset-label">常用周期模板（点按直接添加）</span>
                <div className="cz-mold-chip-row">
                  {profile.recurringPresets.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="cz-mold-chip"
                      disabled={saving}
                      onClick={() => void handleAddPreset(preset)}
                    >
                      {preset.label} · {preset.cycleDays}天
                    </button>
                  ))}
                </div>
              </div>
            )}

          <div className="cz-mold-form-grid">
            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`cd-label-${cardId}`}>
                事项名称 *
              </label>
              <input
                id={`cd-label-${cardId}`}
                type="text"
                className="cz-mold-input"
                placeholder={profile.labelPlaceholder}
                maxLength={80}
                value={draft.label}
                autoFocus
                onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
              />
            </div>

            <div className="cz-mold-field">
              <label className="cz-mold-field-label" htmlFor={`cd-date-${cardId}`}>
                目标日期 *
              </label>
              <input
                id={`cd-date-${cardId}`}
                type="date"
                className="cz-mold-input cz-mono-num"
                value={draft.targetDate}
                onChange={(e) => setDraft({ ...draft, targetDate: e.target.value })}
                onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
              />
            </div>
          </div>

          {showOptionalFields && (
            <div
              id={`cd-optional-${cardId}`}
              className="cz-mold-form-grid cz-mold-optional-fields"
            >
              <div className="cz-mold-field">
                <label className="cz-mold-field-label" htmlFor={`cd-cycle-${cardId}`}>
                  循环周期（天）
                </label>
                <input
                  id={`cd-cycle-${cardId}`}
                  type="number"
                  className="cz-mold-input cz-mono-num"
                  min={1}
                  placeholder="可选，如 30"
                  value={draft.cycleDays}
                  onChange={(e) => setDraft({ ...draft, cycleDays: e.target.value })}
                  onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
                />
              </div>

              <div className="cz-mold-field">
                <label className="cz-mold-field-label" htmlFor={`cd-sev-${cardId}`}>
                  重要级别
                </label>
                <select
                  id={`cd-sev-${cardId}`}
                  className="cz-mold-select"
                  value={draft.severity}
                  onChange={(e) =>
                    setDraft({ ...draft, severity: e.target.value as SeverityLevel })
                  }
                >
                  <option value="info">提醒</option>
                  <option value="warning">临近</option>
                  <option value="urgent">紧急</option>
                </select>
              </div>

              <div className="cz-mold-field">
                <label className="cz-mold-field-label" htmlFor={`cd-cat-${cardId}`}>
                  分类
                </label>
                <input
                  id={`cd-cat-${cardId}`}
                  type="text"
                  className="cz-mold-input"
                  placeholder={profile.categoryPlaceholder}
                  maxLength={30}
                  value={draft.category}
                  onChange={(e) => setDraft({ ...draft, category: e.target.value })}
                  onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
                />
                {profile.categoryPresets && profile.categoryPresets.length > 0 && (
                  <div className="cz-mold-chip-row" role="group" aria-label="快捷分类选择">
                    {profile.categoryPresets.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        className={`cz-mold-chip${draft.category === cat ? ' is-active' : ''}`}
                        onClick={() => setDraft({ ...draft, category: cat })}
                      >
                        {cat}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="cz-mold-field">
                <label className="cz-mold-field-label" htmlFor={`cd-note-${cardId}`}>
                  备注
                </label>
                <input
                  id={`cd-note-${cardId}`}
                  type="text"
                  className="cz-mold-input"
                  placeholder={profile.notePlaceholder}
                  maxLength={160}
                  value={draft.note}
                  onChange={(e) => setDraft({ ...draft, note: e.target.value })}
                  onKeyDown={(e) => handleEditorKeyDown(e, closeDraft)}
                />
              </div>
            </div>
          )}

          <div className="cz-mold-form-actions">
            <button
              type="button"
              className={`cz-mold-pill-btn is-ghost cz-mold-optional-toggle is-push-left${showOptionalFields ? ' is-active' : ''}`}
              aria-expanded={showOptionalFields}
              aria-controls={`cd-optional-${cardId}`}
              onClick={() => setShowOptionalFields((prev) => !prev)}
            >
              {showOptionalFields ? (
                <ChevronUp size={13} aria-hidden="true" />
              ) : (
                <ChevronDown size={13} aria-hidden="true" />
              )}
              <span>{showOptionalFields ? '收起选填项' : '展开选填项'}</span>
              {!showOptionalFields && filledOptionalCount > 0 && (
                <span className="cz-mold-optional-badge cz-mono-num">
                  已填 {filledOptionalCount} 项
                </span>
              )}
            </button>
            <button
              type="button"
              className="cz-mold-pill-btn"
              onClick={closeDraft}
            >
              取消
            </button>
            <button
              type="submit"
              className="cz-add-cta is-compact"
              disabled={saving || !draft.label.trim()}
            >
              <Plus size={15} strokeWidth={2.4} aria-hidden="true" />
              <span>{draft.id ? '保存修改' : '添加倒计时'}</span>
            </button>
          </div>
        </form>
      )}

      {events.length === 0 ? (
        <div
          className={`cz-mold-empty${effectiveCategory === 'custom' ? ' is-custom-empty' : ''}`}
          onClick={stopCardEvent}
        >
          {effectiveCategory === 'custom' && (
            <div className="cz-mold-empty-kicker">
              <span className="cz-mold-empty-dot" aria-hidden="true" />
              <span>{semanticMeta.emptyKicker}</span>
            </div>
          )}
          <p className="cz-mold-empty-text">{profile.emptyText}</p>
          {canEdit &&
            !draft &&
            profile.recurringPresets &&
            profile.recurringPresets.length > 0 && (
              <div className="cz-mold-preset-block">
                <div className="cz-mold-chip-row" role="group" aria-label="一键添加常用养护周期">
                  {profile.recurringPresets.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="cz-mold-chip"
                      disabled={saving}
                      onClick={() => void handleAddPreset(preset)}
                    >
                      {preset.label} · {preset.cycleDays}天
                    </button>
                  ))}
                </div>
              </div>
            )}
          {canEdit && !draft && (
            <div className="cz-mold-empty-actions">
              <button
                type="button"
                className={compact ? 'cz-add-cta is-compact' : 'cz-add-cta is-lg'}
                onClick={openCreateForm}
              >
                <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
                <span>添加倒计时</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <ul className="cz-countdown-list">
          {events.map((evt) => {
            const days = computeDaysRemaining(evt.targetDate);
            const parts = formatCountdownParts(days, evt.remainingLabel);
            const severity: SeverityLevel = evt.severity ?? 'info';
            const isRecurring = typeof evt.cycleDays === 'number' && evt.cycleDays > 0;
            return (
              <li
                key={evt.id}
                className={`cz-countdown-item is-${severity}`}
                data-severity={severity}
              >
                {/* Solari Split-Flap Mechanical Flip Tile */}
                <div
                  className={`cz-splitflap-tile is-${severity}`}
                  title={parts.full}
                  aria-label={parts.full}
                >
                  <div className="cz-splitflap-face">
                    <span className="cz-splitflap-digits cz-mono-num">{parts.digits}</span>
                  </div>
                  {parts.unit && (
                    <span className="cz-splitflap-unit cz-mono-num">{parts.unit}</span>
                  )}
                </div>

                <div className="cz-countdown-main">
                  <div className="cz-countdown-top-row">
                    <span className={`cz-severity-chip is-${severity}`}>
                      <span className="cz-severity-dot" aria-hidden="true" />
                      {SEVERITY_TEXT[severity]}
                    </span>
                    {evt.category && (
                      <span className="cz-countdown-category">{evt.category}</span>
                    )}
                    {isRecurring && (
                      <span className="cz-countdown-cycle cz-mono-num">
                        每 {evt.cycleDays} 天
                      </span>
                    )}
                    <span className="cz-countdown-date cz-mono-num">{evt.targetDate}</span>
                    {canEdit && (
                      <span className="cz-mold-row-actions" onClick={stopCardEvent}>
                        <button
                          type="button"
                          className="cz-mold-icon-btn"
                          aria-label={`编辑 ${evt.label}`}
                          onClick={() => openEditForm(evt)}
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          className="cz-mold-icon-btn is-danger"
                          aria-label={`删除 ${evt.label}`}
                          disabled={saving}
                          onClick={() => void handleDeleteEvent(evt.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </span>
                    )}
                  </div>
                  <div className="cz-countdown-label">{evt.label}</div>
                  {evt.note && (
                    <div className="cz-muted-text cz-countdown-note">{evt.note}</div>
                  )}
                  {canEdit && isRecurring && (
                    <div className="cz-countdown-actions-row" onClick={stopCardEvent}>
                      <button
                        type="button"
                        className="cz-countdown-cycle-btn"
                        disabled={saving}
                        onClick={() => void handleCompleteCycle(evt)}
                      >
                        <CheckCircle2 size={13} aria-hidden="true" />
                        <span>完成本周期</span>
                      </button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {compact && renderActionBar()}
    </div>
  );
};
