import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { Alert, Button } from 'antd';
import { ChatView } from '@/components/ChatView';
import { EmptyState } from '@/components/EmptyState';
import type { ChatCommand } from '@/hooks/useChatController';
import type { CurrentTabInfo } from '@/hooks/useCurrentTab';
import { getLastPageChat, pageChatUrl } from '@/services/chat-store';
import type { ChatSession } from '@/types/chat';
import { toErrorMessage } from '@/utils/errors';

// 普通网页用完整 URL 作为 React key；收藏和探究共用独立的会话位置。
const PINNED = 'pinned';
const RESTORE_STATUS_DELAY_MS = 350;

function destination(command: ChatCommand, tab: CurrentTabInfo): string {
  if (command.kind === 'new-scope') return PINNED;
  if (command.kind === 'open') return pageChatUrl(command.session) ?? PINNED;
  if (command.clipId) return PINNED;
  return command.quote?.url ?? (tab.unsupported ? '' : tab.url);
}

interface Selection {
  key: string;
  command: ChatCommand;
  tab: CurrentTabInfo;
}

interface WorkspaceProps {
  active: boolean;
  tab: CurrentTabInfo;
  command?: ChatCommand;
}

/** 将显式打开的对话与活动网页关联，仅保留有待发送内容或进行中工作的后台会话。 */
export function ChatWorkspace({ active, tab, command }: WorkspaceProps) {
  const [lastCommand, setLastCommand] = useState<ChatCommand>();
  const [selection, setSelection] = useState<Selection>();
  const [backgroundQuote, setBackgroundQuote] =
    useState<Extract<ChatCommand, { kind: 'new' }>>();
  const [retained, setRetained] = useState<string[]>([]);
  const [visibleKey, setVisibleKey] = useState<string>();

  // 面板由快捷键唤起时，指令有时早于首次标签查询返回。
  const waitingForTab = command?.kind === 'new' && !command.clipId && !tab.url;
  if (command && command !== lastCommand && !waitingForTab) {
    setLastCommand(command);
    const key = destination(command, tab);
    if (
      command.kind === 'new' &&
      command.quote &&
      key !== tab.url &&
      key !== selection?.key
    ) {
      // 用户在右键引用送达前已经切页：把选段交给原网页，保持眼前的对话。
      setBackgroundQuote(command);
    } else {
      setSelection({ key, command, tab });
    }
  } else if (selection && !selection.tab.url && tab.url) {
    setSelection({ ...selection, tab });
  } else if (
    selection &&
    selection.key !== PINNED &&
    (tab.url !== selection.tab.url || tab.tabId !== selection.tab.tabId)
  ) {
    // 从历史打开别页对话时先展示用户所选；下次实际导航即恢复跟随。
    setSelection(undefined);
  }

  const retain = useCallback((key: string, keep: boolean) => {
    if (key === PINNED) return;
    setRetained((keys) => {
      if (keys.includes(key) === keep) return keys;
      return keep ? [...keys, key] : keys.filter((item) => item !== key);
    });
  }, []);

  const current = selection?.key ?? (tab.unsupported ? '' : tab.url);
  if (visibleKey && (!active || !current)) setVisibleKey(undefined);
  const quotePage = backgroundQuote?.quote?.url;
  const delivered = useCallback(() => setBackgroundQuote(undefined), []);
  const keys = new Set(retained);
  if (quotePage) keys.add(quotePage);
  if (current && (active || selection)) keys.add(current);
  if (visibleKey && active && current) keys.add(visibleKey);
  return (
    <>
      {!current && active && !tab.pending && (
        <div className="app-body" role="status">
          <EmptyState
            art="blocked"
            title="打开网页，开始对话"
            description="切换到文章或文档页面，就可以围绕内容提问。"
            staticWelcome
          />
        </div>
      )}
      {[...keys].map((key) => (
        <ChatPane
          key={key}
          paneKey={key}
          tab={tab}
          active={active && current === key}
          visible={active && visibleKey === key}
          onPresent={setVisibleKey}
          command={
            quotePage === key
              ? backgroundQuote
              : selection?.key === key
                ? selection.command
                : undefined
          }
          retain={retain}
          onQuoteDelivered={quotePage === key ? delivered : undefined}
        />
      ))}
    </>
  );
}

