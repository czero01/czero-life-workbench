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
  assertLocalOrLanRequest,
  assertLoopbackRequest,
  readJsonBody
} from './http-utils.js';
import { handleLedgerApiRequest } from './ledger-routes.js';

export const VAULT_SESSION_HEADER = 'x-czero-vault-token';
const MAX_VAULT_BACKUP_BODY_BYTES = 4 * 1024 * 1024;

export type VaultChangeKind = 'changed' | 'locked' | 'policy-changed';

export interface HandleVaultApiRequestParams {
  req: IncomingMessage;
  res: ServerResponse;
  pathname: string;
  method?: string;
  searchParams?: URLSearchParams;
  vaultManager: VaultSessionManager;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  isVaultPluginEnabled?: () => Promise<boolean> | boolean;
  isLedgerPluginEnabled?: () => Promise<boolean> | boolean;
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

  // Backward-compatible delegation of `/api/vault/bills*` to the decoupled `core-ledger` route handler
  if (pathname === '/api/vault/bills' || pathname.startsWith('/api/vault/bills/')) {
    return handleLedgerApiRequest({
      req,
      res,
      pathname,
      method: params.method,
      searchParams: params.searchParams,
      vaultManager,
      resolveRemoteAddress: params.resolveRemoteAddress,
      isLedgerPluginEnabled: params.isLedgerPluginEnabled,
      onLedgerChanged: params.onVaultChanged
    });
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
      '加密接口仅接受 application/json 请求。'
    );
    return true;
  }

  // GET / PATCH /api/vault/lan-policy (desktop-controlled toggle for shared LAN encrypted access)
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
          '为确保安全，局域网加密访问开关仅允许在电脑本机浏览器（127.0.0.1 / localhost）修改。'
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
          '请提供有效的局域网开关布尔值（allowLanAccess）。',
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
      '电脑端已关闭局域网加密访问。如需在手机查看密钥库或记账本，请在电脑浏览器打开工作台（「密钥库」「记账本」或「设置」页面）开启「允许局域网访问」。'
    );
    return true;
  }

  const checkVaultEnabled = async (): Promise<boolean> =>
    params.isVaultPluginEnabled ? Boolean(await params.isVaultPluginEnabled()) : true;
  const checkLedgerEnabled = async (): Promise<boolean> =>
    params.isLedgerPluginEnabled ? Boolean(await params.isLedgerPluginEnabled()) : true;

  const ensureAnyEncryptedPluginEnabled = async (): Promise<boolean> => {
    const [vaultOn, ledgerOn] = await Promise.all([
      checkVaultEnabled(),
      checkLedgerEnabled()
    ]);
    if (!vaultOn && !ledgerOn) {
      sendVaultError(
        res,
        403,
        'PLUGIN_DISABLED',
        '「密钥库」与「记账本」插件均已关闭，请在插件管理中开启任一插件后再解锁。'
      );
      return false;
    }
    return true;
  };

  const ensureVaultPluginEnabled = async (): Promise<boolean> => {
    if (!(await checkVaultEnabled())) {
      sendVaultError(
        res,
        403,
        'PLUGIN_DISABLED',
        '「密钥库」插件当前已关闭，请在插件管理中重新开启后再访问密钥条目。'
      );
      return false;
    }
    return true;
  };

  const sessionScope = access.isLan ? 'lan' : 'loopback';
  const token = extractVaultToken(req);

  try {
    // =========================================================================
    // Shared Master-Password Session Endpoints (used by core-vault & core-ledger)
    // =========================================================================

    // GET /api/vault/status
    if (method === 'GET' && pathname === '/api/vault/status') {
      const [vaultOn, ledgerOn] = await Promise.all([
        checkVaultEnabled(),
        checkLedgerEnabled()
      ]);
      const status = await vaultManager.getStatus(token, {
        accessMode: sessionScope,
        allowLanAccess: lanPolicy.allowLanAccess,
        includeVaultStats: vaultOn,
        includeLedgerStats: ledgerOn
      });
      sendVaultJson(res, 200, {
        ok: true,
        ...status
      });
      return true;
    }

    // POST /api/vault/init
    if (method === 'POST' && pathname === '/api/vault/init') {
      if (!(await ensureAnyEncryptedPluginEnabled())) return true;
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
      if (!(await ensureAnyEncryptedPluginEnabled())) return true;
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
      // Immediately clear whichever plugin's RAM payload is currently disabled
      const [vaultOn, ledgerOn] = await Promise.all([
        checkVaultEnabled(),
        checkLedgerEnabled()
      ]);
      if (!vaultOn) vaultManager.clearInMemorySecrets();
      if (!ledgerOn) vaultManager.clearInMemoryLedger();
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

    // PATCH /api/vault/settings
    if (method === 'PATCH' && pathname === '/api/vault/settings') {
      if (!(await ensureAnyEncryptedPluginEnabled())) return true;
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
      if (!(await ensureAnyEncryptedPluginEnabled())) return true;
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

    // =========================================================================
    // Vault Secrets Endpoints (exclusive to `core-vault` plugin)
    // =========================================================================

    // GET /api/vault/entries
    if (method === 'GET' && pathname === '/api/vault/entries') {
      if (!(await ensureVaultPluginEnabled())) return true;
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
      const includeSecrets = searchParams.get('includeSecrets') === 'true';

      const result = await vaultManager.listEntries(token, {
        category,
        query,
        favoriteOnly,
        includeSecrets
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
      if (!(await ensureVaultPluginEnabled())) return true;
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
      if (!(await ensureVaultPluginEnabled())) return true;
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
      if (!(await ensureVaultPluginEnabled())) return true;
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

    // GET /api/vault/backup
    if (method === 'GET' && pathname === '/api/vault/backup') {
      if (!(await ensureVaultPluginEnabled())) return true;
      const backup = await vaultManager.exportEncryptedBackup(token);
      sendVaultJson(res, 200, {
        ok: true,
        ...backup
      });
      return true;
    }

    // POST /api/vault/export-plaintext (requires master password re-verification + explicit risk ack)
    if (method === 'POST' && pathname === '/api/vault/export-plaintext') {
      if (!(await ensureVaultPluginEnabled())) return true;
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
      if (!(await ensureVaultPluginEnabled())) return true;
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
