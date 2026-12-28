export interface ParsedEmailAddress {
  name?: string;
  address: string;
  formatted: string;
}

export interface ParsedEmailMessage {
  subject: string;
  from: ParsedEmailAddress[];
  to: ParsedEmailAddress[];
  cc: ParsedEmailAddress[];
  date: string;
  messageId?: string;
  textBody: string;
  htmlBody?: string;
  attachments: string[];
  headers: Record<string, string>;
}

const CHARSET_ALIASES: Record<string, string> = {
  utf8: 'utf-8',
  'utf-8': 'utf-8',
  gb2312: 'gb18030',
  gb_2312: 'gb18030',
  'gb_2312-80': 'gb18030',
  gbk: 'gb18030',
  cp936: 'gb18030',
  x_gbk: 'gb18030',
  gb18030: 'gb18030',
  big5: 'big5',
  'big5-hkscs': 'big5',
  latin1: 'windows-1252',
  'iso-8859-1': 'windows-1252',
  'iso8859-1': 'windows-1252',
  'us-ascii': 'utf-8',
  ascii: 'utf-8',
  'windows-1252': 'windows-1252',
  'shift_jis': 'shift_jis',
  'euc-jp': 'euc-jp',
  'euc-kr': 'euc-kr'
};

export function normalizeCharset(rawCharset?: string): string {
  if (!rawCharset) return 'utf-8';
  const cleaned = rawCharset.trim().replace(/^["']|["']$/g, '').toLowerCase();
  return CHARSET_ALIASES[cleaned] ?? cleaned;
}

export function decodeBytesWithCharset(bytes: Uint8Array, rawCharset?: string): string {
  const charset = normalizeCharset(rawCharset);
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    try {
      return new TextDecoder('utf-8').decode(bytes);
    } catch {
      return Buffer.from(bytes).toString('latin1');
    }
  }
}

export function decodeQuotedPrintableToBytes(input: string, underscoreAsSpace = false): Uint8Array {
  // Remove soft line breaks first (=\r\n or =\n)
  const cleaned = input.replace(/=(?:\r\n|\r|\n)/g, '');
  const out: number[] = [];

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === '=' && i + 2 < cleaned.length && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
      out.push(Number.parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (underscoreAsSpace && ch === '_') {
      out.push(0x20);
    } else {
      const code = cleaned.charCodeAt(i);
      if (code <= 0xff) {
        out.push(code);
      } else {
        const utf8 = Buffer.from(ch, 'utf-8');
        for (const b of utf8) out.push(b);
      }
    }
  }
  return Uint8Array.from(out);
}

/**
 * Decodes RFC 2047 encoded words (`=?charset?B?...?=` and `=?charset?Q?...?=`).
 * Properly drops linear whitespace between consecutive encoded words and merges
 * adjacent words sharing the same charset before decoding bytes (critical for multi-byte CJK!).
 */
export function decodeRfc2047(input: string): string {
  if (!input || !input.includes('=?')) {
    return input;
  }

  // Collapse whitespace strictly between adjacent encoded words per RFC 2047 section 6.2
  const collapsed = input.replace(
    /(=\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)[ \t]+(?==\?[^?\s]+\?[bBqQ]\?[^?\s]*\?=)/g,
    '$1'
  );

  const tokenRegex = /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g;
  const parts: Array<
    | { kind: 'text'; text: string }
    | { kind: 'bytes'; charset: string; bytes: Uint8Array }
  > = [];

  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(collapsed)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ kind: 'text', text: collapsed.slice(lastIndex, match.index) });
    }
    const charset = normalizeCharset(match[1]);
    const encoding = match[2].toUpperCase();
    const payload = match[3];

    let bytes: Uint8Array;
    if (encoding === 'B') {
      bytes = Uint8Array.from(Buffer.from(payload, 'base64'));
    } else {
      bytes = decodeQuotedPrintableToBytes(payload, true);
    }

    const prev = parts[parts.length - 1];
    if (prev && prev.kind === 'bytes' && prev.charset === charset) {
      const merged = new Uint8Array(prev.bytes.length + bytes.length);
      merged.set(prev.bytes, 0);
      merged.set(bytes, prev.bytes.length);
      prev.bytes = merged;
    } else {
      parts.push({ kind: 'bytes', charset, bytes });
    }
    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < collapsed.length) {
    parts.push({ kind: 'text', text: collapsed.slice(lastIndex) });
  }

  return parts
    .map((p) => (p.kind === 'text' ? p.text : decodeBytesWithCharset(p.bytes, p.charset)))
    .join('');
}

