import type { MoldId, RecipeStepsPayload } from '../schema/molds.js';
import {
  MOLD_AESTHETIC_DEFAULTS,
  type MoldAestheticDefault,
  type PackManifest
} from '../schema/pack.js';

export interface DomainProfileContext {
  packCategory?: PackManifest['category'];
  packName?: string;
  cardTitle?: string;
}

export interface MoldSemanticMeta extends MoldAestheticDefault {
  emptyKicker: string;
}

export function getMoldSemanticMeta(mold: MoldId): MoldSemanticMeta {
  const base = MOLD_AESTHETIC_DEFAULTS[mold];
  return {
    ...base,
    emptyKicker: `${base.eyebrow} · 空白画布`
  };
}

function isCustomDomainContext(packId: string, context?: DomainProfileContext): boolean {
  return (
    context?.packCategory === 'custom' ||
    packId.startsWith('custom-') ||
    packId.startsWith('hobby-')
  );
}

export interface RecipeStepsDomainProfile {
  mode: 'culinary' | 'workout' | 'brew' | 'routine';
  prepTimeLabel: string;
  servingsLabel: string;
  servingsUnit: string;
  caloriesLabel: string;
  showCalories: boolean;
  ingredientsHeading: string;
  ingredientsToggleHint: string;
  addIngredientLabel: string;
  stepsHeading: string;
  addStepLabel: string;
  emptyText: string;
  emptyStepsText: string;
  ingredientNameLabel: string;
  ingredientNamePlaceholder: string;
  ingredientAmountLabel: string;
  ingredientAmountPlaceholder: string;
  ingredientStockLabel: string;
  defaultIngredientAmount: string;
  stepTitlePlaceholder: string;
  stepInstructionPlaceholder: string;
  tagsPlaceholder: string;
  tipsPlaceholder: string;
  showNutritionConstraints: boolean;
  enableMissingToGrocery: boolean;
  starterTemplate?: {
    buttonLabel: string;
    payload: RecipeStepsPayload;
  };
}

export interface ProgressRingDomainProfile {
  deltaActionLabel: string;
  deltaPlaceholder: string;
  deltaAriaLabel: string;
}

export interface GalleryShelfDomainProfile {
  mode?: 'shelf' | 'bookmarks';
  titlePlaceholder: string;
  subtitleLabel: string;
  subtitlePlaceholder: string;
  tagsPlaceholder: string;
  defaultEmoji: string;
  defaultStatus: string;
  statusOptions: readonly string[];
  emptyText: string;
  addToolbarLabel: string;
  enableSplitToFocus: boolean;
}

export interface CountdownRecurringPreset {
  label: string;
  cycleDays: number;
  category: string;
  severity: 'info' | 'warning' | 'urgent';
  note?: string;
}

export interface CountdownAlertDomainProfile {
  emptyText: string;
  labelPlaceholder: string;
  categoryPlaceholder: string;
  notePlaceholder: string;
  recurringPresets?: readonly CountdownRecurringPreset[];
  categoryPresets?: readonly string[];
}

export interface HeatmapStreakDomainProfile {
  emptyCompactText: string;
  emptyFullText: string;
  notePlaceholder: string;
}

export interface ChecklistCardDomainProfile {
  emptyText: string;
  quickAddPlaceholder: string;
  defaultGroupLabel: string;
}

export interface MetricTrendDomainProfile {
  emptyText: string;
  valuePlaceholder: string;
  notePlaceholder: string;
  connectorShortcut?: {
    label: string;
    connectorId?: string;
    primaryInEmpty?: boolean;
  };
}

export interface MarkdownNoteDomainProfile {
  emptyText: string;
  suppressedEmptyText?: string;
  quickPlaceholder: string;
  quickAriaLabel: string;
  enableWeeklyReviewAction?: boolean;
  starterTemplate?: {
    buttonLabel: string;
    content: string;
    defaultTags?: string[];
  };
}

const WORKOUT_SPLIT_STARTER: RecipeStepsPayload = {
  prepTimeMinutes: 45,
  servings: 1,
  tags: ['三分化', '力量训练'],
  ingredients: [],
  steps: [
    {
      stepNumber: 1,
      title: '热身激活',
      instruction: '动态拉伸与关节活动 5-8 分钟，用轻重量唤醒今日目标肌群。',
      durationMinutes: 8
    },
    {
      stepNumber: 2,
      title: '主项复合动作',
      instruction: '按当日推 / 拉 / 腿分化填入 2-3 个主项动作与组次节奏。',
      durationMinutes: 30
    },
    {
      stepNumber: 3,
      title: '收尾拉伸',
      instruction: '针对训练肌群静态拉伸与呼吸放松，补水收尾。',
      durationMinutes: 7
    }
  ],
  tips: '根据当日体感循序渐进，优先保证动作质量与组间恢复。'
};

