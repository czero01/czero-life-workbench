import { execFile as execFileCb } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ConnectorManager, IngestDocumentsFn } from '../connectors/index.js';
import {
  discoverLocalKnowledgeSources,
  formatDisplayPath
} from '../connectors/index.js';
import {
  isPrivatePath,
  isReadableFolder
} from '../connectors/local-files.js';
import {
  decodeBufferSmart,
  extractDocxText,
  parseLocalFileBuffer
} from '../../connectors/local-docs/parsers.js';
import {
  type GalleryShelfPayload,
  GalleryShelfPayloadSchema,
  SecurityError,
  SpaceOperationError,
  atomicWriteJson,
  resolveSafeChild
} from '../schema/index.js';
import {
  MARKDOWN_EXTENSIONS,
  classifyObsidianFile,
  isKnownNonMarkdownExtension,
  isUploadableObsidianAssetExt
} from './file-types.js';
import {
  extractPptxSlides,
  extractXlsxSheets,
  looksLikeBinaryBuffer,
  parseDelimitedTable,
  parseObsidianCanvasPreview
} from './preview-parsers.js';
import type {
  ObsidianBacklink,
  ObsidianConflictDetail,
  ObsidianFileDetail,
  ObsidianFileKind,
  ObsidianFrontmatterProperty,
  ObsidianGraphData,
  ObsidianGraphEdge,
  ObsidianGraphNode,
  ObsidianHeading,
  ObsidianLinkRef,
  ObsidianNoteDetail,
  ObsidianNoteSummary,
  ObsidianResolveLinkResult,
  ObsidianSearchHit,
  ObsidianTreeNode,
  ObsidianVaultInfo,
  ObsidianVaultTreeResponse
} from './types.js';

const execFileAsync = promisify(execFileCb);

const FORBIDDEN_SEGMENTS = new Set([
  '.git',
  '.obsidian',
  '.secrets',
  '.vault',
  '.ssh',
  '.gnupg',
  '.aws',
  '.backups',
  '.trash',
  '.Trash',
  '.stfolder',
  '.DS_Store',
  'node_modules'
]);

const MAX_NOTE_BYTES = 10 * 1024 * 1024; // 10 MiB per markdown file
const MAX_UPLOAD_ASSET_BYTES = 64 * 1024 * 1024; // 64 MiB per base64 upload
const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024; // 1 MiB text/code preview read cap
const MAX_OFFICE_PREVIEW_BYTES = 20 * 1024 * 1024; // 20 MiB docx/xlsx/pptx preview read cap
const MAX_TRANSCODE_IMAGE_BYTES = 50 * 1024 * 1024; // 50 MiB macOS sips fallback cap
const MAX_SCAN_DEPTH = 16;
const MAX_SCAN_FILES = 15_000;

export interface ResolvedObsidianAssetFile {
  vaultId: string;
  absPath: string;
  relPath: string;
  fileName: string;
  ext: string;
  fileKind: ObsidianFileKind;
  contentType: string;
  size: number;
  mtimeMs: number;
  isSvg: boolean;
  isSandboxAsset: boolean;
  canTranscodeImageOnDarwin: boolean;
}

export class ObsidianConflictError extends SpaceOperationError {
  readonly conflict: ObsidianConflictDetail;

  constructor(detail: ObsidianConflictDetail) {
    super('CONFLICT', detail.message, { statusCode: 409 });
    this.name = 'ObsidianConflictError';
    this.conflict = detail;
  }
}

interface IndexedNoteEntry {
  relPath: string;
  absPath: string;
  title: string;
  folder: string;
  mtimeMs: number;
  size: number;
  sha256: string;
  tags: string[];
  excerpt: string;
  headings: ObsidianHeading[];
  frontmatter: ObsidianFrontmatterProperty[];
  rawLinks: Array<{
    raw: string;
    target: string;
    alias?: string;
    heading?: string;
    isEmbed: boolean;
    line: number;
    lineText: string;
  }>;
}

interface VaultCacheState {
  rootReal: string;
  entries: Map<string, IndexedNoteEntry>;
  assetPaths: string[];
  lastBuiltAt: number;
}

export interface ObsidianVaultServiceOptions {
  spaceDir: string;
  connectorManager: ConnectorManager;
  ingestDocuments: IngestDocumentsFn;
  hasInitializedSpace: () => boolean;
}

function expandHomeDir(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

function computeVaultId(realPath: string): string {
  return crypto.createHash('sha1').update(realPath).digest('hex').slice(0, 12);
}

function computeSha256(content: string | Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function toPosix(rel: string): string {
  return rel.split(path.sep).join('/');
}

function stripMdExt(name: string): string {
  return name.replace(/\.(?:md|markdown)$/i, '');
}

export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || 'section';
}

function isForbiddenSegment(segment: string): boolean {
  if (!segment || segment === '.' || segment === '..') return true;
  if (FORBIDDEN_SEGMENTS.has(segment) || FORBIDDEN_SEGMENTS.has(segment.toLowerCase())) {
    return true;
  }
  if (segment.startsWith('.czero-obsidian-tmp-')) return true;
  if (segment.startsWith('.')) return true;
  return false;
}

function isProtectedVaultRoot(targetPath: string, spaceDir: string): boolean {
  const resolved = path.resolve(targetPath);
  const resolvedSpace = path.resolve(spaceDir);
  const spacePrefix = resolvedSpace.endsWith(path.sep)
    ? resolvedSpace
    : `${resolvedSpace}${path.sep}`;
  if (resolved === resolvedSpace || resolved.startsWith(spacePrefix)) {
    return true;
  }
  const segs = resolved.split(/[/\\]/).filter(Boolean);
  for (const seg of segs) {
    const lower = seg.toLowerCase();
    if (
      lower === '.secrets' ||
      lower === '.vault' ||
      lower === '.ssh' ||
      lower === '.gnupg' ||
      lower === '.aws' ||
      lower === '.git'
    ) {
      return true;
    }
  }
  if (isPrivatePath(path.basename(resolved))) {
    return true;
  }
  return false;
}

function normalizeRelativeVaultPath(rawRel: string): string {
  const cleaned = rawRel
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .trim();
  if (!cleaned || cleaned.includes('\0')) {
    throw new SecurityError('Invalid relative vault path.');
  }
  const segments = cleaned.split('/');
  for (const seg of segments) {
    if (isForbiddenSegment(seg)) {
      throw new SecurityError(`Forbidden path segment "${seg}" in vault path.`);
    }
  }
  return segments.join('/');
}

async function resolveSafeVaultTarget(
  vaultRootReal: string,
  rawRel: string,
  options?: { allowRoot?: boolean; mustExist?: boolean }
): Promise<{ relPath: string; absPath: string }> {
  const trimmed = rawRel.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '').trim();
  if (!trimmed) {
    if (options?.allowRoot) {
      return { relPath: '', absPath: vaultRootReal };
    }
    throw new SecurityError('Path cannot be empty.');
  }

  const relPath = normalizeRelativeVaultPath(trimmed);
  const candidate = path.resolve(vaultRootReal, relPath);
  const prefix = vaultRootReal.endsWith(path.sep)
    ? vaultRootReal
    : `${vaultRootReal}${path.sep}`;

  if (candidate !== vaultRootReal && !candidate.startsWith(prefix)) {
    throw new SecurityError(`Path escapes vault root: "${rawRel}".`);
  }

  // Verify symlinks cannot escape vault root
  try {
    const realTarget = await fs.realpath(candidate);
    if (realTarget !== vaultRootReal && !realTarget.startsWith(prefix)) {
      throw new SecurityError(`Symlink escapes vault root: "${rawRel}".`);
    }
    return { relPath, absPath: realTarget };
  } catch (err) {
    if (err instanceof SecurityError) throw err;
    if (options?.mustExist) {
      throw new SpaceOperationError('NOT_FOUND', `文件或目录不存在：${relPath}`, {
        statusCode: 404
      });
    }
    // Check nearest existing ancestor for create/rename targets
    let ancestor = path.dirname(candidate);
    while (ancestor && ancestor !== path.dirname(ancestor)) {
      try {
        const realAnc = await fs.realpath(ancestor);
        if (realAnc !== vaultRootReal && !realAnc.startsWith(prefix)) {
          throw new SecurityError(`Target parent escapes vault root: "${rawRel}".`);
        }
        break;
      } catch (ancErr) {
        if (ancErr instanceof SecurityError) throw ancErr;
        ancestor = path.dirname(ancestor);
      }
    }
    return { relPath, absPath: candidate };
  }
}

