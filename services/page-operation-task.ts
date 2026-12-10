import type { ChatPageOperations, PageOperationResponse } from '@/services/ai/provider';
import type { PageOperationExecutor } from '@/services/page-operation-executor';
import {
  createPageWait,
  rebasePageWait,
  validatePlanObservation,
  waitForPageResult,
} from '@/services/page-operation-verification';
import type { PageObservation, PagePlan } from '@/types/page-operation';
import { AppError, PageTargetChangedBeforeAction, toErrorMessage } from '@/utils/errors';

/** 单次任务在侧边栏显示的状态；暂停时只有用户可以恢复。 */
export interface PageTaskStatus {
  phase: 'working' | 'waiting' | 'paused';
  message: string;
}

type OpenExecutor = (
  tabId: number,
  url: string,
  signal: AbortSignal,
  onDisconnect?: () => void,
) => Promise<PageOperationExecutor>;
const loadExecutor: OpenExecutor = async (...args) => {
  const executor = await import('@/services/page-operation-executor').catch(
    (error: unknown) => {
      if (
        error instanceof TypeError &&
        /failed to fetch dynamically imported module/i.test(error.message)
      ) {
        throw new AppError(
          'PAGE_EXTRACT_FAILED',
          import.meta.env.DEV
            ? '网页操作模块加载失败。请重启 pnpm dev，再重新打开拾页侧栏。'
            : '网页操作模块加载失败。请在 Chrome 扩展管理页重新加载拾页，再打开侧栏。',
        );
      }
      throw error;
    },
  );
  return executor.openPageOperation(...args);
};

/** 绑定一次提问及其原始标签页，按需连接 Chrome，直至核验结束或用户停止。 */
export class PageOperationTask implements ChatPageOperations {
  private connection?: Promise<PageOperationExecutor>;
  private last?: PageObservation;
  private continuation?: () => void;
  private lastRead: Promise<void> = Promise.resolve();
  private staleRecoveries = 0;
  private readonly lifetime = new AbortController();
  private readonly signal: AbortSignal;
  attemptedAction = false;

  constructor(
    private readonly tabId: number,
    private readonly url: string,
    runSignal: AbortSignal,
    private readonly status: (status: PageTaskStatus) => void,
    private readonly onDisconnect?: () => void,
    private readonly open: OpenExecutor = loadExecutor,
  ) {
    this.signal = AbortSignal.any([this.lifetime.signal, runSignal]);
  }

  private executor(): Promise<PageOperationExecutor> {
    this.signal.throwIfAborted();
    return (this.connection ??= this.open(
      this.tabId,
      this.url,
      this.signal,
      this.onDisconnect,
    ));
  }

  async close(): Promise<void> {
    this.lifetime.abort(new DOMException('网页操作已结束', 'AbortError'));
    const pending = this.connection;
    this.connection = undefined;
    if (pending)
      await pending.then(
        (executor) => executor.close(),
        () => {},
      );
  }

  resume(): void {
    this.continuation?.();
  }

