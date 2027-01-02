import React, { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/common';
import katex from 'katex';
import { Marked } from 'marked';
import 'katex/dist/katex.min.css';
import {
  isObsidianAudioPath,
  isObsidianImagePath,
  isObsidianPdfPath,
  isObsidianVideoPath
} from '../../../../obsidian/file-types.js';
import { buildObsidianAssetUrl, fetchObsidianNote, resolveObsidianLink } from '../../hooks/useObsidianApi.js';
import { copyTextToClipboard } from '../../hooks/useV2Api.js';

export interface ObsidianMarkdownRendererProps {
  vaultId: string;
  notePath: string;
  content: string;
  /** Known note titles / relative paths for styling resolved vs unresolved WikiLinks */
  existingNoteSet?: ReadonlySet<string>;
  onNavigateWikiLink?: (target: string, heading?: string) => void;
  onClickTag?: (tag: string) => void;
  onToggleTaskCheckbox?: (taskIndex: number, nextChecked: boolean) => void;
  onPreviewImage?: (src: string, alt: string) => void;
}

const CALLOUT_TONES: Readonly<Record<string, { tone: string; label: string; icon: string }>> = {
  note: { tone: 'info', label: 'Note', icon: '✎' },
  info: { tone: 'info', label: 'Info', icon: 'ℹ' },
  todo: { tone: 'info', label: 'Todo', icon: '☑' },
  abstract: { tone: 'tip', label: 'Abstract', icon: '≡' },
  summary: { tone: 'tip', label: 'Summary', icon: '≡' },
  tldr: { tone: 'tip', label: 'TL;DR', icon: '≡' },
  tip: { tone: 'tip', label: 'Tip', icon: '✦' },
  hint: { tone: 'tip', label: 'Hint', icon: '✦' },
  important: { tone: 'tip', label: 'Important', icon: '★' },
  success: { tone: 'success', label: 'Success', icon: '✓' },
  check: { tone: 'success', label: 'Check', icon: '✓' },
  done: { tone: 'success', label: 'Done', icon: '✓' },
  question: { tone: 'warning', label: 'Question', icon: '?' },
  help: { tone: 'warning', label: 'Help', icon: '?' },
  faq: { tone: 'warning', label: 'FAQ', icon: '?' },
  warning: { tone: 'warning', label: 'Warning', icon: '▲' },
  caution: { tone: 'warning', label: 'Caution', icon: '▲' },
  attention: { tone: 'warning', label: 'Attention', icon: '▲' },
  failure: { tone: 'danger', label: 'Failure', icon: '✕' },
  fail: { tone: 'danger', label: 'Fail', icon: '✕' },
  missing: { tone: 'danger', label: 'Missing', icon: '✕' },
  danger: { tone: 'danger', label: 'Danger', icon: '⚡' },
  error: { tone: 'danger', label: 'Error', icon: '⚡' },
  bug: { tone: 'danger', label: 'Bug', icon: '●' },
  example: { tone: 'purple', label: 'Example', icon: '◈' },
  quote: { tone: 'quote', label: 'Quote', icon: '“' },
  cite: { tone: 'quote', label: 'Cite', icon: '“' }
};

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slugifyHeading(text: string): string {
  return (
    text
      .replace(/<[^>]+>/g, '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'section'
  );
}

function stripFrontmatter(content: string): string {
  const normalized = content.replace(/\r\n?/g, '\n');
  const match = /^---\n[\s\S]*?\n---(?:\n|$)/.exec(normalized);
  return match ? normalized.slice(match[0].length) : normalized;
}

function isSafeExternalUrl(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return true;
  if (/^mailto:[^\s<>]+@[^\s<>]+$/i.test(trimmed)) return true;
  try {
    const u = new URL(trimmed);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function isRelativeAssetHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#')) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
  return true;
}

function parseEmbedDimension(alias?: string): { width?: string; height?: string } {
  if (!alias) return {};
  const dimMatch = /^(\d{2,4})(?:x(\d{2,4}))?$/.exec(alias.trim());
  if (!dimMatch) return {};
  return {
    width: `${dimMatch[1]}px`,
    ...(dimMatch[2] ? { height: `${dimMatch[2]}px` } : {})
  };
}

interface PlaceholderStore {
  tokens: Map<string, string>;
  mermaidSources: Map<string, string>;
  noteEmbeds: Map<string, { target: string; heading?: string; alias?: string }>;
  footnotes: Map<string, string>;
}

function createPlaceholder(store: PlaceholderStore, html: string, prefix = 'OBS'): string {
  const id = `@@${prefix}_${store.tokens.size}_${Math.random().toString(36).slice(2, 8)}@@`;
  store.tokens.set(id, html);
  return id;
}

function preprocessObsidianMarkdown(
  rawBody: string,
  vaultId: string,
  notePath: string,
  existingNoteSet: ReadonlySet<string> | undefined,
  store: PlaceholderStore
): string {
  const lines = rawBody.split('\n');
  const outLines: string[] = [];
  let inCodeFence = false;
  let fenceMarker = '';

  // Pass 1: Extract footnote definitions & protect fenced code blocks + display math blocks
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Fenced code blocks
    const fenceOpen = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceOpen) {
      if (!inCodeFence) {
        inCodeFence = true;
        fenceMarker = fenceOpen[1][0];
      } else if (trimmed.startsWith(fenceMarker.repeat(3))) {
        inCodeFence = false;
        fenceMarker = '';
      }
      outLines.push(line);
      i += 1;
      continue;
    }

    if (inCodeFence) {
      outLines.push(line);
      i += 1;
      continue;
    }

    // Footnote definition: [^id]: text
    const fnDef = /^\[\^([A-Za-z0-9_-]+)\]:\s*(.+)$/.exec(trimmed);
    if (fnDef) {
      store.footnotes.set(fnDef[1], fnDef[2].trim());
      i += 1;
      continue;
    }

    // Single-line display math: $$ ... $$
    const singleMath = /^\$\$(.+?)\$\$$/.exec(trimmed);
    if (singleMath) {
      const html = `<div class="obs-math-block">${katex.renderToString(singleMath[1].trim(), {
        displayMode: true,
        throwOnError: false
      })}</div>`;
      outLines.push(createPlaceholder(store, html, 'MATH'));
      i += 1;
      continue;
    }

    // Multi-line display math block
    if (trimmed === '$$') {
      const mathLines: string[] = [];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        if (lines[j].trim() === '$$') {
          closed = true;
          break;
        }
        mathLines.push(lines[j]);
        j += 1;
      }
      if (closed) {
        const tex = mathLines.join('\n').trim();
        const html = `<div class="obs-math-block">${katex.renderToString(tex, {
          displayMode: true,
          throwOnError: false
        })}</div>`;
        outLines.push(createPlaceholder(store, html, 'MATH'));
        i = j + 1;
        continue;
      }
    }

    outLines.push(line);
    i += 1;
  }

  // Pass 2: Protect fenced code blocks & inline code before transforming inline Obsidian syntax
  let text = outLines.join('\n');

  const codePlaceholders = new Map<string, string>();
  const stashCode = (chunk: string): string => {
    const key = `@@CODEKEEP_${codePlaceholders.size}_${Math.random().toString(36).slice(2, 7)}@@`;
    codePlaceholders.set(key, chunk);
    return key;
  };

  // Protect fenced code blocks
  text = text.replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g, (m) =>
    stashCode(m)
  );
  // Protect inline code spans
  text = text.replace(/`[^`\n]+`/g, (m) => stashCode(m));

  // Hide Obsidian comments: %% ... %%
  text = text.replace(/%%[\s\S]*?%%/g, '');

  // Inline KaTeX math: $...$ (avoid currency like $100 or empty $$)
  text = text.replace(/(?<!\\)\$(?!\$)(?!\s)([^$\n]+?)(?<!\s)(?<!\\)\$/g, (_m, tex: string) => {
    // Skip obvious dollar amounts like "$100 to $200"
    if (/^\d+(?:[.,]\d+)?$/.test(tex.trim())) return _m;
    const html = `<span class="obs-math-inline">${katex.renderToString(tex.trim(), {
      displayMode: false,
      throwOnError: false
    })}</span>`;
    return createPlaceholder(store, html, 'IMATH');
  });

  // Obsidian embeds: ![[target|alias]]
  text = text.replace(/!\[\[([^\]\n]+?)\]\]/g, (_m, inner: string) => {
    const pipeIdx = inner.indexOf('|');
    const targetPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : undefined;
    const hashIdx = targetPart.indexOf('#');
    const target = (hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart).trim();
    const heading = hashIdx >= 0 ? targetPart.slice(hashIdx + 1).trim() : undefined;

    if (isObsidianImagePath(target)) {
      const src = buildObsidianAssetUrl(vaultId, { target, fromPath: notePath });
      const dim = parseEmbedDimension(alias);
      const styleParts = [];
      if (dim.width) styleParts.push(`width:${dim.width}`);
      if (dim.height) styleParts.push(`height:${dim.height}`);
      const styleAttr = styleParts.length > 0 ? ` style="${styleParts.join(';')}"` : '';
      const altText = alias && !dim.width ? alias : target;
      const html = `<figure class="obs-embed-figure"><img class="obs-embed-img" src="${escapeHtml(src)}" alt="${escapeHtml(altText)}" loading="lazy" data-obs-zoomable="true"${styleAttr} /></figure>`;
      return createPlaceholder(store, html, 'EMBED');
    }

    if (isObsidianAudioPath(target)) {
      const src = buildObsidianAssetUrl(vaultId, { target, fromPath: notePath });
      const html = `<div class="obs-embed-media"><audio controls preload="metadata" src="${escapeHtml(src)}"></audio><span class="obs-embed-caption">${escapeHtml(target)}</span></div>`;
      return createPlaceholder(store, html, 'EMBED');
    }

    if (isObsidianVideoPath(target)) {
      const src = buildObsidianAssetUrl(vaultId, { target, fromPath: notePath });
      const html = `<div class="obs-embed-media"><video controls playsinline preload="metadata" src="${escapeHtml(src)}"></video><span class="obs-embed-caption">${escapeHtml(alias || target)}</span></div>`;
      return createPlaceholder(store, html, 'EMBED');
    }

    if (isObsidianPdfPath(target)) {
      const src = buildObsidianAssetUrl(vaultId, { target, fromPath: notePath });
      const html = `<div class="obs-embed-pdf"><button type="button" class="obs-embed-pdf-btn" data-obs-wikilink="${escapeHtml(target)}" data-obs-heading="">📄 预览 PDF 附件：${escapeHtml(alias || target)}</button><a class="obs-embed-pdf-ext" href="${escapeHtml(src)}" target="_blank" rel="noopener noreferrer">新窗口打开 ↗</a></div>`;
      return createPlaceholder(store, html, 'EMBED');
    }

    // Embedded Markdown Note transclusion placeholder
    const embedId = `embed-${store.noteEmbeds.size}-${Math.random().toString(36).slice(2, 7)}`;
    store.noteEmbeds.set(embedId, { target, heading, alias });
    const html = `<div class="obs-note-embed-slot" data-obs-embed-id="${escapeHtml(embedId)}" data-obs-embed-target="${escapeHtml(target)}"></div>`;
    return createPlaceholder(store, html, 'NEMBED');
  });

  // Obsidian WikiLinks: [[target#heading|alias]]
  text = text.replace(/\[\[([^\]\n]+?)\]\]/g, (_m, inner: string) => {
    const pipeIdx = inner.indexOf('|');
    const targetPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
    const alias = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : undefined;
    const hashIdx = targetPart.indexOf('#');
    const target = (hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart).trim();
    const heading = hashIdx >= 0 ? targetPart.slice(hashIdx + 1).trim() : undefined;
    const label = alias || (heading && !target ? heading : targetPart);

    const lowerTarget = target.toLowerCase();
    const exists =
      !existingNoteSet ||
      !target ||
      existingNoteSet.has(lowerTarget) ||
      existingNoteSet.has(`${lowerTarget}.md`);

    const html = `<button type="button" class="obs-wikilink${exists ? '' : ' is-unresolved'}" data-obs-wikilink="${escapeHtml(target)}" data-obs-heading="${escapeHtml(heading ?? '')}" title="${exists ? `打开笔记：${escapeHtml(target || notePath)}` : `点击新建笔记：${escapeHtml(target)}`}">${escapeHtml(label)}</button>`;
    return createPlaceholder(store, html, 'WIKI');
  });

  // Obsidian Highlight: ==text==
  text = text.replace(/==([^=\n]+?)==/g, (_m, inner: string) => {
    return `<mark class="obs-highlight">${inner}</mark>`;
  });

  // Footnote references: [^id]
  text = text.replace(/\[\^([A-Za-z0-9_-]+)\]/g, (_m, id: string) => {
    const html = `<sup class="obs-fn-ref"><a href="#obs-fn-${escapeHtml(id)}" data-obs-fn="${escapeHtml(id)}">[${escapeHtml(id)}]</a></sup>`;
    return createPlaceholder(store, html, 'FN');
  });

  // Inline #tags (avoid headings `# Title` and hex colors `#ff5c29`)
  text = text.replace(
    /(^|[\s(（【])#([A-Za-z\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff/-]{0,48})/g,
    (full, lead: string, tag: string) => {
      if (/^[0-9a-fA-F]{3,8}$/.test(tag)) return full;
      const cleanTag = tag.replace(/\/+$/, '');
      const html = `<button type="button" class="obs-inline-tag" data-obs-tag="${escapeHtml(cleanTag)}">#${escapeHtml(cleanTag)}</button>`;
      return `${lead}${createPlaceholder(store, html, 'TAG')}`;
    }
  );

  // Restore protected code blocks
  for (const [key, original] of codePlaceholders.entries()) {
    text = text.split(key).join(original);
  }

  return text;
}

