# C-Zero LifeOS v2.0 · `czero-life-workbench`

**千人千面 · 本地优先的个人 AI 生活工作台 & 个人版贾维斯指挥舱（Local-First AI Life & Jarvis Workbench）**

> 用你电脑上已登录的本地 AI 工具（Codex CLI、Claude Code、OpenCode、Gemini CLI、WorkBuddy、DeepSeek Harness、Cursor）驱动你的专属个人工作台与跨源本地知识库——**零额外大模型 API Key、零 Python / 向量模型重依赖、零数据上云**，全部以透明 JSON / Markdown + 内置 `node:sqlite` FTS5 留在本地。

👉 **小白 3 分钟零门槛上手手册**：请直接阅读 **[GETTING-STARTED.md](GETTING-STARTED.md)**（支持 Mac / Windows 双击安装与启动、内置演示沙箱一键体验、163/QQ 邮箱 60 秒接入与常见问题排查）。

---

## v2.0 核心升级亮点

- **零门槛安装与自检**：提供 Mac/Linux 一键脚本（`install.sh` / `start.command`）、Windows 双击批处理（`install.bat` / `start.bat`），以及 `npm run setup`（5 步引导）与 `npm run doctor`（全链路体检与中文修复建议）。
- **Layer 2-C · 7 大只读数据源连接器（`connectors/`）**：覆盖 **邮箱 IMAP**（内置 163/QQ/企业邮/Gmail 预设与授权码步骤）、**本地文档笔记**（MD/TXT/PDF/Docx/Obsidian/微信读书/Flomo）、**行业关键词雷达**（RSS/Atom + 公开源）、**自媒体账号中心**（OpenCLI + 创作者后台 CSV）、**办公协同**（飞书/钉钉/企微官方通道）、**中立本地对话流**（剪贴板/导出包/Watch Folder/仅限 `127.0.0.1` Webhook）与 **日历/微信支付宝账单**，并预留 gitignored `connectors/installed/` 社区插件槽。凭证严格隔离在 `my-space/.secrets/`（`0700`/`0600`），永不入索引、永不入备份、永不回传明文。
- **超低耗本地知识库（`core/kb/`）**：基于 Node.js 22.5+ 原生内置 **`node:sqlite` + FTS5 + 中文二元分词（CJK Unigram/Bigram）**，零 C++ 编译、常驻内存极低、毫秒级高亮检索；原文以透明 Markdown 存放在 `my-space/kb/sources/`，随时可用 `npm run kb:reindex` 无损重建索引。
- **纯本机 CLI 对话桥接与动静分层调度（`core/agent-bridge/` + `core/scheduler/`）**：自动探测本机 `codex` / `claude` / `opencode` / `gemini` / 自定义 CLI，实时流式输出工具调用与知识库引用；后台定时拉取 **0 AI 额度**，晨报/看板回写支持一键触发与带新数据门禁 + 每日次数熔断的可选低频巡航。无 CLI 的桌面端用户（WorkBuddy / DeepSeek Harness / Cursor）可一键复制 6 大客户端 MCP 配置。
- **个人工作台**使用统一的 C-Zero 视觉设计。三个 Three.js 角色分别打开复盘、专注和速记，点阵图显示每日活跃度。系统开启减少动态效果时，画面保持静止。
- **9 个 MCP 工具**保留原有 5 个 `workbench_*` 工具，并提供 `kb_search`、`kb_get_doc`、`connector_status`、`connector_sync`。

---

## 三层物理隔离架构（v2.0）

为保证内核升级、主题/板块/连接器扩展时**永远不覆盖用户私有数据与凭证**，仓库严格划分为三层：

```text
czero-life-workbench/
├── core/                      # Layer 1 · 稳定内核层
│   ├── schema/                # Zod Schema (v2.0.0) & 空间原子操作
│   ├── migrator/              # 自动快照（排除 .secrets 与 SQLite WAL）与无损迁移
│   ├── kb/                    # node:sqlite FTS5 + 中文二元分词 + 规范 Markdown 源层
│   ├── connectors/            # 连接器运行时、Secrets 保险箱与 Demo Sandbox
│   ├── agent-bridge/          # 本机 CLI 探测、流式子进程桥接与会话持久化
│   ├── scheduler/             # 动静分层调度器（Layer A 0额度拉取 / Layer B 熔断晨报）
│   ├── mcp-server/            # 收敛型 9-Tool MCP Server
│   ├── server/                # HTTP + SSE 实时服务（桌台/连接器/KB/对话/调度/体检 API）
│   ├── molds/ & theme-runtime/ & web/   # 8 大标准模具、五维主题引擎与四舱工作台 UI
├── packs/                     # Layer 2-A · 4 个通用底座（含 core-jarvis）+ 6 个生活人群包 + installed/
├── themes/                    # Layer 2-B · C-Zero LifeOS 设计变量与样式
├── connectors/                # Layer 2-C · 7 大官方只读连接器 + installed/ (gitignored)
├── my-space.example/          # 完整示例种子数据
├── my-space/                  # Layer 3 · 用户私有资产层（.gitignore，升级绝不覆盖！）
│   ├── profile.json & layout.json & custom-packs/ & data/
│   ├── .secrets/              # 仅本机 0700/0600 凭证保险箱（永不入索引/备份/Prompt）
│   ├── connectors/            # 连接器非敏感配置与增量游标（configs.json / cursors.json）
│   ├── inbox/chat-stream/     # 本地对话流 Watch Folder
│   ├── kb/sources/ & kb/index.sqlite   # 透明 Markdown 源层 + 可重建 SQLite FTS5 索引
│   └── .backups/              # 每次迁移前自动生成的时间戳快照（剥离 .secrets 与 SQLite WAL）
├── install.sh / start.command / install.bat / start.bat   # Mac/Linux/Windows 一键启动器
├── scripts/                   # setup.ts · doctor.ts · generate-mcp-config.ts · dev.mjs
├── .codex/skills/             # 7 个内置标准化 Agent Skill
├── GETTING-STARTED.md         # 小白 3 分钟图文上手指南
├── AGENTS.md & CLAUDE.md      # 跨本地 AI Agent 操作契约
```

