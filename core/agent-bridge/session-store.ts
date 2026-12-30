import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {
  atomicWriteJson,
  resolveSafeChild,
  withSpaceLock
} from '../schema/paths.js';
import { safeIdSchema } from '../schema/ids.js';
import {
  ChatMessageSchema,
  ChatSessionStoreDataSchema,
  type ChatMessage,
  type ChatSession,
  type ChatSessionStoreData,
  type CliAdapterId
} from './types.js';

const CHAT_SESSIONS_FILENAME = 'chat-sessions.json';
const MAX_SESSIONS = 50;
const MAX_MESSAGES_PER_SESSION = 200;
const MAX_PERSISTED_SNIPPET_CHARS = 400;

function sanitizeMessageForPersistence(message: ChatMessage): ChatMessage {
  if (!message.attachedContext || message.attachedContext.length === 0) {
    return message;
  }
  return {
    ...message,
    attachedContext: message.attachedContext.map((item) => {
      const trimmed = item.snippet.trim();
      const snippet =
        trimmed.length > MAX_PERSISTED_SNIPPET_CHARS
          ? `${trimmed.slice(0, MAX_PERSISTED_SNIPPET_CHARS - 1)}…`
          : trimmed;
      return {
        ...item,
        snippet
      };
    })
  };
}

export function generateSessionId(): string {
  const stamp = Date.now().toString(36);
  const rand = crypto.randomBytes(4).toString('hex');
  return `chat-${stamp}-${rand}`;
}

export function generateMessageId(): string {
  return `msg-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

function defaultStore(): ChatSessionStoreData {
  return {
    schemaVersion: '1.0.0',
    updatedAt: new Date().toISOString(),
    sessions: []
  };
}

function deriveTitleFromPrompt(prompt: string): string {
  const clean = prompt.replace(/\s+/g, ' ').trim();
  if (!clean) return '新对话';
  return clean.length > 36 ? `${clean.slice(0, 36)}…` : clean;
}

async function readStoreUnlocked(spaceDir: string): Promise<ChatSessionStoreData> {
  const storePath = resolveSafeChild(spaceDir, CHAT_SESSIONS_FILENAME);
  try {
    const raw = await fs.readFile(storePath, 'utf-8');
    const parsed = ChatSessionStoreDataSchema.safeParse(JSON.parse(raw));
    if (parsed.success) {
      return parsed.data;
    }
    return defaultStore();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return defaultStore();
    }
    throw err;
  }
}

async function writeStoreUnlocked(
  spaceDir: string,
  data: ChatSessionStoreData
): Promise<void> {
  const storePath = resolveSafeChild(spaceDir, CHAT_SESSIONS_FILENAME);
  const trimmedSessions = [...data.sessions]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_SESSIONS)
    .map((session) => ({
      ...session,
      messages: session.messages.slice(-MAX_MESSAGES_PER_SESSION)
    }));

  await atomicWriteJson(storePath, {
    schemaVersion: '1.0.0',
    updatedAt: new Date().toISOString(),
    sessions: trimmedSessions
  });
}

export async function loadChatSessions(
  spaceDir: string
): Promise<ChatSessionStoreData> {
  return readStoreUnlocked(spaceDir);
}

export async function listChatSessions(
  spaceDir: string
): Promise<ChatSession[]> {
  const store = await readStoreUnlocked(spaceDir);
  return [...store.sessions].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
}

export async function getChatSession(
  spaceDir: string,
  sessionId: string
): Promise<ChatSession | null> {
  const validId = safeIdSchema.parse(sessionId);
  const store = await readStoreUnlocked(spaceDir);
  return store.sessions.find((s) => s.id === validId) ?? null;
}

export async function createChatSession(
  spaceDir: string,
  input: {
    id?: string;
    title?: string;
    adapterId: CliAdapterId;
    externalSessionId?: string;
  }
): Promise<ChatSession> {
  const id = input.id ? safeIdSchema.parse(input.id) : generateSessionId();
  return withSpaceLock(spaceDir, async () => {
    const store = await readStoreUnlocked(spaceDir);
    const existing = store.sessions.find((s) => s.id === id);
    if (existing) {
      return existing;
    }
    const now = new Date().toISOString();
    const created: ChatSession = {
      id,
      title: (input.title?.trim() || '新对话').slice(0, 120),
      adapterId: input.adapterId,
      ...(input.externalSessionId
        ? { externalSessionId: input.externalSessionId }
        : {}),
      createdAt: now,
      updatedAt: now,
      messages: []
    };
    store.sessions.unshift(created);
    await writeStoreUnlocked(spaceDir, store);
    return created;
  });
}

export async function appendChatMessages(
  spaceDir: string,
  sessionId: string,
  messages: ChatMessage[],
  patch?: {
    title?: string;
    adapterId?: CliAdapterId;
    externalSessionId?: string;
  }
): Promise<ChatSession> {
  const validId = safeIdSchema.parse(sessionId);
  const validatedMessages = messages.map((m) =>
    sanitizeMessageForPersistence(ChatMessageSchema.parse(m))
  );

  return withSpaceLock(spaceDir, async () => {
    const store = await readStoreUnlocked(spaceDir);
    const now = new Date().toISOString();
    let session = store.sessions.find((s) => s.id === validId);

    if (!session) {
      const firstUserMsg = validatedMessages.find((m) => m.role === 'user');
      session = {
        id: validId,
        title:
          patch?.title?.trim() ||
          deriveTitleFromPrompt(firstUserMsg?.content ?? '新对话'),
        adapterId: patch?.adapterId ?? 'codex',
        ...(patch?.externalSessionId
          ? { externalSessionId: patch.externalSessionId }
          : {}),
        createdAt: now,
        updatedAt: now,
        messages: []
      };
      store.sessions.unshift(session);
    }

    if (patch?.title && patch.title.trim()) {
      session.title = patch.title.trim().slice(0, 120);
    } else if (session.title === '新对话') {
      const firstUserMsg = validatedMessages.find((m) => m.role === 'user');
      if (firstUserMsg) {
        session.title = deriveTitleFromPrompt(firstUserMsg.content);
      }
    }

    if (patch?.adapterId) {
      session.adapterId = patch.adapterId;
    }
    if (patch?.externalSessionId) {
      session.externalSessionId = patch.externalSessionId;
    }

    session.messages.push(...validatedMessages);
    if (session.messages.length > MAX_MESSAGES_PER_SESSION) {
      session.messages = session.messages.slice(-MAX_MESSAGES_PER_SESSION);
    }
    session.updatedAt = now;

    await writeStoreUnlocked(spaceDir, store);
    return session;
  });
}

export async function deleteChatSession(
  spaceDir: string,
  sessionId: string
): Promise<boolean> {
  const validId = safeIdSchema.parse(sessionId);
  return withSpaceLock(spaceDir, async () => {
    const store = await readStoreUnlocked(spaceDir);
    const before = store.sessions.length;
    store.sessions = store.sessions.filter((s) => s.id !== validId);
    if (store.sessions.length === before) {
      return false;
    }
    await writeStoreUnlocked(spaceDir, store);
    return true;
  });
}
