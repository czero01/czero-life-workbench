#!/usr/bin/env node
/**
 * Builds and installs the local `C-Zero LifeOS Dev.app` desktop shell with:
 * - Distinct DEV-badged macOS icon (`desktop/src-tauri/icons-dev/`)
 * - Isolated bundle identifier (`site.czero.workbench.dev`) so it runs side-by-side
 *   with the packaged Release `C-Zero LifeOS.app` without single-instance or data conflicts
 * - Live repository wiring (`resources/dev-runtime.json`) pointing directly to this
 *   workspace and its `my-space/` directory (no `seed-kernel.tar.gz` repackaging required)
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..');
const tauriDir = path.join(desktopRoot, 'src-tauri');

const DEV_APP_NAME = 'C-Zero LifeOS Dev.app';
const DEV_BUNDLE_ID = 'site.czero.workbench.dev';
const INSTALLED_DEV_APP = path.join('/Applications', DEV_APP_NAME);
const BUILT_DEV_APP = path.join(
  tauriDir,
  'target',
  'release',
  'bundle',
  'macos',
  DEV_APP_NAME
);

function runOrThrow(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    ...options
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

function stopRunningDevAppMacOS() {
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
  const killPatterns = [
    `${INSTALLED_DEV_APP}/Contents/MacOS/czero-desktop`,
    `${INSTALLED_DEV_APP}/Contents/MacOS/czero-node`,
    `${BUILT_DEV_APP}/Contents/MacOS/czero-desktop`,
    `${BUILT_DEV_APP}/Contents/MacOS/czero-node`
  ];
  for (const pat of killPatterns) {
    try {
      execFileSync('pkill', ['-f', pat], { stdio: 'ignore' });
    } catch {
      // Ignore when no matching process exists
    }
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      'regen-icons': { type: 'boolean', default: false },
      'no-install': { type: 'boolean', default: false }
    }
  });

  // 1. Ensure DEV-badged icons exist
  const devIcns = path.join(tauriDir, 'icons-dev', 'icon.icns');
  const devPng = path.join(tauriDir, 'icons-dev', '128x128@2x.png');
  if (values['regen-icons'] || !fsSync.existsSync(devIcns) || !fsSync.existsSync(devPng)) {
    console.log('[desktop:dev:install] generating DEV-badged application icons...');
    runOrThrow(process.execPath, [path.join(desktopRoot, 'scripts', 'generate-dev-icons.mjs')], {
      cwd: repoRoot
    });
  }

  // 2. Ensure verified Node 22 sidecar binary is present (skip seed-kernel.tar.gz!)
  console.log('[desktop:dev:install] verifying bundled Node 22 sidecar binary...');
  runOrThrow(
    process.execPath,
    [path.join(desktopRoot, 'scripts', 'prepare-sidecar.mjs'), '--only-node'],
    { cwd: repoRoot }
  );

  // 3. Write gitignored dev-runtime.json so standalone double-click finds this local repo & my-space
  const resourcesDir = path.join(tauriDir, 'resources');
  await fs.mkdir(resourcesDir, { recursive: true });
  const devRuntimePath = path.join(resourcesDir, 'dev-runtime.json');
  const devRuntimeMeta = {
    repoRoot,
    defaultSpaceDir: path.join(repoRoot, 'my-space'),
    generatedAt: new Date().toISOString()
  };
  await fs.writeFile(devRuntimePath, `${JSON.stringify(devRuntimeMeta, null, 2)}\n`, 'utf-8');
  console.log(`[desktop:dev:install] wrote ${devRuntimePath}`);

  // 4. Build the lightweight Dev `.app` shell via `tauri.dev.conf.json`
  console.log('[desktop:dev:install] building C-Zero LifeOS Dev.app...');
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  runOrThrow(
    npmBin,
    [
      '--prefix',
      'desktop',
      'run',
      'tauri',
      '--',
      'build',
      '--config',
      'src-tauri/tauri.dev.conf.json',
      '--bundles',
      'app'
    ],
    { cwd: repoRoot }
  );

  if (process.platform === 'darwin' && !values['no-install']) {
    if (!fsSync.existsSync(BUILT_DEV_APP)) {
      throw new Error(`Expected built Dev app bundle not found: ${BUILT_DEV_APP}`);
    }
    console.log(`[desktop:dev:install] installing ${INSTALLED_DEV_APP}...`);
    stopRunningDevAppMacOS();
    await fs.rm(INSTALLED_DEV_APP, { recursive: true, force: true });
    runOrThrow('ditto', [BUILT_DEV_APP, INSTALLED_DEV_APP]);

    // Refresh macOS LaunchServices registration so Finder & Dock pick up the DEV icon immediately
    try {
      execFileSync('touch', [INSTALLED_DEV_APP], { stdio: 'ignore' });
      const lsregister =
        '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
      if (fsSync.existsSync(lsregister)) {
        execFileSync(lsregister, ['-f', INSTALLED_DEV_APP], { stdio: 'ignore' });
      }
    } catch {
      // Non-fatal icon cache refresh
    }

    console.log('');
    console.log(`[desktop:dev:install] ✅ 已安装本地开发版 APP: ${INSTALLED_DEV_APP}`);
    console.log(`[desktop:dev:install]    - 图标已带醒目 DEV 角标，Bundle ID: ${DEV_BUNDLE_ID}`);
    console.log(`[desktop:dev:install]    - 默认直连仓库与个人空间: ${devRuntimeMeta.defaultSpaceDir}`);
    console.log('[desktop:dev:install]    - 实时热更新开发: npm run dev:app');
    console.log('[desktop:dev:install]    - 日常免终端直启: 直接双击 /Applications/C-Zero LifeOS Dev.app');
  } else {
    console.log(`[desktop:dev:install] ✅ built Dev app bundle: ${BUILT_DEV_APP}`);
  }
}

main().catch((err) => {
  console.error('[desktop:dev:install] failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
