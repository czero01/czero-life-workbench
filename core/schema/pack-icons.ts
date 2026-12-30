import { z } from 'zod';

export const PACK_ICON_ASSET_SUBDIR = 'assets/pack-icons';
export const PACK_ICON_ALLOWED_EXTENSIONS = ['webp', 'png', 'jpg', 'jpeg'] as const;
export const PACK_ICON_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB

export type PackIconAllowedExtension = (typeof PACK_ICON_ALLOWED_EXTENSIONS)[number];
export type PackIconMimeType = 'image/webp' | 'image/png' | 'image/jpeg';

export const SAFE_PACK_ICON_ASSET_REGEX =
  /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}\.(webp|png|jpg|jpeg)$/i;

export const CURATED_PACK_ICON_IDS = [
  'photography',
  'coffee',
  'music',
  'reading',
  'coding',
  'design',
  'gaming',
  'cycling',
  'fitness',
  'gardening',
  'cooking',
  'travel',
  'finance',
  'pets',
  'writing',
  'cinema',
  'study',
  'wellness',
  'craft',
  'analytics',
  'calendar',
  'collection',
  'vault',
  'podcast'
] as const;

export const FALLBACK_PACK_ICON_ID = 'module' as const;

export const PACK_ICON_IDS = [
  ...CURATED_PACK_ICON_IDS,
  FALLBACK_PACK_ICON_ID
] as const;

export type CuratedPackIconId = (typeof CURATED_PACK_ICON_IDS)[number];
export type PackIconId = (typeof PACK_ICON_IDS)[number];

export const CuratedPackIconIdSchema = z.enum(CURATED_PACK_ICON_IDS);
export const PackIconIdSchema = z.enum(PACK_ICON_IDS);

export interface CuratedPackIconMeta {
  readonly id: PackIconId;
  readonly lucideName: string;
  readonly label: string;
  readonly domains: readonly string[];
  readonly isFallback?: boolean;
}

