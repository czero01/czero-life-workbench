import type { AccentToken } from '../schema/ids.js';
import type { CardSize } from '../schema/layout.js';
import type { MoldId } from '../schema/molds.js';
import {
  CURATED_PACK_ICONS,
  type CuratedPackIconMeta,
  FALLBACK_PACK_ICON_ID,
  PACK_ICON_ALLOWED_EXTENSIONS,
  PACK_ICON_ASSET_SUBDIR,
  PACK_ICON_MAX_BYTES,
  type PackIconAllowedExtension,
  type PackIconId
} from '../schema/pack-icons.js';

export const MODULE_AESTHETIC_STYLES = [
  'editorial',
  'atelier',
  'minimal',
  'ledger',
  'studio'
] as const;

export type ModuleAestheticStyle = (typeof MODULE_AESTHETIC_STYLES)[number];

export const MODULE_LAYOUT_PRESETS = [
  'balanced',
  'hero-first',
  'compact-grid'
] as const;

export type ModuleLayoutPreset = (typeof MODULE_LAYOUT_PRESETS)[number];

export const CARD_VISUAL_TONES = ['subtle', 'accent', 'elevated'] as const;

export type CardVisualTone = (typeof CARD_VISUAL_TONES)[number];

export interface AccentPaletteRule {
  token: AccentToken;
  label: string;
  vibe: string;
  recommendedDomains: readonly string[];
}

export interface AestheticStyleRule {
  style: ModuleAestheticStyle;
  label: string;
  summary: string;
  bestFor: readonly string[];
}

export interface MoldDesignGuidance {
  mold: MoldId;
  chineseRole: string;
  recommendedSizes: readonly CardSize[];
  fileExtension: '.json' | '.md | .json';
  defaultEyebrow: string;
  defaultTone: CardVisualTone;
  whenToUse: string;
}

export interface ModuleIconSystemSpec {
  readonly curatedIcons: readonly CuratedPackIconMeta[];
  readonly fallbackIconId: PackIconId;
  readonly assetDir: string;
  readonly allowedExtensions: readonly PackIconAllowedExtension[];
  readonly maxAssetBytes: number;
  readonly accentHexMap: Readonly<Record<AccentToken, string>>;
  readonly imageGenStylePrompt: string;
  readonly complianceAndFallbackRule: string;
}

export interface ModuleDesignSpec {
  version: '2.0.0';
  philosophy: string;
  cardCountRange: {
    recommendedMin: number;
    recommendedMax: number;
    hardMax: number;
    homeFeaturedMax: number;
  };
  accentPalette: readonly AccentPaletteRule[];
  aestheticStyles: readonly AestheticStyleRule[];
  layoutPresets: Readonly<
    Record<
      ModuleLayoutPreset,
      {
        label: string;
        rhythm: string;
        recommendedCardSizes: readonly CardSize[];
      }
    >
  >;
  iconSystem: ModuleIconSystemSpec;
  copyGuidelines: {
    packName: string;
    packDescription: string;
    badgeLabel: string;
    cardTitle: string;
    cardEyebrow: string;
    cardSubtitle: string;
    toneBalance: string;
  };
  moldGuidance: readonly MoldDesignGuidance[];
  starterDataPolicy: {
    withUserDetails: string;
    withoutUserDetails: string;
    forbiddenPlaceholders: readonly string[];
  };
  crossPackSynergyGuidelines: readonly string[];
}

