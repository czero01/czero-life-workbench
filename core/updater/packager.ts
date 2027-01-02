import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { MCP_STABLE_ENTRYPOINT_SEGMENTS } from '../mcp-server/contract.js';
import {
  type PluginAccessTier,
  PluginManifestSchema,
  type PluginWorkspaceKind,
  isMemberPluginId,
  isReservedOfficialPluginPrefix,
  resolvePluginAccessTier
} from '../schema/index.js';
import {
  computeDependenciesHash,
  sha256Hex,
  signPluginArtifact,
  signReleaseArtifact
} from './crypto.js';
import { prepareObfuscatedMemberPluginStage } from './obfuscator.js';
import { type TarPackEntry, normalizeSafeArchiveRelPath, packTarGzEntries } from './tar.js';

/**
 * Top-level files and directories included in a pre-built workbench release archive.
 * User space (`my-space/`), external installed assets (`<dir>/installed/`), `.git/`,
 * `node_modules/`, and any `.env*` or `.secrets` files are strictly forbidden.
 */
export const RELEASE_INCLUDED_TOP_DIRS = [
  'core',
  'dist',
  'plugins',
  'themes',
  'connectors',
  'scripts',
  'docs',
  '.codex',
  'my-space.example'
] as const;

export const RELEASE_INCLUDED_ROOT_FILES = [
  'package.json',
  'package-lock.json',
  'tsconfig.server.json',
  'tsconfig.web.json',
  'vite.config.ts',
  'install.sh',
  'install.bat',
  'start.command',
  'start.bat',
  'README.md',
  'GETTING-STARTED.md',
  'AGENTS.md'
] as const;

const FORBIDDEN_RELEASE_SEGMENTS = new Set([
  'my-space',
  'member-plugins',
  'node_modules',
  '.git',
  '.secrets',
  '.vault',
  '.backups',
  '.runtime',
  '.DS_Store'
]);

export function isAllowedWorkbenchReleasePath(relPath: string): boolean {
  let norm: string;
  try {
    norm = normalizeSafeArchiveRelPath(relPath);
  } catch {
    return false;
  }

  const segments = norm.split('/');
  for (const seg of segments) {
    if (FORBIDDEN_RELEASE_SEGMENTS.has(seg)) return false;
    if (seg.startsWith('.tmp-') || seg.startsWith('.removed-')) return false;
  }

  const base = segments[segments.length - 1];
  if (
    base === '.env' ||
    (base.startsWith('.env.') && base !== '.env.example') ||
    base.endsWith('.pem') ||
    base.endsWith('.key')
  ) {
    return false;
  }

  // Protect community/cloud installed asset directories during kernel upgrades
  if (
    segments.length >= 2 &&
    (segments[0] === 'plugins' ||
      segments[0] === 'themes' ||
      segments[0] === 'connectors' ||
      segments[0] === 'packs') &&
    segments[1] === 'installed'
  ) {
    return false;
  }

  if (segments.length === 1) {
    return (RELEASE_INCLUDED_ROOT_FILES as readonly string[]).includes(segments[0]);
  }

  return (RELEASE_INCLUDED_TOP_DIRS as readonly string[]).includes(segments[0]);
}

export function isAllowedPluginBundlePath(relPath: string): boolean {
  let norm: string;
  try {
    norm = normalizeSafeArchiveRelPath(relPath);
  } catch {
    return false;
  }

  const segments = norm.split('/');
  for (const seg of segments) {
    if (
      FORBIDDEN_RELEASE_SEGMENTS.has(seg) ||
      seg.startsWith('.') ||
      seg.startsWith('.tmp-')
    ) {
      return false;
    }
  }

  const base = segments[segments.length - 1];
  if (base.endsWith('.pem') || base.endsWith('.key')) {
    return false;
  }

  if (norm === 'plugin.json' || norm === 'README.md') {
    return true;
  }
  if (
    segments.length === 1 &&
    /^restart\.(mjs|js|sh|command)$/i.test(segments[0]!)
  ) {
    return true;
  }
  return (
    segments[0] === 'defaults' ||
    segments[0] === 'web' ||
    segments[0] === 'assets' ||
    segments[0] === 'scripts' ||
    segments[0] === 'server'
  );
}

