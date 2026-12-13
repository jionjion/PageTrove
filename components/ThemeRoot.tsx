import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { App as AntApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { browser } from 'wxt/browser';
import { decodeSettings, getSettings } from '@/services/settings-store';
import { applyActionThemeIcon } from '@/services/theme-icon';
import { applyDocumentTheme, getBrandTheme, readCachedThemeColor } from '@/theme/brand';
import { isThemeColorId, type ThemeColorId } from '@/types/settings';

const THEME_PREVIEW_EVENT = 'pagetrove:theme-change';

/** 在本窗口内即时广播主题色变更，并同步更新浏览器工具栏图标。 */
export function notifyLocalThemeChange(themeColor: ThemeColorId): void {
  applyDocumentTheme(themeColor);
  void applyActionThemeIcon(themeColor);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<ThemeColorId>(THEME_PREVIEW_EVENT, { detail: themeColor }),
    );
  }
}

/**
 * 统一主题根容器：侧边栏与设置页共用。
 * - 首帧通过 localStorage 同步应用 data-theme 与 antd 令牌，避免闪烁；
 * - 挂载后与 storage.local 对齐，并监听跨页面设置变更实时换肤。
 */
export function ThemeRoot({ children }: { children: ReactNode }) {
  const [themeColor, setThemeColor] = useState<ThemeColorId>(() => {
    const cached = readCachedThemeColor();
    applyDocumentTheme(cached);
    return cached;
  });

  useEffect(() => {
    let cancelled = false;
    void getSettings()
      .then((loaded) => {
        if (cancelled) return;
        applyDocumentTheme(loaded.themeColor);
        setThemeColor(loaded.themeColor);
      })
      .catch(() => {});

    const handleStorageChanged = (
      changes: Record<string, Browser.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local' || !changes.settings) return;
      const next = decodeSettings(changes.settings.newValue).themeColor;
      applyDocumentTheme(next);
      setThemeColor(next);
    };

    const handleLocalPreview = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!isThemeColorId(detail)) return;
      applyDocumentTheme(detail);
      setThemeColor(detail);
    };

    browser.storage.onChanged.addListener(handleStorageChanged);
    window.addEventListener(THEME_PREVIEW_EVENT, handleLocalPreview);
    return () => {
      cancelled = true;
      browser.storage.onChanged.removeListener(handleStorageChanged);
      window.removeEventListener(THEME_PREVIEW_EVENT, handleLocalPreview);
    };
  }, []);

  const themeConfig = useMemo(() => getBrandTheme(themeColor), [themeColor]);

  return (
    <ConfigProvider locale={zhCN} theme={themeConfig}>
      <AntApp>{children}</AntApp>
    </ConfigProvider>
  );
}
