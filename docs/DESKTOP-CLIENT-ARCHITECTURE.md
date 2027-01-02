# C-Zero LifeOS 跨平台桌面客户端架构与运维文档

本文档说明 `czero-life-workbench` 的 **Tauri v2（Rust 原生壳）+ 内置 Node 22 Sidecar** 跨平台桌面客户端架构、瘦身打包方案、双层更新机制、知识库后台对接协议以及双端 CI 发版配置。

---

## 1. 三层物理隔离与目录结构

| 层级 | macOS 路径 | Windows 路径 | 说明 |
|---|---|---|---|
| **Layer 0 · 只读安装壳** | `/Applications/C-Zero LifeOS.app/` | `%LOCALAPPDATA%\Programs\C-Zero LifeOS\` | Tauri v2 Rust 壳 + 内置单文件 Node 22 + `seed-kernel.tar.gz`；仅整包更新时替换 |
| **Layer 1 · 可写运行时** | `~/Library/Application Support/CZeroLifeOS/runtime/` | `%LOCALAPPDATA%\CZeroLifeOS\runtime\` | A/B 内核槽位 `releases/vX.Y.Z/`、`active.json`、`pending.json`、`bad-versions.json`、跨槽位共享 `installed/`、按需 AI 模型 `addons/`、固定 MCP 垫片 `mcp-entry.mjs` |
| **Layer 2 · 用户私有空间** | `~/Library/Application Support/CZeroLifeOS/my-space/` | `%APPDATA%\CZeroLifeOS\my-space\` | 避开 iCloud / OneDrive 损坏 SQLite WAL；支持自定义路径与一键导入旧命令行版 `my-space/` |

---

## 2. 体积瘦身与零 `node_modules` 打包

运行以下命令生成免 `node_modules` 的精简桌面内核和按需语音扩展包：

```bash
npm run build
npm run build:desktop-kernel
```

核心优化：
1. **后端 `esbuild` 零依赖打包**（`scripts/build-desktop-bundle.mjs`）：将 `core/server/index.ts`、`core/mcp-server/index.ts`、`core/plugins/upgrade-probe.ts` 内联所有纯 JS 依赖（`zod`、`chokidar`、`qrcode`、`@modelcontextprotocol/sdk`），运行期零 `node_modules`、零 `npm install`。
2. **离线语音模型按需解耦**：通过 `vite.config.ts` 与 `core/server/addons-routes.ts` 将 37 MB 离线中文语音模型（`model.int8.onnx` + `asr.wasm` + `tokens.txt`）从 `dist/web/` 抽离至 `dist/desktop-artifacts/addon-voice-asr-zh.tar.gz`，用户首次开启语音对话时按需下载至 `addons/voice-asr/`（开发态透明回退本地 `node_modules/`）。
3. **本地语义检索（ONNX）按需加载**：`core/kb/semantic-engine.ts` 优先从 `addons/semantic-onnx/` 加载 `@huggingface/transformers`，未安装时默认使用内置 SQLite FTS5 极速词法检索。
4. **macOS 分架构出包**：Apple Silicon (`aarch64-apple-darwin`) 与 Intel (`x86_64-apple-darwin`) 独立构建，避免 Universal 胖包塞入两份 Node 22 二进制。

---

## 3. 双层更新机制与智能无感热切

### 3.1 第一层：业务内核热更新（占 95% 日常发版，~8–9 MB）
- **发布命令（维护者本机 Mac 10 秒直发）**：
  ```bash
  npm run build && npm run build:desktop-kernel
  npm run release:publish -- \
    --desktop-slim \
    --version "<x.y.z>" \
    --min-shell "1.0.0" \
    --title "C-Zero LifeOS v<x.y.z>" \
    --notes "<中文更新说明>" \
    --api-url "https://admin.c-zero.site/api/admin/workbench/releases" \
    --token "$WORKBENCH_RELEASE_API_TOKEN"
  ```
- **客户端无感热切闭环**：
  1. Node 后端静默下载 `.tar.gz` → 校验字节数 + SHA-256 + Ed25519 签名 → 解压到独立槽位 `runtime/releases/vNew/` → 独立进程跑 `upgrade-probe.js` → 写入 `runtime/pending.json`；
  2. Rust 壳每 30 秒轮询 `GET /api/updater/idle-check`；仅当窗口隐藏在托盘 **或** 空闲 ≥ 3 分钟且无 AI 对话 / 语音通话 / 飞书同步 / 未保存草稿时，原子切换 `active.json` 并无缝重启 Node 与刷新 WebView；
  3. 用户在前台使用时，顶栏提示「新版已就绪 · 点击秒切」，点击后 1–2 秒立即切换；
  4. 新槽位 15 秒 `/api/health` 探活失败自动回滚至 `previousSlotRelPath` 并写入 `bad-versions.json`。

### 3.2 第二层：壳层整包更新（占 5% 低频发版，Rust 壳 / Node 22 升级）
- 推送 `desktop-v<shellVersion>` Git Tag 触发 `.github/workflows/desktop-release.yml` 自动完成三架构构建、Apple Developer 签名公证、Tauri minisign 签名并上传至 `admin.c-zero.site` + 腾讯云 COS；
- 客户端启动 15 秒后及每 6 小时静默预下载并验签整包至内存；就绪后前端展示「客户端整包更新已下载就绪 · 一键重启更新客户端」，用户点击后优雅停掉 Node Sidecar 并一键替换重启；重开时自动对比 `seed-meta.json` 与 `active.json`，绝不降级已热更的新内核。

---

## 4. 知识库后台（`free-knowledge-base` / `api.c-zero.site`）增量对接契约

为在知识库官网提供桌面客户端下载并支持双层更新，知识库服务端需新增以下 3 个接口：

1. **`POST https://admin.c-zero.site/api/admin/workbench/desktop-releases`**（Bearer `WORKBENCH_RELEASE_API_TOKEN`）
   - `multipart/form-data`：`metadata`（JSON：`shellVersion`, `targetSlug`, `rustTarget`, `notesMd`, `installerFileName`, `installerSize`, `installerSha256`, `updaterFileName`, `updaterSize`, `updaterSha256`, `tauriSignature`, `publishedAt`）+ `installer` 文件 + `updater` 文件；
   - 存储至腾讯云私有 COS `site/workbench/desktop/<shellVersion>/<targetSlug>/`。