export function getRecipeStepsProfile(
  packId = '',
  cardId = '',
  context?: DomainProfileContext
): RecipeStepsDomainProfile {
  const semanticText = `${packId} ${cardId} ${context?.packName ?? ''} ${context?.cardTitle ?? ''}`;

  if (
    packId === 'pack-fitness' ||
    cardId === 'split-plan' ||
    (isCustomDomainContext(packId, context) &&
      /训练|健身|分化|力量|拉伸|瑜伽|workout|train|gym|yoga/i.test(semanticText))
  ) {
    return {
      mode: 'workout',
      prepTimeLabel: '预计时长',
      servingsLabel: '训练轮次',
      servingsUnit: '轮',
      caloriesLabel: '预计消耗',
      showCalories: true,
      ingredientsHeading: '装备与热身清单',
      ingredientsToggleHint: '点按切换备齐状态',
      addIngredientLabel: '添加装备或补给',
      stepsHeading: '训练动作流程',
      addStepLabel: '添加训练动作',
      emptyText: '还没有编排训练计划，添加装备或第一个训练动作，或一键套用三分化空框架。',
      emptyStepsText: '还没有训练动作记录。',
      ingredientNameLabel: '装备或补给名称',
      ingredientNamePlaceholder: '如：弹力带 / 护腕',
      ingredientAmountLabel: '数量或规格',
      ingredientAmountPlaceholder: '数量（默认 1 份）',
      ingredientStockLabel: '已备齐',
      defaultIngredientAmount: '1 份',
      stepTitlePlaceholder: '环节标题（可选，如 热身激活 / 主项）',
      stepInstructionPlaceholder: '如：高位下拉 4×10，组间休 90 秒',
      tagsPlaceholder: '如 三分化 力量',
      tipsPlaceholder: '可选，如 动作要点或组休提醒',
      showNutritionConstraints: false,
      enableMissingToGrocery: false,
      ...(cardId === 'split-plan' || packId === 'pack-fitness'
        ? {
            starterTemplate: {
              buttonLabel: '套用三分化空框架',
              payload: WORKOUT_SPLIT_STARTER
            }
          }
        : {})
    };
  }

  if (
    packId === 'hobby-pourover' ||
    cardId === 'brew-guide' ||
    (isCustomDomainContext(packId, context) &&
      /咖啡|手冲|茶艺|泡茶|萃取|brew|pourover|coffee|espresso|tea/i.test(semanticText))
  ) {
    return {
      mode: 'brew',
      prepTimeLabel: '总萃取时长',
      servingsLabel: '出品杯数',
      servingsUnit: '杯',
      caloriesLabel: '',
      showCalories: false,
      ingredientsHeading: '器具与用料',
      ingredientsToggleHint: '点按切换备料状态',
      addIngredientLabel: '添加器具或豆子',
      stepsHeading: '注水步骤',
      addStepLabel: '添加注水步骤',
      emptyText: '还没有记录冲煮参数，先添加器具或豆子与注水步骤吧。',
      emptyStepsText: '还没有注水步骤记录。',
      ingredientNameLabel: '器具或豆子名称',
      ingredientNamePlaceholder: '如：V60 滤纸 / 浅烘埃塞豆',
      ingredientAmountLabel: '克重或容量',
      ingredientAmountPlaceholder: '如：15g / 225ml',
      ingredientStockLabel: '已有库存',
      defaultIngredientAmount: '适量',
      stepTitlePlaceholder: '阶段标题（可选，如 闷蒸 / 中段注水）',
      stepInstructionPlaceholder: '如：91℃ 绕圈注水至 150g，保持粉床平稳',
      tagsPlaceholder: '如 V60 浅烘',
      tipsPlaceholder: '可选，如 研磨度或水温微调建议',
      showNutritionConstraints: false,
      enableMissingToGrocery: false
    };
  }

  const looksCulinary =
    packId === 'pack-chef' ||
    cardId === 'tonight-recipe' ||
    /菜|食谱|料理|烹饪|烘焙|主菜|晚餐|早餐|厨房|甜品|recipe|cook|chef|meal|bake|food/i.test(
      semanticText
    );

  if (isCustomDomainContext(packId, context) && !looksCulinary) {
    return {
      mode: 'routine',
      prepTimeLabel: '预计耗时',
      servingsLabel: '执行轮次',
      servingsUnit: '次',
      caloriesLabel: '',
      showCalories: false,
      ingredientsHeading: '准备与材料',
      ingredientsToggleHint: '点按切换备齐状态',
      addIngredientLabel: '添加准备项',
      stepsHeading: '执行步骤',
      addStepLabel: '添加步骤',
      emptyText: '还没有编排流程步骤，添加第一项准备材料或第一步执行指引吧。',
      emptyStepsText: '还没有流程步骤记录。',
      ingredientNameLabel: '准备项名称',
      ingredientNamePlaceholder: '如：核心工具 / 关键材料',
      ingredientAmountLabel: '规格或数量',
      ingredientAmountPlaceholder: '数量（默认 1 份）',
      ingredientStockLabel: '已备齐',
      defaultIngredientAmount: '1 份',
      stepTitlePlaceholder: '阶段标题（可选，如 准备 / 执行 / 收尾）',
      stepInstructionPlaceholder: '填写这一步的具体做法或节奏要点…',
      tagsPlaceholder: '如 流程 常规',
      tipsPlaceholder: '可选，如 注意事项或经验小贴士',
      showNutritionConstraints: false,
      enableMissingToGrocery: false
    };
  }

  const isChefTonight = packId === 'pack-chef' && cardId === 'tonight-recipe';
  return {
    mode: 'culinary',
    prepTimeLabel: '备菜时长',
    servingsLabel: '出品分量',
    servingsUnit: '份',
    caloriesLabel: '估算热量',
    showCalories: true,
    ingredientsHeading: '食材与库存',
    ingredientsToggleHint: '点按切换库存状态',
    addIngredientLabel: '添加食材',
    stepsHeading: '烹饪步骤',
    addStepLabel: '添加步骤',
    emptyText: '还没有添加食材和步骤，从第一味食材或第一步开始记录吧。',
    emptyStepsText: '还没有步骤记录。',
    ingredientNameLabel: '食材名称',
    ingredientNamePlaceholder: '如：鸡胸肉',
    ingredientAmountLabel: '用量',
    ingredientAmountPlaceholder: '用量（默认 适量）',
    ingredientStockLabel: '已有库存',
    defaultIngredientAmount: '适量',
    stepTitlePlaceholder: '步骤标题（可选，如 备菜）',
    stepInstructionPlaceholder: '填写具体操作说明…',
    tagsPlaceholder: '如 高蛋白 快手',
    tipsPlaceholder: '可选，如 火候或替换建议',
    showNutritionConstraints: isChefTonight,
    enableMissingToGrocery: isChefTonight
  };
}

