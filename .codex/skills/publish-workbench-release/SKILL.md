---
name: publish-workbench-release
description: 发布 C-Zero LifeOS 工作台新版本或上架/更新官方插件时的标准三通道发布流水线。当用户要求「发布新版本到开源库」「正式发版」「推送新版本」「打包多平台安装包上传 COS」「上架或更新官方插件/新板块」时必须使用本 Skill，确保开源代码（GitHub/Gitee + GitHub Release）、国内腾讯云 COS 内核热更新包与 macOS（M 芯片 / Intel）/ Windows 全平台桌面安装包同步发布上线，供官网 https://c-zero.site/workbench 免登录一键高速下载，并 100% 保障存量用户数据兼容。
---

# Publish Workbench & Official Plugin Release Skill（开源仓 + COS 内核热更 + 多平台桌面包三通道发版规范）

当仓库主人明确指令**发布新版本到开源库、正式发版、推送新版本、更新官网多平台客户端安装包、或上架/更新官方插件**时，必须严格执行本 Skill。

> **触发边界提醒**：日常普通开发或修 Bug 且用户**未明确要求发版**时，仅在本地创建中文 `git commit`，**严禁**擅自执行 `git push` 或向线上知识库后台 / COS 发包。一旦用户要求发版，则**必须按对应场景多通道同步完成**，绝不允许只推代码而漏掉国内 COS 桌面安装包或热更新包！

---

## 一、三通道强制同步铁律（默认全量发版缺一不可）

每次正式发布工作台主版本，默认同时打通三类分发通道，覆盖开发者、官网零基础新用户与存量已装用户：

1. **通道 1 · 开源代码仓库与 GitHub Release（`github` + `gitee` 双远端）**
   - 推送正式源码、带注释的内核版本 Tag（`v<kernelVersion>`）及桌面发版 Tag（`desktop-v<shellVersion>`）至 `github`（GitHub）与 `gitee`（Gitee 国内镜像）；
   - 三平台构建完成后自动公开 GitHub Release（附带 macOS ARM / macOS Intel / Windows 64 位安装资产）。
2. **通道 2 · 国内腾讯云 COS 业务内核热更新（`admin.c-zero.site/api/admin/workbench/releases`）**
   - 服务所有存量桌面端及命令行版用户（顶栏更新通知、5 秒无感热切，无需重装客户端）；
   - 通过本机 CLI（`npm run release:publish -- --desktop-slim ...`）用本机 Ed25519 私钥签名打包精简零依赖内核（~9 MB），直传知识库后台与腾讯云私有 COS（`site/workbench/releases/<version>/`）。
3. **通道 3 · 国内腾讯云 COS 全平台桌面安装包分发（`admin.c-zero.site/api/admin/workbench/desktop-releases`）**
   - 服务访问官网 `https://c-zero.site/workbench` 的零基础用户，提供免登录国内高速直下与 Tauri 自动整包更新；
   - 固定产出并上传 **3 个平台安装包**至腾讯云私有 COS（`site/workbench/desktop/<shellVersion>/<targetSlug>/`）：
     - `darwin-aarch64`：macOS Apple Silicon（M 系列芯片，`.dmg` + `.app.tar.gz` + `.sig`）
     - `darwin-x86_64`：macOS Intel 芯片（`.dmg` + `.app.tar.gz` + `.sig`）
     - `windows-x86_64`：Windows 64 位（`-setup.exe` + `-setup.exe.sig`）
   - **主路径（全自动三端并行）**：推送 `desktop-v<shellVersion>` Tag 触发 `.github/workflows/desktop-release.yml` 在真实 `macos-14` / `macos-15-intel` / `windows-latest` 环境并行打包、签名、直传 COS 并在三端全过后自动公开 GitHub Release + 核验线上 `/workbench/v1/desktop/latest`；
   - **补传兜底路径（本机 CLI）**：如需单独补传或调试本机构建的安装包，使用 `npm run release:desktop`。

---

## 二、发版类型判定矩阵

动手前先确认本次变更属于哪一类（用户说「发布新版本」「正式发版」且未明确排除桌面包时，**默认选场景 A**）：

