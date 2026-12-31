import type {
  VaultBillDirection,
  VaultBillProvider,
  VaultBillTransaction,
  VaultBillsOverviewResult
} from '../vault/types.js';

/**
 * Browser-safe prompt builders for authorized encrypted personal bills.
 *
 * - In-app Jarvis already receives live authorized bill context via the backend
 *   `X-CZero-Vault-Token` header (`getAuthorizedAiBillsContext`), so its prompt
 *   stays concise and conversational.
 * - External local Agents (Codex, Antigravity, Claude Code, Cursor, WorkBuddy, etc.)
 *   cannot read AES-256-GCM encrypted `my-space/.vault/bills.enc.json` via MCP by design,
 *   so the copied prompt embeds a strictly bill-scoped, privacy-guarded snapshot
 *   (NEVER any vault secret entries or session tokens).
 */

export interface VaultBillsPromptFilters {
  month?: string;
  provider?: VaultBillProvider | 'all';
  direction?: VaultBillDirection | 'all';
  category?: string;
  query?: string;
}

export type VaultBillsPromptOverview = Pick<
  VaultBillsOverviewResult,
  | 'totalTransactions'
  | 'filteredTotal'
  | 'totalExpense'
  | 'totalIncome'
  | 'net'
  | 'months'
  | 'monthlySummaries'
  | 'topCategories'
  | 'topMerchants'
  | 'transactions'
>;

const MAX_MONTHLY_ROWS = 12;
const MAX_TOP_CATEGORIES = 8;
const MAX_TOP_MERCHANTS = 8;
const MAX_SAMPLE_TRANSACTIONS = 45;

function providerLabel(provider: VaultBillProvider): string {
  if (provider === 'wechat-pay') return '微信支付';
  if (provider === 'alipay') return '支付宝';
  return '其他账单';
}

function directionLabel(direction: VaultBillDirection): string {
  if (direction === 'expense') return '支出';
  if (direction === 'income') return '收入';
  return '中性';
}

