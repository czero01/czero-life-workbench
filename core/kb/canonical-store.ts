import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SAFE_ID_REGEX } from '../schema/ids.js';
import { SecurityError, atomicWriteFile, resolveSafeChild } from '../schema/paths.js';
import {
  KbValidationError,
  type StoredDocument,
  StoredDocumentSchema,
  normalizeIsoTimestamp
} from './types.js';

const YEAR_MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Validates connectorId or docId strictly against safeId rules and blocks dot-prefixed
 * or secret paths before any filesystem access.
 */
export function assertSafeKbId(value: string, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.startsWith('.') ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('..') ||
    value.includes('\0') ||
    value === '.secrets' ||
    value === '.vault' ||
    !SAFE_ID_REGEX.test(value)
  ) {
    throw new SecurityError(`Invalid ${label}: ${JSON.stringify(value)}`);
  }
  return value;
}

export function deriveDocId(connectorId: string, externalId: string): string {
  assertSafeKbId(connectorId, 'connectorId');
  const digest = crypto
    .createHash('sha256')
    .update(`${connectorId}\0${externalId}`)
    .digest('hex')
    .slice(0, 16);
  return `doc-${digest}`;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

export interface HashableDocumentFields {
  connectorId: string;
  sourceType: string;
  externalId: string;
  title: string;
  author?: string;
  participants: string[];
  occurredAt: string;
  tags: string[];
  sourceUrl?: string;
  meta: Record<string, unknown>;
  content: string;
}

/**
 * Computes a deterministic SHA-256 content hash over all meaningful document fields
 * (excluding volatile `syncedAt` so unchanged re-syncs are cleanly skipped).
 */
export function computeContentHash(fields: HashableDocumentFields): string {
  const canonicalPayload = stableStringify({
    connectorId: fields.connectorId,
    sourceType: fields.sourceType,
    externalId: fields.externalId,
    title: fields.title,
    author: fields.author ?? null,
    participants: fields.participants,
    occurredAt: fields.occurredAt,
    tags: fields.tags,
    sourceUrl: fields.sourceUrl ?? null,
    meta: fields.meta,
    content: fields.content.replace(/\r\n/g, '\n')
  });
  return crypto.createHash('sha256').update(canonicalPayload).digest('hex');
}

export function deriveYearMonth(occurredAt: string): string {
  const normalized = normalizeIsoTimestamp(occurredAt);
  const ym = normalized.slice(0, 7);
  if (!YEAR_MONTH_REGEX.test(ym)) {
    throw new KbValidationError(`Unable to derive YYYY-MM from occurredAt: ${occurredAt}`);
  }
  return ym;
}

export function resolveKbDir(spaceDir: string): string {
  return resolveSafeChild(spaceDir, 'kb');
}

export function resolveKbSourcesDir(spaceDir: string): string {
  return resolveSafeChild(spaceDir, 'kb', 'sources');
}

export function resolveKbDbPath(spaceDir: string): string {
  return resolveSafeChild(spaceDir, 'kb', 'index.sqlite');
}

export function resolveCanonicalDocPath(
  spaceDir: string,
  connectorId: string,
  occurredAt: string,
  docId: string
): { absPath: string; relPath: string } {
  const safeConnector = assertSafeKbId(connectorId, 'connectorId');
  const safeDocId = assertSafeKbId(docId, 'docId');
  const yearMonth = deriveYearMonth(occurredAt);

  const fileName = `${safeDocId}.md`;
  const absPath = resolveSafeChild(spaceDir, 'kb', 'sources', safeConnector, yearMonth, fileName);
  const relPath = `kb/sources/${safeConnector}/${yearMonth}/${fileName}`;
  return { absPath, relPath };
}

export function resolveStoredCanonicalPath(spaceDir: string, relPath: string): string {
  if (
    !relPath ||
    typeof relPath !== 'string' ||
    path.isAbsolute(relPath) ||
    relPath.includes('\\') ||
    relPath.includes('\0')
  ) {
    throw new SecurityError(`Unsafe canonical path: ${JSON.stringify(relPath)}`);
  }

  const segments = relPath.split('/');
  if (
    segments.length < 4 ||
    segments[0] !== 'kb' ||
    segments[1] !== 'sources' ||
    !segments[segments.length - 1].endsWith('.md')
  ) {
    throw new SecurityError(`Canonical path must reside inside kb/sources/*.md: ${relPath}`);
  }

  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment.startsWith('.')) {
      throw new SecurityError(`Disallowed segment in canonical path: ${relPath}`);
    }
  }

  return resolveSafeChild(spaceDir, ...segments);
}

/**
 * Serializes a canonical KB document to transparent Markdown with YAML frontmatter.
 * All frontmatter values use valid YAML 1.2 JSON-compatible syntax for 100% lossless round-trips.
 */
