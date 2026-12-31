import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MCP_CLIENTS,
  buildMcpConfigs,
  formatHumanMcpConfig,
  getStructuredMcpConfigs,
  parseMcpConfigArgs,
  runMcpConfigCli
} from '../scripts/generate-mcp-config.js';
import {
  checkNodeRequirement,
  detectLocalCliTools,
  ensureV2SpaceDirs,
  parseNodeVersion,
  runSetup,
  runSetupCli
} from '../scripts/setup.js';
import {
  type DoctorReport,
  formatDoctorReport,
  inspectConnectorsConfig,
  inspectKbIndex,
  parseDoctorArgs,
  probeNodeSqliteFts5,
  runDoctor,
  runDoctorCli
} from '../scripts/doctor.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const tempDirs: string[] = [];
const activeClosers: Array<() => Promise<void>> = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeClosers.length > 0) {
    const close = activeClosers.pop();
    if (close) {
      await close().catch(() => undefined);
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

async function createMockRepoFixture(options?: { withDist?: boolean }): Promise<string> {
  const repoRoot = await makeTempDir('czero-setup-repo-');
  await fs.writeFile(
    path.join(repoRoot, 'package.json'),
    JSON.stringify({ name: 'czero-life-workbench', version: '2.0.0' })
  );
  await fs.mkdir(path.join(repoRoot, 'my-space.example', 'data', 'core-focus'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'my-space.example', 'profile.json'),
    JSON.stringify({ schemaVersion: '1.1.0', nickname: 'DemoUser' }, null, 2)
  );
  await fs.writeFile(
    path.join(repoRoot, 'my-space.example', 'layout.json'),
    JSON.stringify({ schemaVersion: '1.1.0', activeTheme: 'czero-editorial', enabledPacks: ['core-focus'] }, null, 2)
  );
  await fs.writeFile(
    path.join(repoRoot, 'my-space.example', 'data', 'core-focus', 'today-top3.json'),
    JSON.stringify({ groups: [] })
  );

  // Add a dummy official connector manifest
  await fs.mkdir(path.join(repoRoot, 'connectors', 'email-imap'), { recursive: true });
  await fs.writeFile(
    path.join(repoRoot, 'connectors', 'email-imap', 'connector.json'),
    JSON.stringify({ id: 'email-imap', name: 'Email IMAP' })
  );

  if (options?.withDist) {
    await fs.mkdir(path.join(repoRoot, 'dist', 'server', 'core', 'server'), {
      recursive: true
    });
    await fs.mkdir(path.join(repoRoot, 'dist', 'server', 'core', 'mcp-server'), {
      recursive: true
    });
    await fs.mkdir(path.join(repoRoot, 'dist', 'web'), { recursive: true });
    await fs.writeFile(
      path.join(repoRoot, 'dist', 'server', 'core', 'server', 'index.js'),
      'export {};\n'
    );
    await fs.writeFile(
      path.join(repoRoot, 'dist', 'server', 'core', 'mcp-server', 'index.js'),
      'export {};\n'
    );
    await fs.writeFile(
      path.join(repoRoot, 'dist', 'web', 'index.html'),
      '<!doctype html><html></html>\n'
    );
  }

  return repoRoot;
}

describe('scripts/generate-mcp-config.ts (v2.0 upgrade + backward compatibility)', () => {
  it('preserves 100% backward compatibility for codex, claude, cursor, workbuddy and adds opencode & deepseek-harness', () => {
    const repoRoot = '/tmp/fake-czero-repo';
    const spaceDir = '/tmp/fake-czero-repo/my-space';
    const generated = buildMcpConfigs({ client: 'all', repoRoot, spaceDir });

    expect(generated.entrypoint).toBe(
      path.resolve(repoRoot, 'dist', 'server', 'core', 'mcp-server', 'index.js')
    );
    expect(generated.configs.codex?.format).toBe('toml');
    expect(generated.configs.codex?.content).toContain('[mcp_servers.czero_workbench]');
    expect(generated.configs.claude?.mcpJson).toMatchObject({
      mcpServers: {
        'czero-workbench': {
          command: 'node',
          args: [generated.entrypoint],
          env: { CZERO_SPACE_DIR: path.resolve(spaceDir) }
        }
      }
    });
    expect(generated.configs.cursor?.mcpJson).toEqual(generated.configs.claude?.mcpJson);
    expect(generated.configs.workbuddy?.mcpJson).toEqual(generated.configs.claude?.mcpJson);

    // New: OpenCode (matches exact opencode.json `mcp.servers` schema)
    expect(generated.configs.opencode).toBeDefined();
    expect(generated.configs.opencode?.format).toBe('json');
    expect(generated.configs.opencode?.mcpJson).toEqual({
      mcp: {
        servers: {
          'czero-workbench': {
            type: 'local',
            command: ['node', generated.entrypoint],
            environment: {
              CZERO_SPACE_DIR: path.resolve(spaceDir)
            }
          }
        }
      }
    });
    expect(generated.configs.opencode?.cliCommand).toContain('opencode mcp add --global');
    expect(generated.configs.opencode?.cliCommand).toContain(generated.entrypoint);

    // New: DeepSeek Harness
    expect(generated.configs['deepseek-harness']).toBeDefined();
    expect(generated.configs['deepseek-harness']?.format).toBe('json');
    expect(generated.configs['deepseek-harness']?.mcpJson).toEqual(
      generated.configs.claude?.mcpJson
    );

    // Structured API cards for REST server / frontend Autopilot & MCP cabin
    const structured = getStructuredMcpConfigs({ client: 'all', repoRoot, spaceDir });
    expect(structured.clients.map((c) => c.id)).toEqual([...MCP_CLIENTS]);
    for (const card of structured.clients) {
      expect(card.displayName.length).toBeGreaterThan(0);
      expect(card.copyContent.length).toBeGreaterThan(10);
      expect(card.setupHint.length).toBeGreaterThan(5);
    }

    const humanText = formatHumanMcpConfig(generated);
    expect(humanText).toContain('## 5. OpenCode');
    expect(humanText).toContain('## 6. DeepSeek Harness');
  });

  it('supports single-client flags for opencode and deepseek-harness and rejects unknown clients', () => {
    expect(parseMcpConfigArgs(['--client', 'opencode', '--json'])).toEqual({
      client: 'opencode',
      spaceDir: undefined,
      json: true,
      help: false
    });
    expect(parseMcpConfigArgs(['--client=deepseek-harness', '--space-dir=/tmp/s'])).toEqual({
      client: 'deepseek-harness',
      spaceDir: '/tmp/s',
      json: false,
      help: false
    });
    expect(() => parseMcpConfigArgs(['--client', 'unknown-agent'])).toThrow(/Unsupported client/);

    const opencodeOnly = buildMcpConfigs({ client: 'opencode', repoRoot: REPO_ROOT });
    expect(Object.keys(opencodeOnly.configs)).toEqual(['opencode']);
    expect(opencodeOnly.clients.map((c) => c.id)).toEqual(['opencode']);

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      expect(runMcpConfigCli(['--client', 'deepseek-harness', '--json'])).toBe(0);
      const parsed = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as {
        client: string;
        clients: Array<{ id: string }>;
      };
      expect(parsed.client).toBe('deepseek-harness');
      expect(parsed.clients.map((c) => c.id)).toEqual(['deepseek-harness']);
    } finally {
      logSpy.mockRestore();
    }
  });
});

describe('scripts/setup.ts (beginner setup & safe v2 initialization)', () => {
  it('validates Node.js versions accurately with official & China mirror download guidance', () => {
    expect(parseNodeVersion('v24.18.0')).toEqual({
      major: 24,
      minor: 18,
      patch: 0,
      raw: 'v24.18.0'
    });

    const ok24 = checkNodeRequirement('v24.18.0');
    expect(ok24.status).toBe('ok');
    expect(ok24.meetsRecommended).toBe(true);

    const ok225 = checkNodeRequirement('22.5.0');
    expect(ok225.status).toBe('ok');
    expect(ok225.meetsRecommended).toBe(true);

    const warn224 = checkNodeRequirement('v22.4.9');
    expect(warn224.status).toBe('warn');
    expect(warn224.meetsRecommended).toBe(false);
    expect(warn224.meetsMinimum).toBe(true);
    expect(warn224.fixHint).toContain('npmmirror.com');

    const warn20 = checkNodeRequirement('v20.18.1');
    expect(warn20.status).toBe('warn');
    expect(warn20.meetsMinimum).toBe(true);

    const err18 = checkNodeRequirement('v18.20.0');
    expect(err18.status).toBe('error');
    expect(err18.meetsMinimum).toBe(false);
    expect(err18.downloadUrls.official).toContain('nodejs.org');
    expect(err18.downloadUrls.chinaMirror).toContain('npmmirror.com');

    expect(checkNodeRequirement('not-a-version').status).toBe('error');
  });

  it('safely initializes missing my-space/ with v2 dirs (0700 .secrets) and NEVER overwrites existing user data', async () => {
    const repoRoot = await createMockRepoFixture();
    const spaceDir = path.join(repoRoot, 'my-space');

    // First run: initializes from my-space.example + creates v2 dirs
    const first = await ensureV2SpaceDirs(spaceDir, { repoRoot });
    expect(first.initializedNow).toBe(true);
    expect(first.alreadyExisted).toBe(false);
    const profile = JSON.parse(await fs.readFile(path.join(spaceDir, 'profile.json'), 'utf-8'));
    expect(profile.onboarding.autoLaunchZeroBarrier).toBe(true);
    await expect(fs.access(path.join(spaceDir, 'kb', 'semantic-config.json'))).rejects.toThrow();
    expect(first.initializedFileCount).toBeGreaterThanOrEqual(3);
    expect(first.createdDirs).toEqual(
      expect.arrayContaining(['kb/sources', 'connectors', 'inbox/chat-stream', '.secrets'])
    );

    if (process.platform !== 'win32') {
      const stat = await fs.stat(path.join(spaceDir, '.secrets'));
      expect(stat.mode & 0o777).toBe(0o700);
    }

    // Mutate user profile.json, remove one v2 subdir, re-run setup -> profile.json must stay untouched!
    const customProfile = JSON.stringify({ schemaVersion: '1.1.0', nickname: '我的私有昵称' });
    await fs.writeFile(path.join(spaceDir, 'profile.json'), customProfile, 'utf-8');
    await fs.rm(path.join(spaceDir, 'inbox', 'chat-stream'), { recursive: true, force: true });

    const second = await ensureV2SpaceDirs(spaceDir, { repoRoot });
    expect(second.initializedNow).toBe(false);
    expect(second.alreadyExisted).toBe(true);
    expect(second.createdDirs).toEqual(['inbox/chat-stream']);

    const preserved = await fs.readFile(path.join(spaceDir, 'profile.json'), 'utf-8');
    expect(preserved).toBe(customProfile);
  });

  it('detects installed vs optional local CLI tools cleanly', async () => {
    const mockBin = await makeTempDir('czero-mock-bin-');
    const mockHome = await makeTempDir('czero-mock-home-');

    const createMockBin = async (name: string) => {
      const target = path.join(mockBin, name);
      await fs.writeFile(target, '#!/usr/bin/env bash\necho ok\n', 'utf-8');
      await fs.chmod(target, 0o755);
    };
    await createMockBin('codex');
    await createMockBin('agy');
    await createMockBin('opencli');

    const detected = await detectLocalCliTools({
      envPath: mockBin,
      homeDir: mockHome,
      platform: 'darwin',
      includeDefaultDirs: false
    });

    const byName = Object.fromEntries(detected.map((d) => [d.name, d]));
    expect(byName.codex.installed).toBe(true);
    expect(byName.codex.binaryPath).toBe(path.join(mockBin, 'codex'));
    expect(byName.agy.installed).toBe(true);
    expect(byName.agy.role).toBe('agent-cli');
    expect(byName.agy.binaryPath).toBe(path.join(mockBin, 'agy'));
    expect(byName.opencli.installed).toBe(true);
    expect(byName.claude.installed).toBe(false);
    expect(byName.opencode.installed).toBe(false);
    expect(byName.gemini.installed).toBe(false);
  });

  it('runs end-to-end setup workflow with --build hook and JSON CLI output', async () => {
    const repoRoot = await createMockRepoFixture({ withDist: false });
    const spaceDir = path.join(repoRoot, 'my-space');
    const mockBin = await makeTempDir('czero-setup-bin-');
    await fs.writeFile(path.join(mockBin, 'opencode'), '#!/bin/sh\n', 'utf-8');
    await fs.chmod(path.join(mockBin, 'opencode'), 0o755);

    const logs: string[] = [];
    let buildInvoked = false;

    const result = await runSetup({
      repoRoot,
      spaceDir,
      build: true,
      nodeVersion: 'v24.18.0',
      envPath: mockBin,
      homeDir: mockBin,
      runBuildFn: async (root) => {
        buildInvoked = true;
        await fs.mkdir(path.join(root, 'dist', 'server', 'core', 'server'), { recursive: true });
        await fs.mkdir(path.join(root, 'dist', 'server', 'core', 'mcp-server'), { recursive: true });
        await fs.mkdir(path.join(root, 'dist', 'web'), { recursive: true });
        await fs.writeFile(path.join(root, 'dist', 'server', 'core', 'server', 'index.js'), '');
        await fs.writeFile(path.join(root, 'dist', 'server', 'core', 'mcp-server', 'index.js'), '');
        await fs.writeFile(path.join(root, 'dist', 'web', 'index.html'), '');
      },
      onLog: (line) => logs.push(line)
    });

    expect(buildInvoked).toBe(true);
    expect(result.ok).toBe(true);
    expect(result.ranBuild).toBe(true);
    expect(result.build.allReady).toBe(true);
    expect(result.startUrl).toBe('http://127.0.0.1:4310');
    expect(logs.join('\n')).toContain('http://127.0.0.1:4310');
    expect(logs.join('\n')).toContain('start.command');

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const exitCode = await runSetupCli([
        '--repo-root',
        repoRoot,
        '--space-dir',
        spaceDir,
        '--json'
      ]);
      expect(exitCode).toBe(0);
      const parsed = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as { ok: boolean };
      expect(parsed.ok).toBe(true);
    } finally {
      logSpy.mockRestore();
    }
  });
});