export const CURATED_PACK_ICONS: readonly CuratedPackIconMeta[] = [
  {
    id: 'photography',
    lucideName: 'Camera',
    label: '摄影影像',
    domains: ['胶片摄影', '街头扫街', '暗房冲扫', '相机器材']
  },
  {
    id: 'coffee',
    lucideName: 'Coffee',
    label: '咖啡茶饮',
    domains: ['手冲咖啡', '意式萃取', '风味豆单', '茶道']
  },
  {
    id: 'music',
    lucideName: 'Music',
    label: '音乐乐器',
    domains: ['吉他练琴', '钢琴', '黑胶唱片', '乐器练习']
  },
  {
    id: 'reading',
    lucideName: 'BookOpen',
    label: '阅读书单',
    domains: ['深度阅读', '书单摘录', '文献研究', '读书笔记']
  },
  {
    id: 'coding',
    lucideName: 'Code2',
    label: '编程开发',
    domains: ['独立开发', '代码实验', '开源项目', '技术学习']
  },
  {
    id: 'design',
    lucideName: 'Palette',
    label: '设计绘画',
    domains: ['绘画插画', '水彩速写', '视觉设计', '审美收藏']
  },
  {
    id: 'gaming',
    lucideName: 'Gamepad2',
    label: '游戏收藏',
    domains: ['独立游戏', '主机通关', '桌游', '游戏愿望单']
  },
  {
    id: 'cycling',
    lucideName: 'Bike',
    label: '骑行运动',
    domains: ['公路骑行', '跑步马拉松', '球类运动', '户外耐力']
  },
  {
    id: 'fitness',
    lucideName: 'Dumbbell',
    label: '健身训练',
    domains: ['力量训练', '减脂塑形', '体测曲线', '训练分化']
  },
  {
    id: 'gardening',
    lucideName: 'Sprout',
    label: '绿植园艺',
    domains: ['阳台绿植', '多肉养护', '香草种植', '家庭园艺']
  },
  {
    id: 'cooking',
    lucideName: 'ChefHat',
    label: '私厨烘焙',
    domains: ['每日私厨', '面包烘焙', '清库存食谱', '家庭料理']
  },
  {
    id: 'travel',
    lucideName: 'Compass',
    label: '旅行户外',
    domains: ['周末旅行', '露营徒步', '自驾探索', '户外装备']
  },
  {
    id: 'finance',
    lucideName: 'Wallet',
    label: '理财记账',
    domains: ['理性攒钱', '月度预算', '心愿基金', '账单追踪']
  },
  {
    id: 'pets',
    lucideName: 'PawPrint',
    label: '养宠陪伴',
    domains: ['铲屎官', '猫咪狗狗', '驱虫疫苗', '口粮补货']
  },
  {
    id: 'writing',
    lucideName: 'Feather',
    label: '写作手账',
    domains: ['专栏写作', '手账日记', '长文输出', '选题灵感']
  },
  {
    id: 'cinema',
    lucideName: 'Clapperboard',
    label: '观影影视',
    domains: ['电影观影', '剧集清单', '短片拍摄', '视频剪辑']
  },
  {
    id: 'study',
    lucideName: 'GraduationCap',
    label: '语言学习',
    domains: ['外语精进', '考证备考', '公开课', '刻意练习']
  },
  {
    id: 'wellness',
    lucideName: 'HeartPulse',
    label: '身心冥想',
    domains: ['冥想正念', '瑜伽拉伸', '睡眠节律', '身心恢复']
  },
  {
    id: 'craft',
    lucideName: 'Wrench',
    label: '手作造物',
    domains: ['木工DIY', '模型乐高', '装备保养', '工具手作']
  },
  {
    id: 'analytics',
    lucideName: 'ChartLine',
    label: '数据指标',
    domains: ['活跃复盘', '趋势曲线', '量化追踪', '习惯统计']
  },
  {
    id: 'calendar',
    lucideName: 'CalendarDays',
    label: '日程规划',
    domains: ['倒计时节点', '周期维护', '日程排期', '重要纪念']
  },
  {
    id: 'collection',
    lucideName: 'Bookmark',
    label: '收藏书签',
    domains: ['灵感收藏', '好物愿望单', '书签归档', '藏品货架']
  },
  {
    id: 'vault',
    lucideName: 'KeyRound',
    label: '密钥安全',
    domains: ['密钥库', '安全隐私', '凭据管理', '备份校验']
  },
  {
    id: 'podcast',
    lucideName: 'Mic',
    label: '播客音频',
    domains: ['播客制作', '语音录制', '演讲表达', '有声内容']
  },
  {
    id: FALLBACK_PACK_ICON_ID,
    lucideName: 'Shapes',
    label: '通用模块',
    domains: ['通用自定义板块', '跨界主题', '综合工作台'],
    isFallback: true
  }
] as const;

const PACK_ICON_ID_SET = new Set<string>(PACK_ICON_IDS);

export function isPackIconId(value: unknown): value is PackIconId {
  return typeof value === 'string' && PACK_ICON_ID_SET.has(value);
}

export function isCuratedPackIconId(value: unknown): value is CuratedPackIconId {
  return (
    typeof value === 'string' &&
    PACK_ICON_ID_SET.has(value) &&
    value !== FALLBACK_PACK_ICON_ID
  );
}

