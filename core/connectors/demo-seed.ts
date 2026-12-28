import type { IngestDocumentsFn, IngestedDocument, IngestResult } from './types.js';

function isoDaysAgo(referenceDate: Date, daysAgo: number, hours = 10, minutes = 0): string {
  const d = new Date(referenceDate.getTime() - daysAgo * 86_400_000);
  d.setUTCHours(hours, minutes, 0, 0);
  return d.toISOString();
}

function formatYmd(referenceDate: Date, offsetDays: number): string {
  const d = new Date(referenceDate.getTime() + offsetDays * 86_400_000);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function createDemoDocuments(referenceDate: Date = new Date()): IngestedDocument[] {
  const tripDate = formatYmd(referenceDate, 4);
  const returnDate = formatYmd(referenceDate, 6);
  const reviewDate = formatYmd(referenceDate, 2);
  const monthLabel = `${referenceDate.getFullYear()}-${String(referenceDate.getMonth() + 1).padStart(2, '0')}`;

  return [
    // ==================== 1. email-imap (3 docs) ====================
    {
      connectorId: 'email-imap',
      sourceType: 'email',
      externalId: 'demo-email-xingchen-quote-001',
      title: '【报价确认】星辰科技 AI 客服工作流一期项目报价单与合同条款',
      author: '王总 <wang.zm@xingchen-tech.example>',
      participants: ['王总 <wang.zm@xingchen-tech.example>', '林晨 <linchen@163.com>', '周婷 <zhou.ting@xingchen-tech.example>'],
      occurredAt: isoDaysAgo(referenceDate, 1, 9, 35),
      tags: ['demo', 'email', '报价', '合同', '星辰科技', '客户'],
      meta: {
        mailbox: 'INBOX',
        amountRmb: 48000,
        project: '星辰科技AI客服工作流',
        priority: 'high'
      },
      content: [
        '林老师你好：',
        '',
        '昨晚和研发团队复核了你提交的《星辰智能客服知识库 + MCP 工作流方案》，大家对本地私有化部署和零 API 冗余成本的思路非常认可。',
        '',
        '关于一期商务条款我们内部已通过，确认如下：',
        '1. 项目总报价：人民币 ¥48,000（含 6% 增值税专票），分两期付款（签约后 5 个工作日内支付 50% 首付款 ¥24,000，验收通过后 7 日内支付尾款 ¥24,000）。',
        '2. 交付周期：4 周，需完成工单历史库导入、中文 FTS5 毫秒检索、飞书机器人只读通知与 SOP 培训。',
        '3. 关键节点：请于本周五（' + reviewDate + '）下午 15:00 前确认最终版合同 PDF 并进行需求冻结评审会。',
        '',
        '法务同事周婷已抄送在邮件中，如有条款微调可直接回复此邮件。',
        '顺祝商祺，',
        '王志明 | 星辰科技 COO'
      ].join('\n')
    },
    {
      connectorId: 'email-imap',
      sourceType: 'email',
      externalId: 'demo-email-flight-hz-002',
      title: '行程确认单：CA1518 北京首都→杭州萧山（' + tripDate + '）及西湖酒店预订',
      author: '航旅出行通知 <service@travel-notify.example>',
      participants: ['林晨 <linchen@163.com>'],
      occurredAt: isoDaysAgo(referenceDate, 2, 14, 10),
      tags: ['demo', 'email', '差旅', '机票', '杭州'],
      meta: {
        mailbox: 'INBOX',
        flightNo: 'CA1518',
        departureDate: tripDate,
        returnDate,
        totalRmb: 1860
      },
      content: [
        '尊敬的旅客 林晨，您的出差行程已出票确认：',
        '',
        '【去程航班】中国国航 CA1518',
        `- 日期：${tripDate} 09:20 北京首都 T3 → 11:35 杭州萧山 T4`,
        '- 座位偏好：靠窗（已选 36A），电子票号 999-2481092210',
        '',
        '【返程航班】中国国航 CA1707',
        `- 日期：${returnDate} 18:45 杭州萧山 T4 → 21:00 北京首都 T3`,
        '',
        '【酒店预订】杭州西湖湖滨亚朵 S 酒店（行政大床房，含双早）',
        `- 入住：${tripDate} 至 ${returnDate}（2 晚），订单号 HTL-2026-8831`,
        '- 提醒：本次出差共 3 天 2 晚，如家中有宠物请记得提前检查自动喂食器余粮与饮水机电源。'
      ].join('\n')
    },
    {
      connectorId: 'email-imap',
      sourceType: 'email',
      externalId: 'demo-email-summit-invite-003',
      title: '邀请函：2026 杭州 AI Agent 实践者闭门圆桌（特邀分享嘉宾）',
      author: '陈墨 · 极客工坊 <chenmo@geekworkshop.example>',
      participants: ['陈墨 <chenmo@geekworkshop.example>', '林晨 <linchen@163.com>'],
      occurredAt: isoDaysAgo(referenceDate, 3, 11, 20),
      tags: ['demo', 'email', '杭州', 'AI Agent', '活动邀请'],
      meta: {
        mailbox: 'INBOX',
        eventDate: formatYmd(referenceDate, 5)
      },
      content: [
        '林晨你好，',
        '',
        `我们将于 ${formatYmd(referenceDate, 5)}（周六）下午 14:00 在杭州未来科技城举办「个人 AI 工作台与 MCP 落地」30 人闭门圆桌。`,
        '看到你最近在小红书和 B 站分享的本地版贾维斯工作台非常受开发者与超级个体欢迎，诚邀你做 20 分钟实战拆解，分享如何用零 API Key 架构打通邮件、文档与本地知识库。',
        '',
        '现场提供茶歇与录播素材，方便的话请确认你的演讲大纲标题。'
      ].join('\n')
    },

    // ==================== 2. local-docs (3 docs) ====================
    {
      connectorId: 'local-docs',
      sourceType: 'local-markdown',
      externalId: 'demo-doc-xingchen-sop-001',
      title: '星辰智能体落地 SOP 与一期验收清单.md',
      author: '林晨',
      occurredAt: isoDaysAgo(referenceDate, 2, 16, 40),
      tags: ['demo', 'local-docs', 'SOP', '星辰科技', '项目交付'],
      meta: {
        relativePath: 'projects/xingchen/星辰智能体落地SOP与验收清单.md',
        format: '.md'
      },
      content: [
        '# 星辰科技 AI 客服知识库一期交付清单',
        '',
        '## 核心架构原则',
        '- 三层物理隔离：内核只读，连接器热插拔，客户私有数据与 `.secrets/` 全部留在本机。',
        '- 中文检索精度：采用 SQLite FTS5 + 中文二元分词（Bigram），保证“合同”“报价”“王总”“退款政策”等 2 字词 100% 召回。',
        '',
        '## 验收里程碑（总计 ¥48,000）',
        '1. W1：完成历史 3,200 份工单导出与 Markdown 规范化落盘，建立增量游标。',
        '2. W2：接入客服邮箱 IMAP（只读）与飞书产品文档库，实现每 30 分钟自动无感同步。',
        '3. W3：配置 MCP Server 供团队本地 AI 客户端直接检索问答，平均检索耗时 < 25ms。',
        '4. W4：输出《零基础运维手册》与故障排查脚本，完成王总团队现场验收。'
      ].join('\n')
    },
    {
      connectorId: 'local-docs',
      sourceType: 'reading-notes',
      externalId: 'demo-doc-weread-notes-002',
      title: '微信读书划线笔记：《思考，快与慢》与《构建第二大脑》精华摘录',
      author: '林晨',
      occurredAt: isoDaysAgo(referenceDate, 5, 21, 15),
      tags: ['demo', 'local-docs', '读书笔记', '微信读书', '知识管理'],
      meta: {
        relativePath: 'reading/微信读书-第二大脑与认知偏差.md',
        sourceApp: 'WeRead'
      },
      content: [
        '## 《构建第二大脑》CODE 工作法摘录',
        '- Capture（收集）：只收藏与你当前 12 个核心问题共鸣的信息，不要把收藏夹变成信息坟墓。',
        '- Organize（整理）：按「行动相关性（PARA）」而非学科分类，项目结束后及时归档。',
        '- Distill（提炼）：为未来的自己留下面包屑，高亮最关键的 3 句话。',
        '- Express（表达）：知识库真正的价值在于高频输出（文章、方案、视频脚本、决策晨报）。',
        '',
        '## 个人批注',
        '以前收藏了 800 篇公众号文章从不回顾，现在通过本地知识库每天把新邮件、行业雷达和笔记汇总成一份晨报，知识终于开始复利了。'
      ].join('\n')
    },
    {
      connectorId: 'local-docs',
      sourceType: 'obsidian-note',
      externalId: 'demo-doc-obsidian-workflow-003',
      title: '个人知识工作流复盘：为什么本地 FTS5 + 本机 CLI 比堆云端 SaaS 更稳',
      author: '林晨',
      occurredAt: isoDaysAgo(referenceDate, 4, 8, 50),
      tags: ['demo', 'local-docs', 'Obsidian', '架构思考', 'MCP'],
      meta: {
        relativePath: 'journal/2026-本地工作台架构复盘.md',
        vault: 'MySecondBrain'
      },
      content: [
        '过去一年踩过三个坑：',
        '1. 把聊天记录和账单传到第三方云端知识库，既担心隐私又每月交几百元订阅费。',
        '2. 为了跑向量数据库装了 Python + PyTorch + Docker，风扇狂转内存吃掉 6GB。',
        '3. 每次换 AI 模型客户端都要重新配置上下文。',
        '',
        '现在的解法很克制：',
        '- 数据留在 `my-space/kb/sources/` 的纯文本 Markdown 里，哪怕十年后也能直接打开。',
        '- 检索用 Node 24 内置 `node:sqlite` FTS5，内存不到 40MB，查中文人名/金额/项目名极准。',
        '- 通过标准 MCP 协议对接本机已登录的 Codex / Claude Code / OpenCode，零额外 API Key！'
      ].join('\n')
    },

    // ==================== 3. industry-radar (3 docs) ====================
    {
      connectorId: 'industry-radar',
      sourceType: 'radar-article',
      externalId: 'demo-radar-mcp-ecosystem-001',
      title: '2026 AI Agent 行业观察：MCP 协议与本机 CLI 工具链加速成为超级个体标配',
      author: 'AI 工程周刊',
      occurredAt: isoDaysAgo(referenceDate, 1, 7, 30),
      tags: ['demo', 'radar', 'kw:AI Agent', 'kw:MCP', '行业动态'],
      sourceUrl: 'https://example.com/radar/2026-mcp-cli-agent-report',
      meta: {
        feedTitle: 'AI 工程周刊 RSS',
        matchedKeywords: ['AI Agent', 'MCP']
      },
      content: [
        '过去两个季度，个人 AI 工具正在从“云端聊天框”迅速转向“本地数据工作台 + 标准 MCP 工具协议”。',
        '核心趋势包括：',
        '1. 本地优先（Local-First）：用户越来越拒绝把个人邮箱、账单与工作文档托管到闭源 SaaS。',
        '2. CLI 化与 Agentic RAG：Codex、Claude Code、OpenCode 等终端 Agent 支持多轮拆词检索，配合轻量本地全文索引即可实现高质量跨源研究，无需重型向量集群。',
        '3. 只读安全边界：首批面向大众落地的个人工作台普遍采用“只读采集 + 凭证本地 0600 隔离”设计，先建立信任再逐步引入审批制自动执行。'
      ].join('\n')
    },
    {
      connectorId: 'industry-radar',
      sourceType: 'radar-article',
      externalId: 'demo-radar-personal-kb-benchmark-002',
      title: '竞品与生态速递：2026 个人知识库与效率工作台横评（零门槛部署成决胜点）',
      author: '产品沉思录 RSS',
      occurredAt: isoDaysAgo(referenceDate, 3, 9, 0),
      tags: ['demo', 'radar', 'kw:个人知识库', '竞品分析'],
      sourceUrl: 'https://example.com/radar/personal-kb-benchmark-2026',
      meta: {
        feedTitle: '产品沉思录',
        matchedKeywords: ['个人知识库']
      },
      content: [
        '对 12 款主流开源个人知识库项目的调研显示，超过 70% 的非技术用户在“配置数据库、填写复杂 API Key、安装 Python 环境”第一步就流失了。',
        '能够脱颖而出的产品具备三个共性：一键双击启动、内置脱敏演示沙箱（0 配置立刻可搜可问）、以及保姆级分步引导向导（如直接教用户如何获取 163/QQ 邮箱授权码）。'
      ].join('\n')
    },
    {
      connectorId: 'industry-radar',
      sourceType: 'radar-article',
      externalId: 'demo-radar-creator-economy-ai-003',
      title: '内容创作者趋势：用 AI 工作台做“选题雷达 + 评论区痛点挖掘”效率提升 3 倍',
      author: '新媒体数据观察',
      occurredAt: isoDaysAgo(referenceDate, 4, 15, 45),
      tags: ['demo', 'radar', 'kw:AI Agent', '自媒体', '选题'],
      sourceUrl: 'https://example.com/radar/creator-ai-radar-2026',
      meta: {
        feedTitle: '新媒体数据观察',
        matchedKeywords: ['AI Agent']
      },
      content: [
        '越来越多知识类博主开始将小红书、B 站与公众号后台导出的历史作品数据和粉丝高赞评论导入个人知识库，结合每周行业 RSS 热点自动交叉匹配出高转化选题。',
        '实测表明，直接回应评论区高频追问（如“零基础怎么装”、“国内邮箱怎么连”、“会不会泄密”）的实战教程，收藏率比泛科普高出 2.4 倍。'
      ].join('\n')
    },

    // ==================== 4. creator-accounts (2 docs) ====================
    {
      connectorId: 'creator-accounts',
      sourceType: 'creator-post',
      externalId: 'demo-creator-xhs-jarvis-001',
      title: '【小红书爆款复盘】《不花一分 API 费！我用本地 AI 搭了个个人版贾维斯》',
      author: '林晨的AI实验室',
      occurredAt: isoDaysAgo(referenceDate, 2, 20, 0),
      tags: ['demo', 'creator', 'xiaohongshu', '小红书', '爆款复盘'],
      sourceUrl: 'https://www.xiaohongshu.com/explore/demo-jarvis-001',
      meta: {
        platform: 'xiaohongshu',
        views: 28450,
        likes: 2130,
        favorites: 3420,
        comments: 318,
        shares: 640,
        engagementRate: 0.2288
      },
      content: [
        '平台：小红书（账号：林晨的AI实验室）',
        '核心指标：浏览量 28,450 | 点赞 2,130 | 收藏 3,420 | 评论 318 | 分享 640 | 互动率 22.88%',
        '',
        '【高赞粉丝评论与痛点提炼】',
        '1. @小周同学（赞 186）：求出一期保姆级教程！Mac 和 Windows 双击就能跑吗？我完全不会敲代码。',
        '2. @设计狮阿宁（赞 142）：163 和 QQ 邮箱的授权码去哪里找？填完会不会把我的邮件上传到国外服务器？',
        '3. @独立开发老K（赞 95）：用 node:sqlite 做中文 FTS5 检索太优雅了，想知道怎么接微信账单 CSV 和 Obsidian 笔记！',
        '',
        '【下期选题建议】',
        '紧扣评论区 Top 3 提问，录制 5 分钟「零代码双击部署 + 163 邮箱 60 秒接入」实操演示。'
      ].join('\n')
    },
    {
      connectorId: 'creator-accounts',
      sourceType: 'creator-summary',
      externalId: 'demo-creator-bilibili-monthly-002',
      title: '【B站 & 公众号月度表现】MCP 协议与本地知识库系列数据汇总',
      author: '林晨的AI实验室',
      occurredAt: isoDaysAgo(referenceDate, 5, 18, 30),
      tags: ['demo', 'creator', 'bilibili', 'wechat-oa', '数据复盘'],
      meta: {
        platform: 'bilibili',
        views: 41200,
        likes: 3190,
        favorites: 4860,
        comments: 412,
        completionRate: 0.62
      },
      content: [
        '平台：B站 + 微信公众号联动月报',
        '- 代表视频《10 分钟搞懂 MCP：让本地 AI 自动整理你的邮件与日程》：播放 41,200，完播率 62%，收藏 4,860，新增关注 1,280。',
        '- 配套公众号长文阅读 9,640，转发率 11.4%，后台私信咨询企业内训与工作台定制 7 条（其中星辰科技王总即通过该文章建联）。',
        '- 观众反馈：最喜欢“真实桌面演示 + 开源可运行代码”，反感纯概念 PPT。'
      ].join('\n')
    },

    // ==================== 5. chat-stream (2 docs) ====================
    {
      connectorId: 'chat-stream',
      sourceType: 'chat-excerpt',
      externalId: 'demo-chat-xingchen-group-001',
      title: '星辰项目对接群沟通纪要：需求冻结与首付款时间确认',
      author: '王总',
      participants: ['王总', '林晨', '周婷（法务）', '李工（研发）'],
      occurredAt: isoDaysAgo(referenceDate, 1, 17, 45),
      tags: ['demo', 'chat-stream', '星辰科技', '会议纪要', '报价'],
      meta: {
        chatName: '星辰AI客服一期对接群',
        ingestMethod: 'manual-merged-forward'
      },
      content: [
        '王总 17:20：@林晨 邮件里的 ¥48,000 报价单和四周期交付表财务已经审批过了。',
        '林晨 17:22：收到王总！我今晚把《一期验收清单》里的工单字段映射再补充一页，周五评审会一起过。',
        '李工（研发） 17:28：我们这边已经导出 3,200 条脱敏历史工单 CSV，周四发到安全共享目录测试本地检索速度。',
        '周婷（法务） 17:35：合同盖章件预计周五上午发给林老师，盖章回传后财务下周二前打 ¥24,000 首付款。',
        '王总 17:42：太好了，周五下午 15:00 腾讯会议准时过需求冻结！'
      ].join('\n')
    },
    {
      connectorId: 'chat-stream',
      sourceType: 'chat-excerpt',
      externalId: 'demo-chat-creator-club-002',
      title: 'AI 效率创作者交流群精华：163 邮箱授权码避坑与账单复盘技巧',
      author: '阿杰',
      participants: ['阿杰', '林晨', '米粒'],
      occurredAt: isoDaysAgo(referenceDate, 3, 22, 10),
      tags: ['demo', 'chat-stream', '社群精华', 'IMAP', '账单'],
      meta: {
        chatName: 'AI 超级个体实战群',
        ingestMethod: 'watch-folder-jsonl'
      },
      content: [
        '米粒 21:50：刚配完 163 邮箱 IMAP，提示 Unsafe Login 是怎么回事？',
        '林晨 21:54：163 邮箱登录后必须发送 RFC 2971 的 IMAP ID 握手命令，咱们工作台内置的 email-imap 连接器已经自动带上了，另外一定要填 16 位授权码而不是网页登录密码。',
        '阿杰 22:02：实测把微信支付和支付宝导出的 CSV 账单丢进 calendar-bills 目录后，直接问贾维斯“上个月在咖啡和差旅花了多少钱”，两秒就能给出明细表，太爽了！'
      ].join('\n')
    },

    // ==================== 6. work-collab (1 doc) ====================
    {
      connectorId: 'work-collab',
      sourceType: 'collab-doc',
      externalId: 'demo-collab-feishu-weekly-001',
      title: '本周交付排期与协同清单（飞书云文档同步）',
      author: '林晨',
      participants: ['林晨', '周婷', '李工'],
      occurredAt: isoDaysAgo(referenceDate, 1, 11, 0),
      tags: ['demo', 'work-collab', 'feishu', '排期', '周报'],
      sourceUrl: 'https://feishu.cn/docx/demo-weekly-schedule',
      meta: {
        platform: 'feishu',
        docType: 'docx'
      },
      content: [
        '# 本周重点交付排期',
        '',
        '- [进行中] 星辰科技一期合同定稿与周五 15:00 需求冻结评审（负责人：林晨 / 周婷）',
        '- [进行中] 杭州 AI Agent 闭门圆桌 20 分钟实战 Demo 准备（重点展示 7 大连接器与本地检索）',
        '- [待启动] 录制小红书高赞呼声视频《零基础 3 分钟装好个人版贾维斯》',
        '- [已完成] 梳理微信读书与 Obsidian 近三个月知识笔记目录结构'
      ].join('\n')
    },

    // ==================== 7. calendar-bills (2 docs) ====================
    {
      connectorId: 'calendar-bills',
      sourceType: 'calendar-event',
      externalId: 'demo-cal-upcoming-week-001',
      title: '未来 7 天核心日程安排：星辰评审会、杭州出差与闭门圆桌',
      author: '系统日历 (ICS)',
      occurredAt: isoDaysAgo(referenceDate, 0, 8, 0),
      tags: ['demo', 'calendar', '日程', '星辰科技', '杭州'],
      meta: {
        calendarName: '工作与出行',
        upcomingCount: 4
      },
      content: [
        `1. ${reviewDate} 15:00–16:30 | 星辰科技一期需求冻结评审会（线上腾讯会议，参会：王总、李工、周婷）`,
        `2. ${tripDate} 09:20–11:35 | 航班 CA1518 北京首都 T3 → 杭州萧山 T4（入住西湖湖滨亚朵 S 酒店）`,
        `3. ${formatYmd(referenceDate, 5)} 14:00–17:30 | 杭州 AI Agent 实践者闭门圆桌（特邀嘉宾分享 20 分钟）`,
        `4. ${returnDate} 18:45–21:00 | 返程航班 CA1707 杭州萧山 → 北京首都`
      ].join('\n')
    },
    {
      connectorId: 'calendar-bills',
      sourceType: 'bill-summary',
      externalId: `demo-bill-summary-${monthLabel}`,
      title: `${monthLabel} 个人月度账单汇总（微信支付 + 支付宝）`,
      author: '个人账单离线解析',
      occurredAt: isoDaysAgo(referenceDate, 0, 9, 0),
      tags: ['demo', 'bills', '账单', '财务', monthLabel],
      meta: {
        month: monthLabel,
        provider: 'combined',
        totalExpense: 5428.5,
        totalIncome: 12000,
        currency: 'CNY',
        byCategory: {
          差旅交通: 1860,
          餐饮咖啡: 1425.5,
          云服务与工具: 688,
          办公与书籍: 895,
          日常购物: 560
        }
      },
      content: [
        `账单周期：${monthLabel}（来源：微信支付 + 支付宝 CSV 离线导入）`,
        '总支出：¥5,428.50 | 总收入：¥12,000.00（技术顾问月度结算）| 净结余：+¥6,571.50',
        '',
        '【分类支出明细】',
        '- 差旅交通：¥1,860.00（中国国航 CA1518/CA1707 杭州往返机票）',
        '- 餐饮咖啡：¥1,425.50（含 Manner / 瑞幸咖啡 12 笔共 ¥298.00，盒马生鲜采购 ¥642.50）',
        '- 办公与书籍：¥895.00（机械键盘轴体 + 京东自营技术书籍 4 本）',
        '- 云服务与工具：¥688.00（域名续费 + 对象存储与测试服务器）',
        '- 日常购物：¥560.00（宠物猫粮与自动喂食器电池补货）'
      ].join('\n')
    }
  ];
}

export async function seedDemoSandbox(
  ingestDocuments: IngestDocumentsFn,
  options?: { referenceDate?: Date }
): Promise<{
  seededCount: number;
  connectorsCovered: string[];
  result: IngestResult;
}> {
  const docs = createDemoDocuments(options?.referenceDate);
  const result = await ingestDocuments(docs);
  const connectorsCovered = Array.from(new Set(docs.map((d) => d.connectorId)));
  return {
    seededCount: docs.length,
    connectorsCovered,
    result
  };
}
