export const CZERO_CHART_SUPPORTED_PRESETS = [
  'line',
  'area',
  'bar',
  'horizontal-bar',
  'pie',
  'donut'
] as const;

export type CZeroChartPresetKind = (typeof CZERO_CHART_SUPPORTED_PRESETS)[number];

export interface CZeroChartThemeTokens {
  themeId: string;
  colorMode: 'light' | 'dark';
  accentToken: string;
  accent: string;
  bgCanvas: string;
  bgSurface: string;
  bgSurfaceMuted: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  borderSubtle: string;
  borderStrong: string;
  fontBody: string;
  fontMono: string;
  cardRadius: string;
  palette: string[];
  reducedMotion: boolean;
}

const ACCENT_ORDER = [
  'coral',
  'sage',
  'amber',
  'indigo',
  'plum',
  'teal',
  'slate'
] as const;

const FALLBACK_PALETTE_LIGHT = {
  bgCanvas: '#f7f7f5',
  bgSurface: '#ffffff',
  bgSurfaceMuted: '#f3f3f1',
  textPrimary: '#1c1c1b',
  textSecondary: '#535451',
  textMuted: '#757672',
  borderSubtle: '#e5e5e1',
  borderStrong: '#222320',
  accentPrimary: '#e64d1b',
  packAccents: {
    coral: '#f46532',
    sage: '#359463',
    amber: '#d58b1a',
    indigo: '#8764e9',
    plum: '#bc5586',
    teal: '#21978f',
    slate: '#437fe8'
  }
} as const;

const FALLBACK_PALETTE_DARK = {
  bgCanvas: '#161719',
  bgSurface: '#202225',
  bgSurfaceMuted: '#292c30',
  textPrimary: '#f5f4f1',
  textSecondary: '#cdcfce',
  textMuted: '#a8abae',
  borderSubtle: '#3a3d41',
  borderStrong: '#e6e6e3',
  accentPrimary: '#ff8759',
  packAccents: {
    coral: '#ff9068',
    sage: '#76d7a0',
    amber: '#f5bc64',
    indigo: '#b6a0ff',
    plum: '#f394c2',
    teal: '#62d4c9',
    slate: '#8eb7ff'
  }
} as const;

const FALLBACK_FONT_BODY =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif';
const FALLBACK_FONT_MONO =
  '"SF Mono", ui-monospace, "JetBrains Mono", Menlo, Monaco, Consolas, monospace';

const SIMPLE_COLOR_RE =
  /^(#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\([^)]+\)|hsla?\([^)]+\))$/i;

let probeEl: HTMLSpanElement | null = null;

function getColorProbe(): HTMLSpanElement | null {
  if (typeof document === 'undefined' || !document.body) return null;
  if (!probeEl || !probeEl.isConnected) {
    probeEl = document.createElement('span');
    probeEl.setAttribute('aria-hidden', 'true');
    probeEl.style.cssText =
      'position:fixed;left:-9999px;top:-9999px;width:0;height:0;opacity:0;pointer-events:none;';
    document.body.appendChild(probeEl);
  }
  return probeEl;
}

function readCssVar(styles: CSSStyleDeclaration | null, name: string): string {
  if (!styles) return '';
  try {
    return styles.getPropertyValue(name).trim();
  } catch {
    return '';
  }
}

function expandCssVars(
  raw: string,
  elStyles: CSSStyleDeclaration | null,
  rootStyles: CSSStyleDeclaration | null,
  depth = 0
): string {
  if (!raw || depth > 4 || !raw.includes('var(')) {
    return raw.trim();
  }
  const replaced = raw.replace(
    /var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g,
    (_match, varName: string, fallback?: string) => {
      const value =
        readCssVar(elStyles, varName) ||
        readCssVar(rootStyles, varName) ||
        (fallback ? fallback.trim() : '');
      return value;
    }
  );
  if (replaced === raw) return replaced.trim();
  return expandCssVars(replaced, elStyles, rootStyles, depth + 1);
}

/**
 * Resolves a CSS color expression (including custom properties or `color-mix()`)
 * into a concrete ECharts-safe color string (`#hex` or `rgb/rgba(...)`).
 */
export function resolveCssColor(
  rawExpression: string,
  elStyles: CSSStyleDeclaration | null,
  rootStyles: CSSStyleDeclaration | null,
  fallback: string
): string {
  const expanded = expandCssVars(rawExpression, elStyles, rootStyles).trim();
  if (!expanded) return fallback;
  if (SIMPLE_COLOR_RE.test(expanded)) {
    return expanded;
  }

  // Resolve complex CSS expressions like `color-mix(...)` via an offscreen DOM probe
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const probe = getColorProbe();
    if (probe) {
      probe.style.color = '';
      probe.style.color = expanded;
      if (probe.style.color) {
        const computed = window.getComputedStyle(probe).color.trim();
        if (computed && SIMPLE_COLOR_RE.test(computed)) {
          return computed;
        }
      }
    }
  }

  return fallback;
}

