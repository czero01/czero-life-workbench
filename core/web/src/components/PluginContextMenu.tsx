import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Coffee,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  FilePlus2,
  FolderUp,
  ImagePlus,
  KeyRound,
  Layers3,
  LayoutGrid,
  Link2,
  Loader2,
  Lock,
  Maximize2,
  Network,
  NotebookPen,
  PanelLeft,
  Pin,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Settings2,
  Sparkles,
  Upload,
  Zap
} from 'lucide-react';
import {
  resolvePrimaryPluginAiWritePrompt,
  resolvePrimaryPluginQuickPrompt
} from '../../../prompts/plugin-ai-prompts.js';
import {
  hasDedicatedPluginWorkspace,
  isEncryptedLocalPlugin,
  type PluginNavSlot,
  type ResolvedPlugin
} from '../../../schema/plugin.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import { PackMark } from './PackMark.js';
import '../styles/plugin-context-menu.css';

export interface PluginContextMenuTarget {
  plugin: ResolvedPlugin;
  pack?: ResolvedPack | null;
  x: number;
  y: number;
}

export interface PluginContextMenuHandlers {
  activeCabin: string;
  vaultUnlocked: boolean;
  restartingPluginId: string | null;
  onOpenPluginFullScreen: (pluginId: string) => void;
  onOpenPackDrawer: (packId: string) => void;
  onDispatchQuickAction: (
    plugin: ResolvedPlugin,
    actionId: string,
    opts?: {
      openMode?: 'none' | 'auto' | 'fullscreen' | 'drawer';
      payload?: Record<string, unknown>;
    }
  ) => void;
  onRestartService: (plugin: ResolvedPlugin) => void;
  onLockEncryptedSession: () => void;
  onCopyAiPrompt: (plugin: ResolvedPlugin, pack?: ResolvedPack | null) => void;
  onAskJarvis: (plugin: ResolvedPlugin, pack?: ResolvedPack | null) => void;
  onChangeNavSlot: (plugin: ResolvedPlugin, nextNav: PluginNavSlot) => void;
  onOpenPluginManager: (pluginId: string) => void;
  onOpenNotifications: () => void;
}

export interface PluginContextMenuProps extends PluginContextMenuHandlers {
  target: PluginContextMenuTarget | null;
  onClose: () => void;
}

interface QuickButtonDef {
  id: string;
  label: string;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
  tone?: 'default' | 'accent' | 'danger';
  disabled?: boolean;
  spinning?: boolean;
  onSelect: () => void;
}

interface MenuItemDef {
  id: string;
  label: string;
  hint?: string;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
  tone?: 'default' | 'accent' | 'danger';
  disabled?: boolean;
  spinning?: boolean;
  onSelect: () => void;
}

interface MenuSectionDef {
  id: string;
  items: MenuItemDef[];
}

function resolveStatusBadge(
  plugin: ResolvedPlugin,
  vaultUnlocked: boolean
): { text: string; tone: 'neutral' | 'ok' | 'accent' } {
  if (isEncryptedLocalPlugin(plugin)) {
    return vaultUnlocked
      ? { text: '已解锁', tone: 'ok' }
      : { text: '已锁定', tone: 'neutral' };
  }
  const kind = plugin.effectiveWorkspace?.kind;
  if (kind === 'remote-url') {
    return { text: '外部服务', tone: 'accent' };
  }
  if (kind === 'local-bundle') {
    return { text: '本地扩展', tone: 'accent' };
  }
  if (kind === 'builtin' || plugin.category === 'core') {
    return { text: '核心', tone: 'neutral' };
  }
  return { text: '板块', tone: 'neutral' };
}

