import type { MoldId } from '../schema/molds.js';
import type {
  PackAiWritePrompt,
  PackCardDef,
  PackQuickPrompt
} from '../schema/pack.js';
import {
  CORE_LEDGER_PLUGIN_ID,
  CORE_VAULT_PLUGIN_ID,
  isEncryptedLocalPlugin,
  type ResolvedPlugin
} from '../schema/plugin.js';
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
  if (isEncryptedLocalPlugin(plugin)) return null;

  const id = pack?.manifest.id ?? plugin?.id ?? '';
  if (!id || id === CORE_VAULT_PLUGIN_ID || id === CORE_LEDGER_PLUGIN_ID) return null;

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
      id: 'jarvis-assist',
      label: `用贾维斯处理「${subject.name}」`,
      description: `记一条或多条内容，或让贾维斯梳理与更新「${subject.name}」`,
      prompt: `帮我处理「${subject.name}」的内容：无论我接下来发给你 1 条还是多条记录，或是让你帮我梳理、更新现有内容，请先结合当前记录整理清楚并按需写入。`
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
        id: 'ai-unified-write',
        label: `「${subject.name}」通用 AI 写入提示词`,
        badge: '通用',
        description: `单条速记、多条批量导入、更新整理全兼容`,
        prompt: [
          `你现在是我的「C-Zero ${subject.name} 助手」。无论我接下来发给你的是 1 件事、多件事、口述片段、批量清单，还是修改/整理已有记录的要求，都请统一按规范处理并写入工作台「${subject.name}」（\`${subject.id}\`）。`,
          '',
          '【通用兼容原则】',
          `1. 若下方尚未附带具体内容，请先简短回复「请发给我要记录、导入或整理的内容（1 条或多条都可以），我来帮你写入「${subject.name}」」。`,
          `2. 先调用 \`workbench_get_context({ includeCards: true, packIds: ["${subject.id}"] })\` 核对当前状态与已有内容，自动去重、避免误覆盖历史记录。`,
          '3. 单条与多条自动适配：识别出 1 条就写入 1 条，识别出多条或整段清单就自动拆条一次性批量写入；涉及修改/删除已有项时先核对 ID 并保留未变更内容。',
          `4. 若该插件通过外部服务推送数据，遵循 \`POST /api/plugins/${subject.id}/ingest\` 契约（不索要或输出 Token 明文）；若有对应卡片，优先使用 \`workbench_upsert_data\` 写入。`,
          '5. 严禁编造我没有提到的事实、日期或数字；完成后用 2–3 行简洁中文回报本次处理摘要。',
          '',
          '---',
          `我要在「${subject.name}」记录或处理的内容如下：`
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
      id: 'ai-unified-write',
      label: `「${subject.name}」通用 AI 写入提示词`,
      badge: '通用',
      description: `单条速记、多条批量导入、修改与整理全兼容`,
      prompt: [
        `你现在是我的「C-Zero ${subject.name} 助手」。无论我发给你的是 1 条内容、多条内容、口述记录、批量粘贴的清单，还是更新/整理已有记录的需求，都请你自动判断并统一处理到工作台「${subject.name}」。`,
        '',
        '【执行流程（单条 / 多条 / 更新整理全兼容）】',
        `1. 如果下方还没附带具体内容，请先简短回复「请说或粘贴内容（1 条或多条都可以），我整理后写入「${subject.name}」」。`,
        `2. 先调用 \`workbench_get_context({ includeCards: true, packIds: ["${subject.id}"] })\` 读取现有内容，自动查重，避免重复写入或丢失历史记录。`,
        '3. 智能适配操作：',
        '   - **新增 1 条或多条**：自动拆条清洗，单条放 1 个元素、多条放多个元素进同一数组，一次性批量追加（`append`）；',
        '   - **修改 / 状态变更 / 整理去重**：先核对真实 `id` 再按需局部更新（`toggle` / `merge` / `replace`），批量删除或整体覆写前先向我确认。',
        '4. 严禁编造我没有提到的事实、日期或数字；所有新增 `id` 必须使用小写字母/数字/短横线（`^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$`）。',
        '5. 完成后用 2–3 行简短中文回报已写入/更新的条数与要点（工作台会自动实时热更新）。',
        '',
        '【固定写入规则（MCP 优先）】',
        `- 目标工具：\`workbench_upsert_data\`（固定 \`packId: "${subject.id}"\`；默认主卡 \`cardId: "${primaryCard.id}"\`）`,
        cardContracts,
        '',
        '---',
        `我要在「${subject.name}」记录或处理的内容如下：`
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

export function resolvePrimaryPluginQuickPrompt(
  input: PluginPromptSourceInput
): PackQuickPrompt | null {
  return resolvePluginQuickPrompts(input)[0] ?? null;
}

export function resolvePrimaryPluginAiWritePrompt(
  input: PluginPromptSourceInput
): PackAiWritePrompt | null {
  return resolvePluginAiWritePrompts(input)[0] ?? null;
}