function parseHexChannel(hex: string): [number, number, number] | null {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3 || clean.length === 4) {
    const r = Number.parseInt(clean[0] + clean[0], 16);
    const g = Number.parseInt(clean[1] + clean[1], 16);
    const b = Number.parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  }
  if (clean.length === 6 || clean.length === 8) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  }
  return null;
}

function parseRgbChannels(color: string): [number, number, number] | null {
  const trimmed = color.trim();
  if (trimmed.startsWith('#')) {
    return parseHexChannel(trimmed);
  }
  const match = /^rgba?\(\s*([0-9.]+)\s*[\s,]\s*([0-9.]+)\s*[\s,]\s*([0-9.]+)/i.exec(trimmed);
  if (!match) return null;
  const r = Math.round(Number(match[1]));
  const g = Math.round(Number(match[2]));
  const b = Math.round(Number(match[3]));
  if (
    !Number.isFinite(r) ||
    !Number.isFinite(g) ||
    !Number.isFinite(b)
  ) {
    return null;
  }
  return [
    Math.min(255, Math.max(0, r)),
    Math.min(255, Math.max(0, g)),
    Math.min(255, Math.max(0, b))
  ];
}

/**
 * Converts a resolved `#hex` or `rgb()/rgba()` color into `rgba(r, g, b, alpha)`
 * without using CSS `color-mix()`, which ECharts canvas/SVG parsers reject.
 */
export function withAlpha(color: string, alpha: number): string {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(alpha) ? alpha : 1));
  const rgb = parseRgbChannels(color);
  if (!rgb) {
    return color;
  }
  const roundedAlpha = Math.round(clamped * 1000) / 1000;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${roundedAlpha})`;
}

export function escapeChartHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildFallbackChartTokens(
  colorMode: 'light' | 'dark' = 'light',
  accentToken = 'coral',
  themeId = 'czero-editorial'
): CZeroChartThemeTokens {
  const base = colorMode === 'dark' ? FALLBACK_PALETTE_DARK : FALLBACK_PALETTE_LIGHT;
  const knownAccent =
    (base.packAccents as Record<string, string>)[accentToken] ?? base.accentPrimary;
  const palette: string[] = [knownAccent];
  for (const key of ACCENT_ORDER) {
    const col = base.packAccents[key];
    if (!palette.includes(col)) {
      palette.push(col);
    }
  }
  return {
    themeId,
    colorMode,
    accentToken,
    accent: knownAccent,
    bgCanvas: base.bgCanvas,
    bgSurface: base.bgSurface,
    bgSurfaceMuted: base.bgSurfaceMuted,
    textPrimary: base.textPrimary,
    textSecondary: base.textSecondary,
    textMuted: base.textMuted,
    borderSubtle: base.borderSubtle,
    borderStrong: base.borderStrong,
    fontBody: FALLBACK_FONT_BODY,
    fontMono: FALLBACK_FONT_MONO,
    cardRadius: '20px',
    palette,
    reducedMotion: false
  };
}

/**
 * Resolves live C-Zero theme tokens from the active DOM CSS custom properties so
 * ECharts always matches the active theme, light/dark mode, and card accent token.
 */
export function resolveChartThemeTokens(
  element?: Element | null,
  accentToken?: string
): CZeroChartThemeTokens {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return buildFallbackChartTokens('light', accentToken || 'coral');
  }

  const root = document.documentElement;
  const themeId = root.dataset.theme || 'czero-editorial';
  const colorMode: 'light' | 'dark' =
    root.dataset.colorMode === 'dark' ? 'dark' : 'light';
  const fallback = buildFallbackChartTokens(colorMode, accentToken || 'coral', themeId);

  let rootStyles: CSSStyleDeclaration | null = null;
  let elStyles: CSSStyleDeclaration | null = null;
  try {
    rootStyles = window.getComputedStyle(root);
    elStyles = element ? window.getComputedStyle(element) : rootStyles;
  } catch {
    return fallback;
  }

  const effectiveAccentToken =
    accentToken ||
    (element?.getAttribute('data-accent') ?? '') ||
    'coral';

  const packAccents = ACCENT_ORDER.map((token) =>
    resolveCssColor(
      readCssVar(rootStyles, `--cz-pack-${token}`),
      elStyles,
      rootStyles,
      (colorMode === 'dark'
        ? FALLBACK_PALETTE_DARK.packAccents
        : FALLBACK_PALETTE_LIGHT.packAccents)[token]
    )
  );

  const rawCardAccent =
    readCssVar(elStyles, '--cz-card-accent') ||
    readCssVar(elStyles, '--cz-plugin-accent') ||
    readCssVar(rootStyles, `--cz-pack-${effectiveAccentToken}`) ||
    readCssVar(rootStyles, '--cz-accent-primary');

  const accentFallback =
    (colorMode === 'dark'
      ? FALLBACK_PALETTE_DARK.packAccents
      : FALLBACK_PALETTE_LIGHT.packAccents)[
      effectiveAccentToken as keyof typeof FALLBACK_PALETTE_LIGHT.packAccents
    ] ?? fallback.accent;

  const accent = resolveCssColor(rawCardAccent, elStyles, rootStyles, accentFallback);

  const palette: string[] = [accent];
  for (const col of packAccents) {
    if (!palette.includes(col)) {
      palette.push(col);
    }
  }

  let reducedMotion = false;
  try {
    reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    reducedMotion = false;
  }

  return {
    themeId,
    colorMode,
    accentToken: effectiveAccentToken,
    accent,
    bgCanvas: resolveCssColor(
      readCssVar(rootStyles, '--cz-bg-canvas'),
      elStyles,
      rootStyles,
      fallback.bgCanvas
    ),
    bgSurface: resolveCssColor(
      readCssVar(rootStyles, '--cz-bg-surface'),
      elStyles,
      rootStyles,
      fallback.bgSurface
    ),
    bgSurfaceMuted: resolveCssColor(
      readCssVar(rootStyles, '--cz-bg-surface-muted'),
      elStyles,
      rootStyles,
      fallback.bgSurfaceMuted
    ),
    textPrimary: resolveCssColor(
      readCssVar(rootStyles, '--cz-text-primary'),
      elStyles,
      rootStyles,
      fallback.textPrimary
    ),
    textSecondary: resolveCssColor(
      readCssVar(rootStyles, '--cz-text-secondary'),
      elStyles,
      rootStyles,
      fallback.textSecondary
    ),
    textMuted: resolveCssColor(
      readCssVar(rootStyles, '--cz-text-muted'),
      elStyles,
      rootStyles,
      fallback.textMuted
    ),
    borderSubtle: resolveCssColor(
      readCssVar(rootStyles, '--cz-border-subtle'),
      elStyles,
      rootStyles,
      fallback.borderSubtle
    ),
    borderStrong: resolveCssColor(
      readCssVar(rootStyles, '--cz-border-strong'),
      elStyles,
      rootStyles,
      fallback.borderStrong
    ),
    fontBody: readCssVar(rootStyles, '--cz-font-body') || fallback.fontBody,
    fontMono: readCssVar(rootStyles, '--cz-font-mono') || fallback.fontMono,
    cardRadius: readCssVar(rootStyles, '--cz-card-radius') || fallback.cardRadius,
    palette,
    reducedMotion
  };
}

export function isCZeroChartThemeTokens(value: unknown): value is CZeroChartThemeTokens {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.accent === 'string' &&
    typeof candidate.bgSurface === 'string' &&
    typeof candidate.textPrimary === 'string' &&
    Array.isArray(candidate.palette)
  );
}
