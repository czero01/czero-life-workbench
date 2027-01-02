# C-Zero LifeOS 统一插件规范 v2.0 (`Plugin Spec v2.0`)

> **万物皆插件（对外统称「板块」）**：在 C-Zero LifeOS 工作台中，无论是官方内置的两大核心基础板块（`core-focus` 待办、`core-inbox` 灵感记录）、本地 AI Agent 为用户现场创建的日常记录板块，还是对接外部业务系统 / 挂载本地静态前端包的扩展功能，**底层 100% 遵循同一套 `Plugin v2.0` 规范**。
>
> 完整架构图、连通性机制（`server.json` 端口发现、`local-bundle` Host Bridge、局域网代理引导、Webhook 退避重试、媒体配额清理）与**内核升级 7 条防崩研发铁律**，另见专篇文档：[`docs/PLUGIN-ARCHITECTURE-AND-EVOLUTION.md`](PLUGIN-ARCHITECTURE-AND-EVOLUTION.md)。

---

## 1. 设计目标与四大铁律

1. **定义与数据 100% 物理分离（升级零丢数据）**
   - 插件清单与静态代码（`plugin.json`、`defaults/`、`web/`）与用户的真实业务数据（`my-space/data/<id>/`）、运行态开关与配置（`my-space/plugins/state.json`）、鉴权凭证（`my-space/.secrets/`）完全物理隔离。
   - 升级前先检查 ID、卡片文件和接口兼容性。优先走工作台更新器，手工覆盖目录会绕过兼容检查。
2. **渐进式能力槽位（简单功能零样板代码，复杂功能无缝扩展）**
   - 纯本地记录板块只需声明 `slots.bentoCards`（8 种标准模具），零前端代码即可上桌；
   - 后续需要增加自定义前端页面（`local-bundle`）、接入独立后端服务（`remote-url`）或让外部脚本定时推送数据（`ingest`），只需在同一份 `plugin.json` 中开启对应槽位，`my-space/data/<id>/` 下的历史卡片数据原位继承。
3. **严格安全沙箱与密钥隔离**
   - 插件不在工作台主进程内直接执行任意 Node.js 脚本（底层 8 个特权知识库采集器 `connectors/` 作为独立内核管道维护）；
   - `local-bundle` 与同源代理页面在沙箱 `iframe` 中运行（不含 `allow-same-origin`），与主工作台的本地加密密钥库（`my-space/.vault/`）严格隔离；
   - `slots.settingsSchema` 仅允许声明非敏感配置项，严禁声明密码或私钥字段；推送 Token 统一以 `0600` 权限独立存放在 `my-space/.secrets/plugin-<id>.json`。
4. **向前向后无损兼容**
   - `schemaVersion: "2.0.0"` 原生兼容 `"1.0.0"` 插件清单；
   - 内置迁移器（`npm run migrate`）及运行时加载器自动将旧版 `my-space/custom-packs/<id>.json` 与 `my-space/plugins/registry.json` 无损升级至 `my-space/plugins/<id>/plugin.json` + `my-space/plugins/state.json`，并自动纳入飞书云端同步。

---

## 2. 三层插件目录与物理隔离映射

在侧边栏或首页看板点击「插件管理」，可以逐个开关所有插件，包括待办和灵感记录。关闭后会保留卡片数据，再次开启时恢复原有卡片布局。允许关闭最后一个插件，`layout.enabledPacks: []` 表示所有卡片插件均已关闭。无卡片的独立插件仍由 `plugins/state.json` 中的开关控制。

| 层级 | 插件清单与静态资源目录（可升级替换） | 来源标识 (`source`) | 可否通过 UI/API 删除 |
|---|---|---|---|
| **官方内置插件** | `plugins/<id>/plugin.json` (+ `defaults/*`) | `official` (`category: "core" \| "official"`) | 仅可开关，不可物理删除 |
| **本地安装扩展包** | `plugins/installed/<id>/plugin.json` (+ `web/*`, `defaults/*`，Git 忽略) | `installed` | 支持在插件管理中删除，卸载时归档原目录 |
| **用户 / Agent 自建插件** | `my-space/plugins/<id>/plugin.json`（纳入飞书云同步） | `registered` (`editable: true`) | 支持 UI/API 编辑与移除（移除时保留 `my-space/data/<id>/` 历史数据） |

在「插件管理」中点击「删除」并确认后，工作台会移除对应的首页卡片、插件状态和推送 Token，保留卡片数据和已入库的文档。删除本地安装的扩展时，工作台将插件目录重命名为同级隐藏目录 `.removed-<id>-<uuid>`。如需恢复，将目录改回原名，再重新配置推送 Token。外部服务和独立定时任务需单独管理。

调用 `DELETE /api/plugins/<id>` 默认只删除自建插件。卸载本地安装的扩展需显式传入 `?source=installed`，以免误删同名插件。

### 用户空间（`my-space/`）运行态与数据分布

