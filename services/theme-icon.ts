import { browser } from 'wxt/browser';
import { decodeSettings, getSettings } from '@/services/settings-store';
import { DEFAULT_THEME_COLOR, isThemeColorId, type ThemeColorId } from '@/types/settings';

export type ActionIconPathMap = Record<16 | 32 | 48 | 128, string>;

/** 返回指定主题色对应的扩展图标路径表（默认墨青复用 /icon/*）。 */
export function getThemeIconPaths(
  themeColor: unknown = DEFAULT_THEME_COLOR,
): ActionIconPathMap {
  const safeId: ThemeColorId = isThemeColorId(themeColor)
    ? themeColor
    : DEFAULT_THEME_COLOR;
  const prefix = safeId === DEFAULT_THEME_COLOR ? '/icon' : `/icon/${safeId}`;
  return {
    16: `${prefix}/16.png`,
    32: `${prefix}/32.png`,
    48: `${prefix}/48.png`,
    128: `${prefix}/128.png`,
  };
}

/** 更新浏览器工具栏扩展图标（chrome://extensions 与原生侧栏外框仍由浏览器读取 manifest 静态图标）。 */
export async function applyActionThemeIcon(themeColor: unknown): Promise<void> {
  if (!browser.action?.setIcon) return;
  try {
    await browser.action.setIcon({ path: getThemeIconPaths(themeColor) });
  } catch {
    // 非扩展上下文或测试环境未提供 setIcon 时静默忽略。
  }
}

/** 读取本地已存主题色并同步到浏览器工具栏图标。 */
export async function syncActionThemeIconFromStorage(): Promise<void> {
  try {
    const settings = await getSettings();
    await applyActionThemeIcon(settings.themeColor);
  } catch {
    await applyActionThemeIcon(DEFAULT_THEME_COLOR);
  }
}

/** 在 background 中注册启动恢复与 storage 变更图标联动。 */
export function registerActionThemeIconSync(): () => void {
  void syncActionThemeIconFromStorage();

  const onStartup = () => {
    void syncActionThemeIconFromStorage();
  };

  const onStorageChanged = (
    changes: Record<string, Browser.storage.StorageChange>,
    areaName: string,
  ) => {
    if (areaName !== 'local' || !changes.settings) return;
    const next = decodeSettings(changes.settings.newValue).themeColor;
    void applyActionThemeIcon(next);
  };

  browser.runtime.onStartup.addListener(onStartup);
  browser.storage.onChanged.addListener(onStorageChanged);
  return () => {
    browser.runtime.onStartup.removeListener(onStartup);
    browser.storage.onChanged.removeListener(onStorageChanged);
  };
}
