import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Flame,
  Info,
  Lightbulb,
  Link2,
  Sparkles,
  User
} from 'lucide-react';
import { copyTextToClipboard } from '../hooks/useV2Api.js';

/* =========================================================
   Pure Text Sanitization, Frontmatter & Dialogue Helpers
   (Zero dangerouslySetInnerHTML · Safe for Reader & Explorer)
   ========================================================= */

const NOISE_XML_TAGS = [
  'SYSTEM_MESSAGE',
  'ADDITIONAL_METADATA',
  'environment_context',
  'INSTRUCTIONS',
  'user_rules',
  'skills',
  'subagents',
  'turn_aborted',
  'available_skills',
  'attached_context',
  'identity',
  'artifacts',
  'guidelines',
  'work_efficiently',
  'communication_style',
  'messaging',
  'swarm_worker',
  'user_information',
  'conversation_transcript'
] as const;

const NOISE_PAIRED_REGEX = new RegExp(
  `<(${NOISE_XML_TAGS.join('|')})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>`,
  'gi'
);
const NOISE_UNCLOSED_REGEX = new RegExp(
  `<(${NOISE_XML_TAGS.join('|')})(?:\\s[^>]*)?>[\\s\\S]*$`,
  'gi'
);
const NOISE_ORPHAN_TAG_REGEX = new RegExp(
  `<\\/?(${NOISE_XML_TAGS.join('|')})(?:\\s[^>]*)?>`,
  'gi'
);
const USER_REQUEST_TAG_REGEX = /<\/?USER_REQUEST(?:\s[^>]*)?>/gi;
const BASE64_DATA_URI_REGEX = /data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]{80,}/gi;

/**
 * Strips internal agent XML protocol blocks and unwraps <USER_REQUEST>...</USER_REQUEST>
 * so even legacy already-indexed agent-logs become cleanly readable.
 */
