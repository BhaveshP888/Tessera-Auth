import { afterEach, describe, expect, it } from 'bun:test';
import type { SyncDelta } from '@tessera/schemas';
import { buildServer } from '../src/app.js';
import { signAccessToken } from '../src/auth/jwt.js';
import { MemoryCacheStore } from '../src/cache/redis.js';
import { TesseraDatabase } from '../src/db/sqlite.js';

function makeDelta(id: string, deviceId = 'dev-a', entityId = 'b-1'): SyncDelta {
  return {
    id,
    entityType: 'bookmark',
    entityId,
    deviceId,
    lamportTs: 1,
    vectorClock: { [deviceId]: 1 },
    ciphertext: 'U29tZUVuY3J5cHRlZEJsb2I=',
    nonce: 'bm9uY2UxMjM0NTY3ODkwMTI=',
    createdAt: new Date().toISOString(),
  };
}

describe('Sync seq cache resilience and X-Sync-Latest-Seq', () => {
  const prevCacheFlag = process.env['ENABLE_SYNC_SEQ_CACHE'];

  afterEach(() => {
    if (prevCacheFlag === undefined) {
      delete process.env['ENABLE_SYNC_SEQ_CACHE'];
    } else {
      process.env['ENABLE_SYNC_SEQ_CACHE'] = prevCacheFlag;
    }
  });

  it('bypasses stale Redis seq cache on bypassCache: true and exposes X-Sync-Latest-Seq', async () => {
    process.env['ENABLE_SYNC_SEQ_CACHE'] = 'true';
    const db = new TesseraDatabase(':memory:');
    const userId = '44444444-4444-4444-8444-444444444444';
    await db.createUser({
      id: userId,
      email: 'stale@example.com',
      authKeyHash: 'a'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    const cache = new MemoryCacheStore();
    const app = await buildServer({ db, cache });
    const token = signAccessToken(userId, 'stale@example.com', 'dev-a');

    // Commit seq=1 and seq=2 directly to DB while poisoning cache at seq=1.
    await db.appendUserDeltas(userId, [makeDelta('d-1', 'dev-a', 'b-1'), makeDelta('d-2', 'dev-b', 'b-2')]);
    await cache.advanceSyncLatestSeq(userId, 1, 60);

    // Without bypassCache, stale cache short-circuits at seq=1.
    const cachedPull = await app.inject({
      method: 'POST',
      url: '/api/sync/pull',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-a', sinceCursor: 1, limit: 100 },
    });
    expect(cachedPull.statusCode).toBe(200);
    expect(cachedPull.headers['x-sync-latest-seq']).toBe('1');
    expect(JSON.parse(cachedPull.body).deltas).toEqual([]);

    // With bypassCache: true, server hits DB and returns seq=2 + true latestSeq=2.
    const freshPull = await app.inject({
      method: 'POST',
      url: '/api/sync/pull',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-a', sinceCursor: 1, limit: 100, bypassCache: true },
    });
    expect(freshPull.statusCode).toBe(200);
    expect(freshPull.headers['x-sync-latest-seq']).toBe('2');
    const body = JSON.parse(freshPull.body) as { deltas: SyncDelta[]; nextCursor: number };
    expect(body.deltas.map((d) => d.id)).toEqual(['d-2']);
    expect(body.nextCursor).toBe(2);
  });

  it('marks user cache poisoned when advanceSyncLatestSeq fails after push', async () => {
    process.env['ENABLE_SYNC_SEQ_CACHE'] = 'true';
    const db = new TesseraDatabase(':memory:');
    const userId = '55555555-5555-4555-8555-555555555555';
    await db.createUser({
      id: userId,
      email: 'poison@example.com',
      authKeyHash: 'b'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    const cache = new MemoryCacheStore();
    await cache.advanceSyncLatestSeq(userId, 1, 60);
    await db.appendUserDeltas(userId, [makeDelta('d-init', 'dev-a', 'b-0')]);

    // Simulate Upstash timing out on advanceSyncLatestSeq (and leaving stale seq=1 behind).
    const origAdvance = cache.advanceSyncLatestSeq.bind(cache);
    let failNextAdvance = true;
    cache.advanceSyncLatestSeq = async (...args) => {
      if (failNextAdvance) {
        failNextAdvance = false;
        return null;
      }
      return origAdvance(...args);
    };

    const app = await buildServer({ db, cache });
    const token = signAccessToken(userId, 'poison@example.com', 'dev-b');

    const pushRes = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-b', clientCursor: 1, deltas: [makeDelta('d-new', 'dev-b', 'b-9')] },
    });
    expect(pushRes.statusCode).toBe(200);

    // Even WITHOUT bypassCache, the poisoned-cache guard reads DB and delivers d-new.
    const pullRes = await app.inject({
      method: 'POST',
      url: '/api/sync/pull',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-a', sinceCursor: 1, limit: 100 },
    });
    expect(pullRes.statusCode).toBe(200);
    expect(pullRes.headers['x-sync-latest-seq']).toBe('2');
    const body = JSON.parse(pullRes.body) as { deltas: SyncDelta[]; nextCursor: number };
    expect(body.deltas.map((d) => d.id)).toEqual(['d-new']);
    expect(body.nextCursor).toBe(2);
  });

  it('returns true X-Sync-Latest-Seq when client cursor is ahead of server', async () => {
    const db = new TesseraDatabase(':memory:');
    const userId = '66666666-6666-4666-8666-666666666666';
    await db.createUser({
      id: userId,
      email: 'ahead@example.com',
      authKeyHash: 'c'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    await db.appendUserDeltas(userId, [makeDelta('d-only', 'dev-a', 'b-1')]);

    const app = await buildServer({ db, cache: new MemoryCacheStore() });
    const token = signAccessToken(userId, 'ahead@example.com', 'dev-b');

    const pullRes = await app.inject({
      method: 'POST',
      url: '/api/sync/pull',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-b', sinceCursor: 99, limit: 100 },
    });
    expect(pullRes.statusCode).toBe(200);
    expect(pullRes.headers['x-sync-latest-seq']).toBe('1');
    expect(JSON.parse(pullRes.body)).toEqual({
      deltas: [],
      nextCursor: 99,
      hasMore: false,
    });
  });
});
