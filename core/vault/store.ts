import {
  LedgerBillsStore,
  resolveVaultBillsFilePath,
  type VaultBillDirection,
  type VaultBillProvider,
  type VaultBillsImportResult,
  type VaultBillsOverviewResult
} from '../ledger/index.js';
import type { ScryptCostParams } from './crypto-primitives.js';
import {
  MasterPasswordSession,
  resolveVaultAccessPolicyPath,
  resolveVaultDir,
  resolveVaultFilePath
} from './master-session.js';
import { VaultSecretsStore } from './secrets-store.js';
import type {
  VaultBackupResult,
  VaultCategory,
  VaultEntryRevealResult,
  VaultEntrySummary,
  VaultLanAccessPolicy,
  VaultPlaintextExportFormat,
  VaultPlaintextExportResult,
  VaultSessionScope,
  VaultStatusSnapshot,
  VaultUnlockResult
} from './types.js';

export {
  resolveVaultAccessPolicyPath,
  resolveVaultBillsFilePath,
  resolveVaultDir,
  resolveVaultFilePath
};

export interface VaultSessionManagerOptions {
  spaceDir: string;
  now?: () => number;
  scryptParams?: Partial<ScryptCostParams>;
}

/**
 * Composed facade binding the shared `MasterPasswordSession` to two decoupled
 * local-only encrypted plugin stores:
 *   - `secrets` (`VaultSecretsStore` -> `core-vault` / `vault.enc.json`)
 *   - `ledger`  (`LedgerBillsStore`  -> `core-ledger` / `bills.enc.json`)
 *
 * Security invariants:
 * - Zero plaintext secrets, bills, or master passwords ever touch disk.
 * - Both plugins share one master password, sliding auto-lock TTL, and LAN policy.
 * - Disabling either plugin clears only its own RAM payload while preserving the other;
 *   disabling both locks and zeroes the shared master-password session immediately.
 */
export class VaultSessionManager {
  readonly masterSession: MasterPasswordSession;
  readonly secrets: VaultSecretsStore;
  readonly ledger: LedgerBillsStore;

  constructor(options: VaultSessionManagerOptions) {
    this.masterSession = new MasterPasswordSession(options);
    this.secrets = new VaultSecretsStore(this.masterSession);
    this.ledger = new LedgerBillsStore(this.masterSession);
  }

  get spaceDir(): string {
    return this.masterSession.spaceDir;
  }

  // =========================================================================
  // Shared Master-Password Session Lifecycle
  // =========================================================================

  getLanAccessPolicy(): Promise<VaultLanAccessPolicy> {
    return this.masterSession.getLanAccessPolicy();
  }

  setLanAccessPolicy(allowLanAccess: boolean): Promise<VaultLanAccessPolicy> {
    return this.masterSession.setLanAccessPolicy(allowLanAccess);
  }

  isInitialized(): Promise<boolean> {
    return this.masterSession.isInitialized();
  }

  async getStatus(
    providedToken?: string | null,
    options?: {
      accessMode?: VaultSessionScope;
      allowLanAccess?: boolean;
      includeVaultStats?: boolean;
      includeLedgerStats?: boolean;
    }
  ): Promise<VaultStatusSnapshot> {
    const includeVaultStats = options?.includeVaultStats !== false;
    const includeLedgerStats = options?.includeLedgerStats !== false;
    const hasBillsFile = includeLedgerStats ? await this.ledger.hasBillsFile() : undefined;
    const ledgerStats = includeLedgerStats ? this.ledger.getStatusStats() : undefined;
    const entryCount = includeVaultStats ? this.secrets.getEntryCount() : undefined;

    return this.masterSession.getStatus(providedToken, {
      accessMode: options?.accessMode,
      allowLanAccess: options?.allowLanAccess,
      extra: {
        ...(hasBillsFile !== undefined ? { hasBillsFile } : {}),
        ...(entryCount !== undefined ? { entryCount } : {}),
        ...(ledgerStats
          ? {
              billsCount: ledgerStats.billsCount,
              billsAllowAiRead: ledgerStats.billsAllowAiRead
            }
          : {})
      }
    });
  }

  initialize(
    input: { masterPassword: string; autoLockMinutes?: number },
    options?: { scope?: VaultSessionScope }
  ): Promise<VaultUnlockResult> {
    return this.masterSession.initialize(input, options);
  }

  unlock(
    masterPassword: string,
    options?: { scope?: VaultSessionScope }
  ): Promise<VaultUnlockResult> {
    return this.masterSession.unlock(masterPassword, options);
  }

  lock(reason = 'manual'): void {
    this.masterSession.lock(reason);
  }

  lockAndZero(reason?: string): void {
    this.masterSession.lockAndZero(reason);
  }

  clearInMemorySecrets(): void {
    this.secrets.clearInMemory();
  }

  clearInMemoryLedger(): void {
    this.ledger.clearInMemory();
  }

