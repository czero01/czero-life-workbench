import { z } from 'zod';

// Only this small, query-free summary is retained in chat history.
export const KbRetrievalSchema = z.object({
  mode: z.enum(['lexical', 'semantic', 'hybrid']),
  semanticActive: z.boolean().optional(),
  semanticModelId: z.string().max(160).optional(),
  semanticReason: z.enum([
    'disabled', 'not-indexed', 'model-error', 'no-match', 'lexical-only', 'no-query', 'empty'
  ]).optional(),
  semanticCoverage: z.object({
    embeddedChunks: z.number().int().nonnegative(),
    totalChunks: z.number().int().nonnegative()
  }).optional()
});

export type KbRetrieval = z.infer<typeof KbRetrievalSchema>;
