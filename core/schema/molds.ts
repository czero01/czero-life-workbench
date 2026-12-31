import { z } from 'zod';
import { safeIdSchema } from './ids.js';

export const MOLD_IDS = [
  'checklist-card',
  'heatmap-streak',
  'progress-ring',
  'recipe-steps',
  'metric-trend',
  'gallery-shelf',
  'countdown-alert',
  'markdown-note'
] as const;

export const MoldIdSchema = z.enum(MOLD_IDS);
export type MoldId = z.infer<typeof MoldIdSchema>;

export const ChecklistItemSchema = z.object({
  id: safeIdSchema,
  text: z.string().min(1).max(200),
  checked: z.boolean(),
  meta: z.string().max(60).optional(),
  priority: z.enum(['low', 'normal', 'high']).default('normal'),
  due: z.string().max(40).optional()
});

export const ChecklistGroupSchema = z.object({
  id: safeIdSchema,
  label: z.string().min(1).max(60),
  items: z.array(ChecklistItemSchema)
});

export const ChecklistPayloadSchema = z.object({
  title: z.string().max(80).optional(),
  subtitle: z.string().max(140).optional(),
  showProgress: z.boolean().default(true),
  groups: z.array(ChecklistGroupSchema).min(1)
});

export const HeatmapEntrySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must use YYYY-MM-DD format'),
  count: z.number().min(0),
  level: z.union([
    z.literal(0),
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4)
  ]),
  note: z.string().max(160).optional()
});

export const HeatmapStreakPayloadSchema = z.object({
  title: z.string().max(80).optional(),
  unitLabel: z.string().min(1).max(30),
  currentStreak: z.number().int().min(0).default(0),
  bestStreak: z.number().int().min(0).optional(),
  targetPerDay: z.number().positive().default(1),
  entries: z.array(HeatmapEntrySchema).default([])
});

export const ProgressMilestoneSchema = z.object({
  label: z.string().min(1).max(60),
  value: z.number().min(0),
  reached: z.boolean().optional()
});

export const ProgressRingPayloadSchema = z.object({
  title: z.string().max(80).optional(),
  label: z.string().min(1).max(80),
  current: z.number().min(0),
  target: z.number().positive(),
  unit: z.string().min(1).max(20),
  variant: z.enum(['ring', 'bar']).default('ring'),
  milestones: z.array(ProgressMilestoneSchema).default([]),
  caption: z.string().max(160).optional()
});

export const RecipeIngredientSchema = z.object({
  name: z.string().min(1).max(60),
  amount: z.string().min(1).max(40),
  inStock: z.boolean().optional()
});

export const RecipeStepSchema = z.object({
  stepNumber: z.number().int().min(1),
  title: z.string().max(60).optional(),
  instruction: z.string().min(1).max(400),
  durationMinutes: z.number().min(0).optional()
});

export const RecipeStepsPayloadSchema = z.object({
  title: z.string().max(80).optional(),
  prepTimeMinutes: z.number().int().min(0).default(0),
  calories: z.number().min(0).optional(),
  servings: z.number().positive().optional(),
  tags: z.array(z.string().min(1).max(30)).default([]),
  ingredients: z.array(RecipeIngredientSchema).default([]),
  steps: z.array(RecipeStepSchema).default([]),
  tips: z.string().max(300).optional()
});

export const MetricPointSchema = z.object({
  date: z.string().min(1).max(20),
  value: z.number(),
  note: z.string().max(120).optional()
});

export const MetricTrendPayloadSchema = z.object({
  title: z.string().max(80).optional(),
  metricName: z.string().min(1).max(60),
  unit: z.string().min(1).max(20),
  chartType: z.enum(['line', 'bar']).default('line'),
  targetValue: z.number().optional(),
  points: z.array(MetricPointSchema).default([])
});

const SAFE_CARD_ASSET_PATH_REGEX =
  /^\/api\/card-assets\/[a-z0-9](?:[a-z0-9._-]{0,126}[a-z0-9])?\.(?:png|jpe?g|webp|gif)$/i;

export function isSafeExternalLinkUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafeGalleryImageRef(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (SAFE_CARD_ASSET_PATH_REGEX.test(trimmed)) return true;
  return isSafeExternalLinkUrl(trimmed);
}

