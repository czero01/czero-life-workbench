import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildDailyDetail,
  buildEnergyTrendProjection,
  buildMonthCalendarGrid,
  buildPieBreakdown,
  buildTimeOfDayDistribution,
  buildTrendSeries,
  computeWorkoutKpis,
  type WorkoutStore
} from '../core/energy/index.js';
import { resolveRepoRoot } from '../core/schema/index.js';
import {
  createWorkbenchServer,
  type WorkbenchServerHandle
} from '../core/server/index.js';

const REPO_ROOT = resolveRepoRoot();
const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];

async function makeTempDir(prefix = 'czero-energy-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('Energy workout analytics engine', () => {
  const sampleStore: WorkoutStore = {
    schemaVersion: '1.0.0',
    homeMetricMode: 'checkins',
    exercises: [
      {
        id: 'running',
        name: '跑步',
        category: 'cardio',
        unit: '公里',
        quickPresets: [3, 5],
        dailyTarget: 5,
        minutesPerUnit: 6,
        color: '#359463',
        icon: 'running',
        archived: false,
        order: 0
      },
      {
        id: 'squats',
        name: '深蹲',
        category: 'strength',
        unit: '个',
        quickPresets: [20, 30, 50],
        dailyTarget: 60,
        minutesPerUnit: 0.06,
        color: '#df6b3b',
        icon: 'strength',
        archived: false,
        order: 1
      }
    ],
    logs: [
      {
        id: 'wl-1',
        exerciseId: 'running',
        exerciseName: '跑步',
        unit: '公里',
        category: 'cardio',
        amount: 5.2,
        date: '2026-12-30',
        time: '07:20',
        durationMinutes: 32,
        note: '晨跑',
        createdAt: '2026-12-30T07:20:00.000Z'
      },
      {
        id: 'wl-2',
        exerciseId: 'squats',
        exerciseName: '深蹲',
        unit: '个',
        category: 'strength',
        amount: 30,
        date: '2026-12-31',
        time: '10:15',
        createdAt: '2026-12-31T10:15:00.000Z'
      },
      {
        id: 'wl-3',
        exerciseId: 'squats',
        exerciseName: '深蹲',
        unit: '个',
        category: 'strength',
        amount: 50,
        date: '2026-12-31',
        time: '16:40',
        note: '下午提神两组',
        createdAt: '2026-12-31T16:40:00.000Z'
      }
    ],
    dailyEnergy: {
      '2026-12-30': { date: '2026-12-30', score: 8.2, sleepHours: 7.5 },
      '2026-12-31': { date: '2026-12-31', score: 8.8, note: '精力充沛' }
    }
  };

  it('computes KPIs, streaks, pie breakdowns, multi-metric trends, time slots, calendar cells, and daily detail', () => {
    const kpis = computeWorkoutKpis(sampleStore, '7d', '2026-12-31');
    expect(kpis.todayCount).toBe(2);
    expect(kpis.currentStreak).toBe(2);
    expect(kpis.bestStreak).toBe(2);
    expect(kpis.rangeCount).toBe(3);
    expect(kpis.rangeActiveDays).toBe(2);
    expect(kpis.todayEnergyScore).toBe(8.8);
    expect(kpis.todaySubtotals).toHaveLength(1);
    expect(kpis.todaySubtotals[0].totalAmount).toBe(80);

    const pieCount = buildPieBreakdown(sampleStore, '7d', 'count', '2026-12-31');
    expect(pieCount.total).toBe(3);
    expect(pieCount.slices.map((s) => `${s.name}:${s.value}`)).toEqual(['深蹲:2', '跑步:1']);

    const pieMinutes = buildPieBreakdown(sampleStore, '7d', 'minutes', '2026-12-31');
    expect(pieMinutes.slices[0].name).toBe('跑步');
    expect(pieMinutes.slices[0].value).toBe(32);

    const pieCat = buildPieBreakdown(sampleStore, '7d', 'category', '2026-12-31');
    expect(pieCat.slices.map((s) => s.name)).toEqual(['力量训练', '有氧耐力']);

    const squatTrend = buildTrendSeries(
      sampleStore,
      '7d',
      'exercise:squats',
      '2026-12-31'
    );
    expect(squatTrend.unit).toBe('个');
    expect(squatTrend.targetValue).toBe(60);
    expect(squatTrend.points.at(-1)?.value).toBe(80);
    expect(squatTrend.points.at(-1)?.note).toContain('10:15、16:40');

    const timeSlots = buildTimeOfDayDistribution(sampleStore, '7d', '2026-12-31');
    expect(timeSlots.find((b) => b.id === 'dawn')?.count).toBe(1);
    expect(timeSlots.find((b) => b.id === 'morning')?.count).toBe(1);
    expect(timeSlots.find((b) => b.id === 'afternoon')?.count).toBe(1);

    const calendar = buildMonthCalendarGrid(sampleStore, 2026, 12, '2026-12-31');
    const dec31 = calendar.find((c) => c.isoDate === '2026-12-31');
    expect(dec31?.count).toBe(2);
    expect(dec31?.isToday).toBe(true);

    const detail = buildDailyDetail(sampleStore, '2026-12-31');
    expect(detail.logs.map((l) => l.time)).toEqual(['10:15', '16:40']);
    expect(detail.subtotals[0].totalAmount).toBe(80);
    expect(detail.energy?.score).toBe(8.8);

    const projected = buildEnergyTrendProjection(sampleStore, '2026-12-31');
    expect(projected.points).toHaveLength(14);
    expect(projected.points.at(-1)?.value).toBe(2);
    expect(projected.points.at(-1)?.note).toContain('深蹲 80个');
  });
});

