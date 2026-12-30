import type {
  AgentStreamEvent,
  AgentModelsResponse,
  AgentsStatusResponse,
  LocalAgentId,
  AttachedKbSnippet,
  AutopilotBriefingConfig,
  BriefingTriggerMode,
  BriefingTriggerResponse,
  ChatSession,
  CheckLocalPathResponse,
  CliAdapterId,
  CliDetectionReport,
  CommonDirsResponse,
  ConnectorHealthSummary,
  ConnectorImportResponse,
  ConnectorSummary,
  ConnectorSyncResponse,
  ConnectorTestResponse,
  ConnectorsListResponse,
  DeleteConnectorConfigResponse,
  DemoSeedResponse,
  DoctorReport,
  GeneratedMcpConfig,
  KbDocumentDetail,
  KbReindexResponse,
  KbSearchResult,
  KbStats,
  LinkAgentRequest,
  LinkAgentResponse,
  ManualChatIngestResponse,
  OnboardingDiscoveryResponse,
  OnboardingPromptsResponse,
  SchedulerState,
  SchedulerStateResponse,
  SpaceResetOptions,
  SpaceResetResponse,
  StoredDocument,
  ThinkingDepth,
  UpdateAgentPreferencesRequest,
  UpdateAgentPreferencesResponse
} from '../types/v2.js';

const inFlightGets = new Map<string, Promise<unknown>>();
let briefingBurstUntil = 0;
let briefingBurstKbStats: KbStats | null = null;
let briefingBurstConnectors: ConnectorsListResponse | null = null;

function invalidateBriefingBurstCache(): void {
  briefingBurstUntil = 0;
  briefingBurstKbStats = null;
  briefingBurstConnectors = null;
}

/** Reset in-memory GET deduplication state (primarily for test isolation). */
export function resetV2ApiCache(): void {
  inFlightGets.clear();
  invalidateBriefingBurstCache();
}

function startBriefingBurstWindow(durationMs = 350): void {
  briefingBurstKbStats = null;
  briefingBurstConnectors = null;
  briefingBurstUntil = Date.now() + durationMs;
}

function dedupeInFlight<T>(key: string, factory: () => Promise<T>): Promise<T> {
  const existing = inFlightGets.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }
  const promise = factory().finally(() => {
    if (inFlightGets.get(key) === promise) {
      inFlightGets.delete(key);
    }
  });
  inFlightGets.set(key, promise);
  return promise;
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `${fallback} (${res.status})`;
    try {
      const json = JSON.parse(text) as {
        message?: string;
        error?: string | { code?: string; message?: string };
      };
      if (typeof json.message === 'string' && json.message) {
        return res.status === 404 && !json.message.includes('404')
          ? `${json.message} (404)`
          : json.message;
      }
      if (typeof json.error === 'string' && json.error) {
        return res.status === 404 && !json.error.includes('404')
          ? `${json.error} (404)`
          : json.error;
      }
      if (json.error && typeof json.error === 'object') {
        const nestedMessage =
          (typeof json.error.message === 'string' && json.error.message) ||
          (typeof json.error.code === 'string' && json.error.code);
        if (nestedMessage) {
          return res.status === 404 && !nestedMessage.includes('404')
            ? `${nestedMessage} (404)`
            : nestedMessage;
        }
      }
    } catch {
      // plain text fallback
    }
    return `${fallback} (${res.status}): ${text.slice(0, 200)}`;
  } catch {
    return `${fallback} (${res.status})`;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit, fallbackError = '请求失败'): Promise<T> {
  const res = await fetch(url, {
    cache: 'no-store',
    ...init,
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {})
    }
  });
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, fallbackError));
  }
  return (await res.json()) as T;
}

/* =========================================================
   Connectors & Demo Seed API
   ========================================================= */
export async function fetchConnectors(): Promise<ConnectorsListResponse> {
  if (briefingBurstConnectors && Date.now() <= briefingBurstUntil) {
    return briefingBurstConnectors;
  }
  return dedupeInFlight('GET:/api/connectors', async () => {
    const res = await fetchJson<ConnectorsListResponse>(
      '/api/connectors',
      undefined,
      '加载连接器列表失败'
    );
    if (Date.now() <= briefingBurstUntil) {
      briefingBurstConnectors = res;
    }
    return res;
  });
}

