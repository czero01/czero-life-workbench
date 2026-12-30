import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ConnectorManager,
  EXTERNAL_FEED_PRESETS,
  discoverLocalKnowledgeSources
} from '../core/connectors/index.js';
import { discoverDocumentFolders, discoverAgentLogSources } from '../core/connectors/discovery.js';
import { listExportFiles, exportPreview } from '../core/connectors/local-files.js';
import { buildOnboardingConfiguredSources } from '../core/server/v2-routes.js';
import {
  CARD_VISUAL_TONES,
  MODULE_AESTHETIC_STYLES,
  MODULE_DESIGN_SPEC,
  MODULE_LAYOUT_PRESETS,
  ONBOARDING_PROMPT_IDS,
  buildAllOnboardingPrompts,
  buildOnboardingPrompt,
  formatModuleDesignSpecForPrompt,
  listOnboardingPromptMetadata
} from '../core/prompts/index.js';
import { ACCENT_TOKENS, MOLD_IDS } from '../core/schema/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'czero-disc-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('core/connectors/discovery — Safe Local Knowledge & Agent-Logs Discovery', () => {
  it.each(['win32', 'darwin'] as const)('discovers %s app and export folders read-only and filters unrelated downloads', async (platform) => {
    const homeDir = await makeTempDir('czero-local-preview-');
    const options = { homeDir, platform };
    const cloud = platform === 'win32' ? path.join(homeDir, 'OneDrive')
      : path.join(homeDir, 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
    const appData = platform === 'win32' ? path.join(homeDir, 'AppData', 'Local')
      : path.join(homeDir, 'Library', 'Application Support');
    const downloads = path.join(homeDir, 'Downloads');
    const inbox = path.join(homeDir, 'missing-inbox');
    async function seed(root: string, file: string) {
      const full = path.join(root, file);
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, 'fixture');
    }
    await seed(cloud, 'Documents/研究库/.obsidian/app.json');
    await seed(cloud, 'Documents/研究库/readme.md');
    await seed(cloud, 'Documents/Logseq/pages/demo.md');
    await seed(cloud, 'Desktop/会议.ics');
    await seed(appData, 'opencode/storage/session/example.json');
    await seed(downloads, 'flomo-2026/index.html');
    await seed(downloads, '微信支付账单-202612/微信支付账单.csv');
    await seed(downloads, '支付宝交易明细.csv');
    await seed(downloads, '聊天记录/张三.jsonl');
    await seed(downloads, '小红书笔记数据.csv');
    await seed(downloads, '抖音/报表.csv');
    await seed(downloads, '抖音/无关.csv');
    const transfer = platform === 'win32' ? 'Documents/WeChat Files/demo/FileStorage/File'
      : 'Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files/demo/msg/file';
    await seed(homeDir, transfer + '/2026-12/微信支付账单.xlsx');
    await seed(homeDir, transfer + '/2026-12/无关文件.csv');
    await seed(downloads, '无关文件.csv');
    await seed(downloads, '聊天记录/auth.json');
    await seed(downloads, '聊天记录/.secrets/share.txt');
    await seed(downloads, '聊天记录/.vault/entries.txt');
    await seed(downloads, '聊天记录/credentials.json');
    await seed(downloads, '聊天记录/passwords.csv');
    await seed(downloads, '聊天记录/czero-vault-plaintext-export.csv');
    await seed(downloads, '聊天记录/微信支付账单.csv');
    await seed(downloads, '.backups/私人日历.ics');
    if (process.platform !== 'win32') await fs.symlink(path.join(downloads, '无关文件.csv'), path.join(downloads, '作品数据.csv'));
    const folders = await discoverDocumentFolders(options);
    expect(folders.filter((f) => f.kind === 'obsidian').map((f) => f.name)).toEqual(['研究库']);
    expect(folders.map((f) => f.name)).toEqual(expect.arrayContaining(['Logseq', 'flomo-2026']));
    const sources = await discoverAgentLogSources(homeDir, platform);
    expect(sources.map((source) => source.agentId)).toEqual(['opencode']);
    await seed(homeDir, '.codex/sessions/active.jsonl');
    await seed(homeDir, '.codex/archived_sessions/archived.jsonl');
    const sessions = await discoverAgentLogSources(homeDir, platform, 12, new Set(['codex']));
    expect(sessions.map((source) => path.basename(source.path))).toEqual(['sessions', 'archived_sessions']);
    const chat = await listExportFiles('chat-stream', inbox, true, options);
    expect(chat.map((f) => f.name)).toEqual(['张三.jsonl']);
    expect(exportPreview(chat, { files: { [chat[0].fullPath]: chat[0] } }).pendingCount).toBe(0);
    const reports = await listExportFiles('creator-accounts', inbox, true, options);
    expect(reports.map((f) => f.name).sort()).toEqual(['小红书笔记数据.csv', '报表.csv'].sort());
    const calendar = await listExportFiles('calendar-bills', inbox, true, options);
    expect(calendar.map((f) => f.name).sort()).toEqual(['微信支付账单.csv', '微信支付账单.xlsx', '支付宝交易明细.csv', '会议.ics'].sort());
    expect(await listExportFiles('chat-stream', inbox, false, options)).toHaveLength(0);
    await expect(fs.stat(inbox)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('discovers Obsidian vaults (obsidian.json + iCloud + Documents), local notes, and local Agent logs in isolated homeDir without reading secrets', async () => {
    const fakeHome = await makeTempDir('czero-fake-home-');

    // 1. Obsidian vault from macOS obsidian.json
    const mainVault = path.join(fakeHome, 'MyKnowledgeVault');
    await fs.mkdir(path.join(mainVault, '.obsidian'), { recursive: true });
    await fs.writeFile(path.join(mainVault, 'index.md'), '# 个人知识库首页\n', 'utf-8');
    await fs.writeFile(path.join(mainVault, 'ai-notes.md'), '# AI 笔记\n', 'utf-8');
    // Put a secret file inside vault to confirm it is NEVER counted or surfaced
    await fs.mkdir(path.join(mainVault, '.secrets'), { recursive: true });
    await fs.writeFile(path.join(mainVault, '.secrets', 'api.md'), 'SECRET', 'utf-8');

    const obsidianCfgDir = path.join(fakeHome, 'Library', 'Application Support', 'obsidian');
    await fs.mkdir(obsidianCfgDir, { recursive: true });
    await fs.writeFile(
      path.join(obsidianCfgDir, 'obsidian.json'),
      JSON.stringify({
        vaults: {
          v1: { path: mainVault, ts: 1730000000000, open: true },
          vMissing: { path: path.join(fakeHome, 'DoesNotExist'), ts: 1700000000000 }
        }
      }),
      'utf-8'
    );

    // 2. iCloud Obsidian vault
    const icloudVault = path.join(
      fakeHome,
      'Library',
      'Mobile Documents',
      'iCloud~md~obsidian',
      'Documents',
      'DailyGarden'
    );
    await fs.mkdir(path.join(icloudVault, '.obsidian'), { recursive: true });
    await fs.writeFile(path.join(icloudVault, 'journal.md'), '# 随笔\n', 'utf-8');

    // 3. Documents sub-vault + Local Notes folder + Logseq
    const docsVault = path.join(fakeHome, 'Documents', 'SecondBrain');
    await fs.mkdir(path.join(docsVault, '.obsidian'), { recursive: true });
    await fs.writeFile(path.join(docsVault, 'welcome.md'), '# Second Brain\n', 'utf-8');

    const notesDir = path.join(fakeHome, 'Documents', 'Notes');
    await fs.mkdir(notesDir, { recursive: true });
    await fs.writeFile(path.join(notesDir, 'reading.md'), '# 读书笔记\n', 'utf-8');
    await fs.writeFile(path.join(notesDir, 'plan.txt'), '年度计划', 'utf-8');

    const logseqDir = path.join(fakeHome, 'Logseq');
    await fs.mkdir(path.join(logseqDir, 'pages'), { recursive: true });
    await fs.writeFile(path.join(logseqDir, 'pages', 'home.md'), '# Logseq\n', 'utf-8');

    // 4. Local AI Agent log directories + decoy secret files that MUST be ignored
    const codexSessions = path.join(fakeHome, '.codex', 'sessions', '2026', '03', '12');
    await fs.mkdir(codexSessions, { recursive: true });
    await fs.writeFile(path.join(codexSessions, 'rollout-1.jsonl'), '{"type":"session_meta"}\n', 'utf-8');
    await fs.writeFile(path.join(fakeHome, '.codex', 'auth.json'), '{"token":"NEVER_READ"}', 'utf-8');

    const claudeProjects = path.join(fakeHome, '.claude', 'projects', 'demo-proj');
    await fs.mkdir(claudeProjects, { recursive: true });
    await fs.writeFile(path.join(claudeProjects, 'session-a.jsonl'), '{"type":"user"}\n', 'utf-8');

    const agyBrain = path.join(fakeHome, '.gemini', 'antigravity', 'brain', 'conv-1', '.system_generated', 'logs');
    await fs.mkdir(agyBrain, { recursive: true });
    await fs.writeFile(path.join(agyBrain, 'transcript.jsonl'), '{"role":"user","text":"hi"}\n', 'utf-8');

    const openCodeSessions = path.join(fakeHome, '.local', 'share', 'opencode', 'storage', 'session');
    await fs.mkdir(openCodeSessions, { recursive: true });
    await fs.writeFile(path.join(openCodeSessions, 'sess-1.json'), '{"messages":[]}', 'utf-8');

    const cursorTranscripts = path.join(fakeHome, '.cursor', 'projects', 'proj-1', 'agent-transcripts');
    await fs.mkdir(cursorTranscripts, { recursive: true });
    await fs.writeFile(path.join(cursorTranscripts, 'chat-1.jsonl'), '{"role":"user"}\n', 'utf-8');

    const result = await discoverLocalKnowledgeSources({
      homeDir: fakeHome,
      platform: 'darwin'
    });

    // Obsidian vaults
    expect(result.obsidianVaults.map((v) => v.name)).toEqual(
      expect.arrayContaining(['MyKnowledgeVault', 'DailyGarden', 'SecondBrain'])
    );
    const primaryVault = result.obsidianVaults.find((v) => v.name === 'MyKnowledgeVault')!;
    expect(primaryVault.source).toBe('obsidian-config');
    expect(primaryVault.isOpen).toBe(true);
    expect(primaryVault.estimatedMarkdownFiles).toBe(2); // .secrets/api.md excluded!
    expect(primaryVault.displayPath).toBe('~/MyKnowledgeVault');
    expect(primaryVault.recommendedConnectorId).toBe('local-docs');

    // Local docs folders (must not duplicate Obsidian vaults)
    expect(result.localDocsFolders.map((f) => f.displayPath)).toEqual(
      expect.arrayContaining(['~/Documents/Notes', '~/Logseq'])
    );
    expect(result.localDocsFolders.some((f) => f.path === docsVault)).toBe(false);

    // Local Agent log sources
    const agentIds = result.agentLogSources.map((a) => a.agentId);
    expect(agentIds).toEqual(
      expect.arrayContaining(['codex', 'claude-code', 'opencode', 'antigravity', 'cursor'])
    );
    for (const src of result.agentLogSources) {
      expect(src.estimatedSessions).toBeGreaterThanOrEqual(1);
      expect(src.recommendedConnectorId).toBe('agent-logs');
    }

    // External feed presets
    expect(result.externalFeedPresets.length).toBe(EXTERNAL_FEED_PRESETS.length);
    expect(result.externalFeedPresets.map((p) => p.id)).toEqual(
      expect.arrayContaining(['ai-tech', 'design-product', 'indie-maker', 'finance-macro'])
    );

    // Summary counts match arrays
    expect(result.summary.obsidianVaultCount).toBe(result.obsidianVaults.length);
    expect(result.summary.localDocsFolderCount).toBe(result.localDocsFolders.length);
    expect(result.summary.agentLogSourceCount).toBe(result.agentLogSources.length);
    expect(result.summary.externalFeedPresetCount).toBe(result.externalFeedPresets.length);
    expect(result.summary.totalLocalCandidates).toBe(
      result.obsidianVaults.length +
        result.localDocsFolders.length +
        result.agentLogSources.length
    );
    expect(JSON.stringify(result)).not.toContain('NEVER_READ');
  });

  it('handles empty homeDir gracefully on Linux and Windows platforms', async () => {
    const emptyHome = await makeTempDir('czero-empty-home-');

    const linuxRes = await discoverLocalKnowledgeSources({
      homeDir: emptyHome,
      platform: 'linux'
    });
    expect(linuxRes.obsidianVaults).toEqual([]);
    expect(linuxRes.localDocsFolders).toEqual([]);
    expect(linuxRes.agentLogSources).toEqual([]);
    expect(linuxRes.externalFeedPresets.length).toBeGreaterThanOrEqual(4);
    expect(linuxRes.summary.totalLocalCandidates).toBe(0);

    // Windows obsidian.json location
    const winVault = path.join(emptyHome, 'WinVault');
    await fs.mkdir(winVault, { recursive: true });
    await fs.writeFile(path.join(winVault, 'note.md'), '# hi\n', 'utf-8');
    const winCfgDir = path.join(emptyHome, 'AppData', 'Roaming', 'obsidian');
    await fs.mkdir(winCfgDir, { recursive: true });
    await fs.writeFile(
      path.join(winCfgDir, 'obsidian.json'),
      JSON.stringify({ vaults: { w1: { path: winVault, open: true } } }),
      'utf-8'
    );

    const winRes = await discoverLocalKnowledgeSources({
      homeDir: emptyHome,
      platform: 'win32'
    });
    expect(winRes.obsidianVaults).toHaveLength(1);
    expect(winRes.obsidianVaults[0].name).toBe('WinVault');
  });
});

describe('core/prompts — Module Design Spec & Onboarding Prompt Playbook Engine', () => {
  it('defines canonical design spec covering all 8 molds, 7 accents, 5 styles, and 3 layout presets', () => {
    expect(MODULE_DESIGN_SPEC.moldGuidance.map((m) => m.mold).sort()).toEqual([...MOLD_IDS].sort());
    expect(MODULE_DESIGN_SPEC.accentPalette.map((a) => a.token).sort()).toEqual(
      [...ACCENT_TOKENS].sort()
    );
    expect(MODULE_DESIGN_SPEC.aestheticStyles.map((s) => s.style)).toEqual([
      ...MODULE_AESTHETIC_STYLES
    ]);
    expect(Object.keys(MODULE_DESIGN_SPEC.layoutPresets).sort()).toEqual(
      [...MODULE_LAYOUT_PRESETS].sort()
    );
    expect(CARD_VISUAL_TONES).toEqual(['subtle', 'accent', 'elevated']);

    const rendered = formatModuleDesignSpecForPrompt();
    expect(rendered).toContain('2–4 张互补标准模具卡');
    expect(rendered).toContain('autoPlaceOnBento: true');
    expect(rendered).toContain('gallery-shelf');
    expect(rendered).toContain('markdown-note');
  });

  it('builds all 4 hydrated Chinese playbooks for both direct Jarvis chat and GUI Agent copy-paste', async () => {
    const fakeHome = await makeTempDir('czero-prompt-home-');
    const vault = path.join(fakeHome, 'Documents', 'Obsidian');
    await fs.mkdir(vault, { recursive: true });
    await fs.writeFile(path.join(vault, 'hello.md'), '# hello', 'utf-8');
    const discovery = await discoverLocalKnowledgeSources({
      homeDir: fakeHome,
      platform: 'darwin'
    });

    const meta = listOnboardingPromptMetadata();
    expect(meta.map((m) => m.id)).toEqual([...ONBOARDING_PROMPT_IDS]);

    const all = buildAllOnboardingPrompts({
      userNickname: '小零',
      userGoal: '接入 Obsidian 和 AI 新闻',
      hobbyRequest: '胶片摄影和手冲咖啡',
      targetAgentName: 'Antigravity',
      deliveryMode: 'copy-paste',
      discovery,
      enabledPackIds: ['core-focus', 'core-jarvis'],
      kbTotalDocuments: 0,
      configuredConnectorIds: []
    });

    expect(Object.keys(all)).toEqual([...ONBOARDING_PROMPT_IDS]);

    // 1. knowledge-onboarding hydrates discovery, cites MCP tools, and enforces secret redline
    const kbPrompt = all['knowledge-onboarding'];
    expect(kbPrompt.deliveryMode).toBe('copy-paste');
    expect(kbPrompt.systemPrompt).toContain('connector_discover');
    expect(kbPrompt.systemPrompt).toContain('connector_configure');
    expect(kbPrompt.systemPrompt).toContain('connector_sync');
    expect(kbPrompt.systemPrompt).toContain('kb_search');
    expect(kbPrompt.systemPrompt).toContain('~/Documents/Obsidian');
    expect(kbPrompt.systemPrompt).toContain('严禁');
    expect(kbPrompt.copyPrompt).toContain('接入 Obsidian 和 AI 新闻');
    expect(kbPrompt.recommendedTools).toEqual(
      expect.arrayContaining(['connector_discover', 'connector_configure', 'connector_sync', 'kb_search'])
    );

    // 2. hobby-crafting includes module design spec and custom pack creation rules
    const hobbyPrompt = all['hobby-crafting'];
    expect(hobbyPrompt.systemPrompt).toContain('workbench_create_custom_pack');
    expect(hobbyPrompt.systemPrompt).toContain('workbench_manage_layout');
    expect(hobbyPrompt.systemPrompt).toContain('autoPlaceOnBento: true');
    expect(hobbyPrompt.copyPrompt).toContain('胶片摄影和手冲咖啡');

    // 3. full-zero-barrier-setup combines knowledge + hobby + profile
    const fullPrompt = all['full-zero-barrier-setup'];
    expect(fullPrompt.systemPrompt).toContain('小零');
    expect(fullPrompt.systemPrompt).toContain('connector_configure');
    expect(fullPrompt.systemPrompt).toContain('workbench_create_custom_pack');
    expect(fullPrompt.systemPrompt).toContain('profilePatch');

    // 4. craft-single-module focuses cleanly on live-crafting one module
    const single = buildOnboardingPrompt('craft-single-module', {
      hobbyRequest: '路亚钓鱼'
    });
    expect(single.deliveryMode).toBe('direct-chat');
    expect(single.systemPrompt).toContain('路亚钓鱼');
    expect(single.copyPrompt).toContain('路亚钓鱼');
    expect(single.suggestedUserMessage).toContain('路亚钓鱼');
  });

  it('builds configured onboarding source bindings with normalized ~ paths, extra folders, presets, and masked email summaries', async () => {
    const fakeHome = await makeTempDir('czero-bind-home-');
    const spaceDir = await makeTempDir('czero-bind-space-');
    const vaultDir = path.join(fakeHome, 'code', 'personal-notes');
    const customDir = path.join(fakeHome, 'work', 'design-specs');
    const agyDir = path.join(fakeHome, '.gemini', 'antigravity', 'brain', 'c1');
    await fs.mkdir(vaultDir, { recursive: true });
    await fs.mkdir(customDir, { recursive: true });
    await fs.mkdir(agyDir, { recursive: true });
    await fs.writeFile(path.join(vaultDir, 'readme.md'), '# Notes', 'utf-8');
    await fs.writeFile(path.join(agyDir, 'transcript.jsonl'), '{}\n', 'utf-8');

    const obsidianCfgDir = path.join(fakeHome, 'Library', 'Application Support', 'obsidian');
    await fs.mkdir(obsidianCfgDir, { recursive: true });
    await fs.writeFile(
      path.join(obsidianCfgDir, 'obsidian.json'),
      JSON.stringify({ vaults: { v1: { path: vaultDir, open: true } } }),
      'utf-8'
    );

    const manager = new ConnectorManager({ spaceDir });
    await manager.saveConnectorConfig('local-docs', {
      enabled: true,
      intervalMinutes: 15,
      settings: { directories: ['~/code/personal-notes', customDir] }
    });
    await manager.saveConnectorConfig('agent-logs', {
      enabled: true,
      intervalMinutes: 60,
      settings: {
        sources: ['antigravity'],
        directories: [path.join(fakeHome, '.gemini', 'antigravity', 'brain')]
      }
    });
    await manager.saveConnectorConfig('email-imap', {
      enabled: true,
      intervalMinutes: 30,
      settings: { provider: '163', email: 'demo@163.com' },
      secrets: { authCode: 'SUPER-SECRET-AUTH-CODE' }
    });

    const [discovery, connectors] = await Promise.all([
      discoverLocalKnowledgeSources({ homeDir: fakeHome, platform: 'darwin', spaceDir }),
      manager.listConnectors()
    ]);

    const configured = buildOnboardingConfiguredSources(discovery, connectors, fakeHome);
    expect(configured.localDocs.enabled).toBe(true);
    expect(configured.localDocs.intervalMinutes).toBe(15);
    expect(configured.localDocs.directories).toEqual([
      path.resolve(vaultDir),
      path.resolve(customDir)
    ]);
    expect(configured.localDocs.extraFolders).toHaveLength(1);
    expect(configured.localDocs.extraFolders[0]?.path).toBe(path.resolve(customDir));
    expect(configured.localDocs.extraFolders[0]?.displayPath).toBe('~/work/design-specs');

    expect(configured.agentLogs.enabled).toBe(true);
    expect(configured.agentLogs.sources).toEqual(['antigravity']);
    expect(configured.agentLogs.intervalMinutes).toBe(60);

    const emailItem = configured.otherConnectors.find((c) => c.id === 'email-imap');
    expect(emailItem).toMatchObject({
      configured: true,
      enabled: true,
      intervalMinutes: 30,
      hasSecret: true,
      accountHint: 'demo@163.com'
    });
    expect(JSON.stringify(configured)).not.toContain('SUPER-SECRET-AUTH-CODE');
  });
});
