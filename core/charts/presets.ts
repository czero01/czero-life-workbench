import type { EChartsCoreOption } from 'echarts/core';
import {
  CZERO_CHART_STYLE_STANDARD,
  harmonizeRawEChartsOption
} from './theme-standard.js';
import {
  type CZeroChartThemeTokens,
  escapeChartHtml,
  withAlpha
} from './tokens.js';

export interface TrendPointInput {
  date: string;
  value: number;
  note?: string;
}

export interface TrendSeriesInput {
  name: string;
  data: Array<number | null>;
  type?: 'line' | 'area' | 'bar';
  color?: string;
  stack?: string;
}

export interface TrendChartPresetSpec {
  kind: 'trend';
  chartType: 'line' | 'area' | 'bar' | 'horizontal-bar';
  metricName?: string;
  unit?: string;
  /** Single-series shorthand compatible with `metric-trend` mold payloads. */
  points?: readonly TrendPointInput[];
  /** Multi-series form for category/time comparison charts. */
  categories?: readonly string[];
  series?: readonly TrendSeriesInput[];
  targetValue?: number;
  targetLabel?: string;
  selectedIndex?: number | null;
  compact?: boolean;
  showLegend?: boolean;
  showValueLabels?: boolean;
  valueFormatter?: (value: number) => string;
}

export interface PieChartSliceInput {
  name: string;
  value: number;
  note?: string;
  color?: string;
}

export interface PieChartPresetSpec {
  kind: 'pie';
  donut?: boolean;
  items: readonly PieChartSliceInput[];
  unit?: string;
  title?: string;
  centerLabel?: string;
  centerValue?: string;
  compact?: boolean;
  showLegend?: boolean;
  valueFormatter?: (value: number) => string;
}

export type CZeroChartPresetSpec = TrendChartPresetSpec | PieChartPresetSpec;

function defaultFormatNumber(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (Number.isInteger(value)) {
    return value.toLocaleString('zh-CN');
  }
  return Number(value.toFixed(2)).toLocaleString('zh-CN', {
    maximumFractionDigits: 2
  });
}

function formatAxisCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  if (abs >= 10000) {
    const wan = value / 10000;
    return `${Number.isInteger(wan) ? wan : wan.toFixed(1)}万`;
  }
  if (abs >= 1000 && Number.isInteger(value)) {
    return value.toLocaleString('zh-CN');
  }
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(1)));
}

/**
 * Computes clean, human-friendly axis bounds so ticks never end on awkward decimals
 * like `8.8` when displaying scores, weights, counts, or currency amounts.
 */
function computeNiceAxisBounds(
  values: readonly number[],
  isPureBar: boolean,
  splitCount: number
): { min: number; max: number; interval: number } {
  const safeSplits = Math.max(2, splitCount);
  if (values.length === 0) {
    return { min: 0, max: safeSplits * 2, interval: 2 };
  }

  const hasNegative = values.some((v) => v < 0);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const rawSpan = rawMax - rawMin;
  const rawPaddedMin = isPureBar && !hasNegative
    ? 0
    : rawSpan === 0
      ? rawMin === 0
        ? 0
        : rawMin - Math.max(Math.abs(rawMin) * 0.15, 1)
      : rawMin - rawSpan * 0.18;
  const paddedMin = !hasNegative ? Math.max(0, rawPaddedMin) : rawPaddedMin;
  const paddedMax =
    rawSpan === 0
      ? rawMax === 0
        ? 10
        : rawMax + Math.max(Math.abs(rawMax) * 0.15, 1)
      : rawMax + rawSpan * 0.16;

  const targetRange = Math.max(paddedMax - paddedMin, 1e-6);
  const roughStep = targetRange / safeSplits;
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const normalized = roughStep / magnitude;
  const niceFactor =
    normalized <= 1
      ? 1
      : normalized <= 2
        ? 2
        : normalized <= 2.5
          ? 2.5
          : normalized <= 5
            ? 5
            : 10;
  const step = niceFactor * magnitude;

  const roundClean = (n: number): number => Number(n.toPrecision(10));
  const min =
    !hasNegative && paddedMin <= 0
      ? 0
      : roundClean(Math.floor(paddedMin / step) * step);
  let max = roundClean(Math.ceil(paddedMax / step) * step);
  if (max <= min) {
    max = roundClean(min + step * safeSplits);
  }
  return { min, max, interval: roundClean(step) };
}

