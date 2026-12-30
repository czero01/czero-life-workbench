import type { AccentToken } from '../../../schema/ids.js';
import { type PackIconId, resolvePackIconId } from '../../../schema/pack-icons.js';
import type { CustomPackCreatePayload } from '../hooks/useWorkbench.js';

export interface HobbyBlueprintOptions {
  includeStarterExamples?: boolean;
}

export interface HobbyOption {
  id: string;
  packId: string;
  label: string;
  tagline: string;
  icon: PackIconId;
  accent: AccentToken;
  lifeTag: string;
  kind: 'official' | 'niche';
  previewBoards: string[];
  customBlueprint?: (options?: HobbyBlueprintOptions) => CustomPackCreatePayload;
}

function formatOffsetDate(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const CORE_RHYTHM_OPTIONS: Array<{
  packId: string;
  label: string;
  icon: PackIconId;
  desc: string;
}> = [
  { packId: 'core-focus', label: '今日主焦', icon: 'calendar', desc: '今日三件要事' },
  { packId: 'core-inbox', label: '灵感速记收件箱', icon: 'collection', desc: '随手记录想法' },
  { packId: 'core-jarvis', label: '贾维斯情报舱', icon: 'coding', desc: '跨源晨报与跟进' },
  { packId: 'core-review', label: '活跃足迹与复盘', icon: 'analytics', desc: '打卡与周期复盘' }
];

// Pack labels strictly match official packs/*/manifest.json names
export const OFFICIAL_HOBBY_OPTIONS: HobbyOption[] = [
  {
    id: 'fitness',
    packId: 'pack-fitness',
    label: '健身减脂活力包',
    tagline: '体重曲线、出勤热力与训练计划联动',
    icon: 'fitness',
    accent: 'coral',
    lifeTag: '健身减脂',
    kind: 'official',
    previewBoards: ['绘图趋势仪 · 体重曲线', '打孔打卡板 · 训练出勤']
  },
  {
    id: 'chef',
    packId: 'pack-chef',
    label: '每日私厨与清库存',
    tagline: '清冰箱食谱票与顺路买菜清单',
    icon: 'cooking',
    accent: 'sage',
    lifeTag: '每日私厨',
    kind: 'official',
    previewBoards: ['厨房食谱票 · 今晚主菜', '活页任务单 · 买菜清单']
  },
  {
    id: 'learning',
    packId: 'pack-learning',
    label: '阅读观影与充电',
    tagline: '实体书影陈列架与阶段读书进度',
    icon: 'reading',
    accent: 'plum',
    lifeTag: '深度阅读',
    kind: 'official',
    previewBoards: ['书影陈列架 · 在读观影', '精密刻度仪 · 充电进度']
  },
  {
    id: 'finance',
    packId: 'pack-finance',
    label: '攒钱记账与心愿单',
    tagline: '心愿蓄力刻度仪与月度预算追踪',
    icon: 'finance',
    accent: 'amber',
    lifeTag: '理性攒钱',
    kind: 'official',
    previewBoards: ['精密刻度仪 · 心愿蓄力', '月度预算与记账']
  },
  {
    id: 'pet',
    packId: 'pack-pet',
    label: '铲屎官养宠包',
    tagline: '驱虫疫苗翻页倒计时与口粮补货',
    icon: 'pets',
    accent: 'teal',
    lifeTag: '铲屎官',
    kind: 'official',
    previewBoards: ['翻页倒计时 · 驱虫补货', '日常照料清单']
  },
  {
    id: 'travel',
    packId: 'pack-travel',
    label: '旅行户外与周末',
    tagline: '出发翻页倒计时与轻徒步装备单',
    icon: 'travel',
    accent: 'indigo',
    lifeTag: '旅行户外',
    kind: 'official',
    previewBoards: ['翻页倒计时 · 下次出发', '周末好去处']
  }
];

export const NICHE_HOBBY_OPTIONS: HobbyOption[] = [
  {
    id: 'pourover',
    packId: 'hobby-pourover',
    label: '精品手冲咖啡',
    tagline: '风味豆单陈列架与晨间萃取参数卡',
    icon: 'coffee',
    accent: 'amber',
    lifeTag: '手冲咖啡',
    kind: 'niche',
    previewBoards: ['陈列架 · 风味豆单', '步骤参数卡 · 黄金冲煮'],
    customBlueprint: (options) => {
      const withExamples = Boolean(options?.includeStarterExamples);
      return {
        id: 'hobby-pourover',
        name: '精品手冲咖啡馆',
        icon: 'coffee',
        accentToken: 'amber',
        description: '记录手冲咖啡豆风味评分、V60 萃取参数与晨间冲煮节律。',
        crossPackLinks: [{ targetPackId: 'core-focus', relation: '晨间手冲开启深度专注时段' }],
        enableImmediately: true,
        cards: [
          {
            id: 'bean-shelf',
            title: '风味豆单架',
            subtitle: '产地风味、烘焙度与在喝评分',
            mold: 'gallery-shelf',
            defaultSize: '2x1',
            homeFeatured: true,
            initialData: {
              columns: 2,
              items: withExamples
                ? [
                    {
                      id: 'bean-geisha',
                      title: '巴拿马 · 花魁日晒',
                      subtitle: '浅烘 · 柑橘与白桃尾韵',
                      status: '在喝',
                      rating: 4.9,
                      coverEmoji: '☕',
                      comment: '91℃ 三段注水，放凉后花香和甜感非常明亮。',
                      tags: ['浅烘', '日晒']
                    },
                    {
                      id: 'bean-colombia',
                      title: '哥伦比亚 · 粉红波旁',
                      subtitle: '中浅烘 · 莓果酸甜平衡',
                      status: '待开封',
                      rating: 4.7,
                      coverEmoji: '🫘',
                      comment: '养豆第 10 天，准备周末配 V60 试冲。',
                      tags: ['水洗', '果酸']
                    }
                  ]
                : []
            }
          },
          {
            id: 'brew-guide',
            title: 'V60 萃取参数卡',
            subtitle: '记录常用的粉水比、水温与注水节奏',
            mold: 'recipe-steps',
            defaultSize: '1x1',
            homeFeatured: false,
            initialData: withExamples
              ? {
                  prepTimeMinutes: 4,
                  servings: 1,
                  tags: ['V60', '手冲'],
                  ingredients: [
                    { name: '中细研磨咖啡粉', amount: '15g', inStock: true },
                    { name: '91℃ 软水', amount: '225ml', inStock: true },
                    { name: 'V60 滤纸', amount: '1 张', inStock: true }
                  ],
                  steps: [
                    { stepNumber: 1, title: '润湿滤纸并闷蒸', instruction: '注入 35g 热水绕圈浸湿粉层，闷蒸 35 秒排出二氧化碳。', durationMinutes: 1 },
                    { stepNumber: 2, title: '中段稳定绕圈注水', instruction: '中心细水流绕圈注至 150g，保持粉床平稳不塌陷。', durationMinutes: 1 },
                    { stepNumber: 3, title: '尾段拉甜收杯', instruction: '补水至 225g，总时间控制在 2 分 10 秒左右移开滤杯。', durationMinutes: 1 }
                  ],
                  tips: '如果尾段微苦，可把研磨度调粗半格或降低水温 1℃。'
                }
              : {
                  tags: ['手冲'],
                  ingredients: [],
                  steps: []
                }
          }
        ]
      };
    }
  },
  {
    id: 'photo',
    packId: 'hobby-photo',
    label: '胶片与街头摄影',
    tagline: '扫街成片陈列架与出门器材清单',
    icon: 'photography',
    accent: 'slate',
    lifeTag: '街头摄影',
    kind: 'niche',
    previewBoards: ['陈列架 · 胶片样片', '装备检查单 · 扫街器材'],
    customBlueprint: (options) => {
      const withExamples = Boolean(options?.includeStarterExamples);
      return {
        id: 'hobby-photo',
        name: '胶片与扫街暗房',
        icon: 'photography',
        accentToken: 'slate',
        description: '管理胶卷库存、扫街选题清单与个人摄影集归档。',
        crossPackLinks: [{ targetPackId: 'pack-travel', relation: '周末徒步出行顺带拍一卷胶片' }],
        enableImmediately: true,
        cards: [
          {
            id: 'film-rolls',
            title: '近期胶片与成片架',
            subtitle: '机内卷状态与冲扫评价',
            mold: 'gallery-shelf',
            defaultSize: '2x1',
            homeFeatured: true,
            initialData: {
              columns: 2,
              items: withExamples
                ? [
                    {
                      id: 'roll-portra',
                      title: 'Kodak Portra 400',
                      subtitle: '36 张 · 已拍 24 张',
                      status: '机内拍摄',
                      rating: 4.9,
                      coverEmoji: '🎞️',
                      comment: '日落金色逆光肤色和暖调过渡非常柔和。',
                      tags: ['彩负', '人像']
                    },
                    {
                      id: 'roll-hp5',
                      title: 'Ilford HP5 Plus',
                      subtitle: '黑白 400 · 迫冲 1600',
                      status: '已冲扫',
                      rating: 4.8,
                      coverEmoji: '📷',
                      comment: '雨夜街灯下的高反差颗粒感极有故事氛围。',
                      tags: ['黑白', '扫街']
                    }
                  ]
                : []
            }
          },
          {
            id: 'camera-kit',
            title: '扫街出片检查单',
            subtitle: '轻量化一机一镜，出门不漏带',
            mold: 'checklist-card',
            defaultSize: '1x1',
            homeFeatured: false,
            initialData: {
              showProgress: true,
              groups: [
                {
                  id: 'kit-main',
                  label: '核心器材',
                  items: withExamples
                    ? [
                        { id: 'kit-1', text: '机身满电 + 备用电池 1 块', checked: false, priority: 'high' },
                        { id: 'kit-2', text: '格式化 SD 卡 / 备好 1 卷新胶卷', checked: false, priority: 'high' },
                        { id: 'kit-3', text: '装好 35mm 定焦镜头与镜头布', checked: false, priority: 'normal' }
                      ]
                    : []
                }
              ]
            }
          }
        ]
      };
    }
  },
  {
    id: 'plants',
    packId: 'hobby-plants',
    label: '阳台绿植养护',
    tagline: '浇水施肥翻页倒计时与植物档案',
    icon: 'gardening',
    accent: 'sage',
    lifeTag: '阳台绿植',
    kind: 'niche',
    previewBoards: ['翻页倒计时 · 浇水施肥', '纸质索引卡 · 养护笔记'],
    customBlueprint: (options) => {
      const withExamples = Boolean(options?.includeStarterExamples);
      return {
        id: 'hobby-plants',
        name: '阳台绿植研究所',
        icon: 'gardening',
        accentToken: 'sage',
        description: '追踪观叶与香草植物浇水、施肥、换盆周期与养护观察。',
        crossPackLinks: [{ targetPackId: 'pack-chef', relation: '阳台迷迭香与罗勒可直接入菜' }],
        enableImmediately: true,
        cards: [
          {
            id: 'plant-care-timer',
            title: '浇水与施肥翻页提醒',
            subtitle: '按季节控水，宁干勿涝',
            mold: 'countdown-alert',
            defaultSize: '1x1',
            homeFeatured: true,
            initialData: {
              events: withExamples
                ? [
                    {
                      id: 'water-monstera',
                      label: '龟背竹透水 + 叶面擦尘',
                      targetDate: formatOffsetDate(2),
                      cycleDays: 7,
                      severity: 'warning',
                      category: '浇水',
                      note: '盆土表层干透 3cm 再浇透'
                    },
                    {
                      id: 'feed-herbs',
                      label: '迷迭香与薄荷施稀释液肥',
                      targetDate: formatOffsetDate(9),
                      cycleDays: 14,
                      severity: 'info',
                      category: '施肥',
                      note: '傍晚凉爽时沿盆边缓慢浇灌'
                    }
                  ]
                : []
            }
          },
          {
            id: 'plant-journal',
            title: '阳台生长观察笔记',
            mold: 'markdown-note',
            defaultSize: '1x1',
            homeFeatured: false,
            initialData: withExamples
              ? {
                  mood: '治愈',
                  tags: ['绿植', '阳台'],
                  pinnedQuote: '照顾一株植物，就是把时间种进看得见的绿意里。',
                  content: '- 琴叶榕新抽出一片嫩叶，冬季保持南阳台散射光即可。\n- 迷迭香底部木质化状态很好，修剪顶端可促进分枝。'
                }
              : {
                  tags: ['绿植'],
                  content: ''
                }
          }
        ]
      };
    }
  },
  {
    id: 'guitar',
    packId: 'hobby-guitar',
    label: '吉他与乐器练习',
    tagline: '每日练琴打孔板与曲目通关刻度仪',
    icon: 'music',
    accent: 'plum',
    lifeTag: '每日练琴',
    kind: 'niche',
    previewBoards: ['打孔打卡板 · 练琴连击', '精密刻度仪 · 曲目通关'],
    customBlueprint: (options) => {
      const withExamples = Boolean(options?.includeStarterExamples);
      return {
        id: 'hobby-guitar',
        name: '吉他每日琴房',
        icon: 'music',
        accentToken: 'plum',
        description: '记录每日爬格子与指弹曲目练习连续天数与节拍器提速进度。',
        crossPackLinks: [{ targetPackId: 'core-focus', relation: '晚间 20 分钟练琴作为下班切换仪式' }],
        enableImmediately: true,
        cards: [
          {
            id: 'guitar-streak',
            title: '每日练琴打卡板',
            subtitle: '每天摸琴 20 分钟，保持手感不断档',
            mold: 'heatmap-streak',
            defaultSize: '1x1',
            homeFeatured: true,
            initialData: withExamples
              ? {
                  unitLabel: '分钟',
                  currentStreak: 5,
                  bestStreak: 12,
                  targetPerDay: 20,
                  entries: [
                    { date: formatOffsetDate(-6), count: 25, level: 3, note: '指弹前奏慢练' },
                    { date: formatOffsetDate(-5), count: 0, level: 0, note: '加班休息' },
                    { date: formatOffsetDate(-4), count: 20, level: 2, note: '节拍器 72 BPM 爬格子' },
                    { date: formatOffsetDate(-3), count: 30, level: 3, note: '攻克 F 和弦大横按' },
                    { date: formatOffsetDate(-2), count: 25, level: 3, note: '副歌扫弦节奏稳定' },
                    { date: formatOffsetDate(-1), count: 40, level: 4, note: '完整跟伴奏弹完一遍' },
                    { date: formatOffsetDate(0), count: 20, level: 3, note: '晚间热手练习' }
                  ]
                }
              : {
                  unitLabel: '分钟',
                  currentStreak: 0,
                  bestStreak: 0,
                  targetPerDay: 20,
                  entries: []
                }
          },
          {
            id: 'song-mastery',
            title: '目标曲目进度',
            mold: 'progress-ring',
            defaultSize: '1x1',
            homeFeatured: false,
            initialData: withExamples
              ? {
                  label: '《风之诗》完整流畅演奏',
                  current: 68,
                  target: 100,
                  unit: '%',
                  variant: 'bar',
                  milestones: [
                    { label: '识谱完成', value: 30, reached: true },
                    { label: '慢速连贯', value: 65, reached: true },
                    { label: '原速录音', value: 100, reached: false }
                  ],
                  caption: '重点打磨第 32 小节人工泛音衔接。'
                }
              : {
                  label: '下一首练习曲目',
                  current: 0,
                  target: 100,
                  unit: '%',
                  variant: 'bar',
                  milestones: []
                }
          }
        ]
      };
    }
  },
  {
    id: 'gaming',
    packId: 'hobby-gaming',
    label: '独立游戏收藏库',
    tagline: '正在通关陈列架与通关备忘灵感手记',
    icon: 'gaming',
    accent: 'indigo',
    lifeTag: '独立游戏',
    kind: 'niche',
    previewBoards: ['陈列架 · 在玩清单', '灵感手记 · 通关备忘'],
    customBlueprint: (options) => {
      const withExamples = Boolean(options?.includeStarterExamples);
      return {
        id: 'hobby-gaming',
        name: '独立游戏收藏柜',
        icon: 'gaming',
        accentToken: 'indigo',
        description: '整理在玩与通关游戏短评，拒绝喜加一吃灰。',
        crossPackLinks: [{ targetPackId: 'pack-learning', relation: '与电影书单共享周末娱乐时间' }],
        enableImmediately: true,
        cards: [
          {
            id: 'game-shelf',
            title: '在玩与通关游戏架',
            subtitle: '一次专注通关 1-2 部精品',
            mold: 'gallery-shelf',
            defaultSize: '2x1',
            homeFeatured: true,
            initialData: {
              columns: 2,
              items: withExamples
                ? [
                    {
                      id: 'game-hades2',
                      title: 'Hades II',
                      subtitle: '动作肉鸽 · 游玩 28h',
                      status: '在玩',
                      rating: 4.9,
                      coverEmoji: '⚔️',
                      comment: '美术与打击手感顶级，每晚开一局非常解压。',
                      tags: ['肉鸽', 'Steam']
                    },
                    {
                      id: 'game-balatro',
                      title: 'Balatro',
                      subtitle: '卡牌构筑 · 金注挑战中',
                      status: '常驻',
                      rating: 4.8,
                      coverEmoji: '🃏',
                      comment: '数字膨胀的爽感无敌，小心一局玩到凌晨。',
                      tags: ['独立', '卡牌']
                    }
                  ]
                : []
            }
          },
          {
            id: 'game-notes',
            title: '通关备忘与好游雷达',
            mold: 'markdown-note',
            defaultSize: '1x1',
            homeFeatured: false,
            initialData: withExamples
              ? {
                  mood: '放松',
                  tags: ['游戏', '愿望单'],
                  pinnedQuote: '好游戏是能让人彻底忘掉手机通知的平行世界。',
                  content: '- 本周末集中把主线结局打通再开下一部。\n- Steam 下次大促优先关注叙事解谜类独立作品。'
                }
              : {
                  tags: ['游戏'],
                  content: ''
                }
          }
        ]
      };
    }
  },
  {
    id: 'writing',
    packId: 'hobby-writing',
    label: '写作与内容创作',
    tagline: '专栏进度刻度仪与选题灵感索引卡',
    icon: 'writing',
    accent: 'teal',
    lifeTag: '持续写作',
    kind: 'niche',
    previewBoards: ['精密刻度仪 · 年度输出', '纸质索引卡 · 选题草稿'],
    customBlueprint: (options) => {
      const withExamples = Boolean(options?.includeStarterExamples);
      return {
        id: 'hobby-writing',
        name: '个人写作与专栏',
        icon: 'writing',
        accentToken: 'teal',
        description: '追踪年度文章输出进度、选题灵感库与每周发表节奏。',
        crossPackLinks: [{ targetPackId: 'core-inbox', relation: '从灵感速记收件箱挑选素材成稿' }],
        enableImmediately: true,
        cards: [
          {
            id: 'writing-goal',
            title: '年度深度写作进度',
            subtitle: '以输出倒逼输入，持续记录思考',
            mold: 'progress-ring',
            defaultSize: '1x1',
            homeFeatured: true,
            initialData: withExamples
              ? {
                  label: '年度 24 篇原创长文',
                  current: 16,
                  target: 24,
                  unit: '篇',
                  variant: 'bar',
                  milestones: [
                    { label: '起步 6 篇', value: 6, reached: true },
                    { label: '过半 12 篇', value: 12, reached: true },
                    { label: '收官 24 篇', value: 24, reached: false }
                  ],
                  caption: '下一篇选题：《打造本地优先个人 AI 桌台的思考》。'
                }
              : {
                  label: '年度原创文章目标',
                  current: 0,
                  target: 12,
                  unit: '篇',
                  variant: 'bar',
                  milestones: []
                }
          },
          {
            id: 'writing-topics',
            title: '选题灵感索引卡',
            mold: 'markdown-note',
            defaultSize: '1x1',
            homeFeatured: false,
            initialData: withExamples
              ? {
                  mood: '沉思',
                  tags: ['写作', '选题'],
                  pinnedQuote: '写作不是想清楚了才动笔，而是动笔之后才真正想清楚。',
                  content: '- 对比几款开源个人工作台的设计哲学与减法美学\n- 极简生活实验：如何用 3 个核心指标管好日常节奏'
                }
              : {
                  tags: ['写作'],
                  content: ''
                }
          }
        ]
      };
    }
  }
];

export function buildUserCustomHobbyBlueprint(
  rawName: string,
  icon: string,
  accent: AccentToken,
  options?: HobbyBlueprintOptions
): CustomPackCreatePayload {
  const withExamples = Boolean(options?.includeStarterExamples);
  const cleanName = rawName.trim().slice(0, 24);
  // Generate deterministic safeId from slug + short hash so Chinese hobby names work cleanly!
  let hash = 0;
  for (let i = 0; i < cleanName.length; i += 1) {
    hash = (hash * 31 + cleanName.charCodeAt(i)) >>> 0;
  }
  const asciiSlug = cleanName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 20);
  const packId = asciiSlug
    ? `hobby-${asciiSlug}-${(hash % 997).toString(36)}`
    : `hobby-${hash.toString(36).slice(0, 8)}`;

  const resolvedIcon = resolvePackIconId({
    icon: icon === 'module' ? '' : icon,
    packId,
    name: cleanName
  });

  return {
    id: packId,
    name: `${cleanName}专属桌`,
    icon: resolvedIcon,
    accentToken: accent,
    description: `围绕「${cleanName}」定制的个人热爱打卡、计划与随记看板。`,
    crossPackLinks: [{ targetPackId: 'core-focus', relation: `把「${cleanName}」融入每周固定热爱时光` }],
    enableImmediately: true,
    cards: [
      {
        id: 'hobby-plan',
        title: `${cleanName} · 近期清单`,
        subtitle: '拆成轻松可执行的小步骤',
        mold: 'checklist-card',
        defaultSize: '1x1',
        homeFeatured: true,
        initialData: {
          showProgress: true,
          groups: [
            {
              id: 'next-steps',
              label: '近期小目标',
              items: withExamples
                ? [
                    { id: 'step-1', text: `安排本周第一次「${cleanName}」专属时间`, checked: false, priority: 'high' },
                    { id: 'step-2', text: `整理「${cleanName}」常用装备或参考资料`, checked: false, priority: 'normal' },
                    { id: 'step-3', text: `记录一次令自己最有成就感的体验心得`, checked: false, priority: 'low' }
                  ]
                : []
            }
          ]
        }
      },
      {
        id: 'hobby-notes',
        title: `${cleanName} · 灵感手记`,
        mold: 'markdown-note',
        defaultSize: '1x1',
        homeFeatured: false,
        initialData: withExamples
          ? {
              mood: '热爱',
              tags: [cleanName],
              pinnedQuote: `把时间留给「${cleanName}」，生活就有了自己的锚点。`,
              content: `- 随时记录关于「${cleanName}」的新发现、装备对比或小确幸。`
            }
          : {
              tags: [cleanName],
              content: ''
            }
      }
    ]
  };
}
