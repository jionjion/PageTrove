import { browser } from 'wxt/browser';
import type { PageTarget } from '@/types/page-snapshot';
import { AppError } from '@/utils/errors';
import { isUnsupportedUrl } from '@/services/url-utils';

export interface ViewportRegion {
  left: number;
  top: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface CapturedImage {
  dataUrl: string;
  width: number;
  height: number;
}

export interface CaptureTarget {
  tabId: number;
  windowId: number;
  url: string;
}

interface RegionSelectionResult {
  beforeUrl: string;
  afterUrl: string;
  region: ViewportRegion | null;
}

const PAGE_CHANGED_MESSAGE = '页面已发生变化，请重试';

function pageChangedError(): AppError {
  return new AppError('PAGE_EXTRACT_FAILED', PAGE_CHANGED_MESSAGE);
}

function toCaptureTarget(tab: Browser.tabs.Tab | undefined): CaptureTarget {
  if (typeof tab?.id !== 'number' || typeof tab.windowId !== 'number' || !tab.url) {
    throw new AppError('PAGE_EXTRACT_FAILED', '无法获取当前网页');
  }
  if (isUnsupportedUrl(tab.url)) {
    throw new AppError('UNSUPPORTED_PAGE');
  }
  if (tab.pendingUrl) {
    throw pageChangedError();
  }
  return { tabId: tab.id, windowId: tab.windowId, url: tab.url };
}

/** 在框选或截图开始前核对活动标签，避免将遮罩注入切换后的网页。 */
export async function getActiveCaptureTarget(
  expected?: PageTarget,
): Promise<CaptureTarget> {
  let tab: Browser.tabs.Tab | undefined;
  try {
    [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  } catch {
    throw new AppError('PAGE_EXTRACT_FAILED', '无法获取当前网页');
  }
  const target = toCaptureTarget(tab);
  if (
    expected &&
    (target.url !== expected.url ||
      (expected.tabId !== undefined && target.tabId !== expected.tabId))
  ) {
    throw pageChangedError();
  }
  return target;
}

async function assertCaptureTarget(target: CaptureTarget): Promise<void> {
  let tab: Browser.tabs.Tab;
  let activeTab: Browser.tabs.Tab | undefined;
  try {
    tab = await browser.tabs.get(target.tabId);
    [activeTab] = await browser.tabs.query({
      active: true,
      windowId: target.windowId,
    });
  } catch {
    throw pageChangedError();
  }

  if (
    tab.id !== target.tabId ||
    tab.windowId !== target.windowId ||
    tab.url !== target.url ||
    tab.pendingUrl ||
    !tab.active ||
    activeTab?.id !== target.tabId ||
    activeTab.url !== target.url ||
    activeTab.pendingUrl ||
    isUnsupportedUrl(target.url)
  ) {
    throw pageChangedError();
  }
}

function readRegionSelectionResult(
  value: unknown,
  expectedUrl: string,
): ViewportRegion | null {
  if (typeof value !== 'object' || value === null) {
    throw new AppError('PAGE_EXTRACT_FAILED');
  }
  const result = value as Partial<RegionSelectionResult>;
  if (result.beforeUrl !== expectedUrl || result.afterUrl !== expectedUrl) {
    throw pageChangedError();
  }
  if (result.region === null) return null;
  const region = result.region;
  if (
    !region ||
    ![
      region.left,
      region.top,
      region.width,
      region.height,
      region.viewportWidth,
      region.viewportHeight,
    ].every(Number.isFinite) ||
    region.width <= 0 ||
    region.height <= 0 ||
    region.viewportWidth <= 0 ||
    region.viewportHeight <= 0
  ) {
    throw new AppError('PAGE_EXTRACT_FAILED');
  }
  return region;
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('截图解码失败'));
    image.src = dataUrl;
  });
}

async function cropImage(
  screenshotUrl: string,
  region: ViewportRegion,
): Promise<CapturedImage> {
  const image = await loadImage(screenshotUrl);
  const scaleX = image.naturalWidth / region.viewportWidth;
  const scaleY = image.naturalHeight / region.viewportHeight;

  const sourceX = Math.max(0, Math.round(region.left * scaleX));
  const sourceY = Math.max(0, Math.round(region.top * scaleY));
  const sourceWidth = Math.min(
    image.naturalWidth - sourceX,
    Math.max(1, Math.round(region.width * scaleX)),
  );
  const sourceHeight = Math.min(
    image.naturalHeight - sourceY,
    Math.max(1, Math.round(region.height * scaleY)),
  );

  const maxDimension = 2_048;
  const outputScale = Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * outputScale));
  const height = Math.max(1, Math.round(sourceHeight * outputScale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法创建截图画布');
  context.drawImage(
    image,
    sourceX,
    sourceY,
    sourceWidth,
    sourceHeight,
    0,
    0,
    width,
    height,
  );

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.9),
    width,
    height,
  };
}

async function captureTabRegion(
  target: CaptureTarget,
  region: ViewportRegion,
  signal?: AbortSignal,
): Promise<CapturedImage> {
  signal?.throwIfAborted();
  await assertCaptureTarget(target);
  signal?.throwIfAborted();
  let screenshot: string;
  try {
    screenshot = await browser.tabs.captureVisibleTab(target.windowId, {
      format: 'png',
    });
  } catch {
    throw new AppError('PAGE_EXTRACT_FAILED', '截图失败，请重试');
  }
  signal?.throwIfAborted();
  await assertCaptureTarget(target);
  try {
    const image = await cropImage(screenshot, region);
    signal?.throwIfAborted();
    await assertCaptureTarget(target);
    return image;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('PAGE_EXTRACT_FAILED', '截图失败，请重试');
  }
}

