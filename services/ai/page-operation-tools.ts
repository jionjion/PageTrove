import type {
  PageAction,
  PageNode,
  PageObservation,
  PagePlan,
} from '@/types/page-operation';
import type { ChatToolCall } from '@/types/chat';
import type {
  ChatPageOperations,
  ChatStreamOptions,
  OpenAITool,
  OpenAIToolCall,
  PageOperationResponse,
} from '@/services/ai/provider';
import {
  PAGE_OPERATION_PARAMETERS,
  parsePagePlan,
} from '@/services/page-operation-schema';
import {
  isActionRole,
  summarizeObservationChanges,
} from '@/services/page-operation-snapshot';
import { createPageWait } from '@/services/page-operation-verification';
import {
  buildToolOperationKey,
  parseAndValidateToolArguments,
} from '@/services/mcp-tool-policy';

const emptyObjectSchema = { type: 'object', properties: {}, additionalProperties: false };
const performSchema = {
  ...PAGE_OPERATION_PARAMETERS,
  properties: {
    ...PAGE_OPERATION_PARAMETERS.properties,
    finishAfter: {
      type: 'string',
      enum: ['confirmation', 'summary'],
      description:
        '单纯设置字段可用 confirmation；查询或读取文章选 summary。每批回读后对照用户的完整目标继续。',
    },
    note: {
      type: 'string',
      maxLength: 2000,
      description:
        '多页浏览或逐页采集时，在离开当前页（后退、前进、翻页或打开下一链接）前记录本页已核实的关键摘录；旧页面快照被裁剪后该笔记仍会完整保留。',
    },
  },
};

/** 随模式启用的本地工具。外部模型只能引用拾页刚观察到的节点。 */
export const PAGE_OPERATION_TOOLS: OpenAITool[] = [
  {
    type: 'function',
    function: {
      name: 'observe_page',
      description:
        '读取绑定标签页的标题、可见内容、控件、表格及所属区域，并报告是否可在任务历史内后退/前进。返回本次可用的节点编号。',
      parameters: emptyObjectSchema,
    },
  },
  {
    type: 'function',
    function: {
      name: 'perform_actions',
      description:
        '在最新快照上填写、选择、点击控件，或在本次任务已访问的同标签页历史中后退/前进（kind="navigate"）。点击 navigable=true 的链接始终在当前标签页打开并回读内容，可配合后退逐条浏览或翻页采集。',
      parameters: performSchema,
    },
  },
];

type PageToolReply = {
  content: string;
  final?: boolean;
  observationSummary?: string;
  execution?: ChatToolCall;
};

const ordinaryClick =
  /^(?:查[询找]|搜[索尋]|百度一下|筛选|检索|search|find|filter|search orders|查询订单|订单查询)$/i;
const ordinaryUiClick =
  /^(?:展开|收起|折叠|更多|查看更多|显示更多|加载更多|详情|查看详情|查看明细|下一页|上一页|下页|上页|首页|末页|尾页|关闭|返回|next|prev|previous|more|show more|load more|details|view details|expand|collapse|close)$/i;
const cautiousAction =
  /删除|移除|清空|付款|支付|下单|购买|转账|提交|发送|发布|上传|授权|approve|delete|remove|submit|purchase|pay\b|send\b|publish|transfer/i;
const secretTarget =
  /密码|验证码|密钥|口令|凭据|password|passcode|one.time.code|secret.key|api[ _-]?key|security.code/i;

function controlSignature(node: PageNode): string {
  return `${node.role}\0${node.scope}\0${node.name}`;
}

function pageStateFingerprint(page: PageObservation): string {
  const controlDigest = page.nodes
    .map(
      (n) =>
        `${n.role}:${n.scope}:${n.name}:${n.expanded ?? ''}:${n.selected ?? ''}:${n.checked ?? ''}:${n.rowCount ?? ''}`,
    )
    .join('|');
  return `${page.title}\0${page.canGoBack ?? ''}:${page.canGoForward ?? ''}\0${page.nodes.length}\0${page.text.slice(0, 400)}\0${controlDigest}`;
}

