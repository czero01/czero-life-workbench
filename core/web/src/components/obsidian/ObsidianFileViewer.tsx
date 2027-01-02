import React, { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  FolderOpen,
  Grid2x2,
  LayoutGrid,
  Link2,
  Maximize2,
  PictureInPicture2,
  Repeat,
  RotateCw,
  Sparkles,
  Table2,
  WrapText,
  ZoomIn,
  ZoomOut
} from 'lucide-react';
import {
  formatObsidianFileSize,
  getObsidianExtensionBadge
} from '../../../../obsidian/file-types.js';
import type { ObsidianFileDetail } from '../../../../obsidian/types.js';
import { copyTextToClipboard } from '../../hooks/useV2Api.js';

export interface ObsidianFileViewerProps {
  detail: ObsidianFileDetail;
  onPreviewImage?: (src: string, alt: string) => void;
  onOpenExternally?: (path: string, mode: 'open' | 'reveal') => Promise<void>;
  onCopyEmbed?: (syntax: string) => void;
  onAskInChat?: () => void;
  onOpenBacklinks?: () => void;
  onNavigateVaultFile?: (filePath: string) => void;
}

const DARWIN_TRANSCODE_EXTS = new Set(['.heic', '.heif', '.tif', '.tiff']);
const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

function formatMediaDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.round(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

function formatModifiedTime(mtimeMs: number): string {
  try {
    return new Date(mtimeMs).toLocaleString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return '';
  }
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isArchiveExt(ext: string): boolean {
  return ['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz', '.dmg'].includes(ext);
}

export const ObsidianFileViewer: React.FC<ObsidianFileViewerProps> = ({
  detail,
  onPreviewImage,
  onOpenExternally,
  onCopyEmbed,
  onAskInChat,
  onOpenBacklinks,
  onNavigateVaultFile
}) => {
  // Image state
  const [imageSrc, setImageSrc] = useState(detail.assetUrl);
  const [triedTranscode, setTriedTranscode] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [imageMeta, setImageMeta] = useState<{ width: number; height: number } | null>(null);
  const [imageZoom, setImageZoom] = useState<'fit' | number>('fit');
  const [imageRotation, setImageRotation] = useState<number>(0);
  const [checkerboard, setCheckerboard] = useState<boolean>(
    ['.png', '.svg', '.webp', '.gif', '.ico', '.avif', '.apng'].includes(detail.extension)
  );

  // Video & Audio state
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [mediaError, setMediaError] = useState(false);
  const [mediaMeta, setMediaMeta] = useState<{
    width?: number;
    height?: number;
    duration?: number;
  } | null>(null);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [videoLoop, setVideoLoop] = useState<boolean>(false);

  // Document & Text view state
  const [docSubMode, setDocSubMode] = useState<'preview' | 'source'>('preview');
  const [activeSheetIdx, setActiveSheetIdx] = useState<number>(0);
  const [wordWrap, setWordWrap] = useState<boolean>(true);
  const [copiedText, setCopiedText] = useState<boolean>(false);

  // Reset per-file viewer state when switching files
  useEffect(() => {
    setImageSrc(detail.assetUrl);
    setTriedTranscode(false);
    setImageError(false);
    setImageMeta(null);
    setImageZoom('fit');
    setImageRotation(0);
    setCheckerboard(
      ['.png', '.svg', '.webp', '.gif', '.ico', '.avif', '.apng'].includes(detail.extension)
    );
    setMediaError(false);
    setMediaMeta(null);
    setPlaybackRate(1);
    setVideoLoop(false);
    setDocSubMode('preview');
    setActiveSheetIdx(0);
    setCopiedText(false);
  }, [detail.path, detail.assetUrl, detail.extension]);

  // Apply playbackRate to active media element
  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = playbackRate;
    if (audioRef.current) audioRef.current.playbackRate = playbackRate;
  }, [playbackRate]);

  const highlightedCodeHtml = useMemo(() => {
    if (detail.textContent === undefined) return '';
    const lang = detail.highlightLang;
    try {
      if (lang && lang !== 'plaintext' && hljs.getLanguage(lang)) {
        const raw = hljs.highlight(detail.textContent, { language: lang }).value;
        return DOMPurify.sanitize(raw, { ALLOWED_TAGS: ['span'], ALLOWED_ATTR: ['class'] });
      }
    } catch {
      // Fallback to plain escaped text
    }
    return escapeHtml(detail.textContent);
  }, [detail.textContent, detail.highlightLang]);

  const embedSyntax = useMemo(() => {
    const isMediaEmbed =
      detail.fileKind === 'image' ||
      detail.fileKind === 'video' ||
      detail.fileKind === 'audio' ||
      detail.fileKind === 'pdf';
    return isMediaEmbed ? `![[${detail.name}]]` : `[[${detail.name}]]`;
  }, [detail.fileKind, detail.name]);

  const handleCopyEmbedSyntax = () => {
    void copyTextToClipboard(embedSyntax).then(() => {
      onCopyEmbed?.(embedSyntax);
    });
  };

  const handleCopyAllText = () => {
    if (!detail.textContent) return;
    void copyTextToClipboard(detail.textContent).then((ok) => {
      if (ok) {
        setCopiedText(true);
        window.setTimeout(() => setCopiedText(false), 1600);
      }
    });
  };

  const stepZoom = (direction: 1 | -1) => {
    setImageZoom((prev) => {
      const current = prev === 'fit' ? 1 : prev;
      if (direction > 0) {
        const next = ZOOM_STEPS.find((s) => s > current + 0.01);
        return next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
      }
      const lower = [...ZOOM_STEPS].reverse().find((s) => s < current - 0.01);
      return lower ?? ZOOM_STEPS[0];
    });
  };

  const handleImageError = () => {
    if (!triedTranscode && DARWIN_TRANSCODE_EXTS.has(detail.extension)) {
      setTriedTranscode(true);
      setImageSrc(`${detail.assetUrl}&transcode=jpeg`);
      return;
    }
    setImageError(true);
  };

  const handleRequestPiP = async () => {
    const video = videoRef.current;
    if (!video || !('requestPictureInPicture' in video)) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await video.requestPictureInPicture();
      }
    } catch {
      // Ignore PiP rejection
    }
  };

  const extBadge = getObsidianExtensionBadge(detail.name);
  const canAskJarvis = Boolean(
    onAskInChat &&
      (detail.textContent ||
        (detail.sheets && detail.sheets.length > 0) ||
        (detail.slides && detail.slides.length > 0))
  );

  const renderHeroIcon = () => {
    if (detail.fileKind === 'image') return <FileImage size={32} />;
    if (detail.fileKind === 'video') return <FileVideo size={32} />;
    if (detail.fileKind === 'audio') return <FileAudio size={32} />;
    if (detail.extension === '.xlsx' || detail.extension === '.csv' || detail.extension === '.tsv') {
      return <FileSpreadsheet size={32} />;
    }
    if (detail.extension === '.canvas') return <LayoutGrid size={32} />;
    if (detail.fileKind === 'text') return <FileCode2 size={32} />;
    if (isArchiveExt(detail.extension)) return <FileArchive size={32} />;
    return <File size={32} />;
  };

  const renderSheetTable = (sheetIdx: number) => {
    const sheets = detail.sheets ?? [];
    const sheet = sheets[sheetIdx] ?? sheets[0];
    if (!sheet || sheet.rows.length === 0) {
      return <div className="obs-file-empty-note">当前表格没有可展示的数据行。</div>;
    }
    const [headerRow, ...bodyRows] = sheet.rows;
    return (
      <div className="obs-file-sheet-stage">
        {sheets.length > 1 && (
          <div className="obs-file-sheet-tabs" role="tablist" aria-label="工作表切换">
            {sheets.map((s, i) => (
              <button
                key={`${s.name}-${i}`}
                type="button"
                role="tab"
                aria-selected={i === sheetIdx}
                className={i === sheetIdx ? 'is-active' : ''}
                onClick={() => setActiveSheetIdx(i)}
              >
                {s.name}
              </button>
            ))}
          </div>
        )}
        <div className="obs-file-table-scroll">
          <table className="obs-table obs-file-data-table">
            <thead>
              <tr>
                <th className="obs-file-row-num">#</th>
                {headerRow.map((cell, ci) => (
                  <th key={ci}>{cell || `列 ${ci + 1}`}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  <td className="obs-file-row-num cz-mono-num">{ri + 1}</td>
                  {row.map((cell, ci) => (
                    <td key={ci}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {sheet.truncated && (
          <div className="obs-file-truncation-banner">
            表格行数较多，当前仅预览前 {sheet.rows.length} 行；可点击「系统打开」或「下载」查看完整数据。
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      {/* Unified File Header */}
      <div className="obs-note-header obs-file-header">
        <div className="obs-note-breadcrumb">
          {detail.folder && <span className="obs-breadcrumb-folder">{detail.folder} /</span>}
          <span className="obs-file-title-text" title={detail.path}>
            {detail.name}
          </span>
          <span className={`obs-file-ext-pill is-${detail.fileKind}`}>{extBadge}</span>
        </div>

        <div className="obs-note-controls">
          <button
            type="button"
            className="obs-file-action-btn"
            title={`复制 Obsidian 引用语法 ${embedSyntax}`}
            onClick={handleCopyEmbedSyntax}
          >
            <Link2 size={13} />
            <span>复制引用</span>
          </button>

          {onOpenExternally && detail.canOpenExternally && (
            <button
              type="button"
              className="obs-file-action-btn"
              title="使用本机系统默认应用打开此文件"
              onClick={() => void onOpenExternally(detail.path, 'open')}
            >
              <ExternalLink size={13} />
              <span>系统打开</span>
            </button>
          )}

          {onOpenExternally && (
            <button
              type="button"
              className="obs-file-action-btn"
              title="在系统文件夹（访达 / 资源管理器）中定位此文件"
              onClick={() => void onOpenExternally(detail.path, 'reveal')}
            >
              <FolderOpen size={13} />
              <span>定位文件</span>
            </button>
          )}

          <a
            className="obs-file-action-btn"
            href={detail.downloadUrl}
            download={detail.name}
            title="下载原文件"
          >
            <Download size={13} />
            <span>下载</span>
          </a>

          {canAskJarvis && (
            <button
              type="button"
              className="obs-jarvis-btn"
              title="将该文件预览内容带入贾维斯对话"
              onClick={onAskInChat}
            >
              <Sparkles size={13} />
              <span>带入对话</span>
            </button>
          )}
        </div>
      </div>

      {/* Format-specific sub-toolbar */}
      {detail.fileKind === 'image' && !imageError && (
        <div className="obs-file-subbar" role="toolbar" aria-label="图片缩放与查看控制">
          <div className="obs-file-subbar-group">
            <button
              type="button"
              className="obs-fmt-btn"
              title="缩小"
              onClick={() => stepZoom(-1)}
            >
              <ZoomOut size={14} />
            </button>
            <span className="obs-file-zoom-label cz-mono-num">
              {imageZoom === 'fit' ? '适配' : `${Math.round(imageZoom * 100)}%`}
            </span>
            <button
              type="button"
              className="obs-fmt-btn"
              title="放大"
              onClick={() => stepZoom(1)}
            >
              <ZoomIn size={14} />
            </button>
            <button
              type="button"
              className={`obs-file-chip-btn${imageZoom === 'fit' ? ' is-active' : ''}`}
              onClick={() => setImageZoom('fit')}
            >
              适配窗口
            </button>
            <button
              type="button"
              className={`obs-file-chip-btn${imageZoom === 1 ? ' is-active' : ''}`}
              onClick={() => setImageZoom(1)}
            >
              1:1 原始
            </button>
          </div>

          <div className="obs-file-subbar-group">
            <button
              type="button"
              className="obs-fmt-btn"
              title="顺时针旋转 90°"
              onClick={() => setImageRotation((r) => (r + 90) % 360)}
            >
              <RotateCw size={14} />
            </button>
            <button
              type="button"
              className={`obs-fmt-btn${checkerboard ? ' is-active' : ''}`}
              title="切换透明棋盘格背景"
              onClick={() => setCheckerboard((v) => !v)}
            >
              <Grid2x2 size={14} />
            </button>
            {onPreviewImage && (
              <button
                type="button"
                className="obs-fmt-btn"
                title="全屏大图预览"
                onClick={() => onPreviewImage(imageSrc, detail.name)}
              >
                <Maximize2 size={14} />
              </button>
            )}
          </div>
        </div>
      )}

      {detail.fileKind === 'video' && !mediaError && (
        <div className="obs-file-subbar" role="toolbar" aria-label="视频播放控制">
          <div className="obs-file-subbar-group">
            <span className="obs-file-subbar-label">倍速</span>
            {PLAYBACK_RATES.map((rate) => (
              <button
                key={rate}
                type="button"
                className={`obs-file-chip-btn cz-mono-num${playbackRate === rate ? ' is-active' : ''}`}
                onClick={() => setPlaybackRate(rate)}
              >
                {rate}x
              </button>
            ))}
          </div>
          <div className="obs-file-subbar-group">
            <button
              type="button"
              className={`obs-file-chip-btn${videoLoop ? ' is-active' : ''}`}
              title="循环播放"
              onClick={() => setVideoLoop((v) => !v)}
            >
              <Repeat size={12.5} />
              <span>循环</span>
            </button>
            {typeof document !== 'undefined' && 'pictureInPictureEnabled' in document && (
              <button
                type="button"
                className="obs-file-chip-btn"
                title="画中画"
                onClick={() => void handleRequestPiP()}
              >
                <PictureInPicture2 size={12.5} />
                <span>画中画</span>
              </button>
            )}
          </div>
        </div>
      )}

      {detail.fileKind === 'document' &&
        (detail.extension === '.html' ||
          detail.extension === '.htm' ||
          detail.extension === '.csv' ||
          detail.extension === '.tsv' ||
          detail.extension === '.canvas') && (
          <div className="obs-file-subbar" role="toolbar" aria-label="文档预览模式切换">
            <div className="obs-mode-switch" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={docSubMode === 'preview'}
                className={docSubMode === 'preview' ? 'is-active' : ''}
                onClick={() => setDocSubMode('preview')}
              >
                {detail.extension === '.csv' || detail.extension === '.tsv' ? (
                  <Table2 size={13} />
                ) : (
                  <Eye size={13} />
                )}
                <span>
                  {detail.extension === '.csv' || detail.extension === '.tsv'
                    ? '表格视图'
                    : detail.extension === '.canvas'
                      ? '卡片概览'
                      : '沙箱预览'}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={docSubMode === 'source'}
                className={docSubMode === 'source' ? 'is-active' : ''}
                onClick={() => setDocSubMode('source')}
              >
                <Code2 size={13} />
                <span>源码</span>
              </button>
            </div>

            {detail.textContent !== undefined && (
              <button
                type="button"
                className="obs-file-chip-btn"
                onClick={handleCopyAllText}
              >
                {copiedText ? <Check size={12.5} /> : <Copy size={12.5} />}
                <span>{copiedText ? '已复制' : '复制文本'}</span>
              </button>
            )}
          </div>
        )}

      {detail.fileKind === 'text' && detail.textContent !== undefined && (
        <div className="obs-file-subbar" role="toolbar" aria-label="代码文本查看控制">
          <span className="obs-file-subbar-label">
            {detail.typeLabel} · {detail.textContent.split('\n').length} 行
          </span>
          <div className="obs-file-subbar-group">
            <button
              type="button"
              className={`obs-file-chip-btn${wordWrap ? ' is-active' : ''}`}
              onClick={() => setWordWrap((w) => !w)}
            >
              <WrapText size={12.5} />
              <span>自动换行</span>
            </button>
            <button
              type="button"
              className="obs-file-chip-btn"
              onClick={handleCopyAllText}
            >
              {copiedText ? <Check size={12.5} /> : <Copy size={12.5} />}
              <span>{copiedText ? '已复制' : '复制全文'}</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Preview Stage */}
      <div className={`obs-stage-body obs-file-stage is-kind-${detail.fileKind}`}>
        {/* 1. IMAGE VIEWER */}
        {detail.fileKind === 'image' && (
          <div className={`obs-file-image-stage${checkerboard ? ' is-checkerboard' : ''}`}>
            {imageError ? (
              <div className="obs-file-fallback-card">
                <AlertCircle size={32} />
                <h3>当前浏览器无法直接解码此图片</h3>
                <p>
                  {detail.name}（{detail.typeLabel}，{formatObsidianFileSize(detail.size)}）
                  可能采用了当前内核暂不支持的图片编码格式。你可以直接用系统预览打开或下载原文件。
                </p>
                <div className="obs-file-fallback-actions">
                  {onOpenExternally && detail.canOpenExternally && (
                    <button
                      type="button"
                      className="cz-btn is-primary"
                      onClick={() => void onOpenExternally(detail.path, 'open')}
                    >
                      <ExternalLink size={14} />
                      <span>用系统应用打开</span>
                    </button>
                  )}
                  <a className="cz-btn" href={detail.downloadUrl} download={detail.name}>
                    <Download size={14} />
                    <span>下载图片</span>
                  </a>
                </div>
              </div>
            ) : (
              <div className={`obs-file-image-canvas${imageZoom === 'fit' ? ' is-fit' : ' is-zoomed'}`}>
                <img
                  src={imageSrc}
                  alt={detail.name}
                  className="obs-file-image-el"
                  style={
                    imageZoom === 'fit'
                      ? {
                          transform: imageRotation ? `rotate(${imageRotation}deg)` : undefined
                        }
                      : {
                          width: imageMeta ? `${Math.round(imageMeta.width * imageZoom)}px` : undefined,
                          maxWidth: 'none',
                          maxHeight: 'none',
                          transform: imageRotation ? `rotate(${imageRotation}deg)` : undefined
                        }
                  }
                  onLoad={(e) => {
                    const img = e.currentTarget;
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setImageMeta({ width: img.naturalWidth, height: img.naturalHeight });
                    }
                  }}
                  onError={handleImageError}
                  onDoubleClick={() => setImageZoom((z) => (z === 'fit' ? 1 : 'fit'))}
                />
              </div>
            )}
          </div>
        )}

        {/* 2. VIDEO PLAYER */}
        {detail.fileKind === 'video' && (
          <div className="obs-file-video-stage">
            {mediaError ? (
              <div className="obs-file-fallback-card">
                <FileVideo size={36} />
                <h3>当前浏览器无法直接播放此视频编码</h3>
                <p>
                  {detail.name}（{detail.typeLabel}，{formatObsidianFileSize(detail.size)}）
                  可能使用了浏览器不支持的封装或编解码器（如 AVI / MKV / FLV / 特定音轨）。
                  你可以一键用本机默认播放器打开。
                </p>
                <div className="obs-file-fallback-actions">
                  {onOpenExternally && detail.canOpenExternally && (
                    <button
                      type="button"
                      className="cz-btn is-primary"
                      onClick={() => void onOpenExternally(detail.path, 'open')}
                    >
                      <ExternalLink size={14} />
                      <span>用系统播放器打开</span>
                    </button>
                  )}
                  <a className="cz-btn" href={detail.downloadUrl} download={detail.name}>
                    <Download size={14} />
                    <span>下载视频</span>
                  </a>
                </div>
              </div>
            ) : (
              <video
                ref={videoRef}
                className="obs-file-video-el"
                src={detail.assetUrl}
                controls
                playsInline
                preload="metadata"
                loop={videoLoop}
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  setMediaMeta({
                    width: v.videoWidth || undefined,
                    height: v.videoHeight || undefined,
                    duration: Number.isFinite(v.duration) ? v.duration : undefined
                  });
                }}
                onError={() => setMediaError(true)}
              />
            )}
          </div>
        )}

        {/* 3. AUDIO PLAYER */}
        {detail.fileKind === 'audio' && (
          <div className="obs-file-audio-stage">
            <div className="obs-file-audio-card">
              <div className="obs-file-audio-art">
                <FileAudio size={34} />
              </div>
              <h3>{detail.name}</h3>
              <p className="obs-file-audio-meta cz-mono-num">
                {detail.typeLabel} · {formatObsidianFileSize(detail.size)}
                {mediaMeta?.duration ? ` · ${formatMediaDuration(mediaMeta.duration)}` : ''}
              </p>

              {mediaError ? (
                <div className="obs-file-inline-error">
                  当前浏览器无法解码该音频格式，请点击上方「系统打开」或「下载」。
                </div>
              ) : (
                <>
                  <audio
                    ref={audioRef}
                    className="obs-file-audio-el"
                    src={detail.assetUrl}
                    controls
                    preload="metadata"
                    onLoadedMetadata={(e) => {
                      const a = e.currentTarget;
                      if (Number.isFinite(a.duration)) {
                        setMediaMeta({ duration: a.duration });
                      }
                    }}
                    onError={() => setMediaError(true)}
                  />
                  <div className="obs-file-audio-rates">
                    {PLAYBACK_RATES.map((rate) => (
                      <button
                        key={rate}
                        type="button"
                        className={`obs-file-chip-btn cz-mono-num${playbackRate === rate ? ' is-active' : ''}`}
                        onClick={() => setPlaybackRate(rate)}
                      >
                        {rate}x
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* 4. PDF INLINE VIEWER */}
        {detail.fileKind === 'pdf' && (
          <div className="obs-file-pdf-stage">
            <iframe
              className="obs-file-pdf-frame"
              src={detail.assetUrl}
              title={detail.name}
            />
          </div>
        )}

        {/* 5. RICH DOCUMENT VIEWERS (HTML / CSV / TSV / XLSX / DOCX / PPTX / CANVAS) */}
        {detail.fileKind === 'document' && (
          <div className="obs-file-doc-stage">
            {(detail.extension === '.html' || detail.extension === '.htm') && (
              docSubMode === 'preview' ? (
                <iframe
                  className="obs-file-html-frame"
                  sandbox=""
                  src={detail.assetUrl}
                  title={detail.name}
                />
              ) : (
                <div className="obs-file-code-scroll">
                  <pre className="obs-file-code-pre is-wrap">
                    <code
                      className="hljs"
                      dangerouslySetInnerHTML={{ __html: highlightedCodeHtml }}
                    />
                  </pre>
                </div>
              )
            )}

            {(detail.extension === '.csv' || detail.extension === '.tsv') && (
              docSubMode === 'preview' ? (
                renderSheetTable(0)
              ) : (
                <div className="obs-file-code-scroll">
                  <pre className="obs-file-code-pre is-wrap">
                    <code>{detail.textContent ?? ''}</code>
                  </pre>
                </div>
              )
            )}

            {detail.extension === '.xlsx' && (
              detail.sheets && detail.sheets.length > 0 ? (
                renderSheetTable(activeSheetIdx)
              ) : (
                <div className="obs-file-fallback-card">
                  <FileSpreadsheet size={34} />
                  <h3>未能提取 Excel 表格预览</h3>
                  <p>该表格可能已加密或超过 20MB 预览上限，请使用系统应用打开或下载查看。</p>
                </div>
              )
            )}

            {detail.extension === '.docx' && (
              <div className="obs-file-prose-scroll">
                <div className="obs-file-preview-notice">
                  <FileText size={14} />
                  <span>Word 文档快速正文预览（如需保留完整排版或编辑，请点击上方「系统打开」）</span>
                </div>
                {detail.textContent ? (
                  <article className="obs-file-docx-body">
                    {detail.textContent.split(/\n{2,}/).map((para, idx) => (
                      <p key={idx}>{para}</p>
                    ))}
                  </article>
                ) : (
                  <div className="obs-file-empty-note">该 Word 文档无可提取的纯文本内容。</div>
                )}
              </div>
            )}

            {detail.extension === '.pptx' && (
              <div className="obs-file-prose-scroll">
                <div className="obs-file-preview-notice">
                  <FileText size={14} />
                  <span>PowerPoint 幻灯片文本概览（共 {detail.slides?.length ?? 0} 页）</span>
                </div>
                {detail.slides && detail.slides.length > 0 ? (
                  <div className="obs-file-slides-grid">
                    {detail.slides.map((slide) => (
                      <section key={slide.index} className="obs-file-slide-card">
                        <header className="cz-mono-num">幻灯片 {slide.index}</header>
                        <pre>{slide.text}</pre>
                      </section>
                    ))}
                  </div>
                ) : (
                  <div className="obs-file-empty-note">未能从该演示文稿提取幻灯片内容。</div>
                )}
              </div>
            )}

            {detail.extension === '.canvas' && (
              docSubMode === 'preview' ? (
                <div className="obs-file-prose-scroll">
                  <div className="obs-file-preview-notice">
                    <LayoutGrid size={14} />
                    <span>
                      Obsidian Canvas 白板 · {detail.canvasNodes?.length ?? 0} 个节点 ·{' '}
                      {detail.canvasEdgeCount ?? 0} 条连线
                    </span>
                  </div>
                  {detail.canvasNodes && detail.canvasNodes.length > 0 ? (
                    <div className="obs-file-canvas-grid">
                      {detail.canvasNodes.map((node) => (
                        <div key={node.id} className={`obs-file-canvas-card is-${node.type}`}>
                          <span className="obs-file-canvas-type">{node.type}</span>
                          {node.type === 'file' && onNavigateVaultFile ? (
                            <button
                              type="button"
                              className="obs-wikilink"
                              onClick={() => onNavigateVaultFile(node.label)}
                            >
                              {node.label}
                            </button>
                          ) : (
                            <p>{node.label}</p>
                          )}
                          {node.sublabel && <small>{node.sublabel}</small>}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="obs-file-empty-note">该 Canvas 白板暂无节点。</div>
                  )}
                </div>
              ) : (
                <div className="obs-file-code-scroll">
                  <pre className="obs-file-code-pre is-wrap">
                    <code
                      className="hljs"
                      dangerouslySetInnerHTML={{ __html: highlightedCodeHtml }}
                    />
                  </pre>
                </div>
              )
            )}
          </div>
        )}

        {/* 6. TEXT / CODE VIEWER */}
        {detail.fileKind === 'text' && (
          <div className="obs-file-code-scroll">
            {detail.textTruncated && (
              <div className="obs-file-truncation-banner">
                文件超过 1MB，当前仅显示前 1MB 内容；可点击「系统打开」或「下载」查看完整文件。
              </div>
            )}
            <pre className={`obs-file-code-pre${wordWrap ? ' is-wrap' : ''}`}>
              <code
                className={`hljs language-${detail.highlightLang || 'plaintext'}`}
                dangerouslySetInnerHTML={{ __html: highlightedCodeHtml }}
              />
            </pre>
          </div>
        )}

        {/* 7. GENERIC BINARY / OTHER FILE FALLBACK */}
        {detail.fileKind === 'binary' && (
          <div className="obs-file-fallback-wrap">
            <div className="obs-file-fallback-card">
              <div className="obs-file-fallback-icon">{renderHeroIcon()}</div>
              <h3>{detail.name}</h3>
              <p>
                {detail.typeLabel} · {formatObsidianFileSize(detail.size)}
              </p>
              <dl className="obs-file-meta-list">
                <div>
                  <dt>仓库路径</dt>
                  <dd className="cz-mono-num">{detail.path}</dd>
                </div>
                <div>
                  <dt>修改时间</dt>
                  <dd className="cz-mono-num">{formatModifiedTime(detail.mtimeMs)}</dd>
                </div>
                <div>
                  <dt>MIME 类型</dt>
                  <dd className="cz-mono-num">{detail.mimeType}</dd>
                </div>
              </dl>
              <div className="obs-file-fallback-actions">
                {onOpenExternally && detail.canOpenExternally && (
                  <button
                    type="button"
                    className="cz-btn is-primary"
                    onClick={() => void onOpenExternally(detail.path, 'open')}
                  >
                    <ExternalLink size={14} />
                    <span>用系统默认应用打开</span>
                  </button>
                )}
                {onOpenExternally && (
                  <button
                    type="button"
                    className="cz-btn"
                    onClick={() => void onOpenExternally(detail.path, 'reveal')}
                  >
                    <FolderOpen size={14} />
                    <span>在文件夹中显示</span>
                  </button>
                )}
                <a className="cz-btn" href={detail.downloadUrl} download={detail.name}>
                  <Download size={14} />
                  <span>下载原文件</span>
                </a>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Status Bar */}
      <footer className="obs-statusbar">
        <div className="obs-status-left">
          <span>{detail.typeLabel}</span>
          <span className="obs-status-sep">·</span>
          <span className="cz-mono-num">{formatObsidianFileSize(detail.size)}</span>
          {imageMeta && (
            <>
              <span className="obs-status-sep">·</span>
              <span className="cz-mono-num">
                {imageMeta.width} × {imageMeta.height}
              </span>
            </>
          )}
          {mediaMeta?.width && mediaMeta?.height && (
            <>
              <span className="obs-status-sep">·</span>
              <span className="cz-mono-num">
                {mediaMeta.width} × {mediaMeta.height}
              </span>
            </>
          )}
          {mediaMeta?.duration ? (
            <>
              <span className="obs-status-sep">·</span>
              <span className="cz-mono-num">{formatMediaDuration(mediaMeta.duration)}</span>
            </>
          ) : null}
          <span className="obs-status-sep">·</span>
          <button
            type="button"
            className="obs-status-link"
            onClick={onOpenBacklinks}
          >
            {detail.backlinks.length} 篇笔记引用
          </button>
        </div>
        <div className="obs-status-right">
          <span className="obs-shortcut-hint cz-mono-num">
            {formatModifiedTime(detail.mtimeMs)}
          </span>
        </div>
      </footer>
    </>
  );
};
