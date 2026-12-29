import { SheetHandle } from './SheetHandle.js';
import { PackMark } from './PackMark.js';
import React, { useEffect } from 'react';
import type { BentoCardPlacement, CardSize, Layout } from '../../../schema/layout.js';
import type { CrossPackConstraints } from '../../../schema/profile.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import type { LayoutPatchPayload } from '../hooks/useWorkbench.js';

export interface PackManagerDrawerProps {
  open: boolean;
  layout: Layout;
  packs: ResolvedPack[];
  isCleanStart?: boolean;
  profileConstraints?: Partial<CrossPackConstraints>;
  onClose: () => void;
  onUpdateLayout: (patch: LayoutPatchPayload) => Promise<void>;
}

const SIZE_OPTIONS: CardSize[] = ['1x1', '2x1', '2x2'];

export const PackManagerDrawer: React.FC<PackManagerDrawerProps> = ({
  open,
  layout,
  packs,
  isCleanStart = false,
  profileConstraints,
  onClose,
  onUpdateLayout
}) => {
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
            </div>
            <h2 className="cz-cabin-title">板块管理</h2>
            <p className="bento-card-subtitle">
              {isCleanStart
                ? '选择要显示的板块和卡片，至少保留一个板块。新开启的板块默认空白起步，不会混入示例数据。'
                : '选择要显示的板块和卡片，至少保留一个板块。'}
            </p>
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
          {packs.map((pack) => {
            const isEnabled = enabledSet.has(pack.manifest.id);
            const isLastEnabled = isEnabled && layout.enabledPacks.length <= 1;
            const accentToken = pack.accentOverride ?? pack.manifest.accentToken;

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
                        <PackMark id={pack.manifest.id} />
                      </span>
                      <span className="bento-card-pack-name">
                        {pack.customTitle || pack.manifest.name}
                      </span>
                      <span className="cz-badge">{pack.manifest.category === 'core' ? '核心' : pack.manifest.category === 'custom' ? '自定义' : '生活'}</span>
                    </div>
                    <div className="cz-muted-text">{pack.manifest.description}</div>
                  </div>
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

                {isEnabled && (
                  <div className="cz-pack-cards-config">
                    {pack.cards.map((card) => {
                      const placement = getPlacement(pack.manifest.id, card.id);
                      const isVisibleOnHome = placement ? !placement.hidden :
                        !layout.bentoCards.some(c => c.packId === pack.manifest.id) &&
                        (card.homeFeatured || (!pack.cards.some(c=>c.homeFeatured) && card === pack.cards[0]));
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
          })}
        </div>
      </aside>
    </div>
  );
};
