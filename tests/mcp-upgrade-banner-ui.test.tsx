import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UpdaterStatusSnapshot } from '../core/updater/types.js';
import { UpdateNoticeBanner } from '../core/web/src/components/UpdateNoticeBanner.js';

afterEach(() => {
  cleanup();
});

function makeBaseStatus(
  overrides: Partial<UpdaterStatusSnapshot> = {}
): UpdaterStatusSnapshot {
  return {
    currentVersion: '2.1.0',
    schemaVersion: '2.0.0',
    nodeVersion: '22.13.0',
    osPlatform: 'darwin',
    osArch: 'arm64',
    installMode: 'zip',
    apiBaseUrl: 'https://api.c-zero.site/workbench/v1',
    telemetryEnabled: false,
    autoUpdateEnabled: false,
    instanceIdPreview: 'test-uuid',
    telemetryPayloadPreview: {
      protocolVersion: 1,
      telemetryEnabled: false,
      appVersion: '2.1.0',
      schemaVersion: '2.0.0',
      osPlatform: 'darwin',
      osArch: 'arm64',
      nodeVersion: '22.13.0',
      installMode: 'zip',
      officialPlugins: []
    },
    updateAvailable: false,
    updateCompatible: true,
    updateBlockedReason: null,
    gitProtection: { isGitRepo: false, blocked: false, dirtyFiles: [] },
    latestRelease: null,
    stagedRelease: null,
    dismissedReleaseVersion: null,
    announcement: null,
    dismissedAnnouncementId: null,
    catalogPlugins: [],
    pluginUpdatesCount: 0,
    unseenNewBuiltinPlugins: [],
    lastCheckedAt: null,
    lastCheckError: null,
    lastUpdateRecord: null,
    inFlight: {
      checking: false,
      stagingRelease: false,
      applyingRelease: false,
      installingPluginId: null,
      stage: null
    },
    ...overrides
  };
}

describe('UpdateNoticeBanner MCP reconnect hint after workbench upgrade', () => {
  it('renders MCP reconnect reminder when linked external agents exist after an applied upgrade', () => {
    const status = makeBaseStatus({
      lastUpdateRecord: {
        fromVersion: '2.0.0',
        toVersion: '2.1.0',
        appliedAt: '2026-12-30T15:00:00.000Z',
        status: 'applied',
        backupDir: null,
        newPluginIds: [],
        linkedAgentsRequiringMcpReconnect: ['antigravity', 'codex'],
        acknowledged: false,
        message: '已从 v2.0.0 无损升级至 v2.1.0'
      }
    });

    render(
      <UpdateNoticeBanner
        status={status}
        canMutate={true}
        onStatusUpdated={vi.fn()}
        onRefreshWorkbench={vi.fn()}
        onOpenPluginManager={vi.fn()}
      />
    );

    expect(screen.getByText(/已从 v2\.0\.0 无损升级至 v2\.1\.0/)).toBeTruthy();
    expect(screen.getByText(/antigravity、codex/)).toBeTruthy();
    expect(screen.getByText(/czero-workbench/)).toBeTruthy();
  });

  it('omits MCP reconnect reminder when no external agents are linked', () => {
    const status = makeBaseStatus({
      lastUpdateRecord: {
        fromVersion: '2.0.0',
        toVersion: '2.1.0',
        appliedAt: '2026-12-30T15:00:00.000Z',
        status: 'applied',
        backupDir: null,
        newPluginIds: [],
        linkedAgentsRequiringMcpReconnect: [],
        acknowledged: false,
        message: '已从 v2.0.0 无损升级至 v2.1.0'
      }
    });

    render(
      <UpdateNoticeBanner
        status={status}
        canMutate={true}
        onStatusUpdated={vi.fn()}
        onRefreshWorkbench={vi.fn()}
        onOpenPluginManager={vi.fn()}
      />
    );

    expect(screen.getByText(/已从 v2\.0\.0 无损升级至 v2\.1\.0/)).toBeTruthy();
    expect(screen.queryByText(/刷新或重连/)).toBeNull();
  });
});
