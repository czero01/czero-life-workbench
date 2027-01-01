# C-Zero LifeOS 自动更新、插件兼容演进与零隐私统计规范 (`Update & Compatibility Spec v1.0`)

本文档定义了 `czero-life-workbench` 面向所有终端用户的**无损热更新机制、后期插件与板块增量扩展的数据兼容性铁律、Ed25519 本机签名安全模型**以及与知识库服务端（`api.c-zero.site` / `admin.c-zero.site`）联动的**零隐私匿名活跃统计协议**。

---

## 1. 四大核心保障原则

1. **旧版本永久可用（零强制锁死、离线零阻塞）**
   - 更新检查采用后台异步非阻塞请求（4.5 秒超时，失败完全静默）。即使更新服务器维护、用户断网，或用户选择长期停留在旧版本，本地所有看板、知识库检索、连接器同步与 MCP 工具均 **100% 正常运作**。
   - 当新版本要求更高的 Node.js 版本（`minNodeVersion`）或新插件要求更高的工作台版本（`minWorkbenchVersion`）时，客户端在下载前自动识别并给出温和提示，绝不将旧环境更新至不可运行状态。
2. **个人数据与自建板块 100% 物理隔离与跨版本无损兼容**
   - 更新包严格只包含内核与官方内置资产（`core/`、`dist/`、`plugins/`、`themes/`、`connectors/`、`scripts/`、`package.json` 等），物理跳过 `my-space/`、`plugins/installed/`、`themes/installed/`、`connectors/installed/` 与 `.git/`。
   - **官方命名空间前缀隔离**：官方内置与官方云端目录插件独占 `core-*` 与 `official-*` 前缀；用户或 AI 自建板块禁止使用上述前缀，且加载器对历史非前缀的用户自建板块（`my-space/plugins/<id>`）实行优先保护，彻底杜绝后续官方新增插件与用户已有数据目录撞车。
   - **老用户桌面零打扰**：随版本新增的非核心官方内置板块对已初始化的老用户默认保持关闭（不自动强塞进首页或侧栏），仅在更新成功横幅和「插件管理」中展示 **「新增官方板块 · 一键开启」**。
   - **`2.x` 跨版本字段透传与插件契约冻结**：`ProfileSchema`、`LayoutSchema`、`PluginManifestSchema`（含宽容前向解析的 `permissions` 与 `slots.dataBus`）及 `PluginStatesFileSchema` 全链路启用 `.passthrough()` 并兼容任意 `2.x.y` 次版本号，确保多设备飞书云同步与未来内核升级时旧版客户端与存量用户插件均不报错、不丢字段；同时通过 `core/plugins/contract.ts` 冻结 `Plugin HTTP Contract v1`（`X-CZero-Plugin-Api-Version: 1`、`GET /api/plugins/:id/capabilities`、单调游标不归零、`/api/plugins/:id/*` 只增不破），确保内核内部重构永不影响用户自建插件。
3. **本机私钥签名 + 默认无打扰自动预备 + 升级前快照 + 失败自动回滚**
   - 所有主程序更新包与官方云端插件包均采用纯 Node.js POSIX USTAR/PAX `.tar.gz` 格式（跨 macOS / Windows / Linux 免安装 Git 与外部解压工具），并在维护者本机使用 **Ed25519 私钥**（`~/.czero/release-signing-key.pem`，`0600`，绝不上传服务器或入库 Git）生成数字签名。
   - **默认开启无打扰自动更新（可在设置随时关闭）**：发现新版本后在后台静默下载、校验字节数 / SHA-256 / Ed25519 签名与包结构并暂存至 `my-space/.runtime/staged-releases/`，**绝不中途杀进程打断当前使用**；顶栏提示「新版本已准备就绪 · 立即重启更新」，用户未点击也会在**下次重新启动工作台时于服务启动前自动完成无损替换**。
   - 落盘前自动调用 `snapshotSpace` 在 `my-space/.backups/` 生成时间戳快照并备份旧内核，一旦迁移或自检异常立即自动回滚至升级前状态并清理损坏暂存包（避免启动循环）。
   - 当开发者通过 `git clone` 开发且本地存在未提交的跟踪文件修改时，更新器自动开启保护锁并提示手动 `git pull`，防止误覆盖本地开发代码；而通过官方安装提示词 `git clone` 且未手动改码的普通用户，系统会记录更新器自身写入的受管文件哈希（`managedGitOverlay`），确保后续版本可持续无感升级。
