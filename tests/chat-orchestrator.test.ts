import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '@/types/settings';
import type {
  ChatStreamOptions,
  OpenAIMessage,
  RoundResult,
} from '@/services/ai/provider';
import type { PageObservation } from '@/types/page-operation';
import type { ToolApprovalDecision } from '@/types/mcp-tool';

const mocks = vi.hoisted(() => ({
  collectEnabledMcpTools: vi.fn(),
  callMcpTool: vi.fn(),
  requestStreamingRound: vi.fn(),
}));

vi.mock('@/services/mcp-client', () => ({
  collectEnabledMcpTools: mocks.collectEnabledMcpTools,
  callMcpTool: mocks.callMcpTool,
}));

vi.mock('@/services/ai/openai-compatible-provider', () => ({
  requestStreamingRound: mocks.requestStreamingRound,
}));

import { streamChat } from '@/services/ai/chat-orchestrator';

const settings: ExtensionSettings = {
  ...DEFAULT_SETTINGS,
  provider: 'custom',
  apiKey: 'test-only-key',
  baseUrl: 'https://ai.example.com/v1',
  model: 'tool-model',
  modelPool: { custom: ['tool-model'] },
  providerCredentials: {},
  maxContentLength: 12_000,
  includeSelectedText: true,
  modelCapabilities: {
    'custom::tool-model': { vision: false, tools: true },
  },
  mcpServers: [
    {
      id: 'server-1',
      name: '测试 MCP',
      url: 'https://mcp.example.com',
      transport: 'streamable-http',
      enabled: true,
      disabledTools: [],
    },
  ],
  mcpVerboseLog: true,
};

function toolRound(argumentsText = '{"query":"hello"}'): RoundResult {
  return {
    content: '',
    toolCalls: [
      {
        id: 'call-1',
        type: 'function',
        function: { name: 'mcp_0_0_search', arguments: argumentsText },
      },
    ],
  };
}

function finalRound(): RoundResult {
  return { content: '最终回答', toolCalls: [] };
}

function pageRound(name: string, args = {}, id = name): RoundResult {
  return {
    content: '',
    toolCalls: [
      { id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
    ],
  };
}

const orderPage: PageObservation = {
  snapshot: 'before',
  documentId: 'orders',
  title: '订单查询',
  url: 'https://example.test/orders?ticket=private#secret',
  text: '上次查询 A001',
  nodes: [
    { ref: 'n1', role: 'textbox', name: '订单编号', scope: '订单查询' },
    { ref: 'n2', role: 'button', name: '查询', scope: '订单查询' },
    {
      ref: 'n3',
      role: 'table',
      name: '订单列表',
      scope: '订单查询',
      columns: ['编号'],
      rows: [['A001']],
      rowCount: 1,
    },
    { ref: 'n4', role: 'button', name: '删除订单', scope: '订单查询' },
  ],
};
const orderQuery = {
  snapshot: 'before',
  actions: [
    { kind: 'fill', ref: 'n1', value: 'B002' },
    { kind: 'click', ref: 'n2' },
  ],
  wait: {
    foundWhen: [{ op: 'rowEquals', ref: 'n3', column: '编号', value: 'B002' }],
    emptyWhen: [{ op: 'empty', ref: 'n3' }],
  },
};
const noMcp = { ...settings, mcpServers: [] };
function askPage(
  options: ChatStreamOptions,
  signal?: AbortSignal,
  question = '查订单 B002',
) {
  return streamChat(
    { title: '订单', content: '已保存的旧正文', url: orderPage.url },
    [{ role: 'user', content: question }],
    noMcp,
    vi.fn(),
    signal,
    options,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.collectEnabledMcpTools.mockResolvedValue({
    tools: [
      {
        name: 'search',
        toolName: 'search',
        modelName: 'mcp_0_0_search',
        serverId: 'server-1',
        serverName: '测试 MCP',
        description: '搜索内容',
        inputSchema: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
          additionalProperties: false,
        },
      },
    ],
    warnings: [],
  });
  mocks.requestStreamingRound
    .mockResolvedValueOnce(toolRound())
    .mockResolvedValueOnce(finalRound());
  mocks.callMcpTool.mockResolvedValue({
    text: 'private remote result',
    isError: false,
  });
});