```text
my-space/
├── plugins/
│   ├── state.json                  # 所有插件的启用状态、导航槽位覆盖、代理开关、非敏感 settings 与最近推送统计
│   └── <user-plugin-id>/
│       └── plugin.json             # Agent 或用户创建的独立板块插件清单（每插件一目录）
├── data/
│   └── <plugin-id>/
│       ├── <card-id>.json          # 7 种结构化模具的真实用户数据
│       └── <note-card-id>.md       # markdown-note 模具的真实用户笔记
├── kb/
│   └── sources/<plugin-id>/        # 该插件通过 Ingest API 沉淀的标准 Markdown 知识库文档
├── media/                          # 【仅本机】大体积音视频/原始素材资产池（严禁飞书云同步与升级快照拷贝）
│   └── <plugin-id>/
│       ├── m-<sha256>.mp4          # 内容寻址去重的本地媒体文件（通过 media://<plugin-id>/m-<sha256> 引用）
│       └── m-<sha256>.meta.json    # 媒体元信息（MIME、SHA-256、dataType、localOnly: true、可选 expiresAt）
├── notifications/scheduled.sqlite  # 仅本机的待发送提醒，随本地升级快照备份
├── .runtime/                       # 【仅本机】运行态事件日志（plugin-events.jsonl）与消费者游标（plugin-cursors.json）
├── assets/
│   └── pack-icons/<plugin-id>.webp # 用户或 AI 为自建板块生成的自定义图标（<= 2 MiB）
└── .secrets/                       # 0700 目录权限，严禁入 Git / 明文备份 / AI 上下文
    └── plugin-<plugin-id>.json     # 0600 文件权限，存放该插件专属 Ingest Token (czp_...)
```

---

## 3. `plugin.json` v2.0 完整清单规范

所有 ID（插件 `id`、卡片 `id`、清单项 `id`）必须满足 `safeId` 正则：`^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`，且不得使用工作台保留路由 ID（`desk`、`connectors`、`knowledge`、`vault`、`autopilot`、`plugins`、`installed`、`settings`、`jarvis`、`onboarding`、`tour`、`state`、`registry`）。

```json
{
  "schemaVersion": "2.0.0",
  "id": "hobby-coffee",
  "name": "精品手冲豆志",
  "version": "1.0.0",
  "category": "custom",
  "icon": "coffee",
  "accentToken": "amber",
  "description": "记录手冲咖啡豆单风味、冲煮参数与每日萃取手记。",
  "author": "C-Zero User",
  "aesthetic": {
    "style": "atelier",
    "badgeLabel": "风味豆室",
    "headerSubtitle": "记录每一支豆子的烘焙度、研磨刻度与萃取风味",
    "layoutPreset": "hero-first"
  },
  "crossPackLinks": [
    {
      "targetPackId": "core-focus",
      "relation": "晨间手冲仪式开启今日第一段深度专注时段"
    }
  ],
  "connectorRefs": ["local-docs"],
  "slots": {
    "nav": "pack",
    "navLabel": "手冲豆志",
    "navOrder": 60,
    "workspace": {
      "kind": "molds"
    },
    "bentoCards": [
      {
        "id": "bean-shelf",
        "title": "在喝豆单",
        "eyebrow": "风味陈列",
        "subtitle": "产地 · 处理法 · 赏味期",
        "tone": "accent",
        "mold": "gallery-shelf",
        "dataFile": "bean-shelf.json",
        "defaultSize": "2x1",
        "homeFeatured": true
      },
      {
        "id": "brew-notes",
        "title": "萃取手记",
        "eyebrow": "冲煮记录",
        "mold": "markdown-note",
        "dataFile": "brew-notes.md",
        "defaultSize": "1x1",
        "homeFeatured": false
      }
    ],
    "kb": {
      "enabled": true,
      "defaultSourceType": "coffee-note",
      "defaultTags": ["手冲咖啡"]
    },
    "settingsSchema": [
      {
        "key": "defaultBrewRatio",
        "label": "默认粉水比",
        "type": "text",
        "defaultValue": "1:15",
        "description": "新冲煮记录默认展示的参考粉水比"
      }
    ]
  },
  "permissions": ["cards:write:self", "kb:write:self"]
}
```

> **兼容别名支持**：`slots.cards` 或顶层 `cards` 在解析时会自动归一化为 `slots.bentoCards`；`synergyLinks` 会自动归一化为 `crossPackLinks`。

---

## 4. 四种工作区形态（`slots.workspace.kind`）

