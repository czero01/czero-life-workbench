import { z } from 'zod';
import { safeIdSchema } from '../schema/ids.js';

export const VAULT_DIR_NAME = '.vault' as const;
export const VAULT_FILE_NAME = 'vault.enc.json' as const;
export const VAULT_FORMAT = 'czero-vault-v1' as const;
export const VAULT_VERSION = 1 as const;
export const VAULT_BILLS_FILE_NAME = 'bills.enc.json' as const;
export const VAULT_BILLS_FORMAT = 'czero-bills-vault-v1' as const;
export const VAULT_BILLS_VERSION = 1 as const;
export const VAULT_ACCESS_POLICY_FILE_NAME = 'access-policy.json' as const;
export const VAULT_DIR_MODE = 0o700;
export const VAULT_FILE_MODE = 0o600;

export const VaultLanAccessPolicySchema = z.object({
  allowLanAccess: z.boolean().default(true),
  updatedAt: z.string().optional()
});

export type VaultLanAccessPolicy = z.infer<typeof VaultLanAccessPolicySchema>;
export type VaultSessionScope = 'loopback' | 'lan';

export const DEFAULT_AUTO_LOCK_MINUTES = 10;
export const MIN_AUTO_LOCK_MINUTES = 1;
export const MAX_AUTO_LOCK_MINUTES = 60;
export const MIN_MASTER_PASSWORD_LENGTH = 8;
export const MAX_MASTER_PASSWORD_LENGTH = 256;

export const MAX_UNLOCK_FAILURES = 5;
export const UNLOCK_LOCKOUT_MS = 30_000;

export const VAULT_CATEGORIES = [
  'api-key',
  'password',
  'token',
  'ssh-cert',
  'recovery-note'
] as const;

export const VaultCategorySchema = z.enum(VAULT_CATEGORIES);
export type VaultCategory = z.infer<typeof VaultCategorySchema>;

export const VAULT_PLAINTEXT_EXPORT_FORMATS = ['json', 'csv', 'txt'] as const;
export const VaultPlaintextExportFormatSchema = z.enum(VAULT_PLAINTEXT_EXPORT_FORMATS);
export type VaultPlaintextExportFormat = z.infer<typeof VaultPlaintextExportFormatSchema>;

export const VaultAutoLockMinutesSchema = z
  .number()
  .int()
  .min(MIN_AUTO_LOCK_MINUTES)
  .max(MAX_AUTO_LOCK_MINUTES);

export const VaultMasterPasswordSchema = z
  .string()
  .min(
    MIN_MASTER_PASSWORD_LENGTH,
    `主密码至少需要 ${MIN_MASTER_PASSWORD_LENGTH} 位字符。`
  )
  .max(
    MAX_MASTER_PASSWORD_LENGTH,
    `主密码不能超过 ${MAX_MASTER_PASSWORD_LENGTH} 位字符。`
  )
  .refine((val) => !val.includes('\0'), '主密码不能包含空字节。');

const VaultTagsSchema = z
  .array(z.string().trim().min(1).max(40))
  .max(16)
  .transform((items) => Array.from(new Set(items)));

export const VaultEntrySchema = z.object({
  id: safeIdSchema,
  title: z.string().trim().min(1).max(120),
  category: VaultCategorySchema,
  secretValue: z.string().min(1).max(32_768),
  username: z.string().trim().max(200).optional(),
  serviceUrl: z.string().trim().max(500).optional(),
  notes: z.string().max(4000).optional(),
  tags: VaultTagsSchema.default([]),
  favorite: z.boolean().default(false),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1)
});

export type VaultEntry = z.infer<typeof VaultEntrySchema>;

export const VaultEntryCreateInputSchema = z.object({
  title: z.string().trim().min(1, '标题不能为空。').max(120),
  category: VaultCategorySchema.default('api-key'),
  secretValue: z.string().min(1, '密钥内容不能为空。').max(32_768),
  username: z
    .string()
    .trim()
    .max(200)
    .transform((v) => (v.length > 0 ? v : undefined))
    .optional(),
  serviceUrl: z
    .string()
    .trim()
    .max(500)
    .transform((v) => (v.length > 0 ? v : undefined))
    .optional(),
  notes: z
    .string()
    .max(4000)
    .transform((v) => (v.trim().length > 0 ? v : undefined))
    .optional(),
  tags: VaultTagsSchema.optional().default([]),
  favorite: z.boolean().optional().default(false)
});

