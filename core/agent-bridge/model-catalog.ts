import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { createInterface } from 'node:readline';
import {
  THINKING_DEPTH_LEVELS,
  type LocalAgentId,
  type RecommendedModelOption,
  type ThinkingDepth
} from './types.js';

export interface AgentModelCatalog {
  models: RecommendedModelOption[];
  status: 'ready' | 'unavailable' | 'unsupported';
}

const catalogs = new Map<string, { until: number; value: AgentModelCatalog }>();
const pending = new Map<string, Promise<AgentModelCatalog>>();
const unavailable: AgentModelCatalog = { status: 'unavailable', models: [] };

const EXPLICIT_THINKING_SET = new Set<string>(
  THINKING_DEPTH_LEVELS.filter((level) => level !== 'auto')
);

function normalizeThinkingDepthValue(raw: unknown): ThinkingDepth | undefined {
  if (typeof raw !== 'string') return undefined;
  const lower = raw.trim().toLowerCase();
  if (EXPLICIT_THINKING_SET.has(lower)) {
    return lower as ThinkingDepth;
  }
  return undefined;
}

function normalizeSupportedEfforts(raw: unknown): ThinkingDepth[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<ThinkingDepth>();
  const out: ThinkingDepth[] = [];
  for (const item of raw) {
    const val =
      typeof item === 'string'
        ? normalizeThinkingDepthValue(item)
        : item && typeof item === 'object'
          ? normalizeThinkingDepthValue((item as { reasoningEffort?: unknown }).reasoningEffort)
          : undefined;
    if (val && !seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out.length > 0 ? out : undefined;
}

function inferAntigravityEffortMetadata(
  id: string
): Pick<RecommendedModelOption, 'supportedThinkingDepths' | 'defaultThinkingDepth'> {
  const lower = id.toLowerCase();
  if (lower.includes('orchestrator')) {
    return { supportedThinkingDepths: [] };
  }
  const suffixMatch = /-(low|medium|high|xhigh)$/.exec(lower);
  const defaultThinkingDepth = suffixMatch
    ? (suffixMatch[1] as ThinkingDepth)
    : undefined;

  if (
    lower.startsWith('gemini-4-neon') ||
    lower.startsWith('gemini-helium') ||
    lower.startsWith('gemini-4-hydrogen') ||
    lower.startsWith('gemini-4-argon')
  ) {
    return {
      supportedThinkingDepths: ['low', 'medium', 'high', 'xhigh'],
      ...(defaultThinkingDepth ? { defaultThinkingDepth } : {})
    };
  }
  if (
    lower.startsWith('claude-') ||
    lower.startsWith('gemini-4-carbon') ||
    lower.startsWith('gemini-3.') ||
    lower.startsWith('gemini-3-')
  ) {
    return {
      supportedThinkingDepths: ['low', 'medium', 'high'],
      ...(defaultThinkingDepth ? { defaultThinkingDepth } : {})
    };
  }
  return {};
}

function option(
  id: unknown,
  label?: unknown,
  recommended = false,
  extra?: Pick<RecommendedModelOption, 'supportedThinkingDepths' | 'defaultThinkingDepth'>
): RecommendedModelOption | null {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:/+@\[\]-]{0,159}$/.test(id)) return null;
  const text = typeof label === 'string' ? label.trim() : '';
  return {
    id,
    label: text && text.length <= 160 && !/[\x00-\x1f]/.test(text) ? text : id,
    ...(recommended ? { recommended: true } : {}),
    ...(extra?.supportedThinkingDepths !== undefined
      ? { supportedThinkingDepths: extra.supportedThinkingDepths }
      : {}),
    ...(extra?.defaultThinkingDepth !== undefined
      ? { defaultThinkingDepth: extra.defaultThinkingDepth }
      : {})
  };
}

// Accept only model rows. Progress messages, headings, CLI errors and raw JSON never reach the UI.
function parseRow(agent: LocalAgentId, line: string): RecommendedModelOption | null {
  const text = stripVTControlCharacters(line).trim();
  if (agent === 'opencode') return /^[^/\s]+\/\S+$/.test(text) ? option(text) : null;
  if (agent === 'antigravity') {
    const match = /^([a-zA-Z0-9][a-zA-Z0-9._-]{1,159})(?:\t+|\s{2,})(.+)$/.exec(text);
    if (!match) return null;
    const [, id, name] = match;
    if (/^(model|name|slug|available|fetching)/i.test(id)) return null;
    return option(id, name, false, inferAntigravityEffortMetadata(id));
  }
  const row = text.replace(/^[*•-]\s+/, '').match(/^(\S+?)(?:\s+[-–—]\s+|\s{2,}|\t)(.+)$/);
  if (agent === 'cursor') return row ? option(row[1], row[2]) : null;
  if (agent === 'gemini') {
    const id = text.match(/^(?:models\/)?(gemini-[\w.:-]+)(?:\s|$)/)?.[1];
    return id ? option(id) : null;
  }
  return null;
}

