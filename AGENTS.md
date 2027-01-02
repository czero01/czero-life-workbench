# AGENTS.md — C-Zero LifeOS v2.0 Workbench Operating Manual

This repository is **`czero-life-workbench`** (C-Zero LifeOS v2.0 · 千人千面个人 AI 工作台 & 个人版贾维斯指挥舱). Any local AI Agent (Antigravity, Codex, Claude Code, OpenCode, Cursor, WorkBuddy, Gemini CLI, DeepSeek Harness, etc.) operating in or connected to this workspace MUST follow the contracts below so user data and credentials stay safe, hot-reload works instantaneously, and future kernel upgrades remain 100% lossless.

For beginner 3-minute setup and double-click OS launchers, see [GETTING-STARTED.md](GETTING-STARTED.md).

---

## 1. Three-Layer Physical Isolation (Mandatory Boundary)

| Layer | Directory | Ownership & Mutability Rule |
|---|---|---|
| **Layer 1 · Stable Kernel** | `core/` (`schema`, `migrator`, `kb`, `connectors`, `prompts`, `agent-bridge`, `scheduler`, `mcp-server`, `server`, `molds`, `theme-runtime`, `web`) | **READ-ONLY for daily user operations.** NEVER edit `core/` when storing user data, configuring connectors/layout, changing themes, or creating a hobby pack. |
| **Layer 2 · Hot-Pluggable Assets** | `plugins/`, `themes/`, `connectors/` (plus gitignored `plugins/installed/`, `themes/installed/`, `connectors/installed/`) | **Unified Plugin Spec v2 (`docs/PLUGIN-SPEC.md`)**: ALL functional boards — including the 2 built-in core plugins (`core-focus`, `core-inbox`) — live in `plugins/<id>/plugin.json`, official themes live in `themes/`, and **6 official read-only KB harvesters** live in `connectors/`. External/community assets go ONLY in `plugins/installed/<id>/`, `themes/installed/<id>/`, or `connectors/installed/<id>/`. |
| **Layer 3 · Private User Space** | `my-space/` (gitignored; seeded from `my-space.example/`) | All user profile, layout, Agent/user-created board plugins (`my-space/plugins/<id>/plugin.json` + `my-space/plugins/state.json`), personal card data (`my-space/data/<id>/`), KB sources/index, connector configs/cursors, chat sessions, scheduler state, `.secrets/`, `.vault/`, and `.backups/` live here. |

**Hard Rules:**
- **NEVER** modify `core/` or `my-space.example/` to save personal data, credentials, or niche hobbies.
- **NEVER** leak, index, log, copy into `.backups/`, or return plaintext credentials from `my-space/.secrets/` (`0700` dir / `0600` files).
- **NEVER** delete or overwrite `my-space/` without first creating a snapshot or running `npm run migrate` (which automatically backs up `my-space/` to `my-space/.backups/<YYYYMMDD-HHmmss>/` while excluding `.secrets/` and `kb/index.sqlite*`).
- **NEVER** commit `my-space/`, `member-plugins/`, `plugins/installed/`, `themes/installed/`, or `connectors/installed/` to the open-source Git repo (all protected by `.gitignore`), and **NEVER** run `git push` unless explicitly instructed by the repository owner.
- **Closed-Source Member Plugins (`member-plugins/`)**: Paid/trial member plugins (`member-*`) live inside the gitignored nested independent private Git repo `member-plugins/`. When modifying files under `member-plugins/`, ALWAYS commit inside `member-plugins/` (`git -C member-plugins add/commit`) so they go strictly to the owner's private GitHub repository and NEVER enter the open-source repository or release bundle. Independent member-plugin publishing follows [`.agents/skills/publish-member-plugin/SKILL.md`](.agents/skills/publish-member-plugin/SKILL.md) (mirrored at [`.codex/skills/publish-member-plugin/SKILL.md`](.codex/skills/publish-member-plugin/SKILL.md)).

### Mandatory Rebuild After Feature / Code Changes (Dev Preview Sync)

Because `C-Zero LifeOS Dev.app` and the local workbench server run compiled output from `dist/server/` and serve static frontend bundles from `dist/web/` (rather than Vite HMR), **every AI session that modifies functional code MUST rebuild the corresponding artifacts before finishing the turn** so the user can immediately verify the live result:

