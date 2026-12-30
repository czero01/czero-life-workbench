import fs from 'node:fs/promises';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MoldRenderer } from '../core/molds/index.js';
import {
  LayoutSchema,
  MOLD_IDS,
  MarkdownNotePayloadSchema,
  PackManifestSchema,
  PluginManifestSchema,
  ProfileSchema,
  ThemeManifestSchema,
  parseMarkdownNoteFile,
  pluginToPackManifest,
  resolveRepoRoot,
  validateMoldPayload
} from '../core/schema/index.js';
import type { ResolvedCard, ResolvedPack } from '../core/schema/workbench.js';
import { ThemeProvider } from '../core/theme-runtime/index.js';
import { TopBar } from '../core/web/src/components/TopBar.js';
import { BentoGrid } from '../core/web/src/components/BentoGrid.js';
import { DeepCabinDrawer } from '../core/web/src/components/DeepCabinDrawer.js';
import { HobbyOnboardingModal } from '../core/web/src/components/HobbyOnboardingModal.js';
import { LanQrModal } from '../core/web/src/components/LanQrModal.js';
import { PackManagerDrawer } from '../core/web/src/components/PackManagerDrawer.js';

const EXPECTED_PACK_IDS = [
  'core-focus',
  'core-inbox'
] as const;

const EXPECTED_THEME_IDS = ['czero-editorial'] as const;

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('data-color-mode');
  document.documentElement.removeAttribute('data-checkbox-style');
  document.documentElement.removeAttribute('data-badge-style');
  document.documentElement.removeAttribute('data-divider-style');
  document.documentElement.removeAttribute('data-check-animation');
  document.head.querySelectorAll('link[data-cz-theme-css]').forEach((el) => el.remove());
});

