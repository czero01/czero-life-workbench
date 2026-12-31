import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isPersonalBill, isPrivatePath, isReadableFolder, localRoots } from './local-files.js';

export type LocalDocsFolderKind =
  | 'notes'
  | 'logseq'
  | 'notion-export'
  | 'reading-export'
  | 'documents'
  | 'desktop';

export type AgentLogPlatformId =
  | 'codex'
  | 'claude-code'
  | 'opencode'
  | 'antigravity'
  | 'cursor'
  | 'gemini-cli';

export interface DiscoveredObsidianVault {
  id: string;
  name: string;
  path: string;
  displayPath: string;
  source: 'obsidian-config' | 'icloud' | 'documents-scan';
  isOpen?: boolean;
  estimatedMarkdownFiles: number;
  recommendedConnectorId: 'local-docs';
}

export interface DiscoveredLocalDocsFolder {
  id: string;
  name: string;
  path: string;
  displayPath: string;
  kind: LocalDocsFolderKind;
  estimatedFiles: number;
  recommendedConnectorId: 'local-docs';
}

export interface DiscoveredAgentLogSource {
  id: string;
  agentId: AgentLogPlatformId;
  agentName: string;
  path: string;
  displayPath: string;
  formats: string[];
  estimatedSessions: number;
  description: string;
  recommendedConnectorId: 'agent-logs';
}

export interface ExternalFeedPreset {
  id: string;
  name: string;
  icon: string;
  category: string;
  description: string;
  keywords: string[];
  rssUrls: string[];
  recommendedConnectorId: 'industry-radar';
}

export interface LocalDiscoverySummary {
  obsidianVaultCount: number;
  localDocsFolderCount: number;
  agentLogSourceCount: number;
  externalFeedPresetCount: number;
  totalLocalCandidates: number;
}

export interface LocalDiscoveryResult {
  scannedAt: string;
  platform: NodeJS.Platform;
  obsidianVaults: DiscoveredObsidianVault[];
  localDocsFolders: DiscoveredLocalDocsFolder[];
  agentLogSources: DiscoveredAgentLogSource[];
  externalFeedPresets: ExternalFeedPreset[];
  summary: LocalDiscoverySummary;
}

export interface LocalDiscoveryOptions {
  homeDir?: string;
  platform?: NodeJS.Platform;
  spaceDir?: string;
  maxCandidatesPerGroup?: number;
}

const HARD_EXCLUDED_DIR_NAMES = new Set([
  '.secrets',
  '.vault',
  '.backups',
  '.git',
  'node_modules',
  '.ssh',
  '.gnupg',
  '.aws',
  '.trash',
  '.Trash',
  '.obsidian',
  'dist',
  'build',
  'Cache',
  'GPUCache',
  'Code Cache',
  'CachedData',
  'Crashpad',
  'Cookies',
  'Local Storage',
  'Session Storage',
  'IndexedDB',
  'blob_storage',
  'auth',
  'credentials',
  'tokens',
  'keychain'
]);

const SENSITIVE_NAME_PATTERN =
  /(^|[._-])(env|secrets?|tokens?|credentials?|auth|keychain|cookies?|password|id_rsa|id_ed25519|vault(?:\.enc)?|mcp_oauth_tokens|byok-secrets)(\.|$)|\.(?:pb|sqlite3?|db|vscdb)(?:-(?:wal|shm))?$/i;

const DOC_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.docx',
  '.pdf',
  '.html',
  '.htm',
  '.json',
  '.csv'
]);

