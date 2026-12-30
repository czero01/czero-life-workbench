// @vitest-environment jsdom
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  CURATED_PACK_ICONS,
  CURATED_PACK_ICON_IDS,
  FALLBACK_PACK_ICON_ID,
  PACK_ICON_IDS,
  PACK_ICON_MAX_BYTES,
  PackManifestSchema,
  SecurityError,
  SpaceOperationError,
  buildPackIconAssetUrl,
  detectImageMimeFromMagicBytes,
  normalizeCustomPackManifest,
  resolvePackIconId,
  safePackIconAssetSchema,
  validatePackIconAssetBytes
} from '../core/schema/index.js';
import {
  handlePackIconRequest,
  validatePackIconAssetFile
} from '../core/server/pack-icon-routes.js';
import {
  MODULE_DESIGN_SPEC,
  formatModuleDesignSpecForPrompt
} from '../core/prompts/module-design-spec.js';
import {
  CURATED_GLYPH_MAP,
  PackMark,
  resolvePackIconComponent
} from '../core/web/src/components/PackMark.js';
import { DeepCabinDrawer } from '../core/web/src/components/DeepCabinDrawer.js';
import { HobbyOnboardingModal } from '../core/web/src/components/HobbyOnboardingModal.js';
import { PackManagerDrawer } from '../core/web/src/components/PackManagerDrawer.js';
import { WorkbenchSidebar } from '../core/web/src/components/WorkbenchSidebar.js';
import type { ResolvedPack } from '../core/schema/workbench.js';
import { LayoutSchema } from '../core/schema/layout.js';
import { ProfileSchema } from '../core/schema/profile.js';

// Minimal valid raster headers for deterministic magic-byte tests
const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);
const VALID_WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x14, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20
]);
const VALID_JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const FAKE_SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

const tempDirs: string[] = [];

