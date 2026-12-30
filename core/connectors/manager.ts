import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { parseCalendarOrBillFile } from '../../connectors/calendar-bills/index.js';
import {
  ingestManualChat,
  normalizeWebhookPayload,
  parseChatArchiveBuffer,
  type ManualChatInput
} from '../../connectors/chat-stream/index.js';
import { parseCreatorExportBuffer } from '../../connectors/creator-accounts/index.js';
import { parseLocalFileBuffer } from '../../connectors/local-docs/parsers.js';
import { safeIdSchema } from '../schema/ids.js';
import {
  atomicWriteJson,
  resolveSafeChild,
  withSpaceLock
} from '../schema/paths.js';
import { seedDemoSandbox } from './demo-seed.js';
import { ConnectorRegistry, createConnectorRegistry } from './registry.js';
import {
  deleteConnectorSecrets,
  isMaskedPlaceholder,
  maskSecrets,
  mergeConnectorSecrets,
  readConnectorSecrets,
  redactSecretsFromText,
  splitConfigAndSecrets
} from './secrets.js';
import {
  CONNECTOR_SCHEMA_VERSION,
  ConnectorConfigsFileSchema,
  ConnectorCursorsFileSchema,
  ConnectorNotFoundError,
  ConnectorValidationError,
  IngestedDocumentSchema,
  type ConnectorConfigRecord,
  type ConnectorConfigsFile,
  type ConnectorCursorRecord,
  type ConnectorCursorsFile,
  type ConnectorHealthSummary,
  type ConnectorSummary,
  type ConnectorSyncRunResult,
  type ConnectorSyncStats,
  type ConnectorTestResult,
  type ImportedFilePayload,
  type IngestDocumentsFn,
  type IngestedDocument,
  type IngestResult,
  type LoadedConnectorManifest
} from './types.js';

export interface SaveConnectorConfigInput {
  enabled?: boolean;
  intervalMinutes?: number;
  settings?: Record<string, unknown>;
  secrets?: Record<string, string | null | undefined>;
}

export interface SyncConnectorOptions {
  mode?: 'incremental' | 'full';
  ingestDocuments: IngestDocumentsFn;
  settingsOverride?: Record<string, unknown>;
  now?: Date;
}

export interface ConnectorManagerOptions {
  spaceDir: string;
  repoRoot?: string;
  registry?: ConnectorRegistry;
}

export class ConnectorManager {
  public readonly spaceDir: string;
  public readonly registry: ConnectorRegistry;

  constructor(options: ConnectorManagerOptions) {
    this.spaceDir = options.spaceDir;
    this.registry = options.registry ?? createConnectorRegistry(options.repoRoot);
  }

  private getConfigsFilePath(): string {
    return resolveSafeChild(this.spaceDir, 'connectors', 'configs.json');
  }

  private getCursorsFilePath(): string {
    return resolveSafeChild(this.spaceDir, 'connectors', 'cursors.json');
  }

  private async readConfigsFile(): Promise<ConnectorConfigsFile> {
    const filePath = this.getConfigsFilePath();
    try {
      const raw = await fs.readFile(filePath, 'utf-8');
      return ConnectorConfigsFileSchema.parse(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { schemaVersion: CONNECTOR_SCHEMA_VERSION, connectors: {} };
      }
      throw err;
    }
  }

  private async writeConfigsFile(data: ConnectorConfigsFile): Promise<void> {
    const filePath = this.getConfigsFilePath();
    await atomicWriteJson(filePath, data);
  }

  private async readCursorsFile(): Promise<ConnectorCursorsFile> {
    const filePath = this.getCursorsFilePath();
    try {
      const raw = await fs.readFile(filePath, 'utf-8');
      return ConnectorCursorsFileSchema.parse(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return { schemaVersion: CONNECTOR_SCHEMA_VERSION, cursors: {} };
      }
      throw err;
    }
  }

