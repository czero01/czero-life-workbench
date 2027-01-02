import {
  ArrowUpCircle,
  ChevronDown,
  Eye,
  Loader2,
  RefreshCw,
  ShieldCheck
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import type { UpdaterStatusSnapshot } from '../../../updater/types.js';
import {
  applyWorkbenchUpdateApi,
  fetchUpdaterStatus,
  triggerUpdaterCheck,
  updateUpdaterPreferencesApi,
  waitForServerRestartVersion
} from '../hooks/useUpdaterApi.js';
import '../styles/updater.css';

export interface UpdaterSettingsPanelProps {
  updaterTick?: number;
  onWorkbenchMutated?: () => void;
}

export const UpdaterSettingsPanel: React.FC<UpdaterSettingsPanelProps> = ({
  updaterTick = 0,
  onWorkbenchMutated
}) => {
  const [status, setStatus] = useState<UpdaterStatusSnapshot | null>(null);
  const [canMutate, setCanMutate] = useState(false);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [savingPref, setSavingPref] = useState(false);
  const [showPayloadAudit, setShowPayloadAudit] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchUpdaterStatus().then((res) => {
      if (!cancelled && res) {
        setStatus(res.status);
        setCanMutate(res.canMutate);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [updaterTick]);

  const handleCheckNow = async () => {
    setChecking(true);
    setFeedback(null);
    try {
      const res = await triggerUpdaterCheck();
      setStatus(res.status);
      setCanMutate(res.canMutate);
      if (res.status.lastCheckError) {
        setFeedback({
          type: 'error',
          text: `暂未连上更新服务（${res.status.lastCheckError}），本地功能不受任何影响。`
        });
      } else if (res.status.updateAvailable && res.status.latestRelease) {
        const isReady =
          res.status.stagedRelease?.version === res.status.latestRelease.version;
        setFeedback({
          type: 'ok',
          text: isReady
            ? `新版本 v${res.status.latestRelease.version} 已在后台下载验签就绪，可立即重启升级或下次启动自动生效。`
            : res.status.autoUpdateEnabled && res.status.updateCompatible
              ? `发现新版本 v${res.status.latestRelease.version}：${res.status.latestRelease.title}，正在后台静默下载验签...`
              : `发现新版本 v${res.status.latestRelease.version}：${res.status.latestRelease.title}`
        });
      } else {
        setFeedback({
          type: 'ok',
          text: `当前已是最新版本（v${res.status.currentVersion}）。`
        });
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '检查更新失败'
      });
    } finally {
      setChecking(false);
    }
  };

  const handleTogglePreference = async (patch: {
    autoUpdateEnabled?: boolean;
    telemetryEnabled?: boolean;
  }) => {
    if (!canMutate) return;
    setSavingPref(true);
    setFeedback(null);
    try {
      const res = await updateUpdaterPreferencesApi(patch);
      setStatus(res.status);
      setFeedback({
        type: 'ok',
        text: '已保存更新与隐私统计设置。'
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '保存设置失败'
      });
    } finally {
      setSavingPref(false);
    }
  };

  const handleApplyUpdate = async () => {
    if (!status?.latestRelease || !canMutate) return;
    setApplying(true);
    setFeedback(null);
    const targetVer = status.latestRelease.version;
    try {
      const res = await applyWorkbenchUpdateApi();
      setStatus(res.status);
      if (res.restarting) {
        setFeedback({
          type: 'ok',
          text: `已升级至 v${targetVer}，正在热重启工作台服务...`
        });
        const ready = await waitForServerRestartVersion(targetVer, 35_000);
        if (ready) {
          window.location.reload();
          return;
        }
      }
      onWorkbenchMutated?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : '更新失败，已自动保护回滚'
      });
      const latest = await fetchUpdaterStatus().catch(() => null);
      if (latest) {
        setStatus(latest.status);
        setCanMutate(latest.canMutate);
      }
    } finally {
      setApplying(false);
    }
  };

  if (!status) {
    return null;
  }

  const isStagedReady = Boolean(
    status.stagedRelease &&
      status.latestRelease &&
      status.stagedRelease.version === status.latestRelease.version
  );

  return (
    <section
      className="cz-v2-panel cz-panel-span-2"
      aria-label="版本更新与隐私统计"
    >
      <div className="cz-v2-panel-head">
        <div>
          <h3 className="cz-v2-panel-title cz-panel-title-inline">
            <ArrowUpCircle size={17} aria-hidden="true" />
            <span>版本更新与匿名统计</span>
          </h3>
          <p className="cz-muted-text">
            当前版本{' '}
            <code
              className="cz-mono-num"
              title={status.devVersionHint ?? undefined}
            >
              v{status.displayVersion || status.currentVersion}
            </code>{' '}
            {status.devVersionHint ? `（${status.devVersionHint}）` : ''}·{' '}
            {status.installMode === 'desktop'
              ? `桌面客户端安装${status.shellVersion ? `（壳 v${status.shellVersion}）` : ''}`
              : status.installMode === 'git'
                ? 'Git 仓库安装'
                : '免 Git 独立包安装'}{' '}
            · Node.js{' '}
            <code className="cz-mono-num">v{status.nodeVersion}</code>
            {status.lastCheckedAt && (
              <>
                {' '}
                · 上次检查：{new Date(status.lastCheckedAt).toLocaleString('zh-CN')}
              </>
            )}
          </p>
        </div>

        {canMutate && (
          <div className="cz-updater-banner-actions">
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              disabled={checking || applying}
              onClick={() => void handleCheckNow()}
            >
              <RefreshCw
                size={13}
                className={checking ? 'cz-spin' : undefined}
                aria-hidden="true"
              />
              <span>{checking ? '正在检查...' : '检查更新'}</span>
            </button>

            {status.updateAvailable && status.latestRelease && status.updateCompatible && (
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={
                  applying ||
                  status.inFlight.applyingRelease ||
                  status.inFlight.stagingRelease
                }
                onClick={() => void handleApplyUpdate()}
              >
                {(applying ||
                  status.inFlight.applyingRelease ||
                  status.inFlight.stagingRelease) && (
                  <Loader2 size={13} className="cz-spin" aria-hidden="true" />
                )}
                <span>
                  {applying || status.inFlight.applyingRelease
                    ? '正在备份并升级...'
                    : status.inFlight.stagingRelease
                      ? '后台静默下载验签中...'
                      : isStagedReady
                        ? `立即重启升级至 v${status.latestRelease.version}`
                        : `一键升级至 v${status.latestRelease.version}`}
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

      {isStagedReady && status.stagedRelease && !status.updateBlockedReason && (
        <div
          className="cz-wizard-result-banner is-ok"
          role="status"
          style={{ marginBottom: 12 }}
        >
          <p>
            新版本 <code className="cz-mono-num">v{status.stagedRelease.version}</code>{' '}
            已在后台静默下载并完成官方签名校验，点击上方「立即重启升级」可秒级生效；不点也会在下次重新启动工作台时自动完成无损更新。
          </p>
        </div>
      )}

      {status.updateBlockedReason && (
        <div className="cz-reset-safety-note" style={{ marginBottom: 12 }}>
          <ShieldCheck size={15} aria-hidden="true" />
          <span>{status.updateBlockedReason}</span>
        </div>
      )}

      <div className="cz-updater-settings-grid">
        <div className="cz-updater-toggle-card">
          <div>
            <strong>自动无损更新</strong>
            <p>
              开启时（默认）每次启动工作台（含双击启动或在 AI Agent 中启动）会自动检查并拉取最新官方签名版本完成无损升级；运行期间发现新版本也会在后台静默下载验签，绝不中途打断当前操作，并在你点击「立即重启更新」或下次启动时自动创建{' '}
              <code>my-space/.backups/</code> 核心配置快照并切换新版。关闭后仅在顶栏提醒，完全由你手动确认升级（不更新也可永久正常使用旧版）。
            </p>
          </div>
          <label className="cz-wiz-checkbox-row" style={{ flexShrink: 0 }}>
            <input
              type="checkbox"
              disabled={!canMutate || savingPref}
              checked={status.autoUpdateEnabled}
              onChange={(e) =>
                void handleTogglePreference({ autoUpdateEnabled: e.target.checked })
              }
            />
            <span className="cz-wiz-checkbox-label">
              {status.autoUpdateEnabled ? '已开启' : '手动确认'}
            </span>
          </label>
        </div>

        <div className="cz-updater-toggle-card">
          <div>
            <strong>匿名版本与活跃统计（零隐私承诺 · 100% 透明）</strong>
            <p>
              仅使用本机随机匿名标识（<code>{status.instanceIdPreview}</code>，不参与云同步）统计在用人数、系统版本与官方公开插件热度；
              <strong>绝不读取或上传任何个人笔记、卡片数据、自建私人板块、文件路径或密钥</strong>。关闭后检查更新仅拉取公开版本清单。
            </p>
          </div>
          <label className="cz-wiz-checkbox-row" style={{ flexShrink: 0 }}>
            <input
              type="checkbox"
              disabled={!canMutate || savingPref}
              checked={status.telemetryEnabled}
              onChange={(e) =>
                void handleTogglePreference({ telemetryEnabled: e.target.checked })
              }
            />
            <span className="cz-wiz-checkbox-label">
              {status.telemetryEnabled ? '已启用' : '已关闭'}
            </span>
          </label>
        </div>

        <div>
          <button
            type="button"
            className="cz-btn cz-btn-compact"
            aria-expanded={showPayloadAudit}
            onClick={() => setShowPayloadAudit((v) => !v)}
          >
            <Eye size={13} aria-hidden="true" />
            <span>
              {showPayloadAudit
                ? '收起本机上报字段审计视图'
                : '查看本机检查更新时实际发送的完整 JSON 字段'}
            </span>
            <ChevronDown size={13} aria-hidden="true" />
          </button>

          {showPayloadAudit && (
            <pre className="cz-mcp-pre" style={{ marginTop: 8 }}>
              <code>{JSON.stringify(status.telemetryPayloadPreview, null, 2)}</code>
            </pre>
          )}
        </div>
      </div>
    </section>
  );
};
