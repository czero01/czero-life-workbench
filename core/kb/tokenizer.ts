import { expandQuerySynonyms } from './synonyms.js';

const TOKEN_SCAN_REGEX =
  /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+)|((?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}])+)/gu;

const CJK_CHAR_REGEX = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const PURE_CJK_REGEX = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+$/u;

const zhWordSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
    : null;

const QUERY_STOPWORDS = new Set([
  // Chinese conversational & structural stopwords
  '的', '了', '呢', '吧', '啊', '呀', '吗', '嘛', '哦', '哈', '着', '过',
  '是', '在', '有', '和', '与', '及', '或', '也', '都', '就', '很', '把', '被', '让', '给', '对', '从', '到', '向', '跟',
  '我', '你', '他', '她', '它', '我们', '你们', '他们', '自己', '这', '那', '这个', '那个', '这些', '那些', '这里', '那里', '那边', '这边',
  '什么', '怎么', '怎样', '如何', '为什么', '为何', '多少', '几', '哪里', '哪儿', '哪个', '哪些', '谁', '什么时候', '何时',
  '帮', '帮我', '请', '请问', '麻烦', '查', '查一下', '找', '找一下', '看', '看一下', '搜', '搜一下', '搜搜', '一下', '一些', '一点',
  '关于', '有关', '相关', '大概', '左右', '可以', '能够', '应该', '需要', '想要', '想', '去', '来', '做', '办', '怎么办',
  // English stopwords
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'about', 'from', 'as',
  'and', 'or', 'not', 'but', 'if', 'then', 'so', 'that', 'this', 'these', 'those',
  'how', 'what', 'when', 'where', 'who', 'why', 'which', 'can', 'could', 'should', 'would', 'do', 'does', 'did',
  'my', 'your', 'our', 'their', 'me', 'i', 'you', 'we', 'it'
]);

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

export interface SearchTermGroup {
  /** Representative term (from Intl.Segmenter word or alpha token). */
  term: string;
  /** FTS tokens required for an exact match of this word (e.g. bigrams within the word). */
  exactTokens: string[];
  /** Optional synonym variant token lists for relaxed semantic-bridge recall. */
  synonymTokenSets: string[][];
  /** Human-readable synonym words for snippet highlighting. */
  synonymWords: string[];
}

export interface ExtractedSearchPlan extends ExtractedQueryTokens {
  /** Segmented words from Intl.Segmenter + alpha tokens (no cross-word bigrams). */
  segmentedTerms: string[];
  /** Stopword-filtered content words (falls back to segmentedTerms if all filtered). */
  contentTerms: string[];
  /** Per-word FTS token groups (word-bounded bigrams + optional synonym peers). */
  termGroups: SearchTermGroup[];
  /** All unique tokens from contentTerms (word-bounded, without cross-word noise). */
  segmentedFtsTokens: string[];
  /** All unique synonym terms expanded for highlight matching. */
  synonymHighlightTerms: string[];
}

/**
 * Splits camelCase/PascalCase English identifiers (e.g. `schemaMigration` -> `['schema', 'migration']`)
 * while preserving the original lowercased token as well.
 */
function splitCamelParts(rawWord: string): string[] {
  const parts = rawWord
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/\s+/)
    .filter((p) => p.length >= 2);
  return parts.length > 1 ? parts : [];
}

/**
 * Segments a contiguous CJK string into linguistic words using Node's built-in ICU Intl.Segmenter.
 */
export function segmentCjkWords(cjkRun: string): string[] {
  if (!cjkRun) return [];
  if (!zhWordSegmenter) return [cjkRun];
  const words: string[] = [];
  for (const seg of zhWordSegmenter.segment(cjkRun)) {
    const w = seg.segment.trim();
    if (w) words.push(w);
  }
  return words.length > 0 ? words : [cjkRun];
}

