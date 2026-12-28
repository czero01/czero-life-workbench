import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolveMcpEntrypoint } from './adapters.js';
import type {
  CliAdapterId,
  CliDetectionReport,
  CliFallbackAdvice,
  DetectLocalClisOptions,
  DetectedCliInfo
} from './types.js';

const execFileAsync = promisify(execFile);

interface CliCatalogSpec {
  id: Exclude<CliAdapterId, 'custom'>;
  name: string;
  binary: string;
  supportsMcpAutoWire: boolean;
  supportsSessionResume: boolean;
  installHint: string;
  buildMcpSetupCommand?: (entrypoint: string, spaceDir: string) => string;
}

const BUILTIN_CLI_SPECS: readonly CliCatalogSpec[] = [
  {
    id: 'codex',
    name: 'OpenAI Codex CLI',
    binary: 'codex',
    supportsMcpAutoWire: true,
    supportsSessionResume: true,
    installHint: '安装：npm install -g @openai/codex 并执行 codex login',
    buildMcpSetupCommand: () => 'npm run mcp:config -- --client codex'
  },
  {
    id: 'claude',
    name: 'Claude Code CLI',
    binary: 'claude',
    supportsMcpAutoWire: true,
    supportsSessionResume: true,
    installHint: '安装：npm install -g @anthropic-ai/claude-code 并登录账号',
    buildMcpSetupCommand: (entrypoint, spaceDir) =>
      `claude mcp add --scope user czero-workbench -e CZERO_SPACE_DIR="${spaceDir}" -- node "${entrypoint}"`
  },
  {
    id: 'opencode',
    name: 'OpenCode CLI',
    binary: 'opencode',
    supportsMcpAutoWire: true,
    supportsSessionResume: true,
    installHint: '安装：curl -fsSL https://opencode.ai/install | bash',
    buildMcpSetupCommand: (entrypoint, spaceDir) =>
      `opencode mcp add czero-workbench --env CZERO_SPACE_DIR="${spaceDir}" -- node "${entrypoint}"`
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    binary: 'gemini',
    supportsMcpAutoWire: true,
    supportsSessionResume: false,
    installHint: '安装：npm install -g @google/gemini-cli 并完成 Google 账号登录',
    buildMcpSetupCommand: () => 'npm run mcp:config'
  }
];

export function collectSearchDirectories(
  options?: Pick<
    DetectLocalClisOptions,
    'env' | 'platform' | 'homeDir' | 'extraSearchDirs'
  >
): string[] {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const home = options?.homeDir ?? os.homedir();
  const pathSep = platform === 'win32' ? ';' : ':';
  const rawPath = env.PATH ?? env.Path ?? '';

  const dirs: string[] = [];
  const seen = new Set<string>();
  const push = (dir?: string) => {
    if (!dir) return;
    const trimmed = dir.trim();
    if (!trimmed) return;
    const normalized = path.normalize(trimmed);
    const key = platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (!seen.has(key)) {
      seen.add(key);
      dirs.push(normalized);
    }
  };

  for (const extra of options?.extraSearchDirs ?? []) {
    push(extra);
  }

  for (const part of rawPath.split(pathSep)) {
    push(part);
  }

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    const appData = env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
    push(path.join(appData, 'npm'));
    push(path.join(localAppData, 'Programs'));
    push(path.join(home, '.local', 'bin'));
    push(path.join(home, '.opencode', 'bin'));
    push(path.join(home, '.volta', 'bin'));
    push(path.join(home, 'scoop', 'shims'));
    push(path.join(home, '.bun', 'bin'));
    push(path.join(home, '.cargo', 'bin'));
  } else {
    push(path.join(home, '.local', 'bin'));
    push(path.join(home, '.opencode', 'bin'));
    push(path.join(home, '.npm-global', 'bin'));
    push(path.join(home, '.volta', 'bin'));
    push(path.join(home, '.asdf', 'shims'));
    push(path.join(home, '.bun', 'bin'));
    push(path.join(home, '.cargo', 'bin'));
    push('/opt/homebrew/bin');
    push('/usr/local/bin');
    push('/usr/bin');
  }

  return dirs;
}

async function isExecutableFile(
  filePath: string,
  platform: NodeJS.Platform
): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return false;
    const mode = platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK;
    await fs.access(filePath, mode);
    return true;
  } catch {
    return false;
  }
}

export async function findExecutableInDirs(
  binaryName: string,
  searchDirs: readonly string[],
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): Promise<string | null> {
  // Direct absolute or relative path check
  if (binaryName.includes('/') || binaryName.includes('\\')) {
    const resolved = path.resolve(binaryName);
    return (await isExecutableFile(resolved, platform)) ? resolved : null;
  }

  const candidateNames =
    platform === 'win32'
      ? (() => {
          const exts = (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
            .split(';')
            .map((e) => e.trim())
            .filter(Boolean);
          const hasExt = /\.[a-z0-9]+$/i.test(binaryName);
          return hasExt
            ? [binaryName]
            : [binaryName, ...exts.map((ext) => `${binaryName}${ext.toLowerCase()}`), ...exts.map((ext) => `${binaryName}${ext}`)];
        })()
      : [binaryName];

  for (const dir of searchDirs) {
    for (const name of candidateNames) {
      const fullPath = path.join(dir, name);
      if (await isExecutableFile(fullPath, platform)) {
        return fullPath;
      }
    }
  }
  return null;
}

export async function probeBinaryVersion(
  binaryPath: string,
  timeoutMs = 2500
): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(binaryPath, ['--version'], {
      timeout: timeoutMs,
      maxBuffer: 64 * 1024,
      windowsHide: true
    });
    const combined = `${stdout ?? ''}\n${stderr ?? ''}`
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    return combined ? combined.slice(0, 100) : null;
  } catch {
    return null;
  }
}

