import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { readScannedBills } from '../../connectors/calendar-bills/index.js';
import {
  VaultBillDirectionSchema,
  VaultBillProviderSchema
} from '../ledger/index.js';
import { VaultError, type VaultSessionManager } from '../vault/index.js';
import { assertLocalOrLanRequest, readJsonBody } from './http-utils.js';

const VAULT_SESSION_HEADER = 'x-czero-vault-token';
const MAX_LEDGER_IMPORT_BODY_BYTES = 20 * 1024 * 1024;

export interface HandleLedgerApiRequestParams {
  req: IncomingMessage;
  res: ServerResponse;
  pathname: string;
  method?: string;
  searchParams?: URLSearchParams;
  vaultManager: VaultSessionManager;
  resolveRemoteAddress?: (req: IncomingMessage) => string | undefined;
  isLedgerPluginEnabled?: () => Promise<boolean> | boolean;
  onLedgerChanged?: (kind: 'changed') => void;
}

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

function sendLedgerJson(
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

function sendLedgerError(
  res: ServerResponse,
  statusCode: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
  extraHeaders?: Record<string, string>
): void {
  sendLedgerJson(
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

function extractSessionToken(req: IncomingMessage): string | undefined {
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

export function isLedgerMutationPath(method: string, pathname: string): boolean {
  const m = method.toUpperCase();
  if (m === 'POST') {
    return (
      pathname === '/api/ledger/import' ||
      pathname === '/api/ledger/import-local' ||
      pathname === '/api/vault/bills/import' ||
      pathname === '/api/vault/bills/import-local'
    );
  }
  if (m === 'PATCH') {
    return pathname === '/api/ledger/ai-policy' || pathname === '/api/vault/bills/ai-policy';
  }
  if (m === 'DELETE') {
    return (
      pathname === '/api/ledger/all' ||
      pathname === '/api/vault/bills' ||
      /^\/api\/ledger\/imports\/[^/]+$/.test(pathname) ||
      /^\/api\/vault\/bills\/imports\/[^/]+$/.test(pathname)
    );
  }
  return false;
}

/**
 * Decoupled HTTP route handler for the `core-ledger` encrypted personal ledger plugin.
 * Serves canonical `/api/ledger/*` endpoints as well as backward-compatible `/api/vault/bills*` aliases.
 */
export async function handleLedgerApiRequest(
  params: HandleLedgerApiRequestParams
): Promise<boolean> {
  const { req, res, pathname, vaultManager } = params;
  const isCanonical = pathname === '/api/ledger' || pathname.startsWith('/api/ledger/');
  const isLegacyAlias = pathname === '/api/vault/bills' || pathname.startsWith('/api/vault/bills/');
  if (!isCanonical && !isLegacyAlias) {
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

  const access = assertLocalOrLanRequest(req, {
    resolveRemoteAddress: params.resolveRemoteAddress
  });
  if (!access.ok) {
    sendLedgerError(res, access.status, access.code, access.message);
    return true;
  }

  if (
    (method === 'POST' || method === 'PATCH' || method === 'PUT') &&
    isDisallowedMutationContentType(req)
  ) {
    sendLedgerError(
      res,
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      '记账本写入接口仅接受 application/json 请求。'
    );
    return true;
  }

  const lanPolicy = await vaultManager.getLanAccessPolicy();
  if (access.isLan && !lanPolicy.allowLanAccess) {
    sendLedgerError(
      res,
      403,
      'VAULT_LAN_DISABLED',
      '电脑端已关闭局域网加密访问。如需在手机查看记账本，请在电脑浏览器打开工作台（「记账本」「密钥库」或「设置」页面）开启「允许局域网访问」。'
    );
    return true;
  }

  if (params.isLedgerPluginEnabled) {
    const enabled = await params.isLedgerPluginEnabled();
    if (!enabled) {
      sendLedgerError(
        res,
        403,
        'PLUGIN_DISABLED',
        '「记账本」插件当前已关闭，请在插件管理中重新开启后再访问加密账单。'
      );
      return true;
    }
  }

  const token = extractSessionToken(req);
  const ledger = vaultManager.ledger;

  try {
    // GET /api/ledger/overview | GET /api/ledger | GET /api/vault/bills
    if (
      method === 'GET' &&
      (pathname === '/api/ledger/overview' ||
        pathname === '/api/ledger' ||
        pathname === '/api/vault/bills')
    ) {
      const month = searchParams.get('month')?.trim() || undefined;
      const rawProvider = searchParams.get('provider')?.trim();
      let provider;
      if (rawProvider && rawProvider !== 'all') {
        const provCheck = VaultBillProviderSchema.safeParse(rawProvider);
        if (!provCheck.success) {
          sendLedgerError(res, 400, 'VALIDATION_ERROR', `无效的账单渠道筛选 "${rawProvider}"。`);
          return true;
        }
        provider = provCheck.data;
      }
      const rawDirection = searchParams.get('direction')?.trim();
      let direction;
      if (rawDirection && rawDirection !== 'all') {
        const dirCheck = VaultBillDirectionSchema.safeParse(rawDirection);
        if (!dirCheck.success) {
          sendLedgerError(res, 400, 'VALIDATION_ERROR', `无效的收支方向筛选 "${rawDirection}"。`);
          return true;
        }
        direction = dirCheck.data;
      }
      const category = searchParams.get('category')?.trim() || undefined;
      const query = searchParams.get('q') ?? searchParams.get('query') ?? undefined;
      const rawLimit = searchParams.get('limit');
      const limit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined;

      const overview = await ledger.getBillsOverview(token, {
        month,
        provider,
        direction,
        category,
        query,
        limit: Number.isFinite(limit) ? limit : undefined
      });
      sendLedgerJson(res, 200, {
        ok: true,
        ...overview
      });
      return true;
    }

    // POST /api/ledger/import-local | POST /api/vault/bills/import-local
    if (
      method === 'POST' &&
      (pathname === '/api/ledger/import-local' || pathname === '/api/vault/bills/import-local')
    ) {
      if (!(await vaultManager.getStatus(token)).unlocked) {
        sendLedgerError(res, 401, 'VAULT_LOCKED', '请先输入主密码解锁。');
        return true;
      }
      const parsed = z.object({ scanId: z.string().uuid() }).safeParse(await readJsonBody(req));
      const files = parsed.success
        ? await readScannedBills(vaultManager.spaceDir, parsed.data.scanId).catch(() => null)
        : null;
      if (!files) {
        sendLedgerError(
          res,
          409,
          'INVALID_SCAN',
          '账单有变动或检测已过期，请重新检测。超过 20 个文件或 20 MB 时请分批选择文件。'
        );
        return true;
      }
      const result = await ledger.importBillFiles(token, files);
      params.onLedgerChanged?.('changed');
      sendLedgerJson(res, 200, { ok: true, ...result });
      return true;
    }

    // POST /api/ledger/import | POST /api/vault/bills/import
    if (
      method === 'POST' &&
      (pathname === '/api/ledger/import' || pathname === '/api/vault/bills/import')
    ) {
      const body = await readJsonBody(req, MAX_LEDGER_IMPORT_BODY_BYTES);
      const parsed = ImportBillsBodySchema.safeParse(body);
      if (!parsed.success) {
        sendLedgerError(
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

      const result = await ledger.importBillFiles(token, files);
      params.onLedgerChanged?.('changed');
      sendLedgerJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    // PATCH /api/ledger/ai-policy | PATCH /api/vault/bills/ai-policy
    if (
      method === 'PATCH' &&
      (pathname === '/api/ledger/ai-policy' || pathname === '/api/vault/bills/ai-policy')
    ) {
      const body = await readJsonBody(req);
      const parsed = UpdateBillsAiPolicyBodySchema.safeParse(body);
      if (!parsed.success) {
        sendLedgerError(
          res,
          400,
          'VALIDATION_ERROR',
          '请提供有效的 AI 读取授权布尔值（allowAiRead）。',
          { issues: parsed.error.issues }
        );
        return true;
      }
      const result = await ledger.updateBillsAiPolicy(token, parsed.data.allowAiRead);
      params.onLedgerChanged?.('changed');
      sendLedgerJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    // DELETE /api/ledger/imports/:id | DELETE /api/vault/bills/imports/:id
    const billBatchMatch = /^\/api\/(?:ledger|vault\/bills)\/imports\/([^/]+)$/.exec(pathname);
    if (method === 'DELETE' && billBatchMatch) {
      const result = await ledger.deleteBillImportBatch(token, billBatchMatch[1]);
      params.onLedgerChanged?.('changed');
      sendLedgerJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    // DELETE /api/ledger/all | DELETE /api/vault/bills
    if (
      method === 'DELETE' &&
      (pathname === '/api/ledger/all' || pathname === '/api/vault/bills')
    ) {
      const result = await ledger.clearAllBills(token);
      params.onLedgerChanged?.('changed');
      sendLedgerJson(res, 200, {
        ok: true,
        ...result
      });
      return true;
    }

    sendLedgerError(
      res,
      404,
      'NOT_FOUND',
      `Ledger endpoint ${method} ${pathname} not found.`
    );
    return true;
  } catch (err) {
    if (err instanceof VaultError) {
      sendLedgerError(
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