  private async writeCursorsFile(data: ConnectorCursorsFile): Promise<void> {
    const filePath = this.getCursorsFilePath();
    await atomicWriteJson(filePath, data);
  }

  private async buildSummary(
    manifest: LoadedConnectorManifest,
    configRecord: ConnectorConfigRecord | undefined,
    cursorRecord: ConnectorCursorRecord | undefined
  ): Promise<ConnectorSummary> {
    const secrets = await readConnectorSecrets(this.spaceDir, manifest.id);
    const masked = maskSecrets(secrets);
    const configured = Boolean(configRecord) || masked.hasSecret;
    const enabled = configRecord?.enabled ?? false;
    const intervalMinutes = configRecord?.intervalMinutes ?? manifest.defaultIntervalMinutes;

    // Defense in depth: strip any secret-marked keys if ever present in settings
    const { cleanSettings } = splitConfigAndSecrets(manifest, configRecord?.settings ?? {});

    let status: ConnectorSummary['status'] = 'unconfigured';
    if (configured) {
      status = cursorRecord?.lastSyncStatus ?? 'idle';
    }

    return {
      id: manifest.id,
      manifest,
      configured,
      enabled,
      intervalMinutes,
      settings: cleanSettings,
      secrets: masked,
      status,
      lastSyncAt: cursorRecord?.lastSyncAt,
      lastError: cursorRecord?.lastError,
      lastStats: cursorRecord?.lastStats,
      totalSyncedDocs: cursorRecord?.totalSyncedDocs ?? 0,
      updatedAt: configRecord?.updatedAt
    };
  }

  async listConnectors(): Promise<ConnectorSummary[]> {
    const [manifests, configsFile, cursorsFile] = await Promise.all([
      this.registry.listManifests(),
      this.readConfigsFile(),
      this.readCursorsFile()
    ]);

    return Promise.all(
      manifests.map((m) =>
        this.buildSummary(m, configsFile.connectors[m.id], cursorsFile.cursors[m.id])
      )
    );
  }

  async getConnector(connectorId: string): Promise<ConnectorSummary | null> {
    const manifest = await this.registry.getManifest(connectorId);
    if (!manifest) return null;

    const [configsFile, cursorsFile] = await Promise.all([
      this.readConfigsFile(),
      this.readCursorsFile()
    ]);
    return this.buildSummary(
      manifest,
      configsFile.connectors[connectorId],
      cursorsFile.cursors[connectorId]
    );
  }

  async getManifest(connectorId: string): Promise<LoadedConnectorManifest | null> {
    return this.registry.getManifest(connectorId);
  }

  async saveConnectorConfig(
    connectorId: string,
    input: SaveConnectorConfigInput
  ): Promise<ConnectorSummary> {
    const validId = safeIdSchema.parse(connectorId);
    const manifest = await this.registry.getManifest(validId);
    if (!manifest) {
      throw new ConnectorNotFoundError(validId);
    }

    return withSpaceLock(this.spaceDir, async () => {
      const configsFile = await this.readConfigsFile();
      const existing = configsFile.connectors[validId];

      const { cleanSettings, secretPatch } = splitConfigAndSecrets(
        manifest,
        input.settings,
        input.secrets
      );

      if (Object.keys(secretPatch).length > 0) {
        await mergeConnectorSecrets(this.spaceDir, validId, secretPatch);
      }

      const nextInterval =
        typeof input.intervalMinutes === 'number' && Number.isFinite(input.intervalMinutes)
          ? Math.max(0, Math.min(43200, Math.floor(input.intervalMinutes)))
          : existing?.intervalMinutes ?? manifest.defaultIntervalMinutes;

      const mergedSettings =
        input.settings !== undefined
          ? { ...(existing?.settings ?? {}), ...cleanSettings }
          : existing?.settings ?? {};

      // Strip any secret keys from mergedSettings defensively
      const finalCleanSettings = splitConfigAndSecrets(manifest, mergedSettings).cleanSettings;

      configsFile.connectors[validId] = {
        connectorId: validId,
        enabled: input.enabled ?? existing?.enabled ?? true,
        intervalMinutes: nextInterval,
        settings: finalCleanSettings,
        updatedAt: new Date().toISOString()
      };

      await this.writeConfigsFile(configsFile);
      const cursorsFile = await this.readCursorsFile();
      return this.buildSummary(
        manifest,
        configsFile.connectors[validId],
        cursorsFile.cursors[validId]
      );
    });
  }

