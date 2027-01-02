// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  installDesktopExternalLinkInterceptor,
  openExternalUrl,
  resolveAllowedExternalUrl
} from '../core/web/src/utils/desktopBridge.js';
import { FeishuSyncPanel } from '../core/web/src/components/FeishuSyncPanel.js';

interface MockTauriWindow {
  __TAURI_INTERNALS__?: {
    invoke?: ReturnType<typeof vi.fn>;
  };
}

describe('desktop external link handling', () => {
  const originalOpen = window.open;
  let invokeMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    invokeMock = vi.fn().mockResolvedValue(undefined);
    (window as unknown as MockTauriWindow).__TAURI_INTERNALS__ = {
      invoke: invokeMock
    };
    window.open = vi.fn().mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as MockTauriWindow).__TAURI_INTERNALS__;
    window.open = originalOpen;
    vi.restoreAllMocks();
  });

  it('validates and resolves only safe external URL schemes', () => {
    expect(resolveAllowedExternalUrl('https://c-zero.site/workbench')).toBe(
      'https://c-zero.site/workbench'
    );
    expect(resolveAllowedExternalUrl('http://127.0.0.1:8770/projects')).toBe(
      'http://127.0.0.1:8770/projects'
    );
    expect(resolveAllowedExternalUrl('mailto:hi@c-zero.site')).toBe('mailto:hi@c-zero.site');
    expect(resolveAllowedExternalUrl('tel:+8613800138000')).toBe('tel:+8613800138000');
    expect(
      resolveAllowedExternalUrl('/api/obsidian/asset?vaultId=v1&path=demo.pdf', 'http://127.0.0.1:4310/#desk')
    ).toBe('http://127.0.0.1:4310/api/obsidian/asset?vaultId=v1&path=demo.pdf');

    for (const blocked of [
      '',
      '   ',
      'about:blank',
      '#feishu-sync',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,<h1>hi</h1>',
      'blob:http://127.0.0.1:4310/1234'
    ]) {
      expect(resolveAllowedExternalUrl(blocked)).toBeNull();
    }
  });

  it('is a complete no-op outside the Tauri desktop shell', () => {
    delete (window as unknown as MockTauriWindow).__TAURI_INTERNALS__;
    const openBefore = window.open;
    const teardown = installDesktopExternalLinkInterceptor();
    expect(window.open).toBe(openBefore);

    const link = document.createElement('a');
    link.href = 'https://example.com';
    link.target = '_blank';
    document.body.appendChild(link);

    const evt = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(evt);
    expect(evt.defaultPrevented).toBe(false);
    expect(invokeMock).not.toHaveBeenCalled();

    link.remove();
    teardown();
  });

  it('opens external links even when React cards/modals call stopPropagation()', async () => {
    const teardown = installDesktopExternalLinkInterceptor();
    const onModalClick = vi.fn((e: React.MouseEvent) => e.stopPropagation());
    const onLinkClick = vi.fn((e: React.MouseEvent) => e.stopPropagation());

    try {
      render(
        <div onClick={onModalClick}>
          <a
            href="https://github.com/c-zero-lifeos"
            target="_blank"
            rel="noopener noreferrer"
            onClick={onLinkClick}
          >
            查看仓库
          </a>
        </div>
      );

      const anchor = screen.getByRole('link', { name: '查看仓库' });
      const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      anchor.dispatchEvent(clickEvent);

      expect(clickEvent.defaultPrevented).toBe(true);
      expect(onLinkClick).toHaveBeenCalledTimes(1);
      expect(onModalClick).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(invokeMock).toHaveBeenCalledWith('plugin:opener|open_url', {
          url: 'https://github.com/c-zero-lifeos'
        });
      });
    } finally {
      teardown();
    }
  });

  it('handles target=_blank relative links, cross-origin links, mailto/tel, modifier clicks, and middle clicks while preserving in-app/download links', async () => {
    const teardown = installDesktopExternalLinkInterceptor();
    try {
      render(
        <div>
          <a href="/api/obsidian/asset?vaultId=v1&path=guide.pdf" target="_blank" rel="noreferrer">
            打开 PDF
          </a>
          <a href="https://open-meteo.com/">无 target 外链</a>
          <a href="mailto:support@c-zero.site">发邮件</a>
          <a href="#feishu-sync">站内锚点</a>
          <a href="/#desk">同源普通链接</a>
          <a href="https://example.com/file.json" download="file.json">
            下载文件
          </a>
          <a href="https://example.com/cmd">修饰键链接</a>
        </div>
      );

      // 1. Relative target="_blank" asset link
      fireEvent.click(screen.getByRole('link', { name: '打开 PDF' }));
      expect(invokeMock).toHaveBeenLastCalledWith('plugin:opener|open_url', {
        url: `${window.location.origin}/api/obsidian/asset?vaultId=v1&path=guide.pdf`
      });

      // 2. Cross-origin link without target="_blank"
      fireEvent.click(screen.getByRole('link', { name: '无 target 外链' }));
      expect(invokeMock).toHaveBeenLastCalledWith('plugin:opener|open_url', {
        url: 'https://open-meteo.com/'
      });

      // 3. mailto link without target="_blank"
      fireEvent.click(screen.getByRole('link', { name: '发邮件' }));
      expect(invokeMock).toHaveBeenLastCalledWith('plugin:opener|open_url', {
        url: 'mailto:support@c-zero.site'
      });

      // 4. Cmd+Click (macOS) & middle-click (auxclick)
      const modLink = screen.getByRole('link', { name: '修饰键链接' });
      fireEvent.click(modLink, { metaKey: true });
      expect(invokeMock).toHaveBeenLastCalledWith('plugin:opener|open_url', {
        url: 'https://example.com/cmd'
      });
      modLink.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }));
      expect(invokeMock).toHaveBeenLastCalledWith('plugin:opener|open_url', {
        url: 'https://example.com/cmd'
      });

      const callsAfterExternal = invokeMock.mock.calls.length;

      // 5. Hash anchor, same-origin plain link, download link, and Alt+Click must NOT invoke opener
      for (const [el, init] of [
        [screen.getByRole('link', { name: '站内锚点' }), {}],
        [screen.getByRole('link', { name: '同源普通链接' }), {}],
        [screen.getByRole('link', { name: '下载文件' }), {}],
        [modLink, { altKey: true }]
      ] as const) {
        let observedDefaultPrevented: boolean | null = null;
        const onBubble = (evt: MouseEvent) => {
          observedDefaultPrevented = evt.defaultPrevented;
          evt.preventDefault(); // Prevent jsdom "Not implemented: navigation" noise after verifying
        };
        el.addEventListener('click', onBubble);
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }));
        el.removeEventListener('click', onBubble);
        expect(observedDefaultPrevented).toBe(false);
      }

      expect(invokeMock.mock.calls.length).toBe(callsAfterExternal);
    } finally {
      teardown();
    }
  });

  it('intercepts window.open() in Tauri desktop and restores original window.open on cleanup', async () => {
    const spyOriginalOpen = vi.fn().mockReturnValue(null);
    window.open = spyOriginalOpen;

    const teardown = installDesktopExternalLinkInterceptor();
    expect(window.open).not.toBe(spyOriginalOpen);

    // Safe external URL -> routed to plugin:opener|open_url
    const res1 = window.open('http://127.0.0.1:8770/', '_blank', 'noopener,noreferrer');
    expect(res1).toBeNull();
    expect(invokeMock).toHaveBeenCalledWith('plugin:opener|open_url', {
      url: 'http://127.0.0.1:8770/'
    });
    expect(spyOriginalOpen).not.toHaveBeenCalled();

    // Relative URL -> resolved & routed
    window.open('/api/obsidian/asset?vaultId=v1&path=pic.png', '_blank');
    expect(invokeMock).toHaveBeenLastCalledWith('plugin:opener|open_url', {
      url: `${window.location.origin}/api/obsidian/asset?vaultId=v1&path=pic.png`
    });

    // Empty / about:blank / javascript: -> NOT routed to OS browser
    const countBefore = invokeMock.mock.calls.length;
    window.open('', 'popup');
    window.open('about:blank', '_blank');
    window.open('javascript:alert(1)', '_blank');
    expect(invokeMock.mock.calls.length).toBe(countBefore);

    teardown();
    expect(window.open).toBe(spyOriginalOpen);

    // Direct openExternalUrl returns true on Tauri success and false on invalid URL
    expect(await openExternalUrl('https://c-zero.site')).toBe(true);
    expect(await openExternalUrl('javascript:void(0)')).toBe(false);
  });

  it('opens Feishu OAuth in the system browser directly when inside Tauri desktop', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/sync/feishu/status')) {
        return new Response(
          JSON.stringify({
            ok: true,
            configured: true,
            authorized: true,
            inFlight: false,
            redirectUri: 'http://127.0.0.1:4310/api/sync/feishu/oauth/callback',
            requiredScopes: ['drive:drive', 'offline_access'],
            oauthUser: { name: '测试用户' },
            deviceId: 'czero-device-test',
            token: {
              state: 'refresh_expired',
              hasAppSecret: true,
              appSecretPreview: '••••8899',
              hasAccessToken: false,
              accessTokenPreview: null,
              hasRefreshToken: false,
              refreshTokenPreview: null,
              authorizedAt: null,
              accessTokenExpiresAt: null,
              accessTokenRemainingSeconds: null,
              refreshTokenExpiresAt: null,
              refreshTokenRemainingSeconds: null,
              reauthCeilingAt: null,
              reauthRemainingDays: null,
              lastRefreshedAt: null,
              lastRefreshSource: null,
              lastRefreshError: null,
              refreshCount: 0,
              autoRefreshEnabled: true,
              nextAutoRefreshAt: null,
              scopes: []
            },
            config: {
              schemaVersion: 1,
              enabled: true,
              appId: 'cli_test_app',
              apiBaseUrl: 'https://open.feishu.cn',
              authBaseUrl: 'https://accounts.feishu.cn',
              folderName: 'C-Zero LifeOS 工作台',
              folderToken: null,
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
            sync: {
              state: 'token_expired',
              dirtyAt: null,
              isDirty: false,
              lastPushAt: null,
              lastPullAt: null,
              lastSyncAt: null,
              lastSeenCloudSavedAt: null,
              lastSecretsFingerprint: null,
              pendingEncryptedSecretsApply: false,
              lastError: null,
              lastSummary: null,
              conflict: null
            },
            storage: {
              folderToken: null,
              folderName: 'C-Zero LifeOS 工作台',
              folderUrl: null,
              syncedBytes: 0,
              syncedFileCount: 0,
              planQuotaGb: 15,
              planQuotaBytes: 15 * 1024 * 1024 * 1024,
              singleFileLimitBytes: 20 * 1024 * 1024,
              maxSingleFileBytes: 0,
              breakdown: {
                manifestBytes: 0,
                coreBytes: 0,
                vaultBytes: 0,
                billsBytes: 0,
                secretsBytes: 0,
                kbBytes: 0,
                otherBytes: 0
              },
              localEstimate: {
                coreBytes: 1024,
                vaultBytes: 0,
                billsBytes: 0,
                secretsCount: 0,
                kbRawBytes: 0,
                kbFileCount: 0,
                kbSqliteBytes: 0
              },
              files: [],
              measuredAt: null
            },
            requestAccess: { isLoopback: true, isLan: false }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/api/sync/feishu/oauth/start')) {
        return new Response(
          JSON.stringify({
            ok: true,
            authorizeUrl: 'https://accounts.feishu.cn/open-apis/authen/v1/authorize?app_id=cli_test_app',
            redirectUri: 'http://127.0.0.1:4310/api/sync/feishu/oauth/callback',
            expiresAt: new Date(Date.now() + 600_000).toISOString()
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      render(<FeishuSyncPanel />);
      const oauthBtns = await screen.findAllByRole('button', { name: /重新授权飞书/ });
      fireEvent.click(oauthBtns[0]);

      await waitFor(() => {
        expect(invokeMock).toHaveBeenCalledWith('plugin:opener|open_url', {
          url: 'https://accounts.feishu.cn/open-apis/authen/v1/authorize?app_id=cli_test_app'
        });
      });
      expect(window.open).not.toHaveBeenCalled();
      expect(await screen.findByText(/已在系统默认浏览器中打开飞书授权页面/)).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
