import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MOLD_IDS,
  type PackCardDef,
  ProfileSchema,
  buildEmptyMoldPayload,
  parseMarkdownNoteFile,
  resolveRepoRoot,
  serializeMarkdownNoteFile,
  validateMoldPayload
} from '../core/schema/index.js';
import { createWorkbenchServer } from '../core/server/index.js';
import { formatLocalDateKey } from '../core/server/local-briefing.js';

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

async function listFilesRecursive(dirPath: string, relPrefix = ''): Promise<string[]> {
  const out: string[] = [];
  if (!fsSync.existsSync(dirPath)) return out;
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const abs = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFilesRecursive(abs, rel)));
    } else {
      out.push(rel);
    }
  }
  return out;
}

describe('Empty-state schemas, markdown preservation & profile onboarding', () => {
  it('validates clean buildEmptyMoldPayload() across all 8 molds with zero demo items', () => {
    for (const mold of MOLD_IDS) {
      const card: PackCardDef = {
        id: mold === 'metric-trend' ? 'kb-pulse' : `empty-${mold}`,
        title: `空白 ${mold}`,
        mold,
        dataFile: mold === 'markdown-note' ? 'note.md' : `${mold}.json`,
        defaultSize: '1x1',
        homeFeatured: false
      };

      const payload = buildEmptyMoldPayload(card);
      const checked = validateMoldPayload(mold, payload);
      expect(checked.success, `Empty payload for ${mold} must validate`).toBe(true);

      switch (mold) {
        case 'checklist-card': {
          const p = checked.success ? (checked.data as { groups: Array<{ items: unknown[] }> }) : null;
          expect(p?.groups).toHaveLength(1);
          expect(p?.groups[0].items).toEqual([]);
          break;
        }
        case 'heatmap-streak': {
          const p = checked.success ? (checked.data as { entries: unknown[]; currentStreak: number }) : null;
          expect(p?.entries).toEqual([]);
          expect(p?.currentStreak).toBe(0);
          break;
        }
        case 'progress-ring': {
          const p = checked.success ? (checked.data as { current: number; target: number; milestones: unknown[] }) : null;
          expect(p?.current).toBe(0);
          expect(p?.target).toBe(10);
          expect(p?.milestones).toEqual([]);
          break;
        }
        case 'recipe-steps': {
          const p = checked.success ? (checked.data as { ingredients: unknown[]; steps: unknown[] }) : null;
          expect(p?.ingredients).toEqual([]);
          expect(p?.steps).toEqual([]);
          break;
        }
        case 'metric-trend': {
          const p = checked.success ? (checked.data as { points: unknown[]; chartType: string; unit: string }) : null;
          expect(p?.points).toEqual([]);
          expect(p?.chartType).toBe('bar');
          expect(p?.unit).toBe('篇');
          break;
        }
        case 'gallery-shelf': {
          const p = checked.success ? (checked.data as { items: unknown[] }) : null;
          expect(p?.items).toEqual([]);
          break;
        }
        case 'countdown-alert': {
          const p = checked.success ? (checked.data as { events: unknown[] }) : null;
          expect(p?.events).toEqual([]);
          break;
        }
        case 'markdown-note': {
          const p = checked.success ? (checked.data as { content: string; tags: string[] }) : null;
          expect(p?.content).toBe('');
          expect(p?.tags).toEqual([]);
          break;
        }
      }
    }

    // Checklist still rejects empty groups[]
    expect(validateMoldPayload('checklist-card', { groups: [] }).success).toBe(false);
  });

  it('preserves empty markdown content as "" without duplicating title on parse/serialize', () => {
    const emptyWithFm = '---\ntitle: "灵感速记收件箱"\n---\n';
    const parsed = parseMarkdownNoteFile(emptyWithFm, '灵感速记收件箱');
    expect(parsed.title).toBe('灵感速记收件箱');
    expect(parsed.content).toBe('');
    expect(parsed.tags).toEqual([]);

    const serialized = serializeMarkdownNoteFile(parsed);
    expect(serialized).toBe('---\ntitle: "灵感速记收件箱"\n---\n');
    expect(parseMarkdownNoteFile(serialized)).toEqual(parsed);

    const blankRaw = parseMarkdownNoteFile('', '空白笔记');
    expect(blankRaw.title).toBe('空白笔记');
    expect(blankRaw.content).toBe('');

    const emptyNoFm = serializeMarkdownNoteFile({ content: '', tags: [] });
    expect(emptyNoFm).toBe('');
    expect(parseMarkdownNoteFile(emptyNoFm).content).toBe('');
  });

  it('allows empty greeting/bio/todayInsight and optional onboarding in ProfileSchema', () => {
    const parsed = ProfileSchema.parse({
      nickname: '我',
      greeting: '',
      bio: '',
      todayInsight: '',
      onboarding: {
        completed: false,
        cleanStartApplied: true,
        completedSteps: ['add-todo']
      }
    });
    expect(parsed.greeting).toBe('');
    expect(parsed.bio).toBe('');
    expect(parsed.todayInsight).toBe('');
    expect(parsed.onboarding).toEqual({
      completed: false,
      cleanStartApplied: true,
      completedSteps: ['add-todo']
    });
  });
});

