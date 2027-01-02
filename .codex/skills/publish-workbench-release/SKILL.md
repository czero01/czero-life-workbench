---
name: publish-workbench-release
description: 发布 C-Zero LifeOS 工作台新版本或上架/更新官方插件时的标准双通道发布流水线。当用户要求「发布新版本到开源库」「正式发版」「推送新版本」「上架或更新官方插件/新板块」时必须使用本 Skill，确保 GitHub/Gitee 开源仓库与知识库后台（admin.c-zero.site / api.c-zero.site + 腾讯云 COS 签名更新包）同步更新并 100% 保障存量用户数据兼容。
---

# Publish Workbench & Official Plugin Release Skill（开源仓 + 知识库后台双通道发版规范）

当仓库主人明确指令**发布新版本到开源库、正式发版、上架或更新官方插件/新板块**时，必须严格执行本 Skill。

> **触发边界提醒**：日常普通开发或修 Bug 且用户**未明确要求发版**时，仅在本地创建中文 `git commit`，**严禁**擅自执行 `git push` 或向线上知识库后台发包。一旦用户要求发版，则**必须双通道同步完成**，绝不允许只推 Git 而漏掉知识库后台版本/插件分发！

---

## 一、双通道强制同步铁律（缺一不可）

每次正式发布（无论是**核心工作台更新**还是**官方插件更新**），必须同时覆盖两类用户群体：

1. **通道 1 · 开源代码仓库（`github` + `gitee` 双远端）**
   - 服务通过 `git clone` 使用与参与贡献的开发者用户；
   - 完成版本号递增、本地中文 Commit、带注释的 Git Tag（如 `v2.1.0`），并同步推送至 `github`（GitHub）与 `gitee`（Gitee 国内镜像）。
2. **通道 2 · 知识库后台版本与插件分发中心（`admin.c-zero.site` + 腾讯云 COS + `api.c-zero.site`）**
   - 服务直接下载压缩包免装 Git 的零基础用户，以及所有已安装工作台的存量用户（桌面顶栏更新通知、一键 5 秒热更、插件管理内的「官方云端插件库」）；
   - 通过本机 CLI（`npm run release:publish` 或 `npm run release:plugin`）使用本机 Ed25519 私钥签名打包 `.tar.gz`，直传知识库管理后台与腾讯云私有 COS（`site/workbench/*`），并实测校验公开接口 `https://api.c-zero.site/workbench/v1/check` 已返回新版本或新插件。

---

## 二、发版类型判定矩阵

动手前先确认本次变更属于哪一类：

| 发版场景 | 判定依据 | 需要执行的动作 |
|---|---|---|
| **场景 A · 核心工作台主版本更新** | 修改了 `core/`、`themes/`、`connectors/`、`scripts/`、启动脚本，或新增/修改了随主包内置的 `plugins/core-*`、`plugins/official-*` | 1. 递增根目录 `package.json` 的 `version`（`2.x.y`）<br>2. 全量测试 + `npm run build`<br>3. 推送 `github` + `gitee` 代码与 `vX.Y.Z` Tag<br>4. 运行 `npm run release:publish` 同步至知识库后台 `releases` |
| **场景 B · 独立官方云端插件上架 / 更新** | 新增或更新独立分发的官方扩展插件（无需用户升级工作台主程序，即可在「插件管理 → 官方云端插件库」一键安装到 `plugins/installed/<id>/`） | 1. 确认插件 `plugin.json` 的 `id` 以 `official-` 开头，递增插件 `version`，准确填写 `minWorkbenchVersion`<br>2. 若插件源码在开源仓内，提交并推送 `github` + `gitee`<br>3. 运行 `npm run release:plugin` 同步至知识库后台 `plugins` |
| **场景 C · 主工作台 + 云端官方插件联合发布** | 既升级了工作台内核，又同步上架/更新了依赖或配套的云端官方插件 | 先完整执行 **场景 A**（主版本上架），再执行 **场景 B**（云端插件上架），最后统一核验线上 `/workbench/v1/check` |