describe('Layer 2 official plugins, themes, and my-space.example validation', () => {
  it('validates all 2 core official plugin manifests and their defaults/ payloads', async () => {
    const repoRoot = resolveRepoRoot();
    for (const packId of EXPECTED_PACK_IDS) {
      const pluginDir = path.join(repoRoot, 'plugins', packId);
      const rawManifest = await fs.readFile(path.join(pluginDir, 'plugin.json'), 'utf-8');
      const manifestParsed = PluginManifestSchema.safeParse(JSON.parse(rawManifest));
      expect(manifestParsed.success, `Plugin manifest failed for ${packId}`).toBe(true);
      if (!manifestParsed.success) continue;

      expect(manifestParsed.data.id).toBe(packId);
      expect(manifestParsed.data.schemaVersion).toBe('2.0.0');
      expect(manifestParsed.data.category).toBe('core');

      for (const card of manifestParsed.data.slots.bentoCards) {
        const defaultFile = path.join(pluginDir, 'defaults', card.dataFile);
        const rawData = await fs.readFile(defaultFile, 'utf-8');
        if (card.dataFile.endsWith('.md')) {
          const parsedMd = parseMarkdownNoteFile(rawData, card.title);
          const check = MarkdownNotePayloadSchema.safeParse(parsedMd);
          expect(check.success, `Default md invalid: ${packId}/${card.dataFile}`).toBe(true);
        } else {
          const check = validateMoldPayload(card.mold, JSON.parse(rawData));
          expect(check.success, `Default json invalid: ${packId}/${card.dataFile}`).toBe(true);
        }
      }
    }
  });

  it('ships one C-Zero visual system and supports reduced motion', async () => {
    const repoRoot = resolveRepoRoot();
    const shipped = (await fs.readdir(path.join(repoRoot, 'themes'), { withFileTypes: true }))
      .filter(dir => dir.isDirectory() && dir.name !== 'installed').map(dir => dir.name);
    expect(shipped).toEqual([...EXPECTED_THEME_IDS]);
    for (const themeId of EXPECTED_THEME_IDS) {
      const themeDir = path.join(repoRoot, 'themes', themeId);
      const rawTheme = await fs.readFile(path.join(themeDir, 'theme.json'), 'utf-8');
      const parsed = ThemeManifestSchema.safeParse(JSON.parse(rawTheme));
      expect(parsed.success, `Theme invalid: ${themeId}`).toBe(true);
      if (!parsed.success) continue;

      const cssContent = await fs.readFile(
        path.join(themeDir, parsed.data.stylesheet),
        'utf-8'
      );
      expect(cssContent).toContain(`data-theme="${themeId}"`);
      expect(cssContent).toContain('prefers-reduced-motion: reduce');
    }
  });

  it('validates my-space.example covers the 3 core packs cleanly on Bento home', async () => {
    const repoRoot = resolveRepoRoot();
    const exampleDir = path.join(repoRoot, 'my-space.example');

    const profileRaw = await fs.readFile(path.join(exampleDir, 'profile.json'), 'utf-8');
    const profileParsed = ProfileSchema.safeParse(JSON.parse(profileRaw));
    expect(profileParsed.success).toBe(true);

    const layoutRaw = await fs.readFile(path.join(exampleDir, 'layout.json'), 'utf-8');
    const layoutParsed = LayoutSchema.safeParse(JSON.parse(layoutRaw));
    expect(layoutParsed.success).toBe(true);
    if (!layoutParsed.success) return;

    expect(layoutParsed.data.enabledPacks).toEqual([...EXPECTED_PACK_IDS]);

    const featuredMolds = new Set<string>();
    for (const packId of EXPECTED_PACK_IDS) {
      const rawManifest = await fs.readFile(
        path.join(repoRoot, 'plugins', packId, 'plugin.json'),
        'utf-8'
      );
      const pluginManifest = PluginManifestSchema.parse(JSON.parse(rawManifest));
      const manifest = pluginToPackManifest(pluginManifest, 'official')!;
      expect(manifest).toBeTruthy();
      for (const card of manifest.cards) {
        const dataPath = path.join(exampleDir, 'data', packId, card.dataFile);
        const rawData = await fs.readFile(dataPath, 'utf-8');
        if (card.dataFile.endsWith('.md')) {
          const note = parseMarkdownNoteFile(rawData, card.title);
          expect(MarkdownNotePayloadSchema.safeParse(note).success).toBe(true);
        } else {
          expect(validateMoldPayload(card.mold, JSON.parse(rawData)).success).toBe(true);
        }

        const isOnHome = layoutParsed.data.bentoCards.some(
          (b) => b.packId === packId && b.cardId === card.id && !b.hidden
        );
        if (isOnHome) {
          featuredMolds.add(card.mold);
        }
      }
    }

    expect(featuredMolds.has('checklist-card')).toBe(true);
    expect(featuredMolds.has('markdown-note')).toBe(true);
    expect(MOLD_IDS.length).toBe(8);
  });
});