---

## 快速上手（Quickstart）

前置环境：**Node.js >= 22.5.0**（推荐 Node 22 LTS / 24 LTS，原生内置 `node:sqlite` FTS5）。

### 方式 A：小白双击 / 一键启动（推荐）

- **macOS / Linux**：运行 `./install.sh` 完成安装构建，随后双击或运行 `./start.command` 自动打开浏览器。
- **Windows**：双击 `install.bat` 完成安装构建，随后双击 `start.bat` 自动打开浏览器。

详细图文步骤与网络镜像处理见 [GETTING-STARTED.md](GETTING-STARTED.md)。

### 方式 B：命令行标准流程

```bash
npm install
npm run setup -- --build   # 校验 Node >= 22.5、初始化 my-space/ v2 目录、构建前后端并探测本机 CLI
npm start                  # 启动生产服务：http://127.0.0.1:4310
```

- 随时体检排障：`npm run doctor`
- 本地开发热更新：`npm run dev`
- 无损迁移升级（含自动快照）：`npm run migrate`（支持 `-- --dry-run`）
- 重建本地 FTS5 索引：`npm run kb:reindex`

### 生成 6 大本地客户端 MCP 配置

```bash
npm run mcp:config
# 或按客户端单独输出：
npm run mcp:config -- --client codex
npm run mcp:config -- --client claude
npm run mcp:config -- --client opencode
npm run mcp:config -- --client cursor
npm run mcp:config -- --client workbuddy
npm run mcp:config -- --client deepseek-harness
```

---

## 收敛型 9-Tool MCP Server

MCP Server（`core/mcp-server/`）对外暴露 9 个经 Zod 严格校验的高内聚协议工具，100% 向后兼容 v1.1.0：

| Tool 名称 | 分类 | 职责说明 |
|---|---|---|
| `workbench_get_context` | 桌台 | 读取 `profile`、`layout`、主题、板块摘要、跨包协同提示 + `kbStats` 与 `connectorHealthSummary` |
| `workbench_upsert_data` | 桌台 | 对卡片数据执行 `replace` / `merge` / `append` / `toggle` 原子写回 |
| `workbench_manage_layout` | 桌台 | 开关板块、编排 Bento 卡片与更新画像 |
| `workbench_create_custom_pack` | 桌台 | 零代码组合 8 大模具动态注册小众爱好板块至 `my-space/custom-packs/` |
| `workbench_list_catalog` | 目录 | 查询 8 大模具、板块、主题与连接器清单（`section: all\|molds\|packs\|themes\|connectors`） |
| `kb_search` | 知识库 | 跨源中文二元分词 + BM25 检索，支持按连接器、类型、人物、日期区间与标签过滤 |
| `kb_get_doc` | 知识库 | 按 `docId`（可选 `chunkRange`）读取完整规范 Markdown 原文与片段用于溯源核对 |
| `connector_status` | 连接器 | 查看连接器启用状态、同步周期、上次同步统计与脱敏凭据状态（绝不返回明文） |
| `connector_sync` | 连接器 | 触发指定连接器只读增量/全量同步并自动写入本地 SQLite FTS5 知识库 |

---

## 板块、外观与内置 Skills

- **4 大通用底座 + 6 大官方生活包**：`core-focus`、`core-inbox`、`core-review`、**`core-jarvis`（贾维斯情报舱）**，以及 `pack-fitness`、`pack-chef`、`pack-learning`、`pack-finance`、`pack-pet`、`pack-travel`。
- **统一外观**沿用 `czero-editorial` 标识。读取旧版内置主题设置时自动使用新外观，保留个人数据与卡片布局。
- **7 个内置 Agent Skills（`.codex/skills/`）**：`onboarding-interview`、`create-hobby-pack`、`install-theme-or-pack`、`upgrade-workbench`、**`jarvis-briefing`**、**`connect-data-source`**、**`kb-research`**。

---

## 常用开发与验证命令

```bash
npm run typecheck   # TypeScript 服务端与前端双端类型检查
npm run build       # 构建 dist/server/ 与 dist/web/
npm test            # 运行 Vitest 全量自动化测试（含 v1 + v2 全部单元与集成套件）
npm run doctor      # 运行全链路健康诊断
npm run mcp:config  # 输出 6 大本地客户端 MCP 配置
```