function formatYuan(amount: number): string {
  return `¥${amount.toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function formatSignedYuan(amount: number): string {
  return amount >= 0 ? `+${formatYuan(amount)}` : `-${formatYuan(Math.abs(amount))}`;
}

export function describeVaultBillsFilterScope(
  filters?: VaultBillsPromptFilters
): string | null {
  if (!filters) return null;
  const parts: string[] = [];
  if (filters.month && filters.month !== 'all') {
    parts.push(`${filters.month} 月`);
  }
  if (filters.provider && filters.provider !== 'all') {
    parts.push(providerLabel(filters.provider));
  }
  if (filters.direction && filters.direction !== 'all') {
    parts.push(`仅看${directionLabel(filters.direction)}`);
  }
  if (filters.category && filters.category !== 'all') {
    parts.push(`分类：${filters.category}`);
  }
  if (filters.query?.trim()) {
    parts.push(`关键词「${filters.query.trim()}」`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

function selectRepresentativeTransactions(
  transactions: readonly VaultBillTransaction[],
  maxCount = MAX_SAMPLE_TRANSACTIONS
): VaultBillTransaction[] {
  if (transactions.length <= maxCount) {
    return [...transactions].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  }

  const picked = new Map<string, VaultBillTransaction>();
  const addRows = (rows: readonly VaultBillTransaction[], limit: number) => {
    for (const tx of rows) {
      if (picked.size >= maxCount || limit <= 0) break;
      if (!picked.has(tx.id)) {
        picked.set(tx.id, tx);
        limit -= 1;
      }
    }
  };

  // 1. Prioritize top income items so revenue / refund sources are visible
  const topIncome = [...transactions]
    .filter((tx) => tx.direction === 'income')
    .sort((a, b) => b.amount - a.amount);
  addRows(topIncome, Math.min(10, Math.floor(maxCount * 0.25)));

  // 2. Prioritize largest expense items so major outflows are visible
  const topExpense = [...transactions]
    .filter((tx) => tx.direction === 'expense')
    .sort((a, b) => b.amount - a.amount);
  addRows(topExpense, Math.min(18, Math.floor(maxCount * 0.4)));

  // 3. Fill remaining slots with most recent transactions
  const recent = [...transactions].sort((a, b) =>
    b.occurredAt.localeCompare(a.occurredAt)
  );
  addRows(recent, maxCount - picked.size);

  return Array.from(picked.values()).sort((a, b) =>
    b.occurredAt.localeCompare(a.occurredAt)
  );
}

/**
 * Concise conversational prompt for in-app Jarvis Chat.
 * Live bill numbers are injected server-side via `X-CZero-Vault-Token`.
 */
export function buildVaultBillsJarvisPrompt(
  overview: Pick<VaultBillsPromptOverview, 'months' | 'filteredTotal' | 'totalTransactions'>,
  filters?: VaultBillsPromptFilters
): string {
  const scope = describeVaultBillsFilterScope(filters);
  const scopeText = scope
    ? `当前筛选范围（${scope}，共 ${overview.filteredTotal} 笔）`
    : overview.months.length > 0
      ? `近期（覆盖 ${overview.months.slice(0, 6).join('、')}${overview.months.length > 6 ? ' 等月份' : ''}，共 ${overview.totalTransactions} 笔）`
      : `全部已导入（共 ${overview.totalTransactions} 笔）`;

  return `请结合我已授权只读的加密账单，帮我全面分析${scopeText}的支出与收益情况：包括收支总览与净结余、核心消费分类与高频商户、异常或可压缩开支，以及可落地的下月预算与攒钱建议。`;
}

/**
 * Self-contained Markdown prompt for pasting into any local Agent
 * (Codex, Antigravity, Claude Code, Cursor, WorkBuddy, OpenCode, etc.).
 */
export function buildVaultBillsLocalAgentPrompt(
  overview: VaultBillsPromptOverview,
  filters?: VaultBillsPromptFilters
): string {
  const scope = describeVaultBillsFilterScope(filters);
  const hasNonMonthFilter = Boolean(
    (filters?.provider && filters.provider !== 'all') ||
      (filters?.direction && filters.direction !== 'all') ||
      (filters?.category && filters.category !== 'all') ||
      filters?.query?.trim()
  );

  const lines: string[] = [
    '请作为我的个人财务与现金流分析助手，基于下方我已主动授权提供的个人加密账单数据，帮我做一次清晰、具体的支出与收益复盘分析。',
    '',
    '### 我希望你重点回答',
    '1. **支出与收益总览**：梳理总支出、总收入、净结余与收支结构是否健康，以及月度波动趋势。',
    '2. **核心支出与高频商户诊断**：指出占比最高的消费分类、高频小额或高额商户，识别潜在的“拿铁因子”或异常大额开支。',
    '3. **收入 / 收益来源梳理**：如有收入流水，拆解主要来源与稳定性（若当前账单主要是消费流水也请直接说明）。',
    '4. **下月预算与优化建议**：给出分项预算参考上限，以及 3 条本周就能落地的省钱或现金流优化动作。',
    '',
    '### 已授权账单概览'
  ];

  if (scope) {
    lines.push(`- **当前筛选范围**：${scope}（命中 ${overview.filteredTotal} / 总计 ${overview.totalTransactions} 笔）`);
  } else {
    lines.push(`- **统计范围**：全部已导入账单（共 ${overview.totalTransactions} 笔）`);
  }

  if (overview.months.length > 0) {
    lines.push(`- **覆盖月份**：${overview.months.join('、')}`);
  }
  lines.push(
    `- **累计支出**：${formatYuan(overview.totalExpense)} | **累计收入**：${formatYuan(overview.totalIncome)} | **净结余**：${formatSignedYuan(overview.net)}`
  );

  const relevantMonths =
    filters?.month && filters.month !== 'all'
      ? overview.monthlySummaries.filter((m) => m.month === filters.month)
      : overview.monthlySummaries.slice(0, MAX_MONTHLY_ROWS);

  if (relevantMonths.length > 0) {
    lines.push('');
    lines.push(
      hasNonMonthFilter
        ? '### 月度收支汇总（全量账单按月参考）'
        : '### 月度收支汇总'
    );
    for (const m of relevantMonths) {
      const catTop = Object.entries(m.byCategory)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 4)
        .map(([cat, amt]) => `${cat} ${formatYuan(amt)}`)
        .join('、');
      lines.push(
        `- **${m.month}**：支出 ${formatYuan(m.totalExpense)}，收入 ${formatYuan(m.totalIncome)}，净结余 ${formatSignedYuan(m.net)}（${m.transactionCount} 笔）${catTop ? `；主要分类：${catTop}` : ''}`
      );
    }
  }

  if (overview.topCategories.length > 0) {
    lines.push('');
    lines.push('### 支出分类排行');
    for (const c of overview.topCategories.slice(0, MAX_TOP_CATEGORIES)) {
      lines.push(`- ${c.category}：${formatYuan(c.amount)}（占支出 ${Math.round(c.ratio * 100)}%）`);
    }
  }

  if (overview.topMerchants.length > 0) {
    lines.push('');
    lines.push('### 高频 / 高额商户');
    for (const m of overview.topMerchants.slice(0, MAX_TOP_MERCHANTS)) {
      lines.push(`- ${m.merchant}：${formatYuan(m.amount)}（${m.count} 笔）`);
    }
  }

  const representative = selectRepresentativeTransactions(overview.transactions);
  if (representative.length > 0) {
    lines.push('');
    lines.push(
      overview.filteredTotal > representative.length
        ? `### 代表性流水明细（已从 ${overview.filteredTotal} 笔中精选高额收支与最近交易共 ${representative.length} 笔）`
        : `### 流水明细（共 ${representative.length} 笔）`
    );
    for (const tx of representative) {
      const time = tx.occurredAt.slice(0, 16).replace('T', ' ');
      const itemPart = tx.item && tx.item !== tx.merchant ? ` · ${tx.item}` : '';
      const notePart = tx.note ? `（备注：${tx.note}）` : '';
      lines.push(
        `- ${time} | ${providerLabel(tx.provider)} | ${directionLabel(tx.direction)} ${formatYuan(tx.amount)} | ${tx.category} | ${tx.merchant}${itemPart}${notePart}`
      );
    }
  }

  lines.push('');
  lines.push('### 隐私与安全约定');
  lines.push(
    '- 以上账单数据仅限本次会话临时分析，**请勿**写入本地文件、知识库或长期记忆，也**请勿**尝试读取或探测 `my-space/.vault/` 与 `my-space/.secrets/`。'
  );
  lines.push(
    '- 如果你已连接 `czero-workbench` MCP，分析完成后可先征求我同意，再将脱敏后的月度预算目标或行动清单写入工作台卡片（不要回写原始账单明细）。'
  );

  return lines.join('\n');
}
