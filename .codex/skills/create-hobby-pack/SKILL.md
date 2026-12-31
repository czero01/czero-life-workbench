---
name: create-hobby-pack
description: Live-craft an aesthetically unified, zero-code board plugin in my-space/plugins/<id>/plugin.json adhering strictly to Plugin Spec v2 (docs/PLUGIN-SPEC.md) & moduleDesignSpec via workbench_list_catalog and workbench_create_custom_pack.
---

# Create Hobby Pack Skill (现场捏造统一审美独立模块)

Use this skill whenever a user asks to track a niche hobby, habit, or personal topic not covered by the 6 official packs (e.g., pour-over coffee, lure fishing, succulent care, film photography, podcast production, exam prep, marathon training, vinyl collection).

## Core Principle

**Zero React edits, Unified Plugin Spec v2 (`docs/PLUGIN-SPEC.md`) & Studio-Grade Aesthetics.** NEVER modify `core/molds/`, `core/web/`, or `plugins/`. Every user board MUST be registered as a unified v2 plugin in `my-space/plugins/<plugin-id>/plugin.json` + `my-space/data/<plugin-id>/` via MCP (supporting pure 8-mold card boards as well as optional `slots.workspace` external URL / `slots.kb` push capabilities).

## Step-by-Step Workflow

### Step 1: Inspect Catalog & Canonical Design Spec
Call `workbench_list_catalog({ section: "all" })` (or `{ section: "design-spec" }`) to:
1. Check existing pack IDs so your new `id` does **not** collide with any `core-*`, `pack-*`, `installed`, or existing `custom` pack (prefer `hobby-<slug>` or `custom-<slug>`).
2. Review `moduleDesignSpec` and the exact `examplePayload` & `requiredFields` of the 8 standard molds:
   - `gallery-shelf` (`.json`, `2x1`): bean shelf, film stock, lure box, gear locker, topic library.
   - `checklist-card` (`.json`, `1x1`/`2x1`): gear prep, restock list, episode release checklist.
   - `heatmap-streak` (`.json`, `1x1`/`2x1`): daily practice/session rhythm.
   - `progress-ring` (`.json`, `1x1`): goal ring or bar (budget, mileage, study hours).
   - `recipe-steps` (`.json`, `2x2`/`2x1`): brewing recipe, darkroom workflow, workout routine, SOP.
   - `metric-trend` (`.json`, `2x1`/`1x1`): pace, yield, temperature, score, budget trend.
   - `countdown-alert` (`.json`, `1x1`): watering/fertilizing cycle, race/exam countdown, maintenance interval.
   - `markdown-note` (`.md` or `.json`, `1x1`/`2x1`): tasting notes, field journal, reflections, pinned quote.

### Step 2: Apply Unified Aesthetic Grammar (`moduleDesignSpec`)
1. **Card Count & Bento Rhythm**: Compose **2–4 complementary cards**; mark ONLY **1–2 hero/core cards** with `homeFeatured: true` (keep extra detail cards in the Deep Cabin). Use a balanced `2x1` hero + `1x1` companion rhythm (`layoutPreset: "hero-first"` or `"balanced"`, `autoPlaceOnBento: true`).
2. **Unified Icon System & Optional Studio Image-Gen Continuation**:
   - **Always pass a curated semantic `icon` ID** from `moduleDesignSpec.iconSystem.curatedIcons` (24 icons: `photography`, `coffee`, `music`, `reading`, `coding`, `design`, `gaming`, `cycling`, `fitness`, `gardening`, `cooking`, `travel`, `finance`, `pets`, `writing`, `cinema`, `study`, `wellness`, `craft`, `analytics`, `calendar`, `collection`, `vault`, `podcast`; or universal fallback `"module"`). **Never pass raw OS emojis** as the primary icon.
   - **Optional Tier-1 Studio Clay Image-Gen (`iconAsset`)**: ONLY if your connected Agent natively provides an official image-generation tool (e.g., Antigravity / Codex image generation), you may generate a 1:1 (`512×512` or `1024×1024`) matte-clay miniature icon strictly following `moduleDesignSpec.iconSystem.imageGenStylePrompt`, save it as `.webp` (preferred) or `.png` (`<= 2 MiB`, raster-only; **NO `.svg`**, **NO external URL scraping**) inside `my-space/assets/pack-icons/<pack-id>.webp`, and pass **both** `icon` (curated fallback ID) and `iconAsset: "<pack-id>.webp"`. If no image-gen tool is available or generation fails, omit `iconAsset` and rely cleanly on the curated `icon` ID.
3. **Coherent Palette & Style**:
   - Pick semantic `accentToken` (`amber` coffee/baking, `sage` fitness/plants/outdoor, `indigo` study/code, `plum` photo/vinyl/pets, `teal` fishing/travel/meditation, `coral` creator/podcast/sprint, `slate` finance/minimal/gear).
   - Provide `aesthetic`: `{ style: "editorial" | "atelier" | "minimal" | "ledger" | "studio", badgeLabel: "<2-6 char label>", headerSubtitle: "<concise Chinese subtitle>", layoutPreset: "hero-first" | "balanced" | "compact-grid" }`.