export function serializeCanonicalMarkdown(doc: StoredDocument, body: string): string {
  const fmLines: string[] = [
    `id: ${JSON.stringify(doc.id)}`,
    `connectorId: ${JSON.stringify(doc.connectorId)}`,
    `sourceType: ${JSON.stringify(doc.sourceType)}`,
    `externalId: ${JSON.stringify(doc.externalId)}`,
    `title: ${JSON.stringify(doc.title)}`
  ];

  if (doc.author !== undefined && doc.author !== '') {
    fmLines.push(`author: ${JSON.stringify(doc.author)}`);
  }

  fmLines.push(`participants: ${JSON.stringify(doc.participants)}`);
  fmLines.push(`occurredAt: ${JSON.stringify(doc.occurredAt)}`);
  fmLines.push(`syncedAt: ${JSON.stringify(doc.syncedAt)}`);
  fmLines.push(`tags: ${JSON.stringify(doc.tags)}`);

  if (doc.sourceUrl !== undefined && doc.sourceUrl !== '') {
    fmLines.push(`sourceUrl: ${JSON.stringify(doc.sourceUrl)}`);
  }

  fmLines.push(`contentHash: ${JSON.stringify(doc.contentHash)}`);
  fmLines.push(`meta: ${JSON.stringify(doc.meta ?? {})}`);

  const normalizedBody = body.replace(/\r\n/g, '\n').trimEnd();
  return `---\n${fmLines.join('\n')}\n---\n\n${normalizedBody}\n`;
}

function parseYamlScalar(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') {
        return parsed;
      }
    } catch {
      // fall back to slice
    }
    return trimmed.slice(1, -1);
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseYamlStringArray(rawValue: string): string[] {
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed === '[]') {
    return [];
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean);
      }
    } catch {
      const inner = trimmed.slice(1, -1).trim();
      if (!inner) return [];
      return inner
        .split(',')
        .map((item) => parseYamlScalar(item).trim())
        .filter(Boolean);
    }
  }
  return trimmed
    .split(',')
    .map((item) => parseYamlScalar(item).trim())
    .filter(Boolean);
}

function parseYamlObject(rawValue: string): Record<string, unknown> {
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed === '{}') {
    return {};
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fallback empty object if user edited invalid inline meta
  }
  return {};
}

/**
 * Parses a canonical KB Markdown file (YAML frontmatter + Markdown body) back into
 * a validated `StoredDocument` and body content.
 */
export function parseCanonicalMarkdown(
  raw: string,
  canonicalRelPath: string
): { document: StoredDocument; content: string } {
  const normalized = raw.replace(/\r\n/g, '\n');

  if (!normalized.startsWith('---\n')) {
    throw new KbValidationError(`Missing YAML frontmatter in canonical file: ${canonicalRelPath}`);
  }

  const closingIdx = normalized.indexOf('\n---', 4);
  if (closingIdx === -1) {
    throw new KbValidationError(`Unterminated YAML frontmatter in canonical file: ${canonicalRelPath}`);
  }

  const afterDash = normalized.slice(closingIdx + 4);
  if (afterDash !== '' && !afterDash.startsWith('\n')) {
    throw new KbValidationError(`Malformed YAML frontmatter closing delimiter: ${canonicalRelPath}`);
  }

  const fmBlock = normalized.slice(4, closingIdx);
  let body = afterDash.startsWith('\n') ? afterDash.slice(1) : '';
  if (body.startsWith('\n')) {
    body = body.slice(1);
  }
  const content = body.trimEnd();

  const rawFields: Record<string, unknown> = {
    participants: [] as string[],
    tags: [] as string[],
    meta: {} as Record<string, unknown>
  };

  const lines = fmBlock.split('\n');
  let activeArrayKey: 'participants' | 'tags' | null = null;

  for (const line of lines) {
    if (activeArrayKey && /^\s+-\s+/.test(line)) {
      const val = parseYamlScalar(line.replace(/^\s+-\s+/, '')).trim();
      if (val) {
        (rawFields[activeArrayKey] as string[]).push(val);
      }
      continue;
    }

    const match = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) {
      activeArrayKey = null;
      continue;
    }

    const [, key, rawVal] = match;
    activeArrayKey = null;

    switch (key) {
      case 'id':
      case 'connectorId':
      case 'sourceType':
      case 'externalId':
      case 'title':
      case 'occurredAt':
      case 'syncedAt':
      case 'contentHash': {
        rawFields[key] = parseYamlScalar(rawVal);
        break;
      }
      case 'author':
      case 'sourceUrl': {
        const val = parseYamlScalar(rawVal).trim();
        if (val) {
          rawFields[key] = val;
        }
        break;
      }
      case 'participants':
      case 'tags': {
        if (rawVal.trim() === '') {
          activeArrayKey = key;
          rawFields[key] = [];
        } else {
          rawFields[key] = parseYamlStringArray(rawVal);
        }
        break;
      }
      case 'meta': {
        rawFields.meta = parseYamlObject(rawVal);
        break;
      }
      default:
        break;
    }
  }

  // Re-verify contentHash if missing or recompute cleanly if user manually edited file
  const occurredAt =
    typeof rawFields.occurredAt === 'string' && rawFields.occurredAt.length > 0
      ? normalizeIsoTimestamp(rawFields.occurredAt)
      : '';
  const syncedAt =
    typeof rawFields.syncedAt === 'string' && rawFields.syncedAt.length > 0
      ? normalizeIsoTimestamp(rawFields.syncedAt)
      : occurredAt;

  const candidate = {
    id: rawFields.id,
    connectorId: rawFields.connectorId,
    sourceType: rawFields.sourceType,
    externalId: rawFields.externalId,
    title: rawFields.title,
    author: rawFields.author,
    participants: rawFields.participants,
    occurredAt,
    syncedAt,
    tags: rawFields.tags,
    sourceUrl: rawFields.sourceUrl,
    canonicalPath: canonicalRelPath,
    contentHash:
      typeof rawFields.contentHash === 'string' && rawFields.contentHash.length > 0
        ? rawFields.contentHash
        : undefined,
    meta: rawFields.meta
  };

  if (!candidate.contentHash && typeof candidate.connectorId === 'string' && typeof candidate.sourceType === 'string' && typeof candidate.externalId === 'string' && typeof candidate.title === 'string') {
    candidate.contentHash = computeContentHash({
      connectorId: candidate.connectorId,
      sourceType: candidate.sourceType,
      externalId: candidate.externalId,
      title: candidate.title,
      author: typeof candidate.author === 'string' ? candidate.author : undefined,
      participants: Array.isArray(candidate.participants) ? (candidate.participants as string[]) : [],
      occurredAt,
      tags: Array.isArray(candidate.tags) ? (candidate.tags as string[]) : [],
      sourceUrl: typeof candidate.sourceUrl === 'string' ? candidate.sourceUrl : undefined,
      meta: (candidate.meta as Record<string, unknown>) ?? {},
      content
    });
  }

  const parsed = StoredDocumentSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new KbValidationError(
      `Invalid canonical document frontmatter in ${canonicalRelPath}: ${parsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`,
      parsed.error.issues
    );
  }

  return {
    document: parsed.data,
    content
  };
}

