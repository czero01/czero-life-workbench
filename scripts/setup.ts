import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initSpace } from '../core/migrator/init.js';
import { resolveRepoRoot, resolveSpaceDir } from '../core/schema/paths.js';

export const RECOMMENDED_NODE_VERSION = { major: 22, minor: 5, patch: 0 } as const;
export const MINIMUM_NODE_VERSION = { major: 20, minor: 0, patch: 0 } as const;

export const NODE_DOWNLOAD_URLS = {
  official: 'https://nodejs.org/zh-cn/download',
  chinaMirror: 'https://npmmirror.com/mirrors/node/'
} as const;

export type LocalCliName = 'codex' | 'agy' | 'claude' | 'opencode' | 'gemini' | 'opencli';

export const LOCAL_CLI_DEFINITIONS: ReadonlyArray<{
  name: LocalCliName;
  displayName: string;
  role: 'agent-cli' | 'connector-cli';
  purpose: string;
}> = [
  {
    name: 'codex',
    displayName: 'Codex CLI',
    role: 'agent-cli',
    purpose: '网页右侧贾维斯对话抽屉 & 定时晨报直连引擎'
  },
  {
    name: 'agy',
    displayName: 'Antigravity CLI (agy)',
    role: 'agent-cli',
    purpose: '网页右侧贾维斯对话抽屉 & Antigravity 官方 CLI 直连引擎'
  },
  {
    name: 'claude',
    displayName: 'Claude Code CLI',
    role: 'agent-cli',
    purpose: '网页右侧贾维斯对话抽屉 & 定时晨报直连引擎'
  },
  {
    name: 'opencode',
    displayName: 'OpenCode CLI',
    role: 'agent-cli',
    purpose: '网页右侧贾维斯对话抽屉 & 定时晨报直连引擎'
  },
  {
    name: 'gemini',
    displayName: 'Gemini CLI',
    role: 'agent-cli',
    purpose: '网页右侧贾维斯对话抽屉 & 定时晨报直连引擎'
  },
  {
    name: 'opencli',
    displayName: 'OpenCLI',
    role: 'connector-cli',
    purpose: '可选增强：行业资讯登录态抓取'
  }
];

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  raw: string;
}

export interface NodeRequirementCheck {
  currentVersion: string;
  parsed: ParsedSemver | null;
  recommendedMin: string;
  minimumSupported: string;
  status: 'ok' | 'warn' | 'error';
  meetsRecommended: boolean;
  meetsMinimum: boolean;
  message: string;
  fixHint?: string;
  downloadUrls: {
    official: string;
    chinaMirror: string;
  };
}

export interface EnsureV2SpaceOptions {
  repoRoot?: string;
  exampleDir?: string;
  initializeIfMissing?: boolean;
}

export interface EnsureV2SpaceResult {
  spaceDir: string;
  initializedNow: boolean;
  alreadyExisted: boolean;
  initializedFileCount: number;
  createdDirs: string[];
  existingDirs: string[];
  secretsDir: string;
  secretsModeApplied: boolean;
}

export interface BuildArtifactStatus {
  serverEntry: string;
  mcpEntry: string;
  webIndex: string;
  serverBuilt: boolean;
  mcpBuilt: boolean;
  webBuilt: boolean;
  allReady: boolean;
  missingPaths: string[];
  newestSourceMtimeMs: number | null;
  oldestDistMtimeMs: number | null;
  isStale: boolean;
}

export interface LocalCliDetection {
  name: LocalCliName;
  displayName: string;
  role: 'agent-cli' | 'connector-cli';
  installed: boolean;
  binaryPath: string | null;
  optional: true;
  purpose: string;
}

export interface ParsedSetupArgs {
  spaceDir?: string;
  repoRoot?: string;
  build: boolean;
  json: boolean;
  help: boolean;
}

export interface SetupOptions {
  repoRoot?: string;
  spaceDir?: string;
  build?: boolean;
  port?: number;
  nodeVersion?: string;
  envPath?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  extraCliDirs?: string[];
  runBuildFn?: (repoRoot: string) => Promise<void>;
  onLog?: (line: string) => void;
}

