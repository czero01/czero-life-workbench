import { ChevronDown, Download, Import, RefreshCw, ShieldCheck } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { exportAgentSessions, saveConnectorConfig, syncConnector, testConnector } from '../hooks/useV2Api.js';
import type { ConnectorSummary, KbStats } from '../types/v2.js';

interface AgentLogImportProps {
  settings: Record<string, unknown>;
  enabled: boolean;
  intervalMinutes: number;
  saving: boolean;
  setSaving: (busy: boolean) => void;
  onClose: () => void;
  onSaved?: (connector?: ConnectorSummary, kbStats?: KbStats) => void;
  children: React.ReactNode;
  sourceNames: ReadonlyArray<{ id: string; label: string }>;
  customDirectory: boolean;
  hasDraft: boolean;
}

interface Scan {
  total: number;
  pending: number;
  limited: boolean;
  batchSize: number;
  bySource: Record<string, number>;
}

async function scanSessions(settings: Record<string, unknown>): Promise<Scan> {
  const { details, summary, ok } = await testConnector('agent-logs', { settings });
  const total = details?.totalMatched;
  if (typeof total !== 'number' || (!ok && total !== 0)) {
    throw new Error(summary || '无法读取本机会话，请重新检测。');
  }
  return {
    total,
    pending: Number(details?.pendingCount ?? total),
    limited: details?.scanLimitReached === true,
    batchSize: Number(details?.maxSessionsPerSync ?? settings.maxSessionsPerSync ?? 80),
    bySource: (details?.bySource ?? {}) as Record<string, number>
  };
}

