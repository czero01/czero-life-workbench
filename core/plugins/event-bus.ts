import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import {
  SpaceOperationError,
  type PluginManifest,
  type ResolvedPlugin,
  type PluginWorkspaceConfig,
  matchPluginDataBusConsume,
  pluginDataTypeSchema,
  resolvePluginWebhookTargetUrl,
  resolveSafeChild,
  safeIdSchema,
  withSpaceLock
} from '../schema/index.js';
import { decodePluginBusCursor, encodePluginBusCursor } from './contract.js';

export const PLUGIN_EVENT_BUS_SCHEMA_VERSION = 1 as const;
export const PLUGIN_BUS_MAX_HOP_COUNT = 4 as const;
export const PLUGIN_BUS_DEFAULT_MAX_EVENTS = 5000 as const;
export const PLUGIN_BUS_DEFAULT_WEBHOOK_RETRY_DELAYS_MS: readonly number[] = [
  3000,
  15_000,
  60_000
];

const RUNTIME_DIR_NAME = '.runtime' as const;
const EVENTS_LOG_FILE_NAME = 'plugin-events.jsonl' as const;
const CURSORS_FILE_NAME = 'plugin-cursors.json' as const;

export const PluginBusEventKindSchema = z.enum([
  'kb.ingested',
  'media.stored',
  'custom.emitted'
]);
export type PluginBusEventKind = z.infer<typeof PluginBusEventKindSchema>;

export const PluginBusLineageSchema = z
  .object({
    rootEventId: z.string().min(1),
    parentEventId: z.string().min(1).optional(),
    derivedFromDocId: safeIdSchema.optional(),
    originPluginId: safeIdSchema,
    hopCount: z.number().int().min(0).max(16).default(0),
    visitedPlugins: z.array(safeIdSchema).default([])
  })
  .passthrough();

export type PluginBusLineage = z.infer<typeof PluginBusLineageSchema>;

export const PluginBusEventSchema = z
  .object({
    schemaVersion: z.number().int().min(1).default(PLUGIN_EVENT_BUS_SCHEMA_VERSION),
    seq: z.number().int().positive(),
    eventId: z.string().min(1),
    kind: PluginBusEventKindSchema,
    dataType: pluginDataTypeSchema,
    sourcePluginId: safeIdSchema,
    occurredAt: z.string().min(1),
    docId: safeIdSchema.optional(),
    externalId: z.string().max(512).optional(),
    title: z.string().max(300).optional(),
    tags: z.array(z.string()).default([]),
    mediaRefs: z.array(z.string()).default([]),
    payload: z.record(z.string(), z.unknown()).default({}),
    lineage: PluginBusLineageSchema
  })
  .passthrough();

export type PluginBusEvent = z.infer<typeof PluginBusEventSchema>;

export const PluginBusCursorRecordSchema = z
  .object({
    lastAckedSeq: z.number().int().min(0).default(0),
    updatedAt: z.string().min(1),
    lastWebhookStatus: z.number().int().optional(),
    lastWebhookAt: z.string().optional(),
    lastWebhookError: z.string().max(300).optional()
  })
  .passthrough();

export type PluginBusCursorRecord = z.infer<typeof PluginBusCursorRecordSchema>;

const PluginBusCursorsFileSchema = z
  .object({
    schemaVersion: z.number().int().min(1).default(PLUGIN_EVENT_BUS_SCHEMA_VERSION),
    lastSeq: z.number().int().min(0).default(0),
    // Decode each consumer separately. Unknown records must survive unrelated writes.
    cursors: z.record(z.unknown()).default({})
  })
  .passthrough();

type PluginBusCursorsFile = z.infer<typeof PluginBusCursorsFileSchema>;

function readConsumerCursor(file: PluginBusCursorsFile, id: string): PluginBusCursorRecord | undefined {
  if (!Object.hasOwn(file.cursors, id)) return undefined;
  const parsed = PluginBusCursorRecordSchema.safeParse(file.cursors[id]);
  if (!parsed.success) {
    throw new SpaceOperationError('BUS_CURSOR_UNREADABLE', `插件 ${id} 的事件游标异常，已保留原记录。`, { statusCode: 503 });
  }
  return parsed.data;
}

export interface PublishPluginBusEventInput {
  kind: PluginBusEventKind;
  dataType: string;
  sourcePluginId: string;
  occurredAt?: string;
  docId?: string;
  externalId?: string;
  title?: string;
  tags?: string[];
  mediaRefs?: string[];
  payload?: Record<string, unknown>;
  parentEventId?: string;
  derivedFromDocId?: string;
}

