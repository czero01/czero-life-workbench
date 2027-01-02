import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  listAvailablePluginsWithWarnings,
  pluginToPackManifest,
  readCardDataFile,
  resolveSafeChild
} from '../schema/index.js';
import {
  PLUGIN_HTTP_CAPABILITY_FLAGS,
  PLUGIN_HTTP_CONTRACT_VERSION,
  PLUGIN_HTTP_FROZEN_ROUTES,
  PLUGIN_HTTP_NOTIFICATION_ROUTES,
  decodePluginBusCursor
} from './contract.js';

/** Read-only compatibility inventory. Never return record contents, settings, or tokens. */
export async function pluginCompatibilityInventory(repoRoot: string, spaceDir: string) {
  const { plugins } = await listAvailablePluginsWithWarnings(repoRoot, spaceDir);
  const checks = [
    `http:${PLUGIN_HTTP_CONTRACT_VERSION}`,
    ...Object.entries(PLUGIN_HTTP_CAPABILITY_FLAGS).filter(([, enabled]) => enabled).map(([key]) => `feature:${key}`),
    ...Object.values(PLUGIN_HTTP_FROZEN_ROUTES),
    ...Object.values(PLUGIN_HTTP_NOTIFICATION_ROUTES),
    `cursor:${decodePluginBusCursor('v1:42')}:${decodePluginBusCursor('42')}`
  ];
  for (const { manifest, source, enabled } of plugins) {
    const id = manifest.id;
    checks.push(`${id}:source:${source}`, `${id}:enabled:${enabled}`);
    // User and installed manifests stay in place during a kernel update. Verify that
    // the replacement loader still interprets their existing communication rules.
    if (source !== 'official') {
      checks.push(`${id}:mode:${manifest.slots.workspace?.kind ?? 'molds'}`);
      for (const permission of manifest.permissions) checks.push(`${id}:permission:${permission}`);
      for (const ref of manifest.connectorRefs) checks.push(`${id}:connector:${ref}`);
      for (const output of manifest.slots.dataBus?.produces ?? []) {
        checks.push(`${id}:produces:${output.dataType}:${output.includesMedia}`);
      }
      for (const rule of manifest.slots.dataBus?.consumes ?? []) {
        const sources = [...(rule.fromPlugins ?? [])].sort().join(',');
        for (const type of rule.dataTypes) {
          checks.push(`${id}:consumes:${type}:${sources}:${rule.delivery}:${rule.includeMedia}:${Boolean(rule.webhookPath)}`);
        }
      }
    }
    for (const card of pluginToPackManifest(manifest, source)?.cards ?? []) {
      const key = `${id}:card:${card.id}:${card.mold}:${card.dataFile}`;
      checks.push(key);
      const file = resolveSafeChild(spaceDir, 'data', id, card.dataFile);
      // An existing unreadable card is a separate repair issue, not a new regression.
      const stat = await fs.lstat(file).catch(() => null);
      if (stat?.isFile() && await readCardDataFile(file, card).then(() => true, () => false)) {
        checks.push(`${key}:readable`);
      }
    }
  }
  return checks;
}

function safeRealpath(targetPath: string): string {
  try {
    return fsSync.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

// The updater launches the verified replacement build in a fresh process so the old
// Node module cache cannot inadvertently validate the new release with old schemas.
if (
  (!process.env.CZERO_ESBUILD_ENTRY || process.env.CZERO_ESBUILD_ENTRY === 'upgrade-probe') &&
  process.argv[1] &&
  safeRealpath(process.argv[1]) === safeRealpath(fileURLToPath(import.meta.url))
) {
  pluginCompatibilityInventory(process.argv[2], process.argv[3]).then(
    checks => process.stdout.write(JSON.stringify(checks)),
    () => { process.exitCode = 1; }
  );
}
