#!/usr/bin/env node
/**
 * Resets ONLY the local Release desktop app sandbox (`C-Zero LifeOS.app` / `site.czero.workbench`)
 * so you can cleanly test a fresh-install cold start from a newly packaged `.dmg`.
 *
 * Strictly preserves:
 * - Repository `my-space/` (your real daily space)
 * - Local Dev APP (`C-Zero LifeOS Dev.app` / `site.czero.workbench.dev` / `site.czero.CZeroLifeOSDev`)
 * - Signing keys & local models (`~/.czero/`, `~/.czero-life-workbench/`)
 */
import { execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

const RELEASE_APP_PATH = '/Applications/C-Zero LifeOS.app';
const RELEASE_BUNDLE_ID = 'site.czero.workbench';

async function main() {
  const { values } = parseArgs({
    options: {
      'remove-app': { type: 'boolean', default: false }
    }
  });

  if (process.platform !== 'darwin') {
    throw new Error('`desktop:reset-sandbox` currently supports macOS.');
  }

  const home = os.homedir();
  const tmpDir = os.tmpdir().replace(/\/+$/, '');
  const launchAgentPlist = path.join(home, 'Library', 'LaunchAgents', 'C-Zero LifeOS.plist');

  // 1. Gracefully stop ONLY Release `C-Zero LifeOS.app` (never Dev APP or repo server)
  try {
    execFileSync(
      'osascript',
      ['-e', `tell application id "${RELEASE_BUNDLE_ID}" to quit`],
      { stdio: 'ignore' }
    );
  } catch {
    // Ignore when not running
  }
  await new Promise((r) => setTimeout(r, 600));
  for (const pat of [
    `${RELEASE_APP_PATH}/Contents/MacOS/czero-desktop`,
    `${RELEASE_APP_PATH}/Contents/MacOS/czero-node`
  ]) {
    try {
      execFileSync('pkill', ['-f', pat], { stdio: 'ignore' });
    } catch {
      // Ignore
    }
  }
  await new Promise((r) => setTimeout(r, 300));

  // 2. Unload Release LaunchAgent if registered
  try {
    const uid = String(process.getuid?.() ?? '');
    if (uid && fsSync.existsSync(launchAgentPlist)) {
      execFileSync('launchctl', ['bootout', `gui/${uid}`, launchAgentPlist], {
        stdio: 'ignore'
      });
    }
  } catch {
    // Ignore if already unloaded
  }

  // 3. Remove ONLY Release desktop app sandbox directories & caches
  const targets = [
    path.join(home, 'Library', 'Application Support', 'site.czero.CZeroLifeOS'),
    path.join(home, 'Library', 'WebKit', RELEASE_BUNDLE_ID),
    path.join(home, 'Library', 'Caches', RELEASE_BUNDLE_ID),
    path.join(home, 'Library', 'Logs', RELEASE_BUNDLE_ID),
    launchAgentPlist,
    path.join(tmpDir, RELEASE_BUNDLE_ID)
  ];

  if (values['remove-app']) {
    targets.push(RELEASE_APP_PATH);
  }

  console.log('[desktop:reset-sandbox] 清理正式版 C-Zero LifeOS.app 本地测试沙盒：');
  for (const target of targets) {
    const existed = fsSync.existsSync(target);
    await fs.rm(target, { recursive: true, force: true });
    console.log(`  ${existed ? '✅ 已清理' : '· 已为空'}  ${target}`);
  }

  // 4. Report preserved directories for peace of mind
  console.log('');
  console.log('[desktop:reset-sandbox] 以下目录保持完好未动：');
  console.log(`  🔒 仓库个人空间 : ${path.join(repoRoot, 'my-space')}`);
  console.log(`  🔒 本地开发 APP : /Applications/C-Zero LifeOS Dev.app`);
  console.log(`  🔒 签名密钥目录 : ${path.join(home, '.czero')}`);
  if (!values['remove-app'] && fsSync.existsSync(RELEASE_APP_PATH)) {
    console.log(`  ℹ️  正式版应用本体仍在 ${RELEASE_APP_PATH}（如需一并卸载可加 -- --remove-app）`);
  }
}

main().catch((err) => {
  console.error('[desktop:reset-sandbox] failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
