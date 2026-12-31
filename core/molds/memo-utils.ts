import type { GalleryShelfPayload } from '../schema/molds.js';

export type MemoItem = GalleryShelfPayload['items'][number];

export const MEMO_PRESET_CATEGORIES = ['日常', '人脉', '会议', '灵感', '事项'] as const;
export type MemoPresetCategory = (typeof MEMO_PRESET_CATEGORIES)[number];

export const MEMO_CATEGORY_TONES: Readonly<Record<string, string>> = {
  日常: 'slate',
  人脉: 'coral',
  会议: 'indigo',
  灵感: 'plum',
  事项: 'teal'
};

export function getMemoCategoryTone(category: string): string {
  return MEMO_CATEGORY_TONES[category.trim()] ?? 'amber';
}

export function getMemoTimestamp(item: MemoItem): number {
  const raw = item.updatedAt ?? item.createdAt;
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function sortMemoItems(
  items: readonly MemoItem[],
  mode: 'pinned-updated' | 'created' = 'pinned-updated'
): MemoItem[] {
  return items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      if (mode === 'pinned-updated') {
        const pinDiff = Number(Boolean(b.item.pinned)) - Number(Boolean(a.item.pinned));
        if (pinDiff !== 0) return pinDiff;
      }
      const timeA =
        mode === 'created'
          ? Date.parse(a.item.createdAt ?? a.item.updatedAt ?? '') || 0
          : getMemoTimestamp(a.item);
      const timeB =
        mode === 'created'
          ? Date.parse(b.item.createdAt ?? b.item.updatedAt ?? '') || 0
          : getMemoTimestamp(b.item);
      if (timeB !== timeA) return timeB - timeA;
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

export function stripMarkdownPreview(raw?: string, maxLen = 110): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/\r\n/g, '\n')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[-*+]\s+/gm, '· ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen).trimEnd()}…`;
}

export function formatMemoDateShort(raw?: string): string {
  if (!raw) return '';
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return raw.slice(0, 10);
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  if (sameDay) {
    return `今天 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  if (d.getFullYear() === now.getFullYear()) {
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function toLocalDateTimeInputValue(raw?: string): string {
  if (!raw) return '';
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function localDateTimeInputToIso(localValue: string): string | null {
  const trimmed = localValue.trim();
  if (!trimmed) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(trimmed);
  if (match) {
    const d = new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      match[6] ? Number(match[6]) : 0,
      0
    );
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

export interface MemoReminderLabel {
  text: string;
  state: 'upcoming' | 'soon' | 'due';
  timestampMs: number;
}

export function formatMemoReminderLabel(
  raw?: string,
  nowMs = Date.now()
): MemoReminderLabel | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;

  const d = new Date(ms);
  const now = new Date(nowMs);
  const startOfDay = (dt: Date) =>
    new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(d) - startOfDay(now)) / (24 * 60 * 60 * 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  let text: string;
  if (dayDiff === 0) {
    text = `今天 ${hm}`;
  } else if (dayDiff === 1) {
    text = `明天 ${hm}`;
  } else if (dayDiff === 2) {
    text = `后天 ${hm}`;
  } else if (dayDiff === -1) {
    text = `昨天 ${hm}`;
  } else if (d.getFullYear() === now.getFullYear()) {
    text = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  } else {
    text = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  }

  const diffMs = ms - nowMs;
  const state: MemoReminderLabel['state'] =
    diffMs <= 0 ? 'due' : diffMs <= 60 * 60 * 1000 ? 'soon' : 'upcoming';

  return { text, state, timestampMs: ms };
}

export interface QuickReminderOption {
  id: string;
  label: string;
  value: string;
}

export function buildQuickReminderOptions(now = new Date()): QuickReminderOption[] {
  const baseMs = Math.ceil(now.getTime() / 60_000) * 60_000;
  const options: QuickReminderOption[] = [];
  const seen = new Set<string>();

  const pushOption = (id: string, label: string, dt: Date) => {
    if (dt.getTime() <= now.getTime() + 30_000) return;
    const value = toLocalDateTimeInputValue(dt.toISOString());
    if (!value || seen.has(value)) return;
    seen.add(value);
    options.push({ id, label, value });
  };

  pushOption('15m', '15 分钟后', new Date(baseMs + 15 * 60_000));
  pushOption('1h', '1 小时后', new Date(baseMs + 60 * 60_000));

  const today18 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 18, 0, 0, 0);
  const today20 = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 20, 0, 0, 0);
  if (today18.getTime() > now.getTime() + 15 * 60_000) {
    pushOption('today-18', '今天 18:00', today18);
  } else if (today20.getTime() > now.getTime() + 15 * 60_000) {
    pushOption('today-20', '今晚 20:00', today20);
  }

  const tomorrow9 = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
  pushOption('tomorrow-9', '明天 09:00', tomorrow9);

  if (options.length < 4) {
    const tomorrow14 = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 14, 0, 0, 0);
    pushOption('tomorrow-14', '明天 14:00', tomorrow14);
  }

  return options.slice(0, 4);
}
