import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FeishuSyncMiniBadge,
  FeishuSyncPanel,
  type FeishuSyncBadgeSummary
} from '../core/web/src/components/FeishuSyncPanel.js';
import * as clipboard from '../core/web/src/hooks/useV2Api.js';
import type { FeishuSyncStatusSnapshot } from '../core/web/src/hooks/useFeishuSyncApi.js';

function makeMockSnapshot(overrides: Partial<FeishuSyncStatusSnapshot> = {}): FeishuSyncStatusSnapshot {
  const now = Date.now();
  return {
    configured: true,
    authorized: true,
    inFlight: false,
    redirectUri: 'http://127.0.0.1:4310/api/sync/feishu/oauth/callback',
    requiredScopes: ['drive:drive', 'offline_access'],
    config: {
      schemaVersion: 1,
      enabled: true,
      appId: 'cli_demo_app_001',
      apiBaseUrl: 'https://open.feishu.cn',
      authBaseUrl: 'https://accounts.feishu.cn',
      folderName: 'C-Zero LifeOS 工作台',
      folderToken: 'fld_demo_001',
      planQuotaGb: 15,
      autoSync: true,
      autoSyncDebounceMs: 4000,
      autoRefreshToken: true,
      syncScopes: {
        core: true,
        chatSessions: true,
        vault: true,
        encryptedSecrets: true,
        kbSources: false
      }
    },
    oauthUser: { name: '小徐测试' },
    deviceId: 'czero-device-1',
    token: {
      state: 'valid',
      hasAppSecret: true,
      appSecretPreview: '••••8899',
      hasAccessToken: true,
      accessTokenPreview: 'u-a••••1234',
      hasRefreshToken: true,
      refreshTokenPreview: 'rt-••••5678',
      authorizedAt: new Date(now - 3 * 86_400_000).toISOString(),
      accessTokenExpiresAt: new Date(now + 5400 * 1000).toISOString(),
      accessTokenRemainingSeconds: 5400,
      refreshTokenExpiresAt: new Date(now + 6 * 86_400_000).toISOString(),
      refreshTokenRemainingSeconds: 6 * 86400,
      reauthCeilingAt: new Date(now + 362 * 86_400_000).toISOString(),
      reauthRemainingDays: 362,
      lastRefreshedAt: new Date(now - 1800 * 1000).toISOString(),
      lastRefreshSource: 'auto',
      lastRefreshError: null,
      refreshCount: 4,
      autoRefreshEnabled: true,
      nextAutoRefreshAt: new Date(now + 4800 * 1000).toISOString(),
      scopes: ['drive:drive', 'offline_access']
    },
    sync: {
      state: 'ok',
      dirtyAt: null,
      isDirty: false,
      lastPushAt: new Date(now - 600_000).toISOString(),
      lastPullAt: new Date(now - 600_000).toISOString(),
      lastSyncAt: new Date(now - 600_000).toISOString(),
      lastSeenCloudSavedAt: new Date(now - 600_000).toISOString(),
      lastSecretsFingerprint: null,
      pendingEncryptedSecretsApply: false,
      lastError: null,
      lastSummary: '已推送到飞书云空间：core、vault、secrets',
      conflict: null
    },
    storage: {
      folderToken: 'fld_demo_001',
      folderName: 'C-Zero LifeOS 工作台',
      folderUrl: 'https://feishu.cn/drive/folder/fld_demo_001',
      syncedBytes: 1_572_864, // 1.50 MB
      syncedFileCount: 4,
      planQuotaGb: 15,
      planQuotaBytes: 15 * 1024 * 1024 * 1024,
      singleFileLimitBytes: 20 * 1024 * 1024,
      maxSingleFileBytes: 1_048_576,
      breakdown: {
        manifestBytes: 1024,
        coreBytes: 204_800,
        vaultBytes: 65_536,
        billsBytes: 252_928,
        secretsBytes: 0,
        kbBytes: 1_048_576,
        otherBytes: 0
      },
      localEstimate: {
        coreBytes: 180_000,
        vaultBytes: 65_536,
        billsBytes: 252_928,
        secretsCount: 2,
        kbRawBytes: 11_534_336,
        kbFileCount: 2079,
        kbSqliteBytes: 20_971_520
      },
      files: [
        {
          name: 'czero-kb-agent-logs--2026-12.json.gz',
          token: 'box_kb_1',
          category: 'kb',
          sizeBytes: 1_048_576
        }
      ],
      measuredAt: new Date(now - 300_000).toISOString(),
      quotaNote: '飞书 OpenAPI 暂不提供全账号云盘总剩余空间查询接口，此处展示同步目录占用。'
    },
    ...overrides
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('FeishuSyncPanel & FeishuSyncMiniBadge UI', () => {
  it('guides a first connection without exposing diagnostics or starting OAuth before credentials are saved', async () => {
    const initial = makeMockSnapshot();
    const fresh = makeMockSnapshot({
      configured: false,
      authorized: false,
      oauthUser: null,
      config: { ...initial.config, appId: '' },
      token: { ...initial.token, state: 'unconfigured', hasAppSecret: false },
      redirectUri: `http://127.0.0.1:${location.port || 80}/api/sync/feishu/oauth/callback`
    });
    const configured = makeMockSnapshot({ authorized: false, redirectUri: fresh.redirectUri });
    const popup = { location: { href: '' }, closed: false, close: vi.fn() };
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
    const copy = vi
      .spyOn(clipboard, 'copyTextToClipboard')
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input).endsWith('/config')) return Response.json(configured);
      if (String(input).endsWith('/oauth/start'))
        return Response.json({ authorizeUrl: 'https://accounts.feishu.cn/' });
      return Response.json(fresh);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<FeishuSyncPanel />);

    expect(await screen.findByRole('link', { name: '打开飞书开放平台' })).toHaveAttribute(
      'href',
      'https://open.feishu.cn/app'
    );
    expect(screen.queryByText('手动刷新 Token')).toBeNull();
    expect(screen.queryByRole('button', { name: /保存并授权/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '复制应用名称' }));
    expect(await screen.findByText('请手动选择复制')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '已有应用，填写凭证' }));
    expect(screen.getByRole('link', { name: '打开应用列表' })).toHaveAttribute(
      'href',
      'https://open.feishu.cn/app'
    );
    expect(screen.getByRole('img', { name: /飞书后台示例/ })).toHaveAttribute(
      'src',
      '/feishu-credentials-example.png'
    );
    fireEvent.click(screen.getByRole('button', { name: '保存并继续' }));
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText(/应用 ID（App ID）/), { target: { value: ' cli_demo_app_001 ' } });
    const secret = screen.getByLabelText(/应用密钥（App Secret）/);
    expect(secret).toHaveAttribute('type', 'password');
    fireEvent.change(secret, { target: { value: 'test-only' } });
    fireEvent.click(screen.getByRole('button', { name: '保存并继续' }));
    expect(await screen.findByRole('link', { name: '安全设置' })).toHaveAttribute(
      'href',
      'https://open.feishu.cn/app/cli_demo_app_001/safe'
    );
    expect(screen.getByRole('link', { name: '权限管理' })).toHaveAttribute(
      'href',
      'https://open.feishu.cn/app/cli_demo_app_001/auth'
    );
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      appId: 'cli_demo_app_001',
      appSecret: 'test-only'
    });
    fireEvent.click(screen.getByRole('button', { name: '复制回调地址' }));
    expect(copy).toHaveBeenLastCalledWith(`${location.origin}/api/sync/feishu/oauth/callback`);
    fireEvent.click(screen.getByText('回调地址填在哪里？'));
    expect(screen.getByRole('img', { name: /重定向 URL 输入框右侧/ })).toHaveAttribute(
      'src', '/feishu-guide/published.jpg'
    );
    fireEvent.click(screen.getByRole('button', { name: '复制自动续期' }));
    expect(copy).toHaveBeenLastCalledWith('offline_access');
    expect(screen.getByText('drive:drive')).toBeInTheDocument();
    for (const [scope, asset] of [['drive:drive', 'drive'], ['offline_access', 'offline']]) {
      const preview = screen.getByRole('button', { name: `放大查看${scope} 搜索示例` });
      expect(preview.querySelector('img')).toHaveAttribute('src', `/feishu-${asset}-search.png`);
      expect(preview.closest('.fs-search-item')?.querySelector('code')).toHaveTextContent(scope);
    }
    expect(screen.getByText(/请切到右侧「用户身份权限」/, { selector: 'figcaption' })).toBeVisible();
    fireEvent.click(screen.getByText('在哪里点「开通权限」？'));
    expect(screen.getByRole('img', { name: /批量处理左侧/ })).toHaveAttribute('src', '/feishu-guide/permissions.jpg');
    expect(screen.getByRole('link', { name: '创建版本' })).toHaveAttribute(
      'href',
      'https://open.feishu.cn/app/cli_demo_app_001/version/create'
    );
    const guide = screen.getByRole('group', { name: '发布与审核图解' });
    const previous = screen.getByRole('button', { name: '上一张' });
    const next = screen.getByRole('button', { name: '下一张' });
    expect(previous).toBeDisabled();
    for (const image of ['version', 'availability', 'submit', 'notification', 'queue', 'review', 'status']) {
      expect(guide.querySelector('button img')).toHaveAttribute('src', `/feishu-guide/${image}.jpg`);
      if (image !== 'status') fireEvent.click(next);
    }
    expect(guide.querySelector('figcaption')).toHaveTextContent('仍是「待上线」');
    fireEvent.click(next);
    expect(next).toBeDisabled();
    expect(guide.querySelector('button img')).toHaveAttribute('src', '/feishu-guide/published.jpg');
    expect(guide.querySelector('figcaption')).toHaveTextContent('「已启用」和「当前修改均已发布」');
    expect(screen.getByRole('link', { name: '去核对' })).toHaveAttribute(
      'href', 'https://open.feishu.cn/app/cli_demo_app_001/safe'
    );
    fireEvent.click(previous);
    expect(screen.queryByRole('link', { name: '去核对' })).toBeNull();
    fireEvent.click(previous);
    expect(guide.querySelector('figcaption')).toHaveTextContent('请管理员核对');
    fireEvent.click(screen.getByRole('button', { name: /查看审批消息/ }));
    expect(guide.querySelector('figcaption')).toHaveTextContent('等待管理员处理即可');
    fireEvent.change(screen.getByLabelText('选择发布步骤'), { target: { value: '0' } });
    expect(previous).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(window.open).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '已发布，继续' }));
    const example = screen.getByRole('button', { name: '放大查看授权弹窗示例' });
    expect(example).toHaveAttribute('type', 'button');
    expect(example.querySelector('img')).toHaveAttribute('src', '/feishu-guide/authorization.jpg');
    expect(screen.getByRole('list', { name: '飞书弹窗授权步骤' })).toHaveTextContent('使用其他账号');
    expect(screen.getByText(/并持续访问已授权的数据/)).toBeVisible();
    expect(window.open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('同步范围与自动上传'));
    fireEvent.click(screen.getByLabelText(/历史对话（未加密/));
    fireEvent.click(screen.getByRole('button', { name: '保存并授权飞书' }));
    await waitFor(() => expect(popup.location.href).toBe('https://accounts.feishu.cn/'));
    const prefs = JSON.parse(String(fetchMock.mock.calls[2][1]?.body));
    expect(prefs).not.toHaveProperty('appSecret');
    expect(prefs.syncScopes.chatSessions).toBe(false);
    expect(fetchMock.mock.calls[3][0]).toBe('/api/sync/feishu/oauth/start');

    fetchMock.mockResolvedValueOnce(
      Response.json(makeMockSnapshot({ sync: { ...initial.sync, lastSyncAt: null } }))
    );
    fireEvent(
      window,
      new MessageEvent('message', {
        origin: location.origin,
        data: { type: 'czero-feishu-oauth-done', ok: true }
      })
    );
    expect(await screen.findByText(/准备首次同步/)).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: '连接飞书的步骤' })).toBeNull();
  });

  it('resumes at permissions, retaining the saved secret only for the same app', async () => {
    const saved = makeMockSnapshot({ authorized: false });
    const fetchMock = vi.fn(async () => Response.json(saved));
    vi.stubGlobal('fetch', fetchMock);
    render(<FeishuSyncPanel />);
    expect(await screen.findByText('offline_access')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '上一步' }));
    expect(screen.getByLabelText(/应用密钥/)).toHaveValue('');
    expect(screen.getByRole('link', { name: '凭证与基础信息' })).toHaveAttribute(
      'href',
      'https://open.feishu.cn/app/cli_demo_app_001/baseinfo'
    );
    fireEvent.click(screen.getByRole('button', { name: '继续配置权限' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '上一步' }));
    fireEvent.change(screen.getByLabelText(/应用 ID/), { target: { value: 'cli_other' } });
    expect(screen.queryByRole('link', { name: '凭证与基础信息' })).toBeNull();
    expect(screen.getByRole('link', { name: '打开应用列表' })).toBeInTheDocument();
    const input = screen.getByLabelText(/应用 ID/);
    fireEvent.change(input, { target: { value: 'https://open.feishu.cn.other.test/app/cli_1234567890abcdef' } });
    expect(screen.queryByRole('link', { name: '凭证与基础信息' })).toBeNull();
    fireEvent.change(input, {
      target: { value: 'https://open.feishu.cn/app/cli_1234567890abcdef/safe?lang=zh-CN#settings' }
    });
    expect(input).toHaveValue('cli_1234567890abcdef');
    expect(screen.getByRole('link', { name: '凭证与基础信息' })).toHaveAttribute(
      'href',
      'https://open.feishu.cn/app/cli_1234567890abcdef/baseinfo'
    );
    expect(screen.getByRole('link', { name: '应用列表' })).toHaveAttribute('href', 'https://open.feishu.cn/app');
    fireEvent.click(screen.getByRole('button', { name: '保存并继续' }));
    expect(screen.getByRole('alert')).toHaveTextContent('同一个应用');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('renders token previews, manual refresh button, cloud storage size breakdown, and updates after clicking refresh', async () => {
    const baseSnap = makeMockSnapshot();
    const refreshedSnap = makeMockSnapshot({
      token: {
        ...baseSnap.token,
        accessTokenPreview: 'u-n••••9999',
        lastRefreshSource: 'manual',
        refreshCount: 5
      }
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/sync/feishu/status')) {
        return new Response(JSON.stringify({ ok: true, ...baseSnap }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.endsWith('/api/sync/feishu/token/refresh')) {
        return new Response(
          JSON.stringify({
            ok: true,
            action: 'refresh-token',
            statusCode: 200,
            summary: '已手动刷新飞书访问令牌，并已验证云空间连通正常。',
            snapshot: refreshedSnap
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<FeishuSyncPanel vaultUnlocked={true} />);

    fireEvent.click(await screen.findByText('连接状态与云空间'));
    // Token status & previews visible
    expect(await screen.findByText('u-a••••1234')).toBeInTheDocument();
    expect(screen.getByText('rt-••••5678')).toBeInTheDocument();
    expect(screen.getByText(/剩余 362 天/)).toBeInTheDocument();

    // Cloud storage size & breakdown visible
    expect(screen.getByText('1.50 MB')).toBeInTheDocument();
    expect(screen.getByText(/15 GB 参考上限/)).toBeInTheDocument();
    expect(screen.getAllByText(/index\.sqlite/).length).toBeGreaterThanOrEqual(1);

    // Click manual refresh token button
    fireEvent.click(screen.getByRole('button', { name: /手动刷新 Token/ }));

    await waitFor(() => {
      expect(screen.getByText('u-n••••9999')).toBeInTheDocument();
    });
    expect(screen.getByText(/已手动刷新飞书访问令牌/)).toBeInTheDocument();
  });

  it('renders 409 conflict actions and pending encrypted secrets unlock prompt', async () => {
    const conflictSnap = makeMockSnapshot({
      sync: {
        ...makeMockSnapshot().sync,
        state: 'conflict',
        pendingEncryptedSecretsApply: true,
        conflict: {
          detectedAt: new Date().toISOString(),
          reason: 'remote_ahead',
          localSavedAt: null,
          remoteSavedAt: new Date().toISOString(),
          message: '云端文件已被其他设备更新（409 版本冲突）。',
          channels: ['core', 'vault']
        }
      }
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: true, ...conflictSnap }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          })
      )
    );

    render(<FeishuSyncPanel vaultUnlocked={false} />);

    expect(await screen.findByText(/检测到云端版本冲突/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '以本机强制覆盖云端' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '解密并还原数据源密钥' })).toBeInTheDocument();
  });

  it('renders TopBar mini badge with distinct states and click handler', () => {
    const onClick = vi.fn();
    const expiredSummary: FeishuSyncBadgeSummary = {
      configured: true,
      authorized: true,
      enabled: true,
      inFlight: false,
      tokenState: 'refresh_expired',
      syncState: 'token_expired',
      isDirty: false,
      hasConflict: false,
      syncedBytes: 1024,
      lastSyncAt: null
    };

    const { rerender } = render(<FeishuSyncMiniBadge summary={expiredSummary} onClick={onClick} />);
    const btn = screen.getByRole('button', { name: /Token 过期/ });
    expect(btn).toHaveClass('is-error');
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<FeishuSyncMiniBadge summary={{ ...expiredSummary, tokenState: 'valid', syncState: 'idle' }} />);
    expect(screen.getByRole('button', { name: /待同步/ })).toBeInTheDocument();

    rerender(
      <FeishuSyncMiniBadge
        summary={{
          ...expiredSummary,
          tokenState: 'valid',
          syncState: 'ok',
          lastSyncAt: new Date().toISOString(),
          syncedBytes: 2_097_152
        }}
        onClick={onClick}
      />
    );
    expect(screen.getByRole('button', { name: /已同步/ })).toHaveClass('is-ok');
  });
});