  updateSettings(
    token: string | null | undefined,
    input: { autoLockMinutes: number }
  ): Promise<{ autoLockMinutes: number; expiresAt: string }> {
    return this.masterSession.updateSettings(token, input);
  }

  changeMasterPassword(
    token: string | null | undefined,
    input: { currentPassword: string; newPassword: string },
    options?: { scope?: VaultSessionScope }
  ): Promise<VaultUnlockResult> {
    return this.masterSession.changeMasterPassword(token, input, options);
  }

  withUnlockedMasterPassword<T>(fn: (passwordBuf: Buffer) => Promise<T>): Promise<T | null> {
    return this.masterSession.withUnlockedMasterPassword(fn);
  }

  reloadFromDiskIfUnlocked(): Promise<{
    reloaded: boolean;
    lockedDueToMismatch: boolean;
  }> {
    return this.masterSession.reloadFromDiskIfUnlocked();
  }

  // =========================================================================
  // Vault Secrets Store Facade (`core-vault`)
  // =========================================================================

  listEntries(
    token: string | null | undefined,
    filter?: {
      category?: VaultCategory;
      query?: string;
      favoriteOnly?: boolean;
      includeSecrets?: boolean;
    }
  ): Promise<{ entries: VaultEntrySummary[]; expiresAt: string }> {
    return this.secrets.listEntries(token, filter);
  }

  createEntry(
    token: string | null | undefined,
    rawInput: unknown
  ): Promise<{ entry: VaultEntrySummary; expiresAt: string }> {
    return this.secrets.createEntry(token, rawInput);
  }

  updateEntry(
    token: string | null | undefined,
    entryId: string,
    rawPatch: unknown
  ): Promise<{ entry: VaultEntrySummary; expiresAt: string }> {
    return this.secrets.updateEntry(token, entryId, rawPatch);
  }

  deleteEntry(
    token: string | null | undefined,
    entryId: string
  ): Promise<{ deletedId: string; expiresAt: string }> {
    return this.secrets.deleteEntry(token, entryId);
  }

  revealEntry(
    token: string | null | undefined,
    entryId: string
  ): Promise<VaultEntryRevealResult & { expiresAt: string }> {
    return this.secrets.revealEntry(token, entryId);
  }

  exportEncryptedBackup(
    token: string | null | undefined
  ): Promise<VaultBackupResult> {
    return this.secrets.exportEncryptedBackup(token);
  }

  exportPlaintext(
    token: string | null | undefined,
    input: {
      masterPassword: string;
      acknowledgePlaintextRisk: boolean;
      format?: VaultPlaintextExportFormat;
    }
  ): Promise<VaultPlaintextExportResult> {
    return this.secrets.exportPlaintext(token, input);
  }

  restoreEncryptedBackup(
    input: {
      envelope: unknown;
      masterPassword: string;
      overwriteExisting?: boolean;
    },
    options?: { scope?: VaultSessionScope }
  ): Promise<VaultUnlockResult> {
    return this.secrets.restoreEncryptedBackup(input, options);
  }

  // =========================================================================
  // Encrypted Personal Ledger Store Facade (`core-ledger`)
  // =========================================================================

  getBillsOverview(
    token: string | null | undefined,
    filter?: {
      month?: string;
      provider?: VaultBillProvider;
      direction?: VaultBillDirection;
      category?: string;
      query?: string;
      limit?: number;
    }
  ): Promise<VaultBillsOverviewResult> {
    return this.ledger.getBillsOverview(token, filter);
  }

  importBillFiles(
    token: string | null | undefined,
    files: Array<{ filename: string; content: Buffer }>
  ): Promise<VaultBillsImportResult> {
    return this.ledger.importBillFiles(token, files);
  }

  updateBillsAiPolicy(
    token: string | null | undefined,
    allowAiRead: boolean
  ): Promise<{ allowAiRead: boolean; expiresAt: string }> {
    return this.ledger.updateBillsAiPolicy(token, allowAiRead);
  }

  deleteBillImportBatch(
    token: string | null | undefined,
    importId: string
  ): Promise<{
    deletedBatchId: string;
    removedTransactions: number;
    totalTransactions: number;
    expiresAt: string;
  }> {
    return this.ledger.deleteBillImportBatch(token, importId);
  }

  clearAllBills(
    token: string | null | undefined
  ): Promise<{ clearedTransactions: number; expiresAt: string }> {
    return this.ledger.clearAllBills(token);
  }

  getAuthorizedAiBillsContext(
    providedToken: string | null | undefined,
    userQuery?: string
  ): string | null {
    return this.ledger.getAuthorizedAiBillsContext(providedToken, userQuery);
  }
}

export function createVaultSessionManager(
  spaceDir: string,
  options?: Omit<VaultSessionManagerOptions, 'spaceDir'>
): VaultSessionManager {
  return new VaultSessionManager({ spaceDir, ...options });
}