export async function saveConnectorConfig(
  connectorId: string,
  payload: {
    settings?: Record<string, unknown>;
    secrets?: Record<string, string | null | undefined>;
    enabled?: boolean;
    intervalMinutes?: number;
  }
): Promise<{ ok: true; connector: ConnectorSummary; healthSummary: ConnectorHealthSummary }> {
  invalidateBriefingBurstCache();
  return fetchJson(
    `/api/connectors/${encodeURIComponent(connectorId)}/config`,
    {
      method: 'POST',
      body: JSON.stringify(payload)
    },
    '保存连接器配置失败'
  );
}

export async function deleteConnectorConfig(
  connectorId: string,
  opts?: { purgeDocs?: boolean }
): Promise<DeleteConnectorConfigResponse> {
  invalidateBriefingBurstCache();
  const qs = opts?.purgeDocs ? '?purgeDocs=true' : '';
  const res = await fetchJson<DeleteConnectorConfigResponse>(
    `/api/connectors/${encodeURIComponent(connectorId)}/config${qs}`,
    { method: 'DELETE' },
    '断开连接器失败'
  );
  if (opts?.purgeDocs && !res.kbStats) {
    try {
      res.kbStats = await fetchKbStats();
    } catch {
      // Non-fatal; caller can still refresh stats separately
    }
  }
  return res;
}

export async function testConnector(
  connectorId: string,
  payload?: {
    settings?: Record<string, unknown>;
    secrets?: Record<string, string | null | undefined>;
  }
): Promise<ConnectorTestResponse> {
  return fetchJson(
    `/api/connectors/${encodeURIComponent(connectorId)}/test`,
    {
      method: 'POST',
      body: JSON.stringify(payload ?? {})
    },
    '测试连接失败'
  );
}

export interface DocumentFolder {
  displayPath?: string;
  path: string;
  name: string;
  kind: string;
}

export function fetchDocumentFolders(): Promise<{ folders: DocumentFolder[] }> {
  return fetchJson('/api/system/document-folders', undefined, '无法查找本机文档');
}

export async function exportAgentSessions(settings: Record<string, unknown>): Promise<Blob> {
  const res = await fetch('/api/connectors/agent-logs/export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings })
  });
  if (!res.ok) throw new Error(await parseErrorMessage(res, '导出会话失败'));
  const file = await res.blob();
  if (!file.size) throw new Error('未找到可导出的有效对话。');
  return file;
}

export async function syncConnector(
  connectorId: string,
  mode: 'incremental' | 'full' = 'incremental'
): Promise<ConnectorSyncResponse> {
  invalidateBriefingBurstCache();
  return fetchJson(
    `/api/connectors/${encodeURIComponent(connectorId)}/sync`,
    {
      method: 'POST',
      body: JSON.stringify({ mode })
    },
    '同步数据源失败'
  );
}

export async function importConnectorFiles(
  connectorId: string,
  files: Array<{ name: string; contentText?: string; contentBase64?: string }>
): Promise<ConnectorImportResponse> {
  invalidateBriefingBurstCache();
  return fetchJson(
    `/api/connectors/${encodeURIComponent(connectorId)}/import`,
    {
      method: 'POST',
      body: JSON.stringify({ files })
    },
    '导入文件失败'
  );
}

export async function ingestManualChat(payload: {
  title?: string;
  text: string;
  participants?: string[];
  occurredAt?: string;
  tags?: string[];
}): Promise<ManualChatIngestResponse> {
  invalidateBriefingBurstCache();
  return fetchJson(
    '/api/connectors/chat-stream/manual',
    {
      method: 'POST',
      body: JSON.stringify(payload)
    },
    '粘贴对话入库失败'
  );
}

export async function seedDemoSandbox(options?: {
  enableJarvisPack?: boolean;
  switchTheme?: string;
}): Promise<DemoSeedResponse> {
  invalidateBriefingBurstCache();
  return fetchJson(
    '/api/demo/seed',
    {
      method: 'POST',
      body: JSON.stringify(options ?? { enableJarvisPack: true })
    },
    '载入演示数据失败'
  );
}

/* =========================================================
   System Local Path & Space Reset Helpers
   ========================================================= */
