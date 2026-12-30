import { estimateTokens } from './tokenizer.js';

export interface ChunkOptions {
  /** Soft minimum size before preferring a section/heading break (default: 300). */
  minChunkChars?: number;
  /** Target chunk length inside 300-600 chars (default: 480). */
  targetChunkChars?: number;
  /** Hard maximum chunk length (default: 600). */
  maxChunkChars?: number;
  /** Context overlap between consecutive chunks (default: 60). */
  overlapChars?: number;
  /** Optional sourceType for source-aware chunking (e.g. email, local-csv, markdown). */
  sourceType?: string;
}

export const DEFAULT_CHUNK_OPTIONS: Required<Omit<ChunkOptions, 'sourceType'>> = {
  minChunkChars: 300,
  targetChunkChars: 480,
  maxChunkChars: 600,
  overlapChars: 60
};

export interface ChunkDraft {
  chunkIndex: number;
  heading?: string;
  /** Full ancestor heading hierarchy (e.g. "Q2规划 > 预算评审") for context-preserving search & embedding. */
  headingPath?: string;
  rawText: string;
  charCount: number;
  tokenEstimate: number;
}

interface ParsedBlock {
  text: string;
  heading?: string;
  headingPath?: string;
  startsNewSection: boolean;
  /** Optional table/CSV header prepended when splitting an oversized tabular block. */
  tableHeader?: string;
}

