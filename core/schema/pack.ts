import { z } from 'zod';
import {
  ACCENT_TOKENS,
  type AccentToken,
  AccentTokenSchema,
  safeFileNameSchema,
  safeIdSchema,
  safePackIconAssetSchema
} from './ids.js';
import { type CardSize, CardSizeSchema } from './layout.js';
import { type MoldId, MoldIdSchema } from './molds.js';
import { resolvePackIconId } from './pack-icons.js';
import { SUPPORTED_MOLD_SCHEMA } from './version.js';

export const PACK_AESTHETIC_STYLES = [
  'editorial',
  'atelier',
  'minimal',
  'ledger',
  'studio'
] as const;

export const PackAestheticStyleSchema = z.enum(PACK_AESTHETIC_STYLES);
export type PackAestheticStyle = z.infer<typeof PackAestheticStyleSchema>;

export const PACK_LAYOUT_PRESETS = [
  'balanced',
  'hero-first',
  'compact-grid'
] as const;

export const PackLayoutPresetSchema = z.enum(PACK_LAYOUT_PRESETS);
export type PackLayoutPreset = z.infer<typeof PackLayoutPresetSchema>;

export const PackAestheticSchema = z.object({
  style: PackAestheticStyleSchema.optional(),
  headerSubtitle: z.string().max(120).optional(),
  badgeLabel: z.string().max(24).optional(),
  layoutPreset: PackLayoutPresetSchema.optional()
});
export type PackAesthetic = z.infer<typeof PackAestheticSchema>;

export const CARD_TONES = ['subtle', 'accent', 'elevated'] as const;
export const CardToneSchema = z.enum(CARD_TONES);
export type CardTone = z.infer<typeof CardToneSchema>;

export interface MoldAestheticDefault {
  eyebrow: string;
  roleLabel: string;
  preferredHeroSize: CardSize;
  preferredCompanionSize: CardSize;
  wideFriendly: boolean;
}

export const MOLD_AESTHETIC_DEFAULTS: Readonly<Record<MoldId, MoldAestheticDefault>> = {
  'checklist-card': {
    eyebrow: '行动清单',
    roleLabel: '清单',
    preferredHeroSize: '2x1',
    preferredCompanionSize: '1x1',
    wideFriendly: true
  },
  'heatmap-streak': {
    eyebrow: '打卡节律',
    roleLabel: '打卡',
    preferredHeroSize: '2x1',
    preferredCompanionSize: '1x1',
    wideFriendly: true
  },
  'progress-ring': {
    eyebrow: '进度刻度',
    roleLabel: '进度',
    preferredHeroSize: '1x1',
    preferredCompanionSize: '1x1',
    wideFriendly: false
  },
  'recipe-steps': {
    eyebrow: '步骤指南',
    roleLabel: '流程',
    preferredHeroSize: '2x1',
    preferredCompanionSize: '1x1',
    wideFriendly: true
  },
  'metric-trend': {
    eyebrow: '趋势曲线',
    roleLabel: '指标',
    preferredHeroSize: '2x1',
    preferredCompanionSize: '1x1',
    wideFriendly: true
  },
  'gallery-shelf': {
    eyebrow: '精选陈列',
    roleLabel: '橱窗',
    preferredHeroSize: '2x1',
    preferredCompanionSize: '1x1',
    wideFriendly: true
  },
  'countdown-alert': {
    eyebrow: '周期节点',
    roleLabel: '倒计时',
    preferredHeroSize: '1x1',
    preferredCompanionSize: '1x1',
    wideFriendly: false
  },
  'markdown-note': {
    eyebrow: '灵感手札',
    roleLabel: '笔记',
    preferredHeroSize: '2x1',
    preferredCompanionSize: '1x1',
    wideFriendly: false
  }
} as const;

