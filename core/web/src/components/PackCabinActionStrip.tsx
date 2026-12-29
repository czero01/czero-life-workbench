import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Backpack,
  Check,
  Compass,
  Loader2,
  PawPrint,
  Pencil,
  Plug,
  Plus,
  Scale,
  ShoppingBasket,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Target,
  Timer,
  Wallet,
  X
} from 'lucide-react';
import {
  generateSafeId,
  getTodayIsoDate,
  getTodayShortDate,
  parseTagList,
  type MoldActionContext,
  type MoldMutationHandler
} from '../../../molds/index.js';
import type {
  ChecklistPayload,
  GalleryShelfPayload,
  HeatmapStreakPayload,
  MarkdownNotePayload,
  MetricTrendPayload,
  ProgressRingPayload,
  RecipeStepsPayload
} from '../../../schema/molds.js';
import type { ResolvedPack } from '../../../schema/workbench.js';

export type ProfileConstraintsValue = NonNullable<MoldActionContext['profileConstraints']>;

export interface PackCabinActionStripProps {
  pack: ResolvedPack;
  profileConstraints?: ProfileConstraintsValue;
  enabledPackIds?: string[];
  onMutateCard?: MoldMutationHandler;
  onSaveConstraints?: (patch: Partial<ProfileConstraintsValue>) => Promise<void>;
  onTriggerWeeklyReview?: (opts?: {
    syncActivityToday?: boolean;
    syncOnly?: boolean;
  }) => Promise<string | void>;
  reviewBusy?: boolean;
  onSplitToFocus?: (item: { title: string; subtitle?: string }) => Promise<void>;
  onAddMissingIngredientsToGrocery?: (
    items: Array<{ name: string; amount?: string }>
  ) => Promise<number>;
  onNavigateTab?: MoldActionContext['onNavigateTab'];
}

export const PACK_CABIN_STRIP_IDS = new Set([
  'core-review',
  'pack-finance',
  'pack-fitness',
  'pack-chef',
  'pack-learning',
  'pack-pet',
  'pack-travel'
]);

export function hasPackCabinActionStrip(packId: string): boolean {
  return PACK_CABIN_STRIP_IDS.has(packId);
}

type StripNotice = { kind: 'ok' | 'error'; text: string } | null;

interface PackingTemplateGroup {
  id: string;
  label: string;
  items: Array<{ text: string; priority: 'low' | 'normal' | 'high' }>;
}

const DIETARY_QUICK_SUGGESTIONS = ['高蛋白', '控糖', '少油盐', '不吃香菜', '无乳糖'];
const ACTIVE_MEDIA_STATUSES = new Set(['在读', '在看', '在听', '进行中', '连载中']);

function roundClean(val: number): number {
  return Math.round(val * 100) / 100;
}

