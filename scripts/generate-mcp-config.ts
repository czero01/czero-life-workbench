import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MCP_STABLE_ENTRYPOINT_SEGMENTS } from '../core/mcp-server/contract.js';
import { resolveRepoRoot } from '../core/schema/index.js';

export type McpClient =
  | 'all'
  | 'codex'
  | 'claude'
  | 'cursor'
  | 'workbuddy'
  | 'opencode'
  | 'deepseek-harness'
  | 'antigravity';

export type SingleMcpClient = Exclude<McpClient, 'all'>;

export const MCP_CLIENTS: readonly SingleMcpClient[] = [
  'codex',
  'claude',
  'cursor',
  'workbuddy',
  'opencode',
  'deepseek-harness',
  'antigravity'
];

const VALID_CLIENTS: readonly McpClient[] = ['all', ...MCP_CLIENTS];

export interface ParsedMcpConfigArgs {
  client: McpClient;
  spaceDir?: string;
  json: boolean;
  help: boolean;
}

export interface McpClientCard {
  id: SingleMcpClient;
  displayName: string;
  targetPath: string;
  format: 'toml' | 'json';
  copyContent: string;
  cliCommand?: string;
  setupHint: string;
}

export interface GeneratedMcpConfig {
  repoRoot: string;
  entrypoint: string;
  nodeCommand?: string;
  isDesktopRuntime?: boolean;
  spaceDir: string;
  buildCommand: string;
  buildNote: string;
  client: McpClient;
  configs: {
    codex?: {
      targetPath: string;
      format: 'toml';
      content: string;
    };
    claude?: {
      targetPath: string;
      format: 'json';
      mcpJson: Record<string, unknown>;
      cliCommand: string;
    };
    cursor?: {
      targetPath: string;
      format: 'json';
      mcpJson: Record<string, unknown>;
    };
    workbuddy?: {
      targetPath: string;
      format: 'json';
      mcpJson: Record<string, unknown>;
    };
    opencode?: {
      targetPath: string;
      format: 'json';
      mcpJson: Record<string, unknown>;
      cliCommand: string;
    };
    'deepseek-harness'?: {
      targetPath: string;
      format: 'json';
      mcpJson: Record<string, unknown>;
    };
    antigravity?: {
      targetPath: string;
      format: 'json';
      mcpJson: Record<string, unknown>;
      cliCommand: string;
    };
  };
  clients: McpClientCard[];
}

export function parseMcpConfigArgs(argv: readonly string[]): ParsedMcpConfigArgs {
  let client: McpClient = 'all';
  let spaceDir: string | undefined;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--client') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error(
          `--client requires one of: ${VALID_CLIENTS.join(', ')}`
        );
      }
      if (!VALID_CLIENTS.includes(next as McpClient)) {
        throw new Error(
          `Unsupported client "${next}". Expected one of: ${VALID_CLIENTS.join(', ')}`
        );
      }
      client = next as McpClient;
      i += 1;
    } else if (arg.startsWith('--client=')) {
      const val = arg.slice('--client='.length);
      if (!VALID_CLIENTS.includes(val as McpClient)) {
        throw new Error(
          `Unsupported client "${val}". Expected one of: ${VALID_CLIENTS.join(', ')}`
        );
      }
      client = val as McpClient;
    } else if (arg === '--space-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--space-dir requires a directory path');
      }
      spaceDir = next;
      i += 1;
    } else if (arg.startsWith('--space-dir=')) {
      const val = arg.slice('--space-dir='.length);
      if (!val) {
        throw new Error('--space-dir requires a non-empty directory path');
      }
      spaceDir = val;
    } else {
      throw new Error(
        `Unknown argument "${arg}". Run with --help to see supported flags.`
      );
    }
  }

  return { client, spaceDir, json, help };
}

