// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GalleryShelfMold } from '../core/molds/GalleryShelfMold.js';
import {
  GalleryShelfPayloadSchema,
  type GalleryShelfPayload
} from '../core/schema/index.js';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('BookmarkCollectionView UI (core-reading-digest 收藏夹)', () => {
  it('renders bookmark mode without todo copy, fetches link preview, saves link & image-text clips, filters by type/tag, and opens detail lightbox', async () => {
    const onMutateCard = vi.fn().mockResolvedValue(undefined);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input) === '/api/bookmarks/preview') {
        return new Response(
          JSON.stringify({
            ok: true,
            url: 'https://lawsofux.com/',
            title: 'Laws of UX',
            description: '交互设计心理学原则合集',
            siteName: 'lawsofux.com',
            coverUrl: 'https://lawsofux.com/og.png'
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });

    const emptyData: GalleryShelfPayload = { title: '收藏夹', columns: 2, items: [] };
    const { rerender } = render(
      <GalleryShelfMold
        packId="core-reading-digest"
        cardId="daily-picks"
        cardTitle="收藏夹"
        data={emptyData}
        compact={false}
        onMutateCard={onMutateCard}
      />
    );

    // Zero Todo-list wording
    expect(screen.queryByText(/添加待办/)).not.toBeInTheDocument();
    expect(screen.getByText(/收藏夹还是空的/)).toBeInTheDocument();

    // Create external link bookmark with automatic metadata fetch; optional fields hidden by default
    fireEvent.click(screen.getByRole('button', { name: '收藏第一个网页链接' }));
    expect(screen.getByLabelText('外部链接 URL *')).toBeInTheDocument();
    expect(screen.queryByLabelText('标题')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('来源 / 站点 / 作者')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('简介 / 收藏理由')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('标签')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('分组 / 状态')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '快捷分类选择' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('外部链接 URL *'), {
      target: { value: 'https://lawsofux.com/' }
    });
    fireEvent.click(screen.getByRole('button', { name: '识别网页' }));

    await waitFor(() => {
      expect(screen.getByText(/已自动识别「Laws of UX」/)).toBeInTheDocument();
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/bookmarks/preview',
      expect.objectContaining({ method: 'POST' })
    );
    // Optional fields stay collapsed until expanded, with filled-count badge shown
    expect(screen.queryByLabelText('标题')).not.toBeInTheDocument();
    const toggleBtn = screen.getByRole('button', { name: /展开选填项/ });
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    expect(within(toggleBtn).getByText('已填 4 项')).toBeInTheDocument();

    fireEvent.click(toggleBtn);
    expect(screen.getByLabelText('标题')).toHaveValue('Laws of UX');
    fireEvent.change(screen.getByLabelText('标签'), { target: { value: '设计 灵感' } });
    fireEvent.click(screen.getByRole('button', { name: '存入收藏夹' }));

    await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
    const savedLinkPayload = GalleryShelfPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
    expect(savedLinkPayload.items).toHaveLength(1);
    expect(savedLinkPayload.items[0]).toMatchObject({
      kind: 'link',
      title: 'Laws of UX',
      url: 'https://lawsofux.com/',
      subtitle: 'lawsofux.com',
      coverUrl: 'https://lawsofux.com/og.png',
      tags: ['设计', '灵感']
    });

    // Re-render with both a link item and an image+text item
    const populated: GalleryShelfPayload = {
      title: '收藏夹',
      columns: 2,
      items: [
        savedLinkPayload.items[0],
        {
          id: 'clip-img-1',
          kind: 'image',
          title: '工作台配色灵感图',
          subtitle: '截图收藏',
          status: '灵感参考',
          coverUrl: '/api/card-assets/clip-0123456789abcdef.png',
          images: ['/api/card-assets/clip-0123456789abcdef.png'],
          comment: '暖白底色搭配青绿点缀，层次很通透。',
          tags: ['配色'],
          savedAt: '2026-12-31'
        }
      ]
    };

    rerender(
      <GalleryShelfMold
        packId="core-reading-digest"
        cardId="daily-picks"
        cardTitle="收藏夹"
        data={populated}
        compact={false}
        onMutateCard={onMutateCard}
      />
    );

    // Link opens in new tab
    const externalAnchor = screen.getByRole('link', { name: 'Laws of UX' });
    expect(externalAnchor).toHaveAttribute('href', 'https://lawsofux.com/');
    expect(externalAnchor).toHaveAttribute('target', '_blank');

    // Type filter: switch to 图文
    fireEvent.click(screen.getByRole('tab', { name: /图文/ }));
    expect(screen.queryByText('Laws of UX')).not.toBeInTheDocument();
    expect(screen.getByText('工作台配色灵感图')).toBeInTheDocument();

    // Open image lightbox detail modal
    fireEvent.click(screen.getByRole('button', { name: /查看大图与详情：工作台配色灵感图/ }));
    const dialog = screen.getByRole('dialog', { name: '收藏详情：工作台配色灵感图' });
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByText('暖白底色搭配青绿点缀，层次很通透。')).toBeInTheDocument();

    // Escape closes detail dialog
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '收藏详情：工作台配色灵感图' })).not.toBeInTheDocument();
    });
  });

  it('supports uploading/adding image+text clips in 图文收藏 mode', async () => {
    const onMutateCard = vi.fn().mockResolvedValue(undefined);
    const data: GalleryShelfPayload = { title: '收藏夹', columns: 2, items: [] };

    render(
      <GalleryShelfMold
        packId="core-reading-digest"
        cardId="daily-picks"
        cardTitle="收藏夹"
        data={data}
        compact={false}
        onMutateCard={onMutateCard}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '收藏图文' }));
    // Optional fields hidden by default in 图文收藏 mode
    expect(screen.getByLabelText('外部图片链接')).toBeInTheDocument();
    expect(screen.queryByLabelText('标题')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('配文 / 灵感笔记')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('来源链接（可选）')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('外部图片链接'), {
      target: { value: 'https://example.com/moodboard.webp' }
    });
    fireEvent.click(screen.getByRole('button', { name: '添加图片' }));

    // Expand optional fields to fill title, caption, and tags
    fireEvent.click(screen.getByRole('button', { name: /展开选填项/ }));
    fireEvent.change(screen.getByLabelText('标题'), {
      target: { value: '杂志风网格排版参考' }
    });
    fireEvent.change(screen.getByLabelText('配文 / 灵感笔记'), {
      target: { value: '留白比例和暖纸张质感很舒服，适合卡片详情页参考。' }
    });
    fireEvent.change(screen.getByLabelText('标签'), {
      target: { value: '排版 视觉' }
    });
    fireEvent.click(screen.getByRole('button', { name: '存入收藏夹' }));

    await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
    const saved = GalleryShelfPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
    expect(saved.items[0]).toMatchObject({
      kind: 'image',
      title: '杂志风网格排版参考',
      coverUrl: 'https://example.com/moodboard.webp',
      images: ['https://example.com/moodboard.webp'],
      comment: '留白比例和暖纸张质感很舒服，适合卡片详情页参考。',
      tags: ['排版', '视觉']
    });
  });

  it('shows only required excerpt field by default in 文字摘录 mode and allows direct save without expanding', async () => {
    const onMutateCard = vi.fn().mockResolvedValue(undefined);
    const data: GalleryShelfPayload = { title: '收藏夹', columns: 2, items: [] };

    render(
      <GalleryShelfMold
        packId="core-reading-digest"
        cardId="daily-picks"
        cardTitle="收藏夹"
        data={data}
        compact={false}
        onMutateCard={onMutateCard}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '记一段摘录' }));
    expect(screen.getByLabelText('摘录 / 文字内容 *')).toBeInTheDocument();
    expect(screen.queryByLabelText('标题')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('来源 / 站点 / 作者')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('来源链接（可选）')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('标签')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('分组 / 状态')).not.toBeInTheDocument();

    // Expand then collapse verifies toggling back cleanly hides optional fields
    fireEvent.click(screen.getByRole('button', { name: /展开选填项/ }));
    expect(screen.getByLabelText('标题')).toBeInTheDocument();
    expect(screen.getByLabelText('来源链接（可选）')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /收起选填项/ }));
    expect(screen.queryByLabelText('标题')).not.toBeInTheDocument();

    // Save directly using only the required field
    fireEvent.change(screen.getByLabelText('摘录 / 文字内容 *'), {
      target: { value: '好的界面首先隐藏复杂性，只在需要时呈现。' }
    });
    fireEvent.click(screen.getByRole('button', { name: '存入收藏夹' }));

    await waitFor(() => expect(onMutateCard).toHaveBeenCalledTimes(1));
    const saved = GalleryShelfPayloadSchema.parse(onMutateCard.mock.calls[0][3]);
    expect(saved.items[0]).toMatchObject({
      kind: 'note',
      title: '好的界面首先隐藏复杂性，只在需要时呈现。',
      comment: '好的界面首先隐藏复杂性，只在需要时呈现。',
      status: '常用'
    });
  });

  it('renders compact Bento home preview with direct external link jump', () => {
    const data: GalleryShelfPayload = {
      title: '收藏夹',
      columns: 2,
      items: [
        {
          id: 'bm-home-1',
          kind: 'link',
          title: 'MDN Web Docs',
          subtitle: 'developer.mozilla.org',
          url: 'https://developer.mozilla.org/zh-CN/',
          status: '常用',
          tags: ['文档']
        }
      ]
    };

    render(
      <GalleryShelfMold
        packId="core-reading-digest"
        cardId="daily-picks"
        cardTitle="收藏夹"
        data={data}
        compact={true}
      />
    );

    expect(screen.getByText('MDN Web Docs')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: '打开外部链接：MDN Web Docs' });
    expect(link).toHaveAttribute('href', 'https://developer.mozilla.org/zh-CN/');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('uses compact responsive auto-fill grid by default and toggles cleanly to compact list view', () => {
    const onMutateCard = vi.fn().mockResolvedValue(undefined);
    const data: GalleryShelfPayload = {
      title: '收藏夹',
      columns: 2,
      items: [
        {
          id: 'clip-1',
          kind: 'image',
          title: '图文收藏 · 12-31',
          status: '常用',
          coverUrl: '/api/card-assets/clip-0123456789abcdef.png',
          images: ['/api/card-assets/clip-0123456789abcdef.png'],
          tags: ['参考'],
          savedAt: '2026-12-31'
        },
        {
          id: 'bm-1',
          kind: 'link',
          title: 'x.com',
          subtitle: 'x.com',
          url: 'https://x.com/home',
          status: '常用',
          tags: [],
          savedAt: '2026-12-31'
        }
      ]
    };

    const { container } = render(
      <GalleryShelfMold
        packId="core-reading-digest"
        cardId="daily-picks"
        cardTitle="收藏夹"
        data={data}
        compact={false}
        onMutateCard={onMutateCard}
      />
    );

    const root = container.querySelector('.cz-bm-mold');
    expect(root).toHaveAttribute('data-view-mode', 'grid');

    const grid = container.querySelector('.cz-bm-grid') as HTMLElement | null;
    expect(grid).not.toBeNull();
    // Should NOT hardcode 2-column inline grid that stretches items across half the screen
    expect(grid?.style.gridTemplateColumns).toBe('');

    // Switch to compact list view
    const listBtn = screen.getByRole('button', { name: '紧凑列表视图' });
    fireEvent.click(listBtn);
    expect(root).toHaveAttribute('data-view-mode', 'list');
    expect(window.localStorage.getItem('czero.bookmarks.viewMode')).toBe('list');
    expect(container.querySelector('.cz-bm-list')).not.toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);

    // Lightbox still works from compact list row thumbnail
    fireEvent.click(screen.getByRole('button', { name: /查看大图与详情：图文收藏 · 12-31/ }));
    expect(screen.getByRole('dialog', { name: '收藏详情：图文收藏 · 12-31' })).toBeInTheDocument();
  });
});