| 形态 | 适用场景 | 核心配置 |
|---|---|---|
| **`molds`（默认）** | 日常管理、清单、跟踪和到期提醒 | 无需编写任何前端代码，由工作台原生渲染 8 种高审美模具卡片（`checklist-card`、`heatmap-streak`、`progress-ring`、`recipe-steps`、`metric-trend`、`gallery-shelf`、`countdown-alert`、`markdown-note`）。 |
| **`local-bundle`** | 需要自定义交互界面的独立小工具 / 可视化插件 | 放置在 `plugins/<id>/web/` 或 `plugins/installed/<id>/web/`，声明 `"bundleEntry": "web/index.html"`，由工作台以严格 CSP + 沙箱 `iframe` 静态托管。 |
| **`remote-url`** | 对接已有的本地端口服务（如自媒体后台、n8n 面板）或远程 Web 系统 | 声明 `"url": "http://127.0.0.1:5200"`、可选 `"healthUrl": "/health"`、`"useProxy": true/false`、`"offlineHint"`、`"restartScript": "restart.mjs"` 与 `"autoStart": true/false`；配置了本机回环 `url` 与同目录安全 `restartScript` 时（同时支持 `my-space/plugins/<id>/` 自建插件、`plugins/installed/<id>/` 本地扩展与 `member-*` 会员插件），点击进入工作区若服务未启动且目标 TCP 端口确认空闲，将通过 `POST /api/plugins/:id/wake` 自动唤起一次并在就绪后加载页面；若端口已被其他进程占用则跳过自动唤起以避免误杀；离线时优雅降级为状态提示与摘要卡片视图。 |
| **`builtin`** | 依赖内核实现的专用工具，如番茄钟 | 仅供随内核发布的官方插件使用，需有宿主支持的 `builtinKey`。 |

用户可自建前三种。工作区决定如何显示和运行，来源决定在哪里安装、谁负责维护，导航只决定入口。需要持续处理事件或定时采集时，应准备独立服务或脚本。卡片和静态页面本身没有常驻后台。

- `workbench_create_custom_pack` 接受 `molds` 和 `remote-url`，传顶层 `cards`，落盘后为 `slots.bentoCards`。纯卡片需 1–12 张，外部工作区可为 0–12 张。
- 自建 `local-bundle` 直接安装到 `plugins/installed/<id>/`。使用 `czero-plugin-bridge-v1`，就绪后按请求 ID 调用 `theme.get`、`self.cards.list`、`self.card.mutate`、`kb.query`、`kb.getDoc`、`bus.pull`、`bus.ack`、`jarvis.trigger`。桥接未开放直接发通知和上传文件，禁止向静态页面注入插件 Token。

### AI 快速写入提示词与统一贾维斯触发底层（`slots.aiWritePrompts` / `slots.quickPrompts` / `CZeroJarvis`）

为保证所有核心插件、AI 自建板块与外部前端插件都具备一致的「一键复制 AI 写入提示词」与「贾维斯快捷触发并跳转」体验，工作台提供统一的声明式槽位与固定触发底层：

1. **清单声明（纯 `molds` 与内置插件零前端代码自动渲染）**：
   - `slots.aiWritePrompts`（1–6 条，可选）：面向外部本地 Agent（Antigravity / Codex / Claude Code / Cursor / WorkBuddy 等）的一键复制结构化写入提示词，明确写清目标工具（`workbench_upsert_data` 或写入接口）、`packId`、`cardId`、`operation` 与字段规范；若未显式配置，工作台会根据 `slots.bentoCards` 的模具定义自动生成默认写入提示词。
   - `slots.quickPrompts`（1–6 条，可选）：面向工作台内置「贾维斯」的大白话快捷触发指令（不含工程术语），点击后经统一底层自动跳转打开贾维斯并带入上下文与来源标识。
2. **自定义前端（`local-bundle` / `remote-url`）统一贾维斯触发底层**：
   - **离线共享 SDK（推荐）**：
     - ESM：`GET /api/plugin-sdk/czero-jarvis.js`
     - UMD：`GET /api/plugin-sdk/czero-jarvis.umd.js`（全局对象 `window.CZeroJarvis`）
     - 暴露 `triggerJarvis({ prompt, label?, promptId?, packId?, packName?, workbenchBaseUrl? })`、`copyAiWritePrompt(text)` 与 `buildJarvisDeepLink(options, baseUrl?)`；在 iframe 内自动走 `czero-plugin-bridge-v1` 桥接，在独立浏览器窗口打开时自动回落至标准深链。
   - **标准 iframe 桥接动作（`czero-plugin-bridge-v1`）**：向 `window.parent` 发送 `{ protocol: "czero-plugin-bridge-v1", type: "bridge:request", requestId, action: "jarvis.trigger", params: { prompt, label?, promptId? } }`（同时支持 `local-bundle` 与嵌入的 `remote-url` iframe，宿主强制绑定真实 `plugin.id` 并锁定安全 `prefill` 模式）。
   - **标准 Hash 深链**：`#jarvis?prompt=<encodeURIComponent>&packId=<pluginId>&label=<label>`（工作台统一解析、打开贾维斯并预填到输入框，由用户确认后发送，防止恶意链接静默执行）。

```html
<script type="module">
  import { triggerJarvis, copyAiWritePrompt } from '/api/plugin-sdk/czero-jarvis.js';

  document.querySelector('#ask-jarvis').addEventListener('click', () => {
    void triggerJarvis({
      prompt: '帮我梳理当前板块的最新记录并给出下一步建议',
      label: '梳理重点',
      promptId: 'review-latest'
    });
  });

  document.querySelector('#copy-write-prompt').addEventListener('click', async () => {
    await copyAiWritePrompt('请调用 workbench_upsert_data 将我的口述内容写入当前插件…');
  });
</script>
```

