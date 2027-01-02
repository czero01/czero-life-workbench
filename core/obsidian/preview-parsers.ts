import { readZipEntries } from '../../connectors/local-docs/parsers.js';
import type {
  ObsidianCanvasPreviewNode,
  ObsidianFilePreviewSheet,
  ObsidianFilePreviewSlide
} from './types.js';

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

export function looksLikeBinaryBuffer(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  // Allow UTF-16 BOM text files
  if (
    buffer.length >= 2 &&
    ((buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff))
  ) {
    return false;
  }
  const sampleLen = Math.min(buffer.length, 4096);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buffer[i] === 0x00) return true;
  }
  return false;
}

export function parseDelimitedTable(
  text: string,
  delimiter: ',' | '\t',
  maxRows = 500,
  maxCols = 60
): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let truncated = false;

  const pushField = () => {
    if (row.length < maxCols) {
      row.push(field);
    }
    field = '';
  };

  const pushRow = () => {
    pushField();
    if (row.length > 1 || (row.length === 1 && row[0] !== '')) {
      if (rows.length < maxRows) {
        rows.push(row);
      } else {
        truncated = true;
      }
    }
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    if (truncated) break;
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushField();
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      pushRow();
    } else if (ch === '\n') {
      pushRow();
    } else {
      field += ch;
    }
  }

  if (!truncated && (field.length > 0 || row.length > 0)) {
    pushRow();
  }

  // Normalize column count across rows for clean table rendering
  const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
  if (colCount > 0) {
    for (const r of rows) {
      while (r.length < colCount) r.push('');
    }
  }

  return { rows, truncated };
}

function excelColLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    const code = letters.charCodeAt(i) - 64; // 'A' = 1
    if (code >= 1 && code <= 26) {
      idx = idx * 26 + code;
    }
  }
  return Math.max(0, idx - 1);
}

function parseSharedStringsXml(xml: string): string[] {
  const result: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const tParts: string[] = [];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(siMatch[1])) !== null) {
      tParts.push(decodeXmlEntities(tMatch[1]));
    }
    result.push(tParts.join(''));
  }
  return result;
}

export function extractXlsxSheets(
  buffer: Buffer,
  maxSheets = 10,
  maxRows = 200,
  maxCols = 40
): ObsidianFilePreviewSheet[] {
  const entries = readZipEntries(buffer);
  const sharedStringsXml = entries.get('xl/sharedStrings.xml')?.toString('utf-8');
  const sharedStrings = sharedStringsXml ? parseSharedStringsXml(sharedStringsXml) : [];

  // Map r:id -> target path via xl/_rels/workbook.xml.rels
  const relMap = new Map<string, string>();
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf-8');
  if (relsXml) {
    const relRegex = /<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRegex.exec(relsXml)) !== null) {
      const target = rm[2].replace(/^\/+/, '');
      relMap.set(rm[1], target.startsWith('xl/') ? target : `xl/${target}`);
    }
  }

  // Collect ordered sheet list from xl/workbook.xml
  const sheetTargets: Array<{ name: string; entryPath: string }> = [];
  const wbXml = entries.get('xl/workbook.xml')?.toString('utf-8');
  if (wbXml) {
    const sheetRegex = /<sheet\b([^>]*)\/?>/g;
    let sm: RegExpExecArray | null;
    while ((sm = sheetRegex.exec(wbXml)) !== null && sheetTargets.length < maxSheets) {
      const attrs = sm[1];
      const nameMatch = /\bname="([^"]+)"/.exec(attrs);
      const ridMatch = /\br:id="([^"]+)"/.exec(attrs);
      const name = nameMatch ? decodeXmlEntities(nameMatch[1]) : `Sheet ${sheetTargets.length + 1}`;
      const mappedPath = ridMatch ? relMap.get(ridMatch[1]) : undefined;
      const fallbackPath = `xl/worksheets/sheet${sheetTargets.length + 1}.xml`;
      const entryPath = mappedPath && entries.has(mappedPath) ? mappedPath : fallbackPath;
      if (entries.has(entryPath)) {
        sheetTargets.push({ name, entryPath });
      }
    }
  }

  // Fallback: enumerate xl/worksheets/sheet*.xml directly
  if (sheetTargets.length === 0) {
    const wsEntries = Array.from(entries.keys())
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number(a.match(/sheet(\d+)\.xml/i)?.[1] ?? 0);
        const nb = Number(b.match(/sheet(\d+)\.xml/i)?.[1] ?? 0);
        return na - nb;
      })
      .slice(0, maxSheets);
    for (let i = 0; i < wsEntries.length; i += 1) {
      sheetTargets.push({ name: `Sheet ${i + 1}`, entryPath: wsEntries[i] });
    }
  }

  const sheets: ObsidianFilePreviewSheet[] = [];
  for (const target of sheetTargets) {
    const sheetXml = entries.get(target.entryPath)?.toString('utf-8');
    if (!sheetXml) continue;

    const rows: string[][] = [];
    let truncated = false;
    const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rowMatch: RegExpExecArray | null;

    while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
      if (rows.length >= maxRows) {
        truncated = true;
        break;
      }
      const cells: string[] = [];
      const cellRegex = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cellMatch: RegExpExecArray | null;
      let implicitCol = 0;

      while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
        const attrs = cellMatch[1];
        const inner = cellMatch[2] ?? '';
        const refMatch = /\br="([A-Za-z]+)\d+"/.exec(attrs);
        const colIdx = refMatch ? excelColLettersToIndex(refMatch[1].toUpperCase()) : implicitCol;
        implicitCol = colIdx + 1;
        if (colIdx >= maxCols) continue;

        const typeMatch = /\bt="([^"]+)"/.exec(attrs);
        const cellType = typeMatch?.[1] ?? '';

        let value = '';
        if (cellType === 'inlineStr') {
          const tParts: string[] = [];
          const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
          let tm: RegExpExecArray | null;
          while ((tm = tRe.exec(inner)) !== null) {
            tParts.push(decodeXmlEntities(tm[1]));
          }
          value = tParts.join('');
        } else {
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          const rawVal = vMatch ? decodeXmlEntities(vMatch[1]) : '';
          if (cellType === 's') {
            const sIdx = Number.parseInt(rawVal, 10);
            value = Number.isInteger(sIdx) && sharedStrings[sIdx] !== undefined ? sharedStrings[sIdx] : rawVal;
          } else if (cellType === 'b') {
            value = rawVal === '1' ? 'TRUE' : 'FALSE';
          } else {
            value = rawVal;
          }
        }

        while (cells.length <= colIdx) cells.push('');
        cells[colIdx] = value;
      }

      if (cells.some((c) => c.trim().length > 0)) {
        rows.push(cells);
      }
    }

    const colCount = rows.reduce((max, r) => Math.max(max, r.length), 0);
    for (const r of rows) {
      while (r.length < colCount) r.push('');
    }

    sheets.push({ name: target.name, rows, truncated });
  }

  return sheets;
}

