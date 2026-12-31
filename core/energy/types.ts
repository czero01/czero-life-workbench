import { z } from 'zod';
import { safeIdSchema } from '../schema/ids.js';

export const WORKOUT_STORE_SCHEMA_VERSION = '1.0.0' as const;

export const WORKOUT_CATEGORIES = [
  'cardio',
  'strength',
  'flexibility',
  'sports',
  'other'
] as const;

export const WorkoutCategorySchema = z.enum(WORKOUT_CATEGORIES);
export type WorkoutCategory = z.infer<typeof WorkoutCategorySchema>;

export const WORKOUT_CATEGORY_LABELS: Record<WorkoutCategory, string> = {
  cardio: '有氧耐力',
  strength: '力量训练',
  flexibility: '拉伸恢复',
  sports: '球类综合',
  other: '日常运动'
};

export const WORKOUT_ICON_KEYS = [
  'running',
  'strength',
  'cardio',
  'flex',
  'bike',
  'swim',
  'flame',
  'activity'
] as const;

export const WorkoutIconKeySchema = z.enum(WORKOUT_ICON_KEYS);
export type WorkoutIconKey = z.infer<typeof WorkoutIconKeySchema>;

export const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式需为 YYYY-MM-DD');

export const clockTimeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式需为 HH:mm');

export const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, '颜色需为 6 位十六进制色值');

export const WorkoutExerciseSchema = z
  .object({
    id: safeIdSchema,
    name: z.string().trim().min(1, '运动名称不能为空').max(32),
    category: WorkoutCategorySchema.default('cardio'),
    unit: z.string().trim().min(1, '单位不能为空').max(12),
    quickPresets: z
      .array(z.number().positive().max(100000))
      .min(1, '至少配置一个快捷打卡数值')
      .max(6),
    dailyTarget: z.number().positive().max(100000).optional(),
    minutesPerUnit: z.number().min(0).max(180).optional(),
    color: hexColorSchema.optional(),
    icon: WorkoutIconKeySchema.default('activity'),
    archived: z.boolean().default(false),
    order: z.number().int().min(0).max(9999).default(0)
  })
  .passthrough();

export type WorkoutExercise = z.infer<typeof WorkoutExerciseSchema>;

export const WorkoutLogEntrySchema = z
  .object({
    id: safeIdSchema,
    exerciseId: safeIdSchema,
    exerciseName: z.string().trim().min(1).max(32),
    unit: z.string().trim().min(1).max(12),
    category: WorkoutCategorySchema.default('cardio'),
    amount: z.number().positive('运动量需大于 0').max(1000000),
    date: isoDateSchema,
    time: clockTimeSchema,
    durationMinutes: z.number().min(0).max(1440).optional(),
    note: z.string().trim().max(160).optional(),
    energyAfter: z.number().min(1).max(10).optional(),
    createdAt: z.string().min(1),
    updatedAt: z.string().optional()
  })
  .passthrough();

export type WorkoutLogEntry = z.infer<typeof WorkoutLogEntrySchema>;

export const DailyEnergyRecordSchema = z
  .object({
    date: isoDateSchema,
    score: z.number().min(1).max(10),
    sleepHours: z.number().min(0).max(24).optional(),
    note: z.string().trim().max(160).optional(),
    updatedAt: z.string().optional()
  })
  .passthrough();

export type DailyEnergyRecord = z.infer<typeof DailyEnergyRecordSchema>;

export const HomeMetricModeSchema = z
  .string()
  .trim()
  .refine(
    (v) =>
      v === 'checkins' ||
      v === 'minutes' ||
      v === 'energy' ||
      (v.startsWith('exercise:') && safeIdSchema.safeParse(v.slice('exercise:'.length)).success),
    '首页指标模式无效'
  )
  .default('checkins');

export type HomeMetricMode = z.infer<typeof HomeMetricModeSchema>;

export const WorkoutStoreSchema = z
  .object({
    schemaVersion: z.string().default(WORKOUT_STORE_SCHEMA_VERSION),
    exercises: z.array(WorkoutExerciseSchema).max(60).default([]),
    logs: z.array(WorkoutLogEntrySchema).max(20000).default([]),
    dailyEnergy: z.record(isoDateSchema, DailyEnergyRecordSchema).default({}),
    homeMetricMode: HomeMetricModeSchema,
    updatedAt: z.string().optional()
  })
  .passthrough();

export type WorkoutStore = z.infer<typeof WorkoutStoreSchema>;

export const CreateExerciseInputSchema = z.object({
  id: safeIdSchema.optional(),
  name: z.string().trim().min(1, '运动名称不能为空').max(32),
  category: WorkoutCategorySchema.default('cardio'),
  unit: z.string().trim().min(1, '单位不能为空').max(12),
  quickPresets: z
    .array(z.number().positive().max(100000))
    .min(1, '至少配置一个快捷档位')
    .max(6),
  dailyTarget: z.number().positive().max(100000).nullable().optional(),
  minutesPerUnit: z.number().min(0).max(180).nullable().optional(),
  color: hexColorSchema.optional(),
  icon: WorkoutIconKeySchema.optional()
});

export type CreateExerciseInput = z.input<typeof CreateExerciseInputSchema>;

