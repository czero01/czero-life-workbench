import type { AccentToken } from './ids.js';
import type { Layout } from './layout.js';
import type {
  CountdownAlertPayload,
  MoldId,
  MoldPayloadMap,
  RecipeStepsPayload
} from './molds.js';
import type { PackManifest } from './pack.js';
import type { PluginLoadIssue, ResolvedPlugin } from './plugin.js';
import type { Profile } from './profile.js';
import type { ThemeManifest } from './theme.js';

export type PackSource = 'core' | 'official' | 'member' | 'installed' | 'custom' | 'plugin';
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
  pluginIssues?: PluginLoadIssue[];
  workbenchVersion?: string;
  workbenchDisplayVersion?: string;
  workbenchVersionDetail?: string;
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

  // Official single-card plugin synergies
  const packById = new Map(packs.map((p) => [p.manifest.id, p]));
  const hasFocus = enabledSet.has('core-focus');
  const hasSubscriptions = enabledSet.has('core-subscriptions');
  const hasMemo = enabledSet.has('core-memo');
  const hasReadingDigest = enabledSet.has('core-reading-digest');
  const hasEnergyLab = enabledSet.has('core-energy-lab');

  if (hasSubscriptions) {
    const subPack = packById.get('core-subscriptions');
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
      targetPackId: hasFocus ? 'core-focus' : 'core-subscriptions',
      severity: urgentRenewals > 0 ? 'warning' : 'info',
      message:
        urgentRenewals > 0
          ? `订阅管理提醒：当前有 ${urgentRenewals} 项会员或周期事项临近到期，建议核对是否取消或续费，并按需结合 calendar-bills 与 email-imap 确认扣款记录。`
          : '订阅管理联动：核对会员续费与周期提醒时，可结合 calendar-bills 账单与 email-imap 通知确认到期节点。'
    });
  }

  if (hasMemo) {
    hints.push({
      id: 'memo-focus-synergy',
      sourcePackId: 'core-memo',
      targetPackId: hasFocus ? 'core-focus' : 'core-memo',
      severity: 'info',
      message:
        '备忘录联动：可结合 local-docs 与 work-collab 中的记录整理多分类备忘，也可将备忘录中待跟进的事项同步拆解到 core-focus 今日待办。'
    });
  }

  if (hasReadingDigest) {
    hints.push({
      id: 'reading-digest-kb-synergy',
      sourcePackId: 'core-reading-digest',
      targetPackId: hasFocus ? 'core-focus' : 'core-reading-digest',
      severity: 'info',
      message:
        '收藏夹联动：支持保存外部网页链接、参考图文与文字摘录，也可结合 industry-radar 资讯源与 local-docs 本地笔记筛选值得长期留存的资料，有新想法可随手记入灵感记录。'
    });
  }

  if (hasEnergyLab) {
    hints.push({
      id: 'energy-lab-focus-synergy',
      sourcePackId: 'core-energy-lab',
      targetPackId: hasFocus ? 'core-focus' : 'core-energy-lab',
      severity: 'info',
      message:
        '健康与精力联动：结合近期运动打卡记录与精力评分趋势安排 core-focus 高负荷任务时段，状态偏低时优先处理轻松事务并适当活动恢复。'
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
