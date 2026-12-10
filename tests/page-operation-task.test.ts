import { afterEach, describe, expect, it, vi } from 'vitest';
import { PageOperationTask, type PageTaskStatus } from '@/services/page-operation-task';
import { PageTargetChangedBeforeAction } from '@/utils/errors';
import type { PageAction, PageObservation, PagePlan } from '@/types/page-operation';

const url = 'https://example.test/orders';
function view(snapshot: string, order?: string): PageObservation {
  return {
    snapshot,
    documentId: 'orders',
    url,
    title: '订单',
    text: order ?? '暂无数据',
    nodes: [
      { ref: 'input', role: 'searchbox', name: '订单号', scope: '' },
      { ref: 'go', role: 'button', name: '查询', scope: '' },
      {
        ref: snapshot + '-table',
        role: 'table',
        name: '结果',
        scope: '',
        columns: ['订单号'],
        rows: order ? [[order]] : [],
        rowCount: order ? 1 : 0,
      },
    ],
  };
}

const query: PagePlan = {
  snapshot: 'before',
  actions: [
    { kind: 'fill', ref: 'input', value: 'B002' },
    { kind: 'click', ref: 'go' },
  ],
  wait: {
    foundWhen: [
      { op: 'rowEquals', ref: 'before-table', column: '订单号', value: 'B002' },
    ],
    emptyWhen: [{ op: 'empty', ref: 'before-table' }],
  },
};

function setup() {
  const before = view('before');
  const observe = vi.fn(async (): Promise<PageObservation> => before);
  const executor = {
    observe,
    inspect: vi.fn(async () => view('at-click')),
    perform: vi.fn(async (_id: string, _action: PageAction) => {}),
    verifyFields: vi.fn(async () => ['杭州市']),
    close: vi.fn(async () => {}),
  };
  const status = vi.fn<(state: PageTaskStatus) => void>();
  const open = vi.fn(async () => executor);
  const controller = new AbortController();
  const task = new PageOperationTask(7, url, controller.signal, status, undefined, open);
  return { task, open, executor, status, signal: controller.signal, before };
}

afterEach(() => vi.useRealTimers());