4. **零隐私、100% 透明可审计的匿名统计**
   - 本机在 `my-space/.runtime/updater-state.json`（不进入 `.backups/`、不参与飞书云同步、不触发文件监听重载）生成纯随机匿名 UUID `instanceId`，服务端仅保存单向 HMAC 哈希（`instanceHash`）与脱敏 IP（`ipMasked`），精准区分新安装用户与老用户回访，同时解决多浏览器和手机局域网扫码重复计数问题。
   - 仅上报匿名实例 ID、工作台版本号、系统与 Node 版本、安装形态（`zip` / `git`）及**仅限 `core-*` / `official-*` 的官方公开插件启用状态**；**绝不读取或上传任何个人笔记、卡片内容、自建私人板块名称、本地路径或密钥**。
   - 工作台「设置 → 版本更新与匿名统计」提供「自动无损更新」开关（默认开启，可随时切换为纯手动确认）、「匿名版本与活跃统计」开关，以及**实时展示本机实际发送完整 JSON 字段的透明审计视图**。

---

## 2. 双轨更新与插件分发流转图

```mermaid
flowchart LR
  Dev["维护者本机 CLI\nrelease:publish / release:plugin"] -->|"Ed25519 私钥签名\n+ Bearer Token"| AdminAPI["知识库管理端\nadmin.c-zero.site"]
  AdminAPI -->|"归档包上传"| COS["腾讯云私有 COS\nsite/workbench/*"]
  AdminAPI -->|"版本 / 插件 / 公告元数据"| DB[("PostgreSQL")]
  Client["用户本机工作台\ncore/updater"] -->|"POST /workbench/v1/check\n匿名心跳 + 拉取清单"| PublicAPI["公开分发接口\napi.c-zero.site"]
  PublicAPI --> DB
  Client -->|"GET /workbench/v1/download\n获取短期签名 URL"| PublicAPI
  PublicAPI -->|"300s 签名直链"| COS
  Client -->|"SHA-256 + Ed25519 验签\n快照备份 + 原子替换 + 热重启"| Space["本机工作台\nmy-space/ 100% 无损"]
```

---

## 3. 维护者日常发版命令速查

### 3.1 首次初始化本机 Ed25519 签名密钥对（仅需一次）

```bash
npm run release:keygen -- --write-public-key
```

- 私钥保存在 `~/.czero/release-signing-key.pem`（权限 `0600`，请妥善备份，切勿放入代码仓库）；
- 公钥自动同步至 `core/updater/crypto.ts` 的 `DEFAULT_OFFICIAL_RELEASE_PUBLIC_KEY_PEM`。

### 3.2 一键构建、签名并发布工作台新版本

```bash
npm run build
npm run release:publish -- \
  --version 2.1.0 \
  --title "C-Zero LifeOS v2.1.0" \
  --notes "1. 新增官方云端插件目录\n2. 优化知识库检索体验" \
  --api-url https://admin.c-zero.site/api/admin/workbench/releases \
  --token "$WORKBENCH_RELEASE_API_TOKEN"
```

### 3.3 独立打包、签名并上架官方云端插件（无需用户更新主程序）

插件目录内的 `plugin.json` 中 `id` 必须以 `official-` 开头（并可声明 `"minWorkbenchVersion": "2.0.0"`）：

```bash
npm run release:plugin -- \
  --dir ./plugins-catalog/official-finance \
  --changelog "首发上架：支持月度预算环形图与收支趋势卡片" \
  --api-url https://admin.c-zero.site/api/admin/workbench/plugins \
  --token "$WORKBENCH_RELEASE_API_TOKEN"
```

发布后，所有工作台用户在「插件管理 → 官方云端插件库」即可看到并一键验签安装至 `plugins/installed/<id>/`；你也可以随时在 `https://admin.c-zero.site/?section=workbench` 查看新老用户活跃趋势、版本覆盖率、编辑更新日志、紧急下架版本或发送远程轻量通知横幅。