const HEADING_LINE_REGEX = /^(#{1,6})\s+(.+?)\s*#*$/;
const FENCE_LINE_REGEX = /^(`{3,}|~{3,})/;
const TABLE_SEP_LINE_REGEX = /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/;

const EMAIL_QUOTE_CUT_MARKERS: readonly RegExp[] = [
  /^-{3,}\s*(?:Original Message|原始邮件|Forwarded message|转发的邮件)\s*-{3,}$/i,
  /^On .{10,120} wrote:\s*$/i,
  /^在\s*\d{4}年\d{1,2}月\d{1,2}日.{0,80}写道[:：]\s*$/
];

/**
 * Trims redundant deeply quoted reply chains from email bodies during indexing
 * while keeping the primary message intact (canonical .md on disk remains untouched).
 */
function preprocessEmailForChunking(text: string): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  let nonEmptyPrimaryChars = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    // Cut quoted thread tail once we already have substantial primary message content
    if (nonEmptyPrimaryChars >= 40 && EMAIL_QUOTE_CUT_MARKERS.some((re) => re.test(trimmed))) {
      break;
    }

    // Drop deeply nested `>> ` quote lines after primary content
    if (nonEmptyPrimaryChars >= 40 && /^>{2,}\s*/.test(trimmed)) {
      continue;
    }

    kept.push(line);
    if (trimmed.length > 0 && !/^(?:发件人|收件人|附件)[:：]/.test(trimmed)) {
      nonEmptyPrimaryChars += trimmed.length;
    }
  }

  const cleaned = kept.join('\n').trim();
  return cleaned.length >= 20 ? cleaned : text;
}

/**
 * Detects whether a paragraph block is a Markdown GFM table (header + separator + data rows).
 */
function extractMarkdownTableHeader(blockText: string): string | undefined {
  const lines = blockText.split('\n');
  if (lines.length < 3) return undefined;
  const line0 = lines[0].trim();
  const line1 = lines[1].trim();
  if (line0.includes('|') && TABLE_SEP_LINE_REGEX.test(line1)) {
    const header = `${line0}\n${line1}`;
    return header.length <= 180 ? header : undefined;
  }
  return undefined;
}

/**
 * Splits Markdown content into logical blocks (headings, paragraphs, fenced code blocks,
 * Markdown tables, and dividers) while maintaining a full ancestor heading breadcrumb stack.
 */
function parseMarkdownBlocks(text: string, sourceType?: string): ParsedBlock[] {
  const lines = text.split('\n');
  const blocks: ParsedBlock[] = [];

  const headingStack: Array<{ level: number; text: string }> = [];
  let activeHeading: string | undefined;
  let activeHeadingPath: string | undefined;
  let paragraphLines: string[] = [];
  let inFence = false;
  let fenceMarker = '';
  let pendingNewSection = false;

  // CSV files: treat line 0 as column header for continuation chunks
  const csvHeader =
    sourceType === 'local-csv' && lines.length >= 2 && lines[0].includes(',') && lines[0].length <= 160
      ? lines[0].trim()
      : undefined;

  const flushParagraph = (): void => {
    if (paragraphLines.length === 0) return;
    const joined = paragraphLines.join('\n').trim();
    paragraphLines = [];
    if (!joined) return;
    const tableHeader = extractMarkdownTableHeader(joined) ?? csvHeader;
    blocks.push({
      text: joined,
      heading: activeHeading,
      headingPath: activeHeadingPath,
      startsNewSection: pendingNewSection,
      tableHeader
    });
    pendingNewSection = false;
  };

  for (const line of lines) {
    const trimmed = line.trim();

    if (inFence) {
      paragraphLines.push(line);
      if (trimmed.startsWith(fenceMarker)) {
        inFence = false;
        fenceMarker = '';
        flushParagraph();
      }
      continue;
    }

    const fenceMatch = FENCE_LINE_REGEX.exec(trimmed);
    if (fenceMatch) {
      flushParagraph();
      inFence = true;
      fenceMarker = fenceMatch[1].slice(0, 3);
      paragraphLines.push(line);
      continue;
    }

    const headingMatch = HEADING_LINE_REGEX.exec(trimmed);
    if (headingMatch) {
      flushParagraph();
      const level = headingMatch[1].length;
      const headingText = headingMatch[2].trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text: headingText });
      activeHeading = headingText;
      activeHeadingPath = headingStack.map((h) => h.text).join(' > ');
      pendingNewSection = true;
      paragraphLines.push(trimmed);
      flushParagraph();
      continue;
    }

    if (trimmed === '') {
      flushParagraph();
      continue;
    }

    // Email reply / divider boundaries start a clean block
    if (/^-{3,}$/.test(trimmed) || /^-----Original Message-----$/i.test(trimmed)) {
      flushParagraph();
      pendingNewSection = true;
      continue;
    }

    paragraphLines.push(line);
  }

  flushParagraph();
  return blocks;
}

/**
 * Splits an oversized table or CSV block line-by-line while preserving its column header
 * on every continuation chunk.
 */
function splitTabularBlock(text: string, tableHeader: string, maxChars: number): string[] {
  const lines = text.split('\n');
  const headerLineCount = tableHeader.split('\n').length;
  const startsWithHeader = text.startsWith(tableHeader);
  const dataLines = startsWithHeader ? lines.slice(headerLineCount) : lines;
  const pieces: string[] = [];
  let current = tableHeader;

  for (const row of dataLines) {
    const trimmedRow = row.trimEnd();
    if (!trimmedRow) continue;
    const candidate = `${current}\n${trimmedRow}`;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current !== tableHeader) {
        pieces.push(current);
      }
      const nextBase = `${tableHeader}\n${trimmedRow}`;
      if (nextBase.length <= maxChars) {
        current = nextBase;
      } else {
        // Oversized single row fallback
        pieces.push(trimmedRow.slice(0, maxChars));
        current = tableHeader;
      }
    }
  }

  if (current !== tableHeader || pieces.length === 0) {
    pieces.push(current);
  }

  return pieces;
}

/**
 * Splits an oversized block into sentence-aware pieces that fit within `maxChars`.
 */
function splitOversizedBlock(text: string, maxChars: number, overlapChars: number): string[] {
  if (text.length <= maxChars) {
    return [text];
  }

  // Split at Chinese/English sentence endings or newlines
  const rawSentences = text
    .split(/(?<=[。！？!?；;\n])|(?<=\.\s+)/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const pieces: string[] = [];
  let current = '';

  const pushHardSliced = (longSegment: string): void => {
    const step = Math.max(1, maxChars - Math.min(overlapChars, Math.floor(maxChars / 3)));
    let start = 0;
    while (start < longSegment.length) {
      const end = Math.min(longSegment.length, start + maxChars);
      const slice = longSegment.slice(start, end).trim();
      if (slice.length > 0) {
        pieces.push(slice);
      }
      if (end >= longSegment.length) {
        break;
      }
      start += step;
    }
  };

  for (const sentence of rawSentences) {
    if (sentence.length > maxChars) {
      if (current.length > 0) {
        pieces.push(current);
        current = '';
      }
      pushHardSliced(sentence);
      continue;
    }

    if (!current) {
      current = sentence;
    } else {
      const needsSpace =
        /[a-zA-Z0-9,.;:!?)]$/.test(current) && /^[a-zA-Z0-9(]/.test(sentence);
      const sep = needsSpace ? ' ' : '';
      if (current.length + sep.length + sentence.length <= maxChars) {
        current = `${current}${sep}${sentence}`;
      } else {
        pieces.push(current);
        current = sentence;
      }
    }
  }

  if (current.length > 0) {
    pieces.push(current);
  }

  return pieces;
}

/**
 * Extracts a clean ~overlapChars tail from the previous chunk, snapping softly
 * to a sentence/newline/space boundary when available.
 */
function extractOverlapTail(text: string, overlapChars: number): string {
  if (overlapChars <= 0 || text.length <= overlapChars) {
    return '';
  }

  const minLen = Math.max(12, Math.floor(overlapChars * 0.5));
  const maxLen = Math.min(text.length - 1, Math.ceil(overlapChars * 1.35));
  const windowStart = Math.max(0, text.length - maxLen);
  const windowText = text.slice(windowStart);

  // Look for a clean boundary close to target overlapChars from the end
  const idealOffset = windowText.length - overlapChars;
  let bestCut = -1;
  let bestDist = Infinity;

  for (let i = 0; i < windowText.length; i += 1) {
    const ch = windowText[i];
    if (ch === '\n' || ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === ' ') {
      const tailLen = windowText.length - (i + 1);
      if (tailLen >= minLen && tailLen <= maxLen) {
        const dist = Math.abs(i + 1 - idealOffset);
        if (dist < bestDist) {
          bestDist = dist;
          bestCut = i + 1;
        }
      }
    }
  }

  const tail =
    bestCut !== -1 ? windowText.slice(bestCut).trim() : text.slice(text.length - overlapChars).trim();

  return tail;
}

/**
 * Smart source-aware paragraph/section/table chunking targeting 300-600 chars with ~60 char overlap.
 */
export function chunkDocumentText(
  content: string,
  options?: ChunkOptions & { fallbackTitle?: string }
): ChunkDraft[] {
  const maxChunkChars = Math.max(120, options?.maxChunkChars ?? DEFAULT_CHUNK_OPTIONS.maxChunkChars);
  const minChunkChars = Math.min(
    maxChunkChars - 40,
    Math.max(80, options?.minChunkChars ?? DEFAULT_CHUNK_OPTIONS.minChunkChars)
  );
  const targetChunkChars = Math.min(
    maxChunkChars,
    Math.max(minChunkChars, options?.targetChunkChars ?? DEFAULT_CHUNK_OPTIONS.targetChunkChars)
  );
  const overlapChars = Math.min(
    Math.floor(maxChunkChars / 3),
    Math.max(0, options?.overlapChars ?? DEFAULT_CHUNK_OPTIONS.overlapChars)
  );

  let normalized = content.replace(/\r\n/g, '\n').trim();
  if (options?.sourceType === 'email' && normalized.length > 0) {
    normalized = preprocessEmailForChunking(normalized);
  }
  const effectiveText = normalized.length > 0 ? normalized : (options?.fallbackTitle?.trim() || ' ');

  if (effectiveText.length <= maxChunkChars) {
    const firstLineHeading = HEADING_LINE_REGEX.exec(effectiveText.split('\n')[0]?.trim() ?? '');
    const heading = firstLineHeading ? firstLineHeading[2].trim() : undefined;
    return [
      {
        chunkIndex: 0,
        heading,
        headingPath: heading,
        rawText: effectiveText,
        charCount: effectiveText.length,
        tokenEstimate: estimateTokens(effectiveText)
      }
    ];
  }

  const parsedBlocks = parseMarkdownBlocks(effectiveText, options?.sourceType);
  // Leave room for headings and ~overlapChars so oversized paragraphs never create orphan heading chunks
  const blockSplitLimit = Math.max(
    120,
    Math.min(targetChunkChars, maxChunkChars - overlapChars - 80)
  );
  const atomicBlocks: ParsedBlock[] = [];
  for (const block of parsedBlocks) {
    if (block.text.length <= blockSplitLimit) {
      atomicBlocks.push(block);
    } else if (block.tableHeader && block.tableHeader.length + 40 < blockSplitLimit) {
      const tablePieces = splitTabularBlock(block.text, block.tableHeader, blockSplitLimit);
      tablePieces.forEach((piece, idx) => {
        atomicBlocks.push({
          text: piece,
          heading: block.heading,
          headingPath: block.headingPath,
          startsNewSection: idx === 0 && block.startsNewSection,
          tableHeader: block.tableHeader
        });
      });
    } else {
      const splitPieces = splitOversizedBlock(block.text, blockSplitLimit, overlapChars);
      splitPieces.forEach((piece, idx) => {
        atomicBlocks.push({
          text: piece,
          heading: block.heading,
          headingPath: block.headingPath,
          startsNewSection: idx === 0 && block.startsNewSection
        });
      });
    }
  }

  const drafts: Array<{ heading?: string; headingPath?: string; rawText: string }> = [];
  let buffer = '';
  let bufferHeading: string | undefined;
  let bufferHeadingPath: string | undefined;

  const flushBuffer = (): void => {
    const trimmed = buffer.trim();
    if (trimmed.length > 0) {
      drafts.push({
        heading: bufferHeading,
        headingPath: bufferHeadingPath,
        rawText: trimmed
      });
    }
    buffer = '';
  };

  for (const block of atomicBlocks) {
    if (!buffer) {
      buffer = block.text;
      bufferHeading = block.heading;
      bufferHeadingPath = block.headingPath;
      continue;
    }

    // Prefer splitting cleanly before a new section heading once current chunk is substantial
    const shouldBreakForHeading =
      block.startsNewSection && buffer.length >= Math.min(minChunkChars, 200);

    const candidateJoined = `${buffer}\n\n${block.text}`;
    const exceedsMax = candidateJoined.length > maxChunkChars;
    const exceedsTargetWithCompleteParagraph =
      buffer.length >= targetChunkChars && candidateJoined.length > targetChunkChars + 60;

    if (shouldBreakForHeading || exceedsMax || exceedsTargetWithCompleteParagraph) {
      const previousText = buffer;
      flushBuffer();

      // Skip overlap when the new block already carries a repeated table/CSV header
      const overlap = block.tableHeader ? '' : extractOverlapTail(previousText, overlapChars);
      if (overlap && overlap.length + 2 + block.text.length <= maxChunkChars && !block.text.startsWith(overlap)) {
        buffer = `${overlap}\n${block.text}`;
      } else {
        buffer = block.text;
      }
      bufferHeading = block.heading ?? bufferHeading;
      bufferHeadingPath = block.headingPath ?? bufferHeadingPath;
    } else {
      buffer = candidateJoined;
      if (block.heading) {
        if (
          !bufferHeading ||
          (block.headingPath &&
            bufferHeadingPath &&
            block.headingPath.startsWith(`${bufferHeadingPath} > `))
        ) {
          bufferHeading = block.heading;
          bufferHeadingPath = block.headingPath ?? bufferHeadingPath;
        }
      }
      if (!bufferHeadingPath && block.headingPath) {
        bufferHeadingPath = block.headingPath;
      }
    }
  }

  flushBuffer();

  // Merge an overly tiny final chunk into the previous chunk if it fits safely
  if (drafts.length >= 2) {
    const last = drafts[drafts.length - 1];
    const prev = drafts[drafts.length - 2];
    if (last.rawText.length < 80 && prev.rawText.length + 2 + last.rawText.length <= maxChunkChars) {
      prev.rawText = `${prev.rawText}\n\n${last.rawText}`;
      drafts.pop();
    }
  }

  return drafts.map((draft, index) => ({
    chunkIndex: index,
    heading: draft.heading,
    headingPath: draft.headingPath,
    rawText: draft.rawText,
    charCount: draft.rawText.length,
    tokenEstimate: estimateTokens(draft.rawText)
  }));
}
