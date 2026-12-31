import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  NotificationDelaySchema,
  NOTIFICATIONS_DIR_NAME,
  NOTIFICATIONS_SCHEDULE_FILE,
  NotificationError,
  NotificationSendInputSchema,
  type NotificationSendInput,
  type ParsedNotificationSendInput,
  type ScheduledNotificationView
} from './types.js';

const MINUTE = 60_000;
const LEASE_MS = 5 * MINUTE;
type WaitReason = 'browser' | 'settings' | 'plugin' | 'retry';
type Deliver = (
  input: ParsedNotificationSendInput, deliveryId: string, stillCurrent: () => boolean
) => Promise<WaitReason | 'complete'>;

function storageError() {
  return new NotificationError('NOTIFICATION_STORAGE_ERROR',
    '无法读写本机的定时通知数据库，请检查磁盘空间和文件权限。请勿删除原文件。', 503);
}

/** One durable row per namespaced schedule. Only the next wake-up lives in memory. */
export class NotificationSchedules {
  private readonly file: string;
  private db?: DatabaseSync;
  private timer?: NodeJS.Timeout;
  private processing?: Promise<void>;
  private stopped = false;
  private unavailable = false;

  constructor(spaceDir: string, private now: () => number, private deliver: Deliver,
    private onChange?: () => void) {
    this.file = path.join(spaceDir, NOTIFICATIONS_DIR_NAME, NOTIFICATIONS_SCHEDULE_FILE);
  }

  private changed() {
    try { this.onChange?.(); } catch { /* A disconnected UI cannot undo a committed write. */ }
  }