export const GalleryImageRefSchema = z
  .string()
  .trim()
  .refine(
    (v) => isSafeGalleryImageRef(v),
    'Image URL must be an http(s):// URL or local /api/card-assets/<file> path'
  );

export const GalleryItemKindSchema = z.enum(['link', 'image', 'note']);
export type GalleryItemKind = z.infer<typeof GalleryItemKindSchema>;

export const GalleryItemSchema = z.object({
  id: safeIdSchema,
  kind: GalleryItemKindSchema.optional(),
  title: z.string().min(1).max(160),
  subtitle: z.string().max(160).optional(),
  url: z
    .string()
    .trim()
    .max(2048)
    .refine((v) => isSafeExternalLinkUrl(v), 'url must be an http:// or https:// URL')
    .optional(),
  status: z.string().min(1).max(24),
  rating: z.number().min(0).max(5).optional(),
  accentColor: z.string().max(32).optional(),
  coverEmoji: z.string().max(16).optional(),
  coverUrl: GalleryImageRefSchema.optional(),
  images: z.array(GalleryImageRefSchema).max(9).optional(),
  comment: z.string().max(8000).optional(),
  tags: z.array(z.string().max(24)).default([]),
  savedAt: z.string().max(40).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  source: z.string().max(40).optional(),
  remindAt: z
    .string()
    .trim()
    .max(40)
    .refine(
      (v) => !v || Number.isFinite(Date.parse(v)),
      'remindAt must be a valid ISO datetime string'
    )
    .optional(),
  createdAt: z.string().max(40).optional(),
  updatedAt: z.string().max(40).optional()
});

const RawGalleryShelfPayloadSchema = z.object({
  title: z.string().max(80).optional(),
  columns: z.union([z.literal(2), z.literal(3)]).default(2),
  items: z.array(GalleryItemSchema).default([])
});

/**
 * Lossless forward/backward parser for `gallery-shelf`.
 * Also upgrades legacy checklist-format `daily-picks.json` files (`{ groups: [...] }`)
 * into bookmark/note items so existing user spaces open cleanly with zero data loss.
 */
export const GalleryShelfPayloadSchema = z.preprocess((raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return raw;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.items === undefined && Array.isArray(obj.groups)) {
    const migrated: Array<Record<string, unknown>> = [];
    const usedIds = new Set<string>();
    for (const group of obj.groups) {
      if (!group || typeof group !== 'object') continue;
      const g = group as Record<string, unknown>;
      const groupItems = Array.isArray(g.items) ? g.items : [];
      for (const rawItem of groupItems) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const it = rawItem as Record<string, unknown>;
        const text = typeof it.text === 'string' ? it.text.trim() : '';
        if (!text) continue;
        const urlMatch = text.match(/https?:\/\/[^\s)）>》]+/i);
        const rawUrl = urlMatch?.[0];
        const safeUrl = rawUrl && isSafeExternalLinkUrl(rawUrl) ? rawUrl : undefined;
        const cleanedTitle =
          rawUrl && safeUrl
            ? text.replace(rawUrl, '').trim() || safeUrl
            : text;
        let itemId =
          typeof it.id === 'string' && safeIdSchema.safeParse(it.id).success
            ? it.id
            : `clip-${migrated.length + 1}`;
        while (usedIds.has(itemId)) {
          itemId = `${itemId.slice(0, 56)}-${migrated.length + 1}`;
        }
        usedIds.add(itemId);
        migrated.push({
          id: itemId,
          kind: safeUrl ? 'link' : 'note',
          title: cleanedTitle.slice(0, 160),
          ...(typeof it.meta === 'string' && it.meta.trim()
            ? { subtitle: it.meta.trim().slice(0, 160) }
            : {}),
          ...(safeUrl ? { url: safeUrl } : {}),
          status: it.checked === true ? '已归档' : '常用',
          tags: []
        });
      }
    }
    const rawTitle = typeof obj.title === 'string' ? obj.title.trim() : '';
    const nextTitle =
      rawTitle && rawTitle !== '今日精选 3 条' && rawTitle !== '收藏与精读'
        ? rawTitle.slice(0, 80)
        : '收藏夹';
    return {
      title: nextTitle,
      columns: 2,
      items: migrated
    };
  }
  return raw;
}, RawGalleryShelfPayloadSchema);

