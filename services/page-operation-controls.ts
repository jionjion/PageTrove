import type {
  ElementHandle,
  Page,
} from 'puppeteer-core/lib/puppeteer/puppeteer-core-browser.js';
import { getThemePalette, readCachedThemeColor } from '@/theme/brand';
import { AppError, PageTargetChangedBeforeAction } from '@/utils/errors';

/** 这些函数由 Puppeteer 在目标元素上执行，保持自包含以支持扩展生产构建。 */
export function controlOperation(
  element: Element,
  action:
    | { kind: 'inspect' }
    | { kind: 'click' | 'setTemporal' | 'select'; identity: string; value?: string },
) {
  const checkableInput =
    element instanceof HTMLInputElement &&
    ['radio', 'checkbox'].includes(element.type.toLowerCase());
  const proxyLabel =
    checkableInput &&
    element.labels?.length === 1 &&
    element.labels[0].control === element
      ? element.labels[0]
      : null;
  const box = element.getBoundingClientRect();
  const fragments = [...element.getClientRects()];
  const ownRects = fragments.length ? fragments : [box];
  const proxyBox = proxyLabel?.getBoundingClientRect();
  const proxyFragments = proxyLabel ? [...proxyLabel.getClientRects()] : [];
  const candidateRects =
    proxyLabel && proxyBox
      ? [...ownRects, ...(proxyFragments.length ? proxyFragments : [proxyBox])]
      : ownRects;
  // 换行的新闻标题由多个点击区域组成，外接矩形的中心可能落在空白处。
  let hitPoint: { x: number; y: number } | undefined;
  const hitTarget = candidateRects.some((rect) => {
    const left = Math.max(0, rect.left),
      right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top),
      bottom = Math.min(innerHeight, rect.bottom);
    if (right <= left || bottom <= top) return false;
    const x = (left + right) / 2,
      y = (top + bottom) / 2;
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    let owner: Element | null = hit;
    let hitAllowed = false;
    while (owner) {
      if (owner === element) {
        hitAllowed = true;
        break;
      }
      if (proxyLabel && owner === proxyLabel) {
        const nestedInteractive = hit?.closest('a[href],button,input,select,textarea');
        hitAllowed = !nestedInteractive || nestedInteractive === element;
        break;
      }
      const root = owner.getRootNode();
      owner = owner.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    if (!hitAllowed) return false;
    hitPoint = { x, y };
    return true;
  });
  const forbidden =
    '[inert],[aria-hidden="true"],[aria-disabled="true"],:disabled,input[type="hidden"],input[type="password"],[autocomplete*="password" i],[autocomplete~="one-time-code" i],[autocomplete*="cc-" i]';
  let permitted = true;
  let boundary: Element | null = element;
  while (boundary) {
    if (boundary.closest(forbidden)) {
      permitted = false;
      break;
    }
    const root = boundary.getRootNode();
    boundary = root instanceof ShadowRoot ? root.host : null;
  }
  const effectiveBox = box.width > 0 && box.height > 0 ? box : (proxyBox ?? box);
  const usable =
    element.isConnected &&
    permitted &&
    hitTarget &&
    effectiveBox.width > 0 &&
    effectiveBox.height > 0;
  const row = element.closest('tr,[role="row"]');
  const form = element.closest('form');
  const rowLabels = row
    ? [...row.querySelectorAll('th,td,[role="cell"],[role="gridcell"]')]
        .filter((cell) => !cell.querySelector('input,textarea,select,[contenteditable]'))
        .map((cell) => cell.textContent?.trim().slice(0, 70))
        .slice(0, 6)
    : [];
  // 只读语义、链接身份及上下文；不读取输入框 value。
  const identity = JSON.stringify([
    element.tagName,
    ...[
      'id',
      'name',
      'type',
      'role',
      'aria-label',
      'aria-labelledby',
      'aria-controls',
      'placeholder',
      'href',
      'formaction',
    ].map((attr) => element.getAttribute(attr)),
    form?.id,
    form?.getAttribute('action'),
    row?.getAttribute('data-row-key'),
    rowLabels,
    element.closest('[role="listbox"]')?.id,
    element.matches('button,a,[role="option"],[role="menuitem"]')
      ? element.textContent?.trim().slice(0, 180)
      : undefined,
  ]);
  const state = {
    usable,
    identity,
    nativeSelect: element instanceof HTMLSelectElement,
    hitPoint,
    temporal:
      element instanceof HTMLInputElement && ['date', 'time'].includes(element.type),
    applied: false,
  };
  if (
    action.kind === 'inspect' ||
    !usable ||
    identity !== action.identity ||
    !(element instanceof HTMLElement)
  )
    return state;
  if (action.kind === 'click') {
    if (element instanceof HTMLAnchorElement) {
      if (element.hasAttribute('download')) return state;
      const rawHref = element.getAttribute('href')?.trim() ?? '';
      const inPageTrigger =
        !rawHref ||
        rawHref.startsWith('#') ||
        /^javascript:\s*(?:void\s*\(\s*0\s*\)\s*;?|0\s*;?|;)?\s*$/i.test(rawHref);
      if (
        !inPageTrigger &&
        ((element.target && element.target.toLowerCase() !== '_self') ||
          !['http:', 'https:'].includes(element.protocol) ||
          element.origin !== location.origin)
      ) {
        return state;
      }
    }
    element.click();
    return { ...state, applied: true };
  }
  const value = action.value ?? '';
  if (action.kind === 'select') {
    if (!(element instanceof HTMLSelectElement) || element.multiple) return state;
    const matches = [...element.options].filter(
      (option) => option.label === value && !option.matches(':disabled'),
    );
    if (matches.length !== 1) return state;
    element.selectedIndex = matches[0].index;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      ...state,
      applied: element.isConnected && element.selectedOptions[0]?.label === value,
    };
  }
  const root = element.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return state;
  // Chrome 的原生日期/时间由多个独立区段组成，接受标准化的值。
  if (!(element instanceof HTMLInputElement) || !state.temporal || element.readOnly)
    return state;
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set;
  if (!setter) return state;
  element.focus();
  if (!element.isConnected || root.activeElement !== element) return state;
  setter.call(element, value);
  element.dispatchEvent(
    new InputEvent('input', {
      bubbles: true,
      composed: true,
      data: value,
      inputType: 'insertText',
    }),
  );
  element.dispatchEvent(new Event('change', { bubbles: true }));
  return { ...state, applied: true };
}

