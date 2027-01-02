import { PLUGIN_AUTHORING_GUIDE } from './plugin-authoring.js';

/**
 * Browser-safe builder for copying a single unified, MCP-aware handoff prompt
 * from Jarvis Chat to local desktop, CLI and IDE agents.
 *
 * Strictly zero Node imports and strictly on-demand KB references (docId only).
 */

export interface HandoffTurnSummary {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface HandoffDocRef {
  docId: string;
  title?: string;
  sourceLabel?: string;
}

export interface BuildExternalAgentHandoffOptions {
  targetClientName?: string;
  draftText?: string;
  recentTurns?: readonly HandoffTurnSummary[];
  attachedDocRefs?: readonly HandoffDocRef[];
  enabledPackNames?: readonly string[];
  nickname?: string;
}

function summarizeTurnContent(raw: string, maxChars = 180): string {
  const compact = raw.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, maxChars - 1).trimEnd()}…`;
}

function formatAttachedDocPointers(refs?: readonly HandoffDocRef[]): string | null {
  if (!refs || refs.length === 0) return null;
  const lines = refs.slice(0, 12).map((ref, idx) => {
    const label = ref.title?.trim() || ref.docId;
    const sourcePart = ref.sourceLabel?.trim() ? `（来源：${ref.sourceLabel.trim()}）` : '';
    return `${idx + 1}. 《${label}》${sourcePart} — \`[doc:${ref.docId}]\``;
  });
  return [
    '### 已关联知识库文档索引（仅传 ID，按需读取）',
    '请仅在需要核对正文时按需调用 `kb_get_doc({ docId, chunkRange })` 读取对应文档片段，不要整库扫描或倾倒原文：',
    ...lines
  ].join('\n');
}

function formatRecentTurnsBlock(turns?: readonly HandoffTurnSummary[]): string | null {
  if (!turns || turns.length === 0) return null;
  const meaningful = turns
    .filter((t) => (t.role === 'user' || t.role === 'assistant') && t.content.trim().length > 0)
    .slice(-4);
  if (meaningful.length === 0) return null;

  const lines = meaningful.map((t) => {
    const speaker = t.role === 'user' ? '用户' : '贾维斯';
    return `- **${speaker}**：${summarizeTurnContent(t.content)}`;
  });
  return ['### 近期对话摘录', ...lines].join('\n');
}

export function buildPackCreationPrompt(draft?: string): string {
  return [
    '请按统一插件规范（Plugin v2）在我的 C-Zero LifeOS 工作台创建并开启一个插件。',
    draft?.trim()
      ? `我的需求是「${draft.trim()}」。`
      : '如果我还没说明需求，请先问我想建什么板块、想记录或查看什么，以及是否需要接入已有服务。主题明确后直接创建。',
    '先通过 czero-workbench MCP 调用 workbench_get_context({ includeCards: false }) 和 workbench_list_catalog({ section: "all" })。查重并核对模具样例、moduleDesignSpec.pluginInteropSpec 与 docs/PLUGIN-SPEC.md。不要覆盖已有插件或数据。',
    PLUGIN_AUTHORING_GUIDE,
    '创建与验收',
    '- 对 molds 或 remote-url，调用 workbench_create_custom_pack，传 id、name、description、slots、permissions 和顶层 cards，设置 enableImmediately: true 和 autoPlaceOnBento: true。日常板块建议 2–4 张互补卡片，1–2 张设 homeFeatured: true。按 moduleDesignSpec.iconSystem 选矢量图标，严禁使用原始 Emoji。按模具填写 initialData，未知个人记录留空。',
    '- 凡涉及写入/录入内容的插件，建议在 slots 中一并配置 aiWritePrompts（1–3 条面向外部 AI Agent 的结构化快速写入提示词，写明目标工具/接口、packId、cardId 与字段规范）和 quickPrompts（1–3 条大白话贾维斯快捷触发指令）；若是 local-bundle 或 remote-url 自定义页面，请统一通过 /api/plugin-sdk/czero-jarvis.js（或 czero-plugin-bridge-v1 的 jarvis.trigger 与深链 #jarvis?prompt=...）接入贾维斯快速触发与跳转，以及一键复制 AI 写入提示词按钮。',
    '- 未接入 MCP 时按 AGENTS.md 使用本地 POST /api/custom-packs 或 POST /api/plugins（后者用 slots.bentoCards 和 enabled）。校验失败按字段修正，同名先检查原插件。不要修改 core/、读取密钥、在对话中展示 Token 或擅自发送外部测试消息。',
    '- 核对工作区、重载后数据、通知权限和订阅匹配。涉及上下游时验证去重、离线补拉及上游不可用时的降级。说明实际验证结果、入口和未配置项。外部服务令牌由用户在「插件管理 → 数据推送与 Token」中配置。'
  ].join('\n');
}

