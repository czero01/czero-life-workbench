import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ECharts, EChartsCoreOption } from 'echarts/core';
import { useTheme } from '../theme-runtime/ThemeProvider.js';
import {
  type CZeroChartPresetSpec,
  buildChartOptionFromPreset,
  mergeEditorialChartOption
} from './presets.js';
import {
  CZERO_ECHARTS_THEME_NAME,
  registerCZeroEChartsTheme
} from './theme-standard.js';
import {
  type CZeroChartThemeTokens,
  resolveChartThemeTokens
} from './tokens.js';

export interface CZeroChartClickEvent {
  dataIndex: number;
  seriesIndex: number;
  seriesName?: string;
  name?: string;
  value?: unknown;
}

export interface CZeroChartProps {
  /** High-level C-Zero preset spec (`trend` or `pie`). */
  spec?: CZeroChartPresetSpec;
  /** Raw ECharts option or factory receiving live resolved theme tokens. */
  option?: EChartsCoreOption | ((tokens: CZeroChartThemeTokens) => EChartsCoreOption);
  /** Chart stage height in CSS pixels or length string. */
  height?: number | string;
  /** Renderer preference: `auto` uses SVG for <= 300 points and Canvas beyond. */
  renderer?: 'auto' | 'svg' | 'canvas';
  /** Optional hint of total data points for `renderer="auto"`. */
  dataCountHint?: number;
  /** Explicit accent token override (defaults to inherited `--cz-card-accent`). */
  accentToken?: string;
  /** Accessible description for screen readers and automated checks. */
  ariaLabel: string;
  className?: string;
  /** Optional externally driven active slice/point index to sync ECharts emphasis highlight. */
  highlightedIndex?: number | null;
  onDataPointClick?: (event: CZeroChartClickEvent) => void;
  onDataPointHover?: (dataIndex: number | null) => void;
}

type EChartsRuntimeModule = typeof import('./echarts-runtime.js');

let runtimePromise: Promise<EChartsRuntimeModule> | null = null;
let cachedRuntime: EChartsRuntimeModule | null = null;

function loadEChartsRuntime(): Promise<EChartsRuntimeModule> {
  if (cachedRuntime) {
    return Promise.resolve(cachedRuntime);
  }
  if (!runtimePromise) {
    runtimePromise = import('./echarts-runtime.js').then((mod) => {
      cachedRuntime = mod;
      return mod;
    });
  }
  return runtimePromise;
}

function inferDataCount(spec?: CZeroChartPresetSpec, hint?: number): number {
  if (typeof hint === 'number' && Number.isFinite(hint) && hint >= 0) {
    return hint;
  }
  if (!spec) return 0;
  if (spec.kind === 'pie') return spec.items.length;
  if (spec.points) return spec.points.length;
  if (spec.series) {
    return spec.series.reduce((acc, s) => acc + s.data.length, 0);
  }
  return 0;
}

