import type { KbRetrieval } from '../../../schema/kb-retrieval.js';
import {
  CORE_LEDGER_PLUGIN_ID,
  CORE_VAULT_PLUGIN_ID
} from '../../../schema/plugin.js';
export type { KbRetrieval };
export { CORE_LEDGER_PLUGIN_ID, CORE_VAULT_PLUGIN_ID };

export type CoreCabinId = 'desk' | 'connectors' | 'knowledge' | 'autopilot';
export type PluginCabinId = `plugin:${string}`;
export type CabinId = CoreCabinId | PluginCabinId;
export const VAULT_PLUGIN_CABIN_ID: PluginCabinId = `plugin:${CORE_VAULT_PLUGIN_ID}`;
export const LEDGER_PLUGIN_CABIN_ID: PluginCabinId = `plugin:${CORE_LEDGER_PLUGIN_ID}`;

export function isPluginCabinId(cabin: CabinId): cabin is PluginCabinId {
  return cabin.startsWith('plugin:');
}

export function extractPluginIdFromCabin(cabin: CabinId): string | null {
  return isPluginCabinId(cabin) ? cabin.slice('plugin:'.length) : null;
}

export type WizardFieldType =
  | 'text'
  | 'password'
  | 'select'
  | 'textarea'
  | 'number'
  | 'checkbox'
  | 'path'
  | 'tags';

export interface WizardFieldOption {
  value: string;
  label: string;
  description?: string;
}

export interface WizardShowWhen {
  field: string;
  equals: string | boolean | string[];
}

export interface WizardField {
  key: string;
  label: string;
  type: WizardFieldType;
  required?: boolean;
  secret?: boolean;
  placeholder?: string;
  helpText?: string;
  defaultValue?: string | number | boolean | string[];
  options?: WizardFieldOption[];
  showWhen?: WizardShowWhen;
}

export interface WizardHelpLink {
  label: string;
  url: string;
}

export interface WizardStep {
  id: string;
  title: string;
  description: string;
  helpLinks?: WizardHelpLink[];
  tips?: string[];
  fields: WizardField[];
}

export interface WizardConfig {
  intro: string;
  steps: WizardStep[];
}

export type ConnectorCategory =
  | 'email'
  | 'knowledge'
  | 'radar'
  | 'creator'
  | 'collab'
  | 'chat'
  | 'life'
  | 'custom';

export type ConnectorPhase = 'P1' | 'P2' | 'community';

export interface ConnectorManifest {
  schemaVersion: string;
  id: string;
  name: string;
  icon: string;
  category: ConnectorCategory;
  phase: ConnectorPhase;
  description: string;
  tagline: string;
  complianceNote?: string;
  defaultIntervalMinutes: number;
  supportsWebhook?: boolean;
  supportsFileImport?: boolean;
  source?: 'official' | 'installed';
  wizard: WizardConfig;
}

export interface MaskedSecretFieldSummary {
  hasSecret: boolean;
  maskedPreview: string;
}

export interface MaskedSecretsSummary {
  hasSecret: boolean;
  maskedPreview: string;
  keys: Record<string, MaskedSecretFieldSummary>;
}

export interface ConnectorSyncStats {
  fetched: number;
  added: number;
  updated: number;
  skipped: number;
  filteredNoise?: number;
  durationMs?: number;
}

export interface ConnectorSummary {
  id: string;
  manifest: ConnectorManifest;
  configured: boolean;
  enabled: boolean;
  intervalMinutes: number;
  settings: Record<string, unknown>;
  secrets: MaskedSecretsSummary;
  status: 'unconfigured' | 'idle' | 'ok' | 'error';
  lastSyncAt?: string;
  lastError?: string;
  lastStats?: ConnectorSyncStats;
  totalSyncedDocs: number;
  updatedAt?: string;
}

