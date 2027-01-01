import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorkbenchMcpServer } from '../core/mcp-server/index.js';
import { resolvePluginAiWritePrompts } from '../core/prompts/plugin-ai-prompts.js';
import {
  atomicWriteJson,
  resolveRepoRoot,
  type WorkbenchSnapshot
} from '../core/schema/index.js';
import { createWorkbenchServer, type WorkbenchServerHandle } from '../core/server/index.js';
import {
  createVaultSessionManager,
  resolveVaultBillsFilePath,
  resolveVaultFilePath
} from '../core/vault/index.js';

const REPO_ROOT = resolveRepoRoot();
const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];

const SAMPLE_WECHAT_CSV = [
  '微信支付账单明细',
  '微信昵称：[林晨]',
  '起始时间：[2026-03-01 00:00:00] 终止时间：[2026-03-31 23:59:59]',
  '----------------------微信支付账单明细列表--------------------',
  '交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注',
  '2026-03-05 09:12:00,商户消费,Manner咖啡,拿铁大杯,支出,¥25.00,零钱,支付成功,420000202603050001,m_wx_001,/',
  '2026-03-08 18:30:00,餐饮美食,盒马鲜生,生鲜采购,支出,¥186.50,招商银行,支付成功,420000202603080002,m_wx_002,/',
  '2026-03-10 14:20:00,转账,王总,技术咨询定金,收入,¥5000.00,零钱,已收钱,420000202603100003,m_wx_003,首付款'
].join('\n');

