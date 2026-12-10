import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  PageNode,
  PageObservation,
  PageWaitConditions,
} from '@/types/page-operation';
import { parsePagePlan } from '@/services/page-operation-schema';
import {
  checkPageWait,
  createPageWait,
  PAGE_WAIT_TIMEOUT_MS,
  rebasePageWait,
  validatePlanObservation,
  waitForPageResult,
} from '@/services/page-operation-verification';

const orders: PageNode = {
  ref: 'table1',
  role: 'table',
  name: '',
  scope: '订单列表',
  columns: ['订单号', '状态'],
  rows: [['A001', '完成']],
  rowCount: 1,
};
const summary: PageNode = {
  ref: 'summary1',
  role: 'status',
  name: '查询摘要',
  scope: '订单列表',
  text: 'A001 共 1 条',
};
const page = (
  nodes: PageNode[],
  patch: Partial<PageObservation> = {},
): PageObservation => ({
  snapshot: 'S1',
  documentId: 'doc1',
  url: 'https://example.test/orders',
  title: '订单',
  text: '当前订单列表',
  nodes,
  ...patch,
});
const query: PageWaitConditions = {
  foundWhen: [
    { op: 'textEquals', ref: summary.ref, value: 'B002 共 1 条' },
    { op: 'rowEquals', ref: orders.ref, column: '订单号', value: 'B002' },
  ],
  emptyWhen: [
    { op: 'textEquals', ref: summary.ref, value: 'B002 共 0 条' },
    { op: 'empty', ref: orders.ref },
  ],
};
const waitEmpty: PageWaitConditions = { emptyWhen: [{ op: 'empty', ref: orders.ref }] };
const emptyOrders = { ...orders, rows: [], rowCount: 0 };

afterEach(() => vi.useRealTimers());

describe('网页操作的协议和观察范围', () => {
  const plan = { snapshot: 'S1', actions: [{ kind: 'click', ref: 'go' }], wait: query };
  const baseline = page([
    orders,
    summary,
    { role: 'button', name: '查询', scope: '', ref: 'go' },
  ]);

  it('绑定动作及条件后才允许执行，不接受旧快照或凭空指定的列', () => {
    expect(() => validatePlanObservation(parsePagePlan(plan), baseline)).not.toThrow();
    expect(() =>
      validatePlanObservation(parsePagePlan(plan), { ...baseline, snapshot: 'S2' }),
    ).toThrow('快照');
    expect(() =>
      createPageWait(baseline, {
        foundWhen: [{ op: 'rowEquals', ref: 'table1', column: '不存在', value: 'B002' }],
      }),
    ).toThrow('指定列');
    expect(() =>
      createPageWait(baseline, {
        foundWhen: [{ op: 'textContains', ref: 'go', value: '查询' }],
      }),
    ).toThrow('查询凭据');
    expect(() =>
      validatePlanObservation(
        parsePagePlan({
          snapshot: baseline.snapshot,
          actions: [{ kind: 'navigate', direction: 'back' }],
        }),
        baseline,
      ),
    ).toThrow('可后退');
    expect(() =>
      validatePlanObservation(
        parsePagePlan({
          snapshot: baseline.snapshot,
          actions: [{ kind: 'navigate', direction: 'back' }],
        }),
        { ...baseline, canGoBack: true },
      ),
    ).not.toThrow();
  });

  it.each([
    { ...plan, actions: [{ kind: 'evaluate', ref: 'go', value: 'document.forms' }] },
    { ...plan, actions: [{ kind: 'click', ref: 'go', selector: '*' }] },
    { ...plan, actions: [{ kind: 'navigate', direction: 'reload' }] },
    { ...plan, actions: [{ kind: 'navigate', direction: 'back', ref: 'go' }] },
    { ...plan, wait: { foundWhen: [] } },
    { ...plan, wait: { emptyWhen: [{ op: 'pageChanged' }] } },
    { ...plan, actions: Array.from({ length: 9 }, () => ({ kind: 'click', ref: 'go' })) },
  ])('拒绝未定义或无界的参数', (data) => {
    expect(() => parsePagePlan(data)).toThrow();
  });
});

