import type { MoldId } from '../schema/molds.js';
import type {
  PackAiWritePrompt,
  PackCardDef,
  PackQuickPrompt
} from '../schema/pack.js';
import type { ResolvedPlugin } from '../schema/plugin.js';
import type { ResolvedPack } from '../schema/workbench.js';

/**
 * Browser- & Node-safe resolver for plugin AI write prompts and Jarvis quick triggers.
 *
 * Precedence:
 * 1. Explicit `slots.aiWritePrompts` / `slots.quickPrompts` authored in `plugin.json`.
 * 2. Automatic zero-boilerplate synthesis derived from the plugin's cards (8 standard molds)
 *    or external workspace (`remote-url` / `local-bundle`), so EVERY plugin works out of the box.
 */

export interface PluginPromptSourceInput {
  plugin?: ResolvedPlugin | null;
  pack?: ResolvedPack | null;
}

interface ResolvedPromptSubject {
  id: string;
  name: string;
  description: string;
  workspaceKind: 'molds' | 'builtin' | 'local-bundle' | 'remote-url';
  cards: ReadonlyArray<Pick<PackCardDef, 'id' | 'title' | 'mold' | 'dataFile'>>;
  declaredQuickPrompts: readonly PackQuickPrompt[];
  declaredAiWritePrompts: readonly PackAiWritePrompt[];
}

function resolvePromptSubject(input: PluginPromptSourceInput): ResolvedPromptSubject | null {
  const { plugin, pack } = input;
  if (!plugin && !pack) return null;

  const id = pack?.manifest.id ?? plugin?.id ?? '';
  if (!id) return null;

  const name =
    pack?.customTitle?.trim() ||
    pack?.manifest.name ||
    plugin?.manifest.name ||
    id;
  const description =
    pack?.manifest.description || plugin?.manifest.description || '';
  const workspaceKind =
    plugin?.effectiveWorkspace?.kind ??
    plugin?.manifest.slots.workspace?.kind ??
    'molds';

  const cards =
    pack?.manifest.cards?.length
      ? pack.manifest.cards
      : plugin?.manifest.slots.bentoCards ?? [];

  const declaredQuickPrompts =
    pack?.manifest.quickPrompts && pack.manifest.quickPrompts.length > 0
      ? pack.manifest.quickPrompts
      : plugin?.manifest.slots.quickPrompts ?? [];

  const declaredAiWritePrompts =
    pack?.manifest.aiWritePrompts && pack.manifest.aiWritePrompts.length > 0
      ? pack.manifest.aiWritePrompts
      : plugin?.manifest.slots.aiWritePrompts ?? [];

  return {
    id,
    name,
    description,
    workspaceKind,
    cards,
    declaredQuickPrompts,
    declaredAiWritePrompts
  };
}

function describeMoldWriteContract(
  packId: string,
  card: Pick<PackCardDef, 'id' | 'title' | 'mold' | 'dataFile'>
): string {
  const filePath = `my-space/data/${packId}/${card.dataFile}`;
  const moldGuidance: Record<
    MoldId,
    { operation: string; payloadHint: string }
  > = {
    'checklist-card': {
      operation: 'append（勾选已有项用 toggle）',
      payloadHint:
        '`payload: { groupId?: "<分组id>", items: [{ id: "<safe-id>", text: "事项内容", checked: false, priority: "normal", meta?: "备注/时间", due?: "截止提示" }] }`'
    },
    'heatmap-streak': {
      operation: 'append',
      payloadHint:
        '`payload: { entries: [{ date: "YYYY-MM-DD", count: 1, level: 3, note?: "打卡备注" }] }`（level 取 0–4）'
    },
    'progress-ring': {
      operation: 'merge（不支持 append）',
      payloadHint:
        '`payload: { current: 数值, target?: 目标值, caption?: "最新进展说明" }`'
    },
    'recipe-steps': {
      operation: 'replace 或 merge（不支持 append）',
      payloadHint:
        '`payload: { title, prepTimeMinutes, tags: [...], ingredients: [{ name, amount, inStock }], steps: [{ stepNumber, title?, instruction, durationMinutes? }], tips? }`'
    },
    'metric-trend': {
      operation: 'append',
      payloadHint:
        '`payload: { points: [{ date: "MM-DD 或 YYYY-MM-DD", value: 数值, note?: "说明" }] }`'
    },
    'gallery-shelf': {
      operation: 'append',
      payloadHint:
        '`payload: { items: [{ id: "<safe-id>", title: "标题", subtitle?: "一句话摘要", status: "分类/状态", comment?: "详细说明", tags: ["标签"], url?: "https://..." }] }`'
    },
    'countdown-alert': {
      operation: 'append',
      payloadHint:
        '`payload: { events: [{ id: "<safe-id>", label: "事项名称", targetDate: "YYYY-MM-DD", cycleDays?: 30, severity: "info" | "warning" | "urgent", category?: "分类", note?: "说明" }] }`'
    },
    'markdown-note': {
      operation: 'append（整篇整理用 replace/merge）',
      payloadHint:
        '`payload: { content: "要追加的 Markdown 内容", tags?: ["标签"], mood?: "状态", pinnedQuote?: "置顶金句" }`'
    }
  };

  const info = moldGuidance[card.mold];
  return [
    `- 卡片「${card.title}」（\`cardId: "${card.id}"\`｜模具 \`${card.mold}\`｜文件 \`${filePath}\`）`,
    `  - 推荐 \`operation\`：${info.operation}`,
    `  - 写入结构：${info.payloadHint}`
  ].join('\n');
}

