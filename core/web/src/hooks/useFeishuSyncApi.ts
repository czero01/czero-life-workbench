import type {
  FeishuSyncActionResult,
  FeishuSyncConfigPatch,
  FeishuSyncStatusSnapshot
} from '../../../sync/types.js';

export type {
  FeishuSyncActionResult,
  FeishuSyncConfigPatch,
  FeishuSyncStatusSnapshot
};

export interface FeishuOAuthStartResponse {
  ok: true;
  authorizeUrl: string;
  redirectUri: string;
  state: string;
  expiresAt: string;
}

async function parseSyncError(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `${fallback} (${res.status})`;
    const json = JSON.parse(text) as {
      message?: string;
      summary?: string;
      error?: string | { message?: string };
    };
    if (typeof json.error === 'object' && json.error?.message) return json.error.message;
    if (typeof json.error === 'string' && json.error) return json.error;
    if (typeof json.summary === 'string' && json.summary) return json.summary;
    if (typeof json.message === 'string' && json.message) return json.message;
    return `${fallback} (${res.status})`;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

export async function fetchFeishuSyncStatus(): Promise<FeishuSyncStatusSnapshot> {
  const res = await fetch('/api/sync/feishu/status', {
    cache: 'no-store',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(await parseSyncError(res, '获取飞书同步状态失败'));
  }
  const data = (await res.json()) as Partial<FeishuSyncStatusSnapshot> | null;
  if (!data || !data.token || !data.config || !data.sync || !data.storage) {
    throw new Error('飞书同步接口返回结构不完整');
  }
  return data as FeishuSyncStatusSnapshot;
}

export async function updateFeishuSyncConfig(
  patch: FeishuSyncConfigPatch
): Promise<FeishuSyncStatusSnapshot> {
  const res = await fetch('/api/sync/feishu/config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(patch)
  });
  if (!res.ok) {
    throw new Error(await parseSyncError(res, '保存飞书同步配置失败'));
  }
  return (await res.json()) as FeishuSyncStatusSnapshot;
}

export async function startFeishuOAuth(): Promise<FeishuOAuthStartResponse> {
  const res = await fetch('/api/sync/feishu/oauth/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({})
  });
  if (!res.ok) {
    throw new Error(await parseSyncError(res, '发起飞书授权失败'));
  }
  return (await res.json()) as FeishuOAuthStartResponse;
}

export async function refreshFeishuTokenNow(): Promise<FeishuSyncActionResult> {
  const res = await fetch('/api/sync/feishu/token/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({})
  });
  if (!res.ok) {
    throw new Error(await parseSyncError(res, '刷新飞书 Token 失败'));
  }
  return (await res.json()) as FeishuSyncActionResult;
}

export async function disconnectFeishuSync(): Promise<FeishuSyncStatusSnapshot> {
  const res = await fetch('/api/sync/feishu/token/disconnect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({})
  });
  if (!res.ok) {
    throw new Error(await parseSyncError(res, '断开飞书授权失败'));
  }
  return (await res.json()) as FeishuSyncStatusSnapshot;
}

export async function refreshFeishuStorage(): Promise<FeishuSyncActionResult> {
  const res = await fetch('/api/sync/feishu/storage/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({})
  });
  if (!res.ok) {
    throw new Error(await parseSyncError(res, '刷新云空间统计失败'));
  }
  return (await res.json()) as FeishuSyncActionResult;
}

export async function triggerFeishuSyncAlign(options?: {
  masterPassword?: string;
}): Promise<FeishuSyncActionResult> {
  const res = await fetch('/api/sync/feishu/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(options ?? {})
  });
  if (res.status === 409) {
    return (await res.json()) as FeishuSyncActionResult;
  }
  if (!res.ok) {
    throw new Error(await parseSyncError(res, '飞书同步失败'));
  }
  return (await res.json()) as FeishuSyncActionResult;
}

export async function triggerFeishuPush(options?: {
  force?: boolean;
  masterPassword?: string;
}): Promise<FeishuSyncActionResult> {
  const res = await fetch('/api/sync/feishu/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(options ?? {})
  });
  if (res.status === 409) {
    return (await res.json()) as FeishuSyncActionResult;
  }
  if (!res.ok) {
    throw new Error(await parseSyncError(res, '推送到飞书云空间失败'));
  }
  return (await res.json()) as FeishuSyncActionResult;
}

export async function triggerFeishuPull(options?: {
  force?: boolean;
  masterPassword?: string;
  resolveVaultConflict?: 'merge' | 'remote' | 'local';
}): Promise<FeishuSyncActionResult> {
  const res = await fetch('/api/sync/feishu/pull', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(options ?? {})
  });
  if (res.status === 409) {
    return (await res.json()) as FeishuSyncActionResult;
  }
  if (!res.ok) {
    throw new Error(await parseSyncError(res, '从飞书云空间拉取失败'));
  }
  return (await res.json()) as FeishuSyncActionResult;
}

export async function applyPendingFeishuSecrets(
  masterPassword?: string
): Promise<FeishuSyncActionResult> {
  const res = await fetch('/api/sync/feishu/secrets/apply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(masterPassword ? { masterPassword } : {})
  });
  if (!res.ok) {
    throw new Error(await parseSyncError(res, '解密并还原数据源密钥失败'));
  }
  return (await res.json()) as FeishuSyncActionResult;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatCountdownSeconds(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '未知';
  if (seconds <= 0) return '已过期';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${mins} 分钟`;
  if (mins > 0) return `${mins} 分钟`;
  return `${seconds} 秒`;
}
