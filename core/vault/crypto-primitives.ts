import crypto from 'node:crypto';
import type { VaultKdfParams } from './types.js';

export interface ScryptCostParams {
  N: number;
  r: number;
  p: number;
  keyLen?: 32;
  maxmem?: number;
}

export const DEFAULT_SCRYPT_PARAMS: Readonly<Required<ScryptCostParams>> = {
  N: 65_536,
  r: 8,
  p: 1,
  keyLen: 32,
  maxmem: 128 * 1024 * 1024
};

export const VAULT_SALT_BYTES = 32;
export const VAULT_IV_BYTES = 12;
export const VAULT_AUTH_TAG_BYTES = 16;

export function zeroBuffer(buf: Buffer | null | undefined): void {
  if (buf && Buffer.isBuffer(buf) && buf.length > 0) {
    buf.fill(0);
  }
}

export function generateVaultId(): string {
  return crypto.randomUUID();
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function timingSafeTokenEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const hashA = crypto.createHash('sha256').update(a, 'utf-8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf-8').digest();
  try {
    return crypto.timingSafeEqual(hashA, hashB);
  } finally {
    zeroBuffer(hashA);
    zeroBuffer(hashB);
  }
}

export function buildVaultAad(header: {
  format: string;
  version: number;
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

export async function deriveVaultKey(
  passwordBuf: Buffer,
  salt: Buffer,
  params?: Partial<ScryptCostParams>
): Promise<Buffer> {
  const N = params?.N ?? DEFAULT_SCRYPT_PARAMS.N;
  const r = params?.r ?? DEFAULT_SCRYPT_PARAMS.r;
  const p = params?.p ?? DEFAULT_SCRYPT_PARAMS.p;
  const keyLen = params?.keyLen ?? DEFAULT_SCRYPT_PARAMS.keyLen;
  const requiredMem = 128 * N * r;
  const maxmem = Math.max(
    params?.maxmem ?? DEFAULT_SCRYPT_PARAMS.maxmem,
    requiredMem * 2
  );

  return await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(passwordBuf, salt, keyLen, { N, r, p, maxmem }, (err, derivedKey) => {
      if (err) {
        reject(err);
      } else {
        resolve(derivedKey);
      }
    });
  });
}
