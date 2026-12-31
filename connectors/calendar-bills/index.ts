import { exportPreview, listExportFiles, type LocalExportFile } from '../../core/connectors/local-files.js';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { redactSecretsFromText } from '../../core/connectors/secrets.js';
import { SecurityError } from '../../core/schema/paths.js';
import type {
  ConnectorAdapter,
  ConnectorSyncContext,
  ConnectorSyncOutput,
  ConnectorTestResult,
  IngestedDocument
} from '../../core/connectors/types.js';
import { decodeBufferSmart } from '../local-docs/parsers.js';
import { parseBillFileBuffer } from './bills-parser.js';
import { calendarEventsToDocuments, parseIcsCalendar } from './ics-parser.js';

const PROTECTED_CAL_SEGMENTS = new Set(['.vault', '.secrets', '.ssh', '.gnupg', '.aws']);

function inferBillProviderFromName(filename: string): 'wechat-pay' | 'alipay' | 'generic' {
  if (/微信|wechat/i.test(filename)) return 'wechat-pay';
  if (/支付宝|alipay/i.test(filename)) return 'alipay';
  return 'generic';
}

function resolveImportDir(settings: Record<string, unknown>, spaceDir: string): string {
  const raw = typeof settings.importDir === 'string' ? settings.importDir.trim() : '';
  if (!raw) return path.join(spaceDir, 'inbox', 'calendar-bills');
  const resolved =
    raw === '~'
      ? path.resolve(os.homedir())
      : raw.startsWith('~/') || raw.startsWith('~\\')
        ? path.resolve(os.homedir(), raw.slice(2))
        : path.resolve(raw);
  const segments = resolved.split(/[/\\]/).map((s) => s.toLowerCase());
  if (segments.some((s) => PROTECTED_CAL_SEGMENTS.has(s))) {
    throw new SecurityError('日历与账单导入目录不可指向受保护的密钥目录（.vault / .secrets / .ssh）。');
  }
  return resolved;
}

function parseUrls(value: unknown): string[] {
  const list = Array.isArray(value)
    ? value.map((v) => String(v).trim())
    : typeof value === 'string'
      ? value.split(/\r?\n/).map((s) => s.trim())
      : [];
  return list.filter((u) => /^https?:\/\//i.test(u));
}

export function parseCalendarOrBillFile(
  filename: string,
  buffer: Buffer,
  options?: { emitPerTransaction?: boolean }
): IngestedDocument[] {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.ics' || ext === '.ical') {
    const icsText = decodeBufferSmart(buffer);
    const { calendarName, events } = parseIcsCalendar(icsText);
    return calendarEventsToDocuments(calendarName, events, filename);
  }
  if (ext === '.csv' || ext === '.xlsx') {
    const parsed = parseBillFileBuffer(filename, buffer, {
      emitPerTransaction: options?.emitPerTransaction
    });
    return parsed.documents;
  }
  return [];
}