  private open(): DatabaseSync {
    if (this.db) return this.db;
    if (this.stopped) throw storageError();
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // The database holds private notification text. Do not store credentials or resolved channel URLs.
    const fd = fs.openSync(this.file, 'a', 0o600);
    fs.closeSync(fd);
    const db = new DatabaseSync(this.file);
    try {
      db.exec(`
        PRAGMA busy_timeout = 2000;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS schedules (
          id TEXT PRIMARY KEY,
          delivery_id TEXT NOT NULL,
          created_ms INTEGER NOT NULL,
          due_ms INTEGER NOT NULL,
          wake_ms INTEGER NOT NULL,
          payload TEXT NOT NULL,
          lease TEXT,
          waiting TEXT,
          attempts INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS schedules_wake ON schedules(wake_ms);
      `);
      this.db = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  private exists() {
    return this.db !== undefined || fs.existsSync(this.file);
  }

  private access<T>(fn: (db: DatabaseSync) => T): T {
    try {
      const result = fn(this.open());
      this.unavailable = false;
      return result;
    } catch {
      this.unavailable = true;
      throw storageError();
    }
  }

  private view(id: string, created: number, due: number, input: ParsedNotificationSendInput): ScheduledNotificationView {
    const { title, level, category, source } = input;
    return { scheduleId: id, title, level, category, source, delayMs: due - created,
      deliverAt: new Date(due).toISOString(), createdAt: new Date(created).toISOString() };
  }

  schedule(params: { scheduleId: string; delayMs: number; input: NotificationSendInput }) {
    if (this.stopped) throw storageError();
    const id = params.scheduleId.trim();
    const delay = params.delayMs;
    const parsed = NotificationSendInputSchema.safeParse(params.input);
    if (!id || id.length > 160 || !parsed.success) {
      throw new NotificationError('VALIDATION_ERROR', '定时通知 ID 或通知内容无效。', 400);
    }
    if (!NotificationDelaySchema.safeParse(delay).success) {
      throw new NotificationError('VALIDATION_ERROR', '定时通知延迟时间需在 1 秒至 3650 天之间。', 400);
    }
    const created = this.now();
    const due = created + delay;
    // A single committed statement replaces the previous deadline, including any old lease.
    this.access(db => db.prepare(`
      INSERT OR REPLACE INTO schedules(id, delivery_id, created_ms, due_ms, wake_ms, payload)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, randomUUID(), created, due, due, JSON.stringify(parsed.data)));
    this.start();
    this.changed();
    return this.view(id, created, due, parsed.data);
  }

  cancel(id: string, expectedDue?: string): boolean {
    if (!this.exists()) return false;
    const expected = expectedDue === undefined ? null : Date.parse(expectedDue);
    const removed = this.access(db => db.prepare(
      'DELETE FROM schedules WHERE id = ? AND (? IS NULL OR due_ms = ?)'
    ).run(id.trim(), expected, expected).changes);
    this.start();
    if (removed) this.changed();
    return Boolean(removed);
  }

  cancelPrefix(prefix: string) {
    if (!this.exists()) return;
    const removed = this.access(db => db.prepare('DELETE FROM schedules WHERE instr(id, ?) = 1').run(prefix).changes);
    this.start();
    if (removed) this.changed();
  }

  list(prefix = ''): ScheduledNotificationView[] {
    if (!this.exists()) return [];
    const rows = this.access(db => db.prepare(`
      SELECT id, created_ms, due_ms, payload FROM schedules WHERE instr(id, ?) = 1 ORDER BY due_ms
    `).all(prefix));
    return rows.map(row => {
      try {
        return this.view(String(row.id), Number(row.created_ms), Number(row.due_ms),
          NotificationSendInputSchema.parse(JSON.parse(String(row.payload))));
      } catch {
        throw storageError();
      }
    });
  }

  /** Recheck wall time after sleep and system clock changes. Never pass a multi-week delay to Node. */
  start() {
    if (this.stopped || this.processing) return;
    clearTimeout(this.timer);
    if (!this.exists()) return;
    let delay = MINUTE;
    try {
      const next = this.access(db => db.prepare('SELECT min(wake_ms) AS wake FROM schedules').get()?.wake);
      if (next == null) return;
      delay = Math.min(MINUTE, Math.max(0, Number(next) - this.now()));
    } catch {
      // A temporarily inaccessible store must not prevent the server from starting.
    }
    this.timer = setTimeout(() => { void this.runDue(); }, delay);
    this.timer.unref?.();
  }

  wake(reason: 'browser' | 'settings') {
    if (this.stopped || !this.exists()) return;
    try {
      this.access(db => db.prepare('UPDATE schedules SET wake_ms = max(due_ms, ?) WHERE waiting = ? AND lease IS NULL')
        .run(this.now(), reason));
    } catch {
      // Keep the persisted deadline and retry from the normal wake-up.
    }
    this.start();
  }

  runDue(): Promise<void> {
    if (this.stopped || !this.exists()) return Promise.resolve();
    if (this.processing) return this.processing;
    this.processing = this.drain().catch(() => {
      this.unavailable = true;
    }).finally(() => {
      this.processing = undefined;
      if (this.unavailable && !this.stopped) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.start(), MINUTE);
        this.timer.unref?.();
      } else {
        this.start();
      }
    });
    return this.processing;
  }

  private async drain() {
    // Bound the batch so a backlog after a long shutdown yields to incoming requests.
    for (let i = 0; i < 25 && !this.stopped; i++) {
      const now = this.now();
      const lease = randomUUID();
      // Claim atomically across server processes. A crash leaves a recoverable lease.
      const row = this.access(db => db.prepare(`
        UPDATE schedules SET lease = ?, wake_ms = ?, waiting = NULL
        WHERE id = (SELECT id FROM schedules WHERE wake_ms <= ? ORDER BY wake_ms, due_ms LIMIT 1)
        RETURNING id, delivery_id, payload, attempts
      `).get(lease, now + LEASE_MS, now));
      if (!row) break;
      const id = String(row.id);
      const current = () => Boolean(this.access(db => db.prepare(
        'SELECT 1 FROM schedules WHERE id = ? AND lease = ?').get(id, lease)));
      let result: Awaited<ReturnType<Deliver>>;
      try {
        const input = NotificationSendInputSchema.parse(JSON.parse(String(row.payload)));
        result = await this.deliver(input, String(row.delivery_id), current);
      } catch {
        result = 'retry';
      }
      // Late completions must not remove a replacement with the same schedule ID.
      if (result === 'complete') {
        this.access(db => db.prepare('DELETE FROM schedules WHERE id = ? AND lease = ?').run(id, lease));
        this.changed();
      } else {
        const attempts = Number(row.attempts) + (result === 'retry' ? 1 : 0);
        const wait = result === 'retry' ? MINUTE * 2 ** Math.min(attempts - 1, 8) : MINUTE;
        this.access(db => db.prepare(`
          UPDATE schedules SET lease = NULL, waiting = ?, wake_ms = ?, attempts = ?
          WHERE id = ? AND lease = ?
        `).run(result, this.now() + wait, attempts, id, lease));
      }
    }
  }

  async close() {
    clearTimeout(this.timer);
    this.stopped = true;
    await this.processing;
    this.db?.close();
    this.db = undefined;
  }
}