function formatCleanNumber(val: number): string {
  const rounded = roundClean(val);
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function parseOptionalPositiveNumber(
  raw: string,
  fieldLabel: string
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  const parsed = Number.parseFloat(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return { ok: false, error: `${fieldLabel}请填写大于 0 的数字，或留空清除` };
  }
  return { ok: true, value: roundClean(parsed) };
}

function stopSlashShortcut(e: React.KeyboardEvent, onEscape?: () => void): void {
  if (e.key === '/') {
    e.stopPropagation();
    return;
  }
  if (e.key === 'Escape' && onEscape) {
    e.preventDefault();
    e.stopPropagation();
    onEscape();
  }
}

function buildPackingTemplateGroups(
  mode: 'short' | 'long',
  hasPetLink: boolean,
  petNames: string[]
): PackingTemplateGroup[] {
  const base: PackingTemplateGroup[] =
    mode === 'short'
      ? [
          {
            id: 'essentials',
            label: '证件与随身',
            items: [
              { text: '身份证 / 驾照与必要证件', priority: 'high' },
              { text: '手机充电器与充电宝', priority: 'high' },
              { text: '随身常备药与纸巾湿巾', priority: 'normal' }
            ]
          },
          {
            id: 'gear',
            label: '出行装备',
            items: [
              { text: '1-2 天换洗衣物与轻薄防风外套', priority: 'normal' },
              { text: '便携洗漱包与保温水杯', priority: 'normal' },
              { text: '晴雨伞与防晒用品', priority: 'low' }
            ]
          }
        ]
      : [
          {
            id: 'essentials',
            label: '证件与随身',
            items: [
              { text: '身份证 / 护照与交通票务确认', priority: 'high' },
              { text: '手机 / 耳机 / 充电宝与多口充电头', priority: 'high' },
              { text: '常用药品、晕车药与创可贴', priority: 'normal' }
            ]
          },
          {
            id: 'gear',
            label: '出行装备',
            items: [
              { text: '多日换洗衣物、舒适鞋履与睡衣', priority: 'normal' },
              { text: '完整洗漱护肤包与折叠收纳袋', priority: 'normal' },
              { text: '目的地天气核对与晴雨装备', priority: 'normal' },
              { text: '出发前检查门窗水电与垃圾清理', priority: 'high' }
            ]
          }
        ];

  if (hasPetLink) {
    const cleanPetNames = petNames.map((n) => n.trim()).filter(Boolean);
    const petDisplay =
      cleanPetNames.length > 0 ? `「${cleanPetNames.join('、')}」` : '毛孩子';
    const petItems: Array<{ text: string; priority: 'low' | 'normal' | 'high' }> =
      mode === 'long'
        ? [
            {
              text: `为${petDisplay}备足主粮、饮水与自动喂食器电量检查`,
              priority: 'high'
            },
            {
              text: `安排${petDisplay}上门喂养/寄养交接并留好应急联系`,
              priority: 'high'
            },
            {
              text: `清理猫砂盆/窝垫并确认居家看护环境安全`,
              priority: 'normal'
            }
          ]
        : [
            {
              text: `为${petDisplay}备足主粮与自动喂食器/饮水机余量`,
              priority: 'high'
            },
            {
              text: `确认${petDisplay}留守居家安全（门窗与易误食物品）`,
              priority: 'normal'
            }
          ];

    base.push({
      id: 'pet-care',
      label: '宠物照护（养宠联动）',
      items: petItems
    });
  }

  return base;
}

export const PackCabinActionStrip: React.FC<PackCabinActionStripProps> = ({
  pack,
  profileConstraints,
  enabledPackIds = [],
  onMutateCard,
  onSaveConstraints,
  onTriggerWeeklyReview,
  reviewBusy = false,
  onSplitToFocus,
  onAddMissingIngredientsToGrocery,
  onNavigateTab
}) => {
  const packId = pack.manifest.id;
  const [activePanel, setActivePanel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<StripNotice>(null);

  // Finance quick entry & budget constraints
  const [financeMode, setFinanceMode] = useState<'expense' | 'saving'>('expense');
  const [financeAmount, setFinanceAmount] = useState('');
  const [financeNote, setFinanceNote] = useState('');
  const [weeklyBudgetDraft, setWeeklyBudgetDraft] = useState('');
  const [monthlyBudgetDraft, setMonthlyBudgetDraft] = useState('');

  // Fitness constraints & weight log
  const [caloriesDraft, setCaloriesDraft] = useState('');
  const [proteinDraft, setProteinDraft] = useState('');
  const [weightValue, setWeightValue] = useState('');
  const [weightNote, setWeightNote] = useState('');

  // Chef dietary restrictions editor
  const [dietaryDraft, setDietaryDraft] = useState<string[]>([]);
  const [dietaryInput, setDietaryInput] = useState('');

  // Learning 25m split mini-bar
  const [studyTopic, setStudyTopic] = useState('');
  const [selectedMediaSubtitle, setSelectedMediaSubtitle] = useState<string | undefined>(
    undefined
  );

  // Pet names editor
  const [petNamesDraft, setPetNamesDraft] = useState<string[]>([]);
  const [petNameInput, setPetNameInput] = useState('');

  useEffect(() => {
    setActivePanel(null);
    setNotice(null);
    setBusy(false);
    setStudyTopic('');
    setSelectedMediaSubtitle(undefined);
  }, [packId]);

  const recipeMissingIngredients = useMemo(() => {
    if (packId !== 'pack-chef') return [];
    const recipeCard = pack.cards.find((c) => c.id === 'tonight-recipe');
    const data = recipeCard?.data as RecipeStepsPayload | null | undefined;
    return (data?.ingredients ?? []).filter((ing) => ing.inStock === false);
  }, [pack.cards, packId]);

  const learningShelfItems = useMemo(() => {
    if (packId !== 'pack-learning') return [];
    const shelfCard = pack.cards.find((c) => c.id === 'media-shelf');
    const data = shelfCard?.data as GalleryShelfPayload | null | undefined;
    const allItems = data?.items ?? [];
    const active = allItems.filter((item) => ACTIVE_MEDIA_STATUSES.has(item.status));
    return active.length > 0 ? active : allItems;
  }, [pack.cards, packId]);

  if (!hasPackCabinActionStrip(packId)) {
    return null;
  }

  const togglePanel = (panelName: string, onOpen?: () => void) => {
    setNotice(null);
    if (activePanel === panelName) {
      setActivePanel(null);
    } else {
      onOpen?.();
      setActivePanel(panelName);
    }
  };

  // =========================================================================
  // 1. core-review
  // =========================================================================
  if (packId === 'core-review') {
    const heatmapCard = pack.cards.find((c) => c.id === 'activity-heatmap');
    const heatmapData = heatmapCard?.data as HeatmapStreakPayload | null | undefined;
    const todayIso = getTodayIsoDate();
    const todayEntry = heatmapData?.entries.find((e) => e.date === todayIso);
    const todayCount = todayEntry?.count ?? 0;
    const unitLabel = heatmapData?.unitLabel || '次联动打卡';
    const currentStreak = heatmapData?.currentStreak ?? 0;
    const isWorking = busy || reviewBusy;

    const runReviewAction = async (opts: { syncActivityToday?: boolean; syncOnly?: boolean }) => {
      if (!onTriggerWeeklyReview || isWorking) return;
      setBusy(true);
      setNotice(null);
      try {
        const summary = await onTriggerWeeklyReview(opts);
        setNotice({
          kind: 'ok',
          text:
            typeof summary === 'string' && summary.trim()
              ? summary.trim()
              : opts.syncOnly
                ? '今日活跃度已同步'
                : '本周复盘草稿已汇总写入'
        });
      } catch (err) {
        setNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : '执行复盘汇总失败，请稍后重试'
        });
      } finally {
        setBusy(false);
      }
    };

    return (
      <div className="cabin-domain-strip" role="region" aria-label="活跃足迹与复盘快捷操作">
        <div className="cabin-domain-strip-row">
          <div className="cabin-domain-meta">
            <span
              className={`cabin-jarvis-dot${todayCount > 0 ? ' is-live' : ''}`}
              aria-hidden="true"
            />
            <span>
              今日活跃 <strong className="cz-mono-num">{todayCount}</strong> {unitLabel} · 连续{' '}
              <strong className="cz-mono-num">{currentStreak}</strong> 天
            </span>
          </div>
          <div className="cabin-domain-actions">
            {onTriggerWeeklyReview && (
              <>
                <button
                  type="button"
                  className="cz-btn cz-btn-compact"
                  disabled={isWorking}
                  onClick={() => void runReviewAction({ syncOnly: true })}
                >
                  <Activity size={14} />
                  <span>同步今日活跃度</span>
                </button>
                <button
                  type="button"
                  className="cz-btn cz-btn-compact is-primary"
                  disabled={isWorking}
                  onClick={() => void runReviewAction({ syncActivityToday: true })}
                >
                  {isWorking ? (
                    <Loader2 size={14} className="cz-spin" />
                  ) : (
                    <Sparkles size={14} />
                  )}
                  <span>{isWorking ? '正在汇总复盘…' : '汇总本周复盘草稿'}</span>
                </button>
              </>
            )}
          </div>
        </div>
        {notice && (
          <div
            className={`cabin-domain-toast${notice.kind === 'error' ? ' is-error' : ''}`}
            role="status"
          >
            {notice.text}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // 2. pack-finance
  // =========================================================================
  if (packId === 'pack-finance') {
    const weeklyBudget = profileConstraints?.weeklyGroceryBudget ?? null;
    const monthlyBudget = profileConstraints?.monthlyLivingBudget ?? null;

    const handleFinanceEntrySubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!onMutateCard || busy) return;

      const parsedAmount = Number.parseFloat(financeAmount.trim());
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
        setNotice({ kind: 'error', text: '请输入大于 0 的金额' });
        return;
      }

      const amount = roundClean(parsedAmount);
      const cleanNote = financeNote.trim().slice(0, 120);
      const todayShort = getTodayShortDate();
      const todayIso = getTodayIsoDate();

      setBusy(true);
      setNotice(null);
      try {
        const expenseCard = pack.cards.find((c) => c.id === 'expense-notes');
        const existingExpense = (expenseCard?.data as MarkdownNotePayload | null | undefined) ?? {
          title: expenseCard?.title ?? '一句话流水快记',
          content: '',
          tags: ['记账']
        };
        const existingContent = (existingExpense.content ?? '').trimEnd();

        if (financeMode === 'expense') {
          const line = `- ${todayShort} 支出 ¥${formatCleanNumber(amount)}${
            cleanNote ? ` · ${cleanNote}` : ''
          }`;
          const nextExpense: MarkdownNotePayload = {
            ...existingExpense,
            tags: existingExpense.tags?.length ? existingExpense.tags : ['记账'],
            content: existingContent ? `${existingContent}\n${line}` : line,
            updatedAt: new Date().toISOString()
          };
          await onMutateCard('pack-finance', 'expense-notes', 'replace', nextExpense);

          const budgetCard = pack.cards.find((c) => c.id === 'monthly-budget');
          const existingBudget = (budgetCard?.data as MetricTrendPayload | null | undefined) ?? {
            title: budgetCard?.title ?? '本月日常预算水位',
            metricName: '每周可变消费支出',
            unit: '元',
            chartType: 'bar' as const,
            points: []
          };
          const points = [...(existingBudget.points ?? [])];
          const matchIdx = points.findIndex(
            (pt) =>
              pt.date === todayShort ||
              pt.date === todayIso ||
              pt.date === '今日' ||
              pt.date === '本周'
          );
          if (matchIdx >= 0) {
            const target = points[matchIdx];
            points[matchIdx] = {
              ...target,
              value: roundClean(target.value + amount),
              ...(cleanNote ? { note: cleanNote } : {})
            };
          } else {
            points.push({
              date: todayShort,
              value: amount,
              ...(cleanNote ? { note: cleanNote } : {})
            });
          }
          await onMutateCard('pack-finance', 'monthly-budget', 'replace', {
            ...existingBudget,
            points
          });

          setNotice({
            kind: 'ok',
            text: `已记录支出 ¥${formatCleanNumber(amount)}，并同步更新预算水位`
          });
        } else {
          const wishlistCard = pack.cards.find((c) => c.id === 'wishlist-saving');
          const existingWishlist = (wishlistCard?.data as ProgressRingPayload | null | undefined) ?? {
            title: wishlistCard?.title ?? '心愿单攒钱蓄力条',
            label: '我的心愿基金',
            current: 0,
            target: 3000,
            unit: '元',
            variant: 'bar' as const,
            milestones: []
          };
          const nextCurrent = roundClean((existingWishlist.current ?? 0) + amount);
          const nextWishlist: ProgressRingPayload = {
            ...existingWishlist,
            current: nextCurrent,
            milestones: (existingWishlist.milestones ?? []).map((m) => ({
              ...m,
              reached: m.value <= nextCurrent
            }))
          };
          await onMutateCard('pack-finance', 'wishlist-saving', 'replace', nextWishlist);

          const line = `- ${todayShort} 存入心愿 +¥${formatCleanNumber(amount)}${
            cleanNote ? ` · ${cleanNote}` : ''
          }`;
          const nextExpense: MarkdownNotePayload = {
            ...existingExpense,
            tags: existingExpense.tags?.length ? existingExpense.tags : ['记账'],
            content: existingContent ? `${existingContent}\n${line}` : line,
            updatedAt: new Date().toISOString()
          };
          await onMutateCard('pack-finance', 'expense-notes', 'replace', nextExpense);

          setNotice({
            kind: 'ok',
            text: `已存入心愿池 +¥${formatCleanNumber(amount)}，并写入流水备注`
          });
        }

        setFinanceAmount('');
        setFinanceNote('');
      } catch (err) {
        setNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : '记账保存失败，请重试'
        });
      } finally {
        setBusy(false);
      }
    };

    const handleSaveBudget = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!onSaveConstraints || busy) return;

      const weeklyParsed = parseOptionalPositiveNumber(weeklyBudgetDraft, '每周买菜预算');
      if (!weeklyParsed.ok) {
        setNotice({ kind: 'error', text: weeklyParsed.error });
        return;
      }
      const monthlyParsed = parseOptionalPositiveNumber(monthlyBudgetDraft, '每月生活预算');
      if (!monthlyParsed.ok) {
        setNotice({ kind: 'error', text: monthlyParsed.error });
        return;
      }

      setBusy(true);
      setNotice(null);
      try {
        await onSaveConstraints({
          weeklyGroceryBudget: weeklyParsed.value,
          monthlyLivingBudget: monthlyParsed.value
        });
        setActivePanel(null);
        setNotice({ kind: 'ok', text: '预算设置已保存，私厨与预算联动已同步' });
      } catch (err) {
        setNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : '保存预算设置失败，请重试'
        });
      } finally {
        setBusy(false);
      }
    };

    return (
      <div className="cabin-domain-strip" role="region" aria-label="攒钱与预算快捷操作">
        <div className="cabin-domain-strip-row">
          <div className="cabin-domain-meta">
            <span className="cabin-domain-pill cz-mono-num">
              周买菜预算{' '}
              <strong>{weeklyBudget ? `¥${formatCleanNumber(weeklyBudget)}` : '未设'}</strong>
            </span>
            <span className="cabin-domain-pill cz-mono-num">
              月生活预算{' '}
              <strong>{monthlyBudget ? `¥${formatCleanNumber(monthlyBudget)}` : '未设'}</strong>
            </span>
          </div>
          <div className="cabin-domain-actions">
            {onMutateCard && (
              <button
                type="button"
                className={`cz-btn cz-btn-compact${activePanel === 'entry' ? ' is-primary' : ''}`}
                aria-expanded={activePanel === 'entry'}
                onClick={() => togglePanel('entry')}
              >
                <Wallet size={14} />
                <span>记一笔</span>
              </button>
            )}
            {onSaveConstraints && (
              <button
                type="button"
                className={`cz-btn cz-btn-compact${activePanel === 'budget' ? ' is-primary' : ''}`}
                aria-expanded={activePanel === 'budget'}
                onClick={() =>
                  togglePanel('budget', () => {
                    setWeeklyBudgetDraft(weeklyBudget ? String(weeklyBudget) : '');
                    setMonthlyBudgetDraft(monthlyBudget ? String(monthlyBudget) : '');
                  })
                }
              >
                <SlidersHorizontal size={14} />
                <span>预算设置</span>
              </button>
            )}
            {onNavigateTab && (
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                onClick={() => onNavigateTab('connectors', { connectorId: 'calendar-bills' })}
              >
                <Plug size={14} />
                <span>导入账单数据源</span>
              </button>
            )}
          </div>
        </div>

        {activePanel === 'entry' && (
          <form className="cabin-domain-panel" onSubmit={handleFinanceEntrySubmit}>
            <div className="cabin-domain-panel-row">
              <div className="cabin-domain-segmented" role="group" aria-label="记账类型">
                <button
                  type="button"
                  aria-pressed={financeMode === 'expense'}
                  className={`cabin-domain-seg-btn${financeMode === 'expense' ? ' is-active' : ''}`}
                  onClick={() => setFinanceMode('expense')}
                >
                  支出
                </button>
                <button
                  type="button"
                  aria-pressed={financeMode === 'saving'}
                  className={`cabin-domain-seg-btn${financeMode === 'saving' ? ' is-active' : ''}`}
                  onClick={() => setFinanceMode('saving')}
                >
                  存入心愿
                </button>
              </div>
              <label className="cabin-domain-field">
                <span>金额</span>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  aria-label="记账金额"
                  placeholder="元"
                  className="cz-mono-num"
                  value={financeAmount}
                  onChange={(e) => setFinanceAmount(e.target.value)}
                  onKeyDown={(e) => stopSlashShortcut(e, () => setActivePanel(null))}
                />
              </label>
              <label className="cabin-domain-field is-wide">
                <span>备注</span>
                <input
                  type="text"
                  aria-label="记账说明"
                  placeholder={financeMode === 'expense' ? '如 买菜、午饭、咖啡' : '如 省下一顿外卖'}
                  maxLength={120}
                  value={financeNote}
                  onChange={(e) => setFinanceNote(e.target.value)}
                  onKeyDown={(e) => stopSlashShortcut(e, () => setActivePanel(null))}
                />
              </label>
              <button
                type="submit"
                className="cz-btn cz-btn-compact is-primary"
                disabled={busy || !financeAmount.trim()}
              >
                <Check size={14} />
                <span>{financeMode === 'expense' ? '记入支出' : '存入心愿'}</span>
              </button>
            </div>
          </form>
        )}

        {activePanel === 'budget' && (
          <form className="cabin-domain-panel" onSubmit={handleSaveBudget}>
            <div className="cabin-domain-panel-row">
              <label className="cabin-domain-field">
                <span>每周买菜预算（元）</span>
                <input
                  type="number"
                  step="any"
                  min="1"
                  aria-label="每周买菜预算"
                  placeholder="如 400"
                  className="cz-mono-num"
                  value={weeklyBudgetDraft}
                  onChange={(e) => setWeeklyBudgetDraft(e.target.value)}
                  onKeyDown={(e) => stopSlashShortcut(e, () => setActivePanel(null))}
                />
              </label>
              <label className="cabin-domain-field">
                <span>每月生活预算（元）</span>
                <input
                  type="number"
                  step="any"
                  min="1"
                  aria-label="每月生活预算"
                  placeholder="如 3500"
                  className="cz-mono-num"
                  value={monthlyBudgetDraft}
                  onChange={(e) => setMonthlyBudgetDraft(e.target.value)}
                  onKeyDown={(e) => stopSlashShortcut(e, () => setActivePanel(null))}
                />
              </label>
              <button
                type="submit"
                className="cz-btn cz-btn-compact is-primary"
                disabled={busy}
              >
                <Check size={14} />
                <span>保存预算</span>
              </button>
            </div>
          </form>
        )}

        {notice && (
          <div
            className={`cabin-domain-toast${notice.kind === 'error' ? ' is-error' : ''}`}
            role="status"
          >
            {notice.text}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // 3. pack-fitness
  // =========================================================================
  if (packId === 'pack-fitness') {
    const calTarget = profileConstraints?.dailyCaloriesTarget ?? null;
    const proteinTarget = profileConstraints?.dailyProteinGramsTarget ?? null;

    const handleSaveNutrition = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!onSaveConstraints || busy) return;

      const calParsed = parseOptionalPositiveNumber(caloriesDraft, '每日热量目标');
      if (!calParsed.ok) {
        setNotice({ kind: 'error', text: calParsed.error });
        return;
      }
      const proteinParsed = parseOptionalPositiveNumber(proteinDraft, '每日蛋白质目标');
      if (!proteinParsed.ok) {
        setNotice({ kind: 'error', text: proteinParsed.error });
        return;
      }

      setBusy(true);
      setNotice(null);
      try {
        await onSaveConstraints({
          dailyCaloriesTarget: calParsed.value,
          dailyProteinGramsTarget: proteinParsed.value
        });
        setActivePanel(null);
        setNotice({ kind: 'ok', text: '营养目标已保存，私厨食谱已实时联动' });
      } catch (err) {
        setNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : '保存营养目标失败，请重试'
        });
      } finally {
        setBusy(false);
      }
    };

    const handleLogWeight = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!onMutateCard || busy) return;

      const parsedKg = Number.parseFloat(weightValue.trim());
      if (!Number.isFinite(parsedKg) || parsedKg <= 0) {
        setNotice({ kind: 'error', text: '请输入大于 0 的今日体重（kg）' });
        return;
      }
      const kg = roundClean(parsedKg);
      const cleanNote = weightNote.trim().slice(0, 120);
      const todayShort = getTodayShortDate();
      const todayIso = getTodayIsoDate();

      setBusy(true);
      setNotice(null);
      try {
        const weightCard = pack.cards.find((c) => c.id === 'weight-trend');
        const existing = (weightCard?.data as MetricTrendPayload | null | undefined) ?? {
          title: weightCard?.title ?? '体重变化趋势',
          metricName: '晨起空腹体重',
          unit: 'kg',
          chartType: 'line' as const,
          points: []
        };
        const points = [...(existing.points ?? [])];
        const todayIdx = points.findIndex(
          (pt) => pt.date === todayShort || pt.date === todayIso
        );
        const point = {
          date: todayShort,
          value: kg,
          ...(cleanNote ? { note: cleanNote } : {})
        };
        if (todayIdx >= 0) {
          points[todayIdx] = point;
        } else {
          points.push(point);
        }
        await onMutateCard('pack-fitness', 'weight-trend', 'replace', {
          ...existing,
          points
        });
        setWeightValue('');
        setWeightNote('');
        setActivePanel(null);
        setNotice({ kind: 'ok', text: `已记录今日体重 ${formatCleanNumber(kg)} kg` });
      } catch (err) {
        setNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : '记录体重失败，请重试'
        });
      } finally {
        setBusy(false);
      }
    };

    return (
      <div className="cabin-domain-strip" role="region" aria-label="健身减脂快捷操作">
        <div className="cabin-domain-strip-row">
          <div className="cabin-domain-meta">
            <span className="cabin-domain-pill cz-mono-num">
              每日热量{' '}
              <strong>{calTarget ? `${formatCleanNumber(calTarget)} kcal` : '未设'}</strong>
            </span>
            <span className="cabin-domain-pill cz-mono-num">
              蛋白质{' '}
              <strong>{proteinTarget ? `${formatCleanNumber(proteinTarget)} g` : '未设'}</strong>
            </span>
          </div>
          <div className="cabin-domain-actions">
            {onSaveConstraints && (
              <button
                type="button"
                className={`cz-btn cz-btn-compact${activePanel === 'targets' ? ' is-primary' : ''}`}
                aria-expanded={activePanel === 'targets'}
                onClick={() =>
                  togglePanel('targets', () => {
                    setCaloriesDraft(calTarget ? String(calTarget) : '');
                    setProteinDraft(proteinTarget ? String(proteinTarget) : '');
                  })
                }
              >
                <Target size={14} />
                <span>设目标</span>
              </button>
            )}
            {onMutateCard && (
              <button
                type="button"
                className={`cz-btn cz-btn-compact${activePanel === 'weight' ? ' is-primary' : ''}`}
                aria-expanded={activePanel === 'weight'}
                onClick={() => togglePanel('weight')}
              >
                <Scale size={14} />
                <span>记今日体重</span>
              </button>
            )}
          </div>
        </div>

        {activePanel === 'targets' && (
          <form className="cabin-domain-panel" onSubmit={handleSaveNutrition}>
            <div className="cabin-domain-panel-row">
              <label className="cabin-domain-field">
                <span>每日热量（kcal）</span>
                <input
                  type="number"
                  step="any"
                  min="1"
                  aria-label="每日热量目标"
                  placeholder="如 1800"
                  className="cz-mono-num"
                  value={caloriesDraft}
                  onChange={(e) => setCaloriesDraft(e.target.value)}
                  onKeyDown={(e) => stopSlashShortcut(e, () => setActivePanel(null))}
                />
              </label>
              <label className="cabin-domain-field">
                <span>蛋白质（g）</span>
                <input
                  type="number"
                  step="any"
                  min="1"
                  aria-label="每日蛋白质目标"
                  placeholder="如 130"
                  className="cz-mono-num"
                  value={proteinDraft}
                  onChange={(e) => setProteinDraft(e.target.value)}
                  onKeyDown={(e) => stopSlashShortcut(e, () => setActivePanel(null))}
                />
              </label>
              <button
                type="submit"
                className="cz-btn cz-btn-compact is-primary"
                disabled={busy}
              >
                <Check size={14} />
                <span>保存目标</span>
              </button>
            </div>
          </form>
        )}

        {activePanel === 'weight' && (
          <form className="cabin-domain-panel" onSubmit={handleLogWeight}>
            <div className="cabin-domain-panel-row">
              <label className="cabin-domain-field">
                <span>今日体重（kg）</span>
                <input
                  type="number"
                  step="0.1"
                  min="1"
                  aria-label="今日体重"
                  placeholder="如 65.4"
                  className="cz-mono-num"
                  value={weightValue}
                  onChange={(e) => setWeightValue(e.target.value)}
                  onKeyDown={(e) => stopSlashShortcut(e, () => setActivePanel(null))}
                />
              </label>
              <label className="cabin-domain-field is-wide">
                <span>备注</span>
                <input
                  type="text"
                  aria-label="体重备注"
                  placeholder="如 晨起空腹（可选）"
                  maxLength={120}
                  value={weightNote}
                  onChange={(e) => setWeightNote(e.target.value)}
                  onKeyDown={(e) => stopSlashShortcut(e, () => setActivePanel(null))}
                />
              </label>
              <button
                type="submit"
                className="cz-btn cz-btn-compact is-primary"
                disabled={busy || !weightValue.trim()}
              >
                <Check size={14} />
                <span>记录体重</span>
              </button>
            </div>
          </form>
        )}

        {notice && (
          <div
            className={`cabin-domain-toast${notice.kind === 'error' ? ' is-error' : ''}`}
            role="status"
          >
            {notice.text}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // 4. pack-chef
  // =========================================================================
  if (packId === 'pack-chef') {
    const calTarget = profileConstraints?.dailyCaloriesTarget ?? null;
    const proteinTarget = profileConstraints?.dailyProteinGramsTarget ?? null;
    const weeklyBudget = profileConstraints?.weeklyGroceryBudget ?? null;
    const dietaryList = profileConstraints?.dietaryRestrictions ?? [];

    const addDietaryFromInput = () => {
      const parsed = parseTagList(dietaryInput, 40);
      if (parsed.length === 0) return;
      setDietaryDraft((prev) => Array.from(new Set([...prev, ...parsed])));
      setDietaryInput('');
    };

    const handleSaveDietary = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!onSaveConstraints || busy) return;
      const pending = parseTagList(dietaryInput, 40);
      const nextTags = Array.from(new Set([...dietaryDraft, ...pending])).slice(0, 20);

      setBusy(true);
      setNotice(null);
      try {
        await onSaveConstraints({ dietaryRestrictions: nextTags });
        setDietaryDraft(nextTags);
        setDietaryInput('');
        setActivePanel(null);
        setNotice({
          kind: 'ok',
          text:
            nextTags.length > 0
              ? `忌口/偏好已保存：${nextTags.join('、')}`
              : '已清空忌口/偏好标签'
        });
      } catch (err) {
        setNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : '保存饮食偏好失败，请重试'
        });
      } finally {
        setBusy(false);
      }
    };

    const handleSyncMissingIngredients = async () => {
      if (
        !onAddMissingIngredientsToGrocery ||
        recipeMissingIngredients.length === 0 ||
        busy
      ) {
        return;
      }
      setBusy(true);
      setNotice(null);
      try {
        const addedCount = await onAddMissingIngredientsToGrocery(
          recipeMissingIngredients.map((item) => ({ name: item.name, amount: item.amount }))
        );
        setNotice({
          kind: 'ok',
          text:
            addedCount > 0
              ? `已将 ${addedCount} 项缺料同步至买菜清单`
              : '买菜清单里已有这些缺料'
        });
      } catch (err) {
        setNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : '同步缺料失败，请重试'
        });
      } finally {
        setBusy(false);
      }
    };

    return (
      <div className="cabin-domain-strip" role="region" aria-label="每日私厨快捷操作">
        <div className="cabin-domain-strip-row">
          <div className="cabin-domain-meta">
            <span className="cabin-domain-pill cz-mono-num">
              营养联动{' '}
              <strong>
                {calTarget || proteinTarget
                  ? [
                      calTarget ? `${formatCleanNumber(calTarget)} kcal` : null,
                      proteinTarget ? `${formatCleanNumber(proteinTarget)}g 蛋白` : null
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : '未设目标'}
              </strong>
            </span>
            <span className="cabin-domain-pill cz-mono-num">
              周买菜预算{' '}
              <strong>{weeklyBudget ? `¥${formatCleanNumber(weeklyBudget)}` : '未设'}</strong>
            </span>
            {dietaryList.length > 0 && (
              <span className="cabin-domain-pill is-linked">
                忌口/偏好：<strong>{dietaryList.join(' / ')}</strong>
              </span>
            )}
          </div>
          <div className="cabin-domain-actions">
            {recipeMissingIngredients.length > 0 && onAddMissingIngredientsToGrocery && (
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={busy}
                onClick={() => void handleSyncMissingIngredients()}
              >
                <ShoppingBasket size={14} />
                <span>同步 {recipeMissingIngredients.length} 项缺料到买菜清单</span>
              </button>
            )}
            {onSaveConstraints && (
              <button
                type="button"
                className={`cz-btn cz-btn-compact${activePanel === 'dietary' ? ' is-primary' : ''}`}
                aria-expanded={activePanel === 'dietary'}
                onClick={() =>
                  togglePanel('dietary', () => {
                    setDietaryDraft([...dietaryList]);
                    setDietaryInput('');
                  })
                }
              >
                <Tag size={14} />
                <span>忌口/偏好</span>
              </button>
            )}
          </div>
        </div>

        {activePanel === 'dietary' && (
          <form className="cabin-domain-panel" onSubmit={handleSaveDietary}>
            {dietaryDraft.length > 0 && (
              <div className="cabin-domain-chips" aria-label="当前忌口与偏好标签">
                {dietaryDraft.map((tag) => (
                  <span key={tag} className="cabin-domain-chip is-selected">
                    <span>{tag}</span>
                    <button
                      type="button"
                      aria-label={`移除 ${tag}`}
                      onClick={() =>
                        setDietaryDraft((prev) => prev.filter((item) => item !== tag))
                      }
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="cabin-domain-chips" aria-label="常见偏好快捷选择">
              {DIETARY_QUICK_SUGGESTIONS.map((tag) => {
                const selected = dietaryDraft.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    className={`cabin-domain-chip${selected ? ' is-active' : ''}`}
                    aria-pressed={selected}
                    onClick={() =>
                      setDietaryDraft((prev) =>
                        prev.includes(tag)
                          ? prev.filter((item) => item !== tag)
                          : [...prev, tag]
                      )
                    }
                  >
                    {selected ? '✓ ' : '+ '}
                    {tag}
                  </button>
                );
              })}
            </div>
            <div className="cabin-domain-panel-row">
              <label className="cabin-domain-field is-wide">
                <input
                  type="text"
                  aria-label="添加忌口或偏好标签"
                  placeholder="输入自定义偏好，如 不吃香菜、低脂（空格或逗号分隔）"
                  maxLength={80}
                  value={dietaryInput}
                  onChange={(e) => setDietaryInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && dietaryInput.trim()) {
                      e.preventDefault();
                      addDietaryFromInput();
                      return;
                    }
                    stopSlashShortcut(e, () => setActivePanel(null));
                  }}
                />
              </label>
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={!dietaryInput.trim()}
                onClick={addDietaryFromInput}
              >
                <Plus size={14} />
                <span>添加</span>
              </button>
              <button
                type="submit"
                className="cz-btn cz-btn-compact is-primary"
                disabled={busy}
              >
                <Check size={14} />
                <span>保存偏好</span>
              </button>
            </div>
          </form>
        )}

        {notice && (
          <div
            className={`cabin-domain-toast${notice.kind === 'error' ? ' is-error' : ''}`}
            role="status"
          >
            {notice.text}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // 5. pack-learning
  // =========================================================================
  if (packId === 'pack-learning') {
    const handleSplitSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!onSplitToFocus || busy) return;
      const trimmed = studyTopic.trim();
      if (!trimmed) {
        setNotice({ kind: 'error', text: '请先选择在读项目或输入想专注的学习主题' });
        return;
      }

      setBusy(true);
      setNotice(null);
      try {
        await onSplitToFocus({
          title: trimmed,
          subtitle: selectedMediaSubtitle || '阅读学习联动'
        });
        setNotice({
          kind: 'ok',
          text: `已将「25 分钟专注：${trimmed}」推送到今日三件要事`
        });
        setStudyTopic('');
        setSelectedMediaSubtitle(undefined);
      } catch (err) {
        setNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : '推送到今日待办失败，请重试'
        });
      } finally {
        setBusy(false);
      }
    };

    return (
      <div className="cabin-domain-strip" role="region" aria-label="阅读学习快捷操作">
        <form className="cabin-domain-learning-form" onSubmit={handleSplitSubmit}>
          <div className="cabin-domain-strip-row">
            <div className="cabin-domain-meta">
              <span className="cabin-domain-pill is-linked">
                <Timer size={12} />
                <span>学习 × 主焦</span>
              </span>
              <input
                type="text"
                className="cabin-domain-inline-input"
                aria-label="拆解学习主题到今日待办"
                placeholder="输入学习主题，或点选下方书影架项目…"
                maxLength={120}
                value={studyTopic}
                onChange={(e) => {
                  setStudyTopic(e.target.value);
                  setSelectedMediaSubtitle(undefined);
                }}
                onKeyDown={(e) => stopSlashShortcut(e)}
              />
            </div>
            <div className="cabin-domain-actions">
              {onSplitToFocus && (
                <button
                  type="submit"
                  className="cz-btn cz-btn-compact is-primary"
                  disabled={busy || !studyTopic.trim()}
                >
                  <Timer size={14} />
                  <span>拆 25m 到今日待办</span>
                </button>
              )}
            </div>
          </div>

          {learningShelfItems.length > 0 && (
            <div className="cabin-domain-chips" aria-label="快捷选择书影架在读项目">
              {learningShelfItems.slice(0, 6).map((item) => {
                const isSelected = studyTopic === item.title;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`cabin-domain-chip${isSelected ? ' is-active' : ''}`}
                    aria-pressed={isSelected}
                    onClick={() => {
                      setStudyTopic(item.title);
                      setSelectedMediaSubtitle(item.subtitle || `${item.status} · 书影架`);
                      setNotice(null);
                    }}
                  >
                    <span>{item.coverEmoji || '📖'}</span>
                    <span>{item.title}</span>
                  </button>
                );
              })}
            </div>
          )}
        </form>

        {notice && (
          <div
            className={`cabin-domain-toast${notice.kind === 'error' ? ' is-error' : ''}`}
            role="status"
          >
            {notice.text}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // 6. pack-pet
  // =========================================================================
  if (packId === 'pack-pet') {
    const petNames = (profileConstraints?.petNames ?? []).filter((n) => n.trim().length > 0);
    const travelLinked = enabledPackIds.includes('pack-travel');

    const addPetNameFromInput = () => {
      const parsed = parseTagList(petNameInput, 30);
      if (parsed.length === 0) return;
      setPetNamesDraft((prev) => Array.from(new Set([...prev, ...parsed])));
      setPetNameInput('');
    };

    const handleSavePetNames = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!onSaveConstraints || busy) return;

      const pending = parseTagList(petNameInput, 30);
      const nextNames = Array.from(new Set([...petNamesDraft, ...pending])).slice(0, 12);

      setBusy(true);
      setNotice(null);
      try {
        await onSaveConstraints({
          petNames: nextNames,
          hasPets: true
        });
        setPetNamesDraft(nextNames);
        setPetNameInput('');
        setActivePanel(null);
        setNotice({
          kind: 'ok',
          text:
            nextNames.length > 0
              ? `毛孩子档案已保存：${nextNames.join('、')}（旅行清单将自动联动昵称）`
              : '养宠档案已更新'
        });
      } catch (err) {
        setNotice({
          kind: 'error',
          text: err instanceof Error ? err.message : '保存宠物昵称失败，请重试'
        });
      } finally {
        setBusy(false);
      }
    };

    return (
      <div className="cabin-domain-strip" role="region" aria-label="养宠档案快捷操作">
        <div className="cabin-domain-strip-row">
          <div className="cabin-domain-meta">
            <span className="cabin-domain-pill is-linked">
              <PawPrint size={12} />
              <span>
                毛孩子档案：<strong>{petNames.length > 0 ? petNames.join('、') : '未设置昵称'}</strong>
              </span>
            </span>
            {travelLinked && (
              <span className="cabin-domain-pill">已联动旅行出行清单</span>
            )}
          </div>
          <div className="cabin-domain-actions">
            {onSaveConstraints && (
              <button
                type="button"
                className={`cz-btn cz-btn-compact${activePanel === 'petNames' ? ' is-primary' : ''}`}
                aria-expanded={activePanel === 'petNames'}
                onClick={() =>
                  togglePanel('petNames', () => {
                    setPetNamesDraft([...petNames]);
                    setPetNameInput('');
                  })
                }
              >
                <Pencil size={14} />
                <span>设置宠物昵称</span>
              </button>
            )}
          </div>
        </div>

        {activePanel === 'petNames' && (
          <form className="cabin-domain-panel" onSubmit={handleSavePetNames}>
            {petNamesDraft.length > 0 && (
              <div className="cabin-domain-chips" aria-label="已登记毛孩子昵称">
                {petNamesDraft.map((name) => (
                  <span key={name} className="cabin-domain-chip is-selected">
                    <span>{name}</span>
                    <button
                      type="button"
                      aria-label={`移除宠物 ${name}`}
                      onClick={() =>
                        setPetNamesDraft((prev) => prev.filter((item) => item !== name))
                      }
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="cabin-domain-panel-row">
              <label className="cabin-domain-field is-wide">
                <input
                  type="text"
                  aria-label="宠物昵称"
                  placeholder="输入宠物昵称，如 年糕、豆包（多个用空格或逗号分隔）"
                  maxLength={60}
                  value={petNameInput}
                  onChange={(e) => setPetNameInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && petNameInput.trim()) {
                      e.preventDefault();
                      addPetNameFromInput();
                      return;
                    }
                    stopSlashShortcut(e, () => setActivePanel(null));
                  }}
                />
              </label>
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={!petNameInput.trim()}
                onClick={addPetNameFromInput}
              >
                <Plus size={14} />
                <span>添加</span>
              </button>
              <button
                type="submit"
                className="cz-btn cz-btn-compact is-primary"
                disabled={busy}
              >
                <Check size={14} />
                <span>保存档案</span>
              </button>
            </div>
          </form>
        )}

        {notice && (
          <div
            className={`cabin-domain-toast${notice.kind === 'error' ? ' is-error' : ''}`}
            role="status"
          >
            {notice.text}
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // 7. pack-travel
  // =========================================================================
  const hasPetLink = Boolean(
    enabledPackIds.includes('pack-pet') || profileConstraints?.hasPets === true
  );
  const petNames = (profileConstraints?.petNames ?? []).filter((n) => n.trim().length > 0);

  const handleApplyPackingTemplate = async (mode: 'short' | 'long') => {
    if (!onMutateCard || busy) return;

    setBusy(true);
    setNotice(null);
    try {
      const packingCard = pack.cards.find((c) => c.id === 'packing-checklist');
      const existingData = (packingCard?.data as ChecklistPayload | null | undefined) ?? {
        title: packingCard?.title ?? '出行与徒步装备清单',
        showProgress: true,
        groups: [
          { id: 'essentials', label: '证件与随身', items: [] },
          { id: 'gear', label: '出行装备', items: [] }
        ]
      };

      const nextGroups = existingData.groups.map((g) => ({
        ...g,
        items: g.items.map((item) => ({ ...item }))
      }));
      const existingTexts = new Set(
        nextGroups.flatMap((g) => g.items.map((item) => item.text.trim()))
      );

      const templateGroups = buildPackingTemplateGroups(mode, hasPetLink, petNames);
      let addedCount = 0;

      for (const tplGroup of templateGroups) {
        let targetGroup = nextGroups.find(
          (g) => g.id === tplGroup.id || g.label === tplGroup.label
        );
        if (!targetGroup) {
          targetGroup = {
            id: tplGroup.id,
            label: tplGroup.label,
            items: []
          };
          nextGroups.push(targetGroup);
        }

        for (const tplItem of tplGroup.items) {
          const cleanText = tplItem.text.trim();
          if (existingTexts.has(cleanText)) continue;
          existingTexts.add(cleanText);
          targetGroup.items.push({
            id: generateSafeId('pack'),
            text: cleanText,
            checked: false,
            priority: tplItem.priority
          });
          addedCount += 1;
        }
      }

      await onMutateCard('pack-travel', 'packing-checklist', 'replace', {
        ...existingData,
        groups: nextGroups
      });

      const modeLabel = mode === 'short' ? '短途清单（1-2 天）' : '长途清单（2+ 天）';
      const petSuffix = hasPetLink ? '，并已自动附带「宠物照护（养宠联动）」分组' : '';
      setNotice({
        kind: 'ok',
        text:
          addedCount > 0
            ? `已合并 ${addedCount} 项${modeLabel}（保留原有条目）${petSuffix}`
            : `当前清单已包含全部${modeLabel}条目`
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : '套用出行清单失败，请重试'
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cabin-domain-strip" role="region" aria-label="旅行出行快捷操作">
      <div className="cabin-domain-strip-row">
        <div className="cabin-domain-meta">
          {hasPetLink ? (
            <span className="cabin-domain-pill is-linked">
              <PawPrint size={12} />
              <span>
                已自动联动养宠照护
                {petNames.length > 0 ? `（${petNames.join('、')}）` : ''}
              </span>
            </span>
          ) : (
            <span className="cabin-domain-pill">
              <Compass size={12} />
              <span>场景化出行装备模板 · 保留已有条目</span>
            </span>
          )}
        </div>
        <div className="cabin-domain-actions">
          {onMutateCard && (
            <>
              <button
                type="button"
                className="cz-btn cz-btn-compact"
                disabled={busy}
                onClick={() => void handleApplyPackingTemplate('short')}
              >
                <Backpack size={14} />
                <span>套用短途清单</span>
              </button>
              <button
                type="button"
                className="cz-btn cz-btn-compact is-primary"
                disabled={busy}
                onClick={() => void handleApplyPackingTemplate('long')}
              >
                <Sparkles size={14} />
                <span>套用长途清单</span>
              </button>
            </>
          )}
        </div>
      </div>
      {notice && (
        <div
          className={`cabin-domain-toast${notice.kind === 'error' ? ' is-error' : ''}`}
          role="status"
        >
          {notice.text}
        </div>
      )}
    </div>
  );
};
