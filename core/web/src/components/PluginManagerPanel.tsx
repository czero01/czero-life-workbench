import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy
} from 'lucide-react';
import { buildPackCreationPrompt } from '../../../prompts/jarvis-handoff-prompt.js';
import type {
  PluginNavSlot,
  ResolvedPlugin
} from '../../../schema/plugin.js';
import { buildPluginIngestCurlExample } from '../hooks/usePluginApi.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';
import '../styles/plugins.css';

export interface PluginManagerPanelProps {
  formOpen: boolean;
  creationPrompt: ReturnType<typeof usePluginCreationPrompt>;
  revealedToken: {
    plugin: ResolvedPlugin;
    token: string;
  } | null;
  onRevealToken: (next: { plugin: ResolvedPlugin; token: string } | null) => void;
  onError?: (msg: string | null) => void;
  children?: React.ReactNode;
}

export function navSlotLabel(slot: PluginNavSlot): string {
  if (slot === 'primary') return '主导航';
  if (slot === 'pack') return '我的板块';
  return '隐藏入口';
}

// Start the clipboard write in the opening click, while the browser grants user activation.
export function usePluginCreationPrompt() {
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied' | 'manual'>('idle');
  const attempt = useRef(0);

  const copy = async () => {
    const id = ++attempt.current;
    setStatus('copying');
    const copied = await copyTextToClipboard(buildPackCreationPrompt(draft));
    if (id === attempt.current) setStatus(copied ? 'copied' : 'manual');
  };

  const edit = (value: string) => {
    attempt.current++;
    setDraft(value);
    setStatus('idle');
  };

  return { draft, status, copy, edit };
}

export const PluginManagerPanel: React.FC<PluginManagerPanelProps> = ({
  formOpen,
  creationPrompt,
  revealedToken,
  onRevealToken,
  onError,
  children
}) => {
  const { draft, status, copy, edit } = creationPrompt;
  const pasteKey = /Mac/.test(navigator.platform) ? '⌘ V' : 'Ctrl + V';
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const tokenBanner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (revealedToken) tokenBanner.current?.scrollIntoView?.({ block: 'nearest' });
  }, [revealedToken]);

  const copyText = async (key: string, text: string) => {
    if (await copyTextToClipboard(text)) {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } else {
      onError?.('复制失败，请手动选中复制');
    }
  };

  return (
    <>
      {revealedToken && (
        <div ref={tokenBanner} className="cz-plugin-token-banner" role="status">
          <strong>
            「{revealedToken.plugin.manifest.name}」专属 Ingest Token 已生成（仅展示这一次，请及时保存）
          </strong>
          <div className="cz-plugin-token-row">
            <code className="cz-plugin-token-code">{revealedToken.token}</code>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => void copyText('token', revealedToken.token)}
            >
              {copiedKey === 'token' ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedKey === 'token' ? '已复制' : '复制 Token'}</span>
            </button>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() =>
                void copyText(
                  'curl-new',
                  buildPluginIngestCurlExample(revealedToken.plugin, revealedToken.token)
                )
              }
            >
              {copiedKey === 'curl-new' ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedKey === 'curl-new' ? '已复制示例' : '复制推送命令'}</span>
            </button>
            <button
              type="button"
              className="cz-btn cz-btn-compact"
              onClick={() => onRevealToken(null)}
            >
              我已保存
            </button>
          </div>
        </div>
      )}

      {formOpen && (
        <div className="cz-plugin-form">
          <section className="cz-plugin-agent-box" aria-label="AI创造插件指引">
            <div className={`cz-plugin-copy-status is-${status}`} role="status">
              {status === 'copying' && '正在复制提示词…'}
              {status === 'copied' && <><Check size={17} aria-hidden />提示词已复制</>}
              {status === 'idle' && '想法已更新，请重新复制提示词。'}
              {status === 'manual' && '自动复制失败。点击下方文字全选，再手动复制。'}
            </div>
            {status === 'manual' && (
              <textarea
                className="cz-plugin-prompt-fallback"
                aria-label="AI创造插件提示词"
                readOnly
                rows={5}
                value={buildPackCreationPrompt(draft)}
                onFocus={event => event.currentTarget.select()}
                onClick={event => event.currentTarget.select()}
              />
            )}

            <ol className="cz-agent-steps" aria-label="创建步骤">
              <li>
                <strong>把提示词发给 AI 助手</strong>
                <p>在本机打开 Codex、Claude Code 或 WorkBuddy，新建对话，按 <kbd>{pasteKey}</kbd> 粘贴并发送。</p>
              </li>
              <li>
                <strong>告诉 AI 你想做什么</strong>
                <p>比如「做一个阅读插件，记录每本书的进度，在首页显示正在读的书」。</p>
              </li>
              <li>
                <strong>回到工作台查看插件</strong>
                <p>等 AI 创建完成，在「插件管理」里找到新插件，选择要在首页展示的卡片。</p>
              </li>
            </ol>

            <details className="cz-plugin-mode-guide">
              <summary>该选哪种插件？</summary>
              <p><strong>标准卡片</strong> · 清单、进度、打卡和到期提醒，直接在工作台编辑。</p>
              <p><strong>本地扩展包</strong> · 自定义页面和交互，适合无需后台的工具。</p>
              <p><strong>外部服务</strong> · 接入已有网页或持续运行的采集、分析和通知服务。</p>
              <p>内置工作区仅供官方使用。提示词已包含数据存放、插件通信和通知权限说明。</p>
            </details>

            <div className="cz-plugin-prompt-edit">
              <label className="cz-plugin-form-field">
                <span>把你的想法写进提示词（选填）</span>
                <input
                  type="text"
                  placeholder="例如，记录每周跑步里程和配速"
                  value={draft}
                  onChange={event => edit(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="cz-btn is-primary"
                disabled={status === 'copying'}
                onClick={() => void copy()}
              >
                <Copy size={15} aria-hidden />
                {status === 'copied' ? '重新复制提示词' : '一键复制提示词'}
              </button>
            </div>
          </section>
        </div>
      )}

      {children}
    </>
  );
};
