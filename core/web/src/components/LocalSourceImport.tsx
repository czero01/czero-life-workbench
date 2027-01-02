import { CalendarDays, ChevronDown, Download, ExternalLink, FileSpreadsheet, FolderOpen, FolderPlus, Import, LockKeyhole, RefreshCw, ShieldCheck, Upload } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  checkLocalPath,
  exportAgentSessions,
  fetchDocumentFolders,
  saveConnectorConfig,
  syncConnector,
  testConnector,
  type DocumentFolder
} from '../hooks/useV2Api.js';
import type { ConnectorSummary, KbStats } from '../types/v2.js';
import { isTauriDesktop, pickDesktopFolder } from '../utils/desktopBridge.js';
import {
  CALENDAR_FEATURES_TEMPORARILY_DELISTED,
  TEMPORARILY_DELISTED_CALENDAR_ENTRY_IDS
} from './connectorVisibility.js';

export const LOCAL_SOURCES: Record<string, { title: string; entry: string; unit: string; hint: string }> = {
  'agent-logs': { title: '同步本地 AI 会话', entry: 'auto-all', unit: '条会话记录', hint: '可以在高级选项中更改时间范围，或添加会话目录。' },
  'local-docs': { title: '同步文档与笔记', entry: 'folder', unit: '份文档', hint: '勾选要同步的文件夹，或在下方直接添加路径。' },
  'calendar-bills': CALENDAR_FEATURES_TEMPORARILY_DELISTED
    ? { title: '同步个人账单', entry: 'wechat-bill', unit: '份账单', hint: '选择已解压的微信支付或支付宝账单文件，使用密钥库主密码本机加密保存。' }
    : { title: '同步日历与账单', entry: 'wechat-bill', unit: '个日历文件', hint: '选择已解压的账单或日历文件，也可以在高级选项中添加日历订阅。' }
};

