import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  BrowserNotificationAlertEvent,
  NotificationsStatusSnapshot
} from '../core/notifications/types.js';
import { NotificationsSettingsPanel } from '../core/web/src/components/NotificationsSettingsPanel.js';
import { NotificationToastHost } from '../core/web/src/components/NotificationToastHost.js';
import { notifyBrowser, waitForBrowserTest } from '../core/web/src/utils/browserNotification.js';
import { PomodoroWorkspace } from '../core/web/src/components/pomodoro/PomodoroWorkspace.js';
import type { ResolvedPlugin } from '../core/schema/plugin.js';

function makeSnapshot(
  overrides: Partial<NotificationsStatusSnapshot> = {}
): NotificationsStatusSnapshot {
  return {
    config: {
      schemaVersion: 1,
      enabled: true,
      publicBaseUrl: '',
      minLevel: 'info',
      quietHours: {
        enabled: false,
        start: '23:00',
        end: '08:00',
        allowUrgent: true
      },
      triggers: {
        countdownAlerts: true,
        connectorSyncErrors: true,
        feishuSyncAlerts: true
      },
      channels: {
        browser: {
          enabled: true,
          toastInForeground: true,
          nativePopup: true
        },
        desktop: {
          enabled: false,
          sound: true
        },
        bark: {
          enabled: false,
          serverUrl: 'https://api.day.app',
          group: 'C-Zero LifeOS',
          sound: '',
          levelMode: 'auto'
        },
        ntfy: {
          enabled: false,
          serverUrl: 'https://ntfy.sh',
          topic: ''
        },
        feishu: {
          enabled: false,
          mode: 'webhook',
          receiveId: '',
          receiveIdType: 'open_id'
        },
        wecom: {
          enabled: false
        },
        dingtalk: {
          enabled: false,
          keyword: ''
        }
      }
    },
    secrets: {
      feishuWebhookUrl: { hasSecret: false, maskedPreview: '' },
      feishuWebhookSecret: { hasSecret: false, maskedPreview: '' },
      wecomWebhookUrl: { hasSecret: false, maskedPreview: '' },
      dingtalkWebhookUrl: { hasSecret: false, maskedPreview: '' },
      dingtalkWebhookSecret: { hasSecret: false, maskedPreview: '' },
      barkDeviceKey: { hasSecret: false, maskedPreview: '' },
      ntfyAccessToken: { hasSecret: false, maskedPreview: '' }
    },
    feishuSyncReuse: {
      available: true,
      configured: true,
      authorized: true,
      hasAppCredentials: true,
      hasOpenId: true,
      appId: 'cli_reuse_demo',
      apiBaseUrl: 'https://open.feishu.cn',
      userName: '测试用户',
      openIdMasked: '••••9876',
      consoleUrl: 'https://open.feishu.cn/app/cli_reuse_demo',
      reason: '已检测到飞书云空间同步应用（测试用户），可直接复用 App 凭据与本人 open_id 私聊直发。'
    },
    readiness: {
      browser: { enabled: true, ready: true, mode: 'sse-toast+native', missingFields: [] },
      desktop: { enabled: false, ready: true, mode: 'darwin', missingFields: [] },
      bark: { enabled: false, ready: false, mode: 'apns-push', missingFields: ['Bark 推送地址或 Device Key'] },
      ntfy: { enabled: false, ready: false, mode: 'ntfy-json', missingFields: ['ntfy 订阅 Topic'] },
      feishu: { enabled: false, ready: false, mode: 'webhook', missingFields: ['飞书群机器人 Webhook URL'] },
      wecom: { enabled: false, ready: false, mode: 'webhook', missingFields: ['企业微信群机器人 Webhook URL'] },
      dingtalk: { enabled: false, ready: false, mode: 'webhook', missingFields: ['钉钉群机器人 Webhook URL'] }
    },
    enabledChannelCount: 1,
    readyChannelCount: 1,
    desktopPlatform: 'darwin',
    recentHistory: [],
    updatedAt: '2026-12-31T08:00:00.000Z',
    ...overrides
  };
}

