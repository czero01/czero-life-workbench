export type VaultCategory =
  | 'api-key'
  | 'password'
  | 'token'
  | 'ssh-cert'
  | 'recovery-note';

export interface VaultEntrySummary {
  id: string;
  title: string;
  category: VaultCategory;
  username?: string;
  serviceUrl?: string;
  tags: string[];
  favorite: boolean;
  hasNotes: boolean;
  maskedPreview: string;
  secretValue?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface VaultStatusResponse {
  ok: true;
  initialized: boolean;
  unlocked: boolean;
  autoLockMinutes: number;
  expiresAt: string | null;
  remainingSeconds: number;
  loopbackOnly: boolean;
  allowLanAccess?: boolean;
  accessMode?: 'loopback' | 'lan';
  aiIsolated: true;
  hasBillsFile?: boolean;
  entryCount?: number;
  billsCount?: number;
  billsAllowAiRead?: boolean;
  lockedReason?: string;
}

export interface VaultLanPolicyResponse {
  ok: true;
  allowLanAccess: boolean;
  updatedAt: string | null;
  isLoopback: boolean;
  isLan: boolean;
}

export type VaultBillProvider = 'wechat-pay' | 'alipay' | 'generic';
export type VaultBillDirection = 'expense' | 'income' | 'neutral';

export interface VaultBillTransaction {
  id: string;
  provider: VaultBillProvider;
  occurredAt: string;
  month: string;
  merchant: string;
  item: string;
  category: string;
  direction: VaultBillDirection;
  amount: number;
  paymentMethod?: string;
  status?: string;
  note?: string;
  sourceFile?: string;
  importId?: string;
}

export interface VaultBillImportBatch {
  id: string;
  filename: string;
  provider: VaultBillProvider;
  importedAt: string;
  transactionCount: number;
  addedCount: number;
  skippedDuplicateCount: number;
  months: string[];
  totalExpense: number;
  totalIncome: number;
}

export interface VaultBillsMonthlySummary {
  month: string;
  totalExpense: number;
  totalIncome: number;
  net: number;
  transactionCount: number;
  byCategory: Record<string, number>;
  topMerchants: Array<{ merchant: string; amount: number; count: number }>;
}

export interface VaultBillsOverviewResponse {
  ok: true;
  allowAiRead: boolean;
  totalTransactions: number;
  filteredTotal: number;
  totalExpense: number;
  totalIncome: number;
  net: number;
  months: string[];
  categories: string[];
  providers: VaultBillProvider[];
  monthlySummaries: VaultBillsMonthlySummary[];
  topCategories: Array<{ category: string; amount: number; ratio: number }>;
  topMerchants: Array<{ merchant: string; amount: number; count: number }>;
  imports: VaultBillImportBatch[];
  transactions: VaultBillTransaction[];
  expiresAt: string;
}

export interface VaultBillsImportResponse {
  ok: true;
  batches: VaultBillImportBatch[];
  addedCount: number;
  skippedDuplicateCount: number;
  totalTransactions: number;
  allowAiRead: boolean;
  summary: string;
  expiresAt: string;
}

export interface VaultUnlockResponse {
  ok: true;
  sessionToken: string;
  expiresAt: string;
  autoLockMinutes: number;
  entryCount: number;
}

export interface VaultEntriesResponse {
  ok: true;
  entries: VaultEntrySummary[];
  total: number;
  expiresAt: string;
}

export interface VaultEntryMutationResponse {
  ok: true;
  entry: VaultEntrySummary;
  expiresAt: string;
}

export interface VaultRevealResponse {
  ok: true;
  id: string;
  secretValue: string;
  notes?: string;
  expiresAt: string;
}

export interface VaultBackupResponse {
  ok: true;
  filename: string;
  envelope: Record<string, unknown>;
}

export type VaultPlaintextExportFormat = 'json' | 'csv' | 'txt';

export interface VaultPlaintextExportResponse {
  ok: true;
  format: VaultPlaintextExportFormat;
  filename: string;
  mimeType: string;
  content: string;
  exportedAt: string;
  entryCount: number;
  expiresAt: string;
}

export interface VaultEntryCreatePayload {
  title: string;
  category: VaultCategory;
  secretValue: string;
  username?: string;
  serviceUrl?: string;
  notes?: string;
  tags?: string[];
  favorite?: boolean;
}

export interface VaultEntryPatchPayload {
  title?: string;
  category?: VaultCategory;
  secretValue?: string;
  username?: string | null;
  serviceUrl?: string | null;
  notes?: string | null;
  tags?: string[];
  favorite?: boolean;
}

export class VaultApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    status: number,
    code = 'VAULT_ERROR',
    retryAfterSeconds?: number
  ) {
    super(message);
    this.name = 'VaultApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const VAULT_TOKEN_HEADER = 'X-CZero-Vault-Token';

async function vaultFetchJson<T>(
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
    headers[VAULT_TOKEN_HEADER] = options.token;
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
    let code = 'VAULT_ERROR';
    let message = `密钥库请求失败 (${res.status})`;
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

export function fetchVaultStatus(token?: string | null): Promise<VaultStatusResponse> {
  return vaultFetchJson<VaultStatusResponse>('/api/vault/status', { token });
}

export function fetchVaultLanPolicy(): Promise<VaultLanPolicyResponse> {
  return vaultFetchJson<VaultLanPolicyResponse>('/api/vault/lan-policy');
}

export function updateVaultLanPolicy(
  allowLanAccess: boolean
): Promise<VaultLanPolicyResponse> {
  return vaultFetchJson<VaultLanPolicyResponse>('/api/vault/lan-policy', {
    method: 'PATCH',
    body: { allowLanAccess }
  });
}

export function initVault(payload: {
  masterPassword: string;
  autoLockMinutes?: number;
}): Promise<VaultUnlockResponse> {
  return vaultFetchJson<VaultUnlockResponse>('/api/vault/init', {
    method: 'POST',
    body: payload
  });
}

export function unlockVault(masterPassword: string): Promise<VaultUnlockResponse> {
  return vaultFetchJson<VaultUnlockResponse>('/api/vault/unlock', {
    method: 'POST',
    body: { masterPassword }
  });
}

export function lockVault(token?: string | null): Promise<{ ok: true; unlocked: false }> {
  return vaultFetchJson<{ ok: true; unlocked: false }>('/api/vault/lock', {
    method: 'POST',
    token,
    body: {}
  });
}

export function listVaultEntries(
  token: string,
  params?: {
    category?: VaultCategory | 'all';
    query?: string;
    favoriteOnly?: boolean;
    includeSecrets?: boolean;
  }
): Promise<VaultEntriesResponse> {
  const qs = new URLSearchParams();
  if (params?.category && params.category !== 'all') {
    qs.set('category', params.category);
  }
  if (params?.query?.trim()) {
    qs.set('q', params.query.trim());
  }
  if (params?.favoriteOnly) {
    qs.set('favorite', 'true');
  }
  if (params?.includeSecrets) {
    qs.set('includeSecrets', 'true');
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return vaultFetchJson<VaultEntriesResponse>(`/api/vault/entries${suffix}`, { token });
}

export function createVaultEntry(
  token: string,
  payload: VaultEntryCreatePayload
): Promise<VaultEntryMutationResponse> {
  return vaultFetchJson<VaultEntryMutationResponse>('/api/vault/entries', {
    method: 'POST',
    token,
    body: payload
  });
}

export function updateVaultEntry(
  token: string,
  entryId: string,
  patch: VaultEntryPatchPayload
): Promise<VaultEntryMutationResponse> {
  return vaultFetchJson<VaultEntryMutationResponse>(
    `/api/vault/entries/${encodeURIComponent(entryId)}`,
    {
      method: 'PATCH',
      token,
      body: patch
    }
  );
}

export function deleteVaultEntry(
  token: string,
  entryId: string
): Promise<{ ok: true; deletedId: string; expiresAt: string }> {
  return vaultFetchJson<{ ok: true; deletedId: string; expiresAt: string }>(
    `/api/vault/entries/${encodeURIComponent(entryId)}`,
    {
      method: 'DELETE',
      token
    }
  );
}

export function revealVaultEntry(
  token: string,
  entryId: string
): Promise<VaultRevealResponse> {
  return vaultFetchJson<VaultRevealResponse>(
    `/api/vault/entries/${encodeURIComponent(entryId)}/reveal`,
    {
      method: 'POST',
      token,
      body: {}
    }
  );
}

export function updateVaultSettings(
  token: string,
  autoLockMinutes: number
): Promise<{ ok: true; autoLockMinutes: number; expiresAt: string }> {
  return vaultFetchJson<{ ok: true; autoLockMinutes: number; expiresAt: string }>(
    '/api/vault/settings',
    {
      method: 'PATCH',
      token,
      body: { autoLockMinutes }
    }
  );
}

export function changeVaultMasterPassword(
  token: string,
  payload: { currentPassword: string; newPassword: string }
): Promise<VaultUnlockResponse> {
  return vaultFetchJson<VaultUnlockResponse>('/api/vault/change-password', {
    method: 'POST',
    token,
    body: payload
  });
}

export function exportVaultBackup(token: string): Promise<VaultBackupResponse> {
  return vaultFetchJson<VaultBackupResponse>('/api/vault/backup', { token });
}

export function exportVaultPlaintext(
  token: string,
  payload: {
    masterPassword: string;
    acknowledgePlaintextRisk: boolean;
    format: VaultPlaintextExportFormat;
  }
): Promise<VaultPlaintextExportResponse> {
  return vaultFetchJson<VaultPlaintextExportResponse>('/api/vault/export-plaintext', {
    method: 'POST',
    token,
    body: payload
  });
}

export function restoreVaultBackup(payload: {
  envelope: unknown;
  masterPassword: string;
  overwriteExisting?: boolean;
}): Promise<VaultUnlockResponse> {
  return vaultFetchJson<VaultUnlockResponse>('/api/vault/restore', {
    method: 'POST',
    body: payload
  });
}

export function fetchVaultBills(
  token: string,
  params?: {
    month?: string;
    provider?: VaultBillProvider | 'all';
    direction?: VaultBillDirection | 'all';
    category?: string;
    query?: string;
    limit?: number;
  }
): Promise<VaultBillsOverviewResponse> {
  const qs = new URLSearchParams();
  if (params?.month && params.month !== 'all') qs.set('month', params.month);
  if (params?.provider && params.provider !== 'all') qs.set('provider', params.provider);
  if (params?.direction && params.direction !== 'all') qs.set('direction', params.direction);
  if (params?.category && params.category !== 'all') qs.set('category', params.category);
  if (params?.query?.trim()) qs.set('q', params.query.trim());
  if (params?.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return vaultFetchJson<VaultBillsOverviewResponse>(`/api/vault/bills${suffix}`, { token });
}

export function importScannedBills(token: string, scanId: string) {
  return vaultFetchJson<VaultBillsImportResponse>('/api/vault/bills/import-local', {
    method: 'POST', token, body: { scanId }
  });
}

export function importVaultBills(
  token: string,
  files: Array<{ name: string; contentBase64?: string; contentText?: string }>
): Promise<VaultBillsImportResponse> {
  return vaultFetchJson<VaultBillsImportResponse>('/api/vault/bills/import', {
    method: 'POST',
    token,
    body: { files }
  });
}

export function updateVaultBillsAiPolicy(
  token: string,
  allowAiRead: boolean
): Promise<{ ok: true; allowAiRead: boolean; expiresAt: string }> {
  return vaultFetchJson<{ ok: true; allowAiRead: boolean; expiresAt: string }>(
    '/api/vault/bills/ai-policy',
    {
      method: 'PATCH',
      token,
      body: { allowAiRead }
    }
  );
}

export function deleteVaultBillImportBatch(
  token: string,
  importId: string
): Promise<{
  ok: true;
  deletedBatchId: string;
  removedTransactions: number;
  totalTransactions: number;
  expiresAt: string;
}> {
  return vaultFetchJson(
    `/api/vault/bills/imports/${encodeURIComponent(importId)}`,
    {
      method: 'DELETE',
      token
    }
  );
}

export function clearAllVaultBills(
  token: string
): Promise<{ ok: true; clearedTransactions: number; expiresAt: string }> {
  return vaultFetchJson('/api/vault/bills', {
    method: 'DELETE',
    token
  });
}

/**
 * Generates a cryptographically strong random master key or secret using Web Crypto
 * `crypto.getRandomValues` (unbiased rejection sampling over unambiguous charset).
 */
export function generateCryptographicSecret(length = 28): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*-_=+';
  const full = `${upper}${lower}${digits}${symbols}`;

  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    throw new Error('当前浏览器环境不支持 Web Crypto 安全随机数生成器。');
  }

  const pickChar = (alphabet: string): string => {
    const limit = Math.floor(256 / alphabet.length) * alphabet.length;
    const buf = new Uint8Array(1);
    while (true) {
      cryptoObj.getRandomValues(buf);
      if (buf[0] < limit) {
        return alphabet[buf[0] % alphabet.length];
      }
    }
  };

  const targetLen = Math.max(12, Math.min(length, 64));
  const chars: string[] = [
    pickChar(upper),
    pickChar(lower),
    pickChar(digits),
    pickChar(symbols)
  ];
  while (chars.length < targetLen) {
    chars.push(pickChar(full));
  }

  // Fisher-Yates shuffle using crypto.getRandomValues
  const randBuf = new Uint32Array(chars.length);
  cryptoObj.getRandomValues(randBuf);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randBuf[i] % (i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }

  return chars.join('');
}

export async function copySecretToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
