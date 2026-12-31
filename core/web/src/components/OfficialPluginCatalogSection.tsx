import {
  Check,
  Download,
  Loader2,
  RefreshCw,
  Sparkles
} from 'lucide-react';
import React, { useState } from 'react';
import type {
  CatalogOfficialPluginStatus,
  UpdaterStatusSnapshot
} from '../../../updater/types.js';
import {
  installOfficialCatalogPluginApi,
  triggerUpdaterCheck
} from '../hooks/useUpdaterApi.js';
import { PluginRepairButton } from './PluginRepair.js';
import '../styles/updater.css';

export interface OfficialPluginCatalogSectionProps {
  status: UpdaterStatusSnapshot | null;
  canMutate: boolean;
  onStatusUpdated?: (next: UpdaterStatusSnapshot, canMutate?: boolean) => void;
  onPluginInstalledOrUpdated?: () => Promise<void> | void;
  onError?: (msg: string | null) => void;
}

function workspaceKindLabel(kind: CatalogOfficialPluginStatus['workspaceKind']): string {
  if (kind === 'builtin') return '核心工作区';
  if (kind === 'local-bundle') return '独立界面扩展';
  if (kind === 'remote-url') return '外部服务连接';
  return '看板卡片板块';
}

export const OfficialPluginCatalogSection: React.FC<
  OfficialPluginCatalogSectionProps
> = ({
  status,
  canMutate,
  onStatusUpdated,
  onPluginInstalledOrUpdated,
  onError
}) => {
  const [checking, setChecking] = useState(false);
  const [failedId, setFailedId] = useState<string | null>(null);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [successNote, setSuccessNote] = useState<string | null>(null);

  const handleRefreshCatalog = async () => {
    setChecking(true);
    setSuccessNote(null);
    onError?.(null);
    try {
      const res = await triggerUpdaterCheck();
      onStatusUpdated?.(res.status, res.canMutate);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '拉取官方云端插件目录失败');
    } finally {
      setChecking(false);
    }
  };

  const handleInstall = async (item: CatalogOfficialPluginStatus) => {
    if (!canMutate) return;
    setInstallingId(item.id);
    setFailedId(null);
    setSuccessNote(null);
    onError?.(null);
    try {
      const outcome = await installOfficialCatalogPluginApi(item.id, true);
      onStatusUpdated?.(outcome.status, canMutate);
      setSuccessNote(
        outcome.action === 'updated'
          ? `「${item.name}」已无损更新至 v${outcome.version}（历史记录已保留）`
          : `「${item.name}」v${outcome.version} 已安装并开启`
      );
      await onPluginInstalledOrUpdated?.();
    } catch (err) {
      setFailedId(item.id);
      onError?.(err instanceof Error ? err.message : '安装官方插件失败');
    } finally {
      setInstallingId(null);
    }
  };

  if (!status) return null;

  const catalog = status.catalogPlugins;
  if (catalog.length === 0 && !canMutate) return null;

  return (
    <section className="cz-catalog-section" aria-label="官方云端插件目录">
      <div className="cz-catalog-head">
        <h4>
          <Sparkles size={15} aria-hidden="true" />
          <span>官方云端插件库</span>
          {status.pluginUpdatesCount > 0 && (
            <span className="cz-updater-pill">
              {status.pluginUpdatesCount} 个可更新
            </span>
          )}
        </h4>
        {canMutate && (
          <button
            type="button"
            className="cz-btn cz-btn-compact"
            disabled={checking || installingId !== null}
            onClick={() => void handleRefreshCatalog()}
          >
            <RefreshCw
              size={13}
              className={checking ? 'cz-spin' : undefined}
              aria-hidden="true"
            />
            <span>{checking ? '同步中...' : '刷新云端目录'}</span>
          </button>
        )}
      </div>

      {successNote && (
        <div className="cz-pack-upload-note" role="status" style={{ marginBottom: 10 }}>
          {successNote}
        </div>
      )}

      {catalog.length === 0 ? (
        <p className="cz-catalog-card-desc">
          当前暂无额外云端扩展板块；后续官方发布新插件后，无需升级主程序也可在此一键安装。
        </p>
      ) : (
        <div className="cz-catalog-grid">
          {catalog.map((item) => {
            const busy = installingId === item.id;
            return (
              <div key={item.id} className="cz-catalog-card">
                <div className="cz-catalog-card-info">
                  <div className="cz-catalog-card-title">
                    <span>{item.name}</span>
                    <span className="cz-updater-pill cz-mono-num">v{item.version}</span>
                    <span className="cz-updater-pill">{workspaceKindLabel(item.workspaceKind)}</span>
                    {item.installState === 'update-available' && (
                      <span className="cz-updater-pill is-warn">
                        可更新（已装 v{item.installedVersion}）
                      </span>
                    )}
                    {item.installState === 'installed' && (
                      <span className="cz-updater-pill is-ok">已安装最新</span>
                    )}
                  </div>
                  <p className="cz-catalog-card-desc">{item.description}</p>
                  {!item.compatibleWithWorkbench && item.incompatibilityReason && (
                    <p className="cz-catalog-card-desc" style={{ color: '#b45309' }}>
                      {item.incompatibilityReason}
                    </p>
                  )}
                </div>

                <div className="cz-updater-banner-actions">
                  {(failedId === item.id || !item.compatibleWithWorkbench) && (
                    <PluginRepairButton pluginId={item.id} workbenchVersion={status.currentVersion}
                      catalog={item} failure={item.compatibleWithWorkbench ? 'INSTALL_FAILED' : 'KERNEL_TOO_OLD'} />
                  )}
                  {item.installState === 'installed' || item.installState === 'builtin' ? (
                    <span className="cz-updater-pill is-ok">
                      <Check size={12} aria-hidden="true" />
                      <span>{item.installState === 'builtin' ? '内置' : '已就绪'}</span>
                    </span>
                  ) : (
                    canMutate && (
                      <button
                        type="button"
                        className="cz-btn cz-btn-compact is-primary"
                        disabled={!item.compatibleWithWorkbench || busy || installingId !== null}
                        onClick={() => void handleInstall(item)}
                      >
                        {busy ? (
                          <Loader2 size={13} className="cz-spin" aria-hidden="true" />
                        ) : (
                          <Download size={13} aria-hidden="true" />
                        )}
                        <span>
                          {busy
                            ? '正在验证安装...'
                            : item.installState === 'update-available'
                              ? '一键更新'
                              : '一键安装'}
                        </span>
                      </button>
                    )
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