async function makeTempSpace(prefix = 'czero-vault-ledger-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      await srv.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('Decoupled core-vault & core-ledger Plugins with Shared Master Password', () => {
  it('supports initializing and using core-ledger while core-vault is disabled, then lazily hydrating core-vault with the same unlocked session', async () => {
    const spaceDir = await makeTempSpace('czero-ledger-first-');
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 25
    });
    activeServers.push(server);
    const baseUrl = `http://127.0.0.1:${await server.start()}`;

    // 1. Disable core-vault while keeping core-ledger enabled
    const disableVault = await fetch(`${baseUrl}/api/plugins/core-vault`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    expect(disableVault.status).toBe(200);

    // 2. Initialize unified master password (works even when only core-ledger is enabled)
    const initRes = await fetch(`${baseUrl}/api/vault/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: 'SharedMasterPwd!2026' })
    });
    expect(initRes.status).toBe(200);
    const { sessionToken } = (await initRes.json()) as { sessionToken: string };
    expect(sessionToken).toBeTruthy();

    // 3. Vault secret endpoints are blocked with 403 PLUGIN_DISABLED while ledger works cleanly
    const blockedSecrets = await fetch(`${baseUrl}/api/vault/entries`, {
      headers: { 'x-czero-vault-token': sessionToken }
    });
    expect(blockedSecrets.status).toBe(403);
    expect(await blockedSecrets.json()).toMatchObject({
      ok: false,
      error: { code: 'PLUGIN_DISABLED' }
    });

    const importRes = await fetch(`${baseUrl}/api/ledger/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-czero-vault-token': sessionToken
      },
      body: JSON.stringify({
        files: [{ name: '微信支付账单(202603).csv', contentText: SAMPLE_WECHAT_CSV }]
      })
    });
    expect(importRes.status).toBe(200);
    expect(await importRes.json()).toMatchObject({
      ok: true,
      addedCount: 3,
      totalTransactions: 3
    });

    const overviewRes = await fetch(`${baseUrl}/api/ledger/overview`, {
      headers: { 'x-czero-vault-token': sessionToken }
    });
    expect(overviewRes.status).toBe(200);
    const overviewJson = (await overviewRes.json()) as {
      totalTransactions: number;
      totalExpense: number;
      totalIncome: number;
    };
    expect(overviewJson.totalTransactions).toBe(3);
    expect(overviewJson.totalExpense).toBeCloseTo(211.5, 2);
    expect(overviewJson.totalIncome).toBeCloseTo(5000, 2);

    // 4. Re-enable core-vault -> same unlocked session token works seamlessly without re-entering password!
    const enableVault = await fetch(`${baseUrl}/api/plugins/core-vault`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });
    expect(enableVault.status).toBe(200);

    const createSecretRes = await fetch(`${baseUrl}/api/vault/entries`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-czero-vault-token': sessionToken
      },
      body: JSON.stringify({
        title: 'Cloudflare API Key',
        category: 'api-key',
        secretValue: 'cf_secret_key_889900'
      })
    });
    expect(createSecretRes.status).toBe(201);

    const listSecrets = (await (
      await fetch(`${baseUrl}/api/vault/entries`, {
        headers: { 'x-czero-vault-token': sessionToken }
      })
    ).json()) as { entries: Array<{ title: string }> };
    expect(listSecrets.entries.map((e) => e.title)).toEqual(['Cloudflare API Key']);
  });

  it('independently gates Vault vs Ledger APIs on disable, preserves BOTH encrypted stores across master password rotation even while one plugin is disabled, and locks only when both are disabled', async () => {
    const spaceDir = await makeTempSpace('czero-decouple-rotate-');
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 25
    });
    activeServers.push(server);
    const baseUrl = `http://127.0.0.1:${await server.start()}`;

    // Initialize + populate both vault.enc.json and bills.enc.json
    const initJson = (await (
      await fetch(`${baseUrl}/api/vault/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ masterPassword: 'PasswordOne!2026' })
      })
    ).json()) as { sessionToken: string };
    let token = initJson.sessionToken;

    const addSecret = await fetch(`${baseUrl}/api/vault/entries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-czero-vault-token': token },
      body: JSON.stringify({
        title: 'OpenAI Key',
        category: 'api-key',
        secretValue: 'sk-decoupled-test-123456'
      })
    });
    expect(addSecret.status).toBe(201);

    const addBills = await fetch(`${baseUrl}/api/ledger/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-czero-vault-token': token },
      body: JSON.stringify({
        files: [{ name: '微信支付账单(202603).csv', contentText: SAMPLE_WECHAT_CSV }]
      })
    });
    expect(addBills.status).toBe(200);

    // Phase A: Disable core-vault ONLY -> change master password -> verify vault.enc.json is STILL re-encrypted & preserved!
    await fetch(`${baseUrl}/api/plugins/core-vault`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });

    const changePwdA = await fetch(`${baseUrl}/api/vault/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-czero-vault-token': token },
      body: JSON.stringify({
        currentPassword: 'PasswordOne!2026',
        newPassword: 'PasswordTwo!2026'
      })
    });
    expect(changePwdA.status).toBe(200);
    token = ((await changePwdA.json()) as { sessionToken: string }).sessionToken;

    // Re-enable core-vault -> OpenAI Key must still exist and decrypt cleanly under the new session!
    await fetch(`${baseUrl}/api/plugins/core-vault`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });
    const entriesAfterA = (await (
      await fetch(`${baseUrl}/api/vault/entries`, {
        headers: { 'x-czero-vault-token': token }
      })
    ).json()) as { entries: Array<{ id: string; title: string }> };
    expect(entriesAfterA.entries.map((e) => e.title)).toEqual(['OpenAI Key']);

    // Phase B: Disable core-ledger ONLY -> both /api/ledger/* and legacy /api/vault/bills* return 403 PLUGIN_DISABLED
    await fetch(`${baseUrl}/api/plugins/core-ledger`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });

    const blockedLedger = await fetch(`${baseUrl}/api/ledger/overview`, {
      headers: { 'x-czero-vault-token': token }
    });
    expect(blockedLedger.status).toBe(403);
    expect(await blockedLedger.json()).toMatchObject({
      ok: false,
      error: { code: 'PLUGIN_DISABLED' }
    });

    const blockedLegacyAlias = await fetch(`${baseUrl}/api/vault/bills`, {
      headers: { 'x-czero-vault-token': token }
    });
    expect(blockedLegacyAlias.status).toBe(403);
    expect(await blockedLegacyAlias.json()).toMatchObject({
      ok: false,
      error: { code: 'PLUGIN_DISABLED' }
    });

    // Vault secrets still work and changing master password while core-ledger is disabled preserves bills.enc.json!
    const vaultStillWorks = await fetch(`${baseUrl}/api/vault/entries`, {
      headers: { 'x-czero-vault-token': token }
    });
    expect(vaultStillWorks.status).toBe(200);

    const changePwdB = await fetch(`${baseUrl}/api/vault/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-czero-vault-token': token },
      body: JSON.stringify({
        currentPassword: 'PasswordTwo!2026',
        newPassword: 'PasswordThree!2026'
      })
    });
    expect(changePwdB.status).toBe(200);
    token = ((await changePwdB.json()) as { sessionToken: string }).sessionToken;

    // Re-enable core-ledger -> all 3 bills are 100% intact under PasswordThree!2026 (lazy reload with same token)
    await fetch(`${baseUrl}/api/plugins/core-ledger`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });
    const billsAfterB = (await (
      await fetch(`${baseUrl}/api/ledger/overview`, {
        headers: { 'x-czero-vault-token': token }
      })
    ).json()) as { totalTransactions: number; totalExpense: number };
    expect(billsAfterB.totalTransactions).toBe(3);
    expect(billsAfterB.totalExpense).toBeCloseTo(211.5, 2);

    // Legacy /api/vault/bills alias also returns identical overview when enabled
    const legacyBillsRes = await fetch(`${baseUrl}/api/vault/bills`, {
      headers: { 'x-czero-vault-token': token }
    });
    expect(legacyBillsRes.status).toBe(200);
    expect(await legacyBillsRes.json()).toMatchObject({
      ok: true,
      totalTransactions: 3
    });

    // Phase C: Disable BOTH core-vault and core-ledger -> shared session immediately locks!
    await fetch(`${baseUrl}/api/plugins/core-vault`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    await fetch(`${baseUrl}/api/plugins/core-ledger`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });

    const statusLocked = (await (
      await fetch(`${baseUrl}/api/vault/status`, {
        headers: { 'x-czero-vault-token': token }
      })
    ).json()) as { initialized: boolean; unlocked: boolean; hasBillsFile?: boolean };
    expect(statusLocked.initialized).toBe(true);
    expect(statusLocked.unlocked).toBe(false);
    // When core-ledger is disabled, status intentionally omits ledger metadata
    expect(statusLocked.hasBillsFile).toBeUndefined();

    // Re-enable both and verify status reports hasBillsFile=true while still locked,
    // and PasswordThree!2026 unlocks both untouched files
    await fetch(`${baseUrl}/api/plugins/core-vault`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });
    await fetch(`${baseUrl}/api/plugins/core-ledger`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });

    const statusReenabled = (await (
      await fetch(`${baseUrl}/api/vault/status`)
    ).json()) as { initialized: boolean; unlocked: boolean; hasBillsFile?: boolean };
    expect(statusReenabled.initialized).toBe(true);
    expect(statusReenabled.unlocked).toBe(false);
    expect(statusReenabled.hasBillsFile).toBe(true);

    const relogin = await fetch(`${baseUrl}/api/vault/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: 'PasswordThree!2026' })
    });
    expect(relogin.status).toBe(200);
    const finalToken = ((await relogin.json()) as { sessionToken: string }).sessionToken;
    const finalSecrets = (await (
      await fetch(`${baseUrl}/api/vault/entries`, {
        headers: { 'x-czero-vault-token': finalToken }
      })
    ).json()) as { entries: Array<{ title: string }> };
    const finalLedger = (await (
      await fetch(`${baseUrl}/api/ledger/overview`, {
        headers: { 'x-czero-vault-token': finalToken }
      })
    ).json()) as { totalTransactions: number };
    expect(finalSecrets.entries.map((e) => e.title)).toEqual(['OpenAI Key']);
    expect(finalLedger.totalTransactions).toBe(3);
  });

  it('seamlessly upgrades pre-split existing my-space/ data (auto-surfaces core-ledger on Bento without mutating layout.json or .vault/ on read)', async () => {
    const spaceDir = await makeTempSpace('czero-legacy-upgrade-');

    // 1. Seed a realistic pre-split my-space/ (no core-ledger in layout.json or plugins/state.json, existing encrypted vault + bills)
    await atomicWriteJson(path.join(spaceDir, 'profile.json'), {
      schemaVersion: '2.0.0',
      nickname: '老用户',
      greeting: '欢迎回来，老用户',
      bio: '',
      lifeTags: []
    });
    const preSplitLayout = {
      schemaVersion: '2.0.0',
      activeTheme: 'czero-editorial',
      colorMode: 'light',
      enabledPacks: ['core-focus', 'core-inbox', 'core-obsidian'],
      bentoCards: [
        { packId: 'core-focus', cardId: 'today-top3', size: '2x1', order: 0, hidden: false },
        { packId: 'core-inbox', cardId: 'quick-inbox', size: '1x1', order: 1, hidden: false },
        { packId: 'core-obsidian', cardId: 'recent-notes', size: '2x1', order: 2, hidden: false }
      ],
      packOverrides: {}
    };
    const layoutPath = path.join(spaceDir, 'layout.json');
    await atomicWriteJson(layoutPath, preSplitLayout);
    await atomicWriteJson(path.join(spaceDir, 'plugins', 'state.json'), {
      schemaVersion: '1.0.0',
      states: {
        'core-vault': { enabled: true }
      }
    });

    // Populate legacy .vault/vault.enc.json and .vault/bills.enc.json directly via manager
    const preManager = createVaultSessionManager(spaceDir);
    const { sessionToken: preToken } = await preManager.initialize({
      masterPassword: 'LegacyUserPwd!2026'
    });
    await preManager.createEntry(preToken, {
      title: '老数据密钥',
      category: 'password',
      secretValue: 'legacy-pass-999'
    });
    await preManager.importBillFiles(preToken, [
      { filename: '微信支付账单(202603).csv', content: Buffer.from(SAMPLE_WECHAT_CSV, 'utf-8') }
    ]);
    preManager.lock();

    const layoutRawBefore = await fs.readFile(layoutPath, 'utf-8');
    const vaultRawBefore = await fs.readFile(resolveVaultFilePath(spaceDir), 'utf-8');
    const billsRawBefore = await fs.readFile(resolveVaultBillsFilePath(spaceDir), 'utf-8');

    // 2. Boot workbench server against the pre-split space
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 25
    });
    activeServers.push(server);
    const baseUrl = `http://127.0.0.1:${await server.start()}`;

    const snap = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as WorkbenchSnapshot;

    // 3. core-ledger is automatically surfaced as enabled in plugins, layout.enabledPacks, AND Bento grid!
    const ledgerPlugin = snap.plugins?.find((p) => p.id === 'core-ledger');
    expect(ledgerPlugin).toMatchObject({
      id: 'core-ledger',
      enabled: true,
      effectiveNav: 'primary',
      cardCount: 1,
      effectiveWorkspace: { kind: 'builtin', builtinKey: 'local-ledger' }
    });
    expect(snap.layout.enabledPacks).toContain('core-ledger');
    expect(
      snap.layout.bentoCards.some(
        (b) => b.packId === 'core-ledger' && b.cardId === 'ledger-overview' && !b.hidden
      )
    ).toBe(true);

    // 4. Read-only snapshot MUST NOT mutate layout.json or .vault/* files on disk!
    expect(await fs.readFile(layoutPath, 'utf-8')).toBe(layoutRawBefore);
    expect(await fs.readFile(resolveVaultFilePath(spaceDir), 'utf-8')).toBe(vaultRawBefore);
    expect(await fs.readFile(resolveVaultBillsFilePath(spaceDir), 'utf-8')).toBe(billsRawBefore);

    // 5. Unlocking with existing master password decrypts BOTH legacy secrets and legacy bills losslessly
    const unlockRes = await fetch(`${baseUrl}/api/vault/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: 'LegacyUserPwd!2026' })
    });
    expect(unlockRes.status).toBe(200);
    const { sessionToken } = (await unlockRes.json()) as { sessionToken: string };

    const entries = (await (
      await fetch(`${baseUrl}/api/vault/entries`, {
        headers: { 'x-czero-vault-token': sessionToken }
      })
    ).json()) as { entries: Array<{ title: string }> };
    const overview = (await (
      await fetch(`${baseUrl}/api/ledger/overview`, {
        headers: { 'x-czero-vault-token': sessionToken }
      })
    ).json()) as { totalTransactions: number };
    expect(entries.entries.map((e) => e.title)).toEqual(['老数据密钥']);
    expect(overview.totalTransactions).toBe(3);

    // 6. Explicitly disabling core-ledger hides it cleanly on subsequent snapshots
    const disableRes = await fetch(`${baseUrl}/api/plugins/core-ledger`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    expect(disableRes.status).toBe(200);
    const snapAfterDisable = (await (
      await fetch(`${baseUrl}/api/workbench`)
    ).json()) as WorkbenchSnapshot;
    expect(snapAfterDisable.plugins?.find((p) => p.id === 'core-ledger')?.enabled).toBe(false);
    expect(snapAfterDisable.layout.enabledPacks).not.toContain('core-ledger');
  });

  it('enforces strict AI/MCP/Ingest isolation for core-ledger and core-vault', async () => {
    const spaceDir = await makeTempSpace('czero-ledger-isolation-');
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 25
    });
    activeServers.push(server);
    const baseUrl = `http://127.0.0.1:${await server.start()}`;

    // 1. Official core-ledger cannot be deleted or issued an ingest token
    const delRes = await fetch(`${baseUrl}/api/plugins/core-ledger`, { method: 'DELETE' });
    expect(delRes.status).toBe(400);

    const rotateRes = await fetch(`${baseUrl}/api/plugins/core-ledger/token/rotate`, {
      method: 'POST'
    });
    expect(rotateRes.status).toBe(400);
    expect(await rotateRes.json()).toMatchObject({
      ok: false,
      error: { code: 'INGEST_NOT_SUPPORTED' }
    });

    // 2. resolvePluginAiWritePrompts blocks both encrypted local plugins
    const snap = (await (await fetch(`${baseUrl}/api/workbench`)).json()) as WorkbenchSnapshot;
    const vaultPlugin = snap.plugins!.find((p) => p.id === 'core-vault')!;
    const ledgerPlugin = snap.plugins!.find((p) => p.id === 'core-ledger')!;
    expect(resolvePluginAiWritePrompts(vaultPlugin)).toEqual([]);
    expect(resolvePluginAiWritePrompts(ledgerPlugin)).toEqual([]);

    // 3. MCP workbench_upsert_data strictly refuses writes to core-ledger and core-vault
    const { server: mcpServer } = createWorkbenchMcpServer({ repoRoot: REPO_ROOT, spaceDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'decoupling-test', version: '1.0.0' });
    await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const ledgerWrite = await client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'core-ledger',
          cardId: 'ledger-overview',
          operation: 'replace',
          payload: { title: '试图篡改', unit: '元', series: [] }
        }
      });
      expect(ledgerWrite.isError).toBe(true);
      expect(JSON.stringify(ledgerWrite.content)).toContain('VAULT_ISOLATED');

      const vaultWrite = await client.callTool({
        name: 'workbench_upsert_data',
        arguments: {
          packId: 'core-vault',
          cardId: 'any',
          operation: 'replace',
          payload: {}
        }
      });
      expect(vaultWrite.isError).toBe(true);
      expect(JSON.stringify(vaultWrite.content)).toContain('VAULT_ISOLATED');
    } finally {
      await client.close();
      await mcpServer.close();
    }
  });
});
