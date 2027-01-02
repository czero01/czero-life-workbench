import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createWorkbenchMcpServer } from './server.js';

export interface McpCliOptions {
  spaceDir?: string;
  repoRoot?: string;
}

export function parseMcpCliArgs(argv: string[]): McpCliOptions {
  let spaceDir: string | undefined;
  let repoRoot: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--space-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--space-dir requires a directory path');
      }
      spaceDir = next;
      i += 1;
    } else if (arg.startsWith('--space-dir=')) {
      spaceDir = arg.slice('--space-dir='.length);
    } else if (arg === '--repo-root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--repo-root requires a directory path');
      }
      repoRoot = next;
      i += 1;
    } else if (arg.startsWith('--repo-root=')) {
      repoRoot = arg.slice('--repo-root='.length);
    }
  }

  return { spaceDir, repoRoot };
}

export async function startMcpStdioServer(
  argv: string[] = process.argv.slice(2)
): Promise<void> {
  const options = parseMcpCliArgs(argv);
  const { server } = createWorkbenchMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = async () => {
    try {
      await server.close();
    } catch (err) {
      console.error('[czero-mcp] error during shutdown:', err);
    }
  };

  process.once('SIGINT', () => {
    void shutdown().finally(() => process.exit(0));
  });
  process.once('SIGTERM', () => {
    void shutdown().finally(() => process.exit(0));
  });
}

function safeRealpath(targetPath: string): string {
  try {
    return fsSync.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  safeRealpath(process.argv[1]) === safeRealpath(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  startMcpStdioServer().catch((err) => {
    console.error('[czero-mcp] fatal startup error:', err);
    process.exit(1);
  });
}

export * from './server.js';
