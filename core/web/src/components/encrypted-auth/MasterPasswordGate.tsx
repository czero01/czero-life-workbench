import React, { useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  Lock,
  LockKeyhole,
  ShieldAlert,
  Sparkles
} from 'lucide-react';
import {
  copySecretToClipboard,
  generateCryptographicSecret,
  initVault,
  unlockVault,
  type VaultStatusResponse,
  type VaultUnlockResponse
} from '../../hooks/useVaultApi.js';
import { AUTO_LOCK_PRESETS, evaluatePasswordStrength } from './passwordStrength.js';

export interface MasterPasswordGateProps {
  /** Human-readable module name, e.g. "密钥库" or "记账本". */
  moduleName: string;
  /** Companion module sharing the same master password, e.g. "记账本" or "密钥库". */
  companionName: string;
  /** Prefix for input element IDs to keep DOM IDs unique across cabins. */
  idPrefix?: string;
  status: VaultStatusResponse | null;
  loading: boolean;
  blockedInfo: { code: string; message: string } | null;
  rateLimitSeconds: number;
  extraGateActions?: React.ReactNode;
  onInitialized: (res: VaultUnlockResponse) => Promise<void> | void;
  onUnlocked: (res: VaultUnlockResponse) => Promise<void> | void;
  onError: (err: unknown) => void;
  onValidationError: (message: string) => void;
  onToast: (message: string) => void;
}

