#!/usr/bin/env node
/**
 * Launches the native `C-Zero LifeOS Dev.app` desktop shell wired directly to:
 * - Live Vite HMR dev server (`http://127.0.0.1:<vitePort>`) for instant React/CSS updates
 * - Live TypeScript backend (`tsx core/server/index.ts`) spawned inside the native
 *   desktop app shell with full macOS native notification bridge & tray support
 * - This repository's own `my-space/` (completely isolated from Release `C-Zero LifeOS.app`)
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fsSync from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const DEV_APP_NAME = 'C-Zero LifeOS Dev.app';
const DEV_BUNDLE_ID = 'site.czero.workbench.dev';
const INSTALLED_DEV_APP = path.join('/Applications', DEV_APP_NAME);
const BUILT_DEV_APP = path.join(
  repoRoot,
  'desktop',
  'src-tauri',
  'target',
  'release',
  'bundle',
  'macos',
  DEV_APP_NAME
);

function isPortAvailable(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, host, () => {
      server.close(() => resolve(true));
    });
  });
}

async function pickFreePort(preferredStart, preferredEnd, host = '127.0.0.1') {
  for (let p = preferredStart; p <= preferredEnd; p += 1) {
    if (await isPortAvailable(p, host)) return p;
  }
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, host, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : preferredStart;
      server.close(() => resolve(port));
    });
  });
}

function probeHttpReady(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 1000 }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 500);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForUrl(url, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await probeHttpReady(url)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${url}`);
}

function stopExistingDevApp() {
  if (process.platform !== 'darwin') return;
  try {
    execFileSync(
      'osascript',
      ['-e', `tell application id "${DEV_BUNDLE_ID}" to quit`],
      { stdio: 'ignore' }
    );
  } catch {
    // Ignore when not running
  }
  const patterns = [
    `${INSTALLED_DEV_APP}/Contents/MacOS/czero-desktop`,
    `${INSTALLED_DEV_APP}/Contents/MacOS/czero-node`,
    `${BUILT_DEV_APP}/Contents/MacOS/czero-desktop`,
    `${BUILT_DEV_APP}/Contents/MacOS/czero-node`
  ];
  for (const pat of patterns) {
    try {
      execFileSync('pkill', ['-f', pat], { stdio: 'ignore' });
    } catch {
      // Ignore
    }
  }
}

function resolveDevAppBinary() {
  const candidates = [
    path.join(INSTALLED_DEV_APP, 'Contents', 'MacOS', 'czero-desktop'),
    path.join(BUILT_DEV_APP, 'Contents', 'MacOS', 'czero-desktop')
  ];
  return candidates.find((p) => fsSync.existsSync(p)) ?? null;
}

async function main() {
  const { values } = parseArgs({
    options: {
      'space-dir': { type: 'string' },
      'rebuild-shell': { type: 'boolean', default: false }
    },
    allowPositionals: true
  });

  if (process.platform !== 'darwin') {
    throw new Error('`npm run dev:app` currently targets the macOS C-Zero LifeOS Dev.app bundle.');
  }

  let devBinary = resolveDevAppBinary();
  if (!devBinary || values['rebuild-shell']) {
    console.log('[dev:app] C-Zero LifeOS Dev.app 尚未安装或指定重建，正在自动构建安装...');
    const res = spawnSync(
      process.execPath,
      [path.join(repoRoot, 'desktop', 'scripts', 'build-dev-app.mjs')],
      { cwd: repoRoot, stdio: 'inherit' }
    );
    if (res.status !== 0) {
      process.exit(res.status ?? 1);
    }
    devBinary = resolveDevAppBinary();
  }

  if (!devBinary) {
    throw new Error('未找到 C-Zero LifeOS Dev.app 可执行文件，请先运行 npm run desktop:dev:install');
  }

  // Stop any standalone Dev APP so this HMR session owns the Dev single-instance window
  stopExistingDevApp();
  await new Promise((r) => setTimeout(r, 350));

  const backendPort = await pickFreePort(4310, 4325, '0.0.0.0');
  const vitePort = await pickFreePort(5173, 5190, '127.0.0.1');
  const frontendUrl = `http://127.0.0.1:${vitePort}`;
  const spaceDir = values['space-dir']?.trim()
    ? path.resolve(values['space-dir'].trim())
    : path.join(repoRoot, 'my-space');

  console.log(`[dev:app] 启动本地开发版 APP（热更新模式）`);
  console.log(`[dev:app]   前端 Vite HMR : ${frontendUrl}`);
  console.log(`[dev:app]   后端 API 端口 : http://127.0.0.1:${backendPort} (tsx 实时代码)`);
  console.log(`[dev:app]   个人空间目录  : ${spaceDir}`);

  const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const viteProc = spawn(
    npxBin,
    ['vite', '--host', '127.0.0.1', '--port', String(vitePort), '--strictPort'],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        PORT: String(backendPort)
      },
      stdio: 'inherit'
    }
  );

  let appProc = null;
  let shuttingDown = false;

  function shutdown(exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    stopExistingDevApp();
    for (const child of [appProc, viteProc]) {
      if (child && !child.killed && child.exitCode === null) {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    }
    setTimeout(() => {
      for (const child of [appProc, viteProc]) {
        if (child && !child.killed && child.exitCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }
      process.exit(exitCode);
    }, 1500).unref();
  }

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => shutdown(0));
  }

  viteProc.on('exit', (code) => {
    if (!shuttingDown) {
      console.error(`[dev:app] Vite dev server exited (code=${code ?? 0})`);
      shutdown(code ?? 0);
    }
  });

  await waitForUrl(frontendUrl);

  appProc = spawn(devBinary, [], {
    cwd: repoRoot,
    env: {
      ...process.env,
      CZERO_DEV_REPO_ROOT: repoRoot,
      CZERO_DEV_SPACE_DIR: spaceDir,
      CZERO_DEV_BACKEND_MODE: 'tsx',
      CZERO_DEV_BACKEND_PORT: String(backendPort),
      CZERO_DEV_FRONTEND_URL: frontendUrl
    },
    stdio: 'inherit'
  });

  appProc.on('exit', (code) => {
    if (!shuttingDown) {
      console.log(`[dev:app] C-Zero LifeOS Dev.app exited (code=${code ?? 0})`);
      shutdown(code ?? 0);
    }
  });
}

main().catch((err) => {
  console.error('[dev:app] failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