export function getSmartProgressStep(unit: string, target: number): number {
  const normalized = unit.trim().toLowerCase();
  if (
    normalized === '元' ||
    normalized === '¥' ||
    normalized === 'rmb' ||
    normalized === '块'
  ) {
    if (target >= 5000) return 500;
    if (target >= 500) return 100;
    return 10;
  }
  if (normalized === 'kcal' || normalized === '千卡' || normalized === '大卡') {
    return 100;
  }
  if (normalized === 'ml' || normalized === '毫升') {
    return 250;
  }
  if (normalized === 'g' || normalized === '克') {
    return 10;
  }
  if (normalized === 'kg' || normalized === '公斤' || normalized === '斤') {
    return 0.5;
  }
  if (normalized === '小时' || normalized === 'h' || normalized === 'hr' || normalized === 'hrs') {
    return 0.5;
  }
  if (normalized === '%') {
    return 5;
  }
  if (normalized === '分钟' || normalized === 'min') {
    return 15;
  }
  return 1;
}

export function getProgressRingProfile(
  _packId = '',
  _cardId = '',
  unit = ''
): ProgressRingDomainProfile {
  const normalized = unit.trim().toLowerCase();
  const isCurrency =
    normalized === '元' ||
    normalized === '¥' ||
    normalized === 'rmb' ||
    normalized === '块';
  if (isCurrency) {
    return {
      deltaActionLabel: '存入',
      deltaPlaceholder: '存入金额',
      deltaAriaLabel: '快速存入数值'
    };
  }
  return {
    deltaActionLabel: '累加',
    deltaPlaceholder: unit ? `累加 ${unit}` : '累加数值',
    deltaAriaLabel: '快速累加数值'
  };
}