| 发版场景 | 判定依据 | 需要执行的动作 |
|---|---|---|
| **场景 A（默认）· 全平台正式发版** | 日常正式发版，需要同时更新 GitHub/Gitee 开源代码、COS 业务内核热更新包以及官网 macOS（M/Intel）+ Windows 三平台客户端安装包 | 1. 递增 `package.json`（`v<kernelVersion>`）并同步确认/递增 `desktop/src-tauri/tauri.conf.json`（`desktop-v<shellVersion>`）<br>2. 全量测试 + `npm run build` + `npm run build:desktop-kernel`<br>3. 推送 `github` + `gitee` 代码、`v<kernelVersion>` 与 `desktop-v<shellVersion>` Tag<br>4. 运行 `npm run release:publish -- --desktop-slim` 上传内核热更包至 COS<br>5. 盯守 GitHub Actions 三平台并行构建上传至 COS 并公开 GitHub Release<br>6. 实测校验 `/workbench/v1/check`、`/workbench/v1/desktop/latest` 与三平台 `/desktop/download` |
| **场景 B（快捷）· 仅业务内核热更新 + 开源代码推送** | 用户**明确要求**「仅发内核热更、不重新打包桌面客户端」（例如纯前端/后端小修复，老客户端 5 秒热更即可覆盖，无需等 10 分钟三端 CI） | 1. 递增 `package.json` 版本号<br>2. 全量测试 + `npm run build` + `npm run build:desktop-kernel`<br>3. 推送 `github` + `gitee` 代码与 `v<kernelVersion>` Tag（不推 `desktop-v*`）<br>4. 运行 `npm run release:publish -- --desktop-slim` 上传内核热更包至 COS<br>5. 实测校验 `/workbench/v1/check` |
| **场景 C · 独立官方云端插件上架 / 更新** | 新增或更新独立分发的官方扩展插件（`official-*`，无需升级主程序） | 1. 确认插件 `id` 以 `official-` 开头，递增 `version` 并填准 `minWorkbenchVersion`<br>2. 若源码在开源仓内，提交并推送 `github` + `gitee`<br>3. 运行 `npm run release:plugin` 上传至 COS 并核验 `/workbench/v1/check` |
| **场景 D · 全平台主版本 + 云端官方插件联合发布** | 既发工作台主版本/全平台桌面安装包，又同步上架/更新官方云端插件 | 先完整执行 **场景 A**，再执行 **场景 C**，最后统一核验线上接口 |

---

## 三、发版前必查的 9 条数据兼容与安全红线（Pre-Release Gate）

每次发版打包前，必须逐条核对以下 9 项，任何一项不满足不得发版：

1. **Ed25519 本机签名密钥对一致性（严禁重置线上公钥对应的私钥！）**
   - 私钥固定存放在维护者本机 `~/.czero/release-signing-key.pem`（权限 `0600`），**严禁**进入 Git、严禁打进 `.tar.gz`、严禁放到云服务器。
   - 存量客户端依靠 `core/updater/crypto.ts` 中的 `DEFAULT_OFFICIAL_RELEASE_PUBLIC_KEY_PEM` 验签。**绝对禁止使用 `release:keygen -- --force` 覆盖已有私钥**。发版前可运行 `npm run release:keygen`（不带 `--force`）确认私钥存在且公钥一致。
2. **个人空间与敏感文件零混入**
   - 检查 `git status` 与目录树，确保 `my-space/`、`.secrets/`、`.vault/`、`member-plugins/`、`plugins/installed/`、`themes/installed/`、`connectors/installed/`、`.env*`、`*.pem`、`*.key` 绝未被纳入 Git 暂存区或发布包。
3. **官方插件专属前缀隔离（`core-*` / `official-*`）**
   - 所有新增官方内置板块或云端官方插件，`id` **必须**以 `core-` 或 `official-` 开头，严禁使用无前缀普通名称撞车老用户自建板块。
4. **已有插件卡片 ID 与数据文件名零破坏**
   - 严禁删除或重命名既有卡片的 `card.id`、`card.dataFile`，严禁改变既有卡片的 `card.mold`，保证老用户 `my-space/data/<plugin-id>/<dataFile>` 100% 原位继承。
5. **Schema 只做可选增量扩展与 `2.x` 双向兼容**
   - `ProfileSchema`、`LayoutSchema`、`PluginManifestSchema`、`PluginStatesFileSchema` 新增字段必须为 `.optional()` 或带 `.default(...)`，保持 `.passthrough()` 开启。
6. **MCP 外部挂载路径与 11 工具契约稳定**
   - `npm run build` 后必须产出 `dist/server/core/mcp-server/index.js`，且 11 个标准 MCP 工具与 4 个原生 Prompt 保持向后兼容。
