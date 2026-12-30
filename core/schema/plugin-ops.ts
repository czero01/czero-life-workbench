import fs from 'node:fs/promises';
import path from 'node:path';
import { safeIdSchema } from './ids.js';
import { resolveSafeChild } from './paths.js';
import {
  type PluginManifest,
  PluginManifestSchema,
  type PluginNavSlot,
  type PluginRegistryFile,
  PluginRegistryFileSchema,
  type PluginSource,
  type PluginStateOverride,
  type PluginWorkspaceConfig,
  RESERVED_PLUGIN_IDS,
  type ResolvedPlugin,
  resolvePluginWorkspaceSrc
} from './plugin.js';

export interface PluginLookupResult {
  manifest: PluginManifest;
  source: PluginSource;
  pluginDir: string | null;
  manifestPath: string;
  state: PluginStateOverride;
  enabled: boolean;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function readPluginRegistryFile(
  spaceDir?: string
): Promise<{ registry: PluginRegistryFile; warnings: string[] }> {
  const empty = PluginRegistryFileSchema.parse({});
  if (!spaceDir) {
    return { registry: empty, warnings: [] };
  }
  const registryPath = resolveSafeChild(spaceDir, 'plugins', 'registry.json');
  if (!(await pathExists(registryPath))) {
    return { registry: empty, warnings: [] };
  }
  try {
    const raw = await fs.readFile(registryPath, 'utf-8');
    const parsed = PluginRegistryFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      return {
        registry: empty,
        warnings: [
          `Invalid plugin registry ${registryPath}: ${parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`
        ]
      };
    }
    return { registry: parsed.data, warnings: [] };
  } catch (err) {
    return {
      registry: empty,
      warnings: [
        `Failed to load plugin registry ${registryPath}: ${
          err instanceof Error ? err.message : String(err)
        }`
      ]
    };
  }
}

