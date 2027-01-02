import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import {
  autocompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import {
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  syntaxHighlighting
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import {
  Compartment,
  EditorState,
  RangeSetBuilder,
  StateField,
  type Extension
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  keymap,
  lineNumbers,
  placeholder as cmPlaceholder
} from '@codemirror/view';
import { tags as lezerTags } from '@lezer/highlight';
import DOMPurify from 'dompurify';
import katex from 'katex';
import {
  isObsidianImagePath,
  isObsidianVideoPath
} from '../../../../obsidian/file-types.js';
import type { ObsidianNoteSummary } from '../../../../obsidian/types.js';
import { buildObsidianAssetUrl } from '../../hooks/useObsidianApi.js';

export type ObsidianEditorMode = 'live-preview' | 'source';

export type ObsidianFormatAction =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'bold'
  | 'italic'
  | 'strike'
  | 'highlight'
  | 'inline-code'
  | 'code-block'
  | 'quote'
  | 'callout'
  | 'task'
  | 'bullet'
  | 'number'
  | 'link'
  | 'wikilink'
  | 'table'
  | 'math'
  | 'mermaid'
  | 'hr';

export interface ObsidianEditorHandle {
  scrollToLine: (lineNumber: number) => void;
  applyFormat: (action: ObsidianFormatAction) => void;
  insertText: (snippet: string) => void;
  getSelectedText: () => string;
  focus: () => void;
}

export interface ObsidianEditorProps {
  vaultId: string;
  notePath: string;
  value: string;
  mode: ObsidianEditorMode;
  allNotes: readonly ObsidianNoteSummary[];
  allTags: readonly { tag: string; count: number }[];
  onChange: (nextValue: string) => void;
  onSaveShortcut?: () => void;
  onToggleReadingShortcut?: () => void;
  onOpenWikiLink?: (target: string, heading?: string) => void;
  onUploadImageFile?: (file: File) => Promise<string | null>;
}

const obsidianHighlightStyle = HighlightStyle.define([
  { tag: lezerTags.heading1, fontWeight: '800', color: 'var(--cz-text-primary)' },
  { tag: lezerTags.heading2, fontWeight: '750', color: 'var(--cz-text-primary)' },
  { tag: lezerTags.heading3, fontWeight: '700', color: 'var(--cz-text-primary)' },
  { tag: lezerTags.heading4, fontWeight: '680', color: 'var(--cz-text-primary)' },
  { tag: lezerTags.strong, fontWeight: '700' },
  { tag: lezerTags.emphasis, fontStyle: 'italic' },
  { tag: lezerTags.strikethrough, textDecoration: 'line-through', opacity: '0.68' },
  { tag: lezerTags.link, color: 'var(--obs-accent)' },
  { tag: lezerTags.url, color: 'var(--obs-accent)', textDecoration: 'underline' },
  { tag: lezerTags.monospace, fontFamily: 'var(--cz-font-mono)', color: 'var(--obs-code-fg)' },
  { tag: lezerTags.quote, color: 'var(--cz-text-secondary)' },
  { tag: lezerTags.keyword, color: 'var(--obs-syn-keyword)' },
  { tag: lezerTags.string, color: 'var(--obs-syn-string)' },
  { tag: lezerTags.number, color: 'var(--obs-syn-number)' },
  { tag: lezerTags.comment, color: 'var(--cz-text-muted)', fontStyle: 'italic' },
  { tag: lezerTags.variableName, color: 'var(--obs-syn-var)' },
  { tag: lezerTags.typeName, color: 'var(--obs-syn-type)' },
  { tag: lezerTags.function(lezerTags.variableName), color: 'var(--obs-syn-fn)' },
  { tag: lezerTags.processingInstruction, color: 'var(--cz-text-muted)' },
  { tag: lezerTags.meta, color: 'var(--cz-text-muted)' }
]);

/* ---------- Live Preview Widgets ---------- */

class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly pos: number
  ) {
    super();
  }

  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.pos === this.pos;
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'obs-cm-checkbox';
    input.checked = this.checked;
    input.setAttribute('aria-label', this.checked ? '取消完成任务' : '完成任务');
    input.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const nextMark = this.checked ? '[ ]' : '[x]';
      view.dispatch({
        changes: { from: this.pos, to: this.pos + 3, insert: nextMark }
      });
    });
    return input;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

class WikiLinkWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly heading: string | undefined,
    readonly label: string,
    readonly exists: boolean,
    readonly onOpen: (target: string, heading?: string) => void
  ) {
    super();
  }

  eq(other: WikiLinkWidget): boolean {
    return (
      other.target === this.target &&
      other.heading === this.heading &&
      other.label === this.label &&
      other.exists === this.exists
    );
  }

  toDOM(): HTMLElement {
    const btn = document.createElement('span');
    btn.className = `obs-cm-wikilink${this.exists ? '' : ' is-unresolved'}`;
    btn.textContent = this.label;
    btn.title = this.exists
      ? `点击跳转笔记：${this.target}`
      : `点击新建笔记：${this.target}`;
    btn.addEventListener('mousedown', (e) => {
      if (e.altKey) return; // Alt+click lets user place cursor to edit raw syntax
      e.preventDefault();
      e.stopPropagation();
      this.onOpen(this.target, this.heading);
    });
    return btn;
  }

  ignoreEvent(event: Event): boolean {
    return event.type === 'mousedown' && !(event as MouseEvent).altKey;
  }
}

class InlineMathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly displayMode: boolean
  ) {
    super();
  }

  eq(other: InlineMathWidget): boolean {
    return other.tex === this.tex && other.displayMode === this.displayMode;
  }

  toDOM(): HTMLElement {
    const el = document.createElement(this.displayMode ? 'div' : 'span');
    el.className = this.displayMode ? 'obs-cm-math-block' : 'obs-cm-math-inline';
    try {
      el.innerHTML = katex.renderToString(this.tex, {
        displayMode: this.displayMode,
        throwOnError: false
      });
    } catch {
      el.textContent = this.tex;
    }
    return el;
  }
}

class HorizontalRuleWidget extends WidgetType {
  eq(): boolean {
    return true;
  }

  toDOM(): HTMLElement {
    const hr = document.createElement('span');
    hr.className = 'obs-cm-hr';
    hr.setAttribute('aria-hidden', 'true');
    return hr;
  }
}

class ImagePreviewWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly widthPx?: string
  ) {
    super();
  }

  eq(other: ImagePreviewWidget): boolean {
    return other.src === this.src && other.alt === this.alt && other.widthPx === this.widthPx;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'obs-cm-image-preview';
    const img = document.createElement('img');
    img.src = this.src;
    img.alt = this.alt;
    img.loading = 'lazy';
    if (this.widthPx) img.style.width = this.widthPx;
    wrap.appendChild(img);
    return wrap;
  }
}

class VideoPreviewWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly title: string
  ) {
    super();
  }

  eq(other: VideoPreviewWidget): boolean {
    return other.src === this.src && other.title === this.title;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'obs-cm-video-preview';
    const video = document.createElement('video');
    video.src = this.src;
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.title = this.title;
    wrap.appendChild(video);
    return wrap;
  }
}

let cmMermaidPromise: Promise<typeof import('mermaid').default> | null = null;
function loadCmMermaid() {
  if (!cmMermaidPromise) {
    cmMermaidPromise = import('mermaid').then((m) => m.default);
  }
  return cmMermaidPromise;
}

class MermaidPreviewWidget extends WidgetType {
  constructor(readonly code: string) {
    super();
  }

  eq(other: MermaidPreviewWidget): boolean {
    return other.code === this.code;
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'obs-mermaid-slot';
    wrap.innerHTML = '<div class="obs-mermaid-loading">正在渲染 Mermaid 图表…</div>';
    const isDark = document.documentElement.getAttribute('data-color-mode') === 'dark';
    const renderId = `cz-cm-mmd-${Math.random().toString(36).slice(2, 9)}`;

    void loadCmMermaid().then(async (mermaid) => {
      try {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: isDark ? 'dark' : 'neutral',
          fontFamily: 'var(--cz-font-body)'
        });
        const { svg } = await mermaid.render(renderId, this.code);
        const safeSvg = DOMPurify.sanitize(svg, {
          USE_PROFILES: { svg: true, svgFilters: true },
          ADD_TAGS: ['foreignObject']
        });
        wrap.innerHTML = `<div class="obs-mermaid-diagram">${safeSvg}</div>`;
      } catch {
        wrap.innerHTML = '<div class="obs-mermaid-error">Mermaid 图表语法待完善</div>';
      }
    });

    return wrap;
  }
}

/* ---------- Live Preview Helpers ---------- */

