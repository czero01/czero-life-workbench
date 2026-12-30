import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createMcpStoreContext,
  getCatalogInfo,
  getWorkbenchContext,
  manageLayout
} from '../core/mcp-server/store.js';
import { buildJarvisBaseSystemPrompt } from '../core/prompts/jarvis-system-prompt.js';
import {
  MOLD_PAYLOAD_SCHEMAS,
  MarkdownNotePayloadSchema,
  PluginManifestSchema,
  PluginQuickPromptSchema,
  type Profile,
  type ResolvedPack,
  type WorkbenchSnapshot,
  buildCrossPackSynergyHints,
  ensureMinimalSpace,
  listAvailablePluginsWithWarnings,
  packManifestToPluginManifest,
  parseMarkdownNoteFile,
  pluginToPackManifest,
  resolveRepoRoot,
  validateMoldPayload
} from '../core/schema/index.js';
import { createWorkbenchServer, type WorkbenchServerHandle } from '../core/server/index.js';

const REPO_ROOT = resolveRepoRoot();

const CORE_DEFAULT_ENABLED_IDS = ['core-focus', 'core-inbox'] as const;

const NEW_OFFICIAL_PLUGIN_IDS = [
  'core-context-vault',
  'core-commitments',
  'core-subscriptions',
  'core-people-crm',
  'core-reading-digest',
  'core-ai-ops',
  'core-decision-lab',
  'core-energy-lab',
  'core-projects'
] as const;

const ALL_11_OFFICIAL_PLUGIN_IDS = [
  ...CORE_DEFAULT_ENABLED_IDS,
  ...NEW_OFFICIAL_PLUGIN_IDS
] as const;

const BANNED_SLANG_PATTERNS = [
  '订阅刺客',
  '杠精',
  '复活舱',
  '防社死',
  '镇舱三宝',
  '人生外挂'
];

const SECRET_KEY_PATTERN = /(password|passwd|secret|token|apikey|api_key|auth_code)/i;

const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];

