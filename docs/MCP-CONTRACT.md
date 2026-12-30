# C-Zero LifeOS Workbench · MCP Contract & Upgrade Compatibility Guide

本文档定义 `czero-workbench` 本地 MCP Server 的长期契约守则，确保未来版本迭代（内核升级、Schema 演进、新插件/连接器接入）不会给已链接的本地 Agent（Antigravity、Codex、Claude Code、Cursor、WorkBuddy、OpenCode、DeepSeek Harness 等）带来使用中断。

---

## 1. 稳定入口冻结（Permanent Stable Entrypoint）

- **唯一官方编译入口**：`dist/server/core/mcp-server/index.js`（由 `core/mcp-server/contract.ts` 中的 `MCP_STABLE_ENTRYPOINT_REL_PATH` / `MCP_STABLE_ENTRYPOINT_SEGMENTS` 统一声明）。
- 无论未来 `core/` 内部如何重构，该编译产物路径**不得改名、不得删除**；若底层迁移，必须在该路径保留兼容转发入口（shim）。
- 发布打包（`core/updater/packager.ts`）与应用更新（`core/updater/manager.ts`）均对该入口执行强制存在性校验，防止不完整的构建包覆盖用户环境。

---

## 2. 只增不破契约（Additive-Only Evolution）

当前契约版本：`MCP_CONTRACT_VERSION = "2.0.0"`，包含 **11 个收敛式 Tools + 4 个 Native Prompts**。

演进必须遵守以下红线：

1. **禁止直接删除或改名已发布的 Tool / Prompt**：
   - 已冻结的工具名：`workbench_get_context`、`workbench_upsert_data`、`workbench_manage_layout`、`workbench_create_custom_pack`、`workbench_list_catalog`、`kb_search`、`kb_get_doc`、`connector_status`、`connector_sync`、`connector_discover`、`connector_configure`。
   - 已冻结的 Prompt 名：`knowledge-onboarding`、`hobby-crafting`、`full-zero-barrier-setup`、`craft-single-module`。
2. **参数演进规则**：
   - 新增入参必须可选且具备安全默认值；
   - 不得收紧已有可选参数为必填，不得破坏已有字段语义；
   - 顶层 `inputSchema` 必须提供标准强类型 JSON Schema（`type`、`enum`、`properties`、`items`），同时在对象节点保留 `.passthrough()`，以便平滑容忍向前/向后兼容别名与未来客户端扩展字段；
   - 术语演进（如 `pack*` → `plugin*`）通过别名归一兼容（例如 `pluginIds` / `pluginId` / `enablePlugins` 自动映射到 `packIds` / `packId` / `enablePacks`），canonical 字段始终优先。
3. **工具数量收敛原则**：
   - 新增官方插件或连接器复用现有 8 Mold + 统一插件抽象 + 统一 KB 检索，**不得按单一业务板块堆砌零散 Tool**；
   - 未来如需补充新的域能力（例如插件运维、调度状态等），优先以域收敛 + 显式 `action` 参数设计，避免工具数膨胀导致模型选错率升高。

---

## 3. 版本漂移自感知与无感重连指引（Version Drift Protection）

本地 Agent 通常通过 `stdio` 启动一个长驻 MCP 子进程，工作台 Web 端热更新重启服务时，外部宿主中的旧 MCP 子进程不会自动重启。为消除“旧进程读新 Schema 报错却不知原因”的障碍，系统内置三层保护：

1. **动态 Server 版本号**：MCP Server 初始化时从 `<repoRoot>/package.json` 读取真实版本号，不再硬编码。
2. **零污染版本漂移检测（`core/mcp-server/contract.ts`）**：
   - 进程启动时记录 `startedKernelVersion` 与 `startedSchemaVersion`；
   - 后续每次工具调用以 `stat` 缓存只读检查磁盘 `package.json` 与已初始化的 `my-space` `schemaVersion`；
   - 无漂移时零额外 token 输出；一旦检测到内核升级或数据 Schema 超前：
     - `workbench_get_context` 在 `mcpRuntime` 和 `warnings` 中明确报告漂移详情；
     - 其他工具成功响应附带 `_mcpNotice: { code: "KERNEL_VERSION_DRIFT", reconnectRequired: true, ... }`；
     - 工具报错时，`formatToolError` 自动附加 `versionDrift` 并在 `correctionHint` 顶部提示用户刷新/重连 `czero-workbench` MCP。
3. **Web 升级完成后的重连提示**：
   - `UpdaterManager` 在升级成功后读取 `profile.agentPreferences.linkedAgents` 记录到 `lastUpdateRecord.linkedAgentsRequiringMcpReconnect`，网页端 `UpdateNoticeBanner` 直接提醒用户刷新对应客户端的 MCP 连接。

---

## 4. 保留的核心架构优点与安全红线

以下特性为长期不变式，任何升级都必须持续通过回归测试验证：

- **Stdio 独立运行**：不依赖 Web Server 进程存活，离线可读写工作台与检索知识库。
- **零污染只读**：未初始化 `my-space/` 或未建索引时，所有只读工具与 Prompt 水合绝不创建任何文件。
- **结构化自愈错误**：业务规则错误继续通过 `formatToolError` 返回 `{ code, message, issues?, correctionHint }`。
- **物理安全隔离**：`my-space/.secrets/`、`my-space/.vault/vault.enc.json`、`my-space/.vault/bills.enc.json` 永久禁止通过 MCP 读取、配置或索引；任何包含敏感键名/密钥格式/受保护目录的入参直接拒绝（`SECRET_FIELD_FORBIDDEN` / `SECURITY_ERROR`）。