export interface PullPluginBusEventsResult {
  events: PluginBusEvent[];
  nextSeq: number;
  cursor: string;
  lastAckedSeq: number;
  lastAckedCursor: string;
  hasMore: boolean;
  historyGap: boolean;
  oldestAvailableSeq: number | null;
}

export interface WebhookConsumerTarget {
  manifest: PluginManifest;
  effectiveWorkspace: PluginWorkspaceConfig | null;
  token: string | null;
}

export interface PluginEventBusOptions {
  spaceDir: string;
  maxEvents?: number;
  webhookTimeoutMs?: number;
  /** Exponential backoff retry delays (ms) for transient 5xx/429/network webhook failures. Set [] to disable retries. */
  webhookRetryDelaysMs?: readonly number[];
  now?: () => Date;
}

function isRetryableWebhookStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

async function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  if (ms <= 0) return true;
  return await new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    timer.unref?.();
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Computes a standard HMAC-SHA256 signature header (`t=<unixSec>,v1=<hex>`)
 * so consumer webhooks can verify that an event genuinely came from the local workbench kernel.
 */
export function signPluginBusWebhook(
  secretToken: string,
  timestampSec: string,
  rawBody: string
): string {
  const hmac = crypto
    .createHmac('sha256', secretToken)
    .update(`${timestampSec}.${rawBody}`)
    .digest('hex');
  return `t=${timestampSec},v1=${hmac}`;
}

export function verifyPluginBusWebhookSignature(
  secretToken: string,
  headerValue: string | undefined | null,
  rawBody: string,
  options?: { maxAgeSeconds?: number; nowSeconds?: number }
): boolean {
  if (!secretToken || !headerValue) return false;
  const parts = new Map<string, string>();
  for (const segment of headerValue.split(',')) {
    const eq = segment.indexOf('=');
    if (eq <= 0) continue;
    parts.set(segment.slice(0, eq).trim(), segment.slice(eq + 1).trim());
  }
  const ts = parts.get('t');
  const sig = parts.get('v1');
  if (!ts || !sig || !/^\d+$/.test(ts) || !/^[a-f0-9]{64}$/i.test(sig)) {
    return false;
  }

  const maxAge = options?.maxAgeSeconds ?? 300;
  const nowSec = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - Number(ts)) > maxAge) {
    return false;
  }

  const expectedHex = crypto
    .createHmac('sha256', secretToken)
    .update(`${ts}.${rawBody}`)
    .digest('hex');
  const actualBuf = Buffer.from(sig.toLowerCase(), 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.tmp-bus-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  );
  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Durable, local-only, loop-safe cross-plugin Event Bus stored under `my-space/.runtime/`.
 *
 * - Invisible to end users (zero UI clutter, zero Feishu sync / backup / watcher churn).
 * - Hybrid Push + Pull: supports durable monotonic cursors for offline catch-up and
 *   optional HMAC-signed async webhook pushes for live backend services.
 * - Built-in infinite-loop prevention via `lineage.visitedPlugins`, self-suppression,
 *   and `PLUGIN_BUS_MAX_HOP_COUNT`.
 */
export class PluginEventBus {
  private readonly spaceDir: string;
  private readonly maxEvents: number;
  private readonly webhookTimeoutMs: number;
  private readonly webhookRetryDelaysMs: readonly number[];
  private readonly now: () => Date;
  private readonly pendingDispatches = new Set<Promise<void>>();
  private readonly shutdownController = new AbortController();

  constructor(options: PluginEventBusOptions) {
    this.spaceDir = path.resolve(options.spaceDir);
    this.maxEvents = Math.max(50, options.maxEvents ?? PLUGIN_BUS_DEFAULT_MAX_EVENTS);
    this.webhookTimeoutMs = Math.max(500, options.webhookTimeoutMs ?? 5000);
    this.webhookRetryDelaysMs =
      options.webhookRetryDelaysMs !== undefined
        ? options.webhookRetryDelaysMs
        : process.env.VITEST
          ? []
          : PLUGIN_BUS_DEFAULT_WEBHOOK_RETRY_DELAYS_MS;
    this.now = options.now ?? (() => new Date());
  }

