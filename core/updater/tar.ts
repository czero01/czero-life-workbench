import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

const BLOCK_SIZE = 512;
const DEFAULT_MAX_ARCHIVE_UNCOMPRESSED_BYTES = 250 * 1024 * 1024; // 250 MB
const DEFAULT_MAX_ARCHIVE_FILES = 15_000;

export interface TarPackEntry {
  relPath: string;
  absPath: string;
  mode?: number;
  mtime?: Date;
}

export interface SafeExtractOptions {
  maxUncompressedBytes?: number;
  maxFiles?: number;
  /** Optional filter called on each validated relative path; return false or throw to reject */
  allowPath?: (relPath: string) => boolean;
}

export function normalizeSafeArchiveRelPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '');
  if (!normalized) {
    throw new Error('Archive entry has empty relative path');
  }
  if (
    normalized.startsWith('/') ||
    normalized.includes('\0') ||
    /^[a-zA-Z]:/.test(normalized)
  ) {
    throw new Error(`Unsafe archive entry path: "${rawPath}"`);
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new Error(`Unsafe path traversal segment in archive entry: "${rawPath}"`);
    }
  }
  return segments.join('/');
}

function writeAsciiField(buf: Buffer, offset: number, length: number, value: string): void {
  const bytes = Buffer.from(value, 'utf-8');
  bytes.copy(buf, offset, 0, Math.min(bytes.length, length));
}

function writeOctalField(buf: Buffer, offset: number, length: number, num: number): void {
  const oct = Math.max(0, Math.floor(num)).toString(8);
  const padded = oct.padStart(length - 1, '0').slice(-(length - 1));
  writeAsciiField(buf, offset, length - 1, padded);
  buf[offset + length - 1] = 0;
}

function finalizeHeaderChecksum(header: Buffer): void {
  header.fill(0x20, 148, 156); // 8 spaces during checksum calculation
  let sum = 0;
  for (let i = 0; i < BLOCK_SIZE; i += 1) {
    sum += header[i];
  }
  const oct = sum.toString(8).padStart(6, '0');
  writeAsciiField(header, 148, 6, oct);
  header[154] = 0;
  header[155] = 0x20;
}

function buildUstarHeader(params: {
  name: string;
  size: number;
  mode: number;
  mtimeSec: number;
  typeflag: string;
}): Buffer {
  const header = Buffer.alloc(BLOCK_SIZE, 0);
  writeAsciiField(header, 0, 100, params.name);
  writeOctalField(header, 100, 8, params.mode & 0o7777);
  writeOctalField(header, 108, 8, 0);
  writeOctalField(header, 116, 8, 0);
  writeOctalField(header, 124, 12, params.size);
  writeOctalField(header, 136, 12, params.mtimeSec);
  header[156] = params.typeflag.charCodeAt(0);
  writeAsciiField(header, 257, 6, 'ustar\0');
  writeAsciiField(header, 263, 2, '00');
  finalizeHeaderChecksum(header);
  return header;
}

function encodePaxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  const bodyBytes = Buffer.byteLength(body, 'utf-8');
  let totalLen = bodyBytes + String(bodyBytes).length;
  while (String(totalLen).length + bodyBytes !== totalLen) {
    totalLen = bodyBytes + String(totalLen).length;
  }
  return Buffer.from(`${totalLen}${body}`, 'utf-8');
}

function needsPaxPathHeader(relPath: string): boolean {
  if (Buffer.byteLength(relPath, 'utf-8') > 99) {
    return true;
  }
  for (let i = 0; i < relPath.length; i += 1) {
    if (relPath.charCodeAt(i) > 0x7f) {
      return true;
    }
  }
  return false;
}

function padToBlockBoundary(dataLength: number): Buffer | null {
  const remainder = dataLength % BLOCK_SIZE;
  if (remainder === 0) return null;
  return Buffer.alloc(BLOCK_SIZE - remainder, 0);
}

/**
 * Pure-Node POSIX USTAR + PAX `.tar.gz` archive builder.
 * Zero external shell tools (`tar` / `zip`) required on Windows, macOS, or Linux.
 */
