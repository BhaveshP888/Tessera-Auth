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

describe('Sync pull source-of-truth and SQLite push atomicity', () => {
  const prevCacheFlag = process.env['ENABLE_SYNC_SEQ_CACHE'];

  afterEach(() => {
    if (prevCacheFlag === undefined) {
      delete process.env['ENABLE_SYNC_SEQ_CACHE'];
    } else {
      process.env['ENABLE_SYNC_SEQ_CACHE'] = prevCacheFlag;
    }
  });

  it('ignores stale Redis sync:seq cache entirely on /api/sync/pull and returns X-Sync-Latest-Seq', async () => {
    process.env['ENABLE_SYNC_SEQ_CACHE'] = 'true';
    const db = new TesseraDatabase(':memory:');
    const userId = '44444444-4444-4444-8444-444444444444';
    await db.createUser({
      id: userId,
      email: 'source@example.com',
      authKeyHash: 'a'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    const cache = new MemoryCacheStore();
    await cache.advanceSyncLatestSeq(userId, 1, 60);
    await db.appendUserDeltas(userId, [
      makeDelta('d-1', 'dev-a', 'b-1'),
      makeDelta('d-2', 'dev-b', 'b-2'),
    ]);

    const app = await buildServer({ db, cache });
    const token = signAccessToken(userId, 'source@example.com', 'dev-a');

    // Even with stale cache=1 and no bypassCache flag, pull reads DB directly.
    const pullRes = await app.inject({
      method: 'POST',
      url: '/api/sync/pull',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-a', sinceCursor: 1, limit: 100 },
    });
    expect(pullRes.statusCode).toBe(200);
    expect(pullRes.headers['x-sync-latest-seq']).toBe('2');
    const body = JSON.parse(pullRes.body) as { deltas: SyncDelta[]; nextCursor: number };
    expect(body.deltas.map((d) => d.id)).toEqual(['d-2']);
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

  it('serializes concurrent appendUserDeltas writes atomically in SQLite', async () => {
    const db = new TesseraDatabase(':memory:');
    const userId = '77777777-7777-4777-8777-777777777777';
    await db.createUser({
      id: userId,
      email: 'concurrent@example.com',
      authKeyHash: 'd'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    const results = await Promise.all([
      db.appendUserDeltas(userId, [makeDelta('d-p1', 'dev-a', 'b-1')]),
      db.appendUserDeltas(userId, [makeDelta('d-p2', 'dev-b', 'b-2')]),
      db.appendUserDeltas(userId, [makeDelta('d-p3', 'dev-c', 'b-3')]),
    ]);

    const totalAccepted = results.reduce((sum, r) => sum + r.accepted, 0);
    expect(totalAccepted).toBe(3);

    const pull = await db.getUserDeltasSince(userId, 0, 100);
    expect(pull.latestSeq).toBe(3);
    expect(pull.deltas.map((d) => d.id).sort()).toEqual(['d-p1', 'd-p2', 'd-p3']);
  });
});