export const PackCardDefSchema = z
  .object({
    id: safeIdSchema,
    title: z.string().min(1).max(60),
    subtitle: z.string().max(120).optional(),
    eyebrow: z.string().max(32).optional(),
    tone: CardToneSchema.optional(),
    mold: MoldIdSchema,
    dataFile: safeFileNameSchema,
    defaultSize: CardSizeSchema.default('1x1'),
    homeFeatured: z.boolean().default(false),
    description: z.string().max(200).optional()
  })
  .passthrough()
  .superRefine((card, ctx) => {
    if (card.dataFile.endsWith('.md') && card.mold !== 'markdown-note') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dataFile'],
        message: `Markdown dataFile "${card.dataFile}" is only allowed when mold is "markdown-note" (got "${card.mold}"). Use a .json file instead.`
      });
    }
  });

export const CardDefinitionSchema = PackCardDefSchema;

export const CrossPackLinkSchema = z.object({
  targetPackId: safeIdSchema,
  relation: z.string().min(1).max(140)
});

export const PackQuickPromptSchema = z.object({
  id: safeIdSchema,
  label: z.string().trim().min(1).max(32),
  description: z.string().trim().max(120).optional(),
  prompt: z.string().trim().min(1).max(1200)
});

export const PackAiWritePromptSchema = z
  .object({
    id: safeIdSchema,
    label: z.string().trim().min(1).max(40),
    description: z.string().trim().max(160).optional(),
    badge: z.string().trim().max(16).optional(),
    prompt: z.string().trim().min(1).max(4000)
  })
  .passthrough();

export const PackManifestSchema = z.object({
  schemaVersion: z.string().default(SUPPORTED_MOLD_SCHEMA),
  id: safeIdSchema,
  name: z.string().min(1).max(50),
  category: z.enum(['core', 'official', 'member', 'custom', 'plugin']),
  icon: z.string().min(1).max(32),
  iconAsset: safePackIconAssetSchema.optional(),
  accentToken: AccentTokenSchema.default('coral'),
  description: z.string().min(1).max(240),
  aesthetic: PackAestheticSchema.optional(),
  crossPackLinks: z.array(CrossPackLinkSchema).default([]),
  connectorRefs: z.array(safeIdSchema).max(16).optional(),
  quickPrompts: z.array(PackQuickPromptSchema).max(6).optional(),
  aiWritePrompts: z.array(PackAiWritePromptSchema).max(6).optional(),
  cards: z.array(PackCardDefSchema).min(1).max(12)
});

export type PackCardDef = z.infer<typeof PackCardDefSchema>;
export type CardDefinition = PackCardDef;
export type CrossPackLink = z.infer<typeof CrossPackLinkSchema>;
export type PackQuickPrompt = z.infer<typeof PackQuickPromptSchema>;
export type PackAiWritePrompt = z.infer<typeof PackAiWritePromptSchema>;
export type PackManifest = z.infer<typeof PackManifestSchema>;

export interface ResolvedPackAesthetic {
  style: PackAestheticStyle;
  badgeLabel: string;
  layoutPreset: PackLayoutPreset;
  headerSubtitle: string;
}

export interface ResolvedCardAesthetic {
  eyebrow: string;
  roleLabel: string;
  tone: CardTone;
}

const ACCENT_KEYWORD_RULES: ReadonlyArray<{ pattern: RegExp; accent: AccentToken }> = [
  { pattern: /咖啡|手冲|浓缩|萃取|磨豆|烘|茶|酒|甜品|美食|料理|厨|食|coffee|espresso|latte|brew|tea|bake|cook|chef|wine/i, accent: 'amber' },
  { pattern: /绿植|植物|园艺|花|徒步|露营|户外|自然|瑜伽|植|plant|garden|hike|camp|outdoor|yoga/i, accent: 'sage' },
  { pattern: /摄影|胶片|相机|暗房|建筑|极简|效率|代码|工程|photo|film|camera|code|dev|minimal/i, accent: 'slate' },
  { pattern: /吉他|音乐|钢琴|乐器|播客|艺术|绘画|水彩|素描|手账|电影|戏剧|guitar|music|piano|podcast|art|watercolor|cinema/i, accent: 'plum' },
  { pattern: /骑行|钓鱼|游泳|潜水|冲浪|旅行|写作|专栏|帆船|cycle|bike|swim|fish|travel|write/i, accent: 'teal' },
  { pattern: /阅读|学习|语言|英语|日语|游戏|棋|冥想|研究|书|read|study|lang|game|chess|meditat/i, accent: 'indigo' },
  { pattern: /跑步|健身|马拉松|拳击|攀岩|训练|运动|篮球|网球|run|fit|gym|climb|sport|tennis/i, accent: 'coral' }
];