async function makeTempSpace(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'czero-pack-icons-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  cleanup();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Track 3: Unified 24+1 Curated Icon Catalog & Normalization', () => {
  it('exposes exactly 24 curated semantic icons plus 1 universal fallback ("module") with React glyphs', () => {
    expect(CURATED_PACK_ICON_IDS).toHaveLength(24);
    expect(FALLBACK_PACK_ICON_ID).toBe('module');
    expect(PACK_ICON_IDS).toHaveLength(25);
    expect(CURATED_PACK_ICONS).toHaveLength(25);

    for (const id of PACK_ICON_IDS) {
      expect(CURATED_GLYPH_MAP[id]).toBeTruthy();
      const { container, unmount } = render(<PackMark id={`custom-${id}`} icon={id} category="custom" />);
      const mark = container.querySelector('.pack-icon.is-custom-emblem');
      expect(mark?.getAttribute('data-icon-id')).toBe(id);
      expect(mark?.getAttribute('data-icon-tier')).toBe(id === 'module' ? 'fallback' : 'curated');
      expect(mark?.querySelector('svg')).toBeTruthy();
      expect(mark?.textContent).toBe('');
      unmount();
    }
  });

  it('deterministically normalizes curated IDs, aliases, emojis (with/without U+FE0F), CN/EN keywords, and unknown inputs', () => {
    // 1. Direct curated IDs & explicit fallback
    expect(resolvePackIconId({ icon: 'photography' })).toBe('photography');
    expect(resolvePackIconId({ icon: 'VAULT' })).toBe('vault');
    expect(resolvePackIconId({ icon: 'module', name: '手冲咖啡' })).toBe('module');

    // 2. Aliases
    expect(resolvePackIconId({ icon: 'film' })).toBe('photography');
    expect(resolvePackIconId({ icon: 'espresso' })).toBe('coffee');
    expect(resolvePackIconId({ icon: 'key' })).toBe('vault');
    expect(resolvePackIconId({ icon: 'fish' })).toBe('craft');

    // 3. Raw emojis (including variation selector U+FE0F)
    expect(resolvePackIconId({ icon: '☕' })).toBe('coffee');
    expect(resolvePackIconId({ icon: '🎞️' })).toBe('photography');
    expect(resolvePackIconId({ icon: '✍️' })).toBe('writing');
    expect(resolvePackIconId({ icon: '🎨' })).toBe('design');
    expect(resolvePackIconId({ icon: '🔐' })).toBe('vault');
    expect(resolvePackIconId({ icon: '🎙️' })).toBe('podcast');
    expect(resolvePackIconId({ icon: '🎲' })).toBe('gaming');
    expect(resolvePackIconId({ icon: '🪴' })).toBe('gardening');

    // 4. Generic emoji / empty / unknown falls through to bilingual keyword inference
    expect(resolvePackIconId({ icon: '✨', name: '精品手冲咖啡馆' })).toBe('coffee');
    expect(resolvePackIconId({ icon: '📌', packId: 'hobby-darkroom', name: '黑白暗房' })).toBe('photography');
    expect(resolvePackIconId({ icon: '', name: '本地密钥库' })).toBe('vault');
    expect(resolvePackIconId({ icon: 'unknown-glyph', description: 'Weekly marathon running pace' })).toBe('cycling');

    // 5. Completely unclassifiable falls cleanly to universal fallback 'module'
    expect(resolvePackIconId({ icon: '🦄', packId: 'hobby-xyz', name: '奇思妙想' })).toBe('module');
    expect(resolvePackIconId({ icon: '???', packId: 'custom-alpha', name: '测试空间' })).toBe('module');
  });

  it('normalizes icon inside normalizeCustomPackManifest while keeping legacy emoji manifests parseable', () => {
    const legacyParsed = PackManifestSchema.parse({
      id: 'hobby-film-club',
      name: '胶片社',
      category: 'custom',
      icon: '🎞️',
      iconAsset: 'assets/pack-icons/hobby-film-club.webp',
      accentToken: 'slate',
      description: '记录胶片冲扫',
      cards: [
        {
          id: 'rolls',
          title: '胶卷库存',
          mold: 'gallery-shelf',
          dataFile: 'rolls.json'
        }
      ]
    });

    expect(legacyParsed.icon).toBe('🎞️');
    expect(legacyParsed.iconAsset).toBe('hobby-film-club.webp');

    const normalized = normalizeCustomPackManifest(legacyParsed);
    expect(normalized.icon).toBe('photography');
    expect(normalized.iconAsset).toBe('hobby-film-club.webp');
  });

  it('documents iconSystem and matte-clay image-gen prompt inside MODULE_DESIGN_SPEC', () => {
    expect(MODULE_DESIGN_SPEC.iconSystem.curatedIcons).toHaveLength(25);
    expect(MODULE_DESIGN_SPEC.iconSystem.assetDir).toBe('my-space/assets/pack-icons');
    expect(MODULE_DESIGN_SPEC.iconSystem.allowedExtensions).toEqual(['webp', 'png', 'jpg', 'jpeg']);
    expect(MODULE_DESIGN_SPEC.iconSystem.imageGenStylePrompt).toContain('matte-clay');
    expect(MODULE_DESIGN_SPEC.iconSystem.imageGenStylePrompt).toContain('NO text');

    const promptText = formatModuleDesignSpecForPrompt();
    expect(promptText).toContain('photography');
    expect(promptText).toContain('vault');
    expect(promptText).toContain('my-space/assets/pack-icons/');
    expect(promptText).toContain('"module"');
  });
});

