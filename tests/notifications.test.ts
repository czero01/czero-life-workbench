import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readConnectorSecrets,
  writeConnectorSecrets
} from '../core/connectors/secrets.js';
import {
  appendDingtalkSignatureToUrl,
  clearFeishuTenantTokenCache,
  clearWecomAccessTokenCache,
  computeDingtalkWebhookSign,
  computeFeishuWebhookSign,
  createNotificationHub,
  isWithinQuietHours,
  sendDingtalkWebhook,
  sendFeishuAppMessage,
  sendFeishuWebhook,
  sendWecomAppMessage,
  sendWecomWebhook
} from '../core/notifications/index.js';
import { createWorkbenchServer } from '../core/server/app.js';
import { buildCoreSnapshotBundle } from '../core/sync/packager.js';
import { listSyncableSecretConnectorIds } from '../core/sync/secrets-crypto.js';

const REPO_ROOT = process.cwd();

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('Notification Channels (Feishu, WeCom, DingTalk)', () => {
  beforeEach(() => {
    clearFeishuTenantTokenCache();
    clearWecomAccessTokenCache();
  });

  it('computes Feishu webhook HMAC-SHA256 signature per official spec and sends interactive card', async () => {
    const ts = '1700000000';
    const secret = 'feishu-sec-123';
    const expectedSign = crypto
      .createHmac('sha256', `${ts}\n${secret}`)
      .update('')
      .digest('base64');
    expect(computeFeishuWebhookSign(ts, secret)).toBe(expectedSign);

    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(url),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      });
      return makeJsonResponse({ code: 0, msg: 'success' });
    }) as unknown as typeof fetch;

    const result = await sendFeishuWebhook({
      webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/hook-token-secret',
      webhookSecret: secret,
      payload: {
        title: '周报提醒',
        body: '请在今晚 18:00 前提交周报',
        level: 'warning',
        category: 'countdown',
        url: 'https://my-mac.tailnet.ts.net:4310/#core-focus',
        timestampIso: '2026-12-31T08:00:00.000Z'
      },
      fetchFn: fetchMock,
      nowSec: 1700000000
    });

    expect(result.ok).toBe(true);
    expect(result.channelId).toBe('feishu');
    expect(result.mode).toBe('webhook');
    expect(calls).toHaveLength(1);
    expect(calls[0].body.timestamp).toBe(ts);
    expect(calls[0].body.sign).toBe(expectedSign);
    expect(calls[0].body.msg_type).toBe('interactive');
    const card = calls[0].body.card as { header: { template: string } };
    expect(card.header.template).toBe('orange');
  });

  it('redacts webhook secrets on Feishu webhook errors and provides actionable hint on 19021', async () => {
    const fetchMock = vi.fn(async () =>
      makeJsonResponse({ code: 19021, msg: 'sign match fail for sec-raw-val' })
    ) as unknown as typeof fetch;

    const result = await sendFeishuWebhook({
      webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/tok-abc',
      webhookSecret: 'sec-raw-val',
      payload: {
        title: '测试',
        body: '内容',
        level: 'info',
        category: 'test',
        timestampIso: '2026-12-31T08:00:00.000Z'
      },
      fetchFn: fetchMock
    });

    expect(result.ok).toBe(false);
    expect(result.error).not.toContain('sec-raw-val');
    expect(result.error).toContain('[REDACTED]');
    expect(result.errorHint).toContain('加签校验失败');
  });

  it('sends Feishu Sync reused app message with tenant token caching and permission hints', async () => {
    let tokenFetches = 0;
    const messageCalls: Array<{ url: string; auth: string; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.includes('/tenant_access_token/internal')) {
        tokenFetches += 1;
        return makeJsonResponse({ code: 0, tenant_access_token: 't-token-001', expire: 7200 });
      }
      const headers = (init?.headers ?? {}) as Record<string, string>;
      messageCalls.push({
        url: urlStr,
        auth: headers.Authorization,
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      });
      return makeJsonResponse({ code: 0, data: { message_id: 'om_123' } });
    }) as unknown as typeof fetch;

    const baseOpts = {
      appId: 'cli_a1b2c3d4',
      appSecret: 'app-secret-xyz',
      receiveId: 'ou_user_999',
      payload: {
        title: '早间提醒',
        body: '今天有 2 项截止事项',
        level: 'info' as const,
        category: 'countdown',
        timestampIso: '2026-12-31T08:00:00.000Z'
      },
      fetchFn: fetchMock,
      nowMs: 1_700_000_000_000
    };

    const r1 = await sendFeishuAppMessage(baseOpts);
    const r2 = await sendFeishuAppMessage({ ...baseOpts, nowMs: 1_700_000_060_000 });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(tokenFetches).toBe(1); // cached across sends
    expect(messageCalls).toHaveLength(2);
    expect(messageCalls[0].url).toContain('receive_id_type=open_id');
    expect(messageCalls[0].auth).toBe('Bearer t-token-001');
    expect(messageCalls[0].body.receive_id).toBe('ou_user_999');

    // Verify 99991672 missing scope hint
    clearFeishuTenantTokenCache();
    const scopeFailFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('/tenant_access_token/internal')) {
        return makeJsonResponse({ code: 0, tenant_access_token: 't-token-002', expire: 7200 });
      }
      return makeJsonResponse({ code: 99991672, msg: 'no permission' }, 403);
    }) as unknown as typeof fetch;

    const r3 = await sendFeishuAppMessage({ ...baseOpts, fetchFn: scopeFailFetch });
    expect(r3.ok).toBe(false);
    expect(r3.errorHint).toContain('im:message:send_as_bot');
    expect(r3.errorHint).toContain('cli_a1b2c3d4');
  });

  it('sends WeCom group webhook and self-built app messages with 42001 retry and 60020 hint', async () => {
    const webhookFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        msgtype: string;
        markdown: { content: string };
      };
      expect(body.msgtype).toBe('markdown');
      expect(body.markdown.content).toContain('工作台提醒');
      return makeJsonResponse({ errcode: 0, errmsg: 'ok' });
    }) as unknown as typeof fetch;

    const w1 = await sendWecomWebhook({
      webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-key-1',
      payload: {
        title: '工作台提醒',
        body: '测试正文',
        level: 'success',
        category: 'test'
      },
      fetchFn: webhookFetch
    });
    expect(w1.ok).toBe(true);

    // Self-built app: textcard without URL gracefully falls back to text; retries once on 42001
    let tokenCount = 0;
    let sendCount = 0;
    let lastBody: Record<string, unknown> = {};
    const appFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/cgi-bin/gettoken')) {
        tokenCount += 1;
        return makeJsonResponse({
          errcode: 0,
          access_token: `wc-tok-${tokenCount}`,
          expires_in: 7200
        });
      }
      sendCount += 1;
      lastBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (sendCount === 1) {
        return makeJsonResponse({ errcode: 42001, errmsg: 'access_token expired' });
      }
      return makeJsonResponse({ errcode: 0, errmsg: 'ok' });
    }) as unknown as typeof fetch;

    const w2 = await sendWecomAppMessage({
      corpId: 'ww123456',
      corpSecret: 'wc-secret-001',
      agentId: '1000002',
      toUser: 'zhangsan',
      msgType: 'textcard',
      payload: {
        title: '个人微信提醒',
        body: '无外网 URL 时自动降级纯文本',
        level: 'info',
        category: 'general'
      },
      fetchFn: appFetch
    });
    expect(w2.ok).toBe(true);
    expect(tokenCount).toBe(2);
    expect(sendCount).toBe(2);
    expect(lastBody.msgtype).toBe('text');
    expect(lastBody.agentid).toBe(1000002);
    expect(lastBody.touser).toBe('zhangsan');

    // Trusted IP 60020 hint
    clearWecomAccessTokenCache();
    const ipFailFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('/cgi-bin/gettoken')) {
        return makeJsonResponse({ errcode: 0, access_token: 'wc-tok-ip', expires_in: 7200 });
      }
      return makeJsonResponse({ errcode: 60020, errmsg: 'not allow to access from your ip' });
    }) as unknown as typeof fetch;

    const w3 = await sendWecomAppMessage({
      corpId: 'ww123456',
      corpSecret: 'wc-secret-001',
      agentId: '1000002',
      payload: { title: '测试', body: '内容', level: 'info', category: 'test' },
      fetchFn: ipFailFetch
    });
    expect(w3.ok).toBe(false);
    expect(w3.errorHint).toContain('企业可信 IP');
  });

  it('computes DingTalk HMAC-SHA256 signature, auto-prepends keyword, and sends actionCard when URL set', async () => {
    const tsMs = '1700000000123';
    const secret = 'SECdingtalksecret';
    const expectedSign = crypto
      .createHmac('sha256', secret)
      .update(`${tsMs}\n${secret}`, 'utf8')
      .digest('base64');
    expect(computeDingtalkWebhookSign(tsMs, secret)).toBe(expectedSign);

    const signedUrl = appendDingtalkSignatureToUrl(
      'https://oapi.dingtalk.com/robot/send?access_token=dt-tok-1',
      secret,
      tsMs
    );
    const parsedUrl = new URL(signedUrl);
    expect(parsedUrl.searchParams.get('access_token')).toBe('dt-tok-1');
    expect(parsedUrl.searchParams.get('timestamp')).toBe(tsMs);
    expect(parsedUrl.searchParams.get('sign')).toBe(expectedSign);

    let capturedBody: Record<string, unknown> = {};
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return makeJsonResponse({ errcode: 0, errmsg: 'ok' });
    }) as unknown as typeof fetch;

    const res = await sendDingtalkWebhook({
      webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=dt-tok-1',
      webhookSecret: secret,
      keyword: '工作台',
      payload: {
        title: '任务到期',
        body: '完成季度复盘',
        level: 'urgent',
        category: 'countdown',
        url: 'https://my-mac.tailnet.ts.net:4310/'
      },
      fetchFn: fetchMock,
      nowMs: Number(tsMs)
    });

    expect(res.ok).toBe(true);
    expect(capturedBody.msgtype).toBe('actionCard');
    const card = capturedBody.actionCard as { title: string; singleURL: string };
    expect(card.title).toContain('[工作台]');
    expect(card.singleURL).toBe('https://my-mac.tailnet.ts.net:4310/');
  });
});