describe('当前网页工具协议', () => {
  beforeEach(() => {
    mocks.requestStreamingRound.mockReset();
  });

  it('普通问答不会扫描页面，关闭模式时没有网页工具', async () => {
    mocks.requestStreamingRound.mockResolvedValue(finalRound());
    const port = { observe: vi.fn(), perform: vi.fn() };
    await askPage({});
    expect(mocks.requestStreamingRound.mock.calls[0][2]).toEqual([]);
    await askPage({ pageOperations: port });
    const [, messages, tools] = mocks.requestStreamingRound.mock.calls[1];
    expect(
      tools.map((tool: { function: { name: string } }) => tool.function.name),
    ).toEqual(['observe_page', 'perform_actions']);
    expect(messages.map((message: OpenAIMessage) => message.role)).toEqual([
      'system',
      'user',
    ]);
    expect(JSON.stringify(messages)).not.toContain('已保存的旧正文');
    expect(JSON.stringify(messages)).not.toContain('ticket=private');
    expect(port.observe).not.toHaveBeenCalled();
    expect(port.perform).not.toHaveBeenCalled();
  });

  it('长任务只把最近两次完整观察留在模型上下文，保留旧调用的协议配对', async () => {
    const port = { observe: vi.fn(), perform: vi.fn() };
    for (const snapshot of ['first', 'second', 'third']) {
      mocks.requestStreamingRound.mockResolvedValueOnce(
        pageRound('observe_page', {}, snapshot),
      );
      port.observe.mockResolvedValueOnce({
        ...orderPage,
        snapshot,
        text: snapshot + ' visible text',
      });
    }
    mocks.requestStreamingRound.mockResolvedValueOnce(finalRound());
    await askPage({ pageOperations: port });
    const messages = mocks.requestStreamingRound.mock.calls[3][1] as OpenAIMessage[];
    const replies = messages.filter((message) => message.role === 'tool');
    expect(replies.map((message) => message.tool_call_id)).toEqual([
      'first',
      'second',
      'third',
    ]);
    expect(replies[0].content).not.toContain('first visible text');
    expect(replies[1].content).toContain('second visible text');
    expect(replies[2].content).toContain('third visible text');
  });

  it('同一批填写、查询并等待表格，再将执行证据作为匹配的工具消息交给模型', async () => {
    mocks.requestStreamingRound
      .mockResolvedValueOnce(pageRound('observe_page', {}, 'obs'))
      .mockResolvedValueOnce(
        pageRound('perform_actions', { ...orderQuery, finishAfter: 'summary' }, 'plan'),
      )
      .mockResolvedValueOnce(finalRound());
    const port = {
      observe: vi.fn().mockResolvedValue(orderPage),
      perform: vi.fn().mockResolvedValue({
        status: 'found',
        observation: { ...orderPage, snapshot: 'after', text: '已发货 B002', nodes: [] },
        completedActions: 2,
      }),
    };
    const result = await askPage({ pageOperations: port });
    expect(port.perform).toHaveBeenCalledExactlyOnceWith(
      orderQuery,
      expect.any(AbortSignal),
    );
    const [, messages, tools] = mocks.requestStreamingRound.mock.calls[2];
    expect(messages).toContainEqual(
      expect.objectContaining({
        role: 'tool',
        tool_call_id: 'obs',
        content: expect.stringContaining('上次查询 A001'),
      }),
    );
    expect(messages).toContainEqual(
      expect.objectContaining({
        role: 'tool',
        tool_call_id: 'plan',
        content: expect.stringContaining('已发货 B002'),
      }),
    );
    expect(JSON.stringify(messages)).not.toContain('ticket=private');
    expect(tools).not.toContainEqual(
      expect.objectContaining({
        function: expect.objectContaining({ name: 'perform_actions' }),
      }),
    );
    expect(result.toolCalls).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('上次查询 A001');
  });

  it('只需填写确认时用执行器的回读收尾，结果未知时原样结束', async () => {
    const port = { observe: vi.fn().mockResolvedValue(orderPage), perform: vi.fn() };
    for (const response of [
      { status: 'found', message: '已核对「订单编号」为「B002」。' },
      { status: 'unconfirmed', message: '表格仍显示上一次结果，本次查询结果未确认。' },
    ]) {
      mocks.requestStreamingRound
        .mockResolvedValueOnce(pageRound('observe_page'))
        .mockResolvedValueOnce(
          pageRound('perform_actions', {
            snapshot: 'before',
            actions: [orderQuery.actions[0]],
            finishAfter: 'confirmation',
          }),
        );
      port.perform.mockResolvedValueOnce(response);
      expect(
        (await askPage({ pageOperations: port }, undefined, '把订单编号改成B002'))
          .content,
      ).toBe(response.message);
    }
    expect(mocks.requestStreamingRound).toHaveBeenCalledTimes(4);
  });

  it('输入核验后继续查询，进入实际结果页再总结目标文章', async () => {
    const query = '今天的热点新闻';
    const searchInput = {
      ref: 'q',
      role: 'textbox',
      name: '上海74岁富豪在家门口遇害',
      scope: '',
    };
    const submit = { ref: 'go', role: 'button', name: '搜索', scope: '' };
    const start = { ...orderPage, snapshot: 'home', nodes: [searchInput, submit] };
    const filled = { ...start, snapshot: 'filled' };
    const results = {
      ...orderPage,
      snapshot: 'results',
      url: 'https://search.test/results',
      text: '标题列表',
      nodes: [
        {
          ref: 'news',
          role: 'link',
          name: '央行发布新报告',
          scope: '新闻结果',
          navigable: true,
        },
        submit,
      ],
    };
    const story = {
      ...orderPage,
      snapshot: 'story',
      url: 'https://news.test/article',
      text: '文章正文独有证据',
      nodes: [],
    };
    const pageChanged = { foundWhen: [{ op: 'pageChanged' }] };
    const fill = {
      snapshot: 'home',
      actions: [{ kind: 'fill', ref: 'q', value: query }],
    };
    const search = {
      snapshot: 'filled',
      actions: [{ kind: 'click', ref: 'go' }],
      wait: pageChanged,
    };
    const openArticle = {
      snapshot: 'results',
      actions: [{ kind: 'click', ref: 'news' }],
    };
    mocks.requestStreamingRound
      .mockResolvedValueOnce(pageRound('observe_page'))
      .mockResolvedValueOnce(
        pageRound('perform_actions', { ...fill, finishAfter: 'confirmation' }, 'fill'),
      )
      .mockResolvedValueOnce(pageRound('perform_actions', search, 'search'))
      // 即使模型重复点击查询，也只能打开已核验的普通链接。
      .mockResolvedValueOnce(
        pageRound('perform_actions', { ...search, snapshot: 'results' }, 'repeat'),
      )
      .mockResolvedValueOnce(pageRound('perform_actions', openArticle, 'enter'))
      .mockResolvedValueOnce(finalRound());
    const approve = vi.fn();
    const port = {
      observe: vi.fn().mockResolvedValue(start),
      perform: vi
        .fn()
        .mockResolvedValueOnce({
          status: 'found',
          message: '字段已核验',
          observation: filled,
        })
        .mockResolvedValueOnce({ status: 'found', observation: results })
        .mockResolvedValueOnce({ status: 'found', observation: story }),
    };
    const result = await askPage(
      { pageOperations: port, requestToolApproval: approve },
      undefined,
      '在当前页面检索 今天的热点新闻，并随机点选结果进入，然后总结看到的页面',
    );
    expect(approve).not.toHaveBeenCalled();
    expect(port.perform.mock.calls.map(([plan]) => plan)).toEqual([
      fill,
      search,
      { ...openArticle, wait: pageChanged },
    ]);
    const messages: OpenAIMessage[] = mocks.requestStreamingRound.mock.calls.at(-1)?.[1];
    expect(messages).toContainEqual(
      expect.objectContaining({
        tool_call_id: 'fill',
        content: expect.stringContaining('fieldsVerified'),
      }),
    );
    expect(messages).toContainEqual(
      expect.objectContaining({
        tool_call_id: 'enter',
        content: expect.stringContaining(story.text),
      }),
    );
    expect(result.content).toBe('最终回答');
  });

  it('用户后续要求任选结果时从当前页面取链接，已证实未发出时可用新快照选择同一标题', async () => {
    const current = {
      ...orderPage,
      snapshot: 'list',
      nodes: [
        {
          ref: 'old-link',
          role: 'link',
          name: '热点新闻',
          scope: '结果',
          navigable: true,
        },
      ],
    };
    const fresh = {
      ...current,
      snapshot: 'redrawn',
      nodes: [{ ...current.nodes[0], ref: 'live-link' }],
    };
    const first = { snapshot: 'list', actions: [{ kind: 'click', ref: 'old-link' }] };
    const second = {
      snapshot: 'redrawn',
      actions: [{ kind: 'click', ref: 'live-link' }],
    };
    mocks.requestStreamingRound
      .mockResolvedValueOnce(pageRound('observe_page'))
      .mockResolvedValueOnce(pageRound('perform_actions', first, 'attempt'))
      .mockResolvedValueOnce(pageRound('perform_actions', second, 'next'))
      .mockResolvedValueOnce(finalRound());
    const port = {
      observe: vi.fn().mockResolvedValue(current),
      perform: vi
        .fn()
        .mockResolvedValueOnce({
          status: 'observed',
          actionNotDispatched: true,
          completedActions: 0,
          observation: fresh,
        })
        .mockResolvedValueOnce({
          status: 'found',
          observation: { ...current, snapshot: 'article', text: '文章内容', nodes: [] },
        }),
    };
    const approve = vi.fn();
    await streamChat(
      { title: '搜索', content: '', url: orderPage.url },
      [
        { role: 'user', content: '查询新闻' },
        { role: 'assistant', content: '结果页显示三条新闻。' },
        { role: 'user', content: '随便点一个进去看看' },
      ],
      noMcp,
      vi.fn(),
      undefined,
      { pageOperations: port, requestToolApproval: approve },
    );
    expect(approve).not.toHaveBeenCalled();
    expect(port.observe).toHaveBeenCalledOnce();
    expect(port.perform.mock.calls.map(([plan]) => plan.snapshot)).toEqual([
      'list',
      'redrawn',
    ]);
  });

  it('已确认操作在发出前被阻止时记为未执行', async () => {
    const guarded = {
      ...orderPage,
      nodes: [{ ref: 'delete', role: 'link', name: '删除记录', scope: '' }],
    };
    mocks.requestStreamingRound
      .mockResolvedValueOnce(pageRound('observe_page'))
      .mockResolvedValueOnce(
        pageRound('perform_actions', {
          snapshot: 'before',
          actions: [{ kind: 'click', ref: 'delete' }],
        }),
      );
    const onToolExecution: NonNullable<ChatStreamOptions['onToolExecution']> = vi.fn(
      async (execution) => ({ kind: 'recorded' as const, execution }),
    );
    const port = {
      observe: vi.fn().mockResolvedValue(guarded),
      perform: vi.fn().mockResolvedValue({
        status: 'unconfirmed',
        completedActions: 0,
        actionNotDispatched: true,
        message: '未点击',
      }),
    };
    const requestToolApproval = vi.fn().mockResolvedValue({ kind: 'approve-once' });
    const result = await askPage({
      pageOperations: port,
      requestToolApproval,
      onToolExecution,
      toolTurnId: 'review',
    });
    expect(result.content).toBe('未点击');
    expect(requestToolApproval).toHaveBeenCalledOnce();
    expect(onToolExecution).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'error', phase: undefined }),
    );
    expect(result.toolCalls).toEqual([
      expect.objectContaining({ status: 'error', id: expect.any(String) }),
    ]);
  });

  it('拒绝过期引用、额外脚本和拒绝审批的危险控件', async () => {
    mocks.requestStreamingRound
      .mockResolvedValueOnce(pageRound('observe_page'))
      .mockResolvedValueOnce(
        pageRound('perform_actions', { ...orderQuery, snapshot: 'old' }),
      )
      .mockResolvedValueOnce(
        pageRound('perform_actions', { ...orderQuery, script: 'alert(1)' }),
      )
      .mockResolvedValueOnce(
        pageRound('perform_actions', {
          snapshot: 'before',
          actions: [{ kind: 'click', ref: 'n4' }],
        }),
      );
    const port = { observe: vi.fn().mockResolvedValue(orderPage), perform: vi.fn() };
    const requestToolApproval = vi.fn().mockResolvedValue({ kind: 'deny' });
    await askPage({
      pageOperations: port,
      requestToolApproval,
      onToolExecution: vi.fn(),
      toolTurnId: 't',
    });
    expect(requestToolApproval).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        argumentsPreview: expect.stringContaining('删除订单'),
      }),
      expect.any(AbortSignal),
    );
    expect(port.perform).not.toHaveBeenCalled();
  });

  it('缺少结果条件或把查询框当作证据时，整批都不执行；收到有效条件后才查询一次', async () => {
    mocks.requestStreamingRound
      .mockResolvedValueOnce(pageRound('observe_page'))
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          { snapshot: 'before', actions: orderQuery.actions },
          'no-wait',
        ),
      )
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          {
            ...orderQuery,
            wait: { foundWhen: [{ op: 'textEquals', ref: 'n1', value: 'B002' }] },
          },
          'input-as-proof',
        ),
      )
      .mockResolvedValueOnce(pageRound('perform_actions', orderQuery))
      .mockResolvedValueOnce(finalRound());
    const port = {
      observe: vi.fn().mockResolvedValue(orderPage),
      perform: vi.fn().mockResolvedValue({ status: 'empty' }),
    };
    await askPage({ pageOperations: port });
    const [, messages] = mocks.requestStreamingRound.mock.calls[4];
    expect(messages).toContainEqual(
      expect.objectContaining({
        tool_call_id: 'no-wait',
        content: expect.stringContaining('尚未点击'),
      }),
    );
    expect(messages).toContainEqual(
      expect.objectContaining({
        tool_call_id: 'input-as-proof',
        content: expect.stringContaining('输入控件'),
      }),
    );
    expect(port.perform).toHaveBeenCalledExactlyOnceWith(
      orderQuery,
      expect.any(AbortSignal),
    );
  });

  it('人工验证期间不消耗模型网络等待时间，用户仍可随时停止', async () => {
    vi.useFakeTimers();
    try {
      mocks.requestStreamingRound.mockResolvedValueOnce(pageRound('observe_page'));
      const controller = new AbortController();
      let ready: () => void = () => undefined;
      const observing = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const port = {
        observe: vi.fn(
          (signal: AbortSignal) =>
            new Promise<PageObservation>((_, reject) => {
              ready();
              signal.addEventListener('abort', () => reject(signal.reason), {
                once: true,
              });
            }),
        ),
        perform: vi.fn(),
      };
      const promise = askPage({ pageOperations: port }, controller.signal);
      await observing;
      await vi.advanceTimersByTimeAsync(130_000);
      expect(port.observe.mock.calls[0][0].aborted).toBe(false);
      controller.abort(new DOMException('已停止', 'AbortError'));
      await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
      expect(port.perform).not.toHaveBeenCalled();
      expect(mocks.requestStreamingRound).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('危险操作在确认并写入审计后才执行，记录只保存摘要', async () => {
    const sequence: string[] = [];
    mocks.requestStreamingRound
      .mockResolvedValueOnce(pageRound('observe_page'))
      .mockResolvedValueOnce(
        pageRound('perform_actions', {
          snapshot: 'before',
          actions: [{ kind: 'click', ref: 'n4' }],
          wait: { foundWhen: [{ op: 'textContains', ref: 'n3', value: '已删除' }] },
          finishAfter: 'summary',
        }),
      )
      .mockResolvedValueOnce(finalRound());
    const port = {
      observe: vi.fn().mockResolvedValue(orderPage),
      perform: vi.fn(async () => {
        sequence.push('perform');
        return {
          status: 'found' as const,
          observation: { ...orderPage, snapshot: 'after' },
        };
      }),
    };
    const requestToolApproval = vi.fn(async () => {
      sequence.push('approve');
      return { kind: 'approve-once' as const };
    });
    const onToolExecution: NonNullable<ChatStreamOptions['onToolExecution']> = vi.fn(
      async (execution) => {
        sequence.push(execution.phase ?? execution.status);
        expect(JSON.stringify(execution)).not.toContain('删除订单');
        return { kind: 'recorded' as const, execution };
      },
    );
    const answer = await askPage({
      pageOperations: port,
      requestToolApproval,
      onToolExecution,
      toolTurnId: 'local-turn',
    });
    expect(sequence).toEqual(['approve', 'claimed', 'perform', 'success']);
    expect(answer.toolCalls).toEqual([
      expect.objectContaining({
        id: vi.mocked(onToolExecution).mock.calls[0][0].id,
        serverName: '当前网页',
        status: 'success',
        turnId: 'local-turn',
      }),
    ]);
  });

  it('查询核验后即使省略 finishAfter，重新请求其他动作也只能读结果', async () => {
    const after = {
      ...orderPage,
      snapshot: 'after',
      nodes: orderPage.nodes.map((node) => ({ ...node, ref: node.ref + 'x' })),
    };
    const plan = {
      snapshot: 'before',
      actions: [{ kind: 'click', ref: 'n2' }],
      wait: { foundWhen: [{ op: 'pageChanged' }] },
    };
    mocks.requestStreamingRound
      .mockResolvedValueOnce(pageRound('observe_page'))
      .mockResolvedValueOnce(pageRound('perform_actions', plan))
      .mockResolvedValueOnce(
        pageRound('perform_actions', {
          ...plan,
          snapshot: 'after',
          actions: [{ kind: 'fill', ref: 'n1x', value: '不同值' }],
        }),
      )
      .mockResolvedValueOnce(finalRound());
    const port = {
      observe: vi.fn().mockResolvedValue(orderPage),
      perform: vi.fn().mockResolvedValue({ status: 'found', observation: after }),
    };
    const answer = await askPage({ pageOperations: port });
    expect(port.perform).toHaveBeenCalledTimes(1);
    const [, messages, tools] = mocks.requestStreamingRound.mock.calls[2];
    expect(
      tools.map((tool: { function: { name: string } }) => tool.function.name),
    ).toEqual(['observe_page']);
    expect(messages).toContainEqual(
      expect.objectContaining({
        role: 'tool',
        content: expect.stringContaining('上一批操作已核验'),
      }),
    );
    expect(answer.content).toBe('最终回答');
  });

  it('查询后支持继续点击新出现的动态详情按钮与翻页，并附带 changes 增量摘要且无需高危审批', async () => {
    const withNewRowAction: PageObservation = {
      ...orderPage,
      snapshot: 'queried',
      text: '订单 B002 已发货',
      nodes: [
        ...orderPage.nodes.map((node) => ({ ...node, ref: node.ref + 'q' })),
        { ref: 'detail-btn', role: 'button', name: '查看详情', scope: 'B002' },
      ],
    };
    const withDrawer: PageObservation = {
      ...withNewRowAction,
      snapshot: 'drawer-open',
      text: '订单 B002 物流轨迹：已签收',
      nodes: [
        ...withNewRowAction.nodes,
        { ref: 'dlg', role: 'dialog', name: '物流详情', scope: '', modal: true },
        { ref: 'next-page', role: 'button', name: '下一页', scope: '物流详情' },
      ],
    };
    const page2Drawer: PageObservation = {
      ...withDrawer,
      snapshot: 'drawer-page-2',
      text: '订单 B002 物流轨迹（第 2 页）：派送中',
    };
    const page3Drawer: PageObservation = {
      ...withDrawer,
      snapshot: 'drawer-page-3',
      text: '订单 B002 物流轨迹（第 3 页）：已揽收',
    };

    mocks.requestStreamingRound
      .mockResolvedValueOnce(pageRound('observe_page'))
      .mockResolvedValueOnce(pageRound('perform_actions', orderQuery, 'step-query'))
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          { snapshot: 'queried', actions: [{ kind: 'click', ref: 'detail-btn' }] },
          'step-open-drawer',
        ),
      )
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          { snapshot: 'drawer-open', actions: [{ kind: 'click', ref: 'next-page' }] },
          'step-next-1',
        ),
      )
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          { snapshot: 'drawer-page-2', actions: [{ kind: 'click', ref: 'next-page' }] },
          'step-next-2',
        ),
      )
      .mockResolvedValueOnce(finalRound());

    const approve = vi.fn();
    const port = {
      observe: vi.fn().mockResolvedValue(orderPage),
      perform: vi
        .fn()
        .mockResolvedValueOnce({ status: 'found', observation: withNewRowAction })
        .mockResolvedValueOnce({ status: 'observed', observation: withDrawer })
        .mockResolvedValueOnce({ status: 'observed', observation: page2Drawer })
        .mockResolvedValueOnce({ status: 'observed', observation: page3Drawer }),
    };

    const answer = await askPage(
      { pageOperations: port, requestToolApproval: approve },
      undefined,
      '查订单 B002 并打开详情翻看全部物流记录',
    );
    expect(approve).not.toHaveBeenCalled();
    expect(port.perform).toHaveBeenCalledTimes(4);
    const finalMessages = mocks.requestStreamingRound.mock.calls.at(
      -1,
    )?.[1] as OpenAIMessage[];
    expect(finalMessages).toContainEqual(
      expect.objectContaining({
        tool_call_id: 'step-open-drawer',
        content: expect.stringContaining('物流详情'),
      }),
    );
    expect(finalMessages).toContainEqual(
      expect.objectContaining({
        tool_call_id: 'step-next-2',
        content: expect.stringContaining('已揽收'),
      }),
    );
    expect(answer.content).toBe('最终回答');
  });

  it('问卷选项无需高风险审批，首批选择触发跳题重排后可在下一轮按新快照补填完成', async () => {
    const surveyInitial: PageObservation = {
      snapshot: 's-init',
      documentId: 'doc-survey',
      url: 'https://survey.example/form',
      title: '员工满意度调查',
      text: '1、工作年限 2、岗位满意度',
      nodes: [
        {
          ref: 'r-year',
          role: 'radio',
          name: '1-3年',
          scope: '1、工作年限',
          checked: false,
        },
        {
          ref: 'r-sat1',
          role: 'radio',
          name: 'B 满意',
          scope: '2、岗位满意度',
          checked: false,
        },
      ],
    };
    const surveyCascaded: PageObservation = {
      ...surveyInitial,
      snapshot: 's-after-1',
      text: '1、工作年限 2、关联追问满意度 3、岗位满意度',
      nodes: [
        {
          ref: 'r-year',
          role: 'radio',
          name: '1-3年',
          scope: '1、工作年限',
          checked: true,
        },
        {
          ref: 'r-rel',
          role: 'radio',
          name: 'B 满意',
          scope: '2、关联追问满意度',
          checked: false,
        },
        {
          ref: 'r-sat1',
          role: 'radio',
          name: 'B 满意',
          scope: '3、岗位满意度',
          checked: false,
        },
      ],
    };
    const surveyDone: PageObservation = {
      ...surveyCascaded,
      snapshot: 's-done',
      nodes: surveyCascaded.nodes.map((node) => ({ ...node, checked: true })),
    };

    mocks.requestStreamingRound
      .mockResolvedValueOnce(pageRound('observe_page'))
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          {
            snapshot: 's-init',
            actions: [
              { kind: 'click', ref: 'r-year' },
              { kind: 'click', ref: 'r-sat1' },
            ],
          },
          'batch-1',
        ),
      )
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          {
            snapshot: 's-after-1',
            actions: [
              { kind: 'click', ref: 'r-rel' },
              { kind: 'click', ref: 'r-sat1' },
            ],
          },
          'batch-2',
        ),
      )
      .mockResolvedValueOnce(finalRound());

    const approve = vi.fn();
    const port = {
      observe: vi.fn().mockResolvedValue(surveyInitial),
      perform: vi
        .fn()
        .mockResolvedValueOnce({
          status: 'observed',
          completedActions: 1,
          observation: surveyCascaded,
          message:
            '已执行前 1 步；页面选项或控件随后发生变化，自「B 满意」起的后续步骤未执行。请根据最新观察继续完成剩余操作。',
        })
        .mockResolvedValueOnce({
          status: 'observed',
          completedActions: 2,
          observation: surveyDone,
          message: '已点击并重新读取网页。请依据可见结果判断。',
        }),
    };

    const answer = await askPage(
      { pageOperations: port, requestToolApproval: approve },
      undefined,
      '帮我将所有表格填好，都是满意',
    );
    expect(approve).not.toHaveBeenCalled();
    expect(port.perform).toHaveBeenCalledTimes(2);
    const thirdCallMessages = mocks.requestStreamingRound.mock
      .calls[2]?.[1] as OpenAIMessage[];
    expect(thirdCallMessages).toContainEqual(
      expect.objectContaining({
        tool_call_id: 'batch-1',
        content: expect.stringContaining('2、关联追问满意度'),
      }),
    );
    expect(answer.content).toBe('最终回答');
  });

  it('支持检索后逐条进入跨站详情页、后退回列表并翻页，旧快照淘汰后仍完整保留跨页采集笔记', async () => {
    const searchHome: PageObservation = {
      snapshot: 's-home',
      documentId: 'doc-home',
      url: 'https://hub.example/search',
      title: '资讯检索',
      text: '请输入关键词检索',
      nodes: [
        { ref: 'q', role: 'searchbox', name: '关键词', scope: '' },
        { ref: 'btn-search', role: 'button', name: '搜索', scope: '' },
      ],
    };
    const resultsPage1 = (snapshot: string, canGoForward?: true): PageObservation => ({
      snapshot,
      documentId: 'doc-list-1',
      url: 'https://hub.example/results',
      title: '检索结果第1页',
      text: '共找到多篇技术文章',
      canGoBack: true,
      ...(canGoForward ? { canGoForward: true } : {}),
      nodes: [
        {
          ref: 'link-1',
          role: 'link',
          name: '文章一：边缘推理加速',
          scope: '',
          navigable: true,
        },
        {
          ref: 'link-2',
          role: 'link',
          name: '文章二：模型量化实践',
          scope: '',
          navigable: true,
        },
        { ref: 'next-p', role: 'button', name: '下一页', scope: '' },
      ],
    });
    const externalArticle1: PageObservation = {
      snapshot: 's-art-1',
      documentId: 'doc-art-1',
      url: 'https://ext-one.example/post',
      title: '文章一详情',
      text: '文章一完整正文：边缘推理延迟降低 40%。',
      canGoBack: true,
      // 模拟跨站只读保护：外部站点内所有 DOM 控件均被禁用，但仍允许调用 navigate 后退
      nodes: [
        { ref: 'ext-btn', role: 'button', name: '点赞', scope: '', disabled: true },
      ],
    };
    const externalArticle2: PageObservation = {
      snapshot: 's-art-2',
      documentId: 'doc-art-2',
      url: 'https://ext-two.example/post',
      title: '文章二详情',
      text: '文章二完整正文：端侧量化压缩至 4bit。',
      canGoBack: true,
      nodes: [],
    };
    const resultsPage2: PageObservation = {
      snapshot: 's-list-p2',
      documentId: 'doc-list-2',
      url: 'https://hub.example/results',
      title: '检索结果第2页',
      text: '第 2 页结果：文章三——投机采样吞吐提升 2 倍',
      canGoBack: true,
      nodes: [{ ref: 'prev-p', role: 'button', name: '上一页', scope: '' }],
    };

    mocks.requestStreamingRound
      .mockResolvedValueOnce(pageRound('observe_page'))
      // 先在起始页误调一次后退，验证越界拦截不会触发真实 perform
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          { snapshot: 's-home', actions: [{ kind: 'navigate', direction: 'back' }] },
          'blocked-initial-back',
        ),
      )
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          {
            snapshot: 's-home',
            actions: [
              { kind: 'fill', ref: 'q', value: '推理优化' },
              { kind: 'click', ref: 'btn-search' },
            ],
            wait: { foundWhen: [{ op: 'pageChanged' }] },
          },
          'submit-search',
        ),
      )
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          { snapshot: 's-list-1a', actions: [{ kind: 'click', ref: 'link-1' }] },
          'open-art-1',
        ),
      )
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          {
            snapshot: 's-art-1',
            actions: [{ kind: 'navigate', direction: 'back' }],
            note: '摘录1：边缘推理延迟降低40%',
          },
          'back-from-1',
        ),
      )
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          { snapshot: 's-list-1b', actions: [{ kind: 'click', ref: 'link-2' }] },
          'open-art-2',
        ),
      )
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          {
            snapshot: 's-art-2',
            actions: [{ kind: 'navigate', direction: 'back' }],
            note: '摘录2：端侧量化压缩至4bit',
          },
          'back-from-2',
        ),
      )
      .mockResolvedValueOnce(
        pageRound(
          'perform_actions',
          { snapshot: 's-list-1c', actions: [{ kind: 'click', ref: 'next-p' }] },
          'turn-page-2',
        ),
      )
      .mockResolvedValueOnce(finalRound());

    const approve = vi.fn();
    const port = {
      observe: vi.fn().mockResolvedValue(searchHome),
      perform: vi
        .fn()
        .mockResolvedValueOnce({
          status: 'found',
          completedActions: 2,
          observation: resultsPage1('s-list-1a'),
        })
        .mockResolvedValueOnce({
          status: 'found',
          completedActions: 1,
          observation: externalArticle1,
        })
        .mockResolvedValueOnce({
          status: 'observed',
          completedActions: 1,
          observation: resultsPage1('s-list-1b', true),
        })
        .mockResolvedValueOnce({
          status: 'found',
          completedActions: 1,
          observation: externalArticle2,
        })
        .mockResolvedValueOnce({
          status: 'observed',
          completedActions: 1,
          observation: resultsPage1('s-list-1c', true),
        })
        .mockResolvedValueOnce({
          status: 'observed',
          completedActions: 1,
          observation: resultsPage2,
        }),
    };

    const answer = await askPage(
      { pageOperations: port, requestToolApproval: approve },
      undefined,
      '搜索推理优化，逐篇点进前两条结果阅读，再翻到第二页一并汇总',
    );

    expect(approve).not.toHaveBeenCalled();
    expect(port.perform).toHaveBeenCalledTimes(6);

    // 验证在跨站只读文章页（全部 DOM 控件 disabled=true，但 canGoBack=true）仍保留 perform_actions 工具供后退
    const art1Tools = mocks.requestStreamingRound.mock.calls[4]?.[2] as {
      function: { name: string };
    }[];
    expect(art1Tools.map((t) => t.function.name)).toContain('perform_actions');

    const finalMessages = mocks.requestStreamingRound.mock.calls.at(
      -1,
    )?.[1] as OpenAIMessage[];
    expect(finalMessages).toContainEqual(
      expect.objectContaining({
        tool_call_id: 'blocked-initial-back',
        content: expect.stringContaining('起始页'),
      }),
    );
    // 早期详情页原始正文已按最近 2 页规则淘汰，但模型通过 note 记录的跨页摘录完整保留在最新工具返回与对应摘要中
    const allToolContent = finalMessages
      .filter((m) => m.role === 'tool')
      .map((m) => m.content)
      .join('\n');
    expect(allToolContent).not.toContain('文章一完整正文');
    expect(allToolContent).toContain('摘录1：边缘推理延迟降低40%');
    expect(allToolContent).toContain('摘录2：端侧量化压缩至4bit');
    expect(allToolContent).toContain('投机采样吞吐提升 2 倍');
    expect(answer.content).toBe('最终回答');
  });
});