7. **老用户桌面零打扰与旧版永久可用**
   - 非核心新板块对老用户默认不自动开启；非底层刚需不抬高 `minNodeVersion`（默认 `22.5.0`）或 `minShellVersion`。
8. **仅发布正式版本号（严禁推送 `-dev`）**
   - 正式发版前必须把 `package.json`（及场景 A 的 `desktop/src-tauri/tauri.conf.json`）设为无 `-dev` 的正式 SemVer（如 `0.1.3` / `1.0.0`）。`scripts/release-publish.ts` 与 `.github/workflows/desktop-release.yml` 均已内置硬拦截。
9. **GitHub Actions Secrets 与三端签名门禁（场景 A / D 必查）**
   - 执行 `gh secret list -R CZero0-1/czero-life-workbench` 核查：
     - **必填（缺少则 CI 上传 COS 会直接报错中断）**：`WORKBENCH_RELEASE_API_TOKEN`（与知识库后台 `admin.c-zero.site` 一致的发版 Bearer Token）
     - **强烈推荐（启用 Tauri 整包自动更新签名）**：`TAURI_SIGNING_PRIVATE_KEY`（对应本机 `~/.czero/tauri-updater.key`）、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（如设置密码）、`TAURI_UPDATER_PUBKEY`（对应本机 `~/.czero/tauri-updater.key.pub`）；若暂未配置，CI 会打印警告并跳过 Tauri 更新签名档，但仍会产出三端直装安装包上传 COS。
     - **可选（macOS 苹果开发者公证）**：`APPLE_CERTIFICATE`、`APPLE_CERTIFICATE_PASSWORD`、`APPLE_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_PASSWORD`、`APPLE_TEAM_ID`；若暂未配置，CI 自动降级为 ad-hoc 签名（`"-"`），保证 macOS 双架构 `.dmg` 正常出包。
   - **若缺失必填 Secret**：立即暂停推送 `desktop-v*` Tag，引导维护者在终端执行 `gh secret set` 配齐后再继续（严禁在对话或日志打印明文密钥）。

---

## 四、标准 7 步发版执行流水线

### Step 1：检查凭证、线上接口与 GitHub Actions Secrets

```bash
# 1. 验证本机签名私钥存在（不打印内容）
ls -l ~/.czero/release-signing-key.pem ~/.czero/tauri-updater.key

# 2. 验证知识库公开接口连通性（热更新清单 + 多平台桌面安装包清单）
curl -fsS --max-time 8 https://api.c-zero.site/workbench/v1/check | head -c 200; echo ""
curl -fsS --max-time 8 https://api.c-zero.site/workbench/v1/desktop/latest | head -c 200; echo ""

# 3. 场景 A/D：核查 GitHub CLI 登录态与仓库 Secrets（仅列名称）
gh auth status
gh secret list -R CZero0-1/czero-life-workbench
```

- 若 `https://api.c-zero.site/workbench/v1/desktop/latest` 返回 `404`，说明知识库服务端（`/Users/xu/code/free-knowledge-base`）新版后端尚未部署或未执行 `prisma db push`——**先告知并协助部署知识库后端，再继续发版**。
- 若本机环境变量 `WORKBENCH_RELEASE_API_TOKEN` 未注入，检查后向维护者确认（严禁在终端打印或写入代码文件）。
- 若场景 A/D 发现 GitHub 仓库缺少 `WORKBENCH_RELEASE_API_TOKEN`（或 `TAURI_SIGNING_PRIVATE_KEY`），先引导维护者使用下述命令一次性配置：
  ```bash
  # 在本机终端执行（stdin 管道写入，不留命令行历史明文）
  printf '%s' "$WORKBENCH_RELEASE_API_TOKEN" | gh secret set WORKBENCH_RELEASE_API_TOKEN -R CZero0-1/czero-life-workbench
  gh secret set TAURI_SIGNING_PRIVATE_KEY -R CZero0-1/czero-life-workbench < ~/.czero/tauri-updater.key
  gh secret set TAURI_UPDATER_PUBKEY -R CZero0-1/czero-life-workbench < ~/.czero/tauri-updater.key.pub
  ```

### Step 2：递增版本号并提炼用户可读的中文更新说明