export const CountdownEventSchema = z.object({
  id: safeIdSchema,
  label: z.string().min(1).max(80),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'targetDate must use YYYY-MM-DD format'),
  cycleDays: z.number().int().positive().optional(),
  severity: z.enum(['info', 'warning', 'urgent']).default('info'),
  category: z.string().max(30).optional(),
  note: z.string().max(160).optional(),
  remainingLabel: z.string().max(60).optional()
});

export const CountdownAlertPayloadSchema = z.object({
  title: z.string().max(80).optional(),
  events: z.array(CountdownEventSchema).default([])
});

export const MarkdownNotePayloadSchema = z.object({
  title: z.string().max(80).optional(),
  content: z.string().max(16000).default(''),
  tags: z.array(z.string().max(30)).default([]),
  mood: z.string().max(40).optional(),
  pinnedQuote: z.string().max(240).optional(),
  updatedAt: z.string().optional()
});

export type ChecklistItem = z.infer<typeof ChecklistItemSchema>;
export type ChecklistGroup = z.infer<typeof ChecklistGroupSchema>;
export type ChecklistPayload = z.infer<typeof ChecklistPayloadSchema>;
export type HeatmapStreakPayload = z.infer<typeof HeatmapStreakPayloadSchema>;
export type ProgressRingPayload = z.infer<typeof ProgressRingPayloadSchema>;
export type RecipeStepsPayload = z.infer<typeof RecipeStepsPayloadSchema>;
export type MetricTrendPayload = z.infer<typeof MetricTrendPayloadSchema>;
export type GalleryShelfPayload = z.infer<typeof GalleryShelfPayloadSchema>;
export type CountdownAlertPayload = z.infer<typeof CountdownAlertPayloadSchema>;
export type MarkdownNotePayload = z.infer<typeof MarkdownNotePayloadSchema>;

export function isDoneKanbanGroup(group: { id: string; label: string }): boolean {
  return group.id === 'done' || group.label.trim() === '已完成';
}

export function isDoingKanbanGroup(group: { id: string; label: string }): boolean {
  return group.id === 'doing' || group.label.trim() === '进行中';
}

export function hasKanbanStatusColumns(
  groups: ReadonlyArray<{ id: string; label: string }>
): boolean {
  return (
    groups.length >= 2 &&
    groups.some(isDoneKanbanGroup) &&
    groups.some((g) => !isDoneKanbanGroup(g))
  );
}

export function applyKanbanStatusToggle(
  groups: readonly ChecklistGroup[],
  itemId: string,
  explicitChecked?: boolean
): { found: boolean; checked: boolean; groups: ChecklistGroup[] } {
  let srcGroupIdx = -1;
  let targetItem: ChecklistItem | undefined;

  for (let gi = 0; gi < groups.length; gi += 1) {
    const found = groups[gi].items.find((it) => it.id === itemId);
    if (found) {
      srcGroupIdx = gi;
      targetItem = found;
      break;
    }
  }

  if (srcGroupIdx === -1 || !targetItem) {
    return {
      found: false,
      checked: false,
      groups: groups.map((g) => ({ ...g, items: [...g.items] }))
    };
  }

  const nextChecked =
    explicitChecked !== undefined ? explicitChecked : !targetItem.checked;
  const updatedItem: ChecklistItem = {
    ...targetItem,
    checked: nextChecked
  };

  if (hasKanbanStatusColumns(groups)) {
    const doneIdx = groups.findIndex(isDoneKanbanGroup);
    const preferredTodoIdx = groups.findIndex(
      (g) => g.id === 'todo' || g.label.trim() === '待处理'
    );
    const activeFallbackIdx =
      preferredTodoIdx >= 0
        ? preferredTodoIdx
        : groups.findIndex((g) => !isDoneKanbanGroup(g));

    if (nextChecked && doneIdx >= 0 && srcGroupIdx !== doneIdx) {
      const nextGroups = groups.map((g, idx) => {
        if (idx === srcGroupIdx) {
          return { ...g, items: g.items.filter((it) => it.id !== itemId) };
        }
        if (idx === doneIdx) {
          return { ...g, items: [...g.items, updatedItem] };
        }
        return { ...g, items: [...g.items] };
      });
      return { found: true, checked: nextChecked, groups: nextGroups };
    }

    if (!nextChecked && srcGroupIdx === doneIdx && activeFallbackIdx >= 0) {
      const nextGroups = groups.map((g, idx) => {
        if (idx === srcGroupIdx) {
          return { ...g, items: g.items.filter((it) => it.id !== itemId) };
        }
        if (idx === activeFallbackIdx) {
          return { ...g, items: [...g.items, updatedItem] };
        }
        return { ...g, items: [...g.items] };
      });
      return { found: true, checked: nextChecked, groups: nextGroups };
    }
  }

  const nextGroups = groups.map((g, idx) =>
    idx === srcGroupIdx
      ? {
          ...g,
          items: g.items.map((it) => (it.id === itemId ? updatedItem : it))
        }
      : { ...g, items: [...g.items] }
  );
  return { found: true, checked: nextChecked, groups: nextGroups };
}

