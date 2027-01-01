import type { PluginAccessTier } from '../schema/plugin.js';

export type MemberAuthChannel = 'EMAIL' | 'SMS';

export interface MemberMembershipInfo {
  plan: string;
  status: 'ACTIVE' | 'EXPIRED' | string;
  startsAt: string;
  expiresAt: string;
  source: string;
}

export interface MemberUserProfile {
  id: string;
  phone: string | null;
  email: string | null;
  nickname: string | null;
  maskedContact: string;
  role: string;
  isVip: boolean;
  isAnnualVip: boolean;
  isTrialVip: boolean;
  isAdmin: boolean;
  membership: MemberMembershipInfo | null;
  expiresAt: string | null;
}

export interface MemberFreeCommunityInfo {
  enabled: boolean;
  name: string;
  tagline: string;
  qrImage: string;
  wechatId: string;
  noteHint: string;
  highlights: string[];
}

export type MemberEntitlementReasonCode =
  | null
  | 'LOGIN_REQUIRED'
  | 'TRIAL_OR_PAID_REQUIRED'
  | 'PAID_REQUIRED'
  | 'PAID_REQUIRED_FOR_TRIAL'
  | 'MEMBERSHIP_EXPIRED';

export interface MemberPluginEntitlement {
  pluginId: string;
  accessTier: PluginAccessTier;
  allowed: boolean;
  readOnly: boolean;
  reasonCode: MemberEntitlementReasonCode;
  message: string;
}

export interface MemberAccountStatusSnapshot {
  authenticated: boolean;
  user: MemberUserProfile | null;
  freeCommunity: MemberFreeCommunityInfo;
  membershipUrl: string;
  sessionExpiredNotice: boolean;
  offline: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
}

/**
 * Stored exclusively inside `my-space/.secrets/czero-account.json` (`0600`).
 * Never exposed to browsers, plugins, logs, backups, or Feishu Cloud Sync.
 */
export interface StoredMemberSessionSecret {
  schemaVersion: '1.0.0';
  sessionToken: string;
  sessionExpiresAt: string | null;
  user: MemberUserProfile | null;
  freeCommunity?: MemberFreeCommunityInfo;
  membershipUrl?: string;
  updatedAt: string;
}
