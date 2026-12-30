import { ChevronDown, Cpu, RefreshCw } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { fetchAgentModels } from '../hooks/useV2Api.js';
import type { AgentModelsResponse, LocalAgentId } from '../types/v2.js';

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