export async function captureCurrentTabRegion(
  region: ViewportRegion,
  target: CaptureTarget,
  signal?: AbortSignal,
): Promise<CapturedImage> {
  return captureTabRegion(target, region, signal);
}

/** 让用户在当前页面拖拽选择可见区域，完成后返回裁剪后的临时截图。 */
export async function captureSelectedRegion(
  signal?: AbortSignal,
  expected?: PageTarget,
): Promise<CapturedImage | null> {
  signal?.throwIfAborted();
  const target = await getActiveCaptureTarget(expected);
  await assertCaptureTarget(target);
  signal?.throwIfAborted();
  const onAbort = () => {
    void cancelRegionSelection(target.tabId);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  let results: { result?: unknown }[];
  try {
    results = await browser.scripting.executeScript({
      target: { tabId: target.tabId },
      func: selectRegionOnPage,
      args: [target.url],
    });
  } catch {
    if (signal?.aborted) throw signal.reason;
    throw new AppError('PAGE_EXTRACT_FAILED', '无法开启截图框选，请刷新页面后重试');
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }

  signal?.throwIfAborted();
  await assertCaptureTarget(target);
  const region = readRegionSelectionResult(results[0]?.result, target.url);
  if (!region) return null;
  signal?.throwIfAborted();
  return captureTabRegion(target, region, signal);
}

async function cancelRegionSelection(tabId: number): Promise<void> {
  try {
    await browser.scripting.executeScript({
      target: { tabId },
      func: cancelRegionSelectionOnPage,
    });
  } catch {
    // 页面已关闭/导航时遮罩也已不再可见。
  }
}

function cancelRegionSelectionOnPage(): void {
  const pageWindow = window as unknown as { __pagetroveCancelCropping?: () => void };
  pageWindow.__pagetroveCancelCropping?.();
}

function selectRegionOnPage(expectedUrl: string): Promise<RegionSelectionResult> {
  const beforeUrl = location.href;
  if (beforeUrl !== expectedUrl) {
    return Promise.resolve({
      beforeUrl,
      afterUrl: location.href,
      region: null,
    });
  }

  return new Promise((resolve) => {
    const finish = (region: ViewportRegion | null) => {
      resolve({ beforeUrl, afterUrl: location.href, region });
    };
    const pageWindow = window as unknown as {
      __pagetroveCropping?: boolean;
      __pagetroveCancelCropping?: () => void;
    };
    if (pageWindow.__pagetroveCropping) {
      finish(null);
      return;
    }
    pageWindow.__pagetroveCropping = true;

    const layer = document.createElement('div');
    layer.style.cssText = [
      'position:fixed',
      'inset:0',
      'z-index:2147483647',
      'cursor:crosshair',
      'background:rgba(0,0,0,.18)',
      'user-select:none',
      'touch-action:none',
    ].join(';');

    const selection = document.createElement('div');
    selection.style.cssText = [
      'position:absolute',
      'display:none',
      'border:2px solid #1677ff',
      'background:rgba(22,119,255,.12)',
      'box-shadow:0 0 0 99999px rgba(0,0,0,.18)',
      'pointer-events:none',
    ].join(';');
    layer.appendChild(selection);

    const tip = document.createElement('div');
    tip.textContent = '拖拽框选截图区域，Esc 取消';
    tip.style.cssText = [
      'position:absolute',
      'top:16px',
      'left:50%',
      'transform:translateX(-50%)',
      'padding:6px 12px',
      'border-radius:6px',
      'background:rgba(0,0,0,.75)',
      'color:#fff',
      'font:13px/1.5 system-ui,sans-serif',
      'pointer-events:none',
    ].join(';');
    layer.appendChild(tip);
    document.documentElement.appendChild(layer);

    let startX: number | undefined;
    let startY: number | undefined;
    let currentRegion: ViewportRegion | undefined;

    const cleanup = () => {
      document.removeEventListener('keydown', onKey, true);
      layer.remove();
      pageWindow.__pagetroveCropping = false;
      delete pageWindow.__pagetroveCancelCropping;
    };

    const render = (x: number, y: number) => {
      if (startX === undefined || startY === undefined) return;
      const left = Math.max(0, Math.min(startX, x));
      const top = Math.max(0, Math.min(startY, y));
      const right = Math.min(innerWidth, Math.max(startX, x));
      const bottom = Math.min(innerHeight, Math.max(startY, y));
      currentRegion = {
        left,
        top,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
      };
      selection.style.display = 'block';
      selection.style.left = `${left}px`;
      selection.style.top = `${top}px`;
      selection.style.width = `${currentRegion.width}px`;
      selection.style.height = `${currentRegion.height}px`;
    };

    layer.addEventListener(
      'mousedown',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        startX = event.clientX;
        startY = event.clientY;
        render(event.clientX, event.clientY);
      },
      true,
    );
    layer.addEventListener(
      'mousemove',
      (event) => {
        if (startX === undefined) return;
        event.preventDefault();
        render(event.clientX, event.clientY);
      },
      true,
    );
    layer.addEventListener(
      'mouseup',
      (event) => {
        if (startX === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        render(event.clientX, event.clientY);
        const result = currentRegion;
        cleanup();
        finish(result && result.width >= 8 && result.height >= 8 ? result : null);
      },
      true,
    );

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cleanup();
      finish(null);
    };
    pageWindow.__pagetroveCancelCropping = () => {
      cleanup();
      finish(null);
    };
    document.addEventListener('keydown', onKey, true);
  });
}