function buildEditorialTooltipChrome(tokens: CZeroChartThemeTokens): Record<string, unknown> {
  const isDark = tokens.colorMode === 'dark';
  return {
    confine: true,
    backgroundColor: isDark
      ? withAlpha(tokens.bgSurface, 0.96)
      : withAlpha(tokens.bgSurface, 0.98),
    borderColor: tokens.borderSubtle,
    borderWidth: 1,
    padding: [8, 11],
    textStyle: {
      color: tokens.textPrimary,
      fontFamily: tokens.fontBody,
      fontSize: 12,
      lineHeight: 18
    },
    extraCssText: isDark
      ? 'border-radius:10px;box-shadow:0 10px 26px -8px rgba(0,0,0,0.55);backdrop-filter:blur(8px);font-variant-numeric:tabular-nums;'
      : 'border-radius:10px;box-shadow:0 10px 24px -10px rgba(24,20,14,0.18),0 2px 6px rgba(24,20,14,0.06);backdrop-filter:blur(8px);font-variant-numeric:tabular-nums;'
  };
}

function formatValueWithUnit(
  value: number,
  unit: string | undefined,
  formatter?: (value: number) => string
): string {
  const formatted = formatter ? formatter(value) : defaultFormatNumber(value);
  if (!unit) return formatted;
  if (unit === '¥' || unit === '$') {
    return `${unit}${formatted}`;
  }
  return `${formatted} ${unit}`;
}

/**
 * Builds a C-Zero Editorial ECharts option for `line`, `area`, `bar`, or `horizontal-bar` charts.
 * Preserves full visual consistency across themes, light/dark modes, and compact/full layouts.
 */
