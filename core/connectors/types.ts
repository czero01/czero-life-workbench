import { z } from 'zod';
import { safeIdSchema } from '../schema/ids.js';

export const CONNECTOR_SCHEMA_VERSION = '2.0.0' as const;

export const IngestedDocumentSchema = z.object({
  connectorId: safeIdSchema,
  sourceType: z.string().min(1).max(64),
  externalId: z.string().min(1).max(512),
  title: z.string().min(1).max(300),
  content: z.string().min(1),
  author: z.string().max(160).optional(),
  participants: z.array(z.string().min(1).max(160)).max(200).optional(),
  occurredAt: z.string().min(4).max(64),
  tags: z.array(z.string().min(1).max(80)).max(64).optional(),
  sourceUrl: z.string().max(1024).optional(),
  meta: z.record(z.unknown()).optional()
});

export type IngestedDocument = z.infer<typeof IngestedDocumentSchema>;

export interface IngestResult {
  added: number;
  updated: number;
  skipped: number;
  docIds?: string[];
  changedDocIds?: string[];
}

export type IngestDocumentsFn = (docs: IngestedDocument[]) => Promise<IngestResult>;

export const WizardFieldTypeSchema = z.enum([
  'text',
  'password',
  'select',
  'textarea',
  'number',
  'checkbox',
  'path',
  'tags'
]);

export type WizardFieldType = z.infer<typeof WizardFieldTypeSchema>;

export const WizardFieldOptionSchema = z.object({
  value: z.string().min(1),
  label: z.string().min(1),
  description: z.string().max(240).optional()
});

export type WizardFieldOption = z.infer<typeof WizardFieldOptionSchema>;

export const WizardShowWhenSchema = z.object({
  field: z.string().min(1),
  equals: z.union([z.string(), z.boolean(), z.array(z.string())])
});

export const WizardFieldSchema = z.object({
  key: z
    .string()
    .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/, 'Field key must be a valid identifier'),
  label: z.string().min(1).max(100),
  type: WizardFieldTypeSchema,
  required: z.boolean().optional(),
  secret: z.boolean().optional(),
  placeholder: z.string().max(240).optional(),
  helpText: z.string().max(500).optional(),
  defaultValue: z
    .union([z.string(), z.number(), z.boolean(), z.array(z.string())])
    .optional(),
  options: z.array(WizardFieldOptionSchema).optional(),
  showWhen: WizardShowWhenSchema.optional()
});

export type WizardField = z.infer<typeof WizardFieldSchema>;

export const WizardHelpLinkSchema = z.object({
  label: z.string().min(1).max(120),
  url: z.string().url()
});

export type WizardHelpLink = z.infer<typeof WizardHelpLinkSchema>;

export const WizardStepSchema = z.object({
  id: safeIdSchema,
  title: z.string().min(1).max(100),
  description: z.string().min(1).max(800),
  helpLinks: z.array(WizardHelpLinkSchema).optional(),
  tips: z.array(z.string().min(1).max(400)).optional(),
  fields: z.array(WizardFieldSchema).default([])
});

export type WizardStep = z.infer<typeof WizardStepSchema>;

export const WizardConfigSchema = z.object({
  intro: z.string().min(1).max(600),
  steps: z.array(WizardStepSchema).min(1).max(8)
});

export type WizardConfig = z.infer<typeof WizardConfigSchema>;

export const ConnectorCategorySchema = z.enum([
  'email',
  'knowledge',
  'radar',
  'creator',
  'collab',
  'chat',
  'life',
  'custom'
]);

export type ConnectorCategory = z.infer<typeof ConnectorCategorySchema>;

export const ConnectorPhaseSchema = z.enum(['P1', 'P2', 'community']);
export type ConnectorPhase = z.infer<typeof ConnectorPhaseSchema>;

export const ConnectorManifestSchema = z.object({
  schemaVersion: z.string().default(CONNECTOR_SCHEMA_VERSION),
  id: safeIdSchema,
  name: z.string().min(1).max(80),
  icon: z.string().min(1).max(16),
  category: ConnectorCategorySchema,
  phase: ConnectorPhaseSchema,
  description: z.string().min(1).max(400),
  tagline: z.string().min(1).max(160),
  complianceNote: z.string().max(600).optional(),
  defaultIntervalMinutes: z.number().int().min(0).max(43200).default(60),
  supportsWebhook: z.boolean().optional(),
  supportsFileImport: z.boolean().optional(),
  entry: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,120}\.(mjs|js)$/)
    .refine((val) => !val.includes('..') && !val.startsWith('/'), 'Entry must be a safe relative path')
    .optional(),
  wizard: WizardConfigSchema
});

export type ConnectorManifest = z.infer<typeof ConnectorManifestSchema>;

export interface LoadedConnectorManifest extends ConnectorManifest {
  source: 'official' | 'installed';
  dirPath: string;
}

export const ConnectorConfigRecordSchema = z.object({
  connectorId: safeIdSchema,
  enabled: z.boolean().default(false),
  intervalMinutes: z.number().int().min(0).max(43200).default(60),
  settings: z.record(z.unknown()).default({}),
  updatedAt: z.string()
});