function decodeHtmlEntities(input: string): string {
  const named: Record<string, string> = {
    '&nbsp;': ' ',
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&mdash;': '—',
    '&ndash;': '–',
    '&hellip;': '…',
    '&copy;': '©',
    '&yen;': '¥'
  };
  return input
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39|apos|mdash|ndash|hellip|copy|yen);/gi, (m) => {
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

export function htmlToPlainText(html: string): string {
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|section|article|header|footer)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, ' ');

  return decodeHtmlEntities(stripped)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function splitHeaderAndBody(raw: Buffer): { headerText: string; bodyBuffer: Buffer } {
  const crlfcrlf = raw.indexOf('\r\n\r\n');
  const lflf = raw.indexOf('\n\n');

  let sepIndex = -1;
  let sepLen = 0;
  if (crlfcrlf !== -1 && (lflf === -1 || crlfcrlf < lflf)) {
    sepIndex = crlfcrlf;
    sepLen = 4;
  } else if (lflf !== -1) {
    sepIndex = lflf;
    sepLen = 2;
  }

  if (sepIndex === -1) {
    return {
      headerText: raw.toString('latin1'),
      bodyBuffer: Buffer.alloc(0)
    };
  }

  return {
    headerText: raw.subarray(0, sepIndex).toString('latin1'),
    bodyBuffer: raw.subarray(sepIndex + sepLen)
  };
}

function parseHeaders(headerText: string): Record<string, string> {
  // Unfold RFC 5322 folded headers
  const unfolded = headerText.replace(/\r?\n[ \t]+/g, ' ');
  const lines = unfolded.split(/\r?\n/);
  const headers: Record<string, string> = {};

  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (headers[key]) {
      headers[key] = `${headers[key]}, ${val}`;
    } else {
      headers[key] = val;
    }
  }
  return headers;
}

function parseContentType(headerValue?: string): {
  mimeType: string;
  charset?: string;
  boundary?: string;
  name?: string;
} {
  if (!headerValue) {
    return { mimeType: 'text/plain' };
  }
  const [typePart, ...paramParts] = headerValue.split(';');
  const mimeType = typePart.trim().toLowerCase() || 'text/plain';
  let charset: string | undefined;
  let boundary: string | undefined;
  let name: string | undefined;

  for (const param of paramParts) {
    const eq = param.indexOf('=');
    if (eq === -1) continue;
    const k = param.slice(0, eq).trim().toLowerCase();
    const v = param.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (k === 'charset') charset = v;
    else if (k === 'boundary') boundary = v;
    else if (k === 'name') name = decodeRfc2047(v);
  }

  return { mimeType, charset, boundary, name };
}