1. 查看距离上一个 Tag 的变更记录：
   ```bash
   git describe --tags --abbrev=0 2>/dev/null || git log -n 10 --oneline
   git tag -l 'desktop-v*' --sort=-v:refname | head -n 5
   ```
2. 更新正式版本号（无 `-dev` 后缀）：
   - **业务内核版本号**：更新根目录 `package.json` 的 `"version"`（如 `0.1.3`）。
   - **桌面客户端壳版本号（场景 A / D）**：确认或递增 `desktop/src-tauri/tauri.conf.json` 的 `"version"`（如首次发版保持 `1.0.0`，后续整包发版递增为 `1.0.1`、`1.1.0` 等，确保大于线上 `latestShellVersion` 才能触发客户端整包更新与官网新版展示）。
   - **云端官方插件版本号（场景 C / D）**：更新对应 `plugin.json` 的 `"version"` 与 `"minWorkbenchVersion"`。
3. 用平实易懂的中文提炼 2~5 条更新亮点，面向零基础用户说明新增能力/修复体验，并注明「自动备份 `my-space/`，个人数据 100% 无损保留」。

### Step 3：运行全量强门禁质检与生产构建（必跑）

```bash
npm run typecheck && npm test && npm run build && npm run build:desktop-kernel
```

- 必须确认 `tsc` 零报错、Vitest 全绿、`dist/server/core/server/index.js`、`dist/server/core/mcp-server/index.js`、`dist/web/index.html` 与 `dist/desktop-artifacts/seed-kernel.tar.gz` 均已重新生成。

### Step 4：提交本地版本 Commit、打 Tag 并推送 GitHub + Gitee 双远端

1. 仅暂存本次发版涉及的已追踪改动文件（严禁 `git add -A` 误带无关未提交文件或私密目录），用 `git diff --cached --stat` 二次确认无 `my-space/`、`.secrets/`、`member-plugins/`、`*/installed/`：
   ```bash
   git status -s
   git commit -m "发布 v<内核版本号>：<简明中文更新主题>"
   git tag -a "v<内核版本号>" -m "C-Zero LifeOS v<内核版本号>"
   ```
2. **场景 A / D 同步打桌面发版 Tag**（触发 GitHub Actions 三平台打包 + COS 上传 + Release 公开）：
   ```bash
   git tag -a "desktop-v<桌面壳版本号>" -m "C-Zero LifeOS Desktop v<桌面壳版本号>"
   ```
3. 同步推送代码与 Tag 到 `github` 与 `gitee` 双远端：
   ```bash
   # 场景 A / D（全平台发版）
   git push github main "v<内核版本号>" "desktop-v<桌面壳版本号>"
   git push gitee main "v<内核版本号>" "desktop-v<桌面壳版本号>"

   # 场景 B（仅内核热更）
   # git push github main "v<内核版本号>"
   # git push gitee main "v<内核版本号>"
   ```

### Step 5：本机签名并同步精简内核热更包至国内 COS

- **A. 发布核心工作台精简内核热更包**（老客户端 5 秒热更，约 9 MB）：
  ```bash
  npm run release:publish -- \
    --desktop-slim \
    --version "<内核版本号>" \
    --title "C-Zero LifeOS v<内核版本号> · <一句话亮点>" \
    --notes "<多行中文更新说明>" \
    --api-url "https://admin.c-zero.site/api/admin/workbench/releases" \
    --token "$WORKBENCH_RELEASE_API_TOKEN"
  ```
  *(若本次内核依赖新的桌面壳能力，可额外传入 `--min-shell "<桌面壳版本号>"`。)*
- **B. 上架或更新官方云端插件（场景 C / D）**：
  ```bash
  npm run release:plugin -- \
    --dir "<官方插件目录路径>" \
    --changelog "<中文插件更新说明>" \
    --api-url "https://admin.c-zero.site/api/admin/workbench/plugins" \
    --token "$WORKBENCH_RELEASE_API_TOKEN"
  ```

### Step 6：盯守全平台（macOS M / Intel + Windows）云端打包与 COS 直传（场景 A / D）

