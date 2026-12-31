import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCustomPack, getCatalogInfo } from '../core/mcp-server/store.js';
import { snapshotSpace } from '../core/migrator/snapshot.js';
import {
  verifyPluginBusWebhookSignature
} from '../core/plugins/index.js';
import {
  MODULE_DESIGN_SPEC,
  buildPackCreationPrompt,
  formatModuleDesignSpecForPrompt
} from '../core/prompts/index.js';
import {
  PluginManifestSchema,
  resolvePluginWebhookTargetUrl,
  resolveRepoRoot
} from '../core/schema/index.js';
import {
  createWorkbenchServer,
  type WorkbenchServerHandle
} from '../core/server/app.js';
import { isIgnoredWatchPath } from '../core/server/watcher.js';
import {
  FeishuSyncConfigSchema,
  buildCoreSnapshotBundle,
  buildKbMonthlyBundles,
  estimateLocalSpaceUsage,
  isSyncExcludedExtension,
  shouldExcludeFromFeishuSync
} from '../core/sync/index.js';

const REPO_ROOT = resolveRepoRoot(import.meta.url);

const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];
const externalServers: http.Server[] = [];

async function makeTempDir(prefix = 'czero-databus-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startMockWebhookServer(): Promise<{
  url: string;
  received: Array<{
    path: string;
    headers: http.IncomingHttpHeaders;
    rawBody: string;
    json: Record<string, unknown>;
  }>;
  close: () => Promise<void>;
}> {
  const received: Array<{
    path: string;
    headers: http.IncomingHttpHeaders;
    rawBody: string;
    json: Record<string, unknown>;
  }> = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf-8');
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        // non-json
      }
      received.push({
        path: req.url ?? '/',
        headers: req.headers,
        rawBody,
        json
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  externalServers.push(server);
  const addr = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${addr.port}`,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
      })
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

describe('Plugin DataBus, Local Media Store & Feishu File-Type Exclusions', () => {
  it('runs end-to-end Douyin collector -> local media -> signed webhook + cursor pull -> scoped KB & Range media read -> video analyzer lineage with idempotency', async () => {
    const spaceDir = await makeTempDir();
    const webhookSrv = await startMockWebhookServer();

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

    // 1. Register upstream producer plugin: douyin-collector
    const regProducer = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'douyin-collector',
        name: '抖音素材采集',
        icon: 'cinema',
        accentToken: 'coral',
        description: '采集抖音视频元信息并暂存本地素材。',
        slots: {
          nav: 'pack',
          workspace: { kind: 'molds' },
          bentoCards: [
            {
              id: 'collected-list',
              title: '已采集视频',
              mold: 'gallery-shelf',
              defaultSize: '2x1',
              homeFeatured: true
            }
          ],
          kb: { enabled: true, defaultSourceType: 'media.video', defaultTags: ['抖音'] },
          dataBus: {
            version: 1,
            produces: [
              {
                dataType: 'media.video',
                description: '采集到的抖音原视频与元信息',
                includesMedia: true
              }
            ]
          }
        },
        permissions: ['cards:write:self', 'kb:write:self', 'media:write:self']
      })
    });
    expect(regProducer.status).toBe(201);
    const producerData = (await regProducer.json()) as {
      ok: boolean;
      ingestToken: string;
    };
    const producerToken = producerData.ingestToken;

    // 2. Register downstream consumer plugin: video-analyzer (webhook + pull)
    const regConsumer = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'video-analyzer',
        name: '视频拆解智库',
        icon: 'analytics',
        accentToken: 'indigo',
        description: '自动消费视频素材并输出结构化解析笔记。',
        slots: {
          nav: 'pack',
          workspace: { kind: 'remote-url', url: webhookSrv.url },
          bentoCards: [
            {
              id: 'analysis-notes',
              title: '拆解笔记',
              mold: 'markdown-note',
              defaultSize: '2x1',
              homeFeatured: true
            }
          ],
          kb: { enabled: true, defaultSourceType: 'video.analysis', defaultTags: ['视频拆解'] },
          dataBus: {
            version: 1,
            produces: [{ dataType: 'video.analysis', includesMedia: false }],
            consumes: [
              {
                dataTypes: ['media.video'],
                delivery: 'both',
                webhookPath: '/hooks/on-video',
                includeMedia: true
              }
            ]
          }
        },
        permissions: [
          'cards:write:self',
          'kb:write:self',
          'kb:read',
          'media:read',
          'events:consume'
        ]
      })
    });
    expect(regConsumer.status).toBe(201);
    const consumerData = (await regConsumer.json()) as {
      ok: boolean;
      ingestToken: string;
    };
    const consumerToken = consumerData.ingestToken;

    // 3. Producer streams a mock .mp4 video into local-only media store
    const mockMp4 = Buffer.from('00000018ftypmp42-douyin-sample-video-binary-payload-0123456789');
    const uploadRes = await fetch(`${baseUrl}/api/plugins/douyin-collector/media`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${producerToken}`,
        'Content-Type': 'video/mp4',
        'X-CZero-Filename': encodeURIComponent('爆款口播-001.mp4'),
        'X-CZero-Data-Type': 'media.video',
        'X-CZero-External-Id': 'douyin:7456001'
      },
      body: mockMp4
    });
    expect(uploadRes.status).toBe(201);
    const uploadBody = (await uploadRes.json()) as {
      ok: boolean;
      deduplicated: boolean;
      asset: {
        mediaRef: string;
        assetId: string;
        localOnly: boolean;
        ext: string;
        sizeBytes: number;
      };
    };
    expect(uploadBody.ok).toBe(true);
    expect(uploadBody.deduplicated).toBe(false);
    expect(uploadBody.asset.localOnly).toBe(true);
    expect(uploadBody.asset.ext).toBe('.mp4');
    expect(uploadBody.asset.sizeBytes).toBe(mockMp4.length);
    const mediaRef = uploadBody.asset.mediaRef;
    const assetId = uploadBody.asset.assetId;

    // Uploading identical binary deduplicates cleanly (HTTP 200)
    const dupUploadRes = await fetch(`${baseUrl}/api/plugins/douyin-collector/media`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${producerToken}`,
        'Content-Type': 'video/mp4',
        'X-CZero-Filename': 'dup.mp4'
      },
      body: mockMp4
    });
    expect(dupUploadRes.status).toBe(200);
    const dupUploadBody = (await dupUploadRes.json()) as {
      deduplicated: boolean;
      asset: { mediaRef: string };
    };
    expect(dupUploadBody.deduplicated).toBe(true);
    expect(dupUploadBody.asset.mediaRef).toBe(mediaRef);

    // 4. Producer ingests KB metadata referencing local mediaRef -> automatically emits DataBus event
    const ingestRes = await fetch(`${baseUrl}/api/plugins/douyin-collector/ingest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${producerToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        cards: [
          {
            cardId: 'collected-list',
            operation: 'replace',
            payload: {
              items: [
                {
                  id: 'dy-7456001',
                  title: '三分钟讲清本地工作台架构',
                  subtitle: '@极客阿明',
                  status: '已采集'
                }
              ]
            }
          }
        ],
        documents: [
          {
            externalId: 'douyin:7456001',
            sourceType: 'media.video',
            title: '三分钟讲清本地工作台架构',
            author: '极客阿明',
            sourceUrl: 'https://www.douyin.com/video/7456001',
            content: '原视频简介：本地优先 AI 工作台的插件隔离实践。',
            tags: ['架构', '工作台'],
            mediaRefs: [mediaRef]
          }
        ]
      })
    });
    expect(ingestRes.status).toBe(200);
    const ingestBody = (await ingestRes.json()) as {
      ok: boolean;
      ingestedDocIds: string[];
      emittedEventIds: string[];
    };
    expect(ingestBody.ok).toBe(true);
    expect(ingestBody.ingestedDocIds).toHaveLength(1);
    expect(ingestBody.emittedEventIds).toHaveLength(1);
    const sourceDocId = ingestBody.ingestedDocIds[0];
    const emittedEventId = ingestBody.emittedEventIds[0];

    // Wait for async webhook delivery
    await server.pluginManager.flushBusDispatches();
    expect(webhookSrv.received).toHaveLength(1);
    const hook = webhookSrv.received[0];
    expect(hook.path).toBe('/hooks/on-video');
    expect(hook.headers['x-czero-event-id']).toBe(emittedEventId);
    expect(hook.headers['x-czero-data-type']).toBe('media.video');
    expect(
      verifyPluginBusWebhookSignature(
        consumerToken,
        hook.headers['x-czero-bus-signature'] as string,
        hook.rawBody
      )
    ).toBe(true);

    // 5. Consumer pulls events via cursor, reads scoped KB doc, streams local media (full + Range)
    const pullRes = await fetch(`${baseUrl}/api/plugins/video-analyzer/bus/events`, {
      headers: { Authorization: `Bearer ${consumerToken}` }
    });
    expect(pullRes.status).toBe(200);
    const pullBody = (await pullRes.json()) as {
      ok: boolean;
      events: Array<{
        seq: number;
        eventId: string;
        docId: string;
        dataType: string;
        mediaRefs: string[];
      }>;
      nextSeq: number;
    };
    expect(pullBody.events).toHaveLength(1);
    expect(pullBody.events[0].eventId).toBe(emittedEventId);
    expect(pullBody.events[0].docId).toBe(sourceDocId);
    expect(pullBody.events[0].mediaRefs).toEqual([mediaRef]);

    const docRes = await fetch(
      `${baseUrl}/api/plugins/video-analyzer/kb/docs/${encodeURIComponent(sourceDocId)}`,
      { headers: { Authorization: `Bearer ${consumerToken}` } }
    );
    expect(docRes.status).toBe(200);
    const docBody = (await docRes.json()) as {
      ok: boolean;
      content: string;
      document: { meta: { mediaRefs?: string[] } };
    };
    expect(docBody.content).toContain('插件隔离实践');
    expect(docBody.document.meta.mediaRefs).toEqual([mediaRef]);

    // Full media stream
    const mediaRes = await fetch(
      `${baseUrl}/api/plugins/video-analyzer/media/douyin-collector/${assetId}`,
      { headers: { Authorization: `Bearer ${consumerToken}` } }
    );
    expect(mediaRes.status).toBe(200);
    expect(mediaRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(mediaRes.headers.get('content-disposition')).toContain('attachment');
    const downloadedBuf = Buffer.from(await mediaRes.arrayBuffer());
    expect(downloadedBuf.equals(mockMp4)).toBe(true);

    // Partial HTTP Range media stream
    const rangeRes = await fetch(
      `${baseUrl}/api/plugins/video-analyzer/media/douyin-collector/${assetId}`,
      {
        headers: {
          Authorization: `Bearer ${consumerToken}`,
          Range: 'bytes=0-15'
        }
      }
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-15/${mockMp4.length}`);
    const rangeBuf = Buffer.from(await rangeRes.arrayBuffer());
    expect(rangeBuf.equals(mockMp4.subarray(0, 16))).toBe(true);

    // Consumer acks cursor
    const ackRes = await fetch(`${baseUrl}/api/plugins/video-analyzer/bus/ack`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${consumerToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ seq: pullBody.events[0].seq })
    });
    expect(ackRes.status).toBe(200);

    // Pulling again returns empty list
    const pullAfterAck = await fetch(`${baseUrl}/api/plugins/video-analyzer/bus/events`, {
      headers: { Authorization: `Bearer ${consumerToken}` }
    });
    const pullAfterAckBody = (await pullAfterAck.json()) as { events: unknown[] };
    expect(pullAfterAckBody.events).toHaveLength(0);

    // 6. Consumer writes derived analysis result with lineage back into its own card & KB
    const analyzeIngest = await fetch(`${baseUrl}/api/plugins/video-analyzer/ingest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${consumerToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        cards: [
          {
            cardId: 'analysis-notes',
            operation: 'replace',
            payload: {
              title: '《三分钟讲清本地工作台架构》拆解',
              content: '核心结论：大素材本地化 + 标准化事件总线实现零耦合插件互通。',
              tags: ['拆解完成']
            }
          }
        ],
        documents: [
          {
            externalId: 'analysis:douyin:7456001',
            sourceType: 'video.analysis',
            title: '【拆解】三分钟讲清本地工作台架构',
            content: '1. 痛点引入\n2. 架构分层\n3. 飞书同步排除大文件',
            derivedFromDocId: sourceDocId,
            parentEventId: emittedEventId
          }
        ]
      })
    });
    expect(analyzeIngest.status).toBe(200);

    // 7. Re-ingesting identical Douyin video is idempotent (skipped, emits ZERO new events)
    const repeatIngest = await fetch(`${baseUrl}/api/plugins/douyin-collector/ingest`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${producerToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        documents: [
          {
            externalId: 'douyin:7456001',
            sourceType: 'media.video',
            title: '三分钟讲清本地工作台架构',
            author: '极客阿明',
            sourceUrl: 'https://www.douyin.com/video/7456001',
            content: '原视频简介：本地优先 AI 工作台的插件隔离实践。',
            tags: ['架构', '工作台'],
            mediaRefs: [mediaRef]
          }
        ]
      })
    });
    expect(repeatIngest.status).toBe(200);
    const repeatBody = (await repeatIngest.json()) as {
      stats: { kbSkipped: number };
      emittedEventIds?: string[];
    };
    expect(repeatBody.stats.kbSkipped).toBe(1);
    expect(repeatBody.emittedEventIds).toBeUndefined();
    await server.pluginManager.flushBusDispatches();
    expect(webhookSrv.received).toHaveLength(1);
  });

  it('strictly excludes local media directory and heavy media file types from Feishu sync, upgrade snapshots, and space watcher', async () => {
    const spaceDir = await makeTempDir('czero-sync-excl-');

    // Seed standard space files
    await fs.writeFile(
      path.join(spaceDir, 'profile.json'),
      JSON.stringify({ schemaVersion: '2.0.0', nickname: 'Tester' }),
      'utf-8'
    );
    await fs.writeFile(
      path.join(spaceDir, 'layout.json'),
      JSON.stringify({ schemaVersion: '2.0.0', enabledPacks: ['core-focus'], bentoCards: [] }),
      'utf-8'
    );

    // Seed local media assets & stray media files across directories
    await fs.mkdir(path.join(spaceDir, 'media', 'douyin-collector'), { recursive: true });
    await fs.writeFile(
      path.join(spaceDir, 'media', 'douyin-collector', 'm-abc123.mp4'),
      Buffer.alloc(4096, 0x41)
    );
    await fs.writeFile(
      path.join(spaceDir, 'media', 'douyin-collector', 'm-abc123.meta.json'),
      JSON.stringify({ localOnly: true })
    );
    await fs.mkdir(path.join(spaceDir, 'data', 'douyin-collector'), { recursive: true });
    await fs.writeFile(
      path.join(spaceDir, 'data', 'douyin-collector', 'items.json'),
      JSON.stringify({ items: [] })
    );
    await fs.writeFile(
      path.join(spaceDir, 'data', 'douyin-collector', 'stray-video.mp4'),
      Buffer.alloc(1024, 0x42)
    );
    await fs.writeFile(
      path.join(spaceDir, 'data', 'douyin-collector', 'raw-audio.mp3'),
      Buffer.alloc(1024, 0x43)
    );
    await fs.mkdir(path.join(spaceDir, 'kb', 'sources', 'douyin-collector', '2026-12'), {
      recursive: true
    });
    await fs.writeFile(
      path.join(spaceDir, 'kb', 'sources', 'douyin-collector', '2026-12', 'doc-1.md'),
      '# Normal markdown note\n'
    );
    await fs.writeFile(
      path.join(spaceDir, 'kb', 'sources', 'douyin-collector', '2026-12', 'clip.mp4'),
      Buffer.alloc(2048, 0x44)
    );

    // 1. Exclusion rule unit checks (built-in + custom user extensions)
    expect(isSyncExcludedExtension('video.MP4')).toBe(true);
    expect(isSyncExcludedExtension('podcast.m4a')).toBe(true);
    expect(isSyncExcludedExtension('archive.zip')).toBe(true);
    expect(isSyncExcludedExtension('weights.gguf')).toBe(true);
    expect(isSyncExcludedExtension('notes.md')).toBe(false);
    expect(isSyncExcludedExtension('custom.xyzraw', ['xyzraw'])).toBe(true);

    expect(shouldExcludeFromFeishuSync('media/douyin-collector/m-abc123.mp4')).toEqual({
      excluded: true,
      reason: 'local_only_dir'
    });
    expect(shouldExcludeFromFeishuSync('data/douyin-collector/clip.mov')).toEqual({
      excluded: true,
      reason: 'excluded_extension',
      matchedExtension: '.mov'
    });
    expect(
      shouldExcludeFromFeishuSync('data/douyin-collector/items.json', {
        extraExcludedExtensions: ['.json']
      }).excluded
    ).toBe(true);

    const parsedSyncCfg = FeishuSyncConfigSchema.parse({
      excludedExtensions: ['RAW', '.CustomBin', 'raw']
    });
    expect(parsedSyncCfg.excludedExtensions).toEqual(['.raw', '.custombin']);

    // 2. Core snapshot bundle excludes media/ and all media extensions
    const core = await buildCoreSnapshotBundle(spaceDir, {
      deviceId: 'dev-test-1234',
      includeChatSessions: false
    });
    expect(Object.keys(core.bundle.files)).toContain('data/douyin-collector/items.json');
    expect(Object.keys(core.bundle.files).some((k) => k.includes('media/'))).toBe(false);
    expect(Object.keys(core.bundle.files).some((k) => k.endsWith('.mp4'))).toBe(false);
    expect(Object.keys(core.bundle.files).some((k) => k.endsWith('.mp3'))).toBe(false);

    // 3. KB monthly bundle only packages .md, never .mp4
    const kbBuckets = await buildKbMonthlyBundles(spaceDir);
    expect(kbBuckets).toHaveLength(1);
    expect(kbBuckets[0].fileCount).toBe(1);

    // 4. Local estimate tracks localMediaBytes separately without polluting coreBytes
    const estimate = await estimateLocalSpaceUsage(spaceDir);
    expect(estimate.localMediaBytes).toBe(4096);
    expect(estimate.localMediaFileCount).toBe(1);

    // 5. Upgrade snapshot backup excludes media/ and .mp4/.mp3 files
    const snap = await snapshotSpace(spaceDir);
    await expect(
      fs.access(path.join(snap.backupDir, 'media', 'douyin-collector', 'm-abc123.mp4'))
    ).rejects.toThrow();
    await expect(
      fs.access(path.join(snap.backupDir, 'data', 'douyin-collector', 'stray-video.mp4'))
    ).rejects.toThrow();
    await expect(
      fs.access(path.join(snap.backupDir, 'data', 'douyin-collector', 'items.json'))
    ).resolves.toBeUndefined();

    // 6. Chokidar watcher ignores media/ and .runtime/
    expect(isIgnoredWatchPath(path.join(spaceDir, 'media', 'douyin-collector', 'm-abc123.mp4'))).toBe(
      true
    );
    expect(isIgnoredWatchPath(path.join(spaceDir, '.runtime', 'plugin-events.jsonl'))).toBe(true);
  });

  it('enforces zero-trust permission boundaries, blocks cross-plugin spoofing/SSRF, prevents infinite loops, and supports offline catch-up', async () => {
    const spaceDir = await makeTempDir('czero-bus-sec-');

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

    // Seed a private email doc into KB that no media plugin should ever read
    const emailRes = await server.kb.upsertDocuments([
      {
        connectorId: 'email-imap',
        sourceType: 'email',
        externalId: 'mail:secret-1',
        title: '机密薪资与合同邮件',
        content: '这是绝不能泄露给第三方插件的私人邮件正文。',
        occurredAt: new Date().toISOString()
      }
    ]);
    const privateEmailDocId = emailRes.docIds[0];

    // SSRF guard unit checks
    expect(
      resolvePluginWebhookTargetUrl('https://evil.example.com/exfil', {
        kind: 'remote-url',
        url: 'http://127.0.0.1:5302',
        useProxy: false,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      })
    ).toBeNull();
    expect(
      resolvePluginWebhookTargetUrl('http://169.254.169.254/latest/meta-data', {
        kind: 'remote-url',
        url: 'http://127.0.0.1:5302',
        useProxy: false,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      })
    ).toBeNull();
    expect(
      resolvePluginWebhookTargetUrl('/hooks/video', {
        kind: 'remote-url',
        url: 'http://127.0.0.1:5302',
        useProxy: false,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      })
    ).toBe('http://127.0.0.1:5302/hooks/video');

    // Register plugin-a (produces media.video AND also consumes video.analysis -> tests cycle breaking!)
    const regA = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'plugin-a',
        name: '采集端 A',
        description: 'Producer A',
        slots: {
          bentoCards: [{ id: 'feed', title: '列表', mold: 'markdown-note' }],
          kb: { enabled: true, defaultSourceType: 'media.video' },
          dataBus: {
            version: 1,
            produces: [{ dataType: 'media.video', includesMedia: true }],
            consumes: [{ dataTypes: ['video.analysis'], delivery: 'pull' }]
          }
        },
        permissions: [
          'cards:write:self',
          'kb:write:self',
          'kb:read',
          'media:write:self',
          'events:consume'
        ]
      })
    });
    const tokenA = ((await regA.json()) as { ingestToken: string }).ingestToken;

    // Register plugin-b (consumes media.video WITHOUT media:read, and points webhook to an offline port!)
    const regB = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'plugin-b',
        name: '解析端 B',
        description: 'Consumer B without media permission',
        slots: {
          workspace: { kind: 'remote-url', url: 'http://127.0.0.1:1' },
          bentoCards: [{ id: 'out', title: '输出', mold: 'markdown-note' }],
          kb: { enabled: true, defaultSourceType: 'video.analysis' },
          dataBus: {
            version: 1,
            produces: [{ dataType: 'video.analysis' }],
            consumes: [
              {
                dataTypes: ['media.*'],
                delivery: 'both',
                webhookPath: '/hooks/offline',
                includeMedia: false
              }
            ]
          }
        },
        permissions: ['cards:write:self', 'kb:write:self', 'kb:read', 'events:consume']
      })
    });
    const tokenB = ((await regB.json()) as { ingestToken: string }).ingestToken;

    // Blocked executable upload (.html / .sh)
    const htmlUpload = await fetch(`${baseUrl}/api/plugins/plugin-a/media`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'text/html',
        'X-CZero-Filename': 'evil.html'
      },
      body: '<script>alert(1)</script>'
    });
    expect(htmlUpload.status).toBe(400);

    // Valid media upload by plugin-a
    const mp4Upload = await fetch(`${baseUrl}/api/plugins/plugin-a/media`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'video/mp4',
        'X-CZero-Filename': 'demo.mp4'
      },
      body: Buffer.from('mp4-bytes-secure-test')
    });
    expect(mp4Upload.status).toBe(201);
    const mediaAsset = ((await mp4Upload.json()) as { asset: { mediaRef: string; assetId: string } })
      .asset;

    // Producer A ingests while Consumer B's webhook is offline -> producer still succeeds (200)
    const ingA = await fetch(`${baseUrl}/api/plugins/plugin-a/ingest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        documents: [
          {
            externalId: 'vid-1',
            sourceType: 'media.video',
            title: '离线兜底测试视频',
            content: '视频元信息',
            mediaRefs: [mediaAsset.mediaRef]
          }
        ]
      })
    });
    expect(ingA.status).toBe(200);
    const ingABody = (await ingA.json()) as {
      ingestedDocIds: string[];
      emittedEventIds: string[];
    };
    await server.pluginManager.flushBusDispatches();

    // Consumer B catches up via pull -> receives event, but mediaRefs are STRIPPED (no media:read!)
    const pullB = await fetch(`${baseUrl}/api/plugins/plugin-b/bus/events`, {
      headers: { Authorization: `Bearer ${tokenB}` }
    });
    expect(pullB.status).toBe(200);
    const pullBBody = (await pullB.json()) as {
      events: Array<{ eventId: string; mediaRefs: string[] }>;
    };
    expect(pullBBody.events).toHaveLength(1);
    expect(pullBBody.events[0].mediaRefs).toEqual([]);

    // Consumer B CANNOT read plugin-a's media (403)
    const forbiddenMedia = await fetch(
      `${baseUrl}/api/plugins/plugin-b/media/plugin-a/${mediaAsset.assetId}`,
      { headers: { Authorization: `Bearer ${tokenB}` } }
    );
    expect(forbiddenMedia.status).toBe(403);

    // Consumer B CANNOT read private email-imap KB doc (403) and /kb/query never leaks it
    const forbiddenEmail = await fetch(
      `${baseUrl}/api/plugins/plugin-b/kb/docs/${encodeURIComponent(privateEmailDocId)}`,
      { headers: { Authorization: `Bearer ${tokenB}` } }
    );
    expect(forbiddenEmail.status).toBe(403);

    const queryB = await fetch(`${baseUrl}/api/plugins/plugin-b/kb/query`, {
      headers: { Authorization: `Bearer ${tokenB}` }
    });
    const queryBBody = (await queryB.json()) as { documents: Array<{ id: string }> };
    expect(queryBBody.documents.some((d) => d.id === privateEmailDocId)).toBe(false);
    expect(queryBBody.documents.some((d) => d.id === ingABody.ingestedDocIds[0])).toBe(true);

    // Consumer B CANNOT spoof plugin-a's mediaRef during ingest (403)
    const spoofIngest = await fetch(`${baseUrl}/api/plugins/plugin-b/ingest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenB}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        documents: [
          {
            externalId: 'spoof-1',
            sourceType: 'video.analysis',
            title: '试图冒用素材',
            content: 'test',
            mediaRefs: [mediaAsset.mediaRef]
          }
        ]
      })
    });
    expect(spoofIngest.status).toBe(403);

    // Cycle breaking: Consumer B publishes video.analysis derived from A's event ->
    // Producer A is already in lineage.visitedPlugins so A MUST NOT receive it back!
    const derivedB = await fetch(`${baseUrl}/api/plugins/plugin-b/ingest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenB}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        documents: [
          {
            externalId: 'derived-1',
            sourceType: 'video.analysis',
            title: '分析产物',
            content: '结构化摘要',
            derivedFromDocId: ingABody.ingestedDocIds[0],
            parentEventId: ingABody.emittedEventIds[0]
          }
        ]
      })
    });
    expect(derivedB.status).toBe(200);

    const pullA = await fetch(`${baseUrl}/api/plugins/plugin-a/bus/events`, {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    const pullABody = (await pullA.json()) as { events: unknown[] };
    expect(pullABody.events).toHaveLength(0);
  });

  it('exposes Plugin DataBus authoring contract in MCP catalog, prompts, and forward-compatible schemas', async () => {
    const spaceDir = await makeTempDir('czero-bus-mcp-');

    // Legacy v2 manifest without dataBus still parses cleanly
    const legacy = PluginManifestSchema.parse({
      schemaVersion: '2.0.0',
      id: 'legacy-board',
      name: '旧版板块',
      description: '向后兼容验证',
      slots: {
        bentoCards: [
          {
            id: 'notes',
            title: '随笔',
            mold: 'markdown-note',
            dataFile: 'notes.md'
          }
        ]
      }
    });
    expect(legacy.slots.dataBus).toBeUndefined();
    expect(legacy.permissions).toEqual(['cards:write:self', 'kb:write:self']);

    // Future v2 dataBus manifest with unknown extension fields passes through losslessly
    const future = PluginManifestSchema.parse({
      schemaVersion: '2.0.0',
      id: 'future-board',
      name: '未来扩展板块',
      description: '前向兼容透传验证',
      slots: {
        bentoCards: [
          {
            id: 'notes',
            title: '随笔',
            mold: 'markdown-note',
            dataFile: 'notes.md'
          }
        ],
        dataBus: {
          version: 2,
          futurePipelineTag: 'preserve-me',
          produces: [{ dataType: 'media.video', includesMedia: true, futureField: 42 }]
        }
      }
    });
    expect((future.slots.dataBus as Record<string, unknown>)?.futurePipelineTag).toBe(
      'preserve-me'
    );

    // MCP createCustomPack supports additive slots.dataBus & permissions
    const created = await createCustomPack(
      { repoRoot: REPO_ROOT, spaceDir },
      {
        id: 'hobby-douyin-capture',
        name: '抖音采集站',
        icon: 'cinema',
        accentToken: 'coral',
        description: '本地采集抖音视频并交由下游拆解。',
        slots: {
          kb: { enabled: true, defaultSourceType: 'media.video', defaultTags: ['抖音'] },
          dataBus: {
            version: 1,
            produces: [{ dataType: 'media.video', includesMedia: true }]
          }
        },
        permissions: ['cards:write:self', 'kb:write:self', 'media:write:self'],
        cards: [
          {
            id: 'video-inbox',
            title: '视频暂存',
            mold: 'markdown-note',
            defaultSize: '2x1',
            homeFeatured: true
          }
        ]
      }
    );
    expect(created.ok).toBe(true);

    // MCP catalog surfaces pluginInteropSpec & registered plugin's dataBus
    const catalog = await getCatalogInfo(
      { repoRoot: REPO_ROOT, spaceDir },
      { section: 'all' }
    );
    expect(catalog.moduleDesignSpec?.pluginInteropSpec.localOnlyMediaPolicy.directory).toBe(
      'my-space/media/<plugin-id>/'
    );
    const listed = catalog.plugins?.find((p) => p.id === 'hobby-douyin-capture');
    expect(listed?.slots.dataBus?.produces[0]?.dataType).toBe('media.video');

    // Prompt builders clearly carry the authoring contract for creators/Agents
    expect(MODULE_DESIGN_SPEC.pluginInteropSpec.schemaVersion).toBe(1);
    expect(formatModuleDesignSpecForPrompt()).toContain('slots.dataBus');
    expect(formatModuleDesignSpecForPrompt()).toContain('my-space/media/');
    expect(buildPackCreationPrompt('做一个抖音视频采集插件')).toContain('slots.dataBus');
    expect(buildPackCreationPrompt('做一个抖音视频采集插件')).toContain('飞书同步已自动');
  });
});