async function scanPluginDirectories(
  baseDir: string,
  options: {
    skipNames?: Set<string>;
    source: 'official' | 'installed';
    states: Record<string, PluginStateOverride>;
  }
): Promise<{ plugins: PluginLookupResult[]; warnings: string[] }> {
  const plugins: PluginLookupResult[] = [];
  const warnings: string[] = [];

  if (!(await pathExists(baseDir))) {
    return { plugins, warnings };
  }

  const entries = await fs.readdir(baseDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    if (options.skipNames?.has(entry.name)) continue;

    if (!safeIdSchema.safeParse(entry.name).success) {
      warnings.push(`Skipped plugin directory "${entry.name}": invalid safeId`);
      continue;
    }

    if (RESERVED_PLUGIN_IDS.has(entry.name)) {
      warnings.push(
        `Skipped plugin directory "${entry.name}": ID collides with a built-in workbench cabin or official pack`
      );
      continue;
    }

    let pluginDir: string;
    let manifestPath: string;
    try {
      pluginDir = resolveSafeChild(baseDir, entry.name);
      manifestPath = resolveSafeChild(pluginDir, 'plugin.json');
    } catch (err) {
      warnings.push(
        `Skipped plugin directory "${entry.name}": ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      continue;
    }

    if (!(await pathExists(manifestPath))) {
      continue;
    }

    try {
      const raw = await fs.readFile(manifestPath, 'utf-8');
      const parsed = PluginManifestSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        warnings.push(
          `Invalid plugin manifest at ${manifestPath}: ${parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`
        );
        continue;
      }
      if (parsed.data.id !== entry.name) {
        warnings.push(
          `Plugin manifest id "${parsed.data.id}" does not match folder name "${entry.name}"`
        );
        continue;
      }
      if (RESERVED_PLUGIN_IDS.has(parsed.data.id)) {
        warnings.push(
          `Plugin manifest id "${parsed.data.id}" collides with a reserved workbench ID`
        );
        continue;
      }

      const state = options.states[parsed.data.id] ?? { enabled: true };
      plugins.push({
        manifest: parsed.data,
        source: options.source,
        pluginDir,
        manifestPath,
        state,
        enabled: state.enabled !== false
      });
    } catch (err) {
      warnings.push(
        `Failed to load plugin manifest ${manifestPath}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  return { plugins, warnings };
}

export async function listAvailablePluginsWithWarnings(
  repoRoot: string,
  spaceDir?: string
): Promise<{ plugins: PluginLookupResult[]; warnings: string[] }> {
  const pluginsById = new Map<string, PluginLookupResult>();
  const warnings: string[] = [];

  const { registry, warnings: registryWarnings } = await readPluginRegistryFile(spaceDir);
  warnings.push(...registryWarnings);

  const officialResult = await scanPluginDirectories(path.join(repoRoot, 'plugins'), {
    skipNames: new Set(['installed']),
    source: 'official',
    states: registry.states
  });
  for (const item of officialResult.plugins) {
    pluginsById.set(item.manifest.id, item);
  }
  warnings.push(...officialResult.warnings);

  const installedResult = await scanPluginDirectories(
    path.join(repoRoot, 'plugins', 'installed'),
    {
      source: 'installed',
      states: registry.states
    }
  );
  for (const item of installedResult.plugins) {
    if (pluginsById.has(item.manifest.id)) {
      warnings.push(
        `Installed plugin "${item.manifest.id}" collides with an official plugin ID and was skipped.`
      );
      continue;
    }
    pluginsById.set(item.manifest.id, item);
  }
  warnings.push(...installedResult.warnings);

  if (spaceDir) {
    const registryPath = resolveSafeChild(spaceDir, 'plugins', 'registry.json');
    for (const [keyId, manifest] of Object.entries(registry.registered)) {
      if (keyId !== manifest.id) {
        warnings.push(
          `Registered plugin entry "${keyId}" mismatches manifest.id "${manifest.id}" and was skipped.`
        );
        continue;
      }
      if (RESERVED_PLUGIN_IDS.has(manifest.id)) {
        warnings.push(
          `Registered plugin "${manifest.id}" collides with a reserved workbench ID and was skipped.`
        );
        continue;
      }
      if (pluginsById.has(manifest.id)) {
        // Directory-installed plugin takes precedence over user-registered entry with same ID
        continue;
      }
      const state = registry.states[manifest.id] ?? { enabled: true };
      pluginsById.set(manifest.id, {
        manifest,
        source: 'registered',
        pluginDir: null,
        manifestPath: registryPath,
        state,
        enabled: state.enabled !== false
      });
    }
  }

  const sorted = Array.from(pluginsById.values()).sort((a, b) => {
    const orderDiff = (a.manifest.slots.navOrder ?? 100) - (b.manifest.slots.navOrder ?? 100);
    if (orderDiff !== 0) return orderDiff;
    return a.manifest.id.localeCompare(b.manifest.id);
  });

  return {
    plugins: sorted,
    warnings
  };
}

export async function resolvePluginLookup(
  repoRoot: string,
  spaceDir: string | undefined,
  pluginId: string
): Promise<PluginLookupResult | null> {
  if (!safeIdSchema.safeParse(pluginId).success) {
    return null;
  }
  const { plugins } = await listAvailablePluginsWithWarnings(repoRoot, spaceDir);
  return plugins.find((p) => p.manifest.id === pluginId) ?? null;
}

export function buildResolvedPlugin(
  lookup: PluginLookupResult,
  tokenMeta?: { hasToken: boolean; preview?: string }
): ResolvedPlugin {
  const { manifest, source, state, enabled } = lookup;
  const effectiveNav: PluginNavSlot = state.navOverride ?? manifest.slots.nav;
  const effectiveNavLabel =
    state.navLabelOverride?.trim() || manifest.slots.navLabel?.trim() || manifest.name;

  let effectiveWorkspace: PluginWorkspaceConfig | null = manifest.slots.workspace
    ? { ...manifest.slots.workspace }
    : null;

  if (effectiveWorkspace && effectiveWorkspace.kind === 'remote-url') {
    if (state.urlOverride) {
      effectiveWorkspace.url = state.urlOverride;
    }
    if (state.healthUrlOverride !== undefined) {
      effectiveWorkspace.healthUrl = state.healthUrlOverride;
    }
    if (state.useProxyOverride !== undefined) {
      effectiveWorkspace.useProxy = state.useProxyOverride;
    }
  }

  const workspaceSrc = resolvePluginWorkspaceSrc(manifest.id, effectiveWorkspace);
  const externalUrl =
    effectiveWorkspace?.kind === 'remote-url' && effectiveWorkspace.url
      ? effectiveWorkspace.url
      : null;

  return {
    id: manifest.id,
    source,
    enabled,
    manifest,
    effectiveNav,
    effectiveNavLabel,
    effectiveWorkspace,
    workspaceSrc,
    externalUrl,
    ingestEndpoint: `/api/plugins/${encodeURIComponent(manifest.id)}/ingest`,
    healthEndpoint: `/api/plugins/${encodeURIComponent(manifest.id)}/health`,
    hasIngestToken: Boolean(tokenMeta?.hasToken),
    ...(tokenMeta?.preview ? { ingestTokenPreview: tokenMeta.preview } : {}),
    ...(state.lastIngestAt ? { lastIngestAt: state.lastIngestAt } : {}),
    ...(state.lastIngestStats ? { lastIngestStats: state.lastIngestStats } : {}),
    cardCount: manifest.slots.bentoCards.length,
    editable: source === 'registered'
  };
}