function selectionTouches(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

function getFrontmatterEndLine(state: EditorState): number {
  const doc = state.doc;
  if (doc.lines < 3 || doc.line(1).text.trim() !== '---') return 0;
  for (let ln = 2; ln <= Math.min(doc.lines, 80); ln += 1) {
    if (doc.line(ln).text.trim() === '---') return ln;
  }
  return 0;
}

interface LivePreviewRuntimeRefs {
  vaultId: string;
  notePath: string;
  existingNoteSet: ReadonlySet<string>;
  onOpenWikiLink?: (target: string, heading?: string) => void;
}

function buildLivePreviewBlockDecorations(
  state: EditorState,
  refs: React.MutableRefObject<LivePreviewRuntimeRefs>
): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const doc = state.doc;
  const fmEnd = getFrontmatterEndLine(state);
  let inCodeFence = false;
  let fenceChar = '';
  let fenceLang = '';
  let fenceStartLine = -1;
  let fenceLines: string[] = [];
  let inMathBlock = false;
  let mathStartLine = -1;
  let mathLines: string[] = [];

  for (let ln = 1; ln <= doc.lines; ln += 1) {
    const line = doc.line(ln);
    const trimmed = line.text.trim();
    if (ln <= fmEnd) continue;

    const fence = /^(`{3,}|~{3,})([^\s`~]*)/.exec(trimmed);
    if (fence) {
      if (!inCodeFence) {
        inCodeFence = true;
        fenceChar = fence[1][0];
        fenceLang = (fence[2] ?? '').trim().toLowerCase();
        fenceStartLine = ln;
        fenceLines = [];
      } else if (trimmed.startsWith(fenceChar.repeat(3))) {
        if (fenceLang === 'mermaid') {
          const blockFrom = doc.line(fenceStartLine).from;
          const blockTo = line.to;
          const code = fenceLines.join('\n').trim();
          if (code && !selectionTouches(state, blockFrom, blockTo)) {
            builder.add(
              line.to,
              line.to,
              Decoration.widget({
                widget: new MermaidPreviewWidget(code),
                block: true,
                side: 1
              })
            );
          }
        }
        inCodeFence = false;
        fenceChar = '';
        fenceLang = '';
        fenceStartLine = -1;
        fenceLines = [];
      }
      continue;
    }
    if (inCodeFence) {
      if (fenceLang === 'mermaid') fenceLines.push(line.text);
      continue;
    }

    // Multi-line $$ math block preview right after closing $$ when cursor is outside block
    if (trimmed === '$$') {
      if (!inMathBlock) {
        inMathBlock = true;
        mathStartLine = ln;
        mathLines = [];
      } else {
        const blockFrom = doc.line(mathStartLine).from;
        const blockTo = line.to;
        const tex = mathLines.join('\n').trim();
        if (tex && !selectionTouches(state, blockFrom, blockTo)) {
          builder.add(
            line.to,
            line.to,
            Decoration.widget({
              widget: new InlineMathWidget(tex, true),
              block: true,
              side: 1
            })
          );
        }
        inMathBlock = false;
        mathStartLine = -1;
        mathLines = [];
      }
      continue;
    }
    if (inMathBlock) {
      mathLines.push(line.text);
      continue;
    }

    // Inline image or video preview block directly below ![[media]] or ![alt](path) lines
    const { vaultId, notePath } = refs.current;
    const wikiEmbed = /!\[\[([^\]|\n]+?)(?:\|([^\]\n]+?))?\]\]/.exec(line.text);
    if (wikiEmbed) {
      const target = wikiEmbed[1].trim();
      const alias = wikiEmbed[2]?.trim();
      if (isObsidianImagePath(target)) {
        const dim =
          alias && /^\d{2,4}(?:x\d{2,4})?$/.test(alias) ? `${alias.split('x')[0]}px` : undefined;
        const src = buildObsidianAssetUrl(vaultId, { target, fromPath: notePath });
        builder.add(
          line.to,
          line.to,
          Decoration.widget({
            widget: new ImagePreviewWidget(src, alias || target, dim),
            block: true,
            side: 1
          })
        );
        continue;
      }
      if (isObsidianVideoPath(target)) {
        const src = buildObsidianAssetUrl(vaultId, { target, fromPath: notePath });
        builder.add(
          line.to,
          line.to,
          Decoration.widget({
            widget: new VideoPreviewWidget(src, alias || target),
            block: true,
            side: 1
          })
        );
        continue;
      }
    }

    const mdImg = /!\[([^\]]*)\]\(([^)\n]+)\)/.exec(line.text);
    if (mdImg) {
      const alt = mdImg[1] || 'media';
      const rawUrl = mdImg[2].trim();
      const isHttp = /^https?:\/\//i.test(rawUrl);
      const isLocal = !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawUrl);
      if (isHttp || isLocal) {
        let decoded = rawUrl;
        try {
          decoded = decodeURIComponent(rawUrl);
        } catch {
          // Keep rawUrl
        }
        const src = isHttp
          ? rawUrl
          : buildObsidianAssetUrl(vaultId, {
              target: decoded,
              fromPath: notePath
            });
        const widget = isObsidianVideoPath(decoded)
          ? new VideoPreviewWidget(src, alt)
          : new ImagePreviewWidget(src, alt);
        builder.add(
          line.to,
          line.to,
          Decoration.widget({
            widget,
            block: true,
            side: 1
          })
        );
      }
    }
  }

  return builder.finish();
}

