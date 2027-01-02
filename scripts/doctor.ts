import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRepoRoot, resolveSpaceDir } from '../core/schema/paths.js';
import {
  NODE_DOWNLOAD_URLS,
  checkBuildArtifacts,
  checkNodeRequirement,
  detectLocalCliTools
} from './setup.js';

export type DoctorCheckStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheckItem {
  id: string;
  title: string;
  status: DoctorCheckStatus;
  summary: string;
  details?: Record<string, unknown>;
  fixCommand?: string;
  fixHint?: string;
}

export interface DoctorReport {
  ok: boolean;
  overallStatus: 'healthy' | 'warning' | 'error';
  timestamp: string;
  repoRoot: string;
  spaceDir: string;
  port: number;
  platform: NodeJS.Platform;
  nodeVersion: string;
  summary: {
    pass: number;
    warn: number;
    fail: number;
    total: number;
  };
  checks: DoctorCheckItem[];
}

export interface SqliteFts5ProbeResult {
  available: boolean;
  fts5Supported: boolean;
  error?: string;
}

export interface KbIndexInspection {
  indexPath: string;
  indexExists: boolean;
  indexSizeBytes: number;
  sourceFileCount: number;
  docCount: number | null;
  chunkCount: number | null;
  error?: string;
}

export interface ConnectorsInspection {
  configPath: string;
  configExists: boolean;
  configuredCount: number;
  enabledCount: number;
  officialAvailableCount: number;
  installedPluginCount: number;
  error?: string;
}

export interface PortProbeResult {
  port: number;
  state: 'running' | 'free' | 'occupied';
  url: string;
  healthPayload?: Record<string, unknown>;
  error?: string;
}

export interface DoctorOptions {
  repoRoot?: string;
  spaceDir?: string;
  port?: number;
  nodeVersion?: string;
  envPath?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  extraCliDirs?: string[];
  includeDefaultCliDirs?: boolean;
  healthTimeoutMs?: number;
  sqliteProbeFn?: () => Promise<SqliteFts5ProbeResult>;
  portProbeFn?: (port: number) => Promise<PortProbeResult>;
}