async function makeTempDir(prefix = 'czero-official-plugins-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('9 new official core plugins — manifests, defaults, quickPrompts & copy hygiene', () => {
  it('validates all 9 official plugin manifests, quickPrompts, non-secret settings, and default seed payloads', async () => {
    const seenNavOrders = new Set<number>();

    for (const pluginId of NEW_OFFICIAL_PLUGIN_IDS) {
      const pluginDir = path.join(REPO_ROOT, 'plugins', pluginId);
      const rawManifestText = await fs.readFile(path.join(pluginDir, 'plugin.json'), 'utf-8');

      for (const banned of BANNED_SLANG_PATTERNS) {
        expect(rawManifestText, `${pluginId}/plugin.json must not contain "${banned}"`).not.toContain(banned);
      }

      const parsed = PluginManifestSchema.safeParse(JSON.parse(rawManifestText));
      expect(parsed.success, `Manifest failed for ${pluginId}: ${parsed.success ? '' : parsed.error.message}`).toBe(true);
      if (!parsed.success) continue;

      const manifest = parsed.data;
      expect(manifest.schemaVersion).toBe('2.0.0');
      expect(manifest.id).toBe(pluginId);
      expect(manifest.category).toBe('official');
      expect(manifest.slots.nav).toBe('pack');
      expect(manifest.slots.workspace?.kind).toBe('molds');
      expect(manifest.slots.navOrder).toBeGreaterThanOrEqual(10);
      expect(seenNavOrders.has(manifest.slots.navOrder)).toBe(false);
      seenNavOrders.add(manifest.slots.navOrder);

      // 3-4 cards with 1-2 homeFeatured cards
      expect(manifest.slots.bentoCards.length).toBeGreaterThanOrEqual(3);
      expect(manifest.slots.bentoCards.length).toBeLessThanOrEqual(4);
      const featuredCount = manifest.slots.bentoCards.filter((c) => c.homeFeatured).length;
      expect(featuredCount).toBeGreaterThanOrEqual(1);
      expect(featuredCount).toBeLessThanOrEqual(2);

      // 2-3 declarative quickPrompts validated by PluginQuickPromptSchema
      expect(manifest.slots.quickPrompts.length).toBeGreaterThanOrEqual(2);
      expect(manifest.slots.quickPrompts.length).toBeLessThanOrEqual(6);
      for (const qp of manifest.slots.quickPrompts) {
        expect(PluginQuickPromptSchema.safeParse(qp).success).toBe(true);
      }

      // Non-secret settingsSchema only
      expect(manifest.slots.settingsSchema.length).toBeGreaterThanOrEqual(2);
      for (const field of manifest.slots.settingsSchema) {
        expect(SECRET_KEY_PATTERN.test(field.key), `${pluginId} setting "${field.key}" must not be secret-like`).toBe(false);
      }

      // Projection into PackManifest & round-trip preserves quickPrompts and connectorRefs
      const projected = pluginToPackManifest(manifest, 'official');
      expect(projected).not.toBeNull();
      expect(projected!.quickPrompts).toEqual(manifest.slots.quickPrompts);
      expect(projected!.connectorRefs).toEqual(manifest.connectorRefs);

      const roundTripped = packManifestToPluginManifest(projected!);
      expect(roundTripped.slots.quickPrompts).toEqual(manifest.slots.quickPrompts);
      expect(roundTripped.connectorRefs).toEqual(manifest.connectorRefs);

      // Every declared card MUST have a valid, non-empty default seed file under defaults/
      for (const card of manifest.slots.bentoCards) {
        const defaultPath = path.join(pluginDir, 'defaults', card.dataFile);
        const rawData = await fs.readFile(defaultPath, 'utf-8');
        for (const banned of BANNED_SLANG_PATTERNS) {
          expect(rawData, `${pluginId}/defaults/${card.dataFile} must not contain "${banned}"`).not.toContain(banned);
        }

        if (card.dataFile.endsWith('.md')) {
          expect(card.mold).toBe('markdown-note');
          const parsedNote = parseMarkdownNoteFile(rawData, card.title);
          const check = MarkdownNotePayloadSchema.safeParse(parsedNote);
          expect(check.success, `Default md invalid: ${pluginId}/${card.dataFile}`).toBe(true);
          if (check.success) {
            expect(check.data.content.trim().length).toBeGreaterThan(20);
          }
        } else {
          const jsonPayload = JSON.parse(rawData);
          const directCheck = MOLD_PAYLOAD_SCHEMAS[card.mold].safeParse(jsonPayload);
          const helperCheck = validateMoldPayload(card.mold, jsonPayload);
          expect(directCheck.success, `MOLD_PAYLOAD_SCHEMAS failed: ${pluginId}/${card.dataFile}`).toBe(true);
          expect(helperCheck.success, `validateMoldPayload failed: ${pluginId}/${card.dataFile}`).toBe(true);
        }
      }
    }
  });

  it('rejects duplicate quickPrompt IDs cleanly in PluginManifestSchema', () => {
    const duplicate = PluginManifestSchema.safeParse({
      id: 'hobby-dup-qp',
      name: '测试重复指令',
      description: '测试 quickPrompts ID 去重校验',
      slots: {
        bentoCards: [
          {
            id: 'note-1',
            title: '笔记',
            mold: 'markdown-note',
            dataFile: 'note-1.md',
            defaultSize: '1x1',
            homeFeatured: true
          }
        ],
        quickPrompts: [
          { id: 'same-id', label: '动作一', prompt: '执行一' },
          { id: 'same-id', label: '动作二', prompt: '执行二' }
        ]
      }
    });
    expect(duplicate.success).toBe(false);
  });
});

