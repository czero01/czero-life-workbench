import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VaultCabin } from '../core/web/src/components/VaultCabin.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('VaultCabin Plaintext Export UI', () => {
  const originalFetch = globalThis.fetch;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:mock-vault-export');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    vi.restoreAllMocks();
  });

  it('requires explicit risk confirmation and master password verification before exporting plaintext', async () => {
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const exportRequests: Array<{ url: string; body: Record<string, unknown> }> = [];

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
          entryCount: 1
        });
      }
      if (url.startsWith('/api/vault/entries')) {
        return jsonResponse({
          ok: true,
          entries: [
            {
              id: 'sec-test-1',
              title: 'OpenAI Key',
              category: 'api-key',
              tags: ['prod'],
              favorite: false,
              hasNotes: false,
              maskedPreview: '••••••1223',
              createdAt: '2026-12-30T07:00:00.000Z',
              updatedAt: '2026-12-30T07:00:00.000Z'
            }
          ],
          total: 1,
          expiresAt
        });
      }
      if (url === '/api/vault/export-plaintext') {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        exportRequests.push({ url, body: parsed });
        if (parsed.masterPassword !== 'Correct-Master!2026') {
          return jsonResponse(
            {
              ok: false,
              error: {
                code: 'INVALID_PASSWORD',
                message: '主密码不正确，或密钥库文件已被篡改。'
              }
            },
            401
          );
        }
        return jsonResponse({
          ok: true,
          format: parsed.format ?? 'txt',
          filename: `czero-vault-plaintext-20261230-160500.vault.plain.${String(parsed.format ?? 'txt')}`,
          mimeType: 'application/json;charset=utf-8',
          content: '{"entries":[{"secretValue":"sk-live-1223"}]}',
          exportedAt: '2026-12-30T08:05:00.000Z',
          entryCount: 1,
          expiresAt
        });
      }
      return jsonResponse({ ok: false, error: { code: 'NOT_FOUND', message: url } }, 404);
    }) as typeof fetch;

    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    render(
      <VaultCabin sessionToken="valid-session-token" onSessionTokenChange={() => {}} />
    );

    await screen.findByText('OpenAI Key');

    // Open plaintext export modal from the overflow "更多密钥库操作" menu
    fireEvent.click(screen.getByRole('button', { name: '更多密钥库操作' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '导出明文' }));

    const dialog = await screen.findByRole('dialog', { name: '导出明文密码（高危操作）' });
    expect(dialog).toBeTruthy();

    // Strong warning box must be visibly rendered
    expect(screen.getByText(/高危安全提醒：即将导出未加密的明文密码文件/)).toBeTruthy();
    expect(screen.getByText(/没有任何加密保护/)).toBeTruthy();

    const submitBtn = screen.getByRole('button', {
      name: '确认密码并导出明文'
    }) as HTMLButtonElement;
    const pwdInput = screen.getByLabelText(/确认锁定密码（主密码）/) as HTMLInputElement;
    const ackCheckbox = screen.getByRole('checkbox', {
      name: /我已明确知晓导出的文件为.*未加密明文/
    }) as HTMLInputElement;

    // Disabled before both password and checkbox are completed
    expect(submitBtn.disabled).toBe(true);

    // Entering password alone keeps submit disabled
    fireEvent.change(pwdInput, { target: { value: 'Wrong-Pass!2026' } });
    expect(submitBtn.disabled).toBe(true);

    // Checking risk acknowledgment enables submit
    fireEvent.click(ackCheckbox);
    expect(submitBtn.disabled).toBe(false);

    // Submitting wrong password shows inline error and does NOT trigger download
    fireEvent.click(submitBtn);
    await screen.findByText('主密码不正确，或密钥库文件已被篡改。');
    expect(anchorClickSpy).not.toHaveBeenCalled();

    // Switch export format to JSON and enter correct master password
    fireEvent.click(screen.getByRole('radio', { name: /完整结构/ }));
    fireEvent.change(pwdInput, { target: { value: 'Correct-Master!2026' } });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    });
    expect(exportRequests).toHaveLength(2);
    expect(exportRequests[1]?.body).toEqual({
      masterPassword: 'Correct-Master!2026',
      acknowledgePlaintextRisk: true,
      format: 'json'
    });

    // Modal closes and prominent post-export warning toast appears
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '导出明文密码（高危操作）' })).toBeNull();
    });
    expect(
      screen.getByText(/已导出未加密明文文件 czero-vault-plaintext-20261230-160500\.vault\.plain\.json/)
    ).toBeTruthy();
  });

  it('keeps header uncluttered with overflow actions and renders prominent bottom add CTA for empty and non-empty lists', async () => {
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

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
          aiIsolated: true,
          entryCount: 1
        });
      }
      if (url.startsWith('/api/vault/entries')) {
        return jsonResponse({
          ok: true,
          entries: [
            {
              id: 'sec-api-1',
              title: 'OpenAI Key',
              category: 'api-key',
              tags: [],
              favorite: false,
              hasNotes: false,
              maskedPreview: '••••••1223',
              createdAt: '2026-12-30T07:00:00.000Z',
              updatedAt: '2026-12-30T07:00:00.000Z'
            }
          ],
          total: 1,
          expiresAt
        });
      }
      return jsonResponse({ ok: false, error: { code: 'NOT_FOUND', message: url } }, 404);
    }) as typeof fetch;

    render(
      <VaultCabin sessionToken="valid-session-token" onSessionTokenChange={() => {}} />
    );

    await screen.findByText('OpenAI Key');

    // Removed cluttered badges & redundant top-right toolbar buttons
    expect(screen.queryByText('AES-256-GCM + scrypt')).toBeNull();
    expect(screen.queryByText('MCP / 知识库 / 快照完全隔离')).toBeNull();
    expect(screen.queryByRole('button', { name: '修改主密码' })).toBeNull();
    expect(screen.queryByRole('button', { name: '导出加密备份' })).toBeNull();

    // Prominent bottom CTA appears when entries are present
    const bottomAddBtn = screen.getByRole('button', { name: '添加账号密码 / 密钥' });
    expect(bottomAddBtn.className).toContain('cz-vault-add-btn-lg');

    // Switching to an empty category ("账号密码") renders a prominent category-specific CTA inside empty card
    fireEvent.click(screen.getByRole('tab', { name: /账号密码/ }));
    expect(await screen.findByText('还没有账号密码')).toBeTruthy();

    const addPasswordBtn = screen.getByRole('button', { name: '添加账号密码' });
    expect(addPasswordBtn.className).toContain('cz-vault-add-btn-lg');
    fireEvent.click(addPasswordBtn);

    const dialog = await screen.findByRole('dialog', { name: '新增加密密钥' });
    expect(dialog).toBeTruthy();
    const categorySelect = screen.getByLabelText('类型') as HTMLSelectElement;
    expect(categorySelect.value).toBe('password');
  });
});
