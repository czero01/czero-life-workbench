/**
 * Browser-safe builder for copying a structured, MCP-aware handoff prompt from
 * Jarvis Chat to external desktop/IDE MCP clients (WorkBuddy, Antigravity,
 * Cursor, Claude Code, Codex, OpenCode, DeepSeek Harness).
 *
 * Strictly zero Node imports and strictly on-demand KB references (docId only).
 */

export const HANDOFF_PRESET_IDS = [
  'continue',
  'new-module',
  'manage-todos',
  'kb-briefing'
] as const;

export type HandoffPresetId = (typeof HANDOFF_PRESET_IDS)[number];

export interface HandoffPresetMeta {
  id: HandoffPresetId;
  label: string;
  shortLabel: string;
  description: string;
}

export const HANDOFF_PRESETS: readonly HandoffPresetMeta[] = [
  {
    id: 'continue',
    label: '当前任务接力',
    shortLabel: '当前任务接力',
    description: '带着当前草稿与近期对话上下文，到外部客户端继续执行并同步回工作台'
  },
  {
    id: 'new-module',
    label: '新建专属模块',
    shortLabel: '新建模块',
    description: '按统一视觉与高质感矢量图标规范，通过 MCP 现场新建独立板块上桌'
  },
  {
    id: 'manage-todos',
    label: '管理待办与板块',
    shortLabel: '管理待办',
    description: '读取工作台实时待办，帮你新增、勾选、调整优先级或更新卡片内容'
  },
  {
    id: 'kb-briefing',
    label: '按需知识库简报',
    shortLabel: '知识库简报',
    description: '按需调用本地知识库检索重点资料，生成带原文出处的跨源简报'
  }
] as const;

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
  preset: HandoffPresetId;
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
    '请在我的 C-Zero LifeOS 工作台中按「统一插件规范（Plugin v2）」创建并开启一个新板块插件（落盘于 `my-space/plugins/<id>/plugin.json`）。',
    draft?.trim()
      ? `我的需求是「${draft.trim()}」。`
      : '如果我还没说明需求，请先问我想建什么板块、想记录或查看什么（或是否需要接入某个本地/远程外部系统 URL）。主题明确后直接创建。',
    '1. 通过 `czero-workbench` MCP 调用 `workbench_get_context({ includeCards: false })` 和 `workbench_list_catalog({ section: "all" })`，检查已有板块插件、8 种标准卡片模具和 `moduleDesignSpec`。不要覆盖已有板块或数据。',
    '2. 若是日常记录/管理板块，按需求组合 2–4 张互补卡片，用 `homeFeatured: true` 选出 1–2 张放在首页；若需接入外部 Web 系统或数据推送，同时配置 `slots.workspace`（`kind: "remote-url"`, `url`, `healthUrl`, `useProxy`）与 `slots.kb`。按 `moduleDesignSpec.iconSystem` 选择矢量图标 ID，严禁使用原始 Emoji。按模具填写 `initialData`，未提供的个人记录留空。',
    '3. 用 `workbench_create_custom_pack` 创建统一插件板块，设置 `enableImmediately: true` 和 `autoPlaceOnBento: true`。若校验失败，按反馈修正后重试。',
    '4. 若未接入 MCP，请在本机工作台项目中遵循 AGENTS.md 与 docs/PLUGIN-SPEC.md，通过运行中的本地工作台 `POST /api/plugins`（或兼容接口 `POST /api/custom-packs`）创建。无法定位工作台时先问我。',
    '不要修改 core/，不要访问密钥或无关文件。完成后核对板块插件和首页卡片是否可用，告诉我从哪里开始使用（若需外部推送数据，提醒我在「插件管理 → 数据推送与 Token」中生成专属 Token）。'
  ].join('\n');
}

export interface BuildLocalKbAgentPromptOptions {
  nickname?: string;
  kbDocCount?: number;
  connectorsConfiguredCount?: number;
  enabledPackNames?: readonly string[];
}

/**
 * Browser-safe builder for copying a concise prompt that lets the user drive
 * their local C-Zero LifeOS knowledge base directly from a local AI Agent.
 */
