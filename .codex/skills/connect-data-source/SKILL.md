---
name: connect-data-source
description: Guide a user step-by-step to configure, troubleshoot, test, and run the first incremental sync for any of the 7 official read-only connectors or external plugins in connectors/installed/.
---

# Connect Data Source Skill (对话式数据源接入助手)

Use this skill whenever the user wants to connect an email inbox, local notes folder, industry radar, creator account, Feishu/DingTalk/WeCom workspace, local chat stream, or calendar/bills — or troubleshoot a failing connector sync.

## Security & Compliance Redlines

1. **Secrets NEVER enter chat, KB, or `my-space/data/`**: Always instruct the user to enter passwords, IMAP auth codes, or API tokens ONLY inside the workbench **「连接器中心」分步引导向导** (which stores them in `my-space/.secrets/<connectorId>.json` with `0600` permissions and masks all API/MCP output).
2. **V1 is 100% read-only**: Reassure the user that connectors never send emails, post messages, or modify external accounts.
3. **Strict compliance boundary**: `chat-stream` is a neutral local intake (paste / archive import / `my-space/inbox/chat-stream/` watch folder / `127.0.0.1` loopback webhook). Community/third-party adapters live strictly in gitignored `connectors/installed/`.

## Step-by-Step Workflow

### Step 1: Audit Current Connector Status
Call:
- `connector_status` (`{}`) to inspect every connector's enabled state, last sync timestamp, document counts, and last error message.
- `workbench_list_catalog` (`{ section: "all" }`) if you need to confirm available connectors, packs, or themes.

### Step 2: Provide Targeted Beginner Setup Steps by Connector Family
Match the user's target source and give crisp, non-jargon Chinese steps:

- **`email-imap` (网易 163 / QQ / 企业邮 / Outlook / Gmail)**:
  - Remind them to use an **IMAP 授权码 (App Password)** — NEVER their login password!
  - **网易 163**：网页版邮箱 → 设置 → POP3/SMTP/IMAP → 开启「IMAP/SMTP 服务」→ 新增授权密码（复制 16 位授权码），主机预设选 `imap.163.com:993`（系统已自动内置 RFC 2971 `ID` 握手防拦截）。
  - **QQ 邮箱**：网页版设置 → 账号 → 开启 IMAP/SMTP 服务 → 短信验证生成 16 位授权码，预设选 `imap.qq.com:993`。
  - Recommend starting with `lookbackDays: 30` and noise filter enabled (skips OTP/verification codes).
- **`local-docs` (本地文档 / Obsidian / 微信读书 / Flomo)**:
  - Select 1–N local folder paths containing `.md`, `.txt`, `.pdf`, `.docx`, `.html`, `.csv`, or `.json`. Zero credentials required; incremental sync hashes files by `mtime + sha256`.
- **`industry-radar` (行业资讯雷达)**:
  - Add 3–6 domain keywords + optional RSS/Atom feed URLs. Runs locally with 0 AI tokens and deduplicates by URL/title hash.
- **`creator-accounts` (小红书 / 抖音 / B站 / 公众号)**:
  - Explain dual-track support: ① local `opencli` (reusing existing logged-in browser) if installed; ② zero-risk fallback by dropping Creator Studio CSV/JSON/Markdown exports into the configured folder.
- **`work-collab` (企业微信 / 飞书 / 钉钉)**:
  - Feishu/DingTalk: create a personal self-built app with read-only scopes for Docs/Calendar/Bot inbox.
  - **Enterprise WeChat (企业微信)**: clearly distinguish `standard-office` mode (docs/calendar/contacts/bot inbox) vs optional `enterprise-archive` (requires company-paid Session Archive + admin private key).
- **`chat-stream` (本地对话流)**:
  - Guide the user to paste merged-forward excerpts in the UI, drop exported `.html`/`.txt`/`.csv`/`.jsonl` files into `my-space/inbox/chat-stream/`, or send local JSON to `127.0.0.1` webhook.
- **`calendar-bills` (日历与微信/支付宝账单)**:
  - Point to exported `.ics` / CalDAV calendar or WeChat Pay / Alipay monthly bill CSV files (supports GB18030 & UTF-8 BOM natively).

### Step 3: Trigger First Sync & Verify Searchability
Once the user confirms they completed **「测试连接」** and saved the connector in the UI:
1. Call `connector_sync` (`{ connectorId, mode: "incremental" }`) and report exact `added` / `updated` / `skipped` counts.
2. Run a quick verification `kb_search` (`{ query: "<relevant keyword>", connectorIds: [connectorId], limit: 3 }`) to confirm chunks are indexed and searchable.
3. If `connector_sync` reports an error, translate the error into a concrete 1-line fix (e.g., expired auth code, wrong port/TLS, inaccessible directory path) and suggest running `npm run doctor` if environment checks are needed.