export interface SetupResult {
  ok: boolean;
  repoRoot: string;
  spaceDir: string;
  startUrl: string;
  node: NodeRequirementCheck;
  space: EnsureV2SpaceResult;
  build: BuildArtifactStatus;
  ranBuild: boolean;
  clis: LocalCliDetection[];
  warnings: string[];
  errors: string[];
  nextSteps: string[];
}

export function parseNodeVersion(versionStr: string): ParsedSemver | null {
  const cleaned = versionStr.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(cleaned);
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: `v${match[1]}.${match[2]}.${match[3]}`
  };
}

function compareSemver(
  a: { major: number; minor: number; patch: number },
  b: { major: number; minor: number; patch: number }
): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

export function checkNodeRequirement(
  versionStr: string = process.version
): NodeRequirementCheck {
  const parsed = parseNodeVersion(versionStr);
  const recommendedMin = `${RECOMMENDED_NODE_VERSION.major}.${RECOMMENDED_NODE_VERSION.minor}.${RECOMMENDED_NODE_VERSION.patch}`;
  const minimumSupported = `${MINIMUM_NODE_VERSION.major}.${MINIMUM_NODE_VERSION.minor}.${MINIMUM_NODE_VERSION.patch}`;

  if (!parsed) {
    return {
      currentVersion: versionStr,
      parsed: null,
      recommendedMin,
      minimumSupported,
      status: 'error',
      meetsRecommended: false,
      meetsMinimum: false,
      message: `无法识别当前 Node.js 版本（${versionStr}），请安装 Node.js >= ${recommendedMin}（推荐 22 LTS 或 24 LTS）。`,
      fixHint: `官网下载：${NODE_DOWNLOAD_URLS.official} ｜ 国内镜像：${NODE_DOWNLOAD_URLS.chinaMirror}`,
      downloadUrls: { ...NODE_DOWNLOAD_URLS }
    };
  }

  const meetsRecommended = compareSemver(parsed, RECOMMENDED_NODE_VERSION) >= 0;
  const meetsMinimum = compareSemver(parsed, MINIMUM_NODE_VERSION) >= 0;

  if (meetsRecommended) {
    return {
      currentVersion: parsed.raw,
      parsed,
      recommendedMin,
      minimumSupported,
      status: 'ok',
      meetsRecommended: true,
      meetsMinimum: true,
      message: `Node.js ${parsed.raw} 符合 v2.0 推荐要求（>= ${recommendedMin}，原生支持内置 node:sqlite FTS5 知识库引擎）。`,
      downloadUrls: { ...NODE_DOWNLOAD_URLS }
    };
  }

  if (meetsMinimum) {
    return {
      currentVersion: parsed.raw,
      parsed,
      recommendedMin,
      minimumSupported,
      status: 'warn',
      meetsRecommended: false,
      meetsMinimum: true,
      message: `当前 Node.js ${parsed.raw} 可运行基础桌台，但低于 v2.0 知识库内置 node:sqlite FTS5 所需的 ${recommendedMin}。`,
      fixHint: `建议升级到 Node.js 22 LTS / 24 LTS：官网 ${NODE_DOWNLOAD_URLS.official} 或国内镜像 ${NODE_DOWNLOAD_URLS.chinaMirror}`,
      downloadUrls: { ...NODE_DOWNLOAD_URLS }
    };
  }

  return {
    currentVersion: parsed.raw,
    parsed,
    recommendedMin,
    minimumSupported,
    status: 'error',
    meetsRecommended: false,
    meetsMinimum: false,
    message: `当前 Node.js ${parsed.raw} 版本过低（最低要求 >= ${minimumSupported}，v2.0 推荐 >= ${recommendedMin}）。`,
    fixHint: `请先升级 Node.js：官网 ${NODE_DOWNLOAD_URLS.official} ｜ 国内镜像 ${NODE_DOWNLOAD_URLS.chinaMirror}`,
    downloadUrls: { ...NODE_DOWNLOAD_URLS }
  };
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function ensureV2SpaceDirs(
  spaceDir: string,
  options: EnsureV2SpaceOptions = {}
): Promise<EnsureV2SpaceResult> {
  const resolvedSpaceDir = path.resolve(spaceDir);
  const alreadyExisted =
    (await pathExists(path.join(resolvedSpaceDir, 'profile.json'))) ||
    (await pathExists(path.join(resolvedSpaceDir, 'layout.json')));

  const requiredSubdirs = [
    'plugins',
    'data',
    path.join('kb', 'sources'),
    'connectors',
    '.secrets'
  ];

  const preExistingDirs = new Set<string>();
  for (const relDir of requiredSubdirs) {
    if (await pathExists(path.join(resolvedSpaceDir, relDir))) {
      preExistingDirs.add(relDir);
    }
  }

  let initializedNow = false;
  let initializedFileCount = 0;

  if (!alreadyExisted && options.initializeIfMissing !== false) {
    const repoRoot = options.repoRoot ?? resolveRepoRoot(import.meta.url);
    if (options.exampleDir) {
      if (await pathExists(options.exampleDir)) {
        const initResult = await initSpace(resolvedSpaceDir, {
          force: false,
          repoRoot,
          exampleDir: options.exampleDir
        });
        initializedNow = true;
        initializedFileCount = initResult.fileCount;
      } else {
        await fs.mkdir(resolvedSpaceDir, { recursive: true });
      }
    } else {
      const initResult = await initSpace(resolvedSpaceDir, {
        force: false,
        repoRoot
      });
      initializedNow = true;
      initializedFileCount = initResult.fileCount;
    }
  } else {
    await fs.mkdir(resolvedSpaceDir, { recursive: true });
  }

  const createdDirs: string[] = [];
  const existingDirs: string[] = [];

  for (const relDir of requiredSubdirs) {
    const absDir = path.join(resolvedSpaceDir, relDir);
    const existedBefore = preExistingDirs.has(relDir);
    if (!(await pathExists(absDir))) {
      await fs.mkdir(absDir, { recursive: true });
    }
    if (!existedBefore) {
      createdDirs.push(relDir.split(path.sep).join('/'));
    } else {
      existingDirs.push(relDir.split(path.sep).join('/'));
    }
  }

  const secretsDir = path.join(resolvedSpaceDir, '.secrets');
  let secretsModeApplied = false;
  if (process.platform !== 'win32') {
    try {
      await fs.chmod(secretsDir, 0o700);
      secretsModeApplied = true;
    } catch {
      secretsModeApplied = false;
    }
  }

  return {
    spaceDir: resolvedSpaceDir,
    initializedNow,
    alreadyExisted,
    initializedFileCount,
    createdDirs,
    existingDirs,
    secretsDir,
    secretsModeApplied
  };
}

async function getNewestMtimeInDir(dirPath: string): Promise<number | null> {
  if (!(await pathExists(dirPath))) {
    return null;
  }

  let newest: number | null = null;
  const stack: string[] = [dirPath];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;

    let entries: fsSync.Dirent[];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (
        entry.name === 'node_modules' ||
        entry.name === 'dist' ||
        entry.name === '.git'
      ) {
        continue;
      }
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        try {
          const stat = await fs.stat(fullPath);
          if (newest === null || stat.mtimeMs > newest) {
            newest = stat.mtimeMs;
          }
        } catch {
          // ignore transient files
        }
      }
    }
  }

  return newest;
}

