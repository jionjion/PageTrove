import { useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { CurrentPageView } from '@/components/CurrentPageView';
import { ClipListView } from '@/components/ClipListView';
import { ChatWorkspace } from '@/components/ChatWorkspace';
import type { ChatCommand } from '@/hooks/useChatController';
import { ChatHistoryView } from '@/components/ChatHistoryView';
import { RadialNavMenu } from '@/components/RadialNavMenu';
import { ResearchSetupView } from '@/components/ResearchSetupView';
import {
  onQuoteIntentChanged,
  requestNextQuoteIntent,
} from '@/services/chat-intent-store';
import {
  onShortcutIntentChanged,
  takeShortcutIntent,
} from '@/services/shortcut-intent-store';
import { decodeSettings, getSettings } from '@/services/settings-store';
import { runQuickSave } from '@/services/quick-save';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_VIEW_MAP,
  type ShortcutAction,
  type ShortcutMap,
} from '@/types/shortcuts';
import { useAppShortcuts } from '@/hooks/useAppShortcuts';
import { useCurrentTab } from '@/hooks/useCurrentTab';

type View = 'chat' | 'research' | 'history' | 'current' | 'clips';

export default function App() {
  const [view, setView] = useState<View>('chat');
  const [chatCommand, setChatCommand] = useState<ChatCommand>();
  /** 已消费过的意图 id，防止重复下发 */
  const consumedIntentIds = useRef(new Set<string>());
  /** storage 变化可能密集到达；同一侧边栏只允许一个 drain 循环。 */
  const consumingIntents = useRef(false);
  const consumeAgain = useRef(false);

  const [shortcuts, setShortcuts] = useState<ShortcutMap>(DEFAULT_SHORTCUTS);
  const tab = useCurrentTab();
  const consumedShortcutIds = useRef(new Set<string>());
  const consumingShortcuts = useRef(false);
  const consumeShortcutAgain = useRef(false);

  const dispatchChat = (command: ChatCommand) => {
    setChatCommand(command);
    setView('chat');
  };

  /** 消费右键引用意图队列，逐条下发新会话。 */
  const consumeQuoteIntents = async () => {
    if (consumingIntents.current) {
      consumeAgain.current = true;
      return;
    }
    consumingIntents.current = true;
    try {
      do {
        consumeAgain.current = false;
        for (;;) {
          const intent = await requestNextQuoteIntent();
          if (!intent) break;
          if (consumedIntentIds.current.has(intent.id)) continue;
          consumedIntentIds.current.add(intent.id);
          dispatchChat({ kind: 'new', quote: intent });
        }
      } while (consumeAgain.current);
    } catch (error) {
      console.error('读取引用意图失败', error);
    } finally {
      consumingIntents.current = false;
    }
  };

  useEffect(() => {
    queueMicrotask(() => void consumeQuoteIntents());
    return onQuoteIntentChanged(() => void consumeQuoteIntents());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 消费网页快捷键发来的导航意图(面板未开时由 background 写入)。 */
  const consumeShortcutIntents = async () => {
    if (consumingShortcuts.current) {
      consumeShortcutAgain.current = true;
      return;
    }
    consumingShortcuts.current = true;
    try {
      do {
        consumeShortcutAgain.current = false;
        for (;;) {
          const intent = await takeShortcutIntent();
          if (!intent) break;
          if (consumedShortcutIds.current.has(intent.id)) continue;
          consumedShortcutIds.current.add(intent.id);
          if (intent.newChat) dispatchChat({ kind: 'new' });
          else setView(intent.view);
        }
      } while (consumeShortcutAgain.current);
    } catch (error) {
      console.error('读取快捷键意图失败', error);
    } finally {
      consumingShortcuts.current = false;
    }
  };

  useEffect(() => {
    queueMicrotask(() => void consumeShortcutIntents());
    return onShortcutIntentChanged(() => void consumeShortcutIntents());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 键位设置变化时即时同步(设置页改键无需重开面板)
  useEffect(() => {
    let cancelled = false;
    void getSettings()
      .then((settings) => {
        if (!cancelled) setShortcuts(settings.shortcuts);
      })
      .catch(() => {});
    const listener = (
      changes: Record<string, Browser.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName === 'local' && changes.settings) {
        setShortcuts(decodeSettings(changes.settings.newValue).shortcuts);
      }
    };
    browser.storage.onChanged.addListener(listener);
    return () => {
      cancelled = true;
      browser.storage.onChanged.removeListener(listener);
    };
  }, []);

  /** 焦点在侧边栏时的本地快捷键处理。 */
  const handleShortcutAction = (action: ShortcutAction) => {
    const targetView = SHORTCUT_VIEW_MAP[action];
    if (targetView) {
      setView(targetView);
      return;
    }
    if (action === 'new-chat') dispatchChat({ kind: 'new' });
    else if (action === 'open-settings') void browser.runtime.openOptionsPage();
    else if (action === 'quick-save') void runQuickSave(tab.tabId);
    // open-panel:面板已打开,无需动作
  };
  useAppShortcuts(shortcuts, handleShortcutAction);

  return (
    <div className="app">
      <RadialNavMenu
        activeView={view}
        shortcuts={shortcuts}
        onSelectView={setView}
        onNewChat={() => dispatchChat({ kind: 'new' })}
        onOpenSettings={() => void browser.runtime.openOptionsPage()}
      />

      {/* 各视图保持挂载以保留状态，仅切换显示 */}
      <ChatWorkspace active={view === 'chat'} tab={tab} command={chatCommand} />
      <div
        className="app-body"
        style={view === 'research' ? undefined : { display: 'none' }}
      >
        <ResearchSetupView
          active={view === 'research'}
          onStart={(scope) => dispatchChat({ kind: 'new-scope', scope })}
        />
      </div>
      <div
        className="app-body"
        style={view === 'history' ? undefined : { display: 'none' }}
      >
        <ChatHistoryView
          active={view === 'history'}
          onOpen={(session) =>
            dispatchChat({ kind: 'open', sessionId: session.id, session })
          }
          onNew={() => dispatchChat({ kind: 'new' })}
        />
      </div>
      <div
        className="app-body"
        style={view === 'current' ? undefined : { display: 'none' }}
      >
        <CurrentPageView />
      </div>
      <div
        className="app-body"
        style={view === 'clips' ? undefined : { display: 'none' }}
      >
        <ClipListView
          active={view === 'clips'}
          onChat={(clipId) => dispatchChat({ kind: 'new', clipId })}
          onResearch={(scope) => dispatchChat({ kind: 'new-scope', scope })}
          onCollect={() => setView('current')}
        />
      </div>
    </div>
  );
}
