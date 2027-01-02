#!/usr/bin/env tsx
/**
 * C-Zero LifeOS Workbench — Local Maintainer Release & Official Plugin Publisher CLI
 *
 * Usage examples:
 *   1. Generate local Ed25519 release signing keypair (~/.czero/release-signing-key.pem, 0600):
 *      npm run release:keygen -- --write-public-key
 *
 *   2. Build, sign, pack, and publish a new workbench version to admin.c-zero.site / COS:
 *      npm run release:publish -- \
 *        --version 2.1.0 \
 *        --title "v2.1.0 新增云端官方插件目录与一键热更新" \
 *        --notes-file ./RELEASE-NOTES.md \
 *        --api-url https://admin.c-zero.site/api/admin/workbench/releases \
 *        --token "$WORKBENCH_RELEASE_API_TOKEN"
 *
 *   3. Pack, sign, and publish an official cloud plugin (ID must start with "official-"):
 *      npm run release:plugin -- \
 *        --dir ./plugins-catalog/official-finance \
 *        --changelog "支持收支趋势与月度预算环形图" \
 *        --api-url https://admin.c-zero.site/api/admin/workbench/plugins \
 *        --token "$WORKBENCH_RELEASE_API_TOKEN"
 *
 *   4. Upload a locally built desktop installer (.dmg / .exe) + optional Tauri updater to COS:
 *      npm run release:desktop -- \
 *        --version 1.0.0 \
 *        --target darwin-aarch64 \
 *        --notes "首发跨平台桌面客户端" \
 *        --api-url https://admin.c-zero.site/api/admin/workbench/desktop-releases \
 *        --token "$WORKBENCH_RELEASE_API_TOKEN"
 */
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  buildSignedMemberPluginBundle,
  buildSignedOfficialPluginBundle,
  buildSignedWorkbenchReleaseBundle,
  derivePublicKeyPemFromPrivateKey,
  generateReleaseSigningKeyPair
} from '../core/updater/index.js';
import {
  buildDesktopUploadPayload,
  detectHostDesktopTargetSlug,
  discoverDesktopBundleArtifacts,
  resolveDesktopTargetSpec
} from './release-desktop-helper.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const defaultPrivateKeyPath = path.join(os.homedir(), '.czero', 'release-signing-key.pem');

async function updateCryptoPublicKeyConstant(publicKeyPem: string): Promise<void> {
  const cryptoFile = path.join(repoRoot, 'core', 'updater', 'crypto.ts');
  const content = await fs.readFile(cryptoFile, 'utf-8');
  const replaced = content.replace(
    /export const DEFAULT_OFFICIAL_RELEASE_PUBLIC_KEY_PEM = `[\s\S]*?`;/,
    `export const DEFAULT_OFFICIAL_RELEASE_PUBLIC_KEY_PEM = \`${publicKeyPem.trim()}\`;`
  );
  await fs.writeFile(cryptoFile, replaced, 'utf-8');
}

async function loadPrivateKeyPem(explicitPath?: string): Promise<string> {
  const envPem = process.env.CZERO_RELEASE_PRIVATE_KEY?.trim();
  if (envPem) {
    return envPem.replace(/\\n/g, '\n');
  }
  const keyPath = path.resolve(explicitPath || defaultPrivateKeyPath);
  if (!fsSync.existsSync(keyPath)) {
    throw new Error(
      `未找到签名私钥文件：${keyPath}\n请先运行 "npm run release:keygen -- --write-public-key" 在本机生成签名密钥对（私钥仅保存在 ~/.czero/，绝不提交到 Git）。`
    );
  }
  return (await fs.readFile(keyPath, 'utf-8')).trim();
}

async function runKeygen(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: 'string' },
      force: { type: 'boolean', default: false },
      'write-public-key': { type: 'boolean', default: false }
    }
  });

  const targetKeyPath = path.resolve(values.out || defaultPrivateKeyPath);
  if (fsSync.existsSync(targetKeyPath) && !values.force) {
    const existingPriv = await fs.readFile(targetKeyPath, 'utf-8');
    const pubPem = derivePublicKeyPemFromPrivateKey(existingPriv);
    if (values['write-public-key']) {
      await updateCryptoPublicKeyConstant(pubPem);
      console.log('✓ 已将现有私钥对应的公钥同步写入 core/updater/crypto.ts');
    }
    console.log(`已存在签名私钥（未覆盖）：${targetKeyPath}\n对应公钥：\n${pubPem}`);
    return;
  }

  const { publicKeyPem, privateKeyPem } = generateReleaseSigningKeyPair();
  await fs.mkdir(path.dirname(targetKeyPath), { recursive: true, mode: 0o700 });
  await fs.writeFile(targetKeyPath, `${privateKeyPem}\n`, { encoding: 'utf-8', mode: 0o600 });
  try {
    await fs.chmod(targetKeyPath, 0o600);
  } catch {
    // ignore on non-POSIX filesystems
  }

  if (values['write-public-key']) {
    await updateCryptoPublicKeyConstant(publicKeyPem);
    console.log('✓ 已自动将新公钥写入 core/updater/crypto.ts');
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        privateKeyPath: targetKeyPath,
        publicKeyPem
      },
      null,
      2
    )
  );
}

