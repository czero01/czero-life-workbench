import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {
  listSecretConnectorIds,
  readConnectorSecrets,
  resolveSecretFilePath,
  writeConnectorSecrets
} from '../connectors/secrets.js';
import { safeIdSchema } from '../schema/ids.js';
import {
  DEFAULT_SCRYPT_PARAMS,
  VAULT_AUTH_TAG_BYTES,
  VAULT_IV_BYTES,
  VAULT_SALT_BYTES,
  deriveVaultKey,
  generateVaultId,
  zeroBuffer,
  type ScryptCostParams
} from '../vault/crypto.js';
import {
  FEISHU_SYNC_SECRET_ID,
  SECRETS_SYNC_ENVELOPE_FORMAT,
  SECRETS_SYNC_ENVELOPE_VERSION,
  SecretsSyncEncryptedEnvelopeSchema,
  SecretsSyncPlaintextPayloadSchema,
  FeishuSyncError,
  type SecretsSyncEncryptedEnvelope,
  type SecretsSyncPlaintextPayload
} from './types.js';
import type { VaultKdfParams } from '../vault/types.js';

/**
 * Secrets excluded from cross-device encrypted secrets bundle.
 * `feishu-sync` holds single-use rotating OAuth refresh_tokens bound to this machine;
 * sharing it across devices would invalidate the other machine's session.
 */
export const EXCLUDED_SYNC_SECRET_IDS = new Set<string>([FEISHU_SYNC_SECRET_ID]);

function buildSecretsSyncAad(header: {
  format: typeof SECRETS_SYNC_ENVELOPE_FORMAT;
  version: typeof SECRETS_SYNC_ENVELOPE_VERSION;
  vaultId: string;
  kdf: VaultKdfParams;
}): Buffer {
  const canonical = JSON.stringify({
    format: header.format,
    version: header.version,
    vaultId: header.vaultId,
    kdf: {
      algorithm: header.kdf.algorithm,
      N: header.kdf.N,
      r: header.kdf.r,
      p: header.kdf.p,
      keyLen: header.kdf.keyLen,
      salt: header.kdf.salt
    }
  });
  return Buffer.from(canonical, 'utf-8');
}

export async function listSyncableSecretConnectorIds(spaceDir: string): Promise<string[]> {
  const allIds = await listSecretConnectorIds(spaceDir);
  return allIds.filter((id) => !EXCLUDED_SYNC_SECRET_IDS.has(id));
}

/**
 * Compute a metadata-only fingerprint (connectorId + file size + mtimeMs) of syncable `.secrets`
 * so the sync engine can detect local secret edits without reading or hashing plaintext secrets.
 */
export async function computeSyncableSecretsFingerprint(spaceDir: string): Promise<{
  fingerprint: string;
  connectorIds: string[];
}> {
  const ids = await listSyncableSecretConnectorIds(spaceDir);
  const parts: string[] = [];
  for (const id of ids) {
    try {
      const stat = await fs.stat(resolveSecretFilePath(spaceDir, id));
      parts.push(`${id}:${stat.size}:${Math.floor(stat.mtimeMs)}`);
    } catch {
      // ignore disappeared file
    }
  }
  const digest = crypto.createHash('sha256').update(parts.join('|'), 'utf-8').digest('hex');
  return { fingerprint: digest, connectorIds: ids };
}

export async function encryptConnectorSecretsBundle(
  spaceDir: string,
  passwordBuf: Buffer,
  options?: {
    vaultId?: string;
    createdAt?: string;
    updatedAt?: string;
    scryptParams?: Partial<ScryptCostParams>;
  }
): Promise<{
  envelope: SecretsSyncEncryptedEnvelope | null;
  connectorIds: string[];
}> {
  const ids = await listSyncableSecretConnectorIds(spaceDir);
  const connectors: Record<string, Record<string, string>> = {};

  for (const id of ids) {
    const map = await readConnectorSecrets(spaceDir, id);
    if (Object.keys(map).length > 0) {
      connectors[id] = map;
    }
  }

  const connectorIds = Object.keys(connectors).sort();
  if (connectorIds.length === 0) {
    return { envelope: null, connectorIds: [] };
  }

  const nowIso = options?.updatedAt ?? new Date().toISOString();
  const payload: SecretsSyncPlaintextPayload = SecretsSyncPlaintextPayloadSchema.parse({
    schemaVersion: 1,
    updatedAt: nowIso,
    connectors
  });

  const N = options?.scryptParams?.N ?? DEFAULT_SCRYPT_PARAMS.N;
  const r = options?.scryptParams?.r ?? DEFAULT_SCRYPT_PARAMS.r;
  const p = options?.scryptParams?.p ?? DEFAULT_SCRYPT_PARAMS.p;
  const salt = crypto.randomBytes(VAULT_SALT_BYTES);
  const iv = crypto.randomBytes(VAULT_IV_BYTES);
  const vaultId = options?.vaultId ?? generateVaultId();

  const kdf: VaultKdfParams = {
    algorithm: 'scrypt',
    N,
    r,
    p,
    keyLen: 32,
    salt: salt.toString('base64')
  };

  const aad = buildSecretsSyncAad({
    format: SECRETS_SYNC_ENVELOPE_FORMAT,
    version: SECRETS_SYNC_ENVELOPE_VERSION,
    vaultId,
    kdf
  });

  let key: Buffer | null = null;
  let plaintextBuf: Buffer | null = null;

  try {
    key = await deriveVaultKey(passwordBuf, salt, { N, r, p, keyLen: 32 });
    plaintextBuf = Buffer.from(JSON.stringify(payload), 'utf-8');

    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
      authTagLength: VAULT_AUTH_TAG_BYTES
    });
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const envelope: SecretsSyncEncryptedEnvelope = {
      format: SECRETS_SYNC_ENVELOPE_FORMAT,
      version: SECRETS_SYNC_ENVELOPE_VERSION,
      vaultId,
      createdAt: options?.createdAt ?? nowIso,
      updatedAt: nowIso,
      connectorIds,
      kdf,
      cipher: {
        algorithm: 'aes-256-gcm',
        iv: iv.toString('base64'),
        authTag: authTag.toString('base64')
      },
      ciphertext: encrypted.toString('base64')
    };

    return { envelope, connectorIds };
  } finally {
    zeroBuffer(key);
    zeroBuffer(plaintextBuf);
  }
}

