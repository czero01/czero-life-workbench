---
name: post-change-boundary-report
description: 在 C-Zero LifeOS 工作台（czero-life-workbench）完成代码改动后，仅当本次改动会影响到开源仓库内容（修改或新增了会被 Git 追踪/进入开源仓或发版包的文件）时才触发的极简大白话提醒规范。如果只改了本地私人插件或个人空间（plugins/installed/*、my-space/* 或仓外独立目录）且完全不影响开源仓库，则静默跳过、不需要提醒用户。
---

# Post-Change Boundary & Sync Report（开源改动极简提醒规范）

每当 AI 在本工作区完成代码、插件或模块改动后，先在后台做一次静默边界检查；**只有当本次改动会影响到开源仓库内容时，才向用户输出极简提醒**。

---

## 一、触发规则（核心）

1. **必须提醒（输出本规范的极简说明）**：
   - 本次改动修改、新增或删除了任何**会影响开源仓库/发版包**的文件（如 `core/`、`plugins/core-*`、`plugins/official-*`、`themes/`、`connectors/`、`docs/`、`scripts/`、`.agents/`、`.codex/`、`AGENTS.md`、`package.json` 等 Git 追踪文件，或未被 `.gitignore` 忽略的新文件）。
2. **不要提醒（静默跳过）**：
   - 本次改动**仅限本地私人插件、独立私有会员插件仓或个人数据**（`plugins/installed/*`、`member-plugins/*`、`my-space/*` 或开源仓库外的独立目录），且后台实测确认开源仓库内容未受任何影响。
   - 满足该条件时，**直接省略「改动边界说明」，也不要专门加一句「未动开源」去打扰用户**（除非用户主动询问）。

---

## 二、AI 后台必做的静默核查（不要把命令细节和源码路径堆给用户）

1. **查开源边界**：运行 `git status --short` / `git check-ignore`，确认是否触碰了开源部分：
   - **开源部分**（会进开源仓/发版包）：`core/`、`plugins/core-*`、`plugins/official-*`、`themes/`、`connectors/`、`docs/`、`scripts/`、`.agents/`、`.codex/`、`AGENTS.md`、`package.json` 等未忽略路径。
   - **私人部分**（不会进开源仓）：`plugins/installed/*`、`member-plugins/*`（独立私有 Git 仓）、`my-space/*`，以及开源仓库外面的独立文件夹。
2. **仅当本次改动同时涉及新增数据存储或私人插件时，顺手查飞书同步**（对照 `core/sync/packager.ts` 和 `core/sync/exclusions.ts`）：
   - **会自动进飞书**：`my-space/data/<插件id>/` 下的直接 `.json` / `.md` 文件、`my-space/assets/card-assets/` 图片、`my-space/plugins/`、`my-space/.vault/`（加密）、`my-space/kb/sources/`（开启知识库同步时）。
   - **不会进飞书（仅存本机）**：`plugins/installed/*`（插件代码本身）、仓库外的独立目录、`my-space/media/`、`my-space/.runtime/`、以及 `my-space/data/<id>/子文件夹/` 或 `.sqlite/.zip/.mp4` 等被排除文件。

---

## 三、给用户的输出要求（仅在影响了开源仓库时输出，强制极简）

- **说人话，5 秒看懂**：严禁堆砌工程术语（不要扯 `packager.ts`、`czero-core-snapshot.json`、`.gitignore 第几行` 等内部细节），总字数控制在 **150–250 字以内**。
- **极简提醒模板**（如果本次没有同时改私人插件或新增数据存储，后 3 项直接省略）：

```markdown
### 改动边界说明
- **开源部分改了啥**：一句大白话说清改了开源仓库里的啥（已本地 commit、未 push）
- **会不会带进开源仓库**：明确说明哪些通用改动会进开源仓（确认无私人插件或个人数据混入）
- **私人插件改了啥**（仅同时改动了私人插件时填写）：一句话说清
- **新数据存在哪**（仅涉及新增数据存储时填写）：一句话说清数据存放在哪个目录
- **会不会同步到飞书**（仅涉及新增数据存储时填写）：会 / 不会 / 部分会（说清哪些会进飞书、哪些只留本机）
```
