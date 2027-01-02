# CLAUDE.md — Claude Code Guide for `czero-life-workbench` (v2.0)

Welcome to **`czero-life-workbench`** (C-Zero LifeOS v2.0 · 千人千面个人 AI 工作台 & 个人版贾维斯指挥舱). Use this guide when assisting the user in Claude Code (inside this repository or cross-directory with the `czero-workbench` MCP server mounted).

For beginner 3-minute onboarding and double-click installers, see [GETTING-STARTED.md](GETTING-STARTED.md).

---

## 1. Quick Setup for Claude Code

Requires **Node.js >= 22.5.0** (for native `node:sqlite` FTS5). Build the compiled Node ESM entrypoint and print the Claude Code config:

```bash
npm run setup -- --build
npm run mcp:config -- --client claude
```

- Project-local mount: copy the generated JSON into `.mcp.json` at the repo root.
- Global cross-folder mount: run the emitted `claude mcp add --scope user czero-workbench ...` command so the user can query their local KB, sync connectors, or log life updates from any directory.
- Run `npm run doctor` anytime to verify Node, `node:sqlite` FTS5, build artifacts, `.secrets` permissions, and local CLIs.
- **Starting the workbench for the user (Auto-Update First)**: Whenever the user asks Claude Code to start/launch the workbench, run `npm run update` (if available) and start via `npm start` (or `./start.command` / `start.bat`) rather than `npm run dev` — production startup automatically checks, pulls, verifies, and applies the latest signed release before listening on `127.0.0.1:4310` (while safely skipping dirty Git worktrees and never touching `my-space/.secrets/`). If port `4310` is already running an older version, check `/api/updater/status` and update/restart when safe.

---

## 2. Three-Layer Physical Isolation (Strict Rules)

| Layer | Paths | Rule for Claude Code |
|---|---|---|
| **Layer 1 · Kernel** | `core/` (`schema`, `migrator`, `kb`, `connectors`, `prompts`, `agent-bridge`, `scheduler`, `mcp-server`, `server`, `molds`, `theme-runtime`, `web`) | **DO NOT edit `core/`** for user data, connector config, theme switches, or new hobby packs. Only touch `core/` when explicitly developing/upgrading the workbench engine itself. |
| **Layer 2 · Assets** | `plugins/`, `themes/`, `connectors/` (plus gitignored `*/installed/`) | **Unified Plugin Spec v2 (`docs/PLUGIN-SPEC.md`)**: Built-in core board plugins (`core-focus`, `core-inbox`), official themes, and **6 official read-only KB connectors** live here. Third-party assets go ONLY into `plugins/installed/<id>/`, `themes/installed/<id>/`, or `connectors/installed/<id>/`. |
| **Layer 3 · User Space** | `my-space/` (gitignored; seeded from `my-space.example/`) | Personal profile, layout, user/Agent board plugins (`my-space/plugins/<id>/plugin.json` + `my-space/plugins/state.json`), card data (`my-space/data/<id>/`), `kb/`, `connectors/`, `.secrets/` (`0700`/`0600`), `.vault/`, and `.backups/` live here. NEVER leak `.secrets/` plaintext, NEVER overwrite `my-space/` without a snapshot, NEVER commit `my-space/` to Git, and NEVER run `git push` unless explicitly asked. |

### Mandatory Rebuild After Feature / Code Changes (Dev Preview Sync)

`C-Zero LifeOS Dev.app` and the local workbench server run compiled `dist/server/` and serve static `dist/web/` (not Vite HMR). After **every** session that modifies functional code, **always rebuild before ending the response** so the user can see the live result immediately:

- **Frontend / UI / CSS / Mold changes** (`core/web/`, `core/molds/`, `core/theme-runtime/`): run `npm run build:web` (or `npm run build`) and remind the user to press `Cmd + R` in `C-Zero LifeOS Dev.app`.
- **Backend / Shared / Schema / MCP / Mixed changes** (`core/server/`, `core/obsidian/`, `core/kb/`, `core/connectors/`, `core/plugins/`, `core/schema/`, `core/mcp-server/`, `scripts/`): run full `npm run build` and remind the user to restart `C-Zero LifeOS Dev.app` / local server so the new backend bundle loads.
- **Desktop Tauri native shell changes** (`desktop/src-tauri/`): run `npm run desktop:dev:install`.
- Skip rebuilding only for pure docs-only or test-only changes.

### Git Auto-Commit Rule (Mandatory)

After **every** Claude Code session that modifies repository code, tests, scripts, or tracked documentation, **automatically run a local `git commit`** before ending the response:

- Stage **only** the files modified in the current task (use explicit `git add <file...>` rather than `git add -A`).
- Never stage `my-space/`, `.secrets/`, `packs/installed/`, `themes/installed/`, `connectors/installed/`, or unrelated pre-existing changes.
- Write the commit message in **Chinese**, clearly describing the current changes (what changed and why).
- Skip committing when no tracked files were modified; **never** run `git push` unless explicitly instructed.
- **When explicitly asked to publish a new version or official plugin to the open-source repo**: You **MUST** read and execute `.codex/skills/publish-workbench-release/SKILL.md` so both `github` + `gitee` remotes AND the `admin.c-zero.site` / COS signed update distribution (`npm run release:publish` / `npm run release:plugin`) are updated and verified together.

---

## 3. Using the 11 Converged MCP Tools & 4 Native Prompts

Prefer the 11 MCP tools over direct disk writes whenever `czero-workbench` is mounted. Every tool validates via Zod before touching disk and pushes live updates to the browser via SSE:

