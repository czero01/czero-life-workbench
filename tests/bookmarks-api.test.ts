import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GalleryShelfPayloadSchema,
  PluginManifestSchema,
  resolveRepoRoot,
  validateMoldPayload
} from '../core/schema/index.js';
import { createWorkbenchServer, type WorkbenchServerHandle } from '../core/server/index.js';

const REPO_ROOT = resolveRepoRoot();
const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN9cAAAAASUVORK5CYII=';

const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];

async function makeTempDir(prefix = 'czero-bookmarks-api-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('core-reading-digest Bookmarks manifest, schema extensions & legacy migration', () => {
  it('configures core-reading-digest as 收藏夹 using gallery-shelf with valid bookmark defaults', async () => {
    const pluginDir = path.join(REPO_ROOT, 'plugins', 'core-reading-digest');
    const manifest = PluginManifestSchema.parse(
      JSON.parse(await fs.readFile(path.join(pluginDir, 'plugin.json'), 'utf-8'))
    );
    expect(manifest.name).toBe('收藏夹');
    expect(manifest.slots.navLabel).toBe('收藏夹');
    expect(manifest.slots.bentoCards).toHaveLength(1);
    expect(manifest.slots.bentoCards[0]).toMatchObject({
      id: 'daily-picks',
      title: '收藏夹',
      mold: 'gallery-shelf',
      dataFile: 'daily-picks.json'
    });

    const seedRaw = JSON.parse(
      await fs.readFile(path.join(pluginDir, 'defaults', 'daily-picks.json'), 'utf-8')
    );
    const check = validateMoldPayload('gallery-shelf', seedRaw);
    expect(check.success).toBe(true);
    if (check.success) {
      expect(check.data.items.some((it) => it.kind === 'link' && Boolean(it.url))).toBe(true);
      expect(check.data.items.some((it) => it.kind === 'note')).toBe(true);
    }
  });

  it('accepts external link bookmarks, local /api/card-assets images, multi-image clips, and rejects unsafe URLs', () => {
    const parsed = GalleryShelfPayloadSchema.parse({
      title: '收藏夹',
      columns: 2,
      items: [
        {
          id: 'bm-1',
          kind: 'link',
          title: 'MDN Docs',
          subtitle: 'developer.mozilla.org',
          url: 'https://developer.mozilla.org/zh-CN/',
          status: '常用',
          coverUrl: '/api/card-assets/clip-0123456789abcdef.png',
          images: [
            '/api/card-assets/clip-0123456789abcdef.png',
            'https://example.com/preview.webp'
          ],
          comment: '很有用的参考文档\n第二行说明',
          tags: ['开发', '文档'],
          savedAt: '2026-12-31'
        }
      ]
    });

    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].kind).toBe('link');
    expect(parsed.items[0].url).toBe('https://developer.mozilla.org/zh-CN/');
    expect(parsed.items[0].images).toHaveLength(2);

    const badJsUrl = GalleryShelfPayloadSchema.safeParse({
      items: [
        {
          id: 'bad-1',
          kind: 'link',
          title: 'XSS',
          url: 'javascript:alert(1)',
          status: '常用'
        }
      ]
    });
    expect(badJsUrl.success).toBe(false);

    const badAssetTraversal = GalleryShelfPayloadSchema.safeParse({
      items: [
        {
          id: 'bad-2',
          kind: 'image',
          title: 'Traversal',
          coverUrl: '/api/card-assets/../../secret.png',
          status: '常用'
        }
      ]
    });
    expect(badAssetTraversal.success).toBe(false);
  });

  it('losslessly migrates legacy checklist-card daily-picks.json payloads into bookmark/note items', () => {
    const emptyLegacy = GalleryShelfPayloadSchema.parse({
      title: '今日精选 3 条',
      subtitle: '核心结论摘要',
      showProgress: true,
      groups: [{ id: 'default', label: '待办事项', items: [] }]
    });
    expect(emptyLegacy.title).toBe('收藏夹');
    expect(emptyLegacy.items).toEqual([]);

    const populatedLegacy = GalleryShelfPayloadSchema.parse({
      title: '收藏与精读',
      showProgress: true,
      groups: [
        {
          id: 'to-read',
          label: '待看精选',
          items: [
            {
              id: 'pick-1',
              text: '架构好文 https://example.com/arch-guide',
              checked: false,
              meta: '约 6 分钟'
            },
            {
              id: 'pick-2',
              text: '书摘：写作是思考的延伸',
              checked: true,
              meta: '已整理'
            }
          ]
        }
      ]
    });

    expect(populatedLegacy.items).toHaveLength(2);
    expect(populatedLegacy.items[0]).toMatchObject({
      id: 'pick-1',
      kind: 'link',
      title: '架构好文',
      url: 'https://example.com/arch-guide',
      subtitle: '约 6 分钟',
      status: '常用'
    });
    expect(populatedLegacy.items[1]).toMatchObject({
      id: 'pick-2',
      kind: 'note',
      title: '书摘：写作是思考的延伸',
      status: '已归档'
    });
  });
});