export function getGalleryShelfProfile(
  packId = '',
  cardId = '',
  context?: DomainProfileContext
): GalleryShelfDomainProfile {
  const semanticText = `${packId} ${cardId} ${context?.packName ?? ''} ${context?.cardTitle ?? ''}`;

  if (
    packId === 'core-reading-digest' ||
    cardId === 'daily-picks' ||
    /收藏夹|书签|网址收藏|剪藏|bookmark|bookmarks/i.test(semanticText)
  ) {
    return {
      mode: 'bookmarks',
      titlePlaceholder: '标题（外部链接可自动识别，留空会自动生成）',
      subtitleLabel: '来源 / 站点 / 作者',
      subtitlePlaceholder: '如：github.com / 公众号 / 书名作者',
      tagsPlaceholder: '空格或逗号分隔，如 工具 设计 灵感',
      defaultEmoji: '🔖',
      defaultStatus: '常用',
      statusOptions: ['常用', '稍后看', '灵感参考', '精选', '已归档'],
      emptyText: '收藏夹还是空的，存下第一条外部网页链接、参考图文或文字摘录吧。',
      addToolbarLabel: '收藏链接',
      enableSplitToFocus: false
    };
  }

  if (cardId === 'media-shelf' || packId === 'pack-learning') {
    return {
      titlePlaceholder: '书名、播客、课程或纪录片',
      subtitleLabel: '作者 / 讲师 / 平台',
      subtitlePlaceholder: '如：作者名 / 播客节目 / 平台',
      tagsPlaceholder: '空格或逗号分隔，如 社科 方法论 推荐',
      defaultEmoji: '📘',
      defaultStatus: '想读',
      statusOptions: ['想读', '在读', '已读完', '想看', '已看完', '在听'],
      emptyText: '书影橱窗还是空的，放进第一本想读的书、播客或纪录片吧。',
      addToolbarLabel: '添加书影',
      enableSplitToFocus: cardId === 'media-shelf'
    };
  }

  if (cardId === 'weekend-spots' || packId === 'pack-travel') {
    return {
      titlePlaceholder: '目的地、营地或徒步路线',
      subtitleLabel: '车程 / 路线简介',
      subtitlePlaceholder: '如：车程 1.5h · 轻徒步 5km',
      tagsPlaceholder: '空格或逗号分隔，如 徒步 露营 亲子',
      defaultEmoji: '⛰️',
      defaultStatus: '想去',
      statusOptions: ['想去', '本周拟去', '已打卡', '二刷推荐'],
      emptyText: '周边目的地墙还是空的，收藏第一个周末放风好去处吧。',
      addToolbarLabel: '添加目的地',
      enableSplitToFocus: false
    };
  }

  if (cardId === 'bean-shelf' || packId === 'hobby-pourover') {
    return {
      titlePlaceholder: '产地 / 豆名 / 烘焙商',
      subtitleLabel: '烘焙度 / 风味笔记',
      subtitlePlaceholder: '如：浅烘 · 柑橘与白桃尾韵',
      tagsPlaceholder: '空格或逗号分隔，如 浅烘 水洗 花香',
      defaultEmoji: '☕',
      defaultStatus: '在喝',
      statusOptions: ['待开封', '养豆中', '在喝', '已喝完'],
      emptyText: '风味豆单架还是空的，放进第一支在喝或待开封的咖啡豆吧。',
      addToolbarLabel: '添加豆单',
      enableSplitToFocus: false
    };
  }

  if (cardId === 'film-rolls' || packId === 'hobby-photo') {
    return {
      titlePlaceholder: '胶卷型号或专题卷名',
      subtitleLabel: '感光度 / 剩余张数',
      subtitlePlaceholder: '如：ISO 400 · 36 张',
      tagsPlaceholder: '空格或逗号分隔，如 街拍 人像 夜景',
      defaultEmoji: '🎞️',
      defaultStatus: '待拍',
      statusOptions: ['待拍', '机内拍摄', '待冲扫', '已冲扫'],
      emptyText: '胶片与成片架还是空的，记下第一卷机内胶片或待冲扫胶卷吧。',
      addToolbarLabel: '添加胶卷',
      enableSplitToFocus: false
    };
  }

  if (cardId === 'game-shelf' || packId === 'hobby-gaming') {
    return {
      titlePlaceholder: '游戏名称',
      subtitleLabel: '平台 / 游玩时长',
      subtitlePlaceholder: '如：Steam / Switch · 12h',
      tagsPlaceholder: '空格或逗号分隔，如 独立 动作 剧情',
      defaultEmoji: '🎮',
      defaultStatus: '在玩',
      statusOptions: ['愿望单', '在玩', '常驻', '已通关', '搁置'],
      emptyText: '游戏收藏架还是空的，放进第一部在玩或愿望单作品吧。',
      addToolbarLabel: '添加游戏',
      enableSplitToFocus: false
    };
  }

  if (cardId === 'memo-list' || packId === 'core-memo') {
    return {
      titlePlaceholder: '备忘标题或一句话主题',
      subtitleLabel: '一句话摘要',
      subtitlePlaceholder: '可选，提炼最核心的要点或背景',
      tagsPlaceholder: '空格或逗号分隔，如 重要 跟进 会议',
      defaultEmoji: '📝',
      defaultStatus: '日常',
      statusOptions: ['日常', '人脉', '会议', '灵感', '事项'],
      emptyText: '还没有备忘记录，添加第一条备忘或用 AI 提示词快速录入吧。',
      addToolbarLabel: '新建备忘',
      enableSplitToFocus: true
    };
  }

  if (cardId === 'recent-notes' || packId === 'core-obsidian') {
    return {
      titlePlaceholder: '笔记标题',
      subtitleLabel: '仓库 / 目录',
      subtitlePlaceholder: '自动同步自本机 Obsidian 仓库',
      tagsPlaceholder: '空格或逗号分隔，如 Obsidian 双链笔记',
      defaultEmoji: '📄',
      defaultStatus: '最近修改',
      statusOptions: ['最近修改'],
      emptyText: '接入本地 Obsidian 仓库后，这里会自动按修改时间列出最近编辑的笔记。',
      addToolbarLabel: '进入笔记库',
      enableSplitToFocus: false
    };
  }

  if (isCustomDomainContext(packId, context)) {
    const label = context?.cardTitle?.trim() || context?.packName?.trim();
    return {
      titlePlaceholder: '条目名称、作品或收藏标的',
      subtitleLabel: '副标题 / 来源 / 参数',
      subtitlePlaceholder: '可选，如作者、型号、产地或风格',
      tagsPlaceholder: '空格或逗号分隔，如 精选 常用 推荐',
      defaultEmoji: '✦',
      defaultStatus: '进行中',
      statusOptions: ['计划中', '进行中', '已收藏', '已完成'],
      emptyText: label
        ? `「${label}」还是空白陈列架，添加第一条收藏或作品记录吧。`
        : '陈列架还是空的，添加第一条你想珍藏的条目、作品或灵感吧。',
      addToolbarLabel: '添加条目',
      enableSplitToFocus: false
    };
  }

  return {
    titlePlaceholder: '书名、影片、豆单或目的地',
    subtitleLabel: '副标题 / 作者',
    subtitlePlaceholder: '可选，如作者或产地',
    tagsPlaceholder: '空格或逗号分隔，如 收藏 推荐',
    defaultEmoji: '✨',
    defaultStatus: '收藏',
    statusOptions: ['收藏', '进行中', '已完成'],
    emptyText: '橱窗还是空的，放进第一件你想收藏的书影、好物或灵感吧。',
    addToolbarLabel: '添加收藏',
    enableSplitToFocus: false
  };
}