---

## 三、发版前必查的 7 条数据兼容与安全红线（Pre-Release Gate）

每次发版打包前，必须逐条核对以下 7 项，任何一项不满足不得发版：

1. **Ed25519 本机签名密钥对一致性（严禁重置线上公钥对应的私钥！）**
   - 私钥固定存放在维护者本机 `~/.czero/release-signing-key.pem`（权限 `0600`），**严禁**进入 Git、严禁打进 `.tar.gz`、严禁放到云服务器。
   - **关键警告**：存量用户客户端依靠内置在 `core/updater/crypto.ts` 中的 `DEFAULT_OFFICIAL_RELEASE_PUBLIC_KEY_PEM` 验签。**一旦对外发布后，绝对禁止使用 `release:keygen -- --force` 重新生成并覆盖私钥**，否则所有旧版客户端将因 Ed25519 验签失败而拒绝更新！发版前可运行 `npm run release:keygen`（不带 `--force`）确认本机私钥存在且输出公钥与 `core/updater/crypto.ts` 完全一致。
2. **个人空间与敏感文件零混入**
   - 检查 `git status` 与目录树，确保 `my-space/`、`.secrets/`、`.vault/`、`plugins/installed/`、`themes/installed/`、`connectors/installed/`、`.env*`、`*.pem` 绝未被纳入 Git 暂存区或官方资产目录。
3. **官方插件专属前缀隔离（`core-*` / `official-*`）**
   - 所有新增官方内置板块或云端官方插件，`id` **必须**以 `core-`（核心底座）或 `official-`（官方扩展）开头，严禁使用无前缀普通名称（如 `finance`、`reading`），从根源杜绝与老用户 `my-space/plugins/<id>` 自建板块及 `my-space/data/<id>/` 数据目录撞车。
4. **已有插件卡片 ID 与数据文件名零破坏**
   - 更新任何已有插件（内置或云端）时，**严禁删除或重命名既有卡片的 `card.id`、`card.dataFile`，也严禁改变既有卡片的 `card.mold` 模具类型**，保证老用户 `my-space/data/<plugin-id>/<dataFile>` 下的真实记录 100% 原位继承；新增功能只做新卡片追加或可选配置扩展。
5. **Schema 只做可选增量扩展与 `2.x` 双向兼容**
   - `ProfileSchema`、`LayoutSchema`、`PluginManifestSchema`、`PluginStatesFileSchema` 新增字段必须为 `.optional()` 或带 `.default(...)`，保持 `.passthrough()` 开启（确保飞书云同步多设备新旧版本共存时不报错、不丢字段）；若有字段结构演进，必须在 Zod `preprocess` 与 `core/migrator/migrate.ts` 中提供无损自动迁移并补齐测试。
6. **MCP 外部挂载路径与 11 工具契约稳定**
   - `npm run build` 后必须产出 `dist/server/core/mcp-server/index.js`（由打包器强制校验），且 11 个标准 MCP 工具名称、4 个原生 Prompt 名称与已有参数保持向后兼容，避免用户外部挂载的 Antigravity / Claude Code / Codex / Cursor MCP 失效。
7. **老用户桌面零打扰与旧版永久可用**
   - 新增非核心官方板块对老用户默认不自动开启（通过更新横幅「一键开启」或「插件管理」按需启用）；非底层刚需不抬高 `minNodeVersion`（默认 `22.5.0`）；独立云端插件若未依赖新内核 API，其 `minWorkbenchVersion` 应保持 `"0.1.0"`，让未更新主程序的老用户也能直接安装使用。
