import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Sparkles, X } from 'lucide-react';
import {
  resolvePrimaryPluginAiWritePrompt,
  resolvePrimaryPluginQuickPrompt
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
  /** Kept for caller compatibility; all plugins render the unified compact top-right duo. */
  variant?: 'strip' | 'toolbar';
  /** Accessible landmark name; defaults to `${packName} AI 快捷指令`. */
  ariaLabel?: string;
  /** Optional explicit callback; falls back to the canonical `triggerJarvis()` substrate. */
  onTriggerQuickPrompt?: (payload: PluginAiQuickTriggerPayload) => void;
  /** Kept for caller compatibility. */
  allowSendWritePromptToJarvis?: boolean;
  /** Optional extra control slot rendered on the right side. */
  extraActions?: React.ReactNode;
  className?: string;
}

export const PluginAiActionBar: React.FC<PluginAiActionBarProps> = ({
  plugin,
  pack,
  ariaLabel,
  onTriggerQuickPrompt,
  extraActions,
  className
}) => {
  const packId = pack?.manifest.id ?? plugin?.id ?? '';
  const packName =
    pack?.customTitle?.trim() ||
    pack?.manifest.name ||
    plugin?.manifest.name ||
    packId;

  const primaryWritePrompt = useMemo(
    () => resolvePrimaryPluginAiWritePrompt({ plugin, pack }),
    [plugin, pack]
  );
  const primaryQuickPrompt = useMemo(
    () => resolvePrimaryPluginQuickPrompt({ plugin, pack }),
    [plugin, pack]
  );

  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setCopyState('idle');
    setFallbackOpen(false);
  }, [packId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!fallbackOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setFallbackOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setFallbackOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [fallbackOpen]);

  if (!packId || (!primaryWritePrompt && !primaryQuickPrompt)) {
    return null;
  }

  const handleCopyPrompt = async () => {
    if (!primaryWritePrompt) return;
    const ok = await copyTextToClipboard(primaryWritePrompt.prompt);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    if (ok) {
      setCopyState('copied');
      setFallbackOpen(false);
      copyTimerRef.current = window.setTimeout(() => {
        setCopyState('idle');
      }, 2200);
    } else {
      setCopyState('failed');
      setFallbackOpen(true);
    }
  };

  const handleTriggerJarvis = () => {
    if (!primaryQuickPrompt) return;
    setFallbackOpen(false);
    const payload: PluginAiQuickTriggerPayload = {
      packId,
      packName,
      promptId: primaryQuickPrompt.id,
      label: primaryQuickPrompt.label,
      prompt: primaryQuickPrompt.prompt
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

  return (
    <div
      ref={rootRef}
      className={`cz-ai-actions${className ? ` ${className}` : ''}`}
      role="region"
      aria-label={ariaLabel || `${packName} AI 快捷指令`}
    >
      {primaryWritePrompt && (
        <button
          type="button"
          className={`cz-ai-btn is-copy${copyState === 'copied' ? ' is-copied' : ''}`}
          title={
            primaryWritePrompt.description ||
            '一键复制统一 AI 提示词（单条 / 多条 / 批量整理通用）'
          }
          onClick={() => void handleCopyPrompt()}
        >
          {copyState === 'copied' ? (
            <>
              <Check size={13.5} strokeWidth={2.4} aria-hidden="true" />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy size={13.5} strokeWidth={2} aria-hidden="true" />
              <span>复制提示词</span>
            </>
          )}
        </button>
      )}

      {primaryQuickPrompt && (
        <button
          type="button"
          className="cz-ai-btn is-jarvis"
          title={primaryQuickPrompt.description || primaryQuickPrompt.label}
          onClick={handleTriggerJarvis}
        >
          <Sparkles size={13.5} strokeWidth={2.1} aria-hidden="true" />
          <span>贾维斯</span>
        </button>
      )}

      {extraActions}

      {fallbackOpen && primaryWritePrompt && (
        <div
          className="cz-ai-copy-fallback"
          role="region"
          aria-label={`${packName} 手动复制提示词`}
        >
          <div className="cz-ai-copy-fallback-head">
            <span>自动复制受限，请选中下方提示词手动复制</span>
            <button
              type="button"
              className="cz-ai-copy-fallback-close"
              aria-label="关闭手动复制提示词"
              onClick={() => setFallbackOpen(false)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <pre className="cz-ai-copy-fallback-pre" tabIndex={0}>
            {primaryWritePrompt.prompt}
          </pre>
        </div>
      )}
    </div>
  );
};
