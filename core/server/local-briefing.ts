import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import type { ConnectorManager, ConnectorSummary } from '../connectors/index.js';
import type { KnowledgeBase, StoredDocument } from '../kb/index.js';
import {
  type ChecklistPayload,
  ChecklistPayloadSchema,
  type MarkdownNotePayload,
  type MetricTrendPayload,
  type PackCardDef,
  parseMarkdownNoteFile,
  resolvePackManifest,
  resolveSafeChild,
  withSpaceLock,
  writeCardDataFile
} from '../schema/index.js';

type ChecklistItem = ChecklistPayload['groups'][number]['items'][number];

export interface LocalBriefingParams {
  repoRoot: string;
  spaceDir: string;
  kb: KnowledgeBase;
  connectorManager: ConnectorManager;
  now?: Date;
}

export interface KbPulsePoint {
  date: string;
  value: number;
  note?: string;
}

export interface SpaceBriefingCounts {
  docCount: number;
  todoCount: number;
  pendingTodoCount: number;
  doneTodoCount: number;
  noteCount: number;
  inboxLineCount: number;
  triageCount: number;
  connectorCount: number;
  enabledConnectorCount: number;
}

export interface LocalBriefingResult extends SpaceBriefingCounts {
  engine: 'local';
  generatedAt: string;
  summary: string;
  recent48hDocCount: number;
  pulsePoints: KbPulsePoint[];
}

export function formatLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatMonthDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}-${day}`;
}

function formatLocalDateTime(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${formatLocalDateKey(date)} ${hh}:${mm}`;
}

function toLocalDateKeyFromIso(iso: string | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return formatLocalDateKey(new Date(ms));
}

async function readChecklistItemsSafe(
  spaceDir: string,
  packId: string,
  fileName: string
): Promise<ChecklistItem[]> {
  const filePath = resolveSafeChild(spaceDir, 'data', packId, fileName);
  if (!fsSync.existsSync(filePath)) {
    return [];
  }
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = ChecklistPayloadSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return [];
    return parsed.data.groups.flatMap((g) => g.items);
  } catch {
    return [];
  }
}

