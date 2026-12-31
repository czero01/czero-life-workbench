import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildJarvisBaseSystemPrompt } from '../prompts/jarvis-system-prompt.js';
import { resolveRepoRoot } from '../schema/paths.js';
import { safeIdSchema } from '../schema/ids.js';
import {
  AgentPreferencesSchema,
  type AgentPreferences,
  type ThinkingDepth
} from '../schema/profile.js';
import {
  adapterNeedsTempMcpConfig,
  buildCliInvocation,
  buildEffectivePrompt,
  buildMcpConfigJson,
  createStreamParseState,
  parseCliStdoutLine,
  readKbRetrieval,
  resolveEffectiveModel,
  resolveEffectiveThinkingDepth,
  resolveMcpEntrypoint
} from './adapters.js';
import { resolveCliBinary } from './detector.js';
import { inspectAgentMcpStatus } from './linker.js';
import {
  appendChatMessages,
  generateMessageId,
  generateSessionId,
  getChatSession
} from './session-store.js';
import {
  AttachedKbSnippetSchema,
  CliAdapterIdSchema,
  type AgentStreamEvent,
  type ChatMessage,
  type CitationRef,
  type RunCliChatTurnOptions,
  type RunCliChatTurnResult,
  type RunCliChatTurnToolCall
} from './types.js';

const DEFAULT_TIMEOUT_MS = 180_000;
const MAX_STDERR_CHARS = 8192;

export async function readProfileAgentPreferences(
  spaceDir: string
): Promise<AgentPreferences | undefined> {
  const profilePath = path.join(path.resolve(spaceDir), 'profile.json');
  try {
    const raw = await fs.readFile(profilePath, 'utf-8');
    const parsedJson = JSON.parse(raw) as { agentPreferences?: unknown };
    if (
      !parsedJson ||
      typeof parsedJson !== 'object' ||
      parsedJson.agentPreferences === undefined
    ) {
      return undefined;
    }
    const validated = AgentPreferencesSchema.safeParse(parsedJson.agentPreferences);
    return validated.success ? validated.data : undefined;
  } catch {
    return undefined;
  }
}

export async function resolveSavedDefaultModel(
  spaceDir: string,
  adapterId: string
): Promise<string | undefined> {
  const prefs = await readProfileAgentPreferences(spaceDir);
  const candidate = prefs?.defaultModels?.[adapterId];
  const trimmed = candidate?.trim();
  return trimmed ? trimmed : undefined;
}

export async function resolveSavedThinkingDepth(
  spaceDir: string,
  adapterId: string
): Promise<ThinkingDepth | undefined> {
  const prefs = await readProfileAgentPreferences(spaceDir);
  return prefs?.thinkingDepthByAgent?.[adapterId] ?? prefs?.defaultThinkingDepth;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function writeTempMcpConfigFile(
  repoRoot: string,
  spaceDir: string
): Promise<string> {
  const fileName = `czero-mcp-${process.pid}-${crypto.randomBytes(6).toString('hex')}.json`;
  const tmpPath = path.join(os.tmpdir(), fileName);
  const payload = buildMcpConfigJson(repoRoot, spaceDir);
  await fs.writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf-8',
    mode: 0o600
  });
  return tmpPath;
}