function needsApproval(action: PageAction, node: PageNode | undefined): boolean {
  if (action.kind === 'navigate') return false;
  if (!node) return true;
  if (action.kind === 'click' && node.role === 'link' && node.navigable) return false;
  if (cautiousAction.test(node.name)) return true;
  if (action.kind !== 'click' && cautiousAction.test(node.scope)) return true;
  if (action.kind === 'select' && cautiousAction.test(action.value)) return true;
  if (action.kind === 'select') return !['combobox', 'listbox'].includes(node.role);
  if (action.kind === 'fill') return false;
  if (
    [
      'combobox',
      'option',
      'textbox',
      'searchbox',
      'tab',
      'radio',
      'checkbox',
      'switch',
    ].includes(node.role) ||
    node.expanded !== undefined
  ) {
    return false;
  }
  const label = node.name.trim();
  return !ordinaryClick.test(label) && !ordinaryUiClick.test(label);
}

/** 只为明确的单字段指令节省收尾的模型请求；其余表述交回模型处理完整任务。 */
function requestsOnlyFieldChange(
  question: string,
  node: PageNode | undefined,
  action: PageAction,
): boolean {
  if (
    !node ||
    action.kind === 'click' ||
    action.kind === 'navigate' ||
    node.role === 'searchbox' ||
    !action.value.trim()
  )
    return false;
  const request = question.trim().replace(/[。！!]$/u, '');
  const value = action.value.trim();
  if (!request.endsWith(value)) return false;
  const command = request
    .slice(0, -value.length)
    .trim()
    .replace(/^请\s*/u, '');
  const verb = /(?:改成|改为|设为|设置为|选择|填写为|填入)$/u.exec(command);
  if (!verb) return false;
  const field = command
    .slice(0, verb.index)
    .replace(/^(?:把|将)\s*/u, '')
    .trim();
  return !field || field === node.name.trim();
}

function actionLabel(action: PageAction, node: PageNode | undefined): string {
  if (action.kind === 'navigate') {
    return action.direction === 'back' ? '后退到上一页' : '前进到下一页';
  }
  const verb = { click: '点击', fill: '填写', select: '选择' }[action.kind];
  const target = [node?.scope, node?.name || node?.role || '控件']
    .filter(Boolean)
    .join(' / ');
  return action.kind === 'click'
    ? `${verb}「${target}」`
    : `${verb}「${target}」为「${action.value.slice(0, 200)}」`;
}

function modelObservation(observation: PageObservation): PageObservation {
  // 表格保留列名、总行数与前几行，避免一个大表格用尽整页预算。
  const nodes: PageNode[] = [];
  let remaining = 24_000;
  for (const source of observation.nodes) {
    const node = { ...source };
    if (node.rows) {
      let rowBudget = 4_000;
      node.rows = [];
      for (const row of source.rows ?? []) {
        rowBudget -= JSON.stringify(row).length;
        if (rowBudget < 0) break;
        node.rows.push(row);
      }
    }
    const length = JSON.stringify(node).length;
    if (length > remaining) continue;
    nodes.push(node);
    remaining -= length;
  }
  let cleanUrl = observation.url;
  try {
    const parsedUrl = new URL(observation.url);
    cleanUrl = parsedUrl.origin + parsedUrl.pathname;
  } catch {
    // 保留无法按标准 URL 解析的输入值
  }
  return {
    ...observation,
    url: cleanUrl,
    nodes,
    text: observation.text.slice(0, 12_000),
  };
}

export interface CollectedPageNote {
  url: string;
  title: string;
  note: string;
}

/** 只在一次用户提问内保留节点和已用快照；UI 的人工接管期间沿用同一实例。 */
export class PageToolTurn {
  private current?: PageObservation;
  private readonly submitted = new Set<string>();
  private readonly executedPlanCounts = new Map<string, number>();
  private consecutiveHistoryNavs = 0;
  private readonly collectedNotes: CollectedPageNote[] = [];
  private notesBudget = 18_000;
  /** 查询核验通过前页面上已有的静态控件集合；用于放行查询后新出现的动态控件并阻止重复改写原表单。 */
  private verifiedControls?: Set<string>;

  constructor(
    private readonly port: ChatPageOperations,
    private readonly options: ChatStreamOptions,
    private readonly question: string,
  ) {}