export const PluginContextMenu: React.FC<PluginContextMenuProps> = ({
  target,
  onClose,
  activeCabin,
  vaultUnlocked,
  restartingPluginId,
  onOpenPluginFullScreen,
  onOpenPackDrawer,
  onDispatchQuickAction,
  onRestartService,
  onLockEncryptedSession,
  onCopyAiPrompt,
  onAskJarvis,
  onChangeNavSlot,
  onOpenPluginManager,
  onOpenNotifications
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number; ready: boolean }>({
    left: target?.x ?? 0,
    top: target?.y ?? 0,
    ready: false
  });

  useLayoutEffect(() => {
    if (!target) return;
    const margin = 10;
    const el = menuRef.current;
    const width = el?.offsetWidth || 256;
    const height = el?.offsetHeight || 320;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;

    let left = target.x + 2;
    let top = target.y + 2;
    if (left + width + margin > vw) {
      left = Math.max(margin, vw - width - margin);
    }
    if (top + height + margin > vh) {
      top = Math.max(margin, target.y - height - 2);
      if (top + height + margin > vh) {
        top = Math.max(margin, vh - height - margin);
      }
    }
    setCoords({ left, top, ready: true });
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    const handleDismiss = () => onClose();
    const handleScroll = (event: Event) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('scroll', handleScroll, true);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleDismiss);
    window.addEventListener('blur', handleDismiss);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('scroll', handleScroll, true);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleDismiss);
      window.removeEventListener('blur', handleDismiss);
    };
  }, [target, onClose]);

  const { quickButtons, sections } = useMemo(() => {
    if (!target) {
      return { quickButtons: [] as QuickButtonDef[], sections: [] as MenuSectionDef[] };
    }
    const { plugin, pack } = target;
    const pid = plugin.id;
    const wsKind = plugin.effectiveWorkspace?.kind;
    const isExternal = wsKind === 'remote-url' || wsKind === 'local-bundle';
    const isRemote = wsKind === 'remote-url';
    const isEncrypted = isEncryptedLocalPlugin(plugin);
    const hasDedicated = hasDedicatedPluginWorkspace(plugin);
    const hasCards = Boolean((pack?.cards.length ?? plugin.cardCount) > 0);
    const canRestart = Boolean(plugin.canRestartService && isRemote);
    const isRestarting = restartingPluginId === pid;
    const isActiveCabin = activeCabin === `plugin:${pid}`;

    const primaryWritePrompt = isEncrypted
      ? null
      : resolvePrimaryPluginAiWritePrompt({ plugin, pack });
    const primaryQuickPrompt = isEncrypted
      ? null
      : resolvePrimaryPluginQuickPrompt({ plugin, pack });

    const quick: QuickButtonDef[] = [];
    const extraDomainItems: MenuItemDef[] = [];
    let jarvisInQuick = false;

    const runAndClose = (fn: () => void) => () => {
      onClose();
      fn();
    };

    // 1. Tailored quick buttons & domain shortcuts for every core plugin and external plugin
    switch (pid) {
      case 'core-vault': {
        if (vaultUnlocked) {
          quick.push(
            {
              id: 'vault-new',
              label: '新增密钥',
              icon: Plus,
              tone: 'accent',
              onSelect: runAndClose(() =>
                onDispatchQuickAction(plugin, 'vault:new-entry', { openMode: 'fullscreen' })
              )
            },
            {
              id: 'vault-toggle-hide',
              label: '隐/显明文',
              icon: EyeOff,
              onSelect: runAndClose(() =>
                onDispatchQuickAction(plugin, 'vault:toggle-hide', { openMode: 'fullscreen' })
              )
            },
            {
              id: 'vault-lock',
              label: '立即锁定',
              icon: Lock,
              tone: 'danger',
              onSelect: runAndClose(() => onLockEncryptedSession())
            }
          );
          extraDomainItems.push(
            {
              id: 'vault-export',
              label: '导出加密备份',
              icon: Download,
              onSelect: runAndClose(() =>
                onDispatchQuickAction(plugin, 'vault:export-backup', { openMode: 'fullscreen' })
              )
            },
            {
              id: 'vault-restore',
              label: '从备份恢复',
              icon: Upload,
              onSelect: runAndClose(() =>
                onDispatchQuickAction(plugin, 'vault:restore-backup', { openMode: 'fullscreen' })
              )
            },
            {
              id: 'vault-change-pwd',
              label: '修改主密码',
              icon: KeyRound,
              onSelect: runAndClose(() =>
                onDispatchQuickAction(plugin, 'vault:change-password', { openMode: 'fullscreen' })
              )
            }
          );
        } else {
          quick.push(
            {
              id: 'vault-unlock',
              label: '去解锁',
              icon: KeyRound,
              tone: 'accent',
              onSelect: runAndClose(() => onOpenPluginFullScreen(pid))
            },
            {
              id: 'vault-restore',
              label: '恢复备份',
              icon: Upload,
              onSelect: runAndClose(() =>
                onDispatchQuickAction(plugin, 'vault:restore-backup', { openMode: 'fullscreen' })
              )
            }
          );
        }
        break;
      }

      case 'core-ledger': {
        if (vaultUnlocked) {
          quick.push(
            {
              id: 'ledger-import',
              label: '导入账单',
              icon: FolderUp,
              tone: 'accent',
              onSelect: runAndClose(() =>
                onDispatchQuickAction(plugin, 'ledger:import-bills', { openMode: 'fullscreen' })
              )
            },
            {
              id: 'ledger-change-pwd',
              label: '改主密码',
              icon: KeyRound,
              onSelect: runAndClose(() =>
                onDispatchQuickAction(plugin, 'ledger:change-password', { openMode: 'fullscreen' })
              )
            },
            {
              id: 'ledger-lock',
              label: '立即锁定',
              icon: Lock,
              tone: 'danger',
              onSelect: runAndClose(() => onLockEncryptedSession())
            }
          );
        } else {
          quick.push({
            id: 'ledger-unlock',
            label: '去解锁记账本',
            icon: KeyRound,
            tone: 'accent',
            onSelect: runAndClose(() => onOpenPluginFullScreen(pid))
          });
        }
        break;
      }

      case 'core-memo': {
        quick.push(
          {
            id: 'memo-new',
            label: '新建备忘',
            icon: Plus,
            tone: 'accent',
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'memo:new', { openMode: 'auto' })
            )
          },
          {
            id: 'memo-reminders',
            label: '看提醒',
            icon: Bell,
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'memo:filter-reminders', { openMode: 'auto' })
            )
          },
          isActiveCabin
            ? {
                id: 'memo-pinned-quick',
                label: '看置顶',
                icon: Pin,
                onSelect: runAndClose(() =>
                  onDispatchQuickAction(plugin, 'memo:filter-pinned', { openMode: 'auto' })
                )
              }
            : {
                id: 'memo-fullscreen',
                label: '全屏打开',
                icon: Maximize2,
                onSelect: runAndClose(() => onOpenPluginFullScreen(pid))
              }
        );
        if (!isActiveCabin) {
          extraDomainItems.push({
            id: 'memo-pinned',
            label: '仅看置顶备忘',
            icon: Pin,
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'memo:filter-pinned', { openMode: 'auto' })
            )
          });
        }
        extraDomainItems.push({
          id: 'memo-export',
          label: '导出 Markdown',
          icon: Download,
          onSelect: runAndClose(() =>
            onDispatchQuickAction(plugin, 'memo:export-markdown', { openMode: 'auto' })
          )
        });
        break;
      }

      case 'core-obsidian': {
        quick.push(
          {
            id: 'obs-new-note',
            label: '新建笔记',
            icon: FilePlus2,
            tone: 'accent',
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'obsidian:new-note', { openMode: 'fullscreen' })
            )
          },
          {
            id: 'obs-graph',
            label: '关系图谱',
            icon: Network,
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'obsidian:open-graph', { openMode: 'fullscreen' })
            )
          },
          {
            id: 'obs-refresh',
            label: '刷新库',
            icon: RefreshCw,
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'obsidian:refresh', { openMode: 'fullscreen' })
            )
          }
        );
        extraDomainItems.push({
          id: 'obs-switcher',
          label: '快速切换笔记',
          hint: '⌘O',
          icon: Search,
          onSelect: runAndClose(() =>
            onDispatchQuickAction(plugin, 'obsidian:quick-switcher', { openMode: 'fullscreen' })
          )
        });
        break;
      }

      case 'core-pomodoro': {
        quick.push(
          {
            id: 'pomo-focus',
            label: '开始专注',
            icon: Play,
            tone: 'accent',
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'pomodoro:start-focus', { openMode: 'auto' })
            )
          },
          {
            id: 'pomo-break',
            label: '短休息',
            icon: Coffee,
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'pomodoro:start-short-break', { openMode: 'auto' })
            )
          },
          isActiveCabin
            ? {
                id: 'pomo-reset',
                label: '重置计时',
                icon: RotateCw,
                onSelect: runAndClose(() =>
                  onDispatchQuickAction(plugin, 'pomodoro:reset', { openMode: 'auto' })
                )
              }
            : {
                id: 'pomo-fullscreen',
                label: '全屏打开',
                icon: Maximize2,
                onSelect: runAndClose(() => onOpenPluginFullScreen(pid))
              }
        );
        extraDomainItems.push({
          id: 'pomo-notify',
          label: '到点提醒设置',
          icon: Bell,
          onSelect: runAndClose(() => onOpenNotifications())
        });
        break;
      }

      case 'core-energy-lab': {
        quick.push(
          {
            id: 'energy-checkin',
            label: '记今日精力',
            icon: Zap,
            tone: 'accent',
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'energy:checkin-today', { openMode: 'auto' })
            )
          },
          {
            id: 'energy-exercises',
            label: '运动项目',
            icon: Settings2,
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'energy:manage-exercises', { openMode: 'auto' })
            )
          },
          isActiveCabin
            ? {
                id: 'energy-refresh',
                label: '刷新数据',
                icon: RefreshCw,
                onSelect: runAndClose(() =>
                  onDispatchQuickAction(plugin, 'energy:refresh', { openMode: 'auto' })
                )
              }
            : {
                id: 'energy-fullscreen',
                label: '全屏打开',
                icon: Maximize2,
                onSelect: runAndClose(() => onOpenPluginFullScreen(pid))
              }
        );
        break;
      }

      case 'core-focus': {
        quick.push({
          id: 'focus-add',
          label: '加待办',
          icon: Plus,
          tone: 'accent',
          onSelect: runAndClose(() =>
            onDispatchQuickAction(plugin, 'checklist:quick-add', { openMode: 'drawer' })
          )
        });
        if (primaryQuickPrompt) {
          jarvisInQuick = true;
          quick.push({
            id: 'focus-jarvis',
            label: '问贾维斯',
            icon: Sparkles,
            onSelect: runAndClose(() => onAskJarvis(plugin, pack))
          });
        }
        break;
      }

      case 'core-reading-digest': {
        quick.push(
          {
            id: 'bookmark-link',
            label: '存网址',
            icon: Link2,
            tone: 'accent',
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'bookmark:new-link', { openMode: 'drawer' })
            )
          },
          {
            id: 'bookmark-note',
            label: '存摘录',
            icon: NotebookPen,
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'bookmark:new-note', { openMode: 'drawer' })
            )
          },
          {
            id: 'bookmark-image',
            label: '存图片',
            icon: ImagePlus,
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'bookmark:new-image', { openMode: 'drawer' })
            )
          }
        );
        break;
      }

      case 'core-inbox': {
        quick.push({
          id: 'inbox-add',
          label: '记灵感',
          icon: Plus,
          tone: 'accent',
          onSelect: runAndClose(() =>
            onDispatchQuickAction(plugin, 'markdown:quick-add', { openMode: 'drawer' })
          )
        });
        if (primaryQuickPrompt) {
          jarvisInQuick = true;
          quick.push({
            id: 'inbox-jarvis',
            label: '问贾维斯',
            icon: Sparkles,
            onSelect: runAndClose(() => onAskJarvis(plugin, pack))
          });
        }
        break;
      }

      case 'core-subscriptions': {
        quick.push({
          id: 'sub-add',
          label: '新增订阅',
          icon: Plus,
          tone: 'accent',
          onSelect: runAndClose(() =>
            onDispatchQuickAction(plugin, 'countdown:new', { openMode: 'drawer' })
          )
        });
        if (primaryQuickPrompt) {
          jarvisInQuick = true;
          quick.push({
            id: 'sub-jarvis',
            label: '问贾维斯',
            icon: Sparkles,
            onSelect: runAndClose(() => onAskJarvis(plugin, pack))
          });
        }
        break;
      }

      default: {
        if (isExternal) {
          quick.push({
            id: 'ext-reload',
            label: '刷新页面',
            icon: RefreshCw,
            onSelect: runAndClose(() =>
              onDispatchQuickAction(plugin, 'workspace:reload', {
                openMode: isActiveCabin ? 'none' : 'fullscreen'
              })
            )
          });
          if (canRestart) {
            quick.push({
              id: 'ext-restart',
              label: isRestarting ? '重启中' : '重新启动',
              icon: isRestarting ? Loader2 : RotateCw,
              tone: 'accent',
              disabled: isRestarting,
              spinning: isRestarting,
              onSelect: runAndClose(() => onRestartService(plugin))
            });
          }
          if (plugin.externalUrl) {
            quick.push({
              id: 'ext-open-tab',
              label: '新窗口',
              icon: ExternalLink,
              onSelect: runAndClose(() => {
                if (plugin.externalUrl) {
                  window.open(plugin.externalUrl, '_blank', 'noopener,noreferrer');
                }
              })
            });
          } else if (!isActiveCabin) {
            quick.push({
              id: 'ext-fullscreen',
              label: '全屏打开',
              icon: Maximize2,
              tone: 'accent',
              onSelect: runAndClose(() => onOpenPluginFullScreen(pid))
            });
          }
        } else {
          quick.push({
            id: 'pack-open',
            label: '打开板块',
            icon: LayoutGrid,
            tone: 'accent',
            onSelect: runAndClose(() => onOpenPackDrawer(pid))
          });
          if (primaryQuickPrompt) {
            jarvisInQuick = true;
            quick.push({
              id: 'pack-jarvis',
              label: '问贾维斯',
              icon: Sparkles,
              onSelect: runAndClose(() => onAskJarvis(plugin, pack))
            });
          }
        }
        break;
      }
    }

    const builtSections: MenuSectionDef[] = [];

    // External workspace extra controls (full-screen / summary cards)
    if (isExternal) {
      if (!isActiveCabin && !quick.some((b) => b.id === 'ext-fullscreen')) {
        extraDomainItems.push({
          id: 'ext-fullscreen-item',
          label: '全屏打开工作区',
          icon: Maximize2,
          onSelect: runAndClose(() => onOpenPluginFullScreen(pid))
        });
      }
      if (hasDedicated && hasCards) {
        extraDomainItems.push({
          id: 'ext-toggle-cards',
          label: '查看摘要卡片',
          hint: `${pack?.cards.length ?? plugin.cardCount} 张`,
          icon: Layers3,
          onSelect: runAndClose(() =>
            onDispatchQuickAction(plugin, 'workspace:toggle-cards', { openMode: 'fullscreen' })
          )
        });
      }
    }

    if (extraDomainItems.length > 0) {
      builtSections.push({ id: 'domain', items: extraDomainItems });
    }

    // AI quick actions section
    const aiItems: MenuItemDef[] = [];
    if (primaryWritePrompt) {
      aiItems.push({
        id: 'ai-copy-prompt',
        label: '复制 AI 提示词',
        icon: Copy,
        onSelect: runAndClose(() => onCopyAiPrompt(plugin, pack))
      });
    }
    if (primaryQuickPrompt && !jarvisInQuick) {
      aiItems.push({
        id: 'ai-ask-jarvis',
        label: '问问贾维斯',
        icon: Sparkles,
        tone: 'accent',
        onSelect: runAndClose(() => onAskJarvis(plugin, pack))
      });
    }
    if (aiItems.length > 0) {
      builtSections.push({ id: 'ai', items: aiItems });
    }

    // Management section: nav placement + plugin settings
    const mgmtItems: MenuItemDef[] = [];
    const nextNav: PluginNavSlot = plugin.effectiveNav === 'primary' ? 'pack' : 'primary';
    mgmtItems.push({
      id: 'nav-move',
      label: nextNav === 'primary' ? '固定到左侧主导航' : '移入「我的板块」',
      icon: nextNav === 'primary' ? PanelLeft : Layers3,
      onSelect: runAndClose(() => onChangeNavSlot(plugin, nextNav))
    });
    mgmtItems.push({
      id: 'plugin-settings',
      label: '插件设置',
      icon: Settings2,
      onSelect: runAndClose(() => onOpenPluginManager(pid))
    });
    builtSections.push({ id: 'management', items: mgmtItems });

    return { quickButtons: quick, sections: builtSections };
  }, [
    target,
    activeCabin,
    vaultUnlocked,
    restartingPluginId,
    onClose,
    onOpenPluginFullScreen,
    onOpenPackDrawer,
    onDispatchQuickAction,
    onRestartService,
    onLockEncryptedSession,
    onCopyAiPrompt,
    onAskJarvis,
    onChangeNavSlot,
    onOpenPluginManager,
    onOpenNotifications
  ]);

  if (!target) return null;

  const { plugin, pack } = target;
  const displayName = pack?.customTitle || plugin.effectiveNavLabel || plugin.manifest.name;
  const status = resolveStatusBadge(plugin, vaultUnlocked);
  const accentStyle = {
    '--pcm-accent': `var(--cz-pack-${pack?.accentOverride ?? plugin.manifest.accentToken})`,
    left: `${coords.left}px`,
    top: `${coords.top}px`
  } as React.CSSProperties;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`${displayName} 快捷菜单`}
      className={`cz-plugin-ctx-menu${coords.ready ? ' is-ready' : ''}`}
      style={accentStyle}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="cz-pcm-header">
        <PackMark
          id={plugin.id}
          icon={plugin.manifest.icon}
          iconAsset={plugin.manifest.iconAsset}
          name={displayName}
          description={plugin.manifest.description}
          category={plugin.manifest.category}
          size="sm"
        />
        <div className="cz-pcm-title-wrap">
          <strong className="cz-pcm-title">{displayName}</strong>
          <span className={`cz-pcm-badge is-${status.tone}`}>{status.text}</span>
        </div>
      </div>

      {quickButtons.length > 0 && (
        <div
          className={`cz-pcm-quick-grid cols-${Math.min(3, quickButtons.length)}`}
          role="group"
          aria-label={`${displayName} 快捷按钮`}
        >
          {quickButtons.map((btn) => {
            const Icon = btn.icon;
            return (
              <button
                key={btn.id}
                type="button"
                role="menuitem"
                className={`cz-pcm-quick-btn${btn.tone && btn.tone !== 'default' ? ` is-${btn.tone}` : ''}`}
                disabled={btn.disabled}
                onClick={btn.onSelect}
              >
                <Icon
                  size={15}
                  strokeWidth={2}
                  className={btn.spinning ? 'cz-spin' : undefined}
                />
                <span>{btn.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {sections.map((section) => (
        <div key={section.id} className="cz-pcm-section" role="group">
          {section.items.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className={`cz-pcm-item${item.tone && item.tone !== 'default' ? ` is-${item.tone}` : ''}`}
                disabled={item.disabled}
                onClick={item.onSelect}
              >
                <Icon
                  size={15}
                  strokeWidth={1.85}
                  className={item.spinning ? 'cz-spin' : undefined}
                />
                <span className="cz-pcm-item-label">{item.label}</span>
                {item.hint && <small className="cz-pcm-item-hint">{item.hint}</small>}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
};
