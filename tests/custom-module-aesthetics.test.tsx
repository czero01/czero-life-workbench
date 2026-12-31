// @vitest-environment jsdom
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MoldRenderer,
  getRecipeStepsProfile,
  type MoldMutationHandler
} from '../core/molds/index.js';
import {
  CARD_TONES,
  CardDefinitionSchema,
  LayoutSchema,
  MOLD_AESTHETIC_DEFAULTS,
  MOLD_IDS,
  PACK_AESTHETIC_STYLES,
  PACK_LAYOUT_PRESETS,
  PackManifestSchema,
  SpaceOperationError,
  applyLayoutUpdate,
  buildEmptyMoldPayload,
  createCustomPackInSpace,
  inferCustomPackAccent,
  listCatalog,
  normalizeCustomPackManifest,
  planCustomPackBentoPlacements,
  resolveRepoRoot
} from '../core/schema/index.js';
import type { ResolvedCard, ResolvedPack } from '../core/schema/workbench.js';
import { BentoGrid } from '../core/web/src/components/BentoGrid.js';
import {
  CONNECTOR_ENTRY_SPECS,
  detectConfiguredSubEntry
} from '../core/web/src/components/connectorEntries.js';
import { ConnectorWizardModal } from '../core/web/src/components/ConnectorWizardModal.js';
import { DeepCabinDrawer } from '../core/web/src/components/DeepCabinDrawer.js';
import { SourceIcon } from '../core/web/src/components/SourceIcon.js';
import type { ConnectorSummary } from '../core/web/src/types/v2.js';
import { CONNECTOR_LABELS, getConnectorLabel } from '../core/web/src/utils/safeHighlight.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  cleanup();
  document.documentElement.removeAttribute('data-color-mode');
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('Custom module aesthetic schema & normalization', () => {
  it('validates optional aesthetic, eyebrow, tone, and subtitle fields while keeping legacy manifests backward-compatible', () => {
    const legacy = PackManifestSchema.parse({
      id: 'hobby-legacy',
      name: '旧版自定义模块',
      category: 'custom',
      icon: '📌',
      accentToken: 'teal',
      description: '不含任何 aesthetic 字段的旧版 manifest',
      cards: [
        {
          id: 'main-note',
          title: '主笔记',
          mold: 'markdown-note',
          dataFile: 'main-note.md'
        }
      ]
    });
    expect(legacy.aesthetic).toBeUndefined();
    expect(legacy.cards[0].eyebrow).toBeUndefined();
    expect(legacy.cards[0].tone).toBeUndefined();

    const rich = PackManifestSchema.parse({
      id: 'hobby-cycling',
      name: '公路车骑行志',
      category: 'custom',
      icon: '🚴',
      accentToken: 'teal',
      description: '记录每周骑行里程、装备检查与车辆保养周期',
      aesthetic: {
        style: 'ledger',
        headerSubtitle: '每周稳定堆量与科学恢复',
        badgeLabel: '耐力实验',
        layoutPreset: 'hero-first'
      },
      cards: [
        {
          id: 'ride-distance',
          title: '周骑行里程',
          subtitle: '目标每周 120 km',
          eyebrow: '周度里程',
          tone: 'elevated',
          mold: 'metric-trend',
          dataFile: 'ride-distance.json',
          defaultSize: '2x1',
          homeFeatured: true
        }
      ]
    });
    expect(rich.aesthetic?.style).toBe('ledger');
    expect(rich.aesthetic?.layoutPreset).toBe('hero-first');
    expect(rich.cards[0].eyebrow).toBe('周度里程');
    expect(rich.cards[0].tone).toBe('elevated');

    // CardDefinitionSchema alias matches PackCardDefSchema
    expect(
      CardDefinitionSchema.safeParse({
        id: 'c1',
        title: '测试卡',
        eyebrow: '标签',
        tone: 'accent',
        mold: 'checklist-card',
        dataFile: 'c1.json'
      }).success
    ).toBe(true);

    // Rejects invalid aesthetic enum values
    expect(
      PackManifestSchema.safeParse({
        ...rich,
        aesthetic: { style: 'neon-cyber' }
      }).success
    ).toBe(false);
    expect(
      CardDefinitionSchema.safeParse({
        id: 'c1',
        title: '测试卡',
        tone: 'rainbow',
        mold: 'checklist-card',
        dataFile: 'c1.json'
      }).success
    ).toBe(false);

    expect(PACK_AESTHETIC_STYLES).toEqual([
      'editorial',
      'atelier',
      'minimal',
      'ledger',
      'studio'
    ]);
    expect(PACK_LAYOUT_PRESETS).toEqual(['balanced', 'hero-first', 'compact-grid']);
    expect(CARD_TONES).toEqual(['subtle', 'accent', 'elevated']);
  });

  it('harmonizes minimal custom pack input via createCustomPackInSpace with balanced Bento sizing, deduplicated auto-placement, and empty initialData fallback', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = await makeTempDir('czero-custom-aesthetic-');

    const result = await createCustomPackInSpace(repoRoot, spaceDir, {
      id: 'hobby-espresso-lab',
      name: '意式浓缩实验室',
      icon: '☕',
      description: '追踪每日浓缩萃取参数、豆单与磨豆机保养',
      cards: [
        {
          id: 'brew-recipe',
          title: '今日浓缩配方',
          mold: 'recipe-steps'
        },
        {
          id: 'bean-roster',
          title: '意式豆单墙',
          mold: 'gallery-shelf'
        },
        {
          id: 'grinder-care',
          title: '刀盘清理倒计时',
          mold: 'countdown-alert'
        }
      ]
    });

    expect(result.ok).toBe(true);
    expect(result.enabled).toBe(true);
    expect(result.autoPlaced).toBe(true);

    // Semantic accent fallback (coffee -> amber) & inferred style (recipe/gallery -> atelier)
    expect(result.manifest.accentToken).toBe('amber');
    expect(result.manifest.aesthetic).toEqual({
      style: 'atelier',
      badgeLabel: '定制模块',
      layoutPreset: 'balanced'
    });

    // Balanced 3-column Bento rhythm: 2 featured cards (2x1 hero + 1x1 companion = exact 3 cols!), 3rd card in cabin
    expect(result.manifest.cards[0]).toMatchObject({
      id: 'brew-recipe',
      defaultSize: '2x1',
      homeFeatured: true,
      eyebrow: MOLD_AESTHETIC_DEFAULTS['recipe-steps'].eyebrow,
      tone: 'accent'
    });
    expect(result.manifest.cards[1]).toMatchObject({
      id: 'bean-roster',
      defaultSize: '1x1',
      homeFeatured: true,
      eyebrow: MOLD_AESTHETIC_DEFAULTS['gallery-shelf'].eyebrow,
      tone: 'subtle'
    });
    expect(result.manifest.cards[2]).toMatchObject({
      id: 'grinder-care',
      defaultSize: '1x1',
      homeFeatured: false,
      eyebrow: MOLD_AESTHETIC_DEFAULTS['countdown-alert'].eyebrow,
      tone: 'subtle'
    });

    // Placed cleanly into layout.bentoCards with zero duplicates
    expect(result.placedBentoCards).toHaveLength(2);
    expect(result.placedBentoCards.map((c) => `${c.cardId}:${c.size}`)).toEqual([
      'brew-recipe:2x1',
      'bean-roster:1x1'
    ]);
    const layoutPacks = result.layout?.enabledPacks ?? [];
    expect(layoutPacks).toContain('hobby-espresso-lab');

    // Re-running creation with the same pack & cards must NEVER duplicate bentoCards entries
    const secondRun = await createCustomPackInSpace(repoRoot, spaceDir, {
      id: 'hobby-espresso-lab',
      name: '意式浓缩实验室',
      icon: '☕',
      description: '追踪每日浓缩萃取参数、豆单与磨豆机保养',
      cards: [
        { id: 'brew-recipe', title: '今日浓缩配方', mold: 'recipe-steps' },
        { id: 'bean-roster', title: '意式豆单墙', mold: 'gallery-shelf' }
      ]
    });
    expect(secondRun.placedBentoCards).toEqual([]);
    const espressoPlacements = (secondRun.layout?.bentoCards ?? []).filter(
      (c) => c.packId === 'hobby-espresso-lab'
    );
    expect(espressoPlacements).toHaveLength(2);

    // listCatalog surfaces aesthetic + eyebrow + tone metadata
    const catalog = await listCatalog(repoRoot, spaceDir, 'packs');
    const found = catalog.packs?.find((p) => p.id === 'hobby-espresso-lab');
    expect(found?.aesthetic?.style).toBe('atelier');
    expect(found?.cards[0].eyebrow).toBe('步骤指南');
    expect(found?.cards[0].tone).toBe('accent');
  });

  it('respects explicit card sizes, compact-grid preset, autoPlaceOnBento=false, and zero-pollution validation', async () => {
    const repoRoot = resolveRepoRoot();
    const badSpaceDir = await makeTempDir('czero-custom-zero-');

    // Invalid initialData must reject before writing anything
    await expect(
      createCustomPackInSpace(repoRoot, badSpaceDir, {
        id: 'hobby-bad',
        name: '异常模块',
        icon: '🧪',
        description: '验证零污染',
        cards: [
          {
            id: 'bad-ring',
            title: '错误目标',
            mold: 'progress-ring',
            initialData: { label: '坏数据', current: 1, target: -5, unit: '次' }
          }
        ]
      })
    ).rejects.toThrow(SpaceOperationError);
    expect(await fs.readdir(badSpaceDir)).toEqual([]);

    // autoPlaceOnBento: false enables pack without adding cards to bentoCards
    const spaceDir = await makeTempDir('czero-custom-noplace-');
    const noPlace = await createCustomPackInSpace(repoRoot, spaceDir, {
      id: 'hobby-podcast',
      name: '播客制作桌',
      icon: '🎙️',
      description: '播客选题、剪辑清单与发布日历',
      aesthetic: { style: 'minimal', layoutPreset: 'compact-grid' },
      autoPlaceOnBento: false,
      cards: [
        { id: 'episodes', title: '选题清单', mold: 'checklist-card', defaultSize: '2x1' },
        { id: 'notes', title: '嘉宾提纲', mold: 'markdown-note' }
      ]
    });
    expect(noPlace.enabled).toBe(true);
    expect(noPlace.autoPlaced).toBe(false);
    expect(noPlace.placedBentoCards).toEqual([]);
    expect(noPlace.layout?.enabledPacks).toContain('hobby-podcast');
    expect(noPlace.layout?.bentoCards.some((c) => c.packId === 'hobby-podcast')).toBe(false);
    // Explicit size preserved, minimal tone stays subtle
    expect(noPlace.manifest.cards[0].defaultSize).toBe('2x1');
    expect(noPlace.manifest.cards[0].tone).toBe('subtle');

    // compact-grid preset auto-features up to 3 cards as 1x1 (exact 3-col row)
    const compactManifest = normalizeCustomPackManifest(
      PackManifestSchema.parse({
        id: 'hobby-compact',
        name: '极简三格',
        category: 'custom',
        icon: '◽',
        accentToken: inferCustomPackAccent('hobby-compact', '极简三格'),
        description: '三格紧凑布局',
        aesthetic: { layoutPreset: 'compact-grid' },
        cards: [
          { id: 'a', title: 'A', mold: 'checklist-card', dataFile: 'a.json' },
          { id: 'b', title: 'B', mold: 'progress-ring', dataFile: 'b.json' },
          { id: 'c', title: 'C', mold: 'countdown-alert', dataFile: 'c.json' }
        ]
      })
    );
    expect(compactManifest.cards.map((c) => `${c.defaultSize}:${c.homeFeatured}`)).toEqual([
      '1x1:true',
      '1x1:true',
      '1x1:true'
    ]);

    // Stale card pruning in planCustomPackBentoPlacements
    const planned = planCustomPackBentoPlacements(
      [
        { packId: 'hobby-compact', cardId: 'removed-card', size: '1x1', order: 0, hidden: false },
        { packId: 'core-focus', cardId: 'today-top3', size: '2x1', order: 1, hidden: false }
      ],
      compactManifest
    );
    expect(planned.nextBentoCards.some((c) => c.cardId === 'removed-card')).toBe(false);
    expect(planned.addedPlacements).toHaveLength(3);
  });

  it('merges profilePatch.agentPreferences cleanly through applyLayoutUpdate', async () => {
    const repoRoot = resolveRepoRoot();
    const spaceDir = await makeTempDir('czero-agent-prefs-');

    const step1 = await applyLayoutUpdate(repoRoot, spaceDir, {
      enablePacks: ['core-focus'],
      profilePatch: {
        agentPreferences: {
          defaultAdapter: 'codex',
          defaultModels: { codex: 'gpt-5.3-codex', claude: 'claude-sonnet-4-5' },
          linkedAgents: ['codex', 'antigravity', 'codex']
        }
      }
    });
    expect(step1.profile.agentPreferences).toMatchObject({
      defaultAdapter: 'codex',
      defaultModels: { codex: 'gpt-5.3-codex', claude: 'claude-sonnet-4-5' },
      linkedAgents: ['codex', 'antigravity']
    });
    expect(typeof step1.profile.agentPreferences?.updatedAt).toBe('string');

    // Shallow merge + null deletion
    const step2 = await applyLayoutUpdate(repoRoot, spaceDir, {
      profilePatch: {
        agentPreferences: {
          defaultAdapter: null,
          defaultModels: { claude: null, antigravity: 'gemini-2.5-pro' }
        }
      }
    });
    expect(step2.profile.agentPreferences?.defaultAdapter).toBeUndefined();
    expect(step2.profile.agentPreferences?.defaultModels).toEqual({
      codex: 'gpt-5.3-codex',
      antigravity: 'gemini-2.5-pro'
    });
    expect(step2.profile.agentPreferences?.linkedAgents).toEqual(['codex', 'antigravity']);
  });
});

