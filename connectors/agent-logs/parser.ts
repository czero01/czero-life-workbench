import path from 'node:path';

export interface ParsedAgentTurn {
  role: 'user' | 'assistant';
  text: string;
  timestamp?: string;
}

export interface ParsedAgentSession {
  agentId: string;
  agentName: string;
  title: string;
  content: string;
  occurredAt: string;
  turnCount: number;
  redactedCount: number;
  tags: string[];
  meta: Record<string, unknown>;
}

const HARD_SENSITIVE_DIR_SEGMENTS = new Set([
  '.secrets',
  '.git',
  'node_modules',
  '.ssh',
  '.gnupg',
  '.aws',
  'auth',
  'credentials',
  'cookies',
  'tokens',
  'keychain'
]);

const HARD_SENSITIVE_FILENAME_REGEX =
  /(^|[._-])(secrets?|tokens?|credentials?|auth|keychain|cookies?|password|id_rsa|id_ed25519)(\.|$)|^\.env(\.|$)/i;

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[0-9A-Za-z]{20,}\b/g,
  /\bgithub_pat_[0-9A-Za-z_]{20,}\b/g,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|API_KEY|SECRET_KEY|ACCESS_TOKEN|AUTH_TOKEN|REFRESH_TOKEN|PRIVATE_KEY|PASSWORD|AUTH_CODE)\s*[:=]\s*['"]?[^\s'",;]{8,}['"]?/gi
];

const MAX_TURN_CHARS = 1800;
const MAX_SESSION_CHARS = 12000;
const MAX_TURNS_PER_SESSION = 40;

export function isSensitiveAgentFilePath(filePath: string): boolean {
  const normalized = filePath.split(/[/\\]/).filter(Boolean);
  for (let i = 0; i < normalized.length; i += 1) {
    const seg = normalized[i];
    const lower = seg.toLowerCase();
    if (HARD_SENSITIVE_DIR_SEGMENTS.has(lower)) {
      return true;
    }
    // Check filename (last segment) against strict secret name pattern
    if (i === normalized.length - 1 && HARD_SENSITIVE_FILENAME_REGEX.test(seg)) {
      return true;
    }
  }
  return false;
}

export function redactSensitiveText(input: string): { text: string; redactedCount: number } {
  if (!input) return { text: '', redactedCount: 0 };
  let output = input;
  let redactedCount = 0;

  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    output = output.replace(pattern, (match) => {
      redactedCount += 1;
      // Preserve key name for key=value pairs while masking the value
      const kvMatch = /^([A-Za-z0-9_]+)\s*([:=])\s*/.exec(match);
      if (kvMatch) {
        return `${kvMatch[1]}${kvMatch[2]}[REDACTED]`;
      }
      if (/^bearer\s+/i.test(match)) {
        return 'Bearer [REDACTED]';
      }
      return '[REDACTED]';
    });
  }

  // Strip massive inline base64 data URIs to avoid index bloat
  output = output.replace(
    /data:[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]{120,}/g,
    '[inline-binary-omitted]'
  );

  return { text: output, redactedCount };
}

