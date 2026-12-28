---
name: jarvis-briefing
description: Synthesize a cross-source daily morning or evening briefing from the local knowledge base (emails, docs, industry radar, creator metrics, chat stream, calendar/bills) and update the core-jarvis and core-focus workbench cards via the 9 converged MCP tools.
---

# Jarvis Cross-Source Briefing Skill (跨源每日晨报技能)

Use this skill when the user asks for a daily morning/evening briefing ("生成今日晨报", "总结今天的重要情报", "帮我梳理跨源待办") or when the Tiered Scheduler triggers a quota-protected briefing run.

## Core Principles

1. **Zero-hallucination citations**: Every claim, amount, deadline, or action item MUST be backed by real snippets from `kb_search` / `kb_get_doc` or `workbench_get_context`. Always annotate source provenance (e.g., `[来源: 邮箱 · 12-27]` or `[doc:<docId>]`).
2. **Quota & noise discipline**: Do not re-sync everything blindly unless the user asks or a source is stale; keep `daily-briefing` concise, scannable, and action-oriented.
3. **Strict isolation**: Only mutate workbench cards through `workbench_upsert_data` (or `my-space/` files if MCP is unmounted). Never touch `core/` or read `my-space/.secrets/`.

## Step-by-Step Workflow

### Step 1: Inspect Workbench Context & Connector Health
Call in parallel:
- `workbench_get_context` (`{ includeCards: false }`) — inspect user profile, `crossPackConstraints`, active packs (verify `core-jarvis` and `core-focus`), and `kbStats`.
- `connector_status` (`{}`) — check which of the 7 data sources (`email-imap`, `local-docs`, `industry-radar`, `creator-accounts`, `work-collab`, `chat-stream`, `calendar-bills`) are connected, when they last synced, and whether any connector has errors.
- *(Optional)* Only if the user explicitly requests a fresh pull or a critical connector is stale, call `connector_sync` (`{ connectorId, mode: "incremental" }`).

### Step 2: Gather Recent Cross-Source Intelligence (`kb_search`)
Run 2–4 targeted `kb_search` calls filtered to the recent window (`dateFrom`: last 24–72 hours):
1. **Urgent replies & deadlines**: query terms like `"报价 合同 截止 回复 确认 会议 航班"` (`limit: 8`).
2. **Industry radar & creator signals**: query user's tracked keywords or filter by `connectorIds: ["industry-radar", "creator-accounts"]` (`limit: 6`).
3. **Schedule, bills & chat follow-ups**: filter by `connectorIds: ["calendar-bills", "chat-stream", "work-collab"]` (`limit: 6`).

### Step 3: Verify Critical Details (`kb_get_doc`)
For the top 2–4 highest-priority hits (e.g., client quotes, payment due dates, schedule changes), call `kb_get_doc` (`{ docId }`) to read full context so numbers, dates, and counterparties are 100% accurate.

### Step 4: Write Back to `core-jarvis` (and `core-focus`)
1. **Update `core-jarvis` / `daily-briefing`** (`markdown-note`, `operation: "replace"`):
   - Structure cleanly into:
     - `## 今日优先关注` (top 3 urgent items with deadlines & `[doc:<docId>]`)
     - `## 跨源情报摘要` (grouped by 邮箱/日程、本地文档/对话、行业雷达/自媒体)
     - `## 风险预警与连接器健康` (any overdue items, unusual bill spikes, or failed connector syncs)
   - Set `tags`, `mood`, `pinnedQuote`, and current `updatedAt`.
2. **Update `core-jarvis` / `cross-source-actions`** (`checklist-card`, `operation: "replace"` or `"merge"`):
   - Group into `urgent-today` (`priority: "high"`, with `due` & `meta` source tag) and `follow-up-queue` (`priority: "normal"` / `"low"`).
   - Ensure every group/item `id` matches `safeId` (lowercase letters, digits, internal hyphens only).
3. **Update `core-jarvis` / `kb-pulse`** (`metric-trend`, `operation: "append"`):
   - Append/upsert today's `MM-DD` point with today's new document count from `workbench_get_context` / `connector_status`.
4. **Promote Top Actions to `core-focus`** *(if `core-focus` is enabled and urgent tasks exist)*:
   - Use `workbench_upsert_data` on `packId: "core-focus"`, `cardId: "today-top3"`, `operation: "append"` (or suggest the top 1–2 items without wiping the user's personal focus list).

### Step 5: Summarize Concisely for the User
Reply with a 5-line executive digest highlighting what was updated on the workbench, key citations, and any connector needing attention.