  async deleteConnectorConfig(
    connectorId: string,
    options?: { deleteSecrets?: boolean; deleteCursor?: boolean }
  ): Promise<void> {
    const validId = safeIdSchema.parse(connectorId);
    await withSpaceLock(this.spaceDir, async () => {
      const configsFile = await this.readConfigsFile();
      delete configsFile.connectors[validId];
      await this.writeConfigsFile(configsFile);

      if (options?.deleteSecrets !== false) {
        await deleteConnectorSecrets(this.spaceDir, validId);
      }
      if (options?.deleteCursor) {
        const cursorsFile = await this.readCursorsFile();
        delete cursorsFile.cursors[validId];
        await this.writeCursorsFile(cursorsFile);
      }
    });
  }

  async testConnector(
    connectorId: string,
    override?: {
      settings?: Record<string, unknown>;
      secrets?: Record<string, string | null | undefined>;
    }
  ): Promise<ConnectorTestResult> {
    const validId = safeIdSchema.parse(connectorId);
    const manifest = await this.registry.getManifest(validId);
    const adapter = await this.registry.getAdapter(validId);
    if (!manifest || !adapter) {
      throw new ConnectorNotFoundError(validId);
    }

    const [configsFile, savedSecrets] = await Promise.all([
      this.readConfigsFile(),
      readConnectorSecrets(this.spaceDir, validId)
    ]);

    const savedSettings = configsFile.connectors[validId]?.settings ?? {};
    const { cleanSettings, secretPatch } = splitConfigAndSecrets(
      manifest,
      override?.settings,
      override?.secrets
    );

    const effectiveSettings = { ...savedSettings, ...cleanSettings };
    const effectiveSecrets: Record<string, string> = { ...savedSecrets };
    for (const [k, v] of Object.entries(secretPatch)) {
      if (v === null) {
        delete effectiveSecrets[k];
      } else if (typeof v === 'string' && v.length > 0 && !isMaskedPlaceholder(v)) {
        effectiveSecrets[k] = v;
      }
    }

    try {
      const res = await adapter.testConnection(effectiveSettings, effectiveSecrets, {
        spaceDir: this.spaceDir,
        cursor: ['agent-logs', 'local-docs', 'chat-stream', 'calendar-bills', 'creator-accounts'].includes(validId)
          ? (await this.readCursorsFile()).cursors[validId]?.cursor
          : undefined
      });
      return {
        ...res,
        summary: redactSecretsFromText(res.summary, effectiveSecrets),
        hint: res.hint ? redactSecretsFromText(res.hint, effectiveSecrets) : undefined
      };
    } catch (err) {
      const msg = redactSecretsFromText(
        err instanceof Error ? err.message : String(err),
        effectiveSecrets
      );
      return {
        ok: false,
        summary: `连通测试异常：${msg}`
      };
    }
  }

  private validateDocuments(connectorId: string, docs: IngestedDocument[]): IngestedDocument[] {
    const valid: IngestedDocument[] = [];
    for (const doc of docs) {
      const normalized = {
        ...doc,
        connectorId
      };
      valid.push(IngestedDocumentSchema.parse(normalized));
    }
    return valid;
  }