function parsePixelHeight(height: number | string): number {
  if (typeof height === 'number' && Number.isFinite(height) && height > 0) {
    return height;
  }
  if (typeof height === 'string') {
    const parsed = Number.parseFloat(height);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 184;
}

function getPresetStructureKey(spec?: CZeroChartPresetSpec): string {
  if (!spec) return 'raw';
  if (spec.kind === 'pie') {
    const isDonut = spec.donut !== false;
    const hasCenter = isDonut && Boolean(spec.centerLabel || spec.centerValue);
    return `pie:${isDonut ? 'donut' : 'full'}:${spec.compact ? 'c' : 'f'}:${hasCenter ? 'center' : 'plain'}`;
  }
  const seriesTypes = spec.series?.map((s) => s.type ?? spec.chartType).join(',') ?? spec.chartType;
  const hasTarget = typeof spec.targetValue === 'number' && Number.isFinite(spec.targetValue);
  return `trend:${spec.chartType}:${seriesTypes}:${spec.compact ? 'c' : 'f'}:${hasTarget ? 'target' : 'plain'}`;
}

function computePresetSignature(
  spec: CZeroChartPresetSpec,
  tokens: CZeroChartThemeTokens,
  instanceId: number
): string {
  const tokenSig = [
    tokens.themeId,
    tokens.colorMode,
    tokens.accent,
    tokens.bgSurface,
    tokens.textPrimary,
    tokens.textSecondary,
    tokens.textMuted,
    tokens.borderSubtle,
    tokens.reducedMotion ? '1' : '0',
    tokens.palette.join(',')
  ].join('|');
  return `${instanceId}#${tokenSig}#${JSON.stringify(spec)}`;
}

export const CZeroChart: React.FC<CZeroChartProps> = ({
  spec,
  option,
  height = 184,
  renderer = 'auto',
  dataCountHint,
  accentToken,
  ariaLabel,
  className,
  highlightedIndex,
  onDataPointClick,
  onDataPointHover
}) => {
  const { theme, resolvedColorMode } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<ECharts | null>(null);
  const instanceIdRef = useRef(0);
  const lastStructureKeyRef = useRef<string | null>(null);
  const lastRenderSigRef = useRef<string | null>(null);
  const heightRef = useRef(height);
  heightRef.current = height;
  const onClickRef = useRef(onDataPointClick);
  const onHoverRef = useRef(onDataPointHover);
  onClickRef.current = onDataPointClick;
  onHoverRef.current = onDataPointHover;

  const [runtime, setRuntime] = useState<EChartsRuntimeModule | null>(cachedRuntime);
  const [domThemeTick, setDomThemeTick] = useState(0);

  const effectiveRenderer: 'svg' | 'canvas' = useMemo(() => {
    if (renderer === 'svg' || renderer === 'canvas') return renderer;
    return inferDataCount(spec, dataCountHint) > 300 ? 'canvas' : 'svg';
  }, [renderer, spec, dataCountHint]);

  // Lazy-load tree-shaken ECharts chunk on first chart mount
  useEffect(() => {
    if (runtime) return;
    let active = true;
    void loadEChartsRuntime().then((mod) => {
      if (active) setRuntime(mod);
    });
    return () => {
      active = false;
    };
  }, [runtime]);

  // Observe external DOM theme / color-mode changes in addition to React context
  useEffect(() => {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') {
      return;
    }
    const observer = new MutationObserver(() => {
      setDomThemeTick((n) => n + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-color-mode']
    });
    return () => observer.disconnect();
  }, []);

  // Initialize and dispose ECharts instance cleanly
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !runtime) return;

    const fallbackHeight = parsePixelHeight(heightRef.current);
    const hasMeasuredSize = el.clientWidth > 0 && el.clientHeight > 0;
    const initialTokens = resolveChartThemeTokens(el, accentToken);
    const themeKey = `${CZERO_ECHARTS_THEME_NAME}-${initialTokens.colorMode}`;
    registerCZeroEChartsTheme(runtime.echarts, initialTokens, themeKey);

    let chart: ECharts;
    try {
      chart = runtime.echarts.init(el, themeKey, {
        renderer: effectiveRenderer,
        ...(hasMeasuredSize ? {} : { width: 360, height: fallbackHeight })
      });
    } catch {
      return;
    }
    instanceRef.current = chart;
    instanceIdRef.current += 1;
    lastStructureKeyRef.current = null;
    lastRenderSigRef.current = null;

    const handleClick = (params: Record<string, unknown>) => {
      const idx = typeof params.dataIndex === 'number' ? params.dataIndex : -1;
      if (idx < 0 || !onClickRef.current) return;
      const zrEvent = params.event as
        | { event?: { stopPropagation?: () => void }; stop?: () => void }
        | undefined;
      zrEvent?.event?.stopPropagation?.();
      zrEvent?.stop?.();
      onClickRef.current({
        dataIndex: idx,
        seriesIndex: typeof params.seriesIndex === 'number' ? params.seriesIndex : 0,
        seriesName: typeof params.seriesName === 'string' ? params.seriesName : undefined,
        name: typeof params.name === 'string' ? params.name : undefined,
        value: params.value
      });
    };

    const handleMouseOver = (params: Record<string, unknown>) => {
      if (typeof params.dataIndex === 'number') {
        onHoverRef.current?.(params.dataIndex);
      }
    };

    const handleAxisPointer = (event: Record<string, unknown>) => {
      const axesInfo = event.axesInfo as Array<{ value?: unknown }> | undefined;
      if (Array.isArray(axesInfo) && axesInfo.length > 0) {
        const val = axesInfo[0]?.value;
        if (typeof val === 'number' && Number.isInteger(val) && val >= 0) {
          onHoverRef.current?.(val);
        }
      }
    };

    const handleGlobalOut = () => {
      onHoverRef.current?.(null);
    };

    chart.on('click', handleClick as never);
    chart.on('mouseover', handleMouseOver as never);
    chart.on('updateAxisPointer', handleAxisPointer as never);
    chart.on('globalout', handleGlobalOut as never);

    let rafId: number | null = null;
    let lastWidth = el.clientWidth;
    let lastHeight = el.clientHeight;
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (rafId !== null) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          rafId = null;
          if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) return;
          if (el.clientWidth === lastWidth && el.clientHeight === lastHeight) return;
          lastWidth = el.clientWidth;
          lastHeight = el.clientHeight;
          if (!chart.isDisposed()) {
            chart.resize();
          }
        });
      });
      resizeObserver.observe(el);
    }

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      chart.off('click', handleClick as never);
      chart.off('mouseover', handleMouseOver as never);
      chart.off('updateAxisPointer', handleAxisPointer as never);
      chart.off('globalout', handleGlobalOut as never);
      if (!chart.isDisposed()) {
        try {
          chart.dispose();
        } catch {
          // Ignore canvas/SVG teardown errors in headless or unmounted DOMs
        }
      }
      if (instanceRef.current === chart) {
        instanceRef.current = null;
      }
      lastStructureKeyRef.current = null;
      lastRenderSigRef.current = null;
    };
  }, [runtime, effectiveRenderer]);

  // Resize smoothly when explicit height changes without tearing down the instance
  useEffect(() => {
    const chart = instanceRef.current;
    const el = containerRef.current;
    if (!chart || chart.isDisposed() || !el) return;
    if (el.clientWidth > 0 && el.clientHeight > 0) {
      chart.resize();
    }
  }, [height]);

  // Apply option updates when data, theme, or color mode changes
  useEffect(() => {
    const chart = instanceRef.current;
    const el = containerRef.current;
    if (!chart || chart.isDisposed() || !el) return;

    const tokens = resolveChartThemeTokens(el, accentToken);
    const structureKey = getPresetStructureKey(spec);

    if (spec) {
      const nextSig = computePresetSignature(spec, tokens, instanceIdRef.current);
      if (lastRenderSigRef.current === nextSig) {
        return;
      }
      lastRenderSigRef.current = nextSig;
    } else {
      lastRenderSigRef.current = null;
    }

    let nextOption: EChartsCoreOption | null = null;

    if (spec) {
      nextOption = buildChartOptionFromPreset(spec, tokens);
    } else if (typeof option === 'function') {
      nextOption = mergeEditorialChartOption(option(tokens), tokens);
    } else if (option) {
      nextOption = mergeEditorialChartOption(option, tokens);
    }

    if (!nextOption) return;

    const isSamePresetStructure =
      Boolean(spec) &&
      lastStructureKeyRef.current !== null &&
      lastStructureKeyRef.current === structureKey;
    lastStructureKeyRef.current = structureKey;

    try {
      if (isSamePresetStructure) {
        chart.setOption(nextOption, {
          notMerge: false,
          replaceMerge: ['series']
        });
      } else {
        chart.setOption(nextOption, { notMerge: true });
      }
    } catch {
      // Guard against transient unmount/disposal states
    }
  }, [
    runtime,
    effectiveRenderer,
    spec,
    option,
    accentToken,
    theme.id,
    resolvedColorMode,
    domThemeTick
  ]);

  // Sync external hover/selection highlight with primary series (index 0)
  useEffect(() => {
    const chart = instanceRef.current;
    if (!chart || chart.isDisposed()) return;
    if (highlightedIndex === undefined) return;
    try {
      chart.dispatchAction({ type: 'downplay', seriesIndex: 0 });
      if (typeof highlightedIndex === 'number' && highlightedIndex >= 0) {
        chart.dispatchAction({
          type: 'highlight',
          seriesIndex: 0,
          dataIndex: highlightedIndex
        });
      }
    } catch {
      // Ignore if series is not yet mounted
    }
  }, [highlightedIndex, runtime, spec, option]);

  const heightCss = typeof height === 'number' ? `${height}px` : height;

  return (
    <div
      ref={containerRef}
      className={className ? `cz-chart-host ${className}` : 'cz-chart-host'}
      style={{ width: '100%', height: heightCss }}
      role="img"
      aria-label={ariaLabel}
      data-cz-chart-engine="echarts"
      data-cz-chart-renderer={effectiveRenderer}
      onMouseLeave={() => onHoverRef.current?.(null)}
    />
  );
};
