import { echarts, type ECharts, type EChartsCoreOption } from './echarts-runtime.js';
import {
  type CZeroChartPresetSpec,
  type PieChartPresetSpec,
  type TrendChartPresetSpec,
  buildChartOptionFromPreset,
  buildPieChartOption,
  buildTrendChartOption,
  mergeEditorialChartOption
} from './presets.js';
import {
  CZERO_CHART_STYLE_STANDARD,
  CZERO_ECHARTS_THEME_NAME,
  type CZeroChartStyleStandard,
  buildCZeroEChartsTheme,
  registerCZeroEChartsTheme
} from './theme-standard.js';
import {
  CZERO_CHART_SUPPORTED_PRESETS,
  type CZeroChartThemeTokens,
  buildFallbackChartTokens,
  isCZeroChartThemeTokens,
  resolveChartThemeTokens,
  withAlpha
} from './tokens.js';

export const VERSION = '1.0.0' as const;
export const BRIDGE_PROTOCOL = 'czero-plugin-bridge-v1' as const;
export const SUPPORTED_PRESETS = CZERO_CHART_SUPPORTED_PRESETS;
export const STYLE_STANDARD: CZeroChartStyleStandard = CZERO_CHART_STYLE_STANDARD;
export const THEME_NAME = CZERO_ECHARTS_THEME_NAME;

export interface CreatePluginChartOptions {
  /** Renderer selection: `auto` picks SVG for <= 300 points, Canvas otherwise. */
  renderer?: 'auto' | 'svg' | 'canvas';
  /** Explicit initial theme tokens (otherwise read from bridge or DOM). */
  theme?: CZeroChartThemeTokens;
  /** Accent token fallback when running outside host bridge. */
  accentToken?: string;
  /** Auto-subscribe to `czero-plugin-bridge-v1` theme updates when embedded in an iframe. */
  autoBridgeTheme?: boolean;
  /** Optional point count hint when passing a raw ECharts option. */
  dataCountHint?: number;
}

export type PluginChartInput =
  | CZeroChartPresetSpec
  | EChartsCoreOption
  | ((tokens: CZeroChartThemeTokens) => EChartsCoreOption);

export interface PluginChartHandle {
  update: (nextInput: PluginChartInput) => void;
  setTheme: (nextTokens: CZeroChartThemeTokens) => void;
  resize: () => void;
  on: (eventName: string, handler: (params: unknown) => void) => void;
  off: (eventName: string, handler?: (params: unknown) => void) => void;
  getInstance: () => ECharts;
  dispose: () => void;
}

type BridgeThemeListener = (tokens: CZeroChartThemeTokens) => void;

const bridgeThemeListeners = new Set<BridgeThemeListener>();
let bridgeInitialized = false;
let latestBridgeTokens: CZeroChartThemeTokens | null = null;

function isPresetSpec(input: unknown): input is CZeroChartPresetSpec {
  if (!input || typeof input !== 'object') return false;
  const kind = (input as { kind?: unknown }).kind;
  return kind === 'trend' || kind === 'pie';
}

function extractTokensFromThemePayload(rawTheme: unknown): CZeroChartThemeTokens | null {
  if (!rawTheme || typeof rawTheme !== 'object') return null;
  const obj = rawTheme as Record<string, unknown>;
  if (isCZeroChartThemeTokens(obj.tokens)) {
    return obj.tokens;
  }
  if (isCZeroChartThemeTokens(obj)) {
    return obj;
  }
  const colorMode = obj.colorMode === 'dark' ? 'dark' : 'light';
  const accentToken = typeof obj.accentToken === 'string' ? obj.accentToken : 'coral';
  const themeId = typeof obj.activeTheme === 'string' ? obj.activeTheme : 'czero-editorial';
  return buildFallbackChartTokens(colorMode, accentToken, themeId);
}