function queryCli(agent: LocalAgentId, binary: string, env: NodeJS.ProcessEnv): Promise<AgentModelCatalog> {
  // No shell, prompts, chat turns or user-supplied command lines. Only the published model
  // list methods and the CLI initialization handshake are used.
  const commands: Partial<Record<LocalAgentId, string[]>> = {
    codex: ['app-server'],
    claude: ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json',
      '--verbose', '--no-session-persistence', '--strict-mcp-config'],
    antigravity: ['models'],
    opencode: ['models'],
    cursor: ['--list-models'],
    gemini: ['--list-models']
  };
  const args = commands[agent];
  if (!args) return Promise.resolve({ status: 'unsupported', models: [] });

  return new Promise((resolve) => {
    const child = spawn(binary, args, {
      env: { ...env, NO_COLOR: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    });
    const models = new Map<string, RecommendedModelOption>();
    const lines = createInterface({ input: child.stdout });
    let bytes = 0;
    let finished = false;
    let requestId = 1;
    const protocol = agent === 'codex' || agent === 'claude';
    const timeout = setTimeout(() => finish(false), 12000);
    function finish(ok: boolean) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      lines.close();
      child.stdin.destroy();
      if (child.exitCode === null) child.kill('SIGKILL');
      resolve(ok && models.size ? { status: 'ready', models: [...models.values()] } : unavailable);
    }
    function add(model: RecommendedModelOption | null) {
      if (model && !models.has(model.id) && models.size < 2000) models.set(model.id, model);
    }
    const send = (message: object) => child.stdin.write(JSON.stringify(message) + '\n');
    const list = (cursor?: string) => send({
      method: 'model/list', id: ++requestId, params: { includeHidden: false, cursor, limit: 100 }
    });
    child.once('error', () => finish(false));
    child.stdin.on('error', () => finish(false));
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 4 * 1024 * 1024) finish(false);
    });
    child.once('close', (code) => finish(!protocol && code === 0));
    lines.on('line', (line) => {
      if (finished) return;
      if (!protocol) return add(parseRow(agent, line));
      try {
        const msg = JSON.parse(line);
        if (agent === 'claude') {
          if (msg.type !== 'control_response' || msg.response?.request_id !== 'catalog') return;
          for (const item of msg.response.response.models) add(option(item.value, item.displayName));
          return finish(true);
        }
        if (msg.id !== requestId || msg.method) return;
        if (msg.error || !msg.result) return finish(false);
        if (requestId === 1) {
          send({ method: 'initialized' });
          list();
          return;
        }
        for (const item of msg.result.data) {
          if (!item.hidden) {
            const supportedThinkingDepths = normalizeSupportedEfforts(
              item.supportedReasoningEfforts
            );
            const defaultThinkingDepth = normalizeThinkingDepthValue(
              item.defaultReasoningEffort
            );
            add(
              option(item.model || item.id, item.displayName, item.isDefault === true, {
                ...(supportedThinkingDepths ? { supportedThinkingDepths } : {}),
                ...(defaultThinkingDepth ? { defaultThinkingDepth } : {})
              })
            );
          }
        }
        if (msg.result.nextCursor && requestId < 21) list(msg.result.nextCursor);
        else finish(true);
      } catch {
        finish(false);
      }
    });
    if (agent === 'codex') {
      send({ id: requestId, method: 'initialize', params: {
        clientInfo: { name: 'czero', title: 'C-Zero LifeOS', version: '2.0.0' }
      } });
    } else if (agent === 'claude') {
      send({ type: 'control_request', request_id: 'catalog', request: { subtype: 'initialize' } });
    } else child.stdin.end();
  });
}

export function cachedModels(key: string): RecommendedModelOption[] {
  const entry = catalogs.get(key);
  return entry && entry.until > Date.now() ? entry.value.models : [];
}

export function queryModelCatalog(
  agent: LocalAgentId,
  binary: string,
  key: string,
  env: NodeJS.ProcessEnv,
  refresh: boolean
): Promise<AgentModelCatalog> {
  const running = pending.get(key);
  if (running) return running;
  const cached = catalogs.get(key);
  if (!refresh && cached && cached.until > Date.now()) return Promise.resolve(cached.value);
  const request = queryCli(agent, binary, env).catch(() => unavailable).then((value) => {
    catalogs.set(key, { value, until: Date.now() + (value.models.length ? 60000 : 5000) });
    return value;
  }).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}