async function collectDirectoryFiles(
  rootDir: string,
  relPrefix: string,
  allowFn: (relPath: string) => boolean,
  out: TarPackEntry[]
): Promise<void> {
  const currentAbs = relPrefix ? path.join(rootDir, relPrefix) : rootDir;
  if (!fsSync.existsSync(currentAbs)) return;

  const entries = await fs.readdir(currentAbs, { withFileTypes: true });
  for (const entry of entries) {
    const entryRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) {
      continue;
    }
    if (entry.isDirectory()) {
      if (
        FORBIDDEN_RELEASE_SEGMENTS.has(entry.name) ||
        ((relPrefix === 'plugins' ||
          relPrefix === 'themes' ||
          relPrefix === 'connectors' ||
          relPrefix === 'packs') &&
          entry.name === 'installed')
      ) {
        continue;
      }
      await collectDirectoryFiles(rootDir, entryRel, allowFn, out);
    } else if (entry.isFile()) {
      if (allowFn(entryRel)) {
        out.push({
          relPath: entryRel,
          absPath: path.join(rootDir, entryRel)
        });
      }
    }
  }
}

export interface PackedWorkbenchReleaseBundle {
  version: string;
  minNodeVersion: string;
  minShellVersion?: string;
  schemaVersion: string;
  dependenciesHash: string;
  bundledRuntime: boolean;
  archiveBuffer: Buffer;
  fileSize: number;
  sha256: string;
  signatureBase64: string;
  fileCount: number;
  builtinPlugins: Array<{
    id: string;
    name: string;
    description: string;
    icon: string;
  }>;
}

