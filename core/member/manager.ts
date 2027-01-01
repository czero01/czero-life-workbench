import path from 'node:path';
import {
  type PluginAccessTier,
  SpaceOperationError,
  isMemberPluginId
} from '../schema/index.js';
import { DEFAULT_UPDATE_API_BASE_URL } from '../updater/types.js';
import {
  deleteMemberAccountSecret,
  readMemberAccountSecret,
  writeMemberAccountSecret
} from './store.js';
import {
  evaluateMemberEntitlementFromStatus,
  recomputeLiveUserFlags
} from './entitlement.js';
import type {
  MemberAccountStatusSnapshot,
  MemberAuthChannel,
  MemberFreeCommunityInfo,
  MemberPluginEntitlement,
  MemberUserProfile
} from './types.js';

export { evaluateMemberEntitlementFromStatus, recomputeLiveUserFlags };

const AUTH_TIMEOUT_MS = 10_000;
const CLOUD_PROXY_TIMEOUT_MS = 20_000;
const STATUS_CACHE_TTL_MS = 2 * 60 * 1000;
const DEFAULT_MEMBERSHIP_URL = 'https://c-zero.site/membership';

export const DEFAULT_MEMBER_FREE_COMMUNITY: MemberFreeCommunityInfo = {
  enabled: true,
  name: '零号造物社 · AI 共学群',
  tagline: '扫码进群看置顶公告，免费领取 3 天会员体验码',
  qrImage: 'https://c-zero.site/media/free-community-qr.png',
  wechatId: '',
  noteHint: '微信扫码直进（免加好友）· 群置顶公告内含 3 天体验码',
  highlights: [
    '进群看置顶群公告领 3 天体验码，解锁体验会员可用插件与 L1–L3 课程',
    '最新 AI 工具与工作台会员插件实操问题群里直接交流',
    '0 广告 · 先潜水也欢迎'
  ]
};

export interface MemberAccountManagerOptions {
  spaceDir: string;
  apiBaseUrl?: string;
  fetchFn?: typeof fetch;
  onStatusChanged?: (status: MemberAccountStatusSnapshot) => void;
}

function normalizeFreeCommunity(raw: unknown): MemberFreeCommunityInfo {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_MEMBER_FREE_COMMUNITY;
  }
  const obj = raw as Partial<MemberFreeCommunityInfo>;
  return {
    enabled: obj.enabled !== false,
    name:
      typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim()
        : DEFAULT_MEMBER_FREE_COMMUNITY.name,
    tagline:
      typeof obj.tagline === 'string' && obj.tagline.trim()
        ? obj.tagline.trim()
        : DEFAULT_MEMBER_FREE_COMMUNITY.tagline,
    qrImage:
      typeof obj.qrImage === 'string' && obj.qrImage.trim()
        ? obj.qrImage.trim()
        : DEFAULT_MEMBER_FREE_COMMUNITY.qrImage,
    wechatId: typeof obj.wechatId === 'string' ? obj.wechatId.trim() : '',
    noteHint:
      typeof obj.noteHint === 'string' && obj.noteHint.trim()
        ? obj.noteHint.trim()
        : DEFAULT_MEMBER_FREE_COMMUNITY.noteHint,
    highlights:
      Array.isArray(obj.highlights) && obj.highlights.length > 0
        ? obj.highlights.filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
        : DEFAULT_MEMBER_FREE_COMMUNITY.highlights
  };
}

function parseErrorJson(raw: unknown, fallback: string): { code?: string; message: string } {
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const msg =
      typeof obj.error === 'string' && obj.error.trim()
        ? obj.error.trim()
        : typeof obj.message === 'string' && obj.message.trim()
          ? obj.message.trim()
          : fallback;
    const code = typeof obj.code === 'string' ? obj.code : undefined;
    return { code, message: msg };
  }
  return { message: fallback };
}

export class MemberAccountManager {
  private readonly spaceDir: string;
  private readonly apiBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly onStatusChanged?: (status: MemberAccountStatusSnapshot) => void;

  private lastCheckedAtMs = 0;
  private cachedFreeCommunity: MemberFreeCommunityInfo = DEFAULT_MEMBER_FREE_COMMUNITY;
  private cachedMembershipUrl = DEFAULT_MEMBERSHIP_URL;
  private sessionExpiredNotice = false;
  private lastError: string | null = null;
  private offline = false;

