import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorkbenchMcpServer } from '../core/mcp-server/index.js';
import { resolveRepoRoot } from '../core/schema/index.js';
import { createWorkbenchServer, type WorkbenchServerHandle } from '../core/server/app.js';
import { resetWorkbenchSpace } from '../core/server/space-reset.js';
import { VAULT_SESSION_HEADER } from '../core/server/vault-routes.js';
import { resolveVaultFilePath } from '../core/vault/index.js';

const REPO_ROOT = resolveRepoRoot(import.meta.url);
const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];

async function makeTempSpace(prefix = 'czero-privacy-iso-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close().catch(() => undefined);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Live Server LAN/Loopback Boundary, Vault Isolation & Pack Icons', () => {
  it('enforces loopback-only on vault & sensitive host routes, keeps LAN desk routes working, and isolates vault from /api/workbench & SSE', async () => {
    const spaceDir = await makeTempSpace();
    let simulatedRemoteIp: string | undefined = '127.0.0.1';

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      debounceMs: 30,
      resolveRemoteAddress: (req) => simulatedRemoteIp ?? req.socket.remoteAddress
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Seed a valid raster pack icon so we can verify LAN mobile access to /api/pack-icons/:filename
    const packIconsDir = path.join(spaceDir, 'assets', 'pack-icons');
    await fs.mkdir(packIconsDir, { recursive: true });
    await fs.writeFile(path.join(packIconsDir, 'hobby-photo.png'), VALID_1X1_PNG);

    // Subscribe to /api/events SSE to prove vault writes NEVER broadcast over SSE
    const sseEvents: string[] = [];
    const sseAbort = new AbortController();
    const ssePromise = fetch(`${baseUrl}/api/events`, { signal: sseAbort.signal })
      .then(async (res) => {
        const reader = res.body?.getReader();
        if (!reader) return;
        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseEvents.push(decoder.decode(value, { stream: true }));
        }
      })
      .catch(() => undefined);

    // Give SSE connection a moment to attach
    await new Promise((r) => setTimeout(r, 60));

    // 1. Vault works on loopback & writes encrypted file cleanly
    const initRes = await fetch(`${baseUrl}/api/vault/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: 'Live-Server-Vault!2026', autoLockMinutes: 10 })
    });
    expect(initRes.status).toBe(200);
    const { sessionToken } = (await initRes.json()) as { sessionToken: string };

    const addSecretRes = await fetch(`${baseUrl}/api/vault/entries`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [VAULT_SESSION_HEADER]: sessionToken
      },
      body: JSON.stringify({
        title: 'Anthropic Prod Key',
        category: 'api-key',
        secretValue: 'sk-ant-ULTRA-PRIVATE-9999'
      })
    });
    expect(addSecretRes.status).toBe(201);

    // Cross-site request to vault rejected even from loopback
    const crossSiteVault = await fetch(`${baseUrl}/api/vault/status`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' }
    });
    expect(crossSiteVault.status).toBe(403);

    // /api/system/check-path rejects .vault and .secrets even on loopback
    const checkVaultPath = await fetch(`${baseUrl}/api/system/check-path`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: path.join(spaceDir, '.vault') })
    });
    expect(checkVaultPath.status).toBe(403);

    // Wait past watcher debounce and confirm ZERO vault data appeared in SSE or /api/workbench
    await new Promise((r) => setTimeout(r, 140));
    sseAbort.abort();
    await ssePromise;
    const allSseText = sseEvents.join('');
    expect(allSseText).not.toContain('.vault');
    expect(allSseText).not.toContain('vault.enc.json');
    expect(allSseText).not.toContain('Anthropic Prod Key');
    expect(allSseText).not.toContain('sk-ant-ULTRA-PRIVATE-9999');

    const wbRes = await fetch(`${baseUrl}/api/workbench`);
    expect(wbRes.status).toBe(200);
    const wbText = await wbRes.text();
    expect(wbText).not.toContain('Anthropic Prod Key');
    expect(wbText).not.toContain('sk-ant-ULTRA-PRIVATE-9999');
    expect(wbText).not.toContain('.vault');

    // 2. Simulate private LAN mobile client (192.168.1.99)
    simulatedRemoteIp = '192.168.1.99';

    // Core workspace, KB, MCP, chat, Feishu status, and Vault MUST work seamlessly on private LAN
    const allowedLanGetPaths = [
      '/api/health',
      '/api/workbench',
      '/api/vault/status',
      '/api/vault/lan-policy',
      '/api/kb/stats',
      '/api/kb/recent',
      '/api/kb/search?q=test',
      '/api/chat/sessions',
      '/api/mcp-configs',
      '/api/sync/feishu/status'
    ];
    for (const p of allowedLanGetPaths) {
      const res = await fetch(`${baseUrl}${p}`);
      expect(res.status, `GET ${p} must work on private LAN`).toBe(200);
    }

    // Multi-device Vault sync: phone unlocks independently without kicking desktop session off
    const lanUnlockRes = await fetch(`${baseUrl}/api/vault/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: 'Live-Server-Vault!2026' })
    });
    expect(lanUnlockRes.status).toBe(200);
    const { sessionToken: lanVaultToken } = (await lanUnlockRes.json()) as { sessionToken: string };
    expect(lanVaultToken).not.toBe(sessionToken);

    const lanEntriesRes = await fetch(`${baseUrl}/api/vault/entries`, {
      headers: { [VAULT_SESSION_HEADER]: lanVaultToken }
    });
    expect(lanEntriesRes.status).toBe(200);
    const lanEntriesJson = (await lanEntriesRes.json()) as { entries: Array<{ title: string }> };
    expect(lanEntriesJson.entries.map((e) => e.title)).toContain('Anthropic Prod Key');

    // Desktop's own vault session stays active concurrently
    simulatedRemoteIp = '127.0.0.1';
    const desktopEntriesRes = await fetch(`${baseUrl}/api/vault/entries`, {
      headers: { [VAULT_SESSION_HEADER]: sessionToken }
    });
    expect(desktopEntriesRes.status).toBe(200);

    // Desktop disables LAN Vault access -> phone immediately receives 403 VAULT_LAN_DISABLED & cannot re-enable
    const disableLanVaultRes = await fetch(`${baseUrl}/api/vault/lan-policy`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowLanAccess: false })
    });
    expect(disableLanVaultRes.status).toBe(200);

    simulatedRemoteIp = '192.168.1.99';
    const blockedLanVaultRes = await fetch(`${baseUrl}/api/vault/status`);
    expect(blockedLanVaultRes.status).toBe(403);
    expect(((await blockedLanVaultRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      'VAULT_LAN_DISABLED'
    );

    const lanCannotReenable = await fetch(`${baseUrl}/api/vault/lan-policy`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowLanAccess: true })
    });
    expect(lanCannotReenable.status).toBe(403);
    expect(((await lanCannotReenable.json()) as { error?: { code?: string } }).error?.code).toBe(
      'LOOPBACK_ONLY'
    );

    // Desktop's own loopback vault session STILL works even after LAN sessions were revoked
    simulatedRemoteIp = '127.0.0.1';
    const desktopStillOk = await fetch(`${baseUrl}/api/vault/entries`, {
      headers: { [VAULT_SESSION_HEADER]: sessionToken }
    });
    expect(desktopStillOk.status).toBe(200);

    // Re-enable LAN Vault access -> previous revoked LAN token stays invalidated (must unlock again)
    await fetch(`${baseUrl}/api/vault/lan-policy`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowLanAccess: true })
    });
    simulatedRemoteIp = '192.168.1.99';
    const oldLanTokenRejected = await fetch(`${baseUrl}/api/vault/entries`, {
      headers: { [VAULT_SESSION_HEADER]: lanVaultToken }
    });
    expect(oldLanTokenRejected.status).toBe(401);

    // 3. Public / external internet IP (203.0.113.99) MUST STILL be strictly blocked on all protected routes!
    simulatedRemoteIp = '203.0.113.99';
    const publicBlockedCases: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'GET', path: '/api/vault/status' },
      { method: 'GET', path: '/api/kb/search?q=test' },
      { method: 'GET', path: '/api/kb/stats' },
      { method: 'GET', path: '/api/kb/recent' },
      { method: 'POST', path: '/api/agents/link', body: { agentId: 'codex' } },
      { method: 'PATCH', path: '/api/agents/preferences', body: { defaultThinkingDepth: 'high' } },
      { method: 'GET', path: '/api/chat/sessions' },
      { method: 'POST', path: '/api/chat/stream', body: { adapterId: 'codex', message: 'hi' } },
      { method: 'POST', path: '/api/system/check-path', body: { path: '~' } },
      { method: 'GET', path: '/api/system/common-dirs' },
      { method: 'GET', path: '/api/onboarding/discovery' },
      { method: 'GET', path: '/api/mcp-configs' },
      { method: 'POST', path: '/api/space/reset', body: { mode: 'clean-start' } },
      { method: 'POST', path: '/api/connectors/local-docs/config', body: { settings: { directories: ['~'] } } },
      { method: 'POST', path: '/api/connectors/local-docs/sync', body: { mode: 'incremental' } },
      { method: 'GET', path: '/api/sync/feishu/status' }
    ];

    for (const tc of publicBlockedCases) {
      const res = await fetch(`${baseUrl}${tc.path}`, {
        method: tc.method,
        headers: tc.body ? { 'Content-Type': 'application/json' } : undefined,
        body: tc.body ? JSON.stringify(tc.body) : undefined
      });
      expect(res.status, `${tc.method} ${tc.path} must be 403 for public IP`).toBe(403);
      const json = (await res.json()) as { error?: { code?: string } };
      expect(json.error?.code).toBe('LAN_ONLY');
    }

    // 4. Mobile LAN desk routes MUST continue working seamlessly!
    // First create a real checklist item on the blank space so LAN toggle has a valid target
    simulatedRemoteIp = '127.0.0.1';
    const seedTaskRes = await fetch(`${baseUrl}/api/cards/upsert`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        packId: 'core-focus',
        cardId: 'today-top3',
        operation: 'append',
        payload: {
          groupId: 'todo',
          items: [{ id: 'focus-1', text: '局域网勾选验证项', checked: false, priority: 'normal' }]
        }
      })
    });
    expect(seedTaskRes.status).toBe(200);

    simulatedRemoteIp = '192.168.1.99';
    const lanHealth = await fetch(`${baseUrl}/api/health`);
    expect(lanHealth.status).toBe(200);

    const lanWorkbench = await fetch(`${baseUrl}/api/workbench`);
    expect(lanWorkbench.status).toBe(200);

    const lanIcon = await fetch(`${baseUrl}/api/pack-icons/hobby-photo.png`);
    expect(lanIcon.status).toBe(200);
    expect(lanIcon.headers.get('content-type')).toBe('image/png');

    const lanToggle = await fetch(`${baseUrl}/api/checklist/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        packId: 'core-focus',
        cardId: 'today-top3',
        itemId: 'focus-1'
      })
    });
    expect(lanToggle.status).toBe(200);
  });
});

describe('MCP Privacy Guardrails, On-Demand KB Reading & Custom Pack Icon Validation', () => {
  it('exposes zero vault tools, keeps kb_search compact & kb_get_doc chunk-scoped by default, blocks .vault in connector_configure, and validates iconAsset', async () => {
    const spaceDir = await makeTempSpace();
    const mcp = createWorkbenchMcpServer({ repoRoot: REPO_ROOT, spaceDir });
    const client = new Client({ name: 'privacy-test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([mcp.server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      // 1. ZERO vault tools registered on MCP server
      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name);
      expect(toolNames.some((n) => n.toLowerCase().includes('vault'))).toBe(false);

      // 2. Seed a multi-chunk KB doc via local KB
      const kb = mcp.context.getKnowledgeBase!();
      const longBody = Array.from(
        { length: 4 },
        (_, i) => `## 阶段 ${i + 1}\n\n这里记录了极光计划第 ${i + 1} 阶段的详细研发复盘与客户反馈。`.repeat(12)
      ).join('\n\n');
      const up = await kb.upsertDocuments([
        {
          connectorId: 'local-docs',
          sourceType: 'local-markdown',
          externalId: 'aurora-plan.md',
          title: '极光计划阶段复盘',
          occurredAt: '2026-12-28T10:00:00.000Z',
          content: longBody
        }
      ]);
      const docId = up.docIds[0];

      // 3. kb_search omits rawText and canonicalPath by default
      const searchDefault = await client.callTool({
        name: 'kb_search',
        arguments: { query: '极光计划', limit: 3 }
      });
      expect(searchDefault.isError).toBeFalsy();
      const searchJson = JSON.parse(
        (searchDefault.content as Array<{ text: string }>)[0].text
      ) as { hits: Array<Record<string, unknown>> };
      expect(searchJson.hits.length).toBeGreaterThanOrEqual(1);
      expect(searchJson.hits[0].snippet).toContain('<mark>');
      expect(searchJson.hits[0].rawText).toBeUndefined();
      expect(searchJson.hits[0].canonicalPath).toBeUndefined();

      // Opt-in includeRawText: true restores rawText
      const searchRaw = await client.callTool({
        name: 'kb_search',
        arguments: { query: '极光计划', limit: 3, includeRawText: true }
      });
      const searchRawJson = JSON.parse(
        (searchRaw.content as Array<{ text: string }>)[0].text
      ) as { hits: Array<Record<string, unknown>> };
      expect(typeof searchRawJson.hits[0].rawText).toBe('string');

      // 4. kb_get_doc with chunkRange omits full content by default (strict on-demand chunk reading)
      const docChunkOnly = await client.callTool({
        name: 'kb_get_doc',
        arguments: { docId, chunkRange: [0, 0] }
      });
      expect(docChunkOnly.isError).toBeFalsy();
      const docChunkJson = JSON.parse(
        (docChunkOnly.content as Array<{ text: string }>)[0].text
      ) as { content: string; chunks: Array<{ rawText: string }> };
      expect(docChunkJson.chunks).toHaveLength(1);
      expect(docChunkJson.chunks[0].rawText).toContain('极光计划');
      expect(docChunkJson.content).toBe('');

      // Explicit includeContent: true returns full canonical content
      const docFull = await client.callTool({
        name: 'kb_get_doc',
        arguments: { docId, chunkRange: [0, 0], includeContent: true }
      });
      const docFullJson = JSON.parse(
        (docFull.content as Array<{ text: string }>)[0].text
      ) as { content: string };
      expect(docFullJson.content).toContain('阶段 4');

      // 5. connector_configure rejects .vault paths
      const badCfg = await client.callTool({
        name: 'connector_configure',
        arguments: {
          connectorId: 'local-docs',
          settings: { directories: [path.join(spaceDir, '.vault')] }
        }
      });
      expect(badCfg.isError).toBe(true);
      const badCfgJson = JSON.parse(
        (badCfg.content as Array<{ text: string }>)[0].text
      ) as { code: string };
      expect(badCfgJson.code).toBe('SECURITY_ERROR');

      // 6. workbench_create_custom_pack validates iconAsset and normalizes emoji icon
      const missingAsset = await client.callTool({
        name: 'workbench_create_custom_pack',
        arguments: {
          id: 'hobby-film',
          name: '胶片暗房',
          icon: '📷',
          iconAsset: 'hobby-film.png',
          description: '胶片拍摄与冲洗记录',
          cards: [
            {
              id: 'film-rolls',
              title: '胶卷库存',
              mold: 'checklist-card',
              initialData: {
                title: '胶卷库存',
                groups: [{ id: 'g1', label: '135', items: [] }]
              }
            }
          ]
        }
      });
      expect(missingAsset.isError).toBe(true);
      const missingJson = JSON.parse(
        (missingAsset.content as Array<{ text: string }>)[0].text
      ) as { code: string };
      expect(missingJson.code).toBe('ASSET_NOT_FOUND');

      // Save valid PNG into my-space/assets/pack-icons/ and retry -> succeeds with normalized icon + iconAsset
      const iconsDir = path.join(spaceDir, 'assets', 'pack-icons');
      await fs.mkdir(iconsDir, { recursive: true });
      await fs.writeFile(path.join(iconsDir, 'hobby-film.png'), VALID_1X1_PNG);

      const createdPack = await client.callTool({
        name: 'workbench_create_custom_pack',
        arguments: {
          id: 'hobby-film',
          name: '胶片暗房',
          icon: '📷',
          iconAsset: 'hobby-film.png',
          description: '胶片拍摄与冲洗记录',
          cards: [
            {
              id: 'film-rolls',
              title: '胶卷库存',
              mold: 'checklist-card',
              initialData: {
                title: '胶卷库存',
                groups: [{ id: 'g1', label: '135', items: [] }]
              }
            }
          ]
        }
      });
      expect(createdPack.isError).toBeFalsy();
      const createdJson = JSON.parse(
        (createdPack.content as Array<{ text: string }>)[0].text
      ) as { manifest: { icon: string; iconAsset?: string } };
      expect(createdJson.manifest.icon).toBe('photography');
      expect(createdJson.manifest.iconAsset).toBe('hobby-film.png');

      // workbench_get_context & workbench_list_catalog expose iconAsset & iconSystem
      const ctxRes = await client.callTool({
        name: 'workbench_get_context',
        arguments: { packIds: ['hobby-film'] }
      });
      const ctxJson = JSON.parse(
        (ctxRes.content as Array<{ text: string }>)[0].text
      ) as { enabledPacks: Array<{ id: string; icon: string; iconAsset?: string }> };
      expect(ctxJson.enabledPacks[0].icon).toBe('photography');
      expect(ctxJson.enabledPacks[0].iconAsset).toBe('hobby-film.png');

      const catRes = await client.callTool({
        name: 'workbench_list_catalog',
        arguments: { section: 'all' }
      });
      const catJson = JSON.parse(
        (catRes.content as Array<{ text: string }>)[0].text
      ) as {
        packs: Array<{ id: string; iconAsset?: string }>;
        moduleDesignSpec?: { iconSystem?: { curatedIcons: unknown[] } };
      };
      expect(catJson.packs.find((p) => p.id === 'hobby-film')?.iconAsset).toBe('hobby-film.png');
      expect(catJson.moduleDesignSpec?.iconSystem?.curatedIcons.length).toBeGreaterThanOrEqual(24);
    } finally {
      await client.close().catch(() => undefined);
      await mcp.close().catch(() => undefined);
    }
  });

  it('preserves my-space/.vault/ across space-reset while clearing assets/pack-icons/', async () => {
    const spaceDir = await makeTempSpace();
    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true
    });
    activeServers.push(server);

    // Create vault & custom pack icon
    await server.vaultManager.initialize({
      masterPassword: 'Keep-Across-Reset!2026',
      autoLockMinutes: 10
    });
    const vaultBefore = await fs.readFile(resolveVaultFilePath(spaceDir), 'utf-8');

    const iconsDir = path.join(spaceDir, 'assets', 'pack-icons');
    await fs.mkdir(iconsDir, { recursive: true });
    await fs.writeFile(path.join(iconsDir, 'custom-demo.png'), VALID_1X1_PNG);

    const resetRes = await resetWorkbenchSpace({
      repoRoot: REPO_ROOT,
      spaceDir,
      kb: server.kb,
      input: { mode: 'clean-start', clearKb: true, clearChatSessions: true }
    });

    // Vault file is 100% preserved & NOT copied into backup snapshot
    const vaultAfter = await fs.readFile(resolveVaultFilePath(spaceDir), 'utf-8');
    expect(vaultAfter).toBe(vaultBefore);
    const backupEntries = await fs.readdir(resetRes.backupDir);
    expect(backupEntries).not.toContain('.vault');

    // Custom pack icons are wiped on clean-start (and backed up in snapshot)
    const remainingIcons = await fs.readdir(iconsDir);
    expect(remainingIcons).toEqual([]);
  });
});