export async function runCliChatTurn(
  options: RunCliChatTurnOptions
): Promise<RunCliChatTurnResult> {
  const startedAt = Date.now();
  const adapterId = CliAdapterIdSchema.parse(options.adapterId);
  const prompt = options.prompt.trim();
  const persistSession = options.persistSession ?? true;
  const sessionId = options.sessionId
    ? safeIdSchema.parse(options.sessionId)
    : generateSessionId();

  const emit = (event: AgentStreamEvent) => {
    try {
      options.onEvent?.(event);
    } catch {
      // Isolate consumer callback errors from subprocess lifecycle
    }
  };

  if (!prompt) {
    const err = { code: 'EMPTY_PROMPT', message: '请输入非空的对话内容。' };
    emit({ type: 'error', ...err, recoverable: true, timestamp: new Date().toISOString() });
    return {
      ok: false,
      aborted: false,
      sessionId,
      adapterId,
      fullText: '',
      citations: [],
      toolCalls: [],
      exitCode: null,
      durationMs: Date.now() - startedAt,
      error: err
    };
  }

  const attachedContext = (options.attachedContext ?? []).map((item) =>
    AttachedKbSnippetSchema.parse(item)
  );
  const repoRoot = options.repoRoot
    ? path.resolve(options.repoRoot)
    : resolveRepoRoot(import.meta.url);
  const spaceDir = path.resolve(options.spaceDir);
  const mcpEntrypoint = resolveMcpEntrypoint(repoRoot);

  // Reuse persisted externalSessionId when resuming an existing local session
  let externalSessionId = options.externalSessionId;
  if (!externalSessionId && options.sessionId && persistSession) {
    const existing = await getChatSession(spaceDir, sessionId).catch(() => null);
    if (existing && existing.adapterId === adapterId && existing.externalSessionId) {
      externalSessionId = existing.externalSessionId;
    }
  }

  // Resolve binary path
  let binaryPath = options.binaryPath?.trim() || '';
  if (adapterId !== 'custom' && !binaryPath) {
    const found = await resolveCliBinary(adapterId);
    if (!found) {
      const err = {
        code: 'CLI_NOT_FOUND',
        message: `未在本机检测到 ${adapterId} CLI。请安装并登录该工具，或在「设置」中复制 MCP 客户端配置到 WorkBuddy / Cursor / DeepSeek Harness 使用。`
      };
      emit({
        type: 'error',
        ...err,
        recoverable: true,
        timestamp: new Date().toISOString()
      });
      return {
        ok: false,
        aborted: false,
        sessionId,
        externalSessionId,
        adapterId,
        fullText: '',
        citations: [],
        toolCalls: [],
        exitCode: null,
        durationMs: Date.now() - startedAt,
        error: err
      };
    }
    binaryPath = found;
  }

  // Verify compiled MCP server entrypoint exists before spawning built-in MCP adapters
  const needsMcpEntrypoint =
    adapterId !== 'custom' ||
    Boolean(options.customCommandTemplate?.includes('{{mcpConfigPath}}'));
  if (needsMcpEntrypoint && !(await fileExists(mcpEntrypoint))) {
    const err = {
      code: 'MCP_ENTRYPOINT_MISSING',
      message: `未检测到已编译的 MCP 服务入口 (${mcpEntrypoint})，请先在项目目录执行 \`npm run build\` 后再发起对话。`
    };
    emit({
      type: 'error',
      ...err,
      recoverable: true,
      timestamp: new Date().toISOString()
    });
    return {
      ok: false,
      aborted: false,
      sessionId,
      externalSessionId,
      adapterId,
      fullText: '',
      citations: [],
      toolCalls: [],
      exitCode: null,
      durationMs: Date.now() - startedAt,
      error: err
    };
  }

  // Antigravity (`agy`) and Gemini CLI read MCP config from user settings rather than a temp flag
  if (adapterId === 'antigravity' || adapterId === 'gemini') {
    const mcpStatus = await inspectAgentMcpStatus({
      agentId: adapterId,
      repoRoot,
      spaceDir,
      ...(options.customEnv?.HOME ? { homeDir: options.customEnv.HOME } : {})
    });
    if (!mcpStatus.linked || !mcpStatus.matchesCurrentWorkspace) {
      const targetHint =
        adapterId === 'antigravity'
          ? '~/.gemini/config/mcp_config.json'
          : '~/.gemini/settings.json';
      const err = {
        code: 'MCP_NOT_LINKED',
        message: `${adapterId === 'antigravity' ? 'Antigravity (agy)' : 'Gemini CLI'} 尚未将当前工作台关联到官方 MCP 配置文件（${targetHint}）。请在「AI 开箱引导」或「设置 → 本机 AI 引擎」点击「一键关联 MCP」后再开启直连对话。`
      };
      emit({
        type: 'error',
        ...err,
        recoverable: true,
        timestamp: new Date().toISOString()
      });
      return {
        ok: false,
        aborted: false,
        sessionId,
        externalSessionId,
        adapterId,
        fullText: '',
        citations: [],
        toolCalls: [],
        exitCode: null,
        durationMs: Date.now() - startedAt,
        error: err
      };
    }
  }

  const injectBaseSystemPrompt = options.injectJarvisSystemPrompt !== false;
  const baseSystemPrompt = injectBaseSystemPrompt
    ? buildJarvisBaseSystemPrompt({
        resumed: Boolean(externalSessionId) && adapterId !== 'gemini',
        adapterId
      })
    : undefined;
  const combinedSystemPromptHint = [
    baseSystemPrompt,
    options.systemPromptHint?.trim()
  ]
    .filter((part): part is string => Boolean(part && part.length > 0))
    .join('\n\n');

  const effectivePrompt = buildEffectivePrompt({
    prompt,
    attachedContext,
    systemPromptHint: combinedSystemPromptHint || undefined
  });

  const savedDefaultModel =
    !options.model?.trim() &&
    !options.defaultModel?.trim() &&
    options.useSavedDefaultModel !== false
      ? await resolveSavedDefaultModel(spaceDir, adapterId)
      : undefined;
  const resolvedModel = resolveEffectiveModel(
    options.model,
    options.defaultModel ?? savedDefaultModel
  );

  const savedThinkingDepth =
    !options.thinkingDepth &&
    !options.defaultThinkingDepth &&
    options.useSavedThinkingDepth !== false
      ? await resolveSavedThinkingDepth(spaceDir, adapterId)
      : undefined;
  const resolvedThinkingDepth = resolveEffectiveThinkingDepth(
    options.thinkingDepth,
    options.defaultThinkingDepth ?? savedThinkingDepth
  );

  let tmpMcpConfigPath: string | undefined;
  const userMsgTimestamp = new Date().toISOString();

  try {
    if (adapterNeedsTempMcpConfig(adapterId)) {
      tmpMcpConfigPath = await writeTempMcpConfigFile(repoRoot, spaceDir);
    }

    const invocation = buildCliInvocation({
      adapterId,
      binaryPath,
      effectivePrompt,
      repoRoot,
      spaceDir,
      mcpEntrypoint,
      mcpConfigPath: tmpMcpConfigPath,
      externalSessionId,
      model: resolvedModel,
      thinkingDepth: resolvedThinkingDepth,
      customCommandTemplate: options.customCommandTemplate,
      customEnv: options.customEnv,
      baseEnv: process.env
    });

    emit({
      type: 'status',
      phase: 'starting',
      message: `正在唤醒本机 ${adapterId} CLI…`,
      adapterId,
      externalSessionId,
      timestamp: new Date().toISOString()
    });

    const parseState = createStreamParseState(attachedContext);
    if (externalSessionId) {
      parseState.externalSessionId = externalSessionId;
    }

    const citations: CitationRef[] = [];
    const toolCalls: RunCliChatTurnToolCall[] = [];
    const toolCallIndexById = new Map<string, number>();
    let lastStreamError: { code: string; message: string } | undefined;
    let stderrTail = '';
    let aborted = false;
    let timedOut = false;

    const handleParsedEvents = (events: AgentStreamEvent[]) => {
      for (const evt of events) {
        if (evt.type === 'citation') {
          citations.push(evt.citation);
        } else if (evt.type === 'tool_call') {
          const entry: RunCliChatTurnToolCall = {
            callId: evt.callId,
            toolName: evt.toolName,
            server: evt.server,
            input: evt.input
          };
          const idx = toolCalls.push(entry) - 1;
          if (evt.callId) {
            toolCallIndexById.set(evt.callId, idx);
          }
        } else if (evt.type === 'tool_result') {
          const existingIdx =
            evt.callId !== undefined ? toolCallIndexById.get(evt.callId) : undefined;
          if (!evt.isError) {
            const toolName = existingIdx !== undefined ? toolCalls[existingIdx].toolName : evt.toolName;
            evt.retrieval = evt.retrieval ?? readKbRetrieval(toolName, evt.output);
          }
          if (existingIdx !== undefined) {
            toolCalls[existingIdx] = {
              ...toolCalls[existingIdx],
              output: evt.output,
              retrieval: evt.retrieval,
              isError: evt.isError,
              summary: evt.summary
            };
          } else {
            toolCalls.push({
              callId: evt.callId,
              toolName: evt.toolName ?? 'tool',
              output: evt.output,
              retrieval: evt.retrieval,
              isError: evt.isError,
              summary: evt.summary
            });
          }
        } else if (evt.type === 'error') {
          lastStreamError = { code: evt.code, message: evt.message };
        }
        emit(evt);
      }
    };

    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      if (options.signal?.aborted) {
        aborted = true;
        resolve(null);
        return;
      }

      const child = spawn(invocation.command, invocation.args, {
        cwd: repoRoot,
        env: invocation.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
        windowsHide: true
      });

      let settled = false;
      let killEscalationTimer: NodeJS.Timeout | undefined;
      let stdoutBuffer = '';

      const terminateChild = () => {
        if (child.killed || settled) return;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        killEscalationTimer = setTimeout(() => {
          if (!settled) {
            try {
              child.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        }, 1500);
        killEscalationTimer.unref();
      };

      const onAbort = () => {
        aborted = true;
        emit({
          type: 'status',
          phase: 'aborted',
          message: '用户已取消当前对话生成',
          adapterId,
          timestamp: new Date().toISOString()
        });
        terminateChild();
      };

      options.signal?.addEventListener('abort', onAbort, { once: true });

      const timeoutTimer =
        timeoutMs > 0
          ? setTimeout(() => {
              timedOut = true;
              terminateChild();
            }, timeoutMs)
          : undefined;
      timeoutTimer?.unref();

      const cleanupTimers = () => {
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (killEscalationTimer) clearTimeout(killEscalationTimer);
        options.signal?.removeEventListener('abort', onAbort);
      };

      child.stdout.setEncoding('utf-8');
      child.stdout.on('data', (chunk: string) => {
        stdoutBuffer += chunk;
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() ?? '';
        for (const line of lines) {
          handleParsedEvents(parseCliStdoutLine(line, adapterId, parseState));
        }
      });

      child.stderr.setEncoding('utf-8');
      child.stderr.on('data', (chunk: string) => {
        stderrTail = (stderrTail + chunk).slice(-MAX_STDERR_CHARS);
      });

      child.on('error', (spawnErr) => {
        if (settled) return;
        settled = true;
        cleanupTimers();
        reject(spawnErr);
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        cleanupTimers();
        if (stdoutBuffer.trim().length > 0) {
          handleParsedEvents(parseCliStdoutLine(stdoutBuffer, adapterId, parseState));
          stdoutBuffer = '';
        }
        resolve(code);
      });

      // Deliver prompt via stdin if adapter uses stdin, then close EOF promptly
      child.stdin.on('error', () => {
        // Ignore EPIPE if child exited early
      });
      if (invocation.stdinText !== undefined) {
        child.stdin.end(invocation.stdinText, 'utf-8');
      } else {
        child.stdin.end();
      }
    });

    const durationMs = Date.now() - startedAt;
    const fullText = parseState.streamedTextBuffer.trim();
    const resolvedExtSession = parseState.externalSessionId ?? externalSessionId;

    let finalError: { code: string; message: string } | undefined;
    if (aborted) {
      finalError = { code: 'ABORTED', message: '对话已取消。' };
    } else if (timedOut) {
      finalError = {
        code: 'TIMEOUT',
        message: `本机 ${adapterId} CLI 响应超时（>${Math.round(timeoutMs / 1000)}s）。`
      };
      emit({
        type: 'error',
        ...finalError,
        recoverable: true,
        timestamp: new Date().toISOString()
      });
    } else if (exitCode !== 0) {
      finalError = lastStreamError ?? {
        code: 'CLI_EXIT_ERROR',
        message:
          stderrTail.trim() ||
          `本机 ${adapterId} CLI 异常退出（exit code ${String(exitCode)}）。`
      };
      if (!lastStreamError) {
        emit({
          type: 'error',
          ...finalError,
          recoverable: true,
          timestamp: new Date().toISOString()
        });
      }
    } else if (lastStreamError && !fullText) {
      finalError = lastStreamError;
    }

    const ok = !finalError;

    if (persistSession) {
      const userMessage: ChatMessage = {
        id: generateMessageId(),
        role: 'user',
        content: prompt,
        createdAt: userMsgTimestamp,
        adapterId,
        ...(attachedContext.length > 0 ? { attachedContext } : {})
      };
      const assistantMessage: ChatMessage = {
        id: generateMessageId(),
        role: 'assistant',
        content: fullText,
        createdAt: new Date().toISOString(),
        adapterId,
        ...(citations.length > 0 ? { citations } : {}),
        ...(toolCalls.length > 0
          ? {
              toolTraces: toolCalls.map((t) => ({
                callId: t.callId,
                toolName: t.toolName,
                server: t.server,
                summary: t.summary,
                retrieval: t.retrieval,
                isError: t.isError
              }))
            }
          : {}),
        status: aborted ? 'aborted' : ok ? 'completed' : 'error',
        ...(finalError ? { errorMessage: finalError.message } : {})
      };
      await appendChatMessages(spaceDir, sessionId, [userMessage, assistantMessage], {
        adapterId,
        externalSessionId: resolvedExtSession
      });
    }

    if (ok) {
      emit({
        type: 'done',
        sessionId,
        externalSessionId: resolvedExtSession,
        fullText,
        citations,
        toolCallsCount: toolCalls.length,
        durationMs,
        exitCode: exitCode ?? 0,
        timestamp: new Date().toISOString()
      });
    }

    return {
      ok,
      aborted,
      sessionId,
      externalSessionId: resolvedExtSession,
      adapterId,
      ...(resolvedModel ? { model: resolvedModel } : {}),
      ...(resolvedThinkingDepth ? { thinkingDepth: resolvedThinkingDepth } : {}),
      fullText,
      citations,
      toolCalls,
      exitCode,
      durationMs,
      ...(finalError ? { error: finalError } : {})
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const message = err instanceof Error ? err.message : String(err);
    const errorPayload = { code: 'SPAWN_ERROR', message };
    emit({
      type: 'error',
      ...errorPayload,
      recoverable: true,
      timestamp: new Date().toISOString()
    });
    return {
      ok: false,
      aborted: false,
      sessionId,
      externalSessionId,
      adapterId,
      ...(resolvedModel ? { model: resolvedModel } : {}),
      ...(resolvedThinkingDepth ? { thinkingDepth: resolvedThinkingDepth } : {}),
      fullText: '',
      citations: [],
      toolCalls: [],
      exitCode: null,
      durationMs,
      error: errorPayload
    };
  } finally {
    if (tmpMcpConfigPath) {
      await fs.rm(tmpMcpConfigPath, { force: true }).catch(() => undefined);
    }
  }
}
