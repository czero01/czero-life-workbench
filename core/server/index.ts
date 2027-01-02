import { spawn } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CZERO_RESTART_EXIT_CODE } from '../updater/index.js';
import { createWorkbenchServer } from './app.js';
import { detectLanInfo } from './lan.js';

export interface ServerCliOptions {
  port?: number;
  host?: string;
  spaceDir?: string;
  repoRoot?: string;
}

export function parseServerCliArgs(argv: string[]): ServerCliOptions {
  const options: ServerCliOptions = {};

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--port requires a numeric port');
      }
      options.port = Number(next);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      options.port = Number(arg.slice('--port='.length));
    } else if (arg === '--host') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--host requires a host address');
      }
      options.host = next;
      i += 1;
    } else if (arg.startsWith('--host=')) {
      options.host = arg.slice('--host='.length);
    } else if (arg === '--space-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--space-dir requires a directory path');
      }
      options.spaceDir = next;
      i += 1;
    } else if (arg.startsWith('--space-dir=')) {
      options.spaceDir = arg.slice('--space-dir='.length);
    } else if (arg === '--repo-root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--repo-root requires a directory path');
      }
      options.repoRoot = next;
      i += 1;
    } else if (arg.startsWith('--repo-root=')) {
      options.repoRoot = arg.slice('--repo-root='.length);
    }
  }

  return options;
}

export async function startWorkbenchServerCli(
  argv: string[] = process.argv.slice(2)
): Promise<void> {
  const cliOptions = parseServerCliArgs(argv);
  let restarting = false;
  const server = createWorkbenchServer({
    ...cliOptions,
    onRestartRequested: ({ fromVersion, toVersion }) => {
      if (restarting) return;
      restarting = true;
      console.log(
        `[czero-server] update applied (v${fromVersion} -> v${toVersion}); restarting server...`
      );
      void (async () => {
        try {
          await server.close();
        } catch (err) {
          console.error('[czero-server] error closing server before restart:', err);
        }
        if (process.env.CZERO_SUPERVISED === '1') {
          process.exit(CZERO_RESTART_EXIT_CODE);
        }
        try {
          const child = spawn(process.execPath, process.argv.slice(1), {
            cwd: process.cwd(),
            env: process.env,
            detached: true,
            stdio: 'inherit'
          });
          child.unref();
        } catch (err) {
          console.error('[czero-server] failed to respawn server process:', err);
        }
        process.exit(0);
      })();
    }
  });

  // Startup live auto-update: before binding the HTTP port or opening watchers,
  // check for the latest signed release (fail-silent when offline, reusing any already-staged
  // archive on disk) and apply it losslessly so every launch — including from AI Agents —
  // automatically boots on the newest version.
  // Under the Tauri desktop shell (`CZERO_DESKTOP_SHELL=1`), the Rust supervisor handles
  // instant A/B slot promotion before spawning Node so window paint is never blocked.
  if (
    process.env.CZERO_DEV_MODE !== '1' &&
    process.env.CZERO_DISABLE_STARTUP_AUTO_UPDATE !== '1' &&
    process.env.CZERO_DESKTOP_SHELL !== '1'
  ) {
    try {
      const startupApplied = await server.updaterManager.syncAndApplyUpdateOnStartup({
        onLog: (msg) => console.log(`[czero-server] ${msg}`)
      });
      if (startupApplied.applied) {
        console.log(
          `[czero-server] startup auto-update applied (v${startupApplied.fromVersion} -> v${startupApplied.toVersion}); booting updated kernel...`
        );
        try {
          await server.close();
        } catch (err) {
          console.error('[czero-server] error closing server after startup update:', err);
        }
        if (process.env.CZERO_SUPERVISED === '1') {
          process.exit(CZERO_RESTART_EXIT_CODE);
        }
        try {
          const child = spawn(process.execPath, process.argv.slice(1), {
            cwd: process.cwd(),
            env: {
              ...process.env,
              CZERO_DISABLE_STARTUP_AUTO_UPDATE: '1'
            },
            detached: true,
            stdio: 'inherit'
          });
          child.unref();
        } catch (err) {
          console.error('[czero-server] failed to respawn server after startup update:', err);
        }
        process.exit(0);
      }
    } catch (err) {
      console.warn(
        `[czero-server] startup auto-update skipped (${err instanceof Error ? err.message : String(err)}); continuing with current version.`
      );
    }
  }

  const port = await server.start();
  const lan = await detectLanInfo(port);

  console.log(`[czero-server] listening on http://127.0.0.1:${port}`);
  if (lan.preferredUrl) {
    console.log(`[czero-server] LAN mobile URL: ${lan.preferredUrl}`);
  } else if (lan.fallbackHint) {
    console.log(`[czero-server] ${lan.fallbackHint}`);
  }
  console.log(`[czero-server] spaceDir: ${server.spaceDir}`);

  const shutdown = async () => {
    try {
      await server.close();
    } catch (err) {
      console.error('[czero-server] error during shutdown:', err);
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
  startWorkbenchServerCli().catch((err) => {
    console.error('[czero-server] fatal startup error:', err);
    process.exit(1);
  });
}

export * from './app.js';
export * from './http-utils.js';
export * from './lan.js';
export * from './updater-routes.js';
export * from './v2-routes.js';
export * from './watcher.js';
export * from './workbench-loader.js';