export async function checkBuildArtifacts(repoRoot: string): Promise<BuildArtifactStatus> {
  const resolvedRoot = path.resolve(repoRoot);
  const serverEntry = path.join(resolvedRoot, 'dist', 'server', 'core', 'server', 'index.js');
  const mcpEntry = path.join(resolvedRoot, 'dist', 'server', 'core', 'mcp-server', 'index.js');
  const webIndex = path.join(resolvedRoot, 'dist', 'web', 'index.html');

  const [serverBuilt, mcpBuilt, webBuilt] = await Promise.all([
    pathExists(serverEntry),
    pathExists(mcpEntry),
    pathExists(webIndex)
  ]);

  const missingPaths: string[] = [];
  if (!serverBuilt) missingPaths.push('dist/server/core/server/index.js');
  if (!mcpBuilt) missingPaths.push('dist/server/core/mcp-server/index.js');
  if (!webBuilt) missingPaths.push('dist/web/index.html');

  const allReady = serverBuilt && mcpBuilt && webBuilt;

  let oldestDistMtimeMs: number | null = null;
  if (allReady) {
    const stats = await Promise.all([
      fs.stat(serverEntry),
      fs.stat(mcpEntry),
      fs.stat(webIndex)
    ]);
    oldestDistMtimeMs = Math.min(...stats.map((s) => s.mtimeMs));
  }

  const [coreMtime, scriptsMtime] = await Promise.all([
    getNewestMtimeInDir(path.join(resolvedRoot, 'core')),
    getNewestMtimeInDir(path.join(resolvedRoot, 'scripts'))
  ]);

  const mtimeCandidates = [coreMtime, scriptsMtime].filter(
    (v): v is number => v !== null
  );
  const newestSourceMtimeMs =
    mtimeCandidates.length > 0 ? Math.max(...mtimeCandidates) : null;

  // Give a 1.5s tolerance window to avoid false staleness right after build
  const isStale =
    allReady &&
    oldestDistMtimeMs !== null &&
    newestSourceMtimeMs !== null &&
    newestSourceMtimeMs > oldestDistMtimeMs + 1500;

  return {
    serverEntry,
    mcpEntry,
    webIndex,
    serverBuilt,
    mcpBuilt,
    webBuilt,
    allReady,
    missingPaths,
    newestSourceMtimeMs,
    oldestDistMtimeMs,
    isStale
  };
}

