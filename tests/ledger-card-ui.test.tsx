// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LedgerCardMold, MoldRenderer } from '../core/molds/index.js';
import type { ResolvedCard } from '../core/schema/workbench.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('LedgerCardMold Workbench Bento Tile & Shared Master-Password Session', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('renders uninitialized state when master password is not yet configured', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/vault/status') {
        return jsonResponse({
          ok: true,
          initialized: false,
          unlocked: false,
          autoLockMinutes: 10,
          expiresAt: null,
          remainingSeconds: 0,
          loopbackOnly: false,
          allowLanAccess: true,
          aiIsolated: true
        });
      }
      return jsonResponse({ ok: false }, 404);
    }) as typeof fetch;

    render(<LedgerCardMold compact={true} cardSize="1x1" />);

    await screen.findByText('设置主密码开始记账');
    expect(screen.getByText('与密钥库共用密码')).toBeInTheDocument();
  });

  it('masks amounts while locked, supports inline master-password unlock syncing shared token, displays live monthly KPIs + categories, and re-masks on quick lock', async () => {
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    let unlocked = false;
    let activeToken: string | null = null;
    const tokenUpdates: Array<string | null> = [];
    const policyUpdates: Array<{ billsCount: number; allowAiRead: boolean }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/vault/status') {
        return jsonResponse({
          ok: true,
          initialized: true,
          unlocked,
          hasBillsFile: true,
          autoLockMinutes: 10,
          expiresAt: unlocked ? expiresAt : null,
          remainingSeconds: unlocked ? 600 : 0,
          loopbackOnly: false,
          allowLanAccess: true,
          aiIsolated: true
        });
      }
      if (url === '/api/vault/unlock') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { masterPassword: string };
        if (body.masterPassword !== 'UnifiedPwd!2026') {
          return jsonResponse(
            { ok: false, error: { code: 'INVALID_PASSWORD', message: '主密码错误' } },
            401
          );
        }
        unlocked = true;
        activeToken = 'shared-session-abc';
        return jsonResponse({
          ok: true,
          sessionToken: activeToken,
          expiresAt,
          autoLockMinutes: 10,
          entryCount: 4
        });
      }
      if (url.startsWith('/api/ledger/overview')) {
        return jsonResponse({
          ok: true,
          allowAiRead: true,
          totalTransactions: 12,
          filteredTotal: 12,
          totalExpense: 1820.5,
          totalIncome: 5200,
          net: 3379.5,
          months: ['2026-03'],
          categories: ['餐饮美食', '交通出行'],
          providers: ['wechat-pay'],
          monthlySummaries: [
            {
              month: '2026-03',
              totalExpense: 1820.5,
              totalIncome: 5200,
              net: 3379.5,
              transactionCount: 12,
              byCategory: { 餐饮美食: 1220.5, 交通出行: 600 },
              topMerchants: [{ merchant: '盒马鲜生', amount: 820.5, count: 4 }]
            }
          ],
          topCategories: [
            { category: '餐饮美食', amount: 1220.5, ratio: 1220.5 / 1820.5 },
            { category: '交通出行', amount: 600, ratio: 600 / 1820.5 }
          ],
          topMerchants: [{ merchant: '盒马鲜生', amount: 820.5, count: 4 }],
          imports: [],
          transactions: [],
          expiresAt
        });
      }
      if (url === '/api/vault/lock') {
        unlocked = false;
        activeToken = null;
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ ok: false }, 404);
    }) as typeof fetch;

    const Harness: React.FC = () => {
      const [token, setToken] = React.useState<string | null>(null);
      return (
        <LedgerCardMold
          compact={true}
          cardSize="2x1"
          actionContext={{
            vaultSessionToken: token,
            onVaultSessionTokenChange: (next) => {
              tokenUpdates.push(next);
              setToken(next);
            },
            onBillsPolicySync: (info) => {
              policyUpdates.push(info);
            }
          }}
        />
      );
    };

    const { container } = render(<Harness />);

    // 1. Locked state masks all financial numbers and exposes inline unlock button
    await screen.findByText('已锁定');
    expect(screen.getByText('已存本地加密账单')).toBeInTheDocument();
    expect(screen.getAllByText('¥ •••••')).toHaveLength(2);
    expect(screen.queryByText(/1,820\.50/)).toBeNull();

    // 2. Open inline unlock form -> wrong password shows alert error
    fireEvent.click(screen.getByRole('button', { name: '输入主密码解锁' }));
    const pwdInput = await screen.findByLabelText('输入主密码解锁记账本');
    fireEvent.change(pwdInput, { target: { value: 'wrong-pwd' } });
    fireEvent.click(screen.getByRole('button', { name: '解锁查看' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('alert')).toHaveTextContent('主密码错误');

    // 3. Correct unified master password unlocks card, syncs shared token, and renders live monthly KPIs + categories
    fireEvent.change(pwdInput, { target: { value: 'UnifiedPwd!2026' } });
    fireEvent.click(screen.getByRole('button', { name: '解锁查看' }));

    await waitFor(() => {
      expect(tokenUpdates).toContain('shared-session-abc');
      expect(container.querySelector('[data-mold="ledger-card"]')?.getAttribute('data-state')).toBe('unlocked');
    });

    expect(screen.getByText('2026-03')).toBeInTheDocument();
    expect(screen.getByText('¥1,820.50')).toBeInTheDocument();
    expect(screen.getByText('¥5,200.00')).toBeInTheDocument();
    expect(screen.getByText('+¥3,379.50')).toBeInTheDocument();
    expect(screen.getByText('餐饮美食')).toBeInTheDocument();
    expect(screen.getByText('交通出行')).toBeInTheDocument();
    expect(screen.getByText('共 12 笔流水')).toBeInTheDocument();
    expect(policyUpdates.at(-1)).toEqual({ billsCount: 12, allowAiRead: true });

    // 4. Quick lock button immediately clears shared token and re-masks amounts
    fireEvent.click(screen.getByRole('button', { name: '锁定加密记账本' }));
    await waitFor(() => {
      expect(tokenUpdates.at(-1)).toBeNull();
      expect(container.querySelector('[data-mold="ledger-card"]')?.getAttribute('data-state')).toBe('locked');
    });
    expect(screen.queryByText('¥1,820.50')).toBeNull();
    expect(screen.getAllByText('¥ •••••')).toHaveLength(2);
  });

  it('renders unlocked empty state and LAN blocked state gracefully', async () => {
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

    // Unlocked but 0 imported bills
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/vault/status') {
        return jsonResponse({
          ok: true,
          initialized: true,
          unlocked: true,
          autoLockMinutes: 10,
          expiresAt,
          remainingSeconds: 600,
          loopbackOnly: false,
          allowLanAccess: true,
          aiIsolated: true
        });
      }
      if (url.startsWith('/api/ledger/overview')) {
        return jsonResponse({
          ok: true,
          allowAiRead: false,
          totalTransactions: 0,
          filteredTotal: 0,
          totalExpense: 0,
          totalIncome: 0,
          net: 0,
          months: [],
          categories: [],
          providers: [],
          monthlySummaries: [],
          topCategories: [],
          topMerchants: [],
          imports: [],
          transactions: [],
          expiresAt
        });
      }
      return jsonResponse({ ok: false }, 404);
    }) as typeof fetch;

    const emptyView = render(
      <LedgerCardMold
        compact={true}
        cardSize="1x1"
        actionContext={{ vaultSessionToken: 'tok-empty' }}
      />
    );
    await screen.findByText('还没有账单记录');
    emptyView.unmount();

    // LAN access disabled (403 VAULT_LAN_DISABLED)
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        {
          ok: false,
          error: {
            code: 'VAULT_LAN_DISABLED',
            message: '宿主机已关闭局域网访问，请在本机浏览器开启'
          }
        },
        403
      )
    ) as typeof fetch;

    render(<LedgerCardMold compact={true} cardSize="1x1" />);
    await screen.findByText('局域网访问已关闭');
    expect(screen.getByText(/宿主机已关闭局域网访问/)).toBeInTheDocument();
  });

  it('routes core-ledger/ledger-overview through MoldRenderer to LedgerCardMold instead of generic MetricTrendMold', async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({
        ok: true,
        initialized: true,
        unlocked: false,
        hasBillsFile: false,
        autoLockMinutes: 10,
        expiresAt: null,
        remainingSeconds: 0,
        loopbackOnly: false,
        allowLanAccess: true,
        aiIsolated: true
      })
    ) as typeof fetch;

    const ledgerCard: ResolvedCard = {
      id: 'ledger-overview',
      title: '记账本概览',
      mold: 'metric-trend',
      dataFile: 'ledger-overview.json',
      defaultSize: '1x1',
      homeFeatured: true,
      data: {
        title: '记账本概览',
        unit: '元',
        series: []
      }
    };

    const { container } = render(
      <MoldRenderer packId="core-ledger" card={ledgerCard} compact={true} cardSize="1x1" />
    );

    await screen.findByText('已锁定');
    expect(container.querySelector('[data-mold="ledger-card"]')).not.toBeNull();
  });
});