/** 只核对本次用户指定的值，不返回控件中的任意旧值。 */
export function fieldHasValue(element: Element, expected: string): boolean {
  if (!element.isConnected) return false;
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
    ? element.value === expected
    : element instanceof HTMLElement &&
        element.isContentEditable &&
        element.innerText === expected;
}

/** 精确匹配优先；仅在唯一候选时接受省市名称的行政后缀。 */
export function matchingOption<T>(
  options: T[],
  value: string,
  label: (option: T) => string,
): T | undefined {
  const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();
  const expected = normalize(value);
  const exact = options.filter((item) => normalize(label(item)) === expected);
  const found = exact.length
    ? exact
    : options.filter((item) =>
        ['市', '省'].some((suffix) => normalize(label(item)) === expected + suffix),
      );
  if (found.length > 1)
    throw new AppError(
      'PAGE_EXTRACT_FAILED',
      '发现多个同名选项，请重新观察并明确选择范围。',
    );
  return found[0];
}

/** 原生选择只使用唯一、可选的标签，并从原控件回读选中项。 */
export async function selectNative(
  handle: ElementHandle<Element>,
  value: string,
  identity: string,
  check: () => Promise<void>,
) {
  const options = await handle.evaluate((element) =>
    element instanceof HTMLSelectElement
      ? [...element.options]
          .filter((option) => !option.matches(':disabled'))
          .map((option) => option.label)
      : [],
  );
  const target = matchingOption(options, value, (label) => label);
  if (!target) throw new AppError('PAGE_EXTRACT_FAILED', '目标选项未找到，请重新观察。');
  await check();
  const state = await handle.evaluate(controlOperation, {
    kind: 'select' as const,
    value: target,
    identity,
  });
  if (!state.applied)
    throw new AppError('PAGE_EXTRACT_FAILED', '无法确认选中值，请重新观察。');
  return target;
}

