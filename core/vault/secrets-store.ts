import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { safeIdSchema } from '../schema/ids.js';
import {
  decryptVaultEnvelope,
  encryptVaultPayload,
  maskVaultSecret,
  zeroBuffer
} from './crypto.js';
import {
  resolveVaultFilePath,
  writeVaultFileAtomic,
  type MasterPasswordAnchorStore,
  type MasterPasswordReencryptPlan,
  type MasterPasswordSession
} from './master-session.js';
import {
  VaultEncryptedEnvelopeSchema,
  VaultEntryCreateInputSchema,
  VaultEntryPatchInputSchema,
  VaultError,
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
  type VaultSessionScope,
  type VaultUnlockResult
} from './types.js';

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

async function writeEncryptedEnvelopeAtomic(
  spaceDir: string,
  envelope: VaultEncryptedEnvelope
): Promise<void> {
  await writeVaultFileAtomic(
    spaceDir,
    resolveVaultFilePath(spaceDir),
    '.tmp-vault',
    `${JSON.stringify(envelope, null, 2)}\n`
  );
}

function toEntrySummary(entry: VaultEntry, includeSecrets = false): VaultEntrySummary {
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
    ...(includeSecrets
      ? {
          secretValue: entry.secretValue,
          ...(entry.notes ? { notes: entry.notes } : {})
        }
      : {}),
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
  'recovery-note': '自定义'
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

/**
 * Decoupled encrypted secrets store for the `core-vault` plugin (`vault.enc.json`).
 * Shares master-password lifecycle exclusively through `MasterPasswordSession`.
 * Zero coupling to personal bills / `core-ledger`.
 */
export class VaultSecretsStore implements MasterPasswordAnchorStore {
  private readonly session: MasterPasswordSession;
  private payload: VaultPlaintextPayload | null = null;
  private loaded = false;

  constructor(session: MasterPasswordSession) {
    this.session = session;
    this.session.attachAnchor(this);
  }

  private get spaceDir(): string {
    return this.session.spaceDir;
  }

  private clonePayload(payload: VaultPlaintextPayload): VaultPlaintextPayload {
    return {
      schemaVersion: 1,
      autoLockMinutes: payload.autoLockMinutes,
      entries: payload.entries.map((e) => ({ ...e, tags: [...e.tags] }))
    };
  }

  private wipeInMemory(): void {
    if (this.payload) {
      for (const entry of this.payload.entries) {
        entry.secretValue = '';
        entry.notes = undefined;
      }
      this.payload.entries.length = 0;
      this.payload = null;
    }
    this.loaded = false;
  }

  clearInMemory(): void {
    this.wipeInMemory();
  }

  getEntryCount(): number | undefined {
    return this.loaded && this.payload ? this.payload.entries.length : undefined;
  }

  async isInitialized(): Promise<boolean> {
    try {
      const stat = await fs.stat(resolveVaultFilePath(this.spaceDir));
      return stat.isFile();
    } catch {
      return false;
    }
  }

  async initializeAnchor(
    passwordBuf: Buffer,
    meta: { vaultId: string; createdAt: string; autoLockMinutes: number }
  ): Promise<void> {
    const payload: VaultPlaintextPayload = {
      schemaVersion: 1,
      autoLockMinutes: meta.autoLockMinutes,
      entries: []
    };
    const envelope = await encryptVaultPayload(payload, passwordBuf, {
      vaultId: meta.vaultId,
      createdAt: meta.createdAt,
      updatedAt: meta.createdAt,
      scryptParams: this.session.scryptParams
    });
    await writeEncryptedEnvelopeAtomic(this.spaceDir, envelope);
    this.payload = this.clonePayload(payload);
    this.loaded = true;
  }

  async verifyAndLoadAnchor(passwordBuf: Buffer): Promise<{
    vaultId: string;
    createdAt: string;
    autoLockMinutes: number;
    entryCount: number;
  }> {
    const envelope = await readEncryptedEnvelopeFromDisk(this.spaceDir);
    if (!envelope) {
      throw new VaultError(
        'VAULT_NOT_INITIALIZED',
        '尚未初始化本地密钥库，请先设置主密码创建密钥库。',
        404
      );
    }
    const { payload } = await decryptVaultEnvelope(envelope, passwordBuf);
    if (!this.loaded) {
      this.payload = this.clonePayload(payload);
      this.loaded = true;
    }
    return {
      vaultId: envelope.vaultId,
      createdAt: envelope.createdAt,
      autoLockMinutes: payload.autoLockMinutes,
      entryCount: this.payload?.entries.length ?? payload.entries.length
    };
  }

  async verifyCurrentPasswordOnDisk(
    passwordBuf: Buffer
  ): Promise<{ vaultId: string; createdAt: string }> {
    const diskEnvelope = await readEncryptedEnvelopeFromDisk(this.spaceDir);
    if (!diskEnvelope) {
      throw new VaultError('VAULT_NOT_INITIALIZED', '本地密钥库尚未初始化。', 404);
    }
    await decryptVaultEnvelope(diskEnvelope, passwordBuf);
    return {
      vaultId: diskEnvelope.vaultId,
      createdAt: diskEnvelope.createdAt
    };
  }

  async persistAutoLockMinutes(
    passwordBuf: Buffer,
    meta: { vaultId: string; createdAt: string; autoLockMinutes: number }
  ): Promise<void> {
    const nowIso = new Date(this.session.nowMs()).toISOString();
    let payloadToSave: VaultPlaintextPayload;
    if (this.loaded && this.payload) {
      payloadToSave = {
        ...this.clonePayload(this.payload),
        autoLockMinutes: meta.autoLockMinutes
      };
    } else {
      // Preserve existing encrypted entries when core-vault is disabled and settings are updated via core-ledger
      const diskEnvelope = await readEncryptedEnvelopeFromDisk(this.spaceDir);
      if (!diskEnvelope) {
        throw new VaultError('VAULT_NOT_INITIALIZED', '本地密钥库尚未初始化。', 404);
      }
      const decrypted = await decryptVaultEnvelope(diskEnvelope, passwordBuf);
      payloadToSave = {
        ...decrypted.payload,
        autoLockMinutes: meta.autoLockMinutes
      };
    }

    const envelope = await encryptVaultPayload(payloadToSave, passwordBuf, {
      vaultId: meta.vaultId,
      createdAt: meta.createdAt,
      updatedAt: nowIso,
      scryptParams: this.session.scryptParams
    });
    await writeEncryptedEnvelopeAtomic(this.spaceDir, envelope);

    if (this.loaded && this.payload) {
      this.payload.autoLockMinutes = meta.autoLockMinutes;
    }
  }

  async prepareMasterPasswordChange(
    currentPasswordBuf: Buffer,
    newPasswordBuf: Buffer,
    meta: { vaultId: string; createdAt: string; autoLockMinutes: number; nowIso: string }
  ): Promise<MasterPasswordReencryptPlan> {
    const diskEnvelope = await readEncryptedEnvelopeFromDisk(this.spaceDir);
    if (!diskEnvelope) {
      throw new VaultError('VAULT_NOT_INITIALIZED', '本地密钥库尚未初始化。', 404);
    }

    const wasLoaded = this.loaded && Boolean(this.payload);
    let payloadCopy: VaultPlaintextPayload;
    if (wasLoaded && this.payload) {
      payloadCopy = {
        schemaVersion: 1,
        autoLockMinutes: meta.autoLockMinutes,
        entries: this.payload.entries.map((e) => ({ ...e, tags: [...e.tags] }))
      };
    } else {
      const decrypted = await decryptVaultEnvelope(diskEnvelope, currentPasswordBuf);
      payloadCopy = {
        schemaVersion: 1,
        autoLockMinutes: meta.autoLockMinutes,
        entries: decrypted.payload.entries
      };
    }

    const nextEnvelope = await encryptVaultPayload(payloadCopy, newPasswordBuf, {
      vaultId: meta.vaultId,
      createdAt: meta.createdAt,
      updatedAt: meta.nowIso,
      scryptParams: this.session.scryptParams
    });

    return {
      commit: async () => {
        await writeEncryptedEnvelopeAtomic(this.spaceDir, nextEnvelope);
      },
      rollback: async () => {
        await writeEncryptedEnvelopeAtomic(this.spaceDir, diskEnvelope);
      },
      activateInMemory: () => {
        if (wasLoaded) {
          this.payload = this.clonePayload(payloadCopy);
          this.loaded = true;
        } else {
          this.wipeInMemory();
        }
      }
    };
  }

  onLockAndZero(): void {
    this.wipeInMemory();
  }

  async onReloadFromDisk(passwordBuf: Buffer): Promise<{
    vaultId: string;
    createdAt: string;
    autoLockMinutes: number;
  } | null> {
    const env = await readEncryptedEnvelopeFromDisk(this.spaceDir);
    if (!env) return null;
    const dec = await decryptVaultEnvelope(env, passwordBuf);
    if (this.loaded) {
      this.payload = this.clonePayload(dec.payload);
    }
    return {
      vaultId: dec.envelope.vaultId,
      createdAt: dec.envelope.createdAt,
      autoLockMinutes: dec.payload.autoLockMinutes
    };
  }

  private async ensureLoaded(): Promise<VaultPlaintextPayload> {
    if (this.loaded && this.payload) {
      return this.payload;
    }
    const material = this.session.getActiveMaterialForStore();
    const env = await readEncryptedEnvelopeFromDisk(this.spaceDir);
    if (!env) {
      throw new VaultError('VAULT_NOT_INITIALIZED', '本地密钥库尚未初始化。', 404);
    }
    const dec = await decryptVaultEnvelope(env, material.passwordBuf);
    this.payload = this.clonePayload(dec.payload);
    this.loaded = true;
    return this.payload;
  }

  private async persistCurrentPayload(): Promise<void> {
    if (!this.payload) {
      throw new VaultError('VAULT_LOCKED', '密钥库未解锁，无法保存更改。', 401);
    }
    const material = this.session.getActiveMaterialForStore();
    const nowIso = new Date(this.session.nowMs()).toISOString();
    this.payload.autoLockMinutes = material.autoLockMinutes;

    const envelope = await encryptVaultPayload(this.payload, material.passwordBuf, {
      vaultId: material.vaultId,
      createdAt: material.createdAt,
      updatedAt: nowIso,
      scryptParams: this.session.scryptParams
    });
    await writeEncryptedEnvelopeAtomic(this.spaceDir, envelope);
  }

  async listEntries(
    token: string | null | undefined,
    filter?: {
      category?: VaultCategory;
      query?: string;
      favoriteOnly?: boolean;
      includeSecrets?: boolean;
    }
  ): Promise<{ entries: VaultEntrySummary[]; expiresAt: string }> {
    return this.session.runSerialized(async () => {
      const auth = this.session.assertAuthorizedSession(token);
      const payload = await this.ensureLoaded();
      const entries = payload.entries;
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
        entries: sorted.map((entry) => toEntrySummary(entry, Boolean(filter?.includeSecrets))),
        expiresAt: auth.expiresAt
      };
    });
  }

  async createEntry(
    token: string | null | undefined,
    rawInput: unknown
  ): Promise<{ entry: VaultEntrySummary; expiresAt: string }> {
    return this.session.runSerialized(async () => {
      const auth = this.session.assertAuthorizedSession(token);
      const payload = await this.ensureLoaded();
      const parsed = VaultEntryCreateInputSchema.safeParse(rawInput);
      if (!parsed.success) {
        throw new VaultError(
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? '密钥条目格式无效。',
          400,
          { issues: parsed.error.issues }
        );
      }

      const nowIso = new Date(this.session.nowMs()).toISOString();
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

      payload.entries.push(created);
      try {
        await this.persistCurrentPayload();
      } catch (err) {
        payload.entries.pop();
        throw err;
      }

      return {
        entry: toEntrySummary(created),
        expiresAt: auth.expiresAt
      };
    });
  }

  async updateEntry(
    token: string | null | undefined,
    entryId: string,
    rawPatch: unknown
  ): Promise<{ entry: VaultEntrySummary; expiresAt: string }> {
    return this.session.runSerialized(async () => {
      const auth = this.session.assertAuthorizedSession(token);
      const payload = await this.ensureLoaded();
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

      const idx = payload.entries.findIndex((e) => e.id === idCheck.data);
      if (idx === -1) {
        throw new VaultError('ENTRY_NOT_FOUND', '未找到对应的密钥条目。', 404);
      }

      const existing = payload.entries[idx];
      const patch = patchCheck.data;
      const nowIso = new Date(this.session.nowMs()).toISOString();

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

      payload.entries[idx] = updated;
      try {
        await this.persistCurrentPayload();
      } catch (err) {
        payload.entries[idx] = existing;
        throw err;
      }

      return {
        entry: toEntrySummary(updated),
        expiresAt: auth.expiresAt
      };
    });
  }

  async deleteEntry(
    token: string | null | undefined,
    entryId: string
  ): Promise<{ deletedId: string; expiresAt: string }> {
    return this.session.runSerialized(async () => {
      const auth = this.session.assertAuthorizedSession(token);
      const payload = await this.ensureLoaded();
      const idCheck = safeIdSchema.safeParse(entryId);
      if (!idCheck.success) {
        throw new VaultError('VALIDATION_ERROR', '无效的密钥条目 ID。', 400);
      }

      const idx = payload.entries.findIndex((e) => e.id === idCheck.data);
      if (idx === -1) {
        throw new VaultError('ENTRY_NOT_FOUND', '未找到对应的密钥条目。', 404);
      }

      const [removed] = payload.entries.splice(idx, 1);
      try {
        await this.persistCurrentPayload();
      } catch (err) {
        payload.entries.splice(idx, 0, removed);
        throw err;
      }

      removed.secretValue = '';
      removed.notes = undefined;

      return {
        deletedId: idCheck.data,
        expiresAt: auth.expiresAt
      };
    });
  }

  async revealEntry(
    token: string | null | undefined,
    entryId: string
  ): Promise<VaultEntryRevealResult & { expiresAt: string }> {
    return this.session.runSerialized(async () => {
      const auth = this.session.assertAuthorizedSession(token);
      const payload = await this.ensureLoaded();
      const idCheck = safeIdSchema.safeParse(entryId);
      if (!idCheck.success) {
        throw new VaultError('VALIDATION_ERROR', '无效的密钥条目 ID。', 400);
      }

      const entry = payload.entries.find((e) => e.id === idCheck.data);
      if (!entry) {
        throw new VaultError('ENTRY_NOT_FOUND', '未找到对应的密钥条目。', 404);
      }

      return {
        id: entry.id,
        secretValue: entry.secretValue,
        ...(entry.notes ? { notes: entry.notes } : {}),
        expiresAt: auth.expiresAt
      };
    });
  }

  async exportEncryptedBackup(
    token: string | null | undefined
  ): Promise<VaultBackupResult> {
    return this.session.runSerialized(async () => {
      this.session.assertAuthorizedSession(token);
      const envelope = await readEncryptedEnvelopeFromDisk(this.spaceDir);
      if (!envelope) {
        throw new VaultError('VAULT_NOT_INITIALIZED', '尚未初始化本地密钥库。', 404);
      }
      return {
        filename: formatBackupFilename(new Date(this.session.nowMs())),
        envelope
      };
    });
  }

  async exportPlaintext(
    token: string | null | undefined,
    input: {
      masterPassword: string;
      acknowledgePlaintextRisk: boolean;
      format?: VaultPlaintextExportFormat;
    }
  ): Promise<VaultPlaintextExportResult> {
    return this.session.runSerialized(async () => {
      const auth = this.session.assertAuthorizedSession(token);
      const payload = await this.ensureLoaded();
      this.session.checkRateLimit();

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
        this.session.resetPasswordVerificationFailures();
      } catch (err) {
        if (err instanceof VaultError && err.code === 'INVALID_PASSWORD') {
          this.session.recordPasswordVerificationFailure();
        }
        throw err;
      } finally {
        zeroBuffer(pwdBuf);
      }

      const exportDate = new Date(this.session.nowMs());
      const exportedAt = exportDate.toISOString();
      const format = formatCheck.data;
      const entries = payload.entries;
      const { mimeType, content } = serializePlaintextEntries(entries, format, exportedAt);

      return {
        format,
        filename: formatPlaintextExportFilename(exportDate, format),
        mimeType,
        content,
        exportedAt,
        entryCount: entries.length,
        expiresAt: auth.expiresAt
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
    return this.session.runSerialized(async () => {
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

      const nowIso = new Date(this.session.nowMs()).toISOString();
      try {
        const freshEnvelope = await encryptVaultPayload(verified.payload, pwdBuf, {
          vaultId: verified.envelope.vaultId,
          createdAt: verified.envelope.createdAt,
          updatedAt: nowIso,
          scryptParams: this.session.scryptParams
        });
        await writeEncryptedEnvelopeAtomic(this.spaceDir, freshEnvelope);
      } catch (err) {
        zeroBuffer(pwdBuf);
        throw err;
      }

      this.payload = this.clonePayload(verified.payload);
      this.loaded = true;

      await this.session.notifyParticipantsAfterRestore(pwdBuf, {
        vaultId: verified.envelope.vaultId
      });

      return this.session.activateSessionInternal({
        passwordBuf: pwdBuf,
        vaultId: verified.envelope.vaultId,
        createdAt: verified.envelope.createdAt,
        autoLockMinutes: verified.payload.autoLockMinutes,
        entryCount: verified.payload.entries.length,
        scope: options?.scope ?? 'loopback'
      });
    });
  }
}
