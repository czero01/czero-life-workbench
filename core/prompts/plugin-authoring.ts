/** Shared by the browser handoff, MCP design catalog and native creation prompts. */
export const PLUGIN_AUTHORING_GUIDE = [
  '先按 slots.workspace.kind 选一种工作区，说明选择理由。共 4 种，前 3 种可自建。',
  '- molds 适合记录、清单、仪表盘和到期提醒。无需前端代码，使用 1–12 张卡。8 种模具为 checklist-card 清单、heatmap-streak 打卡、progress-ring 进度、recipe-steps 步骤、metric-trend 趋势、gallery-shelf 图库、countdown-alert 到期、markdown-note 笔记。需要自动到期提醒时配置倒计时事件并核对通知中心的扫描和渠道设置。',
  '- remote-url 适合已有网页、独立后端、持续采集或后台处理。配置 url、healthUrl，按需启用 useProxy，可加 startCommandHint 和 0–12 张摘要卡。服务由用户独立启动。后台从 my-space/.runtime/server.json 读取 baseUrl，持本插件 X-CZero-Plugin-Token 调 GET /api/plugins/:id/capabilities 核实 HTTP v1、features 和 permissions，按可用能力降级。',
  '- local-bundle 适合自定义交互、离线可用的静态前端。在 plugins/installed/<id>/ 放 plugin.json 和 web/index.html（可指定 bundleEntry），不要用 MCP 创建接口注册静态包。沙箱 iframe 使用 postMessage 协议 czero-plugin-bridge-v1，先 bridge:ready，再以 bridge:request + requestId 调 theme.get、self.cards.list、self.card.mutate、kb.query、kb.getDoc、bus.pull、bus.ack。桥接不提供通知发送、文件上传或任意网络代理，不把 Token 放进页面。',
  '- 统一图表体验与风格标准：单指标趋势优先用 metric-trend 模具（内置 ECharts 主题化渲染）。local-bundle 或 remote-url 自定义页面需要画常用图表（line、area、bar、horizontal-bar、pie、donut）时，直接从工作台加载离线共享 SDK（ESM：/api/plugin-sdk/czero-chart.js，或 UMD：/api/plugin-sdk/czero-chart.umd.js，全局 CZeroChart），调用 createChart(el, specOrOption) 即可自动注册 czero-editorial 主题（无粗轴线、1px 细虚线网格、6px 圆角柱帽、平滑曲线、卡片毛玻璃 Tooltip、等宽数字）并监听 czero-plugin-bridge-v1 的 theme.tokens 同步明暗与 7 色色板；严禁自行打包第三方图表库、引外链 CDN、保留 ECharts 默认蓝绿配色、加 toolbox 工具条或硬编码浅色专用色。',
  '- builtin 为官方内核工作区，依赖已实现的 builtinKey，用户插件不可选。导航 primary / pack / hidden、来源和是否展示首页卡片都与运行模式独立。',
  '数据与兼容性',
  '- 自建清单在 my-space/plugins/<id>/plugin.json，按 Plugin v2 写 slots.bentoCards。启用状态和非敏感设置在 my-space/plugins/state.json，布局在 my-space/layout.json。卡片文件在 my-space/data/<id>/<dataFile>，仅 markdown-note 可用 .md，其他用 .json。插件和卡片 ID 用 1–64 位小写字母、数字和内部短横线，避开保留名及 core-、official-。升级保留 id、card.id、mold、dataFile、旧字段和旧事件类型，只加可选字段或默认值。修改已有数据前先备份。',
  '- 用 workbench_upsert_data 维护卡片。外部服务通过 POST /api/plugins/:id/ingest 写 cards 或 documents，分别需 cards:write:self、kb:write:self。知识库开启 slots.kb，文档放 my-space/kb/sources/<id>/，SQLite 为可重建索引。配置只用 slots.settingsSchema 非敏感字段，凭据由用户在工作台管理。不要跨目录读写其他插件。',
  '按需接通插件，先核对上下游的实际 dataType 和最小 permissions',
  '- slots.dataBus 示例 {"version":1,"produces":[{"dataType":"video.analysis"}],"consumes":[{"dataTypes":["media.video"],"fromPlugins":["my-collector"],"delivery":"pull","includeMedia":true}]}。crossPackLinks 仅描述联动。声明 produces 不会自动发事件。/ingest 的 documents[] 要有稳定 externalId、title、content 和匹配的 sourceType，新增或变更文档才产生 kb.ingested，单独更新卡片或上传媒体不会触发。',
  '- 消费端声明 events:consume，按需 kb:read，用 GET /api/plugins/:id/kb/query 或 /kb/docs/:docId 受限读取。订阅可用精确类型或 namespace.*。GET /api/plugins/:id/bus/events 按 cursor 分页，按 eventId 去重，处理成功后 POST /api/plugins/:id/bus/ack 提交 {"cursor":"返回的游标"}。每个插件共用一个确认位置，分类型拉取时别跨过未处理事件。historyGap 为真时先从知识库补齐。派生结果换新类型并带 parentEventId 或 derivedFromDocId 防环。',
  '- delivery 可选 pull、webhook、both。推送需 webhookPath（自身同源路径或本机回环地址），用插件 Token 验证 X-CZero-Bus-Signature，保留拉取补偿。纯卡片可由 Agent 查看 workbench_get_context 的 pendingDataBusTasks，声明订阅本身不会启动后台任务。',
  '- 大文件用 media:write:self 经 POST /api/plugins/:id/media 上传，保存在 my-space/media/<id>/，文档 mediaRefs 只传 media:// 引用。飞书同步已自动排除本机媒体。跨插件读取还需 media:read 和 includeMedia:true，遇到 404 降级到文字。',
  '通知按需启用',
  '- 主动推送需 notifications:send。外部服务用本插件 Token 调 POST /api/plugins/:id/notify，示例 {"title":"处理完成","body":"请查看结果","dedupeKey":"job-42","cooldownMs":60000}。可选 level 和 channels，遵循用户启用的 browser、desktop、bark、ntfy、feishu、wecom、dingtalk 渠道。检查投递结果，不默认强制推送。',
  '- 先核对 capabilities 的 features.persistentNotifications。支持时用 delayMs（毫秒，1 秒到 3650 天，30 天为 2592000000）和稳定的 scheduleId 预约，同一插件同 ID 表示改期。检查响应 scheduled 和 deliverAt。计划保存在本机 my-space/notifications/scheduled.sqlite，工作台重启后自动恢复并补发到期提醒，勿在每次启动时重复预约。GET 同路径查计划，DELETE /api/plugins/:id/notify/:scheduleId 取消。旧内核缺少该能力时不能依赖长期预约，应提示升级。'
].join('\n');