const ICON_ALIAS_MAP: Readonly<Record<string, PackIconId>> = {
  // photography
  photo: 'photography',
  camera: 'photography',
  film: 'photography',
  darkroom: 'photography',
  lens: 'photography',
  // coffee
  brew: 'coffee',
  espresso: 'coffee',
  pourover: 'coffee',
  cafe: 'coffee',
  tea: 'coffee',
  // music
  guitar: 'music',
  piano: 'music',
  vinyl: 'music',
  instrument: 'music',
  song: 'music',
  // reading
  book: 'reading',
  books: 'reading',
  library: 'reading',
  read: 'reading',
  // coding
  code: 'coding',
  dev: 'coding',
  developer: 'coding',
  terminal: 'coding',
  engineering: 'coding',
  // design
  art: 'design',
  paint: 'design',
  palette: 'design',
  sketch: 'design',
  watercolor: 'design',
  draw: 'design',
  // gaming
  game: 'gaming',
  games: 'gaming',
  gamepad: 'gaming',
  puzzle: 'gaming',
  boardgame: 'gaming',
  chess: 'gaming',
  // cycling & sports
  bike: 'cycling',
  cycle: 'cycling',
  sport: 'cycling',
  sports: 'cycling',
  run: 'cycling',
  running: 'cycling',
  marathon: 'cycling',
  basketball: 'cycling',
  tennis: 'cycling',
  swim: 'cycling',
  // fitness
  gym: 'fitness',
  workout: 'fitness',
  dumbbell: 'fitness',
  strength: 'fitness',
  // gardening
  plant: 'gardening',
  plants: 'gardening',
  garden: 'gardening',
  sprout: 'gardening',
  leaf: 'gardening',
  flower: 'gardening',
  // cooking
  chef: 'cooking',
  cook: 'cooking',
  bake: 'cooking',
  baking: 'cooking',
  food: 'cooking',
  kitchen: 'cooking',
  recipe: 'cooking',
  wine: 'cooking',
  // travel
  trip: 'travel',
  outdoor: 'travel',
  camp: 'travel',
  camping: 'travel',
  hike: 'travel',
  hiking: 'travel',
  compass: 'travel',
  plane: 'travel',
  // finance
  money: 'finance',
  budget: 'finance',
  wallet: 'finance',
  saving: 'finance',
  savings: 'finance',
  ledger: 'finance',
  // pets
  pet: 'pets',
  cat: 'pets',
  dog: 'pets',
  paw: 'pets',
  // writing
  write: 'writing',
  journal: 'writing',
  diary: 'writing',
  note: 'writing',
  notes: 'writing',
  blog: 'writing',
  feather: 'writing',
  pen: 'writing',
  // cinema
  movie: 'cinema',
  movies: 'cinema',
  video: 'cinema',
  clapperboard: 'cinema',
  tv: 'cinema',
  // study
  language: 'study',
  learn: 'study',
  learning: 'study',
  exam: 'study',
  course: 'study',
  school: 'study',
  // wellness
  meditation: 'wellness',
  meditate: 'wellness',
  yoga: 'wellness',
  health: 'wellness',
  sleep: 'wellness',
  mindfulness: 'wellness',
  // craft
  maker: 'craft',
  diy: 'craft',
  tool: 'craft',
  tools: 'craft',
  wrench: 'craft',
  woodwork: 'craft',
  lego: 'craft',
  fishing: 'craft',
  fish: 'craft',
  // analytics
  metrics: 'analytics',
  metric: 'analytics',
  chart: 'analytics',
  stats: 'analytics',
  review: 'analytics',
  data: 'analytics',
  // calendar
  plan: 'calendar',
  planner: 'calendar',
  schedule: 'calendar',
  countdown: 'calendar',
  timer: 'calendar',
  event: 'calendar',
  // collection
  bookmark: 'collection',
  bookmarks: 'collection',
  archive: 'collection',
  shelf: 'collection',
  wishlist: 'collection',
  // vault
  key: 'vault',
  keys: 'vault',
  lock: 'vault',
  password: 'vault',
  secret: 'vault',
  secrets: 'vault',
  security: 'vault',
  shield: 'vault',
  // podcast
  mic: 'podcast',
  audio: 'podcast',
  voice: 'podcast',
  radio: 'podcast',
  // universal fallback aliases
  generic: 'module',
  default: 'module',
  custom: 'module',
  shapes: 'module',
  layers: 'module'
};

/**
 * Maps common emoji (with U+FE0F / U+FE0E variation selectors stripped) to curated icon IDs.
 * Generic/ambiguous glyphs like ✨, ✦, 📌, 🧪 intentionally fall through to keyword inference
 * before defaulting to `module`.
 */
