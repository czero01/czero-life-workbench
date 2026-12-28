import path from 'node:path';
import zlib from 'node:zlib';

export interface ParsedLocalDocument {
  title: string;
  content: string;
  sourceType: string;
  author?: string;
  occurredAt?: string;
  tags: string[];
  meta: Record<string, unknown>;
}

export function decodeBufferSmart(buffer: Buffer): string {
  // UTF-8 BOM
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buffer.subarray(3));
  }
  // UTF-16 LE/BE BOM
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buffer.subarray(2));
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buffer);
    } catch {
      return buffer.toString('utf-8');
    }
  }
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    });
}

/**
 * Zero-dependency ZIP entry reader using Central Directory (falls back to Local File Headers).
 */
export function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();

  // Locate End of Central Directory (0x06054b50) scanning backwards (max comment 65535 + 22)
  const minPos = Math.max(0, buffer.length - 65557);
  let eocdPos = -1;
  for (let i = buffer.length - 22; i >= minPos; i--) {
    if (
      buffer[i] === 0x50 &&
      buffer[i + 1] === 0x4b &&
      buffer[i + 2] === 0x05 &&
      buffer[i + 3] === 0x06
    ) {
      eocdPos = i;
      break;
    }
  }

  if (eocdPos !== -1) {
    const cdSize = buffer.readUInt32LE(eocdPos + 12);
    const cdOffset = buffer.readUInt32LE(eocdPos + 16);
    let pos = cdOffset;
    const cdEnd = Math.min(buffer.length, cdOffset + cdSize);

    while (pos + 46 <= cdEnd) {
      const sig = buffer.readUInt32LE(pos);
      if (sig !== 0x02014b50) break;

      const compressionMethod = buffer.readUInt16LE(pos + 10);
      const compressedSize = buffer.readUInt32LE(pos + 20);
      const fileNameLen = buffer.readUInt16LE(pos + 28);
      const extraLen = buffer.readUInt16LE(pos + 30);
      const commentLen = buffer.readUInt16LE(pos + 32);
      const localHeaderOffset = buffer.readUInt32LE(pos + 42);

      const fileName = buffer.subarray(pos + 46, pos + 46 + fileNameLen).toString('utf-8');
      pos += 46 + fileNameLen + extraLen + commentLen;

      if (localHeaderOffset + 30 > buffer.length) continue;
      if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

      const lfhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
      const lfhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > buffer.length) continue;

      const slice = buffer.subarray(dataStart, dataEnd);
      try {
        if (compressionMethod === 0) {
          entries.set(fileName, Buffer.from(slice));
        } else if (compressionMethod === 8) {
          entries.set(fileName, zlib.inflateRawSync(slice));
        }
      } catch {
        // Ignore corrupted individual entry
      }
    }
    return entries;
  }

  // Fallback: scan local file headers sequentially
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== 0x04034b50) break;
    const compressionMethod = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const fileNameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const fileName = buffer.subarray(offset + 30, offset + 30 + fileNameLen).toString('utf-8');
    const dataStart = offset + 30 + fileNameLen + extraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) break;

    const slice = buffer.subarray(dataStart, dataEnd);
    try {
      if (compressionMethod === 0) {
        entries.set(fileName, Buffer.from(slice));
      } else if (compressionMethod === 8) {
        entries.set(fileName, zlib.inflateRawSync(slice));
      }
    } catch {
      // ignore
    }
    offset = dataEnd;
  }
  return entries;
}

function extractWordXmlParagraphs(xml: string): string {
  const paragraphs: string[] = [];
  const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let pMatch: RegExpExecArray | null;

  while ((pMatch = pRegex.exec(xml)) !== null) {
    const inner = pMatch[1];
    // Preserve tabs and explicit line breaks inside a paragraph
    const normalized = inner
      .replace(/<w:tab\s*\/>/g, '\t')
      .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '\n');

    const chunks: string[] = [];
    const tokenRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|\n|\t/g;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tokenRegex.exec(normalized)) !== null) {
      if (tMatch[1] !== undefined) {
        chunks.push(decodeXmlEntities(tMatch[1]));
      } else {
        chunks.push(tMatch[0]);
      }
    }
    const line = chunks.join('').trim();
    if (line) {
      paragraphs.push(line);
    }
  }

  return paragraphs.join('\n\n').trim();
}

