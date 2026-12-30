import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolveMcpEntrypoint } from './adapters.js';
import { buildAgentMcpSnippet, inspectAgentMcpStatus } from './linker.js';
import type {
  AgentDetectionSource,
  AgentKind,
  CliAdapterId,
  CliDetectionReport,
  CliFallbackAdvice,
  DetectLocalAgentsOptions,
  DetectLocalClisOptions,
  DetectedAgentInfo,
  DetectedCliInfo,
  LocalAgentId,
  LocalAgentsDetectionReport,
  RecommendedModelOption
} from './types.js';

const execFileAsync = promisify(execFile);

interface AgentCatalogSpec {
  id: Exclude<LocalAgentId, 'custom'>;
  name: string;
  kind: AgentKind;
  binary?: string;
  canDirectChat: boolean;
  cliAdapterId?: Exclude<CliAdapterId, 'custom'>;
  canAutoLinkMcp: boolean;
  supportsMcpAutoWire: boolean;
  supportsSessionResume: boolean;
  macAppNames?: readonly string[];
  winRelPaths?: readonly string[];
  linuxRelPaths?: readonly string[];
  configDirs?: (homeDir: string, platform: NodeJS.Platform, env: NodeJS.ProcessEnv) => string[];
  recommendedModels: readonly RecommendedModelOption[];
  defaultModelHint: string | null;
  installHint: string;
}

