import {
  connect,
  ExtensionTransport,
  type ElementHandle,
  type SerializedAXNode,
} from 'puppeteer-core/lib/puppeteer/puppeteer-core-browser.js';
import { browser } from 'wxt/browser';
import type { PageAction, PageNode, PageObservation } from '@/types/page-operation';
import { AppError, PageTargetChangedBeforeAction } from '@/utils/errors';
import {
  bindNavigationLinks,
  nativeLinkAddress,
  openObservedLink,
} from '@/services/page-operation-links';
import { chooseCustom, selectionMatches } from '@/services/page-operation-selection';
import { fillTextField } from '@/services/page-operation-input';
import {
  clickControl,
  controlOperation,
  delay,
  fieldHasValue,
  indicate,
  matchingOption,
  selectNative,
  stale,
} from '@/services/page-operation-controls';
import {
  describeOperationTree,
  enrichFormSemantics,
  isActionRole,
  redactEditors,
} from '@/services/page-operation-snapshot';

/** 连接仅在用户开启的单次操作中存活。 */
export interface PageOperationExecutor {
  observe(): Promise<PageObservation>;
  inspect(): Promise<PageObservation>;
  perform(snapshot: string, action: PageAction): Promise<void>;
  verifyFields(snapshot: string, actions: PageAction[]): Promise<string[] | false>;
  /** 等待点击或选择触发的异步网络请求与 DOM 动态重绘趋于稳定。 */
  settle?(): Promise<void>;
  close(): Promise<void>;
}

const detached = () =>
  new AppError('PAGE_EXTRACT_FAILED', '已与原标签页断开连接，请结束本次操作后重试。');
const challengeTitle =
  /^(?:百度安全验证|安全验证|人机验证|验证码|just a moment|verification required|security verification|verify you are human)/i;
const challengeText =
  /请(?:先)?完成(?:下方|安全|人机|滑块|以下)?验证|请拖动滑块|验证您是真人|verify (?:that )?you are (?:a )?human|checking (?:your browser|if the site connection is secure)/i;

function allowedUrl(raw: string): URL {
  const url = new URL(raw);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new AppError('UNSUPPORTED_PAGE', '网页操作仅支持普通 HTTP 或 HTTPS 页面。');
  }
  return url;
}

interface ObservedPage {
  view: PageObservation;
  raw: Map<string, SerializedAXNode>;
  navigationLinks?: Map<string, string>;
}

function sameControl(a: PageNode, b: PageNode): boolean {
  return (
    a.ref === b.ref &&
    a.role === b.role &&
    a.scope === b.scope &&
    a.name === b.name &&
    !b.disabled
  );
}

