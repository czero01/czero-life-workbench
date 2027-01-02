import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMobileLayout, useNarrowDesktop } from '../../hooks/useMobileLayout.js';
import { isTauriDesktop, pickDesktopFolder } from '../../utils/desktopBridge.js';
import {
  AlertTriangle,
  Bold,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Code,
  Columns2,
  Eye,
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FilePlus2,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  FolderPlus,
  Gem,
  GitBranch,
  Hash,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  Italic,
  LayoutGrid,
  Link2,
  List,
  ListChecks,
  ListTree,
  Loader2,
  MessageSquareQuote,
  MoreHorizontal,
  Network,
  PanelLeft,
  PanelRight,
  Pencil,
  Plus,
  Quote,
  RefreshCw,
  Save,
  Search,
  Settings2,
  Sigma,
  Sparkles,
  Strikethrough,
  Table2,
  Tag,
  Trash2,
  Type,
  Workflow,
  X
} from 'lucide-react';
import {
  classifyObsidianFile,
  getObsidianExtensionBadge,
  isObsidianMarkdownPath
} from '../../../../obsidian/file-types.js';
import type {
  ObsidianConflictDetail,
  ObsidianFileDetail,
  ObsidianFileKind,
  ObsidianFrontmatterProperty,
  ObsidianGraphData,
  ObsidianGraphNode,
  ObsidianNoteDetail,
  ObsidianNoteSummary,
  ObsidianSearchHit,
  ObsidianTreeNode,
  ObsidianVaultInfo
} from '../../../../obsidian/types.js';
import type { ResolvedPlugin } from '../../../../schema/plugin.js';
import {
  connectObsidianVault,
  createObsidianFolder,
  createObsidianNote,
  deleteObsidianEntry,
  fetchObsidianFile,
  fetchObsidianGraph,
  fetchObsidianNote,
  fetchObsidianTree,
  fetchObsidianVaults,
  openObsidianEntryExternally,
  renameObsidianEntry,
  resolveObsidianLink,
  saveObsidianNote,
  searchObsidianVault,
  uploadObsidianAsset
} from '../../hooks/useObsidianApi.js';
import type { AttachedKbSnippet } from '../../types/v2.js';
import { subscribePluginQuickAction } from '../../utils/pluginQuickAction.js';
import { PluginAiActionBar } from '../PluginAiActionBar.js';
import type { PluginQuickPromptPayload } from '../PluginWorkspaceHost.js';
import {
  ObsidianEditor,
  type ObsidianEditorHandle,
  type ObsidianFormatAction
} from './ObsidianEditor.js';
import { ObsidianFileViewer } from './ObsidianFileViewer.js';
import { ObsidianGraphView } from './ObsidianGraphView.js';
import { ObsidianMarkdownRenderer } from './ObsidianMarkdownRenderer.js';
import '../../styles/obsidian.css';

export interface ObsidianWorkspaceProps {
  plugin: ResolvedPlugin;
  variant?: 'cabin' | 'drawer';
  isActive?: boolean;
  sseTick?: number;
  onAskInChat?: (snippet: AttachedKbSnippet) => void;
  onTriggerQuickPrompt?: (payload: PluginQuickPromptPayload) => void;
  onOpenConnectors?: (connectorId?: string) => void;
  onOpenPluginManager?: () => void;
  onDataMutated?: () => void;
}

const NOTE_MODES = [
  { id: 'live-preview', label: '实时预览', icon: BookOpen, title: '实时预览（Live Preview）' },
  { id: 'source', label: '源码', icon: FileCode2, title: 'Markdown 源码模式' },
  { id: 'reading', label: '阅读', icon: Eye, title: '全量美化阅读模式 (⌘E)' },
  { id: 'split', label: '分屏', icon: Columns2, title: '左右分屏编辑 + 实时全量预览' }
] as const;
type ViewMode = (typeof NOTE_MODES)[number]['id'];
type LeftPanelTab = 'files' | 'search' | 'tags';
type RightPanelTab = 'outline' | 'links' | 'local-graph';

interface OpenTab {
  id: string; // file/note path or '__graph__'
  kind: 'note' | 'file' | 'graph';
  title: string;
  path?: string;
  fileKind?: ObsidianFileKind;
  extension?: string;
}

interface FlatVaultFileItem {
  path: string;
  name: string;
  title: string;
  folder: string;
  fileKind: ObsidianFileKind;
  extension: string;
  mtimeMs: number;
  isMarkdown: boolean;
}

interface NoteDraftState {
  detail: ObsidianNoteDetail;
  draftContent: string;
  dirty: boolean;
  saving: boolean;
  conflict: ObsidianConflictDetail | null;
}

type ActionDialogState =
  | null
  | { kind: 'new-note'; folder: string; value: string }
  | { kind: 'new-folder'; folder: string; value: string }
  | { kind: 'rename'; oldPath: string; isFolder: boolean; value: string; updateLinks: boolean }
  | { kind: 'delete'; targetPath: string; name: string; isFolder: boolean; permanent: boolean }
  | { kind: 'connect-vault'; value: string };

const ACTIVE_VAULT_STORAGE_KEY = 'czero.obsidian.activeVaultId';
const RECENT_TABS_STORAGE_PREFIX = 'czero.obsidian.tabs.';

function readJsonStorage<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJsonStorage(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

function toggleNthTaskInMarkdown(markdown: string, targetTaskIdx: number, nextChecked: boolean): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let inCodeFence = false;
  let fenceChar = '';
  let fmEnd = -1;
  if (lines[0]?.trim() === '---') {
    for (let i = 1; i < Math.min(lines.length, 80); i += 1) {
      if (lines[i].trim() === '---') {
        fmEnd = i;
        break;
      }
    }
  }

  let seen = 0;
  for (let i = fmEnd + 1; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    const fence = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fence) {
      if (!inCodeFence) {
        inCodeFence = true;
        fenceChar = fence[1][0];
      } else if (trimmed.startsWith(fenceChar.repeat(3))) {
        inCodeFence = false;
        fenceChar = '';
      }
      continue;
    }
    if (inCodeFence) continue;

    const m = /^(\s*[-*+]\s+\[)([ xX])(\]\s+.*)$/.exec(lines[i]);
    if (m) {
      if (seen === targetTaskIdx) {
        lines[i] = `${m[1]}${nextChecked ? 'x' : ' '}${m[3]}`;
        return lines.join('\n');
      }
      seen += 1;
    }
  }
  return markdown;
}

