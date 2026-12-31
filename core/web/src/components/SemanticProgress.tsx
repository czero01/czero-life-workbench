import React from 'react';
import type { KbSemanticStatus } from '../types/v2.js';
import { semanticModelName } from './KbRetrievalInfo.js';

function ProgressBar({ name, percent }: { name: string; percent: number }) {
  return (
    <div className="cz-kb-semantic-progress-track" role="progressbar"
      aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <div className="cz-kb-semantic-progress-fill" style={{ width: `${percent}%` }} />
    </div>
  );
}

function formatTransferSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb >= 100 ? Math.round(mb) : mb.toFixed(1)} MB`;
}

function fmtCount(n: number): string {
  return n.toLocaleString('en-US');
}

export function SemanticProgress({ status }: { status: KbSemanticStatus }) {
  const {
    state,
    embeddedChunks,
    pendingChunks,
    totalChunks,
    indexingProgress,
    otherIndex,
    downloadLoadedBytes,
    downloadTotalBytes
  } = status;
  const downloading = state === 'downloading';
  const loading = state === 'loading';
  const cached = status.modelCached || status.modelLoaded || loading || state === 'indexing';
  const download = downloading
    ? Math.max(0, Math.min(100, status.downloadProgress ?? 0))
    : cached
      ? 100
      : 0;
  const complete = totalChunks > 0 && !pendingChunks;
  const coverage = totalChunks
    ? pendingChunks > 0
      ? Math.min(99, Math.floor((embeddedChunks * 100) / totalChunks))
      : 100
    : 0;
  const preset = status.presets.find((p) => p.id === status.presetId);
  const model = preset?.name ?? status.presetId;
  const downloadLabel = downloading
    ? `${status.downloadFile ? '当前文件' : '下载中'} ${download}%`
    : loading
      ? '已下载 · 加载中'
      : cached
        ? '已下载 100%'
        : state === 'error'
          ? '下载失败'
          : '待下载';
  const sizeHint =
    downloading && downloadLoadedBytes !== undefined && downloadTotalBytes && downloadTotalBytes > 0
      ? ` · ${formatTransferSize(downloadLoadedBytes)} / ${formatTransferSize(downloadTotalBytes)}`
      : preset
        ? cached
          ? ` · ${preset.downloadSizeMb} MB`
          : ` · 约 ${preset.downloadSizeMb} MB`
        : '';
  const indexLabel = !totalChunks
    ? '等待导入资料'
    : complete
      ? '已建好 100%'
      : state === 'error'
        ? `已中断 · ${coverage}%`
        : state === 'indexing'
          ? `构建中 ${coverage}%`
          : downloading || loading
            ? `等待模型 · ${coverage}%`
            : embeddedChunks
              ? `部分可用 · ${coverage}%`
              : '尚未建立';
  return (
    <div className="cz-kb-progress" role="group" aria-label="本地语义检索进度">
      <div className="cz-kb-progress-step">
        <div><strong>模型下载</strong><span>{downloadLabel}</span></div>
        <ProgressBar name="模型下载" percent={download} />
        <span>{model}{sizeHint}
          {downloading && status.downloadFile && ` · ${status.downloadFile}`}
          {loading && ' · 正在加载'}
          {state === 'error' && !status.modelLoaded && cached && ' · 加载失败'}
        </span>
      </div>
      <div className="cz-kb-progress-step">
        <div><strong>语义向量</strong><span>{indexLabel}</span></div>
        <ProgressBar name="语义向量" percent={coverage} />
        <span>
          已建 {fmtCount(embeddedChunks)} / {fmtCount(totalChunks)} 段
          {pendingChunks > 0 && ` · 剩余 ${fmtCount(pendingChunks)} 段`}
          {state === 'indexing' && indexingProgress &&
            ` · 本次已处理 ${fmtCount(indexingProgress.done)} / ${fmtCount(indexingProgress.total)} 段`}
        </span>
      </div>
      <div className="cz-kb-progress-note" role="status">
        {!totalChunks ? '导入资料后即可建立向量。'
          : !embeddedChunks ? '当前仅支持关键词检索。'
          : state === 'error' ? '已建好的向量会保留。模型不可用时会自动使用关键词。'
          : downloading || (!cached && !loading) ? '向量已保留，模型下载完成后可用于语义检索。'
          : loading && complete ? '全部向量已建好，模型加载完成后即可使用语义混合检索。'
          : complete ? '全部向量已建好，知识库和 AI 自动搜索可使用语义混合检索。'
          : '已建好的段落可参与语义混合检索，其余段落仍可按关键词搜索。'}
        {otherIndex && (
          <span> 已有 {fmtCount(otherIndex.embeddedChunks)} 段向量属于 {semanticModelName(otherIndex.modelId)}，切回该模型可直接复用，无需重算。</span>
        )}
      </div>
    </div>
  );
}
