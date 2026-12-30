import React, { useEffect, useMemo, useState } from 'react';
import type { AccentToken } from '../../../schema/ids.js';
import type { BentoCardPlacement } from '../../../schema/layout.js';
import {
  CURATED_PACK_ICONS,
  FALLBACK_PACK_ICON_ID,
  type PackIconId
} from '../../../schema/pack-icons.js';
import type { Profile } from '../../../schema/profile.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import type {
  CustomPackCreatePayload,
  LayoutPatchPayload
} from '../hooks/useWorkbench.js';
import {
  CORE_RHYTHM_OPTIONS,
  NICHE_HOBBY_OPTIONS,
  OFFICIAL_HOBBY_OPTIONS,
  type HobbyOption,
  buildUserCustomHobbyBlueprint
} from './hobbyPresets.js';
import { PackMark } from './PackMark.js';

export interface HobbyOnboardingModalProps {
  open: boolean;
  isFirstVisit?: boolean;
  isCleanStart?: boolean;
  profile: Profile;
  enabledPacks: string[];
  allPacks: ResolvedPack[];
  onClose: () => void;
  onCreateCustomPack: (payload: CustomPackCreatePayload) => Promise<void>;
  onApplyLayout: (patch: LayoutPatchPayload) => Promise<void>;
}

const CUSTOM_ACCENTS: AccentToken[] = ['coral', 'sage', 'amber', 'indigo', 'plum', 'teal'];

interface DraftCustomHobby {
  tempId: string;
  name: string;
  icon: PackIconId;
  accent: AccentToken;
  packId: string;
}