export async function fetchCommonDirs(): Promise<CommonDirsResponse> {
  return dedupeInFlight('GET:/api/system/common-dirs', () =>
    fetchJson<CommonDirsResponse>(
      '/api/system/common-dirs',
      undefined,
      '读取常用本地目录失败'
    )
  );
}

export async function checkLocalPath(localPath: string): Promise<CheckLocalPathResponse> {
  return fetchJson<CheckLocalPathResponse>(
    '/api/system/check-path',
    {
      method: 'POST',
      body: JSON.stringify({ path: localPath })
    },
    '校验本地路径失败'
  );
}

export async function resetSpace(opts?: SpaceResetOptions): Promise<SpaceResetResponse> {
  invalidateBriefingBurstCache();
  return fetchJson<SpaceResetResponse>(
    '/api/space/reset',
    {
      method: 'POST',
      body: JSON.stringify(opts ?? { mode: 'clean-start', clearKb: true })
    },
    '重置个人工作空间失败'
  );
}

export async function saveLayoutPatchFallback(
  patch: Record<string, unknown>
): Promise<{ ok: boolean }> {
  return fetchJson<{ ok: boolean }>(
    '/api/layout',
    {
      method: 'POST',
      body: JSON.stringify(patch)
    },
    '保存工作台设置失败'
  );
}

/* =========================================================
   Knowledge Base API
   ========================================================= */
export async function fetchKbStats(): Promise<KbStats> {
  if (briefingBurstKbStats && Date.now() <= briefingBurstUntil) {
    return briefingBurstKbStats;
  }
  return dedupeInFlight('GET:/api/kb/stats', async () => {
    const data = await fetchJson<KbStats & { ok?: boolean; stats?: KbStats }>(
      '/api/kb/stats',
      undefined,
      '获取知识库统计失败'
    );
    const stats = data.stats ?? data;
    if (Date.now() <= briefingBurstUntil) {
      briefingBurstKbStats = stats;
    }
    return stats;
  });
}

export interface KbSearchParams {
  query: string;
  connectorIds?: string[];
  author?: string;
  dateFrom?: string;
  dateTo?: string;
  tags?: string[];
  limit?: number;
  offset?: number;
}

export async function searchKb(params: KbSearchParams): Promise<KbSearchResult> {
  const qs = new URLSearchParams();
  qs.set('q', params.query);
  if (params.connectorIds && params.connectorIds.length > 0) {
    qs.set('connectorIds', params.connectorIds.join(','));
  }
  if (params.author?.trim()) qs.set('author', params.author.trim());
  if (params.dateFrom?.trim()) qs.set('dateFrom', params.dateFrom.trim());
  if (params.dateTo?.trim()) qs.set('dateTo', params.dateTo.trim());
  if (params.tags && params.tags.length > 0) {
    qs.set('tags', params.tags.join(','));
  }
  if (params.limit !== undefined) qs.set('limit', String(params.limit));
  if (params.offset !== undefined) qs.set('offset', String(params.offset));
  return fetchJson<KbSearchResult>(`/api/kb/search?${qs.toString()}`, undefined, '检索知识库失败');
}

export async function fetchRecentKbDocs(options?: {
  connectorIds?: string[];
  limit?: number;
}): Promise<{ documents: StoredDocument[]; total: number }> {
  const qs = new URLSearchParams();
  if (options?.connectorIds && options.connectorIds.length > 0) {
    qs.set('connectorIds', options.connectorIds.join(','));
  }
  qs.set('limit', String(options?.limit ?? 20));
  return fetchJson(`/api/kb/recent?${qs.toString()}`, undefined, '获取最近文档失败');
}

export async function fetchKbDoc(docId: string): Promise<KbDocumentDetail> {
  return fetchJson<KbDocumentDetail>(
    `/api/kb/docs/${encodeURIComponent(docId)}?includeContent=true`,
    undefined,
    '读取知识库原文失败'
  );
}

export async function reindexKb(): Promise<KbReindexResponse> {
  invalidateBriefingBurstCache();
  return fetchJson<KbReindexResponse>(
    '/api/kb/reindex',
    { method: 'POST', body: JSON.stringify({}) },
    '重建 FTS5 索引失败'
  );
}

/* =========================================================
   Chat & Local CLI Bridge API (including SSE Streaming)
   ========================================================= */
