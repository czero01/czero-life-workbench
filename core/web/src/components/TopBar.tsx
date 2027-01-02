import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell, BookOpen, Cable, Check, ChevronDown, CircleHelp, Command, LayoutGrid, Puzzle,
  Monitor, Moon, Palette, QrCode, Settings, ShieldCheck, Smartphone,
  Sparkles, Sun, UserRoundPen, X
} from 'lucide-react';
import { useTheme } from '../../../theme-runtime/index.js';
import type { ColorMode } from '../../../schema/layout.js';
import type { ChecklistPayload } from '../../../schema/molds.js';
import {
  isEncryptedLocalPlugin,
  isLocalLedgerPlugin,
  isLocalVaultPlugin,
  type ResolvedPlugin
} from '../../../schema/plugin.js';
import type { Profile } from '../../../schema/profile.js';
import type { ResolvedPack, ResolvedTheme } from '../../../schema/workbench.js';
import type { SpaceResetOptions, SpaceResetResponse } from '../hooks/useWorkbench.js';
import type { CabinId } from '../types/v2.js';
import { DeskWeather } from './DeskWeather.js';
import { useDeskWeather } from '../hooks/useDeskWeather.js';
import { DeskScene } from './DeskScene.js';
import { ExternalAgentConnection } from './ExternalAgentConnection.js';
import {
  FeishuSyncMiniBadge,
  type FeishuSyncBadgeSummary
} from './FeishuSyncPanel.js';
import { resolvePackIconComponent } from './PackMark.js';
import { WorkbenchSidebar } from './WorkbenchSidebar.js';

export interface TopBarProps {
  profile: Profile;
  workbenchVersion?: string;
  workbenchVersionDetail?: string | null;
  updateAvailable?: boolean;
  latestVersion?: string | null;
  mobile?: boolean;
  defaultWide?: boolean;
  isDemoFallback: boolean;
  liveConnected: boolean;
  packs?: ResolvedPack[];
  plugins?: ResolvedPlugin[];
  enabledPackIds?: string[];
  activeCabin?: CabinId;
  kbDocCount?: number;
  connectorsConfiguredCount?: number;
  vaultUnlocked?: boolean;
  attachedCount?: number;
  weatherTick?: number;
  deskPreferencesTick?: number;
  feishuSyncSummary?: FeishuSyncBadgeSummary | null;
  onOpenFeishuSync?: () => void;
  unreadNotificationsCount?: number;
  onOpenNotifications?: () => void;
  onChangeCabin?: (cabin: CabinId, source?: HTMLElement) => void;
  onSelectPack?: (packId: string, cardId?: string, source?: HTMLElement) => void;
  onSelectPlugin?: (pluginId: string, source?: HTMLElement) => void;
  onPluginContextMenu?: (pluginId: string, event: React.MouseEvent<HTMLElement>) => void;
  onOpenZeroBarrierOnboarding?: (step?: 1 | 2 | 3) => void;
  onOpenFirstRunTour?: () => void;
  onOpenJarvisChat?: () => void;
  onOpenLanQr: () => void;
  onOpenPackManager: () => void;
  onOpenEditNickname?: () => void;
  onOpenProfileAppearance?: () => void;
  onOpenCleanStart?: () => void;
}

const tabs = [
  { id: 'desk', label: '工作台', ariaLabel: '工作台', title: '工作台', icon: LayoutGrid },
  { id: 'knowledge', label: '知识库', ariaLabel: '知识库', title: '知识库', icon: BookOpen },
  { id: 'connectors', label: '数据源', ariaLabel: '连接器', title: '数据源（连接器）', icon: Cable }
] as const;

