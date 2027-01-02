import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { MCP_STABLE_ENTRYPOINT_SEGMENTS } from '../mcp-server/contract.js';
import {
  type MemberAccountManager,
  evaluateMemberEntitlementFromStatus
} from '../member/index.js';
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
  isDesktopShellRuntime,
  isMemberPluginId,
  isReservedCatalogPluginPrefix,
  isReservedOfficialPluginPrefix,
  listAvailablePluginsWithWarnings,
  resolveDesktopRuntimeDir,
  resolveInstalledAssetsDir,
  resolveSafeChild
} from '../schema/index.js';
import {
  clearPendingSlot,
  isBadKernelVersion,
  readPendingSlot,
  stageExtractedKernelIntoSlot
} from './desktop-slots.js';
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
  isSpaceInitializedOnDisk,
  maskInstanceId,
  readOrInitUpdaterRuntimeState,
  resolveStagedArchiveAbsPath,
  resolveStagedReleasesRootDir,
  resolveUpdaterRuntimeDir,
  resolveUpdaterStateFilePath,
  UPDATER_STAGED_RELEASES_DIR_NAME,
  writeUpdaterRuntimeState
} from './state.js';
import { extractTarGzSafe } from './tar.js';
import { resolveWorkbenchVersionDisplay } from './version-state.js';
import {
  type CatalogMemberPluginStatus,
  type CatalogOfficialPlugin,
  type CatalogOfficialPluginStatus,
  DEFAULT_UPDATE_API_BASE_URL,
  type GitWorktreeProtectionStatus,
  type InstalledOfficialPluginReport,
  type ManagedGitOverlay,
  type RemoteAnnouncement,
  type RemoteReleaseManifest,
  type StagedReleaseRecord,
  type StagedReleaseSummary,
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
  memberAccountManager?: MemberAccountManager;
  apiBaseUrl?: string;
  publicKeyPem?: string;
  fetchFn?: typeof fetch;
  /** Override current Node version for deterministic tests */
  nodeVersion?: string;
  /** Override current desktop shell version (`CZERO_SHELL_VERSION`) */
  shellVersion?: string | null;
  /** Override writable desktop A/B slot runtime directory (`CZERO_RUNTIME_DIR`) */
  desktopRuntimeDir?: string | null;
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
  bundledRuntime: boolean;
} {
  const pkgPath = path.join(repoRoot, 'package.json');
  try {
    const raw = fsSync.readFileSync(pkgPath, 'utf-8');
    const parsed = JSON.parse(raw) as { version?: string; czeroBundledRuntime?: unknown };
    const version =
      typeof parsed.version === 'string' && parsed.version.trim()
        ? parsed.version.trim()
        : '0.1.0';
    return {
      version,
      dependenciesHash: computeDependenciesHash(raw),
      bundledRuntime: parsed.czeroBundledRuntime === true
    };
  } catch {
    return {
      version: '0.1.0',
      dependenciesHash: computeDependenciesHash({}),
      bundledRuntime: false
    };
  }
}

const GIT_DELETED_FILE_MARKER = '__DELETED__';

function parseGitPorcelainPaths(stdout: string): string[] {
  const paths: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (rawLine.length < 4) continue;
    let filePart = rawLine.slice(3).trim();
    if (!filePart) continue;
    if (filePart.includes(' -> ')) {
      filePart = filePart.split(' -> ').pop()?.trim() ?? filePart;
    }
    if (filePart.startsWith('"') && filePart.endsWith('"') && filePart.length >= 2) {
      filePart = filePart.slice(1, -1);
    }
    if (!filePart || filePart.startsWith('my-space')) continue;
    paths.push(filePart);
  }
  return Array.from(new Set(paths));
}

async function computeRepoFileDigest(repoRoot: string, relPath: string): Promise<string> {
  const abs = path.join(repoRoot, relPath);
  try {
    const buf = await fs.readFile(abs);
    return sha256Hex(buf);
  } catch {
    return GIT_DELETED_FILE_MARKER;
  }
}

async function captureManagedGitOverlay(
  repoRoot: string,
  version: string
): Promise<ManagedGitOverlay | null> {
  if (!fsSync.existsSync(path.join(repoRoot, '.git'))) {
    return null;
  }
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-c', 'core.quotepath=false', 'status', '--porcelain', '--untracked-files=no'],
      {
        cwd: repoRoot,
        timeout: 4_000,
        maxBuffer: 4 * 1024 * 1024
      }
    );
    const modifiedPaths = parseGitPorcelainPaths(stdout);
    const fileHashes: Record<string, string> = {};
    for (const relPath of modifiedPaths) {
      fileHashes[relPath] = await computeRepoFileDigest(repoRoot, relPath);
    }
    return {
      version,
      recordedAt: new Date().toISOString(),
      fileHashes
    };
  } catch {
    return null;
  }
}

export async function defaultInspectGitWorktree(
  repoRoot: string,
  options?: {
    currentVersion?: string;
    managedGitOverlay?: ManagedGitOverlay | null;
  }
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
      ['-c', 'core.quotepath=false', 'status', '--porcelain', '--untracked-files=no'],
      {
        cwd: repoRoot,
        timeout: 3_000,
        maxBuffer: 4 * 1024 * 1024
      }
    );
    const candidateFiles = parseGitPorcelainPaths(stdout);
    const overlay =
      options?.managedGitOverlay &&
      options.currentVersion &&
      options.managedGitOverlay.version === options.currentVersion
        ? options.managedGitOverlay
        : null;

    const dirtyFiles: string[] = [];
    for (const relPath of candidateFiles) {
      if (overlay && Object.prototype.hasOwnProperty.call(overlay.fileHashes, relPath)) {
        const currentDigest = await computeRepoFileDigest(repoRoot, relPath);
        if (currentDigest === overlay.fileHashes[relPath]) {
          continue;
        }
      }
      dirtyFiles.push(relPath);
    }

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

async function copyFilesBounded(
  pairs: ReadonlyArray<{ src: string; dest: string }>,
  concurrency = 16
): Promise<void> {
  if (pairs.length === 0) return;
  const workerCount = Math.min(Math.max(1, concurrency), pairs.length);
  let index = 0;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const current = index;
        index += 1;
        if (current >= pairs.length) {
          return;
        }
        const pair = pairs[current];
        await fs.copyFile(pair.src, pair.dest);
      }
    })
  );
}