export function buildTrendChartOption(
  spec: TrendChartPresetSpec,
  tokens: CZeroChartThemeTokens
): EChartsCoreOption {
  const compact = Boolean(spec.compact);
  const isHorizontal = spec.chartType === 'horizontal-bar';
  const unit = spec.unit?.trim() || '';
  const points = spec.points ?? [];
  const hasMultiSeries = Boolean(spec.series && spec.series.length > 0);

  const categories = hasMultiSeries
    ? [...(spec.categories ?? [])]
    : points.map((pt) => pt.date);

  const resolvedSeries: TrendSeriesInput[] = hasMultiSeries
    ? [...(spec.series ?? [])]
    : [
        {
          name: spec.metricName || '数值',
          type: spec.chartType === 'horizontal-bar' ? 'bar' : spec.chartType,
          color: tokens.accent,
          data: points.map((pt) => pt.value)
        }
      ];

  const allNumericValues: number[] = [];
  for (const s of resolvedSeries) {
    for (const v of s.data) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        allNumericValues.push(v);
      }
    }
  }
  if (typeof spec.targetValue === 'number' && Number.isFinite(spec.targetValue)) {
    allNumericValues.push(spec.targetValue);
  }

  const isPureBar = resolvedSeries.every(
    (s) => (s.type ?? spec.chartType) === 'bar' || isHorizontal
  );
  const axisSplits = compact ? 3 : 4;
  const bounds = computeNiceAxisBounds(allNumericValues, isPureBar, axisSplits);
  const yMin = bounds.min;
  const yMax = bounds.max;
  const yInterval = bounds.interval;

  const showLegend =
    spec.showLegend !== undefined ? spec.showLegend : resolvedSeries.length > 1;
  const singleSeriesCount = !hasMultiSeries ? points.length : 0;

  const axisLabelColor = tokens.textMuted;
  const splitLineColor = withAlpha(
    tokens.borderSubtle,
    tokens.colorMode === 'dark' ? 0.65 : 0.85
  );
  const pointerLineColor = withAlpha(tokens.textMuted, 0.42);
  const barTrackColor = withAlpha(
    tokens.borderSubtle,
    tokens.colorMode === 'dark' ? 0.34 : 0.42
  );

  const markLineConfig =
    typeof spec.targetValue === 'number' && Number.isFinite(spec.targetValue)
      ? {
          silent: true,
          animation: false,
          symbol: ['none', 'none'],
          lineStyle: {
            color: withAlpha(tokens.textMuted, 0.72),
            width: 1.25,
            type: [...CZERO_CHART_STYLE_STANDARD.geometry.markLineDash]
          },
          label: {
            show: true,
            position: 'insideEndTop',
            distance: 4,
            formatter:
              spec.targetLabel ||
              `目标 ${formatValueWithUnit(spec.targetValue, unit, spec.valueFormatter)}`,
            color: tokens.textMuted,
            fontFamily: tokens.fontMono,
            fontSize: 10.5,
            fontWeight: 600,
            padding: [2, 6],
            borderRadius: 4,
            backgroundColor: withAlpha(tokens.bgSurface, 0.9)
          },
          data: [isHorizontal ? { xAxis: spec.targetValue } : { yAxis: spec.targetValue }]
        }
      : undefined;

  const echartsSeries = resolvedSeries.map((s, seriesIdx) => {
    const color = s.color || tokens.palette[seriesIdx % tokens.palette.length] || tokens.accent;
    const effectiveType = isHorizontal
      ? 'bar'
      : s.type ?? (spec.chartType === 'bar' ? 'bar' : spec.chartType);

    if (effectiveType === 'bar') {
      const pointCount = Math.max(s.data.length, 1);
      const dynamicMaxBarWidth = isHorizontal
        ? compact
          ? 14
          : 18
        : pointCount <= 5
          ? 34
          : pointCount <= 12
            ? 24
            : 16;

      const barData = s.data.map((val, idx) => {
        if (val === null) return null;
        const isSingleSeries = !hasMultiSeries;
        const isFocused =
          isSingleSeries &&
          (spec.selectedIndex === idx ||
            (spec.selectedIndex == null && idx === singleSeriesCount - 1));
        const fillColor = isSingleSeries
          ? isFocused
            ? color
            : withAlpha(color, tokens.colorMode === 'dark' ? 0.68 : 0.72)
          : color;
        return {
          value: val,
          itemStyle: {
            color: fillColor,
            borderRadius: isHorizontal ? [0, 6, 6, 0] : [6, 6, 0, 0]
          }
        };
      });

      return {
        id: `cz-trend-${seriesIdx}`,
        name: s.name,
        type: 'bar' as const,
        stack: s.stack,
        barMaxWidth: dynamicMaxBarWidth,
        barCategoryGap: pointCount > 14 ? '28%' : '36%',
        showBackground: !hasMultiSeries && !s.stack,
        backgroundStyle: {
          color: barTrackColor,
          borderRadius: isHorizontal ? [0, 6, 6, 0] : [6, 6, 0, 0]
        },
        emphasis: {
          focus: hasMultiSeries ? 'series' : 'none',
          itemStyle: {
            color
          }
        },
        label: spec.showValueLabels
          ? {
              show: true,
              position: isHorizontal ? 'right' : 'top',
              color: tokens.textSecondary,
              fontFamily: tokens.fontMono,
              fontSize: 11,
              formatter: (p: { value?: unknown }) => {
                const n = Number(p.value);
                return Number.isFinite(n)
                  ? formatValueWithUnit(n, unit, spec.valueFormatter)
                  : '';
              }
            }
          : { show: false },
        markLine: seriesIdx === 0 ? markLineConfig : undefined,
        data: barData
      };
    }

    const showArea =
      effectiveType === 'area' || (!hasMultiSeries && effectiveType === 'line');
    const denseSeries = s.data.length > 24;

    const lineData = s.data.map((val, idx) => {
      if (val === null) return null;
      const isSelected = !hasMultiSeries && spec.selectedIndex === idx;
      const isLatest = !hasMultiSeries && idx === singleSeriesCount - 1;
      if (isSelected || isLatest || singleSeriesCount === 1) {
        return {
          value: val,
          symbolSize: isSelected ? 10 : singleSeriesCount === 1 ? 9 : 8,
          itemStyle: {
            color,
            borderColor: tokens.bgSurface,
            borderWidth: 2,
            shadowBlur: isSelected ? 10 : 6,
            shadowColor: withAlpha(color, 0.35)
          }
        };
      }
      return val;
    });

    return {
      id: `cz-trend-${seriesIdx}`,
      name: s.name,
      type: 'line' as const,
      stack: s.stack,
      smooth: 0.34,
      showSymbol: !denseSeries || s.data.length <= 1,
      symbol: 'circle',
      symbolSize: compact ? 6 : 7,
      lineStyle: {
        width: compact ? 2.4 : 2.8,
        color,
        cap: 'round',
        join: 'round',
        shadowBlur: tokens.colorMode === 'dark' ? 8 : 6,
        shadowOffsetY: 3,
        shadowColor: withAlpha(color, tokens.colorMode === 'dark' ? 0.25 : 0.18)
      },
      itemStyle: {
        color: tokens.bgSurface,
        borderColor: color,
        borderWidth: 2.2
      },
      emphasis: {
        scale: 1.35,
        itemStyle: {
          color,
          borderColor: tokens.bgSurface,
          borderWidth: 2,
          shadowBlur: 10,
          shadowColor: withAlpha(color, 0.4)
        }
      },
      areaStyle: showArea
        ? {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                {
                  offset: 0,
                  color: withAlpha(color, tokens.colorMode === 'dark' ? 0.28 : 0.22)
                },
                {
                  offset: 1,
                  color: withAlpha(color, 0)
                }
              ]
            }
          }
        : undefined,
      markLine: seriesIdx === 0 ? markLineConfig : undefined,
      data: lineData
    };
  });

  const categoryAxis = {
    type: 'category' as const,
    data: categories,
    boundaryGap: isPureBar || isHorizontal || categories.length <= 1,
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: {
      color: axisLabelColor,
      fontFamily: isHorizontal ? tokens.fontBody : tokens.fontMono,
      fontSize: compact ? 10.5 : 11,
      margin: isHorizontal ? 10 : 9,
      hideOverlap: true,
      overflow: 'truncate',
      width: isHorizontal ? 86 : undefined
    }
  };

  const valueAxis = {
    type: 'value' as const,
    min: yMin,
    max: yMax,
    interval: yInterval,
    axisLine: { show: false },
    axisTick: { show: false },
    splitLine: {
      show: true,
      lineStyle: {
        color: splitLineColor,
        width: 1,
        type: [...CZERO_CHART_STYLE_STANDARD.geometry.splitLineDash]
      }
    },
    axisLabel: {
      show: !compact || isHorizontal,
      color: axisLabelColor,
      fontFamily: tokens.fontMono,
      fontSize: 10.5,
      margin: 8,
      formatter: (val: number) => formatAxisCompactNumber(val)
    }
  };

  const tooltipFormatter = (rawParams: unknown): string => {
    const list = Array.isArray(rawParams) ? rawParams : [rawParams];
    const valid = list.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item && typeof item === 'object')
    );
    if (valid.length === 0) return '';

    const first = valid[0];
    const dataIndex =
      typeof first.dataIndex === 'number' ? first.dataIndex : -1;
    const header = escapeChartHtml(String(first.axisValueLabel ?? first.name ?? ''));
    const rows: string[] = [];

    for (const item of valid) {
      const seriesName = escapeChartHtml(String(item.seriesName ?? ''));
      const rawValue =
        item.value && typeof item.value === 'object'
          ? (item.value as { value?: unknown }).value
          : item.value;
      const numeric = Number(rawValue);
      const valText = Number.isFinite(numeric)
        ? escapeChartHtml(formatValueWithUnit(numeric, unit, spec.valueFormatter))
        : '—';
      const dotColor =
        typeof item.color === 'string'
          ? escapeChartHtml(item.color)
          : escapeChartHtml(tokens.accent);
      rows.push(
        `<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;margin-top:4px;">` +
          `<span style="display:inline-flex;align-items:center;gap:6px;color:${escapeChartHtml(tokens.textSecondary)};">` +
          `<span style="width:7px;height:7px;border-radius:999px;background:${dotColor};display:inline-block;"></span>` +
          `${seriesName}</span>` +
          `<strong style="font-family:${escapeChartHtml(tokens.fontMono)};font-weight:650;color:${escapeChartHtml(tokens.textPrimary)};">${valText}</strong>` +
          `</div>`
      );
    }

    const note =
      !hasMultiSeries && dataIndex >= 0 ? points[dataIndex]?.note?.trim() : '';
    const noteHtml = note
      ? `<div style="margin-top:6px;padding-top:5px;border-top:1px solid ${escapeChartHtml(tokens.borderSubtle)};color:${escapeChartHtml(tokens.textMuted)};font-size:11.5px;max-width:220px;white-space:normal;line-height:1.45;">${escapeChartHtml(note)}</div>`
      : '';

    return (
      `<div style="min-width:128px;">` +
      `<div style="font-family:${escapeChartHtml(tokens.fontMono)};font-size:11px;color:${escapeChartHtml(tokens.textMuted)};margin-bottom:2px;">${header}</div>` +
      rows.join('') +
      noteHtml +
      `</div>`
    );
  };

  return {
    animation: !tokens.reducedMotion,
    animationDuration: tokens.reducedMotion
      ? 0
      : CZERO_CHART_STYLE_STANDARD.interaction.animationDurationMs,
    animationDurationUpdate: tokens.reducedMotion ? 0 : 180,
    animationEasing: 'cubicOut',
    color: tokens.palette,
    textStyle: {
      fontFamily: tokens.fontBody,
      color: tokens.textPrimary
    },
    grid: {
      top: showLegend ? 32 : compact ? 18 : 20,
      right: isHorizontal && spec.showValueLabels ? 56 : compact ? 14 : 16,
      bottom: compact ? 24 : 28,
      left: isHorizontal ? 8 : compact ? 14 : 10,
      containLabel: !compact || isHorizontal
    },
    legend: showLegend
      ? {
          top: 0,
          left: 0,
          icon: 'circle',
          itemWidth: 8,
          itemHeight: 8,
          itemGap: 14,
          textStyle: {
            color: tokens.textSecondary,
            fontSize: 11.5,
            fontFamily: tokens.fontBody
          }
        }
      : { show: false },
    tooltip: {
      ...buildEditorialTooltipChrome(tokens),
      trigger: 'axis',
      axisPointer: {
        type: isPureBar ? 'shadow' : 'line',
        lineStyle: {
          color: pointerLineColor,
          width: 1,
          type: 'dashed'
        },
        shadowStyle: {
          color: withAlpha(tokens.accent, tokens.colorMode === 'dark' ? 0.08 : 0.05)
        }
      },
      formatter: tooltipFormatter
    },
    xAxis: isHorizontal ? valueAxis : categoryAxis,
    yAxis: isHorizontal ? categoryAxis : valueAxis,
    series: echartsSeries
  };
}

