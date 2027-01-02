import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { snapshotSpace } from '../core/migrator/snapshot.js';
import {
  createNotificationHub, MAX_NOTIFICATION_DELAY_MS, type NotificationHub, type NotificationHubOptions
} from '../core/notifications/index.js';
import { createWorkbenchServer } from '../core/server/app.js';
import { isIgnoredWatchPath } from '../core/server/watcher.js';
import { buildCoreSnapshotBundle } from '../core/sync/packager.js';

const DAY = 86_400_000;
const task = {
  scheduleId: 'renewal',
  delayMs: 30 * DAY,
  input: { title: '续费提醒', body: '合成测试内容', channels: ['desktop' as const] }
};
const repoRoot = process.cwd();
const hubs = new Set<NotificationHub>();
let spaceDir: string;
let now: number;

function makeHub(options: Partial<NotificationHubOptions> = {}) {
  const hub = createNotificationHub({
    repoRoot,
    spaceDir,
    platform: 'darwin',
    execFileFn: async () => ({ stdout: '', stderr: '' }),
    now: () => new Date(now),
    ...options
  });
  hubs.add(hub);
  return hub;
}

beforeEach(async () => {
  spaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'czero-scheduled-'));
  now = Date.parse('2026-12-31T12:00:00Z');
});
afterEach(async () => {
  for (const hub of hubs) await hub.dispose();
  hubs.clear();
  vi.useRealTimers();
  await fs.rm(spaceDir, { recursive: true, force: true });
});

