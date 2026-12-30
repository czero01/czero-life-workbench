import type { AccentToken } from './ids.js';
import type { Layout } from './layout.js';
import type {
  ChecklistPayload,
  CountdownAlertPayload,
  MarkdownNotePayload,
  MoldId,
  MoldPayloadMap,
  ProgressRingPayload,
  RecipeStepsPayload
} from './molds.js';
import type { PackManifest } from './pack.js';
import type { ResolvedPlugin } from './plugin.js';
import type { Profile } from './profile.js';
import type { ThemeManifest } from './theme.js';

export type PackSource = 'core' | 'official' | 'installed' | 'custom' | 'plugin';
export type ThemeSource = 'official' | 'installed';

export interface ResolvedCard<M extends MoldId = MoldId> {
  id: string;
  title: string;
  subtitle?: string;
  mold: M;
  dataFile: string;
  defaultSize: '1x1' | '2x1' | '2x2';
  homeFeatured: boolean;
  description?: string;
  data: MoldPayloadMap[M] | null;
  error?: string;
}

export interface ResolvedPack {
  manifest: PackManifest;
  source: PackSource;
  pluginId?: string;
  customTitle?: string;
  accentOverride?: AccentToken;
  cards: ResolvedCard[];
}

export interface ResolvedTheme {
  manifest: ThemeManifest;
  source: ThemeSource;
  stylesheetUrl: string;
}

export interface CrossPackSynergyHint {
  id: string;
  sourcePackId: string;
  targetPackId: string;
  severity: 'info' | 'warning';
  message: string;
}

export interface WorkbenchSnapshot {
  spaceDir: string;
  isDemoFallback: boolean;
  profile: Profile;
  layout: Layout;
  activeTheme: ResolvedTheme | null;
  themes: ResolvedTheme[];
  packs: ResolvedPack[];
  plugins?: ResolvedPlugin[];
  crossPackSynergyHints: CrossPackSynergyHint[];
  warnings: string[];
  timestamp: string;
}