function formatPieCenterRichText(
  centerValue: string | undefined,
  centerLabel: string | undefined
): string {
  const lines: string[] = [];
  const rawVal = (centerValue ?? '').trim();
  if (rawVal) {
    const prefixCurrency = /^([¥$€£])\s*(.+)$/.exec(rawVal);
    const trailingUnit = /^([+-]?[\d,]+(?:\.\d+)?)\s+(.+)$/.exec(rawVal);
    if (prefixCurrency) {
      lines.push(`{prefix|${prefixCurrency[1]}}{val|${prefixCurrency[2]}}`);
    } else if (trailingUnit) {
      lines.push(`{val|${trailingUnit[1]}}{unit| ${trailingUnit[2]}}`);
    } else {
      lines.push(`{val|${rawVal}}`);
    }
  }
  const rawLabel = (centerLabel ?? '').trim();
  if (rawLabel) {
    lines.push(`{label|${rawLabel}}`);
  }
  return lines.join('\n');
}

/**
 * Builds a C-Zero Editorial ECharts option for `pie` or `donut` breakdown charts.
 */
export function buildPieChartOption(
  spec: PieChartPresetSpec,
  tokens: CZeroChartThemeTokens
): EChartsCoreOption {
  const isDonut = spec.donut !== false;
  const compact = Boolean(spec.compact);
  const unit = spec.unit?.trim() || '';
  const showLegend = spec.showLegend ?? !compact;
  const isDark = tokens.colorMode === 'dark';
  const positiveSliceCount = spec.items.filter(
    (item) => Number.isFinite(item.value) && item.value > 0
  ).length;
  const singleSlice = positiveSliceCount <= 1;

  const totalValue = spec.items.reduce(
    (acc, item) => acc + (Number.isFinite(item.value) && item.value > 0 ? item.value : 0),
    0
  );
  const shareLabelByName = new Map<string, string>();
  for (const item of spec.items) {
    if (totalValue <= 0 || !Number.isFinite(item.value) || item.value <= 0) {
      shareLabelByName.set(item.name, '0%');
    } else {
      const rawPct = (item.value / totalValue) * 100;
      shareLabelByName.set(
        item.name,
        rawPct > 0 && rawPct < 0.5 ? '<1%' : `${Math.round(rawPct)}%`
      );
    }
  }

  const centerX = showLegend && !compact ? '33%' : '50%';
  const centerY = showLegend && compact ? '43%' : '50%';
  const donutRadius: [string, string] = compact
    ? ['64%', '84%']
    : [...CZERO_CHART_STYLE_STANDARD.geometry.donutRadius];

  const data = spec.items.map((item, idx) => ({
    name: item.name,
    value: item.value,
    note: item.note,
    itemStyle: {
      color: item.color || tokens.palette[idx % tokens.palette.length] || tokens.accent,
      borderRadius: isDonut ? (singleSlice ? 0 : CZERO_CHART_STYLE_STANDARD.geometry.pieSliceRadiusPx) : 4,
      borderColor: tokens.bgSurface,
      borderWidth: isDonut ? 0 : 2
    }
  }));

  const tooltipFormatter = (rawParam: unknown): string => {
    const param = (rawParam && typeof rawParam === 'object'
      ? rawParam
      : {}) as Record<string, unknown>;
    const name = escapeChartHtml(String(param.name ?? ''));
    const numeric = Number(param.value);
    const valText = Number.isFinite(numeric)
      ? escapeChartHtml(formatValueWithUnit(numeric, unit, spec.valueFormatter))
      : '—';
    const pct =
      typeof param.percent === 'number' && Number.isFinite(param.percent)
        ? `${Number(param.percent.toFixed(1))}%`
        : '';
    const dotColor =
      typeof param.color === 'string'
        ? escapeChartHtml(param.color)
        : escapeChartHtml(tokens.accent);
    const note =
      param.data && typeof param.data === 'object'
        ? String((param.data as { note?: unknown }).note ?? '').trim()
        : '';
    const noteHtml = note
      ? `<div style="margin-top:5px;color:${escapeChartHtml(tokens.textMuted)};font-size:11px;">${escapeChartHtml(note)}</div>`
      : '';

    return (
      `<div style="min-width:128px;">` +
      `<div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;">` +
      `<span style="width:8px;height:8px;border-radius:999px;background:${dotColor};display:inline-block;"></span>` +
      `<span style="font-weight:600;color:${escapeChartHtml(tokens.textPrimary)};">${name}</span>` +
      `</div>` +
      `<div style="display:flex;align-items:baseline;justify-content:space-between;gap:12px;font-family:${escapeChartHtml(tokens.fontMono)};">` +
      `<strong>${valText}</strong>` +
      (pct ? `<span style="color:${escapeChartHtml(tokens.textMuted)};">${pct}</span>` : '') +
      `</div>` +
      noteHtml +
      `</div>`
    );
  };

  const hasCenterText = isDonut && Boolean(spec.centerLabel || spec.centerValue);
  const centerRichText = hasCenterText
    ? formatPieCenterRichText(spec.centerValue, spec.centerLabel)
    : '';
  const centerValueLen = (spec.centerValue ?? '').trim().length;
  const valFontSize = compact
    ? centerValueLen > 10
      ? 12.5
      : centerValueLen > 7
        ? 14
        : 16
    : centerValueLen > 10
      ? 14
      : centerValueLen > 8
        ? 16
        : 20;

  const series: Array<Record<string, unknown>> = [
    {
      id: 'cz-pie-main',
      name: spec.title || '占比',
      type: 'pie',
      z: 2,
      radius: isDonut ? donutRadius : '78%',
      center: [centerX, centerY],
      padAngle: isDonut && !singleSlice ? 3 : 0,
      minAngle: !singleSlice ? 4 : 0,
      avoidLabelOverlap: true,
      label: { show: false },
      labelLine: { show: false },
      emphasis: {
        scale: true,
        scaleSize: 4,
        itemStyle: {
          shadowBlur: 12,
          shadowColor: withAlpha(tokens.textPrimary, isDark ? 0.3 : 0.12)
        }
      },
      data
    }
  ];

  if (isDonut) {
    // Whisper-fine inner concentric hairline framing the centered KPI
    series.push({
      id: 'cz-pie-dial',
      name: '__cz_donut_dial',
      type: 'pie',
      z: 1,
      radius: compact ? ['55.5%', '56.7%'] : ['57%', '58%'],
      center: [centerX, centerY],
      silent: true,
      animation: false,
      legendHoverLink: false,
      tooltip: { show: false },
      label: { show: false },
      labelLine: { show: false },
      emphasis: { disabled: true },
      data: [
        {
          value: 1,
          itemStyle: {
            color: withAlpha(tokens.borderSubtle, isDark ? 0.34 : 0.58),
            borderWidth: 0
          }
        }
      ]
    });
  }

  return {
    animation: !tokens.reducedMotion,
    animationDuration: tokens.reducedMotion ? 0 : 420,
    animationDurationUpdate: tokens.reducedMotion ? 0 : 220,
    animationEasing: 'cubicOut',
    animationEasingUpdate: 'cubicOut',
    color: tokens.palette,
    textStyle: {
      fontFamily: tokens.fontBody,
      color: tokens.textPrimary
    },
    title: hasCenterText
      ? {
          text: centerRichText,
          left: centerX,
          top: centerY,
          textAlign: 'center',
          textVerticalAlign: 'middle',
          padding: 0,
          textStyle: {
            rich: {
              prefix: {
                color: tokens.textSecondary,
                fontFamily: tokens.fontMono,
                fontSize: compact ? 11 : 12.5,
                fontWeight: 600,
                padding: [0, 1, 2, 0]
              },
              val: {
                color: tokens.textPrimary,
                fontFamily: tokens.fontMono,
                fontSize: valFontSize,
                fontWeight: 700,
                lineHeight: valFontSize + 4
              },
              unit: {
                color: tokens.textSecondary,
                fontFamily: tokens.fontBody,
                fontSize: compact ? 10.5 : 11.5,
                fontWeight: 500,
                padding: [0, 0, 2, 1]
              },
              label: {
                color: tokens.textMuted,
                fontFamily: tokens.fontBody,
                fontSize: 11,
                fontWeight: 500,
                lineHeight: 18
              }
            }
          }
        }
      : undefined,
    tooltip: {
      ...buildEditorialTooltipChrome(tokens),
      trigger: 'item',
      formatter: tooltipFormatter
    },
    legend: showLegend
      ? compact
        ? {
            bottom: 0,
            left: 'center',
            icon: 'circle',
            itemWidth: 8,
            itemHeight: 8,
            itemGap: 10,
            textStyle: {
              color: tokens.textSecondary,
              fontSize: 11,
              fontFamily: tokens.fontBody
            }
          }
        : {
            orient: 'vertical',
            left: '62%',
            right: 6,
            top: 'middle',
            icon: 'circle',
            itemWidth: 8,
            itemHeight: 8,
            itemGap: 11,
            formatter: (name: string) => {
              const pctLabel = shareLabelByName.get(name);
              const trimmed = name.length > 7 ? `${name.slice(0, 6)}…` : name;
              return pctLabel !== undefined
                ? `{name|${trimmed}}  {pct|${pctLabel}}`
                : `{name|${trimmed}}`;
            },
            textStyle: {
              rich: {
                name: {
                  color: tokens.textPrimary,
                  fontSize: 12,
                  fontWeight: 550,
                  fontFamily: tokens.fontBody
                },
                pct: {
                  color: tokens.textMuted,
                  fontSize: 11.5,
                  fontWeight: 600,
                  fontFamily: tokens.fontMono
                }
              }
            }
          }
      : { show: false },
    series
  };
}

export function buildChartOptionFromPreset(
  spec: CZeroChartPresetSpec,
  tokens: CZeroChartThemeTokens
): EChartsCoreOption {
  if (spec.kind === 'pie') {
    return buildPieChartOption(spec, tokens);
  }
  return buildTrendChartOption(spec, tokens);
}

/**
 * Merges C-Zero editorial visual defaults onto a raw custom ECharts option
 * without clobbering explicit user-provided properties.
 */
export function mergeEditorialChartOption(
  rawOption: EChartsCoreOption,
  tokens: CZeroChartThemeTokens
): EChartsCoreOption {
  return harmonizeRawEChartsOption(rawOption, tokens);
}
