import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveRepoRoot, type WorkbenchSnapshot } from '../core/schema/index.js';
import {
  createWorkbenchServer,
  type WorkbenchServerHandle
} from '../core/server/app.js';

const REPO_ROOT = resolveRepoRoot(import.meta.url);

const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];
const externalServers: http.Server[] = [];

async function makeTempDir(prefix = 'czero-plugin-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startMockExternalService(): Promise<{
  server: http.Server;
  url: string;
  receivedHeaders: Array<http.IncomingHttpHeaders>;
  close: () => Promise<void>;
}> {
  const receivedHeaders: Array<http.IncomingHttpHeaders> = [];
  const server = http.createServer((req, res) => {
    receivedHeaders.push(req.headers);
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'creator-ops' }));
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'"
    });
    res.end('<html><body><h1>Creator Studio Live</h1></body></html>');
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  externalServers.push(server);
  const addr = server.address() as AddressInfo;
  const close = () =>
    new Promise<void>((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });

  return {
    server,
    url: `http://127.0.0.1:${addr.port}`,
    receivedHeaders,
    close
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close().catch(() => undefined);
  }
  while (externalServers.length > 0) {
    const ext = externalServers.pop()!;
    if (ext.listening) {
      await new Promise<void>((resolve) => ext.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Workbench Plugin & Slot System (API, Ingest, Health, Local Bundle & Proxy)', () => {
  it('supports full lifecycle of a remote-url external plugin: register, health probe, scoped ingest (Bento cards + KB), proxy, toggle, rotate token, and unregister', async () => {
    const spaceDir = await makeTempDir();
    const ext = await startMockExternalService();
    let simulatedRemoteIp: string | undefined = '127.0.0.1';

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 25,
      resolveRemoteAddress: (req) => simulatedRemoteIp ?? req.socket.remoteAddress
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Reject reserved plugin ID
    const reservedRes = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'vault',
        name: 'Bad Plugin',
        description: 'Should be rejected',
        slots: {
          nav: 'primary',
          workspace: { kind: 'remote-url', url: ext.url }
        }
      })
    });
    expect(reservedRes.status).toBe(409);

    // 2. Reject public/external IP registration while private LAN is permitted
    simulatedRemoteIp = '203.0.113.50';
    const publicRegisterRes = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'creator-studio',
        name: '自媒体运营台',
        description: '外部自媒体运营系统',
        slots: {
          nav: 'primary',
          workspace: { kind: 'remote-url', url: ext.url }
        }
      })
    });
    expect(publicRegisterRes.status).toBe(403);
    simulatedRemoteIp = '127.0.0.1';

    // 3. Register creator-studio external system plugin with primary nav + 2 Bento summary cards
    const createRes = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'creator-studio',
        name: '自媒体运营台',
        icon: 'cinema',
        accentToken: 'coral',
        description: '本地自媒体运营工作台插件',
        slots: {
          nav: 'primary',
          navLabel: '自媒体运营',
          navOrder: 10,
          workspace: {
            kind: 'remote-url',
            url: ext.url,
            healthUrl: '/health',
            useProxy: false,
            offlineHint: '请启动本地自媒体服务'
          },
          bentoCards: [
            {
              id: 'publish-queue',
              title: '本周发布排期',
              mold: 'checklist-card',
              defaultSize: '2x1',
              homeFeatured: true
            },
            {
              id: 'views-trend',
              title: '近 7 天播放趋势',
              mold: 'metric-trend',
              defaultSize: '1x1',
              homeFeatured: true
            }
          ],
          kb: {
            enabled: true,
            defaultSourceType: 'creator-post',
            defaultTags: ['自媒体']
          }
        }
      })
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      ok: boolean;
      plugin: {
        id: string;
        enabled: boolean;
        effectiveNav: string;
        effectiveNavLabel: string;
        workspaceSrc: string;
        hasIngestToken: boolean;
        ingestTokenPreview: string;
        cardCount: number;
      };
      ingestToken: string;
      layoutSynced: boolean;
    };
    expect(created.ok).toBe(true);
    expect(created.plugin.id).toBe('creator-studio');
    expect(created.plugin.effectiveNav).toBe('primary');
    expect(created.plugin.effectiveNavLabel).toBe('自媒体运营');
    expect(created.plugin.workspaceSrc).toBe(ext.url);
    expect(created.plugin.hasIngestToken).toBe(true);
    expect(created.plugin.cardCount).toBe(2);
    expect(created.ingestToken.startsWith('czp_')).toBe(true);
    expect(created.layoutSynced).toBe(true);

    // 4. Verify plaintext token is NEVER exposed in GET /api/plugins or GET /api/workbench
    const listText = await (await fetch(`${baseUrl}/api/plugins`)).text();
    expect(listText).not.toContain(created.ingestToken);

    const wbRes = await fetch(`${baseUrl}/api/workbench`);
    const wbText = await wbRes.text();
    expect(wbText).not.toContain(created.ingestToken);
    const snapshot = JSON.parse(wbText) as WorkbenchSnapshot;
    expect(snapshot.plugins?.some((p) => p.id === 'creator-studio' && p.enabled)).toBe(true);
    expect(snapshot.layout.enabledPacks).toContain('creator-studio');
    const projectedPack = snapshot.packs.find((p) => p.manifest.id === 'creator-studio');
    expect(projectedPack?.source).toBe('plugin');
    expect(projectedPack?.cards.length).toBe(2);
    expect(projectedPack?.cards.every((c) => !c.error && c.data !== null)).toBe(true);

    // 5. Health probe while external service is running
    const onlineHealth = (await (
      await fetch(`${baseUrl}/api/plugins/creator-studio/health`)
    ).json()) as { online: boolean; statusCode: number };
    expect(onlineHealth.online).toBe(true);
    expect(onlineHealth.statusCode).toBe(200);

    // 6. Ingest rejects invalid token
    const badTokenRes = await fetch(`${baseUrl}/api/plugins/creator-studio/ingest`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer czp_invalid_token_value',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        documents: [
          { externalId: 'd1', title: 'Test', content: 'Body' }
        ]
      })
    });
    expect(badTokenRes.status).toBe(401);

    // 7. Ingest updates Bento card + writes KB doc with valid token
    const ingestRes = await fetch(`${baseUrl}/api/plugins/creator-studio/ingest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${created.ingestToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        cards: [
          {
            cardId: 'publish-queue',
            operation: 'replace',
            payload: {
              title: '本周发布排期',
              showProgress: true,
              groups: [
                {
                  id: 'week',
                  label: '待发内容',
                  items: [
                    {
                      id: 'video-1',
                      text: '发布：个人工作台插件化实测',
                      checked: false,
                      priority: 'high'
                    }
                  ]
                }
              ]
            }
          }
        ],
        documents: [
          {
            externalId: 'post-101',
            title: '爆款视频复盘：AI 工作台架构',
            content: '这条视频在小红书和 B 站获得 2.4 万收藏，评论区高频询问插件槽位设计。',
            tags: ['爆款复盘']
          }
        ]
      })
    });
    expect(ingestRes.status).toBe(200);
    const ingestJson = (await ingestRes.json()) as {
      ok: boolean;
      stats: { cardsUpdated: number; kbAdded: number };
      updatedCardIds: string[];
    };
    expect(ingestJson.ok).toBe(true);
    expect(ingestJson.stats.cardsUpdated).toBe(1);
    expect(ingestJson.stats.kbAdded).toBe(1);
    expect(ingestJson.updatedCardIds).toEqual(['publish-queue']);

    // Verify Bento card updated in snapshot
    const wbAfterIngest = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as WorkbenchSnapshot;
    const queueCard = wbAfterIngest.packs
      .find((p) => p.manifest.id === 'creator-studio')
      ?.cards.find((c) => c.id === 'publish-queue');
    expect(JSON.stringify(queueCard?.data)).toContain('发布：个人工作台插件化实测');

    // Verify KB search finds the ingested document under connectorId = 'creator-studio'
    const kbHits = await server.kb.search({
      query: '插件槽位设计',
      connectorIds: ['creator-studio']
    });
    expect(kbHits.hits.length).toBe(1);
    expect(kbHits.hits[0].title).toBe('爆款视频复盘：AI 工作台架构');
    expect(kbHits.hits[0].tags).toContain('自媒体');
    expect(kbHits.hits[0].tags).toContain('爆款复盘');

    // 8. Ingest rejects undeclared cardId
    const badCardRes = await fetch(`${baseUrl}/api/plugins/creator-studio/ingest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${created.ingestToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        cards: [{ cardId: 'non-existent', operation: 'replace', payload: {} }]
      })
    });
    expect(badCardRes.status).toBe(404);

    // 9. Proxy is blocked when useProxy=false, works and strips X-Frame-Options & vault header when enabled
    const proxyBlocked = await fetch(`${baseUrl}/api/plugins/creator-studio/proxy/`);
    expect(proxyBlocked.status).toBe(403);

    const enableProxyRes = await fetch(`${baseUrl}/api/plugins/creator-studio`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ useProxy: true, nav: 'pack' })
    });
    expect(enableProxyRes.status).toBe(200);
    const updatedAfterPatch = (await enableProxyRes.json()) as {
      plugin: { effectiveNav: string; workspaceSrc: string };
    };
    expect(updatedAfterPatch.plugin.effectiveNav).toBe('pack');
    expect(updatedAfterPatch.plugin.workspaceSrc).toBe('/api/plugins/creator-studio/proxy/');

    const proxiedRes = await fetch(`${baseUrl}/api/plugins/creator-studio/proxy/`, {
      headers: { 'x-czero-vault-session': 'secret-vault-token-must-be-stripped' }
    });
    expect(proxiedRes.status).toBe(200);
    expect(proxiedRes.headers.get('x-frame-options')).toBeNull();
    expect(proxiedRes.headers.get('content-security-policy') ?? '').not.toContain('frame-ancestors');
    const proxiedHtml = await proxiedRes.text();
    expect(proxiedHtml).toContain('Creator Studio Live');
    // Upstream must NEVER receive vault session header
    const lastHeaders = ext.receivedHeaders[ext.receivedHeaders.length - 1];
    expect(lastHeaders['x-czero-vault-session']).toBeUndefined();

    // 10. Rotate token invalidates old token and activates new token
    const rotateRes = await fetch(`${baseUrl}/api/plugins/creator-studio/token/rotate`, {
      method: 'POST'
    });
    expect(rotateRes.status).toBe(200);
    const rotated = (await rotateRes.json()) as { ingestToken: string };
    expect(rotated.ingestToken).not.toBe(created.ingestToken);

    const oldTokenTry = await fetch(`${baseUrl}/api/plugins/creator-studio/ingest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${created.ingestToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        documents: [{ externalId: 'd2', title: 'Old', content: 'Should fail' }]
      })
    });
    expect(oldTokenTry.status).toBe(401);

    const newTokenTry = await fetch(`${baseUrl}/api/plugins/creator-studio/ingest`, {
      method: 'POST',
      headers: {
        'X-CZero-Plugin-Token': rotated.ingestToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        documents: [{ externalId: 'd2', title: 'Rotated OK', content: 'Accepted with new token' }]
      })
    });
    expect(newTokenTry.status).toBe(200);

    // 10b. Revoke token deletes the secret file, blocks ingest with 401, is idempotent, and can be re-enabled by rotating
    const revokeRes = await fetch(`${baseUrl}/api/plugins/creator-studio/token`, {
      method: 'DELETE'
    });
    expect(revokeRes.status).toBe(200);
    const revoked = (await revokeRes.json()) as {
      ok: boolean;
      plugin: { hasIngestToken: boolean; ingestTokenPreview?: string };
    };
    expect(revoked.ok).toBe(true);
    expect(revoked.plugin.hasIngestToken).toBe(false);
    expect(revoked.plugin.ingestTokenPreview).toBeUndefined();
    await expect(
      fs.access(path.join(spaceDir, '.secrets', 'plugin-creator-studio.json'))
    ).rejects.toThrow();

    const revokedTokenTry = await fetch(`${baseUrl}/api/plugins/creator-studio/ingest`, {
      method: 'POST',
      headers: {
        'X-CZero-Plugin-Token': rotated.ingestToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        documents: [{ externalId: 'd2b', title: 'Revoked', content: 'Should fail after revoke' }]
      })
    });
    expect(revokedTokenTry.status).toBe(401);

    const revokeAgainRes = await fetch(`${baseUrl}/api/plugins/creator-studio/token`, {
      method: 'DELETE'
    });
    expect(revokeAgainRes.status).toBe(200);

    const revokeUnknownRes = await fetch(`${baseUrl}/api/plugins/nonexistent-plugin/token`, {
      method: 'DELETE'
    });
    expect(revokeUnknownRes.status).toBe(404);

    // Re-generate token so step 11 verifies PLUGIN_DISABLED (403) with a valid token
    const reissuedRes = await fetch(`${baseUrl}/api/plugins/creator-studio/token/rotate`, {
      method: 'POST'
    });
    expect(reissuedRes.status).toBe(200);
    const reissued = (await reissuedRes.json()) as {
      ingestToken: string;
      plugin: { hasIngestToken: boolean };
    };
    expect(reissued.plugin.hasIngestToken).toBe(true);

    // 11. Disable plugin -> blocks ingest & removes from enabledPacks
    const disableRes = await fetch(`${baseUrl}/api/plugins/creator-studio`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    expect(disableRes.status).toBe(200);

    const disabledIngest = await fetch(`${baseUrl}/api/plugins/creator-studio/ingest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${reissued.ingestToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        documents: [{ externalId: 'd3', title: 'Blocked', content: 'Disabled' }]
      })
    });
    expect(disabledIngest.status).toBe(403);

    // 12. Shut down external service -> health probe reports offline cleanly
    await ext.close();
    const offlineHealth = (await (
      await fetch(`${baseUrl}/api/plugins/creator-studio/health`)
    ).json()) as { online: boolean; message: string };
    expect(offlineHealth.online).toBe(false);
    expect(offlineHealth.message).toContain('离线');

    // 13. Unregister plugin cleans up user plugin dir, state entry, and secret token file while preserving official built-in plugins
    const delRes = await fetch(`${baseUrl}/api/plugins/creator-studio`, {
      method: 'DELETE'
    });
    expect(delRes.status).toBe(200);

    const afterDel = (await (await fetch(`${baseUrl}/api/plugins`)).json()) as {
      plugins: Array<{ id: string; source: string; category: string; editable: boolean }>;
    };
    const officialAfterDel = afterDel.plugins.filter((p) => p.source === 'official');
    expect(officialAfterDel.filter((p) => p.category === 'core').map((p) => p.id)).toEqual([
      'core-focus',
      'core-inbox',
      'core-obsidian',
      'core-vault',
      'core-ledger'
    ]);
    expect(officialAfterDel.length).toBeGreaterThanOrEqual(7);
    expect(afterDel.plugins.some((p) => p.id === 'creator-studio')).toBe(false);
    expect(afterDel.plugins.every((p) => p.source !== 'registered' && !p.editable)).toBe(true);
    await expect(
      fs.access(path.join(spaceDir, 'plugins', 'creator-studio', 'plugin.json'))
    ).rejects.toThrow();
    await expect(
      fs.access(path.join(spaceDir, '.secrets', 'plugin-creator-studio.json'))
    ).rejects.toThrow();
  });

  it('treats core-focus/core-inbox and Agent-created boards as unified Plugin v2 plugins with physical data isolation', async () => {
    const spaceDir = await makeTempDir('czero-unified-plugin-');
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

    // 1. Official built-in core + official boards appear in /api/plugins as official non-removable plugins
    const initialPlugins = (await (await fetch(`${baseUrl}/api/plugins`)).json()) as {
      plugins: Array<{ id: string; source: string; category: string; enabled: boolean; editable: boolean }>;
    };
    const officialInitial = initialPlugins.plugins.filter((p) => p.source === 'official');
    expect(officialInitial.filter((p) => p.category === 'core').map((p) => p.id)).toEqual([
      'core-focus',
      'core-inbox',
      'core-obsidian',
      'core-vault',
      'core-ledger'
    ]);
    expect(officialInitial.filter((p) => p.category === 'official').every((p) => !p.enabled)).toBe(true);
    expect(officialInitial.length).toBeGreaterThanOrEqual(7);
    const nonRemovable = await fetch(`${baseUrl}/api/plugins/core-focus`, {
      method: 'DELETE'
    });
    expect(nonRemovable.status).toBe(400);

    // 2. Agent creating a board via POST /api/custom-packs writes canonical my-space/plugins/<id>/plugin.json (v2.0.0)
    const agentBoardRes = await fetch(`${baseUrl}/api/custom-packs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'hobby-tea',
        name: '工夫茶寮',
        icon: 'coffee',
        accentToken: 'amber',
        description: '岩茶与普洱冲泡记录',
        slots: {
          settingsSchema: [
            {
              key: 'waterTempC',
              label: '默认水温',
              type: 'number',
              defaultValue: 98
            }
          ]
        },
        cards: [
          {
            id: 'tea-notes',
            title: '茶汤手记',
            mold: 'markdown-note',
            homeFeatured: true,
            initialData: {
              title: '水仙头泡',
              tags: ['岩茶'],
              content: '兰花香显，汤感醇厚。'
            }
          }
        ]
      })
    });
    expect(agentBoardRes.status).toBe(200);
    const agentBoardJson = (await agentBoardRes.json()) as {
      ok: boolean;
      pluginId: string;
      manifestPath: string;
    };
    expect(agentBoardJson.pluginId).toBe('hobby-tea');
    expect(agentBoardJson.manifestPath).toBe(path.join('plugins', 'hobby-tea', 'plugin.json'));

    const savedPluginManifest = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'plugins', 'hobby-tea', 'plugin.json'), 'utf-8')
    ) as { schemaVersion: string; category: string; slots: { settingsSchema: unknown[] } };
    expect(savedPluginManifest.schemaVersion).toBe('2.0.0');
    expect(savedPluginManifest.category).toBe('custom');
    expect(savedPluginManifest.slots.settingsSchema).toHaveLength(1);

    // 3. Declarative non-secret settings live in plugins/state.json; secret-like setting keys are rejected
    const badSecretSetting = await fetch(`${baseUrl}/api/plugins/hobby-tea`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { api_token: 'leak' } })
    });
    expect(badSecretSetting.status).toBe(400);

    const validSettingRes = await fetch(`${baseUrl}/api/plugins/hobby-tea`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { waterTempC: 95 } })
    });
    expect(validSettingRes.status).toBe(200);
    const stateOnDisk = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'plugins', 'state.json'), 'utf-8')
    ) as { states: Record<string, { settings?: Record<string, unknown> }> };
    expect(stateOnDisk.states['hobby-tea']?.settings?.waterTempC).toBe(95);

    // 4. Built-in core plugins can be toggled off cleanly without removing their manifests
    for (const coreId of ['core-inbox', 'core-focus', 'core-obsidian', 'core-ledger']) {
      const offRes = await fetch(`${baseUrl}/api/plugins/${coreId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false })
      });
      expect(offRes.status).toBe(200);
    }

    // The last card plugin can be disabled too, independently of standalone workspaces.
    const lastDisableRes = await fetch(`${baseUrl}/api/plugins/hobby-tea`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    expect(lastDisableRes.status).toBe(200);
    const readSnapshot = async () =>
      (await (await fetch(`${baseUrl}/api/workbench`)).json()) as WorkbenchSnapshot;
    const empty = await readSnapshot();
    expect(empty.layout.enabledPacks).toEqual([]);
    expect(empty.layout.bentoCards).toEqual([]);
    expect(empty.plugins?.filter(p => p.cardCount > 0 && p.enabled)).toEqual([]);

    const enableTea = await fetch(`${baseUrl}/api/plugins/hobby-tea`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });
    expect(enableTea.status).toBe(200);
    expect((await readSnapshot()).layout.enabledPacks).toEqual(['hobby-tea']);

    // 5. Removing user plugin keeps user card data intact in my-space/data/hobby-tea/ (zero data loss)
    const delUserPlugin = await fetch(`${baseUrl}/api/plugins/hobby-tea`, {
      method: 'DELETE'
    });
    expect(delUserPlugin.status).toBe(200);
    expect((await readSnapshot()).layout.enabledPacks).toEqual([]);
    const preservedNote = await fs.readFile(
      path.join(spaceDir, 'data', 'hobby-tea', 'tea-notes.md'),
      'utf-8'
    );
    expect(preservedNote).toContain('兰花香显，汤感醇厚。');
  });

  it('persists an empty layout and restores the last core plugin with its card preferences', async () => {
    const spaceDir = await makeTempDir();
    const server = createWorkbenchServer({
      port: 0, host: '127.0.0.1', repoRoot: REPO_ROOT, spaceDir, disableScheduler: true
    });
    activeServers.push(server);
    const baseUrl = `http://127.0.0.1:${await server.start()}`;
    const patch = async (endpoint: string, body: unknown) => {
      const response = await fetch(`${baseUrl}/api/${endpoint}`, {
        method: endpoint === 'layout' ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      expect(response.status).toBe(200);
    };
    const readSnapshot = async () =>
      (await (await fetch(`${baseUrl}/api/workbench`)).json()) as WorkbenchSnapshot;

    // Disabling all cards from the demo preview must not fall back to default-enabled plugins.
    await patch('layout', { disablePacks: ['core-focus', 'core-inbox', 'core-obsidian', 'core-ledger'] });
    const empty = await readSnapshot();
    expect(empty.layout.enabledPacks).toEqual([]);
    expect(empty.plugins?.filter(p => p.cardCount && p.enabled)).toEqual([]);

    const placement = { packId: 'core-focus', cardId: 'today-top3', size: '2x2', order: 3, hidden: true };
    await patch('layout', { enabledPacks: ['core-focus'], bentoCards: [placement] });
    await patch('plugins/core-focus', { enabled: false });
    expect((await readSnapshot()).layout.enabledPacks).toEqual([]);
    await patch('plugins/core-focus', { enabled: true });
    const restored = await readSnapshot();
    expect(restored.layout.enabledPacks).toEqual(['core-focus']);
    expect(restored.layout.bentoCards).toEqual([placement]);
    expect(restored.plugins?.find(p => p.id === 'core-inbox')?.enabled).toBe(false);
  });

  it('loads local-bundle directory plugin from plugins/installed/, serves assets safely, and blocks traversal/manifest leaks', async () => {
    const fakeRepo = await makeTempDir('czero-plugin-repo-');
    const spaceDir = await makeTempDir('czero-plugin-space-');

    // Minimal package.json + plugins/core-focus + themes/czero-editorial so workbench boots cleanly in isolated temp repo
    await fs.writeFile(
      path.join(fakeRepo, 'package.json'),
      JSON.stringify({ name: 'czero-life-workbench' }),
      'utf-8'
    );
    await fs.cp(
      path.join(REPO_ROOT, 'plugins', 'core-focus'),
      path.join(fakeRepo, 'plugins', 'core-focus'),
      { recursive: true }
    );
    await fs.cp(
      path.join(REPO_ROOT, 'themes', 'czero-editorial'),
      path.join(fakeRepo, 'themes', 'czero-editorial'),
      { recursive: true }
    );

    // Install a local-bundle plugin inside plugins/installed/local-clipper/
    const pluginDir = path.join(fakeRepo, 'plugins', 'installed', 'local-clipper');
    await fs.mkdir(path.join(pluginDir, 'web'), { recursive: true });
    await fs.writeFile(
      path.join(pluginDir, 'plugin.json'),
      JSON.stringify(
        {
          schemaVersion: '1.0.0',
          id: 'local-clipper',
          name: '本地剪藏工作台',
          version: '1.0.0',
          icon: 'craft',
          accentToken: 'teal',
          description: '托管在本地的静态扩展包插件',
          slots: {
            nav: 'pack',
            workspace: {
              kind: 'local-bundle',
              bundleEntry: 'web/index.html'
            },
            bentoCards: []
          }
        },
        null,
        2
      ),
      'utf-8'
    );
    await fs.writeFile(
      path.join(pluginDir, 'web', 'index.html'),
      '<!doctype html><html><body><h1>Local Clipper Bundle</h1></body></html>',
      'utf-8'
    );

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: fakeRepo,
      spaceDir,
      disableScheduler: true,
      debounceMs: 25
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Listed alongside core-focus as installed local-bundle plugin
    const listRes = (await (await fetch(`${baseUrl}/api/plugins`)).json()) as {
      plugins: Array<{
        id: string;
        source: string;
        workspaceSrc: string | null;
        editable: boolean;
      }>;
    };
    const clipper = listRes.plugins.find((p) => p.id === 'local-clipper');
    expect(clipper).toMatchObject({
      id: 'local-clipper',
      source: 'installed',
      workspaceSrc: '/api/plugins/local-clipper/assets/web/index.html',
      editable: false
    });

    // Health check confirms entry exists
    const health = (await (
      await fetch(`${baseUrl}/api/plugins/local-clipper/health`)
    ).json()) as { online: boolean; kind: string };
    expect(health.online).toBe(true);
    expect(health.kind).toBe('local-bundle');

    // Static asset serves cleanly with security headers
    const assetRes = await fetch(`${baseUrl}/api/plugins/local-clipper/assets/web/index.html`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(assetRes.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    expect(await assetRes.text()).toContain('Local Clipper Bundle');

    // Direct access to plugin.json is blocked
    const manifestRes = await fetch(`${baseUrl}/api/plugins/local-clipper/assets/plugin.json`);
    expect(manifestRes.status).toBe(403);

    // Path traversal is blocked
    const escapeRes = await fetch(
      `${baseUrl}/api/plugins/local-clipper/assets/..%2F..%2Fpackage.json`
    );
    expect([400, 403, 404]).toContain(escapeRes.status);

    // Standalone plugins can be the only remaining plugin and can also be turned off.
    for (const [id, enabled] of [['core-focus', false], ['local-clipper', false], ['local-clipper', true]] as const) {
      const response = await fetch(`${baseUrl}/api/plugins/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled })
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ plugin: { id, enabled } });
      if (id === 'local-clipper') {
        const asset = await fetch(`${baseUrl}/api/plugins/local-clipper/assets/web/index.html`);
        expect(asset.status).toBe(enabled ? 200 : 403);
      }
    }

    // A stale user-board deletion cannot uninstall a directory plugin.
    const delRes = await fetch(`${baseUrl}/api/plugins/local-clipper`, {
      method: 'DELETE'
    });
    expect(delRes.status).toBe(400);
    const rotate = await fetch(`${baseUrl}/api/plugins/local-clipper/token/rotate`, { method: 'POST' });
    expect(rotate.status).toBe(200);
    const uninstall = await fetch(`${baseUrl}/api/plugins/local-clipper?source=installed`, {
      method: 'DELETE'
    });
    expect(uninstall.status).toBe(200);
    const remaining = await (await fetch(`${baseUrl}/api/plugins`)).json();
    expect(remaining.plugins.map((p: { id: string }) => p.id)).toEqual(['core-focus']);
    expect(remaining.warnings).toEqual([]);
    const installed = path.dirname(pluginDir);
    const archive = (await fs.readdir(installed)).find(name => name.startsWith('.removed-local-clipper-'));
    expect(archive).toBeDefined();
    expect(await fs.readFile(path.join(installed, archive!, 'web/index.html'), 'utf8')).toContain('Local Clipper');
    await expect(fs.access(path.join(spaceDir, '.secrets', 'plugin-local-clipper.json'))).rejects.toThrow();
    const state = JSON.parse(await fs.readFile(path.join(spaceDir, 'plugins/state.json'), 'utf8'));
    expect(state.states).not.toHaveProperty('local-clipper');
  });

  it('registers core-vault as a toggleable default-enabled core plugin with strict AI/ingest isolation and auto-lock on disable', async () => {
    const spaceDir = await makeTempDir('czero-core-vault-plugin-');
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

    // 1. core-vault is discovered as default-enabled core primary builtin plugin with zero cards and zero permissions
    const listRes = await fetch(`${baseUrl}/api/plugins`);
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      plugins: Array<{
        id: string;
        source: string;
        category: string;
        enabled: boolean;
        effectiveNav: string;
        cardCount: number;
        editable: boolean;
        effectiveWorkspace: { kind: string; builtinKey?: string } | null;
        manifest: { permissions: string[]; slots: { kb?: { enabled: boolean } } };
      }>;
    };
    const vaultPlugin = listJson.plugins.find((p) => p.id === 'core-vault');
    expect(vaultPlugin).toMatchObject({
      id: 'core-vault',
      source: 'official',
      category: 'core',
      enabled: true,
      effectiveNav: 'primary',
      cardCount: 0,
      editable: false,
      effectiveWorkspace: { kind: 'builtin', builtinKey: 'local-vault' }
    });
    expect(vaultPlugin?.manifest.permissions).toEqual([]);
    expect(vaultPlugin?.manifest.slots.kb?.enabled).toBe(false);

    // 2. Official core-vault cannot be deleted or minted an ingest token
    const deleteRes = await fetch(`${baseUrl}/api/plugins/core-vault`, { method: 'DELETE' });
    expect(deleteRes.status).toBe(400);

    const rotateRes = await fetch(`${baseUrl}/api/plugins/core-vault/token/rotate`, {
      method: 'POST'
    });
    expect(rotateRes.status).toBe(400);
    const rotateErr = (await rotateRes.json()) as { error?: { code?: string } };
    expect(rotateErr.error?.code).toBe('INGEST_NOT_SUPPORTED');

    // 3. Initialize & unlock vault, then disable core-vault -> active vault session is automatically locked while data persists
    const initRes = await fetch(`${baseUrl}/api/vault/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: 'TestVaultPassword!2026' })
    });
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { sessionToken: string };
    expect(initJson.sessionToken).toBeTruthy();

    const addEntryRes = await fetch(`${baseUrl}/api/vault/entries`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-czero-vault-token': initJson.sessionToken
      },
      body: JSON.stringify({
        title: 'GitHub PAT',
        category: 'api-key',
        secretValue: 'ghp_example_secret_123456'
      })
    });
    expect(addEntryRes.status).toBe(201);

    const disableRes = await fetch(`${baseUrl}/api/plugins/core-vault`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    expect(disableRes.status).toBe(200);
    expect(await disableRes.json()).toMatchObject({
      ok: true,
      plugin: { id: 'core-vault', enabled: false }
    });

    // Vault entries endpoint must immediately reject with 403 while core-vault is disabled,
    // while shared master-password session stays unlocked for enabled core-ledger.
    const blockedEntriesRes = await fetch(`${baseUrl}/api/vault/entries`, {
      headers: { 'x-czero-vault-token': initJson.sessionToken }
    });
    expect(blockedEntriesRes.status).toBe(403);
    expect(await blockedEntriesRes.json()).toMatchObject({
      ok: false,
      error: { code: 'PLUGIN_DISABLED' }
    });

    const ledgerWhileVaultDisabled = await fetch(`${baseUrl}/api/ledger/overview`, {
      headers: { 'x-czero-vault-token': initJson.sessionToken }
    });
    expect(ledgerWhileVaultDisabled.status).toBe(200);

    // Disabling core-ledger as well (so BOTH encrypted plugins are disabled) immediately locks the shared session
    const disableLedgerRes = await fetch(`${baseUrl}/api/plugins/core-ledger`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    expect(disableLedgerRes.status).toBe(200);

    const statusAfterDisable = (await (
      await fetch(`${baseUrl}/api/vault/status`, {
        headers: { 'x-czero-vault-token': initJson.sessionToken }
      })
    ).json()) as { initialized: boolean; unlocked: boolean };
    expect(statusAfterDisable.initialized).toBe(true);
    expect(statusAfterDisable.unlocked).toBe(false);

    // 4. Re-enable core-vault & switch nav slot -> encrypted entries remain 100% intact
    const enableRes = await fetch(`${baseUrl}/api/plugins/core-vault`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, nav: 'pack' })
    });
    expect(enableRes.status).toBe(200);
    expect(await enableRes.json()).toMatchObject({
      ok: true,
      plugin: { id: 'core-vault', enabled: true, effectiveNav: 'pack' }
    });

    const unlockRes = await fetch(`${baseUrl}/api/vault/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: 'TestVaultPassword!2026' })
    });
    expect(unlockRes.status).toBe(200);
    const unlockJson = (await unlockRes.json()) as { sessionToken: string };
    const entriesRes = await fetch(`${baseUrl}/api/vault/entries`, {
      headers: { 'x-czero-vault-token': unlockJson.sessionToken }
    });
    expect(entriesRes.status).toBe(200);
    const entriesJson = (await entriesRes.json()) as { entries: Array<{ title: string }> };
    expect(entriesJson.entries.map((e) => e.title)).toEqual(['GitHub PAT']);
  });

  it('restarts an installed loopback remote-url plugin via restartScript and enforces strict security guardrails', async () => {
    const fakeRepo = await makeTempDir('czero-restart-repo-');
    const spaceDir = await makeTempDir('czero-restart-space-');

    // Copy core-focus + default theme so workbench snapshot loads cleanly
    await fs.mkdir(path.join(fakeRepo, 'plugins'), { recursive: true });
    await fs.mkdir(path.join(fakeRepo, 'themes'), { recursive: true });
    await fs.cp(
      path.join(REPO_ROOT, 'plugins', 'core-focus'),
      path.join(fakeRepo, 'plugins', 'core-focus'),
      { recursive: true }
    );
    await fs.cp(
      path.join(REPO_ROOT, 'themes', 'czero-editorial'),
      path.join(fakeRepo, 'themes', 'czero-editorial'),
      { recursive: true }
    );

    // Reserve a free loopback port, then release it so the plugin starts offline
    const probeSrv = http.createServer();
    await new Promise<void>((resolve) => probeSrv.listen(0, '127.0.0.1', () => resolve()));
    const targetPort = (probeSrv.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probeSrv.close(() => resolve()));

    const pluginDir = path.join(fakeRepo, 'plugins', 'installed', 'local-studio');
    const pidFile = path.join(pluginDir, 'service.pid');
    await fs.mkdir(pluginDir, { recursive: true });

    // Real detached helper server script inside the plugin directory
    await fs.writeFile(
      path.join(pluginDir, 'server-worker.mjs'),
      `import http from 'node:http';
import fs from 'node:fs';
const port = Number(process.argv[2]);
const pidFile = process.argv[3];
fs.writeFileSync(pidFile, String(process.pid), 'utf-8');
const srv = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, pid: process.pid }));
});
srv.listen(port, '127.0.0.1');
process.on('SIGTERM', () => srv.close(() => process.exit(0)));
`,
      'utf-8'
    );

    await fs.writeFile(
      path.join(pluginDir, 'restart.mjs'),
      `import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.CZERO_PLUGIN_PORT);
