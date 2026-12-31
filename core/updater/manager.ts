import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { MCP_STABLE_ENTRYPOINT_SEGMENTS } from '../mcp-server/contract.js';
import { migrateSpace, snapshotSpace } from '../migrator/index.js';
import {
  assertBundleReady, assertPluginUpgradeCompatible, checkReleasePlugins, readUpgradeManifest
} from '../plugins/compatibility.js';
import type { PluginManager } from '../plugins/index.js';
import {
  CURRENT_SCHEMA_VERSION,
  PluginManifestSchema,
  SpaceOperationError,
  compareSemver,
  isReservedOfficialPluginPrefix,
  listAvailablePluginsWithWarnings,
  resolveSafeChild
} from '../schema/index.js';
import { loadWorkbenchSnapshot } from '../server/workbench-loader.js';
import {
  computeDependenciesHash,
  sha256Hex,
  verifyPluginArtifactSignature,
  verifyReleaseArtifactSignature
} from './crypto.js';
import {
  RELEASE_INCLUDED_ROOT_FILES,
  RELEASE_INCLUDED_TOP_DIRS,
  isAllowedPluginBundlePath,
  isAllowedWorkbenchReleasePath
} from './packager.js';
import {
  maskInstanceId,
  readOrInitUpdaterRuntimeState,
  resolveUpdaterRuntimeDir,
  writeUpdaterRuntimeState
} from './state.js';
import { extractTarGzSafe } from './tar.js';
import {
  type CatalogOfficialPlugin,
  type CatalogOfficialPluginStatus,
  DEFAULT_UPDATE_API_BASE_URL,
  type GitWorktreeProtectionStatus,
  type InstalledOfficialPluginReport,
  type RemoteAnnouncement,
  type RemoteReleaseManifest,
  UPDATER_PROTOCOL_VERSION,
  type UpdateCheckRequest,
  type UpdateCheckResponse,
  UpdateCheckResponseSchema,
  type UpdateOutcomeReport,
  type UpdaterRuntimeState,
  type UpdaterStatusSnapshot
} from './types.js';

const execFileAsync = promisify(execFile);

const CHECK_TIMEOUT_MS = 4_500;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const BACKGROUND_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const STARTUP_CHECK_DELAY_MS = 2_500;

export interface UpdaterManagerOptions {
  repoRoot: string;
  spaceDir: string;
  pluginManager: PluginManager;
  apiBaseUrl?: string;
  publicKeyPem?: string;
  fetchFn?: typeof fetch;
  /** Override current Node version for deterministic tests */
  nodeVersion?: string;
  /** Override git dirty-worktree check for deterministic tests */
  inspectGitWorktree?: (repoRoot: string) => Promise<GitWorktreeProtectionStatus>;
  /** Override npm install step when dependenciesHash changes */
  runDependencyInstall?: (repoRoot: string) => Promise<void>;
  /** Returns true when an active AI chat stream or sync should defer auto-update */
  isBusy?: () => boolean;
  /** Notifies SSE clients of updater state transitions */
  onStatusChanged?: (event: {
    action: string;
    status: UpdaterStatusSnapshot;
  }) => void;
  /** Notifies server when workspace files or plugins changed */
  onWorkbenchMutated?: (reason: string) => void;
  /** Triggered after a workbench kernel update finishes and requests process restart */
  onRestartRequested?: (info: { fromVersion: string; toVersion: string }) => void;
}

export function readWorkbenchPackageJsonSync(repoRoot: string): {
  version: string;
  dependenciesHash: string;
} {
  const pkgPath = path.join(repoRoot, 'package.json');
  try {
    const raw = fsSync.readFileSync(pkgPath, 'utf-8');
    const parsed = JSON.parse(raw) as { version?: string };
    const version =
      typeof parsed.version === 'string' && parsed.version.trim()
        ? parsed.version.trim()
        : '2.0.0';
    return {
      version,
      dependenciesHash: computeDependenciesHash(raw)
    };
  } catch {
    return {
      version: '2.0.0',
      dependenciesHash: computeDependenciesHash({})
    };
  }
}

export async function defaultInspectGitWorktree(
  repoRoot: string
): Promise<GitWorktreeProtectionStatus> {
  const gitDir = path.join(repoRoot, '.git');
  if (!fsSync.existsSync(gitDir)) {
    return {
      isGitRepo: false,
      blocked: false,
      dirtyFiles: []
    };
  }

  try {
    const { stdout } = await execFileAsync(
      'git',
      ['status', '--porcelain', '--untracked-files=no'],
      {
        cwd: repoRoot,
        timeout: 3_000,
        maxBuffer: 1024 * 1024
      }
    );
    const dirtyFiles = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => line.slice(2).trim())
      .filter((file) => !file.startsWith('my-space'));

    if (dirtyFiles.length > 0) {
      return {
        isGitRepo: true,
        blocked: true,
        dirtyFiles: dirtyFiles.slice(0, 20),
        reason: `检测到本地 Git 仓库有 ${dirtyFiles.length} 个未提交源码修改（例如 ${dirtyFiles[0]}），已保护性锁定覆盖更新，防止冲掉你的本地代码；请提交或用 git pull 更新。`
      };
    }

    return {
      isGitRepo: true,
      blocked: false,
      dirtyFiles: []
    };
  } catch {
    // Git CLI not installed or inaccessible — do not block non-developer machines
    return {
      isGitRepo: true,
      blocked: false,
      dirtyFiles: []
    };
  }
}

async function defaultRunDependencyInstall(repoRoot: string): Promise<void> {
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  try {
    await execFileAsync(
      npmBin,
      ['install', '--omit=dev', '--no-audit', '--no-fund', '--fetch-timeout=25000'],
      {
        cwd: repoRoot,
        timeout: 180_000,
        maxBuffer: 8 * 1024 * 1024
      }
    );
  } catch {
    await execFileAsync(
      npmBin,
      [
        'install',
        '--omit=dev',
        '--no-audit',
        '--no-fund',
        '--registry=https://registry.npmmirror.com',
        '--fetch-timeout=30000'
      ],
      {
        cwd: repoRoot,
        timeout: 180_000,
        maxBuffer: 8 * 1024 * 1024
      }
    );
  }
}

