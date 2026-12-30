import {
  Check,
  Copy,
  ExternalLink,
  FileText,
  Layers,
  MoreHorizontal,
  Sparkles,
  X
} from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  const [menuOpen, setMenuOpen] = useState(false);
  const [copiedRaw, setCopiedRaw] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!docId) {
      setDetail(null);
      setError(null);
      setMenuOpen(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setViewMode('rendered');
    setMenuOpen(false);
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
        if (menuOpen) {
          setMenuOpen(false);
        } else {
          onClose();
        }
      }
    };
    const handlePointerDown = (e: PointerEvent) => {
      if (menuOpen && !menuWrapRef.current?.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [docId, menuOpen, onClose]);

  const doc = detail?.document;
  const isAgentLog = doc?.connectorId === 'agent-logs';

  const parsedDialogue = useMemo(() => {
    if (!detail || !isAgentLog) return null;
    return parseAgentDialogueTurns(detail.content);
  }, [detail, isAgentLog]);

  if (!docId) return null;

  const connMeta = doc ? getConnectorLabel(doc.connectorId) : null;
  const displayTitle = doc ? cleanDocTitle(doc.title) : '正在加载原文...';
  const showAuthor = Boolean(doc?.author && doc.author.trim() && doc.author.trim() !== connMeta?.label);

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

  const selectViewMode = (mode: ReaderViewMode) => {
    setViewMode(mode);
    setMenuOpen(false);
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
        <div className="cz-panel-header cz-kb-reader-header">
          <div className="cz-cabin-header-main">
            <h2 className="cz-cabin-title">{displayTitle}</h2>
            {doc && (
              <div className="cz-kb-doc-meta-line">
                {connMeta && (
                  <span className="cz-kb-meta-source">
                    <SourceIcon id={doc.connectorId} small />
                    <span>{connMeta.label}</span>
                  </span>
                )}
                {showAuthor && (
                  <>
                    <span className="cz-kb-meta-dot" aria-hidden="true">·</span>
                    <span>{doc.author}</span>
                  </>
                )}
                <span className="cz-kb-meta-dot" aria-hidden="true">·</span>
                <span>{formatRelativeTime(doc.occurredAt)}</span>
                {isSafeHttpUrl(doc.sourceUrl) && (
                  <>
                    <span className="cz-kb-meta-dot" aria-hidden="true">·</span>
                    <a
                      href={doc.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="cz-kb-meta-link"
                    >
                      <span>原文链接</span>
                      <ExternalLink size={12} aria-hidden="true" />
                    </a>
                  </>
                )}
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
                带入对话
              </button>
            )}

            {detail && doc && (
              <div ref={menuWrapRef} className="cz-kb-popover-wrap">
                <button
                  type="button"
                  className={`cz-kb-icon-btn${menuOpen ? ' is-open' : ''}`}
                  aria-label="更多选项与文档信息"
                  aria-expanded={menuOpen}
                  aria-haspopup="menu"
                  title="更多选项与文档信息"
                  onClick={() => setMenuOpen((prev) => !prev)}
                >
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>

                {menuOpen && (
                  <div className="cz-kb-popover-panel" role="menu" aria-label="文档更多选项">
                    <div className="cz-kb-popover-actions">
                      <button
                        type="button"
                        role="menuitem"
                        className="cz-kb-popover-item"
                        onClick={() => void handleCopyRaw()}
                      >
                        {copiedRaw ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                        <span>{copiedRaw ? '已复制全文' : '复制全文'}</span>
                      </button>

                      {viewMode !== 'rendered' && (
                        <button
                          type="button"
                          role="menuitem"
                          className="cz-kb-popover-item"
                          onClick={() => selectViewMode('rendered')}
                        >
                          <Sparkles size={14} aria-hidden="true" />
                          <span>返回排版阅读</span>
                        </button>
                      )}

                      {viewMode !== 'raw' && (
                        <button
                          type="button"
                          role="menuitem"
                          className="cz-kb-popover-item"
                          onClick={() => selectViewMode('raw')}
                        >
                          <FileText size={14} aria-hidden="true" />
                          <span>查看原始文本</span>
                        </button>
                      )}

                      {viewMode !== 'chunks' && detail.chunks.length > 0 && (
                        <button
                          type="button"
                          role="menuitem"
                          className="cz-kb-popover-item"
                          onClick={() => selectViewMode('chunks')}
                        >
                          <Layers size={14} aria-hidden="true" />
                          <span>
                            查看检索分块 ({detail.chunks.length}/{detail.totalChunks})
                          </span>
                        </button>
                      )}
                    </div>

                    <div className="cz-kb-popover-divider" />

                    <dl className="cz-kb-popover-meta" aria-label="文档技术详情">
                      {doc.tags.length > 0 && (
                        <div className="cz-kb-popover-meta-row">
                          <dt>标签</dt>
                          <dd>{doc.tags.map((tag) => `#${tag}`).join('  ')}</dd>
                        </div>
                      )}
                      {doc.participants.length > 0 && (
                        <div className="cz-kb-popover-meta-row">
                          <dt>参与人</dt>
                          <dd>{doc.participants.slice(0, 5).join('、')}</dd>
                        </div>
                      )}
                      <div className="cz-kb-popover-meta-row">
                        <dt>类型</dt>
                        <dd className="cz-mono-num">{doc.sourceType}</dd>
                      </div>
                      <div className="cz-kb-popover-meta-row">
                        <dt>切片</dt>
                        <dd className="cz-mono-num">{detail.totalChunks} 段</dd>
                      </div>
                      <div className="cz-kb-popover-meta-row">
                        <dt>文档 ID</dt>
                        <dd className="cz-mono-num">{docId}</dd>
                      </div>
                      <div className="cz-kb-popover-meta-row">
                        <dt>本地路径</dt>
                        <dd className="cz-mono-num">{doc.canonicalPath}</dd>
                      </div>
                    </dl>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              className="cz-kb-icon-btn"
              aria-label="关闭"
              title="关闭"
              onClick={onClose}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="cz-panel-body cz-kb-reader-body">
          {loading && <div className="cz-muted-text">正在读取文档...</div>}

          {error && (
            <div className="cz-card-error" role="alert">
              {error}
            </div>
          )}

          {detail && doc && (
            <>
              {viewMode !== 'rendered' && (
                <div className="cz-kb-reader-mode-bar" role="status">
                  <span className="cz-muted-text">
                    {viewMode === 'raw'
                      ? '当前视图：原始文本'
                      : `当前视图：检索分块 (${detail.chunks.length}/${detail.totalChunks})`}
                  </span>
                  <div className="cz-kb-reader-mode-bar-actions">
                    {viewMode === 'raw' && (
                      <button
                        type="button"
                        className="cz-kb-text-btn"
                        onClick={() => void handleCopyRaw()}
                      >
                        {copiedRaw ? '已复制原文' : '复制原文'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="cz-kb-text-btn"
                      onClick={() => setViewMode('rendered')}
                    >
                      返回阅读
                    </button>
                  </div>
                </div>
              )}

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
                        <span className="cz-mono-num">#{chunk.chunkIndex + 1}</span>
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
            </>
          )}
        </div>
      </aside>
    </div>
  );
};
