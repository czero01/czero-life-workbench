# C-Zero LifeOS 插件架构全景、连通性机制与内核升级演进守则

> 本文档专门沉淀 `czero-life-workbench` 的**完整插件架构逻辑、跨插件数据互通与连通性实现**，以及**未来内核重构与版本升级时必须严守的长期研发纪律**，核心目标只有一条：**升级前验证用户插件仍能加载、已有数据仍能读取。遇到冲突保留原文件并给出修复路径。**
>
> 字段清单与接口示例参见 [`docs/PLUGIN-SPEC.md`](PLUGIN-SPEC.md)，更新包与签名流程参见 [`docs/UPDATE-AND-COMPATIBILITY-SPEC.md`](UPDATE-AND-COMPATIBILITY-SPEC.md)，MCP 契约参见 [`docs/MCP-CONTRACT.md`](MCP-CONTRACT.md)。

---

## 1. 内核与用户插件的隔离方式

整个插件系统通过四道物理与协议隔离，把「内核代码（可随意重构）」与「用户插件（长期稳定运行）」彻底切开：

```mermaid
flowchart TB
  subgraph Kernel["Layer 1 · 工作台内核 (core/ · 可热更新与重构)"]
    HTTP["Plugin HTTP Contract v1\n/api/plugins/:id/*\nX-CZero-Plugin-Api-Version: 1"]
    Bus["PluginEventBus\n推拉混合 + 退避重试 + 防环"]
    Media["PluginMediaStore\n流式 SHA-256 去重 + TTL/LRU 清理"]
    Bridge["local-bundle Host Bridge\npostMessage + /bridge/* 零信任代理"]
    MCP["MCP Server (11 冻结工具)\nworkbench_get_context 暴露待消费任务"]
    Sync["飞书云同步排除闸\ncore/sync/exclusions.ts"]
  end

  subgraph UserSpace["Layer 3 · 用户私有空间 (my-space/ · 升级永不覆盖)"]
    Manifest["plugins/<id>/plugin.json\n宽容前向 Schema + .passthrough()"]
    Data["data/<id>/*.json|md\n8 种模具业务数据"]
    KB["kb/sources/<id>/*.md\n标准 Markdown 知识库"]
    LocalMedia["media/<id>/*\n【仅本机】视频/音频等大素材"]
    Runtime[".runtime/\nserver.json · plugin-events.jsonl · plugin-cursors.json"]
    Secrets[".secrets/plugin-<id>.json\n0600 专属 Token"]
  end

  Producer["外部生产者插件\n(如 抖音素材采集)"] -->|"1. 读 .runtime/server.json 发现端口\n2. POST /media 存本地素材\n3. POST /ingest 写卡片+KB"| HTTP
  HTTP --> Bus
  HTTP --> Media
  Bus -->|"在线: HMAC 签名 Webhook + 指数退避重试\n离线: cursor/since 游标断点续传"| Consumer["外部消费者插件\n(如 视频拆解储存)"]
  Bus -->|"纯模具无后端插件:\nMCP 上下文自动提示 pendingDataBusTasks"| MCP
  Bridge <-->|"严格 sandbox='allow-scripts'\n绝不开放 allow-same-origin"| Bundle["local-bundle 静态前端插件"]
  Media --- LocalMedia
  Sync -.->|"按目录 + 后缀双重拦截\n永不同步大素材到飞书"| LocalMedia
```

---

## 2. 四种插件形态与五大连通性保障