  constructor(options: MemberAccountManagerOptions) {
    this.spaceDir = path.resolve(options.spaceDir);
    this.apiBaseUrl = (
      options.apiBaseUrl?.trim() ||
      process.env.CZERO_UPDATE_API_BASE?.trim() ||
      DEFAULT_UPDATE_API_BASE_URL
    ).replace(/\/+$/, '');
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.onStatusChanged = options.onStatusChanged;
  }

  private emitStatus(status: MemberAccountStatusSnapshot): MemberAccountStatusSnapshot {
    this.onStatusChanged?.(status);
    return status;
  }

  async getBearerToken(): Promise<string | null> {
    const stored = await readMemberAccountSecret(this.spaceDir);
    return stored?.sessionToken ?? null;
  }

  async getStatus(options?: { refresh?: boolean }): Promise<MemberAccountStatusSnapshot> {
    const stored = await readMemberAccountSecret(this.spaceDir);
    if (stored?.freeCommunity) {
      this.cachedFreeCommunity = normalizeFreeCommunity(stored.freeCommunity);
    }
    if (stored?.membershipUrl) {
      this.cachedMembershipUrl = stored.membershipUrl;
    }

    const nowMs = Date.now();
    const shouldFetch =
      Boolean(options?.refresh) ||
      nowMs - this.lastCheckedAtMs > STATUS_CACHE_TTL_MS ||
      (stored && !stored.user);

    if (shouldFetch) {
      try {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (stored?.sessionToken) {
          headers.Authorization = `Bearer ${stored.sessionToken}`;
        }
        const res = await this.fetchFn(`${this.apiBaseUrl}/auth/me`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(AUTH_TIMEOUT_MS)
        });
        const json = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          authenticated?: boolean;
          code?: string;
          error?: string;
          user?: MemberUserProfile | null;
          freeCommunity?: MemberFreeCommunityInfo;
          membershipUrl?: string;
        };

        if (json.freeCommunity) {
          this.cachedFreeCommunity = normalizeFreeCommunity(json.freeCommunity);
        }
        if (typeof json.membershipUrl === 'string' && json.membershipUrl.trim()) {
          this.cachedMembershipUrl = json.membershipUrl.trim();
        }
        this.lastCheckedAtMs = Date.now();
        this.offline = false;

        if (res.status === 401 || json.code === 'SESSION_EXPIRED') {
          if (stored) {
            await deleteMemberAccountSecret(this.spaceDir);
          }
          this.sessionExpiredNotice = true;
          this.lastError = json.error || '登录会话已失效，请重新登录';
          return {
            authenticated: false,
            user: null,
            freeCommunity: this.cachedFreeCommunity,
            membershipUrl: this.cachedMembershipUrl,
            sessionExpiredNotice: true,
            offline: false,
            lastCheckedAt: new Date(this.lastCheckedAtMs).toISOString(),
            lastError: this.lastError
          };
        }

        if (res.ok && json.authenticated && json.user && stored) {
          const liveUser = recomputeLiveUserFlags(json.user);
          await writeMemberAccountSecret(this.spaceDir, {
            ...stored,
            user: liveUser,
            freeCommunity: this.cachedFreeCommunity,
            membershipUrl: this.cachedMembershipUrl,
            updatedAt: new Date().toISOString()
          });
          this.sessionExpiredNotice = false;
          this.lastError = null;
          return {
            authenticated: true,
            user: liveUser,
            freeCommunity: this.cachedFreeCommunity,
            membershipUrl: this.cachedMembershipUrl,
            sessionExpiredNotice: false,
            offline: false,
            lastCheckedAt: new Date(this.lastCheckedAtMs).toISOString(),
            lastError: null
          };
        }

        this.lastError = null;
        return {
          authenticated: false,
          user: null,
          freeCommunity: this.cachedFreeCommunity,
          membershipUrl: this.cachedMembershipUrl,
          sessionExpiredNotice: this.sessionExpiredNotice,
          offline: false,
          lastCheckedAt: new Date(this.lastCheckedAtMs).toISOString(),
          lastError: null
        };
      } catch (err) {
        this.offline = true;
        this.lastError =
          err instanceof Error ? `暂无法连接会员服务：${err.message}` : '暂无法连接会员服务';
      }
    }

    const cachedLiveUser = stored ? recomputeLiveUserFlags(stored.user) : null;
    return {
      authenticated: Boolean(stored?.sessionToken && cachedLiveUser),
      user: cachedLiveUser,
      freeCommunity: this.cachedFreeCommunity,
      membershipUrl: this.cachedMembershipUrl,
      sessionExpiredNotice: this.sessionExpiredNotice,
      offline: this.offline,
      lastCheckedAt:
        this.lastCheckedAtMs > 0 ? new Date(this.lastCheckedAtMs).toISOString() : null,
      lastError: this.lastError
    };
  }

  async sendCode(
    target: string,
    channel?: MemberAuthChannel
  ): Promise<{ ok: true; channel: string; deliveryMode?: string; devCode?: string }> {
    const cleanTarget = target.trim();
    if (!cleanTarget) {
      throw new SpaceOperationError(
        'VALIDATION_ERROR',
        channel === 'SMS' ? '请输入 11 位中国大陆手机号' : '请输入邮箱地址或手机号',
        { statusCode: 400 }
      );
    }

    let res: Response;
    try {
      res = await this.fetchFn(`${this.apiBaseUrl}/auth/send-code`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          target: cleanTarget,
          ...(channel ? { channel } : {})
        }),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS)
      });
    } catch (err) {
      throw new SpaceOperationError(
        'MEMBER_SERVER_UNREACHABLE',
        `连接 C-Zero 会员服务失败，请检查网络后重试：${
          err instanceof Error ? err.message : String(err)
        }`,
        { statusCode: 502 }
      );
    }

    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      channel?: string;
      deliveryMode?: string;
      devCode?: string;
      error?: string;
      code?: string;
    };
    if (!res.ok || !json.ok) {
      const parsed = parseErrorJson(json, '发送验证码失败，请稍后重试');
      throw new SpaceOperationError(parsed.code || 'SEND_CODE_FAILED', parsed.message, {
        statusCode: res.status >= 400 && res.status < 600 ? res.status : 400
      });
    }

    return {
      ok: true,
      channel: json.channel || channel || 'EMAIL',
      ...(json.deliveryMode ? { deliveryMode: json.deliveryMode } : {}),
      ...(json.devCode ? { devCode: json.devCode } : {})
    };
  }

  async verifyLogin(
    target: string,
    code: string,
    channel?: MemberAuthChannel
  ): Promise<MemberAccountStatusSnapshot> {
    const cleanTarget = target.trim();
    const cleanCode = code.trim();
    if (!cleanTarget || !cleanCode) {
      throw new SpaceOperationError('VALIDATION_ERROR', '请输入账号和 6 位验证码', {
        statusCode: 400
      });
    }

    let res: Response;
    try {
      res = await this.fetchFn(`${this.apiBaseUrl}/auth/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({
          target: cleanTarget,
          code: cleanCode,
          ...(channel ? { channel } : {})
        }),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS)
      });
    } catch (err) {
      throw new SpaceOperationError(
        'MEMBER_SERVER_UNREACHABLE',
        `连接 C-Zero 会员服务失败：${err instanceof Error ? err.message : String(err)}`,
        { statusCode: 502 }
      );
    }

    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      sessionToken?: string;
      sessionExpiresAt?: string;
      user?: MemberUserProfile;
      error?: string;
      code?: string;
    };
    if (!res.ok || !json.ok || !json.sessionToken || !json.user) {
      const parsed = parseErrorJson(json, '验证码登录失败，请检查验证码是否正确');
      throw new SpaceOperationError(parsed.code || 'LOGIN_FAILED', parsed.message, {
        statusCode: res.status >= 400 && res.status < 600 ? res.status : 400
      });
    }

    const liveUser = recomputeLiveUserFlags(json.user);
    await writeMemberAccountSecret(this.spaceDir, {
      schemaVersion: '1.0.0',
      sessionToken: json.sessionToken,
      sessionExpiresAt: json.sessionExpiresAt ?? null,
      user: liveUser,
      freeCommunity: this.cachedFreeCommunity,
      membershipUrl: this.cachedMembershipUrl,
      updatedAt: new Date().toISOString()
    });

    this.sessionExpiredNotice = false;
    this.lastError = null;
    this.offline = false;
    this.lastCheckedAtMs = Date.now();

    // Also refresh community QR / membershipUrl best-effort
    const status = await this.getStatus({ refresh: true }).catch(() => ({
      authenticated: true,
      user: liveUser,
      freeCommunity: this.cachedFreeCommunity,
      membershipUrl: this.cachedMembershipUrl,
      sessionExpiredNotice: false,
      offline: false,
      lastCheckedAt: new Date().toISOString(),
      lastError: null
    }));

    return this.emitStatus(status);
  }

  async redeemTrialCode(code: string): Promise<{
    plan: string;
    durationDays: number;
    expiresAt: string;
    status: MemberAccountStatusSnapshot;
  }> {
    const cleanCode = code.trim();
    if (!cleanCode) {
      throw new SpaceOperationError('VALIDATION_ERROR', '请输入 3 天体验码', {
        statusCode: 400
      });
    }

    const stored = await readMemberAccountSecret(this.spaceDir);
    if (!stored?.sessionToken) {
      throw new SpaceOperationError(
        'AUTH_REQUIRED',
        '请先登录 C-Zero 会员账号后再兑换 3 天体验码',
        { statusCode: 401 }
      );
    }

    let res: Response;
    try {
      res = await this.fetchFn(`${this.apiBaseUrl}/auth/redeem`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${stored.sessionToken}`
        },
        body: JSON.stringify({ code: cleanCode }),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS)
      });
    } catch (err) {
      throw new SpaceOperationError(
        'MEMBER_SERVER_UNREACHABLE',
        `连接 C-Zero 会员服务失败：${err instanceof Error ? err.message : String(err)}`,
        { statusCode: 502 }
      );
    }

    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      plan?: string;
      durationDays?: number;
      expiresAt?: string;
      user?: MemberUserProfile;
      error?: string;
      code?: string;
    };

    if (res.status === 401) {
      await deleteMemberAccountSecret(this.spaceDir);
      this.sessionExpiredNotice = true;
      const parsed = parseErrorJson(json, '登录状态已失效，请重新登录后兑换体验码');
      throw new SpaceOperationError('AUTH_REQUIRED', parsed.message, { statusCode: 401 });
    }

    if (!res.ok || !json.ok) {
      const parsed = parseErrorJson(json, '兑换体验码失败，请核对是否输入有误');
      throw new SpaceOperationError(parsed.code || 'REDEEM_FAILED', parsed.message, {
        statusCode: res.status >= 400 && res.status < 600 ? res.status : 400
      });
    }

    const liveUser = json.user ? recomputeLiveUserFlags(json.user) : stored.user;
    await writeMemberAccountSecret(this.spaceDir, {
      ...stored,
      user: liveUser,
      updatedAt: new Date().toISOString()
    });
    this.lastCheckedAtMs = Date.now();
    this.lastError = null;
    this.offline = false;

    const status = this.emitStatus({
      authenticated: true,
      user: liveUser,
      freeCommunity: this.cachedFreeCommunity,
      membershipUrl: this.cachedMembershipUrl,
      sessionExpiredNotice: false,
      offline: false,
      lastCheckedAt: new Date(this.lastCheckedAtMs).toISOString(),
      lastError: null
    });

    return {
      plan: json.plan || 'TRIAL_VIP',
      durationDays: json.durationDays ?? 3,
      expiresAt: json.expiresAt || liveUser?.expiresAt || '',
      status
    };
  }

  async logout(): Promise<MemberAccountStatusSnapshot> {
    const stored = await readMemberAccountSecret(this.spaceDir);
    if (stored?.sessionToken) {
      await this.fetchFn(`${this.apiBaseUrl}/auth/logout`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stored.sessionToken}`
        },
        signal: AbortSignal.timeout(5_000)
      }).catch(() => undefined);
    }
    await deleteMemberAccountSecret(this.spaceDir);
    this.sessionExpiredNotice = false;
    this.lastError = null;

    return this.emitStatus({
      authenticated: false,
      user: null,
      freeCommunity: this.cachedFreeCommunity,
      membershipUrl: this.cachedMembershipUrl,
      sessionExpiredNotice: false,
      offline: this.offline,
      lastCheckedAt: new Date().toISOString(),
      lastError: null
    });
  }

  async evaluatePluginEntitlement(
    pluginId: string,
    accessTier: PluginAccessTier,
    options?: { refresh?: boolean }
  ): Promise<MemberPluginEntitlement> {
    if (!isMemberPluginId(pluginId) || accessTier === 'free') {
      return {
        pluginId,
        accessTier: 'free',
        allowed: true,
        readOnly: false,
        reasonCode: null,
        message: '免费插件'
      };
    }
    const status = await this.getStatus({ refresh: options?.refresh });
    return evaluateMemberEntitlementFromStatus(pluginId, accessTier, status);
  }

  /**
   * Local-server proxy for `local-bundle` member plugins calling cloud member APIs.
   * Keeps the user's Bearer session token strictly inside `my-space/.secrets/` so
   * sandboxed iframes can NEVER read credentials directly.
   */
  async proxyMemberCloudRequest(options: {
    pluginId: string;
    accessTier: PluginAccessTier;
    actionPath: string;
    method?: 'GET' | 'POST';
    query?: Record<string, string>;
    body?: Record<string, unknown>;
  }): Promise<{ status: number; data: Record<string, unknown> }> {
    const pluginId = options.pluginId.trim().toLowerCase();
    if (!isMemberPluginId(pluginId)) {
      throw new SpaceOperationError(
        'NOT_A_MEMBER_PLUGIN',
        `插件 "${pluginId}" 不是会员插件，无法访问会员云端接口。`,
        { statusCode: 400 }
      );
    }

    const cleanAction = options.actionPath
      .replace(/^\/+|\/+$/g, '')
      .replace(/\/{2,}/g, '/');
    if (
      !cleanAction ||
      cleanAction.includes('..') ||
      !/^[a-zA-Z0-9/_-]{1,120}$/.test(cleanAction)
    ) {
      throw new SpaceOperationError(
        'INVALID_CLOUD_ACTION',
        `非法的云端接口动作路径："${options.actionPath}"`,
        { statusCode: 400 }
      );
    }

    const entitlement = await this.evaluatePluginEntitlement(pluginId, options.accessTier);
    if (!entitlement.allowed) {
      throw new SpaceOperationError(
        entitlement.reasonCode || 'MEMBERSHIP_READ_ONLY',
        entitlement.message,
        { statusCode: entitlement.reasonCode === 'LOGIN_REQUIRED' ? 401 : 403 }
      );
    }

    const token = await this.getBearerToken();
    if (!token) {
      throw new SpaceOperationError(
        'LOGIN_REQUIRED',
        '请先登录 C-Zero 会员账号后再调用云端会员接口',
        { statusCode: 401 }
      );
    }

    const method = options.method === 'GET' ? 'GET' : 'POST';
    const qs = new URLSearchParams();
    if (options.query) {
      for (const [k, v] of Object.entries(options.query)) {
        if (typeof v === 'string') qs.set(k, v);
      }
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const targetUrl = `${this.apiBaseUrl}/member-plugins/${encodeURIComponent(pluginId)}/${cleanAction}${suffix}`;

    let res: Response;
    try {
      res = await this.fetchFn(targetUrl, {
        method,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {})
        },
        ...(method === 'POST' ? { body: JSON.stringify(options.body ?? {}) } : {}),
        signal: AbortSignal.timeout(CLOUD_PROXY_TIMEOUT_MS)
      });
    } catch (err) {
      throw new SpaceOperationError(
        'MEMBER_CLOUD_UNREACHABLE',
        `无法连接会员云端服务，请检查网络后重试：${
          err instanceof Error ? err.message : String(err)
        }`,
        { statusCode: 502 }
      );
    }

    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 401 || res.status === 403) {
      // Refresh local status immediately so UI transitions to read-only / expired banner
      void this.getStatus({ refresh: true })
        .then((next) => this.emitStatus(next))
        .catch(() => undefined);
    }
    return { status: res.status, data };
  }
}

export function createMemberAccountManager(
  options: MemberAccountManagerOptions
): MemberAccountManager {
  return new MemberAccountManager(options);
}
