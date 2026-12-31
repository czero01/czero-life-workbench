import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getWorkbenchContext } from '../core/mcp-server/store.js';
import {
  PLUGIN_HTTP_API_VERSION_HEADER,
  PLUGIN_HTTP_CAPABILITY_FLAGS,
  PLUGIN_HTTP_CONTRACT_VERSION,
  PLUGIN_HTTP_FROZEN_ROUTES,
  createPluginMediaStore,
  decodePluginBusCursor,
  encodePluginBusCursor,
  readServerRuntimeInfo,
  removeServerRuntimeInfoIfOwned,
  writeServerRuntimeInfo
} from '../core/plugins/index.js';
import {
  MOLD_IDS,
  PluginManifestSchema,
  buildEmptyMoldPayload,
  canPluginReadKbDoc,
  canPluginReadMediaAsset,
  isKnownPluginPermission,
  resolveRepoRoot,
  validateMoldPayload
} from '../core/schema/index.js';
import {
  createWorkbenchServer,
  type WorkbenchServerHandle
} from '../core/server/app.js';
import { resetWorkbenchSpace } from '../core/server/space-reset.js';
import { isAllowedWorkbenchReleasePath } from '../core/updater/packager.js';

const REPO_ROOT = resolveRepoRoot(import.meta.url);

const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];
const externalServers: http.Server[] = [];