function createLivePreviewExtension(
  refs: React.MutableRefObject<LivePreviewRuntimeRefs>
): Extension {
  const blockField = StateField.define<DecorationSet>({
    create(state) {
      return buildLivePreviewBlockDecorations(state, refs);
    },
    update(deco, tr) {
      if (tr.docChanged || tr.selection) {
        return buildLivePreviewBlockDecorations(tr.state, refs);
      }
      return deco;
    },
    provide: (f) => EditorView.decorations.from(f)
  });

  const inlinePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }
      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet || update.viewportChanged) {
          this.decorations = this.build(update.view);
        }
      }
      build(view: EditorView): DecorationSet {
        const state = view.state;
        const doc = state.doc;
        const fmEnd = getFrontmatterEndLine(state);
        const items: Array<{ from: number; to: number; deco: Decoration }> = [];

        // Pre-scan code fence state up to viewport end
        const codeLines = new Set<number>();
        const calloutToneByLine = new Map<number, string>();
        let inFence = false;
        let fenceMark = '';
        let activeCalloutTone: string | null = null;

        for (let ln = 1; ln <= doc.lines; ln += 1) {
          const text = doc.line(ln).text;
          const trim = text.trim();
          if (ln <= fmEnd) continue;

          const fm = /^(`{3,}|~{3,})/.exec(trim);
          if (fm) {
            codeLines.add(ln);
            if (!inFence) {
              inFence = true;
              fenceMark = fm[1][0];
            } else if (trim.startsWith(fenceMark.repeat(3))) {
              inFence = false;
              fenceMark = '';
            }
            activeCalloutTone = null;
            continue;
          }
          if (inFence) {
            codeLines.add(ln);
            continue;
          }

          if (trim.startsWith('>')) {
            const cm = /^>\s*\[!([A-Za-z0-9_-]+)\]/.exec(trim);
            if (cm) {
              const t = cm[1].toLowerCase();
              activeCalloutTone =
                ['warning', 'caution', 'attention', 'question', 'faq'].includes(t)
                  ? 'warning'
                  : ['danger', 'error', 'bug', 'failure', 'fail'].includes(t)
                    ? 'danger'
                    : ['tip', 'hint', 'important', 'abstract', 'summary'].includes(t)
                      ? 'tip'
                      : ['success', 'check', 'done'].includes(t)
                        ? 'success'
                        : 'info';
            }
            if (activeCalloutTone) {
              calloutToneByLine.set(ln, activeCalloutTone);
            }
          } else {
            activeCalloutTone = null;
          }
        }

        const seenLines = new Set<number>();
        for (const { from, to } of view.visibleRanges) {
          let pos = from;
          while (pos <= to) {
            const line = doc.lineAt(pos);
            pos = line.to + 1;
            if (seenLines.has(line.number)) continue;
            seenLines.add(line.number);

            const lineText = line.text;
            const trimmed = lineText.trim();
            const lineTouched = selectionTouches(state, line.from, line.to);

            // Frontmatter lines
            if (line.number <= fmEnd) {
              items.push({
                from: line.from,
                to: line.from,
                deco: Decoration.line({ class: 'obs-cm-frontmatter-line' })
              });
              continue;
            }

            // Code fence lines
            if (codeLines.has(line.number)) {
              items.push({
                from: line.from,
                to: line.from,
                deco: Decoration.line({ class: 'obs-cm-code-line' })
              });
              continue;
            }

            // Horizontal rule
            if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
              if (!lineTouched) {
                items.push({
                  from: line.from,
                  to: line.to,
                  deco: Decoration.replace({ widget: new HorizontalRuleWidget() })
                });
              }
              continue;
            }

            // Headings
            const hMatch = /^(#{1,6})(\s+)/.exec(lineText);
            if (hMatch) {
              const level = hMatch[1].length;
              items.push({
                from: line.from,
                to: line.from,
                deco: Decoration.line({ class: `obs-cm-h obs-cm-h${level}` })
              });
              if (!lineTouched) {
                items.push({
                  from: line.from,
                  to: line.from + hMatch[0].length,
                  deco: Decoration.replace({})
                });
              }
            }

            // Callout or Blockquote line styling
            const calloutTone = calloutToneByLine.get(line.number);
            if (calloutTone) {
              items.push({
                from: line.from,
                to: line.from,
                deco: Decoration.line({ class: `obs-cm-callout-line is-${calloutTone}` })
              });
            } else if (trimmed.startsWith('>')) {
              items.push({
                from: line.from,
                to: line.from,
                deco: Decoration.line({ class: 'obs-cm-quote-line' })
              });
            }

            // Task list checkbox widget: `- [ ] ` or `- [x] `
            const taskMatch = /^(\s*[-*+]\s+)(\[[ xX]\])(\s+)/.exec(lineText);
            if (taskMatch) {
              const boxFrom = line.from + taskMatch[1].length;
              const boxTo = boxFrom + 3;
              const checked = taskMatch[2].toLowerCase() === '[x]';
              if (checked) {
                items.push({
                  from: line.from,
                  to: line.from,
                  deco: Decoration.line({ class: 'obs-cm-task-done' })
                });
              }
              if (!selectionTouches(state, boxFrom, boxTo)) {
                items.push({
                  from: boxFrom,
                  to: boxTo,
                  deco: Decoration.replace({ widget: new CheckboxWidget(checked, boxFrom) })
                });
              }
            }

            // Track occupied inline ranges so nested tokens don't overlap invalidly
            const taken: Array<[number, number]> = [];
            const isFree = (a: number, b: number) =>
              !taken.some(([x, y]) => a < y && b > x);
            const reserve = (a: number, b: number) => taken.push([a, b]);

            // 1. Inline code (`...`)
            for (const m of lineText.matchAll(/`([^`\n]+)`/g)) {
              const start = line.from + (m.index ?? 0);
              const end = start + m[0].length;
              if (!isFree(start, end)) continue;
              reserve(start, end);
              items.push({
                from: start,
                to: end,
                deco: Decoration.mark({ class: 'obs-cm-inline-code' })
              });
              if (!selectionTouches(state, start, end)) {
                items.push({ from: start, to: start + 1, deco: Decoration.replace({}) });
                items.push({ from: end - 1, to: end, deco: Decoration.replace({}) });
              }
            }

            // 2. WikiLinks [[Target#Heading|Alias]] (skip ![[embeds]])
            for (const m of lineText.matchAll(/(?<!!)\[\[([^\]\n]+?)\]\]/g)) {
              const start = line.from + (m.index ?? 0);
              const end = start + m[0].length;
              if (!isFree(start, end)) continue;
              reserve(start, end);
              if (!selectionTouches(state, start, end)) {
                const inner = m[1];
                const pipeIdx = inner.indexOf('|');
                const targetPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
                const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : undefined;
                const hashIdx = targetPart.indexOf('#');
                const target = (hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart).trim();
                const heading = hashIdx >= 0 ? targetPart.slice(hashIdx + 1).trim() : undefined;
                const label = alias || targetPart;
                const lower = target.toLowerCase();
                const exists =
                  !target ||
                  refs.current.existingNoteSet.has(lower) ||
                  refs.current.existingNoteSet.has(`${lower}.md`);
                items.push({
                  from: start,
                  to: end,
                  deco: Decoration.replace({
                    widget: new WikiLinkWidget(target, heading, label, exists, (t, h) =>
                      refs.current.onOpenWikiLink?.(t, h)
                    )
                  })
                });
              }
            }

            // 3. Inline Math $...$
            for (const m of lineText.matchAll(/(?<!\\)\$(?!\$)(?!\s)([^$\n]+?)(?<!\s)(?<!\\)\$/g)) {
              const tex = m[1].trim();
              if (/^\d+(?:[.,]\d+)?$/.test(tex)) continue;
              const start = line.from + (m.index ?? 0);
              const end = start + m[0].length;
              if (!isFree(start, end)) continue;
              reserve(start, end);
              if (!selectionTouches(state, start, end)) {
                items.push({
                  from: start,
                  to: end,
                  deco: Decoration.replace({ widget: new InlineMathWidget(tex, false) })
                });
              }
            }

            // 4. Highlight ==text==
            for (const m of lineText.matchAll(/==([^=\n]+?)==/g)) {
              const start = line.from + (m.index ?? 0);
              const end = start + m[0].length;
              if (!isFree(start, end)) continue;
              reserve(start, end);
              items.push({
                from: start,
                to: end,
                deco: Decoration.mark({ class: 'obs-cm-highlight' })
              });
              if (!selectionTouches(state, start, end)) {
                items.push({ from: start, to: start + 2, deco: Decoration.replace({}) });
                items.push({ from: end - 2, to: end, deco: Decoration.replace({}) });
              }
            }

            // 5. Bold **text**
            for (const m of lineText.matchAll(/\*\*([^*\n]+?)\*\*/g)) {
              const start = line.from + (m.index ?? 0);
              const end = start + m[0].length;
              if (!isFree(start, end)) continue;
              reserve(start, end);
              items.push({
                from: start,
                to: end,
                deco: Decoration.mark({ class: 'obs-cm-bold' })
              });
              if (!selectionTouches(state, start, end)) {
                items.push({ from: start, to: start + 2, deco: Decoration.replace({}) });
                items.push({ from: end - 2, to: end, deco: Decoration.replace({}) });
              }
            }

            // 6. Strikethrough ~~text~~
            for (const m of lineText.matchAll(/~~([^~\n]+?)~~/g)) {
              const start = line.from + (m.index ?? 0);
              const end = start + m[0].length;
              if (!isFree(start, end)) continue;
              reserve(start, end);
              items.push({
                from: start,
                to: end,
                deco: Decoration.mark({ class: 'obs-cm-strike' })
              });
              if (!selectionTouches(state, start, end)) {
                items.push({ from: start, to: start + 2, deco: Decoration.replace({}) });
                items.push({ from: end - 2, to: end, deco: Decoration.replace({}) });
              }
            }

            // 7. Italic *text*
            for (const m of lineText.matchAll(/(?<!\*)\*([^*\n]+?)\*(?!\*)/g)) {
              const start = line.from + (m.index ?? 0);
              const end = start + m[0].length;
              if (!isFree(start, end)) continue;
              reserve(start, end);
              items.push({
                from: start,
                to: end,
                deco: Decoration.mark({ class: 'obs-cm-italic' })
              });
              if (!selectionTouches(state, start, end)) {
                items.push({ from: start, to: start + 1, deco: Decoration.replace({}) });
                items.push({ from: end - 1, to: end, deco: Decoration.replace({}) });
              }
            }

            // 8. Inline #tags
            for (const m of lineText.matchAll(
              /(?:^|[\s(（【])(#([A-Za-z\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff/-]{0,48}))/g
            )) {
              const tagToken = m[1];
              const tagBody = m[2];
              if (/^[0-9a-fA-F]{3,8}$/.test(tagBody)) continue;
              const hashOffset = (m.index ?? 0) + m[0].indexOf('#');
              const start = line.from + hashOffset;
              const end = start + tagToken.length;
              if (!isFree(start, end)) continue;
              reserve(start, end);
              items.push({
                from: start,
                to: end,
                deco: Decoration.mark({ class: 'obs-cm-tag' })
              });
            }
          }
        }

        // Sort strictly as required by CodeMirror RangeSetBuilder
        items.sort((a, b) => {
          if (a.from !== b.from) return a.from - b.from;
          const aStart = a.deco.startSide;
          const bStart = b.deco.startSide;
          if (aStart !== bStart) return aStart - bStart;
          return a.to - b.to;
        });

        const builder = new RangeSetBuilder<Decoration>();
        for (const it of items) {
          builder.add(it.from, it.to, it.deco);
        }
        return builder.finish();
      }
    },
    { decorations: (v) => v.decorations }
  );

  return [blockField, inlinePlugin];
}

