import { Check, Copy, FileText, Layers, Sparkles } from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { copyTextToClipboard, fetchKbDoc } from '../hooks/useV2Api.js';
import type { AttachedKbSnippet, KbDocumentDetail } from '../types/v2.js';
import {
  formatRelativeTime,
  getConnectorLabel,
  isSafeHttpUrl
} from '../utils/safeHighlight.js';
import {
  AgentDialogueView,
  KbMarkdownView,
  cleanDocTitle,
  cleanSnippetForPreview,
  parseAgentDialogueTurns
} from './KbMarkdownView.js';
import { SheetHandle } from './SheetHandle.js';
import { SourceIcon } from './SourceIcon.js';

export interface KbDocReaderDrawerProps {
  docId: string | null;
  onClose: () => void;
  onAskInChat?: (snippet: AttachedKbSnippet) => void;
}

type ReaderViewMode = 'rendered' | 'chunks' | 'raw';

export const KbDocReaderDrawer: React.FC<KbDocReaderDrawerProps> = ({
  docId,
  onClose,
  onAskInChat
}) => {
  const [detail, setDetail] = useState<KbDocumentDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ReaderViewMode>('rendered');
  const [copiedRaw, setCopiedRaw] = useState(false);

  useEffect(() => {
    if (!docId) {
      setDetail(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setViewMode('rendered');
    setCopiedRaw(false);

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

  const doc = detail?.document;
  const isAgentLog = doc?.connectorId === 'agent-logs';

  const parsedDialogue = useMemo(() => {
    if (!detail || !isAgentLog) return null;
    return parseAgentDialogueTurns(detail.content);
  }, [detail, isAgentLog]);

  if (!docId) return null;

  const connMeta = doc ? getConnectorLabel(doc.connectorId) : null;
  const displayTitle = doc ? cleanDocTitle(doc.title) : '正在加载原文...';

  const handleAttachDoc = () => {
    if (!detail || !onAskInChat) return;
    const rawExcerpt = detail.content || detail.chunks[0]?.rawText || '';
    const cleanedExcerpt = isAgentLog
      ? cleanSnippetForPreview(rawExcerpt, false).slice(0, 1200)
      : rawExcerpt.slice(0, 1200);
    onAskInChat({
      docId: detail.document.id,
      title: displayTitle,
      snippet: cleanedExcerpt,
      sourceLabel: `${connMeta?.label ?? detail.document.connectorId} · ${detail.document.sourceType}`,
      connectorId: detail.document.connectorId,
      occurredAt: detail.document.occurredAt,
      sourceUrl: detail.document.sourceUrl
    });
  };

  const handleCopyRaw = async () => {
    if (!detail) return;
    const ok = await copyTextToClipboard(detail.content);
    if (ok) {
      setCopiedRaw(true);
      window.setTimeout(() => setCopiedRaw(false), 1800);
    }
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
            <h2 className="cz-cabin-title">{displayTitle}</h2>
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

              <div className="cz-kb-reader-toolbar">
                <div className="cz-mode-segmented" role="tablist" aria-label="文档查看方式">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'rendered'}
                    className={`cz-mode-btn${viewMode === 'rendered' ? ' is-active' : ''}`}
                    onClick={() => setViewMode('rendered')}
                  >
                    <Sparkles size={13} aria-hidden="true" />
                    <span>美观排版</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'chunks'}
                    className={`cz-mode-btn${viewMode === 'chunks' ? ' is-active' : ''}`}
                    onClick={() => setViewMode('chunks')}
                  >
                    <Layers size={13} aria-hidden="true" />
                    <span>
                      语义分块 ({detail.chunks.length}/{detail.totalChunks})
                    </span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewMode === 'raw'}
                    className={`cz-mode-btn${viewMode === 'raw' ? ' is-active' : ''}`}
                    onClick={() => setViewMode('raw')}
                  >
                    <FileText size={13} aria-hidden="true" />
                    <span>原始文本</span>
                  </button>
                </div>

                {viewMode === 'raw' && (
                  <button
                    type="button"
                    className="cz-btn cz-btn-compact"
                    onClick={() => void handleCopyRaw()}
                  >
                    {copiedRaw ? (
                      <>
                        <Check size={13} aria-hidden="true" />
                        <span>已复制原文</span>
                      </>
                    ) : (
                      <>
                        <Copy size={13} aria-hidden="true" />
                        <span>复制原文</span>
                      </>
                    )}
                  </button>
                )}
              </div>

              {viewMode === 'rendered' ? (
                parsedDialogue ? (
                  <AgentDialogueView dialogue={parsedDialogue} />
                ) : (
                  <KbMarkdownView content={detail.content} stripNoise={isAgentLog} />
                )
              ) : viewMode === 'chunks' ? (
                <div className="cz-kb-chunks-list">
                  {detail.chunks.map((chunk) => (
                    <section key={chunk.id} className="cz-kb-chunk-card">
                      <div className="cz-kb-chunk-head">
                        <span className="cz-mono-num">Chunk #{chunk.chunkIndex + 1}</span>
                        {chunk.heading && <strong>{cleanDocTitle(chunk.heading)}</strong>}
                        <span className="cz-muted-text cz-mono-num">
                          {chunk.charCount} 字
                        </span>
                      </div>
                      <div className="cz-kb-chunk-body">
                        <KbMarkdownView
                          content={chunk.rawText}
                          compact
                          stripNoise={isAgentLog}
                        />
                      </div>
                    </section>
                  ))}
                </div>
              ) : (
                <pre className="cz-kb-raw-pre">
                  <code>{detail.content}</code>
                </pre>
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
