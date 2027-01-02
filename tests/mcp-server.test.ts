import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createConnectorManager } from '../core/connectors/index.js';
import {
  WORKBENCH_PROMPT_NAMES,
  WORKBENCH_TOOL_NAMES,
  createWorkbenchMcpServer
} from '../core/mcp-server/index.js';
import { parseMarkdownNoteFile, resolveRepoRoot } from '../core/schema/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

function buildThemeJson(id: string, name: string) {
  return {
    id,
    name,
    description: `${name} theme`,
    stylesheet: 'theme.css',
    dimensions: {
      palette: {
        light: {
          bgCanvas: '#faf8f4',
          bgSurface: '#ffffff',
          bgSurfaceMuted: '#f3efe6',
          textPrimary: '#1a1a18',
          textSecondary: '#4a4a44',
          textMuted: '#7a7a72',
          borderSubtle: '#e5e0d5',
          borderStrong: '#1a1a18',
          accentPrimary: '#d94b1e',
          accentContrast: '#ffffff',
          backdropPattern: 'none',
          packAccents: {
            coral: '#d94b1e',
            sage: '#4e7a5b',
            amber: '#c47b1e',
            indigo: '#3e54ac',
            plum: '#864879',
            teal: '#2a7f7f',
            slate: '#4f5d75'
          }
        },
        dark: {
          bgCanvas: '#161614',
          bgSurface: '#1f1f1c',
          bgSurfaceMuted: '#2a2a26',
          textPrimary: '#f5f2eb',
          textSecondary: '#c7c2b6',
          textMuted: '#8f8a7e',
          borderSubtle: '#32322d',
          borderStrong: '#f5f2eb',
          accentPrimary: '#f06a3e',
          accentContrast: '#161614',
          backdropPattern: 'none',
          packAccents: {
            coral: '#f06a3e',
            sage: '#78a886',
            amber: '#e39d3b',
            indigo: '#7388de',
            plum: '#b578a8',
            teal: '#56aba8',
            slate: '#8a99b3'
          }
        }
      },
      typography: {
        headingFont: 'sans-serif',
        bodyFont: 'sans-serif',
        monoFont: 'monospace',
        headingWeight: '800',
        letterSpacingHeading: '-0.02em'
      },
      surface: {
        cardRadius: '4px',
        borderWidth: '1px',
        borderStyle: 'solid',
        shadowLight: 'none',
        shadowDark: 'none'
      },
      controls: {
        checkboxStyle: 'editorial-square',
        badgeStyle: 'pill-outline',
        dividerStyle: 'hairline'
      },
      motion: {
        hoverTransform: 'translateY(-2px)',
        transitionTiming: '160ms ease',
        checkAnimation: 'crisp-pop'
      }
    }
  };
}

async function createFixtureRepo(): Promise<string> {
  const repoRoot = await makeTempDir('czero-mcp-repo-');
  await fs.writeFile(
    path.join(repoRoot, 'package.json'),
    JSON.stringify({ name: 'czero-life-workbench', version: '1.1.0' })
  );

  // Core focus pack (checklist + markdown)
  await fs.mkdir(path.join(repoRoot, 'packs', 'core-focus', 'defaults'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'packs', 'core-focus', 'manifest.json'),
    JSON.stringify({
      id: 'core-focus',
      name: '今日主焦',
      category: 'core',
      icon: '🎯',
      accentToken: 'coral',
      description: '核心任务聚焦',
      cards: [
        {
          id: 'today-top3',
          title: '今日 Top 3',
          mold: 'checklist-card',
          dataFile: 'today-top3.json',
          defaultSize: '2x1',
          homeFeatured: true
        },
        {
          id: 'focus-rhythm',
          title: '专注随笔',
          mold: 'markdown-note',
          dataFile: 'focus-rhythm.md',
          defaultSize: '1x1',
          homeFeatured: false
        }
      ]
    })
  );
  await fs.writeFile(
    path.join(repoRoot, 'packs', 'core-focus', 'defaults', 'today-top3.json'),
    JSON.stringify({
      title: '今日 Top 3',
      groups: [
        {
          id: 'main',
          label: '关键事项',
          items: [{ id: 'task-1', text: '完成 MCP 集成', checked: false, priority: 'high' }]
        }
      ]
    })
  );
  await fs.writeFile(
    path.join(repoRoot, 'packs', 'core-focus', 'defaults', 'focus-rhythm.md'),
    '---\ntitle: "专注节奏"\ntags: ["聚焦"]\n---\n\n上午深度工作 90 分钟。\n'
  );

  // Fitness pack (metric-trend + heatmap-streak + progress-ring)
  await fs.mkdir(path.join(repoRoot, 'packs', 'pack-fitness', 'defaults'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'packs', 'pack-fitness', 'manifest.json'),
    JSON.stringify({
      id: 'pack-fitness',
      name: '健身减脂活力包',
      category: 'official',
      icon: '💪',
      accentToken: 'sage',
      description: '减脂与训练追踪',
      crossPackLinks: [{ targetPackId: 'pack-chef', relation: '训练日高蛋白食谱联动' }],
      cards: [
        {
          id: 'weight-trend',
          title: '体重变化',
          mold: 'metric-trend',
          dataFile: 'weight-trend.json',
          defaultSize: '2x1',
          homeFeatured: true
        },
        {
          id: 'workout-streak',
          title: '训练打卡',
          mold: 'heatmap-streak',
          dataFile: 'workout-streak.json',
          defaultSize: '1x1',
          homeFeatured: true
        },
        {
          id: 'fat-loss-goal',
          title: '减脂目标',
          mold: 'progress-ring',
          dataFile: 'fat-loss-goal.json',
          defaultSize: '1x1',
          homeFeatured: false
        }
      ]
    })
  );

  // Chef pack (recipe-steps)
  await fs.mkdir(path.join(repoRoot, 'packs', 'pack-chef', 'defaults'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'packs', 'pack-chef', 'manifest.json'),
    JSON.stringify({
      id: 'pack-chef',
      name: '每日私厨与清库存',
      category: 'official',
      icon: '🍳',
      accentToken: 'amber',
      description: '食谱与买菜管理',
      cards: [
        {
          id: 'tonight-recipe',
          title: '今晚食谱',
          mold: 'recipe-steps',
          dataFile: 'tonight-recipe.json',
          defaultSize: '2x2',
          homeFeatured: true
        }
      ]
    })
  );

  // Learning & Pet packs (gallery-shelf + countdown-alert)
  await fs.mkdir(path.join(repoRoot, 'packs', 'pack-learning', 'defaults'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'packs', 'pack-learning', 'manifest.json'),
    JSON.stringify({
      id: 'pack-learning',
      name: '阅读观影与充电',
      category: 'official',
      icon: '📚',
      accentToken: 'indigo',
      description: '书影架与学习',
      cards: [
        {
          id: 'media-shelf',
          title: '书影架',
          mold: 'gallery-shelf',
          dataFile: 'media-shelf.json',
          defaultSize: '2x1',
          homeFeatured: true
        }
      ]
    })
  );

  await fs.mkdir(path.join(repoRoot, 'packs', 'pack-pet', 'defaults'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'packs', 'pack-pet', 'manifest.json'),
    JSON.stringify({
      id: 'pack-pet',
      name: '铲屎官养宠包',
      category: 'official',
      icon: '🐱',
      accentToken: 'plum',
      description: '驱虫疫苗倒计时',
      cards: [
        {
          id: 'pet-countdowns',
          title: '养宠倒计时',
          mold: 'countdown-alert',
          dataFile: 'pet-countdowns.json',
          defaultSize: '1x1',
          homeFeatured: true
        }
      ]
    })
  );

  // Themes
  await fs.mkdir(path.join(repoRoot, 'themes', 'czero-editorial'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'themes', 'czero-editorial', 'theme.json'),
    JSON.stringify(buildThemeJson('czero-editorial', 'C-Zero Editorial'))
  );
  await fs.writeFile(
    path.join(repoRoot, 'themes', 'czero-editorial', 'theme.css'),
    ':root { --cz-test: 1; }\n'
  );

  await fs.mkdir(path.join(repoRoot, 'themes', 'cozy-journal'), {
    recursive: true
  });
  await fs.writeFile(
    path.join(repoRoot, 'themes', 'cozy-journal', 'theme.json'),
    JSON.stringify(buildThemeJson('cozy-journal', 'Cozy Journal'))
  );
  await fs.writeFile(
    path.join(repoRoot, 'themes', 'cozy-journal', 'theme.css'),
    ':root { --cz-test: 2; }\n'
  );

  return repoRoot;
}