export function buildCrossPackSynergyHints(
  profile: Profile,
  enabledPackIds: readonly string[],
  packs: readonly ResolvedPack[] = []
): CrossPackSynergyHint[] {
  const hints: CrossPackSynergyHint[] = [];
  const enabledSet = new Set(enabledPackIds);
  const constraints = profile.crossPackConstraints;
  const currencySymbol = profile.preferences.currencySymbol || '¥';

  const hasFitness = enabledSet.has('pack-fitness');
  const hasChef = enabledSet.has('pack-chef');
  const hasFinance = enabledSet.has('pack-finance');
  const hasPet = enabledSet.has('pack-pet');
  const hasTravel = enabledSet.has('pack-travel');

  if (hasFitness && hasChef) {
    const parts: string[] = [];
    if (constraints.dailyCaloriesTarget) {
      parts.push(`每日热量目标 ${constraints.dailyCaloriesTarget} kcal`);
    }
    if (constraints.dailyProteinGramsTarget) {
      parts.push(`蛋白目标 ${constraints.dailyProteinGramsTarget}g`);
    }
    if (constraints.dietaryRestrictions.length > 0) {
      parts.push(`饮食偏好/禁忌：${constraints.dietaryRestrictions.join('、')}`);
    }

    const chefPack = packs.find((p) => p.manifest.id === 'pack-chef');
    const recipeCard = chefPack?.cards.find((c) => c.mold === 'recipe-steps' && c.data);
    const recipeCalories =
      recipeCard?.data && typeof recipeCard.data === 'object' && 'calories' in recipeCard.data
        ? (recipeCard.data as RecipeStepsPayload).calories
        : undefined;

    if (
      constraints.dailyCaloriesTarget &&
      typeof recipeCalories === 'number' &&
      recipeCalories > constraints.dailyCaloriesTarget * 0.55
    ) {
      hints.push({
        id: 'fitness-chef-calories-warn',
        sourcePackId: 'pack-fitness',
        targetPackId: 'pack-chef',
        severity: 'warning',
        message: `减脂 × 私厨提醒：当前推荐食谱单餐热量 ${recipeCalories} kcal，占每日目标（${constraints.dailyCaloriesTarget} kcal）较高，建议搭配轻食减量。`
      });
    } else {
      hints.push({
        id: 'fitness-chef-synergy',
        sourcePackId: 'pack-fitness',
        targetPackId: 'pack-chef',
        severity: 'info',
        message:
          parts.length > 0
            ? `减脂 × 私厨联动：${parts.join('，')}，每日食谱与采购清单将优先围绕该营养约束推荐。`
            : '减脂 × 私厨联动已开启：可在健身训练日自动调整高蛋白私厨食谱推荐。'
      });
    }
  }

  if (hasChef && hasFinance) {
    if (constraints.weeklyGroceryBudget) {
      hints.push({
        id: 'chef-finance-budget',
        sourcePackId: 'pack-chef',
        targetPackId: 'pack-finance',
        severity: 'info',
        message: `私厨 × 财务联动：每周买菜预算上限 ${currencySymbol}${constraints.weeklyGroceryBudget}，清库存菜谱优先消耗冰箱余粮。`
      });
    } else {
      hints.push({
        id: 'chef-finance-synergy',
        sourcePackId: 'pack-chef',
        targetPackId: 'pack-finance',
        severity: 'info',
        message: '私厨 × 财务联动已开启：合理规划食材采购清单有助于控制月度饮食支出。'
      });
    }
  }

  if ((hasPet && hasTravel) || (constraints.hasPets && hasTravel)) {
    const petLabel =
      constraints.petNames.length > 0 ? constraints.petNames.join(' / ') : '毛孩子';
    hints.push({
      id: 'pet-travel-synergy',
      sourcePackId: 'pack-pet',
      targetPackId: 'pack-travel',
      severity: 'warning',
      message: `养宠 × 出行提醒：计划周末或长途出行前，请确认 ${petLabel} 的寄养/喂水喂粮与携宠清单一并就绪。`
    });
  }

  // Official core productivity & life-OS plugin synergies
  const packById = new Map(packs.map((p) => [p.manifest.id, p]));
  const hasFocus = enabledSet.has('core-focus');
  const hasContextVault = enabledSet.has('core-context-vault');
  const hasCommitments = enabledSet.has('core-commitments');
  const hasSubscriptions = enabledSet.has('core-subscriptions');
  const hasPeopleCrm = enabledSet.has('core-people-crm');
  const hasReadingDigest = enabledSet.has('core-reading-digest');
  const hasAiOps = enabledSet.has('core-ai-ops');
  const hasDecisionLab = enabledSet.has('core-decision-lab');
  const hasEnergyLab = enabledSet.has('core-energy-lab');
  const hasProjects = enabledSet.has('core-projects');

  if (hasContextVault) {
    const vaultPack = packById.get('core-context-vault');
    const pendingCard = vaultPack?.cards.find(
      (c) => c.id === 'pending-memories' && c.mold === 'markdown-note' && c.data
    );
    const hasPendingMemories = Boolean(
      pendingCard?.data &&
        typeof (pendingCard.data as MarkdownNotePayload).content === 'string' &&
        (pendingCard.data as MarkdownNotePayload).content.trim().length > 0
    );
    hints.push({
      id: 'context-vault-global-rules',
      sourcePackId: 'core-context-vault',
      targetPackId: hasFocus ? 'core-focus' : 'core-context-vault',
      severity: 'info',
      message: hasPendingMemories
        ? '个人记忆库已启用：所有回答、任务规划与文案起草请优先遵循 core-context-vault 中的工作重心、沟通偏好与表达红线；当前待确认记忆池有新条目可供整理归档。'
        : '个人记忆库已启用：所有回答、任务规划与文案起草请优先遵循 core-context-vault 中的工作重心、沟通偏好与表达红线，并在捕捉到稳定偏好时追加至待确认记忆池。'
    });
  }

  if (hasCommitments) {
    const commitPack = packById.get('core-commitments');
    const ledgerCard = commitPack?.cards.find(
      (c) => c.id === 'promise-ledger' && c.mold === 'checklist-card' && c.data
    );
    const deadlineCard = commitPack?.cards.find(
      (c) => c.id === 'deadline-alerts' && c.mold === 'countdown-alert' && c.data
    );
    const openHighCount = ledgerCard?.data
      ? (ledgerCard.data as ChecklistPayload).groups
          .flatMap((g) => g.items)
          .filter((item) => !item.checked && item.priority === 'high').length
      : 0;
    const urgentDeadlines = deadlineCard?.data
      ? (deadlineCard.data as CountdownAlertPayload).events.filter(
          (e) => e.severity === 'urgent' || e.severity === 'warning'
        ).length
      : 0;
    const isUrgent = openHighCount > 0 || urgentDeadlines > 0;
    hints.push({
      id: 'commitments-focus-synergy',
      sourcePackId: 'core-commitments',
      targetPackId: hasFocus ? 'core-focus' : 'core-commitments',
      severity: isUrgent ? 'warning' : 'info',
      message: isUrgent
        ? `承诺与跟进 × 待办提醒：当前有 ${openHighCount} 项高优未履约承诺 / ${urgentDeadlines} 个临近截止节点，建议优先提升到 core-focus/today-top3，并按需检索 email-imap、work-collab 与 chat-stream 补齐跟进上下文。`
        : '承诺与跟进 × 待办联动：优先把重要对外承诺与关键回复节点同步到 core-focus/today-top3，并结合 email-imap、work-collab、chat-stream 核对遗漏事项。'
    });
  }

  if (hasSubscriptions) {
    const subPack = packById.get('core-subscriptions');
    const budgetCard = subPack?.cards.find(
      (c) => c.id === 'monthly-fixed-budget' && c.mold === 'progress-ring' && c.data
    );
    const budgetData = budgetCard?.data as ProgressRingPayload | null | undefined;
    const overBudget = Boolean(
      budgetData && budgetData.target > 0 && budgetData.current > budgetData.target
    );
    const renewalCard = subPack?.cards.find(
      (c) => c.id === 'renewal-calendar' && c.mold === 'countdown-alert' && c.data
    );
    const urgentRenewals = renewalCard?.data
      ? (renewalCard.data as CountdownAlertPayload).events.filter(
          (e) => e.severity === 'urgent' || e.severity === 'warning'
        ).length
      : 0;
    hints.push({
      id: 'subscriptions-bills-synergy',
      sourcePackId: 'core-subscriptions',
      targetPackId: hasFinance ? 'pack-finance' : 'core-subscriptions',
      severity: overBudget || urgentRenewals > 0 ? 'warning' : 'info',
      message: overBudget
        ? `订阅管理预警：本月固定订阅支出（${currencySymbol}${budgetData!.current}）已超出预算上限（${currencySymbol}${budgetData!.target}），建议结合 calendar-bills、email-imap 与密钥库已授权账单交叉核对重复或闲置订阅。`
        : `订阅管理联动：核对会员续费与月度固定成本时，可结合 calendar-bills 账单、email-imap 扣款凭证及密钥库已授权账单交叉比对${urgentRenewals > 0 ? `（当前有 ${urgentRenewals} 项临近到期提醒）` : ''}。`
    });
  }

  if (hasPeopleCrm) {
    hints.push({
      id: 'people-crm-comms-synergy',
      sourcePackId: 'core-people-crm',
      targetPackId: hasCommitments ? 'core-commitments' : 'core-people-crm',
      severity: 'info',
      message:
        '人脉备忘联动：会前准备或维护关键联系人关系时，可按需检索 email-imap 与 chat-stream 中的历史往来摘要，并将口头约定同步到承诺与跟进或待办。'
    });
  }

  if (hasReadingDigest) {
    hints.push({
      id: 'reading-digest-kb-synergy',
      sourcePackId: 'core-reading-digest',
      targetPackId: hasFocus ? 'core-focus' : 'core-reading-digest',
      severity: 'info',
      message:
        '收藏与精读联动：结合 industry-radar 资讯源与 local-docs 本地笔记筛选每日精选，并围绕 core-focus 当前任务主动回捞相关旧笔记与收藏。'
    });
  }

  if (hasAiOps) {
    hints.push({
      id: 'ai-ops-agent-logs-synergy',
      sourcePackId: 'core-ai-ops',
      targetPackId: hasSubscriptions
        ? 'core-subscriptions'
        : hasContextVault
          ? 'core-context-vault'
          : 'core-ai-ops',
      severity: 'info',
      message:
        'AI 用量与提示词联动：可按需检索 agent-logs 本地 AI 对话记录提炼高复用提示词与排错经验，结合个人记忆库沉淀固定规则，并与订阅管理对齐各平台额度与续费节点。'
    });
  }

  if (hasDecisionLab) {
    const decisionPack = packById.get('core-decision-lab');
    const reviewCard = decisionPack?.cards.find(
      (c) => c.id === 'review-reminders' && c.mold === 'countdown-alert' && c.data
    );
    const dueReviews = reviewCard?.data
      ? (reviewCard.data as CountdownAlertPayload).events.filter(
          (e) => e.severity === 'urgent' || e.severity === 'warning'
        ).length
      : 0;
    hints.push({
      id: 'decision-lab-review-synergy',
      sourcePackId: 'core-decision-lab',
      targetPackId: hasProjects ? 'core-projects' : 'core-decision-lab',
      severity: dueReviews > 0 ? 'warning' : 'info',
      message:
        dueReviews > 0
          ? `决策日志提醒：当前有 ${dueReviews} 项历史决策临近 30/90/180 天回访节点，建议结合 local-docs 背景资料对照预期与实际结果并更新偏差总结。`
          : '决策日志联动：评估关键方案或复盘历史决策时，可按需检索 local-docs 资料与个人记忆库原则对照风险，并将拍板结论同步关联到项目管理。'
    });
  }

  if (hasEnergyLab) {
    hints.push({
      id: 'energy-lab-focus-synergy',
      sourcePackId: 'core-energy-lab',
      targetPackId: hasFocus ? 'core-focus' : 'core-energy-lab',
      severity: 'info',
      message:
        '健康与精力联动：结合近两周精力评分与微习惯热力图安排 core-focus 高负荷任务时段，在低精力窗口优先穿插轻量事务或恢复流程。'
    });
  }

  if (hasProjects) {
    hints.push({
      id: 'projects-focus-synergy',
      sourcePackId: 'core-projects',
      targetPackId: hasFocus ? 'core-focus' : 'core-projects',
      severity: 'info',
      message:
        '项目管理联动：结合 agent-logs、local-docs 与 work-collab 更新精简项目 STATE 摘要，并将各项目卡点拆解为下一步最小行动推送到 core-focus/today-top3。'
    });
  }

  const coveredPairs = new Set(
    hints.map((h) => `${h.sourcePackId}->${h.targetPackId}`)
  );

  for (const pack of packs) {
    if (!enabledSet.has(pack.manifest.id)) continue;
    for (const link of pack.manifest.crossPackLinks) {
      if (!enabledSet.has(link.targetPackId)) continue;
      const forwardKey = `${pack.manifest.id}->${link.targetPackId}`;
      const reverseKey = `${link.targetPackId}->${pack.manifest.id}`;
      if (coveredPairs.has(forwardKey) || coveredPairs.has(reverseKey)) {
        continue;
      }
      coveredPairs.add(forwardKey);
      hints.push({
        id: `link-${pack.manifest.id}-${link.targetPackId}`,
        sourcePackId: pack.manifest.id,
        targetPackId: link.targetPackId,
        severity: 'info',
        message: `${pack.manifest.name}联动：${link.relation}`
      });
    }
  }

  return hints;
}
