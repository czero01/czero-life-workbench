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
