import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  readConnectorSecrets,
  writeConnectorSecrets
} from '../core/connectors/secrets.js';
import { resolveRepoRoot } from '../core/schema/index.js';
import { createWorkbenchServer, type WorkbenchServerHandle } from '../core/server/app.js';
import { VAULT_SESSION_HEADER } from '../core/server/vault-routes.js';
import {
  FEISHU_SYNC_SECRET_ID,
  applyCoreSnapshotBundle,
  buildCoreSnapshotBundle,
  decryptConnectorSecretsBundle,
  type FeishuSyncActionResult,
  type FeishuSyncStatusSnapshot
} from '../core/sync/index.js';

const REPO_ROOT = resolveRepoRoot(import.meta.url);

const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];

async function makeTempSpace(prefix = 'czero-feishu-sync-'): Promise<string> {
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

interface MockCloudFile {
  token: string;
  name: string;
  type: 'file' | 'folder';
  parentToken: string;
  content: Buffer;
  version: number;
  modifiedTime: string;
  url: string;
}

function createMockFeishuEnv() {
  const rootToken = 'fld_root_001';
  let seq = 1;
  let tokenEpoch = 1;
  let validAccessToken = '';
  let validRefreshToken = '';
  let forceNextAccessExpired = false;
  let failRefreshAsExpired = false;
  let refreshCallCount = 0;

  const filesByToken = new Map<string, MockCloudFile>();

  const makeJsonRes = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' }
    });

  const checkAuth = (init?: RequestInit): Response | null => {
    const headers = new Headers(init?.headers);
    const auth = headers.get('Authorization') ?? '';
    const token = auth.replace(/^Bearer\s+/i, '');
    if (forceNextAccessExpired || !validAccessToken || token !== validAccessToken) {
      forceNextAccessExpired = false;
      return makeJsonRes(401, { code: 99991677, msg: 'access token expired' });
    }
    return null;
  };

  const fetchFn: typeof fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(urlStr);
    const method = (init?.method ?? 'GET').toUpperCase();

    // 1. OAuth token exchange & refresh
    if (method === 'POST' && url.pathname === '/open-apis/authen/v2/oauth/token') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, string>;
      if (body.grant_type === 'authorization_code') {
        tokenEpoch += 1;
        validAccessToken = `u-access-token-epoch-${tokenEpoch}-abcd`;
        validRefreshToken = `rt-refresh-token-epoch-${tokenEpoch}-wxyz`;
        return makeJsonRes(200, {
          code: 0,
          access_token: validAccessToken,
          expires_in: 7200,
          refresh_token: validRefreshToken,
          refresh_token_expires_in: 604800,
          scope: 'drive:drive offline_access'
        });
      }
      if (body.grant_type === 'refresh_token') {
        refreshCallCount += 1;
        if (failRefreshAsExpired || body.refresh_token !== validRefreshToken) {
          return makeJsonRes(400, {
            code: 20037,
            error: 'invalid_grant',
            error_description: 'refresh_token expired or already used'
          });
        }
        tokenEpoch += 1;
        validAccessToken = `u-access-token-epoch-${tokenEpoch}-efgh`;
        validRefreshToken = `rt-refresh-token-epoch-${tokenEpoch}-9999`;
        return makeJsonRes(200, {
          code: 0,
          access_token: validAccessToken,
          expires_in: 7200,
          refresh_token: validRefreshToken,
          refresh_token_expires_in: 604800,
          scope: 'drive:drive offline_access'
        });
      }
    }

    // 2. User info
    if (method === 'GET' && url.pathname === '/open-apis/authen/v1/user_info') {
      const authErr = checkAuth(init);
      if (authErr) return authErr;
      return makeJsonRes(200, {
        code: 0,
        data: { name: '测试飞书用户', open_id: 'ou_test_001' }
      });
    }

    // 3. Root folder meta
    if (method === 'GET' && url.pathname === '/open-apis/drive/explorer/v2/root_folder/meta') {
      const authErr = checkAuth(init);
      if (authErr) return authErr;
      return makeJsonRes(200, {
        code: 0,
        data: { token: rootToken, id: '1001', user_id: 'u_001' }
      });
    }

    // 4. List folder files
    if (method === 'GET' && url.pathname === '/open-apis/drive/v1/files') {
      const authErr = checkAuth(init);
      if (authErr) return authErr;
      const parent = url.searchParams.get('folder_token') ?? rootToken;
      const list = Array.from(filesByToken.values())
        .filter((f) => f.parentToken === parent)
        .map((f) => ({
          token: f.token,
          name: f.name,
          type: f.type,
          parent_token: f.parentToken,
          modified_time: f.modifiedTime,
          url: f.url
        }));
      return makeJsonRes(200, { code: 0, data: { files: list, has_more: false } });
    }

    // 5. Create folder
    if (method === 'POST' && url.pathname === '/open-apis/drive/v1/files/create_folder') {
      const authErr = checkAuth(init);
      if (authErr) return authErr;
      const body = JSON.parse(String(init?.body ?? '{}')) as { folder_token: string; name: string };
      const token = `fld_sync_${seq++}`;
      const nowSec = String(Math.floor(Date.now() / 1000));
      filesByToken.set(token, {
        token,
        name: body.name,
        type: 'folder',
        parentToken: body.folder_token,
        content: Buffer.alloc(0),
        version: 1,
        modifiedTime: nowSec,
        url: `https://feishu.cn/drive/folder/${token}`
      });
      return makeJsonRes(200, {
        code: 0,
        data: { token, url: `https://feishu.cn/drive/folder/${token}` }
      });
    }

    // 6. Upload file (supports in-place overwrite via file_token)
    if (method === 'POST' && url.pathname === '/open-apis/drive/v1/files/upload_all') {
      const authErr = checkAuth(init);
      if (authErr) return authErr;
      const form = init?.body as FormData;
      const fileName = String(form.get('file_name') ?? '');
      const parentNode = String(form.get('parent_node') ?? '');
      const existingToken = form.get('file_token') ? String(form.get('file_token')) : '';
      const fileBlob = form.get('file') as Blob;
      const content = Buffer.from(await fileBlob.arrayBuffer());
      const nowSec = String(Math.floor(Date.now() / 1000));

      if (existingToken && filesByToken.has(existingToken)) {
        const cur = filesByToken.get(existingToken)!;
        cur.content = content;
        cur.name = fileName;
        cur.version += 1;
        cur.modifiedTime = nowSec;
        return makeJsonRes(200, {
          code: 0,
          data: { file_token: existingToken, version: String(cur.version) }
        });
      }

      const token = `box_file_${seq++}`;
      filesByToken.set(token, {
        token,
        name: fileName,
        type: 'file',
        parentToken: parentNode,
        content,
        version: 1,
        modifiedTime: nowSec,
        url: `https://feishu.cn/file/${token}`
      });
      return makeJsonRes(200, {
        code: 0,
        data: { file_token: token, version: '1' }
      });
    }

    // 7. Download file (supports Range: bytes=0-0 size probe)
    const dlMatch = /^\/open-apis\/drive\/v1\/files\/([^/]+)\/download$/.exec(url.pathname);
    if (method === 'GET' && dlMatch) {
      const authErr = checkAuth(init);
      if (authErr) return authErr;
      const token = decodeURIComponent(dlMatch[1]);
      const entry = filesByToken.get(token);
      if (!entry) {
        return makeJsonRes(404, { code: 1061007, msg: 'file not found' });
      }
      const headers = new Headers(init?.headers);
      if (headers.get('Range') === 'bytes=0-0') {
        const firstByte = new Uint8Array(entry.content.subarray(0, 1));
        return new Response(firstByte, {
          status: 206,
          headers: {
            'Content-Range': `bytes 0-0/${entry.content.length}`,
            'Content-Length': '1'
          }
        });
      }
      const bodyBytes = new Uint8Array(entry.content.byteLength);
      bodyBytes.set(entry.content);
      return new Response(bodyBytes, {
        status: 200,
        headers: { 'Content-Length': String(entry.content.length) }
      });
    }

    return makeJsonRes(404, { code: 404, msg: `Mock unhandled route: ${method} ${url.pathname}` });
  };

  return {
    fetchFn,
    filesByToken,
    getRefreshCallCount: () => refreshCallCount,
    getValidAccessToken: () => validAccessToken,
    getValidRefreshToken: () => validRefreshToken,
    expireNextAccessCall: () => {
      forceNextAccessExpired = true;
    },
    expireRefreshToken: () => {
      failRefreshAsExpired = true;
    },
    resetRefreshFailure: () => {
      failRefreshAsExpired = false;
    }
  };
}

