export type MemoPromptScenarioId =
  | 'dictate-quick'
  | 'platform-import'
  | 'meeting-people'
  | 'organize-todo';

export type MemoImportPlatformId =
  | 'feishu'
  | 'apple-notes'
  | 'flomo'
  | 'notion-yuque'
  | 'wechat'
  | 'general';

export interface MemoImportPlatformOption {
  id: MemoImportPlatformId;
  label: string;
  sourceName: string;
  parseHint: string;
}

export const MEMO_IMPORT_PLATFORMS: readonly MemoImportPlatformOption[] = [
  {
    id: 'feishu',
    label: '飞书文档 / 妙记',
    sourceName: '飞书导入',
    parseHint:
      '输入通常来自飞书云文档、知识库或飞书妙记的复制文本/导出 Markdown/Word 内容；请按标题或主题拆分为独立备忘，保留关键结论、日期、链接与待跟进项。'
  },
  {
    id: 'apple-notes',
    label: '苹果备忘录',
    sourceName: '苹果备忘录',
    parseHint:
      '输入来自 macOS / iOS 苹果备忘录的粘贴内容或导出文本；请按每条备忘的首行标题和分段拆分，去除多余空行并保留原时间线索。'
  },
  {
    id: 'flomo',
    label: 'Flomo 浮墨',
    sourceName: 'Flomo 导入',
    parseHint:
      '输入来自 Flomo 导出的 HTML/文本或复制的卡片；每条闪念拆成独立备忘，将原文中的 #标签 提取到 tags 数组（去掉 # 号），自动归类为「灵感」或匹配主题。'
  },
  {
    id: 'notion-yuque',
    label: 'Notion / 语雀',
    sourceName: 'Notion/语雀导入',
    parseHint:
      '输入来自 Notion 或语雀的 Markdown/文本摘录；按一级/二级标题拆分主题，清洗冗余属性表头，保留核心正文和标签。'
  },
  {
    id: 'wechat',
    label: '微信收藏 / 摘录',
    sourceName: '微信收藏',
    parseHint:
      '输入来自微信收藏、文件传输助手或聊天摘录；剔除无关寒暄与时间戳噪音，提炼每段有效信息为清晰备忘。'
  },
  {
    id: 'general',
    label: '通用多平台',
    sourceName: '外部导入',
    parseHint:
      '输入可能来自任意笔记软件、网页复制、截图识别或口述转写；请自动判断来源平台写入 source 字段，按主题拆分清洗后逐条入库。'
  }
];

export interface MemoPromptScenario {
  id: MemoPromptScenarioId;
  shortLabel: string;
  title: string;
  summary: string;
  badge?: string;
}

export const MEMO_PROMPT_SCENARIOS: readonly MemoPromptScenario[] = [
  {
    id: 'dictate-quick',
    shortLabel: '口述速记',
    title: '口述 / 一句话快速录入备忘',
    summary: '复制给 AI 后直接语音或随手打几句话，AI 自动提炼标题、选分类并按固定规则写入备忘录。',
    badge: '最常用'
  },
  {
    id: 'platform-import',
    shortLabel: '平台备忘导入',
    title: '导入飞书 / 苹果备忘录 / Flomo 等外部备忘',
    summary: '不用折腾接口授权，把其他平台的备忘文字、导出文件或口述内容发给 AI，自动拆条去重并批量存入。',
    badge: '跨平台'
  },
  {
    id: 'meeting-people',
    shortLabel: '会议 / 人脉纪要',
    title: '把刚开完的会或刚聊完的人脉要点整理入库',
    summary: '口述沟通背景、对方喜好、核心结论与约定承诺，AI 按固定结构归档并自动查重合并旧记录。'
  },
  {
    id: 'organize-todo',
    shortLabel: '整理与提炼待办',
    title: '检索旧备忘、去重归档或拆解进今日待办',
    summary: '让 AI 盘点当前备忘录，按关键词查找记忆、清理重复项，或把未完成的跟进事项同步到「待办」。'
  }
];

function buildSchemaContractBlock(defaultSource: string, idPrefix: string): string {
  return [
    '【固定写入规则（严格遵守，确保工作台实时热更新）】',
    '- 目标工具：`workbench_upsert_data`（若当前客户端未挂载 MCP，可直接更新 `my-space/data/core-memo/memo-list.json` 的 `items` 数组，务必保留已有条目）',
    '- 固定参数：`packId: "core-memo"`、`cardId: "memo-list"`、`operation: "append"`',
    '- 写入结构：`payload: { items: [ ... ] }`，每条备忘必须符合以下字段规范：',
    '  - `id`（必填）：小写字母/数字/短横线，如 `' + idPrefix + '-20261231-01`（正则 `^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$`）',
    '  - `title`（必填）：简洁明确的标题（建议 8–32 字，最多 160 字）',
    '  - `subtitle`（可选）：一句话摘要或关键线索（最多 160 字）',
    '  - `status`（必填）：分类名称，优先从 `日常`、`人脉`、`会议`、`灵感`、`事项` 中选一个最贴切的（必要时可用 2–6 字自定义分类）',
    '  - `comment`（可选）：结构化 Markdown 正文（支持标题、列表、加粗，最多 8000 字）',
    '  - `tags`（必填数组）：1–4 个简短中文标签，如 `["跟进", "合作"]`',
    '  - `pinned`（可选布尔）：仅重要/长期置顶项设为 `true`，默认 `false`',
    '  - `archived`（可选布尔）：默认 `false`',
    `  - \`source\`（可选）：来源标识，本次请填 \`"${defaultSource}"\``,
    '  - `createdAt` / `updatedAt`（可选）：当前 ISO 时间字符串（如 `2026-12-31T11:30:00.000Z`）'
  ].join('\n');
}