export const EXTERNAL_FEED_PRESETS: readonly ExternalFeedPreset[] = [
  {
    id: 'ai-tech',
    name: 'AI 与前沿工程雷达',
    icon: '🤖',
    category: 'AI / Tech',
    description: '追踪 AI Agent、MCP、开源生态与前端/系统工程精选博客。',
    keywords: ['AI Agent', 'MCP', '大模型', '开源', '个人知识库'],
    rssUrls: [
      'https://www.ruanyifeng.com/blog/atom.xml',
      'https://hnrss.org/frontpage',
      'https://openai.com/news/rss.xml'
    ],
    recommendedConnectorId: 'industry-radar'
  },
  {
    id: 'design-product',
    name: '产品设计与数字效率',
    icon: '✨',
    category: 'Design / Product',
    description: '精选效率工具、产品设计方法论与数字生活方式文章。',
    keywords: ['产品设计', '效率工具', '工作流', 'UX', 'AI 工具'],
    rssUrls: [
      'https://sspai.com/feed',
      'https://www.ifanr.com/feed'
    ],
    recommendedConnectorId: 'industry-radar'
  },
  {
    id: 'indie-maker',
    name: '独立开发与创作者增长',
    icon: '🚀',
    category: 'Indie Maker',
    description: '聚焦独立产品上线、SaaS 出海与个体创作者实战动态。',
    keywords: ['独立开发', 'SaaS', '出海', 'Show HN', '增长'],
    rssUrls: [
      'https://www.ruanyifeng.com/blog/atom.xml',
      'https://sspai.com/feed',
      'https://hnrss.org/newest?q=Show+HN'
    ],
    recommendedConnectorId: 'industry-radar'
  },
  {
    id: 'finance-macro',
    name: '商业科技与宏观洞察',
    icon: '📊',
    category: 'Finance / Macro',
    description: '汇总科技产业、创投动态与宏观商业趋势公开订阅流。',
    keywords: ['科技产业', '宏观经济', '创投', '财报', '商业模式'],
    rssUrls: [
      'https://36kr.com/feed',
      'https://www.huxiu.com/rss/0.xml'
    ],
    recommendedConnectorId: 'industry-radar'
  }
];

function slugifyId(prefix: string, raw: string): string {
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base ? `${prefix}-${base}` : prefix;
}

export function formatDisplayPath(targetPath: string, homeDir: string): string {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedHome = path.resolve(homeDir);
  if (resolvedTarget === resolvedHome) {
    return '~';
  }
  const homeWithSep = resolvedHome.endsWith(path.sep)
    ? resolvedHome
    : resolvedHome + path.sep;
  if (resolvedTarget.startsWith(homeWithSep)) {
    const rel = resolvedTarget.slice(homeWithSep.length).split(path.sep).join('/');
    return `~/${rel}`;
  }
  return resolvedTarget.split(path.sep).join('/');
}

const isExistingDirectory = isReadableFolder;

async function countMatchingFilesBounded(
  rootDir: string,
  options: {
    extensions: Set<string>;
    maxDepth: number;
    maxCount: number;
    skipPaths?: Set<string>;
    fileNameFilter?: (name: string, fullPath: string) => boolean;
  }
): Promise<number> {
  let count = 0;

  const walk = async (currentDir: string, depth: number): Promise<void> => {
    if (depth > options.maxDepth || count >= options.maxCount) return;
    const resolvedCurrent = path.resolve(currentDir);
    if (options.skipPaths?.has(resolvedCurrent)) return;

    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (count >= options.maxCount) break;
      if (entry.isSymbolicLink()) continue;
      if (HARD_EXCLUDED_DIR_NAMES.has(entry.name)) continue;
      if (SENSITIVE_NAME_PATTERN.test(entry.name) || isPrivatePath(entry.name) || isPersonalBill(entry.name)) continue;

      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') && entry.name !== '.system_generated') {
          continue;
        }
        if (path.basename(currentDir) === '.system_generated' && entry.name !== 'logs') {
          continue;
        }
        await walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!options.extensions.has(ext)) continue;
        if (options.fileNameFilter && !options.fileNameFilter(entry.name, fullPath)) {
          continue;
        }
        count += 1;
      }
    }
  };

  await walk(rootDir, 0);
  return count;
}

function getObsidianConfigPath(homeDir: string, platform: NodeJS.Platform): string {
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'obsidian', 'obsidian.json');
  }
  if (platform === 'win32') {
    const roaming = homeDir === os.homedir() && process.env.APPDATA
      ? process.env.APPDATA : path.join(homeDir, 'AppData', 'Roaming');
    return path.join(roaming, 'obsidian', 'obsidian.json');
  }
  return path.join(homeDir, '.config', 'obsidian', 'obsidian.json');
}