describe('scripts/doctor.ts (live node:sqlite probe, diagnostics & --json API)', () => {
  it('passes live node:sqlite FTS5 probe on current Node runtime', async () => {
    const probe = await probeNodeSqliteFts5();
    expect(probe.available).toBe(true);
    expect(probe.fts5Supported).toBe(true);
  });

  it('reports fully healthy status on a complete workbench fixture with real SQLite KB & live /api/health server', async () => {
    const repoRoot = await createMockRepoFixture({ withDist: true });
    const spaceDir = path.join(repoRoot, 'my-space');
    await ensureV2SpaceDirs(spaceDir, { repoRoot });

    // Create a real SQLite KB index with documents and chunks
    const { DatabaseSync } = await import('node:sqlite');
    const kbPath = path.join(spaceDir, 'kb', 'index.sqlite');
    const db = new DatabaseSync(kbPath);
    try {
      db.exec(`
        CREATE TABLE documents (id TEXT PRIMARY KEY, title TEXT);
        CREATE TABLE chunks (id TEXT PRIMARY KEY, doc_id TEXT, raw_text TEXT);
      `);
      db.prepare('INSERT INTO documents (id, title) VALUES (?, ?)').run('doc-1', '报价邮件');
      db.prepare('INSERT INTO documents (id, title) VALUES (?, ?)').run('doc-2', '会议纪要');
      for (let i = 1; i <= 5; i += 1) {
        db.prepare('INSERT INTO chunks (id, doc_id, raw_text) VALUES (?, ?, ?)').run(
          `chunk-${i}`,
          i <= 3 ? 'doc-1' : 'doc-2',
          `内容片段 ${i}`
        );
      }
    } finally {
      db.close();
    }

    // Create connector config
    await fs.writeFile(
      path.join(spaceDir, 'connectors', 'configs.json'),
      JSON.stringify({
        'email-imap': { enabled: true, intervalMinutes: 30 },
        'local-docs': { enabled: false, intervalMinutes: 60 }
      }),
      'utf-8'
    );

    const kbInspection = await inspectKbIndex(spaceDir);
    expect(kbInspection.docCount).toBe(2);
    expect(kbInspection.chunkCount).toBe(5);

    const connInspection = await inspectConnectorsConfig(spaceDir, repoRoot);
    expect(connInspection.configuredCount).toBe(2);
    expect(connInspection.enabledCount).toBe(1);
    expect(connInspection.officialAvailableCount).toBe(1);

    // Start a real local /api/health server on an ephemeral port
    const healthServer = http.createServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          Connection: 'close'
        });
        res.end(JSON.stringify({ ok: true, spaceDir, isDemoFallback: false }));
        return;
      }
      res.writeHead(404, { Connection: 'close' });
      res.end();
    });
    await new Promise<void>((resolve) => healthServer.listen(0, '127.0.0.1', () => resolve()));
    const livePort = (healthServer.address() as AddressInfo).port;
    activeClosers.push(
      () =>
        new Promise<void>((resolve) => {
          healthServer.close(() => resolve());
          healthServer.closeAllConnections();
        })
    );

    // Mock installed codex CLI
    const mockBin = await makeTempDir('czero-doc-bin-');
    await fs.writeFile(path.join(mockBin, 'codex'), '#!/bin/sh\n', 'utf-8');
    await fs.chmod(path.join(mockBin, 'codex'), 0o755);

    const report = await runDoctor({
      repoRoot,
      spaceDir,
      port: livePort,
      envPath: mockBin,
      homeDir: mockBin,
      includeDefaultCliDirs: false
    });

    expect(report.ok).toBe(true);
    expect(report.overallStatus).toBe('healthy');
    expect(report.summary.fail).toBe(0);
    expect(report.summary.warn).toBe(0);

    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId['node-sqlite'].status).toBe('pass');
    expect(byId['build-artifacts'].status).toBe('pass');
    expect(byId['space-and-secrets'].status).toBe('pass');
    expect(byId['kb-index'].summary).toContain('2 篇文档');
    expect(byId['kb-index'].summary).toContain('5 个检索片段');
    expect(byId['connectors'].summary).toContain('已配置 2 个连接器');
    expect(byId['local-clis'].status).toBe('pass');
    expect(byId['server-port'].status).toBe('pass');
    expect(byId['server-port'].details?.state).toBe('running');

    // Verify CLI --json output and non-color formatted output
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const code = await runDoctorCli([
        '--json',
        '--repo-root',
        repoRoot,
        '--space-dir',
        spaceDir,
        '--port',
        String(livePort)
      ]);
      expect(code).toBe(0);
      const cliJson = JSON.parse(String(logSpy.mock.calls[0]?.[0])) as DoctorReport;
      expect(cliJson.port).toBe(livePort);
      expect(cliJson.checks.length).toBe(7);
    } finally {
      logSpy.mockRestore();
    }

    const formatted = formatDoctorReport(report, { color: false });
    expect(formatted).toContain('环境与工作台健康体检');
    expect(formatted).toContain('[通过]');
  });

  it('flags issues with actionable 1-line Chinese fix commands on degraded environments', async () => {
    const repoRoot = await createMockRepoFixture({ withDist: false });
    const spaceDir = path.join(repoRoot, 'my-space');
    await ensureV2SpaceDirs(spaceDir, { repoRoot });

    // Make .secrets permissions overly broad on POSIX
    if (process.platform !== 'win32') {
      await fs.chmod(path.join(spaceDir, '.secrets'), 0o755);
      const secretFile = path.join(spaceDir, '.secrets', 'email-imap.json');
      await fs.writeFile(secretFile, '{}', 'utf-8');
      await fs.chmod(secretFile, 0o644);
    }

    // Occupy a port with a non-workbench raw TCP server
    const sockets = new Set<net.Socket>();
    const blocker = net.createServer((socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      socket.destroy();
    });
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', () => resolve()));
    const occupiedPort = (blocker.address() as AddressInfo).port;
    activeClosers.push(
      () =>
        new Promise<void>((resolve) => {
          for (const s of sockets) s.destroy();
          blocker.close(() => resolve());
        })
    );

    const emptyBin = await makeTempDir('czero-empty-bin-');

    const report = await runDoctor({
      repoRoot,
      spaceDir,
      port: occupiedPort,
      nodeVersion: 'v18.19.0',
      envPath: emptyBin,
      homeDir: emptyBin,
      includeDefaultCliDirs: false,
      sqliteProbeFn: async () => ({
        available: false,
        fts5Supported: false,
        error: 'Cannot find package node:sqlite'
      })
    });

    expect(report.ok).toBe(false);
    expect(report.overallStatus).toBe('error');

    const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
    expect(byId['node-sqlite'].status).toBe('fail');
    expect(byId['build-artifacts'].status).toBe('fail');
    expect(byId['local-clis'].status).toBe('warn');
    expect(byId['server-port'].status).toBe('warn');
    expect(byId['server-port'].details?.state).toBe('occupied');
    if (process.platform !== 'win32') {
      expect(byId['space-and-secrets'].status).toBe('warn');
      expect(byId['space-and-secrets'].fixCommand).toContain('chmod 700');
    }

    // Every warn/fail check MUST provide an actionable fixCommand + fixHint
    const actionableIssues = report.checks.filter((c) => c.status !== 'pass');
    expect(actionableIssues.length).toBeGreaterThanOrEqual(4);
    for (const issue of actionableIssues) {
      expect(issue.fixCommand && issue.fixCommand.trim().length > 0, `${issue.id} missing fixCommand`).toBe(true);
      expect(issue.fixHint && issue.fixHint.trim().length > 0, `${issue.id} missing fixHint`).toBe(true);
    }

    const parsedArgs = parseDoctorArgs(['--json', '--port=4312', '--no-color']);
    expect(parsedArgs).toMatchObject({ json: true, port: 4312, noColor: true, help: false });
  });
});

