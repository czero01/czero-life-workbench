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
});

describe('core/scheduler Layer B: new-data gate, daily CLI circuit breaker, and optional autopilot', () => {
  it('enforces onlyWhenNewDocs gate and daily maxDailyRuns circuit breaker with next-day rollover', async () => {
    const spaceDir = await makeTempDir('czero-sched-briefing-');
    let currentClock = new Date(2026, 11, 27, 8, 15, 0); // 2026-12-27 08:15 local
    let hasNewDocs = false;

    const runBriefingMock = vi.fn(async () => ({
      ok: true,
      summary: '已更新今日跨源晨报（命中 4 篇新文档）'
    }));

    const events: SchedulerLifecycleEvent[] = [];
    const scheduler = createTieredScheduler({
      spaceDir,
      now: () => currentClock,
      tickIntervalMs: 0,
      getConnectorSchedules: () => [],
      runConnectorSync: async () => ({ ok: true, added: 0, updated: 0 }),
      hasNewDocsSince: () => ({
        hasNewDocs,
        newDocCount: hasNewDocs ? 4 : 0
      }),
      runBriefing: runBriefingMock,
      onEvent: (evt) => events.push(evt)
    });

    // Defaults: autopilot disabled, maxDailyRuns: 2, onlyWhenNewDocs: true
    const initState = await scheduler.getState();
    expect(initState.autopilot.enabled).toBe(false);
    expect(initState.autopilot.scheduleHours).toEqual(['08:00']);
    expect(initState.autopilot.maxDailyRuns).toBe(2);
    expect(initState.autopilot.onlyWhenNewDocs).toBe(true);

    // 1. No new docs -> skips waking CLI (0 token spend)
    const skippedNoDocs = await scheduler.triggerBriefingNow();
    expect(skippedNoDocs.status).toBe('skipped');
    expect(skippedNoDocs.reason).toBe('no_new_docs');
    expect(runBriefingMock).not.toHaveBeenCalled();

    // 2. New docs arrive -> Run #1 succeeds
    hasNewDocs = true;
    const run1 = await scheduler.triggerBriefingNow();
    expect(run1.status).toBe('success');
    expect(run1.dailyRunCount).toBe(1);
    expect(runBriefingMock).toHaveBeenCalledTimes(1);

    // 3. Run #2 succeeds (reaches daily cap 2/2)
    const run2 = await scheduler.triggerBriefingNow();
    expect(run2.status).toBe('success');
    expect(run2.dailyRunCount).toBe(2);
    expect(runBriefingMock).toHaveBeenCalledTimes(2);

    // 4. Run #3 hits daily circuit breaker -> skips CLI call!
    const capped = await scheduler.triggerBriefingNow();
    expect(capped.status).toBe('skipped');
    expect(capped.reason).toBe('daily_cap_reached');
    expect(capped.dailyRunCount).toBe(2);
    expect(runBriefingMock).toHaveBeenCalledTimes(2);

    // 5. Explicit force override bypasses cap when user insists
    const forced = await scheduler.triggerBriefingNow({ force: true });
    expect(forced.status).toBe('success');
    expect(forced.dailyRunCount).toBe(3);
    expect(runBriefingMock).toHaveBeenCalledTimes(3);

    // 6. Next day clock rollover resets dailyRunCount to 0 -> allowed again!
    currentClock = new Date(2026, 11, 28, 8, 5, 0);
    const nextDayRun = await scheduler.triggerBriefingNow();
    expect(nextDayRun.status).toBe('success');
    expect(nextDayRun.dailyRunCount).toBe(1);
    expect(runBriefingMock).toHaveBeenCalledTimes(4);

    expect(events.some((e) => e.type === 'briefing_skipped')).toBe(true);
    expect(events.some((e) => e.type === 'briefing_completed')).toBe(true);
  });

  it('respects autopilot enabled=false default and fires once per scheduleHour window when enabled', async () => {
    const spaceDir = await makeTempDir('czero-sched-autopilot-');
    let currentClock = new Date(2026, 11, 27, 8, 10, 0); // 08:10 local

    const runBriefingMock = vi.fn(async () => ({
      ok: true,
      summary: '晨间自动巡航完成'
    }));

    const scheduler = createTieredScheduler({
      spaceDir,
      now: () => currentClock,
      tickIntervalMs: 0,
      getConnectorSchedules: () => [],
      runConnectorSync: async () => ({ ok: true, added: 0, updated: 0 }),
      hasNewDocsSince: () => ({ hasNewDocs: true, newDocCount: 5 }),
      runBriefing: runBriefingMock
    });

    // Disabled by default -> tick does NOT trigger briefing
    const tickDisabled = await scheduler.tick();
    expect(tickDisabled.briefingOutcome).toBeNull();
    expect(runBriefingMock).not.toHaveBeenCalled();

    // Enable autopilot at 08:00
    await scheduler.updateAutopilotConfig({
      enabled: true,
      scheduleHours: ['08:00', '20:00'],
      maxDailyRuns: 2
    });

    // 08:10 hits 08:00 window (within 60m grace)
    const tick1 = await scheduler.tick();
    expect(tick1.briefingOutcome?.status).toBe('success');
    expect(tick1.briefingOutcome?.trigger).toBe('scheduled');
    expect(runBriefingMock).toHaveBeenCalledTimes(1);

    // 08:25 must NOT fire 08:00 window a second time
    currentClock = new Date(2026, 11, 27, 8, 25, 0);
    const tick2 = await scheduler.tick();
    expect(tick2.briefingOutcome).toBeNull();
    expect(runBriefingMock).toHaveBeenCalledTimes(1);

    // 20:05 hits evening 20:00 window -> fires second allowed run
    currentClock = new Date(2026, 11, 27, 20, 5, 0);
    const tick3 = await scheduler.tick();
    expect(tick3.briefingOutcome?.status).toBe('success');
    expect(runBriefingMock).toHaveBeenCalledTimes(2);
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
