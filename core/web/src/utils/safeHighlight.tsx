import React from 'react';

const MARK_TAG_PATTERN = /<mark>([\s\S]*?)<\/mark>/gi;

/**
 * Safely renders a snippet containing `<mark>...</mark>` highlights into React nodes
 * WITHOUT ever using `dangerouslySetInnerHTML`.
 * Any other HTML tags (such as `<script>`, `<img onerror=...>`, etc.) remain plain escaped text.
 */
export function renderSafeHighlightedSnippet(snippet: string): React.ReactNode[] {
  if (!snippet) return [];

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyCounter = 0;

  const regex = new RegExp(MARK_TAG_PATTERN.source, 'gi');
  while ((match = regex.exec(snippet)) !== null) {
    const start = match.index;
    if (start > lastIndex) {
      nodes.push(snippet.slice(lastIndex, start));
    }
    const highlightedText = match[1];
    nodes.push(
      React.createElement(
        'mark',
        { key: `m-${keyCounter++}`, className: 'cz-kb-mark' },
        highlightedText
      )
    );
    lastIndex = start + match[0].length;
  }

  if (lastIndex < snippet.length) {
    nodes.push(snippet.slice(lastIndex));
  }

  return nodes;
}

/**
 * Strips `<mark>` tags so snippets can be attached cleanly to chat context chips.
 */
export function stripMarkTags(snippet: string): string {
  return snippet.replace(/<\/?mark>/gi, '');
}

/**
 * Validates external URLs so only http/https links can become clickable anchors.
 */
export function isSafeHttpUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return '尚未同步';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  const diffMs = Date.now() - parsed;
  if (diffMs < 0) {
    const minsAhead = Math.round(Math.abs(diffMs) / 60_000);
    if (minsAhead < 60) return `${minsAhead} 分钟后`;
    return new Date(parsed).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  }
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days} 天前`;
  return new Date(parsed).toLocaleDateString('zh-CN');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const CONNECTOR_LABELS: Record<string, { label: string; icon: string }> = {
  'email-imap': { label: '邮箱 IMAP', icon: '📧' },
  'local-docs': { label: '本地文档', icon: '📚' },
  'agent-logs': { label: 'AI 对话记录', icon: '🤖' },
  'industry-radar': { label: '行业雷达', icon: '📡' },
  'creator-accounts': { label: '自媒体', icon: '🎬' },
  'work-collab': { label: '办公协同', icon: '💼' },
  'chat-stream': { label: '对话流', icon: '💬' },
  'calendar-bills': { label: '日历账单', icon: '📅' }
};

export function getConnectorLabel(connectorId: string): { label: string; icon: string } {
  return CONNECTOR_LABELS[connectorId] ?? { label: connectorId, icon: '🔌' };
}
