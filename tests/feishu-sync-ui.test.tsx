import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FeishuSyncMiniBadge,
  FeishuSyncPanel,
  type FeishuSyncBadgeSummary
} from '../core/web/src/components/FeishuSyncPanel.js';
import type { FeishuSyncStatusSnapshot } from '../core/web/src/hooks/useFeishuSyncApi.js';

function makeMockSnapshot(
  overrides: Partial<FeishuSyncStatusSnapshot> = {}
): FeishuSyncStatusSnapshot {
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
});

describe('FeishuSyncPanel & FeishuSyncMiniBadge UI', () => {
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
      vi.fn(async () =>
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

    const { rerender } = render(
      <FeishuSyncMiniBadge summary={expiredSummary} onClick={onClick} />
    );
    const btn = screen.getByRole('button', { name: /Token 过期/ });
    expect(btn).toHaveClass('is-error');
    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <FeishuSyncMiniBadge
        summary={{
          ...expiredSummary,
          tokenState: 'valid',
          syncState: 'ok',
          syncedBytes: 2_097_152
        }}
        onClick={onClick}
      />
    );
    expect(screen.getByRole('button', { name: /已同步/ })).toHaveClass('is-ok');
  });
});
