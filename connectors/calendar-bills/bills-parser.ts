import crypto from 'node:crypto';
import path from 'node:path';
import type { IngestedDocument } from '../../core/connectors/types.js';
import { parseCsvRows } from '../../core/connectors/csv.js';
import { decodeBufferSmart, readZipEntries } from '../local-docs/parsers.js';

export type BillProvider = 'wechat-pay' | 'alipay' | 'generic';
export type BillDirection = 'expense' | 'income' | 'neutral';

export interface ParsedBillTransaction {
  id: string;
  provider: BillProvider;
  occurredAt: string;
  month: string;
  merchant: string;
  item: string;
  category: string;
  direction: BillDirection;
  amount: number;
  paymentMethod?: string;
  status?: string;
  note?: string;
}

export interface MonthlyBillSummary {
  provider: BillProvider;
  month: string;
  totalExpense: number;
  totalIncome: number;
  net: number;
  transactionCount: number;
  byCategory: Record<string, number>;
  topMerchants: Array<{ merchant: string; amount: number; count: number }>;
}

function parseAmount(raw: string): number {
  const cleaned = raw.replace(/[¥￥,\s+]/g, '').trim();
  const n = Number.parseFloat(cleaned);
  return Number.isFinite(n) ? Math.abs(n) : 0;
}

function normalizeBillDate(raw: string): { iso: string; month: string } {
  const trimmed = raw.trim().replace(/\//g, '-');
  // Handle Excel serial date numbers (e.g. 46086.3833333333 -> 2026-03-05 09:12:00)
  if (/^\d{5}(?:\.\d+)?$/.test(trimmed)) {
    const serial = Number.parseFloat(trimmed);
    if (Number.isFinite(serial) && serial >= 36526 && serial <= 73050) {
      const excelEpochUtcMs = Date.UTC(1899, 11, 30, 0, 0, 0);
      const ms = Math.round((excelEpochUtcMs + serial * 86_400_000) / 1000) * 1000;
      const dt = new Date(ms);
      if (!Number.isNaN(dt.getTime())) {
        const iso = dt.toISOString();
        return { iso, month: iso.slice(0, 7) };
      }
    }
  }
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/.exec(
    trimmed
  );
  if (match) {
    const [, y, mo, d, hh = '00', mm = '00', ss = '00'] = match;
    const pad = (v: string) => v.padStart(2, '0');
    const iso = `${y}-${pad(mo)}-${pad(d)}T${pad(hh)}:${pad(mm)}:${pad(ss)}.000Z`;
    return { iso, month: `${y}-${pad(mo)}` };
  }
  const dt = new Date(trimmed);
  if (!Number.isNaN(dt.getTime())) {
    const iso = dt.toISOString();
    return { iso, month: iso.slice(0, 7) };
  }
  const fallback = new Date().toISOString();
  return { iso: fallback, month: fallback.slice(0, 7) };
}

function decodeSpreadsheetXmlText(text: string): string {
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
    })
    .replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    });
}

function columnLettersToIndex(letters: string): number {
  let idx = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      idx = idx * 26 + (code - 64);
    }
  }
  return Math.max(0, idx - 1);
}

function extractInlineTextElements(xmlFragment: string): string {
  // Strip phonetic ruby runs (<rPh>...</rPh>) so they don't duplicate text
  const withoutPhonetic = xmlFragment.replace(
    /<(?:[a-zA-Z0-9_-]+:)?rPh\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_-]+:)?rPh>/g,
    ''
  );
  const parts: string[] = [];
  const tRegex = /<(?:[a-zA-Z0-9_-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?t>/g;
  let m: RegExpExecArray | null;
  while ((m = tRegex.exec(withoutPhonetic)) !== null) {
    parts.push(decodeSpreadsheetXmlText(m[1]));
  }
  return parts.join('');
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const siRegex = /<(?:[a-zA-Z0-9_-]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRegex.exec(xml)) !== null) {
    strings.push(extractInlineTextElements(m[1]));
  }
  return strings;
}

