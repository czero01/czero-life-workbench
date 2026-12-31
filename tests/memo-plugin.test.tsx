import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createMcpStoreContext,
  manageLayout,
  upsertCardData
} from '../core/mcp-server/store.js';
import { MemoCardMold, MoldRenderer, getGalleryShelfProfile } from '../core/molds/index.js';
import {
  PluginManifestSchema,
  ensureMinimalSpace,
  pluginToPackManifest,
  resolveRepoRoot,
  type GalleryShelfPayload,
  type ResolvedCard,
  type ResolvedPack,
  type ResolvedPlugin
} from '../core/schema/index.js';
import { MemoWorkspace } from '../core/web/src/components/memo/MemoWorkspace.js';
import { buildMemoAgentPrompt } from '../core/web/src/components/memo/memoPrompts.js';

const REPO_ROOT = resolveRepoRoot();
const tempDirs: string[] = [];

async function makeTempDir(prefix = 'czero-memo-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildSampleMemoData(): GalleryShelfPayload {
  return {
    title: '备忘录',
    columns: 2,
    items: [
      {
        id: 'memo-pinned-1',
        title: '每周三团队同步固定议程',
        subtitle: '重点对齐阻塞点与下周排期',
        status: '会议',
        pinned: true,
        archived: false,
        source: '飞书导入',
        comment: '### 固定议题\n- 回顾上周承诺\n- 核对本周关键交付',
        tags: ['例会', '排期'],
        createdAt: '2026-12-28T08:00:00.000Z',
        updatedAt: '2026-12-30T10:00:00.000Z'
      },
      {
        id: 'memo-contact-1',
        title: '林远航 · 产品合作伙伴',
        subtitle: '爱喝美式，喜欢先看结论',
        status: '人脉',
        pinned: false,
        archived: false,
        source: '口述录入',
        comment: '下次见面聊联名排期，注意提前准备一页摘要。',
        tags: ['合作', '人脉'],
        createdAt: '2026-12-29T09:00:00.000Z',
        updatedAt: '2026-12-31T08:00:00.000Z'
      },
      {
        id: 'memo-archived-1',
        title: '去年年终总结草稿',
        status: '日常',
        pinned: false,
        archived: true,
        source: '手动记录',
        comment: '已完成归档。',
        tags: ['归档'],
        createdAt: '2025-12-20T09:00:00.000Z',
        updatedAt: '2025-12-20T09:00:00.000Z'
      }
    ]
  };
}