describe('按本次查询的新证据核验', () => {
  it('输入引起的表格变化只作为点击前基线，重绘节点引用被更新', () => {
    const beforeInput = createPageWait(page([orders, summary]), query);
    const filled = page(
      [
        { ...orders, ref: 'new-table', rows: [['B002', '待发货']] },
        { ...summary, ref: 'new-summary', text: 'B002 共 1 条' },
      ],
      { snapshot: 'S2' },
    );
    const beforeClick = rebasePageWait(beforeInput, filled);
    expect([...beforeClick.anchors.keys()]).toEqual(['new-summary', 'new-table']);
    expect(checkPageWait(beforeClick, filled).status).toBe('pending');
    expect(() => rebasePageWait(beforeInput, page([]))).toThrow('唯一定位');
    expect(() => rebasePageWait(beforeInput, { ...filled, documentId: 'other' })).toThrow(
      '页面已变化',
    );
  });
  it('同一批状态中条件必须全部满足；换表后仍在订单分组按列名匹配', () => {
    const wait = createPageWait(page([orders, summary]), query);
    const newSummary = { ...summary, ref: 'summary2', text: 'B002 共 1 条' };
    const newTable = {
      ...orders,
      ref: 'table2',
      columns: ['状态', '订单号'],
      rows: [['待发货', 'B002']],
    };
    const log = { ...newTable, ref: 'log', scope: '操作日志' };
    const check = (nodes: PageNode[]) => checkPageWait(wait, page(nodes)).status;
    expect(check([newSummary, orders, log])).toBe('pending');
    expect(check([newSummary, log])).toBe('pending');
    expect(check([newTable, summary, log])).toBe('pending');
    expect(check([newSummary, newTable, log])).toBe('found');
    expect(check([newSummary, newTable, { ...newTable, ref: 'table3' }])).toBe(
      'ambiguous',
    );
  });

  it('查询回显、零数据行都到位才返回空；移除表格或未知行数不能当成 0', () => {
    const wait = createPageWait(page([orders, summary]), query);
    const emptySummary = { ...summary, text: 'B002 共 0 条' };
    const check = (nodes: PageNode[]) => checkPageWait(wait, page(nodes)).status;
    expect(check([emptySummary])).toBe('pending');
    expect(check([emptySummary, { ...emptyOrders, rowCount: undefined }])).toBe(
      'pending',
    );
    expect(check([emptySummary, { ...emptyOrders, busy: true }])).toBe('pending');
    expect(check([emptySummary, emptyOrders])).toBe('empty');
  });

  it('空到空必须看到目标自己的新加载周期；无关区域加载或节点替换不算', () => {
    const log = { ...orders, ref: 'log', scope: '操作日志', busy: true };
    const wait = createPageWait(page([emptyOrders, log]), waitEmpty);
    const replaced = { ...emptyOrders, ref: 'fresh' };
    const check = (nodes: PageNode[]) => checkPageWait(wait, page(nodes)).status;
    expect(check([replaced, { ...log, busy: false }])).toBe('pending');
    expect(check([log])).toBe('pending');
    expect(check([replaced, log])).toBe('pending');
    expect(check([{ ...replaced, busy: true }, log])).toBe('pending');
    expect(check([replaced, log])).toBe('empty');
  });

  it('在本次点击前就运行的加载周期不能证明空到空', () => {
    const wait = createPageWait(page([{ ...emptyOrders, busy: true }]), waitEmpty);
    expect(checkPageWait(wait, page([emptyOrders])).status).toBe('pending');
  });

  it('以前的查询仍在加载时，它刚返回的空结果也不能归给本次点击', () => {
    const wait = createPageWait(page([{ ...orders, busy: true }]), waitEmpty);
    expect(checkPageWait(wait, page([emptyOrders])).status).toBe('pending');
    expect(checkPageWait(wait, page([{ ...emptyOrders, busy: true }])).status).toBe(
      'pending',
    );
    expect(checkPageWait(wait, page([emptyOrders])).status).toBe('empty');
  });

  it('同编号跨文档或跳到另一页时不自动续用原表', () => {
    const wait = createPageWait(page([orders]), waitEmpty);
    expect(checkPageWait(wait, page([emptyOrders], { documentId: 'doc2' })).status).toBe(
      'navigation',
    );
    expect(
      checkPageWait(wait, page([emptyOrders], { url: 'https://example.test/log' }))
        .status,
    ).toBe('navigation');
  });

  it('验证码优先暂停，原 tracker 等待验证完成后出现的新页面', () => {
    vi.useFakeTimers();
    const wait = createPageWait(page([]), { foundWhen: [{ op: 'pageChanged' }] });
    expect(
      checkPageWait(
        wait,
        page([], { documentId: 'challenge', text: '请验证', challenge: true }),
      ).status,
    ).toBe('captcha');
    expect(
      checkPageWait(wait, page([], { url: 'https://example.test/result' })).status,
    ).toBe('pending');
    const result = page([], { documentId: 'result', text: '今日报价' });
    expect(checkPageWait(wait, result).status).toBe('pending');
    vi.advanceTimersByTime(800);
    expect(checkPageWait(wait, result).status).toBe('found');
  });

  it('新文档的页面壳、忙碌主区域和只写加载中的首帧不算已就绪', () => {
    vi.useFakeTimers();
    const wait = createPageWait(page([]), { foundWhen: [{ op: 'pageChanged' }] });
    const frame = (text: string, loading = false) =>
      page([], { documentId: 'doc2', text, loading });
    for (const shell of [frame('导航', true), frame('导航\n正在加载…'), frame('')]) {
      expect(checkPageWait(wait, shell).status).toBe('pending');
      vi.advanceTimersByTime(1200);
      expect(checkPageWait(wait, shell).status).toBe('pending');
    }
    expect(checkPageWait(wait, frame('第一条')).status).toBe('pending');
    vi.advanceTimersByTime(300);
    expect(checkPageWait(wait, frame('第一条 第二条')).status).toBe('pending');
    vi.advanceTimersByTime(400);
    expect(checkPageWait(wait, frame('第一条 第二条')).status).toBe('pending');
    vi.advanceTimersByTime(400);
    expect(checkPageWait(wait, frame('第一条 第二条')).status).toBe('found');
  });

  it('单页应用不重载文档且不改路径时，局部内容刷新并稳定后也能完成 pageChanged', () => {
    vi.useFakeTimers();
    const wait = createPageWait(page([]), { foundWhen: [{ op: 'pageChanged' }] });
    // 同 documentId、同 URL，初始正文未变时仍等待
    expect(checkPageWait(wait, page([])).status).toBe('pending');
    // 异步渲染加载态不提前结束
    expect(
      checkPageWait(wait, page([], { text: '正在加载…', loading: true })).status,
    ).toBe('pending');
    // 同文档渲染出新结果，稳定 650ms 后命中 found
    const spaUpdated = page(
      [{ ref: 'card1', role: 'article', name: '动态检索结果', scope: '' }],
      { text: '动态检索结果：共找到 5 条记录' },
    );
    expect(checkPageWait(wait, spaUpdated).status).toBe('pending');
    vi.advanceTimersByTime(700);
    expect(checkPageWait(wait, spaUpdated).status).toBe('found');
  });
});

