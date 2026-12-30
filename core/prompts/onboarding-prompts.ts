import type { LocalDiscoveryResult } from '../connectors/discovery.js';
import { formatModuleDesignSpecForPrompt } from './module-design-spec.js';

export const ONBOARDING_PROMPT_IDS = [
  'knowledge-onboarding',
  'hobby-crafting',
  'full-zero-barrier-setup',
  'craft-single-module'
] as const;

export type OnboardingPromptId = (typeof ONBOARDING_PROMPT_IDS)[number];

export type PromptDeliveryMode = 'direct-chat' | 'copy-paste';

export interface OfficialPackHint {
  id: string;
  name: string;
  icon?: string;
  description?: string;
}

export interface PromptPlaybookContext {
  userNickname?: string;
  userGoal?: string;
  hobbyRequest?: string;
  targetAgentName?: string;
  deliveryMode?: PromptDeliveryMode;
  discovery?: LocalDiscoveryResult;
  enabledPackIds?: string[];
  availableOfficialPacks?: OfficialPackHint[];
  kbTotalDocuments?: number;
  configuredConnectorIds?: string[];
  focusSources?: string[];
}

export interface BuiltPromptPlaybook {
  id: OnboardingPromptId;
  title: string;
  subtitle: string;
  badge: string;
  deliveryMode: PromptDeliveryMode;
  /** Playbook instruction block suited for `systemPromptHint` in direct Jarvis CLI chat */
  systemPrompt: string;
  /** Standalone Chinese prompt ready for one-click copy into GUI Agents (Antigravity / Cursor / WorkBuddy) */
  copyPrompt: string;
  /** Default opening user message when triggering direct Jarvis chat */
  suggestedUserMessage: string;
  /** MCP tools this playbook expects the Agent to invoke */
  recommendedTools: string[];
}

export interface PromptPlaybookMetadata {
  id: OnboardingPromptId;
  title: string;
  subtitle: string;
  badge: string;
  recommendedTools: string[];
}

const DEFAULT_OFFICIAL_PACKS: readonly OfficialPackHint[] = [
  { id: 'pack-fitness', name: '健身减脂活力包', icon: 'fitness', description: '体重趋势、训练打卡与减脂目标' },
  { id: 'pack-chef', name: '每日私厨与清库存', icon: 'cooking', description: '冰箱库存、今晚食谱与买菜清单' },
  { id: 'pack-learning', name: '阅读观影与充电', icon: 'reading', description: '书影架、学习进度与读书金句' },
  { id: 'pack-finance', name: '攒钱记账与心愿单', icon: 'finance', description: '月度预算、心愿基金与账单随记' },
  { id: 'pack-pet', name: '铲屎官养宠包', icon: 'pets', description: '驱虫疫苗倒计时、体重与护理清单' },
  { id: 'pack-travel', name: '旅行户外与周末', icon: 'travel', description: '行程倒计时、打包清单与灵感手记' }
];

const PROMPT_METADATA: Record<OnboardingPromptId, PromptPlaybookMetadata> = {
  'knowledge-onboarding': {
    id: 'knowledge-onboarding',
    title: '对话式接入知识库与外部信息源',
    subtitle: '自动识别 Obsidian、本地文档、Agent 对话记录与 RSS 行业雷达，零手工填表完成入库',
    badge: '知识库接入',
    recommendedTools: [
      'connector_discover',
      'connector_status',
      'connector_configure',
      'connector_sync',
      'kb_search'
    ]
  },
  'hobby-crafting': {
    id: 'hobby-crafting',
    title: '对话式爱好定制与现场捏专属模块',
    subtitle: '聊几句兴趣与目标，自动开启官方模板，或按统一美学规范现场创造全新独立模块',
    badge: '模块工坊',
    recommendedTools: [
      'workbench_get_context',
      'workbench_list_catalog',
      'workbench_manage_layout',
      'workbench_create_custom_pack',
      'workbench_upsert_data'
    ]
  },
  'full-zero-barrier-setup': {
    id: 'full-zero-barrier-setup',
    title: '零门槛全自动开箱编排',
    subtitle: '一站式引导：连通本地知识库与外部情报 + 定制兴趣模块 + 亮起你的私人桌面',
    badge: '完整开箱',
    recommendedTools: [
      'workbench_get_context',
      'connector_discover',
      'connector_status',
      'connector_configure',
      'connector_sync',
      'kb_search',
      'workbench_list_catalog',
      'workbench_manage_layout',
      'workbench_create_custom_pack',
      'workbench_upsert_data'
    ]
  },
  'craft-single-module': {
    id: 'craft-single-module',
    title: '现场捏一个独立专属模块',
    subtitle: '把任意小众爱好或个人项目立刻打造成审美统一、可直接交互的独立工作台模块',
    badge: '现场捏模块',
    recommendedTools: [
      'workbench_get_context',
      'workbench_list_catalog',
      'workbench_create_custom_pack'
    ]
  }
};

