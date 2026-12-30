import { Brain, ChevronDown, Cpu, RefreshCw } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { fetchAgentModels } from '../hooks/useV2Api.js';
import type { AgentModelsResponse, LocalAgentId, ThinkingDepth } from '../types/v2.js';

export interface ThinkingDepthOptionMeta {
  id: ThinkingDepth;
  label: string;
  shortLabel: string;
  hint: string;
}

export const THINKING_DEPTH_OPTIONS: readonly ThinkingDepthOptionMeta[] = [
  { id: 'auto', label: '跟随默认', shortLabel: '自动', hint: '使用引擎与模型的默认思考深度' },
  { id: 'low', label: '快速思考 (Low)', shortLabel: '快速', hint: '响应最快，适合待办勾选与轻量查询' },
  { id: 'medium', label: '均衡思考 (Medium)', shortLabel: '均衡', hint: '日常规划、整理与卡片更新的最佳平衡' },
  { id: 'high', label: '深度思考 (High)', shortLabel: '深度', hint: '适合跨源分析与专属模块架构编排' },
  { id: 'xhigh', label: '极致深度 (XHigh)', shortLabel: '极致', hint: '最高推理预算（不支持的引擎自动适配最高档）' }
] as const;

const THINKING_DEPTH_SUPPORTED_AGENTS = new Set<LocalAgentId>([
  'codex',
  'antigravity',
  'claude',
  'custom'
]);

export function agentSupportsThinkingDepth(
  agentId: LocalAgentId,
  explicitSupport?: boolean
): boolean {
  if (explicitSupport !== undefined) return explicitSupport;
  return THINKING_DEPTH_SUPPORTED_AGENTS.has(agentId);
}

interface ModelPickerProps {
  agentId: LocalAgentId;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  variant: 'guide' | 'settings' | 'chat';
}

export function AgentModelPicker({ agentId, value, onChange, disabled, variant }: ModelPickerProps) {
  const [catalog, setCatalog] = useState<AgentModelsResponse | null>(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setCatalog(null);
    void fetchAgentModels(agentId, refresh > 0).then((result) => {
      if (!cancelled) setCatalog(result);
    }).catch(() => {
      if (!cancelled) setCatalog({ agentId, models: [], status: 'unavailable' });
    });
    return () => { cancelled = true; };
  }, [agentId, refresh]);

  const current = catalog?.agentId === agentId ? catalog : null;
  const models = current?.models ?? [];
  const selected = models.find((m) => m.id === value);
  const official = models.find((m) => m.recommended);
  const label = official ? `跟随默认（${official.label}）` : '跟随官方默认';
  const chat = variant === 'chat';
  const select = (
    <select
      className={chat ? undefined : 'cz-select cz-select-compact'}
      aria-label={chat ? '选择对话模型' : '默认模型'}
      value={value}
      disabled={disabled || !current}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{current ? label : '正在获取模型…'}</option>
      {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
      {value && !selected && <option value={value}>{value}（已保存，未验证）</option>}
    </select>
  );

  if (chat) {
    if (current && !models.length && !value) return null;
    return (
      <label className="j-model-pill" title={selected?.label || value || label}>
        <Cpu size={13} aria-hidden="true" />
        <span>{selected?.label || value || (current ? '默认模型' : '获取模型中…')}</span>
        <ChevronDown size={12} aria-hidden="true" />
        {select}
      </label>
    );
  }
  return (
    <div className={variant === 'guide' ? 'cz-guide-models' : 'cz-agent-model-inline'}>
      <label>
        默认模型
        {select}
      </label>
      <div className="cz-model-feedback">
        <span role="status">
          {!current ? '正在向助手查询…'
            : models.length ? `助手返回了 ${models.length} 个模型`
            : current.status === 'unsupported' ? '此助手未提供模型列表。'
            : '未获取到模型，请确认命令行工具已安装并登录。'}
        </span>
        {current && current.status !== 'unsupported' && (
          <button type="button" className="cz-model-refresh" disabled={disabled}
            onClick={() => setRefresh((n) => n + 1)}>
            <RefreshCw size={12} aria-hidden="true" /> 刷新模型
          </button>
        )}
      </div>
    </div>
  );
}

export interface AgentThinkingDepthPickerProps {
  agentId: LocalAgentId;
  value: ThinkingDepth;
  onChange: (value: ThinkingDepth) => void;
  disabled?: boolean;
  supported?: boolean;
  supportedLevels?: ThinkingDepth[];
  variant: 'guide' | 'settings' | 'chat';
}

export function AgentThinkingDepthPicker({
  agentId,
  value,
  onChange,
  disabled,
  supported,
  supportedLevels,
  variant
}: AgentThinkingDepthPickerProps) {
  if (!agentSupportsThinkingDepth(agentId, supported)) {
    return null;
  }

  const allowedSet =
    supportedLevels && supportedLevels.length > 0
      ? new Set<ThinkingDepth>(['auto', ...supportedLevels])
      : null;
  const options = allowedSet
    ? THINKING_DEPTH_OPTIONS.filter((opt) => allowedSet.has(opt.id))
    : THINKING_DEPTH_OPTIONS;
  const active = options.find((opt) => opt.id === value) ?? options[0];

  if (variant === 'chat') {
    return (
      <label
        className="j-model-pill j-depth-pill"
        title={`思考深度：${active.label} — ${active.hint}`}
      >
        <Brain size={13} aria-hidden="true" />
        <span><span className="j-depth-prefix">思考：</span>{active.shortLabel}</span>
        <ChevronDown size={12} aria-hidden="true" />
        <select
          aria-label="选择思考深度"
          value={active.id}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value as ThinkingDepth)}
        >
          {options.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (variant === 'guide') {
    return (
      <div className="cz-guide-depth">
        <div className="cz-guide-depth-head">
          <span className="cz-guide-depth-label">
            <Brain size={14} aria-hidden="true" />
            <span>思考深度</span>
          </span>
          <span className="cz-guide-depth-hint">{active.hint}</span>
        </div>
        <div className="cz-depth-pills" role="group" aria-label="选择思考深度">
          {options.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className="cz-depth-pill"
              aria-pressed={active.id === opt.id}
              disabled={disabled}
              title={opt.hint}
              onClick={() => onChange(opt.id)}
            >
              {opt.shortLabel}
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="cz-agent-model-inline cz-agent-depth-inline">
      <label>
        思考深度
        <select
          className="cz-select cz-select-compact"
          aria-label="默认思考深度"
          value={active.id}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value as ThinkingDepth)}
        >
          {options.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
