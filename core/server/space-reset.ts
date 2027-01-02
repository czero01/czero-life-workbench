import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { CONNECTOR_SCHEMA_VERSION } from '../connectors/types.js';
import type { KnowledgeBase } from '../kb/index.js';
import { snapshotSpace } from '../migrator/snapshot.js';
import {
  type BentoCardPlacement,
  CURRENT_SCHEMA_VERSION,
  type ColorMode,
  type Layout,
  LayoutSchema,
  type Profile,
  ProfileSchema,
  SpaceOperationError,
  atomicWriteJson,
  listAvailablePacks,
  resolvePackManifest,
  resolveSafeChild,
  safeIdSchema,
  seedPackDefaultsIfMissing,
  withSpaceLock
} from '../schema/index.js';

export const DEFAULT_CLEAN_START_PACKS = [
  'core-focus',
  'core-inbox',
  'core-obsidian',
  'core-ledger'
] as const;

export const SpaceResetRequestSchema = z.object({
  mode: z.enum(['clean-start', 'clear-kb']).default('clean-start'),
  clearKb: z.boolean().optional(),
  clearChatSessions: z.boolean().optional(),
  clearConnectors: z.boolean().optional(),
  keepPacks: z.array(safeIdSchema).min(1).optional(),
  nickname: z.string().max(40).optional()
});

export type SpaceResetRequest = z.input<typeof SpaceResetRequestSchema>;

export interface SpaceResetParams {
  repoRoot: string;
  spaceDir: string;
  kb: KnowledgeBase;
  input?: unknown;
}

export interface SpaceResetResult {
  ok: true;
  mode: 'clean-start' | 'clear-kb';
  backupDir: string;
  enabledPacks: string[];
  clearedKb: boolean;
  clearedChatSessions: boolean;
  clearedConnectors: boolean;
}

function deduplicateStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const val of values) {
    if (!seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

async function clearDirectoryContents(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const childPath = resolveSafeChild(dirPath, entry.name);
    await fs.rm(childPath, { recursive: true, force: true });
  }
}

async function readExistingThemePreferences(
  spaceDir: string
): Promise<{ activeTheme: string; colorMode: ColorMode }> {
  const layoutPath = path.join(spaceDir, 'layout.json');
  if (!fsSync.existsSync(layoutPath)) {
    return { activeTheme: 'czero-editorial', colorMode: 'light' };
  }
  try {
    const raw = await fs.readFile(layoutPath, 'utf-8');
    const parsed = LayoutSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      return {
        activeTheme: parsed.data.activeTheme,
        colorMode: parsed.data.colorMode
      };
    }
  } catch {
    // Fallback to clean defaults if existing layout.json is unreadable
  }
  return { activeTheme: 'czero-editorial', colorMode: 'light' };
}

async function readExistingEnabledPacks(spaceDir: string): Promise<string[]> {
  const layoutPath = path.join(spaceDir, 'layout.json');
  if (!fsSync.existsSync(layoutPath)) {
    return [];
  }
  try {
    const raw = await fs.readFile(layoutPath, 'utf-8');
    const parsed = LayoutSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      return parsed.data.enabledPacks;
    }
  } catch {
    // ignore invalid layout
  }
  return [];
}

/**
 * Safely resets the user's private space (`clean-start` or `clear-kb`).
 *
 * Guarantees:
 * - Always creates a filtered snapshot in `my-space/.backups/` first
 *   (strictly excluding `.backups/`, `.secrets/`, `.vault/`, `.tmp-*`, `kb/index.sqlite*`).
 * - NEVER deletes or modifies `my-space/.secrets/`, `my-space/.vault/` (local encrypted vault),
 *   or saved connector configs in `my-space/connectors/configs.json` (unless `clearConnectors: true`).
 * - In `clean-start` mode, wipes fake/demo data, custom-packs, and custom `assets/pack-icons/`,
 *   writes clean neutral `profile.json` (`onboarding.cleanStartApplied: true`) & `layout.json`,
 *   and initializes empty schema-valid card payloads for every enabled pack.
 */
