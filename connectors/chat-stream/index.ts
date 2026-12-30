import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { SecurityError } from '../../core/schema/paths.js';
import type {
  ConnectorAdapter,
  ConnectorSyncContext,
  ConnectorSyncOutput,
  ConnectorTestResult,
  IngestedDocument
} from '../../core/connectors/types.js';
import { parseCsvRows } from '../creator-accounts/index.js';
import { decodeBufferSmart } from '../local-docs/parsers.js';

export interface ManualChatInput {
  title?: string;
  text: string;
  participants?: string[];
  occurredAt?: string;
  tags?: string[];
  sourceLabel?: string;
}

export interface ChatMessageRecord {
  id?: string;
  chatId?: string;
  chatName?: string;
  sender: string;
  content: string;
  timestamp: string;
  tags?: string[];
}

const WebhookMessageSchema = z.object({
  id: z.string().max(160).optional(),
  chatId: z.string().max(160).optional(),
  chatName: z.string().max(160).optional(),
  sender: z.string().min(1).max(160),
  content: z.string().min(1).max(20000),
  timestamp: z.string().max(64).optional(),
  tags: z.array(z.string().max(64)).max(20).optional()
});

const WebhookPayloadSchema = z.union([
  z.object({
    chatId: z.string().max(160).optional(),
    chatName: z.string().max(160).optional(),
    title: z.string().max(240).optional(),
    source: z.string().max(80).optional(),
    tags: z.array(z.string().max(64)).max(20).optional(),
    messages: z.array(WebhookMessageSchema).min(1).max(500)
  }),
  z.object({
    id: z.string().max(160).optional(),
    chatId: z.string().max(160).optional(),
    chatName: z.string().max(160).optional(),
    title: z.string().max(240).optional(),
    sender: z.string().min(1).max(160),
    content: z.string().min(1).max(50000),
    timestamp: z.string().max(64).optional(),
    source: z.string().max(80).optional(),
    tags: z.array(z.string().max(64)).max(20).optional()
  })
]);

function normalizeTimestamp(raw: unknown, fallbackIso: string): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const normalized = raw.trim().replace(/[年/.]/g, '-').replace(/月/g, '-').replace(/日/g, '');
    const d = new Date(normalized);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return fallbackIso;
}

/**
 * Mode 1: Ingest manually pasted text or merged-forward chat snippets (合并转发).
 */
export function ingestManualChat(
  input: ManualChatInput,
  now: Date = new Date()
): IngestedDocument {
  const text = input.text.trim();
  if (!text) {
    throw new Error('对话文本内容不能为空');
  }

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const detectedParticipants = new Set<string>(input.participants ?? []);

  // Recognize common merged-forward sender formats:
  // "王总 2026-03-10 14:20" / "[2026-03-10 14:20] 王总: ..." / "王总 14:20：..." / "王总：..."
  const senderPatterns = [
    /^\[?\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\]?\s+([^:：\n]{1,24})\s*[:：]/,
    /^([^\s:：]{1,24})\s+\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s+\d{1,2}:\d{2}/,
    /^([^\s:：]{1,24})\s+\d{1,2}:\d{2}(?::\d{2})?\s*[:：]/,
    /^([\u4e00-\u9fffA-Za-z0-9_（）()-]{1,20})\s*[:：]\s+\S+/
  ];

  for (const line of lines) {
    for (const pat of senderPatterns) {
      const m = pat.exec(line);
      if (m && m[1]) {
        const candidate = m[1].trim();
        if (candidate.length >= 1 && candidate.length <= 24 && !/^https?$/i.test(candidate)) {
          detectedParticipants.add(candidate);
        }
        break;
      }
    }
  }

  const participants = Array.from(detectedParticipants);
  const occurredAt = normalizeTimestamp(input.occurredAt, now.toISOString());
  const firstMeaningfulLine = lines[0]?.slice(0, 60) ?? '个人对话摘录';
  const title = (input.title?.trim() || firstMeaningfulLine).slice(0, 240);
  const hash = crypto.createHash('sha256').update(`${title}\n${text}`).digest('hex').slice(0, 20);

  const tags = Array.from(
    new Set(['chat-stream', 'manual', ...(input.tags ?? [])].filter(Boolean))
  );

  return {
    connectorId: 'chat-stream',
    sourceType: 'chat-excerpt',
    externalId: `chat-manual:${hash}`,
    title,
    content: text,
    author: participants[0] ?? input.sourceLabel ?? '个人对话摘录',
    participants: participants.length > 0 ? participants : undefined,
    occurredAt,
    tags,
    meta: {
      ingestMethod: 'manual-paste',
      sourceLabel: input.sourceLabel ?? 'clipboard',
      lineCount: lines.length
    }
  };
}

