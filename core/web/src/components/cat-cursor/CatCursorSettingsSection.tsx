import React from 'react';
import {
  Cat,
  Fish,
  Heart,
  Keyboard,
  MousePointer2,
  Sparkles,
  Volume2,
  VolumeX
} from 'lucide-react';
import type {
  CatCursorCoat,
  CatCursorPointerMode,
  CatCursorPreferences,
  CatCursorPreferencesPatch
} from '../../../../schema/weather.js';
import { CAT_COAT_SPECS, type CatCoatSpec } from './catTypes.js';
import { emitCatSynergy } from './catSynergy.js';
import '../../styles/cat-cursor.css';

export interface CatCursorSettingsSectionProps {
  preferences: CatCursorPreferences;
  saving?: boolean;
  compact?: boolean;
  onChange: (patch: CatCursorPreferencesPatch) => Promise<void> | void;
}

const POINTER_MODE_OPTIONS: ReadonlyArray<{
  value: CatCursorPointerMode;
  label: string;
}> = [
  { value: 'off', label: '保持原光标' },
  { value: 'dot', label: '经典圆点' },
  { value: 'laser', label: '红色激光笔' }
];

const CoatMiniAvatar: React.FC<{ coat: CatCoatSpec }> = ({ coat }) => {
  const leftEar =
    coat.id === 'calico'
      ? coat.furSecondary
      : coat.id === 'ragdoll' ||
          coat.id === 'siamese' ||
          coat.id === 'golden-shaded' ||
          coat.id === 'silver-shaded' ||
          coat.id === 'abyssinian'
        ? coat.furDark
        : coat.fur;
  const rightEar =
    coat.id === 'calico'
      ? coat.furDark
      : coat.id === 'ragdoll' ||
          coat.id === 'siamese' ||
          coat.id === 'golden-shaded' ||
          coat.id === 'silver-shaded' ||
          coat.id === 'abyssinian'
        ? coat.furDark
        : coat.fur;

  return (
    <span
      className="cz-cat-coat-badge"
      style={{ background: coat.swatchBg }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 36 34" width="30" height="28">
        {/* Die-cut sticker halo */}
        <path
          d="M7 15 L5 5 L14 10 Q18 9 22 10 L31 5 L29 15 Q32 21 28 27 Q18 32 8 27 Q4 21 7 15 Z"
          fill={coat.sticker}
          stroke={coat.sticker}
          strokeWidth="3.2"
          strokeLinejoin="round"
        />
        {/* Ears */}
        <path d="M7.5 15 L6 6.2 L14.5 10.6 Z" fill={leftEar} />
        <path d="M28.5 15 L30 6.2 L21.5 10.6 Z" fill={rightEar} />
        {/* Head base */}
        <ellipse cx="18" cy="19.5" rx="11.5" ry="9.8" fill={coat.fur} />
        {/* Special pattern hints */}
        {coat.id === 'calico' && (
          <>
            <path d="M7 18 Q10 10 16 11 Q13 18 11 22 Z" fill={coat.furSecondary} />
            <path d="M29 18 Q26 10 20 11 Q23 18 25 22 Z" fill={coat.furDark} />
          </>
        )}
        {coat.id === 'ragdoll' && (
          <>
            <ellipse cx="18" cy="16.5" rx="10.5" ry="6.2" fill={coat.furDark} />
            <path d="M18 16 L12 28 L24 28 Z" fill={coat.fur} />
          </>
        )}
        {coat.id === 'siamese' && (
          <ellipse cx="18" cy="20" rx="8.2" ry="5.6" fill={coat.furDark} opacity="0.88" />
        )}
        {coat.id === 'tuxedo' && (
          <ellipse cx="18" cy="27.5" rx="4.6" ry="2.2" fill={coat.furSecondary} />
        )}
        {(coat.id === 'golden-shaded' || coat.id === 'silver-shaded') && (
          <ellipse cx="18" cy="13" rx="9.5" ry="4.5" fill={coat.furSecondary} opacity="0.72" />
        )}
        {coat.stripe && (
          <g stroke={coat.stripe} strokeWidth="1.4" strokeLinecap="round">
            <line x1="15" y1="11.5" x2="15.5" y2="14.5" />
            <line x1="18" y1="11" x2="18" y2="14.8" />
            <line x1="21" y1="11.5" x2="20.5" y2="14.5" />
          </g>
        )}
        {/* Iconic round eyes */}
        {coat.hollowEye ? (
          <>
            <circle cx="13.8" cy="20" r="2.7" fill={coat.eyePupil} stroke={coat.eyeRing} strokeWidth="1.3" />
            <circle cx="22.2" cy="20" r="2.7" fill={coat.eyePupil} stroke={coat.eyeRing} strokeWidth="1.3" />
          </>
        ) : (
          <>
            <circle cx="13.8" cy="20" r="2.9" fill={coat.eyeRing} />
            <circle cx="13.8" cy="20" r="1.8" fill={coat.eyePupil} />
            <circle cx="22.2" cy="20" r="2.9" fill={coat.eyeRing} />
            <circle cx="22.2" cy="20" r="1.8" fill={coat.eyePupil} />
          </>
        )}
      </svg>
    </span>
  );
};

export const CatCursorSettingsSection: React.FC<CatCursorSettingsSectionProps> = ({
  preferences,
  saving = false,
  compact = false,
  onChange
}) => {
  const handleSelectCoat = (coat: CatCursorCoat, coatName: string) => {
    void onChange({ coat });
    if (preferences.enabled) {
      emitCatSynergy({ type: 'coat-changed', coatName });
    }
  };

  const scalePercent = Math.round(preferences.scale * 100);
  const volumePercent = Math.round(preferences.soundVolume * 100);

  return (
    <div
      className={`cz-cat-settings${compact ? ' is-compact' : ''}`}
      data-testid="cat-cursor-settings"
    >
      <div className="cz-cat-settings-head">
        <div className="cz-cat-settings-title-wrap">
          <h3 className="cz-cat-settings-title">
            <Cat size={17} aria-hidden="true" />
            <span>桌面猫鼠标</span>
          </h3>
          <p className="cz-cat-settings-sub">
            2.5D 贴纸矢量猫咪伴侣 · 跟随光标、点击拍爪、滚轮翻滚毛球（移动端自动隐藏）
          </p>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={preferences.enabled}
          aria-label="开启或关闭桌面猫鼠标"
          className={`cz-cat-master-switch${preferences.enabled ? ' is-on' : ''}`}
          disabled={saving}
          onClick={() => void onChange({ enabled: !preferences.enabled })}
        >
          <span className="cz-cat-switch-track" aria-hidden="true">
            <span className="cz-cat-switch-thumb" />
          </span>
          <span>{preferences.enabled ? '已开启' : '已关闭'}</span>
        </button>
      </div>

      {preferences.enabled && (
        <>
          <div className="cz-cat-quick-bar">
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => emitCatSynergy({ type: 'pet-now' })}
            >
              <Heart size={13} aria-hidden="true" />
              <span>摸摸头</span>
            </button>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => emitCatSynergy({ type: 'drop-treat' })}
            >
              <Fish size={13} aria-hidden="true" />
              <span>喂小鱼干</span>
            </button>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => emitCatSynergy({ type: 'test-meow', text: '喵呜~' })}
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>喵一声</span>
            </button>
            <span className="cz-cat-play-hint">
              滚轮变毛球 · 轻揉撸猫 · 双击空白处喂鱼 · Alt+拖猫可抛扔
            </span>
          </div>

          <div className="cz-cat-block">
            <span className="cz-cat-block-label">毛色外观（12 款）</span>
            <div className="cz-cat-coat-grid" role="radiogroup" aria-label="选择猫咪毛色">
              {CAT_COAT_SPECS.map((coat) => {
                const selected = preferences.coat === coat.id;
                return (
                  <button
                    key={coat.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`cz-cat-coat-chip${selected ? ' is-selected' : ''}`}
                    onClick={() => handleSelectCoat(coat.id, coat.name)}
                  >
                    <CoatMiniAvatar coat={coat} />
                    <span className="cz-cat-coat-name">{coat.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="cz-cat-controls-grid">
            <div className="cz-cat-control-card">
              <div className="cz-cat-control-top">
                <label htmlFor={compact ? 'cz-cat-scale-modal' : 'cz-cat-scale-settings'}>
                  猫咪尺寸
                </label>
                <span className="cz-mono-num">{scalePercent}%</span>
              </div>
              <input
                id={compact ? 'cz-cat-scale-modal' : 'cz-cat-scale-settings'}
                type="range"
                min={60}
                max={160}
                step={5}
                value={scalePercent}
                className="cz-cat-range"
                onChange={(e) => {
                  const val = Number(e.target.value) / 100;
                  void onChange({ scale: Number(val.toFixed(2)) });
                }}
              />
            </div>

            <div className="cz-cat-control-card">
              <div className="cz-cat-control-top">
                <span>
                  <MousePointer2 size={13} aria-hidden="true" /> 目标光标样式
                </span>
              </div>
              <div className="cz-cat-segment" role="radiogroup" aria-label="选择目标光标样式">
                {POINTER_MODE_OPTIONS.map((opt) => {
                  const active = preferences.pointerMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`cz-cat-seg-btn${active ? ' is-active' : ''}`}
                      onClick={() => void onChange({ pointerMode: opt.value })}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="cz-cat-toggles-list">
            <label className="cz-cat-toggle-row">
              <span className="cz-cat-toggle-copy">
                <strong>
                  <Keyboard size={14} aria-hidden="true" /> 打字自动打盹并避让输入框
                </strong>
                <small>编辑待办、笔记或跟贾维斯对话时自动挪到一旁睡觉，不遮挡文字</small>
              </span>
              <input
                type="checkbox"
                checked={preferences.napWhileTyping}
                onChange={(e) => void onChange({ napWhileTyping: e.target.checked })}
              />
            </label>

            <label className="cz-cat-toggle-row">
              <span className="cz-cat-toggle-copy">
                <strong>
                  <Fish size={14} aria-hidden="true" /> 摸猫呼噜 / 抓起抛扔 / 双击喂小鱼干
                </strong>
                <small>在空白处双击可扔小鱼干，在猫身上轻揉撸猫，按住猫身或 Alt+拖拽可抛扔</small>
              </span>
              <input
                type="checkbox"
                checked={preferences.interactivePlay}
                onChange={(e) => void onChange({ interactivePlay: e.target.checked })}
              />
            </label>

            <label className="cz-cat-toggle-row">
              <span className="cz-cat-toggle-copy">
                <strong>
                  <Sparkles size={14} aria-hidden="true" /> 工作台联动气泡
                </strong>
                <small>勾选完成待办或贾维斯回复到达时，小猫会跳起来冒气泡庆祝提醒</small>
              </span>
              <input
                type="checkbox"
                checked={preferences.synergyBubbles}
                onChange={(e) => void onChange({ synergyBubbles: e.target.checked })}
              />
            </label>

            <div className="cz-cat-sound-box">
              <label className="cz-cat-toggle-row">
                <span className="cz-cat-toggle-copy">
                  <strong>
                    {preferences.soundEnabled ? (
                      <Volume2 size={14} aria-hidden="true" />
                    ) : (
                      <VolumeX size={14} aria-hidden="true" />
                    )}{' '}
                    离线猫咪音效（默认静音）
                  </strong>
                  <small>本地内置 14 段轻柔猫声，按毛色自动匹配专属音高，无需联网</small>
                </span>
                <input
                  type="checkbox"
                  checked={preferences.soundEnabled}
                  onChange={(e) => void onChange({ soundEnabled: e.target.checked })}
                />
              </label>

              {preferences.soundEnabled && (
                <div className="cz-cat-volume-row">
                  <label htmlFor={compact ? 'cz-cat-vol-modal' : 'cz-cat-vol-settings'}>
                    音量
                  </label>
                  <input
                    id={compact ? 'cz-cat-vol-modal' : 'cz-cat-vol-settings'}
                    type="range"
                    min={10}
                    max={100}
                    step={5}
                    value={volumePercent}
                    className="cz-cat-range"
                    onChange={(e) => {
                      const val = Number(e.target.value) / 100;
                      void onChange({ soundVolume: Number(val.toFixed(2)) });
                    }}
                  />
                  <span className="cz-mono-num">{volumePercent}%</span>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