export async function resetWorkbenchSpace(
  params: SpaceResetParams
): Promise<SpaceResetResult> {
  const parsed = SpaceResetRequestSchema.safeParse(params.input ?? {});
  if (!parsed.success) {
    throw new SpaceOperationError('VALIDATION_ERROR', parsed.error.message, {
      statusCode: 400,
      issues: parsed.error.issues,
      correctionHint:
        'Provide optional { mode?: "clean-start" | "clear-kb", clearKb?: boolean, clearChatSessions?: boolean, clearConnectors?: boolean, keepPacks?: string[], nickname?: string }.'
    });
  }

  const body = parsed.data;
  const { repoRoot, spaceDir, kb } = params;

  return withSpaceLock(spaceDir, async () => {
    // Pre-validate keepPacks before taking backup or mutating disk
    let targetEnabledPacks: string[] = [];
    const builtInPacks = await listAvailablePacks(repoRoot);
    const builtInById = new Map(builtInPacks.map((p) => [p.manifest.id, p]));

    if (body.mode === 'clean-start') {
      if (body.keepPacks && body.keepPacks.length > 0) {
        const deduped = deduplicateStrings(body.keepPacks);
        for (const packId of deduped) {
          const resolved = await resolvePackManifest(repoRoot, undefined, packId);
          if (!resolved) {
            throw new SpaceOperationError(
              'UNKNOWN_PACK',
              `Plugin "${packId}" was not found in plugins/ or plugins/installed/.`,
              {
                statusCode: 404,
                correctionHint: `Available packs: ${
                  builtInPacks.map((p) => p.manifest.id).join(', ') || '(none)'
                }`
              }
            );
          }
          builtInById.set(packId, resolved);
        }
        targetEnabledPacks = deduped;
      } else {
        const defaultsAvailable = DEFAULT_CLEAN_START_PACKS.filter((id) =>
          builtInById.has(id)
        );
        if (defaultsAvailable.length > 0) {
          targetEnabledPacks = [...defaultsAvailable];
        } else if (builtInPacks.length > 0) {
          targetEnabledPacks = [builtInPacks[0].manifest.id];
        } else {
          targetEnabledPacks = [...DEFAULT_CLEAN_START_PACKS];
        }
      }
    }

    // Ensure spaceDir exists and ALWAYS snapshot safely first
    await fs.mkdir(spaceDir, { recursive: true });
    const snapshot = await snapshotSpace(spaceDir, {
      skipUnreadableNonCritical: true
    });

    const nowIso = new Date().toISOString();
    const shouldClearKb =
      body.mode === 'clear-kb' ? true : body.clearKb !== false;
    const shouldClearChatSessions =
      body.mode === 'clear-kb'
        ? body.clearChatSessions === true
        : body.clearChatSessions !== false;
    const shouldClearConnectors = body.clearConnectors === true;

    let enabledPacks: string[];

    if (body.mode === 'clean-start') {
      const { activeTheme, colorMode } = await readExistingThemePreferences(spaceDir);

      // Remove user plugins, legacy custom-packs, card data, local-only media cache,
      // stale plugin bus logs/cursors, and custom pack icon assets ONLY
      // (NEVER touch .secrets/, .vault/, .runtime/updater-state.json, or connectors/configs.json)
      await clearDirectoryContents(resolveSafeChild(spaceDir, 'plugins'));
      await clearDirectoryContents(resolveSafeChild(spaceDir, 'custom-packs'));
      await clearDirectoryContents(resolveSafeChild(spaceDir, 'data'));
      const mediaDir = resolveSafeChild(spaceDir, 'media');
      if (fsSync.existsSync(mediaDir)) {
        await clearDirectoryContents(mediaDir);
      }
      await fs
        .rm(resolveSafeChild(spaceDir, '.runtime', 'plugin-events.jsonl'), { force: true })
        .catch(() => undefined);
      await fs
        .rm(resolveSafeChild(spaceDir, '.runtime', 'plugin-cursors.json'), { force: true })
        .catch(() => undefined);
      const packIconsDir = resolveSafeChild(spaceDir, 'assets', 'pack-icons');
      if (fsSync.existsSync(packIconsDir)) {
        await clearDirectoryContents(packIconsDir);
      }
      const cardAssetsDir = resolveSafeChild(spaceDir, 'assets', 'card-assets');
      if (fsSync.existsSync(cardAssetsDir)) {
        await clearDirectoryContents(cardAssetsDir);
      }

      const cleanProfile: Profile = ProfileSchema.parse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        nickname: body.nickname?.trim() || '我',
        greeting: '你好，今天想推进什么？',
        todayInsight: '',
        bio: '',
        lifeTags: [],
        preferences: {
          currency: 'CNY',
          currencySymbol: '¥',
          weekStartsOn: 'monday',
          locale: 'zh-CN'
        },
        crossPackConstraints: {
          dailyCaloriesTarget: null,
          dailyProteinGramsTarget: null,
          weeklyGroceryBudget: null,
          monthlyLivingBudget: null,
          dietaryRestrictions: [],
          hasPets: false,
          petNames: [],
          notes: ''
        },
        onboarding: {
          completed: false,
          cleanStartApplied: true,
          autoLaunchZeroBarrier: true,
          completedSteps: []
        },
        updatedAt: nowIso
      });

      const bentoCards: BentoCardPlacement[] = [];
      let order = 0;
      for (const packId of targetEnabledPacks) {
        const lookup = builtInById.get(packId);
        if (!lookup) continue;
        for (const card of lookup.manifest.cards) {
          if (card.homeFeatured) {
            bentoCards.push({
              packId,
              cardId: card.id,
              size: card.defaultSize,
              order: order++,
              hidden: false
            });
          }
        }
      }

      const cleanLayout: Layout = LayoutSchema.parse({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        activeTheme,
        colorMode,
        enabledPacks: targetEnabledPacks,
        bentoCards,
        packOverrides: {},
        updatedAt: nowIso
      });

      await atomicWriteJson(resolveSafeChild(spaceDir, 'profile.json'), cleanProfile);
      await atomicWriteJson(resolveSafeChild(spaceDir, 'layout.json'), cleanLayout);

      // Seed genuinely empty schema-valid card files for every card in enabledPacks
      for (const packId of targetEnabledPacks) {
        await seedPackDefaultsIfMissing(repoRoot, spaceDir, packId, 'empty');
      }

      enabledPacks = targetEnabledPacks;
    } else {
      enabledPacks = await readExistingEnabledPacks(spaceDir);
    }

    if (shouldClearKb) {
      const kbSourcesDir = resolveSafeChild(spaceDir, 'kb', 'sources');
      await clearDirectoryContents(kbSourcesDir);

      // Clear sync cursors ONLY while preserving saved connector configs in connectors/configs.json
      const cursorsPath = resolveSafeChild(spaceDir, 'connectors', 'cursors.json');
      if (fsSync.existsSync(cursorsPath)) {
        await atomicWriteJson(cursorsPath, {
          schemaVersion: CONNECTOR_SCHEMA_VERSION,
          cursors: {}
        });
      }

      await kb.reindexFromSources();
    }

    if (shouldClearConnectors) {
      // Reset saved connector configs, cursors & stale scheduler state AFTER snapshot, STILL NEVER touching .secrets/
      const configsPath = resolveSafeChild(spaceDir, 'connectors', 'configs.json');
      await atomicWriteJson(configsPath, {
        schemaVersion: CONNECTOR_SCHEMA_VERSION,
        connectors: {}
      });

      const cursorsPath = resolveSafeChild(spaceDir, 'connectors', 'cursors.json');
      await atomicWriteJson(cursorsPath, {
        schemaVersion: CONNECTOR_SCHEMA_VERSION,
        cursors: {}
      });

      const schedulerStatePath = resolveSafeChild(spaceDir, 'scheduler-state.json');
      if (fsSync.existsSync(schedulerStatePath)) {
        await fs.rm(schedulerStatePath, { force: true });
      }
    }

    if (shouldClearChatSessions) {
      await atomicWriteJson(resolveSafeChild(spaceDir, 'chat-sessions.json'), {
        schemaVersion: '1.0.0',
        updatedAt: nowIso,
        sessions: []
      });
    }

    return {
      ok: true,
      mode: body.mode,
      backupDir: snapshot.backupDir,
      enabledPacks,
      clearedKb: shouldClearKb,
      clearedChatSessions: shouldClearChatSessions,
      clearedConnectors: shouldClearConnectors
    };
  });
}
