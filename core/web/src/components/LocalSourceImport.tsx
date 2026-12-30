import { ChevronDown, Download, Import, RefreshCw, ShieldCheck } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { fetchDocumentFolders, type DocumentFolder, exportAgentSessions, saveConnectorConfig, syncConnector, testConnector } from '../hooks/useV2Api.js';
import type { ConnectorSummary, KbStats } from '../types/v2.js';

export const LOCAL_SOURCES: Record<string, { title: string; entry: string; unit: string; hint: string }> = {
  'agent-logs': { title: '同步本地 AI 会话', entry: 'auto-all', unit: '条会话记录', hint: '可以在高级选项中更改时间范围，或添加会话目录。' },
  'local-docs': { title: '同步文档与笔记', entry: 'folder', unit: '份文档', hint: '可直接选择文件，或在高级选项中添加笔记目录。' },
  'creator-accounts': { title: '同步自媒体报表', entry: 'xiaohongshu', unit: '份报表', hint: '从创作者后台导出作品数据表，再选择文件导入。' },
  'chat-stream': { title: '同步聊天记录', entry: 'watch-folder', unit: '个聊天文件', hint: '可直接粘贴对话，或选择已导出的聊天记录文件。' },
  'calendar-bills': { title: '同步日历与账单', entry: 'wechat-bill', unit: '个日历文件', hint: '选择已解压的账单或日历文件，也可以在高级选项中添加日历订阅。' }
};

interface LocalSourceImportProps {
  connectorId: string;
  entryId?: string | null;
  secrets?: Record<string, string>;
  setDirectories: (dirs: string[]) => void;
  onUpload?: () => void;
  onImportBills?: (scanId: string, count: number) => Promise<void>;
  onPaste?: () => void;
  settings: Record<string, unknown>;
  enabled: boolean;
  intervalMinutes: number;
  saving: boolean;
  setSaving: (busy: boolean) => void;
  onClose: () => void;
  onSaved?: (connector?: ConnectorSummary, kbStats?: KbStats) => void;
  children: React.ReactNode;
  sourceNames: ReadonlyArray<{ id: string; label: string; pathHint: string }>;
  onToggleSource: (id: string) => void;
  initialAdvanced: boolean;
  hasDraft: boolean;
}

interface Scan {
  total: number;
  billCount: number;
  billScanId?: string;
  pending: number;
  limited: boolean;
  batchSize: number;
  bySource: Record<string, number>;
}

async function scanLocal(connectorId: string, settings: Record<string, unknown>): Promise<Scan> {
  // A local preview must never contact a calendar provider or execute a CLI.
  const preview = connectorId === 'calendar-bills' ? { ...settings, icsUrls: '', caldavUrl: '' }
    : connectorId === 'creator-accounts' ? { ...settings, useOpenCli: false } : settings;
  const { details, summary, ok } = await testConnector(connectorId, { settings: preview });
  const total = details?.totalMatched;
  if (typeof total !== 'number' || (!ok && total !== 0)) {
    throw new Error(summary || '无法读取本机文件，请重新检测。');
  }
  return {
    total,
    billCount: Number(details?.billCount ?? 0),
    billScanId: typeof details?.billScanId === 'string' ? details.billScanId : undefined,
    pending: Number(details?.pendingCount ?? total),
    limited: details?.scanLimitReached === true,
    batchSize: Number(details?.batchSize ?? details?.maxSessionsPerSync ?? (connectorId === 'agent-logs' ? settings.maxSessionsPerSync ?? 80 : Math.max(total, 1))),
    bySource: (details?.bySource ?? details?.directories ?? {}) as Record<string, number>
  };
}