export async function decryptConnectorSecretsBundle(
  rawEnvelope: unknown,
  passwordBuf: Buffer
): Promise<{
  envelope: SecretsSyncEncryptedEnvelope;
  payload: SecretsSyncPlaintextPayload;
}> {
  const parsed = SecretsSyncEncryptedEnvelopeSchema.safeParse(rawEnvelope);
  if (!parsed.success) {
    throw new FeishuSyncError(
      'VALIDATION_ERROR',
      '云端加密连接器密钥包格式无效或已损坏。',
      400,
      { issues: parsed.error.issues }
    );
  }

  const envelope = parsed.data;
  const salt = Buffer.from(envelope.kdf.salt, 'base64');
  const iv = Buffer.from(envelope.cipher.iv, 'base64');
  const authTag = Buffer.from(envelope.cipher.authTag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');

  if (
    salt.length < 16 ||
    iv.length !== VAULT_IV_BYTES ||
    authTag.length !== VAULT_AUTH_TAG_BYTES ||
    ciphertext.length === 0
  ) {
    throw new FeishuSyncError('VALIDATION_ERROR', '加密连接器密钥包参数长度异常。', 400);
  }

  if (128 * envelope.kdf.N * envelope.kdf.r > 256 * 1024 * 1024) {
    throw new FeishuSyncError(
      'VALIDATION_ERROR',
      '加密连接器密钥包 KDF 参数超出安全内存上限。',
      400
    );
  }

  const aad = buildSecretsSyncAad({
    format: envelope.format,
    version: envelope.version,
    vaultId: envelope.vaultId,
    kdf: envelope.kdf
  });

  let key: Buffer | null = null;
  let decryptedBuf: Buffer | null = null;

  try {
    key = await deriveVaultKey(passwordBuf, salt, {
      N: envelope.kdf.N,
      r: envelope.kdf.r,
      p: envelope.kdf.p,
      keyLen: envelope.kdf.keyLen
    });

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: VAULT_AUTH_TAG_BYTES
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);

    decryptedBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const json = JSON.parse(decryptedBuf.toString('utf-8')) as unknown;
    const payloadCheck = SecretsSyncPlaintextPayloadSchema.safeParse(json);
    if (!payloadCheck.success) {
      throw new FeishuSyncError('VALIDATION_ERROR', '连接器密钥包解密后结构异常。', 400);
    }

    return { envelope, payload: payloadCheck.data };
  } catch (err) {
    if (err instanceof FeishuSyncError) {
      throw err;
    }
    throw new FeishuSyncError(
      'INVALID_MASTER_PASSWORD',
      '主密码错误或云端连接器密钥包已被篡改。',
      401
    );
  } finally {
    zeroBuffer(key);
    zeroBuffer(decryptedBuf);
  }
}

export async function applyDecryptedConnectorSecrets(
  spaceDir: string,
  connectors: Record<string, Record<string, string>>,
  mode: 'merge' | 'replace' = 'merge'
): Promise<string[]> {
  const applied: string[] = [];

  for (const [connectorId, incoming] of Object.entries(connectors)) {
    if (EXCLUDED_SYNC_SECRET_IDS.has(connectorId)) {
      continue;
    }
    if (!safeIdSchema.safeParse(connectorId).success) {
      continue;
    }

    const nextSecrets =
      mode === 'merge'
        ? { ...(await readConnectorSecrets(spaceDir, connectorId)), ...incoming }
        : { ...incoming };

    if (Object.keys(nextSecrets).length > 0) {
      await writeConnectorSecrets(spaceDir, connectorId, nextSecrets);
      applied.push(connectorId);
    }
  }

  return applied.sort();
}
