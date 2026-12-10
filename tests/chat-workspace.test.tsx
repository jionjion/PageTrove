// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import { ChatHistoryView } from '@/components/ChatHistoryView';
import { ChatWorkspace } from '@/components/ChatWorkspace';
import type { ChatCommand } from '@/hooks/useChatController';
import type { CurrentTabInfo } from '@/hooks/useCurrentTab';
import { streamChat } from '@/services/ai/chat-orchestrator';
import * as chatStore from '@/services/chat-store';
import { createClip } from '@/services/clip-store';
import { closePageTroveDatabase } from '@/services/database';
import { extractPage } from '@/services/page-extractor';
import type { ChatScope, ChatSession } from '@/types/chat';

vi.mock('@/services/page-extractor', () => ({ extractPage: vi.fn() }));
vi.mock('@/services/ai/chat-orchestrator', () => ({ streamChat: vi.fn() }));

const timestamp = '2026-01-01T00:00:00.000Z';
const pageA: CurrentTabInfo = {
  tabId: 1,
  url: 'https://example.com/reader#post-a',
  title: '文章 A',
  domain: 'example.com',
  unsupported: false,
};
const pageB: CurrentTabInfo = {
  ...pageA,
  tabId: 2,
  url: 'https://example.com/reader#post-b',
  title: '文章 B',
};
const scope: ChatScope = {
  mode: 'tabs',
  sources: [pageA, pageB].map(({ title, url }) => ({
    type: 'page',
    id: url,
    title,
    url,
    content: title,
    capturedAt: timestamp,
  })),
};

function history(id: string, source: Pick<ChatSession, 'page' | 'scope'>): ChatSession {
  return {
    id,
    title: id,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...source,
    messages: [{ role: 'user', content: `此前的问题 ${id}`, createdAt: timestamp }],
  };
}

function showWorkspace(initialTab = pageA) {
  let command: ChatCommand | undefined;
  const workspace = render(<ChatWorkspace active tab={initialTab} />);
  return (tab: CurrentTabInfo, nextCommand = command, active = true) => {
    command = nextCommand;
    workspace.rerender(<ChatWorkspace active={active} tab={tab} command={command} />);
  };
}

function composer() {
  return screen.findByRole<HTMLTextAreaElement>('textbox', { name: '输入问题' });
}

function quoteFromA(text: string): ChatCommand {
  return {
    kind: 'new',
    quote: {
      kind: 'quote',
      id: 'quoted-text',
      tabId: 1,
      url: pageA.url,
      title: pageA.title,
      text,
      createdAt: timestamp,
    },
  };
}

async function writeDraft(value: string) {
  fireEvent.change(await composer(), { target: { value } });
}

function holdNextLookup() {
  const load = chatStore.getLastPageChat;
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const lookup = vi
    .spyOn(chatStore, 'getLastPageChat')
    .mockImplementationOnce(async (url) => {
      const result = await load(url);
      await waiting;
      return result;
    });
  return {
    release: async () => {
      release();
      await lookup.mock.results[0]?.value;
    },
    lookup,
  };
}

function visibleText(text: string) {
  return screen.queryAllByText(text).find((node) => !node.closest('[hidden]'));
}

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  HTMLElement.prototype.scrollTo = vi.fn();
});

beforeEach(async () => {
  fakeBrowser.reset();
  await closePageTroveDatabase();
  globalThis.indexedDB = new IDBFactory();
  vi.mocked(extractPage)
    .mockReset()
    .mockImplementation(async ({ expectedUrl }) => {
      const page = [pageA, pageB].find(({ url }) => url === expectedUrl);
      if (!page) throw new Error('发送时未锁定网页');
      return { ...page, collectedAt: timestamp, mainText: `${page.title}的正文` };
    });
  vi.mocked(streamChat).mockReset();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await closePageTroveDatabase();
});

