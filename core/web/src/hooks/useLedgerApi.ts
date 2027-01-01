import { VaultApiError } from './useVaultApi.js';
import type {
  VaultBillDirection,
  VaultBillProvider,
  VaultBillsImportResponse,
  VaultBillsOverviewResponse
} from './useVaultApi.js';

export type LedgerBillProvider = VaultBillProvider;
export type LedgerBillDirection = VaultBillDirection;
export type LedgerOverviewResponse = VaultBillsOverviewResponse;
export type LedgerImportResponse = VaultBillsImportResponse;

const SESSION_TOKEN_HEADER = 'X-CZero-Vault-Token';

async function ledgerFetchJson<T>(
  url: string,
  options?: {
    method?: string;
    token?: string | null;
    body?: unknown;
  }
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json'
  };
  if (options?.token) {
    headers[SESSION_TOKEN_HEADER] = options.token;
  }
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    method: options?.method ?? 'GET',
    headers,
    cache: 'no-store',
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {})
  });

  if (!res.ok) {
    let code = 'LEDGER_ERROR';
    let message = `记账本请求失败 (${res.status})`;
    let retryAfterSeconds: number | undefined;
    try {
      const json = (await res.json()) as {
        error?: { code?: string; message?: string; retryAfterSeconds?: number } | string;
        message?: string;
      };
      if (json.error && typeof json.error === 'object') {
        if (json.error.code) code = json.error.code;
        if (json.error.message) message = json.error.message;
        if (typeof json.error.retryAfterSeconds === 'number') {
          retryAfterSeconds = json.error.retryAfterSeconds;
        }
      } else if (typeof json.error === 'string') {
        message = json.error;
      } else if (typeof json.message === 'string') {
        message = json.message;
      }
    } catch {
      // ignore parse failure
    }
    throw new VaultApiError(message, res.status, code, retryAfterSeconds);
  }

  return (await res.json()) as T;
}

export function fetchLedgerOverview(
  token: string,
  params?: {
    month?: string;
    provider?: LedgerBillProvider | 'all';
    direction?: LedgerBillDirection | 'all';
    category?: string;
    query?: string;
    limit?: number;
  }
): Promise<LedgerOverviewResponse> {
  const qs = new URLSearchParams();
  if (params?.month && params.month !== 'all') qs.set('month', params.month);
  if (params?.provider && params.provider !== 'all') qs.set('provider', params.provider);
  if (params?.direction && params.direction !== 'all') qs.set('direction', params.direction);
  if (params?.category && params.category !== 'all') qs.set('category', params.category);
  if (params?.query?.trim()) qs.set('q', params.query.trim());
  if (params?.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return ledgerFetchJson<LedgerOverviewResponse>(`/api/ledger/overview${suffix}`, { token });
}

export function importScannedLedgerBills(
  token: string,
  scanId: string
): Promise<LedgerImportResponse> {
  return ledgerFetchJson<LedgerImportResponse>('/api/ledger/import-local', {
    method: 'POST',
    token,
    body: { scanId }
  });
}

export function importLedgerBills(
  token: string,
  files: Array<{ name: string; contentBase64?: string; contentText?: string }>
): Promise<LedgerImportResponse> {
  return ledgerFetchJson<LedgerImportResponse>('/api/ledger/import', {
    method: 'POST',
    token,
    body: { files }
  });
}

export function updateLedgerAiPolicy(
  token: string,
  allowAiRead: boolean
): Promise<{ ok: true; allowAiRead: boolean; expiresAt: string }> {
  return ledgerFetchJson<{ ok: true; allowAiRead: boolean; expiresAt: string }>(
    '/api/ledger/ai-policy',
    {
      method: 'PATCH',
      token,
      body: { allowAiRead }
    }
  );
}

export function deleteLedgerImportBatch(
  token: string,
  importId: string
): Promise<{
  ok: true;
  deletedBatchId: string;
  removedTransactions: number;
  totalTransactions: number;
  expiresAt: string;
}> {
  return ledgerFetchJson(
    `/api/ledger/imports/${encodeURIComponent(importId)}`,
    {
      method: 'DELETE',
      token
    }
  );
}

export function clearAllLedgerBills(
  token: string
): Promise<{ ok: true; clearedTransactions: number; expiresAt: string }> {
  return ledgerFetchJson('/api/ledger/all', {
    method: 'DELETE',
    token
  });
}