export function AgentLogImport({
  settings, enabled, intervalMinutes, saving, setSaving, onClose, onSaved, children,
  sourceNames, customDirectory, hasDraft
}: AgentLogImportProps) {
  const [advanced, setAdvanced] = useState(customDirectory);
  const [revision, setRevision] = useState(0);
  const [scan, setScan] = useState<Scan | null>(null);
  const [scanError, setScanError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState('');
  const stop = useRef(false);
  const selected = [settings.sources, settings.directories].some((v) => Array.isArray(v) && v.length);
  // Ignore incidental parent renders, including live connector status updates.
  const scanKey = JSON.stringify(settings);

  useEffect(() => {
    setScan(null);
    setScanError('');
    setSaveError('');
    setResult('');
    if (!selected || hasDraft) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void scanSessions(JSON.parse(scanKey)).then(
        (res) => { if (!cancelled) setScan(res); },
        (err) => { if (!cancelled) setScanError(err instanceof Error ? err.message : String(err)); }
      );
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [scanKey, revision, selected, hasDraft]);

  const download = async () => {
    setExporting(true);
    setSaving(true);
    setSaveError('');
    try {
      const file = await exportAgentSessions(settings);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = `AI-会话摘要-${new Date().toISOString().slice(0, 10)}.md`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
      setSaving(false);
    }
  };

  const submit = async (importNow: boolean) => {
    setSaving(true);
    setSaveError('');
    setImporting(importNow);
    setProgress(importNow ? '正在导入…' : '正在保存…');
    stop.current = false;
    let added = 0;
    let updated = 0;
    let saved: ConnectorSummary | undefined;
    let kbStats: KbStats | undefined;
    try {
      const config = await saveConnectorConfig('agent-logs', { settings, enabled, intervalMinutes });
      saved = config.connector;
      if (!importNow || !scan) {
        onClose();
        return;
      }
      // Each incremental sync advances the server cursor. Bound the run to the
      // preview so a live, constantly changing session cannot keep it running.
      const batchSize = Math.max(1, scan.batchSize);
      const batches = Math.ceil(scan.pending / batchSize);
      for (let i = 0; i < batches && !stop.current; i++) {
        if (batches > 1) setProgress(`正在导入第 ${i + 1} / ${batches} 批…`);
        const synced = await syncConnector('agent-logs', 'incremental');
        if (!synced.ok) throw new Error(synced.summary);
        saved = synced.connector ?? saved;
        kbStats = synced.kbStats;
        const stats = synced.stats;
        added += stats.added;
        updated += stats.updated;
        if (stats.added + stats.updated + stats.skipped < batchSize || stats.fetched >= scan.total) break;
      }
      setResult(`${stop.current ? '已停止导入' : '导入完成'}，新增 ${added} 条，更新 ${updated} 条`);
      setAdvanced(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setSaveError(saved ? `设置已保存，导入中断。已新增 ${added} 条，更新 ${updated} 条。${message}` : message);
    } finally {
      setSaving(false);
      setImporting(false);
      if (saved) onSaved?.(saved, kbStats);
    }
  };

  const scanning = selected && !hasDraft && !scan && !scanError;
  const days = Math.max(0, Number(settings.lookbackDays ?? 90));
  const scope = days > 0 ? `最近 ${days} 天` : '全部时间';
  const sources = Object.entries(scan?.bySource ?? {}).map(([id, count]) =>
    `${sourceNames.find((s) => s.id === id)?.label ?? '自定义目录'} ${count} 条`
  );
  const canImport = Boolean(scan?.pending && selected && !hasDraft);
  const complete = Boolean(result || (scan && scan.total > 0 && !scan.pending && !advanced));
  const frequency = intervalMinutes === 60 ? '每小时'
    : intervalMinutes === 1440 ? '每天'
    : intervalMinutes % 60 === 0 ? `每 ${intervalMinutes / 60} 小时` : `每 ${intervalMinutes} 分钟`;

  return (
    <>
      <div className="cz-wizard-body">
        <section className="cz-session-preview" role="status" aria-live="polite">
          <div className="cz-session-preview-head">
            <span>{scope}</span>
            <button
              type="button"
              className="cz-wizard-close-btn"
              disabled={saving || scanning || !selected || hasDraft}
              onClick={() => setRevision((n) => n + 1)}
            >
              <RefreshCw size={14} aria-hidden="true" /> 重新检测
            </button>
          </div>
          {result ? (
            <h3 className="cz-wizard-step-heading">{result}</h3>
          ) : !selected || hasDraft ? (
            <p className="cz-wizard-step-desc">
              {hasDraft ? '按回车添加后会自动检测。' : '请在高级选项中选择来源或添加会话目录。'}
            </p>
          ) : scanError ? (
            <p className="cz-wizard-step-desc">检测失败，{scanError}</p>
          ) : !scan ? (
            <h3 className="cz-wizard-step-heading">正在查找本机的 AI 会话…</h3>
          ) : scan.total === 0 ? (
            <>
              <h3 className="cz-wizard-step-heading">暂未发现会话</h3>
              <p className="cz-wizard-step-desc">可以在高级选项中更改时间范围，或添加会话目录。</p>
            </>
          ) : (
            <>
              <h3 className="cz-wizard-step-heading">
                发现{scan.limited ? '至少' : ''} <strong className="cz-mono-num">{scan.total.toLocaleString()}</strong> 条会话记录
              </h3>
              {sources.length > 0 && <p className="cz-wizard-step-desc">{sources.join('　·　')}</p>}
              <p className="cz-wizard-step-desc">
                {!scan.pending ? '已是最新，无需重复导入。'
                  : scan.pending < scan.total ? `其中 ${scan.pending} 条是新增或有变化的记录。`
                  : '导入后可在知识库中搜索。已同步的记录会自动跳过。'}
              </p>
            </>
          )}
        </section>
        {saveError && <div role="alert" className="cz-card-error">{saveError}</div>}
        <div className="cz-wiz-footnote">
          <ShieldCheck size={15} aria-hidden="true" />
          <span>仅在本机读取，不上传。{settings.redactSecrets === false ? '已关闭导入脱敏。' : '自动隐藏密钥。'}</span>
        </div>
        {!advanced && !complete && canImport && (
          <span className="cz-session-frequency">
            {enabled && intervalMinutes > 0
              ? `导入后${frequency}自动同步。`
              : '仅本次导入。'}
          </span>
        )}
        {!result && (
          <div className="cz-wiz-advanced">
            <button
              type="button" className="cz-wiz-advanced-toggle" aria-expanded={advanced}
              disabled={saving} onClick={() => setAdvanced(!advanced)}
            >
              高级选项 <ChevronDown size={15} className={advanced ? 'is-open' : undefined} aria-hidden="true" />
            </button>
            {advanced && <fieldset disabled={saving} className="cz-wiz-advanced-body cz-session-fields">{children}</fieldset>}
          </div>
        )}
      </div>
      <div className="cz-wizard-foot cz-session-foot">
        {advanced && !saving && (
          <button type="button" className="cz-btn" disabled={!selected || hasDraft} onClick={() => void submit(false)}>
            仅保存
          </button>
        )}
        {importing && scan && scan.pending > scan.batchSize && (
          <button type="button" className="cz-btn" onClick={() => { stop.current = true; setProgress('正在停止…'); }}>
            停止
          </button>
        )}
        {!advanced && (!saving || exporting) && Boolean(scan?.total) && (
          <button type="button" className="cz-btn cz-btn-ghost" disabled={saving} onClick={() => void download()}
            title="将检测到的会话摘要保存为 Markdown 文件">
            <Download size={15} aria-hidden="true" /> {exporting ? '正在导出…' : '导出摘要'}
          </button>
        )}
        {complete ? (
          <button type="button" className="cz-btn is-primary" disabled={saving} onClick={onClose}>完成</button>
        ) : (
          <button type="button" className="cz-btn is-primary" disabled={saving || !canImport} onClick={() => void submit(true)}>
            <Import size={16} aria-hidden="true" />
            {saving && !exporting ? progress : '一键导入'}
          </button>
        )}
      </div>
    </>
  );
}