export function stripProtocolNoiseXml(raw: string): string {
  if (!raw) return '';
  let text = raw.replace(/\r\n?/g, '\n');
  text = text.replace(NOISE_PAIRED_REGEX, '\n');
  text = text.replace(NOISE_UNCLOSED_REGEX, '\n');
  text = text.replace(NOISE_ORPHAN_TAG_REGEX, '');
  text = text.replace(USER_REQUEST_TAG_REGEX, '');
  text = text.replace(BASE64_DATA_URI_REGEX, '[内嵌二进制数据已省略]');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

export interface FrontmatterEntry {
  key: string;
  label: string;
  values: string[];
  isTag?: boolean;
}

const FRONTMATTER_LABEL_MAP: Readonly<Record<string, string>> = {
  tags: '标签',
  tag: '标签',
  aliases: '别名',
  alias: '别名',
  date: '日期',
  created: '创建',
  created_at: '创建',
  updated: '更新',
  updated_at: '更新',
  author: '作者',
  status: '状态',
  category: '分类',
  type: '类型',
  source: '来源',
  project: '项目',
  rating: '评分'
};

const FRONTMATTER_HIDDEN_KEYS = new Set([
  'id',
  'docid',
  'externalid',
  'connectorid',
  'sourcetype',
  'canonicalpath',
  'contenthash',
  'syncedat'
]);

function cleanYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Extracts leading YAML frontmatter (`--- ... ---`) into structured pills and body text.
 */
export function parseFrontmatter(content: string): {
  metadata: FrontmatterEntry[];
  body: string;
} {
  const normalized = content.replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!match) {
    return { metadata: [], body: normalized };
  }

  const yamlBlock = match[1];
  const body = normalized.slice(match[0].length);
  const metadata: FrontmatterEntry[] = [];
  const lines = yamlBlock.split('\n');

  let currentEntry: FrontmatterEntry | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Multi-line YAML array item (`  - item`)
    const listMatch = /^-\s+(.+)$/.exec(trimmed);
    if (listMatch && currentEntry) {
      const val = cleanYamlScalar(listMatch[1]);
      if (val) currentEntry.values.push(val);
      continue;
    }

    const kvMatch = /^([A-Za-z0-9_\u4e00-\u9fff-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (!kvMatch) {
      currentEntry = null;
      continue;
    }

    const rawKey = kvMatch[1].trim();
    const lowerKey = rawKey.toLowerCase();
    const rawVal = kvMatch[2].trim();

    if (FRONTMATTER_HIDDEN_KEYS.has(lowerKey)) {
      currentEntry = null;
      continue;
    }

    const isTag = lowerKey === 'tags' || lowerKey === 'tag';
    const label = FRONTMATTER_LABEL_MAP[lowerKey] ?? rawKey;
    const values: string[] = [];

    if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      const inner = rawVal.slice(1, -1);
      for (const part of inner.split(',')) {
        const cleaned = cleanYamlScalar(part).replace(/^#/, '');
        if (cleaned) values.push(cleaned);
      }
    } else if (rawVal) {
      const cleaned = cleanYamlScalar(rawVal);
      if (isTag && cleaned.includes(',')) {
        for (const part of cleaned.split(',')) {
          const item = part.trim().replace(/^#/, '');
          if (item) values.push(item);
        }
      } else if (cleaned) {
        values.push(isTag ? cleaned.replace(/^#/, '') : cleaned);
      }
    }

    const entry: FrontmatterEntry = { key: rawKey, label, values, isTag };
    metadata.push(entry);
    currentEntry = entry;
  }

  return {
    metadata: metadata.filter((m) => m.values.length > 0),
    body
  };
}

/**
 * Cleans Markdown punctuation, YAML frontmatter, and residual agent XML noise from
 * card preview snippets while preserving `<mark>...</mark>` highlight tags for SafeHighlight.
 */
export function cleanSnippetForPreview(raw: string, preserveMarks = true): string {
  if (!raw) return '';

  const OPEN_TOKEN = 'CZEROMARKOPENX9Q';
  const CLOSE_TOKEN = 'CZEROMARKCLOSEX9Q';

  let text = raw.replace(/\r\n?/g, '\n');

  if (preserveMarks) {
    text = text.replace(/<mark>/gi, OPEN_TOKEN).replace(/<\/mark>/gi, CLOSE_TOKEN);
  } else {
    text = text.replace(/<\/?mark>/gi, '');
  }

  // Drop leading frontmatter if snippet begins with YAML header
  text = text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '');

  // Strip noisy XML protocol blocks & unwrap USER_REQUEST
  text = stripProtocolNoiseXml(text);

  // Strip fenced code block markers while keeping concise content
  text = text.replace(/```[a-zA-Z0-9_+-]*\n?/g, ' ').replace(/~~~/g, ' ');

  // Strip Obsidian callout markers & blockquote/heading/rule punctuation
  text = text
    .replace(/^\s*>\s*\[![A-Za-z0-9_-]+\][+-]?\s*/gm, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*_]{3,}\s*$/gm, ' ')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '');

  // Convert Obsidian WikiLinks and Markdown links into readable labels
  text = text
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

  // Strip inline emphasis, strike, inline code backticks, and table pipes
  text = text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\|/g, ' ');

  // Collapse whitespace cleanly
  text = text.replace(/\s+/g, ' ').trim();

  if (preserveMarks) {
    text = text.replaceAll(OPEN_TOKEN, '<mark>').replaceAll(CLOSE_TOKEN, '</mark>');
  }

  return text;
}

export function cleanDocTitle(raw: string): string {
  if (!raw) return '';
  const cleaned = stripProtocolNoiseXml(raw)
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || raw.trim();
}

/* =========================================================
   Agent-Logs Dialogue Turn Parser
   ========================================================= */

export interface AgentDialogueTurn {
  role: 'user' | 'assistant';
  label: string;
  content: string;
}

export interface ParsedAgentDialogue {
  preamble: string;
  turns: AgentDialogueTurn[];
  omittedNoiseCount: number;
}

const TURN_HEADER_PATTERNS: ReadonlyArray<{
  role: 'user' | 'assistant';
  label: string;
  regex: RegExp;
}> = [
  { role: 'user', label: '用户提问', regex: /^#{2,4}\s*(?:🙋\s*)?(?:用户提问|用户|User(?:\s*Request)?)\s*(?:[:：](.*))?$/i },
  { role: 'assistant', label: '助手结论', regex: /^#{2,4}\s*(?:🤖\s*)?(?:助手结论|助手回复|助手|Assistant|Model|AI)\s*(?:[:：](.*))?$/i },
  { role: 'user', label: '用户提问', regex: /^(?:\*\*)?(?:🙋\s*)?(?:用户提问|用户|User)(?:\*\*)?\s*[:：]\s*(.*)$/i },
  { role: 'assistant', label: '助手结论', regex: /^(?:\*\*)?(?:🤖\s*)?(?:助手结论|助手回复|助手|Assistant)(?:\*\*)?\s*[:：]\s*(.*)$/i },
  { role: 'user', label: '用户提问', regex: /^\[(?:user|human)\]\s*(.*)$/i },
  { role: 'assistant', label: '助手结论', regex: /^\[(?:assistant|ai|model)\]\s*(.*)$/i }
];

export function parseAgentDialogueTurns(rawContent: string): ParsedAgentDialogue | null {
  const { body } = parseFrontmatter(rawContent);
  const lines = body.replace(/\r\n?/g, '\n').split('\n');

  const preambleLines: string[] = [];
  const rawTurns: Array<{ role: 'user' | 'assistant'; label: string; lines: string[] }> = [];
  let inCodeFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inCodeFence = !inCodeFence;
    }

    if (!inCodeFence) {
      let matchedHeader = false;
      for (const pat of TURN_HEADER_PATTERNS) {
        const m = pat.regex.exec(trimmed);
        if (m) {
          const trailing = (m[1] ?? '').trim();
          rawTurns.push({
            role: pat.role,
            label: pat.label,
            lines: trailing ? [trailing] : []
          });
          matchedHeader = true;
          break;
        }
      }
      if (matchedHeader) continue;
    }

    if (rawTurns.length === 0) {
      preambleLines.push(line);
    } else {
      rawTurns[rawTurns.length - 1].lines.push(line);
    }
  }

  if (rawTurns.length === 0) {
    return null;
  }

  let omittedNoiseCount = 0;
  const turns: AgentDialogueTurn[] = [];

  for (const rt of rawTurns) {
    const rawJoined = rt.lines.join('\n').trim();
    const cleaned = stripProtocolNoiseXml(rawJoined);
    if (!cleaned) {
      if (rawJoined.length > 0) omittedNoiseCount += 1;
      continue;
    }
    turns.push({
      role: rt.role,
      label: rt.label,
      content: cleaned
    });
  }

  const preamble = stripProtocolNoiseXml(preambleLines.join('\n'));
  if (turns.length === 0) {
    return null;
  }

  return { preamble, turns, omittedNoiseCount };
}

/* =========================================================
   Safe URL & Inline Markdown Parser (Zero HTML Injection)
   ========================================================= */

export function isSafeMarkdownHref(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^mailto:[^\s<>]+@[^\s<>]+$/i.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const INLINE_TOKEN_REGEX =
  /(`[^`\n]+`)|(\[\[([^\]|\n]+?)(?:\|([^\]\n]+?))?\]\])|(\[([^\]\n]+)\]\(([^)\n]+)\))|(\*\*\*([^*\n]+)\*\*\*)|(\*\*([^*\n]+)\*\*)|(__([^_\n]+)__)|(~~([^~\n]+)~~)|(\*([^*\n]+)\*)|((?:^|[\s(（])#([A-Za-z0-9_\u4e00-\u9fff/-]{1,32}))/g;

function renderInlineMarkdown(
  text: string,
  keyPrefix: string,
  onClickWikiLink?: (target: string) => void
): React.ReactNode[] {
  if (!text) return [];

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let tokenIdx = 0;

  const regex = new RegExp(INLINE_TOKEN_REGEX.source, 'g');
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const start = match.index;
    if (start > lastIndex) {
      nodes.push(text.slice(lastIndex, start));
    }

    const k = `${keyPrefix}-${tokenIdx++}`;

    if (match[1]) {
      // Inline code
      nodes.push(
        <code key={k} className="cz-kb-inline-code">
          {match[1].slice(1, -1)}
        </code>
      );
    } else if (match[2]) {
      // Obsidian [[WikiLink]] or [[Target|Alias]]
      const target = match[3].trim();
      const label = (match[4] ?? match[3]).trim();
      if (onClickWikiLink) {
        nodes.push(
          <button
            key={k}
            type="button"
            className="cz-kb-wikilink is-clickable"
            data-wikilink-target={target}
            title={`双链笔记：${target}`}
            onClick={() => onClickWikiLink(target)}
          >
            <Link2 size={12} aria-hidden="true" />
            <span>{label}</span>
          </button>
        );
      } else {
        nodes.push(
          <span
            key={k}
            className="cz-kb-wikilink"
            data-wikilink-target={target}
            title={`双链笔记：${target}`}
          >
            <Link2 size={12} aria-hidden="true" />
            <span>{label}</span>
          </span>
        );
      }
    } else if (match[5]) {
      // [label](href) — strictly validate protocol!
      const label = match[6];
      const href = match[7].trim();
      if (isSafeMarkdownHref(href)) {
        const isMail = href.toLowerCase().startsWith('mailto:');
        nodes.push(
          <a
            key={k}
            href={href}
            className="cz-kb-md-link"
            target={isMail ? undefined : '_blank'}
            rel={isMail ? undefined : 'noopener noreferrer'}
          >
            {label}
          </a>
        );
      } else {
        // Blocked unsafe protocol (e.g. javascript:, data:) -> render inert plain text
        nodes.push(
          <span key={k} className="cz-kb-md-blocked-link">
            {label}
          </span>
        );
      }
    } else if (match[8]) {
      nodes.push(
        <strong key={k}>
          <em>{match[9]}</em>
        </strong>
      );
    } else if (match[10]) {
      nodes.push(<strong key={k}>{match[11]}</strong>);
    } else if (match[12]) {
      nodes.push(<strong key={k}>{match[13]}</strong>);
    } else if (match[14]) {
      nodes.push(<del key={k}>{match[15]}</del>);
    } else if (match[16]) {
      nodes.push(<em key={k}>{match[17]}</em>);
    } else if (match[18]) {
      // Inline #tag (preserve leading whitespace / opening paren)
      const full = match[18];
      const tagName = match[19];
      const hashPos = full.indexOf('#');
      const leading = full.slice(0, hashPos);
      // Avoid coloring pure hex color literals like #ff5c29 or #ffffff
      if (/^[0-9a-fA-F]{3,8}$/.test(tagName)) {
        nodes.push(full);
      } else {
        if (leading) nodes.push(leading);
        nodes.push(
          <span key={k} className="cz-kb-inline-tag">
            #{tagName}
          </span>
        );
      }
    }

    lastIndex = start + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

/* =========================================================
   Fenced Code Block with 1-Click Copy
   ========================================================= */

const CodeBlockView: React.FC<{ language: string; code: string }> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(code);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    <div className="cz-kb-code-card">
      <div className="cz-kb-code-head">
        <span className="cz-kb-code-lang cz-mono-num">{language || 'text'}</span>
        <button
          type="button"
          className="cz-kb-code-copy-btn"
          aria-label="复制代码"
          onClick={() => void handleCopy()}
        >
          {copied ? (
            <>
              <Check size={12} aria-hidden="true" />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy size={12} aria-hidden="true" />
              <span>复制</span>
            </>
          )}
        </button>
      </div>
      <pre className="cz-kb-code-block">
        <code>{code}</code>
      </pre>
    </div>
  );
};

/* =========================================================
   Obsidian Callout Metadata
   ========================================================= */

type CalloutTone = 'info' | 'tip' | 'important' | 'warning' | 'danger' | 'success';

interface CalloutMeta {
  tone: CalloutTone;
  defaultTitle: string;
  Icon: React.ComponentType<{ size?: number; 'aria-hidden'?: boolean }>;
}

const CALLOUT_MAP: Readonly<Record<string, CalloutMeta>> = {
  note: { tone: 'info', defaultTitle: '笔记', Icon: Info },
  info: { tone: 'info', defaultTitle: '说明', Icon: Info },
  tip: { tone: 'tip', defaultTitle: '提示', Icon: Lightbulb },
  hint: { tone: 'tip', defaultTitle: '提示', Icon: Lightbulb },
  important: { tone: 'important', defaultTitle: '重要', Icon: Sparkles },
  summary: { tone: 'important', defaultTitle: '摘要', Icon: Bookmark },
  abstract: { tone: 'important', defaultTitle: '摘要', Icon: Bookmark },
  warning: { tone: 'warning', defaultTitle: '注意', Icon: AlertTriangle },
  attention: { tone: 'warning', defaultTitle: '注意', Icon: AlertTriangle },
  caution: { tone: 'danger', defaultTitle: '警告', Icon: Flame },
  danger: { tone: 'danger', defaultTitle: '危险', Icon: Flame },
  bug: { tone: 'danger', defaultTitle: '问题', Icon: Flame },
  todo: { tone: 'success', defaultTitle: '待办', Icon: CheckCircle2 },
  check: { tone: 'success', defaultTitle: '完成', Icon: CheckCircle2 },
  success: { tone: 'success', defaultTitle: '完成', Icon: CheckCircle2 }
};

/* =========================================================
   Block Markdown Parser & Renderer
   ========================================================= */

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length >= 1 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function parseTableAlignments(line: string): Array<'left' | 'center' | 'right'> {
  return splitTableRow(line).map((cell) => {
    const startsColon = cell.startsWith(':');
    const endsColon = cell.endsWith(':');
    if (startsColon && endsColon) return 'center';
    if (endsColon) return 'right';
    return 'left';
  });
}

function isBlockStarter(lines: string[], idx: number): boolean {
  const trimmed = lines[idx]?.trim() ?? '';
  if (!trimmed) return true;
  if (/^(?:```|~~~)/.test(trimmed)) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) return true;
  if (trimmed.startsWith('>')) return true;
  if (/^[-*+]\s+/.test(trimmed)) return true;
  if (/^\d+\.\s+/.test(trimmed)) return true;
  if (trimmed.includes('|') && idx + 1 < lines.length && isTableSeparatorLine(lines[idx + 1])) {
    return true;
  }
  return false;
}

function renderMarkdownBlocks(
  markdown: string,
  keyPrefix: string,
  onClickWikiLink?: (target: string) => void
): React.ReactNode[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockIdx = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const bk = `${keyPrefix}-b${blockIdx++}`;

    // 1. Fenced code block (``` or ~~~)
    const fenceMatch = /^(```|~~~)([^\s`~]*)/.exec(trimmed);
    if (fenceMatch) {
      const fenceMarker = fenceMatch[1];
      const lang = fenceMatch[2] || '';
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && !lines[i].trim().startsWith(fenceMarker)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing fence
      blocks.push(<CodeBlockView key={bk} language={lang} code={codeLines.join('\n')} />);
      continue;
    }

    // 2. Headings h1..h6
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].replace(/\s+#+\s*$/, '').trim();
      const children = renderInlineMarkdown(text, bk, onClickWikiLink);
      const tag = `h${Math.min(level + 1, 6)}` as 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      blocks.push(
        React.createElement(tag, { key: bk, className: `cz-kb-md-h cz-kb-md-h${level}` }, children)
      );
      i += 1;
      continue;
    }

    // 3. Horizontal rule
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      blocks.push(<hr key={bk} className="cz-kb-md-hr" />);
      i += 1;
      continue;
    }

    // 4. GFM Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headers = splitTableRow(rawLine);
      const alignments = parseTableAlignments(lines[i + 1]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowTrim = lines[i].trim();
        if (!rowTrim || !rowTrim.includes('|')) break;
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push(
        <div key={bk} className="cz-kb-table-wrap">
          <table className="cz-kb-table">
            <thead>
              <tr>
                {headers.map((cell, ci) => (
                  <th key={`${bk}-th-${ci}`} style={{ textAlign: alignments[ci] ?? 'left' }}>
                    {renderInlineMarkdown(cell, `${bk}-th-${ci}`, onClickWikiLink)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={`${bk}-tr-${ri}`}>
                  {headers.map((_, ci) => (
                    <td key={`${bk}-td-${ri}-${ci}`} style={{ textAlign: alignments[ci] ?? 'left' }}>
                      {renderInlineMarkdown(row[ci] ?? '', `${bk}-td-${ri}-${ci}`, onClickWikiLink)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // 5. Blockquote OR Obsidian Callout (`> [!NOTE] ...`)
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      const firstLine = quoteLines[0]?.trim() ?? '';
      const calloutMatch = /^\[!([A-Za-z0-9_-]+)\]([+-])?(?:\s+(.*))?$/.exec(firstLine);

      if (calloutMatch) {
        const rawType = calloutMatch[1].toLowerCase();
        const meta = CALLOUT_MAP[rawType] ?? {
          tone: 'info' as CalloutTone,
          defaultTitle: calloutMatch[1].toUpperCase(),
          Icon: Info
        };
        const title = calloutMatch[3]?.trim() || meta.defaultTitle;
        const bodyMd = quoteLines.slice(1).join('\n').trim();
        const CalloutIcon = meta.Icon;

        blocks.push(
          <aside
            key={bk}
            className={`cz-kb-callout is-${meta.tone}`}
            data-callout-type={rawType}
          >
            <div className="cz-kb-callout-head">
              <CalloutIcon size={15} aria-hidden={true} />
              <strong>{renderInlineMarkdown(title, `${bk}-ct`, onClickWikiLink)}</strong>
            </div>
            {bodyMd && (
              <div className="cz-kb-callout-body">
                {renderMarkdownBlocks(bodyMd, `${bk}-cb`, onClickWikiLink)}
              </div>
            )}
          </aside>
        );
      } else {
        blocks.push(
          <blockquote key={bk} className="cz-kb-md-quote">
            {renderMarkdownBlocks(quoteLines.join('\n'), `${bk}-q`, onClickWikiLink)}
          </blockquote>
        );
      }
      continue;
    }

    // 6. Unordered list & Task list (`- [x]`, `- [ ]`, `- item`, `* item`)
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: Array<{ text: string; task?: boolean }> = [];
      while (i < lines.length) {
        const itemTrim = lines[i].trim();
        const ulMatch = /^[-*+]\s+(.*)$/.exec(itemTrim);
        if (!ulMatch) break;
        const content = ulMatch[1];
        const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(content);
        if (taskMatch) {
          items.push({ text: taskMatch[2], task: taskMatch[1].toLowerCase() === 'x' });
        } else {
          items.push({ text: content });
        }
        i += 1;
      }
      const hasTasks = items.some((it) => it.task !== undefined);
      blocks.push(
        <ul key={bk} className={`cz-kb-md-list${hasTasks ? ' is-task-list' : ''}`}>
          {items.map((item, idx) => (
            <li
              key={`${bk}-li-${idx}`}
              className={
                item.task !== undefined
                  ? `cz-kb-task-item${item.task ? ' is-checked' : ''}`
                  : undefined
              }
            >
              {item.task !== undefined && (
                <span
                  className={`cz-kb-task-box${item.task ? ' is-checked' : ''}`}
                  data-checked={item.task ? 'true' : 'false'}
                  aria-hidden="true"
                >
                  {item.task && <Check size={11} strokeWidth={2.6} />}
                </span>
              )}
              <span className="cz-kb-list-text">
                {renderInlineMarkdown(item.text, `${bk}-li-${idx}`, onClickWikiLink)}
              </span>
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // 7. Ordered list (`1. item`)
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const olMatch = /^\d+\.\s+(.*)$/.exec(lines[i].trim());
        if (!olMatch) break;
        items.push(olMatch[1]);
        i += 1;
      }
      blocks.push(
        <ol key={bk} className="cz-kb-md-ol">
          {items.map((item, idx) => (
            <li key={`${bk}-ol-${idx}`}>
              {renderInlineMarkdown(item, `${bk}-ol-${idx}`, onClickWikiLink)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // 8. Paragraph (collect contiguous non-block lines)
    const paraLines: string[] = [rawLine];
    i += 1;
    while (i < lines.length && !isBlockStarter(lines, i)) {
      paraLines.push(lines[i]);
      i += 1;
    }
    const paraText = paraLines.join('\n');
    blocks.push(
      <p key={bk} className="cz-kb-doc-p">
        {renderInlineMarkdown(paraText, bk, onClickWikiLink)}
      </p>
    );
  }

  return blocks;
}

/* =========================================================
   Public Components: KbMarkdownView & AgentDialogueView
   ========================================================= */

export interface KbMarkdownViewProps {
  content: string;
  compact?: boolean;
  stripNoise?: boolean;
  onClickWikiLink?: (target: string) => void;
}

export const KbMarkdownView: React.FC<KbMarkdownViewProps> = ({
  content,
  compact = false,
  stripNoise = false,
  onClickWikiLink
}) => {
  const { metadata, body } = useMemo(() => {
    const parsed = parseFrontmatter(content);
    const effectiveBody = stripNoise ? stripProtocolNoiseXml(parsed.body) : parsed.body;
    return { metadata: parsed.metadata, body: effectiveBody };
  }, [content, stripNoise]);

  const renderedBlocks = useMemo(
    () => renderMarkdownBlocks(body, compact ? 'md-c' : 'md', onClickWikiLink),
    [body, compact, onClickWikiLink]
  );

  return (
    <div className={`cz-kb-md-root${compact ? ' is-compact' : ''}`}>
      {metadata.length > 0 && !compact && (
        <div className="cz-kb-frontmatter-bar" aria-label="文档属性元数据">
          {metadata.map((entry) =>
            entry.isTag ? (
              <React.Fragment key={entry.key}>
                {entry.values.map((tag) => (
                  <span key={`${entry.key}-${tag}`} className="cz-kb-fm-pill is-tag">
                    #{tag}
                  </span>
                ))}
              </React.Fragment>
            ) : (
              <span key={entry.key} className="cz-kb-fm-pill">
                <span className="cz-kb-fm-key">{entry.label}</span>
                <span className="cz-kb-fm-val">{entry.values.join(' · ')}</span>
              </span>
            )
          )}
        </div>
      )}

      <div className="cz-kb-doc-article">{renderedBlocks}</div>
    </div>
  );
};

export interface AgentDialogueViewProps {
  dialogue: ParsedAgentDialogue;
  onClickWikiLink?: (target: string) => void;
}

const LONG_TURN_THRESHOLD = 900;

export const AgentDialogueView: React.FC<AgentDialogueViewProps> = ({
  dialogue,
  onClickWikiLink
}) => {
  return (
    <div className="cz-kb-dialogue-root" aria-label="AI 会话问答记录">
      {(dialogue.preamble || dialogue.omittedNoiseCount > 0) && (
        <div className="cz-kb-dialogue-meta-banner">
          {dialogue.preamble && (
            <div className="cz-kb-dialogue-preamble">
              <KbMarkdownView content={dialogue.preamble} compact onClickWikiLink={onClickWikiLink} />
            </div>
          )}
          {dialogue.omittedNoiseCount > 0 && (
            <span className="cz-kb-dialogue-noise-pill">
              已自动过滤 {dialogue.omittedNoiseCount} 段系统协议噪声
            </span>
          )}
        </div>
      )}

      <div className="cz-kb-dialogue-list">
        {dialogue.turns.map((turn, idx) => {
          const isUser = turn.role === 'user';
          const isLong = turn.content.length > LONG_TURN_THRESHOLD;
          const previewText = isLong ? `${turn.content.slice(0, 460).trim()}…` : turn.content;

          return (
            <section
              key={`turn-${idx}`}
              className={`cz-kb-turn-card is-${turn.role}`}
              data-turn-role={turn.role}
            >
              <header className="cz-kb-turn-head">
                <span className={`cz-kb-turn-avatar is-${turn.role}`} aria-hidden="true">
                  {isUser ? <User size={14} /> : <Bot size={14} />}
                </span>
                <strong className="cz-kb-turn-label">{turn.label}</strong>
                <span className="cz-kb-turn-index cz-mono-num">#{idx + 1}</span>
              </header>

              <div className="cz-kb-turn-body">
                {isLong ? (
                  <>
                    <KbMarkdownView
                      content={previewText}
                      compact
                      onClickWikiLink={onClickWikiLink}
                    />
                    <details className="cz-kb-turn-expand">
                      <summary>展开完整内容（{turn.content.length} 字）</summary>
                      <div className="cz-kb-turn-expand-body">
                        <KbMarkdownView
                          content={turn.content}
                          compact
                          onClickWikiLink={onClickWikiLink}
                        />
                      </div>
                    </details>
                  </>
                ) : (
                  <KbMarkdownView
                    content={turn.content}
                    compact
                    onClickWikiLink={onClickWikiLink}
                  />
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
};