export interface ParsedDoctorArgs {
  json: boolean;
  noColor: boolean;
  port?: number;
  spaceDir?: string;
  repoRoot?: string;
  help: boolean;
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function probeNodeSqliteFts5(): Promise<SqliteFts5ProbeResult> {
  try {
    const sqliteModule = (await import('node:sqlite')) as {
      DatabaseSync: new (
        location: string,
        options?: { readOnly?: boolean }
      ) => {
        exec: (sql: string) => void;
        prepare: (sql: string) => {
          run: (...params: unknown[]) => unknown;
          get: (...params: unknown[]) => Record<string, unknown> | undefined;
        };
        close: () => void;
      };
    };

    if (typeof sqliteModule.DatabaseSync !== 'function') {
      return {
        available: false,
        fts5Supported: false,
        error: 'node:sqlite DatabaseSync export is unavailable'
      };
    }

    const db = new sqliteModule.DatabaseSync(':memory:');
    try {
      db.exec('CREATE VIRTUAL TABLE _czero_doctor_fts USING fts5(title, body);');
      db.prepare('INSERT INTO _czero_doctor_fts(title, body) VALUES (?, ?)').run(
        '贾维斯 知识库',
        '合同 报价 163 邮箱 fts5 probe'
      );
      const row = db
        .prepare("SELECT COUNT(*) AS cnt FROM _czero_doctor_fts WHERE _czero_doctor_fts MATCH 'fts5'")
        .get();
      const matchedCount = Number(row?.cnt ?? 0);
      return {
        available: true,
        fts5Supported: matchedCount >= 1,
        ...(matchedCount < 1 ? { error: 'FTS5 MATCH query returned 0 rows' } : {})
      };
    } finally {
      db.close();
    }
  } catch (err) {
    return {
      available: false,
      fts5Supported: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

async function countFilesRecursively(dirPath: string): Promise<number> {
  if (!(await pathExists(dirPath))) {
    return 0;
  }
  let count = 0;
  const stack: string[] = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        count += 1;
      }
    }
  }
  return count;
}

export async function inspectKbIndex(spaceDir: string): Promise<KbIndexInspection> {
  const indexPath = path.join(spaceDir, 'kb', 'index.sqlite');
  const sourcesDir = path.join(spaceDir, 'kb', 'sources');
  const sourceFileCount = await countFilesRecursively(sourcesDir);
  const indexExists = await pathExists(indexPath);

  if (!indexExists) {
    return {
      indexPath,
      indexExists: false,
      indexSizeBytes: 0,
      sourceFileCount,
      docCount: null,
      chunkCount: null
    };
  }

  let indexSizeBytes = 0;
  try {
    const stat = await fs.stat(indexPath);
    indexSizeBytes = stat.size;
  } catch {
    indexSizeBytes = 0;
  }

  try {
    const sqliteModule = (await import('node:sqlite')) as {
      DatabaseSync: new (
        location: string,
        options?: { readOnly?: boolean }
      ) => {
        prepare: (sql: string) => {
          get: (...params: unknown[]) => Record<string, unknown> | undefined;
        };
        close: () => void;
      };
    };

    const db = new sqliteModule.DatabaseSync(indexPath, { readOnly: true });
    try {
      const hasTable = (name: string): boolean => {
        const row = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(name);
        return Boolean(row?.name);
      };

      const docCount = hasTable('documents')
        ? Number(db.prepare('SELECT COUNT(*) AS cnt FROM documents').get()?.cnt ?? 0)
        : 0;
      const chunkCount = hasTable('chunks')
        ? Number(db.prepare('SELECT COUNT(*) AS cnt FROM chunks').get()?.cnt ?? 0)
        : 0;

      return {
        indexPath,
        indexExists: true,
        indexSizeBytes,
        sourceFileCount,
        docCount,
        chunkCount
      };
    } finally {
      db.close();
    }
  } catch (err) {
    return {
      indexPath,
      indexExists: true,
      indexSizeBytes,
      sourceFileCount,
      docCount: null,
      chunkCount: null,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

async function countManifestSubdirs(baseDir: string, excludeNames: string[] = []): Promise<number> {
  if (!(await pathExists(baseDir))) {
    return 0;
  }
  try {
    const entries = await fs.readdir(baseDir, { withFileTypes: true });
    let count = 0;
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || excludeNames.includes(entry.name)) {
        continue;
      }
      if (await pathExists(path.join(baseDir, entry.name, 'connector.json'))) {
        count += 1;
      }
    }
    return count;
  } catch {
    return 0;
  }
}

function parseConnectorConfigsSummary(raw: unknown): {
  configuredCount: number;
  enabledCount: number;
} {
  if (Array.isArray(raw)) {
    const enabledCount = raw.filter(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        (item as { enabled?: unknown }).enabled === true
    ).length;
    return { configuredCount: raw.length, enabledCount };
  }

  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as Record<string, unknown>;
    if (obj.connectors && typeof obj.connectors === 'object') {
      return parseConnectorConfigsSummary(obj.connectors);
    }
    if (Array.isArray(obj.items)) {
      return parseConnectorConfigsSummary(obj.items);
    }
    const entries = Object.entries(obj).filter(
      ([key, value]) =>
        key !== 'schemaVersion' &&
        key !== 'updatedAt' &&
        typeof value === 'object' &&
        value !== null
    );
    const enabledCount = entries.filter(
      ([, value]) => (value as { enabled?: unknown }).enabled === true
    ).length;
    return { configuredCount: entries.length, enabledCount };
  }

  return { configuredCount: 0, enabledCount: 0 };
}

export async function inspectConnectorsConfig(
  spaceDir: string,
  repoRoot: string
): Promise<ConnectorsInspection> {
  const configPath = path.join(spaceDir, 'connectors', 'configs.json');
  const officialAvailableCount = await countManifestSubdirs(
    path.join(repoRoot, 'connectors'),
    ['installed']
  );
  const installedPluginCount = await countManifestSubdirs(
    path.join(repoRoot, 'connectors', 'installed')
  );

  const configExists = await pathExists(configPath);
  if (!configExists) {
    return {
      configPath,
      configExists: false,
      configuredCount: 0,
      enabledCount: 0,
      officialAvailableCount,
      installedPluginCount
    };
  }

  try {
    const text = await fs.readFile(configPath, 'utf-8');
    const parsed = JSON.parse(text) as unknown;
    const { configuredCount, enabledCount } = parseConnectorConfigsSummary(parsed);
    return {
      configPath,
      configExists: true,
      configuredCount,
      enabledCount,
      officialAvailableCount,
      installedPluginCount
    };
  } catch (err) {
    return {
      configPath,
      configExists: true,
      configuredCount: 0,
      enabledCount: 0,
      officialAvailableCount,
      installedPluginCount,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

async function probeTcpPortFree(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => {
      resolve(false);
    });
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '127.0.0.1');
  });
}