async function authorizeServer(baseUrl: string): Promise<FeishuSyncStatusSnapshot> {
  const cfgRes = await fetch(`${baseUrl}/api/sync/feishu/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      appId: 'cli_test_feishu_001',
      appSecret: 'sec_super_secret_feishu_999',
      folderName: 'C-Zero 测试同步',
      planQuotaGb: 15,
      autoSync: false,
      autoRefreshToken: true,
      syncScopes: {
        core: true,
        chatSessions: true,
        vault: true,
        encryptedSecrets: true,
        kbSources: true
      }
    })
  });
  expect(cfgRes.status).toBe(200);

  const startRes = await fetch(`${baseUrl}/api/sync/feishu/oauth/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}'
  });
  expect(startRes.status).toBe(200);
  const started = (await startRes.json()) as {
    authorizeUrl: string;
    state: string;
    redirectUri: string;
  };
  expect(started.authorizeUrl).toContain('drive%3Adrive+offline_access');
  expect(started.redirectUri).toContain('/api/sync/feishu/oauth/callback');

  // Simulate browser redirect back from accounts.feishu.cn (carries Sec-Fetch-Site: cross-site)
  const cbRes = await fetch(
    `${baseUrl}/api/sync/feishu/oauth/callback?code=mock_auth_code_123&state=${encodeURIComponent(started.state)}`,
    {
      headers: { 'Sec-Fetch-Site': 'cross-site' }
    }
  );
  expect(cbRes.status).toBe(200);
  const cbHtml = await cbRes.text();
  expect(cbHtml).toContain('飞书云空间已连接');
  expect(cbHtml).toContain('/#feishu-sync');

  const statusRes = await fetch(`${baseUrl}/api/sync/feishu/status`);
  expect(statusRes.status).toBe(200);
  return (await statusRes.json()) as FeishuSyncStatusSnapshot;
}

