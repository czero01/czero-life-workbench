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
  format: 'rss' | 'atom' | 'json';
  feedTitle: string;
  feedLink?: string;
  items: ParsedFeedItem[];
}

/**
 * Extract http(s) feed URLs from newline/comma-separated text OR OPML XML (`xmlUrl="..."`).
 */
export function extractFeedUrlsFromTextOrOpml(raw: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const push = (candidate: string) => {
    const cleaned = decodeEntities(candidate).trim();
    if (!/^https?:\/\/\S+$/i.test(cleaned)) return;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      urls.push(cleaned);
    }
  };

  // Detect OPML outline xmlUrl attributes first
  if (/<opml\b/i.test(raw) || /\bxmlUrl\s*=/i.test(raw)) {
    const xmlUrlRegex = /\bxmlUrl\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
    let match: RegExpExecArray | null;
    while ((match = xmlUrlRegex.exec(raw)) !== null) {
      push(match[1] ?? match[2] ?? '');
    }
  }

  for (const line of raw.split(/[\r\n]+/)) {
    const trimmed = line.trim().replace(/^[-*•\d.)\s]+/, '').trim();
    if (/^https?:\/\/\S+$/i.test(trimmed)) {
      push(trimmed);
    }
  }

  return urls;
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

function parseJsonFeed(raw: string, fallbackIso?: string): ParsedFeed | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.items)) {
    return null;
  }
  const version = typeof obj.version === 'string' ? obj.version : '';
  const hasJsonFeedShape =
    version.includes('jsonfeed.org') || typeof obj.title === 'string';
  if (!hasJsonFeedShape) {
    return null;
  }

  const feedTitle =
    typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : 'JSON Feed';
  const feedLink =
    typeof obj.home_page_url === 'string' && obj.home_page_url.trim()
      ? obj.home_page_url.trim()
      : typeof obj.feed_url === 'string' && obj.feed_url.trim()
        ? obj.feed_url.trim()
        : undefined;

  const items: ParsedFeedItem[] = [];
  for (const rawItem of obj.items) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
    const item = rawItem as Record<string, unknown>;
    const rawTitle =
      typeof item.title === 'string' && item.title.trim()
        ? item.title.trim()
        : typeof item.summary === 'string' && item.summary.trim()
          ? item.summary.trim().slice(0, 120)
          : '(无标题)';
    const link =
      typeof item.url === 'string' && item.url.trim()
        ? item.url.trim()
        : typeof item.external_url === 'string' && item.external_url.trim()
          ? item.external_url.trim()
          : undefined;
    const id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : link ?? rawTitle;
    const rawContent =
      typeof item.content_text === 'string' && item.content_text.trim()
        ? item.content_text.trim()
        : typeof item.content_html === 'string' && item.content_html.trim()
          ? stripHtmlTags(item.content_html)
          : typeof item.summary === 'string' && item.summary.trim()
            ? stripHtmlTags(item.summary)
            : rawTitle;
    let author: string | undefined;
    if (Array.isArray(item.authors) && item.authors.length > 0) {
      const firstAuthor = item.authors[0] as Record<string, unknown> | undefined;
      if (firstAuthor && typeof firstAuthor.name === 'string' && firstAuthor.name.trim()) {
        author = firstAuthor.name.trim();
      }
    } else if (item.author && typeof item.author === 'object') {
      const a = item.author as Record<string, unknown>;
      if (typeof a.name === 'string' && a.name.trim()) {
        author = a.name.trim();
      }
    }
    const publishedAt = normalizeDate(
      typeof item.date_published === 'string'
        ? item.date_published
        : typeof item.date_modified === 'string'
          ? item.date_modified
          : undefined,
      fallbackIso
    );
    const categories = Array.isArray(item.tags)
      ? Array.from(new Set(item.tags.map((t) => String(t).trim()).filter(Boolean)))
      : [];

    items.push({
      id,
      title: rawTitle,
      link,
      content: rawContent || rawTitle,
      author,
      publishedAt,
      categories
    });
  }

  return { format: 'json', feedTitle, feedLink, items };
}

/**
 * Zero-dependency RSS 2.0 / 1.0, Atom 1.0, and JSON Feed 1.1 parser.
 */
export function parseXmlFeed(xml: string, fallbackIso?: string): ParsedFeed {
  const trimmed = xml.trim();
  if (trimmed.startsWith('{')) {
    const jsonFeed = parseJsonFeed(trimmed, fallbackIso);
    if (jsonFeed) return jsonFeed;
  }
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
