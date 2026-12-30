import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { isSensitiveAgentFilePath } from '../connectors/agent-logs/parser.js';
import {
  calendarBillsAdapter,
  parseBillFileBuffer,
  parseBillXlsxBuffer,
  parseCalendarOrBillFile,
  parseXlsxRows
} from '../connectors/calendar-bills/index.js';
import { localDocsAdapter } from '../connectors/local-docs/index.js';
import { isBackupExcludedEntry } from '../core/migrator/snapshot.js';
import { handleVaultApiRequest } from '../core/server/vault-routes.js';
import { isIgnoredWatchPath } from '../core/server/watcher.js';
import {
  createVaultSessionManager,
  resolveVaultBillsFilePath,
  resolveVaultFilePath
} from '../core/vault/index.js';
import { runDoctor } from '../scripts/doctor.js';

const tempDirs: string[] = [];
const activeServers: http.Server[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'czero-vault-bills-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const s = activeServers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    await fs.rm(d, { recursive: true, force: true });
  }
});

/**
 * Minimal real ZIP builder (deflate compression + valid Central Directory + EOCD)
 * to generate genuine OOXML .xlsx files for testing without external deps.
 */
function buildZipBuffer(entries: Array<{ name: string; content: string | Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf-8');
    const rawBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, 'utf-8');
    const compressed = zlib.deflateRawSync(rawBuf);

    // Local File Header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0, 6); // flags
    lfh.writeUInt16LE(8, 8); // deflate
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(0, 14); // crc (ignored by reader)
    lfh.writeUInt32LE(compressed.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, compressed);

    // Central Directory Header (46 bytes + name)
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10); // deflate
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);

    cdParts.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + compressed.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildWeChatSampleXlsx(): Buffer {
  const sharedStrings = [
    '微信支付账单明细',
    '微信昵称：[林晨]',
    '起始时间：[2026-03-01 00:00:00] 终止时间：[2026-03-31 23:59:59]',
    '----------------------微信支付账单明细列表--------------------',
    '交易时间',
    '交易类型',
    '交易对方',
    '商品',
    '收/支',
    '金额(元)',
    '支付方式',
    '当前状态',
    '交易单号',
    '商户单号',
    '备注',
    '2026-03-05 09:12:00',
    '商户消费',
    'Manner咖啡',
    '拿铁大杯',
    '支出',
    '¥25.00',
    '零钱',
    '支付成功',
    '420000202603050001',
    'm_wx_001',
    '/',
    '2026-03-08 18:30:00',
    '盒马鲜生',
    '生鲜采购 & 水果',
    '招商银行',
    '420000202603080002',
    'm_wx_002',
    '转账',
    '王总',
    '技术咨询定金',
    '收入',
    '¥5000.00',
    '已收钱',
    '420000202603100003',
    'm_wx_003',
    '首付款'
  ];

  const escapeXml = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">
${sharedStrings
  .map((str, idx) =>
    idx === 17
      ? // Test rich text <r><t> split inside <si>
        `<si><r><t>Manner</t></r><r><t>咖啡</t></r></si>`
      : `<si><t>${escapeXml(str)}</t></si>`
  )
  .join('\n')}
</sst>`;

  // Includes preamble rows, self-closing empty cells, rich text, numeric amount, and Excel serial date (46091.5 -> 2026-03-10 12:00:00)
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c></row>
    <row r="2"><c r="A2" t="s"><v>1</v></c></row>
    <row r="3"><c r="A3" t="s"><v>2</v></c></row>
    <row r="16"><c r="A16" t="s"><v>3</v></c></row>
    <row r="17">
      <c r="A17" t="s"><v>4</v></c>
      <c r="B17" t="s"><v>5</v></c>
      <c r="C17" t="s"><v>6</v></c>
      <c r="D17" t="s"><v>7</v></c>
      <c r="E17" t="s"><v>8</v></c>
      <c r="F17" t="s"><v>9</v></c>
      <c r="G17" t="s"><v>10</v></c>
      <c r="H17" t="s"><v>11</v></c>
      <c r="I17" t="s"><v>12</v></c>
      <c r="J17" t="s"><v>13</v></c>
      <c r="K17" t="s"><v>14</v></c>
    </row>
    <row r="18">
      <c r="A18" t="s"><v>15</v></c>
      <c r="B18" t="s"><v>16</v></c>
      <c r="C18" t="s"><v>17</v></c>
      <c r="D18" t="s"><v>18</v></c>
      <c r="E18" t="s"><v>19</v></c>
      <c r="F18" t="s"><v>20</v></c>
      <c r="G18" t="s"><v>21</v></c>
      <c r="H18" t="s"><v>22</v></c>
      <c r="I18" t="s"><v>23</v></c>
      <c r="J18" t="s"><v>24</v></c>
      <c r="K18" s="1"/>
    </row>
    <row r="19">
      <c r="A19" t="s"><v>26</v></c>
      <c r="B19" t="s"><v>16</v></c>
      <c r="C19" t="s"><v>27</v></c>
      <c r="D19" t="s"><v>28</v></c>
      <c r="E19" t="s"><v>19</v></c>
      <c r="F19"><v>186.5</v></c>
      <c r="G19" t="s"><v>29</v></c>
      <c r="H19" t="s"><v>22</v></c>
      <c r="I19" t="s"><v>30</v></c>
      <c r="J19" t="s"><v>31</v></c>
      <c r="K19" t="s"><v>25</v></c>
    </row>
    <row r="20">
      <c r="A20"><v>46091.5</v></c>
      <c r="B20" t="s"><v>32</v></c>
      <c r="C20" t="s"><v>33</v></c>
      <c r="D20" t="s"><v>34</v></c>
      <c r="E20" t="s"><v>35</v></c>
      <c r="F20" t="s"><v>36</v></c>
      <c r="G20" t="s"><v>21</v></c>
      <c r="H20" t="s"><v>37</v></c>
      <c r="I20" t="s"><v>38</v></c>
      <c r="J20" t="s"><v>39</v></c>
      <c r="K20" t="s"><v>40</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;

  return buildZipBuffer([
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: relsXml },
    { name: 'xl/sharedStrings.xml', content: sharedStringsXml },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml }
  ]);
}

function buildAlipayGbkCsv(): Buffer {
  const gbk = (hex: string) => Buffer.from(hex.replace(/\s+/g, ''), 'hex');
  return Buffer.concat([
    gbk('D6A7B8B6B1A6'), // 支付宝
    Buffer.from(' CSV Export Preamble\r\n-----------------------------------\r\n', 'ascii'),
    gbk('BDBBD2D7CAB1BCE4'),
    Buffer.from(','), // 交易时间
    gbk('BDBBD2D7B7D6C0E0'),
    Buffer.from(','), // 交易分类
    gbk('BDBBD2D7B6D4B7BD'),
    Buffer.from(','), // 交易对方
    gbk('C9CCC6B7CBB5C3F7'),
    Buffer.from(','), // 商品说明
    gbk('CAD52FD6A7'),
    Buffer.from(','), // 收/支
    gbk('BDF0B6EE'),
    Buffer.from('\r\n'), // 金额
    Buffer.from('2026-03-09 13:15:00,'),
    gbk('B2CDD2FB'),
    Buffer.from(',BlueBottle,OatLatte,'),
    gbk('D6A7B3F6'),
    Buffer.from(',42.00\r\n')
  ]);
}

describe('1. Zero-Dependency WeChat Pay .xlsx Bill Parser', () => {
  it('parses WeChat Pay .xlsx with preamble, rich-text shared strings, self-closing cells, and Excel serial dates', () => {
    const xlsxBuf = buildWeChatSampleXlsx();
    const rows = parseXlsxRows(xlsxBuf);
    expect(rows.length).toBe(8);

    const parsed = parseBillXlsxBuffer('微信支付账单流水文件(20260301-20260331).xlsx', xlsxBuf);
    expect(parsed.provider).toBe('wechat-pay');
    expect(parsed.transactions).toHaveLength(3);
    expect(parsed.transactions[0]).toMatchObject({
      merchant: 'Manner咖啡',
      item: '拿铁大杯',
      direction: 'expense',
      amount: 25,
      month: '2026-03'
    });
    expect(parsed.transactions[1]).toMatchObject({
      merchant: '盒马鲜生',
      item: '生鲜采购 & 水果',
      direction: 'expense',
      amount: 186.5,
      month: '2026-03'
    });
    // Excel serial 46091.5 -> 2026-03-10T12:00:00.000Z
    expect(parsed.transactions[2]).toMatchObject({
      merchant: '王总',
      direction: 'income',
      amount: 5000,
      month: '2026-03',
      note: '首付款'
    });
    expect(parsed.transactions[2].occurredAt.startsWith('2026-03-10T12:00:00')).toBe(true);

    expect(parsed.summaries).toHaveLength(1);
    expect(parsed.summaries[0].totalExpense).toBe(211.5);
    expect(parsed.summaries[0].totalIncome).toBe(5000);
    expect(parsed.summaries[0].net).toBe(4788.5);

    const unified = parseBillFileBuffer('wechat.xlsx', xlsxBuf);
    expect(unified.transactions).toHaveLength(3);
    const docs = parseCalendarOrBillFile('wechat.xlsx', xlsxBuf);
    expect(docs.some((d) => d.sourceType === 'bill-summary')).toBe(true);
    expect(docs.filter((d) => d.sourceType === 'bill-transaction')).toHaveLength(3);
  });
});

describe('2. Shared-Master-Password Encrypted Bills Vault & AI Read Authorization', () => {
  it('encrypts bills with the same Vault master password, deduplicates, rotates password atomically, and enforces user AI authorization', async () => {
    const spaceDir = await makeTempDir();
    let simulatedRemoteAddr = '127.0.0.1';
    const vaultManager = createVaultSessionManager(spaceDir, {
      scryptParams: { N: 16_384, r: 8, p: 1 }
    });

    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      void handleVaultApiRequest({
        req,
        res,
        pathname: url.pathname,
        method: req.method,
        searchParams: url.searchParams,
        vaultManager,
        resolveRemoteAddress: () => simulatedRemoteAddr
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    activeServers.push(server);
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const api = async (
      endpoint: string,
      opts?: { method?: string; token?: string; body?: unknown }
    ) => {
      const headers: Record<string, string> = {};
      if (opts?.token) headers['X-CZero-Vault-Token'] = opts.token;
      if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await fetch(`${baseUrl}${endpoint}`, {
        method: opts?.method ?? 'GET',
        headers,
        body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    };

    // 1. Initialize vault with master password P1 & store a top-secret API key
    const P1 = 'Unified-Master-Key!2026';
    const initRes = await api('/api/vault/init', {
      method: 'POST',
      body: { masterPassword: P1, autoLockMinutes: 10 }
    });
    expect(initRes.status).toBe(200);
    let token = String(initRes.json.sessionToken);

    const secretMarker = `sk-top-secret-${crypto.randomBytes(6).toString('hex')}`;
    const createSecret = await api('/api/vault/entries', {
      method: 'POST',
      token,
      body: { title: 'Private Key', category: 'api-key', secretValue: secretMarker }
    });
    expect(createSecret.status).toBe(201);

    // 2. Import WeChat .xlsx + Alipay GBK .csv via Base64 into encrypted bills vault
    const wechatXlsx = buildWeChatSampleXlsx();
    const alipayGbk = buildAlipayGbkCsv();
    const importRes = await api('/api/vault/bills/import', {
      method: 'POST',
      token,
      body: {
        files: [
          { name: '微信支付账单(202603).xlsx', contentBase64: wechatXlsx.toString('base64') },
          { name: 'alipay_record_202603.csv', contentBase64: alipayGbk.toString('base64') }
        ]
      }
    });
    expect(importRes.status).toBe(200);
    expect(importRes.json.addedCount).toBe(4);
    expect(importRes.json.skippedDuplicateCount).toBe(0);
    expect(importRes.json.totalTransactions).toBe(4);
    expect(importRes.json.allowAiRead).toBe(false);

    // 3. Verify bills.enc.json exists with 0600, ciphertext-only (zero plaintext leak), and zero KB files written
    const billsPath = resolveVaultBillsFilePath(spaceDir);
    const rawDiskBills = await fs.readFile(billsPath, 'utf-8');
    expect(rawDiskBills).toContain('"format": "czero-bills-vault-v1"');
    expect(rawDiskBills).toContain('"algorithm": "aes-256-gcm"');
    expect(rawDiskBills).not.toContain('Manner咖啡');
    expect(rawDiskBills).not.toContain('盒马鲜生');
    expect(rawDiskBills).not.toContain('BlueBottle');
    expect(rawDiskBills).not.toContain(P1);
    if (process.platform !== 'win32') {
      const stat = await fs.stat(billsPath);
      expect(stat.mode & 0o777).toBe(0o600);
    }

    const kbSourcesExists = await fs
      .access(path.join(spaceDir, 'kb', 'sources', 'calendar-bills'))
      .then(() => true)
      .catch(() => false);
    expect(kbSourcesExists).toBe(false);

    // 4. Re-importing same WeChat .xlsx deduplicates cleanly
    // A local scan exposes an opaque, single-use selection. Only the unlocked vault reads it.
    const inbox = path.join(spaceDir, 'inbox', 'calendar-bills');
    await fs.mkdir(inbox, { recursive: true });
    await fs.writeFile(path.join(inbox, '微信支付账单.xlsx'), wechatXlsx);
    const settings = { discoverExports: false };
    const scan = await calendarBillsAdapter.testConnection(settings, {}, { spaceDir });
    expect(scan.details).toMatchObject({ billCount: 1, totalMatched: 0 });
    const body = { scanId: scan.details?.billScanId };
    const localApi = '/api/vault/bills/import-local';
    expect((await api(localApi, { method: 'POST', body })).status).toBe(401);
    const localRes = await api(localApi, { method: 'POST', token, body });
    expect(localRes.status).toBe(200);
    expect(localRes.json.skippedDuplicateCount).toBe(3);
    expect((await api(localApi, { method: 'POST', token, body })).status).toBe(409);
    const sync = await calendarBillsAdapter.sync(settings, {}, {}, { spaceDir, mode: 'incremental' });
    expect(sync.documents).toHaveLength(0);

    const dupRes = await api('/api/vault/bills/import', {
      method: 'POST',
      token,
      body: {
        files: [{ name: '微信支付账单(202603).xlsx', contentBase64: wechatXlsx.toString('base64') }]
      }
    });
    expect(dupRes.status).toBe(200);
    expect(dupRes.json.addedCount).toBe(0);
    expect(dupRes.json.skippedDuplicateCount).toBe(3);

    // Rejects .zip with clear guidance
    const zipErr = await api('/api/vault/bills/import', {
      method: 'POST',
      token,
      body: {
        files: [{ name: '微信支付账单.zip', contentBase64: Buffer.from('PK').toString('base64') }]
      }
    });
    expect(zipErr.status).toBe(400);
    expect(JSON.stringify(zipErr.json)).toContain('解压密码');

    // 5. Verify AI read policy: OFF by default -> null context
    expect(vaultManager.getAuthorizedAiBillsContext(token, '咖啡')).toBeNull();

    // Turn ON AI read authorization -> returns financial summary & matching tx, NEVER leaks Vault secret
    const enableAi = await api('/api/vault/bills/ai-policy', {
      method: 'PATCH',
      token,
      body: { allowAiRead: true }
    });
    expect(enableAi.status).toBe(200);
    expect(enableAi.json.allowAiRead).toBe(true);

    const aiCtx = vaultManager.getAuthorizedAiBillsContext(token, '3月咖啡花了多少');
    expect(aiCtx).toBeTruthy();
    expect(aiCtx).toContain('Manner咖啡');
    expect(aiCtx).toContain('253.50'); // 211.50 + 42.00
    expect(aiCtx).not.toContain(secretMarker);

    // Wrong or missing session token NEVER gets AI bill context
    expect(vaultManager.getAuthorizedAiBillsContext('forged-token', '咖啡')).toBeNull();
    expect(vaultManager.getAuthorizedAiBillsContext(null, '咖啡')).toBeNull();

    // 6. Lock vault -> API blocked AND AI context immediately revoked
    await api('/api/vault/lock', { method: 'POST', token, body: {} });
    expect(vaultManager.getAuthorizedAiBillsContext(token, '咖啡')).toBeNull();
    const lockedGet = await api('/api/vault/bills', { token });
    expect(lockedGet.status).toBe(401);

    // 7. Unlock with the SAME master password P1 -> restores BOTH secrets and bills + allowAiRead=true
    const unlockP1 = await api('/api/vault/unlock', {
      method: 'POST',
      body: { masterPassword: P1 }
    });
    expect(unlockP1.status).toBe(200);
    token = String(unlockP1.json.sessionToken);

    const overview = await api('/api/vault/bills?month=2026-03', { token });
    expect(overview.status).toBe(200);
    expect(overview.json.totalTransactions).toBe(4);
    expect(overview.json.totalExpense).toBe(253.5);
    expect(overview.json.totalIncome).toBe(5000);
    expect(overview.json.allowAiRead).toBe(true);

    // Toggle AI read OFF -> immediately blocks AI context
    const disableAi = await api('/api/vault/bills/ai-policy', {
      method: 'PATCH',
      token,
      body: { allowAiRead: false }
    });
    expect(disableAi.status).toBe(200);
    expect(vaultManager.getAuthorizedAiBillsContext(token, '咖啡')).toBeNull();

    // 8. Change master password P1 -> P2 -> atomically re-encrypts vault.enc.json AND bills.enc.json
    const P2 = 'Rotated-Master-Key!2027';
    const changeRes = await api('/api/vault/change-password', {
      method: 'POST',
      token,
      body: { currentPassword: P1, newPassword: P2 }
    });
    expect(changeRes.status).toBe(200);
    token = String(changeRes.json.sessionToken);

    await api('/api/vault/lock', { method: 'POST', token, body: {} });

    // Old password P1 fails
    const failOld = await api('/api/vault/unlock', {
      method: 'POST',
      body: { masterPassword: P1 }
    });
    expect(failOld.status).toBe(401);

    // New password P2 unlocks BOTH secrets and encrypted bills
    const unlockP2 = await api('/api/vault/unlock', {
      method: 'POST',
      body: { masterPassword: P2 }
    });
    expect(unlockP2.status).toBe(200);
    token = String(unlockP2.json.sessionToken);

    const afterRotateBills = await api('/api/vault/bills', { token });
    expect(afterRotateBills.status).toBe(200);
    expect(afterRotateBills.json.totalTransactions).toBe(4);

    // 9. Delete one import batch & clear remaining
    const batches = afterRotateBills.json.imports as Array<{ id: string; filename: string }>;
    const alipayBatch = batches.find((b) => b.filename.includes('alipay'));
    expect(alipayBatch).toBeTruthy();

    const delBatch = await api(`/api/vault/bills/imports/${alipayBatch!.id}`, {
      method: 'DELETE',
      token
    });
    expect(delBatch.status).toBe(200);
    expect(delBatch.json.removedTransactions).toBe(1);
    expect(delBatch.json.totalTransactions).toBe(3);

    const clearAll = await api('/api/vault/bills', { method: 'DELETE', token });
    expect(clearAll.status).toBe(200);
    expect(clearAll.json.clearedTransactions).toBe(3);

    // 10. Private LAN works when enabled, blocked when LAN policy disabled, public IP always blocked
    simulatedRemoteAddr = '192.168.1.88';
    const lanAllowed = await api('/api/vault/bills', { token });
    expect(lanAllowed.status).toBe(200);

    await vaultManager.setLanAccessPolicy(false);
    const lanDisabled = await api('/api/vault/bills', { token });
    expect(lanDisabled.status).toBe(403);
    expect((lanDisabled.json.error as { code?: string })?.code).toBe('VAULT_LAN_DISABLED');
    await vaultManager.setLanAccessPolicy(true);

    simulatedRemoteAddr = '203.0.113.88';
    const publicBlocked = await api('/api/vault/bills', { token });
    expect(publicBlocked.status).toBe(403);
    simulatedRemoteAddr = '127.0.0.1';

    vaultManager.lockAndZero('test-done');
  });

  it('physically isolates bills.enc.json from connectors, snapshots, watcher, agent-logs, and audits permissions in doctor', async () => {
    const spaceDir = await makeTempDir();
    const vaultManager = createVaultSessionManager(spaceDir, {
      scryptParams: { N: 16_384, r: 8, p: 1 }
    });
    const init = await vaultManager.initialize({ masterPassword: 'Isolation-Bills!2026' });
    await vaultManager.importBillFiles(init.sessionToken, [
      { filename: 'wechat.xlsx', content: buildWeChatSampleXlsx() }
    ]);
    vaultManager.lockAndZero('done');

    expect(isBackupExcludedEntry('bills.enc.json', '.vault/bills.enc.json')).toBe(true);
    expect(isIgnoredWatchPath(path.join(spaceDir, '.vault', 'bills.enc.json'))).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/test/my-space/.vault/bills.enc.json')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/test/backup.bills.enc.json')).toBe(true);

    // local-docs skips stray bills.enc.json too
    const docsDir = await makeTempDir();
    await fs.writeFile(path.join(docsDir, 'bills.enc.json'), '{"format":"czero-bills-vault-v1"}');
    await fs.writeFile(path.join(docsDir, 'normal.md'), '# 正常文档\n内容');
    const syncOut = await localDocsAdapter.sync(
      { directories: [docsDir] },
      {},
      {},
      { spaceDir, connectorId: 'local-docs', mode: 'full', now: new Date() }
    );
    expect(syncOut.documents.map((d) => d.title)).toEqual(['正常文档']);

    // doctor audits bills.enc.json permissions (stat-only)
    if (process.platform !== 'win32') {
      await fs.mkdir(path.join(spaceDir, 'kb', 'sources'), { recursive: true });
      await fs.mkdir(path.join(spaceDir, 'connectors'), { recursive: true });
      await fs.mkdir(path.join(spaceDir, 'inbox', 'chat-stream'), { recursive: true });
      await fs.mkdir(path.join(spaceDir, '.secrets'), { recursive: true, mode: 0o700 });
      await fs.chmod(path.join(spaceDir, '.secrets'), 0o700);
      await fs.writeFile(path.join(spaceDir, 'profile.json'), '{}');
      await fs.writeFile(path.join(spaceDir, 'layout.json'), '{}');

      const billsPath = resolveVaultBillsFilePath(spaceDir);
      const vaultPath = resolveVaultFilePath(spaceDir);
      expect(await fs.stat(vaultPath)).toBeTruthy();

      await fs.chmod(billsPath, 0o644);
      const warnReport = await runDoctor({
        spaceDir,
        portProbeFn: async (port) => ({ port, state: 'free', url: `http://127.0.0.1:${port}` })
      });
      const secCheck = warnReport.checks.find((c) => c.id === 'space-and-secrets');
      expect(secCheck?.status).toBe('warn');
      expect(secCheck?.summary).toContain('bills.enc.json');
      expect(secCheck?.fixCommand).toContain('chmod 600');
    }
  });
});