describe('8 Standard Molds & Dynamic Custom Pack Rendering', () => {
  it('renders all 8 molds via MoldRenderer and handles checklist toggles & XSS safety', () => {
    const onToggle = vi.fn();

    const cards: ResolvedCard[] = [
      {
        id: 'c-check',
        title: '测试清单',
        mold: 'checklist-card',
        dataFile: 'c-check.json',
        defaultSize: '2x1',
        homeFeatured: true,
        data: {
          title: '测试清单',
          showProgress: true,
          groups: [
            {
              id: 'g1',
              label: '上午',
              items: [
                { id: 'i1', text: '去菜市场买番茄', checked: false, priority: 'high' }
              ]
            }
          ]
        }
      },
      {
        id: 'c-heat',
        title: '打卡热力图',
        mold: 'heatmap-streak',
        dataFile: 'c-heat.json',
        defaultSize: '1x1',
        homeFeatured: true,
        data: {
          unitLabel: '次',
          currentStreak: 7,
          bestStreak: 15,
          targetPerDay: 1,
          entries: [
            { date: '2026-12-16', count: 1, level: 3, note: '夜跑' },
            { date: '2026-12-17', count: 2, level: 4 }
          ]
        }
      },
      {
        id: 'c-ring',
        title: '攒钱进度环',
        mold: 'progress-ring',
        dataFile: 'c-ring.json',
        defaultSize: '1x1',
        homeFeatured: true,
        data: {
          label: '相机镜头基金',
          current: 2500,
          target: 5000,
          unit: '元',
          variant: 'ring',
          milestones: [{ label: '过半', value: 2500, reached: true }]
        }
      },
      {
        id: 'c-recipe',
        title: '快手菜谱',
        mold: 'recipe-steps',
        dataFile: 'c-recipe.json',
        defaultSize: '2x2',
        homeFeatured: true,
        data: {
          prepTimeMinutes: 15,
          calories: 420,
          servings: 1,
          tags: ['高蛋白'],
          ingredients: [{ name: '牛腩', amount: '180g', inStock: true }],
          steps: [{ stepNumber: 1, title: '备菜', instruction: '切块焯水', durationMinutes: 5 }],
          tips: '少油更健康'
        }
      },
      {
        id: 'c-trend',
        title: '体重曲线',
        mold: 'metric-trend',
        dataFile: 'c-trend.json',
        defaultSize: '2x1',
        homeFeatured: true,
        data: {
          metricName: '晨起体重',
          unit: 'kg',
          chartType: 'line',
          targetValue: 65,
          points: [
            { date: '12-15', value: 66.5 },
            { date: '12-17', value: 66.1 }
          ]
        }
      },
      {
        id: 'c-gallery',
        title: '书影橱窗',
        mold: 'gallery-shelf',
        dataFile: 'c-gallery.json',
        defaultSize: '2x1',
        homeFeatured: true,
        data: {
          columns: 2,
          items: [
            {
              id: 'b1',
              title: '置身事内',
              status: '在读',
              rating: 4.9,
              coverEmoji: '📘',
              tags: ['社科']
            }
          ]
        }
      },
      {
        id: 'c-countdown',
        title: '驱虫倒计时',
        mold: 'countdown-alert',
        dataFile: 'c-countdown.json',
        defaultSize: '1x1',
        homeFeatured: true,
        data: {
          events: [
            {
              id: 'e1',
              label: '煤球驱虫',
              targetDate: '2026-12-25',
              cycleDays: 30,
              severity: 'warning'
            }
          ]
        }
      },
      {
        id: 'c-note',
        title: '灵感随笔',
        mold: 'markdown-note',
        dataFile: 'c-note.md',
        defaultSize: '1x1',
        homeFeatured: true,
        data: {
          title: '灵感随笔',
          content: '# 标题\n\n- **重点** 与 `代码`\n\n<script>alert("xss")</script>\n\n[安全链接](https://example.com) [危险](javascript:alert(1))',
          tags: ['测试'],
          pinnedQuote: '保持专注'
        }
      }
    ];

    const customPack: ResolvedPack = {
      manifest: {
        schemaVersion: '1.0.0',
        id: 'custom-hobby-coffee',
        name: '手冲咖啡风味志',
        category: 'custom',
        icon: '☕',
        accentToken: 'amber',
        description: '测试自定义板块零代码渲染',
        crossPackLinks: [],
        cards: cards.map((c) => ({
          id: c.id,
          title: c.title,
          mold: c.mold,
          dataFile: c.dataFile,
          defaultSize: c.defaultSize,
          homeFeatured: c.homeFeatured
        }))
      },
      source: 'custom',
      cards
    };

    const layout = LayoutSchema.parse({
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: ['custom-hobby-coffee'],
      bentoCards: cards.map((c, idx) => ({
        packId: 'custom-hobby-coffee',
        cardId: c.id,
        size: c.defaultSize,
        order: idx,
        hidden: false
      }))
    });

    const onSelectPack = vi.fn();
    const { container } = render(
      React.createElement(BentoGrid, {
        layout,
        packs: [customPack],
        synergyHints: [],
        onSelectPack,
        onToggleItem: onToggle
      })
    );

    expect(screen.getByText('去菜市场买番茄')).toBeTruthy();
    expect(screen.getByText('相机镜头基金')).toBeTruthy();
    expect(screen.getByText('切块焯水')).toBeTruthy();
    expect(screen.getByText('置身事内')).toBeTruthy();
    expect(screen.getByText('煤球驱虫')).toBeTruthy();
    expect(screen.getByText('重点')).toBeTruthy();

    // Verify XSS safety: no <script> elements and no javascript: links
    expect(container.querySelectorAll('script')).toHaveLength(0);
    const links = Array.from(container.querySelectorAll('a'));
    expect(links.every((a) => a.getAttribute('href')?.startsWith('https://'))).toBe(true);

    // Toggle checklist item without triggering pack drawer open
    const checkbox = screen.getByRole('checkbox');
    fireEvent.click(checkbox);
    expect(onToggle).toHaveBeenCalledWith('custom-hobby-coffee', 'c-check', 'i1', true);
    expect(onSelectPack).not.toHaveBeenCalled();

    // Render DeepCabinDrawer and verify keyword filter
    const closeCabin = vi.fn();
    const cabinRender = render(
      React.createElement(DeepCabinDrawer, {
        pack: customPack,
        allPacks: [customPack],
        initialCardId: 'c-note',
        onClose: closeCabin,
        onSwitchPack: vi.fn(),
        onToggleItem: onToggle
      })
    );
    const cabinDialog = within(cabinRender.container).getByRole('dialog');
    expect(within(cabinDialog).getByText(/保持专注/)).toBeTruthy();
    expect(cabinDialog.querySelector('.cz-cabin-card h3')?.textContent).toBe('灵感随笔');
    expect(within(cabinDialog).queryByRole('button', { name: '切换板块' })).toBeNull();
    const progress = within(cabinDialog).getByRole('progressbar', { name: '完成进度' });
    expect(progress.getAttribute('aria-valuenow')).toBe('0');
    fireEvent.click(within(cabinDialog).getByRole('checkbox'));
    expect(onToggle).toHaveBeenCalledTimes(2);
    const searchInput = within(cabinDialog).getByLabelText('关键词筛选分舱卡片');
    fireEvent.keyDown(window, { key: '/' });
    expect(document.activeElement).toBe(searchInput);
    fireEvent.change(searchInput, { target: { value: '牛腩' } });
    expect(within(cabinDialog).getByText('快手菜谱')).toBeTruthy();
    expect(cabinDialog.querySelectorAll('.cz-cabin-card')).toHaveLength(1);
    fireEvent.change(searchInput, { target: { value: '没有这一项' } });
    fireEvent.click(within(cabinDialog).getByRole('button', { name: '查看全部卡片' }));
    expect(cabinDialog.querySelectorAll('.cz-cabin-card')).toHaveLength(cards.length);
    fireEvent.change(searchInput, { target: { value: '牛腩' } });
    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(closeCabin).not.toHaveBeenCalled();
    expect(cabinDialog.querySelectorAll('.cz-cabin-card')).toHaveLength(cards.length);
    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(closeCabin).toHaveBeenCalledTimes(1);
  });

  it('renders MoldRenderer error state gracefully when card has error', () => {
    const brokenCard: ResolvedCard = {
      id: 'broken',
      title: '损坏卡片',
      mold: 'checklist-card',
      dataFile: 'broken.json',
      defaultSize: '1x1',
      homeFeatured: true,
      data: null,
      error: 'Invalid JSON syntax'
    };

    render(
      React.createElement(MoldRenderer, {
        packId: 'core-focus',
        card: brokenCard
      })
    );
    expect(screen.getByRole('alert').textContent).toContain('Invalid JSON syntax');
  });
});

