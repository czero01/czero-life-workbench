import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { atomicWriteJson } from '../core/schema/index.js';
import {
  createSpaceWatcher,
  createWorkbenchServer,
  detectLanInfo,
  isIgnoredWatchPath
} from '../core/server/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

function buildThemeJson(id: string, name: string) {
  return {
    id,
    name,
    description: `${name} theme`,
    stylesheet: 'theme.css',
    dimensions: {
      palette: {
        light: {
          bgCanvas: '#faf8f4',
          bgSurface: '#ffffff',
          bgSurfaceMuted: '#f3efe6',
          textPrimary: '#1a1a18',
          textSecondary: '#4a4a44',
          textMuted: '#7a7a72',
          borderSubtle: '#e5e0d5',
          borderStrong: '#1a1a18',
          accentPrimary: '#d94b1e',
          accentContrast: '#ffffff',
          backdropPattern: 'none',
          packAccents: {
            coral: '#d94b1e',
            sage: '#4e7a5b',
            amber: '#c47b1e',
            indigo: '#3e54ac',
            plum: '#864879',
            teal: '#2a7f7f',
            slate: '#4f5d75'
          }
        },
        dark: {
          bgCanvas: '#161614',
          bgSurface: '#1f1f1c',
          bgSurfaceMuted: '#2a2a26',
          textPrimary: '#f5f2eb',
          textSecondary: '#c7c2b6',
          textMuted: '#8f8a7e',
          borderSubtle: '#32322d',
          borderStrong: '#f5f2eb',
          accentPrimary: '#f06a3e',
          accentContrast: '#161614',
          backdropPattern: 'none',
          packAccents: {
            coral: '#f06a3e',
            sage: '#78a886',
            amber: '#e39d3b',
            indigo: '#7388de',
            plum: '#b578a8',
            teal: '#56aba8',
            slate: '#8a99b3'
          }
        }
      },
      typography: {
        headingFont: 'sans-serif',
        bodyFont: 'sans-serif',
        monoFont: 'monospace',
        headingWeight: '800',
        letterSpacingHeading: '-0.02em'
      },
      surface: {
        cardRadius: '4px',
        borderWidth: '1px',
        borderStyle: 'solid',
        shadowLight: 'none',
        shadowDark: 'none'
      },
      controls: {
        checkboxStyle: 'editorial-square',
        badgeStyle: 'pill-outline',
        dividerStyle: 'hairline'
      },
      motion: {
        hoverTransform: 'translateY(-2px)',
        transitionTiming: '160ms ease',
        checkAnimation: 'crisp-pop'
      }
    }
  };
}