export function buildGuiFallbackAdvice(): CliFallbackAdvice {
  return {
    title: '未检测到本机命令行 AI CLI？依然可以零门槛使用全部功能',
    summary:
      '本工作台坚持零内置 API Key，直接复用你电脑上已登录的 AI 工具。如果你平时使用 WorkBuddy、DeepSeek Harness 或 Cursor 桌面端，可以通过下方 2 种方式无缝联动：',
    steps: [
      '方式一（推荐 · 挂载 MCP）：在「设置」的「MCP 客户端配置」中复制配置（或运行 npm run mcp:config），一键接入 WorkBuddy / DeepSeek Harness / Cursor，即可直接读写工作台卡片并检索本地知识库。',
      '方式二（零配置 · 带入片段提问）：在「知识库检索」舱位搜索命中片段后，点击「复制片段 + 提问」直接贴入你常用的桌面端 AI 对话框。',
      '如需解锁网页右侧贾维斯流式对话舱：任选安装 Codex CLI、Claude Code、OpenCode 或 Gemini CLI（或配置自定义 CLI 命令模板），刷新即可自动亮灯。'
    ],
    supportedGuiClients: ['WorkBuddy', 'DeepSeek Harness', 'Cursor', 'Claude Desktop'],
    mcpConfigCommand: 'npm run mcp:config'
  };
}

export async function detectLocalClis(
  options?: DetectLocalClisOptions
): Promise<CliDetectionReport> {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const searchDirs = collectSearchDirectories(options);
  const shouldProbeVersion = options?.probeVersion ?? true;
  const versionTimeoutMs = options?.versionTimeoutMs ?? 2500;
  const repoRoot = options?.repoRoot ?? process.cwd();
  const spaceDir = options?.spaceDir ?? path.resolve(repoRoot, 'my-space');
  const mcpEntrypoint = resolveMcpEntrypoint(repoRoot);

  const clis = await Promise.all(
    BUILTIN_CLI_SPECS.map(async (spec): Promise<DetectedCliInfo> => {
      const resolvedPath = await findExecutableInDirs(
        spec.binary,
        searchDirs,
        platform,
        env
      );
      const version =
        resolvedPath && shouldProbeVersion
          ? await probeBinaryVersion(resolvedPath, versionTimeoutMs)
          : null;

      return {
        id: spec.id,
        name: spec.name,
        binary: spec.binary,
        available: resolvedPath !== null,
        resolvedPath,
        version,
        supportsMcpAutoWire: spec.supportsMcpAutoWire,
        supportsSessionResume: spec.supportsSessionResume,
        installHint: spec.installHint,
        mcpSetupCommand: spec.buildMcpSetupCommand?.(mcpEntrypoint, spaceDir)
      };
    })
  );

  // Optional custom CLI command template entry
  const customTemplate = options?.customCommandTemplate?.trim();
  if (customTemplate) {
    const firstToken = customTemplate.split(/\s+/)[0]?.replace(/^["']|["']$/g, '') ?? '';
    const resolvedCustom = firstToken
      ? await findExecutableInDirs(firstToken, searchDirs, platform, env)
      : null;
    clis.push({
      id: 'custom',
      name: '自定义本机 CLI',
      binary: firstToken || 'custom',
      available: resolvedCustom !== null,
      resolvedPath: resolvedCustom,
      version: null,
      supportsMcpAutoWire: true,
      supportsSessionResume: false,
      installHint: '支持使用 {{prompt}} 与 {{mcpConfigPath}} 模板变量接入任意命令行 Agent。'
    });
  }

  const available = clis.filter((cli) => cli.available);
  const recommendedAdapter = available.length > 0 ? available[0].id : null;

  return {
    checkedAt: new Date().toISOString(),
    platform,
    availableCount: available.length,
    recommendedAdapter,
    clis,
    fallbackAdvice: buildGuiFallbackAdvice()
  };
}

export async function resolveCliBinary(
  adapterId: Exclude<CliAdapterId, 'custom'>,
  options?: Pick<
    DetectLocalClisOptions,
    'env' | 'platform' | 'homeDir' | 'extraSearchDirs'
  >
): Promise<string | null> {
  const spec = BUILTIN_CLI_SPECS.find((item) => item.id === adapterId);
  if (!spec) return null;
  const searchDirs = collectSearchDirectories(options);
  return findExecutableInDirs(
    spec.binary,
    searchDirs,
    options?.platform ?? process.platform,
    options?.env ?? process.env
  );
}
