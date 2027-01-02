#!/usr/bin/env node
/**
 * Prepares the two native bundle inputs required before running `tauri build`:
 *
 * 1. Downloads the official Node.js 22 LTS archive for the target Rust triple,
 *    verifies its SHA-256 against Node.js's official `SHASUMS256.txt`, and
 *    extracts ONLY the single `node` / `node.exe` binary (stripping npm, npx,
 *    corepack, headers, and docs) to:
 *      `desktop/src-tauri/binaries/czero-node-<target-triple>(.exe)`
 *
 * 2. Copies the slim esbuild kernel seed (`dist/desktop-artifacts/seed-kernel.tar.gz`)
 *    and writes `seed-meta.json` into `desktop/src-tauri/resources/`.
 *
 * Usage:
 *   node desktop/scripts/prepare-sidecar.mjs [--target aarch64-apple-darwin] [--node-version 22.24.0]
 */
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(desktopRoot, '..');
const tauriDir = path.join(desktopRoot, 'src-tauri');

// Node.js v22.15.0+ enables SQLITE_ENABLE_FTS5 in built-in `node:sqlite` (required by local KB).
const DEFAULT_NODE_VERSION = process.env.CZERO_EMBEDDED_NODE_VERSION || '22.24.0';

const TARGET_SPECS = {
  'aarch64-apple-darwin': {
    nodeDistSlug: 'darwin-arm64',
    ext: 'tar.gz',
    binInsideArchive: 'bin/node',
    outSuffix: ''
  },
  'x86_64-apple-darwin': {
    nodeDistSlug: 'darwin-x64',
    ext: 'tar.gz',
    binInsideArchive: 'bin/node',
    outSuffix: ''
  },
  'x86_64-pc-windows-msvc': {
    nodeDistSlug: 'win-x64',
    ext: 'zip',
    binInsideArchive: 'node.exe',
    outSuffix: '.exe'
  }
};

function detectHostTargetTriple() {
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'aarch64-apple-darwin';
  if (process.platform === 'darwin' && process.arch === 'x64') return 'x86_64-apple-darwin';
  if (process.platform === 'win32' && process.arch === 'x64') return 'x86_64-pc-windows-msvc';
  throw new Error(`Unsupported host platform/arch: ${process.platform}/${process.arch}`);
}

async function fetchBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

function verifyHostNodeBinary(binPath, expectedVersion, targetTriple) {
  const hostTriple = (() => {
    try {
      return detectHostTargetTriple();
    } catch {
      return null;
    }
  })();
  if (hostTriple !== targetTriple) {
    return { ok: true, skipped: true };
  }
  try {
    const versionOut = execFileSync(binPath, ['-v'], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
    if (versionOut !== `v${expectedVersion}`) {
      return {
        ok: false,
        reason: `version mismatch (found ${versionOut}, expected v${expectedVersion})`
      };
    }
    execFileSync(
      binPath,
      [
        '-e',
        "const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(':memory:'); db.exec('CREATE VIRTUAL TABLE t USING fts5(x)'); db.close();"
      ],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
    return { ok: true, skipped: false };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err)
    };
  }
}