export function buildMemoAgentPrompt(
  scenarioId: MemoPromptScenarioId,
  options?: {
    platformId?: MemoImportPlatformId;
    defaultCategory?: string;
  }
): string {
  const defaultCategory = options?.defaultCategory?.trim() || '日常';
  const platform =
    MEMO_IMPORT_PLATFORMS.find((p) => p.id === options?.platformId) ??
    MEMO_IMPORT_PLATFORMS[0];

  switch (scenarioId) {
    case 'dictate-quick':
      return [
        '你现在是我的「C-Zero 备忘录速记助手」。我将用口述或随手打字的方式发给你一段内容（可能包含多件事），请你帮我整理并存入工作台备忘录。',
        '',
        '【处理流程】',
        '1. 如果我还没发出具体内容，请只简短回复「请说，我来记」，等我口述或粘贴后再写入；如果下方已附带内容，立即处理。',
        `2. 将口语化内容清洗为清晰条理的标题、一句话摘要与 Markdown 正文；看不出明确分类时默认归入「${defaultCategory}」。`,
        '3. 严禁编造我没有提到的事实、时间或数字。',
        '4. 写入完成后，用 2–3 行简短回报：已保存的标题、分类、标签（如果里面有明确待办承诺，顺便问一句要不要同步加进今日待办）。',
        '',
        buildSchemaContractBlock('口述录入', 'memo'),
        '',
        '---',
        '我要记录的内容如下（可直接在此补充，或发给我后再口述）：'
      ].join('\n');

    case 'platform-import':
      return [
        `你现在是我的「C-Zero 备忘录跨平台导入助手」，本次目标来源：**${platform.label}**。`,
        '',
        '【导入前检查与处理要求】',
        '1. 先调用 `workbench_get_context({ includeCards: true, packIds: ["core-memo"] })` 查看备忘录现有条目，避免重复导入相同内容。',
        `2. ${platform.parseHint}`,
        '3. 如果原始材料包含多条独立备忘，请拆成多条对象放入 `payload.items` 一次性追加；若某条与已有备忘属于同一主题的补充更新，可复用原有 `id` 实现原地更新。',
        '4. 若我尚未粘贴内容或给出本地文件路径，请先回复「请直接粘贴内容、发送文件或口述要导入的备忘，我会按规则拆条入库」。',
        '5. 写入完成后，输出简要清单：共导入几条、跳过重复几条、每条标题与归属分类。',
        '',
        buildSchemaContractBlock(platform.sourceName, 'memo-imp'),
        '',
        '---',
        `以下是来自「${platform.label}」的原始备忘内容（或本地文件路径）：`
      ].join('\n');

    case 'meeting-people':
      return [
        '你现在是我的「C-Zero 会议与人脉备忘整理助手」。我将口述或粘贴刚结束的会议要点、客户/朋友聊天记录，请帮我按固定结构沉淀到备忘录。',
        '',
        '【整理与防重规则】',
        '1. 先调用 `workbench_get_context({ includeCards: true, packIds: ["core-memo"] })`：若备忘录里已有同一个人或同一个项目的记录，优先复用它的 `id` 追加更新最新进展，不要拆出零散重复条目。',
        '2. `status` 分类：联系人背景/喜好/往来归入 `人脉`；会议纪要/评审结论归入 `会议`。',
        '3. `comment` 正文按三段组织：`### 核心背景`、`### 关键结论 / 细节`、`### 后续约定与时间`（没有的段落可省略）。',
        '4. 若发现明确答应对方要办的事，写入备忘录后主动列出清单，询问我是否一并加入 `core-focus` 今日待办。',
        '5. 若下方尚未提供内容，先回复「请口述或粘贴刚聊完的内容，我帮你结构化整理入库」。',
        '',
        buildSchemaContractBlock('AI 整理', 'memo-note'),
        '',
        '---',
        '本次会议 / 沟通要点如下：'
      ].join('\n');

    case 'organize-todo':
      return [
        '请你帮我盘点并整理 C-Zero 工作台里的「备忘录（`core-memo` / `memo-list`）」。',
        '',
        '【执行步骤】',
        '1. 先调用 `workbench_get_context({ includeCards: true, packIds: ["core-memo", "core-focus"] })` 读取当前所有备忘录与今日待办。',
        '2. 根据我接下来的需求执行（默认先做全面体检）：',
        '   - **检索回忆**：按关键词/人物/时间帮我快速定位相关备忘并提炼重点；',
        '   - **去重与归类**：找出重复或分类混乱的条目，给出合并/补标签/归档（`archived: true`）建议，我确认后再更新；',
        '   - **提炼待办**：识别备忘录中尚未完成的行动项或承诺，列出来让我挑选同步到 `core-focus`（`today-top3`）。',
        '3. 需要批量修改/归档时，继续使用 `workbench_upsert_data` 操作 `packId: "core-memo"`、`cardId: "memo-list"`，不要丢失原有备忘内容。',
        '',
        '请先帮我看看现在备忘录里有哪些内容，或者等我告诉你我想找什么：'
      ].join('\n');
  }
}