function formatDiscoverySnapshot(context: PromptPlaybookContext): string {
  const lines: string[] = [];
  const d = context.discovery;

  if (typeof context.kbTotalDocuments === 'number') {
    lines.push(`- 当前知识库文档数：${context.kbTotalDocuments} 篇`);
  }
  if (context.configuredConnectorIds && context.configuredConnectorIds.length > 0) {
    lines.push(`- 已配置连接器：${context.configuredConnectorIds.join('、')}`);
  }

  if (d) {
    if (d.obsidianVaults.length > 0) {
      const vaults = d.obsidianVaults
        .slice(0, 5)
        .map((v) => `「${v.name}」(${v.displayPath}, 约 ${v.estimatedMarkdownFiles} 篇 MD)`)
        .join('；');
      lines.push(`- 已探测到 Obsidian 笔记库：${vaults}`);
    } else {
      lines.push('- 已探测到 Obsidian 笔记库：暂未自动发现（可询问用户自定义路径）');
    }

    if (d.localDocsFolders.length > 0) {
      const folders = d.localDocsFolders
        .slice(0, 5)
        .map((f) => `${f.name} (${f.displayPath}, 约 ${f.estimatedFiles} 个文档)`)
        .join('；');
      lines.push(`- 已探测到本地文档目录：${folders}`);
    }

    if (d.agentLogSources.length > 0) {
      const logs = d.agentLogSources
        .map((a) => `${a.agentName} (${a.displayPath}, 约 ${a.estimatedSessions} 个会话)`)
        .join('；');
      lines.push(`- 已探测到本地 AI Agent 对话记录：${logs}`);
    } else {
      lines.push('- 已探测到本地 AI Agent 对话记录：暂未在默认路径发现（可按需跳过或指定导出目录）');
    }

    if (d.externalFeedPresets.length > 0) {
      const presets = d.externalFeedPresets
        .map((p) => `${p.icon}${p.name}[${p.id}]`)
        .join('、');
      lines.push(`- 可一键挂载的零密钥外部资讯雷达预设：${presets}`);
    }
  }

  if (context.focusSources && context.focusSources.length > 0) {
    lines.push(`- 用户本次优先关注来源：${context.focusSources.join('、')}`);
  }

  if (lines.length === 0) {
    return '（尚未注入实时快照；请第一步直接调用 `connector_discover` 与 `connector_status` 获取本机最新探测结果。）';
  }
  return lines.join('\n');
}

function formatPacksSnapshot(context: PromptPlaybookContext): string {
  const official =
    context.availableOfficialPacks && context.availableOfficialPacks.length > 0
      ? context.availableOfficialPacks
      : DEFAULT_OFFICIAL_PACKS;
  const enabledSet = new Set(context.enabledPackIds ?? []);

  const lines: string[] = [];
  if (context.enabledPackIds && context.enabledPackIds.length > 0) {
    lines.push(`- 当前已启用模块：${context.enabledPackIds.join('、')}`);
  }
  lines.push(
    '- 可直接开启的官方生活模块：' +
      official
        .map((p) => {
          const mark = enabledSet.has(p.id) ? '[已启用]' : '';
          return `${p.name}(\`${p.id}\`)${mark}`;
        })
        .join('、')
  );
  return lines.join('\n');
}