  private async recordSyncStats(
    connectorId: string,
    update: {
      cursor?: Record<string, unknown>;
      status: 'ok' | 'error';
      error?: string;
      stats: ConnectorSyncStats;
      syncedAt: string;
      incrementSyncedDocs: number;
    }
  ): Promise<void> {
    await withSpaceLock(this.spaceDir, async () => {
      const cursorsFile = await this.readCursorsFile();
      const prev = cursorsFile.cursors[connectorId];
      cursorsFile.cursors[connectorId] = {
        connectorId,
        cursor: update.cursor ?? prev?.cursor ?? {},
        lastSyncAt: update.syncedAt,
        lastSyncStatus: update.status,
        lastError: update.status === 'error' ? update.error : undefined,
        lastStats: update.stats,
        totalSyncedDocs: (prev?.totalSyncedDocs ?? 0) + update.incrementSyncedDocs
      };
      await this.writeCursorsFile(cursorsFile);
    });
  }

  async syncConnector(
    connectorId: string,
    options: SyncConnectorOptions
  ): Promise<ConnectorSyncRunResult> {
    const validId = safeIdSchema.parse(connectorId);
    const manifest = await this.registry.getManifest(validId);
    const adapter = await this.registry.getAdapter(validId);
    if (!manifest || !adapter) {
      throw new ConnectorNotFoundError(validId);
    }

    const mode = options.mode ?? 'incremental';
    const now = options.now ?? new Date();
    const startedMs = Date.now();

    const [configsFile, cursorsFile, secrets] = await Promise.all([
      this.readConfigsFile(),
      this.readCursorsFile(),
      readConnectorSecrets(this.spaceDir, validId)
    ]);

    const savedSettings = configsFile.connectors[validId]?.settings ?? {};
    const overrideClean = options.settingsOverride
      ? splitConfigAndSecrets(manifest, options.settingsOverride).cleanSettings
      : {};
    const effectiveSettings = { ...savedSettings, ...overrideClean };
    const currentCursor =
      mode === 'full' ? {} : cursorsFile.cursors[validId]?.cursor ?? {};

    try {
      const output = await adapter.sync(effectiveSettings, secrets, currentCursor, {
        spaceDir: this.spaceDir,
        connectorId: validId,
        mode,
        now
      });

      const validatedDocs = this.validateDocuments(validId, output.documents);
      const ingestRes: IngestResult =
        validatedDocs.length > 0
          ? await options.ingestDocuments(validatedDocs)
          : { added: 0, updated: 0, skipped: 0 };

      const durationMs = Math.max(0, Date.now() - startedMs);
      const stats: ConnectorSyncStats = {
        fetched: output.fetchedCount ?? validatedDocs.length,
        added: ingestRes.added,
        updated: ingestRes.updated,
        skipped: ingestRes.skipped,
        filteredNoise: output.filteredNoise,
        durationMs
      };
      const syncedAt = now.toISOString();

      await this.recordSyncStats(validId, {
        cursor: output.nextCursor,
        status: 'ok',
        stats,
        syncedAt,
        incrementSyncedDocs: ingestRes.added
      });

      return {
        ok: true,
        connectorId: validId,
        mode,
        syncedAt,
        stats,
        summary: redactSecretsFromText(
          output.summary ?? `同步完成：新增 ${ingestRes.added} 篇，更新 ${ingestRes.updated} 篇`,
          secrets
        )
      };
    } catch (err) {
      const durationMs = Math.max(0, Date.now() - startedMs);
      const syncedAt = now.toISOString();
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeError = redactSecretsFromText(rawMsg, secrets);
      const stats: ConnectorSyncStats = {
        fetched: 0,
        added: 0,
        updated: 0,
        skipped: 0,
        durationMs
      };

      await this.recordSyncStats(validId, {
        status: 'error',
        error: safeError,
        stats,
        syncedAt,
        incrementSyncedDocs: 0
      });

      return {
        ok: false,
        connectorId: validId,
        mode,
        syncedAt,
        stats,
        summary: `同步失败：${safeError}`,
        error: safeError
      };
    }
  }