function isAnnouncementApplicable(
  ann: RemoteAnnouncement | null,
  currentVersion: string
): RemoteAnnouncement | null {
  if (!ann) return null;
  if (ann.minVersion && compareSemver(currentVersion, ann.minVersion) < 0) {
    return null;
  }
  if (ann.maxVersion && compareSemver(currentVersion, ann.maxVersion) > 0) {
    return null;
  }
  return ann;
}

function resolveArtifactDownloadUrl(
  apiBaseUrl: string,
  item: { downloadUrl?: string; downloadPath?: string },
  fallbackQuery: string
): string {
  if (item.downloadUrl && /^https?:\/\//i.test(item.downloadUrl)) {
    return item.downloadUrl;
  }
  const cleanBase = apiBaseUrl.replace(/\/+$/, '');
  if (item.downloadPath) {
    const cleanPath = item.downloadPath.startsWith('/')
      ? item.downloadPath
      : `/${item.downloadPath}`;
    return `${cleanBase}${cleanPath}`;
  }
  return `${cleanBase}/download?${fallbackQuery}`;
}

async function copyKernelForRollback(repoRoot: string, backupRoot: string): Promise<void> {
  await fs.mkdir(backupRoot, { recursive: true });

  for (const rootFile of RELEASE_INCLUDED_ROOT_FILES) {
    const src = path.join(repoRoot, rootFile);
    if (fsSync.existsSync(src)) {
      const dest = path.join(backupRoot, rootFile);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(src, dest);
    }
  }

  const copyTreeSkippingInstalled = async (relDir: string): Promise<void> => {
    const srcDir = path.join(repoRoot, relDir);
    if (!fsSync.existsSync(srcDir)) return;
    const destDir = path.join(backupRoot, relDir);
    await fs.mkdir(destDir, { recursive: true });
    const entries = await fs.readdir(srcDir, { withFileTypes: true });
    for (const entry of entries) {
      const childRel = `${relDir}/${entry.name}`;
      if (
        (relDir === 'plugins' ||
          relDir === 'themes' ||
          relDir === 'connectors' ||
          relDir === 'packs') &&
        entry.name === 'installed'
      ) {
        continue;
      }
      if (entry.isDirectory()) {
        await copyTreeSkippingInstalled(childRel);
      } else if (entry.isFile()) {
        await fs.copyFile(path.join(srcDir, entry.name), path.join(destDir, entry.name));
      }
    }
  };

  for (const topDir of RELEASE_INCLUDED_TOP_DIRS) {
    await copyTreeSkippingInstalled(topDir);
  }
}

async function syncExtractedReleaseIntoRepo(
  extractedRoot: string,
  repoRoot: string
): Promise<void> {
  // 1. Copy root files present in extracted archive
  for (const rootFile of RELEASE_INCLUDED_ROOT_FILES) {
    const src = path.join(extractedRoot, rootFile);
    if (fsSync.existsSync(src)) {
      const dest = path.join(repoRoot, rootFile);
      await fs.copyFile(src, dest);
    }
  }

  // 2. Replace managed top directories cleanly while strictly preserving `*/installed/`
  for (const topDir of RELEASE_INCLUDED_TOP_DIRS) {
    const srcTop = path.join(extractedRoot, topDir);
    if (!fsSync.existsSync(srcTop)) continue;

    const destTop = path.join(repoRoot, topDir);
    await fs.mkdir(destTop, { recursive: true });

    const preserveInstalled =
      topDir === 'plugins' || topDir === 'themes' || topDir === 'connectors';

    // Remove outdated managed entries in destTop (except `installed` and hidden `.gitkeep`)
    const existingEntries = await fs.readdir(destTop, { withFileTypes: true });
    for (const existing of existingEntries) {
      if (preserveInstalled && existing.name === 'installed') {
        continue;
      }
      await fs.rm(path.join(destTop, existing.name), { recursive: true, force: true });
    }

    // Copy fresh entries from extracted archive
    const incomingEntries = await fs.readdir(srcTop, { withFileTypes: true });
    for (const incoming of incomingEntries) {
      if (preserveInstalled && incoming.name === 'installed') {
        continue;
      }
      await fs.cp(
        path.join(srcTop, incoming.name),
        path.join(destTop, incoming.name),
        { recursive: true, force: true }
      );
    }
  }
}

export class UpdaterManager {
  private readonly repoRoot: string;
  private readonly spaceDir: string;
  private readonly pluginManager: PluginManager;
  private readonly apiBaseUrl: string;
  private readonly publicKeyPem?: string;
  private readonly fetchFn: typeof fetch;
  private readonly nodeVersion: string;
  private readonly inspectGitFn: (repoRoot: string) => Promise<GitWorktreeProtectionStatus>;
  private readonly runDepInstallFn: (repoRoot: string) => Promise<void>;
  private readonly isBusyFn: () => boolean;
  private readonly onStatusChanged?: UpdaterManagerOptions['onStatusChanged'];
  private readonly onWorkbenchMutated?: UpdaterManagerOptions['onWorkbenchMutated'];
  private readonly onRestartRequested?: UpdaterManagerOptions['onRestartRequested'];

  private startupTimer: NodeJS.Timeout | null = null;
  private periodicTimer: NodeJS.Timeout | null = null;
  private checking = false;
  private applyingRelease = false;
  private installingPluginId: string | null = null;
  private stage: string | null = null;

