import type {
  MemberAccountStatusSnapshot,
  MemberAuthChannel
} from '../../../member/types.js';
import type { UpdaterStatusSnapshot } from '../../../updater/types.js';

export interface MemberStatusResponse {
  ok: true;
  canMutate: boolean;
  status: MemberAccountStatusSnapshot;
  updaterStatus?: UpdaterStatusSnapshot;
}

export interface MemberRedeemResponse extends MemberStatusResponse {
  plan: string;
  durationDays: number;
  expiresAt: string;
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
    if (typeof json.error === 'string' && json.error.trim()) {
      return json.error;
    }
    if (typeof json.message === 'string' && json.message.trim()) {
      return json.message;
    }
  } catch {
    // ignore parse failure
  }
  return `${fallback} (HTTP ${res.status})`;
}

export async function fetchMemberStatus(options?: {
  refresh?: boolean;
}): Promise<MemberStatusResponse | null> {
  try {
    const qs = options?.refresh ? '?refresh=1' : '';
    const res = await fetch(`/api/member/status${qs}`, {
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) return null;
    const data = (await res.json()) as MemberStatusResponse;
    return data && data.ok === true && data.status ? data : null;
  } catch {
    return null;
  }
}

export async function sendMemberCodeApi(
  target: string,
  channel?: MemberAuthChannel
): Promise<{ ok: true; channel: string; deliveryMode?: string; devCode?: string }> {
  const res = await fetch('/api/member/auth/send-code', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({ target, ...(channel ? { channel } : {}) })
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, '发送验证码失败'));
  }
  return (await res.json()) as {
    ok: true;
    channel: string;
    deliveryMode?: string;
    devCode?: string;
  };
}

export async function verifyMemberLoginApi(
  target: string,
  code: string,
  channel?: MemberAuthChannel
): Promise<MemberStatusResponse> {
  const res = await fetch('/api/member/auth/verify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({ target, code, ...(channel ? { channel } : {}) })
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, '验证码登录失败'));
  }
  return (await res.json()) as MemberStatusResponse;
}

export async function redeemMemberTrialCodeApi(
  code: string
): Promise<MemberRedeemResponse> {
  const res = await fetch('/api/member/auth/redeem', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({ code })
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, '兑换 3 天体验码失败'));
  }
  return (await res.json()) as MemberRedeemResponse;
}

export async function logoutMemberApi(): Promise<MemberStatusResponse> {
  const res = await fetch('/api/member/auth/logout', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: '{}'
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, '退出登录失败'));
  }
  return (await res.json()) as MemberStatusResponse;
}