/* ---------- Formatting Commands ---------- */

function toggleWrap(view: EditorView, marker: string, placeholderText: string): boolean {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);
  const mLen = marker.length;
  const before = from >= mLen ? view.state.sliceDoc(from - mLen, from) : '';
  const after = to + mLen <= view.state.doc.length ? view.state.sliceDoc(to, to + mLen) : '';

  if (before === marker && after === marker) {
    view.dispatch({
      changes: [
        { from: from - mLen, to: from, insert: '' },
        { from: to, to: to + mLen, insert: '' }
      ],
      selection: { anchor: from - mLen, head: to - mLen }
    });
    return true;
  }

  const inner = selected || placeholderText;
  view.dispatch({
    changes: { from, to, insert: `${marker}${inner}${marker}` },
    selection: { anchor: from + mLen, head: from + mLen + inner.length }
  });
  return true;
}

function toggleLinePrefix(view: EditorView, prefix: string): boolean {
  const { from } = view.state.selection.main;
  const line = view.state.doc.lineAt(from);
  if (line.text.startsWith(prefix)) {
    view.dispatch({
      changes: { from: line.from, to: line.from + prefix.length, insert: '' }
    });
  } else {
    view.dispatch({
      changes: { from: line.from, to: line.from, insert: prefix }
    });
  }
  return true;
}

