import type {
  Page,
  ElementHandle,
} from 'puppeteer-core/lib/puppeteer/puppeteer-core-browser.js';
import { AppError } from '@/utils/errors';
import {
  clickControl,
  delay,
  indicate,
  matchingOption,
  stale,
} from '@/services/page-operation-controls';

/** 只从该触发器所控制或本次展开的唯一列表中读取选项。 */
export async function chooseCustom(
  page: Page,
  trigger: ElementHandle<Element>,
  value: string,
  identity: string,
  signal: AbortSignal,
  check: () => Promise<void>,
) {
  if (
    !(await trigger.evaluate((el) =>
      el.matches('[role="combobox"],[aria-haspopup="listbox"]'),
    ))
  ) {
    throw new AppError('PAGE_EXTRACT_FAILED', '无法确认这是可选择的列表控件。');
  }
  const before = await visibleLists(page);
  if (await trigger.evaluate((el) => el.getAttribute('aria-expanded') !== 'true')) {
    await clickControl(page, trigger, identity, check, signal);
  }
  for (let poll = 0; poll < 12; poll++) {
    await delay(130, signal);
    await check();
    const lists = await page.$$('pierce/[role="listbox"]');
    try {
      const controlled = await trigger.evaluate((el) =>
        (el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '')
          .split(/\s+/)
          .filter(Boolean),
      );
      const candidates = [];
      for (const list of lists) {
        const visible = await list.evaluate(
          (el) =>
            !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden',
        );
        if (!visible) continue;
        if (
          controlled.length
            ? controlled.includes(await list.evaluate((el) => el.id))
            : !before.has(await list.backendNodeId())
        ) {
          candidates.push(list);
        }
      }
      if (candidates.length > 1) throw stale();
      if (!candidates.length) continue;
      const options = await candidates[0].$$('[role="option"]');
      try {
        const choices = [];
        for (const option of options) {
          const label = await option.evaluate((el) =>
            !el.matches('[aria-disabled="true"],:disabled') && el.getClientRects().length
              ? (el.getAttribute('aria-label') || el.textContent || '').trim()
              : '',
          );
          if (label) choices.push({ option, label });
        }
        const match = matchingOption(choices, value, (choice) => choice.label);
        if (!match) continue;
        const optionState = await indicate(match.option, signal);
        await check();
        if (
          !(await match.option.evaluate(
            (el, list) => el.closest('[role="listbox"]') === list,
            candidates[0],
          ))
        )
          throw stale();
        if (
          !(await match.option.evaluate(
            (el, label) =>
              (el.getAttribute('aria-label') || el.textContent || '').trim() === label,
            match.label,
          ))
        )
          throw stale();
        await clickControl(page, match.option, optionState.identity, check, signal);
        for (let read = 0; read < 5; read++) {
          await delay(90, signal);
          await check();
          if (
            (await trigger.evaluate(selectionMatches, match.label)) ||
            (await match.option.evaluate(
              (el) => el.isConnected && el.getAttribute('aria-selected') === 'true',
            ))
          )
            return match.label;
        }
        throw new AppError('PAGE_EXTRACT_FAILED', '已点击选项，但无法回读选中值。');
      } finally {
        await Promise.all(options.map((option) => option.dispose()));
      }
    } finally {
      await Promise.all(lists.map((list) => list.dispose()));
    }
  }
  throw new AppError(
    'PAGE_EXTRACT_FAILED',
    '未能在该控件的列表中确定目标选项，请重新查看网页。',
  );
}

async function visibleLists(page: Page): Promise<Set<number>> {
  const elements = await page.$$('pierce/[role="listbox"]');
  try {
    const ids = new Set<number>();
    for (const element of elements) {
      if (
        await element.evaluate(
          (el) =>
            !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden',
        )
      ) {
        ids.add(await element.backendNodeId());
      }
    }
    return ids;
  } finally {
    await Promise.all(elements.map((element) => element.dispose()));
  }
}

/** 只核对本任务已点击的精确选项，包括有 aria-controls 的弹层。 */
export function selectionMatches(el: Element, expected: string): boolean {
  if (!el.isConnected) return false;
  if (el instanceof HTMLSelectElement) return el.selectedOptions[0]?.label === expected;
  const text = el instanceof HTMLInputElement ? el.value : el.textContent;
  if (
    el.getAttribute('aria-expanded') !== 'true' &&
    ((text ?? '').trim() === expected || el.getAttribute('aria-valuetext') === expected)
  )
    return true;
  const root = el.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return false;
  const ids = (el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '')
    .split(/\s+/)
    .filter(Boolean);
  return ids.some((id) =>
    [
      ...(root
        .getElementById(id)
        ?.querySelectorAll('[role="option"][aria-selected="true"]') ?? []),
    ].some(
      (option) =>
        (option.getAttribute('aria-label') || option.textContent || '').trim() ===
        expected,
    ),
  );
}
