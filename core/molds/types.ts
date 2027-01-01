import { useSyncExternalStore } from 'react';
import type React from 'react';
import type { CardTone, PackAestheticStyle, PackManifest } from '../schema/pack.js';

export type MoldOperation = 'replace' | 'merge' | 'append' | 'toggle';

export interface MoldAestheticContext {
  packCategory?: PackManifest['category'];
  aestheticStyle?: PackAestheticStyle;
  cardTone?: CardTone;
  packName?: string;
}

export function inferPackCategoryFromId(
  packId?: string
): PackManifest['category'] | undefined {
  if (!packId) return undefined;
  if (packId.startsWith('custom-') || packId.startsWith('hobby-')) return 'custom';
  if (packId.startsWith('core-')) return 'core';
  if (packId.startsWith('pack-')) return 'official';
  return undefined;
}

export function resolveEffectivePackCategory(
  aesthetic?: MoldAestheticContext,
  packId?: string
): PackManifest['category'] | undefined {
  return aesthetic?.packCategory ?? inferPackCategoryFromId(packId);
}

export function buildMoldSurfaceAttributes(
  aesthetic?: MoldAestheticContext,
  packId?: string
): Record<string, string> {
  const category = resolveEffectivePackCategory(aesthetic, packId);
  const attrs: Record<string, string> = {};
  if (category) {
    attrs['data-pack-category'] = category;
  }
  if (aesthetic?.aestheticStyle) {
    attrs['data-aesthetic-style'] = aesthetic.aestheticStyle;
  }
  if (aesthetic?.cardTone) {
    attrs['data-card-tone'] = aesthetic.cardTone;
  }
  return attrs;
}

export type MoldMutationHandler = (
  packId: string,
  cardId: string,
  operation: MoldOperation,
  payload: unknown
) => Promise<void>;

export interface MoldActionContext {
  onNavigateTab?: (
    tab: 'desk' | 'knowledge' | 'connectors' | 'autopilot',
    opts?: { connectorId?: string }
  ) => void;
  connectorSummary?: {
    configuredCount: number;
    totalDocs: number;
  };
  // Cross-pack domain synergy hooks:
  onTriggerWeeklyReview?: (opts?: {
    syncActivityToday?: boolean;
    syncOnly?: boolean;
  }) => Promise<string | void>;
  suppressReviewBar?: boolean;
  reviewBusy?: boolean;
  onSplitToFocus?: (item: { title: string; subtitle?: string }) => Promise<void>;
  onAddMissingIngredientsToGrocery?: (
    items: Array<{ name: string; amount?: string }>
  ) => Promise<number>;
  profileConstraints?: {
    dailyCaloriesTarget?: number | null;
    dailyProteinGramsTarget?: number | null;
    weeklyGroceryBudget?: number | null;
    monthlyLivingBudget?: number | null;
    dietaryRestrictions?: string[];
    hasPets?: boolean;
    petNames?: string[];
  };
  enabledPackIds?: string[];
  // Shared master-password encrypted session hooks (in-memory only, zero disk persistence):
  vaultSessionToken?: string | null;
  vaultTick?: number;
  onVaultSessionTokenChange?: (token: string | null) => void;
  onBillsPolicySync?: (summary: { billsCount: number; allowAiRead: boolean }) => void;
  onOpenLedgerCabin?: () => void;
}

/**
 * Generate a schema-compliant safe ID matching `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`.
 */
export function generateSafeId(prefix = 'item'): string {
  const cleanPrefix =
    prefix
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'item';
  const ts = Date.now().toString(36);
  const rand = (Math.random().toString(36).slice(2) + '0000').slice(0, 4);
  const raw = `${cleanPrefix}-${ts}-${rand}`
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
  return raw.length > 0 ? raw : 'item-1';
}

export function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getTodayShortDate(): string {
  const now = new Date();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${m}-${d}`;
}

export function addDaysToIsoDate(isoDate: string, days: number): string {
  const parts = isoDate.split('-').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    return getTodayIsoDate();
  }
  const utc = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseTagList(raw: string, maxLen = 30): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of raw.split(/[,，、\s]+/)) {
    const cleaned = part.trim().replace(/^#+/, '').slice(0, maxLen).trim();
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      tags.push(cleaned);
    }
  }
  return tags;
}

export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function stopCardEvent(e: React.SyntheticEvent): void {
  e.stopPropagation();
}

/**
 * Prevent DeepCabinDrawer global shortcuts (`/` focuses drawer search, `Escape` closes drawer)
 * from hijacking active inline mold inputs.
 */
export function handleEditorKeyDown(
  e: React.KeyboardEvent,
  onCancel?: () => void
): void {
  if (e.key === '/') {
    e.stopPropagation();
    return;
  }
  if (e.key === 'Escape' && onCancel) {
    e.preventDefault();
    e.stopPropagation();
    onCancel();
  }
}

const MOBILE_VIEWPORT_QUERY = '(max-width: 720px)';

function matchesMobileViewport(): boolean {
  return globalThis.matchMedia?.(MOBILE_VIEWPORT_QUERY).matches ?? false;
}

function subscribeMobileViewport(update: () => void): () => void {
  const media = globalThis.matchMedia?.(MOBILE_VIEWPORT_QUERY);
  media?.addEventListener('change', update);
  return () => media?.removeEventListener('change', update);
}

export function useIsMobileViewport(): boolean {
  return useSyncExternalStore(
    subscribeMobileViewport,
    matchesMobileViewport,
    () => false
  );
}

/**
 * Condense desktop quick-input placeholders (leading `+` and `，回车保存…` hints)
 * so narrow mobile cards stay airy without awkward mid-word truncation.
 */
export function toMobileQuickPlaceholder(raw: string): string {
  const shortened = raw
    .trim()
    .replace(/^[+＋]\s*/, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[，,]\s*回车保存[….]*$/, '')
    .replace(/[….\s]+$/, '')
    .trim();
  return shortened ? `${shortened}…` : raw;
}
