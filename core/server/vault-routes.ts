import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { readScannedBills } from '../../connectors/calendar-bills/index.js';
import {
  VaultAutoLockMinutesSchema,
  VaultBillDirectionSchema,
  VaultBillProviderSchema,
  VaultCategorySchema,
  VaultError,
  VaultPlaintextExportFormatSchema,
  type VaultSessionManager
} from '../vault/index.js';
import {
  assertLocalOrLanRequest,
  assertLoopbackRequest,
  readJsonBody
} from './http-utils.js';

export const VAULT_SESSION_HEADER = 'x-czero-vault-token';
const MAX_VAULT_BACKUP_BODY_BYTES = 4 * 1024 * 1024;
const MAX_VAULT_BILLS_IMPORT_BODY_BYTES = 20 * 1024 * 1024;

export type VaultChangeKind = 'changed' | 'locked' | 'policy-changed';

export interface HandleVaultApiRequestParams {
  req: IncomingMessage;
  res: ServerResponse;
  pathname: string;
  method?: string;
  searchParams?: URLSearchParams;
  vaultManager: VaultSessionManager;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  onVaultChanged?: (kind: VaultChangeKind) => void;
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

const BillsImportItemSchema = z
  .object({
    name: z.string().min(1).max(260).optional(),
    filename: z.string().min(1).max(260).optional(),
    contentBase64: z.string().optional(),
    contentText: z.string().optional()
  })
  .refine((v) => Boolean((v.name ?? v.filename)?.trim()), {
    message: '每个账单文件必须提供文件名（name / filename）。'
  })
  .refine((v) => v.contentBase64 !== undefined || v.contentText !== undefined, {
    message: '每个账单文件必须提供 contentBase64 或 contentText 内容。'
  });

const ImportBillsBodySchema = z.object({
  files: z.array(BillsImportItemSchema).min(1).max(20)
});

const UpdateBillsAiPolicyBodySchema = z.object({
  allowAiRead: z.boolean()
});

const UpdateLanPolicyBodySchema = z.object({
  allowLanAccess: z.boolean()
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

  // Mandatory loopback-or-private-LAN + anti-CSRF enforcement on EVERY /api/vault/* endpoint
  const access = assertLocalOrLanRequest(req, {
    resolveRemoteAddress: params.resolveRemoteAddress
  });
  if (!access.ok) {
    sendVaultError(res, access.status, access.code, access.message);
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

  // GET / PATCH /api/vault/lan-policy (desktop-controlled toggle for LAN Vault access)
  if (pathname === '/api/vault/lan-policy') {
    if (method === 'GET') {
      const policy = await vaultManager.getLanAccessPolicy();
      sendVaultJson(res, 200, {
        ok: true,
        allowLanAccess: policy.allowLanAccess,
        updatedAt: policy.updatedAt ?? null,
        isLoopback: access.isLoopback,
        isLan: access.isLan
      });
      return true;
    }
    if (method === 'PATCH') {
      const loopback = assertLoopbackRequest(req, {
        resolveRemoteAddress: params.resolveRemoteAddress
      });
      if (!loopback.ok) {
        sendVaultError(
          res,
          403,
          'LOOPBACK_ONLY',
          '为确保安全，局域网密钥库访问开关仅允许在电脑本机浏览器（127.0.0.1 / localhost）修改。'
        );
        return true;
      }
      const body = await readJsonBody(req);
      const parsed = UpdateLanPolicyBodySchema.safeParse(body);
      if (!parsed.success) {
        sendVaultError(
          res,
          400,
          'VALIDATION_ERROR',
          '请提供有效的局域网密钥库开关布尔值（allowLanAccess）。',
          { issues: parsed.error.issues }
        );
        return true;
      }
      const policy = await vaultManager.setLanAccessPolicy(parsed.data.allowLanAccess);
      params.onVaultChanged?.('policy-changed');
      sendVaultJson(res, 200, {
        ok: true,
        allowLanAccess: policy.allowLanAccess,
        updatedAt: policy.updatedAt ?? null,
        isLoopback: true,
        isLan: false
      });
      return true;
    }
  }

  const lanPolicy = await vaultManager.getLanAccessPolicy();
  if (access.isLan && !lanPolicy.allowLanAccess) {
    sendVaultError(
      res,
      403,
      'VAULT_LAN_DISABLED',
      '电脑端已关闭局域网密钥库访问。如需在手机查看或同步密钥库，请在电脑浏览器打开工作台（「密钥库」或「设置」页面）开启「允许局域网访问密钥库」。'
    );
    return true;
  }

  const sessionScope = access.isLan ? 'lan' : 'loopback';
  const token = extractVaultToken(req);

  try {
    // GET /api/vault/status
    if (method === 'GET' && pathname === '/api/vault/status') {
      const status = await vaultManager.getStatus(token, {
        accessMode: sessionScope,
        allowLanAccess: lanPolicy.allowLanAccess
      });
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
      const result = await vaultManager.initialize(parsed.data, { scope: sessionScope });
      params.onVaultChanged?.('changed');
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
      const result = await vaultManager.unlock(parsed.data.masterPassword, {
        scope: sessionScope
      });
      sendVaultJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    // POST /api/vault/lock
    if (method === 'POST' && pathname === '/api/vault/lock') {
      vaultManager.lock('manual');
      params.onVaultChanged?.('locked');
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
      params.onVaultChanged?.('changed');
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
        params.onVaultChanged?.('changed');
        sendVaultJson(res, 200, {
          ok: true,
          entry: result.entry,
          expiresAt: result.expiresAt
        });
        return true;
      }
      if (method === 'DELETE') {
        const result = await vaultManager.deleteEntry(token, entryId);
        params.onVaultChanged?.('changed');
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
      params.onVaultChanged?.('changed');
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
      const result = await vaultManager.changeMasterPassword(token, parsed.data, {
        scope: sessionScope
      });
      params.onVaultChanged?.('changed');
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
      const result = await vaultManager.restoreEncryptedBackup(
        {
          envelope: parsed.data.envelope,
          masterPassword: parsed.data.masterPassword,
          overwriteExisting: parsed.data.overwriteExisting
        },
        { scope: sessionScope }
      );
      params.onVaultChanged?.('changed');
      sendVaultJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    // =========================================================================
    // Shared-Master-Password Encrypted Bills Endpoints (/api/vault/bills*)
    // =========================================================================

    // GET /api/vault/bills
    if (method === 'GET' && pathname === '/api/vault/bills') {
      const month = searchParams.get('month')?.trim() || undefined;
      const rawProvider = searchParams.get('provider')?.trim();
      let provider;
      if (rawProvider && rawProvider !== 'all') {
        const provCheck = VaultBillProviderSchema.safeParse(rawProvider);
        if (!provCheck.success) {
          sendVaultError(res, 400, 'VALIDATION_ERROR', `无效的账单渠道筛选 "${rawProvider}"。`);
          return true;
        }
        provider = provCheck.data;
      }
      const rawDirection = searchParams.get('direction')?.trim();
      let direction;
      if (rawDirection && rawDirection !== 'all') {
        const dirCheck = VaultBillDirectionSchema.safeParse(rawDirection);
        if (!dirCheck.success) {
          sendVaultError(res, 400, 'VALIDATION_ERROR', `无效的收支方向筛选 "${rawDirection}"。`);
          return true;
        }
        direction = dirCheck.data;
      }
      const category = searchParams.get('category')?.trim() || undefined;
      const query = searchParams.get('q') ?? searchParams.get('query') ?? undefined;
      const rawLimit = searchParams.get('limit');
      const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;

      const overview = await vaultManager.getBillsOverview(token, {
        month,
        provider,
        direction,
        category,
        query,
        limit: Number.isFinite(limit) ? limit : undefined
      });
      sendVaultJson(res, 200, {
        ok: true,
        ...overview
      });
      return true;
    }

    if (method === 'POST' && pathname === '/api/vault/bills/import-local') {
      if (!(await vaultManager.getStatus(token)).unlocked) {
        sendVaultError(res, 401, 'VAULT_LOCKED', '请先解锁密钥库。');
        return true;
      }
      const parsed = z.object({ scanId: z.string().uuid() }).safeParse(await readJsonBody(req));
      const files = parsed.success ? await readScannedBills(vaultManager.spaceDir, parsed.data.scanId)
        .catch(() => null) : null;
      if (!files) {
        sendVaultError(res, 409, 'INVALID_SCAN', '账单有变动或检测已过期，请重新检测。超过 20 个文件或 20 MB 时请分批选择文件。');
        return true;
      }
      const result = await vaultManager.importBillFiles(token, files);
      params.onVaultChanged?.('changed');
      sendVaultJson(res, 200, { ok: true, ...result });
      return true;
    }

    // POST /api/vault/bills/import
    if (method === 'POST' && pathname === '/api/vault/bills/import') {
      const body = await readJsonBody(req, MAX_VAULT_BILLS_IMPORT_BODY_BYTES);
      const parsed = ImportBillsBodySchema.safeParse(body);
      if (!parsed.success) {
        sendVaultError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? '账单导入参数无效。',
          { issues: parsed.error.issues }
        );
        return true;
      }

      const files = parsed.data.files.map((item) => ({
        filename: (item.name ?? item.filename)!,
        content:
          item.contentBase64 !== undefined
            ? Buffer.from(item.contentBase64, 'base64')
            : Buffer.from(item.contentText!, 'utf-8')
      }));

      const result = await vaultManager.importBillFiles(token, files);
      params.onVaultChanged?.('changed');
      sendVaultJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    // PATCH /api/vault/bills/ai-policy
    if (method === 'PATCH' && pathname === '/api/vault/bills/ai-policy') {
      const body = await readJsonBody(req);
      const parsed = UpdateBillsAiPolicyBodySchema.safeParse(body);
      if (!parsed.success) {
        sendVaultError(
          res,
          400,
          'VALIDATION_ERROR',
          '请提供有效的 AI 读取授权布尔值（allowAiRead）。',
          { issues: parsed.error.issues }
        );
        return true;
      }
      const result = await vaultManager.updateBillsAiPolicy(token, parsed.data.allowAiRead);
      params.onVaultChanged?.('changed');
      sendVaultJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    // DELETE /api/vault/bills/imports/:id
    const billBatchMatch = /^\/api\/vault\/bills\/imports\/([^/]+)$/.exec(pathname);
    if (method === 'DELETE' && billBatchMatch) {
      const result = await vaultManager.deleteBillImportBatch(token, billBatchMatch[1]);
      params.onVaultChanged?.('changed');
      sendVaultJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    // DELETE /api/vault/bills
    if (method === 'DELETE' && pathname === '/api/vault/bills') {
      const result = await vaultManager.clearAllBills(token);
      params.onVaultChanged?.('changed');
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
