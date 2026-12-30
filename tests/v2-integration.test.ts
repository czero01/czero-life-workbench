import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../core/schema/index.js';
import {
  createWorkbenchServer,
  isLoopbackRemoteAddress
} from '../core/server/index.js';

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) {
      await fn();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

interface SseClient {
  events: Array<{ event: string; data: Record<string, unknown> }>;
  waitForEvent: (
    eventName: string,
    predicate?: (data: Record<string, unknown>) => boolean,
    timeoutMs?: number
  ) => Promise<{ event: string; data: Record<string, unknown> }>;
  close: () => void;
}

async function openSse(url: string): Promise<SseClient> {
  return await new Promise((resolve, reject) => {
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const listeners = new Set<() => void>();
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
            waitForEvent: async (eventName, predicate, timeoutMs = 4000) => {
              const findMatch = () =>
                events.find(
                  (e) =>
                    e.event === eventName && (!predicate || predicate(e.data))
                );
              const existing = findMatch();
              if (existing) return existing;

              return await new Promise((resWait, rejWait) => {
                const timer = setTimeout(() => {
                  listeners.delete(check);
                  rejWait(
                    new Error(
                      `Timed out waiting for SSE event "${eventName}". Received: ${events
                        .map((e) => e.event)
                        .join(', ')}`
                    )
                  );
                }, timeoutMs);
                const check = () => {
                  const found = findMatch();
                  if (found) {
                    clearTimeout(timer);
                    listeners.delete(check);
                    resWait(found);
                  }
                };
                listeners.add(check);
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
          let eventName = 'message';
          let dataRaw = '';
          for (const line of frame.split('\n')) {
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
            for (const fn of listeners) fn();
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

function parseSseText(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  const out: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const frame of raw.split('\n\n')) {
    if (!frame.trim() || frame.trim().startsWith(':')) continue;
    let eventName = 'message';
    let dataRaw = '';
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) {
        eventName = line.slice('event:'.length).trim();
      } else if (line.startsWith('data:')) {
        dataRaw += line.slice('data:'.length).trim();
      }
    }
    if (dataRaw) {
      out.push({
        event: eventName,
        data: JSON.parse(dataRaw) as Record<string, unknown>
      });
    }
  }
  return out;
}

describe('v2.0 HTTP + SSE Backend Integration', () => {
  it('verifies demo seed -> KB search/doc/recent/reindex, core-jarvis & czero-editorial discovery, and SSE kb-updated', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-v2-kb-'), 'my-space');

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 50
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const sse = await openSse(`${baseUrl}/api/events`);
    cleanups.push(() => sse.close());

    // 1. /api/workbench discovers core-jarvis pack and czero-editorial theme seamlessly
    const wbRes = await fetch(`${baseUrl}/api/workbench`);
    expect(wbRes.status).toBe(200);
    const wb = (await wbRes.json()) as {
      packs: Array<{ manifest: { id: string } }>;
      themes: Array<{ manifest: { id: string } }>;
    };
    expect(wb.packs.some((p) => p.manifest.id === 'core-jarvis')).toBe(true);
    expect(wb.themes.some((t) => t.manifest.id === 'czero-editorial')).toBe(true);

    // 2. Empty KB reads preserve zero-pollution
    const emptyStats = (await (await fetch(`${baseUrl}/api/kb/stats`)).json()) as {
      ok: boolean;
      totalDocuments: number;
    };
    expect(emptyStats.ok).toBe(true);
    expect(emptyStats.totalDocuments).toBe(0);
    expect(await fs.readdir(spaceDir)).toEqual([]);

    // 3. POST /api/demo/seed populates 16 demo docs, enables core-jarvis, broadcasts kb-updated
    const seedRes = await fetch(`${baseUrl}/api/demo/seed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enableJarvisPack: true })
    });
    expect(seedRes.status).toBe(200);
    const seedJson = (await seedRes.json()) as {
      ok: boolean;
      seededCount: number;
      connectorsCovered: string[];
      jarvisPackEnabled: boolean;
      kbStats: { totalDocuments: number };
    };
    expect(seedJson.ok).toBe(true);
    expect(seedJson.seededCount).toBe(16);
    expect(seedJson.connectorsCovered).toHaveLength(7);
    expect(seedJson.jarvisPackEnabled).toBe(true);
    expect(seedJson.kbStats.totalDocuments).toBe(16);

    const kbUpdatedEvent = await sse.waitForEvent(
      'kb-updated',
      (d) => d.reason === 'demo-seed'
    );
    expect(kbUpdatedEvent.data.seededCount).toBe(16);

    // 4. GET /api/kb/stats & GET /api/kb/recent
    const statsJson = (await (await fetch(`${baseUrl}/api/kb/stats`)).json()) as {
      ok: boolean;
      totalDocuments: number;
      byConnector: Array<{ connectorId: string; documentCount: number }>;
    };
    expect(statsJson.ok).toBe(true);
    expect(statsJson.totalDocuments).toBe(16);
    expect(statsJson.byConnector.length).toBe(7);

    const recentJson = (await (
      await fetch(`${baseUrl}/api/kb/recent?limit=5&connectorId=email-imap`)
    ).json()) as {
      ok: boolean;
      documents: Array<{ id: string; connectorId: string }>;
    };
    expect(recentJson.ok).toBe(true);
    expect(recentJson.documents.length).toBeGreaterThanOrEqual(1);
    expect(recentJson.documents.every((d) => d.connectorId === 'email-imap')).toBe(true);

    // 5. GET & POST /api/kb/search with Chinese bigram query & filters
    const getSearchJson = (await (
      await fetch(
        `${baseUrl}/api/kb/search?q=${encodeURIComponent('星辰科技 报价')}&connectorIds=email-imap&limit=5`
      )
    ).json()) as {
      ok: boolean;
      hits: Array<{ docId: string; snippet: string; connectorId: string }>;
    };
    expect(getSearchJson.ok).toBe(true);
    expect(getSearchJson.hits.length).toBeGreaterThanOrEqual(1);
    expect(getSearchJson.hits[0].connectorId).toBe('email-imap');
    expect(getSearchJson.hits[0].snippet).toContain('<mark>');

    const postSearchRes = await fetch(`${baseUrl}/api/kb/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '月度账单', connectorIds: ['calendar-bills'] })
    });
    expect(postSearchRes.status).toBe(200);
    const postSearchJson = (await postSearchRes.json()) as {
      ok: boolean;
      hits: Array<{ docId: string }>;
    };
    expect(postSearchJson.hits.length).toBeGreaterThanOrEqual(1);

    // 6. GET /api/kb/docs/:docId & 404 on unknown
    const targetDocId = getSearchJson.hits[0].docId;
    const docRes = await fetch(
      `${baseUrl}/api/kb/docs/${targetDocId}?chunkStart=0&chunkEnd=0`
    );
    expect(docRes.status).toBe(200);
    const docJson = (await docRes.json()) as {
      ok: boolean;
      document: { id: string; title: string };
      content: string;
      chunks: unknown[];
    };
    expect(docJson.ok).toBe(true);
    expect(docJson.document.id).toBe(targetDocId);
    expect(docJson.content).toContain('48,000');
    expect(docJson.chunks).toHaveLength(1);

    const missingDocRes = await fetch(`${baseUrl}/api/kb/docs/does-not-exist-999`);
    expect(missingDocRes.status).toBe(404);

    // 7. POST /api/kb/reindex recovers full SQLite FTS5 index after deleting index.sqlite
    srv.kb.close();
    for (const suffix of ['', '-wal', '-shm']) {
      await fs.rm(path.join(spaceDir, 'kb', `index.sqlite${suffix}`), { force: true });
    }
    expect(fsSync.existsSync(path.join(spaceDir, 'kb', 'index.sqlite'))).toBe(false);

    const reindexRes = await fetch(`${baseUrl}/api/kb/reindex`, { method: 'POST' });
    expect(reindexRes.status).toBe(200);
    const reindexJson = (await reindexRes.json()) as {
      ok: boolean;
      indexedDocuments: number;
      stats: { totalDocuments: number };
    };
    expect(reindexJson.ok).toBe(true);
    expect(reindexJson.indexedDocuments).toBe(16);
    expect(reindexJson.stats.totalDocuments).toBe(16);
  });

  it('exports redacted local AI summaries without configuring or importing sessions', async () => {
    const root = await makeTempDir('czero-session-export-');
    const logs = path.join(root, 'logs');
    await fs.mkdir(logs);
    await fs.writeFile(path.join(logs, 'demo.md'), '# 测试笔记\n\n整理一下产品会议讨论的要点 sk-proj-abcde1234567890123456789');
    await fs.writeFile(path.join(logs, 'auth.json'), '{"secret":"DO_NOT_EXPORT"}');
    let remote = '127.0.0.1';
    const srv = createWorkbenchServer({
      port: 0, host: '127.0.0.1', spaceDir: path.join(root, 'space'),
      resolveRemoteAddress: () => remote
    });
    cleanups.push(() => srv.close());
    const base = `http://127.0.0.1:${await srv.start()}/api/connectors`;
    const download = () => fetch(`${base}/agent-logs/export`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { directories: [logs], redactSecrets: false } })
    });
    const res = await download();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/markdown');
    const markdown = await res.text();
    expect(markdown).toContain('产品会议');
    expect(markdown).toContain('[REDACTED]');
    expect(markdown).not.toMatch(/sk-proj-|DO_NOT_EXPORT/);
    expect(markdown).not.toContain(logs);
    const list = await (await fetch(base)).json();
    expect(list.connectors.find((c: { id: string }) => c.id === 'agent-logs'))
      .toMatchObject({ configured: false, totalSyncedDocs: 0 });
    remote = '192.168.1.50';
    expect((await download()).status).toBe(200);
    remote = '203.0.113.50';
    expect((await download()).status).toBe(403);
  });

  it('handles connector config/masking/delete, unsaved test override, sync, 10MB import, manual chat, and strict loopback webhook', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-v2-conn-'), 'my-space');
    const docsDir = await makeTempDir('czero-v2-localdocs-');
    await fs.writeFile(
      path.join(docsDir, 'roadmap.md'),
      '# 2027 产品规划\n\n本地优先工作台将支持全离线知识库检索与插件生态。\n',
      'utf-8'
    );

    let simulatedRemoteIp: string | undefined;
    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 50,
      resolveRemoteAddress: (req) => simulatedRemoteIp ?? req.socket?.remoteAddress
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const sse = await openSse(`${baseUrl}/api/events`);
    cleanups.push(() => sse.close());

    // 1. GET /api/connectors lists all 8 official connectors (7 original + agent-logs)
    const listJson = (await (await fetch(`${baseUrl}/api/connectors`)).json()) as {
      ok: boolean;
      connectors: Array<{ id: string }>;
      healthSummary: { totalConnectors: number };
    };
    expect(listJson.ok).toBe(true);
    expect(listJson.connectors).toHaveLength(8);
    expect(listJson.healthSummary.totalConnectors).toBe(8);

    // 2. POST /api/connectors/:id/test accepts unsaved override BEFORE saving (Wizard Step 3)
    const testRes = await fetch(`${baseUrl}/api/connectors/local-docs/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: { directories: [docsDir] } })
    });
    expect(testRes.status).toBe(200);
    const testJson = (await testRes.json()) as { ok: boolean; summary: string };
    expect(testJson.ok).toBe(true);
    expect(testJson.summary.length).toBeGreaterThan(0);

    // 3. POST /api/connectors/:id/config saves secrets in vault & masks them everywhere
    const saveImapRes = await fetch(`${baseUrl}/api/connectors/email-imap/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        config: { preset: '163', email: 'jarvis@163.com' },
        secrets: { password: 'TOP-SECRET-MAIL-CODE-4422' },
        enabled: false,
        intervalMinutes: 30
      })
    });
    expect(saveImapRes.status).toBe(200);
    const saveImapRaw = await saveImapRes.text();
    expect(saveImapRaw).not.toContain('TOP-SECRET-MAIL-CODE-4422');
    const saveImapJson = JSON.parse(saveImapRaw) as {
      ok: boolean;
      connector: { secrets: { hasSecret: boolean; maskedPreview: string } };
    };
    expect(saveImapJson.connector.secrets.hasSecret).toBe(true);
    expect(saveImapJson.connector.secrets.maskedPreview).toContain('••••');

    await sse.waitForEvent('connector-updated', (d) => d.connectorId === 'email-imap');

    // DELETE /api/connectors/:id/config deletes config & secrets
    const delImapRes = await fetch(`${baseUrl}/api/connectors/email-imap/config`, {
      method: 'DELETE'
    });
    expect(delImapRes.status).toBe(200);
    const delImapJson = (await delImapRes.json()) as {
      ok: boolean;
      connector: { configured: boolean; secrets: { hasSecret: boolean } };
    };
    expect(delImapJson.connector.configured).toBe(false);
    expect(delImapJson.connector.secrets.hasSecret).toBe(false);

    // 4. Configure local-docs & sync -> SSE connector-synced & kb-updated
    await fetch(`${baseUrl}/api/connectors/local-docs/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        config: { directories: [docsDir] },
        enabled: true,
        intervalMinutes: 60
      })
    });
    const syncRes = await fetch(`${baseUrl}/api/connectors/local-docs/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'incremental' })
    });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      ok: boolean;
      stats: { added: number };
      kbStats: { totalDocuments: number };
    };
    expect(syncJson.ok).toBe(true);
    expect(syncJson.stats.added).toBe(1);
    expect(syncJson.kbStats.totalDocuments).toBe(1);
    await sse.waitForEvent('connector-synced', (d) => d.connectorId === 'local-docs');

    // 5. POST /api/connectors/:id/import supports contentText, contentBase64, and >1MB payloads (up to 10MB)
    const bigText = `# 大文档导入测试\n\n关键词：量子手冲咖啡。\n\n${'填充内容段落。'.repeat(70_000)}`;
    expect(Buffer.byteLength(bigText, 'utf-8')).toBeGreaterThan(1024 * 1024);

    // Regular JSON endpoint still enforces 1MB limit
    const oversizeRegular = await fetch(`${baseUrl}/api/kb/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'x'.repeat(1_100_000) })
    });
    expect(oversizeRegular.status).toBe(413);

    const importRes = await fetch(`${baseUrl}/api/connectors/local-docs/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        files: [
          { name: 'large-note.md', contentText: bigText },
          {
            name: 'b64-note.txt',
            contentBase64: Buffer.from('Base64 导入验证：手冲水温 92 度。', 'utf-8').toString(
              'base64'
            )
          }
        ]
      })
    });
    expect(importRes.status).toBe(200);
    const importJson = (await importRes.json()) as {
      ok: boolean;
      importedCount: number;
    };
    expect(importJson.ok).toBe(true);
    expect(importJson.importedCount).toBe(2);

    // 6. POST /api/connectors/chat-stream/manual
    const manualRes = await fetch(`${baseUrl}/api/connectors/chat-stream/manual`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: '客户群讨论纪要',
        text: '张总：下周二下午两点确认最终部署清单。\n林晨：收到，我提前准备好验收脚本。',
        participants: ['张总', '林晨'],
        tags: ['部署']
      })
    });
    expect(manualRes.status).toBe(200);
    const manualJson = (await manualRes.json()) as { ok: boolean; result: { added: number } };
    expect(manualJson.ok).toBe(true);
    expect(manualJson.result.added).toBe(1);

    // 7. POST /api/connectors/chat-stream/webhook: loopback enforcement + token check
    expect(isLoopbackRemoteAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackRemoteAddress('::1')).toBe(true);
    expect(isLoopbackRemoteAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackRemoteAddress('192.168.1.50')).toBe(false);
    expect(isLoopbackRemoteAddress(undefined)).toBe(false);

    await fetch(`${baseUrl}/api/connectors/chat-stream/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        config: { enableWebhook: true },
        secrets: { webhookToken: 'local-hook-secret-77' },
        enabled: true
      })
    });

    // Public/external IP -> 403 LAN_ONLY (private LAN with valid token is allowed)
    simulatedRemoteIp = '203.0.113.50';
    const remoteBlockedRes = await fetch(`${baseUrl}/api/connectors/chat-stream/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-czero-webhook-token': 'local-hook-secret-77'
      },
      body: JSON.stringify({
        title: '远程尝试',
        messages: [{ sender: '外部', content: '不应该入库' }]
      })
    });
    expect(remoteBlockedRes.status).toBe(403);
    const remoteBlockedJson = (await remoteBlockedRes.json()) as { error: { code: string } };
    expect(remoteBlockedJson.error.code).toBe('LAN_ONLY');
    simulatedRemoteIp = undefined;

    // Loopback with wrong token -> 403
    const badTokenRes = await fetch(`${baseUrl}/api/connectors/chat-stream/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-czero-webhook-token': 'wrong-token'
      },
      body: JSON.stringify({
        title: '错误令牌测试',
        messages: [{ sender: 'A', content: 'hello' }]
      })
    });
    expect(badTokenRes.status).toBe(403);

    // Loopback with valid token -> 200
    const webhookRes = await fetch(`${baseUrl}/api/connectors/chat-stream/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-czero-webhook-token': 'local-hook-secret-77'
      },
      body: JSON.stringify({
        title: '本机自动化推送对话',
        messages: [{ sender: '小助手', content: '今日周会定在 16:30，主题为知识库优化。' }]
      })
    });
    expect(webhookRes.status).toBe(200);
    const webhookJson = (await webhookRes.json()) as { ok: boolean; ingestedCount: number };
    expect(webhookJson.ok).toBe(true);
    expect(webhookJson.ingestedCount).toBe(1);
  });

  it('supports chat CLIs, session CRUD, custom CLI SSE streaming & disconnect abort, scheduler autopilot/briefing, MCP configs, and live doctor', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-v2-chat-'), 'my-space');
    const mockCliDir = await makeTempDir('czero-v2-mock-cli-');

    const mockCliScript = path.join(mockCliDir, 'mock-agent.mjs');
    await fs.writeFile(
      mockCliScript,
      [
        'const prompt = process.argv[2] ?? "";',
        'console.log("你好，已检索到星辰科技报价 ¥48,000 [doc:demo-doc-1]。");',
        'console.log("收到问题长度：" + prompt.length);'
      ].join('\n'),
      'utf-8'
    );

    const slowCliScript = path.join(mockCliDir, 'slow-agent.mjs');
    await fs.writeFile(
      slowCliScript,
      [
        'console.log("开始思考...");',
        'setInterval(() => { console.log("tick"); }, 5000);'
      ].join('\n'),
      'utf-8'
    );

    let briefingCalls = 0;
    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 50,
      runBriefing: async () => {
        briefingCalls += 1;
        return {
          ok: true,
          summary: `第 ${briefingCalls} 次晨报已生成并回写工作台。`,
          adapterId: 'custom',
          durationMs: 12
        };
      }
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. GET /api/chat/clis
    const clisJson = (await (await fetch(`${baseUrl}/api/chat/clis`)).json()) as {
      ok: boolean;
      clis: Array<{ id: string }>;
      fallbackAdvice: { supportedGuiClients: string[] };
    };
    expect(clisJson.ok).toBe(true);
    expect(clisJson.clis.map((c) => c.id)).toEqual(
      expect.arrayContaining(['codex', 'claude', 'opencode', 'gemini'])
    );
    expect(clisJson.fallbackAdvice.supportedGuiClients).toContain('WorkBuddy');

    // 2. Chat sessions CRUD
    const createSessJson = (await (
      await fetch(`${baseUrl}/api/chat/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: '测试会话', adapterId: 'custom' })
      })
    ).json()) as { ok: boolean; session: { id: string; title: string } };
    expect(createSessJson.ok).toBe(true);
    const sessionId = createSessJson.session.id;

    const listSessJson = (await (await fetch(`${baseUrl}/api/chat/sessions`)).json()) as {
      ok: boolean;
      sessions: Array<{ id: string }>;
    };
    expect(listSessJson.sessions.some((s) => s.id === sessionId)).toBe(true);

    // 3. POST /api/chat/stream with mock custom CLI streams SSE agent-event & persists turn
    const streamRes = await fetch(`${baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        adapterId: 'custom',
        message: '帮我查星辰科技报价',
        customCommand: `"${process.execPath}" "${mockCliScript}" "{{prompt}}"`,
        attachedContext: [
          {
            docId: 'demo-doc-1',
            title: '星辰科技报价单',
            snippet: '项目总报价 ¥48,000',
            sourceLabel: '邮箱'
          }
        ]
      })
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('content-type')).toContain('text/event-stream');
    const sseEvents = parseSseText(await streamRes.text());
    expect(sseEvents.every((e) => e.event === 'agent-event')).toBe(true);
    expect(sseEvents.some((e) => e.data.type === 'status')).toBe(true);
    expect(sseEvents.some((e) => e.data.type === 'text_delta')).toBe(true);
    expect(sseEvents.some((e) => e.data.type === 'citation')).toBe(true);
    const doneEvent = sseEvents.find((e) => e.data.type === 'done');
    expect(doneEvent).toBeDefined();
    expect(String(doneEvent?.data.fullText)).toContain('48,000');

    // Session persisted both user and assistant messages
    const detailSessJson = (await (
      await fetch(`${baseUrl}/api/chat/sessions/${sessionId}`)
    ).json()) as {
      ok: boolean;
      session: { messages: Array<{ role: string; content: string }> };
    };
    expect(detailSessJson.session.messages).toHaveLength(2);
    expect(detailSessJson.session.messages[0].role).toBe('user');
    expect(detailSessJson.session.messages[1].role).toBe('assistant');
    expect(detailSessJson.session.messages[1].content).toContain('48,000');

    // Client disconnect abort test on slow CLI
    const abortCtrl = new AbortController();
    const slowReqPromise = fetch(`${baseUrl}/api/chat/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: abortCtrl.signal,
      body: JSON.stringify({
        adapterId: 'custom',
        message: '长耗时任务',
        customCommand: `"${process.execPath}" "${slowCliScript}"`
      })
    });
    const slowRes = await slowReqPromise;
    const reader = slowRes.body!.getReader();
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    abortCtrl.abort();
    await reader.cancel().catch(() => undefined);

    // Delete session & confirm 404
    const delSessRes = await fetch(`${baseUrl}/api/chat/sessions/${sessionId}`, {
      method: 'DELETE'
    });
    expect(delSessRes.status).toBe(200);
    const afterDelRes = await fetch(`${baseUrl}/api/chat/sessions/${sessionId}`);
    expect(afterDelRes.status).toBe(404);

    // 4. Tiered Scheduler: state -> autopilot -> briefing (new-doc gate + execution + daily cap)
    const schedStateJson = (await (
      await fetch(`${baseUrl}/api/scheduler/state`)
    ).json()) as {
      ok: boolean;
      running: boolean;
      state: { autopilot: { enabled: boolean; maxDailyRuns: number } };
    };
    expect(schedStateJson.ok).toBe(true);
    expect(schedStateJson.running).toBe(true);
    expect(schedStateJson.state.autopilot.enabled).toBe(false);

    const autopilotJson = (await (
      await fetch(`${baseUrl}/api/scheduler/autopilot`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          scheduleHours: ['08:30'],
          maxDailyRuns: 1,
          onlyWhenNewDocs: true
        })
      })
    ).json()) as {
      ok: boolean;
      autopilot: { enabled: boolean; scheduleHours: string[]; maxDailyRuns: number };
    };
    expect(autopilotJson.ok).toBe(true);
    expect(autopilotJson.autopilot.enabled).toBe(true);
    expect(autopilotJson.autopilot.maxDailyRuns).toBe(1);

    // Briefing on empty KB is skipped by new-doc gate (0 CLI quota used)
    const skippedEmptyJson = (await (
      await fetch(`${baseUrl}/api/scheduler/briefing`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({})
      })
    ).json()) as {
      ok: boolean;
      outcome: { status: string; reason: string };
    };
    expect(skippedEmptyJson.ok).toBe(true);
    expect(skippedEmptyJson.outcome.status).toBe('skipped');
    expect(skippedEmptyJson.outcome.reason).toBe('no_new_docs');
    expect(briefingCalls).toBe(0);

    // Seed demo docs -> briefing runs once -> second call hits daily cap!
    await fetch(`${baseUrl}/api/demo/seed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    });

    const firstBriefingJson = (await (
      await fetch(`${baseUrl}/api/scheduler/briefing`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({})
      })
    ).json()) as {
      ok: boolean;
      outcome: { status: string; dailyRunCount: number };
    };
    expect(firstBriefingJson.ok).toBe(true);
    expect(firstBriefingJson.outcome.status).toBe('success');
    expect(firstBriefingJson.outcome.dailyRunCount).toBe(1);
    expect(briefingCalls).toBe(1);

    const cappedBriefingJson = (await (
      await fetch(`${baseUrl}/api/scheduler/briefing`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({})
      })
    ).json()) as {
      ok: boolean;
      outcome: { status: string; reason: string };
    };
    expect(cappedBriefingJson.ok).toBe(true);
    expect(cappedBriefingJson.outcome.status).toBe('skipped');
    expect(cappedBriefingJson.outcome.reason).toBe('daily_cap_reached');
    expect(briefingCalls).toBe(1);

    // 5. GET /api/mcp-configs
    const mcpCfgJson = (await (
      await fetch(`${baseUrl}/api/mcp-configs?client=opencode`)
    ).json()) as {
      ok: boolean;
      clients: Array<{ id: string; copyContent: string }>;
    };
    expect(mcpCfgJson.ok).toBe(true);
    expect(mcpCfgJson.clients).toHaveLength(1);
    expect(mcpCfgJson.clients[0].id).toBe('opencode');

    // 6. GET /api/doctor runs live diagnostics against boundPort
    const doctorRes = await fetch(`${baseUrl}/api/doctor`);
    expect(doctorRes.status).toBe(200);
    const doctorJson = (await doctorRes.json()) as {
      port: number;
      checks: Array<{ id: string; status: string; details?: Record<string, unknown> }>;
    };
    expect(doctorJson.port).toBe(port);
    const sqliteCheck = doctorJson.checks.find((c) => c.id === 'node-sqlite');
    expect(sqliteCheck?.status).toBe('pass');
    const portCheck = doctorJson.checks.find((c) => c.id === 'server-port');
    expect(portCheck?.status).toBe('pass');
    expect(portCheck?.details?.state).toBe('running');
  });

  it('supports /api/agents/status, /api/agents/link (dryRun + manual), /api/agents/preferences, default model fallback in /api/agent/chat/stream, and /api/onboarding/discovery + prompts', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-v2-onboard-'), 'my-space');
    const mockCliDir = await makeTempDir('czero-v2-model-cli-');

    const modelEchoCli = path.join(mockCliDir, 'echo-model.mjs');
    await fs.writeFile(
      modelEchoCli,
      [
        'const model = process.argv[2] ?? "";',
        'const prompt = process.argv[3] ?? "";',
        'const depthArg = process.argv[4] ?? "";',
        'const depthEnv = process.env.CZERO_THINKING_DEPTH ?? "";',
        'console.log("USED_MODEL=" + model + " USED_THINKING=" + depthEnv + " ARG_THINKING=" + depthArg + " PROMPT_LEN=" + prompt.length);'
      ].join('\n'),
      'utf-8'
    );

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 50
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Zero-pollution discovery & prompts on fresh space
    const discRes = await fetch(`${baseUrl}/api/onboarding/discovery`);
    expect(discRes.status).toBe(200);
    const discJson = (await discRes.json()) as {
      ok: boolean;
      discovery: {
        obsidianVaults: unknown[];
        localDocsFolders: unknown[];
        agentLogSources: unknown[];
        externalFeedPresets: Array<{ id: string; name: string }>;
      };
      kbStats: { totalDocuments: number };
      connectorHealth: { totalConnectors: number };
      packs: { enabledPacks: string[]; officialPacks: Array<{ id: string }> };
    };
    expect(discJson.ok).toBe(true);
    expect(discJson.discovery.externalFeedPresets.length).toBeGreaterThanOrEqual(4);
    expect(discJson.kbStats.totalDocuments).toBe(0);
    expect(discJson.connectorHealth.totalConnectors).toBe(8);
    expect(Array.isArray(discJson.packs.officialPacks)).toBe(true);
    expect(Array.isArray(discJson.packs.enabledPacks)).toBe(true);
    expect(await fs.readdir(spaceDir)).toEqual([]);

    const promptsRes = await fetch(
      `${baseUrl}/api/onboarding/prompts?hobby=${encodeURIComponent('胶片摄影')}&agentName=Antigravity&mode=gui`
    );
    expect(promptsRes.status).toBe(200);
    const promptsJson = (await promptsRes.json()) as {
      ok: boolean;
      prompts: Record<
        string,
        {
          id: string;
          systemPrompt: string;
          copyPrompt: string;
          suggestedUserMessage: string;
          recommendedTools: string[];
        }
      >;
    };
    expect(promptsJson.ok).toBe(true);
    expect(Object.keys(promptsJson.prompts)).toEqual(
      expect.arrayContaining([
        'knowledge-onboarding',
        'hobby-crafting',
        'full-zero-barrier-setup',
        'craft-single-module'
      ])
    );
    expect(promptsJson.prompts['knowledge-onboarding'].systemPrompt).toContain(
      'connector_discover'
    );
    expect(promptsJson.prompts['hobby-crafting'].copyPrompt).toContain('胶片摄影');
    expect(promptsJson.prompts['knowledge-onboarding'].systemPrompt).toContain('Antigravity');

    // 2. GET /api/agents/status & /api/agent/clis alias
    const statusRes = await fetch(`${baseUrl}/api/agents/status`);
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      ok: boolean;
      agents: Array<{ id: string; recommendedModels: unknown[] }>;
      clis: Array<{ id: string }>;
      agentPreferences: { defaultModels: Record<string, string>; linkedAgents: string[] };
    };
    expect(statusJson.ok).toBe(true);
    expect(statusJson.agents.map((a) => a.id)).toEqual(
      expect.arrayContaining([
        'codex',
        'antigravity',
        'claude',
        'opencode',
        'gemini',
        'cursor',
        'workbuddy',
        'claude-desktop',
        'deepseek-harness'
      ])
    );
    expect(statusJson.agentPreferences.linkedAgents).toEqual([]);

    const invalidAgent = await fetch(`${baseUrl}/api/agents/models?agentId=unknown`);
    expect(invalidAgent.status).toBe(400);
    const desktopModels = await fetch(`${baseUrl}/api/agents/models?agentId=workbuddy`);
    expect(await desktopModels.json()).toEqual({
      ok: true, agentId: 'workbuddy', status: 'unsupported', models: []
    });

    const aliasClisRes = await fetch(`${baseUrl}/api/agent/clis`);
    expect(aliasClisRes.status).toBe(200);
    const aliasClisJson = (await aliasClisRes.json()) as {
      ok: boolean;
      clis: Array<{ id: string }>;
      agentPreferences: { defaultModels: Record<string, string> };
    };
    expect(aliasClisJson.ok).toBe(true);
    expect(aliasClisJson.clis.length).toBeGreaterThanOrEqual(4);

    // 3. POST /api/agents/link (dryRun avoids mutating host HOME, manual client returns copy snippet)
    const dryLinkRes = await fetch(`${baseUrl}/api/agents/link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'codex', dryRun: true })
    });
    expect(dryLinkRes.status).toBe(200);
    const dryLinkJson = (await dryLinkRes.json()) as {
      ok: boolean;
      agentId: string;
      configSnippet: string;
    };
    expect(dryLinkJson.ok).toBe(true);
    expect(dryLinkJson.agentId).toBe('codex');
    expect(dryLinkJson.configSnippet).toContain('czero_workbench');

    const manualLinkRes = await fetch(`${baseUrl}/api/agents/link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'workbuddy' })
    });
    expect(manualLinkRes.status).toBe(200);
    const manualLinkJson = (await manualLinkRes.json()) as {
      ok: boolean;
      mode: string;
      linked: boolean;
      instructions: string[];
      configSnippet: string;
    };
    expect(manualLinkJson.ok).toBe(true);
    expect(manualLinkJson.mode).toBe('manual');
    expect(manualLinkJson.linked).toBe(false);
    expect(manualLinkJson.instructions.length).toBeGreaterThan(0);

    // 4. PATCH /api/agents/preferences persists defaultAdapter, defaultModels & thinkingDepth cleanly in profile.json
    const prefRes = await fetch(`${baseUrl}/api/agents/preferences`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        defaultAdapter: 'custom',
        defaultModels: {
          codex: 'gpt-5.4',
          custom: 'my-saved-default-model'
        },
        defaultThinkingDepth: 'medium',
        thinkingDepthByAgent: {
          codex: 'xhigh',
          custom: 'high'
        },
        linkedAgents: ['codex', 'antigravity']
      })
    });
    expect(prefRes.status).toBe(200);
    const prefJson = (await prefRes.json()) as {
      ok: boolean;
      agentPreferences: {
        defaultAdapter?: string;
        defaultModels: Record<string, string>;
        defaultThinkingDepth?: string;
        thinkingDepthByAgent: Record<string, string>;
        linkedAgents: string[];
      };
    };
    expect(prefJson.ok).toBe(true);
    expect(prefJson.agentPreferences.defaultAdapter).toBe('custom');
    expect(prefJson.agentPreferences.defaultModels.codex).toBe('gpt-5.4');
    expect(prefJson.agentPreferences.defaultModels.custom).toBe('my-saved-default-model');
    expect(prefJson.agentPreferences.defaultThinkingDepth).toBe('medium');
    expect(prefJson.agentPreferences.thinkingDepthByAgent).toEqual({
      codex: 'xhigh',
      custom: 'high'
    });
    expect(prefJson.agentPreferences.linkedAgents).toEqual(['codex', 'antigravity']);

    // GET /api/agents/status & /api/chat/clis both surface persisted thinking depth settings
    const statusAfterPrefRes = await fetch(`${baseUrl}/api/agents/status`);
    const statusAfterPrefJson = (await statusAfterPrefRes.json()) as {
      agentPreferences: {
        defaultThinkingDepth?: string;
        thinkingDepthByAgent: Record<string, string>;
      };
    };
    expect(statusAfterPrefJson.agentPreferences.defaultThinkingDepth).toBe('medium');
    expect(statusAfterPrefJson.agentPreferences.thinkingDepthByAgent.custom).toBe('high');

    const clisAfterPrefRes = await fetch(`${baseUrl}/api/chat/clis`);
    const clisAfterPrefJson = (await clisAfterPrefRes.json()) as {
      agentPreferences: {
        defaultThinkingDepth?: string;
        thinkingDepthByAgent: Record<string, string>;
      };
    };
    expect(clisAfterPrefJson.agentPreferences.defaultThinkingDepth).toBe('medium');
    expect(clisAfterPrefJson.agentPreferences.thinkingDepthByAgent.codex).toBe('xhigh');

    // POST /api/agents/link with thinkingDepth persists per-agent depth even for manual clients
    const linkWithDepthRes = await fetch(`${baseUrl}/api/agents/link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'workbuddy', thinkingDepth: 'low' })
    });
    expect(linkWithDepthRes.status).toBe(200);
    const linkWithDepthJson = (await linkWithDepthRes.json()) as {
      ok: boolean;
      agentPreferences: { thinkingDepthByAgent: Record<string, string> };
    };
    expect(linkWithDepthJson.ok).toBe(true);
    expect(linkWithDepthJson.agentPreferences.thinkingDepthByAgent.workbuddy).toBe('low');

    // 5. POST /api/agent/chat/stream honors saved defaultModels[adapterId] & thinkingDepthByAgent[adapterId]
    const streamRes = await fetch(`${baseUrl}/api/agent/chat/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        adapterId: 'custom',
        message: '测试自动应用默认模型与思考深度',
        customCommand: `"${process.execPath}" "${modelEchoCli}" "{{model}}" "{{prompt}}" "{{thinkingDepth}}"`
      })
    });
    expect(streamRes.status).toBe(200);
    const streamEvents = parseSseText(await streamRes.text());
    const doneEvt = streamEvents.find((e) => e.data.type === 'done');
    expect(String(doneEvt?.data.fullText)).toContain('USED_MODEL=my-saved-default-model');
    expect(String(doneEvt?.data.fullText)).toContain('USED_THINKING=high');
    expect(String(doneEvt?.data.fullText)).toContain('ARG_THINKING=high');

    // Explicit per-request thinkingDepth overrides saved agent preference
    const overrideStreamRes = await fetch(`${baseUrl}/api/agent/chat/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        adapterId: 'custom',
        thinkingDepth: 'low',
        message: '测试单次覆盖思考深度',
        customCommand: `"${process.execPath}" "${modelEchoCli}" "{{model}}" "{{prompt}}" "{{thinkingDepth}}"`
      })
    });
    expect(overrideStreamRes.status).toBe(200);
    const overrideEvents = parseSseText(await overrideStreamRes.text());
    const overrideDone = overrideEvents.find((e) => e.data.type === 'done');
    expect(String(overrideDone?.data.fullText)).toContain('USED_THINKING=low');
    expect(String(overrideDone?.data.fullText)).toContain('ARG_THINKING=low');

    // Clearing a model or thinkingDepth entry with null removes it cleanly
    const clearPrefRes = await fetch(`${baseUrl}/api/agents/preferences`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        defaultModels: { codex: null },
        thinkingDepthByAgent: { codex: null }
      })
    });
    const clearPrefJson = (await clearPrefRes.json()) as {
      ok: boolean;
      agentPreferences: {
        defaultModels: Record<string, string>;
        thinkingDepthByAgent: Record<string, string>;
      };
    };
    expect(clearPrefJson.ok).toBe(true);
    expect(clearPrefJson.agentPreferences.defaultModels.codex).toBeUndefined();
    expect(clearPrefJson.agentPreferences.defaultModels.custom).toBe('my-saved-default-model');
    expect(clearPrefJson.agentPreferences.thinkingDepthByAgent.codex).toBeUndefined();
    expect(clearPrefJson.agentPreferences.thinkingDepthByAgent.custom).toBe('high');
  });
});
