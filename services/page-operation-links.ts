import type {
  HTTPRequest,
  Page,
  SerializedAXNode,
} from 'puppeteer-core/lib/puppeteer/puppeteer-core-browser.js';
import type { PageNode } from '@/types/page-operation';
import { AppError } from '@/utils/errors';

/** 在页面中只读取原生链接的导航目标，不调用页面事件处理器。 */
export function nativeLinkAddress(element: Element): string | null {
  if (!(element instanceof HTMLAnchorElement) || !element.isConnected) return null;
  const href = element.getAttribute('href')?.trim();
  if (
    !href ||
    href === '#' ||
    href === '#!' ||
    element.hasAttribute('download') ||
    element.hasAttribute('data-confirm') ||
    element.hasAttribute('data-turbo-confirm') ||
    !['', 'get'].includes(
      (
        element.getAttribute('data-method') ||
        element.getAttribute('data-turbo-method') ||
        ''
      ).toLowerCase(),
    )
  )
    return null;
  let url: URL;
  try {
    url = new URL(element.href);
  } catch {
    return null;
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.href === element.ownerDocument.URL
  )
    return null;
  return url.href;
}

/** 具有明确业务动作语义的链接仍按原有控件确认规则处理。 */
export function isReadingLink(address: string, name: string): boolean {
  const url = new URL(address);
  const action =
    /(?:^|[^a-z])(?:delete|remove|destroy|erase|pay|purchase|buy|order-now|checkout|transfer|submit|send|publish|approve|authorize|logout|log-out|signout|sign-out|unsubscribe)(?:$|[^a-z])/i;
  const actionLabel =
    /^(?:删除|移除|清空|付款|支付|购买|下单|转账|提交|发送|发布|授权|注销|退出登录|取消订阅|delete\b|remove\b|pay\b|purchase\b|buy\b|submit\b|send\b|publish\b|approve\b|authorize\b|log\s*out\b|sign\s*out\b)/i;
  const route = (value: string) =>
    action.test(value) || /(?:^|\/)(?:删除|付款|购买|提交|注销)(?:$|\/)/u.test(value);
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return false;
  }
  return (
    !actionLabel.test(name.trim()) &&
    !route(path) &&
    ![...url.searchParams].some(
      ([key, value]) =>
        route(key) ||
        (/^(?:action|cmd|command|do|method|op|operation)$/i.test(key) && route(value)),
    )
  );
}

/** 将可见 AX 节点与真实锚点绑定；地址映射仅用于本轮操作。 */
export async function bindNavigationLinks(
  nodes: PageNode[],
  raw: Map<string, SerializedAXNode>,
): Promise<Map<string, string>> {
  const links = new Map<string, string>();
  const candidates = nodes.filter(
    (node) => node.role === 'link' && !node.disabled && raw.has(node.ref),
  );
  // 只在要发给模型的快照上绑定，限制并发 CDP 命令数量。
  for (let i = 0; i < candidates.length; i += 16) {
    await Promise.all(
      candidates.slice(i, i + 16).map(async (node) => {
        const rawNode = raw.get(node.ref);
        const handle = await rawNode?.elementHandle().catch((error: unknown) => {
          if (
            error instanceof Error &&
            /No node with given id|Could not find node with given id/i.test(error.message)
          )
            return null;
          throw error;
        });
        if (!handle) return;
        try {
          const address = await handle.evaluate(nativeLinkAddress);
          if (
            address &&
            (!rawNode?.url || rawNode.url === address) &&
            isReadingLink(address, node.name)
          ) {
            node.navigable = true;
            links.set(node.ref, address);
          }
        } finally {
          await handle.dispose();
        }
      }),
    );
  }
  return links;
}

function requestAddress(href: string): string | undefined {
  const url = new URL(href);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
  url.hash = '';
  return url.href;
}

type NavigationRequest = Pick<HTTPRequest, 'isNavigationRequest' | 'method' | 'url'>;

/** 只接受所选 href 发起的主文档 GET 以及其 HTTP 重定向链。 */
export function reachedLink(
  from: string,
  href: string,
  current: string,
  request?: NavigationRequest & { redirectChain(): NavigationRequest[] },
): boolean {
  if (!request) return href === current && requestAddress(href) === requestAddress(from);
  const chain = [...request.redirectChain(), request];
  return (
    chain.every(
      (item) =>
        item.isNavigationRequest() &&
        item.method() === 'GET' &&
        !!requestAddress(item.url()),
    ) &&
    requestAddress(chain[0].url()) === requestAddress(href) &&
    requestAddress(request.url()) === requestAddress(current)
  );
}

function safeNavigationReferer(from: string, target: string): string | undefined {
  try {
    const src = new URL(from);
    const dst = new URL(target);
    if (!['http:', 'https:'].includes(src.protocol)) return undefined;
    if (src.protocol === 'https:' && dst.protocol === 'http:') return undefined;
    return src.origin === dst.origin ? `${src.origin}${src.pathname}` : `${src.origin}/`;
  } catch {
    return undefined;
  }
}

/** 将核实的原生链接作为原标签页导航，默认新窗口的结果也能在原会话里继续读取。 */
export async function openObservedLink(
  page: Page,
  href: string,
  signal: AbortSignal,
): Promise<string> {
  const from = page.url();
  const referer = safeNavigationReferer(from, href);
  const response = await page
    .goto(href, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
      signal,
      ...(referer ? { referer } : {}),
    })
    .catch(() => {
      signal.throwIfAborted();
      throw new AppError(
        'PAGE_EXTRACT_FAILED',
        '已尝试打开链接，尚未确认目标页面。请核对当前标签页。',
      );
    });
  signal.throwIfAborted();
  const address = page.url();
  if (
    (response && response.frame() !== page.mainFrame()) ||
    !reachedLink(from, href, address, response?.request())
  ) {
    throw new AppError('PAGE_EXTRACT_FAILED', '网页跳转与所选链接不符，已停止读取。');
  }
  return address;
}