8. **仅发布正式版本号（本地自动 `-dev` 与线上正式版严格分离）**
   - 本地开发仓库只要存在领先于已发布 Tag（如 `v0.1.2`）的未发布提交或源码改动，界面会自动动态展示 **`v<下一版本>-dev`**（如 `v0.1.3-dev`），提醒本机内容尚未同步线上；而终端用户下载包或停留在正式版 Tag 上时永远只看到干净的正式号（无 `-dev`）。
   - **正式发版前**必须把 `package.json` 设为无 `-dev` 的正式版本号（如 `0.1.3`），完成构建、提交并打上 `v0.1.3` Tag；打完 Tag 且工作区干净后，本地界面会**自动去掉 `-dev` 显示为 `v0.1.3`**。严禁向 GitHub / Gitee 推送 `-dev` Tag 或向知识库后台上传 `-dev` 更新包（`scripts/release-publish.ts` 已内置硬拦截）。

---

## 四、标准 6 步发版执行流水线

### Step 1：检查发版凭证与知识库后台连通性

1. 验证本机私钥与线上公开检查接口：
   ```bash
   ls -l ~/.czero/release-signing-key.pem
   curl -fsS --max-time 8 https://api.c-zero.site/workbench/v1/check
   ```
   - 若 `https://api.c-zero.site/workbench/v1/check` 返回 `404` 或连接异常，说明知识库项目（`/Users/xu/code/free-knowledge-base`）的新版服务端尚未部署或尚未执行 `prisma db push`——**先明确告知并协助完成知识库服务端部署与数据库表同步，再继续发版**。
2. 检查发版 Bearer Token 环境变量 `WORKBENCH_RELEASE_API_TOKEN`（至少 32 位，对应 `admin.c-zero.site` 服务端环境变量 `WORKBENCH_RELEASE_API_TOKEN`）：
   - 先检查当前环境是否已注入（如 `[ -n "${WORKBENCH_RELEASE_API_TOKEN:-}" ]`）或知识库项目本机部署环境配置中是否已定义（仅本机读取用于 CLI 请求头，**严禁打印明文到终端日志、严禁写入任何代码或文档文件**）；若本机尚未配置，向用户一次性确认后再执行远端上传。

### Step 2：递增版本号并提炼用户可读的中文更新说明

1. 查看距离上一个版本 Tag 的变更记录：
   ```bash
   git describe --tags --abbrev=0 2>/dev/null || git log -n 10 --oneline
   ```
2. 按 SemVer 规范更新版本号：
   - **主程序发版**：编辑 `package.json` 中的 `"version"`，确保为**无 `-dev` 等预发布后缀的正式版本号 `x.y.z`**（若当前本地为 `0.1.3-dev`，直接去掉 `-dev` 变为 `0.1.3`；若仍为上一个正式版则按补丁/次版本递增）。
   - **云端官方插件发版**：编辑对应插件目录 `plugin.json` 中的 `"version"` 与 `"minWorkbenchVersion"`。
3. 用平实易懂的中文提炼 2~5 条更新亮点（面向零基础终端用户说明“新增了什么板块/修复了什么体验”，并注明“自动备份 `my-space/`，个人数据 100% 无损保留”）。

### Step 3：运行全量强门禁质检与生产构建（必跑）

**注意**：预编译更新包直接把 `dist/` 分发给免编译终端用户，因此**必须在修改好 `package.json` 版本号之后完整跑通质检与生产构建**！

```bash
npm run typecheck && npm test && npm run build
```

- 必须确认 `tsc` 零报错、Vitest 全绿、`dist/server/core/server/index.js`、`dist/server/core/mcp-server/index.js` 与 `dist/web/index.html` 均已重新生成。

### Step 4：提交本地版本 Commit、打 Git Tag 并推送 GitHub + Gitee 双远端

1. 仅暂存本次发版涉及的文件（严禁 `git add -A` 误带无关未提交文件或私密目录），用 `git diff --cached --stat` 二次确认无 `my-space/`、`.secrets/`、`*/installed/`：
   ```bash
   git status -s
   git commit -m "发布 v<版本号>：<简明中文更新主题>"
   git tag -a "v<版本号>" -m "C-Zero LifeOS v<版本号>"
   ```
