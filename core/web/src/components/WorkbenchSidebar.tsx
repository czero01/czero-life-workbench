import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check, ChevronDown, FoldHorizontal, Layers3, PanelLeftClose, PanelLeftOpen, Puzzle, SlidersHorizontal, UnfoldHorizontal
} from 'lucide-react';
import type { ChecklistPayload } from '../../../schema/molds.js';
import type { ResolvedPlugin } from '../../../schema/plugin.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import { useNarrowDesktop } from '../hooks/useMobileLayout.js';
import { resolvePackIconComponent } from './PackMark.js';

interface SidebarProps {
  brand: React.ReactNode;
  children: React.ReactNode;
  tools: React.ReactNode;
  shortcuts?: React.ReactNode;
  defaultWide?: boolean;
  packs: ResolvedPack[];
  extraPackPlugins?: ResolvedPlugin[];
  deskPreferencesTick?: number;
  onSelectPack?: (packId: string, cardId?: string, source?: HTMLElement) => void;
  onSelectPlugin?: (pluginId: string, source?: HTMLElement) => void;
  onPluginContextMenu?: (pluginId: string, event: React.MouseEvent<HTMLElement>) => void;
  onOpenPackManager: () => void;
}

const maxPins = 3;
const pinsKey = 'czero.sidebar.checklists';
const widthKey = 'czero.sidebar.wide';
const collapsedKey = 'czero.sidebar.collapsed';

// Store only display preferences. Checklist content and counts always come from the live snapshot.
function readPreference(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); }
  catch { return null; }
}

function savePreference(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { /* Still usable when storage is disabled. */ }
}

function collectLists(packs: ResolvedPack[]) {
  return packs.flatMap(pack => pack.cards.flatMap(card => {
    if (card.mold !== 'checklist-card' || card.error || !card.data) return [];
    const data = card.data as ChecklistPayload;
    const items = data.groups.flatMap(group => group.items);
    if (data.showProgress === false || !items.length) return [];
    return [{
      id: pack.manifest.id + ':' + card.id,
      packId: pack.manifest.id,
      packIcon: pack.manifest.icon,
      packName: pack.customTitle || pack.manifest.name,
      packDescription: pack.manifest.description,
      cardId: card.id,
      title: data.title || card.title,
      next: items.find(item => !item.checked)?.text,
      done: items.filter(item => item.checked).length,
      total: items.length,
      accent: pack.accentOverride ?? pack.manifest.accentToken
    }];
  }));
}

function CompletionRing({
  packId,
  packIcon,
  packName,
  packDescription,
  done,
  total
}: {
  packId: string;
  packIcon?: string;
  packName?: string;
  packDescription?: string;
  done: number;
  total: number;
}) {
  const Icon =
    done === total
      ? Check
      : resolvePackIconComponent({
          id: packId,
          icon: packIcon,
          name: packName,
          description: packDescription
        });
  return (
    <span className="rail-ring" aria-hidden="true">
      <svg viewBox="0 0 36 36" fill="none" strokeWidth="2">
        <circle cx="18" cy="18" r="16" stroke="#222b361c" />
        <circle cx="18" cy="18" r="16" stroke="currentColor" pathLength="1" strokeLinecap="round"
          strokeDasharray="1" strokeDashoffset={1 - done / total} />
      </svg>
      <Icon size={16} strokeWidth={1.8} />
    </span>
  );
}

