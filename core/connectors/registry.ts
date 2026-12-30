import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { agentLogsAdapter } from '../../connectors/agent-logs/index.js';
import { calendarBillsAdapter } from '../../connectors/calendar-bills/index.js';
import { chatStreamAdapter } from '../../connectors/chat-stream/index.js';
import { creatorAccountsAdapter } from '../../connectors/creator-accounts/index.js';
import { emailImapAdapter } from '../../connectors/email-imap/index.js';
import { industryRadarAdapter } from '../../connectors/industry-radar/index.js';
import { localDocsAdapter } from '../../connectors/local-docs/index.js';
import { workCollabAdapter } from '../../connectors/work-collab/index.js';
import { safeIdSchema } from '../schema/ids.js';
import { resolveRepoRoot, resolveSafeChild, SecurityError } from '../schema/paths.js';
import {
  ConnectorManifestSchema,
  type ConnectorAdapter,
  type LoadedConnectorManifest
} from './types.js';

export const OFFICIAL_CONNECTOR_IDS = [
  'email-imap',
  'local-docs',
  'agent-logs',
  'industry-radar',
  'creator-accounts',
  'work-collab',
  'chat-stream',
  'calendar-bills'
] as const;

export type OfficialConnectorId = (typeof OFFICIAL_CONNECTOR_IDS)[number];

const BUILTIN_ADAPTERS: Record<string, ConnectorAdapter> = {
  'email-imap': emailImapAdapter,
  'local-docs': localDocsAdapter,
  'agent-logs': agentLogsAdapter,
  'industry-radar': industryRadarAdapter,
  'creator-accounts': creatorAccountsAdapter,
  'work-collab': workCollabAdapter,
  'chat-stream': chatStreamAdapter,
  'calendar-bills': calendarBillsAdapter
};

export interface RegistryLoadWarning {
  dir: string;
  reason: string;
}

export class ConnectorRegistry {
  private readonly repoRoot: string;
  private manifests = new Map<string, LoadedConnectorManifest>();
  private installedAdapters = new Map<string, ConnectorAdapter>();
  private warnings: RegistryLoadWarning[] = [];
  private loaded = false;

  constructor(repoRoot?: string) {
    this.repoRoot = repoRoot ? path.resolve(repoRoot) : resolveRepoRoot(import.meta.url);
  }

  getConnectorsRoot(): string {
    return path.join(this.repoRoot, 'connectors');
  }

  getInstalledRoot(): string {
    return path.join(this.repoRoot, 'connectors', 'installed');
  }

