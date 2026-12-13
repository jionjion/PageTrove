// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { browser } from 'wxt/browser';
import { Button } from 'antd';
import { ThemeColorSettings } from '@/components/ThemeColorSettings';
import { notifyLocalThemeChange, ThemeRoot } from '@/components/ThemeRoot';
import { saveSettings } from '@/services/settings-store';
import { getThemeIconPaths, registerActionThemeIconSync } from '@/services/theme-icon';
import {
  applyDocumentTheme,
  getBrandTheme,
  getThemePalette,
  readCachedThemeColor,
  THEME_CACHE_STORAGE_KEY,
  THEME_PALETTES,
} from '@/theme/brand';
import { DEFAULT_THEME_COLOR, THEME_COLOR_IDS } from '@/types/settings';

describe('主题色令牌与切换组件', () => {
  beforeEach(() => {
    fakeBrowser.reset();
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    document.head.querySelectorAll('link[rel="icon"]').forEach((node) => node.remove());
  });

  afterEach(() => {
    cleanup();
  });

  it('六套东方书卷主题色覆盖全部标识且色值互斥', () => {
    expect(THEME_PALETTES.map((p) => p.id)).toEqual([...THEME_COLOR_IDS]);
    const primaries = new Set(THEME_PALETTES.map((p) => p.primary));
    expect(primaries.size).toBe(THEME_COLOR_IDS.length);

    // 默认墨青与非法输入回退一致
    expect(getThemePalette(DEFAULT_THEME_COLOR).primary).toBe('#0d9488');
    expect(getThemePalette('neon-purple').id).toBe('teal');
    expect(getBrandTheme('blue').token?.colorPrimary).toBe('#2b6cb0');
  });

  it('同步读写首屏缓存、页面 Favicon 与 html[data-theme]', () => {
    expect(readCachedThemeColor()).toBe('teal');

    applyDocumentTheme('crimson');
    expect(document.documentElement.dataset.theme).toBe('crimson');
    expect(localStorage.getItem(THEME_CACHE_STORAGE_KEY)).toBe('crimson');
    expect(readCachedThemeColor()).toBe('crimson');
    expect(
      document.head
        .querySelector<HTMLLinkElement>('link[rel="icon"]')
        ?.getAttribute('href'),
    ).toBe('/icon/crimson/32.png');

    applyDocumentTheme('teal');
    expect(
      document.head
        .querySelector<HTMLLinkElement>('link[rel="icon"]')
        ?.getAttribute('href'),
    ).toBe('/icon/32.png');

    localStorage.setItem(THEME_CACHE_STORAGE_KEY, 'corrupted');
    expect(readCachedThemeColor()).toBe('teal');
  });

  it('六色静态图标文件齐全，且后台监听自动同步工具栏图标', async () => {
    for (const id of THEME_COLOR_IDS) {
      const paths = getThemeIconPaths(id);
      for (const size of [16, 32, 48, 128] as const) {
        expect(existsSync(`public${paths[size]}`), `public${paths[size]}`).toBe(true);
      }
    }
    expect(getThemeIconPaths('unknown')).toEqual(getThemeIconPaths('teal'));

    const setIconSpy = vi
      .spyOn(browser.action, 'setIcon')
      .mockResolvedValue(undefined as never);

    await saveSettings({ themeColor: 'amber' });
    const dispose = registerActionThemeIconSync();
    try {
      await waitFor(() => {
        expect(setIconSpy).toHaveBeenCalledWith({
          path: getThemeIconPaths('amber'),
        });
      });

      setIconSpy.mockClear();
      await saveSettings({ themeColor: 'ink' });
      await waitFor(() => {
        expect(setIconSpy).toHaveBeenCalledWith({
          path: getThemeIconPaths('ink'),
        });
      });
    } finally {
      dispose();
      setIconSpy.mockRestore();
    }
  });

  it('ThemeColorSettings 渲染全部色卡并触发无障碍单选切换', () => {
    const onChange = vi.fn();
    render(<ThemeColorSettings value="teal" onChange={onChange} />);

    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(THEME_COLOR_IDS.length);
    expect(
      screen
        .getByRole('radio', { name: '墨青（清润翡翠）' })
        .getAttribute('aria-checked'),
    ).toBe('true');

    fireEvent.click(screen.getByRole('radio', { name: '琥珀（古籍茶褐）' }));
    expect(onChange).toHaveBeenCalledWith('amber');
  });

  it('ThemeRoot 响应本机即时切换与跨页 storage 变更', async () => {
    await saveSettings({ themeColor: 'bamboo' });

    render(
      <ThemeRoot>
        <Button type="primary">测试按钮</Button>
      </ThemeRoot>,
    );

    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('bamboo');
    });

    notifyLocalThemeChange('ink');
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('ink');
    });

    await saveSettings({ themeColor: 'blue' });
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe('blue');
      expect(readCachedThemeColor()).toBe('blue');
    });
  });
});