### 统一图表运行时（`CZeroChart` 离线共享 SDK）

为保证所有板块（内置模具、`local-bundle` 与 `remote-url`）的常用图表拥有一致的交互手感与出版级明暗审美，工作台内置按需裁剪的 **ECharts 统一图表运行时**（默认优先 SVG 渲染，超过 300 数据点自动切 Canvas，支持常用 `line` / `area` / `bar` / `horizontal-bar` / `pie` / `donut` 预设）：

- **纯卡片板块**：直接使用 `metric-trend` 模具，零前端代码即享受悬浮 Tooltip、坐标轴智能防重叠、参考线与点击编辑数据点。
- **自定义前端插件（`local-bundle` / `remote-url`）**：直接加载工作台提供的离线共享模块（支持跨域与沙箱 `iframe` 离线加载，无需重复打包 ECharts 或依赖外链 CDN）：
  - 能力清单：`GET /api/plugin-sdk/manifest.json`（也可在 `GET /api/plugins/:id/capabilities` 中检查 `features.sharedChartSdk` 与 `sdk` 字段）
  - ESM 模块：`GET /api/plugin-sdk/czero-chart.js`
  - Classic UMD：`GET /api/plugin-sdk/czero-chart.umd.js`（全局对象 `window.CZeroChart`）
- **主题令牌自动同步**：`czero-plugin-bridge-v1` 的 `bridge:init`、`theme.get` 与 `bridge:theme-changed` 均会附带解析好的 `theme.tokens`（真实色板、字体与 `reducedMotion`）。调用 `createChart(container, specOrOption)` 时默认自动注册 `czero-editorial` ECharts 主题并监听宿主桥接换肤与 `ResizeObserver`。

#### C-Zero 图表视觉风格标准（强制一致）

| 视觉维度 | 统一标准（SDK 与内核自动兜底） |
|---|---|
| **色彩体系** | 主序列严格继承板块语义色 `accentToken`；多序列按 7 色明暗调校色板依次取色；严禁 ECharts 默认蓝绿黄（`#5470c6` 等）及硬编码 `#000`/`#fff`。 |
| **坐标轴与网格** | 隐藏 `axisLine` 粗轴框与 `axisTick` 刻度短线；仅保留 `1px` 细虚线 `[2, 3]` 水平参考线；坐标轴数值自动取整并开启 `hideOverlap` 防重叠。 |
| **字体与数字** | 标签文字走 `--cz-font-body`（`11–12px`）；所有坐标数值、指标读数、Tooltip 数值统一 `--cz-font-mono` + `tabular-nums` 等宽对齐。 |
| **几何形态** | 折线/面积：`smooth: 0.34` + 圆头端点 + 顶部柔和面积渐变 + 空心圆点；柱状：`6px` 圆角帽 + 浅底轨 + 焦点柱高亮；饼/环形：默认 `54%–82%` 环形、`6px` 切角、`2px` 表面缝隙，隐藏杂乱外围引导线。 |
| **浮层与动效** | 统一半透明卡片底色 + `1px` 细框 + `10px` 圆角毛玻璃悬浮 Tooltip（`confine: true` 永不裁切）；`420ms cubicOut` 进场，自动遵守 `prefers-reduced-motion`；禁用 B 端 `toolbox` 工具栏。 |
| **渲染策略** | `<= 300` 数据点默认 `svg`（Retina 锐利、多卡内存更低），超过 `300` 点自动切换 `canvas`。 |

```html
<div id="trend" style="height: 240px;"></div>
<script type="module">
  import { createChart } from '/api/plugin-sdk/czero-chart.js';

  const chart = createChart('#trend', {
    kind: 'trend',
    chartType: 'bar', // 支持 'line' | 'area' | 'bar' | 'horizontal-bar'，占比图用 kind: 'pie'
    metricName: '每日产出',
    unit: '篇',
    targetValue: 2,
    points: [
      { date: '12-28', value: 2, note: '正常更新' },
      { date: '12-29', value: 3, note: '连更两篇' }
    ]
  });
</script>
```

### 三种导航挂载槽位（`slots.nav`）

- **`pack`（默认）**：挂载在侧边栏「我的板块」分组中，同时将 `homeFeatured: true` 的卡片展示在工作台首页 Bento 桌面。
- **`primary`**：升格为侧边栏 / 移动端顶栏的一级导航工作舱（适合高频子系统如「自媒体运营台」），用户也可在「插件管理」中随时一键切换任意板块的挂载槽位。
- **`hidden`**：不在侧栏导航单独列出，仅通过首页卡片或后台数据推送运行。

---

## 5. 标准接口：AI Agent (MCP) 与外部系统数据打通 (HTTP Ingest)

### 5.1 本地 AI Agent 创建与操作插件（MCP 优先）