| 插件形态 (`workspace.kind`) | 运行方式 | 数据读写与跨插件互通方式 |
|---|---|---|
| **`molds`（默认）** | 零前端代码，由工作台原生渲染 8 种标准模具 | AI Agent 通过 MCP 直接读写；若声明 `slots.dataBus.consumes`，`workbench_get_context` 会自动在 `pendingDataBusTasks` 中提示待消费的跨插件事件，由 Agent 在读取上下文后处理。声明订阅不会自动启动后台任务。 |
| **`local-bundle`** | `plugins/installed/<id>/web/` 静态包，运行在严格沙箱 `iframe`（不含 `allow-same-origin`，不接触 `.vault/` 与 Token） | 通过 **`czero-plugin-bridge-v1` `postMessage` Host Bridge**（`core/web/src/utils/pluginHostBridge.ts`）与主宿主通信：同步明暗主题、读写自身卡片，并由宿主经 `/api/plugins/:id/bridge/*` 代理受控 KB 与 DataBus 事件拉取/确认。 |
| **`remote-url`** | 用户或社区独立运行的本地/远程 Web 服务 | 通过 **`Plugin HTTP Contract v1`**（`/ingest`、`/media`、`/bus/events`、`/bus/ack`、`/kb/*`、`/capabilities`）双向互通；支持 `useProxy` 同源代理。 |
| **`builtin`** | 官方内置核心工作区（如 `core-obsidian`） | 仅限官方内置插件使用，非官方来源自动拦截。 |

### 已落地的 5 项连通性与运维闭环

1. **端口自动发现 + 离线启动指引（不破坏沙箱安全）**：
   - 工作台仅在 `my-space/` 已初始化后，于监听启动时原子写入 `my-space/.runtime/server.json`（含 `port`、`baseUrl`、`pid`、`workbenchVersion`、`pluginApiVersion`），关闭时按 `(pid, port)` 归属安全清理（严格遵守未初始化零污染）。
   - 外部脚本优先读 `.runtime/server.json`，读不到再回退 `http://127.0.0.1:4310`，彻底避免端口漂移失联。
   - 插件清单可声明非执行性的 `slots.workspace.startCommandHint` 与 `defaultPort`，离线卡片直接提供「一键复制启动命令」，既提升易用性又严守「内核绝不自动执行插件任意脚本」的安全底线。
2. **`local-bundle` 安全 `postMessage` 桥接 + 离线共享图表 SDK（打破沙箱孤岛并统一图表体验）**：
   - `iframe` 始终维持 `sandbox="allow-scripts"`（不透明源，零 `allow-same-origin`），绝不泄露 `czp_` Token、`.vault/` 或 `.secrets/`。
   - 宿主仅响应 `event.source === iframe.contentWindow` 且协议为 `czero-plugin-bridge-v1` 的受控动作（`theme.get`、`self.cards.list`、`self.card.mutate`、`kb.query`、`kb.getDoc`、`bus.pull`、`bus.ack`），并在服务端再次校验 `local-bundle` 身份、插件权限与 `slots.dataBus.consumes` 范围；`bridge:init`、`theme.get` 与 `bridge:theme-changed` 同步下发解析后的 `theme.tokens` 色板。
   - 工作台通过 `/api/plugin-sdk/czero-chart.js`（ESM）与 `/api/plugin-sdk/czero-chart.umd.js`（UMD）对外提供离线共享 ECharts 图表运行时（覆盖 `line` / `area` / `bar` / `horizontal-bar` / `pie` / `donut` 常用预设），带 `Access-Control-Allow-Origin: *` 与 `Cross-Origin-Resource-Policy: cross-origin` 以兼容不透明源沙箱 `iframe` 与跨端口 `remote-url` 插件，与内核 `MetricTrendMold` / `VaultBillsPanel` 共享同一套出版级视觉预设。
3. **局域网手机端访问 `127.0.0.1` 插件一键代理**：
   - 当浏览器通过非本机局域网地址访问工作台，而 `remote-url` 插件指向 `127.0.0.1`/`localhost` 且未开启 `useProxy` 时，`PluginWorkspaceHost` 自动识别失配并提供「一键开启局域网代理并加载」，同时保持 `/proxy/*` 默认 opt-in（未开启时仍返回 `403 PROXY_DISABLED`）。