function shellQuote(value: string): string {
  if (/^[a-zA-Z0-9_./:-]+$/.test(value)) {
    return value;
  }
  return `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
}

export function buildMcpConfigs(options?: {
  client?: McpClient;
  spaceDir?: string;
  repoRoot?: string;
  env?: NodeJS.ProcessEnv;
}): GeneratedMcpConfig {
  const env = options?.env ?? process.env;
  const repoRoot = options?.repoRoot
    ? path.resolve(options.repoRoot)
    : resolveRepoRoot(import.meta.url);
  const desktopNode = env.CZERO_NODE_BIN?.trim();
  const desktopShim = env.CZERO_MCP_SHIM?.trim();
  const isDesktopRuntime = Boolean(
    env.CZERO_DESKTOP_SHELL === '1' || desktopNode || desktopShim
  );
  const nodeCommand = desktopNode ? path.resolve(desktopNode) : 'node';
  const entrypoint = desktopShim
    ? path.resolve(desktopShim)
    : path.resolve(repoRoot, ...MCP_STABLE_ENTRYPOINT_SEGMENTS);
  const spaceDir = options?.spaceDir
    ? path.resolve(options.spaceDir)
    : path.resolve(repoRoot, 'my-space');
  const client = options?.client ?? 'all';

  const standardServerEntry = {
    command: nodeCommand,
    args: [entrypoint],
    env: {
      CZERO_SPACE_DIR: spaceDir
    }
  };

  const standardMcpJson = {
    mcpServers: {
      'czero-workbench': standardServerEntry
    }
  };

  const opencodeMcpJson = {
    mcp: {
      servers: {
        'czero-workbench': {
          type: 'local',
          command: [nodeCommand, entrypoint],
          environment: {
            CZERO_SPACE_DIR: spaceDir
          }
        }
      }
    }
  };

  const include = (target: SingleMcpClient): boolean =>
    client === 'all' || client === target;

  const configs: GeneratedMcpConfig['configs'] = {};
  const clients: McpClientCard[] = [];

  if (include('codex')) {
    const toml = [
      '[mcp_servers.czero_workbench]',
      `command = ${JSON.stringify(nodeCommand)}`,
      `args = [${JSON.stringify(entrypoint)}]`,
      '',
      '[mcp_servers.czero_workbench.env]',
      `CZERO_SPACE_DIR = ${JSON.stringify(spaceDir)}`
    ].join('\n');
    configs.codex = {
      targetPath: '~/.codex/config.toml',
      format: 'toml',
      content: toml
    };
    clients.push({
      id: 'codex',
      displayName: 'Codex CLI',
      targetPath: configs.codex.targetPath,
      format: 'toml',
      copyContent: toml,
      setupHint: '将以上 TOML 片段追加粘贴到 ~/.codex/config.toml 末尾并重启 Codex 即可。'
    });
  }

  if (include('claude')) {
    const cliCommand = `claude mcp add --scope user czero-workbench -e CZERO_SPACE_DIR=${shellQuote(spaceDir)} -- ${shellQuote(nodeCommand)} ${shellQuote(entrypoint)}`;
    configs.claude = {
      targetPath: '.mcp.json',
      format: 'json',
      mcpJson: standardMcpJson,
      cliCommand
    };
    clients.push({
      id: 'claude',
      displayName: 'Claude Code',
      targetPath: configs.claude.targetPath,
      format: 'json',
      copyContent: JSON.stringify(standardMcpJson, null, 2),
      cliCommand,
      setupHint: '可直接运行一键 CLI 命令全局注册，或将 JSON 写入项目根目录 .mcp.json。'
    });
  }

  if (include('cursor')) {
    configs.cursor = {
      targetPath: '.cursor/mcp.json',
      format: 'json',
      mcpJson: standardMcpJson
    };
    clients.push({
      id: 'cursor',
      displayName: 'Cursor',
      targetPath: configs.cursor.targetPath,
      format: 'json',
      copyContent: JSON.stringify(standardMcpJson, null, 2),
      setupHint: '在 Cursor 设置 → MCP 中点击 Add new MCP server，或粘贴至 .cursor/mcp.json。'
    });
  }

  if (include('workbuddy')) {
    configs.workbuddy = {
      targetPath: 'WorkBuddy MCP Settings (mcpServers JSON)',
      format: 'json',
      mcpJson: standardMcpJson
    };
    clients.push({
      id: 'workbuddy',
      displayName: 'WorkBuddy',
      targetPath: configs.workbuddy.targetPath,
      format: 'json',
      copyContent: JSON.stringify(standardMcpJson, null, 2),
      setupHint: '打开 WorkBuddy → 设置 → MCP 服务 → 导入 JSON，粘贴后开启开关即可连接。'
    });
  }

  if (include('opencode')) {
    const cliCommand = `opencode mcp add --global --env CZERO_SPACE_DIR=${shellQuote(spaceDir)} czero-workbench -- ${shellQuote(nodeCommand)} ${shellQuote(entrypoint)}`;
    configs.opencode = {
      targetPath: 'opencode.json (or ~/.config/opencode/opencode.json)',
      format: 'json',
      mcpJson: opencodeMcpJson,
      cliCommand
    };
    clients.push({
      id: 'opencode',
      displayName: 'OpenCode',
      targetPath: configs.opencode.targetPath,
      format: 'json',
      copyContent: JSON.stringify(opencodeMcpJson, null, 2),
      cliCommand,
      setupHint: '可运行一行 opencode mcp add 全局添加，或将配置合并到 opencode.json 的 mcp.servers 字段。'
    });
  }

  if (include('deepseek-harness')) {
    configs['deepseek-harness'] = {
      targetPath: 'DeepSeek Harness MCP Settings (mcpServers JSON)',
      format: 'json',
      mcpJson: standardMcpJson
    };
    clients.push({
      id: 'deepseek-harness',
      displayName: 'DeepSeek Harness',
      targetPath: configs['deepseek-harness'].targetPath,
      format: 'json',
      copyContent: JSON.stringify(standardMcpJson, null, 2),
      setupHint: '打开 DeepSeek Harness → MCP 工具配置，粘贴上述 mcpServers JSON 并保存启用。'
    });
  }

  if (include('antigravity')) {
    const cliCommand = `agy mcp add -e CZERO_SPACE_DIR=${shellQuote(spaceDir)} czero-workbench -- ${shellQuote(nodeCommand)} ${shellQuote(entrypoint)}`;
    configs.antigravity = {
      targetPath: '~/.gemini/config/mcp_config.json',
      format: 'json',
      mcpJson: standardMcpJson,
      cliCommand
    };
    clients.push({
      id: 'antigravity',
      displayName: 'Antigravity',
      targetPath: configs.antigravity.targetPath,
      format: 'json',
      copyContent: JSON.stringify(standardMcpJson, null, 2),
      cliCommand,
      setupHint:
        '可在工作台一键自动写入官方全局配置 ~/.gemini/config/mcp_config.json，或直接运行 agy mcp add 命令接入 Antigravity App / IDE / CLI。'
    });
  }

  return {
    repoRoot,
    entrypoint,
    nodeCommand,
    isDesktopRuntime,
    spaceDir,
    buildCommand: isDesktopRuntime ? '' : 'npm run build',
    buildNote: isDesktopRuntime
      ? 'Desktop client bundles its own Node runtime and hot-update-safe mcp-entry.mjs shim; no separate Node installation or build step is required.'
      : 'Run `npm run build` first so the compiled Node ESM entrypoint exists at dist/server/core/mcp-server/index.js (no tsx runtime needed for external agents).',
    client,
    configs,
    clients
  };
}

export function getStructuredMcpConfigs(options?: {
  client?: McpClient;
  spaceDir?: string;
  repoRoot?: string;
  env?: NodeJS.ProcessEnv;
}): GeneratedMcpConfig {
  return buildMcpConfigs(options);
}

export function formatHumanMcpConfig(result: GeneratedMcpConfig): string {
  const lines: string[] = [
    '# C-Zero LifeOS Workbench · MCP Client Configuration',
    `# Repo Root : ${result.repoRoot}`,
    `# Entrypoint: ${result.entrypoint}`,
    `# Space Dir : ${result.spaceDir}`,
    `# NOTE      : Run \`${result.buildCommand}\` first so the compiled Node ESM entrypoint exists!`,
    ''
  ];

  if (result.configs.codex) {
    lines.push(
      `## 1. Codex (${result.configs.codex.targetPath})`,
      '```toml',
      result.configs.codex.content,
      '```',
      ''
    );
  }

  if (result.configs.claude) {
    lines.push(
      `## 2. Claude Code (${result.configs.claude.targetPath} or CLI)`,
      'Option A — Project `.mcp.json`:',
      '```json',
      JSON.stringify(result.configs.claude.mcpJson, null, 2),
      '```',
      'Option B — Global CLI command:',
      '```bash',
      result.configs.claude.cliCommand,
      '```',
      ''
    );
  }

  if (result.configs.cursor) {
    lines.push(
      `## 3. Cursor (${result.configs.cursor.targetPath})`,
      '```json',
      JSON.stringify(result.configs.cursor.mcpJson, null, 2),
      '```',
      ''
    );
  }

  if (result.configs.workbuddy) {
    lines.push(
      `## 4. WorkBuddy (${result.configs.workbuddy.targetPath})`,
      '```json',
      JSON.stringify(result.configs.workbuddy.mcpJson, null, 2),
      '```',
      ''
    );
  }

  if (result.configs.opencode) {
    lines.push(
      `## 5. OpenCode (${result.configs.opencode.targetPath} or CLI)`,
      'Option A — `opencode.json`:',
      '```json',
      JSON.stringify(result.configs.opencode.mcpJson, null, 2),
      '```',
      'Option B — Global CLI command:',
      '```bash',
      result.configs.opencode.cliCommand,
      '```',
      ''
    );
  }

  if (result.configs['deepseek-harness']) {
    lines.push(
      `## 6. DeepSeek Harness (${result.configs['deepseek-harness'].targetPath})`,
      '```json',
      JSON.stringify(result.configs['deepseek-harness'].mcpJson, null, 2),
      '```',
      ''
    );
  }

  if (result.configs.antigravity) {
    lines.push(
      `## 7. Antigravity (${result.configs.antigravity.targetPath} or CLI)`,
      'Option A — Global `~/.gemini/config/mcp_config.json`:',
      '```json',
      JSON.stringify(result.configs.antigravity.mcpJson, null, 2),
      '```',
      'Option B — Official CLI command:',
      '```bash',
      result.configs.antigravity.cliCommand,
      '```',
      ''
    );
  }

  return lines.join('\n');
}