function PageWidth({ collapsed, defaultWide }: { collapsed: boolean; defaultWide: boolean }) {
  const [preference, setPreference] = useState(() => readPreference(widthKey));
  const wide = typeof preference === 'boolean' ? preference : defaultWide;

  function select(next: boolean) {
    setPreference(next);
    savePreference(widthKey, next);
  }

  const label = wide ? '切换到标准宽度' : '切换到宽屏';
  return (
    <div className="rail-width" role="group" aria-label="页面宽度" data-wide={wide}>
      {collapsed ? (
        <button type="button" aria-label={label} data-hint={label} onClick={() => select(!wide)}>
          {wide ? <FoldHorizontal size={18} /> : <UnfoldHorizontal size={18} />}
        </button>
      ) : <>
        <button type="button" aria-pressed={!wide} title="标准宽度，保留两侧留白" onClick={() => select(false)}>
          <FoldHorizontal size={14} strokeWidth={1.9} /><span>标准</span>
        </button>
        <button type="button" aria-pressed={wide} title="宽屏，利用两侧空间" onClick={() => select(true)}>
          <UnfoldHorizontal size={14} strokeWidth={1.9} /><span>宽屏</span>
        </button>
      </>}
    </div>
  );
}

export function WorkbenchSidebar({
  brand,
  children,
  tools,
  shortcuts,
  defaultWide = false,
  packs,
  extraPackPlugins = [],
  deskPreferencesTick = 0,
  onSelectPack,
  onSelectPlugin,
  onPluginContextMenu,
  onOpenPackManager
}: SidebarProps) {
  const narrow = useNarrowDesktop();
  const [folded, setFolded] = useState(() => readPreference(collapsedKey) === true);
  const [overlay, setOverlay] = useState(false);
  const collapsed = narrow ? !overlay : folded;
  const [packsOpen, setPacksOpen] = useState(true);
  const [editing, setEditing] = useState(false);
  const [pins, setPins] = useState<string[]>(() => {
    const ids = readPreference(pinsKey);
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string').slice(0, maxPins) : [];
  });
  const pinsMigratedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/desk-preferences', {
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { sidebarChecklists?: unknown };
        if (cancelled) return;
        if (Array.isArray(data.sidebarChecklists)) {
          const synced = data.sidebarChecklists
            .filter((id): id is string => typeof id === 'string')
            .slice(0, maxPins);
          pinsMigratedRef.current = true;
          setPins(synced);
          savePreference(pinsKey, synced);
        } else if (data.sidebarChecklists === null && !pinsMigratedRef.current) {
          pinsMigratedRef.current = true;
          const localIds = readPreference(pinsKey);
          if (Array.isArray(localIds) && localIds.length > 0) {
            const migrated = localIds
              .filter((id): id is string => typeof id === 'string')
              .slice(0, maxPins);
            if (migrated.length > 0) {
              void fetch('/api/desk-preferences', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sidebarChecklists: migrated })
              }).catch(() => undefined);
            }
          }
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [deskPreferencesTick]);
  const [hint, setHint] = useState<{ label: string; detail?: string; y: number } | null>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const lists = useMemo(() => collectLists(packs), [packs]);
  const choosing = editing && !collapsed && lists.length > 1;
  const chosen = lists.filter(list => pins.includes(list.id));
  const visible = chosen.length ? chosen : lists.slice(0, maxPins);
  const done = visible.reduce((sum, list) => sum + list.done, 0);
  const total = visible.reduce((sum, list) => sum + list.total, 0);
  const percent = total ? Math.round(done / total * 100) : 0;

  useEffect(() => {
    setOverlay(false);
    setHint(null);
    setEditing(false);
  }, [narrow]);

  function changePin(id: string, checked: boolean) {
    const ids = visible.map(list => list.id);
    const next = checked ? [...ids, id] : ids.filter(key => key !== id);
    pinsMigratedRef.current = true;
    setPins(next);
    savePreference(pinsKey, next);
    void fetch('/api/desk-preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sidebarChecklists: next })
    }).catch(() => undefined);
  }

  function changeWidth() {
    setHint(null);
    setEditing(false);
    if (scroll.current) scroll.current.scrollTop = 0;
    if (narrow) setOverlay(!overlay);
    else {
      setFolded(!folded);
      savePreference(collapsedKey, !folded);
    }
  }

  function showHint(event: React.SyntheticEvent<HTMLElement>) {
    if (!collapsed) return;
    const target = (event.target as Element).closest<HTMLElement>('[data-hint]');
    if (!target || !target.dataset.hint) return setHint(null);
    const rect = target.getBoundingClientRect();
    setHint({
      label: target.dataset.hint,
      detail: target.dataset.detail,
      y: rect.top + rect.height / 2 - event.currentTarget.getBoundingClientRect().top
    });
  }

  return <>
    {narrow && overlay && <div className="rail-scrim" onClick={changeWidth} />}
    <aside className="work-rail" aria-label="工作台侧边栏" data-collapsed={collapsed}
      onPointerOver={showHint} onPointerLeave={() => setHint(null)}
      onFocus={showHint} onBlur={event => {
        setHint(null);
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOverlay(false);
      }}
      onClickCapture={event => {
        setHint(null);
        // Disclosures stay in the rail. Destinations dismiss the temporary overlay.
        if ((event.target as Element).closest('button:not([aria-expanded])')) {
          setOverlay(false);
          setEditing(false);
        }
      }}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        setHint(null);
        if (choosing) {
          setEditing(false);
          picker.current?.focus();
        } else if (overlay && !event.currentTarget.querySelector('.menu-sheet')) {
          setOverlay(false);
          toggle.current?.focus();
        }
      }}>
      <div className="rail-head">
        <div className="rail-brand" inert={collapsed} aria-hidden={collapsed}>{brand}</div>
        <button type="button" className="rail-toggle" ref={toggle} onClick={changeWidth}
          aria-expanded={!collapsed} aria-controls="rail-content" aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
          data-hint="展开侧边栏" title={collapsed ? undefined : '收起侧边栏'}>
          {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
        </button>
      </div>

      <div className="rail-scroll" id="rail-content" ref={scroll} onScroll={() => setHint(null)}>
        {lists.length > 0 && (
          <section className="rail-progress" aria-label="清单进度">
            <div className="rail-label" inert={collapsed} aria-hidden={collapsed}>
              {choosing ? `选择清单 · ${visible.length}/${maxPins}` : (
                <span>清单进度<span className="rail-percent" role="meter" aria-label="侧栏清单完成率"
                  aria-valuenow={percent} aria-valuetext={`已完成 ${done} 项，共 ${total} 项`}>{percent}%</span></span>
              )}
              {lists.length > 1 && <button type="button" ref={picker}
                className={`rail-filter-btn${choosing ? ' is-active' : ''}`}
                aria-expanded={choosing}
                aria-label={choosing ? '完成清单选择' : '选择侧栏清单'}
                title={choosing ? '完成筛选' : '筛选侧栏显示的清单进度'}
                onClick={() => setEditing(!choosing)}>
                {choosing ? <><Check size={14} /><span>完成</span></> : <><SlidersHorizontal size={13} /><span>筛选</span></>}
              </button>}
            </div>
            {choosing ? <div className="rail-picker">
              {lists.map(list => {
                const checked = visible.includes(list);
                return <label key={list.id}>
                  <input type="checkbox" checked={checked}
                    disabled={checked ? visible.length === 1 : visible.length >= maxPins}
                    onChange={event => changePin(list.id, event.target.checked)} />
                  <span>{list.title}</span>
                </label>;
              })}
            </div> : visible.map(list => (
              <button type="button" key={list.id} className="rail-list"
                style={{ '--ring-color': `var(--cz-pack-${list.accent})` } as React.CSSProperties}
                data-hint={list.title} data-detail={`${list.done}/${list.total} 已完成`}
                title={collapsed ? undefined : list.next}
                aria-label={`${list.title}，已完成 ${list.done} 项，共 ${list.total} 项`}
                onClick={event => onSelectPack?.(list.packId, list.cardId, event.currentTarget)}
                onContextMenu={
                  onPluginContextMenu
                    ? (event) => {
                        event.preventDefault();
                        setHint(null);
                        onPluginContextMenu(list.packId, event);
                      }
                    : undefined
                }>
                <CompletionRing
                  packId={list.packId}
                  packIcon={list.packIcon}
                  packName={list.packName}
                  packDescription={list.packDescription}
                  done={list.done}
                  total={list.total}
                />
                <span className="rail-copy">
                  <strong>{list.title}</strong>
                  <small key={list.next}>{list.next ?? '全部完成'}</small>
                </span>
                <span className="rail-count"><b key={list.done}>{list.done}</b>/{list.total}</span>
              </button>
            ))}
          </section>
        )}

        {children}
        <button type="button" className="rail-group" aria-label="插件管理" data-hint="插件管理"
          aria-haspopup="dialog" onClick={onOpenPackManager}>
          <Puzzle size={18} strokeWidth={1.8} /><span>插件管理</span>
        </button>

        {(packs.length > 0 || extraPackPlugins.length > 0) && <div className="rail-packs">
          <button type="button" className="rail-group" aria-label="我的板块" aria-expanded={!collapsed && packsOpen}
            aria-controls="rail-pack-list" data-hint="我的板块" data-detail={(packs.length + extraPackPlugins.length) + ' 个'}
            onClick={event => {
              const group = event.currentTarget;
              if (collapsed || !packsOpen) {
                // Keep the first few destinations in view even on short landscape screens.
                requestAnimationFrame(() => group.scrollIntoView?.({ block: 'nearest' }));
              }
              if (collapsed) changeWidth();
              setPacksOpen(collapsed || !packsOpen);
            }}>
            <Layers3 size={18} /><span>我的板块</span><small>{packs.length + extraPackPlugins.length}</small><ChevronDown size={15} />
          </button>
          <div className="rail-fold" id="rail-pack-list" inert={collapsed || !packsOpen}
            aria-hidden={collapsed || !packsOpen}>
            <div>
              {packs.map(pack => (
                <button type="button" key={pack.manifest.id} className="rail-pack"
                  aria-label={`${pack.customTitle || pack.manifest.name}，${pack.cards.length} 张卡片`}
                  onClick={event => onSelectPack?.(pack.manifest.id, undefined, event.currentTarget)}
                  onContextMenu={
                    onPluginContextMenu
                      ? (event) => {
                          event.preventDefault();
                          setHint(null);
                          onPluginContextMenu(pack.manifest.id, event);
                        }
                      : undefined
                  }>
                  <i style={{ background: `var(--cz-pack-${pack.accentOverride ?? pack.manifest.accentToken})` }} />
                  <span>{pack.customTitle || pack.manifest.name}</span>
                  <small>{pack.cards.length}</small>
                </button>
              ))}
              {extraPackPlugins.map(plugin => {
                const isBuiltin = plugin.effectiveWorkspace?.kind === 'builtin';
                return (
                  <button type="button" key={`plugin:${plugin.id}`} className="rail-pack"
                    aria-label={`${plugin.effectiveNavLabel}，${isBuiltin ? '核心板块' : '外部板块'}`}
                    onClick={event => onSelectPlugin?.(plugin.id, event.currentTarget)}
                    onContextMenu={
                      onPluginContextMenu
                        ? (event) => {
                            event.preventDefault();
                            setHint(null);
                            onPluginContextMenu(plugin.id, event);
                          }
                        : undefined
                    }>
                    <i style={{ background: `var(--cz-pack-${plugin.manifest.accentToken})` }} />
                    <span>{plugin.effectiveNavLabel}</span>
                    <small>{isBuiltin ? '核心' : '外部'}</small>
                  </button>
                );
              })}
            </div>
          </div>
        </div>}
      </div>
      {tools}
      <div className="rail-shortcuts" role="group" aria-label="快捷操作">
        {!narrow && <PageWidth collapsed={collapsed} defaultWide={defaultWide} />}
        {shortcuts}
      </div>
      {collapsed && hint && <div className="rail-hint" role="tooltip" style={{ top: hint.y }}>
        <span>{hint.label}</span>{hint.detail && <small>{hint.detail}</small>}
      </div>}
    </aside>
  </>;
}