export const UpdateExerciseInputSchema = z.object({
  name: z.string().trim().min(1).max(32).optional(),
  category: WorkoutCategorySchema.optional(),
  unit: z.string().trim().min(1).max(12).optional(),
  quickPresets: z
    .array(z.number().positive().max(100000))
    .min(1)
    .max(6)
    .optional(),
  dailyTarget: z.number().positive().max(100000).nullable().optional(),
  minutesPerUnit: z.number().min(0).max(180).nullable().optional(),
  color: hexColorSchema.optional(),
  icon: WorkoutIconKeySchema.optional(),
  archived: z.boolean().optional(),
  order: z.number().int().min(0).max(9999).optional()
});

export type UpdateExerciseInput = z.input<typeof UpdateExerciseInputSchema>;

export const CreateWorkoutLogInputSchema = z.object({
  exerciseId: safeIdSchema,
  amount: z.number().positive('运动量需大于 0').max(1000000),
  date: isoDateSchema.optional(),
  time: clockTimeSchema.optional(),
  durationMinutes: z.number().min(0).max(1440).nullable().optional(),
  note: z.string().trim().max(160).nullable().optional(),
  energyAfter: z.number().min(1).max(10).nullable().optional()
});

export type CreateWorkoutLogInput = z.input<typeof CreateWorkoutLogInputSchema>;

export const UpdateWorkoutLogInputSchema = z.object({
  exerciseId: safeIdSchema.optional(),
  amount: z.number().positive().max(1000000).optional(),
  date: isoDateSchema.optional(),
  time: clockTimeSchema.optional(),
  durationMinutes: z.number().min(0).max(1440).nullable().optional(),
  note: z.string().trim().max(160).nullable().optional(),
  energyAfter: z.number().min(1).max(10).nullable().optional()
});

export type UpdateWorkoutLogInput = z.input<typeof UpdateWorkoutLogInputSchema>;

export const UpsertDailyEnergyInputSchema = z.object({
  score: z.number().min(1).max(10),
  sleepHours: z.number().min(0).max(24).nullable().optional(),
  note: z.string().trim().max(160).nullable().optional()
});

export type UpsertDailyEnergyInput = z.input<typeof UpsertDailyEnergyInputSchema>;

export const UpdateWorkoutPreferencesInputSchema = z.object({
  homeMetricMode: HomeMetricModeSchema
});

export type UpdateWorkoutPreferencesInput = z.input<
  typeof UpdateWorkoutPreferencesInputSchema
>;

export const DEFAULT_WORKOUT_EXERCISES: readonly WorkoutExercise[] = [
  {
    id: 'running',
    name: '跑步',
    category: 'cardio',
    unit: '公里',
    quickPresets: [2, 3, 5, 8],
    dailyTarget: 5,
    minutesPerUnit: 6.5,
    color: '#359463',
    icon: 'running',
    archived: false,
    order: 0
  },
  {
    id: 'squats',
    name: '深蹲',
    category: 'strength',
    unit: '个',
    quickPresets: [15, 20, 30, 50],
    dailyTarget: 60,
    minutesPerUnit: 0.06,
    color: '#df6b3b',
    icon: 'strength',
    archived: false,
    order: 1
  },
  {
    id: 'pushups',
    name: '俯卧撑',
    category: 'strength',
    unit: '个',
    quickPresets: [10, 15, 20, 30],
    dailyTarget: 40,
    minutesPerUnit: 0.08,
    color: '#5b6cf0',
    icon: 'strength',
    archived: false,
    order: 2
  },
  {
    id: 'jump-rope',
    name: '跳绳',
    category: 'cardio',
    unit: '个',
    quickPresets: [200, 500, 1000],
    dailyTarget: 1000,
    minutesPerUnit: 0.01,
    color: '#1d9b94',
    icon: 'cardio',
    archived: false,
    order: 3
  },
  {
    id: 'cycling',
    name: '骑行',
    category: 'cardio',
    unit: '公里',
    quickPresets: [5, 10, 20],
    dailyTarget: 15,
    minutesPerUnit: 3.5,
    color: '#d69229',
    icon: 'bike',
    archived: false,
    order: 4
  },
  {
    id: 'stretching',
    name: '拉伸恢复',
    category: 'flexibility',
    unit: '分钟',
    quickPresets: [10, 15, 20, 30],
    dailyTarget: 15,
    minutesPerUnit: 1,
    color: '#8b6ad9',
    icon: 'flex',
    archived: false,
    order: 5
  }
];

export const EXERCISE_PALETTE_COLORS = [
  '#359463',
  '#df6b3b',
  '#5b6cf0',
  '#1d9b94',
  '#d69229',
  '#8b6ad9',
  '#d6456b',
  '#2f80ed'
] as const;

export function buildDefaultWorkoutStore(now = new Date()): WorkoutStore {
  return {
    schemaVersion: WORKOUT_STORE_SCHEMA_VERSION,
    exercises: DEFAULT_WORKOUT_EXERCISES.map((ex) => ({
      ...ex,
      quickPresets: [...ex.quickPresets]
    })),
    logs: [],
    dailyEnergy: {},
    homeMetricMode: 'checkins',
    updatedAt: now.toISOString()
  };
}