function cleanYamlScalar(raw: string): string {
  const t = raw.trim();
  if (
    (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
    (t.startsWith("'") && t.endsWith("'") && t.length >= 2)
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
}

export function extractFrontmatterProperties(content: string): {
  properties: ObsidianFrontmatterProperty[];
  tags: string[];
  body: string;
  bodyStartLine: number;
} {
  const normalized = content.replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) {
    return { properties: [], tags: [], body: normalized, bodyStartLine: 1 };
  }

  const yamlText = match[1];
  const body = normalized.slice(match[0].length);
  const bodyStartLine = match[0].split('\n').length;
  const properties: ObsidianFrontmatterProperty[] = [];
  const tags: string[] = [];

  let currentArrayProp: { key: string; items: string[] } | null = null;
  const flushArray = () => {
    if (currentArrayProp) {
      properties.push({ key: currentArrayProp.key, value: currentArrayProp.items });
      if (currentArrayProp.key.toLowerCase() === 'tags' || currentArrayProp.key.toLowerCase() === 'tag') {
        for (const item of currentArrayProp.items) {
          const cleaned = item.replace(/^#/, '').trim();
          if (cleaned) tags.push(cleaned);
        }
      }
      currentArrayProp = null;
    }
  };

  for (const line of yamlText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const listMatch = /^-\s+(.+)$/.exec(trimmed);
    if (listMatch && currentArrayProp) {
      const val = cleanYamlScalar(listMatch[1]);
      if (val) currentArrayProp.items.push(val);
      continue;
    }

    flushArray();
    const kv = /^([A-Za-z0-9_\u4e00-\u9fff-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (!kv) continue;
    const key = kv[1].trim();
    const rawVal = kv[2].trim();
    const lowerKey = key.toLowerCase();

    if (!rawVal) {
      currentArrayProp = { key, items: [] };
      continue;
    }

    if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      const arr = rawVal
        .slice(1, -1)
        .split(',')
        .map((s) => cleanYamlScalar(s))
        .filter(Boolean);
      properties.push({ key, value: arr });
      if (lowerKey === 'tags' || lowerKey === 'tag') {
        for (const t of arr) {
          const cleaned = t.replace(/^#/, '').trim();
          if (cleaned) tags.push(cleaned);
        }
      }
    } else if (rawVal === 'true' || rawVal === 'false') {
      properties.push({ key, value: rawVal === 'true' });
    } else if (/^-?\d+(?:\.\d+)?$/.test(rawVal)) {
      properties.push({ key, value: Number(rawVal) });
    } else {
      const scalar = cleanYamlScalar(rawVal);
      properties.push({ key, value: scalar });
      if (lowerKey === 'tags' || lowerKey === 'tag') {
        for (const part of scalar.split(/[,\s]+/)) {
          const cleaned = part.replace(/^#/, '').trim();
          if (cleaned) tags.push(cleaned);
        }
      }
    }
  }
  flushArray();

  return { properties, tags, body, bodyStartLine };
}

function analyzeMarkdownContent(content: string): {
  frontmatter: ObsidianFrontmatterProperty[];
  tags: string[];
  headings: ObsidianHeading[];
  excerpt: string;
  rawLinks: IndexedNoteEntry['rawLinks'];
} {
  const { properties, tags: fmTags, body, bodyStartLine } = extractFrontmatterProperties(content);
  const tagSet = new Set<string>(fmTags);
  const headings: ObsidianHeading[] = [];
  const rawLinks: IndexedNoteEntry['rawLinks'] = [];
  const excerptParts: string[] = [];

  const lines = body.split('\n');
  let inCodeFence = false;
  let fenceChar = '';
  const usedSlugs = new Map<string, number>();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNumber = bodyStartLine + i;
    const trimmed = line.trim();

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      if (!inCodeFence) {
        inCodeFence = true;
        fenceChar = fenceMatch[1][0];
      } else if (trimmed[0] === fenceChar) {
        inCodeFence = false;
        fenceChar = '';
      }
      continue;
    }

    if (inCodeFence) continue;

    const headingMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
      const text = headingMatch[2].trim();
      const baseSlug = slugifyHeading(text);
      const count = usedSlugs.get(baseSlug) ?? 0;
      usedSlugs.set(baseSlug, count + 1);
      const slug = count === 0 ? baseSlug : `${baseSlug}-${count}`;
      headings.push({ level, text, slug, line: lineNumber });
    } else if (trimmed && excerptParts.length < 3 && !trimmed.startsWith('![') && !/^[-*_]{3,}$/.test(trimmed)) {
      const cleaned = trimmed
        .replace(/^>\s*(\[![A-Za-z0-9_-]+\][+-]?\s*)?/, '')
        .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
        .replace(/\[\[([^\]]+)\]\]/g, '$1')
        .replace(/[*_`~]/g, '')
        .trim();
      if (cleaned) excerptParts.push(cleaned);
    }

    // Strip inline code spans before matching wikilinks & tags
    const withoutCode = line.replace(/`[^`\n]+`/g, (m) => ' '.repeat(m.length));

    // Match [[target]] and ![[embed]]
    const wikiRegex = /(!?)\[\[([^\]\n]+?)\]\]/g;
    let wm: RegExpExecArray | null;
    while ((wm = wikiRegex.exec(withoutCode)) !== null) {
      const isEmbed = wm[1] === '!';
      const inner = wm[2];
      const pipeIdx = inner.indexOf('|');
      const targetAndHeading = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
      const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() || undefined : undefined;
      const hashIdx = targetAndHeading.indexOf('#');
      const target = (hashIdx >= 0 ? targetAndHeading.slice(0, hashIdx) : targetAndHeading).trim();
      const heading = hashIdx >= 0 ? targetAndHeading.slice(hashIdx + 1).trim() || undefined : undefined;
      if (!target) continue;
      rawLinks.push({
        raw: wm[0],
        target,
        alias,
        heading,
        isEmbed,
        line: lineNumber,
        lineText: trimmed.slice(0, 220)
      });
    }

    // Match inline #tags
    const tagRegex = /(?:^|[\s(（【])#([A-Za-z\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff/-]{0,48})/g;
    let tm: RegExpExecArray | null;
    while ((tm = tagRegex.exec(withoutCode)) !== null) {
      const tag = tm[1].replace(/\/+$/, '');
      if (tag && !/^[0-9a-fA-F]{3,8}$/.test(tag)) {
        tagSet.add(tag);
      }
    }
  }

  return {
    frontmatter: properties,
    tags: Array.from(tagSet),
    headings,
    excerpt: excerptParts.join(' ').slice(0, 180),
    rawLinks
  };
}

function countWordsAndChars(content: string): { wordCount: number; charCount: number } {
  const { body } = extractFrontmatterProperties(content);
  const stripped = body.replace(/\s+/g, ' ').trim();
  if (!stripped) return { wordCount: 0, charCount: 0 };
  const cjkCount = (stripped.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
  const latinWords = stripped
    .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .split(/\s+/)
    .filter((w) => /[A-Za-z0-9]/.test(w)).length;
  return {
    wordCount: cjkCount + latinWords,
    charCount: body.replace(/\s/g, '').length
  };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function makeSafeGalleryItemId(relPath: string): string {
  const hash = crypto.createHash('sha1').update(relPath).digest('hex').slice(0, 10);
  return `note-${hash}`;
}

async function atomicWriteTextFile(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.czero-obsidian-tmp-${crypto.randomUUID()}`);
  try {
    await fs.writeFile(tmpPath, content, 'utf-8');
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

async function atomicWriteBinaryFile(filePath: string, data: Buffer): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.czero-obsidian-tmp-${crypto.randomUUID()}`);
  try {
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export class ObsidianVaultService {
  private readonly spaceDir: string;
  private readonly connectorManager: ConnectorManager;
  private readonly ingestDocuments: IngestDocumentsFn;
  private readonly hasInitializedSpace: () => boolean;
  private readonly cache = new Map<string, VaultCacheState>();
  private candidatesCache: { at: number; items: ObsidianVaultInfo[] } | null = null;

  constructor(options: ObsidianVaultServiceOptions) {
    this.spaceDir = path.resolve(options.spaceDir);
    this.connectorManager = options.connectorManager;
    this.ingestDocuments = options.ingestDocuments;
    this.hasInitializedSpace = options.hasInitializedSpace;
  }

  private async getConfiguredDirectoryPaths(): Promise<string[]> {
    try {
      const stored = await this.connectorManager.getConnector('local-docs');
      const rawDirs = stored?.settings?.directories;
      if (Array.isArray(rawDirs)) {
        return rawDirs
          .map((d) => String(d).trim())
          .filter(Boolean)
          .map(expandHomeDir);
      }
      if (typeof rawDirs === 'string' && rawDirs.trim()) {
        return rawDirs
          .split(/[\n,]/)
          .map((d) => d.trim())
          .filter(Boolean)
          .map(expandHomeDir);
      }
    } catch {
      // Fall back to empty if connector config hasn't been created yet
    }
    return [];
  }

  private async quickCountVault(rootReal: string): Promise<{
    isObsidian: boolean;
    noteCount: number;
    folderCount: number;
  }> {
    let isObsidian = false;
    try {
      const obsStat = await fs.stat(path.join(rootReal, '.obsidian'));
      isObsidian = obsStat.isDirectory();
    } catch {
      isObsidian = false;
    }

    const cached = this.cache.get(computeVaultId(rootReal));
    if (cached && Date.now() - cached.lastBuiltAt < 60_000) {
      const folders = new Set<string>();
      for (const entry of cached.entries.values()) {
        if (entry.folder) folders.add(entry.folder);
      }
      return {
        isObsidian,
        noteCount: cached.entries.size,
        folderCount: folders.size
      };
    }

    let noteCount = 0;
    let folderCount = 0;
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 8 || noteCount >= 5000) return;
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink() || isForbiddenSegment(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          folderCount += 1;
          await walk(full, depth + 1);
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (MARKDOWN_EXTENSIONS.has(ext)) {
            noteCount += 1;
          }
        }
      }
    };
    await walk(rootReal, 0);
    return { isObsidian, noteCount, folderCount };
  }

  private async listConnectedVaults(): Promise<{
    vaults: ObsidianVaultInfo[];
    seenRealPaths: Set<string>;
  }> {
    const configuredDirs = await this.getConfiguredDirectoryPaths();
    const vaults: ObsidianVaultInfo[] = [];
    const seenRealPaths = new Set<string>();

    for (const dir of configuredDirs) {
      if (isProtectedVaultRoot(dir, this.spaceDir)) continue;
      if (!(await isReadableFolder(dir))) continue;
      let realDir: string;
      try {
        realDir = await fs.realpath(dir);
      } catch {
        continue;
      }
      if (seenRealPaths.has(realDir) || isProtectedVaultRoot(realDir, this.spaceDir)) {
        continue;
      }
      seenRealPaths.add(realDir);
      const counts = await this.quickCountVault(realDir);
      vaults.push({
        id: computeVaultId(realDir),
        name: path.basename(realDir),
        displayPath: formatDisplayPath(realDir, os.homedir()),
        absPath: realDir,
        isObsidian: counts.isObsidian,
        connected: true,
        noteCount: counts.noteCount,
        folderCount: counts.folderCount,
        source: 'local-docs'
      });
    }

    // Sort Obsidian vaults first, then by noteCount desc
    vaults.sort((a, b) => {
      if (a.isObsidian !== b.isObsidian) return a.isObsidian ? -1 : 1;
      return b.noteCount - a.noteCount;
    });

    return { vaults, seenRealPaths };
  }

  async listVaults(): Promise<{
    vaults: ObsidianVaultInfo[];
    candidates: ObsidianVaultInfo[];
  }> {
    const { vaults, seenRealPaths } = await this.listConnectedVaults();

    // Surface discovered unconnected Obsidian vaults for 1-click connect (cached 60s)
    let candidates: ObsidianVaultInfo[] = [];
    if (this.candidatesCache && Date.now() - this.candidatesCache.at < 60_000) {
      candidates = this.candidatesCache.items.filter((c) => !seenRealPaths.has(c.absPath));
    } else {
      try {
        const discovery = await discoverLocalKnowledgeSources({ spaceDir: this.spaceDir });
        const fresh: ObsidianVaultInfo[] = [];
        const seenCand = new Set<string>();
        for (const candidate of discovery.obsidianVaults) {
          if (isProtectedVaultRoot(candidate.path, this.spaceDir)) continue;
          let realPath: string;
          try {
            realPath = await fs.realpath(candidate.path);
          } catch {
            continue;
          }
          if (seenCand.has(realPath)) continue;
          seenCand.add(realPath);
          fresh.push({
            id: computeVaultId(realPath),
            name: candidate.name,
            displayPath: candidate.displayPath,
            absPath: realPath,
            isObsidian: true,
            connected: false,
            noteCount: candidate.estimatedMarkdownFiles,
            folderCount: 0,
            source: candidate.source
          });
        }
        this.candidatesCache = { at: Date.now(), items: fresh };
        candidates = fresh.filter((c) => !seenRealPaths.has(c.absPath));
      } catch {
        // Discovery failure should never break connected vault list
      }
    }

    return { vaults, candidates };
  }

  async connectVaultDirectory(rawPath: string): Promise<ObsidianVaultInfo> {
    const expanded = expandHomeDir(rawPath);
    if (isProtectedVaultRoot(expanded, this.spaceDir)) {
      throw new SecurityError('不能连接受保护的系统目录或密钥目录作为笔记仓库。');
    }
    let stat;
    try {
      stat = await fs.stat(expanded);
    } catch {
      throw new SpaceOperationError('NOT_FOUND', `找不到目录：${rawPath}`, {
        statusCode: 404
      });
    }
    if (!stat.isDirectory()) {
      throw new SpaceOperationError('VALIDATION_ERROR', `路径不是文件夹：${rawPath}`, {
        statusCode: 400
      });
    }
    const realDir = await fs.realpath(expanded);
    if (isProtectedVaultRoot(realDir, this.spaceDir)) {
      throw new SecurityError('不能连接受保护的系统目录或密钥目录作为笔记仓库。');
    }

    const existingConfig = await this.connectorManager.getConnector('local-docs');
    const prevDirs = await this.getConfiguredDirectoryPaths();
    const prevRealSet = new Set<string>();
    for (const d of prevDirs) {
      try {
        prevRealSet.add(await fs.realpath(d));
      } catch {
        prevRealSet.add(d);
      }
    }

    const nextDirs = prevRealSet.has(realDir) ? prevDirs : [...prevDirs, realDir];
    await this.connectorManager.saveConnectorConfig('local-docs', {
      enabled: existingConfig?.enabled ?? true,
      intervalMinutes: existingConfig?.intervalMinutes ?? 30,
      settings: {
        ...(existingConfig?.settings ?? {}),
        directories: nextDirs
      }
    });

    const counts = await this.quickCountVault(realDir);
    return {
      id: computeVaultId(realDir),
      name: path.basename(realDir),
      displayPath: formatDisplayPath(realDir, os.homedir()),
      absPath: realDir,
      isObsidian: counts.isObsidian,
      connected: true,
      noteCount: counts.noteCount,
      folderCount: counts.folderCount,
      source: 'local-docs'
    };
  }

  private async resolveAuthorizedVault(vaultId?: string): Promise<ObsidianVaultInfo> {
    const { vaults } = await this.listConnectedVaults();
    if (vaults.length === 0) {
      throw new SpaceOperationError(
        'NO_VAULT_CONNECTED',
        '尚未连接任何本地 Obsidian 仓库或文档文件夹，请先选择一个本地目录。',
        { statusCode: 404 }
      );
    }
    if (!vaultId) {
      return vaults[0];
    }
    const matched = vaults.find((v) => v.id === vaultId);
    if (!matched) {
      throw new SpaceOperationError(
        'UNKNOWN_VAULT',
        `未找到已授权的仓库 "${vaultId}"。`,
        { statusCode: 404 }
      );
    }
    return matched;
  }

  private async ensureVaultIndex(
    vault: ObsidianVaultInfo,
    options?: { forceRefresh?: boolean }
  ): Promise<{ cache: VaultCacheState; tree: ObsidianTreeNode[]; totalFolders: number }> {
    const rootReal = vault.absPath;
    const prevCache = this.cache.get(vault.id);
    const prevEntries = prevCache?.entries ?? new Map<string, IndexedNoteEntry>();
    const nextEntries = new Map<string, IndexedNoteEntry>();
    const assetPaths: string[] = [];
    let totalFiles = 0;
    let totalFolders = 0;

    const buildDir = async (dirAbs: string, relDir: string, depth: number): Promise<ObsidianTreeNode[]> => {
      if (depth > MAX_SCAN_DEPTH || totalFiles >= MAX_SCAN_FILES) return [];
      let dirEntries;
      try {
        dirEntries = await fs.readdir(dirAbs, { withFileTypes: true });
      } catch {
        return [];
      }

      const folders: ObsidianTreeNode[] = [];
      const files: ObsidianTreeNode[] = [];

      for (const entry of dirEntries) {
        if (totalFiles >= MAX_SCAN_FILES) break;
        if (entry.isSymbolicLink() || isForbiddenSegment(entry.name)) continue;

        const childAbs = path.join(dirAbs, entry.name);
        const childRel = relDir ? `${relDir}/${entry.name}` : entry.name;

        if (entry.isDirectory()) {
          if (/^(?:WeChat Files|xwechat_files)$/i.test(entry.name)) continue;
          totalFolders += 1;
          const children = await buildDir(childAbs, childRel, depth + 1);
          folders.push({
            type: 'folder',
            name: entry.name,
            path: childRel,
            children
          });
        } else if (entry.isFile()) {
          const ext = path.extname(entry.name).toLowerCase();
          if (MARKDOWN_EXTENSIONS.has(ext)) {
            totalFiles += 1;
            let stat;
            try {
              stat = await fs.stat(childAbs);
            } catch {
              continue;
            }
            if (stat.size > MAX_NOTE_BYTES) continue;
            const mtimeMs = Math.floor(stat.mtimeMs);
            const cached = !options?.forceRefresh ? prevEntries.get(childRel) : undefined;
            if (cached && cached.mtimeMs === mtimeMs && cached.size === stat.size) {
              nextEntries.set(childRel, cached);
            } else {
              try {
                const rawContent = await fs.readFile(childAbs, 'utf-8');
                const analyzed = analyzeMarkdownContent(rawContent);
                const folder = path.posix.dirname(childRel);
                nextEntries.set(childRel, {
                  relPath: childRel,
                  absPath: childAbs,
                  title: stripMdExt(entry.name),
                  folder: folder === '.' ? '' : folder,
                  mtimeMs,
                  size: stat.size,
                  sha256: computeSha256(rawContent),
                  tags: analyzed.tags,
                  excerpt: analyzed.excerpt,
                  headings: analyzed.headings,
                  frontmatter: analyzed.frontmatter,
                  rawLinks: analyzed.rawLinks
                });
              } catch {
                continue;
              }
            }

            files.push({
              type: 'file',
              name: entry.name,
              path: childRel,
              extension: ext,
              fileKind: 'markdown',
              mtimeMs,
              size: stat.size
            });
          } else {
            totalFiles += 1;
            let stat;
            try {
              stat = await fs.stat(childAbs);
            } catch {
              continue;
            }
            const info = classifyObsidianFile(entry.name);
            assetPaths.push(childRel);
            files.push({
              type: 'file',
              name: entry.name,
              path: childRel,
              extension: ext,
              fileKind: info.kind,
              mtimeMs: Math.floor(stat.mtimeMs),
              size: stat.size
            });
          }
        }
      }

      const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
      folders.sort((a, b) => collator.compare(a.name, b.name));
      files.sort((a, b) => collator.compare(a.name, b.name));
      return [...folders, ...files];
    };

    const tree = await buildDir(rootReal, '', 0);
    const cacheState: VaultCacheState = {
      rootReal,
      entries: nextEntries,
      assetPaths,
      lastBuiltAt: Date.now()
    };
    this.cache.set(vault.id, cacheState);
    return { cache: cacheState, tree, totalFolders };
  }

  private resolveTargetInCache(
    cache: VaultCacheState,
    rawTarget: string,
    fromPath?: string
  ): { path: string | null; isMarkdown: boolean } {
    const cleaned = rawTarget
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .replace(/^\/+/, '')
      .trim();
    if (!cleaned) return { path: null, isMarkdown: false };

    const lowerTarget = cleaned.toLowerCase();
    const withMd = MARKDOWN_EXTENSIONS.has(path.posix.extname(lowerTarget))
      ? cleaned
      : `${cleaned}.md`;
    const lowerWithMd = withMd.toLowerCase();

    // 1. Exact path match from root (notes)
    if (cache.entries.has(cleaned)) return { path: cleaned, isMarkdown: true };
    if (cache.entries.has(withMd)) return { path: withMd, isMarkdown: true };

    // 2. Relative to fromPath's directory
    const fromDir = fromPath ? path.posix.dirname(fromPath) : '';
    if (fromDir && fromDir !== '.') {
      const relExact = path.posix.normalize(`${fromDir}/${cleaned}`);
      const relWithMd = path.posix.normalize(`${fromDir}/${withMd}`);
      if (cache.entries.has(relExact)) return { path: relExact, isMarkdown: true };
      if (cache.entries.has(relWithMd)) return { path: relWithMd, isMarkdown: true };
      const relAsset = cache.assetPaths.find((p) => p.toLowerCase() === relExact.toLowerCase());
      if (relAsset) return { path: relAsset, isMarkdown: false };
    }

    // 3. Exact asset path match from root
    const exactAsset = cache.assetPaths.find((p) => p.toLowerCase() === lowerTarget);
    if (exactAsset) return { path: exactAsset, isMarkdown: false };

    // 4. Case-insensitive path suffix or basename match (notes)
    const noteMatches: string[] = [];
    for (const [relPath, entry] of cache.entries.entries()) {
      const lowerRel = relPath.toLowerCase();
      const lowerNoExt = stripMdExt(lowerRel);
      const lowerTitle = entry.title.toLowerCase();
      if (
        lowerRel === lowerTarget ||
        lowerRel === lowerWithMd ||
        lowerNoExt === lowerTarget ||
        lowerTitle === lowerTarget ||
        lowerTitle === stripMdExt(lowerTarget)
      ) {
        noteMatches.push(relPath);
      }
    }

    if (noteMatches.length > 0) {
      // Prefer same folder as fromPath, then shortest path
      noteMatches.sort((a, b) => {
        const aSame = fromDir && path.posix.dirname(a) === fromDir ? 0 : 1;
        const bSame = fromDir && path.posix.dirname(b) === fromDir ? 0 : 1;
        if (aSame !== bSame) return aSame - bSame;
        return a.length - b.length;
      });
      return { path: noteMatches[0], isMarkdown: true };
    }

    // 5. Case-insensitive basename match for assets (Obsidian shortest-path attachments like ![[image.png]])
    const assetMatches = cache.assetPaths.filter((p) => {
      const base = path.posix.basename(p).toLowerCase();
      return base === lowerTarget || p.toLowerCase().endsWith(`/${lowerTarget}`);
    });
    if (assetMatches.length > 0) {
      assetMatches.sort((a, b) => {
        const aSame = fromDir && path.posix.dirname(a) === fromDir ? 0 : 1;
        const bSame = fromDir && path.posix.dirname(b) === fromDir ? 0 : 1;
        if (aSame !== bSame) return aSame - bSame;
        return a.length - b.length;
      });
      return { path: assetMatches[0], isMarkdown: false };
    }

    return { path: null, isMarkdown: !isKnownNonMarkdownExtension(path.posix.extname(lowerTarget)) };
  }

  private async syncRecentNotesBentoCard(
    vault: ObsidianVaultInfo,
    recentNotes: ObsidianNoteSummary[]
  ): Promise<void> {
    if (!this.hasInitializedSpace()) return;
    try {
      const cardPath = resolveSafeChild(this.spaceDir, 'data', 'core-obsidian', 'recent-notes.json');
      const items: GalleryShelfPayload['items'] = recentNotes.slice(0, 6).map((note) => {
        const dateStr = new Date(note.mtimeMs).toLocaleDateString('zh-CN', {
          month: 'numeric',
          day: 'numeric'
        });
        return {
          id: makeSafeGalleryItemId(`${vault.id}:${note.path}`),
          title: note.title.slice(0, 80),
          subtitle: (note.folder ? `${vault.name} · ${note.folder}` : vault.name).slice(0, 80),
          status: dateStr,
          ...(note.excerpt ? { comment: note.excerpt.slice(0, 180) } : {}),
          tags: note.tags.slice(0, 3).map((t) => t.slice(0, 24))
        };
      });

      const payload: GalleryShelfPayload = GalleryShelfPayloadSchema.parse({
        title: `Obsidian · ${vault.name}`,
        columns: 2,
        items:
          items.length > 0
            ? items
            : [
                {
                  id: 'empty-vault',
                  title: '新建第一篇 Obsidian 笔记',
                  subtitle: vault.name,
                  status: '就绪',
                  comment: '点击卡片直接进入 Obsidian 笔记工作区。',
                  tags: ['Obsidian']
                }
              ]
      });

      await atomicWriteJson(cardPath, payload);
    } catch {
      // Non-fatal: never block vault operations if Bento card sync fails
    }
  }

  private async syncSingleNoteToKb(
    vaultRoot: string,
    relPath: string,
    absPath: string,
    content: string,
    mtimeMs: number,
    size: number,
    sha256: string
  ): Promise<void> {
    try {
      const buffer = Buffer.from(content, 'utf-8');
      const fallbackIso = new Date(mtimeMs).toISOString();
      const parsed = parseLocalFileBuffer(absPath, buffer, fallbackIso);
      const pathHash = crypto.createHash('sha1').update(absPath).digest('hex').slice(0, 12);
      const externalId = `local:${pathHash}:${relPath}`;

      await this.ingestDocuments([
        {
          connectorId: 'local-docs',
          sourceType: parsed.sourceType,
          externalId,
          title: parsed.title,
          content: parsed.content,
          author: parsed.author,
          occurredAt: parsed.occurredAt ?? fallbackIso,
          tags: parsed.tags,
          meta: {
            ...parsed.meta,
            rootDir: vaultRoot,
            relativePath: relPath,
            filePath: absPath,
            sizeBytes: size,
            sha256
          }
        }
      ]);
    } catch {
      // Non-fatal: KB incremental refresh must not undo disk write
    }
  }

  async getVaultTree(
    vaultId?: string,
    options?: { forceRefresh?: boolean }
  ): Promise<ObsidianVaultTreeResponse> {
    const vault = await this.resolveAuthorizedVault(vaultId);
    const { cache, tree, totalFolders } = await this.ensureVaultIndex(vault, options);

    const allNotes: ObsidianNoteSummary[] = [];
    const tagCounts = new Map<string, number>();

    for (const entry of cache.entries.values()) {
      allNotes.push({
        path: entry.relPath,
        title: entry.title,
        folder: entry.folder,
        mtimeMs: entry.mtimeMs,
        size: entry.size,
        tags: entry.tags,
        excerpt: entry.excerpt
      });
      for (const tag of entry.tags) {
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
    }

    const recentNotes = [...allNotes].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 16);
    const sortedTags = Array.from(tagCounts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'));

    void this.syncRecentNotesBentoCard(vault, recentNotes);

    return {
      ok: true,
      vault: {
        ...vault,
        noteCount: allNotes.length,
        folderCount: totalFolders
      },
      tree,
      recentNotes,
      allNotes,
      tags: sortedTags,
      totalNotes: allNotes.length,
      totalFolders,
      totalFiles: allNotes.length + cache.assetPaths.length
    };
  }

  async readNote(vaultId: string | undefined, rawRelPath: string): Promise<ObsidianNoteDetail> {
    const vault = await this.resolveAuthorizedVault(vaultId);
    const { relPath, absPath } = await resolveSafeVaultTarget(vault.absPath, rawRelPath, {
      mustExist: true
    });

    const stat = await fs.stat(absPath);
    if (!stat.isFile()) {
      throw new SpaceOperationError('VALIDATION_ERROR', `目标不是文件：${relPath}`, {
        statusCode: 400
      });
    }
    if (stat.size > MAX_NOTE_BYTES) {
      throw new SpaceOperationError('PAYLOAD_TOO_LARGE', '文件体积超过 10MB 限制。', {
        statusCode: 413
      });
    }

    const content = await fs.readFile(absPath, 'utf-8');
    const sha256 = computeSha256(content);
    const mtimeMs = Math.floor(stat.mtimeMs);
    const analyzed = analyzeMarkdownContent(content);
    const folder = path.posix.dirname(relPath);
    const normalizedFolder = folder === '.' ? '' : folder;
    const title = stripMdExt(path.posix.basename(relPath));

    let cache = this.cache.get(vault.id);
    if (!cache) {
      const built = await this.ensureVaultIndex(vault);
      cache = built.cache;
    }

    // Refresh this entry in cache
    cache.entries.set(relPath, {
      relPath,
      absPath,
      title,
      folder: normalizedFolder,
      mtimeMs,
      size: stat.size,
      sha256,
      tags: analyzed.tags,
      excerpt: analyzed.excerpt,
      headings: analyzed.headings,
      frontmatter: analyzed.frontmatter,
      rawLinks: analyzed.rawLinks
    });

    const outgoingLinks: ObsidianLinkRef[] = analyzed.rawLinks.map((lnk) => {
      const resolved = this.resolveTargetInCache(cache!, lnk.target, relPath);
      return {
        raw: lnk.raw,
        target: lnk.target,
        alias: lnk.alias,
        heading: lnk.heading,
        isEmbed: lnk.isEmbed,
        resolvedPath: resolved.path,
        exists: resolved.path !== null,
        line: lnk.line
      };
    });

    const backlinks: ObsidianBacklink[] = [];
    for (const [otherPath, otherEntry] of cache.entries.entries()) {
      if (otherPath === relPath) continue;
      for (const lnk of otherEntry.rawLinks) {
        if (lnk.isEmbed) continue;
        const resolved = this.resolveTargetInCache(cache, lnk.target, otherPath);
        if (resolved.path === relPath) {
          backlinks.push({
            sourcePath: otherPath,
            sourceTitle: otherEntry.title,
            line: lnk.line,
            excerpt: lnk.lineText
          });
        }
      }
    }

    backlinks.sort((a, b) => a.sourceTitle.localeCompare(b.sourceTitle, 'zh-CN'));
    const { wordCount, charCount } = countWordsAndChars(content);

    return {
      vaultId: vault.id,
      path: relPath,
      title,
      folder: normalizedFolder,
      content,
      mtimeMs,
      size: stat.size,
      sha256,
      headings: analyzed.headings,
      frontmatter: analyzed.frontmatter,
      tags: analyzed.tags,
      outgoingLinks,
      backlinks,
      wordCount,
      charCount
    };
  }

  async saveNote(params: {
    vaultId?: string;
    path: string;
    content: string;
    expectedSha256?: string;
    force?: boolean;
  }): Promise<ObsidianNoteDetail> {
    const vault = await this.resolveAuthorizedVault(params.vaultId);
    const { relPath, absPath } = await resolveSafeVaultTarget(vault.absPath, params.path, {
      mustExist: false
    });
    const ext = path.posix.extname(relPath).toLowerCase();
    if (!MARKDOWN_EXTENSIONS.has(ext)) {
      throw new SpaceOperationError('VALIDATION_ERROR', '仅允许编辑保存 Markdown（.md）笔记文件。', {
        statusCode: 400
      });
    }
    if (Buffer.byteLength(params.content, 'utf-8') > MAX_NOTE_BYTES) {
      throw new SpaceOperationError('PAYLOAD_TOO_LARGE', '笔记内容超过 10MB 限制。', {
        statusCode: 413
      });
    }

    // Optimistic concurrency check against external edits (Obsidian / Git / Syncthing)
    if (!params.force && params.expectedSha256 && fsSync.existsSync(absPath)) {
      const diskContent = await fs.readFile(absPath, 'utf-8');
      const diskSha256 = computeSha256(diskContent);
      if (diskSha256 !== params.expectedSha256) {
        const diskStat = await fs.stat(absPath);
        throw new ObsidianConflictError({
          code: 'CONFLICT',
          message: '该笔记已被 Obsidian 或其他外部程序修改，请选择重新载入磁盘版本或覆盖保存。',
          diskContent,
          diskSha256,
          diskMtimeMs: Math.floor(diskStat.mtimeMs)
        });
      }
    }

    await atomicWriteTextFile(absPath, params.content);
    const stat = await fs.stat(absPath);
    const mtimeMs = Math.floor(stat.mtimeMs);
    const sha256 = computeSha256(params.content);

    await this.syncSingleNoteToKb(
      vault.absPath,
      relPath,
      absPath,
      params.content,
      mtimeMs,
      stat.size,
      sha256
    );

    const detail = await this.readNote(vault.id, relPath);
    const cache = this.cache.get(vault.id);
    if (cache) {
      const recent = Array.from(cache.entries.values())
        .map((e) => ({
          path: e.relPath,
          title: e.title,
          folder: e.folder,
          mtimeMs: e.mtimeMs,
          size: e.size,
          tags: e.tags,
          excerpt: e.excerpt
        }))
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, 8);
      void this.syncRecentNotesBentoCard(vault, recent);
    }

    return detail;
  }

  async createNote(params: {
    vaultId?: string;
    path: string;
    content?: string;
  }): Promise<ObsidianNoteDetail> {
    const vault = await this.resolveAuthorizedVault(params.vaultId);
    const trimmed = params.path.trim();
    const withExt = MARKDOWN_EXTENSIONS.has(path.posix.extname(trimmed).toLowerCase())
      ? trimmed
      : `${trimmed}.md`;

    const { relPath, absPath } = await resolveSafeVaultTarget(vault.absPath, withExt, {
      mustExist: false
    });
    if (fsSync.existsSync(absPath)) {
      throw new SpaceOperationError('ALREADY_EXISTS', `笔记已存在：${relPath}`, {
        statusCode: 409
      });
    }

    const title = stripMdExt(path.posix.basename(relPath));
    const initialContent =
      params.content !== undefined
        ? params.content
        : `# ${title}\n\n`;

    await atomicWriteTextFile(absPath, initialContent);
    const stat = await fs.stat(absPath);
    const mtimeMs = Math.floor(stat.mtimeMs);
    const sha256 = computeSha256(initialContent);

    await this.syncSingleNoteToKb(
      vault.absPath,
      relPath,
      absPath,
      initialContent,
      mtimeMs,
      stat.size,
      sha256
    );

    return await this.readNote(vault.id, relPath);
  }

  async createFolder(params: { vaultId?: string; path: string }): Promise<{ ok: true; path: string }> {
    const vault = await this.resolveAuthorizedVault(params.vaultId);
    const { relPath, absPath } = await resolveSafeVaultTarget(vault.absPath, params.path, {
      mustExist: false
    });
    await fs.mkdir(absPath, { recursive: true });
    return { ok: true, path: relPath };
  }

  async renameEntry(params: {
    vaultId?: string;
    oldPath: string;
    newPath: string;
    updateLinks?: boolean;
  }): Promise<{ ok: true; oldPath: string; newPath: string; updatedLinksCount: number }> {
    const vault = await this.resolveAuthorizedVault(params.vaultId);
    const src = await resolveSafeVaultTarget(vault.absPath, params.oldPath, { mustExist: true });
    const srcStat = await fs.stat(src.absPath);
    let normalizedNew = params.newPath.trim();
    if (
      srcStat.isFile() &&
      MARKDOWN_EXTENSIONS.has(path.posix.extname(src.relPath).toLowerCase()) &&
      !MARKDOWN_EXTENSIONS.has(path.posix.extname(normalizedNew).toLowerCase())
    ) {
      normalizedNew = `${normalizedNew}.md`;
    }

    const dest = await resolveSafeVaultTarget(vault.absPath, normalizedNew, { mustExist: false });
    if (src.relPath === dest.relPath) {
      return { ok: true, oldPath: src.relPath, newPath: dest.relPath, updatedLinksCount: 0 };
    }
    if (fsSync.existsSync(dest.absPath)) {
      throw new SpaceOperationError('ALREADY_EXISTS', `目标路径已存在：${dest.relPath}`, {
        statusCode: 409
      });
    }

    await fs.mkdir(path.dirname(dest.absPath), { recursive: true });
    await fs.rename(src.absPath, dest.absPath);

    let updatedLinksCount = 0;
    const isMarkdownFile =
      srcStat.isFile() && MARKDOWN_EXTENSIONS.has(path.posix.extname(src.relPath).toLowerCase());
    const shouldUpdateLinks = params.updateLinks !== false && srcStat.isFile();

    if (shouldUpdateLinks) {
      const { cache } = await this.ensureVaultIndex(vault, { forceRefresh: true });
      const oldBase = path.posix.basename(src.relPath);
      const newBase = path.posix.basename(dest.relPath);
      const oldTitle = isMarkdownFile ? stripMdExt(oldBase) : oldBase;
      const newTitle = isMarkdownFile ? stripMdExt(newBase) : newBase;
      const oldNoExt = isMarkdownFile ? stripMdExt(src.relPath) : src.relPath;
      const newNoExt = isMarkdownFile ? stripMdExt(dest.relPath) : dest.relPath;

      if (oldTitle !== newTitle || oldNoExt !== newNoExt) {
        const candidates = Array.from(new Set([oldNoExt, src.relPath, oldTitle])).sort(
          (a, b) => b.length - a.length
        );
        const pattern = new RegExp(
          `(!?\\[\\[)(${candidates.map(escapeRegExp).join('|')})((?:#[^\\]|]+)?(?:\\|[^\\]]+)?\\]\\])`,
          'g'
        );

        for (const entry of cache.entries.values()) {
          if (entry.relPath === dest.relPath) continue;
          const hasCandidate = entry.rawLinks.some(
            (l) =>
              l.target === oldTitle ||
              l.target === oldNoExt ||
              l.target === src.relPath
          );
          if (!hasCandidate) continue;
          try {
            const raw = await fs.readFile(entry.absPath, 'utf-8');
            const replaced = raw.replace(pattern, (_m, open: string, matched: string, tail: string) => {
              const replacementTarget =
                matched === src.relPath
                  ? dest.relPath
                  : matched === oldNoExt
                    ? newNoExt
                    : newTitle;
              return `${open}${replacementTarget}${tail}`;
            });
            if (replaced !== raw) {
              await atomicWriteTextFile(entry.absPath, replaced);
              updatedLinksCount += 1;
            }
          } catch {
            // Skip unreadable file
          }
        }
      }
    }

    // Refresh cache & KB entry for renamed note
    await this.ensureVaultIndex(vault, { forceRefresh: true });
    if (srcStat.isFile() && MARKDOWN_EXTENSIONS.has(path.posix.extname(dest.relPath).toLowerCase())) {
      try {
        const content = await fs.readFile(dest.absPath, 'utf-8');
        const st = await fs.stat(dest.absPath);
        await this.syncSingleNoteToKb(
          vault.absPath,
          dest.relPath,
          dest.absPath,
          content,
          Math.floor(st.mtimeMs),
          st.size,
          computeSha256(content)
        );
      } catch {
        // Non-fatal
      }
    }

    return {
      ok: true,
      oldPath: src.relPath,
      newPath: dest.relPath,
      updatedLinksCount
    };
  }

  async deleteEntry(params: {
    vaultId?: string;
    path: string;
    permanent?: boolean;
  }): Promise<{ ok: true; path: string; trashedTo?: string }> {
    const vault = await this.resolveAuthorizedVault(params.vaultId);
    const target = await resolveSafeVaultTarget(vault.absPath, params.path, { mustExist: true });

    if (params.permanent) {
      await fs.rm(target.absPath, { recursive: true, force: true });
      this.cache.delete(vault.id);
      return { ok: true, path: target.relPath };
    }

    const trashDir = path.join(vault.absPath, '.trash');
    await fs.mkdir(trashDir, { recursive: true });
    const baseName = path.basename(target.absPath);
    let trashDest = path.join(trashDir, baseName);
    if (fsSync.existsSync(trashDest)) {
      const ext = path.extname(baseName);
      const stem = ext ? baseName.slice(0, -ext.length) : baseName;
      const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
      trashDest = path.join(trashDir, `${stem}-${stamp}${ext}`);
    }
    await fs.rename(target.absPath, trashDest);
    this.cache.delete(vault.id);
    return {
      ok: true,
      path: target.relPath,
      trashedTo: toPosix(path.relative(vault.absPath, trashDest))
    };
  }

  async searchVault(params: {
    vaultId?: string;
    query?: string;
    tag?: string;
    limit?: number;
  }): Promise<{ ok: true; vaultId: string; hits: ObsidianSearchHit[]; total: number }> {
    const vault = await this.resolveAuthorizedVault(params.vaultId);
    const { cache } = await this.ensureVaultIndex(vault);
    const q = (params.query ?? '').trim();
    const tagFilter = (params.tag ?? '').trim().replace(/^#/, '').toLowerCase();
    const limit = Math.max(1, Math.min(params.limit ?? 60, 200));

    const terms = q
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    const hits: ObsidianSearchHit[] = [];

    for (const entry of cache.entries.values()) {
      if (tagFilter) {
        const hasTag = entry.tags.some(
          (t) => t.toLowerCase() === tagFilter || t.toLowerCase().startsWith(`${tagFilter}/`)
        );
        if (!hasTag) continue;
      }

      if (terms.length === 0) {
        hits.push({
          path: entry.relPath,
          title: entry.title,
          folder: entry.folder,
          mtimeMs: entry.mtimeMs,
          tags: entry.tags,
          matches: entry.excerpt ? [{ line: 1, text: entry.excerpt }] : [],
          score: entry.mtimeMs
        });
        continue;
      }

      let rawContent: string;
      try {
        rawContent = await fs.readFile(entry.absPath, 'utf-8');
      } catch {
        continue;
      }

      const lowerTitle = entry.title.toLowerCase();
      const lowerPath = entry.relPath.toLowerCase();
      const lowerContent = rawContent.toLowerCase();

      const allMatched = terms.every(
        (term) =>
          lowerTitle.includes(term) ||
          lowerPath.includes(term) ||
          lowerContent.includes(term)
      );
      if (!allMatched) continue;

      let score = 0;
      for (const term of terms) {
        if (lowerTitle === term) score += 100;
        else if (lowerTitle.includes(term)) score += 35;
        if (lowerPath.includes(term)) score += 12;
      }

      const matches: ObsidianSearchHit['matches'] = [];
      const lines = rawContent.replace(/\r\n?/g, '\n').split('\n');
      for (let i = 0; i < lines.length && matches.length < 4; i += 1) {
        const lowerLine = lines[i].toLowerCase();
        if (terms.some((term) => lowerLine.includes(term))) {
          matches.push({
            line: i + 1,
            text: lines[i].trim().slice(0, 200)
          });
          score += 5;
        }
      }

      hits.push({
        path: entry.relPath,
        title: entry.title,
        folder: entry.folder,
        mtimeMs: entry.mtimeMs,
        tags: entry.tags,
        matches,
        score
      });
    }

    hits.sort((a, b) => b.score - a.score || b.mtimeMs - a.mtimeMs);
    return {
      ok: true,
      vaultId: vault.id,
      hits: hits.slice(0, limit),
      total: hits.length
    };
  }

  async buildGraph(params: {
    vaultId?: string;
    focusPath?: string;
    depth?: number;
  }): Promise<ObsidianGraphData> {
    const vault = await this.resolveAuthorizedVault(params.vaultId);
    const { cache } = await this.ensureVaultIndex(vault);

    const nodesMap = new Map<string, ObsidianGraphNode>();
    const edgeWeights = new Map<string, number>();

    for (const entry of cache.entries.values()) {
      nodesMap.set(entry.relPath, {
        id: entry.relPath,
        label: entry.title,
        folder: entry.folder,
        exists: true,
        degree: 0,
        tags: entry.tags,
        mtimeMs: entry.mtimeMs
      });
    }

    for (const entry of cache.entries.values()) {
      for (const lnk of entry.rawLinks) {
        if (lnk.isEmbed) continue;
        const resolved = this.resolveTargetInCache(cache, lnk.target, entry.relPath);
        if (resolved.path && !resolved.isMarkdown) continue;

        const targetId = resolved.path ?? `unresolved:${lnk.target}`;
        if (targetId === entry.relPath) continue;

        if (!nodesMap.has(targetId)) {
          nodesMap.set(targetId, {
            id: targetId,
            label: lnk.target,
            folder: '',
            exists: false,
            degree: 0,
            tags: []
          });
        }

        const key = `${entry.relPath}\0${targetId}`;
        edgeWeights.set(key, (edgeWeights.get(key) ?? 0) + 1);
      }
    }

    const allEdges: ObsidianGraphEdge[] = [];
    for (const [key, count] of edgeWeights.entries()) {
      const [source, target] = key.split('\0');
      allEdges.push({ source, target, count });
      const sNode = nodesMap.get(source);
      const tNode = nodesMap.get(target);
      if (sNode) sNode.degree += 1;
      if (tNode) tNode.degree += 1;
    }

    let finalNodes = Array.from(nodesMap.values());
    let finalEdges = allEdges;

    if (params.focusPath) {
      const focusNorm = params.focusPath.replace(/\\/g, '/').replace(/^\/+/, '');
      const depth = Math.max(1, Math.min(params.depth ?? 1, 3));
      const allowed = new Set<string>([focusNorm]);
      let frontier = new Set<string>([focusNorm]);
      for (let d = 0; d < depth; d += 1) {
        const nextFrontier = new Set<string>();
        for (const edge of allEdges) {
          if (frontier.has(edge.source) && !allowed.has(edge.target)) {
            allowed.add(edge.target);
            nextFrontier.add(edge.target);
          }
          if (frontier.has(edge.target) && !allowed.has(edge.source)) {
            allowed.add(edge.source);
            nextFrontier.add(edge.source);
          }
        }
        frontier = nextFrontier;
        if (frontier.size === 0) break;
      }
      finalNodes = finalNodes.filter((n) => allowed.has(n.id));
      finalEdges = allEdges.filter((e) => allowed.has(e.source) && allowed.has(e.target));
    }

    const orphanCount = finalNodes.filter((n) => n.exists && n.degree === 0).length;
    const unresolvedCount = finalNodes.filter((n) => !n.exists).length;

    return {
      ok: true,
      vaultId: vault.id,
      nodes: finalNodes,
      edges: finalEdges,
      stats: {
        totalNotes: finalNodes.filter((n) => n.exists).length,
        totalEdges: finalEdges.length,
        orphanCount,
        unresolvedCount
      }
    };
  }

  async resolveLink(params: {
    vaultId?: string;
    target: string;
    fromPath?: string;
  }): Promise<ObsidianResolveLinkResult> {
    const vault = await this.resolveAuthorizedVault(params.vaultId);
    let cache = this.cache.get(vault.id);
    if (!cache) {
      cache = (await this.ensureVaultIndex(vault)).cache;
    }

    const raw = params.target.trim();
    const hashIdx = raw.indexOf('#');
    const cleanTarget = (hashIdx >= 0 ? raw.slice(0, hashIdx) : raw).trim();
    const heading = hashIdx >= 0 ? raw.slice(hashIdx + 1).trim() || undefined : undefined;

    if (!cleanTarget && params.fromPath) {
      return {
        ok: true,
        found: true,
        path: params.fromPath,
        isMarkdown: true,
        heading,
        suggestedPath: params.fromPath
      };
    }

    const resolved = this.resolveTargetInCache(cache, cleanTarget, params.fromPath);
    const fromDir = params.fromPath ? path.posix.dirname(params.fromPath) : '';
    const safeTarget = cleanTarget.replace(/^\/+/, '').replace(/\\/g, '/');
    const suggestedBase = MARKDOWN_EXTENSIONS.has(path.posix.extname(safeTarget).toLowerCase())
      ? safeTarget
      : `${safeTarget}.md`;
    const suggestedPath =
      !safeTarget.includes('/') && fromDir && fromDir !== '.'
        ? `${fromDir}/${suggestedBase}`
        : suggestedBase;

    return {
      ok: true,
      found: resolved.path !== null,
      path: resolved.path,
      isMarkdown: resolved.isMarkdown,
      heading,
      suggestedPath
    };
  }

  async resolveAssetFile(params: {
    vaultId?: string;
    path?: string;
    target?: string;
    fromPath?: string;
  }): Promise<ResolvedObsidianAssetFile> {
    const vault = await this.resolveAuthorizedVault(params.vaultId);
    let relPathToRead = params.path?.trim() ?? '';

    if (!relPathToRead && params.target) {
      let cache = this.cache.get(vault.id);
      if (!cache) {
        cache = (await this.ensureVaultIndex(vault)).cache;
      }
      let resolved = this.resolveTargetInCache(cache, params.target, params.fromPath);
      if (!resolved.path) {
        // Retry once after refreshing index in case user added the file externally
        cache = (await this.ensureVaultIndex(vault, { forceRefresh: true })).cache;
        resolved = this.resolveTargetInCache(cache, params.target, params.fromPath);
      }
      if (!resolved.path) {
        throw new SpaceOperationError('NOT_FOUND', `找不到附件：${params.target}`, {
          statusCode: 404
        });
      }
      relPathToRead = resolved.path;
    }

    const target = await resolveSafeVaultTarget(vault.absPath, relPathToRead, { mustExist: true });
    const stat = await fs.stat(target.absPath);
    if (!stat.isFile()) {
      throw new SpaceOperationError('VALIDATION_ERROR', '目标不是文件。', { statusCode: 400 });
    }

    const info = classifyObsidianFile(target.relPath);
    return {
      vaultId: vault.id,
      absPath: target.absPath,
      relPath: target.relPath,
      fileName: path.posix.basename(target.relPath),
      ext: info.ext,
      fileKind: info.kind,
      contentType: info.mimeType,
      size: stat.size,
      mtimeMs: Math.floor(stat.mtimeMs),
      isSvg: info.ext === '.svg',
      isSandboxAsset: info.isSandboxAsset,
      canTranscodeImageOnDarwin: info.canTranscodeImageOnDarwin
    };
  }

  async readAsset(params: {
    vaultId?: string;
    path?: string;
    target?: string;
    fromPath?: string;
  }): Promise<{ buffer: Buffer; contentType: string; relPath: string; isSvg: boolean }> {
    const resolved = await this.resolveAssetFile(params);
    if (resolved.size > MAX_UPLOAD_ASSET_BYTES) {
      throw new SpaceOperationError('PAYLOAD_TOO_LARGE', '附件超过 64MB 缓冲读取限制，请使用流式接口读取。', {
        statusCode: 413
      });
    }
    const buffer = await fs.readFile(resolved.absPath);
    return {
      buffer,
      contentType: resolved.contentType,
      relPath: resolved.relPath,
      isSvg: resolved.isSvg
    };
  }

  async transcodeImageToJpegOnDarwin(resolved: ResolvedObsidianAssetFile): Promise<Buffer> {
    if (process.platform !== 'darwin' || !resolved.canTranscodeImageOnDarwin) {
      throw new SpaceOperationError('UNSUPPORTED_ASSET', '当前环境不支持实时图片转码。', {
        statusCode: 415
      });
    }
    if (resolved.size > MAX_TRANSCODE_IMAGE_BYTES) {
      throw new SpaceOperationError('PAYLOAD_TOO_LARGE', '图片体积过大，暂不支持实时转码预览。', {
        statusCode: 413
      });
    }
    const tmpOut = path.join(os.tmpdir(), `czero-obs-preview-${crypto.randomUUID()}.jpg`);
    try {
      await execFileAsync(
        '/usr/bin/sips',
        ['-s', 'format', 'jpeg', '-s', 'formatOptions', '90', resolved.absPath, '--out', tmpOut],
        { timeout: 15_000 }
      );
      return await fs.readFile(tmpOut);
    } catch {
      throw new SpaceOperationError('UNSUPPORTED_ASSET', '图片转码失败，请尝试下载或用系统默认应用打开。', {
        statusCode: 415
      });
    } finally {
      await fs.rm(tmpOut, { force: true }).catch(() => undefined);
    }
  }

  async readFileDetail(
    vaultId: string | undefined,
    rawRelPath: string
  ): Promise<ObsidianFileDetail> {
    const vault = await this.resolveAuthorizedVault(vaultId);
    const { relPath, absPath } = await resolveSafeVaultTarget(vault.absPath, rawRelPath, {
      mustExist: true
    });

    const stat = await fs.stat(absPath);
    if (!stat.isFile()) {
      throw new SpaceOperationError('VALIDATION_ERROR', `目标不是文件：${relPath}`, {
        statusCode: 400
      });
    }

    let cache = this.cache.get(vault.id);
    if (!cache) {
      cache = (await this.ensureVaultIndex(vault)).cache;
    }

    const info = classifyObsidianFile(relPath);
    const fileName = path.posix.basename(relPath);
    const folderRaw = path.posix.dirname(relPath);
    const folder = folderRaw === '.' ? '' : folderRaw;
    const mtimeMs = Math.floor(stat.mtimeMs);
    const assetUrl = `/api/obsidian/asset?vaultId=${encodeURIComponent(vault.id)}&path=${encodeURIComponent(relPath)}`;
    const downloadUrl = `${assetUrl}&download=1`;

    // Find all Markdown notes referencing or embedding this file
    const backlinks: ObsidianBacklink[] = [];
    for (const [otherPath, otherEntry] of cache.entries.entries()) {
      if (otherPath === relPath) continue;
      for (const lnk of otherEntry.rawLinks) {
        const resolved = this.resolveTargetInCache(cache, lnk.target, otherPath);
        if (resolved.path === relPath) {
          backlinks.push({
            sourcePath: otherPath,
            sourceTitle: otherEntry.title,
            line: lnk.line,
            excerpt: lnk.lineText
          });
        }
      }
    }
    backlinks.sort((a, b) => a.sourceTitle.localeCompare(b.sourceTitle, 'zh-CN'));

    const detail: ObsidianFileDetail = {
      vaultId: vault.id,
      path: relPath,
      name: fileName,
      folder,
      extension: info.ext,
      fileKind: info.kind,
      mimeType: info.mimeType,
      typeLabel: info.label,
      mtimeMs,
      size: stat.size,
      assetUrl,
      downloadUrl,
      highlightLang: info.highlightLang,
      backlinks,
      canOpenExternally: !info.isDangerousExecutable
    };

    const readLeadingSlice = async (
      maxBytes: number
    ): Promise<{ buffer: Buffer; truncated: boolean }> => {
      const fh = await fs.open(absPath, 'r');
      try {
        const toRead = Math.min(stat.size, maxBytes);
        const buf = Buffer.allocUnsafe(toRead);
        let offset = 0;
        while (offset < toRead) {
          const { bytesRead } = await fh.read(buf, offset, toRead - offset, offset);
          if (bytesRead === 0) break;
          offset += bytesRead;
        }
        return {
          buffer: offset === toRead ? buf : buf.subarray(0, offset),
          truncated: stat.size > maxBytes
        };
      } finally {
        await fh.close();
      }
    };

    const isTextLikeDoc =
      info.kind === 'text' ||
      info.kind === 'markdown' ||
      info.ext === '.html' ||
      info.ext === '.htm' ||
      info.ext === '.csv' ||
      info.ext === '.tsv' ||
      info.ext === '.canvas';

    if (isTextLikeDoc) {
      const { buffer, truncated } = await readLeadingSlice(MAX_TEXT_PREVIEW_BYTES);
      if (looksLikeBinaryBuffer(buffer)) {
        detail.fileKind = 'binary';
      } else {
        let decoded = decodeBufferSmart(buffer);
        if (info.ext === '.csv' || info.ext === '.tsv') {
          const parsedTable = parseDelimitedTable(decoded, info.ext === '.tsv' ? '\t' : ',');
          detail.sheets = [
            {
              name: fileName,
              rows: parsedTable.rows,
              truncated: truncated || parsedTable.truncated
            }
          ];
        } else if (info.ext === '.canvas') {
          const canvas = parseObsidianCanvasPreview(decoded);
          detail.canvasNodes = canvas.nodes;
          detail.canvasEdgeCount = canvas.edgeCount;
          decoded = canvas.formattedJson;
        } else if ((info.ext === '.json' || info.ext === '.excalidraw') && !truncated) {
          try {
            decoded = JSON.stringify(JSON.parse(decoded), null, 2);
          } catch {
            // Keep raw JSON text if invalid
          }
        }
        detail.textContent = decoded;
        detail.textTruncated = truncated;
      }
    } else if (info.ext === '.docx' && stat.size <= MAX_OFFICE_PREVIEW_BYTES) {
      try {
        const buffer = await fs.readFile(absPath);
        detail.textContent = extractDocxText(buffer);
      } catch {
        // Non-fatal: fall back to download / external open
      }
    } else if (info.ext === '.xlsx' && stat.size <= MAX_OFFICE_PREVIEW_BYTES) {
      try {
        const buffer = await fs.readFile(absPath);
        detail.sheets = extractXlsxSheets(buffer);
      } catch {
        // Non-fatal
      }
    } else if (info.ext === '.pptx' && stat.size <= MAX_OFFICE_PREVIEW_BYTES) {
      try {
        const buffer = await fs.readFile(absPath);
        detail.slides = extractPptxSlides(buffer);
      } catch {
        // Non-fatal
      }
    }

    return detail;
  }

  async openEntryExternally(params: {
    vaultId?: string;
    path: string;
    mode?: 'open' | 'reveal';
  }): Promise<{ ok: true; path: string; mode: 'open' | 'reveal' }> {
    const vault = await this.resolveAuthorizedVault(params.vaultId);
    const target = await resolveSafeVaultTarget(vault.absPath, params.path, { mustExist: true });
    const mode = params.mode ?? 'open';
    const info = classifyObsidianFile(target.relPath);

    if (mode === 'open' && info.isDangerousExecutable) {
      throw new SpaceOperationError(
        'EXECUTABLE_OPEN_FORBIDDEN',
        '出于安全考虑，不允许直接执行脚本或可执行文件，请改用「在文件夹中显示」。',
        { statusCode: 403 }
      );
    }

    const platform = process.platform;
    try {
      if (platform === 'darwin') {
        await execFileAsync('open', mode === 'reveal' ? ['-R', target.absPath] : [target.absPath], {
          timeout: 10_000
        });
      } else if (platform === 'win32') {
        const args = mode === 'reveal' ? [`/select,${target.absPath}`] : [target.absPath];
        await execFileAsync('explorer.exe', args, { timeout: 10_000 });
      } else {
        const dest = mode === 'reveal' ? path.dirname(target.absPath) : target.absPath;
        await execFileAsync('xdg-open', [dest], { timeout: 10_000 });
      }
    } catch (err) {
      throw new SpaceOperationError(
        'OPEN_EXTERNAL_FAILED',
        `调用系统应用打开失败：${err instanceof Error ? err.message : String(err)}`,
        { statusCode: 500 }
      );
    }

    return { ok: true, path: target.relPath, mode };
  }

  async uploadAsset(params: {
    vaultId?: string;
    fileName: string;
    base64Data: string;
    fromPath?: string;
  }): Promise<{ ok: true; path: string; fileName: string; wikiEmbed: string; assetUrl: string }> {
    const vault = await this.resolveAuthorizedVault(params.vaultId);
    const cleanedName = path
      .basename(params.fileName.trim())
      .replace(/[^\p{L}\p{N}._-]/gu, '_');
    const ext = path.extname(cleanedName).toLowerCase();
    if (!isUploadableObsidianAssetExt(ext)) {
      throw new SpaceOperationError(
        'UNSUPPORTED_ASSET',
        `暂仅支持上传常见图片/视频/音频/PDF 附件（png/jpg/webp/gif/heic/mp4/mov/webm/mp3/pdf 等），不支持 "${ext || '未知'}"。`,
        { statusCode: 400 }
      );
    }

    // Strip optional data URL prefix
    const rawBase64 = params.base64Data.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(rawBase64, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_UPLOAD_ASSET_BYTES) {
      throw new SpaceOperationError('PAYLOAD_TOO_LARGE', '附件大小无效或超过 64MB 限制。', {
        statusCode: 413
      });
    }

    // Respect Obsidian `.obsidian/app.json` attachmentFolderPath if present (read-only)
    let attachFolder = 'attachments';
    try {
      const appJsonRaw = await fs.readFile(
        path.join(vault.absPath, '.obsidian', 'app.json'),
        'utf-8'
      );
      const appJson = JSON.parse(appJsonRaw) as { attachmentFolderPath?: unknown };
      if (typeof appJson.attachmentFolderPath === 'string' && appJson.attachmentFolderPath.trim()) {
        const cfg = appJson.attachmentFolderPath.trim();
        const noteDir = params.fromPath ? path.posix.dirname(params.fromPath) : '';
        if (cfg === './' || cfg === '.') {
          attachFolder = noteDir && noteDir !== '.' ? noteDir : '';
        } else if (cfg.startsWith('./')) {
          const sub = cfg.slice(2).replace(/^\/+|\/+$/g, '');
          attachFolder = noteDir && noteDir !== '.' ? `${noteDir}/${sub}` : sub;
        } else if (cfg === '/') {
          attachFolder = '';
        } else {
          attachFolder = cfg.replace(/^\/+|\/+$/g, '');
        }
      }
    } catch {
      // Fallback to `attachments`
    }

    const stem = cleanedName.slice(0, -ext.length) || 'pasted-image';
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    const finalName = `${stem}-${stamp}${ext}`;
    const relCandidate = attachFolder ? `${attachFolder}/${finalName}` : finalName;

    const target = await resolveSafeVaultTarget(vault.absPath, relCandidate, { mustExist: false });
    await atomicWriteBinaryFile(target.absPath, buffer);

    const cache = this.cache.get(vault.id);
    if (cache && !cache.assetPaths.includes(target.relPath)) {
      cache.assetPaths.push(target.relPath);
    }

    return {
      ok: true,
      path: target.relPath,
      fileName: finalName,
      wikiEmbed: `![[${finalName}]]`,
      assetUrl: `/api/obsidian/asset?vaultId=${encodeURIComponent(vault.id)}&path=${encodeURIComponent(target.relPath)}`
    };
  }
}

export function createObsidianVaultService(
  options: ObsidianVaultServiceOptions
): ObsidianVaultService {
  return new ObsidianVaultService(options);
}
