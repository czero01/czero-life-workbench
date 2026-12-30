---
name: onboarding-interview
description: Run a zero-barrier conversational onboarding to connect local knowledge bases, agent logs, external feeds, and personalized/live-crafted hobby modules in my-space/ via MCP.
---

# Onboarding Interview Skill (零门槛对话式开箱编排)

Use this skill when a user is setting up `czero-life-workbench` for the first time, has an empty or demo `my-space/`, or asks to onboard their knowledge base and personalize their workbench through conversation.

## Goal

Eliminate cold-start blank screens and manual config forms by completing onboarding in **2–3 warm conversational steps**:
1. **Auto-discover & wire local knowledge sources** (Obsidian vaults, local docs/notes, local AI Agent conversation logs, curated external RSS feeds) via MCP without making the user touch any config UI.
2. **Activate 2–3 matching official packs OR live-craft brand-new custom modules** adhering to the unified aesthetic design spec (`moduleDesignSpec`).
3. **Personalize desk greeting, real starter data, and `crossPackConstraints`** in `my-space/`.

## Step-by-Step Workflow

### Step 1: Inspect Current State, Local Discovery & Catalog
1. If MCP is mounted, call:
   - `workbench_get_context` (`{ includeCards: false }`) to check space initialization, enabled packs, and KB stats.
   - `connector_discover` (`{}`) and `connector_status` (`{}`) to inspect discovered Obsidian vaults, local docs folders, local AI Agent logs (`codex` / `claude-code` / `opencode` / `antigravity` / `cursor`), and starter RSS feed presets.
   - `workbench_list_catalog` (`{ section: "all" }`) to confirm official packs, 8 standard molds, and `moduleDesignSpec`.
2. If MCP is NOT mounted, inspect `my-space/` directly (run `npm run init:space` only if a full demo baseline is explicitly desired).

### Step 2: Phase A — Conversational Knowledge Base & External Feeds Onboarding
Present the discovered local sources in 3–5 concise Chinese lines and ask which ones to connect (or connect immediately if the user already specified):
- **Obsidian / Local Docs** → call `connector_configure({ connectorId: "local-docs", enabled: true, settings: { directories: [...] }, testAfterSave: true })` (merge with existing `directories` from `connector_status` so nothing is overwritten).
- **Local AI Agent Logs** → call `connector_configure({ connectorId: "agent-logs", enabled: true, settings: { sources: [...], directories: [...], redactSecrets: true }, testAfterSave: true })`.
- **External Info Radar** → call `connector_configure({ connectorId: "industry-radar", enabled: true, settings: { keywords: [...], rssUrls: [...], matchMode: "all" }, testAfterSave: true })`.
- Immediately call `connector_sync({ connectorId, mode: "incremental" })` and verify with `kb_search`.
- **Security Redline**: NEVER ask for or pass passwords, IMAP auth codes, or API tokens in chat or `connector_configure`. For secret-bearing connectors (`email-imap`, `work-collab`), politely direct the user to the workbench **「连接器中心」** secure wizard (`my-space/.secrets/` `0600`).

### Step 3: Phase B — Hobby Customization & Live Module Crafting
Ask in plain Chinese: 「你平时有哪些热爱、想坚持的习惯，或最近在推进的个人小项目？」
- **Matching official packs** (`pack-fitness`, `pack-chef`, `pack-learning`, `pack-finance`, `pack-pet`, `pack-travel`): enable 2–3 focused packs via `workbench_manage_layout` and populate real starter data via `workbench_upsert_data`.
- **Unlisted niche hobbies / custom themes** (e.g. pour-over coffee, film photography, lure fishing, podcasting, cycling): **live-craft a brand-new independent module** via `workbench_create_custom_pack` (`enableImmediately: true`, `autoPlaceOnBento: true`) following `moduleDesignSpec` (2–4 complementary molds, `aesthetic` metadata, `eyebrow` + balanced `tone`, `2x1` hero + `1x1` companion Bento rhythm, meaningful `crossPackLinks`).

### Step 4: Phase C — Personalize Greeting & Real Initial Data
Call `workbench_manage_layout` with `profilePatch`:
- `nickname`, `greeting`, `todayInsight`, `lifeTags`
- `crossPackConstraints` (`dailyCaloriesTarget`, `dailyProteinGramsTarget`, `weeklyGroceryBudget`, `monthlyLivingBudget`, `dietaryRestrictions`, `hasPets`, `petNames`, `notes`).
Populate `core-focus/today-top3` and selected packs with real user priorities via `workbench_upsert_data`.

### Fallback (When MCP Is Not Mounted)
If MCP tools are unavailable:
1. Run `npm run init:space` if `my-space/` does not exist yet.
2. Edit `my-space/profile.json`, `my-space/layout.json`, and `my-space/data/<pack-id>/<dataFile>` directly in valid UTF-8 JSON / Markdown with frontmatter.
3. Keep `enabledPacks` non-empty and verify every `bentoCards` entry matches an enabled `packId` and valid `cardId`.
4. Never edit `core/` or `my-space.example/`.

### Step 5: Confirm Live Preview
Remind the user that every change hot-reloads immediately in the workbench UI (`http://127.0.0.1:4310`), and suggest 2 concrete questions they can ask Jarvis right away against their newly synced knowledge base.
