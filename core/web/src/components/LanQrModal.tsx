import { SheetHandle } from './SheetHandle.js';
import React, { useEffect, useState } from 'react';
import type { LanInfoResponse } from '../hooks/useWorkbench.js';

export interface LanQrModalProps {
  open: boolean;
  onClose: () => void;
  fetchLanInfo: () => Promise<LanInfoResponse>;
}

const DEFAULT_HINTS = [
  '1. 确认手机与电脑连接同一个 Wi-Fi，避开公共场所/校园网的设备隔离限制。',
  '2. 首次启动如系统弹出防火墙提示，请允许当前应用接入本地网络。'
];

export const LanQrModal: React.FC<LanQrModalProps> = ({
  open,
  onClose,
  fetchLanInfo
}) => {
  const [info, setInfo] = useState<LanInfoResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadInfo = async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchLanInfo();
      setInfo(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setCopied(false);
      void loadInfo();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleCopy = async (url: string) => {
    try {
      await navigator.clipboard?.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const hints =
    info?.troubleshootingHints && info.troubleshootingHints.length > 0
      ? info.troubleshootingHints
      : DEFAULT_HINTS;

  const qrImageSrc =
    info?.qrDataUrl ||
    (info?.qrSvg
      ? `data:image/svg+xml;utf8,${encodeURIComponent(info.qrSvg)}`
      : null);

  return (
    <div
      className="cz-backdrop is-center"
      role="dialog"
      aria-modal="true"
      aria-label="手机扫码局域网同步"
      onClick={onClose}
    >
      <div className="cz-modal" onClick={(e) => e.stopPropagation()}>
        <SheetHandle onClose={onClose} />
        <div className="cz-panel-header">
          <div>
            <div className="cz-section-mini-label">局域网实时联动</div>
            <h2 className="cz-cabin-title">手机同 Wi-Fi 扫码同步看</h2>
            <p className="bento-card-subtitle">
              无需云端账号，厨房看菜谱或沙发勾选清单直接实时写回本机。
            </p>
          </div>
          <button
            type="button"
            className="cz-btn cz-close-btn"
            aria-label="关闭扫码弹窗"
            onClick={onClose}
          >
            关闭
          </button>
        </div>

        <div className="cz-panel-body">
          {loading && <div className="cz-empty-state">正在检测局域网地址并生成二维码...</div>}
          {error && (
            <div className="cz-card-error" role="alert">
              {error}
            </div>
          )}

          {info && !loading && (
            <div className="cz-qr-box">
              {qrImageSrc && info.preferredUrl ? (
                <>
                  <div className="cz-qr-frame">
                    <img
                      src={qrImageSrc}
                      alt="工作台局域网访问二维码"
                      className="cz-qr-img"
                    />
                  </div>
                  <div className="cz-url-copy-row">
                    <code className="cz-url-code">{info.preferredUrl}</code>
                    <button
                      type="button"
                      className="cz-btn is-primary"
                      onClick={() => void handleCopy(info.preferredUrl!)}
                    >
                      {copied ? '✓ 已复制' : '复制地址'}
                    </button>
                  </div>
                </>
              ) : (
                <div className="cz-empty-state">
                  {info.fallbackHint ||
                    `未检测到物理局域网 IPv4 地址。可在当前设备访问 http://127.0.0.1:${info.port}`}
                </div>
              )}

              {info.interfaces.length > 1 && (
                <div className="cz-topbar-tags" style={{ justifyContent: 'center' }}>
                  {info.interfaces.map((iface) => (
                    <span key={`${iface.name}-${iface.address}`} className="cz-badge cz-mono-num">
                      {iface.name}: {iface.address}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="cz-hints-box">
            <div className="cz-section-mini-label">连不上？两步快速排查</div>
            <ul className="cz-hints-list">
              {hints.map((hint, idx) => (
                <li key={idx}>{hint}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
