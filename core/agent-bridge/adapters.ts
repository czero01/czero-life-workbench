import path from 'node:path';
import { KbRetrievalSchema } from '../schema/kb-retrieval.js';
import { buildOnDemandPrivacyGuardrail } from '../prompts/jarvis-system-prompt.js';
import type {
  AgentStreamEvent,
  AttachedKbSnippet,
  CitationRef,
  CliAdapterId,
  ThinkingDepth
} from './types.js';

export interface AdapterBuildContext {
  adapterId: CliAdapterId;
  binaryPath: string;
  effectivePrompt: string;
  repoRoot: string;
  spaceDir: string;
  mcpEntrypoint: string;
  mcpConfigPath?: string;
  externalSessionId?: string;
  model?: string;
  defaultModel?: string;
  thinkingDepth?: ThinkingDepth;
  defaultThinkingDepth?: ThinkingDepth;
  customCommandTemplate?: string;
  customEnv?: Record<string, string>;
  baseEnv: NodeJS.ProcessEnv;
}

export interface AdapterInvocation {
  command: string;
  args: string[];
  stdinText?: string;
  env: Record<string, string>;
}

export interface StreamParseState {
  externalSessionId?: string;
  streamedTextBuffer: string;
  seenCitationIds: Set<string>;
  toolNameByCallId: Map<string, string>;
  startedToolCallIds: Set<string>;
  attachedByDocId: Map<string, AttachedKbSnippet>;
  emittedAnyDelta: boolean;
}

export function createStreamParseState(
  attachedContext?: AttachedKbSnippet[]
): StreamParseState {
  const attachedByDocId = new Map<string, AttachedKbSnippet>();
  for (const snippet of attachedContext ?? []) {
    attachedByDocId.set(snippet.docId, snippet);
  }
  return {
    streamedTextBuffer: '',
    seenCitationIds: new Set<string>(),
    toolNameByCallId: new Map<string, string>(),
    startedToolCallIds: new Set<string>(),
    attachedByDocId,
    emittedAnyDelta: false
  };
}

/**
 * Resolves the Node executable path used in generated MCP configs.
 * Under the Tauri desktop client (`CZERO_NODE_BIN`), points directly to the
 * bundled Node 22 Sidecar so external AI Agents work even when the user has
 * no system-wide Node.js installed.
 */
export function resolveMcpNodeCommand(env: NodeJS.ProcessEnv = process.env): string {
  const desktopNode = env.CZERO_NODE_BIN?.trim();
  if (desktopNode) {
    return path.resolve(desktopNode);
  }
  return 'node';
}

export function resolveMcpEntrypoint(
  repoRoot: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const desktopShim = env.CZERO_MCP_SHIM?.trim();
  if (desktopShim) {
    return path.resolve(desktopShim);
  }
  return path.resolve(
    repoRoot,
    'dist',
    'server',
    'core',
    'mcp-server',
    'index.js'
  );
}

export function buildMcpConfigJson(
  repoRoot: string,
  spaceDir: string,
  env: NodeJS.ProcessEnv = process.env
): Record<string, unknown> {
  const nodeCommand = resolveMcpNodeCommand(env);
  const entrypoint = resolveMcpEntrypoint(repoRoot, env);
  return {
    mcpServers: {
      'czero-workbench': {
        command: nodeCommand,
        args: [entrypoint],
        env: {
          CZERO_SPACE_DIR: path.resolve(spaceDir)
        }
      }
    }
  };
}

export const CZERO_WORKBENCH_MCP_TOOLS = [
  'workbench_get_context',
  'workbench_upsert_data',
  'workbench_manage_layout',
  'workbench_create_custom_pack',
  'workbench_list_catalog',
  'kb_search',
  'kb_get_doc',
  'connector_status',
  'connector_sync',
  'connector_discover',
  'connector_configure'
] as const;

export function resolveEffectiveModel(
  explicitModel?: string,
  fallbackModel?: string
): string | undefined {
  const explicit = explicitModel?.trim();
  if (explicit) return explicit;
  const fallback = fallbackModel?.trim();
  if (fallback) return fallback;
  return undefined;
}

export function buildOpenCodeMcpOverlay(
  repoRoot: string,
  spaceDir: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const nodeCommand = resolveMcpNodeCommand(env);
  const entrypoint = resolveMcpEntrypoint(repoRoot, env);
  return JSON.stringify({
    mcp: {
      servers: {
        'czero-workbench': {
          type: 'local',
          command: [nodeCommand, entrypoint],
          environment: {
            CZERO_SPACE_DIR: path.resolve(spaceDir)
          },
          enabled: true
        }
      }
    }
  });
}

export function resolveEffectiveThinkingDepth(
  explicitDepth?: ThinkingDepth,
  fallbackDepth?: ThinkingDepth
): Exclude<ThinkingDepth, 'auto'> | undefined {
  const candidate = explicitDepth ?? fallbackDepth;
  if (!candidate || candidate === 'auto') return undefined;
  return candidate;
}

export function mapAntigravityEffort(
  depth: Exclude<ThinkingDepth, 'auto'> | undefined,
  model?: string
): string | undefined {
  if (!depth) return undefined;
  if (model && /orchestrator/i.test(model)) {
    return undefined;
  }
  if (
    depth === 'xhigh' &&
    model &&
    /^(claude-|gemini-4-carbon|gemini-3[.-])/i.test(model)
  ) {
    return 'high';
  }
  return depth;
}

