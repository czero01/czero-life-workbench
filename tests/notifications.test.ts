import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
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
  computeDingtalkWebhookSign,
  computeFeishuWebhookSign,
  createNotificationHub,
  isWithinQuietHours,
  maskWebhookOrSecret,
  normalizeBarkCredentials,
  parseBarkCredentials,
  sendBarkNotification,
  sendDesktopNotification,
  sendDingtalkWebhook,
  sendFeishuAppMessage,
  sendFeishuWebhook,
  sendNtfyNotification,
  sendWecomWebhook,
  type ExecFileFn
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
    expect(r3.error).toContain('99991672');
    expect(r3.error).toContain('im:message:send_as_bot');
    expect(r3.errorHint).toContain('im:message:send_as_bot');
    expect(r3.errorHint).toContain('https://open.feishu.cn/app/cli_a1b2c3d4/auth');
    expect(r3.errorHint).toContain('https://open.feishu.cn/app/cli_a1b2c3d4/version/create');

    // Verify 230006 bot ability not enabled hint
    clearFeishuTenantTokenCache();
    const botAbilityFailFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('/tenant_access_token/internal')) {
        return makeJsonResponse({ code: 0, tenant_access_token: 't-token-003', expire: 7200 });
      }
      return makeJsonResponse({ code: 230006, msg: 'bot ability is not activated' }, 400);
    }) as unknown as typeof fetch;

    const r4 = await sendFeishuAppMessage({ ...baseOpts, fetchFn: botAbilityFailFetch });
    expect(r4.ok).toBe(false);
    expect(r4.error).toContain('230006');
    expect(r4.errorHint).toContain('添加应用能力');
    expect(r4.errorHint).toContain('https://open.feishu.cn/app/cli_a1b2c3d4/version/create');

    // Verify 230027 availability scope hint & chat_id summary
    clearFeishuTenantTokenCache();
    const availFailFetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('/tenant_access_token/internal')) {
        return makeJsonResponse({ code: 0, tenant_access_token: 't-token-004', expire: 7200 });
      }
      return makeJsonResponse({ code: 230027, msg: 'out of availability' }, 403);
    }) as unknown as typeof fetch;
    const r5 = await sendFeishuAppMessage({ ...baseOpts, fetchFn: availFailFetch });
    expect(r5.ok).toBe(false);
    expect(r5.error).toContain('230027');
    expect(r5.errorHint).toContain('可用范围');

    clearFeishuTenantTokenCache();
    const r6 = await sendFeishuAppMessage({
      ...baseOpts,
      receiveId: 'oc_group_123',
      receiveIdType: 'chat_id'
    });
    expect(r6.ok).toBe(true);
    expect(r6.summary).toBe('已通过飞书应用发送到指定群聊');
  });

  it('sends WeCom group webhook markdown and provides actionable hint on invalid webhook key (93000)', async () => {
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
    expect(w1.mode).toBe('webhook');

    const failFetch = vi.fn(async () =>
      makeJsonResponse({ errcode: 93000, errmsg: 'invalid webhook url' })
    ) as unknown as typeof fetch;

    const w2 = await sendWecomWebhook({
      webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=wecom-bad-key',
      payload: { title: '测试', body: '内容', level: 'info', category: 'test' },
      fetchFn: failFetch
    });
    expect(w2.ok).toBe(false);
    expect(w2.errorHint).toContain('Webhook 地址无效');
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

  it('normalizes Bark full URLs and bare keys, maps urgent -> timeSensitive, and redacts key on error', async () => {
    expect(
      normalizeBarkCredentials('https://api.day.app/MyBarkKey999/这里改成你自己的推送内容')
    ).toEqual({
      serverUrl: 'https://api.day.app',
      deviceKey: 'MyBarkKey999'
    });
    expect(
      normalizeBarkCredentials('BareKey123', 'https://bark.selfhost.local/')
    ).toEqual({
      serverUrl: 'https://bark.selfhost.local',
      deviceKey: 'BareKey123'
    });
    // Bark iOS App curl GET / POST / JSON snippets
    expect(
      normalizeBarkCredentials(
        "curl -X GET 'https://api.day.app/PR36arToEbaUumPTCAGVxV/title/body?group=example&ttl=600'"
      )
    ).toEqual({
      serverUrl: 'https://api.day.app',
      deviceKey: 'PR36arToEbaUumPTCAGVxV'
    });
    expect(
      normalizeBarkCredentials(
        'curl -X GET "https://api.day.app/PR36arToEbaUumPTCAGVxV/Test Title/Test Body?group=example"'
      )
    ).toEqual({
      serverUrl: 'https://api.day.app',
      deviceKey: 'PR36arToEbaUumPTCAGVxV'
    });
    expect(
      normalizeBarkCredentials(
        'curl -X GET ‘https://api.day.app/PR36arToEbaUumPTCAGVxV/title/body?group=example&ttl=600’'
      )
    ).toEqual({
      serverUrl: 'https://api.day.app',
      deviceKey: 'PR36arToEbaUumPTCAGVxV'
    });
    expect(
      normalizeBarkCredentials(
        "curl -X POST 'https://api.day.app/PR36arToEbaUumPTCAGVxV' -d 'title=title&body=body&group=example'"
      )
    ).toEqual({
      serverUrl: 'https://api.day.app',
      deviceKey: 'PR36arToEbaUumPTCAGVxV'
    });
    expect(
      normalizeBarkCredentials(
        "curl -X POST 'https://api.day.app/push' -d 'device_key=PR36arToEbaUumPTCAGVxV&body=hello'"
      )
    ).toEqual({
      serverUrl: 'https://api.day.app',
      deviceKey: 'PR36arToEbaUumPTCAGVxV'
    });
    expect(
      normalizeBarkCredentials(
        `curl -X "POST" "https://api.day.app/push" \\\n  -H 'Content-Type: application/json; charset=utf-8' \\\n  -d $'{"icon":"https://day.app/avatar.jpg","body":"Test","device_key":"PR36arToEbaUumPTCAGVxV"}'`
      )
    ).toEqual({
      serverUrl: 'https://api.day.app',
      deviceKey: 'PR36arToEbaUumPTCAGVxV'
    });
    expect(
      normalizeBarkCredentials(
        `curl -d '{"icon":"https://day.app/avatar.jpg","device_keys":["PR36arToEbaUumPTCAGVxV"]}' 'https://bark.selfhost.local/bark/push'`
      )
    ).toEqual({
      serverUrl: 'https://bark.selfhost.local/bark',
      deviceKey: 'PR36arToEbaUumPTCAGVxV'
    });
    // Incomplete or malformed inputs must yield empty deviceKey
    expect(parseBarkCredentials('https://api.day.app/').deviceKey).toBe('');
    expect(parseBarkCredentials("curl -X GET 'https://api.day.app/'").deviceKey).toBe('');
    expect(parseBarkCredentials('https://api.day.app/push').deviceKey).toBe('');
    expect(
      parseBarkCredentials(`curl -X POST 'https://api.day.app/push' -d '{"body":"hi"}'`).deviceKey
    ).toBe('');
    expect(parseBarkCredentials('curl -X GET').deviceKey).toBe('');

    // Masked previews never leak full Device Key and properly parse curl or multi-segment URLs
    const curlPreview = maskWebhookOrSecret(
      'barkDeviceKey',
      "curl -X GET 'https://api.day.app/PR36arToEbaUumPTCAGVxV/title/body?group=example&ttl=600'"
    );
    expect(curlPreview).toBe('https://api.day.app/PR36••••GVxV');
    expect(curlPreview).not.toContain('PR36arToEbaUumPTCAGVxV');
    expect(
      maskWebhookOrSecret(
        'barkDeviceKey',
        'https://api.day.app/PR36arToEbaUumPTCAGVxV/title/body'
      )
    ).toBe('https://api.day.app/PR36••••GVxV');

    let capturedUrl = '';
    let capturedBody: Record<string, unknown> = {};
    const okFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return makeJsonResponse({ code: 200, message: 'success' });
    }) as unknown as typeof fetch;

    const r1 = await sendBarkNotification({
      deviceKeyOrUrl: 'https://api.day.app/SecretBarkKey888/',
      group: 'C-Zero LifeOS',
      sound: 'bell',
      levelMode: 'auto',
      payload: {
        title: '护照即将到期',
        body: '还剩 1 天',
        level: 'urgent',
        category: 'countdown',
        url: 'https://my-mac.tailnet.ts.net:4310/'
      },
      fetchFn: okFetch
    });

    expect(r1.ok).toBe(true);
    expect(capturedUrl).toBe('https://api.day.app/push');
    expect(capturedBody.device_key).toBe('SecretBarkKey888');
    expect(capturedBody.level).toBe('timeSensitive');
    expect(capturedBody.sound).toBe('bell');
    expect(capturedBody.url).toBe('https://my-mac.tailnet.ts.net:4310/');

    const errFetch = vi.fn(async () =>
      makeJsonResponse({ code: 400, message: 'invalid key SecretBarkKey888' }, 400)
    ) as unknown as typeof fetch;
    const r2 = await sendBarkNotification({
      deviceKeyOrUrl: 'SecretBarkKey888',
      payload: { title: '测试', body: '正文', level: 'info', category: 'test' },
      fetchFn: errFetch
    });
    expect(r2.ok).toBe(false);
    expect(r2.error).not.toContain('SecretBarkKey888');
    expect(r2.error).toContain('[REDACTED]');
    expect(r2.errorHint).toContain('Device Key');
  });

  it('publishes ntfy JSON messages with UTF-8 Chinese titles, bearer token, and rate-limit hints', async () => {
    let capturedUrl = '';
    let capturedAuth = '';
    let capturedBody: Record<string, unknown> = {};
    const okFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url);
      capturedAuth = ((init?.headers ?? {}) as Record<string, string>).Authorization ?? '';
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return makeJsonResponse({ id: 'ntfy-msg-1' });
    }) as unknown as typeof fetch;

    const r1 = await sendNtfyNotification({
      serverUrl: 'https://ntfy.sh/',
      topic: 'czero-private-topic-99',
      accessToken: 'tk_secret_token_123',
      payload: {
        title: '重要日程提醒',
        body: '下午 3 点产品评审',
        level: 'warning',
        category: 'countdown',
        url: 'https://my-mac.tailnet.ts.net:4310/'
      },
      fetchFn: okFetch
    });

    expect(r1.ok).toBe(true);
    expect(capturedUrl).toBe('https://ntfy.sh');
    expect(capturedAuth).toBe('Bearer tk_secret_token_123');
    expect(capturedBody.topic).toBe('czero-private-topic-99');
    expect(capturedBody.title).toBe('重要日程提醒');
    expect(capturedBody.priority).toBe(4);
    expect(capturedBody.click).toBe('https://my-mac.tailnet.ts.net:4310/');

    const limitFetch = vi.fn(async () =>
      makeJsonResponse({ error: 'too many requests' }, 429)
    ) as unknown as typeof fetch;
    const r2 = await sendNtfyNotification({
      topic: 'czero-private-topic-99',
      payload: { title: '测试', body: '正文', level: 'info', category: 'test' },
      fetchFn: limitFetch
    });
    expect(r2.ok).toBe(false);
    expect(r2.errorHint).toContain('250 条');
  });

  it('sends desktop native notifications safely across macOS (fallback to argv osascript), Windows, and Linux', async () => {
    // 1. macOS: terminal-notifier ENOENT -> safe argv osascript fallback (quotes/special chars passed as argv)
    const macCalls: Array<{ file: string; args: string[] }> = [];
    const macExec: ExecFileFn = async (file, args) => {
      macCalls.push({ file, args });
      if (file === 'terminal-notifier') {
        const err = new Error('not found') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      }
      return { stdout: '', stderr: '' };
    };
    const macRes = await sendDesktopNotification({
      platform: 'darwin',
      execFileFn: macExec,
      payload: {
        title: '引号测试 "hello" $(rm -rf)',
        body: '第一行\n第二行',
        level: 'warning',
        category: 'test',
        url: 'http://127.0.0.1:4310/#notifications'
      }
    });
    expect(macRes.ok).toBe(true);
    expect(macRes.mode).toBe('macos-osascript');
    expect(macCalls.map((c) => c.file)).toEqual(['terminal-notifier', 'osascript']);
    expect(macCalls[1].args).toContain('引号测试 "hello" $(rm -rf)');

    // 2. Windows: passes title/body strictly via environment variables
    let winEnv: NodeJS.ProcessEnv | undefined;
    const winExec: ExecFileFn = async (_file, _args, opts) => {
      winEnv = opts?.env;
      return { stdout: '', stderr: '' };
    };
    const winRes = await sendDesktopNotification({
      platform: 'win32',
      execFileFn: winExec,
      payload: { title: 'Win标题', body: 'Win内容', level: 'info', category: 'test' }
    });
    expect(winRes.ok).toBe(true);
    expect(winRes.mode).toBe('windows-toast');
    expect(winEnv?.CZERO_NTF_TITLE).toBe('Win标题');
    expect(winEnv?.CZERO_NTF_BODY).toBe('Win内容');

    // 3. Linux: notify-send
    const linuxCalls: Array<{ file: string; args: string[] }> = [];
    const linuxExec: ExecFileFn = async (file, args) => {
      linuxCalls.push({ file, args });
      return { stdout: '', stderr: '' };
    };
    const linuxRes = await sendDesktopNotification({
      platform: 'linux',
      execFileFn: linuxExec,
      payload: { title: 'Linux告警', body: '磁盘空间不足', level: 'urgent', category: 'system' }
    });
    expect(linuxRes.ok).toBe(true);
    expect(linuxRes.mode).toBe('linux-notify-send');
    expect(linuxCalls[0].file).toBe('notify-send');
    expect(linuxCalls[0].args).toContain('--urgency=critical');
  });

  it('routes desktop notifications through the authenticated Tauri desktop bridge without falling back to osascript', async () => {
    const execCalls: string[] = [];
    const execStub: ExecFileFn = async (file) => {
      execCalls.push(file);
      return { stdout: '', stderr: '' };
    };

    const received: Array<{
      auth?: string;
      url?: string;
      body: Record<string, unknown>;
    }> = [];

    let nextResponse: { status: number; body: Record<string, unknown> } = {
      status: 200,
      body: {
        ok: true,
        mode: 'desktop-shell-macos',
        summary: '已发送 C-Zero LifeOS 桌面原生通知'
      }
    };

    const bridgeServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        received.push({
          auth: req.headers.authorization,
          url: req.url,
          body: JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Record<string, unknown>
        });
        res.writeHead(nextResponse.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(nextResponse.body));
      });
    });

    await new Promise<void>((resolve) => bridgeServer.listen(0, '127.0.0.1', resolve));
    const addr = bridgeServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const okRes = await sendDesktopNotification({
        platform: 'darwin',
        execFileFn: execStub,
        desktopBridgeUrl: `http://127.0.0.1:${port}`,
        desktopBridgeToken: 'secret-bridge-token-123',
        sound: true,
        payload: {
          title: '订阅到期提醒：iCloud 云空间',
          body: '板块：订阅管理\n明天到期',
          level: 'warning',
          category: 'subscription-renewal',
          url: 'http://127.0.0.1:51454/#pack/core-subscriptions/renewal-calendar'
        }
      });

      expect(okRes.ok).toBe(true);
      expect(okRes.mode).toBe('desktop-shell-macos');
      expect(execCalls).toEqual([]); // Must NOT invoke osascript or terminal-notifier
      expect(received).toHaveLength(1);
      expect(received[0].url).toBe('/notify');
      expect(received[0].auth).toBe('Bearer secret-bridge-token-123');
      expect(received[0].body).toMatchObject({
        title: '订阅到期提醒：iCloud 云空间',
        subtitle: 'C-Zero LifeOS · 重要提醒',
        body: '板块：订阅管理 · 明天到期',
        level: 'warning',
        category: 'subscription-renewal',
        sound: true,
        url: 'http://127.0.0.1:51454/#pack/core-subscriptions/renewal-calendar'
      });

      // When macOS denies C-Zero LifeOS notification permission, report clearly and never fall back to Script Editor
      nextResponse = {
        status: 200,
        body: {
          ok: false,
          mode: 'desktop-shell-macos',
          error: 'macOS 系统已关闭 C-Zero LifeOS 的通知权限',
          errorHint: '请前往「系统设置 → 通知 → C-Zero LifeOS」开启允许通知。'
        }
      };

      const deniedRes = await sendDesktopNotification({
        platform: 'darwin',
        execFileFn: execStub,
        desktopBridgeUrl: `http://127.0.0.1:${port}`,
        desktopBridgeToken: 'secret-bridge-token-123',
        payload: {
          title: '测试',
          body: '权限关闭测试',
          level: 'info',
          category: 'test'
        }
      });

      expect(deniedRes.ok).toBe(false);
      expect(deniedRes.mode).toBe('desktop-shell-macos');
      expect(deniedRes.errorHint).toContain('C-Zero LifeOS');
      expect(execCalls).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => bridgeServer.close(() => resolve()));
    }
  });
});