function getDefaultCliSearchDirs(
  homeDir: string,
  platform: NodeJS.Platform
): string[] {
  if (platform === 'win32') {
    const appData = process.env.APPDATA ?? path.join(homeDir, 'AppData', 'Roaming');
    const localAppData =
      process.env.LOCALAPPDATA ?? path.join(homeDir, 'AppData', 'Local');
    return [
      path.join(appData, 'npm'),
      path.join(localAppData, 'Programs'),
      path.join(homeDir, '.local', 'bin'),
      path.join(homeDir, '.opencode', 'bin')
    ];
  }

  return [
    path.join(homeDir, '.local', 'bin'),
    path.join(homeDir, '.opencode', 'bin'),
    path.join(homeDir, '.npm-global', 'bin'),
    path.join(homeDir, '.volta', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ];
}

async function isExecutableFile(
  candidatePath: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  try {
    const stat = await fs.stat(candidatePath);
    if (!stat.isFile()) {
      return false;
    }
    if (platform === 'win32') {
      return true;
    }
    await fs.access(candidatePath, fsSync.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function findExecutableInDirs(
  binaryName: string,
  searchDirs: readonly string[],
  platform: NodeJS.Platform
): Promise<string | null> {
  const extensions =
    platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];

  for (const dir of searchDirs) {
    if (!dir) continue;
    for (const ext of extensions) {
      const candidate = path.join(dir, `${binaryName}${ext}`);
      if (await isExecutableFile(candidate, platform)) {
        return candidate;
      }
    }
  }
  return null;
}

export async function detectLocalCliTools(options?: {
  envPath?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  extraDirs?: string[];
  includeDefaultDirs?: boolean;
}): Promise<LocalCliDetection[]> {
  const platform = options?.platform ?? process.platform;
  const homeDir = options?.homeDir ?? os.homedir();
  const pathDelimiter = platform === 'win32' ? ';' : ':';
  const rawEnvPath = options?.envPath ?? process.env.PATH ?? '';
  const envDirs = rawEnvPath
    .split(pathDelimiter)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  const defaultDirs =
    options?.includeDefaultDirs === false
      ? []
      : getDefaultCliSearchDirs(homeDir, platform);
  const extraDirs = options?.extraDirs ?? [];

  const uniqueDirs = Array.from(new Set([...envDirs, ...extraDirs, ...defaultDirs]));

  return Promise.all(
    LOCAL_CLI_DEFINITIONS.map(async (def) => {
      const binaryPath = await findExecutableInDirs(def.name, uniqueDirs, platform);
      return {
        name: def.name,
        displayName: def.displayName,
        role: def.role,
        installed: binaryPath !== null,
        binaryPath,
        optional: true as const,
        purpose: def.purpose
      };
    })
  );
}

async function defaultRunBuild(repoRoot: string): Promise<void> {
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  await new Promise<void>((resolve, reject) => {
    const child = spawn(npmBin, ['run', 'build'], {
      cwd: repoRoot,
      env: process.env,
      stdio: 'inherit'
    });
    child.on('error', (err) => reject(err));
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`npm run build failed with exit code ${code ?? 'unknown'}`));
      }
    });
  });
}

