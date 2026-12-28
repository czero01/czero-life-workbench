import net from 'node:net';
import tls from 'node:tls';

export interface ImapConnectionOptions {
  host: string;
  port: number;
  tls: boolean;
  rejectUnauthorized?: boolean;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
}

export interface ImapResponseBlock {
  headerLine: string;
  literals: Buffer[];
  trailingLines: string[];
}

export interface ImapCommandResult {
  tag: string;
  status: 'OK' | 'NO' | 'BAD';
  text: string;
  untagged: ImapResponseBlock[];
}

export interface ImapExamineInfo {
  mailbox: string;
  exists: number;
  uidValidity?: number;
  uidNext?: number;
}

export interface ImapFetchedMessage {
  seq: number;
  uid: number;
  flags: string[];
  internalDate?: string;
  raw: Buffer;
}

function quoteImapString(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

const MONTHS_EN = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
] as const;

export function formatImapSinceDate(date: Date): string {
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mon = MONTHS_EN[date.getUTCMonth()];
  const yyyy = date.getUTCFullYear();
  return `${dd}-${mon}-${yyyy}`;
}

/**
 * Pure Node.js RFC 3501 + RFC 2971 IMAP4rev1 Read-Only Client.
 * Supports byte-accurate IMAP literal `{N}\r\n` framing over `node:tls` (or `node:net` for local tests).
 */
export class SimpleImapClient {
  private socket: net.Socket | tls.TLSSocket | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private tagCounter = 0;
  private closed = false;
  private readonly connectTimeoutMs: number;
  private readonly commandTimeoutMs: number;

  // Frame parser state for in-progress multi-literal IMAP response
  private pendingBlock: ImapResponseBlock | null = null;
  private awaitingLiteralBytes: number | null = null;
  private completedBlocks: ImapResponseBlock[] = [];
  private waiters: Array<{
    resolve: (block: ImapResponseBlock) => void;
    reject: (err: Error) => void;
  }> = [];
  private fatalError: Error | null = null;

  public idCommandSent = false;
  public idCommandAccepted = false;

  constructor(private readonly options: ImapConnectionOptions) {
    this.connectTimeoutMs = options.connectTimeoutMs ?? 12_000;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 20_000;
  }