describe('Track 3: Raster Icon Asset Security, Magic Bytes & File Validation', () => {
  it('validates safe filenames and rejects SVG/HTML/GIF/traversal/null bytes', () => {
    expect(safePackIconAssetSchema.parse('hobby-coffee.webp')).toBe('hobby-coffee.webp');
    expect(safePackIconAssetSchema.parse('assets/pack-icons/hobby-coffee.png')).toBe('hobby-coffee.png');
    expect(safePackIconAssetSchema.parse('./assets/pack-icons/hobby-coffee.jpeg')).toBe('hobby-coffee.jpeg');
    expect(buildPackIconAssetUrl('assets/pack-icons/hobby-coffee.webp')).toBe('/api/pack-icons/hobby-coffee.webp');

    const forbidden = [
      'evil.svg',
      'evil.SVG',
      'payload.html',
      'anim.gif',
      '../secret.png',
      'sub/dir.png',
      'sub\\dir.png',
      '.hidden.png',
      'bad\0name.png'
    ];
    for (const bad of forbidden) {
      expect(safePackIconAssetSchema.safeParse(bad).success, `Expected ${bad} to fail`).toBe(false);
    }
  });

  it('sniffs real WebP/PNG/JPEG magic bytes and rejects disguised SVG/oversized files', () => {
    expect(detectImageMimeFromMagicBytes(VALID_WEBP_BYTES)).toBe('image/webp');
    expect(detectImageMimeFromMagicBytes(VALID_PNG_BYTES)).toBe('image/png');
    expect(detectImageMimeFromMagicBytes(VALID_JPEG_BYTES)).toBe('image/jpeg');
    expect(detectImageMimeFromMagicBytes(FAKE_SVG_BYTES)).toBeNull();

    expect(validatePackIconAssetBytes('icon.webp', VALID_WEBP_BYTES)).toMatchObject({
      ok: true,
      mime: 'image/webp'
    });
    expect(validatePackIconAssetBytes('icon.png', FAKE_SVG_BYTES)).toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR'
    });
    // Mismatched extension vs real bytes
    expect(validatePackIconAssetBytes('icon.png', VALID_WEBP_BYTES)).toMatchObject({
      ok: false,
      code: 'VALIDATION_ERROR'
    });
    // Over 2 MiB
    const oversized = Buffer.alloc(PACK_ICON_MAX_BYTES + 16);
    VALID_PNG_BYTES.copy(oversized, 0);
    expect(validatePackIconAssetBytes('huge.png', oversized)).toMatchObject({
      ok: false,
      code: 'PAYLOAD_TOO_LARGE'
    });
  });

  it('blocks symlinks escaping my-space/assets/pack-icons/', async () => {
    const spaceDir = await makeTempSpace();
    const iconsDir = path.join(spaceDir, 'assets', 'pack-icons');
    await fs.mkdir(iconsDir, { recursive: true });

    const outsidePath = path.join(spaceDir, 'outside.png');
    await fs.writeFile(outsidePath, VALID_PNG_BYTES);
    await fs.symlink(outsidePath, path.join(iconsDir, 'escaped.png'));

    await expect(validatePackIconAssetFile(spaceDir, 'escaped.png')).rejects.toThrow(SecurityError);
    await expect(validatePackIconAssetFile(spaceDir, 'missing.png')).rejects.toThrow(SpaceOperationError);
  });
});