/** 目标不再满足之前观察到的语义或命中条件。 */
export const stale = () =>
  new AppError('PAGE_EXTRACT_FAILED', '目标控件已变化或被遮挡，请重新查看网页。');

/** 所有动作提示及页面轮询均能及时响应用户停止。 */
export function delay(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(id);
      reject(signal.reason);
    };
    const id = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

/** 在原控件自身绘制主题色轮廓，不添加可拦截点击的浮层。 */
export async function indicate(handle: ElementHandle<Element>, signal: AbortSignal) {
  await handle.scrollIntoView();
  await handle.evaluate((element) => {
    if (
      element instanceof HTMLInputElement &&
      ['radio', 'checkbox'].includes(element.type.toLowerCase()) &&
      element.labels?.length === 1 &&
      element.labels[0].control === element &&
      (element.getBoundingClientRect().width === 0 ||
        getComputedStyle(element).opacity === '0')
    ) {
      element.labels[0].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  });
  const state = await handle.evaluate(controlOperation, { kind: 'inspect' as const });
  if (!state.usable) throw stale();
  await handle.evaluate((element, color) => {
    const visualTarget =
      element instanceof HTMLInputElement &&
      ['radio', 'checkbox'].includes(element.type.toLowerCase()) &&
      element.labels?.length === 1 &&
      element.labels[0].control === element &&
      (element.getBoundingClientRect().width === 0 ||
        getComputedStyle(element).opacity === '0')
        ? element.labels[0]
        : element;
    const outline = '3px solid ' + color;
    visualTarget.animate(
      [
        { outline, outlineOffset: '3px' },
        { outline, outlineOffset: '3px' },
      ],
      { duration: 520 },
    );
  }, getThemePalette(readCachedThemeColor()).primary);
  await delay(230, signal);
  return state;
}

/** 在页内捕获即将到来的真实鼠标点击，若目标在按下前被遮挡或替换则立即拦截。 */
export function watchClickTarget(element: Element, expectedIdentity: string) {
  if (!(element instanceof HTMLElement)) throw new Error('目标不可点击');
  const checkableInput =
    element instanceof HTMLInputElement &&
    ['radio', 'checkbox'].includes(element.type.toLowerCase());
  const proxyLabel =
    checkableInput &&
    element.labels?.length === 1 &&
    element.labels[0].control === element
      ? element.labels[0]
      : null;
  const allowedAnchor = () => {
    if (!(element instanceof HTMLAnchorElement)) return true;
    if (element.hasAttribute('download')) return false;
    const rawHref = element.getAttribute('href')?.trim() ?? '';
    const inPageTrigger =
      !rawHref ||
      rawHref.startsWith('#') ||
      /^javascript:\s*(?:void\s*\(\s*0\s*\)\s*;?|0\s*;?|;)?\s*$/i.test(rawHref);
    if (inPageTrigger) return true;
    return (
      (!element.target || element.target.toLowerCase() === '_self') &&
      ['http:', 'https:'].includes(element.protocol) &&
      element.origin === location.origin
    );
  };
  const currentIdentity = () => {
    const row = element.closest('tr,[role="row"]');
    const form = element.closest('form');
    const rowLabels = row
      ? [...row.querySelectorAll('th,td,[role="cell"],[role="gridcell"]')]
          .filter(
            (cell) => !cell.querySelector('input,textarea,select,[contenteditable]'),
          )
          .map((cell) => cell.textContent?.trim().slice(0, 70))
          .slice(0, 6)
      : [];
    return JSON.stringify([
      element.tagName,
      ...[
        'id',
        'name',
        'type',
        'role',
        'aria-label',
        'aria-labelledby',
        'aria-controls',
        'placeholder',
        'href',
        'formaction',
      ].map((attr) => element.getAttribute(attr)),
      form?.id,
      form?.getAttribute('action'),
      row?.getAttribute('data-row-key'),
      rowLabels,
      element.closest('[role="listbox"]')?.id,
      element.matches('button,a,[role="option"],[role="menuitem"]')
        ? element.textContent?.trim().slice(0, 180)
        : undefined,
    ]);
  };
  const permitted = () => {
    if (!element.isConnected || !allowedAnchor()) return false;
    const forbidden =
      '[inert],[aria-hidden="true"],[aria-disabled="true"],:disabled,input[type="hidden"],input[type="password"],[autocomplete*="password" i],[autocomplete~="one-time-code" i],[autocomplete*="cc-" i]';
    let boundary: Element | null = element;
    while (boundary) {
      if (boundary.closest(forbidden)) return false;
      const root = boundary.getRootNode();
      boundary = root instanceof ShadowRoot ? root.host : null;
    }
    return currentIdentity() === expectedIdentity;
  };
  if (!permitted()) throw new Error('目标状态已变化');

  const events = new AbortController();
  let blocked = false;
  let pointerDispatched = false;
  const guard = (event: Event) => {
    const path = event.composedPath();
    const hitTarget =
      path.includes(element) || Boolean(proxyLabel && path.includes(proxyLabel));
    if (blocked || !hitTarget || !permitted()) {
      blocked = true;
      event.preventDefault();
      event.stopImmediatePropagation();
      events.abort();
      return;
    }
    if (
      event.type === 'pointerdown' ||
      event.type === 'mousedown' ||
      event.type === 'click'
    ) {
      pointerDispatched = true;
      // 首个按下事件已核实命中原控件且未被遮挡；立即解除监听以免按下时触发的同步 DOM 更新被后续 mouseup/click 误判。
      events.abort();
    }
  };
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
    window.addEventListener(type, guard, { capture: true, signal: events.signal });
  }
  const timer = window.setTimeout(() => events.abort(), 2_000);
  return {
    finish() {
      window.clearTimeout(timer);
      events.abort();
      return { blocked, pointerDispatched };
    },
  };
}

