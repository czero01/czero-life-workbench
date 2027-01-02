---
name: upgrade-workbench
description: Perform a 4-step lossless upgrade of czero-life-workbench by snapshotting my-space/.backups/, updating core/packs/themes, running npm run migrate and npm run build, and verifying /api/health and /api/workbench.
---

# Upgrade Workbench Skill

Use this skill whenever the user asks to check for updates, upgrade `czero-life-workbench` to a newer version, or **start the workbench from an AI Agent with automatic latest-version check** without losing any personal data, layout choices, or custom hobby packs in `my-space/`.

## Fast Path: Signed Release Auto-Update (Recommended for Daily & AI Agent Startup)

For ZIP installs and clean `git clone` installs, prefer the built-in Ed25519-signed release updater:

```bash
npm run update   # Checks api.c-zero.site, verifies signature, creates fast upgrade snapshot in my-space/.backups/, applies & migrates
npm start        # Production startup also runs startup auto-update automatically before binding port 4310
```

- Pass `npm run update -- --force` if the user explicitly asks to update even when `autoUpdateEnabled` is disabled in Settings.
- Startup/CLI auto-update automatically skips when local Git source edits exist (`git-worktree-dirty`) and fails silently when offline.
- Pre-upgrade snapshots use lightweight `scope: 'upgrade'` mode (backing up `profile.json`, `layout.json`, `plugins/`, `custom-packs/`, `data/`, and core configs while leaving `my-space/kb/sources/`, `assets/`, `sync/`, and `chat-sessions.json` untouched in place), preventing slowdowns and AI Agent security-broker sensitive-read blocks.

## Core Safety Guarantee

`my-space/` is physically isolated and gitignored. Every upgrade MUST create a timestamped backup snapshot in `my-space/.backups/` **before** any migration or update runs.

## 4-Step Lossless Upgrade Protocol

### Step 1: Pre-Upgrade Snapshot Backup (`my-space/.backups/`)
Check whether `my-space/` exists. If it exists, take a safety snapshot **before** pulling or modifying repo files:
- Option A (Recommended): Run `npm run migrate` (every invocation of `migrate` automatically copies the full `my-space/` tree — excluding `.backups/` and `*.tmp-*` — into `my-space/.backups/<YYYYMMDD-HHmmss>/` before touching anything).
- Option B: Explicitly verify `my-space/.backups/` contains a fresh timestamped snapshot directory matching the current `my-space/` contents.
- If `my-space/` does not exist yet, note that `my-space.example/` is active in demo mode and proceed to Step 2.

### Step 2: Update `core/`, `packs/`, `themes/` & Dependencies
1. Inspect `git status` to confirm no unexpected local edits conflict with `core/`, `packs/`, or `themes/` (note that `my-space/`, `packs/installed/`, and `themes/installed/` are gitignored and preserved).
2. Update the repository (e.g., `git pull --ff-only` from the configured upstream remote if one is set, or apply the release update).
   - **NEVER** run `git push`.
   - **NEVER** delete `my-space/`, `packs/installed/`, or `themes/installed/`.
3. Install/sync dependencies:
   ```bash
   npm install
   ```

### Step 3: Run Lossless Schema Migration & Rebuild
1. Run the migrator (this creates a fresh pre-migration snapshot in `my-space/.backups/` and upgrades `profile.json` / `layout.json` while preserving unknown forward fields, `custom-packs/`, and `data/`):
   ```bash
   npm run migrate
   ```
   - Inspect the JSON summary (`status: "migrated"` or `"up-to-date"`, `backupDir`, `fileCount`).
   - If `my-space/` has not been initialized yet and `migrate` recommends `init:space`, run `npm run init:space` only if the user wants a local `my-space/` created.
2. Run typecheck and production build so `dist/server/` (including the compiled MCP entrypoint) and `dist/web/` are up to date:
   ```bash
   npm run typecheck
   npm run build
   ```
   *(Optional thorough check: `npm test` — all automated tests use temporary directories and never mutate `my-space/`.)*

### Step 4: Verify `/api/health` & `/api/workbench`
1. Start (or restart) the workbench server (`npm start` or an ephemeral port check such as `PORT=4310 npm start` / `PORT=0` in verification) and check both endpoints:
   - `GET /api/health` -> expects HTTP `200` with `{ "ok": true, ... }`
   - `GET /api/workbench` -> expects HTTP `200`, valid `profile`, `layout`, `activeTheme`, `packs`, and empty or non-fatal `warnings`.
2. If the user has an MCP client mounted (Codex, Claude Code, Cursor, WorkBuddy), remind them that `npm run build` refreshed `dist/server/core/mcp-server/index.js` in place (run `npm run mcp:config` if they need to inspect or re-copy the client config).
3. Summarize the backup path in `my-space/.backups/`, migration result, build status, and health check outcome to the user.
