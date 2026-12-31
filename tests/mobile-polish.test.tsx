// @vitest-environment jsdom
import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ChecklistCardMold } from '../core/molds/ChecklistCardMold.js';
import { MarkdownNoteMold } from '../core/molds/MarkdownNoteMold.js';
import { MemoCardMold } from '../core/molds/MemoCardMold.js';
import { toMobileQuickPlaceholder } from '../core/molds/types.js';
import { DeepCabinDrawer } from '../core/web/src/components/DeepCabinDrawer.js';
import type { ResolvedPack } from '../core/schema/workbench.js';

function mockMobileMatchMedia(isMobile: boolean) {
  const original = window.matchMedia;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: isMobile && query.includes('max-width: 720px'),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false)
    }))
  });
  return () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: original
    });
  };
}

describe('Mobile UI 4-point polish regressions', () => {
  afterEach(() => {
    cleanup();
  });

  it('condenses desktop quick-input placeholders for narrow mobile cards', () => {
    expect(toMobileQuickPlaceholder('+ 记一条灵感，回车保存…')).toBe('记一条灵感…');
    expect(toMobileQuickPlaceholder('+ 添加待办，回车保存…')).toBe('添加待办…');
    expect(toMobileQuickPlaceholder('+ 记一笔花销或备注（如 买菜 48 元），回车保存…')).toBe(
      '记一笔花销或备注…'
    );
  });

  it('uses compact placeholders and short submit labels on mobile across inbox, todo, and memo cards', () => {
    const restore = mockMobileMatchMedia(true);
    try {
      const mutate = vi.fn().mockResolvedValue(undefined);
      render(
        <>
          <MarkdownNoteMold
            packId="core-inbox"
            cardId="quick-inbox"
            data={{ title: '灵感记录', content: '', tags: [] }}
            compact={false}
            onMutateCard={mutate}
          />
          <ChecklistCardMold
            packId="core-focus"
            cardId="today-top3"
            data={{
              showProgress: true,
              groups: [{ id: 'todo', label: '待办', items: [] }]
            }}
            compact={false}
            onMutateCard={mutate}
          />
          <MemoCardMold
            packId="core-memo"
            cardId="memo-list"
            data={{ items: [] }}
            compact
            onMutateCard={mutate}
          />
        </>
      );

      expect(screen.getByPlaceholderText('记一条灵感…')).toBeTruthy();
      expect(screen.getByRole('button', { name: '保存速记' }).textContent?.trim()).toBe('记下');

      expect(screen.getByPlaceholderText('添加待办…')).toBeTruthy();
      expect(screen.getByRole('button', { name: '保存待办' }).textContent?.trim()).toBe('添加');

      expect(screen.getByPlaceholderText('记一条备忘…')).toBeTruthy();
      expect(screen.getByRole('button', { name: '保存备忘' }).textContent?.trim()).toBe('速记');
    } finally {
      restore();
    }
  });

  it('preserves full desktop placeholders and labels when viewport > 720px', () => {
    const restore = mockMobileMatchMedia(false);
    try {
      const mutate = vi.fn().mockResolvedValue(undefined);
      render(
        <>
          <MarkdownNoteMold
            packId="core-inbox"
            cardId="quick-inbox"
            data={{ title: '灵感记录', content: '', tags: [] }}
            compact={false}
            onMutateCard={mutate}
          />
          <MemoCardMold
            packId="core-memo"
            cardId="memo-list"
            data={{ items: [] }}
            compact
            onMutateCard={mutate}
          />
        </>
      );

      expect(screen.getByPlaceholderText('+ 记一条灵感，回车保存…')).toBeTruthy();
      expect(screen.getByRole('button', { name: '保存速记' }).textContent?.trim()).toBe('记一条灵感');
      expect(screen.getByPlaceholderText('随手记一条备忘，回车保存…')).toBeTruthy();
    } finally {
      restore();
    }
  });

  it('groups drawer trailing window controls in .cabin-tools-end and shortens search placeholder on mobile', () => {
    const restore = mockMobileMatchMedia(true);
    try {
      const pack: ResolvedPack = {
        source: 'core',
        manifest: {
          schemaVersion: '2.0.0',
          id: 'core-inbox',
          name: '灵感记录',
          icon: 'sparkles',
          accentToken: 'plum',
          description: '随时记下想法',
          category: 'core',
          cards: [
            {
              id: 'quick-inbox',
              title: '灵感记录',
              mold: 'markdown-note',
              dataFile: 'quick-inbox.md',
              defaultSize: '2x1'
            }
          ]
        },
        cards: [
          {
            id: 'quick-inbox',
            title: '灵感记录',
            mold: 'markdown-note',
            dataFile: 'quick-inbox.md',
            defaultSize: '2x1',
            data: { title: '灵感记录', content: '', tags: [] }
          }
        ]
      };

      const { container } = render(
        <DeepCabinDrawer
          pack={pack}
          allPacks={[pack]}
          onClose={vi.fn()}
          onSwitchPack={vi.fn()}
          onToggleItem={vi.fn()}
        />
      );

      const tools = container.querySelector('header.cabin-tools');
      expect(tools?.querySelector('.cabin-tools-end .cabin-close')).toBeTruthy();
      expect(screen.getByPlaceholderText('搜索板块')).toBeTruthy();
    } finally {
      restore();
    }
  });

  it('keeps mobile CSS guardrails for quicksubmit auto width, two-row drawer toolbar, and topbar brand fit', () => {
    const mobileCabinsCss = fs.readFileSync(
      path.resolve(process.cwd(), 'core/web/src/styles/mobile-cabins.css'),
      'utf8'
    );
    const cabinDrawerCss = fs.readFileSync(
      path.resolve(process.cwd(), 'core/web/src/styles/cabin-drawer.css'),
      'utf8'
    );

    expect(mobileCabinsCss).not.toMatch(/\.cz-mold-quicksubmit\s*\{\s*width:\s*34px/);
    expect(mobileCabinsCss).toMatch(/\.cz-mold-quicksubmit\s*\{[^}]*width:\s*auto/);
    expect(mobileCabinsCss).toMatch(/@media\s*\(max-width:\s*520px\)\s*\{[\s\S]*?\.cz-desk-layout:not\(\[data-cabin="desk"\]\)\s*\.brand span\s*\{\s*display:\s*none;\s*\}/);
    expect(mobileCabinsCss).toMatch(/\.cz-memo-card-quick-input::placeholder\s*\{[^}]*font-size:\s*13px/);
    expect(cabinDrawerCss).toMatch(/@media\s*\(max-width:\s*720px\)\s*\{[\s\S]*?\.cabin-tools[\s\S]*?display:\s*grid;/);
  });
});