export function inferCustomPackAccent(
  packId: string,
  name: string,
  description = ''
): AccentToken {
  const haystack = `${packId} ${name} ${description}`;
  for (const rule of ACCENT_KEYWORD_RULES) {
    if (rule.pattern.test(haystack)) {
      return rule.accent;
    }
  }
  let hash = 0;
  for (let i = 0; i < packId.length; i += 1) {
    hash = (hash * 31 + packId.charCodeAt(i)) >>> 0;
  }
  return ACCENT_TOKENS[hash % ACCENT_TOKENS.length] ?? 'coral';
}

export function inferPackAestheticStyle(
  cards: ReadonlyArray<{ mold: MoldId }>
): PackAestheticStyle {
  if (cards.length === 0) return 'studio';
  const molds = cards.map((c) => c.mold);
  const ledgerMolds = molds.filter(
    (m) => m === 'metric-trend' || m === 'progress-ring' || m === 'countdown-alert'
  ).length;
  if (ledgerMolds >= Math.ceil(molds.length / 2) && (molds[0] === 'metric-trend' || molds[0] === 'progress-ring')) {
    return 'ledger';
  }
  if (molds.includes('recipe-steps') || molds.includes('gallery-shelf')) {
    return 'atelier';
  }
  if (molds.includes('markdown-note') && molds.length <= 2) {
    return 'editorial';
  }
  return 'studio';
}

export function resolvePackAesthetic(
  manifest: Pick<PackManifest, 'id' | 'name' | 'category' | 'description' | 'aesthetic' | 'cards'>
): ResolvedPackAesthetic {
  const style: PackAestheticStyle =
    manifest.aesthetic?.style ??
    (manifest.category === 'custom' ? inferPackAestheticStyle(manifest.cards) : 'editorial');
  const defaultBadge =
    manifest.category === 'custom'
      ? '定制模块'
      : manifest.category === 'member'
        ? '会员插件'
        : manifest.category === 'plugin'
          ? '外置插件'
          : manifest.category === 'core'
            ? '核心舱'
            : '生活模块';
  return {
    style,
    badgeLabel: manifest.aesthetic?.badgeLabel?.trim() || defaultBadge,
    layoutPreset: manifest.aesthetic?.layoutPreset ?? 'balanced',
    headerSubtitle: manifest.aesthetic?.headerSubtitle?.trim() || manifest.description
  };
}

export function resolveCardAesthetic(
  card: Pick<PackCardDef, 'id' | 'title' | 'mold'> & {
    eyebrow?: string;
    tone?: CardTone;
    subtitle?: string;
  },
  options?: {
    index?: number;
    packCategory?: PackManifest['category'];
    packAestheticStyle?: PackAestheticStyle;
  }
): ResolvedCardAesthetic {
  const defaults = MOLD_AESTHETIC_DEFAULTS[card.mold];
  const isPrimary = (options?.index ?? 0) === 0;
  const fallbackTone: CardTone =
    options?.packCategory === 'custom' && isPrimary
      ? options?.packAestheticStyle === 'minimal'
        ? 'subtle'
        : 'accent'
      : 'subtle';
  return {
    eyebrow: card.eyebrow?.trim() || defaults.eyebrow,
    roleLabel: defaults.roleLabel,
    tone: card.tone ?? fallbackTone
  };
}

export interface NormalizeCustomPackOptions {
  explicitSizes?: ReadonlySet<string>;
  explicitHomeFeatured?: ReadonlyMap<string, boolean>;
  explicitAccent?: boolean;
  autoPlaceOnBento?: boolean;
}

