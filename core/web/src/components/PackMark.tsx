import React, { useEffect, useState } from 'react';
import {
  Bike,
  Bookmark,
  BookMarked,
  BookOpen,
  BookUser,
  Bot,
  Brain,
  CalendarDays,
  Camera,
  ChartLine,
  ChefHat,
  Clapperboard,
  Code2,
  Coffee,
  Compass,
  Cpu,
  CreditCard,
  Dumbbell,
  Feather,
  FolderKanban,
  Gamepad2,
  GraduationCap,
  Handshake,
  HeartPulse,
  Inbox,
  KeyRound,
  Mic,
  Music,
  Palette,
  Palmtree,
  PawPrint,
  Scale,
  Shapes,
  Sprout,
  Target,
  Wallet,
  Wrench,
  type LucideIcon
} from 'lucide-react';
import type { PackManifest } from '../../../schema/pack.js';
import {
  FALLBACK_PACK_ICON_ID,
  type PackIconId,
  buildPackIconAssetUrl,
  resolvePackIconId,
  safePackIconAssetSchema
} from '../../../schema/pack-icons.js';

export const CURATED_GLYPH_MAP: Readonly<Record<PackIconId, LucideIcon>> = {
  photography: Camera,
  coffee: Coffee,
  music: Music,
  reading: BookOpen,
  coding: Code2,
  design: Palette,
  gaming: Gamepad2,
  cycling: Bike,
  fitness: Dumbbell,
  gardening: Sprout,
  cooking: ChefHat,
  travel: Compass,
  finance: Wallet,
  pets: PawPrint,
  writing: Feather,
  cinema: Clapperboard,
  study: GraduationCap,
  wellness: HeartPulse,
  craft: Wrench,
  analytics: ChartLine,
  calendar: CalendarDays,
  collection: Bookmark,
  vault: KeyRound,
  podcast: Mic,
  module: Shapes
};

export const packIcons: Readonly<Record<string, LucideIcon>> = {
  'core-focus': Target,
  'core-inbox': Inbox,
  'core-review': ChartLine,
  'core-jarvis': Bot,
  'core-context-vault': Brain,
  'core-commitments': Handshake,
  'core-subscriptions': CreditCard,
  'core-people-crm': BookUser,
  'core-reading-digest': BookMarked,
  'core-ai-ops': Cpu,
  'core-decision-lab': Scale,
  'core-energy-lab': HeartPulse,
  'core-projects': FolderKanban,
  'pack-chef': ChefHat,
  'pack-fitness': Dumbbell,
  'pack-learning': BookOpen,
  'pack-travel': Palmtree,
  'pack-pet': PawPrint,
  'pack-finance': Wallet
};

export const BUDDY_PACK_IDS: ReadonlySet<string> = new Set([
  'core-focus',
  'core-review',
  'core-inbox',
  'core-context-vault',
  'core-commitments',
  'core-subscriptions',
  'core-people-crm',
  'core-reading-digest',
  'core-ai-ops',
  'core-decision-lab',
  'core-energy-lab',
  'core-projects'
]);

const OFFICIAL_CANONICAL_ICON_ID: Readonly<Record<string, PackIconId>> = {
  'core-focus': 'calendar',
  'core-inbox': 'collection',
  'core-review': 'analytics',
  'core-jarvis': 'coding',
  'core-context-vault': 'vault',
  'core-commitments': 'calendar',
  'core-subscriptions': 'finance',
  'core-people-crm': 'writing',
  'core-reading-digest': 'reading',
  'core-ai-ops': 'coding',
  'core-decision-lab': 'analytics',
  'core-energy-lab': 'wellness',
  'core-projects': 'craft',
  'pack-chef': 'cooking',
  'pack-fitness': 'fitness',
  'pack-learning': 'reading',
  'pack-travel': 'travel',
  'pack-pet': 'pets',
  'pack-finance': 'finance'
};

export type PackIconLookupInput =
  | string
  | {
      id: string;
      icon?: string | null;
      name?: string | null;
      description?: string | null;
    };

/**
 * Resolves the canonical Lucide glyph component for any official or custom pack
 * (used by compact vector slots such as WorkbenchSidebar CompletionRing).
 */