export const HobbyOnboardingModal: React.FC<HobbyOnboardingModalProps> = ({
  open,
  isFirstVisit = false,
  isCleanStart: _isCleanStart = false,
  profile,
  enabledPacks,
  allPacks,
  onClose,
  onCreateCustomPack,
  onApplyLayout
}) => {
  const [selectedCoreIds, setSelectedCoreIds] = useState<string[]>(['core-focus', 'core-inbox']);
  const [selectedOfficialIds, setSelectedOfficialIds] = useState<string[]>([]);
  const [selectedNicheIds, setSelectedNicheIds] = useState<string[]>([]);
  const [customHobbies, setCustomHobbies] = useState<DraftCustomHobby[]>([]);
  const [customNameInput, setCustomNameInput] = useState('');
  const [customIcon, setCustomIcon] = useState<PackIconId>(FALLBACK_PACK_ICON_ID);
  const [includeStarterExamples, setIncludeStarterExamples] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const knownModalPackIds = useMemo(
    () =>
      new Set([
        ...CORE_RHYTHM_OPTIONS.map((c) => c.packId),
        ...OFFICIAL_HOBBY_OPTIONS.map((h) => h.packId),
        ...NICHE_HOBBY_OPTIONS.map((h) => h.packId)
      ]),
    []
  );

  // Preserve any other enabled custom/installed packs so saving hobbies never wipes them
  const preservedExternalPackIds = useMemo(
    () => enabledPacks.filter((id) => !knownModalPackIds.has(id)),
    [enabledPacks, knownModalPackIds]
  );

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setIncludeStarterExamples(false);

    const enabledSet = new Set(enabledPacks);
    const activeCore = CORE_RHYTHM_OPTIONS.map((c) => c.packId).filter((id) =>
      enabledSet.has(id)
    );
    setSelectedCoreIds(activeCore.length > 0 ? activeCore : ['core-focus', 'core-inbox']);

    const activeOfficial = OFFICIAL_HOBBY_OPTIONS.map((h) => h.packId).filter((id) =>
      enabledSet.has(id)
    );
    setSelectedOfficialIds(activeOfficial);

    const activeNiche = NICHE_HOBBY_OPTIONS.map((h) => h.packId).filter((id) =>
      enabledSet.has(id)
    );
    setSelectedNicheIds(activeNiche);
    setCustomHobbies([]);
    setCustomNameInput('');
  }, [open, enabledPacks]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, saving, onClose]);

  const existingPackMap = useMemo(
    () => new Map(allPacks.map((p) => [p.manifest.id, p])),
    [allPacks]
  );

  const toggleItem = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    id: string
  ) => {
    setter((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleAddCustomHobby = () => {
    const trimmed = customNameInput.trim();
    if (!trimmed) return;
    const accent = CUSTOM_ACCENTS[customHobbies.length % CUSTOM_ACCENTS.length];
    const previewBlueprint = buildUserCustomHobbyBlueprint(trimmed, customIcon, accent);
    setCustomHobbies((prev) => [
      ...prev,
      {
        tempId: `${previewBlueprint.id}-${Date.now()}`,
        name: trimmed,
        icon: previewBlueprint.icon as PackIconId,
        accent,
        packId: previewBlueprint.id
      }
    ]);
    setCustomNameInput('');
  };

  const totalSelectedHobbies =
    selectedOfficialIds.length + selectedNicheIds.length + customHobbies.length;
  const totalSelectedPacks =
    selectedCoreIds.length + totalSelectedHobbies + preservedExternalPackIds.length;

  const estimatedCards = useMemo(() => {
    let count = 0;
    for (const packId of [...selectedCoreIds, ...selectedOfficialIds, ...preservedExternalPackIds]) {
      const existing = existingPackMap.get(packId);
      if (existing) {
        const featured = existing.cards.filter((c) => c.homeFeatured).length;
        count += Math.max(1, featured);
      } else {
        count += 1;
      }
    }
    count += selectedNicheIds.length + customHobbies.length;
    return count;
  }, [
    selectedCoreIds,
    selectedOfficialIds,
    preservedExternalPackIds,
    selectedNicheIds,
    customHobbies,
    existingPackMap
  ]);

  if (!open) return null;

  const handleGenerateBoard = async () => {
    if (totalSelectedPacks === 0 || saving) return;
    setSaving(true);
    setErrorMsg(null);

    try {
      const newlyCreatedPacks: CustomPackCreatePayload[] = [];
      const blueprintOpts = { includeStarterExamples };

      // 1. Ensure selected niche hobby packs exist on disk
      for (const nichePackId of selectedNicheIds) {
        if (!existingPackMap.has(nichePackId)) {
          const preset = NICHE_HOBBY_OPTIONS.find((h) => h.packId === nichePackId);
          if (preset?.customBlueprint) {
            const payload = preset.customBlueprint(blueprintOpts);
            await onCreateCustomPack(payload);
            newlyCreatedPacks.push(payload);
          }
        }
      }

      // 2. Create user-typed custom hobbies
      for (const custom of customHobbies) {
        if (!existingPackMap.has(custom.packId)) {
          const payload = buildUserCustomHobbyBlueprint(
            custom.name,
            custom.icon,
            custom.accent,
            blueprintOpts
          );
          await onCreateCustomPack(payload);
          newlyCreatedPacks.push(payload);
        }
      }

      // 3. Build merged enabledPacks & ordered bentoCards grid placements
      const nextEnabledPacks = Array.from(
        new Set([
          ...selectedCoreIds,
          ...preservedExternalPackIds,
          ...selectedOfficialIds,
          ...selectedNicheIds,
          ...customHobbies.map((c) => c.packId)
        ])
      );

      const newPackMap = new Map(newlyCreatedPacks.map((p) => [p.id, p]));
      const nextBentoCards: BentoCardPlacement[] = [];
      let order = 0;

      for (const packId of nextEnabledPacks) {
        const existing = existingPackMap.get(packId);
        if (existing) {
          const sourceCards =
            existing.cards.length > 0 ? existing.cards : existing.manifest.cards;
          const featuredCards = sourceCards.filter((c) => c.homeFeatured);
          const toPlace = featuredCards.length > 0 ? featuredCards : sourceCards.slice(0, 1);
          for (const card of toPlace) {
            nextBentoCards.push({
              packId,
              cardId: card.id,
              size: card.defaultSize || '1x1',
              order: order++,
              hidden: false
            });
          }
        } else {
          const created = newPackMap.get(packId);
          if (created) {
            const featuredCards = created.cards.filter((c) => c.homeFeatured !== false);
            const toPlace = featuredCards.length > 0 ? featuredCards : created.cards.slice(0, 1);
            for (const card of toPlace) {
              nextBentoCards.push({
                packId,
                cardId: card.id,
                size: card.defaultSize ?? '1x1',
                order: order++,
                hidden: false
              });
            }
          }
        }
      }

      // Build clean lifeTags from chosen hobbies
      const selectedHobbyObjects: HobbyOption[] = [
        ...OFFICIAL_HOBBY_OPTIONS.filter((h) => selectedOfficialIds.includes(h.packId)),
        ...NICHE_HOBBY_OPTIONS.filter((h) => selectedNicheIds.includes(h.packId))
      ];
      const nextLifeTags = Array.from(
        new Set([
          ...selectedHobbyObjects.map((h) => h.lifeTag),
          ...customHobbies.map((c) => c.name.slice(0, 12))
        ])
      ).slice(0, 8);

      const hasPets = selectedOfficialIds.includes('pack-pet');
      const existingHasPets = Boolean(profile.crossPackConstraints?.hasPets);

      await onApplyLayout({
        enabledPacks: nextEnabledPacks,
        bentoCards: nextBentoCards,
        seedMode: includeStarterExamples ? 'defaults' : 'empty',
        profilePatch: {
          lifeTags: nextLifeTags,
          crossPackConstraints: { hasPets: hasPets || existingHasPets }
        }
      });

      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="cz-backdrop is-center rail-popup"
      role="dialog"
      aria-modal="true"
      aria-label="个人爱好与专属看板定制"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div className="cz-hobby-modal" onClick={(e) => e.stopPropagation()}>
        <div className="cz-hobby-modal-head">
          <div>
            <div className="cz-section-mini-label">
              {isFirstVisit ? 'WELCOME TO C-ZERO · 首次桌台开箱' : 'PERSONALIZATION · 爱好定制'}
            </div>
            <h2 className="cz-hobby-modal-title">挑选你的热爱，配置专属器物看板</h2>
            <p className="bento-card-subtitle">
              勾选你关注的生活与小众兴趣，系统将自动组合对应器物看板；生成后所有看板都支持在网格中自由拖拽换位。
            </p>
          </div>
          <button
            type="button"
            className="cz-btn cz-btn-ghost"
            disabled={saving}
            onClick={onClose}
          >
            {isFirstVisit ? '先逛逛' : '取消'}
          </button>
        </div>

        <div className="cz-hobby-modal-body">
          {errorMsg && (
            <div className="cz-card-error" role="alert">
              {errorMsg}
            </div>
          )}

          {/* Section 1: Official Life Hobbies (hidden when core-only slim mode is active) */}
          {OFFICIAL_HOBBY_OPTIONS.length > 0 && (
          <section className="cz-hobby-section">
            <div className="cz-hobby-section-head">
              <h3>生活场景热爱</h3>
              <span className="cz-muted-text">独立板块数据 · MCP 统一可读</span>
            </div>
            <div className="cz-hobby-grid">
              {OFFICIAL_HOBBY_OPTIONS.map((hobby) => {
                const selected = selectedOfficialIds.includes(hobby.packId);
                return (
                  <button
                    key={hobby.id}
                    type="button"
                    aria-pressed={selected}
                    className={`cz-hobby-card${selected ? ' is-selected' : ''}`}
                    style={
                      {
                        '--cz-card-accent': `var(--cz-pack-${hobby.accent})`
                      } as React.CSSProperties
                    }
                    onClick={() =>
                      toggleItem(setSelectedOfficialIds, hobby.packId)
                    }
                  >
                    <div className="cz-hobby-card-top">
                      <span className="cz-hobby-icon" aria-hidden="true">
                        <PackMark id={hobby.packId} icon={hobby.icon} name={hobby.label} />
                      </span>
                      <span className="cz-hobby-check" aria-hidden="true">
                        {selected ? '✓' : '+'}
                      </span>
                    </div>
                    <strong className="cz-hobby-label">{hobby.label}</strong>
                    <span className="cz-hobby-tagline">{hobby.tagline}</span>
                    <div className="cz-hobby-boards">
                      {hobby.previewBoards.map((b) => (
                        <span key={b} className="cz-hobby-board-chip">
                          {b}
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
          )}

          {/* Section 2: Niche Hobbies + Custom Input */}
          <section className="cz-hobby-section">
            <div className="cz-hobby-section-head">
              <h3>小众兴趣器物</h3>
              <span className="cz-muted-text">选中即刻自动生成专属空白看板，写入你的私有空间，打开即可直接填写</span>
            </div>
            <div className="cz-hobby-grid">
              {NICHE_HOBBY_OPTIONS.map((hobby) => {
                const selected = selectedNicheIds.includes(hobby.packId);
                return (
                  <button
                    key={hobby.id}
                    type="button"
                    aria-pressed={selected}
                    className={`cz-hobby-card${selected ? ' is-selected' : ''}`}
                    style={
                      {
                        '--cz-card-accent': `var(--cz-pack-${hobby.accent})`
                      } as React.CSSProperties
                    }
                    onClick={() =>
                      toggleItem(setSelectedNicheIds, hobby.packId)
                    }
                  >
                    <div className="cz-hobby-card-top">
                      <span className="cz-hobby-icon" aria-hidden="true">
                        <PackMark
                          id={hobby.packId}
                          icon={hobby.icon}
                          name={hobby.label}
                          category="custom"
                        />
                      </span>
                      <span className="cz-hobby-check" aria-hidden="true">
                        {selected ? '✓' : '+'}
                      </span>
                    </div>
                    <strong className="cz-hobby-label">{hobby.label}</strong>
                    <span className="cz-hobby-tagline">{hobby.tagline}</span>
                    <div className="cz-hobby-boards">
                      {hobby.previewBoards.map((b) => (
                        <span key={b} className="cz-hobby-board-chip">
                          {b}
                        </span>
                      ))}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Freeform Custom Hobby Creator */}
            <div className="cz-custom-hobby-adder">
              <div className="cz-custom-icon-picker" role="group" aria-label="选择爱好图标">
                {CURATED_PACK_ICONS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-label={item.label}
                    aria-pressed={customIcon === item.id}
                    title={`${item.label} · ${item.domains.slice(0, 2).join(' / ')}`}
                    className={`cz-icon-pick-btn${customIcon === item.id ? ' is-active' : ''}`}
                    onClick={() => setCustomIcon(item.id)}
                  >
                    <PackMark id={`preview-${item.id}`} icon={item.id} size="sm" />
                  </button>
                ))}
              </div>
              <div className="cz-custom-hobby-input-row">
                <input
                  type="text"
                  className="cz-search-input cz-custom-hobby-input"
                  placeholder="没有你的爱好？输入任意小众热爱（如：台钓、烘焙、骑行、拼乐高）..."
                  value={customNameInput}
                  maxLength={24}
                  onChange={(e) => setCustomNameInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCustomHobby();
                    }
                  }}
                />
                <button
                  type="button"
                  className="cz-btn"
                  disabled={!customNameInput.trim()}
                  onClick={handleAddCustomHobby}
                >
                  ＋ 加入爱好
                </button>
              </div>

              {customHobbies.length > 0 && (
                <div className="cz-custom-hobby-chips">
                  {customHobbies.map((item) => (
                    <span
                      key={item.tempId}
                      className="cz-custom-hobby-chip"
                      style={
                        {
                          '--cz-card-accent': `var(--cz-pack-${item.accent})`
                        } as React.CSSProperties
                      }
                    >
                      <PackMark
                        id={item.packId}
                        icon={item.icon}
                        name={item.name}
                        category="custom"
                        size="sm"
                      />
                      <strong>{item.name}</strong>
                      <button
                        type="button"
                        aria-label={`移除 ${item.name}`}
                        onClick={() =>
                          setCustomHobbies((prev) =>
                            prev.filter((x) => x.tempId !== item.tempId)
                          )
                        }
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Section 3: Core Rhythm + Starter Seed Option */}
          <section className="cz-hobby-section cz-hobby-meta-grid">
            <div className="cz-hobby-meta-box">
              <div className="cz-section-mini-label">基础节奏底座</div>
              <div className="cz-core-toggle-row">
                {CORE_RHYTHM_OPTIONS.map((core) => {
                  const active = selectedCoreIds.includes(core.packId);
                  return (
                    <button
                      key={core.packId}
                      type="button"
                      aria-pressed={active}
                      className={`cz-core-chip${active ? ' is-active' : ''}`}
                      onClick={() =>
                        toggleItem(setSelectedCoreIds, core.packId)
                      }
                    >
                      <PackMark id={core.packId} icon={core.icon} size="sm" />
                      <span>{core.label}</span>
                    </button>
                  );
                })}
              </div>

              <label className="cz-hobby-seed-toggle">
                <input
                  type="checkbox"
                  checked={includeStarterExamples}
                  onChange={(e) => setIncludeStarterExamples(e.target.checked)}
                />
                <span>顺便填入几条入门示例（默认以空白卡片开始，不混入虚构内容）</span>
              </label>
            </div>
          </section>
        </div>

        <div className="cz-hobby-modal-foot">
          <div className="cz-hobby-summary">
            已选 <strong className="cz-mono-num">{totalSelectedHobbies}</strong> 项热爱 · 共{' '}
            <strong className="cz-mono-num">{totalSelectedPacks}</strong> 个板块 · 预计生成{' '}
            <strong className="cz-mono-num">{estimatedCards}</strong> 张可拖拽网格看板
          </div>
          <button
            type="button"
            className="cz-btn is-primary cz-hobby-submit-btn"
            disabled={totalSelectedPacks === 0 || saving}
            onClick={() => void handleGenerateBoard()}
          >
            {saving ? '正在为你布置专属桌台...' : '生成我的专属看板 →'}
          </button>
        </div>
      </div>
    </div>
  );
};
