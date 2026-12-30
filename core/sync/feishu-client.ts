import {
  FEISHU_MULTIPART_BLOCK_BYTES,
  FEISHU_SYNC_DEFAULT_API_BASE,
  FEISHU_SYNC_DEFAULT_AUTH_BASE,
  FEISHU_SYNC_DEFAULT_SCOPES,
  FEISHU_UPLOAD_ALL_MAX_BYTES,
  FeishuSyncError
} from './types.js';

export interface FeishuOAuthTokenResponse {
  accessToken: string;
  expiresIn: number;
  refreshToken?: string;
  refreshTokenExpiresIn?: number;
  scope?: string;
}

export interface FeishuUserInfo {
  name?: string;
  openId?: string;
  avatarUrl?: string;
}

export interface FeishuDriveFileEntry {
  token: string;
  name: string;
  type: string;
  parentToken?: string;
  createdTime?: string;
  modifiedTime?: string;
  url?: string;
}

export interface FeishuUploadResult {
  fileToken: string;
  version?: string;
}

export interface FeishuClientOptions {
  apiBaseUrl?: string;
  authBaseUrl?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

const TOKEN_EXPIRED_CODES = new Set<number>([
  99991663, // tenant/user token invalid
  99991668, // invalid access token
  99991677, // token expired
  20005, // invalid access token
  1061005 // drive auth failed
]);

const REFRESH_INVALID_CODES = new Set<number>([
  20026, // invalid refresh token
  20037, // refresh token expired (incl. 365d limit)
  20064, // refresh token used
  20010 // user has no app access
]);

const RATE_LIMIT_CODES = new Set<number>([99991400, 99991403, 1061045]);

export function isFeishuTokenExpiredError(err: unknown): boolean {
  if (!(err instanceof FeishuSyncError)) return false;
  if (err.code === 'TOKEN_EXPIRED') return true;
  const apiCode = Number(err.details?.feishuCode);
  return err.statusCode === 401 || TOKEN_EXPIRED_CODES.has(apiCode);
}

export function isFeishuRefreshInvalidError(err: unknown): boolean {
  if (!(err instanceof FeishuSyncError)) return false;
  const apiCode = Number(err.details?.feishuCode);
  const oauthErr = String(err.details?.oauthError ?? '').toLowerCase();
  return (
    REFRESH_INVALID_CODES.has(apiCode) ||
    oauthErr === 'invalid_grant' ||
    oauthErr === 'invalid_token'
  );
}

export function isFeishuNotFoundError(err: unknown): boolean {
  if (!(err instanceof FeishuSyncError)) return false;
  const apiCode = Number(err.details?.feishuCode);
  return err.statusCode === 404 || apiCode === 1061003 || apiCode === 1061007;
}

function normalizeBase(url: string | undefined, fallback: string): string {
  return (url?.trim() || fallback).replace(/\/+$/, '');
}

export function buildFeishuAuthorizeUrl(params: {
  authBaseUrl?: string;
  appId: string;
  redirectUri: string;
  state: string;
  scopes?: readonly string[];
}): string {
  const authBase = normalizeBase(params.authBaseUrl, FEISHU_SYNC_DEFAULT_AUTH_BASE);
  const scopeList = params.scopes && params.scopes.length > 0 ? params.scopes : FEISHU_SYNC_DEFAULT_SCOPES;
  const url = new URL(`${authBase}/open-apis/authen/v1/authorize`);
  url.searchParams.set('client_id', params.appId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', scopeList.join(' '));
  url.searchParams.set('state', params.state);
  return url.toString();
}

export class FeishuDriveClient {
  private readonly apiBaseUrl: string;
  private readonly authBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: FeishuClientOptions = {}) {
    this.apiBaseUrl = normalizeBase(options.apiBaseUrl, FEISHU_SYNC_DEFAULT_API_BASE);
    this.authBaseUrl = normalizeBase(options.authBaseUrl, FEISHU_SYNC_DEFAULT_AUTH_BASE);
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 25_000;
  }

  private async doFetch(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchFn(url, {
        ...init,
        signal: controller.signal
      });
    } catch (err) {
      throw new FeishuSyncError(
        'FEISHU_API_ERROR',
        `连接飞书接口失败：${err instanceof Error ? err.message : String(err)}`,
        502
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchJson(url: string, init: RequestInit, attempt = 0): Promise<Record<string, unknown>> {
    const res = await this.doFetch(url, init);
    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = { raw: text.slice(0, 400) };
    }

    const feishuCode = typeof parsed.code === 'number' ? parsed.code : undefined;
    const oauthError = typeof parsed.error === 'string' ? parsed.error : undefined;

    if (res.status === 429 || (feishuCode !== undefined && RATE_LIMIT_CODES.has(feishuCode))) {
      const resetHeader = Number(res.headers.get('x-ogw-ratelimit-reset'));
      if (attempt < 1 && Number.isFinite(resetHeader) && resetHeader > 0 && resetHeader <= 3) {
        await new Promise((r) => setTimeout(r, resetHeader * 1000));
        return this.fetchJson(url, init, attempt + 1);
      }
      const msg =
        feishuCode === 99991403
          ? '飞书租户本月 OpenAPI 调用总量已达上限（99991403），请等待次月 1 号重置或升级套餐。'
          : `飞书接口触发频控限流（${feishuCode ?? res.status}），请稍后重试。`;
      throw new FeishuSyncError('RATE_LIMITED', msg, 429, {
        feishuCode,
        retryAfterSeconds: Number.isFinite(resetHeader) ? resetHeader : undefined
      });
    }

    if (res.status === 401 || (feishuCode !== undefined && TOKEN_EXPIRED_CODES.has(feishuCode))) {
      throw new FeishuSyncError(
        'TOKEN_EXPIRED',
        `飞书访问令牌已失效或过期（${feishuCode ?? res.status}）：${String(parsed.msg ?? parsed.error_description ?? '')}`,
        401,
        { feishuCode, oauthError }
      );
    }

    if (!res.ok || (feishuCode !== undefined && feishuCode !== 0) || oauthError) {
      const detailMsg = String(
        parsed.error_description ?? parsed.msg ?? parsed.message ?? oauthError ?? `HTTP ${res.status}`
      );
      throw new FeishuSyncError(
        oauthError ? 'OAUTH_EXCHANGE_FAILED' : 'FEISHU_API_ERROR',
        `飞书接口返回错误（${feishuCode ?? oauthError ?? res.status}）：${detailMsg}`,
        res.status >= 400 ? res.status : 502,
        { feishuCode, oauthError }
      );
    }

    return parsed;
  }

  buildAuthorizeUrl(params: {
    appId: string;
    redirectUri: string;
    state: string;
    scopes?: readonly string[];
  }): string {
    return buildFeishuAuthorizeUrl({
      authBaseUrl: this.authBaseUrl,
      ...params
    });
  }

  async exchangeCodeForTokens(params: {
    appId: string;
    appSecret: string;
    code: string;
    redirectUri: string;
  }): Promise<FeishuOAuthTokenResponse> {
    const body = await this.fetchJson(`${this.apiBaseUrl}/open-apis/authen/v2/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: params.appId,
        client_secret: params.appSecret,
        code: params.code,
        redirect_uri: params.redirectUri
      })
    });

    const data = (body.data && typeof body.data === 'object'
      ? (body.data as Record<string, unknown>)
      : body) as Record<string, unknown>;

    const accessToken = typeof data.access_token === 'string' ? data.access_token : '';
    if (!accessToken) {
      throw new FeishuSyncError(
        'OAUTH_EXCHANGE_FAILED',
        '飞书 OAuth 响应中缺少 access_token。',
        502
      );
    }

    return {
      accessToken,
      expiresIn: Math.max(60, Number(data.expires_in) || 7200),
      refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
      refreshTokenExpiresIn:
        typeof data.refresh_token_expires_in === 'number' && data.refresh_token_expires_in > 0
          ? data.refresh_token_expires_in
          : undefined,
      scope: typeof data.scope === 'string' ? data.scope : undefined
    };
  }

  async refreshAccessToken(params: {
    appId: string;
    appSecret: string;
    refreshToken: string;
  }): Promise<FeishuOAuthTokenResponse> {
    const body = await this.fetchJson(`${this.apiBaseUrl}/open-apis/authen/v2/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        client_id: params.appId,
        client_secret: params.appSecret,
        refresh_token: params.refreshToken
      })
    });

