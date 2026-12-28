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
}

export const DEFAULT_CHUNK_OPTIONS: Required<ChunkOptions> = {
  minChunkChars: 300,
  targetChunkChars: 480,
  maxChunkChars: 600,
  overlapChars: 60
};

export interface ChunkDraft {
  chunkIndex: number;
  heading?: string;
  rawText: string;
  charCount: number;
  tokenEstimate: number;
}

interface ParsedBlock {
  text: string;
  heading?: string;
  startsNewSection: boolean;
}

const HEADING_LINE_REGEX = /^#{1,6}\s+(.+?)\s*#*$/;
const FENCE_LINE_REGEX = /^(`{3,}|~{3,})/;

/**
 * Splits Markdown content into logical blocks (headings, paragraphs, fenced code blocks,
 * and email-reply/horizontal dividers) while tracking the active section heading.
 */
function parseMarkdownBlocks(text: string): ParsedBlock[] {
  const lines = text.split('\n');
  const blocks: ParsedBlock[] = [];

  let activeHeading: string | undefined;
  let paragraphLines: string[] = [];
  let inFence = false;
  let fenceMarker = '';
  let pendingNewSection = false;

  const flushParagraph = (): void => {
    if (paragraphLines.length === 0) return;
    const joined = paragraphLines.join('\n').trim();
    paragraphLines = [];
    if (!joined) return;
    blocks.push({
      text: joined,
      heading: activeHeading,
      startsNewSection: pendingNewSection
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
      activeHeading = headingMatch[1].trim();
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
 * Smart paragraph/section chunking targeting 300-600 chars with ~60 char overlap.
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

  const normalized = content.replace(/\r\n/g, '\n').trim();
  const effectiveText = normalized.length > 0 ? normalized : (options?.fallbackTitle?.trim() || ' ');

  if (effectiveText.length <= maxChunkChars) {
    const firstLineHeading = HEADING_LINE_REGEX.exec(effectiveText.split('\n')[0]?.trim() ?? '');
    return [
      {
        chunkIndex: 0,
        heading: firstLineHeading ? firstLineHeading[1].trim() : undefined,
        rawText: effectiveText,
        charCount: effectiveText.length,
        tokenEstimate: estimateTokens(effectiveText)
      }
    ];
  }

  const parsedBlocks = parseMarkdownBlocks(effectiveText);
  // Leave room for headings and ~overlapChars so oversized paragraphs never create orphan heading chunks
  const blockSplitLimit = Math.max(
    120,
    Math.min(targetChunkChars, maxChunkChars - overlapChars - 80)
  );
  const atomicBlocks: ParsedBlock[] = [];
  for (const block of parsedBlocks) {
    if (block.text.length <= blockSplitLimit) {
      atomicBlocks.push(block);
    } else {
      const splitPieces = splitOversizedBlock(block.text, blockSplitLimit, overlapChars);
      splitPieces.forEach((piece, idx) => {
        atomicBlocks.push({
          text: piece,
          heading: block.heading,
          startsNewSection: idx === 0 && block.startsNewSection
        });
      });
    }
  }

  const drafts: Array<{ heading?: string; rawText: string }> = [];
  let buffer = '';
  let bufferHeading: string | undefined;

  const flushBuffer = (): void => {
    const trimmed = buffer.trim();
    if (trimmed.length > 0) {
      drafts.push({
        heading: bufferHeading,
        rawText: trimmed
      });
    }
    buffer = '';
  };

  for (const block of atomicBlocks) {
    if (!buffer) {
      buffer = block.text;
      bufferHeading = block.heading;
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

      // Add ~60 char context overlap from previous chunk to preserve boundary phrases
      const overlap = extractOverlapTail(previousText, overlapChars);
      if (overlap && overlap.length + 2 + block.text.length <= maxChunkChars && !block.text.startsWith(overlap)) {
        buffer = `${overlap}\n${block.text}`;
      } else {
        buffer = block.text;
      }
      bufferHeading = block.heading ?? bufferHeading;
    } else {
      buffer = candidateJoined;
      if (!bufferHeading && block.heading) {
        bufferHeading = block.heading;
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
    rawText: draft.rawText,
    charCount: draft.rawText.length,
    tokenEstimate: estimateTokens(draft.rawText)
  }));
}