function runFormatAction(view: EditorView, action: ObsidianFormatAction): void {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);

  switch (action) {
    case 'h1':
      toggleLinePrefix(view, '# ');
      break;
    case 'h2':
      toggleLinePrefix(view, '## ');
      break;
    case 'h3':
      toggleLinePrefix(view, '### ');
      break;
    case 'bold':
      toggleWrap(view, '**', '加粗文本');
      break;
    case 'italic':
      toggleWrap(view, '*', '斜体文本');
      break;
    case 'strike':
      toggleWrap(view, '~~', '删除线文本');
      break;
    case 'highlight':
      toggleWrap(view, '==', '高亮重点');
      break;
    case 'inline-code':
      toggleWrap(view, '`', 'code');
      break;
    case 'quote':
      toggleLinePrefix(view, '> ');
      break;
    case 'task': {
      const line = view.state.doc.lineAt(from);
      if (/^\s*-\s+\[ \]\s/.test(line.text)) {
        view.dispatch({
          changes: {
            from: line.from,
            to: line.to,
            insert: line.text.replace(/^(\s*-\s+)\[ \]/, '$1[x]')
          }
        });
      } else if (/^\s*-\s+\[[xX]\]\s/.test(line.text)) {
        view.dispatch({
          changes: {
            from: line.from,
            to: line.to,
            insert: line.text.replace(/^(\s*-\s+)\[[xX]\]\s/, '')
          }
        });
      } else {
        toggleLinePrefix(view, '- [ ] ');
      }
      break;
    }
    case 'bullet':
      toggleLinePrefix(view, '- ');
      break;
    case 'number':
      toggleLinePrefix(view, '1. ');
      break;
    case 'link': {
      const text = selected || '链接标题';
      const ins = `[${text}](https://)`;
      view.dispatch({
        changes: { from, to, insert: ins },
        selection: { anchor: from + text.length + 3, head: from + ins.length - 1 }
      });
      break;
    }
    case 'wikilink': {
      const text = selected || '';
      const ins = `[[${text}]]`;
      view.dispatch({
        changes: { from, to, insert: ins },
        selection: { anchor: from + 2 + text.length }
      });
      break;
    }
    case 'code-block': {
      const ins = `\n\`\`\`typescript\n${selected || '// 在此输入代码'}\n\`\`\`\n`;
      view.dispatch({ changes: { from, to, insert: ins } });
      break;
    }
    case 'callout': {
      const ins = `\n> [!TIP] 提示\n> ${selected || '在这里输入 Callout 提示内容'}\n`;
      view.dispatch({ changes: { from, to, insert: ins } });
      break;
    }
    case 'table': {
      const ins = `\n| 列一 | 列二 | 列三 |\n| --- | :---: | ---: |\n| 内容 | 内容 | 内容 |\n`;
      view.dispatch({ changes: { from, to, insert: ins } });
      break;
    }
    case 'math': {
      const ins = `\n$$\n${selected || 'E = mc^2'}\n$$\n`;
      view.dispatch({ changes: { from, to, insert: ins } });
      break;
    }
    case 'mermaid': {
      const ins = `\n\`\`\`mermaid\nflowchart LR\n  A[想法] --> B[笔记]\n  B --> C[行动]\n\`\`\`\n`;
      view.dispatch({ changes: { from, to, insert: ins } });
      break;
    }
    case 'hr': {
      view.dispatch({ changes: { from, to, insert: '\n---\n' } });
      break;
    }
  }
  view.focus();
}