describe('当前标签页的一次操作', () => {
  it('打开模式时不连接 Chrome，观察时才连接原标签页', async () => {
    const { task, open, executor, signal } = setup();
    expect(open).not.toHaveBeenCalled();
    await task.observe(signal);
    await task.close();
    expect(open.mock.calls).toHaveLength(1);
    expect(open).toHaveBeenCalledWith(7, url, expect.any(AbortSignal), undefined);
    expect(executor.close).toHaveBeenCalledOnce();
  });

  it('验证码暂停后读新表，只执行一次填写和一次查询', async () => {
    const { task, executor, signal, before, status } = setup();
    vi.useFakeTimers();
    await task.observe(signal);
    executor.inspect
      .mockResolvedValueOnce(view('at-click'))
      .mockResolvedValueOnce({ ...before, challenge: true })
      .mockResolvedValue(view('polled', 'B002'));
    executor.observe.mockResolvedValue(view('after', 'B002'));
    const result = task.perform(query, signal);
    await vi.advanceTimersByTimeAsync(1);
    expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'paused' }));
    expect(executor.perform).toHaveBeenCalledTimes(2);
    task.resume();
    await expect(result).resolves.toMatchObject({
      status: 'found',
      completedActions: 2,
      observation: { snapshot: 'after' },
    });
    expect(executor.perform).toHaveBeenCalledTimes(2);
    await task.close();
  });

  it('填写结果采用控件的回读标签', async () => {
    const { task, signal } = setup();
    await task.observe(signal);
    const result = await task.perform(
      { snapshot: 'before', actions: [{ kind: 'select', ref: 'input', value: '杭州' }] },
      signal,
    );
    expect(result.message).toContain('「杭州市」');
    await task.close();
  });

  it('前后相同的空表在 60 秒到期后暂停，继续等待保留原查询的证据', async () => {
    vi.useFakeTimers();
    const { task, executor, status, signal } = setup();
    await task.observe(signal);
    const result = task.perform(query, signal);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'paused' }));
    executor.inspect.mockResolvedValue(view('poll-late', 'B002'));
    executor.observe.mockResolvedValue(view('late', 'B002'));
    task.resume();
    await expect(result).resolves.toMatchObject({ status: 'found' });
    expect(executor.perform).toHaveBeenCalledTimes(2);
    await task.close();
  });

  it('操作目标已替换时暂停，停止释放连接并丢弃后续动作', async () => {
    const { task, executor, status, signal } = setup();
    vi.useFakeTimers();
    await task.observe(signal);
    executor.perform.mockRejectedValueOnce(new Error('控件已变化'));
    const result = task.perform(query, signal);
    const stopped = expect(result).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(1);
    expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'paused' }));
    await task.close();
    task.resume();
    await stopped;
    expect(executor.perform).toHaveBeenCalledTimes(1);
    expect(executor.close).toHaveBeenCalledOnce();
  });

  it('阅读链接在打开前失效时交回新观察，原点击没有发出', async () => {
    const { task, executor, signal, before } = setup();
    const link = {
      ref: 'news1',
      name: '新闻',
      role: 'link',
      scope: '结果',
      navigable: true as const,
    };
    executor.observe.mockResolvedValueOnce({ ...before, nodes: [link] });
    await task.observe(signal);
    executor.perform.mockRejectedValueOnce(new PageTargetChangedBeforeAction());
    const result = await task.perform(
      { snapshot: before.snapshot, actions: [{ kind: 'click', ref: link.ref }] },
      signal,
    );
    expect(result).toMatchObject({
      status: 'observed',
      actionNotDispatched: true,
      completedActions: 0,
      observation: before,
    });
    expect(task.attemptedAction).toBe(false);
    expect(executor.perform).toHaveBeenCalledOnce();
    await task.close();
  });

  it('无等待条件的表单批量选择中途触发选项联动变化时，不暂停任务并直接返回新快照继续执行', async () => {
    const { task, executor, status, signal } = setup();
    const initialSurvey: PageObservation = {
      snapshot: 'survey-1',
      documentId: 'survey',
      url: 'https://example.test/survey',
      title: '满意度问卷',
      text: '1、婚姻情况 2、工作岗位满意度',
      nodes: [
        {
          ref: 'q1-a',
          role: 'radio',
          name: 'A 未婚',
          scope: '1、婚姻情况',
          checked: false,
        },
        {
          ref: 'q2-b',
          role: 'radio',
          name: 'B 满意',
          scope: '2、工作岗位满意度',
          checked: false,
        },
      ],
    };
    const updatedSurvey: PageObservation = {
      ...initialSurvey,
      snapshot: 'survey-2',
      text: '1、婚姻情况 * 预计结婚时间 3、工作岗位满意度',
      nodes: [
        {
          ref: 'q1-a',
          role: 'radio',
          name: 'A 未婚',
          scope: '1、婚姻情况',
          checked: true,
        },
        {
          ref: 'q1b-1',
          role: 'radio',
          name: '一年内',
          scope: '预计结婚时间',
          checked: false,
        },
        {
          ref: 'q2-b',
          role: 'radio',
          name: 'B 满意',
          scope: '3、工作岗位满意度',
          checked: false,
        },
      ],
    };

    executor.observe
      .mockResolvedValueOnce(initialSurvey)
      .mockResolvedValueOnce(updatedSurvey);
    await task.observe(signal);

    executor.perform
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new PageTargetChangedBeforeAction());

    const result = await task.perform(
      {
        snapshot: 'survey-1',
        actions: [
          { kind: 'click', ref: 'q1-a' },
          { kind: 'click', ref: 'q2-b' },
        ],
      },
      signal,
    );

    expect(status).not.toHaveBeenCalledWith(expect.objectContaining({ phase: 'paused' }));
    expect(result).toMatchObject({
      status: 'observed',
      completedActions: 1,
      observation: { snapshot: 'survey-2' },
    });
    expect(result.message).toContain('已执行前 1 步');
    expect(task.attemptedAction).toBe(true);
    await task.close();
  });

  it('支持在已记录的任务历史内执行同标签页后退并重新读取页面', async () => {
    const { task, executor, status, signal } = setup();
    const detailView: PageObservation = {
      ...view('detail-1', '文章正文'),
      url: 'https://article.example/post-1',
      canGoBack: true,
    };
    const listView: PageObservation = {
      ...view('list-returned'),
      canGoForward: true,
    };
    executor.observe.mockResolvedValueOnce(detailView).mockResolvedValueOnce(listView);
    await task.observe(signal);

    const result = await task.perform(
      {
        snapshot: 'detail-1',
        actions: [{ kind: 'navigate', direction: 'back' }],
      },
      signal,
    );

    expect(executor.perform).toHaveBeenCalledWith('detail-1', {
      kind: 'navigate',
      direction: 'back',
    });
    expect(status).toHaveBeenCalledWith({
      phase: 'working',
      message: '正在后退到上一页…',
    });
    expect(result).toMatchObject({
      status: 'observed',
      completedActions: 1,
      observation: { snapshot: 'list-returned', canGoForward: true },
    });
    expect(result.message).toContain('已后退到上一页');
    await task.close();
  });
});
