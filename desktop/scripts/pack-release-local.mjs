#!/usr/bin/env node
/**
 * Builds the complete local Release installer (`.app` + `.dmg` on macOS) from
 * the latest repository code so you can test the exact packaged user experience
 * without ever hitting stale `.dmg` artifacts.
 *
 * Usage:
 *   npm run desktop:pack
 *   npm run desktop:pack -- --no-open
 *   npm run desktop:pack -- --reset-sandbox
 */
import crypto from 'node:crypto';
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

function formatBytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function main() {
  const { values } = parseArgs({
    options: {
      'no-open': { type: 'boolean', default: false },
      'reset-sandbox': { type: 'boolean', default: false }
    }
  });

  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

  if (values['reset-sandbox']) {
    console.log('[desktop:pack] resetting Release app sandbox before packing...');
    runOrThrow(
      process.execPath,
      [path.join(desktopRoot, 'scripts', 'reset-release-sandbox.mjs')],
      { cwd: repoRoot }
    );
  }

  // 1. Rebuild server, web, plugin-sdk, slim desktop kernel, and verify bundled Node 22 sidecar
  console.log('[desktop:pack] step 1/2: running desktop:prepare (build + slim kernel + sidecar)...');
  runOrThrow(npmBin, ['run', 'desktop:prepare'], { cwd: repoRoot });

  // 2. Build Release `.app` + `.dmg` (skipping updater .sig when local signing key env isn't set)
  console.log('[desktop:pack] step 2/2: building Release desktop installer (.app + .dmg)...');
  const tauriArgs = ['--prefix', 'desktop', 'run', 'tauri', '--', 'build'];
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY) {
    tauriArgs.push('--config', JSON.stringify({ bundle: { createUpdaterArtifacts: false } }));
  }
  if (process.platform === 'darwin') {
    tauriArgs.push('--bundles', 'app,dmg');
  }
  runOrThrow(npmBin, tauriArgs, { cwd: repoRoot });

  // 3. Locate & summarize latest installer artifact
  const dmgDir = path.join(tauriDir, 'target', 'release', 'bundle', 'dmg');
  const macAppPath = path.join(
    tauriDir,
    'target',
    'release',
    'bundle',
    'macos',
    'C-Zero LifeOS.app'
  );
  const seedMetaPath = path.join(tauriDir, 'resources', 'seed-meta.json');
  const seedMeta = fsSync.existsSync(seedMetaPath)
    ? JSON.parse(await fs.readFile(seedMetaPath, 'utf-8'))
    : null;

  let latestDmg = null;
  if (fsSync.existsSync(dmgDir)) {
    const entries = await fs.readdir(dmgDir);
    const dmgStats = await Promise.all(
      entries
        .filter((name) => name.endsWith('.dmg'))
        .map(async (name) => {
          const full = path.join(dmgDir, name);
          const stat = await fs.stat(full);
          return { full, stat };
        })
    );
    dmgStats.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
    latestDmg = dmgStats[0] ?? null;
  }

  console.log('');
  console.log('[desktop:pack] ✅ 正式版桌面端打包完成！');
  if (seedMeta) {
    console.log(
      `[desktop:pack]    内置内核 : v${seedMeta.version} (sha256: ${String(seedMeta.sha256 || '').slice(0, 12)}…)`
    );
  }
  if (fsSync.existsSync(macAppPath)) {
    console.log(`[desktop:pack]    应用包   : ${macAppPath}`);
  }
  if (latestDmg) {
    const dmgBuf = await fs.readFile(latestDmg.full);
    const sha = crypto.createHash('sha256').update(dmgBuf).digest('hex');
    console.log(`[desktop:pack]    DMG 镜像 : ${latestDmg.full}`);
    console.log(
      `[desktop:pack]    大小/时间: ${formatBytes(latestDmg.stat.size)} · ${latestDmg.stat.mtime.toLocaleString()}`
    );
    console.log(`[desktop:pack]    SHA-256  : ${sha}`);

    if (process.platform === 'darwin' && !values['no-open']) {
      try {
        execFileSync('open', ['-R', latestDmg.full], { stdio: 'ignore' });
        console.log('[desktop:pack]    📂 已在访达中定位最新 .dmg 安装包。');
      } catch {
        // Non-fatal in headless environments
      }
    }
  }
}

main().catch((err) => {
  console.error('[desktop:pack] failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
