import { z } from 'zod';

export const SAFE_ID_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
export const SAFE_FILE_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}\.(json|md)$/;

export const safeIdSchema = z
  .string()
  .regex(
    SAFE_ID_REGEX,
    'ID must use 1-64 lowercase letters, digits, or internal hyphens (no slashes, dots, spaces, or leading/trailing hyphens)'
  );

export const safeFileNameSchema = z
  .string()
  .regex(
    SAFE_FILE_NAME_REGEX,
    'File name must be alphanumeric/._- ending in .json or .md without leading dot or path separators'
  )
  .refine(
    (name) => !name.includes('..') && !name.includes('/') && !name.includes('\\'),
    'File name must not contain path traversal segments'
  );

export const ACCENT_TOKENS = [
  'coral',
  'sage',
  'amber',
  'indigo',
  'plum',
  'teal',
  'slate'
] as const;

export const AccentTokenSchema = z.enum(ACCENT_TOKENS);
export type AccentToken = z.infer<typeof AccentTokenSchema>;

export {
  SAFE_PACK_ICON_ASSET_REGEX,
  safePackIconAssetSchema
} from './pack-icons.js';
