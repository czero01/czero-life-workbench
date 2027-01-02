/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MemberAccountStatusSnapshot } from '../core/member/types.js';
import type { Layout } from '../core/schema/layout.js';
import type { ResolvedPlugin } from '../core/schema/plugin.js';
import type { ResolvedPack } from '../core/schema/workbench.js';
import type { UpdaterStatusSnapshot } from '../core/updater/types.js';
import { MemberAccessModal } from '../core/web/src/components/MemberAccessModal.js';
import { PackManagerDrawer } from '../core/web/src/components/PackManagerDrawer.js';
import { PluginWorkspaceHost } from '../core/web/src/components/PluginWorkspaceHost.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const baseLayout: Layout = {
  schemaVersion: '2.0.0',
  activeTheme: 'czero-editorial',
  colorMode: 'light',
  enabledPacks: ['core-focus', 'member-cloud-pulse'],
  bentoCards: []
};

const corePlugin: ResolvedPlugin = {
  id: 'core-focus',
  source: 'official',
  category: 'core',
  enabled: true,
  manifest: {
    schemaVersion: '2.0.0',
    id: 'core-focus',
    name: '今日主焦',
    version: '2.0.0',
    category: 'core',
    icon: 'focus',
    accentToken: 'coral',
    description: '核心免费插件',
    crossPackLinks: [],
    connectorRefs: [],
    slots: {
      nav: 'pack',
      navOrder: 1,
      bentoCards: [],
      settingsSchema: [],
      quickPrompts: []
    },
    permissions: ['cards:write:self']
  },
  effectiveNav: 'pack',
  effectiveNavLabel: '今日主焦',
  effectiveWorkspace: {
    kind: 'molds',
    useProxy: false,
    allowPopups: true,
    allowForms: true,
    allowDownloads: true
  },
  workspaceSrc: null,
  externalUrl: null,
  ingestEndpoint: '/api/plugins/core-focus/ingest',
  healthEndpoint: '/api/plugins/core-focus/health',
  hasIngestToken: false,
  cardCount: 0,
  editable: false
};

const customPlugin: ResolvedPlugin = {
  ...corePlugin,
  id: 'my-coffee',
  source: 'registered',
  category: 'custom',
  editable: true,
  manifest: {
    ...corePlugin.manifest,
    id: 'my-coffee',
    name: '手冲咖啡日记',
    category: 'custom',
    description: '用户自建板块'
  },
  effectiveNavLabel: '手冲咖啡日记'
};

const installedMemberPlugin: ResolvedPlugin = {
  ...corePlugin,
  id: 'member-cloud-pulse',
  source: 'installed',
  category: 'member',
  editable: false,
  manifest: {
    ...corePlugin.manifest,
    id: 'member-cloud-pulse',
    name: '云端专注脉搏',
    category: 'member',
    accessTier: 'trial_or_paid',
    description: '会员云端洞察插件',
    slots: {
      ...corePlugin.manifest.slots,
      workspace: {
        kind: 'local-bundle',
        bundleEntry: 'web/index.html',
        useProxy: false,
        allowPopups: false,
        allowForms: true,
        allowDownloads: false
      }
    }
  },
  effectiveNavLabel: '专注脉搏',
  effectiveWorkspace: {
    kind: 'local-bundle',
    bundleEntry: 'web/index.html',
    useProxy: false,
    allowPopups: false,
    allowForms: true,
    allowDownloads: false
  },
  workspaceSrc: '/api/plugins/member-cloud-pulse/assets/web/index.html'
};

const guestMemberStatus: MemberAccountStatusSnapshot = {
  authenticated: false,
  user: null,
  freeCommunity: {
    enabled: true,
    name: '零号造物社 · AI 共学群',
    tagline: '扫码进群领 3 天体验码',
    qrImage: 'https://c-zero.site/media/free-community-qr.png',
    wechatId: '',
    noteHint: '扫码直进',
    highlights: ['进群看置顶公告领 3 天 VIP 体验码']
  },
  membershipUrl: 'https://c-zero.site/membership',
  sessionExpiredNotice: false,
  offline: false,
  lastCheckedAt: null,
  lastError: null
};

