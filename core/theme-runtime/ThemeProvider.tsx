import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ColorMode } from '../schema/layout.js';
import type { ThemeManifest } from '../schema/theme.js';
import type { ResolvedTheme } from '../schema/workbench.js';
import {
  BUILTIN_EDITORIAL_THEME,
  applyThemeToDocument,
  extractThemeManifest,
  resolveEffectiveColorMode
} from './themeRegistry.js';

export interface ThemeContextValue {
  theme: ThemeManifest;
  colorMode: ColorMode;
  resolvedColorMode: 'light' | 'dark';
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: BUILTIN_EDITORIAL_THEME,
  colorMode: 'light',
  resolvedColorMode: 'light'
});

export interface ThemeProviderProps {
  theme: ResolvedTheme | ThemeManifest | null | undefined;
  colorMode: ColorMode;
  children: React.ReactNode;
}

export const ThemeProvider: React.FC<ThemeProviderProps> = ({
  theme,
  colorMode,
  children
}) => {
  const [systemDarkTick, setSystemDarkTick] = useState(0);

  useEffect(() => {
    if (
      colorMode !== 'system' ||
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return;
    }

    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = () => setSystemDarkTick((n) => n + 1);

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
    if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(handleChange);
      return () => mediaQuery.removeListener(handleChange);
    }
  }, [colorMode]);

  const manifest = useMemo(() => extractThemeManifest(theme), [theme]);
  const resolvedColorMode = useMemo(
    () => resolveEffectiveColorMode(colorMode),
    [colorMode, systemDarkTick]
  );

  useEffect(() => {
    applyThemeToDocument(theme, colorMode);
  }, [theme, colorMode, systemDarkTick]);

  const contextValue = useMemo<ThemeContextValue>(
    () => ({
      theme: manifest,
      colorMode,
      resolvedColorMode
    }),
    [manifest, colorMode, resolvedColorMode]
  );

  return (
    <ThemeContext.Provider value={contextValue}>{children}</ThemeContext.Provider>
  );
};

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
