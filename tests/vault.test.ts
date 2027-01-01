import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isSensitiveAgentFilePath } from '../connectors/agent-logs/parser.js';
import { calendarBillsAdapter } from '../connectors/calendar-bills/index.js';
import { localDocsAdapter } from '../connectors/local-docs/index.js';
import { discoverLocalKnowledgeSources } from '../core/connectors/discovery.js';
import { assertSafeKbId, createKnowledgeBase } from '../core/kb/index.js';
import { isBackupExcludedEntry, snapshotSpace } from '../core/migrator/snapshot.js';
import { assertLoopbackRequest } from '../core/server/http-utils.js';
import { handleVaultApiRequest, VAULT_SESSION_HEADER } from '../core/server/vault-routes.js';
import { isIgnoredWatchPath } from '../core/server/watcher.js';
import {
  createVaultSessionManager,
  decryptVaultEnvelope,
  encryptVaultPayload,
  resolveVaultDir,
  resolveVaultFilePath,
  VaultError
} from '../core/vault/index.js';
import { runDoctor } from '../scripts/doctor.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'czero-vault-test-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Encrypted Local-Only Vault Cryptography & Storage', () => {
  it('encrypts with production scrypt (N=65536) + AES-256-GCM, uses fresh salt/IV per write, hides all plaintext, and rejects AAD tampering', async () => {
    const password = Buffer.from('My-Super-Secret-Master-Pass!2026', 'utf-8');
    const payload = {
      schemaVersion: 1 as const,
      autoLockMinutes: 10,
      entries: [
        {
          id: 'sec-openai-prod',
          title: 'OpenAI Production Key',
          category: 'api-key' as const,
          secretValue: 'sk-proj-TOPSECRETKEY9876543210',
          username: 'ops@example.com',
          serviceUrl: 'https://platform.openai.com',
          notes: 'Only for local scripts',
          tags: ['ai', 'prod'],
          favorite: true,
          createdAt: '2026-12-30T00:00:00.000Z',
          updatedAt: '2026-12-30T00:00:00.000Z'
        }
      ]
    };

    const env1 = await encryptVaultPayload(payload, password, {
      vaultId: '11111111-2222-4333-8444-555555555555',
      createdAt: '2026-12-30T00:00:00.000Z',
      updatedAt: '2026-12-30T00:00:00.000Z'
    });
    const env2 = await encryptVaultPayload(payload, password, {
      vaultId: '11111111-2222-4333-8444-555555555555',
      createdAt: '2026-12-30T00:00:00.000Z',
      updatedAt: '2026-12-30T00:00:01.000Z'
    });

    expect(env1.kdf.N).toBe(65_536);
    expect(env1.kdf.r).toBe(8);
    expect(env1.kdf.p).toBe(1);
    expect(env1.kdf.keyLen).toBe(32);
    expect(Buffer.from(env1.kdf.salt, 'base64').length).toBe(32);
    expect(Buffer.from(env1.cipher.iv, 'base64').length).toBe(12);
    expect(Buffer.from(env1.cipher.authTag, 'base64').length).toBe(16);

    // Per-write unique random salt, IV, and ciphertext
    expect(env1.kdf.salt).not.toBe(env2.kdf.salt);
    expect(env1.cipher.iv).not.toBe(env2.cipher.iv);
    expect(env1.ciphertext).not.toBe(env2.ciphertext);

    // Zero plaintext or metadata leakage in serialized envelope
    const rawText = JSON.stringify(env1);
    expect(rawText).not.toContain('sk-proj-TOPSECRETKEY9876543210');
    expect(rawText).not.toContain('OpenAI Production Key');
    expect(rawText).not.toContain('ops@example.com');
    expect(rawText).not.toContain('Only for local scripts');
    expect(rawText).not.toContain('My-Super-Secret-Master-Pass!2026');

    // Valid decryption succeeds
    const dec = await decryptVaultEnvelope(env1, password);
    expect(dec.payload.entries).toHaveLength(1);
    expect(dec.payload.entries[0].secretValue).toBe('sk-proj-TOPSECRETKEY9876543210');

    // Wrong password fails cleanly with 401 INVALID_PASSWORD
    const wrongPwd = Buffer.from('Wrong-Password-1234', 'utf-8');
    await expect(decryptVaultEnvelope(env1, wrongPwd)).rejects.toMatchObject({
      code: 'INVALID_PASSWORD',
      statusCode: 401
    });

    // Tampering with AAD-bound vaultId fails GCM authentication
    const tamperedHeader = { ...env1, vaultId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' };
    await expect(decryptVaultEnvelope(tamperedHeader, password)).rejects.toMatchObject({
      code: 'INVALID_PASSWORD',
      statusCode: 401
    });

    // Tampering with ciphertext fails GCM authentication
    const rawCt = Buffer.from(env1.ciphertext, 'base64');
    rawCt[0] ^= 0xff;
    const tamperedCt = { ...env1, ciphertext: rawCt.toString('base64') };
    await expect(decryptVaultEnvelope(tamperedCt, password)).rejects.toMatchObject({
      code: 'INVALID_PASSWORD',
      statusCode: 401
    });
  });

  it('manages atomic 0700/0600 disk storage, masked listings, single-item reveal, TTL expiry, rate-limit, password change, and encrypted backup/restore', async () => {
    const spaceDir = await makeTempDir();
    let fakeNow = Date.parse('2026-12-30T10:00:00.000Z');
    const manager = createVaultSessionManager(spaceDir, {
      now: () => fakeNow,
      scryptParams: { N: 16_384, r: 8, p: 1 }
    });

    expect(await manager.isInitialized()).toBe(false);
    const initialStatus = await manager.getStatus();
    expect(initialStatus.initialized).toBe(false);
    expect(initialStatus.unlocked).toBe(false);
    expect(initialStatus.aiIsolated).toBe(true);
    expect(initialStatus.allowLanAccess).toBe(true);
    expect(initialStatus.loopbackOnly).toBe(false);

    // Initialize vault
    const initRes = await manager.initialize({
      masterPassword: 'Initial-Master-Password!1',
      autoLockMinutes: 5
    });
    expect(initRes.sessionToken.length).toBeGreaterThan(20);
    expect(initRes.autoLockMinutes).toBe(5);

    // Verify 0700 dir & 0600 file permissions on POSIX
    if (process.platform !== 'win32') {
      const dirStat = await fs.stat(resolveVaultDir(spaceDir));
      const fileStat = await fs.stat(resolveVaultFilePath(spaceDir));
      expect(dirStat.mode & 0o777).toBe(0o700);
      expect(fileStat.mode & 0o777).toBe(0o600);
    }

    const diskBefore = await fs.readFile(resolveVaultFilePath(spaceDir), 'utf-8');
    const envBefore = JSON.parse(diskBefore) as { kdf: { salt: string }; cipher: { iv: string } };

    // Create entry
    const created = await manager.createEntry(initRes.sessionToken, {
      title: 'GitHub PAT',
      category: 'token',
      secretValue: 'ghp_1234567890abcdef1234567890abcdef',
      username: 'octocat',
      notes: 'CI deploy token',
      tags: ['dev', 'github'],
      favorite: true
    });
    expect(created.entry.maskedPreview).toBe('••••••cdef');
    expect((created.entry as unknown as Record<string, unknown>).secretValue).toBeUndefined();

    // Verify fresh salt + IV on write and zero plaintext on disk
    const diskAfterCreate = await fs.readFile(resolveVaultFilePath(spaceDir), 'utf-8');
    expect(diskAfterCreate).not.toContain('ghp_1234567890abcdef1234567890abcdef');
    expect(diskAfterCreate).not.toContain('GitHub PAT');
    expect(diskAfterCreate).not.toContain('Initial-Master-Password!1');
    const envAfterCreate = JSON.parse(diskAfterCreate) as {
      kdf: { salt: string };
      cipher: { iv: string };
    };
    expect(envAfterCreate.kdf.salt).not.toBe(envBefore.kdf.salt);
    expect(envAfterCreate.cipher.iv).not.toBe(envBefore.cipher.iv);

    // List returns masked previews ONLY by default; opt-in includeSecrets returns plaintext + notes
    const listed = await manager.listEntries(initRes.sessionToken);
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0].maskedPreview).toBe('••••••cdef');
    expect((listed.entries[0] as unknown as Record<string, unknown>).secretValue).toBeUndefined();

    const listedWithSecrets = await manager.listEntries(initRes.sessionToken, {
      includeSecrets: true
    });
    expect(listedWithSecrets.entries).toHaveLength(1);
    expect(listedWithSecrets.entries[0].secretValue).toBe('ghp_1234567890abcdef1234567890abcdef');
    expect(listedWithSecrets.entries[0].notes).toBe('CI deploy token');

    // Reveal returns plaintext explicitly
    const revealed = await manager.revealEntry(initRes.sessionToken, created.entry.id);
    expect(revealed.secretValue).toBe('ghp_1234567890abcdef1234567890abcdef');
    expect(revealed.notes).toBe('CI deploy token');

    // Update metadata without passing secretValue preserves existing secret
    const patched = await manager.updateEntry(initRes.sessionToken, created.entry.id, {
      title: 'GitHub PAT (Renamed)'
    });
    expect(patched.entry.title).toBe('GitHub PAT (Renamed)');
    const revealedAfterPatch = await manager.revealEntry(initRes.sessionToken, created.entry.id);
    expect(revealedAfterPatch.secretValue).toBe('ghp_1234567890abcdef1234567890abcdef');

    // Export encrypted backup (ciphertext only)
    const backup = await manager.exportEncryptedBackup(initRes.sessionToken);
    expect(backup.filename).toMatch(/^czero-vault-backup-.*\.vault\.enc\.json$/);
    expect(JSON.stringify(backup.envelope)).not.toContain('ghp_1234567890abcdef1234567890abcdef');

    // Change master password rotates token and re-encrypts
    const rekeyed = await manager.changeMasterPassword(initRes.sessionToken, {
      currentPassword: 'Initial-Master-Password!1',
      newPassword: 'Brand-New-Master-Password!2'
    });
    expect(rekeyed.sessionToken).not.toBe(initRes.sessionToken);
    await expect(manager.listEntries(initRes.sessionToken)).rejects.toMatchObject({
      code: 'INVALID_SESSION',
      statusCode: 401
    });

    // Auto-lock TTL expiry wipes session
    fakeNow += 5 * 60_000 + 1000;
    const expiredStatus = await manager.getStatus(rekeyed.sessionToken);
    expect(expiredStatus.unlocked).toBe(false);
    expect(expiredStatus.lockedReason).toBe('timeout');
    expect(expiredStatus.entryCount).toBeUndefined();
    await expect(manager.listEntries(rekeyed.sessionToken)).rejects.toMatchObject({
      code: 'VAULT_LOCKED',
      statusCode: 401
    });

    // 5 failed unlock attempts trigger 30s rate limit
    for (let i = 0; i < 5; i += 1) {
      await expect(manager.unlock('Initial-Master-Password!1')).rejects.toMatchObject({
        code: 'INVALID_PASSWORD',
        statusCode: 401
      });
    }
    await expect(manager.unlock('Brand-New-Master-Password!2')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      statusCode: 429
    });

    // Advance clock past lockout window -> unlock with new password succeeds
    fakeNow += 31_000;
    const unlocked = await manager.unlock('Brand-New-Master-Password!2');
    expect(unlocked.entryCount).toBe(1);

    // Restore old backup with wrong password fails without touching disk
    await expect(
      manager.restoreEncryptedBackup({
        envelope: backup.envelope,
        masterPassword: 'Wrong-Backup-Password',
        overwriteExisting: true
      })
    ).rejects.toBeInstanceOf(VaultError);

    // Restore old backup with its original master password succeeds cleanly
    const restored = await manager.restoreEncryptedBackup({
      envelope: backup.envelope,
      masterPassword: 'Initial-Master-Password!1',
      overwriteExisting: true
    });
    expect(restored.entryCount).toBe(1);
    const restoredList = await manager.listEntries(restored.sessionToken);
    expect(restoredList.entries[0].title).toBe('GitHub PAT (Renamed)');

    // Manual lockAndZero clears session
    manager.lockAndZero('shutdown');
    expect((await manager.getStatus(restored.sessionToken)).unlocked).toBe(false);
  });
});