function ensureBridgeThemeListener(): void {
  if (bridgeInitialized || typeof window === 'undefined') return;
  bridgeInitialized = true;

  window.addEventListener('message', (event: MessageEvent) => {
    const msg = event.data as Record<string, unknown> | null;
    if (!msg || typeof msg !== 'object' || msg.protocol !== BRIDGE_PROTOCOL) {
      return;
    }

    let nextTokens: CZeroChartThemeTokens | null = null;
    if (msg.type === 'bridge:init' || msg.type === 'bridge:theme-changed') {
      nextTokens = extractTokensFromThemePayload(msg.theme);
    } else if (msg.type === 'bridge:response' && msg.ok === true) {
      nextTokens = extractTokensFromThemePayload(msg.data);
    }

    if (nextTokens) {
      latestBridgeTokens = nextTokens;
      for (const listener of bridgeThemeListeners) {
        try {
          listener(nextTokens);
        } catch {
          // isolate subscriber failures
        }
      }
    }
  });

  // Announce readiness to the workbench host when inside a sandboxed iframe
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(
        { protocol: BRIDGE_PROTOCOL, type: 'bridge:ready' },
        '*'
      );
    }
  } catch {
    // ignore postMessage restrictions
  }
}

/**
 * Connects a `local-bundle` plugin to the C-Zero host bridge theme stream.
 * Immediately invokes `listener` if theme tokens were already received.
 */
export function connectBridgeTheme(listener: BridgeThemeListener): () => void {
  ensureBridgeThemeListener();
  bridgeThemeListeners.add(listener);
  if (latestBridgeTokens) {
    listener(latestBridgeTokens);
  }
  return () => {
    bridgeThemeListeners.delete(listener);
  };
}

function inferRenderer(
  input: PluginChartInput,
  options: CreatePluginChartOptions
): 'svg' | 'canvas' {
  if (options.renderer === 'svg' || options.renderer === 'canvas') {
    return options.renderer;
  }
  let count = options.dataCountHint ?? 0;
  if (count === 0 && isPresetSpec(input)) {
    if (input.kind === 'pie') {
      count = input.items.length;
    } else if (input.points) {
      count = input.points.length;
    } else if (input.series) {
      count = input.series.reduce((sum, s) => sum + s.data.length, 0);
    }
  }
  return count > 300 ? 'canvas' : 'svg';
}

function resolveOption(
  input: PluginChartInput,
  tokens: CZeroChartThemeTokens
): EChartsCoreOption {
  if (typeof input === 'function') {
    return mergeEditorialChartOption(input(tokens), tokens);
  }
  if (isPresetSpec(input)) {
    return buildChartOptionFromPreset(input, tokens);
  }
  return mergeEditorialChartOption(input, tokens);
}

/**
 * Creates a theme-synced, responsive C-Zero ECharts instance inside any plugin page
 * (`local-bundle` or `remote-url`). Automatically listens to `czero-plugin-bridge-v1`
 * theme switches and resizes cleanly with `ResizeObserver`.
 */
