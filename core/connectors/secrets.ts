import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { safeIdSchema } from '../schema/ids.js';
import { resolveSafeChild, withSpaceLock } from '../schema/paths.js';
import {
  getManifestSecretKeys,
  type ConnectorManifest,
  type MaskedSecretFieldSummary,
  type MaskedSecretsSummary
} from './types.js';

export const SECRETS_DIR_NAME = '.secrets' as const;
export const SECRETS_DIR_MODE = 0o700;
export const SECRETS_FILE_MODE = 0o600;

const MASK_PREFIX = '••••';

export function resolveSecretsDir(spaceDir: string): string {
  return resolveSafeChild(spaceDir, SECRETS_DIR_NAME);
}

export function resolveSecretFilePath(spaceDir: string, connectorId: string): string {
  const validId = safeIdSchema.parse(connectorId);
  return resolveSafeChild(spaceDir, SECRETS_DIR_NAME, `${validId}.json`);
}

export async function ensureSecretsDir(spaceDir: string): Promise<string> {
  const dir = resolveSecretsDir(spaceDir);
  await fs.mkdir(dir, { recursive: true, mode: SECRETS_DIR_MODE });
  try {
    await fs.chmod(dir, SECRETS_DIR_MODE);
  } catch {
    // Windows filesystems may ignore POSIX chmod bits
  }
  return dir;
}

function normalizeSecretMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && value.length > 0) {
      result[key] = value;
    }
  }
  return result;
}

export async function readConnectorSecrets(
  spaceDir: string,
  connectorId: string
): Promise<Record<string, string>> {
  const filePath = resolveSecretFilePath(spaceDir, connectorId);
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as unknown;
    return normalizeSecretMap(parsed);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw err;
  }
}