describe('等待、取消和继续', () => {
  it('轮询命中后，交给模型的快照仍须有同一结果', async () => {
    vi.useFakeTimers();
    const original = page([orders]);
    const match = page([emptyOrders]);
    const inspect = vi.fn(async () => match);
    const observeResult = vi
      .fn(async () => ({ ...match, snapshot: 'fresh' }))
      .mockResolvedValueOnce(original);
    const result = waitForPageResult(
      createPageWait(original, waitEmpty),
      inspect,
      new AbortController().signal,
      { observeResult },
    );
    await vi.advanceTimersByTimeAsync(500);
    await expect(result).resolves.toMatchObject({
      status: 'empty',
      observation: { snapshot: 'fresh' },
    });
    expect(observeResult).toHaveBeenCalledTimes(2);
  });

  it('60 秒无证据报告超时，继续只读取，不会重放原动作', async () => {
    vi.useFakeTimers();
    const current = page([emptyOrders]);
    const wait = createPageWait(current, waitEmpty);
    const onWaiting = vi.fn();
    const signal = new AbortController().signal;
    const observe = vi.fn(async () => current);
    const waiting = waitForPageResult(wait, observe, signal, { onWaiting });
    await vi.advanceTimersByTimeAsync(3000);
    expect(onWaiting).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(PAGE_WAIT_TIMEOUT_MS - 3000);
    expect((await waiting).status).toBe('timeout');
    observe.mockResolvedValueOnce(page([{ ...emptyOrders, busy: true }]));
    const continued = waitForPageResult(wait, observe, signal);
    await vi.advanceTimersByTimeAsync(500);
    expect((await continued).status).toBe('empty');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('底层观察挂起时仍可停止，并及时清除计时器', async () => {
    vi.useFakeTimers();
    const wait = createPageWait(page([orders]), waitEmpty);
    const abort = new AbortController();
    const observe = vi.fn(() => new Promise<PageObservation>(() => {}));
    const promise = waitForPageResult(wait, observe, abort.signal);
    abort.abort(new Error('停止'));
    await expect(promise).rejects.toThrow('停止');
    expect(observe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