4. **本地大素材仅存本机 + 飞书排除 + 自动清理配额**：
   - 飞书同步排除单一真源位于 [`core/sync/exclusions.ts`](../core/sync/exclusions.ts)，同时被飞书打包器、升级前快照（`core/migrator/snapshot.ts`）和文件监听器（`core/server/watcher.ts`）复用。
   - `PluginMediaStore` 支持按资产 `ttlHours` 过期清理与全局磁盘上限 LRU 淘汰（默认 `10 GiB`，`runMaintenance()` 由后台每小时定时执行）；执行「清空重来（`clean-start`）」时同步清理 `my-space/media/` 与过期的 `.runtime/plugin-events.jsonl` / `plugin-cursors.json`，避免留下孤儿大视频。
5. **Webhook 指数退避重试 + 离线游标兜底 + 多端 `404` 降级**：
   - 异步 Webhook 对瞬态错误（网络异常/超时、`408`/`429`/`5xx`）默认按 `3s → 15s → 60s` 自动退避重试（`4xx` 客户端错误不重试；服务关闭时立即中止休眠定时器不卡退出），由消费者在日志保留期内按 `cursor` / `since` 补拉，处理完成后确认。
   - 多端飞书同步后，另一台设备没有本机大素材文件时，消费端收到确定性 `404 MEDIA_NOT_FOUND`，必须降级为 KB 文本处理或跳过并正常 `ack`。

---

## 3. 未来升级内核的 7 条防崩研发铁律（长期强制遵守）

> 以下纪律是保护存量用户自建插件与历史数据的硬红线。任何内核重构或新版本迭代合入前都必须逐条核对。

### 铁律 1（长期核心纪律）：8 种标准模具 Schema 只增带默认值的可选字段，绝不加新必填项
- 用户自建插件、外部推送脚本和历史 `my-space/data/<id>/*.json` 都直接依赖 [`core/schema/molds.ts`](../core/schema/molds.ts) 中的 8 种模具结构（`checklist-card`、`heatmap-streak`、`progress-ring`、`recipe-steps`、`metric-trend`、`gallery-shelf`、`countdown-alert`、`markdown-note`）。
- **禁止**：删除既有字段、改名而不留兼容层、新增无 `.default()` 的必填字段、或收紧既有字段的校验正则/长度上限。
- **正确做法**：新特性一律以可选字段 + 安全默认值增量扩展；若确实需要字段改名，必须在 Zod `preprocess` 与 `core/migrator/` 中同时保留永久别名归一。

### 铁律 2（长期核心纪律）：新增内置页面/工作舱时，绝不再把通用业务词塞进会屏蔽存量用户插件的 `RESERVED_PLUGIN_IDS`
- [`core/schema/plugin.ts`](../core/schema/plugin.ts) 中的 `RESERVED_PLUGIN_IDS` 在扫描阶段会直接跳过同名插件。如果未来内核新增内置页面（如 `workflow`、`calendar`、`media`、`notes`）并把这类常见词塞进 `RESERVED_PLUGIN_IDS`，会直接把老用户早已自建的同名插件屏蔽“弄丢”。
- **正确做法**：
  - 未来新增官方功能板块，ID 统一走受保护的 `core-*` / `official-*` 前缀（永远不会与用户自定义 ID 冲突）；
  - 新增内核级系统页面路由时使用明确系统前缀（或仅在**新建插件**时拦截），绝不静默拒载用户已存在的 `my-space/plugins/<id>`。

### 铁律 3：`Plugin HTTP Contract v1` 只增不破
- 冻结范围定义于 [`core/plugins/contract.ts`](../core/plugins/contract.ts)，由回归锁 [`tests/plugin-contract-resilience.test.ts`](../tests/plugin-contract-resilience.test.ts) 持续守护。
- `/api/plugins/:id/{capabilities,health,ingest,media,bus/events,bus/ack,kb/query,kb/docs/:docId,notify}` 的路径、既有字段名、状态码语义与 `X-CZero-Bus-Signature` HMAC 算法只允许增量扩展；若未来确有破坏性协议，必须新开 `/api/v2/plugins/...` 并永久保留 `/api/plugins/...` 兼容转发。

