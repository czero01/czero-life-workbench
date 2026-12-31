import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { parseBillCsvBuffer, parseIcsCalendar } from '../connectors/calendar-bills/index.js';
import {
  decodeRfc2047,
  EMAIL_IMAP_PRESETS,
  parseRawMimeEmail
} from '../connectors/email-imap/index.js';
import { extractFeedUrlsFromTextOrOpml, parseXmlFeed } from '../connectors/industry-radar/index.js';
import { extractDocxText, extractPdfText } from '../connectors/local-docs/parsers.js';
import {
  ConnectorManager,
  ConnectorManifestSchema,
  ConnectorRegistry,
  createDemoDocuments,
  deleteConnectorSecrets,
  IngestedDocumentSchema,
  maskSecrets,
  mergeConnectorSecrets,
  OFFICIAL_CONNECTOR_IDS,
  parseCsvRows,
  readConnectorSecrets,
  redactSecretsFromText,
  resolveSecretFilePath,
  resolveSecretsDir,
  SECRETS_DIR_MODE,
  SECRETS_FILE_MODE,
  writeConnectorSecrets,
  type IngestDocumentsFn,
  type IngestedDocument
} from '../core/connectors/index.js';
import { SecurityError } from '../core/schema/paths.js';

const tempDirs: string[] = [];
const activeServers: Array<{ close: (cb?: () => void) => void }> = [];

async function makeTempDir(prefix = 'czero-conn-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMemoryIngestor(): {
  docs: Map<string, IngestedDocument>;
  ingest: IngestDocumentsFn;
} {
  const docs = new Map<string, IngestedDocument>();
  const ingest: IngestDocumentsFn = async (incoming) => {
    let added = 0;
    let updated = 0;
    let skipped = 0;
    for (const d of incoming) {
      const key = `${d.connectorId}::${d.externalId}`;
      const existing = docs.get(key);
      if (!existing) {
        docs.set(key, d);
        added += 1;
      } else if (existing.content === d.content && existing.title === d.title) {
        skipped += 1;
      } else {
        docs.set(key, d);
        updated += 1;
      }
    }
    return { added, updated, skipped };
  };
  return { docs, ingest };
}

/**
 * Helper to construct a real minimal ZIP/DOCX buffer in pure Node.js (using zlib.deflateRawSync)
 * with both Local File Headers and Central Directory + EOCD.
 */
function buildZipBuffer(files: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf-8');
    const compressed = zlib.deflateRawSync(file.content);

    // Local file header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0, 6); // flags
    lfh.writeUInt16LE(8, 8); // deflate
    lfh.writeUInt32LE(0, 14); // crc (not checked by extractor)
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(file.content.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compressed);

    // Central directory header (46 bytes + name)
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10); // deflate
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(file.content.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(offset, 42);

    cdParts.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildMinimalTextPdf(text: string): Buffer {
  const contentStream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const deflated = zlib.deflateSync(Buffer.from(contentStream, 'latin1'));
  return Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length ' + deflated.length + ' >>\nstream\n', 'latin1'),
    deflated,
    Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1')
  ]);
}

interface MockImapMessage {
  uid: number;
  internalDate: string;
  flags: string[];
  raw: Buffer;
}