export function extractDocxText(buffer: Buffer): string {
  const entries = readZipEntries(buffer);
  const parts: string[] = [];

  const mainXml = entries.get('word/document.xml');
  if (mainXml) {
    const text = extractWordXmlParagraphs(mainXml.toString('utf-8'));
    if (text) parts.push(text);
  }

  for (const extraName of ['word/footnotes.xml', 'word/comments.xml']) {
    const extra = entries.get(extraName);
    if (extra) {
      const text = extractWordXmlParagraphs(extra.toString('utf-8'));
      if (text) parts.push(text);
    }
  }

  return parts.join('\n\n').trim();
}

function decodePdfLiteralString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1];
      if (next === 'n') {
        out += '\n';
        i += 1;
      } else if (next === 'r') {
        out += '\r';
        i += 1;
      } else if (next === 't') {
        out += '\t';
        i += 1;
      } else if (next === 'b') {
        out += '\b';
        i += 1;
      } else if (next === 'f') {
        out += '\f';
        i += 1;
      } else if (next === '(' || next === ')' || next === '\\') {
        out += next;
        i += 1;
      } else if (next === '\r' || next === '\n') {
        // Line continuation
        i += next === '\r' && raw[i + 2] === '\n' ? 2 : 1;
      } else if (/[0-7]/.test(next)) {
        const oct = raw.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)?.[0] ?? next;
        out += String.fromCharCode(Number.parseInt(oct, 8));
        i += oct.length;
      } else {
        out += next;
        i += 1;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function decodePdfHexString(hexRaw: string, cmap?: Map<string, string>): string {
  const clean = hexRaw.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  if (clean.length === 0) return '';

  // UTF-16BE with BOM (FEFF)
  if (clean.startsWith('FEFF')) {
    const bytes = Buffer.from(clean.slice(4), 'hex');
    return new TextDecoder('utf-16be').decode(bytes);
  }

  // Try CMap lookup (4-hex-digit CID or 2-hex-digit)
  if (cmap && cmap.size > 0) {
    let mapped = '';
    let matchedAny = false;
    if (clean.length % 4 === 0) {
      for (let i = 0; i < clean.length; i += 4) {
        const key = clean.slice(i, i + 4);
        const val = cmap.get(key);
        if (val !== undefined) {
          mapped += val;
          matchedAny = true;
        }
      }
      if (matchedAny) return mapped;
    }
    if (clean.length % 2 === 0) {
      for (let i = 0; i < clean.length; i += 2) {
        const key = clean.slice(i, i + 2);
        const val = cmap.get(key);
        if (val !== undefined) {
          mapped += val;
          matchedAny = true;
        }
      }
      if (matchedAny) return mapped;
    }
  }

  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  const bytes = Buffer.from(padded, 'hex');
  return decodeBufferSmart(bytes);
}

function parseToUnicodeCMap(streamText: string, cmap: Map<string, string>): void {
  const bfcharRegex = /beginbfchar([\s\S]*?)endbfchar/g;
  let m: RegExpExecArray | null;
  while ((m = bfcharRegex.exec(streamText)) !== null) {
    const pairRegex = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let p: RegExpExecArray | null;
    while ((p = pairRegex.exec(m[1])) !== null) {
      const src = p[1].toUpperCase();
      const dstHex = p[2];
      const bytes = Buffer.from(dstHex.length % 2 === 1 ? `0${dstHex}` : dstHex, 'hex');
      const decoded =
        bytes.length >= 2 && bytes.length % 2 === 0
          ? new TextDecoder('utf-16be').decode(bytes)
          : bytes.toString('latin1');
      cmap.set(src, decoded);
    }
  }
}

function extractTextOperatorsFromStream(streamText: string, cmap: Map<string, string>): string[] {
  const chunks: string[] = [];
  const btRegex = /\bBT\b([\s\S]*?)\bET\b/g;
  let block: RegExpExecArray | null;

  while ((block = btRegex.exec(streamText)) !== null) {
    const body = block[1];
    let i = 0;
    const len = body.length;
    const blockStrings: string[] = [];

    const readLiteral = (): string => {
      i += 1; // skip '('
      let depth = 1;
      let raw = '';
      while (i < len && depth > 0) {
        const c = body[i];
        if (c === '\\' && i + 1 < len) {
          raw += c + body[i + 1];
          i += 2;
          continue;
        }
        if (c === '(') depth += 1;
        else if (c === ')') {
          depth -= 1;
          if (depth === 0) {
            i += 1;
            break;
          }
        }
        raw += c;
        i += 1;
      }
      return decodePdfLiteralString(raw);
    };

    const readHex = (): string => {
      i += 1; // skip '<'
      let raw = '';
      while (i < len && body[i] !== '>') {
        raw += body[i];
        i += 1;
      }
      i += 1; // skip '>'
      return decodePdfHexString(raw, cmap);
    };

    while (i < len) {
      const c = body[i];
      if (c === '(') {
        const s = readLiteral();
        if (s) blockStrings.push(s);
      } else if (c === '<' && body[i + 1] !== '<') {
        const s = readHex();
        if (s) blockStrings.push(s);
      } else if (c === '[') {
        i += 1;
        let arrText = '';
        while (i < len && body[i] !== ']') {
          if (body[i] === '(') {
            arrText += readLiteral();
          } else if (body[i] === '<' && body[i + 1] !== '<') {
            arrText += readHex();
          } else {
            i += 1;
          }
        }
        i += 1;
        if (arrText) blockStrings.push(arrText);
      } else {
        i += 1;
      }
    }

    const joined = blockStrings.join(' ').replace(/\s+/g, ' ').trim();
    if (joined) chunks.push(joined);
  }

  return chunks;
}

/**
 * Pure-JS PDF text extractor with FlateDecode & ToUnicode CMap support
 * and graceful fallback notice for image-only / scanned PDFs.
 */
export function extractPdfText(buffer: Buffer): { text: string; imageOnlyFallback: boolean } {
  const latin = buffer.toString('latin1');
  const streams: string[] = [];
  const cmap = new Map<string, string>();

  const streamRegex = /stream\r?\n([\s\S]*?)\r?\n?endstream/g;
  let match: RegExpExecArray | null;

  while ((match = streamRegex.exec(latin)) !== null) {
    const headerWindow = latin.slice(Math.max(0, match.index - 240), match.index);
    const isFlate = /\/FlateDecode\b/.test(headerWindow);
    const rawBytes = Buffer.from(match[1], 'latin1');

    let decodedText = '';
    if (isFlate) {
      try {
        decodedText = zlib.inflateSync(rawBytes).toString('latin1');
      } catch {
        try {
          decodedText = zlib.inflateRawSync(rawBytes).toString('latin1');
        } catch {
          continue;
        }
      }
    } else {
      decodedText = rawBytes.toString('latin1');
    }

    if (decodedText.includes('beginbfchar')) {
      parseToUnicodeCMap(decodedText, cmap);
    }
    streams.push(decodedText);
  }

  const allTextChunks: string[] = [];
  for (const s of streams) {
    if (s.includes('BT') && s.includes('ET')) {
      allTextChunks.push(...extractTextOperatorsFromStream(s, cmap));
    }
  }

  // Filter out binary garbage while keeping printable ASCII & CJK text
  const cleaned = allTextChunks
    .map((line) => line.replace(/[^\x20-\x7E\u4E00-\u9FFF\u3000-\u303F\uFF00-\uFFEF\n\t]/g, '').trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (cleaned.length < 4) {
    return {
      text: '[此 PDF 为扫描图片版或采用了特殊嵌入式字体编码，纯文本提取为空。建议先使用 OCR 工具转为可搜索 PDF 或导出为 Markdown 后再次同步。]',
      imageOnlyFallback: true
    };
  }

  return { text: cleaned, imageOnlyFallback: false };
}

function parseFrontmatter(raw: string): {
  meta: Record<string, string | string[]>;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) {
    return { meta: {}, body: raw };
  }
  const meta: Record<string, string | string[]> = {};
  const lines = match[1].split(/\r?\n/);
  let currentListKey: string | null = null;

  for (const line of lines) {
    const listItem = /^\s*-\s+(.+)$/.exec(line);
    if (listItem && currentListKey) {
      const existing = meta[currentListKey];
      const val = listItem[1].trim().replace(/^["']|["']$/g, '');
      if (Array.isArray(existing)) existing.push(val);
      else meta[currentListKey] = [val];
      continue;
    }

    currentListKey = null;
    const kv = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const rawVal = kv[2].trim();
    if (!rawVal) {
      currentListKey = key;
      meta[key] = [];
    } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      meta[key] = rawVal
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else {
      meta[key] = rawVal.replace(/^["']|["']$/g, '');
    }
  }

  return { meta, body: match[2].trim() };
}

export function parseLocalFileBuffer(
  fileNameOrPath: string,
  buffer: Buffer,
  fallbackIsoDate: string
): ParsedLocalDocument {
  const ext = path.extname(fileNameOrPath).toLowerCase();
  const baseName = path.basename(fileNameOrPath, ext);
  const tags = new Set<string>(['local-docs', ext.replace(/^\./, '') || 'file']);

  if (ext === '.docx') {
    const text = extractDocxText(buffer);
    return {
      title: baseName,
      content: text || '(空 Word 文档)',
      sourceType: 'local-docx',
      occurredAt: fallbackIsoDate,
      tags: Array.from(tags),
      meta: { format: '.docx' }
    };
  }

  if (ext === '.pdf') {
    const { text, imageOnlyFallback } = extractPdfText(buffer);
    return {
      title: baseName,
      content: text,
      sourceType: 'local-pdf',
      occurredAt: fallbackIsoDate,
      tags: Array.from(tags),
      meta: { format: '.pdf', imageOnlyFallback }
    };
  }

  const decoded = decodeBufferSmart(buffer).trim();

  if (ext === '.md' || ext === '.markdown') {
    const { meta, body } = parseFrontmatter(decoded);
    const fmTags = meta.tags;
    if (Array.isArray(fmTags)) {
      for (const t of fmTags) tags.add(t);
    } else if (typeof fmTags === 'string' && fmTags) {
      tags.add(fmTags);
    }

    // Extract Obsidian / Flomo inline #tags (avoid markdown headings)
    const inlineTags = body.match(/(?:^|\s)#([\u4e00-\u9fffA-Za-z0-9_/-]{1,32})/g) ?? [];
    for (const rawTag of inlineTags.slice(0, 15)) {
      tags.add(rawTag.trim().slice(1));
    }

    const h1Match = /^#\s+(.+)$/m.exec(body);
    const title =
      (typeof meta.title === 'string' && meta.title.trim()) ||
      (h1Match?.[1]?.trim()) ||
      baseName;

    let occurredAt = fallbackIsoDate;
    const rawDate =
      (typeof meta.updatedat === 'string' && meta.updatedat) ||
      (typeof meta.date === 'string' && meta.date) ||
      (typeof meta.created === 'string' && meta.created);
    if (rawDate) {
      const parsed = new Date(rawDate);
      if (!Number.isNaN(parsed.getTime())) occurredAt = parsed.toISOString();
    }

    // Detect WeRead / Flomo / Obsidian flavor
    let sourceType = 'local-markdown';
    if (/微信读书|weread/i.test(fileNameOrPath) || body.includes('◆ ') || body.includes('微信读书')) {
      sourceType = 'reading-notes';
      tags.add('weread');
    } else if (/flomo/i.test(fileNameOrPath)) {
      sourceType = 'flomo-note';
      tags.add('flomo');
    } else if (/\[\[[^\]]+\]\]/.test(body)) {
      sourceType = 'obsidian-note';
      tags.add('obsidian');
    }

    return {
      title: title.slice(0, 280),
      content: body || '(空 Markdown 文档)',
      sourceType,
      author: typeof meta.author === 'string' ? meta.author : undefined,
      occurredAt,
      tags: Array.from(tags),
      meta: { format: ext, frontmatter: meta }
    };
  }

  if (ext === '.html' || ext === '.htm') {
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(decoded);
    const title = titleMatch ? decodeXmlEntities(titleMatch[1]).trim() : baseName;
    const isFlomo = /flomo/i.test(fileNameOrPath) || /class=["'][^"']*memo/i.test(decoded);
    if (isFlomo) tags.add('flomo');

    const text = decodeXmlEntities(
      decoded
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|blockquote)>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
    )
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    return {
      title: (title || baseName).slice(0, 280),
      content: text || '(空 HTML 文档)',
      sourceType: isFlomo ? 'flomo-note' : 'local-html',
      occurredAt: fallbackIsoDate,
      tags: Array.from(tags),
      meta: { format: ext }
    };
  }

  if (ext === '.json') {
    let content = decoded;
    try {
      const parsed = JSON.parse(decoded) as unknown;
      content = JSON.stringify(parsed, null, 2);
    } catch {
      // Keep raw text
    }
    return {
      title: baseName,
      content: content || '{}',
      sourceType: 'local-json',
      occurredAt: fallbackIsoDate,
      tags: Array.from(tags),
      meta: { format: '.json' }
    };
  }

  if (ext === '.csv') {
    return {
      title: baseName,
      content: decoded || '(空 CSV 文件)',
      sourceType: 'local-csv',
      occurredAt: fallbackIsoDate,
      tags: Array.from(tags),
      meta: { format: '.csv' }
    };
  }

  return {
    title: baseName,
    content: decoded || '(空文本文件)',
    sourceType: 'local-text',
    occurredAt: fallbackIsoDate,
    tags: Array.from(tags),
    meta: { format: ext || '.txt' }
  };
}
