import { ImagePlus, Layers3, Loader2, Plug } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import type { BentoCardPlacement, CardSize, Layout } from '../../../schema/layout.js';
import { PACK_ICON_MAX_BYTES } from '../../../schema/pack-icons.js';
import type { ResolvedPlugin } from '../../../schema/plugin.js';
import type { CrossPackConstraints } from '../../../schema/profile.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import type { LayoutPatchPayload } from '../hooks/useWorkbench.js';
import { PackMark } from './PackMark.js';
import { PluginManagerPanel } from './PluginManagerPanel.js';
import { SheetHandle } from './SheetHandle.js';

export interface PackManagerDrawerProps {
  open: boolean;
  initialTab?: 'packs' | 'plugins';
  layout: Layout;
  packs: ResolvedPack[];
  plugins?: ResolvedPlugin[];
  isCleanStart?: boolean;
  profileConstraints?: Partial<CrossPackConstraints>;
  onClose: () => void;
  onUpdateLayout: (patch: LayoutPatchPayload) => Promise<void>;
  onRefreshWorkbench?: () => Promise<void> | void;
  onOpenPluginWorkspace?: (pluginId: string) => void;
  onPackIconUploaded?: () => Promise<void> | void;
}

const SIZE_OPTIONS: CardSize[] = ['1x1', '2x1', '2x2'];

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error('无法读取图标文件内容'));
        return;
      }
      resolve(reader.result);
    };
    reader.onerror = () => reject(new Error('读取图标文件失败'));
    reader.readAsDataURL(file);
  });
}