export async function packTarGzEntries(entries: TarPackEntry[]): Promise<Buffer> {
  const sorted = [...entries].sort((a, b) => a.relPath.localeCompare(b.relPath));
  const chunks: Buffer[] = [];
  const seen = new Set<string>();

  for (const item of sorted) {
    const safeRel = normalizeSafeArchiveRelPath(item.relPath);
    if (seen.has(safeRel)) {
      throw new Error(`Duplicate archive entry "${safeRel}"`);
    }
    seen.add(safeRel);

    const stat = await fs.lstat(item.absPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Refusing to pack non-regular file or symlink: "${safeRel}"`);
    }

    const content = await fs.readFile(item.absPath);
    const mode = item.mode ?? (stat.mode & 0o111 ? 0o755 : 0o644);
    const mtimeSec = Math.floor((item.mtime ?? stat.mtime).getTime() / 1000);

    if (needsPaxPathHeader(safeRel)) {
      const paxPayload = encodePaxRecord('path', safeRel);
      const paxHeader = buildUstarHeader({
        name: `PaxHeader/${path.posix.basename(safeRel).slice(0, 60)}`,
        size: paxPayload.length,
        mode: 0o644,
        mtimeSec,
        typeflag: 'x'
      });
      chunks.push(paxHeader, paxPayload);
      const paxPad = padToBlockBoundary(paxPayload.length);
      if (paxPad) chunks.push(paxPad);
    }

    const asciiFallbackName = Buffer.from(safeRel, 'utf-8').subarray(0, 99).toString('utf-8');
    const fileHeader = buildUstarHeader({
      name: asciiFallbackName,
      size: content.length,
      mode,
      mtimeSec,
      typeflag: '0'
    });
    chunks.push(fileHeader, content);
    const filePad = padToBlockBoundary(content.length);
    if (filePad) chunks.push(filePad);
  }

  // Two 512-byte zero blocks mark end-of-archive
  chunks.push(Buffer.alloc(BLOCK_SIZE * 2, 0));
  const tarBuffer = Buffer.concat(chunks);
  return zlib.gzipSync(tarBuffer, { level: 9 });
}

function readNullTerminatedString(buf: Buffer, offset: number, length: number): string {
  let end = offset;
  const max = offset + length;
  while (end < max && buf[end] !== 0) {
    end += 1;
  }
  return buf.subarray(offset, end).toString('utf-8');
}

function parseOctalOrBase256(buf: Buffer, offset: number, length: number): number {
  if ((buf[offset] & 0x80) !== 0) {
    // GNU base-256 big-endian positive integer
    let value = 0;
    for (let i = 1; i < length; i += 1) {
      value = value * 256 + buf[offset + i];
    }
    return value;
  }
  const str = readNullTerminatedString(buf, offset, length).trim();
  if (!str) return 0;
  const parsed = Number.parseInt(str, 8);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid tar octal field: "${str}"`);
  }
  return parsed;
}

function isZeroBlock(block: Buffer): boolean {
  for (let i = 0; i < block.length; i += 1) {
    if (block[i] !== 0) return false;
  }
  return true;
}

function parsePaxRecords(buf: Buffer): Record<string, string> {
  const result: Record<string, string> = {};
  let pos = 0;
  while (pos < buf.length) {
    let spaceIdx = pos;
    while (spaceIdx < buf.length && buf[spaceIdx] !== 0x20) {
      spaceIdx += 1;
    }
    if (spaceIdx >= buf.length) break;
    const lenStr = buf.subarray(pos, spaceIdx).toString('ascii');
    const recLen = Number.parseInt(lenStr, 10);
    if (!Number.isFinite(recLen) || recLen <= spaceIdx - pos + 1 || pos + recLen > buf.length) {
      break;
    }
    const recordBody = buf.subarray(spaceIdx + 1, pos + recLen - 1).toString('utf-8');
    const eqIdx = recordBody.indexOf('=');
    if (eqIdx > 0) {
      const key = recordBody.slice(0, eqIdx);
      const val = recordBody.slice(eqIdx + 1);
      result[key] = val;
    }
    pos += recLen;
  }
  return result;
}

/**
 * Safely extracts a `.tar.gz` archive into `destDir` in pure Node.js.
 * - Rejects symlinks, hardlinks, device nodes, `..` traversal, and zip-bombs.
 * - Enforces optional `allowPath(relPath)` policy before writing any file.
 */
