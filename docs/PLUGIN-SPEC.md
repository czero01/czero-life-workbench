# C-Zero LifeOS 统一插件规范 v2.0 (`Plugin Spec v2.0`)

> **万物皆插件（对外统称「板块」）**：在 C-Zero LifeOS 工作台中，无论是官方内置的两大核心基础板块（`core-focus` 待办、`core-inbox` 灵感记录）、本地 AI Agent 为用户现场创建的日常记录板块，还是对接外部业务系统 / 挂载本地静态前端包的扩展功能，**底层 100% 遵循同一套 `Plugin v2.0` 规范**。

---

## 1. 设计目标与四大铁律

1. **定义与数据 100% 物理分离（升级零丢数据）**
   - 插件清单与静态代码（`plugin.json`、`defaults/`、`web/`）与用户的真实业务数据（`my-space/data/<id>/`）、运行态开关与配置（`my-space/plugins/state.json`）、鉴权凭证（`my-space/.secrets/`）完全物理隔离。
   - **升级任何插件或工作台内核时，直接替换插件目录即可，绝不会覆盖或污染用户的个人记录。**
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
│       └── plugin.json             # Agent 或用户创建的独立板块插件清单（每插件一目录，多端同步零冲突）
├── data/
│   └── <plugin-id>/
│       ├── <card-id>.json          # 7 种结构化模具的真实用户数据
│       └── <note-card-id>.md       # markdown-note 模具的真实用户笔记
├── kb/
│   └── sources/<plugin-id>/        # 该插件通过 Ingest API 沉淀的标准 Markdown 知识库文档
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

## 4. 三种工作区形态（`slots.workspace.kind`）

| 形态 | 适用场景 | 核心配置 |
|---|---|---|
| **`molds`（默认）** | 日常管理、核心舱、90% 的 AI Agent 自建板块 | 无需编写任何前端代码，由工作台原生渲染 8 种高审美模具卡片（`checklist-card`、`heatmap-streak`、`progress-ring`、`recipe-steps`、`metric-trend`、`gallery-shelf`、`countdown-alert`、`markdown-note`）。 |
| **`local-bundle`** | 需要自定义交互界面的独立小工具 / 可视化插件 | 放置在 `plugins/<id>/web/` 或 `plugins/installed/<id>/web/`，声明 `"bundleEntry": "web/index.html"`，由工作台以严格 CSP + 沙箱 `iframe` 静态托管。 |
| **`remote-url`** | 对接已有的本地端口服务（如自媒体后台、n8n 面板）或远程 Web 系统 | 声明 `"url": "http://127.0.0.1:5200"`、可选 `"healthUrl": "/health"`、`"useProxy": true/false` 与 `"offlineHint"`；离线时自动优雅降级为状态提示与摘要卡片视图。 |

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

## 6. 版本演进与无损升级指南

1. **升级官方插件或工作台内核**：
   - 执行 `git pull` -> `npm run migrate` -> `npm run build`。
   - `npm run migrate` 会先在 `my-space/.backups/<timestamp>/` 创建快照（自动排除 `.secrets/`、`.vault/` 与 SQLite WAL），再完成 Schema 校验与历史结构无损迁移。
2. **为已有插件新增卡片或新增外部系统能力**：
   - 在 `plugin.json` 的 `slots.bentoCards` 中新增卡片定义或补充 `slots.workspace`；
   - 原有卡片只要保持 `card.id` 与 `card.dataFile` 不变，历史数据 100% 原位保留；新增卡片在首次加载时自动按模具初始化空骨架。
3. **字段废弃原则（向后兼容契约）**：
   - 未来升级 `Plugin Spec` 时遵循「**只做可选字段增量扩展，不破坏既有模具数据结构与 `my-space/data/<id>/` 路径契约**」；若有字段重命名，必须在 Schema 预处理层（Zod `preprocess`）与 `core/migrator` 中同时提供自动别名归一。
