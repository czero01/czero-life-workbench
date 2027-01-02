#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPluginManager } from '../core/plugins/index.js';
import { createUpdaterManager } from '../core/updater/index.js';

export interface AutoUpdateCliOptions {
  repoRoot: string;
  spaceDir: string;
  checkRemote: boolean;
  ignoreAutoUpdatePreference: boolean;
  json: boolean;
}

export function parseAutoUpdateCliArgs(
  argv: string[],
  defaultRepoRoot: string
): AutoUpdateCliOptions {
  let repoRoot = defaultRepoRoot;
  let spaceDir: string | undefined;
  let checkRemote = true;
  let ignoreAutoUpdatePreference = false;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--repo-root' && argv[i + 1]) {
      repoRoot = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--repo-root=')) {
      repoRoot = path.resolve(arg.slice('--repo-root='.length));
    } else if (arg === '--space-dir' && argv[i + 1]) {
      spaceDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--space-dir=')) {
      spaceDir = path.resolve(arg.slice('--space-dir='.length));
    } else if (arg === '--offline') {
      checkRemote = false;
    } else if (arg === '--force') {
      ignoreAutoUpdatePreference = true;
    } else if (arg === '--json') {
      json = true;
    }
  }

  return {
    repoRoot,
    spaceDir: spaceDir ?? path.join(repoRoot, 'my-space'),
    checkRemote,
    ignoreAutoUpdatePreference,
    json
  };
}

export async function runAutoUpdateCli(
  argv: string[] = process.argv.slice(2),
  defaultRepoRoot?: string
): Promise<number> {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const resolvedDefaultRoot =
    defaultRepoRoot ??
    (__dirname.includes(`${path.sep}dist${path.sep}server${path.sep}`)
      ? path.resolve(__dirname, '..', '..', '..')
      : path.resolve(__dirname, '..'));

  const options = parseAutoUpdateCliArgs(argv, resolvedDefaultRoot);
  const pluginManager = createPluginManager({
    repoRoot: options.repoRoot,
    spaceDir: options.spaceDir,
    ingestDocuments: async () => ({ added: 0, updated: 0, skipped: 0 })
  });
  const updater = createUpdaterManager({
    repoRoot: options.repoRoot,
    spaceDir: options.spaceDir,
    pluginManager
  });

  try {
    const beforeVersion = updater.getCurrentVersion();
    const outcome = await updater.syncAndApplyUpdateOnStartup({
      checkRemote: options.checkRemote,
      ignoreAutoUpdatePreference: options.ignoreAutoUpdatePreference,
      onLog: options.json ? undefined : (msg) => console.log(`[czero-update] ${msg}`)
    });

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            currentVersion: updater.getCurrentVersion(),
            previousVersion: beforeVersion,
            ...outcome
          },
          null,
          2
        )
      );
      return 0;
    }

    if (outcome.applied) {
      console.log(
        `[czero-update] 已无损升级至 v${outcome.toVersion}（原版本 v${outcome.fromVersion}）${
          outcome.backupDir ? `，备份目录：${outcome.backupDir}` : ''
        }`
      );
      return 0;
    }

    const reasonText =
      outcome.message ||
      (outcome.reason === 'already-current'
        ? `当前已是最新版本（v${beforeVersion}）。`
        : outcome.reason === 'auto-update-disabled'
          ? `已跳过自动更新（你在设置中关闭了自动更新；如需手动强制拉取请传 --force）。`
          : `未执行更新（${outcome.reason ?? 'unknown'}，当前版本 v${beforeVersion}）。`);
    console.log(`[czero-update] ${reasonText}`);
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (options.json) {
      console.log(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      console.warn(`[czero-update] 自动更新未完成（${message}），当前本地版本不受影响。`);
    }
    return 1;
  }
}

const isDirectExecution =
  !process.env.CZERO_ESBUILD_ENTRY &&
  Boolean(process.argv[1]) &&
  path.basename(fileURLToPath(import.meta.url)).startsWith('auto-update.') &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runAutoUpdateCli().then((code) => {
    process.exit(code);
  });
}
