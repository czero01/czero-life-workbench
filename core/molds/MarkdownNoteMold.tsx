import React from 'react';
import type { MarkdownNotePayload } from '../schema/molds.js';

export interface MarkdownNoteMoldProps {
  data: MarkdownNotePayload;
  compact?: boolean;
}

function renderInlineMarkdown(text: string, keyPrefix: string): React.ReactNode[] {
  const tokenRegex = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let tokenIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${tokenIdx++}`;
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code key={key} className="cz-md-inline-code">
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (linkMatch) {
        parts.push(
          <a
            key={key}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="cz-md-link"
            onClick={(e) => e.stopPropagation()}
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        parts.push(token);
      }
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function renderMarkdownBlocks(content: string, compact: boolean): React.ReactNode[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];
  let blockKey = 0;

  const flushList = () => {
    if (listItems.length === 0) return;
    const key = `list-${blockKey++}`;
    blocks.push(
      <ul key={key} className="cz-md-list">
        {(compact ? listItems.slice(0, 3) : listItems).map((item, idx) => (
          <li key={`${key}-${idx}`}>{renderInlineMarkdown(item, `${key}-${idx}`)}</li>
        ))}
      </ul>
    );
    listItems = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      listItems.push(trimmed.replace(/^[-*]\s+/, ''));
      continue;
    }

    flushList();
    const key = `blk-${blockKey++}`;

    if (trimmed.startsWith('### ')) {
      blocks.push(
        <h4 key={key} className="cz-md-h3">
          {renderInlineMarkdown(trimmed.slice(4), key)}
        </h4>
      );
    } else if (trimmed.startsWith('## ')) {
      blocks.push(
        <h3 key={key} className="cz-md-h2">
          {renderInlineMarkdown(trimmed.slice(3), key)}
        </h3>
      );
    } else if (trimmed.startsWith('# ')) {
      blocks.push(
        <h2 key={key} className="cz-md-h1">
          {renderInlineMarkdown(trimmed.slice(2), key)}
        </h2>
      );
    } else if (trimmed.startsWith('> ')) {
      blocks.push(
        <blockquote key={key} className="cz-md-quote">
          {renderInlineMarkdown(trimmed.slice(2), key)}
        </blockquote>
      );
    } else {
      blocks.push(
        <p key={key} className="cz-md-p">
          {renderInlineMarkdown(trimmed, key)}
        </p>
      );
    }
  }

  flushList();
  return compact ? blocks.slice(0, 4) : blocks;
}

export const MarkdownNoteMold: React.FC<MarkdownNoteMoldProps> = ({
  data,
  compact = false
}) => {
  return (
    <div className="cz-mold cz-markdown-mold" data-mold="markdown-note">
      {(data.mood || data.tags.length > 0) && (
        <div className="cz-md-meta-row">
          {data.mood && (
            <span className="cz-md-mood">
              <span className="cz-md-mood-dot" aria-hidden="true" />
              心境 · {data.mood}
            </span>
          )}
          {data.tags.map((tag) => (
            <span key={tag} className="cz-md-tag">
              #{tag}
            </span>
          ))}
        </div>
      )}

      {data.pinnedQuote && (!compact || !data.content.trim()) && (
        <div className="cz-md-pinned-quote">
          <span className="cz-md-quote-mark" aria-hidden="true">“</span>
          <span>“{data.pinnedQuote}”</span>
        </div>
      )}

      <div className={`cz-md-content${compact ? ' is-compact' : ''}`}>
        {renderMarkdownBlocks(data.content, compact)}
      </div>
    </div>
  );
};