export async function runSetup(options: SetupOptions = {}): Promise<SetupResult> {
  const repoRoot = options.repoRoot
    ? path.resolve(options.repoRoot)
    : resolveRepoRoot(import.meta.url);
  const spaceDir = resolveSpaceDir(options.spaceDir, repoRoot);
  const port = options.port ?? (Number(process.env.PORT) || 4310);
  const startUrl = `http://127.0.0.1:${port}`;
  const log = options.onLog ?? ((line: string) => console.log(line));

  const warnings: string[] = [];
  const errors: string[] = [];

  log('');
  log('================================================================');
  log('  C-Zero LifeOS v2.0 · 个人版贾维斯工作台一键配置向导');
  log('================================================================');
  log('');

  // Step 1: Node.js requirement check
  log('[1/5] 检查 Node.js 运行环境...');
  const node = checkNodeRequirement(options.nodeVersion);
  if (node.status === 'ok') {
    log(`  ✓ ${node.message}`);
  } else if (node.status === 'warn') {
    log(`  ! ${node.message}`);
    if (node.fixHint) {
      log(`    → ${node.fixHint}`);
    }
    warnings.push(node.message);
  } else {
    log(`  ✗ ${node.message}`);
    if (node.fixHint) {
      log(`    → ${node.fixHint}`);
    }
    errors.push(node.message);
  }

  // Step 2: Initialize my-space safely + v2 dirs
  log('');
  log('[2/5] 检查并初始化个人数据空间 (my-space/)...');
  const space = await ensureV2SpaceDirs(spaceDir, { repoRoot });
  if (space.initializedNow) {
    log(
      `  ✓ 已从示例模板初始化个人空间：${space.spaceDir}（写入 ${space.initializedFileCount} 个初始文件）`
    );
  } else if (space.alreadyExisted) {
    log(`  ✓ 检测到已有个人空间，已完整保留你的原有数据：${space.spaceDir}`);
  } else {
    log(`  ✓ 已就绪个人空间目录：${space.spaceDir}`);
  }
  if (space.createdDirs.length > 0) {
    log(`  ✓ 已创建 v2.0 目录：${space.createdDirs.join(', ')}`);
  } else {
    log('  ✓ v2.0 所需目录均已存在（kb/sources、connectors、.secrets）');
  }
  if (space.secretsModeApplied) {
    log('  ✓ 密钥保险箱 .secrets/ 已锁定为仅本机用户可读（权限 0700）');
  }

  // Step 3: Build artifacts check (and optional --build)
  log('');
  log('[3/5] 检查前后端构建产物 (dist/server & dist/web)...');
  let ranBuild = false;
  let build = await checkBuildArtifacts(repoRoot);
  if (options.build) {
    log('  → 已启用 --build，正在编译服务端与前端页面...');
    try {
      const buildRunner = options.runBuildFn ?? defaultRunBuild;
      await buildRunner(repoRoot);
      ranBuild = true;
      build = await checkBuildArtifacts(repoRoot);
    } catch (err) {
      const msg = `构建失败：${err instanceof Error ? err.message : String(err)}`;
      log(`  ✗ ${msg}`);
      errors.push(msg);
    }
  }

  if (build.allReady && !build.isStale) {
    log('  ✓ 生产构建产物已就绪（dist/server 与 dist/web 完整）');
  } else if (build.allReady && build.isStale) {
    const staleMsg = '检测到源码比 dist/ 更新，建议运行 `npm run build` 重新构建。';
    log(`  ! ${staleMsg}`);
    warnings.push(staleMsg);
  } else {
    const missingMsg = `尚未完成构建，缺少：${build.missingPaths.join(', ')}。请运行 \`npm run build\`。`;
    log(`  ! ${missingMsg}`);
    warnings.push(missingMsg);
  }

  // Step 4: Local CLI detection
  log('');
  log('[4/5] 探测本机 AI CLI 与可选扩展工具...');
  const clis = await detectLocalCliTools({
    envPath: options.envPath,
    homeDir: options.homeDir,
    platform: options.platform,
    extraDirs: options.extraCliDirs
  });

  const installedAgents = clis.filter((c) => c.role === 'agent-cli' && c.installed);
  for (const cli of clis) {
    if (cli.installed) {
      log(`  ✓ [已就绪] ${cli.displayName} (${cli.binaryPath})`);
    } else {
      log(`  - [可选]   ${cli.displayName} 未检测到 — ${cli.purpose}`);
    }
  }
  if (installedAgents.length === 0) {
    const noCliMsg =
      '未检测到本机命令行 AI（codex/agy/claude/opencode/gemini），仍可正常使用工作台，并通过 Antigravity / WorkBuddy / Cursor / DeepSeek Harness 挂载 MCP。';
    log(`  ℹ ${noCliMsg}`);
    warnings.push(noCliMsg);
  }

  // Step 5: Startup instructions
  log('');
  log('[5/5] 准备就绪！启动方式：');
  const nextSteps = [
    'macOS 零基础双击：直接双击项目目录下的 start.command（自动启动并打开浏览器）',
    'Windows 零基础双击：直接双击项目目录下的 start.bat（自动启动并打开浏览器）',
    `命令行启动：运行 npm start，然后打开浏览器访问 ${startUrl}`,
    '环境体检与排障：运行 node dist/server/scripts/doctor.js（或 npx tsx scripts/doctor.ts）',
    '挂载到 Codex/Claude/OpenCode/WorkBuddy/DeepSeek Harness：运行 npm run mcp:config'
  ];
  for (const step of nextSteps) {
    log(`  • ${step}`);
  }
  log('');
  log(`  工作台访问地址：${startUrl}`);
  log('  新手完整教程  ：GETTING-STARTED.md');
  log('================================================================');
  log('');

  return {
    ok: errors.length === 0,
    repoRoot,
    spaceDir,
    startUrl,
    node,
    space,
    build,
    ranBuild,
    clis,
    warnings,
    errors,
    nextSteps
  };
}

