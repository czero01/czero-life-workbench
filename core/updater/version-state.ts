import { execFile } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ManagedGitOverlay } from './types.js';

const execFileAsync = promisify(execFile);

const VERSION_DISPLAY_CACHE_TTL_MS = 3_000;

export interface WorkbenchVersionDisplayInput {
  pkgVersion: string;
  isGitRepo: boolean;
  hasMatchingReleaseTag: boolean;
  headMatchesReleaseTag: boolean;
  aheadOfReleaseTag: number;
  aheadOfUpstream: number;
  dirtyTrackedCount: number;
  hasManagedGitOverlayForVersion: boolean;
}

export interface WorkbenchVersionDisplayInfo {
  /** Base version from package.json (e.g. "0.1.2" or "0.1.3") */
  baseVersion: string;
  /** Human-visible version (e.g. "0.1.3-dev" locally when ahead of release tag, or "0.1.3" on release) */
  displayVersion: string;
  /** True when running an unreleased local dev build ahead of the published release tag */
  isLocalDevBuild: boolean;
  /** Optional Chinese tooltip describing why -dev is displayed */
  devVersionHint: string | null;
  aheadCommits: number;
  dirtyTrackedCount: number;
}

interface CachedDisplayEntry {
  expiresAt: number;
  cacheKey: string;
  value: WorkbenchVersionDisplayInfo;
}

const displayCacheByRepo = new Map<string, CachedDisplayEntry>();

export function clearWorkbenchVersionDisplayCache(): void {
  displayCacheByRepo.clear();
}

export function bumpPatchVersion(rawVersion: string): string {
  const clean = rawVersion.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(clean);
  if (!match) {
    return clean || '0.1.0';
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]) + 1;
  return `${major}.${minor}.${patch}`;
}

/**
 * Pure computation of local vs released workbench display version:
 * - End-user ZIP installs or clean Git checkouts matching release tag `v<pkgVersion>`
 *   (or updated via official `managedGitOverlay`) ALWAYS display clean `<pkgVersion>`.
 * - Local developer repos with commits ahead of `v<pkgVersion>` (or manual tracked edits)
 *   automatically display `<nextPatch>-dev` (or `<pkgVersion>-dev` when the tag itself
 *   does not exist yet), and drop `-dev` the instant the official release tag matches HEAD.
 */
