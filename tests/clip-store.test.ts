import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing';
import {
  closePageTroveDatabase,
  openPageTroveDatabase,
  DB_NAME,
  DB_VERSION,
} from '@/services/database';
import {
  collectFacets,
  createClip,
  getClip,
  queryClips,
  setClipPinned,
  setClipRead,
  updateClip,
} from '@/services/clip-store';
import type { WebClip } from '@/types/clip';

function makeClip(overrides: Partial<WebClip> = {}): WebClip {
  const now = new Date().toISOString();
  return {
    id: 'clip-1',
    url: 'https://example.com/first',
    normalizedUrl: 'https://example.com/first',
    domain: 'example.com',
    title: '第一版',
    tags: [],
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

afterEach(async () => closePageTroveDatabase());

describe('createClip', () => {
  it('重复 ID 不会覆盖既有收藏，详情与索引保持一致', async () => {
    const original = makeClip();
    await createClip(original);
    await expect(
      createClip(
        makeClip({
          title: '不应覆盖',
          url: 'https://example.com/other',
          normalizedUrl: 'https://example.com/other',
        }),
      ),
    ).rejects.toMatchObject({ code: 'DUPLICATE_CLIP' });

    expect(await getClip(original.id)).toEqual(original);
    const db = await openPageTroveDatabase();
    expect(await db.get('clipEntries', original.id)).toMatchObject({
      title: '第一版',
      normalizedUrl: 'https://example.com/first',
    });
  });

  it('预先取消的新建和更新都不会写入', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('页面已切换', 'AbortError'));
    await expect(createClip(makeClip(), controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(await getClip('clip-1')).toBeUndefined();

    const original = makeClip({ id: 'clip-2' });
    await createClip(original);
    await expect(
      updateClip('clip-2', { title: '不应写入' }, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(await getClip('clip-2')).toEqual(original);
  });
});

describe('setClipRead / setClipPinned', () => {
  it('标记已读双 store 同步，且不改动 updatedAt', async () => {
    const clip = makeClip();
    await createClip(clip);
    await setClipRead(clip.id, true);

    const stored = await getClip(clip.id);
    expect(stored?.readAt).toBeTruthy();
    expect(stored?.updatedAt).toBe(clip.updatedAt);
    const db = await openPageTroveDatabase();
    expect((await db.get('clipEntries', clip.id))?.readAt).toBe(stored?.readAt);
  });

  it('置顶写入 pinnedAt，取消置顶清除字段', async () => {
    const clip = makeClip();
    await createClip(clip);
    await setClipPinned(clip.id, true);
    expect((await getClip(clip.id))?.pinnedAt).toBeTruthy();

    await setClipPinned(clip.id, false);
    const stored = await getClip(clip.id);
    expect(stored?.pinnedAt).toBeUndefined();
    const db = await openPageTroveDatabase();
    expect((await db.get('clipEntries', clip.id))?.pinnedAt).toBeUndefined();
  });

  it('标为未读清除 readAt', async () => {
    const clip = makeClip({ readAt: '2026-11-01T00:00:00.000Z' });
    await createClip(clip);
    await setClipRead(clip.id, false);
    expect((await getClip(clip.id))?.readAt).toBeUndefined();
  });

  it('不存在的收藏抛 SAVE_FAILED', async () => {
    await expect(setClipRead('missing', true)).rejects.toMatchObject({
      code: 'SAVE_FAILED',
    });
    await expect(setClipPinned('missing', true)).rejects.toMatchObject({
      code: 'SAVE_FAILED',
    });
  });
});

/** 三条收藏:已读旧文、未读新文、已读且置顶 */
async function seedLibrary(): Promise<void> {
  await createClip(
    makeClip({
      id: 'old-read',
      url: 'https://example.com/1',
      normalizedUrl: 'https://example.com/1',
      createdAt: '2026-11-01T00:00:00.000Z',
      readAt: '2026-11-01T00:00:00.000Z',
    }),
  );
  await createClip(
    makeClip({
      id: 'new-unread',
      url: 'https://example.com/2',
      normalizedUrl: 'https://example.com/2',
      createdAt: '2026-11-03T00:00:00.000Z',
    }),
  );
  await createClip(
    makeClip({
      id: 'pinned-read',
      url: 'https://example.com/3',
      normalizedUrl: 'https://example.com/3',
      createdAt: '2026-11-02T00:00:00.000Z',
      readAt: '2026-11-02T00:00:00.000Z',
      pinnedAt: '2026-11-05T00:00:00.000Z',
    }),
  );
}

describe('queryClips 状态筛选与置顶排序', () => {
  it('默认降序:置顶始终最前，组内按收藏时间', async () => {
    await seedLibrary();
    const entries = await queryClips();
    expect(entries.map((e) => e.id)).toEqual(['pinned-read', 'new-unread', 'old-read']);
  });

  it('升序同样置顶优先', async () => {
    await seedLibrary();
    const entries = await queryClips({ sort: 'createdAt_asc' });
    expect(entries.map((e) => e.id)).toEqual(['pinned-read', 'old-read', 'new-unread']);
  });

  it('unread 只返回未读，pinned 只返回置顶', async () => {
    await seedLibrary();
    expect((await queryClips({ status: 'unread' })).map((e) => e.id)).toEqual([
      'new-unread',
    ]);
    expect((await queryClips({ status: 'pinned' })).map((e) => e.id)).toEqual([
      'pinned-read',
    ]);
  });
});

describe('collectFacets 状态计数', () => {
  it('全部 / 未读 / 置顶数量正确', async () => {
    await seedLibrary();
    const facets = await collectFacets();
    expect(facets.counts).toEqual({ all: 3, unread: 1, pinned: 1 });
  });
});

/** 手工建一个 v1 库并写入旧收藏(无 readAt)，用于升级迁移测试 */
async function seedV1Database(clips: WebClip[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('meta', { keyPath: 'key' });
      db.createObjectStore('clips', { keyPath: 'id' });
      const entries = db.createObjectStore('clipEntries', { keyPath: 'id' });
      entries.createIndex('normalizedUrl', 'normalizedUrl', { unique: true });
      entries.createIndex('createdAt', 'createdAt');
      db.createObjectStore('chats', { keyPath: 'id' });
      const chatEntries = db.createObjectStore('chatEntries', { keyPath: 'id' });
      chatEntries.createIndex('updatedAt', 'updatedAt');
    };
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(['clips', 'clipEntries'], 'readwrite');
      for (const clip of clips) {
        tx.objectStore('clips').put(clip);
        tx.objectStore('clipEntries').put({
          id: clip.id,
          title: clip.title,
          url: clip.url,
          normalizedUrl: clip.normalizedUrl,
          domain: clip.domain,
          tags: clip.tags,
          createdAt: clip.createdAt,
        });
      }
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  });
}

describe('v1 → v2 迁移', () => {
  it('旧收藏回填 readAt 为 createdAt，已有 readAt 不覆盖', async () => {
    const createdAt = '2026-10-01T00:00:00.000Z';
    const existingReadAt = '2026-10-05T00:00:00.000Z';
    await seedV1Database([
      makeClip({ id: 'legacy', createdAt, updatedAt: createdAt }),
      makeClip({
        id: 'already-read',
        url: 'https://example.com/other',
        normalizedUrl: 'https://example.com/other',
        createdAt,
        updatedAt: createdAt,
        readAt: existingReadAt,
      }),
    ]);

    const db = await openPageTroveDatabase();
    expect(db.version).toBe(DB_VERSION);
    expect((await db.get('clips', 'legacy'))?.readAt).toBe(createdAt);
    expect((await db.get('clipEntries', 'legacy'))?.readAt).toBe(createdAt);
    expect((await db.get('clips', 'already-read'))?.readAt).toBe(existingReadAt);
  });
});