describe('LifeOS theme runtime', () => {
  it('applies the selected palette and tracks live system changes only in system mode', async () => {
    const repoRoot = resolveRepoRoot();
    const editorial = ThemeManifestSchema.parse(
      JSON.parse(
        await fs.readFile(path.join(repoRoot, 'themes/czero-editorial/theme.json'), 'utf-8')
      )
    );
    const { rerender } = render(
      React.createElement(
        ThemeProvider,
        { theme: editorial, colorMode: 'light' },
        React.createElement('div', null, 'theme-test')
      )
    );

    const root = document.documentElement;
    expect(root.getAttribute('data-theme')).toBe('czero-editorial');
    expect(root.getAttribute('data-color-mode')).toBe('light');
    expect(root.getAttribute('data-checkbox-style')).toBe('editorial-square');
    expect(root.getAttribute('data-badge-style')).toBe('pill-outline');
    expect(root.getAttribute('data-divider-style')).toBe('hairline');
    expect(root.style.getPropertyValue('--cz-bg-canvas')).toBe('#f7f7f5');
    expect(root.style.getPropertyValue('--cz-accent-primary')).toBe('#e64d1b');
    expect(
      document.head.querySelector('link[data-cz-theme-css]')?.getAttribute('href')
    ).toBe('/api/themes/czero-editorial/stylesheet');

    const origMatchMedia = window.matchMedia;
    const media = Object.assign(new EventTarget(), { matches: true });
    window.matchMedia = vi.fn().mockReturnValue(media);
    const selectMode = (colorMode: 'dark' | 'light' | 'system') => rerender(
      React.createElement(ThemeProvider, { theme: editorial, colorMode }, 'theme-test')
    );
    const setSystemDark = (matches: boolean) => {
      media.matches = matches;
      act(() => { media.dispatchEvent(new Event('change')); });
    };
    const expectPalette = (mode: 'dark' | 'light') => {
      const palette = editorial.dimensions.palette[mode];
      expect(root.getAttribute('data-color-mode')).toBe(mode);
      expect(root.style.getPropertyValue('--cz-bg-canvas')).toBe(palette.bgCanvas);
      expect(root.style.getPropertyValue('--cz-text-primary')).toBe(palette.textPrimary);
    };
    try {
      selectMode('system');
      expectPalette('dark');
      setSystemDark(false);
      expectPalette('light');
      selectMode('dark');
      expectPalette('dark');
      setSystemDark(true);
      setSystemDark(false);
      expectPalette('dark');
      selectMode('light');
      setSystemDark(true);
      expectPalette('light');
    } finally {
      window.matchMedia = origMatchMedia;
    }
  });
});