export const TopBar: React.FC<TopBarProps> = ({
  profile, workbenchVersion, workbenchVersionDetail = null, updateAvailable = false, latestVersion = null,
  mobile = false, defaultWide, isDemoFallback, liveConnected, packs = [], plugins = [], enabledPackIds = [],
  activeCabin = 'desk', kbDocCount, connectorsConfiguredCount, vaultUnlocked, attachedCount,
  weatherTick = 0, deskPreferencesTick = 0,
  feishuSyncSummary, onOpenFeishuSync,
  unreadNotificationsCount = 0, onOpenNotifications,
  onChangeCabin, onSelectPack, onSelectPlugin, onPluginContextMenu, onOpenZeroBarrierOnboarding, onOpenFirstRunTour,
  onOpenJarvisChat, onOpenLanQr, onOpenPackManager,
  onOpenEditNickname, onOpenProfileAppearance, onOpenCleanStart
}) => {
  const deskWeather = useDeskWeather(activeCabin === 'desk', weatherTick);
  const [now, setNow] = useState(() => new Date());
  const [menu, setMenu] = useState(false);
  const profileMenu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 10000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!menu) return;
    const outside = (e: PointerEvent) => {
      if (!profileMenu.current?.contains(e.target as Node)) setMenu(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setMenu(false);
      profileMenu.current?.querySelector('button')?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [menu]);

  const hour = now.getHours();
  const night = hour < 6 || hour >= 18;
  const rawGreeting = (profile.greeting ?? '').trim();
  const [rawSalutation, ...rest] = rawGreeting ? rawGreeting.split(/\s*·\s*/) : [''];
  const period = hour < 6 ? '夜深了' : hour < 11 ? '早安' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  const baseSalutation = rawSalutation.trim() || `${period}，${profile.nickname || '朋友'}`;
  const greeting = baseSalutation.replace(/^(早安|早上好|上午好|中午好|下午好|晚上好|晚安)(?=，)/, period);
  const restSubtitle = rest.map((s) => s.trim()).filter(Boolean).join(' · ');
  const insightCandidate = (profile.todayInsight ?? '').trim();
  const bioCandidate = (profile.bio ?? '').trim();
  const heroSubtitle =
    restSubtitle ||
    (insightCandidate && insightCandidate !== greeting ? insightCandidate : '') ||
    (bioCandidate && bioCandidate !== greeting ? bioCandidate : '') ||
    '直接在下方卡片记录待办与灵感，或在左侧接入数据源';
  const isLongGreeting = Array.from(greeting).length > 9;

  const pluginById = useMemo(
    () => new Map(plugins.map((p) => [p.id, p])),
    [plugins]
  );

  const enabledPacks = useMemo(() => {
    const byId = new Map(packs.map(pack => [pack.manifest.id, pack]));
    return enabledPackIds.flatMap(id => {
      const pack = byId.get(id);
      const matchedPlugin = pluginById.get(id);
      if (!pack) return [];
      if (matchedPlugin && (!matchedPlugin.enabled || matchedPlugin.effectiveNav !== 'pack')) {
        return [];
      }
      return [pack];
    });
  }, [packs, enabledPackIds, pluginById]);

  const primaryPlugins = useMemo(
    () => plugins.filter((p) => p.enabled && p.effectiveNav === 'primary'),
    [plugins]
  );

  const extraPackPlugins = useMemo(() => {
    const packIds = new Set(enabledPacks.map((p) => p.manifest.id));
    return plugins.filter(
      (p) => p.enabled && p.effectiveNav === 'pack' && !packIds.has(p.id)
    );
  }, [plugins, enabledPacks]);

  const navTabs = useMemo(() => {
    const coreEntries = tabs.map((t) => ({
      id: t.id as CabinId,
      label: t.label,
      ariaLabel: t.ariaLabel,
      title: t.title,
      icon: t.icon,
      plugin: null as ResolvedPlugin | null
    }));
    const pluginEntries = primaryPlugins.map((plugin) => ({
      id: `plugin:${plugin.id}` as CabinId,
      label: plugin.effectiveNavLabel,
      ariaLabel: plugin.effectiveNavLabel,
      title: isLocalVaultPlugin(plugin)
        ? '本地加密密钥库 · AI 物理隔离不可读'
        : isLocalLedgerPlugin(plugin)
          ? '本地加密记账本 · 与密钥库共用主密码'
          : `${plugin.manifest.name} · 板块工作区`,
      icon: resolvePackIconComponent({
        id: plugin.id,
        icon: plugin.manifest.icon,
        name: plugin.manifest.name,
        description: plugin.manifest.description
      }),
      plugin
    }));
    return [...coreEntries, ...pluginEntries];
  }, [primaryPlugins]);

  const todo = enabledPacks.find(p => p.manifest.id === 'core-focus')?.cards.find(c => c.id === 'today-top3');
  const items = (todo?.data as ChecklistPayload | null)?.groups?.flatMap(g=>g.items) ?? [];
  const done = items.filter(item=>item.checked).length;

  const chat = (
    <button className="ask-button" data-tour="jarvis" data-hint="问问贾维斯" data-detail="⌘ / Ctrl + K" type="button" onClick={onOpenJarvisChat} aria-label="打开贾维斯对话舱 (Cmd/Ctrl+K)">
      <Sparkles size={17} fill="currentColor" strokeWidth={1.6} />
      <span>问问贾维斯</span>
      {attachedCount ? <b>{attachedCount}</b> : <kbd><Command size={12} /> K</kbd>}
    </button>
  );

  const brand = (
    <button type="button" className="brand" onClick={() => onChangeCabin?.('desk')} aria-label="C-Zero LifeOS 首页">
      <img width="31" height="31" src="/mark.svg" alt="" />
      <strong>C-Zero</strong><span>LifeOS</span>
    </button>
  );
  const tabIndex = navTabs.findIndex(tab => tab.id === activeCabin);
  const navigation = (
    <nav className={mobile ? 'site-tabs' : 'rail-tabs'} role="tablist" aria-label="四大工作舱导航"
      aria-orientation={mobile ? 'horizontal' : 'vertical'}
      data-has-active={tabIndex >= 0 ? 'true' : 'false'}
      style={{ '--tab-index': Math.max(0, tabIndex), '--tab-count': navTabs.length } as React.CSSProperties}
      onKeyDown={event => {
        if (event.altKey || event.metaKey || event.ctrlKey || event.currentTarget.querySelector('[aria-describedby="tour-description"]')) return;
        const next = mobile ? 'ArrowRight' : 'ArrowDown';
        const prev = mobile ? 'ArrowLeft' : 'ArrowUp';
        const cur = tabIndex >= 0 ? tabIndex : 0;
        const index = event.key === next ? (cur + 1) % navTabs.length
          : event.key === prev ? (cur + navTabs.length - 1) % navTabs.length
          : event.key === 'Home' ? 0 : event.key === 'End' ? navTabs.length - 1 : -1;
        if (index < 0) return;
        event.preventDefault();
        event.currentTarget.querySelectorAll('button')[index]?.focus();
        onChangeCabin?.(navTabs[index].id);
      }}>
      {navTabs.map(({ id, label, ariaLabel, title, icon: Icon, plugin }) => {
        const count = id === 'knowledge' ? kbDocCount : id === 'connectors' ? connectorsConfiguredCount : undefined;
        const isVaultPlugin = Boolean(plugin && isLocalVaultPlugin(plugin));
        const isLedgerPlugin = Boolean(plugin && isLocalLedgerPlugin(plugin));
        const isEncryptedPlugin = Boolean(plugin && isEncryptedLocalPlugin(plugin));
        const detail =
          plugin
            ? isVaultPlugin
              ? vaultUnlocked
                ? '已解锁 · 本机隔离'
                : 'AI 隔离 · 本地加密'
              : isLedgerPlugin
                ? vaultUnlocked
                  ? '已解锁 · 本地加密账单'
                  : '本地加密 · 共用主密码'
                : plugin.effectiveWorkspace?.kind === 'builtin'
                  ? '核心工作区'
                  : plugin.effectiveWorkspace?.kind === 'local-bundle'
                    ? '本地扩展包'
                    : plugin.effectiveWorkspace?.kind === 'remote-url'
                      ? '外部服务'
                      : '独立板块舱'
            : count === undefined
              ? undefined
              : id === 'knowledge'
                ? count + ' 篇文档'
                : '已接入 ' + count + ' 个数据源';
        return (
          <button key={id} data-tour={plugin ? (isVaultPlugin ? 'vault' : undefined) : id} data-plugin-nav={plugin?.id} type="button" role="tab" aria-selected={activeCabin === id}
            tabIndex={activeCabin === id || (tabIndex < 0 && id === 'desk') ? 0 : -1} aria-label={ariaLabel} title={title} aria-description={detail}
            data-hint={label} data-detail={detail} onClick={event => onChangeCabin?.(id, event.currentTarget)}
            onContextMenu={
              plugin && onPluginContextMenu
                ? (event) => {
                    event.preventDefault();
                    onPluginContextMenu(plugin.id, event);
                  }
                : undefined
            }>
            <Icon size={18} strokeWidth={1.8} />
            <span>{mobile && plugin?.id === 'core-obsidian' && label === 'Obsidian 笔记' ? '笔记' : label}</span>
            {!mobile && count !== undefined && <small key={count}>{count}</small>}
            {!mobile && plugin && (
              <small>
                {isEncryptedPlugin && vaultUnlocked
                  ? '已解锁'
                  : plugin.effectiveWorkspace?.kind === 'builtin'
                    ? '核心'
                    : plugin.effectiveWorkspace?.kind === 'molds'
                      ? plugin.cardCount || '板块'
                      : '外部'}
              </small>
            )}
          </button>
        );
      })}
    </nav>
  );
  const status = liveConnected ? '本地在线' : '重新连接中';
  const normalizedVersion = workbenchVersion?.trim().replace(/^v/i, '') || '';
  const displayVersion = normalizedVersion ? `v${normalizedVersion}` : '';
  const normalizedLatestVersion = latestVersion?.trim().replace(/^v/i, '') || '';
  const hasNewerVersion = Boolean(
    updateAvailable &&
      normalizedLatestVersion &&
      normalizedLatestVersion !== normalizedVersion
  );
  const phone = (
    <button type="button" className="tool-icon" aria-label="手机扫码看" title="手机扫码看"
      data-hint="手机扫码看" onClick={onOpenLanQr}>
      {mobile ? <QrCode size={19} /> : <Smartphone size={18} strokeWidth={1.8} />}
    </button>
  );
  const bellButton = onOpenNotifications ? (
    <button
      type="button"
      className="tool-icon cz-ntf-bell-btn"
      aria-label={
        unreadNotificationsCount > 0
          ? `多端消息通知（${unreadNotificationsCount} 条新提醒）`
          : '多端消息通知'
      }
      title="多端消息通知"
      data-hint="消息通知"
      onClick={onOpenNotifications}
    >
      <Bell size={mobile ? 18 : 17} strokeWidth={1.8} />
      {unreadNotificationsCount > 0 && (
        <span className="cz-ntf-bell-dot" aria-hidden="true">
          {unreadNotificationsCount > 9 ? '9+' : unreadNotificationsCount}
        </span>
      )}
    </button>
  ) : null;
  const syncBadge = onOpenFeishuSync ? (
    <FeishuSyncMiniBadge
      summary={feishuSyncSummary ?? null}
      compact={mobile}
      onClick={onOpenFeishuSync}
    />
  ) : null;
  const tools = (
    <div className="bar-tools">
      {mobile && activeCabin === 'desk' && <span className="local-status" data-online={liveConnected}>{status}</span>}
      {activeCabin !== 'desk' && chat}
      {mobile && bellButton}
      {mobile && phone}
      {mobile && syncBadge}
      <div className="profile-menu" ref={profileMenu} onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenu(false);
      }}>
        <button type="button" className="profile-trigger" data-tour="profile" onClick={() => setMenu(!menu)}
          aria-expanded={menu} aria-label="个人菜单" data-hint={profile.nickname}
          data-detail={displayVersion ? `${status} · ${displayVersion}` : status}>
          <span className="profile-avatar">{Array.from(profile.nickname).at(-1) || 'C'}</span>
          {!mobile && <span className="rail-user">
            <strong>{profile.nickname}</strong>
            <small data-online={liveConnected}>
              <span>{status}</span>
              {displayVersion && (
                <span
                  className="rail-version cz-mono-num"
                  title={workbenchVersionDetail || `当前版本 ${displayVersion}`}
                >
                  {displayVersion}
                </span>
              )}
            </small>
          </span>}
          <ChevronDown size={14} />
        </button>
        {menu && <div className="menu-sheet" onClick={() => setMenu(false)}>
          <strong>{profile.nickname}</strong>
          {onOpenEditNickname && (
            <button type="button" onClick={onOpenEditNickname}><UserRoundPen />修改昵称</button>
          )}
          {onOpenProfileAppearance && (
            <button type="button" onClick={onOpenProfileAppearance}><Palette />主题外观</button>
          )}
          <button
            type="button"
            className={activeCabin === 'autopilot' ? 'is-active' : undefined}
            aria-current={activeCabin === 'autopilot' ? 'page' : undefined}
            onClick={() => onChangeCabin?.('autopilot')}
          >
            <Settings />设置
          </button>
          {onOpenZeroBarrierOnboarding && (
            <button type="button" onClick={() => onOpenZeroBarrierOnboarding(1)}>
              <Sparkles />AI 一键开箱
            </button>
          )}
          <button type="button" aria-haspopup="dialog" onClick={onOpenPackManager}><Puzzle />插件管理</button>
          <button type="button" onClick={onOpenFirstRunTour}><CircleHelp />新手引导</button>
          {displayVersion && (
            <div className="menu-sheet-version">
              <span>当前版本</span>
              <button
                type="button"
                className={`menu-version-chip${hasNewerVersion ? ' has-update' : ''}`}
                aria-label={
                  hasNewerVersion
                    ? `当前版本 ${displayVersion}，发现新版本 v${normalizedLatestVersion}，前往设置更新`
                    : `当前版本 ${displayVersion}，前往设置检查更新`
                }
                title={
                  hasNewerVersion
                    ? `发现新版本 v${normalizedLatestVersion}，点击前往设置更新`
                    : workbenchVersionDetail || '前往设置查看版本与更新'
                }
                onClick={() => onChangeCabin?.('autopilot')}
              >
                <code className="cz-mono-num">{displayVersion}</code>
                {hasNewerVersion && <span className="menu-version-dot" aria-hidden="true" />}
              </button>
            </div>
          )}
        </div>}
      </div>
    </div>
  );

  return <>
    {mobile ? (
      <header className="site-bar">
        <div className="bar-inner">{brand}{navigation}{tools}</div>
      </header>
    ) : (
      <WorkbenchSidebar brand={brand} tools={tools} packs={enabledPacks}
        defaultWide={defaultWide}
        deskPreferencesTick={deskPreferencesTick}
        shortcuts={<>
          {onOpenProfileAppearance && (
            <button type="button" className="tool-icon" aria-label="主题外观" title="主题外观"
              data-hint="主题外观" onClick={onOpenProfileAppearance}>
              <Palette size={18} strokeWidth={1.8} />
            </button>
          )}
          {bellButton}
          {phone}
          {syncBadge}
        </>}
        extraPackPlugins={extraPackPlugins}
        onSelectPack={onSelectPack}
        onSelectPlugin={onSelectPlugin}
        onPluginContextMenu={onPluginContextMenu}
        onOpenPackManager={onOpenPackManager}>
        {navigation}
      </WorkbenchSidebar>
    )}
    {isDemoFallback && (
      <div className="cz-demo-banner cz-demo-banner-row" role="status">
        <span>当前正在预览内置示例空间 my-space.example</span>
        {onOpenCleanStart && (
          <button
            type="button"
            className="cz-btn cz-btn-compact is-primary"
            onClick={onOpenCleanStart}
          >
            清空示例数据 · 从零开始
          </button>
        )}
      </div>
    )}
    {activeCabin==='desk' && <section className="desk-hero" aria-label="今日概览">
      <div className="hero-copy">
        <div className="hero-meta">
          <div className="hero-date">
            {night ? <Moon size={17} fill="currentColor" /> : <Sun size={19} fill="currentColor" />}
            <time>{now.toLocaleDateString('zh-CN',{month:'long',day:'numeric'})} {now.toLocaleDateString('zh-CN',{weekday:'long'})}</time>
            <i /> <time>{now.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})}</time>
          </div>
          <DeskWeather {...deskWeather} />
        </div>
        <h1 className={isLongGreeting ? 'is-long-greeting' : undefined}>
          {greeting}
          <svg className="rays" viewBox="0 0 36 36" aria-hidden="true">
            <path d="M5 14 9 3M13 20 26 10M17 29 31 27" fill="none" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round"/>
          </svg>
        </h1>
        <p>{heroSubtitle}</p>
        {!mobile && (
          <div className="hero-actions">
            {chat}
            <ExternalAgentConnection />
          </div>
        )}
      </div>
      <DeskScene sky={deskWeather.weather?.sky} enabled={enabledPackIds} packs={packs} onSelect={(id, source) => onSelectPack?.(id, undefined, source)} onOpenJarvisChat={onOpenJarvisChat} completed={done} />
    </section>}
  </>;
};