2. **`GET https://api.c-zero.site/workbench/v1/desktop/update/:target/:arch/:currentVersion`**（Tauri v2 Updater 公开接口）
   - 存在更高已发布 `shellVersion` 时，签发 300 秒 COS 临时直链并返回 HTTP 200：
     ```json
     {
       "version": "1.0.1",
       "notes": "升级说明...",
       "pub_date": "2027-01-02T08:00:00Z",
       "url": "https://<cos-signed-url>",
       "signature": "<tauri-minisign-signature>"
     }
     ```
   - 已是最新时返回 HTTP `204 No Content`。
3. **`GET https://api.c-zero.site/workbench/v1/desktop/latest`**（知识库官网下载页接口）
   - 返回当前最新 `shellVersion`、`notesMd` 及三平台下载直链签发入口（`darwin-aarch64` Apple Silicon / `darwin-x86_64` Intel / `windows-x86_64`），同时扩展 `POST /workbench/v1/check` 返回可选字段 `latestRelease.minShellVersion` 与 `addons["voice-asr"]` / `addons["semantic-onnx"]`。

---

## 5. 本地构建与 GitHub Actions Secrets 清单

### 本地开发与打包（需安装 Rust + Cargo）
```bash
# 1. 构建瘦身内核并下载验签本机架构 Node 22 Sidecar
npm run desktop:prepare

# 2. 启动 Tauri v2 桌面端开发预览或正式打包
npm --prefix desktop install
npm --prefix desktop run dev
# 或正式打包：
npm --prefix desktop run build
```

### GitHub Actions 仓库 Secrets 配置
- `TAURI_SIGNING_PRIVATE_KEY` / `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` / `TAURI_UPDATER_PUBKEY`（通过 `npx @tauri-apps/cli signer generate` 生成）
- `APPLE_CERTIFICATE`（Base64 编码 Developer ID Application `.p12`）/ `APPLE_CERTIFICATE_PASSWORD` / `APPLE_SIGNING_IDENTITY` / `APPLE_ID` / `APPLE_PASSWORD`（App 专用密码）/ `APPLE_TEAM_ID`
- `WORKBENCH_RELEASE_API_TOKEN`（与知识库后台一致的发版 Bearer Token）