1. **Frontend / UI / CSS / Mold changes** (`core/web/`, `core/molds/`, `core/theme-runtime/`, etc.): Run `npm run build:web` (or full `npm run build`), and tell the user they can press `Cmd + R` in `C-Zero LifeOS Dev.app` to see the updated UI immediately.
2. **Backend / Shared / Schema / MCP / Plugin-SDK / Mixed changes** (`core/server/`, `core/obsidian/`, `core/kb/`, `core/connectors/`, `core/plugins/`, `core/schema/`, `core/prompts/`, `core/mcp-server/`, `scripts/`, etc.): Run full `npm run build` (`build:server` + `build:web` + `build:plugin-sdk`). Since an already-running `dist/server` process caches Node modules in memory, also remind the user to restart `C-Zero LifeOS Dev.app` (or restart the local server) for backend changes to take effect.
3. **Desktop Tauri native shell changes** (`desktop/src-tauri/`): Rebuild the dev desktop app via `npm run desktop:dev:install`.
4. **Exception**: Skip rebuilding only for pure documentation-only or test-only edits that do not change runtime code or assets.

### Git Auto-Commit After Code Changes (Mandatory Workflow)

Every time an AI session modifies repository code, scripts, tests, or tracked documentation, **automatically create one local `git commit` before finishing the turn**:

1. **Scope**: Stage **only** the files changed for the current task (prefer explicit `git add <file...>` over `git add -A`). Do **not** bundle unrelated pre-existing uncommitted changes.
2. **Safety Check**: Verify with `git status` / `git diff --cached` that `my-space/`, `.secrets/`, `member-plugins/`, `plugins/installed/`, `themes/installed/`, `connectors/installed/`, and any credentials or private data are NOT staged.
3. **Commit Message (Chinese, Clear & Specific)**: Write the commit message in **Chinese**, clearly describing what was modified and why (e.g., `修复顶栏折叠状态下主题切换按钮错位问题` or `补充 AI 会话代码改动后自动提交中文 commit 规范`).
4. **No Empty Commits / No Auto-Push**: Skip committing if the session made no changes to tracked project files. **NEVER** run `git push` unless explicitly instructed by the user.

### Post-Change Open-Source Boundary Report (Only When Open-Source Repo Is Affected)

After code, plugin, or module changes in this workspace, silently verify via `git status` / `git check-ignore` whether **open-source repository content** (tracked files or non-ignored files that could enter the open-source repo/release bundle) was affected:
- **If open-source repo content WAS affected**: You **MUST** follow [`.agents/skills/post-change-boundary-report/SKILL.md`](.agents/skills/post-change-boundary-report/SKILL.md) (mirrored at [`.codex/skills/post-change-boundary-report/SKILL.md`](.codex/skills/post-change-boundary-report/SKILL.md)) and output a brief plain-Chinese boundary reminder (also noting any simultaneous private plugin changes, data storage paths, and Feishu Cloud sync status when applicable).
- **If ONLY local private plugins or user space were changed** (`plugins/installed/*`, `my-space/*`, or external directories outside this repo) with zero impact on the open-source repository: **stay silent and skip the boundary report** (do not remind the user unless asked).

### Official Release & Knowledge-Base Distribution Sync (Mandatory When Publishing)

Whenever the repository owner explicitly asks to **publish a new version to the open-source repository** or **publish/update an official plugin or board**, you **MUST** read and execute [`.codex/skills/publish-workbench-release/SKILL.md`](.codex/skills/publish-workbench-release/SKILL.md) (mirrored at [`.agents/skills/publish-workbench-release/SKILL.md`](.agents/skills/publish-workbench-release/SKILL.md)):
- **Three-Channel Lockstep (Default Full Release)**: NEVER push to GitHub/Gitee alone while forgetting domestic Tencent COS distribution! Every full workbench release MUST simultaneously update: (1) open-source Git remotes (`github` + `gitee` with `v<kernel>` and `desktop-v<shell>` tags + public GitHub Release); (2) domestic Tencent COS slim kernel hot-update (`npm run release:publish -- --desktop-slim` -> Ed25519 local signature -> `admin.c-zero.site/api/admin/workbench/releases`); and (3) domestic Tencent COS multi-platform desktop installers (`darwin-aarch64`, `darwin-x86_64`, `windows-x86_64` via `.github/workflows/desktop-release.yml` or fallback `npm run release:desktop` -> `admin.c-zero.site/api/admin/workbench/desktop-releases`), followed by live verification against both `https://api.c-zero.site/workbench/v1/check` and `https://api.c-zero.site/workbench/v1/desktop/latest` so `https://c-zero.site/workbench` serves all 3 platforms immediately.
- **Compatibility & Signing Guardrails**: Enforce `core-*` / `official-*` prefixes for official plugins, preserve existing `card.id` / `dataFile` / `mold` contracts and `.passthrough()` `2.x` schema compatibility, keep `~/.czero/release-signing-key.pem` matched with `core/updater/crypto.ts` (never overwrite with `--force`), verify GitHub Actions Secrets (`WORKBENCH_RELEASE_API_TOKEN`, `TAURI_SIGNING_PRIVATE_KEY`) before pushing `desktop-v*`, and never bundle `my-space/`, `.secrets/`, `member-plugins/`, or `*/installed/`.

