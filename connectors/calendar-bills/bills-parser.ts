import crypto from 'node:crypto';
import type { IngestedDocument } from '../../core/connectors/types.js';
import { parseCsvRows } from '../creator-accounts/index.js';
import { decodeBufferSmart } from '../local-docs/parsers.js';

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
): {
  provider: BillProvider;
  transactions: ParsedBillTransaction[];
  summaries: MonthlyBillSummary[];
  documents: IngestedDocument[];
} {
  const decoded = decodeBufferSmart(buffer);
  const allRows = parseCsvRows(decoded);

  // Scan up to first 40 rows for the real transaction table header row
  let headerRowIdx = -1;
  for (let i = 0; i < Math.min(allRows.length, 40); i++) {
    const joined = allRows[i].join(',');
    const hasTime = /交易时间|交易创建时间|付款时间|date|time/i.test(joined);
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

  const colTime = findHeaderCol(headers, [/交易时间|交易创建时间|付款时间|time|date/i]);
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
    if (!rawTime || /^[-=]+/.test(rawTime) || !/\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(rawTime)) {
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
