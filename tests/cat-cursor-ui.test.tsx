import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DEFAULT_CAT_CURSOR_PREFERENCES } from '../core/schema/weather.js';
import { ThemeProvider } from '../core/theme-runtime/index.js';
import { CatCursorSettingsSection } from '../core/web/src/components/cat-cursor/CatCursorSettingsSection.js';
import { subscribeCatSynergy } from '../core/web/src/components/cat-cursor/catSynergy.js';
import { CatCursorOverlay } from '../core/web/src/components/cat-cursor/CatCursorOverlay.js';

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove('cz-cat-hide-cursor');
});

describe('Cat Cursor UI components', () => {
  it('renders settings controls and emits preference patches on user actions', () => {
    const onChange = vi.fn();
    render(
      <CatCursorSettingsSection
        preferences={{ ...DEFAULT_CAT_CURSOR_PREFERENCES }}
        onChange={onChange}
      />
    );

    expect(screen.getByText('桌面猫鼠标')).toBeTruthy();
    expect(screen.getByRole('radio', { name: '黑猫' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: '布偶猫' })).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: '布偶猫' }));
    expect(onChange).toHaveBeenCalledWith({ coat: 'ragdoll' });

    fireEvent.click(screen.getByRole('radio', { name: '红色激光笔' }));
    expect(onChange).toHaveBeenCalledWith({ pointerMode: 'laser' });

    fireEvent.click(screen.getByRole('switch', { name: '开启或关闭桌面猫鼠标' }));
    expect(onChange).toHaveBeenCalledWith({ enabled: false });
  });

  it('previews the selected coat and plays the three quick actions without changing preferences', () => {
    const onChange = vi.fn();
    const reactToCat = vi.fn();
    const unsubscribe = subscribeCatSynergy(reactToCat);
    try {
      const prefs = { ...DEFAULT_CAT_CURSOR_PREFERENCES, coat: 'black-tabby' as const };
      const { rerender } = render(<CatCursorSettingsSection preferences={prefs} onChange={onChange} compact />);
      const grid = screen.getByRole('radiogroup', { name: '选择猫咪毛色' });
      expect(grid.querySelectorAll('canvas')).toHaveLength(12);
      expect(screen.getByText('Black Tabby')).toBeTruthy();
      for (const name of ['摸摸头', '喂小鱼干', '喵一声']) {
        fireEvent.click(screen.getByRole('button', { name }));
      }
      expect(reactToCat.mock.calls.map(([event]) => event.type)).toEqual([
        'pet-now', 'drop-treat', 'test-meow'
      ]);
      expect(onChange).not.toHaveBeenCalled();
      rerender(<CatCursorSettingsSection preferences={{ ...prefs, coat: 'calico' }} onChange={onChange} />);
      expect(screen.getByText('Calico')).toBeTruthy();
      expect(screen.getByRole('radio', { name: '三花猫' }).getAttribute('aria-checked')).toBe('true');
      rerender(<CatCursorSettingsSection preferences={{ ...prefs, enabled: false }} onChange={onChange} />);
      expect(screen.getByTestId('cat-cursor-settings').querySelector('canvas')).toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it('reveals volume slider when offline cat sounds are enabled', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <CatCursorSettingsSection
        preferences={{ ...DEFAULT_CAT_CURSOR_PREFERENCES, soundEnabled: false }}
        onChange={onChange}
      />
    );
    expect(screen.queryByLabelText('音量')).toBeNull();

    rerender(
      <CatCursorSettingsSection
        preferences={{ ...DEFAULT_CAT_CURSOR_PREFERENCES, soundEnabled: true, soundVolume: 0.7 }}
        onChange={onChange}
      />
    );
    const slider = screen.getByLabelText('音量') as HTMLInputElement;
    expect(slider.value).toBe('70');
  });

  it('mounts overlay canvas only when enabled on desktop and manages cursor-hide class', () => {
    const { rerender } = render(
      <ThemeProvider colorMode="light">
        <CatCursorOverlay
          preferences={{ ...DEFAULT_CAT_CURSOR_PREFERENCES, pointerMode: 'laser' }}
        />
      </ThemeProvider>
    );

    expect(screen.getByTestId('cat-cursor-overlay')).toBeTruthy();
    expect(document.documentElement.classList.contains('cz-cat-hide-cursor')).toBe(true);

    rerender(
      <ThemeProvider colorMode="light">
        <CatCursorOverlay
          preferences={{ ...DEFAULT_CAT_CURSOR_PREFERENCES, pointerMode: 'laser' }}
          disabled
        />
      </ThemeProvider>
    );
    expect(screen.queryByTestId('cat-cursor-overlay')).toBeNull();
    expect(document.documentElement.classList.contains('cz-cat-hide-cursor')).toBe(false);
  });
});