describe('POST /api/cards/upsert across all 8 molds + SSE + validation', () => {
  it('supports replace/append/merge/toggle across molds, broadcasts SSE, and validates cleanly', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-upsert-'), 'my-space');

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 40,
      disableScheduler: true
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Invalid request on uninitialized space MUST return 400 and NOT pollute spaceDir
    const badRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'core-focus',
        cardId: 'today-top3',
        operation: 'replace',
        payload: { groups: [] }
      })
    });
    expect(badRes.status).toBe(400);
    expect(await fs.readdir(spaceDir)).toEqual([]);

    // Clean-start first so every card starts genuinely empty
    const resetRes = await fetch(`${baseUrl}/api/space/reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'clean-start',
        keepPacks: ['core-focus', 'core-inbox', 'core-jarvis']
      })
    });
    expect(resetRes.status).toBe(200);

    // Create a custom pack covering the remaining 6 molds so all 8 molds are exercised via /api/cards/upsert
    const customMoldPackRes = await fetch(`${baseUrl}/api/custom-packs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'custom-all-molds',
        name: '全模具验证包',
        icon: 'craft',
        accentToken: 'teal',
        description: '验证 8 种标准模具的读写与热更新',
        cards: [
          {
            id: 'workout-streak',
            title: '打卡热力图',
            mold: 'heatmap-streak',
            initialData: { unitLabel: '次', currentStreak: 0, entries: [] }
          },
          {
            id: 'fat-loss-goal',
            title: '目标刻度',
            mold: 'progress-ring',
            initialData: { label: '阶段目标', current: 0, target: 4, unit: '次' }
          },
          {
            id: 'tonight-recipe',
            title: '步骤卡',
            mold: 'recipe-steps',
            initialData: { prepTimeMinutes: 0, ingredients: [], steps: [] }
          },
          {
            id: 'weight-trend',
            title: '趋势图',
            mold: 'metric-trend',
            initialData: { metricName: '指标', unit: 'kg', points: [] }
          },
          {
            id: 'media-shelf',
            title: '陈列架',
            mold: 'gallery-shelf',
            initialData: { columns: 2, items: [] }
          },
          {
            id: 'pet-countdowns',
            title: '倒计时',
            mold: 'countdown-alert',
            initialData: { events: [] }
          }
        ]
      })
    });
    expect(customMoldPackRes.status).toBe(200);

    const sse = await openSse(`${baseUrl}/api/events`);
    cleanups.push(() => sse.close());

    // 1. checklist-card: append -> toggle -> replace empty
    const addTodoRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'core-focus',
        cardId: 'today-top3',
        operation: 'append',
        payload: {
          items: [{ id: 'first-task', text: '写完后端接口测试', checked: false, priority: 'high' }]
        }
      })
    });
    expect(addTodoRes.status).toBe(200);
    const addTodoJson = (await addTodoRes.json()) as {
      ok: boolean;
      packId: string;
      cardId: string;
      dataFile: string;
      data: { groups: Array<{ items: Array<{ id: string; checked: boolean }> }> };
    };
    expect(addTodoJson.ok).toBe(true);
    expect(addTodoJson.dataFile).toBe('today-top3.json');
    expect(addTodoJson.data.groups[0].items).toHaveLength(1);

    await sse.waitForEvent('workbench-update');

    const toggleRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'core-focus',
        cardId: 'today-top3',
        operation: 'toggle',
        payload: { itemId: 'first-task', checked: true }
      })
    });
    expect(toggleRes.status).toBe(200);
    const toggleJson = (await toggleRes.json()) as {
      data: { groups: Array<{ items: Array<{ id: string; checked: boolean }> }> };
    };
    expect(toggleJson.data.groups[0].items[0].checked).toBe(true);

    // 2. markdown-note: append to empty -> clear back to "" via replace
    const appendNoteRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'core-inbox',
        cardId: 'quick-inbox',
        operation: 'append',
        payload: { content: '- 明天整理本地文档文件夹', tags: ['灵感'] }
      })
    });
    expect(appendNoteRes.status).toBe(200);
    const appendNoteJson = (await appendNoteRes.json()) as {
      data: { content: string; tags: string[] };
    };
    expect(appendNoteJson.data.content).toBe('- 明天整理本地文档文件夹');

    const clearNoteRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'core-inbox',
        cardId: 'quick-inbox',
        operation: 'replace',
        payload: { title: '灵感速记收件箱', content: '', tags: [] }
      })
    });
    expect(clearNoteRes.status).toBe(200);
    const clearedRaw = await fs.readFile(
      path.join(spaceDir, 'data', 'core-inbox', 'quick-inbox.md'),
      'utf-8'
    );
    expect(parseMarkdownNoteFile(clearedRaw).content).toBe('');

    // 3. heatmap-streak: append entry
    const heatmapRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'custom-all-molds',
        cardId: 'workout-streak',
        operation: 'append',
        payload: {
          currentStreak: 1,
          entries: [{ date: '2026-12-29', count: 1, level: 3, note: '快走 30 分钟' }]
        }
      })
    });
    expect(heatmapRes.status).toBe(200);

    // 4. progress-ring: merge progress & verify unsupported append returns 400
    const ringRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'custom-all-molds',
        cardId: 'fat-loss-goal',
        operation: 'merge',
        payload: { current: 2, target: 4, unit: '次' }
      })
    });
    expect(ringRes.status).toBe(200);
    const badRingAppend = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'custom-all-molds',
        cardId: 'fat-loss-goal',
        operation: 'append',
        payload: { current: 3 }
      })
    });
    expect(badRingAppend.status).toBe(400);

    // 5. recipe-steps: replace with empty steps[] and then real steps
    const emptyRecipeRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'custom-all-molds',
        cardId: 'tonight-recipe',
        operation: 'replace',
        payload: { title: '今晚菜单', prepTimeMinutes: 0, ingredients: [], steps: [] }
      })
    });
    expect(emptyRecipeRes.status).toBe(200);

    // 6. metric-trend: append point to empty points[]
    const metricRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'custom-all-molds',
        cardId: 'weight-trend',
        operation: 'append',
        payload: { points: [{ date: '12-29', value: 65.2 }] }
      })
    });
    expect(metricRes.status).toBe(200);

    // 7. gallery-shelf: append item
    const galleryRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'custom-all-molds',
        cardId: 'media-shelf',
        operation: 'append',
        payload: { items: [{ id: 'book-1', title: '深入理解计算机系统', status: '在读' }] }
      })
    });
    expect(galleryRes.status).toBe(200);

    // 8. countdown-alert: replace empty events[] and append event
    const emptyCountdownRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'custom-all-molds',
        cardId: 'pet-countdowns',
        operation: 'replace',
        payload: { title: '养宠倒计时', events: [] }
      })
    });
    expect(emptyCountdownRes.status).toBe(200);

    const addCountdownRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'custom-all-molds',
        cardId: 'pet-countdowns',
        operation: 'append',
        payload: {
          events: [{ id: 'evt-1', label: '体检预约', targetDate: '2027-01-15', severity: 'info' }]
        }
      })
    });
    expect(addCountdownRes.status).toBe(200);
  });
});

