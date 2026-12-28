import { SheetHandle } from './SheetHandle.js';
import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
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
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState(0);
  const [copyStatus, setCopyStatus] = useState('');
  const address = useRef<HTMLElement>(null);

  useEffect(() => {
    setInfo(null);
    setError(null);
    setSelected(0);
    setCopyStatus('');
    if (!open) return;
    let active = true;
    fetchLanInfo().then(
      result => { if (active) setInfo(result); },
      err => { if (active) setError(err instanceof Error ? err.message : String(err)); }
    );
    return () => { active = false; };
  }, [open, revision, fetchLanInfo]);

  useEffect(() => {
    if (!copyStatus) return;
    const timer = setTimeout(() => setCopyStatus(''), 2200);
    return () => clearTimeout(timer);
  }, [copyStatus]);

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
      await navigator.clipboard.writeText(url);
      setCopyStatus('已复制');
    } catch {
      // Clipboard access can be unavailable on a plain HTTP LAN origin.
      if (address.current) window.getSelection()?.selectAllChildren(address.current);
      setCopyStatus('请手动复制');
    }
  };

  const hints =
    info?.troubleshootingHints && info.troubleshootingHints.length > 0
      ? info.troubleshootingHints
      : DEFAULT_HINTS;

  const loading = !info && !error;
  const alternative = selected > 0 ? info?.interfaces[selected] : null;
  const url = alternative?.url ?? info?.preferredUrl;
  const svg = alternative ? alternative.qrSvg : info?.qrSvg;
  const qrImageSrc = svg
    ? `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
    : !alternative && info?.qrDataUrl;

  return (
    <div
      className="cz-backdrop is-center rail-popup"
      role="dialog"
      aria-modal="true"
      aria-label="手机扫码局域网同步"
      onClick={onClose}
    >
      <div className="cz-modal" onClick={(e) => e.stopPropagation()}>
        <SheetHandle onClose={onClose} />
        <div className="cz-panel-header">
          <div>
            <h2 className="cz-cabin-title">用手机打开工作台</h2>
            <p className="bento-card-subtitle">
              手机和电脑连上同一个 Wi-Fi 后，用手机相机扫码。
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

          {info && (
            <div className="cz-qr-box">
              {qrImageSrc && url ? (
                <>
                  {info.interfaces.length > 1 && (
                    <select
                      className="cz-select"
                      aria-label="选择扫码网络地址"
                      value={selected}
                      onChange={event => {
                        setSelected(Number(event.target.value));
                        setCopyStatus('');
                      }}
                    >
                      {info.interfaces.map((iface, index) => (
                        <option key={iface.url} value={index}>
                          {iface.name} · {iface.address}{index === 0 ? '（推荐）' : ''}
                        </option>
                      ))}
                    </select>
                  )}
                  <div className="cz-qr-frame">
                    <img
                      src={qrImageSrc}
                      alt="工作台局域网访问二维码"
                      className="cz-qr-img"
                    />
                  </div>
                  <div className="cz-url-copy-row">
                    <code ref={address} className="cz-url-code">{url}</code>
                    <button
                      type="button"
                      className="cz-btn is-primary"
                      onClick={() => void handleCopy(url)}
                    >
                      {copyStatus || '复制地址'}
                    </button>
                  </div>
                </>
              ) : (
                <div className="cz-empty-state">
                  {info.fallbackHint ||
                    '未检测到可用的局域网地址，请连接 Wi-Fi 后重新检测。'}
                </div>
              )}
            </div>
          )}

          <div className="cz-hints-box">
            <div className="cz-qr-help">
              <span className="cz-section-mini-label">{url ? '手机打不开？' : '检查网络连接'}</span>
              <button type="button" className="cz-btn" disabled={loading} onClick={() => setRevision(n => n + 1)}>
                <RefreshCw size={14} aria-hidden="true" /> 重新检测
              </button>
            </div>
            <ul className="cz-hints-list">
              {(url ? hints : hints.slice(0, 1)).map((hint, idx) => (
                <li key={idx}>{hint}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
};