interface LocalSourceImportProps {
  connectorId: string;
  entryId?: string | null;
  secrets?: Record<string, string>;
  savedDirectories?: string[];
  setDirectories: (dirs: string[]) => void;
  onUpload?: () => void;
  onImportBills?: (scanId: string, count: number) => Promise<void>;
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

interface DetectedBillFile {
  name: string;
  location: string;
  provider: 'wechat-pay' | 'alipay' | 'generic';
}

interface DetectedCalendarFile {
  name: string;
  location: string;
}

interface Scan {
  total: number;
  billCount: number;
  billScanId?: string;
  detectedBills: DetectedBillFile[];
  detectedCalendars: DetectedCalendarFile[];
  pending: number;
  limited: boolean;
  limitedSources: string[];
  batchSize: number;
  bySource: Record<string, number>;
}

type CalendarBillPlatformId = 'wechat-bill' | 'alipay-bill' | 'ics-calendar' | 'caldav';

interface CalendarBillPlatformGuide {
  id: CalendarBillPlatformId;
  category: 'bill' | 'calendar';
  categoryLabel: string;
  name: string;
  formats: string;
  title: string;
  subtitle: string;
  steps: string[];
  uploadLabel?: string;
  advancedLabel?: string;
  externalLink?: { label: string; url: string };
  tip?: string;
}

const CALENDAR_BILL_PLATFORMS: readonly CalendarBillPlatformGuide[] = [
  {
    id: 'wechat-bill',
    category: 'bill',
    categoryLabel: '账单',
    name: '微信支付账单',
    formats: '.xlsx / .csv · 加密保存',
    title: '导入微信支付账单',
    subtitle: '支持新版 .xlsx 与 .csv，使用与「密钥库」相同的主密码本机加密保存，不落盘明文。',
    steps: [
      '打开手机微信 →「我」→「服务」→「钱包」→ 右上角「账单」',
      '点右上角「常见问题」→「下载账单」→「用于个人对账」',
      '用微信发来的 6 位解压密码解压邮箱压缩包，得到 .xlsx（或 .csv）文件'
    ],
    uploadLabel: '选择微信账单文件',
    tip: '已解压到下载、桌面或微信文件夹的账单，也会自动出现在下方检测结果中。'
  },
  {
    id: 'alipay-bill',
    category: 'bill',
    categoryLabel: '账单',
    name: '支付宝账单',
    formats: '.csv / .xlsx · 加密保存',
    title: '导入支付宝账单',
    subtitle: '自动兼容 GBK 编码与表头说明，同样使用密钥库主密码本机 AES-256-GCM 加密保存。',
    steps: [
      '打开手机支付宝 →「我的」→「账单」',
      '点右上角「开具交易流水证明」→「用于个人对账」',
      '下载并解压得到 .csv（或 .xlsx）文件后直接选择上传'
    ],
    uploadLabel: '选择支付宝账单文件',
    tip: '导入后可在左侧「密钥库 → 加密账单」查看统计，并随时开关 AI 读取授权。'
  },
  {
    id: 'ics-calendar',
    category: 'calendar',
    categoryLabel: '日历',
    name: 'ICS 日历',
    formats: 'Apple / 飞书 / Google',
    title: '导入或订阅 ICS 日历',
    subtitle: '支持本地导出的 .ics / .ical 文件，也支持只读 https://...ics 订阅链接定时同步。',
    steps: [
      '在 Apple 日历、飞书日历、钉钉或 Google 日历中导出 .ics 文件，或复制只读订阅链接',
      '本地 .ics 文件可直接点下方按钮上传；在线订阅链接点「填写订阅链接」保存即可自动更新'
    ],
    uploadLabel: '选择 .ics 日历文件',
    advancedLabel: '填写 ICS 订阅链接'
  },
  {
    id: 'caldav',
    category: 'calendar',
    categoryLabel: '日历',
    name: 'CalDAV 日历',
    formats: 'iCloud 等专用密码',
    title: '连接 CalDAV 只读日历',
    subtitle: '适用于 iCloud、Fastmail、Nextcloud 等支持 CalDAV 协议的日历服务。',
    steps: [
      '以 iCloud 为例，登录 Apple 账号管理页面',
      '进入「登录与安全」→「App 专用密码」生成一个专用密码（非登录密码）',
      '点击下方按钮展开配置，填写 CalDAV 服务器地址、用户名与专用密码'
    ],
    advancedLabel: '填写 CalDAV 配置',
    externalLink: { label: '打开 Apple 账号页面', url: 'https://account.apple.com' }
  }
];

const VISIBLE_CALENDAR_BILL_PLATFORMS: readonly CalendarBillPlatformGuide[] =
  CALENDAR_FEATURES_TEMPORARILY_DELISTED
    ? CALENDAR_BILL_PLATFORMS.filter((p) => !TEMPORARILY_DELISTED_CALENDAR_ENTRY_IDS.has(p.id))
    : CALENDAR_BILL_PLATFORMS;

function billProviderLabel(provider: DetectedBillFile['provider']): string {
  if (provider === 'wechat-pay') return '微信支付';
  if (provider === 'alipay') return '支付宝';
  return '账单文件';
}

interface FolderListItem {
  path: string;
  displayPath: string;
  name: string;
  kind: string;
  estimatedFiles?: number;
  saved: boolean;
}

function normalizeFolderPath(raw: string): string {
  const unified = raw.trim().replace(/\\/g, '/');
  return unified.length > 1 ? unified.replace(/\/+$/, '') : unified;
}

function formatCompactPath(raw: string): string {
  const normalized = normalizeFolderPath(raw);
  if (normalized.startsWith('~/')) return normalized;
  const homeMatch = /^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\/Users\/[^/]+)(\/.*)$/.exec(normalized);
  return homeMatch ? `~${homeMatch[1]}` : normalized;
}

function folderBaseName(raw: string): string {
  const normalized = normalizeFolderPath(raw);
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] || normalized;
}