function parseFilenameFromDisposition(headerValue?: string): string | undefined {
  if (!headerValue) return undefined;
  const matchStar = /filename\*\s*=\s*([^;]+)/i.exec(headerValue);
  if (matchStar) {
    const raw = matchStar[1].trim().replace(/^["']|["']$/g, '');
    const parts = raw.split("''");
    if (parts.length === 2) {
      try {
        return decodeURIComponent(parts[1]);
      } catch {
        return parts[1];
      }
    }
    return raw;
  }
  const match = /filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(headerValue);
  if (match) {
    return decodeRfc2047((match[1] ?? match[2] ?? '').trim());
  }
  return undefined;
}

function decodeTransferBody(bodyBuffer: Buffer, transferEncoding?: string): Uint8Array {
  const enc = (transferEncoding ?? '').trim().toLowerCase();
  if (enc === 'base64') {
    const clean = bodyBuffer.toString('ascii').replace(/[^A-Za-z0-9+/=]/g, '');
    return Uint8Array.from(Buffer.from(clean, 'base64'));
  }
  if (enc === 'quoted-printable') {
    return decodeQuotedPrintableToBytes(bodyBuffer.toString('latin1'), false);
  }
  return Uint8Array.from(bodyBuffer);
}

function extractMultipartSections(bodyBuffer: Buffer, boundary: string): Buffer[] {
  const marker = Buffer.from(`--${boundary}`, 'latin1');
  const sections: Buffer[] = [];
  let cursor = 0;

  while (cursor < bodyBuffer.length) {
    const start = bodyBuffer.indexOf(marker, cursor);
    if (start === -1) break;
    const afterMarker = start + marker.length;

    // Check closing boundary `--boundary--`
    if (
      bodyBuffer[afterMarker] === 0x2d &&
      bodyBuffer[afterMarker + 1] === 0x2d
    ) {
      break;
    }

    // Skip CRLF or LF right after boundary
    let partStart = afterMarker;
    if (bodyBuffer[partStart] === 0x0d && bodyBuffer[partStart + 1] === 0x0a) {
      partStart += 2;
    } else if (bodyBuffer[partStart] === 0x0a) {
      partStart += 1;
    }

    const nextBoundary = bodyBuffer.indexOf(marker, partStart);
    if (nextBoundary === -1) {
      sections.push(bodyBuffer.subarray(partStart));
      break;
    }

    // Trim trailing CRLF before next boundary
    let partEnd = nextBoundary;
    if (partEnd >= 2 && bodyBuffer[partEnd - 2] === 0x0d && bodyBuffer[partEnd - 1] === 0x0a) {
      partEnd -= 2;
    } else if (partEnd >= 1 && bodyBuffer[partEnd - 1] === 0x0a) {
      partEnd -= 1;
    }

    sections.push(bodyBuffer.subarray(partStart, partEnd));
    cursor = nextBoundary;
  }

  return sections;
}

export function parseAddressList(headerValue?: string): ParsedEmailAddress[] {
  if (!headerValue) return [];
  const decoded = decodeRfc2047(headerValue);
  const results: ParsedEmailAddress[] = [];
  // Split commas outside quotes
  const segments: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < decoded.length; i++) {
    const ch = decoded[i];
    if (ch === '"' && decoded[i - 1] !== '\\') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === ',' && !inQuotes) {
      segments.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) segments.push(current.trim());

  for (const seg of segments) {
    const angle = /^(.*?)<([^<>\s]+@[^<>\s]+)>$/.exec(seg);
    if (angle) {
      const name = angle[1].trim().replace(/^["']|["']$/g, '').trim();
      const address = angle[2].trim();
      results.push({
        name: name || undefined,
        address,
        formatted: name ? `${name} <${address}>` : address
      });
    } else if (seg.includes('@')) {
      const address = seg.replace(/^["']|["']$/g, '').trim();
      results.push({ address, formatted: address });
    } else if (seg.length > 0) {
      results.push({ address: seg, formatted: seg });
    }
  }
  return results;
}

export function parseRawMimeEmail(rawInput: Buffer | string, fallbackDate?: string): ParsedEmailMessage {
  const rawBuffer = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput, 'utf-8');
  const { headerText, bodyBuffer } = splitHeaderAndBody(rawBuffer);
  const headers = parseHeaders(headerText);

  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: string[] = [];

  const walkPart = (partHeaders: Record<string, string>, partBody: Buffer, depth: number): void => {
    if (depth > 8) return;
    const ct = parseContentType(partHeaders['content-type']);
    const disp = partHeaders['content-disposition'] ?? '';
    const filename = parseFilenameFromDisposition(disp) ?? ct.name;

    if (ct.mimeType.startsWith('multipart/') && ct.boundary) {
      const sections = extractMultipartSections(partBody, ct.boundary);
      for (const section of sections) {
        const split = splitHeaderAndBody(section);
        const childHeaders = parseHeaders(split.headerText);
        walkPart(childHeaders, split.bodyBuffer, depth + 1);
      }
      return;
    }

    if (disp.toLowerCase().startsWith('attachment') || (!ct.mimeType.startsWith('text/') && filename)) {
      if (filename) attachments.push(filename);
      return;
    }

    if (ct.mimeType === 'text/plain') {
      const bytes = decodeTransferBody(partBody, partHeaders['content-transfer-encoding']);
      const text = decodeBytesWithCharset(bytes, ct.charset).trim();
      if (text) plainParts.push(text);
    } else if (ct.mimeType === 'text/html') {
      const bytes = decodeTransferBody(partBody, partHeaders['content-transfer-encoding']);
      const html = decodeBytesWithCharset(bytes, ct.charset).trim();
      if (html) htmlParts.push(html);
    }
  };

  walkPart(headers, bodyBuffer, 0);

  const subject = decodeRfc2047(headers['subject'] ?? '').trim() || '(无主题邮件)';
  const from = parseAddressList(headers['from']);
  const to = parseAddressList(headers['to']);
  const cc = parseAddressList(headers['cc']);

  let parsedDate = fallbackDate ?? new Date().toISOString();
  if (headers['date']) {
    const dt = new Date(headers['date']);
    if (!Number.isNaN(dt.getTime())) {
      parsedDate = dt.toISOString();
    }
  }

  const htmlBody = htmlParts.length > 0 ? htmlParts.join('\n') : undefined;
  const textBody =
    plainParts.length > 0
      ? plainParts.join('\n\n')
      : htmlBody
        ? htmlToPlainText(htmlBody)
        : '';

  return {
    subject,
    from,
    to,
    cc,
    date: parsedDate,
    messageId: headers['message-id']?.trim(),
    textBody: textBody.trim(),
    htmlBody,
    attachments,
    headers
  };
}

const NOISE_SUBJECT_PATTERNS = [
  /验证码/i,
  /校验码/i,
  /动态码/i,
  /安全码/i,
  /登录提醒/i,
  /登录验证/i,
  /异地登录/i,
  /verification\s*code/i,
  /security\s*code/i,
  /one[-\s]*time\s*(?:password|passcode|code)/i,
  /\b(?:otp|2fa)\b/i,
  /confirm\s+your\s+email/i
];

export function isNoiseEmail(parsed: ParsedEmailMessage): boolean {
  if (NOISE_SUBJECT_PATTERNS.some((re) => re.test(parsed.subject))) {
    return true;
  }
  const shortBody = parsed.textBody.slice(0, 400);
  if (
    parsed.textBody.length <= 500 &&
    /(?:验证码|校验码|verification\s*code|security\s*code|one[-\s]*time\s*code)/i.test(shortBody) &&
    /\b\d{4,8}\b/.test(shortBody)
  ) {
    return true;
  }
  return false;
}
