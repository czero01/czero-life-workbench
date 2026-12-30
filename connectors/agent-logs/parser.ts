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
  '.vault',
  '.backups',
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
  /(^|[._-])(secrets?|tokens?|credentials?|auth|keychain|cookies?|password|id_rsa|id_ed25519|(?:vault|bills)(?:\.enc)?|mcp_oauth_tokens|byok-secrets)(\.|$)|^\.env(\.|$)|\.(?:pb|sqlite3?|db|vscdb)(?:-(?:wal|shm))?$/i;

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

const MAX_TURN_CHARS = 1400;
const MAX_SESSION_CHARS = 10000;
const MAX_TURNS_PER_SESSION = 32;
const MAX_TITLE_CHARS = 48;

const XML_NOISE_TAG_NAMES = [
  'SYSTEM_MESSAGE',
  'ADDITIONAL_METADATA',
  'environment_context',
  'INSTRUCTIONS',
  'user_rules',
  'skills',
  'available_skills',
  'subagents',
  'turn_aborted',
  'attached_context',
  'system-reminder',
  'system_instruction',
  'system',
  'identity',
  'artifacts',
  'conversation_transcript',
  'guidelines',
  'work_efficiently',
  'communication_style',
  'messaging',
  'swarm_worker',
  'tool_call',
  'tool_result',
  'function_call',
  'function_result',
  'thinking',
  'thought'
] as const;

