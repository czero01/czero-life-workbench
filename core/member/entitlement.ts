import { type PluginAccessTier, isMemberPluginId } from '../schema/plugin.js';
import type {
  MemberAccountStatusSnapshot,
  MemberPluginEntitlement,
  MemberUserProfile
} from './types.js';

export function recomputeLiveUserFlags(
  user: MemberUserProfile | null,
  nowMs = Date.now()
): MemberUserProfile | null {
  if (!user) return null;
  const m = user.membership;
  if (!m) {
    return {
      ...user,
      isVip: false,
      isAnnualVip: false,
      isTrialVip: false,
      expiresAt: null
    };
  }
  const expiresMs = Date.parse(m.expiresAt);
  const active =
    m.status === 'ACTIVE' && Number.isFinite(expiresMs) && expiresMs > nowMs;
  const isTrial =
    active && (m.plan === 'TRIAL_VIP' || m.source === 'REDEMPTION_CODE');
  const isAnnual = active && !isTrial;
  return {
    ...user,
    isVip: active,
    isAnnualVip: isAnnual,
    isTrialVip: isTrial,
    expiresAt: m.expiresAt
  };
}

export function evaluateMemberEntitlementFromStatus(
  pluginId: string,
  accessTier: PluginAccessTier,
  status: Pick<MemberAccountStatusSnapshot, 'authenticated' | 'user'>,
  nowMs = Date.now()
): MemberPluginEntitlement {
  if (!isMemberPluginId(pluginId) || accessTier === 'free') {
    return {
      pluginId,
      accessTier: 'free',
      allowed: true,
      readOnly: false,
      reasonCode: null,
      message: '免费插件，可正常使用'
    };
  }

  const liveUser = status.authenticated
    ? recomputeLiveUserFlags(status.user, nowMs)
    : null;

  if (!status.authenticated || !liveUser) {
    return {
      pluginId,
      accessTier,
      allowed: false,
      readOnly: true,
      reasonCode: 'LOGIN_REQUIRED',
      message: '请先登录 C-Zero 知识库会员账号后使用此会员插件'
    };
  }

  if (liveUser.isAnnualVip) {
    return {
      pluginId,
      accessTier,
      allowed: true,
      readOnly: false,
      reasonCode: null,
      message: '正式会员有效期内，可正常使用'
    };
  }

  const hadPriorMembership = Boolean(liveUser.membership && !liveUser.isVip);

  if (accessTier === 'trial_or_paid') {
    if (liveUser.isTrialVip) {
      return {
        pluginId,
        accessTier,
        allowed: true,
        readOnly: false,
        reasonCode: null,
        message: '3 天体验会员有效期内，可正常使用'
      };
    }
    return {
      pluginId,
      accessTier,
      allowed: false,
      readOnly: true,
      reasonCode: hadPriorMembership ? 'MEMBERSHIP_EXPIRED' : 'TRIAL_OR_PAID_REQUIRED',
      message: hadPriorMembership
        ? '你的会员已到期，本地历史数据仍可只读查看；续费正式会员即可恢复完整功能'
        : '该插件支持体验会员或正式会员，可扫码进群领取 3 天体验码或开通正式会员'
    };
  }

  if (liveUser.isTrialVip) {
    return {
      pluginId,
      accessTier,
      allowed: false,
      readOnly: true,
      reasonCode: 'PAID_REQUIRED_FOR_TRIAL',
      message: '该插件为正式付费会员专享，当前 3 天体验会员暂不支持，升级正式会员即可解锁'
    };
  }

  return {
    pluginId,
    accessTier,
    allowed: false,
    readOnly: true,
    reasonCode: hadPriorMembership ? 'MEMBERSHIP_EXPIRED' : 'PAID_REQUIRED',
    message: hadPriorMembership
      ? '你的正式会员已到期，本地历史数据仍可只读查看；续费后即可恢复完整功能'
      : '该插件为正式付费会员专享，请先开通正式会员后使用'
  };
}

export function memberAccessTierLabel(tier: PluginAccessTier): string {
  if (tier === 'trial_or_paid') return '体验会员可用';
  if (tier === 'paid_only') return '正式会员专享';
  return '免费';
}

export function formatRemainingMembershipLabel(
  user: MemberUserProfile | null | undefined,
  nowMs = Date.now()
): string {
  if (!user) return '未登录';
  const live = recomputeLiveUserFlags(user, nowMs);
  if (!live) return '未登录';
  if (live.isAnnualVip && live.expiresAt) {
    const days = Math.max(
      1,
      Math.ceil((Date.parse(live.expiresAt) - nowMs) / (24 * 60 * 60 * 1000))
    );
    return `正式会员 · 剩余 ${days} 天`;
  }
  if (live.isTrialVip && live.expiresAt) {
    const hours = Math.max(
      1,
      Math.ceil((Date.parse(live.expiresAt) - nowMs) / (60 * 60 * 1000))
    );
    const label = hours >= 24 ? `约 ${Math.ceil(hours / 24)} 天` : `${hours} 小时`;
    return `体验会员 · 剩余 ${label}`;
  }
  if (live.membership) {
    return '会员已到期';
  }
  return '普通账号（未开通会员）';
}
