---
name: connect-data-source
description: Auto-discover, conversationally configure non-secret connectors via MCP, guide secure secret-entry for credentialed connectors, and run the first verified incremental sync across all 8 official read-only connectors.
---

# Connect Data Source Skill (对话式数据源接入助手)

Use this skill whenever the user wants to connect Obsidian vaults, local notes/docs, local AI Agent conversation logs, external RSS/industry radar, email inboxes, creator accounts, Feishu/DingTalk/WeCom, local chat streams, or calendar/bills — or troubleshoot a failing connector sync.

## Security & Compliance Redlines

1. **Secrets NEVER enter chat, MCP tool arguments, KB, or `my-space/data/`**:
   - `connector_configure` ONLY accepts **non-secret** settings (`local-docs`, `agent-logs`, `industry-radar`, `calendar-bills` local paths, `chat-stream` non-secret flags) and explicitly rejects any secret/password/token field.
   - Always instruct the user to enter passwords, IMAP auth codes, or API tokens ONLY inside the workbench **「连接器中心」分步引导向导** (`my-space/.secrets/<connectorId>.json`, `0600` permissions, masked everywhere).
2. **100% read-only**: Reassure the user that connectors never send emails, modify source files, or upload private notes.
3. **Strict compliance boundary**: `agent-logs` and `local-docs` hard-exclude `.secrets/`, `auth.json`, `.env`, and auto-redact secret token patterns before indexing. Community/third-party adapters live strictly in gitignored `connectors/installed/`.

## Step-by-Step Workflow

### Step 1: Discover Local Sources & Audit Current Connector Status
Call:
- `connector_discover` (`{}`) to safely detect Obsidian vaults, local docs/notes folders, local AI Agent log directories (`codex`, `claude-code`, `opencode`, `antigravity`, `cursor`, `gemini-cli`), and curated external RSS feed presets.
- `connector_status` (`{}`) to inspect every connector's enabled state, existing settings, last sync timestamp, document counts, and last error message.

### Step 2: Configure Directly via MCP (Non-Secret Sources) or Guide Secure UI Wizard (Secret Sources)

#### A. Zero-Secret Sources — Agent Configures Directly via `connector_configure`!
- **`local-docs` (Obsidian / 本地文档 / 微信读书 / Flomo 导出)**:
  - Merge newly chosen paths with any existing `settings.directories` from `connector_status`.
  - Call `connector_configure({ connectorId: "local-docs", enabled: true, settings: { directories: [...] }, testAfterSave: true })`.
- **`agent-logs` (本地 AI 对话记录：Codex / Claude Code / OpenCode / Antigravity / Cursor)**:
  - Call `connector_configure({ connectorId: "agent-logs", enabled: true, settings: { sources: [...], directories: [...], redactSecrets: true }, testAfterSave: true })`.
  - Strips tool-call noise and redacts API keys / JWTs / Bearer tokens automatically.
- **`industry-radar` (行业资讯雷达 / 外部 RSS)**:
  - Pick from `connector_discover`'s `externalFeedPresets` (`ai-tech`, `design-product`, `indie-maker`, `finance-macro`) or user-requested topics.
  - Call `connector_configure({ connectorId: "industry-radar", enabled: true, settings: { keywords: [...], rssUrls: [...], matchMode: "all" }, testAfterSave: true })`.
- **`calendar-bills` (本地 .ics 日历与微信/支付宝账单目录)** & **`chat-stream` (本地对话导入/监控目录)**:
  - Non-secret local paths/flags may be configured via `connector_configure` (never pass `webhookToken` via MCP).

#### B. Credentialed Sources — Guide User to Secure UI Wizard
- **`email-imap` (网易 163 / QQ / 企业邮 / Outlook / Gmail)**:
  - Remind them to use an **IMAP 授权码 (App Password)** — NEVER their login password!
  - **网易 163**：设置 → POP3/SMTP/IMAP → 开启「IMAP/SMTP 服务」→ 新增授权密码（系统内置 RFC 2971 `ID` 握手防拦截）。
  - **QQ 邮箱**：设置 → 账号 → 开启 IMAP/SMTP 服务 → 短信验证生成 16 位授权码。
  - Recommend `lookbackDays: 30` and `skipNoise: true`.
- **`work-collab` (企业微信 / 飞书 / 钉钉)**:
  - Distinguish Feishu/DingTalk self-built read-only app vs Enterprise WeChat `standard-office` vs optional `enterprise-archive`.
- **`creator-accounts` (小红书 / 抖音 / B站 / 公众号)**:
  - Explain dual-track support: local `opencli` OR zero-risk Creator Studio CSV/JSON/Markdown export folder.

### Step 3: Trigger First Sync & Verify Searchability
1. Call `connector_sync({ connectorId, mode: "incremental" })` and report exact `added` / `updated` / `skipped` (and `filteredNoise`) counts.
2. Run a verification `kb_search({ query: "<relevant keyword>", connectorIds: [connectorId], limit: 3 })` to confirm chunks are indexed and searchable.
3. If `connector_sync` reports an error, translate it into a concrete 1-line fix and suggest `npm run doctor` if environment checks are needed.