async function fetchRemoteIcs(
  url: string,
  authHeader?: string,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const headers: Record<string, string> = {
      'User-Agent': 'C-Zero-LifeOS-Calendar/2.0',
      Accept: 'text/calendar, text/plain, */*'
    };
    if (authHeader) headers.Authorization = authHeader;

    const res = await fetchFn(url, { method: 'GET', headers, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// Keep the preview local. The browser can confirm this exact set, never submit file paths.
const billScans = new Map<string, { spaceDir: string; expires: number; files: LocalExportFile[] }>();

function previewBills(spaceDir: string, files: LocalExportFile[]) {
  if (!files.length) return undefined;
  const now = Date.now();
  for (const [key, scan] of billScans) if (scan.expires <= now) billScans.delete(key);
  if (billScans.size >= 32) billScans.delete(billScans.keys().next().value!);
  const id = crypto.randomUUID();
  billScans.set(id, { spaceDir, expires: now + 10 * 60_000, files });
  return id;
}

export async function readScannedBills(spaceDir: string, id: string) {
  const scan = billScans.get(id);
  if (!scan || scan.spaceDir !== spaceDir || scan.expires <= Date.now()) return null;
  billScans.delete(id);
  if (scan.files.length > 20 || scan.files.reduce((sum, f) => sum + f.size, 0) > 20 * 1024 * 1024) {
    throw new Error('账单超过 20 个文件或 20 MB，请用「选择文件」分批导入。');
  }
  const files = [];
  for (const file of scan.files) {
    if (await fs.realpath(file.fullPath) !== file.realPath) return null;
    const handle = await fs.open(file.fullPath, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== file.size || Math.floor(stat.mtimeMs) !== file.mtimeMs) return null;
      files.push({ filename: file.name, content: await handle.readFile() });
    } finally {
      await handle.close();
    }
  }
  return files;
}

export const calendarBillsAdapter: ConnectorAdapter = {
  id: 'calendar-bills',

  async testConnection(
    settings: Record<string, unknown>,
    secrets: Record<string, string>,
    context: { spaceDir: string; cursor?: Record<string, unknown> }
  ): Promise<ConnectorTestResult> {
    const importDir = resolveImportDir(settings, context.spaceDir);
    const localFiles = await listExportFiles('calendar-bills', importDir, settings.discoverExports === true);

    const bills = localFiles.filter((file) => /\.(?:csv|xlsx)$/i.test(file.name));
    const calendars = localFiles.filter((file) => /\.(?:ics|ical)$/i.test(file.name));
    const icsUrls = parseUrls(settings.icsUrls);
    const caldavUrl =
      typeof settings.caldavUrl === 'string' && /^https?:\/\//i.test(settings.caldavUrl.trim())
        ? settings.caldavUrl.trim()
        : undefined;

    let remoteEvents = 0;
    const remoteErrors: string[] = [];

    for (const url of icsUrls.slice(0, 3)) {
      try {
        const text = await fetchRemoteIcs(url);
        const parsed = parseIcsCalendar(text);
        remoteEvents += parsed.events.length;
      } catch (err) {
        remoteErrors.push(redactSecretsFromText(err instanceof Error ? err.message : String(err), secrets));
      }
    }

    if (caldavUrl) {
      try {
        const user = typeof settings.caldavUsername === 'string' ? settings.caldavUsername.trim() : '';
        const pass = secrets.caldavPassword ?? '';
        const auth = user && pass ? `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` : undefined;
        const text = await fetchRemoteIcs(caldavUrl, auth);
        if (text.includes('BEGIN:VCALENDAR')) {
          remoteEvents += parseIcsCalendar(text).events.length;
        }
      } catch (err) {
        remoteErrors.push(redactSecretsFromText(err instanceof Error ? err.message : String(err), secrets));
      }
    }

    if (localFiles.length === 0 && icsUrls.length > 0 && remoteErrors.length === icsUrls.length) {
      return {
        ok: false,
        summary: `远程 ICS 订阅访问失败：${remoteErrors[0]}`,
        hint: '请检查只读 ICS 链接是否正确，或直接把 .ics / 账单 .csv 放入本地导入目录。'
      };
    }

    return {
      ok: true,
      summary: `日历与账单通道就绪！本地目录 (${importDir}) 检测到 ${localFiles.length} 个文件${icsUrls.length > 0 ? `，远程日历预览 ${remoteEvents} 条日程` : ''}。`,
      details: {
        ...exportPreview(calendars, context.cursor),
        billCount: bills.length,
        billScanId: previewBills(context.spaceDir, bills),
        detectedBills: bills.slice(0, 12).map((file) => ({
          name: file.name,
          location: file.location,
          provider: inferBillProviderFromName(file.name)
        })),
        detectedCalendars: calendars.slice(0, 12).map((file) => ({
          name: file.name,
          location: file.location
        })),
        importDir,
        localFileCount: localFiles.length,
        remoteUrlCount: icsUrls.length,
        remoteEvents,
        remoteErrors
      }
    };
  },

  async sync(
    settings: Record<string, unknown>,
    secrets: Record<string, string>,
    cursor: Record<string, unknown>,
    context: ConnectorSyncContext
  ): Promise<ConnectorSyncOutput> {
    const importDir = resolveImportDir(settings, context.spaceDir);
    const emitPerTransaction = settings.emitPerTransaction !== false;
    await fs.mkdir(importDir, { recursive: true });

    const prevFiles =
      context.mode === 'full' || !cursor.files || typeof cursor.files !== 'object'
        ? {}
        : { ...(cursor.files as Record<string, { mtimeMs: number; sha256: string }>) };
    const nextFiles: Record<string, { mtimeMs: number; sha256: string }> = { ...prevFiles };

    const documents: IngestedDocument[] = [];
    let fetchedCount = 0;

    // The new wizard routes bills exclusively through the unlocked vault.
    const entries = await listExportFiles('calendar-bills', importDir, settings.discoverExports === true);
    for (const entry of entries) {
      if (typeof settings.discoverExports === 'boolean' && /\.(?:csv|xlsx)$/i.test(entry.name)) continue;
      const { fullPath, mtimeMs } = entry;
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

      const docs = parseCalendarOrBillFile(entry.name, buf, { emitPerTransaction });
      documents.push(...docs);
      fetchedCount += docs.length;
      nextFiles[fullPath] = { mtimeMs, sha256 };
    }

    // 2. Remote ICS URLs
    const icsUrls = parseUrls(settings.icsUrls);
    for (const url of icsUrls) {
      try {
        const text = await fetchRemoteIcs(url);
        const { calendarName, events } = parseIcsCalendar(text);
        const docs = calendarEventsToDocuments(calendarName, events, url);
        documents.push(...docs);
        fetchedCount += docs.length;
      } catch {
        // Non-fatal per feed
      }
    }

    // 3. Optional CalDAV read-only URL
    const caldavUrl =
      typeof settings.caldavUrl === 'string' && /^https?:\/\//i.test(settings.caldavUrl.trim())
        ? settings.caldavUrl.trim()
        : undefined;
    if (caldavUrl) {
      try {
        const user = typeof settings.caldavUsername === 'string' ? settings.caldavUsername.trim() : '';
        const pass = secrets.caldavPassword ?? '';
        const auth = user && pass ? `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` : undefined;
        const text = await fetchRemoteIcs(caldavUrl, auth);
        if (text.includes('BEGIN:VCALENDAR')) {
          const { calendarName, events } = parseIcsCalendar(text);
          const docs = calendarEventsToDocuments(calendarName, events, caldavUrl);
          documents.push(...docs);
          fetchedCount += docs.length;
        }
      } catch {
        // Non-fatal
      }
    }

    return {
      documents,
      nextCursor: { files: nextFiles },
      fetchedCount,
      summary: `日历与账单同步完成：生成 ${documents.length} 篇日程/账单文档`
    };
  }
};

export * from './ics-parser.js';
export * from './bills-parser.js';