describe('侧栏随网页切换对话', () => {
  it('已回答的旧页面操作按原提问展示执行状态', async () => {
    const session = history('已回答的网页操作', {
      page: { ...pageA, content: '原网页' },
    });
    session.messages = [
      { id: 'open-news', role: 'user', content: '打开新闻', createdAt: timestamp },
      {
        id: 'news-reply',
        role: 'assistant',
        content: '已停止，未能确认页面结果。',
        createdAt: timestamp,
      },
    ];
    session.toolExecutions = [
      {
        id: 'clicked-news',
        turnId: 'open-news',
        serverName: '当前网页',
        toolName: '操作网页',
        status: 'unknown',
        phase: 'in-doubt',
      },
    ];
    await chatStore.saveChat(session);
    showWorkspace();
    await screen.findByText('已停止，未能确认页面结果。');
    expect(screen.queryByText(/上一轮工具执行未生成最终回答/)).toBeNull();
    expect(
      screen.getByText('1 个工具的执行结果未知').closest('.msg-group.assistant'),
    ).toBeTruthy();
  });

  it('同一标签页的查询跳转保留操作会话，切换标签页则停止任务', async () => {
    const navigate = showWorkspace();
    const toggle = await screen.findByRole<HTMLButtonElement>('button', {
      name: '操作网页',
    });
    await waitFor(() => expect(toggle.disabled).toBe(false));
    fireEvent.click(toggle);
    expect(vi.mocked(extractPage)).not.toHaveBeenCalled();
    vi.mocked(streamChat).mockImplementationOnce(
      async (_context, _messages, _settings, _emit, signal) =>
        new Promise((_resolve, reject) =>
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true }),
        ),
    );
    await writeDraft('查订单 B002');
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(streamChat).toHaveBeenCalledOnce());
    const call = vi.mocked(streamChat).mock.calls[0];
    expect(call[5]?.pageOperations).toBeDefined();
    expect(extractPage).not.toHaveBeenCalled();
    navigate({ ...pageA, url: pageA.url + '/result', title: '查询结果' });
    expect(
      screen.getByRole('button', { name: '操作网页' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(call[4]?.aborted).toBe(false);
    navigate(pageB);
    await waitFor(() => expect(call[4]?.aborted).toBe(true));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: '操作网页' }).getAttribute('aria-pressed'),
      ).toBe('false'),
    );
  });

  it('操作网页打开新链接后手动关闭操作开关，仍保留当前对话并围绕新页面继续问答', async () => {
    const navigatedTab: CurrentTabInfo = {
      ...pageA,
      url: 'https://news.example.com/story-1',
      domain: 'news.example.com',
      title: '落地新闻正文',
    };
    vi.mocked(extractPage).mockImplementation(async ({ expectedUrl }) => ({
      url: expectedUrl ?? navigatedTab.url,
      title: navigatedTab.title,
      domain: navigatedTab.domain,
      collectedAt: timestamp,
      mainText: '落地文章的详细段落',
    }));
    vi.mocked(streamChat)
      .mockResolvedValueOnce({
        content: '已打开并总结该新闻。',
        elapsedMs: 10,
        toolCalls: [],
      })
      .mockImplementationOnce(async (ctx) => ({
        content: `基于正文追问：${ctx.content}`,
        elapsedMs: 10,
        toolCalls: [],
      }));

    const navigate = showWorkspace();
    const toggle = await screen.findByRole<HTMLButtonElement>('button', {
      name: '操作网页',
    });
    await waitFor(() => expect(toggle.disabled).toBe(false));
    fireEvent.click(toggle);

    await writeDraft('搜索并打开第一条新闻');
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    navigate(navigatedTab);
    await screen.findByText('已打开并总结该新闻。');

    // 关闭「操作网页」切回普通对话，会话不应消失
    fireEvent.click(screen.getByRole('button', { name: '操作网页' }));
    expect(
      screen.getByRole('button', { name: '操作网页' }).getAttribute('aria-pressed'),
    ).toBe('false');
    expect(screen.getByText('已打开并总结该新闻。')).toBeTruthy();

    await writeDraft('文章里提到的细节是什么？');
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText('基于正文追问：落地文章的详细段落');
  });

  it('浏览器内部页显示带插画的提示，切回文章后仍能继续编辑草稿', async () => {
    const navigate = showWorkspace();
    await writeDraft('尚未发出的文章问题');
    navigate({
      tabId: 3,
      url: 'chrome://settings/',
      domain: 'settings',
      title: '设置',
      unsupported: true,
    });
    const title = await screen.findByRole('heading', { name: '打开网页，开始对话' });
    expect(title.closest('[role="status"]')).toBeTruthy();
    expect(
      title.closest('[data-static]')?.querySelector('[aria-hidden="true"] svg'),
    ).toBeTruthy();
    expect(visibleText('切换到文章或文档页面，就可以围绕内容提问。')).toBeDefined();
    expect(screen.queryByRole('textbox', { name: '输入问题' })).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    navigate(pageA);
    expect((await composer()).value).toBe('尚未发出的文章问题');
    expect(screen.queryByRole('heading', { name: '打开网页，开始对话' })).toBeNull();
  });

  it('首次标签查询尚未完成时等待读取结果，避免提前显示内部页提示', async () => {
    const initial = { url: '', domain: '', title: '', unsupported: true, pending: true };
    const navigate = showWorkspace(initial);
    expect(screen.queryByRole('heading', { name: '打开网页，开始对话' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: '输入问题' })).toBeNull();
    navigate(pageA);
    await screen.findByRole('heading', { name: '从阅读到理解' });
    expect(screen.queryByRole('heading', { name: '打开网页，开始对话' })).toBeNull();
  });

  it('空白网页之间切换时旧欢迎区持续可见且禁止输入，读取就绪后再显示新网页', async () => {
    const navigate = showWorkspace();
    await composer();
    const { release, lookup } = holdNextLookup();
    navigate(pageB);
    expect(lookup).toHaveBeenCalledWith(pageB.url);
    expect(visibleText(pageA.title)).toBeDefined();
    expect(visibleText(pageB.title)).toBeUndefined();
    expect(visibleText('正在恢复对话…')).toBeUndefined();
    const welcome = visibleText('从阅读到理解');
    expect(welcome).toBeDefined();
    expect(welcome?.closest('[inert]')?.querySelector('textarea')).toBeTruthy();
    await act(async () => release());
    await waitFor(() => expect(visibleText(pageB.title)).toBeDefined());
    expect(visibleText(pageA.title)).toBeUndefined();
    expect(visibleText('从阅读到理解')).toBeDefined();
    const inputB = await composer();
    expect(inputB.closest('[inert]')).toBeNull();
    expect(inputB.disabled).toBe(false);
  });

  it('恢复较慢时显示目标页的读取状态，失败后可重试并保留原页草稿', async () => {
    await chatStore.saveChat(
      history('retry-b', {
        page: { title: pageB.title, url: pageB.url, content: '正文' },
      }),
    );
    const navigate = showWorkspace();
    await writeDraft('暂存在 A 的草稿');
    let failLookup = () => {};
    const failedRead = new Promise<ChatSession | undefined>((_resolve, reject) => {
      failLookup = () => reject(new Error('历史读取失败'));
    });
    const lookup = vi.spyOn(chatStore, 'getLastPageChat').mockReturnValueOnce(failedRead);
    navigate(pageB);
    expect((await screen.findByRole('status')).textContent).toBe('正在恢复对话…');
    expect(visibleText(pageB.title)).toBeDefined();
    expect(visibleText(pageA.title)).toBeUndefined();
    await act(async () => failLookup());
    expect((await screen.findByRole('alert')).textContent).toContain('历史读取失败');
    expect(visibleText(pageB.title)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    await screen.findByText('此前的问题 retry-b');
    expect(lookup.mock.calls).toEqual([[pageB.url], [pageB.url]]);
    expect((await composer()).value).toBe('');
    navigate(pageA);
    expect((await composer()).value).toBe('暂存在 A 的草稿');
  });

  it('快速切到第三个网页时，第二个网页迟到的历史不会覆盖当前标题、消息或草稿', async () => {
    const pageC = {
      ...pageA,
      tabId: 3,
      title: '文章 C',
      url: 'https://example.com/reader#post-c',
    };
    for (const page of [pageB, pageC]) {
      await chatStore.saveChat(
        history(page.title, {
          page: { title: page.title, url: page.url, content: '正文' },
        }),
      );
    }
    const navigate = showWorkspace();
    await composer();
    const { release, lookup } = holdNextLookup();
    navigate(pageB);
    expect(lookup).toHaveBeenCalledWith(pageB.url);
    navigate(pageC);
    await waitFor(() => expect(visibleText('此前的问题 文章 C')).toBeDefined());
    await writeDraft('留给 C 的问题');
    await act(async () => release());
    expect(visibleText(pageC.title)).toBeDefined();
    expect(visibleText('此前的问题 文章 C')).toBeDefined();
    expect(visibleText('此前的问题 文章 B')).toBeUndefined();
    expect((await composer()).value).toBe('留给 C 的问题');
  });

  it('恢复历史期间收到引用再切页，切回来时历史消息和待发送引用都在原页', async () => {
    const session = history('quoted', {
      page: { title: pageA.title, url: pageA.url, content: '正文' },
    });
    await chatStore.saveChat(session);
    const { release, lookup } = holdNextLookup();
    const navigate = showWorkspace();
    await waitFor(() => expect(lookup).toHaveBeenCalledWith(pageA.url));
    const quote = '文章 A 中选定的引用';
    navigate(pageA, quoteFromA(quote));
    navigate(pageB);
    await screen.findByText(pageB.title);
    await composer();
    await act(async () => release());
    expect(screen.queryByText(quote)).toBeNull();
    expect(screen.queryByText('此前的问题 quoted')).toBeNull();
    navigate(pageA);
    await screen.findByText('此前的问题 quoted');
    await screen.findByText(quote);
    expect(streamChat).not.toHaveBeenCalled();
  });

  it('在 B 输入时收到 A 的右键引用，继续显示 B，回到 A 才显示引用', async () => {
    const navigate = showWorkspace(pageB);
    await writeDraft('B 页的草稿');
    const quote = '切到 B 之前在 A 选中的段落';
    navigate(pageB, quoteFromA(quote));
    expect(screen.getByText(pageB.title)).toBeTruthy();
    expect((await composer()).value).toBe('B 页的草稿');
    expect(screen.queryByText(quote)).toBeNull();
    await writeDraft('B 页写完的草稿');
    navigate(pageA);
    await screen.findByText(quote);
    expect((await composer()).value).toBe('');
    navigate(pageB);
    expect((await composer()).value).toBe('B 页写完的草稿');
    expect(screen.queryByText(quote)).toBeNull();
    expect(streamChat).not.toHaveBeenCalled();
  });

  it('启动时先收到新建对话命令，获知活动页后显示空白对话', async () => {
    await chatStore.saveChat(
      history('before-start', {
        page: { title: pageA.title, url: pageA.url, content: '正文' },
      }),
    );
    const unknownTab: CurrentTabInfo = {
      url: '',
      domain: '',
      title: '',
      unsupported: true,
    };
    const navigate = showWorkspace(unknownTab);
    navigate(unknownTab, { kind: 'new' });
    navigate(pageA);
    await screen.findByRole('heading', { name: '从阅读到理解' });
    expect((await composer()).value).toBe('');
    expect(screen.queryByText('此前的问题 before-start')).toBeNull();
    expect((await chatStore.getChatIndex()).map(({ id }) => id)).toEqual([
      'before-start',
    ]);
  });

  it('草稿按完整地址隔离，同一标签页后退或另一标签打开相同地址均能恢复', async () => {
    const navigate = showWorkspace();
    await screen.findByText(pageA.title);
    await writeDraft('A 的草稿');
    navigate({ ...pageB, tabId: pageA.tabId });
    await screen.findByText(pageB.title);
    expect((await composer()).value).toBe('');
    await writeDraft('B 的草稿');
    navigate(pageA);
    expect((await composer()).value).toBe('A 的草稿');
    navigate({ ...pageB, tabId: 15 });
    expect((await composer()).value).toBe('B 的草稿');
    expect(await chatStore.getChatIndex()).toEqual([]);
    expect(extractPage).not.toHaveBeenCalled();
  });

  it('切去 B 后继续生成 A 的回答，完成后只保存到 A，B 的问题仍可独立发送', async () => {
    let finishA = () => {};
    vi.mocked(streamChat).mockImplementation(
      async (context, _messages, _settings, onText) => {
        if (context.url === pageA.url) {
          onText('A 正在生成');
          await new Promise<void>((resolve) => {
            finishA = resolve;
          });
        }
        return { content: `${context.title}的回答`, elapsedMs: 1, toolCalls: [] };
      },
    );
    const navigate = showWorkspace();
    await writeDraft('第一个问题');
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText('A 正在生成');
    navigate(pageB);
    await screen.findByText(pageB.title);
    expect(screen.queryByText('A 正在生成')).toBeNull();
    await writeDraft('第二个问题');
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText('文章 B的回答');
    await act(async () => finishA());
    await waitFor(async () => {
      const chat = await chatStore.getLastPageChat(pageA.url);
      expect(chat?.messages.map(({ content }) => content)).toEqual([
        '第一个问题',
        '文章 A的回答',
      ]);
    });
    expect(screen.queryByText('文章 A的回答')).toBeNull();
    navigate(pageA);
    await screen.findByText('文章 A的回答');
    expect(screen.queryByText('第二个问题')).toBeNull();
    expect(
      (await chatStore.getLastPageChat(pageB.url))?.messages.map(
        ({ content }) => content,
      ),
    ).toEqual(['第二个问题', '文章 B的回答']);
  });

  it('显式新建的空白对话在切回网页后仍优先于已有历史', async () => {
    const prior = history('old', {
      page: { title: pageA.title, url: pageA.url, content: '正文' },
    });
    await chatStore.saveChat(prior);
    const navigate = showWorkspace();
    await screen.findByText('此前的问题 old');
    navigate(pageA, { kind: 'new' });
    await screen.findByRole('heading', { name: '从阅读到理解' });
    navigate(pageB);
    await screen.findByText(pageB.title);
    navigate(pageA);
    await screen.findByText(pageA.title);
    await screen.findByRole('heading', { name: '从阅读到理解' });
    expect(screen.queryByText('此前的问题 old')).toBeNull();
    expect((await chatStore.getChatIndex()).map(({ id }) => id)).toEqual([prior.id]);
  });

  it('显式发起探究或收藏对话时，切标签仍保留当前对话和草稿', async () => {
    await createClip({
      id: 'clip',
      title: '收藏条目',
      url: pageA.url,
      normalizedUrl: pageA.url,
      domain: pageA.domain,
      tags: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const navigate = showWorkspace();
    navigate(pageA, { kind: 'new-scope', scope });
    await screen.findByRole('heading', { name: '从这些来源开始探究' });
    await writeDraft('比较 A 和 B');
    navigate(pageB);
    expect((await composer()).value).toBe('比较 A 和 B');
    expect(screen.getByRole('button', { name: /资料来源（2）/ })).toBeTruthy();
    navigate(pageB, { kind: 'new', clipId: 'clip' });
    await screen.findByText('收藏条目');
    await writeDraft('收藏的问题');
    navigate(pageA);
    expect((await composer()).value).toBe('收藏的问题');
    expect(screen.getByText('收藏条目')).toBeTruthy();
  });

  it('新建对话并发送后，暂时切去历史视图再返回时仍显示已发送的内容', async () => {
    vi.mocked(streamChat).mockResolvedValue({
      content: '已经回答',
      elapsedMs: 1,
      toolCalls: [],
    });
    const navigate = showWorkspace();
    navigate(pageA, { kind: 'new' });
    await writeDraft('刚发的问题');
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await screen.findByText('已经回答');
    navigate(pageA, undefined, false);
    expect(screen.queryByRole('textbox', { name: '输入问题' })).toBeNull();
    navigate(pageA);
    await screen.findByText('已经回答');
    expect(screen.getByText('刚发的问题')).toBeTruthy();
  });

  it('打开探究历史后保持当前对话，随后显式打开网页历史可恢复跟随', async () => {
    const source = { title: pageA.title, url: pageA.url, content: '正文' };
    const older = history('older', { page: source });
    const newer = history('newer', { page: source });
    const research = history('research', { scope });
    for (const item of [older, newer, research]) await chatStore.saveChat(item);
    const navigate = showWorkspace();
    async function openFromHistory(tab: CurrentTabInfo, title: string) {
      navigate(tab, undefined, false);
      const onOpen = vi.fn((session: ChatSession) => {
        navigate(tab, { kind: 'open', sessionId: session.id, session });
      });
      const historyView = render(
        <ChatHistoryView active onOpen={onOpen} onNew={() => {}} />,
      );
      fireEvent.click(await screen.findByText(title));
      await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1));
      historyView.unmount();
    }
    await screen.findByText('此前的问题 newer');
    await openFromHistory(pageA, research.title);
    await screen.findByText('此前的问题 research');
    navigate(pageB);
    expect(screen.getByText('此前的问题 research')).toBeTruthy();
    await openFromHistory(pageB, older.title);
    await screen.findByText('此前的问题 older');
    navigate({ ...pageB, tabId: 9 });
    await screen.findByText(pageB.title);
    navigate(pageA);
    await screen.findByText('此前的问题 older');
    expect(screen.queryByText('此前的问题 newer')).toBeNull();
  });
});