async function runPublishRelease(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      version: { type: 'string' },
      title: { type: 'string' },
      notes: { type: 'string' },
      'notes-file': { type: 'string' },
      'min-node': { type: 'string', default: '22.5.0' },
      'min-shell': { type: 'string' },
      'desktop-slim': { type: 'boolean', default: false },
      'schema-version': { type: 'string', default: '2.0.0' },
      'private-key': { type: 'string' },
      'out-dir': { type: 'string' },
      'api-url': { type: 'string' },
      token: { type: 'string' },
      draft: { type: 'boolean', default: false },
      'allow-prerelease': { type: 'boolean', default: false }
    }
  });

  const pkgJson = JSON.parse(
    await fs.readFile(path.join(repoRoot, 'package.json'), 'utf-8')
  ) as { version?: string };
  const pkgVersion = (pkgJson.version ?? '').trim();
  const targetVersion = (values.version ?? pkgVersion).trim();
  const apiUrl = values['api-url']?.trim() || process.env.CZERO_RELEASE_API_URL?.trim();

  if (!values['allow-prerelease']) {
    if (!/^\d+\.\d+\.\d+$/.test(targetVersion)) {
      throw new Error(
        `拒绝发布开发/预发布版本号「${targetVersion}」：正式发布前请先将 package.json 去掉 -dev 等后缀改为正式版本号（如 0.1.3），重新运行 npm run build 后再发布。`
      );
    }
    if (apiUrl && !/^\d+\.\d+\.\d+$/.test(pkgVersion)) {
      throw new Error(
        `当前 package.json 版本仍为开发版「${pkgVersion}」，已拦截远端发布：请先将 package.json 改为正式版本号「${targetVersion}」并重新构建提交，确保开源仓与线上更新包版本一致。`
      );
    }
  }

  const privateKeyPem = await loadPrivateKeyPem(values['private-key']);
  const bundle = await buildSignedWorkbenchReleaseBundle({
    repoRoot,
    privateKeyPem,
    versionOverride: values.version,
    minNodeVersion: values['min-node'],
    minShellVersion: values['min-shell'],
    schemaVersion: values['schema-version'],
    desktopSlim: values['desktop-slim']
  });

  const notesMd = values['notes-file']
    ? await fs.readFile(path.resolve(values['notes-file']), 'utf-8')
    : values.notes ?? '';
  const title = values.title?.trim() || `C-Zero LifeOS v${bundle.version}`;

  const outDir = path.resolve(
    values['out-dir'] || path.join(os.tmpdir(), 'czero-releases', bundle.version)
  );
  await fs.mkdir(outDir, { recursive: true });
  const archiveName = `czero-life-workbench-v${bundle.version}.tar.gz`;
  const archivePath = path.join(outDir, archiveName);
  const manifestPath = path.join(outDir, 'release-manifest.json');

  const releaseManifest = {
    version: bundle.version,
    title,
    notesMd,
    minNodeVersion: bundle.minNodeVersion,
    ...(bundle.minShellVersion ? { minShellVersion: bundle.minShellVersion } : {}),
    bundledRuntime: bundle.bundledRuntime,
    schemaVersion: bundle.schemaVersion,
    dependenciesHash: bundle.dependenciesHash,
    fileName: archiveName,
    fileSize: bundle.fileSize,
    sha256: bundle.sha256,
    signatureBase64: bundle.signatureBase64,
    fileCount: bundle.fileCount,
    newBuiltinPlugins: bundle.builtinPlugins.filter((p) => !p.id.startsWith('core-')),
    published: !values.draft,
    publishedAt: new Date().toISOString()
  };

  await fs.writeFile(archivePath, bundle.archiveBuffer);
  await fs.writeFile(manifestPath, `${JSON.stringify(releaseManifest, null, 2)}\n`, 'utf-8');

  const apiToken = values.token?.trim() || process.env.WORKBENCH_RELEASE_API_TOKEN?.trim();

  if (apiUrl) {
    if (!apiToken) {
      throw new Error('指定了 --api-url 但缺少 --token 或环境变量 WORKBENCH_RELEASE_API_TOKEN');
    }
    const form = new FormData();
    form.set('metadata', JSON.stringify(releaseManifest));
    form.set(
      'file',
      new Blob([new Uint8Array(bundle.archiveBuffer)], { type: 'application/gzip' }),
      archiveName
    );
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`
      },
      body: form
    });
    const bodyText = await res.text();
    if (!res.ok) {
      throw new Error(`上传版本至知识库后台失败（HTTP ${res.status}）：${bodyText}`);
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: 'published-remote',
          archivePath,
          manifestPath,
          version: bundle.version,
          fileSize: bundle.fileSize,
          sha256: bundle.sha256,
          remote: JSON.parse(bodyText)
        },
        null,
        2
      )
    );
    return;
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        mode: 'packed-local',
        archivePath,
        manifestPath,
        version: bundle.version,
        fileSize: bundle.fileSize,
        sha256: bundle.sha256
      },
      null,
      2
    )
  );
}

async function runPublishPlugin(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      dir: { type: 'string' },
      changelog: { type: 'string', default: '' },
      'min-workbench': { type: 'string' },
      'private-key': { type: 'string' },
      'out-dir': { type: 'string' },
      'api-url': { type: 'string' },
      token: { type: 'string' },
      draft: { type: 'boolean', default: false }
    }
  });

  if (!values.dir) {
    throw new Error('缺少必填参数：--dir <官方插件目录路径>');
  }

  const privateKeyPem = await loadPrivateKeyPem(values['private-key']);
  const bundle = await buildSignedOfficialPluginBundle({
    pluginDir: values.dir,
    privateKeyPem,
    minWorkbenchVersion: values['min-workbench']
  });

  const outDir = path.resolve(
    values['out-dir'] ||
      path.join(os.tmpdir(), 'czero-plugins', `${bundle.id}-${bundle.version}`)
  );
  await fs.mkdir(outDir, { recursive: true });
  const archiveName = `${bundle.id}-v${bundle.version}.tar.gz`;
  const archivePath = path.join(outDir, archiveName);
  const manifestPath = path.join(outDir, 'plugin-release.json');

  const pluginReleaseMeta = {
    id: bundle.id,
    name: bundle.name,
    version: bundle.version,
    minWorkbenchVersion: bundle.minWorkbenchVersion,
    icon: bundle.icon,
    accentToken: bundle.accentToken,
    category: bundle.category,
    pluginKind: bundle.pluginKind,
    accessTier: bundle.accessTier,
    isObfuscated: bundle.isObfuscated,
    workspaceKind: bundle.workspaceKind,
    description: bundle.description,
    changelogMd: values.changelog ?? '',
    author: bundle.author,
    fileName: archiveName,
    fileSize: bundle.fileSize,
    sha256: bundle.sha256,
    signatureBase64: bundle.signatureBase64,
    enabled: !values.draft,
    publishedAt: new Date().toISOString()
  };

  await fs.writeFile(archivePath, bundle.archiveBuffer);
  await fs.writeFile(manifestPath, `${JSON.stringify(pluginReleaseMeta, null, 2)}\n`, 'utf-8');

  const apiUrl = values['api-url']?.trim() || process.env.CZERO_PLUGIN_RELEASE_API_URL?.trim();
  const apiToken = values.token?.trim() || process.env.WORKBENCH_RELEASE_API_TOKEN?.trim();

  if (apiUrl) {
    if (!apiToken) {
      throw new Error('指定了 --api-url 但缺少 --token 或环境变量 WORKBENCH_RELEASE_API_TOKEN');
    }
    const form = new FormData();
    form.set('metadata', JSON.stringify(pluginReleaseMeta));
    form.set(
      'file',
      new Blob([new Uint8Array(bundle.archiveBuffer)], { type: 'application/gzip' }),
      archiveName
    );
    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`
      },
      body: form
    });
    const bodyText = await res.text();
    if (!res.ok) {
      throw new Error(`上传官方插件至知识库后台失败（HTTP ${res.status}）：${bodyText}`);
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: 'published-remote',
          archivePath,
          manifestPath,
          pluginId: bundle.id,
          version: bundle.version,
          sha256: bundle.sha256,
          remote: JSON.parse(bodyText)
        },
        null,
        2
      )
    );
    return;
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        mode: 'packed-local',
        archivePath,
        manifestPath,
        pluginId: bundle.id,
        version: bundle.version,
        sha256: bundle.sha256
      },
      null,
      2
    )
  );
}