---

## 2. Converged 11-Tool MCP Server & 4 Native Prompts (Primary Integration Mode)

When the `czero-workbench` MCP server is mounted (via the workbench's **one-click Agent Linker** in the Zero-Barrier Onboarding Studio / Settings, or `npm run mcp:config` for Antigravity, Codex, Claude Code, Cursor, WorkBuddy, OpenCode, and DeepSeek Harness), prefer calling its **11 protocol-level tools** instead of raw file edits. All 11 tools perform strict Zod validation before touching disk and trigger automatic browser SSE hot-reload:

1. **`workbench_get_context`** (`{ includeCards?: boolean, packIds?: string[] }`)
   - Reads `profile.json`, `layout.json`, active theme, enabled packs, compact card summaries, `crossPackSynergyHints`, `kbStats`, and `connectorHealthSummary`. Call **first** before planning briefings, meals, workouts, trips, budgets, or focus tasks.
2. **`workbench_upsert_data`** (`{ packId, cardId, operation?: 'replace' | 'append' | 'merge' | 'toggle', payload }`)
   - Writes validated data to `my-space/data/<packId>/<card.dataFile>` (JSON or `.md` with frontmatter).
   - `append` works on `checklist-card`, `heatmap-streak`, `metric-trend`, `gallery-shelf`, `countdown-alert`, and `markdown-note` (`progress-ring` & `recipe-steps` require `replace` or `merge`); `toggle` works on `checklist-card` only.
3. **`workbench_manage_layout`** (`{ activeTheme?, colorMode?, enablePacks?, disablePacks?, bentoCards?, updateCard?, profilePatch? }`)
   - Switches themes (`czero-editorial`, `cozy-journal`, `obsidian-glass`, `teenage-synth`, `jarvis-hud`, or installed themes), `colorMode` (`light` | `dark` | `system`), enables/disables packs (`>= 1` pack must remain enabled), arranges Bento cards (`1x1` | `2x1` | `2x2`), or patches `profile.json` (including `agentPreferences`). Automatically seeds missing `data/<packId>/` defaults.
4. **`workbench_create_custom_pack`** (`{ id, name, icon?, accentToken?, description, aesthetic?, crossPackLinks?, connectorRefs?, slots?, cards, enableImmediately?, autoPlaceOnBento? }`)
   - Dynamically registers a **Unified v2 Board Plugin** (`docs/PLUGIN-SPEC.md`) into `my-space/plugins/<id>/plugin.json` + `my-space/plugins/state.json` + `my-space/data/<id>/*` — **zero React code changes required**. Supports pure 8-mold card boards (`slots.workspace.kind = "molds"`) as well as external system integrations (`slots.workspace.kind = "remote-url"`, `slots.kb`, `slots.nav`, `slots.settingsSchema`), harmonizing `aesthetic` and balanced Bento home placement (`autoPlaceOnBento: true`).
5. **`workbench_list_catalog`** (`{ section?: 'all' | 'molds' | 'packs' | 'plugins' | 'themes' | 'connectors' | 'design-spec' }`)
   - Lists schemas & example payloads for all 8 molds, the canonical `moduleDesignSpec`, all available unified plugins (`core`, `official`, `installed`, `registered`), projected card packs, themes, and connectors (secrets strictly masked).
6. **`kb_search`** (`{ query, connectorIds?, sourceTypes?, author?, dateFrom?, dateTo?, tags?, tagMatch?, limit?, offset?, maxChunksPerDoc? }`)
   - Searches the local `node:sqlite` FTS5 knowledge base (CJK unigram+bigram + BM25) across synced emails, local docs, local AI Agent conversation logs, industry radar, collab notes, and bills.
7. **`kb_get_doc`** (`{ docId, chunkRange?, includeContent? }`)
   - Retrieves full canonical Markdown content, metadata, and chunks for source verification.
8. **`connector_status`** (`{ connectorId? }`)
   - Inspects configured state, sync schedules, last sync timestamps/stats, errors, and masked secret indicators (**never** plaintext secrets).
9. **`connector_sync`** (`{ connectorId, mode?: 'incremental' | 'full' }`)
   - Runs a read-only incremental or full sync for a configured connector and ingests fetched documents into the local SQLite FTS5 knowledge base (0 AI tokens).
10. **`connector_discover`** (`{ includeExternalPresets?: boolean }`)
    - Strictly read-only local discovery of Obsidian vaults (`obsidian.json` + iCloud + Documents), local docs/notes folders, local AI Agent conversation log directories (`codex`, `claude-code`, `opencode`, `antigravity`, `cursor`, `gemini-cli`), and curated zero-key external RSS feed presets (**zero** secret access).
11. **`connector_configure`** (`{ connectorId, enabled?, intervalMinutes?, settings, testAfterSave? }`)
    - Validates and saves **non-secret** connector settings (`local-docs` paths, `agent-logs` sources/paths, `industry-radar` keywords/feeds, etc.) and optionally runs a read-only connection test. **Explicitly rejects any secret/password/token field (`SECRET_FIELD_FORBIDDEN`)** so credentials remain strictly isolated inside the UI wizard & `my-space/.secrets/`.

**Native MCP Prompts (`listPrompts` / `getPrompt`)**:
The server also exposes 4 context-hydrated Chinese playbook prompts directly to MCP clients (Antigravity, Codex, Claude Code, Cursor, WorkBuddy, OpenCode):
- `knowledge-onboarding` — Conversational onboarding of Obsidian, local docs, local Agent logs (`agent-logs`), and external RSS radar.
- `hobby-crafting` — Conversational hobby setup (enabling official packs + live-crafting aesthetically unified custom modules).
- `full-zero-barrier-setup` — End-to-end zero-barrier onboarding combining knowledge ingestion, module crafting, and profile setup.
- `craft-single-module` — Focused live creation of a single custom module following `moduleDesignSpec`.

---

## 3. Fallback Direct `my-space/` File Rules (When MCP Is Not Mounted)

If the user's client does not have the MCP server mounted, the live web server (`chokidar` watcher on `my-space/`, explicitly ignoring `.backups/`, `.secrets/`, and `kb/index.sqlite*`) still hot-reloads direct edits inside `my-space/`. Strictly obey these format contracts:

1. **IDs & Filenames**:
   - All `id`, `packId`, `cardId`, `group.id`, `item.id`, `event.id` values MUST match `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`.
   - `dataFile` MUST match `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}\.(json|md)$`.
   - **`.md` extension is ONLY allowed when `mold === "markdown-note"`.** All other 7 molds MUST use `.json`.
2. **8 Standard Molds (`core/schema/molds.ts`)**:
   - `checklist-card`, `heatmap-streak`, `progress-ring`, `recipe-steps`, `metric-trend`, `gallery-shelf`, `countdown-alert`, `markdown-note`.
3. **`profile.json` & `layout.json` (`schemaVersion: "2.0.0"`, backward-compatible with `1.0.0` / `1.1.0`)**:
   - If `my-space/` is not initialized yet, run `npm run setup` or `npm run init:space` first.
   - Keep `layout.json` `enabledPacks` non-empty (`>= 1`) and ensure every entry in `bentoCards` references an existing `packId` and `cardId`.
4. **User / Agent Board Plugins (`my-space/plugins/<plugin-id>/plugin.json`)**:
   - Every board is a Unified v2 Plugin (`schemaVersion: "2.0.0"`, see [`docs/PLUGIN-SPEC.md`](docs/PLUGIN-SPEC.md)). Pure card boards use `slots.workspace.kind = "molds"` and `slots.bentoCards` (`1..12` cards in the 8 standard molds); external system integrations configure `slots.workspace.kind = "remote-url"` and optional `slots.kb` / `slots.dataBus` / `slots.settingsSchema`. Runtime state lives separately in `my-space/plugins/state.json`. Legacy `my-space/custom-packs/*.json` files are automatically migrated via `npm run migrate`.
   - **Inter-Plugin DataBus & Local-Only Media (`docs/PLUGIN-SPEC.md` §6 & `docs/PLUGIN-ARCHITECTURE-AND-EVOLUTION.md`)**: Internal event distribution stays invisible to end users, but plugin creators MUST declare `slots.dataBus` (`produces` / `consumes` with canonical `dataType`s like `media.video` → `video.analysis`) and minimal scoped `permissions` (`media:write:self`, `media:read`, `kb:read`, `events:consume`) instead of hardcoding plugin-to-plugin coupling. Large media files MUST be stored exclusively in the local media store (`my-space/media/<plugin-id>/` via `POST /api/plugins/:id/media` → `media://<plugin-id>/<assetId>`) and are strictly excluded from Feishu Cloud Sync (by directory and file-type exclusion list in `core/sync/exclusions.ts`), pre-upgrade backups, and live file watchers.
   - **Long-Term Kernel Upgrade Guardrails (`docs/PLUGIN-ARCHITECTURE-AND-EVOLUTION.md` §3)**: (1) NEVER add new required fields without defaults or break existing field names in the 8 standard molds (`core/schema/molds.ts`); (2) NEVER add generic user-domain words into `RESERVED_PLUGIN_IDS` that could hide existing user plugins on upgrade (use `core-*` / `official-*` prefixes for new official boards); (3) NEVER break frozen `Plugin HTTP Contract v1` (`core/plugins/contract.ts`) or introduce native C++ addons into the workbench kernel.
5. **Knowledge Base, Connectors & Agent Preferences (`my-space/kb/`, `my-space/connectors/`, `my-space/.secrets/`)**:
   - Canonical Markdown documents live in `my-space/kb/sources/<connectorId>/<YYYY-MM>/<docId>.md`; `my-space/kb/index.sqlite` is fully rebuildable via `npm run kb:reindex`.
   - Local AI Agent preferences (`defaultAdapter`, `defaultModels`, `linkedAgents`) live in `my-space/profile.json` under optional `agentPreferences`.
   - Secrets live exclusively in `my-space/.secrets/<connectorId>.json` (`0600`) and are NEVER read into prompts, `agent-logs`, or indexes.

---

## 4. Cross-Pack Synergy Rules

Always inspect `crossPackConstraints`, enabled packs, and KB freshness (via `workbench_get_context`) and apply these synergies automatically:

1. **KB × Focus (`kb_search` × `core-focus`)**:
   - Promote urgent follow-ups discovered across email, chat streams, and collab notes into `core-focus/today-top3` (and notes into `core-inbox/quick-inbox`) with source citations (`docId`).
2. **Fitness × Chef (`pack-fitness` × `pack-chef`)**:
   - Respect `dailyCaloriesTarget`, `dailyProteinGramsTarget`, `dietaryRestrictions`, workout status, and `inStock` ingredients.
3. **Chef × Finance (`pack-chef` × `pack-finance`)**:
   - Respect `weeklyGroceryBudget` / `monthlyLivingBudget` and reconcile grocery spending / imported bills.
4. **Travel × Pet (`pack-travel` × `pack-pet`)**:
   - For trips of **2+ days** when `pack-pet` is enabled or `hasPets === true`, automatically append a dedicated pet-care group to travel checklists.
5. **Learning × Focus (`pack-learning` × `core-focus`)**:
   - Break long-term study/reading goals into concrete 25-minute daily action items inside `core-focus` (`today-top3`).

---

## 5. Built-in Skills (`.codex/skills/`)

- **First-time setup / onboarding**: `.codex/skills/onboarding-interview/SKILL.md`
- **New niche hobby pack**: `.codex/skills/create-hobby-pack/SKILL.md`
- **Install external theme or pack**: `.codex/skills/install-theme-or-pack/SKILL.md`
- **Upgrade workbench safely**: `.codex/skills/upgrade-workbench/SKILL.md`
- **Publish open-source release & sync KB backend distribution (Maintainer)**: `.codex/skills/publish-workbench-release/SKILL.md` (mirrored at `.agents/skills/publish-workbench-release/SKILL.md`)
- **Publish closed-source member plugin (`member-*`, Maintainer)**: `.codex/skills/publish-member-plugin/SKILL.md` (mirrored at `.agents/skills/publish-member-plugin/SKILL.md`)
- **Post-change open-source boundary report (only when open-source repo files are affected)**: `.codex/skills/post-change-boundary-report/SKILL.md` (mirrored at `.agents/skills/post-change-boundary-report/SKILL.md`)
- **Connect & sync data sources**: `.codex/skills/connect-data-source/SKILL.md`
- **Cross-source KB deep research**: `.codex/skills/kb-research/SKILL.md`

---

## 6. Essential CLI Commands, AI Agent Startup Auto-Update & Zero-Barrier Launchers

### Mandatory AI Agent Startup Protocol (Auto-Update Before Launch)

Whenever the user asks an AI Agent (Antigravity, Codex, Claude Code, OpenCode, Cursor, WorkBuddy, Gemini CLI, DeepSeek Harness, etc.) to **start, launch, or restart** `czero-life-workbench`:

1. **Pull & Apply Latest Release First**:
   - Prefer `npm start` (or `./start.command` on macOS/Linux, `start.bat` on Windows). The production server (`core/server/index.ts`) now **automatically checks, pulls, Ed25519-verifies, fast-snapshots, and applies the latest compatible release before binding port `4310`** (fail-silent when offline; skips cleanly if the user disabled auto-update or has dirty local Git source edits).
   - You can also run `npm run update` (`node dist/server/scripts/auto-update.js`, supports `--json` / `--force`) explicitly before launching to verify and apply updates first.
   - **Do NOT use `npm run dev` for normal user launches** (it sets `CZERO_DEV_MODE=1` and disables startup auto-update); reserve `npm run dev` strictly for kernel development.
   - If an older instance is **already running** on port `4310`, check `GET /api/updater/status`; if a newer compatible version is available and safe to apply, update or restart via `npm start` so the user gets the latest release.
   - For legacy installs that predate `npm run update` (clean Git clones only): safely pull with `git pull --ff-only && npm install && npm run build` (NEVER overwrite dirty working trees and NEVER touch `my-space/` or `.secrets/`).
2. **Fast, Broker-Safe Pre-Upgrade Snapshot**:
   - Kernel updates use lightweight `scope: 'upgrade'` snapshots (`core/migrator/snapshot.ts`) that back up `profile.json`, `layout.json`, `plugins/`, `custom-packs/`, `data/`, and core configs while leaving `my-space/kb/sources/`, `assets/`, `sync/`, and `chat-sessions.json` untouched in place — avoiding multi-minute hangs and AI Agent security-broker sensitive-read blocks.

- **One-click OS launchers**: `./install.sh` + `./start.command` (macOS/Linux), `install.bat` + `start.bat` (Windows)
- `npm run update` — Check, download, verify Ed25519 signature, fast-snapshot, and apply the latest signed release before starting (`--force` / `--json` / `--offline` supported)
- `npm run setup` — Beginner 5-step guided setup (Node >= 22.5 check, `my-space/` v2 dirs, build check, local CLI detection)
- `npm run doctor` — Live environment & workbench health diagnostics (`--json` supported)
- `npm run init:space` — Seed `my-space/` from `my-space.example/` (non-destructive unless `-- --force`)
- `npm run migrate` — Snapshot `my-space/.backups/` (excluding `.secrets` & SQLite WAL) and losslessly migrate schemas (`1.0.0 -> 1.1.0 -> 2.0.0`)
- `npm run kb:reindex` — Rebuild `my-space/kb/index.sqlite` FTS5 index from canonical Markdown files
- `npm run build` — Build server (`dist/server/`) and frontend (`dist/web/`)
- `npm run dev` — Run live backend (`core/server/index.ts`) + Vite dev server concurrently (kernel dev mode; startup auto-update disabled)
- `npm start` — Run supervised production server (auto-checks & applies latest release on startup before listening on `127.0.0.1:4310`)
- `npm run mcp:config` — Print copy-pasteable MCP configs for Antigravity, Codex, Claude Code, Cursor, WorkBuddy, OpenCode, and DeepSeek Harness
- **Zero-Barrier Onboarding Studio (`#onboarding` in Web UI)**: Auto-detects local CLI + GUI Agents, one-click links MCP + default model, and drives conversational KB onboarding & live custom-module crafting without manual config files.
- `npm run typecheck` & `npm test` — Verify TypeScript and full Vitest suite
