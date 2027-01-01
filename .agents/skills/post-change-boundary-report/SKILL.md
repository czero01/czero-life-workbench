---
name: post-change-boundary-report
description: 在 C-Zero LifeOS 工作台（czero-life-workbench）及配套私人插件完成任何代码改动、新增板块或模块开发后，强制执行的边界审计与交付汇报规范。每次改完代码结束回合前必须执行，基于 git status / .gitignore / 飞书同步规则实测结果，逐项说明是否触及开源部分、开源与专属插件各自改了什么、新模块数据落盘位置、飞书同步覆盖情况，以及是否会被带入开源仓库或发版包。
---

# Post-Change Boundary & Sync Audit Skill（代码改动后开源边界与数据同步强制汇报规范）

每当 AI 会话在本工作区（无论是修改 **开源工作台本身**，还是新增/修改 **私人专属插件** 或外部挂载服务）完成了任何代码、配置、脚本或模块改动，在向用户交付最终回复前，**必须**执行本 Skill 并输出完整的四段式边界说明。

> **核心铁律**：严禁凭印象口头猜测「应该没动开源代码」或「应该会同步飞书」。所有结论必须基于实测 `git status` / `git check-ignore` 以及工作台真实飞书打包规则（`core/sync/packager.ts`、`core/sync/exclusions.ts`）逐项核对后汇报。

---

## 一、汇报前必执行的 3 项实测核查

1. **开源仓库边界核查（Git 实测）**
   - 运行 `git status --short` 与 `git diff --name-only`（若本次已按 `AGENTS.md` 完成本地中文 commit，则同步核对 `git show --stat --oneline -n 1`），精确列出受追踪路径中的全部改动文件。
   - 对所有新增或改动的私有路径运行 `git check-ignore -v <path>`，确认它们确实被 `.gitignore` 忽略或位于开源仓库之外，不会被 `git commit`、`git push` 或 `npm run release:*` 打包脚本带入开源仓与发版包。
2. **开源 vs 私人插件目录归类**
   - **属于开源仓库受追踪范围**：`core/`、`plugins/core-*`、`plugins/official-*`、`themes/<official>`、`connectors/<official>`、`docs/`、`scripts/`、`tests/`、`.agents/skills/`、`.codex/skills/`、`AGENTS.md`、`package.json`、`my-space.example/` 及根目录启动脚本。
   - **属于私人/本地隔离范围（不进开源仓）**：`plugins/installed/<id>/`、`themes/installed/<id>/`、`connectors/installed/<id>/`、`my-space/`，以及位于本仓库目录之外的独立私人项目（如独立本地服务仓库）。
3. **飞书云端同步归属核查（对照 `core/sync/packager.ts` 与 `core/sync/exclusions.ts`）**
   - **会自动随飞书云端同步的路径**：
     - `my-space/data/<packId>/*.(json|md)`（**仅限直接子文件**，即路径段数为 3 且扩展名为 `.json`/`.md`，随 `czero-core-snapshot.json` 双向同步）；
     - `my-space/plugins/<id>/plugin.json`、`my-space/plugins/state.json`、`profile.json`、`layout.json`、`chat-sessions.json`、`connectors/configs.json`、`notifications/config.json`；
     - `my-space/assets/pack-icons/*`（≤ 512 KB）与 `my-space/assets/card-assets/*.(png|jpg|jpeg|webp|gif)`（单张 ≤ 8 MB，随 `czero-core-snapshot.json` 双向同步）；
     - `my-space/.vault/vault.enc.json` 与 `bills.enc.json`（开启 `vault` 范围时以密文同步）；
     - `my-space/kb/sources/<id>/**/*.md`（开启 `kbSources` 范围时按月 gzip 分包同步）。
   - **不会自动随飞书云端同步（仅存本机）的路径**：
     - `my-space/media/`、`my-space/.runtime/`、`my-space/.backups/`、`my-space/sync/`、`my-space/.secrets/`（除非显式开启加密密钥同步）、`my-space/notifications/scheduled.sqlite`、`my-space/kb/index.sqlite*`；
     - `my-space/data/<packId>/子目录/...`（多级子目录不会被 `packager.ts` 打包）或被 `exclusions.ts` 排除的扩展名（如 `.sqlite`/`.db`/`.zip`/`.mp4`/`.pdf` 等原始文件）；
     - `plugins/installed/<id>/`、`themes/installed/<id>/`、`connectors/installed/<id>/`（不在 `my-space/` 内，换电脑需单独迁移插件代码）；
     - 开源仓库之外的独立服务目录（除非该服务主动把数据/附件镜像写入上述 `my-space/` 可同步路径）。

---

## 二、每次改完代码必须输出的四段式汇报结构

交付回复末尾（或独立专节）**必须**按以下 4 块清晰写明，缺一不可：

### 1. 是否涉及开源工作台部分
- 明确给出结论：**「是（已改动开源仓库受追踪文件）」** 或 **「否（未改动开源工作台任何代码）」**。
- 若涉及开源部分：逐项说明改了哪些开源文件/目录、具体改了什么、是否已创建本地中文 commit（并说明**未执行 `git push`**，除非用户明确指令）。
- 若未涉及开源部分：写明基于 `git status` / `git diff` 核查，开源受追踪代码零修改。

### 2. 私人 / 专属插件改动了什么
- 明确列出本次在 `plugins/installed/<id>/`、`my-space/plugins/<id>/` 或独立私人服务目录中新增/修改了哪些文件与功能。
- 若本次纯属开源内核改造、未动任何私人插件，则明确写「本次未修改私人专属插件」。

### 3. 新模块 / 改动产生的数据存放位置
- 精确列出所有涉及的数据目录与文件名（包括结构化 JSON/MD、SQLite 数据库、附件文件、知识库文档、密钥/Token 等），区分「源数据位置」和「同步镜像位置（如有）」。

### 4. 飞书同步与开源隔离清单（表格输出）
用一张清晰表格汇总每一项代码/数据产出物：

| 模块 / 产出物 | 存放路径 | 是否会同步到飞书 | 是否会进入开源仓 / 发版包 | 备注 |
|---|---|---|---|---|
| 示例：核心代码或 Skill | `core/...` 或 `.agents/skills/...` | 否（代码不走飞书） | **是**（受 Git 追踪） | 发版或 push 时对外公开 |
| 示例：私人插件代码 | `plugins/installed/<id>/` 或外部目录 | 否（换机需同步代码） | **否**（`.gitignore` / 仓外隔离） | 绝不随开源仓或更新包分发 |
| 示例：业务数据与附件 | `my-space/data/<id>/*.json` 等 | **是 / 否**（写明具体链路与限制） | **否**（`my-space/` 已忽略） | 注明是否含敏感内容或大小限制 |

---

## 三、常见误区防呆提醒

- **不要混淆「改了插件」与「改了开源仓」**：`plugins/core-*`、`plugins/official-*`、`AGENTS.md`、`.agents/skills/`、`.codex/skills/` **都在开源仓内**，改动它们属于**涉及开源部分**，必须如实告知！而 `plugins/installed/*`、`my-space/*` 及仓外独立目录则不会进入开源仓。
- **不要混淆「写入工作台」与「飞书同步」**：放进 `my-space/data/<id>/subdir/foo.png` 或 `my-space/data/<id>/foo.sqlite` 的文件虽然在 `my-space/` 里，但会被 `core/sync/packager.ts` 跳过，**不会进入飞书**——汇报时必须按真实打包规则实话实说，绝不误报「已同步飞书」。
