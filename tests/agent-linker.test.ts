import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LOCAL_AGENT_IDS,
  detectLocalAgents,
  detectLocalClis,
  inspectAgentMcpStatus,
  inspectCodexTomlMcpServer,
  linkAgentMcp,
  resolveAgentMcpConfigPath,
  resolveMcpEntrypoint,
  upsertCodexTomlMcpServer
} from '../core/agent-bridge/index.js';
import {
  SecurityError,
  applyLayoutUpdate,
  resolveRepoRoot
} from '../core/schema/index.js';
import {
  readProfileAgentPreferences,
  resolveSavedDefaultModel
} from '../core/agent-bridge/index.js';
import {
  MCP_CLIENTS,
  buildMcpConfigs,
  formatHumanMcpConfig,
  parseMcpConfigArgs
} from '../scripts/generate-mcp-config.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function writeMockExecutable(
  dir: string,
  name: string,
  versionText: string
): Promise<string> {
  const target = path.join(dir, name);
  const content =
    process.platform === 'win32'
      ? `#!${process.execPath}\nconsole.log(${JSON.stringify(versionText)});\n`
      : `#!/bin/sh\nprintf '%s\\n' '${versionText.replace(/'/g, "'\\''")}'\n`;
  await fs.writeFile(target, content, { encoding: 'utf-8', mode: 0o755 });
  return target;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('core/agent-bridge comprehensive CLI + GUI/IDE detection', () => {
  it('detects CLI binaries, macOS .app bundles, and config dirs in fully isolated temp directories with live MCP status', async () => {
    const root = await makeTempDir('czero-detect-all-');
    const fakeRepo = path.join(root, 'repo');
    const fakeSpace = path.join(fakeRepo, 'my-space');
    const fakeHome = path.join(root, 'home');
    const fakeBin = path.join(root, 'bin');
    const fakeApps = path.join(root, 'Applications');

    await Promise.all([
      fs.mkdir(fakeSpace, { recursive: true }),
      fs.mkdir(fakeHome, { recursive: true }),
      fs.mkdir(fakeBin, { recursive: true }),
      fs.mkdir(fakeApps, { recursive: true })
    ]);

    // Install mock CLI binaries: codex + agy (Antigravity CLI)
    await writeMockExecutable(fakeBin, 'codex', 'codex-cli 0.154.0-test');
    await writeMockExecutable(fakeBin, 'agy', 'antigravity-cli 1.4.2-test');

    // Install mock macOS app bundles: Cursor.app, WorkBuddy.app, Claude.app
    await fs.mkdir(path.join(fakeApps, 'Cursor.app'), { recursive: true });
    await fs.mkdir(path.join(fakeApps, 'WorkBuddy.app'), { recursive: true });
    await fs.mkdir(path.join(fakeApps, 'Claude.app'), { recursive: true });

    // Install DeepSeek Harness via config dir only
    await fs.mkdir(path.join(fakeHome, '.deepseek-harness'), { recursive: true });

    // Pre-link Antigravity MCP config so live check reports mcpLinked: true
    const linkAntigravity = await linkAgentMcp({
      agentId: 'antigravity',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome,
      platform: 'darwin'
    });
    expect(linkAntigravity.ok).toBe(true);
    expect(linkAntigravity.linked).toBe(true);

    const report = await detectLocalAgents({
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome,
      env: { PATH: fakeBin },
      platform: 'darwin',
      appSearchDirs: [fakeApps],
      includeSystemDirs: false,
      versionTimeoutMs: 10000
    });

    // All 9 built-in agents should be reported
    expect(report.agents.map((a) => a.id)).toEqual(
      LOCAL_AGENT_IDS.filter((id) => id !== 'custom')
    );

    const byId = Object.fromEntries(report.agents.map((a) => [a.id, a]));

    // Codex CLI
    expect(byId.codex.available).toBe(true);
    expect(byId.codex.kind).toBe('cli');
    expect(byId.codex.canDirectChat).toBe(true);
    expect(byId.codex.cliAdapterId).toBe('codex');
    expect(byId.codex.canAutoLinkMcp).toBe(true);
    expect(byId.codex.mcpLinked).toBe(false);
    expect(byId.codex.mcpLinkStatus).toBe('not-linked');
    expect(byId.codex.version).toContain('0.154.0-test');
    // Version detection alone must not invent model options or a default.
    expect(byId.codex.recommendedModels).toEqual([]);
    expect(byId.codex.defaultModelHint).toBeNull();

    // Antigravity (hybrid: binary `agy` unlocks direct chat + official ~/.gemini/config/mcp_config.json)
    expect(byId.antigravity.available).toBe(true);
    expect(byId.antigravity.kind).toBe('hybrid');
    expect(byId.antigravity.canDirectChat).toBe(true);
    expect(byId.antigravity.cliAdapterId).toBe('antigravity');
    expect(byId.antigravity.canAutoLinkMcp).toBe(true);
    expect(byId.antigravity.mcpLinked).toBe(true);
    expect(byId.antigravity.mcpLinkStatus).toBe('linked');
    expect(byId.antigravity.mcpConfigPath).toBe(
      path.join(fakeHome, '.gemini', 'config', 'mcp_config.json')
    );
    expect(byId.antigravity.version).toContain('1.4.2-test');
    expect(byId.antigravity.supportsThinkingDepth).toBe(true);

    // Cursor (app-bundle)
    expect(byId.cursor.available).toBe(true);
    expect(byId.cursor.detectionSource).toBe('app-bundle');
    expect(byId.cursor.resolvedPath).toBe(path.join(fakeApps, 'Cursor.app'));
    expect(byId.cursor.canAutoLinkMcp).toBe(true);

    // WorkBuddy (app-bundle, manual-only MCP)
    expect(byId.workbuddy.available).toBe(true);
    expect(byId.workbuddy.kind).toBe('gui');
    expect(byId.workbuddy.canAutoLinkMcp).toBe(false);
    expect(byId.workbuddy.mcpLinkStatus).toBe('manual-only');

    // Claude Desktop (app-bundle, auto-linkable)
    expect(byId['claude-desktop'].available).toBe(true);
    expect(byId['claude-desktop'].kind).toBe('gui');
    expect(byId['claude-desktop'].canAutoLinkMcp).toBe(true);

    // DeepSeek Harness (config-dir)
    expect(byId['deepseek-harness'].available).toBe(true);
    expect(byId['deepseek-harness'].detectionSource).toBe('config-dir');
    expect(byId['deepseek-harness'].canAutoLinkMcp).toBe(false);

    // Absent CLIs
    expect(byId.claude.available).toBe(false);
    expect(byId.opencode.available).toBe(false);
    expect(byId.gemini.available).toBe(false);

    expect(report.availableCount).toBe(6);
    expect(report.directChatAvailableCount).toBe(2);
    expect(report.linkedCount).toBe(1);
    expect(report.recommendedAdapter).toBe('codex');
    expect(report.recommendedAgent).toBe('codex');

    // detectLocalClis remains backward compatible AND carries enriched agents
    const cliReport = await detectLocalClis({
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome,
      env: { PATH: fakeBin },
      platform: 'darwin',
      appSearchDirs: [fakeApps],
      includeSystemDirs: false,
      probeVersion: false
    });
    expect(cliReport.availableCount).toBe(2);
    expect(cliReport.recommendedAdapter).toBe('codex');
    expect(cliReport.agents?.length).toBe(9);
    expect(cliReport.availableAgentCount).toBe(6);
  });

  it('detects Antigravity via app bundle or ~/.gemini/antigravity even without agy CLI binary, and reports 0 on empty machine', async () => {
    const root = await makeTempDir('czero-detect-empty-');
    const fakeRepo = path.join(root, 'repo');
    const fakeSpace = path.join(fakeRepo, 'my-space');
    const fakeHome = path.join(root, 'home');
    const emptyBin = path.join(root, 'bin');
    const emptyApps = path.join(root, 'Apps');

    await Promise.all([
      fs.mkdir(fakeSpace, { recursive: true }),
      fs.mkdir(fakeHome, { recursive: true }),
      fs.mkdir(emptyBin, { recursive: true }),
      fs.mkdir(emptyApps, { recursive: true })
    ]);

    const emptyReport = await detectLocalAgents({
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome,
      env: { PATH: emptyBin },
      platform: 'darwin',
      appSearchDirs: [emptyApps],
      includeSystemDirs: false,
      probeVersion: false
    });
    expect(emptyReport.availableCount).toBe(0);
    expect(emptyReport.directChatAvailableCount).toBe(0);
    expect(emptyReport.linkedCount).toBe(0);
    expect(emptyReport.recommendedAdapter).toBeNull();
    expect(emptyReport.recommendedAgent).toBeNull();

    // Create ~/.gemini/antigravity dir -> Antigravity detected via config-dir and becomes recommendedAgent
    await fs.mkdir(path.join(fakeHome, '.gemini', 'antigravity'), {
      recursive: true
    });
    const configDirReport = await detectLocalAgents({
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome,
      env: { PATH: emptyBin },
      platform: 'darwin',
      appSearchDirs: [emptyApps],
      includeSystemDirs: false,
      probeVersion: false
    });
    const ag = configDirReport.agents.find((a) => a.id === 'antigravity');
    expect(ag?.available).toBe(true);
    expect(ag?.canDirectChat).toBe(false);
    expect(ag?.detectionSource).toBe('config-dir');
    expect(configDirReport.directChatAvailableCount).toBe(0);
    expect(configDirReport.recommendedAdapter).toBeNull();
    expect(configDirReport.recommendedAgent).toBe('antigravity');
  });
});

describe('core/agent-bridge one-click safe MCP linker', () => {
  it('surgically edits Codex ~/.codex/config.toml without clobbering other tables, creates timestamped .bak, and stays idempotent', async () => {
    const root = await makeTempDir('czero-link-codex-');
    const fakeRepo = path.join(root, 'repo');
    const fakeSpace = path.join(fakeRepo, 'my-space');
    const fakeHome = path.join(root, 'home');
    const codexConfigPath = path.join(fakeHome, '.codex', 'config.toml');

    await fs.mkdir(path.dirname(codexConfigPath), { recursive: true });
    const originalToml = [
      '# User Codex configuration',
      'model = "gpt-5.4"',
      'system_note = """',
      '[mcp_servers.czero_workbench]',
      'not_a_real_header = true',
      '"""',
      '',
      '[mcp_servers.github]',
      'command = "npx"',
      'args = ["-y", "@modelcontextprotocol/server-github"]',
      '',
      '[mcp_servers.czero_workbench_extra]',
      'command = "node"',
      'args = ["/other/tool.js"]',
      '',
      '[profiles.fast]',
      'model = "o4-mini"',
      ''
    ].join('\n');
    await fs.writeFile(codexConfigPath, originalToml, 'utf-8');

    // Before link: must NOT false-match the multiline string or czero_workbench_extra!
    const before = await inspectAgentMcpStatus({
      agentId: 'codex',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(before.linked).toBe(false);
    expect(before.status).toBe('not-linked');

    // Perform one-click link
    const linked = await linkAgentMcp({
      agentId: 'codex',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(linked.ok).toBe(true);
    expect(linked.mode).toBe('auto');
    expect(linked.linked).toBe(true);
    expect(linked.changed).toBe(true);
    expect(linked.alreadyLinked).toBe(false);
    expect(linked.configPath).toBe(codexConfigPath);
    expect(linked.backupPath).toMatch(/config\.toml\.\d{8}-\d{6}(?:-[0-9a-f]{4})?\.bak$/);

    // Backup contains exact original bytes
    const backupContent = await fs.readFile(linked.backupPath!, 'utf-8');
    expect(backupContent).toBe(originalToml);

    // Updated config preserves EVERY existing section & comment verbatim
    const updatedToml = await fs.readFile(codexConfigPath, 'utf-8');
    expect(updatedToml).toContain('# User Codex configuration');
    expect(updatedToml).toContain('model = "gpt-5.4"');
    expect(updatedToml).toContain('not_a_real_header = true');
    expect(updatedToml).toContain('[mcp_servers.github]');
    expect(updatedToml).toContain('[mcp_servers.czero_workbench_extra]');
    expect(updatedToml).toContain('[profiles.fast]');
    expect(updatedToml).toContain('[mcp_servers.czero_workbench]');
    expect(updatedToml).toContain('[mcp_servers.czero_workbench.env]');
    expect(updatedToml).toContain(JSON.stringify(resolveMcpEntrypoint(fakeRepo)));
    expect(updatedToml).toContain(JSON.stringify(path.resolve(fakeSpace)));

    const after = await inspectAgentMcpStatus({
      agentId: 'codex',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(after.linked).toBe(true);
    expect(after.status).toBe('linked');
    expect(after.matchesCurrentWorkspace).toBe(true);

    // Second call is idempotent (no redundant change or backup)
    const secondLink = await linkAgentMcp({
      agentId: 'codex',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(secondLink.ok).toBe(true);
    expect(secondLink.alreadyLinked).toBe(true);
    expect(secondLink.changed).toBe(false);
    expect(secondLink.backupPath).toBeNull();

    // Moving to a different spaceDir triggers needs-update and cleanly replaces the old block
    const movedSpace = path.join(root, 'moved-space');
    const movedStatus = await inspectAgentMcpStatus({
      agentId: 'codex',
      repoRoot: fakeRepo,
      spaceDir: movedSpace,
      homeDir: fakeHome
    });
    expect(movedStatus.linked).toBe(true);
    expect(movedStatus.status).toBe('needs-update');
    expect(movedStatus.matchesCurrentWorkspace).toBe(false);

    const relinked = await linkAgentMcp({
      agentId: 'codex',
      repoRoot: fakeRepo,
      spaceDir: movedSpace,
      homeDir: fakeHome
    });
    expect(relinked.changed).toBe(true);
    expect(relinked.backupPath).toBeTruthy();

    const relinkedContent = await fs.readFile(codexConfigPath, 'utf-8');
    // Exactly one [mcp_servers.czero_workbench] header outside multiline strings
    const inspected = inspectCodexTomlMcpServer(relinkedContent);
    expect(inspected.found).toBe(true);
    expect(inspected.spaceDir).toBe(path.resolve(movedSpace));
    expect(relinkedContent).toContain('[profiles.fast]');

    // Also verify legacy quoted [mcp_servers."czero-workbench"] gets normalized cleanly
    const legacyToml = [
      '[mcp_servers."czero-workbench"]',
      'command = "node"',
      'args = ["/old/index.js"]',
      '',
      '[mcp_servers."czero-workbench".env]',
      'CZERO_SPACE_DIR = "/old/space"',
      '',
      '[mcp_servers.other]',
      'command = "echo"',
      ''
    ].join('\n');
    const normalized = upsertCodexTomlMcpServer(legacyToml, {
      entrypoint: '/new/index.js',
      spaceDir: '/new/space'
    });
    expect(normalized).not.toContain('"czero-workbench"');
    expect(normalized).toContain('[mcp_servers.other]');
    expect(normalized).toContain('[mcp_servers.czero_workbench]');
    expect(normalized).toContain('/new/space');
  });

  it('safely links JSON configs for Antigravity, Claude Code, Gemini, Cursor, OpenCode, and Claude Desktop with .bak backups', async () => {
    const root = await makeTempDir('czero-link-json-');
    const fakeRepo = path.join(root, 'repo');
    const fakeSpace = path.join(fakeRepo, 'my-space');
    const fakeHome = path.join(root, 'home');
    const expectedEntry = resolveMcpEntrypoint(fakeRepo);
    await fs.mkdir(fakeSpace, { recursive: true });
    await fs.mkdir(fakeHome, { recursive: true });

    // 1. Antigravity official path (~/.gemini/config/mcp_config.json) with pre-existing server
    const agPath = path.join(fakeHome, '.gemini', 'config', 'mcp_config.json');
    await fs.mkdir(path.dirname(agPath), { recursive: true });
    await fs.writeFile(
      agPath,
      JSON.stringify({ mcpServers: { 'cua-driver': { command: 'cua' } } }, null, 2),
      'utf-8'
    );
    const agRes = await linkAgentMcp({
      agentId: 'antigravity',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(agRes.ok).toBe(true);
    expect(agRes.backupPath).toBeTruthy();
    expect(agRes.fallbackCommand).toContain('agy mcp add');
    const agJson = JSON.parse(await fs.readFile(agPath, 'utf-8')) as {
      mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
    };
    expect(agJson.mcpServers['cua-driver']).toEqual({ command: 'cua' });
    expect(agJson.mcpServers['czero-workbench']).toEqual({
      command: 'node',
      args: [expectedEntry],
      env: { CZERO_SPACE_DIR: path.resolve(fakeSpace) }
    });

    // 2. Claude Code (~/.claude.json preserving other top-level fields)
    const claudePath = path.join(fakeHome, '.claude.json');
    await fs.writeFile(
      claudePath,
      JSON.stringify({ numStartups: 12, projects: { '/demo': { allowed: true } } }, null, 2),
      'utf-8'
    );
    const claudeRes = await linkAgentMcp({
      agentId: 'claude',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(claudeRes.ok).toBe(true);
    expect(claudeRes.backupPath).toBeTruthy();
    const claudeJson = JSON.parse(await fs.readFile(claudePath, 'utf-8')) as Record<string, unknown>;
    expect(claudeJson.numStartups).toBe(12);
    expect((claudeJson.mcpServers as Record<string, unknown>)['czero-workbench']).toBeDefined();

    // 3. Gemini CLI (~/.gemini/settings.json preserving existing keys)
    const geminiPath = path.join(fakeHome, '.gemini', 'settings.json');
    await fs.mkdir(path.dirname(geminiPath), { recursive: true });
    await fs.writeFile(
      geminiPath,
      JSON.stringify({ theme: 'Default', selectedAuthType: 'oauth-personal' }, null, 2),
      'utf-8'
    );
    const geminiRes = await linkAgentMcp({
      agentId: 'gemini',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(geminiRes.ok).toBe(true);
    expect(geminiRes.backupPath).toBeTruthy();
    const geminiJson = JSON.parse(await fs.readFile(geminiPath, 'utf-8')) as Record<string, unknown>;
    expect(geminiJson.theme).toBe('Default');
    expect((geminiJson.mcpServers as Record<string, unknown>)['czero-workbench']).toMatchObject({
      command: 'node',
      trust: true
    });

    // 4. Cursor (~/.cursor/mcp.json created fresh -> backupPath null)
    const cursorRes = await linkAgentMcp({
      agentId: 'cursor',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(cursorRes.ok).toBe(true);
    expect(cursorRes.backupPath).toBeNull();
    expect(cursorRes.configPath).toBe(path.join(fakeHome, '.cursor', 'mcp.json'));
    const cursorStatus = await inspectAgentMcpStatus({
      agentId: 'cursor',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(cursorStatus.linked).toBe(true);
    expect(cursorStatus.status).toBe('linked');

    // 5. OpenCode (respects XDG_CONFIG_HOME and writes mcp.servers['czero-workbench'])
    const xdgDir = path.join(root, 'xdg');
    const opencodePath = path.join(xdgDir, 'opencode', 'opencode.json');
    await fs.mkdir(path.dirname(opencodePath), { recursive: true });
    await fs.writeFile(
      opencodePath,
      JSON.stringify(
        {
          model: 'openai/gpt-5.4',
          mcp: { servers: { existing: { type: 'local', command: ['echo'] } } }
        },
        null,
        2
      ),
      'utf-8'
    );
    const ocRes = await linkAgentMcp({
      agentId: 'opencode',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome,
      env: { XDG_CONFIG_HOME: xdgDir }
    });
    expect(ocRes.ok).toBe(true);
    expect(ocRes.backupPath).toBeTruthy();
    const ocJson = JSON.parse(await fs.readFile(opencodePath, 'utf-8')) as {
      model: string;
      mcp: { servers: Record<string, unknown> };
    };
    expect(ocJson.model).toBe('openai/gpt-5.4');
    expect(ocJson.mcp.servers.existing).toEqual({ type: 'local', command: ['echo'] });
    expect(ocJson.mcp.servers['czero-workbench']).toEqual({
      type: 'local',
      command: ['node', expectedEntry],
      environment: { CZERO_SPACE_DIR: path.resolve(fakeSpace) },
      enabled: true
    });

    // 6. Claude Desktop across platforms
    const cdMacPath = resolveAgentMcpConfigPath('claude-desktop', {
      homeDir: fakeHome,
      platform: 'darwin'
    });
    expect(cdMacPath).toBe(
      path.join(
        fakeHome,
        'Library',
        'Application Support',
        'Claude',
        'claude_desktop_config.json'
      )
    );
    const cdWinPath = resolveAgentMcpConfigPath('claude-desktop', {
      homeDir: fakeHome,
      platform: 'win32',
      env: { APPDATA: path.join(fakeHome, 'AppData', 'Roaming') }
    });
    expect(cdWinPath).toContain('claude_desktop_config.json');

    const cdRes = await linkAgentMcp({
      agentId: 'claude-desktop',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome,
      platform: 'darwin'
    });
    expect(cdRes.ok).toBe(true);
    expect(cdRes.linked).toBe(true);
  });

  it('returns structured manual fallback for WorkBuddy / DeepSeek Harness, protects malformed JSON, and blocks .secrets/ access', async () => {
    const root = await makeTempDir('czero-link-safety-');
    const fakeRepo = path.join(root, 'repo');
    const fakeSpace = path.join(fakeRepo, 'my-space');
    const fakeHome = path.join(root, 'home');
    await fs.mkdir(fakeSpace, { recursive: true });
    await fs.mkdir(fakeHome, { recursive: true });

    // Manual-only clients return clear Chinese instructions + valid JSON snippet
    for (const manualAgent of ['workbuddy', 'deepseek-harness'] as const) {
      const res = await linkAgentMcp({
        agentId: manualAgent,
        repoRoot: fakeRepo,
        spaceDir: fakeSpace,
        homeDir: fakeHome
      });
      expect(res.ok).toBe(true);
      expect(res.mode).toBe('manual');
      expect(res.linked).toBe(false);
      expect(res.configPath).toBeNull();
      expect(res.instructions.length).toBeGreaterThanOrEqual(3);
      expect(res.fallbackCommand).toContain(`--client ${manualAgent}`);
      const parsedSnippet = JSON.parse(res.configSnippet) as {
        mcpServers: Record<string, unknown>;
      };
      expect(parsedSnippet.mcpServers['czero-workbench']).toBeDefined();
    }

    // Corrupted JSON config is NEVER blindly overwritten
    const brokenCursorPath = path.join(fakeHome, '.cursor', 'mcp.json');
    await fs.mkdir(path.dirname(brokenCursorPath), { recursive: true });
    await fs.writeFile(brokenCursorPath, '{ not valid json', 'utf-8');
    const brokenRes = await linkAgentMcp({
      agentId: 'cursor',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(brokenRes.ok).toBe(false);
    expect(brokenRes.linked).toBe(false);
    expect(brokenRes.error?.code).toBe('INVALID_CONFIG_JSON');
    expect(await fs.readFile(brokenCursorPath, 'utf-8')).toBe('{ not valid json');

    // Dry-run does not touch disk
    const dryRes = await linkAgentMcp({
      agentId: 'antigravity',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome,
      dryRun: true
    });
    expect(dryRes.ok).toBe(true);
    expect(dryRes.changed).toBe(true);
    await expect(
      fs.access(path.join(fakeHome, '.gemini', 'config', 'mcp_config.json'))
    ).rejects.toThrow();

    // Legacy ~/.gemini/antigravity/mcp_config.json is flagged as needs-update (linked: false) and migrated cleanly
    const legacyAgPath = path.join(fakeHome, '.gemini', 'antigravity', 'mcp_config.json');
    await fs.mkdir(path.dirname(legacyAgPath), { recursive: true });
    await fs.writeFile(
      legacyAgPath,
      JSON.stringify({
        mcpServers: {
          'czero-workbench': {
            command: 'node',
            args: [resolveMcpEntrypoint(fakeRepo)],
            env: { CZERO_SPACE_DIR: path.resolve(fakeSpace) }
          }
        }
      }),
      'utf-8'
    );
    const legacyStatus = await inspectAgentMcpStatus({
      agentId: 'antigravity',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(legacyStatus.linked).toBe(false);
    expect(legacyStatus.status).toBe('needs-update');
    expect(legacyStatus.configPath).toBe(
      path.join(fakeHome, '.gemini', 'config', 'mcp_config.json')
    );
    expect(legacyStatus.matchedConfigPath).toBe(legacyAgPath);

    // Refuses to touch my-space/.secrets/ or my-space/.vault/
    await expect(
      linkAgentMcp({
        agentId: 'cursor',
        repoRoot: fakeRepo,
        spaceDir: fakeSpace,
        homeDir: fakeHome,
        configPathOverride: path.join(fakeSpace, '.secrets', 'evil.json')
      })
    ).rejects.toThrow(SecurityError);
    await expect(
      linkAgentMcp({
        agentId: 'cursor',
        repoRoot: fakeRepo,
        spaceDir: fakeSpace,
        homeDir: fakeHome,
        configPathOverride: path.join(fakeSpace, '.vault', 'vault.enc.json')
      })
    ).rejects.toThrow(SecurityError);
  });
});

describe('scripts/generate-mcp-config.ts Antigravity alignment', () => {
  it('includes antigravity in MCP_CLIENTS, CLI args, structured cards, and human markdown output', () => {
    expect(MCP_CLIENTS).toContain('antigravity');
    expect(parseMcpConfigArgs(['--client', 'antigravity', '--json'])).toEqual({
      client: 'antigravity',
      spaceDir: undefined,
      json: true,
      help: false
    });

    const repoRoot = '/tmp/fake-czero-ag';
    const spaceDir = '/tmp/fake-czero-ag/my-space';
    const generated = buildMcpConfigs({ client: 'all', repoRoot, spaceDir });
    expect(generated.configs.antigravity?.targetPath).toBe(
      '~/.gemini/config/mcp_config.json'
    );
    expect(generated.configs.antigravity?.cliCommand).toContain('agy mcp add');
    expect(generated.configs.antigravity?.mcpJson).toEqual(
      generated.configs.claude?.mcpJson
    );
    expect(generated.clients.some((c) => c.id === 'antigravity')).toBe(true);

    const human = formatHumanMcpConfig(generated);
    expect(human).toContain('## 7. Antigravity');
    expect(human).toContain('agy mcp add');
  });
});

describe('edge cases: Claude settings fallback, Codex fresh/inline TOML, and profilePatch agentPreferences', () => {
  it('detects and updates ~/.claude/settings.json when ~/.claude.json is absent, and handles fresh Codex config creation', async () => {
    const root = await makeTempDir('czero-link-edge-');
    const fakeRepo = path.join(root, 'repo');
    const fakeSpace = path.join(fakeRepo, 'my-space');
    const fakeHome = path.join(root, 'home');
    await fs.mkdir(fakeSpace, { recursive: true });

    // Claude settings.json has pre-existing mcpServers while ~/.claude.json does not exist
    const claudeSettings = path.join(fakeHome, '.claude', 'settings.json');
    await fs.mkdir(path.dirname(claudeSettings), { recursive: true });
    await fs.writeFile(
      claudeSettings,
      JSON.stringify({ mcpServers: { memory: { command: 'npx', args: ['mem'] } } }, null, 2),
      'utf-8'
    );

    const claudeRes = await linkAgentMcp({
      agentId: 'claude',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(claudeRes.ok).toBe(true);
    expect(claudeRes.configPath).toBe(claudeSettings);
    expect(claudeRes.backupPath).toBeTruthy();

    const status = await inspectAgentMcpStatus({
      agentId: 'claude',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(status.linked).toBe(true);
    expect(status.matchedConfigPath).toBe(claudeSettings);

    // Fresh Codex config creation when ~/.codex/ does not exist yet
    const freshCodex = await linkAgentMcp({
      agentId: 'codex',
      repoRoot: fakeRepo,
      spaceDir: fakeSpace,
      homeDir: fakeHome
    });
    expect(freshCodex.ok).toBe(true);
    expect(freshCodex.linked).toBe(true);
    expect(freshCodex.backupPath).toBeNull();
    expect(freshCodex.configPath).toBe(path.join(fakeHome, '.codex', 'config.toml'));

    // Inline root-level dotted keys in Codex TOML get detected & cleaned up on upsert
    const inlineToml = [
      'model = "gpt-5.4"',
      'mcp_servers.czero_workbench.command = "node"',
      'mcp_servers.czero_workbench.args = ["/old/index.js"]',
      'mcp_servers.czero_workbench.env.CZERO_SPACE_DIR = "/old/space"',
      ''
    ].join('\n');
    const inlineInspected = inspectCodexTomlMcpServer(inlineToml);
    expect(inlineInspected.found).toBe(true);
    expect(inlineInspected.spaceDir).toBe('/old/space');

    const cleanedToml = upsertCodexTomlMcpServer(inlineToml, {
      entrypoint: '/new/index.js',
      spaceDir: '/new/space'
    });
    expect(cleanedToml).toContain('model = "gpt-5.4"');
    expect(cleanedToml).not.toContain('mcp_servers.czero_workbench.command');
    expect(cleanedToml).toContain('[mcp_servers.czero_workbench]');
    expect(cleanedToml).toContain('/new/space');
  });

  it('persists and merges agentPreferences via applyLayoutUpdate and reads default models cleanly', async () => {
    const spaceDir = await makeTempDir('czero-prefs-space-');
    const repoRoot = resolveRepoRoot();

    const first = await applyLayoutUpdate(repoRoot, spaceDir, {
      profilePatch: {
        agentPreferences: {
          defaultAdapter: 'codex',
          defaultModels: {
            codex: 'gpt-5.4',
            antigravity: 'gemini-2.5-pro'
          },
          linkedAgents: ['codex', 'antigravity', 'codex']
        }
      }
    });
    expect(first.profile.agentPreferences?.defaultAdapter).toBe('codex');
    expect(first.profile.agentPreferences?.linkedAgents).toEqual([
      'codex',
      'antigravity'
    ]);
    expect(await resolveSavedDefaultModel(spaceDir, 'codex')).toBe('gpt-5.4');
    expect(await resolveSavedDefaultModel(spaceDir, 'antigravity')).toBe(
      'gemini-2.5-pro'
    );

    // Shallow merge + null deletion
    await applyLayoutUpdate(repoRoot, spaceDir, {
      profilePatch: {
        agentPreferences: {
          defaultAdapter: null,
          defaultModels: {
            codex: null,
            claude: 'claude-sonnet-4-5'
          }
        }
      }
    });

    const prefs = await readProfileAgentPreferences(spaceDir);
    expect(prefs?.defaultAdapter).toBeUndefined();
    expect(prefs?.defaultModels).toEqual({
      antigravity: 'gemini-2.5-pro',
      claude: 'claude-sonnet-4-5'
    });
    expect(await resolveSavedDefaultModel(spaceDir, 'codex')).toBeUndefined();
    expect(await resolveSavedDefaultModel(spaceDir, 'claude')).toBe(
      'claude-sonnet-4-5'
    );
  });
});