describe('NotificationHub Policies, Feishu Sync Reuse & HTTP API', () => {
  let tmpDir: string;

  beforeEach(async () => {
    clearFeishuTenantTokenCache();
    clearWecomAccessTokenCache();
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'czero-ntf-test-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('evaluates overnight and daytime quiet hours accurately', () => {
    const overnight = { enabled: true, start: '23:00', end: '08:00', allowUrgent: true };
    expect(isWithinQuietHours(overnight, new Date(2026, 11, 31, 23, 30))).toBe(true);
    expect(isWithinQuietHours(overnight, new Date(2026, 11, 31, 7, 59))).toBe(true);
    expect(isWithinQuietHours(overnight, new Date(2026, 11, 31, 8, 0))).toBe(false);
    expect(isWithinQuietHours(overnight, new Date(2026, 11, 31, 14, 0))).toBe(false);

    const midday = { enabled: true, start: '12:00', end: '14:00', allowUrgent: false };
    expect(isWithinQuietHours(midday, new Date(2026, 11, 31, 12, 30))).toBe(true);
    expect(isWithinQuietHours(midday, new Date(2026, 11, 31, 15, 0))).toBe(false);
  });

  it('detects existing Feishu Sync config/secrets/openId and reuses them cleanly without leaking secrets', async () => {
    // Seed existing Feishu Sync config + state + secret
    const syncDir = path.join(tmpDir, 'sync');
    await fs.mkdir(syncDir, { recursive: true });
    await fs.writeFile(
      path.join(syncDir, 'feishu-config.json'),
      JSON.stringify({
        schemaVersion: 1,
        enabled: true,
        appId: 'cli_reuse_999',
        apiBaseUrl: 'https://open.feishu.cn',
        authBaseUrl: 'https://accounts.feishu.cn',
        folderName: 'C-Zero LifeOS 工作台'
      }),
      'utf-8'
    );
    await fs.writeFile(
      path.join(syncDir, 'feishu-state.json'),
      JSON.stringify({
        schemaVersion: 1,
        deviceId: 'dev-12345678',
        oauthUser: {
          name: '徐同学',
          openId: 'ou_abcdef123456'
        }
      }),
      'utf-8'
    );
    await writeConnectorSecrets(tmpDir, 'feishu-sync', {
      appSecret: 'sync-app-secret-007',
      accessToken: 'u-access-token'
    });

    const sentTargets: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/tenant_access_token/internal')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          app_id: string;
          app_secret: string;
        };
        expect(body.app_id).toBe('cli_reuse_999');
        expect(body.app_secret).toBe('sync-app-secret-007');
        return makeJsonResponse({ code: 0, tenant_access_token: 't-reuse-1', expire: 7200 });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as { receive_id: string };
      sentTargets.push(body.receive_id);
      return makeJsonResponse({ code: 0, data: { message_id: 'om_reused' } });
    }) as unknown as typeof fetch;

    const hub = createNotificationHub({
      spaceDir: tmpDir,
      repoRoot: REPO_ROOT,
      fetchFn: fetchMock
    });

    const initial = await hub.getStatus();
    expect(initial.feishuSyncReuse.available).toBe(true);
    expect(initial.feishuSyncReuse.appId).toBe('cli_reuse_999');
    expect(initial.feishuSyncReuse.userName).toBe('徐同学');
    expect(initial.feishuSyncReuse.openIdMasked).toBe('••••3456');
    // Plaintext secret MUST NOT appear in serialized status
    expect(JSON.stringify(initial)).not.toContain('sync-app-secret-007');
    expect(JSON.stringify(initial)).not.toContain('ou_abcdef123456');

    await hub.updateConfig({
      channels: {
        feishu: { enabled: true, mode: 'feishu-sync-app' }
      }
    });

    const testRes = await hub.testChannel({ channelId: 'feishu' });
    expect(testRes.ok).toBe(true);
    expect(sentTargets).toEqual(['ou_abcdef123456']);
  });

  it('isolates secrets in .secrets/notifications.json, syncs config & encrypted secrets, and respects quiet hours + dedupe', async () => {
    let currentTime = new Date(2026, 11, 31, 23, 30, 0); // 23:30 (quiet hours)
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      calls.push(String(url));
      return makeJsonResponse({ errcode: 0, code: 0, errmsg: 'ok', msg: 'success' });
    }) as unknown as typeof fetch;

    const hub = createNotificationHub({
      spaceDir: tmpDir,
      repoRoot: REPO_ROOT,
      fetchFn: fetchMock,
      now: () => currentTime
    });

    const updated = await hub.updateConfig({
      quietHours: { enabled: true, start: '23:00', end: '08:00', allowUrgent: true },
      channels: {
        wecom: { enabled: true, mode: 'webhook' }
      },
      secrets: {
        wecomWebhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=secret-wecom-9999'
      }
    });

    // Config file must NOT contain webhook URL
    const rawConfig = await fs.readFile(path.join(tmpDir, 'notifications', 'config.json'), 'utf-8');
    expect(rawConfig).not.toContain('secret-wecom-9999');

    // Secret file MUST contain webhook URL & be included in syncable secrets
    const storedSecrets = await readConnectorSecrets(tmpDir, 'notifications');
    expect(storedSecrets.wecomWebhookUrl).toContain('secret-wecom-9999');
    const syncableSecretIds = await listSyncableSecretConnectorIds(tmpDir);
    expect(syncableSecretIds).toContain('notifications');

    // Core snapshot bundle MUST include notifications/config.json
    const snapshotBundle = await buildCoreSnapshotBundle(tmpDir, {
      deviceId: 'dev-test-1234',
      includeChatSessions: false
    });
    expect(snapshotBundle.bundle.files['notifications/config.json']).toBeTruthy();

    // Masked preview in status
    expect(updated.secrets.wecomWebhookUrl.hasSecret).toBe(true);
    expect(updated.secrets.wecomWebhookUrl.maskedPreview).toContain('••••');
    expect(updated.secrets.wecomWebhookUrl.maskedPreview).not.toContain('secret-wecom');

    // During quiet hours: normal info is suppressed, urgent breaks through
    const infoRes = await hub.send({ title: '普通通知', body: '夜间静默', level: 'info' });
    expect(infoRes.suppressed).toBe(true);
    expect(infoRes.suppressedReason).toBe('quiet-hours');
    expect(calls).toHaveLength(0);

    const urgentRes = await hub.send({
      title: '紧急告警',
      body: '突破免打扰',
      level: 'urgent',
      dedupeKey: 'alert:1',
      cooldownMs: 60_000
    });
    expect(urgentRes.ok).toBe(true);
    expect(calls).toHaveLength(1);

    // Same dedupeKey within cooldown is suppressed
    const dupRes = await hub.send({
      title: '紧急告警',
      body: '重复消息',
      level: 'urgent',
      dedupeKey: 'alert:1',
      cooldownMs: 60_000
    });
    expect(dupRes.suppressed).toBe(true);
    expect(dupRes.suppressedReason).toBe('deduped-cooldown');
    expect(calls).toHaveLength(1);

    // After cooldown expires, sends again
    currentTime = new Date(2026, 11, 31, 23, 32, 0);
    const afterCooldown = await hub.send({
      title: '紧急告警',
      body: '冷却后再次触发',
      level: 'urgent',
      dedupeKey: 'alert:1',
      cooldownMs: 60_000
    });
    expect(afterCooldown.ok).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('scans countdown-alert cards and deduplicates alerts per event per day', async () => {
    // Seed minimal layout + core-subscriptions countdown card data
    await fs.writeFile(
      path.join(tmpDir, 'layout.json'),
      JSON.stringify({
        schemaVersion: '2.0.0',
        activeTheme: 'czero-editorial',
        colorMode: 'light',
        enabledPacks: ['core-subscriptions'],
        bentoCards: []
      }),
      'utf-8'
    );
    const dataDir = path.join(tmpDir, 'data', 'core-subscriptions');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(
      path.join(dataDir, 'renewal-calendar.json'),
      JSON.stringify({
        title: '续费倒计时',
        events: [
          {
            id: 'domain-renewal',
            label: '域名续费',
            targetDate: '2026-12-31',
            severity: 'urgent',
            note: '记得检查自动扣款'
          }
        ]
      }),
      'utf-8'
    );

    const sentTitles: string[] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        markdown?: { title?: string };
      };
      if (parsed.markdown?.title) sentTitles.push(parsed.markdown.title);
      return makeJsonResponse({ errcode: 0, errmsg: 'ok' });
    }) as unknown as typeof fetch;

    const hub = createNotificationHub({
      spaceDir: tmpDir,
      repoRoot: REPO_ROOT,
      fetchFn: fetchMock,
      now: () => new Date(2026, 11, 31, 9, 0, 0)
    });

    await hub.updateConfig({
      channels: { dingtalk: { enabled: true } },
      secrets: {
        dingtalkWebhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=dt-countdown'
      }
    });

    const firstRun = await hub.checkCountdownAlerts();
    const secondRun = await hub.checkCountdownAlerts();
    expect(firstRun).toBe(1);
    expect(secondRun).toBe(0); // deduped for today
    expect(sentTitles[0]).toContain('域名续费');
  });

  it('serves /api/notifications endpoints and fans out across Feishu + WeCom + DingTalk', async () => {
    const receivedUrls: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      receivedUrls.push(String(url));
      return makeJsonResponse({ code: 0, errcode: 0, msg: 'success', errmsg: 'ok' });
    }) as unknown as typeof fetch;

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir: tmpDir,
      repoRoot: REPO_ROOT,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      disableUpdaterBackground: true,
      notificationFetch: mockFetch
    });

    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;
    try {
      // 1. Initial status
      const s0 = await fetch(`${base}/api/notifications/status`);
      expect(s0.status).toBe(200);
      const j0 = (await s0.json()) as {
        ok: boolean;
        status: { enabledChannelCount: number; readyChannelCount: number };
      };
      expect(j0.ok).toBe(true);
      expect(j0.status.enabledChannelCount).toBe(0);

      // 2. Configure all 3 channels
      const putRes = await fetch(`${base}/api/notifications/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channels: {
            feishu: { enabled: true, mode: 'webhook' },
            wecom: { enabled: true, mode: 'webhook' },
            dingtalk: { enabled: true, keyword: 'C-Zero' }
          },
          secrets: {
            feishuWebhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/fs-hook-1',
            wecomWebhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wc-hook-1',
            dingtalkWebhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=dt-hook-1'
          }
        })
      });
      expect(putRes.status).toBe(200);
      const putJson = (await putRes.json()) as {
        ok: boolean;
        status: { enabledChannelCount: number; readyChannelCount: number };
      };
      expect(putJson.status.enabledChannelCount).toBe(3);
      expect(putJson.status.readyChannelCount).toBe(3);

      // 3. Test all enabled channels (fan-out to all 3)
      const testRes = await fetch(`${base}/api/notifications/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      expect(testRes.status).toBe(200);
      const testJson = (await testRes.json()) as {
        ok: boolean;
        sentCount: number;
        failedCount: number;
      };
      expect(testJson.ok).toBe(true);
      expect(testJson.sentCount).toBe(3);
      expect(testJson.failedCount).toBe(0);
      expect(receivedUrls).toHaveLength(3);

      // 4. Custom send endpoint targeting single channel
      const sendRes = await fetch(`${base}/api/notifications/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '自定义脚本通知',
          body: '任务已完成',
          level: 'success',
          channels: ['dingtalk']
        })
      });
      expect(sendRes.status).toBe(200);
      const sendJson = (await sendRes.json()) as { ok: boolean; sentCount: number };
      expect(sendJson.ok).toBe(true);
      expect(sendJson.sentCount).toBe(1);

      // 5. Clear history
      const delRes = await fetch(`${base}/api/notifications/history`, {
        method: 'DELETE'
      });
      expect(delRes.status).toBe(200);
      const delJson = (await delRes.json()) as {
        ok: boolean;
        status: { recentHistory: unknown[] };
      };
      expect(delJson.status.recentHistory).toHaveLength(0);
    } finally {
      await server.close();
    }
  });
});
