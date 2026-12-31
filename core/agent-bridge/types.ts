import { KbRetrievalSchema, type KbRetrieval } from '../schema/kb-retrieval.js';
import { z } from 'zod';
import { safeIdSchema } from '../schema/ids.js';
import {
  THINKING_DEPTH_LEVELS,
  ThinkingDepthSchema,
  type ThinkingDepth
} from '../schema/profile.js';

export { THINKING_DEPTH_LEVELS, ThinkingDepthSchema, type ThinkingDepth };

export const CLI_ADAPTER_IDS = [
  'codex',
  'antigravity',
  'claude',
  'opencode',
  'gemini',
  'custom'
] as const;

export const CliAdapterIdSchema = z.enum(CLI_ADAPTER_IDS);
export type CliAdapterId = z.infer<typeof CliAdapterIdSchema>;

export const LOCAL_AGENT_IDS = [
  'codex',
  'antigravity',
  'claude',
  'opencode',
  'gemini',
  'cursor',
  'workbuddy',
  'claude-desktop',
  'deepseek-harness',
  'custom'
] as const;

export const LocalAgentIdSchema = z.enum(LOCAL_AGENT_IDS);
export type LocalAgentId = z.infer<typeof LocalAgentIdSchema>;

export type AgentKind = 'cli' | 'gui' | 'hybrid';

export type AgentMcpLinkStatus =
  | 'linked'
  | 'needs-update'
  | 'not-linked'
  | 'manual-only';

export type AgentDetectionSource =
  | 'binary'
  | 'app-bundle'
  | 'config-dir'
  | 'none';

export interface RecommendedModelOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
  supportedThinkingDepths?: ThinkingDepth[];
  defaultThinkingDepth?: ThinkingDepth;
}

export const AttachedKbSnippetSchema = z.object({
  docId: z.string().min(1).max(160),
  title: z.string().min(1).max(240),
  snippet: z.string().min(1).max(6000),
  sourceLabel: z.string().min(1).max(160),
  connectorId: z.string().max(80).optional(),
  occurredAt: z.string().max(64).optional(),
  sourceUrl: z.string().max(500).optional()
});

export type AttachedKbSnippet = z.infer<typeof AttachedKbSnippetSchema>;

export const CitationRefSchema = z.object({
  docId: z.string().min(1).max(160),
  title: z.string().max(240).optional(),
  sourceLabel: z.string().max(160).optional(),
  snippet: z.string().max(1200).optional(),
  connectorId: z.string().max(80).optional()
});

export type CitationRef = z.infer<typeof CitationRefSchema>;

export type AgentStatusPhase =
  | 'starting'
  | 'running'
  | 'thinking'
  | 'tool_running'
  | 'finishing'
  | 'aborted';

export type AgentStreamEvent =
  | {
      type: 'status';
      phase: AgentStatusPhase;
      message: string;
      adapterId?: CliAdapterId;
      externalSessionId?: string;
      timestamp: string;
    }
  | {
      type: 'text_delta';
      text: string;
      timestamp: string;
    }
  | {
      type: 'tool_call';
      callId?: string;
      toolName: string;
      server?: string;
      input?: unknown;
      timestamp: string;
    }
  | {
      type: 'tool_result';
      retrieval?: KbRetrieval;
      callId?: string;
      toolName?: string;
      output?: unknown;
      isError?: boolean;
      summary?: string;
      timestamp: string;
    }
  | {
      type: 'citation';
      citation: CitationRef;
      timestamp: string;
    }
  | {
      type: 'done';
      sessionId: string;
      externalSessionId?: string;
      fullText: string;
      citations: CitationRef[];
      toolCallsCount: number;
      durationMs: number;
      exitCode: number;
      timestamp: string;
    }
  | {
      type: 'error';
      code: string;
      message: string;
      recoverable?: boolean;
      timestamp: string;
    };

export interface DetectedAgentInfo {
  id: LocalAgentId;
  name: string;
  kind: AgentKind;
  available: boolean;
  canDirectChat: boolean;
  cliAdapterId?: CliAdapterId;
  canAutoLinkMcp: boolean;
  mcpLinked: boolean;
  mcpLinkStatus: AgentMcpLinkStatus;
  mcpConfigPath: string | null;
  mcpConfigFormat?: 'toml' | 'json';
  resolvedPath: string | null;
  detectionSource?: AgentDetectionSource;
  version: string | null;
  recommendedModels: RecommendedModelOption[];
  defaultModelHint: string | null;
  supportsFreeformModel: boolean;
  installHint: string;
  mcpSetupCommand?: string;
  supportsSessionResume?: boolean;
  supportsThinkingDepth?: boolean;
  supportedThinkingDepths?: ThinkingDepth[];
}

export interface DetectedCliInfo {
  id: CliAdapterId;
  name: string;
  binary: string;
  available: boolean;
  resolvedPath: string | null;
  version: string | null;
  supportsMcpAutoWire: boolean;
  supportsSessionResume: boolean;
  supportsThinkingDepth?: boolean;
  supportedThinkingDepths?: ThinkingDepth[];
  installHint: string;
  mcpSetupCommand?: string;
  kind?: AgentKind;
  canDirectChat?: boolean;
  canAutoLinkMcp?: boolean;
  mcpLinked?: boolean;
  mcpLinkStatus?: AgentMcpLinkStatus;
  mcpConfigPath?: string | null;
  recommendedModels?: RecommendedModelOption[];
  defaultModelHint?: string | null;
}

export interface CliFallbackAdvice {
  title: string;
  summary: string;
  steps: string[];
  supportedGuiClients: string[];
  mcpConfigCommand: string;
}