export type VaultEntryCreateInput = z.input<typeof VaultEntryCreateInputSchema>;

export const VaultEntryPatchInputSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    category: VaultCategorySchema.optional(),
    secretValue: z.string().max(32_768).optional(),
    username: z.union([z.string().trim().max(200), z.null()]).optional(),
    serviceUrl: z.union([z.string().trim().max(500), z.null()]).optional(),
    notes: z.union([z.string().max(4000), z.null()]).optional(),
    tags: VaultTagsSchema.optional(),
    favorite: z.boolean().optional()
  })
  .strict();

export type VaultEntryPatchInput = z.input<typeof VaultEntryPatchInputSchema>;

export const VaultPlaintextPayloadSchema = z.object({
  schemaVersion: z.literal(1),
  autoLockMinutes: VaultAutoLockMinutesSchema.default(DEFAULT_AUTO_LOCK_MINUTES),
  entries: z.array(VaultEntrySchema).default([])
});

export type VaultPlaintextPayload = z.infer<typeof VaultPlaintextPayloadSchema>;

export const VaultKdfParamsSchema = z.object({
  algorithm: z.literal('scrypt'),
  N: z.number().int().min(16_384).max(1_048_576),
  r: z.number().int().min(1).max(64),
  p: z.number().int().min(1).max(16),
  keyLen: z.literal(32),
  salt: z.string().min(16).max(256)
});

export type VaultKdfParams = z.infer<typeof VaultKdfParamsSchema>;

export const VaultCipherParamsSchema = z.object({
  algorithm: z.literal('aes-256-gcm'),
  iv: z.string().min(12).max(128),
  authTag: z.string().min(16).max(128)
});

export type VaultCipherParams = z.infer<typeof VaultCipherParamsSchema>;

export const VaultEncryptedEnvelopeSchema = z.object({
  format: z.literal(VAULT_FORMAT),
  version: z.literal(VAULT_VERSION),
  vaultId: z.string().min(8).max(128),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  kdf: VaultKdfParamsSchema,
  cipher: VaultCipherParamsSchema,
  ciphertext: z.string().min(1)
});

export type VaultEncryptedEnvelope = z.infer<typeof VaultEncryptedEnvelopeSchema>;

// =========================================================================
// Shared-Master-Password Encrypted Personal Bills Store (bills.enc.json)
// =========================================================================

export const VaultBillProviderSchema = z.enum(['wechat-pay', 'alipay', 'generic']);
export type VaultBillProvider = z.infer<typeof VaultBillProviderSchema>;

export const VaultBillDirectionSchema = z.enum(['expense', 'income', 'neutral']);
export type VaultBillDirection = z.infer<typeof VaultBillDirectionSchema>;

export const VaultBillTransactionSchema = z.object({
  id: z.string().min(1).max(160),
  provider: VaultBillProviderSchema,
  occurredAt: z.string().min(1),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  merchant: z.string().min(1).max(200),
  item: z.string().min(1).max(400),
  category: z.string().min(1).max(120),
  direction: VaultBillDirectionSchema,
  amount: z.number().nonnegative(),
  paymentMethod: z.string().max(120).optional(),
  status: z.string().max(120).optional(),
  note: z.string().max(500).optional(),
  sourceFile: z.string().max(260).optional(),
  importId: z.string().max(100).optional()
});

export type VaultBillTransaction = z.infer<typeof VaultBillTransactionSchema>;

export const VaultBillImportBatchSchema = z.object({
  id: safeIdSchema,
  filename: z.string().min(1).max(260),
  provider: VaultBillProviderSchema,
  importedAt: z.string().min(1),
  transactionCount: z.number().int().nonnegative(),
  addedCount: z.number().int().nonnegative(),
  skippedDuplicateCount: z.number().int().nonnegative(),
  months: z.array(z.string()).default([]),
  totalExpense: z.number().nonnegative(),
  totalIncome: z.number().nonnegative()
});

