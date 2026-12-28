const TOKEN_SCAN_REGEX =
  /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+)|((?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}])+)/gu;

const CJK_CHAR_REGEX = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;

export interface ExtractedQueryTokens {
  /** Tokens used for FTS5 MATCH queries (CJK bigrams + 1-char CJK unigrams + lowercase alphanumeric tokens). */
  strictTokens: string[];
  /** Human-facing terms for snippet highlighting (full CJK runs + bigrams + alphanumeric tokens). */
  highlightTerms: string[];
  /** Full contiguous CJK sequences found in the query. */
  cjkRuns: string[];
  /** Non-CJK alphanumeric tokens (lowercased). */
  alphaTokens: string[];
}

/**
 * Pre-tokenizes text for SQLite FTS5 indexing using:
 * - NFKC normalization + lowercasing
 * - CJK unigrams + adjacent bigrams (so 1-char, 2-char, and N-char Chinese words all match accurately)
 * - Alphanumeric/English lowercase tokens (e.g. "163", "ai", "455")
 */
export function tokenizeForFts(text: string): string {
  if (!text) {
    return '';
  }

  const normalized = text.normalize('NFKC').toLowerCase();
  const tokens: string[] = [];

  TOKEN_SCAN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_SCAN_REGEX.exec(normalized)) !== null) {
    const cjkRun = match[1];
    const wordRun = match[2];

    if (cjkRun) {
      const chars = Array.from(cjkRun);
      for (let i = 0; i < chars.length; i += 1) {
        tokens.push(chars[i]);
        if (i + 1 < chars.length) {
          tokens.push(chars[i] + chars[i + 1]);
        }
      }
    } else if (wordRun) {
      tokens.push(wordRun);
    }
  }

  return tokens.join(' ');
}

/**
 * Extracts query tokens for FTS5 matching and snippet highlighting.
 * - Single-char CJK runs emit a unigram.
 * - Multi-char CJK runs emit adjacent bigrams (preventing false positives from distant chars).
 * - Alphanumeric/English runs emit lowercase tokens.
 */
export function extractQueryTokens(query: string): ExtractedQueryTokens {
  const strictTokens: string[] = [];
  const strictSeen = new Set<string>();
  const highlightTerms: string[] = [];
  const highlightSeen = new Set<string>();
  const cjkRuns: string[] = [];
  const alphaTokens: string[] = [];

  const pushStrict = (token: string): void => {
    if (!token || strictSeen.has(token)) return;
    strictSeen.add(token);
    strictTokens.push(token);
  };

  const pushHighlight = (term: string): void => {
    if (!term || highlightSeen.has(term)) return;
    highlightSeen.add(term);
    highlightTerms.push(term);
  };

  const normalized = query.normalize('NFKC').toLowerCase();
  TOKEN_SCAN_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TOKEN_SCAN_REGEX.exec(normalized)) !== null) {
    const cjkRun = match[1];
    const wordRun = match[2];

    if (cjkRun) {
      cjkRuns.push(cjkRun);
      pushHighlight(cjkRun);
      const chars = Array.from(cjkRun);
      if (chars.length === 1) {
        pushStrict(chars[0]);
      } else {
        for (let i = 0; i < chars.length - 1; i += 1) {
          const bigram = chars[i] + chars[i + 1];
          pushStrict(bigram);
          pushHighlight(bigram);
        }
      }
    } else if (wordRun) {
      alphaTokens.push(wordRun);
      pushStrict(wordRun);
      pushHighlight(wordRun);
    }
  }

  // Sort highlight terms longest-first so full words highlight before sub-bigrams
  highlightTerms.sort((a, b) => b.length - a.length);

  return {
    strictTokens,
    highlightTerms,
    cjkRuns,
    alphaTokens
  };
}

/**
 * Safely encodes pre-tokenized query terms into an FTS5 MATCH expression.
 * Wrapping every token in double quotes guarantees FTS5 operators (AND/OR/NOT/NEAR)
 * and punctuation never break query syntax or act as unintended operators.
 */