export function createChart(
  container: HTMLElement | string,
  initialInput: PluginChartInput,
  options: CreatePluginChartOptions = {}
): PluginChartHandle {
  const el =
    typeof container === 'string'
      ? document.querySelector<HTMLElement>(container)
      : container;
  if (!el) {
    throw new Error(`CZeroChart: container "${String(container)}" not found.`);
  }

  const renderer = inferRenderer(initialInput, options);
  const hasSize = el.clientWidth > 0 && el.clientHeight > 0;
  let currentInput: PluginChartInput = initialInput;
  let currentTokens: CZeroChartThemeTokens =
    options.theme ??
    latestBridgeTokens ??
    resolveChartThemeTokens(el, options.accentToken);

  const themeKey = `${CZERO_ECHARTS_THEME_NAME}-${currentTokens.colorMode}`;
  registerCZeroEChartsTheme(echarts, currentTokens, themeKey);

  const chart = echarts.init(el, themeKey, {
    renderer,
    ...(hasSize ? {} : { width: 360, height: 220 })
  });

  el.setAttribute('data-cz-chart-engine', 'echarts');
  el.setAttribute('data-cz-chart-renderer', renderer);
  el.setAttribute('data-cz-chart-theme', themeKey);

  let lastStructureKey: string | null = null;
  const getStructureKey = (input: PluginChartInput): string => {
    if (!isPresetSpec(input)) return 'raw';
    if (input.kind === 'pie') {
      const isDonut = input.donut !== false;
      const hasCenter = isDonut && Boolean(input.centerLabel || input.centerValue);
      return `pie:${isDonut ? 'donut' : 'full'}:${input.compact ? 'c' : 'f'}:${hasCenter ? 'center' : 'plain'}`;
    }
    const seriesTypes =
      input.series?.map((s) => s.type ?? input.chartType).join(',') ?? input.chartType;
    const hasTarget = typeof input.targetValue === 'number' && Number.isFinite(input.targetValue);
    return `trend:${input.chartType}:${seriesTypes}:${input.compact ? 'c' : 'f'}:${hasTarget ? 'target' : 'plain'}`;
  };

  const render = () => {
    if (chart.isDisposed()) return;
    const nextStructureKey = getStructureKey(currentInput);
    const samePresetStructure =
      isPresetSpec(currentInput) &&
      lastStructureKey !== null &&
      lastStructureKey === nextStructureKey;
    lastStructureKey = nextStructureKey;

    chart.setOption(
      resolveOption(currentInput, currentTokens),
      samePresetStructure
        ? { notMerge: false, replaceMerge: ['series'] }
        : { notMerge: true }
    );
  };

  render();

  const shouldAutoBridge =
    options.autoBridgeTheme ??
    (typeof window !== 'undefined' && window.parent && window.parent !== window);
  const unsubscribeBridge = shouldAutoBridge
    ? connectBridgeTheme((nextTokens) => {
        currentTokens = nextTokens;
        render();
      })
    : null;

  let rafId: number | null = null;
  let lastWidth = el.clientWidth;
  let lastHeight = el.clientHeight;
  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (el.clientWidth <= 0 || el.clientHeight <= 0 || chart.isDisposed()) return;
        if (el.clientWidth === lastWidth && el.clientHeight === lastHeight) return;
        lastWidth = el.clientWidth;
        lastHeight = el.clientHeight;
        chart.resize();
      });
    });
    resizeObserver.observe(el);
  }

  return {
    update(nextInput: PluginChartInput) {
      currentInput = nextInput;
      render();
    },
    setTheme(nextTokens: CZeroChartThemeTokens) {
      currentTokens = nextTokens;
      render();
    },
    resize() {
      if (!chart.isDisposed()) {
        chart.resize();
      }
    },
    on(eventName: string, handler: (params: unknown) => void) {
      chart.on(eventName, handler as never);
    },
    off(eventName: string, handler?: (params: unknown) => void) {
      chart.off(eventName, handler as never);
    },
    getInstance() {
      return chart;
    },
    dispose() {
      unsubscribeBridge?.();
      if (rafId !== null) cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      if (!chart.isDisposed()) {
        try {
          chart.dispose();
        } catch {
          // Ignore canvas/SVG teardown errors in headless or unmounted DOMs
        }
      }
    }
  };
}

export {
  echarts,
  buildFallbackChartTokens,
  buildCZeroEChartsTheme as buildEChartsTheme,
  registerCZeroEChartsTheme as registerTheme,
  resolveChartThemeTokens as resolveThemeTokens,
  buildTrendChartOption,
  buildPieChartOption,
  buildChartOptionFromPreset,
  mergeEditorialChartOption,
  withAlpha
};

export type {
  CZeroChartPresetSpec,
  CZeroChartStyleStandard,
  CZeroChartThemeTokens,
  ECharts,
  EChartsCoreOption,
  PieChartPresetSpec,
  TrendChartPresetSpec
};
