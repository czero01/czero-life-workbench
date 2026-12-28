import { z } from 'zod';
import { AccentTokenSchema, safeFileNameSchema, safeIdSchema } from './ids.js';
import { CardSizeSchema } from './layout.js';
import { MoldIdSchema } from './molds.js';
import { SUPPORTED_MOLD_SCHEMA } from './version.js';

export const PackCardDefSchema = z
  .object({
    id: safeIdSchema,
    title: z.string().min(1).max(60),
    subtitle: z.string().max(120).optional(),
    mold: MoldIdSchema,
    dataFile: safeFileNameSchema,
    defaultSize: CardSizeSchema.default('1x1'),
    homeFeatured: z.boolean().default(false),
    description: z.string().max(200).optional()
  })
  .superRefine((card, ctx) => {
    if (card.dataFile.endsWith('.md') && card.mold !== 'markdown-note') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dataFile'],
        message: `Markdown dataFile "${card.dataFile}" is only allowed when mold is "markdown-note" (got "${card.mold}"). Use a .json file instead.`
      });
    }
  });

export const CrossPackLinkSchema = z.object({
  targetPackId: safeIdSchema,
  relation: z.string().min(1).max(140)
});

export const PackManifestSchema = z.object({
  schemaVersion: z.string().default(SUPPORTED_MOLD_SCHEMA),
  id: safeIdSchema,
  name: z.string().min(1).max(50),
  category: z.enum(['core', 'official', 'custom']),
  icon: z.string().min(1).max(16),
  accentToken: AccentTokenSchema.default('coral'),
  description: z.string().min(1).max(240),
  crossPackLinks: z.array(CrossPackLinkSchema).default([]),
  cards: z.array(PackCardDefSchema).min(1).max(12)
});

export type PackCardDef = z.infer<typeof PackCardDefSchema>;
export type CrossPackLink = z.infer<typeof CrossPackLinkSchema>;
export type PackManifest = z.infer<typeof PackManifestSchema>;
