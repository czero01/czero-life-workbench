import type { Layout } from './layout.js';

export const STUDIO_THEME_ID = 'czero-editorial';
const retired = new Set(['jarvis-hud', 'cozy-journal', 'obsidian-glass', 'teenage-synth']);

// Previous choices remain readable on disk. Neither HTTP nor MCP reads migrate files.
export function studioLayout(layout: Layout): Layout {
  if (!retired.has(layout.activeTheme) && layout.activeTheme !== STUDIO_THEME_ID) return layout;
  if (layout.activeTheme === STUDIO_THEME_ID && layout.colorMode === 'light') return layout;
  return { ...layout, activeTheme: STUDIO_THEME_ID, colorMode: 'light' };
}