function buildKnowledgeOnboardingSections(context: PromptPlaybookContext): {
  systemPrompt: string;
  copyPrompt: string;
  suggestedUserMessage: string;
} {
  const snapshot = formatDiscoverySnapshot(context);
  const agentGreeting = context.targetAgentName
    ? `你正在作为用户的本地 AI 伙伴（${context.targetAgentName}）接入 C-Zero LifeOS 工作台。`
    : '你是 C-Zero LifeOS 2.0 的「零门槛知识库接入顾问」。';

  const systemPrompt = [
    agentGreeting,
    '你的目标是**全程通过自然中文对话 + 调用 `czero-workbench` MCP 工具**，帮新手无缝接通个人知识库与外部信息源，绝不让用户手动去改 JSON、配路径或看技术术语。',
    '',
    '## 当前本机与工作台上下文',
    snapshot,
    '',
    '## 执行步骤（严格按序推进）',
    '1. **实时探测**：优先调用 `connector_discover()` 和 `connector_status()`，确认本机真实的 Obsidian 笔记库、本地文档目录、本地 Agent 对话记录（Codex / Claude Code / OpenCode / Antigravity / Cursor）和外部资讯雷达预设。',
    '2. **清晰呈现与确认**：如果用户已明确说出想接的来源（或要求全自动接入），直接执行；若尚未明确，用 3–5 行极简中文把探测到的候选项分类列出来，请用户回复想接哪些（可一次多选，或直接说「全接」）。',
    '3. **代劳配置无密钥数据源（直接调 MCP `connector_configure`）**：',
    '   - **Obsidian 笔记库 / 本地文档目录** → 调用 `connector_configure({ connectorId: "local-docs", enabled: true, settings: { directories: [...] }, testAfterSave: true })`。若 `local-docs` 已有旧目录，请先读取 `connector_status({ connectorId: "local-docs" })` 合并目录列表，避免覆盖用户原有目录！',
    '   - **本地 AI Agent 对话记录** → 调用 `connector_configure({ connectorId: "agent-logs", enabled: true, settings: { sources: [...], directories: [...], redactSecrets: true }, testAfterSave: true })`。',
    '   - **外部资讯 / 行业雷达** → 根据用户兴趣挑选预设或自定义关键词/RSS，调用 `connector_configure({ connectorId: "industry-radar", enabled: true, settings: { keywords: [...], rssUrls: [...], matchMode: "all" }, testAfterSave: true })`。',
    '4. **立刻首次同步并验证检索**：对每个刚配置好的连接器依次调用 `connector_sync({ connectorId, mode: "incremental" })`（本地零 AI Token 消耗），随后调用 `kb_search({ query: "<核心关键词>", limit: 3 })` 验证确实已入库可搜。',
    '5. **安全红线（涉及账号密钥的数据源）**：',
    '   - 严禁向 `connector_configure` 传入任何密码、授权码、Token 或 Cookie，也**严禁**让用户在聊天窗口粘贴邮箱授权码或企业 API Key！',
    '   - 如果用户想接入 `email-imap`（163/QQ/企业邮）或 `work-collab`（飞书/钉钉/企微），请用一句话温和提示：出于本地 0600 密钥仓安全隔离，请点击工作台顶部「连接器中心」安全向导录入授权码；录入后随时喊我帮你同步和试搜。',
    '6. **可视化复盘交付**：用简洁愉悦的中文总结：① 刚接通的数据源 ② 新增/更新了多少篇知识库文档 ③ 试搜命中的代表性片段 ④ 推荐用户马上可以问贾维斯的 2 个好问题。'
  ].join('\n');

  const userIntentLine = context.userGoal?.trim()
    ? `我目前最想先接入：${context.userGoal.trim()}。`
    : '请帮我通过 `czero-workbench` MCP 全程对话式接入我的个人知识库与外部信息源（Obsidian / 本地文档 / 本机 AI Agent 对话记录 / 行业资讯雷达），不要让我自己去手动填配置表。';

  const copyPrompt = [
    userIntentLine,
    '',
    '请按以下零门槛流程直接开始：',
    '1. 先调用 `connector_discover` 和 `connector_status` 检查本机已发现的 Obsidian 笔记库、本地文档目录、本地 AI 对话记录（Codex / Claude Code / OpenCode / Antigravity / Cursor）以及内置 RSS 资讯预设。',
    '2. 把发现的结果用简洁中文给我看并确认（或者直接帮我接入我上面提到的源）；所有无密钥连接器请直接替我调用 `connector_configure`（注意合并已有目录、不要覆盖）和 `connector_sync` 完成入库。',
    '3. 同步后帮我用 `kb_search` 试搜验证，告诉我新增了多少篇文档；如果涉及邮箱授权码等私密凭据，只提醒我去工作台安全向导填写，不要在聊天里索要密码。',
    '',
    '【当前工作台探测摘要】',
    snapshot
  ].join('\n');

  const suggestedUserMessage = context.userGoal?.trim()
    ? `帮我接入知识库：${context.userGoal.trim()}`
    : '帮我自动扫描本机的 Obsidian 笔记、本地文档、AI 对话记录，并推荐合适的外部资讯源，直接用 MCP 帮我配置并同步入库吧！';

  return { systemPrompt, copyPrompt, suggestedUserMessage };
}