1. 推送 `desktop-v<桌面壳版本号>` Tag 后，立即查看并跟踪 GitHub Actions 工作流（`.github/workflows/desktop-release.yml`）直到 **3 个平台构建任务 + `finalize-release` 全部变绿**：
   ```bash
   gh run list -R CZero0-1/czero-life-workbench --workflow desktop-release.yml --limit 5
   gh run watch <run-id> -R CZero0-1/czero-life-workbench --exit-status
   ```
   - 如需带自定义中文更新说明手动重跑某次全平台构建，可执行：
     ```bash
     gh workflow run desktop-release.yml -R CZero0-1/czero-life-workbench \
       -f shell_version="<桌面壳版本号>" \
       -f release_notes="<中文更新说明>" \
       -f publish_to_admin=true \
       -f publish_github_release=true
     ```
2. **单平台本机补传兜底（仅当个别平台需本机重传或调试时使用）**：
   ```bash
   # 例：将本机打好的 macOS Apple Silicon 安装包及更新档直传 COS
   npm run release:desktop -- \
     --version "<桌面壳版本号>" \
     --target darwin-aarch64 \
     --notes "<中文更新说明>" \
     --api-url "https://admin.c-zero.site/api/admin/workbench/desktop-releases" \
     --token "$WORKBENCH_RELEASE_API_TOKEN"
   ```
   *(支持自动扫描 `desktop/src-tauri/target/<rustTarget>/release/bundle`，也可用 `--installer` / `--updater` / `--sig` 显式指定文件。)*

### Step 7：三通道线上闭环实测验证与交付汇报

所有上传完成后，**必须用真实线上请求验证三通道均已生效**，绝不凭空假设：

```bash
# 1. 验证内核热更新与官方插件清单
curl -fsS https://api.c-zero.site/workbench/v1/check | node -e '
  let s = "";
  process.stdin.on("data", (c) => (s += c));
  process.stdin.on("end", () => {
    const j = JSON.parse(s);
    console.log({
      ok: j.ok,
      latestKernelVersion: j.latestRelease?.version,
      latestKernelSha256: j.latestRelease?.sha256,
      officialPlugins: (j.officialPlugins || []).map((p) => `${p.id}@${p.version}`)
    });
  });
'

# 2. 场景 A/D：验证官网多平台桌面安装包清单（macOS M / Intel + Windows 均须 available: true）
curl -fsS https://api.c-zero.site/workbench/v1/desktop/latest | node -e '
  let s = "";
  process.stdin.on("data", (c) => (s += c));
  process.stdin.on("end", () => {
    const j = JSON.parse(s);
    console.log({
      ok: j.ok,
      latestShellVersion: j.latestShellVersion,
      platforms: (j.platforms || []).map((p) => ({
        target: p.targetSlug,
        available: p.available,
        version: p.shellVersion,
        sizeMB: p.fileSize ? Number((p.fileSize / 1024 / 1024).toFixed(1)) : 0
      }))
    });
  });
'

# 3. 场景 A/D：逐平台验证国内 COS 临时下载直链签发（HTTP 200）
for target in darwin-aarch64 darwin-x86_64 windows-x86_64; do
  curl -fsS "https://api.c-zero.site/workbench/v1/desktop/download?target=${target}&format=json" | node -e '
    let s = "";
    process.stdin.on("data", (c) => (s += c));
    process.stdin.on("end", () => {
      const j = JSON.parse(s);
      console.log({ target: j.targetSlug, ok: j.ok, version: j.shellVersion, fileName: j.fileName, hasSignedUrl: Boolean(j.downloadUrl) });
    });
  '
done

# 4. 场景 A/D：验证 GitHub Release 已公开
gh release view "desktop-v<桌面壳版本号>" -R CZero0-1/czero-life-workbench --json tagName,isDraft,url,assets --jq '{tagName, isDraft, url, assetCount: (.assets | length)}'
```

最后向用户清晰汇报：
1. **开源仓与 GitHub Release 状态**：Commit SHA、Tag（`v<内核版>` / `desktop-v<桌面版>`）、`github` 与 `gitee` 推送结果、GitHub Release 公开链接；
2. **国内 COS 内核热更状态**：版本号、精简包体积、SHA-256、`/workbench/v1/check` 实测结果；
3. **官网多平台桌面安装包状态**：`darwin-aarch64` / `darwin-x86_64` / `windows-x86_64` 三平台版本号、体积、SHA-256、`api.c-zero.site/workbench/v1/desktop/latest` 与 COS 下载直链实测结果；
4. **官网与后台入口**：提醒用户已可直接前往 `https://c-zero.site/workbench` 一键高速下载三端客户端，维护者可在 `https://admin.c-zero.site/?section=workbench` 查看下载量、实时升级覆盖率或随时紧急下架。
