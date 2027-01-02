import React, { useRef, useState } from 'react';
import { Check, Copy, PlugZap, X } from 'lucide-react';
import { buildMcpInstallPrompt } from '../../../prompts/jarvis-handoff-prompt.js';
import { copyTextToClipboard, fetchMcpConfigs } from '../hooks/useV2Api.js';
import { isTauriDesktop } from '../utils/desktopBridge.js';

type Status = 'loading' | 'copied' | 'recopied' | 'manual' | 'unavailable';

export function ExternalAgentConnection() {
  const dialog = useRef<HTMLDialogElement>(null);
  const attempt = useRef(0);
  const [status, setStatus] = useState<Status>('loading');
  const [instruction, setInstruction] = useState('');
  const copied = status === 'copied' || status === 'recopied';
  const pasteKey = /Mac/.test(navigator.platform) ? '⌘ V' : 'Ctrl + V';

  async function copyInstallRequest(existing?: string) {
    const id = ++attempt.current;
    setStatus('loading');
    let text = existing;
    if (!text) {
      setInstruction('');
      try {
        // Cursor's entry is the standard mcpServers JSON, with this space's absolute paths.
        const { clients, repoRoot, isDesktopRuntime } = await fetchMcpConfigs('cursor');
        const config = clients.find(client => client.id === 'cursor')?.copyContent;
        if (!config || !repoRoot) throw new Error('Missing MCP configuration');
        text = buildMcpInstallPrompt(config, repoRoot, {
          isDesktop: Boolean(isDesktopRuntime || isTauriDesktop())
        });
      } catch {
        if (id === attempt.current) setStatus('unavailable');
        return;
      }
    }
    if (id !== attempt.current || !dialog.current?.open) return;
    setInstruction(text);
    const ok = await copyTextToClipboard(text);
    if (id === attempt.current) setStatus(ok ? (existing ? 'recopied' : 'copied') : 'manual');
  }

  return <>
    <button type="button" className="hero-copy-prompt-btn" aria-haspopup="dialog"
      onClick={() => {
        dialog.current?.showModal();
        void copyInstallRequest();
      }}>
      <PlugZap size={16} aria-hidden />
      使用外部 Agent 连接
    </button>
    <dialog ref={dialog} className="agent-connect" aria-labelledby="agent-connect-title"
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      <div className="agent-connect-body">
        <div className="agent-connect-heading">
          <h2 id="agent-connect-title">使用外部 Agent 连接</h2>
          <button type="button" className="cz-btn" aria-label="关闭连接指引" onClick={() => dialog.current?.close()}>
            <X size={17} aria-hidden />
          </button>
        </div>
        <div role="status" className={`cz-shell-notice${status === 'manual' || status === 'unavailable' ? ' is-error' : ''}`}>
          {copied && <><Check size={16} aria-hidden />{status === 'recopied' ? '已重新复制 MCP 安装指令' : 'MCP 安装指令已复制'}</>}
          {status === 'loading' && '正在准备 MCP 安装指令…'}
          {status === 'manual' && '自动复制失败。点击下方文字全选，再右键选择「复制」。'}
          {status === 'unavailable' && '无法获取安装配置。请在运行工作台的电脑上打开本地工作台，再试一次。'}
        </div>
        {instruction && <>
          {status === 'manual' && (
            <textarea aria-label="MCP 安装指令" readOnly value={instruction} rows={4}
              onFocus={event => event.currentTarget.select()} onClick={event => event.currentTarget.select()} />
          )}
          <ol>
            <li><strong>在 AI 助手里新建对话</strong>
              <p>在这台电脑上打开 Codex、Claude Code、Cursor 或 Antigravity。</p>
            </li>
            <li><strong>粘贴安装指令并发送</strong>
              <p>点聊天输入框，按 <kbd>{pasteKey}</kbd> 粘贴，再点发送。若提示授权，请确认是 C-Zero 的连接请求后再允许。</p>
            </li>
            <li><strong>确认连接成功</strong>
              <p>看到它列出你的看板名称，就连好了。若当前会话尚未加载，请先在客户端 MCP 面板刷新并启用（或重启 / 新建对话），再问「请用 MCP 列出我的工作台看板」。</p>
            </li>
          </ol>
        </>}
        <div className="cz-shell-modal-actions">
          <button type="button" className="cz-btn" disabled={status === 'loading'}
            onClick={() => void copyInstallRequest(instruction)}>
            <Copy size={15} aria-hidden />{status === 'unavailable' ? '重试' : '重新复制指令'}
          </button>
          <button type="button" className="cz-btn is-primary" onClick={() => dialog.current?.close()}>知道了</button>
        </div>
      </div>
    </dialog>
  </>;
}