describe('Vault HTTP Routes, Loopback Enforcement & Anti-CSRF', () => {
  it('strictly rejects LAN IPs, cross-site requests, and non-loopback Origin/Host while allowing 127.0.0.1 / localhost / Vite dev proxy', async () => {
    const spaceDir = await makeTempDir();
    const vaultManager = createVaultSessionManager(spaceDir, {
      scryptParams: { N: 16_384, r: 8, p: 1 }
    });

    let simulatedRemoteIp: string | undefined;
    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      void handleVaultApiRequest({
        req,
        res,
        pathname: decodeURIComponent(url.pathname),
        searchParams: url.searchParams,
        vaultManager,
        resolveRemoteAddress: () => simulatedRemoteIp ?? req.socket.remoteAddress
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1a. Private LAN IP allowed by default with no-store headers & accessMode='lan'
      simulatedRemoteIp = '192.168.1.88';
      const lanRes = await fetch(`${baseUrl}/api/vault/status`);
      expect(lanRes.status).toBe(200);
      expect(lanRes.headers.get('cache-control')).toContain('no-store');
      const lanJson = (await lanRes.json()) as { accessMode: string; allowLanAccess: boolean };
      expect(lanJson.accessMode).toBe('lan');
      expect(lanJson.allowLanAccess).toBe(true);

      // 1b. Public / external IP strictly rejected with 403 LAN_ONLY
      simulatedRemoteIp = '203.0.113.88';
      const publicRes = await fetch(`${baseUrl}/api/vault/status`);
      expect(publicRes.status).toBe(403);
      expect(publicRes.headers.get('cache-control')).toContain('no-store');
      const publicJson = (await publicRes.json()) as { error: { code: string } };
      expect(publicJson.error.code).toBe('LAN_ONLY');

      // 2. Cross-site Sec-Fetch-Site rejected even from 127.0.0.1
      simulatedRemoteIp = '127.0.0.1';
      const csrfRes = await fetch(`${baseUrl}/api/vault/status`, {
        headers: { 'Sec-Fetch-Site': 'cross-site' }
      });
      expect(csrfRes.status).toBe(403);
      expect(((await csrfRes.json()) as { error: { code: string } }).error.code).toBe(
        'CROSS_SITE_FORBIDDEN'
      );

      // 3. Non-loopback Origin rejected
      const originRes = await fetch(`${baseUrl}/api/vault/status`, {
        headers: { Origin: 'https://evil.example' }
      });
      expect(originRes.status).toBe(403);

      // 4. Unit-check assertLoopbackRequest with [::1], Vite proxy localhost:5173, and DNS-rebinding Host
      expect(
        assertLoopbackRequest({
          socket: { remoteAddress: '::1' },
          headers: { host: '[::1]:4310', origin: 'http://localhost:5173', 'sec-fetch-site': 'same-site' }
        } as unknown as http.IncomingMessage).ok
      ).toBe(true);
      expect(
        assertLoopbackRequest({
          socket: { remoteAddress: '127.0.0.1' },
          headers: { host: 'attacker.com:4310' }
        } as unknown as http.IncomingMessage).ok
      ).toBe(false);

      // 5. Full HTTP CRUD lifecycle over loopback
      const statusRes = await fetch(`${baseUrl}/api/vault/status`, {
        headers: { Origin: 'http://localhost:5173' }
      });
      expect(statusRes.status).toBe(200);
      expect(statusRes.headers.get('cache-control')).toBe('no-store, private, max-age=0');
      expect(((await statusRes.json()) as { initialized: boolean }).initialized).toBe(false);

      const initRes = await fetch(`${baseUrl}/api/vault/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
        body: JSON.stringify({ masterPassword: 'Loopback-Vault-Key!2026', autoLockMinutes: 10 })
      });
      expect(initRes.status).toBe(200);
      const { sessionToken } = (await initRes.json()) as { sessionToken: string };

      const createRes = await fetch(`${baseUrl}/api/vault/entries`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [VAULT_SESSION_HEADER]: sessionToken
        },
        body: JSON.stringify({
          title: 'Cloudflare API Token',
          category: 'api-key',
          secretValue: 'cf_secret_token_99887766'
        })
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as { entry: { id: string; maskedPreview: string } };
      expect(created.entry.maskedPreview).toBe('••••••7766');

      const listDefaultRes = await fetch(`${baseUrl}/api/vault/entries`, {
        headers: {
          [VAULT_SESSION_HEADER]: sessionToken
        }
      });
      expect(listDefaultRes.status).toBe(200);
      const listDefaultJson = (await listDefaultRes.json()) as {
        entries: Array<{ secretValue?: string; maskedPreview: string }>;
      };
      expect(listDefaultJson.entries[0]?.secretValue).toBeUndefined();

      const listSecretsRes = await fetch(`${baseUrl}/api/vault/entries?includeSecrets=true`, {
        headers: {
          [VAULT_SESSION_HEADER]: sessionToken
        }
      });
      expect(listSecretsRes.status).toBe(200);
      expect(listSecretsRes.headers.get('cache-control')).toContain('no-store');
      const listSecretsJson = (await listSecretsRes.json()) as {
        entries: Array<{ secretValue?: string; maskedPreview: string }>;
      };
      expect(listSecretsJson.entries[0]?.secretValue).toBe('cf_secret_token_99887766');

      const revealRes = await fetch(`${baseUrl}/api/vault/entries/${created.entry.id}/reveal`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [VAULT_SESSION_HEADER]: sessionToken
        },
        body: JSON.stringify({})
      });
      expect(revealRes.status).toBe(200);
      expect(((await revealRes.json()) as { secretValue: string }).secretValue).toBe(
        'cf_secret_token_99887766'
      );

      // Plaintext export requires explicit risk acknowledgement
      const noAckRes = await fetch(`${baseUrl}/api/vault/export-plaintext`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [VAULT_SESSION_HEADER]: sessionToken
        },
        body: JSON.stringify({
          masterPassword: 'Loopback-Vault-Key!2026',
          acknowledgePlaintextRisk: false,
          format: 'txt'
        })
      });
      expect(noAckRes.status).toBe(400);

      // Plaintext export re-verifies master password (rejects wrong password even with valid session token)
      const wrongPwdExportRes = await fetch(`${baseUrl}/api/vault/export-plaintext`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [VAULT_SESSION_HEADER]: sessionToken
        },
        body: JSON.stringify({
          masterPassword: 'Wrong-Master-Password!2026',
          acknowledgePlaintextRisk: true,
          format: 'json'
        })
      });
      expect(wrongPwdExportRes.status).toBe(401);
      expect(wrongPwdExportRes.headers.get('cache-control')).toContain('no-store');

      // Plaintext export blocked for public IP & cross-site, and when LAN Vault toggle is OFF
      simulatedRemoteIp = '203.0.113.50';
      const publicExportRes = await fetch(`${baseUrl}/api/vault/export-plaintext`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [VAULT_SESSION_HEADER]: sessionToken
        },
        body: JSON.stringify({
          masterPassword: 'Loopback-Vault-Key!2026',
          acknowledgePlaintextRisk: true,
          format: 'json'
        })
      });
      expect(publicExportRes.status).toBe(403);

      simulatedRemoteIp = '127.0.0.1';
      await vaultManager.setLanAccessPolicy(false);
      simulatedRemoteIp = '192.168.1.50';
      const lanExportDisabledRes = await fetch(`${baseUrl}/api/vault/export-plaintext`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [VAULT_SESSION_HEADER]: sessionToken
        },
        body: JSON.stringify({
          masterPassword: 'Loopback-Vault-Key!2026',
          acknowledgePlaintextRisk: true,
          format: 'json'
        })
      });
      expect(lanExportDisabledRes.status).toBe(403);
      expect(
        ((await lanExportDisabledRes.json()) as { error: { code: string } }).error.code
      ).toBe('VAULT_LAN_DISABLED');
      await vaultManager.setLanAccessPolicy(true);
      simulatedRemoteIp = '127.0.0.1';

      // Plaintext export succeeds across txt, csv, and json with valid master password + risk ack
      for (const format of ['txt', 'csv', 'json'] as const) {
        const exportRes = await fetch(`${baseUrl}/api/vault/export-plaintext`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            [VAULT_SESSION_HEADER]: sessionToken
          },
          body: JSON.stringify({
            masterPassword: 'Loopback-Vault-Key!2026',
            acknowledgePlaintextRisk: true,
            format
          })
        });
        expect(exportRes.status).toBe(200);
        expect(exportRes.headers.get('cache-control')).toContain('no-store');
        const exported = (await exportRes.json()) as {
          ok: true;
          format: string;
          filename: string;
          mimeType: string;
          content: string;
          entryCount: number;
        };
        expect(exported.format).toBe(format);
        expect(exported.filename).toMatch(
          new RegExp(`^czero-vault-plaintext-\\d{8}-\\d{6}\\.vault\\.plain\\.${format}$`)
        );
        expect(exported.entryCount).toBe(1);
        expect(exported.content).toContain('Cloudflare API Token');
        expect(exported.content).toContain('cf_secret_token_99887766');
        if (format === 'json') {
          const parsed = JSON.parse(exported.content) as {
            format: string;
            warning: string;
            entries: Array<{ secretValue: string }>;
          };
          expect(parsed.format).toBe('czero-vault-plaintext-v1');
          expect(parsed.warning).toContain('PLAINTEXT');
          expect(parsed.entries[0]?.secretValue).toBe('cf_secret_token_99887766');
        }
        if (format === 'csv') {
          expect(exported.content.startsWith('\uFEFFid,title,category')).toBe(true);
        }
      }

      // Server NEVER writes any plaintext secret file to disk in spaceDir or .vault
      const vaultDirFiles = (await fs.readdir(resolveVaultDir(spaceDir))).sort();
      expect(vaultDirFiles).toEqual(['access-policy.json', 'vault.enc.json']);
      const onDiskText = await fs.readFile(resolveVaultFilePath(spaceDir), 'utf-8');
      expect(onDiskText).not.toContain('cf_secret_token_99887766');

      // Brute-force lockout also protects plaintext export password confirmation
      for (let i = 0; i < 5; i += 1) {
        const failRes = await fetch(`${baseUrl}/api/vault/export-plaintext`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            [VAULT_SESSION_HEADER]: sessionToken
          },
          body: JSON.stringify({
            masterPassword: `Bad-Guess-${i}-2026`,
            acknowledgePlaintextRisk: true,
            format: 'txt'
          })
        });
        expect(failRes.status).toBe(401);
      }
      const rateLimitedExport = await fetch(`${baseUrl}/api/vault/export-plaintext`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [VAULT_SESSION_HEADER]: sessionToken
        },
        body: JSON.stringify({
          masterPassword: 'Loopback-Vault-Key!2026',
          acknowledgePlaintextRisk: true,
          format: 'txt'
        })
      });
      expect(rateLimitedExport.status).toBe(429);

      const lockRes = await fetch(`${baseUrl}/api/vault/lock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [VAULT_SESSION_HEADER]: sessionToken },
        body: JSON.stringify({})
      });
      expect(lockRes.status).toBe(200);

      // Listing and plaintext export after lock both fail with 401 VAULT_LOCKED
      const afterLockRes = await fetch(`${baseUrl}/api/vault/entries`, {
        headers: { [VAULT_SESSION_HEADER]: sessionToken }
      });
      expect(afterLockRes.status).toBe(401);

      const exportAfterLockRes = await fetch(`${baseUrl}/api/vault/export-plaintext`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [VAULT_SESSION_HEADER]: sessionToken
        },
        body: JSON.stringify({
          masterPassword: 'Loopback-Vault-Key!2026',
          acknowledgePlaintextRisk: true,
          format: 'txt'
        })
      });
      expect(exportAfterLockRes.status).toBe(401);
    } finally {
      vaultManager.lockAndZero('test-done');
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Absolute AI & Local Pipeline Privacy Isolation', () => {
  it('excludes .vault, vault.enc.json, chat-sessions.json, and scheduler-state.json from watcher and snapshot backups', async () => {
    // Watcher exclusions
    expect(isIgnoredWatchPath('/tmp/my-space/.vault/vault.enc.json')).toBe(true);
    expect(isIgnoredWatchPath('/tmp/my-space/.vault')).toBe(true);
    expect(isIgnoredWatchPath('/tmp/my-space/backup.vault.enc.json')).toBe(true);
    expect(
      isIgnoredWatchPath('/tmp/my-space/czero-vault-plaintext-20261230-160000.vault.plain.txt')
    ).toBe(true);
    expect(
      isIgnoredWatchPath('/tmp/my-space/czero-vault-plaintext-20261230-160000.vault.plain.json')
    ).toBe(true);
    expect(isIgnoredWatchPath('/tmp/my-space/chat-sessions.json')).toBe(true);
    expect(isIgnoredWatchPath('/tmp/my-space/scheduler-state.json')).toBe(true);
    expect(isIgnoredWatchPath('/tmp/my-space/data/core-focus/today-top3.json')).toBe(false);

    // Snapshot exclusions
    expect(isBackupExcludedEntry('.vault', '.vault')).toBe(true);
    expect(isBackupExcludedEntry('vault.enc.json', '.vault/vault.enc.json')).toBe(true);
    expect(isBackupExcludedEntry('export.vault.enc.json', 'export.vault.enc.json')).toBe(true);
    expect(
      isBackupExcludedEntry(
        'czero-vault-plaintext-20261230-160000.vault.plain.csv',
        'czero-vault-plaintext-20261230-160000.vault.plain.csv'
      )
    ).toBe(true);

    const spaceDir = await makeTempDir();
    await fs.writeFile(path.join(spaceDir, 'profile.json'), '{"ok":true}\n');
    await fs.mkdir(path.join(spaceDir, '.vault'), { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(spaceDir, '.vault', 'vault.enc.json'), '{"secret":"enc"}', {
      mode: 0o600
    });
    await fs.writeFile(path.join(spaceDir, 'my-backup.vault.enc.json'), '{"secret":"enc"}');
    await fs.writeFile(
      path.join(spaceDir, 'czero-vault-plaintext-20261230-160000.vault.plain.txt'),
      'PLAINTEXT'
    );

    const snap = await snapshotSpace(spaceDir);
    const backedUp = await fs.readdir(snap.backupDir);
    expect(backedUp).toContain('profile.json');
    expect(backedUp).not.toContain('.vault');
    expect(backedUp).not.toContain('my-backup.vault.enc.json');
    expect(backedUp).not.toContain('czero-vault-plaintext-20261230-160000.vault.plain.txt');
  });

  it('blocks .vault in KB canonical store, supports compact search (includeRawText: false) and chunk-scoped getDocument', async () => {
    expect(() => assertSafeKbId('.vault', 'connectorId')).toThrow();
    expect(() => assertSafeKbId('.secrets', 'connectorId')).toThrow();

    const spaceDir = await makeTempDir();
    const kb = createKnowledgeBase(spaceDir);
    try {
      const longContent = Array.from(
        { length: 4 },
        (_, i) => `## 章节 ${i + 1}\n\n这里记录了关于星辰科技项目里程碑第 ${i + 1} 阶段的详细备忘。`.repeat(12)
      ).join('\n\n');

      const upsert = await kb.upsertDocuments([
        {
          connectorId: 'local-docs',
          sourceType: 'local-markdown',
          externalId: 'privacy-test.md',
          title: '星辰科技项目备忘',
          occurredAt: '2026-12-28T08:00:00.000Z',
          content: longContent
        }
      ]);
      const docId = upsert.docIds[0];

      // Compact search omits rawText when includeRawText: false
      const compact = await kb.search({ query: '星辰科技', includeRawText: false });
      expect(compact.hits.length).toBeGreaterThanOrEqual(1);
      expect(compact.hits[0].snippet).toContain('<mark>');
      expect(compact.hits[0].rawText).toBeUndefined();

      // Default search keeps rawText for backwards compatibility
      const standard = await kb.search({ query: '星辰科技' });
      expect(standard.hits[0].rawText).toBeTruthy();

      // chunkRange without explicit includeContent skips full canonical content (on-demand!)
      const chunkOnly = await kb.getDocument(docId, { chunkRange: [0, 0] });
      expect(chunkOnly).not.toBeNull();
      expect(chunkOnly!.chunks).toHaveLength(1);
      expect(chunkOnly!.content).toBe('');

      // Explicit includeContent: true still returns full canonical content
      const withFull = await kb.getDocument(docId, { chunkRange: [0, 0], includeContent: true });
      expect(withFull!.content).toBe(longContent);
    } finally {
      kb.close();
    }
  });

  it('blocks .vault, symlinks, and Antigravity sensitive files across local-docs, agent-logs, calendar-bills connectors, discovery, and doctor', async () => {
    const rootDir = await makeTempDir();
    const spaceDir = path.join(rootDir, 'my-space');
    const docsDir = path.join(rootDir, 'notes');
    const vaultDir = path.join(spaceDir, '.vault');
    await fs.mkdir(docsDir, { recursive: true });
    await fs.mkdir(vaultDir, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(vaultDir, 'vault.enc.json'), '{"format":"czero-vault-v1"}', {
      mode: 0o600
    });
    await fs.mkdir(path.join(docsDir, '.vault'), { recursive: true });
    await fs.writeFile(path.join(docsDir, '.vault', 'vault.enc.json'), '{"format":"czero-vault-v1"}');
    await fs.writeFile(path.join(docsDir, 'exported.vault.enc.json'), '{"format":"czero-vault-v1"}');
    await fs.writeFile(
      path.join(docsDir, 'czero-vault-plaintext-20261230-160000.vault.plain.txt'),
      'sk-secret-must-never-be-indexed'
    );
    await fs.writeFile(path.join(docsDir, 'safe-note.md'), '# 正常笔记\n今天完成了重构。');
    await fs.symlink(path.join(vaultDir, 'vault.enc.json'), path.join(docsDir, 'linked.json'));

    // 1. local-docs skips .vault, *.vault.enc.json, and symlinks; rejects direct .vault dir
    const syncOut = await localDocsAdapter.sync(
      { directories: [docsDir] },
      {},
      {},
      { spaceDir, connectorId: 'local-docs', mode: 'full', now: new Date() }
    );
    expect(syncOut.documents.map((d) => d.title)).toEqual(['正常笔记']);

    await expect(
      localDocsAdapter.testConnection({ directories: [vaultDir] }, {}, { spaceDir })
    ).rejects.toThrow();

    // 2. agent-logs sensitive path filter blocks .vault + Antigravity sensitive files
    expect(isSensitiveAgentFilePath('/Users/test/my-space/.vault/vault.enc.json')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/test/backup.vault.enc.json')).toBe(true);
    expect(
      isSensitiveAgentFilePath('/Users/test/czero-vault-plaintext-20261230-160000.vault.plain.json')
    ).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/test/.gemini/antigravity/mcp_oauth_tokens.json')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/test/.gemini/antigravity/byok-secrets.json')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/test/.gemini/antigravity/conversations/abc.pb')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/test/.gemini/antigravity/state.sqlite')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/test/.gemini/antigravity/cache.db')).toBe(true);
    expect(isSensitiveAgentFilePath('/Users/test/.gemini/antigravity/brain/123/transcript.jsonl')).toBe(
      false
    );

    // 3. calendar-bills blocks .vault
    await expect(
      calendarBillsAdapter.testConnection({ importDir: vaultDir }, {}, { spaceDir })
    ).rejects.toThrow();

    // 4. discovery excludes .vault and sensitive files
    const fakeHome = await makeTempDir();
    await fs.mkdir(path.join(fakeHome, 'Documents', 'Notes', '.vault'), { recursive: true });
    await fs.writeFile(
      path.join(fakeHome, 'Documents', 'Notes', '.vault', 'vault.enc.json'),
      '{"secret":true}'
    );
    await fs.writeFile(
      path.join(fakeHome, 'Documents', 'Notes', 'ok.md'),
      '# Hello'
    );
    const disc = await discoverLocalKnowledgeSources({ homeDir: fakeHome, spaceDir });
    const notesFolder = disc.localDocsFolders.find((f) => f.kind === 'notes');
    expect(notesFolder?.estimatedFiles).toBe(1);

    // 5. doctor checks .vault permissions (stat-only) cleanly
    if (process.platform !== 'win32') {
      await fs.mkdir(path.join(spaceDir, 'kb', 'sources'), { recursive: true });
      await fs.mkdir(path.join(spaceDir, 'connectors'), { recursive: true });
      await fs.mkdir(path.join(spaceDir, '.secrets'), { recursive: true, mode: 0o700 });
      await fs.chmod(path.join(spaceDir, '.secrets'), 0o700);
      await fs.writeFile(path.join(spaceDir, 'profile.json'), '{}');
      await fs.writeFile(path.join(spaceDir, 'layout.json'), '{}');

      // Secure 0700/0600 passes
      const passReport = await runDoctor({
        spaceDir,
        portProbeFn: async (port) => ({ port, state: 'free', url: `http://127.0.0.1:${port}` })
      });
      const secCheckPass = passReport.checks.find((c) => c.id === 'space-and-secrets');
      expect(secCheckPass?.status).toBe('pass');
      expect(secCheckPass?.summary).toContain('.vault');

      // Loose 0755 warns with chmod 700 fix
      await fs.chmod(vaultDir, 0o755);
      const warnReport = await runDoctor({
        spaceDir,
        portProbeFn: async (port) => ({ port, state: 'free', url: `http://127.0.0.1:${port}` })
      });
      const secCheckWarn = warnReport.checks.find((c) => c.id === 'space-and-secrets');
      expect(secCheckWarn?.status).toBe('warn');
      expect(secCheckWarn?.fixCommand).toContain('chmod 700');
    }
  });
});