  /**
   * Cancels any sleeping webhook retry timers immediately so server shutdown never hangs.
   */
  dispose(): void {
    if (!this.shutdownController.signal.aborted) {
      this.shutdownController.abort();
    }
  }

  private get runtimeDir(): string {
    return resolveSafeChild(this.spaceDir, RUNTIME_DIR_NAME);
  }

  private get eventsLogPath(): string {
    return resolveSafeChild(this.spaceDir, RUNTIME_DIR_NAME, EVENTS_LOG_FILE_NAME);
  }

  private get cursorsPath(): string {
    return resolveSafeChild(this.spaceDir, RUNTIME_DIR_NAME, CURSORS_FILE_NAME);
  }

  private async readEventsUnsafe(prepareAppend = false): Promise<PluginBusEvent[]> {
    if (!fsSync.existsSync(this.eventsLogPath)) {
      return [];
    }
    const raw = await fs.readFile(this.eventsLogPath, 'utf-8');
    if (prepareAppend && raw && !raw.endsWith('\n')) {
      // Isolate a torn final line so the next valid event remains independently readable.
      await fs.appendFile(this.eventsLogPath, '\n', 'utf-8');
    }
    const events: PluginBusEvent[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = PluginBusEventSchema.safeParse(JSON.parse(trimmed));
        if (parsed.success) {
          events.push(parsed.data);
        }
      } catch {
        // Ignore corrupted trailing line
      }
    }
    return events;
  }

  private async readCursorsUnsafe(): Promise<PluginBusCursorsFile> {
    if (!fsSync.existsSync(this.cursorsPath)) {
      return PluginBusCursorsFileSchema.parse({});
    }
    try {
      const raw = await fs.readFile(this.cursorsPath, 'utf-8');
      return PluginBusCursorsFileSchema.parse(JSON.parse(raw));
    } catch {
      // Never overwrite every consumer's position with an empty map after a failed read.
      throw new SpaceOperationError('BUS_CURSOR_UNREADABLE', '事件游标文件异常，请检查 .runtime/plugin-cursors.json。', { statusCode: 503 });
    }
  }

  async checkCursorStore(): Promise<void> {
    await this.readCursorsUnsafe();
  }

  /** Only expose operational counters, never webhook URLs, raw errors or event bodies. */
  async diagnostics() {
    const { lastSeq, cursors } = await this.readCursorsUnsafe();
    const invalid: string[] = [];
    const records = new Map<string, NonNullable<ResolvedPlugin['busDiagnostics']>>();
    for (const [id, raw] of Object.entries(cursors)) {
      if (!safeIdSchema.safeParse(id).success) continue;
      const record = PluginBusCursorRecordSchema.safeParse(raw);
      if (!record.success) {
        invalid.push(id);
        continue;
      }
      records.set(id, {
        lastSeq,
        lastAckedSeq: record.data.lastAckedSeq,
        lastWebhookStatus: record.data.lastWebhookStatus,
        webhookFailed: Boolean(record.data.lastWebhookError)
      });
    }
    return { records, invalid };
  }

  async publish(input: PublishPluginBusEventInput): Promise<PluginBusEvent> {
    const sourcePluginId = safeIdSchema.parse(input.sourcePluginId);
    const dataType = pluginDataTypeSchema.parse(input.dataType);
    const occurredAt = input.occurredAt ?? this.now().toISOString();

    return withSpaceLock(this.spaceDir, async () => {
      await fs.mkdir(this.runtimeDir, { recursive: true });
      const cursorsFile = await this.readCursorsUnsafe();
      const existingEvents = await this.readEventsUnsafe(true);

      const maxLoggedSeq = existingEvents.reduce((m, e) => (e.seq > m ? e.seq : m), 0);
      const nextSeq = Math.max(cursorsFile.lastSeq, maxLoggedSeq) + 1;
      const eventId = `evt-${nextSeq}-${crypto.randomBytes(6).toString('hex')}`;

      let parentEvent: PluginBusEvent | undefined;
      if (input.parentEventId) {
        parentEvent = existingEvents.find((e) => e.eventId === input.parentEventId);
      } else if (input.derivedFromDocId) {
        // Infer parent event from most recent event referencing derivedFromDocId
        for (let i = existingEvents.length - 1; i >= 0; i -= 1) {
          if (existingEvents[i].docId === input.derivedFromDocId) {
            parentEvent = existingEvents[i];
            break;
          }
        }
      }

      const visitedSet = new Set<string>(parentEvent?.lineage.visitedPlugins ?? []);
      visitedSet.add(sourcePluginId);

      const lineage: PluginBusLineage = {
        rootEventId: parentEvent?.lineage.rootEventId ?? eventId,
        ...(parentEvent
          ? { parentEventId: parentEvent.eventId }
          : input.parentEventId
            ? { parentEventId: input.parentEventId }
            : {}),
        ...(input.derivedFromDocId ? { derivedFromDocId: input.derivedFromDocId } : {}),
        originPluginId: parentEvent?.lineage.originPluginId ?? sourcePluginId,
        hopCount: parentEvent ? Math.min(16, parentEvent.lineage.hopCount + 1) : 0,
        visitedPlugins: Array.from(visitedSet)
      };

      const event: PluginBusEvent = PluginBusEventSchema.parse({
        schemaVersion: PLUGIN_EVENT_BUS_SCHEMA_VERSION,
        seq: nextSeq,
        eventId,
        kind: input.kind,
        dataType,
        sourcePluginId,
        occurredAt,
        ...(input.docId ? { docId: input.docId } : {}),
        ...(input.externalId ? { externalId: input.externalId } : {}),
        ...(input.title ? { title: input.title } : {}),
        tags: input.tags ?? [],
        mediaRefs: input.mediaRefs ?? [],
        payload: input.payload ?? {},
        lineage
      });

      const compactThreshold = Math.floor(this.maxEvents * 1.25);
      if (existingEvents.length + 1 > compactThreshold) {
        const kept = [...existingEvents, event].slice(-this.maxEvents);
        const body = `${kept.map((e) => JSON.stringify(e)).join('\n')}\n`;
        const tmpLog = path.join(
          this.runtimeDir,
          `.tmp-events-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
        );
        try {
          await fs.writeFile(tmpLog, body, 'utf-8');
          await fs.rename(tmpLog, this.eventsLogPath);
        } catch (err) {
          await fs.rm(tmpLog, { force: true }).catch(() => undefined);
          throw err;
        }
      } else {
        await fs.appendFile(this.eventsLogPath, `${JSON.stringify(event)}\n`, 'utf-8');
      }

      cursorsFile.lastSeq = nextSeq;
      await writeJsonAtomic(this.cursorsPath, cursorsFile);

      return event;
    });
  }

  private isEligibleForConsumer(
    event: PluginBusEvent,
    consumer: PluginManifest
  ): { eligible: boolean; allowMedia: boolean } {
    if (event.sourcePluginId === consumer.id) {
      return { eligible: false, allowMedia: false };
    }
    if (event.lineage.hopCount >= PLUGIN_BUS_MAX_HOP_COUNT) {
      return { eligible: false, allowMedia: false };
    }
    if (event.lineage.visitedPlugins.includes(consumer.id)) {
      return { eligible: false, allowMedia: false };
    }

    const perms = new Set(consumer.permissions);
    if (!perms.has('events:consume') && !perms.has('kb:read')) {
      return { eligible: false, allowMedia: false };
    }

    const match = matchPluginDataBusConsume(consumer, event.sourcePluginId, event.dataType);
    if (!match.allowed) {
      return { eligible: false, allowMedia: false };
    }

    return {
      eligible: true,
      allowMedia: match.includeMedia && perms.has('media:read')
    };
  }

  private projectEventForConsumer(
    event: PluginBusEvent,
    allowMedia: boolean
  ): PluginBusEvent {
    if (allowMedia || event.mediaRefs.length === 0) {
      return event;
    }
    return {
      ...event,
      mediaRefs: []
    };
  }

  async pullEventsForConsumer(
    consumer: PluginManifest,
    options?: {
      since?: number;
      cursor?: string;
      limit?: number;
      dataTypes?: string[];
    }
  ): Promise<PullPluginBusEventsResult> {
    // A concurrent publish must not advance the returned cursor past an unread event.
    const [allEvents, cursorsFile] = await withSpaceLock(this.spaceDir, () => Promise.all([
      this.readEventsUnsafe(),
      this.readCursorsUnsafe()
    ]));

    const lastAckedSeq = readConsumerCursor(cursorsFile, consumer.id)?.lastAckedSeq ?? 0;
    const decodedCursor =
      options?.cursor !== undefined ? decodePluginBusCursor(options.cursor) : null;
    const since =
      options?.since !== undefined && Number.isFinite(options.since) && options.since >= 0
        ? Math.floor(options.since)
        : decodedCursor !== null
          ? decodedCursor
          : lastAckedSeq;
    const limit = Math.min(200, Math.max(1, Math.floor(options?.limit ?? 50)));
    const filterTypes =
      options?.dataTypes && options.dataTypes.length > 0
        ? new Set(options.dataTypes.map((t) => t.trim().toLowerCase()).filter(Boolean))
        : null;

    const matched: PluginBusEvent[] = [];
    let scannedThrough = since;
    let historyGap = false;
    for (const evt of allEvents) {
      if (evt.seq <= since) continue;
      if (evt.seq > scannedThrough + 1) historyGap = true;
      scannedThrough = evt.seq;
      if (filterTypes && !filterTypes.has(evt.dataType.toLowerCase())) continue;
      const eligibility = this.isEligibleForConsumer(evt, consumer);
      if (!eligibility.eligible) continue;
      matched.push(this.projectEventForConsumer(evt, eligibility.allowMedia));
    }

    const page = matched.slice(0, limit);
    const hasMore = matched.length > limit;
    const nextSeq =
      page.length > 0
        ? page[page.length - 1].seq
        : Math.max(since, cursorsFile.lastSeq);

    return {
      events: page,
      nextSeq,
      cursor: encodePluginBusCursor(nextSeq),
      lastAckedSeq,
      lastAckedCursor: encodePluginBusCursor(lastAckedSeq),
      hasMore,
      historyGap: historyGap || scannedThrough < cursorsFile.lastSeq,
      oldestAvailableSeq: allEvents[0]?.seq ?? null
    };
  }

  async ackCursor(
    consumerPluginId: string,
    seq: number
  ): Promise<PluginBusCursorRecord> {
    const validId = safeIdSchema.parse(consumerPluginId);

    return withSpaceLock(this.spaceDir, async () => {
      await fs.mkdir(this.runtimeDir, { recursive: true });
      const cursorsFile = await this.readCursorsUnsafe();
      if (!Number.isSafeInteger(seq) || seq < 0 ||
          (seq > cursorsFile.lastSeq && seq > ((await this.readEventsUnsafe()).at(-1)?.seq ?? 0))) {
        throw new SpaceOperationError('VALIDATION_ERROR', '不能确认尚未发布的事件，请重新拉取游标。', { statusCode: 400 });
      }
      const prev = readConsumerCursor(cursorsFile, validId);
      const next: PluginBusCursorRecord = {
        ...(prev ?? {}),
        lastAckedSeq: Math.max(prev?.lastAckedSeq ?? 0, seq),
        updatedAt: this.now().toISOString()
      };
      cursorsFile.cursors[validId] = next;
      await writeJsonAtomic(this.cursorsPath, cursorsFile);
      return next;
    });
  }

  async getCursor(consumerPluginId: string): Promise<PluginBusCursorRecord | null> {
    const validId = safeIdSchema.safeParse(consumerPluginId);
    if (!validId.success) return null;
    const cursorsFile = await this.readCursorsUnsafe();
    return readConsumerCursor(cursorsFile, validId.data) ?? null;
  }

  async deleteCursor(consumerPluginId: string): Promise<void> {
    const validId = safeIdSchema.safeParse(consumerPluginId);
    if (!validId.success) return;
    await withSpaceLock(this.spaceDir, async () => {
      const cursorsFile = await this.readCursorsUnsafe();
      if (!(validId.data in cursorsFile.cursors)) return;
      delete cursorsFile.cursors[validId.data];
      await writeJsonAtomic(this.cursorsPath, cursorsFile);
    });
  }

  private async recordWebhookTelemetry(
    consumerPluginId: string,
    telemetry: { status?: number; error?: string }
  ): Promise<void> {
    await withSpaceLock(this.spaceDir, async () => {
      await fs.mkdir(this.runtimeDir, { recursive: true });
      const cursorsFile = await this.readCursorsUnsafe();
      const prev = readConsumerCursor(cursorsFile, consumerPluginId);
      const nowIso = this.now().toISOString();
      cursorsFile.cursors[consumerPluginId] = {
        ...(prev ?? { lastAckedSeq: 0, updatedAt: nowIso }),
        lastWebhookAt: nowIso,
        ...(telemetry.status !== undefined
          ? { lastWebhookStatus: telemetry.status, lastWebhookError: undefined }
          : { lastWebhookStatus: undefined }),
        ...(telemetry.error ? { lastWebhookError: telemetry.error.slice(0, 300) } : {})
      };
      await writeJsonAtomic(this.cursorsPath, cursorsFile);
    }).catch(() => undefined);
  }

  /**
   * Asynchronously dispatches an emitted event to all eligible webhook consumers.
   * Never throws into the producer's `ingest` call; offline consumers safely catch up
   * via `pullEventsForConsumer` using their persisted cursor.
   */
  dispatchWebhooks(
    event: PluginBusEvent,
    consumers: readonly WebhookConsumerTarget[],
    fetchFn: typeof fetch
  ): void {
    for (const target of consumers) {
      const eligibility = this.isEligibleForConsumer(event, target.manifest);
      if (!eligibility.eligible) continue;

      const match = matchPluginDataBusConsume(
        target.manifest,
        event.sourcePluginId,
        event.dataType
      );
      const webhookUrls = new Set<string>();
      for (const rule of match.matchingRules) {
        if (rule.delivery !== 'webhook' && rule.delivery !== 'both') continue;
        const resolvedUrl = resolvePluginWebhookTargetUrl(
          rule.webhookPath,
          target.effectiveWorkspace
        );
        if (resolvedUrl) {
          webhookUrls.add(resolvedUrl);
        }
      }

      if (webhookUrls.size === 0) continue;

      const projectedEvent = this.projectEventForConsumer(event, eligibility.allowMedia);
      const rawBody = JSON.stringify({
        type: 'plugin-bus-event',
        schemaVersion: PLUGIN_EVENT_BUS_SCHEMA_VERSION,
        consumerPluginId: target.manifest.id,
        event: projectedEvent
      });
      const timestampSec = String(Math.floor(this.now().getTime() / 1000));

      for (const url of webhookUrls) {
        const task = (async () => {
          const maxAttempts = 1 + this.webhookRetryDelaysMs.length;
          for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
            if (this.shutdownController.signal.aborted) {
              return;
            }
            const attemptTs = String(Math.floor(this.now().getTime() / 1000));
            const headers: Record<string, string> = {
              'Content-Type': 'application/json',
              'X-CZero-Event-Id': event.eventId,
              'X-CZero-Event-Seq': String(event.seq),
              'X-CZero-Data-Type': event.dataType,
              'X-CZero-Source-Plugin': event.sourcePluginId,
              'X-CZero-Delivery-Attempt': String(attempt)
            };
            if (target.token) {
              headers['X-CZero-Bus-Signature'] = signPluginBusWebhook(
                target.token,
                attempt === 1 ? timestampSec : attemptTs,
                rawBody
              );
            }

            let shouldRetry = false;
            try {
              const timeoutSignal = AbortSignal.timeout(this.webhookTimeoutMs);
              const combinedSignal =
                typeof AbortSignal.any === 'function'
                  ? AbortSignal.any([timeoutSignal, this.shutdownController.signal])
                  : timeoutSignal;
              const response = await fetchFn(url, {
                method: 'POST',
                redirect: 'manual',
                headers,
                body: rawBody,
                signal: combinedSignal
              });
              await response.body?.cancel?.().catch(() => undefined);
              if (response.ok) {
                await this.recordWebhookTelemetry(target.manifest.id, {
                  status: response.status
                });
                return;
              }
              await this.recordWebhookTelemetry(target.manifest.id, {
                status: response.status,
                error: `HTTP ${response.status}`
              });
              shouldRetry = isRetryableWebhookStatus(response.status);
            } catch (err) {
              if (this.shutdownController.signal.aborted) {
                return;
              }
              await this.recordWebhookTelemetry(target.manifest.id, {
                error: err instanceof Error ? err.message : String(err)
              });
              shouldRetry = true;
            }

            if (!shouldRetry || attempt >= maxAttempts) {
              return;
            }
            const delayMs = this.webhookRetryDelaysMs[attempt - 1] ?? 0;
            const woke = await sleepAbortable(delayMs, this.shutdownController.signal);
            if (!woke) {
              return;
            }
          }
        })();

        this.pendingDispatches.add(task);
        void task.finally(() => {
          this.pendingDispatches.delete(task);
        });
      }
    }
  }

  async flushPendingDispatches(): Promise<void> {
    while (this.pendingDispatches.size > 0) {
      await Promise.allSettled(Array.from(this.pendingDispatches));
    }
  }
}

export function createPluginEventBus(options: PluginEventBusOptions): PluginEventBus {
  return new PluginEventBus(options);
}