export interface CliDetectionReport {
  checkedAt: string;
  platform: NodeJS.Platform;
  availableCount: number;
  recommendedAdapter: CliAdapterId | null;
  clis: DetectedCliInfo[];
  fallbackAdvice: CliFallbackAdvice;
  agents?: DetectedAgentInfo[];
  availableAgentCount?: number;
  recommendedAgent?: LocalAgentId | null;
}

export interface LocalAgentsDetectionReport {
  checkedAt: string;
  platform: NodeJS.Platform;
  availableCount: number;
  directChatAvailableCount: number;
  linkedCount: number;
  recommendedAdapter: CliAdapterId | null;
  recommendedAgent: LocalAgentId | null;
  agents: DetectedAgentInfo[];
  clis: DetectedCliInfo[];
  fallbackAdvice: CliFallbackAdvice;
}

export interface DetectLocalClisOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
  extraSearchDirs?: string[];
  appSearchDirs?: string[];
  includeSystemDirs?: boolean;
  probeVersion?: boolean;
  versionTimeoutMs?: number;
  customCommandTemplate?: string;
  repoRoot?: string;
  spaceDir?: string;
}

export type DetectLocalAgentsOptions = DetectLocalClisOptions;

export interface AgentMcpInspectOptions {
  agentId: LocalAgentId;
  repoRoot?: string;
  spaceDir?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  configPathOverride?: string;
}

export interface AgentMcpStatus {
  agentId: LocalAgentId;
  canAutoLink: boolean;
  linked: boolean;
  status: AgentMcpLinkStatus;
  configPath: string | null;
  matchedConfigPath: string | null;
  format: 'toml' | 'json';
  configExists: boolean;
  configuredEntrypoint: string | null;
  configuredSpaceDir: string | null;
  matchesCurrentWorkspace: boolean;
  error?: string;
}

export interface LinkAgentMcpOptions {
  agentId: LocalAgentId;
  repoRoot?: string;
  spaceDir?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  configPathOverride?: string;
  force?: boolean;
  dryRun?: boolean;
}

export interface LinkAgentMcpResult {
  ok: boolean;
  agentId: LocalAgentId;
  mode: 'auto' | 'manual';
  linked: boolean;
  alreadyLinked: boolean;
  changed: boolean;
  configPath: string | null;
  backupPath: string | null;
  format: 'toml' | 'json';
  configSnippet: string;
  fallbackCommand?: string;
  instructions: string[];
  message: string;
  entrypoint: string;
  spaceDir: string;
  entrypointExists: boolean;
  error?: {
    code: string;
    message: string;
  };
}

export const ChatToolTraceSchema = z.object({
  retrieval: KbRetrievalSchema.optional(),
  callId: z.string().max(120).optional(),
  toolName: z.string().min(1).max(160),
  server: z.string().max(120).optional(),
  summary: z.string().max(600).optional(),
  isError: z.boolean().optional()
});

export type ChatToolTrace = z.infer<typeof ChatToolTraceSchema>;

export const ChatMessageSchema = z.object({
  id: z.string().min(1).max(120),
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
  createdAt: z.string(),
  adapterId: CliAdapterIdSchema.optional(),
  attachedContext: z.array(AttachedKbSnippetSchema).optional(),
  citations: z.array(CitationRefSchema).optional(),
  toolTraces: z.array(ChatToolTraceSchema).optional(),
  status: z.enum(['completed', 'aborted', 'error']).optional(),
  errorMessage: z.string().max(2000).optional()
});

export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatSessionSchema = z.object({
  id: safeIdSchema,
  title: z.string().min(1).max(120),
  adapterId: CliAdapterIdSchema,
  externalSessionId: z.string().max(200).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  messages: z.array(ChatMessageSchema)
});

export type ChatSession = z.infer<typeof ChatSessionSchema>;

export const ChatSessionStoreDataSchema = z.object({
  schemaVersion: z.string().default('1.0.0'),
  updatedAt: z.string(),
  sessions: z.array(ChatSessionSchema)
});

export type ChatSessionStoreData = z.infer<typeof ChatSessionStoreDataSchema>;

export interface RunCliChatTurnOptions {
  adapterId: CliAdapterId;
  prompt: string;
  spaceDir: string;
  repoRoot?: string;
  sessionId?: string;
  externalSessionId?: string;
  model?: string;
  defaultModel?: string;
  useSavedDefaultModel?: boolean;
  thinkingDepth?: ThinkingDepth;
  defaultThinkingDepth?: ThinkingDepth;
  useSavedThinkingDepth?: boolean;
  injectJarvisSystemPrompt?: boolean;
  binaryPath?: string;
  customCommandTemplate?: string;
  customEnv?: Record<string, string>;
  attachedContext?: AttachedKbSnippet[];
  systemPromptHint?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  persistSession?: boolean;
  onEvent?: (event: AgentStreamEvent) => void;
}

export interface RunCliChatTurnToolCall {
  retrieval?: KbRetrieval;
  callId?: string;
  toolName: string;
  server?: string;
  input?: unknown;
  output?: unknown;
  isError?: boolean;
  summary?: string;
}

export interface RunCliChatTurnResult {
  ok: boolean;
  aborted: boolean;
  sessionId: string;
  externalSessionId?: string;
  adapterId: CliAdapterId;
  model?: string;
  thinkingDepth?: ThinkingDepth;
  fullText: string;
  citations: CitationRef[];
  toolCalls: RunCliChatTurnToolCall[];
  exitCode: number | null;
  durationMs: number;
  error?: {
    code: string;
    message: string;
  };
}