describe('Energy workout HTTP API end-to-end', () => {
  it('supports custom exercises, timestamped check-ins, edits, undo/delete, daily energy, legacy migration, and Home Bento card sync', async () => {
    const spaceDir = await makeTempDir('czero-energy-api-');
    // Seed a legacy energy-trend.json (1–10 score) to verify non-destructive import
    const legacyDir = path.join(spaceDir, 'data', 'core-energy-lab');
    await fs.mkdir(legacyDir, { recursive: true });
    await fs.writeFile(
      path.join(legacyDir, 'energy-trend.json'),
      JSON.stringify({
        title: '精力状态',
        metricName: '今日精力评分',
        unit: '分',
        chartType: 'line',
        targetValue: 7.5,
        points: [{ date: '12-28', value: 7.9, note: '早睡状态好' }]
      }),
      'utf-8'
    );

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      disableWeatherBackground: true,
      disableFeishuSyncBackground: true,
      disableUpdaterBackground: true
    });
    activeServers.push(server);
    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;

    // 1. Initial GET returns curated defaults + migrated legacy energy score
    const initRes = await fetch(`${base}/api/energy/workouts`);
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { ok: boolean; store: WorkoutStore };
    expect(initJson.ok).toBe(true);
    expect(initJson.store.exercises.some((e) => e.id === 'running')).toBe(true);
    expect(initJson.store.exercises.some((e) => e.id === 'squats')).toBe(true);
    const migratedDates = Object.keys(initJson.store.dailyEnergy);
    expect(migratedDates.some((d) => d.endsWith('-12-28'))).toBe(true);

    // 2. Create custom exercise ("游泳", 单位 "米")
    const createExRes = await fetch(`${base}/api/energy/exercises`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '游泳',
        category: 'cardio',
        unit: '米',
        quickPresets: [500, 1000, 1500],
        dailyTarget: 1000,
        minutesPerUnit: 0.025,
        color: '#2f80ed'
      })
    });
    expect(createExRes.status).toBe(201);
    const createdEx = (await createExRes.json()) as {
      ok: boolean;
      exercise: { id: string; name: string; unit: string };
    };
    expect(createdEx.exercise.name).toBe('游泳');
    expect(createdEx.exercise.unit).toBe('米');

    // 3. Log running (5.2 km) and two timestamped squat check-ins
    const runLogRes = await fetch(`${base}/api/energy/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        exerciseId: 'running',
        amount: 5.2,
        date: '2026-12-31',
        time: '07:30',
        durationMinutes: 31,
        note: '河边晨跑'
      })
    });
    expect(runLogRes.status).toBe(201);

    const squat1Res = await fetch(`${base}/api/energy/logs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        exerciseId: 'squats',
        amount: 30,
        date: '2026-12-31',
        time: '11:05',
        note: '工作间隙第一组'
      })
    });
    expect(squat1Res.status).toBe(201);
    const squat1Body = (await squat1Res.json()) as { log: { id: string } };

    // 4. Edit squat check-in amount & time
    const editRes = await fetch(`${base}/api/energy/logs/${squat1Body.log.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 40, time: '11:10' })
    });
    expect(editRes.status).toBe(200);
    const editBody = (await editRes.json()) as {
      log: { amount: number; time: string };
      store: WorkoutStore;
    };
    expect(editBody.log.amount).toBe(40);
    expect(editBody.log.time).toBe('11:10');

    // 5. Switch home Bento card metric to exercise:running and verify energy-trend.json updates
    const prefRes = await fetch(`${base}/api/energy/preferences`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ homeMetricMode: 'exercise:running' })
    });
    expect(prefRes.status).toBe(200);
    const syncedCardRaw = JSON.parse(
      await fs.readFile(path.join(legacyDir, 'energy-trend.json'), 'utf-8')
    ) as { metricName: string; unit: string; points: Array<{ value: number }> };
    expect(syncedCardRaw.metricName).toContain('跑步');
    expect(syncedCardRaw.unit).toBe('公里');
    expect(syncedCardRaw.points.some((p) => p.value === 5.2)).toBe(true);

    // 6. Save daily energy score
    const energyRes = await fetch(`${base}/api/energy/daily-energy/2026-12-31`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ score: 8.5, sleepHours: 7.5, note: '运动完神清气爽' })
    });
    expect(energyRes.status).toBe(200);

    // 7. Delete custom exercise and verify logs for existing exercises stay intact
    const delExRes = await fetch(
      `${base}/api/energy/exercises/${createdEx.exercise.id}`,
      { method: 'DELETE' }
    );
    expect(delExRes.status).toBe(200);

    // 8. Delete squat log cleanly
    const delLogRes = await fetch(`${base}/api/energy/logs/${squat1Body.log.id}`, {
      method: 'DELETE'
    });
    expect(delLogRes.status).toBe(200);
    const afterDel = (await delLogRes.json()) as { store: WorkoutStore };
    expect(afterDel.store.logs).toHaveLength(1);
    expect(afterDel.store.logs[0].exerciseId).toBe('running');
  });
});
