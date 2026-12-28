---
name: create-hobby-pack
description: Create a zero-code custom hobby pack in my-space/custom-packs/ by mapping the user's niche interest onto the 8 standard molds via workbench_list_catalog and workbench_create_custom_pack.
---

# Create Hobby Pack Skill

Use this skill whenever a user asks to track a niche hobby or personal topic not covered by the 6 official packs (e.g., pour-over coffee, lure fishing, succulent care, film photography, exam prep, marathon training, vinyl collection).

## Core Principle

**Zero React edits.** NEVER modify `core/molds/`, `core/web/`, or `packs/`. Every custom hobby pack MUST be composed strictly from the **8 standard molds** and written into `my-space/custom-packs/<pack-id>.json` + `my-space/data/<pack-id>/`.

## Step-by-Step Workflow

### Step 1: Inspect the Mold & Pack Catalog
Call `workbench_list_catalog` (`{ section: "all" }`) to:
1. Check existing pack IDs so your new `id` does **not** collide with any `core-*`, `pack-*`, `installed`, or existing `custom` pack.
2. Review the exact `examplePayload` and `requiredFields` of the 8 standard molds:
   - `checklist-card` (`.json`): gear prep, step-by-step pre-session checks, shopping list.
   - `heatmap-streak` (`.json`): daily practice/session consistency grid.
   - `progress-ring` (`.json`): savings/hours/pages/milestones target ring or bar.
   - `recipe-steps` (`.json`): brewing recipes, training routines, propagation steps, darkroom workflows.
   - `metric-trend` (`.json`): extraction yield, pace, weight, score trend chart.
   - `gallery-shelf` (`.json`): coffee bean shelf, lure box, film stock collection, book/course shelf.
   - `countdown-alert` (`.json`): maintenance cycles, watering/fertilizing intervals, exam dates.
   - `markdown-note` (`.md` or `.json`): tasting notes, field logs, reflections, pinned quotes.

### Step 2: Map the Hobby onto 2–4 Cohesive Cards
Choose 2–4 complementary molds (1–2 marked `homeFeatured: true` so the Bento home stays uncluttered; the rest appear inside the Deep Cabin drawer):
- Example (*Pour-Over Coffee*):
  1. `bean-shelf` (`gallery-shelf`, `2x1`, `homeFeatured: true`)
  2. `brew-recipe` (`recipe-steps`, `2x2`, `homeFeatured: true`)
  3. `filter-stock` (`checklist-card`, `1x1`, `homeFeatured: false`)
  4. `tasting-notes` (`markdown-note`, `dataFile: "tasting-notes.md"`, `homeFeatured: false`)

### Step 3: Validate Naming & Extension Rules Before Calling MCP
- **`pack.id` & `card.id` & `item.id` (`safeId`)**: lowercase letters, digits, internal hyphens only (`^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`), e.g. `hobby-pour-over-coffee`.
- **`dataFile`**: `.md` is allowed **ONLY** when `mold === "markdown-note"`. All other 7 molds MUST use `.json`.
- **`accentToken`**: one of `coral | sage | amber | indigo | plum | teal | slate`.
- **`crossPackLinks`**: optional links to related packs (e.g., linking `hobby-coffee` -> `pack-finance` for bean budget).

### Step 4: Register via `workbench_create_custom_pack`
Call `workbench_create_custom_pack` with:
- `id`, `name`, `icon` (single emoji), `accentToken`, `description`, `crossPackLinks`
- `cards[]`: each containing `id`, `title`, `subtitle?`, `mold`, `dataFile?`, `defaultSize`, `homeFeatured`, and a schema-valid `initialData` payload.
- `enableImmediately: true` (default) so the pack is automatically added to `my-space/layout.json` and `bentoCards`.

If `workbench_create_custom_pack` returns a `VALIDATION_ERROR`, read the `issues` and `correctionHint` and fix the payload—no partial files are ever left on disk.

### Fallback (When MCP Is Not Mounted)
If MCP is unavailable:
1. Write `my-space/custom-packs/<pack-id>.json` conforming to `PackManifestSchema` (`category: "custom"`, `schemaVersion: "1.0.0"`, `cards` length `1..12`).
2. Write each card's initial payload under `my-space/data/<pack-id>/<dataFile>`.
3. Append `<pack-id>` to `enabledPacks` and add featured cards to `bentoCards` in `my-space/layout.json`.
4. The live server's file watcher will pick up the new pack and render it immediately with zero React edits.
