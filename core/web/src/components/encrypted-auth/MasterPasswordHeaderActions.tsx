import React, { useEffect, useRef, useState } from 'react';
import {
  Clock,
  KeyRound,
  Lock,
  MoreHorizontal,
  Wifi,
  WifiOff
} from 'lucide-react';
import { AUTO_LOCK_PRESETS } from './passwordStrength.js';

export interface MasterPasswordHeaderActionsProps {
  moduleName: string;
  isUnlocked: boolean;
  isLanAccess: boolean;
  allowLanAccess: boolean;
  hasStatus: boolean;
  isBlocked: boolean;
  autoLockMinutes: number;
  togglingLanPolicy: boolean;
  onLock: () => void;
  onChangeAutoLock: (minutes: number) => void;
  onToggleLanAccess: () => void;
  onOpenChangePassword: () => void;
  /** Optional module-specific toolbar actions rendered beside "锁定" when unlocked. */
  extraUnlockedActions?: React.ReactNode;
  /** Optional module-specific menu items rendered below "修改主密码" when unlocked. */
  renderExtraUnlockedMenuItems?: (closeMenu: () => void) => React.ReactNode;
}

export const MasterPasswordHeaderActions: React.FC<MasterPasswordHeaderActionsProps> = ({
  moduleName,
  isUnlocked,
  isLanAccess,
  allowLanAccess,
  hasStatus,
  isBlocked,
  autoLockMinutes,
  togglingLanPolicy,
  onLock,
  onChangeAutoLock,
  onToggleLanAccess,
  onOpenChangePassword,
  extraUnlockedActions,
  renderExtraUnlockedMenuItems
}) => {
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handlePointerDown = (evt: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(evt.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === 'Escape') {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [moreMenuOpen]);

  const showMoreMenuTrigger = isUnlocked || (!isLanAccess && hasStatus && !isBlocked);
  if (!isUnlocked && !showMoreMenuTrigger) {
    return null;
  }

  const closeMenu = () => setMoreMenuOpen(false);

  return (
    <div className="cz-cabin-head-actions cz-vault-head-actions">
      {isUnlocked && extraUnlockedActions}
      {isUnlocked && (
        <button
          type="button"
          className="cz-btn cz-btn-compact"
          onClick={() => {
            setMoreMenuOpen(false);
            onLock();
          }}
        >
          <Lock size={14} aria-hidden="true" />
          锁定
        </button>
      )}
      {showMoreMenuTrigger && (
        <div ref={moreMenuRef} className="cz-kb-popover-wrap">
          <button
            type="button"
            className={`cz-kb-icon-btn${moreMenuOpen ? ' is-open' : ''}`}
            aria-label={`更多${moduleName}操作`}
            aria-expanded={moreMenuOpen}
            aria-haspopup="menu"
            title="更多操作"
            onClick={() => setMoreMenuOpen((prev) => !prev)}
          >
            <MoreHorizontal size={16} aria-hidden="true" />
          </button>

          {moreMenuOpen && (
            <div
              className="cz-kb-popover-panel cz-vault-popover-panel"
              role="menu"
              aria-label={`${moduleName}更多操作`}
            >
              {isUnlocked && (
                <div className="cz-vault-menu-setting">
                  <span className="cz-vault-menu-setting-label">
                    <Clock size={14} aria-hidden="true" />
                    自动锁定
                  </span>
                  <select
                    aria-label="自动锁定时间"
                    className="cz-select cz-select-compact cz-vault-menu-select"
                    value={autoLockMinutes}
                    onChange={(e) => onChangeAutoLock(Number(e.target.value))}
                  >
                    {AUTO_LOCK_PRESETS.map((m) => (
                      <option key={m} value={m}>
                        {m} 分钟
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {!isLanAccess && hasStatus && (
                <button
                  type="button"
                  role="menuitem"
                  className="cz-kb-popover-item"
                  disabled={togglingLanPolicy}
                  onClick={() => {
                    closeMenu();
                    onToggleLanAccess();
                  }}
                >
                  {allowLanAccess ? (
                    <Wifi size={14} aria-hidden="true" />
                  ) : (
                    <WifiOff size={14} aria-hidden="true" />
                  )}
                  <span>局域网访问</span>
                  <span className={`cz-vault-menu-state${allowLanAccess ? ' is-on' : ''}`}>
                    {allowLanAccess ? '已开启' : '已关闭'}
                  </span>
                </button>
              )}

              {isUnlocked && (
                <>
                  <div className="cz-kb-popover-divider" />
                  <div className="cz-kb-popover-actions">
                    <button
                      type="button"
                      role="menuitem"
                      className="cz-kb-popover-item"
                      onClick={() => {
                        closeMenu();
                        onOpenChangePassword();
                      }}
                    >
                      <KeyRound size={14} aria-hidden="true" />
                      <span>修改主密码</span>
                    </button>
                  </div>
                  {renderExtraUnlockedMenuItems?.(closeMenu)}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