export async function extractTarGzSafe(
  gzBuffer: Buffer,
  destDir: string,
  options: SafeExtractOptions = {}
): Promise<{ extractedFiles: string[]; totalBytes: number }> {
  const maxBytes = options.maxUncompressedBytes ?? DEFAULT_MAX_ARCHIVE_UNCOMPRESSED_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_ARCHIVE_FILES;
  const resolvedDest = path.resolve(destDir);

  const tarBuf = zlib.gunzipSync(gzBuffer, {
    maxOutputLength: maxBytes + 16 * 1024 * 1024
  });

  if (tarBuf.length % BLOCK_SIZE !== 0 && tarBuf.length < BLOCK_SIZE) {
    throw new Error('Corrupted tar archive: shorter than one 512-byte block');
  }

  await fs.mkdir(resolvedDest, { recursive: true });

  const extractedFiles: string[] = [];
  let totalBytes = 0;
  let offset = 0;
  let pendingPaxPath: string | null = null;
  let pendingLongLinkPath: string | null = null;

  while (offset + BLOCK_SIZE <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + BLOCK_SIZE);
    offset += BLOCK_SIZE;

    if (isZeroBlock(header)) {
      break;
    }

    const name = readNullTerminatedString(header, 0, 100);
    const prefix = readNullTerminatedString(header, 345, 155);
    const mode = parseOctalOrBase256(header, 100, 8);
    const size = parseOctalOrBase256(header, 124, 12);
    const typeChar = header[156] === 0 ? '0' : String.fromCharCode(header[156]);

    if (offset + size > tarBuf.length) {
      throw new Error('Corrupted tar archive: entry payload exceeds archive length');
    }

    const payload = tarBuf.subarray(offset, offset + size);
    const paddedSize = Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE;
    offset += paddedSize;

    // PAX extended header for next entry
    if (typeChar === 'x') {
      const pax = parsePaxRecords(payload);
      if (pax.path) {
        pendingPaxPath = pax.path;
      }
      continue;
    }

    // Global PAX header — ignore safely
    if (typeChar === 'g') {
      continue;
    }

    // GNU LongLink next-entry filename extension
    if (typeChar === 'L') {
      pendingLongLinkPath = readNullTerminatedString(payload, 0, payload.length);
      continue;
    }

    const rawEntryPath =
      pendingPaxPath ??
      pendingLongLinkPath ??
      (prefix ? `${prefix}/${name}` : name);
    pendingPaxPath = null;
    pendingLongLinkPath = null;

    // Skip root `.` directory entries
    const trimmedRaw = rawEntryPath.replace(/^\.\/+$/, '');
    if (!trimmedRaw || trimmedRaw === '.') {
      continue;
    }

    if (typeChar === '5') {
      const safeDirRel = normalizeSafeArchiveRelPath(trimmedRaw);
      if (options.allowPath && !options.allowPath(safeDirRel)) {
        throw new Error(`Archive directory "${safeDirRel}" is forbidden by extraction policy`);
      }
      const targetDir = path.resolve(resolvedDest, safeDirRel);
      if (!targetDir.startsWith(resolvedDest + path.sep)) {
        throw new Error(`Archive directory escapes destination: "${safeDirRel}"`);
      }
      await fs.mkdir(targetDir, { recursive: true });
      continue;
    }

    if (typeChar !== '0') {
      throw new Error(
        `Forbidden tar entry type "${typeChar}" for "${rawEntryPath}" (symlinks/hardlinks/devices are rejected)`
      );
    }

    const safeRel = normalizeSafeArchiveRelPath(trimmedRaw);
    if (options.allowPath && !options.allowPath(safeRel)) {
      throw new Error(`Archive file "${safeRel}" is forbidden by extraction policy`);
    }

    if (extractedFiles.length + 1 > maxFiles) {
      throw new Error(`Archive exceeds maximum allowed file count (${maxFiles})`);
    }
    totalBytes += payload.length;
    if (totalBytes > maxBytes) {
      throw new Error(`Archive exceeds maximum uncompressed size (${maxBytes} bytes)`);
    }

    const targetFile = path.resolve(resolvedDest, safeRel);
    if (!targetFile.startsWith(resolvedDest + path.sep)) {
      throw new Error(`Archive file escapes destination: "${safeRel}"`);
    }

    await fs.mkdir(path.dirname(targetFile), { recursive: true });
    await fs.writeFile(targetFile, payload);
    if (process.platform !== 'win32' && (mode & 0o111) !== 0) {
      await fs.chmod(targetFile, 0o755).catch(() => undefined);
    }
    extractedFiles.push(safeRel);
  }

  return { extractedFiles, totalBytes };
}