const EMOJI_TO_ICON_MAP: Readonly<Record<string, PackIconId>> = {
  // photography
  '📷': 'photography',
  '📸': 'photography',
  '🎞': 'photography',
  '📹': 'photography',
  // coffee
  '☕': 'coffee',
  '🧋': 'coffee',
  '🍵': 'coffee',
  '🫖': 'coffee',
  '🫘': 'coffee',
  // music
  '🎸': 'music',
  '🎹': 'music',
  '🎵': 'music',
  '🎶': 'music',
  '🎧': 'music',
  '🎻': 'music',
  '🥁': 'music',
  '🎺': 'music',
  '🎷': 'music',
  '💿': 'music',
  // reading
  '📚': 'reading',
  '📖': 'reading',
  '📕': 'reading',
  '📗': 'reading',
  '📘': 'reading',
  '📙': 'reading',
  '📰': 'reading',
  // coding
  '💻': 'coding',
  '⌨': 'coding',
  '🖥': 'coding',
  '🧑‍💻': 'coding',
  '👨‍💻': 'coding',
  '👩‍💻': 'coding',
  '🤖': 'coding',
  '🧠': 'coding',
  // design
  '🎨': 'design',
  '🖌': 'design',
  '🖍': 'design',
  '📐': 'design',
  // gaming
  '🎮': 'gaming',
  '🕹': 'gaming',
  '🧩': 'gaming',
  '🎲': 'gaming',
  '♟': 'gaming',
  '🃏': 'gaming',
  // cycling & sports
  '🚴': 'cycling',
  '🚴‍♂': 'cycling',
  '🚴‍♀': 'cycling',
  '🚲': 'cycling',
  '🏃': 'cycling',
  '🏃‍♂': 'cycling',
  '🏃‍♀': 'cycling',
  '🏀': 'cycling',
  '⚽': 'cycling',
  '🎾': 'cycling',
  '🏸': 'cycling',
  '🏊': 'cycling',
  '⛷': 'cycling',
  '🧗': 'cycling',
  // fitness
  '💪': 'fitness',
  '🏋': 'fitness',
  '🏋‍♂': 'fitness',
  '🏋‍♀': 'fitness',
  '🥊': 'fitness',
  // gardening
  '🪴': 'gardening',
  '🌿': 'gardening',
  '🌱': 'gardening',
  '🌵': 'gardening',
  '🌸': 'gardening',
  '🌻': 'gardening',
  '🌷': 'gardening',
  '🌳': 'gardening',
  '🍀': 'gardening',
  // cooking
  '🍳': 'cooking',
  '🍰': 'cooking',
  '🧁': 'cooking',
  '🥖': 'cooking',
  '🥐': 'cooking',
  '🍜': 'cooking',
  '🍣': 'cooking',
  '🥗': 'cooking',
  '🍲': 'cooking',
  '🍷': 'cooking',
  '🍺': 'cooking',
  '🔪': 'cooking',
  // travel
  '🧭': 'travel',
  '✈': 'travel',
  '🏕': 'travel',
  '🏔': 'travel',
  '🗺': 'travel',
  '🧳': 'travel',
  '🏖': 'travel',
  '🚗': 'travel',
  '🚆': 'travel',
  // finance
  '💰': 'finance',
  '💳': 'finance',
  '🪙': 'finance',
  '💵': 'finance',
  '💴': 'finance',
  '🏦': 'finance',
  '🧾': 'finance',
  // pets
  '🐱': 'pets',
  '🐈': 'pets',
  '🐶': 'pets',
  '🐕': 'pets',
  '🐾': 'pets',
  '🐰': 'pets',
  '🐹': 'pets',
  '🦜': 'pets',
  // writing
  '✍': 'writing',
  '📝': 'writing',
  '🪶': 'writing',
  '📓': 'writing',
  '📔': 'writing',
  '✏': 'writing',
  '✒': 'writing',
  // cinema
  '🎬': 'cinema',
  '🍿': 'cinema',
  '📽': 'cinema',
  '🎥': 'cinema',
  '📺': 'cinema',
  // study
  '🎓': 'study',
  '🗣': 'study',
  '🏫': 'study',
  '🔬': 'study',
  // wellness
  '🧘': 'wellness',
  '🧘‍♀': 'wellness',
  '🧘‍♂': 'wellness',
  '💤': 'wellness',
  '🫀': 'wellness',
  '💚': 'wellness',
  '🕯': 'wellness',
  // craft
  '🔧': 'craft',
  '🔨': 'craft',
  '🪚': 'craft',
  '🧶': 'craft',
  '🪡': 'craft',
  '🎣': 'craft',
  '⚙': 'craft',
  // analytics
  '📊': 'analytics',
  '📈': 'analytics',
  '📉': 'analytics',
  // calendar
  '📅': 'calendar',
  '📆': 'calendar',
  '🗓': 'calendar',
  '⏱': 'calendar',
  '⏳': 'calendar',
  '🎯': 'calendar',
  // collection
  '🔖': 'collection',
  '🗂': 'collection',
  '📥': 'collection',
  '📦': 'collection',
  // vault
  '🔐': 'vault',
  '🔑': 'vault',
  '🔒': 'vault',
  '🛡': 'vault',
  '🗝': 'vault',
  // podcast
  '🎙': 'podcast',
  '🎤': 'podcast',
  '📻': 'podcast'
};