    const data = (body.data && typeof body.data === 'object'
      ? (body.data as Record<string, unknown>)
      : body) as Record<string, unknown>;

    const accessToken = typeof data.access_token === 'string' ? data.access_token : '';
    if (!accessToken) {
      throw new FeishuSyncError(
        'TOKEN_EXPIRED',
        '飞书刷新 Token 响应中缺少新的 access_token。',
        401
      );
    }

    return {
      accessToken,
      expiresIn: Math.max(60, Number(data.expires_in) || 7200),
      refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
      refreshTokenExpiresIn:
        typeof data.refresh_token_expires_in === 'number' && data.refresh_token_expires_in > 0
          ? data.refresh_token_expires_in
          : undefined,
      scope: typeof data.scope === 'string' ? data.scope : undefined
    };
  }

  async getUserInfo(accessToken: string): Promise<FeishuUserInfo | null> {
    try {
      const body = await this.fetchJson(`${this.apiBaseUrl}/open-apis/authen/v1/user_info`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      const data = (body.data ?? {}) as Record<string, unknown>;
      return {
        name: typeof data.name === 'string' ? data.name : undefined,
        openId: typeof data.open_id === 'string' ? data.open_id : undefined,
        avatarUrl: typeof data.avatar_thumb === 'string' ? data.avatar_thumb : undefined
      };
    } catch {
      return null;
    }
  }

  async getRootFolderMeta(accessToken: string): Promise<{ token: string; id?: string; userId?: string }> {
    const body = await this.fetchJson(
      `${this.apiBaseUrl}/open-apis/drive/explorer/v2/root_folder/meta`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` }
      }
    );
    const data = (body.data ?? {}) as Record<string, unknown>;
    const token = typeof data.token === 'string' ? data.token : '';
    if (!token) {
      throw new FeishuSyncError('FEISHU_API_ERROR', '获取飞书云空间根目录 token 失败。', 502);
    }
    return {
      token,
      id: typeof data.id === 'string' ? data.id : undefined,
      userId: typeof data.user_id === 'string' ? data.user_id : undefined
    };
  }

  async listFolderFiles(accessToken: string, folderToken: string): Promise<FeishuDriveFileEntry[]> {
    const files: FeishuDriveFileEntry[] = [];
    let pageToken: string | undefined;

    for (let page = 0; page < 20; page += 1) {
      const url = new URL(`${this.apiBaseUrl}/open-apis/drive/v1/files`);
      url.searchParams.set('folder_token', folderToken);
      url.searchParams.set('page_size', '200');
      if (pageToken) {
        url.searchParams.set('page_token', pageToken);
      }

      const body = await this.fetchJson(url.toString(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` }
      });

      const data = (body.data ?? {}) as Record<string, unknown>;
      const list = Array.isArray(data.files) ? (data.files as Array<Record<string, unknown>>) : [];
      for (const item of list) {
        if (typeof item.token !== 'string' || typeof item.name !== 'string') continue;
        files.push({
          token: item.token,
          name: item.name,
          type: typeof item.type === 'string' ? item.type : 'file',
          parentToken: typeof item.parent_token === 'string' ? item.parent_token : undefined,
          createdTime: typeof item.created_time === 'string' ? item.created_time : undefined,
          modifiedTime: typeof item.modified_time === 'string' ? item.modified_time : undefined,
          url: typeof item.url === 'string' ? item.url : undefined
        });
      }

      const hasMore = Boolean(data.has_more);
      const nextToken = typeof data.next_page_token === 'string' ? data.next_page_token : undefined;
      if (!hasMore || !nextToken) {
        break;
      }
      pageToken = nextToken;
    }

    return files;
  }

  async createFolder(
    accessToken: string,
    parentFolderToken: string,
    name: string
  ): Promise<{ token: string; url?: string }> {
    const body = await this.fetchJson(
      `${this.apiBaseUrl}/open-apis/drive/v1/files/create_folder`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=utf-8'
        },
        body: JSON.stringify({
          folder_token: parentFolderToken,
          name
        })
      }
    );
    const data = (body.data ?? {}) as Record<string, unknown>;
    const token = typeof data.token === 'string' ? data.token : '';
    if (!token) {
      throw new FeishuSyncError('FEISHU_API_ERROR', `创建飞书同步文件夹「${name}」失败。`, 502);
    }
    return {
      token,
      url: typeof data.url === 'string' ? data.url : undefined
    };
  }

  async uploadFile(
    accessToken: string,
    params: {
      parentNode: string;
      fileName: string;
      content: Buffer;
      fileToken?: string;
    }
  ): Promise<FeishuUploadResult> {
    if (params.content.length === 0) {
      throw new FeishuSyncError('VALIDATION_ERROR', `飞书不支持上传空文件：${params.fileName}`, 400);
    }

    if (params.content.length <= FEISHU_UPLOAD_ALL_MAX_BYTES) {
      return this.uploadAll(accessToken, params);
    }

    return this.uploadMultipart(accessToken, params);
  }

  private async uploadAll(
    accessToken: string,
    params: {
      parentNode: string;
      fileName: string;
      content: Buffer;
      fileToken?: string;
    }
  ): Promise<FeishuUploadResult> {
    const form = new FormData();
    form.set('file_name', params.fileName);
    form.set('parent_type', 'explorer');
    form.set('parent_node', params.parentNode);
    form.set('size', String(params.content.length));
    if (params.fileToken) {
      form.set('file_token', params.fileToken);
    }
    const blobBytes = new Uint8Array(params.content.byteLength);
    blobBytes.set(params.content);
    form.set(
      'file',
      new Blob([blobBytes], { type: 'application/octet-stream' }),
      params.fileName
    );

    const body = await this.fetchJson(`${this.apiBaseUrl}/open-apis/drive/v1/files/upload_all`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`
      },
      body: form
    });

    const data = (body.data ?? {}) as Record<string, unknown>;
    const fileToken =
      typeof data.file_token === 'string' ? data.file_token : params.fileToken ?? '';
    if (!fileToken) {
      throw new FeishuSyncError('FEISHU_API_ERROR', `上传文件「${params.fileName}」未返回 file_token。`, 502);
    }
    return {
      fileToken,
      version: data.version !== undefined ? String(data.version) : undefined
    };
  }

  private async uploadMultipart(
    accessToken: string,
    params: {
      parentNode: string;
      fileName: string;
      content: Buffer;
      fileToken?: string;
    }
  ): Promise<FeishuUploadResult> {
    const preparePayload: Record<string, unknown> = {
      file_name: params.fileName,
      parent_type: 'explorer',
      parent_node: params.parentNode,
      size: params.content.length
    };
    if (params.fileToken) {
      preparePayload.file_token = params.fileToken;
    }

    const prep = await this.fetchJson(
      `${this.apiBaseUrl}/open-apis/drive/v1/files/upload_prepare`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=utf-8'
        },
        body: JSON.stringify(preparePayload)
      }
    );

    const prepData = (prep.data ?? {}) as Record<string, unknown>;
    const uploadId = typeof prepData.upload_id === 'string' ? prepData.upload_id : '';
    const blockSize = Math.max(1024 * 1024, Number(prepData.block_size) || FEISHU_MULTIPART_BLOCK_BYTES);
    const blockNum = Math.max(
      1,
      Number(prepData.block_num) || Math.ceil(params.content.length / blockSize)
    );
    if (!uploadId) {
      throw new FeishuSyncError('FEISHU_API_ERROR', `分片预上传「${params.fileName}」失败。`, 502);
    }

    for (let seq = 0; seq < blockNum; seq += 1) {
      const start = seq * blockSize;
      const end = Math.min(params.content.length, start + blockSize);
      const chunk = params.content.subarray(start, end);
      const chunkBytes = new Uint8Array(chunk.byteLength);
      chunkBytes.set(chunk);

      const form = new FormData();
      form.set('upload_id', uploadId);
      form.set('seq', String(seq));
      form.set('size', String(chunk.length));
      form.set('file', new Blob([chunkBytes], { type: 'application/octet-stream' }), params.fileName);

      await this.fetchJson(`${this.apiBaseUrl}/open-apis/drive/v1/files/upload_part`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        body: form
      });
    }

    const fin = await this.fetchJson(
      `${this.apiBaseUrl}/open-apis/drive/v1/files/upload_finish`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=utf-8'
        },
        body: JSON.stringify({
          upload_id: uploadId,
          block_num: blockNum
        })
      }
    );

    const finData = (fin.data ?? {}) as Record<string, unknown>;
    const fileToken =
      typeof finData.file_token === 'string' ? finData.file_token : params.fileToken ?? '';
    if (!fileToken) {
      throw new FeishuSyncError('FEISHU_API_ERROR', `完成分片上传「${params.fileName}」未返回 file_token。`, 502);
    }
    return {
      fileToken,
      version: finData.version !== undefined ? String(finData.version) : undefined
    };
  }

  async downloadFile(accessToken: string, fileToken: string): Promise<{ buffer: Buffer; sizeBytes: number }> {
    const res = await this.doFetch(
      `${this.apiBaseUrl}/open-apis/drive/v1/files/${encodeURIComponent(fileToken)}/download`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`
        }
      }
    );

    if (res.status === 401) {
      throw new FeishuSyncError('TOKEN_EXPIRED', '下载云端文件时飞书访问令牌已过期。', 401);
    }
    if (res.status === 404) {
      throw new FeishuSyncError('FEISHU_API_ERROR', `云端文件不存在（${fileToken}）。`, 404, {
        feishuCode: 1061007
      });
    }
    if (res.status === 429) {
      throw new FeishuSyncError('RATE_LIMITED', '下载飞书文件触发频控限流，请稍后重试。', 429);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new FeishuSyncError(
        'FEISHU_API_ERROR',
        `下载飞书文件失败（HTTP ${res.status}）：${text.slice(0, 200)}`,
        res.status
      );
    }

    const arrayBuf = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    return { buffer, sizeBytes: buffer.length };
  }

  /**
   * Lightweight 1-byte Range request to determine remote file size without downloading full content.
   */
  async probeFileSize(accessToken: string, fileToken: string): Promise<number | null> {
    const res = await this.doFetch(
      `${this.apiBaseUrl}/open-apis/drive/v1/files/${encodeURIComponent(fileToken)}/download`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Range: 'bytes=0-0'
        }
      }
    );

    if (res.status === 401) {
      throw new FeishuSyncError('TOKEN_EXPIRED', '探测文件大小时飞书访问令牌已过期。', 401);
    }
    if (!res.ok && res.status !== 206) {
      return null;
    }

    const contentRange = res.headers.get('content-range');
    if (contentRange) {
      const match = /\/(\d+)\s*$/.exec(contentRange);
      if (match) {
        await res.arrayBuffer().catch(() => undefined);
        return Number(match[1]);
      }
    }
    const contentLength = Number(res.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength >= 0 && res.status === 200) {
      await res.arrayBuffer().catch(() => undefined);
      return contentLength;
    }
    const buf = await res.arrayBuffer().catch(() => null);
    return buf ? buf.byteLength : null;
  }
}
