import type {
  ElementHandle,
  Page,
} from 'puppeteer-core/lib/puppeteer/puppeteer-core-browser.js';
import {
  controlOperation,
  delay,
  fieldHasValue,
} from '@/services/page-operation-controls';
import { AppError, PageTargetChangedBeforeAction } from '@/utils/errors';

/** 在原文档保护本次浏览器输入。网页可能在 keydown 或 beforeinput 内同步转移焦点。 */
function watchTextTarget(element: Element) {
  if (!(element instanceof HTMLElement)) throw new Error('目标不接受文字输入');
  const field =
    element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
      ? element
      : undefined;
  const originalType = field instanceof HTMLInputElement ? field.type : '';
  const editable = () => {
    if (
      !element.isConnected ||
      element.closest(
        '[inert],[aria-hidden="true"],[aria-disabled="true"],[autocomplete~="one-time-code" i],[autocomplete*="password" i],[autocomplete*="cc-" i]',
      )
    )
      return false;
    if (!field) return element.isContentEditable;
    if (field.readOnly || field.disabled || field.matches(':disabled')) return false;
    return (
      !(field instanceof HTMLInputElement) ||
      (field.type === originalType &&
        ['text', 'search', 'email', 'tel', 'url', 'number'].includes(field.type))
    );
  };
  if (!editable()) throw new Error('目标不接受文字输入');
  const focused = () => {
    let current: Element = element;
    for (;;) {
      const root = current.getRootNode();
      if (
        !(root instanceof Document || root instanceof ShadowRoot) ||
        root.activeElement !== current
      )
        return false;
      if (root instanceof Document) return true;
      current = root.host;
    }
  };
  const events = new AbortController();
  const capture = { capture: true, signal: events.signal };
  let pendingKey: Event | undefined;
  let pendingInput: Event | undefined;
  let interrupted = false;
  let clicked = false;
  const interrupt = () => {
    interrupted = true;
    pendingKey?.preventDefault();
    pendingInput?.preventDefault();
  };
  const stopEvent = (event: Event) => {
    interrupt();
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const own = (event: Event) => event.composedPath().includes(element);
  const keyboardEvent = (event: Event) => {
    if (interrupted || !own(event) || !editable() || !focused()) return stopEvent(event);
    if (event.type === 'keydown') pendingKey = event;
    if (event.type === 'beforeinput') pendingInput = event;
  };
  for (const type of ['keydown', 'keypress', 'beforeinput', 'keyup']) {
    window.addEventListener(type, keyboardEvent, capture);
  }
  window.addEventListener(
    'blur',
    (event) => {
      if (own(event)) interrupt();
    },
    capture,
  );
  window.addEventListener(
    'focusin',
    (event) => {
      if (!own(event)) interrupt();
    },
    capture,
  );
  const pointerEvent = (event: Event) => {
    // 原目标在鼠标按下前被遮盖或替换时，阻止把这次点击交给其他控件。
    if (!clicked && (!own(event) || !editable() || interrupted)) return stopEvent(event);
    if (event.type === 'click') clicked = true;
  };
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
    window.addEventListener(type, pointerEvent, capture);
  }
  // 用户关闭侧栏导致连接立即释放时，页面也能自行撤销监听。
  const expire = () => {
    interrupt();
    events.abort();
  };
  let timer = window.setTimeout(expire, 3000);
  const ready = () => {
    if (interrupted || !clicked || !editable() || !focused()) return false;
    window.clearTimeout(timer);
    timer = window.setTimeout(expire, 3000);
    return true;
  };
  const close = () => {
    window.clearTimeout(timer);
    events.abort();
  };
  return {
    ready,
    selectAll() {
      if (!ready()) return false;
      if (field) field.select();
      else {
        const selection = window.getSelection();
        if (!selection) return false;
        selection.selectAllChildren(element);
      }
      return ready();
    },
    commit() {
      if (!ready()) return false;
      close();
      // 可编辑下拉框要保留焦点，下一步才能选取弹出的候选项。
      if (
        !element.matches(
          '[role="combobox"],[aria-autocomplete]:not([aria-autocomplete="none"]),[aria-haspopup],[list]',
        )
      )
        element.blur();
      return true;
    },
    close,
  };
}

/** 普通字段走浏览器鼠标和键盘输入，使页面的点击、输入、校验及提交监听正常运行。 */
export async function fillTextField(
  page: Page,
  handle: ElementHandle<Element>,
  identity: string,
  value: string,
  check: () => Promise<void>,
  signal: AbortSignal,
) {
  const focusLost = () =>
    new AppError(
      'PAGE_EXTRACT_FAILED',
      '输入框焦点或状态已变化，已停止输入。请核对网页。',
    );
  const watch = await handle.evaluateHandle(watchTextTarget).catch(() => {
    signal.throwIfAborted();
    throw new PageTargetChangedBeforeAction('该控件已变化或当前不接受文字输入。');
  });
  try {
    await check();
    const state = await handle.evaluate(controlOperation, { kind: 'inspect' as const });
    if (!state.hitPoint || !state.usable || state.identity !== identity)
      throw new PageTargetChangedBeforeAction();
    signal.throwIfAborted();
    await page.mouse.click(state.hitPoint.x, state.hitPoint.y);
    if (!(await watch.evaluate((guard) => guard.selectAll()))) throw focusLost();
    // 可打印键触发真正的键盘事件；中文和多行文本由 Chrome 提交，避免用 Enter 误触发表单。
    const parts = value.match(/[ -~]|[^ -~]+/gu) ?? [];
    for (const part of parts.length ? parts : ['']) {
      await check();
      signal.throwIfAborted();
      if (!(await watch.evaluate((guard) => guard.ready()))) throw focusLost();
      if (!part) {
        if (!(await handle.evaluate(fieldHasValue, ''))) {
          await page.keyboard.press('Backspace');
        }
      } else if (/^[ -~]$/.test(part)) await page.keyboard.type(part);
      else await page.keyboard.sendCharacter(part);
    }
    signal.throwIfAborted();
    if (!(await watch.evaluate((guard) => guard.commit()))) throw focusLost();
    await delay(100, signal);
    if (!(await handle.evaluate(fieldHasValue, value))) {
      throw new AppError(
        'PAGE_EXTRACT_FAILED',
        '页面未保留本次输入的值，请核对字段后继续。',
      );
    }
  } finally {
    try {
      await watch.evaluate((guard) => guard.close());
    } catch {
      // 文档已销毁或调试连接已关闭；原文档的限时监听会自行结束。
    } finally {
      await watch.dispose();
    }
  }
}