1. **`workbench_get_context`** (`{ includeCards?, packIds? }`) — Profile, layout, active theme, enabled packs, synergy hints, `kbStats`, and `connectorHealthSummary`. Call first.
2. **`workbench_upsert_data`** (`{ packId, cardId, operation?: 'replace' | 'append' | 'merge' | 'toggle', payload }`) — Update card data files (`toggle` for `checklist-card` only; `append` unsupported on `progress-ring` & `recipe-steps`).
3. **`workbench_manage_layout`** (`{ activeTheme?, colorMode?, enablePacks?, disablePacks?, bentoCards?, updateCard?, profilePatch? }`) — Switch theme (including `jarvis-hud`), toggle `colorMode`, manage packs, arrange Bento cards, or patch `profile.json` (including `agentPreferences`).
4. **`workbench_create_custom_pack`** (`{ id, name, icon?, accentToken?, description, aesthetic?, crossPackLinks?, connectorRefs?, slots?, cards, enableImmediately?, autoPlaceOnBento? }`) — Registers a Unified v2 Board Plugin (`my-space/plugins/<id>/plugin.json`) supporting both 8-mold card boards and external system slots (`remote-url`, `kb`, `nav`, `settingsSchema`) with balanced Bento placement (`autoPlaceOnBento: true`).
5. **`workbench_list_catalog`** (`{ section?: 'all' | 'molds' | 'packs' | 'plugins' | 'themes' | 'connectors' | 'design-spec' }`) — Inspect 8 mold schemas/examples, canonical `moduleDesignSpec`, unified plugins, packs, themes, and connectors (secrets masked).
6. **`kb_search`** (`{ query, connectorIds?, sourceTypes?, author?, dateFrom?, dateTo?, tags?, limit? }`) — CJK bigram + BM25 search across local SQLite FTS5 knowledge base (emails, docs, local AI Agent logs, radar, chats, bills).
7. **`kb_get_doc`** (`{ docId, chunkRange?, includeContent? }`) — Read full canonical Markdown source & chunk context for verification.
8. **`connector_status`** (`{ connectorId? }`) — Check configured status, schedule, last sync stats, errors, and masked secret flags (**never** plaintext).
9. **`connector_sync`** (`{ connectorId, mode?: 'incremental' | 'full' }`) — Trigger read-only sync and ingest into the local SQLite FTS5 KB.
10. **`connector_discover`** (`{ includeExternalPresets? }`) — Read-only discovery of local Obsidian vaults, local docs/notes folders, local AI Agent logs (`codex`, `claude-code`, `opencode`, `antigravity`, `cursor`, `gemini-cli`), and curated external RSS presets (zero secrets).
11. **`connector_configure`** (`{ connectorId, enabled?, intervalMinutes?, settings, testAfterSave? }`) — Configure **non-secret** connector settings via MCP (strictly rejects any password/token/secret field with `SECRET_FIELD_FORBIDDEN`).

**Native MCP Prompts**: `knowledge-onboarding`, `hobby-crafting`, `full-zero-barrier-setup`, and `craft-single-module` are registered directly on the MCP server with live zero-pollution context hydration.

---

## 4. Fallback Direct `my-space/` File Format (Without MCP)

If MCP is unavailable, Claude Code may edit files inside `my-space/` directly (`chokidar` hot-reloads changes while ignoring `.backups/`, `.secrets/`, and `kb/index.sqlite*`):

- **IDs (`safeId`)**: `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`.
- **8 Molds**: `checklist-card`, `heatmap-streak`, `progress-ring`, `recipe-steps`, `metric-trend`, `gallery-shelf`, `countdown-alert`, `markdown-note`.
- **File extensions**: `.md` is valid **only** for `markdown-note`; all other 7 molds require `.json`.
- **Schema version**: `2.0.0` (lossless migration from `1.0.0` / `1.1.0` via `npm run migrate`).
- **Initialization**: Run `npm run setup` or `npm run init:space` rather than hand-crafting incomplete files.

---

## 5. Cross-Pack Synergy Rules

- **KB × Focus**: Surface high-priority follow-ups from emails/chats/docs into `core-focus` & `core-inbox`.
- **Fitness × Chef**: Match `pack-chef` recipes to `dailyCaloriesTarget`, `dailyProteinGramsTarget`, `dietaryRestrictions`, workout intensity, and `inStock` ingredients.
- **Chef × Finance**: Plan menus within `weeklyGroceryBudget` / `monthlyLivingBudget` and log expenses into `pack-finance`.
- **Travel × Pet**: Automatically include pet-care checklists for 2+ day trips when `pack-pet` is enabled or `hasPets === true`.
- **Learning × Focus**: Split `pack-learning` goals into 25-minute actionable tasks inside `core-focus`.

---

## 6. Built-in Workflow Skills (`.codex/skills/`)

- `onboarding-interview/SKILL.md` — Zero-barrier conversational onboarding (local KB/Agent-logs discovery, hobby customization, and live custom-module crafting).
- `create-hobby-pack/SKILL.md` — Zero-code, aesthetically unified custom hobby module creation following `moduleDesignSpec`.
- `install-theme-or-pack/SKILL.md` — Validating and installing external theme/pack directories.
- `upgrade-workbench/SKILL.md` — 4-step lossless upgrade (`snapshot` -> `update` -> `npm run migrate && npm run build` -> `verify`).
- `publish-workbench-release/SKILL.md` — Maintainer dual-channel release workflow (open-source `github` + `gitee` push + Ed25519-signed COS bundle sync to `admin.c-zero.site` / `api.c-zero.site` for both core workbench and official plugins).
- `connect-data-source/SKILL.md` — Auto-discovery, non-secret MCP configuration, secure wizard guidance, and initial sync across all 8 official read-only connectors.
- `kb-research/SKILL.md` — Multi-query cross-source research & source-cited synthesis via `kb_search` + `kb_get_doc`.