export function computeWorkbenchVersionDisplay(
  input: WorkbenchVersionDisplayInput
): WorkbenchVersionDisplayInfo {
  const baseVersion = input.pkgVersion.trim().replace(/^v/i, '') || '0.1.0';

  // Explicit prerelease in package.json (e.g. "0.2.0-dev" or "0.2.0-beta.1")
  if (baseVersion.includes('-')) {
    return {
      baseVersion,
      displayVersion: baseVersion,
      isLocalDevBuild: true,
      devVersionHint: '本地开发版（尚未同步线上正式发布）',
      aheadCommits: Math.max(input.aheadOfReleaseTag, input.aheadOfUpstream),
      dirtyTrackedCount: input.dirtyTrackedCount
    };
  }

  // Non-Git (ZIP) installs or clean Git installs updated via signed official overlay
  if (!input.isGitRepo || (input.hasManagedGitOverlayForVersion && input.dirtyTrackedCount === 0)) {
    return {
      baseVersion,
      displayVersion: baseVersion,
      isLocalDevBuild: false,
      devVersionHint: null,
      aheadCommits: 0,
      dirtyTrackedCount: 0
    };
  }

  if (input.hasMatchingReleaseTag) {
    if (input.headMatchesReleaseTag && input.dirtyTrackedCount === 0) {
      return {
        baseVersion,
        displayVersion: baseVersion,
        isLocalDevBuild: false,
        devVersionHint: null,
        aheadCommits: 0,
        dirtyTrackedCount: 0
      };
    }

    const nextDevVersion = `${bumpPatchVersion(baseVersion)}-dev`;
    const parts: string[] = [];
    if (input.aheadOfReleaseTag > 0) {
      parts.push(`领先已发布 v${baseVersion} 共 ${input.aheadOfReleaseTag} 个提交`);
    } else if (!input.headMatchesReleaseTag) {
      parts.push(`当前提交与已发布标签 v${baseVersion} 不一致`);
    }
    if (input.dirtyTrackedCount > 0) {
      parts.push(`另有 ${input.dirtyTrackedCount} 处未提交源码修改`);
    }
    return {
      baseVersion,
      displayVersion: nextDevVersion,
      isLocalDevBuild: true,
      devVersionHint: `本地未发布开发版（${parts.join('，')}）`,
      aheadCommits: input.aheadOfReleaseTag,
      dirtyTrackedCount: input.dirtyTrackedCount
    };
  }

  // Release tag `v<baseVersion>` does not exist locally yet
  if (input.aheadOfUpstream > 0 || input.dirtyTrackedCount > 0) {
    const parts: string[] = [];
    if (input.aheadOfUpstream > 0) {
      parts.push(`领先远端分支 ${input.aheadOfUpstream} 个提交`);
    }
    if (input.dirtyTrackedCount > 0) {
      parts.push(`有 ${input.dirtyTrackedCount} 处未提交源码修改`);
    }
    return {
      baseVersion,
      displayVersion: `${baseVersion}-dev`,
      isLocalDevBuild: true,
      devVersionHint: `本地未发布开发版（${parts.join('，')}）`,
      aheadCommits: input.aheadOfUpstream,
      dirtyTrackedCount: input.dirtyTrackedCount
    };
  }

  // Shallow clone without tags & clean tree -> show clean release version
  return {
    baseVersion,
    displayVersion: baseVersion,
    isLocalDevBuild: false,
    devVersionHint: null,
    aheadCommits: 0,
    dirtyTrackedCount: 0
  };
}

