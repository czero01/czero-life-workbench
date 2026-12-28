---
name: install-theme-or-pack
description: Validate and install an external theme or lifestyle pack into themes/installed/ or packs/installed/, verify it with workbench_list_catalog, and activate it via workbench_manage_layout.
---

# Install Theme or Pack Skill

Use this skill when the user wants to import a community or add-on theme pack or lifestyle pack without modifying `core/` or touching their private `my-space/` data.

## Isolation Contract

- **External Packs** MUST be installed ONLY under: `packs/installed/<pack-id>/`
  - Required: `manifest.json`
  - Recommended: `defaults/<dataFile>` seed files
- **External Themes** MUST be installed ONLY under: `themes/installed/<theme-id>/`
  - Required: `theme.json` and stylesheet file (default `theme.css`)
- Both `packs/installed/*` and `themes/installed/*` are gitignored (except `.gitkeep`) so official repo pulls never conflict with installed add-ons.
- **NEVER** overwrite official `packs/<id>/` or `themes/<id>/` unless updating the official repo itself.

## Step-by-Step Workflow

### Step 1: Validate Before Installing
Inspect the incoming directory/files against the exact `core/schema/` contracts:

1. **ID Safety**: `<id>` MUST match `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$` and MUST NOT contain `..`, `/`, `\`, or spaces.
2. **If installing a Pack (`manifest.json`)**:
   - Required fields: `id`, `name`, `category` (`"official"` or `"custom"`), `icon`, `accentToken` (`coral|sage|amber|indigo|plum|teal|slate`), `description`, `cards` (`1..12` items).
   - Every `card.mold` MUST be one of the 8 standard molds (`checklist-card`, `heatmap-streak`, `progress-ring`, `recipe-steps`, `metric-trend`, `gallery-shelf`, `countdown-alert`, `markdown-note`).
   - `.md` `dataFile` is ONLY allowed when `mold === "markdown-note"`; all other molds MUST use `.json`.
   - Ensure `id` matches the target directory name `packs/installed/<id>/`.
3. **If installing a Theme (`theme.json` + stylesheet)**:
   - Required fields: `id`, `name`, `description`, `stylesheet` (regex `^[a-zA-Z0-9._-]+\.css$`, e.g. `theme.css`), and all 5 `dimensions`:
     - `palette.light` & `palette.dark` (`bgCanvas`, `bgSurface`, `bgSurfaceMuted`, `textPrimary`, `textSecondary`, `textMuted`, `borderSubtle`, `borderStrong`, `accentPrimary`, `accentContrast`, `backdropPattern`, and `packAccents.{coral,sage,amber,indigo,plum,teal,slate}`)
     - `typography` (`headingFont`, `bodyFont`, `monoFont`, `headingWeight`, `letterSpacingHeading`)
     - `surface` (`cardRadius`, `borderWidth`, `borderStyle`, `shadowLight`, `shadowDark`)
     - `controls` (`checkboxStyle`, `badgeStyle`, `dividerStyle`)
     - `motion` (`hoverTransform`, `transitionTiming`, `checkAnimation`)
   - Verify the referenced `stylesheet` file exists in the theme folder and uses `[data-theme="<id>"]` / `--cz-*` variables cleanly without unsafe external imports.

### Step 2: Place Files into the `installed/` Directory
Copy the validated pack or theme folder into:
- `packs/installed/<pack-id>/`
- or `themes/installed/<theme-id>/`

Do NOT modify `core/` or `my-space/` during file placement.

### Step 3: Verify Discovery via `workbench_list_catalog`
1. Call `workbench_list_catalog` (`{ section: "packs" }` or `{ section: "themes" }`) and confirm the newly installed `<id>` appears with `"source": "installed"`.
2. If it does not appear, check `manifest.json` / `theme.json` syntax and Zod schema constraints (`safeId`, required dimension keys, `.md` restriction).

### Step 4: Activate Safely via `workbench_manage_layout`
Ask or confirm if the user wants to activate immediately, then call `workbench_manage_layout`:
- For a **theme**: `{ activeTheme: "<theme-id>" }` (and optionally `colorMode: "light" | "dark" | "system"`).
  - Note: The live server serves `themes/installed/<theme-id>/<stylesheet>` automatically at `/api/themes/<theme-id>/stylesheet`.
- For a **pack**: `{ enablePacks: ["<pack-id>"] }`.
  - `workbench_manage_layout` automatically seeds missing `my-space/data/<pack-id>/` files from `defaults/` (or minimal mold defaults) and adds `homeFeatured` cards to `bentoCards`.

### Fallback (When MCP Is Not Mounted)
If MCP is unavailable, update `my-space/layout.json` (`activeTheme` or `enabledPacks`) and seed `my-space/data/<pack-id>/` from the pack's `defaults/` directory, or use the **「板块管理」** / theme selector directly in the web UI.