export async function probeWorkbenchPort(
  port: number,
  options?: { timeoutMs?: number }
): Promise<PortProbeResult> {
  const url = `http://127.0.0.1:${port}`;
  const healthUrl = `${url}/api/health`;
  const timeoutMs = options?.timeoutMs ?? 1200;

  // 1. Try /api/health probe first
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(healthUrl, {
      signal: controller.signal,
      headers: { Connection: 'close' }
    });
    if (res.ok) {
      const body = (await res.json()) as Record<string, unknown>;
      if (body && body.ok === true) {
        return {
          port,
          state: 'running',
          url,
          healthPayload: body
        };
      }
    }
  } catch {
    // Not running workbench on this port; fall through to TCP bind check
  } finally {
    clearTimeout(timer);
  }

  // 2. Check if port is free or occupied by another process
  const isFree = await probeTcpPortFree(port);
  if (isFree) {
    return {
      port,
      state: 'free',
      url
    };
  }

  return {
    port,
    state: 'occupied',
    url,
    error: `Port ${port} is occupied by a non-workbench process`
  };
}

export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorReport> {
  const repoRoot = options.repoRoot
    ? path.resolve(options.repoRoot)
    : resolveRepoRoot(import.meta.url);
  const spaceDir = resolveSpaceDir(options.spaceDir, repoRoot);
  const port = options.port ?? (Number(process.env.PORT) || 4310);
  const platform = options.platform ?? process.platform;
  const isDesktopShell = process.env.CZERO_DESKTOP_SHELL === '1';

  const checks: DoctorCheckItem[] = [];

  // 1. Node.js & node:sqlite FTS5 live probe
  const nodeCheck = checkNodeRequirement(options.nodeVersion);
  const sqliteProbe = options.sqliteProbeFn
    ? await options.sqliteProbeFn()
    : await probeNodeSqliteFts5();

  if (nodeCheck.status === 'error' || !sqliteProbe.available || !sqliteProbe.fts5Supported) {
    const isHardFail =
      nodeCheck.status === 'error' || !sqliteProbe.available || !sqliteProbe.fts5Supported;
    checks.push({
      id: 'node-sqlite',
      title: 'Node.js 版本与内置 SQLite FTS5 探针',
      status: isHardFail ? 'fail' : 'warn',
      summary: !nodeCheck.meetsRecommended
        ? `当前 ${nodeCheck.currentVersion}（推荐 >= 22.5.0），node:sqlite FTS5 探针${sqliteProbe.fts5Supported ? '通过' : '不可用'}`
        : `Node.js ${nodeCheck.currentVersion}，但 node:sqlite FTS5 探针失败：${sqliteProbe.error ?? '未知错误'}`,
      details: {
        nodeVersion: nodeCheck.currentVersion,
        meetsRecommended: nodeCheck.meetsRecommended,
        sqliteAvailable: sqliteProbe.available,
        fts5Supported: sqliteProbe.fts5Supported,
        probeError: sqliteProbe.error ?? null
      },
      ...(isDesktopShell
        ? {}
        : {
            fixCommand:
              platform === 'darwin'
                ? 'brew install node@22  # 或从 https://npmmirror.com/mirrors/node/ 下载 22 LTS / 24 LTS 安装包'
                : `访问 ${NODE_DOWNLOAD_URLS.chinaMirror}（或 ${NODE_DOWNLOAD_URLS.official}）安装 Node.js 22 LTS / 24 LTS`
          }),
      fixHint: isDesktopShell
        ? '当前桌面客户端内置运行时缺少 SQLite FTS5 模块，请更新至最新桌面客户端版本。'
        : 'C-Zero v2.0 零依赖本地知识库需要 Node.js >= 22.15.0（或 24 LTS）内置的 node:sqlite FTS5 支持。'
    });
  } else {
    checks.push({
      id: 'node-sqlite',
      title: 'Node.js 版本与内置 SQLite FTS5 探针',
      status: 'pass',
      summary: `Node.js ${nodeCheck.currentVersion}，内置 node:sqlite + FTS5 实测通过`,
      details: {
        nodeVersion: nodeCheck.currentVersion,
        meetsRecommended: true,
        sqliteAvailable: true,
        fts5Supported: true
      }
    });
  }

  // 2. Build artifacts & freshness
  const buildStatus = await checkBuildArtifacts(repoRoot);
  if (!buildStatus.allReady) {
    checks.push({
      id: 'build-artifacts',
      title: '生产构建产物 (dist/)',
      status: 'fail',
      summary: `缺少构建文件：${buildStatus.missingPaths.join(', ')}`,
      details: {
        serverBuilt: buildStatus.serverBuilt,
        mcpBuilt: buildStatus.mcpBuilt,
        webBuilt: buildStatus.webBuilt,
        missingPaths: buildStatus.missingPaths
      },
      fixCommand: 'npm run build',
      fixHint: '运行一次构建即可生成服务端、MCP 入口与前端静态资源。'
    });
  } else if (buildStatus.isStale) {
    checks.push({
      id: 'build-artifacts',
      title: '生产构建产物 (dist/)',
      status: 'warn',
      summary: 'dist/ 产物存在，但源码有更新，建议重新编译',
      details: {
        serverBuilt: true,
        mcpBuilt: true,
        webBuilt: true,
        isStale: true
      },
      fixCommand: 'npm run build',
      fixHint: '重新编译后重启工作台即可加载最新代码。'
    });
  } else {
    checks.push({
      id: 'build-artifacts',
      title: '生产构建产物 (dist/)',
      status: 'pass',
      summary: 'dist/server（含 MCP 入口）与 dist/web 构建完整且为最新',
      details: {
        serverBuilt: true,
        mcpBuilt: true,
        webBuilt: true,
        isStale: false
      }
    });
  }

  // 3. my-space initialization, .secrets & optional .vault (stat-only) permissions
  const hasProfile = await pathExists(path.join(spaceDir, 'profile.json'));
  const hasLayout = await pathExists(path.join(spaceDir, 'layout.json'));
  const secretsDir = path.join(spaceDir, '.secrets');
  const hasSecretsDir = await pathExists(secretsDir);
  const vaultDir = path.join(spaceDir, '.vault');
  const hasVaultDir = await pathExists(vaultDir);
  const v2DirsMissing: string[] = [];
  for (const rel of [path.join('kb', 'sources'), 'connectors', '.secrets']) {
    if (!(await pathExists(path.join(spaceDir, rel)))) {
      v2DirsMissing.push(rel.split(path.sep).join('/'));
    }
  }

  let secretsModeOctal: string | null = null;
  let secretsPermissionInsecure = false;
  const insecureSecretFiles: string[] = [];
  let vaultModeOctal: string | null = null;
  let vaultPermissionInsecure = false;
  const insecureVaultFiles: string[] = [];

  if (hasSecretsDir && platform !== 'win32') {
    try {
      const stat = await fs.stat(secretsDir);
      const perm = stat.mode & 0o777;
      secretsModeOctal = `0${perm.toString(8)}`;
      if ((perm & 0o077) !== 0) {
        secretsPermissionInsecure = true;
      }
      const files = await fs.readdir(secretsDir, { withFileTypes: true });
      for (const f of files) {
        if (!f.isFile()) continue;
        const fStat = await fs.stat(path.join(secretsDir, f.name));
        if (((fStat.mode & 0o777) & 0o077) !== 0) {
          insecureSecretFiles.push(f.name);
        }
      }
    } catch {
      // ignore stat failure
    }
  }

  // Strictly fs.stat-only permission audit on optional .vault/ — NEVER read or decrypt vault contents
  if (hasVaultDir && platform !== 'win32') {
    try {
      const vStat = await fs.stat(vaultDir);
      const vPerm = vStat.mode & 0o777;
      vaultModeOctal = `0${vPerm.toString(8)}`;
      if ((vPerm & 0o077) !== 0) {
        vaultPermissionInsecure = true;
      }
      for (const encFile of ['vault.enc.json', 'bills.enc.json']) {
        const encPath = path.join(vaultDir, encFile);
        if (await pathExists(encPath)) {
          const fStat = await fs.stat(encPath);
          if (((fStat.mode & 0o777) & 0o077) !== 0) {
            insecureVaultFiles.push(encFile);
          }
        }
      }
    } catch {
      // ignore stat failure
    }
  }

  if (!hasProfile || !hasLayout) {
    checks.push({
      id: 'space-and-secrets',
      title: '个人空间 (my-space/) 与密钥目录权限',
      status: 'warn',
      summary: `个人空间尚未初始化（${spaceDir}），当前将以空白工作台启动并在首次保存时自动初始化`,
      details: {
        spaceDir,
        hasProfile,
        hasLayout,
        v2DirsMissing,
        secretsModeOctal,
        vaultModeOctal
      },
      ...(isDesktopShell ? {} : { fixCommand: 'npx tsx scripts/setup.ts' }),
      fixHint: isDesktopShell
        ? '在工作台内新增或保存任意内容后会自动补齐个人空间与 v2.0 目录。'
        : '运行一键配置即可安全初始化空白 my-space/ 与 v2.0 目录（绝不覆盖已有数据）。'
    });
  } else if (
    secretsPermissionInsecure ||
    insecureSecretFiles.length > 0 ||
    vaultPermissionInsecure ||
    insecureVaultFiles.length > 0
  ) {
    const fixParts: string[] = [];
    if (secretsPermissionInsecure) {
      fixParts.push(`chmod 700 "${secretsDir}"`);
    }
    if (insecureSecretFiles.length > 0) {
      fixParts.push(`chmod 600 "${secretsDir}"/*`);
    }
    if (vaultPermissionInsecure) {
      fixParts.push(`chmod 700 "${vaultDir}"`);
    }
    for (const badFile of insecureVaultFiles) {
      fixParts.push(`chmod 600 "${path.join(vaultDir, badFile)}"`);
    }
    const issuesText: string[] = [];
    if (secretsPermissionInsecure || insecureSecretFiles.length > 0) {
      issuesText.push(
        `.secrets 权限过宽（当前 ${secretsModeOctal ?? '未知'}${insecureSecretFiles.length > 0 ? `，另有 ${insecureSecretFiles.length} 个密钥文件权限过宽` : ''}）`
      );
    }
    if (vaultPermissionInsecure || insecureVaultFiles.length > 0) {
      issuesText.push(
        `.vault 加密密钥库权限过宽（当前 ${vaultModeOctal ?? '未知'}${insecureVaultFiles.length > 0 ? `，${insecureVaultFiles.join(' / ')} 权限过宽` : ''}）`
      );
    }
    checks.push({
      id: 'space-and-secrets',
      title: '个人空间 (my-space/) 与密钥目录权限',
      status: 'warn',
      summary: `${issuesText.join('；')}，建议收紧为 0700/0600`,
      details: {
        spaceDir,
        hasProfile,
        hasLayout,
        secretsModeOctal,
        insecureSecretFiles,
        vaultModeOctal,
        vaultPermissionInsecure,
        vaultFileInsecure: insecureVaultFiles.length > 0,
        insecureVaultFiles
      },
      fixCommand: fixParts.join(' && '),
      fixHint: '仅允许当前系统用户读取 .secrets 与 .vault 目录，防止本机其他账户访问敏感文件。'
    });
  } else if (v2DirsMissing.length > 0) {
    checks.push({
      id: 'space-and-secrets',
      title: '个人空间 (my-space/) 与密钥目录权限',
      status: 'warn',
      summary: `个人空间已初始化，但缺少 v2.0 子目录：${v2DirsMissing.join(', ')}`,
      details: {
        spaceDir,
        hasProfile,
        hasLayout,
        v2DirsMissing,
        secretsModeOctal,
        vaultModeOctal
      },
      ...(isDesktopShell ? {} : { fixCommand: 'npx tsx scripts/setup.ts' }),
      fixHint: isDesktopShell
        ? '重启桌面客户端或在数据源/密钥配置保存后会自动补齐缺失目录。'
        : '补齐 v2.0 知识库、连接器与密钥保险箱目录（保留原有个人数据）。'
    });
  } else {
    checks.push({
      id: 'space-and-secrets',
      title: '个人空间 (my-space/) 与密钥目录权限',
      status: 'pass',
      summary: `个人空间结构完整，.secrets 密钥目录权限安全${secretsModeOctal ? `（${secretsModeOctal}）` : ''}${vaultModeOctal ? `，.vault 权限安全（${vaultModeOctal}）` : ''}`,
      details: {
        spaceDir,
        hasProfile,
        hasLayout,
        v2DirsMissing: [],
        secretsModeOctal,
        vaultModeOctal
      }
    });
  }

  // 4. Local Knowledge Base index inspection
  const kbInfo = await inspectKbIndex(spaceDir);
  if (!sqliteProbe.available || !sqliteProbe.fts5Supported) {
    checks.push({
      id: 'kb-index',
      title: '本地知识库 SQLite FTS5 索引',
      status: 'fail',
      summary: `当前运行时缺少 SQLite FTS5 支持，无法读写知识库全文索引（${sqliteProbe.error ?? 'FTS5 unavailable'}）`,
      details: { ...kbInfo, fts5Supported: false },
      ...(isDesktopShell
        ? {}
        : {
            fixCommand:
              platform === 'darwin'
                ? 'brew install node@22  # 或从 https://npmmirror.com/mirrors/node/ 下载 22 LTS / 24 LTS 安装包'
                : `访问 ${NODE_DOWNLOAD_URLS.chinaMirror}（或 ${NODE_DOWNLOAD_URLS.official}）安装 Node.js 22 LTS / 24 LTS`
          }),
      fixHint: isDesktopShell
        ? '请更新至内置 Node >= 22.15 LTS（含 FTS5）的最新桌面客户端。'
        : '请升级至 Node.js >= 22.15 LTS / 24 LTS 后重试。'
    });
  } else if (kbInfo.indexExists && kbInfo.error) {
    checks.push({
      id: 'kb-index',
      title: '本地知识库 SQLite FTS5 索引',
      status: 'fail',
      summary: `kb/index.sqlite 读取异常：${kbInfo.error}`,
      details: { ...kbInfo },
      ...(isDesktopShell ? {} : { fixCommand: 'npx tsx core/kb/reindex-cli.ts' }),
      fixHint: '可从透明源文件 my-space/kb/sources/ 无损重建 SQLite 索引。'
    });
  } else if (!kbInfo.indexExists && kbInfo.sourceFileCount > 0) {
    checks.push({
      id: 'kb-index',
      title: '本地知识库 SQLite FTS5 索引',
      status: 'warn',
      summary: `检测到 ${kbInfo.sourceFileCount} 份源文档，但尚未生成 kb/index.sqlite 检索索引`,
      details: { ...kbInfo },
      ...(isDesktopShell ? {} : { fixCommand: 'npx tsx core/kb/reindex-cli.ts' }),
      fixHint: '执行一次索引重建即可立即在知识库与贾维斯对话中检索这些文档。'
    });
  } else if (!kbInfo.indexExists) {
    checks.push({
      id: 'kb-index',
      title: '本地知识库 SQLite FTS5 索引',
      status: 'pass',
      summary: '知识库尚未入库文档（接入任意连接器或开启演示数据后将自动创建 index.sqlite）',
      details: { ...kbInfo }
    });
  } else {
    checks.push({
      id: 'kb-index',
      title: '本地知识库 SQLite FTS5 索引',
      status: 'pass',
      summary: `索引正常：共 ${kbInfo.docCount ?? 0} 篇文档、${kbInfo.chunkCount ?? 0} 个检索片段（${(kbInfo.indexSizeBytes / 1024).toFixed(1)} KB）`,
      details: { ...kbInfo }
    });
  }

  // 5. Connectors config inspection
  const connInfo = await inspectConnectorsConfig(spaceDir, repoRoot);
  if (connInfo.error) {
    checks.push({
      id: 'connectors',
      title: '数据源连接器配置',
      status: 'fail',
      summary: `connectors/configs.json 解析失败：${connInfo.error}`,
      details: { ...connInfo },
      fixCommand: `mv "${connInfo.configPath}" "${connInfo.configPath}.bak"`,
      fixHint: '先备份损坏的 configs.json，再打开网页「连接器中心」重新配置即可。'
    });
  } else {
    const extraPluginText =
      connInfo.installedPluginCount > 0
        ? `，已安装 ${connInfo.installedPluginCount} 个外置插件`
        : '';
    checks.push({
      id: 'connectors',
      title: '数据源连接器配置',
      status: 'pass',
      summary:
        connInfo.configuredCount > 0
          ? `已配置 ${connInfo.configuredCount} 个连接器（已启用 ${connInfo.enabledCount} 个${extraPluginText}）`
          : `尚未配置外部连接器（官方提供 ${connInfo.officialAvailableCount} 类连接器${extraPluginText}，打开网页「连接器中心」即可按步骤接入）`,
      details: { ...connInfo }
    });
  }

  // 6. Local CLI detection
  const clis = await detectLocalCliTools({
    envPath: options.envPath,
    homeDir: options.homeDir,
    platform,
    extraDirs: options.extraCliDirs,
    includeDefaultDirs: options.includeDefaultCliDirs
  });
  const readyAgents = clis.filter((c) => c.role === 'agent-cli' && c.installed);
  const opencli = clis.find((c) => c.name === 'opencli');

  if (readyAgents.length > 0) {
    const names = readyAgents.map((c) => c.name).join(', ');
    const opencliNote = opencli?.installed ? '；已检测到 OpenCLI' : '；OpenCLI 未安装（可选）';
    checks.push({
      id: 'local-clis',
      title: '本机 AI CLI 与可选工具',
      status: 'pass',
      summary: `已就绪本机 AI CLI：${names}${opencliNote}`,
      details: {
        installedAgents: readyAgents.map((c) => ({ name: c.name, path: c.binaryPath })),
        opencliInstalled: Boolean(opencli?.installed),
        all: clis
      }
    });
  } else {
    checks.push({
      id: 'local-clis',
      title: '本机 AI CLI 与可选工具',
      status: 'warn',
      summary: '未检测到本机命令行 AI（codex / claude / agy / opencode / gemini）',
      details: {
        installedAgents: [],
        opencliInstalled: Boolean(opencli?.installed),
        all: clis
      },
      fixCommand: 'npm run mcp:config',
      fixHint:
        '如你使用 WorkBuddy / DeepSeek Harness / Cursor 桌面客户端，运行上述命令复制 MCP 配置即可直接驱动工作台；或安装任意一款本机 CLI 开启网页内置对话抽屉。'
    });
  }

  // 7. Port 4310 & /api/health probe
  const portProbe = options.portProbeFn
    ? await options.portProbeFn(port)
    : await probeWorkbenchPort(port, { timeoutMs: options.healthTimeoutMs });

  if (portProbe.state === 'running') {
    checks.push({
      id: 'server-port',
      title: `工作台服务与端口 (${port})`,
      status: 'pass',
      summary: `工作台正在运行中：${portProbe.url}（/api/health 响应正常）`,
      details: {
        port: portProbe.port,
        state: portProbe.state,
        url: portProbe.url,
        health: portProbe.healthPayload ?? null
      }
    });
  } else if (portProbe.state === 'free') {
    checks.push({
      id: 'server-port',
      title: `工作台服务与端口 (${port})`,
      status: 'pass',
      summary: `端口 ${port} 空闲可用，可直接启动工作台（npm start 或双击 start.command / start.bat）`,
      details: {
        port: portProbe.port,
        state: portProbe.state,
        url: portProbe.url
      }
    });
  } else {
    checks.push({
      id: 'server-port',
      title: `工作台服务与端口 (${port})`,
      status: 'warn',
      summary: `端口 ${port} 已被本机其他程序占用（非 C-Zero 工作台）`,
      details: {
        port: portProbe.port,
        state: portProbe.state,
        url: portProbe.url,
        error: portProbe.error ?? null
      },
      fixCommand:
        platform === 'win32'
          ? `set PORT=${port + 1} && npm start`
          : `PORT=${port + 1} npm start`,
      fixHint:
        platform === 'win32'
          ? `可换用 ${port + 1} 端口启动，或执行 netstat -ano | findstr :${port} 查看占用进程。`
          : `可换用 ${port + 1} 端口启动，或执行 lsof -i :${port} 查看占用进程。`
    });
  }

  const pass = checks.filter((c) => c.status === 'pass').length;
  const warn = checks.filter((c) => c.status === 'warn').length;
  const fail = checks.filter((c) => c.status === 'fail').length;
  const overallStatus: DoctorReport['overallStatus'] =
    fail > 0 ? 'error' : warn > 0 ? 'warning' : 'healthy';

  return {
    ok: fail === 0,
    overallStatus,
    timestamp: new Date().toISOString(),
    repoRoot,
    spaceDir,
    port,
    platform,
    nodeVersion: nodeCheck.currentVersion,
    summary: {
      pass,
      warn,
      fail,
      total: checks.length
    },
    checks
  };
}

