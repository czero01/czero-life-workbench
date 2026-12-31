import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createCustomPack,
  createMcpStoreContext,
  getCatalogInfo,
  getWorkbenchContext
} from '../core/mcp-server/store.js';
import {
  buildJarvisBaseSystemPrompt,
  buildOnboardingPrompt,
  buildPackCreationPrompt,
  formatModuleDesignSpecForPrompt,
  resolvePluginAiWritePrompts,
  resolvePluginQuickPrompts
} from '../core/prompts/index.js';
import {
  PluginAiWritePromptSchema,
  PluginManifestSchema,
  PluginQuickPromptSchema,
  ensureMinimalSpace,
  packManifestToPluginManifest,
  pluginToPackManifest,
  resolveRepoRoot
} from '../core/schema/index.js';
import { createWorkbenchServer, type WorkbenchServerHandle } from '../core/server/index.js';

const REPO_ROOT = resolveRepoRoot(import.meta.url);

const ALL_8_CORE_PLUGIN_IDS = [
  'core-focus',
  'core-inbox',
  'core-obsidian',
  'core-subscriptions',
  'core-memo',
  'core-reading-digest',
  'core-energy-lab',
  'core-pomodoro'
] as const;

const TECHNICAL_JARGON_IN_QUICK_PROMPTS = [
  'workbench_get_context',
  'workbench_upsert_data',
  'kb_search',
  'connectorIds',
  'operation:',
  'packId'
];

const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];

