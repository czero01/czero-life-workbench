# `connectors/installed/` — 外置 / 社区连接器插件插槽规范

本目录位于 `.gitignore` 保护之下（仅保留 `.gitkeep` 与本说明文档），用于存放个人或社区开发的**外置只读连接器插件**，确保与主仓库三层物理隔离、互不污染。

---

## 1. 两种接入方式

### 方式 A（最简 · 零插件开发）：直接对接 `chat-stream` 标准收口协议
如果你已有本机脚本或外部只读导出工具，无需编写连接器插件，任选其一即可自动进入 C-Zero 知识库：
1. **投放 Watch Folder**：将标准 JSONL 文件写入 `my-space/inbox/chat-stream/<name>.jsonl`，每行格式：
   ```json
   {"id":"msg-001","chatName":"产品研发群","sender":"张三","content":"周五前完成方案评审","timestamp":"2026-03-10T14:20:00Z","tags":["项目"]}
   ```
2. **投递本机回环 Webhook**：向 `http://127.0.0.1:4310/api/connectors/chat-stream/webhook` 发送 `POST` 请求（仅允许本机回环地址，若已设置令牌请附带 `X-CZero-Webhook-Token` 请求头）。

---

### 方式 B：标准连接器插件目录结构

在 `connectors/installed/<plugin-id>/` 下放置清单与 ESM 适配器文件（`<plugin-id>` 必须满足 `safeId`：`^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`，且不得与 7 个官方连接器 ID 冲突）：

```text
connectors/installed/
└── my-custom-feed/
    ├── connector.json   # 必填：声明式元数据与向导步骤
    └── adapter.mjs      # 可选：标准 ESM 只读适配器（在 connector.json 的 entry 字段声明）
```

#### `connector.json` 示例

```json
{
  "schemaVersion": "2.0.0",
  "id": "my-custom-feed",
  "name": "我的自定义只读数据源",
  "icon": "🔌",
  "category": "custom",
  "phase": "community",
  "tagline": "自定义只读数据源示例",
  "description": "将外部只读接口或本地导出数据转换为标准知识库文档。",
  "defaultIntervalMinutes": 60,
  "entry": "adapter.mjs",
  "wizard": {
    "intro": "按步骤填写自定义数据源配置。",
    "steps": [
      {
        "id": "config",
        "title": "第 1 步 · 配置接入参数",
        "description": "普通配置保存在 my-space/connectors/configs.json，标记 secret: true 的字段自动隔离到 my-space/.secrets/。",
        "fields": [
          { "key": "endpoint", "label": "只读数据地址", "type": "text", "required": true },
          { "key": "token", "label": "访问令牌", "type": "password", "secret": true }
        ]
      }
    ]
  }
}
```

#### `adapter.mjs` 运行契约

```js
export async function testConnection(settings, secrets, context) {
  return { ok: true, summary: '连通测试通过' };
}

export async function sync(settings, secrets, cursor, context) {
  return {
    documents: [
      {
        connectorId: context.connectorId,
        sourceType: 'custom-item',
        externalId: 'item-1',
        title: '示例标题',
        content: '示例正文内容',
        author: '作者名',
        occurredAt: context.now.toISOString(),
        tags: ['custom']
      }
    ],
    nextCursor: { lastRunAt: context.now.toISOString() },
    fetchedCount: 1,
    summary: '同步完成 1 条记录'
  };
}
```

---

## 2. 安全与合规红线

1. **禁止路径穿越**：`entry` 仅允许指向当前插件目录内的相对 `.mjs` / `.js` 文件。
2. **禁止泄露凭证**：严禁在返回文档的 `content` / `meta` 或错误日志中回显 `secrets` 明文。
3. **仅限只读采集**：连接器不得私自修改 `core/` 内核或向外发送未经用户确认的消息。
4. **本地隔离**：`connectors/installed/` 已被 `.gitignore` 忽略，请勿手动强制 `git add -f`。