/* =========================================================
   Nickname Quick Modal (Nickname Only · No Bio)
   ========================================================= */
export interface NicknameEditModalProps {
  open: boolean;
  nickname: string;
  onClose: () => void;
  onSaveNickname: (nickname: string) => Promise<void>;
}

export const NicknameEditModal: React.FC<NicknameEditModalProps> = ({
  open,
  nickname,
  onClose,
  onSaveNickname
}) => {
  const [value, setValue] = useState(nickname);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setValue(nickname);
    setErrorMsg(null);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, nickname]);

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

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      await onSaveNickname(trimmed.slice(0, 40));
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存昵称失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="cz-backdrop is-center rail-popup"
      role="dialog"
      aria-modal="true"
      aria-label="修改昵称"
      onClick={() => {
        if (!saving) onClose();
      }}
    >
      <div className="cz-modal cz-shell-modal cz-nickname-modal" onClick={(e) => e.stopPropagation()}>
        <div className="cz-panel-header">
          <div className="cz-cabin-header-main">
            <h2 className="cz-cabin-title">修改昵称</h2>
          </div>
          <button
            type="button"
            className="cz-btn cz-close-btn"
            aria-label="关闭修改昵称"
            disabled={saving}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <form className="cz-panel-body cz-shell-modal-body" onSubmit={(e) => void handleSubmit(e)}>
          {errorMsg && (
            <div className="cz-shell-notice is-error" role="alert">
              {errorMsg}
            </div>
          )}

          <div className="cz-shell-field">
            <label htmlFor="cz-profile-nickname">用户昵称</label>
            <input
              ref={inputRef}
              id="cz-profile-nickname"
              type="text"
              className="cz-mold-input"
              value={value}
              maxLength={40}
              required
              placeholder="输入你的昵称"
              onChange={(e) => setValue(e.target.value)}
            />
          </div>

          <div className="cz-shell-modal-actions">
            <button
              type="button"
              className="cz-btn"
              disabled={saving}
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="submit"
              className="cz-btn is-primary"
              disabled={saving || !value.trim()}
            >
              {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

/* =========================================================
   Appearance Quick Modal (Decoupled from Pack Layout)
   ========================================================= */
export interface ProfileAppearanceModalProps {
  open: boolean;
  themes: ResolvedTheme[];
  activeTheme: string;
  colorMode: ColorMode;
  onClose: () => void;
  onChangeTheme: (patch: { activeTheme?: string; colorMode?: ColorMode }) => Promise<void>;
}

const COLOR_MODES: Array<{ value: ColorMode; label: string; icon: React.ComponentType<{ size?: number }> }> = [
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Monitor }
];