async function makeTempDir(prefix = 'czero-ai-prompts-'): Promise<string> {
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

describe('All 8 core plugins — AI write prompts & Jarvis quick triggers', () => {
  it('every core plugin manifest defines valid plain-language quickPrompts and structured aiWritePrompts', async () => {
    for (const pluginId of ALL_8_CORE_PLUGIN_IDS) {
      const raw = await fs.readFile(
        path.join(REPO_ROOT, 'plugins', pluginId, 'plugin.json'),
        'utf-8'
      );
      const parsed = PluginManifestSchema.safeParse(JSON.parse(raw));
      expect(
        parsed.success,
        `Manifest invalid for ${pluginId}: ${parsed.success ? '' : parsed.error.message}`
      ).toBe(true);
      if (!parsed.success) continue;

      const manifest = parsed.data;
      expect(manifest.slots.quickPrompts, `${pluginId} quickPrompts`).toHaveLength(1);
      for (const qp of manifest.slots.quickPrompts) {
        expect(PluginQuickPromptSchema.safeParse(qp).success).toBe(true);
        for (const jargon of TECHNICAL_JARGON_IN_QUICK_PROMPTS) {
          expect(
            qp.prompt,
            `${pluginId}/${qp.id} quickPrompt must stay plain Chinese without "${jargon}"`
          ).not.toContain(jargon);
        }
      }

      const aiWritePrompts = manifest.slots.aiWritePrompts ?? [];
      expect(aiWritePrompts, `${pluginId} aiWritePrompts`).toHaveLength(1);
      for (const wp of aiWritePrompts) {
        expect(PluginAiWritePromptSchema.safeParse(wp).success).toBe(true);
        expect(wp.prompt.length).toBeGreaterThan(80);
        // Single unified prompt must explicitly handle both single-item and multi-item inputs
        expect(wp.prompt).toMatch(/单条|1 条|单篇|1 篇|单次|1 轮/);
        expect(wp.prompt).toMatch(/多条|批量|多篇|多次|多轮/);
      }

      // Projection into PackManifest & round-trip preserves both quickPrompts and aiWritePrompts
      const projected = pluginToPackManifest(manifest, 'official');
      expect(projected).not.toBeNull();
      expect(projected!.quickPrompts).toEqual(manifest.slots.quickPrompts);
      expect(projected!.aiWritePrompts).toEqual(aiWritePrompts);

      const roundTripped = packManifestToPluginManifest(projected!);
      expect(roundTripped.slots.quickPrompts).toEqual(manifest.slots.quickPrompts);
      expect(roundTripped.slots.aiWritePrompts).toEqual(aiWritePrompts);
    }
  });

  it('rejects duplicate aiWritePrompts IDs in PluginManifestSchema', () => {
    const res = PluginManifestSchema.safeParse({
      id: 'hobby-dup-ai-write',
      name: '测试重复写入提示词',
      description: '验证 aiWritePrompts ID 去重校验',
      slots: {
        bentoCards: [
          {
            id: 'note-1',
            title: '随手记',
            mold: 'markdown-note',
            dataFile: 'note-1.md'
          }
        ],
        aiWritePrompts: [
          { id: 'same-write', label: '写入一', prompt: '写入内容一' },
          { id: 'same-write', label: '写入二', prompt: '写入内容二' }
        ]
      }
    });
    expect(res.success).toBe(false);
  });
});

describe('MCP custom pack creation & default fallback prompt synthesis', () => {
  it('persists slots.aiWritePrompts and slots.quickPrompts via workbench_create_custom_pack and exposes them in context & catalog', async () => {
    const spaceDir = await makeTempDir('czero-mcp-prompts-');
    await ensureMinimalSpace(REPO_ROOT, spaceDir);
    const ctx = createMcpStoreContext({ repoRoot: REPO_ROOT, spaceDir });

    try {
      const created = await createCustomPack(ctx, {
        id: 'hobby-coffee-log',
        name: '手冲咖啡志',
        icon: 'coffee',
        accentToken: 'amber',
        description: '记录每天喝的豆子风味、研磨刻度与萃取手记。',
        slots: {
          quickPrompts: [
            {
              id: 'log-brew',
              label: '记一杯刚冲的手冲',
              description: '口述豆名、研磨度与风味自动保存',
              prompt: '帮我记一杯刚刚冲的手冲咖啡，我告诉你豆子名称、粉水比和喝起来的感受。'
            }
          ],
          aiWritePrompts: [
            {
              id: 'write-coffee-bean',
              label: '快速录入新豆子',
              badge: '快速写入',
              description: '复制给外部 AI Agent 写入在喝豆单',
              prompt:
                '请调用 workbench_upsert_data({ packId: "hobby-coffee-log", cardId: "bean-shelf", operation: "append", payload: { items: [...] } }) 写入我发给你的咖啡豆信息。'
            }
          ]
        },
        cards: [
          {
            id: 'bean-shelf',
            title: '在喝豆单',
            mold: 'gallery-shelf',
            defaultSize: '2x1',
            homeFeatured: true,
            initialData: {
              title: '在喝豆单',
              columns: 2,
              items: []
            }
          }
        ]
      });

      expect(created.ok).toBe(true);

      const context = await getWorkbenchContext(ctx, {
        includeCards: false,
        packIds: ['hobby-coffee-log']
      });
      const packs = context.enabledPacks as Array<{
        id: string;
        quickPrompts: Array<{ id: string }>;
        aiWritePrompts: Array<{ id: string }>;
      }>;
      const plugins = context.enabledPlugins as Array<{
        id: string;
        quickPrompts: Array<{ id: string }>;
        aiWritePrompts: Array<{ id: string }>;
      }>;
      const customPack = packs.find((p) => p.id === 'hobby-coffee-log');
      const customPlugin = plugins.find((p) => p.id === 'hobby-coffee-log');
      expect(customPack?.quickPrompts.map((q) => q.id)).toEqual(['log-brew']);
      expect(customPack?.aiWritePrompts.map((w) => w.id)).toEqual(['write-coffee-bean']);
      expect(customPlugin?.quickPrompts.map((q) => q.id)).toEqual(['log-brew']);
      expect(customPlugin?.aiWritePrompts.map((w) => w.id)).toEqual(['write-coffee-bean']);

      const catalog = await getCatalogInfo(ctx, { section: 'all' });
      const catalogPlugin = catalog.plugins?.find((p) => p.id === 'hobby-coffee-log');
      expect(catalogPlugin?.slots.quickPrompts).toHaveLength(1);
      expect(catalogPlugin?.slots.aiWritePrompts).toHaveLength(1);
    } finally {
      ctx.close?.();
    }
  });

  it('auto-synthesizes default aiWritePrompts and quickPrompts for custom plugins that omit them', () => {
    const manifest = PluginManifestSchema.parse({
      id: 'hobby-plant-care',
      name: '阳台绿植志',
      description: '记录浇水周期与植物生长笔记',
      slots: {
        bentoCards: [
          {
            id: 'water-cycle',
            title: '浇水周期',
            mold: 'countdown-alert',
            dataFile: 'water-cycle.json',
            defaultSize: '1x1',
            homeFeatured: true
          }
        ]
      }
    });
    const packManifest = pluginToPackManifest(manifest, 'registered')!;
    const pack = {
      manifest: packManifest,
      source: 'custom' as const,
      cards: packManifest.cards.map((c) => ({ ...c, data: null }))
    };

    const quickPrompts = resolvePluginQuickPrompts({ pack });
    const aiWritePrompts = resolvePluginAiWritePrompts({ pack });

    expect(quickPrompts).toHaveLength(1);
    expect(quickPrompts[0].prompt).toContain('阳台绿植志');
    expect(aiWritePrompts).toHaveLength(1);
    expect(aiWritePrompts[0].prompt).toContain('workbench_upsert_data');
    expect(aiWritePrompts[0].prompt).toContain('packId: "hobby-plant-care"');
    expect(aiWritePrompts[0].prompt).toContain('cardId: "water-cycle"');
    expect(aiWritePrompts[0].prompt).toContain('countdown-alert');
    expect(aiWritePrompts[0].prompt).toMatch(/1 条|单条/);
    expect(aiWritePrompts[0].prompt).toMatch(/多条|批量/);
  });
});

describe('Plugin SDK & Authoring Prompt consistency for unified Jarvis trigger foundation', () => {
  it('serves /api/plugin-sdk/czero-jarvis.{js,umd.js} and advertises jarvisBridge in manifest & capabilities', async () => {
    const spaceDir = await makeTempDir('czero-jarvis-sdk-');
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

    const manifestRes = await fetch(`${baseUrl}/api/plugin-sdk/manifest.json`);
    expect(manifestRes.status).toBe(200);
    const manifestJson = (await manifestRes.json()) as {
      ok: boolean;
      jarvisBridge: {
        protocol: string;
        action: string;
        deepLinkHash: string;
      };
      assets: {
        jarvisEsm: { url: string; available: boolean };
        jarvisUmd: { url: string; globalName: string; available: boolean };
      };
    };
    expect(manifestJson.ok).toBe(true);
    expect(manifestJson.jarvisBridge.protocol).toBe('czero-plugin-bridge-v1');
    expect(manifestJson.jarvisBridge.action).toBe('jarvis.trigger');
    expect(manifestJson.jarvisBridge.deepLinkHash).toBe('#jarvis');
    expect(manifestJson.assets.jarvisEsm.url).toBe('/api/plugin-sdk/czero-jarvis.js');
    expect(manifestJson.assets.jarvisUmd.globalName).toBe('CZeroJarvis');

    if (manifestJson.assets.jarvisEsm.available) {
      const esmRes = await fetch(`${baseUrl}/api/plugin-sdk/czero-jarvis.js`);
      expect(esmRes.status).toBe(200);
      const esmCode = await esmRes.text();
      expect(esmCode).toContain('jarvis.trigger');
      expect(esmCode).toContain('czero-plugin-bridge-v1');
    }

    // Verify plugin capabilities endpoint advertises jarvisTriggerBridge & jarvis SDK URLs
    const createRes = await fetch(`${baseUrl}/api/plugins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'hobby-sdk-check',
        name: 'SDK 检查插件',
        description: '验证 capabilities 返回统一贾维斯触发底层字段',
        slots: {
          bentoCards: [
            {
              id: 'log-1',
              title: '记录',
              mold: 'markdown-note',
              dataFile: 'log-1.md',
              homeFeatured: false
            }
          ]
        }
      })
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { ingestToken: string };
    const capRes = await fetch(`${baseUrl}/api/plugins/hobby-sdk-check/capabilities`, {
      headers: { 'X-CZero-Plugin-Token': created.ingestToken }
    });
    expect(capRes.status).toBe(200);
    const caps = (await capRes.json()) as {
      features: Record<string, boolean>;
      sdk: {
        jarvisEsmUrl: string;
        jarvisUmdUrl: string;
        jarvisBridgeAction: string;
        jarvisDeepLinkHash: string;
      };
    };
    expect(caps.features.jarvisTriggerBridge).toBe(true);
    expect(caps.sdk.jarvisEsmUrl).toBe('/api/plugin-sdk/czero-jarvis.js');
    expect(caps.sdk.jarvisUmdUrl).toBe('/api/plugin-sdk/czero-jarvis.umd.js');
    expect(caps.sdk.jarvisBridgeAction).toBe('jarvis.trigger');
    expect(caps.sdk.jarvisDeepLinkHash).toBe('#jarvis');
  });

  it('includes AI write prompt & unified Jarvis trigger guidance across all plugin creation prompts', () => {
    const prompts = [
      buildPackCreationPrompt('做一个读书笔记插件'),
      formatModuleDesignSpecForPrompt(),
      buildOnboardingPrompt('craft-single-module', { hobbyRequest: '手冲咖啡' }).systemPrompt,
      buildOnboardingPrompt('craft-single-module', { hobbyRequest: '手冲咖啡' }).copyPrompt,
      buildOnboardingPrompt('hobby-crafting').copyPrompt,
      buildJarvisBaseSystemPrompt()
    ];

    for (const text of prompts) {
      expect(text).toContain('aiWritePrompts');
      expect(text).toContain('quickPrompts');
    }

    for (const authoringText of [
      buildPackCreationPrompt(),
      formatModuleDesignSpecForPrompt()
    ]) {
      expect(authoringText).toContain('/api/plugin-sdk/czero-jarvis.js');
      expect(authoringText).toContain('jarvis.trigger');
      expect(authoringText).toContain('#jarvis?prompt=');
    }
  });
});
