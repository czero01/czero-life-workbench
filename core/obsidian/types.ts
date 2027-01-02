import type { ObsidianFileKind } from './file-types.js';

export type { ObsidianFileKind } from './file-types.js';

export interface ObsidianVaultInfo {
  id: string;
  name: string;
  /** Human-readable display path (with ~ prefix when under HOME) */
  displayPath: string;
  /** Resolved absolute directory path on disk */
  absPath: string;
  /** True when the directory contains a `.obsidian` folder */
  isObsidian: boolean;
  /** True when connected in local-docs settings */
  connected: boolean;
  noteCount: number;
  folderCount: number;
  source?: string;
}

export interface ObsidianTreeNode {
  type: 'folder' | 'file';
  name: string;
  /** Posix relative path from vault root (e.g. "01-项目/规划.md" or "附件/demo.png") */
  path: string;
  extension?: string;
  fileKind?: ObsidianFileKind;
  mtimeMs?: number;
  size?: number;
  children?: ObsidianTreeNode[];
}

export interface ObsidianHeading {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  slug: string;
  line: number;
}

export interface ObsidianFrontmatterProperty {
  key: string;
  value: string | string[] | boolean | number | null;
}

export interface ObsidianLinkRef {
  raw: string;
  target: string;
  alias?: string;
  heading?: string;
  isEmbed: boolean;
  resolvedPath: string | null;
  exists: boolean;
  line: number;
}

export interface ObsidianBacklink {
  sourcePath: string;
  sourceTitle: string;
  line: number;
  excerpt: string;
}

export interface ObsidianNoteSummary {
  path: string;
  title: string;
  folder: string;
  mtimeMs: number;
  size: number;
  tags: string[];
  excerpt?: string;
}

export interface ObsidianNoteDetail {
  vaultId: string;
  path: string;
  title: string;
  folder: string;
  content: string;
  mtimeMs: number;
  size: number;
  sha256: string;
  headings: ObsidianHeading[];
  frontmatter: ObsidianFrontmatterProperty[];
  tags: string[];
  outgoingLinks: ObsidianLinkRef[];
  backlinks: ObsidianBacklink[];
  wordCount: number;
  charCount: number;
}

export interface ObsidianFilePreviewSheet {
  name: string;
  rows: string[][];
  truncated?: boolean;
}

export interface ObsidianFilePreviewSlide {
  index: number;
  text: string;
}

export interface ObsidianCanvasPreviewNode {
  id: string;
  type: string;
  label: string;
  sublabel?: string;
}

export interface ObsidianFileDetail {
  vaultId: string;
  path: string;
  name: string;
  folder: string;
  extension: string;
  fileKind: ObsidianFileKind;
  mimeType: string;
  typeLabel: string;
  mtimeMs: number;
  size: number;
  assetUrl: string;
  downloadUrl: string;
  textContent?: string;
  textTruncated?: boolean;
  highlightLang?: string;
  sheets?: ObsidianFilePreviewSheet[];
  slides?: ObsidianFilePreviewSlide[];
  canvasNodes?: ObsidianCanvasPreviewNode[];
  canvasEdgeCount?: number;
  backlinks: ObsidianBacklink[];
  canOpenExternally: boolean;
}

export interface ObsidianVaultTreeResponse {
  ok: true;
  vault: ObsidianVaultInfo;
  tree: ObsidianTreeNode[];
  recentNotes: ObsidianNoteSummary[];
  allNotes: ObsidianNoteSummary[];
  tags: Array<{ tag: string; count: number }>;
  totalNotes: number;
  totalFolders: number;
  totalFiles?: number;
}

export interface ObsidianSearchMatchLine {
  line: number;
  text: string;
}

export interface ObsidianSearchHit {
  path: string;
  title: string;
  folder: string;
  mtimeMs: number;
  tags: string[];
  matches: ObsidianSearchMatchLine[];
  score: number;
}

export interface ObsidianGraphNode {
  id: string;
  label: string;
  folder: string;
  exists: boolean;
  degree: number;
  tags: string[];
  mtimeMs?: number;
}

export interface ObsidianGraphEdge {
  source: string;
  target: string;
  count: number;
}

export interface ObsidianGraphData {
  ok: true;
  vaultId: string;
  nodes: ObsidianGraphNode[];
  edges: ObsidianGraphEdge[];
  stats: {
    totalNotes: number;
    totalEdges: number;
    orphanCount: number;
    unresolvedCount: number;
  };
}

export interface ObsidianConflictDetail {
  code: 'CONFLICT';
  message: string;
  diskContent: string;
  diskSha256: string;
  diskMtimeMs: number;
}

export interface ObsidianResolveLinkResult {
  ok: true;
  found: boolean;
  path: string | null;
  isMarkdown: boolean;
  heading?: string;
  suggestedPath: string;
}
