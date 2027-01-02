import type {
  ObsidianConflictDetail,
  ObsidianFileDetail,
  ObsidianGraphData,
  ObsidianNoteDetail,
  ObsidianResolveLinkResult,
  ObsidianSearchHit,
  ObsidianVaultInfo,
  ObsidianVaultTreeResponse
} from '../../../obsidian/types.js';

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `${fallback} (${res.status})`;
    const json = JSON.parse(text) as { message?: unknown; error?: unknown };
    if (typeof json.message === 'string' && json.message.trim()) return json.message;
    if (typeof json.error === 'string' && json.error.trim()) return json.error;
    return `${fallback} (${res.status})`;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

export async function fetchObsidianVaults(): Promise<{
  vaults: ObsidianVaultInfo[];
  candidates: ObsidianVaultInfo[];
}> {
  const res = await fetch('/api/obsidian/vaults', { cache: 'no-store' });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '获取 Obsidian 仓库列表失败'));
  const data = (await res.json()) as {
    vaults: ObsidianVaultInfo[];
    candidates: ObsidianVaultInfo[];
  };
  return {
    vaults: data.vaults ?? [],
    candidates: data.candidates ?? []
  };
}

export async function connectObsidianVault(dirPath: string): Promise<ObsidianVaultInfo> {
  const res = await fetch('/api/obsidian/vaults', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: dirPath })
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '接入本地仓库失败'));
  const data = (await res.json()) as { vault: ObsidianVaultInfo };
  return data.vault;
}

export async function fetchObsidianTree(
  vaultId?: string,
  refresh = false
): Promise<ObsidianVaultTreeResponse> {
  const qs = new URLSearchParams();
  if (vaultId) qs.set('vaultId', vaultId);
  if (refresh) qs.set('refresh', '1');
  const res = await fetch(`/api/obsidian/tree?${qs.toString()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '加载仓库目录树失败'));
  return (await res.json()) as ObsidianVaultTreeResponse;
}

export async function fetchObsidianNote(
  vaultId: string,
  notePath: string
): Promise<ObsidianNoteDetail> {
  const qs = new URLSearchParams({ vaultId, path: notePath });
  const res = await fetch(`/api/obsidian/note?${qs.toString()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '读取笔记失败'));
  const data = (await res.json()) as { note: ObsidianNoteDetail };
  return data.note;
}