export const ProfileAppearanceModal: React.FC<ProfileAppearanceModalProps> = ({
  open,
  themes,
  activeTheme,
  colorMode,
  onClose,
  onChangeTheme
}) => {
  const { resolvedColorMode } = useTheme();
  const [savingTheme, setSavingTheme] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setNotice(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !savingTheme) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, savingTheme, onClose]);

  if (!open) return null;

  const selectedThemeObj = themes.find((t) => t.manifest.id === activeTheme) ?? themes[0];
  const themeHasDistinctDark = Boolean(
    selectedThemeObj &&
      selectedThemeObj.manifest.dimensions.palette.light.bgCanvas !==
        selectedThemeObj.manifest.dimensions.palette.dark.bgCanvas
  );

  const handleThemePick = async (patch: { activeTheme?: string; colorMode?: ColorMode }) => {
    if (savingTheme) return;
    setSavingTheme(true);
    setNotice(null);
    try {
      await onChangeTheme(patch);
      setNotice({ kind: 'ok', text: '主题外观设置已更新' });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : '切换主题失败' });
    } finally {
      setSavingTheme(false);
    }
  };

  return (
    <div
      className="cz-backdrop is-center rail-popup"
      role="dialog"
      aria-modal="true"
      aria-label="主题外观"
      onClick={() => {
        if (!savingTheme) onClose();
      }}
    >
      <div className="cz-modal cz-shell-modal" onClick={(e) => e.stopPropagation()}>
        <div className="cz-panel-header">
          <div className="cz-cabin-header-main">
            <div className="cz-section-mini-label">APPEARANCE</div>
            <h2 className="cz-cabin-title">主题外观</h2>
            <p className="bento-card-subtitle">
              切换视觉主题与明暗模式，不会覆盖或重置已开启的板块。
            </p>
          </div>
          <button
            type="button"
            className="cz-btn cz-close-btn"
            aria-label="关闭主题外观"
            disabled={savingTheme}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="cz-panel-body cz-shell-modal-body">
          {notice && (
            <div
              className={`cz-shell-notice${notice.kind === 'error' ? ' is-error' : ''}`}
              role="status"
            >
              {notice.text}
            </div>
          )}

          <section className="cz-shell-section" aria-label="视觉主题与明暗模式">
            <h3 className="cz-shell-section-title">视觉主题</h3>
            <div className="cz-theme-cards-grid">
              {themes.map((t) => {
                const isSelected = t.manifest.id === activeTheme;
                const palette = t.manifest.dimensions.palette[resolvedColorMode];
                return (
                  <button
                    key={t.manifest.id}
                    type="button"
                    className={`cz-theme-card${isSelected ? ' is-selected' : ''}`}
                    aria-pressed={isSelected}
                    disabled={savingTheme}
                    onClick={() => void handleThemePick({ activeTheme: t.manifest.id })}
                  >
                    <div className="cz-theme-swatches" aria-hidden="true">
                      <span style={{ background: palette.bgCanvas }} />
                      <span style={{ background: palette.bgSurface }} />
                      <span style={{ background: palette.accentPrimary }} />
                    </div>
                    <div className="cz-theme-meta">
                      <strong>{t.manifest.name}</strong>
                      <span>{t.manifest.description}</span>
                    </div>
                    {isSelected && <Check size={16} className="cz-theme-check" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>

            <div className="cz-colormode-row">
              <span className="cz-shell-field-label">明暗模式</span>
              <div className="cz-colormode-group" role="group" aria-label="选择明暗模式">
                {COLOR_MODES.map(({ value, label, icon: Icon }) => {
                  const active = colorMode === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      className={`cz-colormode-btn${active ? ' is-active' : ''}`}
                      aria-pressed={active}
                      disabled={savingTheme}
                      onClick={() => void handleThemePick({ colorMode: value })}
                    >
                      <Icon size={14} />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
              {!themeHasDistinctDark && (
                <p className="cz-shell-hint">
                  当前主题仅提供浅色配色。选择支持深色的主题后即可切换。
                </p>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

/* =========================================================
   Clean-Start Confirm Modal (Safe Backup + Zero-Data Reset)
   ========================================================= */
export interface CleanStartModalProps {
  open: boolean;
  profile: Profile;
  onClose: () => void;
  onResetSpace: (opts?: SpaceResetOptions) => Promise<SpaceResetResponse>;
}

export const CleanStartModal: React.FC<CleanStartModalProps> = ({
  open,
  profile,
  onClose,
  onResetSpace
}) => {
  const [nickname, setNickname] = useState('');
  const [clearKb, setClearKb] = useState(true);
  const [clearChatSessions, setClearChatSessions] = useState(true);
  const [resetting, setResetting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setNickname(profile.nickname === '阿泽' ? '' : profile.nickname);
    setClearKb(true);
    setClearChatSessions(true);
    setErrorMsg(null);
  }, [open, profile.nickname]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !resetting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, resetting, onClose]);

  if (!open) return null;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (resetting) return;
    setResetting(true);
    setErrorMsg(null);
    try {
      await onResetSpace({
        mode: 'clean-start',
        clearKb,
        clearChatSessions,
        ...(nickname.trim() ? { nickname: nickname.trim().slice(0, 40) } : {})
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '清空失败，请稍后重试');
    } finally {
      setResetting(false);
    }
  };

  return (
    <div
      className="cz-backdrop is-center rail-popup"
      role="dialog"
      aria-modal="true"
      aria-label="清空示例数据并从零开始"
      onClick={() => {
        if (!resetting) onClose();
      }}
    >
      <div className="cz-modal cz-shell-modal" onClick={(e) => e.stopPropagation()}>
        <div className="cz-panel-header">
          <div className="cz-cabin-header-main">
            <div className="cz-section-mini-label">CLEAN START · 安全重置</div>
            <h2 className="cz-cabin-title">清空示例数据 · 从零开始</h2>
          </div>
          <button
            type="button"
            className="cz-btn cz-close-btn"
            aria-label="关闭清空示例数据窗口"
            disabled={resetting}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <form className="cz-panel-body cz-shell-modal-body" onSubmit={(e) => void handleConfirm(e)}>
          <div className="cz-cleanstart-safety">
            <ShieldCheck size={18} aria-hidden="true" />
            <div>
              <strong>操作前自动安全备份</strong>
              <p>
                将自动备份当前空间到 <code>my-space/.backups/</code>，保留已配置的密钥与数据源凭证，清空示例数据与演示文档，让你从干净的 2 个核心空白板块重新开始。
              </p>
            </div>
          </div>

          {errorMsg && (
            <div className="cz-shell-notice is-error" role="alert">
              {errorMsg}
            </div>
          )}

          <div className="cz-shell-field">
            <label htmlFor="cz-cleanstart-nickname">你的称呼（可选）</label>
            <input
              id="cz-cleanstart-nickname"
              type="text"
              className="cz-mold-input"
              value={nickname}
              maxLength={40}
              placeholder="输入你的称呼，留空默认「朋友」"
              onChange={(e) => setNickname(e.target.value)}
            />
          </div>

          <div className="cz-cleanstart-checks">
            <label className="cz-shell-checkbox">
              <input
                type="checkbox"
                checked={clearKb}
                onChange={(e) => setClearKb(e.target.checked)}
              />
              <span>同时清空演示知识库文档</span>
            </label>
            <label className="cz-shell-checkbox">
              <input
                type="checkbox"
                checked={clearChatSessions}
                onChange={(e) => setClearChatSessions(e.target.checked)}
              />
              <span>同时清空历史对话</span>
            </label>
          </div>

          <div className="cz-shell-modal-actions">
            <button
              type="button"
              className="cz-btn"
              disabled={resetting}
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="submit"
              className="cz-btn is-primary"
              disabled={resetting}
            >
              {resetting ? '正在备份并清理…' : '确认备份并从零开始'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