async function downloadAndVerifyNodeBinary(targetTriple, nodeVersion) {
  const spec = TARGET_SPECS[targetTriple];
  if (!spec) {
    throw new Error(
      `Unsupported target triple "${targetTriple}". Supported: ${Object.keys(TARGET_SPECS).join(', ')}`
    );
  }

  const binariesDir = path.join(tauriDir, 'binaries');
  await fs.mkdir(binariesDir, { recursive: true });
  const destBin = path.join(binariesDir, `czero-node-${targetTriple}${spec.outSuffix}`);

  if (fsSync.existsSync(destBin) && process.env.CZERO_FORCE_REDOWNLOAD_NODE !== '1') {
    const check = verifyHostNodeBinary(destBin, nodeVersion, targetTriple);
    if (check.ok) {
      console.log(
        `[prepare-sidecar] reusing verified sidecar binary (v${nodeVersion}, FTS5 OK): ${destBin}`
      );
      return destBin;
    }
    console.warn(
      `[prepare-sidecar] cached sidecar binary failed verification (${check.reason}); re-downloading v${nodeVersion}...`
    );
  }

  const baseUrl = (process.env.CZERO_NODE_MIRROR_URL || 'https://nodejs.org/dist').replace(/\/+$/, '');
  const archiveName = `node-v${nodeVersion}-${spec.nodeDistSlug}.${spec.ext}`;
  const shasumsUrl = `${baseUrl}/v${nodeVersion}/SHASUMS256.txt`;
  const archiveUrl = `${baseUrl}/v${nodeVersion}/${archiveName}`;

  console.log(`[prepare-sidecar] fetching ${shasumsUrl}`);
  const shasumsText = (await fetchBuffer(shasumsUrl)).toString('utf-8');
  const expectedLine = shasumsText
    .split(/\r?\n/)
    .find((line) => line.trim().endsWith(` ${archiveName}`));
  if (!expectedLine) {
    throw new Error(`Could not find SHA-256 entry for ${archiveName} in SHASUMS256.txt`);
  }
  const expectedSha256 = expectedLine.trim().split(/\s+/)[0].toLowerCase();

  console.log(`[prepare-sidecar] downloading ${archiveUrl}`);
  const archiveBuf = await fetchBuffer(archiveUrl);
  const actualSha256 = crypto.createHash('sha256').update(archiveBuf).digest('hex').toLowerCase();
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `Node.js SHA-256 mismatch for ${archiveName}: expected ${expectedSha256}, got ${actualSha256}`
    );
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'czero-node-sidecar-'));
  try {
    const archivePath = path.join(tmpDir, archiveName);
    await fs.writeFile(archivePath, archiveBuf);
    const extractedFolder = `node-v${nodeVersion}-${spec.nodeDistSlug}`;

    if (spec.ext === 'tar.gz') {
      execFileSync('tar', ['-xzf', archivePath, '-C', tmpDir, `${extractedFolder}/${spec.binInsideArchive}`]);
    } else {
      if (process.platform === 'win32') {
        execFileSync('powershell', [
          '-NoProfile',
          '-Command',
          `Expand-Archive -Path '${archivePath}' -DestinationPath '${tmpDir}' -Force`
        ]);
      } else {
        execFileSync('unzip', ['-q', archivePath, `${extractedFolder}/${spec.binInsideArchive}`, '-d', tmpDir]);
      }
    }

    const extractedBin = path.join(tmpDir, extractedFolder, spec.binInsideArchive);
    if (!fsSync.existsSync(extractedBin)) {
      throw new Error(`Extracted Node binary not found at ${extractedBin}`);
    }
    await fs.copyFile(extractedBin, destBin);
    if (!spec.outSuffix) {
      await fs.chmod(destBin, 0o755);
    }
    const postCheck = verifyHostNodeBinary(destBin, nodeVersion, targetTriple);
    if (!postCheck.ok) {
      await fs.rm(destBin, { force: true }).catch(() => undefined);
      throw new Error(
        `Downloaded Node v${nodeVersion} failed sidecar FTS5 verification: ${postCheck.reason}`
      );
    }
    const stat = await fs.stat(destBin);
    console.log(
      `[prepare-sidecar] staged verified Node v${nodeVersion} (${(stat.size / (1024 * 1024)).toFixed(1)} MB${postCheck.skipped ? '' : ', FTS5 OK'}) -> ${destBin}`
    );
    return destBin;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function stageSeedKernelResource() {
  const manifestPath = path.join(repoRoot, 'dist', 'desktop-artifacts', 'desktop-bundle-manifest.json');
  const seedSrc = path.join(repoRoot, 'dist', 'desktop-artifacts', 'seed-kernel.tar.gz');
  if (!fsSync.existsSync(seedSrc) || !fsSync.existsSync(manifestPath)) {
    throw new Error(
      'Missing dist/desktop-artifacts/seed-kernel.tar.gz. Run "npm run build && npm run build:desktop-kernel" first.'
    );
  }

  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf-8'));
  const resourcesDir = path.join(tauriDir, 'resources');
  await fs.mkdir(resourcesDir, { recursive: true });
  await fs.copyFile(seedSrc, path.join(resourcesDir, 'seed-kernel.tar.gz'));
  await fs.writeFile(
    path.join(resourcesDir, 'seed-meta.json'),
    `${JSON.stringify(
      {
        version: manifest.version,
        sha256: manifest.kernel?.sha256 ?? null,
        builtAt: manifest.builtAt
      },
      null,
      2
    )}\n`,
    'utf-8'
  );
  console.log(
    `[prepare-sidecar] staged seed-kernel v${manifest.version} (${(
      (manifest.kernel?.compressedBytes ?? 0) /
      (1024 * 1024)
    ).toFixed(2)} MB)`
  );
}

async function main() {
  const { values } = parseArgs({
    options: {
      target: { type: 'string' },
      'node-version': { type: 'string', default: DEFAULT_NODE_VERSION },
      'skip-node': { type: 'boolean', default: false },
      'only-node': { type: 'boolean', default: false }
    }
  });

  const targetTriple = values.target?.trim() || detectHostTargetTriple();
  if (!values['skip-node']) {
    await downloadAndVerifyNodeBinary(targetTriple, values['node-version']);
  }
  if (!values['only-node']) {
    await stageSeedKernelResource();
  }
}

main().catch((err) => {
  console.error('[prepare-sidecar] failed:', err);
  process.exit(1);
});
