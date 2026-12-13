import type { ThemeConfig } from 'antd';
import { DEFAULT_THEME_COLOR, isThemeColorId, type ThemeColorId } from '@/types/settings';

/** 单套主题色完整令牌：同时驱动 antd ConfigProvider、CSS 变量与页面内反馈。 */
export interface ThemePalette {
  id: ThemeColorId;
  name: string;
  subtitle: string;
  primary: string;
  primaryDeep: string;
  primarySoft: string;
  secondary: string;
  secondarySoft: string;
  accentDot: string;
  tint1: string;
  tint2: string;
  tint3: string;
  tintBorder: string;
  artLine: string;
  artDot: string;
  shadowRgb: string;
  gradient: string;
  gradientHover: string;
  titleGradient: string;
  bubbleGradient: string;
}

/**
 * 东方书卷六色系：低饱和纸墨调性，搭配统一的暖纸底（#f7f6f3）与鎏金书签点缀（#faad14）。
 * 默认墨青（teal）与历史基线色值保持完全一致。
 */
export const THEME_PALETTES: readonly ThemePalette[] = [
  {
    id: 'teal',
    name: '墨青',
    subtitle: '清润翡翠',
    primary: '#0d9488',
    primaryDeep: '#0f766e',
    primarySoft: '#2dd4bf',
    secondary: '#059669',
    secondarySoft: '#34d399',
    accentDot: '#13c2c2',
    tint1: '#f0fdfa',
    tint2: '#99f6e4',
    tint3: '#5eead4',
    tintBorder: '#ccfbf1',
    artLine: '#d5efe9',
    artDot: '#6ee7b7',
    shadowRgb: '15, 118, 110',
    gradient: 'linear-gradient(120deg, #0e7490 15%, #0f766e 55%, #047857 100%)',
    gradientHover: 'linear-gradient(120deg, #0891b2 15%, #14b8a6 55%, #10b981 100%)',
    titleGradient: 'linear-gradient(120deg, #0f766e 15%, #0d9488 55%, #059669 100%)',
    bubbleGradient: 'linear-gradient(135deg, #0d9488 10%, #059669 100%)',
  },
  {
    id: 'blue',
    name: '霁蓝',
    subtitle: '钢笔蓝墨',
    primary: '#2b6cb0',
    primaryDeep: '#1e4e8c',
    primarySoft: '#63b3ed',
    secondary: '#2c5282',
    secondarySoft: '#90cdf4',
    accentDot: '#3182ce',
    tint1: '#f2f7fc',
    tint2: '#bee3f8',
    tint3: '#90cdf4',
    tintBorder: '#d6e8f8',
    artLine: '#dce7f2',
    artDot: '#90cdf4',
    shadowRgb: '30, 78, 140',
    gradient: 'linear-gradient(120deg, #1e4e8c 15%, #2b6cb0 55%, #244775 100%)',
    gradientHover: 'linear-gradient(120deg, #2b6cb0 15%, #3182ce 55%, #2b6cb0 100%)',
    titleGradient: 'linear-gradient(120deg, #1e4e8c 15%, #2b6cb0 55%, #2c5282 100%)',
    bubbleGradient: 'linear-gradient(135deg, #2b6cb0 10%, #1e4e8c 100%)',
  },
  {
    id: 'bamboo',
    name: '竹青',
    subtitle: '修竹苍翠',
    primary: '#3d7a5a',
    primaryDeep: '#2d5e45',
    primarySoft: '#68a885',
    secondary: '#4d7c3f',
    secondarySoft: '#86c29c',
    accentDot: '#52946e',
    tint1: '#f2f8f4',
    tint2: '#c2e2ce',
    tint3: '#8fc7a6',
    tintBorder: '#d5ebe0',
    artLine: '#dbe9e0',
    artDot: '#a3d4b5',
    shadowRgb: '45, 94, 69',
    gradient: 'linear-gradient(120deg, #2d5e45 15%, #3d7a5a 55%, #3a6b42 100%)',
    gradientHover: 'linear-gradient(120deg, #387355 15%, #4b8f6b 55%, #488051 100%)',
    titleGradient: 'linear-gradient(120deg, #2d5e45 15%, #3d7a5a 55%, #4d7c3f 100%)',
    bubbleGradient: 'linear-gradient(135deg, #3d7a5a 10%, #2d5e45 100%)',
  },
  {
    id: 'amber',
    name: '琥珀',
    subtitle: '古籍茶褐',
    primary: '#b4621b',
    primaryDeep: '#8f4b12',
    primarySoft: '#de9248',
    secondary: '#9c5118',
    secondarySoft: '#eba865',
    accentDot: '#c97728',
    tint1: '#fdf7f0',
    tint2: '#f5d8b8',
    tint3: '#eab985',
    tintBorder: '#f2e2ce',
    artLine: '#ede1d3',
    artDot: '#eec293',
    shadowRgb: '143, 75, 18',
    gradient: 'linear-gradient(120deg, #8f4b12 15%, #b4621b 55%, #9c4215 100%)',
    gradientHover: 'linear-gradient(120deg, #a65817 15%, #c77024 55%, #b04d1b 100%)',
    titleGradient: 'linear-gradient(120deg, #8f4b12 15%, #b4621b 55%, #9c5118 100%)',
    bubbleGradient: 'linear-gradient(135deg, #b4621b 10%, #8f4b12 100%)',
  },
  {
    id: 'crimson',
    name: '茜红',
    subtitle: '朱砂丹笺',
    primary: '#a83b3b',
    primaryDeep: '#872b2b',
    primarySoft: '#d67676',
    secondary: '#963242',
    secondarySoft: '#e29494',
    accentDot: '#bf4b4b',
    tint1: '#fcf3f3',
    tint2: '#f2c9c9',
    tint3: '#e59e9e',
    tintBorder: '#f2dada',
    artLine: '#eddada',
    artDot: '#eaa8a8',
    shadowRgb: '135, 43, 43',
    gradient: 'linear-gradient(120deg, #872b2b 15%, #a83b3b 55%, #8f2d3c 100%)',
    gradientHover: 'linear-gradient(120deg, #9c3333 15%, #ba4747 55%, #a33647 100%)',
    titleGradient: 'linear-gradient(120deg, #872b2b 15%, #a83b3b 55%, #963242 100%)',
    bubbleGradient: 'linear-gradient(135deg, #a83b3b 10%, #872b2b 100%)',
  },
  {
    id: 'ink',
    name: '松烟',
    subtitle: '水墨铅字',
    primary: '#3f4652',
    primaryDeep: '#272c35',
    primarySoft: '#7b8494',
    secondary: '#323842',
    secondarySoft: '#9aa2b1',
    accentDot: '#5a6372',
    tint1: '#f4f5f7',
    tint2: '#d5d9e0',
    tint3: '#b0b7c3',
    tintBorder: '#e2e5ea',
    artLine: '#e3e5e8',
    artDot: '#bcc2cc',
    shadowRgb: '39, 44, 53',
    gradient: 'linear-gradient(120deg, #272c35 15%, #3f4652 55%, #1f242d 100%)',
    gradientHover: 'linear-gradient(120deg, #353b46 15%, #4f5766 55%, #2d333f 100%)',
    titleGradient: 'linear-gradient(120deg, #1f242d 15%, #3f4652 55%, #272c35 100%)',
    bubbleGradient: 'linear-gradient(135deg, #3f4652 10%, #272c35 100%)',
  },
];

