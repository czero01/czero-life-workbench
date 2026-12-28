import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen, Cable, ChevronDown, CircleHelp, Command, LayoutGrid, Layers3, Moon,
  Palette, QrCode, Settings, Smartphone, Sparkles, Sun
} from 'lucide-react';
import type { ChecklistPayload } from '../../../schema/molds.js';
import type { Profile } from '../../../schema/profile.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import type { CabinId } from '../types/v2.js';
import { DeskScene } from './DeskScene.js';

export interface TopBarProps {
  profile: Profile;
  mobile?: boolean;
  isDemoFallback: boolean;
  liveConnected: boolean;
  packs?: ResolvedPack[];
  enabledPackIds?: string[];
  activeCabin?: CabinId;
  kbDocCount?: number;
  connectorsConfiguredCount?: number;
  attachedCount?: number;
  onChangeCabin?: (cabin: CabinId) => void;
  onSelectPack?: (packId: string) => void;
  onOpenHobbyStudio?: () => void;
  onOpenFirstRunTour?: () => void;
  onOpenJarvisChat?: () => void;
  onOpenLanQr: () => void;
  onOpenPackManager: () => void;
}

const tabs = [
  { id: 'desk', label: '工作台', icon: LayoutGrid },
  { id: 'knowledge', label: '知识库', icon: BookOpen },
  { id: 'connectors', label: '连接器', icon: Cable },
  { id: 'autopilot', label: '设置', icon: Settings }
] as const;

export const TopBar: React.FC<TopBarProps> = ({
  profile, mobile = false, isDemoFallback, liveConnected, packs = [], enabledPackIds = [],
  activeCabin = 'desk', kbDocCount, connectorsConfiguredCount, attachedCount,
  onChangeCabin, onSelectPack, onOpenHobbyStudio, onOpenFirstRunTour,
  onOpenJarvisChat, onOpenLanQr, onOpenPackManager
}) => {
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
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [menu]);

  const hour = now.getHours();
  const night = hour < 6 || hour >= 18;
  const [salutation, ...rest] = profile.greeting.split(/\s*·\s*/);
  const period = hour < 6 ? '夜深了' : hour < 11 ? '早安' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';
  const greeting = salutation.replace(/^(早安|早上好|上午好|中午好|下午好|晚上好|晚安)(?=，)/,period);
  const enabledPacks = packs.filter(p => enabledPackIds.includes(p.manifest.id));
  const todo = enabledPacks.find(p => p.manifest.id === 'core-focus')?.cards.find(c => c.id === 'today-top3');
  const items = (todo?.data as ChecklistPayload | null)?.groups?.flatMap(g=>g.items) ?? [];
  const done = items.filter(item=>item.checked).length;
  const chat = (
    <button className="ask-button" data-tour="jarvis" type="button" onClick={onOpenJarvisChat} aria-label="打开贾维斯对话舱 (Cmd/Ctrl+K)">
      <Sparkles size={17} fill="currentColor" strokeWidth={1.6} />
      <span>问问贾维斯</span>
      {attachedCount ? <b>{attachedCount}</b> : <kbd><Command size={12} /> K</kbd>}
    </button>
  );

  return <>
    <header className="site-bar">
      <div className="bar-inner">
        <button type="button" className="brand" onClick={()=>onChangeCabin?.('desk')} aria-label="C-Zero LifeOS 首页">
          <img width="31" height="31" src="/mark.svg" alt="" />
          <strong>C-Zero</strong><span>LifeOS</span>
        </button>
        <nav className="site-tabs" role="tablist" aria-label="四大工作舱导航"
          style={{ '--tab-index': tabs.findIndex(tab => tab.id === activeCabin) } as React.CSSProperties}>
          {tabs.map(({ id, label, icon: Icon }) => (
            <button key={id} data-tour={id} type="button" role="tab" aria-selected={activeCabin===id}
              aria-label={label}
              title={id==='knowledge' && kbDocCount!==undefined ? kbDocCount+' 篇文档' :
                id==='connectors' && connectorsConfiguredCount!==undefined ? '已配置 '+connectorsConfiguredCount+' 个连接器' : label}
              onClick={()=>onChangeCabin?.(id)}>
              <Icon size={17} strokeWidth={1.85} />{label}
              {id === 'knowledge' && !!kbDocCount && <small>{kbDocCount}</small>}
              {id === 'connectors' && !!connectorsConfiguredCount && <small>{connectorsConfiguredCount}</small>}
            </button>
          ))}
        </nav>
        <div className="bar-tools">
          {activeCabin === 'desk' ? <span className="local-status" data-online={liveConnected}>
            <i />{liveConnected ? '本地在线' : '重新连接中'}
          </span> : chat}
          <button type="button" className="tool-icon" aria-label="手机扫码看" title="手机扫码看" onClick={onOpenLanQr}>
            {mobile ? <QrCode size={19} /> : <Smartphone size={19} strokeWidth={1.8} />}
          </button>
          <div className="profile-menu" ref={profileMenu}>
            <button type="button" className="profile-trigger" data-tour="profile" onClick={()=>setMenu(!menu)}
              aria-expanded={menu} aria-label="个人菜单">
              <span>{Array.from(profile.nickname).at(-1) || 'C'}</span>
              <ChevronDown size={14} />
            </button>
            {menu && <div className="menu-sheet" onClick={()=>setMenu(false)}>
              <strong>{profile.nickname}</strong>
              {profile.todayInsight && <p>{profile.todayInsight}</p>}
              <button type="button" onClick={onOpenPackManager}><Layers3 />板块管理</button>
              <button type="button" onClick={onOpenHobbyStudio}><Palette />定制爱好看板</button>
              <button type="button" onClick={onOpenFirstRunTour}><CircleHelp />新手引导</button>
              {enabledPacks.length>0 && <div className="menu-packs">
                {enabledPacks.map(p=><button type="button" key={p.manifest.id} onClick={()=>onSelectPack?.(p.manifest.id)}>
                  <i style={{background:'var(--cz-pack-'+(p.accentOverride??p.manifest.accentToken)+')'}} />
                  {p.customTitle||p.manifest.name}
                </button>)}
              </div>}
            </div>}
          </div>
        </div>
      </div>
    </header>
    {isDemoFallback && <div className="cz-demo-banner" role="status">当前正在预览内置示例空间 my-space.example</div>}
    {activeCabin==='desk' && <section className="desk-hero" aria-label="今日概览">
      <div className="hero-copy">
        <div className="hero-date">
          {night ? <Moon size={17} fill="currentColor" /> : <Sun size={19} fill="currentColor" />}
          <time>{now.toLocaleDateString('zh-CN',{month:'long',day:'numeric'})} {now.toLocaleDateString('zh-CN',{weekday:'long'})}</time>
          <i /> <time>{now.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})}</time>
        </div>
        <h1>{greeting}<svg className="rays" viewBox="0 0 36 36" aria-hidden="true">
          <path d="M5 14 9 3M13 20 26 10M17 29 31 27" fill="none" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round"/>
        </svg></h1>
        <p>{rest.join(' · ') || profile.todayInsight || '今天想完成什么？'}</p>
        {!mobile && chat}
      </div>
      <DeskScene enabled={enabledPackIds} onSelect={onSelectPack} completed={done} />
    </section>}
  </>;
};