describe('Durable notification deadlines', () => {
  it('persists 30 days across restarts, never fires early, and only one worker claims a due row', async () => {
    const delivered = vi.fn(() => 1);
    const first = makeHub({ onInAppNotification: delivered });
    const meta = first.scheduleNotification(task);
    expect(meta.deliverAt).toBe('2027-01-30T12:00:00.000Z');
    expect(meta).not.toHaveProperty('body');
    const file = path.join(spaceDir, 'notifications', 'scheduled.sqlite');
    expect(isIgnoredWatchPath(file + '-journal')).toBe(true);
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    await first.dispose();

    const a = makeHub({ onInAppNotification: delivered });
    const b = makeHub({ onInAppNotification: delivered });
    expect(a.listScheduledNotifications()).toEqual([meta]);
    now += 30 * DAY - 1;
    await a.runDueNotifications();
    expect(delivered).not.toHaveBeenCalled();
    now++;
    await Promise.all([a.runDueNotifications(), a.runDueNotifications(), b.runDueNotifications()]);
    expect(delivered).toHaveBeenCalledOnce();
    expect(delivered).toHaveBeenCalledWith(expect.objectContaining({ body: task.input.body }));
    expect(b.listScheduledNotifications()).toEqual([]);
    await a.dispose();
    await b.dispose();
    expect(makeHub().listScheduledNotifications()).toEqual([]);
  });

  it('uses short wake-ups across sleep and automatically recovers overdue work on startup', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = makeHub();
    first.scheduleNotification(task);
    const delivered = vi.fn(() => 1);
    expect(vi.getTimerCount()).toBe(1);
    await first.dispose();
    now += 31 * DAY;
    const second = makeHub({ onInAppNotification: delivered });
    second.restoreScheduledNotifications();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(delivered).toHaveBeenCalledOnce());
    await second.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps cancellation, replacement and local snapshots durable without adding schedules to sync', async () => {
    const hub = makeHub();
    const first = hub.scheduleNotification(task);
    const second = hub.scheduleNotification({ ...task, delayMs: 60 * DAY });
    expect(hub.cancelScheduledNotification(task.scheduleId, first.deliverAt)).toBe(false);
    const { backupDir } = await snapshotSpace(spaceDir);
    const backup = makeHub({ spaceDir: backupDir });
    expect(backup.listScheduledNotifications()).toEqual([second]);
    const { bundle } = await buildCoreSnapshotBundle(spaceDir, { deviceId: 'schedule-test', includeChatSessions: false });
    expect(Object.keys(bundle.files).some(name => name.includes('scheduled.sqlite'))).toBe(false);
    expect(hub.cancelScheduledNotification(task.scheduleId)).toBe(true);
    expect(hub.cancelScheduledNotification(task.scheduleId)).toBe(false);
    await hub.dispose();
    expect(makeHub().listScheduledNotifications()).toEqual([]);
  });

  it('respects quiet hours and retries total delivery failure without losing the job, while retiring legacy browser-only jobs', async () => {
    now = new Date(2026, 10, 10, 23, 30).getTime();
    let failDesktop = true;
    const execMock = vi.fn(async () => {
      if (failDesktop) throw new Error('desktop temporarily unavailable');
      return { stdout: '', stderr: '' };
    });
    const hub = makeHub({ execFileFn: execMock });
    await hub.updateConfig({ quietHours: { enabled: true, start: '23:00', end: '08:00' } });
    hub.scheduleNotification({ ...task, delayMs: 1000 });
    now += 1000;
    await hub.runDueNotifications();
    expect(execMock).not.toHaveBeenCalled();
    expect((await hub.getStatus()).recentHistory).toHaveLength(0);

    // After quiet hours, first delivery attempt fails -> job stays queued for backoff retry
    now += 10 * 60 * 60 * 1000;
    await hub.runDueNotifications();
    expect(execMock).toHaveBeenCalled();
    expect(hub.listScheduledNotifications()).toHaveLength(1);
    await hub.dispose();

    // After backoff window, desktop recovers and job completes cleanly
    failDesktop = false;
    now += 60_000;
    const next = makeHub({ execFileFn: execMock });
    await next.runDueNotifications();
    expect(next.listScheduledNotifications()).toHaveLength(0);

    // Legacy schedule targeting only removed 'browser' channel is retired cleanly
    next.scheduleNotification({
      scheduleId: 'legacy-browser',
      delayMs: 1000,
      input: { title: '旧版任务', body: '仅浏览器通道', channels: ['browser'] }
    });
    now += 1000;
    await next.runDueNotifications();
    expect(next.listScheduledNotifications()).toHaveLength(0);
  });

  it('does not delete a replacement when the prior send completes and reclaims expired crash leases', async () => {
    const hub = makeHub({
      execFileFn: async () => {
        hub.scheduleNotification({ ...task, delayMs: 45 * DAY });
        return { stdout: '', stderr: '' };
      }
    });
    hub.scheduleNotification(task);
    now += task.delayMs;
    await hub.runDueNotifications();
    expect(hub.listScheduledNotifications()[0].delayMs).toBe(45 * DAY);
    await hub.dispose();
    now += 45 * DAY;
    const db = new DatabaseSync(path.join(spaceDir, 'notifications', 'scheduled.sqlite'));
    db.prepare('UPDATE schedules SET lease = ?, wake_ms = ?').run('old-owner', now + 1000);
    db.close();
    const delivered = vi.fn(() => 1);
    const next = makeHub({ onInAppNotification: delivered });
    await next.runDueNotifications();
    expect(delivered).not.toHaveBeenCalled();
    now += 1000;
    await next.runDueNotifications();
    expect(delivered).toHaveBeenCalledOnce();
  });

  it('uses the persisted receipt if the process exited between successful delivery and queue cleanup', async () => {
    const delivered = vi.fn(() => 1);
    const hub = makeHub({ onInAppNotification: delivered });
    hub.scheduleNotification(task);
    const db = new DatabaseSync(path.join(spaceDir, 'notifications', 'scheduled.sqlite'));
    const row = db.prepare('SELECT * FROM schedules').get()!;
    now += task.delayMs;
    await hub.runDueNotifications();
    expect(delivered).toHaveBeenCalledOnce();
    await hub.dispose();
    // Recreate the last committed queue state from immediately before cleanup.
    db.prepare('INSERT INTO schedules (id, delivery_id, created_ms, due_ms, wake_ms, payload) VALUES (?, ?, ?, ?, ?, ?)')
      .run(row.id, row.delivery_id, row.created_ms, row.due_ms, row.wake_ms, row.payload);
    db.close();
    const restarted = makeHub({ onInAppNotification: delivered });
    await restarted.runDueNotifications();
    expect(delivered).toHaveBeenCalledOnce();
    expect(restarted.listScheduledNotifications()).toEqual([]);
  });

  it('does not send to a disabled channel and does not clear future reminders with delivery history', async () => {
    const delivered = vi.fn(() => 1);
    const hub = makeHub({ onInAppNotification: delivered });
    hub.scheduleNotification(task);
    await hub.clearHistory();
    expect(hub.listScheduledNotifications()).toHaveLength(1);
    await hub.updateConfig({ channels: { desktop: { enabled: false } } });
    now += task.delayMs;
    await hub.runDueNotifications();
    expect(delivered).not.toHaveBeenCalled();
    expect(hub.listScheduledNotifications()).toHaveLength(1);
    await hub.updateConfig({ channels: { desktop: { enabled: true } } });
    await hub.runDueNotifications();
    expect(delivered).toHaveBeenCalledOnce();
  });

  it('rejects invalid deadlines and refuses to acknowledge or overwrite an unreadable queue', async () => {
    const hub = makeHub();
    for (const delayMs of [0, 999, Infinity, MAX_NOTIFICATION_DELAY_MS + 1]) {
      expect(() => hub.scheduleNotification({ ...task, delayMs })).toThrow('延迟时间');
    }
    await fs.mkdir(path.join(spaceDir, 'notifications'));
    const file = path.join(spaceDir, 'notifications', 'scheduled.sqlite');
    await fs.writeFile(file, 'corrupt simulation');
    hub.restoreScheduledNotifications();
    expect(() => hub.scheduleNotification(task)).toThrow('数据库');
    expect((await hub.getStatus()).scheduleError).toBeTruthy();
    expect(await fs.readFile(file, 'utf8')).toBe('corrupt simulation');
  });

  it('preserves plugin HTTP contracts across server restart and cancels only the addressed deadline', async () => {
    const server = () => createWorkbenchServer({ repoRoot, spaceDir, port: 0, host: '127.0.0.1',
      disableScheduler: true, disableUpdaterBackground: true, disableFeishuSyncBackground: true });
    const post = (url: string, data: object) => fetch(url, { method: 'POST', headers: {
      'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const first = server();
    const base = 'http://127.0.0.1:' + await first.start();
    const plugin = '/api/plugins/core-pomodoro/notify';
    let due: string;
    try {
      const patch = await fetch(base + '/api/plugins/core-pomodoro', { method: 'PATCH',
        headers: { 'Content-Type': 'application/json' }, body: '{"enabled":true}' });
      expect(patch.status).toBe(200);
      const body = { ...task.input, delayMs: task.delayMs, scheduleId: task.scheduleId };
      const response = await post(base + plugin, body);
      expect(response.status).toBe(200);
      const original = await response.json();
      expect(original.schedule.delayMs).toBe(30 * DAY);
      expect(original.schedule.scheduleId).toBe('renewal');
      due = original.schedule.deliverAt;
      const manual = await (await post(base + '/api/notifications/send', body)).json();
      expect(manual.scheduled).toBe(true);
      expect(manual.schedule.scheduleId).toBe('manual:renewal');
    } finally { await first.close(); }
    const next = server();
    const url = 'http://127.0.0.1:' + await next.start();
    try {
      const { scheduled } = await (await fetch(url + plugin)).json();
      expect(scheduled).toEqual([expect.objectContaining({ scheduleId: 'renewal', deliverAt: due })]);
      expect(JSON.stringify(scheduled)).not.toContain(task.input.body);
      expect((await (await fetch(url + plugin + '/renewal', { method: 'DELETE' })).json()).cancelled).toBe(true);
      const { status } = await (await fetch(url + '/api/notifications/status')).json();
      expect(status.scheduled).toHaveLength(1);
      const { scheduleId, deliverAt } = status.scheduled[0];
      const result = await (await post(url + '/api/notifications/scheduled/cancel', { scheduleId, deliverAt })).json();
      expect(result.cancelled).toBe(true);
      expect(result.status.scheduled).toEqual([]);
    } finally { await next.close(); }
  });
});