export function buildLocalKbAgentPrompt(
  options: BuildLocalKbAgentPromptOptions = {}
): string {
  const nickname = options.nickname?.trim();
  const statsParts: string[] = [];
  if (typeof options.connectorsConfiguredCount === 'number') {
    statsParts.push(`已接入 ${options.connectorsConfiguredCount} 个数据源`);
  }
  if (typeof options.kbDocCount === 'number') {
    statsParts.push(`已索引 ${options.kbDocCount} 篇本地文档`);
  }
  const packsLine =
    options.enabledPackNames && options.enabledPackNames.length > 0
      ? `已开启板块：${options.enabledPackNames.slice(0, 10).join('、')}`
      : null;

  return [
    `请通过已挂载的 **\`czero-workbench\` MCP Server** 接入并驱动我的 C-Zero LifeOS 本地知识库${nickname ? `（用户：${nickname}）` : ''}。`,
    statsParts.length > 0 || packsLine
      ? `> ${[statsParts.join(' · '), packsLine].filter(Boolean).join(' ｜ ')}`
      : null,
    '### 你可以直接帮我做这些事',
    '1. 先调用 `workbench_get_context({ includeCards: false })` 了解工作台概况、知识库统计与数据源状态。',
    '2. **按需检索知识库**：用 `kb_search` 查询我的本地笔记、文档、邮件与对话记录；核对原文时再调用 `kb_get_doc({ docId, chunkRange })` 局部读取，并在结论句末标注 `[doc:<docId>]`。',
    '3. **管理数据源与待办**：可用 `connector_status` / `connector_sync` 检查或同步已配置的数据源；如需落盘，通过 `workbench_upsert_data` 更新卡片或追加待办（所有改动会实时热更新到工作台）。',
    '### 安全边界',
    '- 严禁读取、列出或探测 `my-space/.vault/`（本地加密密钥库）与 `my-space/.secrets/`。',
    '- 未经我明确指令，不要扫描无关本地文件或整库倾倒原文。',
    '',
    '现在请先用一句话确认已连接知识库，并等我提出具体查询或整理需求。'
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}

export function buildExternalAgentHandoffPrompt(
  options: BuildExternalAgentHandoffOptions
): string {
  const clientName = options.targetClientName?.trim() || 'WorkBuddy';
  const draft = options.draftText?.trim() ?? '';
  const nickname = options.nickname?.trim();
  const packsLine =
    options.enabledPackNames && options.enabledPackNames.length > 0
      ? `当前已开启板块：${options.enabledPackNames.slice(0, 10).join('、')}`
      : null;

  const intro = `你好 ${clientName}，请通过已挂载的 **\`czero-workbench\` MCP Server** 接力操作我的 C-Zero LifeOS 个人工作台${nickname ? `（用户：${nickname}）` : ''}。`;

  let taskSection: string;
  switch (options.preset) {
    case 'new-module':
      taskSection = buildPackCreationPrompt(draft);
      break;

    case 'manage-todos':
      taskSection = [
        '### 本次接力任务：整理与操作工作台待办及板块卡片',
        draft
          ? `具体需求：${draft}`
          : '请帮我梳理今天的待办优先级，并按我的指令勾选已完成项、补充新待办或更新相关板块卡片。',
        '执行要求：',
        '1. 先调用 `workbench_get_context({ includeCards: true })` 获取真实的 `packId`、`cardId` 与 `itemId`，不要凭空猜测 ID。',
        '2. 使用 `workbench_upsert_data`（`toggle` 勾选、`append` 新增、`merge`/`replace` 更新）或 `workbench_manage_layout` 完成修改。'
      ].join('\n');
      break;

    case 'kb-briefing':
      taskSection = [
        '### 本次接力任务：按需检索本地知识库并生成简报',
        draft
          ? `聚焦主题：${draft}`
          : '请结合我最近同步的本地笔记、邮件与文档，提炼最值得跟进的 3 项要事与关键洞察。',
        '执行要求：',
        '1. 先调用 `workbench_get_context({ includeCards: false })` 了解关注重点与知识库统计。',
        '2. **按需**调用 `kb_search` 检索相关线索，需要核对原文时再调用 `kb_get_doc({ docId, chunkRange })` 局部读取，并在结论句末标注 `[doc:<docId>]`。',
        '3. 如我确认落盘，可调用 `workbench_upsert_data` 将摘要写入 `core-inbox/quick-inbox`、将跟进项追加到 `core-focus/today-top3`，或写入其他已启用的板块卡片。'
      ].join('\n');
      break;

    case 'continue':
    default:
      taskSection = [
        '### 本次接力任务：继续推进当前工作台指令',
        draft
          ? `我的当前指令：\n${draft}`
          : '请先调用 `workbench_get_context({ includeCards: true })` 了解我的工作台现状，再接着完成当前任务。',
        '可用 MCP 工具：`workbench_get_context`、`workbench_upsert_data`、`workbench_manage_layout`、`workbench_list_catalog`、`workbench_create_custom_pack`、`kb_search`、`kb_get_doc`。'
      ].join('\n');
      break;
  }

  const recentBlock =
    options.preset === 'continue' ? formatRecentTurnsBlock(options.recentTurns) : null;
  const docRefsBlock = formatAttachedDocPointers(options.attachedDocRefs);

  const guardrails = [
    '### 安全边界与实时联动说明',
    '- **严格按需读取知识库**：仅在任务需要个人笔记/文档时调用 `kb_search` / `kb_get_doc`（优先指定 `chunkRange`），不要主动扫描无关本地文件。',
    '- **绝对物理隔离红线**：严禁通过任何工具尝试读取、列出或探测 `my-space/.vault/`（本地加密密钥库）与 `my-space/.secrets/`。',
    '- **实时热更新**：你通过 `czero-workbench` MCP 完成的所有写入都会自动实时热更新到我的 C-Zero LifeOS 工作台界面，无需手动刷新。'
  ].join('\n');

  return [
    intro,
    packsLine ? `> ${packsLine}` : null,
    taskSection,
    recentBlock,
    docRefsBlock,
    guardrails
  ]
    .filter((block): block is string => Boolean(block && block.trim().length > 0))
    .join('\n\n');
}
