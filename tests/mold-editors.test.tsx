// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MoldRenderer,
  addDaysToIsoDate,
  generateSafeId,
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
            packId="core-jarvis"
            card={emptyCard}
            compact
            onMutateCard={onMutateCard}
            actionContext={{ onNavigateTab }}
          />
        </div>
      );

      // Empty state + connector shortcut
      fireEvent.click(screen.getByRole('button', { name: '去配置数据源' }));
      expect(onNavigateTab).toHaveBeenCalledWith('connectors');
      expect(parentClick).not.toHaveBeenCalled();

      // Quick-add with options in compact mode
      fireEvent.click(screen.getByLabelText('展开待办选项'));
      fireEvent.change(screen.getByLabelText('新待办优先级'), { target: { value: 'high' } });
      fireEvent.change(screen.getByLabelText('新待办时间'), { target: { value: '19:00' } });
      fireEvent.change(screen.getByLabelText('新待办备注'), { target: { value: '客户' } });
      fireEvent.change(screen.getByLabelText('添加待办'), { target: { value: '回复报价邮件' } });
      fireEvent.click(screen.getByLabelText('保存待办'));

      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
      const [packArg, cardArg, opArg, payload1] = onMutateCard.mock.calls[0];
      expect(packArg).toBe('core-jarvis');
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
          packId="core-jarvis"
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
          packId="core-jarvis"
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
      expect(screen.getByText(/灵感收件箱还是空的/)).toBeTruthy();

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

    it('renders Jarvis briefing action bar with connector summary, trigger, and navigate actions', async () => {
      const onTriggerBriefing = vi.fn().mockResolvedValue(undefined);
      const onNavigateTab = vi.fn();
      const actionContext: MoldActionContext = {
        onTriggerBriefing,
        onNavigateTab,
        connectorSummary: { configuredCount: 2, totalDocs: 14, briefingBusy: false }
      };

      const emptyBriefing = makeCard({
        id: 'daily-briefing',
        title: '今日跨源晨报',
        mold: 'markdown-note',
        data: { content: '', tags: [] }
      });

      render(
        <MoldRenderer
          packId="core-jarvis"
          card={emptyBriefing}
          compact
          actionContext={actionContext}
        />
      );

      expect(screen.getByText(/已接入 2 个数据源 · 14 篇文档/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '立即生成晨报' }));
      await waitFor(() => expect(onTriggerBriefing).toHaveBeenCalledWith('auto'));

      fireEvent.click(screen.getByRole('button', { name: '配置数据源' }));
      expect(onNavigateTab).toHaveBeenCalledWith('connectors');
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
      fireEvent.click(screen.getByRole('button', { name: '+ 添加步骤' }));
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
    it('does not crash on empty points or 1 point, shows kb-pulse connector CTA, and supports adding/editing/deleting points', async () => {
      const onMutateCard = vi.fn<MoldMutationHandler>().mockResolvedValue(undefined);
      const onNavigateTab = vi.fn();

      const emptyKbPulse = {
        metricName: '每日新增文档',
        unit: '篇',
        chartType: 'bar' as const,
        points: []
      } as unknown as MetricTrendPayload;

      const { rerender } = render(
        <MoldRenderer
          packId="core-jarvis"
          card={makeCard({
            id: 'kb-pulse',
            title: '知识库入库脉搏',
            mold: 'metric-trend',
            data: emptyKbPulse
          })}
          compact={false}
          onMutateCard={onMutateCard}
          actionContext={{ onNavigateTab }}
        />
      );

      expect(screen.getByText(/暂无入库记录，接入数据源后将自动统计近 7 日入库趋势/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '配置数据源' }));
      expect(onNavigateTab).toHaveBeenCalledWith('connectors');

      // Add first point
      fireEvent.click(screen.getByRole('button', { name: '+ 记录数据点' }));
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
      expect(screen.getByRole('img', { name: '每日新增文档趋势图' })).toBeTruthy();

      // Click SVG point to edit and delete
      const svg = screen.getByRole('img', { name: '每日新增文档趋势图' });
      const circle = svg.querySelector('circle.cz-metric-dot')!;
      fireEvent.click(circle);
      fireEvent.change(screen.getByLabelText('编辑数据数值'), { target: { value: '15' } });
      fireEvent.click(screen.getByRole('button', { name: '更新' }));
      await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(2));
      expect(MetricTrendPayloadSchema.parse(onMutateCard.mock.calls[1][3]).points[0].value).toBe(15);

      fireEvent.click(circle);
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
      fireEvent.click(screen.getByRole('button', { name: '+ 添加第一条' }));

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
      fireEvent.click(screen.getByRole('button', { name: '+ 添加倒计时' }));

      const futureDate = addDaysToIsoDate(getTodayIsoDate(), 5);
      fireEvent.change(screen.getByLabelText('事项名称 *'), { target: { value: '体内外驱虫' } });
      fireEvent.change(screen.getByLabelText('目标日期 *'), { target: { value: futureDate } });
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

      // Edit & delete event
      fireEvent.click(screen.getByLabelText('编辑 体内外驱虫'));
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
});