1. **查询现有板块与模具规范**：`workbench_get_context` + `workbench_list_catalog({ section: "all" })`
2. **创建新板块插件（支持纯卡片或带外部系统槽位）**：`workbench_create_custom_pack`（自动落盘 `my-space/plugins/<id>/plugin.json` + 初始化 `my-space/data/<id>/*` + 自动编排首页 Bento 布局）
3. **读写任意插件的卡片数据**：`workbench_upsert_data({ packId: "<plugin-id>", cardId: "<card-id>", operation: "replace" | "merge" | "append" | "toggle", payload })`
4. **编排开启状态与桌面尺寸**：`workbench_manage_layout`

### 5.2 外部业务系统 / 自动化脚本推送数据（HTTP Ingest API）

每个板块插件均拥有独立的数据推送接口。在工作台 **「插件管理 → 数据推送与 Token」** 中点击生成专属 Token（`czp_...`）后，任意外部服务、定时脚本、快捷指令或自动化工作流均可通过 HTTP 实时更新该插件的卡片数据并写入本地知识库：

- **Endpoint**：`POST /api/plugins/<plugin-id>/ingest`
- **Headers**：`Authorization: Bearer <czp_token>`（或 `X-CZero-Plugin-Token: <czp_token>`），`Content-Type: application/json`
- **生命周期管理**：可在工作台 **「插件管理 → 数据推送与 Token」** 中随时生成、轮换（`POST /api/plugins/<plugin-id>/token/rotate`）或关闭（`DELETE /api/plugins/<plugin-id>/token`）专属 Token；关闭后密钥文件立即删除，原 Token 推送请求返回 `401`。
- **权限隔离**：每个插件的 Token 仅能写入**自身声明的卡片**（`cards:write:self`）及**自身名下的知识库分区**（`kb:write:self`，即 `my-space/kb/sources/<plugin-id>/`），绝无跨板块越权写权限。

---

### 5.3 通知与延时提醒

倒计时卡片可由通知中心扫描到期事件。主动通知由服务端声明 `notifications:send`，先用本插件凭据请求 `GET /api/plugins/:id/capabilities`，核对 `features.notificationsSend` 和实际权限。向 `POST /api/plugins/:id/notify` 提交以下格式的请求。

```json
{
  "title": "本期报告已生成",
  "body": "打开阅读板块查看本周摘要。",
  "level": "info",
  "dedupeKey": "weekly-reading-42",
  "cooldownMs": 60000
}
```

- `level` 可选 `info`、`success`、`warning` 或 `urgent`。可用 `channels` 选取用户已配置的 desktop、bark、ntfy、feishu、wecom、dingtalk。检查实际投递结果，尊重用户开关和免打扰设置。
- 长期预约先检查 `GET /api/plugins/:id/capabilities` 的 `features.persistentNotifications`。旧版客户端没有该标记时，延时可能仅在当前进程内有效，最长 24 小时。

#### 预约 30 天后的提醒

向本插件的 `POST /api/plugins/:id/notify` 提交以下内容。插件使用已有的通知权限和认证方式。

```json
{
  "title": "续费提醒",
  "body": "检查订阅是否仍需续费。",
  "delayMs": 2592000000,
  "scheduleId": "renewal-2027-01"
}
```

- `delayMs` 为 1000–315360000000 的整数毫秒。30 天表示连续 720 小时。如需在某个本地日期的指定时刻提醒，先按该时区计算目标时间与当前时间的毫秒差。成功落盘后接口才返回 `scheduled: true`，请核对 `schedule.deliverAt` 的 UTC 时间。
- 同一插件重复提交同一个 `scheduleId` 会覆盖旧计划，按新请求重新起算时间。重启无需重新预约，网络超时后先用 `GET /api/plugins/:id/notify` 检查现有截止时间。以 `DELETE /api/plugins/:id/notify/:scheduleId` 取消。其他插件的同名计划互不影响。
- 计划保存在本机 `my-space/notifications/scheduled.sqlite`。本地升级快照包含一致性副本，不随飞书同步。待发送内容属于个人数据，请勿在通知标题、正文或跳转链接中夹带密钥。通知通道凭据仍由投递时的工作台配置提供。
- 工作台服务停止时无法实时发送，启动后自动补发。仅使用浏览器通道时会等待工作台页面连接。发送前会复查插件启用状态和通知权限。未强制发送时遵守通知策略，因免打扰延后的提醒在策略允许时再投递。所有通道失败时按递增间隔重试，已有通道成功时不重复投递整条提醒。
- 在「设置 → 通知 → 待发送提醒」核对或取消预约。清空投递历史不会取消预约。工作台自身通过 `POST /api/notifications/send` 也可使用相同的 `delayMs` 和 `scheduleId`，与插件的预约分开保存。

## 6. 跨插件数据互通、事件总线与本地大素材契约（`slots.dataBus` & Local Media Store）

> **终端用户无感，插件创作者必遵**：普通用户在日常使用工作台时无需感知底层的事件分发、游标与媒体引用（前端界面不堆砌工程级路由配置）；但**开发者与 AI Agent 在创建或改造需要上下游接力的插件（如「抖音视频采集插件 → 视频解析储存插件」）时，必须严格遵循本节契约**，确保模块解耦、零越权、永不同步大素材到飞书，并在后续版本升级时可平滑复用和拓展。

