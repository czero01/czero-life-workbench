---
name: onboarding-interview
description: Run a 3-question conversational interview to set up a personalized C-Zero LifeOS workbench in my-space/ with 2-3 selected packs, initial real-life data, and a preferred greeting.
---

# Onboarding Interview Skill

Use this skill when a user is setting up `czero-life-workbench` for the first time, has an empty or demo `my-space/`, or asks to personalize their workbench from scratch.

## Goal

Eliminate cold-start blank screens by completing setup in **3 short conversational questions**, activating **2–3 focused lifestyle packs** alongside the core base (`core-focus`, `core-inbox`, `core-review`), and populating real initial data in `my-space/`.

## Step-by-Step Workflow

### Step 1: Inspect Current State & Available Catalog
1. If MCP is mounted, call:
   - `workbench_get_context` (`{ includeCards: false }`) to check whether `my-space/` is initialized.
   - `workbench_list_catalog` (`{ section: "all" }`) to confirm available packs.
2. If MCP is NOT mounted, inspect `my-space/` directly. If `my-space/profile.json` does not exist yet and you want a full demo baseline first, run:
   ```bash
   npm run init:space
   ```
   (Or let `workbench_manage_layout` auto-seed minimal `my-space/` files after the interview.)

### Step 2: Conduct the 3-Question Micro-Interview (Ask Together or Sequentially in Plain Language)
Keep the tone warm, concise, and free of technical jargon:
1. **Pick 2–3 Lifestyle Packs** (keep the Bento home clean, never overload with all 6 at once unless requested):
   - `pack-fitness` (健身减脂活力包)
   - `pack-chef` (每日私厨与清库存)
   - `pack-learning` (阅读观影与充电)
   - `pack-finance` (攒钱记账与心愿单)
   - `pack-pet` (铲屎官养宠包)
   - `pack-travel` (旅行户外与周末)
   - *(If the user mentions an unlisted niche hobby like pour-over coffee or fishing, note it and use `create-hobby-pack` right after onboarding.)*
2. **Capture 1–2 Real Current Details** to seed realistic starting cards & `crossPackConstraints`:
   - Concrete current context (e.g., what is in the fridge tonight, pet name & next deworming date, target daily calories, weekly grocery budget, wishlist savings goal, or a book/film currently in progress)
3. **Choose a nickname and greeting** for the desk.

### Step 3: Apply Layout and Profile via MCP
Call `workbench_manage_layout` once you have the user's answers. The workbench uses a single C-Zero appearance.
- Set `enabledPacks` to `["core-focus", "core-inbox", "core-review", ...selectedOfficialPacks]`.
- Set `profilePatch`:
  - `nickname`, `greeting`, `todayInsight`, `lifeTags`
  - `crossPackConstraints` (`dailyCaloriesTarget`, `dailyProteinGramsTarget`, `weeklyGroceryBudget`, `monthlyLivingBudget`, `dietaryRestrictions`, `hasPets`, `petNames`, `notes`).

### Step 4: Populate Real Initial Data in Selected Packs
Call `workbench_upsert_data` for the user's chosen packs so the Bento home opens filled with *their* real details rather than generic placeholders:
- Example: Update `core-focus` (`today-top3`) with 1–3 immediate priorities (`operation: "replace"`).
- Example: If `pack-chef` was picked, update `fridge-inventory` (`markdown-note`) with what they actually have in the fridge and generate `tonight-recipe` (`recipe-steps`) + `grocery-list` (`checklist-card`).
- Example: If `pack-pet` was picked, update `pet-countdowns` (`countdown-alert`) with their pet's actual upcoming care dates.
- Apply cross-pack synergies immediately (e.g., Fitness calories -> Chef recipe, Pet -> Travel checklist).

### Fallback (When MCP Is Not Mounted)
If MCP tools are unavailable:
1. Run `npm run init:space` if `my-space/` does not exist yet.
2. Edit `my-space/profile.json`, `my-space/layout.json`, and `my-space/data/<pack-id>/<dataFile>` directly in valid UTF-8 JSON / Markdown with frontmatter (`title`, `tags`, `mood`, `pinnedQuote`, `updatedAt`).
3. Keep `enabledPacks` non-empty and verify every `bentoCards` entry matches an enabled `packId` and valid `cardId`.
4. Never edit `core/` or `my-space.example/`.

### Step 5: Confirm Live Preview
Remind the user to open the workbench URL (default `http://127.0.0.1:4310`, or `npm run build && npm start` / `npm run dev` if the server isn't running yet) — changes appear automatically via SSE hot-reload, and they can click **「手机扫码看」** in the top bar for same-Wi-Fi mobile access.