async function createServerFixtureRepo(): Promise<string> {
  const repoRoot = await makeTempDir('czero-srv-repo-');
  await fs.writeFile(
    path.join(repoRoot, 'package.json'),
    JSON.stringify({ name: 'czero-life-workbench', version: '1.1.0' })
  );

  // Packs
  await fs.mkdir(path.join(repoRoot, 'packs', 'core-focus', 'defaults'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'packs', 'core-focus', 'manifest.json'),
    JSON.stringify({
      id: 'core-focus',
      name: '今日主焦',
      category: 'core',
      icon: '🎯',
      accentToken: 'coral',
      description: '核心聚焦',
      cards: [
        {
          id: 'today-top3',
          title: '今日 Top 3',
          mold: 'checklist-card',
          dataFile: 'today-top3.json',
          defaultSize: '2x1',
          homeFeatured: true
        }
      ]
    })
  );
  await fs.writeFile(
    path.join(repoRoot, 'packs', 'core-focus', 'defaults', 'today-top3.json'),
    JSON.stringify({
      title: '今日 Top 3',
      groups: [
        {
          id: 'main',
          label: '核心任务',
          items: [{ id: 'task-1', text: '测试待办项', checked: false, priority: 'high' }]
        }
      ]
    })
  );

  await fs.mkdir(path.join(repoRoot, 'packs', 'pack-pet', 'defaults'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'packs', 'pack-pet', 'manifest.json'),
    JSON.stringify({
      id: 'pack-pet',
      name: '养宠包',
      category: 'official',
      icon: '🐱',
      accentToken: 'plum',
      description: '养宠倒计时',
      cards: [
        {
          id: 'pet-note',
          title: '养宠随记',
          mold: 'markdown-note',
          dataFile: 'pet-note.md',
          defaultSize: '1x1',
          homeFeatured: true
        }
      ]
    })
  );
  await fs.writeFile(
    path.join(repoRoot, 'packs', 'pack-pet', 'defaults', 'pet-note.md'),
    '---\ntitle: "毛孩子日志"\ntags: ["猫咪"]\n---\n\n每天记得换水。\n'
  );

  // Themes (official + installed)
  await fs.mkdir(path.join(repoRoot, 'themes', 'czero-editorial'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'themes', 'czero-editorial', 'theme.json'),
    JSON.stringify(buildThemeJson('czero-editorial', 'Editorial'))
  );
  await fs.writeFile(
    path.join(repoRoot, 'themes', 'czero-editorial', 'theme.css'),
    ':root[data-theme="czero-editorial"] { color-scheme: light; }\n'
  );

  await fs.mkdir(path.join(repoRoot, 'themes', 'installed', 'custom-mint'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'themes', 'installed', 'custom-mint', 'theme.json'),
    JSON.stringify(buildThemeJson('custom-mint', 'Custom Mint'))
  );
  await fs.writeFile(
    path.join(repoRoot, 'themes', 'installed', 'custom-mint', 'theme.css'),
    ':root[data-theme="custom-mint"] { --cz-accent-primary: #2a7f7f; }\n'
  );

  // my-space.example seed
  await fs.mkdir(path.join(repoRoot, 'my-space.example', 'data', 'core-focus'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'my-space.example', 'profile.json'),
    JSON.stringify({
      schemaVersion: '1.1.0',
      nickname: '示例主人',
      greeting: '你好，示例主人',
      todayInsight: '今日演示模式运行中'
    })
  );
  await fs.writeFile(
    path.join(repoRoot, 'my-space.example', 'layout.json'),
    JSON.stringify({
      schemaVersion: '1.1.0',
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: ['core-focus'],
      bentoCards: [
        { packId: 'core-focus', cardId: 'today-top3', size: '2x1', order: 0, hidden: false }
      ]
    })
  );
  await fs.writeFile(
    path.join(repoRoot, 'my-space.example', 'data', 'core-focus', 'today-top3.json'),
    JSON.stringify({
      title: '今日 Top 3',
      groups: [
        {
          id: 'main',
          label: '核心任务',
          items: [{ id: 'task-1', text: '测试待办项', checked: false, priority: 'high' }]
        }
      ]
    })
  );

  // dist/web static fixture
  await fs.mkdir(path.join(repoRoot, 'dist', 'web'), { recursive: true });
  await fs.writeFile(
    path.join(repoRoot, 'dist', 'web', 'index.html'),
    '<!doctype html><html><body><div id="root">C-Zero</div></body></html>\n'
  );

  return repoRoot;
}

interface SseStreamHandle {
  events: Array<{ event: string; data: Record<string, unknown> }>;
  waitForEventCount: (count: number, timeoutMs?: number) => Promise<void>;
  close: () => void;
}

async function openSseStream(url: string): Promise<SseStreamHandle> {
  return await new Promise((resolve, reject) => {
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const waiters: Array<() => void> = [];
    let buffer = '';
    let settled = false;

    const req = http.get(url, (res) => {
      res.setEncoding('utf-8');
      res.on('data', (chunk: string) => {
        buffer += chunk;
        if (!settled && buffer.includes(': connected')) {
          settled = true;
          resolve({
            events,
            waitForEventCount: async (count: number, timeoutMs = 4000) => {
              if (events.length >= count) return;
              await new Promise<void>((resWait, rejWait) => {
                const timer = setTimeout(() => {
                  rejWait(
                    new Error(
                      `Timed out waiting for ${count} SSE event(s); got ${events.length}`
                    )
                  );
                }, timeoutMs);
                const check = () => {
                  if (events.length >= count) {
                    clearTimeout(timer);
                    resWait();
                  }
                };
                waiters.push(check);
              });
            },
            close: () => {
              req.destroy();
            }
          });
        }

        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          if (!frame.trim() || frame.startsWith(':')) continue;
          const lines = frame.split('\n');
          let eventName = 'message';
          let dataRaw = '';
          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventName = line.slice('event:'.length).trim();
            } else if (line.startsWith('data:')) {
              dataRaw += line.slice('data:'.length).trim();
            }
          }
          if (dataRaw) {
            events.push({
              event: eventName,
              data: JSON.parse(dataRaw) as Record<string, unknown>
            });
            waiters.forEach((fn) => fn());
          }
        }
      });
    });

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

