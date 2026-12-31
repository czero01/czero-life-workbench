import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpdaterStatusSnapshot } from '../core/updater/types.js';
import { OfficialPluginCatalogSection } from '../core/web/src/components/OfficialPluginCatalogSection.js';
import { UpdateNoticeBanner } from '../core/web/src/components/UpdateNoticeBanner.js';
import { UpdaterSettingsPanel } from '../core/web/src/components/UpdaterSettingsPanel.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function buildSampleStatus(
  overrides: Partial<UpdaterStatusSnapshot> = {}
): UpdaterStatusSnapshot {
  return {
    currentVersion: '2.0.0',
    schemaVersion: '2.0.0',
    nodeVersion: '22.14.0',
    osPlatform: 'darwin',
    osArch: 'arm64',
    installMode: 'zip',
    apiBaseUrl: 'https://api.c-zero.site/workbench/v1',
    telemetryEnabled: true,
    autoUpdateEnabled: false,
    instanceIdPreview: '550e8400-••••-0000',
    telemetryPayloadPreview: {
      protocolVersion: 1,
      telemetryEnabled: true,
      instanceId: '550e8400-e29b-41d4-a716-446655440000',
      appVersion: '2.0.0',
      schemaVersion: '2.0.0',
      osPlatform: 'darwin',
      osArch: 'arm64',
      nodeVersion: '22.14.0',
      installMode: 'zip',
      officialPlugins: [
        { id: 'core-focus', version: '2.0.0', source: 'official', enabled: true }
      ]
    },
    updateAvailable: true,
    updateCompatible: true,
    updateBlockedReason: null,
    gitProtection: { isGitRepo: false, blocked: false, dirtyFiles: [] },
    latestRelease: {
      version: '2.1.0',
      title: 'C-Zero LifeOS v2.1.0',
      notesMd: '1. 支持云端官方插件库\n2. 一键热更新',
      publishedAt: '2026-12-30T10:00:00.000Z',
      minNodeVersion: '22.5.0',
      schemaVersion: '2.0.0',
      dependenciesHash: 'dephash123',
      fileSize: 4096,
      sha256: 'a'.repeat(64),
      signatureBase64: 'c2lnbmF0dXJl',
      newBuiltinPlugins: []
    },
    dismissedReleaseVersion: null,
    announcement: {
      id: 'ann-1',
      level: 'recommend',
      title: '官方财务账本插件现已上架',
      body: '无需升级主程序即可在插件管理中一键安装',
      updatedAt: '2026-12-30T10:00:00.000Z'
    },
    dismissedAnnouncementId: null,
    catalogPlugins: [
      {
        id: 'official-finance',
        name: '个人财务账本',
        version: '1.0.0',
        minWorkbenchVersion: '2.0.0',
        icon: 'wallet',
        accentToken: 'amber',
        category: 'official',
        workspaceKind: 'molds',
        description: '记录每月预算与收支趋势',
        changelogMd: '',
        author: 'C-Zero Official',
        publishedAt: '2026-12-30T10:00:00.000Z',
        fileSize: 2048,
        sha256: 'b'.repeat(64),
        signatureBase64: 'c2lnbmF0dXJl',
        installState: 'not-installed',
        installedVersion: null,
        compatibleWithWorkbench: true
      }
    ],
    pluginUpdatesCount: 0,
    unseenNewBuiltinPlugins: [],
    lastCheckedAt: '2026-12-30T10:05:00.000Z',
    lastCheckError: null,
    lastUpdateRecord: null,
    inFlight: {
      checking: false,
      applyingRelease: false,
      installingPluginId: null,
      stage: null
    },
    ...overrides
  };
}

describe('Updater & Cloud Official Plugin UI', () => {
  it('offers a diagnosis when a plugin update needs a newer kernel', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const status = buildSampleStatus();
    Object.assign(status.catalogPlugins[0], {
      compatibleWithWorkbench: false, minWorkbenchVersion: '2.4.0',
      incompatibilityReason: '需要更新工作台', installedVersion: '0.9.1'
    });
    render(<OfficialPluginCatalogSection status={status} canMutate />);
    fireEvent.click(screen.getByRole('button', { name: '复制 AI 修复提示词' }));
    await screen.findByText('已复制，粘贴给 AI 助手');
    const prompt = writeText.mock.calls[0][0];
    for (const key of ['official-finance', '0.9.1', '1.0.0', '2.4.0', 'KERNEL_TOO_OLD']) expect(prompt).toContain(key);
    expect(prompt).not.toContain('telemetry');
  });

  it('renders release update banner, expands changelog, and allows dismissing without locking old version', async () => {
    const status = buildSampleStatus();
    const onStatusUpdated = vi.fn();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          canMutate: true,
          status: { ...status, dismissedReleaseVersion: '2.1.0' }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    render(
      <UpdateNoticeBanner
        status={status}
        canMutate={true}
        onStatusUpdated={onStatusUpdated}
        onRefreshWorkbench={vi.fn()}
        onOpenPluginManager={vi.fn()}
      />
    );

    expect(screen.getByText(/发现新版本：C-Zero LifeOS v2.1.0/)).toBeInTheDocument();
    expect(screen.getByText('官方财务账本插件现已上架')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /更新内容/ }));
    expect(screen.getByText(/1. 支持云端官方插件库/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '稍后更新，暂不提醒此版本' }));
    await waitFor(() => {
      expect(onStatusUpdated).toHaveBeenCalledWith(
        expect.objectContaining({ dismissedReleaseVersion: '2.1.0' })
      );
    });
  });

  it('installs compatible official catalog plugins in one click and renders transparent telemetry JSON audit in Settings', async () => {
    const status = buildSampleStatus();
    const onInstalled = vi.fn();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/updater/plugins/official-finance/install')) {
        return new Response(
          JSON.stringify({
            ok: true,
            pluginId: 'official-finance',
            version: '1.0.0',
            action: 'installed',
            enabled: true,
            status
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ ok: true, canMutate: true, status }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    render(
      <>
        <OfficialPluginCatalogSection
          status={status}
          canMutate={true}
          onPluginInstalledOrUpdated={onInstalled}
        />
        <UpdaterSettingsPanel />
      </>
    );

    expect(screen.getByText('个人财务账本')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /一键安装/ }));
    await waitFor(() => {
      expect(onInstalled).toHaveBeenCalledTimes(1);
      expect(screen.getByText(/已安装并开启/)).toBeInTheDocument();
    });

    // Settings panel loads status and expands exact JSON audit payload
    await waitFor(() => {
      expect(screen.getByText('版本更新与匿名统计')).toBeInTheDocument();
    });
    fireEvent.click(
      screen.getByRole('button', { name: /查看本机检查更新时实际发送的完整 JSON 字段/ })
    );
    expect(screen.getByText(/"appVersion": "2.0.0"/)).toBeInTheDocument();
  });
});