export const MODULE_DESIGN_SPEC: ModuleDesignSpec = {
  version: '2.0.0',
  philosophy:
    '任何现场通过 MCP 捏造的独立模块都必须与官方 C-Zero Editorial Studio 模块保持同一套出版级克制审美：单一主题色锚点、清晰的卡片层级（Hero 主卡 + 轻量伴随卡）、精炼中文微文案、明暗双主题友好，零自定义 React 代码侵入。',
  cardCountRange: {
    recommendedMin: 2,
    recommendedMax: 4,
    hardMax: 12,
    homeFeaturedMax: 2
  },
  accentPalette: [
    {
      token: 'amber',
      label: '琥珀暖棕',
      vibe: '温润手作、香气与温度',
      recommendedDomains: ['手冲咖啡', '烘焙私厨', '精酿调酒', '茶道', '木工手作']
    },
    {
      token: 'sage',
      label: '鼠尾草绿',
      vibe: '自然生长、节律与恢复',
      recommendedDomains: ['健身训练', '跑步骑行', '园艺多肉', '露营徒步', '身心恢复']
    },
    {
      token: 'indigo',
      label: '靛青墨蓝',
      vibe: '深度思考、知识与创作',
      recommendedDomains: ['阅读研究', '备考冲刺', '编程实验', '写作专栏', '外语精进']
    },
    {
      token: 'plum',
      label: '梅子紫韵',
      vibe: '审美收藏、影像与陪伴',
      recommendedDomains: ['胶片摄影', '观影黑胶', '铲屎养宠', '绘画插画', '香氛穿搭']
    },
    {
      token: 'teal',
      label: '松石青碧',
      vibe: '流动探索、户外与远行',
      recommendedDomains: ['路亚垂钓', '潜水冲浪', '周末公路旅行', '冥想睡眠', '航拍']
    },
    {
      token: 'coral',
      label: '珊瑚朱砂',
      vibe: '核心行动、高频推进与表达',
      recommendedDomains: ['播客制作', '自媒体选题', '个人项目冲刺', '演讲表达']
    },
    {
      token: 'slate',
      label: '青灰石板',
      vibe: '冷静克制、账本与装备库',
      recommendedDomains: ['财务预算', '极简断舍离', 'EDC 装备', '车务维护', '工具清单']
    }
  ],
  aestheticStyles: [
    {
      style: 'editorial',
      label: '出版编辑风（默认）',
      summary: '高对比排版、克制眉标与细线分割，最契合 C-Zero 默认桌面气质。',
      bestFor: ['阅读创作', '个人成长', '通用兴趣模块']
    },
    {
      style: 'atelier',
      label: '手作工坊风',
      summary: '强调配方流程、品鉴货架与手记感，适合有实操步骤与风味收藏的爱好。',
      bestFor: ['手冲咖啡', '胶片暗房', '烘焙烹饪', '园艺手作']
    },
    {
      style: 'minimal',
      label: '极简留白风',
      summary: '低噪点、轻量打卡与短清单元件，减少视觉负担。',
      bestFor: ['冥想习惯', '极简生活', '日常微习惯']
    },
    {
      style: 'ledger',
      label: '数据账本风',
      summary: '突出量化指标曲线、进度环与关键周期倒计时，适合量化追踪。',
      bestFor: ['理财攒钱', '马拉松配速', '减脂体测', '备考刷题']
    },
    {
      style: 'studio',
      label: '创作指挥舱风',
      summary: '聚焦产出节奏、货架选题与多步制作清单，适合创作者与副业项目。',
      bestFor: ['播客制作', '视频创作', '独立开发项目']
    }
  ],
  layoutPresets: {
    'hero-first': {
      label: '主卡领衔（推荐）',
      rhythm: '第 1 张核心主卡设为 2x1（或 recipe-steps 用 2x2）并设 homeFeatured: true + tone: "accent"，配 1 张 1x1 伴随卡上桌，其余 1–2 张细节卡收入深度专舱。',
      recommendedCardSizes: ['2x1', '1x1', '1x1']
    },
    balanced: {
      label: '均衡双卡',
      rhythm: '1 张 2x1 视觉/趋势主卡 + 1 张 1x1 清单/打卡卡上桌（homeFeatured: true），搭配 1–2 张记录或步骤卡放专舱，保持桌面呼吸感。',
      recommendedCardSizes: ['2x1', '1x1', '1x1', '2x1']
    },
    'compact-grid': {
      label: '紧凑双格',
      rhythm: '2 张 1x1 轻量状态卡（如 progress-ring + countdown-alert / checklist-card）并排上桌，适合辅助型或轻量习惯模块。',
      recommendedCardSizes: ['1x1', '1x1', '1x1']
    }
  },
  iconSystem: {
    curatedIcons: CURATED_PACK_ICONS,
    fallbackIconId: FALLBACK_PACK_ICON_ID,
    assetDir: `my-space/${PACK_ICON_ASSET_SUBDIR}`,
    allowedExtensions: PACK_ICON_ALLOWED_EXTENSIONS,
    maxAssetBytes: PACK_ICON_MAX_BYTES,
    accentHexMap: {
      coral: '#f46532',
      sage: '#359463',
      amber: '#d58b1a',
      indigo: '#8764e9',
      plum: '#bc5586',
      teal: '#21978f',
      slate: '#437fe8'
    },
    imageGenStylePrompt:
      'A single minimalist 3D matte-clay miniature object representing <SUBJECT>, continuing the C-Zero LifeOS studio aesthetic. Soft-touch matte clay / velvet silicone finish with subtle organic micro-grain (roughness 0.62, zero metallic glare or glossy plastic), friendly rounded pebble/squircle geometry with smooth beveled edges, clean orthographic front 3/4 view centered with 16% breathing margin. Dominant accent color <ACCENT_HEX> (<ACCENT_NAME>) paired with warm charcoal ink #26262b and off-white #ffffff details (optional tiny matte gold #f4a922 4-point accent sparkle). Soft warm studio key light from upper-left (#fffaf2), gentle cool rim light from back-right (#ddeaff), warm subtle ground bounce (#ffeee3), soft warm-taupe contact shadow underneath, isolated on a clean pure #ffffff background. Square 1:1 (512x512 or 1024x1024), legible at both 32px badge size and 240px detail hero. Strictly NO text, letters, numbers, watermarks, complex scenes, or black outlines.',
    complianceAndFallbackRule:
      'Tier 1（生图延续，可选）：仅当当前连接的 Agent（如 Antigravity / Codex）原生具备官方生图工具时，按 imageGenStylePrompt 生成 1:1 哑光黏土风 WebP/PNG（<= 2 MiB，禁止 SVG/外链抓取）保存到 my-space/assets/pack-icons/<pack-id>.webp，并在调用 workbench_create_custom_pack 时同时传入 iconAsset 与最匹配的精选 icon ID。Tier 2（精选 24 图标库，默认推荐）：无生图能力或生图失败时，直接省略 iconAsset，仅从 24 个精选语义 icon ID 中择一传入（禁止传入原始 Emoji）。Tier 3（通用兜底）：跨界/冷门主题无法归类时使用 "module"（几何组合图标）。'
  },
  copyGuidelines: {
    packName: '2–8 个中文字，有质感且直觉清晰（如「手冲咖啡志」「胶片暗房」「路亚日志」），不要带「自定义」「模块」「插件」等工程词。',
    packDescription: '12–40 字的一句中文价值说明，说清它帮你追踪和享受什么。',
    badgeLabel: '2–6 字短标签（如「兴趣工坊」「风味志」「户外舱」「创作室」）。',
    cardTitle: '2–8 字精炼中文标题（如「在喝豆单」「冲煮参数」「耗材补货」）。',
    cardEyebrow: '2–6 字短眉标（如「豆单」「日常节奏」「流程卡」「手记」），用于统一视觉锚点。',
    cardSubtitle: '可选 6–20 字场景引导语（如「记录每一支豆子的酸甜与研磨度」）。',
    toneBalance: '同一模块内最多 1 张卡使用 tone: "accent"，其余卡片用 "subtle" 或 "elevated"，避免满屏高饱和抢焦点。'
  },
  moldGuidance: [
    {
      mold: 'gallery-shelf',
      chineseRole: '收藏货架 / 作品柜',
      recommendedSizes: ['2x1'],
      fileExtension: '.json',
      defaultEyebrow: '收藏柜',
      defaultTone: 'accent',
      whenToUse: '咖啡豆单、胶卷库存、器材箱、拟饵库、黑胶/书影清单、选题库。'
    },
    {
      mold: 'checklist-card',
      chineseRole: '行前 / 补货 / 执行清单',
      recommendedSizes: ['1x1', '2x1'],
      fileExtension: '.json',
      defaultEyebrow: '清单',
      defaultTone: 'subtle',
      whenToUse: '出发前装备检查、滤纸/耗材补货、录制发布 checklist、阶段拆解任务。'
    },
    {
      mold: 'heatmap-streak',
      chineseRole: '节律打卡热力图',
      recommendedSizes: ['1x1', '2x1'],
      fileExtension: '.json',
      defaultEyebrow: '节律',
      defaultTone: 'subtle',
      whenToUse: '每日练习、出片频次、跑步/骑行出勤、晨间手冲连续天数。'
    },
    {
      mold: 'progress-ring',
      chineseRole: '目标进度环 / 进度条',
      recommendedSizes: ['1x1'],
      fileExtension: '.json',
      defaultEyebrow: '进度',
      defaultTone: 'elevated',
      whenToUse: '年度跑量、攒钱买镜头、刷题进度、本季完成期数等单值目标。'
    },
    {
      mold: 'recipe-steps',
      chineseRole: '标准流程 / 配方卡',
      recommendedSizes: ['2x2', '2x1'],
      fileExtension: '.json',
      defaultEyebrow: '流程',
      defaultTone: 'elevated',
      whenToUse: '手冲配方、暗房冲洗步骤、训练课表、播客剪辑发布 SOP、换盆养护步骤。'
    },
    {
      mold: 'metric-trend',
      chineseRole: '量化趋势曲线 / 柱图',
      recommendedSizes: ['2x1', '1x1'],
      fileExtension: '.json',
      defaultEyebrow: '趋势',
      defaultTone: 'accent',
      whenToUse: '配速变化、萃取率/水温对比、每周耗时、装备预算消耗趋势。'
    },
    {
      mold: 'countdown-alert',
      chineseRole: '周期维护 / 关键节点倒计时',
      recommendedSizes: ['1x1'],
      fileExtension: '.json',
      defaultEyebrow: '节点',
      defaultTone: 'subtle',
      whenToUse: '浇水施肥周期、马拉松比赛日、考试倒计时、器材保养/磨豆机清洁周期。'
    },
    {
      mold: 'markdown-note',
      chineseRole: '风味手记 / 复盘随笔',
      recommendedSizes: ['1x1', '2x1'],
      fileExtension: '.md | .json',
      defaultEyebrow: '手记',
      defaultTone: 'subtle',
      whenToUse: '品鉴风味笔记、钓点复盘、拍摄灵感、长文思考与置顶金句（支持 .md 文件）。'
    }
  ],
  starterDataPolicy: {
    withUserDetails:
      '如果用户在对话里提到了真实物品、目标数字、日期或计划，必须立刻把这些真实细节填进对应卡片的 initialData，让模块一诞生就属于用户本人。',
    withoutUserDetails:
      '如果用户只说了爱好大类，请为每张卡预置 1–3 条高度贴切、审美自然、可直接勾选/编辑的起步示例（或语义清晰的空清单/空指标骨架），并确保每条 ID 均符合 safeId 规范。',
    forbiddenPlaceholders: ['test', 'todo 1', 'item 1', '示例数据', 'Lorem ipsum', 'foo/bar']
  },
  crossPackSynergyGuidelines: [
    '涉及装备、耗材、买豆、胶卷等开销的爱好 → 添加 crossPackLinks 指向 pack-finance（预算联动）。',
    '需要每日/每周固定练习的习惯或备考 → 添加 crossPackLinks 指向 core-focus（行动拆解联动）。',
    '户外、露营、骑行、垂钓、旅拍类爱好 → 添加 crossPackLinks 指向 pack-travel（行前准备联动）。',
    '饮食、茶饮、咖啡、减脂相关模块 → 可联动 pack-chef 或 pack-fitness。'
  ]
};