describe('core/server LAN detection, REST API, SSE live push & mobile toggle', () => {
  it('never advertises a VM bridge to phones and builds a distinct QR for each physical network', async () => {
    const ipv4 = (address: string): os.NetworkInterfaceInfo[] => [{
      address, netmask: '255.255.255.0', family: 'IPv4', internal: false,
      mac: '00:00:00:00:00:01', cidr: address + '/24'
    }];
    const virtual = {
      bridge100: ipv4('192.168.64.1'),
      virbr0: ipv4('192.168.122.1'),
      'VMware Network Adapter VMnet8': ipv4('192.168.80.1')
    };
    const wifi = { en0: ipv4('192.168.1.42') };
    const ethernet = { en5: ipv4('10.0.0.5') };
    const detect = (interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>) =>
      detectLanInfo(4310, { networkInterfaces: () => interfaces });

    const lan = await detect({ ...virtual, ...wifi, ...ethernet });
    expect(lan.interfaces.map(i => i.name)).toEqual(['en0', 'en5']);
    expect(lan.preferredUrl).toBe('http://192.168.1.42:4310');
    expect(lan.qrSvg).toBe((await detect(wifi)).qrSvg);
    expect(lan.interfaces[1].qrSvg).toBe((await detect(ethernet)).qrSvg);
    expect(lan.interfaces[1].qrSvg).not.toBe(lan.qrSvg);
    expect((await detect(virtual)).preferredUrl).toBeNull();
  });

  it('prioritizes 192.168 > 10 > 172.16-31, filters virtual interfaces, and handles no-LAN fallback', async () => {
    const lan = await detectLanInfo(4310, {
      networkInterfaces: () => ({
        lo0: [
          {
            address: '127.0.0.1',
            netmask: '255.0.0.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:00',
            internal: true,
            cidr: '127.0.0.1/8'
          }
        ],
        utun3: [
          {
            address: '192.168.99.5',
            netmask: '255.255.255.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:00',
            internal: false,
            cidr: '192.168.99.5/24'
          }
        ],
        docker0: [
          {
            address: '172.17.0.1',
            netmask: '255.255.0.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:00',
            internal: false,
            cidr: '172.17.0.1/16'
          }
        ],
        en1: [
          {
            address: '10.0.0.22',
            netmask: '255.0.0.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:01',
            internal: false,
            cidr: '10.0.0.22/8'
          }
        ],
        en0: [
          {
            address: '192.168.1.42',
            netmask: '255.255.255.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:02',
            internal: false,
            cidr: '192.168.1.42/24'
          },
          {
            address: '169.254.10.2',
            netmask: '255.255.0.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:02',
            internal: false,
            cidr: '169.254.10.2/16'
          }
        ]
      })
    });

    expect(lan.preferredIp).toBe('192.168.1.42');
    expect(lan.preferredUrl).toBe('http://192.168.1.42:4310');
    expect(lan.interfaces.map((i) => i.address)).toEqual(['192.168.1.42', '10.0.0.22']);
    expect(lan.qrSvg).toContain('<svg');
    expect(lan.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(lan.fallbackHint).toBeNull();
    expect(lan.troubleshootingHints).toHaveLength(2);

    const noLan = await detectLanInfo(5123, {
      networkInterfaces: () => ({
        lo0: [
          {
            address: '127.0.0.1',
            netmask: '255.0.0.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:00',
            internal: true,
            cidr: '127.0.0.1/8'
          }
        ],
        tailscale0: [
          {
            address: '100.64.0.1',
            netmask: '255.192.0.0',
            family: 'IPv4',
            mac: '00:00:00:00:00:00',
            internal: false,
            cidr: '100.64.0.1/10'
          }
        ]
      })
    });

    expect(noLan.preferredIp).toBeNull();
    expect(noLan.preferredUrl).toBeNull();
    expect(noLan.qrSvg).toBeNull();
    expect(noLan.qrDataUrl).toBeNull();
    expect(noLan.fallbackHint).toContain('http://127.0.0.1:5123');
    expect(noLan.troubleshootingHints).toHaveLength(2);
  });

  it('boots with PORT=0, serves clean blank space, stylesheets, static SPA, and handles upsert/toggle/layout + SSE pushes', async () => {
    const repoRoot = await createServerFixtureRepo();
    const spaceDir = path.join(await makeTempDir('czero-srv-space-'), 'my-space');

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 60
    });

    const port = await srv.start();
    expect(port).toBeGreaterThan(0);
    expect(srv.getPort()).toBe(port);
    const baseUrl = `http://127.0.0.1:${port}`;

    const sse = await openSseStream(`${baseUrl}/api/events`);

    try {
      // 1. start() creates directory ONLY, serving blank space without writing disk
      expect(await fs.readdir(spaceDir)).toEqual([]);

      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as Record<string, unknown>;
      expect(health.ok).toBe(true);
      expect(health.port).toBe(port);
      expect(health.isDemoFallback).toBe(false);

      const capability = await fetch(`${baseUrl}/api/voice`);
      expect(await capability.json()).toEqual({ native: process.platform === 'darwin' });
      const invalid = await fetch(`${baseUrl}/api/voice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'a'.repeat(181) })
      });
      expect(invalid.status).toBe(process.platform === 'darwin' ? 400 : 403);
      const arbitraryUpload = await fetch(`${baseUrl}/api/voice`, { method: 'POST', body: 'test' });
      expect(arbitraryUpload.status).toBe(403);

      // 2. GET /api/workbench serves a clean blank space (never falls back to my-space.example)
      const wbRes = await fetch(`${baseUrl}/api/workbench`);
      expect(wbRes.status).toBe(200);
      const wb = (await wbRes.json()) as Record<string, unknown>;
      expect(wb.isDemoFallback).toBe(false);
      expect((wb.profile as { nickname: string }).nickname).toBe('我');
      expect(await fs.readdir(spaceDir)).toEqual([]);

      // 3. Stylesheet endpoint (official & installed)
      const cssRes = await fetch(`${baseUrl}/api/themes/custom-mint/stylesheet`);
      expect(cssRes.status).toBe(200);
      expect(cssRes.headers.get('content-type')).toContain('text/css');
      expect(await cssRes.text()).toContain('--cz-accent-primary: #2a7f7f');

      const missingCssRes = await fetch(`${baseUrl}/api/themes/missing-theme/stylesheet`);
      expect(missingCssRes.status).toBe(404);

      const malformedUriRes = await fetch(`${baseUrl}/api/themes/%ZZ/stylesheet`);
      expect(malformedUriRes.status).toBe(400);
      const malformedUriJson = (await malformedUriRes.json()) as { error: { code: string } };
      expect(malformedUriJson.error.code).toBe('BAD_PATH');

      // 4. Manifest & static SPA fallback
      const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
      expect(manifestRes.status).toBe(200);
      expect(manifestRes.headers.get('content-type')).toContain('application/manifest+json');

      const spaRes = await fetch(`${baseUrl}/deep/cabin/route`);
      expect(spaRes.status).toBe(200);
      expect(await spaRes.text()).toContain('C-Zero');

      // 5. Invalid toggle / layout MUST NOT seed spaceDir
      const badToggle = await fetch(`${baseUrl}/api/checklist/toggle`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          packId: 'core-focus',
          cardId: 'today-top3',
          itemId: 'nonexistent-item'
        })
      });
      expect(badToggle.status).toBe(404);
      expect(await fs.readdir(spaceDir)).toEqual([]);

      const badLayoutCard = await fetch(`${baseUrl}/api/layout`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          updateCard: { packId: 'core-focus', cardId: 'nonexistent-card', size: '2x1' }
        })
      });
      expect(badLayoutCard.status).toBe(404);
      expect(await fs.readdir(spaceDir)).toEqual([]);

      const badLayoutPackId = await fetch(`${baseUrl}/api/layout`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          disablePacks: ['invalid/id']
        })
      });
      expect(badLayoutPackId.status).toBe(400);
      expect(await fs.readdir(spaceDir)).toEqual([]);

      const badLayoutProfile = await fetch(`${baseUrl}/api/layout`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          profilePatch: { nickname: '' }
        })
      });
      expect(badLayoutProfile.status).toBe(400);
      expect(await fs.readdir(spaceDir)).toEqual([]);

      // 6. Valid POST /api/cards/upsert + POST /api/checklist/toggle auto-initializes blank space, persists & pushes SSE
      const upsertRes = await fetch(`${baseUrl}/api/cards/upsert`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          packId: 'core-focus',
          cardId: 'today-top3',
          operation: 'append',
          payload: {
            groupId: 'todo',
            items: [{ id: 'task-1', text: '测试待办项', checked: false, priority: 'high' }]
          }
        })
      });
      expect(upsertRes.status).toBe(200);

      const toggleRes = await fetch(`${baseUrl}/api/checklist/toggle`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          packId: 'core-focus',
          cardId: 'today-top3',
          itemId: 'task-1'
        })
      });
      expect(toggleRes.status).toBe(200);
      const toggleJson = (await toggleRes.json()) as { checked: boolean };
      expect(toggleJson.checked).toBe(true);

      await sse.waitForEventCount(1);
      expect(sse.events[0].event).toBe('workbench-update');

      const wbAfterToggle = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as {
        isDemoFallback: boolean;
        packs: Array<{
          manifest: { id: string };
          cards: Array<{ id: string; data: { groups: Array<{ items: Array<{ id: string; checked: boolean }> }> } }>;
        }>;
      };
      expect(wbAfterToggle.isDemoFallback).toBe(false);
      const focusPack = wbAfterToggle.packs.find((p) => p.manifest.id === 'core-focus');
      const toggledItem = focusPack?.cards[0].data.groups
        .flatMap((g) => g.items)
        .find((i) => i.id === 'task-1');
      expect(toggledItem?.checked).toBe(true);

      // 7. POST /api/layout switches theme & enables pack-pet + seeds defaults
      const layoutRes = await fetch(`${baseUrl}/api/layout`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          activeTheme: 'custom-mint',
          colorMode: 'dark',
          enablePacks: ['pack-pet']
        })
      });
      expect(layoutRes.status).toBe(200);
      const layoutJson = (await layoutRes.json()) as {
        layout: { activeTheme: string; colorMode: string; enabledPacks: string[] };
      };
      expect(layoutJson.layout.activeTheme).toBe('custom-mint');
      expect(layoutJson.layout.colorMode).toBe('dark');
      expect(layoutJson.layout.enabledPacks).toEqual(['core-focus', 'pack-pet']);

      await sse.waitForEventCount(2);

      // 8. Direct file edit triggers chokidar -> SSE; .backups, .secrets, kb/index.sqlite*, and .tmp- are ignored
      expect(isIgnoredWatchPath(path.join(spaceDir, '.backups', '20261217', 'profile.json'))).toBe(true);
      expect(isIgnoredWatchPath(path.join(spaceDir, '.secrets', 'email-imap.json'))).toBe(true);
      expect(isIgnoredWatchPath(path.join(spaceDir, 'kb', 'index.sqlite'))).toBe(true);
      expect(isIgnoredWatchPath(path.join(spaceDir, 'kb', 'index.sqlite-wal'))).toBe(true);
      expect(isIgnoredWatchPath(path.join(spaceDir, 'kb', 'index.sqlite-shm'))).toBe(true);
      expect(isIgnoredWatchPath(path.join(spaceDir, '.tmp-999-abc'))).toBe(true);
      expect(isIgnoredWatchPath(path.join(spaceDir, 'data', 'core-focus', 'today-top3.json'))).toBe(false);

      const eventsBeforeIgnore = sse.events.length;
      await fs.mkdir(path.join(spaceDir, '.backups', '20261217-100000'), {
        recursive: true
      });
      await fs.writeFile(
        path.join(spaceDir, '.backups', '20261217-100000', 'profile.json'),
        '{}'
      );
      await fs.mkdir(path.join(spaceDir, '.secrets'), { recursive: true });
      await fs.writeFile(
        path.join(spaceDir, '.secrets', 'email-imap.json'),
        '{"password":"secret"}'
      );
      await fs.mkdir(path.join(spaceDir, 'kb'), { recursive: true });
      await fs.writeFile(path.join(spaceDir, 'kb', 'index.sqlite'), 'sqlite');
      await fs.writeFile(path.join(spaceDir, 'kb', 'index.sqlite-wal'), 'wal');
      await fs.writeFile(path.join(spaceDir, 'kb', 'index.sqlite-shm'), 'shm');
      await fs.writeFile(path.join(spaceDir, '.tmp-999-abc'), 'temp');
      await new Promise((r) => setTimeout(r, 200));
      const newEventsDuringIgnore = sse.events.slice(eventsBeforeIgnore);
      for (const evt of newEventsDuringIgnore) {
        const rel = String(evt.data.relPath ?? '').replace(/\\/g, '/');
        expect(rel).not.toContain('.backups');
        expect(rel).not.toContain('.secrets');
        expect(rel).not.toContain('index.sqlite');
        expect(rel).not.toContain('.tmp-');
        expect(rel).not.toBe('kb');
      }

      // Real external edit to data/core-focus/today-top3.json
      const eventsBeforeRealEdit = sse.events.length;
      await atomicWriteJson(path.join(spaceDir, 'data', 'core-focus', 'today-top3.json'), {
        title: '今日 Top 3',
        groups: [
          {
            id: 'main',
            label: '核心任务',
            items: [{ id: 'task-1', text: '外部 Agent 更新的任务', checked: false, priority: 'high' }]
          }
        ]
      });
      await sse.waitForEventCount(eventsBeforeRealEdit + 1);

      // 9. Corrupt card JSON is isolated into card.error + warnings[] without crashing /api/workbench
      await fs.writeFile(
        path.join(spaceDir, 'data', 'core-focus', 'today-top3.json'),
        '{not-valid-json'
      );
      const damagedRes = await fetch(`${baseUrl}/api/workbench`);
      expect(damagedRes.status).toBe(200);
      const damagedWb = (await damagedRes.json()) as {
        warnings: string[];
        packs: Array<{
          manifest: { id: string };
          cards: Array<{ id: string; data: unknown; error?: string }>;
        }>;
      };
      expect(damagedWb.warnings.length).toBeGreaterThan(0);
      const damagedCard = damagedWb.packs
        .find((p) => p.manifest.id === 'core-focus')
        ?.cards.find((c) => c.id === 'today-top3');
      expect(damagedCard?.data).toBeNull();
      expect(damagedCard?.error).toBeTruthy();

      // 10. LAN info uses live bound port
      const lanRes = await fetch(`${baseUrl}/api/lan-info`);
      expect(lanRes.status).toBe(200);
      const lanJson = (await lanRes.json()) as { port: number; troubleshootingHints: string[] };
      expect(lanJson.port).toBe(port);
      expect(lanJson.troubleshootingHints).toHaveLength(2);

      // 11. POST /api/custom-packs validates, creates persistent hobby pack, rejects duplicates, and broadcasts SSE
      const badCustomRes = await fetch(`${baseUrl}/api/custom-packs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'INVALID ID!', name: '' })
      });
      expect(badCustomRes.status).toBe(400);

      const eventsBeforeCustom = sse.events.length;
      const customRes = await fetch(`${baseUrl}/api/custom-packs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'hobby-coffee-test',
          name: '精品手冲咖啡',
          icon: '☕',
          accentToken: 'amber',
          description: '豆单与冲煮记录',
          enableImmediately: true,
          cards: [
            {
              id: 'bean-log',
              title: '冲煮笔记',
              mold: 'markdown-note',
              dataFile: 'bean-log.md',
              defaultSize: '1x1',
              homeFeatured: true,
              initialData: {
                title: '手冲配方',
                tags: ['手冲'],
                content: '粉水比 1:15，水温 91℃。'
              }
            }
          ]
        })
      });
      expect(customRes.status).toBe(200);
      const customJson = (await customRes.json()) as {
        ok: boolean;
        packId: string;
        enabled: boolean;
      };
      expect(customJson.ok).toBe(true);
      expect(customJson.packId).toBe('hobby-coffee-test');
      expect(customJson.enabled).toBe(true);

      await sse.waitForEventCount(eventsBeforeCustom + 1);

      const wbWithCustom = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as {
        packs: Array<{ manifest: { id: string; category: string } }>;
      };
      expect(
        wbWithCustom.packs.some(
          (p) => p.manifest.id === 'hobby-coffee-test' && p.manifest.category === 'custom'
        )
      ).toBe(true);

      // Collision with core/official pack ID returns 409
      const conflictCustomRes = await fetch(`${baseUrl}/api/custom-packs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'core-focus',
          name: '冲突包',
          icon: '☕',
          accentToken: 'amber',
          description: '冲突',
          cards: [
            {
              id: 'bean-log',
              title: '冲煮笔记',
              mold: 'markdown-note',
              dataFile: 'bean-log.md',
              defaultSize: '1x1',
              homeFeatured: true,
              initialData: { title: '冲突', content: '冲突' }
            }
          ]
        })
      });
      expect(conflictCustomRes.status).toBe(409);
    } finally {
      sse.close();
      await srv.close();
    }
  });

  it('isolated watcher strictly ignores .backups, .secrets, kb/index.sqlite*, and .tmp- while broadcasting real edits', async () => {
    const cleanSpaceDir = await makeTempDir('czero-watch-iso-');
    const events: Array<{ reason: string; relPath: string | null }> = [];
    const watcher = createSpaceWatcher({
      spaceDir: cleanSpaceDir,
      debounceMs: 40,
      onBroadcast: (evt) => {
        events.push({ reason: evt.reason, relPath: evt.relPath });
      }
    });

    try {
      await watcher.ready;

      await fs.mkdir(path.join(cleanSpaceDir, '.backups', 'snap-1'), { recursive: true });
      await fs.writeFile(path.join(cleanSpaceDir, '.backups', 'snap-1', 'profile.json'), '{}');
      await fs.mkdir(path.join(cleanSpaceDir, '.secrets'), { recursive: true });
      await fs.writeFile(path.join(cleanSpaceDir, '.secrets', 'email-imap.json'), '{"k":"v"}');
      await fs.mkdir(path.join(cleanSpaceDir, 'kb'), { recursive: true });
      await fs.writeFile(path.join(cleanSpaceDir, 'kb', 'index.sqlite'), 'db');
      await fs.writeFile(path.join(cleanSpaceDir, 'kb', 'index.sqlite-wal'), 'wal');
      await fs.writeFile(path.join(cleanSpaceDir, 'kb', 'index.sqlite-shm'), 'shm');
      await fs.writeFile(path.join(cleanSpaceDir, '.tmp-123-xyz'), 'tmp');

      await new Promise((r) => setTimeout(r, 200));
      expect(events).toHaveLength(0);

      await atomicWriteJson(path.join(cleanSpaceDir, 'data', 'core-focus', 'today-top3.json'), {
        ok: true
      });
      const deadline = Date.now() + 3000;
      while (events.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }
      expect(events.length).toBeGreaterThanOrEqual(1);
    } finally {
      await watcher.close();
    }
  });
});
