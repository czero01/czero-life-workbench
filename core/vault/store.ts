import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseBillFileBuffer } from '../../connectors/calendar-bills/bills-parser.js';
import { safeIdSchema } from '../schema/ids.js';
import { resolveSafeChild } from '../schema/paths.js';
import {
  decryptVaultBillsEnvelope,
  decryptVaultEnvelope,
  encryptVaultBillsPayload,
  encryptVaultPayload,
  generateSessionToken,
  generateVaultId,
  maskVaultSecret,
  timingSafeTokenEqual,
  zeroBuffer,
  type ScryptCostParams
} from './crypto.js';
import {
  DEFAULT_AUTO_LOCK_MINUTES,
  MAX_UNLOCK_FAILURES,
  UNLOCK_LOCKOUT_MS,
  VAULT_ACCESS_POLICY_FILE_NAME,
  VAULT_BILLS_FILE_NAME,
  VAULT_DIR_MODE,
  VAULT_DIR_NAME,
  VAULT_FILE_MODE,
  VAULT_FILE_NAME,
  VaultAutoLockMinutesSchema,
  VaultBillsEncryptedEnvelopeSchema,
  VaultEncryptedEnvelopeSchema,
  VaultEntryCreateInputSchema,
  VaultEntryPatchInputSchema,
  VaultError,
  VaultLanAccessPolicySchema,
  VaultMasterPasswordSchema,
  VaultPlaintextExportFormatSchema,
  type VaultBackupResult,
  type VaultBillDirection,
  type VaultBillImportBatch,
  type VaultBillProvider,
  type VaultBillTransaction,
  type VaultBillsEncryptedEnvelope,
  type VaultBillsImportResult,
  type VaultBillsMonthlySummary,
  type VaultBillsOverviewResult,
  type VaultBillsPlaintextPayload,
  type VaultCategory,
  type VaultEncryptedEnvelope,
  type VaultEntry,
  type VaultEntryRevealResult,
  type VaultEntrySummary,
  type VaultLanAccessPolicy,
  type VaultPlaintextExportFormat,
  type VaultPlaintextExportResult,
  type VaultPlaintextPayload,
  type VaultSessionScope,
  type VaultStatusSnapshot,
  type VaultUnlockResult
} from './types.js';

export function resolveVaultDir(spaceDir: string): string {
  return resolveSafeChild(spaceDir, VAULT_DIR_NAME);
}

export function resolveVaultFilePath(spaceDir: string): string {
  return resolveSafeChild(spaceDir, VAULT_DIR_NAME, VAULT_FILE_NAME);
}

export function resolveVaultBillsFilePath(spaceDir: string): string {
  return resolveSafeChild(spaceDir, VAULT_DIR_NAME, VAULT_BILLS_FILE_NAME);
}

export function resolveVaultAccessPolicyPath(spaceDir: string): string {
  return resolveSafeChild(spaceDir, VAULT_DIR_NAME, VAULT_ACCESS_POLICY_FILE_NAME);
}

async function readLanAccessPolicyFromDisk(spaceDir: string): Promise<VaultLanAccessPolicy> {
  const filePath = resolveVaultAccessPolicyPath(spaceDir);
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = VaultLanAccessPolicySchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      return parsed.data;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      // Fall back to safe default if unreadable
    }
  }
  return { allowLanAccess: true };
}

async function writeLanAccessPolicyAtomic(
  spaceDir: string,
  policy: VaultLanAccessPolicy
): Promise<void> {
  const dir = await ensureVaultDir(spaceDir);
  const targetPath = resolveVaultAccessPolicyPath(spaceDir);
  const tmpName = `.tmp-policy-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(dir, tmpName);
  const serialized = `${JSON.stringify(policy, null, 2)}\n`;
  try {
    await fs.writeFile(tmpPath, serialized, {
      encoding: 'utf-8',
      mode: VAULT_FILE_MODE
    });
    try {
      await fs.chmod(tmpPath, VAULT_FILE_MODE);
    } catch {
      // Ignore on non-POSIX filesystems
    }
    await fs.rename(tmpPath, targetPath);
    try {
      await fs.chmod(targetPath, VAULT_FILE_MODE);
    } catch {
      // Ignore on non-POSIX filesystems
    }
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

async function ensureVaultDir(spaceDir: string): Promise<string> {
  const dir = resolveVaultDir(spaceDir);
  await fs.mkdir(dir, { recursive: true, mode: VAULT_DIR_MODE });
  try {
    await fs.chmod(dir, VAULT_DIR_MODE);
  } catch {
    // Windows filesystems may ignore POSIX chmod bits
  }
  return dir;
}

async function writeEncryptedEnvelopeAtomic(
  spaceDir: string,
  envelope: VaultEncryptedEnvelope
): Promise<void> {
  const dir = await ensureVaultDir(spaceDir);
  const targetPath = resolveVaultFilePath(spaceDir);
  const tmpName = `.tmp-vault-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(dir, tmpName);
  const serialized = `${JSON.stringify(envelope, null, 2)}\n`;

  try {
    await fs.writeFile(tmpPath, serialized, {
      encoding: 'utf-8',
      mode: VAULT_FILE_MODE
    });
    try {
      await fs.chmod(tmpPath, VAULT_FILE_MODE);
    } catch {
      // Ignore on non-POSIX filesystems
    }
    await fs.rename(tmpPath, targetPath);
    try {
      await fs.chmod(targetPath, VAULT_FILE_MODE);
    } catch {
      // Ignore on non-POSIX filesystems
    }
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

async function readEncryptedEnvelopeFromDisk(
  spaceDir: string
): Promise<VaultEncryptedEnvelope | null> {
  const filePath = resolveVaultFilePath(spaceDir);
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
      '本地密钥库文件不是有效的 JSON 密文封装。',
      500
    );
  }

  const checked = VaultEncryptedEnvelopeSchema.safeParse(parsedJson);
  if (!checked.success) {
    throw new VaultError(
      'CORRUPT_ENVELOPE',
      '本地密钥库文件格式校验失败。',
      500,
      { issues: checked.error.issues }
    );
  }
  return checked.data;
}

