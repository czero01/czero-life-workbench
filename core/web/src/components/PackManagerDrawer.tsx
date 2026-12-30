import { Check, Copy, Loader2, Plug } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { buildPackCreationPrompt } from '../../../prompts/jarvis-handoff-prompt.js';
import type { BentoCardPlacement, CardSize, Layout } from '../../../schema/layout.js';
import { PACK_ICON_MAX_BYTES } from '../../../schema/pack-icons.js';
import type { ResolvedPlugin } from '../../../schema/plugin.js';
import type { CrossPackConstraints } from '../../../schema/profile.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import type { LayoutPatchPayload } from '../hooks/useWorkbench.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';
import { PackMark } from './PackMark.js';
import { PluginManagerPanel } from './PluginManagerPanel.js';
import { SheetHandle } from './SheetHandle.js';

export interface PackManagerDrawerProps {
  open: boolean;
  targetId?: string;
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

const creationPrompt = buildPackCreationPrompt();

function PackCreationActions({ formOpen, onToggleForm }: {
  formOpen: boolean;
  onToggleForm: () => void;
}) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'manual'>('idle');

  useEffect(() => {
    if (copyState !== 'copied') return;
    const timer = window.setTimeout(() => setCopyState('idle'), 5000);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  return (
    <div className="cz-pack-creation">
      <div className="cz-pack-creation-actions">
        <button
          type="button"
          className="cz-btn cz-btn-compact is-primary"
          title="复制新建板块提示词"
          onClick={async () => {
            const copied = await copyTextToClipboard(creationPrompt);
            setCopyState(copied ? 'copied' : 'manual');
          }}
        >
          {copyState === 'copied' ? <Check size={15} /> : <Copy size={15} />}
          {copyState === 'copied' ? '提示词已复制' : '让 Agent 添加板块'}
        </button>
        <button
          type="button"
          className="cz-btn cz-btn-compact"
          aria-expanded={formOpen}
          onClick={onToggleForm}
        >
          <Plug size={15} />
          {formOpen ? '收起表单' : '接入外部系统'}
        </button>
      </div>
      <p role="status">
        {copyState === 'manual'
          ? '自动复制失败，请手动复制下方提示词。'
          : copyState === 'copied'
            ? '粘贴到 WorkBuddy 等本地 Agent，告诉它你想添加什么板块。'
            : '点击复制提示词，粘贴到 WorkBuddy 等本地 Agent 即可。'}
      </p>
      {copyState === 'manual' && (
        <textarea
          aria-label="新建板块提示词"
          readOnly
          rows={3}
          value={creationPrompt}
          onFocus={event => event.currentTarget.select()}
        />
      )}
    </div>
  );
}

export const PackManagerDrawer: React.FC<PackManagerDrawerProps> = ({
  open,
  targetId,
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
  const [formOpen, setFormOpen] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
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
    setFormOpen(false);
    setUploadNotice(null);
    if (targetId) {
      document.getElementById(`pack-settings-${targetId}`)?.scrollIntoView?.({ block: 'start' });
    }
  }, [open, targetId]);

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

  // A connected service with cards is also projected into packs. Manage it once,
  // keeping its service controls and card placement on the same row.
  const pluginPacks = new Map(packs.filter(p => p.source === 'plugin').map(p => [p.manifest.id, p]));
  const nativePacks = packs.filter(p => p.source !== 'plugin');
  const enabledSet = new Set(layout.enabledPacks);
  const enabledCount = nativePacks.filter(p => enabledSet.has(p.manifest.id)).length
    + plugins.filter(plugin => plugin.enabled).length;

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

  const renderCardSettings = (pack: ResolvedPack) => (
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
  );

  return (
    <div
      className="cz-backdrop rail-popup"
      role="dialog"
      aria-modal="true"
      aria-label="板块管理"
      onClick={onClose}
    >
      <aside className="cz-drawer" onClick={(e) => e.stopPropagation()}>
        <SheetHandle onClose={onClose} />
        <div className="cz-panel-header">
          <div>
            <div className="cz-section-mini-label">
              已开启 <span className="cz-mono-num">{enabledCount}</span> /{' '}
              <span className="cz-mono-num">{nativePacks.length + plugins.length}</span> 个板块
            </div>
            <h2 className="cz-cabin-title">板块管理</h2>
            <p className="bento-card-subtitle">
              选择要显示的板块和首页卡片，至少保留一个板块。{isCleanStart && '新开启的板块默认空白起步。'}
            </p>
            <PackCreationActions
              formOpen={formOpen}
              onToggleForm={() => {
                if (bodyRef.current) bodyRef.current.scrollTop = 0;
                setFormOpen(!formOpen);
              }}
            />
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

        <div className="cz-panel-body" ref={bodyRef}>
          <PluginManagerPanel
            plugins={plugins}
            formOpen={formOpen}
            onCloseForm={() => setFormOpen(false)}
            lastEnabledPackId={layout.enabledPacks.length === 1 ? layout.enabledPacks[0] : undefined}
            renderCardSettings={(id) => {
              const pack = pluginPacks.get(id);
              return pack && enabledSet.has(id) ? renderCardSettings(pack) : null;
            }}
            onRefreshWorkbench={() => onRefreshWorkbench?.()}
            onOpenPluginWorkspace={onOpenPluginWorkspace && ((id) => {
              onClose();
              onOpenPluginWorkspace(id);
            })}
          >
            {nativePacks.map((pack) => {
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

              const mark = (
                <PackMark
                  id={pack.manifest.id}
                  icon={pack.manifest.icon}
                  iconAsset={effectiveIconAsset}
                  name={packTitle}
                  description={pack.manifest.description}
                  category={pack.manifest.category}
                  cacheBuster={uploaded?.version}
                />
              );

              return (
                <section
                  key={pack.manifest.id}
                  id={`pack-settings-${pack.manifest.id}`}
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
                        {isCustomPack ? (
                          <>
                            <input
                              ref={(el) => {
                                fileInputRefs.current[pack.manifest.id] = el;
                              }}
                              type="file"
                              accept="image/webp,image/png,image/jpeg"
                              hidden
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
                              className="bento-card-icon-badge cz-pack-upload-btn"
                              aria-label={`更换${packTitle}图标`}
                              title="更换图标（WebP、PNG 或 JPG，最大 2 MB）"
                              disabled={isUploading}
                              onClick={() => fileInputRefs.current[pack.manifest.id]?.click()}
                            >
                              {isUploading ? <Loader2 size={14} className="cz-spin" /> : mark}
                            </button>
                          </>
                        ) : (
                          <span className="bento-card-icon-badge" aria-hidden="true">{mark}</span>
                        )}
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

                  {isEnabled && renderCardSettings(pack)}
                </section>
              );
            })}
          </PluginManagerPanel>
        </div>
      </aside>
    </div>
  );
};