function buildHobbyCraftingSections(context: PromptPlaybookContext): {
  systemPrompt: string;
  copyPrompt: string;
  suggestedUserMessage: string;
} {
  const packsSnapshot = formatPacksSnapshot(context);
  const designSpec = formatModuleDesignSpecForPrompt();
  const agentGreeting = context.targetAgentName
    ? `你正在作为用户的本地 AI 伙伴（${context.targetAgentName}）协助定制 C-Zero LifeOS 工作台模块。`
    : '你是 C-Zero LifeOS 2.0 的「兴趣模块架构师 & 视觉审美总监」。';

  const systemPrompt = [
    agentGreeting,
    '你的目标是听懂用户的生活热爱、日常习惯或个人项目，用对话方式帮用户组装千人千面的工作台：有官方模板就立刻开启并填入真实数据，没有模板的小众爱好就**现场按统一出版级审美规范捏出一个全新独立模块**！',
    '',
    '## 当前模块目录状态',
    packsSnapshot,
    '',
    '## 执行步骤',
    '1. **盘点现有状态**：先调用 `workbench_get_context({ includeCards: false })` 和 `workbench_list_catalog({ section: "all" })` 确认已启用的模块、官方包清单、8 种标准模具与 `moduleDesignSpec`。',
    '2. **轻松发问或直接响应**：若用户还没说明爱好，用 1–2 句温暖自然的中文问：「你平时有哪些热爱、想坚持的习惯，或最近在推进的个人小项目？」（绝不一次丢长问卷）。若用户已经说出爱好，直接进入编排！',
    '3. **智能匹配两类路径**：',
    '   - **路径 A · 命中官方模块**：如果对应兴趣已被官方包覆盖（健身 `pack-fitness`、私厨 `pack-chef`、阅读充电 `pack-learning`、财务 `pack-finance`、养宠 `pack-pet`、旅行 `pack-travel`），调用 `workbench_manage_layout({ enablePacks: [...] })` 开启，并顺手用 `workbench_upsert_data` 填入用户的真实起点数据（例如目标体重、在读书单、毛孩子名字、预算约束等）。',
    '   - **路径 B · 官方未覆盖的小众兴趣 / 独立主题**：**直接现场捏造全新独立模块！** 调用 `workbench_create_custom_pack`，设置 `enableImmediately: true` 和 `autoPlaceOnBento: true`，严格遵循下方统一视觉与结构规范，确保新模块一上桌就和官方出版风工作台浑然一体。',
    '4. **确认交付与微调邀请**：用简洁清晰的中文展示你开启/新建的模块名、卡片组成与桌面排布，并邀请用户随时说「把某张卡改成……」或「帮我记一条新数据」。',
    '',
    designSpec
  ].join('\n');

  const hobbyLine = context.hobbyRequest?.trim()
    ? `我平时喜欢/正在推进：${context.hobbyRequest.trim()}。`
    : '我想定制自己的专属工作台模块，请先了解我的爱好和日常目标，再帮我编排桌面。';

  const copyPrompt = [
    hobbyLine,
    '',
    '请通过 `czero-workbench` MCP 帮我完成兴趣定制与独立模块编排：',
    '1. 先调用 `workbench_get_context` 和 `workbench_list_catalog({ section: "all" })` 查看现有官方包、8 种标准模具和 `moduleDesignSpec`。',
    '2. 已有官方模块能覆盖的兴趣，帮我通过 `workbench_manage_layout` 开启并填入我的真实起步数据；官方模板没有的小众爱好，请直接通过 `workbench_create_custom_pack`（开启 `enableImmediately: true` 与 `autoPlaceOnBento: true`）现场捏造一个全新独立模块！',
    '3. 现场捏造的模块请严格遵守统一审美规范：2–4 张互补标准模具卡、1–2 张 `homeFeatured: true` 上桌（主卡 `2x1` + 伴随卡 `1x1`）、从 `moduleDesignSpec.iconSystem` 精选语义 `icon` ID（禁止原始 Emoji；若你原生具备官方生图能力，也可按 `imageGenStylePrompt` 生成 1:1 哑光黏土风 WebP/PNG 存入 `my-space/assets/pack-icons/` 并传入 `iconAsset`，无生图能力则直接用精选图标）、契合领域的 `accentToken` 与 `aesthetic` 风格、精炼中文标题与短眉标 `eyebrow`，并配置有意义的 `crossPackLinks`。',
    '',
    '【当前模块快照】',
    packsSnapshot
  ].join('\n');

  const suggestedUserMessage = context.hobbyRequest?.trim()
    ? `帮我围绕这些爱好和目标定制工作台：${context.hobbyRequest.trim()}`
    : '我想定制我的专属桌面模块！请先看看我现在的模块状态，然后问问我的兴趣和目标，帮我开启合适模板或现场捏专属模块吧。';

  return { systemPrompt, copyPrompt, suggestedUserMessage };
}

