import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { buildPluginRepairPrompt, type PluginRepairContext } from '../../../prompts/plugin-repair.js';
import { copyTextToClipboard } from '../hooks/useV2Api.js';
import '../styles/plugin-repair.css';

export function PluginRepairButton(context: PluginRepairContext) {
  const [state, setState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const [manual, setManual] = useState('');
  const copy = async () => {
    const text = buildPluginRepairPrompt(context);
    if (await copyTextToClipboard(text)) {
      setState('copied');
      setManual('');
    } else {
      setManual(text);
      setState('manual');
    }
  };
  return (
    <div className="cz-plugin-repair" onClick={event => event.stopPropagation()}>
      <button type="button" className="cz-btn cz-btn-compact" onClick={() => void copy()}
        title="复制插件版本、错误类型及配置摘要，不含密钥和卡片内容">
        {state === 'copied' ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
        <span>{state === 'copied' ? '已复制，粘贴给 AI 助手' : '复制 AI 修复提示词'}</span>
      </button>
      {state === 'manual' && (
        <label>
          <span role="status">自动复制失败，请选中下方文字复制给 AI 助手。</span>
          <textarea aria-label="AI 修复提示词" rows={5} readOnly value={manual}
            onFocus={e => e.currentTarget.select()} onClick={e => e.currentTarget.select()} />
        </label>
      )}
    </div>
  );
}

export class PluginRenderBoundary extends React.Component<React.PropsWithChildren<PluginRepairContext>> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    const { children, ...context } = this.props;
    if (!this.state.failed) return children;
    return (
      <div className="cz-card-error" role="alert">
        <p>此插件显示异常，原有数据已保留。</p>
        <button type="button" className="cz-btn cz-btn-compact" onClick={() => this.setState({ failed: false })}>重试</button>
        <PluginRepairButton {...context} failure="RENDER_FAILED" />
      </div>
    );
  }
}
