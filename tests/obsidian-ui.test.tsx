import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ObsidianMarkdownRenderer } from '../core/web/src/components/obsidian/ObsidianMarkdownRenderer.js';
import { ObsidianWorkspace } from '../core/web/src/components/obsidian/ObsidianWorkspace.js';
import type { ResolvedPlugin } from '../core/schema/plugin.js';

beforeAll(() => {
  if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () =>
      ({
        length: 0,
        item: () => null,
        [Symbol.iterator]: function* () {}
      }) as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SAMPLE_OBSIDIAN_PLUGIN: ResolvedPlugin = {
  id: 'core-obsidian',
  source: 'official',
  category: 'core',
  enabled: true,
  manifest: {
    schemaVersion: '2.0.0',
    id: 'core-obsidian',
    name: 'Obsidian 笔记',
    version: '1.0.0',
    category: 'core',
    icon: 'reading',
    accentToken: 'plum',
    description: 'Obsidian 本地知识库管理与编辑',
    crossPackLinks: [],
    connectorRefs: ['local-docs'],
    slots: {
      nav: 'primary',
      navLabel: 'Obsidian 笔记',
      navOrder: 3,
      workspace: {
        kind: 'builtin',
        builtinKey: 'obsidian-notes',
        useProxy: false,
        allowPopups: true,
        allowForms: true,
        allowDownloads: true
      },
      bentoCards: [],
      settingsSchema: [],
      quickPrompts: []
    },
    permissions: ['cards:write:self', 'kb:write:self', 'kb:read']
  },
  effectiveNav: 'primary',
  effectiveNavLabel: 'Obsidian 笔记',
  effectiveWorkspace: {
    kind: 'builtin',
    builtinKey: 'obsidian-notes',
    useProxy: false,
    allowPopups: true,
    allowForms: true,
    allowDownloads: true
  },
  workspaceSrc: null,
  externalUrl: null,
  ingestEndpoint: '/api/plugins/core-obsidian/ingest',
  healthEndpoint: '/api/plugins/core-obsidian/health',
  hasIngestToken: false,
  cardCount: 0,
  editable: false
};

describe('ObsidianMarkdownRenderer full-spec rendering & security', () => {
  it('renders GFM tables, Callouts, KaTeX math, highlights, WikiLinks, local images, interactive tasks, footnotes, and strips XSS & comments', () => {
    const onWiki = vi.fn();
    const onTag = vi.fn();
    const onToggleTask = vi.fn();

    const md = [
      '---',
      'tags: [测试]',
      '---',
      '# 完整样式测试',
      '',
      '这里有 ==高亮内容==，隐藏 %%内部注释不会渲染%%，以及 [[已有笔记|自定义别名]] 和 [[缺失笔记]]。',
      '',
      '行内公式：$E = mc^2$，标签 #效率工具，脚注[^1]。',
      '',
      '$$',
      '\\int_0^1 x^2 dx = \\frac{1}{3}',
      '$$',
      '',
      '> [!TIP]+ 可折叠提示',
      '> Callout 正文内容',
      '',
      '- [ ] 待办第一条',
      '- [x] 已完成第二条',
      '',
      '| 模块 | 状态 |',
      '| --- | ---: |',
      '| Obsidian | 就绪 |',
      '',
      '![[diagram.png|320]]',
      '',
      '<script>window.__xss=true</script>[危险链接](javascript:alert(1))',
      '',
      '[^1]: 这是底部脚注内容'
    ].join('\n');

    const { container } = render(
      <ObsidianMarkdownRenderer
        vaultId="v1"
        notePath="notes/test.md"
        content={md}
        existingNoteSet={new Set(['已有笔记'])}
        onNavigateWikiLink={onWiki}
        onClickTag={onTag}
        onToggleTaskCheckbox={onToggleTask}
      />
    );

    // Headings & highlight & hidden comment
    expect(container.querySelector('h1.obs-h1')?.textContent).toBe('完整样式测试');
    expect(container.querySelector('mark.obs-highlight')?.textContent).toBe('高亮内容');
    expect(container.textContent).not.toContain('内部注释不会渲染');

    // KaTeX math rendered (inline & block)
    expect(container.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(2);

    // Foldable Obsidian Callout rendered as <details open>
    const callout = container.querySelector('details.obs-callout.is-tip');
    expect(callout).not.toBeNull();
    expect(callout?.hasAttribute('open')).toBe(true);

    // GFM Table
    expect(container.querySelector('table.obs-table')).not.toBeNull();

    // Local Obsidian embed image routed through /api/obsidian/asset with requested width
    const img = container.querySelector<HTMLImageElement>('img.obs-embed-img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toContain('/api/obsidian/asset?vaultId=v1&target=diagram.png');
    expect(img?.style.width).toBe('320px');

    // WikiLink click & unresolved styling
    const resolvedBtn = screen.getByRole('button', { name: '自定义别名' });
    expect(resolvedBtn.classList.contains('is-unresolved')).toBe(false);
    fireEvent.click(resolvedBtn);
    expect(onWiki).toHaveBeenCalledWith('已有笔记', undefined);

    const unresolvedBtn = screen.getByRole('button', { name: '缺失笔记' });
    expect(unresolvedBtn.classList.contains('is-unresolved')).toBe(true);

    // Inline tag click
    fireEvent.click(screen.getByRole('button', { name: '#效率工具' }));
    expect(onTag).toHaveBeenCalledWith('效率工具');

    // Interactive task checkbox toggles callback
    const checkboxes = container.querySelectorAll<HTMLInputElement>('input.obs-task-checkbox');
    expect(checkboxes).toHaveLength(2);
    expect(container.querySelectorAll('.obs-task-li input[type="checkbox"]')).toHaveLength(2);
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[1].checked).toBe(true);
    fireEvent.click(checkboxes[0]);
    expect(onToggleTask).toHaveBeenCalledWith(0, true);

    // Footnote rendered & XSS stripped
    expect(container.querySelector('.obs-footnotes')?.textContent).toContain('这是底部脚注内容');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
  });
});

describe('ObsidianWorkspace 3-pane integration & Jarvis handoff', () => {
  it('loads vault tree, renders reading/split/graph views, and sends active note to Jarvis chat', async () => {
    const onAskInChat = vi.fn();

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/obsidian/vaults')) {
        return new Response(
          JSON.stringify({
            ok: true,
            vaults: [
              {
                id: 'v-main',
                name: 'personal-notes',
                displayPath: '~/code/personal-notes',
                absPath: '/Users/demo/personal-notes',
                isObsidian: true,
                connected: true,
                noteCount: 1,
                folderCount: 0
              }
            ],
            candidates: []
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/obsidian/tree')) {
        return new Response(
          JSON.stringify({
            ok: true,
            vault: {
              id: 'v-main',
              name: 'personal-notes',
              displayPath: '~/code/personal-notes',
              absPath: '/Users/demo/personal-notes',
              isObsidian: true,
              connected: true,
              noteCount: 1,
              folderCount: 0
            },
            tree: [
              {
                type: 'file',
                name: '目标任务.md',
                path: '目标任务.md',
                extension: '.md',
                mtimeMs: 1700000000000,
                size: 120
              }
            ],
            recentNotes: [
              {
                path: '目标任务.md',
                title: '目标任务',
                folder: '',
                mtimeMs: 1700000000000,
                size: 120,
                tags: ['计划']
              }
            ],
            allNotes: [
              {
                path: '目标任务.md',
                title: '目标任务',
                folder: '',
                mtimeMs: 1700000000000,
                size: 120,
                tags: ['计划']
              }
            ],
            tags: [{ tag: '计划', count: 1 }],
            totalNotes: 1,
            totalFolders: 0
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/obsidian/note')) {
        return new Response(
          JSON.stringify({
            ok: true,
            note: {
              vaultId: 'v-main',
              path: '目标任务.md',
              title: '目标任务',
              folder: '',
              content: '---\ntags: [计划]\n---\n# 季度目标\n\n完成 Obsidian 核心插件研发。',
              mtimeMs: 1700000000000,
              size: 120,
              sha256: 'abc123',
              headings: [{ level: 1, text: '季度目标', slug: '季度目标', line: 4 }],
              frontmatter: [{ key: 'tags', value: ['计划'] }],
              tags: ['计划'],
              outgoingLinks: [],
              backlinks: [],
              wordCount: 16,
              charCount: 22
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/obsidian/graph')) {
        return new Response(
          JSON.stringify({
            ok: true,
            vaultId: 'v-main',
            nodes: [
              {
                id: '目标任务.md',
                label: '目标任务',
                folder: '',
                exists: true,
                degree: 0,
                tags: ['计划']
              }
            ],
            edges: [],
            stats: { totalNotes: 1, totalEdges: 0, orphanCount: 1, unresolvedCount: 0 }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    render(
      <ObsidianWorkspace
        plugin={SAMPLE_OBSIDIAN_PLUGIN}
        onAskInChat={onAskInChat}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('personal-notes')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '目标任务' })).toBeInTheDocument();
    });

    // Switch to Reading Mode and verify rendered heading
    fireEvent.click(screen.getByRole('tab', { name: '阅读' }));
    await waitFor(() => {
      expect(screen.getByText('完成 Obsidian 核心插件研发。')).toBeInTheDocument();
    });

    // Click "带入对话" and verify Jarvis handoff payload
    fireEvent.click(screen.getByRole('button', { name: '带入对话' }));
    expect(onAskInChat).toHaveBeenCalledTimes(1);
    expect(onAskInChat.mock.calls[0][0]).toMatchObject({
      title: '目标任务',
      sourceLabel: 'Obsidian · personal-notes'
    });

    expect(fetchMock).toHaveBeenCalled();
  });
});
