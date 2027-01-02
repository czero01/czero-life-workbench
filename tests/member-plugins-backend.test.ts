import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveMemberAccountSecretPath } from '../core/member/index.js';
import { createWorkbenchServer } from '../core/server/index.js';
import {
  buildSignedMemberPluginBundle,
  extractTarGzSafe,
  generateReleaseSigningKeyPair,
  isAllowedPluginBundlePath,
  isAllowedWorkbenchReleasePath
} from '../core/updater/index.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function copyMinimalWorkbenchRepo(targetRoot: string): Promise<void> {
  const realRoot = process.cwd();
  await fs.mkdir(targetRoot, { recursive: true });
  await fs.copyFile(path.join(realRoot, 'package.json'), path.join(targetRoot, 'package.json'));
  await fs.cp(path.join(realRoot, 'my-space.example'), path.join(targetRoot, 'my-space.example'), {
    recursive: true
  });
  await fs.cp(
    path.join(realRoot, 'plugins', 'core-focus'),
    path.join(targetRoot, 'plugins', 'core-focus'),
    { recursive: true }
  );
  await fs.mkdir(path.join(targetRoot, 'plugins', 'installed'), { recursive: true });
  await fs.cp(path.join(realRoot, 'themes'), path.join(targetRoot, 'themes'), {
    recursive: true
  });
}