export async function writeConnectorSecrets(
  spaceDir: string,
  connectorId: string,
  secrets: Record<string, string>
): Promise<void> {
  const validId = safeIdSchema.parse(connectorId);
  const filePath = resolveSecretFilePath(spaceDir, validId);
  const normalized = normalizeSecretMap(secrets);

  await withSpaceLock(spaceDir, async () => {
    const dir = await ensureSecretsDir(spaceDir);
    const tmpName = `.tmp-sec-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
    const tmpPath = path.join(dir, tmpName);
    const payload = `${JSON.stringify(normalized, null, 2)}\n`;

    try {
      await fs.writeFile(tmpPath, payload, { encoding: 'utf-8', mode: SECRETS_FILE_MODE });
      try {
        await fs.chmod(tmpPath, SECRETS_FILE_MODE);
      } catch {
        // Ignore on platforms without POSIX chmod
      }
      await fs.rename(tmpPath, filePath);
      try {
        await fs.chmod(filePath, SECRETS_FILE_MODE);
      } catch {
        // Ignore on platforms without POSIX chmod
      }
    } catch (err) {
      await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
  });
}

export function isMaskedPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.startsWith(MASK_PREFIX) || /^\*{4,}/.test(trimmed);
}

export async function mergeConnectorSecrets(
  spaceDir: string,
  connectorId: string,
  patch: Record<string, string | null | undefined>
): Promise<Record<string, string>> {
  const validId = safeIdSchema.parse(connectorId);
  return withSpaceLock(spaceDir, async () => {
    const current = await readConnectorSecrets(spaceDir, validId);
    const next: Record<string, string> = { ...current };

    for (const [key, value] of Object.entries(patch)) {
      if (value === null) {
        delete next[key];
      } else if (typeof value === 'string') {
        if (value.length === 0 || isMaskedPlaceholder(value)) {
          // Keep existing stored secret if form re-submitted empty or masked preview
          continue;
        }
        next[key] = value;
      }
    }

    await writeConnectorSecrets(spaceDir, validId, next);
    return next;
  });
}

export async function deleteConnectorSecrets(
  spaceDir: string,
  connectorId: string
): Promise<void> {
  const filePath = resolveSecretFilePath(spaceDir, connectorId);
  await withSpaceLock(spaceDir, async () => {
    await fs.rm(filePath, { force: true });
  });
}

export async function hasConnectorSecrets(
  spaceDir: string,
  connectorId: string
): Promise<boolean> {
  const secrets = await readConnectorSecrets(spaceDir, connectorId);
  return Object.keys(secrets).length > 0;
}

export async function listSecretConnectorIds(spaceDir: string): Promise<string[]> {
  const dir = resolveSecretsDir(spaceDir);
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const ids: string[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.startsWith('.')) {
        continue;
      }
      const id = entry.name.slice(0, -5);
      if (safeIdSchema.safeParse(id).success) {
        ids.push(id);
      }
    }
    return ids.sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw err;
  }
}

export function maskSecretValue(value: string): string {
  if (!value || value.length === 0) {
    return '';
  }
  if (value.length <= 4) {
    return MASK_PREFIX;
  }
  if (value.length <= 8) {
    return `${MASK_PREFIX}${value.slice(-2)}`;
  }
  return `${MASK_PREFIX}${value.slice(-4)}`;
}

export function maskSecrets(
  secrets: Record<string, string> | null | undefined
): MaskedSecretsSummary {
  if (!secrets) {
    return { hasSecret: false, maskedPreview: '', keys: {} };
  }

  const keys: Record<string, MaskedSecretFieldSummary> = {};
  const previews: string[] = [];

  for (const [key, value] of Object.entries(secrets)) {
    if (typeof value === 'string' && value.length > 0) {
      const masked = maskSecretValue(value);
      keys[key] = { hasSecret: true, maskedPreview: masked };
      previews.push(masked);
    }
  }

  if (previews.length === 0) {
    return { hasSecret: false, maskedPreview: '', keys: {} };
  }

  return {
    hasSecret: true,
    maskedPreview: previews.length === 1 ? previews[0] : `${previews[0]} (+${previews.length - 1})`,
    keys
  };
}

export function redactSecretsFromText(
  text: string,
  secrets: Record<string, string> | null | undefined
): string {
  if (!text || !secrets) {
    return text;
  }
  let safe = text;
  for (const value of Object.values(secrets)) {
    if (typeof value === 'string' && value.length >= 3) {
      safe = safe.split(value).join('[REDACTED]');
    }
  }
  return safe;
}

export function splitConfigAndSecrets(
  manifest: ConnectorManifest,
  rawSettings: Record<string, unknown> | undefined,
  explicitSecrets?: Record<string, string | null | undefined>
): {
  cleanSettings: Record<string, unknown>;
  secretPatch: Record<string, string | null | undefined>;
} {
  const secretKeys = getManifestSecretKeys(manifest);
  const cleanSettings: Record<string, unknown> = {};
  const secretPatch: Record<string, string | null | undefined> = {};

  if (rawSettings) {
    for (const [key, value] of Object.entries(rawSettings)) {
      if (secretKeys.has(key)) {
        if (value === null) {
          secretPatch[key] = null;
        } else if (typeof value === 'string') {
          secretPatch[key] = value;
        }
      } else if (key === 'accounts' && Array.isArray(value)) {
        // Defense in depth: strip any accidentally embedded secret fields inside multi-account arrays
        cleanSettings[key] = value.map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
          const sanitized: Record<string, unknown> = {};
          for (const [accKey, accVal] of Object.entries(item as Record<string, unknown>)) {
            if (
              secretKeys.has(accKey) ||
              /^(?:authCode|password|appSecret|archivePrivateKey|webhookToken)/i.test(accKey)
            ) {
              continue;
            }
            sanitized[accKey] = accVal;
          }
          return sanitized;
        });
      } else {
        cleanSettings[key] = value;
      }
    }
  }

  if (explicitSecrets) {
    for (const [key, value] of Object.entries(explicitSecrets)) {
      secretPatch[key] = value;
    }
  }

  return { cleanSettings, secretPatch };
}