function termToFtsTokens(term: string): string[] {
  const normalized = term.normalize('NFKC').toLowerCase().trim();
  if (!normalized) return [];

  if (PURE_CJK_REGEX.test(normalized)) {
    const chars = Array.from(normalized);
    if (chars.length === 1) return [chars[0]];
    const bigrams: string[] = [];
    for (let i = 0; i < chars.length - 1; i += 1) {
      bigrams.push(chars[i] + chars[i + 1]);
    }
    return bigrams;
  }

  // Multi-word or mixed phrase (e.g. "rate limit" or "163邮箱")
  const tokens: string[] = [];
  TOKEN_SCAN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_SCAN_REGEX.exec(normalized)) !== null) {
    const cjk = match[1];
    const word = match[2];
    if (cjk) {
      const chars = Array.from(cjk);
      if (chars.length === 1) {
        tokens.push(chars[0]);
      } else {
        for (let i = 0; i < chars.length - 1; i += 1) {
          tokens.push(chars[i] + chars[i + 1]);
        }
      }
    } else if (word) {
      tokens.push(word);
    }
  }
  return tokens;
}

/**
 * Pre-tokenizes text for SQLite FTS5 indexing using:
 * - NFKC normalization + lowercasing
 * - CJK unigrams + adjacent bigrams + Intl.Segmenter 3+-char whole words
 * - Alphanumeric/English lowercase tokens + camelCase sub-parts (e.g. "163", "ai", "455")
 */
