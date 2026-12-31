// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MoldRenderer,
  addDaysToIsoDate,
  generateSafeId,
  getHeatmapCheckInStep,
  getSmartProgressStep,
  getTodayIsoDate,
  type MoldActionContext,
  type MoldMutationHandler
} from '../core/molds/index.js';
import {
  ChecklistPayloadSchema,
  CountdownAlertPayloadSchema,
  GalleryShelfPayloadSchema,
  HeatmapStreakPayloadSchema,
  MetricTrendPayloadSchema,
  ProgressRingPayloadSchema,
  RecipeStepsPayloadSchema,
  SAFE_ID_REGEX
} from '../core/schema/index.js';
import type {
  ChecklistPayload,
  CountdownAlertPayload,
  GalleryShelfPayload,
  HeatmapStreakPayload,
  MarkdownNotePayload,
  MetricTrendPayload,
  ProgressRingPayload,
  RecipeStepsPayload
} from '../core/schema/molds.js';
import type { ResolvedCard } from '../core/schema/workbench.js';

afterEach(() => {
  cleanup();
});

function makeCard<M extends ResolvedCard['mold']>(
  overrides: Partial<ResolvedCard<M>> & Pick<ResolvedCard<M>, 'id' | 'title' | 'mold' | 'data'>
): ResolvedCard<M> {
  return {
    dataFile: overrides.mold === 'markdown-note' ? `${overrides.id}.md` : `${overrides.id}.json`,
    defaultSize: '2x1',
    homeFeatured: true,
    ...overrides
  };
}