async function startMockImapServer(options: {
  username: string;
  password: string;
  requireIdBeforeExamine: boolean;
  messages: MockImapMessage[];
}): Promise<{
  port: number;
  receivedCommands: string[];
  close: () => Promise<void>;
}> {
  const receivedCommands: string[] = [];

  const server = net.createServer((socket) => {
    let loggedIn = false;
    let idReceived = false;
    let lineBuf = '';

    socket.write('* OK Mock 163 IMAP4rev1 Server Ready\r\n');

    socket.on('data', (chunk) => {
      lineBuf += chunk.toString('latin1');
      let idx: number;
      while ((idx = lineBuf.indexOf('\r\n')) !== -1) {
        const line = lineBuf.slice(0, idx);
        lineBuf = lineBuf.slice(idx + 2);
        receivedCommands.push(line);

        const firstSpace = line.indexOf(' ');
        if (firstSpace === -1) continue;
        const tag = line.slice(0, firstSpace);
        const rest = line.slice(firstSpace + 1);
        const upper = rest.toUpperCase();

        if (upper.startsWith('LOGIN ')) {
          const match = /^LOGIN\s+"([^"]*)"\s+"([^"]*)"$/i.exec(rest);
          if (match && match[1] === options.username && match[2] === options.password) {
            loggedIn = true;
            socket.write(`${tag} OK LOGIN completed\r\n`);
          } else {
            socket.write(`${tag} NO Authentication failed\r\n`);
          }
        } else if (upper.startsWith('ID ')) {
          idReceived = true;
          socket.write('* ID ("name" "Mock163" "version" "1.0")\r\n');
          socket.write(`${tag} OK ID completed\r\n`);
        } else if (upper.startsWith('LIST ')) {
          socket.write('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
          socket.write('* LIST (\\HasNoChildren) "/" "Archive"\r\n');
          socket.write(`${tag} OK LIST completed\r\n`);
        } else if (upper.startsWith('EXAMINE ')) {
          if (!loggedIn) {
            socket.write(`${tag} NO Not authenticated\r\n`);
            continue;
          }
          if (options.requireIdBeforeExamine && !idReceived) {
            socket.write(`${tag} NO EXAMINE Unsafe Login. Please contact kefu@188.com\r\n`);
            continue;
          }
          socket.write(`* ${options.messages.length} EXISTS\r\n`);
          socket.write('* OK [UIDVALIDITY 20260301] UIDs valid\r\n');
          socket.write(`${tag} OK [READ-ONLY] EXAMINE completed\r\n`);
        } else if (upper.startsWith('UID SEARCH ')) {
          const criteria = rest.slice('UID SEARCH '.length).trim();
          let matched = options.messages.map((m) => m.uid);
          const uidRange = /^UID\s+(\d+):\*$/i.exec(criteria);
          if (uidRange) {
            const minUid = Number.parseInt(uidRange[1], 10);
            // Simulate RFC 3501 quirk where `N:*` returns max UID even if max < N
            const higher = matched.filter((u) => u >= minUid);
            matched = higher.length > 0 ? higher : matched.slice(-1);
          }
          socket.write(`* SEARCH ${matched.join(' ')}\r\n`);
          socket.write(`${tag} OK UID SEARCH completed\r\n`);
        } else if (upper.startsWith('UID FETCH ')) {
          const m = /^UID FETCH\s+([\d,]+)\s+/i.exec(rest);
          const requestedUids = new Set(
            (m?.[1] ?? '')
              .split(',')
              .map((n) => Number.parseInt(n, 10))
              .filter(Number.isFinite)
          );
          let seq = 0;
          for (const msg of options.messages) {
            seq += 1;
            if (!requestedUids.has(msg.uid)) continue;
            const head = `* ${seq} FETCH (UID ${msg.uid} FLAGS (${msg.flags.join(' ')}) INTERNALDATE "${msg.internalDate}" BODY[] {${msg.raw.length}}\r\n`;
            socket.write(head, 'latin1');
            socket.write(msg.raw);
            socket.write(')\r\n', 'latin1');
          }
          socket.write(`${tag} OK UID FETCH completed\r\n`);
        } else if (upper === 'LOGOUT') {
          socket.write('* BYE Mock IMAP Server logging out\r\n');
          socket.write(`${tag} OK LOGOUT completed\r\n`);
          socket.end();
        } else {
          socket.write(`${tag} BAD Unknown command\r\n`);
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  activeServers.push(server);
  const addr = server.address() as net.AddressInfo;

  return {
    port: addr.port,
    receivedCommands,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

async function startLocalHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      handler(req, res, Buffer.concat(chunks).toString('utf-8'));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  activeServers.push(server);
  const addr = server.address() as net.AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    await new Promise<void>((resolve) => {
      try {
        srv?.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('1. Secrets Vault & Security Isolation', () => {
  it('writes secrets strictly under <spaceDir>/.secrets/ with 0700/0600 permissions and masks previews', async () => {
    const spaceDir = await makeTempDir();
    await writeConnectorSecrets(spaceDir, 'email-imap', {
      authCode: 'XY163SECRET9988AA'
    });

    const dirPath = resolveSecretsDir(spaceDir);
    const filePath = resolveSecretFilePath(spaceDir, 'email-imap');

    if (process.platform !== 'win32') {
      const dirStat = await fs.stat(dirPath);
      const fileStat = await fs.stat(filePath);
      expect(dirStat.mode & 0o777).toBe(SECRETS_DIR_MODE);
      expect(fileStat.mode & 0o777).toBe(SECRETS_FILE_MODE);
    }

    const stored = await readConnectorSecrets(spaceDir, 'email-imap');
    expect(stored.authCode).toBe('XY163SECRET9988AA');

    const masked = maskSecrets(stored);
    expect(masked.hasSecret).toBe(true);
    expect(masked.maskedPreview).toBe('••••88AA');
    expect(masked.maskedPreview).not.toContain('XY163SECRET');
    expect(masked.keys.authCode).toEqual({ hasSecret: true, maskedPreview: '••••88AA' });

    // Merging a masked placeholder must NOT clobber existing secret
    await mergeConnectorSecrets(spaceDir, 'email-imap', { authCode: '••••88AA' });
    const afterNoop = await readConnectorSecrets(spaceDir, 'email-imap');
    expect(afterNoop.authCode).toBe('XY163SECRET9988AA');

    // Redaction strips secrets from error strings
    const redacted = redactSecretsFromText(
      'Login failed with password XY163SECRET9988AA on imap.163.com',
      stored
    );
    expect(redacted).not.toContain('XY163SECRET9988AA');
    expect(redacted).toContain('[REDACTED]');

    await deleteConnectorSecrets(spaceDir, 'email-imap');
    expect(await readConnectorSecrets(spaceDir, 'email-imap')).toEqual({});
  });

  it('blocks path traversal and invalid connector IDs', async () => {
    const spaceDir = await makeTempDir();
    expect(() => resolveSecretFilePath(spaceDir, '../etc/passwd')).toThrow();
    expect(() => resolveSecretFilePath(spaceDir, 'email/imap')).toThrow();
    expect(() => resolveSecretFilePath(spaceDir, '.hidden')).toThrow();
    expect(() => resolveSecretFilePath(spaceDir, 'UPPER')).toThrow();
    await expect(
      writeConnectorSecrets(spaceDir, '../escape', { authCode: 'bad' })
    ).rejects.toThrow();
  });

  it('ConnectorManager splits secret fields out of configs.json into .secrets/ and never leaks them', async () => {
    const spaceDir = await makeTempDir();
    const manager = new ConnectorManager({ spaceDir });

    const saved = await manager.saveConnectorConfig('email-imap', {
      enabled: true,
      intervalMinutes: 30,
      settings: {
        provider: '163',
        email: 'user@163.com',
        authCode: 'SUPERSECRET16CHAR' // submitted inline from wizard!
      }
    });

    // API summary must never contain raw secret
    expect(JSON.stringify(saved)).not.toContain('SUPERSECRET16CHAR');
    expect(saved.settings.authCode).toBeUndefined();
    expect(saved.secrets.hasSecret).toBe(true);
    expect(saved.secrets.maskedPreview).toBe('••••CHAR');

    // Disk configs.json must not contain raw secret
    const configsRaw = await fs.readFile(path.join(spaceDir, 'connectors', 'configs.json'), 'utf-8');
    expect(configsRaw).not.toContain('SUPERSECRET16CHAR');

    // Disk .secrets/email-imap.json holds the actual secret
    const vaultSecrets = await readConnectorSecrets(spaceDir, 'email-imap');
    expect(vaultSecrets.authCode).toBe('SUPERSECRET16CHAR');
  });
});

describe('2. Registry & All 6 Official Connector Manifests', () => {
  it('loads and validates all 6 official connector manifests with rich Chinese onboarding wizards', async () => {
    const registry = new ConnectorRegistry();
    const manifests = await registry.listManifests();
    const warnings = await registry.getWarnings();

    expect(warnings).toEqual([]);
    expect(manifests.map((m) => m.id)).toEqual([...OFFICIAL_CONNECTOR_IDS]);

    for (const m of manifests) {
      expect(() => ConnectorManifestSchema.parse(m)).not.toThrow();
      expect(m.source).toBe('official');
      expect(m.wizard.steps.length).toBeGreaterThanOrEqual(2);
      const adapter = await registry.getAdapter(m.id);
      expect(adapter).not.toBeNull();
      expect(adapter?.id).toBe(m.id);
    }

    // Verify key compliance & guidance copy in manifests
    const emailManifest = await registry.getManifest('email-imap');
    expect(JSON.stringify(emailManifest?.wizard)).toContain('163');
    expect(JSON.stringify(emailManifest?.wizard)).toContain('QQ');
    expect(JSON.stringify(emailManifest?.wizard)).toContain('授权码');
    expect(EMAIL_IMAP_PRESETS['163'].host).toBe('imap.163.com');
    expect(EMAIL_IMAP_PRESETS.qq.host).toBe('imap.qq.com');

    const wecomManifest = await registry.getManifest('work-collab');
    expect(JSON.stringify(wecomManifest?.wizard)).toContain('standard-office');
    expect(JSON.stringify(wecomManifest?.wizard)).toContain('enterprise-archive');
  });

  it('supports external installed community plugin and blocks official ID shadowing', async () => {
    const fakeRepo = await makeTempDir('czero-fake-repo-');
    // Copy one official manifest + add one valid installed plugin + one colliding installed plugin
    await fs.mkdir(path.join(fakeRepo, 'connectors', 'email-imap'), { recursive: true });
    const officialEmail = await fs.readFile(
      path.resolve('connectors/email-imap/connector.json'),
      'utf-8'
    );
    await fs.writeFile(
      path.join(fakeRepo, 'connectors', 'email-imap', 'connector.json'),
      officialEmail
    );

    // Valid community plugin
    const pluginDir = path.join(fakeRepo, 'connectors', 'installed', 'demo-plugin');
    await fs.mkdir(pluginDir, { recursive: true });
    await fs.writeFile(
      path.join(pluginDir, 'connector.json'),
      JSON.stringify({
        schemaVersion: '2.0.0',
        id: 'demo-plugin',
        name: '社区示例插件',
        icon: '🔌',
        category: 'custom',
        phase: 'community',
        tagline: '社区只读测试插件',
        description: '验证 connectors/installed/ 加载契约',
        defaultIntervalMinutes: 60,
        entry: 'adapter.mjs',
        wizard: {
          intro: '测试插件向导',
          steps: [{ id: 's1', title: '配置', description: '无需参数', fields: [] }]
        }
      })
    );
    await fs.writeFile(
      path.join(pluginDir, 'adapter.mjs'),
      `export async function testConnection() { return { ok: true, summary: 'plugin ok' }; }
       export async function sync(_s, _sec, _cur, ctx) {
         return {
           documents: [{
             connectorId: ctx.connectorId,
             sourceType: 'custom',
             externalId: 'plug-1',
             title: '来自社区插件的文档',
             content: '内容正常',
             occurredAt: ctx.now.toISOString()
           }],
           nextCursor: { ok: true }
         };
       }`
    );

    // Colliding plugin trying to hijack email-imap
    const hijackDir = path.join(fakeRepo, 'connectors', 'installed', 'email-imap');
    await fs.mkdir(hijackDir, { recursive: true });
    await fs.writeFile(path.join(hijackDir, 'connector.json'), officialEmail);

    const registry = new ConnectorRegistry(fakeRepo);
    const manifests = await registry.listManifests();
    expect(manifests.map((m) => m.id).sort()).toEqual(['demo-plugin', 'email-imap']);

    const warnings = await registry.getWarnings();
    expect(warnings.some((w) => w.reason.includes('collides'))).toBe(true);

    const spaceDir = await makeTempDir();
    const manager = new ConnectorManager({ spaceDir, registry });
    const { docs, ingest } = createMemoryIngestor();
    const testRes = await manager.testConnector('demo-plugin');
    expect(testRes.ok).toBe(true);

    const syncRes = await manager.syncConnector('demo-plugin', { ingestDocuments: ingest });
    expect(syncRes.ok).toBe(true);
    expect(syncRes.stats.added).toBe(1);
    expect(docs.get('demo-plugin::plug-1')?.title).toBe('来自社区插件的文档');
  });
});

describe('3. email-imap Connector (Local TCP Mock IMAP + RFC 2971 ID + GBK/MIME + Cursor)', () => {
  it('sends RFC 2971 ID right after LOGIN, decodes GBK/MIME, filters OTP noise, and tracks UID cursor', async () => {
    // Raw GBK bytes for "中文项目报价单" and body "总金额 48000 元，请王总查收。"
    // Using verified GBK byte sequences:
    // "中文" = D6 D0 CE C4; "报价" = B1 A8 BC DB; "合同" = BA CF CD AC
    const gbkSubjectBytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb1, 0xa8, 0xbc, 0xdb]); // "中文报价"
    const gbkSubjectB64 = gbkSubjectBytes.toString('base64');
    // Quoted-printable GBK for "中文合同": =D6=D0=CE=C4=BA=CF=CD=AC
    const rawMsg1 = Buffer.from(
      [
        `Subject: =?GBK?B?${gbkSubjectB64}?= 2026`,
        'From: =?UTF-8?B?546L5oC7?= <wang@xingchen.example>',
        'To: linchen@163.com',
        'Date: Tue, 10 Mar 2026 09:30:00 +0800',
        'Message-ID: <msg-101@xingchen.example>',
        'Content-Type: text/plain; charset="gb2312"',
        'Content-Transfer-Encoding: quoted-printable',
        '',
        '=D6=D0=CE=C4=BA=CF=CD=AC Amount: 48000 RMB'
      ].join('\r\n'),
      'latin1'
    );

    const rawMsg2 = Buffer.from(
      [
        'Subject: =?UTF-8?B?5p2t5bee5Ye65beu6KGM56iL5Y2V?=', // "杭州出差行程单"
        'From: travel@air.example',
        'To: linchen@163.com',
        'Date: Wed, 11 Mar 2026 10:00:00 +0800',
        'Message-ID: <msg-102@air.example>',
        'Content-Type: multipart/mixed; boundary="BOUND42"',
        '',
        '--BOUND42',
        'Content-Type: text/html; charset="utf-8"',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from('<div><h1>CA1518 航班确认</h1><p>北京首都 &rarr; 杭州萧山</p></div>', 'utf-8').toString('base64'),
        '--BOUND42',
        'Content-Type: application/pdf; name="itinerary.pdf"',
        'Content-Disposition: attachment; filename="itinerary.pdf"',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from('%PDF-dummy').toString('base64'),
        '--BOUND42--'
      ].join('\r\n'),
      'latin1'
    );

    const rawMsg3Noise = Buffer.from(
      [
        'Subject: =?UTF-8?B?5oKo55qE55m75b2V6aqM6K+B56CB?=', // "您的登录验证码"
        'From: noreply@auth.example',
        'To: linchen@163.com',
        'Date: Wed, 11 Mar 2026 11:00:00 +0800',
        'Message-ID: <msg-103@auth.example>',
        'Content-Type: text/plain; charset="utf-8"',
        '',
        '您的验证码是 839201，5分钟内有效。'
      ].join('\r\n'),
      'utf-8'
    );

    const mailboxMessages: MockImapMessage[] = [
      { uid: 101, internalDate: '10-Mar-2026 09:30:00 +0800', flags: ['\\Seen'], raw: rawMsg1 },
      { uid: 102, internalDate: '11-Mar-2026 10:00:00 +0800', flags: [], raw: rawMsg2 },
      { uid: 103, internalDate: '11-Mar-2026 11:00:00 +0800', flags: [], raw: rawMsg3Noise }
    ];

    const mockImap = await startMockImapServer({
      username: 'linchen@163.com',
      password: 'MOCK163AUTHCODE16',
      requireIdBeforeExamine: true, // Strictly enforces 163 RFC 2971 ID!
      messages: mailboxMessages
    });

    const spaceDir = await makeTempDir();
    const manager = new ConnectorManager({ spaceDir });

    await manager.saveConnectorConfig('email-imap', {
      enabled: true,
      settings: {
        provider: 'custom',
        email: 'linchen@163.com',
        host: '127.0.0.1',
        port: mockImap.port,
        tls: false,
        mailboxes: ['INBOX'],
        lookbackDays: 30,
        skipNoise: true
      },
      secrets: { authCode: 'MOCK163AUTHCODE16' }
    });

    // Step 1: Test Connection
    const testRes = await manager.testConnector('email-imap');
    expect(testRes.ok).toBe(true);
    expect(testRes.summary).toContain('连接成功');
    expect(testRes.details?.idCommandSent).toBe(true);
    expect(testRes.details?.idCommandAccepted).toBe(true);
    expect(mockImap.receivedCommands.some((c) => c.includes('ID ("name" "C-Zero"'))).toBe(true);

    // Step 2: Initial Sync
    const { docs, ingest } = createMemoryIngestor();
    const sync1 = await manager.syncConnector('email-imap', { ingestDocuments: ingest });
    expect(sync1.ok).toBe(true);
    expect(sync1.stats.fetched).toBe(3);
    expect(sync1.stats.added).toBe(2); // UID 103 OTP filtered out!
    expect(sync1.stats.filteredNoise).toBe(1);

    const doc1 = docs.get('email-imap::linchen@163.com:INBOX:<msg-101@xingchen.example>');
    expect(doc1).toBeDefined();
    expect(doc1?.title).toBe('中文报价 2026');
    expect(doc1?.author).toContain('王总');
    expect(doc1?.content).toContain('中文合同 Amount: 48000 RMB');

    const doc2 = docs.get('email-imap::linchen@163.com:INBOX:<msg-102@air.example>');
    expect(doc2).toBeDefined();
    expect(doc2?.title).toBe('杭州出差行程单');
    expect(doc2?.content).toContain('CA1518 航班确认');
    expect(doc2?.content).toContain('itinerary.pdf');

    // Step 3: Incremental sync with no new mail -> 0 fetched
    const sync2 = await manager.syncConnector('email-imap', { ingestDocuments: ingest });
    expect(sync2.ok).toBe(true);
    expect(sync2.stats.fetched).toBe(0);
    expect(sync2.stats.added).toBe(0);

    // Step 4: New email arrives (UID 104) -> only UID 104 fetched!
    mailboxMessages.push({
      uid: 104,
      internalDate: '12-Mar-2026 08:15:00 +0800',
      flags: [],
      raw: Buffer.from(
        [
          'Subject: =?UTF-8?B?5ZCI5ZCM57uI56i/56Gu6K6k?=', // "合同终稿确认"
          'From: zhou@xingchen.example',
          'To: linchen@163.com',
          'Date: Thu, 12 Mar 2026 08:15:00 +0800',
          'Message-ID: <msg-104@xingchen.example>',
          'Content-Type: text/plain; charset="utf-8"',
          '',
          '法务已盖章，首付款明天安排。'
        ].join('\r\n'),
        'utf-8'
      )
    });

    const sync3 = await manager.syncConnector('email-imap', { ingestDocuments: ingest });
    expect(sync3.ok).toBe(true);
    expect(sync3.stats.fetched).toBe(1);
    expect(sync3.stats.added).toBe(1);
    expect(
      docs.get('email-imap::linchen@163.com:INBOX:<msg-104@xingchen.example>')?.title
    ).toBe('合同终稿确认');

    // Standalone RFC 2047 & MIME check
    expect(decodeRfc2047(`=?GBK?B?${gbkSubjectB64}?=`)).toBe('中文报价');
    const parsedQuick = parseRawMimeEmail(rawMsg1);
    expect(parsedQuick.subject).toBe('中文报价 2026');

    // Wrong authCode must return friendly Chinese 授权码 hint AND never leak the wrong password
    const badAuth = await manager.testConnector('email-imap', {
      secrets: { authCode: 'WRONG_SECRET_PASSWORD_777' }
    });
    expect(badAuth.ok).toBe(false);
    expect(badAuth.summary).not.toContain('WRONG_SECRET_PASSWORD_777');
    expect(badAuth.hint).toContain('密码');
  });

  it('supports multiple email accounts with isolated secrets, per-account UID cursors, and targeted testAccount checks', async () => {
    const msg163 = Buffer.from(
      [
        'Subject: 163 First Mail',
        'From: partner@163.example',
        'To: alice@163.com',
        'Date: Tue, 10 Mar 2026 09:00:00 +0800',
        'Message-ID: <multi-163-1@example>',
        'Content-Type: text/plain; charset="utf-8"',
        '',
        'Hello from 163 mailbox.'
      ].join('\r\n'),
      'utf-8'
    );
    const msgQQ = Buffer.from(
      [
        'Subject: QQ Second Mail',
        'From: client@qq.example',
        'To: bob@qq.com',
        'Date: Wed, 11 Mar 2026 10:30:00 +0800',
        'Message-ID: <multi-qq-1@example>',
        'Content-Type: text/plain; charset="utf-8"',
        '',
        'Hello from QQ mailbox.'
      ].join('\r\n'),
      'utf-8'
    );

    const mock163 = await startMockImapServer({
      username: 'alice@163.com',
      password: 'CODE_163_AAA111',
      requireIdBeforeExamine: true,
      messages: [{ uid: 201, internalDate: '10-Mar-2026 09:00:00 +0800', flags: [], raw: msg163 }]
    });
    const mockQQ = await startMockImapServer({
      username: 'bob@qq.com',
      password: 'CODE_QQ_BBB222',
      requireIdBeforeExamine: false,
      messages: [{ uid: 301, internalDate: '11-Mar-2026 10:30:00 +0800', flags: [], raw: msgQQ }]
    });

    const spaceDir = await makeTempDir();
    const manager = new ConnectorManager({ spaceDir });
    const { docs, ingest } = createMemoryIngestor();

    // 1. Start with legacy single-account config and sync once
    await manager.saveConnectorConfig('email-imap', {
      enabled: true,
      settings: {
        provider: 'custom',
        email: 'alice@163.com',
        host: '127.0.0.1',
        port: mock163.port,
        tls: false,
        mailboxes: ['INBOX']
      },
      secrets: { authCode: 'CODE_163_AAA111' }
    });
    const firstSync = await manager.syncConnector('email-imap', { ingestDocuments: ingest });
    expect(firstSync.ok).toBe(true);
    expect(firstSync.stats.added).toBe(1);

    // 2. Targeted single-account test for second account must NOT borrow account 1's authCode
    const missingSecretTest = await manager.testConnector('email-imap', {
      settings: {
        testAccount: {
          id: 'acc_qq',
          provider: 'custom',
          email: 'bob@qq.com',
          secretKey: 'authCode_acc_qq',
          host: '127.0.0.1',
          port: mockQQ.port,
          tls: false
        }
      }
    });
    expect(missingSecretTest.ok).toBe(false);
    expect(missingSecretTest.summary).toContain('缺少 IMAP 授权码');

    const okTargetTest = await manager.testConnector('email-imap', {
      settings: {
        testAccount: {
          id: 'acc_qq',
          provider: 'custom',
          email: 'bob@qq.com',
          secretKey: 'authCode_acc_qq',
          host: '127.0.0.1',
          port: mockQQ.port,
          tls: false
        }
      },
      secrets: { authCode_acc_qq: 'CODE_QQ_BBB222' }
    });
    expect(okTargetTest.ok).toBe(true);

    // 3. Save multi-account config (and verify accidental inline account secret is stripped from configs.json)
    const savedMulti = await manager.saveConnectorConfig('email-imap', {
      enabled: true,
      settings: {
        provider: 'custom',
        email: 'alice@163.com',
        host: '127.0.0.1',
        port: mock163.port,
        tls: false,
        accounts: [
          {
            id: 'legacy',
            provider: 'custom',
            email: 'alice@163.com',
            secretKey: 'authCode',
            host: '127.0.0.1',
            port: mock163.port,
            tls: false
          },
          {
            id: 'acc_qq',
            provider: 'custom',
            email: 'bob@qq.com',
            secretKey: 'authCode_acc_qq',
            host: '127.0.0.1',
            port: mockQQ.port,
            tls: false,
            authCode: 'SHOULD_NEVER_BE_STORED_IN_CONFIGS'
          }
        ]
      },
      secrets: { authCode_acc_qq: 'CODE_QQ_BBB222' }
    });

    const configsRaw = await fs.readFile(path.join(spaceDir, 'connectors', 'configs.json'), 'utf-8');
    expect(configsRaw).not.toContain('CODE_163_AAA111');
    expect(configsRaw).not.toContain('CODE_QQ_BBB222');
    expect(configsRaw).not.toContain('SHOULD_NEVER_BE_STORED_IN_CONFIGS');
    expect(savedMulti.secrets.keys.authCode?.hasSecret).toBe(true);
    expect(savedMulti.secrets.keys.authCode_acc_qq?.hasSecret).toBe(true);

    // 4. Multi-account test checks both mailboxes
    const multiTest = await manager.testConnector('email-imap');
    expect(multiTest.ok).toBe(true);
    expect(multiTest.summary).toContain('全部 2 个邮箱连接成功');

    // 5. Incremental sync preserves legacy UID cursor for alice@163.com (0 re-fetch) and fetches bob@qq.com
    const multiSync = await manager.syncConnector('email-imap', { ingestDocuments: ingest });
    expect(multiSync.ok).toBe(true);
    expect(multiSync.stats.fetched).toBe(1);
    expect(multiSync.stats.added).toBe(1);
    expect(multiSync.summary).toContain('已同步 2/2 个邮箱');
    const qqDoc = docs.get('email-imap::bob@qq.com:INBOX:<multi-qq-1@example>');
    expect(qqDoc?.title).toBe('QQ Second Mail');
    expect(qqDoc?.meta?.accountEmail).toBe('bob@qq.com');

    // 6. Removing bob@qq.com deletes only its secret key and keeps alice@163.com intact
    await manager.saveConnectorConfig('email-imap', {
      enabled: true,
      settings: {
        provider: 'custom',
        email: 'alice@163.com',
        host: '127.0.0.1',
        port: mock163.port,
        tls: false,
        accounts: [
          {
            id: 'legacy',
            provider: 'custom',
            email: 'alice@163.com',
            secretKey: 'authCode',
            host: '127.0.0.1',
            port: mock163.port,
            tls: false
          }
        ]
      },
      secrets: { authCode_acc_qq: null }
    });
    const remainingSecrets = await readConnectorSecrets(spaceDir, 'email-imap');
    expect(remainingSecrets.authCode).toBe('CODE_163_AAA111');
    expect(remainingSecrets.authCode_acc_qq).toBeUndefined();
  });
});

describe('4. local-docs Connector (.md / .docx / .pdf / .txt + Incremental Cursor)', () => {
  it('scans nested docs, parses DOCX & PDF cleanly, ignores .secrets, and skips unchanged files', async () => {
    const spaceDir = await makeTempDir();
    const docsDir = await makeTempDir('czero-local-docs-');

    // 1. Markdown with frontmatter & Obsidian tags
    await fs.writeFile(
      path.join(docsDir, 'project-plan.md'),
      [
        '---',
        'title: 星辰项目架构笔记',
        'author: 林晨',
        'tags: [项目, 架构]',
        '---',
        '',
        '采用 [[本地知识库]] + #MCP 方案，零 API 成本。'
      ].join('\n'),
      'utf-8'
    );

    // 2. Real DOCX (pure ZIP with word/document.xml)
    const docxXml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:r><w:t>星辰科技合作备忘录</w:t></w:r></w:p>
          <w:p><w:r><w:t>总报价 48000 元 &amp; 交付周期 4 周</w:t></w:r></w:p>
        </w:body>
      </w:document>`;
    const docxBuf = buildZipBuffer([
      { name: 'word/document.xml', content: Buffer.from(docxXml, 'utf-8') }
    ]);
    await fs.writeFile(path.join(docsDir, 'memo.docx'), docxBuf);
    expect(extractDocxText(docxBuf)).toContain('总报价 48000 元 & 交付周期 4 周');

    // 3. Text PDF + Image-only PDF fallback
    const textPdf = buildMinimalTextPdf('C-Zero LifeOS Local PDF Contract 2026');
    await fs.writeFile(path.join(docsDir, 'contract.pdf'), textPdf);
    expect(extractPdfText(textPdf)).toEqual({
      text: 'C-Zero LifeOS Local PDF Contract 2026',
      imageOnlyFallback: false
    });

    const imageOnlyPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Subtype /Image >>\nendobj\n%%EOF');
    await fs.writeFile(path.join(docsDir, 'scanned.pdf'), imageOnlyPdf);
    expect(extractPdfText(imageOnlyPdf).imageOnlyFallback).toBe(true);

    // 4. Plain text file in nested folder + hard-excluded .secrets folder
    await fs.mkdir(path.join(docsDir, 'notes'), { recursive: true });
    await fs.writeFile(path.join(docsDir, 'notes', 'idea.txt'), '每周五下午复盘 AI 选题雷达', 'utf-8');
    await fs.mkdir(path.join(docsDir, '.secrets'), { recursive: true });
    await fs.writeFile(path.join(docsDir, '.secrets', 'token.txt'), 'DO_NOT_INDEX_SECRET', 'utf-8');

    const manager = new ConnectorManager({ spaceDir });
    await manager.saveConnectorConfig('local-docs', {
      enabled: true,
      settings: { directories: [docsDir] }
    });

    const testRes = await manager.testConnector('local-docs');
    expect(testRes.ok).toBe(true);
    expect(testRes.details?.totalMatched).toBe(5); // .secrets/token.txt excluded!

    const { docs, ingest } = createMemoryIngestor();
    const sync1 = await manager.syncConnector('local-docs', { ingestDocuments: ingest });
    expect(sync1.ok).toBe(true);
    expect(sync1.stats.added).toBe(5);

    const allText = Array.from(docs.values()).map((d) => d.content).join('\n');
    expect(allText).toContain('星辰科技合作备忘录');
    expect(allText).toContain('C-Zero LifeOS Local PDF Contract 2026');
    expect(allText).toContain('扫描图片版');
    expect(allText).not.toContain('DO_NOT_INDEX_SECRET');

    // Incremental sync with no file modifications -> 0 added, 0 updated
    const sync2 = await manager.syncConnector('local-docs', { ingestDocuments: ingest });
    expect(sync2.ok).toBe(true);
    expect(sync2.stats.added).toBe(0);
    expect(sync2.stats.updated).toBe(0);

    // Update one file -> only that 1 file is updated
    await new Promise((r) => setTimeout(r, 20));
    await fs.writeFile(
      path.join(docsDir, 'notes', 'idea.txt'),
      '每周五下午复盘 AI 选题雷达，并同步小红书评论区高频问题。',
      'utf-8'
    );
    const sync3 = await manager.syncConnector('local-docs', { ingestDocuments: ingest });
    expect(sync3.ok).toBe(true);
    expect(sync3.stats.updated).toBe(1);
    expect(sync3.stats.added).toBe(0);
  });
});

describe('5. industry-radar Connector (RSS 2.0 + Atom 1.0 + Keyword Tagging + Dedupe)', () => {
  it('parses RSS & Atom feeds, tags matched keywords, deduplicates, and filters in keywords-only mode', async () => {
    const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <title>AI 工程周刊</title>
        <item>
          <title><![CDATA[MCP 协议与本地 AI Agent 实战指南]]></title>
          <link>https://example.com/posts/mcp-agent</link>
          <description><![CDATA[<p>详解零 API 成本的 <b>AI Agent</b> 本地知识库架构。</p>]]></description>
          <pubDate>Tue, 10 Mar 2026 08:00:00 GMT</pubDate>
          <category>AI</category>
        </item>
        <item>
          <title>春季露营装备清单</title>
          <link>https://example.com/posts/camping</link>
          <description>周末户外露营与咖啡器材推荐。</description>
          <pubDate>Tue, 10 Mar 2026 09:00:00 GMT</pubDate>
        </item>
      </channel></rss>`;

    const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <title>开发者洞察 Atom</title>
        <entry>
          <id>urn:entry:1</id>
          <title>MCP 协议与本地 AI Agent 实战指南</title>
          <link rel="alternate" href="https://example.com/posts/mcp-agent/" />
          <summary>重复链接文章（末尾带斜杠），应被去重跳过。</summary>
          <updated>2026-03-10T10:00:00Z</updated>
          <author><name>阮同学</name></author>
        </entry>
        <entry>
          <id>urn:entry:2</id>
          <title>Node 24 内置 SQLite FTS5 在个人知识库中的应用</title>
          <link rel="alternate" href="https://example.com/posts/node24-fts5" />
          <content type="html">&lt;p&gt;纯原生打造超低耗个人知识库与 MCP 工具。&lt;/p&gt;</content>
          <updated>2026-03-11T06:00:00Z</updated>
          <author><name>极客作者</name></author>
        </entry>
      </feed>`;

    expect(parseXmlFeed(rssXml).format).toBe('rss');
    expect(parseXmlFeed(atomXml).format).toBe('atom');

    const srv = await startLocalHttpServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(req.url?.includes('atom') ? atomXml : rssXml);
    });

    const spaceDir = await makeTempDir();
    const manager = new ConnectorManager({ spaceDir });
    await manager.saveConnectorConfig('industry-radar', {
      enabled: true,
      settings: {
        keywords: ['AI Agent', 'MCP', '个人知识库'],
        rssUrls: `${srv.baseUrl}/rss.xml\n${srv.baseUrl}/atom.xml`,
        matchMode: 'keywords-only'
      }
    });

    const testRes = await manager.testConnector('industry-radar');
    expect(testRes.ok).toBe(true);
    expect(testRes.summary).toContain('2/2');

    const { docs, ingest } = createMemoryIngestor();
    const sync1 = await manager.syncConnector('industry-radar', { ingestDocuments: ingest });
    expect(sync1.ok).toBe(true);
    // 4 items fetched total: 1 filtered non-match (camping), 1 duplicate URL (mcp-agent/) -> 2 ingested!
    expect(sync1.stats.added).toBe(2);
    expect(sync1.stats.filteredNoise).toBe(1);

    const list = Array.from(docs.values());
    expect(list.some((d) => d.tags?.includes('kw:AI Agent') && d.tags?.includes('kw:MCP'))).toBe(true);
    expect(list.some((d) => d.tags?.includes('kw:个人知识库'))).toBe(true);

    // Second sync deduplicates all previously seen articles
    const sync2 = await manager.syncConnector('industry-radar', { ingestDocuments: ingest });
    expect(sync2.ok).toBe(true);
    expect(sync2.stats.added).toBe(0);
  });

  it('parses JSON Feed 1.1, extracts OPML xmlUrl entries, and supports targeted testUrls checks', async () => {
    const jsonFeedBody = JSON.stringify({
      version: 'https://jsonfeed.org/version/1.1',
      title: 'Indie Tech JSON Feed',
      home_page_url: 'https://indie.example',
      items: [
        {
          id: 'jf-1',
          url: 'https://indie.example/posts/json-feed-agent',
          title: 'JSON Feed 与本地 AI Agent 订阅实践',
          content_html: '<p>无需 API Key，支持 <strong>JSON Feed 1.1</strong>。</p>',
          date_published: '2026-03-12T08:00:00Z',
          authors: [{ name: 'Alex' }],
          tags: ['AI Agent', 'JSON Feed']
        }
      ]
    });

    const parsedJson = parseXmlFeed(jsonFeedBody);
    expect(parsedJson.format).toBe('json');
    expect(parsedJson.feedTitle).toBe('Indie Tech JSON Feed');
    expect(parsedJson.items).toHaveLength(1);
    expect(parsedJson.items[0].author).toBe('Alex');

    const opml = `<?xml version="1.0" encoding="UTF-8"?>
      <opml version="2.0">
        <body>
          <outline text="Tech">
            <outline type="rss" text="A" xmlUrl="https://a.example/feed.xml?a=1&amp;b=2" />
            <outline type="rss" text="B" xmlUrl="https://b.example/feed.json" />
          </outline>
        </body>
      </opml>`;
    expect(extractFeedUrlsFromTextOrOpml(opml)).toEqual([
      'https://a.example/feed.xml?a=1&b=2',
      'https://b.example/feed.json'
    ]);

    const srv = await startLocalHttpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/feed+json; charset=utf-8' });
      res.end(jsonFeedBody);
    });

    const spaceDir = await makeTempDir();
    const manager = new ConnectorManager({ spaceDir });

    const targeted = await manager.testConnector('industry-radar', {
      settings: { testUrls: [`${srv.baseUrl}/feed.json`] }
    });
    expect(targeted.ok).toBe(true);
    expect(targeted.summary).toContain('1/1');

    await manager.saveConnectorConfig('industry-radar', {
      enabled: true,
      settings: {
        rssUrls: `<opml><body><outline xmlUrl="${srv.baseUrl}/feed.json" /></body></opml>`,
        keywords: ['AI Agent'],
        matchMode: 'all'
      }
    });
    const { docs, ingest } = createMemoryIngestor();
    const syncRes = await manager.syncConnector('industry-radar', { ingestDocuments: ingest });
    expect(syncRes.ok).toBe(true);
    expect(syncRes.stats.added).toBe(1);
    const ingested = Array.from(docs.values())[0];
    expect(ingested.title).toContain('JSON Feed');
    expect(ingested.tags).toContain('json');
    expect(ingested.tags).toContain('kw:AI Agent');
  });
});

describe('6. Shared CSV Parser (Quoted Fields & Line Endings)', () => {
  it('parses quoted commas, escaped quotes, and CRLF rows cleanly', () => {
    const rows = parseCsvRows('标题,备注,金额\r\n"咖啡,拿铁","含""双份""浓缩",38.50\n普通行,无引号,12');
    expect(rows).toEqual([
      ['标题', '备注', '金额'],
      ['咖啡,拿铁', '含"双份"浓缩', '38.50'],
      ['普通行', '无引号', '12']
    ]);
  });
});

describe('7. work-collab Connector (Feishu Open API & WeCom Mode Separation)', () => {
  it('syncs Feishu read-only docs & calendar via official API and enforces WeCom mode compliance', async () => {
    const mockApi = await startLocalHttpServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        res.end(JSON.stringify({ code: 0, tenant_access_token: 'mock_feishu_tok' }));
      } else if (req.url?.startsWith('/open-apis/drive/v1/files')) {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              files: [
                {
                  token: 'doccn123',
                  name: '星辰项目 Q1 交付排期',
                  type: 'docx',
                  url: 'https://feishu.cn/docx/doccn123',
                  modified_time: '1773100800'
                }
              ]
            }
          })
        );
      } else if (req.url?.startsWith('/open-apis/calendar/v4/calendars/primary/events')) {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              items: [
                {
                  event_id: 'evt_001',
                  summary: '星辰需求冻结评审会',
                  start_time: { timestamp: '1773200000' }
                }
              ]
            }
          })
        );
      } else if (req.url?.startsWith('/cgi-bin/gettoken')) {
        res.end(JSON.stringify({ errcode: 0, access_token: 'mock_wecom_tok' }));
      } else {
        res.end(JSON.stringify({ code: 0, data: {} }));
      }
    });

    const spaceDir = await makeTempDir();
    const manager = new ConnectorManager({ spaceDir });

    // Feishu read-only flow
    await manager.saveConnectorConfig('work-collab', {
      enabled: true,
      settings: {
        platform: 'feishu',
        apiBaseUrl: mockApi.baseUrl,
        appId: 'cli_test_app'
      },
      secrets: { appSecret: 'FEISHU_SECRET_999' }
    });

    const feishuTest = await manager.testConnector('work-collab');
    expect(feishuTest.ok).toBe(true);

    const { docs, ingest } = createMemoryIngestor();
    const feishuSync = await manager.syncConnector('work-collab', { ingestDocuments: ingest });
    expect(feishuSync.ok).toBe(true);
    expect(feishuSync.stats.added).toBe(2);
    expect(docs.get('work-collab::feishu:doc:doccn123')?.title).toContain('星辰项目');

    // WeCom enterprise-archive without private key must fail with clear compliance guidance
    const wecomArchiveTest = await manager.testConnector('work-collab', {
      settings: {
        platform: 'wecom',
        wecomMode: 'enterprise-archive',
        apiBaseUrl: mockApi.baseUrl,
        appId: 'ww_test_corp'
      },
      secrets: { appSecret: 'WECOM_SECRET_999', archivePrivateKey: null }
    });
    expect(wecomArchiveTest.ok).toBe(false);
    expect(wecomArchiveTest.summary).toContain('超管私钥');
    expect(wecomArchiveTest.hint).toContain('常规办公模式');

    // WeCom standard-office succeeds with clear scope disclosure
    const wecomStandardTest = await manager.testConnector('work-collab', {
      settings: {
        platform: 'wecom',
        wecomMode: 'standard-office',
        apiBaseUrl: mockApi.baseUrl,
        appId: 'ww_test_corp'
      },
      secrets: { appSecret: 'WECOM_SECRET_999' }
    });
    expect(wecomStandardTest.ok).toBe(true);
    expect(wecomStandardTest.summary).toContain('常规办公模式');
  });

  it('supports multiple work-collab accounts (two Feishu apps + DingTalk + WeCom) with isolated secrets and targeted testAccount checks', async () => {
    const mockApi = await startLocalHttpServer((req, res, body) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/open-apis/auth/v3/tenant_access_token/internal') {
        const parsed = JSON.parse(body || '{}') as { app_id?: string; app_secret?: string };
        if (parsed.app_id === 'cli_fs_a' && parsed.app_secret === 'FS_SEC_AAA1') {
          res.end(JSON.stringify({ code: 0, tenant_access_token: 'tok_fs_a' }));
        } else if (parsed.app_id === 'cli_fs_b' && parsed.app_secret === 'FS_SEC_BBB2') {
          res.end(JSON.stringify({ code: 0, tenant_access_token: 'tok_fs_b' }));
        } else {
          res.end(JSON.stringify({ code: 10003, msg: 'invalid app credentials' }));
        }
      } else if (req.url?.startsWith('/open-apis/drive/v1/files')) {
        const auth = String(req.headers.authorization ?? '');
        const file = auth.includes('tok_fs_b')
          ? { token: 'doc_same_id', name: '客户空间方案书', type: 'docx', modified_time: '1773100800' }
          : { token: 'doc_same_id', name: '主公司季度规划', type: 'docx', modified_time: '1773100800' };
        res.end(JSON.stringify({ code: 0, data: { files: [file] } }));
      } else if (req.url?.startsWith('/open-apis/calendar/v4/calendars/primary/events')) {
        res.end(JSON.stringify({ code: 0, data: { items: [] } }));
      } else if (req.url === '/v1.0/oauth2/accessToken') {
        const parsed = JSON.parse(body || '{}') as { appKey?: string; appSecret?: string };
        if (parsed.appKey === 'ding_corp_1' && parsed.appSecret === 'DT_SEC_CCC3') {
          res.end(JSON.stringify({ accessToken: 'tok_dt_1' }));
        } else {
          res.end(JSON.stringify({ message: 'bad dingtalk secret' }));
        }
      } else if (req.url?.startsWith('/v1.0/calendar/users/me/calendars/primary/events')) {
        res.end(
          JSON.stringify({
            events: [{ id: 'dt_evt_1', summary: '钉钉研发周会', start: { dateTime: '2026-03-11T09:00:00Z' } }]
          })
        );
      } else if (req.url?.startsWith('/v1.0/doc/workspaces')) {
        res.end(JSON.stringify({ workspaces: [] }));
      } else if (req.url?.startsWith('/cgi-bin/gettoken')) {
        if (req.url.includes('corpid=ww_corp_1') && req.url.includes('corpsecret=WC_SEC_DDD4')) {
          res.end(JSON.stringify({ errcode: 0, access_token: 'tok_wc_1' }));
        } else {
          res.end(JSON.stringify({ errcode: 40001, errmsg: 'invalid corpsecret' }));
        }
      } else if (req.url?.startsWith('/cgi-bin/wedrive/file_list')) {
        res.end(
          JSON.stringify({
            errcode: 0,
            file_list: { item: [{ fileid: 'wc_f_1', file_name: '企微财务制度.pdf', mtime: 1773100800 }] }
          })
        );
      } else {
        res.end(JSON.stringify({ code: 0, data: {} }));
      }
    });

    const spaceDir = await makeTempDir();
    const manager = new ConnectorManager({ spaceDir });

    // 1. Save initial legacy Feishu #1
    await manager.saveConnectorConfig('work-collab', {
      enabled: true,
      settings: {
        platform: 'feishu',
        label: '主公司飞书',
        apiBaseUrl: mockApi.baseUrl,
        appId: 'cli_fs_a'
      },
      secrets: { appSecret: 'FS_SEC_AAA1' }
    });

    // 2. Targeted testAccount for Feishu #2 must NOT borrow Feishu #1's appSecret
    const missingSecret = await manager.testConnector('work-collab', {
      settings: {
        testAccount: {
          id: 'acc_fs2',
          label: '客户飞书',
          platform: 'feishu',
          apiBaseUrl: mockApi.baseUrl,
          appId: 'cli_fs_b',
          secretKey: 'appSecret_acc_fs2'
        }
      }
    });
    expect(missingSecret.ok).toBe(false);
    expect(missingSecret.summary).toContain('缺少应用凭据');

    const okTarget = await manager.testConnector('work-collab', {
      settings: {
        testAccount: {
          id: 'acc_fs2',
          label: '客户飞书',
          platform: 'feishu',
          apiBaseUrl: mockApi.baseUrl,
          appId: 'cli_fs_b',
          secretKey: 'appSecret_acc_fs2'
        }
      },
      secrets: { appSecret_acc_fs2: 'FS_SEC_BBB2' }
    });
    expect(okTarget.ok).toBe(true);

    // 3. Save all 4 accounts simultaneously (2 Feishu + 1 DingTalk + 1 WeCom) and verify secret stripping
    const saved = await manager.saveConnectorConfig('work-collab', {
      enabled: true,
      settings: {
        platform: 'feishu',
        appId: 'cli_fs_a',
        accounts: [
          {
            id: 'legacy',
            label: '主公司飞书',
            platform: 'feishu',
            apiBaseUrl: mockApi.baseUrl,
            appId: 'cli_fs_a',
            secretKey: 'appSecret'
          },
          {
            id: 'acc_fs2',
            label: '客户飞书',
            platform: 'feishu',
            apiBaseUrl: mockApi.baseUrl,
            appId: 'cli_fs_b',
            secretKey: 'appSecret_acc_fs2',
            appSecret: 'INLINE_LEAK_SHOULD_STRIP'
          },
          {
            id: 'acc_dt1',
            label: '研发钉钉',
            platform: 'dingtalk',
            apiBaseUrl: mockApi.baseUrl,
            appId: 'ding_corp_1',
            secretKey: 'appSecret_acc_dt1'
          },
          {
            id: 'acc_wc1',
            label: '集团企微',
            platform: 'wecom',
            wecomMode: 'standard-office',
            apiBaseUrl: mockApi.baseUrl,
            appId: 'ww_corp_1',
            secretKey: 'appSecret_acc_wc1'
          }
        ]
      },
      secrets: {
        appSecret_acc_fs2: 'FS_SEC_BBB2',
        appSecret_acc_dt1: 'DT_SEC_CCC3',
        appSecret_acc_wc1: 'WC_SEC_DDD4'
      }
    });

    const configsRaw = await fs.readFile(path.join(spaceDir, 'connectors', 'configs.json'), 'utf-8');
    expect(configsRaw).not.toContain('FS_SEC_AAA1');
    expect(configsRaw).not.toContain('FS_SEC_BBB2');
    expect(configsRaw).not.toContain('DT_SEC_CCC3');
    expect(configsRaw).not.toContain('WC_SEC_DDD4');
    expect(configsRaw).not.toContain('INLINE_LEAK_SHOULD_STRIP');
    expect(Object.keys(saved.secrets.keys).sort()).toEqual([
      'appSecret',
      'appSecret_acc_dt1',
      'appSecret_acc_fs2',
      'appSecret_acc_wc1'
    ]);

    // 4. Multi-account test succeeds across all 4 accounts
    const multiTest = await manager.testConnector('work-collab');
    expect(multiTest.ok).toBe(true);
    expect(multiTest.summary).toContain('全部 4 个办公协同账号鉴权成功');

    // 5. Multi-account sync ingests all 4 accounts without externalId collisions
    const { docs, ingest } = createMemoryIngestor();
    const syncRes = await manager.syncConnector('work-collab', { ingestDocuments: ingest });
    expect(syncRes.ok).toBe(true);
    expect(syncRes.summary).toContain('已同步 4/4 个办公协同账号');
    expect(syncRes.stats.added).toBe(4);
    expect(docs.get('work-collab::feishu:doc:doc_same_id')?.title).toContain('主公司季度规划');
    expect(docs.get('work-collab::acc_fs2:feishu:doc:doc_same_id')?.title).toContain('客户空间方案书');
    expect(docs.get('work-collab::acc_dt1:dingtalk:event:dt_evt_1')?.title).toContain('钉钉研发周会');
    expect(docs.get('work-collab::acc_wc1:wecom:wedrive:wc_f_1')?.title).toContain('企微财务制度.pdf');

    // 6. Removing Feishu #2 deletes only its secret key
    await manager.saveConnectorConfig('work-collab', {
      enabled: true,
      settings: {
        platform: 'feishu',
        appId: 'cli_fs_a',
        accounts: [
          {
            id: 'legacy',
            label: '主公司飞书',
            platform: 'feishu',
            apiBaseUrl: mockApi.baseUrl,
            appId: 'cli_fs_a',
            secretKey: 'appSecret'
          }
        ]
      },
      secrets: { appSecret_acc_fs2: null }
    });
    const remainingSecrets = await readConnectorSecrets(spaceDir, 'work-collab');
    expect(remainingSecrets.appSecret).toBe('FS_SEC_AAA1');
    expect(remainingSecrets.appSecret_acc_fs2).toBeUndefined();
  });
});

describe('9. calendar-bills Connector (ICS Calendar + WeChat UTF-8 BOM & Alipay GB18030 CSV)', () => {
  it('parses RFC 5545 ICS events and both WeChat Pay & GBK Alipay bill CSVs with monthly summaries', async () => {
    const icsSample = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'X-WR-CALNAME:林晨的工作日历',
      'BEGIN:VEVENT',
      'UID:evt-xingchen-review@czero',
      'DTSTART:20260315T070000Z',
      'DTEND:20260315T083000Z',
      'SUMMARY:星辰科技一期需求冻结评审会',
      'LOCATION:线上腾讯会议 882-109-442',
      'ORGANIZER;CN="王总":mailto:wang@xingchen.example',
      'ATTENDEE;CN="林晨":mailto:linchen@163.com',
      'DESCRIPTION:确认48000元一期交付范围\\n与首付款排期，',
      ' 同步演示本地检索。',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n');

    const icsParsed = parseIcsCalendar(icsSample);
    expect(icsParsed.calendarName).toBe('林晨的工作日历');
    expect(icsParsed.events).toHaveLength(1);
    expect(icsParsed.events[0].description).toContain('同步演示本地检索。');

    // WeChat Pay CSV with UTF-8 BOM + preamble lines + ¥ currency prefix
    const wechatCsv = [
      '微信支付账单明细,,,,,,,,',
      '微信昵称：[林晨],,,,,,,,',
      '起始时间：[2026-03-01 00:00:00] 终止时间：[2026-03-31 23:59:59],,,,,,,,',
      '----------------------微信支付账单明细列表--------------------,,,,,,,,',
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
      '2026-03-05 09:12:00,商户消费,Manner咖啡,拿铁大杯,支出,¥25.00,零钱,支付成功,wx_tx_001,m_001,/',
      '2026-03-08 18:30:00,商户消费,盒马鲜生,生鲜采购,支出,¥186.50,招商银行,支付成功,wx_tx_002,m_002,/',
      '2026-03-10 12:00:00,转账,王总,技术咨询定金,收入,¥5000.00,零钱,已收钱,wx_tx_003,m_003,定金'
    ].join('\r\n');
    const wechatBuf = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(wechatCsv, 'utf-8')
    ]);

    const wechatRes = parseBillCsvBuffer('微信支付账单(202603).csv', wechatBuf);
    expect(wechatRes.provider).toBe('wechat-pay');
    expect(wechatRes.transactions).toHaveLength(3);
    expect(wechatRes.summaries).toHaveLength(1);
    expect(wechatRes.summaries[0].totalExpense).toBe(211.5);
    expect(wechatRes.summaries[0].totalIncome).toBe(5000);
    expect(wechatRes.summaries[0].month).toBe('2026-03');
    expect(wechatRes.documents.some((d) => d.sourceType === 'bill-summary')).toBe(true);
    expect(wechatRes.documents.filter((d) => d.sourceType === 'bill-transaction')).toHaveLength(3);

    // Alipay CSV encoded in true GBK/GB18030 bytes (preamble + Chinese headers!)
    // Verified GBK bytes:
    // 支付宝 = D6 A7 B8 B6 B1 A6
    // 交易时间 = BD BB D2 D7 CA B1 BC E4
    // 交易分类 = BD BB D2 D7 B7 D6 C0 E0
    // 交易对方 = BD BB D2 D7 B6 D4 B7 BD
    // 商品说明 = C9 CC C6 B7 CB B5 C3 F7
    // 收/支 = CA D5 2F D6 A7
    // 金额 = BD F0 B6 EE
    // 支出 = D6 A7 B3 F6
    // 餐饮 = B2 CD D2 FB
    const gbk = (hex: string) => Buffer.from(hex.replace(/\s+/g, ''), 'hex');
    const alipayGbkBuf = Buffer.concat([
      gbk('D6A7B8B6B1A6'), // 支付宝
      Buffer.from(' CSV Export Preamble\r\n-----------------------------------\r\n', 'ascii'),
      gbk('BDBBD2D7CAB1BCE4'), Buffer.from(','), // 交易时间
      gbk('BDBBD2D7B7D6C0E0'), Buffer.from(','), // 交易分类
      gbk('BDBBD2D7B6D4B7BD'), Buffer.from(','), // 交易对方
      gbk('C9CCC6B7CBB5C3F7'), Buffer.from(','), // 商品说明
      gbk('CAD52FD6A7'), Buffer.from(','),       // 收/支
      gbk('BDF0B6EE'), Buffer.from('\r\n'),      // 金额
      Buffer.from('2026-03-09 13:15:00,'),
      gbk('B2CDD2FB'), Buffer.from(',CafeShop,Latte,'),
      gbk('D6A7B3F6'), Buffer.from(',38.50\r\n')
    ]);

    const alipayRes = parseBillCsvBuffer('alipay_record_202603.csv', alipayGbkBuf);
    expect(alipayRes.provider).toBe('alipay');
    expect(alipayRes.transactions).toHaveLength(1);
    expect(alipayRes.transactions[0].category).toBe('餐饮');
    expect(alipayRes.transactions[0].direction).toBe('expense');
    expect(alipayRes.transactions[0].amount).toBe(38.5);
    expect(alipayRes.summaries[0].totalExpense).toBe(38.5);

    // End-to-end sync through ConnectorManager watch dir
    const spaceDir = await makeTempDir();
    const inboxDir = path.join(spaceDir, 'inbox', 'calendar-bills');
    await fs.mkdir(inboxDir, { recursive: true });
    await fs.writeFile(path.join(inboxDir, 'work.ics'), icsSample, 'utf-8');
    await fs.writeFile(path.join(inboxDir, 'wechat.csv'), wechatBuf);

    const manager = new ConnectorManager({ spaceDir });
    const previewRes = await manager.testConnector('calendar-bills');
    expect(previewRes.ok).toBe(true);
    expect(previewRes.details?.detectedBills).toEqual([
      { name: 'wechat.csv', location: '指定文件夹', provider: 'wechat-pay' }
    ]);
    expect(previewRes.details?.detectedCalendars).toEqual([
      { name: 'work.ics', location: '指定文件夹' }
    ]);

    const { docs, ingest } = createMemoryIngestor();
    const syncRes = await manager.syncConnector('calendar-bills', { ingestDocuments: ingest });
    expect(syncRes.ok).toBe(true);
    // 1 ICS event + 1 bill summary + 3 bill transactions = 5
    expect(syncRes.stats.added).toBe(5);
    expect(docs.get('calendar-bills::ics:evt-xingchen-review@czero')?.title).toContain('星辰科技');

    // Direct importFiles API for calendar-bills (Alipay GBK CSV)
    const directImport = await manager.importFiles(
      'calendar-bills',
      [{ filename: 'alipay_202603.csv', content: alipayGbkBuf }],
      ingest
    );
    expect(directImport.result.added).toBe(2); // 1 monthly summary + 1 transaction
  });
});

describe('10. Demo Sandbox Seeder & Health/Scheduler Helpers', () => {
  it('generates 12 cohesive Chinese demo documents covering all 5 non-agent-logs connectors and passes schema validation', async () => {
    const demoDocs = createDemoDocuments(new Date('2026-03-12T08:00:00Z'));
    expect(demoDocs.length).toBe(12);

    for (const d of demoDocs) {
      expect(() => IngestedDocumentSchema.parse(d)).not.toThrow();
    }

    const spaceDir = await makeTempDir();
    const manager = new ConnectorManager({ spaceDir });
    const { docs, ingest } = createMemoryIngestor();

    const seeded = await manager.seedDemoData(ingest);
    expect(seeded.seededCount).toBe(demoDocs.length);
    expect(seeded.result.added).toBe(demoDocs.length);
    const demoConnectorIds = OFFICIAL_CONNECTOR_IDS.filter((id) => id !== 'agent-logs');
    expect(seeded.connectorsCovered.sort()).toEqual([...demoConnectorIds].sort());
    expect(docs.size).toBe(demoDocs.length);

    // Health summary & due connectors helper
    await manager.saveConnectorConfig('local-docs', {
      enabled: true,
      intervalMinutes: 30,
      settings: { directories: [spaceDir] }
    });
    const health = await manager.getHealthSummary();
    expect(health.totalConnectors).toBe(OFFICIAL_CONNECTOR_IDS.length);
    expect(health.enabledCount).toBe(1);

    const due = await manager.getDueConnectors();
    expect(due.map((d) => d.id)).toContain('local-docs');

    // SecurityError sanity export check
    expect(new SecurityError('test')).toBeInstanceOf(Error);
  });
});
