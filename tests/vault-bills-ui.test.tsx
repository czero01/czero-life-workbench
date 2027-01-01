import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildVaultBillsJarvisPrompt,
  buildVaultBillsLocalAgentPrompt
} from '../core/prompts/vault-bills-prompts.js';
import { ConnectorsHub } from '../core/web/src/components/ConnectorsHub.js';
import { LedgerCabin } from '../core/web/src/components/ledger/LedgerCabin.js';
import { VaultCabin } from '../core/web/src/components/VaultCabin.js';
import {
  subscribeJarvisTrigger,
  type NormalizedJarvisTriggerPayload
} from '../core/web/src/utils/jarvisTrigger.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('Encrypted Ledger & Vault Decoupled UI (LedgerCabin, VaultCabin & ConnectorsHub)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('renders standalone LedgerCabin, toggles AI read authorization ON/OFF, and keeps VaultCabin free of bills tab', async () => {
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    let allowAiRead = false;
    const policyCalls: Array<boolean> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/vault/status') {
        return jsonResponse({
          ok: true,
          initialized: true,
          unlocked: true,
          autoLockMinutes: 10,
          expiresAt,
          remainingSeconds: 600,
          loopbackOnly: true,
          aiIsolated: true,
          entryCount: 1,
          billsCount: 2,
          billsAllowAiRead: allowAiRead
        });
      }
      if (url.startsWith('/api/vault/entries')) {
        return jsonResponse({ ok: true, entries: [], total: 0, expiresAt });
      }
      if (url.startsWith('/api/ledger/ai-policy')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { allowAiRead: boolean };
        allowAiRead = Boolean(body.allowAiRead);
        policyCalls.push(allowAiRead);
        return jsonResponse({ ok: true, allowAiRead, expiresAt });
      }
      if (url.startsWith('/api/ledger/overview')) {
        return jsonResponse({
          ok: true,
          allowAiRead,
          totalTransactions: 2,
          filteredTotal: 2,
          totalExpense: 211.5,
          totalIncome: 0,
          net: -211.5,
          months: ['2026-03'],
          categories: ['商户消费'],
          providers: ['wechat-pay'],
          monthlySummaries: [],
          topCategories: [{ category: '商户消费', amount: 211.5, ratio: 1 }],
          topMerchants: [{ merchant: '盒马鲜生', amount: 186.5, count: 1 }],
          imports: [
            {
              id: 'billimp-1',
              filename: '微信支付账单(202603).xlsx',
              provider: 'wechat-pay',
              importedAt: '2026-12-30T08:00:00.000Z',
              transactionCount: 2,
              addedCount: 2,
              skippedDuplicateCount: 0,
              months: ['2026-03'],
              totalExpense: 211.5,
              totalIncome: 0
            }
          ],
          transactions: [
            {
              id: 'wechat-pay:1',
              provider: 'wechat-pay',
              occurredAt: '2026-03-05T09:12:00.000Z',
              month: '2026-03',
              merchant: 'Manner咖啡',
              item: '拿铁大杯',
              category: '商户消费',
              direction: 'expense',
              amount: 25
            }
          ],
          expiresAt
        });
      }
      return jsonResponse({ ok: false, error: { code: 'NOT_FOUND', message: url } }, 404);
    }) as typeof fetch;

    // 1. VaultCabin is pure secrets management and no longer contains an 加密账单 tab
    const vaultRender = render(
      <VaultCabin sessionToken="valid-token" onSessionTokenChange={() => {}} />
    );
    await screen.findByRole('heading', { name: '密钥库' });
    expect(screen.queryByRole('tab', { name: /加密账单/ })).toBeNull();
    vaultRender.unmount();

    // 2. LedgerCabin renders standalone 记账本 with shared session & AI read toggle
    render(
      <LedgerCabin sessionToken="valid-token" onSessionTokenChange={() => {}} />
    );

    await screen.findByRole('heading', { name: '记账本' });
    await screen.findByText('Manner咖啡');
    const aiSwitch = screen.getByRole('switch', {
      name: '允许 AI 读取已解锁账单'
    }) as HTMLInputElement;
    expect(aiSwitch.checked).toBe(false);

    // Toggle AI read ON -> Copy Prompt & Ask Jarvis quick actions appear
    expect(screen.queryByRole('button', { name: '复制提示词' })).toBeNull();
    expect(screen.queryByRole('button', { name: '问问贾维斯' })).toBeNull();

    fireEvent.click(aiSwitch);
    await waitFor(() => {
      expect(policyCalls).toEqual([true]);
      expect(aiSwitch.checked).toBe(true);
    });

    const copyBtn = (await screen.findByRole('button', { name: '复制提示词' })) as HTMLButtonElement;
    const jarvisBtn = screen.getByRole('button', { name: '问问贾维斯' }) as HTMLButtonElement;
    expect(copyBtn.disabled).toBe(false);
    expect(jarvisBtn.disabled).toBe(false);

    // Verify copying local Agent prompt copies bill summary + privacy guardrail (never session token)
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    });
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    const copiedPrompt = String(writeText.mock.calls[0]?.[0] ?? '');
    expect(copiedPrompt).toContain('支出与收益');
    expect(copiedPrompt).toContain('¥211.50');
    expect(copiedPrompt).toContain('Manner咖啡');
    expect(copiedPrompt).toContain('my-space/.vault/');
    expect(copiedPrompt).not.toContain('valid-token');

    // Verify clicking 问问贾维斯 fires the canonical Jarvis trigger with core-ledger context
    const triggered: NormalizedJarvisTriggerPayload[] = [];
    const unsubscribe = subscribeJarvisTrigger((payload) => triggered.push(payload));
    fireEvent.click(jarvisBtn);
    unsubscribe();
    expect(triggered).toHaveLength(1);
    expect(triggered[0].packId).toBe('core-ledger');
    expect(triggered[0].mode).toBe('prefill');
    expect(triggered[0].prompt).toContain('支出与收益');

    // Toggle AI read OFF -> quick actions disappear
    fireEvent.click(aiSwitch);
    await waitFor(() => {
      expect(policyCalls).toEqual([true, false]);
      expect(aiSwitch.checked).toBe(false);
    });
    expect(screen.queryByRole('button', { name: '复制提示词' })).toBeNull();
    expect(screen.queryByRole('button', { name: '问问贾维斯' })).toBeNull();
  });

  it('builds filter-aware local Agent and Jarvis prompts for authorized bills', () => {
    const overview = {
      totalTransactions: 18,
      filteredTotal: 5,
      totalExpense: 1280.5,
      totalIncome: 3200,
      net: 1919.5,
      months: ['2026-03', '2026-02'],
      monthlySummaries: [
        {
          month: '2026-03',
          totalExpense: 1280.5,
          totalIncome: 3200,
          net: 1919.5,
          transactionCount: 5,
          byCategory: { 餐饮美食: 480.5, 交通出行: 800 },
          topMerchants: [{ merchant: '高铁管家', amount: 800, count: 2 }]
        },
        {
          month: '2026-02',
          totalExpense: 900,
          totalIncome: 0,
          net: -900,
          transactionCount: 13,
          byCategory: { 商户消费: 900 },
          topMerchants: [{ merchant: '盒马鲜生', amount: 900, count: 4 }]
        }
      ],
      topCategories: [
        { category: '交通出行', amount: 800, ratio: 800 / 1280.5 },
        { category: '餐饮美食', amount: 480.5, ratio: 480.5 / 1280.5 }
      ],
      topMerchants: [{ merchant: '高铁管家', amount: 800, count: 2 }],
      transactions: [
        {
          id: 'tx-inc-1',
          provider: 'alipay' as const,
          occurredAt: '2026-03-10T10:00:00.000Z',
          month: '2026-03',
          merchant: '项目回款',
          item: '设计咨询费',
          category: '收入',
          direction: 'income' as const,
          amount: 3200
        },
        {
          id: 'tx-exp-1',
          provider: 'wechat-pay' as const,
          occurredAt: '2026-03-12T18:30:00.000Z',
          month: '2026-03',
          merchant: '高铁管家',
          item: '二等座车票',
          category: '交通出行',
          direction: 'expense' as const,
          amount: 800
        }
      ]
    };

    const filters = { month: '2026-03', provider: 'wechat-pay' as const };
    const localPrompt = buildVaultBillsLocalAgentPrompt(overview, filters);
    expect(localPrompt).toContain('2026-03 月 · 微信支付');
    expect(localPrompt).toContain('¥1,280.50');
    expect(localPrompt).toContain('¥3,200.00');
    expect(localPrompt).toContain('+¥1,919.50');
    expect(localPrompt).toContain('2026-03');
    expect(localPrompt).not.toContain('- **2026-02**');
    expect(localPrompt).toContain('项目回款 · 设计咨询费');
    expect(localPrompt).toContain('高铁管家 · 二等座车票');

    const jarvisPrompt = buildVaultBillsJarvisPrompt(overview, filters);
    expect(jarvisPrompt).toContain('2026-03 月 · 微信支付');
    expect(jarvisPrompt).toContain('支出与收益');
  });

  it('prompts for Vault master password inline when uploading a WeChat .xlsx bill in ConnectorsHub while locked', async () => {
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const importCalls: Array<{ files: Array<{ name: string; contentBase64?: string }> }> = [];
    const onTokenChange = vi.fn();

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/connectors') {
        return jsonResponse({
          ok: true,
          connectors: [
            {
              id: 'calendar-bills',
              configured: false,
              enabled: false,
              status: 'unconfigured',
              intervalMinutes: 120,
              totalSyncedDocs: 0,
              settings: {},
              manifest: {
                id: 'calendar-bills',
                name: '日历与个人账单',
                icon: '📅',
                category: 'life',
                tagline: '账单与日程',
                description: '加密解析微信账单',
                supportsFileImport: true,
                wizard: { intro: '', steps: [] }
              }
            }
          ],
          healthSummary: {
            totalConnectors: 1,
            configuredCount: 0,
            healthyCount: 0,
            errorCount: 0,
            totalSyncedDocs: 0
          }
        });
      }
      if (url === '/api/vault/status') {
        return jsonResponse({
          ok: true,
          initialized: true,
          unlocked: false,
          autoLockMinutes: 10,
          expiresAt: null,
          remainingSeconds: 0,
          loopbackOnly: true,
          aiIsolated: true
        });
      }
      if (url === '/api/vault/unlock') {
        return jsonResponse({
          ok: true,
          sessionToken: 'unlocked-session-xyz',
          expiresAt,
          autoLockMinutes: 10,
          entryCount: 1
        });
      }
      if (url === '/api/ledger/import') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          files: Array<{ name: string; contentBase64?: string }>;
        };
        importCalls.push(body);
        return jsonResponse({
          ok: true,
          batches: [],
          addedCount: 3,
          skippedDuplicateCount: 0,
          totalTransactions: 3,
          allowAiRead: false,
          summary: '已使用密钥库主密码加密导入微信支付账单：新增 3 笔，覆盖 2026-03。',
          expiresAt
        });
      }
      return jsonResponse({ ok: false, error: { code: 'NOT_FOUND', message: url } }, 404);
    }) as typeof fetch;

    render(
      <ConnectorsHub
        sseTick={0}
        vaultSessionToken={null}
        onVaultSessionTokenChange={onTokenChange}
      />
    );

    await screen.findByText('个人账单');
    const moreBtn = screen.queryByRole('button', { name: /更多/ });
    if (moreBtn) {
      fireEvent.click(moreBtn);
    }
    const importBtn = await screen.findByRole('button', { name: '导入文件' });
    fireEvent.click(importBtn);

    const fileInput = await screen.findByLabelText('选择要导入的文件');
    const fakeXlsx = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], '微信支付账单(202603).xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    fireEvent.change(fileInput, { target: { files: [fakeXlsx] } });

    // Inline Vault master password gate appears
    const pwdInput = await screen.findByPlaceholderText('输入你的密钥库主密码');
    fireEvent.change(pwdInput, { target: { value: 'My-Master-Pwd!2026' } });
    fireEvent.click(screen.getByRole('button', { name: '解锁并加密导入' }));

    await waitFor(() => {
      expect(onTokenChange).toHaveBeenCalledWith('unlocked-session-xyz');
      expect(importCalls).toHaveLength(1);
      expect(importCalls[0].files[0].name).toBe('微信支付账单(202603).xlsx');
      expect(importCalls[0].files[0].contentBase64).toBeTruthy();
    });

    await screen.findByText(/已使用密钥库主密码加密导入微信支付账单/);
  });

  it('fetches /api/ledger/overview only once even when expiresAt advances and supports clicking category rank items', async () => {
    let billsFetchCount = 0;
    const requestedCategories: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      const dynamicExpiresAt = new Date(
        Date.now() + 10 * 60_000 + billsFetchCount * 1000
      ).toISOString();

      if (url === '/api/vault/status') {
        return jsonResponse({
          ok: true,
          initialized: true,
          unlocked: true,
          autoLockMinutes: 10,
          expiresAt: dynamicExpiresAt,
          remainingSeconds: 600,
          loopbackOnly: true,
          aiIsolated: true,
          entryCount: 1,
          billsCount: 183,
          billsAllowAiRead: false
        });
      }
      if (url.startsWith('/api/ledger/overview')) {
        billsFetchCount += 1;
        const parsedUrl = new URL(url, 'http://localhost');
        requestedCategories.push(parsedUrl.searchParams.get('category') ?? 'all');
        return jsonResponse({
          ok: true,
          allowAiRead: false,
          totalTransactions: 183,
          filteredTotal: 183,
          totalExpense: 8840.57,
          totalIncome: 2470.63,
          net: -6369.94,
          months: ['2026-10', '2026-11', '2026-12'],
          categories: ['商户消费', '转账', '扫二维码付款'],
          providers: ['wechat-pay'],
          monthlySummaries: [],
          topCategories: [
            { category: '商户消费', amount: 8502.57, ratio: 0.9618 },
            { category: '转账', amount: 218.0, ratio: 0.0247 },
            { category: '扫二维码付款', amount: 120.0, ratio: 0.0136 }
          ],
          topMerchants: [{ merchant: '麦当劳', amount: 659.07, count: 53 }],
          imports: [],
          transactions: [],
          expiresAt: dynamicExpiresAt
        });
      }
      return jsonResponse({ ok: false, error: { code: 'NOT_FOUND', message: url } }, 404);
    }) as typeof fetch;

    render(
      <LedgerCabin
        sessionToken="valid-token"
        onSessionTokenChange={() => {}}
      />
    );

    const chart = await screen.findByRole('img', { name: '支出分类占比图表' });
    await waitFor(() => expect(chart.querySelector('svg')).not.toBeNull());

    // Wait over a full 1-second VaultCabin countdown interval to prove neither
    // expiresAt updates nor the 1s timer re-trigger /api/vault/bills
    await new Promise((resolve) => setTimeout(resolve, 1250));
    expect(billsFetchCount).toBe(1);

    // Clicking a category rank item filters by that category once and toggles cleanly
    const transferBtn = screen.getByRole('button', { name: /转账/ });
    fireEvent.click(transferBtn);
    await waitFor(() => {
      expect(billsFetchCount).toBe(2);
      expect(requestedCategories[1]).toBe('转账');
    });

    fireEvent.click(screen.getByRole('button', { name: /转账/ }));
    await waitFor(() => {
      expect(billsFetchCount).toBe(3);
      expect(requestedCategories[2]).toBe('all');
    });
  });
});