### 铁律 4：插件清单 Schema 必须保持宽容前向兼容
- `PluginManifestSchema` 与 `slots.dataBus` 保持 `.passthrough()`；
- `permissions` 与 `slots.dataBus.consumes[].delivery` 在读取层始终宽容保留未知未来标识符（不因飞书跨版本同步而拒载整个插件），同时运行时对未识别权限严格默认拒绝（fail-closed）。

### 铁律 5：事件总线换底层存储时，单调 `seq` 与不透明 `cursor` 绝不归零
- 未来若将 `.runtime/plugin-events.jsonl` 迁移到 SQLite 或独立队列表，首次迁移必须读取 `.runtime/plugin-cursors.json` 继承 `lastSeq` 与全部消费者 `lastAckedSeq`，确保 `seq` 持续单调递增，同时保持 `cursor`（`v1:<seq>`）与旧数字 `since` 双兼容。

### 铁律 6：`.secrets/` 插件 Token 永久向后兼容读取
- 未来若重构密钥存储格式或引入主密码信封加密，`readPluginTokenRecord` 必须保持对既有 `my-space/.secrets/plugin-<id>.json` 的透明读取兼容，绝不因内核升级迫使老用户逐个重配所有插件 Token。

### 铁律 7：内核坚持纯 JS/TS + Node 内置标准库，绝不引入跨平台原生 C++ 依赖
- 音视频解码（FFmpeg）、语音转写（Whisper）、重型无头浏览器等二进制工具一律放在插件侧或外部 CLI；工作台主内核保持零原生 C++ 编译依赖，确保 macOS / Windows / Linux 签名热更新永不因 ABI 不匹配瘫痪。

---

## 4. 内核升级 / 新功能合入前自检 Checklist

- [ ] 是否修改了 `core/schema/molds.ts`？若有，所有新字段是否均为可选或带默认值，老 JSON 能否无损解析？
- [ ] 是否修改了 `RESERVED_PLUGIN_IDS`？是否有可能屏蔽老用户已有的 `my-space/plugins/<id>`？
- [ ] 是否修改了 `/api/plugins/:id/*` 的既有字段名、状态码或签名头？`tests/plugin-contract-resilience.test.ts` 与 `tests/plugin-data-bus.test.ts` 是否全绿？
- [ ] 是否新增了本地大文件或缓存目录？是否已同步加入 `core/sync/exclusions.ts`、`core/migrator/snapshot.ts`、`core/server/watcher.ts` 与 `core/updater/packager.ts` 的排除清单？
- [ ] 是否向主工程 `package.json` 引入了新的原生 C++ 依赖？若是，请改为外部插件或纯 JS 实现。
- [ ] 新增或升级官方插件时，是否已遵守双通道发布流水线（`publish-workbench-release`）与 `core-*` / `official-*` 命名空间？
- [ ] 运行 `tests/plugin-upgrade-safety.test.ts` 与 `tests/plugins-ui.test.tsx`，检查旧配置、损坏文件、跨插件订阅和修复提示词。用真实发布格式的构建产物复测更新与回退，确认包内有 `dist/server/core/plugins/upgrade-probe.js`。

## 5. 升级检查与剩余风险

### 更新器在何时检查

| 时点 | 核对内容 | 不通过时的行为 |
|---|---|---|
| 替换内核前 | 比对当前和已验签的内置插件。检查新 ID 的命名空间、与用户插件重名、最低版本、静态入口、已有卡片三元组、权限、输出、订阅和设置选项 | 暂停本次更新，保留现有安装。移除旧能力或收紧权限前需要安排兼容迁移 |
| 替换后，迁移前后 | 用独立 Node 进程运行新构建的 `upgrade-probe.js`，比对原先能加载的插件来源与启用状态、自建与已安装插件的权限和订阅、卡片 ID/模具/文件、旧数据可读性、HTTP v1 路由声明和游标解码。检查结果只包含结构标记 | 检查失败时启动内核回滚。自动恢复范围包括内核、已备份的个人资料和布局。回滚本身失败时保留暂存目录，其他个人文件需对照快照核查 |
| 独立安装或更新官方插件 | 对照清单 ID、版本、目录、入口及旧能力，避免覆盖损坏的目录。替换后确认插件能被加载 | 替换前发现冲突直接中止，替换后异常尝试还原原目录 |
| 日常加载与创建 | 单独解析状态项，保留未知字段及无法识别的原记录。重复创建同名且卡片匹配的自建模具插件时复用现有插件，其他同名创建拒绝覆盖 | 在插件管理中显示可定位的异常。清单无法解析时也可复制修复提示词。旧版自建清单存在不同定义时迁移会中止 |