export function formatDoctorReport(
  report: DoctorReport,
  options?: { color?: boolean }
): string {
  const useColor =
    options?.color ?? (Boolean(process.stdout.isTTY) && !process.env.NO_COLOR);

  const paint = (code: string, text: string): string =>
    useColor ? `\x1b[${code}m${text}\x1b[0m` : text;

  const badge = (status: DoctorCheckStatus): string => {
    if (status === 'pass') return paint('32', '[通过]');
    if (status === 'warn') return paint('33', '[提醒]');
    return paint('31', '[失败]');
  };

  const lines: string[] = [
    '',
    paint('1;36', '================================================================'),
    paint('1;36', '  C-Zero LifeOS v2.0 · 环境与工作台健康体检 (Doctor)'),
    paint('1;36', '================================================================'),
    `  项目路径 : ${report.repoRoot}`,
    `  个人空间 : ${report.spaceDir}`,
    `  目标端口 : ${report.port} (${report.platform} / Node ${report.nodeVersion})`,
    ''
  ];

  for (const item of report.checks) {
    lines.push(`${badge(item.status)} ${paint('1', item.title)}`);
    lines.push(`       ${item.summary}`);
    if (item.status !== 'pass') {
      if (item.fixHint) {
        lines.push(`       ${paint('36', '建议：')}${item.fixHint}`);
      }
      if (item.fixCommand) {
        lines.push(`       ${paint('33', '修复命令：')}${item.fixCommand}`);
      }
    }
  }

  lines.push('');
  const summaryBanner =
    report.overallStatus === 'healthy'
      ? paint('1;32', `体检结果：全部健康（${report.summary.pass}/${report.summary.total} 通过）`)
      : report.overallStatus === 'warning'
        ? paint(
            '1;33',
            `体检结果：可正常运行，有 ${report.summary.warn} 项建议优化（${report.summary.pass} 通过 / ${report.summary.warn} 提醒）`
          )
        : paint(
            '1;31',
            `体检结果：发现 ${report.summary.fail} 项关键问题待修复（${report.summary.pass} 通过 / ${report.summary.warn} 提醒 / ${report.summary.fail} 失败）`
          );
  lines.push(summaryBanner);
  lines.push(paint('1;36', '================================================================'));
  lines.push('');

  return lines.join('\n');
}