export async function fetchObsidianFile(
  vaultId: string,
  filePath: string
): Promise<ObsidianFileDetail> {
  const qs = new URLSearchParams({ vaultId, path: filePath });
  const res = await fetch(`/api/obsidian/file?${qs.toString()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '读取文件信息失败'));
  const data = (await res.json()) as { file: ObsidianFileDetail };
  return data.file;
}

export async function openObsidianEntryExternally(params: {
  vaultId: string;
  path: string;
  mode?: 'open' | 'reveal';
}): Promise<{ ok: true; path: string; mode: 'open' | 'reveal' }> {
  const res = await fetch('/api/obsidian/open-external', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '调用系统应用打开失败'));
  return (await res.json()) as { ok: true; path: string; mode: 'open' | 'reveal' };
}

export type SaveObsidianNoteResult =
  | { ok: true; note: ObsidianNoteDetail }
  | { ok: false; conflict: ObsidianConflictDetail };

export async function saveObsidianNote(params: {
  vaultId: string;
  path: string;
  content: string;
  expectedSha256?: string;
  force?: boolean;
}): Promise<SaveObsidianNoteResult> {
  const res = await fetch('/api/obsidian/note', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (res.status === 409) {
    const conflict = (await res.json()) as ObsidianConflictDetail;
    return { ok: false, conflict };
  }
  if (!res.ok) throw new Error(await parseErrorMessage(res, '保存笔记失败'));
  const data = (await res.json()) as { note: ObsidianNoteDetail };
  return { ok: true, note: data.note };
}

export async function createObsidianNote(params: {
  vaultId: string;
  path: string;
  content?: string;
}): Promise<ObsidianNoteDetail> {
  const res = await fetch('/api/obsidian/note', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '新建笔记失败'));
  const data = (await res.json()) as { note: ObsidianNoteDetail };
  return data.note;
}

export async function createObsidianFolder(params: {
  vaultId: string;
  path: string;
}): Promise<{ ok: true; path: string }> {
  const res = await fetch('/api/obsidian/folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '新建文件夹失败'));
  return (await res.json()) as { ok: true; path: string };
}

export async function renameObsidianEntry(params: {
  vaultId: string;
  oldPath: string;
  newPath: string;
  updateLinks?: boolean;
}): Promise<{ ok: true; oldPath: string; newPath: string; updatedLinksCount: number }> {
  const res = await fetch('/api/obsidian/rename', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '重命名失败'));
  return (await res.json()) as {
    ok: true;
    oldPath: string;
    newPath: string;
    updatedLinksCount: number;
  };
}

export async function deleteObsidianEntry(
  vaultId: string,
  targetPath: string,
  permanent = false
): Promise<{ ok: true; path: string; trashedTo?: string }> {
  const qs = new URLSearchParams({
    vaultId,
    path: targetPath,
    permanent: permanent ? 'true' : 'false'
  });
  const res = await fetch(`/api/obsidian/entry?${qs.toString()}`, {
    method: 'DELETE'
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '删除失败'));
  return (await res.json()) as { ok: true; path: string; trashedTo?: string };
}

export async function searchObsidianVault(params: {
  vaultId: string;
  query?: string;
  tag?: string;
  limit?: number;
}): Promise<{ hits: ObsidianSearchHit[]; total: number }> {
  const qs = new URLSearchParams({ vaultId: params.vaultId });
  if (params.query) qs.set('q', params.query);
  if (params.tag) qs.set('tag', params.tag);
  if (params.limit) qs.set('limit', String(params.limit));
  const res = await fetch(`/api/obsidian/search?${qs.toString()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '搜索仓库失败'));
  const data = (await res.json()) as { hits: ObsidianSearchHit[]; total: number };
  return { hits: data.hits ?? [], total: data.total ?? 0 };
}

export async function fetchObsidianGraph(
  vaultId: string,
  options?: { focusPath?: string; depth?: number }
): Promise<ObsidianGraphData> {
  const qs = new URLSearchParams({ vaultId });
  if (options?.focusPath) qs.set('focusPath', options.focusPath);
  if (options?.depth) qs.set('depth', String(options.depth));
  const res = await fetch(`/api/obsidian/graph?${qs.toString()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '加载关系图谱失败'));
  return (await res.json()) as ObsidianGraphData;
}

export async function resolveObsidianLink(
  vaultId: string,
  target: string,
  fromPath?: string
): Promise<ObsidianResolveLinkResult> {
  const qs = new URLSearchParams({ vaultId, target });
  if (fromPath) qs.set('fromPath', fromPath);
  const res = await fetch(`/api/obsidian/resolve-link?${qs.toString()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '解析双链失败'));
  return (await res.json()) as ObsidianResolveLinkResult;
}

export async function uploadObsidianAsset(params: {
  vaultId: string;
  fileName: string;
  base64Data: string;
  fromPath?: string;
}): Promise<{ ok: true; path: string; fileName: string; wikiEmbed: string; assetUrl: string }> {
  const res = await fetch('/api/obsidian/asset', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '上传附件失败'));
  return (await res.json()) as {
    ok: true;
    path: string;
    fileName: string;
    wikiEmbed: string;
    assetUrl: string;
  };
}

export function buildObsidianAssetUrl(
  vaultId: string,
  params: { path?: string; target?: string; fromPath?: string; download?: boolean; transcode?: 'jpeg' }
): string {
  const qs = new URLSearchParams({ vaultId });
  if (params.path) qs.set('path', params.path);
  if (params.target) qs.set('target', params.target);
  if (params.fromPath) qs.set('fromPath', params.fromPath);
  if (params.download) qs.set('download', '1');
  if (params.transcode) qs.set('transcode', params.transcode);
  return `/api/obsidian/asset?${qs.toString()}`;
}
