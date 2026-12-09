import { useEffect, useState } from 'react';
import { browser, type Browser } from 'wxt/browser';
import { isUnsupportedUrl } from '@/services/url-utils';

export interface CurrentTabInfo {
  /** 首次查询尚未完成，侧栏应等待结果再显示页面提示。 */
  pending?: boolean;
  tabId?: number;
  url: string;
  title: string;
  domain: string;
  favIconUrl?: string;
  unsupported: boolean;
}

const EMPTY: CurrentTabInfo = {
  url: '',
  title: '',
  domain: '',
  unsupported: true,
};

function toInfo(tab: Browser.tabs.Tab | undefined): CurrentTabInfo {
  if (!tab?.url) return EMPTY;

  let domain = '';
  try {
    domain = new URL(tab.url).hostname;
  } catch {
    // 忽略无法解析的 URL
  }

  return {
    tabId: tab.id,
    url: tab.url,
    title: tab.title ?? '',
    domain,
    favIconUrl: tab.favIconUrl,
    unsupported: isUnsupportedUrl(tab.url),
  };
}

/** 跟踪当前激活标签页的基础信息，标签切换或页面跳转时自动更新 */
export function useCurrentTab(): CurrentTabInfo {
  const [info, setInfo] = useState<CurrentTabInfo>({ ...EMPTY, pending: true });

  useEffect(() => {
    let latestQuery = 0;
    let windowId: number | undefined;

    const refresh = async () => {
      const queryId = ++latestQuery;
      try {
        const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
        if (queryId !== latestQuery) return;
        if (tab) windowId = tab.windowId;
        setInfo(toInfo(tab));
      } catch {
        if (queryId === latestQuery) setInfo(EMPTY);
      }
    };

    void refresh();

    const isPanelWindow = (id: number) => windowId === undefined || id === windowId;
    const onActivated = (info: Browser.tabs.OnActivatedInfo) => {
      if (isPanelWindow(info.windowId)) void refresh();
    };
    const onUpdated = (
      _tabId: number,
      changeInfo: Browser.tabs.OnUpdatedInfo,
      tab: Browser.tabs.Tab,
    ) => {
      if (
        isPanelWindow(tab.windowId) &&
        tab.active &&
        (changeInfo.url || changeInfo.title || changeInfo.status)
      ) {
        void refresh();
      }
    };

    browser.tabs.onActivated.addListener(onActivated);
    browser.tabs.onUpdated.addListener(onUpdated);

    return () => {
      latestQuery++;
      browser.tabs.onActivated.removeListener(onActivated);
      browser.tabs.onUpdated.removeListener(onUpdated);
    };
  }, []);

  return info;
}