async function writeEncryptedBillsEnvelopeAtomic(
  spaceDir: string,
  envelope: VaultBillsEncryptedEnvelope
): Promise<void> {
  const dir = await ensureVaultDir(spaceDir);
  const targetPath = resolveVaultBillsFilePath(spaceDir);
  const tmpName = `.tmp-bills-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(dir, tmpName);
  const serialized = `${JSON.stringify(envelope, null, 2)}\n`;

  try {
    await fs.writeFile(tmpPath, serialized, {
      encoding: 'utf-8',
      mode: VAULT_FILE_MODE
    });
    try {
      await fs.chmod(tmpPath, VAULT_FILE_MODE);
    } catch {
      // Ignore on non-POSIX filesystems
    }
    await fs.rename(tmpPath, targetPath);
    try {
      await fs.chmod(targetPath, VAULT_FILE_MODE);
    } catch {
      // Ignore on non-POSIX filesystems
    }
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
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

function computeBillsAnalytics(transactions: VaultBillTransaction[]): {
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

function toEntrySummary(entry: VaultEntry): VaultEntrySummary {
  return {
    id: entry.id,
    title: entry.title,
    category: entry.category,
    ...(entry.username ? { username: entry.username } : {}),
    ...(entry.serviceUrl ? { serviceUrl: entry.serviceUrl } : {}),
    tags: [...entry.tags],
    favorite: Boolean(entry.favorite),
    hasNotes: Boolean(entry.notes && entry.notes.trim().length > 0),
    maskedPreview: maskVaultSecret(entry.secretValue),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt
  };
}

function generateEntryId(): string {
  const stamp = Date.now().toString(36);
  const rand = crypto.randomBytes(4).toString('hex');
  return `sec-${stamp}-${rand}`;
}

function formatTimestampCompact(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join('');
}

function formatBackupFilename(date: Date): string {
  return `czero-vault-backup-${formatTimestampCompact(date)}.vault.enc.json`;
}

function formatPlaintextExportFilename(
  date: Date,
  format: VaultPlaintextExportFormat
): string {
  return `czero-vault-plaintext-${formatTimestampCompact(date)}.vault.plain.${format}`;
}

const PLAINTEXT_CATEGORY_LABELS: Record<VaultCategory, string> = {
  'api-key': 'API Key',
  password: '账号密码',
  token: 'Token / 令牌',
  'ssh-cert': 'SSH / 证书',
  'recovery-note': '恢复备忘'
};

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function serializePlaintextEntries(
  entries: readonly VaultEntry[],
  format: VaultPlaintextExportFormat,
  exportedAt: string
): { mimeType: string; content: string } {
  if (format === 'json') {
    const doc = {
      warning:
        'HIGH RISK SENSITIVE PLAINTEXT EXPORT — Contains unencrypted secrets. Do NOT upload to cloud drives, share, or store in AI-accessible directories. Delete permanently after use.',
      format: 'czero-vault-plaintext-v1',
      exportedAt,
      entryCount: entries.length,
      entries: entries.map((e) => ({
        id: e.id,
        title: e.title,
        category: e.category,
        ...(e.username ? { username: e.username } : {}),
        secretValue: e.secretValue,
        ...(e.serviceUrl ? { serviceUrl: e.serviceUrl } : {}),
        tags: [...e.tags],
        favorite: Boolean(e.favorite),
        ...(e.notes ? { notes: e.notes } : {}),
        createdAt: e.createdAt,
        updatedAt: e.updatedAt
      }))
    };
    return {
      mimeType: 'application/json;charset=utf-8',
      content: `${JSON.stringify(doc, null, 2)}\n`
    };
  }

  if (format === 'csv') {
    const header = [
      'id',
      'title',
      'category',
      'username',
      'secretValue',
      'serviceUrl',
      'tags',
      'favorite',
      'notes',
      'createdAt',
      'updatedAt'
    ];
    const rows = entries.map((e) =>
      [
        e.id,
        e.title,
        e.category,
        e.username ?? '',
        e.secretValue,
        e.serviceUrl ?? '',
        e.tags.join('; '),
        e.favorite ? 'true' : 'false',
        e.notes ?? '',
        e.createdAt,
        e.updatedAt
      ]
        .map(escapeCsvCell)
        .join(',')
    );
    return {
      mimeType: 'text/csv;charset=utf-8',
      // UTF-8 BOM ensures Excel / Numbers displays Chinese columns cleanly
      content: `\uFEFF${[header.join(','), ...rows].join('\r\n')}\r\n`
    };
  }

  const lines: string[] = [
    '========================================================================',
    '[高危敏感文件] C-Zero 本地密钥库明文导出（未加密）',
    `导出时间：${exportedAt}`,
    `条目总数：${entries.length}`,
    '警告：本文件包含未加密的账号密码、API Key、Token 与私钥明文。',
    '      严禁放入云盘同步目录、my-space/ 或任何 AI 可访问目录。',
    '      使用或离线抄录完成后，请立即彻底删除并清空废纸篓！',
    '========================================================================',
    ''
  ];

  if (entries.length === 0) {
    lines.push('（当前密钥库暂无条目）');
  } else {
    entries.forEach((e, index) => {
      lines.push(`--- [${index + 1}/${entries.length}] ${e.title} ---`);
      lines.push(`分类：${PLAINTEXT_CATEGORY_LABELS[e.category] ?? e.category} (${e.category})`);
      if (e.username) lines.push(`账号 / 标识：${e.username}`);
      if (e.secretValue.includes('\n')) {
        lines.push('密钥 / 密码明文：');
        lines.push(e.secretValue);
      } else {
        lines.push(`密钥 / 密码明文：${e.secretValue}`);
      }
      if (e.serviceUrl) lines.push(`服务地址：${e.serviceUrl}`);
      if (e.tags.length > 0) lines.push(`标签：${e.tags.join(', ')}`);
      if (e.favorite) lines.push('常用标记：是');
      if (e.notes) {
        lines.push('私密备注：');
        lines.push(e.notes);
      }
      lines.push(`更新时间：${e.updatedAt}`);
      lines.push('');
    });
  }

  return {
    mimeType: 'text/plain;charset=utf-8',
    content: `${lines.join('\n')}\n`
  };
}

export interface VaultSessionManagerOptions {
  spaceDir: string;
  now?: () => number;
  scryptParams?: Partial<ScryptCostParams>;
}

/**
 * Local-only encrypted Vault session & storage manager.
 *
 * Security invariants:
 * - Zero plaintext secrets or master passwords ever touch disk.
 * - Every write derives a fresh AES-256-GCM key via scrypt with a fresh 32-byte salt and 12-byte IV.
 * - Unlocked key material lives exclusively in process RAM with sliding auto-lock TTL & explicit zeroing.
 * - Completely isolated from MCP tools, KB indexer, connectors, snapshots, watcher, and LAN clients.
 */
export class VaultSessionManager {
  readonly spaceDir: string;
  private readonly nowFn: () => number;
  private readonly scryptParams?: Partial<ScryptCostParams>;

  private opTail: Promise<void> = Promise.resolve();
  private sessions = new Map<string, VaultSessionScope>();
  private passwordBuf: Buffer | null = null;
  private vaultId: string | null = null;
  private createdAt: string | null = null;
  private payload: VaultPlaintextPayload | null = null;
  private billsCreatedAt: string | null = null;
  private billsPayload: VaultBillsPlaintextPayload | null = null;
  private expiresAtMs: number | null = null;
  private lockTimer: NodeJS.Timeout | null = null;
  private lastLockedReason: string | undefined;
  private failedUnlockAttempts = 0;
  private lockoutUntilMs = 0;

  constructor(options: VaultSessionManagerOptions) {
    this.spaceDir = path.resolve(options.spaceDir);
    this.nowFn = options.now ?? (() => Date.now());
    this.scryptParams = options.scryptParams;
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.opTail;
    let release!: () => void;
    this.opTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(async () => {
      try {
        return await fn();
      } finally {
        release();
      }
    });
  }

  private nowMs(): number {
    return this.nowFn();
  }

  private checkAndExpireSessionIfNeeded(): void {
    if (this.expiresAtMs !== null && this.nowMs() >= this.expiresAtMs) {
      this.lockAndZero('timeout');
    }
  }

  private scheduleAutoLock(autoLockMinutes: number): string {
    if (this.lockTimer) {
      clearTimeout(this.lockTimer);
      this.lockTimer = null;
    }
    const ttlMs = autoLockMinutes * 60_000;
    const nextExpiry = this.nowMs() + ttlMs;
    this.expiresAtMs = nextExpiry;

    this.lockTimer = setTimeout(() => {
      this.lockAndZero('timeout');
    }, ttlMs);
    this.lockTimer.unref?.();

    return new Date(nextExpiry).toISOString();
  }

  private findMatchingSessionScope(
    providedToken: string | null | undefined
  ): VaultSessionScope | null {
    if (!providedToken) return null;
    for (const [candidate, scope] of this.sessions.entries()) {
      if (timingSafeTokenEqual(providedToken, candidate)) {
        return scope;
      }
    }
    return null;
  }

  private isSessionActive(): boolean {
    this.checkAndExpireSessionIfNeeded();
    return Boolean(
      this.sessions.size > 0 &&
        this.passwordBuf &&
        this.payload &&
        this.vaultId &&
        this.expiresAtMs !== null
    );
  }

  private assertAuthorizedSession(providedToken: string | null | undefined): void {
    this.checkAndExpireSessionIfNeeded();
    if (!this.isSessionActive()) {
      throw new VaultError(
        'VAULT_LOCKED',
        '密钥库当前处于锁定状态，请先输入主密码解锁。',
        401
      );
    }
    if (!this.findMatchingSessionScope(providedToken)) {
      throw new VaultError(
        'INVALID_SESSION',
        '密钥库会话令牌无效或已过期，请重新解锁。',
        401
      );
    }
    // Sliding TTL refresh on every authorized interaction
    this.scheduleAutoLock(
      this.payload?.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES
    );
  }

  private async persistCurrentPayload(): Promise<void> {
    if (!this.passwordBuf || !this.payload || !this.vaultId) {
      throw new VaultError('VAULT_LOCKED', '密钥库未解锁，无法保存更改。', 401);
    }
    const nowIso = new Date(this.nowMs()).toISOString();
    const createdAt = this.createdAt ?? nowIso;
    this.createdAt = createdAt;

    const envelope = await encryptVaultPayload(this.payload, this.passwordBuf, {
      vaultId: this.vaultId,
      createdAt,
      updatedAt: nowIso,
      scryptParams: this.scryptParams
    });
    await writeEncryptedEnvelopeAtomic(this.spaceDir, envelope);
  }

  private async persistCurrentBillsPayload(): Promise<void> {
    if (!this.passwordBuf || !this.billsPayload || !this.vaultId) {
      throw new VaultError('VAULT_LOCKED', '密钥库未解锁，无法保存加密账单。', 401);
    }
    const nowIso = new Date(this.nowMs()).toISOString();
    const createdAt = this.billsCreatedAt ?? nowIso;
    this.billsCreatedAt = createdAt;

    const envelope = await encryptVaultBillsPayload(this.billsPayload, this.passwordBuf, {
      vaultId: this.vaultId,
      createdAt,
      updatedAt: nowIso,
      scryptParams: this.scryptParams
    });
    await writeEncryptedBillsEnvelopeAtomic(this.spaceDir, envelope);
  }

  private activateSession(params: {
    passwordBuf: Buffer;
    vaultId: string;
    createdAt: string;
    payload: VaultPlaintextPayload;
    billsPayload?: VaultBillsPlaintextPayload;
    billsCreatedAt?: string | null;
    scope?: VaultSessionScope;
    preserveExistingSessions?: boolean;
  }): VaultUnlockResult {
    const scope: VaultSessionScope = params.scope ?? 'loopback';

    if (params.preserveExistingSessions && this.isSessionActive()) {
      // Multi-device unlock: keep existing unlocked devices active and issue a fresh token for this device
      zeroBuffer(params.passwordBuf);
      const token = generateSessionToken();
      this.sessions.set(token, scope);
      this.lastLockedReason = undefined;
      this.failedUnlockAttempts = 0;
      this.lockoutUntilMs = 0;
      const expiresAt = this.scheduleAutoLock(
        this.payload?.autoLockMinutes ?? params.payload.autoLockMinutes
      );
      return {
        sessionToken: token,
        expiresAt,
        autoLockMinutes: this.payload?.autoLockMinutes ?? params.payload.autoLockMinutes,
        entryCount: this.payload?.entries.length ?? params.payload.entries.length
      };
    }

    // Zero any previous key material before replacing
    this.lockAndZero();

    const token = generateSessionToken();
    this.sessions.set(token, scope);
    this.passwordBuf = params.passwordBuf;
    this.vaultId = params.vaultId;
    this.createdAt = params.createdAt;
    this.payload = {
      schemaVersion: 1,
      autoLockMinutes: params.payload.autoLockMinutes,
      entries: params.payload.entries.map((e) => ({ ...e, tags: [...e.tags] }))
    };
    this.billsPayload = params.billsPayload
      ? cloneBillsPayload(params.billsPayload)
      : createEmptyBillsPayload();
    this.billsCreatedAt = params.billsCreatedAt ?? null;
    this.lastLockedReason = undefined;
    this.failedUnlockAttempts = 0;
    this.lockoutUntilMs = 0;

    const expiresAt = this.scheduleAutoLock(this.payload.autoLockMinutes);

    return {
      sessionToken: token,
      expiresAt,
      autoLockMinutes: this.payload.autoLockMinutes,
      entryCount: this.payload.entries.length
    };
  }

  async getLanAccessPolicy(): Promise<VaultLanAccessPolicy> {
    return readLanAccessPolicyFromDisk(this.spaceDir);
  }

  async setLanAccessPolicy(allowLanAccess: boolean): Promise<VaultLanAccessPolicy> {
    return this.runSerialized(async () => {
      const nextPolicy: VaultLanAccessPolicy = {
        allowLanAccess: Boolean(allowLanAccess),
        updatedAt: new Date(this.nowMs()).toISOString()
      };
      await writeLanAccessPolicyAtomic(this.spaceDir, nextPolicy);
      if (!nextPolicy.allowLanAccess) {
        let removedAny = false;
        for (const [token, scope] of Array.from(this.sessions.entries())) {
          if (scope === 'lan') {
            this.sessions.delete(token);
            removedAny = true;
          }
        }
        if (removedAny && this.sessions.size === 0) {
          this.lockAndZero('lan_disabled');
        }
      }
      return nextPolicy;
    });
  }

  async isInitialized(): Promise<boolean> {
    try {
      const stat = await fs.stat(resolveVaultFilePath(this.spaceDir));
      return stat.isFile();
    } catch {
      return false;
    }
  }

  async getStatus(
    providedToken?: string | null,
    options?: { accessMode?: VaultSessionScope; allowLanAccess?: boolean }
  ): Promise<VaultStatusSnapshot> {
    this.checkAndExpireSessionIfNeeded();
    const initialized = await this.isInitialized();
    const allowLanAccess =
      options?.allowLanAccess !== undefined
        ? options.allowLanAccess
        : (await this.getLanAccessPolicy()).allowLanAccess;
    const unlocked = this.isSessionActive();
    const tokenMatches =
      unlocked && Boolean(this.findMatchingSessionScope(providedToken));

    const remainingSeconds =
      unlocked && this.expiresAtMs !== null
        ? Math.max(0, Math.ceil((this.expiresAtMs - this.nowMs()) / 1000))
        : 0;

    return {
      initialized,
      unlocked: tokenMatches ? true : false,
      autoLockMinutes:
        tokenMatches && this.payload
          ? this.payload.autoLockMinutes
          : DEFAULT_AUTO_LOCK_MINUTES,
      expiresAt:
        tokenMatches && this.expiresAtMs !== null
          ? new Date(this.expiresAtMs).toISOString()
          : null,
      remainingSeconds: tokenMatches ? remainingSeconds : 0,
      loopbackOnly: !allowLanAccess,
      allowLanAccess,
      ...(options?.accessMode ? { accessMode: options.accessMode } : {}),
      aiIsolated: true,
      ...(tokenMatches && this.payload
        ? {
            entryCount: this.payload.entries.length,
            billsCount: this.billsPayload?.transactions.length ?? 0,
            billsAllowAiRead: Boolean(this.billsPayload?.allowAiRead)
          }
        : {}),
      ...(!unlocked && this.lastLockedReason
        ? { lockedReason: this.lastLockedReason }
        : {})
    };
  }

  async initialize(
    input: {
      masterPassword: string;
      autoLockMinutes?: number;
    },
    options?: { scope?: VaultSessionScope }
  ): Promise<VaultUnlockResult> {
    return this.runSerialized(async () => {
      if (await this.isInitialized()) {
        throw new VaultError(
          'VAULT_ALREADY_INITIALIZED',
          '本地密钥库已经初始化，请直接输入主密码解锁或选择从加密备份恢复。',
          409
        );
      }

      const pwdCheck = VaultMasterPasswordSchema.safeParse(input.masterPassword);
      if (!pwdCheck.success) {
        throw new VaultError(
          'VALIDATION_ERROR',
          pwdCheck.error.issues[0]?.message ?? '主密码不符合安全要求。',
          400,
          { issues: pwdCheck.error.issues }
        );
      }

      const autoLockMinutes =
        input.autoLockMinutes !== undefined
          ? VaultAutoLockMinutesSchema.parse(input.autoLockMinutes)
          : DEFAULT_AUTO_LOCK_MINUTES;

      const vaultId = generateVaultId();
      const nowIso = new Date(this.nowMs()).toISOString();
      const payload: VaultPlaintextPayload = {
        schemaVersion: 1,
        autoLockMinutes,
        entries: []
      };

      const passwordBuf = Buffer.from(pwdCheck.data, 'utf-8');
      try {
        const envelope = await encryptVaultPayload(payload, passwordBuf, {
          vaultId,
          createdAt: nowIso,
          updatedAt: nowIso,
          scryptParams: this.scryptParams
        });
        await writeEncryptedEnvelopeAtomic(this.spaceDir, envelope);
      } catch (err) {
        zeroBuffer(passwordBuf);
        throw err;
      }

      return this.activateSession({
        passwordBuf,
        vaultId,
        createdAt: nowIso,
        payload,
        scope: options?.scope ?? 'loopback'
      });
    });
  }

  async unlock(
    masterPassword: string,
    options?: { scope?: VaultSessionScope }
  ): Promise<VaultUnlockResult> {
    return this.runSerialized(async () => {
      const now = this.nowMs();
      if (this.lockoutUntilMs > now) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((this.lockoutUntilMs - now) / 1000)
        );
        throw new VaultError(
          'RATE_LIMITED',
          `主密码连续验证失败次数过多，请在 ${retryAfterSeconds} 秒后重试。`,
          429,
          { retryAfterSeconds }
        );
      }

      const envelope = await readEncryptedEnvelopeFromDisk(this.spaceDir);
      if (!envelope) {
        throw new VaultError(
          'VAULT_NOT_INITIALIZED',
          '尚未初始化本地密钥库，请先设置主密码创建密钥库。',
          404
        );
      }

      if (typeof masterPassword !== 'string' || masterPassword.length === 0) {
        throw new VaultError('VALIDATION_ERROR', '请输入主密码。', 400);
      }

      const passwordBuf = Buffer.from(masterPassword, 'utf-8');
      try {
        const { payload } = await decryptVaultEnvelope(envelope, passwordBuf);
        let billsPayload: VaultBillsPlaintextPayload | undefined;
        let billsCreatedAt: string | null = null;
        const billsEnvelope = await readEncryptedBillsEnvelopeFromDisk(this.spaceDir);
        if (billsEnvelope) {
          const decryptedBills = await decryptVaultBillsEnvelope(billsEnvelope, passwordBuf);
          billsPayload = decryptedBills.payload;
          billsCreatedAt = decryptedBills.envelope.createdAt;
        }
        return this.activateSession({
          passwordBuf,
          vaultId: envelope.vaultId,
          createdAt: envelope.createdAt,
          payload,
          billsPayload,
          billsCreatedAt,
          scope: options?.scope ?? 'loopback',
          preserveExistingSessions: true
        });
      } catch (err) {
        zeroBuffer(passwordBuf);
        if (err instanceof VaultError && err.code === 'INVALID_PASSWORD') {
          this.failedUnlockAttempts += 1;
          if (this.failedUnlockAttempts >= MAX_UNLOCK_FAILURES) {
            this.lockoutUntilMs = this.nowMs() + UNLOCK_LOCKOUT_MS;
            this.failedUnlockAttempts = 0;
          }
        }
        throw err;
      }
    });
  }

  lock(reason = 'manual'): void {
    this.lockAndZero(reason);
  }

  lockAndZero(reason?: string): void {
    if (this.lockTimer) {
      clearTimeout(this.lockTimer);
      this.lockTimer = null;
    }

    zeroBuffer(this.passwordBuf);
    this.passwordBuf = null;

    if (this.payload) {
      for (const entry of this.payload.entries) {
        entry.secretValue = '';
        entry.notes = undefined;
      }
      this.payload.entries.length = 0;
      this.payload = null;
    }

    if (this.billsPayload) {
      this.billsPayload.allowAiRead = false;
      this.billsPayload.transactions.length = 0;
      this.billsPayload.imports.length = 0;
      this.billsPayload = null;
    }
    this.billsCreatedAt = null;

    this.sessions.clear();
    this.vaultId = null;
    this.createdAt = null;
    this.expiresAtMs = null;
    if (reason) {
      this.lastLockedReason = reason;
    }
  }

  async listEntries(
    token: string | null | undefined,
    filter?: {
      category?: VaultCategory;
      query?: string;
      favoriteOnly?: boolean;
    }
  ): Promise<{ entries: VaultEntrySummary[]; expiresAt: string }> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);
      const entries = this.payload!.entries;
      const needle = filter?.query?.trim().toLowerCase() ?? '';

      const filtered = entries.filter((entry) => {
        if (filter?.category && entry.category !== filter.category) {
          return false;
        }
        if (filter?.favoriteOnly && !entry.favorite) {
          return false;
        }
        if (needle) {
          const haystack = [
            entry.title,
            entry.username ?? '',
            entry.serviceUrl ?? '',
            ...entry.tags
          ]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(needle)) {
            return false;
          }
        }
        return true;
      });

      const sorted = [...filtered].sort((a, b) => {
        if (Boolean(b.favorite) !== Boolean(a.favorite)) {
          return b.favorite ? 1 : -1;
        }
        return b.updatedAt.localeCompare(a.updatedAt);
      });

      return {
        entries: sorted.map(toEntrySummary),
        expiresAt: new Date(this.expiresAtMs!).toISOString()
      };
    });
  }

  async createEntry(
    token: string | null | undefined,
    rawInput: unknown
  ): Promise<{ entry: VaultEntrySummary; expiresAt: string }> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);
      const parsed = VaultEntryCreateInputSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new VaultError(
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? '密钥条目格式无效。',
          400,
          { issues: parsed.error.issues }
        );
      }

      const nowIso = new Date(this.nowMs()).toISOString();
      const created: VaultEntry = {
        id: generateEntryId(),
        title: parsed.data.title,
        category: parsed.data.category,
        secretValue: parsed.data.secretValue,
        ...(parsed.data.username ? { username: parsed.data.username } : {}),
        ...(parsed.data.serviceUrl ? { serviceUrl: parsed.data.serviceUrl } : {}),
        ...(parsed.data.notes ? { notes: parsed.data.notes } : {}),
        tags: parsed.data.tags,
        favorite: parsed.data.favorite,
        createdAt: nowIso,
        updatedAt: nowIso
      };

      this.payload!.entries.push(created);
      try {
        await this.persistCurrentPayload();
      } catch (err) {
        this.payload!.entries.pop();
        throw err;
      }

      return {
        entry: toEntrySummary(created),
        expiresAt: new Date(this.expiresAtMs!).toISOString()
      };
    });
  }

  async updateEntry(
    token: string | null | undefined,
    entryId: string,
    rawPatch: unknown
  ): Promise<{ entry: VaultEntrySummary; expiresAt: string }> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);
      const idCheck = safeIdSchema.safeParse(entryId);
      if (!idCheck.success) {
        throw new VaultError('VALIDATION_ERROR', '无效的密钥条目 ID。', 400);
      }

      const patchCheck = VaultEntryPatchInputSchema.safeParse(rawPatch);
      if (!patchCheck.success) {
        throw new VaultError(
          'VALIDATION_ERROR',
          patchCheck.error.issues[0]?.message ?? '更新字段校验失败。',
          400,
          { issues: patchCheck.error.issues }
        );
      }

      const idx = this.payload!.entries.findIndex((e) => e.id === idCheck.data);
      if (idx === -1) {
        throw new VaultError('ENTRY_NOT_FOUND', '未找到对应的密钥条目。', 404);
      }

      const existing = this.payload!.entries[idx];
      const patch = patchCheck.data;
      const nowIso = new Date(this.nowMs()).toISOString();

      const nextSecret =
        typeof patch.secretValue === 'string' && patch.secretValue.length > 0
          ? patch.secretValue
          : existing.secretValue;

      const nextUsername =
        patch.username === null
          ? undefined
          : patch.username !== undefined
            ? patch.username.length > 0
              ? patch.username
              : undefined
            : existing.username;

      const nextServiceUrl =
        patch.serviceUrl === null
          ? undefined
          : patch.serviceUrl !== undefined
            ? patch.serviceUrl.length > 0
              ? patch.serviceUrl
              : undefined
            : existing.serviceUrl;

      const nextNotes =
        patch.notes === null
          ? undefined
          : patch.notes !== undefined
            ? patch.notes.trim().length > 0
              ? patch.notes
              : undefined
            : existing.notes;

      const updated: VaultEntry = {
        id: existing.id,
        title: patch.title ?? existing.title,
        category: patch.category ?? existing.category,
        secretValue: nextSecret,
        ...(nextUsername ? { username: nextUsername } : {}),
        ...(nextServiceUrl ? { serviceUrl: nextServiceUrl } : {}),
        ...(nextNotes ? { notes: nextNotes } : {}),
        tags: patch.tags ?? existing.tags,
        favorite: patch.favorite ?? existing.favorite,
        createdAt: existing.createdAt,
        updatedAt: nowIso
      };

      this.payload!.entries[idx] = updated;
      try {
        await this.persistCurrentPayload();
      } catch (err) {
        this.payload!.entries[idx] = existing;
        throw err;
      }

      return {
        entry: toEntrySummary(updated),
        expiresAt: new Date(this.expiresAtMs!).toISOString()
      };
    });
  }

  async deleteEntry(
    token: string | null | undefined,
    entryId: string
  ): Promise<{ deletedId: string; expiresAt: string }> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);
      const idCheck = safeIdSchema.safeParse(entryId);
      if (!idCheck.success) {
        throw new VaultError('VALIDATION_ERROR', '无效的密钥条目 ID。', 400);
      }

      const idx = this.payload!.entries.findIndex((e) => e.id === idCheck.data);
      if (idx === -1) {
        throw new VaultError('ENTRY_NOT_FOUND', '未找到对应的密钥条目。', 404);
      }

      const [removed] = this.payload!.entries.splice(idx, 1);
      try {
        await this.persistCurrentPayload();
      } catch (err) {
        this.payload!.entries.splice(idx, 0, removed);
        throw err;
      }

      removed.secretValue = '';
      removed.notes = undefined;

      return {
        deletedId: idCheck.data,
        expiresAt: new Date(this.expiresAtMs!).toISOString()
      };
    });
  }

  async revealEntry(
    token: string | null | undefined,
    entryId: string
  ): Promise<VaultEntryRevealResult & { expiresAt: string }> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);
      const idCheck = safeIdSchema.safeParse(entryId);
      if (!idCheck.success) {
        throw new VaultError('VALIDATION_ERROR', '无效的密钥条目 ID。', 400);
      }

      const entry = this.payload!.entries.find((e) => e.id === idCheck.data);
      if (!entry) {
        throw new VaultError('ENTRY_NOT_FOUND', '未找到对应的密钥条目。', 404);
      }

      return {
        id: entry.id,
        secretValue: entry.secretValue,
        ...(entry.notes ? { notes: entry.notes } : {}),
        expiresAt: new Date(this.expiresAtMs!).toISOString()
      };
    });
  }

  async updateSettings(
    token: string | null | undefined,
    input: { autoLockMinutes: number }
  ): Promise<{ autoLockMinutes: number; expiresAt: string }> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);
      const minutesCheck = VaultAutoLockMinutesSchema.safeParse(input.autoLockMinutes);
      if (!minutesCheck.success) {
        throw new VaultError(
          'VALIDATION_ERROR',
          '自动锁定时间必须在 1 到 60 分钟之间。',
          400,
          { issues: minutesCheck.error.issues }
        );
      }

      const prevMinutes = this.payload!.autoLockMinutes;
      this.payload!.autoLockMinutes = minutesCheck.data;
      try {
        await this.persistCurrentPayload();
      } catch (err) {
        this.payload!.autoLockMinutes = prevMinutes;
        throw err;
      }

      const expiresAt = this.scheduleAutoLock(minutesCheck.data);
      return {
        autoLockMinutes: minutesCheck.data,
        expiresAt
      };
    });
  }

  async changeMasterPassword(
    token: string | null | undefined,
    input: { currentPassword: string; newPassword: string },
    options?: { scope?: VaultSessionScope }
  ): Promise<VaultUnlockResult> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);

      if (typeof input.currentPassword !== 'string' || !input.currentPassword) {
        throw new VaultError('VALIDATION_ERROR', '请输入当前主密码。', 400);
      }

      const newPwdCheck = VaultMasterPasswordSchema.safeParse(input.newPassword);
      if (!newPwdCheck.success) {
        throw new VaultError(
          'VALIDATION_ERROR',
          newPwdCheck.error.issues[0]?.message ?? '新主密码不符合安全要求。',
          400,
          { issues: newPwdCheck.error.issues }
        );
      }

      const diskEnvelope = await readEncryptedEnvelopeFromDisk(this.spaceDir);
      if (!diskEnvelope) {
        throw new VaultError('VAULT_NOT_INITIALIZED', '本地密钥库尚未初始化。', 404);
      }

      const currentPwdBuf = Buffer.from(input.currentPassword, 'utf-8');
      try {
        await decryptVaultEnvelope(diskEnvelope, currentPwdBuf);
      } finally {
        zeroBuffer(currentPwdBuf);
      }

      const newPwdBuf = Buffer.from(newPwdCheck.data, 'utf-8');
      const nowIso = new Date(this.nowMs()).toISOString();
      const payloadCopy: VaultPlaintextPayload = {
        schemaVersion: 1,
        autoLockMinutes: this.payload!.autoLockMinutes,
        entries: this.payload!.entries.map((e) => ({ ...e, tags: [...e.tags] }))
      };
      const billsCopy: VaultBillsPlaintextPayload = this.billsPayload
        ? cloneBillsPayload(this.billsPayload)
        : createEmptyBillsPayload();
      const vaultId = this.vaultId ?? diskEnvelope.vaultId;
      const createdAt = this.createdAt ?? diskEnvelope.createdAt;
      const existingBillsEnvelope = await readEncryptedBillsEnvelopeFromDisk(this.spaceDir);
      const shouldPersistBills =
        Boolean(existingBillsEnvelope) ||
        billsCopy.transactions.length > 0 ||
        billsCopy.imports.length > 0 ||
        billsCopy.allowAiRead;
      const billsCreatedAt =
        this.billsCreatedAt ?? existingBillsEnvelope?.createdAt ?? nowIso;

      try {
        const nextEnvelope = await encryptVaultPayload(payloadCopy, newPwdBuf, {
          vaultId,
          createdAt,
          updatedAt: nowIso,
          scryptParams: this.scryptParams
        });
        const nextBillsEnvelope = shouldPersistBills
          ? await encryptVaultBillsPayload(billsCopy, newPwdBuf, {
              vaultId,
              createdAt: billsCreatedAt,
              updatedAt: nowIso,
              scryptParams: this.scryptParams
            })
          : null;

        await writeEncryptedEnvelopeAtomic(this.spaceDir, nextEnvelope);
        if (nextBillsEnvelope) {
          try {
            await writeEncryptedBillsEnvelopeAtomic(this.spaceDir, nextBillsEnvelope);
          } catch (billsErr) {
            // Roll back vault.enc.json so both encrypted files stay bound to the same password
            await writeEncryptedEnvelopeAtomic(this.spaceDir, diskEnvelope).catch(() => undefined);
            throw billsErr;
          }
        }
      } catch (err) {
        zeroBuffer(newPwdBuf);
        throw err;
      }

      return this.activateSession({
        passwordBuf: newPwdBuf,
        vaultId,
        createdAt,
        payload: payloadCopy,
        billsPayload: billsCopy,
        billsCreatedAt: shouldPersistBills ? billsCreatedAt : null,
        scope: options?.scope ?? this.findMatchingSessionScope(token) ?? 'loopback'
      });
    });
  }

  async exportEncryptedBackup(
    token: string | null | undefined
  ): Promise<VaultBackupResult> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);
      const envelope = await readEncryptedEnvelopeFromDisk(this.spaceDir);
      if (!envelope) {
        throw new VaultError('VAULT_NOT_INITIALIZED', '尚未初始化本地密钥库。', 404);
      }
      return {
        filename: formatBackupFilename(new Date(this.nowMs())),
        envelope
      };
    });
  }

  /**
   * Exports all vault entries in plaintext strictly AFTER:
   * 1. Validating the active RAM session token,
   * 2. Requiring explicit risk acknowledgment (`acknowledgePlaintextRisk: true`),
   * 3. Re-verifying the user's current master password against the encrypted disk envelope
   *    (with full brute-force lockout enforcement and immediate buffer zeroing).
   *
   * Zero plaintext ever touches disk on the server side.
   */
  async exportPlaintext(
    token: string | null | undefined,
    input: {
      masterPassword: string;
      acknowledgePlaintextRisk: boolean;
      format?: VaultPlaintextExportFormat;
    }
  ): Promise<VaultPlaintextExportResult> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);

      const now = this.nowMs();
      if (this.lockoutUntilMs > now) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((this.lockoutUntilMs - now) / 1000)
        );
        throw new VaultError(
          'RATE_LIMITED',
          `主密码连续验证失败次数过多，请在 ${retryAfterSeconds} 秒后重试。`,
          429,
          { retryAfterSeconds }
        );
      }

      if (input.acknowledgePlaintextRisk !== true) {
        throw new VaultError(
          'VALIDATION_ERROR',
          '导出明文前必须勾选确认已了解明文泄露风险。',
          400
        );
      }

      if (typeof input.masterPassword !== 'string' || input.masterPassword.length === 0) {
        throw new VaultError(
          'VALIDATION_ERROR',
          '请输入当前锁定密码（主密码）以二次确认导出明文。',
          400
        );
      }

      const formatCheck = VaultPlaintextExportFormatSchema.safeParse(
        input.format ?? 'json'
      );
      if (!formatCheck.success) {
        throw new VaultError(
          'VALIDATION_ERROR',
          '不支持的明文导出格式，请选择 txt、csv 或 json。',
          400,
          { issues: formatCheck.error.issues }
        );
      }

      const diskEnvelope = await readEncryptedEnvelopeFromDisk(this.spaceDir);
      if (!diskEnvelope) {
        throw new VaultError('VAULT_NOT_INITIALIZED', '尚未初始化本地密钥库。', 404);
      }

      const pwdBuf = Buffer.from(input.masterPassword, 'utf-8');
      try {
        await decryptVaultEnvelope(diskEnvelope, pwdBuf);
        this.failedUnlockAttempts = 0;
        this.lockoutUntilMs = 0;
      } catch (err) {
        if (err instanceof VaultError && err.code === 'INVALID_PASSWORD') {
          this.failedUnlockAttempts += 1;
          if (this.failedUnlockAttempts >= MAX_UNLOCK_FAILURES) {
            this.lockoutUntilMs = this.nowMs() + UNLOCK_LOCKOUT_MS;
            this.failedUnlockAttempts = 0;
          }
        }
        throw err;
      } finally {
        zeroBuffer(pwdBuf);
      }

      const exportDate = new Date(this.nowMs());
      const exportedAt = exportDate.toISOString();
      const format = formatCheck.data;
      const entries = this.payload!.entries;
      const { mimeType, content } = serializePlaintextEntries(entries, format, exportedAt);

      return {
        format,
        filename: formatPlaintextExportFilename(exportDate, format),
        mimeType,
        content,
        exportedAt,
        entryCount: entries.length,
        expiresAt: new Date(this.expiresAtMs!).toISOString()
      };
    });
  }

  async restoreEncryptedBackup(
    input: {
      envelope: unknown;
      masterPassword: string;
      overwriteExisting?: boolean;
    },
    options?: { scope?: VaultSessionScope }
  ): Promise<VaultUnlockResult> {
    return this.runSerialized(async () => {
      if (typeof input.masterPassword !== 'string' || !input.masterPassword) {
        throw new VaultError('VALIDATION_ERROR', '请输入备份文件对应的主密码以校验解密。', 400);
      }

      const alreadyExists = await this.isInitialized();
      if (alreadyExists && input.overwriteExisting !== true) {
        throw new VaultError(
          'VAULT_ALREADY_INITIALIZED',
          '本地已存在密钥库，请勾选确认覆盖后再恢复加密备份。',
          409
        );
      }

      const pwdBuf = Buffer.from(input.masterPassword, 'utf-8');
      let verified: { envelope: VaultEncryptedEnvelope; payload: VaultPlaintextPayload };
      try {
        verified = await decryptVaultEnvelope(input.envelope, pwdBuf);
      } catch (err) {
        zeroBuffer(pwdBuf);
        throw err;
      }

      const nowIso = new Date(this.nowMs()).toISOString();
      try {
        // Re-encrypt with fresh salt & IV before writing to disk
        const freshEnvelope = await encryptVaultPayload(verified.payload, pwdBuf, {
          vaultId: verified.envelope.vaultId,
          createdAt: verified.envelope.createdAt,
          updatedAt: nowIso,
          scryptParams: this.scryptParams
        });
        await writeEncryptedEnvelopeAtomic(this.spaceDir, freshEnvelope);
      } catch (err) {
        zeroBuffer(pwdBuf);
        throw err;
      }

      let billsPayload: VaultBillsPlaintextPayload | undefined;
      let billsCreatedAt: string | null = null;
      const existingBillsEnvelope = await readEncryptedBillsEnvelopeFromDisk(this.spaceDir).catch(
        () => null
      );
      if (existingBillsEnvelope) {
        try {
          const decryptedBills = await decryptVaultBillsEnvelope(existingBillsEnvelope, pwdBuf);
          billsPayload = decryptedBills.payload;
          billsCreatedAt = decryptedBills.envelope.createdAt;
        } catch {
          // Restored backup may have a different master password than a pre-existing bills file;
          // do not fail vault restore.
        }
      }

      return this.activateSession({
        passwordBuf: pwdBuf,
        vaultId: verified.envelope.vaultId,
        createdAt: verified.envelope.createdAt,
        payload: verified.payload,
        billsPayload,
        billsCreatedAt,
        scope: options?.scope ?? 'loopback'
      });
    });
  }

  // =========================================================================
  // Shared-Master-Password Encrypted Personal Bills Methods
  // =========================================================================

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
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);
      const bills = this.billsPayload ?? createEmptyBillsPayload();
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
        expiresAt: new Date(this.expiresAtMs!).toISOString()
      };
    });
  }

  async importBillFiles(
    token: string | null | undefined,
    files: Array<{ filename: string; content: Buffer }>
  ): Promise<VaultBillsImportResult> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);
      if (!Array.isArray(files) || files.length === 0) {
        throw new VaultError('VALIDATION_ERROR', '请选择至少一个账单文件（支持 .xlsx 或 .csv）。', 400);
      }

      if (!this.billsPayload) {
        this.billsPayload = createEmptyBillsPayload();
      }

      const existingIds = new Set(this.billsPayload.transactions.map((t) => t.id));
      const nowIso = new Date(this.nowMs()).toISOString();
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

      const prevImports = [...this.billsPayload.imports];
      const prevTransactions = [...this.billsPayload.transactions];
      this.billsPayload.imports.push(...createdBatches);
      this.billsPayload.transactions.push(...newlyAddedTransactions);

      try {
        await this.persistCurrentBillsPayload();
      } catch (err) {
        this.billsPayload.imports = prevImports;
        this.billsPayload.transactions = prevTransactions;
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
          ? `已使用密钥库主密码加密导入${providersSummary}账单：新增 ${totalAdded} 笔${totalSkipped > 0 ? `（自动去重跳过 ${totalSkipped} 笔）` : ''}${monthsSummary.length > 0 ? `，覆盖 ${monthsSummary.join('、')}` : ''}。`
          : `账单已全部存在，本次自动去重跳过 ${totalSkipped} 笔重复交易。`;

      return {
        batches: createdBatches,
        addedCount: totalAdded,
        skippedDuplicateCount: totalSkipped,
        totalTransactions: this.billsPayload.transactions.length,
        allowAiRead: Boolean(this.billsPayload.allowAiRead),
        summary,
        expiresAt: new Date(this.expiresAtMs!).toISOString()
      };
    });
  }

  async updateBillsAiPolicy(
    token: string | null | undefined,
    allowAiRead: boolean
  ): Promise<{ allowAiRead: boolean; expiresAt: string }> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);
      if (!this.billsPayload) {
        this.billsPayload = createEmptyBillsPayload();
      }
      const prev = this.billsPayload.allowAiRead;
      this.billsPayload.allowAiRead = Boolean(allowAiRead);
      try {
        await this.persistCurrentBillsPayload();
      } catch (err) {
        this.billsPayload.allowAiRead = prev;
        throw err;
      }
      return {
        allowAiRead: this.billsPayload.allowAiRead,
        expiresAt: new Date(this.expiresAtMs!).toISOString()
      };
    });
  }

  async deleteBillImportBatch(
    token: string | null | undefined,
    importId: string
  ): Promise<{ deletedBatchId: string; removedTransactions: number; totalTransactions: number; expiresAt: string }> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);
      const validId = safeIdSchema.safeParse(importId);
      if (!validId.success) {
        throw new VaultError('VALIDATION_ERROR', '无效的导入批次 ID。', 400);
      }
      if (!this.billsPayload) {
        throw new VaultError('ENTRY_NOT_FOUND', '未找到对应的账单导入批次。', 404);
      }
      const idx = this.billsPayload.imports.findIndex((b) => b.id === validId.data);
      if (idx === -1) {
        throw new VaultError('ENTRY_NOT_FOUND', '未找到对应的账单导入批次。', 404);
      }

      const prevImports = [...this.billsPayload.imports];
      const prevTransactions = [...this.billsPayload.transactions];
      this.billsPayload.imports.splice(idx, 1);
      const nextTransactions = this.billsPayload.transactions.filter(
        (tx) => tx.importId !== validId.data
      );
      const removedTransactions = prevTransactions.length - nextTransactions.length;
      this.billsPayload.transactions = nextTransactions;

      try {
        await this.persistCurrentBillsPayload();
      } catch (err) {
        this.billsPayload.imports = prevImports;
        this.billsPayload.transactions = prevTransactions;
        throw err;
      }

      return {
        deletedBatchId: validId.data,
        removedTransactions,
        totalTransactions: this.billsPayload.transactions.length,
        expiresAt: new Date(this.expiresAtMs!).toISOString()
      };
    });
  }

  async clearAllBills(
    token: string | null | undefined
  ): Promise<{ clearedTransactions: number; expiresAt: string }> {
    return this.runSerialized(async () => {
      this.assertAuthorizedSession(token);
      if (!this.billsPayload) {
        return {
          clearedTransactions: 0,
          expiresAt: new Date(this.expiresAtMs!).toISOString()
        };
      }
      const prevImports = [...this.billsPayload.imports];
      const prevTransactions = [...this.billsPayload.transactions];
      const clearedTransactions = prevTransactions.length;
      this.billsPayload.imports = [];
      this.billsPayload.transactions = [];

      try {
        await this.persistCurrentBillsPayload();
      } catch (err) {
        this.billsPayload.imports = prevImports;
        this.billsPayload.transactions = prevTransactions;
        throw err;
      }

      return {
        clearedTransactions,
        expiresAt: new Date(this.expiresAtMs!).toISOString()
      };
    });
  }

  /**
   * Builds an in-memory-only financial context snippet for AI chat strictly when:
   * 1. The vault session is currently unlocked in RAM and the caller presents the valid session token, AND
   * 2. The user has explicitly enabled `allowAiRead === true` on the encrypted bills store, AND
   * 3. There is at least 1 encrypted bill transaction loaded in RAM.
   *
   * NEVER reads or touches Vault secret entries (`this.payload`).
   * Returns `null` silently whenever locked, unauthorized, disabled, or empty.
   */
  getAuthorizedAiBillsContext(
    providedToken: string | null | undefined,
    userQuery?: string
  ): string | null {
    this.checkAndExpireSessionIfNeeded();
    if (!this.isSessionActive() || !providedToken) {
      return null;
    }
    if (!this.findMatchingSessionScope(providedToken)) {
      return null;
    }
    const bills = this.billsPayload;
    if (!bills || !bills.allowAiRead || bills.transactions.length === 0) {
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

    // Extract lightweight query terms to prioritize matching transactions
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
    const selectedTxs = (
      matched.length > 0 ? matched.slice(0, 50).map((s) => s.tx) : sortedAll.slice(0, 30)
    );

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

  /**
   * Server-internal helper (NEVER exposed via HTTP/MCP): runs a callback with a
   * temporary copy of the currently unlocked master password buffer, zeroing it
   * immediately when the callback finishes. Returns null when the vault is locked.
   */
  async withUnlockedMasterPassword<T>(
    fn: (passwordBuf: Buffer) => Promise<T>
  ): Promise<T | null> {
    this.checkAndExpireSessionIfNeeded();
    if (!this.passwordBuf || this.sessions.size === 0) {
      return null;
    }
    const copy = Buffer.from(this.passwordBuf);
    try {
      return await fn(copy);
    } finally {
      zeroBuffer(copy);
    }
  }

  /**
   * Reload encrypted vault & bills payloads from disk when an external sync pull
   * updated `.vault/*.enc.json` while the session is unlocked. If decryption fails
   * (e.g. master password was changed on another device), locks the session cleanly.
   */
  async reloadFromDiskIfUnlocked(): Promise<{ reloaded: boolean; lockedDueToMismatch: boolean }> {
    return this.runSerialized(async () => {
      this.checkAndExpireSessionIfNeeded();
      if (!this.passwordBuf || this.sessions.size === 0) {
        return { reloaded: false, lockedDueToMismatch: false };
      }
      try {
        const env = await readEncryptedEnvelopeFromDisk(this.spaceDir);
        if (env) {
          const dec = await decryptVaultEnvelope(env, this.passwordBuf);
          this.vaultId = dec.envelope.vaultId;
          this.createdAt = dec.envelope.createdAt;
          this.payload = dec.payload;
        }
        const billsEnv = await readEncryptedBillsEnvelopeFromDisk(this.spaceDir);
        if (billsEnv) {
          const decBills = await decryptVaultBillsEnvelope(billsEnv, this.passwordBuf);
          this.billsCreatedAt = decBills.envelope.createdAt;
          this.billsPayload = decBills.payload;
        }
        return { reloaded: true, lockedDueToMismatch: false };
      } catch {
        this.lockAndZero('sync_password_changed');
        return { reloaded: false, lockedDueToMismatch: true };
      }
    });
  }
}

export function createVaultSessionManager(
  spaceDir: string,
  options?: Omit<VaultSessionManagerOptions, 'spaceDir'>
): VaultSessionManager {
  return new VaultSessionManager({ spaceDir, ...options });
}
