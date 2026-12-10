import type {
  PageCondition,
  PageNode,
  PageObservation,
  PagePlan,
  PageWaitConditions,
} from '@/types/page-operation';

/** 超时只结束本次等待，之后可继续使用原 tracker，无需重放操作。 */
export const PAGE_WAIT_TIMEOUT_MS = 60_000;

/** found/empty 均要求新的结果证据；其余终态交由上层暂停处理。 */
export interface PageWaitResult {
  status: 'found' | 'empty' | 'captcha' | 'timeout' | 'ambiguous' | 'navigation';
  observation: PageObservation;
}

/** 保存操作前的语义绑定及目标区域确实发生过的加载周期。 */
export interface PageWaitTracker {
  baseline: PageObservation;
  conditions: PageWaitConditions;
  last: PageObservation;
  anchors: Map<string, PageNode>;
  busy: Map<string, boolean>;
  started: Set<string>;
  completed: Set<string>;
  candidatePage?: {
    documentId: string;
    url: string;
    text: string;
    nodeKey: string;
    since: number;
  };
}

const controlRoles = new Set([
  'button',
  'checkbox',
  'combobox',
  'link',
  'menuitem',
  'option',
  'radio',
  'searchbox',
  'slider',
  'spinbutton',
  'switch',
  'textbox',
]);
const tableRoles = new Set(['table', 'grid', 'treegrid']);