type Restore =
  | { status: 'loading' }
  | { status: 'ready'; session?: ChatSession }
  | { status: 'error'; message: string };

function needsRestore(key: string, command?: ChatCommand): boolean {
  return key !== PINNED && (!command || (command.kind === 'new' && !!command.quote));
}

interface PaneProps extends WorkspaceProps {
  paneKey: string;
  visible: boolean;
  onPresent: (key: string) => void;
  retain: (key: string, keep: boolean) => void;
  onQuoteDelivered?: () => void;
}

/** 每个网页独立持有控制器。离开干净的会话时释放组件，回来再从本地恢复。 */
function ChatPane({
  paneKey,
  tab,
  active,
  visible,
  onPresent,
  command,
  retain,
  onQuoteDelivered,
}: PaneProps) {
  const [action, setAction] = useState({ command, nonce: command ? 1 : 0 });
  const [title, setTitle] = useState('');
  const [tabTitle, setTabTitle] = useState(tab.url === paneKey ? tab.title : '');
  if (tab.url === paneKey && tab.title && tab.title !== tabTitle) setTabTitle(tab.title);
  const [restore, setRestore] = useState<Restore>(() => ({
    status: needsRestore(paneKey, command) ? 'loading' : 'ready',
  }));
  if (command && command !== action.command) {
    setAction({ command, nonce: action.nonce + 1 });
    if (!needsRestore(paneKey, command) && restore.status !== 'ready') {
      setRestore({ status: 'ready' });
    }
  }
  const status = restore.status;
  useLayoutEffect(() => {
    if (!active) return;
    if (status !== 'loading') {
      onPresent(paneKey);
      return;
    }
    // 短查询期间保留原画面；只有确实需要等待时才切到目标页的读取提示。
    const timer = window.setTimeout(() => onPresent(paneKey), RESTORE_STATUS_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [active, onPresent, paneKey, status]);
  const quote = action.command?.kind === 'new' && action.command.quote;
  useLayoutEffect(() => {
    // 引用已从右键队列取出，在控制器完成历史恢复并接手之前也要随网页保留。
    if (quote && status !== 'ready') retain(paneKey, true);
    onQuoteDelivered?.();
  }, [onQuoteDelivered, paneKey, quote, retain, status]);
  useEffect(() => {
    if (status !== 'loading') return;
    let current = true;
    void getLastPageChat(paneKey).then(
      (session) => {
        if (current) setRestore({ status: 'ready', session });
      },
      (caught: unknown) => {
        if (current) setRestore({ status: 'error', message: toErrorMessage(caught) });
      },
    );
    return () => {
      current = false;
    };
  }, [paneKey, status]);

  const onKeepAliveChange = useCallback(
    (keep: boolean) => retain(paneKey, keep),
    [paneKey, retain],
  );
  const initialSession = restore.status === 'ready' ? restore.session : undefined;
  const samePage = tab.url === paneKey;
  const pageTitle = tabTitle || title || initialSession?.page?.title || paneKey;
  const heading = paneKey === PINNED ? title || '当前对话' : pageTitle;
  return (
    <div
      className="app-body"
      hidden={!visible}
      aria-hidden={!active || undefined}
      {...(!active && { inert: '' })}
    >
      {visible && (
        <div className="chat-context" title={heading}>
          <span className="chat-context-label">当前对话</span>
          <span className="chat-context-title">{heading}</span>
        </div>
      )}
      {visible && restore.status === 'loading' && (
        <span role="status">正在恢复对话…</span>
      )}
      {restore.status === 'error' && (
        <Alert
          type="error"
          showIcon
          title={restore.message}
          action={
            <Button size="small" onClick={() => setRestore({ status: 'loading' })}>
              重试
            </Button>
          }
        />
      )}
      {restore.status === 'ready' && (
        <ChatView
          active={active && visible}
          visible={visible}
          command={action.command}
          nonce={action.nonce}
          onTitleChange={setTitle}
          onKeepAliveChange={onKeepAliveChange}
          initialSession={initialSession}
          pageTarget={
            paneKey === PINNED
              ? undefined
              : {
                  tabId: samePage ? tab.tabId : undefined,
                  url: paneKey,
                  title: pageTitle,
                }
          }
        />
      )}
    </div>
  );
}