export function mapClaudeEffortLevel(
  depth: Exclude<ThinkingDepth, 'auto'> | undefined
): string | undefined {
  if (!depth) return undefined;
  return depth === 'xhigh' ? 'max' : depth;
}

export function adapterNeedsTempMcpConfig(adapterId: CliAdapterId): boolean {
  return adapterId === 'claude' || adapterId === 'custom';
}

export function buildEffectivePrompt(options: {
  prompt: string;
  attachedContext?: AttachedKbSnippet[];
  systemPromptHint?: string;
}): string {
  const trimmedPrompt = options.prompt.trim();
  const sections: string[] = [];

  const trimmedHint = options.systemPromptHint?.trim() ?? '';
  if (trimmedHint.length > 0) {
    sections.push(trimmedHint);
  }
  if (!trimmedHint.includes('my-space/.vault/')) {
    sections.push(buildOnDemandPrivacyGuardrail());
  }

  const attached = options.attachedContext ?? [];
  if (attached.length > 0) {
    const snippetBlocks = attached.map((item, idx) => {
      const metaParts = [
        `docId: ${item.docId}`,
        `来源: ${item.sourceLabel}`
      ];
      if (item.connectorId) metaParts.push(`connector: ${item.connectorId}`);
      if (item.occurredAt) metaParts.push(`时间: ${item.occurredAt}`);
      return [
        `### 参考片段 ${idx + 1}: ${item.title}`,
        `(${metaParts.join(' | ')})`,
        item.snippet.trim()
      ].join('\n');
    });

    sections.push(
      [
        '【用户从本地知识库带入的参考片段】',
        '请优先结合以下片段回答，需要核对完整原文或拓展检索时可调用 `kb_get_doc` / `kb_search`；引用时请在句末标注 `[doc:<docId>]`。',
        '',
        ...snippetBlocks
      ].join('\n')
    );
  }

  sections.push(trimmedPrompt);
  return sections.join('\n\n---\n\n');
}

/**
 * Safely tokenize a custom CLI command template into argv elements WITHOUT invoking a shell.
 * Placeholder variables like `{{prompt}}` and `{{mcpConfigPath}}` are substituted AFTER
 * tokenization so user prompts containing spaces, quotes, `;`, `$()`, or backticks can NEVER
 * split into extra arguments or trigger shell injection.
 */
export function tokenizeCommandTemplate(
  template: string,
  variables: Record<string, string>
): string[] {
  if (!template || template.includes('\0')) {
    throw new Error('Invalid custom command template');
  }

  const rawTokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaping = false;
  let hasTokenContent = false;

  for (let i = 0; i < template.length; i += 1) {
    const ch = template[i];

    if (escaping) {
      current += ch;
      escaping = false;
      hasTokenContent = true;
      continue;
    }

    if (ch === '\\' && quote !== "'") {
      escaping = true;
      continue;
    }

    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
        hasTokenContent = true;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      hasTokenContent = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasTokenContent) {
        rawTokens.push(current);
        current = '';
        hasTokenContent = false;
      }
      continue;
    }

    current += ch;
    hasTokenContent = true;
  }

  if (escaping) {
    current += '\\';
    hasTokenContent = true;
  }
  if (quote !== null) {
    throw new Error(`Unterminated ${quote} quote in custom command template`);
  }
  if (hasTokenContent) {
    rawTokens.push(current);
  }
  if (rawTokens.length === 0) {
    throw new Error('Custom command template must specify an executable command');
  }

  const placeholderRegex = /\{\{([a-zA-Z0-9_]+)\}\}/g;
  return rawTokens.map((token) =>
    token.replace(placeholderRegex, (match, key: string) =>
      Object.prototype.hasOwnProperty.call(variables, key)
        ? variables[key]
        : match
    )
  );
}

function buildCleanEnv(
  baseEnv: NodeJS.ProcessEnv,
  overrides: Record<string, string | undefined>
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (typeof v === 'string') {
      result[k] = v;
    }
  }
  for (const [k, v] of Object.entries(overrides)) {
    if (typeof v === 'string') {
      result[k] = v;
    }
  }
  return result;
}

