#!/usr/bin/env node
/**
 * Lightweight supervisor wrapper for `npm start`, `start.command`, and `start.bat`.
 * When the workbench self-updates and exits with code 75 (`CZERO_RESTART_EXIT_CODE`),
 * this wrapper immediately boots the freshly updated `dist/server/core/server/index.js`
 * in the exact same terminal process without closing the user's window.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RESTART_EXIT_CODE = 75;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const serverEntry = path.join(repoRoot, 'dist', 'server', 'core', 'server', 'index.js');
const forwardedArgs = process.argv.slice(2);

let activeChild = null;
let stopping = false;
let skipNextStartupAutoUpdate = false;

function forwardSignal(signal) {
  stopping = true;
  if (activeChild && !activeChild.killed) {
    try {
      activeChild.kill(signal);
    } catch {
      // ignore signal race
    }
  }
}

process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

function launch() {
  const childEnv = {
    ...process.env,
    CZERO_SUPERVISED: '1',
    ...(skipNextStartupAutoUpdate ? { CZERO_DISABLE_STARTUP_AUTO_UPDATE: '1' } : {})
  };
  skipNextStartupAutoUpdate = false;

  const child = spawn(process.execPath, [serverEntry, ...forwardedArgs], {
    cwd: repoRoot,
    env: childEnv,
    stdio: 'inherit'
  });
  activeChild = child;

  child.on('exit', (code, signal) => {
    activeChild = null;
    if (!stopping && code === RESTART_EXIT_CODE) {
      console.log('[czero-supervisor] 正在拉起新版工作台服务...');
      skipNextStartupAutoUpdate = true;
      setTimeout(launch, 200);
      return;
    }
    if (signal) {
      process.exit(0);
    }
    process.exit(code ?? 0);
  });

  child.on('error', (err) => {
    console.error('[czero-supervisor] 无法启动工作台服务:', err);
    process.exit(1);
  });
}

launch();
