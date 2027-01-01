import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseBillFileBuffer } from '../../connectors/calendar-bills/bills-parser.js';
import { safeIdSchema } from '../schema/ids.js';
import { resolveSafeChild } from '../schema/paths.js';
import {
  writeVaultFileAtomic,
  type MasterPasswordParticipant,
  type MasterPasswordReencryptPlan,
  type MasterPasswordSession
} from '../vault/master-session.js';
import { VAULT_DIR_NAME, VaultError } from '../vault/types.js';
import { decryptVaultBillsEnvelope, encryptVaultBillsPayload } from './crypto.js';
import {
  VAULT_BILLS_FILE_NAME,
  VaultBillsEncryptedEnvelopeSchema,
  type VaultBillDirection,
  type VaultBillImportBatch,
  type VaultBillProvider,
  type VaultBillTransaction,
  type VaultBillsEncryptedEnvelope,
  type VaultBillsImportResult,
  type VaultBillsMonthlySummary,
  type VaultBillsOverviewResult,
  type VaultBillsPlaintextPayload
} from './types.js';

export function resolveVaultBillsFilePath(spaceDir: string): string {
  return resolveSafeChild(spaceDir, VAULT_DIR_NAME, VAULT_BILLS_FILE_NAME);
}

async function writeEncryptedBillsEnvelopeAtomic(
  spaceDir: string,
  envelope: VaultBillsEncryptedEnvelope
): Promise<void> {
  await writeVaultFileAtomic(
    spaceDir,
    resolveVaultBillsFilePath(spaceDir),
    '.tmp-bills',
    `${JSON.stringify(envelope, null, 2)}\n`
  );
}

async function readEncryptedBillsEnvelopeFromDisk(
  spaceDir: string
): Promise<VaultBillsEncryptedEnvelope | null> {
  const filePath = resolveVaultBillsFilePath(spaceDir);
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new VaultError(
      'CORRUPT_ENVELOPE',
      '本地加密账单文件不是有效的 JSON 密文封装。',
      500
    );
  }

  const checked = VaultBillsEncryptedEnvelopeSchema.safeParse(parsedJson);
  if (!checked.success) {
    throw new VaultError(
      'CORRUPT_ENVELOPE',
      '本地加密账单文件格式校验失败。',
      500,
      { issues: checked.error.issues }
    );
  }
  return checked.data;
}

function createEmptyBillsPayload(): VaultBillsPlaintextPayload {
  return {
    schemaVersion: 1,
    allowAiRead: false,
    imports: [],
    transactions: []
  };
}

function cloneBillsPayload(payload: VaultBillsPlaintextPayload): VaultBillsPlaintextPayload {
  return {
    schemaVersion: 1,
    allowAiRead: Boolean(payload.allowAiRead),
    imports: payload.imports.map((b) => ({ ...b, months: [...b.months] })),
    transactions: payload.transactions.map((tx) => ({ ...tx }))
  };
}

function generateBillImportId(): string {
  const stamp = Date.now().toString(36);
  const rand = crypto.randomBytes(4).toString('hex');
  return `billimp-${stamp}-${rand}`;
}

function billProviderLabel(provider: VaultBillProvider): string {
  if (provider === 'wechat-pay') return '微信支付';
  if (provider === 'alipay') return '支付宝';
  return '个人账单';
}

