import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectorsHub } from '../core/web/src/components/ConnectorsHub.js';
import { VaultCabin } from '../core/web/src/components/VaultCabin.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('Encrypted Bills UI (VaultCabin & ConnectorsHub)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('switches to 加密账单 tab in VaultCabin and toggles AI read authorization ON/OFF', async () => {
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
      if (url.startsWith('/api/vault/bills/ai-policy')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { allowAiRead: boolean };
        allowAiRead = Boolean(body.allowAiRead);
        policyCalls.push(allowAiRead);
        return jsonResponse({ ok: true, allowAiRead, expiresAt });
      }
      if (url.startsWith('/api/vault/bills')) {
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

    render(
      <VaultCabin sessionToken="valid-token" onSessionTokenChange={() => {}} />
    );

    const billsTab = await screen.findByRole('tab', { name: /加密账单/ });
    fireEvent.click(billsTab);

    await screen.findByText('Manner咖啡');
    const aiSwitch = screen.getByRole('switch', {
      name: '允许 AI 读取已解锁账单'
    }) as HTMLInputElement;
    expect(aiSwitch.checked).toBe(false);

    // Toggle AI read ON
    fireEvent.click(aiSwitch);
    await waitFor(() => {
      expect(policyCalls).toEqual([true]);
      expect(aiSwitch.checked).toBe(true);
    });

    // Toggle AI read OFF
    fireEvent.click(aiSwitch);
    await waitFor(() => {
      expect(policyCalls).toEqual([true, false]);
      expect(aiSwitch.checked).toBe(false);
    });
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
      if (url === '/api/vault/bills/import') {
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

    await screen.findByText(/日历与/);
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
});
