import { studioLayout } from '../schema/appearance.js';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  type AnyMoldPayload,
  type Layout,
  LayoutSchema,
  type Profile,
  ProfileSchema,
  type ResolvedCard,
  type ResolvedPack,
  type ResolvedPlugin,
  type ResolvedTheme,
  type WorkbenchSnapshot,
  buildCrossPackSynergyHints,
  buildDefaultLayout,
  buildDefaultMoldPayload,
  buildEmptyMoldPayload,
  buildResolvedPlugin,
  compareSemver,
  createMinimalProfile,
  ensureMinimalSpace,
  isCleanStartProfile,
  listAvailablePacksWithWarnings,
  listAvailablePluginsWithWarnings,
  listAvailableThemesWithWarnings,
  readCardDataFile,
  resolveSafeChild
} from '../schema/index.js';
import { readDiskKernelVersion } from '../mcp-server/contract.js';
import { createPluginEventBus } from '../plugins/event-bus.js';
import { getPluginTokenMeta } from '../plugins/tokens.js';
import { resolveWorkbenchVersionDisplay } from '../updater/version-state.js';

export function hasInitializedSpace(spaceDir: string): boolean {
  return (
    fsSync.existsSync(path.join(spaceDir, 'profile.json')) &&
    fsSync.existsSync(path.join(spaceDir, 'layout.json'))
  );
}

async function copySeedTreeIfMissing(srcDir: string, destDir: string): Promise<void> {
  await fs.mkdir(destDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });

  for (const entry of entries) {
    if (entry.name === '.backups' || entry.name.startsWith('.tmp-')) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      await copySeedTreeIfMissing(srcPath, destPath);
    } else if (entry.isFile()) {
      if (!fsSync.existsSync(destPath)) {
        await fs.copyFile(srcPath, destPath);
      }
    }
  }
}

export async function seedSpaceFromExampleIfNeeded(
  repoRoot: string,
  spaceDir: string
): Promise<boolean> {
  if (hasInitializedSpace(spaceDir)) {
    return false;
  }

  const exampleDir = path.join(repoRoot, 'my-space.example');
  if (hasInitializedSpace(exampleDir)) {
    await copySeedTreeIfMissing(exampleDir, spaceDir);
    await fs.mkdir(path.join(spaceDir, 'plugins'), { recursive: true });
    await fs.mkdir(path.join(spaceDir, 'data'), { recursive: true });
    return true;
  }

  await ensureMinimalSpace(repoRoot, spaceDir, { seedDefaults: true });
  return true;
}