function normalized(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function equal(left: string, right: string): boolean {
  return normalized(left) === normalized(right);
}

function matchesAnchor(anchor: PageNode, node: PageNode): boolean {
  if (
    anchor.role !== node.role ||
    !equal(anchor.scope, node.scope) ||
    !equal(anchor.name, node.name)
  ) {
    return false;
  }
  // 绑定时的表头应仍然存在；列顺序可以在重绘后改变。
  return (
    !anchor.columns ||
    anchor.columns.every((col) => node.columns?.some((current) => equal(col, current)))
  );
}

function tableColumn(node: PageNode, column: string): number {
  const columns = node.columns ?? [];
  const index = columns.findIndex((col) => equal(col, column));
  // 两个“订单号”列时无法确定应该检查的是哪一列。
  return index >= 0 && columns.findLastIndex((col) => equal(col, column)) === index
    ? index
    : -1;
}

function validateCondition(condition: PageCondition, node: PageNode): void {
  if (controlRoles.has(node.role))
    throw new Error('请使用结果区域核验结果，输入控件不能作为查询凭据。');
  if ('value' in condition && !normalized(condition.value))
    throw new Error('完成条件不能使用空白文本。');
  if (condition.op === 'empty' || condition.op === 'rowEquals') {
    if (!tableRoles.has(node.role)) throw new Error('数据行条件需要选择表格或数据网格。');
  }
  if (condition.op === 'rowEquals' && tableColumn(node, condition.column) < 0) {
    throw new Error('目标表中没有可唯一识别的指定列。');
  }
}

/** 在输入或点击之前，将全部完成条件绑定到操作前观察到的输出区域。 */
export function createPageWait(
  baseline: PageObservation,
  conditions: PageWaitConditions,
): PageWaitTracker {
  const anchors = new Map<string, PageNode>();
  for (const item of [...(conditions.foundWhen ?? []), ...(conditions.emptyWhen ?? [])]) {
    if (item.op === 'pageChanged') continue;
    const anchor = baseline.nodes.find((node) => node.ref === item.ref);
    if (!anchor) throw new Error('等待条件引用了快照中不存在的区域。');
    validateCondition(item, anchor);
    if (baseline.nodes.filter((node) => matchesAnchor(anchor, node)).length !== 1) {
      throw new Error('观察区域有多个相同候选，请选择更明确的目标。');
    }
    anchors.set(item.ref, anchor);
  }
  return {
    baseline,
    conditions,
    last: baseline,
    anchors,
    busy: new Map([...anchors].map(([ref, node]) => [ref, !!node.busy])),
    started: new Set(),
    completed: new Set(),
  };
}

/** 校验动作目标和结果目标；禁止执行一半后才发现余下的参数已失效。 */
export function validatePlanObservation(
  plan: PagePlan,
  observation: PageObservation,
): void {
  if (observation.challenge) throw new Error('页面需要人工验证。');
  if (plan.snapshot !== observation.snapshot)
    throw new Error('操作引用的页面快照已失效，请重新观察。');
  for (const action of plan.actions) {
    if (action.kind === 'navigate') {
      if (action.direction === 'back' && !observation.canGoBack) {
        throw new Error('当前页面没有可后退的记录，请重新观察。');
      }
      if (action.direction === 'forward' && !observation.canGoForward) {
        throw new Error('当前页面没有可前进的记录，请重新观察。');
      }
      continue;
    }
    const node = observation.nodes.find((candidate) => candidate.ref === action.ref);
    if (!node || node.disabled) throw new Error('目标不存在或已禁用，请重新观察。');
  }
  if (plan.wait) createPageWait(observation, plan.wait);
}

/** 输入可能触发页面更新；在最后一次查询点击前重新固定基线，抛弃输入引起的变化。 */
export function rebasePageWait(
  tracker: PageWaitTracker,
  current: PageObservation,
): PageWaitTracker {
  if (
    current.challenge ||
    current.documentId !== tracker.baseline.documentId ||
    pageRoute(current.url) !== pageRoute(tracker.baseline.url)
  ) {
    throw new Error('查询前页面已变化，请重新观察。');
  }
  const refs = new Map<string, string>();
  for (const [ref, anchor] of tracker.anchors) {
    const matches = current.nodes.filter((node) => matchesAnchor(anchor, node));
    if (matches.length !== 1) throw new Error('查询前未能唯一定位原结果区，请重新观察。');
    refs.set(ref, matches[0].ref);
  }
  const updateRef = (condition: PageCondition): PageCondition => {
    if (condition.op === 'pageChanged') return condition;
    const ref = refs.get(condition.ref);
    if (!ref) throw new Error('等待条件的目标已失效。');
    return { ...condition, ref };
  };
  return createPageWait(current, {
    foundWhen: tracker.conditions.foundWhen?.map(updateRef),
    emptyWhen: tracker.conditions.emptyWhen?.map(updateRef),
  });
}

const loadingText =
  /^(?:正在加载(?:中|页面|数据|结果)?|加载中|正在(?:搜索|查询)|请(?:稍候|稍等|稍后)|loading(?:\s+(?:data|results|page))?|please\s+wait|searching)[\s.。…!！]*$/i;

function nodeStructureKey(observation: PageObservation): string {
  return observation.nodes
    .map(
      (node) =>
        `${node.role}:${normalized(node.scope)}:${normalized(node.name)}:${node.expanded ?? ''}:${node.selected ?? ''}:${node.checked ?? ''}:${node.rowCount ?? ''}`,
    )
    .join('|');
}

function pageChanged(tracker: PageWaitTracker, current: PageObservation): boolean {
  const baseline = tracker.baseline;
  const text = normalized(current.text);
  const baselineText = normalized(baseline.text);
  const nodeKey = nodeStructureKey(current);
  const navigated =
    baseline.documentId !== current.documentId || baseline.url !== current.url;
  const inPageUpdated =
    text !== baselineText ||
    (current.nodes.length > 0 && nodeKey !== nodeStructureKey(baseline));
  const unsettled =
    (!navigated && !inPageUpdated) ||
    !text ||
    (navigated && text === baselineText) ||
    current.loading ||
    current.nodes.some((node) => node.busy) ||
    current.text.split('\n').some((line) => loadingText.test(line.trim()));
  if (unsettled) {
    tracker.candidatePage = undefined;
    return false;
  }
  // 新文档或动态局部刷新的首帧可能仍在渲染。连续观察到稳定可读的内容后，才交回模型判断结果。
  const candidate = tracker.candidatePage;
  if (
    candidate?.documentId === current.documentId &&
    candidate.url === current.url &&
    candidate.text === text &&
    candidate.nodeKey === nodeKey
  ) {
    return Date.now() - candidate.since >= 650;
  }
  tracker.candidatePage = {
    documentId: current.documentId,
    url: current.url,
    text,
    nodeKey,
    since: Date.now(),
  };
  return false;
}

function testCondition(
  condition: PageCondition,
  nodes: Map<string, PageNode>,
  newPage: boolean,
  baseline = false,
): boolean | undefined {
  if (condition.op === 'pageChanged') return newPage;
  const node = nodes.get(condition.ref);
  if (!node || (!baseline && node.busy)) return undefined;
  if (condition.op === 'empty') {
    if (node.rows?.length) return false;
    return node.rowCount === undefined ? undefined : node.rowCount === 0;
  }
  if (condition.op === 'rowEquals') {
    const index = tableColumn(node, condition.column);
    if (index < 0 || node.rows === undefined) return undefined;
    if (
      node.rows.some(
        (row) => row[index] !== undefined && equal(row[index], condition.value),
      )
    )
      return true;
    if (node.rowCount === undefined || node.rowCount > node.rows.length) return undefined;
    return false;
  }
  if (node.text === undefined) return undefined;
  if (condition.op === 'textEquals') return equal(node.text, condition.value);
  return normalized(node.text).includes(normalized(condition.value));
}

function hasFreshMatch(
  group: PageCondition[] | undefined,
  nodes: Map<string, PageNode>,
  tracker: PageWaitTracker,
  newPage: boolean,
): boolean {
  if (!group?.length || !group.every((item) => testCondition(item, nodes, newPage)))
    return false;
  // 缺失、换节点或无关区域改变本身均不能证明本次结果已返回。
  return group.some((item) => {
    if (item.op === 'pageChanged') return newPage;
    if (tracker.completed.has(item.ref)) return true;
    // 点击前已经在途的请求也可能刚好返回相同订单，其变化本身不能归到本次操作。
    return (
      !tracker.anchors.get(item.ref)?.busy &&
      testCondition(item, tracker.anchors, false, true) === false
    );
  });
}

function pageRoute(url: string): string {
  const address = new URL(url);
  return (
    address.origin +
    address.pathname +
    (address.hash.startsWith('#/') ? address.hash : '')
  );
}

/** 只在同一帧观察中判定结果；重绘后按名称、分组和表头重新绑定输出区域。 */
export function checkPageWait(
  tracker: PageWaitTracker,
  current: PageObservation,
): { status: PageWaitResult['status'] | 'pending'; observation: PageObservation } {
  tracker.last = current;
  if (current.challenge) {
    tracker.candidatePage = undefined;
    return { status: 'captcha', observation: current };
  }
  if (
    tracker.anchors.size &&
    (current.documentId !== tracker.baseline.documentId ||
      pageRoute(current.url) !== pageRoute(tracker.baseline.url))
  ) {
    return { status: 'navigation', observation: current };
  }
  const nodes = new Map<string, PageNode>();
  for (const [ref, anchor] of tracker.anchors) {
    const candidates = current.nodes.filter((node) => matchesAnchor(anchor, node));
    if (candidates.length > 1) return { status: 'ambiguous', observation: current };
    const [node] = candidates;
    if (!node) continue;
    nodes.set(ref, node);
    if (node.busy && !tracker.busy.get(ref)) tracker.started.add(ref);
    if (!node.busy && tracker.started.delete(ref)) tracker.completed.add(ref);
    tracker.busy.set(ref, !!node.busy);
  }
  const groups = [tracker.conditions.foundWhen, tracker.conditions.emptyWhen];
  const newPage =
    groups.some((group) => group?.some((item) => item.op === 'pageChanged')) &&
    pageChanged(tracker, current);
  const found = hasFreshMatch(tracker.conditions.foundWhen, nodes, tracker, newPage);
  const empty = hasFreshMatch(tracker.conditions.emptyWhen, nodes, tracker, newPage);
  if (found && empty) return { status: 'ambiguous', observation: current };
  if (found) return { status: 'found', observation: current };
  if (empty) return { status: 'empty', observation: current };
  return { status: 'pending', observation: current };
}

/** 轮询只读观察；即使一次观察迟迟未返回，也能在取消或超时时释放等待者。 */
export async function waitForPageResult(
  tracker: PageWaitTracker,
  observe: () => Promise<PageObservation>,
  signal: AbortSignal,
  options: {
    timeoutMs?: number;
    pollMs?: number;
    onWaiting?: () => void;
    /** 轮询可用轻量观察。命中后，在即将交给模型的可操作快照上再次核验。 */
    observeResult?: () => Promise<PageObservation>;
  } = {},
): Promise<PageWaitResult> {
  signal.throwIfAborted();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let cancel: () => void = () => {};
  const deadline = new Promise<null>((resolve, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    timers.add(
      setTimeout(() => resolve(null), options.timeoutMs ?? PAGE_WAIT_TIMEOUT_MS),
    );
    if (options.onWaiting) timers.add(setTimeout(options.onWaiting, 3000));
  });
  try {
    for (;;) {
      const current = await Promise.race([observe(), deadline]);
      if (!current) return { status: 'timeout', observation: tracker.last };
      let result = checkPageWait(tracker, current);
      if (
        options.observeResult &&
        (result.status === 'found' || result.status === 'empty')
      ) {
        const actionable = await Promise.race([options.observeResult(), deadline]);
        if (!actionable) return { status: 'timeout', observation: tracker.last };
        result = checkPageWait(tracker, actionable);
      }
      if (result.status !== 'pending')
        return { status: result.status, observation: result.observation };
      const tick = new Promise<true>((resolve) => {
        const timer = setTimeout(() => {
          timers.delete(timer);
          resolve(true);
        }, options.pollMs ?? 400);
        timers.add(timer);
      });
      if (!(await Promise.race([tick, deadline])))
        return { status: 'timeout', observation: tracker.last };
    }
  } finally {
    for (const timer of timers) clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