const PET_CARE_PRESETS: readonly CountdownRecurringPreset[] = [
  {
    label: '体外驱虫',
    cycleDays: 30,
    category: '健康',
    severity: 'warning',
    note: '按体重规范滴涂或口服，留存批次与反应记录'
  },
  {
    label: '年度疫苗',
    cycleDays: 365,
    category: '健康',
    severity: 'info',
    note: '提前预约宠物医院并携带免疫记录本'
  },
  {
    label: '换水滤芯',
    cycleDays: 30,
    category: '护理',
    severity: 'info',
    note: '清洗饮水机水泵并更换新滤芯'
  },
  {
    label: '洗护剪甲',
    cycleDays: 14,
    category: '护理',
    severity: 'info',
    note: '修剪指尖、检查耳道与脚垫状态'
  },
  {
    label: '主粮补货',
    cycleDays: 45,
    category: '补货',
    severity: 'warning',
    note: '检查余粮与保质期，提前下单避免断粮'
  }
];

const PLANT_CARE_PRESETS: readonly CountdownRecurringPreset[] = [
  {
    label: '观叶浇水',
    cycleDays: 7,
    category: '浇水',
    severity: 'warning',
    note: '表土干透 2-3cm 再缓慢浇透'
  },
  {
    label: '多肉控水',
    cycleDays: 14,
    category: '浇水',
    severity: 'info',
    note: '确认叶片微软、盆土干透后再补水'
  },
  {
    label: '液肥追肥',
    cycleDays: 14,
    category: '施肥',
    severity: 'info',
    note: '薄肥勤施，傍晚沿盆边缓慢浇灌'
  },
  {
    label: '叶面检查',
    cycleDays: 14,
    category: '养护',
    severity: 'info',
    note: '擦拭叶面灰尘并检查叶背状态'
  }
];