async function makeTempDir(prefix = 'czero-plugin-contract-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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

describe('Plugin HTTP Contract v1 & Kernel Upgrade Resilience Lock', () => {
  it('loads future plugin manifests with unknown permissions and delivery modes cleanly while staying fail-closed at runtime', async () => {
    const spaceDir = await makeTempDir();

    // Simulate a plugin manifest synced from a newer workbench version containing
    // unknown future permissions ("agent:trigger"), unknown delivery mode ("agent-task"),
    // and future dataBus v2 extension fields.
    const futureManifest = {
      schemaVersion: '2.1.0',
      id: 'future-video-consumer',
      name: '未来版视频拆解',
      version: '2.0.0',
      description: '包含未来版本扩展权限与投递模式的插件清单。',
      slots: {
        nav: 'pack',
        workspace: { kind: 'molds' },
        bentoCards: [
          {
            id: 'notes',
            title: '笔记',
            mold: 'markdown-note',
            dataFile: 'notes.md'
          }
        ],
        dataBus: {
          version: 2,
          futurePipelineMode: 'streaming',
          consumes: [
            {
              dataTypes: ['media.video'],
              delivery: 'agent-task',
              includeMedia: true,
              futureFilterExpr: 'duration > 10'
            }
          ]
        }
      },
      permissions: [
        'cards:write:self',
        'kb:write:self',
        'kb:read',
        'events:consume',
        'agent:trigger',
        'future:custom-scope'
      ]
    };

    // 1. Manifest parses losslessly without throwing or stripping future fields
    const parsed = PluginManifestSchema.parse(futureManifest);
    expect(parsed.permissions).toContain('agent:trigger');
    expect(parsed.permissions).toContain('future:custom-scope');
    expect(isKnownPluginPermission('kb:read')).toBe(true);
    expect(isKnownPluginPermission('agent:trigger')).toBe(false);
    expect(parsed.slots.dataBus?.consumes[0]?.delivery).toBe('agent-task');
    expect((parsed.slots.dataBus as Record<string, unknown>)?.futurePipelineMode).toBe(
      'streaming'
    );

    // 2. Runtime authorization remains strictly fail-closed for missing known permissions
    //    (has kb:read & events:consume, lacks media:read -> KB allowed, media denied!)
    expect(
      canPluginReadKbDoc(parsed, { connectorId: 'douyin-collector', sourceType: 'media.video' })
    ).toBe(true);
    expect(
      canPluginReadKbDoc(parsed, { connectorId: 'email-imap', sourceType: 'email' })
    ).toBe(false);
    expect(
      canPluginReadMediaAsset(parsed, {
        pluginId: 'douyin-collector',
        dataType: 'media.video'
      })
    ).toBe(false);

    // 3. Loading directly from my-space/plugins/<id>/plugin.json succeeds inside live server
    const pluginDir = path.join(spaceDir, 'plugins', 'future-video-consumer');
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(
      path.join(pluginDir, 'plugin.json'),
      JSON.stringify(futureManifest, null, 2),
      'utf-8'
    );

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 20
    });
    activeServers.push(server);
    const port = await server.start();

    const listRes = await fetch(`http://127.0.0.1:${port}/api/plugins`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      plugins: Array<{ id: string; manifest: { permissions: string[] } }>;
      warnings: string[];
    };
    const loaded = listBody.plugins.find((p) => p.id === 'future-video-consumer');
    expect(loaded).toBeDefined();
    expect(loaded?.manifest.permissions).toContain('agent:trigger');
    expect(listBody.warnings.filter((w) => w.includes('future-video-consumer'))).toHaveLength(0);
  });

  it('freezes Plugin HTTP Contract v1 routes, version header, capabilities endpoint, and opaque cursors', async () => {
    expect(PLUGIN_HTTP_CONTRACT_VERSION).toBe('1');
    expect(PLUGIN_HTTP_API_VERSION_HEADER).toBe('X-CZero-Plugin-Api-Version');
    expect(PLUGIN_HTTP_FROZEN_ROUTES).toMatchObject({
      capabilities: 'GET /api/plugins/:id/capabilities',
      health: 'GET /api/plugins/:id/health',
      ingest: 'POST /api/plugins/:id/ingest',
      uploadMedia: 'POST /api/plugins/:id/media',
      listMedia: 'GET /api/plugins/:id/media',
      readMedia: 'GET /api/plugins/:id/media/:ownerId/:assetId',
      headMedia: 'HEAD /api/plugins/:id/media/:ownerId/:assetId',
      deleteMedia: 'DELETE /api/plugins/:id/media/:assetId',
      pullBusEvents: 'GET /api/plugins/:id/bus/events',
      ackBusCursor: 'POST /api/plugins/:id/bus/ack',
      queryScopedKb: 'GET /api/plugins/:id/kb/query',
      readScopedKbDoc: 'GET /api/plugins/:id/kb/docs/:docId'
    });
    expect(encodePluginBusCursor(42)).toBe('v1:42');
    expect(decodePluginBusCursor('v1:42')).toBe(42);
    expect(decodePluginBusCursor('42')).toBe(42);
    expect(decodePluginBusCursor('bad-cursor')).toBeNull();

    const spaceDir = await makeTempDir();
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 20
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const regProducer = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'contract-producer',
        name: '契约生产者',
        description: 'Producer for contract lock test',
        slots: {
          bentoCards: [{ id: 'log', title: '日志', mold: 'markdown-note' }],
          kb: { enabled: true, defaultSourceType: 'media.video' },
          dataBus: { version: 1, produces: [{ dataType: 'media.video', includesMedia: true }] }
        },
        permissions: ['cards:write:self', 'kb:write:self', 'media:write:self']
      })
    });
    const producerToken = ((await regProducer.json()) as { ingestToken: string }).ingestToken;

    const regConsumer = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'contract-consumer',
        name: '契约消费者',
        description: 'Consumer for contract lock test',
        slots: {
          bentoCards: [{ id: 'out', title: '输出', mold: 'markdown-note' }],
          dataBus: {
            version: 1,
            consumes: [{ dataTypes: ['media.video'], delivery: 'pull', includeMedia: true }]
          }
        },
        permissions: ['cards:write:self', 'kb:write:self', 'kb:read', 'media:read', 'events:consume']
      })
    });
    const consumerToken = ((await regConsumer.json()) as { ingestToken: string }).ingestToken;

    // 1. Capabilities probe & version header
    const capRes = await fetch(`${baseUrl}/api/plugins/contract-consumer/capabilities`, {
      headers: { Authorization: `Bearer ${consumerToken}` }
    });
    expect(capRes.status).toBe(200);
    expect(capRes.headers.get(PLUGIN_HTTP_API_VERSION_HEADER)).toBe('1');
    const capBody = (await capRes.json()) as {
      ok: boolean;
      contractVersion: string;
      workbenchVersion: string;
      features: typeof PLUGIN_HTTP_CAPABILITY_FLAGS;
      permissions: string[];
    };
    expect(capBody.ok).toBe(true);
    expect(capBody.contractVersion).toBe('1');
    expect(capBody.workbenchVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(capBody.features).toEqual(PLUGIN_HTTP_CAPABILITY_FLAGS);

    // 2. Health endpoint carries version header
    const healthRes = await fetch(`${baseUrl}/api/plugins/contract-consumer/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get(PLUGIN_HTTP_API_VERSION_HEADER)).toBe('1');

    // 3. Producer ingests two events -> consumer pulls via opaque cursor and acks via opaque cursor
    const ing1 = await fetch(`${baseUrl}/api/plugins/contract-producer/ingest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${producerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        documents: [
          {
            externalId: 'item-1',
            sourceType: 'media.video',
            title: '视频 1',
            content: '简介 1'
          },
          {
            externalId: 'item-2',
            sourceType: 'media.video',
            title: '视频 2',
            content: '简介 2'
          }
        ]
      })
    });
    expect(ing1.status).toBe(200);
    expect(ing1.headers.get(PLUGIN_HTTP_API_VERSION_HEADER)).toBe('1');

    const pullPage1 = await fetch(
      `${baseUrl}/api/plugins/contract-consumer/bus/events?cursor=v1:0&limit=1`,
      { headers: { Authorization: `Bearer ${consumerToken}` } }
    );
    expect(pullPage1.status).toBe(200);
    expect(pullPage1.headers.get(PLUGIN_HTTP_API_VERSION_HEADER)).toBe('1');
    const page1Body = (await pullPage1.json()) as {
      events: Array<{ seq: number; externalId: string }>;
      nextSeq: number;
      cursor: string;
      hasMore: boolean;
    };
    expect(page1Body.events).toHaveLength(1);
    expect(page1Body.events[0].externalId).toBe('item-1');
    expect(page1Body.cursor).toBe(`v1:${page1Body.nextSeq}`);
    expect(page1Body.hasMore).toBe(true);

    // Pull page 2 using opaque cursor from page 1
    const pullPage2 = await fetch(
      `${baseUrl}/api/plugins/contract-consumer/bus/events?cursor=${encodeURIComponent(page1Body.cursor)}&limit=10`,
      { headers: { Authorization: `Bearer ${consumerToken}` } }
    );
    const page2Body = (await pullPage2.json()) as {
      events: Array<{ seq: number; externalId: string }>;
      cursor: string;
      hasMore: boolean;
    };
    expect(page2Body.events).toHaveLength(1);
    expect(page2Body.events[0].externalId).toBe('item-2');
    expect(page2Body.hasMore).toBe(false);

    // Ack using opaque cursor
    const ackRes = await fetch(`${baseUrl}/api/plugins/contract-consumer/bus/ack`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${consumerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ cursor: page2Body.cursor })
    });
    expect(ackRes.status).toBe(200);
    expect(ackRes.headers.get(PLUGIN_HTTP_API_VERSION_HEADER)).toBe('1');
    const ackBody = (await ackRes.json()) as { cursorToken: string };
    expect(ackBody.cursorToken).toBe(page2Body.cursor);

    // 4. Simulate storage engine rotation/reset of plugin-events.jsonl while plugin-cursors.json persists:
    //    Next emitted event MUST continue monotonically (> page2 seq), NEVER resetting to 1!
    await fs.rm(path.join(spaceDir, '.runtime', 'plugin-events.jsonl'), { force: true });

    const ing3 = await fetch(`${baseUrl}/api/plugins/contract-producer/ingest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${producerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        documents: [
          {
            externalId: 'item-3',
            sourceType: 'media.video',
            title: '迁移后新视频 3',
            content: '简介 3'
          }
        ]
      })
    });
    expect(ing3.status).toBe(200);

    const pullAfterRotate = await fetch(`${baseUrl}/api/plugins/contract-consumer/bus/events`, {
      headers: { Authorization: `Bearer ${consumerToken}` }
    });
    const afterRotateBody = (await pullAfterRotate.json()) as {
      events: Array<{ seq: number; externalId: string }>;
    };
    expect(afterRotateBody.events).toHaveLength(1);
    expect(afterRotateBody.events[0].externalId).toBe('item-3');
    expect(afterRotateBody.events[0].seq).toBeGreaterThan(page2Body.events[0].seq);
  });

  it('handles multi-device missing local media gracefully (KB readable, deterministic 404 MEDIA_NOT_FOUND) and updater excludes user space', async () => {
    const spaceDir = await makeTempDir();
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 20
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Register consumer on Device B
    const regConsumer = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'device-b-analyzer',
        name: 'B 设备解析器',
        description: 'Handles synced KB doc whose local media only exists on Device A',
        slots: {
          bentoCards: [{ id: 'notes', title: '笔记', mold: 'markdown-note' }],
          dataBus: {
            version: 1,
            consumes: [{ dataTypes: ['media.video'], delivery: 'pull', includeMedia: true }]
          }
        },
        permissions: ['cards:write:self', 'kb:write:self', 'kb:read', 'media:read', 'events:consume']
      })
    });
    const consumerToken = ((await regConsumer.json()) as { ingestToken: string }).ingestToken;

    // Simulate a KB document synced via Feishu from Device A referencing a mediaRef
    // whose binary file does NOT exist locally on Device B
    const syncedDoc = await server.kb.upsertDocuments([
      {
        connectorId: 'douyin-collector',
        sourceType: 'media.video',
        externalId: 'douyin:synced-from-device-a',
        title: '来自 A 设备的已同步视频笔记',
        content: '这是通过飞书云同步过来的文字元信息与字幕摘要。',
        occurredAt: new Date().toISOString(),
        meta: {
          mediaRefs: ['media://douyin-collector/m-0123456789abcdef01234567']
        }
      }
    ]);
    const docId = syncedDoc.docIds[0];

    // Device B consumer can still read the synced KB document text cleanly (200)
    const kbRes = await fetch(
      `${baseUrl}/api/plugins/device-b-analyzer/kb/docs/${encodeURIComponent(docId)}`,
      { headers: { Authorization: `Bearer ${consumerToken}` } }
    );
    expect(kbRes.status).toBe(200);
    expect(kbRes.headers.get(PLUGIN_HTTP_API_VERSION_HEADER)).toBe('1');
    const kbBody = (await kbRes.json()) as { content: string };
    expect(kbBody.content).toContain('通过飞书云同步过来的文字元信息');

    // Requesting the missing local-only binary yields deterministic 404 MEDIA_NOT_FOUND
    const mediaRes = await fetch(
      `${baseUrl}/api/plugins/device-b-analyzer/media/douyin-collector/m-0123456789abcdef01234567`,
      { headers: { Authorization: `Bearer ${consumerToken}` } }
    );
    expect(mediaRes.status).toBe(404);
    expect(mediaRes.headers.get(PLUGIN_HTTP_API_VERSION_HEADER)).toBe('1');
    const errBody = (await mediaRes.json()) as { error?: { code?: string }; code?: string };
    expect(errBody.error?.code ?? errBody.code).toBe('MEDIA_NOT_FOUND');

    // Updater packager NEVER bundles user space, local media, runtime cursors, or installed plugins
    expect(isAllowedWorkbenchReleasePath('my-space/plugins/douyin-collector/plugin.json')).toBe(
      false
    );
    expect(isAllowedWorkbenchReleasePath('my-space/media/douyin-collector/m-abc.mp4')).toBe(false);
    expect(isAllowedWorkbenchReleasePath('my-space/.runtime/plugin-events.jsonl')).toBe(false);
    expect(isAllowedWorkbenchReleasePath('my-space/.secrets/plugin-douyin-collector.json')).toBe(
      false
    );
    expect(isAllowedWorkbenchReleasePath('plugins/installed/community-tool/plugin.json')).toBe(
      false
    );
    expect(isAllowedWorkbenchReleasePath('core/plugins/contract.ts')).toBe(true);
  });

  it('publishes .runtime/server.json only for initialized spaces, prunes media LRU quota & resets orphan media cleanly', async () => {
    // 1. Uninitialized space obeys strict zero-pollution on server start
    const emptySpace = await makeTempDir('czero-zero-pollute-');
    const sEmpty = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir: emptySpace,
      disableScheduler: true,
      debounceMs: 20
    });
    activeServers.push(sEmpty);
    await sEmpty.start();
    expect(await fs.readdir(emptySpace)).toEqual([]);
    await sEmpty.close();
    activeServers.pop();

    // 2. Initialized space publishes `.runtime/server.json` on start and removes on close
    const spaceDir = await makeTempDir('czero-runtime-info-');
    await fs.writeFile(
      path.join(spaceDir, 'profile.json'),
      JSON.stringify({ schemaVersion: '2.0.0', nickname: 'Dev' }),
      'utf-8'
    );
    await fs.writeFile(
      path.join(spaceDir, 'layout.json'),
      JSON.stringify({ schemaVersion: '2.0.0', enabledPacks: ['core-focus'], bentoCards: [] }),
      'utf-8'
    );

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 20
    });
    activeServers.push(server);
    const port = await server.start();

    const info = await readServerRuntimeInfo(spaceDir);
    expect(info).not.toBeNull();
    expect(info?.port).toBe(port);
    expect(info?.baseUrl).toBe(`http://127.0.0.1:${port}`);
    expect(info?.pid).toBe(process.pid);
    expect(info?.pluginApiVersion).toBe('1');

    // Ownership guard: a different PID must NOT remove this server's runtime file
    expect(await removeServerRuntimeInfoIfOwned(spaceDir, process.pid + 99999, port)).toBe(false);
    expect(await readServerRuntimeInfo(spaceDir)).not.toBeNull();

    // 3. Local media LRU quota eviction & expired asset maintenance
    let clockMs = Date.parse('2026-12-31T00:00:00.000Z');
    const mediaStore = createPluginMediaStore({
      spaceDir,
      maxTotalBytes: 250,
      now: () => new Date(clockMs)
    });
    const a1 = await mediaStore.putFromBuffer('douyin-collector', Buffer.alloc(100, 0x01), {
      fileName: 'old.mp4',
      mimeType: 'video/mp4'
    });
    clockMs += 10_000;
    const a2 = await mediaStore.putFromBuffer('douyin-collector', Buffer.alloc(100, 0x02), {
      fileName: 'mid.mp4',
      mimeType: 'video/mp4'
    });
    clockMs += 10_000;
    const a3 = await mediaStore.putFromBuffer('douyin-collector', Buffer.alloc(100, 0x03), {
      fileName: 'new.mp4',
      mimeType: 'video/mp4'
    });

    const statsBefore = await mediaStore.getUsageStats();
    expect(statsBefore.totalBytes).toBe(300);
    expect(statsBefore.totalFiles).toBe(3);

    const maint = await mediaStore.runMaintenance({ maxTotalBytes: 220 });
    expect(maint.quotaRemoved).toBe(1);
    expect(maint.remainingBytes).toBe(200);
    expect(await mediaStore.getAssetByRef(a1.asset.mediaRef)).toBeNull();
    expect(await mediaStore.getAssetByRef(a2.asset.mediaRef)).not.toBeNull();
    expect(await mediaStore.getAssetByRef(a3.asset.mediaRef)).not.toBeNull();

    // 4. clean-start reset removes orphan media & stale bus logs while preserving .secrets & updater-state
    await fs.mkdir(path.join(spaceDir, '.secrets'), { recursive: true });
    await fs.writeFile(path.join(spaceDir, '.secrets', 'keep.json'), '{"ok":true}', 'utf-8');
    await fs.writeFile(
      path.join(spaceDir, '.runtime', 'updater-state.json'),
      '{"instanceId":"anon-1"}',
      'utf-8'
    );
    await fs.writeFile(
      path.join(spaceDir, '.runtime', 'plugin-events.jsonl'),
      '{"seq":1}\n',
      'utf-8'
    );

    await resetWorkbenchSpace({
      repoRoot: REPO_ROOT,
      spaceDir,
      kb: server.kb,
      input: { mode: 'clean-start' }
    });

    expect((await mediaStore.getUsageStats()).totalFiles).toBe(0);
    await expect(
      fs.access(path.join(spaceDir, '.runtime', 'plugin-events.jsonl'))
    ).rejects.toThrow();
    await expect(fs.access(path.join(spaceDir, '.secrets', 'keep.json'))).resolves.toBeUndefined();
    await expect(
      fs.access(path.join(spaceDir, '.runtime', 'updater-state.json'))
    ).resolves.toBeUndefined();

    // Write runtime file back and verify close() cleans it cleanly
    await writeServerRuntimeInfo(spaceDir, {
      port,
      host: '127.0.0.1',
      baseUrl: `http://127.0.0.1:${port}`,
      pid: process.pid,
      workbenchVersion: '2.0.0',
      startedAt: new Date().toISOString()
    });
    await server.close();
    activeServers.pop();
    expect(await readServerRuntimeInfo(spaceDir)).toBeNull();
  });

  it('retries transient webhook 5xx failures with backoff, skips 4xx retries, surfaces pure-mold pending tasks in MCP, and guards local-bundle bridge routes', async () => {
    const spaceDir = await makeTempDir('czero-retry-bridge-');

    // Mock webhook server: returns 503 twice on /hooks/flaky then 200 on 3rd attempt; returns 400 always on /hooks/bad
    let flakyHits = 0;
    let badHits = 0;
    const flakyAttempts: string[] = [];
    const hookServer = http.createServer((req, res) => {
      req.resume();
      if (req.url === '/hooks/flaky') {
        flakyHits += 1;
        flakyAttempts.push(String(req.headers['x-czero-delivery-attempt'] ?? ''));
        if (flakyHits < 3) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'temporarily unavailable' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      badHits += 1;
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'permanent bad request' }));
    });
    await new Promise<void>((resolve) => hookServer.listen(0, '127.0.0.1', () => resolve()));
    externalServers.push(hookServer);
    const hookBase = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}`;

    // Install a temporary `local-bundle` plugin in an isolated temp repo root
    const fakeRepo = await makeTempDir('czero-fake-repo-');
    await fs.writeFile(
      path.join(fakeRepo, 'package.json'),
      JSON.stringify({ name: 'czero-life-workbench', version: '2.0.0' }),
      'utf-8'
    );
    await fs.cp(path.join(REPO_ROOT, 'plugins', 'core-focus'), path.join(fakeRepo, 'plugins', 'core-focus'), {
      recursive: true
    });
    await fs.cp(path.join(REPO_ROOT, 'plugins', 'core-inbox'), path.join(fakeRepo, 'plugins', 'core-inbox'), {
      recursive: true
    });
    await fs.cp(path.join(REPO_ROOT, 'themes'), path.join(fakeRepo, 'themes'), { recursive: true });
    await fs.cp(path.join(REPO_ROOT, 'my-space.example'), path.join(fakeRepo, 'my-space.example'), {
      recursive: true
    });

    const bundleDir = path.join(fakeRepo, 'plugins', 'installed', 'bundle-viewer');
    await fs.mkdir(path.join(bundleDir, 'web'), { recursive: true });
    await fs.writeFile(path.join(bundleDir, 'web', 'index.html'), '<h1>Bundle</h1>', 'utf-8');
    await fs.writeFile(
      path.join(bundleDir, 'plugin.json'),
      JSON.stringify({
        schemaVersion: '2.0.0',
        id: 'bundle-viewer',
        name: '本地前端拆解视图',
        description: 'Sandboxed local-bundle consumer',
        slots: {
          nav: 'pack',
          workspace: { kind: 'local-bundle', bundleEntry: 'web/index.html' },
          dataBus: {
            version: 1,
            consumes: [{ dataTypes: ['media.video'], delivery: 'pull' }]
          }
        },
        permissions: ['kb:read', 'events:consume']
      }),
      'utf-8'
    );

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: fakeRepo,
      spaceDir,
      disableScheduler: true,
      debounceMs: 20,
      pluginWebhookRetryDelaysMs: [15, 30]
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Register producer, flaky webhook consumer, 400 webhook consumer, and pure-mold no-code consumer
    const regProd = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'douyin-src',
        name: '抖音源',
        description: 'Producer',
        slots: {
          bentoCards: [{ id: 'feed', title: '列表', mold: 'markdown-note' }],
          kb: { enabled: true, defaultSourceType: 'media.video' },
          dataBus: { version: 1, produces: [{ dataType: 'media.video' }] }
        },
        permissions: ['cards:write:self', 'kb:write:self']
      })
    });
    const prodToken = ((await regProd.json()) as { ingestToken: string }).ingestToken;

    await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'flaky-consumer',
        name: '抖动消费者',
        description: 'Recovers on 3rd retry',
        slots: {
          workspace: {
            kind: 'remote-url',
            url: hookBase,
            startCommandHint: 'python3 flaky_worker.py',
            defaultPort: 5309
          },
          dataBus: {
            version: 1,
            consumes: [{ dataTypes: ['media.video'], delivery: 'webhook', webhookPath: '/hooks/flaky' }]
          }
        },
        permissions: ['cards:write:self', 'kb:write:self', 'events:consume']
      })
    });

    await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'bad-consumer',
        name: '400 消费者',
        description: 'Permanent 4xx must not retry',
        slots: {
          workspace: { kind: 'remote-url', url: hookBase },
          dataBus: {
            version: 1,
            consumes: [{ dataTypes: ['media.video'], delivery: 'webhook', webhookPath: '/hooks/bad' }]
          }
        },
        permissions: ['cards:write:self', 'kb:write:self', 'events:consume']
      })
    });

    await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'mold-analyzer',
        name: '纯模具拆解舱',
        description: 'No-code molds consumer driven by local AI Agent via MCP',
        slots: {
          workspace: { kind: 'molds' },
          bentoCards: [{ id: 'notes', title: '拆解', mold: 'markdown-note' }],
          dataBus: {
            version: 1,
            consumes: [{ dataTypes: ['media.video'], delivery: 'pull' }]
          }
        },
        permissions: ['cards:write:self', 'kb:write:self', 'kb:read', 'events:consume']
      })
    });

    // Seed private email doc to prove local-bundle bridge enforces zero-trust scope
    const mailRes = await server.kb.upsertDocuments([
      {
        connectorId: 'email-imap',
        sourceType: 'email',
        externalId: 'mail:private-bridge-check',
        title: '机密邮件',
        content: '绝密内容',
        occurredAt: new Date().toISOString()
      }
    ]);

    // Trigger producer ingest
    const ing = await fetch(`${baseUrl}/api/plugins/douyin-src/ingest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${prodToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        documents: [
          {
            externalId: 'dy:retry-1',
            sourceType: 'media.video',
            title: '重试与桥接测试视频',
            content: '视频内容简介'
          }
        ]
      })
    });
    expect(ing.status).toBe(200);
    const ingBody = (await ing.json()) as { ingestedDocIds: string[] };
    await server.pluginManager.flushBusDispatches();

    // 1. Flaky consumer retried 3 times (503 -> 503 -> 200); 400 consumer stopped after 1 attempt
    expect(flakyHits).toBe(3);
    expect(flakyAttempts).toEqual(['1', '2', '3']);
    expect(badHits).toBe(1);

    // 2. Pure-mold consumer receives compact `pendingDataBusTasks` inside MCP `workbench_get_context`
    const mcpCtx = await getWorkbenchContext(
      { repoRoot: fakeRepo, spaceDir },
      { includeCards: false }
    );
    const pendingTasks = (mcpCtx.pendingDataBusTasks as Array<{
      consumerPluginId: string;
      pendingCount: number;
      events: Array<{ docId?: string; dataType: string }>;
    }>) ?? [];
    const moldTask = pendingTasks.find((t) => t.consumerPluginId === 'mold-analyzer');
    expect(moldTask).toBeDefined();
    expect(moldTask?.pendingCount).toBe(1);
    expect(moldTask?.events[0]?.docId).toBe(ingBody.ingestedDocIds[0]);

    // 3. Sandboxed `local-bundle` bridge endpoints work strictly within declared consumes scope
    const bridgePull = await fetch(`${baseUrl}/api/plugins/bundle-viewer/bridge/bus/events`);
    expect(bridgePull.status).toBe(200);
    const bridgePullBody = (await bridgePull.json()) as {
      events: Array<{ docId: string; seq: number }>;
      cursor: string;
    };
    expect(bridgePullBody.events).toHaveLength(1);
    expect(bridgePullBody.events[0].docId).toBe(ingBody.ingestedDocIds[0]);

    const bridgeDocOk = await fetch(
      `${baseUrl}/api/plugins/bundle-viewer/bridge/kb/docs/${encodeURIComponent(ingBody.ingestedDocIds[0])}`
    );
    expect(bridgeDocOk.status).toBe(200);

    // Bridge blocks private email doc (403) and blocks non-local-bundle plugins (403 NOT_LOCAL_BUNDLE)
    const bridgeDocForbidden = await fetch(
      `${baseUrl}/api/plugins/bundle-viewer/bridge/kb/docs/${encodeURIComponent(mailRes.docIds[0])}`
    );
    expect(bridgeDocForbidden.status).toBe(403);

    const bridgeWrongKind = await fetch(`${baseUrl}/api/plugins/mold-analyzer/bridge/bus/events`);
    expect(bridgeWrongKind.status).toBe(403);

    // Bridge ack works cleanly
    const bridgeAck = await fetch(`${baseUrl}/api/plugins/bundle-viewer/bridge/bus/ack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cursor: bridgePullBody.cursor })
    });
    expect(bridgeAck.status).toBe(200);

    // 4. All 8 standard molds remain backward-compatible with minimal empty skeletons
    for (const moldId of MOLD_IDS) {
      const sample = buildEmptyMoldPayload({
        id: `card-${moldId}`,
        title: '兼容测试',
        mold: moldId,
        dataFile: moldId === 'markdown-note' ? 'note.md' : `${moldId}.json`,
        defaultSize: '1x1',
        homeFeatured: false
      });
      const check = validateMoldPayload(moldId, sample);
      expect(check.success, `mold ${moldId} must stay backward-compatible`).toBe(true);
    }
  });
});
