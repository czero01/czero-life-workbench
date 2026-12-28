import { SheetHandle } from './SheetHandle.js';
import { SourceIcon } from './SourceIcon.js';
import React, { useEffect, useState } from 'react';
import { fetchKbDoc } from '../hooks/useV2Api.js';
import type { AttachedKbSnippet, KbDocumentDetail } from '../types/v2.js';
import {
  formatRelativeTime,
  getConnectorLabel,
  isSafeHttpUrl
} from '../utils/safeHighlight.js';

export interface KbDocReaderDrawerProps {
  docId: string | null;
  onClose: () => void;
  onAskInChat?: (snippet: AttachedKbSnippet) => void;
}

/**
 * Safely renders plain Markdown text blocks without dangerouslySetInnerHTML.
 */
function renderSafeDocumentBlocks(content: string): React.ReactNode[] {
  const lines = content.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let inCodeBlock = false;
  let codeLines: string[] = [];
  let keyIdx = 0;

  const flushCode = () => {
    if (codeLines.length > 0) {
      blocks.push(
        <pre key={`code-${keyIdx++}`} className="cz-kb-code-block">
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      codeLines = [];
    }
  };

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      if (inCodeBlock) {
        flushCode();
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
      }
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(line);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('### ')) {
      blocks.push(
        <h4 key={`h4-${keyIdx++}`} className="cz-kb-doc-h4">
          {trimmed.slice(4)}
        </h4>
      );
    } else if (trimmed.startsWith('## ')) {
      blocks.push(
        <h3 key={`h3-${keyIdx++}`} className="cz-kb-doc-h3">
          {trimmed.slice(3)}
        </h3>
      );
    } else if (trimmed.startsWith('# ')) {
      blocks.push(
        <h2 key={`h2-${keyIdx++}`} className="cz-kb-doc-h2">
          {trimmed.slice(2)}
        </h2>
      );
    } else if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      blocks.push(
        <p key={`li-${keyIdx++}`} className="cz-kb-doc-bullet">
          • {trimmed.slice(2)}
        </p>
      );
    } else {
      blocks.push(
        <p key={`p-${keyIdx++}`} className="cz-kb-doc-p">
          {line}
        </p>
      );
    }
  }

  flushCode();
  return blocks;
}

export const KbDocReaderDrawer: React.FC<KbDocReaderDrawerProps> = ({
  docId,
  onClose,
  onAskInChat
}) => {
  const [detail, setDetail] = useState<KbDocumentDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'content' | 'chunks'>('content');

  useEffect(() => {
    if (!docId) {
      setDetail(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setViewMode('content');

    fetchKbDoc(docId)
      .then((data) => {
        if (!cancelled) setDetail(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [docId]);

  useEffect(() => {
    if (!docId) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [docId, onClose]);

  if (!docId) return null;

  const doc = detail?.document;
  const connMeta = doc ? getConnectorLabel(doc.connectorId) : null;

  const handleAttachDoc = () => {
    if (!detail || !onAskInChat) return;
    const excerpt = (detail.content || detail.chunks[0]?.rawText || '').slice(0, 1200);
    onAskInChat({
      docId: detail.document.id,
      title: detail.document.title,
      snippet: excerpt,
      sourceLabel: `${connMeta?.label ?? detail.document.connectorId} · ${detail.document.sourceType}`,
      connectorId: detail.document.connectorId,
      occurredAt: detail.document.occurredAt,
      sourceUrl: detail.document.sourceUrl
    });
  };

  return (
    <div
      className="cz-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="知识库原文溯源阅读器"
      onClick={onClose}
    >
      <aside className="cz-drawer cz-kb-reader-drawer" onClick={(e) => e.stopPropagation()}>
        <SheetHandle onClose={onClose} />
        <div className="cz-panel-header">
          <div className="cz-cabin-header-main">
            <div className="cz-cabin-eyebrow">
              {connMeta && (
                <span className="cz-badge">
                  {doc && <SourceIcon id={doc.connectorId} small />} {connMeta.label}
                </span>
              )}
              {doc && <span className="cz-badge cz-mono-num">{doc.sourceType}</span>}
              <span className="cz-muted-text cz-mono-num">{docId}</span>
            </div>
            <h2 className="cz-cabin-title">{doc?.title ?? '正在加载原文...'}</h2>
            {doc && (
              <div className="cz-kb-doc-meta-line">
                {doc.author && <span>作者：{doc.author}</span>}
                <span>时间：{formatRelativeTime(doc.occurredAt)}</span>
                <span>切片：{detail?.totalChunks ?? 0} 段</span>
              </div>
            )}
          </div>

          <div className="cz-kb-reader-head-btns">
            {detail && onAskInChat && (
              <button
                type="button"
                className="cz-btn is-primary cz-btn-compact"
                onClick={handleAttachDoc}
              >
                ✦ 带入对话深问
              </button>
            )}
            <button type="button" className="cz-btn cz-btn-compact" onClick={onClose}>
              关闭
            </button>
          </div>
        </div>

        <div className="cz-panel-body">
          {loading && <div className="cz-muted-text">正在读取规范化本地文档...</div>}

          {error && (
            <div className="cz-card-error" role="alert">
              {error}
            </div>
          )}

          {detail && doc && (
            <>
              {(doc.tags.length > 0 ||
                doc.participants.length > 0 ||
                isSafeHttpUrl(doc.sourceUrl)) && (
                <div className="cz-kb-doc-chips-bar">
                  {doc.participants.length > 0 && (
                    <span className="cz-badge">
                      参与人：{doc.participants.slice(0, 5).join('、')}
                    </span>
                  )}
                  {doc.tags.map((tag) => (
                    <span key={tag} className="cz-badge">
                      #{tag}
                    </span>
                  ))}
                  {isSafeHttpUrl(doc.sourceUrl) && (
                    <a
                      href={doc.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="cz-badge cz-kb-source-link"
                    >
                      查看原始来源 ↗
                    </a>
                  )}
                </div>
              )}

              <div className="cz-mode-segmented" role="tablist" aria-label="文档查看方式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'content'}
                  className={`cz-mode-btn${viewMode === 'content' ? ' is-active' : ''}`}
                  onClick={() => setViewMode('content')}
                >
                  完整原文
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewMode === 'chunks'}
                  className={`cz-mode-btn${viewMode === 'chunks' ? ' is-active' : ''}`}
                  onClick={() => setViewMode('chunks')}
                >
                  语义分块 ({detail.chunks.length}/{detail.totalChunks})
                </button>
              </div>

              {viewMode === 'content' ? (
                <article className="cz-kb-doc-article">
                  {renderSafeDocumentBlocks(detail.content)}
                </article>
              ) : (
                <div className="cz-kb-chunks-list">
                  {detail.chunks.map((chunk) => (
                    <section key={chunk.id} className="cz-kb-chunk-card">
                      <div className="cz-kb-chunk-head">
                        <span className="cz-mono-num">Chunk #{chunk.chunkIndex + 1}</span>
                        {chunk.heading && <strong>{chunk.heading}</strong>}
                        <span className="cz-muted-text cz-mono-num">
                          {chunk.charCount} 字
                        </span>
                      </div>
                      <p className="cz-kb-chunk-body">{chunk.rawText}</p>
                    </section>
                  ))}
                </div>
              )}

              <div className="cz-kb-doc-path-footer cz-mono-num">
                本地规范路径：{doc.canonicalPath}
              </div>
            </>
          )}
        </div>
      </aside>
    </div>
  );
};