describe('Track 3: Local HTTP Pack Icon Asset Routes (/api/pack-icons/*)', () => {
  async function startTestIconServer(options: {
    spaceDir: string;
    exampleSpaceDir?: string;
    hasInitializedSpace?: boolean;
    remoteAddress?: string;
    onPackIconUpdated?: (packId: string, relPath: string) => void;
  }): Promise<{ baseUrl: string; close: () => Promise<void> }> {
    const server = http.createServer((req, res) => {
      const parsed = new URL(req.url ?? '/', 'http://127.0.0.1');
      void handlePackIconRequest({
        req,
        res,
        pathname: decodeURIComponent(parsed.pathname),
        spaceDir: options.spaceDir,
        exampleSpaceDir: options.exampleSpaceDir,
        hasInitializedSpace: options.hasInitializedSpace ?? true,
        resolveRemoteAddress: options.remoteAddress ? () => options.remoteAddress : undefined,
        onPackIconUpdated: options.onPackIconUpdated
      })
        .then((handled) => {
          if (!handled && !res.headersSent) {
            res.writeHead(404);
            res.end();
          }
        })
        .catch((err) => {
          if (!res.headersSent) {
            const status =
              err instanceof SpaceOperationError
                ? err.statusCode
                : err instanceof SecurityError
                  ? 403
                  : 500;
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, message: String(err) }));
          }
        });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    return {
      baseUrl: `http://127.0.0.1:${port}`,
      close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())))
    };
  }

  it('serves GET/HEAD /api/pack-icons/:filename with strict anti-XSS headers & ETag 304, and rejects SVG/missing', async () => {
    const spaceDir = await makeTempSpace();
    const iconsDir = path.join(spaceDir, 'assets', 'pack-icons');
    await fs.mkdir(iconsDir, { recursive: true });
    await fs.writeFile(path.join(iconsDir, 'hobby-coffee.webp'), VALID_WEBP_BYTES);

    const srv = await startTestIconServer({ spaceDir });
    try {
      const res = await fetch(`${srv.baseUrl}/api/pack-icons/hobby-coffee.webp`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/webp');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
      const etag = res.headers.get('etag');
      expect(etag).toMatch(/^W\/"/);
      const bodyBuf = Buffer.from(await res.arrayBuffer());
      expect(bodyBuf.equals(VALID_WEBP_BYTES)).toBe(true);

      // Conditional 304
      const cached = await fetch(`${srv.baseUrl}/api/pack-icons/hobby-coffee.webp`, {
        headers: { 'If-None-Match': etag! }
      });
      expect(cached.status).toBe(304);

      // HEAD request returns empty body
      const head = await fetch(`${srv.baseUrl}/api/pack-icons/hobby-coffee.webp`, {
        method: 'HEAD'
      });
      expect(head.status).toBe(200);
      expect((await head.arrayBuffer()).byteLength).toBe(0);

      // Forbidden SVG & missing file
      const svgRes = await fetch(`${srv.baseUrl}/api/pack-icons/evil.svg`);
      expect(svgRes.status).toBe(400);
      const missingRes = await fetch(`${srv.baseUrl}/api/pack-icons/nope.png`);
      expect(missingRes.status).toBe(404);
    } finally {
      await srv.close();
    }
  });

  it('handles loopback-only POST /api/pack-icons/:packId upload, updates manifest, and rejects LAN/cross-site/fake-SVG', async () => {
    const spaceDir = await makeTempSpace();
    await fs.mkdir(path.join(spaceDir, 'custom-packs'), { recursive: true });
    const manifestPath = path.join(spaceDir, 'custom-packs', 'hobby-coffee.json');
    await fs.writeFile(
      manifestPath,
      JSON.stringify({
        schemaVersion: '1.0.0',
        id: 'hobby-coffee',
        name: '手冲咖啡馆',
        category: 'custom',
        icon: 'coffee',
        accentToken: 'amber',
        description: '每日手冲记录',
        crossPackLinks: [],
        cards: [
          {
            id: 'beans',
            title: '豆单',
            mold: 'gallery-shelf',
            dataFile: 'beans.json',
            defaultSize: '2x1',
            homeFeatured: true
          }
        ]
      })
    );

    const onUpdated = vi.fn();
    const srv = await startTestIconServer({ spaceDir, onPackIconUpdated: onUpdated });
    try {
      // Valid loopback PNG upload
      const uploadRes = await fetch(`${srv.baseUrl}/api/pack-icons/hobby-coffee`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'hobby-coffee.png',
          contentBase64: `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`,
          updateManifest: true
        })
      });
      expect(uploadRes.status).toBe(200);
      const json = (await uploadRes.json()) as { ok: boolean; iconAsset: string; manifestUpdated: boolean };
      expect(json.ok).toBe(true);
      expect(json.iconAsset).toBe('hobby-coffee.png');
      expect(json.manifestUpdated).toBe(true);
      expect(onUpdated).toHaveBeenCalledWith('hobby-coffee', path.join('assets', 'pack-icons', 'hobby-coffee.png'));

      const savedManifest = JSON.parse(await fs.readFile(manifestPath, 'utf-8')) as { iconAsset?: string };
      expect(savedManifest.iconAsset).toBe('hobby-coffee.png');

      // Disguised SVG payload rejected
      const svgUpload = await fetch(`${srv.baseUrl}/api/pack-icons/hobby-coffee`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'hobby-coffee.png',
          contentBase64: FAKE_SVG_BYTES.toString('base64')
        })
      });
      expect(svgUpload.status).toBe(400);

      // Cross-site header rejected
      const crossSite = await fetch(`${srv.baseUrl}/api/pack-icons/hobby-coffee`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Sec-Fetch-Site': 'cross-site'
        },
        body: JSON.stringify({
          contentBase64: VALID_PNG_BYTES.toString('base64')
        })
      });
      expect(crossSite.status).toBe(403);
    } finally {
      await srv.close();
    }

    // Private LAN peer allowed on POST, public/external IP blocked
    const lanSrv = await startTestIconServer({ spaceDir, remoteAddress: '192.168.1.42' });
    try {
      const lanPost = await fetch(`${lanSrv.baseUrl}/api/pack-icons/hobby-coffee`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contentBase64: VALID_PNG_BYTES.toString('base64')
        })
      });
      expect(lanPost.status).toBe(200);
    } finally {
      await lanSrv.close();
    }

    const publicSrv = await startTestIconServer({ spaceDir, remoteAddress: '203.0.113.42' });
    try {
      const publicPost = await fetch(`${publicSrv.baseUrl}/api/pack-icons/hobby-coffee`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contentBase64: VALID_PNG_BYTES.toString('base64')
        })
      });
      expect(publicPost.status).toBe(403);
    } finally {
      await publicSrv.close();
    }
  });
});

