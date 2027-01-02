import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { pluginCompatibilityInventory } from './upgrade-probe.js';
import {
  type PluginManifest,
  PluginManifestSchema,
  SpaceOperationError,
  compareSemver,
  isReservedOfficialPluginPrefix,
  isSafeRestartScriptRelativePath,
  listAvailablePluginsWithWarnings,
  resolveSafeChild
} from '../schema/index.js';

function reject(id: string, reason: string): never {
  throw new SpaceOperationError(
    'PLUGIN_COMPATIBILITY_CONFLICT',
    `插件「${id}」更新已暂停，${reason}。原文件已保留，请先检查插件兼容性。`,
    { statusCode: 409 }
  );
}

/** Existing data and subscriptions must still be addressable after a package swap. */
export function assertPluginUpgradeCompatible(previous: PluginManifest, next: PluginManifest) {
  if (previous.id !== next.id) reject(previous.id, '插件 ID 发生变化');
  if (previous.slots.kb?.enabled !== false && next.slots.kb?.enabled === false &&
      previous.permissions.includes('kb:write:self')) reject(previous.id, '升级会关闭原有知识库写入');
  for (const card of previous.slots.bentoCards) {
    const replacement = next.slots.bentoCards.find(c => c.id === card.id);
    if (!replacement || replacement.dataFile !== card.dataFile || replacement.mold !== card.mold) {
      reject(previous.id, `卡片 ${card.id} 的 ID、数据文件或模具不兼容`);
    }
  }
  for (const output of previous.slots.dataBus?.produces ?? []) {
    const replacement = next.slots.dataBus?.produces.find(p => p.dataType === output.dataType);
    if (!replacement || (output.includesMedia && !replacement.includesMedia)) {
      reject(previous.id, `缺少原有输出类型或媒体能力 ${output.dataType}`);
    }
  }
  for (const permission of previous.permissions) {
    if (!next.permissions.includes(permission)) reject(previous.id, `升级会移除已有能力 ${permission}`);
  }
  for (const original of previous.slots.dataBus?.consumes ?? []) {
    for (const dataType of original.dataTypes) {
      const compatible = next.slots.dataBus?.consumes.some(rule =>
        rule.dataTypes.includes(dataType) &&
        (!rule.fromPlugins?.length || (original.fromPlugins?.length &&
          original.fromPlugins.every(id => rule.fromPlugins!.includes(id)))) &&
        (!original.includeMedia || rule.includeMedia) &&
        (!original.webhookPath || Boolean(rule.webhookPath)) &&
        (original.delivery === rule.delivery || rule.delivery === 'both')
      );
      if (!compatible) reject(previous.id, `原有订阅 ${dataType} 的来源、媒体或投递方式发生变化`);
    }
  }
  for (const field of previous.slots.settingsSchema) {
    const replacement = next.slots.settingsSchema.find(f => f.key === field.key);
    if (!replacement || replacement.type !== field.type || field.options?.some(option =>
      !replacement.options?.some(candidate => candidate.value === option.value)
    )) reject(previous.id, `设置项 ${field.key} 不兼容`);
  }
}

export async function readUpgradeManifest(dir: string, id: string): Promise<PluginManifest> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(dir, 'plugin.json'), 'utf-8'));
    const manifest = PluginManifestSchema.parse(raw);
    if (manifest.id === id) return manifest;
  } catch {
    // Never include JSON fragments or absolute paths from a local manifest in errors.
  }
  return reject(id, '无法验证原插件清单或目录 ID');
}

export async function assertBundleReady(dir: string, manifest: PluginManifest, version: string) {
  if (manifest.minWorkbenchVersion && compareSemver(version, manifest.minWorkbenchVersion) < 0) {
    reject(manifest.id, `至少需要工作台 ${manifest.minWorkbenchVersion}`);
  }
  const ws = manifest.slots.workspace;
  if (ws?.kind === 'local-bundle') {
    const entry = resolveSafeChild(dir, ...(ws.bundleEntry ?? 'web/index.html').split('/'));
    if (!(await fs.stat(entry).catch(() => null))?.isFile()) reject(manifest.id, '缺少静态工作区入口');
  }
  if (ws?.kind === 'remote-url' && ws.restartScript) {
    if (!isSafeRestartScriptRelativePath(ws.restartScript)) {
      reject(manifest.id, '声明了不安全的本地启动脚本路径');
    }
    const scriptFile = resolveSafeChild(dir, ...ws.restartScript.trim().split('/'));
    if (!(await fs.stat(scriptFile).catch(() => null))?.isFile()) {
      reject(manifest.id, '缺少声明的本地启动脚本');
    }
  }
}

/** Run against the verified staging tree, before removing any current files. */
export async function checkReleasePlugins(
  repoRoot: string, spaceDir: string, staging: string, version: string
) {
  const probePath = path.join('dist', 'server', 'core', 'plugins', 'upgrade-probe.js');
  const hasProbe = async (root: string) =>
    fs.stat(path.join(root, probePath)).then(s => s.isFile(), () => false);
  const canProbe = await hasProbe(staging);
  if (!canProbe && await hasProbe(repoRoot)) reject('内核', '更新包缺少插件兼容性检查入口');
  const current = await listAvailablePluginsWithWarnings(repoRoot, spaceDir);
  const incoming = await listAvailablePluginsWithWarnings(staging);
  const stagedById = new Map(incoming.plugins.map(p => [p.manifest.id, p]));
  for (const issue of incoming.issues) reject(issue.id ?? '未知', '更新包包含无法加载的插件');
  const replacesPlugins = await fs.stat(path.join(staging, 'plugins')).then(s => s.isDirectory(), () => false);
  for (const old of current.plugins) {
    const id = old.manifest.id;
    const staged = stagedById.get(id);
    if (old.source !== 'official') {
      if (staged) reject(id, '更新包与自建或已安装插件同名');
    } else if (staged) {
      assertPluginUpgradeCompatible(old.manifest, staged.manifest);
    } else if (replacesPlugins && !old.isLegacyPack) {
      reject(id, '更新包未保留原有内置插件');
    }
  }
  for (const { manifest, pluginDir } of incoming.plugins) {
    const id = manifest.id;
    if (!isReservedOfficialPluginPrefix(id) && !current.plugins.some(p => p.manifest.id === id && p.source === 'official')) {
      reject(id, '新增内置插件必须使用 core- 或 official- 前缀');
    }
    if (current.issues.some(issue => issue.source !== 'official' && issue.id === id && issue.code !== 'INVALID_STATE')) {
      reject(id, '本地有同名插件尚未成功加载');
    }
    if (pluginDir) await assertBundleReady(pluginDir, manifest, version);
  }

  if (!canProbe) return;
  const before = await pluginCompatibilityInventory(repoRoot, spaceDir);
  return async () => {
    let checks: Set<string>;
    try {
      const { stdout } = await promisify(execFile)(
        process.execPath, [path.join(repoRoot, probePath), repoRoot, spaceDir],
        { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }
      );
      checks = new Set(JSON.parse(stdout));
    } catch {
      return reject('内核', '新版插件加载器未能完成检查');
    }
    const missing = before.find(key => !checks.has(key));
    if (missing) reject(missing.split(':')[0], '新版内核未能保留已加载插件、卡片可读性或接口契约');
  };
}
