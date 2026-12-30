import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  VaultAutoLockMinutesSchema,
  VaultCategorySchema,
  VaultError,
  VaultPlaintextExportFormatSchema,
  type VaultSessionManager
} from '../vault/index.js';
import {
  assertLoopbackRequest,
  readJsonBody
} from './http-utils.js';

export const VAULT_SESSION_HEADER = 'x-czero-vault-token';
const MAX_VAULT_BACKUP_BODY_BYTES = 4 * 1024 * 1024;

export interface HandleVaultApiRequestParams {
  req: IncomingMessage;
  res: ServerResponse;
  pathname: string;
  method?: string;
  searchParams?: URLSearchParams;
  vaultManager: VaultSessionManager;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
}

const InitVaultBodySchema = z.object({
  masterPassword: z.string(),
  autoLockMinutes: VaultAutoLockMinutesSchema.optional()
});

const UnlockVaultBodySchema = z.object({
  masterPassword: z.string()
});

const UpdateSettingsBodySchema = z.object({
  autoLockMinutes: VaultAutoLockMinutesSchema
});

const ChangePasswordBodySchema = z.object({
  currentPassword: z.string(),
  newPassword: z.string()
});

const RestoreBackupBodySchema = z.object({
  envelope: z.unknown(),
  masterPassword: z.string(),
  overwriteExisting: z.boolean().optional()
});

const ExportPlaintextBodySchema = z.object({
  masterPassword: z.string(),
  acknowledgePlaintextRisk: z.boolean(),
  format: VaultPlaintextExportFormatSchema.optional()
});

function sendVaultJson(
  res: ServerResponse,
  statusCode: number,
  data: unknown,
  extraHeaders?: Record<string, string>
): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, private, max-age=0',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Content-Type-Options': 'nosniff',
    ...(extraHeaders ?? {})
  });
  res.end(body);
}

function sendVaultError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
  extraHeaders?: Record<string, string>
): void {
  sendVaultJson(
    res,
    statusCode,
    {
      ok: false,
      error: {
        code,
        message,
        ...(extra ?? {})
      }
    },
    extraHeaders
  );
}

function extractVaultToken(req: IncomingMessage): string | undefined {
  const raw = req.headers[VAULT_SESSION_HEADER];
  const token = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = token?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function isDisallowedMutationContentType(req: IncomingMessage): boolean {
  const raw = req.headers['content-type'];
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header) return false;
  const mime = header.split(';')[0]?.trim().toLowerCase();
  return mime !== 'application/json';
}

