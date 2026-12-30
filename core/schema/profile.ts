import { z } from 'zod';
import { CURRENT_SCHEMA_VERSION, SchemaVersionSchema } from './version.js';

export const ProfilePreferencesSchema = z
  .object({
    currency: z.string().min(1).max(10).default('CNY'),
    currencySymbol: z.string().min(1).max(4).default('¥'),
    weekStartsOn: z.enum(['monday', 'sunday']).default('monday'),
    locale: z.string().min(2).max(16).default('zh-CN')
  })
  .passthrough();

export const CrossPackConstraintsSchema = z
  .object({
    dailyCaloriesTarget: z.number().positive().nullable().default(null),
    dailyProteinGramsTarget: z.number().positive().nullable().default(null),
    weeklyGroceryBudget: z.number().positive().nullable().default(null),
    monthlyLivingBudget: z.number().positive().nullable().default(null),
    dietaryRestrictions: z.array(z.string().min(1).max(40)).default([]),
    hasPets: z.boolean().default(false),
    petNames: z.array(z.string().min(1).max(30)).default([]),
    notes: z.string().max(500).default('')
  })
  .passthrough();

export const ProfileOnboardingSchema = z
  .object({
    completed: z.boolean().default(false),
    cleanStartApplied: z.boolean().optional(),
    autoLaunchZeroBarrier: z.boolean().optional(),
    zeroBarrierCompleted: z.boolean().optional(),
    zeroBarrierDismissedAt: z.string().max(64).optional(),
    completedSteps: z.array(z.string().max(64)).default([]),
    dismissedAt: z.string().optional()
  })
  .passthrough();

export const THINKING_DEPTH_LEVELS = [
  'auto',
  'low',
  'medium',
  'high',
  'xhigh'
] as const;

export const ThinkingDepthSchema = z.enum(THINKING_DEPTH_LEVELS);
export type ThinkingDepth = z.infer<typeof ThinkingDepthSchema>;

export const AgentPreferencesSchema = z
  .object({
    defaultAdapter: z.string().min(1).max(64).optional(),
    defaultModels: z
      .record(z.string().min(1).max(64), z.string().min(1).max(160))
      .default({}),
    defaultThinkingDepth: ThinkingDepthSchema.optional(),
    thinkingDepthByAgent: z
      .record(z.string().min(1).max(64), ThinkingDepthSchema)
      .default({}),
    linkedAgents: z.array(z.string().min(1).max(64)).max(32).default([]),
    updatedAt: z.string().optional()
  })
  .passthrough();

export const ProfileSchema = z
  .object({
    schemaVersion: SchemaVersionSchema.default(CURRENT_SCHEMA_VERSION),
    nickname: z.string().min(1).max(40),
    greeting: z.string().max(120).default(''),
    todayInsight: z.string().max(200).default(''),
    bio: z.string().max(300).default(''),
    lifeTags: z.array(z.string().min(1).max(24)).max(12).default([]),
    preferences: ProfilePreferencesSchema.default({
      currency: 'CNY',
      currencySymbol: '¥',
      weekStartsOn: 'monday',
      locale: 'zh-CN'
    }),
    crossPackConstraints: CrossPackConstraintsSchema.default({
      dailyCaloriesTarget: null,
      dailyProteinGramsTarget: null,
      weeklyGroceryBudget: null,
      monthlyLivingBudget: null,
      dietaryRestrictions: [],
      hasPets: false,
      petNames: [],
      notes: ''
    }),
    onboarding: ProfileOnboardingSchema.optional(),
    agentPreferences: AgentPreferencesSchema.optional(),
    updatedAt: z.string().optional()
  })
  .passthrough();

export type ProfilePreferences = z.infer<typeof ProfilePreferencesSchema>;
export type CrossPackConstraints = z.infer<typeof CrossPackConstraintsSchema>;
export type ProfileOnboarding = z.infer<typeof ProfileOnboardingSchema>;
export type AgentPreferences = z.infer<typeof AgentPreferencesSchema>;
export type Profile = z.infer<typeof ProfileSchema>;
