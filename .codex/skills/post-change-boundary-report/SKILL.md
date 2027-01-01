---
name: post-change-boundary-report
description: 在 C-Zero LifeOS 工作台（czero-life-workbench）及配套私人插件完成任何代码改动、新增板块或模块开发后，强制执行的边界审计与极简大白话汇报规范。AI 必须在后台先用 git status / git check-ignore / 飞书打包规则实测核对，但输出给用户时必须极简、说人话、5 秒能看懂，清楚交代：有没有动开源部分、开源和私人插件各改了啥、新数据存在哪、会不会进飞书、会不会被带进开源仓。
---

# Post-Change Boundary & Sync Report（改完代码极简边界汇报规范）

每当 AI 在本工作区完成任何代码、插件或模块改动后，结束回合前**必须**做一次实测边界核查，并用**大白话极简格式**向用户汇报。

---

## 一、AI 后台必做的实测核查（不要把命令细节和源码路径堆给用户）

1. **查开源边界**：运行 `git status --short` / `git check-ignore`，区分：
   - **开源部分**（会进开源仓/发版包）：`core/`、`plugins/core-*`、`plugins/official-*`、`themes/`、`connectors/`、`docs/`、`scripts/`、`.agents/`、`.codex/`、`AGENTS.md`、`package.json` 等。
   - **私人部分**（不会进开源仓）：`plugins/installed/*`、`my-space/*`，以及开源仓库外面的独立文件夹。
2. **查飞书同步**（对照 `core/sync/packager.ts` 和 `core/sync/exclusions.ts`）：
   - **会自动进飞书**：`my-space/data/<插件id>/` 下的直接 `.json` / `.md` 文件、`my-space/assets/card-assets/` 图片、`my-space/plugins/`、`my-space/.vault/`（加密）、`my-space/kb/sources/`（开启知识库同步时）。
   - **不会进飞书（仅存本机）**：`plugins/installed/*`（插件代码本身）、仓库外的独立目录、`my-space/media/`、`my-space/.runtime/`、以及 `my-space/data/<id>/子文件夹/` 或 `.sqlite/.zip/.mp4` 等被排除文件。

---

## 二、给用户的输出要求（强制极简，禁止长篇大论！）

- **说人话，5 秒看懂**：严禁堆砌工程术语（不要扯 `packager.ts`、`czero-core-snapshot.json`、`.gitignore 第几行` 等内部细节）。
- **固定 5 行极简清单**（总字数控制在 **150–250 字以内**，除非改动非常庞大）：

```markdown
### 改动边界说明
- **有没有动开源工作台**：没有 / 有（一句大白话说清改了开源里的啥，已本地 commit、未 push）
- **私人插件改了啥**：一句话说清（没改就写「无」）
- **新数据存在哪**：一句话说清数据存放在哪个目录
- **会不会同步到飞书**：会 / 不会 / 部分会（说清哪些会进飞书、哪些只留本机）
- **会不会带进开源仓库**：绝对不会 / 仅 XX 通用部分会进开源（私人插件和个人数据 100% 隔离）
```