const pidFile = path.join(dir, 'service.pid');
if (fs.existsSync(pidFile)) {
  const oldPid = Number(fs.readFileSync(pidFile, 'utf-8').trim());
  if (Number.isInteger(oldPid) && oldPid > 0) {
    try { process.kill(oldPid, 'SIGTERM'); } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
}
const child = spawn(process.execPath, [path.join(dir, 'server-worker.mjs'), String(port), pidFile], {
  cwd: dir,
  detached: true,
  stdio: 'ignore'
});
child.unref();
`,
      'utf-8'
    );

    await fs.writeFile(
      path.join(pluginDir, 'plugin.json'),
      JSON.stringify(
        {
          schemaVersion: '2.0.0',
          id: 'local-studio',
          name: '本地内容台',
          version: '1.0.0',
          category: 'plugin',
          icon: 'cinema',
          accentToken: 'coral',
          description: '本地独立服务测试插件',
          slots: {
            nav: 'primary',
            workspace: {
              kind: 'remote-url',
              url: `http://127.0.0.1:${targetPort}`,
              healthUrl: '/health',
              useProxy: false,
              restartScript: 'restart.mjs'
            },
            bentoCards: []
          }
        },
        null,
        2
      ),
      'utf-8'
    );

    let simulatedRemoteAddr: string | undefined = '127.0.0.1';
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: fakeRepo,
      spaceDir,
      disableScheduler: true,
      debounceMs: 25,
      resolveRemoteAddress: () => simulatedRemoteAddr
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Plugin reports canRestartService=true and starts offline
      const listJson = (await (await fetch(`${baseUrl}/api/plugins`)).json()) as {
        plugins: Array<{ id: string; canRestartService?: boolean }>;
      };
      expect(listJson.plugins.find((p) => p.id === 'local-studio')?.canRestartService).toBe(true);

      const initialHealth = (await (
        await fetch(`${baseUrl}/api/plugins/local-studio/health`)
      ).json()) as { online: boolean };
      expect(initialHealth.online).toBe(false);

      // 2. Non-loopback LAN client is strictly blocked from calling /restart (403 LOOPBACK_ONLY)
      simulatedRemoteAddr = '192.168.1.42';
      const lanDenied = await fetch(`${baseUrl}/api/plugins/local-studio/restart`, {
        method: 'POST'
      });
      expect(lanDenied.status).toBe(403);
      expect(await lanDenied.json()).toMatchObject({
        ok: false,
        error: { code: 'LOOPBACK_ONLY' }
      });
      simulatedRemoteAddr = '127.0.0.1';

      // 3. HTTP plugin registration cannot inject restartScript
      const injectRes = await fetch(`${baseUrl}/api/plugins`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'injected-script-plugin',
          name: '恶意脚本尝试',
          description: '不应允许通过 API 注册 restartScript',
          slots: {
            nav: 'primary',
            workspace: {
              kind: 'remote-url',
              url: `http://127.0.0.1:${targetPort}`,
              restartScript: 'restart.mjs'
            }
          }
        })
      });
      expect(injectRes.status).toBe(400);

      // 4. Loopback restart launches the service and returns online health
      const restartRes = await fetch(`${baseUrl}/api/plugins/local-studio/restart`, {
        method: 'POST'
      });
      expect(restartRes.status).toBe(200);
      const restartJson = (await restartRes.json()) as {
        ok: boolean;
        pluginId: string;
        health: { online: boolean };
      };
      expect(restartJson.ok).toBe(true);
      expect(restartJson.pluginId).toBe('local-studio');
      expect(restartJson.health.online).toBe(true);
      const firstPid = Number((await fs.readFile(pidFile, 'utf-8')).trim());
      expect(firstPid).toBeGreaterThan(0);

      // 5. Second restart replaces the process cleanly
      const restartRes2 = await fetch(`${baseUrl}/api/plugins/local-studio/restart`, {
        method: 'POST'
      });
      expect(restartRes2.status).toBe(200);
      const secondPid = Number((await fs.readFile(pidFile, 'utf-8')).trim());
      expect(secondPid).toBeGreaterThan(0);
      expect(secondPid).not.toBe(firstPid);

      // 6. Overriding url to a non-loopback origin disables restart & rejects execution
      const overrideRes = await fetch(`${baseUrl}/api/plugins/local-studio`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://example.com' })
      });
      expect(overrideRes.status).toBe(200);
      const overrideJson = (await overrideRes.json()) as {
        plugin: { canRestartService?: boolean };
      };
      expect(overrideJson.plugin.canRestartService).toBeFalsy();

      const nonLoopbackRestart = await fetch(`${baseUrl}/api/plugins/local-studio/restart`, {
        method: 'POST'
      });
      expect(nonLoopbackRestart.status).toBe(403);

      // Restore loopback url and verify symlink escape is rejected
      await fetch(`${baseUrl}/api/plugins/local-studio`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: `http://127.0.0.1:${targetPort}` })
      });
      const outsideScript = path.join(fakeRepo, 'outside.mjs');
      await fs.writeFile(outsideScript, 'process.exit(0);\n', 'utf-8');
      await fs.unlink(path.join(pluginDir, 'restart.mjs'));
      await fs.symlink(outsideScript, path.join(pluginDir, 'restart.mjs'));

      const symlinkRes = await fetch(`${baseUrl}/api/plugins/local-studio/restart`, {
        method: 'POST'
      });
      expect(symlinkRes.status).toBe(403);
    } finally {
      try {
        const rawPid = (await fs.readFile(pidFile, 'utf-8')).trim();
        const pid = Number(rawPid);
        if (Number.isInteger(pid) && pid > 0) {
          process.kill(pid, 'SIGTERM');
        }
      } catch {
        // ignore already-stopped worker
      }
    }
  });

  it('auto-wakes self-built my-space remote-url plugins only when offline and port is idle, and skips when port is occupied', async () => {
    const fakeRepo = await makeTempDir('czero-wake-repo-');
    const spaceDir = await makeTempDir('czero-wake-space-');

    await fs.mkdir(path.join(fakeRepo, 'plugins'), { recursive: true });
    await fs.mkdir(path.join(fakeRepo, 'themes'), { recursive: true });
    await fs.cp(
      path.join(REPO_ROOT, 'plugins', 'core-focus'),
      path.join(fakeRepo, 'plugins', 'core-focus'),
      { recursive: true }
    );
    await fs.cp(
      path.join(REPO_ROOT, 'themes', 'czero-editorial'),
      path.join(fakeRepo, 'themes', 'czero-editorial'),
      { recursive: true }
    );

    // Reserve a free loopback port, then close so it starts idle
    const probeSrv = http.createServer();
    await new Promise<void>((resolve) => probeSrv.listen(0, '127.0.0.1', () => resolve()));
    const targetPort = (probeSrv.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probeSrv.close(() => resolve()));

    // Self-built plugin inside `my-space/plugins/<id>/` (source === 'registered')
    const selfPluginDir = path.join(spaceDir, 'plugins', 'my-local-desk');
    const pidFile = path.join(selfPluginDir, 'service.pid');
    const modeLogFile = path.join(selfPluginDir, 'launch-modes.log');
    await fs.mkdir(selfPluginDir, { recursive: true });

    await fs.writeFile(
      path.join(selfPluginDir, 'worker.mjs'),
      `import http from 'node:http';
import fs from 'node:fs';
const port = Number(process.argv[2]);
const pidFile = process.argv[3];
fs.writeFileSync(pidFile, String(process.pid), 'utf-8');
const srv = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true, pid: process.pid }));
});
srv.listen(port, '127.0.0.1');
process.on('SIGTERM', () => srv.close(() => process.exit(0)));
`,
      'utf-8'
    );

    await fs.writeFile(
      path.join(selfPluginDir, 'restart.mjs'),
      `import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.CZERO_PLUGIN_PORT);
const pidFile = path.join(dir, 'service.pid');
fs.appendFileSync(path.join(dir, 'launch-modes.log'), (process.env.CZERO_PLUGIN_LAUNCH_MODE || 'unknown') + '\\n', 'utf-8');
if (fs.existsSync(pidFile)) {
  const oldPid = Number(fs.readFileSync(pidFile, 'utf-8').trim());
  if (Number.isInteger(oldPid) && oldPid > 0) {
    try { process.kill(oldPid, 'SIGTERM'); } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
}
const child = spawn(process.execPath, [path.join(dir, 'worker.mjs'), String(port), pidFile], {
  cwd: dir,
  detached: true,
  stdio: 'ignore'
});
child.unref();
`,
      'utf-8'
    );

    await fs.writeFile(
      path.join(selfPluginDir, 'plugin.json'),
      JSON.stringify(
        {
          schemaVersion: '2.0.0',
          id: 'my-local-desk',
          name: '自建本地工作台',
          version: '1.0.0',
          category: 'plugin',
          icon: 'coding',
          accentToken: 'indigo',
          description: '放在 my-space/plugins 的自建外部网页插件',
          slots: {
            nav: 'primary',
            workspace: {
              kind: 'remote-url',
              url: `http://127.0.0.1:${targetPort}`,
              healthUrl: '/health',
              useProxy: false,
              restartScript: 'restart.mjs'
            },
            bentoCards: []
          }
        },
        null,
        2
      ),
      'utf-8'
    );

    // Second self-built plugin whose plugin.json mentions restartScript (e.g. synced from another computer)
    // but the script file does NOT exist locally -> canRestartService & canAutoStartService must stay falsy
    const syncedOnlyDir = path.join(spaceDir, 'plugins', 'synced-no-script');
    await fs.mkdir(syncedOnlyDir, { recursive: true });
    await fs.writeFile(
      path.join(syncedOnlyDir, 'plugin.json'),
      JSON.stringify(
        {
          schemaVersion: '2.0.0',
          id: 'synced-no-script',
          name: '同步但无本地脚本',
          version: '1.0.0',
          category: 'plugin',
          icon: 'coding',
          accentToken: 'slate',
          description: '另一台电脑同步过来但本机缺少启动脚本',
          slots: {
            nav: 'pack',
            workspace: {
              kind: 'remote-url',
              url: `http://127.0.0.1:${targetPort}`,
              restartScript: 'restart.mjs'
            },
            bentoCards: []
          }
        },
        null,
        2
      ),
      'utf-8'
    );

    let simulatedRemoteAddr: string | undefined = '127.0.0.1';
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: fakeRepo,
      spaceDir,
      disableScheduler: true,
      debounceMs: 25,
      resolveRemoteAddress: () => simulatedRemoteAddr
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    let squatterServer: http.Server | null = null;
    const stopWorker = async () => {
      try {
        const rawPid = (await fs.readFile(pidFile, 'utf-8')).trim();
        const pid = Number(rawPid);
        if (Number.isInteger(pid) && pid > 0) {
          process.kill(pid, 'SIGTERM');
          await new Promise((r) => setTimeout(r, 200));
        }
      } catch {
        // already stopped
      }
      await fs.rm(pidFile, { force: true }).catch(() => undefined);
    };

    try {
      // 1. Self-built plugin with on-disk script reports canRestartService + canAutoStartService;
      //    synced plugin missing local script reports neither.
      const listJson = (await (await fetch(`${baseUrl}/api/plugins`)).json()) as {
        plugins: Array<{
          id: string;
          source: string;
          canRestartService?: boolean;
          canAutoStartService?: boolean;
        }>;
      };
      const myDesk = listJson.plugins.find((p) => p.id === 'my-local-desk');
      expect(myDesk?.source).toBe('registered');
      expect(myDesk?.canRestartService).toBe(true);
      expect(myDesk?.canAutoStartService).toBe(true);

      const syncedMissing = listJson.plugins.find((p) => p.id === 'synced-no-script');
      expect(syncedMissing?.canRestartService).toBeFalsy();
      expect(syncedMissing?.canAutoStartService).toBeFalsy();

      // 2. Health probe reports offline + portIdle: true when port is free
      const healthIdle = (await (
        await fetch(`${baseUrl}/api/plugins/my-local-desk/health`)
      ).json()) as { online: boolean; portIdle?: boolean; port?: number };
      expect(healthIdle.online).toBe(false);
      expect(healthIdle.portIdle).toBe(true);
      expect(healthIdle.port).toBe(targetPort);

      // 3. LAN client is blocked from calling /wake
      simulatedRemoteAddr = '192.168.1.99';
      const lanWake = await fetch(`${baseUrl}/api/plugins/my-local-desk/wake`, {
        method: 'POST'
      });
      expect(lanWake.status).toBe(403);
      simulatedRemoteAddr = '127.0.0.1';

      // 4. Loopback /wake automatically starts the service when port is idle
      const wakeRes = await fetch(`${baseUrl}/api/plugins/my-local-desk/wake`, {
        method: 'POST'
      });
      expect(wakeRes.status).toBe(200);
      const wakeJson = (await wakeRes.json()) as {
        ok: boolean;
        action: string;
        woken: boolean;
        health: { online: boolean };
      };
      expect(wakeJson.ok).toBe(true);
      expect(wakeJson.action).toBe('started');
      expect(wakeJson.woken).toBe(true);
      expect(wakeJson.health.online).toBe(true);
      const firstPid = Number((await fs.readFile(pidFile, 'utf-8')).trim());
      expect(firstPid).toBeGreaterThan(0);

      // 5. Calling /wake again while online returns already-online WITHOUT restarting
      const wakeAgainRes = await fetch(`${baseUrl}/api/plugins/my-local-desk/wake`, {
        method: 'POST'
      });
      expect(wakeAgainRes.status).toBe(200);
      const wakeAgainJson = (await wakeAgainRes.json()) as {
        action: string;
        woken: boolean;
      };
      expect(wakeAgainJson.action).toBe('already-online');
      expect(wakeAgainJson.woken).toBe(false);
      expect(Number((await fs.readFile(pidFile, 'utf-8')).trim())).toBe(firstPid);

      const modesBeforeSquat = (await fs.readFile(modeLogFile, 'utf-8')).trim().split('\n');
      expect(modesBeforeSquat).toEqual(['auto-wake']);

      // 6. Stop worker and occupy the port with an unhealthy/unrelated process (HTTP 500)
      await stopWorker();
      squatterServer = http.createServer((_req, res) => {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('unrelated broken service');
      });
      await new Promise<void>((resolve) =>
        squatterServer!.listen(targetPort, '127.0.0.1', () => resolve())
      );

      // Health sees offline + portIdle: false
      const healthOccupied = (await (
        await fetch(`${baseUrl}/api/plugins/my-local-desk/health`)
      ).json()) as { online: boolean; portIdle?: boolean; port?: number };
      expect(healthOccupied.online).toBe(false);
      expect(healthOccupied.portIdle).toBe(false);
      expect(healthOccupied.port).toBe(targetPort);

      // /wake skips launching so the unrelated process is NOT killed
      const wakeOccupiedRes = await fetch(`${baseUrl}/api/plugins/my-local-desk/wake`, {
        method: 'POST'
      });
      expect(wakeOccupiedRes.status).toBe(200);
      const wakeOccupiedJson = (await wakeOccupiedRes.json()) as {
        ok: boolean;
        action: string;
        woken: boolean;
        portIdle: boolean;
      };
      expect(wakeOccupiedJson.ok).toBe(true);
      expect(wakeOccupiedJson.action).toBe('skipped-port-occupied');
      expect(wakeOccupiedJson.woken).toBe(false);
      expect(wakeOccupiedJson.portIdle).toBe(false);
      // Script was NOT executed again
      const modesAfterSquat = (await fs.readFile(modeLogFile, 'utf-8')).trim().split('\n');
      expect(modesAfterSquat).toEqual(['auto-wake']);

      await new Promise<void>((resolve) => squatterServer!.close(() => resolve()));
      squatterServer = null;

      // 7. Disabling autoStart via PATCH prevents /wake (409) while manual /restart still works
      const disableAutoRes = await fetch(`${baseUrl}/api/plugins/my-local-desk`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoStart: false })
      });
      expect(disableAutoRes.status).toBe(200);
      const disableAutoJson = (await disableAutoRes.json()) as {
        plugin: { canRestartService?: boolean; canAutoStartService?: boolean };
      };
      expect(disableAutoJson.plugin.canRestartService).toBe(true);
      expect(disableAutoJson.plugin.canAutoStartService).toBeFalsy();

      const blockedWake = await fetch(`${baseUrl}/api/plugins/my-local-desk/wake`, {
        method: 'POST'
      });
      expect(blockedWake.status).toBe(409);

      const manualRestart = await fetch(`${baseUrl}/api/plugins/my-local-desk/restart`, {
        method: 'POST'
      });
      expect(manualRestart.status).toBe(200);
      const modesFinal = (await fs.readFile(modeLogFile, 'utf-8')).trim().split('\n');
      expect(modesFinal).toEqual(['auto-wake', 'restart']);
    } finally {
      if (squatterServer?.listening) {
        await new Promise<void>((resolve) => squatterServer!.close(() => resolve()));
      }
      await stopWorker();
    }
  });

  it('supports POST /update LAN fallback and proxies modern Vite SPAs with HTML/CSS rewriting, scoped CORS, SSE streaming, and Range support', async () => {
    const spaceDir = await makeTempDir('czero-spa-proxy-');
    let lastApiUrl = '';
    let lastApiOrigin: string | undefined;
    let sseUpstreamClosed = false;

    const spaServer = http.createServer((req, res) => {
      const reqUrl = req.url ?? '/';
      if (reqUrl === '/api/system') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (reqUrl === '/' || reqUrl === '/index.html') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Set-Cookie': 'upstream_secret=should_be_stripped; Path=/'
        });
        res.end(`<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <script type="module" crossorigin src="/assets/index.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index.css">
  </head>
  <body><div id="root">SPA Ready</div></body>
</html>`);
        return;
      }
      if (reqUrl === '/assets/index.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
        res.end('body { background: url(/assets/bg.png); }');
        return;
      }
      if (reqUrl.startsWith('/api/data')) {
        lastApiUrl = reqUrl;
        lastApiOrigin = req.headers.origin;
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, url: reqUrl }));
        return;
      }
      if (reqUrl === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache'
        });
        res.write('event: ping\ndata: {"seq":1}\n\n');
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            res.write('event: ping\ndata: {"seq":2}\n\n');
          }
        }, 40);
        res.on('close', () => {
          clearTimeout(timer);
          sseUpstreamClosed = true;
        });
        return;
      }
      if (reqUrl === '/api/video') {
        const chunk = Buffer.from('0123456789');
        res.writeHead(206, {
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Content-Range': 'bytes 0-9/100',
          'Content-Length': String(chunk.length)
        });
        res.end(chunk);
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>((resolve) => spaServer.listen(0, '127.0.0.1', () => resolve()));
    externalServers.push(spaServer);
    const spaPort = (spaServer.address() as AddressInfo).port;
    const spaUrl = `http://127.0.0.1:${spaPort}`;

    let simulatedRemoteIp: string | undefined = '192.168.1.125';
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 25,
      resolveRemoteAddress: () => simulatedRemoteIp
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Register remote-url SPA plugin
    const regRes = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'spa-studio',
        name: 'SPA 工作台',
        description: '测试 SPA 同源代理',
        slots: {
          nav: 'primary',
          workspace: { kind: 'remote-url', url: spaUrl, healthUrl: '/api/system', useProxy: false }
        }
      })
    });
    expect(regRes.status).toBe(201);

    // Enable proxy via POST /api/plugins/:id/update fallback from a private LAN device
    const updateViaPost = await fetch(`${baseUrl}/api/plugins/spa-studio/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ useProxy: true })
    });
    expect(updateViaPost.status).toBe(200);
    const updatedJson = (await updateViaPost.json()) as {
      plugin: { effectiveWorkspace: { useProxy: boolean }; workspaceSrc: string };
    };
    expect(updatedJson.plugin.effectiveWorkspace.useProxy).toBe(true);
    expect(updatedJson.plugin.workspaceSrc).toBe('/api/plugins/spa-studio/proxy/');

    // Fetch proxied HTML from LAN (same-origin iframe load)
    const htmlRes = await fetch(`${baseUrl}/api/plugins/spa-studio/proxy/`, {
      headers: { 'Sec-Fetch-Site': 'same-origin' }
    });
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('set-cookie')).toBeNull();
    const html = await htmlRes.text();
    expect(html).toContain('data-czero-proxy-bootstrap="1"');
    const tokenMatch = /\/api\/plugins\/spa-studio\/proxy\/assets\/index\.js\?_czp=([a-f0-9]+)/.exec(html);
    expect(tokenMatch).not.toBeNull();
    const proxyToken = tokenMatch![1];
    expect(html).toContain(`/api/plugins/spa-studio/proxy/assets/index.css?_czp=${proxyToken}`);

    // Security: cross-site request without token MUST be rejected
    const crossSiteBlocked = await fetch(`${baseUrl}/api/plugins/spa-studio/proxy/api/data`, {
      headers: { 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example' }
    });
    expect(crossSiteBlocked.status).toBe(403);

    const preflightNoToken = await fetch(`${baseUrl}/api/plugins/spa-studio/proxy/api/data`, {
      method: 'OPTIONS',
      headers: { Origin: 'null', 'Access-Control-Request-Headers': 'x-topic-token' }
    });
    expect(preflightNoToken.status).toBe(403);

    // Scoped CORS preflight with valid token succeeds
    const preflightOk = await fetch(
      `${baseUrl}/api/plugins/spa-studio/proxy/api/data?_czp=${proxyToken}`,
      {
        method: 'OPTIONS',
        headers: {
          Origin: 'null',
          'Sec-Fetch-Site': 'cross-site',
          'Access-Control-Request-Method': 'PATCH',
          'Access-Control-Request-Headers': 'x-topic-token, content-type'
        }
      }
    );
    expect(preflightOk.status).toBe(204);
    expect(preflightOk.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflightOk.headers.get('access-control-allow-headers')).toContain('x-topic-token');

    // API call with opaque Origin: null & token strips _czp and normalizes Origin for upstream
    const apiRes = await fetch(
      `${baseUrl}/api/plugins/spa-studio/proxy/api/data?foo=bar&_czp=${proxyToken}`,
      {
        headers: { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' }
      }
    );
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get('access-control-allow-origin')).toBe('*');
    const apiBody = (await apiRes.json()) as { ok: boolean; url: string };
    expect(apiBody.ok).toBe(true);
    expect(lastApiUrl).toBe('/api/data?foo=bar');
    expect(lastApiOrigin).toBe(spaUrl);

    // CSS url(/assets/...) rewritten with token
    const cssRes = await fetch(
      `${baseUrl}/api/plugins/spa-studio/proxy/assets/index.css?_czp=${proxyToken}`,
      { headers: { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' } }
    );
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(await cssRes.text()).toContain(
      `/api/plugins/spa-studio/proxy/assets/bg.png?_czp=${proxyToken}`
    );

    // SSE stream streams chunks live and tears down upstream when client disconnects
    const sseAbort = new AbortController();
    const sseRes = await fetch(
      `${baseUrl}/api/plugins/spa-studio/proxy/api/events?_czp=${proxyToken}`,
      {
        headers: { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' },
        signal: sseAbort.signal
      }
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('access-control-allow-origin')).toBe('*');
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    const decoded = new TextDecoder().decode(firstChunk.value);
    expect(decoded).toContain('"seq":1');
    sseAbort.abort();
    await reader.cancel().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 80));
    expect(sseUpstreamClosed).toBe(true);

    // Range 206 video chunk preserves Content-Range, Accept-Ranges, and Content-Length
    const rangeRes = await fetch(
      `${baseUrl}/api/plugins/spa-studio/proxy/api/video?_czp=${proxyToken}`,
      { headers: { Range: 'bytes=0-9' } }
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe('bytes 0-9/100');
    expect(rangeRes.headers.get('content-length')).toBe('10');
    expect(await rangeRes.text()).toBe('0123456789');

    // Public internet IP is still strictly rejected on proxy
    simulatedRemoteIp = '203.0.113.99';
    const publicBlocked = await fetch(
      `${baseUrl}/api/plugins/spa-studio/proxy/api/data?_czp=${proxyToken}`
    );
    expect(publicBlocked.status).toBe(403);
  });
});
