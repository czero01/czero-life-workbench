import fs from 'node:fs/promises';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveRepoRoot } from '../core/schema/index.js';
import { createWorkbenchServer, type WorkbenchServerHandle } from '../core/server/app.js';
import {
  assertLocalOrLanRequest,
  isLocalOrLanHostname,
  isPrivateLanIpv4,
  isPrivateLanRemoteAddress
} from '../core/server/http-utils.js';
import { VAULT_SESSION_HEADER } from '../core/server/vault-routes.js';

const REPO_ROOT = resolveRepoRoot(import.meta.url);

const tempDirs: string[] = [];
const activeServers: WorkbenchServerHandle[] = [];

async function makeTempSpace(prefix = 'czero-lan-sync-'): Promise<string> {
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

describe('Private LAN Access Boundary & Multi-Device Real-Time Sync', () => {
  it('validates RFC1918 / IPv6 ULA / .local accurately and rejects public IPs, proxy hops, and cross-site requests', () => {
    // Allowed RFC1918 ranges
    expect(isPrivateLanIpv4('192.168.1.152')).toBe(true);
    expect(isPrivateLanIpv4('10.0.0.12')).toBe(true);
    expect(isPrivateLanIpv4('172.16.0.1')).toBe(true);
    expect(isPrivateLanIpv4('172.31.255.254')).toBe(true);

    // Rejected non-private IPv4
    expect(isPrivateLanIpv4('172.15.255.255')).toBe(false);
    expect(isPrivateLanIpv4('172.32.0.1')).toBe(false);
    expect(isPrivateLanIpv4('8.8.8.8')).toBe(false);
    expect(isPrivateLanIpv4('203.0.113.5')).toBe(false);
    expect(isPrivateLanIpv4('100.64.0.1')).toBe(false);
    expect(isPrivateLanIpv4('192.168.01.1')).toBe(false);
    expect(isPrivateLanIpv4('192.168.1.999')).toBe(false);

    // IPv4-mapped IPv6, IPv6 ULA & link-local
    expect(isPrivateLanRemoteAddress('::ffff:192.168.1.152')).toBe(true);
    expect(isPrivateLanRemoteAddress('fd12:3456:789a::1')).toBe(true);
    expect(isPrivateLanRemoteAddress('fe80::1%en0')).toBe(true);
    expect(isPrivateLanRemoteAddress('2001:db8::1')).toBe(false);

    // Hostname validation
    expect(isLocalOrLanHostname('localhost')).toBe(true);
    expect(isLocalOrLanHostname('127.0.0.1')).toBe(true);
    expect(isLocalOrLanHostname('192.168.1.152')).toBe(true);
    expect(isLocalOrLanHostname('macbook-pro.local')).toBe(true);
    expect(isLocalOrLanHostname('evil.example.com')).toBe(false);

    // Request guard behavior
    const lanOk = assertLocalOrLanRequest({
      socket: { remoteAddress: '::ffff:192.168.1.88' },
      headers: {
        host: '192.168.1.152:4310',
        origin: 'http://192.168.1.152:4310',
        'sec-fetch-site': 'same-origin'
      }
    } as unknown as http.IncomingMessage);
    expect(lanOk).toEqual({ ok: true, isLoopback: false, isLan: true });

    const viteProxyFromPhone = assertLocalOrLanRequest({
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        host: '127.0.0.1:4310',
        origin: 'http://192.168.1.152:5173',
        'sec-fetch-site': 'same-origin'
      }
    } as unknown as http.IncomingMessage);
    expect(viteProxyFromPhone).toEqual({ ok: true, isLoopback: false, isLan: true });

    const publicRejected = assertLocalOrLanRequest({
      socket: { remoteAddress: '203.0.113.5' },
      headers: { host: '192.168.1.152:4310' }
    } as unknown as http.IncomingMessage);
    expect(publicRejected.ok).toBe(false);
    if (!publicRejected.ok) expect(publicRejected.code).toBe('LAN_ONLY');

    const proxyRejected = assertLocalOrLanRequest({
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-for': '8.8.8.8, 127.0.0.1' }
    } as unknown as http.IncomingMessage);
    expect(proxyRejected.ok).toBe(false);
    if (!proxyRejected.ok) expect(proxyRejected.code).toBe('LAN_ONLY');

    const crossSiteRejected = assertLocalOrLanRequest({
      socket: { remoteAddress: '192.168.1.88' },
      headers: { 'sec-fetch-site': 'cross-site' }
    } as unknown as http.IncomingMessage);
    expect(crossSiteRejected.ok).toBe(false);
    if (!crossSiteRejected.ok) expect(crossSiteRejected.code).toBe('CROSS_SITE_FORBIDDEN');
  });

  it('syncs workbench, chat sessions, and multi-device vault changes between desktop and LAN phone with no-store headers and safe SSE', async () => {
    const spaceDir = await makeTempSpace();
    let simulatedRemoteIp = '127.0.0.1';

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot: REPO_ROOT,
      spaceDir,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      debounceMs: 25,
      resolveRemoteAddress: () => simulatedRemoteIp
    });
    activeServers.push(server);
    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    // Attach SSE listener simulating desktop receiving updates from phone
    const sseChunks: string[] = [];
    const sseAbort = new AbortController();
    const ssePromise = fetch(`${baseUrl}/api/events`, { signal: sseAbort.signal })
      .then(async (res) => {
        const reader = res.body?.getReader();
        if (!reader) return;
        const decoder = new TextDecoder();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseChunks.push(decoder.decode(value, { stream: true }));
        }
      })
      .catch(() => undefined);

    await new Promise((r) => setTimeout(r, 50));

    // 1. Desktop initializes Vault & unlocks
    const initRes = await fetch(`${baseUrl}/api/vault/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: 'Sync-Test-Master!2026', autoLockMinutes: 10 })
    });
    expect(initRes.status).toBe(200);
    const { sessionToken: desktopToken } = (await initRes.json()) as { sessionToken: string };

    // 2. Phone on LAN unlocks concurrently, creates a Vault entry and a Chat session
    simulatedRemoteIp = '192.168.1.152';
    const phoneUnlock = await fetch(`${baseUrl}/api/vault/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterPassword: 'Sync-Test-Master!2026' })
    });
    expect(phoneUnlock.status).toBe(200);
    const { sessionToken: phoneToken } = (await phoneUnlock.json()) as { sessionToken: string };

    const phoneCreateVault = await fetch(`${baseUrl}/api/vault/entries`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [VAULT_SESSION_HEADER]: phoneToken
      },
      body: JSON.stringify({
        title: 'Phone Added API Key',
        category: 'api-key',
        secretValue: 'sk-phone-sync-secret-4242'
      })
    });
    expect(phoneCreateVault.status).toBe(201);

    const phoneCreateChat = await fetch(`${baseUrl}/api/chat/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '手机端同步对话', adapterId: 'codex' })
    });
    expect(phoneCreateChat.status).toBe(200);

    // 3. Desktop immediately sees both the phone-created Vault entry and Chat session with Cache-Control: no-store
    simulatedRemoteIp = '127.0.0.1';
    const desktopVaultList = await fetch(`${baseUrl}/api/vault/entries`, {
      headers: { [VAULT_SESSION_HEADER]: desktopToken }
    });
    expect(desktopVaultList.status).toBe(200);
    const desktopVaultJson = (await desktopVaultList.json()) as {
      entries: Array<{ title: string }>;
    };
    expect(desktopVaultJson.entries.map((e) => e.title)).toContain('Phone Added API Key');

    const desktopChatList = await fetch(`${baseUrl}/api/chat/sessions`);
    expect(desktopChatList.status).toBe(200);
    expect(desktopChatList.headers.get('cache-control')).toContain('no-store');
    const desktopChatJson = (await desktopChatList.json()) as {
      sessions: Array<{ title: string }>;
    };
    expect(desktopChatJson.sessions.map((s) => s.title)).toContain('手机端同步对话');

    // Wait briefly and inspect SSE stream
    await new Promise((r) => setTimeout(r, 80));
    sseAbort.abort();
    await ssePromise;

    const sseText = sseChunks.join('');
    expect(sseText).toContain('event: vault-updated');
    expect(sseText).toContain('event: chat-updated');
    // Strictly zero secret/title/path leakage in SSE
    expect(sseText).not.toContain('Phone Added API Key');
    expect(sseText).not.toContain('sk-phone-sync-secret-4242');
    expect(sseText).not.toContain('.vault');
  });
});