describe('Direct in-place mold editors & empty states (all 8 molds)', () => {
  it('generateSafeId always produces SAFE_ID_REGEX compliant slugs', () => {
    for (const prefix of ['item', 'group', 'evt', 'My Weird Prefix!!', '']) {
      const id = generateSafeId(prefix);
      expect(SAFE_ID_REGEX.test(id), `Generated invalid ID: ${id}`).toBe(true);
    }
  });

  describe('1. ChecklistCardMold', () => {
    it('renders clean empty state, supports quick-add with options, edit, delete, groups, clear completed, and toggle fallback', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const onNavigateTab = vi.fn();
      const parentClick = vi.fn();

      const emptyCard = makeCard({
        id: 'cross-source-actions',
        title: '跨源待办与跟进',
        mold: 'checklist-card',
        data: {
          showProgress: true,
          groups: [{ id: 'inbox', label: '待跟进', items: [] }]
        }
      });

      const { rerender } = render(
        <div onClick={parentClick}>
          <MoldRenderer
            packId="custom-followups"
            card={emptyCard}
            compact
            onMutateCard={onMutateCard}
            actionContext={{ onNavigateTab }}
          />
        </div>
      );

      // Quick-add with options in compact mode
      fireEvent.click(screen.getByLabelText('展开待办选项'));
      fireEvent.change(screen.getByLabelText('新待办优先级'), { target: { value: 'high' } });
      fireEvent.change(screen.getByLabelText('新待办时间'), { target: { value: '19:00' } });
      fireEvent.change(screen.getByLabelText('新待办备注'), { target: { value: '客户' } });
      fireEvent.change(screen.getByLabelText('添加待办'), { target: { value: '回复报价邮件' } });
      fireEvent.click(screen.getByLabelText('保存待办'));

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const [packArg, cardArg, opArg, payload1] = onMutateCard.mock.calls[0];
      expect(packArg).toBe('custom-followups');
      expect(cardArg).toBe('cross-source-actions');
      expect(opArg).toBe('replace');
      const parsed1 = ChecklistPayloadSchema.parse(payload1);
      expect(parsed1.groups[0].items).toHaveLength(1);
      expect(parsed1.groups[0].items[0]).toMatchObject({
        text: '回复报价邮件',
        checked: false,
        priority: 'high',
        due: '19:00',
        meta: '客户'
      });
      expect(SAFE_ID_REGEX.test(parsed1.groups[0].items[0].id)).toBe(true);
      expect(parentClick).not.toHaveBeenCalled();

      // Rerender in full mode with updated data, test toggle fallback -> edit -> add group -> clear completed -> delete
      const populatedCard = makeCard({
        id: 'cross-source-actions',
        title: '跨源待办与跟进',
        mold: 'checklist-card',
        data: parsed1
      });
      rerender(
        <MoldRenderer
          packId="custom-followups"
          card={populatedCard}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      // Toggle item falls back to onMutateCard when onToggleItem is omitted
      fireEvent.click(screen.getByRole('checkbox'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      const toggled = ChecklistPayloadSchema.parse(onMutateCard.mock.calls[1][3]);
      expect(toggled.groups[0].items[0].checked).toBe(true);

      // Inline edit item
      fireEvent.click(screen.getByLabelText('编辑 回复报价邮件'));
      fireEvent.change(screen.getByLabelText('编辑待办内容'), {
        target: { value: '确认最终报价并回邮' }
      });
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(3));
      const edited = ChecklistPayloadSchema.parse(onMutateCard.mock.calls[2][3]);
      expect(edited.groups[0].items[0].text).toBe('确认最终报价并回邮');

      // Add a second group
      fireEvent.click(screen.getByRole('button', { name: '添加分组' }));
      fireEvent.change(screen.getByLabelText('新分组名称'), { target: { value: '本周跟进' } });
      fireEvent.click(screen.getByRole('button', { name: '确定' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(4));
      const withTwoGroups = ChecklistPayloadSchema.parse(onMutateCard.mock.calls[3][3]);
      expect(withTwoGroups.groups).toHaveLength(2);
      expect(SAFE_ID_REGEX.test(withTwoGroups.groups[1].id)).toBe(true);

      // Rerender with 2 groups & 1 completed item, test clear completed & delete group
      const completedData: ChecklistPayload = {
        ...withTwoGroups,
        groups: [
          {
            ...withTwoGroups.groups[0],
            items: [{ ...withTwoGroups.groups[0].items[0], checked: true }]
          },
          withTwoGroups.groups[1]
        ]
      };
      rerender(
        <MoldRenderer
          packId="custom-followups"
          card={makeCard({
            id: 'cross-source-actions',
            title: '跨源待办与跟进',
            mold: 'checklist-card',
            data: completedData
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /清理已完成/ }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(5));
      const cleared = ChecklistPayloadSchema.parse(onMutateCard.mock.calls[4][3]);
      expect(cleared.groups[0].items).toHaveLength(0);

      fireEvent.click(screen.getByLabelText('删除分组 本周跟进'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(6));
      const afterGroupDel = ChecklistPayloadSchema.parse(onMutateCard.mock.calls[5][3]);
      expect(afterGroupDel.groups).toHaveLength(1);
    });

    it('renders 3-column Kanban board on expanded core-focus/today-top3, supports drag-and-drop, column step move, per-column add, and status-synced toggle', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const initialData: ChecklistPayload = {
        title: '待办',
        showProgress: true,
        groups: [
          {
            id: 'todo',
            label: '待处理',
            items: [{ id: 'task-a', text: '设计看板交互', checked: false, priority: 'high' }]
          },
          { id: 'doing', label: '进行中', items: [] },
          { id: 'done', label: '已完成', items: [] }
        ]
      };

      const { rerender } = render(
        <MoldRenderer
          packId="core-focus"
          card={makeCard({
            id: 'today-top3',
            title: '待办',
            mold: 'checklist-card',
            data: initialData
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      expect(screen.getByRole('region', { name: '待办进度看板' })).toBeTruthy();
      expect(screen.getByRole('region', { name: '待处理分栏' })).toBeTruthy();
      expect(screen.getByRole('region', { name: '进行中分栏' })).toBeTruthy();
      expect(screen.getByRole('region', { name: '已完成分栏' })).toBeTruthy();

      // 1. One-click move from 待处理 -> 进行中
      fireEvent.click(screen.getByLabelText('移至进行中 设计看板交互'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const afterStepDoing = ChecklistPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
      expect(afterStepDoing.groups[0].items).toHaveLength(0);
      expect(afterStepDoing.groups[1].items).toHaveLength(1);
      expect(afterStepDoing.groups[1].items[0].checked).toBe(false);

      // 2. Drag-and-drop from 进行中 -> 已完成 automatically marks checked: true
      rerender(
        <MoldRenderer
          packId="core-focus"
          card={makeCard({
            id: 'today-top3',
            title: '待办',
            mold: 'checklist-card',
            data: afterStepDoing
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );
      const doneCol = screen.getByRole('region', { name: '已完成分栏' });
      fireEvent.drop(doneCol, {
        dataTransfer: {
          getData: () => JSON.stringify({ groupId: 'doing', itemId: 'task-a' })
        }
      });
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      const afterDropDone = ChecklistPayloadSchema.parse(onMutateCard.mock.calls[1][3]);
      expect(afterDropDone.groups[1].items).toHaveLength(0);
      expect(afterDropDone.groups[2].items).toHaveLength(1);
      expect(afterDropDone.groups[2].items[0].checked).toBe(true);

      // 3. Per-column quick add inside 进行中
      rerender(
        <MoldRenderer
          packId="core-focus"
          card={makeCard({
            id: 'today-top3',
            title: '待办',
            mold: 'checklist-card',
            data: afterDropDone
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );
      fireEvent.click(screen.getByLabelText('在进行中添加待办'));
      fireEvent.change(screen.getByLabelText('在进行中输入新待办'), {
        target: { value: '联调 MCP 接口' }
      });
      fireEvent.click(screen.getByRole('button', { name: '添加' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(3));
      const afterColAdd = ChecklistPayloadSchema.parse(onMutateCard.mock.calls[2][3]);
      expect(afterColAdd.groups[1].items[0].text).toBe('联调 MCP 接口');
      expect(afterColAdd.groups[1].items[0].checked).toBe(false);
    });
  });

  describe('2. MarkdownNoteMold', () => {
    it('treats duplicated title or empty string as empty, supports quick-capture and full markdown editing', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const dupTitleCard = makeCard({
        id: 'quick-inbox',
        title: '灵感速记收件箱',
        mold: 'markdown-note',
        data: {
          title: '灵感速记收件箱',
          content: '灵感速记收件箱',
          tags: []
        }
      });

      const { rerender } = render(
        <MoldRenderer
          packId="core-inbox"
          card={dupTitleCard}
          compact
          onMutateCard={onMutateCard}
        />
      );

      // Must NOT render duplicated title as body paragraph
      expect(screen.queryByText('灵感速记收件箱')).toBeNull();
      expect(screen.getByText(/还没有灵感记录/)).toBeTruthy();

      // Quick capture appends bullet cleanly
      fireEvent.change(screen.getByLabelText('记一条灵感'), {
        target: { value: '周末试做冷萃桂花拿铁' }
      });
      fireEvent.click(screen.getByLabelText('保存速记'));

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const captured = onMutateCard.mock.calls[0][3] as MarkdownNotePayload;
      expect(captured.content).toBe('- 周末试做冷萃桂花拿铁');

      // Full editor updates content, tags, mood, pinnedQuote, and clears content
      rerender(
        <MoldRenderer
          packId="core-inbox"
          card={makeCard({
            id: 'quick-inbox',
            title: '灵感速记收件箱',
            mold: 'markdown-note',
            data: captured
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByLabelText('编辑笔记'));
      fireEvent.change(screen.getByLabelText('Markdown 正文'), {
        target: { value: '## 灵感\n- 尝试浅烘埃塞豆' }
      });
      fireEvent.change(screen.getByLabelText('标签'), { target: { value: '咖啡 #灵感' } });
      fireEvent.change(screen.getByLabelText('心境'), { target: { value: '好奇' } });
      fireEvent.change(screen.getByLabelText('置顶金句'), { target: { value: '慢慢来比较快' } });
      fireEvent.click(screen.getByRole('button', { name: '保存' }));

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      const saved = onMutateCard.mock.calls[1][3] as MarkdownNotePayload;
      expect(saved.content).toBe('## 灵感\n- 尝试浅烘埃塞豆');
      expect(saved.tags).toEqual(['咖啡', '灵感']);
      expect(saved.mood).toBe('好奇');
      expect(saved.pinnedQuote).toBe('慢慢来比较快');

      // Clear content
      rerender(
        <MoldRenderer
          packId="core-inbox"
          card={makeCard({
            id: 'quick-inbox',
            title: '灵感速记收件箱',
            mold: 'markdown-note',
            data: saved
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );
      fireEvent.click(screen.getByLabelText('编辑笔记'));
      fireEvent.click(screen.getByRole('button', { name: '清空内容' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(3));
      expect((onMutateCard.mock.calls[2][3] as MarkdownNotePayload).content).toBe('');
    });

    it('supports deleting individual bullet items while preserving headings, other items, and metadata', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const initialData: MarkdownNotePayload = {
        title: '灵感记录',
        content: '## 闪念\n- 123123\n- **重点**想法\n- 123123',
        tags: ['灵感'],
        mood: '专注',
        pinnedQuote: '先记下来'
      };

      const { rerender } = render(
        <MoldRenderer
          packId="core-inbox"
          card={makeCard({
            id: 'quick-inbox',
            title: '灵感记录',
            mold: 'markdown-note',
            data: initialData
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      // Delete the second duplicate item ("123123") by exact line index
      const dupDeleteButtons = screen.getAllByLabelText('删除 123123');
      expect(dupDeleteButtons).toHaveLength(2);
      fireEvent.click(dupDeleteButtons[1]);

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const afterFirstDelete = onMutateCard.mock.calls[0][3] as MarkdownNotePayload;
      expect(afterFirstDelete.content).toBe('## 闪念\n- 123123\n- **重点**想法');
      expect(afterFirstDelete.tags).toEqual(['灵感']);
      expect(afterFirstDelete.mood).toBe('专注');
      expect(afterFirstDelete.pinnedQuote).toBe('先记下来');

      // Delete markdown-formatted bullet item using plain-text aria-label
      rerender(
        <MoldRenderer
          packId="core-inbox"
          card={makeCard({
            id: 'quick-inbox',
            title: '灵感记录',
            mold: 'markdown-note',
            data: afterFirstDelete
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );
      fireEvent.click(screen.getByLabelText('删除 重点想法'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      const afterSecondDelete = onMutateCard.mock.calls[1][3] as MarkdownNotePayload;
      expect(afterSecondDelete.content).toBe('## 闪念\n- 123123');

      // Deleting the sole bullet item resets content to empty string
      rerender(
        <MoldRenderer
          packId="core-inbox"
          card={makeCard({
            id: 'quick-inbox',
            title: '灵感记录',
            mold: 'markdown-note',
            data: {
              title: '灵感记录',
              content: '- 123123',
              tags: []
            }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );
      fireEvent.click(screen.getByLabelText('删除 123123'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(3));
      expect((onMutateCard.mock.calls[2][3] as MarkdownNotePayload).content).toBe('');

      // Read-only mode hides delete buttons
      rerender(
        <MoldRenderer
          packId="core-inbox"
          card={makeCard({
            id: 'quick-inbox',
            title: '灵感记录',
            mold: 'markdown-note',
            data: {
              title: '灵感记录',
              content: '- 123123',
              tags: []
            }
          })}
          compact={false}
        />
      );
      expect(screen.queryByLabelText('删除 123123')).toBeNull();
    });
  });

  describe('3. HeatmapStreakMold', () => {
    it('handles empty state, +1 check-in with streak recalculation, cell editing, and target settings', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const emptyData: HeatmapStreakPayload = {
        unitLabel: '次',
        currentStreak: 0,
        bestStreak: 0,
        targetPerDay: 1,
        entries: []
      };

      const { rerender } = render(
        <MoldRenderer
          packId="pack-fitness"
          card={makeCard({
            id: 'workout-streak',
            title: '训练热力图',
            mold: 'heatmap-streak',
            data: emptyData
          })}
          compact
          onMutateCard={onMutateCard}
        />
      );

      expect(screen.getByText(/还没有打卡记录/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '+1 今日打卡' }));

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const checkedIn = HeatmapStreakPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
      const todayIso = getTodayIsoDate();
      expect(checkedIn.currentStreak).toBe(1);
      expect(checkedIn.bestStreak).toBe(1);
      expect(checkedIn.entries).toEqual([
        { date: todayIso, count: 1, level: 3 }
      ]);

      // Full mode: click cell to edit count & note, then edit target/unit
      rerender(
        <MoldRenderer
          packId="pack-fitness"
          card={makeCard({
            id: 'workout-streak',
            title: '训练热力图',
            mold: 'heatmap-streak',
            data: checkedIn
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByRole('listitem'));
      fireEvent.click(screen.getByLabelText('增加次数'));
      fireEvent.change(screen.getByLabelText('当日打卡备注'), {
        target: { value: '力量训练 45 分钟' }
      });
      fireEvent.click(screen.getByRole('button', { name: '保存' }));

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      const editedCell = HeatmapStreakPayloadSchema.parse(onMutateCard.mock.calls[1][3]);
      expect(editedCell.entries[0]).toMatchObject({
        date: todayIso,
        count: 2,
        level: 4,
        note: '力量训练 45 分钟'
      });

      fireEvent.click(screen.getByRole('button', { name: '目标设置' }));
      fireEvent.change(screen.getByLabelText('每日目标值'), { target: { value: '4' } });
      fireEvent.change(screen.getByLabelText('计量单位'), { target: { value: '组' } });
      fireEvent.click(screen.getByRole('button', { name: '保存设置' }));

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(3));
      const updatedSettings = HeatmapStreakPayloadSchema.parse(onMutateCard.mock.calls[2][3]);
      expect(updatedSettings.targetPerDay).toBe(4);
      expect(updatedSettings.unitLabel).toBe('组');
    });
  });

  describe('4. ProgressRingMold', () => {
    it('supports +1/-1 steppers, settings edit, and milestone add/toggle/delete', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const baseData: ProgressRingPayload = {
        label: '本月阅读页数',
        current: 10,
        target: 100,
        unit: '页',
        variant: 'ring',
        milestones: [{ label: '起步', value: 10, reached: true }]
      };

      render(
        <MoldRenderer
          packId="pack-learning"
          card={makeCard({
            id: 'read-goal',
            title: '阅读进度',
            mold: 'progress-ring',
            data: baseData
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByLabelText('进度加 1'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      expect(ProgressRingPayloadSchema.parse(onMutateCard.mock.calls[0][3]).current).toBe(11);

      fireEvent.click(screen.getByLabelText('进度减 1'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      expect(ProgressRingPayloadSchema.parse(onMutateCard.mock.calls[1][3]).current).toBe(9);

      // Toggle milestone
      fireEvent.click(screen.getByRole('button', { name: '起步' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(3));
      expect(
        ProgressRingPayloadSchema.parse(onMutateCard.mock.calls[2][3]).milestones[0].reached
      ).toBe(false);

      // Add milestone
      fireEvent.click(screen.getByRole('button', { name: '添加里程碑' }));
      fireEvent.change(screen.getByLabelText('里程碑名称'), { target: { value: '过半' } });
      fireEvent.change(screen.getByLabelText('里程碑节点值'), { target: { value: '50' } });
      fireEvent.click(screen.getByRole('button', { name: '添加' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(4));
      const withMs = ProgressRingPayloadSchema.parse(onMutateCard.mock.calls[3][3]);
      expect(withMs.milestones).toHaveLength(2);
      expect(withMs.milestones[1]).toEqual({ label: '过半', value: 50, reached: false });

      // Delete milestone
      fireEvent.click(screen.getByLabelText('删除里程碑 起步'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(5));
      expect(ProgressRingPayloadSchema.parse(onMutateCard.mock.calls[4][3]).milestones).toHaveLength(0);

      // Edit settings
      fireEvent.click(screen.getByLabelText('编辑进度目标'));
      fireEvent.change(screen.getByLabelText('当前数值'), { target: { value: '45' } });
      fireEvent.change(screen.getByLabelText('目标数值'), { target: { value: '200' } });
      fireEvent.change(screen.getByLabelText('底部说明'), { target: { value: '每天 20 页' } });
      fireEvent.click(screen.getByRole('button', { name: '保存' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(6));
      const edited = ProgressRingPayloadSchema.parse(onMutateCard.mock.calls[5][3]);
      expect(edited).toMatchObject({ current: 45, target: 200, caption: '每天 20 页' });
    });
  });

  describe('5. RecipeStepsMold', () => {
    it('renders safe empty state, allows adding ingredients & steps from empty, toggles stock, and renumbers steps', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const emptyRecipe = {
        prepTimeMinutes: 15,
        tags: [],
        ingredients: [],
        steps: []
      } as unknown as RecipeStepsPayload;

      const { rerender } = render(
        <MoldRenderer
          packId="pack-chef"
          card={makeCard({
            id: 'dinner-recipe',
            title: '今日食谱',
            mold: 'recipe-steps',
            data: emptyRecipe
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      expect(screen.getByText(/还没有添加食材和步骤/)).toBeTruthy();

      // Add step directly from empty state
      fireEvent.click(screen.getByRole('button', { name: '添加步骤' }));
      fireEvent.change(screen.getByLabelText('步骤标题'), { target: { value: '腌制' } });
      fireEvent.change(screen.getByLabelText('步骤说明'), { target: { value: '鸡胸肉切片加黑胡椒' } });
      fireEvent.change(screen.getByLabelText('步骤耗时'), { target: { value: '10' } });
      fireEvent.click(screen.getAllByRole('button', { name: '添加步骤' }).at(-1)!);

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const withStep = RecipeStepsPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
      expect(withStep.steps).toEqual([
        { stepNumber: 1, title: '腌制', instruction: '鸡胸肉切片加黑胡椒', durationMinutes: 10 }
      ]);

      // Rerender with an ingredient and 2 steps, toggle ingredient stock and delete step 1
      const richRecipe: RecipeStepsPayload = {
        ...withStep,
        ingredients: [{ name: '鸡胸肉', amount: '200g', inStock: true }],
        steps: [
          withStep.steps[0],
          { stepNumber: 2, title: '煎熟', instruction: '中火两面各煎 3 分钟', durationMinutes: 6 }
        ]
      };
      rerender(
        <MoldRenderer
          packId="pack-chef"
          card={makeCard({
            id: 'dinner-recipe',
            title: '今日食谱',
            mold: 'recipe-steps',
            data: richRecipe
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByLabelText('切换 鸡胸肉 库存状态'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      expect(
        RecipeStepsPayloadSchema.parse(onMutateCard.mock.calls[1][3]).ingredients[0].inStock
      ).toBe(false);

      fireEvent.click(screen.getByLabelText('删除步骤 1'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(3));
      const afterDel = RecipeStepsPayloadSchema.parse(onMutateCard.mock.calls[2][3]);
      expect(afterDel.steps).toHaveLength(1);
      expect(afterDel.steps[0].stepNumber).toBe(1);
      expect(afterDel.steps[0].title).toBe('煎熟');
    });
  });

  describe('6. MetricTrendMold', () => {
    it('does not crash on empty points or 1 point, shows connector CTA on budget card, and supports adding/editing/deleting points', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const onNavigateTab = vi.fn();

      const emptyMetric = {
        metricName: '每周可变消费支出',
        unit: '元',
        chartType: 'bar' as const,
        points: []
      } as unknown as MetricTrendPayload;

      const { rerender } = render(
        <MoldRenderer
          packId="pack-finance"
          card={makeCard({
            id: 'monthly-budget',
            title: '月度预算水位',
            mold: 'metric-trend',
            data: emptyMetric
          })}
          compact={false}
          onMutateCard={onMutateCard}
          actionContext={{ onNavigateTab }}
        />
      );

      expect(screen.getByText(/还没有消费支出记录/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '导入账单数据源' }));
      expect(onNavigateTab).toHaveBeenCalledWith('connectors', { connectorId: 'calendar-bills' });

      // Add first point
      fireEvent.click(screen.getByRole('button', { name: '记录数据点' }));
      fireEvent.change(screen.getByLabelText('数据日期'), { target: { value: '12-29' } });
      fireEvent.change(screen.getByLabelText('数据数值'), { target: { value: '12' } });
      fireEvent.change(screen.getByLabelText('数据备注'), { target: { value: '首次同步' } });
      fireEvent.click(screen.getByRole('button', { name: '保存记录' }));

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const onePoint = MetricTrendPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
      expect(onePoint.points).toEqual([{ date: '12-29', value: 12, note: '首次同步' }]);

      // Render safely with 1 point in line mode
      rerender(
        <MoldRenderer
          packId="pack-fitness"
          card={makeCard({
            id: 'weight-trend',
            title: '体重变化',
            mold: 'metric-trend',
            data: { ...onePoint, chartType: 'line' }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );
      expect(screen.getByRole('img', { name: '每周可变消费支出趋势图' })).toBeTruthy();

      // Open point editor via accessible point button and edit/delete
      const pointTrigger = screen.getByRole('button', { name: '编辑数据点 12-29: 12 元' });
      fireEvent.click(pointTrigger);
      fireEvent.change(screen.getByLabelText('编辑数据数值'), { target: { value: '15' } });
      fireEvent.click(screen.getByRole('button', { name: '更新' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      expect(MetricTrendPayloadSchema.parse(onMutateCard.mock.calls[1][3]).points[0].value).toBe(15);

      fireEvent.click(pointTrigger);
      fireEvent.click(screen.getByRole('button', { name: '删除此点' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(3));
      expect((onMutateCard.mock.calls[2][3] as MetricTrendPayload).points).toHaveLength(0);

      // Update metric settings
      fireEvent.click(screen.getByRole('button', { name: '指标设置' }));
      fireEvent.change(screen.getByLabelText('指标名称'), { target: { value: '晨起体重' } });
      fireEvent.change(screen.getByLabelText('单位'), { target: { value: 'kg' } });
      fireEvent.change(screen.getByLabelText('目标参考线（可选）'), { target: { value: '65' } });
      fireEvent.click(screen.getByRole('button', { name: '保存设置' }));

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(4));
      const updated = MetricTrendPayloadSchema.parse(onMutateCard.mock.calls[3][3]);
      expect(updated).toMatchObject({ metricName: '晨起体重', unit: 'kg', targetValue: 65 });
    });
  });

  describe('7. GalleryShelfMold', () => {
    it('replaces AI-dependent empty copy, validates URLs, adds/edits/deletes items, and toggles columns', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const emptyShelf: GalleryShelfPayload = { columns: 2, items: [] };

      const { rerender } = render(
        <MoldRenderer
          packId="pack-learning"
          card={makeCard({
            id: 'book-shelf',
            title: '书影架',
            mold: 'gallery-shelf',
            data: emptyShelf
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      expect(screen.queryByText(/跟 AI 说/)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '添加第一条' }));

      // Rejects non-http URL
      fireEvent.change(screen.getByLabelText('名称 *'), { target: { value: '芯片战争' } });
      fireEvent.change(screen.getByLabelText('封面图片 URL'), {
        target: { value: 'javascript:alert(1)' }
      });
      fireEvent.click(screen.getByRole('button', { name: '添加到橱窗' }));
      expect(screen.getByRole('alert').textContent).toContain('http://');
      expect(onMutateCard).not.toHaveBeenCalled();

      // Accepts valid https URL
      fireEvent.change(screen.getByLabelText('封面图片 URL'), {
        target: { value: 'https://example.com/cover.png' }
      });
      fireEvent.change(screen.getByLabelText('评分 (0-5)'), { target: { value: '4.7' } });
      fireEvent.change(screen.getByLabelText('标签'), { target: { value: '科技 历史' } });
      fireEvent.click(screen.getByRole('button', { name: '添加到橱窗' }));

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const added = GalleryShelfPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
      expect(added.items).toHaveLength(1);
      expect(SAFE_ID_REGEX.test(added.items[0].id)).toBe(true);
      expect(added.items[0]).toMatchObject({
        title: '芯片战争',
        rating: 4.7,
        coverUrl: 'https://example.com/cover.png',
        tags: ['科技', '历史']
      });

      // Toggle columns & delete item
      rerender(
        <MoldRenderer
          packId="pack-learning"
          card={makeCard({
            id: 'book-shelf',
            title: '书影架',
            mold: 'gallery-shelf',
            data: added
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByLabelText('切换为 3 列展示'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      expect(GalleryShelfPayloadSchema.parse(onMutateCard.mock.calls[1][3]).columns).toBe(3);

      fireEvent.click(screen.getByLabelText('删除 芯片战争'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(3));
      expect(GalleryShelfPayloadSchema.parse(onMutateCard.mock.calls[2][3]).items).toHaveLength(0);
    });
  });

  describe('8. CountdownAlertMold', () => {
    it('renders safe empty state, creates events, and advances recurring cycleDays cleanly', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const emptyEvents = { events: [] } as unknown as CountdownAlertPayload;

      const { rerender } = render(
        <MoldRenderer
          packId="pack-pet"
          card={makeCard({
            id: 'pet-care',
            title: '养护倒计时',
            mold: 'countdown-alert',
            data: emptyEvents
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      expect(screen.getByText(/还没有倒计时提醒/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '添加倒计时' }));

      // Required fields are visible; optional fields are collapsed by default
      expect(screen.getByLabelText('事项名称 *')).toBeTruthy();
      expect(screen.getByLabelText('目标日期 *')).toBeTruthy();
      expect(screen.queryByLabelText('循环周期（天）')).toBeNull();
      expect(screen.queryByLabelText('重要级别')).toBeNull();
      expect(screen.queryByLabelText('分类')).toBeNull();
      expect(screen.queryByLabelText('备注')).toBeNull();

      const futureDate = addDaysToIsoDate(getTodayIsoDate(), 5);
      fireEvent.change(screen.getByLabelText('事项名称 *'), { target: { value: '体内外驱虫' } });
      fireEvent.change(screen.getByLabelText('目标日期 *'), { target: { value: futureDate } });

      // Expand optional fields on demand
      const toggleBtn = screen.getByRole('button', { name: /展开选填项/ });
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(toggleBtn);
      expect(screen.getByRole('button', { name: /收起选填项/ }).getAttribute('aria-expanded')).toBe(
        'true'
      );

      fireEvent.change(screen.getByLabelText('循环周期（天）'), { target: { value: '30' } });
      fireEvent.change(screen.getByLabelText('重要级别'), { target: { value: 'warning' } });
      fireEvent.click(screen.getAllByRole('button', { name: '添加倒计时' }).at(-1)!);

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const added = CountdownAlertPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
      expect(added.events).toHaveLength(1);
      expect(SAFE_ID_REGEX.test(added.events[0].id)).toBe(true);
      expect(added.events[0]).toMatchObject({
        label: '体内外驱虫',
        targetDate: futureDate,
        cycleDays: 30,
        severity: 'warning'
      });

      // Click "完成本周期" advances targetDate by 30 days
      rerender(
        <MoldRenderer
          packId="pack-pet"
          card={makeCard({
            id: 'pet-care',
            title: '养护倒计时',
            mold: 'countdown-alert',
            data: added
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: '完成本周期' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      const advanced = CountdownAlertPayloadSchema.parse(onMutateCard.mock.calls[1][3]);
      expect(advanced.events[0].targetDate).toBe(addDaysToIsoDate(futureDate, 30));

      // Edit & delete event: optional fields stay collapsed by default and display filled count badge
      fireEvent.click(screen.getByLabelText('编辑 体内外驱虫'));
      expect(screen.queryByLabelText('循环周期（天）')).toBeNull();
      const editToggle = screen.getByRole('button', { name: /展开选填项/ });
      expect(editToggle.getAttribute('aria-expanded')).toBe('false');
      expect(within(editToggle).getByText('已填 2 项')).toBeTruthy();

      fireEvent.change(screen.getByLabelText('事项名称 *'), { target: { value: '猫咪体内外驱虫' } });
      fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(3));
      expect(CountdownAlertPayloadSchema.parse(onMutateCard.mock.calls[2][3]).events[0].label).toBe(
        '猫咪体内外驱虫'
      );

      fireEvent.click(screen.getByLabelText('删除 体内外驱虫'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(4));
      expect((onMutateCard.mock.calls[3][3] as CountdownAlertPayload).events).toHaveLength(0);
    });

    it('allows saving directly with only required fields without expanding optional fields', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const futureDate = addDaysToIsoDate(getTodayIsoDate(), 14);

      render(
        <MoldRenderer
          packId="core-subscriptions"
          card={makeCard({
            id: 'renewal-calendar',
            title: '订阅与到期',
            mold: 'countdown-alert',
            data: { events: [] }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: '添加倒计时' }));
      expect(screen.getByLabelText('事项名称 *')).toBeTruthy();
      expect(screen.getByLabelText('目标日期 *')).toBeTruthy();
      expect(screen.queryByLabelText('循环周期（天）')).toBeNull();
      expect(screen.queryByLabelText('重要级别')).toBeNull();
      expect(screen.queryByLabelText('分类')).toBeNull();
      expect(screen.queryByLabelText('备注')).toBeNull();

      // Expand and collapse cleanly
      fireEvent.click(screen.getByRole('button', { name: /展开选填项/ }));
      expect(screen.getByLabelText('循环周期（天）')).toBeTruthy();
      expect(screen.getByLabelText('备注')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /收起选填项/ }));
      expect(screen.queryByLabelText('循环周期（天）')).toBeNull();

      // Save with only required fields
      fireEvent.change(screen.getByLabelText('事项名称 *'), { target: { value: '域名续费' } });
      fireEvent.change(screen.getByLabelText('目标日期 *'), { target: { value: futureDate } });
      fireEvent.click(screen.getAllByRole('button', { name: '添加倒计时' }).at(-1)!);

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const saved = CountdownAlertPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
      expect(saved.events).toHaveLength(1);
      expect(saved.events[0]).toMatchObject({
        label: '域名续费',
        targetDate: futureDate,
        severity: 'info'
      });
      expect(saved.events[0].cycleDays).toBeUndefined();
      expect(saved.events[0].category).toBeUndefined();
      expect(saved.events[0].note).toBeUndefined();
    });
  });

  it('MoldRenderer falls back to card.packId when packId prop is omitted', async () => {
    const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
    const cardWithPackId = Object.assign(
      makeCard({
        id: 'read-goal',
        title: '阅读进度',
        mold: 'progress-ring',
        data: {
          label: '阅读页数',
          current: 5,
          target: 20,
          unit: '页',
          variant: 'ring' as const,
          milestones: []
        }
      }),
      { packId: 'pack-learning' }
    );

    render(<MoldRenderer card={cardWithPackId} onMutateCard={onMutateCard} />);
    fireEvent.click(screen.getByLabelText('进度加 1'));
    await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
    expect(onMutateCard.mock.calls[0][0]).toBe('pack-learning');
    expect(onMutateCard.mock.calls[0][1]).toBe('read-goal');
  });

  describe('Wave 1 Domain-Aware Molds, Smart Steppers & Cross-Pack Synergy Hooks', () => {
    it('RecipeStepsMold adapts workout & pour-over terminology, hides empty 0m, applies split-plan skeleton, and pushes missing chef ingredients to grocery', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);

      // 1) Workout split-plan: hides 0m HUD when empty, uses workout terminology, applies clean 3-split skeleton
      const emptyWorkout: RecipeStepsPayload = {
        prepTimeMinutes: 0,
        tags: ['力量训练'],
        ingredients: [],
        steps: []
      };
      const { rerender } = render(
        <MoldRenderer
          packId="pack-fitness"
          card={makeCard({
            id: 'split-plan',
            title: '三分化训练计划',
            mold: 'recipe-steps',
            data: emptyWorkout
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      expect(screen.queryByText('0m')).toBeNull();
      expect(screen.getByRole('button', { name: '添加装备或补给' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '添加训练动作' })).toBeTruthy();
      expect(screen.queryByText(/添加食材/)).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: '套用三分化空框架' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const starterPayload = RecipeStepsPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
      expect(starterPayload.steps.map((s) => s.title)).toEqual([
        '热身激活',
        '主项复合动作',
        '收尾拉伸'
      ]);

      // 2a) Populated brew-guide with prepTimeMinutes === 0 must NOT render a 0m HUD box
      rerender(
        <MoldRenderer
          packId="hobby-pourover"
          card={makeCard({
            id: 'brew-guide',
            title: 'V60 萃取参数卡',
            mold: 'recipe-steps',
            data: {
              prepTimeMinutes: 0,
              tags: [],
              ingredients: [{ name: '耶加雪菲浅烘豆', amount: '15g', inStock: true }],
              steps: []
            }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );
      expect(screen.queryByText('0m')).toBeNull();
      expect(screen.queryByText('总萃取时长')).toBeNull();

      // 2b) Pour-over brew-guide: brew terminology and hides calories field
      const brewData: RecipeStepsPayload = {
        prepTimeMinutes: 3,
        calories: 5,
        servings: 1,
        tags: ['V60'],
        ingredients: [{ name: '浅烘埃塞豆', amount: '15g', inStock: true }],
        steps: [{ stepNumber: 1, title: '闷蒸', instruction: '注水 35g 闷蒸 35 秒', durationMinutes: 1 }]
      };
      rerender(
        <MoldRenderer
          packId="hobby-pourover"
          card={makeCard({
            id: 'brew-guide',
            title: 'V60 萃取参数卡',
            mold: 'recipe-steps',
            data: brewData
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      expect(screen.getByText('总萃取时长')).toBeTruthy();
      expect(screen.getByText('出品杯数')).toBeTruthy();
      expect(screen.getByText('1 杯')).toBeTruthy();
      expect(screen.getByText(/器具与用料/)).toBeTruthy();
      expect(screen.getByText('注水步骤')).toBeTruthy();
      expect(screen.queryByText('估算热量')).toBeNull();
      expect(screen.queryByText('5 kcal')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: '编辑信息' }));
      expect(screen.queryByLabelText(/热量/)).toBeNull();

      // 3) Chef tonight-recipe: nutrition constraints pill + push missing ingredients to grocery
      const onAddMissingIngredientsToGrocery = vi.fn().mockResolvedValue(2);
      const chefData: RecipeStepsPayload = {
        prepTimeMinutes: 15,
        calories: 460,
        servings: 1,
        tags: ['高蛋白'],
        ingredients: [
          { name: '鸡胸肉', amount: '180g', inStock: true },
          { name: '西兰花', amount: '150g', inStock: false },
          { name: '小番茄', amount: '6 颗', inStock: false }
        ],
        steps: [{ stepNumber: 1, title: '快煎', instruction: '少油两面煎熟', durationMinutes: 8 }]
      };
      rerender(
        <MoldRenderer
          packId="pack-chef"
          card={makeCard({
            id: 'tonight-recipe',
            title: '今晚主菜',
            mold: 'recipe-steps',
            data: chefData
          })}
          compact={false}
          onMutateCard={onMutateCard}
          actionContext={{
            onAddMissingIngredientsToGrocery,
            profileConstraints: {
              dailyCaloriesTarget: 1800,
              dailyProteinGramsTarget: 120,
              dietaryRestrictions: ['少油', '不吃香菜']
            }
          }}
        />
      );

      expect(screen.getByText('日热量 1800 kcal')).toBeTruthy();
      expect(screen.getByText('蛋白 120g')).toBeTruthy();
      expect(screen.getByText('忌口：少油 / 不吃香菜')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: '把 2 项缺料加入买菜清单' }));
      await waitFor(() => expect(onAddMissingIngredientsToGrocery).toHaveBeenCalledTimes(1));
      expect(onAddMissingIngredientsToGrocery).toHaveBeenCalledWith([
        { name: '西兰花', amount: '150g' },
        { name: '小番茄', amount: '6 颗' }
      ]);
      expect((await screen.findByRole('status')).textContent).toContain(
        '已将 2 项缺料加入买菜清单'
      );
    });

    it('ProgressRingMold uses unit-aware smart steps and supports inline quick delta input', async () => {
      expect(getSmartProgressStep('元', 3000)).toBe(100);
      expect(getSmartProgressStep('¥', 5000)).toBe(500);
      expect(getSmartProgressStep('RMB', 200)).toBe(10);
      expect(getSmartProgressStep('kcal', 1800)).toBe(100);
      expect(getSmartProgressStep('ml', 2000)).toBe(250);
      expect(getSmartProgressStep('g', 120)).toBe(10);
      expect(getSmartProgressStep('kg', 4)).toBe(0.5);
      expect(getSmartProgressStep('小时', 20)).toBe(0.5);
      expect(getSmartProgressStep('%', 100)).toBe(5);
      expect(getSmartProgressStep('分钟', 60)).toBe(15);
      expect(getSmartProgressStep('页', 100)).toBe(1);

      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);

      // Finance savings: target 3000 元 -> step 100 + inline "+ 存入"
      const { rerender } = render(
        <MoldRenderer
          packId="pack-finance"
          card={makeCard({
            id: 'wishlist-saving',
            title: '心愿基金',
            mold: 'progress-ring',
            data: {
              label: '我的心愿基金',
              current: 500,
              target: 3000,
              unit: '元',
              variant: 'bar',
              milestones: []
            }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByLabelText('进度加 100'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      expect(ProgressRingPayloadSchema.parse(onMutateCard.mock.calls[0][3]).current).toBe(600);

      fireEvent.change(screen.getByLabelText('快速存入数值'), { target: { value: '350' } });
      fireEvent.click(screen.getByRole('button', { name: '+ 存入' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      expect(ProgressRingPayloadSchema.parse(onMutateCard.mock.calls[1][3]).current).toBe(850);

      // Fitness kg: 0.5 + 0.5 = 1 (clean float rounding)
      rerender(
        <MoldRenderer
          packId="pack-fitness"
          card={makeCard({
            id: 'fat-loss-goal',
            title: '减重目标',
            mold: 'progress-ring',
            data: {
              label: '本周期减重目标',
              current: 0.5,
              target: 4,
              unit: 'kg',
              variant: 'ring',
              milestones: []
            }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByLabelText('进度加 0.5'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(3));
      expect(ProgressRingPayloadSchema.parse(onMutateCard.mock.calls[2][3]).current).toBe(1);

      // Guitar song mastery %: step 5 + "+ 累加"
      rerender(
        <MoldRenderer
          packId="hobby-guitar"
          card={makeCard({
            id: 'song-mastery',
            title: '曲目掌握',
            mold: 'progress-ring',
            data: {
              label: '指弹曲目',
              current: 20,
              target: 100,
              unit: '%',
              variant: 'bar',
              milestones: []
            }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByLabelText('进度加 5'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(4));
      expect(ProgressRingPayloadSchema.parse(onMutateCard.mock.calls[3][3]).current).toBe(25);

      fireEvent.change(screen.getByLabelText('快速累加数值'), { target: { value: '15' } });
      fireEvent.click(screen.getByRole('button', { name: '+ 累加' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(5));
      expect(ProgressRingPayloadSchema.parse(onMutateCard.mock.calls[4][3]).current).toBe(35);
    });

    it('GalleryShelfMold renders domain labels & status chips, cycles status on click, and splits learning items to focus', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const onSplitToFocus = vi.fn().mockResolvedValue(undefined);

      const { rerender } = render(
        <MoldRenderer
          packId="pack-learning"
          card={makeCard({
            id: 'media-shelf',
            title: '书影架',
            mold: 'gallery-shelf',
            data: {
              columns: 2,
              items: [
                {
                  id: 'book-1',
                  title: '置身事内',
                  subtitle: '兰小欢',
                  status: '在读',
                  tags: ['经济']
                }
              ]
            }
          })}
          compact={false}
          onMutateCard={onMutateCard}
          actionContext={{ onSplitToFocus }}
        />
      );

      // One-tap status cycle: 在读 -> 已读完
      fireEvent.click(screen.getByLabelText('切换 置身事内 状态（当前：在读）'));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      expect(GalleryShelfPayloadSchema.parse(onMutateCard.mock.calls[0][3]).items[0].status).toBe(
        '已读完'
      );

      // Split 25m to focus action
      fireEvent.click(screen.getByRole('button', { name: '拆 25m 到待办' }));
      await waitFor(() => expect(onSplitToFocus).toHaveBeenCalledTimes(1));
      expect(onSplitToFocus).toHaveBeenCalledWith({ title: '置身事内', subtitle: '兰小欢' });
      expect(await screen.findByRole('button', { name: '已加入今日待办' })).toBeTruthy();

      // Travel weekend-spots: domain subtitle label & status quick-chips in form
      rerender(
        <MoldRenderer
          packId="pack-travel"
          card={makeCard({
            id: 'weekend-spots',
            title: '周末好去处',
            mold: 'gallery-shelf',
            data: { columns: 2, items: [] }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: '添加第一条' }));
      expect(screen.getByLabelText('车程 / 路线简介')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '本周拟去' }));
      fireEvent.change(screen.getByLabelText('名称 *'), { target: { value: '莫干山竹林步道' } });
      fireEvent.click(screen.getByRole('button', { name: '添加到橱窗' }));

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      const addedTravel = GalleryShelfPayloadSchema.parse(onMutateCard.mock.calls[1][3]);
      expect(addedTravel.items[0]).toMatchObject({
        title: '莫干山竹林步道',
        status: '本周拟去',
        coverEmoji: '⛰️'
      });
    });

    it('CountdownAlertMold provides 1-click pet & plant recurring presets and travel category chips', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const todayIso = getTodayIsoDate();

      // 1) Pet recurring presets
      const { rerender } = render(
        <MoldRenderer
          packId="pack-pet"
          card={makeCard({
            id: 'pet-countdowns',
            title: '养护倒计时',
            mold: 'countdown-alert',
            data: { events: [] }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: '体外驱虫 · 30天' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const petAdded = CountdownAlertPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
      expect(petAdded.events[0]).toMatchObject({
        label: '体外驱虫',
        cycleDays: 30,
        targetDate: addDaysToIsoDate(todayIso, 30),
        category: '健康'
      });

      // 2) Plant care presets
      rerender(
        <MoldRenderer
          packId="hobby-plants"
          card={makeCard({
            id: 'plant-care-timer',
            title: '绿植浇水提醒',
            mold: 'countdown-alert',
            data: { events: [] }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: '观叶浇水 · 7天' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      const plantAdded = CountdownAlertPayloadSchema.parse(onMutateCard.mock.calls[1][3]);
      expect(plantAdded.events[0]).toMatchObject({
        label: '观叶浇水',
        cycleDays: 7,
        targetDate: addDaysToIsoDate(todayIso, 7),
        category: '浇水'
      });

      // 3) Travel quick category chips & travel-native placeholder
      rerender(
        <MoldRenderer
          packId="pack-travel"
          card={makeCard({
            id: 'trip-countdown',
            title: '出发倒计时',
            mold: 'countdown-alert',
            data: { events: [] }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: '添加倒计时' }));
      expect(screen.getByPlaceholderText('如：杭州周末踏青')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /展开选填项/ }));
      fireEvent.click(screen.getByRole('button', { name: '短途高铁' }));
      expect((screen.getByLabelText('分类') as HTMLInputElement).value).toBe('短途高铁');
    });

    it('HeatmapStreakMold uses smart step when targetPerDay >= 10 (e.g. guitar 20 min -> +10 分钟)', async () => {
      expect(getHeatmapCheckInStep(1)).toBe(1);
      expect(getHeatmapCheckInStep(2)).toBe(1);
      expect(getHeatmapCheckInStep(20)).toBe(10);
      expect(getHeatmapCheckInStep(10)).toBe(5);

      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      render(
        <MoldRenderer
          packId="hobby-guitar"
          card={makeCard({
            id: 'guitar-streak',
            title: '每日练琴打卡',
            mold: 'heatmap-streak',
            data: {
              unitLabel: '分钟',
              currentStreak: 0,
              bestStreak: 0,
              targetPerDay: 20,
              entries: []
            }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: '+10 分钟 今日打卡' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const updated = HeatmapStreakPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
      expect(updated.entries[0]).toMatchObject({
        date: getTodayIsoDate(),
        count: 10,
        level: 2
      });
    });

    it('ChecklistCardMold renders domain-native placeholders for grocery, packing, pet care, and camera kit', () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const emptyChecklist: ChecklistPayload = {
        showProgress: true,
        groups: [{ id: 'g1', label: '分组', items: [] }]
      };

      const cases = [
        ['pack-chef', 'grocery-list', '+ 添加食材或日用品，回车保存…'],
        ['pack-travel', 'packing-checklist', '+ 添加要带的行李物品，回车保存…'],
        ['pack-pet', 'pet-care-checklist', '+ 添加护理或补货事项，回车保存…'],
        ['hobby-photo', 'camera-kit', '+ 添加随身器材或检查项，回车保存…']
      ] as const;

      for (const [packId, cardId, expectedPlaceholder] of cases) {
        const { unmount } = render(
          <MoldRenderer
            packId={packId}
            card={makeCard({
              id: cardId,
              title: cardId,
              mold: 'checklist-card',
              data: emptyChecklist
            })}
            compact={false}
            onMutateCard={onMutateCard}
          />
        );
        expect(screen.getByPlaceholderText(expectedPlaceholder)).toBeTruthy();
        unmount();
      }
    });

    it('MetricTrendMold renders 导入账单数据源 shortcut to calendar-bills on pack-finance/monthly-budget', () => {
      const onNavigateTab = vi.fn();
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);

      const { rerender } = render(
        <MoldRenderer
          packId="pack-finance"
          card={makeCard({
            id: 'monthly-budget',
            title: '月度预算',
            mold: 'metric-trend',
            data: {
              metricName: '每周可变消费支出',
              unit: '元',
              chartType: 'bar',
              points: []
            }
          })}
          compact={false}
          onMutateCard={onMutateCard}
          actionContext={{ onNavigateTab }}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: '导入账单数据源' }));
      expect(onNavigateTab).toHaveBeenCalledWith('connectors', { connectorId: 'calendar-bills' });

      // Also shown in footer when points are present
      rerender(
        <MoldRenderer
          packId="pack-finance"
          card={makeCard({
            id: 'monthly-budget',
            title: '月度预算',
            mold: 'metric-trend',
            data: {
              metricName: '每周可变消费支出',
              unit: '元',
              chartType: 'bar',
              points: [{ date: '12-28', value: 420 }]
            }
          })}
          compact={false}
          onMutateCard={onMutateCard}
          actionContext={{ onNavigateTab }}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: '导入账单数据源' }));
      expect(onNavigateTab).toHaveBeenCalledTimes(2);
      expect(onNavigateTab).toHaveBeenLastCalledWith('connectors', {
        connectorId: 'calendar-bills'
      });
    });

    it('MarkdownNoteMold applies fridge partition template and triggers weekly review draft (respecting suppressReviewBar)', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const onTriggerWeeklyReview = vi.fn().mockResolvedValue(undefined);

      // 1) Fridge inventory 1-click template
      const { rerender } = render(
        <MoldRenderer
          packId="pack-chef"
          card={makeCard({
            id: 'fridge-inventory',
            title: '冰箱库存',
            mold: 'markdown-note',
            data: { content: '', tags: [] }
          })}
          compact={false}
          onMutateCard={onMutateCard}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: '套用冷藏 / 冷冻分区模板' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const fridgeSaved = onMutateCard.mock.calls[0][3] as MarkdownNotePayload;
      expect(fridgeSaved.content).toContain('### 冷藏室');
      expect(fridgeSaved.content).toContain('### 冷冻室');
      expect(fridgeSaved.content).toContain('### 干货与调味');
      expect(fridgeSaved.content).not.toMatch(/^- $/m);
      expect(fridgeSaved.tags).toEqual(['清库存']);

      // 2) Weekly review trigger in empty state
      rerender(
        <MoldRenderer
          packId="core-review"
          card={makeCard({
            id: 'weekly-review',
            title: '每周复盘',
            mold: 'markdown-note',
            data: { content: '', tags: ['周复盘'] }
          })}
          compact={false}
          onMutateCard={onMutateCard}
          actionContext={{ onTriggerWeeklyReview }}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: '汇总本周复盘草稿' }));
      await waitFor(() => expect(onTriggerWeeklyReview).toHaveBeenCalledTimes(1));

      // 3) Suppressed when suppressReviewBar is true
      rerender(
        <MoldRenderer
          packId="core-review"
          card={makeCard({
            id: 'weekly-review',
            title: '每周复盘',
            mold: 'markdown-note',
            data: { content: '', tags: ['周复盘'] }
          })}
          compact={false}
          onMutateCard={onMutateCard}
          actionContext={{ onTriggerWeeklyReview, suppressReviewBar: true }}
        />
      );
      expect(screen.queryByRole('button', { name: '汇总本周复盘草稿' })).toBeNull();
      expect(screen.getByText(/点击上方「汇总本周复盘草稿」/)).toBeTruthy();
      expect(screen.queryByText(/点击下方/)).toBeNull();
    });
  });
});