/** 通过扩展 transport 连接用户现有的单一标签页，连接本身不启动浏览器。 */
export async function openPageOperation(
  tabId: number,
  expectedUrl: string,
  signal: AbortSignal,
  onDisconnect?: () => void,
): Promise<PageOperationExecutor> {
  const initial = allowedUrl(expectedUrl);
  signal.throwIfAborted();
  if (!browser.runtime.getManifest().permissions?.includes('debugger')) {
    throw new AppError(
      'PAGE_EXTRACT_FAILED',
      '当前加载的拾页扩展缺少调试权限。请在 Chrome 扩展管理页重新加载新版拾页。',
    );
  }
  const tab = await browser.tabs.get(tabId);
  if (!tab.active || tab.url !== expectedUrl) throw stale();
  signal.throwIfAborted();
  const transport = await ExtensionTransport.connectTab(tabId).catch(() => {
    throw new AppError(
      'PAGE_EXTRACT_FAILED',
      '无法连接当前标签页，请检查调试权限或关闭占用连接的开发者工具。',
    );
  });
  let ended = false;
  let lost = false;
  const onDetach = (source: { tabId?: number }) => {
    if (source.tabId === tabId && !ended) {
      lost = true;
      transport.onclose?.();
      onDisconnect?.();
    }
  };
  // connect 的协议握手可能尚未返回；取消后立即释放刚取得的 debugger。
  const abortOpening = () => {
    if (lost || ended) return;
    ended = true;
    transport.onclose?.();
    transport.close();
  };
  browser.debugger.onDetach.addListener(onDetach);
  signal.addEventListener('abort', abortOpening, { once: true });
  const remote = await (async () => {
    if (signal.aborted) abortOpening();
    signal.throwIfAborted();
    return connect({ transport, defaultViewport: null, protocolTimeout: 7_000 });
  })()
    .catch((error) => {
      browser.debugger.onDetach.removeListener(onDetach);
      if (!lost && !ended) transport.close();
      signal.throwIfAborted();
      throw error;
    })
    .finally(() => signal.removeEventListener('abort', abortOpening));
  const abort = () => {
    void close().catch(() => {});
  };
  async function close() {
    if (ended) return;
    ended = true;
    signal.removeEventListener('abort', abort);
    browser.debugger.onDetach.removeListener(onDetach);
    if (!lost) await remote.disconnect();
  }
  signal.addEventListener('abort', abort, { once: true });
  try {
    signal.throwIfAborted();
    const [page] = await remote.pages();
    if (!page || page.url() !== expectedUrl) throw stale();
    let lastAddress: string | undefined;
    const check = () => {
      signal.throwIfAborted();
      if (ended || lost || page.isClosed() || !remote.connected) throw detached();
    };
    const active = async () => {
      check();
      const current = await browser.tabs.get(tabId);
      if (!current.active || current.windowId !== tab.windowId) throw stale();
      check();
      return current;
    };
    const beforeMutation = async () => {
      const current = await active();
      if (
        current.url !== lastAddress ||
        !current.url ||
        allowedUrl(current.url).origin !== initial.origin
      )
        throw stale();
    };
    let navigation = 0;
    let article: { address: string; version: number } | undefined;
    const authorizedExternalHistory = new Set<string>();

    interface NavigationHistoryEntry {
      id: number;
      url: string;
    }
    interface NavigationHistoryResult {
      currentIndex: number;
      entries: NavigationHistoryEntry[];
    }
    const readNavigationHistory = async (): Promise<
      NavigationHistoryResult | undefined
    > => {
      const raw: unknown = await browser.debugger
        .sendCommand({ tabId }, 'Page.getNavigationHistory')
        .catch(() => undefined);
      if (
        raw &&
        typeof raw === 'object' &&
        'currentIndex' in raw &&
        'entries' in raw &&
        typeof (raw as NavigationHistoryResult).currentIndex === 'number' &&
        Array.isArray((raw as NavigationHistoryResult).entries)
      ) {
        return raw as NavigationHistoryResult;
      }
      return undefined;
    };

    const startupHistory = await readNavigationHistory();
    // 冻结任务启动前该标签页已有的历史条目，禁止模型后退读取任务开始前的私人浏览记录。
    const preTaskEntryIds = new Set<number>(
      startupHistory
        ? startupHistory.entries
            .slice(0, startupHistory.currentIndex)
            .map((entry) => entry.id)
        : [],
    );

    const isPermittedHistoryEntry = (
      entry: NavigationHistoryEntry | undefined,
    ): entry is NavigationHistoryEntry => {
      if (!entry || preTaskEntryIds.has(entry.id)) return false;
      try {
        const parsed = allowedUrl(entry.url);
        return (
          parsed.origin === initial.origin ||
          authorizedExternalHistory.has(parsed.href) ||
          authorizedExternalHistory.has(parsed.origin + parsed.pathname)
        );
      } catch {
        return false;
      }
    };

    const getHistoryBounds = async () => {
      const history = await readNavigationHistory();
      if (!history) {
        return {
          prev: undefined,
          next: undefined,
          canGoBack: false,
          canGoForward: false,
        };
      }
      const prev = history.entries[history.currentIndex - 1];
      const next = history.entries[history.currentIndex + 1];
      const canGoBack = isPermittedHistoryEntry(prev);
      const canGoForward = isPermittedHistoryEntry(next);
      return {
        prev: canGoBack ? prev : undefined,
        next: canGoForward ? next : undefined,
        canGoBack,
        canGoForward,
      };
    };
    const inflightRequests = new Set<object>();
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        navigation++;
        inflightRequests.clear();
      }
    });
    page.on('request', (req) => {
      if (['fetch', 'xhr'].includes(req.resourceType())) inflightRequests.add(req);
    });
    page.on('requestfinished', (req) => {
      inflightRequests.delete(req);
    });
    page.on('requestfailed', (req) => {
      inflightRequests.delete(req);
    });
    const changed = new Error('页面正在跳转');
    const readOnce = async (actionable: boolean): Promise<ObservedPage> => {
      const current = await active();
      const version = navigation;
      check();
      const location = allowedUrl(page.url());
      if (current.url !== location.href) throw changed;
      const external = initial.origin !== location.origin;
      if (
        external &&
        (article?.address !== location.href || article.version !== version)
      ) {
        if (
          !challengeTitle.test(current.title ?? '') &&
          !(
            /(^|\.)wappass\.baidu\.com$/i.test(location.hostname) &&
            /captcha/i.test(location.pathname)
          )
        ) {
          throw new AppError(
            'UNSUPPORTED_PAGE',
            '页面已转到其他网站，请重新开始网页操作。',
          );
        }
        return {
          raw: new Map(),
          view: {
            snapshot: crypto.randomUUID(),
            documentId: 'challenge-' + navigation,
            url: location.origin + location.pathname,
            title: '安全验证',
            text: '',
            nodes: [],
            challenge: true,
          },
        };
      }
      const root = await page.accessibility.snapshot({ interestingOnly: false });
      if (!root) throw changed;
      const raw = new Map<string, SerializedAXNode>();
      const title = root.name?.slice(0, 200) ?? '';
      let challenge =
        challengeTitle.test(title) ||
        (/(^|\.)wappass\.baidu\.com$/i.test(location.hostname) &&
          /captcha/i.test(location.pathname));
      await redactEditors(page, root);
      await enrichFormSemantics(page, root);
      const loading =
        root.busy === true ||
        (await page.evaluate(
          () =>
            document.readyState === 'loading' ||
            !!document.querySelector(
              'html[aria-busy="true"],body[aria-busy="true"],main[aria-busy="true"],[role="main"][aria-busy="true"]',
            ),
        ));
      const description = describeOperationTree(root, (node, index) => {
        const ref = node.backendNodeId ? 'e' + node.backendNodeId : 'r' + index;
        if (node.backendNodeId) raw.set(ref, node);
        return ref;
      });
      challenge ||=
        challengeText.test(description.text.slice(0, 2000)) &&
        description.text.length < 3000;
      let navigationLinks: Map<string, string> | undefined;
      if (external) {
        for (const node of description.nodes)
          if (isActionRole(node.role)) node.disabled = true;
      } else if (actionable && !challenge) {
        navigationLinks = await bindNavigationLinks(description.nodes, raw);
      }
      check();
      if (page.url() !== location.href || version !== navigation) throw changed;
      const hashRoute = location.hash.startsWith('#/')
        ? '#' + location.hash.slice(1).split(/[?&#;]/, 1)[0]
        : '';
      const historyBounds = actionable ? await getHistoryBounds() : undefined;
      const view: PageObservation = {
        snapshot: crypto.randomUUID(),
        documentId: root.loaderId,
        url: location.origin + location.pathname + hashRoute,
        title: challenge ? '安全验证' : title,
        text: challenge ? '' : description.text,
        nodes: challenge ? [] : description.nodes,
        challenge,
        loading,
        ...(historyBounds?.canGoBack ? { canGoBack: true } : {}),
        ...(historyBounds?.canGoForward ? { canGoForward: true } : {}),
      };
      return { view, raw, navigationLinks };
    };
    const read = async (actionable = false) => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await readOnce(actionable);
        } catch (error) {
          check();
          if (
            attempt >= 3 ||
            !(
              error === changed ||
              (error instanceof Error &&
                /execution context was destroyed|cannot find context|frame was detached|no frame with given id/i.test(
                  error.message,
                ))
            )
          )
            throw error;
          await delay(120, signal);
        }
      }
    };
    let last: PageObservation | undefined;
    let links = new Map<string, string | undefined>();
    let navigationLinks: Map<string, string> | undefined;
    const selectedLabels = new Map<string, string>();
    return {
      close,
      async observe() {
        const observed = await read(true);
        const { view, raw } = observed;
        navigationLinks = observed.navigationLinks;
        links = new Map(
          [...raw]
            .filter(([, node]) => node.role === 'link')
            .map(([ref, node]) => [ref, node.url]),
        );
        last = view;
        lastAddress = page.url();
        selectedLabels.clear();
        return last;
      },
      async inspect() {
        return (await read()).view;
      },
      async settle() {
        const startedAt = Date.now();
        const maxWaitMs = 3_600;
        const onsetMs = 150;
        const quietMs = 260;
        let sawActivity = inflightRequests.size > 0;
        for (;;) {
          check();
          const elapsed = Date.now() - startedAt;
          if (elapsed >= maxWaitMs) return;
          const windowMs = sawActivity ? quietMs : onsetMs;
          const domState = await page
            .evaluate(
              (waitMs) =>
                new Promise<{ mutated: boolean; busy: boolean }>((resolve) => {
                  let mutated = false;
                  const root = document.documentElement;
                  const isBusy = () =>
                    document.readyState === 'loading' ||
                    Boolean(document.querySelector('[aria-busy="true"]'));
                  if (!root) {
                    resolve({ mutated: false, busy: isBusy() });
                    return;
                  }
                  const observer = new MutationObserver(() => {
                    mutated = true;
                  });
                  observer.observe(root, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    characterData: true,
                  });
                  window.setTimeout(() => {
                    observer.disconnect();
                    resolve({ mutated, busy: isBusy() });
                  }, waitMs);
                }),
              Math.min(windowMs, maxWaitMs - elapsed),
            )
            .catch(() => ({ mutated: true, busy: false }));
          check();
          const activeNetwork = inflightRequests.size > 0;
          if (domState.mutated || domState.busy || activeNetwork) {
            sawActivity = true;
            if (!domState.mutated && (domState.busy || activeNetwork)) {
              await delay(90, signal);
            }
            continue;
          }
          return;
        }
      },
      async verifyFields(snapshot, actions) {
        if (!last || last.snapshot !== snapshot) return false;
        const { view, raw } = await read();
        if (
          view.challenge ||
          page.url() !== lastAddress ||
          view.url !== last.url ||
          view.documentId !== last.documentId
        )
          return false;
        const values: string[] = [];
        for (const action of actions) {
          if (action.kind === 'click' || action.kind === 'navigate') return false;
          const ref = action.ref;
          const original = last.nodes.find((node) => node.ref === ref);
          const selected = selectedLabels.get(ref);
          let live = view.nodes.find((node) => node.ref === ref);
          if (!live && original) {
            const matches = view.nodes.filter(
              (node) =>
                node.role === original.role &&
                node.scope === original.scope &&
                (node.name === original.name ||
                  (action.kind === 'select' &&
                    Boolean(selected) &&
                    node.name === selected)),
            );
            if (matches.length === 1) live = matches[0];
          }
          if (
            !original ||
            !live ||
            live.scope !== original.scope ||
            live.role !== original.role
          )
            return false;
          if (
            live.name !== original.name &&
            (action.kind !== 'select' || live.name !== selected)
          )
            return false;
          const handle = await raw.get(live.ref)?.elementHandle();
          if (!handle) return false;
          try {
            if (action.kind === 'fill') {
              if (!(await handle.evaluate(fieldHasValue, action.value))) return false;
              values.push(action.value);
            } else {
              if (
                !selected ||
                !matchingOption([selected], action.value, (value) => value) ||
                !(await handle.evaluate(selectionMatches, selected))
              )
                return false;
              values.push(selected);
            }
          } finally {
            await handle.dispose();
          }
        }
        return values;
      },
      async perform(snapshot, action) {
        const initialView = last;
        if (!initialView || initialView.snapshot !== snapshot) {
          throw new PageTargetChangedBeforeAction();
        }
        if (action.kind === 'navigate') {
          let issued = false;
          try {
            const current = await active();
            if (!current.url || current.url !== lastAddress) throw stale();
            const bounds = await getHistoryBounds();
            const targetEntry = action.direction === 'back' ? bounds.prev : bounds.next;
            if (!targetEntry) {
              throw new AppError(
                'PAGE_EXTRACT_FAILED',
                action.direction === 'back'
                  ? '当前已在本次操作的起始页，不能继续后退。'
                  : '当前没有可前进的历史页面。',
              );
            }
            const expectedTarget = allowedUrl(targetEntry.url);
            issued = true;
            await (
              action.direction === 'back'
                ? page.goBack({
                    waitUntil: 'domcontentloaded',
                    timeout: 60_000,
                    signal,
                  })
                : page.goForward({
                    waitUntil: 'domcontentloaded',
                    timeout: 60_000,
                    signal,
                  })
            ).catch(() => {
              signal.throwIfAborted();
              throw new AppError(
                'PAGE_EXTRACT_FAILED',
                action.direction === 'back'
                  ? '尝试后退时未能确认目标页面，请核对当前标签页。'
                  : '尝试前进时未能确认目标页面，请核对当前标签页。',
              );
            });
            check();
            const landed = allowedUrl(page.url());
            if (landed.origin !== initial.origin) {
              if (
                !authorizedExternalHistory.has(landed.href) &&
                !authorizedExternalHistory.has(landed.origin + landed.pathname) &&
                landed.origin !== expectedTarget.origin
              ) {
                throw new AppError(
                  'UNSUPPORTED_PAGE',
                  '页面已转到其他网站，请重新开始网页操作。',
                );
              }
              authorizedExternalHistory.add(landed.href);
              authorizedExternalHistory.add(landed.origin + landed.pathname);
              article = { address: landed.href, version: navigation };
            } else {
              article = undefined;
            }
            return;
          } catch (error) {
            signal.throwIfAborted();
            if (!issued) {
              throw new PageTargetChangedBeforeAction(
                error instanceof AppError ? error.message : undefined,
              );
            }
            throw error;
          }
        }
        const original = initialView.nodes.find((node) => node.ref === action.ref);
        if (!original || !isActionRole(original.role))
          throw new PageTargetChangedBeforeAction();
        const resolve = async () => {
          const { view, raw } = await read();
          const target = view.nodes.find((node) => sameControl(original, node));
          if (
            view.challenge ||
            view.documentId !== initialView.documentId ||
            view.url !== initialView.url ||
            !target ||
            !raw.has(target.ref)
          )
            throw new PageTargetChangedBeforeAction();
          const node = raw.get(target.ref);
          if (node?.role === 'link' && links.get(target.ref) !== node.url)
            throw new PageTargetChangedBeforeAction();
          return node;
        };
        let handle: ElementHandle<Element> | null | undefined;
        let issued = false;
        try {
          check();
          const node = await resolve();
          handle = await node?.elementHandle();
          if (!handle) throw new PageTargetChangedBeforeAction();
          const state = await indicate(handle, signal);
          await resolve();
          await beforeMutation();
          if (action.kind === 'click') {
            if (original.navigable) {
              const href = navigationLinks?.get(original.ref);
              const current = await handle.evaluate(controlOperation, {
                kind: 'inspect' as const,
              });
              if (
                !href ||
                !current.usable ||
                current.identity !== state.identity ||
                (await handle.evaluate(nativeLinkAddress)) !== href
              )
                throw new PageTargetChangedBeforeAction();
              await beforeMutation();
              issued = true;
              const address = await openObservedLink(page, href, signal);
              check();
              // 仅开放本次导航落地的文档供回读及任务内前进/后退复用；用户手动跳转不会继承授权。
              if (allowedUrl(address).origin !== initial.origin) {
                const parsedAddress = allowedUrl(address);
                authorizedExternalHistory.add(parsedAddress.href);
                authorizedExternalHistory.add(
                  parsedAddress.origin + parsedAddress.pathname,
                );
              }
              article = { address, version: navigation };
              return;
            }
            const clicked = await clickControl(
              page,
              handle,
              state.identity,
              beforeMutation,
              signal,
            ).catch((error: unknown) => {
              if (error instanceof PageTargetChangedBeforeAction) throw error;
              issued = true;
              throw error;
            });
            issued = clicked.dispatched;
          } else if (action.kind === 'fill') {
            issued = true;
            if (!state.temporal) {
              await fillTextField(
                page,
                handle,
                state.identity,
                action.value,
                beforeMutation,
                signal,
              );
            } else if (
              !(
                await handle.evaluate(controlOperation, {
                  kind: 'setTemporal' as const,
                  identity: state.identity,
                  value: action.value,
                })
              ).applied ||
              !(await handle.evaluate(fieldHasValue, action.value))
            ) {
              throw new AppError(
                'PAGE_EXTRACT_FAILED',
                '无法核对本次填写的字段，请重新查看网页。',
              );
            }
          } else if (state.nativeSelect) {
            issued = true;
            selectedLabels.set(
              action.ref,
              await selectNative(handle, action.value, state.identity, beforeMutation),
            );
          } else {
            issued = true;
            selectedLabels.set(
              action.ref,
              await chooseCustom(
                page,
                handle,
                action.value,
                state.identity,
                signal,
                beforeMutation,
              ),
            );
          }
        } catch (error) {
          signal.throwIfAborted();
          if (!issued)
            throw new PageTargetChangedBeforeAction(
              error instanceof AppError ? error.message : undefined,
            );
          throw error;
        } finally {
          await handle?.dispose();
        }
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
