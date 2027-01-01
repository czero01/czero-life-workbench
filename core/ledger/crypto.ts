import crypto from 'node:crypto';
import {
  buildVaultAad,
  DEFAULT_SCRYPT_PARAMS,
  deriveVaultKey,
  VAULT_AUTH_TAG_BYTES,
  VAULT_IV_BYTES,
  VAULT_SALT_BYTES,
  zeroBuffer,
  type ScryptCostParams
} from '../vault/crypto-primitives.js';
import { VaultError, type VaultKdfParams } from '../vault/types.js';
import {
  VAULT_BILLS_FORMAT,
  VAULT_BILLS_VERSION,
  VaultBillsEncryptedEnvelopeSchema,
  VaultBillsPlaintextPayloadSchema,
  type VaultBillsEncryptedEnvelope,
  type VaultBillsPlaintextPayload
} from './types.js';

export async function encryptVaultBillsPayload(
  payload: VaultBillsPlaintextPayload,
  passwordBuf: Buffer,
  meta: {
    vaultId: string;
    createdAt: string;
    updatedAt: string;
    scryptParams?: Partial<ScryptCostParams>;
  }
): Promise<VaultBillsEncryptedEnvelope> {
  const validatedPayload = VaultBillsPlaintextPayloadSchema.parse(payload);

  const N = meta.scryptParams?.N ?? DEFAULT_SCRYPT_PARAMS.N;
  const r = meta.scryptParams?.r ?? DEFAULT_SCRYPT_PARAMS.r;
  const p = meta.scryptParams?.p ?? DEFAULT_SCRYPT_PARAMS.p;
  const salt = crypto.randomBytes(VAULT_SALT_BYTES);
  const iv = crypto.randomBytes(VAULT_IV_BYTES);

  const kdf: VaultKdfParams = {
    algorithm: 'scrypt',
    N,
    r,
    p,
    keyLen: 32,
    salt: salt.toString('base64')
  };

  const aad = buildVaultAad({
    format: VAULT_BILLS_FORMAT,
    version: VAULT_BILLS_VERSION,
    vaultId: meta.vaultId,
    kdf
  });

  let key: Buffer | null = null;
  let plaintextBuf: Buffer | null = null;

  try {
    key = await deriveVaultKey(passwordBuf, salt, { N, r, p, keyLen: 32 });
    plaintextBuf = Buffer.from(JSON.stringify(validatedPayload), 'utf-8');

    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
      authTagLength: VAULT_AUTH_TAG_BYTES
    });
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      format: VAULT_BILLS_FORMAT,
      version: VAULT_BILLS_VERSION,
      vaultId: meta.vaultId,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      kdf,
      cipher: {
        algorithm: 'aes-256-gcm',
        iv: iv.toString('base64'),
        authTag: authTag.toString('base64')
      },
      ciphertext: encrypted.toString('base64')
    };
  } finally {
    zeroBuffer(key);
    zeroBuffer(plaintextBuf);
  }
}

export async function decryptVaultBillsEnvelope(
  rawEnvelope: unknown,
  passwordBuf: Buffer
): Promise<{
  envelope: VaultBillsEncryptedEnvelope;
  payload: VaultBillsPlaintextPayload;
}> {
  const parsedEnv = VaultBillsEncryptedEnvelopeSchema.safeParse(rawEnvelope);
  if (!parsedEnv.success) {
    throw new VaultError(
      'CORRUPT_ENVELOPE',
      '加密账单密文文件格式无效或已损坏。',
      400,
      { issues: parsedEnv.error.issues }
    );
  }

  const envelope = parsedEnv.data;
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
    throw new VaultError(
      'CORRUPT_ENVELOPE',
      '加密账单参数长度异常，已拒绝解密。',
      400
    );
  }

  if (128 * envelope.kdf.N * envelope.kdf.r > 256 * 1024 * 1024) {
    throw new VaultError(
      'CORRUPT_ENVELOPE',
      '加密账单 KDF 参数超出安全内存上限，已拒绝解密。',
      400
    );
  }

  const aad = buildVaultAad({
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
    const parsedJson = JSON.parse(decryptedBuf.toString('utf-8')) as unknown;
    const payloadCheck = VaultBillsPlaintextPayloadSchema.safeParse(parsedJson);
    if (!payloadCheck.success) {
      throw new VaultError(
        'CORRUPT_ENVELOPE',
        '加密账单解密后数据结构异常。',
        400,
        { issues: payloadCheck.error.issues }
      );
    }

    return {
      envelope,
      payload: payloadCheck.data
    };
  } catch (err) {
    if (err instanceof VaultError) {
      throw err;
    }
    throw new VaultError(
      'INVALID_PASSWORD',
      '主密码与加密账单不匹配，或加密账单文件已被篡改。',
      401
    );
  } finally {
    zeroBuffer(key);
    zeroBuffer(decryptedBuf);
  }
}
