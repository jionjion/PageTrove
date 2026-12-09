import type { ChatIndexEntry, ChatSession, ChatToolCall } from '@/types/chat';
import type { ToolExecutionRecordResult } from '@/services/ai/provider';
import { mapDatabaseError, openPageTroveDatabase } from '@/services/database';
import { emitDataChanged } from '@/services/data-events';
import { toLocalDayKey } from '@/utils/date';
import { chatDisplayTitle, normalizeChatCustomTitle } from '@/utils/chat-title';
import { AppError } from '@/utils/errors';

/** 会话的轻量索引；标题使用展示标题（自定义标题优先）。 */
export function buildChatIndexEntry(session: ChatSession): ChatIndexEntry {
  return {
    id: session.id,
    title: chatDisplayTitle(session),
    clipId: session.clipId,
    url: session.page?.url,
    messageCount: session.messages.length,
    updatedAt: session.updatedAt,
  };
}

export interface ChatWriteVersion {
  updatedAt: string;
  revision?: string;
}

const MAX_TOOL_EXECUTIONS = 200;
export const TOOL_EXECUTION_CLAIM_LEASE_MS = 5 * 60_000;

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}

/** 只有租约窗口内的 claimed 才可能仍在执行远端副作用。 */
export function isActiveToolExecutionClaim(
  execution: ChatToolCall,
  now = Date.now(),
): boolean {
  if (
    execution.status !== 'unknown' ||
    execution.phase !== 'claimed' ||
    !isIsoTimestamp(execution.claimedAt)
  ) {
    return false;
  }
  const age = now - Date.parse(execution.claimedAt);
  return age >= -TOOL_EXECUTION_CLAIM_LEASE_MS && age < TOOL_EXECUTION_CLAIM_LEASE_MS;
}

function matchesExpected(
  existing: ChatSession | undefined,
  expected: string | ChatWriteVersion | null,
): boolean {
  return expected === null
    ? existing === undefined
    : typeof expected === 'string'
      ? existing?.updatedAt === expected
      : existing?.updatedAt === expected.updatedAt &&
        existing.revision === expected.revision;
}