export function parseDoctorArgs(argv: readonly string[]): ParsedDoctorArgs {
  let json = false;
  let noColor = false;
  let port: number | undefined;
  let spaceDir: string | undefined;
  let repoRoot: string | undefined;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--no-color') {
      noColor = true;
    } else if (arg === '--port') {
      const next = argv[i + 1];
      if (!next || !/^\d+$/.test(next)) {
        throw new Error('--port requires a valid numeric port');
      }
      port = Number(next);
      i += 1;
    } else if (arg.startsWith('--port=')) {
      const val = arg.slice('--port='.length);
      if (!/^\d+$/.test(val)) {
        throw new Error('--port requires a valid numeric port');
      }
      port = Number(val);
    } else if (arg === '--space-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--space-dir requires a directory path');
      }
      spaceDir = next;
      i += 1;
    } else if (arg.startsWith('--space-dir=')) {
      const val = arg.slice('--space-dir='.length);
      if (!val) throw new Error('--space-dir requires a non-empty directory path');
      spaceDir = val;
    } else if (arg === '--repo-root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('--repo-root requires a directory path');
      }
      repoRoot = next;
      i += 1;
    } else if (arg.startsWith('--repo-root=')) {
      const val = arg.slice('--repo-root='.length);
      if (!val) throw new Error('--repo-root requires a non-empty directory path');
      repoRoot = val;
    } else {
      throw new Error(`Unknown argument "${arg}". Run with --help to see supported flags.`);
    }
  }

  return { json, noColor, port, spaceDir, repoRoot, help };
}

