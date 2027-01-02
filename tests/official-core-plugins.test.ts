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
  PluginManifestSchema,
  PluginQuickPromptSchema,
  type Profile,
  type ResolvedPack,
  type WorkbenchSnapshot,
  buildCrossPackSynergyHints,
  ensureMinimalSpace,
  listAvailablePluginsWithWarnings,
  packManifestToPluginManifest,
  pluginToPackManifest,
  resolveRepoRoot,
  validateMoldPayload
} from '../core/schema/index.js';
import { createWorkbenchServer, type WorkbenchServerHandle } from '../core/server/index.js';

const REPO_ROOT = resolveRepoRoot();

const CORE_DEFAULT_ENABLED_IDS = ['core-focus', 'core-inbox'] as const;

const NEW_OFFICIAL_PLUGIN_IDS = [
  'core-subscriptions',
  'core-memo',
  'core-reading-digest',
  'core-energy-lab'
] as const;

const ALL_6_OFFICIAL_PLUGIN_IDS = [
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

const TECHNICAL_JARGON_PATTERNS = [
  'workbench_get_context',
  'workbench_upsert_data',
  'kb_search',
  'connectorIds',
  'operation:',
  'packId'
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

describe('4 curated single-card official plugins — manifests, defaults, plain-language quickPrompts & copy hygiene', () => {
  it('validates all 4 official plugin manifests as single-card boards with plain-Chinese quickPrompts and clean seed data', async () => {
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
      if (pluginId === 'core-energy-lab') {
        expect(manifest.slots.workspace?.kind).toBe('builtin');
        expect(manifest.slots.workspace?.builtinKey).toBe('energy-lab');
      } else if (pluginId === 'core-memo') {
        expect(manifest.slots.workspace?.kind).toBe('builtin');
        expect(manifest.slots.workspace?.builtinKey).toBe('memo-board');
      } else {
        expect(manifest.slots.workspace?.kind).toBe('molds');
      }
      expect(manifest.slots.navOrder).toBeGreaterThanOrEqual(10);
      expect(seenNavOrders.has(manifest.slots.navOrder)).toBe(false);
      seenNavOrders.add(manifest.slots.navOrder);

      // Single-card simplicity matching core-focus and core-inbox
      expect(manifest.slots.bentoCards).toHaveLength(1);
      expect(manifest.slots.bentoCards[0].homeFeatured).toBe(true);

      // 1 unified plain-Chinese quickPrompt + 1 all-in-one aiWritePrompt
      expect(manifest.slots.quickPrompts).toHaveLength(1);
      expect(manifest.slots.aiWritePrompts).toHaveLength(1);
      for (const qp of manifest.slots.quickPrompts) {
        expect(PluginQuickPromptSchema.safeParse(qp).success).toBe(true);
        for (const jargon of TECHNICAL_JARGON_PATTERNS) {
          expect(qp.prompt, `${pluginId}/${qp.id} prompt must use plain Chinese without "${jargon}"`).not.toContain(jargon);
        }
      }

      // Non-secret settingsSchema only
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

      // Only the declared card's default file should exist under defaults/
      const defaultFiles = (await fs.readdir(path.join(pluginDir, 'defaults'))).filter(
        (f) => !f.startsWith('.')
      );
      expect(defaultFiles).toEqual([manifest.slots.bentoCards[0].dataFile]);

      const card = manifest.slots.bentoCards[0];
      const defaultPath = path.join(pluginDir, 'defaults', card.dataFile);
      const rawData = await fs.readFile(defaultPath, 'utf-8');
      for (const banned of BANNED_SLANG_PATTERNS) {
        expect(rawData, `${pluginId}/defaults/${card.dataFile} must not contain "${banned}"`).not.toContain(banned);
      }

      const jsonPayload = JSON.parse(rawData);
      const directCheck = MOLD_PAYLOAD_SCHEMAS[card.mold].safeParse(jsonPayload);
      const helperCheck = validateMoldPayload(card.mold, jsonPayload);
      expect(directCheck.success, `MOLD_PAYLOAD_SCHEMAS failed: ${pluginId}/${card.dataFile}`).toBe(true);
      expect(helperCheck.success, `validateMoldPayload failed: ${pluginId}/${card.dataFile}`).toBe(true);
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

    // 1. Fresh boot: core defaults enabled; all 4 official plugins discoverable & disabled by default
    const initialSnap = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as WorkbenchSnapshot;
    expect(initialSnap.layout.enabledPacks).toEqual(
      expect.arrayContaining([...CORE_DEFAULT_ENABLED_IDS])
    );
    const officialList = (initialSnap.plugins ?? []).filter((p) => p.source === 'official');
    expect(officialList.map((p) => p.id)).toEqual(
      expect.arrayContaining([...ALL_6_OFFICIAL_PLUGIN_IDS])
    );
    for (const pluginId of NEW_OFFICIAL_PLUGIN_IDS) {
      expect(initialSnap.layout.enabledPacks).not.toContain(pluginId);
      expect(officialList.find((p) => p.id === pluginId)?.enabled).toBe(false);
    }

    // 2. Enable ALL 4 official plugins via PATCH /api/plugins/:id and verify clean blank payloads are initialized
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
      const card = pluginManifest.slots.bentoCards[0];
      const seededPath = path.join(spaceDir, 'data', pluginId, card.dataFile);
      const seededContent = JSON.parse(await fs.readFile(seededPath, 'utf-8')) as Record<
        string,
        unknown
      >;
      expect(seededContent.title).toBe(card.title);
      for (const arrayField of ['events', 'items', 'points', 'entries', 'steps']) {
        if (arrayField in seededContent) {
          expect(seededContent[arrayField]).toEqual([]);
        }
      }
    }

    // 3. Verify snapshot has ZERO errors and every enabled pack has exactly 1 valid populated card + quickPrompts projected
    const allEnabledSnap = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as WorkbenchSnapshot;
    expect(allEnabledSnap.warnings).toEqual([]);
    expect(allEnabledSnap.layout.enabledPacks).toEqual(
      expect.arrayContaining([...ALL_6_OFFICIAL_PLUGIN_IDS])
    );

    for (const pluginId of NEW_OFFICIAL_PLUGIN_IDS) {
      const pack = allEnabledSnap.packs.find((p) => p.manifest.id === pluginId);
      expect(pack, `Pack ${pluginId} missing from snapshot`).toBeTruthy();
      expect(pack!.cards).toHaveLength(1);
      expect(pack!.manifest.quickPrompts).toHaveLength(1);
      expect(pack!.manifest.aiWritePrompts).toHaveLength(1);
      expect(pack!.cards[0].error).toBeUndefined();
      expect(pack!.cards[0].data).not.toBeNull();
    }

    // 4. User edits a seeded file, disables & re-enables plugin -> user edits MUST be preserved!
    const customSubPath = path.join(spaceDir, 'data', 'core-subscriptions', 'renewal-calendar.json');
    await fs.writeFile(
      customSubPath,
      JSON.stringify(
        {
          title: '我的自定义订阅',
          events: [
            {
              id: 'custom-1',
              label: '健身房年卡续费',
              targetDate: '2027-02-01',
              cycleDays: 365,
              severity: 'warning'
            }
          ]
        },
        null,
        2
      ),
      'utf-8'
    );
    const disableRes = await fetch(`${baseUrl}/api/plugins/core-subscriptions`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    expect(disableRes.status).toBe(200);

    const reEnableRes = await fetch(`${baseUrl}/api/plugins/core-subscriptions`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });
    expect(reEnableRes.status).toBe(200);
    const preserved = await fs.readFile(customSubPath, 'utf-8');
    expect(preserved).toContain('健身房年卡续费');
  });

  it('auto-seeds defaults when enabling via MCP workbench_manage_layout and exposes quickPrompts + synergy hints in workbench_get_context & workbench_list_catalog', async () => {
    const spaceDir = await makeTempDir('czero-mcp-official-');
    await ensureMinimalSpace(REPO_ROOT, spaceDir);
    const ctx = createMcpStoreContext({ repoRoot: REPO_ROOT, spaceDir });

    try {
      const uninitPlugins = await listAvailablePluginsWithWarnings(REPO_ROOT);
      expect(
        uninitPlugins.plugins
          .filter((p) => p.manifest.category === 'official')
          .every((p) => p.enabled === false)
      ).toBe(true);

      const managed = await manageLayout(ctx, {
        enablePacks: [...NEW_OFFICIAL_PLUGIN_IDS]
      });
      expect(managed.ok).toBe(true);
      const seededFiles = managed.seededFiles as string[];
      expect(seededFiles).toHaveLength(4);

      const catalog = await getCatalogInfo(ctx, { section: 'all' });
      for (const pluginId of NEW_OFFICIAL_PLUGIN_IDS) {
        const packItem = catalog.packs?.find((p) => p.id === pluginId);
        const pluginItem = catalog.plugins?.find((p) => p.id === pluginId);
        expect(packItem, `Catalog pack missing ${pluginId}`).toBeTruthy();
        expect(pluginItem, `Catalog plugin missing ${pluginId}`).toBeTruthy();
        expect(packItem!.quickPrompts).toHaveLength(1);
        expect(pluginItem!.slots.quickPrompts).toHaveLength(1);
        expect(pluginItem!.slots.aiWritePrompts).toHaveLength(1);
        expect(packItem!.connectorRefs.length).toBeGreaterThanOrEqual(1);
      }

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
          'subscriptions-bills-synergy',
          'memo-focus-synergy',
          'reading-digest-kb-synergy',
          'energy-lab-focus-synergy'
        ])
      );

      const sysPrompt = buildJarvisBaseSystemPrompt();
      expect(sysPrompt).toContain('core-subscriptions');
      expect(sysPrompt).toContain('crossPackSynergyHints');
      expect(sysPrompt).toContain('my-space/.vault/');
    } finally {
      ctx.close?.();
    }
  });

  it('elevates urgent subscription renewals to warning severity in buildCrossPackSynergyHints', () => {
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
            id: 'renewal-calendar',
            title: '订阅与到期',
            mold: 'countdown-alert',
            dataFile: 'renewal-calendar.json',
            defaultSize: '2x1',
            homeFeatured: true
          }
        ]
      },
      source: 'official',
      cards: [
        {
          id: 'renewal-calendar',
          title: '订阅与到期',
          mold: 'countdown-alert',
          dataFile: 'renewal-calendar.json',
          defaultSize: '2x1',
          homeFeatured: true,
          data: {
            title: '订阅与到期',
            events: [
              {
                id: 'sub-urgent',
                label: '视频会员续费',
                targetDate: '2027-01-03',
                cycleDays: 90,
                severity: 'urgent'
              }
            ]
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
    expect(subHint?.message).toContain('临近到期');
  });

  it('auto-prunes stale removed plugin/card IDs from existing layout.json on layout update while still rejecting newly supplied unknown IDs', async () => {
    const spaceDir = await makeTempDir('czero-stale-layout-');
    await ensureMinimalSpace(REPO_ROOT, spaceDir);

    // Simulate a user whose layout.json still references previously removed plugins and removed cards
    const layoutPath = path.join(spaceDir, 'layout.json');
    const staleLayout = {
      schemaVersion: '2.0.0',
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: [
        'core-focus',
        'core-inbox',
        'core-context-vault',
        'core-subscriptions'
      ],
      bentoCards: [
        { packId: 'core-focus', cardId: 'today-top3', size: '2x1', order: 0, hidden: false },
        { packId: 'core-inbox', cardId: 'quick-inbox', size: '1x1', order: 1, hidden: false },
        { packId: 'core-context-vault', cardId: 'active-mode', size: '2x1', order: 2, hidden: false },
        { packId: 'core-subscriptions', cardId: 'renewal-calendar', size: '2x1', order: 3, hidden: false },
        { packId: 'core-subscriptions', cardId: 'monthly-fixed-budget', size: '1x1', order: 4, hidden: false }
      ],
      packOverrides: {}
    };
    await fs.writeFile(layoutPath, JSON.stringify(staleLayout, null, 2), 'utf-8');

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

    // 1. Resizing a valid card while carrying stale entries from snapshot.layout.bentoCards succeeds & auto-heals
    const resizeRes = await fetch(`${baseUrl}/api/layout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bentoCards: staleLayout.bentoCards.map((c) =>
          c.packId === 'core-subscriptions' && c.cardId === 'renewal-calendar'
            ? { ...c, size: '1x1' }
            : c
        )
      })
    });
    expect(resizeRes.status).toBe(200);
    const resizeBody = (await resizeRes.json()) as {
      ok: boolean;
      layout: { enabledPacks: string[]; bentoCards: Array<{ packId: string; cardId: string; size: string }> };
    };
    expect(resizeBody.ok).toBe(true);
    expect(resizeBody.layout.enabledPacks).toEqual(['core-focus', 'core-inbox', 'core-subscriptions']);
    expect(resizeBody.layout.bentoCards.map((c) => `${c.packId}:${c.cardId}:${c.size}`)).toEqual([
      'core-focus:today-top3:2x1',
      'core-inbox:quick-inbox:1x1',
      'core-subscriptions:renewal-calendar:1x1'
    ]);

    // 2. Explicitly supplying a brand-new nonexistent pack or card still returns 404 with readable error.message
    const badPackRes = await fetch(`${baseUrl}/api/layout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enablePacks: ['non-existent-pack'] })
    });
    expect(badPackRes.status).toBe(404);
    const badPackBody = (await badPackRes.json()) as { error?: { code?: string; message?: string } };
    expect(badPackBody.error?.code).toBe('UNKNOWN_PACK');
    expect(typeof badPackBody.error?.message).toBe('string');

    const badCardRes = await fetch(`${baseUrl}/api/layout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bentoCards: [
          ...resizeBody.layout.bentoCards,
          { packId: 'core-subscriptions', cardId: 'non-existent-card', size: '1x1', order: 9, hidden: false }
        ]
      })
    });
    expect(badCardRes.status).toBe(404);
    const badCardBody = (await badCardRes.json()) as { error?: { code?: string; message?: string } };
    expect(badCardBody.error?.code).toBe('UNKNOWN_CARD');
  });
});