export function tokenizeForFts(text: string): string {
  if (!text) {
    return '';
  }

  const nfkc = text.normalize('NFKC');
  const tokens: string[] = [];

  TOKEN_SCAN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_SCAN_REGEX.exec(nfkc)) !== null) {
    const cjkRun = match[1];
    const wordRun = match[2];

    if (cjkRun) {
      const lowerCjk = cjkRun.toLowerCase();
      const chars = Array.from(lowerCjk);
      for (let i = 0; i < chars.length; i += 1) {
        tokens.push(chars[i]);
        if (i + 1 < chars.length) {
          tokens.push(chars[i] + chars[i + 1]);
        }
      }
      // Also emit 3+-char Chinese linguistic words from Intl.Segmenter for exact whole-word BM25 matching
      if (chars.length >= 3 && zhWordSegmenter) {
        for (const seg of zhWordSegmenter.segment(lowerCjk)) {
          const w = seg.segment;
          if (Array.from(w).length >= 3) {
            tokens.push(w);
          }
        }
      }
    } else if (wordRun) {
      const lowerWord = wordRun.toLowerCase();
      tokens.push(lowerWord);
      const camelParts = splitCamelParts(wordRun);
      for (const part of camelParts) {
        if (part !== lowerWord) {
          tokens.push(part);
        }
      }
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
 * Builds an upgraded linguistic search plan using Node 22's built-in Intl.Segmenter:
 * - Splits compound Chinese queries ("王总报价", "预算复盘") into word-bounded terms
 *   so missing cross-word bigrams ("总报", "算复") never cause false 0-hit searches.
 * - Filters conversational stopwords when substantive terms exist.
 * - Attaches conservative L0 bilingual synonym expansions per content term.
 */
export function extractSearchPlan(
  query: string,
  customSynonyms?: string[][]
): ExtractedSearchPlan {
  const base = extractQueryTokens(query);
  const segmentedTerms: string[] = [];
  const segSeen = new Set<string>();

  const pushSeg = (term: string): void => {
    const cleaned = term.trim();
    if (!cleaned || segSeen.has(cleaned)) return;
    segSeen.add(cleaned);
    segmentedTerms.push(cleaned);
  };

  const normalized = query.normalize('NFKC').toLowerCase();
  TOKEN_SCAN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_SCAN_REGEX.exec(normalized)) !== null) {
    const cjkRun = match[1];
    const wordRun = match[2];
    if (cjkRun) {
      const words = segmentCjkWords(cjkRun);
      for (const w of words) {
        pushSeg(w);
      }
    } else if (wordRun) {
      pushSeg(wordRun);
    }
  }

  const filteredContent = segmentedTerms.filter((term) => !QUERY_STOPWORDS.has(term));
  const contentTerms = filteredContent.length > 0 ? filteredContent : segmentedTerms;

  // Lookup synonyms on both individual segmented words and full CJK runs (in case a synonym phrase spans segments)
  const synLookupInputs = Array.from(new Set([...contentTerms, ...base.cjkRuns]));
  const synonymMap = expandQuerySynonyms(synLookupInputs, customSynonyms);

  const termGroups: SearchTermGroup[] = [];
  const segmentedFtsTokens: string[] = [];
  const segTokenSeen = new Set<string>();
  const synonymHighlightSet = new Set<string>();

  for (const term of contentTerms) {
    const exactTokens = termToFtsTokens(term);
    for (const tok of exactTokens) {
      if (!segTokenSeen.has(tok)) {
        segTokenSeen.add(tok);
        segmentedFtsTokens.push(tok);
      }
    }

    const synWords = synonymMap.get(term) ?? [];
    const synonymTokenSets: string[][] = [];
    for (const syn of synWords) {
      const toks = termToFtsTokens(syn);
      if (toks.length > 0) {
        synonymTokenSets.push(toks);
        synonymHighlightSet.add(syn);
      }
    }

    if (exactTokens.length > 0) {
      termGroups.push({
        term,
        exactTokens,
        synonymTokenSets,
        synonymWords: synWords
      });
    }
  }

  // Also attach synonyms matched on adjacent merged terms or full CJK runs not already in contentTerms
  for (const [synKey, synWords] of synonymMap.entries()) {
    if (contentTerms.includes(synKey) || synWords.length === 0) continue;
    const exactTokens = termToFtsTokens(synKey);
    const synonymTokenSets: string[][] = [];
    for (const syn of synWords) {
      const toks = termToFtsTokens(syn);
      if (toks.length > 0) {
        synonymTokenSets.push(toks);
        synonymHighlightSet.add(syn);
      }
    }
    if (synonymTokenSets.length > 0) {
      termGroups.push({
        term: synKey,
        exactTokens,
        synonymTokenSets,
        synonymWords: synWords
      });
    }
  }

  return {
    ...base,
    segmentedTerms,
    contentTerms,
    termGroups,
    segmentedFtsTokens,
    synonymHighlightTerms: Array.from(synonymHighlightSet).sort((a, b) => b.length - a.length)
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

/**
 * Safely encodes a word token set as an FTS5 sub-expression (quotes every token;
 * optionally enables prefix matching on 3+-char pure ASCII alphanumeric words).
 */
export function buildFtsTermClause(tokens: string[], allowAsciiPrefix = false): string {
  const parts = tokens
    .map((token) => token.replace(/"/g, '').trim())
    .filter((token) => token.length > 0)
    .map((token) => {
      if (allowAsciiPrefix && /^[a-z0-9]{3,}$/.test(token)) {
        return `"${token}"*`;
      }
      return `"${token}"`;
    });

  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  return `(${parts.join(' AND ')})`;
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
  /** Additional terms (e.g. matched synonyms) to highlight when exact query tokens are absent. */
  extraHighlightTerms?: string[];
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
  const extraTerms = (options?.extraHighlightTerms ?? [])
    .map((t) => t.normalize('NFKC').trim())
    .filter((t) => t.length >= 2);

  // Prefer full CJK runs + alpha tokens first; include segmented words, bigrams, and synonym fallbacks
  const segmentedCjk = extracted.cjkRuns.flatMap((run) => segmentCjkWords(run)).filter((w) => w.length >= 2);
  const primaryTerms = [
    ...new Set([...extracted.cjkRuns, ...segmentedCjk, ...extracted.alphaTokens])
  ].sort((a, b) => b.length - a.length);
  const allTerms = [...new Set([...extracted.highlightTerms, ...extraTerms])].sort(
    (a, b) => b.length - a.length
  );

  const displayText = cleanedText.normalize('NFKC');
  const lowerDisplay = displayText.toLowerCase();

  const primarySearch = findMatchSpans(lowerDisplay, primaryTerms);
  let activeSpans = primarySearch.spans;
  if (activeSpans.length === 0) {
    activeSpans = findMatchSpans(lowerDisplay, allTerms).spans;
  }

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
    for (const term of [...extracted.strictTokens, ...extraTerms]) {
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