async function createSampleMemberPluginDir(
  id = 'member-cloud-pulse',
  name = '云端专注脉搏',
  accessTier: 'trial_or_paid' | 'paid_only' = 'trial_or_paid'
): Promise<string> {
  const dir = await makeTempDir(`czero-sample-${id}-`);
  await fs.mkdir(path.join(dir, 'web'), { recursive: true });
  await fs.mkdir(path.join(dir, 'defaults'), { recursive: true });
  await fs.writeFile(
    path.join(dir, 'plugin.json'),
    JSON.stringify(
      {
        schemaVersion: '2.0.0',
        id,
        name,
        version: '1.0.0',
        minWorkbenchVersion: '0.1.0',
        category: 'member',
        accessTier,
        icon: 'sparkles',
        accentToken: 'coral',
        description: '会员云端洞察插件',
        author: 'C-Zero Member',
        slots: {
          nav: 'pack',
          navOrder: 25,
          workspace: {
            kind: 'local-bundle',
            bundleEntry: 'web/index.html',
            allowForms: true,
            allowPopups: false,
            allowDownloads: false
          },
          bentoCards: [
            {
              id: 'pulse-history',
              title: '云端脉搏记录',
              mold: 'checklist-card',
              dataFile: 'pulse-history.json',
              defaultSize: '2x1',
              homeFeatured: true
            }
          ],
          kb: { enabled: false },
          settingsSchema: []
        },
        permissions: ['cards:write:self']
      },
      null,
      2
    ),
    'utf-8'
  );
  await fs.writeFile(
    path.join(dir, 'defaults', 'pulse-history.json'),
    JSON.stringify({
      groups: [
        {
          id: 'latest-pulse',
          label: '最近脉搏',
          items: [{ id: 'init-1', text: '初始化条目', checked: false }]
        }
      ]
    }),
    'utf-8'
  );
  await fs.writeFile(
    path.join(dir, 'web', 'index.html'),
    '<!doctype html><html><body><script src="./app.js"></script></body></html>',
    'utf-8'
  );
  await fs.writeFile(
    path.join(dir, 'web', 'app.js'),
    '(() => { const msg = "正在请求 C-Zero 会员云端网关"; console.log(msg); })();',
    'utf-8'
  );
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Member plugins: obfuscated packaging, auth login, 3-day trial, cloud proxy & expired read-only protection', () => {
  it('blocks member-plugins/ from open-source releases and obfuscates + Ed25519-signs member-* bundles', async () => {
    expect(isAllowedWorkbenchReleasePath('member-plugins/member-cloud-pulse/plugin.json')).toBe(
      false
    );
    expect(isAllowedWorkbenchReleasePath('member-plugins/README.md')).toBe(false);

    const { privateKeyPem } = generateReleaseSigningKeyPair();
    const sourceDir = await createSampleMemberPluginDir('member-cloud-pulse', '云端专注脉搏', 'trial_or_paid');

    const bundle = await buildSignedMemberPluginBundle({
      pluginDir: sourceDir,
      privateKeyPem
    });

    expect(bundle.id).toBe('member-cloud-pulse');
    expect(bundle.pluginKind).toBe('member');
    expect(bundle.accessTier).toBe('trial_or_paid');
    expect(bundle.isObfuscated).toBe(true);
    expect(bundle.obfuscatedFiles).toContain('web/app.js');

    const extracted = await makeTempDir('czero-obf-check-');
    await extractTarGzSafe(bundle.archiveBuffer, extracted, {
      allowPath: isAllowedPluginBundlePath
    });
    const obfJs = await fs.readFile(path.join(extracted, 'web', 'app.js'), 'utf-8');
    // Plaintext Chinese UI/cloud messages should be XOR+Base64 encoded, not readable verbatim
    expect(obfJs).not.toContain('正在请求 C-Zero 会员云端网关');
    expect(obfJs).toContain('TextDecoder');
    expect(obfJs).toContain('atob');
    // Verify obfuscated JS is syntactically valid JavaScript
    expect(() => new Function(obfJs)).not.toThrow();
  });

  it('runs end-to-end auth -> 3-day trial redemption -> gated download -> cloud proxy -> expired read-only protection', async () => {
    const repoRoot = await makeTempDir('czero-member-e2e-repo-');
    const spaceDir = path.join(repoRoot, 'my-space');
    await copyMinimalWorkbenchRepo(repoRoot);

    const { publicKeyPem, privateKeyPem } = generateReleaseSigningKeyPair();
    const trialSrcDir = await createSampleMemberPluginDir('member-cloud-pulse', '云端专注脉搏', 'trial_or_paid');
    const trialBundle = await buildSignedMemberPluginBundle({
      pluginDir: trialSrcDir,
      privateKeyPem,
      accessTierOverride: 'trial_or_paid'
    });

    const paidOnlySrc = await createSampleMemberPluginDir('member-pro-studio', '专业付费工作舱', 'paid_only');
    const paidBundle = await buildSignedMemberPluginBundle({
      pluginDir: paidOnlySrc,
      privateKeyPem,
      accessTierOverride: 'paid_only'
    });

    // Stateful mock of api.c-zero.site/workbench/v1
    const validToken = 'wb_session_token_abcdefghijklmnopqrstuvwxyz_123456';
    let mockMembership: {
      plan: string;
      status: string;
      startsAt: string;
      expiresAt: string;
      source: string;
    } | null = null;

    const buildMockUser = () => {
      const now = Date.now();
      const active = Boolean(
        mockMembership &&
          mockMembership.status === 'ACTIVE' &&
          Date.parse(mockMembership.expiresAt) > now
      );
      const isTrialVip =
        active &&
        (mockMembership?.plan === 'TRIAL_VIP' || mockMembership?.source === 'REDEMPTION_CODE');
      const isAnnualVip = active && !isTrialVip;
      return {
        id: 'u_test_1',
        phone: null,
        email: 'demo@example.com',
        nickname: '体验用户',
        maskedContact: 'de***@example.com',
        role: 'USER',
        isVip: active,
        isAnnualVip,
        isTrialVip,
        isAdmin: false,
        membership: mockMembership,
        expiresAt: mockMembership?.expiresAt ?? null
      };
    };

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const authHeader =
        init?.headers && !Array.isArray(init.headers)
          ? (init.headers as Record<string, string>).Authorization ||
            (init.headers as Record<string, string>).authorization
          : undefined;
      const isAuthed = authHeader === `Bearer ${validToken}`;

      if (url.endsWith('/check')) {
        return new Response(
          JSON.stringify({
            ok: true,
            checkedAt: new Date().toISOString(),
            latestRelease: null,
            officialPlugins: [],
            memberPlugins: [
              {
                id: trialBundle.id,
                name: trialBundle.name,
                version: trialBundle.version,
                minWorkbenchVersion: '0.1.0',
                icon: trialBundle.icon,
                accentToken: trialBundle.accentToken,
                category: 'member',
                pluginKind: 'member',
                accessTier: 'trial_or_paid',
                isObfuscated: true,
                workspaceKind: 'local-bundle',
                description: trialBundle.description,
                changelogMd: '首发',
                author: 'C-Zero Member',
                publishedAt: new Date().toISOString(),
                fileSize: trialBundle.fileSize,
                sha256: trialBundle.sha256,
                signatureBase64: trialBundle.signatureBase64,
                downloadPath: `/download?kind=plugin&id=${trialBundle.id}&version=${trialBundle.version}`
              },
              {
                id: paidBundle.id,
                name: paidBundle.name,
                version: paidBundle.version,
                minWorkbenchVersion: '0.1.0',
                icon: paidBundle.icon,
                accentToken: paidBundle.accentToken,
                category: 'member',
                pluginKind: 'member',
                accessTier: 'paid_only',
                isObfuscated: true,
                workspaceKind: 'local-bundle',
                description: paidBundle.description,
                changelogMd: '正式会员专享',
                author: 'C-Zero Member',
                publishedAt: new Date().toISOString(),
                fileSize: paidBundle.fileSize,
                sha256: paidBundle.sha256,
                signatureBase64: paidBundle.signatureBase64,
                downloadPath: `/download?kind=plugin&id=${paidBundle.id}&version=${paidBundle.version}`
              }
            ],
            announcement: null
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/auth/send-code')) {
        return new Response(JSON.stringify({ ok: true, channel: 'EMAIL', deliveryMode: 'mock' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      if (url.endsWith('/auth/verify')) {
        return new Response(
          JSON.stringify({
            ok: true,
            sessionToken: validToken,
            sessionExpiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
            user: buildMockUser()
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/auth/me')) {
        return new Response(
          JSON.stringify({
            ok: true,
            authenticated: isAuthed,
            user: isAuthed ? buildMockUser() : null,
            freeCommunity: {
              enabled: true,
              name: '零号造物社 · AI 共学群',
              tagline: '进群领 3 天体验码',
              qrImage: 'https://c-zero.site/media/free-community-qr.png',
              wechatId: '',
              noteHint: '扫码直进',
              highlights: ['进群看置顶公告领 3 天体验码']
            },
            membershipUrl: 'https://c-zero.site/membership'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/auth/redeem')) {
        if (!isAuthed) {
          return new Response(JSON.stringify({ error: '请先登录', code: 'AUTH_REQUIRED' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        mockMembership = {
          plan: 'TRIAL_VIP',
          status: 'ACTIVE',
          startsAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 3 * 86400_000).toISOString(),
          source: 'REDEMPTION_CODE'
        };
        return new Response(
          JSON.stringify({
            ok: true,
            plan: 'TRIAL_VIP',
            durationDays: 3,
            expiresAt: mockMembership.expiresAt,
            user: buildMockUser()
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/auth/logout')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      if (url.includes('/download?kind=plugin&id=member-cloud-pulse')) {
        const user = buildMockUser();
        if (!isAuthed) {
          return new Response(JSON.stringify({ error: '请先登录', code: 'AUTH_REQUIRED' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (!user.isVip) {
          return new Response(
            JSON.stringify({ error: '需会员权限', code: 'TRIAL_OR_PAID_REQUIRED' }),
            { status: 403, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            downloadUrl: 'https://cos.mock.local/member-cloud-pulse.tar.gz'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === 'https://cos.mock.local/member-cloud-pulse.tar.gz') {
        return new Response(new Uint8Array(trialBundle.archiveBuffer), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' }
        });
      }

      if (url.endsWith('/member-plugins/member-cloud-pulse/pulse')) {
        const user = buildMockUser();
        if (!isAuthed || !user.isVip) {
          return new Response(JSON.stringify({ error: '会员已过期', code: 'MEMBERSHIP_REQUIRED' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(
          JSON.stringify({
            ok: true,
            membershipTierLabel: user.isTrialVip ? '3 天体验会员' : '正式年度会员',
            insight: {
              headline: '云端会员诊断 · 测试主题',
              suggestion: '先专注 25 分钟完成核心稿件',
              nextSteps: ['写大纲']
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url.endsWith('/report')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }

      return new Response(JSON.stringify({ error: `Unexpected URL: ${url}` }), { status: 404 });
    };

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot,
      spaceDir,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      disableUpdaterBackground: true,
      disableWeatherBackground: true,
      updaterApiBaseUrl: 'https://api.c-zero.site/workbench/v1',
      updaterPublicKeyPem: publicKeyPem,
      updaterFetch: mockFetch,
      memberFetch: mockFetch
    });

    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Check updates -> receives memberCatalogPlugins without forcing login
      const checkRes = await fetch(`${baseUrl}/api/updater/check`, { method: 'POST', body: '{}' });
      expect(checkRes.status).toBe(200);
      const checkJson = (await checkRes.json()) as {
        status: { memberCatalogPlugins: Array<{ id: string; accessTier: string; entitled: boolean }> };
      };
      expect(checkJson.status.memberCatalogPlugins).toHaveLength(2);
      expect(checkJson.status.memberCatalogPlugins[0]).toMatchObject({
        id: 'member-cloud-pulse',
        accessTier: 'trial_or_paid',
        entitled: false
      });

      // 2. Unauthenticated install attempt -> 401 LOGIN_REQUIRED
      const unauthInstall = await fetch(`${baseUrl}/api/updater/plugins/member-cloud-pulse/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enableOnFirstInstall: true })
      });
      expect(unauthInstall.status).toBe(401);

      // 3. Login via email OTP -> token persisted strictly in my-space/.secrets/czero-account.json
      const loginRes = await fetch(`${baseUrl}/api/member/auth/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'demo@example.com', code: '123456', channel: 'EMAIL' })
      });
      expect(loginRes.status).toBe(200);
      const loginJson = (await loginRes.json()) as Record<string, unknown>;
      expect(JSON.stringify(loginJson)).not.toContain(validToken);
      const secretPath = resolveMemberAccountSecretPath(spaceDir);
      expect(fsSync.existsSync(secretPath)).toBe(true);

      // 4. Logged-in non-member install attempt -> 403 TRIAL_OR_PAID_REQUIRED
      const nonMemberInstall = await fetch(
        `${baseUrl}/api/updater/plugins/member-cloud-pulse/install`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enableOnFirstInstall: true })
        }
      );
      expect(nonMemberInstall.status).toBe(403);

      // 5. Redeem 3-day trial code -> unlocks trial_or_paid, still blocks paid_only!
      const redeemRes = await fetch(`${baseUrl}/api/member/auth/redeem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'TRIAL3D' })
      });
      expect(redeemRes.status).toBe(200);

      const paidOnlyInstall = await fetch(
        `${baseUrl}/api/updater/plugins/member-pro-studio/install`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enableOnFirstInstall: true })
        }
      );
      expect(paidOnlyInstall.status).toBe(403);

      // 6. Install trial_or_paid obfuscated bundle -> succeeds!
      const okInstall = await fetch(`${baseUrl}/api/updater/plugins/member-cloud-pulse/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enableOnFirstInstall: true })
      });
      expect(okInstall.status).toBe(200);
      expect(
        fsSync.existsSync(
          path.join(repoRoot, 'plugins', 'installed', 'member-cloud-pulse', 'plugin.json')
        )
      ).toBe(true);

      // 7. Cloud member gateway call + card write succeed while 3-day trial is active
      const cloudOk = await fetch(
        `${baseUrl}/api/plugins/member-cloud-pulse/bridge/member/cloud`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'pulse', method: 'POST', body: { topic: '测试主题', energyScore: 8 } })
        }
      );
      expect(cloudOk.status).toBe(200);
      const cloudOkJson = (await cloudOk.json()) as { insight: { headline: string } };
      expect(cloudOkJson.insight.headline).toContain('测试主题');

      const writeCardOk = await fetch(`${baseUrl}/api/cards/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packId: 'member-cloud-pulse',
          cardId: 'pulse-history',
          operation: 'append',
          payload: {
            groupId: 'latest-pulse',
            items: [{ id: 'saved-1', text: '测试历史脉搏记录', checked: false }]
          }
        })
      });
      expect(writeCardOk.status).toBe(200);

      // 8. Membership expires -> read-only history preserved, mutations & cloud API strictly blocked!
      mockMembership = {
        ...mockMembership!,
        expiresAt: new Date(Date.now() - 3600_000).toISOString()
      };
      const refreshRes = await fetch(`${baseUrl}/api/member/status?refresh=1`);
      expect(refreshRes.status).toBe(200);

      // Local history still readable
      const wbRes = await fetch(`${baseUrl}/api/workbench`);
      expect(wbRes.status).toBe(200);
      const wbText = await wbRes.text();
      expect(wbText).toContain('测试历史脉搏记录');

      // Local workspace HTML still readable for read-only view
      const assetRes = await fetch(
        `${baseUrl}/api/plugins/member-cloud-pulse/assets/web/index.html`
      );
      expect(assetRes.status).toBe(200);

      // Cloud API blocked with 403
      const cloudBlocked = await fetch(
        `${baseUrl}/api/plugins/member-cloud-pulse/bridge/member/cloud`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'pulse', method: 'POST', body: { topic: '过期请求' } })
        }
      );
      expect(cloudBlocked.status).toBe(403);

      // Card mutation blocked with 403 MEMBERSHIP_READ_ONLY
      const writeBlocked = await fetch(`${baseUrl}/api/cards/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packId: 'member-cloud-pulse',
          cardId: 'pulse-history',
          operation: 'append',
          payload: {
            groupId: 'latest-pulse',
            items: [{ id: 'blocked-1', text: '不应写入', checked: false }]
          }
        })
      });
      expect(writeBlocked.status).toBe(403);
    } finally {
      await server.close();
    }
  });

  it('packs, obfuscates, gates by membership entitlement, and auto-wakes a remote-url member plugin local service', async () => {
    const repoRoot = await makeTempDir('czero-member-wake-repo-');
    const spaceDir = path.join(repoRoot, 'my-space');
    await copyMinimalWorkbenchRepo(repoRoot);

    const probeSrv = http.createServer();
    await new Promise<void>((resolve) => probeSrv.listen(0, '127.0.0.1', () => resolve()));
    const targetPort = (probeSrv.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probeSrv.close(() => resolve()));

    // Author a member remote-url plugin with bundled server + restart script
    const srcDir = await makeTempDir('czero-member-local-src-');
    await fs.mkdir(path.join(srcDir, 'server'), { recursive: true });
    await fs.mkdir(path.join(srcDir, 'scripts'), { recursive: true });
    await fs.writeFile(
      path.join(srcDir, 'plugin.json'),
      JSON.stringify(
        {
          schemaVersion: '2.0.0',
          id: 'member-local-desk',
          name: '会员专属本地工作台',
          version: '1.0.0',
          minWorkbenchVersion: '0.1.0',
          category: 'member',
          accessTier: 'trial_or_paid',
          icon: 'sparkles',
          accentToken: 'indigo',
          description: '会员本地独立工作台插件，支持端口空闲时自动唤起',
          author: 'C-Zero Member',
          slots: {
            nav: 'primary',
            navOrder: 30,
            workspace: {
              kind: 'remote-url',
              url: `http://127.0.0.1:${targetPort}`,
              healthUrl: '/health',
              useProxy: false,
              restartScript: 'scripts/restart.mjs',
              autoStart: true,
              defaultPort: targetPort
            },
            bentoCards: [],
            kb: { enabled: false },
            settingsSchema: []
          },
          permissions: []
        },
        null,
        2
      ),
      'utf-8'
    );

    await fs.writeFile(
      path.join(srcDir, 'server', 'index.mjs'),
      `#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
const banner = '会员本地引擎启动成功';
const port = Number(process.argv[2]);
const pidFile = process.argv[3];
fs.writeFileSync(pidFile, String(process.pid), 'utf-8');
const srv = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ ok: true, banner, pid: process.pid }));
});
srv.listen(port, '127.0.0.1');
process.on('SIGTERM', () => srv.close(() => process.exit(0)));
`,
      'utf-8'
    );

    await fs.writeFile(
      path.join(srcDir, 'scripts', 'restart.mjs'),
      `#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(scriptDir, '..');
const port = Number(process.env.CZERO_PLUGIN_PORT);
const pidFile = path.join(pluginRoot, '.service.pid');
const marker = '会员工作台自动唤起脚本';
if (fs.existsSync(pidFile)) {
  const oldPid = Number(fs.readFileSync(pidFile, 'utf-8').trim());
  if (Number.isInteger(oldPid) && oldPid > 0) {
    try { process.kill(oldPid, 'SIGTERM'); } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
}
const child = spawn(process.execPath, [path.join(pluginRoot, 'server', 'index.mjs'), String(port), pidFile], {
  cwd: pluginRoot,
  env: { ...process.env, MEMBER_MARKER: marker },
  detached: true,
  stdio: 'ignore'
});
child.unref();
`,
      'utf-8'
    );

    const { privateKeyPem } = generateReleaseSigningKeyPair();
    const bundle = await buildSignedMemberPluginBundle({
      pluginDir: srcDir,
      privateKeyPem
    });

    expect(bundle.isObfuscated).toBe(true);
    expect(bundle.obfuscatedFiles).toContain('scripts/restart.mjs');
    expect(bundle.obfuscatedFiles).toContain('server/index.mjs');

    // Extract into plugins/installed/member-local-desk using standard bundle path allowlist
    const installedDir = path.join(repoRoot, 'plugins', 'installed', 'member-local-desk');
    await extractTarGzSafe(bundle.archiveBuffer, installedDir, {
      allowPath: isAllowedPluginBundlePath
    });

    const obfRestart = await fs.readFile(path.join(installedDir, 'scripts', 'restart.mjs'), 'utf-8');
    const obfServer = await fs.readFile(path.join(installedDir, 'server', 'index.mjs'), 'utf-8');
    expect(obfRestart.startsWith('#!/usr/bin/env node\n')).toBe(true);
    expect(obfRestart).not.toContain('会员工作台自动唤起脚本');
    expect(obfServer).not.toContain('会员本地引擎启动成功');

    // Stateful mock auth: start unauthenticated, then activate trial VIP
    const validToken = 'wb_session_token_member_wake_test_1234567890';
    let vipActive = false;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/auth/verify')) {
        vipActive = true;
        return new Response(
          JSON.stringify({
            ok: true,
            sessionToken: validToken,
            sessionExpiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
            user: {
              id: 'u_wake_1',
              phone: null,
              email: 'vip@example.com',
              nickname: '会员用户',
              maskedContact: 'vi***@example.com',
              role: 'USER',
              isVip: true,
              isAnnualVip: true,
              isTrialVip: false,
              isAdmin: false,
              membership: {
                plan: 'ANNUAL_VIP',
                status: 'ACTIVE',
                startsAt: new Date(Date.now() - 3600_000).toISOString(),
                expiresAt: new Date(Date.now() + 86400_000).toISOString(),
                source: 'ORDER'
              },
              expiresAt: new Date(Date.now() + 86400_000).toISOString()
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/auth/me')) {
        return new Response(
          JSON.stringify({
            ok: true,
            authenticated: true,
            user: {
              id: 'u_wake_1',
              phone: null,
              email: 'vip@example.com',
              nickname: '会员用户',
              maskedContact: 'vi***@example.com',
              role: 'USER',
              isVip: vipActive,
              isAnnualVip: vipActive,
              isTrialVip: false,
              isAdmin: false,
              membership: {
                plan: 'ANNUAL_VIP',
                status: vipActive ? 'ACTIVE' : 'EXPIRED',
                startsAt: new Date(Date.now() - 7200_000).toISOString(),
                expiresAt: new Date(
                  vipActive ? Date.now() + 86400_000 : Date.now() - 3600_000
                ).toISOString(),
                source: 'ORDER'
              },
              expiresAt: new Date(
                vipActive ? Date.now() + 86400_000 : Date.now() - 3600_000
              ).toISOString()
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return globalThis.fetch(input, init);
    };

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      repoRoot,
      spaceDir,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      disableUpdaterBackground: true,
      disableWeatherBackground: true,
      updaterApiBaseUrl: 'https://api.c-zero.site/workbench/v1',
      updaterFetch: mockFetch,
      memberFetch: mockFetch
    });

    const port = await server.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const pidFile = path.join(installedDir, '.service.pid');

    try {
      // 1. Installed obfuscated member plugin reports canRestartService & canAutoStartService
      const listJson = (await (await fetch(`${baseUrl}/api/plugins`)).json()) as {
        plugins: Array<{
          id: string;
          canRestartService?: boolean;
          canAutoStartService?: boolean;
        }>;
      };
      const memberPlugin = listJson.plugins.find((p) => p.id === 'member-local-desk');
      expect(memberPlugin?.canRestartService).toBe(true);
      expect(memberPlugin?.canAutoStartService).toBe(true);

      // 2. Unauthenticated user is strictly blocked from auto-waking or restarting the member plugin
      const unauthWake = await fetch(`${baseUrl}/api/plugins/member-local-desk/wake`, {
        method: 'POST'
      });
      expect(unauthWake.status).toBe(401);
      const unauthRestart = await fetch(`${baseUrl}/api/plugins/member-local-desk/restart`, {
        method: 'POST'
      });
      expect(unauthRestart.status).toBe(401);
      expect(fsSync.existsSync(pidFile)).toBe(false);

      // 3. Log in as active VIP -> /wake runs obfuscated scripts/restart.mjs -> launches obfuscated server/index.mjs!
      const loginRes = await fetch(`${baseUrl}/api/member/auth/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'vip@example.com', code: '123456' })
      });
      expect(loginRes.status).toBe(200);

      const wakeRes = await fetch(`${baseUrl}/api/plugins/member-local-desk/wake`, {
        method: 'POST'
      });
      expect(wakeRes.status).toBe(200);
      const wakeJson = (await wakeRes.json()) as {
        ok: boolean;
        action: string;
        woken: boolean;
        health: { online: boolean };
      };
      expect(wakeJson.ok).toBe(true);
      expect(wakeJson.action).toBe('started');
      expect(wakeJson.woken).toBe(true);
      expect(wakeJson.health.online).toBe(true);

      // Verify the obfuscated server actually decoded and returned the Chinese banner
      const liveHealthRes = await fetch(`http://127.0.0.1:${targetPort}/health`);
      expect(liveHealthRes.status).toBe(200);
      expect(await liveHealthRes.json()).toMatchObject({
        ok: true,
        banner: '会员本地引擎启动成功'
      });

      // 4. Toggling autoStart via PATCH stores autoStartOverride in my-space/plugins/state.json
      const patchRes = await fetch(`${baseUrl}/api/plugins/member-local-desk`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoStart: false })
      });
      expect(patchRes.status).toBe(200);
      const patchJson = (await patchRes.json()) as {
        plugin: { canRestartService?: boolean; canAutoStartService?: boolean };
      };
      expect(patchJson.plugin.canRestartService).toBe(true);
      expect(patchJson.plugin.canAutoStartService).toBeFalsy();

      // 5. Membership expires -> wake & restart blocked again (403 MEMBERSHIP_READ_ONLY)
      vipActive = false;
      await fetch(`${baseUrl}/api/member/status?refresh=1`);
      const expiredRestart = await fetch(`${baseUrl}/api/plugins/member-local-desk/restart`, {
        method: 'POST'
      });
      expect(expiredRestart.status).toBe(403);
    } finally {
      try {
        const pid = Number((await fs.readFile(pidFile, 'utf-8')).trim());
        if (Number.isInteger(pid) && pid > 0) {
          process.kill(pid, 'SIGTERM');
        }
      } catch {
        // already stopped
      }
      await server.close();
    }
  });
});
