import fs from 'node:fs/promises';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  createConnectorManager,
  discoverLocalKnowledgeSources
} from '../connectors/index.js';
import { createKnowledgeBase } from '../kb/index.js';
import {
  ONBOARDING_PROMPT_IDS,
  type OnboardingPromptId,
  type PromptPlaybookContext,
  buildOnboardingPrompt,
  listOnboardingPromptMetadata
} from '../prompts/index.js';
import {
  LayoutSchema,
  ProfileSchema,
  listAvailablePacks,
  resolveSafeChild
} from '../schema/index.js';
import {
  type McpStoreContext,
  isSpaceInitialized,
  readKbStatsZeroPollution
} from './store.js';

export const WORKBENCH_PROMPT_NAMES = ONBOARDING_PROMPT_IDS;

async function hydratePromptContextReadOnly(
  ctx: McpStoreContext,
  options: {
    includeDiscovery?: boolean;
    includePacks?: boolean;
    userGoal?: string;
    hobbyRequest?: string;
    userNickname?: string;
    targetAgentName?: string;
    focusSources?: string[];
  }
): Promise<PromptPlaybookContext> {
  const hydrated: PromptPlaybookContext = {
    deliveryMode: 'direct-chat',
    ...(options.userGoal ? { userGoal: options.userGoal } : {}),
    ...(options.hobbyRequest ? { hobbyRequest: options.hobbyRequest } : {}),
    ...(options.userNickname ? { userNickname: options.userNickname } : {}),
    ...(options.targetAgentName ? { targetAgentName: options.targetAgentName } : {}),
    ...(options.focusSources && options.focusSources.length > 0
      ? { focusSources: options.focusSources }
      : {})
  };

  // Strictly read-only, zero-pollution reads
  if (isSpaceInitialized(ctx.spaceDir)) {
    try {
      const [profileRaw, layoutRaw] = await Promise.all([
        fs.readFile(resolveSafeChild(ctx.spaceDir, 'profile.json'), 'utf-8'),
        fs.readFile(resolveSafeChild(ctx.spaceDir, 'layout.json'), 'utf-8')
      ]);
      const profile = ProfileSchema.parse(JSON.parse(profileRaw));
      const layout = LayoutSchema.parse(JSON.parse(layoutRaw));
      if (!hydrated.userNickname && profile.nickname) {
        hydrated.userNickname = profile.nickname;
      }
      hydrated.enabledPackIds = layout.enabledPacks;
    } catch {
      // Ignore corrupt or partial files during prompt hydration
    }
  }

  if (options.includeDiscovery) {
    const connectorManager =
      ctx.getConnectorManager?.() ?? createConnectorManager(ctx.spaceDir, ctx.repoRoot);
    const [discovery, connectors] = await Promise.all([
      discoverLocalKnowledgeSources({
        spaceDir: ctx.spaceDir,
        ...(ctx.discoveryOptions ?? {})
      }),
      connectorManager.listConnectors()
    ]);

    let kbTotalDocuments = 0;
    if (ctx.getKnowledgeBase) {
      kbTotalDocuments = (await readKbStatsZeroPollution(ctx.getKnowledgeBase())).totalDocuments;
    } else {
      const kb = createKnowledgeBase(ctx.spaceDir);
      try {
        kbTotalDocuments = (await readKbStatsZeroPollution(kb)).totalDocuments;
      } finally {
        kb.close();
      }
    }

    hydrated.discovery = discovery;
    hydrated.configuredConnectorIds = connectors
      .filter((c) => c.configured)
      .map((c) => c.id);
    hydrated.kbTotalDocuments = kbTotalDocuments;
  }

  if (options.includePacks) {
    const packs = await listAvailablePacks(
      ctx.repoRoot,
      isSpaceInitialized(ctx.spaceDir) ? ctx.spaceDir : undefined
    );
    hydrated.availableOfficialPacks = packs
      .filter((p) => p.manifest.category === 'official')
      .map((p) => ({
        id: p.manifest.id,
        name: p.manifest.name,
        icon: p.manifest.icon,
        description: p.manifest.description
      }));
  }

  return hydrated;
}