export async function fetchLocalClis(customCommand?: string): Promise<CliDetectionReport> {
  const qs = customCommand ? `?customCommand=${encodeURIComponent(customCommand)}` : '';
  return fetchJson<CliDetectionReport>(`/api/chat/clis${qs}`, undefined, '探测本机 CLI 失败');
}

export function fetchAgentModels(agentId: LocalAgentId, refresh = false): Promise<AgentModelsResponse> {
  const url = `/api/agents/models?agentId=${encodeURIComponent(agentId)}${refresh ? '&refresh=1' : ''}`;
  return dedupeInFlight(url, () => fetchJson<AgentModelsResponse>(url, { cache: 'no-store' }, '获取模型失败'));
}

export async function fetchAgentsStatus(): Promise<AgentsStatusResponse> {
  return dedupeInFlight('GET:/api/agents/status', () =>
    fetchJson<AgentsStatusResponse>(
      '/api/agents/status',
      undefined,
      '探测本机 AI 智能体状态失败'
    )
  );
}

export async function linkLocalAgent(payload: LinkAgentRequest): Promise<LinkAgentResponse> {
  return fetchJson<LinkAgentResponse>(
    '/api/agents/link',
    {
      method: 'POST',
      body: JSON.stringify(payload)
    },
    '一键关联本地智能体失败'
  );
}

export async function updateAgentPreferences(
  payload: UpdateAgentPreferencesRequest
): Promise<UpdateAgentPreferencesResponse> {
  return fetchJson<UpdateAgentPreferencesResponse>(
    '/api/agents/preferences',
    {
      method: 'PATCH',
      body: JSON.stringify(payload)
    },
    '保存默认模型与智能体偏好失败'
  );
}

export async function fetchOnboardingDiscovery(): Promise<OnboardingDiscoveryResponse> {
  return dedupeInFlight('GET:/api/onboarding/discovery', () =>
    fetchJson<OnboardingDiscoveryResponse>(
      '/api/onboarding/discovery',
      undefined,
      '探测本地知识源与模块目录失败'
    )
  );
}

export async function fetchOnboardingPrompts(params?: {
  hobby?: string;
  intent?: string;
  agentName?: string;
  mode?: 'cli' | 'gui';
}): Promise<OnboardingPromptsResponse> {
  const qs = new URLSearchParams();
  if (params?.hobby?.trim()) qs.set('hobby', params.hobby.trim());
  if (params?.intent?.trim()) qs.set('intent', params.intent.trim());
  if (params?.agentName?.trim()) qs.set('agentName', params.agentName.trim());
  if (params?.mode) qs.set('mode', params.mode);
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return fetchJson<OnboardingPromptsResponse>(
    `/api/onboarding/prompts${suffix}`,
    undefined,
    '加载引导提示词模板失败'
  );
}

export async function fetchChatSessions(): Promise<ChatSession[]> {
  const data = await fetchJson<{ ok: boolean; sessions: ChatSession[] }>(
    '/api/chat/sessions',
    undefined,
    '加载对话会话列表失败'
  );
  return data.sessions ?? [];
}

export async function createChatSession(payload: {
  title?: string;
  adapterId: CliAdapterId;
}): Promise<ChatSession> {
  const data = await fetchJson<{ ok: boolean; session: ChatSession }>(
    '/api/chat/sessions',
    {
      method: 'POST',
      body: JSON.stringify(payload)
    },
    '新建对话会话失败'
  );
  return data.session;
}

