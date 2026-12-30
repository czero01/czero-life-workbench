import { z } from 'zod';

export interface ConnectorScheduleItem {
  connectorId: string;
  enabled: boolean;
  intervalMinutes: number;
  lastSyncedAt?: string | null;
}

export type SyncTriggerSource = 'scheduled' | 'catchup' | 'manual';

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

export const SchedulerRunLogSchema = z.object({
  id: z.string().min(1),
  layer: z.literal('sync').default('sync'),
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
  connectorStates: z.record(z.string(), ConnectorSchedulerRecordSchema).default({}),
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
  tickIntervalMs?: number;
  now?: () => Date;
  onEvent?: (event: SchedulerLifecycleEvent) => void;
}