export function detectAgentKindFromPath(
  filePath: string,
  hint?: string
): { agentId: string; agentName: string } {
  const lowerHint = (hint ?? '').toLowerCase();
  const lowerPath = filePath.replace(/\\/g, '/').toLowerCase();

  const probe = `${lowerHint} ${lowerPath}`;
  if (probe.includes('codex')) {
    return { agentId: 'codex', agentName: 'Codex' };
  }
  if (probe.includes('claude')) {
    return { agentId: 'claude-code', agentName: 'Claude Code' };
  }
  if (probe.includes('opencode')) {
    return { agentId: 'opencode', agentName: 'OpenCode' };
  }
  if (probe.includes('antigravity')) {
    return { agentId: 'antigravity', agentName: 'Antigravity' };
  }
  if (probe.includes('cursor')) {
    return { agentId: 'cursor', agentName: 'Cursor' };
  }
  if (probe.includes('gemini')) {
    return { agentId: 'gemini-cli', agentName: 'Gemini CLI' };
  }
  return { agentId: 'local-agent', agentName: '本地 AI Agent' };
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function cleanTurnText(raw: string): string {
  let text = raw
    // Strip injected harness system wrappers & tool-noise XML envelopes
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, '')
    .replace(/<turn_aborted>[\s\S]*?<\/turn_aborted>/gi, '')
    .replace(/<user_rules>[\s\S]*?<\/user_rules>/gi, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (text.length > MAX_TURN_CHARS) {
    text = `${text.slice(0, MAX_TURN_CHARS).trimEnd()}…[已截断]`;
  }
  return text;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const pieces: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        pieces.push(part);
        continue;
      }
      const obj = asRecord(part);
      if (!obj) continue;
      const partType = typeof obj.type === 'string' ? obj.type.toLowerCase() : '';
      // Strictly skip tool calls, tool outputs, thinking/reasoning blocks, and image blobs
      if (
        partType === 'tool_use' ||
        partType === 'tool_result' ||
        partType === 'function_call' ||
        partType === 'function_call_output' ||
        partType === 'thinking' ||
        partType === 'reasoning' ||
        partType === 'image' ||
        partType === 'image_url'
      ) {
        continue;
      }
      if (typeof obj.text === 'string') {
        pieces.push(obj.text);
      } else if (typeof obj.output_text === 'string') {
        pieces.push(obj.output_text);
      } else if (typeof obj.input_text === 'string') {
        pieces.push(obj.input_text);
      } else if (typeof obj.content === 'string') {
        pieces.push(obj.content);
      }
    }
    return pieces.join('\n').trim();
  }
  const obj = asRecord(content);
  if (obj) {
    if (typeof obj.text === 'string') return obj.text;
    if (typeof obj.content === 'string') return obj.content;
    if (Array.isArray(obj.parts)) return extractTextFromContent(obj.parts);
  }
  return '';
}

function normalizeRole(raw: unknown): 'user' | 'assistant' | null {
  if (typeof raw !== 'string') return null;
  const lower = raw.toLowerCase().trim();
  if (lower === 'user' || lower === 'human' || lower === 'user_message') {
    return 'user';
  }
  if (
    lower === 'assistant' ||
    lower === 'model' ||
    lower === 'ai' ||
    lower === 'agent' ||
    lower === 'agent_message'
  ) {
    return 'assistant';
  }
  return null;
}

function extractTurnFromRecord(
  obj: Record<string, unknown>
): { turn?: ParsedAgentTurn; title?: string; timestamp?: string } {
  const timestamp =
    typeof obj.timestamp === 'string'
      ? obj.timestamp
      : typeof obj.createdAt === 'string'
        ? obj.createdAt
        : typeof obj.created_at === 'string'
          ? obj.created_at
          : undefined;

  const explicitTitle =
    typeof obj.title === 'string' && obj.title.trim().length > 0
      ? obj.title.trim()
      : undefined;

  const entryType = typeof obj.type === 'string' ? obj.type.toLowerCase() : '';

  // Skip pure tool / summary / system / metadata noise records
  if (
    entryType === 'tool_use' ||
    entryType === 'tool_result' ||
    entryType === 'function_call' ||
    entryType === 'function_call_output' ||
    entryType === 'reasoning' ||
    entryType === 'system' ||
    entryType === 'progress' ||
    entryType === 'file-history-snapshot'
  ) {
    return { title: explicitTitle, timestamp };
  }

  // 1. Codex rollout JSONL: { type: 'response_item', payload: { type: 'message', role, content } }
  if (entryType === 'response_item') {
    const payload = asRecord(obj.payload);
    if (!payload) return { timestamp };
    const payloadType = typeof payload.type === 'string' ? payload.type.toLowerCase() : '';
    if (payloadType !== 'message') return { timestamp };
    const role = normalizeRole(payload.role);
    if (!role) return { timestamp };
    const text = cleanTurnText(extractTextFromContent(payload.content));
    if (!text) return { timestamp };
    return { turn: { role, text, timestamp }, timestamp };
  }

  // 2. Codex event_msg JSONL: { type: 'event_msg', payload: { type: 'user_message' | 'agent_message', message } }
  if (entryType === 'event_msg') {
    const payload = asRecord(obj.payload);
    if (!payload) return { timestamp };
    const role = normalizeRole(payload.type);
    if (!role) return { timestamp };
    const text = cleanTurnText(
      typeof payload.message === 'string'
        ? payload.message
        : extractTextFromContent(payload.content)
    );
    if (!text) return { timestamp };
    return { turn: { role, text, timestamp }, timestamp };
  }

  // 3. Claude Code JSONL: { type: 'user'|'assistant', message: { role, content }, isMeta?: boolean }
  if (obj.isMeta === true || obj.isSidechain === true) {
    return { timestamp };
  }
  const nestedMsg = asRecord(obj.message);
  if (nestedMsg) {
    const role = normalizeRole(nestedMsg.role ?? obj.type);
    if (role) {
      const text = cleanTurnText(
        extractTextFromContent(nestedMsg.content ?? nestedMsg.parts ?? nestedMsg.text)
      );
      if (text) {
        return { turn: { role, text, timestamp }, title: explicitTitle, timestamp };
      }
    }
  }

  // 4. Direct/Antigravity/Generic JSONL: { role: 'user'|'assistant'|'model', content | parts | text }
  const directRole = normalizeRole(obj.role ?? obj.author ?? obj.sender ?? obj.type);
  if (directRole) {
    const text = cleanTurnText(
      extractTextFromContent(obj.content ?? obj.parts ?? obj.text ?? obj.message)
    );
    if (text) {
      return { turn: { role: directRole, text, timestamp }, title: explicitTitle, timestamp };
    }
  }

  return { title: explicitTitle, timestamp };
}