function groupMessagesToDocuments(
  messages: ChatMessageRecord[],
  options: {
    defaultTitle: string;
    groupWindowMinutes: number;
    ingestMethod: string;
    sourceFile?: string;
    extraTags?: string[];
  }
): IngestedDocument[] {
  if (messages.length === 0) return [];

  // Group by chatName/chatId + time window
  const byChat = new Map<string, ChatMessageRecord[]>();
  for (const m of messages) {
    const key = (m.chatName || m.chatId || options.defaultTitle).trim();
    const list = byChat.get(key) ?? [];
    list.push(m);
    byChat.set(key, list);
  }

  const documents: IngestedDocument[] = [];
  const windowMs = Math.max(5, options.groupWindowMinutes) * 60_000;

  for (const [chatName, list] of byChat.entries()) {
    list.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

    const clusters: ChatMessageRecord[][] = [];
    for (const msg of list) {
      const prevCluster = clusters[clusters.length - 1];
      if (!prevCluster) {
        clusters.push([msg]);
        continue;
      }
      const prevTs = Date.parse(prevCluster[prevCluster.length - 1].timestamp);
      const curTs = Date.parse(msg.timestamp);
      if (
        Number.isFinite(prevTs) &&
        Number.isFinite(curTs) &&
        curTs - prevTs <= windowMs &&
        prevCluster.length < 80
      ) {
        prevCluster.push(msg);
      } else {
        clusters.push([msg]);
      }
    }

    for (const cluster of clusters) {
      const participants = Array.from(new Set(cluster.map((m) => m.sender).filter(Boolean)));
      const latestTs = cluster[cluster.length - 1].timestamp;
      const dateStr = latestTs.slice(0, 10);
      const formattedLines = cluster.map((m) => {
        const hhmm = m.timestamp.length >= 16 ? m.timestamp.slice(11, 16) : '';
        return `${m.sender}${hhmm ? ` ${hhmm}` : ''}：${m.content}`;
      });
      const content = formattedLines.join('\n');
      const sig = crypto
        .createHash('sha256')
        .update(`${chatName}:${cluster[0].id ?? ''}:${content}`)
        .digest('hex')
        .slice(0, 20);

      const tags = new Set<string>(['chat-stream', ...(options.extraTags ?? [])]);
      for (const m of cluster) {
        for (const t of m.tags ?? []) tags.add(t);
      }

      documents.push({
        connectorId: 'chat-stream',
        sourceType: 'chat-session',
        externalId: `chat:${sig}`,
        title: `${chatName}（${dateStr} · ${cluster.length} 条消息）`.slice(0, 260),
        content,
        author: participants[0] ?? chatName,
        participants: participants.length > 0 ? participants : undefined,
        occurredAt: latestTs,
        tags: Array.from(tags).slice(0, 24),
        meta: {
          chatName,
          messageCount: cluster.length,
          ingestMethod: options.ingestMethod,
          sourceFile: options.sourceFile
        }
      });
    }
  }

  return documents;
}

/**
 * Mode 2: Parse exported HTML / TXT / CSV / JSON / JSONL chat archive files.
 */
