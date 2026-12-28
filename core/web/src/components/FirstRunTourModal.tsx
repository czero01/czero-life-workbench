import {
  ArrowRight,
  BookOpen,
  Cable,
  Check,
  CircleUserRound,
  Layers3,
  LayoutDashboard,
  LayoutGrid,
  Search,
  Settings,
  Sparkles
} from 'lucide-react';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fetchDoctorReport, fetchLocalClis, seedDemoSandbox } from '../hooks/useV2Api.js';
import type { CabinId } from '../types/v2.js';
import '../styles/tour.css';

export interface FirstRunTourModalProps {
  activeCabin: CabinId;
  mobile: boolean;
  kbDocCount: number;
  onClose: () => void;
  onSeededDemo: () => void;
  onOpenConnectorWizard: (connectorId: string) => void;
  onTryKnowledgeSearch: (query: string) => void;
}

const steps = {
  jarvis: {
    icon: Sparkles,
    title: '和贾维斯聊聊',
    text: '点高亮按钮，打字或用语音问一句「今天有哪些事需要我跟进？」'
  },
  layout: {
    icon: LayoutDashboard,
    title: '调整卡片位置',
    text: '开启网格编排，拖动卡片或用箭头调整顺序。把常用的放在最前面，改动会自动保存。'
  },
  packs: {
    icon: Layers3,
    title: '挑选你的板块',
    text: '在这里添加或隐藏板块，也能单独选择要显示在看板上的卡片。'
  },
  desk: {
    icon: LayoutGrid,
    title: '回到工作台',
    text: '在看板上勾选待办、查看进度。用「网格编排」调整卡片顺序。'
  },
  connectors: {
    icon: Cable,
    title: '接入常用资料',
    text: '连接数据源后，资料会同步到本地知识库。选一种试试，也可以稍后再设置。'
  },
  knowledge: {
    icon: BookOpen,
    title: '用关键词找原文',
    text: '搜索邮件和笔记，点开结果查看原文，或带着这段资料继续问贾维斯。'
  },
  autopilot: {
    icon: Settings,
    title: '工作台设置',
    text: '在这里设置每日晨报，检查运行环境和本机 AI 引擎，或复制 MCP 客户端配置。'
  },
  profile: {
    icon: CircleUserRound,
    title: '随时回来看看',
    text: '点头像可以定制爱好看板、打开常用板块，也能随时重看新手引导。'
  }
};

const sources = [
  ['email-imap', '邮箱'],
  ['local-docs', '本地文件'],
  ['industry-radar', '行业雷达']
] as const;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

// Measure the actual button, including responsive changes to its label and badges.
function positionTip(button: HTMLElement, ring: HTMLElement, tip: HTMLElement) {
  const { clientWidth: width, clientHeight: height } = document.documentElement;
  const dock = document.querySelector<HTMLElement>('.site-tabs');
  const floating = dock && getComputedStyle(dock).position === 'fixed';
  const dockTarget = floating && dock.contains(button);
  const visibleBottom = floating && !dockTarget ? dock.getBoundingClientRect().top : height;
  const pad = 6;
  const margin = 14;
  const gap = 24;
  const w = tip.offsetWidth;
  const contentHeight = tip.lastElementChild!.scrollHeight;
  let rect = button.getBoundingClientRect();
  const fitsRight = rect.right + gap + w + margin <= width;
  const fitsLeft = rect.left - gap - w >= margin;
  const needsRoom = Math.max(rect.top, height - rect.bottom) < contentHeight + gap + margin;
  const preferSide = button.dataset.tour === 'jarvis' || !!button.closest('.work-rail') || needsRoom;
  const side = preferSide && (fitsRight || fitsLeft);

  // Keep both the button and the controls in view, even on short landscape screens.
  if (!dockTarget && (rect.top < 8 || rect.bottom > visibleBottom - 8 || (!side && needsRoom))) {
    const center = (visibleBottom - rect.height) / 2;
    const top = side ? center : clamp(center, margin, height - rect.height - gap - margin - contentHeight);
    if (height > 0 && Math.abs(rect.top - top) > 1) {
      window.scrollBy({ top: rect.top - top, behavior: 'instant' });
      rect = button.getBoundingClientRect();
    }
  }
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  Object.assign(ring.style, {
    left: rect.left - pad + 'px',
    top: rect.top - pad + 'px',
    width: rect.width + 2 * pad + 'px',
    height: rect.height + 2 * pad + 'px'
  });

  const above = rect.top - gap - margin;
  const below = height - rect.bottom - gap - margin;
  const up = !side && below < contentHeight && above > below;
  const available = side ? height - 2 * margin : up ? above : below;
  tip.style.maxHeight = Math.max(0, available) + 'px';
  const h = tip.offsetHeight;
  const x = side
    ? fitsRight
      ? rect.right + gap
      : rect.left - gap - w
    : clamp(cx - w / 2, margin, width - margin - w);
  const y = side
    ? clamp(cy - h / 2, margin, height - margin - h)
    : up
      ? rect.top - gap - h
      : rect.bottom + gap;
  tip.dataset.side = side ? (fitsRight ? 'right' : 'left') : up ? 'above' : 'below';
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
  tip.style.setProperty('--tip-arrow', clamp(side ? cy - y : cx - x, 22, (side ? h : w) - 22) + 'px');
}