  async ingestManualChat(
    input: ManualChatInput,
    ingestDocuments: IngestDocumentsFn,
    now: Date = new Date()
  ): Promise<{ document: IngestedDocument; result: IngestResult }> {
    const doc = ingestManualChat(input, now);
    const validated = this.validateDocuments('chat-stream', [doc]);
    const result = await ingestDocuments(validated);
    await this.recordSyncStats('chat-stream', {
      status: 'ok',
      stats: { fetched: 1, added: result.added, updated: result.updated, skipped: result.skipped },
      syncedAt: now.toISOString(),
      incrementSyncedDocs: result.added
    });
    return { document: validated[0], result };
  }

  async ingestChatWebhook(
    rawPayload: unknown,
    ingestDocuments: IngestDocumentsFn,
    options?: { providedToken?: string; now?: Date }
  ): Promise<{ documents: IngestedDocument[]; result: IngestResult }> {
    const [configsFile, secrets] = await Promise.all([
      this.readConfigsFile(),
      readConnectorSecrets(this.spaceDir, 'chat-stream')
    ]);
    const settings = configsFile.connectors['chat-stream']?.settings ?? {};

    if (settings.enableWebhook === false) {
      throw new ConnectorValidationError('chat-stream 本机 Webhook 已被用户禁用');
    }

    const expectedToken = secrets.webhookToken;
    if (expectedToken && expectedToken.length > 0) {
      const provided = options?.providedToken ?? '';
      const a = Buffer.from(expectedToken, 'utf-8');
      const b = Buffer.from(provided, 'utf-8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        throw new ConnectorValidationError('Webhook 校验令牌无效（X-CZero-Webhook-Token 不匹配）');
      }
    }

    const now = options?.now ?? new Date();
    const docs = normalizeWebhookPayload(rawPayload, {
      defaultTitle:
        typeof settings.defaultChatTitle === 'string' ? settings.defaultChatTitle : undefined,
      groupWindowMinutes:
        typeof settings.groupWindowMinutes === 'number' ? settings.groupWindowMinutes : undefined,
      now
    });

    const validated = this.validateDocuments('chat-stream', docs);
    const result =
      validated.length > 0
        ? await ingestDocuments(validated)
        : { added: 0, updated: 0, skipped: 0 };

    await this.recordSyncStats('chat-stream', {
      status: 'ok',
      stats: {
        fetched: validated.length,
        added: result.added,
        updated: result.updated,
        skipped: result.skipped
      },
      syncedAt: now.toISOString(),
      incrementSyncedDocs: result.added
    });

    return { documents: validated, result };
  }

  async importFiles(
    connectorId: string,
    files: ImportedFilePayload[],
    ingestDocuments: IngestDocumentsFn,
    now: Date = new Date()
  ): Promise<{ documents: IngestedDocument[]; result: IngestResult }> {
    const validId = safeIdSchema.parse(connectorId);
    const manifest = await this.registry.getManifest(validId);
    if (!manifest) {
      throw new ConnectorNotFoundError(validId);
    }
    if (!manifest.supportsFileImport) {
      throw new ConnectorValidationError(`连接器 "${validId}" 不支持直接文件导入`);
    }

    const configsFile = await this.readConfigsFile();
    const settings = configsFile.connectors[validId]?.settings ?? {};
    const nowIso = now.toISOString();
    const allDocs: IngestedDocument[] = [];

    for (const f of files) {
      const buf = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content, 'utf-8');
      if (validId === 'creator-accounts') {
        const parsed = parseCreatorExportBuffer(f.filename, buf, {
          accountHandle:
            typeof settings.accountHandle === 'string' ? settings.accountHandle : undefined,
          nowIso
        });
        allDocs.push(...parsed.documents);
      } else if (validId === 'chat-stream') {
        const docs = parseChatArchiveBuffer(f.filename, buf, {
          defaultTitle:
            typeof settings.defaultChatTitle === 'string' ? settings.defaultChatTitle : undefined,
          groupWindowMinutes:
            typeof settings.groupWindowMinutes === 'number'
              ? settings.groupWindowMinutes
              : undefined,
          nowIso
        });
        allDocs.push(...docs);
      } else if (validId === 'calendar-bills') {
        const docs = parseCalendarOrBillFile(f.filename, buf, {
          emitPerTransaction: settings.emitPerTransaction !== false
        });
        allDocs.push(...docs);
      } else if (validId === 'local-docs') {
        const parsed = parseLocalFileBuffer(f.filename, buf, nowIso);
        const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
        allDocs.push({
          connectorId: 'local-docs',
          sourceType: parsed.sourceType,
          externalId: `import:${f.filename}:${hash}`,
          title: parsed.title,
          content: parsed.content,
          author: parsed.author,
          occurredAt: parsed.occurredAt ?? nowIso,
          tags: parsed.tags,
          meta: { ...parsed.meta, importedFilename: f.filename }
        });
      }
    }