const PAIRED_XML_NOISE_REGEXES: readonly RegExp[] = [
  ...XML_NOISE_TAG_NAMES.map(
    (tag) => new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${tag}>`, 'gi')
  ),
  /<RULE\[[^\]]*\]>[\s\S]*?<\/RULE\[[^\]]*\]>/gi
];

const STRAY_XML_NOISE_TAG_REGEX = new RegExp(
  `<\\/?(?:${XML_NOISE_TAG_NAMES.join('|')}|USER_REQUEST|RULE\\[[^\\]]*\\])(?:\\s[^>]*)?>`,
  'gi'
);

const AUTOMATED_NOISE_PATTERNS: readonly RegExp[] = [
  /^(?:@\S+\s+)?\[?(?:heartbeat|ping|pong|healthcheck|noop|ack|ok|done|ready)\]?[.!！。]*$/i,
  /^\[(?:message|swarm|board)\]\s/i,
  /^you have just started\./i,
  /^(?:timer fired|cron triggered|wake up|stall check|monitor check)\b/i,
  /^waiting for a message that calls on you/i,
  /^the latest message is #\d+/i
];

const UUID_LIKE_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

function stripAnsiCodes(input: string): string {
  return input.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

function collapseVerboseCodeAndLogBlocks(input: string): string {
  // Collapse oversized fenced code/log/json blocks so prose decisions remain readable
  let out = input.replace(
    /```([a-zA-Z0-9_-]*)[ \t]*\n([\s\S]*?)```/g,
    (full, langRaw: string, body: string) => {
      const lang = langRaw.trim().toLowerCase();
      const normalizedBody = body.replace(/\n$/, '');
      const lines = normalizedBody.length > 0 ? normalizedBody.split('\n') : [];
      const isRawToolJson =
        (lang === 'json' || lang === '') &&
        /"(?:tool_use|tool_result|function_call|call_id|tool_call_id|arguments)"\s*:/.test(body);
      if (isRawToolJson) {
        return '';
      }
      if (lines.length > 14 || body.length > 700) {
        const label = lang ? `${lang} ` : '';
        return `> [已折叠 ${label}片段 · 共 ${lines.length} 行]`;
      }
      return full;
    }
  );

  // Strip raw inline terminal command output walls (e.g., "Command exited with code ...\nCommand output:\n...")
  out = out.replace(
    /(?:^|\n)(?:Command exited with code \d+\.?\s*\n)?Command output:\n[\s\S]{160,}?(?=\n{2,}(?:###|[\u4e00-\u9fa5A-Za-z].{0,40}[：:])|$)/gi,
    '\n> [已省略冗长终端输出]\n'
  );

  // Strip standalone raw JSON tool/protocol blobs occupying a full paragraph
  out = out
    .split(/\n{2,}/)
    .filter((para) => {
      const t = para.trim();
      if (!t) return false;
      if (
        (t.startsWith('{') && t.endsWith('}')) ||
        (t.startsWith('[') && t.endsWith(']'))
      ) {
        if (
          t.length > 240 ||
          /"(?:tool_use|tool_result|function_call|function_call_output|call_id|tool_call_id|arguments|session_id|thread_id|conversation_id)"\s*:/.test(
            t
          )
        ) {
          return false;
        }
      }
      return true;
    })
    .join('\n\n');

  return out;
}

export function cleanTurnText(raw: string): string {
  if (!raw) return '';
  let text = stripAnsiCodes(raw).replace(/\r\n/g, '\n');

  // 1. Unwrap <USER_REQUEST>...</USER_REQUEST> keeping only the clean human text inside
  text = text.replace(
    /<USER_REQUEST(?:\s[^>]*)?>([\s\S]*?)<\/USER_REQUEST>/gi,
    (_m, inner: string) => `\n${inner.trim()}\n`
  );

  // 2. Strip all internal XML / harness protocol blocks
  for (const regex of PAIRED_XML_NOISE_REGEXES) {
    regex.lastIndex = 0;
    text = text.replace(regex, '');
  }

  // Strip stray/unclosed protocol wrapper tags & harness notice lines
  STRAY_XML_NOISE_TAG_REGEX.lastIndex = 0;
  text = text.replace(STRAY_XML_NOISE_TAG_REGEX, '');
  text = text
    .replace(
      /^The following is a\s*not actually sent by the user\.[^\n]*$/gim,
      ''
    )
    .replace(/^\[Message\]\s+timestamp=[^\n]*$/gim, '')
    .replace(/^\[(?:swarm|board)\]\s+[^\n]*$/gim, '');

  // 3. Strip inline base64 data URIs early so they never count as substantive text
  text = text.replace(
    /data:[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]{80,}/g,
    '[已省略内联媒体]'
  );

  // 4. Collapse massive code/log/JSON walls & raw terminal output dumps
  text = collapseVerboseCodeAndLogBlocks(text);

  text = text
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (text.length > MAX_TURN_CHARS) {
    text = `${text.slice(0, MAX_TURN_CHARS).trimEnd()}…[已截断]`;
  }
  return text;
}

export function isSubstantiveUserText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  // Ignore pure placeholder / omitted markers
  const withoutPlaceholders = trimmed
    .replace(/>\s*\[已(?:折叠|省略)[^\]]*\]/g, '')
    .replace(/\[(?:已省略内联媒体|inline-binary-omitted|REDACTED)\]/g, '')
    .trim();
  if (!withoutPlaceholders) return false;

  for (const pattern of AUTOMATED_NOISE_PATTERNS) {
    if (pattern.test(withoutPlaceholders)) {
      return false;
    }
  }

  // Reject pure JSON blobs masquerading as user turns
  if (
    (withoutPlaceholders.startsWith('{') && withoutPlaceholders.endsWith('}')) ||
    (withoutPlaceholders.startsWith('[') && withoutPlaceholders.endsWith(']'))
  ) {
    try {
      JSON.parse(withoutPlaceholders);
      return false;
    } catch {
      // Not pure JSON; continue evaluating as prose
    }
  }

  // Require at least 3 meaningful CJK/alphanumeric characters
  const meaningfulChars = withoutPlaceholders.replace(/[^\p{L}\p{N}]/gu, '');
  return meaningfulChars.length >= 3;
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

function cleanTitleSnippet(raw: string, maxLen = MAX_TITLE_CHARS): string {
  const cleaned = cleanTurnText(raw)
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/^#+\s*/, '')
        .replace(/^[-*+>\d.)]+\s+/, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/[`*_~]/g, '')
        .trim()
    )
    .find(
      (line) =>
        line.length >= 2 &&
        !line.startsWith('```') &&
        !line.startsWith('[已折叠') &&
        !line.startsWith('[已省略')
    );

  if (!cleaned) return '';
  const collapsed = cleaned.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 1).trimEnd()}…`;
}

function isUsefulExplicitTitle(title: string | undefined): title is string {
  if (!title) return false;
  const trimmed = title.trim();
  if (trimmed.length < 2) return false;
  if (UUID_LIKE_REGEX.test(trimmed)) return false;
  if (/^(?:new (?:conversation|chat)|untitled|新对话|未命名)$/i.test(trimmed)) {
    return false;
  }
  return cleanTitleSnippet(trimmed).length >= 2;
}

function deriveTitle(
  explicitTitle: string | undefined,
  turns: ParsedAgentTurn[],
  agentName: string,
  filePath: string
): string {
  if (isUsefulExplicitTitle(explicitTitle)) {
    const cleanExplicit = cleanTitleSnippet(explicitTitle, 64);
    if (cleanExplicit) {
      return `[${agentName}] ${cleanExplicit}`.slice(0, 140);
    }
  }
  const firstUser = turns.find(
    (t) => t.role === 'user' && isSubstantiveUserText(t.text)
  );
  if (firstUser) {
    const clean = cleanTitleSnippet(firstUser.text, MAX_TITLE_CHARS);
    if (clean) {
      return `[${agentName}] ${clean}`;
    }
  }
  const baseName = path.basename(filePath, path.extname(filePath));
  const friendlyBase =
    UUID_LIKE_REGEX.test(baseName) || baseName === 'transcript'
      ? '对话记忆摘要'
      : baseName;
  return `[${agentName}] ${friendlyBase}`.slice(0, 140);
}

function normalizeDialogueTurns(turns: ParsedAgentTurn[]): ParsedAgentTurn[] {
  const cleaned: ParsedAgentTurn[] = [];
  for (const turn of turns) {
    const text = turn.text.trim();
    if (!text) continue;
    if (turn.role === 'user' && !isSubstantiveUserText(text)) {
      continue;
    }
    const prev = cleaned[cleaned.length - 1];
    if (prev && prev.role === turn.role) {
      if (prev.text === text) continue;
      const merged = `${prev.text}\n\n${text}`;
      prev.text =
        merged.length > MAX_TURN_CHARS
          ? `${merged.slice(0, MAX_TURN_CHARS).trimEnd()}…[已截断]`
          : merged;
      continue;
    }
    cleaned.push({ ...turn, text });
  }
  return cleaned;
}

function formatTurnsAsMarkdown(
  turns: ParsedAgentTurn[],
  agentName: string
): string {
  // For long sessions exceeding MAX_TURNS_PER_SESSION, preserve both the opening request
  // (~35% head) AND the final conclusions/decisions (~65% tail) instead of truncating the end.
  let selectedTurns: ParsedAgentTurn[];
  let omittedMiddleCount = 0;

  if (turns.length <= MAX_TURNS_PER_SESSION) {
    selectedTurns = turns;
  } else {
    const headCount = Math.max(4, Math.floor(MAX_TURNS_PER_SESSION * 0.35));
    const tailCount = MAX_TURNS_PER_SESSION - headCount;
    selectedTurns = [...turns.slice(0, headCount), ...turns.slice(turns.length - tailCount)];
    omittedMiddleCount = turns.length - selectedTurns.length;
  }

  const roundCount = Math.max(
    1,
    turns.filter((t) => t.role === 'user').length
  );
  const header = `> 来源：${agentName} · 有效对话 ${roundCount} 轮`;

  const formatTurnBlock = (turn: ParsedAgentTurn): string => {
    const heading = turn.role === 'user' ? '### 🙋 用户提问' : '### 🤖 助手结论';
    return `${heading}\n${turn.text}`;
  };

  // First check if all selected turns fit cleanly within MAX_SESSION_CHARS
  const rawBlocks = selectedTurns.map(formatTurnBlock);
  const totalEstimated =
    header.length +
    rawBlocks.reduce((acc, b) => acc + b.length + 2, 0) +
    (omittedMiddleCount > 0 ? 64 : 0);

  if (totalEstimated <= MAX_SESSION_CHARS) {
    const blocks: string[] = [header];
    if (omittedMiddleCount > 0) {
      const headCount = Math.max(4, Math.floor(MAX_TURNS_PER_SESSION * 0.35));
      blocks.push(...rawBlocks.slice(0, headCount));
      blocks.push(
        `> （中间省略 ${omittedMiddleCount} 条过程对话，保留开头诉求与最终结论）`
      );
      blocks.push(...rawBlocks.slice(headCount));
    } else {
      blocks.push(...rawBlocks);
    }
    return blocks.join('\n\n').trim();
  }

  // Budget-aware head + tail packing so the concluding turns are always retained
  const budget = Math.max(1200, MAX_SESSION_CHARS - header.length - 80);
  const headBudget = Math.floor(budget * 0.35);
  const headBlocks: string[] = [];
  let headChars = 0;
  let headIdx = 0;

  while (headIdx < selectedTurns.length) {
    const block = rawBlocks[headIdx];
    if (headBlocks.length > 0 && headChars + block.length + 2 > headBudget) {
      break;
    }
    headBlocks.push(block);
    headChars += block.length + 2;
    headIdx += 1;
  }

  const tailBudget = Math.max(400, budget - headChars);
  const tailBlocks: string[] = [];
  let tailChars = 0;
  let tailIdx = selectedTurns.length - 1;

  while (tailIdx >= headIdx) {
    const block = rawBlocks[tailIdx];
    if (tailBlocks.length > 0 && tailChars + block.length + 2 > tailBudget) {
      break;
    }
    tailBlocks.unshift(block);
    tailChars += block.length + 2;
    tailIdx -= 1;
  }

  const skippedCount = omittedMiddleCount + Math.max(0, tailIdx - headIdx + 1);
  const blocks: string[] = [header, ...headBlocks];
  if (skippedCount > 0) {
    blocks.push(
      `> （中间省略 ${skippedCount} 条过程对话，保留开头诉求与最终结论以保持知识库紧凑）`
    );
  }
  blocks.push(...tailBlocks);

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

  if (ext === '.jsonl' || ext === '.json') {
    const parsed =
      ext === '.jsonl' ? parseJsonlSession(rawText) : parseJsonSession(rawText);
    const substantiveTurns = normalizeDialogueTurns(parsed.turns);
    const hasSubstantiveUser = substantiveTurns.some(
      (t) => t.role === 'user' && isSubstantiveUserText(t.text)
    );
    if (substantiveTurns.length === 0 || !hasSubstantiveUser) {
      return null;
    }
    turnCount = substantiveTurns.length;
    title = deriveTitle(parsed.title, substantiveTurns, agentName, filePath);
    content = formatTurnsAsMarkdown(substantiveTurns, agentName);
    if (parsed.latestTimestamp && Number.isFinite(Date.parse(parsed.latestTimestamp))) {
      occurredAt = new Date(parsed.latestTimestamp).toISOString();
    }
  } else if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
    const cleaned = cleanTurnText(rawText.slice(0, MAX_SESSION_CHARS));
    if (!isSubstantiveUserText(cleaned) || cleaned.length < 12) return null;
    const headingMatch = /^#\s+(.+)$/m.exec(cleaned);
    const rawHeading = headingMatch?.[1]?.trim();
    title = deriveTitle(rawHeading, [], agentName, filePath);
    content = `> 来源：${agentName} · 笔记产物\n\n${cleaned}`;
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
