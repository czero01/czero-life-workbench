#!/usr/bin/env node
/**
 * Builds the slim, zero-`node_modules` desktop kernel bundle (`dist/desktop-kernel/`)
 * and optional packaged artifacts (`dist/desktop-artifacts/`):
 *
 * 1. Bundles `core/server/index.ts`, `core/mcp-server/index.ts`, and
 *    `core/plugins/upgrade-probe.ts` via esbuild into self-contained ESM files
 *    (pure-JS deps `zod`, `chokidar`, `qrcode`, `@modelcontextprotocol/sdk` are
 *    inlined; `node:*` built-ins and optional `@huggingface/transformers` / `esbuild`
 *    stay external).
 * 2. Copies slim `dist/web/` (with 37 MB voice ASR decoupled), `dist/plugin-sdk/`,
 *    built-in `plugins/`, `themes/`, `connectors/`, `my-space.example/`, and a
 *    minimal runtime `package.json` stamped with `"czeroBundledRuntime": true`.
 * 3. Packs:
 *    - `dist/desktop-artifacts/seed-kernel.tar.gz` (embedded into Tauri installer
 *      & used as the slim hot-update bundle format)
 *    - `dist/desktop-artifacts/addon-voice-asr-zh.tar.gz` (on-demand voice ASR addon)
 */
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const kernelOutRoot = path.join(repoRoot, 'dist', 'desktop-kernel');
const artifactsOutRoot = path.join(repoRoot, 'dist', 'desktop-artifacts');

const ESM_CJS_SHIM_BANNER = [
  'import { createRequire as __czeroCreateRequire } from "node:module";',
  'import { fileURLToPath as __czeroFileURLToPath } from "node:url";',
  'import __czeroPath from "node:path";',
  'const require = __czeroCreateRequire(import.meta.url);',
  'const __filename = __czeroFileURLToPath(import.meta.url);',
  'const __dirname = __czeroPath.dirname(__filename);'
].join('\n');

const EXTERNAL_RUNTIME_DEPS = [
  'node:*',
  '@huggingface/transformers',
  'onnxruntime-node',
  'sharp',
  'esbuild',
  'fsevents'
];

const ENTRYPOINTS = [
  {
    id: 'server',
    src: 'core/server/index.ts',
    out: 'dist/server/core/server/index.js'
  },
  {
    id: 'mcp',
    src: 'core/mcp-server/index.ts',
    out: 'dist/server/core/mcp-server/index.js'
  },
  {
    id: 'upgrade-probe',
    src: 'core/plugins/upgrade-probe.ts',
    out: 'dist/server/core/plugins/upgrade-probe.js'
  }
];

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function copyDirFiltered(srcDir, dstDir, skipNames = new Set()) {
  if (!fsSync.existsSync(srcDir)) return;
  await fs.mkdir(dstDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (skipNames.has(entry.name) || entry.name === '.DS_Store' || entry.name.startsWith('.tmp-')) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirFiltered(srcPath, dstPath, skipNames);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, dstPath);
    }
  }
}

async function collectFilesForTar(rootDir, relPrefix = '', out = []) {
  const abs = relPrefix ? path.join(rootDir, relPrefix) : rootDir;
  if (!fsSync.existsSync(abs)) return out;
  const entries = await fs.readdir(abs, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name === '.DS_Store') continue;
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const full = path.join(rootDir, rel);
    if (entry.isDirectory()) {
      await collectFilesForTar(rootDir, rel, out);
    } else if (entry.isFile()) {
      out.push({ relPath: rel, absPath: full });
    }
  }
  return out;
}

async function dirTotalBytes(rootDir) {
  let total = 0;
  const files = await collectFilesForTar(rootDir);
  for (const file of files) {
    const stat = await fs.stat(file.absPath);
    total += stat.size;
  }
  return { total, count: files.length };
}

async function buildBundledServerEntries() {
  for (const entry of ENTRYPOINTS) {
    const absIn = path.join(repoRoot, entry.src);
    const absOut = path.join(kernelOutRoot, entry.out);
    await fs.mkdir(path.dirname(absOut), { recursive: true });
    await esbuild.build({
      entryPoints: [absIn],
      outfile: absOut,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      minify: true,
      sourcemap: false,
      treeShaking: true,
      define: {
        'process.env.CZERO_ESBUILD_ENTRY': JSON.stringify(entry.id)
      },
      external: EXTERNAL_RUNTIME_DEPS,
      banner: { js: ESM_CJS_SHIM_BANNER },
      logLevel: 'warning'
    });
  }
}

