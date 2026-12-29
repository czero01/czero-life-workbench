import type { MarkdownNotePayload } from './molds.js';

function parseFrontmatterScalar(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    if (trimmed.startsWith('"')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (typeof parsed === 'string') {
          return parsed;
        }
      } catch {
        // Fall through to simple unquote
      }
    }
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineArray(rawValue: string): string[] {
  const trimmed = rawValue.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean);
      }
    } catch {
      const inner = trimmed.slice(1, -1).trim();
      if (!inner) return [];
      return inner
        .split(',')
        .map((item) => parseFrontmatterScalar(item))
        .filter(Boolean);
    }
  }
  if (!trimmed) return [];
  return trimmed
    .split(',')
    .map((item) => parseFrontmatterScalar(item))
    .filter(Boolean);
}

export function parseMarkdownNoteFile(
  raw: string,
  fallbackTitle?: string
): MarkdownNotePayload {
  const normalized = raw.replace(/\r\n/g, '\n');

  let title: string | undefined;
  let tags: string[] = [];
  let mood: string | undefined;
  let pinnedQuote: string | undefined;
  let updatedAt: string | undefined;
  let body = normalized;

  if (normalized.startsWith('---\n')) {
    const closingIdx = normalized.indexOf('\n---', 4);
    if (closingIdx !== -1) {
      const afterDash = normalized.slice(closingIdx + 4);
      if (afterDash === '' || afterDash.startsWith('\n')) {
        const fmBlock = normalized.slice(4, closingIdx);
        body = afterDash.startsWith('\n') ? afterDash.slice(1) : '';
        if (body.startsWith('\n')) {
          body = body.slice(1);
        }

        const lines = fmBlock.split('\n');
        let currentArrayKey: string | null = null;
        for (const line of lines) {
          if (currentArrayKey && /^\s+-\s+/.test(line)) {
            const itemVal = parseFrontmatterScalar(line.replace(/^\s+-\s+/, ''));
            if (itemVal && currentArrayKey === 'tags') {
              tags.push(itemVal);
            }
            continue;
          }

          const match = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
          if (!match) {
            currentArrayKey = null;
            continue;
          }

          const [, key, rawVal] = match;
          currentArrayKey = null;

          if (key === 'title') {
            const val = parseFrontmatterScalar(rawVal);
            if (val) title = val;
          } else if (key === 'tags') {
            if (rawVal.trim() === '') {
              currentArrayKey = 'tags';
            } else {
              tags = parseInlineArray(rawVal);
            }
          } else if (key === 'mood') {
            const val = parseFrontmatterScalar(rawVal);
            if (val) mood = val;
          } else if (key === 'pinnedQuote') {
            const val = parseFrontmatterScalar(rawVal);
            if (val) pinnedQuote = val;
          } else if (key === 'updatedAt') {
            const val = parseFrontmatterScalar(rawVal);
            if (val) updatedAt = val;
          }
        }
      }
    }
  }

  const content = body.trimEnd();

  const result: MarkdownNotePayload = {
    content,
    tags
  };

  if (title !== undefined) {
    result.title = title;
  } else if (fallbackTitle !== undefined) {
    result.title = fallbackTitle;
  }
  if (mood !== undefined) {
    result.mood = mood;
  }
  if (pinnedQuote !== undefined) {
    result.pinnedQuote = pinnedQuote;
  }
  if (updatedAt !== undefined) {
    result.updatedAt = updatedAt;
  }

  return result;
}

export function serializeMarkdownNoteFile(payload: MarkdownNotePayload): string {
  const fmLines: string[] = [];

  if (payload.title !== undefined && payload.title !== '') {
    fmLines.push(`title: ${JSON.stringify(payload.title)}`);
  }
  if (payload.tags && payload.tags.length > 0) {
    fmLines.push(`tags: ${JSON.stringify(payload.tags)}`);
  }
  if (payload.mood !== undefined && payload.mood !== '') {
    fmLines.push(`mood: ${JSON.stringify(payload.mood)}`);
  }
  if (payload.pinnedQuote !== undefined && payload.pinnedQuote !== '') {
    fmLines.push(`pinnedQuote: ${JSON.stringify(payload.pinnedQuote)}`);
  }
  if (payload.updatedAt !== undefined && payload.updatedAt !== '') {
    fmLines.push(`updatedAt: ${JSON.stringify(payload.updatedAt)}`);
  }

  const body = (payload.content ?? '').replace(/\r\n/g, '\n').trimEnd();
  if (fmLines.length === 0) {
    return body.length > 0 ? `${body}\n` : '';
  }

  if (body.length === 0) {
    return `---\n${fmLines.join('\n')}\n---\n`;
  }

  return `---\n${fmLines.join('\n')}\n---\n\n${body}\n`;
}
