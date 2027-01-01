#!/usr/bin/env node
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const extraArgs = process.argv.slice(2);

const serverProc = spawn(npxBin, ['tsx', 'core/server/index.ts', ...extraArgs], {
  cwd: repoRoot,
  env: {
    ...process.env,
    CZERO_DEV_MODE: '1'
  },
  stdio: 'inherit'
});

const viteProc = spawn(npxBin, ['vite'], {
  cwd: repoRoot,
  env: process.env,
  stdio: 'inherit'
});

const children = [serverProc, viteProc];
let shuttingDown = false;
let exitCode = 0;
let closedCount = 0;

function terminateChildren(signal = 'SIGTERM') {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  for (const child of children) {
    if (!child.killed && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill(signal);
      } catch {
        // Ignore already-exited child errors
      }
    }
  }

  const forceTimer = setTimeout(() => {
    for (const child of children) {
      if (!child.killed && child.exitCode === null && child.signalCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore
        }
      }
    }
    process.exit(exitCode);
  }, 3000);

  if (typeof forceTimer.unref === 'function') {
    forceTimer.unref();
  }
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    terminateChildren(sig);
  });
}

function handleChildExit(name, code, signal) {
  closedCount += 1;
  if (!shuttingDown && code !== 0 && code !== null) {
    console.error(`[dev] ${name} exited unexpectedly with code ${code}`);
    exitCode = code;
    terminateChildren('SIGTERM');
  } else if (!shuttingDown && signal) {
    console.error(`[dev] ${name} exited on signal ${signal}`);
    terminateChildren('SIGTERM');
  } else if (!shuttingDown) {
    terminateChildren('SIGTERM');
  }

  if (closedCount >= children.length) {
    process.exit(exitCode);
  }
}

serverProc.on('exit', (code, signal) => handleChildExit('server', code, signal));
viteProc.on('exit', (code, signal) => handleChildExit('vite', code, signal));

serverProc.on('error', (err) => {
  console.error(`[dev] Failed to start backend server: ${err.message}`);
  exitCode = 1;
  terminateChildren('SIGTERM');
});

viteProc.on('error', (err) => {
  console.error(`[dev] Failed to start Vite dev server: ${err.message}`);
  exitCode = 1;
  terminateChildren('SIGTERM');
});