async function buildSlimKernelStage() {
  const distWebIndex = path.join(repoRoot, 'dist', 'web', 'index.html');
  const distPluginSdk = path.join(repoRoot, 'dist', 'plugin-sdk');
  if (!fsSync.existsSync(distWebIndex)) {
    throw new Error('Missing dist/web/index.html. Run "npm run build:web" first.');
  }
  if (!fsSync.existsSync(distPluginSdk)) {
    throw new Error('Missing dist/plugin-sdk/. Run "npm run build:plugin-sdk" first.');
  }

  await fs.rm(kernelOutRoot, { recursive: true, force: true });
  await fs.mkdir(kernelOutRoot, { recursive: true });

  await buildBundledServerEntries();

  // Copy slim static web & plugin SDK assets
  await copyDirFiltered(path.join(repoRoot, 'dist', 'web'), path.join(kernelOutRoot, 'dist', 'web'));
  await copyDirFiltered(distPluginSdk, path.join(kernelOutRoot, 'dist', 'plugin-sdk'));

  // Copy built-in official plugins, themes, connectors, and example space (strictly excluding `installed/` & user data)
  const skipInstalled = new Set(['installed', '.git', '.secrets', '.vault', '.backups', '.runtime']);
  await copyDirFiltered(path.join(repoRoot, 'plugins'), path.join(kernelOutRoot, 'plugins'), skipInstalled);
  await copyDirFiltered(path.join(repoRoot, 'themes'), path.join(kernelOutRoot, 'themes'), skipInstalled);
  await copyDirFiltered(path.join(repoRoot, 'connectors'), path.join(kernelOutRoot, 'connectors'), skipInstalled);
  await copyDirFiltered(
    path.join(repoRoot, 'my-space.example'),
    path.join(kernelOutRoot, 'my-space.example'),
    skipInstalled
  );

  // Write minimal desktop runtime package.json (marks bundled runtime so updater skips npm install)
  const rawPkg = JSON.parse(await fs.readFile(path.join(repoRoot, 'package.json'), 'utf-8'));
  const desktopPkg = {
    name: rawPkg.name,
    version: rawPkg.version,
    description: rawPkg.description,
    type: 'module',
    private: true,
    czeroBundledRuntime: true,
    engines: rawPkg.engines ?? { node: '>=22.5.0' },
    dependencies: {}
  };
  await fs.writeFile(
    path.join(kernelOutRoot, 'package.json'),
    `${JSON.stringify(desktopPkg, null, 2)}\n`,
    'utf-8'
  );
}

async function packDesktopArtifacts() {
  // Reuse the repository's pure-Node POSIX tar.gz packer (requires `npm run build:server` first)
  const tarModulePath = path.join(repoRoot, 'dist', 'server', 'core', 'updater', 'tar.js');
  if (!fsSync.existsSync(tarModulePath)) {
    throw new Error('Missing dist/server/core/updater/tar.js. Run "npm run build:server" first.');
  }
  const { packTarGzEntries } = await import(tarModulePath);

  await fs.mkdir(artifactsOutRoot, { recursive: true });

  // 1. Seed / slim hot-update kernel archive
  const kernelFiles = await collectFilesForTar(kernelOutRoot);
  const kernelTarGz = await packTarGzEntries(kernelFiles);
  const kernelArchivePath = path.join(artifactsOutRoot, 'seed-kernel.tar.gz');
  await fs.writeFile(kernelArchivePath, kernelTarGz);
  const kernelSha256 = crypto.createHash('sha256').update(kernelTarGz).digest('hex');

  const rawPkg = JSON.parse(await fs.readFile(path.join(repoRoot, 'package.json'), 'utf-8'));
  const kernelUnpacked = await dirTotalBytes(kernelOutRoot);

  // 2. On-demand Voice ASR addon archive (if source packages are present locally)
  const wasmSrc = path.join(repoRoot, 'node_modules', '@sherpaw', 'asr', 'dist', 'prebuilt', 'asr.wasm');
  const modelSrc = path.join(repoRoot, 'node_modules', 'ptmaker-asr-zh-ctc', 'model.int8.onnx');
  const tokensSrc = path.join(repoRoot, 'node_modules', 'ptmaker-asr-zh-ctc', 'tokens.txt');
  let voiceAddonMeta = null;
  if (fsSync.existsSync(wasmSrc) && fsSync.existsSync(modelSrc) && fsSync.existsSync(tokensSrc)) {
    const voiceTarGz = await packTarGzEntries([
      { relPath: 'asr.wasm', absPath: wasmSrc },
      { relPath: 'model.int8.onnx', absPath: modelSrc },
      { relPath: 'tokens.txt', absPath: tokensSrc }
    ]);
    const voiceArchivePath = path.join(artifactsOutRoot, 'addon-voice-asr-zh.tar.gz');
    await fs.writeFile(voiceArchivePath, voiceTarGz);
    voiceAddonMeta = {
      id: 'voice-asr',
      version: '1.0.0',
      archivePath: voiceArchivePath,
      fileSize: voiceTarGz.length,
      sha256: crypto.createHash('sha256').update(voiceTarGz).digest('hex')
    };
  }

  const manifest = {
    version: rawPkg.version,
    builtAt: new Date().toISOString(),
    bundledRuntime: true,
    kernel: {
      stageDir: kernelOutRoot,
      archivePath: kernelArchivePath,
      fileCount: kernelUnpacked.count,
      unpackedBytes: kernelUnpacked.total,
      compressedBytes: kernelTarGz.length,
      sha256: kernelSha256
    },
    addons: voiceAddonMeta ? { 'voice-asr': voiceAddonMeta } : {}
  };
  await fs.writeFile(
    path.join(artifactsOutRoot, 'desktop-bundle-manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf-8'
  );

  console.log(
    `[build-desktop-bundle] kernel v${rawPkg.version}: ${kernelUnpacked.count} files, unpacked ${formatBytes(kernelUnpacked.total)}, compressed ${formatBytes(kernelTarGz.length)}`
  );
  if (voiceAddonMeta) {
    console.log(
      `[build-desktop-bundle] addon voice-asr: compressed ${formatBytes(voiceAddonMeta.fileSize)} (decoupled from installer & hot-updates)`
    );
  }
}

async function main() {
  await buildSlimKernelStage();
  await packDesktopArtifacts();
}

main().catch((err) => {
  console.error('[build-desktop-bundle] failed:', err);
  process.exit(1);
});