describe('NotificationHub Policies, Feishu Sync Reuse & HTTP API', () => {
  let tmpDir: string;

  beforeEach(async () => {
    clearFeishuTenantTokenCache();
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
        desktop: { enabled: false },
        wecom: { enabled: true }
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

  it('normalizes Bark curl snippets on save, syncs self-hosted serverUrl, rejects incomplete keys, and handles legacy saved curl secrets', async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({
        url: String(url),
        body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      });
      return makeJsonResponse({ code: 200, message: 'success' });
    }) as unknown as typeof fetch;

    const hub = createNotificationHub({
      spaceDir: tmpDir,
      repoRoot: REPO_ROOT,
      fetchFn: fetchMock
    });

    // Rejects incomplete Bark curl / bare host URL
    await expect(
      hub.updateConfig({
        secrets: { barkDeviceKey: "curl -X GET 'https://api.day.app/'" }
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });

    // Saves normalized Device Key and syncs serverUrl from pasted curl snippet
    const saved = await hub.updateConfig({
      channels: { bark: { enabled: true } },
      secrets: {
        barkDeviceKey:
          "curl -X GET 'https://bark.selfhost.local/PR36arToEbaUumPTCAGVxV/title/body?group=example&ttl=600'"
      }
    });
    expect(saved.config.channels.bark.serverUrl).toBe('https://bark.selfhost.local');
    expect(saved.readiness.bark.ready).toBe(true);
    expect(saved.secrets.barkDeviceKey.maskedPreview).toBe(
      'https://bark.selfhost.local/PR36••••GVxV'
    );

    const stored = await readConnectorSecrets(tmpDir, 'notifications');
    expect(stored.barkDeviceKey).toBe('PR36arToEbaUumPTCAGVxV');

    const test1 = await hub.testChannel({ channelId: 'bark' });
    expect(test1.ok).toBe(true);
    expect(requests[0]).toMatchObject({
      url: 'https://bark.selfhost.local/push',
      body: { device_key: 'PR36arToEbaUumPTCAGVxV' }
    });

    // Legacy already-saved raw curl string in .secrets also works immediately without re-saving
    await writeConnectorSecrets(tmpDir, 'notifications', {
      barkDeviceKey:
        "curl -X GET 'https://api.day.app/PR36arToEbaUumPTCAGVxV/title/body?group=example&ttl=600'"
    });
    const legacyStatus = await hub.getStatus();
    expect(legacyStatus.readiness.bark.ready).toBe(true);
    expect(legacyStatus.secrets.barkDeviceKey.maskedPreview).toBe(
      'https://api.day.app/PR36••••GVxV'
    );
    const test2 = await hub.testChannel({ channelId: 'bark' });
    expect(test2.ok).toBe(true);
    expect(requests[1]).toMatchObject({
      url: 'https://api.day.app/push',
      body: { device_key: 'PR36arToEbaUumPTCAGVxV' }
    });
  });

  it('enables desktop by default, emits built-in in-app alerts, and ignores legacy browser config while keeping history readable', async () => {
    // Seed legacy config.json & history.json that still reference the removed browser channel
    const ntfDir = path.join(tmpDir, 'notifications');
    await fs.mkdir(ntfDir, { recursive: true });
    await fs.writeFile(
      path.join(ntfDir, 'config.json'),
      JSON.stringify({
        schemaVersion: 1,
        enabled: true,
        channels: {
          browser: { enabled: true, toastInForeground: true, nativePopup: true },
          desktop: { enabled: true, sound: true }
        }
      }),
      'utf-8'
    );
    await fs.writeFile(
      path.join(ntfDir, 'history.json'),
      JSON.stringify({
        schemaVersion: 1,
        updatedAt: '2026-12-30T10:00:00.000Z',
        dedupeSentAt: {},
        entries: [
          {
            id: 'legacy-1',
            title: '旧版历史记录',
            body: '升级前留存的浏览器广播记录',
            level: 'info',
            category: 'general',
            source: 'manual',
            createdAt: '2026-12-30T10:00:00.000Z',
            deliveries: [{ channelId: 'browser', mode: 'sse-toast', ok: true, durationMs: 0 }]
          }
        ]
      }),
      'utf-8'
    );

    const desktopCalls: string[] = [];
    const inAppAlerts: Array<{ id: string; title: string }> = [];
    const hub = createNotificationHub({
      spaceDir: tmpDir,
      repoRoot: REPO_ROOT,
      platform: 'darwin',
      execFileFn: async (file) => {
        desktopCalls.push(file);
        return { stdout: '', stderr: '' };
      },
      onInAppNotification: (evt) => {
        inAppAlerts.push({ id: evt.id, title: evt.title });
        return 1;
      }
    });

    const status = await hub.getStatus();
    expect(status.enabledChannelCount).toBe(1);
    expect(status.readyChannelCount).toBe(1);
    expect(status.readiness.desktop.enabled).toBe(true);
    expect('browser' in status.readiness).toBe(false);
    expect(status.recentHistory).toHaveLength(1);
    expect(status.recentHistory[0].deliveries[0].channelId).toBe('browser');

    // Dispatching sends to desktop AND triggers built-in in-app alert automatically
    const sent = await hub.send({ title: '站内内置横幅', body: '默认随通知触发' });
    expect(sent.ok).toBe(true);
    expect(sent.sentCount).toBe(1);
    expect(desktopCalls.length).toBeGreaterThanOrEqual(1);
    expect(inAppAlerts).toHaveLength(1);
    expect(inAppAlerts[0].title).toBe('站内内置横幅');

    // Legacy send input targeting only 'browser' is safely ignored instead of throwing
    const legacyOnly = await hub.send({
      title: '旧插件调用',
      body: '仅指定 browser',
      channels: ['browser']
    });
    expect(legacyOnly.suppressed).toBe(true);
    expect(legacyOnly.suppressedReason).toBe('no-enabled-channels');

    // Saving config strips the obsolete browser block cleanly
    await hub.updateConfig({ channels: { desktop: { sound: false } } });
    const rawSaved = await fs.readFile(path.join(ntfDir, 'config.json'), 'utf-8');
    expect(rawSaved).not.toContain('"browser"');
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
    const inAppUrls: Array<string | undefined> = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        markdown?: { title?: string };
        actionCard?: { title?: string; singleURL?: string };
      };
      const title = parsed.markdown?.title ?? parsed.actionCard?.title;
      if (title) sentTitles.push(title);
      return makeJsonResponse({ errcode: 0, errmsg: 'ok' });
    }) as unknown as typeof fetch;

    const hub = createNotificationHub({
      spaceDir: tmpDir,
      repoRoot: REPO_ROOT,
      fetchFn: fetchMock,
      execFileFn: async () => ({ stdout: '', stderr: '' }),
      getLocalWorkbenchUrl: () => 'http://127.0.0.1:4310/#notifications',
      onInAppNotification: (evt) => {
        inAppUrls.push(evt.url);
      },
      now: () => new Date(2026, 11, 31, 9, 0, 0)
    });

    await hub.updateConfig({
      channels: { desktop: { enabled: false }, dingtalk: { enabled: true } },
      secrets: {
        dingtalkWebhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=dt-countdown'
      }
    });

    const firstRun = await hub.checkCountdownAlerts();
    const secondRun = await hub.checkCountdownAlerts();
    expect(firstRun.sentCount).toBe(1);
    expect(firstRun.matchedCount).toBe(1);
    expect(secondRun.sentCount).toBe(0); // deduped for today
    expect(sentTitles[0]).toContain('域名续费');
    expect(inAppUrls[0]).toBe('http://127.0.0.1:4310/#pack/core-subscriptions/renewal-calendar');

    // Respects core-subscriptions advanceNoticeDays (5 days) when event is 3 days ahead & force re-triggers
    await fs.writeFile(
      path.join(dataDir, 'renewal-calendar.json'),
      JSON.stringify({
        title: '订阅与到期',
        events: [
          {
            id: 'sub-3days',
            label: 'iCloud 云空间',
            targetDate: '2027-01-03',
            severity: 'warning'
          }
        ]
      }),
      'utf-8'
    );
    const advanceRun = await hub.checkCountdownAlerts({ packId: 'core-subscriptions' });
    expect(advanceRun.matchedCount).toBe(1);
    expect(advanceRun.sentCount).toBe(1);
    expect(advanceRun.matches[0].daysLeft).toBe(3);
    expect(advanceRun.matches[0].advanceNoticeDays).toBe(5);

    // Force check bypasses daily dedupe for manual testing
    const forcedRun = await hub.checkCountdownAlerts({
      packId: 'core-subscriptions',
      force: true
    });
    expect(forcedRun.sentCount).toBe(1);
  });

  it('exposes Kernel Plugin Notification API (/api/plugins/:id/notify) with strict notifications:send permission, scheduling, and Pomodoro + Subscriptions integration', async () => {
    const receivedBodies: Array<{ url: string; body: string }> = [];
    const mockFetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      receivedBodies.push({ url: urlStr, body: String(init?.body ?? '') });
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
      notificationFetch: mockFetch,
      notificationExecFile: async () => ({ stdout: '', stderr: '' })
    });

    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;
    const stream = await fetch(`${base}/api/events`);
    try {
      // Enable DingTalk so we observe external kernel delivery
      await fetch(`${base}/api/notifications/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channels: { dingtalk: { enabled: true } },
          secrets: {
            dingtalkWebhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=dt-kernel-test'
          }
        })
      });

      // 1. Register a custom plugin WITHOUT notifications:send -> MUST be denied (403)
      const regDenied = await fetch(`${base}/api/plugins`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'silent-plugin',
          name: '无通知权限插件',
          description: '未申请 notifications:send 权限',
          slots: {
            nav: 'pack',
            workspace: { kind: 'molds' },
            bentoCards: [{ id: 'note', title: '记录', mold: 'markdown-note' }]
          },
          permissions: ['cards:write:self']
        })
      });
      expect(regDenied.status).toBe(201);
      const deniedMeta = (await regDenied.json()) as { ingestToken: string };

      const forbiddenRes = await fetch(`${base}/api/plugins/silent-plugin/notify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CZero-Plugin-Token': deniedMeta.ingestToken
        },
        body: JSON.stringify({ title: '越权通知', body: '不应发送' })
      });
      expect(forbiddenRes.status).toBe(403);

      // 2. Register a custom plugin WITH notifications:send -> token auth succeeds + capabilities exposes notificationsSend
      const regAllowed = await fetch(`${base}/api/plugins`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'alert-plugin',
          name: '告警插件',
          description: '申请了 notifications:send 权限',
          slots: {
            nav: 'pack',
            workspace: { kind: 'molds' },
            bentoCards: [{ id: 'note', title: '告警记录', mold: 'markdown-note' }]
          },
          permissions: ['cards:write:self', 'notifications:send']
        })
      });
      expect(regAllowed.status).toBe(201);
      const allowedMeta = (await regAllowed.json()) as { ingestToken: string };

      const capsRes = await fetch(`${base}/api/plugins/alert-plugin/capabilities`, {
        headers: { 'X-CZero-Plugin-Token': allowedMeta.ingestToken }
      });
      expect(capsRes.status).toBe(200);
      const capsJson = (await capsRes.json()) as { features: { notificationsSend: boolean } };
      expect(capsJson.features.notificationsSend).toBe(true);

      const allowedSend = await fetch(`${base}/api/plugins/alert-plugin/notify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CZero-Plugin-Token': allowedMeta.ingestToken
        },
        body: JSON.stringify({
          title: '第三方插件告警',
          body: '通过内核接口发送成功',
          level: 'warning',
          force: true
        })
      });
      expect(allowedSend.status).toBe(200);
      const allowedSendJson = (await allowedSend.json()) as {
        ok: boolean;
        sentCount: number;
        scheduled: boolean;
      };
      expect(allowedSendJson.ok).toBe(true);
      expect(allowedSendJson.scheduled).toBe(false);
      expect(allowedSendJson.sentCount).toBe(2); // desktop (default) + dingtalk

      // 3. Enable official core-pomodoro plugin -> test first-party immediate + scheduled + cancel
      const enablePomo = await fetch(`${base}/api/plugins/core-pomodoro`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true })
      });
      expect(enablePomo.status).toBe(200);

      // Schedule a Pomodoro timer notification
      const schedRes = await fetch(`${base}/api/plugins/core-pomodoro/notify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '🍅 番茄专注完成',
          body: '25 分钟专注结束',
          level: 'success',
          delayMs: 15_000,
          scheduleId: 'active-timer',
          force: true
        })
      });
      expect(schedRes.status).toBe(200);
      const schedJson = (await schedRes.json()) as {
        ok: boolean;
        scheduled: boolean;
        schedule: { scheduleId: string };
      };
      expect(schedJson.scheduled).toBe(true);
      expect(schedJson.schedule.scheduleId).toBe('active-timer');

      // List scheduled timers for core-pomodoro
      const listRes = await fetch(`${base}/api/plugins/core-pomodoro/notify`);
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        scheduled: Array<{ scheduleId: string }>;
      };
      expect(listJson.scheduled.map((s) => s.scheduleId)).toEqual(['active-timer']);

      // Cancel scheduled timer (e.g. user paused Pomodoro)
      const cancelRes = await fetch(`${base}/api/plugins/core-pomodoro/notify/active-timer`, {
        method: 'DELETE'
      });
      expect(cancelRes.status).toBe(200);
      const cancelJson = (await cancelRes.json()) as { cancelled: boolean };
      expect(cancelJson.cancelled).toBe(true);

      // 4. Enable core-subscriptions, add a countdown event & call /api/notifications/check-countdowns endpoint
      const enableSub = await fetch(`${base}/api/plugins/core-subscriptions`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true })
      });
      expect(enableSub.status).toBe(200);

      const addSubEvent = await fetch(`${base}/api/cards/upsert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          packId: 'core-subscriptions',
          cardId: 'renewal-calendar',
          operation: 'append',
          payload: {
            events: [
              {
                id: 'sub-test-1',
                label: '云服务器续费',
                targetDate: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
                cycleDays: 30,
                severity: 'warning'
              }
            ]
          }
        })
      });
      expect(addSubEvent.status).toBe(200);

      const checkSubRes = await fetch(`${base}/api/notifications/check-countdowns`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packId: 'core-subscriptions', force: true })
      });
      expect(checkSubRes.status).toBe(200);
      const checkSubJson = (await checkSubRes.json()) as {
        ok: boolean;
        checkedPacks: number;
        checkedEvents: number;
      };
      expect(checkSubJson.ok).toBe(true);
      expect(checkSubJson.checkedPacks).toBe(1);
      expect(checkSubJson.checkedEvents).toBeGreaterThanOrEqual(1);
    } finally {
      await stream.body?.cancel();
      await server.close();
    }
  });

  it('serves /api/notifications endpoints and fans out across Feishu + WeCom + DingTalk', async () => {
    const receivedUrls: string[] = [];
    const desktopExecCalls: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      const urlStr = String(url);
      receivedUrls.push(urlStr);
      if (urlStr.includes('api.day.app')) {
        return makeJsonResponse({ code: 200, message: 'success' });
      }
      return makeJsonResponse({ code: 0, errcode: 0, msg: 'success', errmsg: 'ok' });
    }) as unknown as typeof fetch;
    const mockDesktopExec: ExecFileFn = async (file) => {
      desktopExecCalls.push(file);
      return { stdout: '', stderr: '' };
    };

    const server = createWorkbenchServer({
      port: 0,
      host: '127.0.0.1',
      spaceDir: tmpDir,
      repoRoot: REPO_ROOT,
      disableScheduler: true,
      disableFeishuSyncBackground: true,
      disableUpdaterBackground: true,
      notificationFetch: mockFetch,
      notificationExecFile: mockDesktopExec
    });

    const port = await server.start();
    const base = `http://127.0.0.1:${port}`;
    const stream = await fetch(`${base}/api/events`);
    try {
      // 1. Initial status: desktop channel is enabled & ready by default
      const s0 = await fetch(`${base}/api/notifications/status`);
      expect(s0.status).toBe(200);
      const j0 = (await s0.json()) as {
        ok: boolean;
        status: { enabledChannelCount: number; readyChannelCount: number };
      };
      expect(j0.ok).toBe(true);
      expect(j0.status.enabledChannelCount).toBe(1);
      expect(j0.status.readyChannelCount).toBe(1);

      // 2. Configure all 6 active channels (desktop, bark, ntfy, feishu, wecom, dingtalk)
      const putRes = await fetch(`${base}/api/notifications/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channels: {
            desktop: { enabled: true },
            bark: { enabled: true },
            ntfy: { enabled: true, topic: 'czero-e2e-topic-123' },
            feishu: { enabled: true, mode: 'webhook' },
            wecom: { enabled: true },
            dingtalk: { enabled: true, keyword: 'C-Zero' }
          },
          secrets: {
            barkDeviceKey: 'https://api.day.app/bark-key-1/',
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
      expect(putJson.status.enabledChannelCount).toBe(6);
      expect(putJson.status.readyChannelCount).toBe(6);

      // 3. Test all enabled channels (fan-out to all 6: desktop + 5 HTTP channels)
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
      expect(testJson.sentCount).toBe(6);
      expect(testJson.failedCount).toBe(0);
      expect(receivedUrls).toHaveLength(5); // bark, ntfy, feishu, wecom, dingtalk
      expect(desktopExecCalls.length).toBeGreaterThanOrEqual(1);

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
      await stream.body?.cancel();
      await server.close();
    }
  });
});