export const FirstRunTourModal: React.FC<FirstRunTourModalProps> = ({
  activeCabin,
  mobile,
  kbDocCount,
  onClose,
  onSeededDemo,
  onOpenConnectorWizard,
  onTryKnowledgeSearch
}) => {
  const order: (keyof typeof steps)[] = ['jarvis'];
  if (activeCabin === 'desk') order.push('layout', 'packs');
  else order.push('desk');
  order.push('connectors', 'knowledge', 'autopilot', 'profile');

  const [index, setIndex] = useState(0);
  const id = order[index];
  const { icon: Icon, title, text } = steps[id];
  const last = index === order.length - 1;
  const ring = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const target = useRef<HTMLButtonElement | null>(null);
  const launched = useRef(false);
  const [readiness, setReadiness] = useState('');
  const [seeding, setSeeding] = useState(false);
  const [seededCount, setSeededCount] = useState<number>();
  const [error, setError] = useState('');
  const documents = seededCount ?? kbDocCount;

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([fetchDoctorReport(), fetchLocalClis()]).then(([doctor, cli]) => {
      if (cancelled) return;
      const details = [];
      if (doctor.status === 'fulfilled') {
        const { pass, total } = doctor.value.summary;
        details.push(`本机检查 ${pass}/${total} 项通过`);
      }
      if (cli.status === 'fulfilled') {
        const names = cli.value.clis.filter((c) => c.available).map((c) => c.name);
        details.push(names.length ? names.join(' / ') : '未检测到可用 CLI');
      }
      setReadiness(details.join(' · '));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useLayoutEffect(() => {
    const origin = document.activeElement;
    const y = window.scrollY;
    return () => {
      if (launched.current) return;
      const launcher =
        origin instanceof HTMLButtonElement && origin.isConnected
          ? origin
          : document.querySelector<HTMLElement>('[data-tour="profile"]');
      launcher?.focus({ preventScroll: true });
      if (window.scrollY !== y) window.scrollTo({ top: y, behavior: 'instant' });
    };
  }, []);

  useLayoutEffect(() => {
    const button = document.querySelector<HTMLButtonElement>(`[data-tour="${id}"]`);
    const bubble = tip.current!;
    const outline = ring.current!;
    if (!button) {
      next.current?.click();
      return;
    }
    // A long pack list can scroll the desktop navigation out of the rail's viewport.
    if (button.closest('.rail-scroll')) {
      button.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
    }
    target.current = button;
    const previousDescription = button.getAttribute('aria-describedby');
    button.setAttribute('aria-describedby', 'tour-description');
    const follow = () => positionTip(button, outline, bubble);
    follow();
    next.current?.focus({ preventScroll: true });
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(follow) : null;
    observer?.observe(button);
    observer?.observe(bubble);
    observer?.observe(document.body);
    window.addEventListener('resize', follow);
    window.addEventListener('scroll', follow, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', follow);
      window.removeEventListener('scroll', follow, true);
      if (previousDescription) button.setAttribute('aria-describedby', previousDescription);
      else button.removeAttribute('aria-describedby');
    };
  }, [id, mobile]);

  useEffect(() => {
    const click = (event: MouseEvent) => {
      if (tip.current?.contains(event.target as Node)) return;
      // Let a click on the highlighted button reach its normal React handler.
      if (target.current?.contains(event.target as Node) && !seeding) {
        launched.current = true;
      } else {
        event.preventDefault();
        event.stopPropagation();
      }
      if (!seeding) onClose();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'Tab') {
        const controls = [
          target.current!,
          ...tip.current!.querySelectorAll<HTMLButtonElement>('button:enabled')
        ];
        const at = controls.indexOf(document.activeElement as HTMLButtonElement);
        controls[(at + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
      } else if (!seeding && event.key === 'Escape') onClose();
      else if (!seeding && event.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1));
      else if (!seeding && event.key === 'ArrowRight') next.current?.click();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('click', click, true);
    window.addEventListener('keydown', keydown, true);
    return () => {
      window.removeEventListener('click', click, true);
      window.removeEventListener('keydown', keydown, true);
    };
  }, [onClose, seeding]);

  async function seed() {
    setSeeding(true);
    setError('');
    try {
      const result = await seedDemoSandbox({ enableJarvisPack: true });
      setSeededCount(result.kbStats?.totalDocuments ?? result.seededCount);
      onSeededDemo();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSeeding(false);
    }
  }

  function launch(action: () => void) {
    launched.current = true;
    onClose();
    action();
  }

  return (
    <div className="cz-guide" data-step={id}>
      <div className="cz-guide-ring" ref={ring} aria-hidden="true" />
      <div
        className="cz-guide-tip"
        ref={tip}
        role="dialog"
        aria-label="新手初次使用引导"
        aria-describedby="tour-description"
      >
        <span className="cz-sr-only" role="status" aria-atomic="true">
          第 {index + 1} 步，共 {order.length} 步。{title}。{text}
        </span>
        <div className="cz-guide-inner" key={id}>
          <div className="cz-guide-heading">
            <Icon size={19} aria-hidden="true" />
            <h2>{title}</h2>
            <button type="button" aria-label="跳过引导" disabled={seeding} onClick={onClose}>
              跳过
            </button>
          </div>
          <p id="tour-description">{text}</p>
          {id === 'connectors' && (
            <div className="cz-guide-shortcuts">
              {sources.map(([key, name]) => (
                <button type="button" key={key} onClick={() => launch(() => onOpenConnectorWizard(key))}>
                  {name}
                </button>
              ))}
            </div>
          )}
          {id === 'knowledge' && (
            <>
              {documents > 0 ? (
                <small>已收录 {documents} 篇文档</small>
              ) : (
                <small>载入演示数据会同时启用贾维斯板块。</small>
              )}
              <div className="cz-guide-shortcuts">
                {!documents && (
                  <button type="button" onClick={seed} disabled={seeding}>
                    {seeding ? '正在载入…' : '载入 16 条演示数据'}
                  </button>
                )}
                {documents > 0 && (
                  <button type="button" onClick={() => launch(() => onTryKnowledgeSearch('报价单'))}>
                    <Search size={14} />
                    试搜「报价单」
                  </button>
                )}
              </div>
              {error && <small role="alert">{error}</small>}
            </>
          )}
          {id === 'autopilot' && readiness && <small>{readiness}</small>}
          <div className="cz-guide-footer">
            <div
              className="cz-guide-progress"
              aria-label={`第 ${index + 1} 步，共 ${order.length} 步`}
              role="img"
            >
              {order.map((name) => (
                <i key={name} aria-current={name === id ? 'step' : undefined} />
              ))}
            </div>
            {index > 0 && (
              <button type="button" disabled={seeding} onClick={() => setIndex(index - 1)}>
                上一步
              </button>
            )}
            <button
              ref={next}
              type="button"
              className="cz-guide-next"
              disabled={seeding}
              onClick={() => (last ? onClose() : setIndex(index + 1))}
            >
              {last ? (
                <>
                  完成 <Check size={15} />
                </>
              ) : (
                <>
                  下一步 <ArrowRight size={15} />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
