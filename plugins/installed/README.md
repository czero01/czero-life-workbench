# Installed Workbench Plugins (`plugins/installed/`)

将外部或社区工作台板块插件放在 `plugins/installed/<plugin-id>/` 下（此目录受 `.gitignore` 保护，不会随内核 Git 仓库提交）。

完整的插件架构、数据隔离与无损升级规范请参阅 [`docs/PLUGIN-SPEC.md`](../../docs/PLUGIN-SPEC.md)。

每个插件目录必须包含一个与目录名一致的 `plugin.json`（`schemaVersion: "2.0.0"`，向下兼容 `"1.0.0"`）：

## 模式 A：原生标准卡片板块（`molds`）

零前端代码，直接组合 8 种标准模具卡片（也可将默认模板放在同目录 `defaults/` 下）：

```json
{
  "schemaVersion": "2.0.0",
  "id": "reading-atelier",
  "name": "深度阅读书房",
  "version": "1.0.0",
  "icon": "reading",
  "accentToken": "indigo",
  "description": "在读书单、章节进度与读书摘录笔记。",
  "slots": {
    "nav": "pack",
    "workspace": { "kind": "molds" },
    "bentoCards": [
      {
        "id": "book-shelf",
        "title": "在读书单",
        "mold": "gallery-shelf",
        "dataFile": "book-shelf.json",
        "defaultSize": "2x1",
        "homeFeatured": true
      }
    ]
  }
}
```

## 模式 B：挂载独立运行的外部系统（`remote-url`）

适合你本地另一个端口服务（例如 `http://127.0.0.1:5200` 的自媒体运营系统）或远程 Web 系统：

```json
{
  "schemaVersion": "2.0.0",
  "id": "creator-studio",
  "name": "自媒体运营台",
  "version": "1.0.0",
  "icon": "cinema",
  "accentToken": "coral",
  "description": "挂载本地自媒体运营系统，并把发布排期与内容表现同步到工作台首页和知识库。",
  "slots": {
    "nav": "primary",
    "navLabel": "自媒体运营",
    "navOrder": 20,
    "workspace": {
      "kind": "remote-url",
      "url": "http://127.0.0.1:5200",
      "healthUrl": "/health",
      "useProxy": false,
      "offlineHint": "请先启动本地自媒体运营服务（端口 5200）。"
    },
    "bentoCards": [
      {
        "id": "publish-queue",
        "title": "本周发布排期",
        "mold": "checklist-card",
        "dataFile": "publish-queue.json",
        "defaultSize": "2x1",
        "homeFeatured": true
      },
      {
        "id": "views-trend",
        "title": "近 7 天阅读/播放趋势",
        "mold": "metric-trend",
        "dataFile": "views-trend.json",
        "defaultSize": "1x1",
        "homeFeatured": true
      }
    ],
    "kb": {
      "enabled": true,
      "defaultSourceType": "creator-post",
      "defaultTags": ["自媒体"]
    }
  }
}
```

## 模式 C：随工作台托管的本地前端扩展包（`local-bundle`）

适合把打包后的静态前端页面直接放进 `plugins/installed/<plugin-id>/web/`（工作台自动以沙箱 `iframe` 安全隔离托管）：

```json
{
  "schemaVersion": "2.0.0",
  "id": "my-local-tool",
  "name": "本地小工具",
  "version": "1.0.0",
  "icon": "craft",
  "accentToken": "teal",
  "description": "托管在工作台本地的静态插件工作区。",
  "slots": {
    "nav": "pack",
    "workspace": {
      "kind": "local-bundle",
      "bundleEntry": "web/index.html"
    },
    "bentoCards": []
  }
}
```

## 外部系统推送数据到工作台（Ingest API）

在工作台「板块管理」中找到对应板块，展开「数据推送与 Token」，生成 / 复制专属 `Ingest Token` 后，外部系统即可通过 HTTP 推送首页摘要卡片和知识库文档：

```bash
curl -X POST http://127.0.0.1:4310/api/plugins/creator-studio/ingest \
  -H "Authorization: Bearer <YOUR_PLUGIN_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "cards": [
      {
        "cardId": "publish-queue",
        "operation": "replace",
        "payload": {
          "title": "本周发布排期",
          "showProgress": true,
          "groups": [
            {
              "id": "this-week",
              "label": "待发布",
              "items": [
                { "id": "post-1", "text": "小红书：AI 工作台实测", "checked": false, "priority": "high" }
              ]
            }
          ]
        }
      }
    ],
    "documents": [
      {
        "externalId": "post-2026-12-30",
        "title": "爆款复盘：AI 工作台拆解",
        "content": "# 核心数据\n阅读 1.8w，收藏 2100...",
        "occurredAt": "2026-12-30T10:00:00+08:00",
        "tags": ["小红书", "爆款复盘"]
      }
    ]
  }'
```