function renderObsidianMarkdownToHtml(
  content: string,
  vaultId: string,
  notePath: string,
  existingNoteSet?: ReadonlySet<string>
): {
  html: string;
  mermaidSources: Map<string, string>;
  noteEmbeds: Map<string, { target: string; heading?: string; alias?: string }>;
} {
  const body = stripFrontmatter(content);
  const store: PlaceholderStore = {
    tokens: new Map(),
    mermaidSources: new Map(),
    noteEmbeds: new Map(),
    footnotes: new Map()
  };

  const preprocessed = preprocessObsidianMarkdown(body, vaultId, notePath, existingNoteSet, store);
  const usedSlugs = new Map<string, number>();
  let taskIndex = 0;

  const marked = new Marked({
    gfm: true,
    breaks: true
  });

  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const innerHtml = this.parser.parseInline(tokens);
        const baseSlug = slugifyHeading(innerHtml);
        const cnt = usedSlugs.get(baseSlug) ?? 0;
        usedSlugs.set(baseSlug, cnt + 1);
        const slug = cnt === 0 ? baseSlug : `${baseSlug}-${cnt}`;
        return `<h${depth} id="obs-h-${escapeHtml(slug)}" class="obs-h obs-h${depth}" data-obs-slug="${escapeHtml(slug)}">${innerHtml}</h${depth}>\n`;
      },

      code({ text, lang }) {
        const cleanLang = (lang ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
        if (cleanLang === 'mermaid') {
          const mid = `mermaid-${store.mermaidSources.size}-${Math.random().toString(36).slice(2, 7)}`;
          store.mermaidSources.set(mid, text);
          return `<div class="obs-mermaid-slot" data-obs-mermaid-id="${escapeHtml(mid)}"><div class="obs-mermaid-loading">正在渲染 Mermaid 图表…</div></div>\n`;
        }

        let highlighted: string;
        try {
          if (cleanLang && hljs.getLanguage(cleanLang)) {
            highlighted = hljs.highlight(text, { language: cleanLang }).value;
          } else {
            highlighted = hljs.highlightAuto(text).value;
          }
        } catch {
          highlighted = escapeHtml(text);
        }

        const encodedRaw = encodeURIComponent(text);
        return `<div class="obs-code-card"><div class="obs-code-head"><span class="obs-code-lang">${escapeHtml(cleanLang || 'text')}</span><button type="button" class="obs-code-copy" data-obs-copy="${encodedRaw}">复制</button></div><pre class="obs-code-pre"><code class="hljs language-${escapeHtml(cleanLang || 'plaintext')}">${highlighted}</code></pre></div>\n`;
      },

      blockquote({ tokens }) {
        const rendered = this.parser.parse(tokens);
        const calloutMatch =
          /^<p>\s*\[!([A-Za-z0-9_-]+)\]([+-])?(?:\s+([^\n<]*))?(?:<br\s*\/?>|\n)?([\s\S]*?)<\/p>([\s\S]*)$/i.exec(
            rendered.trim()
          );
        if (calloutMatch) {
          const rawType = calloutMatch[1].toLowerCase();
          const fold = calloutMatch[2]; // '+' | '-' | undefined
          const customTitle = calloutMatch[3]?.trim();
          const firstParaRest = calloutMatch[4]?.trim();
          const trailingBlocks = calloutMatch[5] ?? '';
          const meta = CALLOUT_TONES[rawType] ?? {
            tone: 'info',
            label: calloutMatch[1].toUpperCase(),
            icon: 'ℹ'
          };
          const title = customTitle || meta.label;
          const bodyHtml = `${firstParaRest ? `<p>${firstParaRest}</p>` : ''}${trailingBlocks}`;

          if (fold === '+' || fold === '-') {
            const openAttr = fold === '+' ? ' open' : '';
            return `<details class="obs-callout is-${meta.tone}" data-callout="${escapeHtml(rawType)}"${openAttr}><summary class="obs-callout-head"><span class="obs-callout-icon" aria-hidden="true">${meta.icon}</span><span class="obs-callout-title">${title}</span></summary><div class="obs-callout-body">${bodyHtml}</div></details>\n`;
          }
          return `<aside class="obs-callout is-${meta.tone}" data-callout="${escapeHtml(rawType)}"><div class="obs-callout-head"><span class="obs-callout-icon" aria-hidden="true">${meta.icon}</span><span class="obs-callout-title">${title}</span></div>${bodyHtml ? `<div class="obs-callout-body">${bodyHtml}</div>` : ''}</aside>\n`;
        }
        return `<blockquote class="obs-quote">${rendered}</blockquote>\n`;
      },

      // The task label below supplies the interactive checkbox.
      checkbox() {
        return '';
      },

      listitem(item) {
        const body = this.parser.parse(item.tokens);
        if (item.task) {
          const idx = taskIndex++;
          const checkedAttr = item.checked ? ' checked' : '';
          const checkedClass = item.checked ? ' is-checked' : '';
          return `<li class="obs-task-li${checkedClass}"><label class="obs-task-label"><input type="checkbox" class="obs-task-checkbox" data-obs-task-index="${idx}"${checkedAttr} /><span class="obs-task-content">${body.replace(/^<p>([\s\S]*?)<\/p>\s*$/, '$1')}</span></label></li>\n`;
        }
        return `<li>${body}</li>\n`;
      },

      table(token) {
        const headerCells = token.header
          .map((cell, ci) => {
            const align = token.align[ci] ?? 'left';
            return `<th style="text-align:${align}">${this.parser.parseInline(cell.tokens)}</th>`;
          })
          .join('');
        const bodyRows = token.rows
          .map(
            (row) =>
              `<tr>${row
                .map((cell, ci) => {
                  const align = token.align[ci] ?? 'left';
                  return `<td style="text-align:${align}">${this.parser.parseInline(cell.tokens)}</td>`;
                })
                .join('')}</tr>`
          )
          .join('');
        return `<div class="obs-table-wrap"><table class="obs-table"><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>\n`;
      },

      image({ href, title, text }) {
        const rawHref = (href ?? '').trim();
        let decodedTarget = rawHref;
        try {
          decodedTarget = decodeURIComponent(rawHref);
        } catch {
          // Keep rawHref if malformed
        }
        let finalSrc = '';
        if (isSafeExternalUrl(rawHref)) {
          finalSrc = rawHref;
        } else if (isRelativeAssetHref(rawHref)) {
          finalSrc = buildObsidianAssetUrl(vaultId, {
            target: decodedTarget,
            fromPath: notePath
          });
        }
        if (!finalSrc) {
          return `<span class="obs-broken-img">${escapeHtml(text || rawHref)}</span>`;
        }
        if (isObsidianVideoPath(decodedTarget)) {
          return `<div class="obs-embed-media"><video controls playsinline preload="metadata" src="${escapeHtml(finalSrc)}"></video><span class="obs-embed-caption">${escapeHtml(text || decodedTarget)}</span></div>`;
        }
        if (isObsidianAudioPath(decodedTarget)) {
          return `<div class="obs-embed-media"><audio controls preload="metadata" src="${escapeHtml(finalSrc)}"></audio><span class="obs-embed-caption">${escapeHtml(text || decodedTarget)}</span></div>`;
        }
        if (isObsidianPdfPath(decodedTarget) && isRelativeAssetHref(rawHref)) {
          return `<div class="obs-embed-pdf"><button type="button" class="obs-embed-pdf-btn" data-obs-wikilink="${escapeHtml(decodedTarget)}" data-obs-heading="">📄 预览 PDF 附件：${escapeHtml(text || decodedTarget)}</button><a class="obs-embed-pdf-ext" href="${escapeHtml(finalSrc)}" target="_blank" rel="noopener noreferrer">新窗口打开 ↗</a></div>`;
        }
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
        return `<img class="obs-embed-img" src="${escapeHtml(finalSrc)}" alt="${escapeHtml(text || '')}"${titleAttr} loading="lazy" data-obs-zoomable="true" />`;
      },

      link({ href, title, tokens }) {
        const label = this.parser.parseInline(tokens);
        const rawHref = (href ?? '').trim();
        if (isSafeExternalUrl(rawHref)) {
          const isAnchor = rawHref.startsWith('#');
          const isMail = rawHref.toLowerCase().startsWith('mailto:');
          const targetAttrs = isAnchor || isMail ? '' : ' target="_blank" rel="noopener noreferrer"';
          const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
          return `<a class="obs-md-link" href="${escapeHtml(rawHref)}"${titleAttr}${targetAttrs}>${label}</a>`;
        }
        if (isRelativeAssetHref(rawHref)) {
          let target = rawHref;
          try {
            target = decodeURIComponent(rawHref);
          } catch {
            // Keep raw href if malformed percent encoding
          }
          return `<button type="button" class="obs-wikilink" data-obs-wikilink="${escapeHtml(target)}" data-obs-heading="">${label}</button>`;
        }
        return `<span class="obs-blocked-link">${label}</span>`;
      }
    }
  });

  let html = marked.parse(preprocessed, { async: false }) as string;

  // Restore placeholder tokens
  for (const [tokenId, fragment] of store.tokens.entries()) {
    html = html.split(tokenId).join(fragment);
  }

  // Append footnotes section if any
  if (store.footnotes.size > 0) {
    const items = Array.from(store.footnotes.entries())
      .map(
        ([id, text]) =>
          `<li id="obs-fn-${escapeHtml(id)}"><span class="obs-fn-id">[${escapeHtml(id)}]</span> ${marked.parseInline(text, { async: false }) as string}</li>`
      )
      .join('');
    html += `<section class="obs-footnotes" aria-label="脚注"><hr /><ol>${items}</ol></section>`;
  }

  const sanitized = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true, svg: true, mathMl: true },
    ADD_TAGS: [
      'details',
      'summary',
      'figure',
      'figcaption',
      'audio',
      'video',
      'input',
      'button',
      'mark'
    ],
    ADD_ATTR: [
      'open',
      'controls',
      'playsinline',
      'preload',
      'type',
      'checked',
      'target',
      'rel',
      'loading',
      'style',
      'aria-hidden',
      'data-obs-wikilink',
      'data-obs-heading',
      'data-obs-tag',
      'data-obs-task-index',
      'data-obs-copy',
      'data-obs-mermaid-id',
      'data-obs-embed-id',
      'data-obs-embed-target',
      'data-obs-zoomable',
      'data-obs-slug',
      'data-obs-fn',
      'data-callout'
    ],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover']
  });

  return {
    html: sanitized,
    mermaidSources: store.mermaidSources,
    noteEmbeds: store.noteEmbeds
  };
}