export async function writeCanonicalDocument(
  spaceDir: string,
  doc: StoredDocument,
  body: string
): Promise<{ absPath: string; relPath: string }> {
  const { absPath, relPath } = resolveCanonicalDocPath(
    spaceDir,
    doc.connectorId,
    doc.occurredAt,
    doc.id
  );
  const serialized = serializeCanonicalMarkdown({ ...doc, canonicalPath: relPath }, body);
  await atomicWriteFile(absPath, serialized);
  return { absPath, relPath };
}

export async function readCanonicalDocument(
  spaceDir: string,
  relPath: string
): Promise<{ document: StoredDocument; content: string }> {
  const absPath = resolveStoredCanonicalPath(spaceDir, relPath);
  const raw = await fs.readFile(absPath, 'utf-8');
  return parseCanonicalMarkdown(raw, relPath);
}

export async function deleteCanonicalFile(spaceDir: string, relPath: string): Promise<boolean> {
  const absPath = resolveStoredCanonicalPath(spaceDir, relPath);
  try {
    await fs.unlink(absPath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw err;
  }
}

export async function deleteConnectorSourceFiles(
  spaceDir: string,
  connectorId: string
): Promise<number> {
  const safeConnector = assertSafeKbId(connectorId, 'connectorId');
  const connectorDir = resolveSafeChild(spaceDir, 'kb', 'sources', safeConnector);

  let deletedFiles = 0;
  async function countMarkdownFiles(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw err;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) {
        continue;
      }
      const childPath = resolveSafeChild(dir, entry.name);
      if (entry.isDirectory()) {
        await countMarkdownFiles(childPath);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        deletedFiles += 1;
      }
    }
  }

  await countMarkdownFiles(connectorDir);
  await fs.rm(connectorDir, { recursive: true, force: true });
  return deletedFiles;
}

/**
 * Recursively scans `<spaceDir>/kb/sources/` for canonical `.md` files.
 * Hard-skips symlinks and any dot-prefixed entries (`.secrets`, `.vault`, `.tmp-*`, etc.).
 */
export async function scanCanonicalSourceFiles(
  spaceDir: string
): Promise<Array<{ absPath: string; relPath: string }>> {
  const sourcesDir = resolveKbSourcesDir(spaceDir);
  const results: Array<{ absPath: string; relPath: string }> = [];

  async function walk(currentAbs: string, relSegments: string[]): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(currentAbs, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return;
      }
      throw err;
    }

    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of entries) {
      // Never touch dotfiles, .secrets, temporary files, or symlinks
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) {
        continue;
      }
      const nextAbs = resolveSafeChild(currentAbs, entry.name);
      const nextRelSegments = [...relSegments, entry.name];

      if (entry.isDirectory()) {
        await walk(nextAbs, nextRelSegments);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push({
          absPath: nextAbs,
          relPath: ['kb', 'sources', ...nextRelSegments].join('/')
        });
      }
    }
  }

  await walk(sourcesDir, []);
  return results;
}