export async function loadWorkbenchSnapshot(
  repoRoot: string,
  spaceDir: string
): Promise<WorkbenchSnapshot> {
  const warnings: string[] = [];
  const initialized = hasInitializedSpace(spaceDir);
  const isDemoFallback = !initialized;

  const exampleDir = path.join(repoRoot, 'my-space.example');
  const effectiveSpaceDir: string | null = initialized
    ? spaceDir
    : hasInitializedSpace(exampleDir)
      ? exampleDir
      : null;

  let profile: Profile;
  if (effectiveSpaceDir) {
    try {
      const rawProfile = await fs.readFile(
        resolveSafeChild(effectiveSpaceDir, 'profile.json'),
        'utf-8'
      );
      profile = ProfileSchema.parse(JSON.parse(rawProfile));
    } catch (err) {
      warnings.push(
        `Failed to parse profile.json (${err instanceof Error ? err.message : String(err)}); using minimal profile fallback.`
      );
      profile = createMinimalProfile();
    }
  } else {
    profile = createMinimalProfile();
  }

  let layout: Layout;
  if (effectiveSpaceDir) {
    try {
      const rawLayout = await fs.readFile(
        resolveSafeChild(effectiveSpaceDir, 'layout.json'),
        'utf-8'
      );
      layout = LayoutSchema.parse(JSON.parse(rawLayout));
    } catch (err) {
      warnings.push(
        `Failed to parse layout.json (${err instanceof Error ? err.message : String(err)}); using minimal layout fallback.`
      );
      layout = await buildDefaultLayout(repoRoot, spaceDir);
    }
  } else {
    layout = await buildDefaultLayout(repoRoot, spaceDir);
  }

  const themeScan = await listAvailableThemesWithWarnings(repoRoot);
  warnings.push(...themeScan.warnings);
  const themes: ResolvedTheme[] = themeScan.themes.map((t) => ({
    manifest: t.manifest,
    source: t.source,
    stylesheetUrl: t.stylesheetUrl
  }));

  layout = studioLayout(layout);
  const activeTheme =
    themes.find((t) => t.manifest.id === layout.activeTheme) ??
    themes[0] ??
    null;

  if (!themes.some((t) => t.manifest.id === layout.activeTheme)) {
    warnings.push(
      `Configured activeTheme "${layout.activeTheme}" was not found; falling back to "${activeTheme?.manifest.id ?? 'none'}".`
    );
  }

  const packScan = await listAvailablePacksWithWarnings(
    repoRoot,
    effectiveSpaceDir ?? undefined
  );
  warnings.push(...packScan.warnings);

  const enabledSet = new Set(layout.enabledPacks);
  const cleanStart = initialized && isCleanStartProfile(profile);
  const resolvedPacks: ResolvedPack[] = [];

  for (const packLookup of packScan.packs) {
    const packId = packLookup.manifest.id;
    const isEnabled = enabledSet.has(packId);
    const cards: ResolvedCard[] = [];

    for (const cardDef of packLookup.manifest.cards) {
      let data: AnyMoldPayload | null = null;
      let error: string | undefined;

      if (effectiveSpaceDir) {
        const cardDataPath = resolveSafeChild(
          effectiveSpaceDir,
          'data',
          packId,
          cardDef.dataFile
        );
        if (fsSync.existsSync(cardDataPath)) {
          try {
            data = await readCardDataFile(cardDataPath, cardDef);
          } catch (err) {
            error = err instanceof Error ? err.message : String(err);
            warnings.push(`Card "${packId}/${cardDef.id}": ${error}`);
          }
        } else if (cleanStart) {
          // Clean-start space must NEVER resurrect fake demo data from packs/*/defaults/*
          data = buildEmptyMoldPayload(cardDef, packId);
        } else if (packLookup.packDir) {
          const defaultPath = resolveSafeChild(
            packLookup.packDir,
            'defaults',
            cardDef.dataFile
          );
          if (fsSync.existsSync(defaultPath)) {
            try {
              data = await readCardDataFile(defaultPath, cardDef);
            } catch (err) {
              if (isEnabled) {
                error = err instanceof Error ? err.message : String(err);
                warnings.push(`Default card "${packId}/${cardDef.id}": ${error}`);
              }
            }
          } else if (packLookup.source === 'plugin') {
            data = buildEmptyMoldPayload(cardDef, packId);
          } else if (isEnabled) {
            error = `Missing card data file: data/${packId}/${cardDef.dataFile}`;
            warnings.push(`Card "${packId}/${cardDef.id}": ${error}`);
          }
        } else if (packLookup.source === 'plugin') {
          data = buildEmptyMoldPayload(cardDef, packId);
        } else if (isEnabled) {
          error = `Missing card data file: data/${packId}/${cardDef.dataFile}`;
          warnings.push(`Card "${packId}/${cardDef.id}": ${error}`);
        }
      } else {
        if (packLookup.packDir) {
          const defaultPath = resolveSafeChild(
            packLookup.packDir,
            'defaults',
            cardDef.dataFile
          );
          if (fsSync.existsSync(defaultPath)) {
            try {
              data = await readCardDataFile(defaultPath, cardDef);
            } catch {
              data = isEnabled ? buildDefaultMoldPayload(cardDef) : null;
            }
          } else {
            data = isEnabled ? buildDefaultMoldPayload(cardDef) : null;
          }
        } else {
          data = isEnabled ? buildDefaultMoldPayload(cardDef) : null;
        }
      }

      cards.push({
        id: cardDef.id,
        title: cardDef.title,
        subtitle: cardDef.subtitle,
        mold: cardDef.mold,
        dataFile: cardDef.dataFile,
        defaultSize: cardDef.defaultSize,
        homeFeatured: cardDef.homeFeatured,
        description: cardDef.description,
        data,
        ...(error ? { error } : {})
      });
    }

    const override = layout.packOverrides[packId];
    resolvedPacks.push({
      manifest: packLookup.manifest,
      source: packLookup.source,
      ...(packLookup.source === 'plugin' ? { pluginId: packId } : {}),
      customTitle: override?.customTitle,
      accentOverride: override?.accentOverride,
      cards
    });
  }

  const pluginScan = await listAvailablePluginsWithWarnings(
    repoRoot,
    effectiveSpaceDir ?? undefined
  );
  const resolvedPlugins: ResolvedPlugin[] = [];
  const workbenchVersion = readDiskKernelVersion(repoRoot);
  const versionDisplay = await resolveWorkbenchVersionDisplay(repoRoot, {
    pkgVersion: workbenchVersion,
    spaceDir: effectiveSpaceDir ?? spaceDir
  });
  const pluginIssues = pluginScan.issues;
  const bus = effectiveSpaceDir ? createPluginEventBus({ spaceDir: effectiveSpaceDir }) : null;
  const diagnostics = await bus?.diagnostics().catch(() => {
    pluginIssues.push({ source: 'registered', code: 'BUS_CURSOR_UNREADABLE' });
    return null;
  });
  for (const id of diagnostics?.invalid ?? []) {
    pluginIssues.push({ id, source: 'registered', code: 'BUS_CURSOR_UNREADABLE' });
  }
  for (const pluginLookup of pluginScan.plugins) {
    const tokenMeta = effectiveSpaceDir
      ? await getPluginTokenMeta(effectiveSpaceDir, pluginLookup.manifest.id)
      : { hasToken: false };
    const plugin = buildResolvedPlugin(pluginLookup, tokenMeta);
    plugin.workbenchVersion = workbenchVersion;
    plugin.busDiagnostics = diagnostics?.records.get(plugin.id);
    const minimum = plugin.manifest.minWorkbenchVersion;
    if (minimum && compareSemver(workbenchVersion, minimum) < 0) {
      pluginIssues.push({ id: plugin.id, source: plugin.source, code: 'KERNEL_TOO_OLD' });
    }
    resolvedPlugins.push(plugin);
  }

  // Ensure default-enabled official core builtin card plugins (such as core-ledger
  // or core-obsidian when upgrading an existing space whose layout.json pre-dated them)
  // are reflected in resolved enabledPacks AND home bentoCards unless explicitly disabled
  // in plugins/state.json or already explicitly configured/hidden in layout.bentoCards.
  const resolvedEnabledPacks = [...layout.enabledPacks];
  const resolvedEnabledSet = new Set(resolvedEnabledPacks);
  const resolvedBentoCards = [...layout.bentoCards];
  const existingCardKeys = new Set(
    resolvedBentoCards.map((entry) => `${entry.packId}/${entry.cardId}`)
  );
  let nextCardOrder =
    resolvedBentoCards.reduce((max, entry) => Math.max(max, entry.order ?? 0), -1) + 1;
  let bentoCardsChanged = false;

  for (const plugin of resolvedPlugins) {
    if (
      plugin.source === 'official' &&
      plugin.category === 'core' &&
      plugin.effectiveWorkspace?.kind === 'builtin' &&
      plugin.cardCount > 0 &&
      plugin.enabled &&
      !resolvedEnabledSet.has(plugin.id)
    ) {
      resolvedEnabledPacks.push(plugin.id);
      resolvedEnabledSet.add(plugin.id);
      for (const card of plugin.manifest.slots.bentoCards) {
        if (!card.homeFeatured) continue;
        const key = `${plugin.id}/${card.id}`;
        if (!existingCardKeys.has(key)) {
          resolvedBentoCards.push({
            packId: plugin.id,
            cardId: card.id,
            size: card.defaultSize,
            order: nextCardOrder++,
            hidden: false
          });
          existingCardKeys.add(key);
          bentoCardsChanged = true;
        }
      }
    }
  }
  if (resolvedEnabledPacks.length !== layout.enabledPacks.length || bentoCardsChanged) {
    layout = {
      ...layout,
      enabledPacks: resolvedEnabledPacks,
      bentoCards: resolvedBentoCards
    };
  }

  const enabledPacks = resolvedPacks.filter((p) => resolvedEnabledSet.has(p.manifest.id));
  const crossPackSynergyHints = buildCrossPackSynergyHints(
    profile,
    layout.enabledPacks,
    enabledPacks
  );

  return {
    spaceDir,
    isDemoFallback,
    profile,
    layout,
    activeTheme,
    themes,
    packs: resolvedPacks,
    plugins: resolvedPlugins,
    workbenchVersion,
    workbenchDisplayVersion: versionDisplay.displayVersion,
    ...(versionDisplay.devVersionHint
      ? { workbenchVersionDetail: versionDisplay.devVersionHint }
      : {}),
    pluginIssues,
    crossPackSynergyHints,
    warnings,
    timestamp: new Date().toISOString()
  };
}
