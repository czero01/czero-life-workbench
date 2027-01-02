import {
  FolderInput,
  FolderOpen,
  Laptop,
  Loader2,
  RefreshCw,
  ShieldCheck
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  checkDesktopShellUpdate,
  getDesktopShellStatus,
  importLegacySpaceToDesktop,
  installDesktopShellUpdate,
  isTauriDesktop,
  openSpaceDirInFileManager,
  pickDesktopFolder,
  updateDesktopPreferences,
  type DesktopShellUpdateState
} from '../utils/desktopBridge.js';

export interface DesktopSettingsPanelProps {
  onWorkbenchMutated?: () => void;
}

export const DesktopSettingsPanel: React.FC<DesktopSettingsPanelProps> = ({
  onWorkbenchMutated
}) => {
  const isDesktop = isTauriDesktop();
  const [status, setStatus] = useState<DesktopShellUpdateState | null>(null);
  const [savingPref, setSavingPref] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pendingImportDir, setPendingImportDir] = useState<string | null>(null);
  const [importMode, setImportMode] = useState<'copy' | 'point'>('copy');
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'error';
    text: string;
  } | null>(null);

  const loadStatus = useCallback(async () => {
    const next = await getDesktopShellStatus();
    if (next) {
      setStatus(next);
    }
  }, []);

  useEffect(() => {
    if (!isDesktop) return;
    void loadStatus();
    const onShellChanged = () => {
      void loadStatus();
    };
    window.addEventListener('czero:desktop-status-changed', onShellChanged);
    return () => {
      window.removeEventListener('czero:desktop-status-changed', onShellChanged);
    };
  }, [isDesktop, loadStatus]);

  if (!isDesktop || !status) {
    return null;
  }

  const handleTogglePreference = async (patch: {
    autostartEnabled?: boolean;
    closeToTray?: boolean;
  }) => {
    setSavingPref(true);
    setFeedback(null);
    try {
      const updated = await updateDesktopPreferences(patch);
      if (updated) {
        setStatus(updated);
      }
      setFeedback({ type: 'ok', text: '已保存桌面客户端偏好设置。' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存桌面客户端偏好失败'
      });
    } finally {
      setSavingPref(false);
    }
  };

  const handleCheckShellUpdate = async () => {
    setCheckingUpdate(true);
    setFeedback(null);
    try {
      const updated = await checkDesktopShellUpdate();
      if (updated) {
        setStatus(updated);
        if (updated.updateReady && updated.pendingVersion) {
          setFeedback({
            type: 'ok',
            text: `桌面客户端 v${updated.pendingVersion} 已预下载验签完成，可立即安装重启。`
          });
        } else {
          setFeedback({
            type: 'ok',
            text: `当前桌面客户端（v${updated.shellVersion}）暂无可用的新壳层安装包。`
          });
        }
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '检查桌面客户端更新失败'
      });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallShellUpdate = async () => {
    setInstallingUpdate(true);
    setFeedback(null);
    try {
      await installDesktopShellUpdate();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '安装桌面客户端更新失败'
      });
      setInstallingUpdate(false);
    }
  };

  const handleOpenSpaceDir = async () => {
    setFeedback(null);
    try {
      await openSpaceDirInFileManager();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '无法打开个人空间目录'
      });
    }
  };

  const handlePickLegacyDir = async () => {
    setFeedback(null);
    try {
      const picked = await pickDesktopFolder('选择旧版 C-Zero 个人空间目录（my-space）');
      if (picked) {
        setPendingImportDir(picked);
        setImportMode('copy');
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '选择文件夹失败'
      });
    }
  };

  const handleConfirmImport = async () => {
    if (!pendingImportDir) return;
    setImporting(true);
    setFeedback(null);
    try {
      const res = await importLegacySpaceToDesktop({
        sourceDir: pendingImportDir,
        mode: importMode
      });
      setPendingImportDir(null);
      setFeedback({
        type: 'ok',
        text: `已切换到个人空间 ${res.spaceDir}，正在重启本地服务加载数据…`
      });
      onWorkbenchMutated?.();
      await loadStatus();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '导入旧版个人空间失败'
      });
    } finally {
      setImporting(false);
    }
  };

  return (
    <section
      className="cz-v2-panel cz-panel-span-2"
      aria-label="桌面客户端设置"
    >
      <div className="cz-v2-panel-head">
        <div>
          <h3 className="cz-v2-panel-title cz-panel-title-inline">
            <Laptop size={17} aria-hidden="true" />
            <span>桌面客户端</span>
            {status.isDevShell && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  padding: '2px 8px',
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '0.04em',
                  background: '#ff4f1f',
                  color: '#ffffff',
                  marginLeft: 6
                }}
              >
                DEV 本地开发版
              </span>
            )}
          </h3>
          <p className="cz-muted-text">
            客户端壳 <code className="cz-mono-num">v{status.shellVersion}</code>
            {status.isDevShell && status.devRepoRoot ? (
              <>
                {' '}
                · 直连仓库 <code className="cz-mono-num">{status.devRepoRoot}</code>
                {status.devFrontendUrl && (
                  <>
                    {' '}
                    · 热更新 <code className="cz-mono-num">{status.devFrontendUrl}</code>
                  </>
                )}
              </>
            ) : (
              status.activeKernelVersion && (
                <>
                  {' '}
                  · 内核槽位 <code className="cz-mono-num">v{status.activeKernelVersion}</code>
                </>
              )
            )}
            {' '}· 空间目录 <code className="cz-mono-num">{status.spaceDir}</code>
          </p>
        </div>

        {!status.isDevShell && (
          <div className="cz-updater-banner-actions">
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              disabled={checkingUpdate || installingUpdate}
              onClick={() => void handleCheckShellUpdate()}
            >
              <RefreshCw
                size={13}
                className={checkingUpdate ? 'cz-spin' : undefined}
                aria-hidden="true"
              />
              <span>{checkingUpdate ? '正在检查…' : '检查客户端更新'}</span>
            </button>

            {status.updateReady && status.pendingVersion && (
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={installingUpdate}
                onClick={() => void handleInstallShellUpdate()}
              >
                {installingUpdate && (
                  <Loader2 size={13} className="cz-spin" aria-hidden="true" />
                )}
                <span>
                  {installingUpdate
                    ? '正在安装并重启…'
                    : `安装客户端 v${status.pendingVersion}`}
                </span>
              </button>
            )}
          </div>
        )}
      </div>

      {feedback && (
        <div
          className={`cz-wizard-result-banner ${
            feedback.type === 'ok' ? 'is-ok' : 'is-error'
          }`}
          role="status"
          style={{ marginBottom: 12 }}
        >
          <p>{feedback.text}</p>
        </div>
      )}

      <div className="cz-updater-settings-grid">
        <div className="cz-updater-toggle-card">
          <div>
            <strong>开机自动启动</strong>
            <p>
              登录系统后自动在后台拉起 C-Zero LifeOS 本地服务，确保定时提醒、飞书同步与手机局域网访问始终在线。
            </p>
          </div>
          <label className="cz-wiz-checkbox-row" style={{ flexShrink: 0 }}>
            <input
              type="checkbox"
              disabled={savingPref}
              checked={status.autostartEnabled}
              onChange={(e) =>
                void handleTogglePreference({ autostartEnabled: e.target.checked })
              }
            />
            <span className="cz-wiz-checkbox-label">
              {status.autostartEnabled ? '已开启' : '已关闭'}
            </span>
          </label>
        </div>

        <div className="cz-updater-toggle-card">
          <div>
            <strong>关闭窗口时最小化到系统托盘</strong>
            <p>
              开启后点击窗口关闭按钮仅隐藏窗口至顶部菜单栏/系统托盘，保持后台定时提醒与局域网服务不中断；关闭则直接退出客户端。
            </p>
          </div>
          <label className="cz-wiz-checkbox-row" style={{ flexShrink: 0 }}>
            <input
              type="checkbox"
              disabled={savingPref}
              checked={status.closeToTray}
              onChange={(e) =>
                void handleTogglePreference({ closeToTray: e.target.checked })
              }
            />
            <span className="cz-wiz-checkbox-label">
              {status.closeToTray ? '最小化到托盘' : '直接退出'}
            </span>
          </label>
        </div>

        <div className="cz-updater-toggle-card">
          <div>
            <strong>本地个人空间与旧版数据迁移</strong>
            <p>
              所有笔记、卡片、加密密钥库与个人配置均保存在本机独立目录中，可随时打开访达查看，或一键导入此前命令行/Git 版本的 <code>my-space/</code>。
            </p>
          </div>
          <div className="cz-updater-banner-actions" style={{ flexShrink: 0 }}>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => void handleOpenSpaceDir()}
            >
              <FolderOpen size={13} aria-hidden="true" />
              <span>打开空间目录</span>
            </button>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              disabled={importing}
              onClick={() => void handlePickLegacyDir()}
            >
              <FolderInput size={13} aria-hidden="true" />
              <span>导入旧版空间</span>
            </button>
          </div>
        </div>

        {pendingImportDir && (
          <div className="cz-reset-confirm-box" role="group" aria-label="确认导入旧版个人空间">
            <strong>确认导入旧版个人空间？</strong>
            <p className="cz-muted-text">
              已选择源目录：<code className="cz-mono-num">{pendingImportDir}</code>
            </p>
            <div className="cz-reset-options-row">
              <label className="cz-wiz-checkbox-row">
                <input
                  type="radio"
                  name="czero-import-space-mode"
                  checked={importMode === 'copy'}
                  onChange={() => setImportMode('copy')}
                />
                <span className="cz-wiz-checkbox-label">
                  复制导入到桌面默认目录（推荐，原目录完整保留，现有目录先自动备份）
                </span>
              </label>
              <label className="cz-wiz-checkbox-row">
                <input
                  type="radio"
                  name="czero-import-space-mode"
                  checked={importMode === 'point'}
                  onChange={() => setImportMode('point')}
                />
                <span className="cz-wiz-checkbox-label">
                  直接指向原目录（与原目录共用同一份数据）
                </span>
              </label>
            </div>
            <div className="cz-reset-safety-note" style={{ marginTop: 8 }}>
              <ShieldCheck size={15} aria-hidden="true" />
              <span>导入完成后客户端会自动重启内置内核并切换到目标个人空间。</span>
            </div>
            <div className="cz-inline-confirm" style={{ marginTop: 10 }}>
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={importing}
                onClick={() => void handleConfirmImport()}
              >
                {importing ? '正在迁移并重启…' : '确认导入'}
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={importing}
                onClick={() => setPendingImportDir(null)}
              >
                取消
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
