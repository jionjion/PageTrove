// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { useCurrentTab } from '@/hooks/useCurrentTab';

const article = {
  id: 8,
  index: 0,
  active: true,
  highlighted: true,
  incognito: false,
  pinned: false,
  windowId: 2,
  url: 'https://example.com/article',
  title: '文章',
};

beforeEach(() => fakeBrowser.reset());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('useCurrentTab', () => {
  it('先返回的新标签查询不会被迟到的旧标签查询覆盖', async () => {
    let finishInitial: (tabs: (typeof article)[]) => void = () => {};
    const initial = new Promise<(typeof article)[]>((resolve) => {
      finishInitial = resolve;
    });
    const other = { ...article, id: 9, url: 'https://example.com/other' };
    vi.spyOn(fakeBrowser.tabs, 'query')
      .mockReturnValueOnce(initial)
      .mockResolvedValueOnce([other]);
    const { result } = renderHook(useCurrentTab);
    expect(result.current).toMatchObject({ url: '', pending: true });

    await act(async () => {
      await fakeBrowser.tabs.onActivated.trigger({
        tabId: other.id,
        windowId: other.windowId,
      });
    });
    expect(result.current.tabId).toBe(other.id);
    expect(result.current.pending).toBeFalsy();
    await act(async () => finishInitial([article]));
    expect(result.current.url).toBe(other.url);
  });

  it('在同一标签页跳转和后退时更新完整地址，只响应本窗口的活动标签', async () => {
    const query = vi.spyOn(fakeBrowser.tabs, 'query').mockResolvedValue([article]);
    const { result } = renderHook(useCurrentTab);
    await waitFor(() => expect(result.current.url).toBe(article.url));
    const next = { ...article, url: `${article.url}?id=2#detail` };

    await act(async () => {
      await fakeBrowser.tabs.onActivated.trigger({ tabId: 10, windowId: 3 });
      await fakeBrowser.tabs.onUpdated.trigger(
        10,
        { url: next.url },
        { ...next, windowId: 3 },
      );
      await fakeBrowser.tabs.onUpdated.trigger(
        11,
        { url: next.url },
        { ...next, active: false },
      );
    });
    expect(query).toHaveBeenCalledTimes(1);

    query.mockResolvedValueOnce([next]);
    await act(async () => {
      await fakeBrowser.tabs.onUpdated.trigger(next.id, { url: next.url }, next);
    });
    expect(result.current).toMatchObject({ tabId: article.id, url: next.url });
    await act(async () => {
      await fakeBrowser.tabs.onUpdated.trigger(article.id, { url: article.url }, article);
    });
    expect(result.current.url).toBe(article.url);
  });
});
