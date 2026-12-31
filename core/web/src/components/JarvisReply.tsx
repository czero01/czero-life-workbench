import {
  Activity,
  Asterisk,
  BookOpen,
  Check,
  ChevronRight,
  TriangleAlert,
  Wrench
} from 'lucide-react';
import { marked, type MarkedToken, type Token, type Tokens } from 'marked';
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage, ChatToolTrace, CitationRef } from '../types/v2.js';
import { KbRetrievalInfo } from './KbRetrievalInfo.js';
import { CodeBlockView, isSafeMarkdownHref } from './KbMarkdownView.js';

interface ReplyProps {
  content: string;
  adapter?: string;
  traces?: ChatToolTrace[];
  citations?: CitationRef[];
  statusText?: string;
  status?: ChatMessage['status'];
  onOpenKbDoc: (docId: string) => void;
}

// Some local CLIs prefix their reply with a reasoning block, including across deltas.
// Only consume leading blocks so examples inside the answer stay intact.
export function splitReply(content: string) {
  const thoughts: string[] = [];
  let body = content;
  let thinking = false;
  while (true) {
    const match = /^\s*<(think|thinking)>([\s\S]*?)(<\/\1>|$)\s*/i.exec(body);
    if (!match) break;
    thoughts.push(match[2].trim());
    thinking = !match[3];
    body = body.slice(match[0].length);
  }
  return { body, thoughts: thoughts.join('\n\n'), thinking };
}

