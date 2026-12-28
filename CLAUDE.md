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

---

## 2. Three-Layer Physical Isolation (Strict Rules)

| Layer | Paths | Rule for Claude Code |
|---|---|---|
| **Layer 1 · Kernel** | `core/` (`schema`, `migrator`, `kb`, `connectors`, `agent-bridge`, `scheduler`, `mcp-server`, `server`, `molds`, `theme-runtime`, `web`) | **DO NOT edit `core/`** for user data, connector config, theme switches, or new hobby packs. Only touch `core/` when explicitly developing/upgrading the workbench engine itself. |
| **Layer 2 · Assets** | `packs/`, `themes/`, `connectors/` (plus gitignored `*/installed/`) | 4 core packs (incl. `core-jarvis`) + 6 official life packs + 5 official themes (incl. `jarvis-hud`) + 7 official read-only connectors live here. Third-party plugins go ONLY into `packs/installed/<id>/`, `themes/installed/<id>/`, or `connectors/installed/<id>/`. |
| **Layer 3 · User Space** | `my-space/` (gitignored; seeded from `my-space.example/`) | Personal profile, layout, custom packs, card data, `kb/`, `connectors/`, `inbox/chat-stream/`, `.secrets/` (`0700`/`0600`), and `.backups/` live here. NEVER leak `.secrets/` plaintext, NEVER overwrite `my-space/` without a snapshot, NEVER commit `my-space/` to Git, and NEVER run `git push` unless explicitly asked. |

### Git Auto-Commit Rule (Mandatory)

After **every** Claude Code session that modifies repository code, tests, scripts, or tracked documentation, **automatically run a local `git commit`** before ending the response:

- Stage **only** the files modified in the current task (use explicit `git add <file...>` rather than `git add -A`).
- Never stage `my-space/`, `.secrets/`, `packs/installed/`, `themes/installed/`, `connectors/installed/`, or unrelated pre-existing changes.
- Write the commit message in **Chinese**, clearly describing the current changes (what changed and why).
- Skip committing when no tracked files were modified; **never** run `git push` unless explicitly instructed.

---

## 3. Using the 9 Converged MCP Tools

Prefer the 9 MCP tools over direct disk writes whenever `czero-workbench` is mounted. Every tool validates via Zod before touching disk and pushes live updates to the browser via SSE:

1. **`workbench_get_context`** (`{ includeCards?, packIds? }`) — Profile, layout, active theme, enabled packs, synergy hints, `kbStats`, and `connectorHealthSummary`. Call first.
2. **`workbench_upsert_data`** (`{ packId, cardId, operation?: 'replace' | 'append' | 'merge' | 'toggle', payload }`) — Update card data files (`toggle` for `checklist-card` only; `append` unsupported on `progress-ring` & `recipe-steps`).
3. **`workbench_manage_layout`** (`{ activeTheme?, colorMode?, enablePacks?, disablePacks?, bentoCards?, updateCard?, profilePatch? }`) — Switch theme (including `jarvis-hud`), toggle `colorMode`, manage packs, arrange Bento cards, or patch `profile.json`.
4. **`workbench_create_custom_pack`** (`{ id, name, icon, accentToken?, description, crossPackLinks?, cards, enableImmediately? }`) — Zero-code niche hobby pack creation using the 8 standard molds.
5. **`workbench_list_catalog`** (`{ section?: 'all' | 'molds' | 'packs' | 'themes' | 'connectors' }`) — Inspect 8 mold schemas/examples, packs, themes, and connectors (secrets masked).
6. **`kb_search`** (`{ query, connectorIds?, sourceTypes?, author?, dateFrom?, dateTo?, tags?, limit? }`) — CJK bigram + BM25 search across local SQLite FTS5 knowledge base.
7. **`kb_get_doc`** (`{ docId, chunkRange?, includeContent? }`) — Read full canonical Markdown source & chunk context for verification.
8. **`connector_status`** (`{ connectorId? }`) — Check configured status, schedule, last sync stats, errors, and masked secret flags (**never** plaintext).
9. **`connector_sync`** (`{ connectorId, mode?: 'incremental' | 'full' }`) — Trigger read-only sync and ingest into the local SQLite FTS5 KB.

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

- **Jarvis × Focus**: Surface high-priority follow-ups from emails/chats/docs into `core-jarvis` & `core-focus`.
- **Fitness × Chef**: Match `pack-chef` recipes to `dailyCaloriesTarget`, `dailyProteinGramsTarget`, `dietaryRestrictions`, workout intensity, and `inStock` ingredients.
- **Chef × Finance**: Plan menus within `weeklyGroceryBudget` / `monthlyLivingBudget` and log expenses into `pack-finance`.
- **Travel × Pet**: Automatically include pet-care checklists for 2+ day trips when `pack-pet` is enabled or `hasPets === true`.
- **Learning × Focus**: Split `pack-learning` goals into 25-minute actionable tasks inside `core-focus`.

---

## 6. Built-in Workflow Skills (`.codex/skills/`)

- `onboarding-interview/SKILL.md` — 3-question conversational setup for new users.
- `create-hobby-pack/SKILL.md` — Zero-code custom hobby pack creation using the 8 molds.
- `install-theme-or-pack/SKILL.md` — Validating and installing external theme/pack directories.
- `upgrade-workbench/SKILL.md` — 4-step lossless upgrade (`snapshot` -> `update` -> `npm run migrate && npm run build` -> `verify`).
- `jarvis-briefing/SKILL.md` — Cross-source morning/evening briefing using `connector_status`, `kb_search`, and `workbench_upsert_data`.
- `connect-data-source/SKILL.md` — Guided configuration, connection testing, and initial sync for the 7 connectors.
- `kb-research/SKILL.md` — Multi-query cross-source research & source-cited synthesis via `kb_search` + `kb_get_doc`.