function parseJsonlSession(rawText: string): {
  turns: ParsedAgentTurn[];
  title?: string;
  latestTimestamp?: string;
} {
  const turns: ParsedAgentTurn[] = [];
  let title: string | undefined;
  let latestTimestamp: string | undefined;

  const lines = rawText.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] !== '{') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const rec = asRecord(parsed);
    if (!rec) continue;
    const extracted = extractTurnFromRecord(rec);
    if (extracted.title && !title) {
      title = extracted.title;
    }
    if (extracted.timestamp) {
      latestTimestamp = extracted.timestamp;
    }
    if (extracted.turn) {
      // Deduplicate consecutive identical turns (e.g. Codex response_item + event_msg mirrors)
      const prev = turns[turns.length - 1];
      if (!prev || prev.role !== extracted.turn.role || prev.text !== extracted.turn.text) {
        turns.push(extracted.turn);
      }
    }
  }

  return { turns, title, latestTimestamp };
}

function parseJsonSession(rawText: string): {
  turns: ParsedAgentTurn[];
  title?: string;
  latestTimestamp?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { turns: [] };
  }

  const turns: ParsedAgentTurn[] = [];
  let title: string | undefined;
  let latestTimestamp: string | undefined;

  const consumeArray = (items: unknown[]) => {
    for (const item of items) {
      const rec = asRecord(item);
      if (!rec) continue;
      const extracted = extractTurnFromRecord(rec);
      if (extracted.timestamp) latestTimestamp = extracted.timestamp;
      if (extracted.turn) turns.push(extracted.turn);
    }
  };

  if (Array.isArray(parsed)) {
    consumeArray(parsed);
  } else {
    const obj = asRecord(parsed);
    if (obj) {
      if (typeof obj.title === 'string' && obj.title.trim()) {
        title = obj.title.trim();
      }
      if (typeof obj.updatedAt === 'string') latestTimestamp = obj.updatedAt;
      else if (typeof obj.createdAt === 'string') latestTimestamp = obj.createdAt;
      else if (typeof obj.timestamp === 'string') latestTimestamp = obj.timestamp;

      const listCandidate =
        (Array.isArray(obj.messages) ? obj.messages : null) ??
        (Array.isArray(obj.history) ? obj.history : null) ??
        (Array.isArray(obj.turns) ? obj.turns : null) ??
        (Array.isArray(obj.conversation) ? obj.conversation : null);
      if (listCandidate) {
        consumeArray(listCandidate);
      }
    }
  }

  return { turns, title, latestTimestamp };
}