export type MoldPayloadMap = {
  'checklist-card': ChecklistPayload;
  'heatmap-streak': HeatmapStreakPayload;
  'progress-ring': ProgressRingPayload;
  'recipe-steps': RecipeStepsPayload;
  'metric-trend': MetricTrendPayload;
  'gallery-shelf': GalleryShelfPayload;
  'countdown-alert': CountdownAlertPayload;
  'markdown-note': MarkdownNotePayload;
};

export type AnyMoldPayload = MoldPayloadMap[MoldId];

export const MOLD_PAYLOAD_SCHEMAS = {
  'checklist-card': ChecklistPayloadSchema,
  'heatmap-streak': HeatmapStreakPayloadSchema,
  'progress-ring': ProgressRingPayloadSchema,
  'recipe-steps': RecipeStepsPayloadSchema,
  'metric-trend': MetricTrendPayloadSchema,
  'gallery-shelf': GalleryShelfPayloadSchema,
  'countdown-alert': CountdownAlertPayloadSchema,
  'markdown-note': MarkdownNotePayloadSchema
} as const satisfies { [K in MoldId]: z.ZodType<MoldPayloadMap[K], z.ZodTypeDef, unknown> };

export type ValidateMoldPayloadResult<M extends MoldId> =
  | { success: true; data: MoldPayloadMap[M] }
  | { success: false; error: z.ZodError };

export function validateMoldPayload<M extends MoldId>(
  moldId: M,
  rawPayload: unknown
): ValidateMoldPayloadResult<M>;
export function validateMoldPayload(
  moldId: string,
  rawPayload: unknown
): { success: true; data: AnyMoldPayload } | { success: false; error: z.ZodError };
export function validateMoldPayload(
  moldId: string,
  rawPayload: unknown
): { success: true; data: AnyMoldPayload } | { success: false; error: z.ZodError } {
  const moldCheck = MoldIdSchema.safeParse(moldId);
  if (!moldCheck.success) {
    return { success: false, error: moldCheck.error };
  }
  const schema = MOLD_PAYLOAD_SCHEMAS[moldCheck.data];
  const parsed = schema.safeParse(rawPayload);
  if (!parsed.success) {
    return { success: false, error: parsed.error };
  }
  return { success: true, data: parsed.data };
}

export interface MoldCatalogEntry<M extends MoldId = MoldId> {
  id: M;
  name: string;
  description: string;
  fileExtensions: readonly ('json' | 'md')[];
  supportedOperations: readonly ('replace' | 'merge' | 'append' | 'toggle')[];
  requiredFields: readonly string[];
  examplePayload: MoldPayloadMap[M];
}