async function createConnectedClient(
  repoRoot: string,
  spaceDir: string,
  discoveryOptions?: { homeDir?: string; platform?: NodeJS.Platform }
) {
  const { server } = createWorkbenchMcpServer({ repoRoot, spaceDir, discoveryOptions });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    }
  };
}

function parseToolJson(result: Awaited<ReturnType<Client['callTool']>>) {
  const content = result.content as Array<{ type: string; text?: string }>;
  const text = content[0]?.text ?? '{}';
  return JSON.parse(text) as Record<string, unknown>;
}

describe('core/mcp-server 11-tool & 4-prompt protocol & zero-pollution guarantees', () => {
  it('exposes the exact 11 tools and 4 prompts and reads uninitialized space without mutation', async () => {
    const repoRoot = await createFixtureRepo();
    const spaceDir = await makeTempDir('czero-mcp-space-');
    const fakeHome = await makeTempDir('czero-mcp-home-');
    const conn = await createConnectedClient(repoRoot, spaceDir, {
      homeDir: fakeHome,
      platform: 'darwin'
    });

    try {
      const listed = await conn.client.listTools();
      expect(WORKBENCH_TOOL_NAMES).toHaveLength(11);
      expect(listed.tools.map((t) => t.name)).toEqual([...WORKBENCH_TOOL_NAMES]);

      const readOnlySet = new Set([
        'workbench_get_context',
        'workbench_list_catalog',
        'kb_search',
        'kb_get_doc',
        'connector_status',
        'connector_discover'
      ]);
      for (const tool of listed.tools) {
        expect(tool.annotations).toEqual({
          readOnlyHint: readOnlySet.has(tool.name),
          destructiveHint: false,
          openWorldHint: false
        });
      }

      const listedPrompts = await conn.client.listPrompts();
      expect(WORKBENCH_PROMPT_NAMES).toHaveLength(4);
      expect(listedPrompts.prompts.map((p) => p.name)).toEqual([...WORKBENCH_PROMPT_NAMES]);

      const catalogRes = await conn.client.callTool({
        name: 'workbench_list_catalog',
        arguments: { section: 'all' }
      });
      expect(catalogRes.isError).toBeFalsy();
      const catalog = parseToolJson(catalogRes);
      expect(catalog.molds as unknown[]).toHaveLength(8);
      expect(catalog.moduleDesignSpec).toBeDefined();
      expect((catalog.packs as Array<{ id: string }>).map((p) => p.id)).toContain('core-focus');
      expect((catalog.themes as Array<{ id: string }>).map((t) => t.id)).toEqual(
        expect.arrayContaining(['czero-editorial', 'cozy-journal'])
      );
      expect(Array.isArray(catalog.connectors)).toBe(true);

      const designSpecRes = await conn.client.callTool({
        name: 'workbench_list_catalog',
        arguments: { section: 'design-spec' }
      });
      expect(designSpecRes.isError).toBeFalsy();
      const designSpecPayload = parseToolJson(designSpecRes);
      expect((designSpecPayload.moduleDesignSpec as { version: string }).version).toBe('2.0.0');

      const discoverRes = await conn.client.callTool({
        name: 'connector_discover',
        arguments: {}
      });
      expect(discoverRes.isError).toBeFalsy();
      const discovered = parseToolJson(discoverRes);
      expect(discovered.ok).toBe(true);
      expect(Array.isArray(discovered.externalFeedPresets)).toBe(true);

      const promptRes = await conn.client.getPrompt({
        name: 'full-zero-barrier-setup',
        arguments: { userNickname: '林晨', hobbyRequest: '手冲咖啡' }
      });
      expect(promptRes.messages.length).toBeGreaterThanOrEqual(1);
      const firstText = (promptRes.messages[0].content as { text: string }).text;
      expect(firstText).toContain('林晨');
      expect(firstText).toContain('connector_discover');
      expect(firstText).toContain('workbench_create_custom_pack');

      const ctxRes = await conn.client.callTool({
        name: 'workbench_get_context',
        arguments: {}
      });
      expect(ctxRes.isError).toBeFalsy();
      const ctx = parseToolJson(ctxRes);
      expect(ctx.initialized).toBe(false);
      expect(ctx.profile).toBeNull();
      expect(ctx.enabledPacks).toEqual([]);
      expect((ctx.kbStats as { totalDocuments: number }).totalDocuments).toBe(0);
      expect(ctx.connectorHealthSummary).toBeDefined();

      // Empty KB search must also NOT pollute disk
      const emptySearchRes = await conn.client.callTool({
        name: 'kb_search',
        arguments: { query: '星辰科技' }
      });
      expect(emptySearchRes.isError).toBeFalsy();
      expect((parseToolJson(emptySearchRes).hits as unknown[])).toEqual([]);

      // Uninitialized reads must NEVER write to spaceDir
      expect(await fs.readdir(spaceDir)).toEqual([]);
    } finally {
      await conn.close();
    }
  });

  it('rejects all invalid inputs with structured correctionHint and zero pollution', async () => {
    const repoRoot = await createFixtureRepo();
    const spaceDir = await makeTempDir('czero-mcp-zero-');
    const conn = await createConnectedClient(repoRoot, spaceDir);

    try {
      // 1. Path traversal / unsafe ID
      const badIdRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: '../etc',
          cardId: 'today-top3',
          operation: 'replace',
          payload: {}
        }
      });
      expect(badIdRes.isError).toBe(true);
      const badIdPayload = parseToolJson(badIdRes);
      expect(badIdPayload.code).toBe('VALIDATION_ERROR');
      expect(typeof badIdPayload.correctionHint).toBe('string');

      // 2. Invalid mold payload
      const badChecklistRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'core-focus',
          cardId: 'today-top3',
          operation: 'replace',
          payload: { groups: [] }
        }
      });
      expect(badChecklistRes.isError).toBe(true);
      const badChecklistPayload = parseToolJson(badChecklistRes);
      expect(badChecklistPayload.code).toBe('VALIDATION_ERROR');
      expect(badChecklistPayload.issues).toBeDefined();

      // 3. Unsupported append on progress-ring & recipe-steps
      const appendProgressRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'pack-fitness',
          cardId: 'fat-loss-goal',
          operation: 'append',
          payload: { current: 5 }
        }
      });
      expect(appendProgressRes.isError).toBe(true);
      const appendProgress = parseToolJson(appendProgressRes);
      expect(appendProgress.code).toBe('UNSUPPORTED_OPERATION');
      expect(String(appendProgress.correctionHint)).toContain('replace');

      const appendRecipeRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'pack-chef',
          cardId: 'tonight-recipe',
          operation: 'append',
          payload: { steps: [] }
        }
      });
      expect(appendRecipeRes.isError).toBe(true);
      expect(parseToolJson(appendRecipeRes).code).toBe('UNSUPPORTED_OPERATION');

      // 4. Toggle on non-checklist mold
      const badToggleRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'pack-fitness',
          cardId: 'fat-loss-goal',
          operation: 'toggle',
          payload: { itemId: 'x' }
        }
      });
      expect(badToggleRes.isError).toBe(true);
      expect(parseToolJson(badToggleRes).code).toBe('UNSUPPORTED_OPERATION');

      // 5. Unknown theme in workbench_manage_layout
      const badThemeRes = await conn.client.callTool({
        name: 'workbench_manage_layout',
        arguments: { activeTheme: 'nonexistent-theme' }
      });
      expect(badThemeRes.isError).toBe(true);
      expect(parseToolJson(badThemeRes).code).toBe('UNKNOWN_THEME');

      // 6. Custom pack: colliding ID, .md on non-markdown mold, invalid initialData
      const collisionRes = await conn.client.callTool({
        name: 'workbench_create_custom_pack',
        arguments: {
          id: 'core-focus',
          name: 'Collision',
          icon: '⚠️',
          description: 'Collides with core pack',
          cards: [
            {
              id: 'c1',
              title: 'C1',
              mold: 'markdown-note',
              initialData: { content: 'hi' }
            }
          ]
        }
      });
      expect(collisionRes.isError).toBe(true);
      expect(parseToolJson(collisionRes).code).toBe('PACK_ID_CONFLICT');

      const badMdExtRes = await conn.client.callTool({
        name: 'workbench_create_custom_pack',
        arguments: {
          id: 'hobby-coffee',
          name: 'Coffee',
          icon: '☕',
          description: 'Pour over coffee log',
          cards: [
            {
              id: 'beans',
              title: 'Beans',
              mold: 'gallery-shelf',
              dataFile: 'beans.md',
              initialData: { columns: 2, items: [] }
            }
          ]
        }
      });
      expect(badMdExtRes.isError).toBe(true);
      expect(parseToolJson(badMdExtRes).code).toBe('VALIDATION_ERROR');

      const badInitialDataRes = await conn.client.callTool({
        name: 'workbench_create_custom_pack',
        arguments: {
          id: 'hobby-coffee',
          name: 'Coffee',
          icon: '☕',
          description: 'Pour over coffee log',
          cards: [
            {
              id: 'target',
              title: 'Target',
              mold: 'progress-ring',
              initialData: { label: 'Bad', current: 1, target: -10, unit: '杯' }
            }
          ]
        }
      });
      expect(badInitialDataRes.isError).toBe(true);
      expect(parseToolJson(badInitialDataRes).code).toBe('VALIDATION_ERROR');

      // Zero-pollution guarantee: spaceDir MUST still be completely empty!
      expect(await fs.readdir(spaceDir)).toEqual([]);
    } finally {
      await conn.close();
    }
  });

  it('supports layout management, all upsert operations, markdown round-trip, and custom pack creation', async () => {
    const repoRoot = await createFixtureRepo();
    const spaceDir = await makeTempDir('czero-mcp-valid-');
    const conn = await createConnectedClient(repoRoot, spaceDir);

    try {
      // 1. workbench_manage_layout
      const layoutRes = await conn.client.callTool({
        name: 'workbench_manage_layout',
        arguments: {
          activeTheme: 'cozy-journal',
          colorMode: 'dark',
          enablePacks: ['core-focus', 'pack-fitness', 'pack-chef', 'pack-learning', 'pack-pet'],
          profilePatch: {
            nickname: '小零',
            greeting: '晚上好，小零',
            todayInsight: '先完成 Top 1，再做训练后加餐。',
            crossPackConstraints: {
              dailyCaloriesTarget: 1800,
              dailyProteinGramsTarget: 120,
              hasPets: true,
              petNames: ['年糕']
            }
          }
        }
      });
      expect(layoutRes.isError).toBeFalsy();
      const layoutData = parseToolJson(layoutRes);
      expect((layoutData.layout as { activeTheme: string }).activeTheme).toBe('cozy-journal');
      expect((layoutData.layout as { enabledPacks: string[] }).enabledPacks).toEqual(
        expect.arrayContaining(['core-focus', 'pack-fitness', 'pack-chef'])
      );

      // 2. Append & toggle on checklist-card (starts blank)
      const seedChecklistRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'core-focus',
          cardId: 'today-top3',
          operation: 'append',
          payload: {
            groupId: 'todo',
            items: [{ id: 'task-1', text: '完成首个任务', checked: false, priority: 'high' }]
          }
        }
      });
      expect(seedChecklistRes.isError).toBeFalsy();

      const toggleRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'core-focus',
          cardId: 'today-top3',
          operation: 'toggle',
          payload: { itemId: 'task-1', checked: true }
        }
      });
      expect(toggleRes.isError).toBeFalsy();

      const appendChecklistRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'core-focus',
          cardId: 'today-top3',
          operation: 'append',
          payload: {
            groupId: 'todo',
            items: [{ id: 'task-2', text: '补充单元测试', checked: false, priority: 'normal' }]
          }
        }
      });
      expect(appendChecklistRes.isError).toBeFalsy();

      // 3. Append on markdown-note (.md frontmatter preserved)
      const seedMdRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'core-focus',
          cardId: 'focus-rhythm',
          operation: 'replace',
          payload: {
            title: '专注节奏',
            content: '上午深度工作',
            tags: ['聚焦']
          }
        }
      });
      expect(seedMdRes.isError).toBeFalsy();

      const appendMdRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'core-focus',
          cardId: 'focus-rhythm',
          operation: 'append',
          payload: {
            content: '下午完成了 MCP 协议联调。',
            tags: ['MCP'],
            mood: '高效'
          }
        }
      });
      expect(appendMdRes.isError).toBeFalsy();
      const rawMd = await fs.readFile(
        path.join(spaceDir, 'data', 'core-focus', 'focus-rhythm.md'),
        'utf-8'
      );
      const parsedMd = parseMarkdownNoteFile(rawMd);
      expect(parsedMd.tags).toEqual(['聚焦', 'MCP']);
      expect(parsedMd.mood).toBe('高效');
      expect(parsedMd.content).toContain('上午深度工作');
      expect(parsedMd.content).toContain('下午完成了 MCP 协议联调');

      // 4. Merge on progress-ring & replace on recipe-steps
      const mergeProgressRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'pack-fitness',
          cardId: 'fat-loss-goal',
          operation: 'merge',
          payload: { current: 45, caption: '已完成近半' }
        }
      });
      expect(mergeProgressRes.isError).toBeFalsy();

      const replaceRecipeRes = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'pack-chef',
          cardId: 'tonight-recipe',
          operation: 'replace',
          payload: {
            title: '高蛋白照烧鸡胸',
            prepTimeMinutes: 15,
            calories: 1200,
            ingredients: [{ name: '鸡胸肉', amount: '200g', inStock: true }],
            steps: [{ stepNumber: 1, instruction: '煎至两面金黄' }]
          }
        }
      });
      expect(replaceRecipeRes.isError).toBeFalsy();

      // 5. Append on heatmap-streak, metric-trend, gallery-shelf, countdown-alert
      const appendHeatmap = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'pack-fitness',
          cardId: 'workout-streak',
          operation: 'append',
          payload: {
            currentStreak: 6,
            entries: [{ date: '2026-12-17', count: 1, level: 4, note: '上肢训练' }]
          }
        }
      });
      expect(appendHeatmap.isError).toBeFalsy();

      const appendMetric = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'pack-fitness',
          cardId: 'weight-trend',
          operation: 'append',
          payload: { points: [{ date: '12-17', value: 65.9 }] }
        }
      });
      expect(appendMetric.isError).toBeFalsy();

      const appendGallery = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'pack-learning',
          cardId: 'media-shelf',
          operation: 'append',
          payload: {
            items: [{ id: 'book-1', title: '系统之美', status: '在读', rating: 4.9 }]
          }
        }
      });
      expect(appendGallery.isError).toBeFalsy();

      const appendCountdown = await conn.client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'pack-pet',
          cardId: 'pet-countdowns',
          operation: 'append',
          payload: {
            events: [
              {
                id: 'deworm-1',
                label: '年糕体外驱虫',
                targetDate: '2026-12-28',
                severity: 'warning'
              }
            ]
          }
        }
      });
      expect(appendCountdown.isError).toBeFalsy();

      // 6. Create custom hobby pack
      const customRes = await conn.client.callTool({
        name: 'workbench_create_custom_pack',
        arguments: {
          id: 'hobby-coffee',
          name: '手冲咖啡风味志',
          permissions: ['cards:write:self', 'notifications:send'],
          icon: '☕',
          accentToken: 'amber',
          description: '记录豆单与手冲笔记',
          cards: [
            {
              id: 'bean-shelf',
              title: '豆单货架',
              mold: 'gallery-shelf',
              defaultSize: '2x1',
              homeFeatured: true,
              initialData: {
                columns: 2,
                items: [
                  {
                    id: 'ethiopia-yirgacheffe',
                    title: '耶加雪菲·果丁丁',
                    status: '在喝',
                    rating: 4.8,
                    coverEmoji: '☕'
                  }
                ]
              }
            },
            {
              id: 'brew-notes',
              title: '冲煮笔记',
              mold: 'markdown-note',
              homeFeatured: false,
              initialData: {
                content: '水温 91℃，粉水比 1:15，花果酸甜干净。',
                tags: ['手冲']
              }
            }
          ],
          enableImmediately: true
        }
      });
      expect(customRes.isError).toBeFalsy();
      const customPayload = parseToolJson(customRes);
      expect(customPayload.enabled).toBe(true);
      expect(customPayload.pluginManifest.permissions).toContain('notifications:send');

      // 7. Context query reflects custom pack + cross-pack synergy warning (calories 1200 > 1800 * 0.55)
      const ctxRes = await conn.client.callTool({
        name: 'workbench_get_context',
        arguments: { includeCards: true }
      });
      expect(ctxRes.isError).toBeFalsy();
      const ctx = parseToolJson(ctxRes);
      expect(ctx.initialized).toBe(true);
      const enabledIds = (ctx.enabledPacks as Array<{ id: string }>).map((p) => p.id);
      expect(enabledIds).toContain('hobby-coffee');
      const hints = ctx.crossPackSynergyHints as Array<{ id: string }>;
      expect(hints.some((h) => h.id === 'fitness-chef-calories-warn')).toBe(true);
    } finally {
      await conn.close();
    }
  });

  it('supports connector_discover, non-secret connector_configure with strict secret rejection, aesthetic custom pack auto-Bento, and hydrated MCP prompts', async () => {
    const realRepoRoot = resolveRepoRoot();
    const spaceDir = await makeTempDir('czero-mcp-onboard-');
    const fakeHome = await makeTempDir('czero-mcp-fakehome-');

    // Create isolated Obsidian vault & Codex logs inside fakeHome
    const vaultDir = path.join(fakeHome, 'Documents', 'MyObsidian');
    await fs.mkdir(path.join(vaultDir, '.obsidian'), { recursive: true });
    await fs.writeFile(
      path.join(vaultDir, 'mcp-guide.md'),
      '# MCP 零门槛指南\n\n通过对话式接入本地知识库。\n',
      'utf-8'
    );
    const codexDir = path.join(fakeHome, '.codex', 'sessions');
    await fs.mkdir(codexDir, { recursive: true });
    await fs.writeFile(
      path.join(codexDir, 'rollout-1.jsonl'),
      JSON.stringify({
        type: 'event_msg',
        payload: { type: 'user_message', message: '帮我规划一个胶片摄影暗房模块' }
      }) + '\n',
      'utf-8'
    );

    const conn = await createConnectedClient(realRepoRoot, spaceDir, {
      homeDir: fakeHome,
      platform: 'darwin'
    });

    try {
      // 1. Strict secret rejection on connector_configure with ZERO disk pollution!
      const topSecretsRes = await conn.client.callTool({
        name: 'connector_configure',
        arguments: {
          connectorId: 'email-imap',
          settings: { email: 'user@163.com' },
          secrets: { authCode: 'SUPER-SECRET-1234' }
        }
      });
      expect(topSecretsRes.isError).toBe(true);
      expect(parseToolJson(topSecretsRes).code).toBe('SECRET_FIELD_FORBIDDEN');

      const inlineSecretKeyRes = await conn.client.callTool({
        name: 'connector_configure',
        arguments: {
          connectorId: 'email-imap',
          settings: { email: 'user@163.com', authCode: 'INLINE-AUTH-CODE' }
        }
      });
      expect(inlineSecretKeyRes.isError).toBe(true);
      expect(parseToolJson(inlineSecretKeyRes).code).toBe('SECRET_FIELD_FORBIDDEN');

      const inlineSecretValRes = await conn.client.callTool({
        name: 'connector_configure',
        arguments: {
          connectorId: 'local-docs',
          settings: { directories: ['sk-proj-secretvalue1234567890abcdef'] }
        }
      });
      expect(inlineSecretValRes.isError).toBe(true);
      expect(parseToolJson(inlineSecretValRes).code).toBe('SECRET_FIELD_FORBIDDEN');

      const protectedDirRes = await conn.client.callTool({
        name: 'connector_configure',
        arguments: {
          connectorId: 'local-docs',
          settings: { directories: [path.join(spaceDir, '.secrets')] }
        }
      });
      expect(protectedDirRes.isError).toBe(true);
      expect(parseToolJson(protectedDirRes).code).toBe('SECURITY_ERROR');

      // Zero-pollution check after all rejected calls
      expect(await fs.readdir(spaceDir)).toEqual([]);

      // 2. connector_discover surfaces our fakeHome Obsidian vault + Codex logs + external presets
      const discoverRes = await conn.client.callTool({
        name: 'connector_discover',
        arguments: { includeExternalPresets: true }
      });
      expect(discoverRes.isError).toBeFalsy();
      const discoverData = parseToolJson(discoverRes);
      const vaults = discoverData.obsidianVaults as Array<{ name: string; path: string }>;
      expect(vaults.some((v) => v.name === 'MyObsidian')).toBe(true);
      const agentLogs = discoverData.agentLogSources as Array<{ agentId: string; path: string }>;
      expect(agentLogs.some((a) => a.agentId === 'codex')).toBe(true);

      // 3. Configure local-docs, agent-logs, and industry-radar safely via connector_configure
      const cfgDocsRes = await conn.client.callTool({
        name: 'connector_configure',
        arguments: {
          connectorId: 'local-docs',
          enabled: true,
          intervalMinutes: 30,
          settings: { directories: [vaultDir] },
          testAfterSave: true
        }
      });
      expect(cfgDocsRes.isError).toBeFalsy();
      const cfgDocs = parseToolJson(cfgDocsRes);
      expect(cfgDocs.ok).toBe(true);
      expect((cfgDocs.testResult as { ok: boolean }).ok).toBe(true);

      const cfgLogsRes = await conn.client.callTool({
        name: 'connector_configure',
        arguments: {
          connectorId: 'agent-logs',
          enabled: true,
          settings: { directories: [codexDir], lookbackDays: 0, redactSecrets: true },
          testAfterSave: true
        }
      });
      expect(cfgLogsRes.isError).toBeFalsy();
      expect((parseToolJson(cfgLogsRes).testResult as { ok: boolean }).ok).toBe(true);

      const cfgRadarRes = await conn.client.callTool({
        name: 'connector_configure',
        arguments: {
          connectorId: 'industry-radar',
          enabled: true,
          settings: {
            keywords: ['AI Agent', 'MCP'],
            rssUrls: ['https://www.ruanyifeng.com/blog/atom.xml'],
            matchMode: 'all'
          }
        }
      });
      expect(cfgRadarRes.isError).toBeFalsy();

      // 4. Sync both local-docs and agent-logs & verify searchable via kb_search
      const syncDocs = await conn.client.callTool({
        name: 'connector_sync',
        arguments: { connectorId: 'local-docs', mode: 'incremental' }
      });
      expect(syncDocs.isError).toBeFalsy();
      expect((parseToolJson(syncDocs).stats as { added: number }).added).toBe(1);

      const syncLogs = await conn.client.callTool({
        name: 'connector_sync',
        arguments: { connectorId: 'agent-logs', mode: 'incremental' }
      });
      expect(syncLogs.isError).toBeFalsy();
      expect((parseToolJson(syncLogs).stats as { added: number }).added).toBe(1);

      const kbRes = await conn.client.callTool({
        name: 'kb_search',
        arguments: { query: '胶片摄影 暗房', connectorIds: ['agent-logs'] }
      });
      expect(kbRes.isError).toBeFalsy();
      expect((parseToolJson(kbRes).hits as unknown[]).length).toBeGreaterThanOrEqual(1);

      // 5. workbench_create_custom_pack with aesthetic metadata & automatic balanced Bento placement
      const customPackRes = await conn.client.callTool({
        name: 'workbench_create_custom_pack',
        arguments: {
          id: 'hobby-film-darkroom',
          name: '胶片暗房',
          icon: '🎞️',
          description: '记录胶卷库存、显影配方与冲扫笔记',
          aesthetic: {
            style: 'atelier',
            badgeLabel: '胶片工坊',
            headerSubtitle: '从装卷到暗房显影的慢摄影记录',
            layoutPreset: 'hero-first'
          },
          crossPackLinks: [{ targetPackId: 'pack-finance', relation: '胶卷与冲洗预算联动' }],
          cards: [
            {
              id: 'film-stock',
              title: '胶卷冷柜',
              eyebrow: '存片柜',
              tone: 'accent',
              mold: 'gallery-shelf',
              initialData: {
                columns: 2,
                items: [{ id: 'portra-400', title: 'Kodak Portra 400', status: '库存 3 卷' }]
              }
            },
            {
              id: 'shoot-streak',
              title: '出片节奏',
              eyebrow: '按快门',
              mold: 'heatmap-streak',
              initialData: {
                unitLabel: '张',
                currentStreak: 3,
                entries: [{ date: '2026-03-12', count: 12, level: 3 }]
              }
            },
            {
              id: 'darkroom-notes',
              title: '冲洗笔记',
              mold: 'markdown-note',
              initialData: { content: 'D-76 1+1 20℃ 显影 9 分钟。', tags: ['黑白'] }
            }
          ],
          enableImmediately: true,
          autoPlaceOnBento: true
        }
      });
      expect(customPackRes.isError).toBeFalsy();
      const customPack = parseToolJson(customPackRes);
      expect(customPack.autoPlaced).toBe(true);
      const placed = customPack.placedBentoCards as Array<{
        packId: string;
        cardId: string;
        size: string;
      }>;
      expect(placed.length).toBe(2);
      expect(placed[0]).toMatchObject({ packId: 'hobby-film-darkroom', cardId: 'film-stock', size: '2x1' });
      expect(placed[1]).toMatchObject({ packId: 'hobby-film-darkroom', cardId: 'shoot-streak', size: '1x1' });
      const manifest = customPack.manifest as {
        aesthetic: { style: string; badgeLabel: string };
        cards: Array<{ eyebrow?: string }>;
      };
      expect(manifest.aesthetic.style).toBe('atelier');
      expect(manifest.aesthetic.badgeLabel).toBe('胶片工坊');
      expect(manifest.cards[0].eyebrow).toBe('存片柜');

      // 6. Hydrated MCP prompts reflect discovered vault & new custom context
      const kbPrompt = await conn.client.getPrompt({
        name: 'knowledge-onboarding',
        arguments: { targetAgentName: 'Antigravity', focusSources: 'obsidian,agent-logs' }
      });
      const kbPromptText = (kbPrompt.messages[0].content as { text: string }).text;
      expect(kbPromptText).toContain('MyObsidian');
      expect(kbPromptText).toContain('Antigravity');
      expect(kbPromptText).toContain('obsidian、agent-logs');

      const singlePrompt = await conn.client.getPrompt({
        name: 'craft-single-module',
        arguments: { hobbyRequest: '黑胶唱片收藏' }
      });
      expect((singlePrompt.messages[0].content as { text: string }).text).toContain('黑胶唱片收藏');
    } finally {
      await conn.close();
    }
  });

  it('communicates cleanly over real StdioClientTransport across all 11 tools and 4 native prompts', async () => {
    const realRepoRoot = resolveRepoRoot();
    const spaceDir = await makeTempDir('czero-mcp-stdio-');
    const docsDir = await makeTempDir('czero-mcp-docs-');

    // Prepare a real local-docs folder & pre-configure local-docs + secret on email-imap
    await fs.writeFile(
      path.join(docsDir, 'xingchen-contract.md'),
      '# 星辰科技合作合同要点\n\n项目总报价 ¥48,000，分两期支付，交付周期 4 周，包含中文 FTS5 毫秒级检索。\n',
      'utf-8'
    );
    const manager = createConnectorManager(spaceDir, realRepoRoot);
    await manager.saveConnectorConfig('local-docs', {
      enabled: true,
      intervalMinutes: 60,
      settings: { directories: [docsDir] }
    });
    await manager.saveConnectorConfig('email-imap', {
      enabled: false,
      settings: { preset: '163', email: 'demo@163.com' },
      secrets: { password: 'SUPER-SECRET-IMAP-AUTH-CODE-9876' }
    });

    const tsxBin = path.resolve('node_modules/.bin/tsx');
    const entryFile = path.resolve('core/mcp-server/index.ts');

    const transport = new StdioClientTransport({
      command: tsxBin,
      args: [entryFile, '--space-dir', spaceDir, '--repo-root', realRepoRoot],
      stderr: 'pipe'
    });
    const client = new Client({ name: 'stdio-test-client', version: '2.0.0' });

    try {
      await client.connect(transport);
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name)).toEqual([...WORKBENCH_TOOL_NAMES]);
      const prompts = await client.listPrompts();
      expect(prompts.prompts.map((p) => p.name)).toEqual([...WORKBENCH_PROMPT_NAMES]);

      // 1. workbench_list_catalog({ section: 'connectors' })
      const connCatalogRes = await client.callTool({
        name: 'workbench_list_catalog',
        arguments: { section: 'connectors' }
      });
      expect(connCatalogRes.isError).toBeFalsy();
      const connCatalog = parseToolJson(connCatalogRes);
      const connectorIds = (connCatalog.connectors as Array<{ id: string }>).map((c) => c.id);
      expect(connectorIds).toEqual(
        expect.arrayContaining(['email-imap', 'local-docs', 'agent-logs', 'industry-radar', 'calendar-bills'])
      );
      expect(JSON.stringify(connCatalog)).not.toContain('SUPER-SECRET-IMAP-AUTH-CODE-9876');

      // 2. connector_status masks secrets (NEVER plaintext!)
      const statusRes = await client.callTool({
        name: 'connector_status',
        arguments: { connectorId: 'email-imap' }
      });
      expect(statusRes.isError).toBeFalsy();
      const statusRawText = JSON.stringify(statusRes);
      expect(statusRawText).not.toContain('SUPER-SECRET-IMAP-AUTH-CODE-9876');
      const statusPayload = parseToolJson(statusRes);
      const imapConnector = statusPayload.connector as {
        secrets: { hasSecret: boolean; maskedPreview: string };
      };
      expect(imapConnector.secrets.hasSecret).toBe(true);
      expect(imapConnector.secrets.maskedPreview).toContain('••••');

      // 3. connector_sync ingests local-docs into SQLite FTS5 KB
      const syncRes = await client.callTool({
        name: 'connector_sync',
        arguments: { connectorId: 'local-docs', mode: 'incremental' }
      });
      expect(syncRes.isError).toBeFalsy();
      const syncPayload = parseToolJson(syncRes);
      expect(syncPayload.ok).toBe(true);
      expect((syncPayload.stats as { added: number }).added).toBe(1);

      // 4. kb_search finds synced Chinese document
      const searchRes = await client.callTool({
        name: 'kb_search',
        arguments: {
          query: '星辰科技 报价',
          connectorIds: ['local-docs'],
          limit: 5
        }
      });
      expect(searchRes.isError).toBeFalsy();
      const searchPayload = parseToolJson(searchRes);
      const hits = searchPayload.hits as Array<{ docId: string; title: string; snippet: string }>;
      expect(hits.length).toBeGreaterThanOrEqual(1);
      expect(hits[0].snippet).toContain('<mark>');

      // 5. kb_get_doc defaults to chunk-scoped reading when chunkRange is passed, and returns full content when requested
      const docRes = await client.callTool({
        name: 'kb_get_doc',
        arguments: {
          docId: hits[0].docId,
          chunkRange: [0, 0]
        }
      });
      expect(docRes.isError).toBeFalsy();
      const docPayload = parseToolJson(docRes);
      expect((docPayload.document as { id: string }).id).toBe(hits[0].docId);
      expect(docPayload.content).toBe('');
      const chunks = docPayload.chunks as Array<{ rawText?: string }>;
      expect(chunks.length).toBe(1);
      expect(String(chunks[0]?.rawText)).toContain('48,000');

      const fullDocRes = await client.callTool({
        name: 'kb_get_doc',
        arguments: {
          docId: hits[0].docId,
          chunkRange: [0, 0],
          includeContent: true
        }
      });
      expect(fullDocRes.isError).toBeFalsy();
      const fullDocPayload = parseToolJson(fullDocRes);
      expect(String(fullDocPayload.content)).toContain('48,000');

      // 6. workbench_get_context reflects live kbStats & connectorHealthSummary
      const ctxRes = await client.callTool({
        name: 'workbench_get_context',
        arguments: {}
      });
      expect(ctxRes.isError).toBeFalsy();
      const ctxPayload = parseToolJson(ctxRes);
      expect((ctxPayload.kbStats as { totalDocuments: number }).totalDocuments).toBe(1);
      expect(
        (ctxPayload.connectorHealthSummary as { configuredCount: number }).configuredCount
      ).toBeGreaterThanOrEqual(2);

      // 7. Structured errors on unknown connector / docId
      const missingDocRes = await client.callTool({
        name: 'kb_get_doc',
        arguments: { docId: 'nonexistent-doc-123' }
      });
      expect(missingDocRes.isError).toBe(true);
      expect(parseToolJson(missingDocRes).code).toBe('DOC_NOT_FOUND');

      const missingConnRes = await client.callTool({
        name: 'connector_sync',
        arguments: { connectorId: 'no-such-connector' }
      });
      expect(missingConnRes.isError).toBe(true);
      expect(parseToolJson(missingConnRes).code).toBe('UNKNOWN_CONNECTOR');

      // 8. Unified Plugin v2 via MCP: create external-capable plugin + inspect section="plugins"
      const createPluginViaMcp = await client.callTool({
        name: 'workbench_create_custom_pack',
        arguments: {
          id: 'studio-radar',
          name: '内容选题雷达',
          icon: 'cinema',
          accentToken: 'coral',
          description: '通过统一插件规范接入选题后台与摘要卡片',
          connectorRefs: ['local-docs'],
          slots: {
            nav: 'primary',
            navLabel: '选题雷达',
            workspace: {
              kind: 'remote-url',
              url: 'http://127.0.0.1:5999',
              healthUrl: '/health'
            },
            settingsSchema: [
              {
                key: 'refreshMinutes',
                label: '刷新间隔',
                type: 'number',
                defaultValue: 30
              }
            ]
          },
          cards: [
            {
              id: 'hot-topics',
              title: '本周高潜选题',
              mold: 'checklist-card',
              homeFeatured: true
            }
          ]
        }
      });
      expect(createPluginViaMcp.isError).toBeFalsy();
      const createdPluginOut = parseToolJson(createPluginViaMcp);
      expect(createdPluginOut.pluginId).toBe('studio-radar');
      expect(createdPluginOut.manifestPath).toBe(path.join('plugins', 'studio-radar', 'plugin.json'));

      const pluginsCatalogRes = await client.callTool({
        name: 'workbench_list_catalog',
        arguments: { section: 'plugins' }
      });
      expect(pluginsCatalogRes.isError).toBeFalsy();
      const pluginsCatalog = parseToolJson(pluginsCatalogRes).plugins as Array<{
        id: string;
        schemaVersion: string;
        category: string;
        slots: { nav: string; workspaceKind: string; externalUrl?: string };
      }>;
      const radarEntry = pluginsCatalog.find((p) => p.id === 'studio-radar');
      expect(radarEntry).toMatchObject({
        id: 'studio-radar',
        schemaVersion: '2.0.0',
        category: 'plugin',
        slots: {
          nav: 'primary',
          workspaceKind: 'remote-url',
          externalUrl: 'http://127.0.0.1:5999'
        }
      });

      // Default workbench_get_context({}) directly returns full card payloads & enabledPlugins
      const defaultCtxRes = await client.callTool({
        name: 'workbench_get_context',
        arguments: {}
      });
      expect(defaultCtxRes.isError).toBeFalsy();
      const defaultCtx = parseToolJson(defaultCtxRes);
      const enabledPlugins = defaultCtx.enabledPlugins as Array<{
        id: string;
        workspace: { kind: string; url?: string };
        cards: Array<{ id: string; data?: unknown }>;
      }>;
      const radarPluginCtx = enabledPlugins.find((p) => p.id === 'studio-radar');
      expect(radarPluginCtx).toBeDefined();
      expect(radarPluginCtx?.workspace).toMatchObject({
        kind: 'remote-url',
        url: 'http://127.0.0.1:5999'
      });
      expect(radarPluginCtx?.cards[0]?.data).toBeDefined();
    } finally {
      await client.close();
    }
  });
});