function deriveTitle(
  explicitTitle: string | undefined,
  turns: ParsedAgentTurn[],
  agentName: string,
  filePath: string
): string {
  if (explicitTitle && explicitTitle.trim().length > 0) {
    return `[${agentName}] ${explicitTitle.trim()}`.slice(0, 140);
  }
  const firstUser = turns.find((t) => t.role === 'user' && t.text.trim().length >= 3);
  if (firstUser) {
    const singleLine = firstUser.text
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length >= 2 && !l.startsWith('```'));
    if (singleLine) {
      const clean = singleLine.replace(/^#+\s*/, '').slice(0, 72);
      return `[${agentName}] ${clean}`;
    }
  }
  const baseName = path.basename(filePath, path.extname(filePath));
  return `[${agentName}] 会话记录 ${baseName}`.slice(0, 140);
}

function formatTurnsAsMarkdown(turns: ParsedAgentTurn[]): string {
  const limited = turns.slice(0, MAX_TURNS_PER_SESSION);
  const blocks: string[] = [];
  let totalChars = 0;

  for (const turn of limited) {
    const heading = turn.role === 'user' ? '### 用户' : '### Agent';
    const block = `${heading}\n${turn.text}`;
    if (totalChars + block.length > MAX_SESSION_CHARS && blocks.length > 0) {
      blocks.push(`\n> （后续 ${turns.length - blocks.length} 轮对话已省略以保持知识库紧凑）`);
      break;
    }
    blocks.push(block);
    totalChars += block.length + 2;
  }

  return blocks.join('\n\n').trim();
}

export function parseAgentSessionBuffer(
  filePath: string,
  buffer: Buffer,
  options: {
    fallbackIso?: string;
    agentHint?: string;
    redactSecrets?: boolean;
  } = {}
): ParsedAgentSession | null {
  if (isSensitiveAgentFilePath(filePath)) {
    return null;
  }

  const rawText = buffer.toString('utf-8').replace(/^\uFEFF/, '').trim();
  if (!rawText) return null;

  const ext = path.extname(filePath).toLowerCase();
  const { agentId, agentName } = detectAgentKindFromPath(filePath, options.agentHint);
  const shouldRedact = options.redactSecrets !== false;
  const fallbackIso = options.fallbackIso ?? new Date().toISOString();

  let title: string;
  let content: string;
  let occurredAt = fallbackIso;
  let turnCount = 0;

  if (ext === '.jsonl') {
    const parsed = parseJsonlSession(rawText);
    if (parsed.turns.length === 0) return null;
    turnCount = parsed.turns.length;
    title = deriveTitle(parsed.title, parsed.turns, agentName, filePath);
    content = formatTurnsAsMarkdown(parsed.turns);
    if (parsed.latestTimestamp && Number.isFinite(Date.parse(parsed.latestTimestamp))) {
      occurredAt = new Date(parsed.latestTimestamp).toISOString();
    }
  } else if (ext === '.json') {
    const parsed = parseJsonSession(rawText);
    if (parsed.turns.length === 0) return null;
    turnCount = parsed.turns.length;
    title = deriveTitle(parsed.title, parsed.turns, agentName, filePath);
    content = formatTurnsAsMarkdown(parsed.turns);
    if (parsed.latestTimestamp && Number.isFinite(Date.parse(parsed.latestTimestamp))) {
      occurredAt = new Date(parsed.latestTimestamp).toISOString();
    }
  } else if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
    const cleaned = cleanTurnText(rawText.slice(0, MAX_SESSION_CHARS));
    if (cleaned.length < 8) return null;
    const headingMatch = /^#\s+(.+)$/m.exec(cleaned);
    const rawHeading = headingMatch?.[1]?.trim();
    title = deriveTitle(rawHeading, [], agentName, filePath);
    content = cleaned;
    turnCount = 1;
  } else {
    return null;
  }

  let redactedCount = 0;
  if (shouldRedact) {
    const titleRedacted = redactSensitiveText(title);
    const contentRedacted = redactSensitiveText(content);
    title = titleRedacted.text;
    content = contentRedacted.text;
    redactedCount = titleRedacted.redactedCount + contentRedacted.redactedCount;
  }

  if (!content.trim()) return null;

  return {
    agentId,
    agentName,
    title: title.slice(0, 280),
    content,
    occurredAt,
    turnCount,
    redactedCount,
    tags: ['agent-logs', agentId],
    meta: {
      agentId,
      agentName,
      turnCount,
      redactedCount,
      format: ext.replace(/^\./, '')
    }
  };
}
