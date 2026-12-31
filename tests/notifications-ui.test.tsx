import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NotificationsStatusSnapshot } from '../core/notifications/types.js';
import { NotificationsSettingsPanel } from '../core/web/src/components/NotificationsSettingsPanel.js';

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
        feishu: {
          enabled: false,
          mode: 'webhook',
          receiveId: '',
          receiveIdType: 'open_id'
        },
        wecom: {
          enabled: false,
          mode: 'webhook',
          corpId: '',
          agentId: '',
          toUser: '@all',
          msgType: 'text',
          apiBaseUrl: 'https://qyapi.weixin.qq.com'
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
      wecomCorpSecret: { hasSecret: false, maskedPreview: '' },
      dingtalkWebhookUrl: { hasSecret: false, maskedPreview: '' },
      dingtalkWebhookSecret: { hasSecret: false, maskedPreview: '' }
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
      feishu: { enabled: false, ready: false, mode: 'webhook', missingFields: ['飞书群机器人 Webhook URL'] },
      wecom: { enabled: false, ready: false, mode: 'webhook', missingFields: ['企业微信群机器人 Webhook URL'] },
      dingtalk: { enabled: false, ready: false, mode: 'webhook', missingFields: ['钉钉群机器人 Webhook URL'] }
    },
    enabledChannelCount: 0,
    readyChannelCount: 0,
    recentHistory: [],
    updatedAt: '2026-12-31T08:00:00.000Z',
    ...overrides
  };
}

describe('NotificationsSettingsPanel UI', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows Feishu Sync reuse badge, supports 1-click reuse, and switches between Feishu / WeCom / DingTalk tabs', async () => {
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
            enabledChannelCount: 1,
            readyChannelCount: 1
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

    // Initial load displays Feishu Sync reuse badge
    await waitFor(() => {
      expect(screen.getByText('可复用同步')).toBeInTheDocument();
    });

    // Switch Feishu mode to reuse Feishu Sync App
    fireEvent.click(screen.getByRole('radio', { name: /复用飞书同步应用/ }));
    expect(screen.getByText(/cli_reuse_demo/)).toBeInTheDocument();
    expect(screen.getByText(/默认接收人：测试用户/)).toBeInTheDocument();

    // 1-click reuse button
    fireEvent.click(screen.getByRole('button', { name: /一键启用并复用飞书同步应用/ }));
    await waitFor(() => {
      expect(screen.getByText(/已启用并复用飞书同步应用凭据/)).toBeInTheDocument();
    });

    // Save & Test button
    fireEvent.click(screen.getByRole('button', { name: /保存并发送测试/ }));
    await waitFor(() => {
      expect(screen.getByText(/已复用飞书同步应用私聊直发/)).toBeInTheDocument();
    });

    // Switch to WeCom tab -> App mode shows trusted IP & personal WeChat note
    fireEvent.click(screen.getByRole('tab', { name: /企业微信/ }));
    fireEvent.click(screen.getByRole('radio', { name: /自建应用/ }));
    expect(screen.getByText(/企业可信 IP/)).toBeInTheDocument();
    expect(screen.getByLabelText(/企业 ID \(CorpID\)/)).toBeInTheDocument();

    // Switch to DingTalk tab
    fireEvent.click(screen.getByRole('tab', { name: /钉钉/ }));
    expect(screen.getByLabelText(/钉钉群机器人 Webhook URL/)).toBeInTheDocument();
    expect(screen.getByLabelText(/自定义关键词/)).toBeInTheDocument();
  });
});