function resolveFirstWorksheetXml(normalizedEntries: Map<string, Buffer>): string | null {
  const wbBuf = normalizedEntries.get('xl/workbook.xml');
  const relsBuf = normalizedEntries.get('xl/_rels/workbook.xml.rels');

  if (wbBuf && relsBuf) {
    const wbXml = wbBuf.toString('utf-8');
    const relsXml = relsBuf.toString('utf-8');
    const sheetMatch = /<(?:[a-zA-Z0-9_-]+:)?sheet\b[^>]*\b(?:r:)?id="([^"]+)"/i.exec(wbXml);
    if (sheetMatch) {
      const targetRid = sheetMatch[1];
      const relRegex = /<Relationship\b([^>]+)\/?>/gi;
      let rm: RegExpExecArray | null;
      while ((rm = relRegex.exec(relsXml)) !== null) {
        const attrs = rm[1];
        const idMatch = /\bId="([^"]+)"/i.exec(attrs);
        const targetMatch = /\bTarget="([^"]+)"/i.exec(attrs);
        if (idMatch?.[1] === targetRid && targetMatch?.[1]) {
          const rawTarget = targetMatch[1].replace(/\\/g, '/').replace(/^\/+/, '');
          const candidateKey = rawTarget.startsWith('xl/')
            ? rawTarget.toLowerCase()
            : `xl/${rawTarget.replace(/^\.\//, '')}`.toLowerCase();
          const buf = normalizedEntries.get(candidateKey);
          if (buf) return buf.toString('utf-8');
        }
      }
    }
  }

  const direct = normalizedEntries.get('xl/worksheets/sheet1.xml');
  if (direct) return direct.toString('utf-8');

  const sheetKeys = Array.from(normalizedEntries.keys())
    .filter((k) => /^xl\/worksheets\/sheet\d*\.xml$/i.test(k))
    .sort();
  if (sheetKeys.length > 0) {
    const first = normalizedEntries.get(sheetKeys[0]);
    if (first) return first.toString('utf-8');
  }
  return null;
}

/**
 * Zero-dependency OOXML (.xlsx) worksheet row parser.
 * Supports shared strings, inline strings, numeric cells, sparse column references,
 * and WeChat Pay / Alipay exported Excel bill workbooks.
 */
export function parseXlsxRows(buffer: Buffer): string[][] {
  if (
    buffer.length < 4 ||
    buffer[0] !== 0x50 ||
    buffer[1] !== 0x4b
  ) {
    return [];
  }

  const rawEntries = readZipEntries(buffer);
  if (rawEntries.size === 0) return [];

  const normalizedEntries = new Map<string, Buffer>();
  for (const [key, val] of rawEntries.entries()) {
    const norm = key.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').toLowerCase();
    normalizedEntries.set(norm, val);
  }

  const sharedStringsBuf = normalizedEntries.get('xl/sharedstrings.xml');
  const sharedStrings = sharedStringsBuf
    ? parseSharedStringsXml(sharedStringsBuf.toString('utf-8'))
    : [];

  const sheetXml = resolveFirstWorksheetXml(normalizedEntries);
  if (!sheetXml) return [];

  const rows: string[][] = [];
  const rowRegex =
    /<(?:[a-zA-Z0-9_-]+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?row>)/g;
  const cellRegex =
    /<(?:[a-zA-Z0-9_-]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?c>)/g;
  const vRegex = /<(?:[a-zA-Z0-9_-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?v>/;
  const isRegex = /<(?:[a-zA-Z0-9_-]+:)?is\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?is>/;

  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowBody = rowMatch[1];
    if (!rowBody) continue;

    const cells: string[] = [];
    let fallbackCol = 0;
    cellRegex.lastIndex = 0;

    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] ?? '';
      const cellBody = cellMatch[2] ?? '';

      const refMatch = /\br="([A-Za-z]+)\d+"/i.exec(attrs);
      const colIdx = refMatch ? columnLettersToIndex(refMatch[1]) : fallbackCol;
      fallbackCol = colIdx + 1;

      const typeMatch = /\bt="([^"]+)"/i.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : '';

      let value = '';
      if (cellType === 'inlineStr') {
        const isMatch = isRegex.exec(cellBody);
        value = isMatch ? extractInlineTextElements(isMatch[1]) : extractInlineTextElements(cellBody);
      } else {
        const vMatch = vRegex.exec(cellBody);
        const rawV = vMatch ? decodeSpreadsheetXmlText(vMatch[1]) : '';
        if (cellType === 's') {
          const idx = Number.parseInt(rawV.trim(), 10);
          value = Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length
            ? sharedStrings[idx]
            : '';
        } else if (cellType === 'b') {
          value = rawV.trim() === '1' ? 'TRUE' : 'FALSE';
        } else {
          value = rawV;
        }
      }

      while (cells.length < colIdx) {
        cells.push('');
      }
      cells[colIdx] = value.trim();
    }

    if (cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }

  return rows;
}