export function resolvePackIconComponent(input: PackIconLookupInput): LucideIcon {
  if (typeof input === 'string') {
    const official = packIcons[input];
    if (official) return official;
    return CURATED_GLYPH_MAP[resolvePackIconId({ packId: input })];
  }
  const official = packIcons[input.id];
  if (official) return official;
  const resolvedId = resolvePackIconId({
    icon: input.icon,
    packId: input.id,
    name: input.name,
    description: input.description
  });
  return CURATED_GLYPH_MAP[resolvedId];
}

export interface PackMarkProps {
  id: string;
  icon?: string | null;
  iconAsset?: string | null;
  name?: string | null;
  description?: string | null;
  category?: PackManifest['category'];
  size?: 'sm' | 'md' | 'hero';
  className?: string;
  cacheBuster?: string | number;
}

export function PackMark({
  id,
  icon,
  iconAsset,
  name,
  description,
  category,
  size = 'md',
  className,
  cacheBuster
}: PackMarkProps) {
  const [assetFailed, setAssetFailed] = useState(false);

  useEffect(() => {
    setAssetFailed(false);
  }, [iconAsset, cacheBuster]);

  const parsedAsset = iconAsset ? safePackIconAssetSchema.safeParse(iconAsset) : null;
  const validAsset = parsedAsset?.success ? parsedAsset.data : null;

  const sizeClass = size === 'hero' ? ' is-hero' : size === 'sm' ? ' is-sm' : '';
  const customClass = category === 'custom' ? ' is-custom-emblem' : '';
  const extraClass = className ? ` ${className}` : '';

  const resolvedIconId: PackIconId =
    OFFICIAL_CANONICAL_ICON_ID[id] ??
    resolvePackIconId({ icon, packId: id, name, description });

  // Tier 1: AI-generated / custom studio raster icon stored in my-space/assets/pack-icons/
  if (validAsset && !assetFailed) {
    const baseUrl = buildPackIconAssetUrl(validAsset);
    const src =
      cacheBuster !== undefined && cacheBuster !== ''
        ? `${baseUrl}?v=${encodeURIComponent(String(cacheBuster))}`
        : baseUrl;
    return (
      <span
        className={`pack-icon has-asset${customClass}${sizeClass}${extraClass}`}
        data-icon-id={resolvedIconId}
        data-icon-tier="asset"
        data-icon-asset={validAsset}
        aria-hidden="true"
      >
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setAssetFailed(true)}
        />
      </span>
    );
  }

  // Signature 3D CSS mini-buddies for core plugins (unless explicitly using a custom asset)
  if (BUDDY_PACK_IDS.has(id)) {
    return (
      <span
        className={`buddy ${id}${sizeClass}${extraClass}`}
        data-icon-id={resolvedIconId}
        data-icon-tier="buddy"
        aria-hidden="true"
      >
        <i />
        <b />
      </span>
    );
  }

  const iconPixelSize = size === 'sm' ? 15 : size === 'hero' ? 38 : 19;
  const iconStrokeWidth = size === 'hero' ? 1.75 : 1.85;

  // Official pack icons (preserve exact studio glyphs for official packs)
  const OfficialIcon = packIcons[id];
  if (OfficialIcon) {
    return (
      <span
        className={`pack-icon${sizeClass}${extraClass}`}
        data-icon-id={resolvedIconId}
        data-icon-tier="official"
        aria-hidden="true"
      >
        <OfficialIcon size={iconPixelSize} strokeWidth={iconStrokeWidth} />
      </span>
    );
  }

  // Tier 2 (24 curated studio vectors) -> Tier 3 (universal 'module' Shapes fallback)
  const CuratedIcon = CURATED_GLYPH_MAP[resolvedIconId];
  const tier = resolvedIconId === FALLBACK_PACK_ICON_ID ? 'fallback' : 'curated';

  return (
    <span
      className={`pack-icon${customClass}${sizeClass}${extraClass}`}
      data-icon-id={resolvedIconId}
      data-icon-tier={tier}
      aria-hidden="true"
    >
      <CuratedIcon size={iconPixelSize} strokeWidth={iconStrokeWidth} />
    </span>
  );
}
