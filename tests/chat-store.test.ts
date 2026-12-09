import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import {
  closePageTroveDatabase,
  DB_NAME,
  openPageTroveDatabase,
} from '@/services/database';
import {
  countChatMessagesByLocalDay,
  getChat,
  getChatIndex,
  getLastPageChat,
  recordChatToolExecution,
  rememberPageChat,
  removeChat,
  renameChat,
  saveChat,
  TOOL_EXECUTION_CLAIM_LEASE_MS,
} from '@/services/chat-store';
import type { ChatSession } from '@/types/chat';
import { CHAT_CUSTOM_TITLE_MAX_LENGTH } from '@/utils/chat-title';
import { AppError } from '@/utils/errors';

function makeChat(overrides: Partial<ChatSession> = {}): ChatSession {
  const now = new Date().toISOString();
  return {
    id: 'chat-1',
    revision: 'revision-a',
    title: '测试会话',
    messages: [{ role: 'user', content: '第一版', createdAt: now }],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

beforeEach(async () => {
  fakeBrowser.reset();
  await closePageTroveDatabase();
  globalThis.indexedDB = new IDBFactory();
});

afterEach(async () => {
  await closePageTroveDatabase();
});

describe('按网页恢复对话', () => {
  const page = { title: '文章', url: 'https://example.com/?doc=1#/a', content: '正文' };
  const older = makeChat({ id: 'older', page, updatedAt: '2026-01-01T00:00:00Z' });
  const newer = makeChat({ id: 'newer', page, updatedAt: '2026-02-01T00:00:00Z' });

  it('优先恢复用户选中的旧会话，其他会话的后台写入不改变选择', async () => {
    await saveChat(older, null);
    await saveChat(newer, null);
    expect(await getLastPageChat(page.url)).toEqual(newer);

    await rememberPageChat(page.url, older.id);
    await saveChat({ ...newer, updatedAt: '2026-03-01T00:00:00Z' });
    await closePageTroveDatabase();
    expect(await getLastPageChat(page.url)).toEqual(older);

    await removeChat(older.id);
    expect((await getLastPageChat(page.url))?.id).toBe(newer.id);
    await removeChat(newer.id);
    expect(await getLastPageChat(page.url)).toBeUndefined();
    expect(await (await openPageTroveDatabase()).count('pageChatSelections')).toBe(0);
  });

  it('区分查询和哈希路由，跨页或非普通会话的选择无效，浏览新页不写记录', async () => {
    const other = makeChat({
      id: 'other',
      page: { ...page, url: 'https://example.com/?doc=1#/b' },
    });
    await saveChat(older, null);
    await saveChat(other, null);
    await saveChat(
      makeChat({ id: 'research', scope: { mode: 'tabs', sources: [] } }),
      null,
    );
    await rememberPageChat(page.url, 'research');
    await rememberPageChat(page.url, other.id);
    expect(await getLastPageChat(page.url)).toEqual(older);
    expect(await getLastPageChat(other.page?.url ?? '')).toEqual(other);
    expect(await getLastPageChat('https://example.com/?doc=2#/a')).toBeUndefined();
    const db = await openPageTroveDatabase();
    expect(await db.count('chats')).toBe(3);
    expect(await db.count('pageChatSelections')).toBe(2);
  });

  it('v2 数据升级后直接按页面快照恢复最近的旧会话', async () => {
    const legacy = await openDB(DB_NAME, 2, {
      upgrade(database) {
        database.createObjectStore('meta', { keyPath: 'key' });
        database.createObjectStore('chats', { keyPath: 'id' });
        database
          .createObjectStore('chatEntries', { keyPath: 'id' })
          .createIndex('updatedAt', 'updatedAt');
      },
    });
    await legacy.put('chats', newer);
    await legacy.put('chats', older);
    legacy.close();

    expect(await getLastPageChat(page.url)).toEqual(newer);
    await rememberPageChat(page.url, older.id);
    expect(await getLastPageChat(page.url)).toEqual(older);
  });
});

describe('saveChat 乐观并发', () => {
  it('create 前置条件要求记录不存在', async () => {
    const original = makeChat();
    await saveChat(original, null);

    await expect(saveChat(makeChat({ revision: 'other' }), null)).rejects.toMatchObject({
      code: 'WRITE_CONFLICT',
    } satisfies Partial<AppError>);
    expect(await getChat(original.id)).toEqual(original);
  });

  it('revision 匹配时更新，迟到写入失败且不能覆盖新版本', async () => {
    const original = makeChat();
    await saveChat(original, null);

    const current = makeChat({
      revision: 'revision-b',
      title: '新版本',
      updatedAt: new Date(Date.now() + 1_000).toISOString(),
    });
    await saveChat(current, {
      updatedAt: original.updatedAt,
      revision: original.revision,
    });

    const stale = makeChat({
      revision: 'revision-stale',
      title: '迟到版本',
      updatedAt: new Date(Date.now() + 2_000).toISOString(),
    });
    await expect(
      saveChat(stale, {
        updatedAt: original.updatedAt,
        revision: original.revision,
      }),
    ).rejects.toMatchObject({ code: 'WRITE_CONFLICT' } satisfies Partial<AppError>);
    expect(await getChat(original.id)).toEqual(current);
  });

  it('已取消的写入不会进入事务', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('用户取消', 'AbortError'));

    await expect(saveChat(makeChat(), null, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    const db = await openPageTroveDatabase();
    expect(await db.count('chats')).toBe(0);
    expect(await db.count('chatEntries')).toBe(0);
  });

  it('原子记录工具 unknown 状态并用终态覆盖', async () => {
    const original = makeChat();
    await saveChat(original, null);

    const startedRecord = await recordChatToolExecution(
      original.id,
      {
        id: 'execution-1',
        serverName: '测试 MCP',
        toolName: 'create_item',
        status: 'unknown',
        phase: 'claimed',
        claimedAt: new Date().toISOString(),
        operationKey: `sha256-v1:${'a'.repeat(64)}`,
        turnId: 'turn-1',
        summary: '结果尚未确认',
      },
      { updatedAt: original.updatedAt, revision: original.revision },
    );
    const started = startedRecord.session;
    expect(startedRecord.kind).toBe('recorded');
    expect(started.toolExecutions).toEqual([
      expect.objectContaining({ id: 'execution-1', status: 'unknown' }),
    ]);
    expect(started.revision).not.toBe(original.revision);

    await expect(
      recordChatToolExecution(original.id, {
        ...startedRecord.execution,
        status: 'success',
        phase: undefined,
        operationKey: `sha256-v1:${'9'.repeat(64)}`,
      }),
    ).rejects.toMatchObject({ code: 'SAVE_FAILED' });

    const completedRecord = await recordChatToolExecution(original.id, {
      ...startedRecord.execution,
      status: 'success',
      phase: undefined,
      summary: '调用成功',
    });
    const completed = completedRecord.session;
    expect(completed.toolExecutions).toEqual([
      expect.objectContaining({ id: 'execution-1', status: 'success' }),
    ]);

    await expect(
      recordChatToolExecution(
        original.id,
        {
          id: 'execution-2',
          serverName: '测试 MCP',
          toolName: 'delete_item',
          status: 'unknown',
          phase: 'claimed',
          claimedAt: new Date().toISOString(),
          operationKey: `sha256-v1:${'b'.repeat(64)}`,
          turnId: 'turn-1',
        },
        { updatedAt: original.updatedAt, revision: original.revision },
      ),
    ).rejects.toMatchObject({ code: 'WRITE_CONFLICT' });
    expect(await getChat(original.id)).toEqual(completed);
  });

  it('相同操作指纹已成功或结果未知时不创建新执行', async () => {
    const original = makeChat();
    await saveChat(original, null);
    const operationKey = `sha256-v1:${'a'.repeat(64)}`;
    const first = await recordChatToolExecution(
      original.id,
      {
        id: 'execution-1',
        serverName: '测试 MCP',
        toolName: 'create_item',
        status: 'unknown',
        phase: 'claimed',
        claimedAt: new Date().toISOString(),
        operationKey,
        turnId: 'turn-1',
      },
      { updatedAt: original.updatedAt, revision: original.revision },
    );

    const blocked = await recordChatToolExecution(
      original.id,
      {
        id: 'execution-2',
        serverName: '测试 MCP',
        toolName: 'create_item',
        status: 'unknown',
        phase: 'claimed',
        claimedAt: new Date().toISOString(),
        operationKey,
        turnId: 'turn-1',
      },
      { updatedAt: original.updatedAt, revision: original.revision },
    );
    expect(blocked.kind).toBe('blocked-unknown');
    expect(blocked.execution.id).toBe('execution-1');
    expect(blocked.session.toolExecutions).toHaveLength(1);

    const success = await recordChatToolExecution(
      original.id,
      { ...first.execution, status: 'success', phase: undefined },
      {
        updatedAt: first.session.updatedAt,
        revision: first.session.revision,
      },
    );
    const reused = await recordChatToolExecution(
      original.id,
      {
        id: 'execution-3',
        serverName: '测试 MCP',
        toolName: 'create_item',
        status: 'unknown',
        phase: 'claimed',
        claimedAt: new Date().toISOString(),
        operationKey,
        turnId: 'turn-1',
      },
      {
        updatedAt: success.session.updatedAt,
        revision: success.session.revision,
      },
    );
    expect(reused.kind).toBe('already-success');
    expect(reused.execution.id).toBe('execution-1');
    expect(reused.session.toolExecutions).toHaveLength(1);
  });

  it('审计达上限时 fail closed，不丢弃旧记录', async () => {
    const original = makeChat({
      toolExecutions: Array.from({ length: 200 }, (_, index) => ({
        id: `execution-${index}`,
        serverName: '测试 MCP',
        toolName: 'create_item',
        status: 'success' as const,
        operationKey: `sha256-v1:${index.toString(16).padStart(64, '0')}`,
        turnId: 'turn-1',
      })),
    });
    await saveChat(original, null);

    await expect(
      recordChatToolExecution(
        original.id,
        {
          id: 'execution-overflow',
          serverName: '测试 MCP',
          toolName: 'create_item',
          status: 'unknown',
          phase: 'claimed',
          claimedAt: new Date().toISOString(),
          operationKey: `sha256-v1:${'f'.repeat(64)}`,
          turnId: 'turn-1',
        },
        { updatedAt: original.updatedAt, revision: original.revision },
      ),
    ).rejects.toMatchObject({
      code: 'SAVE_FAILED',
      message: expect.stringContaining('审计已达上限'),
    });
    expect((await getChat(original.id))?.toolExecutions).toHaveLength(200);
  });

  it('结果未知的工具执行存在时禁止删除会话', async () => {
    const original = makeChat({
      toolExecutions: [
        {
          id: 'execution-running',
          serverName: '测试 MCP',
          toolName: 'create_item',
          status: 'unknown',
          phase: 'claimed',
          claimedAt: new Date().toISOString(),
          operationKey: `sha256-v1:${'c'.repeat(64)}`,
          turnId: 'turn-1',
        },
      ],
    });
    await saveChat(original, null);

    await expect(removeChat(original.id)).rejects.toMatchObject({
      code: 'SAVE_FAILED',
      message: expect.stringContaining('正在执行'),
    });
    expect(await getChat(original.id)).toEqual(original);

    const settled = await recordChatToolExecution(original.id, {
      ...original.toolExecutions![0],
      status: 'success',
      phase: undefined,
    });
    await expect(removeChat(original.id)).resolves.toBeUndefined();
    expect(settled.session.toolExecutions?.[0].status).toBe('success');
    expect(await getChat(original.id)).toBeUndefined();
  });

  it('只阻止租约内 claimed，过期 claim 允许删除', async () => {
    const expired = makeChat({
      id: 'expired-claim-chat',
      toolExecutions: [
        {
          id: 'execution-expired',
          serverName: '测试 MCP',
          toolName: 'create_item',
          status: 'unknown',
          phase: 'claimed',
          claimedAt: new Date(
            Date.now() - TOOL_EXECUTION_CLAIM_LEASE_MS - 1,
          ).toISOString(),
          operationKey: `sha256-v1:${'e'.repeat(64)}`,
          turnId: 'turn-expired',
        },
      ],
    });
    await saveChat(expired, null);

    await expect(removeChat(expired.id)).resolves.toBeUndefined();
    expect(await getChat(expired.id)).toBeUndefined();
  });

  it('in-doubt terminal 按 execution entry 收敛，不受并发消息 CAS 影响', async () => {
    const original = makeChat({
      messages: [
        {
          id: 'turn-1',
          role: 'user',
          content: '执行工具',
          createdAt: '2026-08-12T00:00:00Z',
        },
      ],
    });
    await saveChat(original, null);
    const claim = await recordChatToolExecution(
      original.id,
      {
        id: 'execution-concurrent',
        serverName: '测试 MCP',
        toolName: 'create_item',
        status: 'unknown',
        phase: 'claimed',
        claimedAt: new Date().toISOString(),
        operationKey: `sha256-v1:${'1'.repeat(64)}`,
        turnId: 'turn-1',
      },
      { updatedAt: original.updatedAt, revision: original.revision },
    );
    const concurrent = {
      ...claim.session,
      revision: 'concurrent-revision',
      title: '并发更新',
      updatedAt: new Date(Date.now() + 1_000).toISOString(),
    };
    await saveChat(concurrent, {
      updatedAt: claim.session.updatedAt,
      revision: claim.session.revision,
    });

    const settled = await recordChatToolExecution(original.id, {
      ...claim.execution,
      status: 'unknown',
      phase: 'in-doubt',
    });
    expect(settled.session).toMatchObject({
      title: '并发更新',
      revision: 'concurrent-revision',
    });
    expect(settled.session.toolExecutions?.[0]).toMatchObject({
      status: 'unknown',
      phase: 'in-doubt',
      operationKey: claim.execution.operationKey,
    });
  });

  it('读到 claimed 的迟到消息写入不会覆盖已收敛 terminal', async () => {
    const original = makeChat();
    await saveChat(original, null);
    const claim = await recordChatToolExecution(
      original.id,
      {
        id: 'execution-reverse-race',
        serverName: '测试 MCP',
        toolName: 'create_item',
        status: 'unknown',
        phase: 'claimed',
        claimedAt: new Date().toISOString(),
        operationKey: `sha256-v1:${'2'.repeat(64)}`,
        turnId: 'turn-1',
      },
      { updatedAt: original.updatedAt, revision: original.revision },
    );
    const staleWithRunning = {
      ...claim.session,
      revision: 'late-message-revision',
      title: '迟到消息写入',
      updatedAt: new Date(Date.now() + 1_000).toISOString(),
    };
    await recordChatToolExecution(original.id, {
      ...claim.execution,
      status: 'success',
      phase: undefined,
    });
    await saveChat(staleWithRunning, {
      updatedAt: claim.session.updatedAt,
      revision: claim.session.revision,
    });

    const stored = await getChat(original.id);
    expect(stored?.title).toBe('迟到消息写入');
    expect(stored?.toolExecutions?.[0]).toMatchObject({
      status: 'success',
      phase: undefined,
    });
  });
});

describe('renameChat', () => {
  it('设置自定义标题并同步索引，不改变自动标题 / updatedAt / revision', async () => {
    const original = makeChat();
    await saveChat(original, null);

    await renameChat(original.id, '  自定义   标题  ');

    expect(await getChat(original.id)).toMatchObject({
      title: original.title,
      customTitle: '自定义 标题',
      updatedAt: original.updatedAt,
      revision: original.revision,
    });
    const index = await getChatIndex();
    expect(index.find((entry) => entry.id === original.id)?.title).toBe('自定义 标题');
  });

  it('归一化控制字符并按码点截断', async () => {
    const original = makeChat();
    await saveChat(original, null);

    const raw = [
      '  标题',
      String.fromCharCode(0),
      String.fromCharCode(10) + '第二行 ',
      '字'.repeat(120),
    ].join('');
    await renameChat(original.id, raw);

    const customTitle = (await getChat(original.id))?.customTitle ?? '';
    expect(customTitle.startsWith('标题 第二行 ')).toBe(true);
    expect(customTitle).not.toContain(String.fromCharCode(0));
    expect(customTitle).not.toContain(String.fromCharCode(10));
    expect(Array.from(customTitle)).toHaveLength(CHAT_CUSTOM_TITLE_MAX_LENGTH);
  });

  it('空标题清除自定义标题并回退自动标题', async () => {
    const original = makeChat();
    await saveChat(original, null);
    await renameChat(original.id, '自定义标题');

    await renameChat(original.id, '   ');

    expect((await getChat(original.id))?.customTitle).toBeUndefined();
    const index = await getChatIndex();
    expect(index.find((entry) => entry.id === original.id)?.title).toBe(original.title);
  });

  it('会话不存在时失败且不产生索引', async () => {
    await expect(renameChat('missing-chat', '标题')).rejects.toMatchObject({
      code: 'SAVE_FAILED',
      message: '对话不存在或已删除',
    } satisfies Partial<AppError>);
    const db = await openPageTroveDatabase();
    expect(await db.count('chatEntries')).toBe(0);
  });

  it('流式保存的旧快照不会覆盖已设置的自定义标题', async () => {
    const original = makeChat();
    await saveChat(original, null);
    await renameChat(original.id, '自定义标题');

    const stale = makeChat({
      id: original.id,
      revision: 'revision-stale',
      updatedAt: new Date(Date.now() + 1_000).toISOString(),
      messages: [
        ...original.messages,
        {
          id: 'assistant-1',
          role: 'assistant',
          content: '回答',
          createdAt: new Date().toISOString(),
        },
      ],
    });
    await saveChat(stale, {
      updatedAt: original.updatedAt,
      revision: original.revision,
    });

    const stored = await getChat(original.id);
    expect(stored?.customTitle).toBe('自定义标题');
    expect(stored?.messages).toHaveLength(2);
  });

  it('清除自定义标题后，迟到的旧快照不会把它复活', async () => {
    const original = makeChat();
    await saveChat(original, null);
    await renameChat(original.id, '旧自定义标题');
    await renameChat(original.id, '');

    const stale = makeChat({
      id: original.id,
      revision: 'revision-stale',
      customTitle: '旧自定义标题',
      updatedAt: new Date(Date.now() + 1_000).toISOString(),
      messages: [
        ...original.messages,
        {
          id: 'assistant-1',
          role: 'assistant',
          content: '回答',
          createdAt: new Date().toISOString(),
        },
      ],
    });
    await saveChat(stale, {
      updatedAt: original.updatedAt,
      revision: original.revision,
    });

    expect((await getChat(original.id))?.customTitle).toBeUndefined();
  });

  it('工具执行审计写入保留自定义标题', async () => {
    const original = makeChat();
    await saveChat(original, null);
    await renameChat(original.id, '自定义标题');

    const claim = await recordChatToolExecution(
      original.id,
      {
        id: 'execution-1',
        serverName: '测试 MCP',
        toolName: 'create_item',
        status: 'unknown',
        phase: 'claimed',
        claimedAt: new Date().toISOString(),
        operationKey: `sha256-v1:${'d'.repeat(64)}`,
        turnId: 'turn-1',
      },
      { updatedAt: original.updatedAt, revision: original.revision },
    );
    expect(claim.session.customTitle).toBe('自定义标题');

    const completed = await recordChatToolExecution(original.id, {
      ...claim.execution,
      status: 'success',
      phase: undefined,
    });
    expect(completed.session.customTitle).toBe('自定义标题');
  });
});

describe('countChatMessagesByLocalDay', () => {
  it('按本地自然日统计全部会话消息，跳过无效时间', async () => {
    const day1 = new Date(2026, 2, 3, 10, 0).toISOString();
    const day1Late = new Date(2026, 2, 3, 23, 30).toISOString();
    const day2 = new Date(2026, 2, 4, 0, 30).toISOString();

    await saveChat(
      makeChat({
        id: 'day-chat-a',
        messages: [
          { role: 'user', content: '1', createdAt: day1 },
          { role: 'assistant', content: '2', createdAt: day1Late },
          { role: 'user', content: 'bad', createdAt: 'not-a-date' },
        ],
      }),
      null,
    );
    await saveChat(
      makeChat({
        id: 'day-chat-b',
        messages: [{ role: 'user', content: '3', createdAt: day2 }],
      }),
      null,
    );

    const counts = await countChatMessagesByLocalDay();
    expect(counts.get('2026-03-03')).toBe(2);
    expect(counts.get('2026-03-04')).toBe(1);
    expect(counts.size).toBe(2);
  });

  it('空库返回空 Map', async () => {
    expect((await countChatMessagesByLocalDay()).size).toBe(0);
  });
});