describe('Feishu Cloud Sync: OAuth, Token Auto-Refresh, Storage Stats, Encryption & Conflict Control', () => {
  it('displays masked tokens, supports manual refresh, auto-refreshes transparently on 401 expiry, and flags fatal refresh expiry', async () => {
    const spaceDir = await makeTempSpace();
    const mock = createMockFeishuEnv();

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      feishuSyncFetch: mock.fetchFn
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    const initialStatus = await authorizeServer(baseUrl);
    expect(initialStatus.configured).toBe(true);
    expect(initialStatus.authorized).toBe(true);
    expect(initialStatus.oauthUser?.name).toBe('测试飞书用户');
    expect(initialStatus.token.state).toBe('valid');
    expect(initialStatus.token.accessTokenPreview).toContain('••••');
    expect(initialStatus.token.refreshTokenPreview).toContain('••••');
    // Plaintext tokens & appSecret MUST NEVER appear in API status JSON
    const rawStatusStr = JSON.stringify(initialStatus);
    expect(rawStatusStr).not.toContain('sec_super_secret_feishu_999');
    expect(rawStatusStr).not.toContain(mock.getValidAccessToken());
    expect(rawStatusStr).not.toContain(mock.getValidRefreshToken());

    // Secrets are stored strictly inside my-space/.secrets/feishu-sync.json
    const storedSecrets = await readConnectorSecrets(spaceDir, FEISHU_SYNC_SECRET_ID);
    expect(storedSecrets.appSecret).toBe('sec_super_secret_feishu_999');
    expect(storedSecrets.accessToken).toBe(mock.getValidAccessToken());

    // 1. Manual token refresh button
    const manualRes = await fetch(`${baseUrl}/api/sync/feishu/token/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(manualRes.status).toBe(200);
    const manualData = (await manualRes.json()) as FeishuSyncActionResult;
    expect(manualData.ok).toBe(true);
    expect(manualData.snapshot.token.lastRefreshSource).toBe('manual');
    expect(manualData.snapshot.token.refreshCount).toBe(2);
    expect(mock.getRefreshCallCount()).toBe(1);

    // 2. Simulate expired access token on next Drive API call -> auto-refresh + transparent retry!
    mock.expireNextAccessCall();
    const storageRes = await fetch(`${baseUrl}/api/sync/feishu/storage/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(storageRes.status).toBe(200);
    const storageData = (await storageRes.json()) as FeishuSyncActionResult;
    expect(storageData.ok).toBe(true);
    expect(storageData.snapshot.token.lastRefreshSource).toBe('auto');
    expect(mock.getRefreshCallCount()).toBe(2);

    // 3. Simulate expired/revoked refresh_token -> transitions cleanly to refresh_expired / 401
    mock.expireRefreshToken();
    const failedRefreshRes = await fetch(`${baseUrl}/api/sync/feishu/token/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(failedRefreshRes.status).toBe(401);

    const expiredStatus = (await (
      await fetch(`${baseUrl}/api/sync/feishu/status`)
    ).json()) as FeishuSyncStatusSnapshot;
    expect(expiredStatus.token.state).toBe('refresh_expired');
    expect(expiredStatus.sync.state).toBe('token_expired');
    expect(expiredStatus.token.lastRefreshError).toBeTruthy();
  });

  it('syncs core + .vault + encrypted .secrets (excluding feishu-sync) + monthly gzipped KB (excluding index.sqlite), reports cloud storage, and enforces 409 conflict guard', async () => {
    const spaceA = await makeTempSpace('czero-sync-devA-');
    const spaceB = await makeTempSpace('czero-sync-devB-');
    const mock = createMockFeishuEnv();

    // Start Device A
    const srvA = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir: spaceA,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      feishuSyncFetch: mock.fetchFn
    });
    activeServers.push(srvA);
    const portA = await srvA.start();
    const urlA = `http://127.0.0.1:${portA}`;

    await authorizeServer(urlA);

    // Seed Device A with core data, vault secret, connector secret (.secrets/email-imap.json), and KB doc
    const masterPwd = 'Sync-Master-Pass!2026';
    const vaultInitRes = await fetch(`${urlA}/api/vault/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: masterPwd, autoLockMinutes: 10 })
    });
    expect(vaultInitRes.status).toBe(200);
    const { sessionToken: vaultTokenA } = (await vaultInitRes.json()) as { sessionToken: string };

    const addVaultRes = await fetch(`${urlA}/api/vault/entries`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [VAULT_SESSION_HEADER]: vaultTokenA
      },
      body: JSON.stringify({
        title: 'GitHub Personal Token',
        category: 'token',
        secretValue: 'ghp_SUPER_PRIVATE_TOKEN_8888'
      })
    });
    expect(addVaultRes.status).toBe(201);

    await writeConnectorSecrets(spaceA, 'email-imap', {
      password: 'imap-app-password-7777'
    });

    await fs.writeFile(
      path.join(spaceA, 'profile.json'),
      JSON.stringify({ schemaVersion: '2.0.0', nickname: '阿哲同步测试' }, null, 2),
      'utf-8'
    );
    await fs.mkdir(path.join(spaceA, 'data', 'core-focus'), { recursive: true });
    await fs.writeFile(
      path.join(spaceA, 'data', 'core-focus', 'today-top3.json'),
      JSON.stringify({
        title: '今日三件事',
        groups: [{ id: 'g1', title: '重点', items: [{ id: 'i1', text: '上线飞书同步', checked: false }] }]
      }),
      'utf-8'
    );

    await srvA.kb.upsertDocuments([
      {
        connectorId: 'local-docs',
        sourceType: 'markdown',
        externalId: 'note-feishu-sync-arch',
        title: '飞书同步架构笔记',
        occurredAt: '2026-12-30T10:00:00.000Z',
        tags: ['feishu', 'sync'],
        content: '这是用于验证按月 gzip 压缩同步并自动重建 SQLite 索引的知识库测试文档。'
      }
    ]);

    // Push from Device A (Vault is unlocked in memory -> auto-encrypts .secrets without extra password!)
    const pushRes = await fetch(`${urlA}/api/sync/feishu/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(pushRes.status).toBe(200);
    const pushData = (await pushRes.json()) as FeishuSyncActionResult;
    expect(pushData.ok).toBe(true);
    expect(pushData.uploadedChannels).toContain('core');
    expect(pushData.uploadedChannels).toContain('vault');
    expect(pushData.uploadedChannels).toContain('secrets');
    expect(pushData.uploadedChannels?.some((c) => c.startsWith('kb('))).toBe(true);

    // Inspect cloud files: zero plaintext secrets, zero index.sqlite, valid encrypted secrets envelope
    const uploadedFiles = Array.from(mock.filesByToken.values()).filter((f) => f.type === 'file');
    const names = uploadedFiles.map((f) => f.name);
    expect(names).toContain('czero-sync-manifest.json');
    expect(names).toContain('czero-core-snapshot.json');
    expect(names).toContain('czero-vault.enc.json');
    expect(names).toContain('czero-secrets.enc.json');
    expect(names).toContain('czero-kb-local-docs--2026-12.json.gz');
    expect(names.some((n) => n.includes('sqlite'))).toBe(false);

    const cloudVault = uploadedFiles.find((f) => f.name === 'czero-vault.enc.json')!;
    expect(cloudVault.content.toString('utf-8')).not.toContain('ghp_SUPER_PRIVATE_TOKEN_8888');

    const cloudSecrets = uploadedFiles.find((f) => f.name === 'czero-secrets.enc.json')!;
    expect(cloudSecrets.content.toString('utf-8')).not.toContain('imap-app-password-7777');
    expect(cloudSecrets.content.toString('utf-8')).not.toContain('sec_super_secret_feishu_999');

    // Decrypt cloud secrets envelope and prove `feishu-sync` was excluded!
    const decSec = await decryptConnectorSecretsBundle(
      JSON.parse(cloudSecrets.content.toString('utf-8')),
      Buffer.from(masterPwd, 'utf-8')
    );
    expect(decSec.payload.connectors['email-imap']?.password).toBe('imap-app-password-7777');
    expect(decSec.payload.connectors[FEISHU_SYNC_SECRET_ID]).toBeUndefined();

    // Verify cloud storage size reporting
    expect(pushData.snapshot.storage.syncedFileCount).toBe(5);
    expect(pushData.snapshot.storage.syncedBytes).toBeGreaterThan(0);
    expect(pushData.snapshot.storage.breakdown.coreBytes).toBeGreaterThan(0);
    expect(pushData.snapshot.storage.breakdown.vaultBytes).toBeGreaterThan(0);
    expect(pushData.snapshot.storage.breakdown.secretsBytes).toBeGreaterThan(0);
    expect(pushData.snapshot.storage.breakdown.kbBytes).toBeGreaterThan(0);
    expect(pushData.snapshot.storage.localEstimate.kbSqliteBytes).toBeGreaterThan(0);

    // Second push with no edits preserves same file_tokens and skips unchanged channels
    const manifestTokenBefore = uploadedFiles.find((f) => f.name === 'czero-sync-manifest.json')!.token;
    const secondPushRes = await fetch(`${urlA}/api/sync/feishu/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(secondPushRes.status).toBe(200);
    const secondPush = (await secondPushRes.json()) as FeishuSyncActionResult;
    expect(secondPush.uploadedChannels).toEqual([]);
    expect(
      Array.from(mock.filesByToken.values()).find((f) => f.name === 'czero-sync-manifest.json')?.token
    ).toBe(manifestTokenBefore);

    // Start fresh Device B (different machine) & pull
    const srvB = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir: spaceB,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      feishuSyncFetch: mock.fetchFn
    });
    activeServers.push(srvB);
    const portB = await srvB.start();
    const urlB = `http://127.0.0.1:${portB}`;

    await authorizeServer(urlB);

    // Pull on Device B WITHOUT providing master password yet -> core + vault + KB restored, .secrets pending unlock!
    const pullResB = await fetch(`${urlB}/api/sync/feishu/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(pullResB.status).toBe(200);
    const pullDataB = (await pullResB.json()) as FeishuSyncActionResult;
    expect(pullDataB.ok).toBe(true);
    expect(pullDataB.appliedChannels).toContain('core');
    expect(pullDataB.appliedChannels).toContain('vault');
    expect(pullDataB.kbReindexedDocs).toBe(1);
    expect(pullDataB.secretsPendingUnlock).toBe(true);

    // Verify core, KB FTS5 search, and Vault decryption on Device B!
    const profileB = JSON.parse(await fs.readFile(path.join(spaceB, 'profile.json'), 'utf-8')) as {
      nickname: string;
    };
    expect(profileB.nickname).toBe('阿哲同步测试');

    const kbSearchB = await srvB.kb.search({ query: '按月 gzip 压缩同步' });
    expect(kbSearchB.hits.length).toBeGreaterThan(0);
    expect(kbSearchB.hits[0].title).toBe('飞书同步架构笔记');

    const unlockB = await fetch(`${urlB}/api/vault/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: masterPwd })
    });
    expect(unlockB.status).toBe(200);
    const unlockDataB = (await unlockB.json()) as { entryCount: number };
    expect(unlockDataB.entryCount).toBe(1);

    // Now apply pending encrypted .secrets using unlocked vault session!
    const applySecRes = await fetch(`${urlB}/api/sync/feishu/secrets/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(applySecRes.status).toBe(200);
    const imapSecB = await readConnectorSecrets(spaceB, 'email-imap');
    expect(imapSecB.password).toBe('imap-app-password-7777');

    // Now edit Device B and push (advancing cloud savedAt) -> Device A pushing without pulling MUST get 409 CONFLICT!
    await fs.writeFile(
      path.join(spaceB, 'profile.json'),
      JSON.stringify({ schemaVersion: '2.0.0', nickname: '设备B最新改动' }, null, 2),
      'utf-8'
    );
    const pushB = await fetch(`${urlB}/api/sync/feishu/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(pushB.status).toBe(200);

    // Re-authorize Device A token (since mock uses single token slot across both clients) then attempt push
    await authorizeServer(urlA);
    const conflictPushA = await fetch(`${urlA}/api/sync/feishu/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(conflictPushA.status).toBe(409);
    const conflictData = (await conflictPushA.json()) as FeishuSyncActionResult;
    expect(conflictData.ok).toBe(false);
    expect(conflictData.conflict?.reason).toBe('remote_ahead');

    // Force push overrides cleanly and clears conflict
    const forcePushA = await fetch(`${urlA}/api/sync/feishu/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: true })
    });
    expect(forcePushA.status).toBe(200);
    const forceData = (await forcePushA.json()) as FeishuSyncActionResult;
    expect(forceData.ok).toBe(true);
    expect(forceData.snapshot.sync.conflict).toBeNull();
  });

  it('allows private LAN on sync status/actions while keeping OAuth start/callback loopback-only and blocking public/cross-site requests', async () => {
    const spaceDir = await makeTempSpace();
    let remoteIp = '192.168.1.77';

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      resolveRemoteAddress: () => remoteIp
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Private LAN client can inspect sync status & requestAccess indicates LAN
    const lanStatusRes = await fetch(`${baseUrl}/api/sync/feishu/status`);
    expect(lanStatusRes.status).toBe(200);
    const lanStatusJson = (await lanStatusRes.json()) as {
      ok: boolean;
      requestAccess?: { isLoopback: boolean; isLan: boolean };
    };
    expect(lanStatusJson.ok).toBe(true);
    expect(lanStatusJson.requestAccess).toEqual({ isLoopback: false, isLan: true });

    // 2. Feishu OAuth start & callback remain strictly loopback-only on LAN
    for (const [method, ep] of [
      ['POST', '/api/sync/feishu/oauth/start'],
      ['GET', '/api/sync/feishu/oauth/callback?code=x&state=y']
    ] as const) {
      const res = await fetch(`${baseUrl}${ep}`, {
        method,
        headers: method === 'GET' ? undefined : { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : '{}'
      });
      expect(res.status, `${method} ${ep} must stay loopback-only on LAN`).toBe(403);
      const json = (await res.json()) as { error?: { code?: string } };
      expect(json.error?.code).toBe('LOOPBACK_ONLY');
    }

    // 3. Public/external IP is rejected on every sync endpoint
    remoteIp = '203.0.113.77';
    for (const [method, ep] of [
      ['GET', '/api/sync/feishu/status'],
      ['PUT', '/api/sync/feishu/config'],
      ['POST', '/api/sync/feishu/token/refresh'],
      ['POST', '/api/sync/feishu/push'],
      ['GET', '/api/sync/feishu/oauth/callback?code=x&state=y']
    ] as const) {
      const res = await fetch(`${baseUrl}${ep}`, {
        method,
        headers: method === 'GET' ? undefined : { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : '{}'
      });
      expect(res.status, `${method} ${ep} must reject public IP`).toBe(403);
      const json = (await res.json()) as { error?: { code?: string } };
      expect(['LAN_ONLY', 'LOOPBACK_ONLY']).toContain(json.error?.code);
    }

    // 4. Loopback client sending Sec-Fetch-Site: cross-site to JSON endpoint is blocked
    remoteIp = '127.0.0.1';
    const crossSiteRes = await fetch(`${baseUrl}/api/sync/feishu/status`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' }
    });
    expect(crossSiteRes.status).toBe(403);
    const crossJson = (await crossSiteRes.json()) as { error?: { code?: string } };
    expect(crossJson.error?.code).toBe('CROSS_SITE_FORBIDDEN');
  });

  it('packages and restores v2 user plugins (plugins/<id>/plugin.json & plugins/state.json) across devices', async () => {
    const srcSpace = await makeTempSpace('czero-sync-plugin-src-');
    const dstSpace = await makeTempSpace('czero-sync-plugin-dst-');

    await fs.mkdir(path.join(srcSpace, 'plugins', 'hobby-vinyl'), { recursive: true });
    await fs.mkdir(path.join(srcSpace, 'data', 'hobby-vinyl'), { recursive: true });
    await fs.writeFile(
      path.join(srcSpace, 'profile.json'),
      JSON.stringify({ schemaVersion: '2.0.0', nickname: '阿黑', greeting: '你好，阿黑' }),
      'utf-8'
    );
    await fs.writeFile(
      path.join(srcSpace, 'layout.json'),
      JSON.stringify({
        schemaVersion: '2.0.0',
        activeTheme: 'czero-editorial',
        colorMode: 'light',
        enabledPacks: ['core-focus', 'hobby-vinyl'],
        bentoCards: [],
        packOverrides: {}
      }),
      'utf-8'
    );
    const vinylManifest = JSON.stringify(
      {
        schemaVersion: '2.0.0',
        id: 'hobby-vinyl',
        name: '黑胶唱片架',
        version: '1.0.0',
        category: 'custom',
        icon: 'music',
        accentToken: 'plum',
        description: '收藏的黑胶专辑与试听记录',
        slots: {
          nav: 'pack',
          workspace: { kind: 'molds' },
          bentoCards: [
            {
              id: 'records',
              title: '唱片架',
              mold: 'gallery-shelf',
              dataFile: 'records.json',
              defaultSize: '2x1',
              homeFeatured: true
            }
          ]
        }
      },
      null,
      2
    );
    const stateJson = JSON.stringify(
      {
        schemaVersion: '2.0.0',
        states: {
          'hobby-vinyl': { enabled: true, navOverride: 'primary' }
        }
      },
      null,
      2
    );
    await fs.writeFile(
      path.join(srcSpace, 'plugins', 'hobby-vinyl', 'plugin.json'),
      vinylManifest,
      'utf-8'
    );
    await fs.writeFile(path.join(srcSpace, 'plugins', 'state.json'), stateJson, 'utf-8');
    await fs.writeFile(
      path.join(srcSpace, 'data', 'hobby-vinyl', 'records.json'),
      JSON.stringify({ title: '唱片架', columns: 2, items: [] }),
      'utf-8'
    );

    const built = await buildCoreSnapshotBundle(srcSpace, {
      deviceId: 'dev-a',
      includeChatSessions: false
    });
    expect(built.bundle.files['plugins/hobby-vinyl/plugin.json']).toBe(vinylManifest);
    expect(built.bundle.files['plugins/state.json']).toBe(stateJson);
    expect(built.bundle.stats.customPackCount).toBe(1);

    await applyCoreSnapshotBundle(dstSpace, built.bundle);
    expect(
      await fs.readFile(path.join(dstSpace, 'plugins', 'hobby-vinyl', 'plugin.json'), 'utf-8')
    ).toBe(vinylManifest);
    expect(await fs.readFile(path.join(dstSpace, 'plugins', 'state.json'), 'utf-8')).toBe(
      stateJson
    );
  });
});