describe('NotificationsSettingsPanel & ToastHost UI', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows the persisted deadline and only cancels the displayed reminder after confirmation', async () => {
    const reminder = {
      scheduleId: 'plugin:renew:next', title: '续费提醒', category: 'renew', source: 'plugin:renew',
      delayMs: 2592000000, createdAt: '2026-12-31T08:00:00.000Z',
      deliverAt: '2027-01-30T08:00:00.000Z', level: 'info' as const
    };
    const request = vi.fn().mockResolvedValueOnce(Response.json({ status: makeSnapshot({ scheduled: [reminder] }) }))
      .mockResolvedValueOnce(Response.json({ cancelled: true, status: makeSnapshot({ scheduled: [] }) }));
    vi.stubGlobal('fetch', request);
    render(<NotificationsSettingsPanel />);
    fireEvent.click(await screen.findByText(/待发送提醒（1）/));
    expect(screen.getByText(/2027/)).toHaveAttribute('datetime', reminder.deliverAt);
    fireEvent.click(screen.getByRole('button', { name: /取消提醒「续费提醒」/ }));
    expect(request).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '确认取消' }));
    await waitFor(() => expect(screen.queryByText('续费提醒')).toBeNull());
    expect(request.mock.calls[1][0]).toBe('/api/notifications/scheduled/cancel');
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ scheduleId: reminder.scheduleId, deliverAt: reminder.deliverAt });
  });

  it('supports visible channels (browser, desktop, Bark, ntfy random topic, Feishu Sync 1-click reuse) and temporarily hides WeCom & DingTalk', async () => {
    let current = makeSnapshot();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/notifications/status' && method === 'GET') {
        return new Response(JSON.stringify({ ok: true, status: current }), { status: 200 });
      }
      if (url === '/api/notifications/config' && method === 'PUT') {
        const patch = JSON.parse(String(init?.body ?? '{}')) as {
          channels?: { feishu?: { enabled?: boolean; mode?: 'webhook' | 'feishu-sync-app' } };
        };
        if (patch.channels?.feishu?.mode === 'feishu-sync-app') {
          current = makeSnapshot({
            config: {
              ...current.config,
              channels: {
                ...current.config.channels,
                feishu: {
                  ...current.config.channels.feishu,
                  enabled: true,
                  mode: 'feishu-sync-app'
                }
              }
            },
            readiness: {
              ...current.readiness,
              feishu: { enabled: true, ready: true, mode: 'feishu-sync-app', missingFields: [] }
            },
            enabledChannelCount: 2,
            readyChannelCount: 2
          });
        }
        return new Response(JSON.stringify({ ok: true, status: current }), { status: 200 });
      }
      if (url === '/api/notifications/test' && method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            sentCount: 1,
            failedCount: 0,
            suppressed: false,
            entry: {
              id: 'ntf-1',
              title: 'C-Zero LifeOS 多端通知测试',
              body: '测试正文',
              level: 'info',
              category: 'test',
              source: 'test',
              createdAt: '2026-12-31T08:01:00.000Z',
              deliveries: [
                {
                  channelId: 'feishu',
                  mode: 'feishu-sync-app',
                  ok: true,
                  statusCode: 200,
                  durationMs: 85,
                  summary: '已复用飞书同步应用私聊直发'
                }
              ]
            },
            status: current
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    });

    vi.stubGlobal('fetch', fetchMock);

    render(<NotificationsSettingsPanel />);

    // 1. Default tab is Browser
    await waitFor(() => {
      expect(screen.getByText('已启用 1 个通道')).toBeInTheDocument();
    });
    expect(screen.getByText('站内横幅')).toBeInTheDocument();

    // 2. Desktop tab
    fireEvent.click(screen.getByRole('tab', { name: /本机桌面/ }));
    expect(screen.getByText(/macOS（原生通知中心）/)).toBeInTheDocument();

    // 3. Bark tab
    fireEvent.click(screen.getByRole('tab', { name: /Bark/ }));
    expect(screen.getByLabelText(/Bark 推送地址或 Device Key/)).toBeInTheDocument();
    expect(screen.getByLabelText(/提醒强度/)).toBeInTheDocument();

    // 4. ntfy tab + random private topic generator
    fireEvent.click(screen.getByRole('tab', { name: /ntfy/ }));
    fireEvent.click(screen.getByRole('button', { name: /生成随机频道名/ }));
    const topicInput = screen.getByLabelText(/订阅频道名/) as HTMLInputElement;
    expect(topicInput.value).toMatch(/^czero-[a-z0-9]{16}$/);

    // 5. Feishu tab -> 1-click reuse Feishu Sync App + test send
    fireEvent.click(screen.getByRole('tab', { name: /飞书/ }));
    fireEvent.click(screen.getByRole('radio', { name: /复用飞书同步应用/ }));
    expect(screen.getByText(/cli_reuse_demo/)).toBeInTheDocument();
    expect(screen.getByText(/默认接收人：测试用户/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /一键启用并复用飞书同步应用/ }));
    await waitFor(() => {
      expect(screen.getByText(/已启用并复用飞书同步应用凭据/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /保存并发送测试/ }));
    await waitFor(() => {
      expect(screen.getByText(/已复用飞书同步应用私聊直发/)).toBeInTheDocument();
    });

    // 6 & 7. WeCom and DingTalk tabs are temporarily hidden in UI
    expect(screen.queryByRole('tab', { name: /企业微信/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /钉钉/ })).not.toBeInTheDocument();
  });

  it('guides first-time users through visible guided channels without saving or sending', async () => {
    const fetchMock = vi.fn(async () => Response.json({ status: makeSnapshot() }));
    vi.stubGlobal('fetch', fetchMock);
    render(<NotificationsSettingsPanel />);
    await screen.findByRole('tab', { name: /Bark/ });
    for (const [channel, start, setup, field] of [
      ['Bark', 'App Store', '复制按钮', 'ntf-bark-key'],
      ['ntfy', 'Google Play', '生成随机频道名', 'ntf-ntfy-topic'],
      ['飞书', '群机器人', '签名校验', 'ntf-feishu-webhook']
    ]) {
      fireEvent.click(screen.getByRole('tab', { name: new RegExp(channel) }));
      const guide = screen.getByRole('region', { name: '新手设置指引' });
      const next = () => fireEvent.click(within(guide).getByRole('button', { name: '下一步' }));
      expect(guide).toHaveTextContent(start);
      expect(within(guide).getByRole('link')).toHaveAttribute('href', expect.stringMatching(/^https:/));
      next();
      expect(guide).toHaveTextContent(setup);
      next();
      fireEvent.click(within(guide).getByRole('button', { name: /去填|核对频道名/ }));
      expect(document.activeElement?.id).toBe(field);
      next();
      expect(guide).toHaveTextContent('C-Zero LifeOS 多端通知测试');
      expect(screen.getByRole('button', { name: '保存并发送测试' })).toBeDisabled();
      fireEvent.click(within(guide).getByRole('button', { name: '补全配置' }));
      expect(document.activeElement?.id).toBe(field);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps separate progress for group and personal Feishu setup and starts linked app guide at step 2', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: makeSnapshot() })));
    render(<NotificationsSettingsPanel />);
    fireEvent.click(await screen.findByRole('tab', { name: /飞书/ }));
    fireEvent.click(screen.getByRole('button', { name: /填写地址/ }));
    fireEvent.click(screen.getByRole('radio', { name: /私聊自己/ }));
    const guide = screen.getByRole('region', { name: '新手设置指引' });
    // Feishu Sync is already linked in makeSnapshot(), so step 1 is marked done and guide opens at step 2
    expect(
      within(within(guide).getByRole('navigation', { name: '设置步骤' })).getByRole('button', {
        name: /添加机器人/
      })
    ).toHaveAttribute('aria-current', 'step');
    expect(within(guide).getByRole('link', { name: '打开添加应用能力' })).toHaveAttribute(
      'href',
      'https://open.feishu.cn/app/cli_reuse_demo/capability'
    );
    // Step 2 diagrams are rendered visibly by default (not collapsed)
    expect(within(guide).getByRole('button', { name: '放大查看① 添加机器人' })).toBeInTheDocument();
    expect(within(guide).getByRole('button', { name: '放大查看② 确认已开启' })).toBeInTheDocument();
    fireEvent.click(within(guide).getByRole('button', { name: /关联应用/ }));
    expect(within(guide).getByRole('link', { name: '前往同步与访问' })).toHaveAttribute('href', '#feishu-sync');
    fireEvent.click(within(guide).getByRole('button', { name: '下一步' }));
    fireEvent.click(within(guide).getByRole('button', { name: '下一步' }));
    expect(
      within(within(guide).getByRole('navigation', { name: '设置步骤' })).getByRole('button', {
        name: /开通权限/
      })
    ).toHaveAttribute('aria-current', 'step');
    expect(within(guide).getByText('im:message:send_as_bot')).toBeInTheDocument();
    expect(within(guide).getByRole('button', { name: '放大查看① 点「开通权限」' })).toBeInTheDocument();
    expect(within(guide).getByRole('button', { name: '放大查看② 勾选并确认开通' })).toBeInTheDocument();
    expect(within(guide).getByRole('link', { name: '前往权限管理' })).toHaveAttribute(
      'href',
      'https://open.feishu.cn/app/cli_reuse_demo/auth'
    );
    fireEvent.click(within(guide).getByRole('button', { name: '下一步' }));
    expect(within(guide).getByRole('button', { name: '放大查看① 创建并发布' })).toBeInTheDocument();
    expect(within(guide).getByRole('button', { name: '放大查看② 确认已生效' })).toBeInTheDocument();
    expect(within(guide).getByRole('link', { name: '前往创建版本' })).toHaveAttribute(
      'href',
      'https://open.feishu.cn/app/cli_reuse_demo/version/create'
    );
    fireEvent.click(within(guide).getByRole('button', { name: '下一步' }));
    expect(within(guide).getByRole('button', { name: '放大查看测试成功示例' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /发到群聊/ }));
    expect(within(screen.getByRole('region', { name: '新手设置指引' })).getByRole('button', { name: /填写地址/ })).toHaveAttribute('aria-current', 'step');
    fireEvent.click(screen.getByRole('tab', { name: /Bark/ }));
    fireEvent.click(screen.getByRole('tab', { name: /飞书/ }));
    fireEvent.click(screen.getByRole('button', { name: '上一步' }));
    expect(within(screen.getByRole('region', { name: '新手设置指引' })).getByRole('button', { name: /添加机器人/ })).toHaveAttribute('aria-current', 'step');
  });

  it('shows actionable Feishu 99991672 quick-fix links, collapses custom recipient by default, and detects mistaken App Console URLs', async () => {
    const appSnap = makeSnapshot({
      config: {
        ...makeSnapshot().config,
        channels: {
          ...makeSnapshot().config.channels,
          feishu: {
            enabled: true,
            mode: 'feishu-sync-app',
            receiveId: '',
            receiveIdType: 'open_id'
          }
        }
      },
      readiness: {
        ...makeSnapshot().readiness,
        feishu: { enabled: true, ready: true, mode: 'feishu-sync-app', missingFields: [] }
      }
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/notifications/status' && method === 'GET') {
        return Response.json({ ok: true, status: appSnap });
      }
      if (url === '/api/notifications/config' && method === 'PUT') {
        return Response.json({ ok: true, status: appSnap });
      }
      if (url === '/api/notifications/test' && method === 'POST') {
        return Response.json({
          ok: false,
          sentCount: 0,
          failedCount: 1,
          suppressed: false,
          entry: {
            id: 'ntf-err-1',
            title: 'C-Zero LifeOS 多端通知测试',
            body: '测试',
            level: 'info',
            category: 'test',
            source: 'test',
            createdAt: '2026-12-31T08:02:00.000Z',
            deliveries: [
              {
                channelId: 'feishu',
                mode: 'feishu-sync-app',
                ok: false,
                statusCode: 403,
                durationMs: 42,
                error:
                  '飞书应用发消息权限未生效（99991672）：未开通应用身份权限 im:message:send_as_bot，或开通后尚未发布新版本。',
                errorHint:
                  '请打开 https://open.feishu.cn/app/cli_reuse_demo/auth 开通权限，再打开 https://open.feishu.cn/app/cli_reuse_demo/version/create 发布新版本。'
              }
            ]
          },
          status: appSnap
        });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<NotificationsSettingsPanel />);
    fireEvent.click(await screen.findByRole('tab', { name: /飞书/ }));

    // Custom recipient fields are collapsed by default when messaging yourself
    const advancedDetails = screen.getByText(/自定义接收人 \/ 群 ID（发给自己留空即可）/).closest('details');
    expect(advancedDetails).not.toHaveAttribute('open');

    // Detect oc_ vs open_id mismatch inside advanced settings
    fireEvent.change(screen.getByLabelText(/自定义接收人/), { target: { value: 'oc_123456' } });
    expect(screen.getByText(/建议将「接收人 ID 类型」切为「指定群聊/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/自定义接收人/), { target: { value: '' } });

    // Trigger 99991672 error -> clickable links + quick-fix bar + jump to step 3
    fireEvent.click(screen.getByRole('button', { name: '保存并发送测试' }));
    const statusBox = await screen.findByRole('status');
    expect(statusBox).toHaveTextContent('99991672');
    expect(
      within(statusBox).getByRole('link', { name: 'https://open.feishu.cn/app/cli_reuse_demo/auth' })
    ).toHaveAttribute('href', 'https://open.feishu.cn/app/cli_reuse_demo/auth');
    expect(within(statusBox).getByRole('button', { name: /复制 im:message:send_as_bot/ })).toBeInTheDocument();
    expect(within(statusBox).getByRole('link', { name: /前往权限管理/ })).toHaveAttribute(
      'href',
      'https://open.feishu.cn/app/cli_reuse_demo/auth'
    );
    expect(within(statusBox).getByRole('link', { name: /创建并发布新版本/ })).toHaveAttribute(
      'href',
      'https://open.feishu.cn/app/cli_reuse_demo/version/create'
    );

    fireEvent.click(within(statusBox).getByRole('button', { name: '定位到指引第 3 步' }));
    const guide = screen.getByRole('region', { name: '新手设置指引' });
    expect(
      within(within(guide).getByRole('navigation', { name: '设置步骤' })).getByRole('button', {
        name: /开通权限/
      })
    ).toHaveAttribute('aria-current', 'step');

    // Switch to Webhook mode -> mistakenly pasting an App Console URL is rejected immediately
    fireEvent.click(screen.getByRole('radio', { name: /发到群聊/ }));
    const webhookInput = screen.getByLabelText(/飞书群机器人 Webhook URL/);
    fireEvent.change(webhookInput, { target: { value: 'https://open.feishu.cn/app/cli_reuse_demo' } });
    expect(screen.getByText(/这是飞书应用后台网址/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存并发送测试' })).toBeDisabled();

    fireEvent.change(webhookInput, {
      target: { value: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc123456789' }
    });
    expect(screen.getByText(/已识别为飞书群机器人 Webhook 地址/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存并发送测试' })).toBeEnabled();
  });

  it('offers one-click fallback to group bot when Feishu Sync is not configured yet', async () => {
    const unlinkedSnap = makeSnapshot({
      feishuSyncReuse: {
        available: false,
        configured: false,
        authorized: false,
        hasAppCredentials: false,
        hasOpenId: false,
        appId: null,
        apiBaseUrl: 'https://open.feishu.cn',
        userName: null,
        openIdMasked: null,
        consoleUrl: null,
        reason: '尚未配置飞书云空间同步。'
      }
    });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: unlinkedSnap })));
    render(<NotificationsSettingsPanel />);
    fireEvent.click(await screen.findByRole('tab', { name: /飞书/ }));
    fireEvent.click(screen.getByRole('radio', { name: /私聊自己/ }));

    const guide = screen.getByRole('region', { name: '新手设置指引' });
    expect(within(guide).getByRole('button', { name: /关联应用/ })).toHaveAttribute('aria-current', 'step');
    expect(within(guide).getByRole('link', { name: '前往同步与访问' })).toHaveAttribute('href', '#feishu-sync');

    fireEvent.click(within(guide).getByRole('button', { name: /改用群机器人/ }));
    expect(screen.getByRole('radio', { name: /发到群聊/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('keeps saved credentials usable and catches an incomplete replacement Bark URL', async () => {
    const status = makeSnapshot();
    status.config.channels.bark.enabled = true;
    status.secrets.barkDeviceKey.hasSecret = true;
    Object.assign(status.readiness.bark, { enabled: true, ready: true, missingFields: [] });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status })));
    render(<NotificationsSettingsPanel />);
    fireEvent.click(await screen.findByRole('tab', { name: /Bark/ }));
    const toggle = screen.getByRole('button', { name: /设置指引/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const test = screen.getByRole('button', { name: '保存并发送测试' });
    expect(test).toBeEnabled();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: /验证通知/ }));
    fireEvent.click(screen.getByRole('button', { name: '去测试' }));
    expect(test).toHaveFocus();
    fireEvent.change(screen.getByLabelText(/Bark 推送地址或 Device Key/), { target: { value: 'https://api.day.app/' } });
    expect(test).toBeDisabled();
    expect(screen.getByText(/地址中缺少设备密钥/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存配置' })).toBeDisabled();
    fireEvent.click(screen.getByRole('tab', { name: /飞书/ }));
    const webhook = screen.getByLabelText(/飞书群机器人 Webhook URL/);
    expect(webhook).toHaveAttribute('type', 'text');
    fireEvent.change(webhook, { target: { value: 'misplaced-key' } });
    expect(screen.getByText(/请复制完整的机器人网址/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存配置' })).toBeDisabled();
    fireEvent.change(webhook, { target: { value: 'https://example.org/hook' } });
    expect(screen.getByRole('button', { name: '保存并发送测试' })).toBeEnabled();
  });

  it('shows pasted Bark curl snippets visibly, previews parsed credentials, toggles masking, and keeps input visible after save', async () => {
    const curlSample =
      "curl -X GET 'https://api.day.app/PR36arToEbaUumPTCAGVxV/title/body?group=example&ttl=600'";
    let savedStatus = makeSnapshot();
    const putPayloads: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/notifications/status' && method === 'GET') {
        return Response.json({ ok: true, status: savedStatus });
      }
      if (url === '/api/notifications/config' && method === 'PUT') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        putPayloads.push(body);
        savedStatus = makeSnapshot({
          secrets: {
            ...savedStatus.secrets,
            barkDeviceKey: {
              hasSecret: true,
              maskedPreview: 'https://api.day.app/PR36••••GVxV'
            }
          },
          readiness: {
            ...savedStatus.readiness,
            bark: { enabled: false, ready: true, mode: 'apns-push', missingFields: [] }
          }
        });
        return Response.json({ ok: true, status: savedStatus });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<NotificationsSettingsPanel />);
    fireEvent.click(await screen.findByRole('tab', { name: /Bark/ }));

    const input = screen.getByLabelText(/Bark 推送地址或 Device Key/) as HTMLInputElement;
    // Visible by default so pasted text can be verified immediately
    expect(input).toHaveAttribute('type', 'text');

    // Incomplete curl snippet is rejected immediately
    fireEvent.change(input, { target: { value: "curl -X GET 'https://api.day.app/'" } });
    expect(screen.getByText(/未识别到 Device Key/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存并发送测试' })).toBeDisabled();

    // Valid Bark curl snippet shows live parsed serverUrl & Device Key
    fireEvent.change(input, { target: { value: curlSample } });
    expect(screen.getByText(/已识别服务器：/)).toBeInTheDocument();
    expect(screen.getByText('PR36arToEbaUumPTCAGVxV')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存并发送测试' })).toBeEnabled();

    // Toggle mask hides both input and parsed preview key, then reveals again
    fireEvent.click(screen.getByRole('button', { name: '隐藏 Bark 地址或密钥' }));
    expect(input).toHaveAttribute('type', 'password');
    expect(screen.queryByText('PR36arToEbaUumPTCAGVxV')).not.toBeInTheDocument();
    expect(screen.getByText('PR36••••GVxV')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '显示 Bark 地址或密钥' }));
    expect(input).toHaveAttribute('type', 'text');
    expect(screen.getByText('PR36arToEbaUumPTCAGVxV')).toBeInTheDocument();

    // Save keeps the pasted value visible in the input and shows clean masked saved badge
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => {
      expect(screen.getByText('已保存：https://api.day.app/PR36••••GVxV')).toBeInTheDocument();
    });
    expect(input.value).toBe(curlSample);
    expect(putPayloads[0]).toMatchObject({
      secrets: { barkDeviceKey: curlSample }
    });
  });

  it('renders in-app toast and invokes browser native Notification when granted', () => {
    const createdNative: Array<{ title: string; body?: string }> = [];
    class MockNotification {
      static permission: NotificationPermission = 'granted';
      onclick: (() => void) | null = null;
      constructor(title: string, opts?: NotificationOptions) {
        createdNative.push({ title, body: opts?.body });
      }
      close() {
        // noop
      }
    }
    vi.stubGlobal('Notification', MockNotification);

    const alert: BrowserNotificationAlertEvent = {
      id: 'ntf-toast-1',
      title: '测试浏览器提醒',
      body: '倒计时将在今天到期',
      level: 'warning',
      category: 'test',
      source: 'test',
      toastInForeground: true,
      nativePopup: true,
      createdAt: '2026-12-31T08:05:00.000Z'
    };

    const onOpenSettings = vi.fn();
    render(<NotificationToastHost latestAlert={alert} onOpenSettings={onOpenSettings} />);

    expect(screen.getByText('测试浏览器提醒')).toBeInTheDocument();
    expect(screen.getByText('倒计时将在今天到期')).toBeInTheDocument();
    expect(createdNative).toEqual([
      { title: '测试浏览器提醒', body: '倒计时将在今天到期' }
    ]);

    fireEvent.click(screen.getByRole('button', { name: /关闭通知/ }));
    expect(screen.queryByText('测试浏览器提醒')).not.toBeInTheDocument();
  });

  const testAlert: BrowserNotificationAlertEvent = {
    id: 'browser-test', title: '测试', body: '测试内容', level: 'info', category: 'test',
    source: 'test', toastInForeground: true, nativePopup: true, createdAt: '2026-12-31T08:05:00.000Z'
  };

  it('waits for this page to receive the matching test even when HTTP returns first', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      status: makeSnapshot(), sentCount: 1, failedCount: 0,
      entry: { id: 'http-first', deliveries: [{ channelId: 'browser', ok: true }] }
    })));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('Notification', { permission: 'denied' });
    render(<NotificationsSettingsPanel liveConnected />);
    fireEvent.click(await screen.findByRole('button', { name: '测试已启用通道' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    notifyBrowser({ ...testAlert, id: 'unrelated' });
    expect(screen.queryByRole('status')).toBeNull();
    notifyBrowser({ ...testAlert, id: 'http-first' });
    expect(await screen.findByRole('status')).toHaveTextContent('站点通知权限已被阻止');
  });

  it('preserves browser drafts on live updates and refreshes site permission on focus', async () => {
    const mock = { permission: 'default' };
    vi.stubGlobal('Notification', mock);
    const fetchMock = vi.fn(async () => Response.json({ status: makeSnapshot() }));
    vi.stubGlobal('fetch', fetchMock);
    const view = render(<NotificationsSettingsPanel />);
    const banner = await screen.findByRole('checkbox', { name: /站内横幅/ });
    fireEvent.click(banner);
    expect(screen.getByRole('button', { name: '允许通知' })).toBeInTheDocument();
    mock.permission = 'granted';
    fireEvent.focus(window);
    view.rerender(<NotificationsSettingsPanel notificationTick={1} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText('已允许')).toBeInTheDocument();
    expect(banner).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: /系统通知/ }));
    expect(screen.getByRole('button', { name: '保存并发送测试' })).toBeDisabled();
  });

  it('distinguishes native show, error, construction failure and missing receipts', async () => {
    vi.useFakeTimers();
    try {
      let popup: MockNotification;
      class MockNotification {
        static permission = 'granted';
        onshow?: () => void;
        onerror?: () => void;
        constructor() { popup = this; }
      }
      vi.stubGlobal('Notification', MockNotification);
      notifyBrowser({ ...testAlert, id: 'shown' });
      popup!.onshow?.();
      expect(await waitForBrowserTest('shown')).toMatchObject({ type: 'ok' });
      notifyBrowser({ ...testAlert, id: 'failed' });
      popup!.onerror?.();
      expect((await waitForBrowserTest('failed')).text).toContain('显示失败');
      notifyBrowser({ ...testAlert, id: 'unknown' });
      const unknown = waitForBrowserTest('unknown');
      const missing = waitForBrowserTest('no-sse');
      await vi.advanceTimersByTimeAsync(5000);
      expect((await unknown).text).toContain('未确认');
      expect((await missing).text).toContain('没有收到');
      vi.stubGlobal('Notification', class {
        static permission = 'granted';
        constructor() { throw new Error('unsupported'); }
      });
      notifyBrowser(testAlert);
      expect((await waitForBrowserTest(testAlert.id)).text).toContain('无法创建');
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses native alerts when the window loses focus or native is the only output', () => {
    const created = vi.fn();
    vi.stubGlobal('Notification', class {
      static permission = 'granted';
      constructor() { created(); }
    });
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const normal = { ...testAlert, category: 'general' };
    notifyBrowser(normal);
    expect(created).not.toHaveBeenCalled();
    notifyBrowser({ ...normal, toastInForeground: false });
    focus.mockReturnValue(false);
    notifyBrowser(normal);
    expect(created).toHaveBeenCalledTimes(2);
  });

  it('PomodoroWorkspace schedules & cancels kernel plugin notifications and supports 5-second quick test', async () => {
    const notifyCalls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/notifications/status') {
        return new Response(JSON.stringify({ ok: true, status: makeSnapshot() }), { status: 200 });
      }
      if (url.startsWith('/api/plugins/core-pomodoro/notify')) {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
        notifyCalls.push({ method, url, body });
        if (method === 'DELETE') {
          return new Response(
            JSON.stringify({ ok: true, pluginId: 'core-pomodoro', scheduleId: 'active-timer', cancelled: true }),
            { status: 200 }
          );
        }
        if (body?.delayMs) {
          return new Response(
            JSON.stringify({
              ok: true,
              pluginId: 'core-pomodoro',
              scheduled: true,
              schedule: {
                scheduleId: 'active-timer',
                title: String(body.title),
                deliverAt: new Date(Date.now() + Number(body.delayMs)).toISOString(),
                delayMs: Number(body.delayMs)
              }
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            pluginId: 'core-pomodoro',
            scheduled: false,
            sentCount: 1,
            failedCount: 0,
            suppressed: false
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const mockPlugin = {
      id: 'core-pomodoro',
      source: 'official',
      enabled: true,
      hasIngestToken: false,
      ingestEndpoint: '/api/plugins/core-pomodoro/ingest',
      healthEndpoint: '/api/plugins/core-pomodoro/health',
      effectiveNav: 'primary',
      effectiveNavLabel: '番茄专注',
      effectiveNavOrder: 15,
      effectiveWorkspace: { kind: 'builtin', builtinKey: 'pomodoro-timer' },
      workspaceSrc: null,
      externalUrl: null,
      cardCount: 1,
      settings: {
        focusMinutes: 25,
        shortBreakMinutes: 5,
        longBreakMinutes: 15,
        notifyOnBreakEnd: true
      },
      manifest: {
        schemaVersion: '2.0.0',
        id: 'core-pomodoro',
        name: '番茄专注',
        version: '1.0.0',
        category: 'official',
        icon: 'calendar',
        accentToken: 'coral',
        description: '番茄专注',
        crossPackLinks: [],
        connectorRefs: [],
        slots: {
          nav: 'primary',
          navOrder: 15,
          workspace: { kind: 'builtin', builtinKey: 'pomodoro-timer' },
          bentoCards: [],
          settingsSchema: [],
          quickPrompts: []
        },
        permissions: ['cards:write:self', 'kb:write:self', 'notifications:send']
      }
    } as unknown as ResolvedPlugin;

    render(<PomodoroWorkspace plugin={mockPlugin} />);

    // Select 5-second quick test preset -> clock shows 00:05
    fireEvent.click(screen.getByRole('button', { name: /5 秒快速体验/ }));
    expect(screen.getByText('00:05')).toBeInTheDocument();

    // Start -> schedules kernel notification with delayMs=5000
    fireEvent.click(screen.getByRole('button', { name: /开始专注/ }));
    await waitFor(() => {
      expect(notifyCalls.some((c) => c.method === 'POST' && c.body?.delayMs === 5000)).toBe(true);
    });

    // Pause -> cancels kernel scheduled notification
    fireEvent.click(screen.getByRole('button', { name: /暂停/ }));
    await waitFor(() => {
      expect(
        notifyCalls.some(
          (c) => c.method === 'DELETE' && c.url === '/api/plugins/core-pomodoro/notify/active-timer'
        )
      ).toBe(true);
    });

    // Immediate test notification button -> calls POST /api/plugins/core-pomodoro/notify
    fireEvent.click(screen.getByRole('button', { name: /立即试推一条通知/ }));
    await waitFor(() => {
      expect(screen.getByText(/已通过插件内核接口/)).toBeInTheDocument();
    });
  });

  it('persists channel enable toggles immediately, clears the tab dot, keeps setup guide collapsed, and preserves unsaved drafts', async () => {
    const initial = makeSnapshot();
    initial.config.enabled = false;
    initial.config.channels.feishu = {
      enabled: true,
      mode: 'feishu-sync-app',
      receiveId: '',
      receiveIdType: 'open_id'
    };
    initial.readiness.feishu = {
      enabled: true,
      ready: true,
      mode: 'feishu-sync-app',
      missingFields: []
    };
    initial.enabledChannelCount = 2;
    initial.readyChannelCount = 2;

    let current = structuredClone(initial);
    const putPayloads: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/notifications/status' && method === 'GET') {
        return Response.json({ ok: true, status: current });
      }
      if (url === '/api/notifications/config' && method === 'PUT') {
        const patch = JSON.parse(String(init?.body ?? '{}')) as {
          channels?: Partial<Record<string, { enabled?: boolean; mode?: 'webhook' | 'feishu-sync-app' }>>;
        };
        putPayloads.push(patch);
        for (const [id, chPatch] of Object.entries(patch.channels ?? {})) {
          if (!chPatch) continue;
          const channelId = id as keyof typeof current.config.channels;
          current = structuredClone(current);
          Object.assign(current.config.channels[channelId], chPatch);
          if (typeof chPatch.enabled === 'boolean') {
            current.readiness[channelId].enabled = chPatch.enabled;
          }
          if (channelId === 'feishu' && chPatch.mode) {
            current.readiness.feishu.mode = chPatch.mode;
          }
          current.enabledChannelCount = Object.values(current.readiness).filter((r) => r.enabled).length;
          current.readyChannelCount = Object.values(current.readiness).filter((r) => r.enabled && r.ready).length;
        }
        return Response.json({ ok: true, status: current });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = render(<NotificationsSettingsPanel />);
    const feishuTab = await screen.findByRole('tab', { name: '飞书，已启用' });
    fireEvent.click(feishuTab);

    // Setup guide starts collapsed for an enabled & ready Feishu channel
    const guideToggle = screen.getByRole('button', { name: /设置指引/ });
    expect(guideToggle).toHaveAttribute('aria-expanded', 'false');

    // Toggle Feishu OFF directly without clicking "保存配置"
    const feishuSwitch = screen.getByRole('checkbox', { name: /启用飞书推送/ });
    expect(feishuSwitch).toBeChecked();
    fireEvent.click(feishuSwitch);

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: '飞书，未启用' })).toBeInTheDocument();
    });
    expect(feishuSwitch).not.toBeChecked();
    expect(putPayloads[0]).toEqual({ channels: { feishu: { enabled: false } } });
    // Turning off an already-configured channel keeps the setup guide collapsed
    expect(screen.getByRole('button', { name: /设置指引/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('已关闭飞书推送')).toBeInTheDocument();

    // Toggling ntfy ON preserves an unsaved topic draft typed before toggling
    fireEvent.click(screen.getByRole('tab', { name: /ntfy/ }));
    const topicInput = screen.getByLabelText(/订阅频道名/) as HTMLInputElement;
    fireEvent.change(topicInput, { target: { value: 'czero-draft-topic-01' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /启用 ntfy 推送/ }));
    await waitFor(() => {
      expect(screen.getByText('✓ 已开启ntfy推送')).toBeInTheDocument();
    });
    expect(topicInput.value).toBe('czero-draft-topic-01');
    expect(putPayloads[1]).toEqual({ channels: { ntfy: { enabled: true } } });

    // Re-mounting (simulating reload) still reflects Feishu as disabled
    view.unmount();
    render(<NotificationsSettingsPanel />);
    const reloadedFeishuTab = await screen.findByRole('tab', { name: '飞书，未启用' });
    fireEvent.click(reloadedFeishuTab);
    expect(screen.getByRole('checkbox', { name: /启用飞书推送/ })).not.toBeChecked();
  });

  it('rolls back channel toggle state when saving fails', async () => {
    const initial = makeSnapshot();
    initial.config.channels.feishu = {
      enabled: true,
      mode: 'feishu-sync-app',
      receiveId: '',
      receiveIdType: 'open_id'
    };
    initial.readiness.feishu = {
      enabled: true,
      ready: true,
      mode: 'feishu-sync-app',
      missingFields: []
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === '/api/notifications/status' && method === 'GET') {
        return Response.json({ ok: true, status: initial });
      }
      if (url === '/api/notifications/config' && method === 'PUT') {
        return Response.json({ ok: false, error: { message: '磁盘写入失败' } }, { status: 500 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<NotificationsSettingsPanel />);
    fireEvent.click(await screen.findByRole('tab', { name: '飞书，已启用' }));

    const feishuSwitch = screen.getByRole('checkbox', { name: /启用飞书推送/ });
    expect(feishuSwitch).toBeChecked();
    fireEvent.click(feishuSwitch);

    await waitFor(() => {
      expect(screen.getByText('磁盘写入失败')).toBeInTheDocument();
    });
    expect(feishuSwitch).toBeChecked();
    expect(screen.getByRole('tab', { name: '飞书，已启用' })).toBeInTheDocument();
  });
});