const BUILTIN_AGENT_SPECS: readonly AgentCatalogSpec[] = [
  {
    id: 'codex',
    name: 'OpenAI Codex CLI',
    kind: 'cli',
    binary: 'codex',
    canDirectChat: true,
    cliAdapterId: 'codex',
    canAutoLinkMcp: true,
    supportsMcpAutoWire: true,
    supportsSessionResume: true,
    recommendedModels: [
      {
        id: 'gpt-5.4',
        label: 'GPT-5.4',
        description: '综合推理、工具调用与跨源整理主力',
        recommended: true
      },
      {
        id: 'gpt-5.3-codex',
        label: 'GPT-5.3 Codex',
        description: '工程编排与批量结构化任务优化'
      },
      {
        id: 'o4-mini',
        label: 'o4-mini',
        description: '轻快低延迟，适合高频日常记录'
      }
    ],
    defaultModelHint: 'gpt-5.4',
    installHint: '安装：npm install -g @openai/codex 并执行 codex login'
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    kind: 'hybrid',
    binary: 'agy',
    canDirectChat: false,
    canAutoLinkMcp: true,
    supportsMcpAutoWire: true,
    supportsSessionResume: false,
    macAppNames: ['Antigravity.app'],
    winRelPaths: [
      path.join('Antigravity', 'Antigravity.exe'),
      path.join('Google', 'Antigravity', 'Antigravity.exe')
    ],
    linuxRelPaths: [path.join('antigravity', 'antigravity')],
    configDirs: (homeDir) => [path.join(homeDir, '.gemini', 'antigravity')],
    recommendedModels: [
      {
        id: 'gemini-2.5-pro',
        label: 'Gemini 2.5 Pro',
        description: '长上下文知识库整理与跨源洞察主力',
        recommended: true
      },
      {
        id: 'claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        description: '细腻中文表达与专属模块编排'
      },
      {
        id: 'gemini-2.5-flash',
        label: 'Gemini 2.5 Flash',
        description: '极速日常记录与快速检索'
      }
    ],
    defaultModelHint: 'gemini-2.5-pro',
    installHint: '安装 Antigravity 客户端后支持一键写入 ~/.gemini/antigravity/mcp_config.json'
  },
  {
    id: 'claude',
    name: 'Claude Code CLI',
    kind: 'cli',
    binary: 'claude',
    canDirectChat: true,
    cliAdapterId: 'claude',
    canAutoLinkMcp: true,
    supportsMcpAutoWire: true,
    supportsSessionResume: true,
    recommendedModels: [
      {
        id: 'claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        description: '日常对话、总结与 MCP 工具调用平衡之选',
        recommended: true
      },
      {
        id: 'claude-opus-4-1',
        label: 'Claude Opus 4.1',
        description: '复杂规划与跨源深度研究主力'
      },
      {
        id: 'claude-haiku-4-5',
        label: 'Claude Haiku 4.5',
        description: '轻量高频任务与快速响应'
      }
    ],
    defaultModelHint: 'claude-sonnet-4-5',
    installHint: '安装：npm install -g @anthropic-ai/claude-code 并登录账号'
  },
  {
    id: 'opencode',
    name: 'OpenCode CLI',
    kind: 'cli',
    binary: 'opencode',
    canDirectChat: true,
    cliAdapterId: 'opencode',
    canAutoLinkMcp: true,
    supportsMcpAutoWire: true,
    supportsSessionResume: true,
    recommendedModels: [
      {
        id: 'openai/gpt-5.4',
        label: 'OpenAI GPT-5.4',
        description: '通用推理与多工具协同',
        recommended: true
      },
      {
        id: 'anthropic/claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        description: '长文梳理与内容生成'
      },
      {
        id: 'deepseek/deepseek-reasoner',
        label: 'DeepSeek Reasoner',
        description: '高性价比中文深度推理'
      }
    ],
    defaultModelHint: 'openai/gpt-5.4',
    installHint: '安装：curl -fsSL https://opencode.ai/install | bash'
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    kind: 'cli',
    binary: 'gemini',
    canDirectChat: true,
    cliAdapterId: 'gemini',
    canAutoLinkMcp: true,
    supportsMcpAutoWire: true,
    supportsSessionResume: false,
    recommendedModels: [
      {
        id: 'gemini-2.5-pro',
        label: 'Gemini 2.5 Pro',
        description: '长上下文知识分析与 MCP 协同',
        recommended: true
      },
      {
        id: 'gemini-2.5-flash',
        label: 'Gemini 2.5 Flash',
        description: '高速日常记录与信息整理'
      }
    ],
    defaultModelHint: 'gemini-2.5-pro',
    installHint: '安装：npm install -g @google/gemini-cli 并完成 Google 账号登录'
  },
  {
    id: 'cursor',
    name: 'Cursor',
    kind: 'hybrid',
    binary: 'cursor',
    canDirectChat: false,
    canAutoLinkMcp: true,
    supportsMcpAutoWire: true,
    supportsSessionResume: false,
    macAppNames: ['Cursor.app'],
    winRelPaths: [path.join('cursor', 'Cursor.exe')],
    linuxRelPaths: [path.join('cursor', 'cursor')],
    configDirs: (homeDir) => [path.join(homeDir, '.cursor')],
    recommendedModels: [
      {
        id: 'claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        description: 'Cursor Agent 默认主力',
        recommended: true
      },
      {
        id: 'gpt-5.4',
        label: 'GPT-5.4',
        description: '复杂推理与模块编排'
      },
      {
        id: 'auto',
        label: 'Auto（Cursor 智能路由）',
        description: '由 Cursor 按任务自动选择模型'
      }
    ],
    defaultModelHint: 'claude-sonnet-4-5',
    installHint: '安装 Cursor IDE 后可一键写入 ~/.cursor/mcp.json 自动启用 MCP'
  },
  {
    id: 'workbuddy',
    name: 'WorkBuddy',
    kind: 'gui',
    canDirectChat: false,
    canAutoLinkMcp: false,
    supportsMcpAutoWire: false,
    supportsSessionResume: false,
    macAppNames: ['WorkBuddy.app'],
    winRelPaths: [path.join('WorkBuddy', 'WorkBuddy.exe')],
    configDirs: (homeDir, platform, env) => {
      const dirs = [path.join(homeDir, '.workbuddy')];
      if (platform === 'darwin') {
        dirs.push(path.join(homeDir, 'Library', 'Application Support', 'WorkBuddy'));
      } else if (platform === 'win32') {
        dirs.push(
          path.join(env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'WorkBuddy')
        );
      }
      return dirs;
    },
    recommendedModels: [
      {
        id: 'hunyuan-turbos',
        label: '混元 TurboS',
        description: 'WorkBuddy 常用中文主力模型',
        recommended: true
      },
      {
        id: 'deepseek-r1',
        label: 'DeepSeek R1',
        description: '深度推理与跨源分析'
      },
      {
        id: 'deepseek-v3',
        label: 'DeepSeek V3',
        description: '高效日常对话与整理'
      }
    ],
    defaultModelHint: 'hunyuan-turbos',
    installHint: '安装 WorkBuddy 桌面端，在「设置 → MCP 服务 → 导入 JSON」中粘贴配置即可连接'
  },
  {
    id: 'claude-desktop',
    name: 'Claude Desktop',
    kind: 'gui',
    canDirectChat: false,
    canAutoLinkMcp: true,
    supportsMcpAutoWire: true,
    supportsSessionResume: false,
    macAppNames: ['Claude.app'],
    winRelPaths: [path.join('AnthropicClaude', 'claude.exe')],
    configDirs: (homeDir, platform, env) => {
      if (platform === 'darwin') {
        return [path.join(homeDir, 'Library', 'Application Support', 'Claude')];
      }
      if (platform === 'win32') {
        return [
          path.join(env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'Claude')
        ];
      }
      return [
        path.join(env.XDG_CONFIG_HOME || path.join(homeDir, '.config'), 'Claude')
      ];
    },
    recommendedModels: [
      {
        id: 'claude-sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        description: '日常对话与知识库协作主力',
        recommended: true
      },
      {
        id: 'claude-opus-4-1',
        label: 'Claude Opus 4.1',
        description: '深度研究与长文梳理'
      }
    ],
    defaultModelHint: 'claude-sonnet-4-5',
    installHint: '安装 Claude Desktop 后可一键写入 claude_desktop_config.json 自动启用 MCP'
  },
  {
    id: 'deepseek-harness',
    name: 'DeepSeek Harness',
    kind: 'gui',
    binary: 'deepseek-harness',
    canDirectChat: false,
    canAutoLinkMcp: false,
    supportsMcpAutoWire: false,
    supportsSessionResume: false,
    macAppNames: ['DeepSeek Harness.app', 'DeepSeek.app'],
    winRelPaths: [path.join('DeepSeek Harness', 'DeepSeek Harness.exe')],
    configDirs: (homeDir) => [path.join(homeDir, '.deepseek-harness')],
    recommendedModels: [
      {
        id: 'deepseek-reasoner',
        label: 'DeepSeek Reasoner (R1)',
        description: '深度思考与复杂任务推理',
        recommended: true
      },
      {
        id: 'deepseek-chat',
        label: 'DeepSeek Chat (V3)',
        description: '高速日常记录与信息整理'
      }
    ],
    defaultModelHint: 'deepseek-reasoner',
    installHint: '打开 DeepSeek Harness → MCP 工具配置，粘贴工作台生成的 mcpServers JSON 即可启用'
  }
];

