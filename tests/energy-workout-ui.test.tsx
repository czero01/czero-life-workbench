// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  buildDefaultWorkoutStore,
  type WorkoutStore
} from '../core/energy/types.js';
import { formatLocalIsoDate } from '../core/energy/analytics.js';
import type { ResolvedPlugin } from '../core/schema/plugin.js';
import { EnergyLabWorkspace } from '../core/web/src/components/energy/EnergyLabWorkspace.js';

const origFetch = globalThis.fetch;

afterEach(() => {
  cleanup();
  globalThis.fetch = origFetch;
  vi.restoreAllMocks();
});

function createEnergyPluginFixture(): ResolvedPlugin {
  return {
    id: 'core-energy-lab',
    source: 'official',
    category: 'official',
    enabled: true,
    effectiveNav: 'pack',
    effectiveNavLabel: '健康与精力',
    effectiveWorkspace: {
      kind: 'builtin',
      builtinKey: 'energy-lab',
      useProxy: false,
      allowPopups: true,
      allowForms: true,
      allowDownloads: true
    },
    workspaceSrc: null,
    externalUrl: null,
    ingestEndpoint: '/api/plugins/core-energy-lab/ingest',
    healthEndpoint: '/api/plugins/core-energy-lab/health',
    hasIngestToken: false,
    cardCount: 1,
    editable: false,
    manifest: {
      schemaVersion: '2.0.0',
      id: 'core-energy-lab',
      name: '健康与精力',
      version: '1.1.0',
      category: 'official',
      icon: 'wellness',
      accentToken: 'sage',
      description: '运动打卡与精力状态',
      crossPackLinks: [],
      connectorRefs: ['local-docs'],
      slots: {
        nav: 'pack',
        navOrder: 13,
        workspace: {
          kind: 'builtin',
          builtinKey: 'energy-lab',
          useProxy: false,
          allowPopups: true,
          allowForms: true,
          allowDownloads: true
        },
        bentoCards: [],
        quickPrompts: [
          {
            id: 'log-today-energy',
            label: '记一下今天的运动与状态',
            prompt: '帮我记录今天的运动打卡'
          }
        ],
        settingsSchema: []
      },
      permissions: ['cards:write:self', 'kb:write:self']
    }
  };
}

describe('EnergyLabWorkspace interactive UI', () => {
  it('supports instant 1-click check-in, custom exercise creation, ECharts pie & trend charts, and daily timeline inspection', async () => {
    const todayIso = formatLocalIsoDate();
    let store: WorkoutStore = {
      ...buildDefaultWorkoutStore(),
      logs: [
        {
          id: 'wl-seed-1',
          exerciseId: 'running',
          exerciseName: '跑步',
          unit: '公里',
          category: 'cardio',
          amount: 5,
          date: todayIso,
          time: '07:30',
          durationMinutes: 30,
          note: '公园晨跑',
          createdAt: `${todayIso}T07:30:00.000Z`
        }
      ]
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();

      if (url === '/api/energy/workouts' && method === 'GET') {
        return new Response(JSON.stringify({ ok: true, store }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      if (url === '/api/energy/logs' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          exerciseId: string;
          amount: number;
          date?: string;
          time?: string;
          note?: string;
        };
        const ex = store.exercises.find((e) => e.id === body.exerciseId)!;
        const nextLog = {
          id: `wl-${store.logs.length + 1}`,
          exerciseId: ex.id,
          exerciseName: ex.name,
          unit: ex.unit,
          category: ex.category,
          amount: body.amount,
          date: body.date ?? todayIso,
          time: body.time ?? '11:05',
          ...(body.note ? { note: body.note } : {}),
          createdAt: new Date().toISOString()
        };
        store = { ...store, logs: [...store.logs, nextLog] };
        return new Response(JSON.stringify({ ok: true, log: nextLog, store }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      if (url === '/api/energy/exercises' && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          name: string;
          unit: string;
          quickPresets: number[];
        };
        const newEx = {
          id: 'swim-custom',
          name: body.name,
          category: 'cardio' as const,
          unit: body.unit,
          quickPresets: body.quickPresets,
          color: '#2f80ed',
          icon: 'activity' as const,
          archived: false,
          order: store.exercises.length
        };
        store = { ...store, exercises: [...store.exercises, newEx] };
        return new Response(JSON.stringify({ ok: true, exercise: newEx, store }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      return new Response(JSON.stringify({ ok: true, store }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });
    globalThis.fetch = fetchMock as typeof fetch;

    render(<EnergyLabWorkspace plugin={createEnergyPluginFixture()} />);

    // Wait for store load & ECharts pie + trend rendering
    const pieChart = await screen.findByRole('img', { name: '运动项目分布饼图' });
    expect(pieChart.getAttribute('data-cz-chart-engine')).toBe('echarts');
    const trendChart = screen.getByRole('img', { name: '每日运动打卡趋势图' });
    expect(trendChart.getAttribute('data-cz-chart-engine')).toBe('echarts');

    await waitFor(() => {
      expect(pieChart.querySelector('svg')).not.toBeNull();
      expect(trendChart.querySelector('svg')).not.toBeNull();
    });

    // Existing morning run appears in today's timeline
    expect(screen.getByText('07:30')).toBeTruthy();
    expect(screen.getByText('公园晨跑')).toBeTruthy();

    // Switch exercise tab to 深蹲 and click instant +30 个 button
    fireEvent.click(screen.getByRole('tab', { name: /深蹲/ }));
    fireEvent.click(screen.getByRole('button', { name: /\+30 个/ }));

    await waitFor(() => {
      expect(screen.getByText(/已记录.*深蹲 \+30 个/)).toBeTruthy();
    });
    expect(screen.getAllByText(/30 个/).length).toBeGreaterThan(0);

    // Switch trend chart to 单项量 & 柱状图
    fireEvent.click(screen.getByRole('tab', { name: '单项量' }));
    fireEvent.click(screen.getByRole('button', { name: '切换为柱状图' }));
    expect(screen.getByRole('img', { name: /每日趋势趋势图/ })).toBeTruthy();

    // Open Exercise Manager and create a custom exercise "游泳"
    fireEvent.click(screen.getByRole('button', { name: '运动项目设置' }));
    fireEvent.click(screen.getByRole('button', { name: '新增运动' }));
    fireEvent.change(screen.getByPlaceholderText(/如：跑步、深蹲、游泳/), {
      target: { value: '游泳' }
    });
    fireEvent.click(screen.getByRole('button', { name: '米' }));
    fireEvent.click(screen.getByRole('button', { name: '保存运动设置' }));

    await waitFor(() => {
      expect(screen.getByText(/已新增运动项目「游泳」/)).toBeTruthy();
    });
  });
});