describe('Official plugin lifecycle & zero-friction auto-seeding', () => {
  it('keeps only core-focus & core-inbox enabled on fresh space, and auto-seeds defaults/* on 1-click enable without clobbering user edits', async () => {
    const spaceDir = await makeTempDir('czero-autoseed-');
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 25
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Fresh boot: only core-focus & core-inbox enabled; all 9 official plugins discoverable & disabled by default
    const initialSnap = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as WorkbenchSnapshot;
    expect(initialSnap.layout.enabledPacks).toEqual(['core-focus', 'core-inbox']);
    const officialList = (initialSnap.plugins ?? []).filter((p) => p.source === 'official');
    expect(officialList.map((p) => p.id)).toEqual([...ALL_11_OFFICIAL_PLUGIN_IDS]);
    for (const pluginId of NEW_OFFICIAL_PLUGIN_IDS) {
      expect(officialList.find((p) => p.id === pluginId)?.enabled).toBe(false);
    }

    // 2. Enable ALL 9 official plugins via PATCH /api/plugins/:id and verify defaults/* are copied into my-space/data/<id>/
    for (const pluginId of NEW_OFFICIAL_PLUGIN_IDS) {
      const res = await fetch(`${baseUrl}/api/plugins/${pluginId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true })
      });
      expect(res.status, `Enabling ${pluginId} should succeed`).toBe(200);

      const pluginManifest = PluginManifestSchema.parse(
        JSON.parse(
          await fs.readFile(path.join(REPO_ROOT, 'plugins', pluginId, 'plugin.json'), 'utf-8')
        )
      );
      for (const card of pluginManifest.slots.bentoCards) {
        const seededPath = path.join(spaceDir, 'data', pluginId, card.dataFile);
        const seededContent = await fs.readFile(seededPath, 'utf-8');
        const defaultContent = await fs.readFile(
          path.join(REPO_ROOT, 'plugins', pluginId, 'defaults', card.dataFile),
          'utf-8'
        );
        // Must contain actual seeded data from defaults/, NEVER empty stub!
        if (card.dataFile.endsWith('.md')) {
          const parsedSeeded = parseMarkdownNoteFile(seededContent, card.title);
          const parsedDefault = parseMarkdownNoteFile(defaultContent, card.title);
          expect(parsedSeeded.content.trim().length).toBeGreaterThan(20);
          expect(parsedSeeded.content).toBe(parsedDefault.content);
        } else {
          expect(JSON.parse(seededContent)).toEqual(JSON.parse(defaultContent));
        }
      }
    }

    // 3. Verify snapshot has ZERO errors and every enabled pack card has valid populated data + quickPrompts projected
    const allEnabledSnap = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as WorkbenchSnapshot;
    expect(allEnabledSnap.warnings).toEqual([]);
    expect(allEnabledSnap.layout.enabledPacks).toEqual(
      expect.arrayContaining([...ALL_11_OFFICIAL_PLUGIN_IDS])
    );

    for (const pluginId of NEW_OFFICIAL_PLUGIN_IDS) {
      const pack = allEnabledSnap.packs.find((p) => p.manifest.id === pluginId);
      expect(pack, `Pack ${pluginId} missing from snapshot`).toBeTruthy();
      expect(pack!.manifest.quickPrompts?.length).toBeGreaterThanOrEqual(2);
      for (const card of pack!.cards) {
        expect(card.error, `Card ${pluginId}/${card.id} should have no error`).toBeUndefined();
        expect(card.data, `Card ${pluginId}/${card.id} should have non-null data`).not.toBeNull();
      }
    }

    // 4. User edits a seeded file, disables & re-enables plugin -> user edits MUST be preserved!
    const customBriefPath = path.join(spaceDir, 'data', 'core-commitments', 'daily-brief.md');
    await fs.writeFile(
      customBriefPath,
      '---\ntitle: 我的自定义跟进简报\ntags: [承诺]\n---\n\n今天 16:00 前把合同发给林总监。',
      'utf-8'
    );
    const disableRes = await fetch(`${baseUrl}/api/plugins/core-commitments`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    expect(disableRes.status).toBe(200);

    const reEnableRes = await fetch(`${baseUrl}/api/plugins/core-commitments`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });
    expect(reEnableRes.status).toBe(200);
    const preserved = await fs.readFile(customBriefPath, 'utf-8');
    expect(preserved).toContain('今天 16:00 前把合同发给林总监。');
  });

  it('auto-seeds defaults when enabling via MCP workbench_manage_layout and exposes quickPrompts + synergy hints in workbench_get_context & workbench_list_catalog', async () => {
    const spaceDir = await makeTempDir('czero-mcp-official-');
    await ensureMinimalSpace(REPO_ROOT, spaceDir);
    const ctx = createMcpStoreContext({ repoRoot: REPO_ROOT, spaceDir });

    try {
      // Uninitialized catalog check also marks non-core official plugins disabled by default
      const uninitPlugins = await listAvailablePluginsWithWarnings(REPO_ROOT);
      expect(
        uninitPlugins.plugins
          .filter((p) => p.manifest.category === 'official')
          .every((p) => p.enabled === false)
      ).toBe(true);

      // Enable all 9 official plugins via workbench_manage_layout
      const managed = await manageLayout(ctx, {
        enablePacks: [...NEW_OFFICIAL_PLUGIN_IDS]
      });
      expect(managed.ok).toBe(true);
      const seededFiles = managed.seededFiles as string[];
      expect(seededFiles.length).toBeGreaterThanOrEqual(30);

      // Check workbench_list_catalog projects quickPrompts and connectorRefs
      const catalog = await getCatalogInfo(ctx, { section: 'all' });
      for (const pluginId of NEW_OFFICIAL_PLUGIN_IDS) {
        const packItem = catalog.packs?.find((p) => p.id === pluginId);
        const pluginItem = catalog.plugins?.find((p) => p.id === pluginId);
        expect(packItem, `Catalog pack missing ${pluginId}`).toBeTruthy();
        expect(pluginItem, `Catalog plugin missing ${pluginId}`).toBeTruthy();
        expect(packItem!.quickPrompts.length).toBeGreaterThanOrEqual(2);
        expect(pluginItem!.slots.quickPrompts.length).toBeGreaterThanOrEqual(2);
        expect(packItem!.connectorRefs.length).toBeGreaterThanOrEqual(1);
      }

      // Check workbench_get_context surfaces sharp crossPackSynergyHints for all 9 plugins
      const context = await getWorkbenchContext(ctx, { includeCards: true });
      const hints = context.crossPackSynergyHints as Array<{
        id: string;
        sourcePackId: string;
        targetPackId: string;
        severity: string;
        message: string;
      }>;
      const hintIds = hints.map((h) => h.id);
      expect(hintIds).toEqual(
        expect.arrayContaining([
          'context-vault-global-rules',
          'commitments-focus-synergy',
          'subscriptions-bills-synergy',
          'people-crm-comms-synergy',
          'reading-digest-kb-synergy',
          'ai-ops-agent-logs-synergy',
          'decision-lab-review-synergy',
          'energy-lab-focus-synergy',
          'projects-focus-synergy'
        ])
      );

      // Context pack & plugin entries expose quickPrompts and connectorRefs
      const enabledPacks = context.enabledPacks as Array<{
        id: string;
        quickPrompts?: unknown[];
        connectorRefs?: string[];
      }>;
      const enabledPlugins = context.enabledPlugins as Array<{
        id: string;
        quickPrompts?: unknown[];
      }>;
      for (const pluginId of NEW_OFFICIAL_PLUGIN_IDS) {
        expect(enabledPacks.find((p) => p.id === pluginId)?.quickPrompts?.length).toBeGreaterThanOrEqual(2);
        expect(enabledPlugins.find((p) => p.id === pluginId)?.quickPrompts?.length).toBeGreaterThanOrEqual(2);
      }

      // System prompt includes core-context-vault & crossPackSynergyHints guidance
      const sysPrompt = buildJarvisBaseSystemPrompt();
      expect(sysPrompt).toContain('core-context-vault');
      expect(sysPrompt).toContain('crossPackSynergyHints');
      expect(sysPrompt).toContain('my-space/.vault/');
    } finally {
      ctx.close?.();
    }
  });

  it('elevates subscription overspend and urgent commitment hints to warning severity in buildCrossPackSynergyHints', () => {
    const profile: Profile = {
      schemaVersion: '2.0.0',
      nickname: '测试者',
      greeting: '你好',
      bio: '',
      lifeTags: [],
      preferences: {
        locale: 'zh-CN',
        timezone: 'Asia/Shanghai',
        currencySymbol: '¥',
        weekStartsOn: 'monday'
      },
      crossPackConstraints: {
        dietaryRestrictions: [],
        hasPets: false,
        petNames: []
      }
    };

    const subPack: ResolvedPack = {
      manifest: {
        schemaVersion: '1.0.0',
        id: 'core-subscriptions',
        name: '订阅管理',
        category: 'official',
        icon: 'finance',
        accentToken: 'teal',
        description: '订阅管理',
        crossPackLinks: [],
        cards: [
          {
            id: 'monthly-fixed-budget',
            title: '本月固定订阅支出',
            mold: 'progress-ring',
            dataFile: 'monthly-fixed-budget.json',
            defaultSize: '1x1',
            homeFeatured: true
          }
        ]
      },
      source: 'official',
      cards: [
        {
          id: 'monthly-fixed-budget',
          title: '本月固定订阅支出',
          mold: 'progress-ring',
          dataFile: 'monthly-fixed-budget.json',
          defaultSize: '1x1',
          homeFeatured: true,
          data: {
            title: '本月固定订阅支出',
            label: '月度固定支出',
            current: 960,
            target: 800,
            unit: '元',
            variant: 'ring',
            milestones: []
          }
        }
      ]
    };

    const hints = buildCrossPackSynergyHints(
      profile,
      ['core-focus', 'core-subscriptions'],
      [subPack]
    );
    const subHint = hints.find((h) => h.id === 'subscriptions-bills-synergy');
    expect(subHint).toBeTruthy();
    expect(subHint?.severity).toBe('warning');
    expect(subHint?.message).toContain('超出预算上限');
  });
});