const BUILTIN_CLI_ORDER: readonly Exclude<CliAdapterId, 'custom'>[] = [
  'codex',
  'claude',
  'opencode',
  'gemini'
];

export function getRecommendedModelsForAgent(
  agentId: LocalAgentId
): RecommendedModelOption[] {
  const spec = BUILTIN_AGENT_SPECS.find((item) => item.id === agentId);
  return spec ? spec.recommendedModels.map((m) => ({ ...m })) : [];
}

export function collectSearchDirectories(
  options?: Pick<
    DetectLocalClisOptions,
    'env' | 'platform' | 'homeDir' | 'extraSearchDirs' | 'includeSystemDirs'
  >
): string[] {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const home = options?.homeDir ?? os.homedir();
  const includeSystemDirs = options?.includeSystemDirs ?? true;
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
    if (includeSystemDirs) {
      push('/opt/homebrew/bin');
      push('/usr/local/bin');
      push('/usr/bin');
    }
  }

  return dirs;
}

export function collectAppSearchDirectories(
  options?: Pick<
    DetectLocalAgentsOptions,
    'env' | 'platform' | 'homeDir' | 'appSearchDirs' | 'includeSystemDirs'
  >
): string[] {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const home = options?.homeDir ?? os.homedir();
  const includeSystemDirs = options?.includeSystemDirs ?? true;

  if (options?.appSearchDirs !== undefined) {
    return Array.from(new Set(options.appSearchDirs.map((d) => path.normalize(d))));
  }

  if (platform === 'darwin') {
    const dirs: string[] = [];
    if (includeSystemDirs) {
      dirs.push('/Applications');
    }
    dirs.push(path.join(home, 'Applications'));
    return dirs;
  }

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    return [path.join(localAppData, 'Programs'), localAppData];
  }

  const dirs = [path.join(home, '.local', 'share', 'applications')];
  if (includeSystemDirs) {
    dirs.push('/opt');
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

async function isExistingDirectory(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dirPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function pathExistsAny(targetPath: string): Promise<boolean> {
  try {
    await fs.stat(targetPath);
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
            : [
                binaryName,
                ...exts.map((ext) => `${binaryName}${ext.toLowerCase()}`),
                ...exts.map((ext) => `${binaryName}${ext}`)
              ];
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

async function detectAppBundlePath(
  spec: AgentCatalogSpec,
  appDirs: readonly string[],
  platform: NodeJS.Platform
): Promise<string | null> {
  if (platform === 'darwin' && spec.macAppNames?.length) {
    for (const appDir of appDirs) {
      for (const appName of spec.macAppNames) {
        const candidate = path.join(appDir, appName);
        if (await pathExistsAny(candidate)) {
          return candidate;
        }
      }
    }
  } else if (platform === 'win32' && spec.winRelPaths?.length) {
    for (const appDir of appDirs) {
      for (const rel of spec.winRelPaths) {
        const candidate = path.join(appDir, rel);
        if (await pathExistsAny(candidate)) {
          return candidate;
        }
      }
    }
  } else if (platform !== 'darwin' && platform !== 'win32' && spec.linuxRelPaths?.length) {
    for (const appDir of appDirs) {
      for (const rel of spec.linuxRelPaths) {
        const candidate = path.join(appDir, rel);
        if (await pathExistsAny(candidate)) {
          return candidate;
        }
      }
    }
  }
  return null;
}

async function detectConfigDirPath(
  spec: AgentCatalogSpec,
  homeDir: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): Promise<string | null> {
  if (!spec.configDirs) return null;
  for (const candidate of spec.configDirs(homeDir, platform, env)) {
    if (await isExistingDirectory(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function buildGuiFallbackAdvice(): CliFallbackAdvice {
  return {
    title: '未检测到本机命令行 AI CLI？依然可以零门槛使用全部功能',
    summary:
      '本工作台坚持零内置 API Key，直接复用你电脑上已登录的 AI 工具。如果你平时使用 Antigravity、Cursor、WorkBuddy 或 DeepSeek Harness 桌面端，可以通过下方 2 种方式无缝联动：',
    steps: [
      '方式一（推荐 · 一键关联 MCP）：在零门槛引导面板或「设置 → MCP 客户端配置」中点击一键关联（或运行 npm run mcp:config），直接接入 Antigravity / Cursor / Claude Desktop / WorkBuddy / DeepSeek Harness，自动读写工作台卡片并检索本地知识库。',
      '方式二（零配置 · 带入片段提问）：在「知识库检索」舱位搜索命中片段后，点击「复制片段 + 提问」直接贴入你常用的桌面端 AI 对话框。',
      '如需解锁网页右侧贾维斯流式对话舱：任选安装 Codex CLI、Claude Code、OpenCode 或 Gemini CLI（或配置自定义 CLI 命令模板），刷新即可自动亮灯。'
    ],
    supportedGuiClients: [
      'Antigravity',
      'WorkBuddy',
      'DeepSeek Harness',
      'Cursor',
      'Claude Desktop'
    ],
    mcpConfigCommand: 'npm run mcp:config'
  };
}

function toDetectedCliInfo(
  agent: DetectedAgentInfo,
  binary: string
): DetectedCliInfo {
  const cliId = agent.cliAdapterId ?? (agent.id as CliAdapterId);
  return {
    id: cliId,
    name: agent.name,
    binary,
    available: agent.available,
    resolvedPath: agent.resolvedPath,
    version: agent.version,
    supportsMcpAutoWire: true,
    supportsSessionResume: Boolean(agent.supportsSessionResume),
    installHint: agent.installHint,
    mcpSetupCommand: agent.mcpSetupCommand,
    kind: agent.kind,
    canDirectChat: agent.canDirectChat,
    canAutoLinkMcp: agent.canAutoLinkMcp,
    mcpLinked: agent.mcpLinked,
    mcpLinkStatus: agent.mcpLinkStatus,
    mcpConfigPath: agent.mcpConfigPath,
    recommendedModels: agent.recommendedModels,
    defaultModelHint: agent.defaultModelHint
  };
}

export async function detectLocalAgents(
  options?: DetectLocalAgentsOptions
): Promise<LocalAgentsDetectionReport> {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const homeDir = options?.homeDir ?? os.homedir();
  const searchDirs = collectSearchDirectories(options);
  const appDirs = collectAppSearchDirectories(options);
  const shouldProbeVersion = options?.probeVersion ?? true;
  const versionTimeoutMs = options?.versionTimeoutMs ?? 2500;
  const repoRoot = options?.repoRoot ?? process.cwd();
  const spaceDir = options?.spaceDir ?? path.resolve(repoRoot, 'my-space');
  // Touch entrypoint resolver so relative paths stay consistent
  resolveMcpEntrypoint(repoRoot);

  const agents = await Promise.all(
    BUILTIN_AGENT_SPECS.map(async (spec): Promise<DetectedAgentInfo> => {
      const [binaryPath, appPath, configDirPath, mcpStatus] = await Promise.all([
        spec.binary
          ? findExecutableInDirs(spec.binary, searchDirs, platform, env)
          : Promise.resolve(null),
        detectAppBundlePath(spec, appDirs, platform),
        detectConfigDirPath(spec, homeDir, platform, env),
        inspectAgentMcpStatus({
          agentId: spec.id,
          repoRoot,
          spaceDir,
          homeDir,
          env,
          platform
        })
      ]);

      let resolvedPath: string | null = null;
      let detectionSource: AgentDetectionSource = 'none';
      if (binaryPath) {
        resolvedPath = binaryPath;
        detectionSource = 'binary';
      } else if (appPath) {
        resolvedPath = appPath;
        detectionSource = 'app-bundle';
      } else if (configDirPath) {
        resolvedPath = configDirPath;
        detectionSource = 'config-dir';
      }

      const version =
        binaryPath && shouldProbeVersion
          ? await probeBinaryVersion(binaryPath, versionTimeoutMs)
          : null;

      const { fallbackCommand } = buildAgentMcpSnippet(spec.id, repoRoot, spaceDir);

      return {
        id: spec.id,
        name: spec.name,
        kind: spec.kind,
        available: resolvedPath !== null,
        canDirectChat: spec.canDirectChat,
        ...(spec.cliAdapterId ? { cliAdapterId: spec.cliAdapterId } : {}),
        canAutoLinkMcp: spec.canAutoLinkMcp,
        mcpLinked: mcpStatus.linked,
        mcpLinkStatus: mcpStatus.status,
        mcpConfigPath: mcpStatus.matchedConfigPath ?? mcpStatus.configPath,
        mcpConfigFormat: mcpStatus.format,
        resolvedPath,
        detectionSource,
        version,
        recommendedModels: spec.recommendedModels.map((m) => ({ ...m })),
        defaultModelHint: spec.defaultModelHint,
        supportsFreeformModel: true,
        installHint: spec.installHint,
        mcpSetupCommand: fallbackCommand,
        supportsSessionResume: spec.supportsSessionResume
      };
    })
  );

  // Optional custom CLI command template entry
  const customTemplate = options?.customCommandTemplate?.trim();
  let customBinaryName = 'custom';
  if (customTemplate) {
    const firstToken =
      customTemplate.split(/\s+/)[0]?.replace(/^["']|["']$/g, '') ?? '';
    customBinaryName = firstToken || 'custom';
    const resolvedCustom = firstToken
      ? await findExecutableInDirs(firstToken, searchDirs, platform, env)
      : null;

    agents.push({
      id: 'custom',
      name: '自定义本机 CLI',
      kind: 'cli',
      available: resolvedCustom !== null,
      canDirectChat: true,
      cliAdapterId: 'custom',
      canAutoLinkMcp: false,
      mcpLinked: false,
      mcpLinkStatus: 'manual-only',
      mcpConfigPath: null,
      mcpConfigFormat: 'json',
      resolvedPath: resolvedCustom,
      detectionSource: resolvedCustom ? 'binary' : 'none',
      version: null,
      recommendedModels: [],
      defaultModelHint: null,
      supportsFreeformModel: true,
      installHint:
        '支持使用 {{prompt}}、{{mcpConfigPath}} 与 {{model}} 模板变量接入任意命令行 Agent。',
      supportsSessionResume: false
    });
  }

  const agentById = new Map(agents.map((item) => [item.id, item]));
  const clis: DetectedCliInfo[] = [];
  for (const cliId of BUILTIN_CLI_ORDER) {
    const spec = BUILTIN_AGENT_SPECS.find((s) => s.id === cliId);
    const detected = agentById.get(cliId);
    if (spec && detected) {
      clis.push(toDetectedCliInfo(detected, spec.binary ?? cliId));
    }
  }
  const customAgent = agentById.get('custom');
  if (customAgent) {
    clis.push(toDetectedCliInfo(customAgent, customBinaryName));
  }

  const availableAgents = agents.filter((a) => a.available);
  const availableClis = clis.filter((c) => c.available);
  const linkedCount = agents.filter((a) => a.mcpLinked).length;

  const recommendedAdapter =
    availableClis.length > 0 ? availableClis[0].id : null;
  const recommendedAgent =
    recommendedAdapter ??
    availableAgents.find((a) => a.canAutoLinkMcp)?.id ??
    availableAgents[0]?.id ??
    null;

  return {
    checkedAt: new Date().toISOString(),
    platform,
    availableCount: availableAgents.length,
    directChatAvailableCount: availableClis.length,
    linkedCount,
    recommendedAdapter,
    recommendedAgent,
    agents,
    clis,
    fallbackAdvice: buildGuiFallbackAdvice()
  };
}

export async function detectLocalClis(
  options?: DetectLocalClisOptions
): Promise<CliDetectionReport> {
  const report = await detectLocalAgents(options);
  return {
    checkedAt: report.checkedAt,
    platform: report.platform,
    availableCount: report.directChatAvailableCount,
    recommendedAdapter: report.recommendedAdapter,
    clis: report.clis,
    fallbackAdvice: report.fallbackAdvice,
    agents: report.agents,
    availableAgentCount: report.availableCount,
    recommendedAgent: report.recommendedAgent
  };
}

export async function resolveCliBinary(
  adapterId: Exclude<CliAdapterId, 'custom'>,
  options?: Pick<
    DetectLocalClisOptions,
    'env' | 'platform' | 'homeDir' | 'extraSearchDirs' | 'includeSystemDirs'
  >
): Promise<string | null> {
  const spec = BUILTIN_AGENT_SPECS.find((item) => item.id === adapterId);
  if (!spec?.binary) return null;
  const searchDirs = collectSearchDirectories(options);
  return findExecutableInDirs(
    spec.binary,
    searchDirs,
    options?.platform ?? process.platform,
    options?.env ?? process.env
  );
}