/** A setup request for a local agent that cannot call the workbench tools yet. */
export function buildMcpInstallPrompt(
  serverConfig: string,
  repoRoot: string,
  options?: { isDesktop?: boolean }
): string {
  const precheckLine = options?.isDesktop
    ? '该配置已直接指向 C-Zero 桌面客户端内置 Node 运行时与热更新稳定入口 `mcp-entry.mjs`，无需额外安装系统 Node.js 或执行编译命令。请直接按上述路径检查入口文件是否存在并写入配置。'
    : `请先检查 Node.js（22.5 或更高版本）和入口文件。如果入口文件不存在，请在工作台目录 ${JSON.stringify(repoRoot)} 运行 npm run build:server。`;
  return [
    '请帮我在你当前使用的客户端里安装并连接 C-Zero LifeOS 的本地 MCP 服务 czero-workbench。',
    '下面是这台电脑的标准 MCP 配置。请按当前客户端的格式合并，保留其他设置。Codex 请使用 TOML 的 mcp_servers.czero_workbench。已配置且路径一致时请勿重复添加。',
    serverConfig,
    precheckLine,
    '仅处理这项连接，不要读取密钥或改动工作台数据。若无法直接安装，请告诉我具体要点哪里、粘贴什么。',
    '安装后请调用 workbench_get_context({ includeCards: false })，只列出已启用的看板名称来验证连接。如果当前会话还没加载 czero-workbench，请提醒用户先在客户端的 MCP 面板刷新并启用（或重启 / 新建对话），再回来完成验证；验证成功前不要声称已连接。'
  ].join('\n\n');
}

export function buildExternalAgentHandoffPrompt(
  options: BuildExternalAgentHandoffOptions = {}
): string {
  const clientName = options.targetClientName?.trim() || '本地 Agent';
  const draft = options.draftText?.trim() ?? '';
  const nickname = options.nickname?.trim();
  const packsLine =
    options.enabledPackNames && options.enabledPackNames.length > 0
      ? `当前已开启板块：${options.enabledPackNames.slice(0, 10).join('、')}`
      : null;

  const recentBlock = formatRecentTurnsBlock(options.recentTurns);
  const docRefsBlock = formatAttachedDocPointers(options.attachedDocRefs);
  const workspace = nickname ? ` ${nickname} 的` : '我的';
  const connection = `请在 ${clientName} 中通过 \`czero-workbench\` MCP 服务直接连接${workspace} C-Zero LifeOS 工作台。`;

  const hasTaskContext = Boolean(draft || recentBlock);
  const taskSection = hasTaskContext
    ? [
        '### 当前任务',
        draft || '请根据下方的近期对话，继续处理尚未完成的任务。'
      ].join('\n\n')
    : null;

  const nextActionLine = hasTaskContext
    ? '请先调用 `workbench_get_context({ includeCards: true })` 读取工作台全量实时上下文（个人配置、布局、所有已开启板块与卡片数据、知识库与连接器状态），再按需使用对应工具完成上述任务。'
    : '请先调用 `workbench_get_context({ includeCards: true })` 读取工作台全量实时上下文（个人配置、布局、所有已开启板块与卡片数据、知识库与连接器状态），连接就绪后告诉我，并询问我这次想处理什么任务。';

  const capabilities = [
    '### 可通过 MCP 直接读取与操作',
    '- **待办、卡片与布局**：基于真实的 `packId`、`cardId`、`itemId` 调用 `workbench_upsert_data` / `workbench_manage_layout` 更新卡片、勾选待办、切换主题或调整排布。',
    '- **插件目录与新建模块**：查看全部板块/模具/主题或新建自定义模块时，调用 `workbench_list_catalog({ section: "all" })` 读取完整目录与 `moduleDesignSpec`（含图标与插件规范），再通过 `workbench_create_custom_pack` 创建。',
    '- **本地知识库与数据源**：仅在需要个人笔记、邮件或文档时，按需调用 `kb_search` / `kb_get_doc({ docId, chunkRange })`（结论句末标注 `[doc:<docId>]`）或 `connector_*` 工具。'
  ].join('\n');

  const guardrails = [
    '### 安全边界与实时联动说明',
    '- **严格按需读取知识库**：仅在任务需要个人笔记/文档时按需检索与局部读取，不要主动扫描无关本地文件或整库倾倒原文。',
    '- **绝对物理隔离红线**：严禁通过任何工具尝试读取、列出或探测 `my-space/.vault/`（本地加密密钥库）与 `my-space/.secrets/`。',
    '- **实时热更新**：你通过 `czero-workbench` MCP 完成的所有写入都会自动实时热更新到我的 C-Zero LifeOS 工作台界面，无需手动刷新。'
  ].join('\n');

  const blocks = hasTaskContext
    ? [
        taskSection,
        recentBlock,
        docRefsBlock,
        '### 连接工作台',
        connection,
        packsLine ? `> ${packsLine}` : null,
        nextActionLine,
        capabilities,
        guardrails
      ]
    : [
        '### 连接工作台',
        connection,
        packsLine ? `> ${packsLine}` : null,
        nextActionLine,
        docRefsBlock,
        capabilities,
        guardrails
      ];

  return blocks
    .filter((block): block is string => Boolean(block && block.trim().length > 0))
    .join('\n\n');
}