export function parseSetupArgs(argv: readonly string[]): ParsedSetupArgs {
  let spaceDir: string | undefined;
  let repoRoot: string | undefined;
  let build = false;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--build') {
      build = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--space-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--space-dir requires a directory path');
      }
      spaceDir = next;
      i += 1;
    } else if (arg.startsWith('--space-dir=')) {
      const val = arg.slice('--space-dir='.length);
      if (!val) throw new Error('--space-dir requires a non-empty directory path');
      spaceDir = val;
    } else if (arg === '--repo-root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--repo-root requires a directory path');
      }
      repoRoot = next;
      i += 1;
    } else if (arg.startsWith('--repo-root=')) {
      const val = arg.slice('--repo-root='.length);
      if (!val) throw new Error('--repo-root requires a non-empty directory path');
      repoRoot = val;
    } else {
      throw new Error(`Unknown argument "${arg}". Run with --help to see supported flags.`);
    }
  }

  return { spaceDir, repoRoot, build, json, help };
}

function printSetupUsage(): void {
  console.log(
    [
      'Usage: tsx scripts/setup.ts [--build] [--space-dir <path>] [--repo-root <path>] [--json]',
      '   or: node dist/server/scripts/setup.js [--build] [--space-dir <path>] [--json]',
      '',
      'Options:',
      '  --build             Run `npm run build` during setup',
      '  --space-dir <path>  Override user space directory (defaults to <repoRoot>/my-space)',
      '  --repo-root <path>  Override repository root directory',
      '  --json              Emit machine-readable JSON output',
      '  -h, --help          Show this help message'
    ].join('\n')
  );
}

export async function runSetupCli(
  argv: readonly string[] = process.argv.slice(2)
): Promise<number> {
  try {
    const args = parseSetupArgs(argv);
    if (args.help) {
      printSetupUsage();
      return 0;
    }
    const result = await runSetup({
      spaceDir: args.spaceDir,
      repoRoot: args.repoRoot,
      build: args.build,
      onLog: args.json ? () => undefined : undefined
    });
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    }
    return result.ok ? 0 : 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

const isDirectExecution =
  !process.env.CZERO_ESBUILD_ENTRY &&
  Boolean(process.argv[1]) &&
  path.basename(fileURLToPath(import.meta.url)).startsWith('setup.') &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runSetupCli().then((code) => {
    process.exit(code);
  });
}
