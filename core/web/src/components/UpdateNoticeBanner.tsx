import {
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Loader2,
  Megaphone,
  Sparkles,
  X
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import type { UpdaterStatusSnapshot } from '../../../updater/types.js';
import { updatePluginApi } from '../hooks/usePluginApi.js';
import {
  applyWorkbenchUpdateApi,
  dismissUpdaterNoticeApi,
  fetchUpdaterStatus,
  waitForServerRestartVersion
} from '../hooks/useUpdaterApi.js';
import {
  type DesktopShellUpdateState,
  getDesktopShellStatus,
  installDesktopShellUpdate,
  isTauriDesktop,
  triggerDesktopKernelHotSwap
} from '../utils/desktopBridge.js';
import '../styles/updater.css';

export interface UpdateNoticeBannerProps {
  status: UpdaterStatusSnapshot | null;
  canMutate: boolean;
  onStatusUpdated: (next: UpdaterStatusSnapshot) => void;
  onRefreshWorkbench: () => Promise<void> | void;
  onOpenPluginManager: () => void;
}

function formatStageLabel(stage: string | null): string {
  switch (stage) {
    case 'staging-downloading':
      return '正在后台静默下载新版本...';
    case 'staging-verifying':
      return '正在后台校验官方签名...';
    case 'downloading':
      return '正在下载并校验官方签名...';
    case 'verifying':
      return '正在安全解包与完整性校验...';
    case 'backing-up':
      return '正在备份个人空间至 my-space/.backups/...';
    case 'applying':
      return '正在无损更新内核文件...';
    case 'installing-deps':
      return '正在同步运行依赖...';
    case 'migrating':
      return '正在执行无损数据兼容迁移...';
    case 'restarting':
      return '正在热重启工作台服务，即将自动刷新...';
    default:
      return '正在一键更新...';
  }
}

export const UpdateNoticeBanner: React.FC<UpdateNoticeBannerProps> = ({
  status,
  canMutate,
  onStatusUpdated,
  onRefreshWorkbench,
  onOpenPluginManager
}) => {
  const [notesExpanded, setNotesExpanded] = useState(false);
  const [applying, setApplying] = useState(false);
  const [restartingTo, setRestartingTo] = useState<string | null>(null);
  const [enablingPluginId, setEnablingPluginId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [shellState, setShellState] = useState<DesktopShellUpdateState | null>(null);
  const [installingShell, setInstallingShell] = useState(false);

  useEffect(() => {
    if (!isTauriDesktop()) return;
    let cancelled = false;
    const syncShell = () => {
      void getDesktopShellStatus().then((st) => {
        if (!cancelled && st) setShellState(st);
      });
    };
    syncShell();
    const onShellEvent = () => syncShell();
    window.addEventListener('czero:shell-update-ready', onShellEvent);
    window.addEventListener('czero:desktop-status-changed', onShellEvent);
    return () => {
      cancelled = true;
      window.removeEventListener('czero:shell-update-ready', onShellEvent);
      window.removeEventListener('czero:desktop-status-changed', onShellEvent);
    };
  }, []);

  if (!status && !shellState?.updateReady) return null;

  const showShellUpdateBanner = Boolean(shellState?.updateReady && shellState.pendingVersion);

  const showReleaseBanner = Boolean(
    status &&
      status.updateAvailable &&
      status.latestRelease !== null &&
      status.dismissedReleaseVersion !== status.latestRelease.version
  );

  const showPostUpdateBanner = Boolean(
    status &&
      ((status.lastUpdateRecord !== null && !status.lastUpdateRecord.acknowledged) ||
        status.unseenNewBuiltinPlugins.length > 0)
  );

  const showPluginUpdateHint = Boolean(
    status && !showReleaseBanner && status.pluginUpdatesCount > 0
  );

  const showAnnouncement = Boolean(
    status &&
      status.announcement !== null &&
      status.dismissedAnnouncementId !== status.announcement.id
  );

  if (
    !showShellUpdateBanner &&
    !showReleaseBanner &&
    !showPostUpdateBanner &&
    !showPluginUpdateHint &&
    !showAnnouncement &&
    !restartingTo
  ) {
    return null;
  }

  const handleInstallShellUpdate = async () => {
    if (!shellState?.updateReady || installingShell) return;
    setInstallingShell(true);
    setErrorMsg(null);
    try {
      await installDesktopShellUpdate();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '客户端整包更新未能启动，请稍后重试');
      setInstallingShell(false);
    }
  };

  const handleApplyRelease = async () => {
    if (!status?.latestRelease || !canMutate) return;
    setApplying(true);
    setErrorMsg(null);
    const targetVer = status.latestRelease.version;
    try {
      // In desktop A/B slot mode when the slot is already staged & probed, ask the Tauri
      // Rust supervisor for an instant 1-2s slot swap directly.
      if (isTauriDesktop() && status.desktopSlotMode && status.pendingSlotVersion === targetVer) {
        setRestartingTo(targetVer);
        await triggerDesktopKernelHotSwap();
        const ready = await waitForServerRestartVersion(targetVer, 25_000);
        if (ready) {
          window.location.reload();
          return;
        }
      }
      const res = await applyWorkbenchUpdateApi();
      onStatusUpdated(res.status);
      if (res.restarting) {
        setRestartingTo(targetVer);
        const ready = await waitForServerRestartVersion(targetVer, 35_000);
        if (ready) {
          window.location.reload();
          return;
        }
      }
      await onRefreshWorkbench();
      setRestartingTo(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '更新未完成，当前版本不受影响');
      const latest = await fetchUpdaterStatus().catch(() => null);
      if (latest) {
        onStatusUpdated(latest.status);
      }
    } finally {
      setApplying(false);
    }
  };

  const handleDismissRelease = async () => {
    if (!status?.latestRelease || !canMutate) return;
    try {
      const res = await dismissUpdaterNoticeApi({
        releaseVersion: status.latestRelease.version
      });
      onStatusUpdated(res.status);
    } catch {
      // ignore dismiss error
    }
  };

  const handleAcknowledgePostUpdate = async () => {
    if (!status || !canMutate) return;
    try {
      const res = await dismissUpdaterNoticeApi({
        acknowledgeLastUpdate: true,
        markBuiltinPluginsSeen: true
      });
      onStatusUpdated(res.status);
    } catch {
      // ignore
    }
  };

  const handleEnableNewBuiltinPlugin = async (pluginId: string) => {
    if (!status || !canMutate) return;
    setEnablingPluginId(pluginId);
    setErrorMsg(null);
    try {
      await updatePluginApi(pluginId, { enabled: true });
      const res = await dismissUpdaterNoticeApi({
        acknowledgeLastUpdate: true,
        markBuiltinPluginsSeen: true
      });
      onStatusUpdated(res.status);
      await onRefreshWorkbench();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '开启新板块失败');
    } finally {
      setEnablingPluginId(null);
    }
  };

  const handleDismissAnnouncement = async () => {
    if (!status?.announcement || !canMutate) return;
    try {
      const res = await dismissUpdaterNoticeApi({
        announcementId: status.announcement.id
      });
      onStatusUpdated(res.status);
    } catch {
      // ignore
    }
  };

  const isStagedReady = Boolean(
    status &&
      ((status.stagedRelease &&
        status.latestRelease &&
        status.stagedRelease.version === status.latestRelease.version) ||
        (status.desktopSlotMode &&
          status.pendingSlotVersion &&
          status.latestRelease &&
          status.pendingSlotVersion === status.latestRelease.version))
  );

  const isStagingInBackground = Boolean(
    status?.inFlight.stagingRelease && !isStagedReady && !applying && !restartingTo
  );

  return (
    <div className="cz-updater-stack" aria-label="版本更新与系统通知">
      {showShellUpdateBanner && shellState && (
        <section className="cz-updater-banner is-update" role="status">
          <div className="cz-updater-banner-main">
            <div className="cz-updater-banner-title">
              <ArrowUpCircle size={16} aria-hidden="true" />
              <span>客户端整包更新已下载就绪</span>
              <span className="cz-updater-pill cz-mono-num">
                v{shellState.shellVersion} → v{shellState.pendingVersion}
              </span>
              <span className="cz-updater-pill is-ok">后台已预下载验签</span>
            </div>
            <p className="cz-updater-banner-desc">
              新版桌面客户端已在后台自动下载完成，你的 <code>my-space/</code> 个人空间独立保存、升级零损失。点击右侧按钮即可一键替换并重启。
            </p>
            {shellState.pendingNotes && (
              <div className="cz-updater-notes-box">{shellState.pendingNotes}</div>
            )}
          </div>
          <div className="cz-updater-banner-actions">
            <button
              type="button"
              className="cz-btn cz-btn-compact is-primary"
              disabled={installingShell}
              onClick={() => void handleInstallShellUpdate()}
            >
              {installingShell && <Loader2 size={13} className="cz-spin" aria-hidden="true" />}
              <span>{installingShell ? '正在替换并重启...' : '一键重启更新客户端'}</span>
            </button>
          </div>
        </section>
      )}

      {(showReleaseBanner || restartingTo) && status?.latestRelease && (
        <section className="cz-updater-banner is-update" role="status">
          <div className="cz-updater-banner-main">
            <div className="cz-updater-banner-title">
              <ArrowUpCircle size={16} aria-hidden="true" />
              <span>
                {isStagedReady
                  ? `新版本已准备就绪：${status.latestRelease.title}`
                  : `发现新版本：${status.latestRelease.title}`}
              </span>
              <span className="cz-updater-pill cz-mono-num">
                v{status.currentVersion} → v{status.latestRelease.version}
              </span>
              {isStagedReady && (
                <span className="cz-updater-pill is-ok">已自动下载验签</span>
              )}
              {isStagingInBackground && (
                <span className="cz-updater-pill">后台静默下载中</span>
              )}
            </div>
            <p className="cz-updater-banner-desc">
              {restartingTo
                ? `已升级至 v${restartingTo}，正在热重启本地服务并自动重连网页...`
                : status.updateBlockedReason
                  ? status.updateBlockedReason
                  : isStagedReady
                    ? '已在后台静默下载并完成官方签名校验，不打断当前使用；点击「立即重启更新」秒级生效，不点也会在下次重新启动工作台时自动完成无损更新（自动备份 my-space/，个人数据 100% 原位保留）。'
                    : isStagingInBackground
                      ? '正在后台静默下载并校验官方签名，完全不影响当前操作；准备就绪后可一键重启生效，或在下次启动工作台时自动更新。'
                      : '升级前自动在 my-space/.backups/ 创建快照，你的所有笔记、自建板块、卡片数据与密钥 100% 原位保留；即使暂不更新，当前版本也可正常长期使用。'}
            </p>
            {errorMsg && (
              <p className="cz-updater-banner-desc" style={{ color: '#dc2626' }}>
                {errorMsg}
              </p>
            )}
            {notesExpanded && status.latestRelease.notesMd && (
              <div className="cz-updater-notes-box">{status.latestRelease.notesMd}</div>
            )}
          </div>

          <div className="cz-updater-banner-actions">
            {status.latestRelease.notesMd && (
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                onClick={() => setNotesExpanded((v) => !v)}
              >
                <span>{notesExpanded ? '收起说明' : '更新内容'}</span>
                <ChevronDown size={13} aria-hidden="true" />
              </button>
            )}

            {canMutate && status.updateCompatible && (
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={
                  applying ||
                  Boolean(restartingTo) ||
                  status.inFlight.applyingRelease ||
                  isStagingInBackground
                }
                onClick={() => void handleApplyRelease()}
              >
                {(applying ||
                  Boolean(restartingTo) ||
                  status.inFlight.applyingRelease ||
                  isStagingInBackground) && (
                  <Loader2 size={13} className="cz-spin" aria-hidden="true" />
                )}
                <span>
                  {applying || restartingTo || status.inFlight.applyingRelease
                    ? formatStageLabel(restartingTo ? 'restarting' : status.inFlight.stage)
                    : isStagingInBackground
                      ? formatStageLabel(status.inFlight.stage)
                      : isStagedReady
                        ? '立即重启更新'
                        : '立即一键更新'}
                </span>
              </button>
            )}

            {canMutate && !applying && !restartingTo && (
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                onClick={() => void handleDismissRelease()}
                aria-label="稍后更新，暂不提醒此版本"
              >
                <span>稍后</span>
              </button>
            )}
          </div>
        </section>
      )}

      {showPostUpdateBanner && status && (
        <section
          className={`cz-updater-banner ${
            status.lastUpdateRecord?.status === 'rolled_back' ? 'is-warning' : 'is-applied'
          }`}
          role="status"
        >
          <div className="cz-updater-banner-main">
            <div className="cz-updater-banner-title">
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>
                {status.lastUpdateRecord?.message ||
                  `工作台已就绪（当前版本 v${status.currentVersion}）`}
              </span>
              {status.unseenNewBuiltinPlugins.length > 0 && (
                <span className="cz-updater-pill is-ok">
                  新增 {status.unseenNewBuiltinPlugins.length} 个官方板块可开启
                </span>
              )}
            </div>

            {status.lastUpdateRecord?.status === 'applied' &&
              (status.lastUpdateRecord.linkedAgentsRequiringMcpReconnect?.length ?? 0) > 0 && (
                <p className="cz-updater-banner-desc">
                  已检测到你曾链接外部本地 Agent（
                  {status.lastUpdateRecord.linkedAgentsRequiringMcpReconnect.join('、')}
                  ）：请在对应客户端中刷新或重连 <code>czero-workbench</code> MCP
                  服务，以加载新版接口与数据结构。
                </p>
              )}

            {status.unseenNewBuiltinPlugins.length > 0 && (
              <div className="cz-updater-new-plugins-row">
                {status.unseenNewBuiltinPlugins.map((plugin) => (
                  <div key={plugin.id} className="cz-updater-new-plugin-chip">
                    <span>
                      <strong>{plugin.name}</strong>
                      {plugin.description ? ` · ${plugin.description}` : ''}
                    </span>
                    {canMutate && (
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact is-primary"
                        disabled={enablingPluginId === plugin.id}
                        onClick={() => void handleEnableNewBuiltinPlugin(plugin.id)}
                      >
                        {enablingPluginId === plugin.id ? '开启中...' : '一键开启'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {canMutate && (
            <div className="cz-updater-banner-actions">
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                onClick={() => void handleAcknowledgePostUpdate()}
              >
                <X size={13} aria-hidden="true" />
                <span>知道了</span>
              </button>
            </div>
          )}
        </section>
      )}

      {showPluginUpdateHint && status && (
        <section className="cz-updater-banner" role="status">
          <div className="cz-updater-banner-main">
            <div className="cz-updater-banner-title">
              <Sparkles size={15} aria-hidden="true" />
              <span>有 {status.pluginUpdatesCount} 个已安装的官方扩展插件发布了新版本</span>
            </div>
          </div>
          <div className="cz-updater-banner-actions">
            <button
              type="button"
              className="cz-btn cz-btn-compact is-primary"
              onClick={onOpenPluginManager}
            >
              前往插件管理更新
            </button>
          </div>
        </section>
      )}

      {showAnnouncement && status?.announcement && (
        <section
          className={`cz-updater-banner ${
            status.announcement.level === 'warning' ? 'is-warning' : ''
          }`}
          role="status"
        >
          <div className="cz-updater-banner-main">
            <div className="cz-updater-banner-title">
              <Megaphone size={15} aria-hidden="true" />
              <span>{status.announcement.title}</span>
              <span className="cz-updater-pill">官方通知</span>
            </div>
            <p className="cz-updater-banner-desc">{status.announcement.body}</p>
          </div>
          <div className="cz-updater-banner-actions">
            {status.announcement.actionUrl && (
              <a
                href={status.announcement.actionUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="cz-btn cz-btn-compact is-primary"
              >
                <span>{status.announcement.actionLabel || '查看详情'}</span>
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            )}
            {canMutate && (
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                onClick={() => void handleDismissAnnouncement()}
                aria-label="关闭此条通知"
              >
                <X size={13} aria-hidden="true" />
                <span>关闭</span>
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
};