### 6.1 核心架构原则（Hub-and-Spoke，严禁点对点硬编码）

1. **按标准化 `dataType` 解耦，绝不按插件名硬编码耦合**：
   - 生产者只声明自己产出的标准数据类型（如 `media.video`、`media.audio`、`web.clip`）；
   - 消费者只声明自己订阅的 `dataTypes`（支持精确匹配 `media.video` 与命名空间前缀通配 `media.*`）及可选上游白名单 `fromPlugins`；
   - 任何插件严禁直接调用另一插件的私有接口、直接读写另一插件的 `my-space/data/<other>/` 目录或共享 Token。
2. **大体积素材强制仅存本机（飞书同步按目录 + 文件类型双重排除）**：
   - 视频、音频、压缩包、原始媒体或大模型权重等大文件**严禁**写入 `my-space/data/` 或 `my-space/kb/sources/`；
   - 必须通过本地媒体资产池接口写入 `my-space/media/<plugin-id>/` 并换取不可伪造的逻辑引用 `media://<plugin-id>/<asset-id>`（SHA-256 内容寻址去重、流式读写零内存飙升）；
   - 飞书云同步（`core/sync/exclusions.ts`）、本地升级快照（`core/migrator/snapshot.ts`）与文件监听器（`core/server/watcher.ts`）统一共享排除规则：
     - **目录级排除**：`media/`、`.runtime/`、`.secrets/`、`.vault/`、`.backups/`、`sync/`；
     - **文件类型级排除（默认内置，并支持在飞书同步配置 `excludedExtensions` 中追加）**：视频（`.mp4/.mov/.mkv/.avi/.webm/.flv/.m4v/.ts/.m3u8` 等）、音频（`.mp3/.wav/.m4a/.flac/.aac/.ogg/.opus` 等）、压缩包与安装包（`.zip/.tar/.gz/.7z/.rar/.dmg/.iso/.exe` 等）、重型媒体/模型/数据库文件（`.psd/.raw/.heic/.pdf/.onnx/.gguf/.sqlite*` 等）。
3. **零信任最小权限隔离（Scoped Permissions）**：
   - `cards:write:self` / `kb:write:self`：默认写自身卡片与自身 KB 分区；
   - `media:write:self`：上传、列出、删除自身本地媒体资产；
   - `kb:read` / `events:consume`：**仅限读取**与自身 `slots.dataBus.consumes`（或 `connectorRefs`）匹配的文档与事件，绝不泄露用户的邮件、加密密钥库（`.vault/`）或无关私人板块；
   - `media:read`：须同时在对应 `consumes` 规则中显式声明 `includeMedia: true` 才可流式读取上游媒体的 `mediaRef`。
4. **推拉结合 + 幂等去重 + 死循环熔断**：
   - **推（Push）**：配置 `delivery: "webhook" | "both"` 与 `webhookPath` 后，生产者 `ingest` 落盘后内核异步向消费者发送带 `X-CZero-Bus-Signature`（HMAC-SHA256）签名的 Webhook（SSRF 防护：仅允许插件自身 `remote-url` 同源路径或本机 loopback），绝不阻塞生产者；
   - **拉（Pull 离线兜底）**：所有变更事件持久化于本机 `my-space/.runtime/plugin-events.jsonl`（单调递增 `seq` + 自动滚动压缩），消费者即使离线也能在启动后按游标 `GET /api/plugins/:id/bus/events` 断点续传并调用 `/bus/ack` 提交确认；
   - **幂等与防环**：相同 `externalId` 且内容未变化（`kbSkipped`）不会重复发事件；消费者写入派生结果时**必须产出新的 `dataType`**（例如 `media.video` → `video.analysis`）并回传 `derivedFromDocId` / `parentEventId`，内核通过自抑制、`lineage.visitedPlugins` 与最大跳数（`hopCount < 4`）彻底杜绝死循环。

### 6.2 插件清单声明示例（抖音采集 → 视频解析储存）

#### 上游生产者插件：`douyin-collector/plugin.json`

```json
{
  "schemaVersion": "2.0.0",
  "id": "douyin-collector",
  "name": "抖音素材采集",
  "version": "1.0.0",
  "icon": "cinema",
  "accentToken": "coral",
  "description": "采集抖音视频元信息并本地暂存视频文件。",
  "slots": {
    "nav": "pack",
    "workspace": { "kind": "remote-url", "url": "http://127.0.0.1:5301" },
    "bentoCards": [
      {
        "id": "recent-videos",
        "title": "近期采集",
        "mold": "gallery-shelf",
        "dataFile": "recent-videos.json",
        "defaultSize": "2x1",
        "homeFeatured": true
      }
    ],
    "kb": { "enabled": true, "defaultSourceType": "media.video", "defaultTags": ["抖音"] },
    "dataBus": {
      "version": 1,
      "produces": [
        { "dataType": "media.video", "description": "采集到的抖音原视频与基础元信息", "includesMedia": true }
      ]
    }
  },
  "permissions": ["cards:write:self", "kb:write:self", "media:write:self"]
}
```