export function extractPptxSlides(buffer: Buffer, maxSlides = 60): ObsidianFilePreviewSlide[] {
  const entries = readZipEntries(buffer);
  const slideEntries = Array.from(entries.keys())
    .map((key) => {
      const m = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(key);
      return m ? { key, index: Number.parseInt(m[1], 10) } : null;
    })
    .filter((item): item is { key: string; index: number } => item !== null)
    .sort((a, b) => a.index - b.index)
    .slice(0, maxSlides);

  const slides: ObsidianFilePreviewSlide[] = [];
  for (const item of slideEntries) {
    const xml = entries.get(item.key)?.toString('utf-8');
    if (!xml) continue;
    const paragraphs: string[] = [];
    const pRegex = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
    let pm: RegExpExecArray | null;
    while ((pm = pRegex.exec(xml)) !== null) {
      const chunks: string[] = [];
      const tRegex = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
      let tm: RegExpExecArray | null;
      while ((tm = tRegex.exec(pm[1])) !== null) {
        chunks.push(decodeXmlEntities(tm[1]));
      }
      const line = chunks.join('').trim();
      if (line) paragraphs.push(line);
    }
    slides.push({
      index: item.index,
      text: paragraphs.join('\n') || '（本页仅包含图形或无纯文本内容）'
    });
  }

  return slides;
}

export function parseObsidianCanvasPreview(rawText: string): {
  nodes: ObsidianCanvasPreviewNode[];
  edgeCount: number;
  formattedJson: string;
} {
  try {
    const parsed = JSON.parse(rawText) as {
      nodes?: Array<Record<string, unknown>>;
      edges?: unknown[];
    };
    const rawNodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
    const nodes: ObsidianCanvasPreviewNode[] = rawNodes.slice(0, 200).map((n, i) => {
      const type = typeof n.type === 'string' ? n.type : 'node';
      const id = typeof n.id === 'string' ? n.id : `node-${i + 1}`;
      if (type === 'file' && typeof n.file === 'string') {
        return { id, type, label: n.file, sublabel: typeof n.subpath === 'string' ? n.subpath : undefined };
      }
      if (type === 'link' && typeof n.url === 'string') {
        return { id, type, label: n.url };
      }
      if (type === 'group') {
        return { id, type, label: typeof n.label === 'string' && n.label ? n.label : '未命名分组' };
      }
      const text = typeof n.text === 'string' ? n.text.trim() : '';
      return {
        id,
        type,
        label: text.slice(0, 240) || '空白卡片'
      };
    });
    return {
      nodes,
      edgeCount: Array.isArray(parsed.edges) ? parsed.edges.length : 0,
      formattedJson: JSON.stringify(parsed, null, 2)
    };
  } catch {
    return { nodes: [], edgeCount: 0, formattedJson: rawText };
  }
}