export function parseChatArchiveBuffer(
  filename: string,
  buffer: Buffer,
  options?: { defaultTitle?: string; groupWindowMinutes?: number; nowIso?: string }
): IngestedDocument[] {
  const ext = path.extname(filename).toLowerCase();
  const baseTitle = path.basename(filename, ext) || options?.defaultTitle || '个人对话摘录';
  const groupWindowMinutes = options?.groupWindowMinutes ?? 60;
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const text = decodeBufferSmart(buffer).trim();
  if (!text) return [];

  if (ext === '.jsonl' || ext === '.ndjson') {
    const messages: ChatMessageRecord[] = [];
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed) as Record<string, unknown>;
        const content = String(obj.content ?? obj.text ?? obj.message ?? '').trim();
        if (!content) continue;
        messages.push({
          id: typeof obj.id === 'string' ? obj.id : undefined,
          chatId: typeof obj.chatId === 'string' ? obj.chatId : undefined,
          chatName: typeof obj.chatName === 'string' ? obj.chatName : baseTitle,
          sender: String(obj.sender ?? obj.author ?? obj.from ?? '对话成员').trim(),
          content,
          timestamp: normalizeTimestamp(obj.timestamp ?? obj.occurredAt ?? obj.time, nowIso),
          tags: Array.isArray(obj.tags) ? obj.tags.map(String) : undefined
        });
      } catch {
        // Skip malformed jsonl line
      }
    }
    return groupMessagesToDocuments(messages, {
      defaultTitle: baseTitle,
      groupWindowMinutes,
      ingestMethod: 'archive-jsonl',
      sourceFile: filename,
      extraTags: ['jsonl']
    });
  }

  if (ext === '.json') {
    try {
      const parsed = JSON.parse(text) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { messages?: unknown[] }).messages)
          ? (parsed as { messages: unknown[] }).messages
          : [];
      const rootChatName =
        parsed && typeof parsed === 'object' && typeof (parsed as { chatName?: string }).chatName === 'string'
          ? (parsed as { chatName: string }).chatName
          : baseTitle;

      const messages: ChatMessageRecord[] = [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const content = String(obj.content ?? obj.text ?? obj.message ?? '').trim();
        if (!content) continue;
        messages.push({
          id: typeof obj.id === 'string' ? obj.id : undefined,
          chatId: typeof obj.chatId === 'string' ? obj.chatId : undefined,
          chatName: typeof obj.chatName === 'string' ? obj.chatName : rootChatName,
          sender: String(obj.sender ?? obj.author ?? obj.from ?? '对话成员').trim(),
          content,
          timestamp: normalizeTimestamp(obj.timestamp ?? obj.occurredAt ?? obj.time, nowIso),
          tags: Array.isArray(obj.tags) ? obj.tags.map(String) : undefined
        });
      }
      return groupMessagesToDocuments(messages, {
        defaultTitle: rootChatName,
        groupWindowMinutes,
        ingestMethod: 'archive-json',
        sourceFile: filename,
        extraTags: ['json']
      });
    } catch {
      return [];
    }
  }

  if (ext === '.csv') {
    const rows = parseCsvRows(text);
    if (rows.length < 2) return [];
    const headers = rows[0].map((h) => h.toLowerCase());
    const colSender = headers.findIndex((h) => /sender|author|from|发送|发言|昵称|联系人/.test(h));
    const colContent = headers.findIndex((h) => /content|message|text|消息|内容/.test(h));
    const colTime = headers.findIndex((h) => /time|date|timestamp|时间|日期/.test(h));
    const colChat = headers.findIndex((h) => /chat|room|group|会话|群名/.test(h));

    const messages: ChatMessageRecord[] = [];
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      const content = (colContent >= 0 ? row[colContent] : row[row.length - 1] ?? '').trim();
      if (!content) continue;
      messages.push({
        chatName: (colChat >= 0 && row[colChat]) ? row[colChat] : baseTitle,
        sender: (colSender >= 0 && row[colSender]) ? row[colSender] : '对话成员',
        content,
        timestamp: normalizeTimestamp(colTime >= 0 ? row[colTime] : undefined, nowIso)
      });
    }
    return groupMessagesToDocuments(messages, {
      defaultTitle: baseTitle,
      groupWindowMinutes,
      ingestMethod: 'archive-csv',
      sourceFile: filename,
      extraTags: ['csv']
    });
  }

  if (ext === '.html' || ext === '.htm') {
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text);
    const title = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '').trim() : baseTitle;
    const plain = text
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (!plain) return [];
    const doc = ingestManualChat(
      { title, text: plain, occurredAt: nowIso, tags: ['html-export'], sourceLabel: filename },
      new Date(nowIso)
    );
    doc.meta = { ...doc.meta, ingestMethod: 'archive-html', sourceFile: filename };
    return [doc];
  }

  // .txt or .md
  const doc = ingestManualChat(
    { title: baseTitle, text, occurredAt: nowIso, tags: ['txt-export'], sourceLabel: filename },
    new Date(nowIso)
  );
  doc.meta = { ...doc.meta, ingestMethod: 'archive-text', sourceFile: filename };
  return [doc];
}