  private async loadFromDirectory(
    baseDir: string,
    source: 'official' | 'installed',
    officialIds: Set<string>
  ): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(baseDir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (source === 'official' && entry.name === 'installed') continue;

      if (!safeIdSchema.safeParse(entry.name).success) {
        this.warnings.push({
          dir: path.join(baseDir, entry.name),
          reason: `Directory name "${entry.name}" is not a valid safeId`
        });
        continue;
      }

      if (source === 'installed' && officialIds.has(entry.name)) {
        this.warnings.push({
          dir: path.join(baseDir, entry.name),
          reason: `Installed connector "${entry.name}" collides with an official connector ID`
        });
        continue;
      }

      let dirPath: string;
      let manifestPath: string;
      try {
        dirPath = resolveSafeChild(baseDir, entry.name);
        manifestPath = resolveSafeChild(dirPath, 'connector.json');
      } catch (err) {
        this.warnings.push({
          dir: path.join(baseDir, entry.name),
          reason: err instanceof Error ? err.message : String(err)
        });
        continue;
      }

      let raw: string;
      try {
        raw = await fs.readFile(manifestPath, 'utf-8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          this.warnings.push({ dir: dirPath, reason: 'Missing connector.json' });
          continue;
        }
        throw err;
      }

      try {
        const parsedJson = JSON.parse(raw) as unknown;
        const manifest = ConnectorManifestSchema.parse(parsedJson);
        if (manifest.id !== entry.name) {
          this.warnings.push({
            dir: dirPath,
            reason: `Manifest id "${manifest.id}" does not match folder name "${entry.name}"`
          });
          continue;
        }
        if (source === 'installed' && officialIds.has(manifest.id)) {
          this.warnings.push({
            dir: dirPath,
            reason: `Installed connector "${manifest.id}" collides with an official connector ID`
          });
          continue;
        }

        this.manifests.set(manifest.id, {
          ...manifest,
          source,
          dirPath
        });
        if (source === 'official') {
          officialIds.add(manifest.id);
        }
      } catch (err) {
        this.warnings.push({
          dir: dirPath,
          reason: `Invalid connector.json: ${err instanceof Error ? err.message : String(err)}`
        });
      }
    }
  }

  async reload(): Promise<void> {
    this.manifests.clear();
    this.installedAdapters.clear();
    this.warnings = [];

    const officialIds = new Set<string>();
    await this.loadFromDirectory(this.getConnectorsRoot(), 'official', officialIds);
    await this.loadFromDirectory(this.getInstalledRoot(), 'installed', officialIds);
    this.loaded = true;
  }

  private async ensureLoaded(): Promise<void> {
    if (!this.loaded) {
      await this.reload();
    }
  }

  async listManifests(): Promise<LoadedConnectorManifest[]> {
    await this.ensureLoaded();
    const order = new Map<string, number>(
      OFFICIAL_CONNECTOR_IDS.map((id, idx) => [id, idx])
    );

    return Array.from(this.manifests.values()).sort((a, b) => {
      const oa = order.has(a.id) ? order.get(a.id)! : 1000;
      const ob = order.has(b.id) ? order.get(b.id)! : 1000;
      if (oa !== ob) return oa - ob;
      return a.id.localeCompare(b.id);
    });
  }

  async getManifest(connectorId: string): Promise<LoadedConnectorManifest | null> {
    await this.ensureLoaded();
    if (!safeIdSchema.safeParse(connectorId).success) return null;
    return this.manifests.get(connectorId) ?? null;
  }

  async getWarnings(): Promise<RegistryLoadWarning[]> {
    await this.ensureLoaded();
    return [...this.warnings];
  }

  async getAdapter(connectorId: string): Promise<ConnectorAdapter | null> {
    await this.ensureLoaded();
    const manifest = this.manifests.get(connectorId);
    if (!manifest) return null;

    if (manifest.source === 'official' && BUILTIN_ADAPTERS[connectorId]) {
      return BUILTIN_ADAPTERS[connectorId];
    }

    const cached = this.installedAdapters.get(connectorId);
    if (cached) return cached;

    if (manifest.entry) {
      const entryPath = resolveSafeChild(manifest.dirPath, manifest.entry);
      const [realDir, realEntry] = await Promise.all([
        fs.realpath(manifest.dirPath),
        fs.realpath(entryPath)
      ]);
      const dirPrefix = realDir.endsWith(path.sep) ? realDir : realDir + path.sep;
      if (!realEntry.startsWith(dirPrefix)) {
        throw new SecurityError(
          `Installed connector "${connectorId}" entry symlink escapes plugin directory`
        );
      }

      const fileUrl = pathToFileURL(realEntry).href;
      let mod: Record<string, unknown>;
      try {
        mod = (await import(/* @vite-ignore */ fileUrl)) as Record<string, unknown>;
      } catch (firstErr) {
        // Vitest/Vite SSR loader enforces fs.allow on temp dirs; fallback to Node 22.12+/24 require(esm)
        try {
          const req = createRequire(import.meta.url);
          mod = req(realEntry) as Record<string, unknown>;
        } catch {
          throw firstErr;
        }
      }
      const adapterCandidate =
        (mod.default && typeof mod.default === 'object' ? (mod.default as Record<string, unknown>) : null) ??
        mod;

      if (
        typeof adapterCandidate.testConnection === 'function' &&
        typeof adapterCandidate.sync === 'function'
      ) {
        const loaded: ConnectorAdapter = {
          id: manifest.id,
          testConnection: adapterCandidate.testConnection as ConnectorAdapter['testConnection'],
          sync: adapterCandidate.sync as ConnectorAdapter['sync']
        };
        this.installedAdapters.set(connectorId, loaded);
        return loaded;
      }
      throw new Error(
        `Installed connector "${connectorId}" entry "${manifest.entry}" must export testConnection() and sync()`
      );
    }

    // Manifest-only external plugin (e.g. pushes via Watch Folder or Loopback Webhook)
    const passiveAdapter: ConnectorAdapter = {
      id: manifest.id,
      async testConnection() {
        return {
          ok: true,
          summary: `外置插件「${manifest.name}」清单已加载（外部推送/无独立同步入口模式）。`
        };
      },
      async sync(_settings, _secrets, cursor) {
        return {
          documents: [],
          nextCursor: cursor,
          fetchedCount: 0,
          summary: `外置插件「${manifest.name}」未声明本地拉取入口，请通过外部脚本或 Watch Folder 投递数据。`
        };
      }
    };
    this.installedAdapters.set(connectorId, passiveAdapter);
    return passiveAdapter;
  }
}

export function createConnectorRegistry(repoRoot?: string): ConnectorRegistry {
  return new ConnectorRegistry(repoRoot);
}