export type ConnectorConfigRecord = z.infer<typeof ConnectorConfigRecordSchema>;

export const ConnectorConfigsFileSchema = z.object({
  schemaVersion: z.string().default(CONNECTOR_SCHEMA_VERSION),
  connectors: z.record(ConnectorConfigRecordSchema).default({})
});

export type ConnectorConfigsFile = z.infer<typeof ConnectorConfigsFileSchema>;

export const ConnectorSyncStatsSchema = z.object({
  fetched: z.number().int().min(0),
  added: z.number().int().min(0),
  updated: z.number().int().min(0),
  skipped: z.number().int().min(0),
  filteredNoise: z.number().int().min(0).optional(),
  durationMs: z.number().int().min(0).optional()
});

export type ConnectorSyncStats = z.infer<typeof ConnectorSyncStatsSchema>;

export const ConnectorCursorRecordSchema = z.object({
  connectorId: safeIdSchema,
  cursor: z.record(z.unknown()).default({}),
  lastSyncAt: z.string().optional(),
  lastSyncStatus: z.enum(['idle', 'ok', 'error']).default('idle'),
  lastError: z.string().optional(),
  lastStats: ConnectorSyncStatsSchema.optional(),
  totalSyncedDocs: z.number().int().min(0).default(0)
});

export type ConnectorCursorRecord = z.infer<typeof ConnectorCursorRecordSchema>;

export const ConnectorCursorsFileSchema = z.object({
  schemaVersion: z.string().default(CONNECTOR_SCHEMA_VERSION),
  cursors: z.record(ConnectorCursorRecordSchema).default({})
});

export type ConnectorCursorsFile = z.infer<typeof ConnectorCursorsFileSchema>;

export interface MaskedSecretFieldSummary {
  hasSecret: boolean;
  maskedPreview: string;
}

export interface MaskedSecretsSummary {
  hasSecret: boolean;
  maskedPreview: string;
  keys: Record<string, MaskedSecretFieldSummary>;
}

export interface ConnectorTestResult {
  ok: boolean;
  summary: string;
  hint?: string;
  details?: Record<string, unknown>;
}

export interface ConnectorSyncContext {
  spaceDir: string;
  connectorId: string;
  mode: 'incremental' | 'full';
  now: Date;
}

export interface ConnectorSyncOutput {
  documents: IngestedDocument[];
  nextCursor: Record<string, unknown>;
  fetchedCount?: number;
  filteredNoise?: number;
  summary?: string;
}

export interface ConnectorAdapter {
  readonly id: string;
  testConnection(
    settings: Record<string, unknown>,
    secrets: Record<string, string>,
    context: { spaceDir: string; cursor?: Record<string, unknown> }
  ): Promise<ConnectorTestResult>;
  sync(
    settings: Record<string, unknown>,
    secrets: Record<string, string>,
    cursor: Record<string, unknown>,
    context: ConnectorSyncContext
  ): Promise<ConnectorSyncOutput>;
}

export interface ConnectorSummary {
  id: string;
  manifest: LoadedConnectorManifest;
  configured: boolean;
  enabled: boolean;
  intervalMinutes: number;
  settings: Record<string, unknown>;
  secrets: MaskedSecretsSummary;
  status: 'unconfigured' | 'idle' | 'ok' | 'error';
  lastSyncAt?: string;
  lastError?: string;
  lastStats?: ConnectorSyncStats;
  totalSyncedDocs: number;
  updatedAt?: string;
}

export interface ConnectorSyncRunResult {
  ok: boolean;
  connectorId: string;
  mode: 'incremental' | 'full';
  syncedAt: string;
  stats: ConnectorSyncStats;
  summary: string;
  error?: string;
}

export interface ConnectorHealthSummary {
  totalConnectors: number;
  configuredCount: number;
  enabledCount: number;
  healthyCount: number;
  errorCount: number;
  totalSyncedDocs: number;
  lastSyncAt?: string;
  connectors: Array<{
    id: string;
    name: string;
    category: ConnectorCategory;
    enabled: boolean;
    status: ConnectorSummary['status'];
    intervalMinutes: number;
    lastSyncAt?: string;
    lastError?: string;
    totalSyncedDocs: number;
    hasSecret: boolean;
  }>;
}

export interface ImportedFilePayload {
  filename: string;
  content: Buffer | string;
}

export class ConnectorNotFoundError extends Error {
  constructor(connectorId: string) {
    super(`Connector "${connectorId}" not found in registry`);
    this.name = 'ConnectorNotFoundError';
  }
}

export class ConnectorValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConnectorValidationError';
  }
}

export function getManifestSecretKeys(manifest: ConnectorManifest): Set<string> {
  const keys = new Set<string>();
  for (const step of manifest.wizard.steps) {
    for (const field of step.fields) {
      if (field.secret === true || field.type === 'password') {
        keys.add(field.key);
      }
    }
  }
  return keys;
}