describe('Web UI TopBar, LanQrModal, and PackManagerDrawer', () => {
  it('renders TopBar controls, LanQrModal fallback/hints, and PackManagerDrawer last core plugin switch', async () => {
    const profile = ProfileSchema.parse({
      nickname: '阿泽',
      greeting: '早安，阿泽',
      todayInsight: '今日热量目标 1850 kcal',
      lifeTags: ['撸铁']
    });
    const layout = LayoutSchema.parse({
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: ['core-focus'],
      bentoCards: []
    });

    const onOpenLanQr = vi.fn();
    const onOpenPackManager = vi.fn();

    render(
      React.createElement(TopBar, {
        profile,
        isDemoFallback: true,
        liveConnected: true,
        onOpenLanQr,
        onOpenPackManager
      })
    );

    expect(screen.getByRole('heading', { name: /阿泽/ })).toBeTruthy();
    expect(screen.getByText(/my-space\.example/)).toBeTruthy();

    expect(screen.queryByLabelText('切换视觉主题')).toBeNull();
    expect(screen.queryByText('深色')).toBeNull();
    fireEvent.click(screen.getByLabelText('手机扫码看'));
    expect(onOpenLanQr).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '插件管理' }));
    fireEvent.click(screen.getByLabelText('个人菜单'));
    fireEvent.click(screen.getAllByRole('button', { name: '插件管理' })[1]);
    expect(onOpenPackManager).toHaveBeenCalledTimes(2);

    const fetchLanInfo = vi.fn().mockResolvedValue({
      port: 4310,
      preferredUrl: null,
      qrSvg: null,
      qrDataUrl: null,
      interfaces: [],
      fallbackHint: '未检测到物理局域网 IPv4 地址。',
      troubleshootingHints: [
        '1. 确认手机与电脑连接同一个 Wi-Fi，避开公共场所/校园网的设备隔离限制。',
        '2. 首次启动如系统弹出防火墙提示，请允许当前应用接入本地网络。'
      ]
    });

    render(
      React.createElement(LanQrModal, {
        open: true,
        onClose: vi.fn(),
        fetchLanInfo
      })
    );

    expect(await screen.findByText('未检测到物理局域网 IPv4 地址。')).toBeTruthy();
    expect(screen.getByText(/确认手机与电脑连接同一个 Wi-Fi/)).toBeTruthy();

    const samplePack: ResolvedPack = {
      manifest: PackManifestSchema.parse({
        id: 'core-focus',
        name: '今日主焦',
        category: 'core',
        icon: '🎯',
        accentToken: 'coral',
        description: '今日核心要事',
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
      }),
      source: 'core',
      cards: [
        {
          id: 'today-top3',
          title: '今日三件要事',
          mold: 'checklist-card',
          dataFile: 'today-top3.json',
          defaultSize: '2x1',
          homeFeatured: true,
          data: null
        }
      ]
    };

    const onUpdateLayout = vi.fn().mockResolvedValue(undefined);
    const props = { open: true, packs: [samplePack], onClose: vi.fn(), onUpdateLayout };
    const view = render(React.createElement(PackManagerDrawer, { ...props, layout }));
    fireEvent.click(screen.getByRole('switch', { name: '今日主焦', checked: true }));
    expect(onUpdateLayout).toHaveBeenCalledWith({ enabledPacks: [] });
    view.rerender(React.createElement(PackManagerDrawer, {
      ...props, layout: { ...layout, enabledPacks: [] }
    }));
    const off = screen.getByRole('switch', { name: '今日主焦', checked: false });
    await waitFor(() => expect((off as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(off);
    expect(onUpdateLayout).toHaveBeenLastCalledWith({ enabledPacks: ['core-focus'] });
  });

  it('HobbyOnboardingModal selects official/niche/custom hobbies and generates personalized board layout', async () => {
    const profile = ProfileSchema.parse({
      schemaVersion: '1.1.0',
      nickname: '阿泽',
      greeting: '早安，阿泽',
      todayInsight: '专注当下'
    });

    const coreFocusPack: ResolvedPack = {
      manifest: PackManifestSchema.parse({
        id: 'core-focus',
        name: '今日主焦',
        category: 'core',
        icon: '🎯',
        accentToken: 'coral',
        description: '核心聚焦',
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
      }),
      source: 'core',
      cards: []
    };
    const fitnessPack: ResolvedPack = {
      manifest: PackManifestSchema.parse({
        id: 'pack-fitness',
        name: '健身减脂活力包',
        category: 'official',
        icon: '🏋️',
        accentToken: 'sage',
        description: '力量训练',
        cards: [
          {
            id: 'workout-streak',
            title: '训练热力图',
            mold: 'heatmap-streak',
            dataFile: 'workout-streak.json',
            defaultSize: '1x1',
            homeFeatured: true
          }
        ]
      }),
      source: 'official',
      cards: []
    };

    const onCreateCustomPack = vi.fn().mockResolvedValue(undefined);
    const onApplyLayout = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      React.createElement(HobbyOnboardingModal, {
        open: true,
        isFirstVisit: true,
        profile,
        enabledPacks: ['core-focus', 'pack-fitness'],
        allPacks: [coreFocusPack, fitnessPack],
        onClose,
        onCreateCustomPack,
        onApplyLayout
      })
    );

    expect(screen.getByRole('dialog', { name: '个人爱好与专属看板定制' })).toBeTruthy();

    // Pick a niche hobby (精品手冲咖啡 -> hobby-pourover)
    fireEvent.click(screen.getByText('精品手冲咖啡'));

    // Add a freeform custom hobby
    const input = screen.getByPlaceholderText(/没有你的爱好/);
    fireEvent.change(input, { target: { value: '公路车骑行' } });
    fireEvent.click(screen.getByText(/加入爱好/));
    expect(screen.getByText('公路车骑行')).toBeTruthy();

    // Submit board generation
    fireEvent.click(screen.getByText(/生成我的专属看板/));

    await vi.waitFor(() => {
      expect(onCreateCustomPack).toHaveBeenCalledTimes(2);
      expect(onApplyLayout).toHaveBeenCalledTimes(1);
    });

    const createdIds = onCreateCustomPack.mock.calls.map((c) => c[0].id);
    expect(createdIds).toContain('hobby-pourover');
    expect(createdIds.some((id: string) => id.startsWith('hobby-'))).toBe(true);

    const layoutPatch = onApplyLayout.mock.calls[0][0];
    expect(layoutPatch).not.toHaveProperty('activeTheme');
    expect(layoutPatch.enabledPacks).toContain('core-focus');
    expect(layoutPatch.enabledPacks).toContain('pack-fitness');
    expect(layoutPatch.enabledPacks).toContain('hobby-pourover');
    expect(Array.isArray(layoutPatch.bentoCards)).toBe(true);
    expect(layoutPatch.bentoCards.length).toBeGreaterThanOrEqual(4);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('BentoGrid supports drag-and-drop card reordering and grid edit mode resize/move', async () => {
    const packA: ResolvedPack = {
      manifest: PackManifestSchema.parse({
        id: 'core-focus',
        name: '今日主焦',
        category: 'core',
        icon: '🎯',
        accentToken: 'coral',
        description: '核心聚焦',
        cards: [
          {
            id: 'card-a',
            title: '第一张卡片',
            mold: 'markdown-note',
            dataFile: 'card-a.md',
            defaultSize: '1x1',
            homeFeatured: true
          }
        ]
      }),
      source: 'core',
      cards: [
        {
          id: 'card-a',
          title: '第一张卡片',
          mold: 'markdown-note',
          dataFile: 'card-a.md',
          defaultSize: '1x1',
          homeFeatured: true,
          data: { title: '第一张卡片', tags: [], content: 'A 内容' }
        }
      ]
    };

    const packB: ResolvedPack = {
      manifest: PackManifestSchema.parse({
        id: 'pack-learning',
        name: '学习包',
        category: 'official',
        icon: '📚',
        accentToken: 'indigo',
        description: '学习记录',
        cards: [
          {
            id: 'card-b',
            title: '第二张卡片',
            mold: 'markdown-note',
            dataFile: 'card-b.md',
            defaultSize: '2x1',
            homeFeatured: true
          }
        ]
      }),
      source: 'official',
      cards: [
        {
          id: 'card-b',
          title: '第二张卡片',
          mold: 'markdown-note',
          dataFile: 'card-b.md',
          defaultSize: '2x1',
          homeFeatured: true,
          data: { title: '第二张卡片', tags: [], content: 'B 内容' }
        }
      ]
    };

    const layout = LayoutSchema.parse({
      schemaVersion: '1.1.0',
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: ['core-focus', 'pack-learning'],
      bentoCards: [
        { packId: 'core-focus', cardId: 'card-a', size: '1x1', order: 0, hidden: false },
        { packId: 'pack-learning', cardId: 'card-b', size: '2x1', order: 1, hidden: false }
      ]
    });

    const onUpdateLayout = vi.fn().mockResolvedValue(undefined);

    const { container } = render(
      React.createElement(BentoGrid, {
        layout,
        packs: [packA, packB],
        synergyHints: [],
        onSelectPack: vi.fn(),
        onToggleItem: vi.fn().mockResolvedValue(undefined),
        onUpdateLayout,
        onOpenPackManager: vi.fn(),
        onOpenHobbyStudio: vi.fn()
      })
    );

    const cards = container.querySelectorAll('.bento-card');
    expect(cards).toHaveLength(2);

    // Mock 3-column grid bounding boxes: card-a (1x1 col 1) and card-b (2x1 cols 2-3)
    vi.spyOn(cards[0], 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 320,
      bottom: 280,
      width: 320,
      height: 280,
      toJSON: () => ({})
    });
    vi.spyOn(cards[1], 'getBoundingClientRect').mockReturnValue({
      x: 344,
      y: 0,
      left: 344,
      top: 0,
      right: 1008,
      bottom: 280,
      width: 664,
      height: 280,
      toJSON: () => ({})
    });

    // Real pointer drag from card 0 onto card 1 (jsdom lacks native PointerEvent clientX, so use MouseEvent)
    fireEvent(
      cards[0],
      new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 80 })
    );
    fireEvent(
      window,
      new MouseEvent('pointermove', { bubbles: true, clientX: 120, clientY: 80 })
    );
    expect(container.querySelector('.cz-drag-floating-card')).not.toBeNull();
    expect(cards[0].classList.contains('is-drop-slot')).toBe(true);

    fireEvent(
      window,
      new MouseEvent('pointermove', { bubbles: true, clientX: 700, clientY: 100 })
    );
    fireEvent(
      window,
      new MouseEvent('pointerup', { bubbles: true, clientX: 700, clientY: 100 })
    );

    await vi.waitFor(() => {
      expect(onUpdateLayout).toHaveBeenCalledTimes(1);
    });
    const reordered = onUpdateLayout.mock.calls[0][0].bentoCards;
    expect(reordered[0]).toMatchObject({ packId: 'pack-learning', cardId: 'card-b', order: 0 });
    expect(reordered[1]).toMatchObject({ packId: 'core-focus', cardId: 'card-a', order: 1 });

    // Enter Grid Edit Mode and resize card-a from 1x1 to 2x1
    fireEvent.click(screen.getByText(/网格编排/));
    expect(container.querySelector('.cz-grid-blueprint-overlay')).not.toBeNull();
    expect(screen.getByText('网格编排模式')).toBeTruthy();

    const firstCardToolbar = within(cards[0] as HTMLElement);
    fireEvent.click(firstCardToolbar.getByRole('button', { name: '2×1' }));

    await vi.waitFor(() => {
      expect(onUpdateLayout).toHaveBeenCalledTimes(2);
    });
    expect(onUpdateLayout.mock.calls[1][0].bentoCards[0]).toMatchObject({
      packId: 'core-focus',
      cardId: 'card-a',
      size: '2x1'
    });
  });

  it('applies unified studio aesthetic grammar to custom packs in BentoGrid without regressing official packs', () => {
    const customManifest = PackManifestSchema.parse({
      id: 'hobby-espresso',
      name: '手冲实验室',
      category: 'custom',
      icon: '☕',
      accentToken: 'amber',
      description: '日常冲煮与豆单',
      aesthetic: {
        style: 'atelier',
        badgeLabel: '咖啡志',
        layoutPreset: 'balanced'
      },
      cards: [
        {
          id: 'beans',
          title: '当季豆单',
          subtitle: '浅烘单品为主',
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
      manifest: customManifest,
      source: 'custom',
      cards: [
        {
          id: 'beans',
          title: '当季豆单',
          subtitle: '浅烘单品为主',
          mold: 'gallery-shelf',
          dataFile: 'beans.json',
          defaultSize: '2x1',
          homeFeatured: true,
          data: { columns: 2, items: [] }
        }
      ]
    };

    const layout = LayoutSchema.parse({
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: ['hobby-espresso'],
      bentoCards: [
        { packId: 'hobby-espresso', cardId: 'beans', size: '2x1', order: 0, hidden: false }
      ]
    });

    const { container } = render(
      React.createElement(BentoGrid, {
        layout,
        packs: [customPack],
        synergyHints: [],
        onSelectPack: vi.fn(),
        onToggleItem: vi.fn()
      })
    );

    const cardEl = container.querySelector('.bento-card.is-custom-module');
    expect(cardEl).toBeTruthy();
    expect(cardEl?.getAttribute('data-pack-category')).toBe('custom');
    expect(cardEl?.getAttribute('data-aesthetic-style')).toBe('atelier');
    expect(cardEl?.getAttribute('data-card-tone')).toBe('accent');
    expect(cardEl?.querySelector('.bento-card-accent-bar.is-custom-bar')).toBeTruthy();
    const emblem = cardEl?.querySelector('.pack-icon.is-custom-emblem');
    expect(emblem?.getAttribute('data-icon-id')).toBe('coffee');
    expect(emblem?.querySelector('svg')).toBeTruthy();
    expect(emblem?.textContent).toBe('');
    expect(cardEl?.querySelector('.bento-card-eyebrow')?.textContent).toBe('风味档案');
    expect(cardEl?.querySelector('.bento-card-custom-badge')?.textContent).toBe('咖啡志');
    expect(cardEl?.querySelector('.bento-card-mold-pill')?.textContent).toBe('橱窗');
    expect(cardEl?.querySelector('.cz-mold-empty.is-custom-empty')).toBeTruthy();
  });
});
