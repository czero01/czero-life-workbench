import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveSafeChild } from '../schema/paths.js';
import {
  generateSessionToken,
  generateVaultId,
  timingSafeTokenEqual,
  zeroBuffer,
  type ScryptCostParams
} from './crypto-primitives.js';
import {
  DEFAULT_AUTO_LOCK_MINUTES,
  MAX_UNLOCK_FAILURES,
  UNLOCK_LOCKOUT_MS,
  VAULT_ACCESS_POLICY_FILE_NAME,
  VAULT_DIR_MODE,
  VAULT_DIR_NAME,
  VAULT_FILE_MODE,
  VAULT_FILE_NAME,
  VaultAutoLockMinutesSchema,
  VaultError,
  VaultLanAccessPolicySchema,
  VaultMasterPasswordSchema,
  type VaultLanAccessPolicy,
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

export function resolveVaultAccessPolicyPath(spaceDir: string): string {
  return resolveSafeChild(spaceDir, VAULT_DIR_NAME, VAULT_ACCESS_POLICY_FILE_NAME);
}

export async function ensureVaultDir(spaceDir: string): Promise<string> {
  const dir = resolveVaultDir(spaceDir);
  await fs.mkdir(dir, { recursive: true, mode: VAULT_DIR_MODE });
  try {
    await fs.chmod(dir, VAULT_DIR_MODE);
  } catch {
    // Windows filesystems may ignore POSIX chmod bits
  }
  return dir;
}

export async function writeVaultFileAtomic(
  spaceDir: string,
  targetPath: string,
  tmpPrefix: string,
  serialized: string
): Promise<void> {
  const dir = await ensureVaultDir(spaceDir);
  const tmpName = `${tmpPrefix}-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(dir, tmpName);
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

export interface MasterPasswordReencryptPlan {
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
  activateInMemory: () => void;
}

/**
 * Primary anchor store contract (currently `vault.enc.json`) that verifies the master password
 * and persists the shared `autoLockMinutes` setting alongside its own encrypted domain data.
 */
export interface MasterPasswordAnchorStore {
  isInitialized(): Promise<boolean>;
  initializeAnchor(
    passwordBuf: Buffer,
    meta: { vaultId: string; createdAt: string; autoLockMinutes: number }
  ): Promise<void>;
  verifyAndLoadAnchor(
    passwordBuf: Buffer
  ): Promise<{
    vaultId: string;
    createdAt: string;
    autoLockMinutes: number;
    entryCount: number;
  }>;
  verifyCurrentPasswordOnDisk(passwordBuf: Buffer): Promise<{
    vaultId: string;
    createdAt: string;
  }>;
  persistAutoLockMinutes(
    passwordBuf: Buffer,
    meta: { vaultId: string; createdAt: string; autoLockMinutes: number }
  ): Promise<void>;
  prepareMasterPasswordChange(
    currentPasswordBuf: Buffer,
    newPasswordBuf: Buffer,
    meta: { vaultId: string; createdAt: string; autoLockMinutes: number; nowIso: string }
  ): Promise<MasterPasswordReencryptPlan>;
  onLockAndZero(): void;
  onReloadFromDisk(passwordBuf: Buffer): Promise<{
    vaultId: string;
    createdAt: string;
    autoLockMinutes: number;
  } | null>;
  getEntryCount(): number | undefined;
}

/**
 * Pluggable encrypted domain store participant sharing the same master password & session
 * (e.g. `core-ledger` storing `bills.enc.json`, completely decoupled from `core-vault` secrets).
 */
export interface MasterPasswordParticipant {
  readonly id: string;
  onInitialize(meta: { vaultId: string }): void;
  onUnlock(passwordBuf: Buffer, meta: { vaultId: string }): Promise<void>;
  onRestoreVerify?(passwordBuf: Buffer, meta: { vaultId: string }): Promise<void>;
  onLockAndZero(): void;
  onReloadFromDisk(passwordBuf: Buffer): Promise<void>;
  prepareMasterPasswordChange(
    currentPasswordBuf: Buffer,
    newPasswordBuf: Buffer,
    meta: { vaultId: string; nowIso: string }
  ): Promise<MasterPasswordReencryptPlan | null>;
}

export interface MasterPasswordSessionOptions {
  spaceDir: string;
  now?: () => number;
  scryptParams?: Partial<ScryptCostParams>;
}

/**
 * Shared local-only master-password session engine.
 *
 * Decouples password lifecycle, sliding auto-lock TTL, brute-force lockout,
 * LAN access policy, and atomic password rotation from individual encrypted plugins
 * (`core-vault` secrets and `core-ledger` bills).
 */
export class MasterPasswordSession {
  readonly spaceDir: string;
  readonly scryptParams?: Partial<ScryptCostParams>;
  private readonly nowFn: () => number;

  private anchor: MasterPasswordAnchorStore | null = null;
  private readonly participants = new Map<string, MasterPasswordParticipant>();

  private opTail: Promise<void> = Promise.resolve();
  private sessions = new Map<string, VaultSessionScope>();
  private passwordBuf: Buffer | null = null;
  private vaultId: string | null = null;
  private createdAt: string | null = null;
  private autoLockMinutes: number = DEFAULT_AUTO_LOCK_MINUTES;
  private expiresAtMs: number | null = null;
  private lockTimer: NodeJS.Timeout | null = null;
  private lastLockedReason: string | undefined;
  private failedUnlockAttempts = 0;
  private lockoutUntilMs = 0;

  constructor(options: MasterPasswordSessionOptions) {
    this.spaceDir = path.resolve(options.spaceDir);
    this.nowFn = options.now ?? (() => Date.now());
    this.scryptParams = options.scryptParams;
  }

  attachAnchor(anchor: MasterPasswordAnchorStore): void {
    this.anchor = anchor;
  }

  registerParticipant(participant: MasterPasswordParticipant): void {
    this.participants.set(participant.id, participant);
  }

  private requireAnchor(): MasterPasswordAnchorStore {
    if (!this.anchor) {
      throw new Error('MasterPasswordSession has no attached anchor store.');
    }
    return this.anchor;
  }

  runSerialized<T>(fn: () => Promise<T>): Promise<T> {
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

  nowMs(): number {
    return this.nowFn();
  }

  checkAndExpireSessionIfNeeded(): void {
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

  findMatchingSessionScope(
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

  isSessionActive(): boolean {
    this.checkAndExpireSessionIfNeeded();
    return Boolean(
      this.sessions.size > 0 &&
        this.passwordBuf &&
        this.vaultId &&
        this.expiresAtMs !== null
    );
  }

  assertAuthorizedSession(providedToken: string | null | undefined): {
    expiresAt: string;
    vaultId: string;
    createdAt: string;
    autoLockMinutes: number;
  } {
    this.checkAndExpireSessionIfNeeded();
    if (!this.isSessionActive() || !this.vaultId) {
      throw new VaultError(
        'VAULT_LOCKED',
        '当前处于锁定状态，请先输入主密码解锁。',
        401
      );
    }
    if (!this.findMatchingSessionScope(providedToken)) {
      throw new VaultError(
        'INVALID_SESSION',
        '会话令牌无效或已过期，请重新解锁。',
        401
      );
    }
    const expiresAt = this.scheduleAutoLock(this.autoLockMinutes);
    return {
      expiresAt,
      vaultId: this.vaultId,
      createdAt: this.createdAt ?? new Date(this.nowMs()).toISOString(),
      autoLockMinutes: this.autoLockMinutes
    };
  }

  /**
   * Internal helper for sibling encrypted domain stores (e.g. VaultSecretsStore, LedgerBillsStore)
   * executing inside `runSerialized` after `assertAuthorizedSession`.
   */
  getActiveMaterialForStore(): {
    passwordBuf: Buffer;
    vaultId: string;
    createdAt: string;
    autoLockMinutes: number;
    expiresAt: string;
  } {
    this.checkAndExpireSessionIfNeeded();
    if (!this.passwordBuf || !this.vaultId || this.expiresAtMs === null) {
      throw new VaultError('VAULT_LOCKED', '当前未解锁，无法访问加密数据。', 401);
    }
    return {
      passwordBuf: this.passwordBuf,
      vaultId: this.vaultId,
      createdAt: this.createdAt ?? new Date(this.nowMs()).toISOString(),
      autoLockMinutes: this.autoLockMinutes,
      expiresAt: new Date(this.expiresAtMs).toISOString()
    };
  }

  getAutoLockMinutes(): number {
    return this.autoLockMinutes;
  }

  getExpiresAtIso(): string | null {
    return this.expiresAtMs !== null ? new Date(this.expiresAtMs).toISOString() : null;
  }

  checkRateLimit(): void {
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
  }

  recordPasswordVerificationFailure(): void {
    this.failedUnlockAttempts += 1;
    if (this.failedUnlockAttempts >= MAX_UNLOCK_FAILURES) {
      this.lockoutUntilMs = this.nowMs() + UNLOCK_LOCKOUT_MS;
      this.failedUnlockAttempts = 0;
    }
  }

  resetPasswordVerificationFailures(): void {
    this.failedUnlockAttempts = 0;
    this.lockoutUntilMs = 0;
  }

  activateSessionInternal(params: {
    passwordBuf: Buffer;
    vaultId: string;
    createdAt: string;
    autoLockMinutes: number;
    entryCount: number;
    scope?: VaultSessionScope;
    preserveExistingSessions?: boolean;
  }): VaultUnlockResult {
    const scope: VaultSessionScope = params.scope ?? 'loopback';

    if (params.preserveExistingSessions && this.isSessionActive()) {
      zeroBuffer(params.passwordBuf);
      const token = generateSessionToken();
      this.sessions.set(token, scope);
      this.lastLockedReason = undefined;
      this.resetPasswordVerificationFailures();
      const expiresAt = this.scheduleAutoLock(this.autoLockMinutes);
      return {
        sessionToken: token,
        expiresAt,
        autoLockMinutes: this.autoLockMinutes,
        entryCount: this.anchor?.getEntryCount() ?? params.entryCount
      };
    }

    // Clear previous session timers/password WITHOUT clearing freshly loaded participant state
    if (this.lockTimer) {
      clearTimeout(this.lockTimer);
      this.lockTimer = null;
    }
    zeroBuffer(this.passwordBuf);
    this.sessions.clear();

    const token = generateSessionToken();
    this.sessions.set(token, scope);
    this.passwordBuf = params.passwordBuf;
    this.vaultId = params.vaultId;
    this.createdAt = params.createdAt;
    this.autoLockMinutes = params.autoLockMinutes;
    this.lastLockedReason = undefined;
    this.resetPasswordVerificationFailures();

    const expiresAt = this.scheduleAutoLock(this.autoLockMinutes);

    return {
      sessionToken: token,
      expiresAt,
      autoLockMinutes: this.autoLockMinutes,
      entryCount: params.entryCount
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
      await writeVaultFileAtomic(
        this.spaceDir,
        resolveVaultAccessPolicyPath(this.spaceDir),
        '.tmp-policy',
        `${JSON.stringify(nextPolicy, null, 2)}\n`
      );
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
    return this.requireAnchor().isInitialized();
  }

  async getStatus(
    providedToken?: string | null,
    options?: {
      accessMode?: VaultSessionScope;
      allowLanAccess?: boolean;
      extra?: Partial<Pick<VaultStatusSnapshot, 'hasBillsFile' | 'entryCount' | 'billsCount' | 'billsAllowAiRead'>>;
    }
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
      autoLockMinutes: tokenMatches ? this.autoLockMinutes : DEFAULT_AUTO_LOCK_MINUTES,
      expiresAt:
        tokenMatches && this.expiresAtMs !== null
          ? new Date(this.expiresAtMs).toISOString()
          : null,
      remainingSeconds: tokenMatches ? remainingSeconds : 0,
      loopbackOnly: !allowLanAccess,
      allowLanAccess,
      ...(options?.accessMode ? { accessMode: options.accessMode } : {}),
      aiIsolated: true,
      ...(options?.extra?.hasBillsFile !== undefined
        ? { hasBillsFile: options.extra.hasBillsFile }
        : {}),
      ...(tokenMatches
        ? {
            ...(options?.extra?.entryCount !== undefined
              ? { entryCount: options.extra.entryCount }
              : {}),
            ...(options?.extra?.billsCount !== undefined
              ? { billsCount: options.extra.billsCount }
              : {}),
            ...(options?.extra?.billsAllowAiRead !== undefined
              ? { billsAllowAiRead: options.extra.billsAllowAiRead }
              : {})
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
      const anchor = this.requireAnchor();
      if (await anchor.isInitialized()) {
        throw new VaultError(
          'VAULT_ALREADY_INITIALIZED',
          '本地主密码已经初始化，请直接输入主密码解锁或选择从加密备份恢复。',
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
      const passwordBuf = Buffer.from(pwdCheck.data, 'utf-8');

      try {
        await anchor.initializeAnchor(passwordBuf, {
          vaultId,
          createdAt: nowIso,
          autoLockMinutes
        });
      } catch (err) {
        zeroBuffer(passwordBuf);
        throw err;
      }

      for (const participant of this.participants.values()) {
        participant.onInitialize({ vaultId });
      }

      return this.activateSessionInternal({
        passwordBuf,
        vaultId,
        createdAt: nowIso,
        autoLockMinutes,
        entryCount: 0,
        scope: options?.scope ?? 'loopback'
      });
    });
  }

  async unlock(
    masterPassword: string,
    options?: { scope?: VaultSessionScope }
  ): Promise<VaultUnlockResult> {
    return this.runSerialized(async () => {
      this.checkRateLimit();

      const anchor = this.requireAnchor();
      if (!(await anchor.isInitialized())) {
        throw new VaultError(
          'VAULT_NOT_INITIALIZED',
          '尚未设置本地加密主密码，请先创建主密码。',
          404
        );
      }

      if (typeof masterPassword !== 'string' || masterPassword.length === 0) {
        throw new VaultError('VALIDATION_ERROR', '请输入主密码。', 400);
      }

      const alreadyActive = this.isSessionActive();
      const passwordBuf = Buffer.from(masterPassword, 'utf-8');
      try {
        const verified = await anchor.verifyAndLoadAnchor(passwordBuf);
        if (!alreadyActive) {
          for (const participant of this.participants.values()) {
            await participant.onUnlock(passwordBuf, { vaultId: verified.vaultId });
          }
        }
        return this.activateSessionInternal({
          passwordBuf,
          vaultId: verified.vaultId,
          createdAt: verified.createdAt,
          autoLockMinutes: verified.autoLockMinutes,
          entryCount: verified.entryCount,
          scope: options?.scope ?? 'loopback',
          preserveExistingSessions: true
        });
      } catch (err) {
        zeroBuffer(passwordBuf);
        if (err instanceof VaultError && err.code === 'INVALID_PASSWORD') {
          this.recordPasswordVerificationFailure();
        }
        if (!alreadyActive) {
          this.anchor?.onLockAndZero();
          for (const participant of this.participants.values()) {
            participant.onLockAndZero();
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

    this.anchor?.onLockAndZero();
    for (const participant of this.participants.values()) {
      participant.onLockAndZero();
    }

    this.sessions.clear();
    this.vaultId = null;
    this.createdAt = null;
    this.expiresAtMs = null;
    if (reason) {
      this.lastLockedReason = reason;
    }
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

      const material = this.getActiveMaterialForStore();
      const prevMinutes = this.autoLockMinutes;
      this.autoLockMinutes = minutesCheck.data;
      try {
        await this.requireAnchor().persistAutoLockMinutes(material.passwordBuf, {
          vaultId: material.vaultId,
          createdAt: material.createdAt,
          autoLockMinutes: minutesCheck.data
        });
      } catch (err) {
        this.autoLockMinutes = prevMinutes;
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
      const anchor = this.requireAnchor();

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

      const currentPwdBuf = Buffer.from(input.currentPassword, 'utf-8');
      const newPwdBuf = Buffer.from(newPwdCheck.data, 'utf-8');
      const committedPlans: MasterPasswordReencryptPlan[] = [];

      try {
        const diskMeta = await anchor.verifyCurrentPasswordOnDisk(currentPwdBuf);
        const nowIso = new Date(this.nowMs()).toISOString();
        const vaultId = this.vaultId ?? diskMeta.vaultId;
        const createdAt = this.createdAt ?? diskMeta.createdAt;

        const plans: MasterPasswordReencryptPlan[] = [];
        plans.push(
          await anchor.prepareMasterPasswordChange(currentPwdBuf, newPwdBuf, {
            vaultId,
            createdAt,
            autoLockMinutes: this.autoLockMinutes,
            nowIso
          })
        );
        for (const participant of this.participants.values()) {
          const plan = await participant.prepareMasterPasswordChange(
            currentPwdBuf,
            newPwdBuf,
            { vaultId, nowIso }
          );
          if (plan) {
            plans.push(plan);
          }
        }

        for (const plan of plans) {
          await plan.commit();
          committedPlans.push(plan);
        }

        for (const plan of plans) {
          plan.activateInMemory();
        }

        const scope =
          options?.scope ?? this.findMatchingSessionScope(token) ?? 'loopback';
        return this.activateSessionInternal({
          passwordBuf: newPwdBuf,
          vaultId,
          createdAt,
          autoLockMinutes: this.autoLockMinutes,
          entryCount: anchor.getEntryCount() ?? 0,
          scope
        });
      } catch (err) {
        for (let i = committedPlans.length - 1; i >= 0; i -= 1) {
          await committedPlans[i].rollback().catch(() => undefined);
        }
        zeroBuffer(newPwdBuf);
        throw err;
      } finally {
        zeroBuffer(currentPwdBuf);
      }
    });
  }

  /**
   * Server-internal helper (NEVER exposed via HTTP/MCP): runs a callback with a
   * temporary copy of the currently unlocked master password buffer, zeroing it
   * immediately when the callback finishes. Returns null when locked.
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
   * Reload all encrypted stores from disk when an external sync pull updated
   * `.vault/*.enc.json` while the session is unlocked. If decryption fails
   * (e.g. master password was changed on another device), locks cleanly.
   */
  async reloadFromDiskIfUnlocked(): Promise<{
    reloaded: boolean;
    lockedDueToMismatch: boolean;
  }> {
    return this.runSerialized(async () => {
      this.checkAndExpireSessionIfNeeded();
      if (!this.passwordBuf || this.sessions.size === 0) {
        return { reloaded: false, lockedDueToMismatch: false };
      }
      try {
        const anchorMeta = await this.requireAnchor().onReloadFromDisk(this.passwordBuf);
        if (anchorMeta) {
          this.vaultId = anchorMeta.vaultId;
          this.createdAt = anchorMeta.createdAt;
          this.autoLockMinutes = anchorMeta.autoLockMinutes;
        }
        for (const participant of this.participants.values()) {
          await participant.onReloadFromDisk(this.passwordBuf);
        }
        return { reloaded: true, lockedDueToMismatch: false };
      } catch {
        this.lockAndZero('sync_password_changed');
        return { reloaded: false, lockedDueToMismatch: true };
      }
    });
  }

  async notifyParticipantsAfterRestore(
    passwordBuf: Buffer,
    meta: { vaultId: string }
  ): Promise<void> {
    for (const participant of this.participants.values()) {
      if (participant.onRestoreVerify) {
        await participant.onRestoreVerify(passwordBuf, meta);
      }
    }
  }
}