async function copyKernelForRollback(repoRoot: string, backupRoot: string): Promise<void> {
  await fs.mkdir(backupRoot, { recursive: true });

  for (const rootFile of RELEASE_INCLUDED_ROOT_FILES) {
    const src = path.join(repoRoot, rootFile);
    if (fsSync.existsSync(src) && isAllowedWorkbenchReleasePath(rootFile)) {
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
    const filePairs: Array<{ src: string; dest: string }> = [];
    const subDirs: string[] = [];

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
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
        if (
          entry.name === 'node_modules' ||
          entry.name === '.git' ||
          entry.name === '.secrets' ||
          entry.name === '.vault' ||
          entry.name === '.backups' ||
          entry.name === '.runtime' ||
          entry.name.startsWith('.tmp-') ||
          entry.name.startsWith('.removed-')
        ) {
          continue;
        }
        subDirs.push(childRel);
      } else if (entry.isFile()) {
        if (!isAllowedWorkbenchReleasePath(childRel)) {
          continue;
        }
        filePairs.push({
          src: path.join(srcDir, entry.name),
          dest: path.join(destDir, entry.name)
        });
      }
    }

    await copyFilesBounded(filePairs, 16);
    for (const subDir of subDirs) {
      await copyTreeSkippingInstalled(subDir);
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
  private readonly memberAccountManager?: MemberAccountManager;
  private readonly apiBaseUrl: string;
  private readonly publicKeyPem?: string;
  private readonly fetchFn: typeof fetch;
  private readonly nodeVersion: string;
  private readonly shellVersion: string | null;
  private readonly desktopRuntimeDir: string | null;
  private readonly inspectGitFn?: (repoRoot: string) => Promise<GitWorktreeProtectionStatus>;
  private readonly runDepInstallFn: (repoRoot: string) => Promise<void>;
  private readonly isBusyFn: () => boolean;
  private readonly onStatusChanged?: UpdaterManagerOptions['onStatusChanged'];
  private readonly onWorkbenchMutated?: UpdaterManagerOptions['onWorkbenchMutated'];
  private readonly onRestartRequested?: UpdaterManagerOptions['onRestartRequested'];

  private startupTimer: NodeJS.Timeout | null = null;
  private periodicTimer: NodeJS.Timeout | null = null;
  private checking = false;
  private stagingRelease = false;
  private stagingPromise: Promise<{
    staged: boolean;
    alreadyStaged?: boolean;
    version?: string;
    reason?: string;
  }> | null = null;
  private applyingRelease = false;
  private installingPluginId: string | null = null;
  private stage: string | null = null;
  private stateMutex: Promise<void> = Promise.resolve();

  private async runStateMutation<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.stateMutex;
    let release!: () => void;
    this.stateMutex = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  constructor(options: UpdaterManagerOptions) {
    this.repoRoot = path.resolve(options.repoRoot);
    this.spaceDir = path.resolve(options.spaceDir);
    this.pluginManager = options.pluginManager;
    this.memberAccountManager = options.memberAccountManager;
    this.apiBaseUrl = (
      options.apiBaseUrl?.trim() ||
      process.env.CZERO_UPDATE_API_BASE?.trim() ||
      DEFAULT_UPDATE_API_BASE_URL
    ).replace(/\/+$/, '');
    this.publicKeyPem = options.publicKeyPem;
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.nodeVersion = (options.nodeVersion ?? process.versions.node).replace(/^v/, '');
    const envShell = process.env.CZERO_SHELL_VERSION?.trim();
    this.shellVersion =
      options.shellVersion !== undefined
        ? options.shellVersion
        : envShell
          ? envShell.replace(/^v/, '')
          : null;
    this.desktopRuntimeDir =
      options.desktopRuntimeDir !== undefined
        ? options.desktopRuntimeDir
          ? path.resolve(options.desktopRuntimeDir)
          : null
        : resolveDesktopRuntimeDir();
    this.inspectGitFn = options.inspectGitWorktree;
    this.runDepInstallFn = options.runDependencyInstall ?? defaultRunDependencyInstall;
    this.isBusyFn = options.isBusy ?? (() => false);
    this.onStatusChanged = options.onStatusChanged;
    this.onWorkbenchMutated = options.onWorkbenchMutated;
    this.onRestartRequested = options.onRestartRequested;
  }

  private async inspectGitWorktreeWithOverlay(
    state: UpdaterRuntimeState,
    currentVersion: string
  ): Promise<GitWorktreeProtectionStatus> {
    if (this.inspectGitFn) {
      return this.inspectGitFn(this.repoRoot);
    }
    return defaultInspectGitWorktree(this.repoRoot, {
      currentVersion,
      managedGitOverlay: state.managedGitOverlay
    });
  }

  private resolveValidStagedRecord(
    state: UpdaterRuntimeState,
    currentVersion: string
  ): { record: StagedReleaseRecord; absPath: string } | null {
    const staged = state.stagedRelease;
    if (!staged) return null;
    if (compareSemver(staged.version, currentVersion) <= 0) {
      return null;
    }
    const absPath = resolveStagedArchiveAbsPath(
      this.spaceDir,
      staged.stagedArchiveRelPath
    );
    if (!absPath || !fsSync.existsSync(absPath)) {
      return null;
    }
    const remoteLatest = state.lastCheckCache?.latestRelease ?? null;
    if (remoteLatest) {
      const matchesLatest =
        remoteLatest.version === staged.version &&
        remoteLatest.sha256.toLowerCase() === staged.sha256.toLowerCase();
      if (!matchesLatest) {
        return null;
      }
    }
    return { record: staged, absPath };
  }

  private async clearStagedReleasesOnDisk(): Promise<void> {
    const stagedRoot = resolveStagedReleasesRootDir(this.spaceDir);
    await fs.rm(stagedRoot, { recursive: true, force: true }).catch(() => undefined);
  }

  private async clearStagedReleaseStateAndDisk(
    state?: UpdaterRuntimeState
  ): Promise<UpdaterRuntimeState> {
    await this.clearStagedReleasesOnDisk();
    const base = state ?? (await this.loadState());
    if (!base.stagedRelease) return base;
    const next: UpdaterRuntimeState = {
      ...base,
      stagedRelease: null
    };
    await writeUpdaterRuntimeState(this.spaceDir, next);
    return next;
  }

  getCurrentVersion(): string {
    return readWorkbenchPackageJsonSync(this.repoRoot).version;
  }

  getInstallMode(): 'zip' | 'git' | 'desktop' {
    if (this.desktopRuntimeDir || isDesktopShellRuntime()) {
      return 'desktop';
    }
    return fsSync.existsSync(path.join(this.repoRoot, '.git')) ? 'git' : 'zip';
  }

  getDesktopRuntimeDir(): string | null {
    return this.desktopRuntimeDir;
  }

  getShellVersion(): string | null {
    return this.shellVersion;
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
      await this.triggerBackgroundStageIfEligible(status);
    } catch {
      // Background checks and staging MUST remain 100% fail-silent so offline/old clients never error
    }
  }

  /**
   * Starts non-disruptive background download & signature verification when
   * auto-update is enabled and a compatible newer release is not yet staged.
   * Safe to invoke fire-and-forget after interactive checks or preference toggles.
   */
  async triggerBackgroundStageIfEligible(
    preloadedStatus?: UpdaterStatusSnapshot
  ): Promise<void> {
    if (process.env.CZERO_DEV_MODE === '1') {
      return;
    }
    try {
      const status = preloadedStatus ?? (await this.getStatus());
      // Chrome / VS Code non-disruptive auto-update model:
      // silently download, verify signature & stage the new release in the background
      // without ever killing or restarting the active session mid-work. The staged
      // bundle is applied instantly when the user clicks "立即重启更新" or automatically
      // before boot on the next workbench launch.
      if (
        status.autoUpdateEnabled &&
        status.updateAvailable &&
        status.updateCompatible &&
        !status.stagedRelease &&
        !this.isBusyFn() &&
        !this.applyingRelease &&
        !this.stagingRelease &&
        !this.installingPluginId &&
        isSpaceInitializedOnDisk(this.spaceDir)
      ) {
        await this.stageWorkbenchUpdate();
      }
    } catch {
      // Fail-silent so background staging never disrupts foreground work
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
      // STRICT PRIVACY BOUNDARY: ONLY report core/official/member catalog plugins.
      // NEVER report user/Agent custom plugins (`my-space/plugins/*` or non-platform IDs).
      if (item.source === 'registered') continue;
      if (!isReservedCatalogPluginPrefix(item.manifest.id)) continue;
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
      ...(this.shellVersion ? { shellVersion: this.shellVersion } : {}),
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
    const currentVersion = this.getCurrentVersion();
    const [state, builtins, officialPlugins, allPluginsScan] = await Promise.all([
      this.loadState(),
      this.listBuiltinPluginSummaries(),
      this.listReportableOfficialPlugins(),
      listAvailablePluginsWithWarnings(this.repoRoot, this.spaceDir)
    ]);
    const gitProtection = await this.inspectGitWorktreeWithOverlay(state, currentVersion);
    const versionDisplay = await resolveWorkbenchVersionDisplay(this.repoRoot, {
      pkgVersion: currentVersion,
      spaceDir: this.spaceDir,
      dirtyTrackedCount: gitProtection.dirtyFiles.length,
      managedGitOverlay: state.managedGitOverlay
    });

    const installMode = this.getInstallMode();
    const telemetryPayloadPreview = this.buildCheckPayload(state, officialPlugins);

    const cache = state.lastCheckCache;
    const validStaged = this.resolveValidStagedRecord(state, currentVersion);
    const stagedRelease: StagedReleaseSummary | null = validStaged
      ? {
          version: validStaged.record.version,
          title: validStaged.record.title,
          notesMd: validStaged.record.notesMd,
          fileSize: validStaged.record.fileSize,
          sha256: validStaged.record.sha256,
          stagedAt: validStaged.record.stagedAt
        }
      : null;

    // If a valid staged release exists even when offline/without fresh cache, expose it cleanly
    const latestRelease: RemoteReleaseManifest | null =
      cache?.latestRelease ??
      (validStaged
        ? {
            version: validStaged.record.version,
            title: validStaged.record.title,
            notesMd: validStaged.record.notesMd,
            publishedAt: validStaged.record.publishedAt || validStaged.record.stagedAt,
            minNodeVersion: validStaged.record.minNodeVersion,
            schemaVersion: validStaged.record.schemaVersion,
            dependenciesHash: validStaged.record.dependenciesHash,
            fileSize: validStaged.record.fileSize,
            sha256: validStaged.record.sha256,
            signatureBase64: validStaged.record.signatureBase64,
            newBuiltinPlugins: []
          }
        : null);
    const updateAvailable = Boolean(
      latestRelease && compareSemver(latestRelease.version, currentVersion) > 0
    );

    let updateCompatible = true;
    let updateBlockedReason: string | null = null;

    if (updateAvailable && latestRelease) {
      if (
        this.shellVersion &&
        latestRelease.minShellVersion &&
        compareSemver(this.shellVersion, latestRelease.minShellVersion) < 0
      ) {
        updateCompatible = false;
        updateBlockedReason = `新版本 v${latestRelease.version} 需要桌面客户端壳 >= v${latestRelease.minShellVersion}（当前壳版本为 v${this.shellVersion}）。请先点击客户端整包更新。`;
      } else if (compareSemver(this.nodeVersion, latestRelease.minNodeVersion) < 0) {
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
    const memberCatalogPlugins: CatalogMemberPluginStatus[] = [];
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

    const memberStatus = this.memberAccountManager
      ? await this.memberAccountManager.getStatus({ refresh: false }).catch(() => null)
      : null;

    for (const remoteMemberPlugin of cache?.memberPlugins ?? []) {
      if (!isMemberPluginId(remoteMemberPlugin.id)) {
        continue;
      }
      const compatibleWithWorkbench =
        compareSemver(currentVersion, remoteMemberPlugin.minWorkbenchVersion) >= 0;
      const incompatibilityReason = compatibleWithWorkbench
        ? undefined
        : `需要工作台版本 >= v${remoteMemberPlugin.minWorkbenchVersion}（当前为 v${currentVersion}）`;

      const local = localById.get(remoteMemberPlugin.id);
      let installState: CatalogOfficialPluginStatus['installState'] = 'not-installed';
      let installedVersion: string | null = null;

      if (local) {
        installedVersion = local.manifest.version;
        if (compareSemver(remoteMemberPlugin.version, local.manifest.version) > 0) {
          installState = 'update-available';
          if (compatibleWithWorkbench) {
            pluginUpdatesCount += 1;
          }
        } else {
          installState = 'installed';
        }
      }

      const accessTier =
        remoteMemberPlugin.accessTier === 'trial_or_paid' ? 'trial_or_paid' : 'paid_only';
      const entitlement = evaluateMemberEntitlementFromStatus(
        remoteMemberPlugin.id,
        accessTier,
        memberStatus ?? { authenticated: false, user: null }
      );

      memberCatalogPlugins.push({
        ...remoteMemberPlugin,
        category: 'member',
        pluginKind: 'member',
        accessTier,
        installState,
        installedVersion,
        compatibleWithWorkbench,
        ...(incompatibilityReason ? { incompatibilityReason } : {}),
        entitled: entitlement.allowed,
        readOnly: entitlement.readOnly,
        entitlementReasonCode: entitlement.reasonCode,
        entitlementMessage: entitlement.message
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

    const pendingSlot = this.desktopRuntimeDir
      ? await readPendingSlot(this.desktopRuntimeDir).catch(() => null)
      : null;

    return {
      currentVersion,
      displayVersion: versionDisplay.displayVersion,
      isLocalDevBuild: versionDisplay.isLocalDevBuild,
      devVersionHint: versionDisplay.devVersionHint,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      nodeVersion: this.nodeVersion,
      osPlatform: process.platform,
      osArch: process.arch,
      installMode,
      shellVersion: this.shellVersion,
      desktopSlotMode: Boolean(this.desktopRuntimeDir),
      pendingSlotVersion: pendingSlot?.version ?? null,
      availableAddons: cache?.addons ?? {},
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
      stagedRelease,
      dismissedReleaseVersion: state.dismissedReleaseVersion,
      announcement,
      dismissedAnnouncementId: state.dismissedAnnouncementId,
      catalogPlugins,
      memberCatalogPlugins,
      pluginUpdatesCount,
      unseenNewBuiltinPlugins,
      lastCheckedAt: state.lastCheckedAt,
      lastCheckError: state.lastCheckError,
      lastUpdateRecord: state.lastUpdateRecord,
      inFlight: {
        checking: this.checking,
        stagingRelease: this.stagingRelease,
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

      const currentVersion = this.getCurrentVersion();
      await this.runStateMutation(async () => {
        const freshState = await this.loadState();
        let nextStagedRelease = freshState.stagedRelease;
        if (nextStagedRelease) {
          const remoteLatest = parsed.data.latestRelease;
          const stillValid =
            compareSemver(nextStagedRelease.version, currentVersion) > 0 &&
            remoteLatest !== null &&
            remoteLatest.version === nextStagedRelease.version &&
            remoteLatest.sha256.toLowerCase() === nextStagedRelease.sha256.toLowerCase();
          if (!stillValid) {
            nextStagedRelease = null;
            await this.clearStagedReleasesOnDisk();
          }
        }

        const nextState: UpdaterRuntimeState = {
          ...freshState,
          lastCheckedAt: new Date().toISOString(),
          lastCheckError: null,
          lastCheckCache: parsed.data,
          stagedRelease: nextStagedRelease
        };
        await writeUpdaterRuntimeState(this.spaceDir, nextState);
      });
    } catch (err) {
      await this.runStateMutation(async () => {
        const freshState = await this.loadState();
        await writeUpdaterRuntimeState(this.spaceDir, {
          ...freshState,
          lastCheckedAt: new Date().toISOString(),
          lastCheckError:
            err instanceof Error ? err.message : '无法连接更新服务，本地功能不受任何影响'
        });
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
    await this.runStateMutation(async () => {
      const state = await this.loadState();
      const disablingAutoUpdate = patch.autoUpdateEnabled === false;
      if (disablingAutoUpdate) {
        await this.clearStagedReleasesOnDisk();
      }
      const nextState: UpdaterRuntimeState = {
        ...state,
        ...(patch.telemetryEnabled !== undefined
          ? { telemetryEnabled: patch.telemetryEnabled }
          : {}),
        ...(patch.autoUpdateEnabled !== undefined
          ? {
              autoUpdateEnabled: patch.autoUpdateEnabled,
              autoUpdateUserConfigured: true
            }
          : {}),
        ...(disablingAutoUpdate ? { stagedRelease: null } : {})
      };
      await writeUpdaterRuntimeState(this.spaceDir, nextState);
    });
    const snap = await this.emitStatus('preferences-updated');

    // If user explicitly re-enabled auto-update while a compatible update is already known,
    // start non-disruptive background staging asynchronously without blocking the toggle response.
    if (patch.autoUpdateEnabled === true) {
      void this.triggerBackgroundStageIfEligible(snap);
    }

    return snap;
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

  private async fetchArchiveBuffer(
    downloadEndpoint: string,
    options?: { bearerToken?: string | null }
  ): Promise<Buffer> {
    const headers: Record<string, string> = {
      Accept: 'application/gzip, application/octet-stream, application/json'
    };
    if (options?.bearerToken) {
      headers.Authorization = `Bearer ${options.bearerToken}`;
    }
    const res = await this.fetchFn(downloadEndpoint, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
    });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => null)) as {
        error?: string;
        code?: string;
      } | null;
      if (res.status === 401) {
        throw new SpaceOperationError(
          errJson?.code || 'AUTH_REQUIRED',
          errJson?.error || '请先登录 C-Zero 会员账号后再下载会员插件',
          { statusCode: 401 }
        );
      }
      if (res.status === 403) {
        throw new SpaceOperationError(
          errJson?.code || 'MEMBERSHIP_REQUIRED',
          errJson?.error || '当前账号暂未满足该会员插件的访问权限要求',
          { statusCode: 403 }
        );
      }
      throw new SpaceOperationError(
        errJson?.code || 'UPDATE_DOWNLOAD_FAILED',
        errJson?.error || `下载更新包失败（HTTP ${res.status}）`,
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

  private assertVerifiedReleaseBuffer(
    archiveBuf: Buffer,
    release: Pick<
      RemoteReleaseManifest,
      'version' | 'fileSize' | 'sha256' | 'minNodeVersion' | 'dependenciesHash' | 'signatureBase64'
    >
  ): void {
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
  }

  private assertExtractedReleaseBundleStructure(extractedDir: string): void {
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
  }

  /**
   * Non-disruptively downloads, cryptographically verifies (size + SHA-256 + Ed25519),
   * dry-validates extracted bundle structure & plugin compatibility, and stages the
   * release archive locally under `my-space/.runtime/staged-releases/<version>/bundle.tar.gz`.
   *
   * NEVER modifies running kernel files or restarts the server.
   */
  async stageWorkbenchUpdate(): Promise<{
    staged: boolean;
    alreadyStaged?: boolean;
    version?: string;
    reason?: string;
  }> {
    if (this.stagingPromise) {
      return this.stagingPromise;
    }
    if (this.applyingRelease || this.installingPluginId) {
      return { staged: false, reason: 'busy' };
    }

    const run = async (): Promise<{
      staged: boolean;
      alreadyStaged?: boolean;
      version?: string;
      reason?: string;
    }> => {
      if (!isSpaceInitializedOnDisk(this.spaceDir)) {
        return { staged: false, reason: 'space-not-initialized' };
      }

      const state = await this.loadState();
      const currentVersion = this.getCurrentVersion();
      const release = state.lastCheckCache?.latestRelease ?? null;
      if (!release || compareSemver(release.version, currentVersion) <= 0) {
        return { staged: false, reason: 'up-to-date' };
      }

      if (
        this.shellVersion &&
        release.minShellVersion &&
        compareSemver(this.shellVersion, release.minShellVersion) < 0
      ) {
        return { staged: false, reason: 'shell-version-too-low' };
      }

      if (this.desktopRuntimeDir && (await isBadKernelVersion(this.desktopRuntimeDir, release.version))) {
        return { staged: false, reason: 'previously-rolled-back-slot' };
      }

      if (compareSemver(this.nodeVersion, release.minNodeVersion) < 0) {
        return { staged: false, reason: 'node-version-too-low' };
      }

      const gitProtection = await this.inspectGitWorktreeWithOverlay(state, currentVersion);
      if (gitProtection.blocked) {
        return { staged: false, reason: 'git-worktree-dirty' };
      }

      const existingStaged = this.resolveValidStagedRecord(state, currentVersion);
      if (
        existingStaged &&
        existingStaged.record.version === release.version &&
        existingStaged.record.sha256.toLowerCase() === release.sha256.toLowerCase()
      ) {
        return { staged: true, alreadyStaged: true, version: release.version };
      }

      this.stagingRelease = true;
      this.stage = 'staging-downloading';
      let stageFinishedAction = 'stage-finished';
      await this.emitStatus('stage-downloading');

      const verifyDir = path.join(
        resolveUpdaterRuntimeDir(this.spaceDir),
        'staging',
        `verify-${release.version}-${Date.now()}`
      );

      try {
        const downloadUrl = resolveArtifactDownloadUrl(
          this.apiBaseUrl,
          release,
          `kind=release&version=${encodeURIComponent(release.version)}`
        );
        const archiveBuf = await this.fetchArchiveBuffer(downloadUrl);
        this.assertVerifiedReleaseBuffer(archiveBuf, release);

        this.stage = 'staging-verifying';
        await this.emitStatus('stage-verifying');
        await fs.mkdir(verifyDir, { recursive: true });
        await extractTarGzSafe(archiveBuf, verifyDir, {
          allowPath: isAllowedWorkbenchReleasePath
        });
        this.assertExtractedReleaseBundleStructure(verifyDir);
        await checkReleasePlugins(this.repoRoot, this.spaceDir, verifyDir, release.version);

        // In desktop A/B slot mode, pre-populate the isolated target slot & pending.json so
        // the Tauri Rust supervisor can seamlessly hot-swap on idle/tray or one-click switch.
        if (this.desktopRuntimeDir) {
          await stageExtractedKernelIntoSlot({
            runtimeDir: this.desktopRuntimeDir,
            version: release.version,
            extractedDir: verifyDir,
            sha256: release.sha256,
            minShellVersion: release.minShellVersion ?? null
          });
        }

        // Atomically persist verified archive & prune older staged versions
        const stagedRoot = resolveStagedReleasesRootDir(this.spaceDir);
        const safeVersionDirName = release.version.replace(/[^0-9A-Za-z._-]/g, '_');
        const versionDir = path.join(stagedRoot, safeVersionDirName);
        await fs.mkdir(versionDir, { recursive: true });

        const archiveRelPath = `${UPDATER_STAGED_RELEASES_DIR_NAME}/${safeVersionDirName}/bundle.tar.gz`;
        const archiveAbsPath = resolveStagedArchiveAbsPath(this.spaceDir, archiveRelPath);
        if (!archiveAbsPath) {
          throw new SpaceOperationError(
            'INVALID_STAGED_PATH',
            '暂存更新包路径无效。',
            { statusCode: 500 }
          );
        }

        const tmpArchivePath = `${archiveAbsPath}.${process.pid}.${Date.now()}.tmp`;
        await fs.writeFile(tmpArchivePath, archiveBuf);
        await fs.rename(tmpArchivePath, archiveAbsPath);

        // Remove older version directories under staged-releases/ so disk usage stays bounded
        const existingDirs = await fs.readdir(stagedRoot, { withFileTypes: true }).catch(() => []);
        for (const entry of existingDirs) {
          if (entry.name !== safeVersionDirName) {
            await fs
              .rm(path.join(stagedRoot, entry.name), { recursive: true, force: true })
              .catch(() => undefined);
          }
        }

        const savedStaged = await this.runStateMutation(async () => {
          const latestState = await this.loadState();
          // Respect if user turned off auto-update while the background download was in flight
          if (!latestState.autoUpdateEnabled) {
            await this.clearStagedReleasesOnDisk();
            return false;
          }

          const stagedRecord: StagedReleaseRecord = {
            version: release.version,
            title: release.title,
            notesMd: release.notesMd,
            publishedAt: release.publishedAt,
            minNodeVersion: release.minNodeVersion,
            schemaVersion: release.schemaVersion,
            dependenciesHash: release.dependenciesHash,
            fileSize: release.fileSize,
            sha256: release.sha256,
            signatureBase64: release.signatureBase64,
            stagedArchiveRelPath: archiveRelPath,
            stagedAt: new Date().toISOString()
          };

          await writeUpdaterRuntimeState(this.spaceDir, {
            ...latestState,
            stagedRelease: stagedRecord
          });
          return true;
        });

        if (!savedStaged) {
          return { staged: false, reason: 'auto-update-disabled' };
        }

        stageFinishedAction = 'staged';
        return { staged: true, version: release.version };
      } finally {
        await fs.rm(verifyDir, { recursive: true, force: true }).catch(() => undefined);
        this.stagingRelease = false;
        if (this.stage === 'staging-downloading' || this.stage === 'staging-verifying') {
          this.stage = null;
        }
        await this.emitStatus(stageFinishedAction).catch(() => undefined);
      }
    };

    const promise = run().finally(() => {
      if (this.stagingPromise === promise) {
        this.stagingPromise = null;
      }
    });
    this.stagingPromise = promise;
    return promise;
  }

  /**
   * Called BEFORE the HTTP server binds on startup (`startWorkbenchServerCli`).
   * If auto-update is enabled and a valid signature-verified release archive was
   * previously staged, applies it losslessly from local disk (zero network required)
   * and returns `{ applied: true }` so the launcher can immediately boot the updated kernel.
   *
   * Any failure automatically rolls back and clears the staged record so startup NEVER loops.
   */
  async applyPendingStagedUpdateOnStartup(): Promise<{
    applied: boolean;
    fromVersion?: string;
    toVersion?: string;
    backupDir?: string | null;
    newPluginIds?: string[];
    reason?: string;
  }> {
    if (
      !isSpaceInitializedOnDisk(this.spaceDir) ||
      !fsSync.existsSync(resolveUpdaterStateFilePath(this.spaceDir))
    ) {
      return { applied: false, reason: 'not-initialized' };
    }

    const state = await this.loadState();
    const currentVersion = this.getCurrentVersion();
    if (!state.autoUpdateEnabled) {
      return { applied: false, reason: 'auto-update-disabled' };
    }
    if (!state.stagedRelease) {
      return { applied: false, reason: 'no-staged-release' };
    }
    if (compareSemver(state.stagedRelease.version, currentVersion) <= 0) {
      await this.clearStagedReleaseStateAndDisk(state);
      return { applied: false, reason: 'already-current' };
    }

    const stagedAbsPath = resolveStagedArchiveAbsPath(
      this.spaceDir,
      state.stagedRelease.stagedArchiveRelPath
    );
    if (!stagedAbsPath || !fsSync.existsSync(stagedAbsPath)) {
      await this.clearStagedReleaseStateAndDisk(state);
      return { applied: false, reason: 'staged-archive-missing' };
    }

    if (compareSemver(this.nodeVersion, state.stagedRelease.minNodeVersion) < 0) {
      return { applied: false, reason: 'node-version-too-low' };
    }

    const gitProtection = await this.inspectGitWorktreeWithOverlay(state, currentVersion);
    if (gitProtection.blocked) {
      return { applied: false, reason: 'git-worktree-dirty' };
    }

    const release: RemoteReleaseManifest = {
      version: state.stagedRelease.version,
      title: state.stagedRelease.title,
      notesMd: state.stagedRelease.notesMd,
      publishedAt: state.stagedRelease.publishedAt || state.stagedRelease.stagedAt,
      minNodeVersion: state.stagedRelease.minNodeVersion,
      schemaVersion: state.stagedRelease.schemaVersion,
      dependenciesHash: state.stagedRelease.dependenciesHash,
      fileSize: state.stagedRelease.fileSize,
      sha256: state.stagedRelease.sha256,
      signatureBase64: state.stagedRelease.signatureBase64,
      newBuiltinPlugins: []
    };

    try {
      const outcome = await this.applyReleaseInternal(release, {
        mode: 'startup',
        stagedArchiveAbsPath: stagedAbsPath
      });
      return {
        applied: true,
        fromVersion: outcome.fromVersion,
        toVersion: outcome.toVersion,
        backupDir: outcome.backupDir,
        newPluginIds: outcome.newPluginIds
      };
    } catch (err) {
      // Prevent startup retry loops if a staged package cannot be applied cleanly
      await this.clearStagedReleaseStateAndDisk().catch(() => undefined);
      throw err;
    }
  }

  /**
   * Called BEFORE the HTTP server binds on startup (`startWorkbenchServerCli`) or via
   * `npm run update`. Checks the remote release manifest (fail-silent when offline),
   * reuses a matching verified staged archive if already on disk, or downloads, verifies,
   * snapshots, and applies the newest compatible release before booting.
   *
   * Safeguards:
   * - Respects explicit user opt-out (`autoUpdateEnabled: false`) unless `ignoreAutoUpdatePreference` is set.
   * - Respects local Git dirty-worktree protection (never clobbers developer source edits).
   * - Skips automatic startup retries if the exact target version already rolled back previously.
   * - Falls back seamlessly to an offline staged archive if the network is unreachable.
   * - Never pollutes an uninitialized `my-space/` directory.
   */
  async syncAndApplyUpdateOnStartup(options?: {
    checkRemote?: boolean;
    ignoreAutoUpdatePreference?: boolean;
    onLog?: (message: string) => void;
  }): Promise<{
    applied: boolean;
    fromVersion?: string;
    toVersion?: string;
    backupDir?: string | null;
    newPluginIds?: string[];
    reason?: string;
    message?: string;
  }> {
    if (options?.checkRemote === false) {
      return this.applyPendingStagedUpdateOnStartup();
    }

    const initialState = await this.loadState();
    const currentVersion = this.getCurrentVersion();
    if (!options?.ignoreAutoUpdatePreference && !initialState.autoUpdateEnabled) {
      return { applied: false, reason: 'auto-update-disabled' };
    }

    const gitProtection = await this.inspectGitWorktreeWithOverlay(
      initialState,
      currentVersion
    );
    if (gitProtection.blocked) {
      return {
        applied: false,
        reason: 'git-worktree-dirty',
        message: gitProtection.reason
      };
    }

    // Best-effort live check against the official update API (fast 4.5s timeout, fail-silent offline)
    await this.checkForUpdates().catch(() => undefined);

    const state = await this.loadState();
    const remoteLatest = state.lastCheckCache?.latestRelease ?? null;
    const validStaged = this.resolveValidStagedRecord(state, currentVersion);

    let targetRelease: RemoteReleaseManifest | null = null;
    let stagedArchiveAbsPath: string | undefined;

    if (remoteLatest && compareSemver(remoteLatest.version, currentVersion) > 0) {
      targetRelease = remoteLatest;
      if (
        validStaged &&
        validStaged.record.version === remoteLatest.version &&
        validStaged.record.sha256.toLowerCase() === remoteLatest.sha256.toLowerCase()
      ) {
        stagedArchiveAbsPath = validStaged.absPath;
      }
    } else if (validStaged) {
      // Offline or remote check unavailable -> fall back to previously staged verified archive
      targetRelease = {
        version: validStaged.record.version,
        title: validStaged.record.title,
        notesMd: validStaged.record.notesMd,
        publishedAt: validStaged.record.publishedAt || validStaged.record.stagedAt,
        minNodeVersion: validStaged.record.minNodeVersion,
        schemaVersion: validStaged.record.schemaVersion,
        dependenciesHash: validStaged.record.dependenciesHash,
        fileSize: validStaged.record.fileSize,
        sha256: validStaged.record.sha256,
        signatureBase64: validStaged.record.signatureBase64,
        newBuiltinPlugins: []
      };
      stagedArchiveAbsPath = validStaged.absPath;
    }

    if (!targetRelease) {
      if (state.stagedRelease && compareSemver(state.stagedRelease.version, currentVersion) <= 0) {
        await this.clearStagedReleaseStateAndDisk(state).catch(() => undefined);
      }
      return { applied: false, reason: 'already-current' };
    }

    if (compareSemver(this.nodeVersion, targetRelease.minNodeVersion) < 0) {
      return {
        applied: false,
        reason: 'node-version-too-low',
        message: `新版本 v${targetRelease.version} 需要 Node.js >= ${targetRelease.minNodeVersion}（当前为 v${this.nodeVersion}）。`
      };
    }

    // Prevent startup retry loops if this exact release previously failed & rolled back
    if (
      !options?.ignoreAutoUpdatePreference &&
      state.lastUpdateRecord?.status === 'rolled_back' &&
      state.lastUpdateRecord.toVersion === targetRelease.version
    ) {
      return {
        applied: false,
        reason: 'previously-rolled-back',
        message: `跳过启动自动重试 v${targetRelease.version}（上次升级曾自动回滚，可在界面中手动重试）。`
      };
    }

    options?.onLog?.(
      stagedArchiveAbsPath
        ? `发现已缓存新版本 v${targetRelease.version}（当前 v${currentVersion}），正在启动前应用无损更新...`
        : `发现新版本 v${targetRelease.version}（当前 v${currentVersion}），正在启动前自动拉取验签并无损更新...`
    );

    try {
      const outcome = await this.applyReleaseInternal(targetRelease, {
        mode: 'startup',
        stagedArchiveAbsPath
      });
      return {
        applied: true,
        fromVersion: outcome.fromVersion,
        toVersion: outcome.toVersion,
        backupDir: outcome.backupDir,
        newPluginIds: outcome.newPluginIds
      };
    } catch (err) {
      await this.clearStagedReleaseStateAndDisk().catch(() => undefined);
      throw err;
    }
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

    // If a background stage is finishing right now, wait briefly so we reuse it cleanly
    if (this.stagingPromise) {
      await this.stagingPromise.catch(() => undefined);
    }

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

    const state = await this.loadState();
    const validStaged = this.resolveValidStagedRecord(state, fromVersion);
    const matchingStagedPath =
      validStaged &&
      validStaged.record.version === release.version &&
      validStaged.record.sha256.toLowerCase() === release.sha256.toLowerCase()
        ? validStaged.absPath
        : undefined;

    return this.applyReleaseInternal(release, {
      mode: 'interactive',
      stagedArchiveAbsPath: matchingStagedPath
    });
  }

  private async applyReleaseInternal(
    release: RemoteReleaseManifest,
    options: {
      mode: 'interactive' | 'startup';
      stagedArchiveAbsPath?: string;
    }
  ): Promise<{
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
      const fromVersion = this.getCurrentVersion();
      if (compareSemver(release.version, fromVersion) <= 0) {
        throw new SpaceOperationError(
          'ALREADY_UP_TO_DATE',
          `当前已是最新版本（v${fromVersion}）。`,
          { statusCode: 400 }
        );
      }

      if (
        this.shellVersion &&
        release.minShellVersion &&
        compareSemver(this.shellVersion, release.minShellVersion) < 0
      ) {
        throw new SpaceOperationError(
          'SHELL_VERSION_TOO_LOW',
          `升级至 v${release.version} 需要桌面客户端壳 >= v${release.minShellVersion}（当前壳版本为 v${this.shellVersion}）。请先点击客户端整包更新。`,
          { statusCode: 409 }
        );
      }

      if (compareSemver(this.nodeVersion, release.minNodeVersion) < 0) {
        throw new SpaceOperationError(
          'NODE_VERSION_TOO_LOW',
          `升级至 v${release.version} 需要 Node.js >= ${release.minNodeVersion}（当前为 v${this.nodeVersion}）。旧版本仍可正常使用。`,
          { statusCode: 409 }
        );
      }

      const preState = await this.loadState();
      const gitProtection = await this.inspectGitWorktreeWithOverlay(preState, fromVersion);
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

      const stagingBaseDir = isSpaceInitializedOnDisk(this.spaceDir)
        ? path.join(resolveUpdaterRuntimeDir(this.spaceDir), 'staging')
        : path.join(os.tmpdir(), 'czero-updater-staging');
      const stagingRoot = path.join(
        stagingBaseDir,
        `release-${release.version}-${Date.now()}`
      );
      const extractedDir = path.join(stagingRoot, 'extracted');
      const rollbackDir = path.join(stagingRoot, 'rollback');

      await fs.mkdir(stagingRoot, { recursive: true });

      let spaceBackupDir: string | null = null;
      let kernelSwapped = false;

      try {
        // Step 1: Load verified staged archive from local disk if available, else download from remote
        let archiveBuf: Buffer | null = null;
        if (options.stagedArchiveAbsPath && fsSync.existsSync(options.stagedArchiveAbsPath)) {
          this.stage = 'verifying';
          await this.emitStatus('stage-verifying');
          try {
            const localBuf = await fs.readFile(options.stagedArchiveAbsPath);
            this.assertVerifiedReleaseBuffer(localBuf, release);
            archiveBuf = localBuf;
          } catch (stagedErr) {
            if (options.mode === 'startup') {
              throw stagedErr;
            }
            // Interactive fallback: staged copy corrupted -> discard & re-download fresh
            await this.clearStagedReleasesOnDisk();
          }
        }

        if (!archiveBuf) {
          this.stage = 'downloading';
          await this.emitStatus('stage-downloading');
          const downloadUrl = resolveArtifactDownloadUrl(
            this.apiBaseUrl,
            release,
            `kind=release&version=${encodeURIComponent(release.version)}`
          );
          archiveBuf = await this.fetchArchiveBuffer(downloadUrl);
          this.assertVerifiedReleaseBuffer(archiveBuf, release);
        }

        // Step 2: Safe extraction into isolated staging directory + structure sanity check
        this.stage = 'verifying';
        await extractTarGzSafe(archiveBuf, extractedDir, {
          allowPath: isAllowedWorkbenchReleasePath
        });
        this.assertExtractedReleaseBundleStructure(extractedDir);

        const verifyNewKernel = await checkReleasePlugins(
          this.repoRoot, this.spaceDir, extractedDir, release.version
        );

        // Step 3: Fast upgrade-scoped snapshot in `my-space/.backups/` + kernel rollback backup
        // Kernel upgrades never mutate `kb/sources/`, `assets/`, `chat-sessions.json`, or `sync/`;
        // skipping those bulky/mirror directories keeps backup sub-second and avoids false-positive
        // sensitive-read blocks under AI Agent / endpoint security brokers.
        this.stage = 'backing-up';
        await this.emitStatus('stage-backing-up');
        if (fsSync.existsSync(path.join(this.spaceDir, 'profile.json'))) {
          const snap = await snapshotSpace(this.spaceDir, {
            scope: 'upgrade',
            skipUnreadableNonCritical: true
          });
          spaceBackupDir = snap.backupDir;
        }
        if (this.desktopRuntimeDir) {
          // Desktop A/B slot apply: never mutate the active slot in place; write isolated slot + pending.json
          this.stage = 'applying';
          await this.emitStatus('stage-applying');
          await stageExtractedKernelIntoSlot({
            runtimeDir: this.desktopRuntimeDir,
            version: release.version,
            extractedDir,
            sha256: release.sha256,
            minShellVersion: release.minShellVersion ?? null
          });

          this.stage = 'migrating';
          await this.emitStatus('stage-migrating');
          if (
            fsSync.existsSync(path.join(this.spaceDir, 'profile.json')) &&
            fsSync.existsSync(path.join(this.spaceDir, 'layout.json'))
          ) {
            await migrateSpace(this.spaceDir, { skipBackup: true });
            await verifyNewKernel?.();
          }
          await loadWorkbenchSnapshot(extractedDir, this.spaceDir);
        } else {
          await copyKernelForRollback(this.repoRoot, rollbackDir);

          // Step 4: Swap managed kernel & built-in plugin files (preserving my-space & */installed)
          this.stage = 'applying';
          await this.emitStatus('stage-applying');
          kernelSwapped = true;
          await syncExtractedReleaseIntoRepo(extractedDir, this.repoRoot);

          // Step 5: Install npm dependencies ONLY if production dependenciesHash changed
          if (
            !previousPkg.bundledRuntime &&
            !isDesktopShellRuntime() &&
            release.dependenciesHash !== previousPkg.dependenciesHash
          ) {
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
        }

        // Record managed Git overlay digests so clean `git clone` users can update consecutively
        const managedGitOverlay = await captureManagedGitOverlay(
          this.repoRoot,
          release.version
        );

        // Step 7: Record update success, clear staged archive, note newly shipped plugins & MCP agents
        const postBuiltins = await this.listBuiltinPluginSummaries();
        const newPluginIds = postBuiltins
          .map((p) => p.id)
          .filter((id) => !preBuiltinIdSet.has(id));
        const linkedAgentsRequiringMcpReconnect = await this.readLinkedAgentsReadOnly();

        await this.clearStagedReleasesOnDisk();
        const state = await this.loadState();
        const updatedState = await writeUpdaterRuntimeState(this.spaceDir, {
          ...state,
          dismissedReleaseVersion: null,
          stagedRelease: null,
          managedGitOverlay,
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

        if (options.mode === 'startup') {
          this.stage = null;
          return {
            ok: true,
            fromVersion,
            toVersion: release.version,
            backupDir: spaceBackupDir,
            newPluginIds,
            linkedAgentsRequiringMcpReconnect,
            restarting: false
          };
        }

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
        if (this.desktopRuntimeDir) {
          await clearPendingSlot(this.desktopRuntimeDir).catch(() => undefined);
        }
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
            ...(options.mode === 'startup' ? { stagedRelease: null } : {}),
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
      const wasRestarting = this.stage === 'restarting';
      this.applyingRelease = false;
      if (!wasRestarting) {
        this.stage = null;
        await this.emitStatus('apply-finished').catch(() => undefined);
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
    const isMember = isMemberPluginId(pluginId);
    if (!isReservedCatalogPluginPrefix(pluginId)) {
      throw new SpaceOperationError(
        'INVALID_OFFICIAL_PLUGIN_ID',
        `云端插件 ID 必须以 "official-"、"core-" 或 "member-" 开头（收到 "${pluginId}"）。`,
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

    if (this.stagingPromise) {
      await this.stagingPromise.catch(() => undefined);
    }

    this.installingPluginId = pluginId;
    this.stage = `plugin:${pluginId}`;

    try {
      let status = await this.getStatus();
      const findInCatalog = (snap: UpdaterStatusSnapshot): CatalogOfficialPlugin | undefined =>
        isMember
          ? (snap.memberCatalogPlugins ?? []).find((p) => p.id === pluginId)
          : snap.catalogPlugins.find((p) => p.id === pluginId);

      let remotePlugin = findInCatalog(status);
      if (!remotePlugin) {
        status = await this.checkForUpdates();
        remotePlugin = findInCatalog(status);
      }

      if (!remotePlugin) {
        throw new SpaceOperationError(
          'PLUGIN_NOT_IN_CATALOG',
          `未在云端${isMember ? '会员' : '官方'}插件目录中找到 "${pluginId}"。`,
          { statusCode: 404 }
        );
      }

      let memberBearerToken: string | null = null;
      if (isMember) {
        if (!this.memberAccountManager) {
          throw new SpaceOperationError(
            'AUTH_REQUIRED',
            '当前工作台未启用会员账号模块，无法安装会员插件。',
            { statusCode: 401 }
          );
        }
        const requiredTier =
          remotePlugin.accessTier === 'trial_or_paid' ? 'trial_or_paid' : 'paid_only';
        const entitlement = await this.memberAccountManager.evaluatePluginEntitlement(
          pluginId,
          requiredTier,
          { refresh: true }
        );
        if (!entitlement.allowed) {
          throw new SpaceOperationError(
            entitlement.reasonCode || 'MEMBERSHIP_REQUIRED',
            entitlement.message,
            { statusCode: entitlement.reasonCode === 'LOGIN_REQUIRED' ? 401 : 403 }
          );
        }
        memberBearerToken = await this.memberAccountManager.getBearerToken();
        if (!memberBearerToken) {
          throw new SpaceOperationError(
            'LOGIN_REQUIRED',
            '请先登录 C-Zero 会员账号后再安装会员插件',
            { statusCode: 401 }
          );
        }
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

      const installedRoot = resolveInstalledAssetsDir(this.repoRoot, 'plugins');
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
        const archiveBuf = await this.fetchArchiveBuffer(downloadUrl, {
          bearerToken: memberBearerToken
        });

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
