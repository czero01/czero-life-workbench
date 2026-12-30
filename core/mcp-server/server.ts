import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { LocalDiscoveryOptions } from '../connectors/index.js';
import { registerWorkbenchPrompts, WORKBENCH_PROMPT_NAMES } from './prompts.js';
import { createMcpStoreContext, type McpStoreContext } from './store.js';
import { registerWorkbenchTools, WORKBENCH_TOOL_NAMES } from './tools.js';

export interface CreateWorkbenchMcpServerOptions {
  spaceDir?: string;
  repoRoot?: string;
  discoveryOptions?: LocalDiscoveryOptions;
  name?: string;
  version?: string;
}

export interface WorkbenchMcpServerInstance {
  server: McpServer;
  context: McpStoreContext;
  spaceDir: string;
  repoRoot: string;
  close: () => Promise<void>;
}

export function createWorkbenchMcpServer(
  options: CreateWorkbenchMcpServerOptions = {}
): WorkbenchMcpServerInstance {
  const context = createMcpStoreContext({
    spaceDir: options.spaceDir,
    repoRoot: options.repoRoot,
    discoveryOptions: options.discoveryOptions
  });

  const server = new McpServer({
    name: options.name ?? 'czero-life-workbench',
    version: options.version ?? '2.0.0'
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
    close: () => server.close()
  };
}

export {
  registerWorkbenchTools,
  WORKBENCH_TOOL_NAMES,
  registerWorkbenchPrompts,
  WORKBENCH_PROMPT_NAMES
};
export * from './store.js';
