import type { AccentToken } from './ids.js';
import type { Layout } from './layout.js';
import type { MoldId, MoldPayloadMap, RecipeStepsPayload } from './molds.js';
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