export type VaultBillImportBatch = z.infer<typeof VaultBillImportBatchSchema>;

export const VaultBillsPlaintextPayloadSchema = z.object({
  schemaVersion: z.literal(1),
  allowAiRead: z.boolean().default(false),
  imports: z.array(VaultBillImportBatchSchema).default([]),
  transactions: z.array(VaultBillTransactionSchema).default([])
});

export type VaultBillsPlaintextPayload = z.infer<typeof VaultBillsPlaintextPayloadSchema>;

export const VaultBillsEncryptedEnvelopeSchema = z.object({
  format: z.literal(VAULT_BILLS_FORMAT),
  version: z.literal(VAULT_BILLS_VERSION),
  vaultId: z.string().min(8).max(128),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  kdf: VaultKdfParamsSchema,
  cipher: VaultCipherParamsSchema,
  ciphertext: z.string().min(1)
});

export type VaultBillsEncryptedEnvelope = z.infer<typeof VaultBillsEncryptedEnvelopeSchema>;

export interface VaultBillsMonthlySummary {
  month: string;
  totalExpense: number;
  totalIncome: number;
  net: number;
  transactionCount: number;
  byCategory: Record<string, number>;
  topMerchants: Array<{ merchant: string; amount: number; count: number }>;
}

export interface VaultBillsOverviewResult {
  allowAiRead: boolean;
  totalTransactions: number;
  filteredTotal: number;
  totalExpense: number;
  totalIncome: number;
  net: number;
  months: string[];
  categories: string[];
  providers: VaultBillProvider[];
  monthlySummaries: VaultBillsMonthlySummary[];
  topCategories: Array<{ category: string; amount: number; ratio: number }>;
  topMerchants: Array<{ merchant: string; amount: number; count: number }>;
  imports: VaultBillImportBatch[];
  transactions: VaultBillTransaction[];
  expiresAt: string;
}

export interface VaultBillsImportResult {
  batches: VaultBillImportBatch[];
  addedCount: number;
  skippedDuplicateCount: number;
  totalTransactions: number;
  allowAiRead: boolean;
  summary: string;
  expiresAt: string;
}

export interface VaultEntrySummary {
  id: string;
  title: string;
  category: VaultCategory;
  username?: string;
  serviceUrl?: string;
  tags: string[];
  favorite: boolean;
  hasNotes: boolean;
  maskedPreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface VaultEntryRevealResult {
  id: string;
  secretValue: string;
  notes?: string;
}

export interface VaultStatusSnapshot {
  initialized: boolean;
  unlocked: boolean;
  autoLockMinutes: number;
  expiresAt: string | null;
  remainingSeconds: number;
  loopbackOnly: boolean;
  allowLanAccess: boolean;
  accessMode?: VaultSessionScope;
  aiIsolated: true;
  entryCount?: number;
  billsCount?: number;
  billsAllowAiRead?: boolean;
  lockedReason?: string;
}

export interface VaultUnlockResult {
  sessionToken: string;
  expiresAt: string;
  autoLockMinutes: number;
  entryCount: number;
}

export interface VaultBackupResult {
  filename: string;
  envelope: VaultEncryptedEnvelope;
}

export interface VaultPlaintextExportResult {
  format: VaultPlaintextExportFormat;
  filename: string;
  mimeType: string;
  content: string;
  exportedAt: string;
  entryCount: number;
  expiresAt: string;
}

export type VaultErrorCode =
  | 'VAULT_NOT_INITIALIZED'
  | 'VAULT_ALREADY_INITIALIZED'
  | 'VAULT_LOCKED'
  | 'INVALID_SESSION'
  | 'INVALID_PASSWORD'
  | 'RATE_LIMITED'
  | 'ENTRY_NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'CORRUPT_ENVELOPE';

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  readonly statusCode: number;
  readonly retryAfterSeconds?: number;
  readonly issues?: unknown;

  constructor(
    code: VaultErrorCode,
    message: string,
    statusCode: number,
    options?: { retryAfterSeconds?: number; issues?: unknown }
  ) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
    this.statusCode = statusCode;
    this.retryAfterSeconds = options?.retryAfterSeconds;
    this.issues = options?.issues;
  }
}
