import type { ResolvedPack } from '../../../schema/workbench.js';
import type {
  ChecklistPayload,
  HeatmapStreakPayload,
  MarkdownNotePayload
} from '../../../schema/molds.js';
import {
  BookOpen,
  Fingerprint,
  Lightbulb,
  ScanLine,
  Target,
  Telescope,
  type LucideIcon
} from 'lucide-react';

export interface BriefItem {
  label: string;
  icon: LucideIcon;
  value: string;
  unit: string;
  summary: string;
  detail: string;
  prompt: string;
}

// Read the same snapshot as the board. No chat request or separate copy of private data.
function packItem(pack: ResolvedPack): BriefItem {
  const label = pack.customTitle || pack.manifest.name;
  if (pack.manifest.id === 'core-focus') {
    const card = pack.cards.find((c) => c.id === 'today-top3' && c.mold === 'checklist-card');
    const items = (card?.data as ChecklistPayload | null)?.groups.flatMap((g) => g.items) ?? [];
    const pending = items.filter((item) => !item.checked);
    const next = pending.find((item) => item.priority === 'high') ?? pending[0];
    return {
      label: pack.customTitle || '今日主焦',
      icon: Target,
      value: String(pending.length),
      unit: '件待办',
      summary: items.length ? (pending.length ? pending.length + ' 件待办' : '今日已完成') : '暂无待办',
      detail: next
        ? [next.meta, next.text].filter(Boolean).join('  ·  ')
        : items.length
          ? '今天的 ' + items.length + ' 件事都已完成。'
          : '今天还没有安排，想先做点什么？',
      prompt: pending.length
        ? '结合今天还没完成的待办，帮我排一下优先级，先从哪一步开始？'
        : '帮我回顾今天的进度，为下一步安排优先级。'
    };
  }
  if (pack.manifest.id === 'core-review') {
    const card = pack.cards.find((c) => c.mold === 'heatmap-streak');
    const heat = card?.data as HeatmapStreakPayload | null;
    const recent = heat?.entries.slice(-14) ?? [];
    const active = recent.filter((d) => d.count > 0).length;
    return {
      label: pack.customTitle || '活跃足迹',
      icon: Fingerprint,
      value: String(heat?.currentStreak ?? '—'),
      unit: '天连续打卡',
      summary: heat ? '连续 ' + heat.currentStreak + ' 天' : '暂无打卡',
      detail: recent.length
        ? '最近 ' + recent.length + ' 个记录日中，有 ' + active + ' 天留下了足迹。'
        : '还没有打卡记录。',
      prompt: '从最近两周的活跃记录里，找出我最稳定的习惯和最容易中断的环节。'
    };
  }
  if (pack.manifest.id === 'core-inbox') {
    const card = pack.cards.find((c) => c.id === 'quick-inbox' && c.mold === 'markdown-note');
    const note = card?.data as MarkdownNotePayload | null;
    const rawLines = (note?.content ?? '').split(/\r?\n/);
    const bullets = rawLines
      .map((line) => line.trim())
      .filter((line) => /^(?:[-*+]|\d+\.)\s+\S/.test(line))
      .map((line) => line.replace(/^(?:[-*+]|\d+\.)\s+/, '').trim());
    const meaningfulLines = rawLines
      .map((line) => line.trim())
      .filter((line) => {
        if (!line) return false;
        if (/^#{1,6}\s*/.test(line)) return false;
        if (/^[-*_]{3,}$/.test(line)) return false;
        if (/^(?:[-*+]|\d+\.)\s*$/.test(line)) return false;
        if (card?.title && line === card.title.trim()) return false;
        return true;
      });
    const entries = bullets.length > 0 ? bullets : meaningfulLines;
    return {
      label: pack.customTitle || '灵感速记',
      icon: Lightbulb,
      value: String(entries.length),
      unit: '条灵感',
      summary: entries.length + ' 条灵感',
      detail: entries[0] || '收件箱还是空的，记下第一个想法吧。',
      prompt: '整理灵感速记收件箱，把相近的想法归类，找出最值得推进的一个。'
    };
  }
  const available = pack.cards.filter((c) => c.data !== null && c.data !== undefined);
  return {
    label,
    icon: ScanLine,
    value: String(available.length),
    unit: '张卡片',
    summary: available.length + ' 张卡片',
    detail: available.map((c) => c.title).join('  ·  ') || '还没有可用的卡片。',
    prompt: '看看「' + label + '」板块的最新记录，帮我总结进展，列出下一步可以做的事。'
  };
}

export function jarvisBrief(packs: ResolvedPack[], count?: number): BriefItem[] {
  const order = ['core-focus', 'core-inbox', 'core-jarvis'];
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  const items = [...packs]
    .sort((a, b) => rank(a.manifest.id) - rank(b.manifest.id))
    .slice(0, 3)
    .map(packItem);
  if (items.length < 3)
    items.push({
      label: '工作台',
      icon: Telescope,
      value: String(packs.length),
      unit: '个板块',
      summary: packs.length + ' 个板块',
      detail: packs.map((p) => p.customTitle || p.manifest.name).join('  ·  ') || '暂无已启用的板块',
      prompt: '根据我的工作台，整理一份今天的简报。'
    });
  if (items.length < 3) {
    const total = packs.reduce((n, p) => n + p.cards.filter((c) => c.data).length, 0);
    items.push({
      label: '我的卡片',
      icon: ScanLine,
      value: String(total),
      unit: '张卡片',
      summary: total + ' 张卡片',
      detail: '看板中有 ' + total + ' 张卡片可以查看。',
      prompt: '帮我梳理工作台卡片，找出可以一起处理的事。'
    });
  }
  const kb: BriefItem = {
    label: '个人知识库',
    icon: BookOpen,
    value: String(count ?? '—'),
    unit: '篇文档',
    summary: count === undefined ? '统计中' : count ? count + ' 篇文档' : '待接入',
    detail:
      count === undefined
        ? '等待本地索引返回统计。'
        : count
          ? '从知识库选择原文，可以带着引用继续提问。'
          : '导入第一篇笔记后，就可以在这里检索它。',
    prompt:
      count === 0
        ? '我想搭建个人知识库。根据我已启用的工作台板块，建议我先整理哪些资料？'
        : '检索我的个人知识库，找出与下面这个主题相关的原文并注明出处。主题是'
  };
  return [items[0] ?? kb, items[1] ?? kb, kb, items[2] ?? kb];
}