/**
 * Mode 4: Loopback (127.0.0.1) Webhook payload normalization with strict Zod validation.
 */
export function normalizeWebhookPayload(
  rawPayload: unknown,
  options?: { defaultTitle?: string; groupWindowMinutes?: number; now?: Date }
): IngestedDocument[] {
  const parsed = WebhookPayloadSchema.parse(rawPayload);
  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  const defaultTitle = options?.defaultTitle ?? '本地 Webhook 对话流';
  const groupWindowMinutes = options?.groupWindowMinutes ?? 60;

  if ('messages' in parsed) {
    const records: ChatMessageRecord[] = parsed.messages.map((m) => ({
      id: m.id,
      chatId: m.chatId ?? parsed.chatId,
      chatName: m.chatName ?? parsed.chatName ?? parsed.title ?? defaultTitle,
      sender: m.sender,
      content: m.content,
      timestamp: normalizeTimestamp(m.timestamp, nowIso),
      tags: [...(parsed.tags ?? []), ...(m.tags ?? [])]
    }));

    return groupMessagesToDocuments(records, {
      defaultTitle: parsed.title ?? parsed.chatName ?? defaultTitle,
      groupWindowMinutes,
      ingestMethod: 'loopback-webhook',
      extraTags: ['webhook', ...(parsed.source ? [parsed.source] : [])]
    });
  }

  const record: ChatMessageRecord = {
    id: parsed.id,
    chatId: parsed.chatId,
    chatName: parsed.chatName ?? parsed.title ?? defaultTitle,
    sender: parsed.sender,
    content: parsed.content,
    timestamp: normalizeTimestamp(parsed.timestamp, nowIso),
    tags: parsed.tags
  };

  return groupMessagesToDocuments([record], {
    defaultTitle: parsed.title ?? parsed.chatName ?? defaultTitle,
    groupWindowMinutes,
    ingestMethod: 'loopback-webhook',
    extraTags: ['webhook', ...(parsed.source ? [parsed.source] : [])]
  });
}

const PROTECTED_CHAT_SEGMENTS = new Set(['.vault', '.secrets', '.ssh', '.gnupg', '.aws']);

function assertSafeWatchDir(resolvedDir: string, spaceDir: string): string {
  const segments = resolvedDir.split(/[/\\]/).map((s) => s.toLowerCase());
  if (segments.some((s) => PROTECTED_CHAT_SEGMENTS.has(s))) {
    throw new SecurityError('对话流监控目录不可指向受保护的密钥/凭据目录（.vault / .secrets / .ssh）。');
  }
  for (const folder of ['.vault', '.secrets']) {
    const abs = path.resolve(spaceDir, folder);
    const prefix = abs.endsWith(path.sep) ? abs : `${abs}${path.sep}`;
    if (resolvedDir === abs || resolvedDir.startsWith(prefix)) {
      throw new SecurityError('对话流监控目录不可指向受保护的工作台密钥目录。');
    }
  }
  return resolvedDir;
}

export function resolveChatWatchDir(settings: Record<string, unknown>, spaceDir: string): string {
  const raw = typeof settings.watchDir === 'string' ? settings.watchDir.trim() : '';
  if (!raw) return path.join(spaceDir, 'inbox', 'chat-stream');
  const resolved =
    raw === '~'
      ? path.resolve(os.homedir())
      : raw.startsWith('~/') || raw.startsWith('~\\')
        ? path.resolve(os.homedir(), raw.slice(2))
        : path.resolve(raw);
  return assertSafeWatchDir(resolved, spaceDir);
}