/* ---------- Slash, WikiLink & Tag Completions ---------- */

const SLASH_COMMANDS: readonly Completion[] = [
  { label: '/callout', displayLabel: 'Callout 提示框', detail: '> [!NOTE]', apply: '> [!NOTE] 提示\n> ' },
  { label: '/task', displayLabel: '任务清单', detail: '- [ ]', apply: '- [ ] ' },
  { label: '/table', displayLabel: 'Markdown 表格', detail: '3×2 表格', apply: '| 列一 | 列二 | 列三 |\n| --- | --- | --- |\n|  |  |  |\n' },
  { label: '/code', displayLabel: '代码块', detail: '```', apply: '```\n\n```' },
  { label: '/math', displayLabel: 'KaTeX 公式块', detail: '$$...$$', apply: '$$\n\n$$' },
  { label: '/mermaid', displayLabel: 'Mermaid 流程图', detail: '```mermaid', apply: '```mermaid\nflowchart LR\n  A[开始] --> B[结束]\n```' },
  { label: '/date', displayLabel: '今日日期', detail: 'YYYY-MM-DD', apply: () => new Date().toISOString().slice(0, 10) },
  { label: '/hr', displayLabel: '分割线', detail: '---', apply: '---\n' }
];

/* ---------- React Component ---------- */

