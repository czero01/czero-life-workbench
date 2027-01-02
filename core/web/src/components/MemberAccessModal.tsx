import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Crown,
  ExternalLink,
  Gift,
  Loader2,
  LogOut,
  Mail,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  X
} from 'lucide-react';
import {
  evaluateMemberEntitlementFromStatus,
  formatRemainingMembershipLabel,
  memberAccessTierLabel
} from '../../../member/entitlement.js';
import type {
  MemberAccountStatusSnapshot,
  MemberAuthChannel
} from '../../../member/types.js';
import type { PluginAccessTier } from '../../../schema/plugin.js';
import type { UpdaterStatusSnapshot } from '../../../updater/types.js';
import {
  fetchMemberStatus,
  logoutMemberApi,
  redeemMemberTrialCodeApi,
  sendMemberCodeApi,
  verifyMemberLoginApi
} from '../hooks/useMemberApi.js';
import '../styles/member.css';

export interface MemberModalTargetPlugin {
  id: string;
  name: string;
  accessTier: PluginAccessTier;
}

export type MemberModalMode = 'login' | 'upgrade' | 'account';

export interface MemberAccessModalProps {
  open: boolean;
  initialMode: MemberModalMode;
  targetPlugin?: MemberModalTargetPlugin | null;
  memberStatus: MemberAccountStatusSnapshot | null;
  onClose: () => void;
  onMemberStatusChange: (
    next: MemberAccountStatusSnapshot,
    updaterStatus?: UpdaterStatusSnapshot
  ) => void;
  /** Called automatically when user finishes login/redemption/refresh and now satisfies `targetPlugin` */
  onEntitledReady?: (plugin: MemberModalTargetPlugin) => void;
}

