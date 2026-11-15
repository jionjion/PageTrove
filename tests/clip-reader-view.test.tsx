// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClipReaderView } from '@/components/ClipReaderView';
import type { WebClip } from '@/types/clip';
import type { PageSnapshot } from '@/types/page-snapshot';
import { DEFAULT_SETTINGS } from '@/types/settings';
import { AppError } from '@/utils/errors';

const mocks = vi.hoisted(() => ({
  extractFromUrl: vi.fn(),
  getSettings: vi.fn(),
  updateClip: vi.fn(),
}));

vi.mock('@/services/page-extractor', () => ({
  extractFromUrl: mocks.extractFromUrl,
}));
vi.mock('@/services/settings-store', () => ({ getSettings: mocks.getSettings }));
vi.mock('@/services/clip-store', () => ({ updateClip: mocks.updateClip }));

function makeClip(overrides: Partial<WebClip> = {}): WebClip {
  return {
    id: 'clip-1',
    url: 'https://example.com/post',
    normalizedUrl: 'https://example.com/post',
    domain: 'example.com',
    title: '示例文章',
    tags: [],
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

function snapshot(mainText?: string): PageSnapshot {
  return {
    url: 'https://example.com/post',
    title: '示例文章',
    domain: 'example.com',
    mainText,
    collectedAt: '2026-11-15T00:00:00.000Z',
  };
}

beforeAll(() => {
  Object.defineProperty(globalThis, 'ResizeObserver', {
    writable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSettings.mockResolvedValue(DEFAULT_SETTINGS);
});

afterEach(cleanup);

describe('ClipReaderView', () => {
  it('渲染已存正文的 Markdown,链接新标签页打开', async () => {
    const clip = makeClip({
      extractedText: '# 章节标题\n\n正文段落。\n\n[参考链接](https://example.com/ref)',
    });
    render(<ClipReaderView clip={clip} open onClose={() => {}} onUpdated={() => {}} />);

    expect(await screen.findByText('章节标题')).toBeTruthy();
    expect(screen.getByText('正文段落。')).toBeTruthy();
    const link = screen.getByRole('link', { name: '参考链接' });
    expect(link.getAttribute('href')).toBe('https://example.com/ref');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('保留打开原文入口', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const clip = makeClip({ extractedText: '正文。' });
    render(<ClipReaderView clip={clip} open onClose={() => {}} onUpdated={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: /打开原文/ }));
    expect(openSpy).toHaveBeenCalledWith(clip.url, '_blank', 'noopener');
    openSpy.mockRestore();
  });

  it('无正文时给出提示,重新抓取成功后写回并展示新正文', async () => {
    const clip = makeClip();
    const next = makeClip({ extractedText: '# 抓回的正文\n\n新内容。' });
    mocks.extractFromUrl.mockResolvedValue(snapshot(next.extractedText));
    mocks.updateClip.mockResolvedValue(next);
    const onUpdated = vi.fn();
    const { rerender } = render(
      <ClipReaderView clip={clip} open onClose={() => {}} onUpdated={onUpdated} />,
    );

    expect(await screen.findByText('这条收藏没有保存正文')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /重新抓取/ }));

    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(next));
    expect(mocks.extractFromUrl).toHaveBeenCalledWith(clip.url, {
      maxContentLength: DEFAULT_SETTINGS.maxContentLength,
      includeSelectedText: false,
    });
    expect(mocks.updateClip).toHaveBeenCalledWith(clip.id, {
      extractedText: next.extractedText,
    });

    // 父级收到回调后把新收藏传回,正文上屏
    rerender(<ClipReaderView clip={next} open onClose={() => {}} onUpdated={onUpdated} />);
    expect(await screen.findByText('新内容。')).toBeTruthy();
  });

  it('抓取失败时展示错误信息,提示保留且不写回', async () => {
    mocks.extractFromUrl.mockRejectedValue(
      new AppError('LINK_FETCH_FAILED', '目标页面返回 404'),
    );
    render(
      <ClipReaderView clip={makeClip()} open onClose={() => {}} onUpdated={() => {}} />,
    );

    fireEvent.click(await screen.findByRole('button', { name: /重新抓取/ }));

    expect(await screen.findByText('目标页面返回 404')).toBeTruthy();
    expect(screen.getByText('这条收藏没有保存正文')).toBeTruthy();
    expect(mocks.updateClip).not.toHaveBeenCalled();
  });

  it('抓取成功但没有正文时如实提示', async () => {
    mocks.extractFromUrl.mockResolvedValue(snapshot(undefined));
    render(
      <ClipReaderView clip={makeClip()} open onClose={() => {}} onUpdated={() => {}} />,
    );

    fireEvent.click(await screen.findByRole('button', { name: /重新抓取/ }));

    expect(await screen.findByText('未抓取到正文，原文可能已失效')).toBeTruthy();
    expect(mocks.updateClip).not.toHaveBeenCalled();
  });

  it('仅存选中片段时降级展示,仍可重新抓取', async () => {
    const clip = makeClip({ selectedText: '用户选中的片段。' });
    render(<ClipReaderView clip={clip} open onClose={() => {}} onUpdated={() => {}} />);

    expect(await screen.findByText('用户选中的片段。')).toBeTruthy();
    expect(screen.getByText(/仅存选中片段/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /重新抓取/ })).toBeTruthy();
    expect(screen.queryByText('这条收藏没有保存正文')).toBeNull();
  });

  it('正文组件卸载后,迟到的抓取结果不再写回', async () => {
    let resolveFetch: (value: PageSnapshot) => void = () => {};
    mocks.extractFromUrl.mockImplementation(
      () =>
        new Promise<PageSnapshot>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const clip = makeClip();
    const onUpdated = vi.fn();
    const { rerender } = render(
      <ClipReaderView clip={clip} open onClose={() => {}} onUpdated={onUpdated} />,
    );

    fireEvent.click(await screen.findByRole('button', { name: /重新抓取/ }));
    rerender(
      <ClipReaderView clip={undefined} open={false} onClose={() => {}} onUpdated={onUpdated} />,
    );
    await act(async () => {
      resolveFetch(snapshot('迟到的正文'));
    });

    expect(mocks.updateClip).not.toHaveBeenCalled();
    expect(onUpdated).not.toHaveBeenCalled();
  });
});