export async function deleteChatSession(sessionId: string): Promise<void> {
  await fetchJson(
    `/api/chat/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE' },
    '删除对话会话失败'
  );
}

export interface StreamChatTurnParams {
  systemPromptHint?: string;
  sessionId?: string;
  adapterId: CliAdapterId;
  message: string;
  model?: string;
  thinkingDepth?: ThinkingDepth;
  attachedContext?: AttachedKbSnippet[];
  customCommand?: string;
  vaultSessionToken?: string | null;
  signal?: AbortSignal;
  onEvent: (event: AgentStreamEvent) => void;
}

/**
 * Streams `POST /api/chat/stream` SSE frames (`event: agent-event\ndata: {...}\n\n`).
 */
export async function streamChatTurn(params: StreamChatTurnParams): Promise<void> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream'
  };
  if (params.vaultSessionToken) {
    headers['X-CZero-Vault-Token'] = params.vaultSessionToken;
  }

  const res = await fetch('/api/chat/stream', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      sessionId: params.sessionId,
      adapterId: params.adapterId,
      message: params.message,
      ...(params.model?.trim() ? { model: params.model.trim() } : {}),
      ...(params.thinkingDepth ? { thinkingDepth: params.thinkingDepth } : {}),
      systemPromptHint: params.systemPromptHint,
      attachedContext: params.attachedContext,
      customCommand: params.customCommand
    }),
    signal: params.signal
  });

  if (!res.ok) {
    throw new Error(await parseErrorMessage(res, '发起对话流失败'));
  }

  const processFrames = (rawBuffer: string): string => {
    const normalized = rawBuffer.replace(/\r\n/g, '\n');
    const frames = normalized.split('\n\n');
    const remainder = frames.pop() ?? '';

    for (const frame of frames) {
      const trimmed = frame.trim();
      if (!trimmed || trimmed.startsWith(':')) continue;

      let eventName = 'message';
      const dataLines: string[] = [];

      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) {
          eventName = line.slice('event:'.length).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice('data:'.length).trimStart());
        }
      }

      if (dataLines.length === 0) continue;
      if (eventName !== 'agent-event' && eventName !== 'message') continue;

      const jsonRaw = dataLines.join('\n');
      try {
        const parsed = JSON.parse(jsonRaw) as AgentStreamEvent;
        params.onEvent(parsed);
      } catch {
        // Ignore malformed partial frame
      }
    }

    return remainder;
  };

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          if (buffer.trim()) {
            processFrames(`${buffer}\n\n`);
          }
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        buffer = processFrames(buffer);
      }
    } finally {
      reader.releaseLock();
    }
    return;
  }

  // Fallback for environments where Response.body is unavailable (e.g., mocked text response)
  const fullText = await res.text();
  processFrames(`${fullText}\n\n`);
}

/* =========================================================
   Scheduler, Doctor & MCP Configs API
   ========================================================= */
export async function fetchSchedulerState(): Promise<SchedulerStateResponse> {
  return dedupeInFlight('GET:/api/scheduler/state', () =>
    fetchJson<SchedulerStateResponse>(
      '/api/scheduler/state',
      undefined,
      '获取调度状态失败'
    )
  );
}

export async function updateAutopilotConfig(
  patch: Partial<AutopilotBriefingConfig>
): Promise<{ ok: boolean; autopilot: AutopilotBriefingConfig; state: SchedulerState }> {
  return fetchJson(
    '/api/scheduler/autopilot',
    {
      method: 'POST',
      body: JSON.stringify(patch)
    },
    '保存晨报设置失败'
  );
}

export async function triggerBriefing(opts?: {
  mode?: BriefingTriggerMode;
  force?: boolean;
}): Promise<BriefingTriggerResponse> {
  const payload: { mode?: BriefingTriggerMode; force?: boolean } = {};
  if (opts?.mode !== undefined) payload.mode = opts.mode;
  if (opts?.force !== undefined) payload.force = opts.force;

  const res = await fetchJson<BriefingTriggerResponse>(
    '/api/scheduler/briefing',
    {
      method: 'POST',
      body: JSON.stringify(payload)
    },
    '触发跨源晨报失败'
  );
  // Coalesce burst /api/kb/stats and /api/connectors refreshes triggered by SSE + manual reload
  startBriefingBurstWindow(350);
  return res;
}

export async function triggerBriefingNow(
  forceOrOpts: boolean | { mode?: BriefingTriggerMode; force?: boolean } = false
): Promise<BriefingTriggerResponse> {
  if (typeof forceOrOpts === 'boolean') {
    return triggerBriefing({ force: forceOrOpts });
  }
  return triggerBriefing(forceOrOpts);
}

export async function fetchDoctorReport(): Promise<DoctorReport> {
  return fetchJson<DoctorReport>('/api/doctor', undefined, '获取环境体检报告失败');
}

export async function fetchMcpConfigs(client = 'all'): Promise<GeneratedMcpConfig> {
  return fetchJson<GeneratedMcpConfig>(
    `/api/mcp-configs?client=${encodeURIComponent(client)}`,
    undefined,
    '获取 MCP 配置失败'
  );
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      return document.execCommand('copy');
    } finally {
      textarea.remove();
    }
  } catch {
    return false;
  }
}
