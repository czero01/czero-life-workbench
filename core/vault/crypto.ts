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
} from './crypto-primitives.js';
import {
  VAULT_FORMAT,
  VAULT_VERSION,
  VaultEncryptedEnvelopeSchema,
  VaultError,
  VaultPlaintextPayloadSchema,
  type VaultEncryptedEnvelope,
  type VaultKdfParams,
  type VaultPlaintextPayload
} from './types.js';

export {
  buildVaultAad,
  DEFAULT_SCRYPT_PARAMS,
  deriveVaultKey,
  generateSessionToken,
  generateVaultId,
  timingSafeTokenEqual,
  VAULT_AUTH_TAG_BYTES,
  VAULT_IV_BYTES,
  VAULT_SALT_BYTES,
  zeroBuffer,
  type ScryptCostParams
} from './crypto-primitives.js';

export {
  decryptVaultBillsEnvelope,
  encryptVaultBillsPayload
} from '../ledger/crypto.js';

export async function encryptVaultPayload(
  payload: VaultPlaintextPayload,
  passwordBuf: Buffer,
  meta: {
    vaultId: string;
    createdAt: string;
    updatedAt: string;
    scryptParams?: Partial<ScryptCostParams>;
  }
): Promise<VaultEncryptedEnvelope> {
  const validatedPayload = VaultPlaintextPayloadSchema.parse(payload);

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
    format: VAULT_FORMAT,
    version: VAULT_VERSION,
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
      format: VAULT_FORMAT,
      version: VAULT_VERSION,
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

export async function decryptVaultEnvelope(
  rawEnvelope: unknown,
  passwordBuf: Buffer
): Promise<{
  envelope: VaultEncryptedEnvelope;
  payload: VaultPlaintextPayload;
}> {
  const parsedEnv = VaultEncryptedEnvelopeSchema.safeParse(rawEnvelope);
  if (!parsedEnv.success) {
    throw new VaultError(
      'CORRUPT_ENVELOPE',
      '密钥库密文文件格式无效或已损坏。',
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
      '密钥库加密参数长度异常，已拒绝解密。',
      400
    );
  }

  // Bound scrypt memory to prevent hostile crafted backup DoS
  if (128 * envelope.kdf.N * envelope.kdf.r > 256 * 1024 * 1024) {
    throw new VaultError(
      'CORRUPT_ENVELOPE',
      '密钥库 KDF 参数超出安全内存上限，已拒绝解密。',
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
    const payloadCheck = VaultPlaintextPayloadSchema.safeParse(parsedJson);
    if (!payloadCheck.success) {
      throw new VaultError(
        'CORRUPT_ENVELOPE',
        '密钥库解密后数据结构异常。',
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
      '主密码错误或密钥库文件已被篡改。',
      401
    );
  } finally {
    zeroBuffer(key);
    zeroBuffer(decryptedBuf);
  }
}

export function maskVaultSecret(value: string): string {
  if (!value) return '••••••••';
  if (value.includes('\n') || value.includes('\r')) {
    const lineCount = value.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
    return `••••••（多行密钥 · ${lineCount} 行）`;
  }
  if (value.length <= 5) {
    return '••••••••';
  }
  if (value.length <= 9) {
    return `••••••${value.slice(-2)}`;
  }
  return `••••••${value.slice(-4)}`;
}
