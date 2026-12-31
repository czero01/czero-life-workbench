import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Send,
  Sparkles,
  X
} from 'lucide-react';
import {
  resolvePluginAiWritePrompts,
  resolvePluginQuickPrompts
} from '../../../prompts/plugin-ai-prompts.js';
import type { ResolvedPlugin } from '../../../schema/plugin.js';
import type { ResolvedPack } from '../../../schema/workbench.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';
import { triggerJarvis } from '../utils/jarvisTrigger.js';
import '../styles/plugin-ai-bar.css';

export interface PluginAiQuickTriggerPayload {
  packId: string;
  packName: string;
  promptId: string;
  label: string;
  prompt: string;
}

export interface PluginAiActionBarProps {
  plugin?: ResolvedPlugin | null;
  pack?: ResolvedPack | null;
  /**
   * - `strip`: full section card for molds cabins & dedicated workspaces (DeepCabinDrawer, Energy, Pomodoro)
   * - `toolbar`: compact inline controls for tight toolbars (Obsidian, Memo, iframe host headers)
   */
  variant?: 'strip' | 'toolbar';
  /** Accessible landmark name; defaults to `${packName} AI 快捷指令` to preserve existing semantics. */
  ariaLabel?: string;
  /** Optional explicit callback; always falls back to the canonical `triggerJarvis()` substrate. */
  onTriggerQuickPrompt?: (payload: PluginAiQuickTriggerPayload) => void;
  /** Show a "发给贾维斯" shortcut inside the expanded write-prompt drawer (default true). */
  allowSendWritePromptToJarvis?: boolean;
  /** Optional extra control slot rendered on the right side. */
  extraActions?: React.ReactNode;
  className?: string;
}

