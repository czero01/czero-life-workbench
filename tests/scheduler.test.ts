import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createTieredScheduler,
  type ConnectorScheduleItem,
  type SchedulerLifecycleEvent
} from '../core/scheduler/index.js';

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

describe('core/scheduler Layer A: catch-up sync & overlap prevention (0 AI tokens)', () => {
  it('runs startup catch-up only for overdue or never-synced enabled connectors', async () => {
    const spaceDir = await makeTempDir('czero-sched-catchup-');
    const fixedNow = new Date('2026-12-27T10:00:00.000Z');
    const schedules: ConnectorScheduleItem[] = [
      {
        connectorId: 'email-imap',
        enabled: true,
        intervalMinutes: 60,
        lastSyncedAt: '2026-12-27T08:15:00.000Z' // 105m ago -> overdue!
      },
      {
        connectorId: 'local-docs',
        enabled: true,
        intervalMinutes: 60,
        lastSyncedAt: '2026-12-27T09:40:00.000Z' // 20m ago -> fresh
      },
      {
        connectorId: 'industry-radar',
        enabled: true,
        intervalMinutes: 120,
        lastSyncedAt: null // never synced -> overdue!
      },
      {
        connectorId: 'chat-stream',
        enabled: false,
        intervalMinutes: 30,
        lastSyncedAt: null // disabled -> skip
      }
    ];

    const syncedIds: string[] = [];
    const events: SchedulerLifecycleEvent[] = [];

    const scheduler = createTieredScheduler({
      spaceDir,
      now: () => fixedNow,
      tickIntervalMs: 0,
      getConnectorSchedules: () => schedules,
      runConnectorSync: async (connectorId, ctx) => {
        syncedIds.push(`${connectorId}:${ctx.trigger}`);
        return { ok: true, added: 3, updated: 1, skipped: 2 };
      },
      onEvent: (evt) => events.push(evt)
    });

    const outcomes = await scheduler.start();
    scheduler.stop();

    expect(outcomes).toHaveLength(2);
    expect(syncedIds.sort()).toEqual([
      'email-imap:catchup',
      'industry-radar:catchup'
    ]);
    expect(events.filter((e) => e.type === 'connector_sync_completed')).toHaveLength(2);

    const state = await scheduler.getState();
    expect(state.connectorStates['email-imap'].lastStatus).toBe('success');
    expect(state.connectorStates['email-imap'].lastAdded).toBe(3);
    expect(state.connectorStates['local-docs']).toBeUndefined();
    expect(state.recentLogs).toHaveLength(2);

    // Persisted cleanly on disk
    const persistedRaw = await fs.readFile(
      path.join(spaceDir, 'scheduler-state.json'),
      'utf-8'
    );
    expect(JSON.parse(persistedRaw).connectorStates['industry-radar'].lastStatus).toBe(
      'success'
    );
  });

  it('prevents overlapping concurrent syncs of the same connector', async () => {
    const spaceDir = await makeTempDir('czero-sched-overlap-');
    let releaseFirstSync!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirstSync = resolve;
    });

    const runSyncMock = vi.fn(async () => {
      await firstGate;
      return { ok: true, added: 2, updated: 0 };
    });

    const events: SchedulerLifecycleEvent[] = [];
    const scheduler = createTieredScheduler({
      spaceDir,
      tickIntervalMs: 0,
      getConnectorSchedules: () => [],
      runConnectorSync: runSyncMock,
      onEvent: (evt) => events.push(evt)
    });

    const p1 = scheduler.triggerConnectorSync('email-imap', { trigger: 'manual' });
    const p2 = scheduler.triggerConnectorSync('email-imap', { trigger: 'scheduled' });

    const secondOutcome = await p2;
    expect(secondOutcome.status).toBe('skipped');
    expect(secondOutcome.reason).toBe('already_running');
    expect(scheduler.isConnectorInFlight('email-imap')).toBe(true);

    releaseFirstSync();
    const firstOutcome = await p1;
    expect(firstOutcome.status).toBe('success');
    expect(firstOutcome.added).toBe(2);
    expect(runSyncMock).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.type === 'connector_sync_skipped')).toBe(true);
    expect(scheduler.isConnectorInFlight('email-imap')).toBe(false);
  });

  it('loads legacy scheduler-state.json containing removed autopilot/briefing fields losslessly', async () => {
    const spaceDir = await makeTempDir('czero-sched-legacy-');
    await fs.writeFile(
      path.join(spaceDir, 'scheduler-state.json'),
      JSON.stringify({
        schemaVersion: '1.0.0',
        updatedAt: '2026-12-29T08:00:00.000Z',
        autopilot: { enabled: true, scheduleHours: ['08:00'], maxDailyRuns: 2 },
        briefing: { dateKey: '2026-12-29', dailyRunCount: 1, lastBriefingStatus: 'success' },
        connectorStates: {
          'local-docs': {
            connectorId: 'local-docs',
            lastSyncedAt: '2026-12-29T07:55:00.000Z',
            lastAttemptAt: '2026-12-29T07:55:00.000Z',
            lastStatus: 'success',
            lastAdded: 5,
            lastUpdated: 1,
            nextDueAt: '2026-12-29T08:25:00.000Z'
          }
        },
        recentLogs: [
          {
            id: 'legacy-briefing-log',
            layer: 'briefing',
            targetId: 'jarvis-briefing',
            trigger: 'manual',
            status: 'success',
            summary: 'old briefing',
            timestamp: '2026-12-29T08:00:00.000Z',
            durationMs: 120
          },
          {
            id: 'sync-log-1',
            layer: 'sync',
            targetId: 'local-docs',
            trigger: 'scheduled',
            status: 'success',
            summary: 'synced 5 docs',
            timestamp: '2026-12-29T07:55:00.000Z',
            durationMs: 80
          }
        ]
      }),
      'utf-8'
    );

    const scheduler = createTieredScheduler({
      spaceDir,
      tickIntervalMs: 0,
      getConnectorSchedules: () => [],
      runConnectorSync: async () => ({ ok: true, added: 0, updated: 0 })
    });

    const state = await scheduler.getState();
    expect(state.connectorStates['local-docs']?.lastAdded).toBe(5);
    expect(state.recentLogs.map((l) => l.id)).toEqual(['sync-log-1']);
  });

  it('recomputes connector nextDueAt immediately when intervalMinutes or enabled state changes', async () => {
    const spaceDir = await makeTempDir('czero-sched-resync-');
    const fixedNow = new Date('2026-12-30T08:00:00.000Z');

    const scheduler = createTieredScheduler({
      spaceDir,
      now: () => fixedNow,
      tickIntervalMs: 0,
      getConnectorSchedules: () => [],
      runConnectorSync: async () => ({ ok: true, added: 0, updated: 0 })
    });

    await scheduler.syncConnectorScheduleState('email-imap', {
      enabled: true,
      intervalMinutes: 30,
      lastSyncedAt: '2026-12-30T07:45:00.000Z',
      lastStatus: 'success'
    });
    let state = await scheduler.getState();
    expect(state.connectorStates['email-imap']?.nextDueAt).toBe('2026-12-30T08:15:00.000Z');

    // Change frequency to every 15 minutes -> nextDueAt immediately adjusts to 08:00
    await scheduler.syncConnectorScheduleState('email-imap', {
      enabled: true,
      intervalMinutes: 15
    });
    state = await scheduler.getState();
    expect(state.connectorStates['email-imap']?.nextDueAt).toBe('2026-12-30T08:00:00.000Z');

    // Switch to manual-only (0) -> nextDueAt clears to null
    await scheduler.syncConnectorScheduleState('email-imap', {
      enabled: true,
      intervalMinutes: 0
    });
    state = await scheduler.getState();
    expect(state.connectorStates['email-imap']?.nextDueAt).toBeNull();
  });
});
