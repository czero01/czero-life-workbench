import type { EChartsCoreOption } from 'echarts/core';
import {
  type CZeroChartThemeTokens,
  withAlpha
} from './tokens.js';

export const CZERO_ECHARTS_THEME_NAME = 'czero-editorial' as const;

export interface CZeroChartStyleStandard {
  readonly version: '1.0.0';
  readonly identity: string;
  readonly rendererPolicy: {
    readonly defaultRenderer: 'svg';
    readonly canvasThresholdPoints: number;
  };
  readonly typography: {
    readonly labelFontToken: '--cz-font-body';
    readonly numericFontToken: '--cz-font-mono';
    readonly numericVariant: 'tabular-nums';
    readonly axisLabelSizePx: { readonly compact: number; readonly full: number };
    readonly legendSizePx: number;
    readonly tooltipSizePx: number;
  };
  readonly geometry: {
    readonly axisLineVisible: false;
    readonly axisTickVisible: false;
    readonly splitLineDash: readonly [number, number];
    readonly splitLineWidthPx: number;
    readonly lineSmooth: number;
    readonly lineWidthPx: { readonly compact: number; readonly full: number };
    readonly barRadiusPx: number;
    readonly barMaxWidthPx: { readonly sparse: number; readonly medium: number; readonly dense: number };
    readonly donutRadius: readonly [string, string];
    readonly pieSliceRadiusPx: number;
    readonly pieSliceBorderWidthPx: number;
    readonly markLineDash: readonly [number, number];
  };
  readonly interaction: {
    readonly tooltipBorderRadiusPx: number;
    readonly tooltipConfine: true;
    readonly animationDurationMs: number;
    readonly respectReducedMotion: true;
  };
  readonly colorHierarchy: {
    readonly primarySeries: 'Inherits card/plugin accentToken (--cz-card-accent / --cz-plugin-accent)';
    readonly multiSeriesPalette: '7-color C-Zero editorial pack accents (light/dark luminance-tuned)';
    readonly structuralInk: 'Derived from --cz-text-muted / --cz-border-subtle / --cz-bg-surface';
    readonly barFocusContrast: 'Latest or selected bar at 100% accent; peer bars at ~70% accent on subtle track';
  };
  readonly forbiddenAntiPatterns: readonly string[];
}

/**
 * Canonical C-Zero LifeOS ECharts Visual Style Standard.
 * Enforced automatically by `buildCZeroEChartsTheme()`, `CZeroChart`, and the
 * shared offline Plugin Chart SDK (`/api/plugin-sdk/czero-chart.js`).
 */
export const CZERO_CHART_STYLE_STANDARD: CZeroChartStyleStandard = {
  version: '1.0.0',
  identity: 'C-Zero Editorial Studio（出版编辑风 · 克制低噪 · 明暗自适应 · 高数据墨水比）',
  rendererPolicy: {
    defaultRenderer: 'svg',
    canvasThresholdPoints: 300
  },
  typography: {
    labelFontToken: '--cz-font-body',
    numericFontToken: '--cz-font-mono',
    numericVariant: 'tabular-nums',
    axisLabelSizePx: { compact: 10.5, full: 11 },
    legendSizePx: 11.5,
    tooltipSizePx: 12
  },
  geometry: {
    axisLineVisible: false,
    axisTickVisible: false,
    splitLineDash: [2, 3],
    splitLineWidthPx: 1,
    lineSmooth: 0.34,
    lineWidthPx: { compact: 2.4, full: 2.8 },
    barRadiusPx: 6,
    barMaxWidthPx: { sparse: 34, medium: 24, dense: 16 },
    donutRadius: ['54%', '82%'],
    pieSliceRadiusPx: 6,
    pieSliceBorderWidthPx: 2,
    markLineDash: [4, 4]
  },
  interaction: {
    tooltipBorderRadiusPx: 10,
    tooltipConfine: true,
    animationDurationMs: 420,
    respectReducedMotion: true
  },
  colorHierarchy: {
    primarySeries: 'Inherits card/plugin accentToken (--cz-card-accent / --cz-plugin-accent)',
    multiSeriesPalette: '7-color C-Zero editorial pack accents (light/dark luminance-tuned)',
    structuralInk: 'Derived from --cz-text-muted / --cz-border-subtle / --cz-bg-surface',
    barFocusContrast: 'Latest or selected bar at 100% accent; peer bars at ~70% accent on subtle track'
  },
  forbiddenAntiPatterns: [
    '禁止保留 ECharts 默认高饱和蓝绿黄配色（如 #5470c6 / #91cc75 / #fac858）',
    '禁止在卡片或常规图表中堆砌 toolbox（保存图片/数据视图/还原工具栏）等 B 端后台控件',
    '禁止使用粗实线坐标轴边框、密格实线底网、3D 拟物效果或厚重发光渐变',
    '禁止饼图/环形图外围拉出杂乱蜘蛛网式引导线标签（统一用 Tooltip + 紧凑图例 / 中心 KPI）',
    '禁止写死浅色专属色值（如 #000 / #333 / #fff），所有颜色须取自 CZeroChartThemeTokens',
    '禁止直接向 ECharts option 传入 var(--cz-*) 或 color-mix() 字符串（须用解析后的 tokens 与 withAlpha）'
  ]
};