async function buildResolvedMemoFixture(data: GalleryShelfPayload): Promise<{
  plugin: ResolvedPlugin;
  pack: ResolvedPack;
}> {
  const raw = JSON.parse(
    await fs.readFile(path.join(REPO_ROOT, 'plugins', 'core-memo', 'plugin.json'), 'utf-8')
  );
  const manifest = PluginManifestSchema.parse(raw);
  const packManifest = pluginToPackManifest(manifest, 'official')!;

  const plugin: ResolvedPlugin = {
    id: manifest.id,
    source: 'official',
    category: 'official',
    enabled: true,
    manifest,
    effectiveNav: 'pack',
    effectiveNavLabel: manifest.slots.navLabel ?? manifest.name,
    effectiveWorkspace: {
      kind: 'builtin',
      builtinKey: 'memo-board',
      useProxy: false,
      allowPopups: true,
      allowForms: true,
      allowDownloads: true
    },
    workspaceSrc: null,
    externalUrl: null,
    ingestEndpoint: '/api/plugins/core-memo/ingest',
    healthEndpoint: '/api/plugins/core-memo/health',
    hasIngestToken: false,
    cardCount: 1,
    editable: false
  };

  const cardDef = packManifest.cards[0];
  const card: ResolvedCard = {
    ...cardDef,
    data
  };

  const pack: ResolvedPack = {
    manifest: packManifest,
    source: 'official',
    cards: [card]
  };

  return { plugin, pack };
}

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('core-memo official plugin & MCP contract', () => {
  it('replaces core-people-crm with core-memo and supports MCP append with long Markdown body & memo metadata', async () => {
    // Verify legacy core-people-crm directory is completely removed
    await expect(
      fs.access(path.join(REPO_ROOT, 'plugins', 'core-people-crm'))
    ).rejects.toThrow();

    const spaceDir = await makeTempDir();
    await ensureMinimalSpace(REPO_ROOT, spaceDir);
    const ctx = createMcpStoreContext({ repoRoot: REPO_ROOT, spaceDir });

    try {
      const enabled = await manageLayout(ctx, { enablePacks: ['core-memo'] });
      expect(enabled.ok).toBe(true);

      const longBody = '这是来自飞书云文档导入的详细会议备忘。'.repeat(25);
      expect(longBody.length).toBeGreaterThan(400);

      const res = await upsertCardData(ctx, {
        packId: 'core-memo',
        cardId: 'memo-list',
        operation: 'append',
        payload: {
          items: [
            {
              id: 'memo-imp-20261231-01',
              title: '飞书导入 · 季度产品复盘',
              subtitle: '保留 3 条核心经验',
              status: '会议',
              comment: longBody,
              tags: ['飞书', '复盘'],
              pinned: true,
              archived: false,
              source: '飞书导入',
              createdAt: '2026-12-31T10:00:00.000Z',
              updatedAt: '2026-12-31T10:00:00.000Z'
            }
          ]
        }
      });
      expect(res.ok).toBe(true);

      const stored = JSON.parse(
        await fs.readFile(path.join(spaceDir, 'data', 'core-memo', 'memo-list.json'), 'utf-8')
      ) as GalleryShelfPayload;

      const added = stored.items.find((i) => i.id === 'memo-imp-20261231-01');
      expect(added).toBeTruthy();
      expect(added?.pinned).toBe(true);
      expect(added?.source).toBe('飞书导入');
      expect(added?.comment).toBe(longBody);
    } finally {
      ctx.close?.();
    }
  });

  it('provides memo-native domain profile with zero book/movie/showcase wording', () => {
    const profile = getGalleryShelfProfile('core-memo', 'memo-list');
    expect(profile.emptyText).not.toContain('书影');
    expect(profile.emptyText).not.toContain('橱窗');
    expect(profile.titlePlaceholder).not.toContain('书名');
    expect(profile.titlePlaceholder).not.toContain('影片');
    expect(profile.statusOptions).toContain('日常');
    expect(profile.statusOptions).toContain('人脉');
  });
});

describe('MemoCardMold homepage card', () => {
  it('renders via MoldRenderer with quick-add, pinned-first order, and zero showcase copy', async () => {
    const onMutateCard = vi.fn().mockResolvedValue(undefined);
    const data = buildSampleMemoData();

    render(
      <MoldRenderer
        packId="core-memo"
        compact
        card={{
          id: 'memo-list',
          title: '备忘录',
          mold: 'gallery-shelf',
          dataFile: 'memo-list.json',
          defaultSize: '2x1',
          homeFeatured: true,
          data
        }}
        onMutateCard={onMutateCard}
      />
    );

    // Must not show book/movie/showcase wording
    expect(document.body.textContent).not.toContain('橱窗');
    expect(document.body.textContent).not.toContain('书影');

    // Pinned item renders before unpinned, archived item is excluded from home preview
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('每周三团队同步固定议程');
    expect(rows[1].textContent).toContain('林远航 · 产品合作伙伴');

    // Inline quick-add
    fireEvent.change(screen.getByLabelText('备忘分类'), { target: { value: '事项' } });
    fireEvent.change(screen.getByLabelText('快速记录备忘'), {
      target: { value: '明天上午去寄快递' }
    });
    fireEvent.click(screen.getByLabelText('保存备忘'));

    await waitFor(() => {
      expect(onMutateCard).toHaveBeenCalledTimes(1);
    });
    const [packId, cardId, op, nextPayload] = onMutateCard.mock.calls[0] as [
      string,
      string,
      string,
      GalleryShelfPayload
    ];
    expect(packId).toBe('core-memo');
    expect(cardId).toBe('memo-list');
    expect(op).toBe('replace');
    expect(nextPayload.items[0].title).toBe('明天上午去寄快递');
    expect(nextPayload.items[0].status).toBe('事项');
    expect(nextPayload.items[0].source).toBe('首页速记');
  });

  it('shows clean memo empty state when there are no items', () => {
    render(
      <MemoCardMold
        packId="core-memo"
        cardId="memo-list"
        compact
        data={{ title: '备忘录', columns: 2, items: [] }}
      />
    );

    expect(screen.getByText('还没有备忘记录')).toBeTruthy();
    expect(document.body.textContent).not.toContain('橱窗');
    expect(document.body.textContent).not.toContain('书影');
  });
});