检查针对安装了这套更新器的工作台。已发出的旧客户端需要先升级才具备这些能力。旧构建双方都没有检查入口时只能做静态检查，已有入口的内核会拒绝缺少入口的更新包。检查覆盖原来能读的记录，无法恢复升级前已损坏的文件。清单版本、HTTP v1 和事件协议版本分别演进。

### 数据从哪里来，在哪里确认

1. 卡片写入自身数据文件。外部服务通过 `/ingest` 写入知识库文档，新增或变更的文档按 `sourceType` 产生事件。上传媒体只获得本机引用，随后要把引用附到文档。
2. 内核按数据类型、来源和权限筛选事件。通过拉取或签名 Webhook 通知消费者，消费者按需读取授权原文和媒体。派生文档换用新的类型并带上父事件或来源文档，避免回传形成循环。
3. 消费者按事件 ID 去重，先保存业务结果再确认进度。日志有上限，`historyGap` 表示请求的区间可能不完整。此时先从授权知识库对账再继续，不能假设所有历史版本仍存在。某个消费者的游标损坏时，其他消费者仍可运行。整个进度文件不可读时停止推进并提示修复。

### 延时通知如何恢复

- `core/notifications/schedules.ts` 使用本机 SQLite 原子写入预约 ID、绝对到期时间、通知内容及下次尝试时间。插件 ID 划分作用域。原有通知 API 路径保留，新增 `features.persistentNotifications` 供插件探测。
- 服务只设置一个短计时器，最长一分钟重新核对系统时钟。睡眠唤醒和重启均以持久化的到期时间为准。关闭服务时仅停止工作进程，保留未完成预约。显式卸载插件会取消本插件预约，清空重来会清理全部计划。
- 到期时，工作进程使用一条 SQL 语句领取任务。并行进程不能同时领取同一条有效任务。领取后崩溃的任务会在五分钟后重新可用。只有当前领取者能确认完成，旧回调不会删除同 ID 的新计划。外部通道已接收但本机未及记录成功就断电时，仍可能重复投递。
- 升级快照通过 SQLite 的 `VACUUM INTO` 生成一致副本。恢复较早的整机备份时应核对待发清单，避免已经发送过的提醒再次出现。将 `tests/notification-schedules.test.ts` 纳入升级回归，覆盖长周期、离线、并发、取消和损坏文件。

### 仍需在发布与运维中验证

- **高优先级，跨进程写入和中断恢复**。当前空间锁协调单进程内的写入。知识库落盘与事件追加之间仍可能中断。高频采集应使用稳定的业务 ID 并定期对账。后续可将待投递事件和业务写入纳入同一事务，补充进程退出后重试测试。
- **高优先级，升级实测**。保留脱敏的旧版插件、卡片与事件样本，在发布前演练首次升级、重复升级和回滚。接口常量比对无法验证外部服务、浏览器跨域页面、业务语义或真实通知渠道。还需运行接口和界面回归。
- **离线与备份**。一个插件共享一个确认位置，按类型独立处理时需协调进度。延时通知由本机 SQLite 保存，在本地升级快照中单独备份，不随飞书同步。升级快照不含密钥、事件运行目录或本机媒体，不能作为完整的整机恢复方案。

[接口示例、离线恢复与故障复制步骤](PLUGIN-SPEC.md#8-插件故障与-ai-修复)
