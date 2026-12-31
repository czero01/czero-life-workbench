import { Sparkles } from 'lucide-react';
import React from 'react';
import type { KbSemanticStatus, SemanticPresetId } from '../types/v2.js';

export type SearchChoice = SemanticPresetId | 'off';

const MODEL_HINTS: Record<SemanticPresetId, string> = {
  'embeddinggemma-300m': '中英文跨语言搜索',
  'bge-base-zh': '中文搜索兼顾速度与效果',
  'bge-small-zh': '轻量中文搜索'
};

interface Props {
  status: KbSemanticStatus;
  choice: SearchChoice;
  disabled: boolean;
  onChange: (choice: SearchChoice) => void;
}

export function OnboardingSemanticSearch({ status, choice, disabled, onChange }: Props) {
  const { hardware, presets } = status;
  const selected = presets.find((preset) => preset.id === choice);
  const cached = status.modelCached && status.presetId === choice;
  const hardwareLabel = hardware && hardware.memoryGB > 0 && hardware.cpuThreads > 0
    ? `${hardware.memoryGB} GB 内存 · ${hardware.cpuThreads} 个逻辑核心`
    : '优先降低资源占用';

  return (
    <div className="cz-onboard-semantic">
      <label>
        <span>
          <Sparkles size={16} aria-hidden="true" />本地语义检索
          {selected?.recommended && <small>本机推荐</small>}
        </span>
        <select
          className="cz-select"
          aria-label="本地语义检索"
          aria-describedby="cz-onboard-search-hint"
          value={choice}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value as SearchChoice)}
        >
          {presets.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.recommended && preset.id !== choice ? '推荐 · ' : ''}{preset.name}
            </option>
          ))}
          <option value="off">仅关键词检索</option>
        </select>
      </label>
      <p id="cz-onboard-search-hint">
        {selected ? (
          <>
            {selected.recommended && `${hardwareLabel} · `}{MODEL_HINTS[selected.id]}
            <br />
            {cached ? '模型已缓存' : `首次索引时按需下载约 ${selected.downloadSizeMb} MB`}，资料在本机处理。
          </>
        ) : '无需下载模型。之后可在知识库中开启语义检索。'}
      </p>
    </div>
  );
}
