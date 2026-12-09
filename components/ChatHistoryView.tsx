import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Input, Popconfirm, Space, Tooltip, Typography } from 'antd';
import {
  ClearOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  LinkOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import { browser } from 'wxt/browser';
import type { ChatIndexEntry, ChatSession } from '@/types/chat';
import {
  getChat,
  getChatIndex,
  pageChatUrl,
  rememberPageChat,
  removeChat,
  renameChat,
} from '@/services/chat-store';
import { getClip } from '@/services/clip-store';
import { downloadChatMarkdown } from '@/services/chat-export';
import { onDataChanged } from '@/services/data-events';
import { EmptyState } from '@/components/EmptyState';
import { CHAT_CUSTOM_TITLE_MAX_LENGTH } from '@/utils/chat-title';
import { toErrorMessage } from '@/utils/errors';

interface Props {
  /** 视图是否可见；变为可见时刷新列表 */
  active: boolean;
  /** 点击某条历史对话时打开该会话 */
  onOpen: (session: ChatSession) => void;
  /** 空状态下发起新对话 */
  onNew: () => void;
}

export function ChatHistoryView({ active, onOpen, onNew }: Props) {
  const [sessions, setSessions] = useState<ChatIndexEntry[]>([]);
  const [keyword, setKeyword] = useState('');
  const [error, setError] = useState<string>();
  const [editingId, setEditingId] = useState<string>();
  const [editTitle, setEditTitle] = useState('');
  const [exportingId, setExportingId] = useState<string>();
  /** 防止 Enter 提交后输入框卸载触发的 blur 再次提交。 */
  const committingRef = useRef(false);
  /** Esc 取消后输入框卸载可能触发 blur，用该标记跳过提交。 */
  const cancelledRef = useRef(false);
  const opening = useRef(0);

  const refresh = useCallback(() => getChatIndex().then(setSessions), []);

  useEffect(() => {
    if (active) void refresh();
    return () => {
      opening.current += 1;
    };
  }, [active, refresh]);

  const openHistory = async (id: string) => {
    const request = ++opening.current;
    try {
      const session = await getChat(id);
      if (opening.current !== request) return;
      if (!session) {
        setError('对话不存在或已删除');
        await refresh();
        return;
      }
      const url = pageChatUrl(session);
      if (url) await rememberPageChat(url, id);
      if (opening.current === request) onOpen(session);
    } catch (caught) {
      if (opening.current === request) setError(toErrorMessage(caught));
    }
  };

  // 聊天数据变化时，视图可见则刷新列表
  useEffect(() => {
    return onDataChanged('chats', () => {
      if (active) void refresh();
    });
  }, [active, refresh]);

  const handleDelete = async (id: string) => {
    setError(undefined);
    try {
      await removeChat(id);
      await refresh();
    } catch (caught) {
      setError(toErrorMessage(caught));
    }
  };

  const startEdit = (session: ChatIndexEntry) => {
    cancelledRef.current = false;
    setEditingId(session.id);
    setEditTitle(session.title);
  };

  const commitEdit = async (id: string) => {
    if (cancelledRef.current) {
      cancelledRef.current = false;
      return;
    }
    if (committingRef.current) return;
    committingRef.current = true;
    setError(undefined);
    setEditingId(undefined);
    try {
      await renameChat(id, editTitle);
      await refresh();
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      committingRef.current = false;
    }
  };

  const cancelEdit = () => {
    cancelledRef.current = true;
    setEditingId(undefined);
  };

  const handleExport = async (id: string) => {
    setError(undefined);
    setExportingId(id);
    try {
      const session = await getChat(id);
      if (!session) {
        setError('对话不存在或已删除');
        await refresh();
        return;
      }
      // 来源优先级：网页对话 → 关联收藏 → 唯一探究来源；读取失败不影响导出正文。
      let sourceUrl = session.page?.url;
      if (!sourceUrl && session.clipId) {
        try {
          sourceUrl = (await getClip(session.clipId))?.url;
        } catch {
          // 收藏已删除或读取失败时，仍导出对话本身。
        }
      }
      if (!sourceUrl && session.scope?.sources.length === 1) {
        sourceUrl = session.scope.sources[0].url;
      }
      downloadChatMarkdown(session, { sourceUrl });
    } catch (caught) {
      setError(toErrorMessage(caught));
    } finally {
      setExportingId(undefined);
    }
  };

  const kw = keyword.trim().toLowerCase();
  const filtered = kw
    ? sessions.filter((s) => s.title.toLowerCase().includes(kw))
    : sessions;

  return (
    <Space direction="vertical" size={10} style={{ display: 'flex' }}>
      <Input.Search
        placeholder="搜索对话标题…"
        allowClear
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
      />

      {error && (
        <Alert
          type="error"
          showIcon
          title={error}
          closable={{ onClose: () => setError(undefined) }}
        />
      )}

      {filtered.length === 0 ? (
        <EmptyState
          art={kw ? 'search' : 'history'}
          title={kw ? '没有匹配的对话' : '还没有对话记录'}
          description={kw ? '换个关键词试试，或清除搜索' : '围绕网页发起第一场对话吧'}
          action={
            kw
              ? {
                  label: '清除搜索',
                  icon: <ClearOutlined />,
                  onClick: () => setKeyword(''),
                }
              : { label: '发起新对话', icon: <PlusOutlined />, onClick: onNew }
          }
        />
      ) : (
        filtered.map((s) => (
          <Card
            key={s.id}
            size="small"
            hoverable
            styles={{ body: { padding: '8px 12px' } }}
            onClick={() => {
              if (editingId !== s.id) void openHistory(s.id);
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                {editingId === s.id ? (
                  <div onClick={(e) => e.stopPropagation()}>
                    <Input
                      size="small"
                      autoFocus
                      maxLength={CHAT_CUSTOM_TITLE_MAX_LENGTH}
                      value={editTitle}
                      placeholder="留空恢复自动标题"
                      onChange={(e) => setEditTitle(e.target.value)}
                      onPressEnter={() => void commitEdit(s.id)}
                      onBlur={() => void commitEdit(s.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          cancelEdit();
                        }
                      }}
                    />
                  </div>
                ) : (
                  <Typography.Text
                    strong
                    title={s.title}
                    ellipsis={{ tooltip: s.title }}
                    style={{ display: 'block' }}
                  >
                    {s.title}
                  </Typography.Text>
                )}
                <div>
                  <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                    {s.clipId ? '收藏对话' : '网页对话'} · {s.messageCount} 条 ·{' '}
                    {s.updatedAt.slice(0, 10)}
                  </Typography.Text>
                </div>
              </div>
              {editingId !== s.id && (
                <Tooltip title="重命名">
                  <Button
                    size="small"
                    type="text"
                    aria-label="重命名对话"
                    icon={<EditOutlined />}
                    onClick={(e) => {
                      e.stopPropagation();
                      startEdit(s);
                    }}
                  />
                </Tooltip>
              )}
              {s.url && (
                <Tooltip title="打开原网页">
                  <Button
                    size="small"
                    type="text"
                    icon={<LinkOutlined />}
                    onClick={(e) => {
                      e.stopPropagation();
                      void browser.tabs.create({ url: s.url });
                    }}
                  />
                </Tooltip>
              )}
              <Tooltip title="导出已保存的对话为 Markdown">
                <Button
                  size="small"
                  type="text"
                  aria-label="导出对话"
                  icon={<DownloadOutlined />}
                  loading={exportingId === s.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleExport(s.id);
                  }}
                />
              </Tooltip>
              <Popconfirm
                title="删除这个对话？"
                okText="删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={(e) => {
                  e?.stopPropagation();
                  void handleDelete(s.id);
                }}
                onCancel={(e) => e?.stopPropagation()}
                onPopupClick={(e) => e.stopPropagation()}
              >
                <Button
                  size="small"
                  type="text"
                  danger
                  icon={<DeleteOutlined />}
                  onClick={(e) => e.stopPropagation()}
                />
              </Popconfirm>
            </div>
          </Card>
        ))
      )}
    </Space>
  );
}