function matchesFolderPath(a: string, b: string, displayB?: string): boolean {
  const na = normalizeFolderPath(a);
  const nb = normalizeFolderPath(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (displayB && na === normalizeFolderPath(displayB)) return true;
  if (formatCompactPath(na) === formatCompactPath(nb)) return true;
  return false;
}

function formatFolderTitle(folder: Pick<DocumentFolder, 'name' | 'kind' | 'path'>): string {
  const base =
    folder.kind === 'documents'
      ? '文档'
      : folder.kind === 'desktop'
        ? '桌面'
        : folder.kind === 'obsidian'
          ? `Obsidian · ${folder.name}`
          : folder.name;
  if (folder.path.includes('com~apple~CloudDocs')) return `iCloud · ${base}`;
  if (folder.path.includes('OneDrive')) return `OneDrive · ${base}`;
  return base;
}

async function scanLocal(connectorId: string, settings: Record<string, unknown>): Promise<Scan> {
  // A local preview must never contact a calendar provider or execute a CLI.
  const preview = connectorId === 'calendar-bills' ? { ...settings, icsUrls: '', caldavUrl: '' } : settings;
  const { details, summary, ok } = await testConnector(connectorId, { settings: preview });
  const total = details?.totalMatched;
  if (typeof total !== 'number' || (!ok && total !== 0)) {
    throw new Error(summary || '无法读取本机文件，请重新检测。');
  }
  const hideCalendarResults =
    connectorId === 'calendar-bills' && CALENDAR_FEATURES_TEMPORARILY_DELISTED;
  return {
    total: hideCalendarResults ? 0 : total,
    billCount: Number(details?.billCount ?? 0),
    billScanId: typeof details?.billScanId === 'string' ? details.billScanId : undefined,
    detectedBills: Array.isArray(details?.detectedBills)
      ? (details.detectedBills as DetectedBillFile[])
      : [],
    detectedCalendars: hideCalendarResults
      ? []
      : Array.isArray(details?.detectedCalendars)
        ? (details.detectedCalendars as DetectedCalendarFile[])
        : [],
    pending: hideCalendarResults ? 0 : Number(details?.pendingCount ?? total),
    limited: details?.scanLimitReached === true,
    limitedSources: Array.isArray(details?.limitedSources) ? details.limitedSources.map(String) : [],
    batchSize: Number(details?.batchSize ?? details?.maxSessionsPerSync ?? (connectorId === 'agent-logs' ? settings.maxSessionsPerSync ?? 80 : Math.max(total, 1))),
    bySource: (details?.bySource ?? details?.directories ?? {}) as Record<string, number>
  };
}

export function LocalSourceImport({
  settings, enabled, intervalMinutes, saving, setSaving, onClose, onSaved, children,
  sourceNames, onToggleSource, initialAdvanced, hasDraft, connectorId, entryId, secrets,
  savedDirectories = [], setDirectories, onUpload, onImportBills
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
  const calBills = connectorId === 'calendar-bills';
  const billsOnly = calBills && CALENDAR_FEATURES_TEMPORARILY_DELISTED;
  const initialPlatform: CalendarBillPlatformId =
    entryId === 'alipay-bill' ||
    (!CALENDAR_FEATURES_TEMPORARILY_DELISTED && (entryId === 'ics-calendar' || entryId === 'caldav'))
      ? entryId
      : 'wechat-bill';
  const [activePlatformId, setActivePlatformId] = useState<CalendarBillPlatformId>(initialPlatform);
  const platformTouchedRef = useRef(Boolean(entryId));
  const info = LOCAL_SOURCES[connectorId];
  const dirs = useMemo(
    () => (Array.isArray(settings.directories) ? (settings.directories as string[]).map(String).filter(Boolean) : []),
    [settings.directories]
  );

  const savedDirsKey = savedDirectories.join('\0');
  const [savedDirList, setSavedDirList] = useState<string[]>(savedDirectories);
  useEffect(() => {
    setSavedDirList(savedDirectories);
  }, [savedDirsKey]);

  const [folders, setFolders] = useState<DocumentFolder[]>([]);
  const [addedFolders, setAddedFolders] = useState<DocumentFolder[]>([]);
  const [customFolderDraft, setCustomFolderDraft] = useState('');
  const [addingFolder, setAddingFolder] = useState(false);
  const [customFolderError, setCustomFolderError] = useState('');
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
  const dirsChanged = useMemo(() => {
    if (!docs) return false;
    const uniqueDirs = dirs.filter((d, idx) => dirs.findIndex((other) => matchesFolderPath(other, d)) === idx);
    const uniqueSaved = savedDirList.filter((d, idx) => savedDirList.findIndex((other) => matchesFolderPath(other, d)) === idx);
    if (uniqueDirs.length !== uniqueSaved.length) return true;
    return uniqueDirs.some((d) => !uniqueSaved.some((s) => matchesFolderPath(d, s)));
  }, [docs, dirs, savedDirList]);

  const selected = docs ? dirs.length > 0 : !agent || dirs.length > 0 || sourceIds.size > 0;
  const online = !billsOnly && Boolean(String(settings.icsUrls ?? '').trim() || settings.caldavUrl);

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

  // Build unified multi-folder view (linked saved folders first, then discoverable & newly added folders)
  const { linkedFolders, availableFolders } = useMemo(() => {
    if (!docs) return { linkedFolders: [] as FolderListItem[], availableFolders: [] as FolderListItem[] };

    const findDiscovered = (target: string) =>
      folders.find((f) => matchesFolderPath(target, f.path, f.displayPath)) ??
      addedFolders.find((f) => matchesFolderPath(target, f.path, f.displayPath));

    const linked: FolderListItem[] = [];
    for (const savedPath of savedDirList) {
      if (linked.some((item) => matchesFolderPath(savedPath, item.path, item.displayPath))) continue;
      const matched = findDiscovered(savedPath);
      linked.push({
        path: matched?.path ?? savedPath,
        displayPath: matched?.displayPath ?? formatCompactPath(savedPath),
        name: matched ? formatFolderTitle(matched) : folderBaseName(savedPath),
        kind: matched?.kind ?? 'custom',
        estimatedFiles: matched?.estimatedFiles,
        saved: true
      });
    }

    const available: FolderListItem[] = [];
    const seen = (p: string, display?: string) =>
      linked.some((item) => matchesFolderPath(p, item.path, item.displayPath) || (display ? matchesFolderPath(display, item.path, item.displayPath) : false)) ||
      available.some((item) => matchesFolderPath(p, item.path, item.displayPath) || (display ? matchesFolderPath(display, item.path, item.displayPath) : false));

    for (const folder of folders) {
      if (seen(folder.path, folder.displayPath)) continue;
      available.push({
        path: folder.path,
        displayPath: folder.displayPath ?? formatCompactPath(folder.path),
        name: formatFolderTitle(folder),
        kind: folder.kind,
        estimatedFiles: folder.estimatedFiles,
        saved: false
      });
    }

    for (const folder of addedFolders) {
      if (seen(folder.path, folder.displayPath)) continue;
      available.push({
        path: folder.path,
        displayPath: folder.displayPath ?? formatCompactPath(folder.path),
        name: formatFolderTitle(folder),
        kind: folder.kind,
        estimatedFiles: folder.estimatedFiles,
        saved: false
      });
    }

    // Also reflect any custom directories added through Advanced options
    for (const dir of dirs) {
      if (seen(dir)) continue;
      available.push({
        path: dir,
        displayPath: formatCompactPath(dir),
        name: folderBaseName(dir),
        kind: 'custom',
        saved: false
      });
    }

    return { linkedFolders: linked, availableFolders: available };
  }, [docs, savedDirList, folders, addedFolders, dirs]);

  const toggleDocFolder = (item: FolderListItem) => {
    autoPick.current = false;
    const isChecked = dirs.some((d) => matchesFolderPath(d, item.path, item.displayPath));
    if (isChecked) {
      setDirectories(dirs.filter((d) => !matchesFolderPath(d, item.path, item.displayPath)));
    } else {
      setDirectories([...dirs, item.path]);
    }
  };

  const handleAddCustomFolder = async (overridePath?: string) => {
    const trimmed = (overridePath ?? customFolderDraft).trim();
    if (!trimmed || addingFolder || saving) return;
    setAddingFolder(true);
    setCustomFolderError('');
    try {
      const check = await checkLocalPath(trimmed);
      if (!check.exists || !check.isDirectory) {
        setCustomFolderError('未找到该文件夹，请确认路径存在且为文件夹。');
        return;
      }
      const resolved = check.resolvedPath || trimmed;
      const displayPath = check.displayPath || formatCompactPath(resolved);
      autoPick.current = false;
      setAddedFolders((prev) =>
        prev.some((f) => matchesFolderPath(resolved, f.path, f.displayPath))
          ? prev
          : [...prev, { path: resolved, displayPath, name: folderBaseName(resolved), kind: 'custom' }]
      );
      if (!dirs.some((d) => matchesFolderPath(d, resolved, displayPath))) {
        setDirectories([...dirs, resolved]);
      }
      setCustomFolderDraft('');
    } catch (err) {
      setCustomFolderError(err instanceof Error ? err.message : '校验文件夹路径失败');
    } finally {
      setAddingFolder(false);
    }
  };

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
        (res) => {
          if (cancelled) return;
          setScan(res);
          if (calBills && !platformTouchedRef.current && res.detectedBills.length > 0) {
            const firstProvider = res.detectedBills[0]?.provider;
            if (firstProvider === 'alipay') setActivePlatformId('alipay-bill');
            else if (firstProvider === 'wechat-pay') setActivePlatformId('wechat-bill');
          }
        },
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
      if (docs) {
        setSavedDirList([...dirs]);
      }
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
  const scope = agent ? (days > 0 ? `最近 ${days} 天` : '全部时间')
    : docs ? (dirs.length > 0 ? `已选 ${dirs.length} 个文件夹` : '本机文件夹')
    : calBills ? (settings.discoverExports ? '本机自动检测（下载、文档、桌面与微信文件）' : '已设置的本地导入目录')
    : settings.discoverExports ? '下载、文档和桌面' : '已设置的文件夹';
  const activePlatform =
    VISIBLE_CALENDAR_BILL_PLATFORMS.find((p) => p.id === activePlatformId) ??
    VISIBLE_CALENDAR_BILL_PLATFORMS[0];
  const sources = Object.entries(scan?.bySource ?? {}).filter(([, count]) => count > 0).map(([id, count]) => {
    const label = docs ? id.split(/[/\\]/).pop() : id;
    return `${label} ${count.toLocaleString()}${docs ? ' 份' : ' 个'}`;
  });
  const agentBreakdown: Array<{ id: string; label: string; count: number; limited: boolean }> = [];
  if (agent && scan) {
    const seenIds = new Set<string>();
    for (const { id, label } of sourceNames) {
      if (!sourceIds.has(id)) continue;
      seenIds.add(id);
      agentBreakdown.push({
        id,
        label,
        count: scan.bySource[id] ?? 0,
        limited: scan.limitedSources.includes(id)
      });
    }
    for (const [id, count] of Object.entries(scan.bySource)) {
      if (seenIds.has(id) || count <= 0) continue;
      seenIds.add(id);
      const label = sourceNames.find((s) => s.id === id)?.label ?? '自定义目录';
      agentBreakdown.push({
        id,
        label,
        count,
        limited: scan.limitedSources.includes(id)
      });
    }
  }
  const limitedSourceLabels = agent && scan
    ? scan.limitedSources.map((id) => sourceNames.find((s) => s.id === id)?.label ?? '自定义目录')
    : [];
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
  const canSaveDirs = Boolean(docs && dirsChanged && selected && !hasDraft && !finding && !result);
  const complete = Boolean(result || (scan && scan.total > 0 && !scan.pending && !online && !advanced && !dirsChanged));
  const frequency = intervalMinutes === 60 ? '每小时'
    : intervalMinutes === 1440 ? '每天'
    : intervalMinutes % 60 === 0 ? `每 ${intervalMinutes / 60} 小时` : `每 ${intervalMinutes} 分钟`;

  const getScannedCountForFolder = (item: FolderListItem): number | undefined => {
    if (!scan?.bySource) return undefined;
    for (const [key, count] of Object.entries(scan.bySource)) {
      if (matchesFolderPath(key, item.path, item.displayPath)) return count;
    }
    return undefined;
  };

  const renderFolderRow = (item: FolderListItem) => {
    const checked = dirs.some((d) => matchesFolderPath(d, item.path, item.displayPath));
    const scannedCount = checked ? getScannedCountForFolder(item) : undefined;
    const countText =
      typeof scannedCount === 'number'
        ? `${scannedCount.toLocaleString()} 份`
        : item.estimatedFiles && item.estimatedFiles > 0
          ? `约 ${item.estimatedFiles.toLocaleString()} 份`
          : '';
    const hintParts = [item.displayPath, countText].filter(Boolean);
    const hintText = hintParts.join(' · ');

    const rowStateClass = item.saved
      ? checked
        ? 'is-linked is-checked'
        : 'is-removing'
      : checked
        ? 'is-pending is-checked'
        : 'is-available';

    return (
      <label
        key={item.path}
        className={`cz-folder-row ${rowStateClass}`}
        title={item.path}
      >
        <input
          type="checkbox"
          checked={checked}
          disabled={saving}
          onChange={() => toggleDocFolder(item)}
        />
        <span className="cz-folder-name">{item.name}</span>
        {item.saved ? (
          checked ? (
            <em className="cz-folder-badge is-linked">已关联</em>
          ) : (
            <em className="cz-folder-badge is-removing">将移除</em>
          )
        ) : checked ? (
          <em className="cz-folder-badge is-pending">待导入</em>
        ) : (
          <em className="cz-folder-badge is-available">可导入</em>
        )}
        {hintText && (
          <small className="cz-folder-hint" title={item.path}>
            {hintText}
          </small>
        )}
      </label>
    );
  };

  const totalFolderChoices = linkedFolders.length + availableFolders.length;
  const folderSummaryMeta = dirsChanged
    ? `已选 ${dirs.length} 个 · 有未保存修改`
    : linkedFolders.length > 0
      ? `已关联 ${linkedFolders.length} 个${availableFolders.length > 0 ? ` · ${availableFolders.length} 个可导入` : ''}`
      : totalFolderChoices > 0
        ? `已选 ${dirs.length} / ${totalFolderChoices} 个`
        : '暂未发现目录';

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
              {sourceNames.map(({ id, label, pathHint }) => {
                const active = sourceIds.has(id);
                return (
                  <label key={id} title={pathHint} className={`cz-subentry-chip${active ? ' is-active' : ''}`}>
                    <input type="checkbox" aria-label={label} checked={active} disabled={saving}
                      onChange={() => onToggleSource(id)} />
                    <span>{label}</span>
                  </label>
                );
              })}
            </div>
            {dirs.length > 0 && <p className="cz-wiz-help">
              另有 {dirs.length} 个手动添加的目录，取消勾选应用后仍会扫描。可在「高级选项」中移除。
            </p>}
          </div>
        )}
        {calBills && !result && (
          <section
            className="cz-calbills-panel"
            aria-label={billsOnly ? '支持的账单平台及导入指引' : '支持的日历与账单平台及导入指引'}
          >
            <div className="cz-calbills-head">
              <span className="cz-calbills-title">
                {billsOnly ? '支持的账单平台' : '支持的账单与日历'}
              </span>
              <small className="cz-calbills-subtitle">点击平台查看导出与导入步骤</small>
            </div>
            <div
              className="cz-calbills-tabs"
              role="tablist"
              aria-label={billsOnly ? '支持的账单平台' : '日历与账单支持平台'}
            >
              {VISIBLE_CALENDAR_BILL_PLATFORMS.map((platform) => {
                const isActive = platform.id === activePlatform.id;
                const Icon = platform.category === 'bill' ? FileSpreadsheet : CalendarDays;
                return (
                  <button
                    key={platform.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`cz-calbills-tab${isActive ? ' is-active' : ''}`}
                    onClick={() => {
                      platformTouchedRef.current = true;
                      setActivePlatformId(platform.id);
                    }}
                  >
                    <span className="cz-calbills-tab-top">
                      <Icon size={14} aria-hidden="true" />
                      <strong>{platform.name}</strong>
                      <em className={`cz-calbills-kind is-${platform.category}`}>{platform.categoryLabel}</em>
                    </span>
                    <small>{platform.formats}</small>
                  </button>
                );
              })}
            </div>
            <div className="cz-calbills-guide" role="tabpanel" aria-label={activePlatform.title}>
              <div className="cz-calbills-guide-head">
                <strong>{activePlatform.title}</strong>
                <p>{activePlatform.subtitle}</p>
              </div>
              <ol className="cz-calbills-steps">
                {activePlatform.steps.map((stepText, idx) => (
                  <li key={idx}>
                    <span className="cz-calbills-step-num cz-mono-num">{idx + 1}</span>
                    <span>{stepText}</span>
                  </li>
                ))}
              </ol>
              <div className="cz-calbills-guide-actions">
                {activePlatform.uploadLabel && onUpload && (
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact is-primary"
                    disabled={saving}
                    onClick={onUpload}
                  >
                    <Upload size={13} aria-hidden="true" />
                    {activePlatform.uploadLabel}
                  </button>
                )}
                {activePlatform.advancedLabel && (
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    disabled={saving}
                    onClick={() => setAdvanced(true)}
                  >
                    {activePlatform.advancedLabel}
                  </button>
                )}
                {activePlatform.externalLink && (
                  <a
                    href={activePlatform.externalLink.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cz-btn cz-btn-compact cz-btn-ghost"
                  >
                    {activePlatform.externalLink.label}
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                )}
              </div>
              {activePlatform.tip && <p className="cz-calbills-tip">{activePlatform.tip}</p>}
            </div>
          </section>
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
              {discoveryError ? '无法自动查找文件夹，可在下方手动添加路径或直接选择文件。' : totalFolderChoices ? '请至少勾选一个要同步的文件夹，或在下方添加新路径。' : info.hint}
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
            <>
              <h3 className="cz-wizard-step-heading">发现 <strong className="cz-mono-num">{scan.billCount}</strong> 份账单</h3>
              {scan.detectedBills.length > 0 && (
                <ul className="cz-detected-files" aria-label="本机检测到的账单文件">
                  {scan.detectedBills.map((file, idx) => (
                    <li key={`${file.name}-${idx}`} className="cz-detected-file-row">
                      <span className={`cz-detected-provider is-${file.provider}`}>
                        {billProviderLabel(file.provider)}
                      </span>
                      <span className="cz-detected-file-name" title={file.name}>{file.name}</span>
                      <small className="cz-detected-file-loc">来自 {file.location}</small>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : scan.total === 0 ? (
            <>
              <h3 className="cz-wizard-step-heading">
                {agent
                  ? '暂未发现会话'
                  : billsOnly
                    ? '本机暂未自动检测到微信或支付宝账单文件'
                    : calBills
                      ? '本机暂未自动检测到账单或日历文件'
                      : '暂未发现可导入的文件'}
              </h3>
              {agent && agentBreakdown.length > 0 && (
                <div className="cz-session-breakdown" role="list" aria-label="各应用检测到的会话数">
                  {agentBreakdown.map((item) => (
                    <div key={item.id} role="listitem" className="cz-session-breakdown-item is-zero">
                      <span className="cz-session-breakdown-name">{item.label}</span>
                      <span className="cz-session-breakdown-count cz-mono-num">0 条</span>
                    </div>
                  ))}
                </div>
              )}
              <p className="cz-wizard-step-desc">
                {online
                  ? '可以直接同步已设置的在线来源。'
                  : billsOnly
                    ? '按上方对应平台的步骤导出账单后，点击下方「选择账单文件」即可加密导入。'
                    : calBills
                      ? '按上方对应平台的步骤导出文件后，点击「选择账单文件」或「选择文件」即可导入。'
                      : info.hint}
              </p>
            </>
          ) : (
            <>
              <h3 className="cz-wizard-step-heading">
                发现{scan.limited ? '至少' : ''} <strong className="cz-mono-num">{scan.total.toLocaleString()}</strong> {info.unit}
              </h3>
              {calBills && (scan.detectedCalendars.length > 0 || scan.detectedBills.length > 0) && (
                <ul className="cz-detected-files" aria-label="本机检测到的日历与账单文件">
                  {scan.detectedCalendars.map((file, idx) => (
                    <li key={`cal-${file.name}-${idx}`} className="cz-detected-file-row">
                      <span className="cz-detected-provider is-calendar">ICS 日历</span>
                      <span className="cz-detected-file-name" title={file.name}>{file.name}</span>
                      <small className="cz-detected-file-loc">来自 {file.location}</small>
                    </li>
                  ))}
                  {scan.detectedBills.map((file, idx) => (
                    <li key={`bill-${file.name}-${idx}`} className="cz-detected-file-row">
                      <span className={`cz-detected-provider is-${file.provider}`}>
                        {billProviderLabel(file.provider)}
                      </span>
                      <span className="cz-detected-file-name" title={file.name}>{file.name}</span>
                      <small className="cz-detected-file-loc">来自 {file.location}</small>
                    </li>
                  ))}
                </ul>
              )}
              {agent && agentBreakdown.length > 0 && (
                <div className="cz-session-breakdown" role="list" aria-label="各应用检测到的会话数">
                  {agentBreakdown.map((item) => (
                    <div
                      key={item.id}
                      role="listitem"
                      className={`cz-session-breakdown-item${item.count === 0 ? ' is-zero' : ''}`}
                    >
                      <span className="cz-session-breakdown-name">{item.label}</span>
                      <span className="cz-session-breakdown-count cz-mono-num">
                        {item.count.toLocaleString()}{item.limited ? '+' : ''} 条
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {!docs && !agent && !(calBills && scan.detectedCalendars.length > 0) && sources.length > 0 && (
                <p className="cz-wizard-step-desc">{sources.join('　·　')}</p>
              )}
              {agent && scan.limited && (
                <p className="cz-wiz-help">
                  {limitedSourceLabels.length > 0
                    ? `${limitedSourceLabels.join('、')}已达到单应用扫描上限，其余已选应用仍已完整统计。`
                    : '已达到扫描上限，部分已选应用的记录可能未统计。'}
                </p>
              )}
              <p className="cz-wizard-step-desc">
                {!scan.pending
                  ? (online
                      ? '本机文件已是最新，可继续同步在线来源。'
                      : dirsChanged
                        ? '已修改同步文件夹，点击下方「保存更改」生效。'
                        : '已是最新，无需重复导入。')
                  : scan.pending < scan.total
                    ? `其中 ${scan.pending} 条是新增或有变化的记录。`
                    : '导入后可在知识库中搜索。已同步的记录会自动跳过。'}
              </p>
            </>
          )}
          {hasBills && (
            <p className="cz-wizard-step-desc cz-bill-lock-note">
              <LockKeyhole size={13} aria-hidden="true" />
              <span>
                {scan?.total ? `另有 ${scan.billCount} 份账单。` : ''}账单采用与密钥库相同的主密码本机加密保存，点击下方「加密导入账单」即可一键导入。
              </span>
            </p>
          )}
        </section>
        {docs && !result && !finding && (
          <section className="cz-local-folders" role="group" aria-label="选择要同步的文件夹">
            <div className="cz-local-folders-head">
              <span className="cz-local-folders-title">
                <FolderOpen size={15} aria-hidden="true" />
                <span>同步文件夹</span>
                <small className="cz-local-folders-multi">支持多选</small>
              </span>
              <small
                className={`cz-local-folders-meta${dirsChanged ? ' is-changed' : linkedFolders.length > 0 ? ' is-configured' : ''}`}
              >
                {folderSummaryMeta}
              </small>
            </div>
            <div className="cz-local-folders-list">
              {linkedFolders.length > 0 && (
                <>
                  {availableFolders.length > 0 && (
                    <div className="cz-local-folders-subhead">已关联 · 正在同步</div>
                  )}
                  {linkedFolders.map(renderFolderRow)}
                </>
              )}
              {availableFolders.length > 0 && (
                <>
                  {linkedFolders.length > 0 && (
                    <div className="cz-local-folders-subhead">可导入的本机文件夹</div>
                  )}
                  {availableFolders.map(renderFolderRow)}
                </>
              )}
              {totalFolderChoices === 0 && (
                <p className="cz-local-folders-empty">
                  未自动检测到常见笔记目录，请在下方直接填写文件夹路径。
                </p>
              )}
            </div>
            <div className="cz-local-folders-add">
              <div className="cz-local-folders-add-row">
                <input
                  type="text"
                  className="cz-input cz-input-compact"
                  aria-label="添加其他文件夹路径"
                  placeholder="添加其他文件夹路径，如 ~/Documents/Notes"
                  value={customFolderDraft}
                  disabled={saving || addingFolder}
                  onChange={(e) => {
                    setCustomFolderDraft(e.target.value);
                    if (customFolderError) setCustomFolderError('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddCustomFolder();
                    }
                  }}
                />
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  disabled={saving || addingFolder || !customFolderDraft.trim()}
                  onClick={() => void handleAddCustomFolder()}
                >
                  <FolderPlus size={14} aria-hidden="true" />
                  {addingFolder ? '校验中…' : '添加文件夹'}
                </button>
                {isTauriDesktop() && (
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    disabled={saving || addingFolder}
                    onClick={async () => {
                      const picked = await pickDesktopFolder('选择要同步的本地文件夹');
                      if (picked) {
                        setCustomFolderDraft(picked);
                        await handleAddCustomFolder(picked);
                      }
                    }}
                  >
                    <FolderOpen size={14} aria-hidden="true" />
                    选择文件夹
                  </button>
                )}
              </div>
              {customFolderError && (
                <span role="alert" className="cz-local-folders-error">
                  {customFolderError}
                </span>
              )}
            </div>
          </section>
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
        {(advanced || sourcesChanged || (dirsChanged && canImport)) && !saving && !result && (
          <button
            type="button"
            className={billsOnly && !hasBills ? 'cz-btn is-primary' : 'cz-btn'}
            disabled={!selected || hasDraft}
            onClick={() => void submit(false)}
          >
            {billsOnly ? '保存设置' : '仅保存'}
          </button>
        )}
        {importing && scan && scan.pending > scan.batchSize && (
          <button type="button" className="cz-btn" onClick={() => { stop.current = true; setProgress('正在停止…'); }}>
            停止
          </button>
        )}
        {!advanced && !saving && !result && onUpload && (
          <button
            type="button"
            className={billsOnly && !hasBills ? 'cz-btn is-primary' : 'cz-btn'}
            onClick={onUpload}
          >
            {billsOnly && !hasBills ? '选择账单文件' : '选择文件'}
          </button>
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
        {(hasBills && !canImport) || billsOnly ? null : complete ? (
          <button type="button" className="cz-btn is-primary" disabled={saving} onClick={onClose}>完成</button>
        ) : !canImport && canSaveDirs ? (
          <button type="button" className="cz-btn is-primary" disabled={saving} onClick={() => void submit(false)}>
            {saving && progress ? progress : '保存更改'}
          </button>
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
