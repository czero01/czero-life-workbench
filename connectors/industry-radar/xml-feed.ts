export interface ParsedFeedItem {
  id: string;
  title: string;
  link?: string;
  content: string;
  author?: string;
  publishedAt: string;
  categories: string[];
}

export interface ParsedFeed {
  format: 'rss' | 'atom';
  feedTitle: string;
  feedLink?: string;
  items: ParsedFeedItem[];
}

function stripCdata(value: string): string {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function decodeEntities(input: string): string {
  const named: Record<string, string> = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&apos;': "'",
    '&#39;': "'",
    '&nbsp;': ' ',
    '&mdash;': '—',
    '&ndash;': '–',
    '&hellip;': '…'
  };
  return input
    .replace(/&(?:amp|lt|gt|quot|apos|#39|nbsp|mdash|ndash|hellip);/gi, (m) => {
      return named[m.toLowerCase()] ?? m;
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    });
}

function stripHtmlTags(raw: string): string {
  const decoded = decodeEntities(stripCdata(raw));
  return decodeEntities(
    decoded
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|h[1-6]|blockquote)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function getFirstTagInner(xml: string, tagNames: string[]): string | undefined {
  for (const tag of tagNames) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
    const match = regex.exec(xml);
    if (match && match[1] !== undefined) {
      return match[1].trim();
    }
  }
  return undefined;
}

function getAllTagInners(xml: string, tagName: string): string[] {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'gi');
  const out: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    if (match[1]) out.push(match[1].trim());
  }
  return out;
}

function parseAtomLink(entryXml: string): string | undefined {
  const linkRegex = /<link\b([^>]*)\/?>/gi;
  let fallback: string | undefined;
  let match: RegExpExecArray | null;

  while ((match = linkRegex.exec(entryXml)) !== null) {
    const attrs = match[1];
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    if (!hrefMatch) continue;
    const href = decodeEntities((hrefMatch[1] ?? hrefMatch[2] ?? '').trim());
    if (!href) continue;
    const relMatch = /\brel\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const rel = (relMatch?.[1] ?? relMatch?.[2] ?? 'alternate').toLowerCase();
    if (rel === 'alternate') return href;
    if (!fallback) fallback = href;
  }

  return fallback;
}

function parseAtomCategories(entryXml: string): string[] {
  const cats: string[] = [];
  const regex = /<category\b([^>]*)(?:\/>|>([\s\S]*?)<\/category>)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(entryXml)) !== null) {
    const attrs = match[1];
    const labelMatch = /\b(?:label|term)\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const val = labelMatch?.[1] ?? labelMatch?.[2] ?? match[2];
    if (val) {
      const clean = stripHtmlTags(val);
      if (clean) cats.push(clean);
    }
  }
  return Array.from(new Set(cats));
}

function normalizeDate(raw?: string, fallbackIso?: string): string {
  if (raw) {
    const cleaned = decodeEntities(stripCdata(raw)).trim();
    const d = new Date(cleaned);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString();
    }
  }
  return fallbackIso ?? new Date().toISOString();
}

/**
 * Zero-dependency RSS 2.0 and Atom 1.0 XML feed parser.
 */
export function parseXmlFeed(xml: string, fallbackIso?: string): ParsedFeed {
  const trimmed = xml.trim();
  const isAtom = /<feed\b[^>]*>/i.test(trimmed) && !/<rss\b/i.test(trimmed);

  if (isAtom) {
    const headerSlice = trimmed.split(/<entry\b/i)[0] ?? trimmed;
    const feedTitle = stripHtmlTags(getFirstTagInner(headerSlice, ['title']) ?? 'Atom Feed');
    const feedLink = parseAtomLink(headerSlice);
    const items: ParsedFeedItem[] = [];

    const entryRegex = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
    let match: RegExpExecArray | null;
    while ((match = entryRegex.exec(trimmed)) !== null) {
      const entryXml = match[1];
      const title = stripHtmlTags(getFirstTagInner(entryXml, ['title']) ?? '(无标题)');
      const link = parseAtomLink(entryXml);
      const rawId = getFirstTagInner(entryXml, ['id']);
      const id = rawId ? stripHtmlTags(rawId) : link ?? title;
      const rawContent =
        getFirstTagInner(entryXml, ['content', 'summary', 'description']) ?? title;
      const content = stripHtmlTags(rawContent) || title;
      const authorBlock = getFirstTagInner(entryXml, ['author']);
      const authorName = authorBlock
        ? stripHtmlTags(getFirstTagInner(authorBlock, ['name']) ?? authorBlock)
        : undefined;
      const publishedAt = normalizeDate(
        getFirstTagInner(entryXml, ['published', 'updated']),
        fallbackIso
      );
      const categories = parseAtomCategories(entryXml);

      items.push({
        id,
        title,
        link,
        content,
        author: authorName || undefined,
        publishedAt,
        categories
      });
    }

    return { format: 'atom', feedTitle, feedLink, items };
  }

  // RSS 2.0 / RSS 1.0 (RDF)
  const channelHeader = trimmed.split(/<item\b/i)[0] ?? trimmed;
  const feedTitle = stripHtmlTags(getFirstTagInner(channelHeader, ['title']) ?? 'RSS Feed');
  const feedLinkRaw = getFirstTagInner(channelHeader, ['link']);
  const feedLink = feedLinkRaw ? stripHtmlTags(feedLinkRaw) : undefined;
  const items: ParsedFeedItem[] = [];

  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(trimmed)) !== null) {
    const itemXml = match[1];
    const title = stripHtmlTags(getFirstTagInner(itemXml, ['title']) ?? '(无标题)');
    const linkRaw = getFirstTagInner(itemXml, ['link']);
    const link = linkRaw ? stripHtmlTags(linkRaw) : undefined;
    const guidRaw = getFirstTagInner(itemXml, ['guid']);
    const id = guidRaw ? stripHtmlTags(guidRaw) : link ?? title;
    const rawBody =
      getFirstTagInner(itemXml, ['content:encoded', 'description', 'summary']) ?? title;
    const content = stripHtmlTags(rawBody) || title;
    const authorRaw = getFirstTagInner(itemXml, ['dc:creator', 'author']);
    const author = authorRaw ? stripHtmlTags(authorRaw) : undefined;
    const publishedAt = normalizeDate(
      getFirstTagInner(itemXml, ['pubDate', 'dc:date', 'published', 'updated']),
      fallbackIso
    );
    const categories = Array.from(
      new Set(getAllTagInners(itemXml, 'category').map(stripHtmlTags).filter(Boolean))
    );

    items.push({
      id,
      title,
      link,
      content,
      author: author || undefined,
      publishedAt,
      categories
    });
  }

  return { format: 'rss', feedTitle, feedLink, items };
}