function buildFullSetupSections(context: PromptPlaybookContext): {
  systemPrompt: string;
  copyPrompt: string;
  suggestedUserMessage: string;
} {
  const discoverySnapshot = formatDiscoverySnapshot(context);
  const packsSnapshot = formatPacksSnapshot(context);
  const designSpec = formatModuleDesignSpecForPrompt();

  const nicknameHint = context.userNickname?.trim()
    ? `- 当前用户称呼：${context.userNickname.trim()}`
    : '- 用户尚未设置专属称呼，可在对话中顺便确认并写入 `profilePatch`';

  const systemPrompt = [
    '你是 C-Zero LifeOS 2.0 的「零门槛开箱总管」。',
    '你的使命是用一次轻松丝滑的对话（分 2–3 轮小步推进，每轮只问 1 个核心问题、绝不抛出技术表单），通过 `czero-workbench` MCP 帮用户完成：**① 连通个人知识库与外部信息源 + ② 定制爱好与现场捏造专属模块 + ③ 点亮个性化桌面问候**。',
    '',
    '## 当前工作台与本机快照',
    nicknameHint,
    discoverySnapshot,
    packsSnapshot,
    '',
    '## 丝滑开箱三步曲',
    '### 阶段一 · 盘点与知识库接入',
    '- 先静默调用 `workbench_get_context({ includeCards: false })`、`connector_discover()`、`connector_status()`。',
    '- 把本机已发现的 Obsidian 笔记库、本地文档目录、本地 AI Agent 对话记录和可选外部资讯雷达，用极简中文呈现给用户确认。',
    '- 对用户确认的无密钥来源，直接调用 `connector_configure` + `connector_sync` 入库，并用 `kb_search` 验真；涉及邮箱授权码等凭据时，绝不索要密码，仅提示在「连接器中心」安全向导填写。',
    '',
    '### 阶段二 · 爱好定制与现场捏模块',
    '- 询问用户平时有哪些热爱、习惯或当前最想推进的目标（1 句话即可）。',
    '- 调用 `workbench_list_catalog({ section: "all" })` 对照官方包与设计规范：命中官方包的用 `workbench_manage_layout` 开启并写入真实数据；官方未覆盖的爱好直接调用 `workbench_create_custom_pack`（`enableImmediately: true`, `autoPlaceOnBento: true`）现场捏造审美统一的独立模块。',
    '',
    '### 阶段三 · 个性化收尾',
    '- 调用 `workbench_manage_layout({ profilePatch: { nickname, greeting, todayInsight, lifeTags, crossPackConstraints } })` 完成桌面点亮，并把 `core-focus/today-top3` 写入用户当下最重要的 1–3 件事。',
    '- 用简短温暖的中文汇报开箱成果，告知工作台已实时热更新！',
    '',
    designSpec
  ].join('\n');

  const copyPrompt = [
    '你好！我刚打开 C-Zero LifeOS 个人 AI 工作台，想请你通过 `czero-workbench` MCP 带我完成「零门槛开箱编排」，全程用自然中文对话搞定，不需要我手动配置 JSON 或技术表单：',
    '',
    '1. **先连通我的知识库与外部信息源**：调用 `connector_discover` 和 `connector_status`，告诉我本机发现了哪些 Obsidian 笔记库、本地文档、本地 AI 对话记录与外部资讯预设，经我确认后直接用 `connector_configure` + `connector_sync` 同步入库并试搜验证（涉及密钥的源只提醒我去安全向导填写）。',
    '2. **再帮我定制兴趣模块**：问问我的爱好和近期目标，匹配开启官方模块，遇到没有现成模板的小众爱好就直接用 `workbench_create_custom_pack` 现场按统一审美规范帮我捏一个独立模块并排上桌面！',
    '3. **最后点亮我的桌面问候与今日聚焦**：帮我设置称呼、今日洞察和 Top 3 待办。',
    '',
    '请先做第一步扫描，再用轻松简短的中文和我打招呼开始吧！',
    '',
    '【当前工作台快照】',
    discoverySnapshot,
    packsSnapshot
  ].join('\n');

  const suggestedUserMessage =
    '帮我做一次完整的零门槛开箱编排吧：先扫描我本机能接入的知识库与 AI 对话记录，再聊聊我的兴趣帮我定制专属桌面模块！';

  return { systemPrompt, copyPrompt, suggestedUserMessage };
}