async function publishSingleMemberPlugin(options: {
  pluginDir: string;
  changelog: string;
  minWorkbenchVersion?: string;
  accessTierOverride?: 'trial_or_paid' | 'paid_only';
  obfuscate: boolean;
  privateKeyPem: string;
  outDir?: string;
  apiUrl?: string;
  apiToken?: string;
  draft: boolean;
}): Promise<Record<string, unknown>> {
  const bundle = await buildSignedMemberPluginBundle({
    pluginDir: options.pluginDir,
    privateKeyPem: options.privateKeyPem,
    minWorkbenchVersion: options.minWorkbenchVersion,
    accessTierOverride: options.accessTierOverride,
    obfuscate: options.obfuscate
  });

  const outDir = path.resolve(
    options.outDir ||
      path.join(os.tmpdir(), 'czero-member-plugins', `${bundle.id}-${bundle.version}`)
  );
  await fs.mkdir(outDir, { recursive: true });
  const archiveName = `${bundle.id}-v${bundle.version}.tar.gz`;
  const archivePath = path.join(outDir, archiveName);
  const manifestPath = path.join(outDir, 'member-plugin-release.json');

  const pluginReleaseMeta = {
    id: bundle.id,
    name: bundle.name,
    version: bundle.version,
    minWorkbenchVersion: bundle.minWorkbenchVersion,
    icon: bundle.icon,
    accentToken: bundle.accentToken,
    category: 'member',
    pluginKind: 'member',
    accessTier: bundle.accessTier,
    isObfuscated: bundle.isObfuscated,
    workspaceKind: bundle.workspaceKind,
    description: bundle.description,
    changelogMd: options.changelog,
    author: bundle.author,
    fileName: archiveName,
    fileSize: bundle.fileSize,
    sha256: bundle.sha256,
    signatureBase64: bundle.signatureBase64,
    enabled: !options.draft,
    publishedAt: new Date().toISOString()
  };

  await fs.writeFile(archivePath, bundle.archiveBuffer);
  await fs.writeFile(manifestPath, `${JSON.stringify(pluginReleaseMeta, null, 2)}\n`, 'utf-8');

  if (options.apiUrl) {
    if (!options.apiToken) {
      throw new Error('指定了 --api-url 但缺少 --token 或环境变量 WORKBENCH_RELEASE_API_TOKEN');
    }
    const form = new FormData();
    form.set('metadata', JSON.stringify(pluginReleaseMeta));
    form.set(
      'file',
      new Blob([new Uint8Array(bundle.archiveBuffer)], { type: 'application/gzip' }),
      archiveName
    );
    const res = await fetch(options.apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.apiToken}`
      },
      body: form
    });
    const bodyText = await res.text();
    if (!res.ok) {
      throw new Error(`上传会员插件「${bundle.id}」至知识库后台失败（HTTP ${res.status}）：${bodyText}`);
    }
    return {
      ok: true,
      mode: 'published-remote',
      archivePath,
      manifestPath,
      pluginId: bundle.id,
      version: bundle.version,
      accessTier: bundle.accessTier,
      isObfuscated: bundle.isObfuscated,
      obfuscatedFiles: bundle.obfuscatedFiles ?? [],
      fileSize: bundle.fileSize,
      sha256: bundle.sha256,
      remote: JSON.parse(bodyText)
    };
  }

  return {
    ok: true,
    mode: 'packed-local',
    archivePath,
    manifestPath,
    pluginId: bundle.id,
    version: bundle.version,
    accessTier: bundle.accessTier,
    isObfuscated: bundle.isObfuscated,
    obfuscatedFiles: bundle.obfuscatedFiles ?? [],
    fileSize: bundle.fileSize,
    sha256: bundle.sha256
  };
}

async function runPublishMemberPlugin(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      dir: { type: 'string' },
      all: { type: 'boolean', default: false },
      root: { type: 'string' },
      tier: { type: 'string' },
      changelog: { type: 'string', default: '' },
      'min-workbench': { type: 'string' },
      'no-obfuscate': { type: 'boolean', default: false },
      'private-key': { type: 'string' },
      'out-dir': { type: 'string' },
      'api-url': { type: 'string' },
      token: { type: 'string' },
      draft: { type: 'boolean', default: false }
    }
  });

  if (values.tier && values.tier !== 'trial_or_paid' && values.tier !== 'paid_only') {
    throw new Error('--tier 仅支持 "trial_or_paid"（体验会员可用）或 "paid_only"（正式会员专享）');
  }
  const accessTierOverride = values.tier as 'trial_or_paid' | 'paid_only' | undefined;
  const privateKeyPem = await loadPrivateKeyPem(values['private-key']);
  const apiUrl = values['api-url']?.trim() || process.env.CZERO_PLUGIN_RELEASE_API_URL?.trim();
  const apiToken = values.token?.trim() || process.env.WORKBENCH_RELEASE_API_TOKEN?.trim();

  if (values.all) {
    const memberRoot = path.resolve(values.root || path.join(repoRoot, 'member-plugins'));
    if (!fsSync.existsSync(memberRoot)) {
      throw new Error(`未找到会员插件私有仓库目录：${memberRoot}`);
    }
    const entries = await fs.readdir(memberRoot, { withFileTypes: true });
    const pluginDirs = entries
      .filter((e) => e.isDirectory() && e.name.startsWith('member-'))
      .map((e) => path.join(memberRoot, e.name))
      .filter((dir) => fsSync.existsSync(path.join(dir, 'plugin.json')));

    if (pluginDirs.length === 0) {
      throw new Error(`目录 "${memberRoot}" 下没有可发布的 member-* 插件。`);
    }

    const results: Array<Record<string, unknown>> = [];
    for (const dir of pluginDirs) {
      const res = await publishSingleMemberPlugin({
        pluginDir: dir,
        changelog: values.changelog ?? '',
        minWorkbenchVersion: values['min-workbench'],
        accessTierOverride,
        obfuscate: !values['no-obfuscate'],
        privateKeyPem,
        outDir: values['out-dir']
          ? path.join(path.resolve(values['out-dir']), path.basename(dir))
          : undefined,
        apiUrl,
        apiToken,
        draft: Boolean(values.draft)
      });
      results.push(res);
    }

    console.log(JSON.stringify({ ok: true, count: results.length, results }, null, 2));
    return;
  }

  if (!values.dir) {
    throw new Error(
      '请提供 --dir <会员插件目录路径>（如 ./member-plugins/member-cloud-pulse），或使用 --all 批量打包/发布全部会员插件'
    );
  }

  const outcome = await publishSingleMemberPlugin({
    pluginDir: values.dir,
    changelog: values.changelog ?? '',
    minWorkbenchVersion: values['min-workbench'],
    accessTierOverride,
    obfuscate: !values['no-obfuscate'],
    privateKeyPem,
    outDir: values['out-dir'],
    apiUrl,
    apiToken,
    draft: Boolean(values.draft)
  });

  console.log(JSON.stringify(outcome, null, 2));
}

async function runPublishDesktop(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      version: { type: 'string' },
      target: { type: 'string' },
      installer: { type: 'string' },
      updater: { type: 'string' },
      sig: { type: 'string' },
      'bundle-dir': { type: 'string' },
      notes: { type: 'string' },
      'notes-file': { type: 'string' },
      'api-url': { type: 'string' },
      token: { type: 'string' },
      draft: { type: 'boolean', default: false },
      'allow-prerelease': { type: 'boolean', default: false }
    }
  });

  const tauriConfPath = path.join(repoRoot, 'desktop', 'src-tauri', 'tauri.conf.json');
  const tauriConf = fsSync.existsSync(tauriConfPath)
    ? (JSON.parse(await fs.readFile(tauriConfPath, 'utf-8')) as { version?: string })
    : {};
  const shellVersion = (values.version ?? tauriConf.version ?? '').trim();
  if (!shellVersion) {
    throw new Error('缺少桌面端版本号：请传入 --version <x.y.z> 或确认 desktop/src-tauri/tauri.conf.json 已配置 version。');
  }

  const targetSlug = values.target?.trim() || detectHostDesktopTargetSlug();
  const spec = resolveDesktopTargetSpec(targetSlug);
  if (!spec) {
    throw new Error(
      `不支持的桌面端目标平台「${targetSlug}」（仅支持 darwin-aarch64 / darwin-x86_64 / windows-x86_64）。`
    );
  }

  const defaultBundleCandidates = [
    ...(values['bundle-dir'] ? [path.resolve(values['bundle-dir'])] : []),
    path.join(repoRoot, 'desktop', 'src-tauri', 'target', spec.rustTarget, 'release', 'bundle'),
    path.join(repoRoot, 'desktop', 'src-tauri', 'target', 'release', 'bundle')
  ];

  let discovered = {
    installerPath: null as string | null,
    updaterPath: null as string | null,
    sigPath: null as string | null,
    scannedFiles: [] as string[]
  };
  for (const dir of defaultBundleCandidates) {
    if (fsSync.existsSync(dir)) {
      discovered = discoverDesktopBundleArtifacts(dir);
      if (discovered.installerPath) break;
    }
  }

  const installerPath = values.installer?.trim() || discovered.installerPath;
  if (!installerPath) {
    throw new Error(
      `未在以下目录找到桌面安装包（.dmg / -setup.exe）：\n  - ${defaultBundleCandidates.join('\n  - ')}\n请先执行 "npm run desktop:prepare && npm --prefix desktop run build" 或显式传入 --installer <文件路径>。`
    );
  }

  const updaterPath = values.updater?.trim() || discovered.updaterPath;
  const sigPath = values.sig?.trim() || discovered.sigPath;
  const notesMd = values['notes-file']
    ? await fs.readFile(path.resolve(values['notes-file']), 'utf-8')
    : values.notes ?? '';

  const payload = await buildDesktopUploadPayload({
    shellVersion,
    targetSlug: spec.targetSlug,
    installerPath,
    updaterPath,
    sigPath,
    notesMd,
    draft: Boolean(values.draft),
    allowPrerelease: Boolean(values['allow-prerelease'])
  });

  const apiUrl = values['api-url']?.trim() || process.env.CZERO_DESKTOP_RELEASE_API_URL?.trim();
  const apiToken = values.token?.trim() || process.env.WORKBENCH_RELEASE_API_TOKEN?.trim();

  if (apiUrl) {
    if (!apiToken) {
      throw new Error('指定了 --api-url 但缺少 --token 或环境变量 WORKBENCH_RELEASE_API_TOKEN');
    }

    const form = new FormData();
    form.set('metadata', JSON.stringify(payload.metadata));
    form.set(
      'installer',
      new Blob([new Uint8Array(payload.installerBuffer)]),
      payload.metadata.installerFileName
    );
    if (payload.updaterBuffer && payload.metadata.updaterFileName) {
      form.set(
        'updater',
        new Blob([new Uint8Array(payload.updaterBuffer)]),
        payload.metadata.updaterFileName
      );
    }

    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`
      },
      body: form
    });
    const bodyText = await res.text();
    if (!res.ok) {
      throw new Error(`上传桌面端安装包至知识库后台失败（HTTP ${res.status}）：${bodyText}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: 'published-remote',
          shellVersion: payload.metadata.shellVersion,
          targetSlug: payload.metadata.targetSlug,
          installerPath: payload.installerPath,
          installerFileName: payload.metadata.installerFileName,
          installerSize: payload.metadata.installerSize,
          installerSha256: payload.metadata.installerSha256,
          updaterPath: payload.updaterPath,
          hasSignedUpdater: payload.hasSignedUpdater,
          remote: JSON.parse(bodyText)
        },
        null,
        2
      )
    );
    return;
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        mode: 'inspected-local',
        installerPath: payload.installerPath,
        updaterPath: payload.updaterPath,
        hasSignedUpdater: payload.hasSignedUpdater,
        metadata: payload.metadata
      },
      null,
      2
    )
  );
}

async function main(): Promise<void> {
  const [subcmd, ...rest] = process.argv.slice(2);
  if (subcmd === 'keygen') {
    await runKeygen(rest);
  } else if (subcmd === 'release') {
    await runPublishRelease(rest);
  } else if (subcmd === 'desktop') {
    await runPublishDesktop(rest);
  } else if (subcmd === 'plugin') {
    await runPublishPlugin(rest);
  } else if (subcmd === 'member-plugin') {
    await runPublishMemberPlugin(rest);
  } else {
    throw new Error(
      '用法: tsx scripts/release-publish.ts <keygen | release | desktop | plugin | member-plugin> [options]'
    );
  }
}

main().catch((err) => {
  console.error('[czero-release] 失败:', err instanceof Error ? err.message : err);
  process.exit(1);
});
