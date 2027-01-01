import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { StoredMemberSessionSecret } from './types.js';

const ACCOUNT_SECRET_FILENAME = 'czero-account.json';

export function resolveMemberAccountSecretPath(spaceDir: string): string {
  return path.join(path.resolve(spaceDir), '.secrets', ACCOUNT_SECRET_FILENAME);
}

export async function readMemberAccountSecret(
  spaceDir: string
): Promise<StoredMemberSessionSecret | null> {
  const filePath = resolveMemberAccountSecretPath(spaceDir);
  if (!fsSync.existsSync(filePath)) {
    return null;
  }
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StoredMemberSessionSecret>;
    if (!parsed || typeof parsed.sessionToken !== 'string' || !parsed.sessionToken.trim()) {
      return null;
    }
    return {
      schemaVersion: '1.0.0',
      sessionToken: parsed.sessionToken.trim(),
      sessionExpiresAt:
        typeof parsed.sessionExpiresAt === 'string' ? parsed.sessionExpiresAt : null,
      user: parsed.user && typeof parsed.user === 'object' ? parsed.user : null,
      freeCommunity:
        parsed.freeCommunity && typeof parsed.freeCommunity === 'object'
          ? parsed.freeCommunity
          : undefined,
      membershipUrl:
        typeof parsed.membershipUrl === 'string' ? parsed.membershipUrl : undefined,
      updatedAt:
        typeof parsed.updatedAt === 'string'
          ? parsed.updatedAt
          : new Date().toISOString()
    };
  } catch {
    return null;
  }
}

export async function writeMemberAccountSecret(
  spaceDir: string,
  secret: StoredMemberSessionSecret
): Promise<void> {
  const filePath = resolveMemberAccountSecretPath(spaceDir);
  const secretsDir = path.dirname(filePath);
  await fs.mkdir(secretsDir, { recursive: true, mode: 0o700 });
  try {
    await fs.chmod(secretsDir, 0o700);
  } catch {
    // ignore on non-POSIX filesystems
  }

  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(secret, null, 2)}\n`, {
    encoding: 'utf-8',
    mode: 0o600
  });
  await fs.rename(tmpPath, filePath);
  try {
    await fs.chmod(filePath, 0o600);
  } catch {
    // ignore on non-POSIX filesystems
  }
}

export async function deleteMemberAccountSecret(spaceDir: string): Promise<void> {
  const filePath = resolveMemberAccountSecretPath(spaceDir);
  await fs.rm(filePath, { force: true }).catch(() => undefined);
}
