import { z } from 'zod';
import { CURRENT_SCHEMA_VERSION, SUPPORTED_SCHEMA_VERSIONS } from './version.js';

export const ProfilePreferencesSchema = z.object({
  currency: z.string().min(1).max(10).default('CNY'),
  currencySymbol: z.string().min(1).max(4).default('¥'),
  weekStartsOn: z.enum(['monday', 'sunday']).default('monday'),
  locale: z.string().min(2).max(16).default('zh-CN')
});

export const CrossPackConstraintsSchema = z.object({
  dailyCaloriesTarget: z.number().positive().nullable().default(null),
  dailyProteinGramsTarget: z.number().positive().nullable().default(null),
  weeklyGroceryBudget: z.number().positive().nullable().default(null),
  monthlyLivingBudget: z.number().positive().nullable().default(null),
  dietaryRestrictions: z.array(z.string().min(1).max(40)).default([]),
  hasPets: z.boolean().default(false),
  petNames: z.array(z.string().min(1).max(30)).default([]),
  notes: z.string().max(500).default('')
});

export const ProfileSchema = z.object({
  schemaVersion: z.enum(SUPPORTED_SCHEMA_VERSIONS).default(CURRENT_SCHEMA_VERSION),
  nickname: z.string().min(1).max(40),
  greeting: z.string().min(1).max(120),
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
  updatedAt: z.string().optional()
});

export type ProfilePreferences = z.infer<typeof ProfilePreferencesSchema>;
export type CrossPackConstraints = z.infer<typeof CrossPackConstraintsSchema>;
export type Profile = z.infer<typeof ProfileSchema>;
