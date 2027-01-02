import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ObsidianMarkdownRenderer } from '../core/web/src/components/obsidian/ObsidianMarkdownRenderer.js';
import { ObsidianWorkspace } from '../core/web/src/components/obsidian/ObsidianWorkspace.js';
import { DeepCabinDrawer } from '../core/web/src/components/DeepCabinDrawer.js';
import { PluginWorkspaceHost } from '../core/web/src/components/PluginWorkspaceHost.js';
import { MoldRenderer, ObsidianNotesCardMold } from '../core/molds/index.js';
import type { GalleryShelfPayload } from '../core/schema/molds.js';
import type { ResolvedPlugin } from '../core/schema/plugin.js';
import type { ResolvedPack } from '../core/schema/workbench.js';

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
  vi.unstubAllGlobals();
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
      '![[demo-clip.mov]]',
      '',
      '![[voice-memo.flac]]',
      '',
      '[查看附件视频](附件/intro.mp4)',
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

    // Local Obsidian video & audio embeds + clickable relative file link
    const video = container.querySelector<HTMLVideoElement>('video');
    expect(video).not.toBeNull();
    expect(video?.getAttribute('src')).toContain('/api/obsidian/asset?vaultId=v1&target=demo-clip.mov');
    const audio = container.querySelector<HTMLAudioElement>('audio');
    expect(audio).not.toBeNull();
    expect(audio?.getAttribute('src')).toContain('/api/obsidian/asset?vaultId=v1&target=voice-memo.flac');

    const videoLinkBtn = screen.getByRole('button', { name: '查看附件视频' });
    fireEvent.click(videoLinkBtn);
    expect(onWiki).toHaveBeenCalledWith('附件/intro.mp4', undefined);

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
  function mockNoteVault() {
    return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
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
  }

  it('keeps mobile note actions accessible without showing all toolbars at once', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }));
    mockNoteVault();
    const onAskInChat = vi.fn();
    render(<ObsidianWorkspace plugin={SAMPLE_OBSIDIAN_PLUGIN} onAskInChat={onAskInChat} />);

    const mode = await screen.findByRole('combobox', { name: '编辑与阅读视图切换' });
    expect(screen.getAllByRole('option')).toHaveLength(4);
    expect(screen.getByRole('button', { name: '新建笔记' })).toBeInTheDocument();
    expect(screen.getByText('已保存').closest('footer')).not.toBeNull();
    expect(screen.queryByRole('toolbar')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '格式工具' }));
    expect(screen.getByRole('toolbar', { name: 'Markdown 格式工具栏' })).toBeInTheDocument();
    fireEvent.change(mode, { target: { value: 'reading' } });
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(screen.queryByRole('button', { name: '格式工具' })).toBeNull();
    expect(screen.getByText('完成 Obsidian 核心插件研发。')).toBeInTheDocument();

    const more = screen.getByRole('button', { name: '更多操作' });
    expect(screen.queryByText('带入对话')).toBeNull();
    fireEvent.click(more);
    expect(screen.getByText('关系图谱')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(more);
    fireEvent.click(screen.getByText('大纲与反向链接'));
    expect(screen.getByLabelText('笔记大纲与双链侧栏')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('收起右侧大纲栏'));
    fireEvent.click(more);
    fireEvent.click(screen.getByText('带入对话'));
    expect(onAskInChat).toHaveBeenCalledTimes(1);
    expect(more).toHaveAttribute('aria-expanded', 'false');
  });

  it('loads vault tree, renders reading/split/graph views, and sends active note to Jarvis chat', async () => {
    const onAskInChat = vi.fn();

    const fetchMock = mockNoteVault();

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

  it('displays non-markdown attachments in the folder tree and opens image, video, and CSV previews in workspace tabs', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/obsidian/vaults')) {
        return new Response(
          JSON.stringify({
            ok: true,
            vaults: [
              {
                id: 'v-media',
                name: 'personal-notes',
                displayPath: '~/code/personal-notes',
                absPath: '/Users/demo/personal-notes',
                isObsidian: true,
                connected: true,
                noteCount: 1,
                folderCount: 1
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
              id: 'v-media',
              name: 'personal-notes',
              displayPath: '~/code/personal-notes',
              absPath: '/Users/demo/personal-notes',
              isObsidian: true,
              connected: true,
              noteCount: 1,
              folderCount: 1
            },
            tree: [
              {
                type: 'folder',
                name: '附件',
                path: '附件',
                children: [
                  {
                    type: 'file',
                    name: 'demo.png',
                    path: '附件/demo.png',
                    extension: '.png',
                    fileKind: 'image',
                    mtimeMs: 1700000000000,
                    size: 2048
                  },
                  {
                    type: 'file',
                    name: 'intro.mp4',
                    path: '附件/intro.mp4',
                    extension: '.mp4',
                    fileKind: 'video',
                    mtimeMs: 1700000000000,
                    size: 1048576
                  },
                  {
                    type: 'file',
                    name: 'budget.csv',
                    path: '附件/budget.csv',
                    extension: '.csv',
                    fileKind: 'document',
                    mtimeMs: 1700000000000,
                    size: 128
                  }
                ]
              },
              {
                type: 'file',
                name: '目标任务.md',
                path: '目标任务.md',
                extension: '.md',
                fileKind: 'markdown',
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
                tags: []
              }
            ],
            allNotes: [
              {
                path: '目标任务.md',
                title: '目标任务',
                folder: '',
                mtimeMs: 1700000000000,
                size: 120,
                tags: []
              }
            ],
            tags: [],
            totalNotes: 1,
            totalFolders: 1,
            totalFiles: 4
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/obsidian/note')) {
        return new Response(
          JSON.stringify({
            ok: true,
            note: {
              vaultId: 'v-media',
              path: '目标任务.md',
              title: '目标任务',
              folder: '',
              content: '# 目标任务\n\n![[demo.png]]',
              mtimeMs: 1700000000000,
              size: 120,
              sha256: 'abc123',
              headings: [],
              frontmatter: [],
              tags: [],
              outgoingLinks: [],
              backlinks: [],
              wordCount: 5,
              charCount: 10
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.startsWith('/api/obsidian/file')) {
        const parsedUrl = new URL(`http://localhost${url}`);
        const p = parsedUrl.searchParams.get('path') ?? '';
        if (p === '附件/demo.png') {
          return new Response(
            JSON.stringify({
              ok: true,
              file: {
                vaultId: 'v-media',
                path: '附件/demo.png',
                name: 'demo.png',
                folder: '附件',
                extension: '.png',
                fileKind: 'image',
                mimeType: 'image/png',
                typeLabel: 'PNG 图片',
                mtimeMs: 1700000000000,
                size: 2048,
                assetUrl: '/api/obsidian/asset?vaultId=v-media&path=%E9%99%84%E4%BB%B6%2Fdemo.png',
                downloadUrl: '/api/obsidian/asset?vaultId=v-media&path=%E9%99%84%E4%BB%B6%2Fdemo.png&download=1',
                backlinks: [
                  {
                    sourcePath: '目标任务.md',
                    sourceTitle: '目标任务',
                    line: 3,
                    excerpt: '![[demo.png]]'
                  }
                ],
                canOpenExternally: true
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (p === '附件/intro.mp4') {
          return new Response(
            JSON.stringify({
              ok: true,
              file: {
                vaultId: 'v-media',
                path: '附件/intro.mp4',
                name: 'intro.mp4',
                folder: '附件',
                extension: '.mp4',
                fileKind: 'video',
                mimeType: 'video/mp4',
                typeLabel: 'MP4 视频',
                mtimeMs: 1700000000000,
                size: 1048576,
                assetUrl: '/api/obsidian/asset?vaultId=v-media&path=%E9%99%84%E4%BB%B6%2Fintro.mp4',
                downloadUrl: '/api/obsidian/asset?vaultId=v-media&path=%E9%99%84%E4%BB%B6%2Fintro.mp4&download=1',
                backlinks: [],
                canOpenExternally: true
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (p === '附件/budget.csv') {
          return new Response(
            JSON.stringify({
              ok: true,
              file: {
                vaultId: 'v-media',
                path: '附件/budget.csv',
                name: 'budget.csv',
                folder: '附件',
                extension: '.csv',
                fileKind: 'document',
                mimeType: 'text/csv; charset=utf-8',
                typeLabel: 'CSV 表格',
                mtimeMs: 1700000000000,
                size: 128,
                assetUrl: '/api/obsidian/asset?vaultId=v-media&path=%E9%99%84%E4%BB%B6%2Fbudget.csv',
                downloadUrl: '/api/obsidian/asset?vaultId=v-media&path=%E9%99%84%E4%BB%B6%2Fbudget.csv&download=1',
                textContent: '条目,金额\n设计,4900\n',
                sheets: [
                  {
                    name: 'budget.csv',
                    rows: [
                      ['条目', '金额'],
                      ['设计', '4900']
                    ]
                  }
                ],
                backlinks: [],
                canOpenExternally: true
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const { container } = render(<ObsidianWorkspace plugin={SAMPLE_OBSIDIAN_PLUGIN} />);

    // First-level folder 附件 auto-expands and lists all 3 non-markdown files
    await waitFor(() => {
      expect(screen.getByText('demo.png')).toBeInTheDocument();
      expect(screen.getByText('intro.mp4')).toBeInTheDocument();
      expect(screen.getByText('budget.csv')).toBeInTheDocument();
    });

    // Click image file -> opens Image Viewer with zoom controls & backlink count
    fireEvent.click(screen.getByText('demo.png'));
    await waitFor(() => {
      const img = container.querySelector<HTMLImageElement>('img.obs-file-image-el');
      expect(img).not.toBeNull();
      expect(img?.getAttribute('src')).toContain('demo.png');
      expect(screen.getByText('1 篇笔记引用')).toBeInTheDocument();
    });

    // Click video file -> opens Video Player with playback controls
    fireEvent.click(screen.getByText('intro.mp4'));
    await waitFor(() => {
      const video = container.querySelector<HTMLVideoElement>('video.obs-file-video-el');
      expect(video).not.toBeNull();
      expect(video?.getAttribute('src')).toContain('intro.mp4');
      expect(screen.getByRole('button', { name: '1.5x' })).toBeInTheDocument();
    });

    // Click CSV file -> opens Table Preview & switches to raw source
    fireEvent.click(screen.getByText('budget.csv'));
    await waitFor(() => {
      expect(screen.getByText('4900')).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: '表格视图' })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('tab', { name: '源码' }));
    await waitFor(() => {
      expect(container.querySelector('.obs-file-code-pre')?.textContent).toContain('条目,金额');
    });
  });
});

describe('ObsidianNotesCardMold homepage recent-notes list', () => {
  const sampleRecentNotes: GalleryShelfPayload = {
    title: 'Obsidian · personal-notes',
    columns: 2,
    items: [
      {
        id: 'note-1',
        title: '目标任务',
        subtitle: 'personal-notes',
        status: '12/31',
        comment: '正文摘录不应出现在首页精简列表中',
        tags: ['计划']
      },
      {
        id: 'note-2',
        title: 'solutionmall - 3个skill开发',
        subtitle: 'personal-notes · 01-项目/外包项目',
        status: '12/31',
        comment: '业务系统的账号密码 https://example.com',
        tags: ['项目', 'Skill']
      },
      {
        id: 'note-3',
        title: 'infini 虚拟卡',
        subtitle: 'personal-notes · 03-资源与账号/账号与身份',
        status: '12/25',
        comment: '敏感摘要文本不应直接暴露',
        tags: []
      }
    ]
  };

  it('routes core-obsidian recent-notes via MoldRenderer as an image-free vertical list with clear recent-modified metadata', () => {
    const { container } = render(
      <MoldRenderer
        packId="core-obsidian"
        compact
        cardSize="2x1"
        card={{
          id: 'recent-notes',
          title: 'Obsidian 笔记',
          mold: 'gallery-shelf',
          dataFile: 'recent-notes.json',
          defaultSize: '2x1',
          homeFeatured: true,
          data: sampleRecentNotes
        }}
        onMutateCard={vi.fn().mockResolvedValue(undefined)}
      />
    );

    // No cover images, no gallery showcase buttons, no sparkle placeholder
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.cz-gallery-cover')).toBeNull();
    expect(document.body.textContent).not.toContain('添加收藏');
    expect(document.body.textContent).not.toContain('切换 3 列');
    expect(document.body.textContent).not.toContain('✨');

    // Clear metadata showing what is listed
    expect(screen.getByText('最近修改')).toBeInTheDocument();
    expect(screen.getByText('personal-notes')).toBeInTheDocument();
    expect(screen.getByText('共 3 篇')).toBeInTheDocument();

    // Lists notes one by one with stripped vault prefix and dates
    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain('目标任务');
    expect(rows[0].textContent).toContain('12/31');
    expect(rows[0].textContent).not.toContain('personal-notes');
    expect(rows[1].textContent).toContain('solutionmall - 3个skill开发');
    expect(rows[1].textContent).toContain('01-项目/外包项目');
    expect(rows[1].textContent).not.toContain('personal-notes ·');

    // Compact homepage list does not expose raw note body snippets
    expect(document.body.textContent).not.toContain('正文摘录不应出现在首页精简列表中');
    expect(document.body.textContent).not.toContain('敏感摘要文本不应直接暴露');
  });

  it('shows excerpt and tags in expanded (non-compact) mode and renders clean empty onboarding state', () => {
    const { rerender } = render(
      <ObsidianNotesCardMold
        packId="core-obsidian"
        cardId="recent-notes"
        compact={false}
        data={sampleRecentNotes}
      />
    );

    expect(screen.getByText('正文摘录不应出现在首页精简列表中')).toBeInTheDocument();
    expect(screen.getByText('#计划')).toBeInTheDocument();

    rerender(
      <ObsidianNotesCardMold
        packId="core-obsidian"
        cardId="recent-notes"
        compact
        data={{
          title: 'Obsidian 笔记',
          columns: 2,
          items: [
            {
              id: 'open-vault-hint',
              title: '进入 Obsidian 笔记工作区',
              subtitle: '点击浏览和编辑本机知识库',
              status: '就绪',
              comment: '接入本地 Obsidian 仓库后，这里会自动同步展示最近修改的笔记。',
              tags: ['Obsidian']
            }
          ]
        }}
      />
    );

    expect(screen.getByText('进入 Obsidian 笔记工作区')).toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });

  it('hides redundant summary card section in DeepCabinDrawer and full-screen cabin tab switcher for core-obsidian while keeping homepage card data intact', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/obsidian/vaults')) {
        return new Response(JSON.stringify({ vaults: [], activeVaultId: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const obsidianCard = {
      id: 'recent-notes',
      title: 'Obsidian 笔记',
      subtitle: '最近编辑 · 点击直达笔记库',
      mold: 'gallery-shelf' as const,
      dataFile: 'recent-notes.json',
      defaultSize: '2x1' as const,
      homeFeatured: true,
      description: '展示最近修改的 Obsidian 本地笔记，点击直达完整笔记工作区。',
      data: sampleRecentNotes
    };

    const obsidianPack: ResolvedPack = {
      source: 'official',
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
        cards: [
          {
            id: 'recent-notes',
            title: 'Obsidian 笔记',
            subtitle: '最近编辑 · 点击直达笔记库',
            mold: 'gallery-shelf',
            dataFile: 'recent-notes.json',
            defaultSize: '2x1',
            homeFeatured: true,
            description: '展示最近修改的 Obsidian 本地笔记，点击直达完整笔记工作区。'
          }
        ]
      },
      cards: [obsidianCard]
    };

    const obsidianPluginWithCard: ResolvedPlugin = {
      ...SAMPLE_OBSIDIAN_PLUGIN,
      cardCount: 1,
      manifest: {
        ...SAMPLE_OBSIDIAN_PLUGIN.manifest,
        slots: {
          ...SAMPLE_OBSIDIAN_PLUGIN.manifest.slots,
          bentoCards: obsidianPack.manifest.cards
        }
      }
    };

    const { container } = render(
      <DeepCabinDrawer
        pack={obsidianPack}
        plugin={obsidianPluginWithCard}
        allPacks={[obsidianPack]}
        onClose={vi.fn()}
        onSwitchPack={vi.fn()}
        onToggleItem={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(container.querySelector('.cabin-workspace-frame')).not.toBeNull();
    });
    expect(container.querySelector('.cabin-summary-link')).toBeNull();
    expect(container.querySelector('.cabin-cards')).toBeNull();
    expect(screen.queryByText(/摘要卡片/)).toBeNull();
    expect(screen.queryByText('点击进入笔记库')).toBeNull();

    cleanup();

    const fullScreen = render(
      <PluginWorkspaceHost
        plugin={obsidianPluginWithCard}
        pack={obsidianPack}
        variant="cabin"
        toolsPopoverId="obs-tools"
      />
    );

    await waitFor(() => {
      expect(fullScreen.container.querySelector('#obs-tools')).not.toBeNull();
    });
    expect(screen.queryByRole('tab', { name: /摘要卡片/ })).toBeNull();
    expect(fullScreen.container.querySelector('.cz-plugin-cards-view')).toBeNull();
  });
});