export function buildCliInvocation(ctx: AdapterBuildContext): AdapterInvocation {
  const resolvedSpace = path.resolve(ctx.spaceDir);
  const resolvedRoot = path.resolve(ctx.repoRoot);
  const effectiveModel = resolveEffectiveModel(ctx.model, ctx.defaultModel);
  const effectiveThinkingDepth = resolveEffectiveThinkingDepth(
    ctx.thinkingDepth,
    ctx.defaultThinkingDepth
  );
  const commonEnv = buildCleanEnv(ctx.baseEnv, {
    CZERO_SPACE_DIR: resolvedSpace,
    CZERO_ROOT: resolvedRoot,
    ...(ctx.mcpConfigPath ? { CZERO_MCP_CONFIG: ctx.mcpConfigPath } : {}),
    ...(effectiveThinkingDepth
      ? { CZERO_THINKING_DEPTH: effectiveThinkingDepth }
      : {}),
    ...(ctx.customEnv ?? {})
  });

  switch (ctx.adapterId) {
    case 'codex': {
      // Verified against `codex exec --help`, `codex exec resume --help`, and live `codex-cli 0.180.0`.
      // `-c` accepts dotted TOML overrides so MCP auto-wires and pre-approves all czero_workbench
      // tools non-interactively without editing ~/.codex/config.toml.
      const nodeCmd = resolveMcpNodeCommand(ctx.baseEnv);
      const mcpConfigOverrides = [
        '-c',
        `mcp_servers.czero_workbench.command=${JSON.stringify(nodeCmd)}`,
        '-c',
        `mcp_servers.czero_workbench.args=[${JSON.stringify(ctx.mcpEntrypoint)}]`,
        '-c',
        `mcp_servers.czero_workbench.env.CZERO_SPACE_DIR=${JSON.stringify(resolvedSpace)}`,
        ...CZERO_WORKBENCH_MCP_TOOLS.flatMap((toolName) => [
          '-c',
          `mcp_servers.czero_workbench.tools.${toolName}.approval_mode="approve"`
        ])
      ];

      if (ctx.externalSessionId) {
        const args = [
          'exec',
          'resume',
          '--json',
          '--skip-git-repo-check',
          ...mcpConfigOverrides
        ];
        if (effectiveModel) {
          args.push('-m', effectiveModel);
        }
        if (effectiveThinkingDepth) {
          args.push('--effort', effectiveThinkingDepth);
        }
        args.push(ctx.externalSessionId, '-');
        return {
          command: ctx.binaryPath,
          args,
          stdinText: ctx.effectivePrompt,
          env: commonEnv
        };
      }

      const args = [
        'exec',
        '--json',
        '--skip-git-repo-check',
        '-C',
        resolvedRoot,
        ...mcpConfigOverrides
      ];
      if (effectiveModel) {
        args.push('-m', effectiveModel);
      }
      if (effectiveThinkingDepth) {
        args.push('--effort', effectiveThinkingDepth);
      }
      args.push('-');
      return {
        command: ctx.binaryPath,
        args,
        stdinText: ctx.effectivePrompt,
        env: commonEnv
      };
    }

    case 'antigravity': {
      // Verified against live `agy 1.6.6` & official https://antigravity.google/docs/cli/headless.md.
      // Streams single-turn NDJSON user message on stdin and scopes permissions strictly to
      // `mcp(czero-workbench/*)` via session-only `--settings` (never saved to disk).
      const args = [
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--disable-slash-commands',
        '--settings',
        JSON.stringify({
          permissions: {
            allow: ['mcp(czero-workbench/*)']
          }
        })
      ];
      if (ctx.externalSessionId) {
        args.push('--conversation', ctx.externalSessionId);
      }
      if (effectiveModel) {
        args.push('--model', effectiveModel);
      }
      const agyEffort = mapAntigravityEffort(effectiveThinkingDepth, effectiveModel);
      if (agyEffort) {
        args.push('--effort', agyEffort);
      }
      return {
        command: ctx.binaryPath,
        args,
        stdinText: `${JSON.stringify({
          event: 'user',
          message: { content: ctx.effectivePrompt }
        })}\n`,
        env: commonEnv
      };
    }

    case 'claude': {
      const allowedTools = CZERO_WORKBENCH_MCP_TOOLS.map(
        (toolName) => `mcp__czero-workbench__${toolName}`
      ).join(',');
      const args = [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--allowedTools',
        allowedTools
      ];
      if (ctx.mcpConfigPath) {
        args.push('--mcp-config', ctx.mcpConfigPath);
      }
      if (ctx.externalSessionId) {
        args.push('--resume', ctx.externalSessionId);
      }
      if (effectiveModel) {
        args.push('--model', effectiveModel);
      }
      const claudeEffort = mapClaudeEffortLevel(effectiveThinkingDepth);
      return {
        command: ctx.binaryPath,
        args,
        stdinText: ctx.effectivePrompt,
        env: buildCleanEnv(commonEnv, {
          ...(claudeEffort ? { CLAUDE_CODE_EFFORT_LEVEL: claudeEffort } : {})
        })
      };
    }

    case 'opencode': {
      // Verified against live `opencode v2.6.3`: `--standalone` must precede `run` so the
      // private server honors `OPENCODE_CONFIG_CONTENT` (`mcp.servers['czero-workbench']`).
      const args = ['--standalone', 'run', '--format', 'json', '--auto'];
      if (ctx.externalSessionId) {
        args.push('--session', ctx.externalSessionId);
      }
      if (effectiveModel) {
        args.push('--model', effectiveModel);
      }
      args.push('--', ctx.effectivePrompt);
      return {
        command: ctx.binaryPath,
        args,
        env: buildCleanEnv(commonEnv, {
          OPENCODE_CONFIG_CONTENT: buildOpenCodeMcpOverlay(
            resolvedRoot,
            resolvedSpace
          )
        })
      };
    }

    case 'gemini': {
      const args = [
        '-p',
        ctx.effectivePrompt,
        '--output-format',
        'stream-json',
        '--allowed-mcp-server-names',
        'czero-workbench'
      ];
      if (effectiveModel) {
        args.push('-m', effectiveModel);
      }
      return {
        command: ctx.binaryPath,
        args,
        env: commonEnv
      };
    }

    case 'custom': {
      if (!ctx.customCommandTemplate || !ctx.customCommandTemplate.trim()) {
        throw new Error(
          'custom adapter requires customCommandTemplate (e.g. "my-cli --mcp {{mcpConfigPath}} --prompt {{prompt}}")'
        );
      }
      const hasPromptPlaceholder = ctx.customCommandTemplate.includes('{{prompt}}');
      const tokens = tokenizeCommandTemplate(ctx.customCommandTemplate, {
        prompt: ctx.effectivePrompt,
        mcpConfigPath: ctx.mcpConfigPath ?? '',
        spaceDir: resolvedSpace,
        repoRoot: resolvedRoot,
        model: effectiveModel ?? '',
        thinkingDepth: effectiveThinkingDepth ?? '',
        reasoningEffort: effectiveThinkingDepth ?? ''
      });
      const [command, ...args] = tokens;
      return {
        command,
        args,
        ...(hasPromptPlaceholder ? {} : { stdinText: ctx.effectivePrompt }),
        env: commonEnv
      };
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(obj: Record<string, unknown> | null, key: string): string | undefined {
  if (!obj) return undefined;
  const val = obj[key];
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

function tryParseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
    return value;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function extractCitationsFromToolOutput(
  output: unknown,
  state: StreamParseState,
  timestamp: string
): AgentStreamEvent[] {
  const events: AgentStreamEvent[] = [];
  const pushCitation = (raw: CitationRef) => {
    if (!raw.docId || state.seenCitationIds.has(raw.docId)) return;
    state.seenCitationIds.add(raw.docId);
    events.push({ type: 'citation', citation: raw, timestamp });
  };

  const inspectObject = (candidate: unknown) => {
    const parsed = tryParseJson(candidate);
    if (Array.isArray(parsed)) {
      for (const block of parsed) {
        const blockObj = asRecord(block);
        if (blockObj && typeof blockObj.text === 'string') {
          inspectObject(blockObj.text);
        } else {
          inspectObject(block);
        }
      }
      return;
    }

    const obj = asRecord(parsed);
    if (!obj) return;

    const structured = asRecord(obj.structuredContent) ?? asRecord(obj.structured_content);
    if (structured) inspectObject(structured);

    // MCP content array: { content: [{ type: 'text', text: '{"hits":[...]}' }] }
    if (Array.isArray(obj.content)) {
      for (const block of obj.content) {
        const blockObj = asRecord(block);
        if (blockObj && typeof blockObj.text === 'string') {
          inspectObject(blockObj.text);
        }
      }
    }

    // kb_search shape: { hits: [{ docId, title, snippet, connectorId, sourceType }] }
    if (Array.isArray(obj.hits)) {
      for (const hit of obj.hits) {
        const hitObj = asRecord(hit);
        const docId = readString(hitObj, 'docId') ?? readString(hitObj, 'id');
        if (!docId) continue;
        pushCitation({
          docId,
          title: readString(hitObj, 'title'),
          connectorId: readString(hitObj, 'connectorId'),
          sourceLabel:
            readString(hitObj, 'sourceLabel') ??
            readString(hitObj, 'sourceType') ??
            readString(hitObj, 'connectorId'),
          snippet: readString(hitObj, 'snippet')?.slice(0, 600)
        });
      }
    }

    // kb_get_doc shape: { document: { id, title, connectorId, sourceType } } or direct { docId, title }
    const docObj = asRecord(obj.document) ?? obj;
    const directDocId =
      readString(docObj, 'docId') ??
      (readString(docObj, 'connectorId') ? readString(docObj, 'id') : undefined);
    if (directDocId) {
      pushCitation({
        docId: directDocId,
        title: readString(docObj, 'title'),
        connectorId: readString(docObj, 'connectorId'),
        sourceLabel:
          readString(docObj, 'sourceLabel') ??
          readString(docObj, 'sourceType') ??
          readString(docObj, 'connectorId'),
        snippet:
          readString(docObj, 'snippet')?.slice(0, 600) ??
          readString(docObj, 'content')?.slice(0, 320)
      });
    }
  };

  inspectObject(output);
  return events;
}

function extractInlineCitationsFromText(
  text: string,
  state: StreamParseState,
  timestamp: string
): AgentStreamEvent[] {
  const events: AgentStreamEvent[] = [];
  const regex = /\[doc:([a-zA-Z0-9._:-]+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const docId = match[1];
    if (!docId || state.seenCitationIds.has(docId)) continue;
    state.seenCitationIds.add(docId);
    const attached = state.attachedByDocId.get(docId);
    events.push({
      type: 'citation',
      citation: {
        docId,
        title: attached?.title,
        sourceLabel: attached?.sourceLabel,
        connectorId: attached?.connectorId,
        snippet: attached?.snippet.slice(0, 400)
      },
      timestamp
    });
  }
  return events;
}

function unwrapMcpOutput(output: unknown): unknown {
  const parsed = tryParseJson(output);
  if (Array.isArray(parsed)) {
    let firstText: string | undefined;
    for (const block of parsed) {
      const blockObj = asRecord(block);
      if (blockObj && typeof blockObj.text === 'string') {
        const inner = tryParseJson(blockObj.text);
        if (typeof inner === 'object' && inner !== null) return inner;
        if (firstText === undefined) firstText = blockObj.text;
      }
    }
    return firstText ?? parsed;
  }
  const obj = asRecord(parsed);
  const structured = asRecord(obj?.structuredContent) ?? asRecord(obj?.structured_content);
  if (structured) return structured;
  if (obj && Array.isArray(obj.content)) {
    let firstText: string | undefined;
    for (const block of obj.content) {
      const blockObj = asRecord(block);
      if (blockObj && typeof blockObj.text === 'string') {
        const inner = tryParseJson(blockObj.text);
        if (typeof inner === 'object' && inner !== null) return inner;
        if (firstText === undefined) firstText = blockObj.text;
      }
    }
    if (firstText !== undefined) return firstText;
  }
  return parsed;
}

export function readKbRetrieval(toolName: string | undefined, output: unknown) {
  if (!toolName || !/(?:^|[.:/_-])kb_search$/.test(toolName)) return undefined;
  const parsed = KbRetrievalSchema.safeParse(unwrapMcpOutput(output));
  return parsed.success ? parsed.data : undefined;
}

function summarizeToolOutput(output: unknown, isError?: boolean): string {
  const unwrapped = unwrapMcpOutput(output);
  if (isError) {
    if (typeof unwrapped === 'string') return unwrapped.slice(0, 240);
    const errObj = asRecord(unwrapped);
    const errMsg = readString(errObj, 'message');
    if (errMsg) return errMsg.slice(0, 240);
    return '工具调用返回错误';
  }
  if (Array.isArray(unwrapped)) {
    let totalHits = 0;
    let foundHitsArray = false;
    for (const item of unwrapped) {
      const itemObj = asRecord(item);
      if (itemObj && Array.isArray(itemObj.hits)) {
        foundHitsArray = true;
        totalHits += itemObj.hits.length;
      }
    }
    if (foundHitsArray) {
      return `检索命中 ${totalHits} 条知识库片段`;
    }
  }
  const obj = asRecord(unwrapped);
  if (obj && Array.isArray(obj.hits)) {
    return `检索命中 ${obj.hits.length} 条知识库片段`;
  }
  if (obj && asRecord(obj.document)) {
    const title = readString(asRecord(obj.document), 'title');
    return title ? `已读取文档《${title}》` : '已读取知识库文档原文';
  }
  if (typeof unwrapped === 'string') {
    const trimmed = unwrapped.trim();
    return trimmed.length > 160 ? `${trimmed.slice(0, 160)}…` : trimmed;
  }
  if (unwrapped !== undefined && unwrapped !== null) {
    const serialized = JSON.stringify(unwrapped);
    return serialized.length > 160 ? `${serialized.slice(0, 160)}…` : serialized;
  }
  return '工具执行完成';
}

function emitTextDelta(
  text: string,
  state: StreamParseState,
  timestamp: string,
  events: AgentStreamEvent[],
  isFullMessageSnapshot = false
): void {
  if (!text) return;
  let delta = text;
  if (isFullMessageSnapshot) {
    if (state.streamedTextBuffer === text) {
      return;
    }
    if (
      state.streamedTextBuffer.length > 0 &&
      text.startsWith(state.streamedTextBuffer)
    ) {
      delta = text.slice(state.streamedTextBuffer.length);
    } else if (state.emittedAnyDelta && state.streamedTextBuffer.includes(text)) {
      return;
    }
  }
  if (!delta) return;
  state.streamedTextBuffer += delta;
  state.emittedAnyDelta = true;
  events.push({ type: 'text_delta', text: delta, timestamp });
  events.push(...extractInlineCitationsFromText(delta, state, timestamp));
}

function normalizeMcpToolDescriptor(
  rawToolName: string,
  rawInput?: unknown,
  rawServer?: string
): { toolName: string; server?: string; input?: unknown } {
  const inputObj = asRecord(rawInput);
  if (rawToolName === 'call_mcp_tool' && inputObj) {
    const innerTool = readString(inputObj, 'ToolName') ?? readString(inputObj, 'toolName');
    if (innerTool) {
      return {
        toolName: innerTool,
        server:
          readString(inputObj, 'ServerName') ??
          readString(inputObj, 'serverName') ??
          rawServer,
        input: inputObj.Arguments ?? inputObj.arguments ?? rawInput
      };
    }
  }
  const claudePrefix = /^mcp__(czero[-_]workbench)__(.+)$/.exec(rawToolName);
  if (claudePrefix) {
    return {
      toolName: claudePrefix[2],
      server: rawServer ?? claudePrefix[1],
      input: rawInput
    };
  }
  const agyPrefix = /^mcp_(czero[-_]workbench)_(.+)$/.exec(rawToolName);
  if (agyPrefix) {
    return {
      toolName: agyPrefix[2],
      server: rawServer ?? agyPrefix[1],
      input: rawInput
    };
  }
  return {
    toolName: rawToolName,
    ...(rawServer ? { server: rawServer } : {}),
    ...(rawInput !== undefined ? { input: rawInput } : {})
  };
}

export function parseCliStdoutLine(
  rawLine: string,
  adapterId: CliAdapterId,
  state: StreamParseState
): AgentStreamEvent[] {
  const line = rawLine.trim();
  if (!line) return [];
  const timestamp = new Date().toISOString();

  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    // Plain-text fallback for custom CLIs or non-JSON banners/responses
    const events: AgentStreamEvent[] = [];
    const prefix = state.streamedTextBuffer.length > 0 ? '\n' : '';
    emitTextDelta(`${prefix}${rawLine}`, state, timestamp, events, false);
    return events;
  }

  const obj = asRecord(parsed);
  if (!obj) return [];

  const events: AgentStreamEvent[] = [];
  const eventType = readString(obj, 'type') ?? '';
  const eventName = readString(obj, 'event') ?? '';

  // Capture session/thread/conversation IDs across all adapters
  const sessionCandidate =
    readString(obj, 'thread_id') ??
    readString(obj, 'session_id') ??
    readString(obj, 'sessionID') ??
    readString(obj, 'conversation_id') ??
    readString(asRecord(obj.part), 'sessionID') ??
    readString(asRecord(obj.step_update), 'conversation_id') ??
    readString(asRecord(obj.result), 'conversation_id');
  if (sessionCandidate && !state.externalSessionId) {
    state.externalSessionId = sessionCandidate;
  }

  // 0. Antigravity CLI (`agy --output-format stream-json`) official NDJSON protocol
  if (eventName === 'init') {
    events.push({
      type: 'status',
      phase: 'running',
      message: '已连接本机 Antigravity 会话',
      adapterId,
      externalSessionId: state.externalSessionId,
      timestamp
    });
    return events;
  }
  if (eventName === 'step_update') {
    const step = asRecord(obj.step_update);
    const stepType = readString(step, 'step_type');
    const stepState = readString(step, 'state');

    if (stepType === 'agent_response') {
      const delta = readString(step, 'text_delta');
      if (delta) {
        emitTextDelta(delta, state, timestamp, events, false);
      } else if (stepState === 'ACTIVE') {
        events.push({
          type: 'status',
          phase: 'thinking',
          message: 'Antigravity 正在思考与规划…',
          adapterId,
          externalSessionId: state.externalSessionId,
          timestamp
        });
      }
      return events;
    }

    if (stepType === 'tool') {
      const toolInfo = asRecord(step?.tool_info);
      const rawToolName =
        readString(toolInfo, 'name') ?? readString(step, 'tool_name') ?? 'tool';
      const stepIndex = step?.step_index;
      const callId =
        stepIndex !== undefined && stepIndex !== null
          ? `agy-step-${String(stepIndex)}`
          : readString(step, 'id');
      const normalized = normalizeMcpToolDescriptor(
        rawToolName,
        toolInfo?.parameters
      );
      if (callId) {
        state.toolNameByCallId.set(callId, normalized.toolName);
      }
      if (!callId || !state.startedToolCallIds.has(callId)) {
        if (callId) state.startedToolCallIds.add(callId);
        events.push({
          type: 'tool_call',
          callId,
          toolName: normalized.toolName,
          server: normalized.server,
          input: normalized.input,
          timestamp
        });
      }
      if (stepState === 'DONE') {
        const errObj = asRecord(toolInfo?.error);
        const isError = Boolean(errObj);
        const output = isError
          ? (readString(errObj, 'message') ?? errObj)
          : toolInfo?.output;
        const retrieval = isError ? undefined : readKbRetrieval(normalized.toolName, output);
        events.push({
          type: 'tool_result',
          callId,
          toolName: normalized.toolName,
          output,
          ...(retrieval ? { retrieval } : {}),
          isError,
          summary: summarizeToolOutput(output, isError),
          timestamp
        });
        events.push(...extractCitationsFromToolOutput(output, state, timestamp));
      }
      return events;
    }

    return events;
  }
  if (eventName === 'result') {
    const resObj = asRecord(obj.result);
    const status = readString(resObj, 'status');
    if (status && status !== 'SUCCESS') {
      events.push({
        type: 'error',
        code: `AGY_${status}`,
        message:
          readString(resObj, 'error') ?? `Antigravity 执行返回状态：${status}`,
        timestamp
      });
    } else {
      const finalResponse = readString(resObj, 'response');
      if (finalResponse && !state.emittedAnyDelta) {
        emitTextDelta(finalResponse, state, timestamp, events, true);
      }
    }
    return events;
  }

  // 1. Direct normalized event protocol (useful for custom CLIs & mocks)
  if (eventType === 'text_delta' && typeof obj.text === 'string') {
    emitTextDelta(obj.text, state, timestamp, events, false);
    return events;
  }
  if (eventType === 'citation' && asRecord(obj.citation)) {
    const c = asRecord(obj.citation)!;
    const docId = readString(c, 'docId');
    if (docId && !state.seenCitationIds.has(docId)) {
      state.seenCitationIds.add(docId);
      events.push({
        type: 'citation',
        citation: {
          docId,
          title: readString(c, 'title'),
          sourceLabel: readString(c, 'sourceLabel'),
          snippet: readString(c, 'snippet'),
          connectorId: readString(c, 'connectorId')
        },
        timestamp
      });
    }
    return events;
  }
  if (eventType === 'status' && typeof obj.message === 'string') {
    events.push({
      type: 'status',
      phase: 'running',
      message: obj.message,
      adapterId,
      externalSessionId: state.externalSessionId,
      timestamp
    });
    return events;
  }

  // 2. Codex `exec --json` JSONL events
  if (eventType === 'thread.started') {
    events.push({
      type: 'status',
      phase: 'running',
      message: '已连接本机 Codex 会话',
      adapterId,
      externalSessionId: state.externalSessionId,
      timestamp
    });
    return events;
  }
  if (eventType === 'turn.started') {
    events.push({
      type: 'status',
      phase: 'thinking',
      message: '正在思考与检索工作台上下文…',
      adapterId,
      timestamp
    });
    return events;
  }
  if (
    eventType === 'agent_message_delta' ||
    eventType === 'response.output_text.delta' ||
    eventType === 'item.delta'
  ) {
    const delta =
      readString(obj, 'delta') ??
      readString(obj, 'text') ??
      readString(asRecord(obj.item), 'delta');
    if (delta) {
      emitTextDelta(delta, state, timestamp, events, false);
    }
    return events;
  }
  if (eventType === 'item.started' || eventType === 'item.completed') {
    const item = asRecord(obj.item);
    const itemType = readString(item, 'type');
    const itemId = readString(item, 'id');

    if (itemType === 'mcp_tool_call' || itemType === 'tool_call') {
      const toolName =
        readString(item, 'tool') ??
        readString(item, 'name') ??
        'mcp_tool';
      const server = readString(item, 'server');
      if (itemId) state.toolNameByCallId.set(itemId, toolName);

      if (eventType === 'item.started') {
        events.push({
          type: 'tool_call',
          callId: itemId,
          toolName,
          server,
          input: item?.arguments ?? item?.input,
          timestamp
        });
      } else {
        const output = item?.result ?? item?.output ?? item?.error;
        const isError = Boolean(item?.error) || item?.status === 'failed';
        const retrieval = isError ? undefined : readKbRetrieval(toolName, output);
        events.push({
          type: 'tool_result',
          callId: itemId,
          toolName,
          output,
          ...(retrieval ? { retrieval } : {}),
          isError,
          summary: summarizeToolOutput(output, isError),
          timestamp
        });
        events.push(...extractCitationsFromToolOutput(output, state, timestamp));
      }
      return events;
    }

    if (itemType === 'command_execution') {
      const cmd = readString(item, 'command') ?? 'shell_command';
      if (eventType === 'item.started') {
        events.push({
          type: 'tool_call',
          callId: itemId,
          toolName: 'command_execution',
          input: { command: cmd },
          timestamp
        });
      } else {
        const output = item?.aggregated_output ?? item?.output;
        const exitCode = typeof item?.exit_code === 'number' ? item.exit_code : 0;
        events.push({
          type: 'tool_result',
          callId: itemId,
          toolName: 'command_execution',
          output,
          isError: exitCode !== 0,
          summary: `命令结束 (exit ${exitCode})`,
          timestamp
        });
      }
      return events;
    }

    if (eventType === 'item.completed' && itemType === 'agent_message') {
      const text = readString(item, 'text');
      if (text) {
        emitTextDelta(text, state, timestamp, events, true);
      }
      return events;
    }
  }
  if (eventType === 'turn.failed') {
    const errMsg =
      readString(asRecord(obj.error), 'message') ??
      readString(obj, 'message') ??
      'Codex 执行失败';
    events.push({
      type: 'error',
      code: 'TURN_FAILED',
      message: errMsg,
      timestamp
    });
    return events;
  }

  // 3. Claude Code `--output-format stream-json` events
  if (eventType === 'system' || eventType === 'init') {
    events.push({
      type: 'status',
      phase: 'running',
      message: `已启动本机 ${adapterId} 会话`,
      adapterId,
      externalSessionId: state.externalSessionId,
      timestamp
    });
    return events;
  }
  if (eventType === 'stream_event') {
    const inner = asRecord(obj.event);
    const deltaObj = asRecord(inner?.delta);
    if (
      readString(inner, 'type') === 'content_block_delta' &&
      readString(deltaObj, 'type') === 'text_delta'
    ) {
      const deltaText = readString(deltaObj, 'text');
      if (deltaText) {
        emitTextDelta(deltaText, state, timestamp, events, false);
      }
    }
    return events;
  }
  if (eventType === 'assistant' && asRecord(obj.message)) {
    const content = asRecord(obj.message)?.content;
    if (Array.isArray(content)) {
      for (const rawBlock of content) {
        const block = asRecord(rawBlock);
        const blockType = readString(block, 'type');
        if (blockType === 'text') {
          const text = readString(block, 'text');
          if (text) {
            emitTextDelta(text, state, timestamp, events, true);
          }
        } else if (blockType === 'tool_use') {
          const callId = readString(block, 'id');
          const rawToolName = readString(block, 'name') ?? 'tool';
          const normalized = normalizeMcpToolDescriptor(rawToolName, block?.input);
          if (callId) state.toolNameByCallId.set(callId, normalized.toolName);
          events.push({
            type: 'tool_call',
            callId,
            toolName: normalized.toolName,
            server: normalized.server,
            input: normalized.input,
            timestamp
          });
        }
      }
    }
    return events;
  }
  if (eventType === 'user' && asRecord(obj.message)) {
    const content = asRecord(obj.message)?.content;
    if (Array.isArray(content)) {
      for (const rawBlock of content) {
        const block = asRecord(rawBlock);
        if (readString(block, 'type') === 'tool_result') {
          const callId = readString(block, 'tool_use_id');
          const toolName = callId ? state.toolNameByCallId.get(callId) : undefined;
          const isError = block?.is_error === true;
          const output = block?.content;
          const retrieval = isError ? undefined : readKbRetrieval(toolName, output);
          events.push({
            type: 'tool_result',
            callId,
            toolName,
            output,
            ...(retrieval ? { retrieval } : {}),
            isError,
            summary: summarizeToolOutput(output, isError),
            timestamp
          });
          events.push(...extractCitationsFromToolOutput(output, state, timestamp));
        }
      }
    }
    return events;
  }
  if (eventType === 'result') {
    if (obj.is_error === true) {
      events.push({
        type: 'error',
        code: 'CLI_RESULT_ERROR',
        message: readString(obj, 'result') ?? readString(obj, 'error') ?? 'CLI 执行返回错误',
        timestamp
      });
    } else {
      const finalResult = readString(obj, 'result');
      if (finalResult && !state.emittedAnyDelta) {
        emitTextDelta(finalResult, state, timestamp, events, true);
      }
    }
    return events;
  }

  // 4. OpenCode (`--format json`) & Gemini (`--output-format stream-json`) events
  if (eventType === 'step_start') {
    events.push({
      type: 'status',
      phase: 'thinking',
      message: 'OpenCode 正在推理与调用工具…',
      adapterId,
      externalSessionId: state.externalSessionId,
      timestamp
    });
    return events;
  }
  if (eventType === 'text') {
    const part = asRecord(obj.part);
    const text = readString(part, 'text') ?? readString(obj, 'text') ?? readString(obj, 'delta');
    if (text) {
      emitTextDelta(text, state, timestamp, events, false);
    }
    return events;
  }
  if (eventType === 'message') {
    const role = readString(obj, 'role');
    if (!role || role === 'assistant' || role === 'model') {
      const text = readString(obj, 'content') ?? readString(obj, 'text');
      if (text) {
        emitTextDelta(text, state, timestamp, events, obj.delta !== true);
      }
    }
    return events;
  }
  if (eventType === 'tool_use' || eventType === 'tool_call') {
    const part = asRecord(obj.part);
    const callId =
      readString(obj, 'call_id') ??
      readString(obj, 'callId') ??
      readString(part, 'callID') ??
      readString(part, 'id');
    const toolName =
      readString(obj, 'tool_name') ??
      readString(obj, 'toolName') ??
      readString(obj, 'name') ??
      readString(part, 'tool') ??
      'tool';
    const partState = asRecord(part?.state);
    const input = obj.parameters ?? obj.input ?? partState?.input;
    if (callId) state.toolNameByCallId.set(callId, toolName);
    events.push({
      type: 'tool_call',
      callId,
      toolName,
      server: readString(obj, 'server'),
      input,
      timestamp
    });

    // OpenCode emits completed tool_use parts with state.output inline
    const status = readString(partState, 'status');
    if (partState && (status === 'completed' || status === 'error' || partState.output !== undefined)) {
      const output = partState.output ?? partState.error;
      const isError = status === 'error' || Boolean(partState.error);
      const retrieval = isError ? undefined : readKbRetrieval(toolName, output);
      events.push({
        type: 'tool_result',
        callId,
        toolName,
        output,
        ...(retrieval ? { retrieval } : {}),
        isError,
        summary: summarizeToolOutput(output, isError),
        timestamp
      });
      events.push(...extractCitationsFromToolOutput(output, state, timestamp));
    }
    return events;
  }
  if (eventType === 'tool_result') {
    const callId = readString(obj, 'call_id') ?? readString(obj, 'callId');
    const toolName =
      readString(obj, 'toolName') ??
      readString(obj, 'tool_name') ??
      (callId ? state.toolNameByCallId.get(callId) : undefined);
    const output = obj.output ?? obj.result ?? obj.content;
    const isError = obj.isError === true || obj.status === 'error';
    const retrieval = isError ? undefined : readKbRetrieval(toolName, output);
    events.push({
      type: 'tool_result',
      callId,
      toolName,
      output,
      ...(retrieval ? { retrieval } : {}),
      isError,
      summary: summarizeToolOutput(output, isError),
      timestamp
    });
    events.push(...extractCitationsFromToolOutput(output, state, timestamp));
    return events;
  }
  if (eventType === 'error') {
    const errMsg =
      readString(obj, 'message') ??
      readString(asRecord(obj.error), 'message') ??
      (typeof obj.error === 'string' ? obj.error : undefined) ??
      '本机 CLI 返回未知错误';
    events.push({
      type: 'error',
      code: readString(obj, 'code') ?? 'CLI_ERROR',
      message: errMsg,
      timestamp
    });
    return events;
  }

  // 5. Fallback for simple custom JSONL objects (`{ delta }`, `{ content }`, `{ text }`)
  const fallbackDelta = readString(obj, 'delta') ?? readString(obj, 'text') ?? readString(obj, 'content');
  if (fallbackDelta && eventType !== 'turn.completed' && eventType !== 'step_finish') {
    emitTextDelta(fallbackDelta, state, timestamp, events, false);
  }

  return events;
}