async function runGitQuiet(repoRoot: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: repoRoot,
      timeout: 2_000,
      maxBuffer: 1024 * 1024
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

function readPackageVersionSync(repoRoot: string): string {
  try {
    const raw = fsSync.readFileSync(path.join(repoRoot, 'package.json'), 'utf-8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim().replace(/^v/i, '');
    }
  } catch {
    // fallback below
  }
  return '0.1.0';
}

function readManagedOverlaySync(spaceDir?: string): ManagedGitOverlay | null {
  if (!spaceDir) return null;
  try {
    const statePath = path.join(path.resolve(spaceDir), '.runtime', 'updater-state.json');
    if (!fsSync.existsSync(statePath)) return null;
    const raw = JSON.parse(fsSync.readFileSync(statePath, 'utf-8')) as {
      managedGitOverlay?: ManagedGitOverlay | null;
    };
    const overlay = raw?.managedGitOverlay;
    if (overlay && typeof overlay.version === 'string' && overlay.fileHashes) {
      return overlay;
    }
  } catch {
    // ignore unreadable state
  }
  return null;
}

export async function resolveWorkbenchVersionDisplay(
  repoRoot: string,
  options?: {
    pkgVersion?: string;
    spaceDir?: string;
    dirtyTrackedCount?: number;
    managedGitOverlay?: ManagedGitOverlay | null;
    bypassCache?: boolean;
  }
): Promise<WorkbenchVersionDisplayInfo> {
  const resolvedRoot = path.resolve(repoRoot);
  const pkgVersion = (options?.pkgVersion ?? readPackageVersionSync(resolvedRoot))
    .trim()
    .replace(/^v/i, '');
  const isGitRepo = fsSync.existsSync(path.join(resolvedRoot, '.git'));

  if (!isGitRepo || pkgVersion.includes('-')) {
    return computeWorkbenchVersionDisplay({
      pkgVersion,
      isGitRepo,
      hasMatchingReleaseTag: false,
      headMatchesReleaseTag: false,
      aheadOfReleaseTag: 0,
      aheadOfUpstream: 0,
      dirtyTrackedCount: options?.dirtyTrackedCount ?? 0,
      hasManagedGitOverlayForVersion: false
    });
  }

  const overlay =
    options?.managedGitOverlay !== undefined
      ? options.managedGitOverlay
      : readManagedOverlaySync(options?.spaceDir);
  const hasManagedGitOverlayForVersion = Boolean(overlay && overlay.version === pkgVersion);

  const cacheKey = `${pkgVersion}|${hasManagedGitOverlayForVersion ? 'ov' : 'no'}|${
    options?.dirtyTrackedCount ?? 'auto'
  }`;
  const now = Date.now();
  if (!options?.bypassCache) {
    const cached = displayCacheByRepo.get(resolvedRoot);
    if (cached && cached.cacheKey === cacheKey && cached.expiresAt > now) {
      return cached.value;
    }
  }

  const tagName = `v${pkgVersion}`;
  const [headSha, tagSha, statusPorcelain] = await Promise.all([
    runGitQuiet(resolvedRoot, ['rev-parse', 'HEAD']),
    runGitQuiet(resolvedRoot, ['rev-parse', '--verify', `${tagName}^{commit}`]),
    options?.dirtyTrackedCount === undefined
      ? runGitQuiet(resolvedRoot, [
          '-c',
          'core.quotepath=false',
          'status',
          '--porcelain',
          '--untracked-files=no'
        ])
      : Promise.resolve(null)
  ]);

  let dirtyTrackedCount = options?.dirtyTrackedCount ?? 0;
  if (options?.dirtyTrackedCount === undefined && statusPorcelain) {
    const lines = statusPorcelain
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.slice(3).trim().startsWith('my-space'));
    if (hasManagedGitOverlayForVersion && overlay) {
      dirtyTrackedCount = lines.filter((line) => {
        let filePart = line.slice(3).trim();
        if (filePart.includes(' -> ')) {
          filePart = filePart.split(' -> ').pop()?.trim() ?? filePart;
        }
        if (filePart.startsWith('"') && filePart.endsWith('"') && filePart.length >= 2) {
          filePart = filePart.slice(1, -1);
        }
        return !Object.prototype.hasOwnProperty.call(overlay.fileHashes, filePart);
      }).length;
    } else {
      dirtyTrackedCount = lines.length;
    }
  }

  const hasMatchingReleaseTag = Boolean(tagSha);
  const headMatchesReleaseTag = Boolean(headSha && tagSha && headSha === tagSha);

  let aheadOfReleaseTag = 0;
  let aheadOfUpstream = 0;
  if (hasMatchingReleaseTag && !headMatchesReleaseTag) {
    const countRaw = await runGitQuiet(resolvedRoot, [
      'rev-list',
      '--count',
      `${tagName}..HEAD`
    ]);
    aheadOfReleaseTag = countRaw ? Number.parseInt(countRaw, 10) || 0 : 0;
  } else if (!hasMatchingReleaseTag && headSha) {
    const upstreamRaw = await runGitQuiet(resolvedRoot, [
      'rev-list',
      '--count',
      '@{u}..HEAD'
    ]);
    aheadOfUpstream = upstreamRaw ? Number.parseInt(upstreamRaw, 10) || 0 : 0;
  }

  const result = computeWorkbenchVersionDisplay({
    pkgVersion,
    isGitRepo: true,
    hasMatchingReleaseTag,
    headMatchesReleaseTag,
    aheadOfReleaseTag,
    aheadOfUpstream,
    dirtyTrackedCount,
    hasManagedGitOverlayForVersion
  });

  displayCacheByRepo.set(resolvedRoot, {
    expiresAt: now + VERSION_DISPLAY_CACHE_TTL_MS,
    cacheKey,
    value: result
  });

  return result;
}
