import { z } from 'zod';
import { safeIdSchema } from './ids.js';
import { SUPPORTED_THEME_SCHEMA } from './version.js';

export const ThemePaletteModeSchema = z.object({
  bgCanvas: z.string(),
  bgSurface: z.string(),
  bgSurfaceMuted: z.string(),
  textPrimary: z.string(),
  textSecondary: z.string(),
  textMuted: z.string(),
  borderSubtle: z.string(),
  borderStrong: z.string(),
  accentPrimary: z.string(),
  accentContrast: z.string(),
  backdropPattern: z.string(),
  packAccents: z.object({
    coral: z.string(),
    sage: z.string(),
    amber: z.string(),
    indigo: z.string(),
    plum: z.string(),
    teal: z.string(),
    slate: z.string()
  })
});

export const ThemeManifestSchema = z.object({
  schemaVersion: z.string().default(SUPPORTED_THEME_SCHEMA),
  id: safeIdSchema,
  name: z.string().min(1).max(60),
  description: z.string().min(1).max(240),
  author: z.string().default('C-Zero'),
  stylesheet: z.string().regex(/^[a-zA-Z0-9._-]+\.css$/).default('theme.css'),
  dimensions: z.object({
    palette: z.object({
      light: ThemePaletteModeSchema,
      dark: ThemePaletteModeSchema
    }),
    typography: z.object({
      headingFont: z.string(),
      bodyFont: z.string(),
      monoFont: z.string(),
      headingWeight: z.string(),
      letterSpacingHeading: z.string()
    }),
    surface: z.object({
      cardRadius: z.string(),
      borderWidth: z.string(),
      borderStyle: z.string(),
      shadowLight: z.string(),
      shadowDark: z.string()
    }),
    controls: z.object({
      checkboxStyle: z.enum([
        'editorial-square',
        'journal-stamp',
        'pixel-star',
        'terminal-bracket'
      ]),
      badgeStyle: z.enum(['pill-outline', 'washi-tape', 'hard-tag']),
      dividerStyle: z.enum(['hairline', 'dashed-stitch', 'double-rule'])
    }),
    motion: z.object({
      hoverTransform: z.string(),
      transitionTiming: z.string(),
      checkAnimation: z.enum(['crisp-pop', 'ink-stamp', 'none'])
    })
  })
});

export type ThemePaletteMode = z.infer<typeof ThemePaletteModeSchema>;
export type ThemeManifest = z.infer<typeof ThemeManifestSchema>;