const trialMemberStatus: MemberAccountStatusSnapshot = {
  ...guestMemberStatus,
  authenticated: true,
  user: {
    id: 'u_trial',
    phone: null,
    email: 'trial@example.com',
    nickname: '体验用户',
    maskedContact: 'tr***@example.com',
    role: 'USER',
    isVip: true,
    isAnnualVip: false,
    isTrialVip: true,
    isAdmin: false,
    membership: {
      plan: 'TRIAL_VIP',
      status: 'ACTIVE',
      startsAt: new Date(Date.now() - 86400_000).toISOString(),
      expiresAt: new Date(Date.now() + 2 * 86400_000).toISOString(),
      source: 'REDEMPTION_CODE'
    },
    expiresAt: new Date(Date.now() + 2 * 86400_000).toISOString()
  }
};

const expiredMemberStatus: MemberAccountStatusSnapshot = {
  ...guestMemberStatus,
  authenticated: true,
  user: {
    ...trialMemberStatus.user!,
    isVip: false,
    isAnnualVip: false,
    isTrialVip: false,
    membership: {
      plan: 'TRIAL_VIP',
      status: 'ACTIVE',
      startsAt: new Date(Date.now() - 5 * 86400_000).toISOString(),
      expiresAt: new Date(Date.now() - 2 * 86400_000).toISOString(),
      source: 'REDEMPTION_CODE'
    },
    expiresAt: new Date(Date.now() - 2 * 86400_000).toISOString()
  }
};

function makeUpdaterStatus(): UpdaterStatusSnapshot {
  return {
    currentVersion: '0.1.2',
    schemaVersion: '2.0.0',
    nodeVersion: '22.5.0',
    osPlatform: 'darwin',
    osArch: 'arm64',
    installMode: 'zip',
    apiBaseUrl: 'https://api.c-zero.site/workbench/v1',
    telemetryEnabled: true,
    autoUpdateEnabled: true,
    instanceIdPreview: 'abc12345-...-6789',
    telemetryPayloadPreview: {
      protocolVersion: 1,
      telemetryEnabled: true,
      appVersion: '0.1.2',
      schemaVersion: '2.0.0',
      osPlatform: 'darwin',
      osArch: 'arm64',
      nodeVersion: '22.5.0',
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
    memberCatalogPlugins: [
      {
        id: 'member-cloud-pulse',
        name: '云端专注脉搏',
        version: '1.0.0',
        minWorkbenchVersion: '0.1.0',
        icon: 'sparkles',
        accentToken: 'coral',
        category: 'member',
        pluginKind: 'member',
        accessTier: 'trial_or_paid',
        isObfuscated: true,
        workspaceKind: 'local-bundle',
        description: '会员云端洞察插件',
        changelogMd: '',
        author: 'C-Zero Member',
        publishedAt: new Date().toISOString(),
        fileSize: 2048,
        sha256: 'a'.repeat(64),
        signatureBase64: 'c2lnbmF0dXJlX3Rlc3RfYmFzZTY0X3ZhbHVl',
        installState: 'not-installed',
        installedVersion: null,
        compatibleWithWorkbench: true,
        entitled: false,
        readOnly: true,
        entitlementReasonCode: 'LOGIN_REQUIRED',
        entitlementMessage: '请先登录'
      },
      {
        id: 'member-pro-studio',
        name: '正式会员高阶台',
        version: '1.0.0',
        minWorkbenchVersion: '0.1.0',
        icon: 'sparkles',
        accentToken: 'amber',
        category: 'member',
        pluginKind: 'member',
        accessTier: 'paid_only',
        isObfuscated: true,
        workspaceKind: 'local-bundle',
        description: '仅正式付费会员可用',
        changelogMd: '',
        author: 'C-Zero Member',
        publishedAt: new Date().toISOString(),
        fileSize: 4096,
        sha256: 'b'.repeat(64),
        signatureBase64: 'c2lnbmF0dXJlX3Rlc3RfYmFzZTY0X3ZhbHVl',
        installState: 'not-installed',
        installedVersion: null,
        compatibleWithWorkbench: true,
        entitled: false,
        readOnly: true,
        entitlementReasonCode: 'PAID_REQUIRED',
        entitlementMessage: '正式会员专享'
      }
    ],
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
    }
  };
}