const ICON_KEYWORD_RULES: ReadonlyArray<{ pattern: RegExp; iconId: PackIconId }> = [
  { pattern: /密钥|密码箱|密码|保险柜|凭证|安全|vault|keychain|secret|password|credential/i, iconId: 'vault' },
  { pattern: /摄影|胶片|相机|暗房|扫街|镜头|人像|photo|camera|film|darkroom|lens/i, iconId: 'photography' },
  { pattern: /咖啡|手冲|浓缩|萃取|磨豆|拉花|烘豆|茶道|茗茶|coffee|espresso|latte|pourover|brew|tea/i, iconId: 'coffee' },
  { pattern: /播客|音频|录音|有声|演讲|电台|podcast|audio|voice|mic|radio/i, iconId: 'podcast' },
  { pattern: /吉他|音乐|钢琴|乐器|黑胶|编曲|声乐|琴房|guitar|music|piano|vinyl|synth/i, iconId: 'music' },
  { pattern: /电影|观影|剧集|影视|短片|剪辑|动漫|cinema|movie|video|film-log|editing/i, iconId: 'cinema' },
  { pattern: /外语|英语|日语|德语|法语|备考|考证|考研|雅思|托福|刷题|公开课|课程|language|study|exam|course|cert/i, iconId: 'study' },
  { pattern: /阅读|书单|读书|书摘|文献|论文|read|book|library|literature/i, iconId: 'reading' },
  { pattern: /编程|代码|独立开发|开源|工程|架构|算法|前端|后端|AI|code|dev|coding|software|engineer/i, iconId: 'coding' },
  { pattern: /设计|绘画|水彩|素描|插画|手绘|配色|版式|艺术|画室|design|paint|watercolor|sketch|draw|art|illustrat/i, iconId: 'design' },
  { pattern: /游戏|通关|桌游|棋|乐高|拼图|肉鸽|Steam|Switch|game|gaming|chess|puzzle|boardgame/i, iconId: 'gaming' },
  { pattern: /健身|减脂|增肌|力量训练|撸铁|举铁|体测|fitness|gym|workout|strength|muscle/i, iconId: 'fitness' },
  { pattern: /骑行|跑步|马拉松|配速|篮球|足球|网球|羽毛球|游泳|攀岩|滑雪|运动|cycle|bike|cycling|run|running|marathon|sport|tennis|swim/i, iconId: 'cycling' },
  { pattern: /绿植|植物|园艺|多肉|养花|香草|盆栽|阳台|plant|garden|succulent|flower|botany/i, iconId: 'gardening' },
  { pattern: /私厨|烘焙|料理|食谱|做饭|美食|面包|甜品|调酒|精酿|清库存|chef|cook|bake|baking|recipe|culinary|kitchen|wine/i, iconId: 'cooking' },
  { pattern: /旅行|旅游|露营|徒步|自驾|公路|登山|潜水|冲浪|户外|出行|travel|trip|camp|hike|hiking|outdoor|surf|dive/i, iconId: 'travel' },
  { pattern: /理财|记账|攒钱|预算|账本|财务|消费|心愿基金|投资|finance|budget|money|saving|expense|ledger/i, iconId: 'finance' },
  { pattern: /养宠|铲屎|猫|狗|宠物|毛孩子|驱虫|pet|cat|dog|puppy|kitten/i, iconId: 'pets' },
  { pattern: /写作|专栏|手账|日记|随笔|长文|博客|文字|创作|write|writing|journal|diary|blog|essay/i, iconId: 'writing' },
  { pattern: /冥想|瑜伽|正念|睡眠|呼吸|放松|恢复|健康|身心|meditat|yoga|wellness|sleep|mindful|health/i, iconId: 'wellness' },
  { pattern: /手作|木工|DIY|工具|维修|保养|模型|路亚|台钓|钓鱼|装备|车务|craft|maker|diy|woodwork|tool|repair|fish|gear/i, iconId: 'craft' },
  { pattern: /数据|指标|趋势|统计|复盘|分析|活跃|analytics|metric|chart|stats|review|dashboard/i, iconId: 'analytics' },
  { pattern: /日程|计划|倒计时|节点|纪念|排期|周期|calendar|schedule|plan|countdown|milestone/i, iconId: 'calendar' },
  { pattern: /收藏|书签|灵感库|藏品|好物|愿望单|归档|collection|bookmark|archive|wishlist|curat/i, iconId: 'collection' }
];