let mermaidLoaderPromise: Promise<typeof import('mermaid').default> | null = null;
async function loadMermaid() {
  if (!mermaidLoaderPromise) {
    mermaidLoaderPromise = import('mermaid').then((m) => m.default);
  }
  return mermaidLoaderPromise;
}

export const ObsidianMarkdownRenderer: React.FC<ObsidianMarkdownRendererProps> = ({
  vaultId,
  notePath,
  content,
  existingNoteSet,
  onNavigateWikiLink,
  onClickTag,
  onToggleTaskCheckbox,
  onPreviewImage
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [embedPreviews, setEmbedPreviews] = useState<
    Record<string, { title: string; excerpt: string; path: string | null }>
  >({});

  const rendered = useMemo(
    () => renderObsidianMarkdownToHtml(content, vaultId, notePath, existingNoteSet),
    [content, vaultId, notePath, existingNoteSet]
  );

  // Lazy-render Mermaid diagrams inside rendered DOM slots
  useEffect(() => {
    const root = containerRef.current;
    if (!root || rendered.mermaidSources.size === 0) return;

    let cancelled = false;
    const isDark = document.documentElement.getAttribute('data-color-mode') === 'dark';

    void loadMermaid().then(async (mermaid) => {
      if (cancelled) return;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: isDark ? 'dark' : 'neutral',
        fontFamily: 'var(--cz-font-body)'
      });

      for (const [mid, code] of rendered.mermaidSources.entries()) {
        if (cancelled) return;
        const slot = root.querySelector<HTMLElement>(`[data-obs-mermaid-id="${CSS.escape(mid)}"]`);
        if (!slot) continue;
        try {
          const renderId = `cz-mmd-${mid.replace(/[^a-zA-Z0-9_-]/g, '')}`;
          const { svg } = await mermaid.render(renderId, code);
          if (!cancelled) {
            const safeSvg = DOMPurify.sanitize(svg, {
              USE_PROFILES: { svg: true, svgFilters: true },
              ADD_TAGS: ['foreignObject']
            });
            slot.innerHTML = `<div class="obs-mermaid-diagram">${safeSvg}</div>`;
          }
        } catch (err) {
          if (!cancelled) {
            slot.innerHTML = `<div class="obs-mermaid-error"><strong>Mermaid 语法解析失败</strong><pre>${escapeHtml(
              err instanceof Error ? err.message : String(err)
            )}</pre><pre>${escapeHtml(code)}</pre></div>`;
          }
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [rendered]);

  // Lazy-load embedded Markdown notes (`![[other-note]]`)
  useEffect(() => {
    if (rendered.noteEmbeds.size === 0) {
      setEmbedPreviews({});
      return;
    }
    let cancelled = false;
    const next: Record<string, { title: string; excerpt: string; path: string | null }> = {};

    void Promise.all(
      Array.from(rendered.noteEmbeds.entries()).map(async ([embedId, info]) => {
        try {
          const res = await resolveObsidianLink(vaultId, info.target, notePath);
          if (res.found && res.path && res.isMarkdown) {
            const detail = await fetchObsidianNote(vaultId, res.path);
            const snippet = stripFrontmatter(detail.content).trim().slice(0, 600);
            next[embedId] = {
              title: info.alias || detail.title,
              excerpt: snippet,
              path: detail.path
            };
          } else {
            next[embedId] = {
              title: info.alias || info.target,
              excerpt: '未找到该嵌入笔记（点击可创建）',
              path: null
            };
          }
        } catch {
          next[embedId] = {
            title: info.alias || info.target,
            excerpt: '加载嵌入笔记失败',
            path: null
          };
        }
      })
    ).then(() => {
      if (!cancelled) setEmbedPreviews(next);
    });

    return () => {
      cancelled = true;
    };
  }, [rendered.noteEmbeds, vaultId, notePath]);

  // Hydrate note embed slots inside DOM
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    for (const [embedId, preview] of Object.entries(embedPreviews)) {
      const slot = root.querySelector<HTMLElement>(`[data-obs-embed-id="${CSS.escape(embedId)}"]`);
      if (!slot) continue;
      const target = slot.getAttribute('data-obs-embed-target') || preview.title;
      slot.innerHTML = `<div class="obs-note-embed-card"><div class="obs-note-embed-head"><strong>${escapeHtml(
        preview.title
      )}</strong><button type="button" class="obs-wikilink" data-obs-wikilink="${escapeHtml(
        preview.path || target
      )}" data-obs-heading="">打开原笔记 →</button></div><pre class="obs-note-embed-excerpt">${escapeHtml(
        preview.excerpt
      )}</pre></div>`;
    }
  }, [embedPreviews]);

  // Unified delegated click & change handler
  const handleContainerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const targetEl = e.target as HTMLElement | null;
    if (!targetEl) return;

    const copyBtn = targetEl.closest<HTMLButtonElement>('[data-obs-copy]');
    if (copyBtn) {
      const raw = decodeURIComponent(copyBtn.dataset.obsCopy ?? '');
      void copyTextToClipboard(raw).then((ok) => {
        if (ok) {
          const prev = copyBtn.textContent;
          copyBtn.textContent = '已复制';
          copyBtn.classList.add('is-copied');
          window.setTimeout(() => {
            copyBtn.textContent = prev || '复制';
            copyBtn.classList.remove('is-copied');
          }, 1500);
        }
      });
      return;
    }

    const wikiBtn = targetEl.closest<HTMLButtonElement>('[data-obs-wikilink]');
    if (wikiBtn) {
      const target = wikiBtn.dataset.obsWikilink ?? '';
      const heading = wikiBtn.dataset.obsHeading || undefined;
      onNavigateWikiLink?.(target, heading);
      return;
    }

    const tagBtn = targetEl.closest<HTMLButtonElement>('[data-obs-tag]');
    if (tagBtn) {
      const tag = tagBtn.dataset.obsTag ?? '';
      if (tag) onClickTag?.(tag);
      return;
    }

    const fnLink = targetEl.closest<HTMLAnchorElement>('[data-obs-fn]');
    if (fnLink) {
      e.preventDefault();
      const fnId = fnLink.dataset.obsFn;
      if (fnId) {
        const target = containerRef.current?.querySelector<HTMLElement>(
          `#${CSS.escape(`obs-fn-${fnId}`)}`
        );
        target?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      }
      return;
    }

    const imgEl = targetEl.closest<HTMLImageElement>('img[data-obs-zoomable="true"]');
    if (imgEl && onPreviewImage) {
      onPreviewImage(imgEl.src, imgEl.alt || '图片预览');
    }
  };

  // Native DOM change listener for dangerouslySetInnerHTML task checkboxes
  useEffect(() => {
    const root = containerRef.current;
    if (!root || !onToggleTaskCheckbox) return;
    const onNativeChange = (e: Event) => {
      const target = e.target as HTMLInputElement | null;
      if (!target || !target.matches('input[data-obs-task-index]')) return;
      const idx = Number(target.dataset.obsTaskIndex);
      if (Number.isInteger(idx) && idx >= 0) {
        onToggleTaskCheckbox(idx, target.checked);
      }
    };
    root.addEventListener('change', onNativeChange);
    return () => root.removeEventListener('change', onNativeChange);
  }, [onToggleTaskCheckbox]);

  return (
    <div
      ref={containerRef}
      className="obs-reading-article"
      onClick={handleContainerClick}
      dangerouslySetInnerHTML={{ __html: rendered.html }}
    />
  );
};