function parseDirection(raw: string): BillDirection {
  const t = raw.trim();
  if (/支出|消费|expense|debit/i.test(t)) return 'expense';
  if (/收入|转入|退款|income|credit/i.test(t)) return 'income';
  return 'neutral';
}

function detectBillProvider(preamble: string, headers: string[], filename: string): BillProvider {
  const probe = `${preamble}\n${headers.join(',')}\n${filename}`.toLowerCase();
  if (/微信支付|wechat/.test(probe)) return 'wechat-pay';
  if (/支付宝|alipay/.test(probe)) return 'alipay';
  return 'generic';
}

function providerLabel(provider: BillProvider): string {
  if (provider === 'wechat-pay') return '微信支付';
  if (provider === 'alipay') return '支付宝';
  return '个人账单';
}

function findHeaderCol(headers: string[], patterns: RegExp[]): number {
  for (let i = 0; i < headers.length; i++) {
    const cell = headers[i].trim().toLowerCase();
    if (patterns.some((p) => p.test(cell))) return i;
  }
  return -1;
}

export interface ParsedBillResult {
  provider: BillProvider;
  transactions: ParsedBillTransaction[];
  summaries: MonthlyBillSummary[];
  documents: IngestedDocument[];
}

export function parseBillRows(
  filename: string,
  allRows: string[][],
  options?: { emitPerTransaction?: boolean; maxTransactionDocs?: number }
): ParsedBillResult {
  // Scan up to first 60 rows for the real transaction table header row
  let headerRowIdx = -1;
  for (let i = 0; i < Math.min(allRows.length, 60); i++) {
    const joined = allRows[i].join(',');
    const hasTime = /交易时间|交易创建时间|付款时间|入账时间|date|time/i.test(joined);
    const hasAmount = /金额|amount/i.test(joined);
    if (hasTime && hasAmount && allRows[i].length >= 4) {
      headerRowIdx = i;
      break;
    }
  }

  if (headerRowIdx === -1) {
    return { provider: 'generic', transactions: [], summaries: [], documents: [] };
  }

  const preambleText = allRows
    .slice(0, headerRowIdx)
    .map((r) => r.join(' '))
    .join('\n');
  const headers = allRows[headerRowIdx];
  const provider = detectBillProvider(preambleText, headers, filename);

  const colTime = findHeaderCol(headers, [/交易时间|交易创建时间|付款时间|入账时间|time|date/i]);
  const colCategory = findHeaderCol(headers, [/交易分类|交易类型|分类|类型|category/i]);
  const colMerchant = findHeaderCol(headers, [/交易对方|商户|商家|对方|merchant/i]);
  const colItem = findHeaderCol(headers, [/商品说明|商品名称|商品|摘要|description|item/i]);
  const colDirection = findHeaderCol(headers, [/收\/支|收支|direction|type/i]);
  const colAmount = findHeaderCol(headers, [/金额\(元\)|金额|amount/i]);
  const colMethod = findHeaderCol(headers, [/支付方式|收\/付款方式|付款方式|method/i]);
  const colStatus = findHeaderCol(headers, [/当前状态|交易状态|状态|status/i]);
  const colOrderId = findHeaderCol(headers, [/交易单号|交易订单号|订单号|order/i]);
  const colNote = findHeaderCol(headers, [/备注|note|memo/i]);

  const transactions: ParsedBillTransaction[] = [];

  for (let r = headerRowIdx + 1; r < allRows.length; r++) {
    const row = allRows[r];
    if (row.length < 3) continue;
    const rawTime = (colTime >= 0 ? row[colTime] : '').trim();
    if (!rawTime || /^[-=]+/.test(rawTime)) {
      continue;
    }
    const isStringDate = /\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(rawTime);
    const isExcelSerial =
      /^\d{5}(?:\.\d+)?$/.test(rawTime) &&
      Number.parseFloat(rawTime) >= 36526 &&
      Number.parseFloat(rawTime) <= 73050;
    if (!isStringDate && !isExcelSerial) {
      continue;
    }

    const rawAmount = colAmount >= 0 ? row[colAmount] ?? '' : '';
    const amount = parseAmount(rawAmount);
    const status = colStatus >= 0 ? (row[colStatus] ?? '').trim() : undefined;
    if (status && /交易关闭|已关闭|未付款|失败/.test(status)) {
      continue;
    }

    const { iso, month } = normalizeBillDate(rawTime);
    const merchant = (colMerchant >= 0 ? row[colMerchant] : '').trim() || '未知商户';
    const item = (colItem >= 0 ? row[colItem] : '').trim() || merchant;
    const category = (colCategory >= 0 ? row[colCategory] : '').trim() || '其他消费';
    const direction = parseDirection(colDirection >= 0 ? row[colDirection] ?? '' : '支出');
    const orderId = colOrderId >= 0 ? (row[colOrderId] ?? '').replace(/\t/g, '').trim() : '';
    const id =
      orderId ||
      crypto
        .createHash('sha1')
        .update(`${provider}:${iso}:${merchant}:${item}:${amount}:${r}`)
        .digest('hex')
        .slice(0, 16);

    transactions.push({
      id,
      provider,
      occurredAt: iso,
      month,
      merchant,
      item,
      category,
      direction,
      amount,
      paymentMethod: colMethod >= 0 && row[colMethod] ? row[colMethod].trim() : undefined,
      status: status || undefined,
      note: colNote >= 0 && row[colNote] && row[colNote] !== '/' ? row[colNote].trim() : undefined
    });
  }

  // Group by month to generate monthly spending summaries
  const byMonth = new Map<string, ParsedBillTransaction[]>();
  for (const tx of transactions) {
    const list = byMonth.get(tx.month) ?? [];
    list.push(tx);
    byMonth.set(tx.month, list);
  }

  const summaries: MonthlyBillSummary[] = [];
  const documents: IngestedDocument[] = [];
  const pLabel = providerLabel(provider);

  for (const [month, list] of Array.from(byMonth.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    let totalExpense = 0;
    let totalIncome = 0;
    const byCategory: Record<string, number> = {};
    const merchantTotals = new Map<string, { amount: number; count: number }>();

    for (const tx of list) {
      if (tx.direction === 'expense') {
        totalExpense += tx.amount;
        byCategory[tx.category] = Number(((byCategory[tx.category] ?? 0) + tx.amount).toFixed(2));
        const cur = merchantTotals.get(tx.merchant) ?? { amount: 0, count: 0 };
        cur.amount = Number((cur.amount + tx.amount).toFixed(2));
        cur.count += 1;
        merchantTotals.set(tx.merchant, cur);
      } else if (tx.direction === 'income') {
        totalIncome += tx.amount;
      }
    }

    totalExpense = Number(totalExpense.toFixed(2));
    totalIncome = Number(totalIncome.toFixed(2));
    const net = Number((totalIncome - totalExpense).toFixed(2));

    const topMerchants = Array.from(merchantTotals.entries())
      .map(([merchant, stats]) => ({ merchant, ...stats }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 8);

    const summary: MonthlyBillSummary = {
      provider,
      month,
      totalExpense,
      totalIncome,
      net,
      transactionCount: list.length,
      byCategory,
      topMerchants
    };
    summaries.push(summary);

    const catLines = Object.entries(byCategory)
      .sort(([, a], [, b]) => b - a)
      .map(([cat, amt]) => `- ${cat}：¥${amt.toFixed(2)}`);

    const merchantLines = topMerchants.map(
      (m, idx) => `${idx + 1}. ${m.merchant}：¥${m.amount.toFixed(2)}（${m.count} 笔）`
    );

    const summaryContent = [
      `账单来源：${pLabel}（文件：${filename}）`,
      `统计月份：${month} | 有效交易：${list.length} 笔`,
      `总支出：¥${totalExpense.toFixed(2)} | 总收入：¥${totalIncome.toFixed(2)} | 净结余：${net >= 0 ? '+' : ''}¥${net.toFixed(2)}`,
      '',
      '【分类支出汇总】',
      ...(catLines.length > 0 ? catLines : ['- 暂无支出记录']),
      '',
      '【高频 / 高额商户 Top 8】',
      ...(merchantLines.length > 0 ? merchantLines : ['- 暂无支出商户'])
    ].join('\n');

    documents.push({
      connectorId: 'calendar-bills',
      sourceType: 'bill-summary',
      externalId: `bill-summary:${provider}:${month}`,
      title: `${month} ${pLabel}月度账单汇总（支出 ¥${totalExpense.toFixed(2)}）`,
      content: summaryContent,
      author: pLabel,
      occurredAt: `${month}-28T23:59:59.000Z`,
      tags: ['bills', 'finance', provider, month],
      meta: {
        ...summary,
        currency: 'CNY',
        sourceFile: filename
      }
    });
  }

  const emitPerTransaction = options?.emitPerTransaction !== false;
  const maxTxDocs = options?.maxTransactionDocs ?? 500;
  if (emitPerTransaction) {
    for (const tx of transactions.slice(0, maxTxDocs)) {
      const dirLabel =
        tx.direction === 'expense' ? '支出' : tx.direction === 'income' ? '收入' : '不计收支';
      const lines = [
        `来源：${pLabel} | 方向：${dirLabel} | 金额：¥${tx.amount.toFixed(2)}`,
        `交易时间：${tx.occurredAt}`,
        `交易对方：${tx.merchant}`,
        `商品说明：${tx.item}`,
        `分类：${tx.category}`,
        tx.paymentMethod ? `支付方式：${tx.paymentMethod}` : '',
        tx.status ? `状态：${tx.status}` : '',
        tx.note ? `备注：${tx.note}` : ''
      ].filter(Boolean);

      documents.push({
        connectorId: 'calendar-bills',
        sourceType: 'bill-transaction',
        externalId: `bill-tx:${tx.provider}:${tx.id}`,
        title: `【${pLabel}${dirLabel}】${tx.merchant} ¥${tx.amount.toFixed(2)}（${tx.occurredAt.slice(0, 10)}）`.slice(
          0,
          260
        ),
        content: lines.join('\n'),
        author: tx.merchant,
        occurredAt: tx.occurredAt,
        tags: ['bills', 'transaction', tx.provider, tx.category, tx.month],
        meta: {
          provider: tx.provider,
          month: tx.month,
          merchant: tx.merchant,
          item: tx.item,
          category: tx.category,
          direction: tx.direction,
          amount: tx.amount,
          currency: 'CNY',
          paymentMethod: tx.paymentMethod
        }
      });
    }
  }

  return { provider, transactions, summaries, documents };
}

/**
 * Parses WeChat Pay & Alipay bill CSV exports:
 * - Auto-decodes UTF-8 BOM and GB18030/GBK (common in Alipay exports)
 * - Strips preamble metadata/divider rows automatically
 * - Extracts transactions (merchant/amount/category/date) and builds monthly spending summary docs
 */
export function parseBillCsvBuffer(
  filename: string,
  buffer: Buffer,
  options?: { emitPerTransaction?: boolean; maxTransactionDocs?: number }
): ParsedBillResult {
  const decoded = decodeBufferSmart(buffer);
  const allRows = parseCsvRows(decoded);
  return parseBillRows(filename, allRows, options);
}

/**
 * Parses WeChat Pay & Alipay bill Excel (.xlsx) exports zero-dependency.
 */
export function parseBillXlsxBuffer(
  filename: string,
  buffer: Buffer,
  options?: { emitPerTransaction?: boolean; maxTransactionDocs?: number }
): ParsedBillResult {
  const allRows = parseXlsxRows(buffer);
  return parseBillRows(filename, allRows, options);
}

/**
 * Unified bill file parser supporting both .xlsx (WeChat Pay newer default) and .csv (WeChat / Alipay).
 */
export function parseBillFileBuffer(
  filename: string,
  buffer: Buffer,
  options?: { emitPerTransaction?: boolean; maxTransactionDocs?: number }
): ParsedBillResult {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.xlsx') {
    return parseBillXlsxBuffer(filename, buffer, options);
  }
  if (ext === '.csv') {
    return parseBillCsvBuffer(filename, buffer, options);
  }
  // Fallback: detect ZIP/XLSX magic header if extension was omitted
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b) {
    const xlsxRes = parseBillXlsxBuffer(filename, buffer, options);
    if (xlsxRes.transactions.length > 0) return xlsxRes;
  }
  return { provider: 'generic', transactions: [], summaries: [], documents: [] };
}