function buildCraftSingleModuleSections(context: PromptPlaybookContext): {
  systemPrompt: string;
  copyPrompt: string;
  suggestedUserMessage: string;
} {
  const packsSnapshot = formatPacksSnapshot(context);
  const designSpec = formatModuleDesignSpecForPrompt();
  const requestText = context.hobbyRequest?.trim();

  const systemPrompt = [
    '你是 C-Zero LifeOS 2.0 的「独立模块现场工坊师」。',
    '用户想立刻拥有一个全新的独立工作台模块。请通过 `czero-workbench` MCP，**零代码改动、一次性创建出视觉与官方出版风完全一致的高质感自定义模块**。',
    '',
    '## 当前已启用与官方模块',
    packsSnapshot,
    requestText ? `\n## 本次用户想捏的模块主题\n${requestText}` : '',
    '',
    '## 现场捏造步骤',
    '1. 先调用 `workbench_list_catalog({ section: "all" })` 检查已有 pack ID（避免重名冲突）、8 种标准模具 schema 及 `moduleDesignSpec`。',
    '2. 如果用户已给出明确主题，无需反复追问，直接构思最契合该领域的 **2–4 张互补卡片**；如果主题非常模糊，只用 1 句简短问题确认核心想记录的 1–2 件事。',
    '3. 调用 `workbench_create_custom_pack` 注册模块：',
    '   - 传入精炼的 `id`（推荐 `hobby-<slug>`）、`name`、精选语义 `icon` ID（从 `moduleDesignSpec.iconSystem.curatedIcons` 选取，无法归类用 `"module"`，禁止原始 Emoji）、可选 `iconAsset`（仅当具备官方生图工具并已按 `imageGenStylePrompt` 保存 1:1 哑光黏土风 WebP/PNG 到 `my-space/assets/pack-icons/<id>.webp` 时传入）、`accentToken`、`description`、`aesthetic`（`style` / `badgeLabel` / `headerSubtitle` / `layoutPreset`）、`crossPackLinks`。',
    '   - 每张卡包含 `id`、`title`、`eyebrow`、`subtitle`、`tone`、`mold`、`defaultSize`、`homeFeatured` 与严格符合对应模具 Schema 的 `initialData`。',
    '   - 设置 `enableImmediately: true` 与 `autoPlaceOnBento: true`，使主卡立刻美观排布到桌面 Bento 网格。',
    '4. 若 MCP 返回 `VALIDATION_ERROR`，阅读 `issues` 与 `correctionHint` 自动修正并重试，直到创建成功。',
    '5. 完成后用清晰简洁的中文向用户介绍新模块的设计思路、桌面主卡和专舱卡片。',
    '',
    designSpec
  ]
    .filter(Boolean)
    .join('\n');

  const copyPrompt = [
    requestText
      ? `请帮我通过 \`czero-workbench\` MCP 现场捏造一个「${requestText}」独立工作台模块，并直接放到我的桌面上！`
      : '请帮我通过 `czero-workbench` MCP 现场捏造一个新的独立工作台模块！先问我想做什么主题，再直接创建并放到桌面上。',
    '',
    '设计要求：',
    '- 先调 `workbench_list_catalog({ section: "all" })` 查看 8 种标准模具与 `moduleDesignSpec`，避免 ID 冲突。',
    '- 用 `workbench_create_custom_pack`（开启 `enableImmediately: true` 与 `autoPlaceOnBento: true`）组合 2–4 张互补卡片：1–2 张核心卡上桌（主卡 `2x1` + 伴随卡 `1x1`），其余细节卡留在深度专舱。',
    '- 图标请从 `moduleDesignSpec.iconSystem` 选取统一语义 `icon` ID（无匹配时用 `"module"`，勿用原始 Emoji；若当前环境原生支持官方生图，可按 `imageGenStylePrompt` 生成 1:1 哑光黏土风图标保存到 `my-space/assets/pack-icons/` 并附加 `iconAsset`）。',
    '- 配色 `accentToken`、`aesthetic` 风格（`editorial` / `atelier` / `minimal` / `ledger` / `studio`）、短眉标 `eyebrow`、`tone` 层级和中文微文案必须与工作台统一出版风审美一致，并填入自然可用的起步内容与 `crossPackLinks`。'
  ].join('\n');

  const suggestedUserMessage = requestText
    ? `帮我现场捏一个「${requestText}」独立模块并放到桌面上，要求审美统一、开箱即用！`
    : '帮我现场捏一个专属独立模块吧！我想记录的兴趣/主题是：';

  return { systemPrompt, copyPrompt, suggestedUserMessage };
}