function printUsage(): void {
  console.log(
    [
      'Usage: npm run mcp:config -- [--client <all|codex|claude|cursor|workbuddy|opencode|deepseek-harness|antigravity>] [--space-dir <path>] [--json]',
      '',
      'Options:',
      '  --client <name>     Target client: all (default), codex, claude, cursor, workbuddy, opencode, deepseek-harness, antigravity',
      '  --space-dir <path>  Override CZERO_SPACE_DIR (defaults to <repoRoot>/my-space)',
      '  --json              Emit machine-readable JSON output',
      '  -h, --help          Show this help message'
    ].join('\n')
  );
}

export function runMcpConfigCli(argv: readonly string[] = process.argv.slice(2)): number {
  try {
    const args = parseMcpConfigArgs(argv);
    if (args.help) {
      printUsage();
      return 0;
    }
    const generated = buildMcpConfigs({
      client: args.client,
      spaceDir: args.spaceDir
    });
    if (args.json) {
      console.log(JSON.stringify(generated, null, 2));
    } else {
      console.log(formatHumanMcpConfig(generated));
    }
    return 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

const isDirectExecution =
  !process.env.CZERO_ESBUILD_ENTRY &&
  Boolean(process.argv[1]) &&
  path.basename(fileURLToPath(import.meta.url)).startsWith('generate-mcp-config.') &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  process.exit(runMcpConfigCli());
}