describe('streamChat MCP 授权边界', () => {
  it('调用前已取消时不会发现工具或发起模型请求', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('已取消', 'AbortError'));

    await expect(
      streamChat(
        { title: '页面', url: 'https://page.example.com', content: '正文' },
        [{ role: 'user', content: '请搜索' }],
        settings,
        vi.fn(),
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.collectEnabledMcpTools).not.toHaveBeenCalled();
    expect(mocks.requestStreamingRound).not.toHaveBeenCalled();
  });

  it('没有审批处理器时默认拒绝且绝不执行', async () => {
    const result = await streamChat(
      { title: '页面', url: 'https://page.example.com', content: '正文' },
      [{ role: 'user', content: '请搜索' }],
      settings,
      vi.fn(),
    );

    expect(mocks.callMcpTool).not.toHaveBeenCalled();
    expect(result.toolCalls).toEqual([
      expect.objectContaining({ status: 'denied', toolName: 'search' }),
    ]);
    const secondMessages = mocks.requestStreamingRound.mock.calls[1][1];
    expect(secondMessages).toContainEqual(
      expect.objectContaining({
        role: 'tool',
        content: expect.stringContaining('用户拒绝'),
      }),
    );
  });

  it('批准一次后只执行一次，持久化摘要不包含完整结果', async () => {
    const requestToolApproval = vi.fn().mockResolvedValue({
      kind: 'approve-once',
    });
    const onToolExecution = vi.fn(async (execution) => ({
      kind: 'recorded' as const,
      execution,
    }));
    const result = await streamChat(
      { title: '页面', url: 'https://page.example.com', content: '正文' },
      [{ role: 'user', content: '请搜索' }],
      settings,
      vi.fn(),
      undefined,
      { requestToolApproval, onToolExecution, toolTurnId: 'turn-1' },
    );

    expect(requestToolApproval).toHaveBeenCalledTimes(1);
    expect(requestToolApproval.mock.calls[0][0]).toMatchObject({
      serverName: '测试 MCP',
      toolName: 'search',
      risk: { level: 'high', requiresApproval: true },
    });
    expect(mocks.callMcpTool).toHaveBeenCalledTimes(1);
    expect(onToolExecution.mock.calls.map(([call]) => call.status)).toEqual([
      'unknown',
      'success',
    ]);
    expect(onToolExecution.mock.calls[0][0]).toMatchObject({
      phase: 'claimed',
      claimedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect(onToolExecution.mock.calls[1][0]).toMatchObject({
      operationKey: expect.stringMatching(/^sha256-v1:[a-f0-9]{64}$/),
      turnId: 'turn-1',
    });
    expect(result.toolCalls[0]).toMatchObject({
      status: 'success',
      summary: expect.stringContaining('完整结果未保存'),
    });
    expect(JSON.stringify(result.toolCalls)).not.toContain('private remote result');
  });

  it('工具成功后后续模型轮次失败时，成功审计已先持久化', async () => {
    mocks.requestStreamingRound.mockReset();
    mocks.requestStreamingRound
      .mockResolvedValueOnce(toolRound())
      .mockRejectedValueOnce(new Error('后续模型轮次失败'));
    const onToolExecution = vi.fn(async (execution) => ({
      kind: 'recorded' as const,
      execution,
    }));

    await expect(
      streamChat(
        { title: '页面', url: 'https://page.example.com', content: '正文' },
        [{ role: 'user', content: '请搜索' }],
        settings,
        vi.fn(),
        undefined,
        {
          requestToolApproval: vi.fn().mockResolvedValue({ kind: 'approve-once' }),
          onToolExecution,
          toolTurnId: 'turn-1',
        },
      ),
    ).rejects.toThrow('后续模型轮次失败');

    expect(onToolExecution.mock.calls.map(([call]) => call.status)).toEqual([
      'unknown',
      'success',
    ]);
    expect(mocks.callMcpTool).toHaveBeenCalledTimes(1);
  });

  it('MCP isError 作为结果未知持久化，不误报成功', async () => {
    mocks.callMcpTool.mockResolvedValueOnce({
      text: '远端返回的敏感错误',
      isError: true,
    });
    const onToolExecution = vi.fn(async (execution) => ({
      kind: 'recorded' as const,
      execution,
    }));

    const result = await streamChat(
      { title: '页面', url: 'https://page.example.com', content: '正文' },
      [{ role: 'user', content: '请执行' }],
      settings,
      vi.fn(),
      undefined,
      {
        requestToolApproval: vi.fn().mockResolvedValue({ kind: 'approve-once' }),
        onToolExecution,
        toolTurnId: 'turn-1',
      },
    );

    expect(result.toolCalls[0]).toMatchObject({ status: 'unknown' });
    expect(JSON.stringify(result.toolCalls)).not.toContain('敏感错误');
    expect(onToolExecution.mock.calls.at(-1)?.[0]).toMatchObject({
      status: 'unknown',
      phase: 'in-doubt',
      operationKey: expect.any(String),
      turnId: 'turn-1',
    });
  });

  it('审计写入不可用时 fail closed，不执行已批准工具', async () => {
    const result = await streamChat(
      { title: '页面', url: 'https://page.example.com', content: '正文' },
      [{ role: 'user', content: '请搜索' }],
      settings,
      vi.fn(),
      undefined,
      { requestToolApproval: vi.fn().mockResolvedValue({ kind: 'approve-once' }) },
    );

    expect(mocks.callMcpTool).not.toHaveBeenCalled();
    expect(result.toolCalls[0]).toMatchObject({ status: 'error' });
  });

  it('同一 user turn 的相同操作已成功时不重复调用远端', async () => {
    const prior = {
      id: 'prior-execution',
      serverName: '测试 MCP',
      toolName: 'search',
      status: 'success' as const,
      summary: '先前已成功',
    };
    const onToolExecution = vi.fn().mockResolvedValue({
      kind: 'already-success',
      execution: prior,
    });

    const result = await streamChat(
      { title: '页面', url: 'https://page.example.com', content: '正文' },
      [{ role: 'user', content: '请搜索' }],
      settings,
      vi.fn(),
      undefined,
      {
        requestToolApproval: vi.fn().mockResolvedValue({ kind: 'approve-once' }),
        onToolExecution,
        toolTurnId: 'turn-1',
      },
    );

    expect(mocks.callMcpTool).not.toHaveBeenCalled();
    expect(result.toolCalls).toEqual([prior]);
    const secondMessages = mocks.requestStreamingRound.mock.calls[1][1];
    expect(secondMessages).toContainEqual(
      expect.objectContaining({
        role: 'tool',
        content: expect.stringContaining('未重复执行'),
      }),
    );
  });

  it('审批回调返回未知值时安全拒绝，不会落入批准分支', async () => {
    const requestToolApproval = vi.fn().mockResolvedValue({ kind: 'unexpected' });
    const result = await streamChat(
      { title: '页面', url: 'https://page.example.com', content: '正文' },
      [{ role: 'user', content: '请搜索' }],
      settings,
      vi.fn(),
      undefined,
      { requestToolApproval },
    );

    expect(mocks.callMcpTool).not.toHaveBeenCalled();
    expect(result.toolCalls[0]).toMatchObject({ status: 'denied' });
  });

  it('参数 JSON 或 Schema 校验失败时不询问、不执行', async () => {
    mocks.requestStreamingRound.mockReset();
    mocks.requestStreamingRound
      .mockResolvedValueOnce(toolRound('{bad'))
      .mockResolvedValueOnce(finalRound());
    const requestToolApproval = vi.fn();

    const result = await streamChat(
      { title: '页面', url: 'https://page.example.com', content: '正文' },
      [{ role: 'user', content: '请搜索' }],
      settings,
      vi.fn(),
      undefined,
      { requestToolApproval },
    );

    expect(requestToolApproval).not.toHaveBeenCalled();
    expect(mocks.callMcpTool).not.toHaveBeenCalled();
    expect(result.toolCalls[0]).toMatchObject({
      status: 'error',
      summary: '参数校验失败，工具未执行',
    });
  });

  it('等待审批时取消会终止整轮且不执行工具', async () => {
    const controller = new AbortController();
    const requestToolApproval = vi.fn(
      (_request, signal: AbortSignal) =>
        new Promise<ToolApprovalDecision>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          controller.abort(new DOMException('用户停止', 'AbortError'));
        }),
    );

    await expect(
      streamChat(
        { title: '页面', url: 'https://page.example.com', content: '正文' },
        [{ role: 'user', content: '请搜索' }],
        settings,
        vi.fn(),
        controller.signal,
        { requestToolApproval },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.callMcpTool).not.toHaveBeenCalled();
    expect(mocks.requestStreamingRound).toHaveBeenCalledTimes(1);
  });

  it('工具开始后取消会先把 claimed 审计收敛为 in-doubt', async () => {
    const controller = new AbortController();
    const onToolExecution = vi.fn(async (execution) => ({
      kind: 'recorded' as const,
      execution,
    }));
    mocks.callMcpTool.mockImplementationOnce(async () => {
      controller.abort(new DOMException('用户停止', 'AbortError'));
      throw controller.signal.reason;
    });

    await expect(
      streamChat(
        { title: '页面', url: 'https://page.example.com', content: '正文' },
        [{ role: 'user', content: '请执行' }],
        settings,
        vi.fn(),
        controller.signal,
        {
          requestToolApproval: vi.fn().mockResolvedValue({ kind: 'approve-once' }),
          onToolExecution,
          toolTurnId: 'turn-1',
        },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(onToolExecution.mock.calls.map(([call]) => [call.status, call.phase])).toEqual(
      [
        ['unknown', 'claimed'],
        ['unknown', 'in-doubt'],
      ],
    );
  });

  it('claim 落盘期间取消也会收敛 in-doubt，不调用远端', async () => {
    const controller = new AbortController();
    const onToolExecution = vi.fn(async (execution) => {
      if (execution.phase === 'claimed') {
        controller.abort(new DOMException('用户停止', 'AbortError'));
      }
      return { kind: 'recorded' as const, execution };
    });

    await expect(
      streamChat(
        { title: '页面', url: 'https://page.example.com', content: '正文' },
        [{ role: 'user', content: '请执行' }],
        settings,
        vi.fn(),
        controller.signal,
        {
          requestToolApproval: vi.fn().mockResolvedValue({ kind: 'approve-once' }),
          onToolExecution,
          toolTurnId: 'turn-1',
        },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(mocks.callMcpTool).not.toHaveBeenCalled();
    expect(onToolExecution.mock.calls.map(([call]) => call.phase)).toEqual([
      'claimed',
      'in-doubt',
    ]);
  });
});