/**
 * Renders a concise, high-signal Chinese design spec block for embedding into
 * onboarding/crafting prompts and MCP prompt templates.
 */
export function formatModuleDesignSpecForPrompt(): string {
  const accentLine = MODULE_DESIGN_SPEC.accentPalette
    .map((a) => `\`${a.token}\`(${a.recommendedDomains.slice(0, 3).join('/')})`)
    .join('、');

  const moldLines = MODULE_DESIGN_SPEC.moldGuidance
    .map(
      (m) =>
        `- \`${m.mold}\`（${m.chineseRole}｜推荐尺寸 ${m.recommendedSizes.join('/')}｜文件 ${m.fileExtension}）：${m.whenToUse}`
    )
    .join('\n');

  const curatedIconLine = MODULE_DESIGN_SPEC.iconSystem.curatedIcons
    .filter((i) => !i.isFallback)
    .map((i) => `\`${i.id}\`(${i.label})`)
    .join('、');

  return [
    '## 独立模块统一视觉与结构规范（严格遵守）',
    `1. **卡片数量与桌面呼吸感**：每个模块编排 **2–4 张互补标准模具卡**，仅选 **1–2 张核心卡**设 \`homeFeatured: true\` 上桌（\`autoPlaceOnBento: true\` 自动排布），其余细节卡留在深度专舱，绝不把桌面堆满。`,
    `2. **Bento 几何节奏**：优先采用 \`hero-first\` 或 \`balanced\` —— 第 1 张主卡设为 \`2x1\`（如 \`gallery-shelf\` / \`metric-trend\`，\`recipe-steps\` 可用 \`2x2\`）并配 \`tone: "accent"\`，伴随卡设为 \`1x1\` 且配 \`tone: "subtle"\` 或 \`"elevated"\`。同一模块最多 1 张 \`accent\` 卡。`,
    `3. **统一图标体系与风格延续（严禁生硬 Emoji）**：`,
    `   - \`icon\` 必须从 **24 个精选语义 ID** 中择一传入：${curatedIconLine}；跨界无法归类时传通用兜底 \`"module"\`。`,
    `   - **AI 生图风格延续（可选）**：仅当当前 Agent（如 Antigravity / Codex）原生具备官方生图工具时，可按 \`moduleDesignSpec.iconSystem.imageGenStylePrompt\` 生成 1:1 哑光黏土风 WebP/PNG（<= 2 MiB，纯白底、无文字、禁止 SVG/外链抓取）保存到 \`my-space/assets/pack-icons/<pack-id>.webp\`，再将 \`iconAsset: "<pack-id>.webp"\` 与兜底精选 \`icon\` 一并传入 \`workbench_create_custom_pack\`。若无生图能力，直接省略 \`iconAsset\`，自动使用精选矢量图标。`,
    `4. **语义色系与审美风格**：`,
    `   - \`accentToken\` 仅从 7 色中按领域语义精选：${accentLine}。`,
    `   - \`aesthetic\` 对象请填写：\`style\`（\`editorial\` | \`atelier\` | \`minimal\` | \`ledger\` | \`studio\`）、\`badgeLabel\`（2–6 字短标签）、\`headerSubtitle\`（一句话定位）、\`layoutPreset\`（\`hero-first\` | \`balanced\` | \`compact-grid\`）。`,
    `5. **精炼中文微文案**：模块名 2–8 字无工程腔；每张卡提供 2–8 字 \`title\`、2–6 字 \`eyebrow\`、简短 \`subtitle\`。`,
    `6. **数据质量与文件约束**：`,
    `   - 所有 \`id\` / \`packId\` / \`cardId\` / \`item.id\` 必须是小写字母+数字+中划线（\`^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$\`），且不与官方包 ID 冲突（推荐前缀 \`hobby-\` 或 \`custom-\`）。`,
    `   - \`.md\` 后缀仅允许用于 \`markdown-note\`，其余 7 种模具必须用 \`.json\`。`,
    `   - 优先填入用户真实信息；若用户未给细节，预置 1–3 条自然贴切、可立即使用的中文起步项，严禁出现 \`test\` / \`todo 1\` / \`示例数据\` 等敷衍占位符。`,
    `   - 合理补充 \`crossPackLinks\`（如装备花费→\`pack-finance\`、日常练习→\`core-focus\`、户外出行→\`pack-travel\`）。`,
    '7. **8 种标准模具速查**：',
    moldLines
  ].join('\n');
}