/**
 * 通过 CDP 真实鼠标指针点击目标控件，完整触发 pointerdown / mousedown / mouseup / click，
 * 兼容依赖指针事件的现代动态组件库，同时保留点击前一刻的遮挡与身份校验。
 */
export async function clickControl(
  page: Page,
  handle: ElementHandle<Element>,
  identity: string,
  check: () => Promise<void>,
  signal: AbortSignal,
): Promise<{ dispatched: boolean }> {
  await check();
  const state = await handle.evaluate(controlOperation, { kind: 'inspect' as const });
  if (!state.usable || !state.hitPoint || state.identity !== identity) {
    throw new PageTargetChangedBeforeAction();
  }
  const watch = await handle.evaluateHandle(watchClickTarget, identity).catch(() => {
    signal.throwIfAborted();
    throw new PageTargetChangedBeforeAction();
  });
  try {
    await check();
    signal.throwIfAborted();
    await page.mouse.click(state.hitPoint.x, state.hitPoint.y);
    const outcome = await watch
      .evaluate((guard) => guard.finish())
      .catch(() => ({ blocked: false, pointerDispatched: true }));
    if (outcome.blocked && !outcome.pointerDispatched) {
      throw new PageTargetChangedBeforeAction();
    }
    if (outcome.blocked) {
      throw stale();
    }
    return { dispatched: outcome.pointerDispatched };
  } finally {
    try {
      await watch.evaluate((guard) => guard.finish());
    } catch {
      // 点击可能已触发页面跳转或销毁上下文，原文档限时监听会自动释放。
    } finally {
      await watch.dispose();
    }
  }
}