function formatPromptResult(id: OnboardingPromptId, ctx: PromptPlaybookContext) {
  const built = buildOnboardingPrompt(id, ctx);
  return {
    description: built.subtitle,
    messages: [
      {
        role: 'user' as const,
        content: {
          type: 'text' as const,
          text: `${built.systemPrompt}\n\n---\n\n${built.suggestedUserMessage}`
        }
      }
    ]
  };
}

export function registerWorkbenchPrompts(
  server: McpServer,
  context: McpStoreContext
): void {
  const metaById = new Map(listOnboardingPromptMetadata().map((m) => [m.id, m]));

  server.registerPrompt(
    'knowledge-onboarding',
    {
      title: metaById.get('knowledge-onboarding')!.title,
      description: metaById.get('knowledge-onboarding')!.subtitle,
      argsSchema: {
        userGoal: z
          .string()
          .optional()
          .describe('Optional user intent or priority knowledge source (e.g. Obsidian, Codex logs, AI RSS).'),
        focusSources: z
          .string()
          .optional()
          .describe('Optional comma-separated source hints (e.g. "obsidian,agent-logs,industry-radar").'),
        targetAgentName: z
          .string()
          .optional()
          .describe('Optional calling Agent display name (e.g. Antigravity, Codex, Cursor).')
      }
    },
    async (args) => {
      const focusSources = args.focusSources
        ? args.focusSources
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
      const hydrated = await hydratePromptContextReadOnly(context, {
        includeDiscovery: true,
        userGoal: args.userGoal,
        focusSources,
        targetAgentName: args.targetAgentName
      });
      return formatPromptResult('knowledge-onboarding', hydrated);
    }
  );

  server.registerPrompt(
    'hobby-crafting',
    {
      title: metaById.get('hobby-crafting')!.title,
      description: metaById.get('hobby-crafting')!.subtitle,
      argsSchema: {
        hobbyRequest: z
          .string()
          .optional()
          .describe('Optional hobbies, habits, or personal goals described by the user.'),
        targetAgentName: z
          .string()
          .optional()
          .describe('Optional calling Agent display name.')
      }
    },
    async (args) => {
      const hydrated = await hydratePromptContextReadOnly(context, {
        includePacks: true,
        hobbyRequest: args.hobbyRequest,
        targetAgentName: args.targetAgentName
      });
      return formatPromptResult('hobby-crafting', hydrated);
    }
  );

  server.registerPrompt(
    'full-zero-barrier-setup',
    {
      title: metaById.get('full-zero-barrier-setup')!.title,
      description: metaById.get('full-zero-barrier-setup')!.subtitle,
      argsSchema: {
        userNickname: z.string().optional().describe('Optional preferred nickname.'),
        userGoal: z
          .string()
          .optional()
          .describe('Optional knowledge base / external feed priority.'),
        hobbyRequest: z
          .string()
          .optional()
          .describe('Optional hobbies or modules the user wants to set up.'),
        targetAgentName: z
          .string()
          .optional()
          .describe('Optional calling Agent display name.')
      }
    },
    async (args) => {
      const hydrated = await hydratePromptContextReadOnly(context, {
        includeDiscovery: true,
        includePacks: true,
        userNickname: args.userNickname,
        userGoal: args.userGoal,
        hobbyRequest: args.hobbyRequest,
        targetAgentName: args.targetAgentName
      });
      return formatPromptResult('full-zero-barrier-setup', hydrated);
    }
  );

  server.registerPrompt(
    'craft-single-module',
    {
      title: metaById.get('craft-single-module')!.title,
      description: metaById.get('craft-single-module')!.subtitle,
      argsSchema: {
        hobbyRequest: z
          .string()
          .optional()
          .describe('Optional specific topic/hobby for the independent custom module (e.g. "胶片摄影暗房", "手冲咖啡").'),
        targetAgentName: z
          .string()
          .optional()
          .describe('Optional calling Agent display name.')
      }
    },
    async (args) => {
      const hydrated = await hydratePromptContextReadOnly(context, {
        includePacks: true,
        hobbyRequest: args.hobbyRequest,
        targetAgentName: args.targetAgentName
      });
      return formatPromptResult('craft-single-module', hydrated);
    }
  );
}