export async function handleVaultApiRequest(
  params: HandleVaultApiRequestParams
): Promise<boolean> {
  const { req, res, pathname, vaultManager } = params;
  if (!pathname.startsWith('/api/vault')) {
    return false;
  }

  const method = (params.method ?? req.method ?? 'GET').toUpperCase();
  let searchParams = params.searchParams;
  if (!searchParams) {
    try {
      searchParams = new URL(req.url ?? pathname, 'http://127.0.0.1').searchParams;
    } catch {
      searchParams = new URLSearchParams();
    }
  }

  // Mandatory loopback + anti-CSRF enforcement on EVERY /api/vault/* endpoint
  const loopback = assertLoopbackRequest(req, {
    resolveRemoteAddress: params.resolveRemoteAddress
  });
  if (!loopback.ok) {
    sendVaultError(res, loopback.status, loopback.code, loopback.message);
    return true;
  }

  if (
    (method === 'POST' || method === 'PATCH' || method === 'PUT') &&
    isDisallowedMutationContentType(req)
  ) {
    sendVaultError(
      res,
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      '密钥库写入接口仅接受 application/json 请求。'
    );
    return true;
  }

  const token = extractVaultToken(req);

  try {
    // GET /api/vault/status
    if (method === 'GET' && pathname === '/api/vault/status') {
      const status = await vaultManager.getStatus(token);
      sendVaultJson(res, 200, {
        ok: true,
        ...status
      });
      return true;
    }

    // POST /api/vault/init
    if (method === 'POST' && pathname === '/api/vault/init') {
      const body = await readJsonBody(req);
      const parsed = InitVaultBodySchema.safeParse(body);
      if (!parsed.success) {
        sendVaultError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? '初始化参数无效。',
          { issues: parsed.error.issues }
        );
        return true;
      }
      const result = await vaultManager.initialize(parsed.data);
      sendVaultJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    // POST /api/vault/unlock
    if (method === 'POST' && pathname === '/api/vault/unlock') {
      const body = await readJsonBody(req);
      const parsed = UnlockVaultBodySchema.safeParse(body);
      if (!parsed.success) {
        sendVaultError(res, 400, 'VALIDATION_ERROR', '请输入主密码。', {
          issues: parsed.error.issues
        });
        return true;
      }
      const result = await vaultManager.unlock(parsed.data.masterPassword);
      sendVaultJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    // POST /api/vault/lock
    if (method === 'POST' && pathname === '/api/vault/lock') {
      vaultManager.lock('manual');
      sendVaultJson(res, 200, {
        ok: true,
        unlocked: false
      });
      return true;
    }

    // GET /api/vault/entries
    if (method === 'GET' && pathname === '/api/vault/entries') {
      const rawCategory = searchParams.get('category')?.trim();
      let category;
      if (rawCategory && rawCategory !== 'all') {
        const catCheck = VaultCategorySchema.safeParse(rawCategory);
        if (!catCheck.success) {
          sendVaultError(res, 400, 'VALIDATION_ERROR', `无效的分类筛选 "${rawCategory}"。`);
          return true;
        }
        category = catCheck.data;
      }
      const query = searchParams.get('q') ?? searchParams.get('query') ?? undefined;
      const favoriteOnly = searchParams.get('favorite') === 'true';

      const result = await vaultManager.listEntries(token, {
        category,
        query,
        favoriteOnly
      });
      sendVaultJson(res, 200, {
        ok: true,
        entries: result.entries,
        total: result.entries.length,
        expiresAt: result.expiresAt
      });
      return true;
    }

    // POST /api/vault/entries
    if (method === 'POST' && pathname === '/api/vault/entries') {
      const body = await readJsonBody(req);
      const result = await vaultManager.createEntry(token, body);
      sendVaultJson(res, 201, {
        ok: true,
        entry: result.entry,
        expiresAt: result.expiresAt
      });
      return true;
    }

    // POST /api/vault/entries/:id/reveal
    const revealMatch = /^\/api\/vault\/entries\/([^/]+)\/reveal$/.exec(pathname);
    if (method === 'POST' && revealMatch) {
      const entryId = revealMatch[1];
      const revealed = await vaultManager.revealEntry(token, entryId);
      sendVaultJson(res, 200, {
        ok: true,
        ...revealed
      });
      return true;
    }

    // PATCH / DELETE /api/vault/entries/:id
    const entryMatch = /^\/api\/vault\/entries\/([^/]+)$/.exec(pathname);
    if (entryMatch) {
      const entryId = entryMatch[1];
      if (method === 'PATCH') {
        const body = await readJsonBody(req);
        const result = await vaultManager.updateEntry(token, entryId, body);
        sendVaultJson(res, 200, {
          ok: true,
          entry: result.entry,
          expiresAt: result.expiresAt
        });
        return true;
      }
      if (method === 'DELETE') {
        const result = await vaultManager.deleteEntry(token, entryId);
        sendVaultJson(res, 200, {
          ok: true,
          deletedId: result.deletedId,
          expiresAt: result.expiresAt
        });
        return true;
      }
    }

    // PATCH /api/vault/settings
    if (method === 'PATCH' && pathname === '/api/vault/settings') {
      const body = await readJsonBody(req);
      const parsed = UpdateSettingsBodySchema.safeParse(body);
      if (!parsed.success) {
        sendVaultError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? '设置参数无效。',
          { issues: parsed.error.issues }
        );
        return true;
      }
      const result = await vaultManager.updateSettings(token, parsed.data);
      sendVaultJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    // POST /api/vault/change-password
    if (method === 'POST' && pathname === '/api/vault/change-password') {
      const body = await readJsonBody(req);
      const parsed = ChangePasswordBodySchema.safeParse(body);
      if (!parsed.success) {
        sendVaultError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? '请提供当前主密码和新主密码。',
          { issues: parsed.error.issues }
        );
        return true;
      }
      const result = await vaultManager.changeMasterPassword(token, parsed.data);
      sendVaultJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    // GET /api/vault/backup
    if (method === 'GET' && pathname === '/api/vault/backup') {
      const backup = await vaultManager.exportEncryptedBackup(token);
      sendVaultJson(res, 200, {
        ok: true,
        ...backup
      });
      return true;
    }

    // POST /api/vault/export-plaintext (requires master password re-verification + explicit risk ack)
    if (method === 'POST' && pathname === '/api/vault/export-plaintext') {
      const body = await readJsonBody(req);
      const parsed = ExportPlaintextBodySchema.safeParse(body);
      if (!parsed.success) {
        sendVaultError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? '导出明文参数无效，请提供主密码并确认安全风险提示。',
          { issues: parsed.error.issues }
        );
        return true;
      }
      const exported = await vaultManager.exportPlaintext(token, parsed.data);
      sendVaultJson(res, 200, {
        ok: true,
        ...exported
      });
      return true;
    }

    // POST /api/vault/restore
    if (method === 'POST' && pathname === '/api/vault/restore') {
      const body = await readJsonBody(req, MAX_VAULT_BACKUP_BODY_BYTES);
      const parsed = RestoreBackupBodySchema.safeParse(body);
      if (!parsed.success) {
        sendVaultError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? '恢复加密备份参数无效。',
          { issues: parsed.error.issues }
        );
        return true;
      }
      if (parsed.data.envelope === undefined || parsed.data.envelope === null) {
        sendVaultError(res, 400, 'VALIDATION_ERROR', '请提供有效的加密备份信封内容（envelope）。');
        return true;
      }
      const result = await vaultManager.restoreEncryptedBackup({
        envelope: parsed.data.envelope,
        masterPassword: parsed.data.masterPassword,
        overwriteExisting: parsed.data.overwriteExisting
      });
      sendVaultJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    sendVaultError(
      res,
      404,
      'NOT_FOUND',
      `Vault endpoint ${method} ${pathname} not found.`
    );
    return true;
  } catch (err) {
    if (err instanceof VaultError) {
      sendVaultError(
        res,
        err.statusCode,
        err.code,
        err.message,
        {
          ...(err.retryAfterSeconds !== undefined
            ? { retryAfterSeconds: err.retryAfterSeconds }
            : {}),
          ...(err.issues !== undefined ? { issues: err.issues } : {})
        },
        err.retryAfterSeconds !== undefined
          ? { 'Retry-After': String(err.retryAfterSeconds) }
          : undefined
      );
      return true;
    }
    throw err;
  }
}
