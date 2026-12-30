import type { UpdaterStatusSnapshot } from '../../../updater/types.js';

export interface UpdaterStatusResponse {
  ok: true;
  canMutate: boolean;
  status: UpdaterStatusSnapshot;
}

export interface ApplyWorkbenchUpdateResponse {
  ok: true;
  fromVersion: string;
  toVersion: string;
  backupDir: string | null;
  newPluginIds: string[];
  linkedAgentsRequiringMcpReconnect?: string[];
  restarting: boolean;
  status: UpdaterStatusSnapshot;
}

export interface InstallOfficialPluginResponse {
  ok: true;
  pluginId: string;
  version: string;
  action: 'installed' | 'updated';
  enabled: boolean;
  status: UpdaterStatusSnapshot;
}

function isValidUpdaterResponse(raw: unknown): raw is UpdaterStatusResponse {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (obj.ok !== true || !obj.status || typeof obj.status !== 'object') return false;
  const st = obj.status as Record<string, unknown>;
  return typeof st.currentVersion === 'string' && Array.isArray(st.catalogPlugins);
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const json = (await res.json()) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof json.error === 'object' && json.error?.message) {
      return json.error.message;
    }
    if (typeof json.error === 'string') return json.error;
    if (json.message) return json.message;
  } catch {
    // ignore JSON parse failure
  }
  return `${fallback} (HTTP ${res.status})`;
}

export async function fetchUpdaterStatus(): Promise<UpdaterStatusResponse | null> {
  try {
    const res = await fetch('/api/updater/status', {
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) return null;
    const data: unknown = await res.json();
    return isValidUpdaterResponse(data) ? data : null;
  } catch {
    return null;
  }
}

export async function triggerUpdaterCheck(): Promise<UpdaterStatusResponse> {
  const res = await fetch('/api/updater/check', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: '{}'
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, '检查更新失败'));
  }
  const data: unknown = await res.json();
  if (!isValidUpdaterResponse(data)) {
    throw new Error('更新状态响应格式无效');
  }
  return data;
}

export async function updateUpdaterPreferencesApi(patch: {
  telemetryEnabled?: boolean;
  autoUpdateEnabled?: boolean;
}): Promise<UpdaterStatusResponse> {
  const res = await fetch('/api/updater/preferences', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify(patch)
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, '保存更新偏好失败'));
  }
  const data: unknown = await res.json();
  if (!isValidUpdaterResponse(data)) {
    throw new Error('更新状态响应格式无效');
  }
  return data;
}

export async function dismissUpdaterNoticeApi(payload: {
  releaseVersion?: string | null;
  announcementId?: string | null;
  acknowledgeLastUpdate?: boolean;
  markBuiltinPluginsSeen?: boolean;
}): Promise<UpdaterStatusResponse> {
  const res = await fetch('/api/updater/dismiss', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, '忽略通知失败'));
  }
  const data: unknown = await res.json();
  if (!isValidUpdaterResponse(data)) {
    throw new Error('更新状态响应格式无效');
  }
  return data;
}

export async function applyWorkbenchUpdateApi(): Promise<ApplyWorkbenchUpdateResponse> {
  const res = await fetch('/api/updater/apply', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: '{}'
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, '执行工作台更新失败'));
  }
  return (await res.json()) as ApplyWorkbenchUpdateResponse;
}

export async function installOfficialCatalogPluginApi(
  pluginId: string,
  enableOnFirstInstall = true
): Promise<InstallOfficialPluginResponse> {
  const res = await fetch(
    `/api/updater/plugins/${encodeURIComponent(pluginId)}/install`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({ enableOnFirstInstall })
    }
  );
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, '安装官方插件失败'));
  }
  return (await res.json()) as InstallOfficialPluginResponse;
}

export async function waitForServerRestartVersion(
  expectedVersion: string,
  timeoutMs = 20_000
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  await new Promise((r) => setTimeout(r, 600));
  while (Date.now() < deadline) {
    try {
      const res = await fetch('/api/health', {
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; version?: string };
        if (data.ok && (!expectedVersion || data.version === expectedVersion)) {
          return true;
        }
      }
    } catch {
      // Server is mid-restart; retry shortly
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}