/**
 * Builds an official ECharts theme definition matching C-Zero's Editorial Studio standard.
 * Even when a plugin passes a raw custom ECharts `option`, initializing with this theme
 * ensures consistent palette, axis minimalism, hairline dashed gridlines, rounded bars,
 * hollow line nodes, and glass-surface tooltips across both light and dark modes.
 */
export function buildCZeroEChartsTheme(
  tokens: CZeroChartThemeTokens
): Record<string, unknown> {
  const isDark = tokens.colorMode === 'dark';
  const splitLineColor = withAlpha(tokens.borderSubtle, isDark ? 0.65 : 0.85);
  const pointerLineColor = withAlpha(tokens.textMuted, 0.42);
  const shadowColor = isDark
    ? 'rgba(0, 0, 0, 0.55)'
    : 'rgba(24, 20, 14, 0.16)';

  const sharedAxisTheme = {
    axisLine: {
      show: false,
      lineStyle: { color: tokens.borderSubtle }
    },
    axisTick: {
      show: false,
      lineStyle: { color: tokens.borderSubtle }
    },
    axisLabel: {
      show: true,
      color: tokens.textMuted,
      fontFamily: tokens.fontMono,
      fontSize: 11
    },
    splitLine: {
      show: true,
      lineStyle: {
        color: [splitLineColor],
        width: 1,
        type: [2, 3]
      }
    },
    splitArea: {
      show: false
    }
  };

  return {
    color: tokens.palette,
    backgroundColor: 'transparent',
    textStyle: {
      fontFamily: tokens.fontBody,
      color: tokens.textPrimary
    },
    title: {
      textStyle: {
        color: tokens.textPrimary,
        fontFamily: tokens.fontBody,
        fontWeight: 650,
        fontSize: 14
      },
      subtextStyle: {
        color: tokens.textMuted,
        fontFamily: tokens.fontBody,
        fontSize: 11.5
      }
    },
    line: {
      smooth: CZERO_CHART_STYLE_STANDARD.geometry.lineSmooth,
      symbol: 'circle',
      symbolSize: 7,
      lineStyle: {
        width: CZERO_CHART_STYLE_STANDARD.geometry.lineWidthPx.full,
        cap: 'round',
        join: 'round'
      },
      itemStyle: {
        borderWidth: 2.2
      }
    },
    bar: {
      barMaxWidth: CZERO_CHART_STYLE_STANDARD.geometry.barMaxWidthPx.medium,
      itemStyle: {
        borderRadius: [6, 6, 0, 0]
      }
    },
    pie: {
      itemStyle: {
        borderRadius: CZERO_CHART_STYLE_STANDARD.geometry.pieSliceRadiusPx,
        borderColor: tokens.bgSurface,
        borderWidth: CZERO_CHART_STYLE_STANDARD.geometry.pieSliceBorderWidthPx
      },
      label: {
        show: false
      },
      labelLine: {
        show: false
      }
    },
    categoryAxis: {
      ...sharedAxisTheme,
      splitLine: { show: false }
    },
    valueAxis: sharedAxisTheme,
    timeAxis: {
      ...sharedAxisTheme,
      splitLine: { show: false }
    },
    legend: {
      icon: 'circle',
      itemWidth: 8,
      itemHeight: 8,
      itemGap: 14,
      textStyle: {
        color: tokens.textSecondary,
        fontFamily: tokens.fontBody,
        fontSize: CZERO_CHART_STYLE_STANDARD.typography.legendSizePx
      }
    },
    tooltip: {
      confine: true,
      backgroundColor: withAlpha(tokens.bgSurface, isDark ? 0.96 : 0.98),
      borderColor: tokens.borderSubtle,
      borderWidth: 1,
      padding: [8, 11],
      textStyle: {
        color: tokens.textPrimary,
        fontFamily: tokens.fontBody,
        fontSize: CZERO_CHART_STYLE_STANDARD.typography.tooltipSizePx,
        lineHeight: 18
      },
      extraCssText: `border-radius:${CZERO_CHART_STYLE_STANDARD.interaction.tooltipBorderRadiusPx}px;box-shadow:0 10px 24px -10px ${shadowColor};backdrop-filter:blur(8px);font-variant-numeric:tabular-nums;`,
      axisPointer: {
        lineStyle: {
          color: pointerLineColor,
          width: 1,
          type: 'dashed'
        },
        crossStyle: {
          color: pointerLineColor,
          width: 1
        },
        shadowStyle: {
          color: withAlpha(tokens.accent, isDark ? 0.08 : 0.05)
        }
      }
    },
    markPoint: {
      label: {
        color: tokens.bgSurface,
        fontFamily: tokens.fontMono,
        fontSize: 10.5
      }
    },
    markLine: {
      animation: false,
      symbol: ['none', 'none'],
      lineStyle: {
        color: withAlpha(tokens.textMuted, 0.72),
        width: 1.25,
        type: [4, 4]
      },
      label: {
        color: tokens.textMuted,
        fontFamily: tokens.fontMono,
        fontSize: 10.5,
        fontWeight: 600
      }
    },
    toolbox: {
      show: false
    }
  };
}

