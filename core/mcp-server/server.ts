import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { LocalDiscoveryOptions } from '../connectors/index.js';
import { MCP_VERSION_FALLBACK } from './contract.js';
import { registerWorkbenchPrompts, WORKBENCH_PROMPT_NAMES } from './prompts.js';
import { createMcpStoreContext, type McpStoreContext } from './store.js';
import { registerWorkbenchTools, WORKBENCH_TOOL_NAMES } from './tools.js';

export interface CreateWorkbenchMcpServerOptions {
  spaceDir?: string;
  repoRoot?: string;
  discoveryOptions?: LocalDiscoveryOptions;
  name?: string;
  version?: string;
  startedKernelVersion?: string;
  startedSchemaVersion?: string;
}

export interface WorkbenchMcpServerInstance {
  server: McpServer;
  context: McpStoreContext;
  spaceDir: string;
  repoRoot: string;
  serverVersion: string;
  close: () => Promise<void>;
}

export function createWorkbenchMcpServer(
  options: CreateWorkbenchMcpServerOptions = {}
): WorkbenchMcpServerInstance {
  const context = createMcpStoreContext({
    spaceDir: options.spaceDir,
    repoRoot: options.repoRoot,
    discoveryOptions: options.discoveryOptions,
    startedKernelVersion: options.startedKernelVersion ?? options.version,
    startedSchemaVersion: options.startedSchemaVersion
  });

  const serverVersion =
    options.version ?? context.startedKernelVersion ?? MCP_VERSION_FALLBACK;

  const server = new McpServer({
    name: options.name ?? 'czero-life-workbench',
    version: serverVersion
  });

  registerWorkbenchTools(server, context);
  registerWorkbenchPrompts(server, context);

  const originalClose = server.close.bind(server);
  const cleanupContext = () => {
    context.close?.();
  };

  const prevOnClose = server.server.onclose;
  server.server.onclose = () => {
    try {
      prevOnClose?.();
    } finally {
      cleanupContext();
    }
  };

  server.close = async (): Promise<void> => {
    try {
      await originalClose();
    } finally {
      cleanupContext();
    }
  };

  return {
    server,
    context,
    spaceDir: context.spaceDir,
    repoRoot: context.repoRoot,
    serverVersion,
    close: () => server.close()
  };
}

export {
  registerWorkbenchTools,
  WORKBENCH_TOOL_NAMES,
  registerWorkbenchPrompts,
  WORKBENCH_PROMPT_NAMES
};
export * from './contract.js';
export * from './store.js';