function stripEmojiVariationSelectors(raw: string): string {
  return raw.replace(/[\uFE0E\uFE0F]/g, '').trim();
}

export interface ResolvePackIconInput {
  icon?: string | null;
  packId?: string | null;
  name?: string | null;
  description?: string | null;
}

/**
 * Deterministically normalizes any icon input (curated ID, English alias, raw emoji,
 * empty/generic glyph, or unknown string) into one of the 24 curated icon IDs or
 * the universal fallback `'module'`.
 */
export function resolvePackIconId(input: ResolvePackIconInput): PackIconId {
  const rawIcon = typeof input.icon === 'string' ? input.icon.trim() : '';

  if (rawIcon.length > 0) {
    const lower = rawIcon.toLowerCase();
    // 1. Direct canonical curated ID (including explicit 'module')
    if (isPackIconId(lower)) {
      return lower;
    }
    // Normalized slug form (e.g. "Coffee ", "film_photo" -> check alias)
    const slugged = lower.replace(/[\s_]+/g, '-');
    if (isPackIconId(slugged)) {
      return slugged;
    }
    const aliasHit = ICON_ALIAS_MAP[lower] ?? ICON_ALIAS_MAP[slugged];
    if (aliasHit) {
      return aliasHit;
    }

    // 2. Emoji-to-ID map (stripping variation selectors first)
    const stripped = stripEmojiVariationSelectors(rawIcon);
    const emojiHit = EMOJI_TO_ICON_MAP[stripped];
    if (emojiHit) {
      return emojiHit;
    }
    // Handle multi-emoji / emoji+text strings by checking leading grapheme codepoints
    for (const [emojiKey, mappedId] of Object.entries(EMOJI_TO_ICON_MAP)) {
      if (stripped.startsWith(emojiKey)) {
        return mappedId;
      }
    }
  }

  // 3. Bilingual CN/EN keyword inference from pack metadata (and rawIcon text if non-emoji)
  const haystack = [input.packId, input.name, input.description, rawIcon]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ');
  if (haystack.length > 0) {
    for (const rule of ICON_KEYWORD_RULES) {
      if (rule.pattern.test(haystack)) {
        return rule.iconId;
      }
    }
  }

  // 4. Universal high-craft fallback
  return FALLBACK_PACK_ICON_ID;
}

/**
 * Strips an optional leading `assets/pack-icons/` (or `./assets/pack-icons/`) prefix
 * so both bare filenames (`hobby-coffee.webp`) and relative paths normalize cleanly
 * while traversal or nested subdirectories remain rejected by SAFE_PACK_ICON_ASSET_REGEX.
 */
export function normalizePackIconAssetName(raw: string): string {
  const trimmed = raw.trim();
  const withoutDotSlash = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
  const prefix = `${PACK_ICON_ASSET_SUBDIR}/`;
  if (withoutDotSlash.startsWith(prefix)) {
    return withoutDotSlash.slice(prefix.length);
  }
  return trimmed;
}

