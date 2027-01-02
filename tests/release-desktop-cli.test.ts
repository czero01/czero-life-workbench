import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildDesktopUploadPayload,
  discoverDesktopBundleArtifacts,
  resolveDesktopTargetSpec
} from '../scripts/release-desktop-helper.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'czero-desktop-cli-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('release:desktop helper', () => {
  it('resolves target slugs and Rust triples accurately', () => {
    expect(resolveDesktopTargetSpec('darwin-aarch64')?.rustTarget).toBe('aarch64-apple-darwin');
    expect(resolveDesktopTargetSpec('x86_64-apple-darwin')?.targetSlug).toBe('darwin-x86_64');
    expect(resolveDesktopTargetSpec('windows-x86_64')?.rustTarget).toBe('x86_64-pc-windows-msvc');
    expect(resolveDesktopTargetSpec('linux-x86_64')).toBeNull();
  });

  it('discovers macOS dmg + app.tar.gz + sig bundles and builds SHA-256 upload payload', async () => {
    const tmp = await makeTempDir();
    await fs.mkdir(path.join(tmp, 'dmg'), { recursive: true });
    await fs.mkdir(path.join(tmp, 'macos'), { recursive: true });

    const dmgPath = path.join(tmp, 'dmg', 'C-Zero LifeOS_1.0.0_aarch64.dmg');
    const updaterPath = path.join(tmp, 'macos', 'C-Zero LifeOS.app.tar.gz');
    const sigPath = `${updaterPath}.sig`;

    const dmgBytes = Buffer.from('fake-macos-dmg');
    const updaterBytes = Buffer.from('fake-macos-updater-tar-gz');
    await fs.writeFile(dmgPath, dmgBytes);
    await fs.writeFile(updaterPath, updaterBytes);
    await fs.writeFile(sigPath, 'minisign-test-mac-sig\n', 'utf-8');

    const discovered = discoverDesktopBundleArtifacts(tmp);
    expect(discovered.installerPath).toBe(dmgPath);
    expect(discovered.updaterPath).toBe(updaterPath);
    expect(discovered.sigPath).toBe(sigPath);

    const payload = await buildDesktopUploadPayload({
      shellVersion: '1.0.0',
      targetSlug: 'darwin-aarch64',
      installerPath: discovered.installerPath!,
      updaterPath: discovered.updaterPath,
      sigPath: discovered.sigPath,
      notesMd: '首发桌面客户端'
    });

    expect(payload.hasSignedUpdater).toBe(true);
    expect(payload.metadata).toMatchObject({
      shellVersion: '1.0.0',
      targetSlug: 'darwin-aarch64',
      rustTarget: 'aarch64-apple-darwin',
      installerFileName: 'C-Zero LifeOS_1.0.0_aarch64.dmg',
      installerSize: dmgBytes.length,
      installerSha256: crypto.createHash('sha256').update(dmgBytes).digest('hex'),
      updaterFileName: 'C-Zero LifeOS.app.tar.gz',
      updaterSize: updaterBytes.length,
      updaterSha256: crypto.createHash('sha256').update(updaterBytes).digest('hex'),
      tauriSignature: 'minisign-test-mac-sig',
      published: true
    });
  });

  it('discovers Windows NSIS setup.exe + sig and rejects -dev shell versions', async () => {
    const tmp = await makeTempDir();
    await fs.mkdir(path.join(tmp, 'nsis'), { recursive: true });

    const exePath = path.join(tmp, 'nsis', 'C-Zero LifeOS_1.0.0_x64-setup.exe');
    const sigPath = `${exePath}.sig`;
    await fs.writeFile(exePath, Buffer.from('fake-win-nsis'));
    await fs.writeFile(sigPath, 'minisign-test-win-sig');

    const discovered = discoverDesktopBundleArtifacts(tmp);
    expect(discovered.installerPath).toBe(exePath);
    expect(discovered.updaterPath).toBe(exePath);
    expect(discovered.sigPath).toBe(sigPath);

    await expect(
      buildDesktopUploadPayload({
        shellVersion: '1.0.1-dev',
        targetSlug: 'windows-x86_64',
        installerPath: exePath
      })
    ).rejects.toThrow(/非正式桌面壳版本号/);
  });
});