async function discoverObsidianVaults(
  homeDir: string,
  platform: NodeJS.Platform,
  maxCandidates: number
): Promise<DiscoveredObsidianVault[]> {
  const results: DiscoveredObsidianVault[] = [];
  const seenPaths = new Set<string>();
  const usedIds = new Set<string>();

  const registerVault = async (
    vaultPath: string,
    source: DiscoveredObsidianVault['source'],
    isOpen?: boolean
  ): Promise<void> => {
    if (results.length >= maxCandidates) return;
    const resolved = path.resolve(vaultPath);
    if (seenPaths.has(resolved)) return;
    if (!(await isExistingDirectory(resolved))) return;

    seenPaths.add(resolved);
    const name = path.basename(resolved) || 'Obsidian Vault';
    let id = slugifyId('obsidian', name);
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${slugifyId('obsidian', name)}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);

    const estimatedMarkdownFiles = await countMatchingFilesBounded(resolved, {
      extensions: new Set(['.md', '.markdown']),
      maxDepth: 3,
      maxCount: 200
    });

    results.push({
      id,
      name,
      path: resolved,
      displayPath: formatDisplayPath(resolved, homeDir),
      source,
      ...(isOpen !== undefined ? { isOpen } : {}),
      estimatedMarkdownFiles,
      recommendedConnectorId: 'local-docs'
    });
  };

  // 1. Read Obsidian's vault path registry (obsidian.json contains only vault paths & timestamps, no secrets)
  const configPath = getObsidianConfigPath(homeDir, platform);
  try {
    if (isPrivatePath(await fs.realpath(configPath)) || !(await fs.lstat(configPath)).isFile()) {
      throw new Error('跳过受保护的配置路径');
    }
    const raw = await fs.readFile(configPath, 'utf-8');
    const parsed = JSON.parse(raw) as {
      vaults?: Record<string, { path?: unknown; open?: unknown; ts?: unknown }>;
    };
    if (parsed && typeof parsed === 'object' && parsed.vaults && typeof parsed.vaults === 'object') {
      const entries = Object.values(parsed.vaults).sort((a, b) => {
        const openDiff = Number(Boolean(b?.open)) - Number(Boolean(a?.open));
        if (openDiff !== 0) return openDiff;
        return Number(b?.ts ?? 0) - Number(a?.ts ?? 0);
      });
      for (const entry of entries) {
        if (typeof entry?.path === 'string' && entry.path.trim().length > 0) {
          await registerVault(entry.path.trim(), 'obsidian-config', entry.open === true);
        }
      }
    }
  } catch {
    // Missing or unreadable obsidian.json is completely normal
  }

  // 2. macOS iCloud Obsidian folder
  if (platform === 'darwin') {
    const icloudRoot = path.join(
      homeDir,
      'Library',
      'Mobile Documents',
      'iCloud~md~obsidian',
      'Documents'
    );
    if (await isExistingDirectory(icloudRoot)) {
      try {
        const children = await fs.readdir(icloudRoot, { withFileTypes: true });
        for (const child of children) {
          if (!child.isDirectory() || child.name.startsWith('.')) continue;
          const childPath = path.join(icloudRoot, child.name);
          const hasObsidianMeta = await isExistingDirectory(path.join(childPath, '.obsidian'));
          const mdCount = hasObsidianMeta
            ? 1
            : await countMatchingFilesBounded(childPath, {
                extensions: new Set(['.md', '.markdown']),
                maxDepth: 2,
                maxCount: 5
              });
          if (hasObsidianMeta || mdCount > 0) {
            await registerVault(childPath, 'icloud');
          }
        }
      } catch {
        // Ignore permission errors on iCloud folder
      }
    }
  }

  // 3. Common Obsidian vault paths & direct children of ~/Documents containing .obsidian/
  const standardCandidates = [
    path.join(homeDir, 'Documents', 'Obsidian'),
    path.join(homeDir, 'Documents', 'Obsidian Vault'),
    path.join(homeDir, 'Obsidian'),
    path.join(homeDir, 'Obsidian Vault')
  ];
  for (const candidate of standardCandidates) {
    if (await isExistingDirectory(candidate)) {
      await registerVault(candidate, 'documents-scan');
    }
  }

  for (const documentsDir of localRoots({ homeDir, platform }).documents) {
    if (!(await isExistingDirectory(documentsDir))) continue;
    try {
      const children = await fs.readdir(documentsDir, { withFileTypes: true });
      for (const child of children) {
        if (results.length >= maxCandidates) break;
        if (!child.isDirectory() || child.name.startsWith('.')) continue;
        const childPath = path.join(documentsDir, child.name);
        if (await isExistingDirectory(path.join(childPath, '.obsidian'))) {
          await registerVault(childPath, 'documents-scan');
        }
      }
    } catch {
      // Ignore permission errors
    }
  }

  return results;
}