export const PluginAiActionBar: React.FC<PluginAiActionBarProps> = ({
  plugin,
  pack,
  variant = 'strip',
  ariaLabel,
  onTriggerQuickPrompt,
  allowSendWritePromptToJarvis = true,
  extraActions,
  className
}) => {
  const packId = pack?.manifest.id ?? plugin?.id ?? '';
  const packName =
    pack?.customTitle?.trim() ||
    pack?.manifest.name ||
    plugin?.manifest.name ||
    packId;

  const quickPrompts = useMemo(
    () => resolvePluginQuickPrompts({ plugin, pack }),
    [plugin, pack]
  );
  const aiWritePrompts = useMemo(
    () => resolvePluginAiWritePrompts({ plugin, pack }),
    [plugin, pack]
  );

  const [writePanelOpen, setWritePanelOpen] = useState(false);
  const [jarvisMenuOpen, setJarvisMenuOpen] = useState(false);
  const [selectedWriteId, setSelectedWriteId] = useState<string>(
    () => aiWritePrompts[0]?.id ?? ''
  );
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setSelectedWriteId((prev) =>
      aiWritePrompts.some((p) => p.id === prev) ? prev : aiWritePrompts[0]?.id ?? ''
    );
    setWritePanelOpen(false);
    setJarvisMenuOpen(false);
    setCopyState('idle');
    setCopiedId(null);
  }, [packId, aiWritePrompts]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (variant !== 'toolbar' || (!writePanelOpen && !jarvisMenuOpen)) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!toolbarRef.current?.contains(event.target as Node)) {
        setWritePanelOpen(false);
        setJarvisMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setWritePanelOpen(false);
        setJarvisMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [variant, writePanelOpen, jarvisMenuOpen]);

  if (!packId || (quickPrompts.length === 0 && aiWritePrompts.length === 0)) {
    return null;
  }

  const activeWritePrompt =
    aiWritePrompts.find((p) => p.id === selectedWriteId) ?? aiWritePrompts[0] ?? null;

  const fireJarvisTrigger = (item: {
    promptId: string;
    label: string;
    prompt: string;
  }) => {
    setJarvisMenuOpen(false);
    setWritePanelOpen(false);
    const payload: PluginAiQuickTriggerPayload = {
      packId,
      packName,
      promptId: item.promptId,
      label: item.label,
      prompt: item.prompt
    };
    if (onTriggerQuickPrompt) {
      onTriggerQuickPrompt(payload);
    } else {
      triggerJarvis({
        ...payload,
        mode: 'prefill',
        source: 'plugin-action-bar'
      });
    }
  };

  const handleCopyWritePrompt = async (target = activeWritePrompt) => {
    if (!target) return;
    const ok = await copyTextToClipboard(target.prompt);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    if (ok) {
      setCopyState('copied');
      setCopiedId(target.id);
      copyTimerRef.current = window.setTimeout(() => {
        setCopyState('idle');
        setCopiedId(null);
      }, 2400);
    } else {
      setCopyState('failed');
      setWritePanelOpen(true);
    }
  };

  const isActiveCopied =
    copyState === 'copied' && (!activeWritePrompt || copiedId === activeWritePrompt.id);

  const renderWritePromptDrawer = () => {
    if (!writePanelOpen || !activeWritePrompt) return null;
    return (
      <div
        className={`cz-ai-write-drawer${variant === 'toolbar' ? ' is-popover' : ''}`}
        role="region"
        aria-label={`${packName} AI 写入提示词预览`}
      >
        <div className="cz-ai-write-drawer-head">
          <div className="cz-ai-write-drawer-titles">
            <strong>{activeWritePrompt.label}</strong>
            <p>
              {activeWritePrompt.description ||
                '复制后粘贴给任意已连接工作台 MCP 的本地 AI Agent，即可按标准格式写入并实时刷新。'}
            </p>
          </div>
          <button
            type="button"
            className="cz-ai-write-close"
            aria-label="收起写入提示词预览"
            onClick={() => setWritePanelOpen(false)}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        {aiWritePrompts.length > 1 && (
          <div className="cz-ai-write-tabs" role="tablist" aria-label="AI 写入场景">
            {aiWritePrompts.map((wp) => (
              <button
                key={wp.id}
                type="button"
                role="tab"
                aria-selected={wp.id === activeWritePrompt.id}
                className={`cz-ai-write-tab${wp.id === activeWritePrompt.id ? ' is-active' : ''}`}
                onClick={() => {
                  setSelectedWriteId(wp.id);
                  setCopyState('idle');
                }}
              >
                <span>{wp.label}</span>
                {wp.badge && <em className="cz-ai-write-badge">{wp.badge}</em>}
              </button>
            ))}
          </div>
        )}

        {copyState === 'failed' && (
          <p className="cz-ai-write-copy-error" role="status">
            自动复制失败，请直接选中下方提示词手动复制。
          </p>
        )}

        <pre className="cz-ai-write-preview" tabIndex={0}>
          {activeWritePrompt.prompt}
        </pre>

        <div className="cz-ai-write-drawer-foot">
          <button
            type="button"
            className={`cz-ai-action-btn is-copy${isActiveCopied ? ' is-copied' : ''}`}
            onClick={() => void handleCopyWritePrompt(activeWritePrompt)}
          >
            {isActiveCopied ? (
              <>
                <Check size={13} aria-hidden="true" />
                <span>已复制提示词</span>
              </>
            ) : (
              <>
                <Copy size={13} aria-hidden="true" />
                <span>复制这条写入提示词</span>
              </>
            )}
          </button>

          {allowSendWritePromptToJarvis && (
            <button
              type="button"
              className="cz-ai-action-btn is-jarvis"
              onClick={() =>
                fireJarvisTrigger({
                  promptId: activeWritePrompt.id,
                  label: activeWritePrompt.label,
                  prompt: activeWritePrompt.prompt
                })
              }
            >
              <Send size={13} aria-hidden="true" />
              <span>直接带入贾维斯</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  if (variant === 'toolbar') {
    const primaryQuick = quickPrompts[0];
    return (
      <div
        ref={toolbarRef}
        className={`cz-ai-toolbar${className ? ` ${className}` : ''}`}
        role="region"
        aria-label={ariaLabel || `${packName} AI 快捷指令`}
      >
        {activeWritePrompt && (
          <div className="cz-ai-split-btn">
            <button
              type="button"
              className={`cz-ai-pill is-copy${isActiveCopied ? ' is-copied' : ''}`}
              title={`一键复制「${activeWritePrompt.label}」提示词给外部 AI Agent`}
              onClick={() => void handleCopyWritePrompt(activeWritePrompt)}
            >
              {isActiveCopied ? (
                <>
                  <Check size={13} aria-hidden="true" />
                  <span>已复制写入提示词</span>
                </>
              ) : (
                <>
                  <Copy size={13} aria-hidden="true" />
                  <span>AI 写入提示词</span>
                </>
              )}
            </button>
            <button
              type="button"
              className={`cz-ai-pill is-caret${writePanelOpen ? ' is-open' : ''}`}
              aria-label="展开或切换 AI 写入提示词"
              aria-expanded={writePanelOpen}
              onClick={() => {
                setJarvisMenuOpen(false);
                setWritePanelOpen((v) => !v);
              }}
            >
              {writePanelOpen ? (
                <ChevronUp size={13} aria-hidden="true" />
              ) : (
                <ChevronDown size={13} aria-hidden="true" />
              )}
            </button>
          </div>
        )}

        {primaryQuick && (
          <div className="cz-ai-split-btn">
            <button
              type="button"
              className="cz-ai-pill is-jarvis"
              title={primaryQuick.description || primaryQuick.prompt}
              onClick={() =>
                fireJarvisTrigger({
                  promptId: primaryQuick.id,
                  label: primaryQuick.label,
                  prompt: primaryQuick.prompt
                })
              }
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>问贾维斯</span>
              <ArrowUpRight size={12} aria-hidden="true" />
            </button>
            {quickPrompts.length > 1 && (
              <button
                type="button"
                className={`cz-ai-pill is-jarvis-caret${jarvisMenuOpen ? ' is-open' : ''}`}
                aria-label="展开更多贾维斯快捷指令"
                aria-expanded={jarvisMenuOpen}
                onClick={() => {
                  setWritePanelOpen(false);
                  setJarvisMenuOpen((v) => !v);
                }}
              >
                {jarvisMenuOpen ? (
                  <ChevronUp size={13} aria-hidden="true" />
                ) : (
                  <ChevronDown size={13} aria-hidden="true" />
                )}
              </button>
            )}
          </div>
        )}

        {extraActions}

        {jarvisMenuOpen && quickPrompts.length > 0 && (
          <div
            className="cz-ai-jarvis-menu"
            role="menu"
            aria-label={`${packName} 贾维斯快捷触发`}
          >
            <div className="cz-ai-jarvis-menu-head">
              <Sparkles size={12} aria-hidden="true" />
              <span>选择指令直达贾维斯</span>
            </div>
            {quickPrompts.map((qp) => (
              <button
                key={qp.id}
                type="button"
                role="menuitem"
                className="cz-ai-jarvis-menu-item"
                onClick={() =>
                  fireJarvisTrigger({
                    promptId: qp.id,
                    label: qp.label,
                    prompt: qp.prompt
                  })
                }
              >
                <span className="cz-ai-jarvis-menu-copy">
                  <strong>{qp.label}</strong>
                  {qp.description && <small>{qp.description}</small>}
                </span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}

        {renderWritePromptDrawer()}
      </div>
    );
  }

  return (
    <section
      className={`cabin-quick-prompts cz-plugin-ai-bar${className ? ` ${className}` : ''}`}
      aria-label={ariaLabel || `${packName} AI 快捷指令`}
    >
      <div className="cabin-quick-prompts-head cz-plugin-ai-bar-head">
        <div className="cz-plugin-ai-bar-title">
          <span className="cabin-quick-prompts-kicker">
            <Sparkles size={13} aria-hidden="true" />
            <span>问问贾维斯</span>
          </span>
          <span className="cabin-quick-prompts-hint">点击直达贾维斯 · 或一键复制 AI 写入提示词</span>
        </div>

        <div className="cz-plugin-ai-bar-controls">
          {activeWritePrompt && (
            <div className="cz-ai-split-btn">
              <button
                type="button"
                className={`cz-ai-pill is-copy${isActiveCopied ? ' is-copied' : ''}`}
                title={`一键复制「${activeWritePrompt.label}」提示词给外部 AI Agent`}
                onClick={() => void handleCopyWritePrompt(activeWritePrompt)}
              >
                {isActiveCopied ? (
                  <>
                    <Check size={13} aria-hidden="true" />
                    <span>已复制写入提示词</span>
                  </>
                ) : (
                  <>
                    <Copy size={13} aria-hidden="true" />
                    <span>复制 AI 写入提示词</span>
                  </>
                )}
              </button>
              <button
                type="button"
                className={`cz-ai-pill is-caret${writePanelOpen ? ' is-open' : ''}`}
                aria-label="预览或切换 AI 写入提示词"
                aria-expanded={writePanelOpen}
                onClick={() => setWritePanelOpen((v) => !v)}
              >
                {writePanelOpen ? (
                  <ChevronUp size={13} aria-hidden="true" />
                ) : (
                  <ChevronDown size={13} aria-hidden="true" />
                )}
              </button>
            </div>
          )}
          {extraActions}
        </div>
      </div>

      {quickPrompts.length > 0 && (
        <div className="cabin-quick-prompts-list">
          {quickPrompts.map((qp) => (
            <button
              key={qp.id}
              type="button"
              className="cabin-quick-prompt-btn"
              title={qp.description || qp.prompt}
              onClick={() =>
                fireJarvisTrigger({
                  promptId: qp.id,
                  label: qp.label,
                  prompt: qp.prompt
                })
              }
            >
              <span className="cabin-quick-prompt-copy">
                <span className="cabin-quick-prompt-label">{qp.label}</span>
                {qp.description && (
                  <span className="cabin-quick-prompt-desc">{qp.description}</span>
                )}
              </span>
              <ArrowUpRight size={14} className="cabin-quick-prompt-arrow" aria-hidden="true" />
            </button>
          ))}
        </div>
      )}

      {renderWritePromptDrawer()}
    </section>
  );
};