export async function getChatIndex(): Promise<ChatIndexEntry[]> {
  const db = await openPageTroveDatabase();
  let entries: ChatIndexEntry[];
  try {
    entries = await db.getAll('chatEntries');
  } catch (error) {
    throw mapDatabaseError(error);
  }
  return [...entries].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * 按本地自然日统计全部会话的消息数，用于个人中心活动热力图。
 * 需要读取完整会话（消息时间不在轻量索引中）；调用方应做防抖与单飞。
 */
export async function countChatMessagesByLocalDay(): Promise<Map<string, number>> {
  const db = await openPageTroveDatabase();
  let sessions: ChatSession[];
  try {
    sessions = await db.getAll('chats');
  } catch (error) {
    throw mapDatabaseError(error);
  }

  const counts = new Map<string, number>();
  for (const session of sessions) {
    for (const message of session.messages ?? []) {
      const key = toLocalDayKey(message.createdAt);
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

export async function getChat(id: string): Promise<ChatSession | undefined> {
  const db = await openPageTroveDatabase();
  try {
    return await db.get('chats', id);
  } catch (error) {
    throw mapDatabaseError(error);
  }
}

/** 普通网页会话用于自动恢复的地址；收藏与探究独立于当前标签页。 */
export function pageChatUrl(chat: ChatSession | undefined): string | undefined {
  return chat && !chat.scope && !chat.clipId ? chat.page?.url : undefined;
}

/** 恢复该网页上次选中的普通对话，旧数据或已删除的选择回退到最近更新的一段。 */
export async function getLastPageChat(url: string): Promise<ChatSession | undefined> {
  if (!url) return undefined;
  const db = await openPageTroveDatabase();
  try {
    const tx = db.transaction(['pageChatSelections', 'chats']);
    const chats = tx.objectStore('chats');
    const selectedId = await tx.objectStore('pageChatSelections').get(url);
    if (typeof selectedId === 'string') {
      const selected = await chats.get(selectedId);
      if (pageChatUrl(selected) === url) return selected;
    }

    // IndexedDB 的数组键排在字符串之后，覆盖该 URL 下所有时间字符串。
    const range = IDBKeyRange.bound([url], [url, []]);
    let cursor = await chats.index('pageUpdatedAt').openCursor(range, 'prev');
    while (cursor) {
      if (pageChatUrl(cursor.value) === url) return cursor.value;
      cursor = await cursor.continue();
    }
    return undefined;
  } catch (error) {
    throw mapDatabaseError(error);
  }
}

/** 显式打开历史网页对话时记住选择，不改变历史排序或消息的并发令牌。 */
export async function rememberPageChat(url: string, sessionId: string): Promise<void> {
  if (!url) return;
  const db = await openPageTroveDatabase();
  try {
    const tx = db.transaction(['pageChatSelections', 'chats'], 'readwrite');
    const session = await tx.objectStore('chats').get(sessionId);
    if (pageChatUrl(session) === url) {
      await tx.objectStore('pageChatSelections').put(sessionId, url);
    }
    await tx.done;
  } catch (error) {
    throw mapDatabaseError(error);
  }
}

/** 新建或更新会话；详情与轻量索引在同一事务中写入。 */
export async function saveChat(
  session: ChatSession,
  expected?: string | ChatWriteVersion | null,
  signal?: AbortSignal,
): Promise<void> {
  const db = await openPageTroveDatabase();
  signal?.throwIfAborted();
  const tx = db.transaction(['chats', 'chatEntries', 'pageChatSelections'], 'readwrite');
  const onAbort = () => {
    try {
      tx.abort();
    } catch {
      // 事务已经提交或中止时无需再次处理。
    }
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const existing = await tx.objectStore('chats').get(session.id);
    if (expected !== undefined && !matchesExpected(existing, expected)) {
      tx.abort();
      await tx.done.catch(() => undefined);
      throw new AppError('WRITE_CONFLICT');
    }
    let sessionToStore = session;
    if (existing) {
      // 更新路径始终以库内标题字段为准：既不能让迟到的旧快照冲掉刚设置的自定义标题，
      // 也不能让旧快照把已清除的自定义标题复活。
      const next: ChatSession = { ...session };
      delete next.customTitle;
      if (existing.customTitle) next.customTitle = existing.customTitle;
      // 消息写入不得用读取时的 in-doubt journal 覆盖已收敛的 entry-CAS 终态。
      if (existing.toolExecutions) next.toolExecutions = existing.toolExecutions;
      sessionToStore = next;
    }
    signal?.throwIfAborted();
    await tx.objectStore('chats').put(sessionToStore);
    await tx.objectStore('chatEntries').put(buildChatIndexEntry(sessionToStore));
    // 新网页会话成为该页的当前选择；后台到达的消息仍写入原会话，不改用户选择。
    const url = pageChatUrl(sessionToStore);
    const previousUrl = pageChatUrl(existing);
    if (url !== previousUrl) {
      const selections = tx.objectStore('pageChatSelections');
      if (previousUrl && (await selections.get(previousUrl)) === session.id) {
        await selections.delete(previousUrl);
      }
      if (url) await selections.put(session.id, url);
    }
    await tx.done;
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('请求已取消', 'AbortError');
    }
    if (error instanceof AppError) throw error;
    throw mapDatabaseError(error);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
  emitDataChanged('chats');
}

/**
 * 以乐观并发令牌原子追加/更新 MCP 执行记录。
 * 同 id 的 unknown 会被最终状态覆盖；不会保存参数或远端结果。
 */
export async function recordChatToolExecution(
  sessionId: string,
  execution: ChatToolCall,
  expected?: ChatWriteVersion,
): Promise<ToolExecutionRecordResult & { session: ChatSession }> {
  const isClaim = execution.status === 'unknown' && execution.phase === 'claimed';
  const isInDoubt = execution.status === 'unknown' && execution.phase === 'in-doubt';
  if (
    (execution.status === 'unknown' && !isClaim && !isInDoubt) ||
    (execution.status !== 'unknown' && execution.phase !== undefined) ||
    !execution.operationKey ||
    !execution.turnId ||
    (execution.claimedAt !== undefined && !isIsoTimestamp(execution.claimedAt)) ||
    (isClaim && !isIsoTimestamp(execution.claimedAt))
  ) {
    throw new AppError('SAVE_FAILED', '工具执行审计标识不完整，工具未执行');
  }
  const db = await openPageTroveDatabase();
  const tx = db.transaction(['chats', 'chatEntries'], 'readwrite');
  try {
    const store = tx.objectStore('chats');
    const existing = await store.get(sessionId);
    if (!existing) {
      tx.abort();
      await tx.done.catch(() => undefined);
      throw new AppError('WRITE_CONFLICT');
    }

    const executions = [...(existing.toolExecutions ?? [])];
    const existingIndex = executions.findIndex((item) => item.id === execution.id);
    if (isClaim) {
      const prior = executions.find(
        (item) => item.operationKey === execution.operationKey,
      );
      if (prior?.status === 'success' || prior?.status === 'unknown') {
        await tx.done;
        return {
          kind: prior.status === 'success' ? 'already-success' : 'blocked-unknown',
          execution: prior,
          session: existing,
        };
      }
      if (!expected || !matchesExpected(existing, expected)) {
        tx.abort();
        await tx.done.catch(() => undefined);
        throw new AppError('WRITE_CONFLICT');
      }
    } else {
      const prior = existingIndex >= 0 ? executions[existingIndex] : undefined;
      if (
        !prior ||
        prior.status !== 'unknown' ||
        prior.phase !== 'claimed' ||
        !prior.operationKey ||
        !prior.turnId ||
        execution.operationKey !== prior.operationKey ||
        execution.turnId !== prior.turnId
      ) {
        tx.abort();
        await tx.done.catch(() => undefined);
        throw new AppError('SAVE_FAILED', '工具执行审计状态无效');
      }
      execution = {
        ...execution,
        operationKey: prior.operationKey,
        turnId: prior.turnId,
        claimedAt: prior.claimedAt,
      };
    }
    if (existingIndex < 0 && executions.length >= MAX_TOOL_EXECUTIONS) {
      tx.abort();
      await tx.done.catch(() => undefined);
      throw new AppError(
        'SAVE_FAILED',
        '当前会话的工具执行审计已达上限，请新建会话后继续',
      );
    }
    if (existingIndex >= 0) executions[existingIndex] = execution;
    else executions.push(execution);
    const updated: ChatSession = {
      ...existing,
      toolExecutions: executions,
      // claim 参与消息 CAS；terminal 只做 entry-CAS，不改变内容令牌。
      revision: isClaim ? crypto.randomUUID() : existing.revision,
      updatedAt: isClaim ? new Date().toISOString() : existing.updatedAt,
    };
    await store.put(updated);
    await tx.objectStore('chatEntries').put(buildChatIndexEntry(updated));
    await tx.done;
    emitDataChanged('chats');
    return { kind: 'recorded', execution, session: updated };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw mapDatabaseError(error);
  }
}

/**
 * 设置或清除自定义标题。空标题表示恢复自动标题。
 * 不修改 updatedAt / revision：重命名不应把旧对话顶到列表最前，
 * 也不应让正在流式生成的消息保存误判为并发冲突。
 */
export async function renameChat(id: string, rawTitle: string): Promise<void> {
  const customTitle = normalizeChatCustomTitle(rawTitle);
  const db = await openPageTroveDatabase();
  try {
    const tx = db.transaction(['chats', 'chatEntries'], 'readwrite');
    const store = tx.objectStore('chats');
    const existing = await store.get(id);
    if (!existing) {
      tx.abort();
      await tx.done.catch(() => undefined);
      throw new AppError('SAVE_FAILED', '对话不存在或已删除');
    }
    const updated: ChatSession = { ...existing };
    if (customTitle) updated.customTitle = customTitle;
    else delete updated.customTitle;
    await store.put(updated);
    await tx.objectStore('chatEntries').put(buildChatIndexEntry(updated));
    await tx.done;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw mapDatabaseError(error);
  }
  emitDataChanged('chats');
}

export async function removeChat(id: string): Promise<void> {
  const db = await openPageTroveDatabase();
  try {
    const tx = db.transaction(
      ['chats', 'chatEntries', 'pageChatSelections'],
      'readwrite',
    );
    const existing = await tx.objectStore('chats').get(id);
    if (existing?.toolExecutions?.some((item) => isActiveToolExecutionClaim(item))) {
      tx.abort();
      await tx.done.catch(() => undefined);
      throw new AppError(
        'SAVE_FAILED',
        '工具正在执行，请等待执行完成或五分钟租约到期后再删除会话',
      );
    }
    await tx.objectStore('chats').delete(id);
    await tx.objectStore('chatEntries').delete(id);
    const url = pageChatUrl(existing);
    const selections = tx.objectStore('pageChatSelections');
    if (url && (await selections.get(url)) === id) await selections.delete(url);
    await tx.done;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw mapDatabaseError(error);
  }
  emitDataChanged('chats');
}