export function LocalSourceImport({
  settings, enabled, intervalMinutes, saving, setSaving, onClose, onSaved, children,
  sourceNames, onToggleSource, initialAdvanced, hasDraft, connectorId, entryId, secrets, setDirectories, onUpload, onPaste, onImportBills
}: LocalSourceImportProps) {
  const [advanced, setAdvanced] = useState(initialAdvanced);
  const [revision, setRevision] = useState(0);
  const [scan, setScan] = useState<Scan | null>(null);
  const [scanError, setScanError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState('');
  const stop = useRef(false);
  const agent = connectorId === 'agent-logs';
  const docs = connectorId === 'local-docs';
  const info = LOCAL_SOURCES[connectorId];
  const dirs = Array.isArray(settings.directories) ? settings.directories as string[] : [];
  const [folders, setFolders] = useState<DocumentFolder[]>([]);
  const [finding, setFinding] = useState(docs);
  const [discoveryError, setDiscoveryError] = useState(false);
  const autoPick = useRef(dirs.length === 0);
  const updateDirs = useRef(setDirectories);
  updateDirs.current = setDirectories;
  const sourceIds = new Set(Array.isArray(settings.sources)
    ? settings.sources.map((id) => String(id).trim().toLowerCase()).filter(Boolean) : []);
  const initialSources = useRef(sourceIds);
  const sourcesChanged = agent && (sourceIds.size !== initialSources.current.size ||
    [...sourceIds].some((id) => !initialSources.current.has(id)));
  const selected = docs ? dirs.length > 0 : !agent || dirs.length > 0 || sourceIds.size > 0;
  const online = Boolean(settings.useOpenCli || String(settings.icsUrls ?? '').trim() || settings.caldavUrl);

  useEffect(() => {
    if (!docs) return;
    let cancelled = false;
    setFinding(true);
    setDiscoveryError(false);
    void fetchDocumentFolders().then(({ folders: found }) => {
      if (cancelled) return;
      const matches = found.filter((f) => {
        if (entryId === 'obsidian') return f.kind === 'obsidian';
        if (entryId === 'flomo') return /flomo|浮墨/i.test(f.name);
        if (entryId === 'weread') return /weread|微信读书/i.test(f.name);
        return true;
      });
      setFolders(matches);
      if (autoPick.current) {
        const apps = matches.filter((f) => !['documents', 'desktop'].includes(f.kind));
        const documents = matches.filter((f) => f.kind === 'documents');
        const defaults = apps.length ? apps : documents.length ? documents : matches;
        if (defaults.length) updateDirs.current(defaults.map((f) => f.path));
      }
    }).catch(() => { if (!cancelled) setDiscoveryError(true); })
      .finally(() => { if (!cancelled) setFinding(false); });
    return () => { cancelled = true; };
  }, [docs, entryId, revision]);

  // Ignore incidental parent renders, including live connector status updates.
  const scanKey = JSON.stringify(settings);

  useEffect(() => {
    setScan(null);
    setScanError('');
    setSaveError('');
    setResult('');
    if (!selected || hasDraft || finding) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void scanLocal(connectorId, JSON.parse(scanKey)).then(
        (res) => { if (!cancelled) setScan(res); },
        (err) => { if (!cancelled) setScanError(err instanceof Error ? err.message : String(err)); }
      );
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [connectorId, scanKey, revision, selected, hasDraft, finding]);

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
      const config = await saveConnectorConfig(connectorId, { settings, secrets, enabled, intervalMinutes });
      saved = config.connector;
      if (!importNow || !scan) {
        onClose();
        return;
      }
      // Each incremental sync advances the server cursor. Bound the run to the
      // preview so a live, constantly changing session cannot keep it running.
      const batchSize = Math.max(1, scan.batchSize);
      const batches = Math.max(1, Math.ceil(scan.pending / batchSize));
      for (let i = 0; i < batches && !stop.current; i++) {
        if (batches > 1) setProgress(`正在导入第 ${i + 1} / ${batches} 批…`);
        const synced = await syncConnector(connectorId, 'incremental');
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

  const scanning = finding || (selected && !hasDraft && !scan && !scanError);
  const days = Math.max(0, Number(settings.lookbackDays ?? 90));
  const folderName = (folder: DocumentFolder) => {
    const name = folder.kind === 'documents' ? '文档' : folder.kind === 'desktop' ? '桌面'
      : folder.kind === 'obsidian' ? `Obsidian · ${folder.name}` : folder.name;
    if (folder.path.includes('com~apple~CloudDocs')) return `iCloud · ${name}`;
    if (folder.path.includes('OneDrive')) return `OneDrive · ${name}`;
    return name;
  };
  const scope = agent ? (days > 0 ? `最近 ${days} 天` : '全部时间')
    : docs ? '本机文件夹' : settings.discoverExports ? '下载、文档和桌面' : '已设置的文件夹';
  const sources = Object.entries(scan?.bySource ?? {}).filter(([, count]) => count > 0).map(([id, count]) => {
    const label = agent ? sourceNames.find((s) => s.id === id)?.label ?? '自定义目录'
      : docs ? id.split(/[/\\]/).pop() : id;
    return `${label} ${count.toLocaleString()}${agent ? ' 条' : docs ? ' 份' : ' 个'}`;
  });
  const hasBills = Boolean(scan?.billScanId && scan.billCount && onImportBills);
  const importBills = async () => {
    if (!scan?.billScanId || !onImportBills) return;
    setSaving(true);
    setSaveError('');
    try {
      await onImportBills(scan.billScanId, scan.billCount);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };
  const canImport = Boolean(!result && scan && (scan.pending || online) && selected && !hasDraft && !finding);
  const complete = Boolean(result || (scan && scan.total > 0 && !scan.pending && !online && !advanced));
  const frequency = intervalMinutes === 60 ? '每小时'
    : intervalMinutes === 1440 ? '每天'
    : intervalMinutes % 60 === 0 ? `每 ${intervalMinutes / 60} 小时` : `每 ${intervalMinutes} 分钟`;

  return (
    <>
      <div className="cz-wizard-body">
        {agent && !result && (
          <div className="cz-wiz-field" role="group" aria-label="选择要同步的应用">
            <div className="cz-wiz-label-row">
              <span className="cz-wiz-label">同步应用</span>
              <span className="cz-wiz-help">已选 {sourceIds.size} 个应用</span>
            </div>
            <div className="cz-session-apps">
              {sourceNames.map(({ id, label, pathHint }) => (
                <label key={id} title={pathHint} className={`cz-subentry-chip${sourceIds.has(id) ? ' is-active' : ''}`}>
                  <input type="checkbox" checked={sourceIds.has(id)} disabled={saving}
                    onChange={() => onToggleSource(id)} />
                  {label}
                </label>
              ))}
            </div>
            {dirs.length > 0 && <p className="cz-wiz-help">
              另有 {dirs.length} 个手动添加的目录，取消勾选应用后仍会扫描。可在「高级选项」中移除。
            </p>}
          </div>
        )}
        <section className="cz-session-preview" role="status" aria-live="polite">
          <div className="cz-session-preview-head">
            <span>{scope}</span>
            <button
              type="button"
              className="cz-wizard-close-btn"
              disabled={saving || scanning || (!docs && !selected) || hasDraft}
              onClick={() => setRevision((n) => n + 1)}
            >
              <RefreshCw size={14} aria-hidden="true" /> 重新检测
            </button>
          </div>
          {result ? (
            <h3 className="cz-wizard-step-heading">{result}</h3>
          ) : finding ? (
            <h3 className="cz-wizard-step-heading">正在查找本机文件夹…</h3>
          ) : docs && !selected && !hasDraft ? (
            <p className="cz-wizard-step-desc">
              {discoveryError ? '无法自动查找文件夹，可直接选择文件。' : folders.length ? '请选择要同步的文件夹。' : info.hint}
            </p>
          ) : !selected || hasDraft ? (
            <p className="cz-wizard-step-desc">
              {hasDraft ? '按回车添加后会自动检测。' : '请勾选应用，或在「高级选项」中添加会话目录。'}
            </p>
          ) : scanError ? (
            <p className="cz-wizard-step-desc">检测失败，{scanError}</p>
          ) : !scan ? (
            <h3 className="cz-wizard-step-heading">{agent ? '正在查找本机的 AI 会话…' : '正在检测本机文件…'}</h3>
          ) : !scan.total && hasBills ? (
            <h3 className="cz-wizard-step-heading">发现 {scan.billCount} 份账单</h3>
          ) : scan.total === 0 ? (
            <>
              <h3 className="cz-wizard-step-heading">{agent ? '暂未发现会话' : '暂未发现可导入的文件'}</h3>
              <p className="cz-wizard-step-desc">{online ? "可以直接同步已设置的在线来源。" : info.hint}</p>
            </>
          ) : (
            <>
              <h3 className="cz-wizard-step-heading">
                发现{scan.limited ? '至少' : ''} <strong className="cz-mono-num">{scan.total.toLocaleString()}</strong> {info.unit}
              </h3>
              {sources.length > 0 && <p className="cz-wizard-step-desc">{agent && '本次检测到 '}{sources.join('　·　')}</p>}
              {agent && scan.limited && <p className="cz-wiz-help">已达到扫描上限，部分已选应用的记录可能未统计。</p>}
              <p className="cz-wizard-step-desc">
                {!scan.pending ? (online ? '本机文件已是最新，可继续同步在线来源。' : '已是最新，无需重复导入。')
                  : scan.pending < scan.total ? `其中 ${scan.pending} 条是新增或有变化的记录。`
                  : '导入后可在知识库中搜索。已同步的记录会自动跳过。'}
              </p>
            </>
          )}
          {hasBills && <p className="cz-wizard-step-desc">
            {scan?.total ? `另有 ${scan.billCount} 份账单。` : ''}账单单独加密保存，需解锁密钥库。
          </p>}
        </section>
        {docs && !result && !finding && folders.length > 0 && (
          <div className="cz-connector-subentries" role="group" aria-label="选择要同步的文件夹">
            {folders.map((folder) => {
              const matchesFolder = (dir: string) => {
                const normalized = dir.replace(/\\/g, '/').replace(/\/$/, '');
                return normalized === folder.path.replace(/\\/g, '/') || normalized === folder.displayPath;
              };
              const checked = dirs.some(matchesFolder);
              return <button key={folder.path} type="button" title={folder.path} aria-pressed={checked}
                disabled={saving} className={`cz-subentry-chip${checked ? ' is-active' : ''}`}
                onClick={() => {
                  autoPick.current = false;
                  setDirectories(checked ? dirs.filter((d) => !matchesFolder(d)) : [...dirs, folder.path]);
                }}>
                {checked ? '✓ ' : ''}{folderName(folder)}
              </button>;
            })}
          </div>
        )}
        {saveError && <div role="alert" className="cz-card-error">{saveError}</div>}
        <div className="cz-wiz-footnote">
          <ShieldCheck size={15} aria-hidden="true" />
          <span>{online ? '同步时也会读取已设置的在线来源。' : '仅读取本机文件，不修改原件。'}
            {agent && (settings.redactSecrets === false ? '已关闭导入脱敏。' : '自动隐藏密钥。')}</span>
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
              disabled={saving || finding} onClick={() => { autoPick.current = false; setAdvanced(!advanced); }}
            >
              高级选项 <ChevronDown size={15} className={advanced ? 'is-open' : undefined} aria-hidden="true" />
            </button>
            {advanced && <fieldset disabled={saving} className="cz-wiz-advanced-body cz-session-fields">{children}</fieldset>}
          </div>
        )}
      </div>
      <div className="cz-wizard-foot cz-session-foot">
        {(advanced || sourcesChanged) && !saving && !result && (
          <button type="button" className="cz-btn" disabled={!selected || hasDraft} onClick={() => void submit(false)}>
            仅保存
          </button>
        )}
        {importing && scan && scan.pending > scan.batchSize && (
          <button type="button" className="cz-btn" onClick={() => { stop.current = true; setProgress('正在停止…'); }}>
            停止
          </button>
        )}
        {!advanced && !saving && !result && onUpload && (
          <button type="button" className="cz-btn" onClick={onUpload}>选择文件</button>
        )}
        {!advanced && !saving && !result && onPaste && (
          <button type="button" className="cz-btn" onClick={onPaste}>粘贴聊天</button>
        )}
        {agent && !advanced && (!saving || exporting) && Boolean(scan?.total) && (
          <button type="button" className="cz-btn cz-btn-ghost" disabled={saving} onClick={() => void download()}
            title="将检测到的会话摘要保存为 Markdown 文件">
            <Download size={15} aria-hidden="true" /> {exporting ? '正在导出…' : '导出摘要'}
          </button>
        )}
        {hasBills && (
          <button type="button" className={canImport ? 'cz-btn' : 'cz-btn is-primary'} disabled={saving}
            onClick={() => void importBills()}>加密导入账单</button>
        )}
        {hasBills && !canImport ? null : complete ? (
          <button type="button" className="cz-btn is-primary" disabled={saving} onClick={onClose}>完成</button>
        ) : (
          <button type="button" className="cz-btn is-primary" disabled={saving || !canImport} onClick={() => void submit(true)}>
            <Import size={16} aria-hidden="true" />
            {saving && progress && !exporting ? progress : online ? '一键同步' : hasBills ? '导入日历' : '一键导入'}
          </button>
        )}
      </div>
    </>
  );
}