async function discoverLocalDocsFolders(
  homeDir: string,
  obsidianPaths: Set<string>,
  spaceDir: string | undefined,
  maxCandidates: number,
  platform: NodeJS.Platform
): Promise<DiscoveredLocalDocsFolder[]> {
  const candidates: Array<{ relPath: string; name: string; kind: LocalDocsFolderKind; requireFiles: boolean }> = [
    { relPath: path.join('Documents', 'Notes'), name: '本地笔记 (Documents/Notes)', kind: 'notes', requireFiles: false },
    { relPath: path.join('Documents', '笔记'), name: '本地笔记 (Documents/笔记)', kind: 'notes', requireFiles: false },
    { relPath: 'Notes', name: '个人笔记 (Notes)', kind: 'notes', requireFiles: false },
    { relPath: 'Logseq', name: 'Logseq 笔记库', kind: 'logseq', requireFiles: false },
    { relPath: path.join('Documents', 'Logseq'), name: 'Logseq 笔记库', kind: 'logseq', requireFiles: false },
    { relPath: path.join('Documents', 'Notion'), name: 'Notion 导出目录', kind: 'notion-export', requireFiles: false },
    { relPath: path.join('Documents', 'Notion Export'), name: 'Notion 导出目录', kind: 'notion-export', requireFiles: false },
    { relPath: path.join('Documents', 'Flomo'), name: 'Flomo 导出笔记', kind: 'reading-export', requireFiles: false },
    { relPath: path.join('Documents', 'WeRead'), name: '微信读书笔记', kind: 'reading-export', requireFiles: false },
    { relPath: path.join('Documents', '微信读书'), name: '微信读书笔记', kind: 'reading-export', requireFiles: false },
    { relPath: 'Documents', name: '文稿目录 (Documents)', kind: 'documents', requireFiles: true },
    { relPath: 'Desktop', name: '桌面文档 (Desktop)', kind: 'desktop', requireFiles: true }
  ];

  const roots = localRoots({ homeDir, platform });
  const appFolders = candidates.filter((c) => c.relPath.startsWith('Documents' + path.sep));
  for (const root of [...roots.documents, ...roots.downloads, ...roots.desktops]) {
    for (const folder of appFolders) {
      candidates.push({ ...folder, relPath: path.join(root, path.basename(folder.relPath)) });
    }
    const children = await isReadableFolder(root)
      ? await fs.readdir(root, { withFileTypes: true }).catch(() => []) : [];
    for (const child of children) {
      if (!child.isDirectory() || child.name.startsWith('.') || isPrivatePath(child.name)) continue;
      const kind = /^(?:flomo|浮墨笔记|微信读书|weread)/i.test(child.name) ? 'reading-export'
        : /^(?:notion[-_ ]?export|notion 导出)/i.test(child.name) ? 'notion-export'
        : /^logseq/i.test(child.name) ? 'logseq' : null;
      if (kind) candidates.push({ relPath: path.join(root, child.name), name: child.name, kind, requireFiles: true });
    }
  }
  for (const dir of [...roots.documents, ...roots.desktops]) {
    const desktop = roots.desktops.includes(dir);
    candidates.push({ relPath: dir, name: desktop ? '桌面' : '文档', kind: desktop ? 'desktop' : 'documents', requireFiles: true });
  }

  const skipPaths = new Set<string>(obsidianPaths);
  if (spaceDir) {
    skipPaths.add(path.resolve(spaceDir));
  }

  const results: DiscoveredLocalDocsFolder[] = [];
  const seen = new Set<string>();
  const usedIds = new Set<string>();

  for (const cand of candidates) {
    if (results.length >= maxCandidates) break;
    const fullPath = path.resolve(homeDir, cand.relPath);
    if (seen.has(fullPath) || obsidianPaths.has(fullPath)) continue;
    if (!(await isExistingDirectory(fullPath))) continue;

    const estimatedFiles = await countMatchingFilesBounded(fullPath, {
      extensions: DOC_EXTENSIONS,
      maxDepth: cand.kind === 'documents' || cand.kind === 'desktop' ? 2 : 3,
      maxCount: 200,
      skipPaths
    });

    if (cand.requireFiles && estimatedFiles === 0) {
      continue;
    }

    seen.add(fullPath);
    let id = slugifyId('docs', cand.relPath);
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${slugifyId('docs', cand.relPath)}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);

    results.push({
      id,
      name: cand.name,
      path: fullPath,
      displayPath: formatDisplayPath(fullPath, homeDir),
      kind: cand.kind,
      estimatedFiles,
      recommendedConnectorId: 'local-docs'
    });
  }

  return results;
}