export const MasterPasswordGate: React.FC<MasterPasswordGateProps> = ({
  moduleName,
  companionName,
  idPrefix = 'vault',
  status,
  loading,
  blockedInfo,
  rateLimitSeconds,
  extraGateActions,
  onInitialized,
  onUnlocked,
  onError,
  onValidationError,
  onToast
}) => {
  const [initPassword, setInitPassword] = useState('');
  const [initConfirm, setInitConfirm] = useState('');
  const [initAutoLock, setInitAutoLock] = useState(10);
  const [initShowPwd, setInitShowPwd] = useState(false);
  const [initAckNoRecovery, setInitAckNoRecovery] = useState(false);
  const [initGeneratedOnce, setInitGeneratedOnce] = useState(false);
  const [initCopied, setInitCopied] = useState(false);
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlockShowPwd, setUnlockShowPwd] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const initStrength = evaluatePasswordStrength(initPassword);

  const handleGenerateMasterKey = () => {
    try {
      const generated = generateCryptographicSecret(28);
      setInitPassword(generated);
      setInitConfirm(generated);
      setInitShowPwd(true);
      setInitGeneratedOnce(true);
      setInitCopied(false);
      onToast('已生成 28 位高强度随机主密钥，请务必复制妥善保存');
    } catch (err) {
      onValidationError(err instanceof Error ? err.message : '生成随机密钥失败');
    }
  };

  const handleInitSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (initPassword.length < 8) {
      onValidationError('主密码至少需要 8 位字符。');
      return;
    }
    if (initPassword !== initConfirm) {
      onValidationError('两次输入的主密码不一致，请核对。');
      return;
    }
    if (!initAckNoRecovery) {
      onValidationError('请先确认已了解「主密码不落盘且无法找回」的安全机制。');
      return;
    }
    setSubmitting(true);
    try {
      const res = await initVault({
        masterPassword: initPassword,
        autoLockMinutes: initAutoLock
      });
      setInitPassword('');
      setInitConfirm('');
      await onInitialized(res);
    } catch (err) {
      onError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !unlockPassword) return;
    setSubmitting(true);
    try {
      const res = await unlockVault(unlockPassword);
      setUnlockPassword('');
      await onUnlocked(res);
    } catch (err) {
      onError(err);
    } finally {
      setSubmitting(false);
    }
  };

  if (blockedInfo) {
    return (
      <section className="cz-vault-gate-card is-blocked" role="alert">
        <div className="cz-vault-gate-icon is-danger" aria-hidden="true">
          <ShieldAlert size={28} />
        </div>
        <h3>
          {blockedInfo.code === 'VAULT_LAN_DISABLED'
            ? '电脑端已关闭局域网加密访问'
            : '已阻断未授权网络访问'}
        </h3>
        <p>{blockedInfo.message}</p>
        <p className="cz-muted-text">
          {blockedInfo.code === 'VAULT_LAN_DISABLED' ? (
            <>
              如需在手机上查看{moduleName}，请在电脑浏览器打开工作台（<code>http://127.0.0.1</code>），在「{moduleName}」「{companionName}」顶部或「设置」页面开启「局域网访问」即可自动恢复。
            </>
          ) : (
            <>
              {moduleName}仅允许在电脑本机或同一私有局域网内访问，已拒绝来自公网或跨站来源的请求。
            </>
          )}
        </p>
      </section>
    );
  }

  if (loading && !status) {
    return (
      <section className="cz-vault-gate-card">
        <p className="cz-muted-text">正在检测本机加密{moduleName}状态…</p>
      </section>
    );
  }

  if (status && !status.initialized) {
    return (
      <section className="cz-vault-gate-card">
        <div className="cz-vault-gate-icon" aria-hidden="true">
          <LockKeyhole size={26} />
        </div>
        <h3>设置统一主密码</h3>
        <p className="cz-muted-text">
          {moduleName}与{companionName}共用同一套主密码系统，仅在本地加密使用，不落盘、不可找回。
        </p>

        <form className="cz-vault-auth-form" onSubmit={(e) => void handleInitSubmit(e)}>
          <div className="cz-vault-field">
            <div className="cz-vault-field-head">
              <label htmlFor={`${idPrefix}-init-pwd`}>主密码</label>
              <div className="cz-vault-inline-tools">
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  onClick={handleGenerateMasterKey}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  随机生成
                </button>
                {initPassword && (
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    onClick={async () => {
                      const ok = await copySecretToClipboard(initPassword);
                      if (ok) {
                        setInitCopied(true);
                        onToast('主密码已复制，请妥善保存');
                      }
                    }}
                  >
                    {initCopied ? <Check size={13} /> : <Copy size={13} />}
                    {initCopied ? '已复制' : '复制'}
                  </button>
                )}
              </div>
            </div>
            <div className="cz-vault-pwd-input-wrap">
              <input
                id={`${idPrefix}-init-pwd`}
                type={initShowPwd ? 'text' : 'password'}
                className="cz-input cz-mono-num"
                autoComplete="new-password"
                spellCheck={false}
                placeholder="至少 8 位主密码"
                value={initPassword}
                onChange={(e) => setInitPassword(e.target.value)}
                required
              />
              <button
                type="button"
                className="cz-vault-eye-btn"
                aria-label={initShowPwd ? '隐藏主密码' : '显示主密码'}
                onClick={() => setInitShowPwd((v) => !v)}
              >
                {initShowPwd ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            <div className="cz-vault-strength-row">
              <div className={`cz-vault-strength-bar ${initStrength.className}`}>
                <span style={{ width: `${(initStrength.score / 4) * 100}%` }} />
              </div>
              <span className="cz-muted-text">强度：{initStrength.label}</span>
            </div>
          </div>

          <div className="cz-vault-field">
            <label htmlFor={`${idPrefix}-init-confirm`}>确认主密码</label>
            <input
              id={`${idPrefix}-init-confirm`}
              type={initShowPwd ? 'text' : 'password'}
              className="cz-input cz-mono-num"
              autoComplete="new-password"
              spellCheck={false}
              placeholder="再次输入主密码"
              value={initConfirm}
              onChange={(e) => setInitConfirm(e.target.value)}
              required
            />
          </div>

          <div className="cz-vault-field">
            <label htmlFor={`${idPrefix}-init-ttl`}>自动锁定</label>
            <select
              id={`${idPrefix}-init-ttl`}
              className="cz-select"
              value={initAutoLock}
              onChange={(e) => setInitAutoLock(Number(e.target.value))}
            >
              {AUTO_LOCK_PRESETS.map((m) => (
                <option key={m} value={m}>
                  {m} 分钟后自动锁定
                </option>
              ))}
            </select>
          </div>

          {initGeneratedOnce && (
            <div className="cz-vault-warning-box">
              <ShieldAlert size={16} aria-hidden="true" />
              <p>请务必先将生成的随机主密码备份到离线位置。</p>
            </div>
          )}

          <label className="cz-vault-ack-check">
            <input
              type="checkbox"
              checked={initAckNoRecovery}
              onChange={(e) => setInitAckNoRecovery(e.target.checked)}
            />
            <span>我已记牢主密码，知晓遗忘后无法找回</span>
          </label>

          <div className="cz-vault-gate-actions">
            <button
              type="submit"
              className="cz-btn is-primary cz-vault-add-btn-lg"
              disabled={submitting || !initAckNoRecovery || initPassword.length < 8}
            >
              {submitting ? '正在创建…' : `启用${moduleName}`}
            </button>
            {extraGateActions}
          </div>
        </form>
      </section>
    );
  }

  return (
    <section className="cz-vault-gate-card">
      <div className="cz-vault-gate-icon" aria-hidden="true">
        <Lock size={26} />
      </div>
      <h3>{moduleName}已锁定</h3>
      <p className="cz-muted-text">
        {status?.lockedReason === 'timeout'
          ? `长时间未操作已自动锁定，输入主密码即可同时解锁${moduleName}与${companionName}。`
          : `与${companionName}共用同一主密码，输入后即可解锁。`}
      </p>

      <form className="cz-vault-auth-form" onSubmit={(e) => void handleUnlockSubmit(e)}>
        <div className="cz-vault-field">
          <label htmlFor={`${idPrefix}-unlock-pwd`}>主密码</label>
          <div className="cz-vault-pwd-input-wrap">
            <input
              id={`${idPrefix}-unlock-pwd`}
              type={unlockShowPwd ? 'text' : 'password'}
              className="cz-input cz-mono-num"
              autoComplete="current-password"
              spellCheck={false}
              autoFocus
              placeholder="输入主密码"
              value={unlockPassword}
              disabled={submitting || rateLimitSeconds > 0}
              onChange={(e) => setUnlockPassword(e.target.value)}
              required
            />
            <button
              type="button"
              className="cz-vault-eye-btn"
              aria-label={unlockShowPwd ? '隐藏主密码' : '显示主密码'}
              onClick={() => setUnlockShowPwd((v) => !v)}
            >
              {unlockShowPwd ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>

        {rateLimitSeconds > 0 && (
          <div className="cz-inline-toast is-error" role="status">
            密码错误过多，请等待 <strong className="cz-mono-num">{rateLimitSeconds}s</strong> 后重试。
          </div>
        )}

        <div className="cz-vault-gate-actions">
          <button
            type="submit"
            className="cz-btn is-primary cz-vault-add-btn-lg"
            disabled={submitting || !unlockPassword || rateLimitSeconds > 0}
          >
            {submitting ? '正在解锁…' : `解锁${moduleName}`}
          </button>
          {extraGateActions}
        </div>
      </form>
    </section>
  );
};
