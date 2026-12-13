import { browser } from 'wxt/browser';
import {
  enqueueQuoteIntent,
  isTakeIntentMessage,
  takeNextQuoteIntent,
} from '@/services/chat-intent-store';
import { registerSettingsPatchWriter } from '@/services/settings-store';
import { isShortcutMessage } from '@/services/shortcuts';
import { SHORTCUT_VIEW_MAP, type ShortcutAction } from '@/types/shortcuts';
import { enqueueShortcutIntent } from '@/services/shortcut-intent-store';
import { runLinkSave, runQuickSave } from '@/services/quick-save';
import {
  registerActionThemeIconSync,
  syncActionThemeIconFromStorage,
} from '@/services/theme-icon';

const MENU_ID = 'pagetrove-ask-selection';
const SAVE_PAGE_MENU_ID = 'pagetrove-save-page';
const SAVE_LINK_MENU_ID = 'pagetrove-save-link';

function openPanelForTab(tabId: number): void {
  browser.sidePanel.open({ tabId }).catch((error: unknown) => {
    console.error('打开侧边栏失败：', error);
  });
}

/** 需要侧边栏承载的动作;open-panel 本身只开面板,无后续意图。 */
function shortcutNeedsPanel(action: ShortcutAction): boolean {
  return (
    action === 'open-panel' ||
    action === 'new-chat' ||
    SHORTCUT_VIEW_MAP[action] !== undefined
  );
}

function handleShortcutAction(action: ShortcutAction, tabId?: number): void {
  if (action === 'quick-save') {
    void runQuickSave(tabId);
    return;
  }
  if (action === 'open-settings') {
    void browser.runtime.openOptionsPage();
    return;
  }
  if (action === 'new-chat') {
    void enqueueShortcutIntent({ view: 'chat', newChat: true });
    return;
  }
  const view = SHORTCUT_VIEW_MAP[action];
  if (view) void enqueueShortcutIntent({ view });
}

export default defineBackground(() => {
  registerSettingsPatchWriter();
  registerActionThemeIconSync();
  browser.runtime.onMessage.addListener((message: unknown, sender) => {
    if (isTakeIntentMessage(message)) return takeNextQuoteIntent();
    if (isShortcutMessage(message)) {
      const tabId = sender.tab?.id;
      // 同步调用 sidePanel.open:内容脚本按键的用户手势随消息传递,
      // 任何 await 都会让手势失效,因此开面板必须先于异步动作。
      if (shortcutNeedsPanel(message.action) && typeof tabId === 'number') {
        openPanelForTab(tabId);
      }
      handleShortcutAction(message.action, tabId);
      return;
    }
  });

  // 点击扩展图标时打开侧边栏
  browser.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error: unknown) => {
      console.error('设置侧边栏失败：', error);
    });

  // 注册右键菜单：选中文字提问、收藏此页、收藏链接
  browser.runtime.onInstalled.addListener(() => {
    void syncActionThemeIconFromStorage();
    browser.contextMenus.removeAll(() => {
      browser.contextMenus.create({
        id: MENU_ID,
        title: '向拾页提问："%s"',
        contexts: ['selection'],
      });
      browser.contextMenus.create({
        id: SAVE_PAGE_MENU_ID,
        title: '收藏此页',
        contexts: ['page'],
      });
      browser.contextMenus.create({
        id: SAVE_LINK_MENU_ID,
        title: '收藏链接',
        contexts: ['link'],
      });
    });
  });

  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === SAVE_PAGE_MENU_ID) {
      void runQuickSave(tab?.id);
      return;
    }
    if (info.menuItemId === SAVE_LINK_MENU_ID) {
      if (info.linkUrl) void runLinkSave(info.linkUrl, tab?.id);
      return;
    }
    if (info.menuItemId !== MENU_ID) return;
    const selection = info.selectionText?.trim();
    if (!selection || !tab?.id) return;

    // 同步并发发起：sidePanel.open 依赖用户手势，不能等待其他 Promise。
    void enqueueQuoteIntent({
      tabId: tab.id,
      title: tab.title ?? '',
      url: info.pageUrl ?? tab.url ?? '',
      text: selection,
    }).catch((error: unknown) => {
      console.error('保存引用意图失败：', error);
    });
    openPanelForTab(tab.id);
  });
});