function serializeFrontmatterValue(val: ObsidianFrontmatterProperty['value']): string {
  if (Array.isArray(val)) {
    if (val.length === 0) return '[]';
    return `[${val.map((v) => (v.includes(',') || v.includes(':') ? JSON.stringify(v) : v)).join(', ')}]`;
  }
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[:#\n"']/.test(str)) return JSON.stringify(str);
  return str;
}

function upsertFrontmatterProperty(
  markdown: string,
  key: string,
  value: string | string[] | null
): string {
  const normalized = markdown.replace(/\r\n?/g, '\n');
  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  const cleanKey = key.trim();
  if (!cleanKey) return markdown;

  if (!fmMatch) {
    if (value === null) return markdown;
    const line = `${cleanKey}: ${serializeFrontmatterValue(value)}`;
    return `---\n${line}\n---\n\n${normalized}`;
  }

  const yamlLines = fmMatch[1].split('\n');
  const body = normalized.slice(fmMatch[0].length);
  const nextLines: string[] = [];
  let replaced = false;
  let skippingArrayForKey = false;

  for (let i = 0; i < yamlLines.length; i += 1) {
    const line = yamlLines[i];
    const kv = /^([A-Za-z0-9_\u4e00-\u9fff-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (kv && !line.startsWith(' ') && !line.startsWith('\t')) {
      skippingArrayForKey = false;
      if (kv[1].toLowerCase() === cleanKey.toLowerCase()) {
        skippingArrayForKey = true;
        if (value !== null) {
          nextLines.push(`${kv[1]}: ${serializeFrontmatterValue(value)}`);
        }
        replaced = true;
        continue;
      }
    } else if (skippingArrayForKey && /^\s+-\s+/.test(line)) {
      continue;
    } else {
      skippingArrayForKey = false;
    }
    nextLines.push(line);
  }

  if (!replaced && value !== null) {
    nextLines.push(`${cleanKey}: ${serializeFrontmatterValue(value)}`);
  }

  const filtered = nextLines.filter((l) => l.trim().length > 0);
  if (filtered.length === 0) {
    return body;
  }
  return `---\n${filtered.join('\n')}\n---\n${body}`;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('读取图片失败'));
    };
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function collectAllFolderPaths(nodes: readonly ObsidianTreeNode[]): string[] {
  const result: string[] = [];
  for (const node of nodes) {
    if (node.type === 'folder') {
      result.push(node.path);
      if (node.children) result.push(...collectAllFolderPaths(node.children));
    }
  }
  return result;
}

function collectAllVaultFiles(nodes: readonly ObsidianTreeNode[]): FlatVaultFileItem[] {
  const result: FlatVaultFileItem[] = [];
  for (const node of nodes) {
    if (node.type === 'folder') {
      if (node.children) result.push(...collectAllVaultFiles(node.children));
      continue;
    }
    const info = classifyObsidianFile(node.path);
    const kind = node.fileKind ?? info.kind;
    const isMarkdown = kind === 'markdown';
    const slashIdx = node.path.lastIndexOf('/');
    const folder = slashIdx >= 0 ? node.path.slice(0, slashIdx) : '';
    result.push({
      path: node.path,
      name: node.name,
      title: isMarkdown ? node.name.replace(/\.(?:md|markdown)$/i, '') : node.name,
      folder,
      fileKind: kind,
      extension: node.extension ?? info.ext,
      mtimeMs: node.mtimeMs ?? 0,
      isMarkdown
    });
  }
  return result;
}

function renderObsidianFileIcon(
  fileKind: ObsidianFileKind | undefined,
  extension: string | undefined,
  size = 13.5,
  className = 'obs-tree-icon'
): React.ReactNode {
  const ext = (extension ?? '').toLowerCase();
  if (fileKind === 'image') {
    return <FileImage size={size} className={`${className} is-image`} aria-hidden="true" />;
  }
  if (fileKind === 'video') {
    return <FileVideo size={size} className={`${className} is-video`} aria-hidden="true" />;
  }
  if (fileKind === 'audio') {
    return <FileAudio size={size} className={`${className} is-audio`} aria-hidden="true" />;
  }
  if (fileKind === 'pdf') {
    return <FileText size={size} className={`${className} is-pdf`} aria-hidden="true" />;
  }
  if (fileKind === 'document') {
    if (ext === '.xlsx' || ext === '.csv' || ext === '.tsv') {
      return <FileSpreadsheet size={size} className={`${className} is-document`} aria-hidden="true" />;
    }
    if (ext === '.canvas') {
      return <LayoutGrid size={size} className={`${className} is-document`} aria-hidden="true" />;
    }
    if (ext === '.html' || ext === '.htm') {
      return <FileCode2 size={size} className={`${className} is-document`} aria-hidden="true" />;
    }
    return <FileText size={size} className={`${className} is-document`} aria-hidden="true" />;
  }
  if (fileKind === 'text') {
    return <FileCode2 size={size} className={`${className} is-text`} aria-hidden="true" />;
  }
  if (fileKind === 'binary') {
    if (['.zip', '.rar', '.7z', '.tar', '.gz', '.dmg'].includes(ext)) {
      return <FileArchive size={size} className={className} aria-hidden="true" />;
    }
    return <File size={size} className={className} aria-hidden="true" />;
  }
  return <FileText size={size} className={className} aria-hidden="true" />;
}

export const ObsidianWorkspace: React.FC<ObsidianWorkspaceProps> = ({
  plugin,
  variant = 'cabin',
  isActive = true,
  sseTick = 0,
  onAskInChat,
  onTriggerQuickPrompt,
  onOpenConnectors,
  onOpenPluginManager,
  onDataMutated
}) => {
  const pluginSettings = plugin.settings ?? {};
  const defaultEditorMode: ViewMode =
    pluginSettings.defaultEditorMode === 'reading' ||
    pluginSettings.defaultEditorMode === 'source' ||
    pluginSettings.defaultEditorMode === 'live-preview'
      ? pluginSettings.defaultEditorMode
      : 'live-preview';
  const autoSaveDelayMs =
    typeof pluginSettings.autoSaveDelayMs === 'number' && pluginSettings.autoSaveDelayMs >= 0
      ? pluginSettings.autoSaveDelayMs
      : 1200;
  const useVaultTrash = pluginSettings.useVaultTrash !== false;

  // Vault state
  const [vaults, setVaults] = useState<ObsidianVaultInfo[]>([]);
  const [candidates, setCandidates] = useState<ObsidianVaultInfo[]>([]);
  const [activeVaultId, setActiveVaultId] = useState<string | null>(() =>
    readJsonStorage<string>(ACTIVE_VAULT_STORAGE_KEY)
  );
  const [vaultMenuOpen, setVaultMenuOpen] = useState(false);
  const [vaultLoading, setVaultLoading] = useState(true);

  // Tree & index state
  const [tree, setTree] = useState<ObsidianTreeNode[]>([]);
  const [recentNotes, setRecentNotes] = useState<ObsidianNoteSummary[]>([]);
  const [allNotes, setAllNotes] = useState<ObsidianNoteSummary[]>([]);
  const [totalVaultFiles, setTotalVaultFiles] = useState<number>(0);
  const [tags, setTags] = useState<Array<{ tag: string; count: number }>>([]);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const [treeLoading, setTreeLoading] = useState(false);

  // Tabs & active note/file states
  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, NoteDraftState>>({});
  const [fileDetails, setFileDetails] = useState<Record<string, ObsidianFileDetail>>({});
  const [noteLoading, setNoteLoading] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>(defaultEditorMode);

  // Panels & overlays (responsive: mobile drawers <=720px, narrow tablet right drawer <=1099px)
  const mobile = useMobileLayout();
  const narrow = useNarrowDesktop();
  const [desktopLeft, setDesktopLeft] = useState(true);
  const [desktopRight, setDesktopRight] = useState(true);
  const [narrowRight, setNarrowRight] = useState(false);
  const [mobilePanel, setMobilePanel] = useState<'left' | 'right' | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [formatOpen, setFormatOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const [touchActionPath, setTouchActionPath] = useState<string | null>(null);

  const leftOpen = mobile ? mobilePanel === 'left' : desktopLeft;
  const rightOpen = mobile ? mobilePanel === 'right' : narrow ? narrowRight : desktopRight;
  const hasOverlayDrawer =
    (mobile && mobilePanel !== null) || (!mobile && narrow && narrowRight);

  const setLeftOpen = useCallback((open: boolean) => {
    if (mobile) setMobilePanel(open ? 'left' : null);
    else setDesktopLeft(open);
  }, [mobile]);
  const setRightOpen = useCallback((open: boolean) => {
    if (mobile) setMobilePanel(open ? 'right' : null);
    else if (narrow) setNarrowRight(open);
    else setDesktopRight(open);
  }, [mobile, narrow]);
  const closeOverlayDrawers = useCallback(() => {
    setMobilePanel(null);
    setNarrowRight(false);
    setTouchActionPath(null);
  }, []);
  const [leftTab, setLeftTab] = useState<LeftPanelTab>('files');
  const [rightTab, setRightTab] = useState<RightPanelTab>('outline');
  const [propsExpanded, setPropsExpanded] = useState(false);
  const [addingProp, setAddingProp] = useState(false);
  const [newPropKey, setNewPropKey] = useState('');
  const [newPropValue, setNewPropValue] = useState('');

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchTag, setSearchTag] = useState<string | null>(null);
  const [searchHits, setSearchHits] = useState<ObsidianSearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  // Graph state
  const [globalGraph, setGlobalGraph] = useState<ObsidianGraphData | null>(null);
  const [localGraph, setLocalGraph] = useState<ObsidianGraphData | null>(null);
  const [graphLoading, setGraphLoading] = useState(false);

  // Modals & notifications
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherQuery, setSwitcherQuery] = useState('');
  const [switcherIndex, setSwitcherIndex] = useState(0);
  const [dialog, setDialog] = useState<ActionDialogState>(null);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const editorRef = useRef<ObsidianEditorHandle>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const vaultMenuRef = useRef<HTMLDivElement>(null);
  const tabsStripRef = useRef<HTMLDivElement>(null);
  const readingScrollRef = useRef<HTMLDivElement>(null);
  const autoSaveTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((text: string, kind: 'ok' | 'error' = 'ok') => {
    setToast({ text, kind });
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const activeVault = useMemo(
    () => vaults.find((v) => v.id === activeVaultId) ?? vaults[0] ?? null,
    [vaults, activeVaultId]
  );

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? null,
    [tabs, activeTabId]
  );

  const activeNotePath = activeTab?.kind === 'note' ? activeTab.path ?? null : null;
  const activeDraft = activeNotePath ? drafts[activeNotePath] ?? null : null;
  const activeFilePath = activeTab?.kind === 'file' ? activeTab.path ?? null : null;
  const activeFileDetail = activeFilePath ? fileDetails[activeFilePath] ?? null : null;

  const allVaultFiles = useMemo(() => collectAllVaultFiles(tree), [tree]);
  const nonMarkdownCount = useMemo(
    () => Math.max(0, totalVaultFiles - allNotes.length),
    [totalVaultFiles, allNotes.length]
  );

  const existingNoteSet = useMemo(() => {
    const s = new Set<string>();
    for (const n of allNotes) {
      s.add(n.path.toLowerCase());
      s.add(n.title.toLowerCase());
      s.add(n.path.replace(/\.(?:md|markdown)$/i, '').toLowerCase());
    }
    return s;
  }, [allNotes]);

  useEffect(() => {
    setMoreOpen(false);
    setFormatOpen(false);
  }, [mobile, activeTabId]);

  useEffect(() => {
    if (!isActive) {
      setMoreOpen(false);
      setVaultMenuOpen(false);
      setFormatOpen(false);
    }
  }, [isActive]);

  useEffect(() => {
    if (!isActive || !moreOpen) return;
    const dismiss = (event: Event) => {
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [isActive, moreOpen]);

  // Close vault popover on outside click
  useEffect(() => {
    if (!isActive || !vaultMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!vaultMenuRef.current?.contains(e.target as Node)) {
        setVaultMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [isActive, vaultMenuOpen]);

  // Load vaults list
  const loadVaults = useCallback(async () => {
    setVaultLoading(true);
    setErrorBanner(null);
    try {
      const res = await fetchObsidianVaults();
      setVaults(res.vaults);
      setCandidates(res.candidates);
      setActiveVaultId((prev) => {
        if (prev && res.vaults.some((v) => v.id === prev)) return prev;
        const first = res.vaults[0]?.id ?? null;
        if (first) writeJsonStorage(ACTIVE_VAULT_STORAGE_KEY, first);
        return first;
      });
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setVaultLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadVaults();
  }, [loadVaults, sseTick]);

  // Open a note into tabs & fetch content
  const openNote = useCallback(
    async (
      notePath: string,
      options?: { vaultIdOverride?: string; line?: number; heading?: string; forceReload?: boolean }
    ) => {
      const vid = options?.vaultIdOverride ?? activeVault?.id;
      if (!vid) return;

      const cleanTitle = notePath
        .split('/')
        .pop()
        ?.replace(/\.(?:md|markdown)$/i, '') || notePath;

      setTabs((prev) => {
        if (prev.some((t) => t.id === notePath)) return prev;
        return [...prev, { id: notePath, kind: 'note', title: cleanTitle, path: notePath }];
      });
      setMobilePanel(null);
      setActiveTabId(notePath);
      setEditingTitle(null);

      // Expand parent folders in sidebar tree
      const parts = notePath.split('/').slice(0, -1);
      if (parts.length > 0) {
        setExpandedFolders((prev) => {
          const next = new Set(prev);
          let acc = '';
          for (const seg of parts) {
            acc = acc ? `${acc}/${seg}` : seg;
            next.add(acc);
          }
          return next;
        });
      }

      const existing = drafts[notePath];
      if (!existing || options?.forceReload) {
        setNoteLoading(true);
        try {
          const detail = await fetchObsidianNote(vid, notePath);
          setDrafts((prev) => ({
            ...prev,
            [notePath]: {
              detail,
              draftContent: detail.content,
              dirty: false,
              saving: false,
              conflict: null
            }
          }));
        } catch (err) {
          showToast(err instanceof Error ? err.message : '读取笔记失败', 'error');
        } finally {
          setNoteLoading(false);
        }
      }

      if (options?.line) {
        window.setTimeout(() => {
          editorRef.current?.scrollToLine(options.line!);
        }, 60);
      } else if (options?.heading) {
        window.setTimeout(() => {
          const slug = options.heading!.trim().toLowerCase().replace(/\s+/g, '-');
          const el = readingScrollRef.current?.querySelector<HTMLElement>(
            `[data-obs-slug="${CSS.escape(slug)}"]`
          );
          el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 80);
      }
    },
    [activeVault?.id, drafts, showToast]
  );

  // Open a non-Markdown file (image, video, audio, PDF, Office doc, code/text, binary) into tabs
  const openFile = useCallback(
    async (
      filePath: string,
      options?: { vaultIdOverride?: string; forceReload?: boolean }
    ) => {
      const vid = options?.vaultIdOverride ?? activeVault?.id;
      if (!vid) return;

      const info = classifyObsidianFile(filePath);
      const fileName = filePath.split('/').pop() || filePath;

      setTabs((prev) => {
        if (prev.some((t) => t.id === filePath)) return prev;
        return [
          ...prev,
          {
            id: filePath,
            kind: 'file',
            title: fileName,
            path: filePath,
            fileKind: info.kind,
            extension: info.ext
          }
        ];
      });
      setMobilePanel(null);
      setActiveTabId(filePath);
      setEditingTitle(null);

      // Expand parent folders in sidebar tree
      const parts = filePath.split('/').slice(0, -1);
      if (parts.length > 0) {
        setExpandedFolders((prev) => {
          const next = new Set(prev);
          let acc = '';
          for (const seg of parts) {
            acc = acc ? `${acc}/${seg}` : seg;
            next.add(acc);
          }
          return next;
        });
      }

      const existing = fileDetails[filePath];
      if (!existing || options?.forceReload) {
        setFileLoading(true);
        try {
          const detail = await fetchObsidianFile(vid, filePath);
          setFileDetails((prev) => ({
            ...prev,
            [filePath]: detail
          }));
        } catch (err) {
          showToast(err instanceof Error ? err.message : '读取文件失败', 'error');
        } finally {
          setFileLoading(false);
        }
      }
    },
    [activeVault?.id, fileDetails, showToast]
  );

  // Load vault tree when active vault changes
  const loadVaultTree = useCallback(
    async (vid: string, refresh = false) => {
      setTreeLoading(true);
      setErrorBanner(null);
      try {
        const res = await fetchObsidianTree(vid, refresh);
        setTree(res.tree);
        setRecentNotes(res.recentNotes);
        setAllNotes(res.allNotes);
        setTotalVaultFiles(res.totalFiles ?? res.allNotes.length);
        setTags(res.tags);
        setVaults((prev) => prev.map((v) => (v.id === vid ? res.vault : v)));

        // Auto-expand first-level folders on initial open
        setExpandedFolders((prev) => {
          if (prev.size > 0) return prev;
          const topFolders = res.tree.filter((n) => n.type === 'folder').slice(0, 4);
          return new Set(topFolders.map((f) => f.path));
        });

        const flatFiles = collectAllVaultFiles(res.tree);
        const fileByPath = new Map(flatFiles.map((f) => [f.path, f]));

        // Restore previously open tabs or auto-open the most recent note
        setTabs((currentTabs) => {
          if (currentTabs.length > 0) return currentTabs;
          const savedPaths = readJsonStorage<string[]>(`${RECENT_TABS_STORAGE_PREFIX}${vid}`);
          const validSaved = (savedPaths ?? []).filter((p) => fileByPath.has(p));
          if (validSaved.length > 0) {
            const restored: OpenTab[] = validSaved.map((p) => {
              const matched = fileByPath.get(p)!;
              if (matched.isMarkdown) {
                return {
                  id: p,
                  kind: 'note',
                  title: matched.title,
                  path: p
                };
              }
              return {
                id: p,
                kind: 'file',
                title: matched.name,
                path: p,
                fileKind: matched.fileKind,
                extension: matched.extension
              };
            });
            setActiveTabId(restored[0].id);
            if (restored[0].kind === 'file') {
              void openFile(restored[0].path!, { vaultIdOverride: vid });
            } else {
              void openNote(restored[0].path!, { vaultIdOverride: vid });
            }
            return restored;
          }
          if (res.recentNotes.length > 0) {
            const first = res.recentNotes[0];
            setActiveTabId(first.path);
            void openNote(first.path, { vaultIdOverride: vid });
            return [{ id: first.path, kind: 'note', title: first.title, path: first.path }];
          }
          return [];
        });
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : String(err));
      } finally {
        setTreeLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useEffect(() => {
    if (!activeVault?.id) return;
    writeJsonStorage(ACTIVE_VAULT_STORAGE_KEY, activeVault.id);
    setTabs([]);
    setActiveTabId(null);
    setDrafts({});
    setFileDetails({});
    setGlobalGraph(null);
    setLocalGraph(null);
    void loadVaultTree(activeVault.id);
  }, [activeVault?.id, loadVaultTree]);

  // Persist open note & file tabs per vault & keep active tab scrolled into view on narrow screens
  useEffect(() => {
    if (!activeVault?.id) return;
    const tabPaths = tabs
      .filter((t) => (t.kind === 'note' || t.kind === 'file') && t.path)
      .map((t) => t.path!);
    writeJsonStorage(`${RECENT_TABS_STORAGE_PREFIX}${activeVault.id}`, tabPaths.slice(0, 12));
  }, [tabs, activeVault?.id]);

  useEffect(() => {
    const activeEl = tabsStripRef.current?.querySelector<HTMLElement>('.obs-tab.is-active');
    activeEl?.scrollIntoView?.({ inline: 'center', block: 'nearest' });
  }, [activeTabId, mobile]);

  // Load Global Graph when graph tab is active
  const refreshGlobalGraph = useCallback(async () => {
    if (!activeVault?.id) return;
    setGraphLoading(true);
    try {
      const g = await fetchObsidianGraph(activeVault.id);
      setGlobalGraph(g);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '加载图谱失败', 'error');
    } finally {
      setGraphLoading(false);
    }
  }, [activeVault?.id, showToast]);

  useEffect(() => {
    if (activeTab?.kind === 'graph' && activeVault?.id) {
      void refreshGlobalGraph();
    }
  }, [activeTab?.kind, activeVault?.id, refreshGlobalGraph]);

  // Load Local Graph when right inspector is on local-graph tab
  const refreshLocalGraph = useCallback(async () => {
    if (!activeVault?.id || !activeNotePath) {
      setLocalGraph(null);
      return;
    }
    try {
      const g = await fetchObsidianGraph(activeVault.id, { focusPath: activeNotePath, depth: 1 });
      setLocalGraph(g);
    } catch {
      setLocalGraph(null);
    }
  }, [activeVault?.id, activeNotePath]);

  useEffect(() => {
    if (rightOpen && rightTab === 'local-graph') {
      void refreshLocalGraph();
    }
  }, [rightOpen, rightTab, activeNotePath, refreshLocalGraph]);

  // Save note (with optimistic concurrency conflict detection)
  const persistNote = useCallback(
    async (notePath: string, contentToSave: string, options?: { force?: boolean; silent?: boolean }) => {
      if (!activeVault?.id) return;
      const existing = drafts[notePath];
      if (!existing) return;

      setDrafts((prev) => {
        const cur = prev[notePath];
        if (!cur) return prev;
        return { ...prev, [notePath]: { ...cur, saving: true } };
      });

      try {
        const res = await saveObsidianNote({
          vaultId: activeVault.id,
          path: notePath,
          content: contentToSave,
          expectedSha256: options?.force ? undefined : existing.detail.sha256,
          force: options?.force
        });

        if (!res.ok) {
          setDrafts((prev) => {
            const cur = prev[notePath];
            if (!cur) return prev;
            return {
              ...prev,
              [notePath]: { ...cur, saving: false, conflict: res.conflict }
            };
          });
          showToast('检测到外部修改冲突，请确认处理方式', 'error');
          return;
        }

        setDrafts((prev) => {
          const cur = prev[notePath];
          if (!cur) return prev;
          const stillMatching = cur.draftContent === contentToSave;
          return {
            ...prev,
            [notePath]: {
              detail: res.note,
              draftContent: cur.draftContent,
              dirty: !stillMatching,
              saving: false,
              conflict: null
            }
          };
        });
        if (!options?.silent) showToast('已保存到本地 Vault');
        onDataMutated?.();
      } catch (err) {
        setDrafts((prev) => {
          const cur = prev[notePath];
          if (!cur) return prev;
          return { ...prev, [notePath]: { ...cur, saving: false } };
        });
        showToast(err instanceof Error ? err.message : '保存失败', 'error');
      }
    },
    [activeVault?.id, drafts, onDataMutated, showToast]
  );

  // Handle content edit + debounced auto-save
  const handleContentChange = useCallback(
    (nextContent: string) => {
      if (!activeNotePath) return;
      setDrafts((prev) => {
        const cur = prev[activeNotePath];
        if (!cur) return prev;
        return {
          ...prev,
          [activeNotePath]: {
            ...cur,
            draftContent: nextContent,
            dirty: nextContent !== cur.detail.content
          }
        };
      });

      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
      }
      if (autoSaveDelayMs > 0) {
        const targetPath = activeNotePath;
        autoSaveTimerRef.current = window.setTimeout(() => {
          void persistNote(targetPath, nextContent, { silent: true });
        }, autoSaveDelayMs);
      }
    },
    [activeNotePath, autoSaveDelayMs, persistNote]
  );

  const handleManualSave = useCallback(() => {
    if (!activeNotePath || !activeDraft) return;
    if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current);
    void persistNote(activeNotePath, activeDraft.draftContent);
  }, [activeNotePath, activeDraft, persistNote]);

  // Toggle reading mode checkbox directly into Markdown + auto-save
  const handleToggleReadingTask = useCallback(
    (taskIndex: number, nextChecked: boolean) => {
      if (!activeNotePath || !activeDraft) return;
      const updated = toggleNthTaskInMarkdown(activeDraft.draftContent, taskIndex, nextChecked);
      if (updated === activeDraft.draftContent) return;
      handleContentChange(updated);
      void persistNote(activeNotePath, updated, { silent: true });
    },
    [activeNotePath, activeDraft, handleContentChange, persistNote]
  );

  // Navigate WikiLink (open existing note OR auto-create missing note like Obsidian!)
  const handleNavigateWikiLink = useCallback(
    async (rawTarget: string, heading?: string) => {
      if (!activeVault?.id) return;
      if (!rawTarget && activeNotePath && heading) {
        // Same-note heading jump [[#Heading]]
        const slug = heading.trim().toLowerCase().replace(/\s+/g, '-');
        const el = readingScrollRef.current?.querySelector<HTMLElement>(
          `[data-obs-slug="${CSS.escape(slug)}"]`
        );
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }

      try {
        const res = await resolveObsidianLink(
          activeVault.id,
          heading ? `${rawTarget}#${heading}` : rawTarget,
          activeNotePath ?? undefined
        );
        if (res.found && res.path) {
          if (res.isMarkdown) {
            await openNote(res.path, { heading: res.heading });
          } else {
            await openFile(res.path);
          }
        } else if (!res.isMarkdown) {
          showToast(`找不到附件或文件「${rawTarget}」`, 'error');
        } else {
          // Obsidian-style instant note creation for unresolved [[WikiLink]]
          const created = await createObsidianNote({
            vaultId: activeVault.id,
            path: res.suggestedPath
          });
          showToast(`已新建双链笔记「${created.title}」`);
          await loadVaultTree(activeVault.id, true);
          await openNote(created.path, { forceReload: true });
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : '跳转双链失败', 'error');
      }
    },
    [activeVault?.id, activeNotePath, openNote, openFile, loadVaultTree, showToast]
  );

  // Upload / paste image into Vault
  const handleUploadImageFile = useCallback(
    async (file: File): Promise<string | null> => {
      if (!activeVault?.id) return null;
      try {
        const base64Data = await fileToBase64(file);
        const uploaded = await uploadObsidianAsset({
          vaultId: activeVault.id,
          fileName: file.name || 'pasted-image.png',
          base64Data,
          fromPath: activeNotePath ?? undefined
        });
        showToast(`已保存图片至 ${uploaded.path}`);
        return uploaded.wikiEmbed;
      } catch (err) {
        showToast(err instanceof Error ? err.message : '上传图片失败', 'error');
        return null;
      }
    },
    [activeVault?.id, activeNotePath, showToast]
  );

  // Vault Search (debounced)
  useEffect(() => {
    if (!activeVault?.id || leftTab !== 'search') return;
    const q = searchQuery.trim();
    if (!q && !searchTag) {
      setSearchHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      setSearching(true);
      void searchObsidianVault({
        vaultId: activeVault.id,
        query: q || undefined,
        tag: searchTag || undefined,
        limit: 80
      })
        .then((res) => setSearchHits(res.hits))
        .catch(() => setSearchHits([]))
        .finally(() => setSearching(false));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [activeVault?.id, leftTab, searchQuery, searchTag]);

  const handleFilterByTag = useCallback((tag: string) => {
    setLeftOpen(true);
    setLeftTab('search');
    setSearchTag(tag);
  }, [setLeftOpen]);

  // Open Global Graph Tab
  const openGlobalGraphTab = useCallback(() => {
    setTabs((prev) => {
      if (prev.some((t) => t.id === '__graph__')) return prev;
      return [...prev, { id: '__graph__', kind: 'graph', title: '关系图谱' }];
    });
    setMobilePanel(null);
    setActiveTabId('__graph__');
  }, []);

  const pendingObsidianActionRef = useRef<string | null>(null);
  const obsidianQuickActionRef = useRef<(actionId: string) => void>(() => undefined);
  obsidianQuickActionRef.current = (actionId: string) => {
    if (actionId === 'obsidian:open-graph') {
      openGlobalGraphTab();
      return;
    }
    if (actionId === 'obsidian:quick-switcher') {
      setSwitcherQuery('');
      setSwitcherIndex(0);
      setSwitcherOpen(true);
      return;
    }
    if (vaultLoading) {
      pendingObsidianActionRef.current = actionId;
      return;
    }
    if (actionId === 'obsidian:new-note') {
      if (activeVault?.id) {
        setDialog({ kind: 'new-note', folder: '', value: '' });
      } else {
        setDialog({ kind: 'connect-vault', value: '' });
      }
    } else if (actionId === 'obsidian:refresh') {
      if (activeVault?.id) {
        void loadVaultTree(activeVault.id, true);
        showToast('正在刷新 Obsidian 笔记库…');
      } else {
        void loadVaults();
      }
    }
  };

  useEffect(() => {
    return subscribePluginQuickAction(plugin.id, (event) => {
      obsidianQuickActionRef.current(event.actionId);
    });
  }, [plugin.id]);

  useEffect(() => {
    if (vaultLoading || !pendingObsidianActionRef.current) return;
    const queued = pendingObsidianActionRef.current;
    pendingObsidianActionRef.current = null;
    obsidianQuickActionRef.current(queued);
  }, [vaultLoading, activeVault?.id]);

  const closeTab = useCallback(
    (tabId: string) => {
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === tabId);
        if (idx === -1) return prev;
        const next = prev.filter((t) => t.id !== tabId);
        if (activeTabId === tabId) {
          const fallback = next[idx] ?? next[idx - 1] ?? null;
          setActiveTabId(fallback?.id ?? null);
        }
        return next;
      });
    },
    [activeTabId]
  );

  // Global Obsidian keyboard shortcuts inside workspace: Cmd+O Quick Switcher, Cmd+Shift+F Search, Cmd+E Mode
  useEffect(() => {
    if (!isActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        setSwitcherQuery('');
        setSwitcherIndex(0);
        setSwitcherOpen((prev) => !prev);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setLeftOpen(true);
        setLeftTab('search');
      } else if (mod && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setViewMode((prev) => (prev === 'reading' ? 'live-preview' : 'reading'));
      } else if (e.key === 'Escape') {
        if (lightbox) setLightbox(null);
        else if (switcherOpen) setSwitcherOpen(false);
        else if (dialog) setDialog(null);
        else if (moreOpen) {
          setMoreOpen(false);
          moreRef.current?.querySelector('button')?.focus();
        } else setMobilePanel(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isActive, lightbox, switcherOpen, dialog, moreOpen, setLeftOpen]);

  // Quick Switcher filtered candidates (Markdown notes + other vault files)
  const switcherMatches = useMemo(() => {
    const q = switcherQuery.trim().toLowerCase();
    if (!q) {
      return recentNotes.slice(0, 14).map((n) => ({
        path: n.path,
        title: n.title,
        folder: n.folder,
        mtimeMs: n.mtimeMs,
        isMarkdown: true,
        fileKind: 'markdown' as ObsidianFileKind,
        extension: '.md'
      }));
    }
    const matchedNotes = allNotes
      .filter(
        (n) =>
          n.title.toLowerCase().includes(q) ||
          n.path.toLowerCase().includes(q) ||
          n.tags.some((t) => t.toLowerCase().includes(q))
      )
      .map((n) => ({
        path: n.path,
        title: n.title,
        folder: n.folder,
        mtimeMs: n.mtimeMs,
        isMarkdown: true,
        fileKind: 'markdown' as ObsidianFileKind,
        extension: '.md'
      }));
    const matchedOtherFiles = allVaultFiles
      .filter(
        (f) =>
          !f.isMarkdown &&
          (f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q))
      )
      .map((f) => ({
        path: f.path,
        title: f.name,
        folder: f.folder,
        mtimeMs: f.mtimeMs,
        isMarkdown: false,
        fileKind: f.fileKind,
        extension: f.extension
      }));

    return [...matchedNotes, ...matchedOtherFiles]
      .sort((a, b) => {
        if (a.isMarkdown !== b.isMarkdown) return a.isMarkdown ? -1 : 1;
        const aStarts = a.title.toLowerCase().startsWith(q) ? 0 : 1;
        const bStarts = b.title.toLowerCase().startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return b.mtimeMs - a.mtimeMs;
      })
      .slice(0, 20);
  }, [switcherQuery, allNotes, recentNotes, allVaultFiles]);

  // Handle CRUD Dialog Submit
  const handleDialogSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dialog) return;

    try {
      if (dialog.kind === 'connect-vault') {
        const pathStr = dialog.value.trim();
        if (!pathStr) return;
        const connected = await connectObsidianVault(pathStr);
        setDialog(null);
        showToast(`已接入仓库「${connected.name}」`);
        await loadVaults();
        setActiveVaultId(connected.id);
        return;
      }

      if (!activeVault?.id) return;

      if (dialog.kind === 'new-note') {
        const rawName = dialog.value.trim();
        if (!rawName) return;
        const fullPath = dialog.folder ? `${dialog.folder}/${rawName}` : rawName;
        const created = await createObsidianNote({ vaultId: activeVault.id, path: fullPath });
        setDialog(null);
        showToast(`已新建笔记「${created.title}」`);
        await loadVaultTree(activeVault.id, true);
        await openNote(created.path, { forceReload: true });
        onDataMutated?.();
      } else if (dialog.kind === 'new-folder') {
        const rawName = dialog.value.trim();
        if (!rawName) return;
        const fullPath = dialog.folder ? `${dialog.folder}/${rawName}` : rawName;
        await createObsidianFolder({ vaultId: activeVault.id, path: fullPath });
        setDialog(null);
        showToast(`已新建文件夹「${fullPath}」`);
        await loadVaultTree(activeVault.id, true);
        setExpandedFolders((prev) => new Set([...prev, fullPath]));
      } else if (dialog.kind === 'rename') {
        const nextVal = dialog.value.trim();
        if (!nextVal) return;
        const res = await renameObsidianEntry({
          vaultId: activeVault.id,
          oldPath: dialog.oldPath,
          newPath: nextVal,
          updateLinks: dialog.updateLinks
        });
        setDialog(null);
        const linkNote = res.updatedLinksCount > 0 ? `（同步更新 ${res.updatedLinksCount} 篇双链）` : '';
        showToast(`已重命名为 ${res.newPath}${linkNote}`);

        // Update open tabs, drafts & file cache seamlessly
        const renamedIsMd = isObsidianMarkdownPath(res.newPath);
        const renamedInfo = classifyObsidianFile(res.newPath);
        setTabs((prev) =>
          prev.map((t) => {
            if (t.path === res.oldPath) {
              const base = res.newPath.split('/').pop() || res.newPath;
              const title = renamedIsMd ? base.replace(/\.(?:md|markdown)$/i, '') : base;
              return {
                ...t,
                id: res.newPath,
                kind: renamedIsMd ? 'note' : 'file',
                path: res.newPath,
                title,
                fileKind: renamedIsMd ? undefined : renamedInfo.kind,
                extension: renamedIsMd ? undefined : renamedInfo.ext
              };
            }
            return t;
          })
        );
        if (activeTabId === res.oldPath) setActiveTabId(res.newPath);
        setDrafts((prev) => {
          if (!prev[res.oldPath]) return prev;
          const next = { ...prev };
          delete next[res.oldPath];
          return next;
        });
        setFileDetails((prev) => {
          if (!prev[res.oldPath]) return prev;
          const next = { ...prev };
          delete next[res.oldPath];
          return next;
        });

        await loadVaultTree(activeVault.id, true);
        if (!dialog.isFolder) {
          if (renamedIsMd) {
            await openNote(res.newPath, { forceReload: true });
          } else {
            await openFile(res.newPath, { forceReload: true });
          }
        }
        onDataMutated?.();
      } else if (dialog.kind === 'delete') {
        const res = await deleteObsidianEntry(activeVault.id, dialog.targetPath, dialog.permanent);
        setDialog(null);
        showToast(res.trashedTo ? `已移入废纸篓（${res.trashedTo}）` : '已永久删除');
        closeTab(dialog.targetPath);
        setDrafts((prev) => {
          const next = { ...prev };
          delete next[dialog.targetPath];
          return next;
        });
        setFileDetails((prev) => {
          const next = { ...prev };
          delete next[dialog.targetPath];
          return next;
        });
        await loadVaultTree(activeVault.id, true);
        onDataMutated?.();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '操作失败', 'error');
    }
  };

  // Inline title rename in note header
  const commitInlineTitleRename = async () => {
    if (editingTitle === null || !activeNotePath || !activeVault?.id) {
      setEditingTitle(null);
      return;
    }
    const nextTitle = editingTitle.trim();
    const curTitle = activeDraft?.detail.title ?? '';
    setEditingTitle(null);
    if (!nextTitle || nextTitle === curTitle) return;

    const folder = activeNotePath.includes('/')
      ? activeNotePath.slice(0, activeNotePath.lastIndexOf('/'))
      : '';
    const newPath = folder ? `${folder}/${nextTitle}.md` : `${nextTitle}.md`;
    try {
      const res = await renameObsidianEntry({
        vaultId: activeVault.id,
        oldPath: activeNotePath,
        newPath,
        updateLinks: true
      });
      setTabs((prev) =>
        prev.map((t) =>
          t.path === res.oldPath ? { ...t, id: res.newPath, path: res.newPath, title: nextTitle } : t
        )
      );
      setActiveTabId(res.newPath);
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[res.oldPath];
        return next;
      });
      await loadVaultTree(activeVault.id, true);
      await openNote(res.newPath, { forceReload: true });
      showToast(
        res.updatedLinksCount > 0
          ? `已重命名并自动更新 ${res.updatedLinksCount} 篇笔记中的双链`
          : '已重命名笔记'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '重命名失败', 'error');
    }
  };

  // Send active note or selection to Jarvis Chat
  const handleAskJarvis = () => {
    if (!onAskInChat || !activeDraft || !activeVault) return;
    const selected = editorRef.current?.getSelectedText()?.trim();
    const snippetText = (selected || activeDraft.draftContent).slice(0, 1800);
    onAskInChat({
      docId: `obsidian:${activeVault.id}:${activeDraft.detail.path}`,
      title: activeDraft.detail.title,
      snippet: snippetText,
      sourceLabel: `Obsidian · ${activeVault.name}`,
      connectorId: 'local-docs',
      occurredAt: new Date(activeDraft.detail.mtimeMs).toISOString()
    });
  };

  // Send active non-Markdown file preview text to Jarvis Chat
  const handleAskJarvisForFile = () => {
    if (!onAskInChat || !activeFileDetail || !activeVault) return;
    let snippetText = activeFileDetail.textContent ?? '';
    if (!snippetText && activeFileDetail.sheets?.length) {
      snippetText = activeFileDetail.sheets
        .slice(0, 2)
        .map((s) => `[${s.name}]\n${s.rows.slice(0, 30).map((r) => r.join('\t')).join('\n')}`)
        .join('\n\n');
    } else if (!snippetText && activeFileDetail.slides?.length) {
      snippetText = activeFileDetail.slides
        .slice(0, 12)
        .map((s) => `[幻灯片 ${s.index}]\n${s.text}`)
        .join('\n\n');
    }
    if (!snippetText.trim()) return;
    onAskInChat({
      docId: `obsidian:${activeVault.id}:${activeFileDetail.path}`,
      title: activeFileDetail.name,
      snippet: snippetText.slice(0, 1800),
      sourceLabel: `Obsidian · ${activeVault.name}`,
      connectorId: 'local-docs',
      occurredAt: new Date(activeFileDetail.mtimeMs).toISOString()
    });
  };

  const handleOpenEntryExternally = useCallback(
    async (entryPath: string, mode: 'open' | 'reveal') => {
      if (!activeVault?.id) return;
      try {
        await openObsidianEntryExternally({
          vaultId: activeVault.id,
          path: entryPath,
          mode
        });
        showToast(mode === 'reveal' ? '已在系统文件夹中定位该文件' : '已调用系统默认应用打开');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '打开失败', 'error');
      }
    },
    [activeVault?.id, showToast]
  );

  // Properties panel: add/remove YAML frontmatter property
  const handleAddProperty = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeNotePath || !activeDraft) return;
    const k = newPropKey.trim();
    if (!k) return;
    const rawVal = newPropValue.trim();
    const val: string | string[] =
      k.toLowerCase() === 'tags' || k.toLowerCase() === 'aliases'
        ? rawVal
            .split(/[,，\s]+/)
            .map((s) => s.replace(/^#/, '').trim())
            .filter(Boolean)
        : rawVal;
    const nextMd = upsertFrontmatterProperty(activeDraft.draftContent, k, val);
    handleContentChange(nextMd);
    void persistNote(activeNotePath, nextMd, { silent: true });
    setNewPropKey('');
    setNewPropValue('');
    setAddingProp(false);
  };

  const handleRemoveProperty = (key: string) => {
    if (!activeNotePath || !activeDraft) return;
    const nextMd = upsertFrontmatterProperty(activeDraft.draftContent, key, null);
    handleContentChange(nextMd);
    void persistNote(activeNotePath, nextMd, { silent: true });
  };

  // Jump to Outline Heading
  const handleOutlineClick = (heading: { slug: string; line: number }) => {
    closeOverlayDrawers();
    if (viewMode === 'reading') {
      const el = readingScrollRef.current?.querySelector<HTMLElement>(
        `[data-obs-slug="${CSS.escape(heading.slug)}"]`
      );
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      editorRef.current?.scrollToLine(heading.line);
    }
  };

  // Graph node click
  const handleSelectGraphNode = (node: ObsidianGraphNode) => {
    closeOverlayDrawers();
    if (node.exists) {
      void openNote(node.id);
    } else {
      const targetName = node.id.replace(/^unresolved:/, '');
      void handleNavigateWikiLink(targetName);
    }
  };

  // Render recursive file tree
  const renderTreeNodes = (nodes: readonly ObsidianTreeNode[], depth = 0): React.ReactNode => {
    return nodes.map((node) => {
      if (node.type === 'folder') {
        const isOpen = expandedFolders.has(node.path);
        const actionsOpen = mobile && touchActionPath === node.path;
        return (
          <div key={node.path} className="obs-tree-branch">
            <div
              className={`obs-tree-row is-folder${actionsOpen ? ' has-touch-actions' : ''}`}
              style={{ paddingLeft: `${10 + depth * 14}px` }}
              onClick={() =>
                setExpandedFolders((prev) => {
                  const next = new Set(prev);
                  if (next.has(node.path)) next.delete(node.path);
                  else next.add(node.path);
                  return next;
                })
              }
            >
              <span className="obs-tree-chevron" aria-hidden="true">
                {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </span>
              {isOpen ? (
                <FolderOpen size={14} className="obs-tree-icon is-folder" aria-hidden="true" />
              ) : (
                <Folder size={14} className="obs-tree-icon is-folder" aria-hidden="true" />
              )}
              <span className="obs-tree-label">{node.name}</span>
              {mobile && (
                <button
                  type="button"
                  className={`obs-tree-touch-more${actionsOpen ? ' is-open' : ''}`}
                  aria-label={`操作文件夹 ${node.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setTouchActionPath((prev) => (prev === node.path ? null : node.path));
                  }}
                >
                  <MoreHorizontal size={14} />
                </button>
              )}
              <span
                className={`obs-tree-row-actions${actionsOpen ? ' is-visible' : ''}`}
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  title="在此文件夹新建笔记"
                  onClick={() => {
                    setTouchActionPath(null);
                    setDialog({ kind: 'new-note', folder: node.path, value: '' });
                  }}
                >
                  <FilePlus2 size={13} />
                </button>
                <button
                  type="button"
                  title="重命名文件夹"
                  onClick={() => {
                    setTouchActionPath(null);
                    setDialog({
                      kind: 'rename',
                      oldPath: node.path,
                      isFolder: true,
                      value: node.path,
                      updateLinks: false
                    });
                  }}
                >
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  title="删除文件夹"
                  onClick={() => {
                    setTouchActionPath(null);
                    setDialog({
                      kind: 'delete',
                      targetPath: node.path,
                      name: node.name,
                      isFolder: true,
                      permanent: !useVaultTrash
                    });
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </span>
            </div>
            {isOpen && node.children && node.children.length > 0 && (
              <div className="obs-tree-children">{renderTreeNodes(node.children, depth + 1)}</div>
            )}
          </div>
        );
      }

      const effectiveKind = node.fileKind ?? classifyObsidianFile(node.path).kind;
      const isMd = effectiveKind === 'markdown';
      const isActive = isMd ? activeNotePath === node.path : activeFilePath === node.path;
      const isDirty = isMd ? Boolean(drafts[node.path]?.dirty) : false;
      const displayName = isMd ? node.name.replace(/\.(?:md|markdown)$/i, '') : node.name;
      const actionsOpen = mobile && touchActionPath === node.path;

      return (
        <div
          key={node.path}
          className={`obs-tree-row is-file${isActive ? ' is-active' : ''}${actionsOpen ? ' has-touch-actions' : ''}`}
          style={{ paddingLeft: `${24 + depth * 14}px` }}
          onClick={() => (isMd ? void openNote(node.path) : void openFile(node.path))}
          title={node.path}
        >
          {renderObsidianFileIcon(effectiveKind, node.extension, 13.5, 'obs-tree-icon')}
          <span className="obs-tree-label">{displayName}</span>
          {!isMd && (
            <span className="obs-tree-ext-badge">{getObsidianExtensionBadge(node.name)}</span>
          )}
          {isDirty && <span className="obs-dirty-dot" title="未保存更改" />}
          {mobile && (
            <button
              type="button"
              className={`obs-tree-touch-more${actionsOpen ? ' is-open' : ''}`}
              aria-label={`操作${isMd ? '笔记' : '文件'} ${displayName}`}
              onClick={(e) => {
                e.stopPropagation();
                setTouchActionPath((prev) => (prev === node.path ? null : node.path));
              }}
            >
              <MoreHorizontal size={14} />
            </button>
          )}
          <span
            className={`obs-tree-row-actions${actionsOpen ? ' is-visible' : ''}`}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              title={isMd ? '重命名笔记' : '重命名文件'}
              onClick={() => {
                setTouchActionPath(null);
                setDialog({
                  kind: 'rename',
                  oldPath: node.path,
                  isFolder: false,
                  value: node.path,
                  updateLinks: true
                });
              }}
            >
              <Pencil size={13} />
            </button>
            <button
              type="button"
              title={isMd ? '删除笔记' : '删除文件'}
              onClick={() => {
                setTouchActionPath(null);
                setDialog({
                  kind: 'delete',
                  targetPath: node.path,
                  name: displayName,
                  isFolder: false,
                  permanent: !useVaultTrash
                });
              }}
            >
              <Trash2 size={13} />
            </button>
          </span>
        </div>
      );
    });
  };

  const newNoteButton = (
    <button
      type="button"
      className="obs-tab-new"
      title="新建笔记"
      onClick={() =>
        setDialog({
          kind: 'new-note',
          folder: activeDraft?.detail.folder ?? '',
          value: ''
        })
      }
    >
      <Plus size={14} />
    </button>
  );

  const saveButton = activeDraft && (
    <button
      type="button"
      className={`obs-save-btn${activeDraft.dirty ? ' is-dirty' : ''}`}
      disabled={activeDraft.saving}
      title="保存回本机 Vault (⌘S)"
      onClick={handleManualSave}
    >
      {activeDraft.saving ? (
        <Loader2 size={13} className="cz-spin" />
      ) : activeDraft.dirty ? (
        <Save size={13} />
      ) : (
        <Check size={13} />
      )}
      <span>
        {activeDraft.saving ? '保存中' : activeDraft.dirty ? '保存' : '已保存'}
      </span>
    </button>
  );

  const askButton = activeDraft && onAskInChat && (
    <button
      type="button"
      className={mobile ? undefined : 'obs-jarvis-btn'}
      title="将当前笔记（或选中段落）带入贾维斯对话"
      onClick={() => {
        setMoreOpen(false);
        handleAskJarvis();
      }}
    >
      <Sparkles size={13} />
      <span>带入对话</span>
    </button>
  );

  const aiActions = variant !== 'drawer' && (
    <PluginAiActionBar
      plugin={plugin}
      variant="toolbar"
      onTriggerQuickPrompt={onTriggerQuickPrompt && ((payload) => {
        setMoreOpen(false);
        onTriggerQuickPrompt(payload);
      })}
    />
  );

  // Empty Vault Onboarding View
  if (!vaultLoading && vaults.length === 0) {
    return (
      <section className="obs-empty-onboarding" aria-label="接入 Obsidian 知识库">
        {aiActions && <div className="obs-empty-topbar">{aiActions}</div>}
        <div className="obs-empty-stage">
        <div className="obs-empty-card">
          <div className="obs-empty-icon">
            <Gem size={28} />
          </div>
          <h2>接入你的本机 Obsidian 知识库</h2>
          <p>
            直连本地 Markdown 文件夹或 Obsidian Vault，提供文件树管理、全量 Markdown 样式、CodeMirror 6 实时预览编辑、双向链接、大纲反链与关系图谱。
          </p>

          {candidates.length > 0 && (
            <div className="obs-candidate-list">
              <div className="obs-candidate-label">已在本机自动发现 Obsidian 仓库，一键接入：</div>
              {candidates.map((cand) => (
                <div key={cand.id} className="obs-candidate-row">
                  <div>
                    <strong>{cand.name}</strong>
                    <span className="cz-mono-num">{cand.displayPath}</span>
                  </div>
                  <button
                    type="button"
                    className="cz-btn is-primary cz-btn-compact"
                    onClick={async () => {
                      try {
                        const connected = await connectObsidianVault(cand.absPath);
                        showToast(`已接入仓库「${connected.name}」`);
                        await loadVaults();
                        setActiveVaultId(connected.id);
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : '接入失败', 'error');
                      }
                    }}
                  >
                    一键接入
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="obs-empty-actions">
            <button
              type="button"
              className="cz-btn is-primary"
              onClick={() => setDialog({ kind: 'connect-vault', value: '' })}
            >
              <FolderPlus size={15} />
              <span>手动添加本地 Vault 路径</span>
            </button>
            {onOpenConnectors && (
              <button
                type="button"
                className="cz-btn"
                onClick={() => onOpenConnectors('local-docs')}
              >
                前往数据源向导配置 →
              </button>
            )}
          </div>
        </div>
        </div>

        {dialog && dialog.kind === 'connect-vault' && (
          <div className="obs-modal-backdrop" onClick={() => setDialog(null)}>
            <form className="obs-modal" onClick={(e) => e.stopPropagation()} onSubmit={handleDialogSubmit}>
              <h3>连接本地 Obsidian 仓库</h3>
              <p className="cz-muted-text">输入本机 Vault 文件夹绝对路径（支持 ~ 开头，如 ~/Documents/MyVault）</p>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="text"
                  autoFocus
                  className="cz-input"
                  style={{ flex: 1, minWidth: 0 }}
                  placeholder="/Users/you/Documents/ObsidianVault"
                  value={dialog.value}
                  onChange={(e) => setDialog({ ...dialog, value: e.target.value })}
                />
                {isTauriDesktop() && (
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    onClick={async () => {
                      const picked = await pickDesktopFolder('选择本地 Obsidian 仓库目录');
                      if (picked) {
                        setDialog({ kind: 'connect-vault', value: picked });
                      }
                    }}
                  >
                    <FolderOpen size={14} aria-hidden="true" />
                    <span>选择文件夹</span>
                  </button>
                )}
              </div>
              <div className="obs-modal-actions">
                <button type="button" className="cz-btn" onClick={() => setDialog(null)}>取消</button>
                <button type="submit" className="cz-btn is-primary">连接仓库</button>
              </div>
            </form>
          </div>
        )}
      </section>
    );
  }

  return (
    <section
      className={`obs-shell${hasOverlayDrawer ? ' has-overlay-drawer' : ''}`}
      aria-label="Obsidian 笔记工作区"
    >
      {/* Dimmed Backdrop Scrim for Mobile & Narrow-Tablet Drawers */}
      {hasOverlayDrawer && (
        <div
          className="obs-drawer-scrim"
          aria-hidden="true"
          onClick={closeOverlayDrawers}
        />
      )}

      {/* Left Sidebar: Vault Switcher + File Tree / Search / Tags */}
      {leftOpen && (
        <aside className="obs-sidebar-left" aria-label="仓库导航栏">
          <div className="obs-vault-header" ref={vaultMenuRef}>
            <div className="obs-vault-header-row">
              <button
                type="button"
                className="obs-vault-switcher-btn"
                onClick={() => setVaultMenuOpen((v) => !v)}
                title={activeVault?.displayPath}
              >
                <span className="obs-vault-badge-icon">
                  <Gem size={14} />
                </span>
                <span className="obs-vault-name-wrap">
                  <strong>{activeVault?.name ?? '加载中…'}</strong>
                  <small className="cz-mono-num">
                    {activeVault
                      ? nonMarkdownCount > 0
                        ? `${activeVault.noteCount} 篇笔记 · ${nonMarkdownCount} 个文件`
                        : `${activeVault.noteCount} 篇笔记`
                      : ''}
                  </small>
                </span>
                <ChevronDown size={14} />
              </button>
              {mobile && (
                <button
                  type="button"
                  className="obs-drawer-close-btn"
                  aria-label="收起文件栏"
                  onClick={closeOverlayDrawers}
                >
                  <X size={16} />
                </button>
              )}
            </div>

            {vaultMenuOpen && (
              <div className="obs-vault-popover" role="menu">
                <div className="obs-vault-popover-title">已连接的知识库 ({vaults.length})</div>
                {vaults.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    className={`obs-vault-option${v.id === activeVault?.id ? ' is-active' : ''}`}
                    onClick={() => {
                      setActiveVaultId(v.id);
                      setVaultMenuOpen(false);
                    }}
                  >
                    <div className="obs-vault-option-main">
                      <span>{v.name}</span>
                      {v.isObsidian && <em className="obs-pill-tag">Obsidian</em>}
                    </div>
                    <small className="cz-mono-num">{v.displayPath}</small>
                  </button>
                ))}

                {candidates.length > 0 && (
                  <>
                    <div className="obs-vault-popover-divider" />
                    <div className="obs-vault-popover-title">本机发现的其他仓库</div>
                    {candidates.map((cand) => (
                      <button
                        key={cand.id}
                        type="button"
                        className="obs-vault-option is-candidate"
                        onClick={async () => {
                          setVaultMenuOpen(false);
                          try {
                            const connected = await connectObsidianVault(cand.absPath);
                            showToast(`已接入仓库「${connected.name}」`);
                            await loadVaults();
                            setActiveVaultId(connected.id);
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : '接入失败', 'error');
                          }
                        }}
                      >
                        <div className="obs-vault-option-main">
                          <span>+ {cand.name}</span>
                          <small>{cand.noteCount} 篇</small>
                        </div>
                        <small className="cz-mono-num">{cand.displayPath}</small>
                      </button>
                    ))}
                  </>
                )}

                <div className="obs-vault-popover-divider" />
                <button
                  type="button"
                  className="obs-vault-add-btn"
                  onClick={() => {
                    setVaultMenuOpen(false);
                    setDialog({ kind: 'connect-vault', value: '' });
                  }}
                >
                  <FolderPlus size={14} />
                  <span>添加其他本地目录 / Vault…</span>
                </button>
                {onOpenPluginManager && (
                  <button
                    type="button"
                    className="obs-vault-add-btn"
                    onClick={() => {
                      setVaultMenuOpen(false);
                      closeOverlayDrawers();
                      onOpenPluginManager();
                    }}
                  >
                    <Settings2 size={14} />
                    <span>Obsidian 插件设置</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Left panel mode switcher + quick tools */}
          <div className="obs-left-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === 'files'}
              className={leftTab === 'files' ? 'is-active' : ''}
              onClick={() => setLeftTab('files')}
              title="文件列表"
            >
              <Folder size={14} />
              <span>文件</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === 'search'}
              className={leftTab === 'search' ? 'is-active' : ''}
              onClick={() => setLeftTab('search')}
              title="全库搜索 (⌘⇧F)"
            >
              <Search size={14} />
              <span>搜索</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={leftTab === 'tags'}
              className={leftTab === 'tags' ? 'is-active' : ''}
              onClick={() => setLeftTab('tags')}
              title="标签索引"
            >
              <Tag size={14} />
              <span>标签</span>
            </button>
          </div>

          {leftTab === 'files' && (
            <>
              <div className="obs-left-actions">
                <button
                  type="button"
                  title="新建笔记"
                  onClick={() => setDialog({ kind: 'new-note', folder: '', value: '' })}
                >
                  <FilePlus2 size={14} />
                  {mobile && <span>新建笔记</span>}
                </button>
                <button
                  type="button"
                  title="新建文件夹"
                  aria-label="新建文件夹"
                  onClick={() => setDialog({ kind: 'new-folder', folder: '', value: '' })}
                >
                  <FolderPlus size={14} />
                  {mobile && <span>文件夹</span>}
                </button>
                {!mobile && (
                  <>
                    <button
                      type="button"
                      title="快速切换笔记 (⌘O)"
                      onClick={() => {
                        setSwitcherQuery('');
                        setSwitcherIndex(0);
                        setSwitcherOpen(true);
                      }}
                    >
                      <Search size={14} />
                    </button>
                    <button
                      type="button"
                      title="打开全局关系图谱"
                      className={activeTab?.kind === 'graph' ? 'is-active' : ''}
                      onClick={openGlobalGraphTab}
                    >
                      <Network size={14} />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  title={expandedFolders.size > 0 ? '全部折叠' : '全部展开'}
                  onClick={() => {
                    if (expandedFolders.size > 0) setExpandedFolders(new Set());
                    else setExpandedFolders(new Set(collectAllFolderPaths(tree)));
                  }}
                >
                  <ListTree size={14} />
                </button>
                <button
                  type="button"
                  title="刷新本地目录"
                  onClick={() => activeVault && void loadVaultTree(activeVault.id, true)}
                >
                  <RefreshCw size={13.5} className={treeLoading ? 'cz-spin' : undefined} />
                </button>
              </div>

              <div className="obs-tree-scroll" role="tree" aria-label="仓库文件树">
                {treeLoading && tree.length === 0 ? (
                  <div className="obs-sidebar-empty">正在读取仓库目录…</div>
                ) : tree.length === 0 ? (
                  <div className="obs-sidebar-empty">
                    <p>当前仓库还没有 Markdown 笔记</p>
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact is-primary"
                      onClick={() => setDialog({ kind: 'new-note', folder: '', value: '欢迎使用' })}
                    >
                      新建第一篇笔记
                    </button>
                  </div>
                ) : (
                  renderTreeNodes(tree)
                )}
              </div>
            </>
          )}

          {leftTab === 'search' && (
            <div className="obs-search-pane">
              <div className="obs-search-input-wrap">
                <Search size={14} aria-hidden="true" />
                <input
                  type="search"
                  autoFocus
                  placeholder="搜索标题或正文关键词…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {(searchQuery || searchTag) && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => {
                      setSearchQuery('');
                      setSearchTag(null);
                    }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              {searchTag && (
                <div className="obs-active-tag-chip">
                  <span>标签：#{searchTag}</span>
                  <button type="button" onClick={() => setSearchTag(null)}>
                    <X size={12} />
                  </button>
                </div>
              )}

              <div className="obs-search-results">
                {searching ? (
                  <div className="obs-sidebar-empty">检索中…</div>
                ) : !searchQuery.trim() && !searchTag ? (
                  <div className="obs-sidebar-empty">输入关键词，或点选标签进行全库检索。</div>
                ) : searchHits.length === 0 ? (
                  <div className="obs-sidebar-empty">未找到匹配笔记</div>
                ) : (
                  searchHits.map((hit) => (
                    <div key={hit.path} className="obs-search-hit-card">
                      <button
                        type="button"
                        className="obs-search-hit-title"
                        onClick={() => void openNote(hit.path, { line: hit.matches[0]?.line })}
                      >
                        <strong>{hit.title}</strong>
                        <small>{hit.folder || '根目录'}</small>
                      </button>
                      {hit.matches.map((m, idx) => (
                        <button
                          key={`${hit.path}-${m.line}-${idx}`}
                          type="button"
                          className="obs-search-hit-line"
                          onClick={() => void openNote(hit.path, { line: m.line })}
                        >
                          <span className="cz-mono-num">L{m.line}</span>
                          <span>{m.text}</span>
                        </button>
                      ))}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {leftTab === 'tags' && (
            <div className="obs-tags-pane">
              {tags.length === 0 ? (
                <div className="obs-sidebar-empty">仓库中暂无 #标签</div>
              ) : (
                tags.map((item) => (
                  <button
                    key={item.tag}
                    type="button"
                    className={`obs-tag-row${searchTag === item.tag ? ' is-active' : ''}`}
                    onClick={() => handleFilterByTag(item.tag)}
                  >
                    <span className="obs-tag-name">
                      <Hash size={12.5} />
                      {item.tag}
                    </span>
                    <span className="obs-tag-count cz-mono-num">{item.count}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </aside>
      )}

      {/* Center Stage: Tabs + Header + Toolbar + Editor/Reader/Graph + Status Bar */}
      <div className="obs-main">
        {/* Multi-Tab Strip */}
        <div className="obs-tabbar">
          <button
            type="button"
            className={`obs-icon-btn${leftOpen ? ' is-active' : ''}`}
            title={leftOpen ? '收起左侧文件栏' : '展开左侧文件栏'}
            onClick={() => setLeftOpen(!leftOpen)}
          >
            <PanelLeft size={15} />
          </button>

          <div ref={tabsStripRef} className="obs-tabs-strip" role="tablist" aria-label="已打开的笔记标签页">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTabId;
              const isDirty = tab.kind === 'note' && tab.path ? Boolean(drafts[tab.path]?.dirty) : false;
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={isActive}
                  className={`obs-tab${isActive ? ' is-active' : ''}`}
                  onClick={() => {
                    setActiveTabId(tab.id);
                    if (tab.kind === 'note' && tab.path && !drafts[tab.path]) {
                      void openNote(tab.path);
                    } else if (tab.kind === 'file' && tab.path && !fileDetails[tab.path]) {
                      void openFile(tab.path);
                    }
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1) closeTab(tab.id);
                  }}
                >
                  {tab.kind === 'graph' ? (
                    <Network size={13} aria-hidden="true" />
                  ) : tab.kind === 'file' ? (
                    renderObsidianFileIcon(tab.fileKind, tab.extension, 13, 'obs-tab-file-icon')
                  ) : (
                    <FileText size={13} aria-hidden="true" />
                  )}
                  <span className="obs-tab-title">{tab.title}</span>
                  {isDirty && <span className="obs-dirty-dot" title="未保存" />}
                  <button
                    type="button"
                    className="obs-tab-close"
                    aria-label={`关闭 ${tab.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.id);
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}

            {!mobile && newNoteButton}
          </div>

          <div className="obs-tabbar-right">
            {mobile && newNoteButton}
            {!mobile && (
              <>
                {aiActions}
                <button
                  type="button"
                  className={`obs-icon-btn${activeTab?.kind === 'graph' ? ' is-active' : ''}`}
                  title="关系图谱（Graph View）"
                  onClick={openGlobalGraphTab}
                >
                  <Network size={15} />
                </button>
              </>
            )}
            <button
              type="button"
              className="obs-icon-btn"
              title="快速切换笔记 (⌘O)"
              onClick={() => {
                setSwitcherQuery('');
                setSwitcherIndex(0);
                setSwitcherOpen(true);
              }}
            >
              <Search size={15} />
            </button>
            {mobile ? (
              <div ref={moreRef}>
                <button
                  type="button"
                  className="obs-icon-btn"
                  aria-label="更多操作"
                  aria-expanded={moreOpen}
                  onClick={() => {
                    closeOverlayDrawers();
                    setMoreOpen((open) => !open);
                  }}
                >
                  <MoreHorizontal size={20} />
                </button>
                {moreOpen && (
                  <div className="obs-mobile-more" role="group" aria-label="更多操作">
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        setRightOpen(true);
                      }}
                    >
                      <PanelRight size={17} />大纲与反向链接
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMoreOpen(false);
                        openGlobalGraphTab();
                      }}
                    >
                      <Network size={17} />关系图谱
                    </button>
                    {askButton}
                    {aiActions}
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                className={`obs-icon-btn${rightOpen ? ' is-active' : ''}`}
                title={rightOpen ? '收起右侧大纲与反链栏' : '展开右侧大纲与反链栏'}
                onClick={() => setRightOpen(!rightOpen)}
              >
                <PanelRight size={15} />
              </button>
            )}
          </div>
        </div>

        {errorBanner && (
          <div className="obs-banner is-error" role="alert">
            <span>{errorBanner}</span>
            <button type="button" onClick={() => setErrorBanner(null)}>
              <X size={14} />
            </button>
          </div>
        )}

        {/* Active Graph Tab */}
        {activeTab?.kind === 'graph' ? (
          <div className="obs-stage-body is-graph">
            <ObsidianGraphView
              data={globalGraph}
              loading={graphLoading}
              activePath={activeNotePath}
              variant="global"
              onSelectNode={handleSelectGraphNode}
              onRefresh={() => void refreshGlobalGraph()}
            />
          </div>
        ) : activeNotePath && activeDraft ? (
          <>
            {/* Note View Header */}
            <div className="obs-note-header obs-document-header">
              <div className="obs-note-breadcrumb">
                {activeDraft.detail.folder && (
                  <span className="obs-breadcrumb-folder">{activeDraft.detail.folder} /</span>
                )}
                {editingTitle !== null ? (
                  <input
                    type="text"
                    className="obs-inline-title-input"
                    autoFocus
                    value={editingTitle}
                    onChange={(e) => setEditingTitle(e.target.value)}
                    onBlur={() => void commitInlineTitleRename()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void commitInlineTitleRename();
                      if (e.key === 'Escape') setEditingTitle(null);
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="obs-note-title-btn"
                    title="点击重命名笔记（自动同步更新双链）"
                    onClick={() => setEditingTitle(activeDraft.detail.title)}
                  >
                    {activeDraft.detail.title}
                  </button>
                )}
              </div>

              <div className="obs-note-controls">
                {mobile ? (
                  <>
                    <div className="obs-mobile-mode">
                      <select
                        aria-label="编辑与阅读视图切换"
                        value={viewMode}
                        onChange={(e) => setViewMode(e.target.value as ViewMode)}
                      >
                        {NOTE_MODES.map(({ id, label }) => (
                          <option key={id} value={id}>{label}</option>
                        ))}
                      </select>
                      <ChevronDown size={14} aria-hidden="true" />
                    </div>
                    {viewMode !== 'reading' && (
                      <button
                        type="button"
                        className="obs-icon-btn"
                        aria-label="格式工具"
                        aria-expanded={formatOpen}
                        onClick={() => setFormatOpen((open) => !open)}
                      >
                        <Type size={18} />
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <div className="obs-mode-switch" role="tablist" aria-label="编辑与阅读视图切换">
                      {NOTE_MODES.map(({ id, label, icon: Icon, title }) => (
                        <button
                          key={id}
                          type="button"
                          role="tab"
                          aria-selected={viewMode === id}
                          className={viewMode === id ? 'is-active' : ''}
                          title={title}
                          onClick={() => setViewMode(id)}
                        >
                          <Icon size={13} />
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                    {saveButton}
                    {askButton}
                  </>
                )}
              </div>
            </div>

            {/* External Modification Conflict Banner */}
            {activeDraft.conflict && (
              <div className="obs-conflict-banner" role="alert">
                <div className="obs-conflict-copy">
                  <AlertTriangle size={16} />
                  <div>
                    <strong>检测到外部修改冲突</strong>
                    <p>{activeDraft.conflict.message}</p>
                  </div>
                </div>
                <div className="obs-conflict-actions">
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    onClick={() => void openNote(activeNotePath, { forceReload: true })}
                  >
                    载入磁盘最新版
                  </button>
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact is-primary"
                    onClick={() =>
                      void persistNote(activeNotePath, activeDraft.draftContent, { force: true })
                    }
                  >
                    覆盖保存我的版本
                  </button>
                </div>
              </div>
            )}

            {/* Formatting Toolbar (shown in Live Preview, Source & Split modes) */}
            {viewMode !== 'reading' && (!mobile || formatOpen) && (
              <div className="obs-format-bar" role="toolbar" aria-label="Markdown 格式工具栏">
                {(
                  [
                    ['h1', Heading1, '一级标题'],
                    ['h2', Heading2, '二级标题'],
                    ['h3', Heading3, '三级标题'],
                    ['bold', Bold, '加粗 (⌘B)'],
                    ['italic', Italic, '斜体 (⌘I)'],
                    ['strike', Strikethrough, '删除线'],
                    ['highlight', Highlighter, '高亮 ==文本=='],
                    ['inline-code', Code, '行内代码'],
                    ['code-block', FileCode2, '代码块'],
                    ['task', ListChecks, '任务清单 (⌘L)'],
                    ['bullet', List, '无序列表'],
                    ['quote', Quote, '引用'],
                    ['callout', MessageSquareQuote, 'Obsidian Callout 提示框'],
                    ['table', Table2, '插入表格'],
                    ['math', Sigma, 'KaTeX 数学公式'],
                    ['mermaid', Workflow, 'Mermaid 流程图'],
                    ['wikilink', Link2, '插入 [[双链笔记]]']
                  ] as Array<[ObsidianFormatAction, React.ComponentType<{ size?: number }>, string]>
                ).map(([action, Icon, tip]) => (
                  <button
                    key={action}
                    type="button"
                    className="obs-fmt-btn"
                    title={tip}
                    onClick={() => editorRef.current?.applyFormat(action)}
                  >
                    <Icon size={14} />
                  </button>
                ))}
                <button
                  type="button"
                  className="obs-fmt-btn"
                  title="插入本地图片（也支持直接粘贴截图或拖入图片）"
                  onClick={() => imageInputRef.current?.click()}
                >
                  <ImagePlus size={14} />
                </button>
                <input
                  ref={imageInputRef}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    const embed = await handleUploadImageFile(file);
                    if (embed) editorRef.current?.insertText(`${embed}\n`);
                  }}
                />
              </div>
            )}

            {/* Main Note Scroll Area */}
            <div className={`obs-stage-body is-${viewMode}`}>
              <div className="obs-note-column" ref={viewMode === 'reading' ? readingScrollRef : undefined}>
                {/* Obsidian Properties (YAML Frontmatter) Collapsible Panel */}
                {(activeDraft.detail.frontmatter.length > 0 || propsExpanded) && (
                  <div className="obs-properties-panel">
                    <button
                      type="button"
                      className="obs-properties-toggle"
                      onClick={() => setPropsExpanded((v) => !v)}
                    >
                      {propsExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span>笔记属性（Properties）</span>
                      <small className="cz-mono-num">{activeDraft.detail.frontmatter.length}</small>
                    </button>

                    {propsExpanded && (
                      <div className="obs-properties-body">
                        {activeDraft.detail.frontmatter.map((prop) => (
                          <div key={prop.key} className="obs-prop-row">
                            <span className="obs-prop-key">{prop.key}</span>
                            <div className="obs-prop-val">
                              {Array.isArray(prop.value) ? (
                                prop.value.map((item) => (
                                  <span
                                    key={item}
                                    className={`obs-prop-chip${
                                      prop.key.toLowerCase() === 'tags' ? ' is-tag' : ''
                                    }`}
                                    onClick={() => {
                                      if (prop.key.toLowerCase() === 'tags') {
                                        handleFilterByTag(item.replace(/^#/, ''));
                                      }
                                    }}
                                  >
                                    {prop.key.toLowerCase() === 'tags' ? `#${item.replace(/^#/, '')}` : item}
                                  </span>
                                ))
                              ) : (
                                <span>{String(prop.value ?? '')}</span>
                              )}
                            </div>
                            <button
                              type="button"
                              className="obs-prop-del"
                              title={`删除属性 ${prop.key}`}
                              onClick={() => handleRemoveProperty(prop.key)}
                            >
                              <X size={12} />
                            </button>
                          </div>
                        ))}

                        {addingProp ? (
                          <form className="obs-prop-add-form" onSubmit={handleAddProperty}>
                            <input
                              type="text"
                              placeholder="属性名（如 tags / status）"
                              value={newPropKey}
                              onChange={(e) => setNewPropKey(e.target.value)}
                              autoFocus
                            />
                            <input
                              type="text"
                              placeholder="属性值（多标签用逗号分隔）"
                              value={newPropValue}
                              onChange={(e) => setNewPropValue(e.target.value)}
                            />
                            <button type="submit" className="cz-btn cz-btn-compact is-primary">
                              添加
                            </button>
                            <button
                              type="button"
                              className="cz-btn cz-btn-compact"
                              onClick={() => setAddingProp(false)}
                            >
                              取消
                            </button>
                          </form>
                        ) : (
                          <button
                            type="button"
                            className="obs-prop-add-trigger"
                            onClick={() => setAddingProp(true)}
                          >
                            <Plus size={12} />
                            <span>添加属性</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {activeDraft.detail.frontmatter.length === 0 && !propsExpanded && (
                  <div className="obs-properties-mini-trigger">
                    <button
                      type="button"
                      onClick={() => {
                        setPropsExpanded(true);
                        setAddingProp(true);
                      }}
                    >
                      <Plus size={12} />
                      <span>添加笔记属性</span>
                    </button>
                  </div>
                )}

                {viewMode === 'reading' ? (
                  <ObsidianMarkdownRenderer
                    vaultId={activeVault!.id}
                    notePath={activeNotePath}
                    content={activeDraft.draftContent}
                    existingNoteSet={existingNoteSet}
                    onNavigateWikiLink={(t, h) => void handleNavigateWikiLink(t, h)}
                    onClickTag={handleFilterByTag}
                    onToggleTaskCheckbox={handleToggleReadingTask}
                    onPreviewImage={(src, alt) => setLightbox({ src, alt })}
                  />
                ) : (
                  <ObsidianEditor
                    ref={editorRef}
                    vaultId={activeVault!.id}
                    notePath={activeNotePath}
                    value={activeDraft.draftContent}
                    mode={viewMode === 'source' ? 'source' : 'live-preview'}
                    allNotes={allNotes}
                    allTags={tags}
                    onChange={handleContentChange}
                    onSaveShortcut={handleManualSave}
                    onToggleReadingShortcut={() =>
                      setViewMode((prev) => (prev === 'reading' ? 'live-preview' : 'reading'))
                    }
                    onOpenWikiLink={(t, h) => void handleNavigateWikiLink(t, h)}
                    onUploadImageFile={handleUploadImageFile}
                  />
                )}
              </div>

              {viewMode === 'split' && (
                <div className="obs-split-preview" ref={readingScrollRef}>
                  <ObsidianMarkdownRenderer
                    vaultId={activeVault!.id}
                    notePath={activeNotePath}
                    content={activeDraft.draftContent}
                    existingNoteSet={existingNoteSet}
                    onNavigateWikiLink={(t, h) => void handleNavigateWikiLink(t, h)}
                    onClickTag={handleFilterByTag}
                    onToggleTaskCheckbox={handleToggleReadingTask}
                    onPreviewImage={(src, alt) => setLightbox({ src, alt })}
                  />
                </div>
              )}
            </div>

            {/* Bottom Obsidian Status Bar */}
            <footer className="obs-statusbar obs-document-status">
              <div className="obs-status-left">
                <span className="cz-mono-num">{activeDraft.detail.wordCount} 词</span>
                <span className="obs-status-sep">·</span>
                <span className="cz-mono-num">{activeDraft.detail.charCount} 字</span>
                <span className="obs-status-sep">·</span>
                <button
                  type="button"
                  className="obs-status-link"
                  onClick={() => {
                    setRightOpen(true);
                    setRightTab('links');
                  }}
                >
                  {activeDraft.detail.backlinks.length} 个反向链接
                </button>
              </div>
              <div className="obs-status-right">
                {mobile ? saveButton : (
                  <span className="obs-shortcut-hint">⌘O 快切 · ⌘E 阅读/编辑 · ⌘S 保存</span>
                )}
              </div>
            </footer>
          </>
        ) : activeFilePath && activeFileDetail ? (
          <ObsidianFileViewer
            detail={activeFileDetail}
            onPreviewImage={(src, alt) => setLightbox({ src, alt })}
            onOpenExternally={handleOpenEntryExternally}
            onCopyEmbed={(syntax) => showToast(`已复制引用语法 ${syntax}`)}
            onAskInChat={onAskInChat ? handleAskJarvisForFile : undefined}
            onOpenBacklinks={() => {
              setRightOpen(true);
              setRightTab('links');
            }}
            onNavigateVaultFile={(fileTarget) => void handleNavigateWikiLink(fileTarget)}
          />
        ) : (
          <div className="obs-stage-empty">
            {noteLoading || fileLoading ? (
              <>
                <Loader2 size={20} className="cz-spin" />
                <span>{fileLoading ? '正在加载文件预览…' : '正在加载笔记…'}</span>
              </>
            ) : (
              <>
                <Gem size={28} />
                <h3>选择或新建一篇笔记</h3>
                <p>按 ⌘O 快速搜索并跳转，或从左侧文件树点开你的 Obsidian 笔记。</p>
                <div className="obs-stage-empty-actions">
                  <button
                    type="button"
                    className="cz-btn is-primary"
                    onClick={() => setDialog({ kind: 'new-note', folder: '', value: '' })}
                  >
                    <FilePlus2 size={15} />
                    <span>新建笔记</span>
                  </button>
                  <button
                    type="button"
                    className="cz-btn"
                    onClick={openGlobalGraphTab}
                  >
                    <Network size={15} />
                    <span>查看关系图谱</span>
                  </button>
                </div>

                {recentNotes.length > 0 && (
                  <div className="obs-recent-grid">
                    {recentNotes.slice(0, 6).map((note) => (
                      <button
                        key={note.path}
                        type="button"
                        className="obs-recent-tile"
                        onClick={() => void openNote(note.path)}
                      >
                        <strong>{note.title}</strong>
                        <small>{note.folder || '根目录'}</small>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Right Inspector Sidebar: Outline / Backlinks & Outgoing / Local Graph */}
      {rightOpen && (
        <aside className="obs-sidebar-right" aria-label="笔记大纲与双链侧栏">
          <div className="obs-right-head-row">
            <div className="obs-right-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'outline'}
                className={rightTab === 'outline' ? 'is-active' : ''}
                onClick={() => setRightTab('outline')}
              >
                <ListTree size={13.5} />
                <span>大纲</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'links'}
                className={rightTab === 'links' ? 'is-active' : ''}
                onClick={() => setRightTab('links')}
              >
                <GitBranch size={13.5} />
                <span>双链</span>
                {((activeDraft?.detail.backlinks.length ?? 0) > 0 ||
                  (activeFileDetail?.backlinks.length ?? 0) > 0) && (
                  <small className="cz-mono-num">
                    {activeDraft
                      ? activeDraft.detail.backlinks.length
                      : (activeFileDetail?.backlinks.length ?? 0)}
                  </small>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'local-graph'}
                className={rightTab === 'local-graph' ? 'is-active' : ''}
                onClick={() => setRightTab('local-graph')}
              >
                <Network size={13.5} />
                <span>图谱</span>
              </button>
            </div>
            {(mobile || narrow) && (
              <button
                type="button"
                className="obs-drawer-close-btn"
                aria-label="收起右侧大纲栏"
                onClick={closeOverlayDrawers}
              >
                <X size={16} />
              </button>
            )}
          </div>

          <div className="obs-right-body">
            {rightTab === 'outline' && (
              <div className="obs-outline-list">
                {activeFileDetail ? (
                  <div className="obs-sidebar-empty">
                    当前正在预览「{activeFileDetail.typeLabel}」，非 Markdown 文档无标题大纲
                  </div>
                ) : !activeDraft || activeDraft.detail.headings.length === 0 ? (
                  <div className="obs-sidebar-empty">当前笔记暂无标题大纲（使用 # 创建标题）</div>
                ) : (
                  activeDraft.detail.headings.map((h, idx) => (
                    <button
                      key={`${h.slug}-${idx}`}
                      type="button"
                      className={`obs-outline-item is-l${h.level}`}
                      style={{ paddingLeft: `${8 + (h.level - 1) * 12}px` }}
                      onClick={() => handleOutlineClick(h)}
                    >
                      {h.text}
                    </button>
                  ))
                )}
              </div>
            )}

            {rightTab === 'links' && (() => {
              const activeBacklinks = activeDraft
                ? activeDraft.detail.backlinks
                : (activeFileDetail?.backlinks ?? []);
              return (
                <div className="obs-links-pane">
                  <section className="obs-links-group">
                    <h4>反向链接 ({activeBacklinks.length})</h4>
                    {activeBacklinks.length === 0 ? (
                      <p className="obs-links-empty">
                        {activeFileDetail ? '暂无笔记引用或嵌入此文件' : '暂无其他笔记链接到此文档'}
                      </p>
                    ) : (
                      activeBacklinks.map((bl, idx) => (
                        <button
                          key={`${bl.sourcePath}-${bl.line}-${idx}`}
                          type="button"
                          className="obs-backlink-card"
                          onClick={() => void openNote(bl.sourcePath, { line: bl.line })}
                        >
                          <strong>{bl.sourceTitle}</strong>
                          <span>{bl.excerpt}</span>
                        </button>
                      ))
                    )}
                  </section>

                  {!activeFileDetail && (
                    <section className="obs-links-group">
                      <h4>出链 ({activeDraft?.detail.outgoingLinks.filter((l) => !l.isEmbed).length ?? 0})</h4>
                      {!activeDraft ||
                      activeDraft.detail.outgoingLinks.filter((l) => !l.isEmbed).length === 0 ? (
                        <p className="obs-links-empty">当前笔记尚未引用其他双链笔记</p>
                      ) : (
                        activeDraft.detail.outgoingLinks
                          .filter((l) => !l.isEmbed)
                          .map((lnk, idx) => (
                            <button
                              key={`${lnk.target}-${lnk.line}-${idx}`}
                              type="button"
                              className={`obs-outlink-row${lnk.exists ? '' : ' is-unresolved'}`}
                              onClick={() => void handleNavigateWikiLink(lnk.target, lnk.heading)}
                            >
                              <Link2 size={12.5} />
                              <span>{lnk.alias || lnk.target}</span>
                              {!lnk.exists && <small>待创建</small>}
                            </button>
                          ))
                      )}
                    </section>
                  )}
                </div>
              );
            })()}

            {rightTab === 'local-graph' && (
              <div className="obs-local-graph-wrap">
                <ObsidianGraphView
                  data={localGraph}
                  activePath={activeNotePath}
                  variant="local"
                  onSelectNode={handleSelectGraphNode}
                  onRefresh={() => void refreshLocalGraph()}
                />
                <button
                  type="button"
                  className="cz-btn cz-btn-compact obs-open-global-graph-btn"
                  onClick={openGlobalGraphTab}
                >
                  <Network size={13} />
                  <span>在主窗口打开全局关系图谱</span>
                </button>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Quick Switcher Modal (Cmd+O) */}
      {switcherOpen && (
        <div className="obs-modal-backdrop" onClick={() => setSwitcherOpen(false)}>
          <div
            className="obs-switcher-modal"
            role="dialog"
            aria-modal="true"
            aria-label="快速切换或新建笔记"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="obs-switcher-input-row">
              <Search size={15} />
              <input
                type="text"
                autoFocus
                placeholder="输入笔记标题快速跳转，或输入新名称按回车直接创建…"
                value={switcherQuery}
                onChange={(e) => {
                  setSwitcherQuery(e.target.value);
                  setSwitcherIndex(0);
                }}
                onKeyDown={async (e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setSwitcherIndex((i) => Math.min(i + 1, Math.max(0, switcherMatches.length - 1)));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setSwitcherIndex((i) => Math.max(0, i - 1));
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    const picked = switcherMatches[switcherIndex];
                    if (picked) {
                      setSwitcherOpen(false);
                      if (picked.isMarkdown) void openNote(picked.path);
                      else void openFile(picked.path);
                    } else if (switcherQuery.trim() && activeVault?.id) {
                      const title = switcherQuery.trim();
                      setSwitcherOpen(false);
                      try {
                        const created = await createObsidianNote({
                          vaultId: activeVault.id,
                          path: title
                        });
                        await loadVaultTree(activeVault.id, true);
                        await openNote(created.path, { forceReload: true });
                        showToast(`已新建笔记「${created.title}」`);
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : '新建失败', 'error');
                      }
                    }
                  }
                }}
              />
              {mobile ? (
                <button
                  type="button"
                  className="obs-switcher-cancel"
                  onClick={() => setSwitcherOpen(false)}
                >
                  取消
                </button>
              ) : (
                <kbd>ESC</kbd>
              )}
            </div>

            <div className="obs-switcher-list">
              {switcherMatches.map((item, idx) => (
                <button
                  key={item.path}
                  type="button"
                  className={`obs-switcher-item${idx === switcherIndex ? ' is-selected' : ''}`}
                  onMouseEnter={() => setSwitcherIndex(idx)}
                  onClick={() => {
                    setSwitcherOpen(false);
                    if (item.isMarkdown) void openNote(item.path);
                    else void openFile(item.path);
                  }}
                >
                  {item.isMarkdown ? (
                    <FileText size={14} />
                  ) : (
                    renderObsidianFileIcon(item.fileKind, item.extension, 14, 'obs-switcher-file-icon')
                  )}
                  <div className="obs-switcher-item-text">
                    <strong>{item.title}</strong>
                    <small>{item.folder || '根目录'}</small>
                  </div>
                  {!item.isMarkdown && (
                    <span className="obs-tree-ext-badge" style={{ marginLeft: 'auto' }}>
                      {getObsidianExtensionBadge(item.title)}
                    </span>
                  )}
                </button>
              ))}
              {switcherQuery.trim() &&
                !switcherMatches.some(
                  (m) => m.title.toLowerCase() === switcherQuery.trim().toLowerCase()
                ) && (
                  <button
                    type="button"
                    className="obs-switcher-item is-create"
                    onClick={async () => {
                      if (!activeVault?.id) return;
                      const title = switcherQuery.trim();
                      setSwitcherOpen(false);
                      try {
                        const created = await createObsidianNote({
                          vaultId: activeVault.id,
                          path: title
                        });
                        await loadVaultTree(activeVault.id, true);
                        await openNote(created.path, { forceReload: true });
                        showToast(`已新建笔记「${created.title}」`);
                      } catch (err) {
                        showToast(err instanceof Error ? err.message : '新建失败', 'error');
                      }
                    }}
                  >
                    <FilePlus2 size={14} />
                    <span>新建笔记「{switcherQuery.trim()}」</span>
                  </button>
                )}
            </div>
          </div>
        </div>
      )}

      {/* CRUD Action Dialog (New Note / New Folder / Rename / Delete / Connect Vault) */}
      {dialog && (
        <div className="obs-modal-backdrop" onClick={() => setDialog(null)}>
          <form
            className="obs-modal"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleDialogSubmit}
          >
            {dialog.kind === 'new-note' && (
              <>
                <h3>新建 Obsidian 笔记</h3>
                <p className="cz-muted-text">
                  目录：{dialog.folder || '仓库根目录'}（自动补全 .md 后缀）
                </p>
                <input
                  type="text"
                  autoFocus
                  className="cz-input"
                  placeholder="例如：产品思考 或 2026/周报"
                  value={dialog.value}
                  onChange={(e) => setDialog({ ...dialog, value: e.target.value })}
                />
                <div className="obs-modal-actions">
                  <button type="button" className="cz-btn" onClick={() => setDialog(null)}>取消</button>
                  <button type="submit" className="cz-btn is-primary">创建并打开</button>
                </div>
              </>
            )}

            {dialog.kind === 'new-folder' && (
              <>
                <h3>新建文件夹</h3>
                <p className="cz-muted-text">父目录：{dialog.folder || '仓库根目录'}</p>
                <input
                  type="text"
                  autoFocus
                  className="cz-input"
                  placeholder="例如：04-读书笔记"
                  value={dialog.value}
                  onChange={(e) => setDialog({ ...dialog, value: e.target.value })}
                />
                <div className="obs-modal-actions">
                  <button type="button" className="cz-btn" onClick={() => setDialog(null)}>取消</button>
                  <button type="submit" className="cz-btn is-primary">创建文件夹</button>
                </div>
              </>
            )}

            {dialog.kind === 'rename' && (
              <>
                <h3>
                  重命名
                  {dialog.isFolder
                    ? '文件夹'
                    : isObsidianMarkdownPath(dialog.oldPath)
                      ? '笔记'
                      : '文件'}
                </h3>
                <p className="cz-muted-text">原路径：{dialog.oldPath}</p>
                <input
                  type="text"
                  autoFocus
                  className="cz-input"
                  value={dialog.value}
                  onChange={(e) => setDialog({ ...dialog, value: e.target.value })}
                />
                {!dialog.isFolder && (
                  <label className="obs-modal-check">
                    <input
                      type="checkbox"
                      checked={dialog.updateLinks}
                      onChange={(e) => setDialog({ ...dialog, updateLinks: e.target.checked })}
                    />
                    <span>自动更新仓库内其他笔记指向此文件的 [[双链]] / ![[嵌入]]</span>
                  </label>
                )}
                <div className="obs-modal-actions">
                  <button type="button" className="cz-btn" onClick={() => setDialog(null)}>取消</button>
                  <button type="submit" className="cz-btn is-primary">确认重命名</button>
                </div>
              </>
            )}

            {dialog.kind === 'delete' && (
              <>
                <h3>确认删除「{dialog.name}」？</h3>
                <p className="cz-muted-text">路径：{dialog.targetPath}</p>
                <label className="obs-modal-check">
                  <input
                    type="checkbox"
                    checked={!dialog.permanent}
                    onChange={(e) => setDialog({ ...dialog, permanent: !e.target.checked })}
                  />
                  <span>移至仓库废纸篓（.trash/），与 Obsidian 默认行为一致</span>
                </label>
                <div className="obs-modal-actions">
                  <button type="button" className="cz-btn" onClick={() => setDialog(null)}>取消</button>
                  <button type="submit" className="cz-btn cz-btn-danger">
                    {dialog.permanent ? '永久删除' : '移入废纸篓'}
                  </button>
                </div>
              </>
            )}

            {dialog.kind === 'connect-vault' && (
              <>
                <h3>添加本地 Obsidian Vault / 文档目录</h3>
                <p className="cz-muted-text">
                  输入本机绝对路径（支持 ~ 开头），接入后会自动同步至本地数据源。
                </p>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="text"
                    autoFocus
                    className="cz-input"
                    style={{ flex: 1, minWidth: 0 }}
                    placeholder="/Users/you/Documents/ObsidianVault"
                    value={dialog.value}
                    onChange={(e) => setDialog({ ...dialog, value: e.target.value })}
                  />
                  {isTauriDesktop() && (
                    <button
                      type="button"
                      className="cz-btn cz-btn-compact"
                      onClick={async () => {
                        const picked = await pickDesktopFolder('选择本地 Obsidian 仓库目录');
                        if (picked) {
                          setDialog({ kind: 'connect-vault', value: picked });
                        }
                      }}
                    >
                      <FolderOpen size={14} aria-hidden="true" />
                      <span>选择文件夹</span>
                    </button>
                  )}
                </div>
                <div className="obs-modal-actions">
                  <button type="button" className="cz-btn" onClick={() => setDialog(null)}>取消</button>
                  <button type="submit" className="cz-btn is-primary">接入仓库</button>
                </div>
              </>
            )}
          </form>
        </div>
      )}

      {/* Image Lightbox */}
      {lightbox && (
        <div className="obs-lightbox-backdrop" onClick={() => setLightbox(null)}>
          <button
            type="button"
            className="obs-lightbox-close"
            aria-label="关闭大图预览"
            onClick={() => setLightbox(null)}
          >
            <X size={20} />
          </button>
          <img
            src={lightbox.src}
            alt={lightbox.alt}
            onClick={(e) => e.stopPropagation()}
          />
          {lightbox.alt && <span className="obs-lightbox-caption">{lightbox.alt}</span>}
        </div>
      )}

      {/* Local Toast */}
      {toast && (
        <div className={`obs-toast is-${toast.kind}`} role="status">
          {toast.text}
        </div>
      )}
    </section>
  );
};

export default ObsidianWorkspace;
