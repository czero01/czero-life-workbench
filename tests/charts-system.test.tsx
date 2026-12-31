// @vitest-environment jsdom
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  CZERO_CHART_STYLE_STANDARD,
  CZERO_CHART_SUPPORTED_PRESETS,
  CZeroChart,
  buildCZeroEChartsTheme,
  buildFallbackChartTokens,
  buildPieChartOption,
  buildTrendChartOption,
  escapeChartHtml,
  mergeEditorialChartOption,
  resolveChartThemeTokens,
  withAlpha
} from '../core/charts/index.js';
import { createChart } from '../core/charts/plugin-sdk.js';
import { MetricTrendMold } from '../core/molds/MetricTrendMold.js';
import { VaultBillsPanel } from '../core/web/src/components/VaultBillsPanel.js';
import {
  PLUGIN_HTTP_API_VERSION_HEADER,
  PLUGIN_HTTP_CAPABILITY_FLAGS
} from '../core/plugins/index.js';
import { resolveRepoRoot } from '../core/schema/index.js';
import {
  createWorkbenchServer,
  type WorkbenchServerHandle
} from '../core/server/app.js';
import {
  PLUGIN_HOST_BRIDGE_PROTOCOL,
  buildPluginBridgeInitPayload,
  readHostThemeSnapshot
} from '../core/web/src/utils/pluginHostBridge.js';