export const PackManagerDrawer: React.FC<PackManagerDrawerProps> = ({
  open,
  initialTab = 'packs',
  layout,
  packs,
  plugins = [],
  isCleanStart = false,
  profileConstraints,
  onClose,
  onUpdateLayout,
  onRefreshWorkbench,
  onOpenPluginWorkspace,
  onPackIconUploaded
}) => {
  const [activeTab, setActiveTab] = useState<'packs' | 'plugins'>(initialTab);
  const [uploadingPackId, setUploadingPackId] = useState<string | null>(null);
  const [uploadedAssets, setUploadedAssets] = useState<
    Record<string, { iconAsset: string; version: number }>
  >({});
  const [uploadNotice, setUploadNotice] = useState<{
    packId: string;
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setUploadNotice(null);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, initialTab, onClose]);

  if (!open) return null;

  const nonPluginPacks = packs.filter((p) => p.source !== 'plugin');
  const enabledSet = new Set(layout.enabledPacks);

  const handleTogglePack = async (packId: string) => {
    const isEnabled = enabledSet.has(packId);
    if (isEnabled && layout.enabledPacks.length <= 1) {
      return;
    }

    const nextEnabledPacks = isEnabled
      ? layout.enabledPacks.filter((id) => id !== packId)
      : [...layout.enabledPacks, packId];

    const enablingPetPack = !isEnabled && packId === 'pack-pet';

    await onUpdateLayout({
      enabledPacks: nextEnabledPacks,
      ...(!isEnabled && isCleanStart ? { seedMode: 'empty' as const } : {}),
      ...(enablingPetPack
        ? {
            profilePatch: {
              crossPackConstraints: {
                ...(profileConstraints ?? {}),
                hasPets: true
              }
            }
          }
        : {})
    });
  };

  const handleUploadCustomIcon = async (pack: ResolvedPack, file: File) => {
    const packId = pack.manifest.id;
    setUploadNotice(null);

    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!['webp', 'png', 'jpg', 'jpeg'].includes(ext)) {
      setUploadNotice({
        packId,
        kind: 'error',
        text: '仅支持 .webp、.png 或 .jpg 格式图标（不支持 SVG）'
      });
      return;
    }
    if (file.size > PACK_ICON_MAX_BYTES) {
      setUploadNotice({
        packId,
        kind: 'error',
        text: '图标文件不能超过 2 MB'
      });
      return;
    }

    setUploadingPackId(packId);
    try {
      const contentBase64 = await readFileAsBase64(file);
      const res = await fetch(`/api/pack-icons/${encodeURIComponent(packId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: `${packId}.${ext === 'jpeg' ? 'jpg' : ext}`,
          contentBase64,
          updateManifest: true
        })
      });

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        iconAsset?: string;
        error?: { message?: string };
      };

      if (!res.ok || !data.ok || !data.iconAsset) {
        throw new Error(data.error?.message || `上传图标失败 (${res.status})`);
      }

      setUploadedAssets((prev) => ({
        ...prev,
        [packId]: { iconAsset: data.iconAsset!, version: Date.now() }
      }));
      setUploadNotice({
        packId,
        kind: 'ok',
        text: '自定义图标已更新并应用到看板'
      });
      await onPackIconUploaded?.();
    } catch (err) {
      setUploadNotice({
        packId,
        kind: 'error',
        text: err instanceof Error ? err.message : '上传图标失败'
      });
    } finally {
      setUploadingPackId(null);
      const inputEl = fileInputRefs.current[packId];
      if (inputEl) inputEl.value = '';
    }
  };

  const getPlacement = (packId: string, cardId: string): BentoCardPlacement | undefined => {
    return layout.bentoCards.find(
      (c) => c.packId === packId && c.cardId === cardId
    );
  };

  const handleCardUpdate = async (
    pack: ResolvedPack,
    cardId: string,
    patch: { size?: CardSize; hidden?: boolean }
  ) => {
    const nextCards = [...layout.bentoCards];
    const idx = nextCards.findIndex(
      (c) => c.packId === pack.manifest.id && c.cardId === cardId
    );
    const cardDef = pack.cards.find((c) => c.id === cardId);

    if (idx >= 0) {
      nextCards[idx] = {
        ...nextCards[idx],
        ...patch
      };
    } else {
      const maxOrder = nextCards.reduce(
        (max, c) => (c.order > max ? c.order : max),
        -1
      );
      nextCards.push({
        packId: pack.manifest.id,
        cardId,
        size: patch.size ?? cardDef?.defaultSize ?? '1x1',
        order: maxOrder + 1,
        hidden: patch.hidden ?? false
      });
    }

    await onUpdateLayout({ bentoCards: nextCards });
  };

  return (
    <div
      className="cz-backdrop rail-popup"
      role="dialog"
      aria-modal="true"
      aria-label="板块与首页卡片管理"
      onClick={onClose}
    >
      <aside className="cz-drawer" onClick={(e) => e.stopPropagation()}>
        <SheetHandle onClose={onClose} />
        <div className="cz-panel-header">
          <div>
            <div className="cz-section-mini-label">
              工作台编排 · 已开启 <span className="cz-mono-num">{layout.enabledPacks.length}</span> /{' '}
              <span className="cz-mono-num">{packs.length}</span> 个板块
              {plugins.length > 0 && (
                <>
                  {' '}
                  · 外部插件 <span className="cz-mono-num">{plugins.length}</span> 个
                </>
              )}
            </div>
            <h2 className="cz-cabin-title">板块与插件管理</h2>
            <p className="bento-card-subtitle">
              {activeTab === 'plugins'
                ? '挂载独立外部系统或本地静态扩展包，按需分配到左侧工作舱与首页摘要卡。'
                : isCleanStart
                  ? '选择要显示的板块和卡片，至少保留一个板块。新开启的板块默认空白起步，不会混入示例数据。'
                  : '选择要显示的板块和卡片，至少保留一个板块。'}
            </p>
            <div className="cz-pm-tabs" role="tablist" aria-label="板块与插件管理切换">
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'packs'}
                className={`cz-pm-tab${activeTab === 'packs' ? ' is-active' : ''}`}
                onClick={() => setActiveTab('packs')}
              >
                <Layers3 size={14} aria-hidden="true" />
                <span>板块编排</span>
                <small>{nonPluginPacks.length}</small>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'plugins'}
                className={`cz-pm-tab${activeTab === 'plugins' ? ' is-active' : ''}`}
                onClick={() => setActiveTab('plugins')}
              >
                <Plug size={14} aria-hidden="true" />
                <span>外部插件</span>
                <small>{plugins.length}</small>
              </button>
            </div>
          </div>
          <button
            type="button"
            className="cz-btn cz-close-btn"
            aria-label="关闭板块管理"
            onClick={onClose}
          >
            关闭
          </button>
        </div>

        <div className="cz-panel-body">
          {activeTab === 'plugins' ? (
            <PluginManagerPanel
              plugins={plugins}
              onRefreshWorkbench={() => onRefreshWorkbench?.()}
              onOpenPluginWorkspace={
                onOpenPluginWorkspace
                  ? (pid) => {
                      onClose();
                      onOpenPluginWorkspace(pid);
                    }
                  : undefined
              }
            />
          ) : (
            nonPluginPacks.map((pack) => {
            const isEnabled = enabledSet.has(pack.manifest.id);
            const isLastEnabled = isEnabled && layout.enabledPacks.length <= 1;
            const accentToken = pack.accentOverride ?? pack.manifest.accentToken;
            const packTitle = pack.customTitle || pack.manifest.name;
            const isCustomPack = pack.manifest.category === 'custom';
            const uploaded = uploadedAssets[pack.manifest.id];
            const effectiveIconAsset = uploaded?.iconAsset ?? pack.manifest.iconAsset;
            const isUploading = uploadingPackId === pack.manifest.id;
            const packNotice =
              uploadNotice && uploadNotice.packId === pack.manifest.id ? uploadNotice : null;

            return (
              <section
                key={pack.manifest.id}
                className={`cz-pack-manager-item${isEnabled ? ' is-enabled' : ''}`}
                style={
                  {
                    '--cz-card-accent': `var(--cz-pack-${accentToken})`
                  } as React.CSSProperties
                }
              >
                <div className="cz-pack-manager-row">
                  <div className="cz-pack-manager-info">
                    <div className="bento-card-pack-tag">
                      <span className="bento-card-icon-badge" aria-hidden="true">
                        <PackMark
                          id={pack.manifest.id}
                          icon={pack.manifest.icon}
                          iconAsset={effectiveIconAsset}
                          name={packTitle}
                          description={pack.manifest.description}
                          category={pack.manifest.category}
                          cacheBuster={uploaded?.version}
                        />
                      </span>
                      <span className="bento-card-pack-name">{packTitle}</span>
                      <span className="cz-badge">
                        {pack.manifest.category === 'core'
                          ? '核心'
                          : isCustomPack
                            ? '自定义'
                            : '生活'}
                      </span>
                    </div>
                    <div className="cz-muted-text">{pack.manifest.description}</div>
                  </div>
                  <div className="cz-pack-manager-actions">
                    {isCustomPack && (
                      <>
                        <input
                          ref={(el) => {
                            fileInputRefs.current[pack.manifest.id] = el;
                          }}
                          type="file"
                          accept="image/webp,image/png,image/jpeg"
                          className="cz-sr-only"
                          aria-label={`为 ${packTitle} 上传自定义图标`}
                          disabled={isUploading}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) {
                              void handleUploadCustomIcon(pack, file);
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="cz-btn cz-btn-compact cz-pack-upload-btn"
                          disabled={isUploading}
                          title="上传 1:1 WebP/PNG/JPG 自定义图标（≤ 2MB）"
                          onClick={() => fileInputRefs.current[pack.manifest.id]?.click()}
                        >
                          {isUploading ? (
                            <Loader2 size={14} className="cz-spin" aria-hidden="true" />
                          ) : (
                            <ImagePlus size={14} aria-hidden="true" />
                          )}
                          <span>{isUploading ? '上传中…' : '上传图标'}</span>
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className={`cz-btn${isEnabled ? ' is-primary' : ''}`}
                      disabled={isLastEnabled}
                      title={isLastEnabled ? '至少保留 1 个开启板块' : undefined}
                      onClick={() => void handleTogglePack(pack.manifest.id)}
                    >
                      {isEnabled ? '已开启' : '未开启'}
                    </button>
                  </div>
                </div>

                {packNotice && (
                  <div
                    className={`cz-pack-upload-note${packNotice.kind === 'error' ? ' is-error' : ''}`}
                    role="status"
                  >
                    {packNotice.text}
                  </div>
                )}

                {isEnabled && (
                  <div className="cz-pack-cards-config">
                    {pack.cards.map((card) => {
                      const placement = getPlacement(pack.manifest.id, card.id);
                      const isVisibleOnHome = placement
                        ? !placement.hidden
                        : !layout.bentoCards.some((c) => c.packId === pack.manifest.id) &&
                          (card.homeFeatured ||
                            (!pack.cards.some((c) => c.homeFeatured) && card === pack.cards[0]));
                      const currentSize = placement?.size ?? card.defaultSize;

                      return (
                        <div key={card.id} className="cz-pack-card-config-row">
                          <div className="cz-pack-card-label">
                            <strong>{card.title}</strong>
                          </div>
                          <div className="cz-control-group">
                            <select
                              aria-label={`${card.title}卡片尺寸`}
                              className="cz-select cz-select-compact"
                              value={currentSize}
                              onChange={(e) =>
                                void handleCardUpdate(pack, card.id, {
                                  size: e.target.value as CardSize,
                                  hidden: false
                                })
                              }
                            >
                              {SIZE_OPTIONS.map((sz) => (
                                <option key={sz} value={sz}>
                                  {sz}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className={`cz-btn cz-btn-compact${isVisibleOnHome ? ' is-active' : ''}`}
                              onClick={() =>
                                void handleCardUpdate(pack, card.id, {
                                  hidden: isVisibleOnHome
                                })
                              }
                            >
                              {isVisibleOnHome ? '首页展示' : '仅详情'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })
          )}
        </div>
      </aside>
    </div>
  );
};
