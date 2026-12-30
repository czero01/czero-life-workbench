/**
 * Lightweight zero-cost bilingual synonym & concept clusters for L0 retrieval.
 * Bridges everyday Chinese paraphrases and Chinese/English technical terms even
 * when the optional L1 local neural embedding model is turned off.
 */

export const DEFAULT_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  // Housing & Rent
  ['房租', '租金', '租房', '租赁', '押金', '保证金', '退租', '房东', 'rent', 'lease', 'deposit'],
  // Travel & Expense Reimbursement
  ['出差', '差旅', '报销', '核销', '发票', '机票', '高铁票', '酒店住宿', 'reimbursement', 'invoice'],
  // Health, Illness & Medical
  ['感冒', '发烧', '退烧', '体温', '布洛芬', '用药', '吃药', '生病', 'fever', 'medicine'],
  ['血脂', '甘油三酯', '胆固醇', '体检', '化验', 'triglyceride', 'cholesterol'],
  ['失眠', '睡眠', '睡不着', '作息', '熬夜', '助眠', 'insomnia', 'sleep'],
  // Pets
  ['宠物', '猫咪', '布偶猫', '猫', '小狗', '柯基', '疫苗', '打针', '驱虫', '除虫', '跳蚤', 'vaccination'],
  // Finance & Investment
  ['理财', '基金', '定投', '资产配置', '债券', '国债', '股票', '指数', '投资', 'portfolio'],
  ['账单', '开销', '消费', '支出', '花销', '花费', '吃饭', '外卖', '餐饮', '打车', '网约车', '交通', '通勤'],
  ['信用卡', '还款', '逾期', '征信', '分期', '银行卡'],
  ['借款', '借钱', '还钱', '归还', '周转', '欠款', 'loan'],
  // Work, Contracts & Projects
  ['合同', '协议', '报价', '报价单', '预算', '费用', '结算', '验收', 'contract', 'quote', 'budget'],
  ['延期', '推迟', '顺延', '阻塞', '上线', '发布', '排期', '里程碑', 'delay', 'release'],
  ['复盘', '总结', '回顾', '周报', '纪要', 'retrospective', 'summary'],
  ['降本', '省钱', '成本', '开销', '增效', '提效', '优化', 'finops', 'cost'],
  // Travel & Leisure
  ['旅游', '旅行', '自由行', '攻略', '住宿', '民宿', '旅馆', '酒店', '关西', '京都', '大阪', '日本'],
  ['咖啡', '手冲', '冲煮', '萃取', '滤杯', '研磨', '咖啡豆', '耶加雪菲', 'coffee'],
  ['健身', '增肌', '力量训练', '深蹲', '卧推', '硬拉', '蛋白', '蛋白质', 'fitness', 'workout'],
  ['笔记', '流量', '点击', '互动率', '爆款', '封面', '小红书', '自媒体', '创作者'],
  ['心理学', '认知偏差', '决策', '误区', '锚定效应', '损失厌恶', '慢思考'],
  ['小朋友', '孩子', '幼儿园', '放学', '接送', '兴趣班', '周末课'],
  // Computing & Engineering (Chinese <-> English)
  ['电脑', '笔记本', 'macbook', '续航', '掉电', '耗电', '电池', '省电', 'battery'],
  ['数据库', '表结构', '迁移', '升级', '索引', '全文搜索', '全文检索', 'sqlite', 'fts5', 'schema', 'migration'],
  ['向量', '语义', '嵌入', '相似度', '检索', 'embedding', 'vector', 'semantic', 'retrieval'],
  ['前端', '页面', '卡顿', '渲染', '性能', '内存', 'react', 'memoization', 'jank', 'performance'],
  ['接口', '限流', '防刷', '并发', '网关', '令牌桶', 'api', 'gateway', 'rate', 'limiter', 'bucket'],
  ['服务器', '容器', '集群', '云服务', 'kubernetes', 'k8s', 'aws', 'ec2', 'autoscaling'],
  ['部署', '发布', '上线', '构建', 'deploy', 'deployment', 'build'],
  ['会议', '周会', '讨论', '沟通', 'meeting', 'meetings', 'sync'],
  ['工作', '精力', '疲惫', '透支', '专注', '效率', 'burnout', 'focus']
];

const synonymLookupCache = new Map<string, Set<string>>();

function getDefaultSynonymMap(): Map<string, Set<string>> {
  if (synonymLookupCache.size > 0) {
    return synonymLookupCache;
  }
  for (const group of DEFAULT_SYNONYM_GROUPS) {
    const normalizedGroup = group.map((t) => t.normalize('NFKC').toLowerCase().trim()).filter(Boolean);
    for (const term of normalizedGroup) {
      let set = synonymLookupCache.get(term);
      if (!set) {
        set = new Set<string>();
        synonymLookupCache.set(term, set);
      }
      for (const peer of normalizedGroup) {
        if (peer !== term) {
          set.add(peer);
        }
      }
    }
  }
  return synonymLookupCache;
}

/**
 * Looks up synonym peers for a list of query terms (merging built-in clusters and optional user-defined groups).
 * Returns a map from original lowercased term -> bounded list of synonym terms.
 */
export function expandQuerySynonyms(
  terms: string[],
  customGroups?: string[][],
  maxPeersPerTerm = 12
): Map<string, string[]> {
  const baseMap = getDefaultSynonymMap();
  let customMap: Map<string, Set<string>> | null = null;

  if (customGroups && customGroups.length > 0) {
    customMap = new Map<string, Set<string>>();
    for (const group of customGroups) {
      const cleaned = group.map((t) => t.normalize('NFKC').toLowerCase().trim()).filter(Boolean);
      if (cleaned.length < 2) continue;
      for (const term of cleaned) {
        let set = customMap.get(term);
        if (!set) {
          set = new Set<string>();
          customMap.set(term, set);
        }
        for (const peer of cleaned) {
          if (peer !== term) set.add(peer);
        }
      }
    }
  }

  const expanded = new Map<string, string[]>();
  const normalizedTerms = terms.map((t) => t.normalize('NFKC').toLowerCase().trim()).filter(Boolean);
  const existingTerms = new Set(normalizedTerms);

  // Also probe adjacent merged bigrams (e.g. ["表", "结构"] -> "表结构", ["全文", "搜索"] -> "全文搜索")
  const candidates = new Set<string>(normalizedTerms);
  for (let i = 0; i + 1 < normalizedTerms.length; i += 1) {
    const merged = normalizedTerms[i] + normalizedTerms[i + 1];
    if (merged.length >= 2 && merged.length <= 10) {
      candidates.add(merged);
    }
  }

  for (const term of candidates) {
    if (!term || term.length < 2) continue;
    const peers = new Set<string>();

    const customPeers = customMap?.get(term);
    if (customPeers) {
      for (const p of customPeers) {
        if (!existingTerms.has(p)) peers.add(p);
      }
    }
    const defaultPeers = baseMap.get(term);
    if (defaultPeers) {
      for (const p of defaultPeers) {
        if (!existingTerms.has(p)) peers.add(p);
      }
    }

    if (peers.size > 0) {
      expanded.set(term, Array.from(peers).slice(0, maxPeersPerTerm));
    }
  }

  return expanded;
}