  private isAllowedAfterVerify(node: PageNode): boolean {
    if (node.disabled) return false;
    if (!this.verifiedControls) return true;
    if (node.role === 'link' && node.navigable) return true;
    if (
      node.role === 'tab' ||
      node.expanded !== undefined ||
      ordinaryUiClick.test(node.name.trim())
    ) {
      return true;
    }
    return (
      isActionRole(node.role) &&
      !this.verifiedControls.has(controlSignature(node)) &&
      !ordinaryClick.test(node.name.trim())
    );
  }

  get allowActions(): boolean {
    if (!this.verifiedControls) return true;
    if (this.current?.canGoBack || this.current?.canGoForward) return true;
    return this.current?.nodes.some((node) => this.isAllowedAfterVerify(node)) === true;
  }

  private acceptObservation(observation?: PageObservation): PageObservation | undefined {
    this.current = observation ? modelObservation(observation) : undefined;
    return this.current;
  }

  async invoke(
    call: OpenAIToolCall,
    signal: AbortSignal,
    singleCall: boolean,
  ): Promise<PageToolReply> {
    const observing = call.function.name === 'observe_page';
    const parsed = parseAndValidateToolArguments(
      call.function.arguments,
      observing ? emptyObjectSchema : performSchema,
    );
    if (!parsed.ok) return { content: parsed.message };
    signal.throwIfAborted();
    if (observing) {
      const observation = this.acceptObservation(await this.port.observe(signal));
      signal.throwIfAborted();
      return {
        content: JSON.stringify({
          status: 'observed',
          ...(this.collectedNotes.length ? { collectedNotes: this.collectedNotes } : {}),
          observation,
        }),
        observationSummary: '先前的观察已被新观察替代，节点编号已失效。',
      };
    }

    if (!this.allowActions)
      return {
        content: '上一批操作已核验。请根据当前结果回答，或重新观察可打开的链接。',
      };
    const { finishAfter, note, ...args } = parsed.arguments;
    let plan: PagePlan;
    try {
      plan = parsePagePlan(args);
    } catch {
      return { content: '操作或等待条件无效，本次未执行。请依据工具定义更正。' };
    }
    const page = this.current;
    if (!page || page.snapshot !== plan.snapshot || this.submitted.has(plan.snapshot)) {
      return { content: '操作引用已失效，本次未执行。请用 observe_page 重新观察。' };
    }
    if (page.challenge)
      return { final: true, content: '页面正在等待人工验证，本次操作未执行。' };

    const explicitWait = Boolean(plan.wait);
    const targets: (PageNode | undefined)[] = [];
    for (const action of plan.actions) {
      if (action.kind === 'navigate') {
        if (plan.actions.length !== 1) {
          return { content: '前进或后退请单独作为一批操作执行，并在目标页回读后继续。' };
        }
        if (plan.wait) {
          return {
            content: '前进或后退会自动等待页面就绪并回读，无需附加 wait 条件。',
          };
        }
        if (action.direction === 'back' && !page.canGoBack) {
          return {
            content:
              '当前已在本次操作的起始页，没有可后退的记录。请直接在当前页操作或打开链接。',
          };
        }
        if (action.direction === 'forward' && !page.canGoForward) {
          return { content: '当前没有可前进的历史页面。' };
        }
        targets.push(undefined);
        continue;
      }
      const node = page.nodes.find((item) => item.ref === action.ref);
      if (!node || node.disabled) return { content: '目标不在可用快照中，请重新观察。' };
      const opensLink = action.kind === 'click' && node.role === 'link' && node.navigable;
      if (this.verifiedControls && !this.isAllowedAfterVerify(node)) {
        return {
          content:
            '查询已核验。如需进一步查看详情，请选择快照中 navigable=true 的链接、后退/翻页控件或查询后新出现的结果控件。',
        };
      }
      if (opensLink) {
        if (plan.actions.length !== 1)
          return { content: '请用单独一批操作打开一个链接，并在目标页回读后继续。' };
        // 目标页尚未出现，旧表格和文本节点均不能用于验证跳转。
        plan = { ...plan, wait: { foundWhen: [{ op: 'pageChanged' }] } };
      }
      if (
        action.kind === 'fill' &&
        !['textbox', 'searchbox', 'combobox', 'spinbutton'].includes(node.role)
      ) {
        return { content: '该节点没有可输入的角色，请重新选择输入框。' };
      }
      if (
        action.kind === 'select' &&
        !['combobox', 'listbox', 'button'].includes(node.role)
      ) {
        return { content: '该节点没有可选项的角色，请重新选择下拉框。' };
      }
      if (
        action.kind === 'click' &&
        ['button', 'link'].includes(node.role) &&
        ordinaryClick.test(node.name.trim())
      ) {
        if (action !== plan.actions.at(-1)) {
          return { content: '本次尚未点击。请先填写条件，最后点击查询并核验结果。' };
        }
        if (!plan.wait) {
          return {
            content:
              '本次尚未点击。请指定结果区域及核验条件；打开新结果页时可用 pageChanged。',
          };
        }
      }
      if (!opensLink && secretTarget.test(node.name))
        return { final: true, content: '该控件需要你在网页中亲自操作。' };
      targets.push(node);
    }
    if (plan.wait) {
      try {
        createPageWait(page, plan.wait);
      } catch (error) {
        return {
          content:
            error instanceof Error ? error.message : '结果区域无法定位，请更新条件。',
        };
      }
    }
    const isHistoryNav = plan.actions.length === 1 && plan.actions[0].kind === 'navigate';
    if (isHistoryNav && this.consecutiveHistoryNavs >= 4) {
      return {
        final: true,
        content: '连续多次仅执行历史前进或后退，已停止重复跳转。',
      };
    }
    // 模型即使重新观察、换了编号，也不能在同一轮重放相同动作。
    const semanticActions = plan.actions.map((action, index) =>
      action.kind === 'navigate'
        ? { kind: action.kind, direction: action.direction }
        : {
            kind: action.kind,
            role: targets[index]?.role ?? '',
            name: targets[index]?.name ?? '',
            scope: targets[index]?.scope ?? '',
            ...(action.kind === 'click' ? {} : { value: action.value }),
          },
    );
    const operation = JSON.stringify([
      page.url,
      pageStateFingerprint(page),
      semanticActions,
    ]);
    const priorCount = this.executedPlanCounts.get(operation) ?? 0;
    const maxRepeats = isHistoryNav ? 2 : 1;
    if (priorCount >= maxRepeats)
      return { final: true, content: '这组网页操作已发出，本次已停止重复执行。' };

    let claim: ChatToolCall | undefined;
    if (plan.actions.some((action, index) => needsApproval(action, targets[index]))) {
      const confirmation = await this.confirm(
        call.id,
        page,
        plan.actions,
        targets,
        semanticActions,
        signal,
      );
      if ('content' in confirmation) return confirmation;
      claim = confirmation;
    }
    // 每个已提交快照只能用于一次操作；后续使用执行器回读的新编号。
    this.submitted.add(plan.snapshot);
    this.executedPlanCounts.set(operation, priorCount + 1);
    this.consecutiveHistoryNavs = isHistoryNav ? this.consecutiveHistoryNavs + 1 : 0;
    this.current = undefined;
    let result: PageOperationResponse;
    try {
      signal.throwIfAborted();
      result = await this.port.perform(plan, signal);
      signal.throwIfAborted();
    } catch (error) {
      if (claim && this.options.onToolExecution) {
        await this.options.onToolExecution({
          ...claim,
          phase: 'in-doubt',
          summary: '网页操作中断，结果未确认',
        });
      }
      throw error;
    }
    let execution: ChatToolCall | undefined;
    if (claim && this.options.onToolExecution) {
      const verified = result.status === 'found' || result.status === 'empty';
      const unsent = result.actionNotDispatched === true;
      const recorded = await this.options.onToolExecution({
        ...claim,
        status: unsent ? 'error' : verified ? 'success' : 'unknown',
        phase: unsent || verified ? undefined : 'in-doubt',
        summary: unsent
          ? '目标在执行前已变化，网页操作未发出'
          : verified
            ? '网页操作结果已核验'
            : '网页操作已发出，结果未确认',
      });
      execution = recorded.execution;
    }
    if (
      result.status === 'unconfirmed' ||
      result.status === 'interrupted' ||
      (claim && result.actionNotDispatched)
    ) {
      return {
        final: true,
        content:
          claim && result.actionNotDispatched && result.status === 'observed'
            ? '已确认的目标在执行前已变化，本次未执行页面操作。'
            : result.message || '网页操作已停止，结果未确认。',
        execution,
      };
    }
    const fieldsVerified =
      result.status === 'found' &&
      !plan.wait &&
      plan.actions.every((action) => action.kind === 'fill' || action.kind === 'select');
    if (
      singleCall &&
      finishAfter === 'confirmation' &&
      fieldsVerified &&
      result.message &&
      plan.actions.length === 1 &&
      requestsOnlyFieldChange(this.question, targets[0], plan.actions[0])
    ) {
      return { final: true, content: result.message, execution };
    }
    if ((result.status === 'found' || result.status === 'empty') && explicitWait) {
      this.verifiedControls ??= new Set(
        page.nodes.filter((item) => isActionRole(item.role)).map(controlSignature),
      );
    }
    if (
      result.status === 'observed' &&
      result.actionNotDispatched &&
      result.completedActions === 0 &&
      result.observation &&
      result.observation.snapshot !== plan.snapshot
    ) {
      if (priorCount <= 0) this.executedPlanCounts.delete(operation);
      else this.executedPlanCounts.set(operation, priorCount);
    }
    let savedNote: CollectedPageNote | undefined;
    if (
      typeof note === 'string' &&
      note.trim() &&
      !result.actionNotDispatched &&
      this.collectedNotes.length < 24 &&
      this.notesBudget > 0
    ) {
      const trimmedNote = note.trim().slice(0, Math.min(2_000, this.notesBudget));
      savedNote = { url: page.url, title: page.title, note: trimmedNote };
      this.collectedNotes.push(savedNote);
      this.notesBudget -= trimmedNote.length;
    }
    const status = fieldsVerified ? 'fieldsVerified' : result.status;
    const nextObservation = this.acceptObservation(result.observation);
    const changes = summarizeObservationChanges(page, nextObservation);
    return {
      execution,
      content: JSON.stringify({
        ...result,
        status,
        ...(changes ? { changes } : {}),
        ...(this.collectedNotes.length ? { collectedNotes: this.collectedNotes } : {}),
        ...(fieldsVerified && {
          instruction:
            '已回读本批字段。如用户要求检索，请继续提交查询，再根据结果完成后续步骤。',
        }),
        observation: nextObservation,
      }),
      observationSummary: JSON.stringify({
        status,
        message: result.message,
        completedActions: result.completedActions,
        ...(changes ? { changes } : {}),
        ...(savedNote ? { savedNote } : {}),
      }),
    };
  }