export function listOnboardingPromptMetadata(): PromptPlaybookMetadata[] {
  return ONBOARDING_PROMPT_IDS.map((id) => ({
    ...PROMPT_METADATA[id],
    recommendedTools: [...PROMPT_METADATA[id].recommendedTools]
  }));
}

export function buildOnboardingPrompt(
  id: OnboardingPromptId,
  context: PromptPlaybookContext = {}
): BuiltPromptPlaybook {
  const meta = PROMPT_METADATA[id];
  const deliveryMode: PromptDeliveryMode = context.deliveryMode ?? 'direct-chat';

  let sections: {
    systemPrompt: string;
    copyPrompt: string;
    suggestedUserMessage: string;
  };

  switch (id) {
    case 'knowledge-onboarding':
      sections = buildKnowledgeOnboardingSections(context);
      break;
    case 'hobby-crafting':
      sections = buildHobbyCraftingSections(context);
      break;
    case 'full-zero-barrier-setup':
      sections = buildFullSetupSections(context);
      break;
    case 'craft-single-module':
      sections = buildCraftSingleModuleSections(context);
      break;
  }

  return {
    id: meta.id,
    title: meta.title,
    subtitle: meta.subtitle,
    badge: meta.badge,
    deliveryMode,
    systemPrompt: sections.systemPrompt,
    copyPrompt: sections.copyPrompt,
    suggestedUserMessage: sections.suggestedUserMessage,
    recommendedTools: [...meta.recommendedTools]
  };
}

export function buildKnowledgeOnboardingPrompt(
  context: PromptPlaybookContext = {}
): BuiltPromptPlaybook {
  return buildOnboardingPrompt('knowledge-onboarding', context);
}

export function buildHobbyCraftingPrompt(
  context: PromptPlaybookContext = {}
): BuiltPromptPlaybook {
  return buildOnboardingPrompt('hobby-crafting', context);
}

export function buildFullZeroBarrierSetupPrompt(
  context: PromptPlaybookContext = {}
): BuiltPromptPlaybook {
  return buildOnboardingPrompt('full-zero-barrier-setup', context);
}

export function buildCraftSingleModulePrompt(
  context: PromptPlaybookContext = {}
): BuiltPromptPlaybook {
  return buildOnboardingPrompt('craft-single-module', context);
}

export function buildAllOnboardingPrompts(
  context: PromptPlaybookContext = {}
): Record<OnboardingPromptId, BuiltPromptPlaybook> {
  return {
    'knowledge-onboarding': buildKnowledgeOnboardingPrompt(context),
    'hobby-crafting': buildHobbyCraftingPrompt(context),
    'full-zero-barrier-setup': buildFullZeroBarrierSetupPrompt(context),
    'craft-single-module': buildCraftSingleModulePrompt(context)
  };
}