  async connect(): Promise<string> {
    const socket = await new Promise<net.Socket | tls.TLSSocket>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          sock.destroy();
          reject(new Error(`IMAP connection timed out (${this.options.host}:${this.options.port})`));
        }
      }, this.connectTimeoutMs);

      const onConnect = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(sock);
        }
      };
      const onError = (err: Error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      };

      const sock = this.options.tls
        ? tls.connect(
            {
              host: this.options.host,
              port: this.options.port,
              servername: net.isIP(this.options.host) ? undefined : this.options.host,
              rejectUnauthorized: this.options.rejectUnauthorized ?? true
            },
            onConnect
          )
        : net.connect({ host: this.options.host, port: this.options.port }, onConnect);

      sock.once('error', onError);
    });

    this.socket = socket;
    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('error', (err: Error) => this.failAll(err));
    socket.on('close', () => {
      this.closed = true;
      this.failAll(new Error('IMAP socket closed unexpectedly'));
    });

    const greeting = await this.nextBlock();
    if (!greeting.headerLine.startsWith('* OK') && !greeting.headerLine.startsWith('* PREAUTH')) {
      throw new Error(`Unexpected IMAP greeting: ${greeting.headerLine}`);
    }
    return greeting.headerLine;
  }

  private onData(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    this.drainBuffer();
  }

  private drainBuffer(): void {
    while (this.buffer.length > 0) {
      if (this.awaitingLiteralBytes !== null) {
        if (this.buffer.length < this.awaitingLiteralBytes) {
          return;
        }
        const literal = Buffer.from(this.buffer.subarray(0, this.awaitingLiteralBytes));
        this.buffer = this.buffer.subarray(this.awaitingLiteralBytes);
        this.awaitingLiteralBytes = null;
        if (this.pendingBlock) {
          this.pendingBlock.literals.push(literal);
        }
        continue;
      }

      const crlfIndex = this.buffer.indexOf('\r\n');
      const lfIndex = this.buffer.indexOf('\n');
      let lineEnd = -1;
      let skipLen = 0;

      if (crlfIndex !== -1 && (lfIndex === -1 || crlfIndex < lfIndex)) {
        lineEnd = crlfIndex;
        skipLen = 2;
      } else if (lfIndex !== -1) {
        lineEnd = lfIndex;
        skipLen = 1;
      } else {
        return;
      }

      const line = this.buffer.subarray(0, lineEnd).toString('latin1');
      this.buffer = this.buffer.subarray(lineEnd + skipLen);

      const literalMatch = /\{(\d+)\+?\}$/.exec(line);
      if (this.pendingBlock === null) {
        this.pendingBlock = {
          headerLine: line,
          literals: [],
          trailingLines: []
        };
      } else {
        this.pendingBlock.trailingLines.push(line);
      }

      if (literalMatch) {
        this.awaitingLiteralBytes = Number.parseInt(literalMatch[1], 10);
      } else {
        const finished = this.pendingBlock;
        this.pendingBlock = null;
        this.emitBlock(finished);
      }
    }
  }

  private emitBlock(block: ImapResponseBlock): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve(block);
    } else {
      this.completedBlocks.push(block);
    }
  }

  private failAll(err: Error): void {
    if (!this.fatalError) {
      this.fatalError = err;
    }
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      waiter?.reject(err);
    }
  }

  private nextBlock(): Promise<ImapResponseBlock> {
    if (this.completedBlocks.length > 0) {
      return Promise.resolve(this.completedBlocks.shift()!);
    }
    if (this.fatalError) {
      return Promise.reject(this.fatalError);
    }

    return new Promise<ImapResponseBlock>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === wrappedResolve);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`IMAP command response timed out after ${this.commandTimeoutMs}ms`));
      }, this.commandTimeoutMs);

      const wrappedResolve = (block: ImapResponseBlock) => {
        clearTimeout(timer);
        resolve(block);
      };
      const wrappedReject = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };

      this.waiters.push({ resolve: wrappedResolve, reject: wrappedReject });
    });
  }

  async sendCommand(command: string): Promise<ImapCommandResult> {
    if (!this.socket || this.closed) {
      throw new Error('IMAP client is not connected');
    }

    this.tagCounter += 1;
    const tag = `A${String(this.tagCounter).padStart(4, '0')}`;
    this.socket.write(`${tag} ${command}\r\n`);

    const untagged: ImapResponseBlock[] = [];
    while (true) {
      const block = await this.nextBlock();
      const line = block.headerLine;
      if (line.startsWith(`${tag} `)) {
        const rest = line.slice(tag.length + 1);
        const space = rest.indexOf(' ');
        const rawStatus = (space === -1 ? rest : rest.slice(0, space)).toUpperCase();
        const text = space === -1 ? '' : rest.slice(space + 1);
        const status: 'OK' | 'NO' | 'BAD' =
          rawStatus === 'OK' || rawStatus === 'NO' ? rawStatus : 'BAD';
        return { tag, status, text, untagged };
      }
      untagged.push(block);
    }
  }

  /**
   * Authenticates and immediately sends RFC 2971 IMAP ID command so 163/126 mailboxes
   * never reject EXAMINE/SELECT with `NO Unsafe Login`.
   */
  async login(username: string, password: string): Promise<void> {
    const loginRes = await this.sendCommand(
      `LOGIN ${quoteImapString(username)} ${quoteImapString(password)}`
    );
    if (loginRes.status !== 'OK') {
      throw new Error(`IMAP LOGIN failed (${loginRes.status}): ${loginRes.text}`);
    }

    // Critical RFC 2971 ID handshake right after LOGIN
    this.idCommandSent = true;
    try {
      const idRes = await this.sendCommand(
        'ID ("name" "C-Zero" "version" "2.0" "vendor" "C-Zero-LifeOS" "contact" "local@czero.local")'
      );
      this.idCommandAccepted = idRes.status === 'OK';
    } catch {
      this.idCommandAccepted = false;
    }
  }

  async listMailboxes(): Promise<string[]> {
    const res = await this.sendCommand('LIST "" "*"');
    if (res.status !== 'OK') {
      return ['INBOX'];
    }
    const boxes: string[] = [];
    for (const block of res.untagged) {
      const match = /^\* LIST \([^)]*\) (?:"[^"]*"|NIL) (?:"([^"]+)"|(\S+))$/i.exec(
        block.headerLine.trim()
      );
      if (match) {
        const name = (match[1] ?? match[2] ?? '').trim();
        if (name) boxes.push(name);
      }
    }
    return boxes.length > 0 ? boxes : ['INBOX'];
  }

  /**
   * Read-only mailbox selection (`EXAMINE`). Never modifies message flags.
   */
  async examine(mailbox: string): Promise<ImapExamineInfo> {
    const res = await this.sendCommand(`EXAMINE ${quoteImapString(mailbox)}`);
    if (res.status !== 'OK') {
      throw new Error(`IMAP EXAMINE "${mailbox}" failed (${res.status}): ${res.text}`);
    }

    let exists = 0;
    let uidValidity: number | undefined;
    let uidNext: number | undefined;

    for (const block of res.untagged) {
      const line = block.headerLine;
      const existsMatch = /^\* (\d+) EXISTS\b/i.exec(line);
      if (existsMatch) exists = Number.parseInt(existsMatch[1], 10);

      const uidvMatch = /\[UIDVALIDITY (\d+)\]/i.exec(line);
      if (uidvMatch) uidValidity = Number.parseInt(uidvMatch[1], 10);

      const uidnMatch = /\[UIDNEXT (\d+)\]/i.exec(line);
      if (uidnMatch) uidNext = Number.parseInt(uidnMatch[1], 10);
    }

    return { mailbox, exists, uidValidity, uidNext };
  }

  async uidSearch(criteria: string): Promise<number[]> {
    const res = await this.sendCommand(`UID SEARCH ${criteria}`);
    if (res.status !== 'OK') {
      throw new Error(`IMAP UID SEARCH failed (${res.status}): ${res.text}`);
    }
    const uids: number[] = [];
    for (const block of res.untagged) {
      const match = /^\* SEARCH\b(.*)$/i.exec(block.headerLine);
      if (!match) continue;
      const tokens = match[1].trim().split(/\s+/).filter(Boolean);
      for (const tok of tokens) {
        const n = Number.parseInt(tok, 10);
        if (Number.isFinite(n) && n > 0) uids.push(n);
      }
    }
    return Array.from(new Set(uids)).sort((a, b) => a - b);
  }

  async uidFetchRaw(uids: number[]): Promise<ImapFetchedMessage[]> {
    if (uids.length === 0) return [];
    const sequence = uids.join(',');
    const res = await this.sendCommand(
      `UID FETCH ${sequence} (UID FLAGS INTERNALDATE BODY.PEEK[])`
    );
    if (res.status !== 'OK') {
      throw new Error(`IMAP UID FETCH failed (${res.status}): ${res.text}`);
    }

    const messages: ImapFetchedMessage[] = [];
    for (const block of res.untagged) {
      const metaText = `${block.headerLine} ${block.trailingLines.join(' ')}`;
      const fetchMatch = /^\* (\d+) FETCH\b/i.exec(block.headerLine);
      if (!fetchMatch) continue;
      const seq = Number.parseInt(fetchMatch[1], 10);

      const uidMatch = /\bUID (\d+)\b/i.exec(metaText);
      const uid = uidMatch ? Number.parseInt(uidMatch[1], 10) : seq;

      const flagsMatch = /\bFLAGS \(([^)]*)\)/i.exec(metaText);
      const flags = flagsMatch
        ? flagsMatch[1]
            .trim()
            .split(/\s+/)
            .filter(Boolean)
        : [];

      const dateMatch = /\bINTERNALDATE "([^"]+)"/i.exec(metaText);
      const internalDate = dateMatch ? dateMatch[1] : undefined;

      // Pick the largest literal buffer (the raw RFC 822 message body)
      const raw =
        block.literals.length > 0
          ? block.literals.reduce((best, cur) => (cur.length >= best.length ? cur : best))
          : Buffer.alloc(0);

      if (raw.length > 0) {
        messages.push({ seq, uid, flags, internalDate, raw });
      }
    }

    return messages.sort((a, b) => a.uid - b.uid);
  }

  async logout(): Promise<void> {
    if (!this.socket || this.closed) return;
    try {
      await this.sendCommand('LOGOUT');
    } catch {
      // Ignore logout network hiccups
    } finally {
      this.close();
    }
  }

  close(): void {
    this.closed = true;
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.destroy();
      this.socket = null;
    }
  }
}