async function readInboxLinesSafe(spaceDir: string): Promise<string[]> {
  const filePath = resolveSafeChild(spaceDir, 'data', 'core-inbox', 'quick-inbox.md');
  if (!fsSync.existsSync(filePath)) {
    return [];
  }
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const note = parseMarkdownNoteFile(raw);
    const trimmed = note.content.trim();
    if (!trimmed) return [];

    return trimmed
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !/^#{1,6}\s/.test(line) && !/^---+$/.test(line))
      .map((line) => line.replace(/^[-*+]\s+/, '').replace(/^\d+\.\s+/, '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function loadAllKbDocumentsSafe(kb: KnowledgeBase, maxDocs = 1000): Promise<StoredDocument[]> {
  if (!fsSync.existsSync(kb.dbPath)) {
    return [];
  }
  const pageSize = 200;
  const all: StoredDocument[] = [];
  for (let offset = 0; offset < maxDocs; offset += pageSize) {
    const batch = await kb.listRecentDocuments({ limit: pageSize, offset });
    all.push(...batch);
    if (batch.length < pageSize) {
      break;
    }
  }
  return all;
}

export async function computeReal7DayKbPulse(
  kb: KnowledgeBase,
  now: Date = new Date(),
  preloadedDocs?: StoredDocument[]
): Promise<KbPulsePoint[]> {
  const days: Array<{ key: string; label: string }> = [];
  const counts = new Map<string, number>();

  for (let offset = 6; offset >= 0; offset -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const key = formatLocalDateKey(d);
    days.push({ key, label: formatMonthDay(d) });
    counts.set(key, 0);
  }

  const docs = preloadedDocs ?? (await loadAllKbDocumentsSafe(kb));
  for (const doc of docs) {
    const dayKey =
      toLocalDateKeyFromIso(doc.syncedAt) ?? toLocalDateKeyFromIso(doc.occurredAt);
    if (dayKey && counts.has(dayKey)) {
      counts.set(dayKey, (counts.get(dayKey) ?? 0) + 1);
    }
  }

  return days.map(({ key, label }) => {
    const value = counts.get(key) ?? 0;
    return value > 0 ? { date: label, value, note: `新增 ${value} 篇` } : { date: label, value };
  });
}

async function resolveJarvisCards(repoRoot: string, spaceDir: string): Promise<{
  briefingCard: PackCardDef;
  kbPulseCard: PackCardDef;
}> {
  const lookup = await resolvePackManifest(repoRoot, spaceDir, 'core-jarvis');
  const briefingCard = lookup?.manifest.cards.find((c) => c.id === 'daily-briefing') ?? {
    id: 'daily-briefing',
    title: '今日跨源晨报',
    mold: 'markdown-note' as const,
    dataFile: 'daily-briefing.md',
    defaultSize: '2x2' as const,
    homeFeatured: true
  };
  const kbPulseCard = lookup?.manifest.cards.find((c) => c.id === 'kb-pulse') ?? {
    id: 'kb-pulse',
    title: '知识库入库脉搏',
    mold: 'metric-trend' as const,
    dataFile: 'kb-pulse.json',
    defaultSize: '2x1' as const,
    homeFeatured: false
  };
  return { briefingCard, kbPulseCard };
}

export async function writeReal7DayKbPulse(
  repoRoot: string,
  spaceDir: string,
  kb: KnowledgeBase,
  now: Date = new Date(),
  preloadedDocs?: StoredDocument[]
): Promise<KbPulsePoint[]> {
  const pulsePoints = await computeReal7DayKbPulse(kb, now, preloadedDocs);
  const { kbPulseCard } = await resolveJarvisCards(repoRoot, spaceDir);
  const pulsePayload: MetricTrendPayload = {
    title: kbPulseCard.title,
    metricName: '每日新增文档',
    unit: '篇',
    chartType: 'bar',
    points: pulsePoints
  };
  await withSpaceLock(spaceDir, async () => {
    const pulsePath = resolveSafeChild(spaceDir, 'data', 'core-jarvis', kbPulseCard.dataFile);
    await writeCardDataFile(pulsePath, kbPulseCard, pulsePayload);
  });
  return pulsePoints;
}

export async function collectSpaceBriefingCounts(
  spaceDir: string,
  kb: KnowledgeBase,
  connectorManager: ConnectorManager
): Promise<SpaceBriefingCounts> {
  const [todoItems, inboxLines, triageItems, connectors] = await Promise.all([
    readChecklistItemsSafe(spaceDir, 'core-focus', 'today-top3.json'),
    readInboxLinesSafe(spaceDir),
    readChecklistItemsSafe(spaceDir, 'core-inbox', 'pending-triage.json'),
    connectorManager.listConnectors()
  ]);

  let docCount = 0;
  if (fsSync.existsSync(kb.dbPath)) {
    const stats = await kb.getStats();
    docCount = stats.totalDocuments;
  }

  const pendingTodoCount = todoItems.filter((item) => !item.checked).length;
  const doneTodoCount = todoItems.filter((item) => item.checked).length;
  const pendingTriageCount = triageItems.filter((item) => !item.checked).length;
  const configuredConnectors = connectors.filter((c) => c.configured);
  const enabledConnectors = connectors.filter((c) => c.enabled);

  return {
    docCount,
    todoCount: todoItems.length,
    pendingTodoCount,
    doneTodoCount,
    noteCount: inboxLines.length + pendingTriageCount,
    inboxLineCount: inboxLines.length,
    triageCount: pendingTriageCount,
    connectorCount: configuredConnectors.length,
    enabledConnectorCount: enabledConnectors.length
  };
}

function buildConnectorLabelMap(connectors: readonly ConnectorSummary[]): Map<string, string> {
  return new Map(connectors.map((c) => [c.id, c.manifest.name]));
}

/**
 * Generates a zero-token local morning briefing from real `my-space` state:
 * - pending/done todos in `core-focus/today-top3.json`
 * - notes in `core-inbox/quick-inbox.md` & `core-inbox/pending-triage.json`
 * - configured connector status
 * - recent 48h KB docs & real 7-day KB daily ingest counts
 *
 * Writes `core-jarvis/daily-briefing.md` and `core-jarvis/kb-pulse.json`.
 * NEVER overwrites user's manual items in `core-jarvis/cross-source-actions.json`.
 */
export async function generateLocalBriefing(
  params: LocalBriefingParams
): Promise<LocalBriefingResult> {
  const { repoRoot, spaceDir, kb, connectorManager } = params;
  const now = params.now ?? new Date();
  const generatedAt = now.toISOString();
  const cutoff48hMs = now.getTime() - 48 * 3600_000;

  const [todoItems, inboxLines, triageItems, connectors, allDocs] = await Promise.all([
    readChecklistItemsSafe(spaceDir, 'core-focus', 'today-top3.json'),
    readInboxLinesSafe(spaceDir),
    readChecklistItemsSafe(spaceDir, 'core-inbox', 'pending-triage.json'),
    connectorManager.listConnectors(),
    loadAllKbDocumentsSafe(kb)
  ]);

  let docCount = allDocs.length;
  if (fsSync.existsSync(kb.dbPath)) {
    const stats = await kb.getStats();
    docCount = stats.totalDocuments;
  }

  const pendingTodos = todoItems.filter((item) => !item.checked);
  const doneTodos = todoItems.filter((item) => item.checked);
  const pendingTriage = triageItems.filter((item) => !item.checked);

  const configuredConnectors = connectors.filter((c) => c.configured);
  const enabledConnectors = connectors.filter((c) => c.enabled);
  const errorConnectors = configuredConnectors.filter((c) => c.status === 'error');
  const connectorNameMap = buildConnectorLabelMap(connectors);

  const recent48hDocs = allDocs.filter((doc) => {
    const occurredMs = Date.parse(doc.occurredAt);
    const syncedMs = Date.parse(doc.syncedAt);
    const latestMs = Math.max(
      Number.isFinite(occurredMs) ? occurredMs : 0,
      Number.isFinite(syncedMs) ? syncedMs : 0
    );
    return latestMs >= cutoff48hMs;
  });

  const pulsePoints = await computeReal7DayKbPulse(kb, now, allDocs);
  const todoCount = todoItems.length;
  const pendingTodoCount = pendingTodos.length;
  const doneTodoCount = doneTodos.length;
  const noteCount = inboxLines.length + pendingTriage.length;
  const connectorCount = configuredConnectors.length;
  const enabledConnectorCount = enabledConnectors.length;

  const sections: string[] = [];

  sections.push(
    `## 今日概览（${formatLocalDateTime(now)} · 本地零额度生成）`,
    `- **今日待办**：待完成 ${pendingTodoCount} 项，已完成 ${doneTodoCount} 项（共 ${todoCount} 项）`,
    `- **灵感与整理**：速记 ${inboxLines.length} 条，待归档 ${pendingTriage.length} 项`,
    `- **数据源与知识库**：已配置 ${connectorCount} 个数据源（启用 ${enabledConnectorCount} 个），知识库共 ${docCount} 篇文档（近 48 小时 ${recent48hDocs.length} 篇）`
  );

  if (errorConnectors.length > 0) {
    sections.push(
      `- **数据源异常提醒**：${errorConnectors
        .map((c) => `${c.manifest.name}${c.lastError ? `（${c.lastError.slice(0, 60)}）` : ''}`)
        .join('、')}，请前往左侧「数据源」排查。`
    );
  }

  sections.push('', '## 今日待办焦点');
  if (pendingTodos.length > 0) {
    const sorted = [...pendingTodos].sort((a, b) => {
      const rank = { high: 0, normal: 1, low: 2 };
      return rank[a.priority] - rank[b.priority];
    });
    for (const item of sorted.slice(0, 6)) {
      const badges: string[] = [];
      if (item.priority === 'high') badges.push('高优先');
      if (item.due) badges.push(item.due);
      if (item.meta) badges.push(item.meta);
      const suffix = badges.length > 0 ? `（${badges.join(' · ')}）` : '';
      sections.push(`- ${item.text}${suffix}`);
    }
    if (sorted.length > 6) {
      sections.push(`- 另有 ${sorted.length - 6} 项待办，可在「今日三件要事」中查看全部。`);
    }
  } else if (doneTodos.length > 0) {
    sections.push(`- 今日清单中的 ${doneTodos.length} 项待办已全部完成，可以按需补充下一阶段事项。`);
  } else {
    sections.push('- 今日清单暂无待办，可直接在「今日三件要事」卡片中输入并添加第一件事。');
  }

  sections.push('', '## 灵感速记与待归档');
  if (inboxLines.length > 0 || pendingTriage.length > 0) {
    for (const line of inboxLines.slice(0, 4)) {
      sections.push(`- **灵感**：${line.slice(0, 120)}`);
    }
    for (const item of pendingTriage.slice(0, 4)) {
      sections.push(`- **待归档**：${item.text}`);
    }
  } else {
    sections.push('- 灵感收件箱目前为空，随时在「灵感速记收件箱」记下一行想法或备忘。');
  }

  sections.push('', '## 跨源知识库动态（近 48 小时）');
  if (recent48hDocs.length > 0) {
    for (const doc of recent48hDocs.slice(0, 6)) {
      const sourceName = connectorNameMap.get(doc.connectorId) ?? doc.connectorId;
      const dateStr = toLocalDateKeyFromIso(doc.occurredAt) ?? doc.occurredAt.slice(0, 10);
      sections.push(`- **[${sourceName}]** ${doc.title}（${dateStr}）[doc:${doc.id}]`);
    }
  } else if (docCount > 0) {
    sections.push(
      `- 知识库当前已有 ${docCount} 篇历史文档，近 48 小时暂无新增；可在左侧「数据源」点击同步获取最新内容。`
    );
  } else if (connectorCount > 0) {
    sections.push(
      `- 已配置 ${connectorCount} 个数据源但尚未入库文档，请打开左侧「数据源」执行一次同步。`
    );
  } else {
    sections.push(
      '- 尚未接入外部数据源。打开左侧「数据源」即可连接本地笔记文件夹、邮箱或直接导入文档，同步后会自动在此汇总。'
    );
  }

  sections.push('', '## 下一步建议');
  if (connectorCount === 0) {
    sections.push(
      '- 打开左侧 **「数据源」**，先接入一个本地文档文件夹或导入几篇常用笔记，即可开启本地知识库检索与跨源晨报。'
    );
  } else if (docCount === 0) {
    sections.push('- 前往左侧 **「数据源」** 对已配置的连接器点击「立即同步」，将内容沉淀到本地知识库。');
  } else {
    sections.push('- 前往左侧 **「知识库」** 检索近期资料，或点开重点文档带入对话继续深挖。');
  }
  if (pendingTodoCount === 0) {
    sections.push('- 在首页「今日三件要事」写下今天最想推进的 1～3 件事，先完成最容易见效的一项。');
  } else {
    sections.push(`- 先专注推进「今日三件要事」中最关键的 1 项待办（当前剩余 ${pendingTodoCount} 项）。`);
  }

  const { briefingCard, kbPulseCard } = await resolveJarvisCards(repoRoot, spaceDir);
  const briefingPayload: MarkdownNotePayload = {
    title: briefingCard.title,
    content: sections.join('\n'),
    tags: ['本地晨报', '零额度汇总'],
    mood: docCount > 0 ? '跨源同步中' : '轻装起步',
    pinnedQuote:
      docCount > 0
        ? `已汇总 ${todoCount} 项待办、${noteCount} 条灵感与 ${docCount} 篇知识库文档。`
        : '先落手头待办与灵感，接入左侧「数据源」后自动升级为跨源晨报。',
    updatedAt: generatedAt
  };

  const pulsePayload: MetricTrendPayload = {
    title: kbPulseCard.title,
    metricName: '每日新增文档',
    unit: '篇',
    chartType: 'bar',
    points: pulsePoints
  };

  await withSpaceLock(spaceDir, async () => {
    const briefingPath = resolveSafeChild(
      spaceDir,
      'data',
      'core-jarvis',
      briefingCard.dataFile
    );
    const pulsePath = resolveSafeChild(spaceDir, 'data', 'core-jarvis', kbPulseCard.dataFile);
    await writeCardDataFile(briefingPath, briefingCard, briefingPayload);
    await writeCardDataFile(pulsePath, kbPulseCard, pulsePayload);
  });

  const summary =
    docCount > 0
      ? `已生成本地晨报（0 额度）：汇总 ${pendingTodoCount}/${todoCount} 项待办、${noteCount} 条灵感、${connectorCount} 个数据源与 ${docCount} 篇知识库文档。`
      : `已生成本地晨报（0 额度）：汇总 ${pendingTodoCount}/${todoCount} 项待办与 ${noteCount} 条灵感；可在左侧「数据源」接入资料以开启跨源摘要。`;

  return {
    engine: 'local',
    generatedAt,
    summary,
    docCount,
    recent48hDocCount: recent48hDocs.length,
    todoCount,
    pendingTodoCount,
    doneTodoCount,
    noteCount,
    inboxLineCount: inboxLines.length,
    triageCount: pendingTriage.length,
    connectorCount,
    enabledConnectorCount,
    pulsePoints
  };
}