const REPO_ROOT = resolveRepoRoot(import.meta.url);
const activeServers: WorkbenchServerHandle[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-color-mode');
  document.documentElement.style.cssText = '';
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close().catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Unified ECharts Chart System (Layer 1 + Layer 2 + Layer 3)', () => {
  it('resolves concrete theme tokens without leaking var() or color-mix() into ECharts', () => {
    document.documentElement.setAttribute('data-theme', 'czero-editorial');
    document.documentElement.setAttribute('data-color-mode', 'dark');
    document.documentElement.style.setProperty('--cz-bg-surface', '#202225');
    document.documentElement.style.setProperty('--cz-pack-sage', '#76d7a0');

    const tokens = resolveChartThemeTokens(null, 'sage');
    expect(tokens.colorMode).toBe('dark');
    expect(tokens.accent).toBe('#76d7a0');
    expect(tokens.bgSurface).toBe('#202225');
    expect(tokens.palette[0]).toBe('#76d7a0');
    expect(tokens.palette.length).toBeGreaterThanOrEqual(7);
    expect(tokens.palette.every((c) => !c.includes('var(') && !c.includes('color-mix('))).toBe(true);

    expect(withAlpha('#f46532', 0.25)).toBe('rgba(244, 101, 50, 0.25)');
    expect(withAlpha('rgb(53, 148, 99)', 0.5)).toBe('rgba(53, 148, 99, 0.5)');
    expect(escapeChartHtml('<img src=x onerror="alert(1)">')).toBe(
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'
    );
  });

  it('builds editorial trend & pie preset options cleanly with safe XSS-escaped tooltips', () => {
    const tokens = buildFallbackChartTokens('light', 'sage');

    const lineOpt = buildTrendChartOption(
      {
        kind: 'trend',
        chartType: 'line',
        metricName: '精力评分',
        unit: '分',
        targetValue: 7.5,
        points: [
          { date: '12-28', value: 7.2, note: '<script>x</script>' },
          { date: '12-29', value: 8.1, note: '早睡' }
        ]
      },
      tokens
    );

    const series = lineOpt.series as Array<Record<string, unknown>>;
    expect(series).toHaveLength(1);
    expect(series[0].type).toBe('line');
    expect(series[0].markLine).toBeTruthy();
    expect((series[0].markLine as { animation?: boolean }).animation).toBe(false);

    // Verify clean rounded axis bounds (e.g. 6.4..8.4 bar chart never ends on awkward 8.8)
    const energyBarOpt = buildTrendChartOption(
      {
        kind: 'trend',
        chartType: 'bar',
        metricName: '精力评分',
        unit: '分',
        targetValue: 7.5,
        points: [
          { date: '12-21', value: 6.4 },
          { date: '12-25', value: 8.4 }
        ]
      },
      tokens
    );
    const yAxis = energyBarOpt.yAxis as { min: number; max: number; interval: number };
    expect(yAxis.min).toBe(0);
    expect(yAxis.max).toBe(10);
    expect(yAxis.interval).toBe(2.5);

    // Non-negative line series containing 0 must never drop below 0 on Y-axis
    const zeroBasedLineOpt = buildTrendChartOption(
      {
        kind: 'trend',
        chartType: 'line',
        metricName: '每日打卡',
        unit: '次',
        points: [
          { date: '12-28', value: 0 },
          { date: '12-29', value: 2 },
          { date: '12-30', value: 3 }
        ]
      },
      tokens
    );
    const zeroLineYAxis = zeroBasedLineOpt.yAxis as { min: number; max: number };
    expect(zeroLineYAxis.min).toBe(0);
    expect(zeroLineYAxis.max).toBeGreaterThanOrEqual(3);

    // Verify C-Zero ECharts official theme standard enforces editorial defaults
    expect(CZERO_CHART_STYLE_STANDARD.geometry.axisLineVisible).toBe(false);
    expect(CZERO_CHART_STYLE_STANDARD.forbiddenAntiPatterns.length).toBeGreaterThanOrEqual(4);
    const echartsTheme = buildCZeroEChartsTheme(tokens);
    expect(echartsTheme.backgroundColor).toBe('transparent');
    expect(echartsTheme.color).toEqual(tokens.palette);
    expect((echartsTheme.toolbox as { show: boolean }).show).toBe(false);
    expect((echartsTheme.categoryAxis as { axisLine: { show: boolean } }).axisLine.show).toBe(false);

    const tooltip = lineOpt.tooltip as { formatter: (params: unknown) => string };
    const html = tooltip.formatter([
      { axisValueLabel: '12-28', seriesName: '精力评分', value: 7.2, dataIndex: 0, color: '#359463' }
    ]);
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toContain('<script>');

    const barOpt = buildTrendChartOption(
      {
        kind: 'trend',
        chartType: 'horizontal-bar',
        metricName: '支出分类',
        unit: '¥',
        categories: ['餐饮', '交通'],
        series: [{ name: '支出', type: 'bar', data: [420, 180] }]
      },
      tokens
    );
    expect((barOpt.yAxis as { type: string }).type).toBe('category');
    expect((barOpt.xAxis as { type: string }).type).toBe('value');

    const pieOpt = buildPieChartOption(
      {
        kind: 'pie',
        donut: true,
        title: '支出分类占比',
        unit: '¥',
        centerLabel: '总支出',
        centerValue: '¥600',
        items: [
          { name: '餐饮', value: 420 },
          { name: '交通', value: 180 }
        ]
      },
      tokens
    );
    const pieSeries = (pieOpt.series as Array<Record<string, unknown>>)[0];
    expect(pieSeries.type).toBe('pie');
    expect(pieSeries.radius).toEqual(['66%', '84%']);
    const pieTitle = pieOpt.title as Record<string, unknown>;
    expect(pieTitle.textAlign).toBe('center');
    expect(pieTitle.textVerticalAlign).toBe('middle');
    expect(pieTitle.padding).toBe(0);
    expect(pieTitle.left).toBe('33%');
    expect(pieTitle.top).toBe('50%');

    const merged = mergeEditorialChartOption(
      { series: [{ type: 'bar', data: [1, 2, 3] }] },
      tokens
    );
    expect(merged.color).toEqual(tokens.palette);
    expect(merged.tooltip).toBeTruthy();
  });

  it('renders MetricTrendMold through ECharts SVG engine without errors', async () => {
    render(
      <MetricTrendMold
        packId="core-energy-lab"
        cardId="energy-trend"
        data={{
          metricName: '今日精力评分',
          unit: '分',
          chartType: 'line',
          targetValue: 7.5,
          points: [
            { date: '12-28', value: 7.4, note: '平稳' },
            { date: '12-29', value: 8.2, note: '专注' }
          ]
        }}
      />
    );

    const chartEl = screen.getByRole('img', { name: '今日精力评分趋势图' });
    expect(chartEl.getAttribute('data-cz-chart-engine')).toBe('echarts');
    expect(chartEl.getAttribute('data-cz-chart-renderer')).toBe('svg');

    await waitFor(() => {
      expect(chartEl.querySelector('svg')).not.toBeNull();
    });
  });

  it('supports standalone Plugin Chart SDK createChart() and live bridge theme sync', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const handle = createChart(
      container,
      {
        kind: 'trend',
        chartType: 'bar',
        metricName: '每日产稿',
        unit: '篇',
        points: [
          { date: '12-28', value: 2 },
          { date: '12-29', value: 3 }
        ]
      },
      { autoBridgeTheme: true, accentToken: 'coral' }
    );

    expect(container.getAttribute('data-cz-chart-engine')).toBe('echarts');
    expect(container.querySelector('svg')).not.toBeNull();

    // Simulate host pushing a dark-mode theme change over czero-plugin-bridge-v1
    const darkTokens = buildFallbackChartTokens('dark', 'indigo');
    window.dispatchEvent(
      new MessageEvent('message', {
        data: {
          protocol: PLUGIN_HOST_BRIDGE_PROTOCOL,
          type: 'bridge:theme-changed',
          theme: {
            activeTheme: 'czero-editorial',
            colorMode: 'dark',
            accentToken: 'indigo',
            tokens: darkTokens
          }
        }
      })
    );

    const currentOpt = handle.getInstance().getOption() as { color?: string[] };
    expect(currentOpt.color?.[0]).toBe(darkTokens.accent);

    handle.update({
      kind: 'pie',
      donut: true,
      items: [
        { name: '图文', value: 6 },
        { name: '视频', value: 4 }
      ]
    });
    expect(container.querySelector('svg')).not.toBeNull();

    handle.dispose();
    container.remove();
  });

  it('includes resolved chart theme tokens and SDK metadata in pluginHostBridge snapshots', () => {
    const snap = readHostThemeSnapshot('teal');
    expect(snap.accentToken).toBe('teal');
    expect(snap.tokens.accent).toMatch(/^#/);
    expect(snap.tokens.palette.length).toBeGreaterThanOrEqual(7);

    const init = buildPluginBridgeInitPayload(
      {
        id: 'demo-bundle',
        source: 'installed',
        enabled: true,
        editable: false,
        hasDedicatedWorkspace: true,
        hasCards: false,
        effectiveNav: 'pack',
        effectiveNavLabel: '演示',
        effectiveWorkspace: { kind: 'local-bundle', bundleEntry: 'web/index.html', useProxy: false },
        workspaceSrc: '/api/plugins/demo-bundle/assets/web/index.html',
        externalUrl: null,
        hasToken: false,
        tokenHint: null,
        lastIngestAt: null,
        lastIngestStats: null,
        settings: {},
        manifest: {
          schemaVersion: '2.0.0',
          id: 'demo-bundle',
          name: '演示',
          version: '1.0.0',
          category: 'custom',
          icon: 'analytics',
          accentToken: 'teal',
          description: '演示插件',
          author: 'Test',
          crossPackLinks: [],
          connectorRefs: [],
          slots: {
            nav: 'pack',
            navOrder: 50,
            workspace: { kind: 'local-bundle', bundleEntry: 'web/index.html', useProxy: false },
            bentoCards: [],
            quickPrompts: [],
            settingsSchema: []
          },
          permissions: ['cards:write:self']
        }
      },
      null
    ) as {
      theme: { tokens: { accent: string } };
      sdk: { chartEsmUrl: string; chartUmdUrl: string; chartPresets: string[] };
    };

    expect(init.theme.tokens.accent).toMatch(/^#/);
    expect(init.sdk.chartEsmUrl).toBe('/api/plugin-sdk/czero-chart.js');
    expect(init.sdk.chartUmdUrl).toBe('/api/plugin-sdk/czero-chart.umd.js');
    expect(init.sdk.chartPresets).toEqual([...CZERO_CHART_SUPPORTED_PRESETS]);
  });

  it('serves /api/plugin-sdk/manifest.json and built chart bundles with sandbox-safe CORS headers', async () => {
    const spaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'czero-chart-sdk-srv-'));
    tempDirs.push(spaceDir);

    const srv = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      disableWeatherBackground: true,
      disableFeishuSyncBackground: true,
      disableUpdaterBackground: true
    });
    activeServers.push(srv);
    const port = await srv.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const manifestRes = await fetch(`${baseUrl}/api/plugin-sdk/manifest.json`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(manifestRes.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(manifestRes.headers.get(PLUGIN_HTTP_API_VERSION_HEADER)).toBe('1');
    const manifest = (await manifestRes.json()) as {
      ok: boolean;
      engine: string;
      themeName: string;
      supportedPresets: string[];
      styleStandard: { identity: string; toolboxAllowed: boolean; axisLineVisible: boolean };
      assets: {
        chartEsm: { url: string; available: boolean };
        chartUmd: { url: string; available: boolean };
      };
    };
    expect(manifest.ok).toBe(true);
    expect(manifest.engine).toBe('echarts');
    expect(manifest.themeName).toBe('czero-editorial');
    expect(manifest.styleStandard.toolboxAllowed).toBe(false);
    expect(manifest.styleStandard.axisLineVisible).toBe(false);
    expect(manifest.supportedPresets).toEqual([...CZERO_CHART_SUPPORTED_PRESETS]);
    expect(PLUGIN_HTTP_CAPABILITY_FLAGS.sharedChartSdk).toBe(true);

    if (manifest.assets.chartEsm.available) {
      const esmRes = await fetch(`${baseUrl}/api/plugin-sdk/czero-chart.js`);
      expect(esmRes.status).toBe(200);
      expect(esmRes.headers.get('access-control-allow-origin')).toBe('*');
      expect(esmRes.headers.get('content-type')).toContain('text/javascript');
      const body = await esmRes.text();
      expect(body.length).toBeGreaterThan(10_000);
    }

    if (manifest.assets.chartUmd.available) {
      const umdRes = await fetch(`${baseUrl}/api/plugin-sdk/czero-chart.umd.js`);
      expect(umdRes.status).toBe(200);
      expect(umdRes.headers.get('access-control-allow-origin')).toBe('*');
      const body = await umdRes.text();
      expect(body).toContain('CZeroChart');
    }
  });

  it('auto-selects canvas renderer when dataCountHint exceeds 300 points', () => {
    render(
      <CZeroChart
        spec={{
          kind: 'trend',
          chartType: 'line',
          points: [
            { date: '1', value: 1 },
            { date: '2', value: 2 }
          ]
        }}
        dataCountHint={500}
        ariaLabel="大数据量趋势图"
      />
    );
    const el = screen.getByRole('img', { name: '大数据量趋势图' });
    expect(el.getAttribute('data-cz-chart-renderer')).toBe('canvas');
  });

  it('renders unified ECharts donut and horizontal-bar charts in VaultBillsPanel', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          ok: true,
          allowAiRead: false,
          totalTransactions: 3,
          filteredTotal: 3,
          totalExpense: 600,
          totalIncome: 0,
          net: -600,
          months: ['2026-12'],
          categories: ['餐饮美食', '交通出行'],
          providers: ['wechat-pay'],
          monthlySummaries: [],
          topCategories: [
            { category: '餐饮美食', amount: 420, ratio: 0.7 },
            { category: '交通出行', amount: 180, ratio: 0.3 }
          ],
          topMerchants: [{ merchant: '盒马鲜生', amount: 420, count: 2 }],
          imports: [],
          transactions: [],
          expiresAt: new Date(Date.now() + 600_000).toISOString()
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )) as typeof fetch;

    try {
      render(
        <VaultBillsPanel
          sessionToken="tok"
          onSessionExpiresUpdate={() => undefined}
          onToast={() => undefined}
          onError={() => undefined}
        />
      );

      const chart = await screen.findByRole('img', { name: '支出分类占比图表' });
      expect(chart.getAttribute('data-cz-chart-engine')).toBe('echarts');
      await waitFor(() => expect(chart.querySelector('svg')).not.toBeNull());

      fireEvent.click(screen.getByRole('tab', { name: '柱状对比' }));
      expect(screen.getByRole('tab', { name: '柱状对比' }).getAttribute('aria-selected')).toBe(
        'true'
      );
      await waitFor(() => expect(chart.querySelector('svg')).not.toBeNull());
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('assigns stable series IDs for smooth pie updates and formats sub-1% shares cleanly', () => {
    const tokens = buildFallbackChartTokens('light', 'coral');
    const opt = buildPieChartOption(
      {
        kind: 'pie',
        donut: true,
        title: '支出分类占比',
        unit: '¥',
        centerLabel: '总支出',
        centerValue: '¥100,250.00',
        showLegend: true,
        items: [
          { name: '商户消费', value: 99900 },
          { name: '零星支出', value: 350 }
        ]
      },
      tokens
    );

    const series = opt.series as Array<{ id?: string; type: string }>;
    expect(series).toHaveLength(2);
    expect(series[0].id).toBe('cz-pie-main');
    expect(series[1].id).toBe('cz-pie-dial');
    expect(opt.animationDurationUpdate).toBe(220);

    const legend = opt.legend as { formatter: (name: string) => string };
    expect(legend.formatter('零星支出')).toContain('<1%');
    expect(legend.formatter('商户消费')).toContain('100%');
  });

  it('skips redundant setOption calls when CZeroChart re-renders with semantically identical spec', async () => {
    const buildSpec = () => ({
      kind: 'pie' as const,
      donut: true,
      title: '支出分类占比',
      unit: '¥',
      centerLabel: '总支出',
      centerValue: '¥8,840.57',
      showLegend: true,
      items: [
        { name: '商户消费', value: 8502.57 },
        { name: '转账', value: 218 },
        { name: '扫二维码付款', value: 120 }
      ]
    });

    const { rerender } = render(
      <CZeroChart spec={buildSpec()} height={196} ariaLabel="重复渲染稳定性测试饼图" />
    );

    const host = screen.getByRole('img', { name: '重复渲染稳定性测试饼图' });
    await waitFor(() => expect(host.querySelector('svg')).not.toBeNull());
    const initialSvg = host.querySelector('svg');

    // Re-render multiple times with fresh object references but identical values
    rerender(<CZeroChart spec={buildSpec()} height={196} ariaLabel="重复渲染稳定性测试饼图" />);
    rerender(<CZeroChart spec={buildSpec()} height={196} ariaLabel="重复渲染稳定性测试饼图" />);

    expect(host.querySelector('svg')).toBe(initialSvg);
  });
});