export interface ConnectorHealthSummary {
  totalConnectors: number;
  configuredCount: number;
  enabledCount: number;
  healthyCount: number;
  errorCount: number;
  totalSyncedDocs: number;
  lastSyncAt?: string;
  connectors: Array<{
    id: string;
    name: string;
    category: ConnectorCategory;
    enabled: boolean;
    status: ConnectorSummary['status'];
    intervalMinutes: number;
    lastSyncAt?: string;
    lastError?: string;
    totalSyncedDocs: number;
    hasSecret: boolean;
  }>;
}

export interface ConnectorsListResponse {
  ok: true;
  connectors: ConnectorSummary[];
  healthSummary: ConnectorHealthSummary;
}

export interface ConnectorTestResponse {
  ok: boolean;
  connectorId: string;
  summary: string;
  hint?: string;
  details?: Record<string, unknown>;
}

export interface ConnectorSyncResponse {
  ok: boolean;
  connectorId: string;
  mode: 'incremental' | 'full';
  syncedAt: string;
  stats: ConnectorSyncStats;
  summary: string;
  error?: string;
  connector?: ConnectorSummary;
  kbStats?: KbStats;
}

export interface ConnectorImportResponse {
  ok: boolean;
  connectorId: string;
  importedCount: number;
  result: { added: number; updated: number; skipped: number };
  documents: Array<{
    externalId: string;
    title: string;
    sourceType: string;
    occurredAt: string;
    tags: string[];
  }>;
  kbStats?: KbStats;
}

export interface DemoSeedResponse {
  ok: boolean;
  seededCount: number;
  connectorsCovered: string[];
  result: { added: number; updated: number; skipped: number };
  kbStats?: KbStats;
}

/* =========================================================
   Knowledge Base Types
   ========================================================= */
export interface KbConnectorStats {
  connectorId: string;
  documentCount: number;
  chunkCount: number;
  lastSyncedAt: string | null;
}

export interface KbSourceTypeStats {
  sourceType: string;
  documentCount: number;
}

export type KbSearchMode = 'auto' | 'lexical' | 'semantic' | 'hybrid';
export type KbHitMatchType = 'lexical' | 'synonym' | 'semantic' | 'hybrid';
export type SemanticPresetId = 'embeddinggemma-300m' | 'bge-base-zh' | 'bge-small-zh';
export type SemanticMirrorMode = 'auto' | 'modelscope' | 'huggingface' | 'hf-mirror';
export type SemanticEngineState =
  | 'disabled'
  | 'idle'
  | 'downloading'
  | 'loading'
  | 'indexing'
  | 'ready'
  | 'error';

export interface KbSemanticModelPreset {
  id: SemanticPresetId;
  name: string;
  badge: string;
  recommended?: boolean;
  repoId: string;
  dtype: 'q4' | 'q8';
  dims: number;
  maxLength: number;
  downloadSizeMb: number;
  ramDeltaMb: number;
  avgQueryMs: number;
  languages: string;
  description: string;
  hardwareHint: string;
}

export interface KbSemanticStatus {
  configured?: boolean;
  hardware?: { memoryGB: number; cpuThreads: number };
  enabled: boolean;
  presetId: SemanticPresetId;
  mirror: SemanticMirrorMode;
  autoIndexOnSync: boolean;
  excludedConnectors: string[];
  state: SemanticEngineState;
  modelCached: boolean;
  modelLoaded: boolean;
  downloadProgress?: number;
  downloadFile?: string;
  downloadLoadedBytes?: number;
  downloadTotalBytes?: number;
  indexingProgress?: { done: number; total: number };
  embeddedChunks: number;
  totalChunks: number;
  pendingChunks: number;
  coveragePercent: number;
  otherIndex?: { modelId: string; embeddedChunks: number };
  activeModelId: string;
  activeDims: number;
  cacheDir: string;
  lastIndexedAt: string | null;
  lastError: string | null;
  presets: KbSemanticModelPreset[];
}

export interface KbStatsSemanticSummary {
  enabled: boolean;
  state: SemanticEngineState;
  presetId: SemanticPresetId;
  embeddedChunks: number;
  totalChunks: number;
  coveragePercent: number;
}

