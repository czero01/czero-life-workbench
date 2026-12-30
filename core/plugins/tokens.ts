import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  SECRETS_DIR_MODE,
  SECRETS_DIR_NAME,
  SECRETS_FILE_MODE,
  ensureSecretsDir
} from '../connectors/secrets.js';
import { safeIdSchema } from '../schema/ids.js';
import { resolveSafeChild, withSpaceLock } from '../schema/paths.js';

export interface PluginTokenRecord {
  pluginId: string;
  token: string;
  createdAt: string;
}

export interface PluginTokenMeta {
  hasToken: boolean;
  preview?: string;
}

export function generatePluginIngestToken(): string {
  return `czp_${crypto.randomBytes(24).toString('hex')}`;
}

export function maskPluginToken(token: string): string {
  if (!token || token.length < 10) {
    return '••••';
  }
  return `${token.slice(0, 8)}••••${token.slice(-4)}`;
}

export function resolvePluginTokenFilePath(
  spaceDir: string,
  pluginId: string
): string {
  const validId = safeIdSchema.parse(pluginId);
  return resolveSafeChild(spaceDir, SECRETS_DIR_NAME, `plugin-${validId}.json`);
}

export async function readPluginTokenRecord(
  spaceDir: string,
  pluginId: string
): Promise<PluginTokenRecord | null> {
  const filePath = resolvePluginTokenFilePath(spaceDir, pluginId);
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<PluginTokenRecord>;
    if (typeof parsed.token !== 'string' || parsed.token.length < 16) {
      return null;
    }
    return {
      pluginId: typeof parsed.pluginId === 'string' ? parsed.pluginId : pluginId,
      token: parsed.token,
      createdAt:
        typeof parsed.createdAt === 'string'
          ? parsed.createdAt
          : new Date(0).toISOString()
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

export async function writePluginTokenRecord(
  spaceDir: string,
  pluginId: string,
  token: string
): Promise<PluginTokenRecord> {
  const validId = safeIdSchema.parse(pluginId);
  const filePath = resolvePluginTokenFilePath(spaceDir, validId);
  const record: PluginTokenRecord = {
    pluginId: validId,
    token,
    createdAt: new Date().toISOString()
  };

  await withSpaceLock(spaceDir, async () => {
    const dir = await ensureSecretsDir(spaceDir);
    const tmpName = `.tmp-ptok-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    const tmpPath = path.join(dir, tmpName);
    const payload = `${JSON.stringify(record, null, 2)}\n`;

    try {
      await fs.writeFile(tmpPath, payload, {
        encoding: 'utf-8',
        mode: SECRETS_FILE_MODE
      });
      try {
        await fs.chmod(tmpPath, SECRETS_FILE_MODE);
      } catch {
        // Ignore on filesystems without POSIX chmod
      }
      await fs.rename(tmpPath, filePath);
      try {
        await fs.chmod(filePath, SECRETS_FILE_MODE);
      } catch {
        // Ignore on filesystems without POSIX chmod
      }
      try {
        await fs.chmod(dir, SECRETS_DIR_MODE);
      } catch {
        // Ignore on filesystems without POSIX chmod
      }
    } catch (err) {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
  });

  return record;
}

export async function deletePluginTokenRecord(
  spaceDir: string,
  pluginId: string
): Promise<void> {
  const filePath = resolvePluginTokenFilePath(spaceDir, pluginId);
  await withSpaceLock(spaceDir, async () => {
    await fs.rm(filePath, { force: true });
  });
}

export async function getPluginTokenMeta(
  spaceDir: string,
  pluginId: string
): Promise<PluginTokenMeta> {
  try {
    const rec = await readPluginTokenRecord(spaceDir, pluginId);
    if (!rec) {
      return { hasToken: false };
    }
    return {
      hasToken: true,
      preview: maskPluginToken(rec.token)
    };
  } catch {
    return { hasToken: false };
  }
}

export async function verifyPluginIngestToken(
  spaceDir: string,
  pluginId: string,
  candidateToken: string | null | undefined
): Promise<boolean> {
  if (!candidateToken || typeof candidateToken !== 'string') {
    return false;
  }
  const trimmed = candidateToken.trim();
  if (trimmed.length < 16) {
    return false;
  }
  const record = await readPluginTokenRecord(spaceDir, pluginId);
  if (!record) {
    return false;
  }
  const expectedBuf = Buffer.from(record.token, 'utf-8');
  const candidateBuf = Buffer.from(trimmed, 'utf-8');
  if (expectedBuf.length !== candidateBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, candidateBuf);
}