  constructor(options: UpdaterManagerOptions) {
    this.repoRoot = path.resolve(options.repoRoot);
    this.spaceDir = path.resolve(options.spaceDir);
    this.pluginManager = options.pluginManager;
    this.apiBaseUrl = (
      options.apiBaseUrl?.trim() ||
      process.env.CZERO_UPDATE_API_BASE?.trim() ||
      DEFAULT_UPDATE_API_BASE_URL
    ).replace(/\/+$/, '');
    this.publicKeyPem = options.publicKeyPem;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.nodeVersion = (options.nodeVersion ?? process.versions.node).replace(/^v/, '');
    this.inspectGitFn = options.inspectGitWorktree ?? defaultInspectGitWorktree;
    this.runDepInstallFn = options.runDependencyInstall ?? defaultRunDependencyInstall;
    this.isBusyFn = options.isBusy ?? (() => false);
    this.onStatusChanged = options.onStatusChanged;
    this.onWorkbenchMutated = options.onWorkbenchMutated;
    this.onRestartRequested = options.onRestartRequested;
  }

  getCurrentVersion(): string {
    return readWorkbenchPackageJsonSync(this.repoRoot).version;
  }

  getInstallMode(): 'zip' | 'git' {
    return fsSync.existsSync(path.join(this.repoRoot, '.git')) ? 'git' : 'zip';
  }

