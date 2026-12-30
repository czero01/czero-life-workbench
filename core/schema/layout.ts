import { z } from 'zod';
import { AccentTokenSchema, safeIdSchema } from './ids.js';
import { CURRENT_SCHEMA_VERSION, SchemaVersionSchema } from './version.js';

export const CardSizeSchema = z.enum(['1x1', '2x1', '2x2']);
export const ColorModeSchema = z.enum(['light', 'dark', 'system']);

export const BentoCardPlacementSchema = z
  .object({
    packId: safeIdSchema,
    cardId: safeIdSchema,
    size: CardSizeSchema.default('1x1'),
    order: z.number().int().min(0),
    hidden: z.boolean().default(false)
  })
  .passthrough();

export const PackOverrideSchema = z
  .object({
    customTitle: z.string().min(1).max(50).optional(),
    accentOverride: AccentTokenSchema.optional()
  })
  .passthrough();

export const LayoutSchema = z
  .object({
    schemaVersion: SchemaVersionSchema.default(CURRENT_SCHEMA_VERSION),
    activeTheme: safeIdSchema.default('czero-editorial'),
    colorMode: ColorModeSchema.default('light'),
    // An empty list explicitly disables every card plugin.
    enabledPacks: z.array(safeIdSchema),
    bentoCards: z.array(BentoCardPlacementSchema).default([]),
    packOverrides: z.record(safeIdSchema, PackOverrideSchema).default({}),
    updatedAt: z.string().optional()
  })
  .passthrough();

export type CardSize = z.infer<typeof CardSizeSchema>;
export type ColorMode = z.infer<typeof ColorModeSchema>;
export type BentoCardPlacement = z.infer<typeof BentoCardPlacementSchema>;
export type PackOverride = z.infer<typeof PackOverrideSchema>;
export type Layout = z.infer<typeof LayoutSchema>;