// Walk Markdown tokens into React nodes. Never insert model HTML or load remote images.
// Order references by their first appearance, then append sources returned only by tools.
function renderAnswer(body: string, citations: CitationRef[], onOpen?: ReplyProps['onOpenKbDoc']) {
  const metadata = new Map(citations.map((item) => [item.docId, item]));
  const sources = new Map<string, number>();

  function reference(docId: string, key: number) {
    if (!onOpen) return `[doc:${docId}]`;
    if (!sources.has(docId)) sources.set(docId, sources.size + 1);
    const number = sources.get(docId);
    const title = metadata.get(docId)?.title || docId;
    return (
      <button
        key={key}
        type="button"
        className="j-footnote"
        title={title}
        aria-label={`查看引用 ${number}，${title}`}
        onClick={() => onOpen(docId)}
      >
        {number}
      </button>
    );
  }

  // CommonMark leaves bold text next to Chinese punctuation literal, e.g. **提醒：**今天.
  // Handle only leftover text tokens so code, escapes and standard emphasis remain intact.
  function textWithSources(text: string): React.ReactNode {
    const parts: React.ReactNode[] = [];
    let start = 0;
    const inline = /\[doc:([\w.:-]+)\]|\*\*([^*\n]+)\*\*/g;
    for (const match of text.matchAll(inline)) {
      if (match[2] && !/[\u3000-\u303F\uFF01-\uFF60]/.test(match[2])) continue;
      parts.push(text.slice(start, match.index));
      parts.push(
        match[1] ? (
          reference(match[1], match.index)
        ) : (
          <strong key={match.index}>{textWithSources(match[2])}</strong>
        )
      );
      start = match.index + match[0].length;
    }
    parts.push(text.slice(start));
    return parts;
  }

  function nodes(tokens: Token[], inLink = false): React.ReactNode {
    return tokens.map((raw, key) => {
      const token = raw as MarkedToken;
      const children = (items: Token[]) => nodes(items, inLink);
      switch (token.type) {
        case 'space':
        case 'def':
          return null;
        case 'text':
          if (token.tokens) return children(token.tokens);
          return inLink ? token.text : textWithSources(token.text);
        case 'html':
        case 'escape':
          return token.text;
        case 'br':
          return <br key={key} />;
        case 'hr':
          return <hr key={key} />;
        case 'heading':
          return React.createElement(`h${token.depth}`, { key }, children(token.tokens));
        case 'paragraph':
          return <p key={key}>{children(token.tokens)}</p>;
        case 'blockquote':
        case 'strong':
        case 'em':
        case 'del':
          return React.createElement(token.type, { key }, children(token.tokens));
        case 'codespan': {
          const cite = onOpen && !inLink && /^\[doc:([\w.:-]+)\]$/.exec(token.text);
          return cite ? reference(cite[1], key) : <code key={key}>{token.text}</code>;
        }
        case 'code':
          return (
            <CodeBlockView
              key={key}
              language={token.lang?.split(/\s/)[0] || ''}
              code={token.text}
            />
          );
        case 'image':
        case 'link': {
          const label = nodes(token.tokens, true);
          if (inLink || !isSafeMarkdownHref(token.href)) return label;
          return (
            <a
              key={key}
              href={token.href}
              title={token.title ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
            >
              {token.text ? label : token.href}
            </a>
          );
        }
        case 'list': {
          const List = token.ordered ? 'ol' : 'ul';
          return (
            <List key={key} start={token.start === '' ? undefined : token.start}>
              {children(token.items)}
            </List>
          );
        }
        case 'list_item':
          return (
            <li key={key} className={token.task ? 'j-task' : undefined}>
              {children(token.tokens)}
            </li>
          );
        case 'checkbox':
          return <input key={key} type="checkbox" disabled checked={token.checked} />;
        case 'table': {
          const cell = (item: Tokens.TableCell, index: number) => {
            const Tag = item.header ? 'th' : 'td';
            return (
              <Tag key={index} style={{ textAlign: item.align ?? 'left' }}>
                {children(item.tokens)}
              </Tag>
            );
          };
          return (
            <div key={key} className="j-table-wrap">
              <table>
                <thead>
                  <tr>{token.header.map(cell)}</tr>
                </thead>
                <tbody>
                  {token.rows.map((row, i) => (
                    <tr key={i}>{row.map(cell)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
      }
    });
  }

  const answer = nodes(marked.lexer(body, { gfm: true, breaks: true }));
  for (const id of metadata.keys()) {
    if (!sources.has(id)) sources.set(id, sources.size + 1);
  }
  return {
    answer,
    sources: Array.from(sources.keys(), (docId) => metadata.get(docId) ?? { docId })
  };
}

export function JarvisMarkdownPreview({ content }: { content: string }) {
  const { answer } = useMemo(() => renderAnswer(content, []), [content]);
  return <div className="j-markdown">{answer}</div>;
}

function ToolStep({ trace, streaming }: { trace: ChatToolTrace; streaming: boolean }) {
  const [open, setOpen] = useState(false);
  const { toolName, server, isError, input, output, summary } = trace;
  const hasPayload = input !== undefined || output !== undefined;
  const running = streaming && !summary && output === undefined && !isError;
  const Icon = isError ? TriangleAlert : summary || output !== undefined ? Check : Wrench;
  const row = (
    <>
      <Icon size={13} aria-hidden="true" />
      <code>{toolName}</code>
      {server && <span className="j-tool-server">@{server}</span>}
      <span className="j-tool-result">
        {summary || (isError ? '调用失败' : running ? '调用中' : '已结束')}
      </span>
      {hasPayload && <ChevronRight size={13} aria-hidden="true" />}
    </>
  );
  // Persisted history contains summaries only. Don't offer an empty disclosure.
  return (
    <div className="j-tool-step" data-error={isError}>
      {hasPayload ? (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {row}
        </button>
      ) : (
        <div>{row}</div>
      )}
      {open && (
        <div className="j-tool-payload">
          {input !== undefined && (
            <>
              <b>入参</b>
              <pre>{JSON.stringify(input, null, 2)}</pre>
            </>
          )}
          {output !== undefined && (
            <>
              <b>返回</b>
              <pre>
                {(typeof output === 'string' ? output : JSON.stringify(output, null, 2)).slice(
                  0,
                  800
                )}
              </pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

const NO_CITATIONS: CitationRef[] = [];

export const JarvisReply = React.memo(function JarvisReply({
  content,
  adapter,
  traces = [],
  citations = NO_CITATIONS,
  statusText,
  status,
  onOpenKbDoc
}: ReplyProps) {
  const [processOpen, setProcessOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const processList = useRef<HTMLDivElement>(null);
  const sourceList = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (processOpen) processList.current?.scrollIntoView?.({ block: 'nearest' });
  }, [processOpen]);
  useLayoutEffect(() => {
    if (sourcesOpen) sourceList.current?.scrollIntoView?.({ block: 'nearest' });
  }, [sourcesOpen]);
  const { body, thoughts, thinking } = useMemo(() => splitReply(content), [content]);
  const { answer, sources } = useMemo(
    () => renderAnswer(body, citations, onOpenKbDoc),
    [body, citations, onOpenKbDoc]
  );
  const streaming = statusText !== undefined;
  const searches = traces.filter((t) => !t.isError && (t.summary || t.output !== undefined || t.retrieval) &&
    /(?:^|[.:/_-])kb_search$/.test(t.toolName));
  const retrievals = new Map(searches.map((t) => [JSON.stringify(t.retrieval), t.retrieval]));
  const failures = traces.filter((trace) => trace.isError).length;
  const running =
    streaming && traces.some((t) => !t.summary && t.output === undefined && !t.isError);
  const calls = traces.length ? `${traces.length} 次工具调用` : '';
  let activity = thoughts ? '思考过程' : '';
  if (streaming) {
    if (running) activity = '正在执行';
    else if (thinking || !body) activity = '正在思考';
    else if (calls || thoughts) activity = '正在回答';
  }

  return (
    <>
      <div className="j-reply-head">
        <strong>
          <Asterisk size={19} aria-hidden="true" />
          贾维斯
        </strong>
        {adapter && <span className="j-reply-engine">{adapter}</span>}
        {(activity || calls) && (
          <button
            type="button"
            className="j-disclosure j-activity"
            aria-expanded={processOpen}
            onClick={() => setProcessOpen(!processOpen)}
          >
            <Activity size={14} aria-hidden="true" />
            <span>{[activity, calls].filter(Boolean).join(' · ')}</span>
            {failures > 0 && <span className="j-failures">{failures} 次失败</span>}
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      {processOpen && (activity || calls) && (
        <div className="j-detail-list" ref={processList} aria-label="思考与工具调用">
          {thoughts && <div className="j-thoughts">{thoughts}</div>}
          {traces.map((trace, index) => (
            <ToolStep key={trace.callId ?? index} trace={trace} streaming={streaming} />
          ))}
          {streaming && !running && !body && !thoughts && <span>{statusText}</span>}
        </div>
      )}
      {Array.from(retrievals, ([key, retrieval]) => retrieval
        ? <KbRetrievalInfo key={key} label="本地知识库" retrieval={retrieval} />
        : <div key="unknown" className="cz-kb-retrieval-info">本地知识库 · 工具未返回检索方式</div>
      )}
      {body && <div className="j-markdown">{answer}</div>}
      {!body && !streaming && (
        <span className="j-reply-empty">
          {status === 'aborted' ? '已停止生成' : status === 'error' ? '生成失败' : '本轮未返回正文'}
        </span>
      )}
      {sources.length > 0 && (
        <div className="j-sources">
          <button
            type="button"
            className="j-disclosure"
            aria-expanded={sourcesOpen}
            onClick={() => setSourcesOpen(!sourcesOpen)}
          >
            <BookOpen size={14} aria-hidden="true" />
            {sources.length} 条引用
            <ChevronRight size={14} aria-hidden="true" />
          </button>
          {sourcesOpen && (
            <div
              className="j-detail-list j-source-list"
              ref={sourceList}
              aria-label="知识库引用出处"
            >
              {sources.map(({ docId, title, sourceLabel }, index) => (
                <button
                  type="button"
                  key={docId}
                  title={title || docId}
                  onClick={() => onOpenKbDoc(docId)}
                >
                  <span>{index + 1}</span>
                  <span>{title || docId}</span>
                  {sourceLabel && <small>{sourceLabel}</small>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
});