#### 下游消费者插件：`video-analyzer/plugin.json`

```json
{
  "schemaVersion": "2.0.0",
  "id": "video-analyzer",
  "name": "视频拆解智库",
  "version": "1.0.0",
  "icon": "analytics",
  "accentToken": "indigo",
  "description": "自动消费本地视频素材，转写拆解结构并沉淀到个人知识库。",
  "slots": {
    "nav": "pack",
    "workspace": { "kind": "remote-url", "url": "http://127.0.0.1:5302" },
    "bentoCards": [
      {
        "id": "analysis-notes",
        "title": "解析笔记",
        "mold": "markdown-note",
        "dataFile": "analysis-notes.md",
        "defaultSize": "2x1",
        "homeFeatured": true
      }
    ],
    "kb": { "enabled": true, "defaultSourceType": "video.analysis", "defaultTags": ["视频拆解"] },
    "dataBus": {
      "version": 1,
      "produces": [
        { "dataType": "video.analysis", "description": "结构化视频脚本、字幕与金句拆解", "includesMedia": false }
      ],
      "consumes": [
        {
          "dataTypes": ["media.video"],
          "delivery": "both",
          "webhookPath": "/hooks/on-video",
          "includeMedia": true
        }
      ]
    }
  },
  "permissions": ["cards:write:self", "kb:write:self", "kb:read", "media:read", "events:consume"]
}
```

### 6.3 标准互通 HTTP 接口一览（均使用各自插件专属 `czp_...` Token）

| 角色 | 接口 | 说明 |
|---|---|---|
| 插件能力与版本探测 | `GET /api/plugins/<id>/capabilities` | 返回 `contractVersion: "1"`、`workbenchVersion`、`features`、`permissions` 与 `dataBus`（所有契约接口均附带 `X-CZero-Plugin-Api-Version: 1` 响应头）。 |
| 生产者上传本地素材 | `POST /api/plugins/<producer>/media` | 流式上传二进制素材（Header：`Content-Type`、`X-CZero-Filename`、可选 `X-CZero-Data-Type` / `X-CZero-Ttl-Hours`），返回 `asset.mediaRef`（`localOnly: true`）。 |
| 生产者推送并触发分发 | `POST /api/plugins/<producer>/ingest` | `documents[]` 可附带 `mediaRefs: ["media://..."]` 及可选 `derivedFromDocId` / `parentEventId`；仅对新增或变更的文档发出内核事件并返回 `ingestedDocIds` / `emittedEventIds`。 |
| 消费者拉取增量事件 | `GET /api/plugins/<consumer>/bus/events?cursor=<cursor>&limit=50` | 支持不透明游标 `cursor`（如 `v1:12`）与兼容数字 `since`；按自身 `slots.dataBus.consumes` 权限拉取匹配事件（未授权 `media:read` 时自动剥离 `mediaRefs`）。 |
| 消费者确认游标 | `POST /api/plugins/<consumer>/bus/ack` | Body `{ "cursor": "v1:12" }`（兼容 `{ "seq": 12 }`），处理完成后持久化断点，在保留窗口内补拉。 |
| 消费者读取受控原文 | `GET /api/plugins/<consumer>/kb/docs/<docId>` / `GET /api/plugins/<consumer>/kb/query` | 零信任范围校验：仅允许读取自己或已订阅范围内的文档，越权返回 `403`。 |
| 消费者流式读取媒体 | `GET / HEAD /api/plugins/<consumer>/media/<ownerPluginId>/<assetId>` | 支持 HTTP `Range` 分片拖动读取本地视频/音频；强制 `X-Content-Type-Options: nosniff` 与附件下载头。 |

**如何处理重复、离线与缺口**

1. `crossPackLinks` 是给 Agent 的提示。`slots.dataBus.produces` 说明输出类型，实际事件来自 `/ingest` 新增或变更的知识库文档，类型取文档的 `sourceType` 或插件默认值。单独更新卡片、上传文件或声明订阅都不会触发这条事件链。
2. 拉取时用 `eventId` 去重，业务写入成功后再确认返回的 `cursor`。Webhook 可能重复投递，收到推送后仍需对照拉取进度。每个消费者插件共享一个确认位置，按类型分开拉取时不可跳过其他类型的未处理记录。超出已发布序号的确认会被拒绝。
3. 事件日志默认在超过 6250 条时压缩至最新 5000 条。拉取响应增加 `oldestAvailableSeq` 和 `historyGap`。遇到缺口先按授权范围从知识库核对最新文档，按业务 ID 去重，再继续处理和确认。历史版本、已删除的文档及已过期的本地素材可能无法还原。

### 6.4 多端飞书同步下的本地媒体 `404` 降级契约（消费者必遵）