describe('One-click OS launchers & GETTING-STARTED.md validation', () => {
  it('passes `bash -n` syntax validation on install.sh and start.command and verifies permissions/contents', async () => {
    const installSh = path.join(REPO_ROOT, 'install.sh');
    const startCmd = path.join(REPO_ROOT, 'start.command');

    // Zero shell syntax errors
    execFileSync('bash', ['-n', installSh, startCmd], { stdio: 'pipe' });

    const [installContent, startContent] = await Promise.all([
      fs.readFile(installSh, 'utf-8'),
      fs.readFile(startCmd, 'utf-8')
    ]);

    expect(installContent).not.toContain('\r\n');
    expect(startContent).not.toContain('\r\n');
    expect(installContent).toContain('https://registry.npmmirror.com');
    expect(installContent).toContain('22.5');
    expect(startContent).toContain('/api/health');
    expect(startContent).toContain('install.sh');
    expect(startContent).toContain('4310');

    if (process.platform !== 'win32') {
      const [installStat, startStat] = await Promise.all([
        fs.stat(installSh),
        fs.stat(startCmd)
      ]);
      expect(installStat.mode & 0o111).toBeGreaterThan(0);
      expect(startStat.mode & 0o111).toBeGreaterThan(0);
    }
  });

  it('validates Windows install.bat and start.bat UTF-8, mirror fallback, health check, and pause-on-error', async () => {
    const [installBat, startBat] = await Promise.all([
      fs.readFile(path.join(REPO_ROOT, 'install.bat'), 'utf-8'),
      fs.readFile(path.join(REPO_ROOT, 'start.bat'), 'utf-8')
    ]);

    expect(installBat).toContain('chcp 65001');
    expect(installBat).toContain('https://registry.npmmirror.com');
    expect(installBat).toContain('pause');
    expect(installBat).toContain('22.5');

    expect(startBat).toContain('chcp 65001');
    expect(startBat).toContain('install.bat');
    expect(startBat).toContain('/api/health');
    expect(startBat).toContain('127.0.0.1');
    expect(startBat).toContain('pause');
  });

  it('verifies GETTING-STARTED.md covers Mac/Windows double-click, IMAP, local docs, radar, MCP clients, and Top 8 FAQ', async () => {
    const guidePath = path.join(REPO_ROOT, 'GETTING-STARTED.md');
    const stat = await fs.lstat(guidePath);
    expect(stat.isFile()).toBe(true);
    expect(stat.isSymbolicLink()).toBe(false);

    const content = await fs.readFile(guidePath, 'utf-8');
    expect(content).toContain('start.command');
    expect(content).toContain('start.bat');
    expect(content).toContain('imap.163.com');
    expect(content).toContain('imap.qq.com');
    expect(content).toContain('local-docs');
    expect(content).toContain('industry-radar');
    expect(content).toContain('WorkBuddy');
    expect(content).toContain('Codex');
    expect(content).toContain('Claude Code');
    expect(content).toContain('DeepSeek Harness');
    expect(content).toContain('OpenCode');
    expect(content).toContain('doctor');
  });
});