  private async pause(message: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      this.continuation = () => {
        signal.removeEventListener('abort', abort);
        resolve();
      };
      signal.addEventListener('abort', abort, { once: true });
      this.status({ phase: 'paused', message });
    }).finally(() => {
      this.continuation = undefined;
    });
    signal.throwIfAborted();
    this.status({ phase: 'working', message: '正在重新查看当前页面…' });
  }

  private read(signal: AbortSignal, inspectOnly = false): Promise<PageObservation> {
    signal.throwIfAborted();
    // 超时可能早于 Chrome 的上一条读取返回。人工继续时排队执行一次新的观察。
    const reading = this.lastRead.then(async () => {
      signal.throwIfAborted();
      const page = await this.executor();
      const observation = inspectOnly ? await page.inspect() : await page.observe();
      signal.throwIfAborted();
      return observation;
    });
    this.lastRead = reading.then(
      () => {},
      () => {},
    );
    return reading;
  }

  async observe(toolSignal: AbortSignal): Promise<PageObservation> {
    const signal = AbortSignal.any([this.signal, toolSignal]);
    this.status({ phase: 'working', message: '正在查看当前网页…' });
    let current = await this.read(signal);
    while (current.challenge) {
      await this.pause('请在网页上完成验证，然后继续。', signal);
      current = await this.read(signal);
    }
    this.last = current;
    return current;
  }

  async perform(plan: PagePlan, toolSignal: AbortSignal): Promise<PageOperationResponse> {
    const signal = AbortSignal.any([this.signal, toolSignal]);
    signal.throwIfAborted();
    const initial = this.last;
    if (!initial) throw new Error('请先查看当前页面。');
    validatePlanObservation(plan, initial);
    this.last = undefined;
    const executor = await this.executor();
    let tracker = plan.wait && createPageWait(initial, plan.wait);
    let completedActions = 0;
    for (const action of plan.actions) {
      signal.throwIfAborted();
      const target =
        action.kind === 'navigate'
          ? undefined
          : initial.nodes.find((node) => node.ref === action.ref);
      const name =
        action.kind === 'navigate'
          ? action.direction === 'back'
            ? '上一页'
            : '下一页'
          : target?.name || '页面控件';
      this.status({
        phase: 'working',
        message:
          action.kind === 'navigate'
            ? action.direction === 'back'
              ? '正在后退到上一页…'
              : '正在前进到下一页…'
            : `正在${{ click: '点击', select: '选择', fill: '填写' }[action.kind]}「${name}」…`,
      });
      const attemptedEarlier = this.attemptedAction;
      let handedToExecutor = false;
      try {
        if (tracker && completedActions === plan.actions.length - 1) {
          tracker = rebasePageWait(tracker, await executor.inspect());
        }
        signal.throwIfAborted();
        this.attemptedAction = true;
        handedToExecutor = true;
        await executor.perform(plan.snapshot, action);
        completedActions++;
      } catch (error) {
        signal.throwIfAborted();
        const notSent =
          !handedToExecutor || error instanceof PageTargetChangedBeforeAction;
        if (notSent) this.attemptedAction = attemptedEarlier;
        if (notSent && completedActions === 0) {
          if (this.staleRecoveries < 2) {
            this.staleRecoveries++;
            await executor.settle?.();
            return {
              status: 'observed',
              actionNotDispatched: true,
              completedActions,
              observation: await this.observe(signal),
              message:
                plan.actions.length === 1 && action.kind === 'click' && target?.navigable
                  ? '原链接已变化，这次没有打开链接。请按用户的要求从新观察中重新选择。'
                  : `${toErrorMessage(error)} 本次尚未执行该操作，已重新读取最新页面，请按新快照继续。`,
            };
          }
          return {
            status: 'unconfirmed',
            actionNotDispatched: true,
            completedActions,
            message: `${toErrorMessage(error)} 本次未执行页面操作。`,
          };
        }
        if (notSent && completedActions > 0 && !tracker) {
          this.staleRecoveries = 0;
          await executor.settle?.();
          return {
            status: 'observed',
            completedActions,
            observation: await this.observe(signal),
            message: `已执行前 ${completedActions} 步；页面选项或控件随后发生变化，自「${name}」起的后续步骤未执行。请根据最新观察继续完成剩余操作。`,
          };
        }
        await this.pause(`${toErrorMessage(error)} 请核对页面后继续。`, signal);
        await this.observe(signal);
        return {
          status: 'unconfirmed',
          completedActions,
          message: notSent
            ? `已执行前 ${completedActions} 步。「${name}」已变化，这一步未执行，任务已停止。`
            : '已重新查看页面，先前操作的结果无法确认。任务已停止。',
        };
      }
    }
    this.staleRecoveries = 0;
    if (tracker) {
      for (;;) {
        const result = await waitForPageResult(
          tracker,
          () => this.read(signal, true),
          signal,
          {
            observeResult: () => this.read(signal),
            onWaiting: () =>
              this.status({ phase: 'waiting', message: '正在等待本次查询的结果…' }),
          },
        );
        if (result.status === 'found' || result.status === 'empty') {
          this.last = result.observation;
          const newPage =
            result.status === 'found' &&
            tracker.conditions.foundWhen?.every(
              (condition) => condition.op === 'pageChanged',
            );
          this.status({
            phase: 'working',
            message: newPage
              ? '已打开新页面，正在查看结果…'
              : '已核验查询结果，正在整理回答…',
          });
          return {
            status: result.status,
            observation: this.last,
            completedActions,
            message: newPage
              ? '已确认打开新页面。请根据页面实际显示的内容回答，缺少结果时说明尚无法确认。'
              : undefined,
          };
        }
        const reason = {
          captcha: '请在网页上完成验证，然后继续。',
          timeout: '等待了 60 秒，仍无法确认本次结果。继续可再等一次。',
          ambiguous: '找到了多个相似的结果区域。请核对网页后继续。',
          navigation: '结果区域所属的页面已切换。请核对网页后继续。',
        }[result.status];
        await this.pause(reason, signal);
        if (result.status === 'navigation') {
          await this.observe(signal);
          return {
            status: 'unconfirmed',
            completedActions,
            message: '页面已切换，原查询结果无法核验。',
          };
        }
      }
    }
    if (
      plan.actions.every(
        (
          action,
        ): action is Extract<
          (typeof plan.actions)[number],
          { kind: 'fill' | 'select' }
        > => action.kind === 'fill' || action.kind === 'select',
      )
    ) {
      if (plan.actions.some((action) => action.kind === 'select')) {
        await executor.settle?.();
      }
      const finalValues = [
        ...new Map(plan.actions.map((action) => [action.ref, action])).values(),
      ];
      const values = await executor.verifyFields(plan.snapshot, finalValues);
      const observation = await this.observe(signal);
      if (!values || values.length !== finalValues.length) {
        return {
          status: 'observed',
          observation,
          completedActions,
          message:
            '已完成字段输入或选择，页面随后发生了动态重绘，请依据最新快照核对当前字段状态并继续。',
        };
      }
      const fields = finalValues.map(
        (action, index) =>
          `「${initial.nodes.find((node) => node.ref === action.ref)?.name || '字段'}」为「${values[index]}」`,
      );
      return {
        status: 'found',
        observation,
        completedActions,
        message: `已核验${fields.join('，')}。`,
      };
    }
    await executor.settle?.();
    const observation = await this.observe(signal);
    const singleNav =
      plan.actions.length === 1 && plan.actions[0].kind === 'navigate'
        ? plan.actions[0].direction
        : undefined;
    return {
      status: 'observed',
      observation,
      completedActions,
      message:
        singleNav === 'back'
          ? '已后退到上一页并重新读取网页。请依据可见结果继续。'
          : singleNav === 'forward'
            ? '已前进到下一页并重新读取网页。请依据可见结果继续。'
            : '已点击并重新读取网页。请依据可见结果判断。',
    };
  }
}