export const chatStreamAdapter: ConnectorAdapter = {
  id: 'chat-stream',

  async testConnection(
    settings: Record<string, unknown>,
    secrets: Record<string, string>,
    context: { spaceDir: string }
  ): Promise<ConnectorTestResult> {
    const watchDir = resolveChatWatchDir(settings, context.spaceDir);
    await fs.mkdir(watchDir, { recursive: true });
    const entries = await fs.readdir(watchDir, { withFileTypes: true });
    const files = entries.filter(
      (e) => e.isFile() && /\.(jsonl|ndjson|json|txt|html|htm|csv|md)$/i.test(e.name) && !e.name.startsWith('.')
    );
    const webhookEnabled = settings.enableWebhook !== false;
    const hasToken = Boolean(secrets.webhookToken);

    return {
      ok: true,
      summary: `本地对话流通道就绪！Watch Folder (${watchDir}) 检测到 ${files.length} 个归档文件；回环 Webhook ${webhookEnabled ? (hasToken ? '已启用（带令牌保护）' : '已启用（仅限 127.0.0.1）') : '已关闭'}。`,
      details: {
        watchDir,
        archiveFileCount: files.length,
        webhookEnabled,
        webhookTokenConfigured: hasToken
      }
    };
  },

  async sync(
    settings: Record<string, unknown>,
    _secrets: Record<string, string>,
    cursor: Record<string, unknown>,
    context: ConnectorSyncContext
  ): Promise<ConnectorSyncOutput> {
    const watchDir = resolveChatWatchDir(settings, context.spaceDir);
    const defaultTitle =
      typeof settings.defaultChatTitle === 'string' && settings.defaultChatTitle.trim()
        ? settings.defaultChatTitle.trim()
        : '个人对话摘录';
    const windowRaw = Number(settings.groupWindowMinutes);
    const groupWindowMinutes = Number.isFinite(windowRaw) && windowRaw >= 5 ? Math.floor(windowRaw) : 60;

    await fs.mkdir(watchDir, { recursive: true });

    const prevFiles =
      context.mode === 'full' || !cursor.files || typeof cursor.files !== 'object'
        ? {}
        : { ...(cursor.files as Record<string, { mtimeMs: number; sha256: string }>) };
    const nextFiles: Record<string, { mtimeMs: number; sha256: string }> = { ...prevFiles };

    const documents: IngestedDocument[] = [];
    let scannedFiles = 0;

    const entries = await fs.readdir(watchDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isFile() || entry.name.startsWith('.')) continue;
      if (entry.name.toLowerCase().endsWith('.vault.enc.json') || entry.name.toLowerCase() === 'vault.enc.json') continue;
      if (!/\.(jsonl|ndjson|json|txt|html|htm|csv|md)$/i.test(entry.name)) continue;

      const fullPath = path.join(watchDir, entry.name);
      const stat = await fs.stat(fullPath);
      const mtimeMs = Math.floor(stat.mtimeMs);
      scannedFiles += 1;

      const prev = prevFiles[fullPath];
      if (context.mode === 'incremental' && prev && prev.mtimeMs === mtimeMs) {
        continue;
      }

      const buf = await fs.readFile(fullPath);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      if (context.mode === 'incremental' && prev && prev.sha256 === sha256) {
        nextFiles[fullPath] = { mtimeMs, sha256 };
        continue;
      }

      const docs = parseChatArchiveBuffer(entry.name, buf, {
        defaultTitle,
        groupWindowMinutes,
        nowIso: new Date(mtimeMs).toISOString()
      });
      documents.push(...docs);
      nextFiles[fullPath] = { mtimeMs, sha256 };
    }

    return {
      documents,
      nextCursor: { files: nextFiles },
      fetchedCount: scannedFiles,
      summary: `本地对话流扫描 ${scannedFiles} 个投放文件：新增/更新 ${documents.length} 份对话归档`
    };
  }
};
