import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

  it('keeps secondary actions in the header menu and the add action beside search', async () => {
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

    const addBtn = screen.getByRole('button', { name: '添加账号密码 / 密钥' });
    expect(addBtn.closest('section')?.getAttribute('aria-label')).toBe('筛选与搜索密钥');

    // Switching to an empty category ("账号密码") updates the category-specific action
    expect(screen.queryByRole('tab', { name: /Token/ })).toBeNull();
    expect(screen.queryByRole('tab', { name: /SSH/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /自定义/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /账号密码/ }));
    expect(await screen.findByText('还没有账号密码')).toBeTruthy();

    const addPasswordBtn = screen.getByRole('button', { name: '添加账号密码' });
    expect(addPasswordBtn).toBe(addBtn);
    fireEvent.click(addPasswordBtn);

    const dialog = await screen.findByRole('dialog', { name: '新增加密密钥' });
    expect(dialog).toBeTruthy();

    // 3 primary categories in the modal switcher: 账号密码, API Key & 自定义
    const passwordRadio = screen.getByRole('radio', { name: '账号密码' });
    const apiKeyRadio = screen.getByRole('radio', { name: 'API Key' });
    const customRadio = screen.getByRole('radio', { name: '自定义' });
    expect(passwordRadio.getAttribute('aria-checked')).toBe('true');
    expect(apiKeyRadio.getAttribute('aria-checked')).toBe('false');
    expect(customRadio.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('radio', { name: /Token/ })).toBeNull();

    // 账号密码 mode: 3 required fields (标题, 账号, 密码 visible in plaintext), 备注 shown directly without collapse, no 生成强密码 or per-field hide button
    expect(screen.getByLabelText('标题 *')).toBeTruthy();
    expect(screen.getByLabelText('账号 *')).toBeTruthy();
    const passwordInput = screen.getByLabelText(/密码 \*/) as HTMLInputElement;
    expect(passwordInput.type).toBe('text');
    expect(screen.queryByRole('button', { name: /生成强密码/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '隐藏' })).toBeNull();
    expect(screen.queryByRole('button', { name: '显示' })).toBeNull();
    expect(screen.getByLabelText('备注（可选）')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /备注（可选）/ })).toBeNull();
    expect(screen.queryByLabelText('网址')).toBeNull();
    expect(screen.queryByLabelText('标签')).toBeNull();
    expect(screen.queryByText('设为常用')).toBeNull();

    // Switching to API Key mode: 标题, 内容 (visible by default) + directly visible 备注（可选）
    fireEvent.click(apiKeyRadio);
    expect(apiKeyRadio.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByLabelText('标题 *')).toBeTruthy();
    const apiKeyInput = screen.getByLabelText(/内容 \*/) as HTMLInputElement;
    expect(apiKeyInput.type).toBe('text');
    expect(screen.queryByLabelText('账号 *')).toBeNull();
    expect(screen.getByLabelText('备注（可选）')).toBeTruthy();
    expect(screen.queryByLabelText('网址')).toBeNull();
    expect(screen.queryByLabelText('标签')).toBeNull();

    // Switching to 自定义 mode: only 标题 + multiline 内容 textarea (no 账号, no optional 备注 field)
    fireEvent.click(customRadio);
    expect(customRadio.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByLabelText('标题 *')).toBeTruthy();
    const customContent = screen.getByLabelText(/内容 \*/);
    expect(customContent.tagName).toBe('TEXTAREA');
    expect(screen.queryByLabelText('账号 *')).toBeNull();
    expect(screen.queryByLabelText('备注（可选）')).toBeNull();
  });

  it('submits custom entries with title and multiline string content only', async () => {
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const createdBodies: Array<Record<string, unknown>> = [];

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
          entryCount: 0
        });
      }
      if (url === '/api/vault/entries' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        createdBodies.push(body);
        return jsonResponse(
          {
            ok: true,
            entry: {
              id: 'sec-custom-1',
              title: String(body.title),
              category: 'recovery-note',
              tags: [],
              favorite: false,
              hasNotes: false,
              maskedPreview: '••••••（多行密钥 · 2 行）',
              createdAt: '2027-01-01T10:00:00.000Z',
              updatedAt: '2027-01-01T10:00:00.000Z'
            },
            expiresAt
          },
          201
        );
      }
      if (url.startsWith('/api/vault/entries')) {
        return jsonResponse({
          ok: true,
          entries: [],
          total: 0,
          expiresAt
        });
      }
      return jsonResponse({ ok: false, error: { code: 'NOT_FOUND', message: url } }, 404);
    }) as typeof fetch;

    render(
      <VaultCabin sessionToken="valid-session-token" onSessionTokenChange={() => {}} />
    );

    const customTab = await screen.findByRole('tab', { name: /自定义/ });
    fireEvent.click(customTab);
    fireEvent.click(screen.getByRole('button', { name: '添加自定义条目' }));

    await screen.findByRole('dialog', { name: '新增加密密钥' });
    expect(screen.getByRole('radio', { name: '自定义' }).getAttribute('aria-checked')).toBe('true');

    fireEvent.change(screen.getByLabelText('标题 *'), { target: { value: '虚拟卡示例' } });
    fireEvent.change(screen.getByLabelText(/内容 \*/), {
      target: { value: '卡号：4000-0000\n有效期：10/31' }
    });
    fireEvent.click(screen.getByRole('button', { name: '加密保存' }));

    await waitFor(() => {
      expect(createdBodies).toHaveLength(1);
    });
    expect(createdBodies[0]).toEqual({
      title: '虚拟卡示例',
      category: 'recovery-note',
      secretValue: '卡号：4000-0000\n有效期：10/31'
    });
    expect(await screen.findByText('虚拟卡示例')).toBeTruthy();
  });

  it('shows all unlocked entries and notes directly without per-card hide buttons and toggles all via top-right switch', async () => {
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const patchBodies: Array<Record<string, unknown>> = [];
    const listUrls: string[] = [];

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
          entryCount: 2
        });
      }
      if (url === '/api/vault/entries/sec-pwd-1' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        patchBodies.push(body);
        return jsonResponse({
          ok: true,
          entry: {
            id: 'sec-pwd-1',
            title: String(body.title ?? 'Google 账号'),
            category: 'password',
            username: String(body.username ?? 'user@gmail.com'),
            tags: [],
            favorite: false,
            hasNotes: Boolean(body.notes),
            maskedPreview: '••••••2027',
            createdAt: '2027-01-01T10:00:00.000Z',
            updatedAt: '2027-01-01T10:30:00.000Z'
          },
          expiresAt
        });
      }
      if (url.startsWith('/api/vault/entries')) {
        listUrls.push(url);
        return jsonResponse({
          ok: true,
          entries: [
            {
              id: 'sec-pwd-1',
              title: 'Google 账号',
              category: 'password',
              username: 'user@gmail.com',
              tags: [],
              favorite: false,
              hasNotes: true,
              maskedPreview: '••••••2027',
              secretValue: 'MyRealGooglePass!2027',
              notes: '美区 Pro 账号，备用邮箱 backup@example.com',
              createdAt: '2027-01-01T10:00:00.000Z',
              updatedAt: '2027-01-01T10:00:00.000Z'
            },
            {
              id: 'sec-api-2',
              title: 'DeepSeek Key',
              category: 'api-key',
              tags: [],
              favorite: false,
              hasNotes: false,
              maskedPreview: '••••••8899',
              secretValue: 'sk-deepseek-live-8899',
              createdAt: '2027-01-01T10:05:00.000Z',
              updatedAt: '2027-01-01T10:05:00.000Z'
            }
          ],
          total: 2,
          expiresAt
        });
      }
      return jsonResponse({ ok: false, error: { code: 'NOT_FOUND', message: url } }, 404);
    }) as typeof fetch;

    render(
      <VaultCabin sessionToken="valid-session-token" onSessionTokenChange={() => {}} />
    );

    // Requests unlocked list with includeSecrets=true and renders all secrets + notes immediately
    await screen.findByText('MyRealGooglePass!2027');
    expect(listUrls).toContain('/api/vault/entries?includeSecrets=true');
    expect(screen.getByText('美区 Pro 账号，备用邮箱 backup@example.com')).toBeTruthy();
    expect(screen.getByText('sk-deepseek-live-8899')).toBeTruthy();
    expect(screen.queryByText(/后自动隐藏/)).toBeNull();

    // No per-card 显示 / 隐藏 buttons; only the single top-right 全部隐藏 / 全部展示 toggle
    expect(screen.queryByRole('button', { name: '显示' })).toBeNull();
    expect(screen.queryByRole('button', { name: '隐藏' })).toBeNull();

    const toggleAllBtn = screen.getByRole('button', { name: '全部隐藏' });
    expect(toggleAllBtn.getAttribute('aria-pressed')).toBe('false');

    // Clicking 全部隐藏 masks all cards and hides notes
    fireEvent.click(toggleAllBtn);
    expect(screen.getByRole('button', { name: '全部展示' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByText('MyRealGooglePass!2027')).toBeNull();
    expect(screen.queryByText('sk-deepseek-live-8899')).toBeNull();
    expect(screen.queryByText('美区 Pro 账号，备用邮箱 backup@example.com')).toBeNull();
    expect(screen.getByText('••••••2027')).toBeTruthy();
    expect(screen.getByText('••••••8899')).toBeTruthy();

    // Clicking 全部展示 immediately restores all plaintext secrets and notes
    fireEvent.click(screen.getByRole('button', { name: '全部展示' }));
    expect(screen.getByRole('button', { name: '全部隐藏' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('MyRealGooglePass!2027')).toBeTruthy();
    expect(screen.getByText('sk-deepseek-live-8899')).toBeTruthy();
    expect(screen.getByText('美区 Pro 账号，备用邮箱 backup@example.com')).toBeTruthy();

    // Opening Edit modal hydrates plaintext password & notes immediately without extra reveal call
    fireEvent.click(screen.getByRole('button', { name: '编辑 Google 账号' }));
    const dialog = await screen.findByRole('dialog', { name: '编辑加密密钥' });
    const modal = within(dialog);

    const passwordInput = modal.getByLabelText(/密码 \*/) as HTMLInputElement;
    const notesTextarea = modal.getByLabelText('备注（可选）') as HTMLTextAreaElement;

    expect(passwordInput.value).toBe('MyRealGooglePass!2027');
    expect(passwordInput.type).toBe('text');
    expect(notesTextarea.value).toBe('美区 Pro 账号，备用邮箱 backup@example.com');
    expect(modal.queryByRole('button', { name: /生成强密码/ })).toBeNull();
    expect(modal.queryByRole('button', { name: /备注（可选）/ })).toBeNull();
    expect(modal.queryByRole('button', { name: '隐藏' })).toBeNull();

    // Updating notes and saving updates card plaintext & notes immediately
    fireEvent.change(notesTextarea, { target: { value: '已更新备注信息' } });
    fireEvent.click(modal.getByRole('button', { name: '保存更改' }));

    await waitFor(() => {
      expect(patchBodies).toHaveLength(1);
    });
    expect(patchBodies[0]).toEqual({
      title: 'Google 账号',
      category: 'password',
      secretValue: 'MyRealGooglePass!2027',
      username: 'user@gmail.com',
      notes: '已更新备注信息'
    });
    expect(await screen.findByText('已更新备注信息')).toBeTruthy();
  });

  it('expands only overflowing cards, copies the full value and clears expanded text on hide', async () => {
    const expiresAt = new Date(Date.now() + 600_000).toISOString();
    const longValue = ['第一行', '第二行', '第三行', '第四行', '最后一行'].join('\n');
    const longNotes = '这是一段换行的备注。'.repeat(10);
    const entries = [
      { id: 'long', title: '多行条目', secretValue: longValue },
      { id: 'notes', title: '带备注条目', secretValue: '示例', notes: longNotes },
      { id: 'short', title: '短条目', secretValue: '单行' }
    ].map((entry) => ({
      category: 'recovery-note', tags: [], favorite: false, maskedPreview: '••••••',
      createdAt: expiresAt, updatedAt: expiresAt, ...entry
    }));
    globalThis.fetch = vi.fn(async (input) => jsonResponse(
      input === '/api/vault/status'
        ? { ok: true, initialized: true, unlocked: true, autoLockMinutes: 10, expiresAt }
        : { ok: true, entries, total: entries.length, expiresAt }
    ));
    // jsdom does not lay out lines. Simulate overflow in a value and a note independently.
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      return this.textContent === longValue || this.textContent === longNotes ? 120 : 0;
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    try {
      render(<VaultCabin sessionToken="preview" onSessionTokenChange={() => {}} />);
      const [first, second, third] = (await screen.findAllByRole('article')).map((el) => within(el));
      const expand = first.getByRole('button', { name: '展开全文' });
      expect(third.queryByRole('button', { name: '展开全文' })).toBeNull();
      fireEvent.click(first.getByRole('button', { name: '复制内容' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(longValue));
      fireEvent.click(expand);
      expect(expand.getAttribute('aria-expanded')).toBe('true');
      expect(second.getByRole('button', { name: '展开全文' }).getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(first.getByRole('button', { name: '收起全文' }));
      expect(expand.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(second.getByRole('button', { name: '展开全文' }));
      fireEvent.click(screen.getByRole('button', { name: '全部隐藏' }));
      expect(screen.queryByText(longNotes)).toBeNull();
      expect(screen.queryByText(/最后一行/)).toBeNull();
      expect(screen.queryByRole('button', { name: /全文/ })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '全部展示' }));
      expect(screen.getAllByRole('button', { name: '展开全文' })).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('automatically hydrates secrets via /reveal fallback when server list omits inline secretValue', async () => {
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    let revealCalls = 0;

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
      if (url === '/api/vault/entries/sec-legacy-1/reveal' && init?.method === 'POST') {
        revealCalls += 1;
        return jsonResponse({
          ok: true,
          id: 'sec-legacy-1',
          secretValue: 'FallbackRevealed!2027',
          notes: '兼容旧后端未重启场景',
          expiresAt
        });
      }
      if (url.startsWith('/api/vault/entries')) {
        // Simulate an older backend process that ignores `?includeSecrets=true`
        return jsonResponse({
          ok: true,
          entries: [
            {
              id: 'sec-legacy-1',
              title: 'Legacy Backend Account',
              category: 'password',
              username: 'legacy@example.com',
              tags: [],
              favorite: false,
              hasNotes: true,
              maskedPreview: '••••••2027',
              createdAt: '2027-01-01T10:00:00.000Z',
              updatedAt: '2027-01-01T10:00:00.000Z'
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

    expect(await screen.findByText('FallbackRevealed!2027')).toBeTruthy();
    expect(screen.getByText('兼容旧后端未重启场景')).toBeTruthy();
    expect(revealCalls).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: '全部隐藏' }));
    expect(screen.queryByText('FallbackRevealed!2027')).toBeNull();
    expect(screen.getByText('••••••2027')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '全部展示' }));
    expect(screen.getByText('FallbackRevealed!2027')).toBeTruthy();
    expect(screen.getByText('兼容旧后端未重启场景')).toBeTruthy();
  });
});
