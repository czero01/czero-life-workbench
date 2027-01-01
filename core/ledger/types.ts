import { z } from 'zod';
import { safeIdSchema } from '../schema/ids.js';

export const VAULT_BILLS_FILE_NAME = 'bills.enc.json' as const;
export const VAULT_BILLS_FORMAT = 'czero-bills-vault-v1' as const;
export const VAULT_BILLS_VERSION = 1 as const;

export const LedgerKdfParamsSchema = z.object({
  algorithm: z.literal('scrypt'),
  N: z.number().int().min(16_384).max(1_048_576),
  r: z.number().int().min(1).max(64),
  p: z.number().int().min(1).max(16),
  keyLen: z.literal(32),
  salt: z.string().min(16).max(256)
});

export const LedgerCipherParamsSchema = z.object({
  algorithm: z.literal('aes-256-gcm'),
  iv: z.string().min(12).max(128),
  authTag: z.string().min(16).max(128)
});

// =========================================================================
// Shared-Master-Password Encrypted Personal Ledger Store (bills.enc.json)
// =========================================================================

export const VaultBillProviderSchema = z.enum(['wechat-pay', 'alipay', 'generic']);
export type VaultBillProvider = z.infer<typeof VaultBillProviderSchema>;
export type LedgerBillProvider = VaultBillProvider;

export const VaultBillDirectionSchema = z.enum(['expense', 'income', 'neutral']);
export type VaultBillDirection = z.infer<typeof VaultBillDirectionSchema>;
export type LedgerBillDirection = VaultBillDirection;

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
export type LedgerBillTransaction = VaultBillTransaction;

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
export type LedgerBillImportBatch = VaultBillImportBatch;

export const VaultBillsPlaintextPayloadSchema = z.object({
  schemaVersion: z.literal(1),
  allowAiRead: z.boolean().default(false),
  imports: z.array(VaultBillImportBatchSchema).default([]),
  transactions: z.array(VaultBillTransactionSchema).default([])
});

export type VaultBillsPlaintextPayload = z.infer<typeof VaultBillsPlaintextPayloadSchema>;
export type LedgerBillsPlaintextPayload = VaultBillsPlaintextPayload;

export const VaultBillsEncryptedEnvelopeSchema = z.object({
  format: z.literal(VAULT_BILLS_FORMAT),
  version: z.literal(VAULT_BILLS_VERSION),
  vaultId: z.string().min(8).max(128),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  kdf: LedgerKdfParamsSchema,
  cipher: LedgerCipherParamsSchema,
  ciphertext: z.string().min(1)
});

export type VaultBillsEncryptedEnvelope = z.infer<typeof VaultBillsEncryptedEnvelopeSchema>;
export type LedgerBillsEncryptedEnvelope = VaultBillsEncryptedEnvelope;

export interface VaultBillsMonthlySummary {
  month: string;
  totalExpense: number;
  totalIncome: number;
  net: number;
  transactionCount: number;
  byCategory: Record<string, number>;
  topMerchants: Array<{ merchant: string; amount: number; count: number }>;
}
export type LedgerBillsMonthlySummary = VaultBillsMonthlySummary;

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
export type LedgerBillsOverviewResult = VaultBillsOverviewResult;

export interface VaultBillsImportResult {
  batches: VaultBillImportBatch[];
  addedCount: number;
  skippedDuplicateCount: number;
  totalTransactions: number;
  allowAiRead: boolean;
  summary: string;
  expiresAt: string;
}
export type LedgerBillsImportResult = VaultBillsImportResult;
