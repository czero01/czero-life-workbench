import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface DesktopTargetSpec {
  targetSlug: 'darwin-aarch64' | 'darwin-x86_64' | 'windows-x86_64';
  rustTarget: string;
  label: string;
  installerExts: readonly string[];
}

export const DESKTOP_TARGET_SPECS: readonly DesktopTargetSpec[] = [
  {
    targetSlug: 'darwin-aarch64',
    rustTarget: 'aarch64-apple-darwin',
    label: 'macOS (Apple Silicon)',
    installerExts: ['.dmg']
  },
  {
    targetSlug: 'darwin-x86_64',
    rustTarget: 'x86_64-apple-darwin',
    label: 'macOS (Intel)',
    installerExts: ['.dmg']
  },
  {
    targetSlug: 'windows-x86_64',
    rustTarget: 'x86_64-pc-windows-msvc',
    label: 'Windows (64 位)',
    installerExts: ['-setup.exe', '.exe', '.msi']
  }
];

export type DesktopTargetSlug = DesktopTargetSpec['targetSlug'];

export function resolveDesktopTargetSpec(raw: string): DesktopTargetSpec | null {
  const clean = raw.trim().toLowerCase();
  return (
    DESKTOP_TARGET_SPECS.find(
      (item) => item.targetSlug === clean || item.rustTarget.toLowerCase() === clean
    ) ?? null
  );
}

export function detectHostDesktopTargetSlug(): DesktopTargetSlug {
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'darwin-aarch64';
  if (process.platform === 'darwin' && process.arch === 'x64') return 'darwin-x86_64';
  if (process.platform === 'win32' && process.arch === 'x64') return 'windows-x86_64';
  throw new Error(
    `当前宿主机（${process.platform}/${process.arch}）不在桌面端目标列表中，请使用 --target 显式指定（darwin-aarch64 / darwin-x86_64 / windows-x86_64）。`
  );
}

function walkFilesSync(dir: string, out: string[] = []): string[] {
  if (!fsSync.existsSync(dir)) return out;
  for (const entry of fsSync.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFilesSync(abs, out);
    } else if (entry.isFile()) {
      out.push(abs);
    }
  }
  return out;
}

export interface DiscoveredDesktopArtifacts {
  installerPath: string | null;
  updaterPath: string | null;
  sigPath: string | null;
  scannedFiles: string[];
}

export function discoverDesktopBundleArtifacts(
  bundleDir: string
): DiscoveredDesktopArtifacts {
  const files = walkFilesSync(bundleDir).sort();
  const installerPath =
    files.find((f) => f.endsWith('.dmg')) ??
    files.find((f) => f.endsWith('-setup.exe') && !f.endsWith('.sig')) ??
    files.find((f) => f.endsWith('.msi') && !f.endsWith('.sig')) ??
    null;

  const dedicatedUpdater =
    files.find((f) => f.endsWith('.app.tar.gz') && !f.endsWith('.sig')) ??
    files.find((f) => f.endsWith('.nsis.zip') && !f.endsWith('.sig')) ??
    null;

  const winSetupSig = files.find((f) => f.endsWith('-setup.exe.sig')) ?? null;
  const updaterPath = dedicatedUpdater ?? (winSetupSig ? installerPath : null);
  const sigPath =
    (updaterPath ? files.find((f) => f === `${updaterPath}.sig`) : null) ??
    files.find((f) => f.endsWith('.sig')) ??
    null;

  return {
    installerPath,
    updaterPath,
    sigPath,
    scannedFiles: files
  };
}

export interface DesktopReleaseUploadMetadata {
  shellVersion: string;
  targetSlug: DesktopTargetSlug;
  rustTarget: string;
  notesMd: string;
  installerFileName: string;
  installerSize: number;
  installerSha256: string;
  updaterFileName?: string;
  updaterSize?: number;
  updaterSha256?: string;
  tauriSignature?: string;
  published: boolean;
  publishedAt: string;
}

export interface PreparedDesktopUploadPayload {
  metadata: DesktopReleaseUploadMetadata;
  installerPath: string;
  installerBuffer: Buffer;
  updaterPath: string | null;
  updaterBuffer: Buffer | null;
  hasSignedUpdater: boolean;
}

export async function buildDesktopUploadPayload(options: {
  shellVersion: string;
  targetSlug: string;
  installerPath: string;
  updaterPath?: string | null;
  sigPath?: string | null;
  tauriSignature?: string;
  notesMd?: string;
  draft?: boolean;
  allowPrerelease?: boolean;
}): Promise<PreparedDesktopUploadPayload> {
  const version = options.shellVersion.trim().replace(/^v/i, '');
  if (!options.allowPrerelease && !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(
      `拒绝上传非正式桌面壳版本号「${options.shellVersion}」：请使用标准 SemVer（如 1.0.0），不可带 -dev 后缀。`
    );
  }

  const spec = resolveDesktopTargetSpec(options.targetSlug);
  if (!spec) {
    throw new Error(
      `不支持的桌面端平台标识「${options.targetSlug}」（仅支持 darwin-aarch64 / darwin-x86_64 / windows-x86_64）。`
    );
  }

  const absInstaller = path.resolve(options.installerPath);
  if (!fsSync.existsSync(absInstaller)) {
    throw new Error(`未找到桌面安装包文件：${absInstaller}`);
  }

  const installerBuffer = await fs.readFile(absInstaller);
  if (installerBuffer.length === 0) {
    throw new Error(`桌面安装包为空文件：${absInstaller}`);
  }
  const installerSha256 = crypto.createHash('sha256').update(installerBuffer).digest('hex');

  let absUpdater: string | null = null;
  let updaterBuffer: Buffer | null = null;
  let updaterSha256 = '';
  if (options.updaterPath) {
    absUpdater = path.resolve(options.updaterPath);
    if (!fsSync.existsSync(absUpdater)) {
      throw new Error(`未找到 Tauri 整包更新文件：${absUpdater}`);
    }
    updaterBuffer = await fs.readFile(absUpdater);
    updaterSha256 = crypto.createHash('sha256').update(updaterBuffer).digest('hex');
  }

  let signature = (options.tauriSignature ?? '').trim();
  if (!signature && options.sigPath) {
    const absSig = path.resolve(options.sigPath);
    if (fsSync.existsSync(absSig)) {
      signature = (await fs.readFile(absSig, 'utf-8')).trim();
    }
  }

  const hasSignedUpdater = Boolean(updaterBuffer && signature);

  const metadata: DesktopReleaseUploadMetadata = {
    shellVersion: version,
    targetSlug: spec.targetSlug,
    rustTarget: spec.rustTarget,
    notesMd: options.notesMd ?? '',
    installerFileName: path.basename(absInstaller),
    installerSize: installerBuffer.length,
    installerSha256,
    ...(updaterBuffer && absUpdater
      ? {
          updaterFileName: path.basename(absUpdater),
          updaterSize: updaterBuffer.length,
          updaterSha256
        }
      : {}),
    ...(signature ? { tauriSignature: signature } : {}),
    published: !options.draft,
    publishedAt: new Date().toISOString()
  };

  return {
    metadata,
    installerPath: absInstaller,
    installerBuffer,
    updaterPath: absUpdater,
    updaterBuffer,
    hasSignedUpdater
  };
}
