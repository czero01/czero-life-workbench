import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {
  atomicWriteJson,
  resolveSafeChild,
  withSpaceLock
} from '../schema/paths.js';
import {
  AutopilotBriefingConfigSchema,
  AutopilotBriefingPatchSchema,
  SchedulerStateSchema,
  type AutopilotBriefingConfig,
  type AutopilotBriefingPatch,
  type BriefingOutcome,
  type BriefingTriggerSource,
  type ConnectorScheduleItem,
  type ConnectorSyncOutcome,
  type SchedulerLifecycleEvent,
  type SchedulerRunLog,
  type SchedulerState,
  type SyncTriggerSource,
  type TieredSchedulerOptions
} from './types.js';

const SCHEDULER_STATE_FILENAME = 'scheduler-state.json';
const MAX_RECENT_LOGS = 50;
const DEFAULT_TICK_INTERVAL_MS = 60_000;

function formatLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseHourMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  return Number(hStr) * 60 + Number(mStr);
}

function makeLogId(): string {
  return `log-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

function pickLatestIso(a?: string | null, b?: string | null): string | null {
  const aMs = a ? Date.parse(a) : Number.NaN;
  const bMs = b ? Date.parse(b) : Number.NaN;
  if (Number.isNaN(aMs) && Number.isNaN(bMs)) return null;
  if (Number.isNaN(aMs)) return b ?? null;
  if (Number.isNaN(bMs)) return a ?? null;
  return aMs >= bMs ? a! : b!;
}

export class TieredScheduler {
  private readonly options: TieredSchedulerOptions;
  private readonly inFlightConnectors = new Set<string>();
  private briefingInFlight = false;
  private tickTimer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(options: TieredSchedulerOptions) {
    this.options = options;
  }

  private now(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  private emit(event: SchedulerLifecycleEvent): void {
    try {
      this.options.onEvent?.(event);
    } catch {
      // Never let listener errors crash the scheduler loop
    }
  }

  private createDefaultState(): SchedulerState {
    const nowDate = this.now();
    const autopilot = AutopilotBriefingConfigSchema.parse(
      this.options.defaultAutopilot ?? {}
    );
    return {
      schemaVersion: '1.0.0',
      updatedAt: nowDate.toISOString(),
      autopilot,
      connectorStates: {},
      briefing: {
        dateKey: formatLocalDateKey(nowDate),
        dailyRunCount: 0,
        lastBriefingAt: null,
        lastBriefingStatus: 'idle',
        triggeredWindowsToday: []
      },
      recentLogs: []
    };
  }

  private rolloverDateIfNeeded(state: SchedulerState, nowDate: Date): void {
    const today = formatLocalDateKey(nowDate);
    if (state.briefing.dateKey !== today) {
      state.briefing.dateKey = today;
      state.briefing.dailyRunCount = 0;
      state.briefing.triggeredWindowsToday = [];
    }
  }

  private async readStateUnlocked(): Promise<SchedulerState> {
    const statePath = resolveSafeChild(
      this.options.spaceDir,
      SCHEDULER_STATE_FILENAME
    );
    try {
      const raw = await fs.readFile(statePath, 'utf-8');
      const parsed = SchedulerStateSchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        const state = parsed.data;
        this.rolloverDateIfNeeded(state, this.now());
        return state;
      }
      return this.createDefaultState();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return this.createDefaultState();
      }
      throw err;
    }
  }

  private async mutateState<T>(
    mutator: (state: SchedulerState) => T | Promise<T>
  ): Promise<T> {
    return withSpaceLock(this.options.spaceDir, async () => {
      const state = await this.readStateUnlocked();
      const result = await mutator(state);
      state.updatedAt = this.now().toISOString();
      if (state.recentLogs.length > MAX_RECENT_LOGS) {
        state.recentLogs = state.recentLogs.slice(0, MAX_RECENT_LOGS);
      }
      const statePath = resolveSafeChild(
        this.options.spaceDir,
        SCHEDULER_STATE_FILENAME
      );
      await atomicWriteJson(statePath, state);
      return result;
    });
  }

  private appendLog(state: SchedulerState, entry: Omit<SchedulerRunLog, 'id'>): void {
    state.recentLogs.unshift({
      id: makeLogId(),
      ...entry
    });
    if (state.recentLogs.length > MAX_RECENT_LOGS) {
      state.recentLogs = state.recentLogs.slice(0, MAX_RECENT_LOGS);
    }
  }

  async getState(): Promise<SchedulerState> {
    return withSpaceLock(this.options.spaceDir, async () =>
      this.readStateUnlocked()
    );
  }

  async updateAutopilotConfig(
    patch: AutopilotBriefingPatch
  ): Promise<AutopilotBriefingConfig> {
    const validatedPatch = AutopilotBriefingPatchSchema.parse(patch);
    const updated = await this.mutateState((state) => {
      const next = AutopilotBriefingConfigSchema.parse({
        ...state.autopilot,
        ...validatedPatch
      });
      state.autopilot = next;
      return next;
    });
    this.emit({
      type: 'config_updated',
      autopilot: updated,
      timestamp: this.now().toISOString()
    });
    return updated;
  }

  isRunning(): boolean {
    return this.running;
  }

  isConnectorInFlight(connectorId: string): boolean {
    return this.inFlightConnectors.has(connectorId);
  }

  isBriefingInFlight(): boolean {
    return this.briefingInFlight;
  }

  /**
   * Synchronize a connector's persisted scheduler metadata (e.g. after saving
   * intervalMinutes / enabled settings, deleting config, or finishing a manual sync)
   * so `scheduler-state.json` immediately reflects the updated nextDueAt cadence.
   */
  async syncConnectorScheduleState(
    connectorId: string,
    options: {
      enabled: boolean;
      intervalMinutes: number;
      lastSyncedAt?: string | null;
      lastStatus?: 'idle' | 'running' | 'success' | 'skipped' | 'error';
      lastAdded?: number;
      lastUpdated?: number;
      lastError?: string;
      remove?: boolean;
    }
  ): Promise<void> {
    const nowDate = this.now();
    await this.mutateState((state) => {
      if (options.remove) {
        delete state.connectorStates[connectorId];
        return;
      }

      const prev = state.connectorStates[connectorId];
      const effectiveLastSync = pickLatestIso(
        options.lastSyncedAt ?? null,
        prev?.lastSyncedAt ?? null
      );

      let nextDueAt: string | null = null;
      if (options.enabled && options.intervalMinutes > 0) {
        const baseMs = effectiveLastSync
          ? Date.parse(effectiveLastSync)
          : nowDate.getTime();
        const safeBaseMs = Number.isNaN(baseMs) ? nowDate.getTime() : baseMs;
        nextDueAt = new Date(
          safeBaseMs + options.intervalMinutes * 60_000
        ).toISOString();
      }

      state.connectorStates[connectorId] = {
        connectorId,
        lastSyncedAt: effectiveLastSync,
        lastAttemptAt:
          options.lastSyncedAt ?? prev?.lastAttemptAt ?? effectiveLastSync,
        lastStatus: options.lastStatus ?? prev?.lastStatus ?? 'idle',
        lastAdded: options.lastAdded ?? prev?.lastAdded ?? 0,
        lastUpdated: options.lastUpdated ?? prev?.lastUpdated ?? 0,
        ...(options.lastError !== undefined
          ? { lastError: options.lastError }
          : options.lastStatus === 'success'
            ? {}
            : prev?.lastError
              ? { lastError: prev.lastError }
              : {}),
        nextDueAt
      };
    });
  }

  /**
   * Layer A (0 AI tokens): Execute a single connector incremental sync with strict
   * non-overlapping concurrency protection per connectorId.
   */
  async triggerConnectorSync(
    connectorId: string,
    options?: { trigger?: SyncTriggerSource; intervalMinutes?: number }
  ): Promise<ConnectorSyncOutcome> {
    const trigger: SyncTriggerSource = options?.trigger ?? 'manual';
    const startedMs = Date.now();

    // Synchronous overlap guard BEFORE any await
    if (this.inFlightConnectors.has(connectorId)) {
      const outcome: ConnectorSyncOutcome = {
        connectorId,
        status: 'skipped',
        trigger,
        reason: 'already_running',
        added: 0,
        updated: 0,
        skipped: 0,
        durationMs: 0,
        summary: `连接器 ${connectorId} 正在同步中，已跳过重复调度。`
      };
      this.emit({
        type: 'connector_sync_skipped',
        outcome,
        timestamp: this.now().toISOString()
      });
      return outcome;
    }

    this.inFlightConnectors.add(connectorId);
    const startIso = this.now().toISOString();

    this.emit({
      type: 'connector_sync_started',
      connectorId,
      trigger,
      timestamp: startIso
    });

    try {
      await this.mutateState((state) => {
        const prev = state.connectorStates[connectorId];
        state.connectorStates[connectorId] = {
          connectorId,
          lastSyncedAt: prev?.lastSyncedAt ?? null,
          lastAttemptAt: startIso,
          lastStatus: 'running',
          lastAdded: prev?.lastAdded ?? 0,
          lastUpdated: prev?.lastUpdated ?? 0,
          nextDueAt: prev?.nextDueAt ?? null
        };
      });

      const execResult = await this.options.runConnectorSync(connectorId, {
        trigger
      });
      const finishDate = this.now();
      const finishIso = finishDate.toISOString();
      const durationMs = Math.max(0, Date.now() - startedMs);
      const nextDueAt =
        options?.intervalMinutes && options.intervalMinutes > 0
          ? new Date(
              finishDate.getTime() + options.intervalMinutes * 60_000
            ).toISOString()
          : null;

      if (execResult.ok) {
        const summary =
          execResult.summary ??
          `新增 ${execResult.added} 条、更新 ${execResult.updated} 条`;
        const outcome: ConnectorSyncOutcome = {
          connectorId,
          status: 'success',
          trigger,
          added: execResult.added,
          updated: execResult.updated,
          skipped: execResult.skipped ?? 0,
          durationMs,
          summary
        };

        await this.mutateState((state) => {
          state.connectorStates[connectorId] = {
            connectorId,
            lastSyncedAt: finishIso,
            lastAttemptAt: finishIso,
            lastStatus: 'success',
            lastAdded: execResult.added,
            lastUpdated: execResult.updated,
            nextDueAt
          };
          this.appendLog(state, {
            layer: 'sync',
            targetId: connectorId,
            trigger,
            status: 'success',
            summary,
            timestamp: finishIso,
            durationMs
          });
        });

        this.emit({
          type: 'connector_sync_completed',
          outcome,
          timestamp: finishIso
        });
        return outcome;
      }

      const errorMessage = execResult.error ?? '连接器同步返回失败状态';
      const outcome: ConnectorSyncOutcome = {
        connectorId,
        status: 'error',
        trigger,
        added: execResult.added ?? 0,
        updated: execResult.updated ?? 0,
        skipped: execResult.skipped ?? 0,
        durationMs,
        error: errorMessage,
        summary: errorMessage
      };

      await this.mutateState((state) => {
        const prev = state.connectorStates[connectorId];
        state.connectorStates[connectorId] = {
          connectorId,
          lastSyncedAt: prev?.lastSyncedAt ?? null,
          lastAttemptAt: finishIso,
          lastStatus: 'error',
          lastAdded: prev?.lastAdded ?? 0,
          lastUpdated: prev?.lastUpdated ?? 0,
          lastError: errorMessage,
          nextDueAt
        };
        this.appendLog(state, {
          layer: 'sync',
          targetId: connectorId,
          trigger,
          status: 'error',
          summary: errorMessage,
          timestamp: finishIso,
          durationMs
        });
      });

      this.emit({
        type: 'connector_sync_failed',
        outcome,
        timestamp: finishIso
      });
      return outcome;
    } catch (err) {
      const finishIso = this.now().toISOString();
      const durationMs = Math.max(0, Date.now() - startedMs);
      const errorMessage = err instanceof Error ? err.message : String(err);
      const outcome: ConnectorSyncOutcome = {
        connectorId,
        status: 'error',
        trigger,
        added: 0,
        updated: 0,
        skipped: 0,
        durationMs,
        error: errorMessage,
        summary: errorMessage
      };

      await this.mutateState((state) => {
        const prev = state.connectorStates[connectorId];
        state.connectorStates[connectorId] = {
          connectorId,
          lastSyncedAt: prev?.lastSyncedAt ?? null,
          lastAttemptAt: finishIso,
          lastStatus: 'error',
          lastAdded: prev?.lastAdded ?? 0,
          lastUpdated: prev?.lastUpdated ?? 0,
          lastError: errorMessage,
          nextDueAt: prev?.nextDueAt ?? null
        };
        this.appendLog(state, {
          layer: 'sync',
          targetId: connectorId,
          trigger,
          status: 'error',
          summary: errorMessage,
          timestamp: finishIso,
          durationMs
        });
      });

      this.emit({
        type: 'connector_sync_failed',
        outcome,
        timestamp: finishIso
      });
      return outcome;
    } finally {
      this.inFlightConnectors.delete(connectorId);
    }
  }

  private isConnectorDue(
    schedule: ConnectorScheduleItem,
    state: SchedulerState,
    nowMs: number
  ): boolean {
    if (!schedule.enabled || schedule.intervalMinutes <= 0) {
      return false;
    }
    const stored = state.connectorStates[schedule.connectorId];
    const effectiveLastSync = pickLatestIso(
      schedule.lastSyncedAt,
      stored?.lastSyncedAt
    );
    if (!effectiveLastSync) {
      return true;
    }
    const lastMs = Date.parse(effectiveLastSync);
    if (Number.isNaN(lastMs)) {
      return true;
    }
    return nowMs - lastMs >= schedule.intervalMinutes * 60_000;
  }

  /**
   * Startup catch-up check: runs incremental sync for any enabled connector whose
   * lastSyncedAt is older than its intervalMinutes (or has never synced).
   */
  async runStartupCatchUp(): Promise<ConnectorSyncOutcome[]> {
    const state = await this.getState();
    const schedules = await this.options.getConnectorSchedules();
    const nowMs = this.now().getTime();

    const due = schedules.filter((item) => this.isConnectorDue(item, state, nowMs));
    if (due.length === 0) {
      return [];
    }

    return Promise.all(
      due.map((item) =>
        this.triggerConnectorSync(item.connectorId, {
          trigger: 'catchup',
          intervalMinutes: item.intervalMinutes
        })
      )
    );
  }

  /**
   * Layer B (CLI quota protected): Trigger a cross-source Jarvis briefing.
   * Respects daily circuit breaker (`maxDailyRuns`) and new-document gate (`onlyWhenNewDocs`)
   * unless `force: true` is explicitly passed.
   */
  async triggerBriefingNow(options?: {
    force?: boolean;
    trigger?: BriefingTriggerSource;
    windowKey?: string;
  }): Promise<BriefingOutcome> {
    const trigger: BriefingTriggerSource = options?.trigger ?? 'manual';
    const force = options?.force === true;
    const startedMs = Date.now();

    if (this.briefingInFlight) {
      const state = await this.getState();
      const outcome: BriefingOutcome = {
        status: 'skipped',
        trigger,
        reason: 'already_running',
        dailyRunCount: state.briefing.dailyRunCount,
        maxDailyRuns: state.autopilot.maxDailyRuns,
        durationMs: 0,
        summary: '今日简报正在生成中，已跳过重复触发。'
      };
      this.emit({
        type: 'briefing_skipped',
        outcome,
        timestamp: this.now().toISOString()
      });
      return outcome;
    }

    this.briefingInFlight = true;
    try {
      const state = await this.getState();
      const nowIso = this.now().toISOString();

      // 1. Daily CLI quota circuit breaker
      if (!force && state.briefing.dailyRunCount >= state.autopilot.maxDailyRuns) {
        const summary = `今日已达 CLI 巡航上限（${state.briefing.dailyRunCount}/${state.autopilot.maxDailyRuns} 次），已熔断省额度。`;
        const outcome: BriefingOutcome = {
          status: 'skipped',
          trigger,
          reason: 'daily_cap_reached',
          dailyRunCount: state.briefing.dailyRunCount,
          maxDailyRuns: state.autopilot.maxDailyRuns,
          durationMs: Date.now() - startedMs,
          summary
        };
        await this.mutateState((s) => {
          s.briefing.lastBriefingStatus = 'skipped';
          s.briefing.lastBriefingSummary = summary;
          this.appendLog(s, {
            layer: 'briefing',
            targetId: 'jarvis-briefing',
            trigger,
            status: 'skipped',
            reason: 'daily_cap_reached',
            summary,
            timestamp: nowIso,
            durationMs: outcome.durationMs
          });
        });
        this.emit({ type: 'briefing_skipped', outcome, timestamp: nowIso });
        return outcome;
      }

      // 2. New-document gate (skip waking CLI when KB has no new items since last briefing)
      let newDocCount: number | undefined;
      if (!force && state.autopilot.onlyWhenNewDocs && this.options.hasNewDocsSince) {
        const check = await this.options.hasNewDocsSince(
          state.briefing.lastBriefingAt
        );
        newDocCount = check.newDocCount;
        if (!check.hasNewDocs) {
          const summary = '自上次晨报以来知识库无新增文档，已跳过唤醒本机 CLI（0 额度消耗）。';
          const outcome: BriefingOutcome = {
            status: 'skipped',
            trigger,
            reason: 'no_new_docs',
            dailyRunCount: state.briefing.dailyRunCount,
            maxDailyRuns: state.autopilot.maxDailyRuns,
            newDocCount: check.newDocCount ?? 0,
            durationMs: Date.now() - startedMs,
            summary
          };
          await this.mutateState((s) => {
            s.briefing.lastBriefingStatus = 'skipped';
            s.briefing.lastBriefingSummary = summary;
            this.appendLog(s, {
              layer: 'briefing',
              targetId: 'jarvis-briefing',
              trigger,
              status: 'skipped',
              reason: 'no_new_docs',
              summary,
              timestamp: nowIso,
              durationMs: outcome.durationMs
            });
          });
          this.emit({ type: 'briefing_skipped', outcome, timestamp: nowIso });
          return outcome;
        }
      }

      if (!this.options.runBriefing) {
        const outcome: BriefingOutcome = {
          status: 'skipped',
          trigger,
          reason: 'no_runner_configured',
          dailyRunCount: state.briefing.dailyRunCount,
          maxDailyRuns: state.autopilot.maxDailyRuns,
          durationMs: Date.now() - startedMs,
          summary: '尚未配置本机 CLI 简报执行器。'
        };
        this.emit({ type: 'briefing_skipped', outcome, timestamp: nowIso });
        return outcome;
      }

      // 3. Reserve quota slot & execute CLI briefing
      this.emit({
        type: 'briefing_started',
        trigger,
        timestamp: nowIso
      });

      const nextCount = await this.mutateState((s) => {
        this.rolloverDateIfNeeded(s, this.now());
        s.briefing.dailyRunCount += 1;
        s.briefing.lastBriefingStatus = 'running';
        return s.briefing.dailyRunCount;
      });

      const execResult = await this.options.runBriefing({
        trigger,
        lastBriefingAt: state.briefing.lastBriefingAt,
        config: state.autopilot
      });
      const finishIso = this.now().toISOString();
      const durationMs = execResult.durationMs ?? Math.max(0, Date.now() - startedMs);

      if (execResult.ok) {
        const summary = execResult.summary ?? '今日跨源晨报已更新至工作台。';
        const outcome: BriefingOutcome = {
          status: 'success',
          trigger,
          dailyRunCount: nextCount,
          maxDailyRuns: state.autopilot.maxDailyRuns,
          newDocCount,
          summary,
          durationMs
        };
        await this.mutateState((s) => {
          s.briefing.lastBriefingAt = finishIso;
          s.briefing.lastBriefingStatus = 'success';
          s.briefing.lastBriefingSummary = summary;
          s.briefing.lastBriefingError = undefined;
          this.appendLog(s, {
            layer: 'briefing',
            targetId: 'jarvis-briefing',
            trigger,
            status: 'success',
            summary,
            timestamp: finishIso,
            durationMs
          });
        });
        this.emit({ type: 'briefing_completed', outcome, timestamp: finishIso });
        return outcome;
      }

      const errorMsg = execResult.error ?? '简报生成失败';
      const outcome: BriefingOutcome = {
        status: 'error',
        trigger,
        dailyRunCount: nextCount,
        maxDailyRuns: state.autopilot.maxDailyRuns,
        newDocCount,
        error: errorMsg,
        summary: errorMsg,
        durationMs
      };
      await this.mutateState((s) => {
        s.briefing.lastBriefingStatus = 'error';
        s.briefing.lastBriefingError = errorMsg;
        s.briefing.lastBriefingSummary = errorMsg;
        this.appendLog(s, {
          layer: 'briefing',
          targetId: 'jarvis-briefing',
          trigger,
          status: 'error',
          summary: errorMsg,
          timestamp: finishIso,
          durationMs
        });
      });
      this.emit({ type: 'briefing_failed', outcome, timestamp: finishIso });
      return outcome;
    } catch (err) {
      const finishIso = this.now().toISOString();
      const durationMs = Math.max(0, Date.now() - startedMs);
      const errorMsg = err instanceof Error ? err.message : String(err);
      const currentState = await this.getState();
      const outcome: BriefingOutcome = {
        status: 'error',
        trigger,
        dailyRunCount: currentState.briefing.dailyRunCount,
        maxDailyRuns: currentState.autopilot.maxDailyRuns,
        error: errorMsg,
        summary: errorMsg,
        durationMs
      };
      await this.mutateState((s) => {
        s.briefing.lastBriefingStatus = 'error';
        s.briefing.lastBriefingError = errorMsg;
        this.appendLog(s, {
          layer: 'briefing',
          targetId: 'jarvis-briefing',
          trigger,
          status: 'error',
          summary: errorMsg,
          timestamp: finishIso,
          durationMs
        });
      });
      this.emit({ type: 'briefing_failed', outcome, timestamp: finishIso });
      return outcome;
    } finally {
      this.briefingInFlight = false;
    }
  }

  /**
   * Single scheduler evaluation tick: checks Layer A due connectors and Layer B
   * daily autopilot windows. Safe to call directly in tests or on interval timer.
   */
  async tick(): Promise<{
    connectorOutcomes: ConnectorSyncOutcome[];
    briefingOutcome: BriefingOutcome | null;
  }> {
    const state = await this.getState();
    const nowDate = this.now();
    const nowMs = nowDate.getTime();

    // Layer A: due connectors (0 AI tokens)
    const schedules = await this.options.getConnectorSchedules();
    const dueConnectors = schedules.filter(
      (item) =>
        !this.inFlightConnectors.has(item.connectorId) &&
        this.isConnectorDue(item, state, nowMs)
    );

    const connectorOutcomes = await Promise.all(
      dueConnectors.map((item) =>
        this.triggerConnectorSync(item.connectorId, {
          trigger: 'scheduled',
          intervalMinutes: item.intervalMinutes
        })
      )
    );

    // Layer B: optional low-frequency daily autopilot
    let briefingOutcome: BriefingOutcome | null = null;
    const freshState = await this.getState();
    if (freshState.autopilot.enabled) {
      const nowMins = nowDate.getHours() * 60 + nowDate.getMinutes();
      const grace = freshState.autopilot.windowGraceMinutes;
      const matchingWindow = freshState.autopilot.scheduleHours.find((hhmm) => {
        if (freshState.briefing.triggeredWindowsToday.includes(hhmm)) {
          return false;
        }
        const winMins = parseHourMinutes(hhmm);
        return nowMins >= winMins && nowMins < winMins + grace;
      });

      if (matchingWindow) {
        await this.mutateState((s) => {
          this.rolloverDateIfNeeded(s, nowDate);
          if (!s.briefing.triggeredWindowsToday.includes(matchingWindow)) {
            s.briefing.triggeredWindowsToday.push(matchingWindow);
          }
        });
        briefingOutcome = await this.triggerBriefingNow({
          trigger: 'scheduled',
          windowKey: matchingWindow
        });
      }
    }

    return { connectorOutcomes, briefingOutcome };
  }

  /**
   * Start background polling and run immediate startup catch-up check for Layer A.
   */
  async start(options?: { runCatchUp?: boolean }): Promise<ConnectorSyncOutcome[]> {
    if (this.running) {
      return [];
    }
    this.running = true;

    const intervalMs = this.options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    if (intervalMs > 0) {
      this.tickTimer = setInterval(() => {
        void this.tick();
      }, intervalMs);
      this.tickTimer.unref();
    }

    if (options?.runCatchUp !== false) {
      return this.runStartupCatchUp();
    }
    return [];
  }

  stop(): void {
    this.running = false;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }
}

export function createTieredScheduler(
  options: TieredSchedulerOptions
): TieredScheduler {
  return new TieredScheduler(options);
}
