import type { ColorMode } from '../schema/layout.js';
import type { ThemeManifest } from '../schema/theme.js';
import type { ResolvedTheme } from '../schema/workbench.js';

import studio from '../../themes/czero-editorial/theme.json';

export const BUILTIN_EDITORIAL_THEME = studio as ThemeManifest;

export function resolveSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

export function resolveEffectiveColorMode(colorMode: ColorMode): 'light' | 'dark' {
  if (colorMode === 'dark') return 'dark';
  if (colorMode === 'light') return 'light';
  return resolveSystemPrefersDark() ? 'dark' : 'light';
}

export function extractThemeManifest(
  theme: ResolvedTheme | ThemeManifest | null | undefined
): ThemeManifest {
  if (!theme) return BUILTIN_EDITORIAL_THEME;
  return 'manifest' in theme ? theme.manifest : theme;
}

export function resolveThemeStylesheetUrl(
  theme: ResolvedTheme | ThemeManifest | null | undefined
): string {
  if (theme && 'stylesheetUrl' in theme && theme.stylesheetUrl) {
    return theme.stylesheetUrl;
  }
  const manifest = extractThemeManifest(theme);
  return `/api/themes/${manifest.id}/stylesheet`;
}

export function computeThemeCssVariables(
  manifest: ThemeManifest,
  mode: 'light' | 'dark'
): Record<string, string> {
  const palette = manifest.dimensions.palette[mode];
  const { typography, surface, motion } = manifest.dimensions;

  return {
    '--cz-bg-canvas': palette.bgCanvas,
    '--cz-bg-surface': palette.bgSurface,
    '--cz-bg-surface-muted': palette.bgSurfaceMuted,
    '--cz-text-primary': palette.textPrimary,
    '--cz-text-secondary': palette.textSecondary,
    '--cz-text-muted': palette.textMuted,
    '--cz-border-subtle': palette.borderSubtle,
    '--cz-border-strong': palette.borderStrong,
    '--cz-accent-primary': palette.accentPrimary,
    '--cz-accent-contrast': palette.accentContrast,
    '--cz-backdrop-pattern': palette.backdropPattern,
    '--cz-pack-coral': palette.packAccents.coral,
    '--cz-pack-sage': palette.packAccents.sage,
    '--cz-pack-amber': palette.packAccents.amber,
    '--cz-pack-indigo': palette.packAccents.indigo,
    '--cz-pack-plum': palette.packAccents.plum,
    '--cz-pack-teal': palette.packAccents.teal,
    '--cz-pack-slate': palette.packAccents.slate,
    '--cz-font-heading': typography.headingFont,
    '--cz-font-body': typography.bodyFont,
    '--cz-font-mono': typography.monoFont,
    '--cz-heading-weight': typography.headingWeight,
    '--cz-heading-tracking': typography.letterSpacingHeading,
    '--cz-card-radius': surface.cardRadius,
    '--cz-border-width': surface.borderWidth,
    '--cz-border-style': surface.borderStyle,
    '--cz-shadow-card': mode === 'dark' ? surface.shadowDark : surface.shadowLight,
    '--cz-hover-transform': motion.hoverTransform,
    '--cz-transition': motion.transitionTiming
  };
}

export function applyThemeToDocument(
  theme: ResolvedTheme | ThemeManifest | null | undefined,
  colorMode: ColorMode,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined
): { manifest: ThemeManifest; resolvedMode: 'light' | 'dark' } {
  const manifest = extractThemeManifest(theme);
  const resolvedMode = resolveEffectiveColorMode(colorMode);

  if (doc) {
    const root = doc.documentElement;
    const { controls, motion } = manifest.dimensions;

    const prevMode = root.getAttribute('data-color-mode');
    const modeChanged = Boolean(prevMode && prevMode !== resolvedMode);
    if (modeChanged) {
      root.setAttribute('data-theme-switching', 'true');
    }

    root.setAttribute('data-theme', manifest.id);
    root.setAttribute('data-color-mode', resolvedMode);
    root.setAttribute('data-checkbox-style', controls.checkboxStyle);
    root.setAttribute('data-badge-style', controls.badgeStyle);
    root.setAttribute('data-divider-style', controls.dividerStyle);
    root.setAttribute('data-check-animation', motion.checkAnimation);

    const vars = computeThemeCssVariables(manifest, resolvedMode);
    for (const [prop, val] of Object.entries(vars)) {
      root.style.setProperty(prop, val);
    }

    if (modeChanged) {
      // Force synchronous style flush with transitions suppressed so every surface snaps atomically (no white flash or stuck WKWebView transitions).
      void root.offsetHeight;
      const clearFlag = () => root.removeAttribute('data-theme-switching');
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => window.requestAnimationFrame(clearFlag));
      } else {
        clearFlag();
      }
    }

    if (doc.head) {
      const href = resolveThemeStylesheetUrl(theme);
      let link = doc.head.querySelector(
        'link[data-cz-theme-css]'
      ) as HTMLLinkElement | null;
      if (!link) {
        link = doc.createElement('link');
        link.rel = 'stylesheet';
        link.setAttribute('data-cz-theme-css', 'true');
        doc.head.appendChild(link);
      }
      if (link.getAttribute('href') !== href) {
        link.setAttribute('href', href);
      }
    }
  }

  return { manifest, resolvedMode };
}