/** Prefer app libraries. Show broad document folders separately so they can be deselected. */
export async function discoverDocumentFolders(options: LocalDiscoveryOptions = {}) {
  const home = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const vaults = await discoverObsidianVaults(home, platform, 32);
  const folders = await discoverLocalDocsFolders(home, new Set(vaults.map((v) => v.path)), options.spaceDir, 48, platform);
  return [
    ...vaults.map((v) => ({
      path: v.path,
      displayPath: v.displayPath,
      name: v.name,
      kind: 'obsidian',
      estimatedFiles: v.estimatedMarkdownFiles
    })),
    ...folders.filter((f) => f.estimatedFiles > 0).map((f) => ({
      path: f.path,
      displayPath: f.displayPath,
      name: path.basename(f.path),
      kind: f.kind,
      estimatedFiles: f.estimatedFiles
    }))
  ];
}

interface AgentLogProbeSpec {
  agentId: AgentLogPlatformId;
  agentName: string;
  candidatePaths: (homeDir: string, platform: NodeJS.Platform) => string[];
  formats: string[];
  extensions: Set<string>;
  description: string;
  maxDepth: number;
  fileNameFilter?: (name: string, fullPath: string) => boolean;
  requireNonEmptyMatch?: boolean;
}

const AGENT_LOG_PROBES: readonly AgentLogProbeSpec[] = [
  {
    agentId: 'codex',
    agentName: 'Codex CLI',
    candidatePaths: (h) => [
      path.join(h, '.codex', 'sessions'),
      path.join(h, '.codex', 'archived_sessions')
    ],
    formats: ['jsonl'],
    extensions: new Set(['.jsonl']),
    description: 'Codex 本地历史会话记录（rollout JSONL），自动忽略 auth.json 与凭据文件。',
    maxDepth: 4
  },
  {
    agentId: 'claude-code',
    agentName: 'Claude Code',
    candidatePaths: (h) => [path.join(h, '.claude', 'projects')],
    formats: ['jsonl'],
    extensions: new Set(['.jsonl']),
    description: 'Claude Code 本地项目对话记录（JSONL），自动剔除工具原始输出。',
    maxDepth: 3
  },
  {
    agentId: 'opencode',
    agentName: 'OpenCode',
    candidatePaths: (h) => [
      path.join(h, '.local', 'share', 'opencode', 'storage', 'session'),
      path.join(h, '.local', 'share', 'opencode', 'sessions'),
      path.join(h, '.opencode', 'sessions')
    ],
    formats: ['json', 'jsonl'],
    extensions: new Set(['.json', '.jsonl']),
    description: 'OpenCode 本地会话存储记录，提取有价值的问答与方案摘要。',
    maxDepth: 3
  },
  {
    agentId: 'antigravity',
    agentName: 'Antigravity',
    candidatePaths: (h) => [path.join(h, '.gemini', 'antigravity', 'brain')],
    formats: ['jsonl', 'md'],
    extensions: new Set(['.jsonl', '.md']),
    description: 'Antigravity 本地对话转录（transcript.jsonl）与沉淀的 Markdown 产物。',
    maxDepth: 4,
    fileNameFilter: (name, fullPath) => {
      if (name === 'transcript.jsonl') return true;
      if (name.endsWith('.md') && !fullPath.includes(`${path.sep}scratch${path.sep}`)) {
        return true;
      }
      return false;
    }
  },
  {
    agentId: 'cursor',
    agentName: 'Cursor',
    candidatePaths: (h) => [path.join(h, '.cursor', 'projects')],
    formats: ['jsonl', 'md'],
    extensions: new Set(['.jsonl', '.md']),
    description: 'Cursor 本地 Agent 对话转录记录（agent-transcripts）。',
    maxDepth: 4,
    fileNameFilter: (_name, fullPath) =>
      fullPath.includes('agent-transcripts') || fullPath.includes('transcripts'),
    requireNonEmptyMatch: true
  },
  {
    agentId: 'gemini-cli',
    agentName: 'Gemini CLI',
    candidatePaths: (h) => [path.join(h, '.gemini', 'tmp')],
    formats: ['json'],
    extensions: new Set(['.json']),
    description: 'Gemini CLI 本地会话记录（chats/*.json）。',
    maxDepth: 3,
    fileNameFilter: (_name, fullPath) => fullPath.includes(`${path.sep}chats${path.sep}`),
    requireNonEmptyMatch: true
  }
];