export function computeBillsAnalytics(transactions: VaultBillTransaction[]): {
  totalExpense: number;
  totalIncome: number;
  net: number;
  months: string[];
  categories: string[];
  providers: VaultBillProvider[];
  monthlySummaries: VaultBillsMonthlySummary[];
  topCategories: Array<{ category: string; amount: number; ratio: number }>;
  topMerchants: Array<{ merchant: string; amount: number; count: number }>;
} {
  let totalExpense = 0;
  let totalIncome = 0;
  const byCategoryAll = new Map<string, number>();
  const merchantTotalsAll = new Map<string, { amount: number; count: number }>();
  const monthBuckets = new Map<string, VaultBillTransaction[]>();
  const categorySet = new Set<string>();
  const providerSet = new Set<VaultBillProvider>();

  for (const tx of transactions) {
    categorySet.add(tx.category);
    providerSet.add(tx.provider);
    const list = monthBuckets.get(tx.month) ?? [];
    list.push(tx);
    monthBuckets.set(tx.month, list);

    if (tx.direction === 'expense') {
      totalExpense += tx.amount;
      byCategoryAll.set(
        tx.category,
        Number(((byCategoryAll.get(tx.category) ?? 0) + tx.amount).toFixed(2))
      );
      const cur = merchantTotalsAll.get(tx.merchant) ?? { amount: 0, count: 0 };
      cur.amount = Number((cur.amount + tx.amount).toFixed(2));
      cur.count += 1;
      merchantTotalsAll.set(tx.merchant, cur);
    } else if (tx.direction === 'income') {
      totalIncome += tx.amount;
    }
  }

  totalExpense = Number(totalExpense.toFixed(2));
  totalIncome = Number(totalIncome.toFixed(2));
  const net = Number((totalIncome - totalExpense).toFixed(2));

  const months = Array.from(monthBuckets.keys()).sort((a, b) => b.localeCompare(a));
  const monthlySummaries: VaultBillsMonthlySummary[] = months.map((month) => {
    const list = monthBuckets.get(month) ?? [];
    let mExpense = 0;
    let mIncome = 0;
    const byCat: Record<string, number> = {};
    const mMerchants = new Map<string, { amount: number; count: number }>();
    for (const tx of list) {
      if (tx.direction === 'expense') {
        mExpense += tx.amount;
        byCat[tx.category] = Number(((byCat[tx.category] ?? 0) + tx.amount).toFixed(2));
        const cur = mMerchants.get(tx.merchant) ?? { amount: 0, count: 0 };
        cur.amount = Number((cur.amount + tx.amount).toFixed(2));
        cur.count += 1;
        mMerchants.set(tx.merchant, cur);
      } else if (tx.direction === 'income') {
        mIncome += tx.amount;
      }
    }
    mExpense = Number(mExpense.toFixed(2));
    mIncome = Number(mIncome.toFixed(2));
    return {
      month,
      totalExpense: mExpense,
      totalIncome: mIncome,
      net: Number((mIncome - mExpense).toFixed(2)),
      transactionCount: list.length,
      byCategory: byCat,
      topMerchants: Array.from(mMerchants.entries())
        .map(([merchant, stats]) => ({ merchant, ...stats }))
        .sort((a, b) => b.amount - a.amount)
        .slice(0, 8)
    };
  });

  const topCategories = Array.from(byCategoryAll.entries())
    .map(([category, amount]) => ({
      category,
      amount,
      ratio: totalExpense > 0 ? Number((amount / totalExpense).toFixed(4)) : 0
    }))
    .sort((a, b) => b.amount - a.amount);

  const topMerchants = Array.from(merchantTotalsAll.entries())
    .map(([merchant, stats]) => ({ merchant, ...stats }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 10);

  return {
    totalExpense,
    totalIncome,
    net,
    months,
    categories: Array.from(categorySet).sort((a, b) => a.localeCompare(b, 'zh-CN')),
    providers: Array.from(providerSet),
    monthlySummaries,
    topCategories,
    topMerchants
  };
}

/**
 * Decoupled encrypted personal ledger store for the `core-ledger` plugin (`bills.enc.json`).
 * Shares master-password lifecycle exclusively through `MasterPasswordSession`.
 * Zero dependency on `VaultSecretsStore` (`vault.enc.json` secret entries).
 */
export class LedgerBillsStore implements MasterPasswordParticipant {
  readonly id = 'core-ledger';
  private readonly session: MasterPasswordSession;
  private billsCreatedAt: string | null = null;
  private billsPayload: VaultBillsPlaintextPayload | null = null;
  private loaded = false;

  constructor(session: MasterPasswordSession) {
    this.session = session;
    this.session.registerParticipant(this);
  }

  private get spaceDir(): string {
    return this.session.spaceDir;
  }

  private wipeInMemory(): void {
    if (this.billsPayload) {
      this.billsPayload.allowAiRead = false;
      this.billsPayload.transactions.length = 0;
      this.billsPayload.imports.length = 0;
      this.billsPayload = null;
    }
    this.billsCreatedAt = null;
    this.loaded = false;
  }

  clearInMemory(): void {
    this.wipeInMemory();
  }

  async hasBillsFile(): Promise<boolean> {
    try {
      const stat = await fs.stat(resolveVaultBillsFilePath(this.spaceDir));
      return stat.isFile();
    } catch {
      return false;
    }
  }

  getStatusStats(): { billsCount: number; billsAllowAiRead: boolean } | undefined {
    if (!this.loaded || !this.billsPayload) return undefined;
    return {
      billsCount: this.billsPayload.transactions.length,
      billsAllowAiRead: Boolean(this.billsPayload.allowAiRead)
    };
  }

  onInitialize(): void {
    this.billsPayload = createEmptyBillsPayload();
    this.billsCreatedAt = null;
    this.loaded = true;
  }

  async onUnlock(passwordBuf: Buffer): Promise<void> {
    const billsEnvelope = await readEncryptedBillsEnvelopeFromDisk(this.spaceDir);
    if (billsEnvelope) {
      const decryptedBills = await decryptVaultBillsEnvelope(billsEnvelope, passwordBuf);
      this.billsPayload = cloneBillsPayload(decryptedBills.payload);
      this.billsCreatedAt = decryptedBills.envelope.createdAt;
    } else {
      this.billsPayload = createEmptyBillsPayload();
      this.billsCreatedAt = null;
    }
    this.loaded = true;
  }

  async onRestoreVerify(passwordBuf: Buffer): Promise<void> {
    const existingBillsEnvelope = await readEncryptedBillsEnvelopeFromDisk(this.spaceDir).catch(
      () => null
    );
    if (existingBillsEnvelope) {
      try {
        const decryptedBills = await decryptVaultBillsEnvelope(existingBillsEnvelope, passwordBuf);
        this.billsPayload = cloneBillsPayload(decryptedBills.payload);
        this.billsCreatedAt = decryptedBills.envelope.createdAt;
        this.loaded = true;
        return;
      } catch {
        // Restored vault backup may have a different master password than pre-existing bills;
        // do not fail vault restore.
      }
    }
    this.billsPayload = createEmptyBillsPayload();
    this.billsCreatedAt = null;
    this.loaded = true;
  }

  onLockAndZero(): void {
    this.wipeInMemory();
  }

  async onReloadFromDisk(passwordBuf: Buffer): Promise<void> {
    const billsEnv = await readEncryptedBillsEnvelopeFromDisk(this.spaceDir);
    if (billsEnv) {
      const decBills = await decryptVaultBillsEnvelope(billsEnv, passwordBuf);
      if (this.loaded) {
        this.billsCreatedAt = decBills.envelope.createdAt;
        this.billsPayload = cloneBillsPayload(decBills.payload);
      }
    }
  }

  async prepareMasterPasswordChange(
    currentPasswordBuf: Buffer,
    newPasswordBuf: Buffer,
    meta: { vaultId: string; nowIso: string }
  ): Promise<MasterPasswordReencryptPlan | null> {
    const existingBillsEnvelope = await readEncryptedBillsEnvelopeFromDisk(this.spaceDir);
    const wasLoaded = this.loaded && Boolean(this.billsPayload);

    let billsCopy: VaultBillsPlaintextPayload;
    if (wasLoaded && this.billsPayload) {
      billsCopy = cloneBillsPayload(this.billsPayload);
    } else if (existingBillsEnvelope) {
      // Preserve encrypted bills on disk even when core-ledger plugin is currently disabled
      const dec = await decryptVaultBillsEnvelope(existingBillsEnvelope, currentPasswordBuf);
      billsCopy = cloneBillsPayload(dec.payload);
    } else {
      return null;
    }

    const shouldPersistBills =
      Boolean(existingBillsEnvelope) ||
      billsCopy.transactions.length > 0 ||
      billsCopy.imports.length > 0 ||
      billsCopy.allowAiRead;
    if (!shouldPersistBills) {
      return null;
    }

    const billsCreatedAt =
      this.billsCreatedAt ?? existingBillsEnvelope?.createdAt ?? meta.nowIso;
    const nextBillsEnvelope = await encryptVaultBillsPayload(billsCopy, newPasswordBuf, {
      vaultId: meta.vaultId,
      createdAt: billsCreatedAt,
      updatedAt: meta.nowIso,
      scryptParams: this.session.scryptParams
    });

    return {
      commit: async () => {
        await writeEncryptedBillsEnvelopeAtomic(this.spaceDir, nextBillsEnvelope);
      },
      rollback: async () => {
        if (existingBillsEnvelope) {
          await writeEncryptedBillsEnvelopeAtomic(this.spaceDir, existingBillsEnvelope);
        } else {
          await fs.rm(resolveVaultBillsFilePath(this.spaceDir), { force: true });
        }
      },
      activateInMemory: () => {
        if (wasLoaded) {
          this.billsPayload = cloneBillsPayload(billsCopy);
          this.billsCreatedAt = billsCreatedAt;
          this.loaded = true;
        } else {
          this.wipeInMemory();
        }
      }
    };
  }

  private async ensureLoaded(): Promise<VaultBillsPlaintextPayload> {
    if (this.loaded && this.billsPayload) {
      return this.billsPayload;
    }
    const material = this.session.getActiveMaterialForStore();
    const billsEnv = await readEncryptedBillsEnvelopeFromDisk(this.spaceDir);
    if (billsEnv) {
      const decBills = await decryptVaultBillsEnvelope(billsEnv, material.passwordBuf);
      this.billsPayload = cloneBillsPayload(decBills.payload);
      this.billsCreatedAt = decBills.envelope.createdAt;
    } else {
      this.billsPayload = createEmptyBillsPayload();
      this.billsCreatedAt = null;
    }
    this.loaded = true;
    return this.billsPayload;
  }

  private async persistCurrentBillsPayload(): Promise<void> {
    if (!this.billsPayload) {
      throw new VaultError('VAULT_LOCKED', '记账本未解锁，无法保存加密账单。', 401);
    }
    const material = this.session.getActiveMaterialForStore();
    const nowIso = new Date(this.session.nowMs()).toISOString();
    const createdAt = this.billsCreatedAt ?? nowIso;
    this.billsCreatedAt = createdAt;

    const envelope = await encryptVaultBillsPayload(this.billsPayload, material.passwordBuf, {
      vaultId: material.vaultId,
      createdAt,
      updatedAt: nowIso,
      scryptParams: this.session.scryptParams
    });
    await writeEncryptedBillsEnvelopeAtomic(this.spaceDir, envelope);
  }

  async getBillsOverview(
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
    return this.session.runSerialized(async () => {
      const auth = this.session.assertAuthorizedSession(token);
      const bills = await this.ensureLoaded();
      const allTransactions = bills.transactions;
      const allAnalytics = computeBillsAnalytics(allTransactions);

      const needle = filter?.query?.trim().toLowerCase() ?? '';
      const filtered = allTransactions.filter((tx) => {
        if (filter?.month && filter.month !== 'all' && tx.month !== filter.month) {
          return false;
        }
        if (filter?.provider && tx.provider !== filter.provider) {
          return false;
        }
        if (filter?.direction && tx.direction !== filter.direction) {
          return false;
        }
        if (filter?.category && filter.category !== 'all' && tx.category !== filter.category) {
          return false;
        }
        if (needle) {
          const haystack = [
            tx.merchant,
            tx.item,
            tx.category,
            tx.paymentMethod ?? '',
            tx.note ?? '',
            tx.month,
            billProviderLabel(tx.provider)
          ]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(needle)) {
            return false;
          }
        }
        return true;
      });

      const filteredAnalytics = computeBillsAnalytics(filtered);
      const sorted = [...filtered].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
      const limit = Math.max(1, Math.min(filter?.limit ?? 300, 2000));

      return {
        allowAiRead: Boolean(bills.allowAiRead),
        totalTransactions: allTransactions.length,
        filteredTotal: sorted.length,
        totalExpense: filteredAnalytics.totalExpense,
        totalIncome: filteredAnalytics.totalIncome,
        net: filteredAnalytics.net,
        months: allAnalytics.months,
        categories: allAnalytics.categories,
        providers: allAnalytics.providers,
        monthlySummaries: allAnalytics.monthlySummaries,
        topCategories: filteredAnalytics.topCategories,
        topMerchants: filteredAnalytics.topMerchants,
        imports: [...bills.imports].sort((a, b) => b.importedAt.localeCompare(a.importedAt)),
        transactions: sorted.slice(0, limit),
        expiresAt: auth.expiresAt
      };
    });
  }

  async importBillFiles(
    token: string | null | undefined,
    files: Array<{ filename: string; content: Buffer }>
  ): Promise<VaultBillsImportResult> {
    return this.session.runSerialized(async () => {
      const auth = this.session.assertAuthorizedSession(token);
      if (!Array.isArray(files) || files.length === 0) {
        throw new VaultError('VALIDATION_ERROR', '请选择至少一个账单文件（支持 .xlsx 或 .csv）。', 400);
      }

      const bills = await this.ensureLoaded();
      const existingIds = new Set(bills.transactions.map((t) => t.id));
      const nowIso = new Date(this.session.nowMs()).toISOString();
      const createdBatches: VaultBillImportBatch[] = [];
      const newlyAddedTransactions: VaultBillTransaction[] = [];
      let totalAdded = 0;
      let totalSkipped = 0;
      let totalParsed = 0;

      for (const file of files) {
        const safeFilename = path.basename(file.filename || 'bill.xlsx');
        const ext = path.extname(safeFilename).toLowerCase();

        if (ext === '.zip') {
          throw new VaultError(
            'VALIDATION_ERROR',
            `检测到压缩包「${safeFilename}」：请先用微信/支付宝发来的解压密码在本机解压，再上传里面的 .xlsx 或 .csv 账单文件。`,
            400
          );
        }
        if (ext === '.xls') {
          throw new VaultError(
            'VALIDATION_ERROR',
            `暂不支持旧版 .xls 二进制格式（「${safeFilename}」），请在 Excel 或 Numbers 中另存为 .xlsx 或 .csv 后上传。`,
            400
          );
        }
        if (ext !== '.xlsx' && ext !== '.csv') {
          throw new VaultError(
            'VALIDATION_ERROR',
            `不支持的账单文件格式「${safeFilename}」，请上传微信支付 .xlsx / .csv 或支付宝 .csv 账单文件。`,
            400
          );
        }

        const parsed = parseBillFileBuffer(safeFilename, file.content, {
          emitPerTransaction: false
        });
        if (parsed.transactions.length === 0) {
          throw new VaultError(
            'VALIDATION_ERROR',
            `未在「${safeFilename}」中识别到有效的账单交易记录。请确认导出时选择「用于个人对账」，且文件包含“交易时间”“金额”等表头。`,
            400
          );
        }

        const importId = generateBillImportId();
        let batchAdded = 0;
        let batchSkipped = 0;
        let batchExpense = 0;
        let batchIncome = 0;
        const batchMonths = new Set<string>();

        for (const tx of parsed.transactions) {
          totalParsed += 1;
          batchMonths.add(tx.month);
          if (tx.direction === 'expense') batchExpense += tx.amount;
          else if (tx.direction === 'income') batchIncome += tx.amount;

          const uniqueId = `${tx.provider}:${tx.id}`.slice(0, 160);
          if (existingIds.has(uniqueId)) {
            batchSkipped += 1;
            totalSkipped += 1;
            continue;
          }
          existingIds.add(uniqueId);
          batchAdded += 1;
          totalAdded += 1;
          newlyAddedTransactions.push({
            id: uniqueId,
            provider: tx.provider,
            occurredAt: tx.occurredAt,
            month: tx.month,
            merchant: tx.merchant.slice(0, 200),
            item: tx.item.slice(0, 400),
            category: tx.category.slice(0, 120),
            direction: tx.direction,
            amount: tx.amount,
            ...(tx.paymentMethod ? { paymentMethod: tx.paymentMethod.slice(0, 120) } : {}),
            ...(tx.status ? { status: tx.status.slice(0, 120) } : {}),
            ...(tx.note ? { note: tx.note.slice(0, 500) } : {}),
            sourceFile: safeFilename.slice(0, 260),
            importId
          });
        }

        createdBatches.push({
          id: importId,
          filename: safeFilename.slice(0, 260),
          provider: parsed.provider,
          importedAt: nowIso,
          transactionCount: parsed.transactions.length,
          addedCount: batchAdded,
          skippedDuplicateCount: batchSkipped,
          months: Array.from(batchMonths).sort(),
          totalExpense: Number(batchExpense.toFixed(2)),
          totalIncome: Number(batchIncome.toFixed(2))
        });
      }

      if (totalParsed === 0) {
        throw new VaultError('VALIDATION_ERROR', '未识别到任何有效账单交易记录。', 400);
      }

      const prevImports = [...bills.imports];
      const prevTransactions = [...bills.transactions];
      bills.imports.push(...createdBatches);
      bills.transactions.push(...newlyAddedTransactions);

      try {
        await this.persistCurrentBillsPayload();
      } catch (err) {
        bills.imports = prevImports;
        bills.transactions = prevTransactions;
        throw err;
      }

      const providersSummary = Array.from(
        new Set(createdBatches.map((b) => billProviderLabel(b.provider)))
      ).join(' / ');
      const monthsSummary = Array.from(
        new Set(createdBatches.flatMap((b) => b.months))
      ).sort();
      const summary =
        totalAdded > 0
          ? `已使用统一主密码加密导入${providersSummary}账单：新增 ${totalAdded} 笔${totalSkipped > 0 ? `（自动去重跳过 ${totalSkipped} 笔）` : ''}${monthsSummary.length > 0 ? `，覆盖 ${monthsSummary.join('、')}` : ''}。`
          : `账单已全部存在，本次自动去重跳过 ${totalSkipped} 笔重复交易。`;

      return {
        batches: createdBatches,
        addedCount: totalAdded,
        skippedDuplicateCount: totalSkipped,
        totalTransactions: bills.transactions.length,
        allowAiRead: Boolean(bills.allowAiRead),
        summary,
        expiresAt: auth.expiresAt
      };
    });
  }

  async updateBillsAiPolicy(
    token: string | null | undefined,
    allowAiRead: boolean
  ): Promise<{ allowAiRead: boolean; expiresAt: string }> {
    return this.session.runSerialized(async () => {
      const auth = this.session.assertAuthorizedSession(token);
      const bills = await this.ensureLoaded();
      const prev = bills.allowAiRead;
      bills.allowAiRead = Boolean(allowAiRead);
      try {
        await this.persistCurrentBillsPayload();
      } catch (err) {
        bills.allowAiRead = prev;
        throw err;
      }
      return {
        allowAiRead: bills.allowAiRead,
        expiresAt: auth.expiresAt
      };
    });
  }

  async deleteBillImportBatch(
    token: string | null | undefined,
    importId: string
  ): Promise<{
    deletedBatchId: string;
    removedTransactions: number;
    totalTransactions: number;
    expiresAt: string;
  }> {
    return this.session.runSerialized(async () => {
      const auth = this.session.assertAuthorizedSession(token);
      const validId = safeIdSchema.safeParse(importId);
      if (!validId.success) {
        throw new VaultError('VALIDATION_ERROR', '无效的导入批次 ID。', 400);
      }
      const bills = await this.ensureLoaded();
      const idx = bills.imports.findIndex((b) => b.id === validId.data);
      if (idx === -1) {
        throw new VaultError('ENTRY_NOT_FOUND', '未找到对应的账单导入批次。', 404);
      }

      const prevImports = [...bills.imports];
      const prevTransactions = [...bills.transactions];
      bills.imports.splice(idx, 1);
      const nextTransactions = bills.transactions.filter(
        (tx) => tx.importId !== validId.data
      );
      const removedTransactions = prevTransactions.length - nextTransactions.length;
      bills.transactions = nextTransactions;

      try {
        await this.persistCurrentBillsPayload();
      } catch (err) {
        bills.imports = prevImports;
        bills.transactions = prevTransactions;
        throw err;
      }

      return {
        deletedBatchId: validId.data,
        removedTransactions,
        totalTransactions: bills.transactions.length,
        expiresAt: auth.expiresAt
      };
    });
  }

  async clearAllBills(
    token: string | null | undefined
  ): Promise<{ clearedTransactions: number; expiresAt: string }> {
    return this.session.runSerialized(async () => {
      const auth = this.session.assertAuthorizedSession(token);
      const bills = await this.ensureLoaded();
      const prevImports = [...bills.imports];
      const prevTransactions = [...bills.transactions];
      const clearedTransactions = prevTransactions.length;
      bills.imports = [];
      bills.transactions = [];

      try {
        await this.persistCurrentBillsPayload();
      } catch (err) {
        bills.imports = prevImports;
        bills.transactions = prevTransactions;
        throw err;
      }

      return {
        clearedTransactions,
        expiresAt: auth.expiresAt
      };
    });
  }

  /**
   * Builds an in-memory-only financial context snippet for AI chat strictly when:
   * 1. The shared master-password session is unlocked in RAM and the caller presents a valid token, AND
   * 2. The ledger store is loaded in RAM (cleared immediately when `core-ledger` is disabled/locked), AND
   * 3. The user explicitly enabled `allowAiRead === true`, AND
   * 4. There is at least 1 encrypted transaction loaded.
   *
   * NEVER reads or touches Vault secret entries.
   */
  getAuthorizedAiBillsContext(
    providedToken: string | null | undefined,
    userQuery?: string
  ): string | null {
    this.session.checkAndExpireSessionIfNeeded();
    if (!this.session.isSessionActive() || !providedToken) {
      return null;
    }
    if (!this.session.findMatchingSessionScope(providedToken)) {
      return null;
    }
    if (!this.loaded || !this.billsPayload) {
      return null;
    }
    const bills = this.billsPayload;
    if (!bills.allowAiRead || bills.transactions.length === 0) {
      return null;
    }

    const analytics = computeBillsAnalytics(bills.transactions);
    const lines: string[] = [
      '## 已授权只读的本机加密个人账单上下文（仅本次对话内存可用）',
      '注意：以下个人收支账单由用户主动解锁并开启了「允许 AI 读取已解锁账单」授权。仅用于回答用户的消费统计、对账或预算问题，禁止将账单原文写入知识库或持久化文件。',
      '',
      `总计：${bills.transactions.length} 笔有效流水 | 覆盖月份：${analytics.months.join('、')} | 累计支出：¥${analytics.totalExpense.toFixed(2)} | 累计收入：¥${analytics.totalIncome.toFixed(2)} | 净结余：${analytics.net >= 0 ? '+' : ''}¥${analytics.net.toFixed(2)}`,
      ''
    ];

    lines.push('### 月度汇总');
    for (const m of analytics.monthlySummaries.slice(0, 24)) {
      const catTop = Object.entries(m.byCategory)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 6)
        .map(([c, a]) => `${c} ¥${a.toFixed(2)}`)
        .join('；');
      const merchTop = m.topMerchants
        .slice(0, 5)
        .map((x) => `${x.merchant} ¥${x.amount.toFixed(2)}(${x.count}笔)`)
        .join('、');
      lines.push(
        `- **${m.month}**：支出 ¥${m.totalExpense.toFixed(2)}，收入 ¥${m.totalIncome.toFixed(2)}，净结余 ${m.net >= 0 ? '+' : ''}¥${m.net.toFixed(2)}（${m.transactionCount} 笔）`
      );
      if (catTop) lines.push(`  - 主要分类：${catTop}`);
      if (merchTop) lines.push(`  - 高额商户：${merchTop}`);
    }

    const rawQuery = (userQuery ?? '').trim().toLowerCase();
    const tokens = Array.from(
      new Set(
        rawQuery
          .split(/[\s,，。！？!?、：:；;()（）"'“”]+/)
          .map((t) => t.trim())
          .filter((t) => t.length >= 2)
      )
    );
    const monthMatches = rawQuery.match(/\b20\d{2}[-/年]?(0?[1-9]|1[0-2])\b/g) ?? [];
    const normalizedMonthTargets = monthMatches.map((m) => {
      const digits = m.replace(/[^\d]/g, '');
      return `${digits.slice(0, 4)}-${digits.slice(4).padStart(2, '0')}`;
    });

    const sortedAll = [...bills.transactions].sort((a, b) =>
      b.occurredAt.localeCompare(a.occurredAt)
    );

    const scored = sortedAll.map((tx) => {
      let score = 0;
      if (normalizedMonthTargets.includes(tx.month)) score += 6;
      if (tokens.length > 0) {
        const hay = `${tx.merchant} ${tx.item} ${tx.category} ${tx.paymentMethod ?? ''} ${tx.note ?? ''} ${billProviderLabel(tx.provider)}`.toLowerCase();
        for (const tok of tokens) {
          if (hay.includes(tok)) score += 4;
        }
      }
      return { tx, score };
    });

    const matched = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
    const selectedTxs =
      matched.length > 0 ? matched.slice(0, 50).map((s) => s.tx) : sortedAll.slice(0, 30);

    lines.push('');
    lines.push(
      matched.length > 0
        ? `### 与当前问题相关的交易明细（前 ${selectedTxs.length} 笔）`
        : `### 最近交易明细（最新 ${selectedTxs.length} 笔）`
    );
    for (const tx of selectedTxs) {
      const dir = tx.direction === 'expense' ? '支出' : tx.direction === 'income' ? '收入' : '中性';
      lines.push(
        `- ${tx.occurredAt.slice(0, 16).replace('T', ' ')} | ${billProviderLabel(tx.provider)} | ${dir} ¥${tx.amount.toFixed(2)} | ${tx.category} | ${tx.merchant} | ${tx.item}${tx.note ? `（备注：${tx.note}）` : ''}`
      );
    }

    return lines.join('\n');
  }
}