describe('Unified aesthetic rendering across BentoGrid, all 8 molds, empty states & dark mode', () => {
  it('renders custom module aesthetic hooks, accent bar, custom emblem, eyebrow, mold pill, badgeLabel, and subtitle without altering official packs', () => {
    const customManifest = PackManifestSchema.parse({
      id: 'hobby-watercolor',
      name: '水彩写生画室',
      category: 'custom',
      icon: '🎨',
      accentToken: 'plum',
      description: '记录每日速写练习、颜料调色流程与画作陈列',
      aesthetic: {
        style: 'atelier',
        headerSubtitle: '用 20 分钟水彩速写捕捉今日光线',
        badgeLabel: '手作画室',
        layoutPreset: 'balanced'
      },
      cards: [
        {
          id: 'wash-routine',
          title: '湿画法上色流程',
          eyebrow: '技法步骤',
          tone: 'accent',
          mold: 'recipe-steps',
          dataFile: 'wash-routine.json',
          defaultSize: '2x1',
          homeFeatured: true
        },
        {
          id: 'sketch-shelf',
          title: '近期速写画册',
          subtitle: '300g 棉浆纸练习集',
          eyebrow: '作品陈列',
          tone: 'elevated',
          mold: 'gallery-shelf',
          dataFile: 'sketch-shelf.json',
          defaultSize: '1x1',
          homeFeatured: true
        }
      ]
    });

    const customPack: ResolvedPack = {
      manifest: customManifest,
      source: 'custom',
      cards: customManifest.cards.map((c) => ({
        id: c.id,
        title: c.title,
        subtitle: c.subtitle,
        mold: c.mold,
        dataFile: c.dataFile,
        defaultSize: c.defaultSize,
        homeFeatured: c.homeFeatured,
        data: buildEmptyMoldPayload(c, customManifest.id) as never
      }))
    };

    const officialManifest = PackManifestSchema.parse({
      id: 'core-focus',
      name: '今日主焦',
      category: 'core',
      icon: '🎯',
      accentToken: 'coral',
      description: '今日核心三件事',
      cards: [
        {
          id: 'today-top3',
          title: '今日三件要事',
          mold: 'checklist-card',
          dataFile: 'today-top3.json',
          defaultSize: '2x1',
          homeFeatured: true
        }
      ]
    });
    const officialPack: ResolvedPack = {
      manifest: officialManifest,
      source: 'core',
      cards: [
        {
          id: 'today-top3',
          title: '今日三件要事',
          mold: 'checklist-card',
          dataFile: 'today-top3.json',
          defaultSize: '2x1',
          homeFeatured: true,
          data: buildEmptyMoldPayload(officialManifest.cards[0], 'core-focus') as never
        }
      ]
    };

    const layout = LayoutSchema.parse({
      activeTheme: 'czero-editorial',
      colorMode: 'dark',
      enabledPacks: ['core-focus', 'hobby-watercolor'],
      bentoCards: [
        { packId: 'core-focus', cardId: 'today-top3', size: '2x1', order: 0, hidden: false },
        { packId: 'hobby-watercolor', cardId: 'wash-routine', size: '2x1', order: 1, hidden: false },
        { packId: 'hobby-watercolor', cardId: 'sketch-shelf', size: '1x1', order: 2, hidden: false }
      ]
    });

    document.documentElement.setAttribute('data-color-mode', 'dark');
    const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);

    const { container } = render(
      <BentoGrid
        layout={layout}
        packs={[officialPack, customPack]}
        synergyHints={[]}
        onSelectPack={vi.fn()}
        onToggleItem={vi.fn()}
        onMutateCard={onMutateCard}
      />
    );

    // Official card stays untouched (no custom accent bar or custom eyebrow row)
    const officialCard = container.querySelector('[data-card-key="core-focus:today-top3"]')!;
    expect(officialCard.getAttribute('data-pack-category')).toBe('core');
    expect(officialCard.classList.contains('is-custom-module')).toBe(false);
    expect(officialCard.querySelector('.bento-card-accent-bar.is-custom-bar')).toBeNull();
    expect(officialCard.querySelector('.bento-card-eyebrow-row')).toBeNull();

    // Custom hero card gets full studio aesthetic grammar
    const heroCard = container.querySelector('[data-card-key="hobby-watercolor:wash-routine"]')!;
    expect(heroCard.classList.contains('is-custom-module')).toBe(true);
    expect(heroCard.getAttribute('data-pack-category')).toBe('custom');
    expect(heroCard.getAttribute('data-aesthetic-style')).toBe('atelier');
    expect(heroCard.getAttribute('data-aesthetic-badge')).toBe('手作画室');
    expect(heroCard.getAttribute('data-card-tone')).toBe('accent');
    expect(heroCard.querySelector('.bento-card-accent-bar.is-custom-bar')).toBeTruthy();
    const heroEmblem = heroCard.querySelector('.pack-icon.is-custom-emblem');
    expect(heroEmblem?.getAttribute('data-icon-id')).toBe('design');
    expect(heroEmblem?.querySelector('svg')).toBeTruthy();
    expect(heroEmblem?.textContent).toBe('');
    expect(heroCard.querySelector('.bento-card-eyebrow')?.textContent).toBe('技法步骤');
    expect(heroCard.querySelector('.bento-card-custom-badge')?.textContent).toBe('手作画室');
    expect(heroCard.querySelector('.bento-card-mold-pill')?.textContent).toBe('流程');
    // Hero card falls back to aesthetic.headerSubtitle when card.subtitle is omitted
    expect(heroCard.querySelector('.bento-card-subtitle')?.textContent).toBe(
      '用 20 分钟水彩速写捕捉今日光线'
    );

    // Non-culinary custom recipe-steps card uses 'routine' domain profile (NOT '鸡胸肉'/'食材')
    const recipeMold = heroCard.querySelector('[data-mold="recipe-steps"]')!;
    expect(recipeMold.getAttribute('data-domain-mode')).toBe('routine');
    expect(recipeMold.getAttribute('data-pack-category')).toBe('custom');
    expect(recipeMold.getAttribute('data-aesthetic-style')).toBe('atelier');
    expect(recipeMold.textContent).toContain('添加准备项');
    expect(recipeMold.textContent).not.toContain('添加食材');

    // Companion elevated card renders its own subtitle + unified empty state kicker
    const companionCard = container.querySelector('[data-card-key="hobby-watercolor:sketch-shelf"]')!;
    expect(companionCard.getAttribute('data-card-tone')).toBe('elevated');
    expect(companionCard.querySelector('.bento-card-subtitle')?.textContent).toBe(
      '300g 棉浆纸练习集'
    );
    expect(companionCard.querySelector('.cz-mold-empty.is-custom-empty')).toBeTruthy();
    expect(companionCard.querySelector('.cz-mold-empty-kicker')?.textContent).toContain(
      '精选陈列 · 空白画布'
    );
  });

  it('gives all 8 molds clean unified empty states with direct inline quick-add affordances inside a custom module', async () => {
    const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);

    const allEightCards: ResolvedCard[] = MOLD_IDS.map((mold) => {
      const def = {
        id: `c-${mold}`,
        title: `自定义-${mold}`,
        mold,
        dataFile: mold === 'markdown-note' ? `c-${mold}.md` : `c-${mold}.json`,
        defaultSize: '1x1' as const,
        homeFeatured: true
      };
      return {
        ...def,
        data: buildEmptyMoldPayload(def, 'hobby-studio-test') as never
      };
    });

    const { container } = render(
      <div>
        {allEightCards.map((card) => (
          <MoldRenderer
            key={card.id}
            packId="hobby-studio-test"
            packCategory="custom"
            aestheticStyle="studio"
            cardTone="accent"
            card={card}
            compact
            onMutateCard={onMutateCard}
          />
        ))}
      </div>
    );

    // Every single one of the 8 molds exposes unified data attributes
    for (const mold of MOLD_IDS) {
      const el = container.querySelector(`[data-mold="${mold}"]`);
      expect(el, `Missing mold root for ${mold}`).toBeTruthy();
      expect(el?.getAttribute('data-pack-category')).toBe('custom');
      expect(el?.getAttribute('data-aesthetic-style')).toBe('studio');
      expect(el?.getAttribute('data-card-tone')).toBe('accent');
    }

    // 7 molds with empty-canvas boxes render unified .is-custom-empty kickers (progress-ring always renders its gauge)
    expect(container.querySelectorAll('.cz-mold-empty.is-custom-empty')).toHaveLength(7);

    // Quick inline action works directly from clean custom checklist card
    const quickInput = screen.getByLabelText('添加待办');
    fireEvent.change(quickInput, { target: { value: '完成第一条自定义模块记录' } });
    fireEvent.click(screen.getByLabelText('保存待办'));
    await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
    expect(onMutateCard.mock.calls[0][0]).toBe('hobby-studio-test');
    expect(onMutateCard.mock.calls[0][1]).toBe('c-checklist-card');

    // Verify smart domain inference for custom recipe-steps profiles
    expect(
      getRecipeStepsProfile('hobby-darkroom', 'develop', {
        packCategory: 'custom',
        cardTitle: '黑白胶片冲洗步骤'
      }).mode
    ).toBe('routine');
    expect(
      getRecipeStepsProfile('hobby-tea', 'gongfu', {
        packCategory: 'custom',
        cardTitle: '凤凰单丛手冲泡茶'
      }).mode
    ).toBe('brew');
    expect(
      getRecipeStepsProfile('hobby-baking', 'sourdough', {
        packCategory: 'custom',
        cardTitle: '酸种面包烘焙食谱'
      }).mode
    ).toBe('culinary');
  });

  it('renders custom pack aesthetic headerSubtitle, badgeLabel, emblem, and card eyebrows in DeepCabinDrawer while preserving AI 自造板块 compatibility', () => {
    const manifest = PackManifestSchema.parse({
      id: 'hobby-espresso-cabin',
      name: '意式手冲室',
      category: 'custom',
      icon: '☕',
      accentToken: 'amber',
      description: '基础描述',
      aesthetic: {
        style: 'atelier',
        headerSubtitle: '记录每日萃取曲线与季节风味豆单',
        badgeLabel: '手冲实验室',
        layoutPreset: 'balanced'
      },
      cards: [
        {
          id: 'beans',
          title: '当季豆单',
          subtitle: '浅烘单品优先',
          eyebrow: '风味档案',
          tone: 'accent',
          mold: 'gallery-shelf',
          dataFile: 'beans.json',
          defaultSize: '2x1',
          homeFeatured: true
        }
      ]
    });

    const customPack: ResolvedPack = {
      manifest,
      source: 'custom',
      cards: [
        {
          id: 'beans',
          title: '当季豆单',
          subtitle: '浅烘单品优先',
          mold: 'gallery-shelf',
          dataFile: 'beans.json',
          defaultSize: '2x1',
          homeFeatured: true,
          data: { columns: 2, items: [] }
        }
      ]
    };

    const { container } = render(
      <DeepCabinDrawer
        pack={customPack}
        allPacks={[customPack]}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
      />
    );

    const drawer = container.querySelector('.cz-cabin-drawer')!;
    expect(drawer.getAttribute('data-pack-category')).toBe('custom');
    expect(drawer.getAttribute('data-aesthetic-style')).toBe('atelier');
    expect(screen.getByText('AI 自造板块')).toBeTruthy();
    expect(screen.getByText('手冲实验室')).toBeTruthy();
    expect(screen.getByText('记录每日萃取曲线与季节风味豆单')).toBeTruthy();
    const cabinArtEmblem = container.querySelector('.cabin-art .pack-icon.is-custom-emblem');
    expect(cabinArtEmblem?.getAttribute('data-icon-id')).toBe('coffee');
    expect(cabinArtEmblem?.querySelector('svg')).toBeTruthy();
    expect(cabinArtEmblem?.textContent).toBe('');

    const cabinCard = container.querySelector('.cz-cabin-card.is-custom-cabin-card')!;
    expect(cabinCard.getAttribute('data-card-tone')).toBe('accent');
    expect(cabinCard.querySelector('.cabin-card-eyebrow')?.textContent).toBe('风味档案');
    expect(cabinCard.querySelector('.cabin-card-mold-pill')?.textContent).toBe('橱窗');
    // Keep h3 textContent clean for cabin transition & existing assertions
    expect(cabinCard.querySelector('h3')?.textContent).toBe('当季豆单');
  });

  it('provides studio-native icon, labels, entry presets, and interactive wizard controls for the agent-logs connector', async () => {
    // 1. SourceIcon + safeHighlight CONNECTOR_LABELS
    const iconRender = render(<SourceIcon id="agent-logs" />);
    expect(iconRender.container.querySelector('.source-icon .lucide-bot')).toBeTruthy();
    expect(CONNECTOR_LABELS['agent-logs']).toEqual({ label: 'AI 对话记录', icon: '🤖' });
    expect(getConnectorLabel('agent-logs').label).toBe('AI 对话记录');
    cleanup();

    // 2. Entry spec + active sub-entry detection
    const spec = CONNECTOR_ENTRY_SPECS['agent-logs'];
    expect(spec).toBeDefined();
    expect(spec.entries.map((e) => e.id)).toEqual(
      expect.arrayContaining(['auto-all', 'codex', 'claude-code', 'antigravity', 'opencode', 'cursor', 'custom-dir'])
    );
    expect(
      detectConfiguredSubEntry('agent-logs', true, { sources: ['codex'] })?.id
    ).toBe('codex');
    expect(
      detectConfiguredSubEntry('agent-logs', true, { sources: ['codex', 'antigravity'] })?.id
    ).toBe('auto-all');
    expect(
      detectConfiguredSubEntry('agent-logs', true, { sources: [], directories: ['~/chats'] })?.id
    ).toBe('custom-dir');

    // 3. Show application choices immediately, independently of scan results.
    const rawManifest = await fs.readFile(
      path.join(resolveRepoRoot(), 'connectors', 'agent-logs', 'connector.json'),
      'utf-8'
    );
    const agentLogsConnector: ConnectorSummary = {
      id: 'agent-logs',
      manifest: { ...JSON.parse(rawManifest), source: 'official' },
      configured: false,
      enabled: false,
      intervalMinutes: 60,
      settings: {},
      secrets: { hasSecret: false, maskedPreview: '', keys: {} },
      status: 'unconfigured',
      totalSyncedDocs: 0
    };

    const origFetch = globalThis.fetch;
    const calls: Array<{ url: string; body: any }> = [];
    let total = 93;
    let pending = 82;
    let fail = false;
    let batch = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
      if (url.endsWith('/test')) {
        if (fail) throw new Error('无法访问');
        return Response.json({ ok: total > 0, details: {
          totalMatched: total, pendingCount: pending,
          bySource: total === 20_000 ? { antigravity: total } : {},
          scanLimitReached: total === 20_000
        } });
      }
      if (url.endsWith('/config')) return Response.json({ ok: true, connector: agentLogsConnector });
      if (url.endsWith('/sync')) {
        const added = batch++ === 0 ? 80 : 2;
        return Response.json({ ok: true, stats: { added, fetched: added, skipped: 0, updated: 0 } });
      }
      if (url.endsWith('/check-path')) return Response.json({ ok: true, exists: true, isDirectory: true });
      throw new Error('Unexpected request ' + url);
    }) as typeof fetch;

    try {
      const onSaved = vi.fn();
      const modal = render(
        <ConnectorWizardModal open connector={agentLogsConnector} onClose={vi.fn()} onSaved={onSaved} />
      );
      expect(screen.queryByText('下一步')).toBeNull();
      const app = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
      expect(screen.getByText('已选 6 个应用')).toBeTruthy();
      expect(app('Gemini CLI').checked).toBe(true);
      expect(screen.queryByLabelText('后台增量拉取频率')).toBeNull();
      expect(screen.getByRole('button', { name: '一键导入' }).hasAttribute('disabled')).toBe(true);
      expect(await screen.findByText('93')).toBeTruthy();
      expect(screen.getByText(/其中 82 条/)).toBeTruthy();
      expect(calls.map((r) => r.url)).toEqual(['/api/connectors/agent-logs/test']);
      expect(calls[0].body.settings.sources).toHaveLength(6);

      fireEvent.click(app('Gemini CLI'));
      expect(app('Gemini CLI').checked).toBe(false);
      expect(screen.getByText('已选 5 个应用')).toBeTruthy();
      expect(screen.getByRole('button', { name: '仅保存' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '高级选项' }));
      const dirsGroup = screen.getByLabelText('常见 Agent 日志目录快捷填入');
      fireEvent.click(dirsGroup.querySelector('button')!);
      expect(await screen.findByText('✓ 目录存在')).toBeTruthy();
      fireEvent.change(screen.getByLabelText('后台增量拉取频率'), { target: { value: '0' } });
      fireEvent.click(screen.getByRole('button', { name: '高级选项' }));
      expect(await screen.findByText('93')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '一键导入' }));
      expect(await screen.findByText('导入完成，新增 82 条，更新 0 条')).toBeTruthy();
      expect(onSaved).toHaveBeenCalledTimes(1);
      const config = calls.find((r) => r.url.endsWith('/config'))!.body;
      expect(config.settings.directories).toEqual(['~/.codex/sessions']);
      expect(config.settings.sources).not.toContain('gemini-cli');
      expect(config.intervalMinutes).toBe(0);
      expect(calls.filter((r) => r.url.endsWith('/sync')).map((r) => r.body.mode))
        .toEqual(['incremental', 'incremental']);

      // Saved subsets must survive reopening and status refreshes.
      const saved = { ...agentLogsConnector, configured: true, enabled: true,
        settings: { sources: ['codex', 'claude-code'], lookbackDays: 30 } };
      modal.rerender(<ConnectorWizardModal open={false} connector={null} onClose={vi.fn()} />);
      total = 0;
      pending = 0;
      modal.rerender(<ConnectorWizardModal open connector={saved} onClose={vi.fn()} />);
      expect(await screen.findByText('暂未发现会话')).toBeTruthy();
      expect(screen.getByText('已选 2 个应用')).toBeTruthy();
      expect(app('Codex').checked).toBe(true);
      expect(app('Claude Code').checked).toBe(true);
      expect(app('Antigravity').checked).toBe(false);
      expect(calls.at(-1)?.body.settings.sources).toEqual(saved.settings.sources);
      expect(screen.getByRole('button', { name: '一键导入' }).hasAttribute('disabled')).toBe(true);
      fail = true;
      fireEvent.click(screen.getByRole('button', { name: '重新检测' }));
      expect(await screen.findByText(/检测失败/)).toBeTruthy();
      fail = false;
      total = 11;
      fireEvent.click(screen.getByRole('button', { name: '重新检测' }));
      expect(await screen.findByText(/已是最新/)).toBeTruthy();
      expect(screen.getByRole('button', { name: '完成' })).toBeTruthy();
      modal.rerender(<ConnectorWizardModal open connector={saved} initialEntryId="codex" onClose={vi.fn()} />);
      expect(await screen.findByText('11')).toBeTruthy();
      expect(calls.at(-1)?.body.settings.sources).toEqual(['codex']);
      expect(screen.queryByText(/补充 Codex 会话目录/)).toBeNull();
      fireEvent.click(app('Codex'));
      expect(screen.getByText(/请勾选应用/)).toBeTruthy();
      expect(screen.getByRole('button', { name: '一键导入' }).hasAttribute('disabled')).toBe(true);

      // A multi-app scan displays every selected app's individual session count, even when one is 0 or capped.
      total = 20_000;
      pending = 12_147;
      const capped = { ...saved, settings: { sources: ['antigravity', 'codex'], directories: ['~/.gemini/antigravity/brain'] } };
      modal.rerender(<ConnectorWizardModal open connector={capped} onClose={vi.fn()} />);
      const breakdown = await screen.findByRole('list', { name: '各应用检测到的会话数' });
      expect(breakdown.textContent).toContain('Codex');
      expect(breakdown.textContent).toContain('0 条');
      expect(breakdown.textContent).toContain('Antigravity');
      expect(breakdown.textContent).toContain('20,000 条');
      expect(screen.getByText(/已达到扫描上限/)).toBeTruthy();
      expect(app('Codex').checked).toBe(true);
      expect(app('Antigravity').checked).toBe(true);
      expect(app('Claude Code').checked).toBe(false);
      expect(screen.getByText(/1 个手动添加的目录/)).toBeTruthy();
      fireEvent.click(app('Codex'));
      fireEvent.click(app('Antigravity'));
      expect(screen.getByText('已选 0 个应用')).toBeTruthy();
      const manualBreakdown = await screen.findByRole('list', { name: '各应用检测到的会话数' });
      expect(manualBreakdown.textContent).toContain('Antigravity');
      expect(manualBreakdown.textContent).toContain('20,000 条');
      expect(manualBreakdown.textContent).not.toContain('Codex');
      expect(calls.at(-1)?.body.settings.sources).toEqual([]);
      expect(calls.at(-1)?.body.settings.directories).toEqual(capped.settings.directories);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