  startBackgroundTasks(): void {
    this.stopBackgroundTasks();
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.runScheduledCheckAndMaybeAutoUpdate();
    }, STARTUP_CHECK_DELAY_MS);
    this.startupTimer.unref?.();

    this.periodicTimer = setInterval(() => {
      void this.runScheduledCheckAndMaybeAutoUpdate();
    }, BACKGROUND_CHECK_INTERVAL_MS);
    this.periodicTimer.unref?.();
  }

  stopBackgroundTasks(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  private async runScheduledCheckAndMaybeAutoUpdate(): Promise<void> {
    try {
      const status = await this.checkForUpdates();
      if (
        status.autoUpdateEnabled &&
        status.updateAvailable &&
        status.updateCompatible &&
        !this.isBusyFn() &&
        !this.applyingRelease &&
        !this.installingPluginId
      ) {
        await this.applyWorkbenchUpdate();
      }
    } catch {
      // Background checks MUST remain 100% fail-silent so offline/old clients never error
    }
  }

  private async listBuiltinPluginSummaries(): Promise<
    Array<{ id: string; name: string; description: string; enabled: boolean }>
  > {
    const scan = await listAvailablePluginsWithWarnings(this.repoRoot, this.spaceDir);
    return scan.plugins
      .filter((p) => p.source === 'official')
      .map((p) => ({
        id: p.manifest.id,
        name: p.manifest.name,
        description: p.manifest.description,
        enabled: p.enabled
      }));
  }

  private async listReportableOfficialPlugins(): Promise<InstalledOfficialPluginReport[]> {
    const scan = await listAvailablePluginsWithWarnings(this.repoRoot, this.spaceDir);
    const reports: InstalledOfficialPluginReport[] = [];
    for (const item of scan.plugins) {
      // STRICT PRIVACY BOUNDARY: ONLY report official/core prefixed public plugins.
      // NEVER report user/Agent custom plugins (`my-space/plugins/*` or non-official IDs).
      if (item.source === 'registered') continue;
      if (!isReservedOfficialPluginPrefix(item.manifest.id)) continue;
      reports.push({
        id: item.manifest.id,
        version: item.manifest.version,
        source: item.source,
        enabled: item.enabled
      });
    }
    return reports;
  }

  private async loadState(): Promise<UpdaterRuntimeState> {
    const builtins = await this.listBuiltinPluginSummaries();
    return readOrInitUpdaterRuntimeState(
      this.spaceDir,
      builtins.map((b) => b.id)
    );
  }

  private buildCheckPayload(
    state: UpdaterRuntimeState,
    officialPlugins: InstalledOfficialPluginReport[]
  ): UpdateCheckRequest {
    const currentVersion = this.getCurrentVersion();
    const installMode = this.getInstallMode();
    return {
      protocolVersion: UPDATER_PROTOCOL_VERSION,
      telemetryEnabled: state.telemetryEnabled,
      ...(state.telemetryEnabled ? { instanceId: state.instanceId } : {}),
      appVersion: currentVersion,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      osPlatform: process.platform,
      osArch: process.arch,
      nodeVersion: this.nodeVersion,
      installMode,
      officialPlugins: state.telemetryEnabled ? officialPlugins : []
    };
  }

  private async emitStatus(action: string): Promise<UpdaterStatusSnapshot> {
    const snap = await this.getStatus();
    this.onStatusChanged?.({ action, status: snap });
    return snap;
  }

  async getStatus(): Promise<UpdaterStatusSnapshot> {
    const [state, builtins, officialPlugins, gitProtection, allPluginsScan] =
      await Promise.all([
        this.loadState(),
        this.listBuiltinPluginSummaries(),
        this.listReportableOfficialPlugins(),
        this.inspectGitFn(this.repoRoot),
        listAvailablePluginsWithWarnings(this.repoRoot, this.spaceDir)
      ]);

    const currentVersion = this.getCurrentVersion();
    const installMode = this.getInstallMode();
    const telemetryPayloadPreview = this.buildCheckPayload(state, officialPlugins);

    const cache = state.lastCheckCache;
    const latestRelease: RemoteReleaseManifest | null = cache?.latestRelease ?? null;
    const updateAvailable = Boolean(
      latestRelease && compareSemver(latestRelease.version, currentVersion) > 0
    );

    let updateCompatible = true;
    let updateBlockedReason: string | null = null;

    if (updateAvailable && latestRelease) {
      if (compareSemver(this.nodeVersion, latestRelease.minNodeVersion) < 0) {
        updateCompatible = false;
        updateBlockedReason = `新版本 v${latestRelease.version} 需要 Node.js >= ${latestRelease.minNodeVersion}（当前为 v${this.nodeVersion}）。当前旧版工作台可继续正常使用，升级 Node.js 后即可一键更新。`;
      } else if (gitProtection.blocked) {
        updateCompatible = false;
        updateBlockedReason =
          gitProtection.reason ??
          '检测到本地 Git 仓库有未提交源码改动，已保护性跳过自动覆盖更新。';
      }
    }

    const localById = new Map(
      allPluginsScan.plugins.map((p) => [p.manifest.id, p])
    );

    const catalogPlugins: CatalogOfficialPluginStatus[] = [];
    let pluginUpdatesCount = 0;

    for (const remotePlugin of cache?.officialPlugins ?? []) {
      if (!isReservedOfficialPluginPrefix(remotePlugin.id)) {
        continue;
      }
      const compatibleWithWorkbench =
        compareSemver(currentVersion, remotePlugin.minWorkbenchVersion) >= 0;
      const incompatibilityReason = compatibleWithWorkbench
        ? undefined
        : `需要工作台版本 >= v${remotePlugin.minWorkbenchVersion}（当前为 v${currentVersion}）`;

      const local = localById.get(remotePlugin.id);
      let installState: CatalogOfficialPluginStatus['installState'] = 'not-installed';
      let installedVersion: string | null = null;

      if (local) {
        installedVersion = local.manifest.version;
        if (local.source === 'official') {
          installState = 'builtin';
        } else if (compareSemver(remotePlugin.version, local.manifest.version) > 0) {
          installState = 'update-available';
          if (compatibleWithWorkbench) {
            pluginUpdatesCount += 1;
          }
        } else {
          installState = 'installed';
        }
      }

      catalogPlugins.push({
        ...remotePlugin,
        installState,
        installedVersion,
        compatibleWithWorkbench,
        ...(incompatibilityReason ? { incompatibilityReason } : {})
      });
    }

    const seenSet = new Set(state.seenBuiltinPluginIds);
    const unseenNewBuiltinPlugins = builtins.filter(
      (b) => !seenSet.has(b.id) && !b.enabled
    );

    const announcement = isAnnouncementApplicable(
      cache?.announcement ?? null,
      currentVersion
    );

    return {
      currentVersion,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      nodeVersion: this.nodeVersion,
      osPlatform: process.platform,
      osArch: process.arch,
      installMode,
      apiBaseUrl: this.apiBaseUrl,
      telemetryEnabled: state.telemetryEnabled,
      autoUpdateEnabled: state.autoUpdateEnabled,
      instanceIdPreview: maskInstanceId(state.instanceId),
      telemetryPayloadPreview,
      updateAvailable,
      updateCompatible,
      updateBlockedReason,
      gitProtection,
      latestRelease,
      dismissedReleaseVersion: state.dismissedReleaseVersion,
      announcement,
      dismissedAnnouncementId: state.dismissedAnnouncementId,
      catalogPlugins,
      pluginUpdatesCount,
      unseenNewBuiltinPlugins,
      lastCheckedAt: state.lastCheckedAt,
      lastCheckError: state.lastCheckError,
      lastUpdateRecord: state.lastUpdateRecord,
      inFlight: {
        checking: this.checking,
        applyingRelease: this.applyingRelease,
        installingPluginId: this.installingPluginId,
        stage: this.stage
      }
    };
  }

  async checkForUpdates(): Promise<UpdaterStatusSnapshot> {
    if (this.checking) {
      return this.getStatus();
    }
    this.checking = true;
    this.stage = 'checking';
    try {
      const [state, officialPlugins] = await Promise.all([
        this.loadState(),
        this.listReportableOfficialPlugins()
      ]);
      const payload = this.buildCheckPayload(state, officialPlugins);

      const response = await this.fetchFn(`${this.apiBaseUrl}/check`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': `czero-life-workbench/${payload.appVersion}`
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)
      });

      if (!response.ok) {
        throw new Error(`更新服务器响应异常（HTTP ${response.status}）`);
      }

      const rawJson = await response.json();
      const parsed = UpdateCheckResponseSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new Error('更新清单格式不受当前版本支持，已安全保留现有状态');
      }

      const nextState: UpdaterRuntimeState = {
        ...state,
        lastCheckedAt: new Date().toISOString(),
        lastCheckError: null,
        lastCheckCache: parsed.data
      };
      await writeUpdaterRuntimeState(this.spaceDir, nextState);
    } catch (err) {
      const state = await this.loadState();
      await writeUpdaterRuntimeState(this.spaceDir, {
        ...state,
        lastCheckedAt: new Date().toISOString(),
        lastCheckError:
          err instanceof Error ? err.message : '无法连接更新服务，本地功能不受任何影响'
      });
    } finally {
      this.checking = false;
      this.stage = null;
    }

    return this.emitStatus('checked');
  }

  async updatePreferences(patch: {
    telemetryEnabled?: boolean;
    autoUpdateEnabled?: boolean;
  }): Promise<UpdaterStatusSnapshot> {
    const state = await this.loadState();
    const nextState: UpdaterRuntimeState = {
      ...state,
      ...(patch.telemetryEnabled !== undefined
        ? { telemetryEnabled: patch.telemetryEnabled }
        : {}),
      ...(patch.autoUpdateEnabled !== undefined
        ? { autoUpdateEnabled: patch.autoUpdateEnabled }
        : {})
    };
    await writeUpdaterRuntimeState(this.spaceDir, nextState);
    return this.emitStatus('preferences-updated');
  }

  async dismissNotice(input: {
    releaseVersion?: string | null;
    announcementId?: string | null;
    acknowledgeLastUpdate?: boolean;
    markBuiltinPluginsSeen?: boolean;
  }): Promise<UpdaterStatusSnapshot> {
    const [state, builtins] = await Promise.all([
      this.loadState(),
      this.listBuiltinPluginSummaries()
    ]);

    const nextSeen = input.markBuiltinPluginsSeen
      ? [...new Set([...state.seenBuiltinPluginIds, ...builtins.map((b) => b.id)])]
      : state.seenBuiltinPluginIds;

    const nextRecord =
      input.acknowledgeLastUpdate && state.lastUpdateRecord
        ? { ...state.lastUpdateRecord, acknowledged: true }
        : state.lastUpdateRecord;

    await writeUpdaterRuntimeState(this.spaceDir, {
      ...state,
      ...(input.releaseVersion !== undefined
        ? { dismissedReleaseVersion: input.releaseVersion }
        : {}),
      ...(input.announcementId !== undefined
        ? { dismissedAnnouncementId: input.announcementId }
        : {}),
      seenBuiltinPluginIds: nextSeen,
      lastUpdateRecord: nextRecord
    });

    return this.emitStatus('notice-dismissed');
  }

  private async sendOutcomeReportSilent(
    state: UpdaterRuntimeState,
    event: UpdateOutcomeReport['event'],
    details: {
      fromVersion?: string;
      toVersion: string;
      pluginId?: string;
      errorCode?: string;
    }
  ): Promise<void> {
    try {
      const payload: UpdateOutcomeReport = {
        protocolVersion: UPDATER_PROTOCOL_VERSION,
        telemetryEnabled: state.telemetryEnabled,
        ...(state.telemetryEnabled ? { instanceId: state.instanceId } : {}),
        event,
        ...(details.fromVersion ? { fromVersion: details.fromVersion } : {}),
        toVersion: details.toVersion,
        ...(details.pluginId ? { pluginId: details.pluginId } : {}),
        osPlatform: process.platform,
        ...(details.errorCode ? { errorCode: details.errorCode } : {})
      };
      await this.fetchFn(`${this.apiBaseUrl}/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(3_500)
      });
    } catch {
      // Outcome reporting is 100% best-effort & fail-silent
    }
  }

  private async fetchArchiveBuffer(downloadEndpoint: string): Promise<Buffer> {
    const res = await this.fetchFn(downloadEndpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/gzip, application/octet-stream, application/json'
      },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
    });
    if (!res.ok) {
      throw new SpaceOperationError(
        'UPDATE_DOWNLOAD_FAILED',
        `下载更新包失败（HTTP ${res.status}）`,
        { statusCode: 502 }
      );
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json')) {
      const meta = (await res.json()) as { downloadUrl?: string; error?: string };
      if (!meta.downloadUrl) {
        throw new SpaceOperationError(
          'UPDATE_DOWNLOAD_FAILED',
          meta.error || '更新服务未返回有效下载地址',
          { statusCode: 502 }
        );
      }
      const cosRes = await this.fetchFn(meta.downloadUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
      });
      if (!cosRes.ok) {
        throw new SpaceOperationError(
          'UPDATE_DOWNLOAD_FAILED',
          `拉取更新文件失败（HTTP ${cosRes.status}）`,
          { statusCode: 502 }
        );
      }
      return Buffer.from(await cosRes.arrayBuffer());
    }

    return Buffer.from(await res.arrayBuffer());
  }

  async applyWorkbenchUpdate(): Promise<{
    ok: true;
    fromVersion: string;
    toVersion: string;
    backupDir: string | null;
    newPluginIds: string[];
    linkedAgentsRequiringMcpReconnect: string[];
    restarting: boolean;
  }> {
    if (this.applyingRelease || this.installingPluginId) {
      throw new SpaceOperationError(
        'UPDATE_IN_PROGRESS',
        '正在执行另一项更新任务，请稍候。',
        { statusCode: 409 }
      );
    }

    this.applyingRelease = true;
    this.stage = 'preparing';

    try {
      let status = await this.getStatus();
      if (!status.latestRelease) {
        status = await this.checkForUpdates();
      }

      const release = status.latestRelease;
      const fromVersion = this.getCurrentVersion();
      if (!release || compareSemver(release.version, fromVersion) <= 0) {
        throw new SpaceOperationError(
          'ALREADY_UP_TO_DATE',
          `当前已是最新版本（v${fromVersion}）。`,
          { statusCode: 400 }
        );
      }

      if (compareSemver(this.nodeVersion, release.minNodeVersion) < 0) {
        throw new SpaceOperationError(
          'NODE_VERSION_TOO_LOW',
          `升级至 v${release.version} 需要 Node.js >= ${release.minNodeVersion}（当前为 v${this.nodeVersion}）。旧版本仍可正常使用。`,
          { statusCode: 409 }
        );
      }

      const gitProtection = await this.inspectGitFn(this.repoRoot);
      if (gitProtection.blocked) {
        throw new SpaceOperationError(
          'GIT_WORKTREE_DIRTY',
          gitProtection.reason ??
            '检测到本地 Git 仓库存在未提交源码修改，已拦截覆盖更新以保护你的代码。',
          { statusCode: 409 }
        );
      }

      const previousPkg = readWorkbenchPackageJsonSync(this.repoRoot);
      const preBuiltins = await this.listBuiltinPluginSummaries();
      const preBuiltinIdSet = new Set(preBuiltins.map((p) => p.id));

      const stagingRoot = path.join(
        resolveUpdaterRuntimeDir(this.spaceDir),
        'staging',
        `release-${release.version}-${Date.now()}`
      );
      const extractedDir = path.join(stagingRoot, 'extracted');
      const rollbackDir = path.join(stagingRoot, 'rollback');

      await fs.mkdir(stagingRoot, { recursive: true });

      let spaceBackupDir: string | null = null;
      let kernelSwapped = false;

      try {
        // Step 1: Download & cryptographically verify SHA-256 + Ed25519 signature BEFORE extraction
        this.stage = 'downloading';
        await this.emitStatus('stage-downloading');
        const downloadUrl = resolveArtifactDownloadUrl(
          this.apiBaseUrl,
          release,
          `kind=release&version=${encodeURIComponent(release.version)}`
        );
        const archiveBuf = await this.fetchArchiveBuffer(downloadUrl);

        if (archiveBuf.length !== release.fileSize) {
          throw new SpaceOperationError(
            'INTEGRITY_MISMATCH',
            `更新包大小校验不一致（期望 ${release.fileSize} 字节，实际 ${archiveBuf.length} 字节），已中止更新。`,
            { statusCode: 422 }
          );
        }

        const actualSha256 = sha256Hex(archiveBuf);
        if (actualSha256.toLowerCase() !== release.sha256.toLowerCase()) {
          throw new SpaceOperationError(
            'INTEGRITY_MISMATCH',
            '更新包 SHA-256 哈希校验未通过，已安全中止更新。',
            { statusCode: 422 }
          );
        }

        const sigValid = verifyReleaseArtifactSignature(
          {
            version: release.version,
            sha256: actualSha256,
            fileSize: archiveBuf.length,
            minNodeVersion: release.minNodeVersion,
            dependenciesHash: release.dependenciesHash
          },
          release.signatureBase64,
          this.publicKeyPem
        );
        if (!sigValid) {
          throw new SpaceOperationError(
            'SIGNATURE_INVALID',
            '更新包官方 Ed25519 数字签名校验失败，已拒绝解包以确保本地安全。',
            { statusCode: 422 }
          );
        }

        // Step 2: Safe extraction into isolated staging directory + structure sanity check
        this.stage = 'verifying';
        await extractTarGzSafe(archiveBuf, extractedDir, {
          allowPath: isAllowedWorkbenchReleasePath
        });

        const stagedServerEntry = path.join(
          extractedDir,
          'dist',
          'server',
          'core',
          'server',
          'index.js'
        );
        const stagedMcpEntry = path.join(extractedDir, ...MCP_STABLE_ENTRYPOINT_SEGMENTS);
        const stagedWebEntry = path.join(extractedDir, 'dist', 'web', 'index.html');
        const stagedPkg = path.join(extractedDir, 'package.json');
        if (
          !fsSync.existsSync(stagedServerEntry) ||
          !fsSync.existsSync(stagedMcpEntry) ||
          !fsSync.existsSync(stagedWebEntry) ||
          !fsSync.existsSync(stagedPkg)
        ) {
          throw new SpaceOperationError(
            'INVALID_RELEASE_BUNDLE',
            '更新包缺少必要的编译构建产物（dist/，含服务端、MCP 入口或前端），已安全中止。',
            { statusCode: 422 }
          );
        }

        const verifyNewKernel = await checkReleasePlugins(
          this.repoRoot, this.spaceDir, extractedDir, release.version
        );

        // Step 3: Snapshot `my-space/.backups/` + backup current kernel for instant auto-rollback
        this.stage = 'backing-up';
        await this.emitStatus('stage-backing-up');
        if (fsSync.existsSync(path.join(this.spaceDir, 'profile.json'))) {
          const snap = await snapshotSpace(this.spaceDir);
          spaceBackupDir = snap.backupDir;
        }
        await copyKernelForRollback(this.repoRoot, rollbackDir);

        // Step 4: Swap managed kernel & built-in plugin files (preserving my-space & */installed)
        this.stage = 'applying';
        await this.emitStatus('stage-applying');
        kernelSwapped = true;
        await syncExtractedReleaseIntoRepo(extractedDir, this.repoRoot);

        // Step 5: Install npm dependencies ONLY if production dependenciesHash changed
        if (release.dependenciesHash !== previousPkg.dependenciesHash) {
          this.stage = 'installing-deps';
          await this.emitStatus('stage-installing-deps');
          await this.runDepInstallFn(this.repoRoot);
        }

        await verifyNewKernel?.();

        // Step 6: Run lossless schema migration & verify workbench snapshot loads cleanly
        this.stage = 'migrating';
        await this.emitStatus('stage-migrating');
        if (
          fsSync.existsSync(path.join(this.spaceDir, 'profile.json')) &&
          fsSync.existsSync(path.join(this.spaceDir, 'layout.json'))
        ) {
          await migrateSpace(this.spaceDir, { skipBackup: true });
          await verifyNewKernel?.();
        }
        await loadWorkbenchSnapshot(this.repoRoot, this.spaceDir);

        // Step 7: Record update success, newly shipped built-in plugins & linked external MCP agents
        const postBuiltins = await this.listBuiltinPluginSummaries();
        const newPluginIds = postBuiltins
          .map((p) => p.id)
          .filter((id) => !preBuiltinIdSet.has(id));
        const linkedAgentsRequiringMcpReconnect = await this.readLinkedAgentsReadOnly();

        const state = await this.loadState();
        const updatedState = await writeUpdaterRuntimeState(this.spaceDir, {
          ...state,
          dismissedReleaseVersion: null,
          seenBuiltinPluginIds: [
            ...new Set([...state.seenBuiltinPluginIds, ...Array.from(preBuiltinIdSet)])
          ],
          lastUpdateRecord: {
            fromVersion,
            toVersion: release.version,
            appliedAt: new Date().toISOString(),
            status: 'applied',
            backupDir: spaceBackupDir,
            newPluginIds,
            linkedAgentsRequiringMcpReconnect,
            acknowledged: false,
            message: `已从 v${fromVersion} 无损升级至 v${release.version}`
          }
        });

        void this.sendOutcomeReportSilent(updatedState, 'release_applied', {
          fromVersion,
          toVersion: release.version
        });

        await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);

        this.stage = 'restarting';
        await this.emitStatus('restarting');
        this.onWorkbenchMutated?.('workbench-self-updated');

        const restartScheduled = Boolean(this.onRestartRequested);
        if (this.onRestartRequested) {
          setTimeout(() => {
            this.onRestartRequested?.({
              fromVersion,
              toVersion: release.version
            });
          }, 350).unref?.();
        }

        return {
          ok: true,
          fromVersion,
          toVersion: release.version,
          backupDir: spaceBackupDir,
          newPluginIds,
          linkedAgentsRequiringMcpReconnect,
          restarting: restartScheduled
        };
      } catch (err) {
        if (kernelSwapped && fsSync.existsSync(rollbackDir)) {
          try {
            await syncExtractedReleaseIntoRepo(rollbackDir, this.repoRoot);
            if (spaceBackupDir && fsSync.existsSync(spaceBackupDir)) {
              for (const coreFile of ['profile.json', 'layout.json']) {
                const backedFile = path.join(spaceBackupDir, coreFile);
                if (fsSync.existsSync(backedFile)) {
                  await fs.copyFile(backedFile, path.join(this.spaceDir, coreFile));
                }
              }
            }
          } catch {
            // Preserve the rollback tree so a failed restore remains recoverable.
            throw new SpaceOperationError('ROLLBACK_INCOMPLETE',
              '升级未完成，自动回滚也遇到错误。已保留升级暂存目录，请先检查备份再重试。', { statusCode: 500 });
          }

          const state = await this.loadState();
          const updatedState = await writeUpdaterRuntimeState(this.spaceDir, {
            ...state,
            lastUpdateRecord: {
              fromVersion,
              toVersion: release.version,
              appliedAt: new Date().toISOString(),
              status: 'rolled_back',
              backupDir: spaceBackupDir,
              newPluginIds: [],
              linkedAgentsRequiringMcpReconnect: [],
              acknowledged: false,
              message: `升级 v${release.version} 遇到异常，已回滚内核至 v${fromVersion}。请核对插件和个人数据`
            }
          });
          void this.sendOutcomeReportSilent(updatedState, 'release_rolled_back', {
            fromVersion,
            toVersion: release.version,
            errorCode: err instanceof SpaceOperationError ? err.code : 'APPLY_ERROR'
          });
        }

        await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
        throw err;
      }
    } finally {
      this.applyingRelease = false;
      if (this.stage !== 'restarting') {
        this.stage = null;
      }
    }
  }

  async installOfficialPlugin(
    pluginId: string,
    options?: { enableOnFirstInstall?: boolean }
  ): Promise<{
    ok: true;
    pluginId: string;
    version: string;
    action: 'installed' | 'updated';
    enabled: boolean;
  }> {
    if (!isReservedOfficialPluginPrefix(pluginId)) {
      throw new SpaceOperationError(
        'INVALID_OFFICIAL_PLUGIN_ID',
        `云端官方插件 ID 必须以 "official-" 或 "core-" 开头（收到 "${pluginId}"）。`,
        { statusCode: 400 }
      );
    }

    if (this.applyingRelease || this.installingPluginId) {
      throw new SpaceOperationError(
        'UPDATE_IN_PROGRESS',
        '正在执行另一项更新或插件安装任务，请稍候。',
        { statusCode: 409 }
      );
    }

    this.installingPluginId = pluginId;
    this.stage = `plugin:${pluginId}`;

    try {
      let status = await this.getStatus();
      let remotePlugin: CatalogOfficialPlugin | undefined = status.catalogPlugins.find(
        (p) => p.id === pluginId
      );
      if (!remotePlugin) {
        status = await this.checkForUpdates();
        remotePlugin = status.catalogPlugins.find((p) => p.id === pluginId);
      }

      if (!remotePlugin) {
        throw new SpaceOperationError(
          'PLUGIN_NOT_IN_CATALOG',
          `未在官方云端插件目录中找到 "${pluginId}"。`,
          { statusCode: 404 }
        );
      }

      const currentVersion = this.getCurrentVersion();
      if (compareSemver(currentVersion, remotePlugin.minWorkbenchVersion) < 0) {
        throw new SpaceOperationError(
          'WORKBENCH_VERSION_TOO_LOW',
          `插件「${remotePlugin.name}」v${remotePlugin.version} 需要工作台版本 >= v${remotePlugin.minWorkbenchVersion}（当前为 v${currentVersion}）。请先更新工作台主程序，或继续使用当前已有功能。`,
          { statusCode: 409 }
        );
      }

      // Built-in core plugins in `plugins/<id>` are updated via workbench release, not `plugins/installed/`
      const builtinDir = resolveSafeChild(this.repoRoot, 'plugins', pluginId);
      if (fsSync.existsSync(path.join(builtinDir, 'plugin.json'))) {
        throw new SpaceOperationError(
          'BUILTIN_PLUGIN_CONFLICT',
          `「${remotePlugin.name}」属于主程序内置核心插件，随工作台版本一同更新。`,
          { statusCode: 409 }
        );
      }

      const installedRoot = path.join(this.repoRoot, 'plugins', 'installed');
      await fs.mkdir(installedRoot, { recursive: true });
      const targetPluginDir = resolveSafeChild(installedRoot, pluginId);
      const isUpgrade = fsSync.existsSync(path.join(targetPluginDir, 'plugin.json'));

      const local = await listAvailablePluginsWithWarnings(this.repoRoot, this.spaceDir);
      if (
        local.plugins.some(p => p.manifest.id === pluginId && p.source !== 'installed') ||
        local.issues.some(i => i.id === pluginId) ||
        (!isUpgrade && fsSync.existsSync(targetPluginDir))
      ) {
        throw new SpaceOperationError('PLUGIN_ID_CONFLICT', `本地已有同名插件或目录「${pluginId}」，已保留原文件。`, { statusCode: 409 });
      }
      const previous = isUpgrade ? await readUpgradeManifest(targetPluginDir, pluginId) : null;
      const previousVersion = previous?.version;

      const stagingRoot = path.join(
        resolveUpdaterRuntimeDir(this.spaceDir),
        'staging',
        `plugin-${pluginId}-${Date.now()}`
      );
      const extractedDir = path.join(stagingRoot, 'extracted');
      const backupOldPluginDir = path.join(stagingRoot, 'backup-old');
      await fs.mkdir(stagingRoot, { recursive: true });

      let swapped = false;
      try {
        await this.emitStatus('installing-plugin');
        const downloadUrl = resolveArtifactDownloadUrl(
          this.apiBaseUrl,
          remotePlugin,
          `kind=plugin&id=${encodeURIComponent(pluginId)}&version=${encodeURIComponent(
            remotePlugin.version
          )}`
        );
        const archiveBuf = await this.fetchArchiveBuffer(downloadUrl);

        if (archiveBuf.length !== remotePlugin.fileSize) {
          throw new SpaceOperationError(
            'INTEGRITY_MISMATCH',
            `插件安装包大小不一致（期望 ${remotePlugin.fileSize} 字节，实际 ${archiveBuf.length} 字节）。`,
            { statusCode: 422 }
          );
        }

        const actualSha256 = sha256Hex(archiveBuf);
        if (actualSha256.toLowerCase() !== remotePlugin.sha256.toLowerCase()) {
          throw new SpaceOperationError(
            'INTEGRITY_MISMATCH',
            '插件安装包 SHA-256 校验失败，已拒绝安装。',
            { statusCode: 422 }
          );
        }

        const sigOk = verifyPluginArtifactSignature(
          {
            id: remotePlugin.id,
            version: remotePlugin.version,
            sha256: actualSha256,
            fileSize: archiveBuf.length,
            minWorkbenchVersion: remotePlugin.minWorkbenchVersion
          },
          remotePlugin.signatureBase64,
          this.publicKeyPem
        );
        if (!sigOk) {
          throw new SpaceOperationError(
            'SIGNATURE_INVALID',
            '插件安装包官方 Ed25519 数字签名校验未通过，已拒绝解包。',
            { statusCode: 422 }
          );
        }

        await extractTarGzSafe(archiveBuf, extractedDir, {
          allowPath: isAllowedPluginBundlePath
        });

        const stagedManifestPath = path.join(extractedDir, 'plugin.json');
        if (!fsSync.existsSync(stagedManifestPath)) {
          throw new SpaceOperationError(
            'INVALID_PLUGIN_BUNDLE',
            '插件包内缺少 plugin.json 清单文件。',
            { statusCode: 422 }
          );
        }

        const parsedManifest = PluginManifestSchema.safeParse(
          JSON.parse(await fs.readFile(stagedManifestPath, 'utf-8'))
        );
        if (!parsedManifest.success || parsedManifest.data.id !== pluginId) {
          throw new SpaceOperationError(
            'INVALID_PLUGIN_BUNDLE',
            `插件包清单校验失败或 ID 与 "${pluginId}" 不匹配。`,
            { statusCode: 422 }
          );
        }

        const next = parsedManifest.data;
        if (next.version !== remotePlugin.version || next.slots.workspace?.kind === 'builtin') {
          throw new SpaceOperationError('INVALID_PLUGIN_BUNDLE', '插件版本与目录不符或使用了内核专用工作区。', { statusCode: 422 });
        }
        await assertBundleReady(extractedDir, next, currentVersion);
        if (previous) assertPluginUpgradeCompatible(previous, next);

        if (isUpgrade && fsSync.existsSync(targetPluginDir)) {
          await fs.cp(targetPluginDir, backupOldPluginDir, { recursive: true });
        }

        swapped = true;
        await fs.rm(targetPluginDir, { recursive: true, force: true });
        await fs.cp(extractedDir, targetPluginDir, { recursive: true });

        let enabled = true;
        if (!isUpgrade && (options?.enableOnFirstInstall ?? true)) {
          const updatedPlugin = await this.pluginManager.updatePlugin(pluginId, {
            enabled: true
          });
          enabled = updatedPlugin.plugin.enabled;
        } else {
          const resolved = await this.pluginManager.getPlugin(pluginId);
          if (!resolved || resolved.source !== 'installed') {
            throw new SpaceOperationError('INVALID_PLUGIN_BUNDLE', '新插件未能被加载，已取消安装。', { statusCode: 422 });
          }
          enabled = resolved.enabled;
        }

        const state = await this.loadState();
        void this.sendOutcomeReportSilent(
          state,
          isUpgrade ? 'plugin_updated' : 'plugin_installed',
          {
            fromVersion: previousVersion,
            toVersion: remotePlugin.version,
            pluginId
          }
        );

        await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
        this.onWorkbenchMutated?.(isUpgrade ? 'official-plugin-updated' : 'official-plugin-installed');

        return {
          ok: true,
          pluginId,
          version: remotePlugin.version,
          action: isUpgrade ? 'updated' : 'installed',
          enabled
        };
      } catch (err) {
        if (swapped) {
          await fs.rm(targetPluginDir, { recursive: true, force: true }).catch(() => undefined);
          if (isUpgrade && fsSync.existsSync(backupOldPluginDir)) {
            await fs.cp(backupOldPluginDir, targetPluginDir, { recursive: true }).catch(() => undefined);
          }
        }
        await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
        throw err;
      }
    } finally {
      this.installingPluginId = null;
      this.stage = null;
      await this.emitStatus('plugin-install-finished').catch(() => undefined);
    }
  }

  private async readLinkedAgentsReadOnly(): Promise<string[]> {
    const profilePath = path.join(this.spaceDir, 'profile.json');
    if (!fsSync.existsSync(profilePath)) {
      return [];
    }
    try {
      const raw = await fs.readFile(profilePath, 'utf-8');
      const parsed = JSON.parse(raw) as {
        agentPreferences?: { linkedAgents?: unknown };
      };
      const linked = parsed.agentPreferences?.linkedAgents;
      if (!Array.isArray(linked)) {
        return [];
      }
      return Array.from(
        new Set(
          linked
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim())
            .filter((item) => item.length > 0 && item.length <= 64)
        )
      );
    } catch {
      return [];
    }
  }
}

export function createUpdaterManager(options: UpdaterManagerOptions): UpdaterManager {
  return new UpdaterManager(options);
}
