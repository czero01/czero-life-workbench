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

    // Create external link bookmark with automatic metadata fetch
    fireEvent.click(screen.getByRole('button', { name: '收藏第一个网页链接' }));
    fireEvent.change(screen.getByLabelText('外部链接 URL *'), {
      target: { value: 'https://lawsofux.com/' }
    });
    fireEvent.click(screen.getByRole('button', { name: '识别网页' }));

    await waitFor(() => {
      expect(screen.getByLabelText('标题')).toHaveValue('Laws of UX');
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/bookmarks/preview',
      expect.objectContaining({ method: 'POST' })
    );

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
    fireEvent.change(screen.getByLabelText('外部图片链接'), {
      target: { value: 'https://example.com/moodboard.webp' }
    });
    fireEvent.click(screen.getByRole('button', { name: '添加图片' }));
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
});