export async function discoverAgentLogSources(
  homeDir: string,
  platform: NodeJS.Platform,
  maxCandidates = 12,
  requestedSources?: ReadonlySet<string>
): Promise<DiscoveredAgentLogSource[]> {
  const results: DiscoveredAgentLogSource[] = [];
  const seenPaths = new Set<string>();

  for (const probe of AGENT_LOG_PROBES) {
    if (requestedSources && !requestedSources.has(probe.agentId)) continue;
    if (results.length >= maxCandidates) break;
    const candidates = probe.candidatePaths(homeDir, platform);
    const env = homeDir === os.homedir() ? process.env : {};
    if (probe.agentId === 'codex' && env.CODEX_HOME) candidates.unshift(path.join(env.CODEX_HOME, 'sessions'), path.join(env.CODEX_HOME, 'archived_sessions'));
    if (probe.agentId === 'claude-code' && env.CLAUDE_CONFIG_DIR) candidates.unshift(path.join(env.CLAUDE_CONFIG_DIR, 'projects'));
    if (probe.agentId === 'opencode') {
      if (env.XDG_DATA_HOME) candidates.unshift(path.join(env.XDG_DATA_HOME, 'opencode', 'storage', 'session'));
      const dataDirs = platform === 'win32'
        ? [env.APPDATA ?? path.join(homeDir, 'AppData', 'Roaming'), env.LOCALAPPDATA ?? path.join(homeDir, 'AppData', 'Local')]
        : platform === 'darwin' ? [path.join(homeDir, 'Library', 'Application Support')] : [];
      for (const dir of dataDirs) candidates.push(path.join(dir, 'opencode', 'storage', 'session'), path.join(dir, 'opencode', 'sessions'));
    }
    for (const candidatePath of candidates) {
      const resolved = path.resolve(candidatePath);
      if (seenPaths.has(resolved)) continue;
      if (!(await isExistingDirectory(resolved))) continue;

      const estimatedSessions = await countMatchingFilesBounded(resolved, {
        extensions: probe.extensions,
        maxDepth: probe.maxDepth,
        maxCount: 200,
        fileNameFilter: probe.fileNameFilter
      });

      if (probe.requireNonEmptyMatch && estimatedSessions === 0) {
        continue;
      }

      seenPaths.add(resolved);
      results.push({
        id: `agent-logs-${probe.agentId}`,
        agentId: probe.agentId,
        agentName: probe.agentName,
        path: resolved,
        displayPath: formatDisplayPath(resolved, homeDir),
        formats: [...probe.formats],
        estimatedSessions,
        description: probe.description,
        recommendedConnectorId: 'agent-logs'
      });
      // Onboarding shows each app once. A sync also needs archives and secondary locations.
      if (!requestedSources || results.length >= maxCandidates) break;
    }
  }

  return results;
}

/**
 * Safely discovers local Obsidian vaults, local notes/docs folders, local AI Agent
 * conversation log directories, and curated external RSS/info feed presets.
 *
 * Security contract:
 * - Strictly READ-ONLY.
 * - NEVER reads `.secrets/`, `.ssh/`, `.env`, `auth.json`, API keys, or credentials.
 * - Accepts injectable `homeDir`, `platform`, and `spaceDir` for isolated unit tests.
 */
export async function discoverLocalKnowledgeSources(
  options: LocalDiscoveryOptions = {}
): Promise<LocalDiscoveryResult> {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const platform = options.platform ?? process.platform;
  const maxCandidates = Math.max(1, Math.min(options.maxCandidatesPerGroup ?? 12, 50));

  const obsidianVaults = await discoverObsidianVaults(homeDir, platform, maxCandidates);
  const obsidianPathSet = new Set(obsidianVaults.map((v) => path.resolve(v.path)));

  const [localDocsFolders, agentLogSources] = await Promise.all([
    discoverLocalDocsFolders(homeDir, obsidianPathSet, options.spaceDir, maxCandidates, platform),
    discoverAgentLogSources(homeDir, platform, maxCandidates)
  ]);

  const externalFeedPresets = EXTERNAL_FEED_PRESETS.map((preset) => ({
    ...preset,
    keywords: [...preset.keywords],
    rssUrls: [...preset.rssUrls]
  }));

  const summary: LocalDiscoverySummary = {
    obsidianVaultCount: obsidianVaults.length,
    localDocsFolderCount: localDocsFolders.length,
    agentLogSourceCount: agentLogSources.length,
    externalFeedPresetCount: externalFeedPresets.length,
    totalLocalCandidates:
      obsidianVaults.length + localDocsFolders.length + agentLogSources.length
  };

  return {
    scannedAt: new Date().toISOString(),
    platform,
    obsidianVaults,
    localDocsFolders,
    agentLogSources,
    externalFeedPresets,
    summary
  };
}