由于大体积音视频素材严格仅存本机（`my-space/media/`，绝不同步至飞书），用户在 A 电脑采集并同步到 B 电脑后，B 电脑上可以看到 KB 文本与卡片记录，但对应 `mediaRef` 在 B 电脑本机并不存在（请求 `/api/plugins/<consumer>/media/...` 会稳定返回 `404 MEDIA_NOT_FOUND`）：

- **消费端必须把 `mediaRef` 视为「本机可选资产」**：遇到 `404 MEDIA_NOT_FOUND` 时应优雅降级为纯文本解析或跳过二进制处理，并**正常提交 `/bus/ack` 推进游标**，严禁将其当作临时网络故障而无限重试或崩溃阻塞队列。

### 6.5 `Plugin HTTP Contract v1` 冻结守则与兼容性检查

为减少内核升级对存量用户插件的影响，维护时遵守以下规则（对应契约文件 `core/plugins/contract.ts` 与回归锁 `tests/plugin-contract-resilience.test.ts`）：

1. **外部 HTTP 路径与字段只增不破**：冻结 `/api/plugins/:id/{capabilities,health,ingest,media,bus/events,bus/ack,kb/query,kb/docs/:docId}` 路由、请求/响应既有字段名与 `X-CZero-Bus-Signature` HMAC 签名算法；未来若需破坏性改版必须新开 `/api/v2/plugins/...` 并永久保留 `/api/plugins/...` 兼容转发。
2. **清单 Schema 宽容前向兼容**：`PluginManifestSchema` 不仅在所有对象节点保留 `.passthrough()`，对 `permissions` 和 `slots.dataBus.consumes[].delivery` 也实行宽容读取——遇到未来版本新增的未知权限或投递模式时原样保留而不拒载整份插件（同时运行时对未识别权限保持默认拒绝，安全不降级）。
3. **底层存储升级单调游标不归零**：未来内核若将事件总线从 `.runtime/plugin-events.jsonl` 升级迁移至 SQLite 等新存储引擎，必须继承 `plugin-cursors.json` 中的 `lastSeq` 与消费者 `lastAckedSeq` 继续单调递增，并保持 `cursor`（`v1:<seq>`）与 `since` 双兼容。
4. **目录隔离**。自动更新包排除 `my-space/` 和各类 `installed/`。升级快照另行保存可备份的个人配置和卡片数据，排除密钥、本机媒体与运行时文件。

---

## 7. 版本演进与无损升级指南

1. **升级官方插件或工作台内核**：
   - 优先使用工作台更新器。更新前检查同名来源、最低内核版本、静态入口和已有卡片、订阅、权限、设置项。新旧内核均带兼容检查入口时，更新器会另起进程用新内核读取旧插件。详见[升级检查与剩余风险](PLUGIN-ARCHITECTURE-AND-EVOLUTION.md#5-升级检查与剩余风险)。
   - 从源码手动更新时先备份，并在副本上完成构建、迁移和新旧数据回归。直接拉取源码不会执行更新器的检查。
   - `npm run migrate` 会先在 `my-space/.backups/<timestamp>/` 创建快照（自动排除 `.secrets/`、`.vault/`、`media/`、大体积媒体文件与 SQLite WAL），再完成 Schema 校验与历史结构无损迁移。
2. **为已有插件新增卡片或新增外部系统能力**：
   - 在 `plugin.json` 的 `slots.bentoCards` 中新增卡片定义或补充 `slots.workspace` / `slots.dataBus`；
   - 保留 `card.id`、`card.dataFile` 与 `card.mold`。新增文件按模具初始化，已有文件禁止用示例数据覆盖。
3. **字段废弃原则（向后兼容契约）**：
   - 未来升级 `Plugin Spec` 与 `slots.dataBus`（`version: 1 -> 2...`）时遵循「**只做可选字段增量扩展，所有结构保留 `.passthrough()`，不破坏既有模具数据结构与 `my-space/data/<id>/`、`my-space/media/<id>/` 路径契约**」；若有字段重命名，必须在 Schema 预处理层（Zod `preprocess`）与 `core/migrator` 中同时提供自动别名归一。

## 8. 插件故障与 AI 修复

当插件出现异常（卡片数据校验失败、连接探测离线/失败、事件推送失败、清单加载异常、工作区渲染或桥接失败、外部服务离线/局域网代理受阻，或官方插件安装/升级不兼容）时，故障提示或「插件管理」中对应异常插件下方会显示「复制 AI 修复提示词」，粘贴给能访问本机工作台的 Agent 即可排查。正常运行中的插件不展示该按钮。无法载入清单的插件会单列到异常列表。浏览器禁止自动复制时可手动选择文本。

提示按可用信息列出插件 ID、相对文件位置、版本、错误类别、字段路径、卡片结构、健康状态、订阅和事件进度。不会复制原始错误正文、Token、设置值、卡片正文或服务地址。请补充复现步骤和预期结果。按钮只生成文本，不上传数据，也不会自动改动文件。

修复时先备份受影响的非敏感文件，保持原 ID、文件名、模具和未知字段。不要通过删除插件、清空状态或推进游标绕开异常。修复后重新加载，复测出错操作并检查其他插件和原有记录。