describe('MemoWorkspace builtin workspace & one-click Agent copy prompts', () => {
  it('collapses optional fields by default, filters/edits memos, splits into focus todo, and creates memos via confirm-to-dismiss modal', async () => {
    const onMutateCard = vi.fn().mockResolvedValue(undefined);
    const onSplitToFocus = vi.fn().mockResolvedValue(undefined);
    const { plugin, pack } = await buildResolvedMemoFixture(buildSampleMemoData());

    render(
      <MemoWorkspace
        plugin={plugin}
        pack={pack}
        variant="cabin"
        onMutateCard={onMutateCard}
        actionContext={{ onSplitToFocus }}
      />
    );

    // Optional fields in detail editor are collapsed by default
    expect(screen.queryByLabelText('备忘标签')).toBeNull();
    expect(screen.queryByLabelText('备忘摘要')).toBeNull();
    expect(screen.queryByLabelText('备忘来源')).toBeNull();

    // Expanding optional fields reveals tags, summary, and source
    const detailOptionalToggle = screen.getByRole('button', { name: /更多选填项/ });
    expect(detailOptionalToggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(detailOptionalToggle);
    expect(detailOptionalToggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByLabelText('备忘标签')).toBeTruthy();
    expect(screen.getByLabelText('备忘摘要')).toBeTruthy();
    expect(screen.getByLabelText('备忘来源')).toBeTruthy();

    // Filter to 人脉
    const categoryBar = screen.getByRole('group', { name: '备忘分类筛选' });
    fireEvent.click(within(categoryBar).getByRole('button', { name: /人脉/ }));
    expect(screen.getByText('林远航 · 产品合作伙伴')).toBeTruthy();
    expect(screen.queryByText('每周三团队同步固定议程')).toBeNull();

    // Selecting another memo resets optional fields back to collapsed
    fireEvent.click(screen.getByText('林远航 · 产品合作伙伴'));
    expect(screen.queryByLabelText('备忘标签')).toBeNull();

    // Split selected memo to focus
    fireEvent.click(screen.getByRole('button', { name: /转入待办/ }));
    await waitFor(() => {
      expect(onSplitToFocus).toHaveBeenCalledWith({
        title: '林远航 · 产品合作伙伴',
        subtitle: '爱喝美式，喜欢先看结论'
      });
    });

    // Preview mode renders a clean reading view without form inputs
    fireEvent.click(screen.getByRole('tab', { name: /预览/ }));
    expect(screen.getByLabelText('备忘正文预览')).toBeTruthy();
    expect(screen.queryByLabelText('备忘标题')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /编辑/ }));

    // Switch to 已归档 view
    fireEvent.click(within(categoryBar).getByRole('button', { name: /已归档/ }));
    expect(screen.getByText('去年年终总结草稿')).toBeTruthy();

    // Click "+ 新建备忘" -> opens modal dialog with optional fields collapsed by default
    fireEvent.click(screen.getByRole('button', { name: /新建备忘/ }));
    const dialog = screen.getByRole('dialog', { name: '新建备忘' });
    expect(within(dialog).queryByLabelText('新建备忘标签')).toBeNull();
    expect(within(dialog).queryByLabelText('新建备忘摘要')).toBeNull();
    expect(within(dialog).queryByLabelText('新建备忘来源')).toBeNull();

    // Submitting with empty title shows inline validation and keeps modal open
    fireEvent.click(within(dialog).getByRole('button', { name: /确认新建/ }));
    expect(within(dialog).getByRole('alert').textContent).toContain('请先填写备忘标题');
    expect(screen.getByRole('dialog', { name: '新建备忘' })).toBeTruthy();

    // Expand optional fields inside modal, fill memo fields, and confirm
    fireEvent.click(within(dialog).getByRole('button', { name: /更多选填项/ }));
    expect(within(dialog).getByLabelText('新建备忘标签')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('新建备忘标题'), {
      target: { value: '下周出差打包清单' }
    });
    fireEvent.change(within(dialog).getByLabelText('新建备忘正文'), {
      target: { value: '- 身份证与充电器\n- 转换插头' }
    });
    fireEvent.change(within(dialog).getByLabelText('新建备忘标签'), {
      target: { value: '出差 清单' }
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /确认新建/ }));

    await waitFor(() => {
      expect(onMutateCard).toHaveBeenCalled();
      // Modal disappears after confirm succeeds
      expect(screen.queryByRole('dialog', { name: '新建备忘' })).toBeNull();
    });
    const lastPayload = onMutateCard.mock.calls.at(-1)?.[3] as GalleryShelfPayload;
    expect(lastPayload.items[0].title).toBe('下周出差打包清单');
    expect(lastPayload.items[0].comment).toContain('转换插头');
    expect(lastPayload.items[0].tags).toEqual(['出差', '清单']);
  });

  it('exposes the unified top-right 2-button AI bar in cabin mode and copies single+multi+platform-import prompt in one click', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    });

    const onTriggerQuickPrompt = vi.fn();
    const { plugin, pack } = await buildResolvedMemoFixture(buildSampleMemoData());
    render(
      <MemoWorkspace
        plugin={plugin}
        pack={pack}
        variant="cabin"
        onTriggerQuickPrompt={onTriggerQuickPrompt}
      />
    );

    const bar = screen.getByRole('region', { name: '备忘录 AI 快捷指令' });
    expect(within(bar).getAllByRole('button')).toHaveLength(2);
    fireEvent.click(within(bar).getByRole('button', { name: '复制提示词' }));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const copiedText = writeText.mock.calls[0][0] as string;
    expect(copiedText).toContain('苹果备忘录');
    expect(copiedText).toContain('飞书');
    expect(copiedText).toContain('workbench_upsert_data');
    expect(copiedText).toContain('packId: "core-memo"');
    expect(copiedText).toContain('cardId: "memo-list"');
    expect(copiedText).toContain('operation: "append"');

    fireEvent.click(within(bar).getByRole('button', { name: '贾维斯' }));
    expect(onTriggerQuickPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ packId: 'core-memo', promptId: 'memo-jarvis' })
    );

    // Verify Feishu prompt helper directly as well
    const feishuPrompt = buildMemoAgentPrompt('platform-import', { platformId: 'feishu' });
    expect(feishuPrompt).toContain('飞书文档 / 妙记');
    expect(feishuPrompt).toContain('飞书导入');
  });

  it('renders a single unified empty stage and opens the create modal with Escape/Cancel dismiss when there are 0 memos', async () => {
    const onMutateCard = vi.fn().mockResolvedValue(undefined);
    const { plugin, pack } = await buildResolvedMemoFixture({
      title: '备忘录',
      columns: 2,
      items: []
    });

    render(
      <MemoWorkspace
        plugin={plugin}
        pack={pack}
        variant="cabin"
        onMutateCard={onMutateCard}
      />
    );

    // Single unified empty stage — no split list/editor duplicate empty states, no 0-count filter bar
    expect(screen.getByLabelText('备忘录空状态')).toBeTruthy();
    expect(screen.getByText('备忘录还是空的')).toBeTruthy();
    expect(screen.queryByText(/选择一条备忘查看/)).toBeNull();
    expect(screen.queryByLabelText('备忘列表')).toBeNull();
    expect(screen.queryByRole('group', { name: '备忘分类筛选' })).toBeNull();

    // Clicking "新建第一条备忘" opens the create modal dialog over the empty stage
    fireEvent.click(screen.getByRole('button', { name: /新建第一条备忘/ }));
    const dialog = screen.getByRole('dialog', { name: '新建备忘' });
    expect(within(dialog).getByLabelText('新建备忘标题')).toBeTruthy();

    // Canceling closes the modal cleanly and returns to the unified empty stage
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog', { name: '新建备忘' })).toBeNull();
    expect(screen.getByLabelText('备忘录空状态')).toBeTruthy();

    // Re-open via topbar button and dismiss with Escape
    fireEvent.click(screen.getByRole('button', { name: /^新建备忘$/ }));
    expect(screen.getByRole('dialog', { name: '新建备忘' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '新建备忘' })).toBeNull();
  });
});