describe('POST /api/space/reset safe backup, secret preservation & anti-resurrection', () => {
  it('snapshots safely (excluding .secrets & index.sqlite*), preserves secrets & connector configs, and prevents fake resurrection', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-reset-'), 'my-space');

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 40,
      disableScheduler: true
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Populate space with demo seed + connector config & secret + chat session + custom pack
    await fetch(`${baseUrl}/api/demo/seed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enableJarvisPack: true })
    });

    await fetch(`${baseUrl}/api/connectors/email-imap/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        config: { preset: '163', email: 'keep-me@163.com' },
        secrets: { password: 'SUPER-SECRET-VAULT-VALUE' },
        enabled: true,
        intervalMinutes: 30
      })
    });

    await fetch(`${baseUrl}/api/chat/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '待清理测试会话', adapterId: 'custom' })
    });

    await fetch(`${baseUrl}/api/custom-packs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'hobby-demo-trash',
        name: '临时演示爱好',
        icon: '🎲',
        accentToken: 'coral',
        description: '演示测试',
        cards: [
          {
            id: 'note-1',
            title: '笔记',
            mold: 'markdown-note',
            initialData: { content: '假数据' }
          }
        ]
      })
    });

    // Write a dummy cursor so we verify cursors are cleared while configs remain
    await fs.writeFile(
      path.join(spaceDir, 'connectors', 'cursors.json'),
      JSON.stringify({
        schemaVersion: '1.0.0',
        cursors: {
          'email-imap': {
            connectorId: 'email-imap',
            cursor: { lastUid: 99 },
            lastSyncAt: '2026-12-28T00:00:00.000Z',
            lastSyncStatus: 'ok',
            totalSyncedDocs: 12
          }
        }
      })
    );

    const sse = await openSse(`${baseUrl}/api/events`);
    cleanups.push(() => sse.close());

    // Execute clean-start reset
    const resetRes = await fetch(`${baseUrl}/api/space/reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'clean-start',
        nickname: '小徐'
      })
    });
    expect(resetRes.status).toBe(200);
    const resetJson = (await resetRes.json()) as {
      ok: boolean;
      mode: string;
      backupDir: string;
      enabledPacks: string[];
      clearedKb: boolean;
      clearedChatSessions: boolean;
      clearedConnectors: boolean;
    };
    expect(resetJson.ok).toBe(true);
    expect(resetJson.mode).toBe('clean-start');
    expect(resetJson.enabledPacks).toEqual(['core-focus', 'core-inbox', 'core-jarvis']);
    expect(resetJson.clearedKb).toBe(true);
    expect(resetJson.clearedChatSessions).toBe(true);
    expect(resetJson.clearedConnectors).toBe(false);
    expect(fsSync.existsSync(resetJson.backupDir)).toBe(true);

    // Confirm all 3 SSE events fired
    await sse.waitForEvent('workbench-update');
    await sse.waitForEvent('kb-updated', (d) => d.reason === 'space-reset');
    await sse.waitForEvent('connector-updated', (d) => d.reason === 'space-reset');

    // Verify backup captured old data AND strictly excluded .secrets/ and kb/index.sqlite*
    const backupFiles = await listFilesRecursive(resetJson.backupDir);
    expect(backupFiles).toContain('profile.json');
    expect(backupFiles.some((f) => f.includes('.secrets'))).toBe(false);
    expect(backupFiles.some((f) => f.includes('index.sqlite'))).toBe(false);
    expect(backupFiles.some((f) => f.includes('.backups'))).toBe(false);

    // Verify .secrets/ and connectors/configs.json are 100% preserved!
    const secretRaw = await fs.readFile(
      path.join(spaceDir, '.secrets', 'email-imap.json'),
      'utf-8'
    );
    expect(secretRaw).toContain('SUPER-SECRET-VAULT-VALUE');

    const connectorsJson = (await (await fetch(`${baseUrl}/api/connectors`)).json()) as {
      connectors: Array<{
        id: string;
        configured: boolean;
        secrets: { hasSecret: boolean };
        totalSyncedDocs: number;
      }>;
    };
    const emailConn = connectorsJson.connectors.find((c) => c.id === 'email-imap');
    expect(emailConn?.configured).toBe(true);
    expect(emailConn?.secrets.hasSecret).toBe(true);
    expect(emailConn?.totalSyncedDocs).toBe(0);

    // Verify KB and chat sessions cleared
    const kbStats = (await (await fetch(`${baseUrl}/api/kb/stats`)).json()) as {
      totalDocuments: number;
    };
    expect(kbStats.totalDocuments).toBe(0);
    const sessionsJson = (await (await fetch(`${baseUrl}/api/chat/sessions`)).json()) as {
      sessions: unknown[];
    };
    expect(sessionsJson.sessions).toEqual([]);
    expect(await fs.readdir(path.join(spaceDir, 'custom-packs'))).toEqual([]);

    // Verify workbench snapshot is genuinely clean with 0 warnings and onboarding.cleanStartApplied === true
    const wb = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as {
      isDemoFallback: boolean;
      warnings: string[];
      profile: {
        nickname: string;
        bio: string;
        todayInsight: string;
        onboarding?: {
          completed: boolean;
          cleanStartApplied?: boolean;
          autoLaunchZeroBarrier?: boolean;
          zeroBarrierCompleted?: boolean;
          zeroBarrierDismissedAt?: string;
          completedSteps: string[];
        };
      };
      packs: Array<{
        manifest: { id: string };
        cards: Array<{ id: string; data: Record<string, unknown>; error?: string }>;
      }>;
    };
    expect(wb.isDemoFallback).toBe(false);
    expect(wb.warnings).toEqual([]);
    expect(wb.profile.nickname).toBe('小徐');
    expect(wb.profile.bio).toBe('');
    expect(wb.profile.todayInsight).toBe('');
    expect(wb.profile.onboarding?.cleanStartApplied).toBe(true);
    expect(wb.profile.onboarding?.autoLaunchZeroBarrier).toBe(true);

    const jarvisPack = wb.packs.find((p) => p.manifest.id === 'core-jarvis');
    const briefingCard = jarvisPack?.cards.find((c) => c.id === 'daily-briefing');
    const kbPulseCard = jarvisPack?.cards.find((c) => c.id === 'kb-pulse');
    expect((briefingCard?.data as { content: string }).content).toBe('');
    expect((kbPulseCard?.data as { points: unknown[] }).points).toEqual([]);

    // ANTI-RESURRECTION: disable & re-enable core-jarvis after deleting its data -> MUST seed empty payloads, NOT fake defaults!
    await fs.rm(path.join(spaceDir, 'data', 'core-jarvis'), { recursive: true, force: true });
    const enableRes = await fetch(`${baseUrl}/api/layout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        enablePacks: ['core-jarvis'],
        profilePatch: {
          onboarding: {
            completedSteps: ['clean-start', 'enable-pack']
          }
        }
      })
    });
    expect(enableRes.status).toBe(200);
    const enableJson = (await enableRes.json()) as {
      profile: { onboarding?: { cleanStartApplied?: boolean; completedSteps: string[] } };
    };
    expect(enableJson.profile.onboarding?.cleanStartApplied).toBe(true);
    expect(enableJson.profile.onboarding?.completedSteps).toEqual([
      'clean-start',
      'enable-pack'
    ]);

    const pulseRaw = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'data', 'core-jarvis', 'kb-pulse.json'), 'utf-8')
    ) as { points: unknown[] };
    expect(pulseRaw.points).toEqual([]);

    const briefingRaw = await fs.readFile(
      path.join(spaceDir, 'data', 'core-jarvis', 'daily-briefing.md'),
      'utf-8'
    );
    expect(parseMarkdownNoteFile(briefingRaw).content).toBe('');

    // Deleting a card file on disk in clean-start space MUST NOT resurrect fake defaults on GET /api/workbench
    await fs.rm(path.join(spaceDir, 'data', 'core-jarvis', 'kb-pulse.json'));
    const wbAfterDelete = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as {
      warnings: string[];
      packs: Array<{
        manifest: { id: string };
        cards: Array<{ id: string; data: { points?: unknown[] } }>;
      }>;
    };
    expect(wbAfterDelete.warnings).toEqual([]);
    const pulseCard = wbAfterDelete.packs
      .find((p) => p.manifest.id === 'core-jarvis')
      ?.cards.find((c) => c.id === 'kb-pulse');
    expect(pulseCard?.data.points).toEqual([]);

    // Test clear-kb mode preserves profile/cards while clearing KB
    await fetch(`${baseUrl}/api/connectors/chat-stream/manual`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '临时记录', text: '仅用于测试 clear-kb' })
    });
    const clearKbRes = await fetch(`${baseUrl}/api/space/reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'clear-kb' })
    });
    expect(clearKbRes.status).toBe(200);
    const clearKbJson = (await clearKbRes.json()) as { ok: boolean; mode: string; clearedKb: boolean };
    expect(clearKbJson.mode).toBe('clear-kb');
    expect(clearKbJson.clearedKb).toBe(true);
    const statsAfterClearKb = (await (await fetch(`${baseUrl}/api/kb/stats`)).json()) as {
      totalDocuments: number;
    };
    expect(statsAfterClearKb.totalDocuments).toBe(0);
    const wbAfterClearKb = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as {
      profile: { nickname: string };
    };
    expect(wbAfterClearKb.profile.nickname).toBe('小徐');
  });

  it('clears connectors/configs.json, cursors.json & scheduler-state.json when clearConnectors: true while preserving .secrets/ and merging onboarding patches', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-reset-conn-'), 'my-space');
    const docsDir = await makeTempDir('czero-reset-conn-docs-');

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 40,
      disableScheduler: true
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Configure both a non-secret connector and a secret-backed connector
    await fetch(`${baseUrl}/api/connectors/local-docs/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        config: { directories: [docsDir] },
        enabled: true,
        intervalMinutes: 15
      })
    });
    await fetch(`${baseUrl}/api/connectors/email-imap/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        config: { preset: '163', email: 'wipe-config-keep-secret@163.com' },
        secrets: { password: 'KEEP-THIS-SECRET-INTACT' },
        enabled: true,
        intervalMinutes: 30
      })
    });

    await fs.writeFile(
      path.join(spaceDir, 'connectors', 'cursors.json'),
      JSON.stringify({
        schemaVersion: '2.0.0',
        cursors: {
          'local-docs': {
            connectorId: 'local-docs',
            cursor: { lastScan: '2026-12-29' },
            lastSyncAt: '2026-12-29T00:00:00.000Z',
            lastSyncStatus: 'ok',
            totalSyncedDocs: 5
          }
        }
      })
    );
    await fs.writeFile(
      path.join(spaceDir, 'scheduler-state.json'),
      JSON.stringify({
        schemaVersion: '1.0.0',
        updatedAt: '2026-12-29T00:00:00.000Z',
        autopilot: { enabled: false, scheduleHours: ['08:00'], maxDailyRuns: 2, onlyWhenNewDocs: true, windowGraceMinutes: 60 },
        connectorStates: {
          'local-docs': {
            connectorId: 'local-docs',
            lastSyncedAt: '2026-12-29T00:00:00.000Z',
            lastAttemptAt: '2026-12-29T00:00:00.000Z',
            lastStatus: 'success',
            lastAdded: 5,
            lastUpdated: 0,
            nextDueAt: null
          }
        },
        briefing: {
          dateKey: '2026-12-29',
          dailyRunCount: 1,
          lastBriefingAt: '2026-12-29T08:00:00.000Z',
          lastBriefingStatus: 'success',
          triggeredWindowsToday: ['08:00']
        },
        recentLogs: []
      })
    );

    const resetRes = await fetch(`${baseUrl}/api/space/reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mode: 'clean-start',
        clearConnectors: true
      })
    });
    expect(resetRes.status).toBe(200);
    const resetJson = (await resetRes.json()) as {
      ok: boolean;
      backupDir: string;
      clearedConnectors: boolean;
    };
    expect(resetJson.ok).toBe(true);
    expect(resetJson.clearedConnectors).toBe(true);

    // Backup captured pre-reset configs.json AND excluded .secrets/
    const backupFiles = await listFilesRecursive(resetJson.backupDir);
    expect(backupFiles).toContain('connectors/configs.json');
    expect(backupFiles.some((f) => f.includes('.secrets'))).toBe(false);

    // configs.json & cursors.json are cleanly reset, scheduler-state.json removed
    const configsRaw = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'connectors', 'configs.json'), 'utf-8')
    ) as { schemaVersion: string; connectors: Record<string, unknown> };
    expect(configsRaw).toEqual({ schemaVersion: '2.0.0', connectors: {} });

    const cursorsRaw = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'connectors', 'cursors.json'), 'utf-8')
    ) as { schemaVersion: string; cursors: Record<string, unknown> };
    expect(cursorsRaw).toEqual({ schemaVersion: '2.0.0', cursors: {} });

    expect(fsSync.existsSync(path.join(spaceDir, 'scheduler-state.json'))).toBe(false);

    // .secrets/ MUST STILL be 100% intact!
    const secretRaw = await fs.readFile(
      path.join(spaceDir, '.secrets', 'email-imap.json'),
      'utf-8'
    );
    expect(secretRaw).toContain('KEEP-THIS-SECRET-INTACT');

    // Connector API reflects cleared configs while retaining masked secret indicator
    const connectorsJson = (await (await fetch(`${baseUrl}/api/connectors`)).json()) as {
      connectors: Array<{
        id: string;
        configured: boolean;
        enabled: boolean;
        settings: Record<string, unknown>;
        secrets: { hasSecret: boolean };
        totalSyncedDocs: number;
      }>;
    };
    const localDocsConn = connectorsJson.connectors.find((c) => c.id === 'local-docs');
    expect(localDocsConn?.configured).toBe(false);
    expect(localDocsConn?.enabled).toBe(false);
    expect(localDocsConn?.totalSyncedDocs).toBe(0);

    const emailConn = connectorsJson.connectors.find((c) => c.id === 'email-imap');
    expect(emailConn?.enabled).toBe(false);
    expect(emailConn?.settings).toEqual({});
    expect(emailConn?.secrets.hasSecret).toBe(true);

    // Verify clean-start set autoLaunchZeroBarrier: true and layout patch merges without losing existing fields
    const dismissedAt = '2026-12-30T04:00:00.000Z';
    const patchRes = await fetch(`${baseUrl}/api/layout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        profilePatch: {
          onboarding: {
            autoLaunchZeroBarrier: false,
            zeroBarrierCompleted: true,
            zeroBarrierDismissedAt: dismissedAt
          }
        }
      })
    });
    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as {
      profile: {
        onboarding?: {
          completed: boolean;
          cleanStartApplied?: boolean;
          autoLaunchZeroBarrier?: boolean;
          zeroBarrierCompleted?: boolean;
          zeroBarrierDismissedAt?: string;
          completedSteps: string[];
        };
      };
    };
    expect(patchJson.profile.onboarding).toEqual({
      completed: false,
      cleanStartApplied: true,
      autoLaunchZeroBarrier: false,
      zeroBarrierCompleted: true,
      zeroBarrierDismissedAt: dismissedAt,
      completedSteps: []
    });
  });
});

describe('Local zero-token morning briefing + real 7d kb-pulse', () => {
  it('runs local fallback automatically on zero data and computes real 7d kb-pulse without touching manual cross-source actions', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-briefing-'), 'my-space');
    const docsDir = await makeTempDir('czero-briefing-docs-');

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 40,
      disableScheduler: true
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Clean-start space
    await fetch(`${baseUrl}/api/space/reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'clean-start' })
    });

    // Add a manual item into core-jarvis/cross-source-actions to verify it is NEVER overwritten
    await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'core-jarvis',
        cardId: 'cross-source-actions',
        operation: 'append',
        payload: {
          items: [{ id: 'manual-action-1', text: '我手动记录的跨源跟进', checked: false }]
        }
      })
    });

    // 1. Trigger briefing in 'auto' mode on 0 KB docs -> automatic local fallback!
    const zeroBriefingRes = await fetch(`${baseUrl}/api/scheduler/briefing`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'auto' })
    });
    expect(zeroBriefingRes.status).toBe(200);
    const zeroBriefing = (await zeroBriefingRes.json()) as {
      ok: boolean;
      status: string;
      engine: string;
      summary: string;
      generatedAt: string;
      docCount: number;
      todoCount: number;
      noteCount: number;
      connectorCount: number;
    };
    expect(zeroBriefing.ok).toBe(true);
    expect(zeroBriefing.status).toBe('generated');
    expect(zeroBriefing.engine).toBe('local');
    expect(zeroBriefing.docCount).toBe(0);
    expect(zeroBriefing.todoCount).toBe(0);
    expect(zeroBriefing.noteCount).toBe(0);
    expect(zeroBriefing.connectorCount).toBe(0);

    const zeroMdRaw = await fs.readFile(
      path.join(spaceDir, 'data', 'core-jarvis', 'daily-briefing.md'),
      'utf-8'
    );
    expect(zeroMdRaw).toContain('数据源');
    expect(zeroMdRaw).not.toContain('顶部「连接器中心」');

    const zeroPulse = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'data', 'core-jarvis', 'kb-pulse.json'), 'utf-8')
    ) as { points: Array<{ date: string; value: number }> };
    expect(zeroPulse.points).toHaveLength(7);
    expect(zeroPulse.points.every((p) => p.value === 0)).toBe(true);
    const todayMd = formatLocalDateKey(new Date()).slice(5);
    expect(zeroPulse.points[6].date).toBe(todayMd);

    // 2. Populate real todos, inbox notes, connector, and KB docs across today & yesterday
    await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'core-focus',
        cardId: 'today-top3',
        operation: 'append',
        payload: {
          items: [
            { id: 't1', text: '准备产品评审材料', checked: false, priority: 'high' },
            { id: 't2', text: '晨跑 20 分钟', checked: true, priority: 'normal' }
          ]
        }
      })
    });
    await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'core-inbox',
        cardId: 'quick-inbox',
        operation: 'replace',
        payload: {
          title: '灵感速记收件箱',
          content: '- 整理新项目架构草图\n- 周末买手冲滤纸',
          tags: []
        }
      })
    });
    await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        packId: 'core-inbox',
        cardId: 'pending-triage',
        operation: 'append',
        payload: { items: [{ id: 'tr-1', text: '归档播客书单', checked: false }] }
      })
    });

    await fs.writeFile(
      path.join(docsDir, 'alpha.md'),
      '# Alpha 进展\n\n本周完成核心接口重构。\n',
      'utf-8'
    );
    await fetch(`${baseUrl}/api/connectors/local-docs/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: { directories: [docsDir] }, enabled: true })
    });
    await fetch(`${baseUrl}/api/connectors/local-docs/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'full' })
    });

    const yesterday = new Date(Date.now() - 24 * 3600_000).toISOString();
    await srv.kb.upsertDocuments([
      {
        connectorId: 'chat-stream',
        sourceType: 'chat',
        externalId: 'chat-yesterday-1',
        title: '昨日客户沟通记录',
        content: '确认了下周交付节点。',
        occurredAt: yesterday,
        syncedAt: yesterday
      },
      {
        connectorId: 'chat-stream',
        sourceType: 'chat',
        externalId: 'chat-today-2',
        title: '今日内部站会纪要',
        content: '完成联调验证。',
        occurredAt: new Date().toISOString()
      }
    ]);

    const realBriefingRes = await fetch(`${baseUrl}/api/scheduler/briefing`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'local' })
    });
    expect(realBriefingRes.status).toBe(200);
    const realBriefing = (await realBriefingRes.json()) as {
      ok: boolean;
      status: string;
      engine: string;
      docCount: number;
      todoCount: number;
      noteCount: number;
      connectorCount: number;
    };
    expect(realBriefing.ok).toBe(true);
    expect(realBriefing.status).toBe('generated');
    expect(realBriefing.engine).toBe('local');
    expect(realBriefing.docCount).toBe(3);
    expect(realBriefing.todoCount).toBe(2);
    expect(realBriefing.noteCount).toBe(3);
    expect(realBriefing.connectorCount).toBe(1);

    const realMd = await fs.readFile(
      path.join(spaceDir, 'data', 'core-jarvis', 'daily-briefing.md'),
      'utf-8'
    );
    expect(realMd).toContain('准备产品评审材料');
    expect(realMd).toContain('整理新项目架构草图');
    expect(realMd).toContain('归档播客书单');
    expect(realMd).toContain('今日内部站会纪要');
    expect(realMd).not.toContain('顶部「连接器中心」');

    const realPulse = JSON.parse(
      await fs.readFile(path.join(spaceDir, 'data', 'core-jarvis', 'kb-pulse.json'), 'utf-8')
    ) as { points: Array<{ date: string; value: number }> };
    expect(realPulse.points).toHaveLength(7);
    expect(realPulse.points[5].value).toBe(1); // yesterday
    expect(realPulse.points[6].value).toBe(2); // today (alpha.md + chat-today-2)
    expect(realPulse.points.slice(0, 5).every((p) => p.value === 0)).toBe(true);

    // Manual item in cross-source-actions MUST still be intact!
    const actionsRaw = JSON.parse(
      await fs.readFile(
        path.join(spaceDir, 'data', 'core-jarvis', 'cross-source-actions.json'),
        'utf-8'
      )
    ) as { groups: Array<{ items: Array<{ id: string; text: string }> }> };
    expect(actionsRaw.groups[0].items).toEqual([
      expect.objectContaining({ id: 'manual-action-1', text: '我手动记录的跨源跟进' })
    ]);
  });

  it('uses AI engine in auto mode when AI runner succeeds with KB docs, and falls back to local if AI fails', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-briefing-auto-'), 'my-space');
    let shouldAiFail = false;

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 40,
      disableScheduler: true,
      runBriefing: async () => {
        if (shouldAiFail) {
          return { ok: false, error: 'Simulated CLI error' };
        }
        return { ok: true, summary: 'AI 晨报已生成。', adapterId: 'custom', durationMs: 5 };
      }
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    await fetch(`${baseUrl}/api/space/reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'clean-start' })
    });
    await srv.kb.upsertDocuments([
      {
        connectorId: 'chat-stream',
        sourceType: 'chat',
        externalId: 'auto-doc-1',
        title: 'AI 模式测试文档',
        content: '测试内容',
        occurredAt: new Date().toISOString()
      }
    ]);

    // Auto mode with KB docs + working AI runner -> engine: 'ai'
    const aiRes = await fetch(`${baseUrl}/api/scheduler/briefing`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'auto', force: true })
    });
    expect(aiRes.status).toBe(200);
    const aiJson = (await aiRes.json()) as { ok: boolean; status: string; engine: string; docCount: number };
    expect(aiJson.ok).toBe(true);
    expect(aiJson.status).toBe('generated');
    expect(aiJson.engine).toBe('ai');
    expect(aiJson.docCount).toBe(1);

    // Auto mode when AI runner fails -> seamless local fallback!
    shouldAiFail = true;
    const fallbackRes = await fetch(`${baseUrl}/api/scheduler/briefing`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'auto', force: true })
    });
    expect(fallbackRes.status).toBe(200);
    const fallbackJson = (await fallbackRes.json()) as {
      ok: boolean;
      status: string;
      engine: string;
      docCount: number;
    };
    expect(fallbackJson.ok).toBe(true);
    expect(fallbackJson.status).toBe('generated');
    expect(fallbackJson.engine).toBe('local');
    expect(fallbackJson.docCount).toBe(1);
  });
});

describe('Connector disconnect purgeDocs & local path helper endpoints', () => {
  it('purges SQLite KB records and canonical source files on DELETE /api/connectors/:id/config?purgeDocs=true', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-purge-'), 'my-space');
    const docsDir = await makeTempDir('czero-purge-docs-');
    await fs.writeFile(
      path.join(docsDir, 'doc1.md'),
      '# 待清理本地文档\n\n这段内容会在断开连接器时被彻底清理。\n',
      'utf-8'
    );

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 40,
      disableScheduler: true
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    await fetch(`${baseUrl}/api/connectors/local-docs/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: { directories: [docsDir] }, enabled: true })
    });
    await fetch(`${baseUrl}/api/connectors/local-docs/sync`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'full' })
    });
    await fetch(`${baseUrl}/api/connectors/chat-stream/manual`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '保留对话', text: '这条来自 chat-stream，不能被误删。' })
    });

    expect(fsSync.existsSync(path.join(spaceDir, 'kb', 'sources', 'local-docs'))).toBe(true);

    const sse = await openSse(`${baseUrl}/api/events`);
    cleanups.push(() => sse.close());

    const delRes = await fetch(
      `${baseUrl}/api/connectors/local-docs/config?purgeDocs=true`,
      { method: 'DELETE' }
    );
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as {
      ok: boolean;
      purgedDocs: boolean;
      purgeResult: { deletedDocuments: number; deletedFiles: number };
      kbStats: { totalDocuments: number };
      connector: { configured: boolean; totalSyncedDocs: number };
    };
    expect(delJson.ok).toBe(true);
    expect(delJson.purgedDocs).toBe(true);
    expect(delJson.purgeResult.deletedDocuments).toBe(1);
    expect(delJson.purgeResult.deletedFiles).toBe(1);
    expect(delJson.kbStats.totalDocuments).toBe(1);
    expect(delJson.connector.configured).toBe(false);
    expect(delJson.connector.totalSyncedDocs).toBe(0);

    await sse.waitForEvent('kb-updated', (d) => d.reason === 'connector-purge');
    await sse.waitForEvent('connector-updated', (d) => d.connectorId === 'local-docs');

    expect(fsSync.existsSync(path.join(spaceDir, 'kb', 'sources', 'local-docs'))).toBe(false);
    expect(fsSync.existsSync(path.join(spaceDir, 'kb', 'sources', 'chat-stream'))).toBe(true);
  });

  it('serves GET /api/system/common-dirs and POST /api/system/check-path safely', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = path.join(await makeTempDir('czero-paths-'), 'my-space');
    const sampleDir = await makeTempDir('czero-sample-dir-');
    const sampleFile = path.join(sampleDir, 'readme.txt');
    await fs.writeFile(sampleFile, 'hello', 'utf-8');

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir,
      repoRoot,
      debounceMs: 40,
      disableScheduler: true
    });
    cleanups.push(() => srv.close());
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. GET /api/system/common-dirs returns only existing directories
    const commonRes = await fetch(`${baseUrl}/api/system/common-dirs`);
    expect(commonRes.status).toBe(200);
    const commonJson = (await commonRes.json()) as {
      ok: boolean;
      dirs: Array<{ label: string; path: string; displayPath: string; exists: boolean }>;
    };
    expect(commonJson.ok).toBe(true);
    expect(Array.isArray(commonJson.dirs)).toBe(true);
    for (const dir of commonJson.dirs) {
      expect(dir.exists).toBe(true);
      expect(fsSync.statSync(dir.path).isDirectory()).toBe(true);
      expect(dir.displayPath.startsWith('~/')).toBe(true);
    }

    // 2. POST /api/system/check-path with existing dir, existing file, missing path, and ~ expansion
    const dirCheck = (await (
      await fetch(`${baseUrl}/api/system/check-path`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: sampleDir })
      })
    ).json()) as { exists: boolean; isDirectory: boolean; resolvedPath: string };
    expect(dirCheck.exists).toBe(true);
    expect(dirCheck.isDirectory).toBe(true);
    expect(dirCheck.resolvedPath).toBe(path.resolve(sampleDir));

    const fileCheck = (await (
      await fetch(`${baseUrl}/api/system/check-path`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: sampleFile })
      })
    ).json()) as { exists: boolean; isDirectory: boolean };
    expect(fileCheck.exists).toBe(true);
    expect(fileCheck.isDirectory).toBe(false);

    const missingCheck = (await (
      await fetch(`${baseUrl}/api/system/check-path`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: path.join(sampleDir, 'definitely-missing-dir') })
      })
    ).json()) as { exists: boolean; isDirectory: boolean };
    expect(missingCheck.exists).toBe(false);
    expect(missingCheck.isDirectory).toBe(false);

    const homeCheck = (await (
      await fetch(`${baseUrl}/api/system/check-path`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: '~' })
      })
    ).json()) as { exists: boolean; isDirectory: boolean; resolvedPath: string; displayPath: string };
    expect(homeCheck.exists).toBe(true);
    expect(homeCheck.isDirectory).toBe(true);
    expect(homeCheck.resolvedPath).toBe(path.resolve(os.homedir()));
    expect(homeCheck.displayPath).toBe('~');

    // 3. Invalid empty path -> 400; probing spaceDir/.secrets -> 403
    const emptyPathRes = await fetch(`${baseUrl}/api/system/check-path`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: '   ' })
    });
    expect(emptyPathRes.status).toBe(400);

    const secretProbeRes = await fetch(`${baseUrl}/api/system/check-path`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: path.join(spaceDir, '.secrets') })
    });
    expect(secretProbeRes.status).toBe(403);
  });
});