/**
 * Registers the C-Zero Editorial theme onto an ECharts runtime instance.
 */
export function registerCZeroEChartsTheme(
  echartsLike: { registerTheme: (name: string, theme: Record<string, unknown>) => void },
  tokens: CZeroChartThemeTokens,
  themeName: string = CZERO_ECHARTS_THEME_NAME
): string {
  echartsLike.registerTheme(themeName, buildCZeroEChartsTheme(tokens));
  return themeName;
}

/**
 * Strips B-end chrome (such as `toolbox`) and harmonizes custom raw ECharts options
 * with C-Zero's Editorial visual defaults without breaking intentional data choices.
 */
export function harmonizeRawEChartsOption(
  rawOption: EChartsCoreOption,
  tokens: CZeroChartThemeTokens
): EChartsCoreOption {
  const themeDef = buildCZeroEChartsTheme(tokens);
  const baseTooltip = themeDef.tooltip as Record<string, unknown>;
  const rawTooltip = rawOption.tooltip;
  const mergedTooltip =
    rawTooltip && typeof rawTooltip === 'object' && !Array.isArray(rawTooltip)
      ? { ...baseTooltip, ...rawTooltip }
      : rawTooltip ?? baseTooltip;

  const rawTextStyle =
    rawOption.textStyle && typeof rawOption.textStyle === 'object'
      ? rawOption.textStyle
      : {};

  return {
    animation: !tokens.reducedMotion,
    animationDuration: tokens.reducedMotion
      ? 0
      : CZERO_CHART_STYLE_STANDARD.interaction.animationDurationMs,
    animationDurationUpdate: tokens.reducedMotion ? 0 : 180,
    animationEasing: 'cubicOut',
    color: tokens.palette,
    backgroundColor: 'transparent',
    ...rawOption,
    textStyle: {
      fontFamily: tokens.fontBody,
      color: tokens.textPrimary,
      ...(rawTextStyle as Record<string, unknown>)
    },
    tooltip: mergedTooltip
  };
}