export function buildDefaultQuickPrompts(
  input: PluginPromptSourceInput
): PackQuickPrompt[] {
  const subject = resolvePromptSubject(input);
  if (!subject) return [];
  return [
    {
      id: 'quick-record',
      label: `往「${subject.name}」记一条`,
      description: `口述或发一句内容，让贾维斯整理后直接写入`,
      prompt: `帮我往「${subject.name}」里新记一条内容，我告诉你具体信息，你整理清楚后帮我保存进去。`
    },
    {
      id: 'quick-review',
      label: `梳理「${subject.name}」重点`,
      description: `盘点当前记录并给出下一步建议`,
      prompt: `帮我看看「${subject.name}」里目前已经记录的内容，总结一下重点并给我 2–3 条实用建议。`
    }
  ];
}

export function buildDefaultAiWritePrompts(
  input: PluginPromptSourceInput
): PackAiWritePrompt[] {
  const subject = resolvePromptSubject(input);
  if (!subject) return [];

  if (subject.cards.length === 0) {
    return [
      {
        id: 'ai-write-ingest',
        label: '快速写入与归档内容',
        badge: '快速写入',
        description: `复制给外部 AI Agent，把整理好的内容写入「${subject.name}」或同步到知识库`,
        prompt: [
          `你现在是我的「C-Zero ${subject.name} 写入助手」。请帮我把我发给你的内容结构化整理后写入工作台板块「${subject.name}」（\`${subject.id}\`）。`,
          '',
          '【固定写入规则】',
          `1. 先调用 \`workbench_get_context({ includeCards: true, packIds: ["${subject.id}"] })\` 核对当前插件状态与可用卡片。`,
          `2. 若该插件通过外部服务推送数据，请遵循 \`POST /api/plugins/${subject.id}/ingest\` 契约（不索要或输出 Token 明文）；若有对应卡片，优先使用 \`workbench_upsert_data\` 写入。`,
          '3. 如果我尚未提供具体内容，先简短回复「请发给我要录入的内容，我来整理并写入」。',
          '4. 写入完成后，用 2–3 行简洁中文回报本次写入摘要。',
          '',
          '---',
          '我要录入的内容如下：'
        ].join('\n')
      }
    ];
  }

  const cardContracts = subject.cards
    .slice(0, 4)
    .map((card) => describeMoldWriteContract(subject.id, card))
    .join('\n');

  const primaryCard = subject.cards[0];

  return [
    {
      id: 'ai-quick-write',
      label: `快速写入到「${subject.name}」`,
      badge: '快速写入',
      description: `复制给外部 AI Agent，口述或粘贴原文即可按标准结构写入`,
      prompt: [
        `你现在是我的「C-Zero ${subject.name} 快速写入助手」。我将通过口述、随手打字或粘贴资料的方式提供内容，请你清洗整理后写入工作台。`,
        '',
        '【执行流程】',
        `1. 如果下方还没附带具体内容，请先简短回复「请说或粘贴内容，我整理后写入「${subject.name}」」。`,
        `2. 先调用 \`workbench_get_context({ includeCards: true, packIds: ["${subject.id}"] })\` 核对现有内容，避免重复写入或覆盖旧记录。`,
        '3. 严禁编造我没有提到的事实、日期或数字；所有新增 `id` 必须使用小写字母/数字/短横线（`^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$`）。',
        '4. 写入完成后，用 2–3 行简短中文回报已写入的条目和归属卡片（工作台会自动实时热更新）。',
        '',
        '【固定写入规则（MCP 优先）】',
        `- 目标工具：\`workbench_upsert_data\`（固定 \`packId: "${subject.id}"\`；默认主卡 \`cardId: "${primaryCard.id}"\`）`,
        cardContracts,
        '',
        '---',
        `我要写入「${subject.name}」的内容如下：`
      ].join('\n')
    },
    {
      id: 'ai-organize-update',
      label: `整理与更新「${subject.name}」`,
      badge: '盘点整理',
      description: `让 AI 读取现有记录，完成去重、归类、状态更新或总结`,
      prompt: [
        `请你帮我盘点并整理 C-Zero 工作台里的「${subject.name}」（\`packId: "${subject.id}"\`）。`,
        '',
        '【执行步骤】',
        `1. 先调用 \`workbench_get_context({ includeCards: true, packIds: ["${subject.id}"] })\` 读取当前全部卡片数据。`,
        '2. 根据我接下来的说明帮我查重、补全分类/标签、调整状态或合并重复项；若涉及批量覆盖或删除，先列出修改清单等我确认后再调用 `workbench_upsert_data` 落盘。',
        '3. 严禁丢失我已有的重要历史记录。',
        '',
        '我的整理需求是（留空则先做一次整体盘点并给出优化建议）：'
      ].join('\n')
    }
  ];
}

export function resolvePluginQuickPrompts(
  input: PluginPromptSourceInput
): PackQuickPrompt[] {
  const subject = resolvePromptSubject(input);
  if (!subject) return [];
  if (subject.declaredQuickPrompts.length > 0) {
    return [...subject.declaredQuickPrompts];
  }
  return buildDefaultQuickPrompts(input);
}

export function resolvePluginAiWritePrompts(
  input: PluginPromptSourceInput
): PackAiWritePrompt[] {
  const subject = resolvePromptSubject(input);
  if (!subject) return [];
  if (subject.declaredAiWritePrompts.length > 0) {
    return [...subject.declaredAiWritePrompts];
  }
  return buildDefaultAiWritePrompts(input);
}