export interface KbStats {
  totalDocuments: number;
  totalChunks: number;
  indexSizeBytes: number;
  lastSyncedAt: string | null;
  lastOccurredAt: string | null;
  byConnector: KbConnectorStats[];
  bySourceType: KbSourceTypeStats[];
  semantic?: KbStatsSemanticSummary;
}

export interface StoredDocument {
  id: string;
  connectorId: string;
  sourceType: string;
  externalId: string;
  title: string;
  author?: string;
  participants: string[];
  occurredAt: string;
  syncedAt: string;
  tags: string[];
  sourceUrl?: string;
  canonicalPath: string;
  contentHash: string;
  meta: Record<string, unknown>;
  chunkCount?: number;
}

export interface StoredChunk {
  id: string;
  docId: string;
  chunkIndex: number;
  heading?: string;
  rawText: string;
  charCount: number;
  tokenEstimate: number;
}

export interface KbSearchHit {
  chunkId: string;
  docId: string;
  chunkIndex: number;
  heading?: string;
  headingPath?: string;
  title: string;
  connectorId: string;
  sourceType: string;
  author?: string;
  participants: string[];
  occurredAt: string;
  tags: string[];
  sourceUrl?: string;
  canonicalPath: string;
  score: number;
  snippet: string;
  rawText: string;
  matchedTerms: string[];
  matchType?: KbHitMatchType;
  lexicalScore?: number;
  semanticScore?: number;
}

export interface KbSearchResult extends Partial<KbRetrieval> {
  ok?: boolean;
  query: string;
  total: number;
  tookMs: number;
  hits: KbSearchHit[];
}

export interface KbDocumentDetail {
  ok?: boolean;
  document: StoredDocument;
  content: string;
  chunks: StoredChunk[];
  totalChunks: number;
}

export interface KbReindexResponse {
  ok: boolean;
  scannedFiles: number;
  indexedDocuments: number;
  indexedChunks: number;
  skippedFiles: number;
  errors: Array<{ path: string; error: string }>;
  tookMs: number;
  stats?: KbStats;
}

/* =========================================================
   Local CLI Agent Bridge & Chat Types
   ========================================================= */
export type CliAdapterId =
  | 'codex'
  | 'antigravity'
  | 'claude'
  | 'opencode'
  | 'gemini'
  | 'custom';

export const THINKING_DEPTH_LEVELS = [
  'auto',
  'low',
  'medium',
  'high',
  'xhigh'
] as const;

export type ThinkingDepth = (typeof THINKING_DEPTH_LEVELS)[number];

export interface AttachedKbSnippet {
  docId: string;
  title: string;
  snippet: string;
  sourceLabel: string;
  connectorId?: string;
  occurredAt?: string;
  sourceUrl?: string;
}

export interface CitationRef {
  docId: string;
  title?: string;
  sourceLabel?: string;
  snippet?: string;
  connectorId?: string;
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
}

export interface CliFallbackAdvice {
  title: string;
  summary: string;
  steps: string[];
  supportedGuiClients: string[];
  mcpConfigCommand: string;
}

export interface CliDetectionReport {
  ok?: boolean;
  checkedAt: string;
  platform: string;
  availableCount: number;
  recommendedAdapter: CliAdapterId | null;
  clis: DetectedCliInfo[];
  fallbackAdvice: CliFallbackAdvice;
  agents?: DetectedAgentInfo[];
  availableAgentCount?: number;
  recommendedAgent?: LocalAgentId | null;
  agentPreferences?: AgentPreferences;
}

export type LocalAgentId =
  | 'codex'
  | 'antigravity'
  | 'claude'
  | 'opencode'
  | 'gemini'
  | 'cursor'
  | 'workbuddy'
  | 'claude-desktop'
  | 'deepseek-harness'
  | 'custom';

export type AgentKind = 'cli' | 'gui' | 'hybrid';

export interface RecommendedModelOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
  supportedThinkingDepths?: ThinkingDepth[];
  defaultThinkingDepth?: ThinkingDepth;
}

