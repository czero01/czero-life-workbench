import React from 'react';
import type { KbRetrieval } from '../types/v2.js';

const MODEL_NAMES: Record<string, string> = {
  'embeddinggemma-300m': 'EmbeddingGemma 300M',
  'bge-base-zh': 'BGE Base ZH v1.5',
  'bge-small-zh': 'BGE Small ZH v1.5'
};

export function semanticModelName(id: string) {
  const preset = id.split(':')[0];
  return Object.hasOwn(MODEL_NAMES, preset) ? MODEL_NAMES[preset] : id;
}

const REASONS = {
  disabled: '本地语义检索未开启',
  'not-indexed': '当前模型还没有可用向量',
  'model-error': '本地模型调用失败',
  'no-match': '已查询向量，未命中相关段落',
  'lexical-only': '已指定关键词检索',
  'no-query': '仅按条件筛选',
  empty: '暂无可检索的段落'
};

export function KbRetrievalInfo({ retrieval, label }: { retrieval: KbRetrieval; label: string }) {
  const { mode, semanticModelId, semanticReason, semanticCoverage } = retrieval;
  const usedModel = mode !== 'lexical' || semanticReason === 'no-match';
  return (
    <div className="cz-kb-retrieval-info" role="status">
      <span>{label}</span>
      <strong className={usedModel ? 'cz-kb-mode-tag' : undefined}>
        {mode === 'hybrid' ? '语义混合' : mode === 'semantic' ? '纯语义'
          : semanticReason === 'no-match' ? '关键词结果' : '仅关键词'}
      </strong>
      {usedModel && semanticModelId && <span>· {semanticModelName(semanticModelId)}</span>}
      {semanticReason && <span>· {REASONS[semanticReason]}</span>}
      {semanticCoverage && semanticCoverage.embeddedChunks < semanticCoverage.totalChunks && (
        <span>· 向量覆盖 {semanticCoverage.embeddedChunks.toLocaleString('en-US')} / {semanticCoverage.totalChunks.toLocaleString('en-US')} 段</span>
      )}
    </div>
  );
}