export const MOLD_CATALOG: readonly MoldCatalogEntry[] = [
  {
    id: 'checklist-card',
    name: 'Checklist Card',
    description: 'Grouped interactive checklist with progress counter, priority, and due hints.',
    fileExtensions: ['json'],
    supportedOperations: ['replace', 'merge', 'append', 'toggle'],
    requiredFields: ['groups[].id', 'groups[].label', 'groups[].items[].id', 'groups[].items[].text', 'groups[].items[].checked'],
    examplePayload: {
      title: '今日重点清单',
      showProgress: true,
      groups: [
        {
          id: 'main',
          label: 'Top 3',
          items: [
            { id: 'task-1', text: '完成核心任务', checked: false, priority: 'high' }
          ]
        }
      ]
    }
  },
  {
    id: 'heatmap-streak',
    name: 'Heatmap Streak',
    description: 'Daily activity grid with streak tracking and intensity levels 0..4.',
    fileExtensions: ['json'],
    supportedOperations: ['replace', 'merge', 'append'],
    requiredFields: ['unitLabel', 'currentStreak', 'entries[].date', 'entries[].count', 'entries[].level'],
    examplePayload: {
      title: '每日打卡',
      unitLabel: '次',
      currentStreak: 5,
      bestStreak: 12,
      targetPerDay: 1,
      entries: [
        { date: '2026-12-17', count: 1, level: 3, note: '保持节奏' }
      ]
    }
  },
  {
    id: 'progress-ring',
    name: 'Progress Ring / Bar',
    description: 'Goal completion indicator in circular ring or horizontal bar variant with milestones.',
    fileExtensions: ['json'],
    supportedOperations: ['replace', 'merge'],
    requiredFields: ['label', 'current', 'target', 'unit'],
    examplePayload: {
      title: '阶段目标',
      label: '本月攒钱进度',
      current: 3200,
      target: 5000,
      unit: '元',
      variant: 'ring',
      milestones: [{ label: '过半', value: 2500, reached: true }]
    }
  },
  {
    id: 'recipe-steps',
    name: 'Recipe / Routine Steps',
    description: 'Structured step-by-step guide with prep time, ingredients/gear stock, and tips.',
    fileExtensions: ['json'],
    supportedOperations: ['replace', 'merge'],
    requiredFields: ['prepTimeMinutes', 'ingredients[]', 'steps[].stepNumber', 'steps[].instruction'],
    examplePayload: {
      title: '番茄鸡胸肉滑蛋',
      prepTimeMinutes: 15,
      calories: 420,
      servings: 1,
      tags: ['高蛋白', '快手'],
      ingredients: [{ name: '鸡胸肉', amount: '150g', inStock: true }],
      steps: [{ stepNumber: 1, title: '备菜', instruction: '鸡胸肉切丁腌制 10 分钟', durationMinutes: 10 }]
    }
  },
  {
    id: 'metric-trend',
    name: 'Metric Trend',
    description: 'Time-series line or bar chart with optional target threshold line.',
    fileExtensions: ['json'],
    supportedOperations: ['replace', 'merge', 'append'],
    requiredFields: ['metricName', 'unit', 'points[].date', 'points[].value'],
    examplePayload: {
      title: '体重变化',
      metricName: '晨起体重',
      unit: 'kg',
      chartType: 'line',
      targetValue: 65,
      points: [
        { date: '12-15', value: 66.8 },
        { date: '12-17', value: 66.3 }
      ]
    }
  },
  {
    id: 'gallery-shelf',
    name: 'Gallery Shelf',
    description:
      '2-column or 3-column visual shelf for bookmarks (external links), image+text clips, books, films, or collections.',
    fileExtensions: ['json'],
    supportedOperations: ['replace', 'merge', 'append'],
    requiredFields: ['items[].id', 'items[].title', 'items[].status'],
    examplePayload: {
      title: '收藏夹',
      columns: 2,
      items: [
        {
          id: 'item-1',
          kind: 'link',
          title: 'MDN Web Docs',
          subtitle: 'developer.mozilla.org',
          url: 'https://developer.mozilla.org/zh-CN/',
          status: '常用',
          comment: '前端与 Web API 权威参考文档',
          tags: ['开发', '文档']
        }
      ]
    }
  },
  {
    id: 'countdown-alert',
    name: 'Countdown Alert',
    description: 'Countdown and recurring cycle reminders for vaccinations, bills, trips, or maintenance.',
    fileExtensions: ['json'],
    supportedOperations: ['replace', 'merge', 'append'],
    requiredFields: ['events[].id', 'events[].label', 'events[].targetDate'],
    examplePayload: {
      title: '重要倒计时',
      events: [
        {
          id: 'evt-1',
          label: '猫咪驱虫提醒',
          targetDate: '2026-12-25',
          cycleDays: 30,
          severity: 'warning'
        }
      ]
    }
  },
  {
    id: 'markdown-note',
    name: 'Markdown Note',
    description: 'Rich Markdown note supporting optional .md frontmatter files or .json payloads.',
    fileExtensions: ['md', 'json'],
    supportedOperations: ['replace', 'merge', 'append'],
    requiredFields: ['content'],
    examplePayload: {
      title: '灵感笔记',
      content: '今天想把咖啡风味轮整理进工作台。',
      tags: ['灵感'],
      mood: '平静'
    }
  }
] as const;