export interface AgentModelsResponse {
  agentId: LocalAgentId;
  models: RecommendedModelOption[];
  status: 'ready' | 'unavailable' | 'unsupported';
}

export interface DetectedAgentInfo {
  id: LocalAgentId;
  name: string;
  kind: AgentKind;
  available: boolean;
  canDirectChat: boolean;
  cliAdapterId?: CliAdapterId;
  canAutoLinkMcp: boolean;
  mcpLinked: boolean;
  mcpLinkStatus: 'linked' | 'needs-update' | 'not-linked' | 'manual-only';
  mcpConfigPath: string | null;
  mcpConfigFormat?: 'toml' | 'json';
  resolvedPath: string | null;
  detectionSource?: 'binary' | 'app-bundle' | 'config-dir' | 'none';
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

export interface AgentPreferences {
  defaultAdapter?: string;
  defaultModels: Record<string, string>;
  defaultThinkingDepth?: ThinkingDepth;
  thinkingDepthByAgent?: Record<string, ThinkingDepth>;
  linkedAgents: string[];
  updatedAt?: string;
}

export interface AgentsStatusResponse {
  ok: true;
  checkedAt: string;
  platform: string;
  availableCount: number;
  directChatAvailableCount: number;
  linkedCount: number;
  recommendedAdapter: CliAdapterId | null;
  recommendedAgent: LocalAgentId | null;
  agents: DetectedAgentInfo[];
  clis: DetectedCliInfo[];
  agentPreferences: AgentPreferences;
  fallbackAdvice: CliFallbackAdvice;
}

export interface LinkAgentRequest {
  agentId: LocalAgentId;
  setAsDefault?: boolean;
  defaultModel?: string;
  thinkingDepth?: ThinkingDepth | null;
  dryRun?: boolean;
}

export interface LinkAgentResponse {
  ok: boolean;
  agentId: LocalAgentId;
  mode: 'auto' | 'manual';
  linked: boolean;
  alreadyLinked: boolean;
  changed: boolean;
  configPath: string | null;
  backupPath: string | null;
  format?: 'toml' | 'json';
  configSnippet?: string;
  fallbackCommand?: string;
  instructions: string[];
  message: string;
  entrypoint?: string;
  spaceDir?: string;
  entrypointExists?: boolean;
  error?: string | { code: string; message: string };
  agentPreferences?: AgentPreferences;
}

export interface UpdateAgentPreferencesRequest {
  defaultAdapter?: string | null;
  defaultModels?: Record<string, string | null>;
  defaultThinkingDepth?: ThinkingDepth | null;
  thinkingDepthByAgent?: Record<string, ThinkingDepth | null>;
  linkedAgents?: string[];
}

export interface UpdateAgentPreferencesResponse {
  ok: true;
  agentPreferences: AgentPreferences;
}

/* =========================================================
   Zero-Barrier Onboarding Discovery & Prompt Playbooks
   ========================================================= */
export interface DiscoveredObsidianVault {
  id: string;
  name: string;
  path: string;
  displayPath: string;
  source?: 'obsidian-config' | 'icloud' | 'documents-scan';
  isOpen?: boolean;
  estimatedMarkdownFiles?: number;
  recommendedConnectorId?: 'local-docs';
}

export interface DiscoveredLocalDocsFolder {
  id: string;
  name: string;
  path: string;
  displayPath: string;
  kind?: string;
  estimatedFiles?: number;
  recommendedConnectorId?: 'local-docs';
}

export interface DiscoveredAgentLogSource {
  id: string;
  agentId: string;
  agentName: string;
  path: string;
  displayPath: string;
  formats?: string[];
  estimatedSessions?: number;
  description?: string;
  recommendedConnectorId?: 'agent-logs';
}

export interface ExternalFeedPreset {
  id: string;
  name: string;
  icon?: string;
  category?: string;
  description?: string;
  keywords?: string[];
  rssUrls?: string[];
  recommendedConnectorId?: 'industry-radar';
}

export interface LocalDiscoverySummary {
  obsidianVaultCount: number;
  localDocsFolderCount: number;
  agentLogSourceCount: number;
  externalFeedPresetCount: number;
  totalLocalCandidates: number;
}

export interface LocalDiscoveryResult {
  scannedAt?: string;
  platform?: string;
  obsidianVaults: DiscoveredObsidianVault[];
  localDocsFolders: DiscoveredLocalDocsFolder[];
  agentLogSources: DiscoveredAgentLogSource[];
  externalFeedPresets: ExternalFeedPreset[];
  summary?: LocalDiscoverySummary;
}

export interface OnboardingPackSummary {
  id: string;
  name: string;
  icon: string;
  iconAsset?: string;
  category: 'core' | 'official' | 'installed' | 'custom';
  accentToken: string;
  description: string;
  enabled: boolean;
}

export interface OnboardingConfiguredExtraFolder {
  id: string;
  name: string;
  path: string;
  displayPath: string;
}

export interface OnboardingConfiguredConnectorItem {
  id: string;
  name: string;
  category: ConnectorCategory;
  configured: boolean;
  enabled: boolean;
  intervalMinutes: number;
  defaultIntervalMinutes: number;
  status: ConnectorSummary['status'];
  lastSyncAt?: string;
  lastError?: string;
  totalSyncedDocs: number;
  hasSecret: boolean;
  accountHint?: string;
}

export interface OnboardingConfiguredSources {
  localDocs: {
    configured: boolean;
    enabled: boolean;
    intervalMinutes: number;
    defaultIntervalMinutes: number;
    directories: string[];
    extraFolders: OnboardingConfiguredExtraFolder[];
    lastSyncAt?: string;
    totalSyncedDocs: number;
  };
  agentLogs: {
    configured: boolean;
    enabled: boolean;
    intervalMinutes: number;
    defaultIntervalMinutes: number;
    sources: string[];
    extraDirectories: string[];
    lastSyncAt?: string;
    totalSyncedDocs: number;
  };
  industryRadar: {
    configured: boolean;
    enabled: boolean;
    intervalMinutes: number;
    defaultIntervalMinutes: number;
    presetIds: string[];
    customRssUrls: string[];
    customKeywords: string[];
    lastSyncAt?: string;
    totalSyncedDocs: number;
  };
  otherConnectors: OnboardingConfiguredConnectorItem[];
}

export interface OnboardingDiscoveryResponse {
  ok: true;
  discoveredAt: string;
  discovery: LocalDiscoveryResult;
  configuredSources?: OnboardingConfiguredSources;
  kbStats: KbStats;
  connectorHealth: ConnectorHealthSummary;
  packs: {
    enabledPacks: string[];
    officialPacks: OnboardingPackSummary[];
    customPacks: OnboardingPackSummary[];
  };
}

export type OnboardingPromptId =
  | 'knowledge-onboarding'
  | 'hobby-crafting'
  | 'full-zero-barrier-setup'
  | 'craft-single-module';

export interface BuiltOnboardingPrompt {
  id: OnboardingPromptId;
  title: string;
  subtitle: string;
  badge: string;
  deliveryMode?: string;
  systemPrompt: string;
  copyPrompt: string;
  suggestedUserMessage: string;
  recommendedTools: string[];
}

export interface OnboardingPromptsResponse {
  ok: true;
  generatedAt: string;
  prompts: Record<OnboardingPromptId, BuiltOnboardingPrompt>;
}

export interface ChatToolTrace {
  retrieval?: KbRetrieval;
  callId?: string;
  toolName: string;
  server?: string;
  input?: unknown;
  output?: unknown;
  summary?: string;
  isError?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: string;
  adapterId?: CliAdapterId;
  attachedContext?: AttachedKbSnippet[];
  citations?: CitationRef[];
  toolTraces?: ChatToolTrace[];
  status?: 'completed' | 'aborted' | 'error';
  errorMessage?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  adapterId: CliAdapterId;
  externalSessionId?: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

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

/* =========================================================
   Scheduler, Doctor & MCP Config Types
   ========================================================= */
export interface ConnectorSchedulerRecord {
  connectorId: string;
  lastSyncedAt: string | null;
  lastAttemptAt: string | null;
  lastStatus: 'idle' | 'running' | 'success' | 'skipped' | 'error';
  lastAdded: number;
  lastUpdated: number;
  lastError?: string;
  nextDueAt: string | null;
}

export interface SchedulerRunLog {
  id: string;
  layer: 'sync';
  targetId: string;
  trigger: 'scheduled' | 'catchup' | 'manual';
  status: 'success' | 'skipped' | 'error';
  reason?: string;
  summary: string;
  timestamp: string;
  durationMs: number;
}

export interface SchedulerState {
  schemaVersion: string;
  updatedAt: string;
  connectorStates: Record<string, ConnectorSchedulerRecord>;
  recentLogs: SchedulerRunLog[];
}

export interface SchedulerStateResponse {
  ok: boolean;
  state: SchedulerState;
  running: boolean;
}

export interface DeleteConnectorConfigResponse {
  ok: true;
  connectorId: string;
  connector: ConnectorSummary;
  healthSummary: ConnectorHealthSummary;
  purgedDocs?: boolean;
  purgeResult?: {
    connectorId: string;
    deletedDocuments: number;
    deletedChunks: number;
    deletedFiles: number;
  };
  kbStats?: KbStats;
}

export interface CommonDirItem {
  label: string;
  path: string;
  displayPath: string;
  exists: boolean;
}

export interface CommonDirsResponse {
  ok: true;
  dirs: CommonDirItem[];
}

export interface CheckLocalPathResponse {
  ok: true;
  exists: boolean;
  isDirectory: boolean;
  resolvedPath: string;
  displayPath: string;
}

export interface SpaceResetOptions {
  mode?: 'clean-start' | 'clear-kb';
  clearKb?: boolean;
  clearChatSessions?: boolean;
  clearConnectors?: boolean;
  keepPacks?: string[];
  nickname?: string;
}

export interface SpaceResetResponse {
  ok: boolean;
  mode?: 'clean-start' | 'clear-kb';
  backupDir?: string;
  enabledPacks?: string[];
  clearedKb?: boolean;
  clearedChatSessions?: boolean;
  clearedConnectors?: boolean;
}

export type DoctorCheckStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheckItem {
  id: string;
  title: string;
  status: DoctorCheckStatus;
  summary: string;
  details?: Record<string, unknown>;
  fixCommand?: string;
  fixHint?: string;
}

export interface DoctorReport {
  ok: boolean;
  overallStatus: 'healthy' | 'warning' | 'error';
  timestamp: string;
  repoRoot: string;
  spaceDir: string;
  port: number;
  platform: string;
  nodeVersion: string;
  summary: {
    pass: number;
    warn: number;
    fail: number;
    total: number;
  };
  checks: DoctorCheckItem[];
}

export type SingleMcpClient =
  | 'codex'
  | 'claude'
  | 'cursor'
  | 'workbuddy'
  | 'opencode'
  | 'deepseek-harness'
  | 'antigravity';

export interface McpClientCard {
  id: SingleMcpClient;
  displayName: string;
  targetPath: string;
  format: 'toml' | 'json';
  copyContent: string;
  cliCommand?: string;
  setupHint: string;
}

export interface GeneratedMcpConfig {
  ok?: boolean;
  repoRoot: string;
  entrypoint: string;
  nodeCommand?: string;
  isDesktopRuntime?: boolean;
  spaceDir: string;
  buildCommand: string;
  buildNote: string;
  client: string;
  clients: McpClientCard[];
}

export interface V2SseCounters {
  connectors: number;
  kb: number;
  scheduler: number;
  plugins?: number;
  sync?: number;
  chat?: number;
  vault?: number;
  agents?: number;
  updater?: number;
  member?: number;
  notifications?: number;
  weather?: number;
  deskPreferences?: number;
  obsidian?: number;
  energy?: number;
}