function printDoctorUsage(): void {
  console.log(
    [
      'Usage: tsx scripts/doctor.ts [--json] [--port <port>] [--space-dir <path>] [--repo-root <path>] [--no-color]',
      '   or: node dist/server/scripts/doctor.js [--json] [--port <port>]',
      '',
      'Options:',
      '  --json              Emit machine-readable JSON report (for backend API & automation)',
      '  --port <port>       Target workbench port to probe (default: 4310 or $PORT)',
      '  --space-dir <path>  Override user space directory (defaults to <repoRoot>/my-space)',
      '  --repo-root <path>  Override repository root directory',
      '  --no-color          Disable ANSI colors in CLI output',
      '  -h, --help          Show this help message'
    ].join('\n')
  );
}

export async function runDoctorCli(
  argv: readonly string[] = process.argv.slice(2)
): Promise<number> {
  try {
    const args = parseDoctorArgs(argv);
    if (args.help) {
      printDoctorUsage();
      return 0;
    }
    const report = await runDoctor({
      port: args.port,
      spaceDir: args.spaceDir,
      repoRoot: args.repoRoot
    });
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatDoctorReport(report, { color: args.noColor ? false : undefined }));
    }
    return report.ok ? 0 : 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

const isDirectExecution =
  !process.env.CZERO_ESBUILD_ENTRY &&
  Boolean(process.argv[1]) &&
  path.basename(fileURLToPath(import.meta.url)).startsWith('doctor.') &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runDoctorCli().then((code) => {
    process.exit(code);
  });
}