4. **Crisp Chinese Microcopy & Tone Hierarchy**:
   - Pack `name`: 2–8 Chinese chars, editorial tone (no "自定义/模块/插件" jargon).
   - Each card: 2–8 char `title`, 2–6 char `eyebrow`, short `subtitle`, and balanced `tone` (at most ONE `"accent"` hero card per pack; others `"subtle"` or `"elevated"`).
5. **Starter Data, Synergy & Inter-Plugin DataBus (Mandatory When Building Producer/Consumer or Media Plugins)**:
   - Populate real user details if shared in chat; otherwise seed 1–3 realistic, domain-authentic Chinese starter entries (NEVER `"test"`, `"todo 1"`, `"示例数据"`).
   - Add meaningful `crossPackLinks` only when helpful (default `[]`).
   - **Cross-Plugin Data Interop & Local-Only Media (`docs/PLUGIN-SPEC.md` §6)**: End users do NOT see internal event plumbing (never clutter the UI with event routing screens), **but when creating plugins that hand off data/media (e.g., video collector → video analyzer/archiver)**, you MUST declare:
     - `slots.dataBus`: `{ version: 1, produces?: [{ dataType, description?, includesMedia? }], consumes?: [{ dataTypes, fromPlugins?, delivery?: "pull" | "webhook" | "both", webhookPath?, includeMedia? }] }` using standard namespaced `dataType`s (`media.video`, `media.audio`, `video.analysis`, `web.clip`).
     - Minimal `permissions`: add `"media:write:self"` for local media producers, or `"kb:read"`, `"media:read"`, `"events:consume"` for downstream consumers.
     - **Local-only large media rule & multi-device 404 fallback**: NEVER place `.mp4`/`.mov`/`.mp3`/large binary assets inside `my-space/data/` or `my-space/kb/sources/`; store them via `POST /api/plugins/:id/media` (`my-space/media/<id>/` → `media://<id>/<assetId>`, strictly excluded from Feishu Cloud Sync & snapshots by directory and file extension). Downstream consumers MUST treat `mediaRef` as local-optional (gracefully degrade to KB text & still `ack` cursor on `404 MEDIA_NOT_FOUND` on another device), prefer opaque `cursor` tokens, and pass `derivedFromDocId` / `parentEventId` with a distinct output `dataType` on `ingest` to prevent infinite loops.

### Step 3: Validate Naming & Extension Rules Before Calling MCP
- **`pack.id`, `card.id`, `item.id` (`safeId`)**: `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$`.
- **`dataFile`**: `.md` is allowed **ONLY** when `mold === "markdown-note"`. All other 7 molds MUST use `.json`.

### Step 4: Register via `workbench_create_custom_pack`
Call `workbench_create_custom_pack` with:
- `id`, `name`, `icon` (curated semantic ID from `moduleDesignSpec.iconSystem`, or `"module"` fallback), optional `iconAsset` (validated `.webp`/`.png`/`.jpg` filename inside `my-space/assets/pack-icons/`), `accentToken`, `description`, `aesthetic`, `crossPackLinks`
- `slots`: include `aiWritePrompts` (1–3 structured copy-ready write prompts stating exact `packId`, `cardId`, `operation`, and mold fields for external Agents) and `quickPrompts` (1–3 plain-Chinese Jarvis trigger prompts without MCP jargon). For custom `local-bundle` / `remote-url` UIs, trigger Jarvis exclusively through the unified substrate: `/api/plugin-sdk/czero-jarvis.js` (`CZeroJarvis.triggerJarvis` / `copyAiWritePrompt`), `czero-plugin-bridge-v1` `jarvis.trigger`, or deep link `#jarvis?prompt=...&packId=...&label=...`.
- `cards[]`: each with `id`, `title`, `eyebrow`, `subtitle`, `tone`, `mold`, `dataFile?`, `defaultSize`, `homeFeatured`, and schema-valid `initialData`.
- `enableImmediately: true` and `autoPlaceOnBento: true` so the new module immediately appears gracefully arranged on the Bento desk.

If `workbench_create_custom_pack` returns a `VALIDATION_ERROR`, read `issues` and `correctionHint` and fix the payload — no partial files are ever left on disk.

### Fallback (When MCP Is Not Mounted)
If MCP is unavailable:
1. Prefer calling `POST http://127.0.0.1:4310/api/plugins` (or compatible `POST /api/custom-packs`), OR write `my-space/plugins/<plugin-id>/plugin.json` conforming to `PluginManifestSchema` (`schemaVersion: "2.0.0"`, `slots.bentoCards` length `1..12` or `slots.workspace.kind: "remote-url"`).
2. Write each card's initial payload under `my-space/data/<plugin-id>/<dataFile>`.
3. Append `<plugin-id>` to `enabledPacks` and place featured cards into `bentoCards` in `my-space/layout.json`.