describe('Card asset upload (/api/card-assets) & link preview (/api/bookmarks/preview) routes', () => {
  it('uploads, deduplicates, and safely serves PNG images while rejecting non-image payloads', async () => {
    const spaceDir = await makeTempDir('czero-card-assets-');
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 25
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Upload valid PNG
    const uploadRes = await fetch(`${baseUrl}/api/card-assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'screenshot.png',
        contentBase64: `data:image/png;base64,${ONE_PIXEL_PNG_BASE64}`
      })
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as {
      ok: boolean;
      filename: string;
      url: string;
      mime: string;
      deduplicated: boolean;
    };
    expect(uploaded.ok).toBe(true);
    expect(uploaded.mime).toBe('image/png');
    expect(uploaded.url).toMatch(/^\/api\/card-assets\/clip-[a-f0-9]{16}\.png$/);
    expect(uploaded.deduplicated).toBe(false);

    // 2. Identical upload deduplicates with 200
    const dupRes = await fetch(`${baseUrl}/api/card-assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contentBase64: ONE_PIXEL_PNG_BASE64
      })
    });
    expect(dupRes.status).toBe(200);
    const dupBody = (await dupRes.json()) as { url: string; deduplicated: boolean };
    expect(dupBody.url).toBe(uploaded.url);
    expect(dupBody.deduplicated).toBe(true);

    // 3. GET serves with strict security headers
    const getRes = await fetch(`${baseUrl}${uploaded.url}`);
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('content-type')).toBe('image/png');
    expect(getRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(getRes.headers.get('content-security-policy')).toContain("default-src 'none'");

    // 4. Reject SVG / non-raster masquerading
    const svgBase64 = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    ).toString('base64');
    const badRes = await fetch(`${baseUrl}/api/card-assets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'xss.png', contentBase64: svgBase64 })
    });
    expect(badRes.status).toBe(400);
  });

  it('fetches HTML OpenGraph metadata for public URLs and strictly blocks SSRF to loopback/private targets', async () => {
    const spaceDir = await makeTempDir('czero-bm-preview-');
    const previewFetch = vi.fn(async (input: RequestInfo | URL) => {
      const target = String(input);
      if (target === 'https://example.org/redirect-to-local') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://127.0.0.1:4310/api/workbench' }
        });
      }
      return new Response(
        `<!doctype html>
        <html>
          <head>
            <title>Fallback Title</title>
            <meta property="og:title" content="设计与交互精选 &amp; 灵感库" />
            <meta property="og:description" content="整理高信噪比的设计原则与案例。" />
            <meta property="og:site_name" content="DesignHub" />
            <meta property="og:image" content="/covers/hero.png" />
          </head>
          <body>Hello</body>
        </html>`,
        {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        }
      );
    });

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 25,
      bookmarkPreviewFetch: previewFetch as unknown as typeof fetch,
      bookmarkPreviewDnsLookup: async (hostname) => {
        if (hostname === 'internal.corp.example') {
          return [{ address: '10.0.0.8', family: 4 }];
        }
        return [{ address: '93.184.216.34', family: 4 }];
      }
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Public URL returns parsed metadata + resolved og:image
    const okRes = await fetch(`${baseUrl}/api/bookmarks/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.org/article' })
    });
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      ok: boolean;
      title: string;
      description: string;
      siteName: string;
      coverUrl?: string;
    };
    expect(okBody).toMatchObject({
      ok: true,
      title: '设计与交互精选 & 灵感库',
      description: '整理高信噪比的设计原则与案例。',
      siteName: 'DesignHub',
      coverUrl: 'https://example.org/covers/hero.png'
    });

    // 2. Direct loopback SSRF is blocked (403)
    const loopbackRes = await fetch(`${baseUrl}/api/bookmarks/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1:4310/' })
    });
    expect(loopbackRes.status).toBe(403);

    // 3. Private DNS resolution SSRF is blocked (403)
    const privateDnsRes = await fetch(`${baseUrl}/api/bookmarks/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://internal.corp.example/secret' })
    });
    expect(privateDnsRes.status).toBe(403);

    // 4. Redirect to loopback is blocked (403)
    const redirectRes = await fetch(`${baseUrl}/api/bookmarks/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.org/redirect-to-local' })
    });
    expect(redirectRes.status).toBe(403);
  });
});