export const safePackIconAssetSchema = z
  .string()
  .min(1, 'iconAsset must be a non-empty filename')
  .max(160, 'iconAsset path is too long')
  .refine((value) => !value.includes('\0'), 'iconAsset must not contain null bytes')
  .transform((value) => normalizePackIconAssetName(value))
  .refine(
    (name) =>
      !name.includes('..') &&
      !name.includes('/') &&
      !name.includes('\\') &&
      !name.startsWith('.'),
    'iconAsset must be a flat filename inside my-space/assets/pack-icons/ without path separators or traversal segments'
  )
  .refine(
    (name) => SAFE_PACK_ICON_ASSET_REGEX.test(name),
    'iconAsset must be a raster image filename ending in .webp, .png, .jpg, or .jpeg (SVG/HTML/GIF are forbidden)'
  );

export function buildPackIconAssetUrl(filename: string): string {
  const normalized = normalizePackIconAssetName(filename);
  return `/api/pack-icons/${encodeURIComponent(normalized)}`;
}

export function detectImageMimeFromMagicBytes(bytes: Uint8Array): PackIconMimeType | null {
  if (bytes.length >= 12) {
    // WebP: "RIFF" .... "WEBP"
    if (
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return 'image/webp';
    }
  }
  if (bytes.length >= 8) {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return 'image/png';
    }
  }
  if (bytes.length >= 3) {
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return 'image/jpeg';
    }
  }
  return null;
}

export function extensionForImageMime(mime: PackIconMimeType): PackIconAllowedExtension {
  switch (mime) {
    case 'image/webp':
      return 'webp';
    case 'image/png':
      return 'png';
    case 'image/jpeg':
      return 'jpg';
  }
}

export function mimeForPackIconExtension(ext: string): PackIconMimeType | null {
  const clean = ext.replace(/^\./, '').toLowerCase();
  switch (clean) {
    case 'webp':
      return 'image/webp';
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    default:
      return null;
  }
}

export type PackIconAssetBytesValidation =
  | {
      ok: true;
      filename: string;
      mime: PackIconMimeType;
      sizeBytes: number;
    }
  | {
      ok: false;
      code: 'SECURITY_ERROR' | 'VALIDATION_ERROR' | 'PAYLOAD_TOO_LARGE';
      message: string;
    };

/**
 * Pure (browser- & Node-safe) raster icon validation: enforces safe filename,
 * <= 2 MiB size ceiling, and strict magic-byte match against filename extension.
 */
export function validatePackIconAssetBytes(
  rawFilename: string,
  bytes: Uint8Array
): PackIconAssetBytesValidation {
  const nameCheck = safePackIconAssetSchema.safeParse(rawFilename);
  if (!nameCheck.success) {
    return {
      ok: false,
      code: 'SECURITY_ERROR',
      message: nameCheck.error.issues[0]?.message ?? 'Invalid iconAsset filename.'
    };
  }
  const filename = nameCheck.data;

  if (bytes.byteLength === 0) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: `Pack icon asset "${filename}" is empty.`
    };
  }
  if (bytes.byteLength > PACK_ICON_MAX_BYTES) {
    return {
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: `Pack icon asset "${filename}" exceeds the ${Math.round(
        PACK_ICON_MAX_BYTES / (1024 * 1024)
      )} MiB limit.`
    };
  }

  const detectedMime = detectImageMimeFromMagicBytes(bytes);
  if (!detectedMime) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: `Pack icon asset "${filename}" is not a valid WebP, PNG, or JPEG raster image.`
    };
  }

  const ext = filename.slice(filename.lastIndexOf('.') + 1).toLowerCase();
  const expectedMime = mimeForPackIconExtension(ext);
  if (!expectedMime || expectedMime !== detectedMime) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: `Pack icon asset "${filename}" extension (.${ext}) does not match detected content type (${detectedMime}).`
    };
  }

  return {
    ok: true,
    filename,
    mime: detectedMime,
    sizeBytes: bytes.byteLength
  };
}