  private async confirm(
    toolCallId: string,
    page: PageObservation,
    actions: PageAction[],
    targets: (PageNode | undefined)[],
    semanticActions: Record<string, unknown>[],
    signal: AbortSignal,
  ): Promise<ChatToolCall | PageToolReply> {
    const { requestToolApproval, onToolExecution, toolTurnId } = this.options;
    if (!requestToolApproval || !onToolExecution || !toolTurnId) {
      return { final: true, content: '需要确认操作目标才能继续，本次未执行。' };
    }
    const requestId = crypto.randomUUID();
    const decision = await requestToolApproval(
      {
        requestId,
        toolCallId,
        source: 'page',
        serverId: 'local-page',
        serverName: '当前网页',
        toolName: '操作网页',
        description: '请核对页面和实际操作目标。',
        argumentsPreview: [
          page.title,
          ...actions.map((action, index) => actionLabel(action, targets[index])),
        ].join('\n'),
        risk: {
          level: 'high',
          reasons: ['该控件可能会更改或提交网页数据'],
          requiresApproval: true,
        },
      },
      signal,
    );
    signal.throwIfAborted();
    if (decision.kind !== 'approve-once')
      return { final: true, content: '已停止，本次网页操作未执行。' };
    const operationKey = await buildToolOperationKey({
      turnId: toolTurnId,
      serverId: 'local-page',
      endpoint: page.url,
      toolName: 'perform_actions',
      arguments: { actions: semanticActions },
    });
    const claim = await onToolExecution({
      id: requestId,
      serverName: '当前网页',
      toolName: '操作网页',
      status: 'unknown',
      phase: 'claimed',
      operationKey,
      turnId: toolTurnId,
      claimedAt: new Date().toISOString(),
      summary: '已确认，准备操作网页',
    });
    if (claim.kind !== 'recorded')
      return {
        final: true,
        content: '本次提问已有这项网页操作记录，已停止重复执行。',
        execution: claim.execution,
      };
    return claim.execution;
  }
}