export function getCountdownAlertProfile(
  packId = '',
  cardId = '',
  context?: DomainProfileContext
): CountdownAlertDomainProfile {
  if (cardId === 'pet-countdowns' || packId === 'pack-pet') {
    return {
      emptyText: '还没有倒计时提醒，点下方常用养护周期一键添加，或手动记下健康节点。',
      labelPlaceholder: '如：体内外驱虫 / 年度疫苗 / 主粮补货',
      categoryPlaceholder: '如：健康 / 护理 / 补货',
      notePlaceholder: '补充体重剂量或品牌备忘（可选）',
      ...(cardId === 'pet-countdowns' ? { recurringPresets: PET_CARE_PRESETS } : {})
    };
  }

  if (cardId === 'plant-care-timer' || packId === 'hobby-plants') {
    return {
      emptyText: '还没有倒计时提醒，点下方常用养护周期一键添加，按季节控水不遗漏。',
      labelPlaceholder: '如：龟背竹透水 / 迷迭香施液肥',
      categoryPlaceholder: '如：浇水 / 施肥 / 养护',
      notePlaceholder: '补充浇水量或光照提醒（可选）',
      ...(cardId === 'plant-care-timer' ? { recurringPresets: PLANT_CARE_PRESETS } : {})
    };
  }

  if (cardId === 'trip-countdown' || packId === 'pack-travel') {
    return {
      emptyText: '还没有倒计时提醒，记下下一次周末放风或长途出发节点吧。',
      labelPlaceholder: '如：杭州周末踏青',
      categoryPlaceholder: '如：周末徒步 / 短途高铁 / 自驾',
      notePlaceholder: '补充车次、营地预约或天气确认事项（可选）',
      categoryPresets: ['周末徒步', '短途高铁', '自驾', '长途旅行']
    };
  }

  if (isCustomDomainContext(packId, context)) {
    const label = context?.cardTitle?.trim() || context?.packName?.trim();
    return {
      emptyText: label
        ? `「${label}」还没有周期或倒计时节点，添加第一个重要时间锚点吧。`
        : '还没有倒计时节点，添加第一个重要日程或周期提醒吧。',
      labelPlaceholder: '如：器材保养 / 比赛日 / 周期复查',
      categoryPlaceholder: '可选，如 节点 / 保养 / 计划',
      notePlaceholder: '补充准备要点或注意事项（可选）'
    };
  }

  return {
    emptyText: '还没有倒计时提醒，记下重要日程、账单或周期养护节点吧。',
    labelPlaceholder: '如：信用卡还款 / 体检预约 / 出行出发',
    categoryPlaceholder: '可选，如 账单 / 养护',
    notePlaceholder: '补充注意事项（可选）'
  };
}

export function getHeatmapCheckInStep(targetPerDay: number): number {
  if (!Number.isFinite(targetPerDay) || targetPerDay < 10) return 1;
  return Math.min(10, Math.max(5, Math.round(targetPerDay / 2)));
}

export function getHeatmapStreakProfile(
  packId = '',
  cardId = '',
  context?: DomainProfileContext
): HeatmapStreakDomainProfile {
  if (cardId === 'activity-heatmap' || packId === 'core-review') {
    return {
      emptyCompactText: '还没有打卡记录，点一下开启今天的联动活跃足迹。',
      emptyFullText: '还没有打卡记录。点击上方今日打卡或通过复盘分舱同步今日活跃度，点击任意日期格可补充备注。',
      notePlaceholder: '备注（可选，如 完成今日三件要事与晚间阅读）'
    };
  }

  if (cardId === 'workout-streak' || packId === 'pack-fitness') {
    return {
      emptyCompactText: '还没有打卡记录，完成今天训练后点一下记下来。',
      emptyFullText: '还没有打卡记录。完成训练后点上方打卡，点击任意日期格可补录训练部位或时长。',
      notePlaceholder: '备注（可选，如 上肢推日 45 分钟 / 慢跑 5km）'
    };
  }

  if (cardId === 'guitar-streak' || packId === 'hobby-guitar') {
    return {
      emptyCompactText: '还没有打卡记录，拿起琴练一会儿就点一下记下来。',
      emptyFullText: '还没有打卡记录。练琴后点击上方快速累加时长，点击任意日期格可记录节拍器速度或练习片段。',
      notePlaceholder: '备注（可选，如 节拍器 76 BPM 爬格子 / 副歌扫弦）'
    };
  }

  if (isCustomDomainContext(packId, context)) {
    const label = context?.cardTitle?.trim() || context?.packName?.trim();
    return {
      emptyCompactText: label
        ? `「${label}」等待第一次打卡，点一下开启连续节律。`
        : '还没有打卡记录，点一下开启今天的第一笔节律。',
      emptyFullText:
        '还没有打卡记录。点击上方今日打卡开启连续足迹，后续点击任意日期格即可补录数值或写下备注。',
      notePlaceholder: '备注（可选，如 今日状态、时长或收获）'
    };
  }

  return {
    emptyCompactText: '还没有打卡记录，点一下开始今天的第一笔。',
    emptyFullText: '还没有打卡记录。点击上方今日打卡开启连续记录，后续点击任意日期格即可补录或写备注。',
    notePlaceholder: '备注（可选，如 今日打卡详情）'
  };
}