export function normalizeCustomPackManifest(
  manifest: PackManifest,
  options?: NormalizeCustomPackOptions
): PackManifest {
  const autoPlace = options?.autoPlaceOnBento !== false;
  const layoutPreset: PackLayoutPreset = manifest.aesthetic?.layoutPreset ?? 'balanced';
  const style: PackAestheticStyle =
    manifest.aesthetic?.style ?? inferPackAestheticStyle(manifest.cards);
  const badgeLabel = manifest.aesthetic?.badgeLabel?.trim() || '定制模块';
  const headerSubtitle = manifest.aesthetic?.headerSubtitle?.trim();

  const accentToken: AccentToken = options?.explicitAccent
    ? manifest.accentToken
    : manifest.accentToken || inferCustomPackAccent(manifest.id, manifest.name, manifest.description);

  // Determine homeFeatured flags cleanly
  const explicitFeaturedMap = options?.explicitHomeFeatured;
  const hasAnyExplicitTrue = manifest.cards.some((c) =>
    explicitFeaturedMap ? explicitFeaturedMap.get(c.id) === true : c.homeFeatured === true
  );
  const allExplicitlyFalse = explicitFeaturedMap
    ? manifest.cards.every((c) => explicitFeaturedMap.get(c.id) === false)
    : false;

  const featuredFlags = manifest.cards.map((card, idx) => {
    if (hasAnyExplicitTrue) {
      return explicitFeaturedMap ? explicitFeaturedMap.get(card.id) === true : card.homeFeatured;
    }
    if (allExplicitlyFalse || !autoPlace) {
      return false;
    }
    const maxAutoFeatured = layoutPreset === 'compact-grid' ? 3 : 2;
    return idx < maxAutoFeatured;
  });

  const featuredIndices = featuredFlags
    .map((flag, idx) => (flag ? idx : -1))
    .filter((idx) => idx >= 0);
  const featuredCount = featuredIndices.length;
  const primaryHeroIdx = featuredIndices[0] ?? 0;

  const normalizedCards: PackCardDef[] = manifest.cards.map((card, idx) => {
    const isFeatured = featuredFlags[idx];
    const hasExplicitSize = options?.explicitSizes?.has(card.id) ?? false;

    let size: CardSize = card.defaultSize;
    if (!hasExplicitSize) {
      if (!isFeatured) {
        size = '1x1';
      } else {
        const featuredPos = featuredIndices.indexOf(idx);
        if (layoutPreset === 'compact-grid') {
          size = '1x1';
        } else if (layoutPreset === 'hero-first') {
          size = featuredPos === 0 ? '2x1' : '1x1';
        } else {
          // balanced 3-column Bento rhythm (zero orphans!)
          if (featuredCount === 1) {
            size =
              manifest.cards.length >= 2
                ? '2x1'
                : MOLD_AESTHETIC_DEFAULTS[card.mold].preferredHeroSize;
          } else if (featuredCount === 2) {
            size = featuredPos === 0 ? '2x1' : '1x1';
          } else if (featuredCount === 3) {
            size = '1x1';
          } else if (featuredCount === 4) {
            size = featuredPos % 2 === 0 ? '2x1' : '1x1';
          } else {
            size = featuredPos === 0 ? '2x1' : '1x1';
          }
        }
      }
    }

    const defaults = MOLD_AESTHETIC_DEFAULTS[card.mold];
    const eyebrow = card.eyebrow?.trim() || defaults.eyebrow;
    const tone: CardTone =
      card.tone ?? (idx === primaryHeroIdx ? (style === 'minimal' ? 'subtle' : 'accent') : 'subtle');

    return {
      ...card,
      eyebrow,
      tone,
      defaultSize: size,
      homeFeatured: isFeatured
    };
  });

  const normalizedAesthetic: PackAesthetic = {
    style,
    badgeLabel,
    layoutPreset,
    ...(headerSubtitle ? { headerSubtitle } : {})
  };

  const normalizedIcon = resolvePackIconId({
    icon: manifest.icon,
    packId: manifest.id,
    name: manifest.name,
    description: manifest.description
  });

  return PackManifestSchema.parse({
    ...manifest,
    category: 'custom',
    icon: normalizedIcon,
    accentToken,
    aesthetic: normalizedAesthetic,
    cards: normalizedCards
  });
}
