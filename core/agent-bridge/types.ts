import { z } from 'zod';
import { safeIdSchema } from '../schema/ids.js';

export const CLI_ADAPTER_IDS = [
  'codex',
  'claude',
  'opencode',
  'gemini',
  'custom'
] as const;

export const CliAdapterIdSchema = z.enum(CLI_ADAPTER_IDS);
export type CliAdapterId = z.infer<typeof CliAdapterIdSchema>;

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

export interface DetectedCliInfo {
  id: CliAdapterId;
  name: string;
  binary: string;
  available: boolean;
  resolvedPath: string | null;
  version: string | null;
  supportsMcpAutoWire: boolean;
  supportsSessionResume: boolean;
  installHint: string;
  mcpSetupCommand?: string;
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
}

export interface DetectLocalClisOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
  extraSearchDirs?: string[];
  probeVersion?: boolean;
  versionTimeoutMs?: number;
  customCommandTemplate?: string;
  repoRoot?: string;
  spaceDir?: string;
}

export const ChatToolTraceSchema = z.object({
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