export async function buildSignedWorkbenchReleaseBundle(options: {
  repoRoot: string;
  privateKeyPem: string;
  versionOverride?: string;
  minNodeVersion?: string;
  minShellVersion?: string;
  schemaVersion?: string;
  /** When true, packs the zero-node_modules esbuild desktop kernel from `dist/desktop-kernel/` (~5-9 MB). */
  desktopSlim?: boolean;
}): Promise<PackedWorkbenchReleaseBundle> {
  const sourceRoot = options.desktopSlim
    ? path.join(path.resolve(options.repoRoot), 'dist', 'desktop-kernel')
    : path.resolve(options.repoRoot);
  const repoRoot = sourceRoot;
  if (options.desktopSlim && !fsSync.existsSync(path.join(repoRoot, 'package.json'))) {
    throw new Error(
      'Missing dist/desktop-kernel/. Run "npm run build && npm run build:desktop-kernel" before packing a desktop-slim release.'
    );
  }
  const pkgPath = path.join(repoRoot, 'package.json');
  const rawPkg = JSON.parse(await fs.readFile(pkgPath, 'utf-8')) as {
    version?: string;
    dependencies?: Record<string, unknown>;
    engines?: { node?: string };
  };

  const version = (options.versionOverride ?? rawPkg.version ?? '').trim();
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid release version "${version}" (expected x.y.z semver)`);
  }

  const distServerEntry = path.join(repoRoot, 'dist', 'server', 'core', 'server', 'index.js');
  const distMcpEntry = path.join(repoRoot, ...MCP_STABLE_ENTRYPOINT_SEGMENTS);
  const distWebEntry = path.join(repoRoot, 'dist', 'web', 'index.html');
  if (
    !fsSync.existsSync(distServerEntry) ||
    !fsSync.existsSync(distMcpEntry) ||
    !fsSync.existsSync(distWebEntry)
  ) {
    throw new Error(
      'Missing compiled dist/ artifacts (server, mcp-server, or web). Run "npm run build" before packing a release bundle.'
    );
  }

  const entries: TarPackEntry[] = [];
  for (const rootFile of RELEASE_INCLUDED_ROOT_FILES) {
    const abs = path.join(repoRoot, rootFile);
    if (fsSync.existsSync(abs) && isAllowedWorkbenchReleasePath(rootFile)) {
      entries.push({ relPath: rootFile, absPath: abs });
    }
  }

  for (const topDir of RELEASE_INCLUDED_TOP_DIRS) {
    await collectDirectoryFiles(repoRoot, topDir, isAllowedWorkbenchReleasePath, entries);
  }

  // If versionOverride differs from package.json on disk, stage an overridden package.json
  let tempDir: string | null = null;
  try {
    let effectivePkgObj: Record<string, unknown> = rawPkg as Record<string, unknown>;
    if (options.versionOverride && options.versionOverride.trim() !== rawPkg.version) {
      tempDir = await fs.mkdtemp(path.join(repoRoot, '.tmp-release-pkg-'));
      effectivePkgObj = { ...rawPkg, version };
      const tempPkgPath = path.join(tempDir, 'package.json');
      await fs.writeFile(tempPkgPath, `${JSON.stringify(effectivePkgObj, null, 2)}\n`, 'utf-8');
      const idx = entries.findIndex((e) => e.relPath === 'package.json');
      if (idx >= 0) {
        entries[idx] = { relPath: 'package.json', absPath: tempPkgPath };
      } else {
        entries.push({ relPath: 'package.json', absPath: tempPkgPath });
      }
    }

    const dependenciesHash = computeDependenciesHash(effectivePkgObj);
    const minNodeVersion = options.minNodeVersion?.trim() || '22.5.0';
    const schemaVersion = options.schemaVersion?.trim() || '2.0.0';

    const archiveBuffer = await packTarGzEntries(entries);
    const fileSize = archiveBuffer.length;
    const sha256 = sha256Hex(archiveBuffer);
    const signatureBase64 = signReleaseArtifact(
      {
        version,
        sha256,
        fileSize,
        minNodeVersion,
        dependenciesHash
      },
      options.privateKeyPem
    );

    // Collect built-in plugins metadata for release highlights
    const builtinPlugins: PackedWorkbenchReleaseBundle['builtinPlugins'] = [];
    const pluginsRoot = path.join(repoRoot, 'plugins');
    if (fsSync.existsSync(pluginsRoot)) {
      const dirEntries = await fs.readdir(pluginsRoot, { withFileTypes: true });
      for (const d of dirEntries) {
        if (!d.isDirectory() || d.name === 'installed' || d.name.startsWith('.')) continue;
        const manifestFile = path.join(pluginsRoot, d.name, 'plugin.json');
        if (!fsSync.existsSync(manifestFile)) continue;
        try {
          const parsed = PluginManifestSchema.parse(
            JSON.parse(await fs.readFile(manifestFile, 'utf-8'))
          );
          builtinPlugins.push({
            id: parsed.id,
            name: parsed.name,
            description: parsed.description,
            icon: parsed.icon
          });
        } catch {
          // ignore malformed non-manifest dirs
        }
      }
    }

    const minShellVersion = options.minShellVersion?.trim() || undefined;
    return {
      version,
      minNodeVersion,
      ...(minShellVersion ? { minShellVersion } : {}),
      schemaVersion,
      dependenciesHash,
      bundledRuntime: Boolean(options.desktopSlim || (effectivePkgObj as { czeroBundledRuntime?: unknown }).czeroBundledRuntime === true),
      archiveBuffer,
      fileSize,
      sha256,
      signatureBase64,
      fileCount: entries.length,
      builtinPlugins
    };
  } finally {
    if (tempDir) {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export interface PackedOfficialPluginBundle {
  id: string;
  name: string;
  version: string;
  minWorkbenchVersion: string;
  icon: string;
  accentToken: string;
  category: 'core' | 'official' | 'member' | 'custom' | 'plugin';
  pluginKind: 'official' | 'member';
  accessTier: PluginAccessTier;
  isObfuscated: boolean;
  workspaceKind: PluginWorkspaceKind;
  description: string;
  author: string;
  archiveBuffer: Buffer;
  fileSize: number;
  sha256: string;
  signatureBase64: string;
  fileCount: number;
  obfuscatedFiles?: string[];
}

export async function buildSignedOfficialPluginBundle(options: {
  pluginDir: string;
  privateKeyPem: string;
  minWorkbenchVersion?: string;
}): Promise<PackedOfficialPluginBundle> {
  const pluginDir = path.resolve(options.pluginDir);
  const manifestPath = path.join(pluginDir, 'plugin.json');
  if (!fsSync.existsSync(manifestPath)) {
    throw new Error(`Missing plugin.json in "${pluginDir}"`);
  }

  const manifest = PluginManifestSchema.parse(
    JSON.parse(await fs.readFile(manifestPath, 'utf-8'))
  );

  if (!isReservedOfficialPluginPrefix(manifest.id)) {
    throw new Error(
      `Official catalog plugin ID "${manifest.id}" must start with "official-" (or "core-") so it never collides with user-created boards.`
    );
  }

  const entries: TarPackEntry[] = [];
  await collectDirectoryFiles(pluginDir, '', isAllowedPluginBundlePath, entries);
  if (!entries.some((e) => e.relPath === 'plugin.json')) {
    throw new Error('Plugin archive is missing plugin.json');
  }

  const minWorkbenchVersion =
    options.minWorkbenchVersion?.trim() || manifest.minWorkbenchVersion || '0.1.0';
  const archiveBuffer = await packTarGzEntries(entries);
  const fileSize = archiveBuffer.length;
  const sha256 = sha256Hex(archiveBuffer);
  const signatureBase64 = signPluginArtifact(
    {
      id: manifest.id,
      version: manifest.version,
      sha256,
      fileSize,
      minWorkbenchVersion
    },
    options.privateKeyPem
  );

  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    minWorkbenchVersion,
    icon: manifest.icon,
    accentToken: manifest.accentToken,
    category: manifest.category ?? 'official',
    pluginKind: 'official',
    accessTier: 'free',
    isObfuscated: false,
    workspaceKind: manifest.slots.workspace?.kind ?? 'molds',
    description: manifest.description,
    author: manifest.author ?? 'C-Zero Official',
    archiveBuffer,
    fileSize,
    sha256,
    signatureBase64,
    fileCount: entries.length
  };
}

/**
 * Builds, obfuscates (esbuild minify + XOR/Base64 string-table encoding, stripping maps/src),
 * packs, and Ed25519-signs a closed-source paid/trial Member Plugin (`member-*`).
 */
export async function buildSignedMemberPluginBundle(options: {
  pluginDir: string;
  privateKeyPem: string;
  minWorkbenchVersion?: string;
  accessTierOverride?: 'trial_or_paid' | 'paid_only';
  obfuscate?: boolean;
}): Promise<PackedOfficialPluginBundle> {
  const pluginDir = path.resolve(options.pluginDir);
  const manifestPath = path.join(pluginDir, 'plugin.json');
  if (!fsSync.existsSync(manifestPath)) {
    throw new Error(`Missing plugin.json in "${pluginDir}"`);
  }

  const rawManifestObj = JSON.parse(await fs.readFile(manifestPath, 'utf-8')) as Record<
    string,
    unknown
  >;
  const manifest = PluginManifestSchema.parse(rawManifestObj);

  if (!isMemberPluginId(manifest.id)) {
    throw new Error(
      `Member plugin ID "${manifest.id}" must start with "member-" to stay strictly isolated from official free plugins and user boards.`
    );
  }

  const accessTier: 'trial_or_paid' | 'paid_only' =
    options.accessTierOverride ??
    (resolvePluginAccessTier(manifest) === 'trial_or_paid'
      ? 'trial_or_paid'
      : 'paid_only');

  const shouldObfuscate = options.obfuscate !== false;
  const stagingDir = await fs.mkdtemp(
    path.join(path.dirname(pluginDir), `.tmp-member-pack-${manifest.id}-`)
  );

  try {
    let obfuscatedFiles: string[] = [];
    if (shouldObfuscate) {
      const stageRes = await prepareObfuscatedMemberPluginStage({
        sourcePluginDir: pluginDir,
        stagingDir,
        pluginId: manifest.id,
        version: manifest.version
      });
      obfuscatedFiles = stageRes.obfuscatedJsFiles;
    } else {
      await fs.cp(pluginDir, stagingDir, { recursive: true });
    }

    // Stamp normalized category/accessTier/isObfuscated into staged plugin.json
    const stagedManifestPath = path.join(stagingDir, 'plugin.json');
    const stampedManifest = {
      ...rawManifestObj,
      category: 'member',
      accessTier,
      isObfuscated: shouldObfuscate
    };
    await fs.writeFile(
      stagedManifestPath,
      `${JSON.stringify(stampedManifest, null, 2)}\n`,
      'utf-8'
    );

    const entries: TarPackEntry[] = [];
    await collectDirectoryFiles(stagingDir, '', isAllowedPluginBundlePath, entries);
    if (!entries.some((e) => e.relPath === 'plugin.json')) {
      throw new Error('Member plugin archive is missing plugin.json');
    }

    const minWorkbenchVersion =
      options.minWorkbenchVersion?.trim() || manifest.minWorkbenchVersion || '0.1.0';
    const archiveBuffer = await packTarGzEntries(entries);
    const fileSize = archiveBuffer.length;
    const sha256 = sha256Hex(archiveBuffer);
    const signatureBase64 = signPluginArtifact(
      {
        id: manifest.id,
        version: manifest.version,
        sha256,
        fileSize,
        minWorkbenchVersion
      },
      options.privateKeyPem
    );

    return {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      minWorkbenchVersion,
      icon: manifest.icon,
      accentToken: manifest.accentToken,
      category: 'member',
      pluginKind: 'member',
      accessTier,
      isObfuscated: shouldObfuscate,
      workspaceKind: manifest.slots.workspace?.kind ?? 'local-bundle',
      description: manifest.description,
      author: manifest.author ?? 'C-Zero Member',
      archiveBuffer,
      fileSize,
      sha256,
      signatureBase64,
      fileCount: entries.length,
      obfuscatedFiles
    };
  } finally {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