export function buildFtsMatchExpression(tokens: string[], mode: 'AND' | 'OR' = 'AND'): string {
  const safeQuoted = tokens
    .map((token) => token.replace(/"/g, '').trim())
    .filter((token) => token.length > 0)
    .map((token) => `"${token}"`);

  if (safeQuoted.length === 0) {
    return '';
  }

  return safeQuoted.join(` ${mode} `);
}

interface TextSpan {
  start: number;
  end: number;
}

function findMatchSpans(lowerText: string, terms: string[]): { spans: TextSpan[]; matched: Set<string> } {
  const spans: TextSpan[] = [];
  const matched = new Set<string>();

  for (const term of terms) {
    if (!term) continue;
    const needle = term.toLowerCase();
    let idx = lowerText.indexOf(needle);
    let found = false;
    while (idx !== -1) {
      found = true;
      spans.push({ start: idx, end: idx + needle.length });
      idx = lowerText.indexOf(needle, idx + needle.length);
    }
    if (found) {
      matched.add(term);
    }
  }

  if (spans.length === 0) {
    return { spans: [], matched };
  }

  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: TextSpan[] = [spans[0]];
  for (let i = 1; i < spans.length; i += 1) {
    const prev = merged[merged.length - 1];
    const curr = spans[i];
    if (curr.start <= prev.end) {
      if (curr.end > prev.end) {
        prev.end = curr.end;
      }
    } else {
      merged.push({ ...curr });
    }
  }

  return { spans: merged, matched };
}

export interface SnippetOptions {
  maxLength?: number;
  title?: string;
  author?: string;
  participants?: string[];
  tags?: string[];
}

/**
 * Builds a clean, human-readable excerpt from `rawText` with `<mark>...</mark>` highlights
 * around matched terms, plus the list of matched terms across body and metadata.
 */
export function buildHighlightedSnippet(
  rawText: string,
  query: string,
  options?: SnippetOptions
): { snippet: string; matchedTerms: string[] } {
  const maxLength = Math.max(60, options?.maxLength ?? 220);
  const cleanedText = rawText.replace(/\r\n/g, '\n').trim();

  if (!query.trim()) {
    const excerpt =
      cleanedText.length > maxLength ? `${cleanedText.slice(0, maxLength).trimEnd()}…` : cleanedText;
    return { snippet: excerpt, matchedTerms: [] };
  }

  const extracted = extractQueryTokens(query);

  // Prefer full CJK runs + alpha tokens first; include bigrams so partial/relaxed matches also highlight
  const primaryTerms = [...new Set([...extracted.cjkRuns, ...extracted.alphaTokens])].sort(
    (a, b) => b.length - a.length
  );
  const allTerms = extracted.highlightTerms;

  // Use normalized lowercase mirror of cleanedText for matching.
  // Keep length aligned by normalizing cleanedText once with NFKC for highlight rendering.
  const displayText = cleanedText.normalize('NFKC');
  const lowerDisplay = displayText.toLowerCase();

  const primarySearch = findMatchSpans(lowerDisplay, primaryTerms);
  const activeSpans =
    primarySearch.spans.length > 0
      ? primarySearch.spans
      : findMatchSpans(lowerDisplay, allTerms).spans;

  // Determine matched terms across body + metadata
  const metadataBlob = [
    options?.title ?? '',
    options?.author ?? '',
    ...(options?.participants ?? []),
    ...(options?.tags ?? [])
  ]
    .join(' ')
    .normalize('NFKC')
    .toLowerCase();

  const matchedTermsSet = new Set<string>();
  for (const term of primaryTerms) {
    const needle = term.toLowerCase();
    if (lowerDisplay.includes(needle) || metadataBlob.includes(needle)) {
      matchedTermsSet.add(term);
    }
  }
  if (matchedTermsSet.size === 0) {
    for (const term of extracted.strictTokens) {
      const needle = term.toLowerCase();
      if (lowerDisplay.includes(needle) || metadataBlob.includes(needle)) {
        matchedTermsSet.add(term);
      }
    }
  }

  if (displayText.length === 0) {
    return { snippet: '', matchedTerms: Array.from(matchedTermsSet) };
  }

  if (activeSpans.length === 0) {
    const excerpt =
      displayText.length > maxLength ? `${displayText.slice(0, maxLength).trimEnd()}…` : displayText;
    return { snippet: excerpt, matchedTerms: Array.from(matchedTermsSet) };
  }

  // Choose window maximizing hit coverage
  let bestWindowStart = 0;
  let bestWindowEnd = Math.min(displayText.length, maxLength);

  if (displayText.length > maxLength) {
    let bestScore = -1;
    const leadPadding = Math.floor(maxLength * 0.25);
    for (const anchor of activeSpans) {
      const candidateStart = Math.max(
        0,
        Math.min(anchor.start - leadPadding, displayText.length - maxLength)
      );
      const candidateEnd = Math.min(displayText.length, candidateStart + maxLength);
      let count = 0;
      for (const span of activeSpans) {
        if (span.start >= candidateStart && span.end <= candidateEnd) {
          count += 1;
        }
      }
      if (count > bestScore) {
        bestScore = count;
        bestWindowStart = candidateStart;
        bestWindowEnd = candidateEnd;
      }
    }
  }

  // Render highlighted window without splitting inside a mark span
  let result = '';
  let cursor = bestWindowStart;

  for (const span of activeSpans) {
    if (span.end <= bestWindowStart) continue;
    if (span.start >= bestWindowEnd) break;

    const segStart = Math.max(span.start, bestWindowStart);
    const segEnd = Math.min(span.end, bestWindowEnd);

    if (segStart > cursor) {
      result += displayText.slice(cursor, segStart);
    }
    if (segEnd > segStart) {
      result += `<mark>${displayText.slice(segStart, segEnd)}</mark>`;
    }
    cursor = segEnd;
  }

  if (cursor < bestWindowEnd) {
    result += displayText.slice(cursor, bestWindowEnd);
  }

  const prefix = bestWindowStart > 0 ? '…' : '';
  const suffix = bestWindowEnd < displayText.length ? '…' : '';

  return {
    snippet: `${prefix}${result.trim()}${suffix}`,
    matchedTerms: Array.from(matchedTermsSet)
  };
}

/**
 * Lightweight token estimate for CJK + English mixed text (no external tokenizer required).
 */
export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }
  const cjkMatches = trimmed.match(CJK_CHAR_REGEX);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkCount = Math.max(0, trimmed.length - cjkCount);
  return Math.max(1, Math.ceil(cjkCount + nonCjkCount / 4));
}
