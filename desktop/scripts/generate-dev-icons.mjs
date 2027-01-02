#!/usr/bin/env node
/**
 * Generates DEV-badged desktop application icons (`desktop/src-tauri/icons-dev/`)
 * from the official release icon so `C-Zero LifeOS Dev.app` is unmistakably
 * distinguishable from the packaged Release `C-Zero LifeOS.app` in Dock, Finder,
 * Cmd+Tab, Notification Center, and the Menu Bar Tray.
 */
import { execFileSync } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');
const tauriDir = path.join(desktopRoot, 'src-tauri');
const srcIconsDir = path.join(tauriDir, 'icons');
const devIconsDir = path.join(tauriDir, 'icons-dev');

/**
 * Pure vector SVG badge (no system font dependency) rendered on a 1024x1024 canvas.
 * Places a high-contrast vermilion-orange `DEV` pill in the bottom-right corner
 * with a clean white halo stroke so it stays legible at both Dock (128px) and Tray (32px).
 */
const DEV_BADGE_SVG = Buffer.from(`
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <filter id="badgeShadow" x="-15%" y="-15%" width="140%" height="145%">
      <feDropShadow dx="0" dy="14" stdDeviation="16" flood-color="#000000" flood-opacity="0.28"/>
    </filter>
    <linearGradient id="badgeGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FF5E2B"/>
      <stop offset="100%" stop-color="#E53E14"/>
    </linearGradient>
  </defs>
  <g filter="url(#badgeShadow)">
    <rect x="424" y="662" width="548" height="292" rx="92" fill="#FFFFFF"/>
    <rect x="444" y="682" width="508" height="252" rx="74" fill="url(#badgeGrad)"/>
    <!-- Crisp geometric white "DEV" glyphs (stroke-free filled paths for razor-sharp downscaling) -->
    <g fill="#FFFFFF" transform="translate(-8, 0)">
      <!-- D -->
      <path fill-rule="evenodd" d="
        M 498 738
        H 562
        C 608 738 634 764 634 808
        C 634 852 608 878 562 878
        H 498
        Z
        M 532 768
        V 848
        H 559
        C 586 848 599 834 599 808
        C 599 782 586 768 559 768
        Z
      "/>
      <!-- E -->
      <path d="
        M 660 738
        H 764
        V 768
        H 694
        V 792
        H 754
        V 821
        H 694
        V 848
        H 766
        V 878
        H 660
        Z
      "/>
      <!-- V -->
      <path d="
        M 782 738
        H 819
        L 848 836
        L 877 738
        H 914
        L 867 878
        H 829
        Z
      "/>
    </g>
  </g>
</svg>
`);

/**
 * Encodes one or more PNG buffers into a standard Windows/cross-platform `.ico` file.
 */
function encodePngsToIco(pngEntries) {
  const headerSize = 6;
  const dirEntrySize = 16;
  const count = pngEntries.length;
  let dataOffset = headerSize + count * dirEntrySize;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon type
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  const dataChunks = [];
  for (const entry of pngEntries) {
    const dir = Buffer.alloc(dirEntrySize);
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, 0);
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, 1);
    dir.writeUInt8(0, 2); // color palette
    dir.writeUInt8(0, 3); // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(entry.png.length, 8);
    dir.writeUInt32LE(dataOffset, 12);
    dataOffset += entry.png.length;
    dirEntries.push(dir);
    dataChunks.push(entry.png);
  }

  return Buffer.concat([header, ...dirEntries, ...dataChunks]);
}

async function resolveBaseMasterPng(tmpDir) {
  const icnsPath = path.join(srcIconsDir, 'icon.icns');
  if (process.platform === 'darwin' && fsSync.existsSync(icnsPath)) {
    try {
      const iconsetDir = path.join(tmpDir, 'orig.iconset');
      execFileSync('iconutil', ['-c', 'iconset', '-o', iconsetDir, icnsPath], {
        stdio: ['ignore', 'ignore', 'pipe']
      });
      const hiRes = path.join(iconsetDir, 'icon_512x512@2x.png');
      if (fsSync.existsSync(hiRes)) {
        return await fs.readFile(hiRes);
      }
    } catch {
      // Fallback to PNG icons below
    }
  }

  for (const candidate of ['128x128@2x.png', 'icon.png', '128x128.png']) {
    const p = path.join(srcIconsDir, candidate);
    if (fsSync.existsSync(p)) {
      return await fs.readFile(p);
    }
  }
  throw new Error(`No source icon found inside ${srcIconsDir}`);
}

async function main() {
  await fs.mkdir(devIconsDir, { recursive: true });
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'czero-dev-icons-'));

  try {
    const baseBuf = await resolveBaseMasterPng(tmpDir);

    // Build crisp 1024x1024 master with DEV badge overlay
    const master1024 = await sharp(baseBuf)
      .resize(1024, 1024, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .composite([{ input: DEV_BADGE_SVG, top: 0, left: 0 }])
      .png()
      .toBuffer();

    const renderSize = (size) =>
      sharp(master1024)
        .resize(size, size, { kernel: sharp.kernel.lanczos3 })
        .png()
        .toBuffer();

    const [png32, png64, png128, png256, png512] = await Promise.all([
      renderSize(32),
      renderSize(64),
      renderSize(128),
      renderSize(256),
      renderSize(512)
    ]);

    await Promise.all([
      fs.writeFile(path.join(devIconsDir, '32x32.png'), png32),
      fs.writeFile(path.join(devIconsDir, '64x64.png'), png64),
      fs.writeFile(path.join(devIconsDir, '128x128.png'), png128),
      fs.writeFile(path.join(devIconsDir, '128x128@2x.png'), png256),
      fs.writeFile(path.join(devIconsDir, 'icon.png'), png512)
    ]);

    // Write `.ico` (16/32/48/64/128/256)
    const [png16, png48] = await Promise.all([renderSize(16), renderSize(48)]);
    const icoBuf = encodePngsToIco([
      { size: 16, png: png16 },
      { size: 32, png: png32 },
      { size: 48, png: png48 },
      { size: 64, png: png64 },
      { size: 128, png: png128 },
      { size: 256, png: png256 }
    ]);
    await fs.writeFile(path.join(devIconsDir, 'icon.ico'), icoBuf);

    // Write macOS `.icns` via `iconutil`
    if (process.platform === 'darwin') {
      const devIconsetDir = path.join(tmpDir, 'dev.iconset');
      await fs.mkdir(devIconsetDir, { recursive: true });
      const iconsetSpecs = [
        ['icon_16x16.png', png16],
        ['icon_16x16@2x.png', png32],
        ['icon_32x32.png', png32],
        ['icon_32x32@2x.png', png64],
        ['icon_128x128.png', png128],
        ['icon_128x128@2x.png', png256],
        ['icon_256x256.png', png256],
        ['icon_256x256@2x.png', png512],
        ['icon_512x512.png', png512],
        ['icon_512x512@2x.png', master1024]
      ];
      await Promise.all(
        iconsetSpecs.map(([name, buf]) => fs.writeFile(path.join(devIconsetDir, name), buf))
      );
      execFileSync(
        'iconutil',
        ['-c', 'icns', '-o', path.join(devIconsDir, 'icon.icns'), devIconsetDir],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );
    }

    console.log(`[generate-dev-icons] generated DEV-badged icons in ${devIconsDir}`);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  console.error('[generate-dev-icons] failed:', err);
  process.exit(1);
});