export const ObsidianEditor = forwardRef<ObsidianEditorHandle, ObsidianEditorProps>(
  function ObsidianEditor(
    {
      vaultId,
      notePath,
      value,
      mode,
      allNotes,
      allTags,
      onChange,
      onSaveShortcut,
      onToggleReadingShortcut,
      onOpenWikiLink,
      onUploadImageFile
    },
    ref
  ) {
    const hostRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const modeCompartmentRef = useRef(new Compartment());
    const syncingExternalRef = useRef(false);

    const callbacksRef = useRef({
      onChange,
      onSaveShortcut,
      onToggleReadingShortcut,
      onOpenWikiLink,
      onUploadImageFile,
      allNotes,
      allTags
    });
    callbacksRef.current = {
      onChange,
      onSaveShortcut,
      onToggleReadingShortcut,
      onOpenWikiLink,
      onUploadImageFile,
      allNotes,
      allTags
    };

    const existingNoteSet = React.useMemo(() => {
      const s = new Set<string>();
      for (const n of allNotes) {
        s.add(n.path.toLowerCase());
        s.add(n.title.toLowerCase());
        s.add(n.path.replace(/\.(?:md|markdown)$/i, '').toLowerCase());
      }
      return s;
    }, [allNotes]);

    const liveRefs = useRef<LivePreviewRuntimeRefs>({
      vaultId,
      notePath,
      existingNoteSet,
      onOpenWikiLink
    });
    liveRefs.current = { vaultId, notePath, existingNoteSet, onOpenWikiLink };

    useImperativeHandle(
      ref,
      () => ({
        scrollToLine(lineNumber: number) {
          const view = viewRef.current;
          if (!view) return;
          const clamped = Math.max(1, Math.min(lineNumber, view.state.doc.lines));
          const line = view.state.doc.line(clamped);
          view.dispatch({
            selection: { anchor: line.from },
            effects: EditorView.scrollIntoView(line.from, { y: 'center' })
          });
          view.focus();
        },
        applyFormat(action: ObsidianFormatAction) {
          const view = viewRef.current;
          if (!view) return;
          runFormatAction(view, action);
        },
        insertText(snippet: string) {
          const view = viewRef.current;
          if (!view) return;
          const { from, to } = view.state.selection.main;
          view.dispatch({
            changes: { from, to, insert: snippet },
            selection: { anchor: from + snippet.length }
          });
          view.focus();
        },
        getSelectedText() {
          const view = viewRef.current;
          if (!view) return '';
          const { from, to } = view.state.selection.main;
          return from !== to ? view.state.sliceDoc(from, to) : '';
        },
        focus() {
          viewRef.current?.focus();
        }
      }),
      []
    );

    const buildModeExtensions = (targetMode: ObsidianEditorMode): Extension => {
      if (targetMode === 'live-preview') {
        return createLivePreviewExtension(liveRefs);
      }
      return [lineNumbers()];
    };

    // Create CodeMirror 6 instance once
    useEffect(() => {
      const parent = hostRef.current;
      if (!parent) return;

      const obsidianCompletionSource = (context: CompletionContext): CompletionResult | null => {
        // 1. [[WikiLink]] completion
        const wikiMatch = context.matchBefore(/\[\[[^\]\n]*/);
        if (wikiMatch) {
          const query = wikiMatch.text.slice(2).toLowerCase();
          const options: Completion[] = callbacksRef.current.allNotes
            .filter(
              (n) =>
                !query ||
                n.title.toLowerCase().includes(query) ||
                n.path.toLowerCase().includes(query)
            )
            .slice(0, 40)
            .map((n) => ({
              label: n.title,
              detail: n.folder || '根目录',
              type: 'text',
              apply: (view, _completion, from, to) => {
                const after = view.state.sliceDoc(to, to + 2);
                const closing = after === ']]' ? '' : ']]';
                const insert = `[[${n.title}${closing}`;
                view.dispatch({
                  changes: { from, to, insert },
                  selection: { anchor: from + insert.length + (closing ? 0 : 2) }
                });
              }
            }));
          return { from: wikiMatch.from, options, filter: false };
        }

        // 2. #tag completion
        const tagMatch = context.matchBefore(/(?:^|\s)#[A-Za-z0-9_\u4e00-\u9fff/-]*/);
        if (tagMatch) {
          const hashIdx = tagMatch.text.indexOf('#');
          const fromPos = tagMatch.from + hashIdx;
          const query = tagMatch.text.slice(hashIdx + 1).toLowerCase();
          const options: Completion[] = callbacksRef.current.allTags
            .filter((t) => !query || t.tag.toLowerCase().includes(query))
            .slice(0, 30)
            .map((t) => ({
              label: `#${t.tag}`,
              detail: `${t.count} 篇`,
              type: 'keyword'
            }));
          if (options.length > 0) {
            return { from: fromPos, options, filter: false };
          }
        }

        // 3. Slash command at line start
        const slashMatch = context.matchBefore(/^\/[a-z]*$/);
        if (slashMatch) {
          return {
            from: slashMatch.from,
            options: [...SLASH_COMMANDS]
          };
        }

        return null;
      };

      const handleImageFiles = async (view: EditorView, files: FileList | File[]) => {
        const uploadFn = callbacksRef.current.onUploadImageFile;
        if (!uploadFn) return;
        for (const file of Array.from(files)) {
          if (!file.type.startsWith('image/')) continue;
          const wikiEmbed = await uploadFn(file);
          if (wikiEmbed) {
            const { from, to } = view.state.selection.main;
            view.dispatch({
              changes: { from, to, insert: `${wikiEmbed}\n` },
              selection: { anchor: from + wikiEmbed.length + 1 }
            });
          }
        }
      };

      const state = EditorState.create({
        doc: value,
        extensions: [
          history(),
          drawSelection(),
          dropCursor(),
          indentOnInput(),
          bracketMatching(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          EditorView.lineWrapping,
          cmPlaceholder('开始写作… 输入 [[ 插入双链笔记，输入 # 添加标签，输入 / 打开快捷命令'),
          markdown({ base: markdownLanguage, codeLanguages: languages }),
          syntaxHighlighting(obsidianHighlightStyle),
          autocompletion({
            override: [obsidianCompletionSource],
            activateOnTyping: true,
            maxRenderedOptions: 30
          }),
          modeCompartmentRef.current.of(buildModeExtensions(mode)),
          keymap.of([
            {
              key: 'Mod-s',
              run: () => {
                callbacksRef.current.onSaveShortcut?.();
                return true;
              }
            },
            {
              key: 'Mod-e',
              run: () => {
                callbacksRef.current.onToggleReadingShortcut?.();
                return true;
              }
            },
            {
              key: 'Mod-b',
              run: (v) => toggleWrap(v, '**', '加粗文本')
            },
            {
              key: 'Mod-i',
              run: (v) => toggleWrap(v, '*', '斜体文本')
            },
            {
              key: 'Mod-Shift-h',
              run: (v) => toggleWrap(v, '==', '高亮')
            },
            {
              key: 'Mod-k',
              run: (v) => {
                runFormatAction(v, 'link');
                return true;
              }
            },
            {
              key: 'Mod-l',
              run: (v) => {
                runFormatAction(v, 'task');
                return true;
              }
            },
            indentWithTab,
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap
          ]),
          EditorView.domEventHandlers({
            paste(event, view) {
              const items = event.clipboardData?.files;
              if (items && items.length > 0 && Array.from(items).some((f) => f.type.startsWith('image/'))) {
                event.preventDefault();
                void handleImageFiles(view, items);
                return true;
              }
              return false;
            },
            drop(event, view) {
              const items = event.dataTransfer?.files;
              if (items && items.length > 0 && Array.from(items).some((f) => f.type.startsWith('image/'))) {
                event.preventDefault();
                void handleImageFiles(view, items);
                return true;
              }
              return false;
            }
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !syncingExternalRef.current) {
              callbacksRef.current.onChange(update.state.doc.toString());
            }
          })
        ]
      });

      const view = new EditorView({ state, parent });
      viewRef.current = view;

      return () => {
        view.destroy();
        viewRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Reconfigure mode extension seamlessly without destroying editor history/scroll
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: modeCompartmentRef.current.reconfigure(buildModeExtensions(mode))
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, vaultId, notePath]);

    // Sync external value updates (switching tabs/notes, reloading from disk, toggling checkbox in reading mode)
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const current = view.state.doc.toString();
      if (current === value) return;
      syncingExternalRef.current = true;
      try {
        view.dispatch({
          changes: { from: 0, to: current.length, insert: value }
        });
      } finally {
        syncingExternalRef.current = false;
      }
    }, [value]);

    return <div ref={hostRef} className={`obs-cm-host is-${mode}`} />;
  }
);