export function getChecklistCardProfile(
  packId = '',
  cardId = '',
  context?: DomainProfileContext
): ChecklistCardDomainProfile {
  if (cardId === 'grocery-list' || packId === 'pack-chef') {
    return {
      emptyText: '买菜清单还是空的，记下要采购的生鲜、主食或厨房常备调味吧。',
      quickAddPlaceholder: '+ 添加食材或日用品，回车保存…',
      defaultGroupLabel: '生鲜采购'
    };
  }

  if (cardId === 'packing-checklist' || packId === 'pack-travel') {
    return {
      emptyText: '出行装备清单还是空的，列好证件、衣物与随身装备，出发前逐项打勾。',
      quickAddPlaceholder: '+ 添加要带的行李物品，回车保存…',
      defaultGroupLabel: '出行装备'
    };
  }

  if (cardId === 'pet-care-checklist' || packId === 'pack-pet') {
    return {
      emptyText: '护理与囤货清单还是空的，记下日常护理或主粮用品补货事项吧。',
      quickAddPlaceholder: '+ 添加护理或补货事项，回车保存…',
      defaultGroupLabel: '日常护理'
    };
  }

  if (cardId === 'camera-kit' || packId === 'hobby-photo') {
    return {
      emptyText: '扫街检查单还是空的，列好电池、胶卷与镜头配件，轻装出门不漏带。',
      quickAddPlaceholder: '+ 添加随身器材或检查项，回车保存…',
      defaultGroupLabel: '核心器材'
    };
  }

  if (cardId === 'pending-triage') {
    return {
      emptyText: '整理池已清空，待归档的灵感或随手备忘可以先记在这里。',
      quickAddPlaceholder: '+ 添加待归档事项，回车保存…',
      defaultGroupLabel: '待整理'
    };
  }

  if (isCustomDomainContext(packId, context)) {
    const label = context?.cardTitle?.trim() || context?.packName?.trim();
    return {
      emptyText: label
        ? `「${label}」还是空的，直接在下方写下第一项行动计划吧。`
        : '清单还是空的，直接在下方写下第一项行动计划吧。',
      quickAddPlaceholder: '+ 记下第一项行动，回车保存…',
      defaultGroupLabel: '核心清单'
    };
  }

  return {
    emptyText: '清单还是空的，写下今天最想推进的一件小事吧。',
    quickAddPlaceholder: '+ 添加待办，回车保存…',
    defaultGroupLabel: '待办'
  };
}

export function getMetricTrendProfile(
  packId = '',
  cardId = '',
  unit = '',
  context?: DomainProfileContext
): MetricTrendDomainProfile {
  if (cardId === 'monthly-budget' || packId === 'pack-finance') {
    return {
      emptyText: '还没有消费支出记录，记下第一笔或导入账单数据源自动统计趋势。',
      valuePlaceholder: `金额 (${unit || '元'})`,
      notePlaceholder: '备注（可选，如 本周餐饮 / 买菜）',
      connectorShortcut: {
        label: '导入账单数据源',
        connectorId: 'calendar-bills',
        primaryInEmpty: false
      }
    };
  }

  if (cardId === 'weight-trend' || packId === 'pack-fitness') {
    return {
      emptyText: '还没有体重记录，记下今天晨起空腹体重即可生成变化曲线。',
      valuePlaceholder: `体重 (${unit || 'kg'})`,
      notePlaceholder: '备注（可选，如 晨起空腹）'
    };
  }

  if (cardId === 'pet-weight' || packId === 'pack-pet') {
    return {
      emptyText: '还没有毛孩子体重记录，居家抱称记下第一笔即可追踪成长曲线。',
      valuePlaceholder: `体重 (${unit || 'kg'})`,
      notePlaceholder: '备注（可选，如 换粮两周 / 体检称重）'
    };
  }

  if (isCustomDomainContext(packId, context)) {
    const label = context?.cardTitle?.trim() || context?.packName?.trim();
    return {
      emptyText: label
        ? `「${label}」还没有记录，填入第一个数值即可绘制趋势曲线。`
        : '还没有趋势记录，填入第一个数值即可生成变化曲线。',
      valuePlaceholder: unit ? `数值 (${unit})` : '数值',
      notePlaceholder: '备注（可选，如 当日条件或感受）'
    };
  }

  return {
    emptyText: '还没有数据记录，记下第一个数据点即可生成趋势图。',
    valuePlaceholder: unit ? `数值 (${unit})` : '数值',
    notePlaceholder: '备注（可选）'
  };
}

