import { z } from 'zod';
import { CliAdapterIdSchema } from '../agent-bridge/types.js';

export const HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const AutopilotBriefingConfigSchema = z.object({
  enabled: z.boolean().default(false),
  scheduleHours: z
    .array(z.string().regex(HHMM_REGEX, 'Schedule hour must use 24h HH:MM format'))
    .min(1)
    .max(6)
    .default(['08:00']),
  maxDailyRuns: z.number().int().min(1).max(10).default(2),
  onlyWhenNewDocs: z.boolean().default(true),
  preferredAdapter: CliAdapterIdSchema.optional(),
  windowGraceMinutes: z.number().int().min(5).max(360).default(60),
  briefingPrompt: z.string().max(4000).optional()
});

export type AutopilotBriefingConfig = z.infer<typeof AutopilotBriefingConfigSchema>;

export const AutopilotBriefingPatchSchema = AutopilotBriefingConfigSchema.partial();
export type AutopilotBriefingPatch = z.infer<typeof AutopilotBriefingPatchSchema>;

export interface ConnectorScheduleItem {
  connectorId: string;
  enabled: boolean;
  intervalMinutes: number;
  lastSyncedAt?: string | null;
}

export type SyncTriggerSource = 'scheduled' | 'catchup' | 'manual';
export type BriefingTriggerSource = 'manual' | 'scheduled';

export interface ConnectorSyncExecutionResult {
  ok: boolean;
  added: number;
  updated: number;
  skipped?: number;
  summary?: string;
  error?: string;
}

export interface ConnectorSyncOutcome {
  connectorId: string;
  status: 'success' | 'skipped' | 'error';
  trigger: SyncTriggerSource;
  reason?: 'already_running' | 'disabled';
  added: number;
  updated: number;
  skipped: number;
  durationMs: number;
  summary?: string;
  error?: string;
}

export interface NewDocsCheckResult {
  hasNewDocs: boolean;
  newDocCount?: number;
}

export interface BriefingExecutionResult {
  ok: boolean;
  summary?: string;
  error?: string;
  adapterId?: string;
  durationMs?: number;
}

export interface BriefingOutcome {
  status: 'success' | 'skipped' | 'error';
  trigger: BriefingTriggerSource;
  reason?:
    | 'already_running'
    | 'daily_cap_reached'
    | 'no_new_docs'
    | 'no_runner_configured';
  dailyRunCount: number;
  maxDailyRuns: number;
  newDocCount?: number;
  summary?: string;
  error?: string;
  durationMs: number;
}

export const ConnectorSchedulerRecordSchema = z.object({
  connectorId: z.string().min(1),
  lastSyncedAt: z.string().nullable().default(null),
  lastAttemptAt: z.string().nullable().default(null),
  lastStatus: z.enum(['idle', 'running', 'success', 'skipped', 'error']).default('idle'),
  lastAdded: z.number().int().min(0).default(0),
  lastUpdated: z.number().int().min(0).default(0),
  lastError: z.string().optional(),
  nextDueAt: z.string().nullable().default(null)
});

export type ConnectorSchedulerRecord = z.infer<typeof ConnectorSchedulerRecordSchema>;

export const BriefingSchedulerStateSchema = z.object({
  dateKey: z.string(),
  dailyRunCount: z.number().int().min(0).default(0),
  lastBriefingAt: z.string().nullable().default(null),
  lastBriefingStatus: z
    .enum(['idle', 'running', 'success', 'skipped', 'error'])
    .default('idle'),
  lastBriefingSummary: z.string().optional(),
  lastBriefingError: z.string().optional(),
  triggeredWindowsToday: z.array(z.string()).default([])
});

export type BriefingSchedulerState = z.infer<typeof BriefingSchedulerStateSchema>;

export const SchedulerRunLogSchema = z.object({
  id: z.string().min(1),
  layer: z.enum(['sync', 'briefing']),
  targetId: z.string().min(1),
  trigger: z.enum(['scheduled', 'catchup', 'manual']),
  status: z.enum(['success', 'skipped', 'error']),
  reason: z.string().optional(),
  summary: z.string(),
  timestamp: z.string(),
  durationMs: z.number().min(0)
});

export type SchedulerRunLog = z.infer<typeof SchedulerRunLogSchema>;

export const SchedulerStateSchema = z.object({
  schemaVersion: z.string().default('1.0.0'),
  updatedAt: z.string(),
  autopilot: AutopilotBriefingConfigSchema,
  connectorStates: z.record(z.string(), ConnectorSchedulerRecordSchema).default({}),
  briefing: BriefingSchedulerStateSchema,
  recentLogs: z.array(SchedulerRunLogSchema).default([])
});

export type SchedulerState = z.infer<typeof SchedulerStateSchema>;

export type SchedulerLifecycleEvent =
  | {
      type: 'connector_sync_started';
      connectorId: string;
      trigger: SyncTriggerSource;
      timestamp: string;
    }
  | {
      type: 'connector_sync_completed';
      outcome: ConnectorSyncOutcome;
      timestamp: string;
    }
  | {
      type: 'connector_sync_skipped';
      outcome: ConnectorSyncOutcome;
      timestamp: string;
    }
  | {
      type: 'connector_sync_failed';
      outcome: ConnectorSyncOutcome;
      timestamp: string;
    }
  | {
      type: 'briefing_started';
      trigger: BriefingTriggerSource;
      timestamp: string;
    }
  | {
      type: 'briefing_completed';
      outcome: BriefingOutcome;
      timestamp: string;
    }
  | {
      type: 'briefing_skipped';
      outcome: BriefingOutcome;
      timestamp: string;
    }
  | {
      type: 'briefing_failed';
      outcome: BriefingOutcome;
      timestamp: string;
    }
  | {
      type: 'config_updated';
      autopilot: AutopilotBriefingConfig;
      timestamp: string;
    };

export interface TieredSchedulerOptions {
  spaceDir: string;
  getConnectorSchedules: () =>
    | Promise<ConnectorScheduleItem[]>
    | ConnectorScheduleItem[];
  runConnectorSync: (
    connectorId: string,
    ctx: { trigger: SyncTriggerSource }
  ) => Promise<ConnectorSyncExecutionResult>;
  hasNewDocsSince?: (
    sinceIso: string | null
  ) => Promise<NewDocsCheckResult> | NewDocsCheckResult;
  runBriefing?: (ctx: {
    trigger: BriefingTriggerSource;
    lastBriefingAt: string | null;
    config: AutopilotBriefingConfig;
  }) => Promise<BriefingExecutionResult>;
  defaultAutopilot?: Partial<AutopilotBriefingConfig>;
  tickIntervalMs?: number;
  now?: () => Date;
  onEvent?: (event: SchedulerLifecycleEvent) => void;
}
