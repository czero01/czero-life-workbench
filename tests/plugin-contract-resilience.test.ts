import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PLUGIN_HTTP_API_VERSION_HEADER,
  PLUGIN_HTTP_CAPABILITY_FLAGS,
  PLUGIN_HTTP_CONTRACT_VERSION,
  PLUGIN_HTTP_FROZEN_ROUTES,
  decodePluginBusCursor,
  encodePluginBusCursor
} from '../core/plugins/index.js';
import {
  PluginManifestSchema,
  canPluginReadKbDoc,
  canPluginReadMediaAsset,
  isKnownPluginPermission,
  resolveRepoRoot
} from '../core/schema/index.js';
import {
  createWorkbenchServer,
  type WorkbenchServerHandle
} from '../core/server/app.js';
import { isAllowedWorkbenchReleasePath } from '../core/updater/packager.js';

const REPO_ROOT = resolveRepoRoot(import.meta.url);

const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];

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
    expect(PLUGIN_HTTP_FROZEN_ROUTES).toEqual({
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
});