export function getMarkdownNoteProfile(
  packId = '',
  cardId = '',
  context?: DomainProfileContext
): MarkdownNoteDomainProfile {
  if (cardId === 'quick-inbox') {
    return {
      emptyText: '还没有灵感记录，随时在下面记下一条想法、书单或链接。',
      quickPlaceholder: '+ 记一条灵感，回车保存…',
      quickAriaLabel: '记一条灵感'
    };
  }

  if (cardId === 'weekly-review' || packId === 'core-review') {
    return {
      emptyText:
        '还没有本周复盘草稿。点击下方一键汇总各板块真实记录生成初稿，或直接写下本周反思。',
      suppressedEmptyText:
        '点击上方「汇总本周复盘草稿」自动整理，或直接开始书写本周复盘。',
      quickPlaceholder: '+ 补一条本周收获或下周调整，回车保存…',
      quickAriaLabel: '补充复盘要点',
      enableWeeklyReviewAction: true
    };
  }

  if (cardId === 'fridge-inventory') {
    return {
      emptyText:
        '冰箱与储物清单还是空的，可以一键套用冷藏 / 冷冻分区模板，或直接记下待消耗食材。',
      quickPlaceholder: '+ 记一项冰箱现有食材或保质提醒，回车保存…',
      quickAriaLabel: '记录冰箱食材',
      starterTemplate: {
        buttonLabel: '套用冷藏 / 冷冻分区模板',
        content: '### 冷藏室\n\n### 冷冻室\n\n### 干货与调味',
        defaultTags: ['清库存']
      }
    };
  }

  if (cardId === 'expense-notes' || packId === 'pack-finance') {
    return {
      emptyText: '还没有消费随手记，记下今天的日常花销、大额决策或省钱心得吧。',
      quickPlaceholder: '+ 记一笔花销或备注（如 买菜 48 元），回车保存…',
      quickAriaLabel: '记录消费随手记'
    };
  }

  if (cardId === 'reading-quotes' || packId === 'pack-learning') {
    return {
      emptyText: '金句本还是空的，随时记下读书、播客或观影时让你停下来思考的一句话。',
      quickPlaceholder: '+ 摘录一句书影金句或观点，回车保存…',
      quickAriaLabel: '摘录书影金句'
    };
  }

  if (cardId === 'plant-journal' || packId === 'hobby-plants') {
    return {
      emptyText: '阳台生长观察笔记还是空的，记下抽新叶、换盆或季节光照变化吧。',
      quickPlaceholder: '+ 记录一笔植物长势或光照观察，回车保存…',
      quickAriaLabel: '记录植物观察'
    };
  }

  if (cardId === 'writing-topics' || packId === 'hobby-writing') {
    return {
      emptyText: '选题灵感卡还是空的，先把冒出来的标题、开头或观点落在这里。',
      quickPlaceholder: '+ 记一个文章选题或开头灵感，回车保存…',
      quickAriaLabel: '记录写作选题'
    };
  }

  if (cardId === 'game-notes' || packId === 'hobby-gaming') {
    return {
      emptyText: '通关备忘还是空的，记下当前主线进度、打法心得或关注的新作消息。',
      quickPlaceholder: '+ 记一条通关进度或好游备注，回车保存…',
      quickAriaLabel: '记录游戏备忘'
    };
  }

  if (cardId === 'focus-rhythm') {
    return {
      emptyText: '还没有记录今日节奏，写下今天想保护的深度专注块或晚间收尾边界吧。',
      quickPlaceholder: '+ 记一条专注时段或收尾提醒，回车保存…',
      quickAriaLabel: '记录今日节奏'
    };
  }

  if (isCustomDomainContext(packId, context)) {
    const label = context?.cardTitle?.trim() || context?.packName?.trim();
    return {
      emptyText: label
        ? `「${label}」还是空白手札，在下方记下一行观察或点击编辑展开 Markdown。`
        : '还没有手札内容，在下方记下一行观察或点击编辑展开 Markdown。',
      quickPlaceholder: '+ 快速记录一条观察或心得，回车保存…',
      quickAriaLabel: '快速记录笔记'
    };
  }

  return {
    emptyText: '还没有笔记内容，直接记一行或点编辑展开 Markdown。',
    quickPlaceholder: '+ 快速补充一行，回车保存…',
    quickAriaLabel: '快速补充笔记'
  };
}