    const validated = this.validateDocuments(validId, allDocs);
    const result =
      validated.length > 0
        ? await ingestDocuments(validated)
        : { added: 0, updated: 0, skipped: 0 };

    await this.recordSyncStats(validId, {
      status: 'ok',
      stats: {
        fetched: validated.length,
        added: result.added,
        updated: result.updated,
        skipped: result.skipped
      },
      syncedAt: nowIso,
      incrementSyncedDocs: result.added
    });

    return { documents: validated, result };
  }

  async seedDemoData(
    ingestDocuments: IngestDocumentsFn,
    options?: { referenceDate?: Date }
  ) {
    return seedDemoSandbox(ingestDocuments, options);
  }

  async getHealthSummary(): Promise<ConnectorHealthSummary> {
    const list = await this.listConnectors();
    let configuredCount = 0;
    let enabledCount = 0;
    let healthyCount = 0;
    let errorCount = 0;
    let totalSyncedDocs = 0;
    let latestSyncAt: string | undefined;

    for (const c of list) {
      if (c.configured) configuredCount += 1;
      if (c.enabled) enabledCount += 1;
      if (c.status === 'ok') healthyCount += 1;
      if (c.status === 'error') errorCount += 1;
      totalSyncedDocs += c.totalSyncedDocs;
      if (c.lastSyncAt && (!latestSyncAt || c.lastSyncAt > latestSyncAt)) {
        latestSyncAt = c.lastSyncAt;
      }
    }

    return {
      totalConnectors: list.length,
      configuredCount,
      enabledCount,
      healthyCount,
      errorCount,
      totalSyncedDocs,
      lastSyncAt: latestSyncAt,
      connectors: list.map((c) => ({
        id: c.id,
        name: c.manifest.name,
        category: c.manifest.category,
        enabled: c.enabled,
        status: c.status,
        intervalMinutes: c.intervalMinutes,
        lastSyncAt: c.lastSyncAt,
        lastError: c.lastError,
        totalSyncedDocs: c.totalSyncedDocs,
        hasSecret: c.secrets.hasSecret
      }))
    };
  }

  async getDueConnectors(now: Date = new Date()): Promise<ConnectorSummary[]> {
    const list = await this.listConnectors();
    const nowMs = now.getTime();
    return list.filter((c) => {
      if (!c.enabled || c.intervalMinutes <= 0) return false;
      if (!c.lastSyncAt) return true;
      const lastMs = Date.parse(c.lastSyncAt);
      if (!Number.isFinite(lastMs)) return true;
      return nowMs - lastMs >= c.intervalMinutes * 60_000;
    });
  }
}

export function createConnectorManager(
  spaceDir: string,
  repoRoot?: string
): ConnectorManager {
  return new ConnectorManager({ spaceDir, repoRoot });
}