export const MemberAccessModal: React.FC<MemberAccessModalProps> = ({
  open,
  initialMode,
  targetPlugin = null,
  memberStatus,
  onClose,
  onMemberStatusChange,
  onEntitledReady
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<MemberModalMode>(initialMode);
  const [channel, setChannel] = useState<MemberAuthChannel>('EMAIL');
  const targetRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const [targets, setTargets] = useState({ EMAIL: '', SMS: '' });
  const targetInput = targets[channel];
  const [codeInput, setCodeInput] = useState('');
  const [cooldowns, setCooldowns] = useState({ EMAIL: 0, SMS: 0 });
  const countdown = cooldowns[channel];
  const coolingDown = cooldowns.EMAIL > 0 || cooldowns.SMS > 0;
  const [sendingCode, setSendingCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [trialCode, setTrialCode] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    setMode(initialMode);
    setErrorMsg(null);
    setSuccessMsg(null);
    setCodeInput('');
    setTrialCode('');
    return () => dialog.close?.();
  }, [open, initialMode, targetPlugin?.id]);

  useEffect(() => {
    if (!coolingDown) return;
    const timer = window.setInterval(() => {
      setCooldowns((prev) => ({
        EMAIL: Math.max(0, prev.EMAIL - 1),
        SMS: Math.max(0, prev.SMS - 1)
      }));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [coolingDown]);

  if (!open) return null;

  const freeCommunity = memberStatus?.freeCommunity;
  const membershipUrl = memberStatus?.membershipUrl || 'https://c-zero.site/membership';
  const user = memberStatus?.user ?? null;
  const authenticated = Boolean(memberStatus?.authenticated && user);
  const requiredTier: PluginAccessTier = targetPlugin?.accessTier ?? 'trial_or_paid';
  const allowsTrial = requiredTier === 'trial_or_paid';

  const checkEntitlementAndMaybeContinue = (nextStatus: MemberAccountStatusSnapshot): boolean => {
    if (!targetPlugin) return false;
    const ent = evaluateMemberEntitlementFromStatus(
      targetPlugin.id,
      targetPlugin.accessTier,
      nextStatus
    );
    if (ent.allowed) {
      onEntitledReady?.(targetPlugin);
      onClose();
      return true;
    }
    return false;
  };

  const resetLoginFeedback = () => {
    setCodeInput('');
    setErrorMsg(null);
    setSuccessMsg(null);
  };

  const handleSendCode = async () => {
    if (sendingCode || submitting || countdown > 0 || !targetRef.current?.reportValidity()) return;
    resetLoginFeedback();
    setSendingCode(true);
    try {
      const res = await sendMemberCodeApi(targetInput, channel);
      setCooldowns((prev) => ({ ...prev, [channel]: 60 }));
      codeRef.current?.focus();
      setSuccessMsg(
        res.devCode
          ? `开发模式验证码：${res.devCode}`
          : channel === 'SMS'
            ? '短信验证码已发送，5 分钟内有效'
            : '邮箱验证码已发送，5 分钟内有效'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '发送验证码失败');
    } finally {
      setSendingCode(false);
    }
  };

  const handleSubmitLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || sendingCode || codeInput.length !== 6) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const res = await verifyMemberLoginApi(targetInput, codeInput, channel);
      onMemberStatusChange(res.status, res.updaterStatus);
      if (checkEntitlementAndMaybeContinue(res.status)) {
        return;
      }
      if (targetPlugin) {
        setMode('upgrade');
        setSuccessMsg('登录成功！当前账号还需解锁对应会员权益即可开启此插件。');
      } else {
        setMode('account');
        setSuccessMsg('已成功登录 C-Zero 会员账号');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '验证码登录失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRedeemTrial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (redeeming) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setRedeeming(true);
    try {
      const res = await redeemMemberTrialCodeApi(trialCode);
      onMemberStatusChange(res.status, res.updaterStatus);
      setTrialCode('');
      if (checkEntitlementAndMaybeContinue(res.status)) {
        return;
      }
      setSuccessMsg(
        `已成功激活 ${res.durationDays} 天体验会员！现在可安装使用支持体验会员的插件。`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '体验码兑换失败');
    } finally {
      setRedeeming(false);
    }
  };

  const handleRefreshStatus = async () => {
    if (refreshing) return;
    setRefreshing(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await fetchMemberStatus({ refresh: true });
      if (!res) {
        throw new Error('刷新会员状态失败，请检查网络连接');
      }
      onMemberStatusChange(res.status);
      if (checkEntitlementAndMaybeContinue(res.status)) {
        return;
      }
      setSuccessMsg('已同步最新会员状态');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '刷新状态失败');
    } finally {
      setRefreshing(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await logoutMemberApi();
      onMemberStatusChange(res.status, res.updaterStatus);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '退出登录失败');
    } finally {
      setLoggingOut(false);
    }
  };

  const headerTitle =
    mode === 'login'
      ? 'C-Zero 会员登录'
      : mode === 'upgrade'
        ? targetPlugin
          ? `解锁会员插件「${targetPlugin.name}」`
          : '领取 3 天体验会员 / 开通正式会员'
        : 'C-Zero 会员账号';

  const headerDesc =
    mode === 'login'
      ? '与 C-Zero 知识库共用账号'
      : mode === 'upgrade'
        ? targetPlugin
          ? `当前插件权限要求：${memberAccessTierLabel(requiredTier)}`
          : '体验会员与正式会员权益与 C-Zero 知识库实时互通。'
        : '你的会员凭据仅保存在本机 .secrets 隔离目录，绝不上传或进入开源同步。';

  const feedback = errorMsg ? (
    <div className="cz-member-alert is-error" role="alert">{errorMsg}</div>
  ) : successMsg ? (
    <div className="cz-member-alert is-success" role="status">{successMsg}</div>
  ) : null;

  return (
    <dialog
      ref={dialogRef}
      className="cz-member-modal-dialog"
      data-mode={mode}
      role="dialog"
      aria-modal="true"
      aria-label={headerTitle}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="cz-member-modal-card">
        <header className="cz-member-modal-header">
          <div>
            <h3>
              {mode !== 'login' && <Crown size={18} aria-hidden="true" />}
              <span>{headerTitle}</span>
            </h3>
            <p>{headerDesc}</p>
          </div>
          <button
            type="button"
            className="pm-icon"
            aria-label="关闭会员弹窗"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>

        <div className="cz-member-modal-body">
          {mode !== 'login' && feedback}

          {mode === 'login' && (
            <form className="cz-member-login" onSubmit={(e) => void handleSubmitLogin(e)}>
              <div className="cz-member-mode-switch" role="group" aria-label="登录方式">
                {(['EMAIL', 'SMS'] as const).map((method) => {
                  const Icon = method === 'EMAIL' ? Mail : Smartphone;
                  return (
                    <button
                      key={method}
                      type="button"
                      aria-pressed={channel === method}
                      disabled={sendingCode || submitting}
                      onClick={() => {
                        if (method === channel) return;
                        setChannel(method);
                        resetLoginFeedback();
                      }}
                    >
                      <Icon size={16} aria-hidden="true" />
                      {method === 'EMAIL' ? '邮箱登录' : '手机登录'}
                    </button>
                  );
                })}
              </div>

              <label className="cz-member-field">
                <span>{channel === 'SMS' ? '手机号' : '邮箱地址'}</span>
                <input
                  ref={targetRef}
                  type={channel === 'SMS' ? 'tel' : 'email'}
                  pattern={channel === 'SMS' ? '1[0-9]{10}' : undefined}
                  onInvalid={(e) => {
                    e.preventDefault();
                    setSuccessMsg(null);
                    setErrorMsg(channel === 'SMS' ? '请输入 11 位中国大陆手机号' : '请输入有效的邮箱地址');
                    e.currentTarget.focus();
                  }}
                  required
                  readOnly={sendingCode || submitting}
                  value={targetInput}
                  onChange={(e) => {
                    setTargets({ ...targets, [channel]: e.target.value });
                    resetLoginFeedback();
                  }}
                  placeholder={channel === 'SMS' ? '请输入 11 位中国大陆手机号' : '请输入邮箱地址'}
                  autoComplete={channel === 'SMS' ? 'tel' : 'email'}
                />
              </label>

              <div className="cz-member-field">
                <label htmlFor="cz-member-code-input">验证码</label>
                <div className="cz-member-login-code">
                  <input
                    ref={codeRef}
                    id="cz-member-code-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    readOnly={submitting}
                    value={codeInput}
                    onChange={(e) => {
                      setCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                      setErrorMsg(null);
                    }}
                    placeholder="输入 6 位验证码"
                  />
                  <button
                    type="button"
                    disabled={sendingCode || submitting || countdown > 0 || !targetInput.trim()}
                    onClick={() => void handleSendCode()}
                  >
                    {sendingCode ? '发送中…' : countdown > 0 ? `${countdown}s 后重发` : '获取验证码'}
                  </button>
                </div>
              </div>

              {feedback}
              <button
                type="submit"
                className="cz-member-login-submit"
                disabled={submitting || sendingCode || !targetInput.trim() || codeInput.length < 6}
              >
                {submitting ? (
                  <>
                    <Loader2 size={16} className="cz-spin" aria-hidden="true" />
                    正在登录…
                  </>
                ) : (
                  <>
                    验证并登录
                    <ArrowRight size={16} aria-hidden="true" />
                  </>
                )}
              </button>
              <p className="cz-member-login-note">
                <ShieldCheck size={14} aria-hidden="true" />
                开源核心与自建插件永久免费，无需登录
              </p>
            </form>
          )}

          {mode === 'upgrade' && (
            <>
              {authenticated && user && (
                <div className="pm-member-account-strip">
                  <div className="pm-member-account-info">
                    <ShieldCheck size={15} aria-hidden="true" />
                    <strong>{user.maskedContact}</strong>
                    <span className="pm-tier-pill is-paid">
                      {formatRemainingMembershipLabel(user)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    disabled={refreshing}
                    onClick={() => void handleRefreshStatus()}
                  >
                    <RefreshCw size={12} className={refreshing ? 'cz-spin' : undefined} />
                    <span>刷新状态</span>
                  </button>
                </div>
              )}

              {allowsTrial && !user?.isAnnualVip && (
                <>
                  <div className="cz-member-qr-box">
                    {freeCommunity?.qrImage && (
                      <img
                        src={freeCommunity.qrImage}
                        alt="扫码进群领 3 天体验会员"
                        className="cz-member-qr-img"
                      />
                    )}
                    <div className="cz-member-qr-meta">
                      <h4>
                        {freeCommunity?.name || '零号造物社 · AI 共学群'}
                      </h4>
                      <p>
                        {freeCommunity?.noteHint ||
                          '微信扫码进群，看群置顶公告即可免费领取 3 天会员体验码。'}
                      </p>
                      {freeCommunity?.highlights && freeCommunity.highlights.length > 0 && (
                        <ul className="cz-member-qr-highlights">
                          {freeCommunity.highlights.slice(0, 3).map((item, idx) => (
                            <li key={idx}>{item}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>

                  {authenticated ? (
                    <form
                      className="cz-member-redeem-box"
                      onSubmit={(e) => void handleRedeemTrial(e)}
                    >
                      <strong style={{ fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <Gift size={14} aria-hidden="true" />
                        <span>已拿到群内 3 天体验码？立即激活</span>
                      </strong>
                      <div className="cz-member-code-row">
                        <input
                          type="text"
                          value={trialCode}
                          onChange={(e) => setTrialCode(e.target.value)}
                          placeholder="输入群公告内的体验激活码"
                          aria-label="3 天体验激活码"
                        />
                        <button
                          type="submit"
                          className="cz-btn is-primary"
                          disabled={redeeming || !trialCode.trim()}
                        >
                          {redeeming ? <Loader2 size={14} className="cz-spin" /> : '立即兑换'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <button
                      type="button"
                      className="cz-btn is-primary"
                      onClick={() => setMode('login')}
                    >
                      先登录账号以兑换 3 天体验码
                    </button>
                  )}
                </>
              )}

              {!allowsTrial && (
                <div className="cz-member-redeem-box">
                  <strong style={{ fontSize: 13.5 }}>
                    {user?.isTrialVip
                      ? '当前为 3 天体验会员，此插件仅对正式付费会员开放'
                      : '此插件为正式付费会员专享'}
                  </strong>
                  <p style={{ margin: 0, fontSize: 12.5, opacity: 0.8 }}>
                    开通 C-Zero 正式年度会员后，将一次性解锁全站 L1–L6 课程、全部正式会员插件及云端会员服务。
                  </p>
                </div>
              )}

              <div className="cz-member-actions-row">
                <a
                  href={membershipUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="cz-btn is-primary"
                >
                  <ExternalLink size={14} aria-hidden="true" />
                  <span>前往知识库开通正式会员</span>
                </a>
                <button
                  type="button"
                  className="cz-btn"
                  disabled={refreshing}
                  onClick={() => void handleRefreshStatus()}
                >
                  <RefreshCw size={13} className={refreshing ? 'cz-spin' : undefined} />
                  <span>我已开通，刷新会员状态</span>
                </button>
              </div>
            </>
          )}

          {mode === 'account' && authenticated && user && (
            <>
              <div className="pm-member-account-strip">
                <div className="pm-member-account-info">
                  <ShieldCheck size={16} aria-hidden="true" />
                  <strong>{user.maskedContact}</strong>
                  <span
                    className={`pm-tier-pill ${
                      user.isAnnualVip
                        ? 'is-vip-ok'
                        : user.isTrialVip
                          ? 'is-trial'
                          : 'is-readonly'
                    }`}
                  >
                    {formatRemainingMembershipLabel(user)}
                  </span>
                </div>
              </div>

              {user.expiresAt && (
                <p style={{ margin: 0, fontSize: 12.5, opacity: 0.8 }}>
                  会员有效期至：{new Date(user.expiresAt).toLocaleString('zh-CN')}
                </p>
              )}

              {!user.isAnnualVip && (
                <button
                  type="button"
                  className="cz-btn"
                  onClick={() => setMode('upgrade')}
                >
                  <Gift size={14} aria-hidden="true" />
                  <span>扫码进群领 3 天体验码 / 升级正式会员</span>
                </button>
              )}

              <div className="cz-member-actions-row">
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="cz-btn"
                    disabled={refreshing}
                    onClick={() => void handleRefreshStatus()}
                  >
                    <RefreshCw size={13} className={refreshing ? 'cz-spin' : undefined} />
                    <span>刷新状态</span>
                  </button>
                  <a
                    href={membershipUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cz-btn"
                  >
                    <ExternalLink size={13} aria-hidden="true" />
                    <span>续费 / 会员中心</span>
                  </a>
                </div>
                <button
                  type="button"
                  className="cz-btn cz-btn-danger-outline"
                  disabled={loggingOut}
                  onClick={() => void handleLogout()}
                >
                  <LogOut size={13} aria-hidden="true" />
                  <span>{loggingOut ? '退出中…' : '退出登录'}</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
};