2. 同步推送到 `github` 与 `gitee` 双开源远端（若配置了合并 `origin` pushurl 也可逐个显式推送以确保两边都成功）：
   ```bash
   git push github main "v<版本号>"
   git push gitee main "v<版本号>"
   ```
   *(若仅发布独立仓库外的云端插件且主仓无代码改动，可跳过打主仓版本 Tag。)*

### Step 5：签名打包并同步更新至知识库后台（COS + `admin.c-zero.site`）

- **A. 发布核心工作台主版本**：
  ```bash
  npm run release:publish -- \
    --version "<版本号>" \
    --title "C-Zero LifeOS v<版本号> · <一句话亮点>" \
    --notes "<多行中文更新说明>" \
    --api-url "https://admin.c-zero.site/api/admin/workbench/releases" \
    --token "$WORKBENCH_RELEASE_API_TOKEN"
  ```
- **B. 上架或更新官方云端插件**：
  ```bash
  npm run release:plugin -- \
    --dir "<官方插件目录路径>" \
    --changelog "<中文插件更新说明>" \
    --api-url "https://admin.c-zero.site/api/admin/workbench/plugins" \
    --token "$WORKBENCH_RELEASE_API_TOKEN"
  ```
- **C. （可选）推送远程轻量公告横幅**（当新上架了重磅云端插件或希望未更新主程序的老版本用户也在桌面顶栏收到推荐通知时，按用户意愿调用）：
  ```bash
  curl -fsS -X PUT "https://admin.c-zero.site/api/admin/workbench/announcement" \
    -H "Authorization: Bearer $WORKBENCH_RELEASE_API_TOKEN" \
    -H "Content-Type: application/json" \
    -d '{
      "enabled": true,
      "bumpId": true,
      "level": "recommend",
      "title": "<通知标题>",
      "body": "<通知正文>"
    }'
  ```

### Step 6：线上分发接口闭环实测验证与交付汇报

上传完成后，**必须用实际请求验证线上公开接口已生效**，绝不凭空假设：

```bash
# 1. 验证公开检查接口返回的 latestRelease.version / officialPlugins 与本次发版完全一致
curl -fsS https://api.c-zero.site/workbench/v1/check | node -e '
  let s = "";
  process.stdin.on("data", c => s += c);
  process.stdin.on("end", () => {
    const j = JSON.parse(s);
    console.log({
      ok: j.ok,
      latestVersion: j.latestRelease?.version,
      latestSha256: j.latestRelease?.sha256,
      officialPlugins: (j.officialPlugins || []).map(p => `${p.id}@${p.version}`),
      announcement: j.announcement?.title || null
    });
  });
'

# 2. 验证下载签名接口能正常签发腾讯云 COS 临时 HTTPS 下载直链（HTTP 200）
curl -fsS "https://api.c-zero.site/workbench/v1/download?kind=release&version=<版本号>" | node -e '
  let s = "";
  process.stdin.on("data", c => s += c);
  process.stdin.on("end", () => {
    const j = JSON.parse(s);
    console.log({ ok: j.ok, version: j.version, fileSize: j.fileSize, hasSignedUrl: Boolean(j.downloadUrl) });
  });
'
```

最后向用户清晰汇报：
1. **开源仓状态**：Commit SHA、Git Tag（`vX.Y.Z`）、`github` 与 `gitee` 推送结果；
2. **知识库后台分发状态**：主版本 / 官方插件上架版本号、包体积、SHA-256 哈希、`api.c-zero.site/workbench/v1/check` 与 COS 下载签名实测验证结果；
3. **后台查看入口**：提醒可随时在 `https://admin.c-zero.site/?section=workbench` 查看实时升级人数、版本覆盖率、活跃趋势或在线微调更新说明（若发现紧急问题也可在后台一键「紧急下架撤回」）。
