import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { safeIdSchema } from '../schema/ids.js';
import { resolveSafeChild } from '../schema/paths.js';
import {
  decryptVaultEnvelope,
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
  VAULT_DIR_MODE,
  VAULT_DIR_NAME,
  VAULT_FILE_MODE,
  VAULT_FILE_NAME,
  VaultAutoLockMinutesSchema,
  VaultEncryptedEnvelopeSchema,
  VaultEntryCreateInputSchema,
  VaultEntryPatchInputSchema,
  VaultError,
  VaultMasterPasswordSchema,
  VaultPlaintextExportFormatSchema,
  type VaultBackupResult,
  type VaultCategory,
  type VaultEncryptedEnvelope,
  type VaultEntry,
  type VaultEntryRevealResult,
  type VaultEntrySummary,
  type VaultPlaintextExportFormat,
  type VaultPlaintextExportResult,
  type VaultPlaintextPayload,
  type VaultStatusSnapshot,
  type VaultUnlockResult
} from './types.js';

export function resolveVaultDir(spaceDir: string): string {
  return resolveSafeChild(spaceDir, VAULT_DIR_NAME);
}

export function resolveVaultFilePath(spaceDir: string): string {
  return resolveSafeChild(spaceDir, VAULT_DIR_NAME, VAULT_FILE_NAME);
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
  private sessionToken: string | null = null;
  private passwordBuf: Buffer | null = null;
  private vaultId: string | null = null;
  private createdAt: string | null = null;
  private payload: VaultPlaintextPayload | null = null;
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

  private isSessionActive(): boolean {
    this.checkAndExpireSessionIfNeeded();
    return Boolean(
      this.sessionToken &&
        this.passwordBuf &&
        this.payload &&
        this.vaultId &&
        this.expiresAtMs !== null
    );
  }

  private assertAuthorizedSession(providedToken: string | null | undefined): void {
    this.checkAndExpireSessionIfNeeded();
    if (!this.isSessionActive() || !this.sessionToken) {
      throw new VaultError(
        'VAULT_LOCKED',
        '密钥库当前处于锁定状态，请先输入主密码解锁。',
        401
      );
    }
    if (!providedToken || !timingSafeTokenEqual(providedToken, this.sessionToken)) {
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

  private activateSession(params: {
    passwordBuf: Buffer;
    vaultId: string;
    createdAt: string;
    payload: VaultPlaintextPayload;
  }): VaultUnlockResult {
    // Zero any previous key material before replacing
    this.lockAndZero();

    const token = generateSessionToken();
    this.sessionToken = token;
    this.passwordBuf = params.passwordBuf;
    this.vaultId = params.vaultId;
    this.createdAt = params.createdAt;
    this.payload = {
      schemaVersion: 1,
      autoLockMinutes: params.payload.autoLockMinutes,
      entries: params.payload.entries.map((e) => ({ ...e, tags: [...e.tags] }))
    };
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

  async isInitialized(): Promise<boolean> {
    try {
      const stat = await fs.stat(resolveVaultFilePath(this.spaceDir));
      return stat.isFile();
    } catch {
      return false;
    }
  }

  async getStatus(providedToken?: string | null): Promise<VaultStatusSnapshot> {
    this.checkAndExpireSessionIfNeeded();
    const initialized = await this.isInitialized();
    const unlocked = this.isSessionActive();
    const tokenMatches =
      unlocked &&
      Boolean(
        providedToken &&
          this.sessionToken &&
          timingSafeTokenEqual(providedToken, this.sessionToken)
      );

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
      loopbackOnly: true,
      aiIsolated: true,
      ...(tokenMatches && this.payload
        ? { entryCount: this.payload.entries.length }
        : {}),
      ...(!unlocked && this.lastLockedReason
        ? { lockedReason: this.lastLockedReason }
        : {})
    };
  }

  async initialize(input: {
    masterPassword: string;
    autoLockMinutes?: number;
  }): Promise<VaultUnlockResult> {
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
        payload
      });
    });
  }

  async unlock(masterPassword: string): Promise<VaultUnlockResult> {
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
        return this.activateSession({
          passwordBuf,
          vaultId: envelope.vaultId,
          createdAt: envelope.createdAt,
          payload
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

    this.sessionToken = null;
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
    input: { currentPassword: string; newPassword: string }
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
      const vaultId = this.vaultId ?? diskEnvelope.vaultId;
      const createdAt = this.createdAt ?? diskEnvelope.createdAt;

      try {
        const nextEnvelope = await encryptVaultPayload(payloadCopy, newPwdBuf, {
          vaultId,
          createdAt,
          updatedAt: nowIso,
          scryptParams: this.scryptParams
        });
        await writeEncryptedEnvelopeAtomic(this.spaceDir, nextEnvelope);
      } catch (err) {
        zeroBuffer(newPwdBuf);
        throw err;
      }

      return this.activateSession({
        passwordBuf: newPwdBuf,
        vaultId,
        createdAt,
        payload: payloadCopy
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

  async restoreEncryptedBackup(input: {
    envelope: unknown;
    masterPassword: string;
    overwriteExisting?: boolean;
  }): Promise<VaultUnlockResult> {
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

      return this.activateSession({
        passwordBuf: pwdBuf,
        vaultId: verified.envelope.vaultId,
        createdAt: verified.envelope.createdAt,
        payload: verified.payload
      });
    });
  }
}

export function createVaultSessionManager(
  spaceDir: string,
  options?: Omit<VaultSessionManagerOptions, 'spaceDir'>
): VaultSessionManager {
  return new VaultSessionManager({ spaceDir, ...options });
}