describe('Track 3: 3-Tier PackMark Fallback & Unified Component Rendering', () => {
  it('renders Tier 1 iconAsset -> falls back seamlessly to Tier 2 curated SVG on img error -> Tier 3 universal module fallback', () => {
    // Tier 1 -> Tier 2 fallback on broken image
    const { container, rerender } = render(
      <PackMark
        id="hobby-pourover"
        icon="coffee"
        iconAsset="hobby-pourover.webp"
        category="custom"
      />
    );
    const tier1 = container.querySelector('.pack-icon.has-asset');
    expect(tier1?.getAttribute('data-icon-tier')).toBe('asset');
    expect(tier1?.getAttribute('data-icon-id')).toBe('coffee');
    const img = tier1?.querySelector('img');
    expect(img?.getAttribute('src')).toBe('/api/pack-icons/hobby-pourover.webp');

    // Trigger broken image -> seamless Tier 2 curated Lucide vector fallback
    fireEvent.error(img!);
    const tier2 = container.querySelector('.pack-icon.is-custom-emblem');
    expect(tier2?.getAttribute('data-icon-tier')).toBe('curated');
    expect(tier2?.getAttribute('data-icon-id')).toBe('coffee');
    expect(tier2?.querySelector('svg')).toBeTruthy();
    expect(tier2?.querySelector('img')).toBeNull();
    expect(tier2?.textContent).toBe('');

    // Tier 3 universal fallback when unclassifiable
    rerender(
      <PackMark
        id="custom-mystery"
        icon="🦄"
        name="奇思妙想"
        category="custom"
      />
    );
    const tier3 = container.querySelector('.pack-icon.is-custom-emblem');
    expect(tier3?.getAttribute('data-icon-tier')).toBe('fallback');
    expect(tier3?.getAttribute('data-icon-id')).toBe('module');
    expect(tier3?.querySelector('svg')).toBeTruthy();
    expect(tier3?.textContent).toBe('');

    // Official core-focus keeps signature CSS 3D buddy
    rerender(<PackMark id="core-focus" />);
    const buddy = container.querySelector('.buddy.core-focus');
    expect(buddy?.getAttribute('data-icon-tier')).toBe('buddy');
  });

  it('unifies custom pack icons across PackManagerDrawer, DeepCabinDrawer, WorkbenchSidebar, and HobbyOnboardingModal', () => {
    const customPack: ResolvedPack = {
      manifest: PackManifestSchema.parse({
        id: 'hobby-photo-lab',
        name: '胶片暗房',
        category: 'custom',
        icon: '📷',
        accentToken: 'slate',
        description: '扫街胶片与器材清单',
        crossPackLinks: [{ targetPackId: 'hobby-vault-demo', relation: '归档胶片冲扫参数' }],
        cards: [
          {
            id: 'kit',
            title: '出片清单',
            mold: 'checklist-card',
            dataFile: 'kit.json',
            defaultSize: '1x1',
            homeFeatured: true
          }
        ]
      }),
      source: 'custom',
      cards: [
        {
          id: 'kit',
          title: '出片清单',
          mold: 'checklist-card',
          dataFile: 'kit.json',
          defaultSize: '1x1',
          homeFeatured: true,
          data: {
            showProgress: true,
            groups: [
              {
                id: 'g1',
                label: '器材',
                items: [{ id: 'i1', text: '装卷', checked: false, priority: 'high' }]
              }
            ]
          }
        }
      ]
    };

    const secondCustomPack: ResolvedPack = {
      manifest: PackManifestSchema.parse({
        id: 'hobby-vault-demo',
        name: '参数保险箱',
        category: 'custom',
        icon: 'vault',
        accentToken: 'indigo',
        description: '个人档案库',
        cards: [
          {
            id: 'notes',
            title: '档案备忘',
            mold: 'markdown-note',
            dataFile: 'notes.md',
            defaultSize: '1x1',
            homeFeatured: true
          }
        ]
      }),
      source: 'custom',
      cards: [
        {
          id: 'notes',
          title: '档案备忘',
          mold: 'markdown-note',
          dataFile: 'notes.md',
          defaultSize: '1x1',
          homeFeatured: true,
          data: { content: '', tags: [] }
        }
      ]
    };

    const layout = LayoutSchema.parse({
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: ['hobby-photo-lab', 'hobby-vault-demo'],
      bentoCards: [
        { packId: 'hobby-photo-lab', cardId: 'kit', size: '1x1', order: 0, hidden: false }
      ]
    });

    // 1. PackManagerDrawer renders curated photography SVG (NOT Layers!) + upload button for custom pack
    const pm = render(
      <PackManagerDrawer
        open
        layout={layout}
        packs={[customPack, secondCustomPack]}
        onClose={vi.fn()}
        onUpdateLayout={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const pmMarks = pm.container.querySelectorAll('.bento-card-icon-badge .pack-icon');
    expect(pmMarks[0]?.getAttribute('data-icon-id')).toBe('photography');
    expect(pmMarks[1]?.getAttribute('data-icon-id')).toBe('vault');
    expect(pm.container.querySelectorAll('.cz-pack-upload-btn')).toHaveLength(2);
    pm.unmount();

    // 2. DeepCabinDrawer uses curated photography/vault icons on cabin-art AND pack switcher
    const cabin = render(
      <DeepCabinDrawer
        pack={customPack}
        allPacks={[customPack, secondCustomPack]}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(cabin.container.querySelector('.cabin-art .pack-icon')?.getAttribute('data-icon-id')).toBe('photography');
    expect(cabin.container.querySelector('.cabin-links')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '切换板块' }));
    const switcherIcons = cabin.container.querySelectorAll('.cabin-options .pack-icon');
    expect(switcherIcons[1]?.getAttribute('data-icon-id')).toBe('vault');
    cabin.unmount();

    // 3. WorkbenchSidebar CompletionRing resolves custom pack icon via resolvePackIconComponent
    expect(resolvePackIconComponent({ id: 'hobby-photo-lab', icon: '📷', name: '胶片暗房' })).toBe(
      CURATED_GLYPH_MAP.photography
    );
    const sb = render(
      <WorkbenchSidebar
        brand={<span>C-Zero</span>}
        tools={<div />}
        packs={[customPack]}
        onOpenPackManager={vi.fn()}
      >
        <div />
      </WorkbenchSidebar>
    );
    expect(sb.container.querySelector('.rail-ring .lucide-camera')).toBeTruthy();
    sb.unmount();

    // 4. HobbyOnboardingModal exposes curated 25-icon vector picker with zero raw emojis
    const profile = ProfileSchema.parse({ nickname: '测试' });
    const modal = render(
      <HobbyOnboardingModal
        open
        profile={profile}
        enabledPacks={['core-focus']}
        allPacks={[customPack]}
        onClose={vi.fn()}
        onCreateCustomPack={vi.fn().mockResolvedValue(undefined)}
        onApplyLayout={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const pickButtons = modal.container.querySelectorAll('.cz-icon-pick-btn');
    expect(pickButtons).toHaveLength(25);
    for (const btn of pickButtons) {
      expect(btn.querySelector('svg')).toBeTruthy();
      expect(btn.textContent).toBe('');
    }
    expect(screen.getByRole('button', { name: '摄影影像' })).toBeTruthy();
    modal.unmount();
  });
});