describe('Member Plugin Manager UI, Login/Trial QR Modal & Expired Read-Only Workspace', () => {
  it('groups Core / Member / Custom plugins in PackManagerDrawer and triggers on-demand login/upgrade when enabling remote member plugins', () => {
    const onOpenMemberAccess = vi.fn();

    render(
      <PackManagerDrawer
        open
        layout={baseLayout}
        packs={[]}
        plugins={[corePlugin, customPlugin]}
        onClose={() => undefined}
        onUpdateLayout={async () => undefined}
        updaterStatus={makeUpdaterStatus()}
        canMutateUpdater
        memberStatus={guestMemberStatus}
        onOpenMemberAccess={onOpenMemberAccess}
      />
    );

    // Three distinct sections exist
    expect(screen.getByRole('region', { name: '核心插件' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '会员插件' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '自建插件' })).toBeInTheDocument();

    // Tier badges distinguish trial_or_paid vs paid_only
    expect(screen.getByText('体验会员可用')).toBeInTheDocument();
    expect(screen.getByText('正式会员专享')).toBeInTheDocument();

    // Clicking "登录并开启" on unauthenticated remote member plugin prompts login modal
    const loginEnableButtons = screen.getAllByRole('button', { name: /登录并开启/ });
    fireEvent.click(loginEnableButtons[0]!);
    expect(onOpenMemberAccess).toHaveBeenCalledWith({
      mode: 'login',
      targetPlugin: {
        id: 'member-cloud-pulse',
        name: '云端专注脉搏',
        accessTier: 'trial_or_paid'
      }
    });
  });

  it('shows account actions and one refresh control in an empty member directory without global filters', () => {
    const onOpenMemberAccess = vi.fn();
    const plugins = Array.from({ length: 5 }, (_, i) => ({ ...corePlugin, id: `core-test-${i}` }));
    render(<PackManagerDrawer open layout={baseLayout} packs={[]} plugins={plugins}
      onClose={vi.fn()} onUpdateLayout={vi.fn()} canMutateUpdater
      updaterStatus={{ ...makeUpdaterStatus(), memberCatalogPlugins: [] }}
      onOpenMemberAccess={onOpenMemberAccess} memberStatus={guestMemberStatus} />);

    expect(screen.getByRole('searchbox')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '会员插件 0' }));
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    expect(screen.getByText('暂无会员插件')).toBeVisible();
    expect(screen.getByRole('button', { name: '刷新会员目录' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '登录会员账号' }));
    expect(onOpenMemberAccess).toHaveBeenCalledWith({ mode: 'login' });
    fireEvent.click(screen.getByRole('button', { name: '领 3 天体验' }));
    expect(onOpenMemberAccess).toHaveBeenCalledWith({ mode: 'upgrade' });
  });

  it('counts uninstalled plugins once and distinguishes empty search results from an empty directory', () => {
    const plugins = [corePlugin, customPlugin, installedMemberPlugin, { ...corePlugin, id: 'core-second' }];
    render(<PackManagerDrawer open layout={baseLayout} packs={[]} plugins={plugins}
      onClose={vi.fn()} onUpdateLayout={vi.fn()} updaterStatus={makeUpdaterStatus()}
      onOpenMemberAccess={vi.fn()} memberStatus={trialMemberStatus} />);

    const categories = within(screen.getByRole('group', { name: '按插件类别筛选' }));
    expect(categories.getByRole('button', { name: '全部 5' })).toBeVisible();
    fireEvent.click(categories.getByRole('button', { name: '会员插件 2' }));
    expect(screen.getByRole('button', { name: '账号管理' })).toBeVisible();
    const filters = within(screen.getByRole('group', { name: '按开启状态筛选' }));
    expect(filters.getByRole('button', { name: '未开启 1' })).toBeVisible();
    fireEvent.click(filters.getByRole('button', { name: '已开启 1' }));
    expect(screen.queryByText('正式会员高阶台')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '咖啡' } });
    expect(screen.getByText('没有找到匹配的插件')).toBeVisible();
    expect(screen.queryByText('暂无会员插件')).not.toBeInTheDocument();
    fireEvent.click(categories.getByRole('button', { name: '自建插件 1' }));
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(filters.getByRole('button', { name: '全部 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('手冲咖啡日记')).toBeVisible();
  });

  it('keeps contacts and resend timers separate, and clears stale codes when switching methods', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({ ok: true, channel: 'EMAIL' })
    );
    render(
      <MemberAccessModal open initialMode="login" memberStatus={guestMemberStatus}
        onClose={vi.fn()} onMemberStatusChange={vi.fn()} />
    );

    const email = screen.getByLabelText('邮箱地址');
    const code = screen.getByLabelText('验证码');
    const send = screen.getByRole('button', { name: '获取验证码' });
    expect(send).toBeDisabled();
    fireEvent.change(email, { target: { value: 'invalid-email' } });
    fireEvent.click(send);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('请输入有效的邮箱地址');

    fireEvent.change(email, { target: { value: 'member@example.com' } });
    fireEvent.click(send);
    // Autofill may arrive before the send-code request resolves.
    fireEvent.change(code, { target: { value: '123456' } });
    expect(await screen.findByRole('status')).toHaveTextContent('邮箱验证码已发送');
    expect(code).toHaveValue('123456');
    expect(code).toHaveFocus();
    expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    expect(send).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '手机登录' }));
    const phone = screen.getByLabelText('手机号');
    expect(phone).toHaveValue('');
    expect(code).toHaveValue('');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    fireEvent.change(phone, { target: { value: '123' } });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    expect(screen.getByRole('alert')).toHaveTextContent('请输入 11 位中国大陆手机号');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '邮箱登录' }));
    expect(screen.getByLabelText('邮箱地址')).toHaveValue('member@example.com');
    expect(send).toBeDisabled();
    expect(send).toHaveTextContent('后重发');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('accepts a six-digit SMS code and continues to the requested plugin after login', async () => {
    const onEntitledReady = vi.fn();
    const onClose = vi.fn();
    const plugin = { id: 'member-cloud-pulse', name: '云端专注脉搏', accessTier: 'trial_or_paid' } as const;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({ ok: true, status: trialMemberStatus })
    );
    render(
      <MemberAccessModal open initialMode="login" memberStatus={guestMemberStatus}
        targetPlugin={plugin} onClose={onClose} onMemberStatusChange={vi.fn()}
        onEntitledReady={onEntitledReady} />
    );

    fireEvent.click(screen.getByRole('button', { name: '手机登录' }));
    fireEvent.change(screen.getByLabelText('手机号'), { target: { value: '13800000000' } });
    const code = screen.getByLabelText('验证码');
    const login = screen.getByRole('button', { name: '验证并登录' });
    fireEvent.change(code, { target: { value: '12a345' } });
    expect(code).toHaveValue('12345');
    expect(login).toBeDisabled();
    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.click(login);
    await waitFor(() => expect(onEntitledReady).toHaveBeenCalledWith(plugin));
    expect(onClose).toHaveBeenCalledOnce();
    expect(fetchSpy).toHaveBeenCalledWith('/api/member/auth/verify', expect.objectContaining({
      body: JSON.stringify({ target: '13800000000', code: '123456', channel: 'SMS' })
    }));
  });

  it('shows 3-day trial group QR + code redemption in MemberAccessModal for trial_or_paid, and formal upgrade for paid_only', async () => {
    const onEntitledReady = vi.fn();
    const onMemberStatusChange = vi.fn();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          canMutate: true,
          plan: 'TRIAL_VIP',
          durationDays: 3,
          expiresAt: trialMemberStatus.user!.expiresAt,
          status: trialMemberStatus
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const { rerender } = render(
      <MemberAccessModal
        open
        initialMode="upgrade"
        targetPlugin={{ id: 'member-cloud-pulse', name: '云端专注脉搏', accessTier: 'trial_or_paid' }}
        memberStatus={{
          ...guestMemberStatus,
          authenticated: true,
          user: { ...trialMemberStatus.user!, isVip: false, isTrialVip: false, membership: null, expiresAt: null }
        }}
        onClose={() => undefined}
        onMemberStatusChange={onMemberStatusChange}
        onEntitledReady={onEntitledReady}
      />
    );

    // Shows community QR image & trial redemption input
    expect(screen.getByAltText('扫码进群领 3 天体验会员')).toHaveAttribute(
      'src',
      'https://c-zero.site/media/free-community-qr.png'
    );
    const codeInput = screen.getByLabelText('3 天体验激活码');
    fireEvent.change(codeInput, { target: { value: 'TRIAL3D' } });
    fireEvent.click(screen.getByRole('button', { name: '立即兑换' }));

    await waitFor(() => {
      expect(onEntitledReady).toHaveBeenCalledWith({
        id: 'member-cloud-pulse',
        name: '云端专注脉搏',
        accessTier: 'trial_or_paid'
      });
    });
    expect(fetchSpy).toHaveBeenCalledWith('/api/member/auth/redeem', expect.anything());

    // Now render paid_only for a 3-day trial member -> must explain formal-only and NOT show trial redemption
    rerender(
      <MemberAccessModal
        open
        initialMode="upgrade"
        targetPlugin={{ id: 'member-pro-studio', name: '正式会员高阶台', accessTier: 'paid_only' }}
        memberStatus={trialMemberStatus}
        onClose={() => undefined}
        onMemberStatusChange={onMemberStatusChange}
      />
    );
    expect(
      screen.getByText('当前为 3 天体验会员，此插件仅对正式付费会员开放')
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('3 天体验激活码')).not.toBeInTheDocument();
  });

  it('shows read-only expired banner in PluginWorkspaceHost while keeping local historical cards viewable', () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          pluginId: 'member-cloud-pulse',
          online: true,
          kind: 'local-bundle',
          latencyMs: 1,
          checkedAt: new Date().toISOString(),
          message: '本地包就绪'
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const mockPack: ResolvedPack = {
      manifest: {
        schemaVersion: '1.0.0',
        id: 'member-cloud-pulse',
        name: '云端专注脉搏',
        category: 'member',
        icon: 'sparkles',
        accentToken: 'coral',
        description: '会员插件',
        crossPackLinks: [],
        cards: [
          {
            id: 'pulse-history',
            title: '云端脉搏记录',
            mold: 'checklist-card',
            dataFile: 'pulse-history.json',
            defaultSize: '2x1',
            homeFeatured: true
          }
        ]
      },
      source: 'member',
      cards: [
        {
          id: 'pulse-history',
          title: '云端脉搏记录',
          mold: 'checklist-card',
          dataFile: 'pulse-history.json',
          defaultSize: '2x1',
          homeFeatured: true,
          data: {
            groups: [
              {
                id: 'g1',
                title: '历史记录',
                items: [{ id: 'i1', text: '过往沉淀的珍贵复盘', checked: true }]
              }
            ]
          }
        }
      ]
    };

    const onOpenMemberAccess = vi.fn();
    render(
      <PluginWorkspaceHost
        plugin={installedMemberPlugin}
        pack={mockPack}
        memberStatus={expiredMemberStatus}
        memberAccessTier="trial_or_paid"
        onOpenMemberAccess={onOpenMemberAccess}
      />
    );

    expect(screen.getByText('当前为只读查看模式')).toBeInTheDocument();
    const renewBtn = screen.getByRole('button', { name: '续费 / 领 3 天体验' });
    fireEvent.click(renewBtn);
    expect(onOpenMemberAccess).toHaveBeenCalledWith({
      mode: 'upgrade',
      targetPlugin: {
        id: 'member-cloud-pulse',
        name: '云端专注脉搏',
        accessTier: 'trial_or_paid'
      }
    });
  });
});
