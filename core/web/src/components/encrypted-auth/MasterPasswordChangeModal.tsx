import React, { useEffect, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import {
  changeVaultMasterPassword,
  generateCryptographicSecret,
  type VaultUnlockResponse
} from '../../hooks/useVaultApi.js';
import { evaluatePasswordStrength } from './passwordStrength.js';

export interface MasterPasswordChangeModalProps {
  open: boolean;
  sessionToken: string | null;
  idPrefix?: string;
  onClose: () => void;
  onSuccess: (res: VaultUnlockResponse) => void;
  onError: (err: unknown) => void;
  onValidationError: (message: string) => void;
  onToast: (message: string) => void;
}

export const MasterPasswordChangeModal: React.FC<MasterPasswordChangeModalProps> = ({
  open,
  sessionToken,
  idPrefix = 'vault',
  onClose,
  onSuccess,
  onError,
  onValidationError,
  onToast
}) => {
  const [currentPwd, setCurrentPwd] = useState('');
  const [nextPwd, setNextPwd] = useState('');
  const [nextPwdConfirm, setNextPwdConfirm] = useState('');
  const [showPwds, setShowPwds] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      setCurrentPwd('');
      setNextPwd('');
      setNextPwdConfirm('');
      setShowPwds(false);
      setSubmitting(false);
    }
  }, [open]);

  if (!open) return null;

  const strength = evaluatePasswordStrength(nextPwd);

  const handleGenerate = () => {
    try {
      const generated = generateCryptographicSecret(28);
      setNextPwd(generated);
      setNextPwdConfirm(generated);
      setShowPwds(true);
      onToast('已生成 28 位高强度随机主密钥，请务必复制妥善保存');
    } catch (err) {
      onValidationError(err instanceof Error ? err.message : '生成随机密钥失败');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sessionToken || submitting) return;
    if (nextPwd.length < 8) {
      onValidationError('新主密码至少需要 8 位字符。');
      return;
    }
    if (nextPwd !== nextPwdConfirm) {
      onValidationError('两次输入的新主密码不一致。');
      return;
    }
    setSubmitting(true);
    try {
      const res = await changeVaultMasterPassword(sessionToken, {
        currentPassword: currentPwd,
        newPassword: nextPwd
      });
      setCurrentPwd('');
      setNextPwd('');
      setNextPwdConfirm('');
      onSuccess(res);
      onClose();
      onToast('主密码已更换，密钥库与记账本均已使用新盐值与新密钥重新加密');
    } catch (err) {
      onError(err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="cz-backdrop is-center rail-popup"
      role="dialog"
      aria-modal="true"
      aria-label="修改统一主密码"
      onClick={() => !submitting && onClose()}
    >
      <div className="cz-modal cz-shell-modal cz-vault-modal" onClick={(e) => e.stopPropagation()}>
        <div className="cz-panel-header">
          <div>
            <h2 className="cz-cabin-title">修改主密码</h2>
          </div>
          <button
            type="button"
            className="cz-btn cz-close-btn"
            aria-label="关闭修改主密码窗口"
            disabled={submitting}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <form
          className="cz-panel-body cz-vault-modal-form"
          onSubmit={(e) => void handleSubmit(e)}
        >
          <p className="cz-muted-text" style={{ margin: 0, fontSize: '0.84rem' }}>
            密钥库与记账本共用同一主密码。更换后将自动使用新密钥原子重加密两份本地密文文件。
          </p>

          <div className="cz-vault-field">
            <label htmlFor={`${idPrefix}-cur-pwd`}>当前主密码</label>
            <input
              id={`${idPrefix}-cur-pwd`}
              type={showPwds ? 'text' : 'password'}
              className="cz-input cz-mono-num"
              autoComplete="current-password"
              value={currentPwd}
              onChange={(e) => setCurrentPwd(e.target.value)}
              required
            />
          </div>

          <div className="cz-vault-field">
            <div className="cz-vault-field-head">
              <label htmlFor={`${idPrefix}-new-pwd`}>新主密码（至少 8 位）</label>
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                onClick={handleGenerate}
              >
                <Sparkles size={13} aria-hidden="true" />
                生成高强度随机主密钥
              </button>
            </div>
            <input
              id={`${idPrefix}-new-pwd`}
              type={showPwds ? 'text' : 'password'}
              className="cz-input cz-mono-num"
              autoComplete="new-password"
              value={nextPwd}
              onChange={(e) => setNextPwd(e.target.value)}
              required
            />
            <div className="cz-vault-strength-row">
              <div className={`cz-vault-strength-bar ${strength.className}`}>
                <span style={{ width: `${(strength.score / 4) * 100}%` }} />
              </div>
              <span className="cz-muted-text">强度：{strength.label}</span>
            </div>
          </div>

          <div className="cz-vault-field">
            <label htmlFor={`${idPrefix}-new-pwd-confirm`}>确认新主密码</label>
            <input
              id={`${idPrefix}-new-pwd-confirm`}
              type={showPwds ? 'text' : 'password'}
              className="cz-input cz-mono-num"
              autoComplete="new-password"
              value={nextPwdConfirm}
              onChange={(e) => setNextPwdConfirm(e.target.value)}
              required
            />
          </div>

          <label className="cz-vault-ack-check">
            <input
              type="checkbox"
              checked={showPwds}
              onChange={(e) => setShowPwds(e.target.checked)}
            />
            <span>显示密码便于核对</span>
          </label>

          <div className="cz-shell-modal-actions">
            <button
              type="button"
              className="cz-btn"
              disabled={submitting}
              onClick={onClose}
            >
              取消
            </button>
            <button type="submit" className="cz-btn is-primary" disabled={submitting}>
              {submitting ? '正在重新加密…' : '确认更换主密码'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