const PALETTE_BY_ID: Record<ThemeColorId, ThemePalette> = Object.fromEntries(
  THEME_PALETTES.map((palette) => [palette.id, palette]),
) as Record<ThemeColorId, ThemePalette>;

export const THEME_CACHE_STORAGE_KEY = 'pagetrove:theme-color';

/** 根据主题标识返回完整色板；未知值安全回退为默认墨青。 */
export function getThemePalette(id?: unknown): ThemePalette {
  return isThemeColorId(id) ? PALETTE_BY_ID[id] : PALETTE_BY_ID[DEFAULT_THEME_COLOR];
}

/** 按指定主题色生成统一的 antd 设计令牌（侧边栏与设置页共用）。 */
export function getBrandTheme(id: ThemeColorId = DEFAULT_THEME_COLOR): ThemeConfig {
  const palette = getThemePalette(id);
  return {
    token: {
      colorPrimary: palette.primary,
      colorInfo: palette.primary,
      colorLink: palette.primaryDeep,
      colorSuccess: '#52c41a',
      colorWarning: '#faad14',
      colorError: '#ff4d4f',
      colorTextBase: '#262626',
      colorBgLayout: '#f7f6f3',
      borderRadius: 8,
      fontFamily:
        "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif",
    },
    components: {
      Button: {
        borderRadius: 8,
        fontWeight: 500,
        primaryShadow: 'none',
      },
      Card: {
        borderRadiusLG: 10,
      },
      Input: {
        borderRadius: 8,
      },
      Select: {
        borderRadius: 8,
      },
      Cascader: {
        // 侧边栏较窄:列宽取紧凑下限(内容长时 antd 自动撑开),行距收紧
        controlItemWidth: 100,
        dropdownHeight: 220,
        optionPadding: '4px 10px',
        controlItemBgHover: palette.tint1,
        optionSelectedBg: palette.tint1,
        optionSelectedColor: palette.primaryDeep,
        optionSelectedFontWeight: 500,
      },
      Tag: {
        borderRadiusSM: 6,
      },
      Menu: {
        itemBorderRadius: 8,
        itemSelectedBg: palette.tint1,
        itemSelectedColor: palette.primaryDeep,
        itemHoverBg: palette.tint1,
      },
      Tooltip: {
        borderRadius: 8,
      },
      Modal: {
        borderRadiusLG: 12,
      },
    },
  };
}

/** 默认墨青主题配置（供静态引用或未挂载上下文兜底）。 */
export const brandTheme: ThemeConfig = getBrandTheme(DEFAULT_THEME_COLOR);

/** 同步读取本机缓存的主题色，用于首屏渲染前消除闪烁。 */
export function readCachedThemeColor(): ThemeColorId {
  try {
    const cached = globalThis.localStorage?.getItem(THEME_CACHE_STORAGE_KEY);
    if (isThemeColorId(cached)) return cached;
  } catch {
    // 无 localStorage 环境（如 background worker）回退默认墨青。
  }
  return DEFAULT_THEME_COLOR;
}

/** 将主题色同步写入根节点 data-theme 属性、页面 Favicon 与本机首屏缓存。 */
export function applyDocumentTheme(id: ThemeColorId): void {
  const safeId = isThemeColorId(id) ? id : DEFAULT_THEME_COLOR;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.theme = safeId;
    if (document.head) {
      let favicon = document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (!favicon) {
        favicon = document.createElement('link');
        favicon.rel = 'icon';
        favicon.type = 'image/png';
        document.head.appendChild(favicon);
      }
      const iconHref =
        safeId === DEFAULT_THEME_COLOR ? '/icon/32.png' : `/icon/${safeId}/32.png`;
      if (favicon.getAttribute('href') !== iconHref) {
        favicon.setAttribute('href', iconHref);
      }
    }
  }
  try {
    globalThis.localStorage?.setItem(THEME_CACHE_STORAGE_KEY, safeId);
  } catch {
    // 忽略沙箱或受限上下文写入异常。
  }
}
