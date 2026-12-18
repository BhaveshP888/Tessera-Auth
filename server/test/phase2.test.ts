import { afterEach, describe, expect, it } from 'bun:test';
import type { SyncDelta } from '@tessera/schemas';
import { argon2id, uint8ArrayToHex } from '@tessera/core';
import { buildServer } from '../src/app.js';
import { hashAuthKey, verifyAuthKey } from '../src/auth/hash.js';
import { signAccessToken } from '../src/auth/jwt.js';
import { MemoryCacheStore } from '../src/cache/redis.js';
import { TesseraDatabase } from '../src/db/sqlite.js';

function makeDelta(id: string, deviceId = 'dev-1', entityId = 'b-1'): SyncDelta {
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

describe('Phase 2 Server Scaling & Hardening', () => {
  const prevCacheFlag = process.env['ENABLE_SYNC_SEQ_CACHE'];

  afterEach(() => {
    if (prevCacheFlag === undefined) {
      delete process.env['ENABLE_SYNC_SEQ_CACHE'];
    } else {
      process.env['ENABLE_SYNC_SEQ_CACHE'] = prevCacheFlag;
    }
  });

  it('enforces per-user monotonic seq and idempotent delta_id deduplication', async () => {
    const db = new TesseraDatabase(':memory:');
    await db.createUser({
      id: '11111111-1111-4111-8111-111111111111',
      email: 'a@example.com',
      authKeyHash: 'a'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });
    await db.createUser({
      id: '22222222-2222-4222-8222-222222222222',
      email: 'b@example.com',
      authKeyHash: 'b'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    const app = await buildServer({ db, cache: new MemoryCacheStore() });
    const tokenA = signAccessToken('11111111-1111-4111-8111-111111111111', 'a@example.com', 'dev-a');
    const tokenB = signAccessToken('22222222-2222-4222-8222-222222222222', 'b@example.com', 'dev-b');

    const d1 = makeDelta('delta-1', 'dev-a', 'b-1');
    const d2 = makeDelta('delta-2', 'dev-a', 'b-2');

    // Push d1 + duplicate d1 in same batch
    const push1 = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { deviceId: 'dev-a', clientCursor: 0, deltas: [d1, d1] },
    });
    expect(push1.statusCode).toBe(200);
    expect(JSON.parse(push1.body)).toMatchObject({
      startSeq: 1,
      endSeq: 1,
      latestSeq: 1,
      accepted: 1,
      duplicates: 1,
    });

    // Retry exact same d1 -> 0 accepted, startSeq null
    const pushRetry = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { deviceId: 'dev-a', clientCursor: 0, deltas: [d1] },
    });
    expect(pushRetry.statusCode).toBe(200);
    expect(JSON.parse(pushRetry.body)).toMatchObject({
      startSeq: null,
      endSeq: null,
      latestSeq: 1,
      accepted: 0,
      duplicates: 1,
    });

    // User B's first delta starts at per-user seq = 1 (isolated from User A)
    const pushB = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { authorization: `Bearer ${tokenB}` },
      payload: { deviceId: 'dev-b', clientCursor: 0, deltas: [makeDelta('delta-1', 'dev-b', 'b-9')] },
    });
    expect(pushB.statusCode).toBe(200);
    expect(JSON.parse(pushB.body)).toMatchObject({
      startSeq: 1,
      endSeq: 1,
      latestSeq: 1,
      accepted: 1,
      duplicates: 0,
    });

    // User A pushes d2 -> seq = 2
    const push2 = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { deviceId: 'dev-a', clientCursor: 1, deltas: [d2] },
    });
    expect(JSON.parse(push2.body)).toMatchObject({
      startSeq: 2,
      endSeq: 2,
      latestSeq: 2,
      accepted: 1,
    });

    // Batch > 100 deltas is rejected with 400
    const tooMany = Array.from({ length: 101 }, (_, i) => makeDelta(`d-over-${i}`));
    const pushOver = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { deviceId: 'dev-a', clientCursor: 2, deltas: tooMany },
    });
    expect(pushOver.statusCode).toBe(400);
  });

  it('short-circuits /api/sync/pull via Redis latest_seq cache when ENABLE_SYNC_SEQ_CACHE=true', async () => {
    process.env['ENABLE_SYNC_SEQ_CACHE'] = 'true';
    const db = new TesseraDatabase(':memory:');
    const userId = '33333333-3333-4333-8333-333333333333';
    await db.createUser({
      id: userId,
      email: 'cache@example.com',
      authKeyHash: 'c'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    const cache = new MemoryCacheStore();
    let dbPullCalls = 0;
    const origGet = db.getUserDeltasSince.bind(db);
    db.getUserDeltasSince = async (...args) => {
      dbPullCalls += 1;
      return origGet(...args);
    };

    const app = await buildServer({ db, cache });
    const token = signAccessToken(userId, 'cache@example.com', 'dev-1');

    // Push 1 delta -> warms cache with seq=1
    await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-1', clientCursor: 0, deltas: [makeDelta('d-cache-1')] },
    });

    // Pull at sinceCursor=1 -> served from cache without hitting DB!
    const pullCached = await app.inject({
      method: 'POST',
      url: '/api/sync/pull',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-1', sinceCursor: 1, limit: 100 },
    });
    expect(pullCached.statusCode).toBe(200);
    expect(JSON.parse(pullCached.body)).toEqual({ deltas: [], nextCursor: 1, hasMore: false });
    expect(dbPullCalls).toBe(0);

    // Pull at sinceCursor=0 -> cache miss, queries DB
    const pullMiss = await app.inject({
      method: 'POST',
      url: '/api/sync/pull',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-1', sinceCursor: 0, limit: 100 },
    });
    expect(pullMiss.statusCode).toBe(200);
    expect(JSON.parse(pullMiss.body).deltas).toHaveLength(1);
    expect(dbPullCalls).toBe(1);
  });

  it('supports refresh token grace window, family revocation on replay, and device-scoped logout', async () => {
    const db = new TesseraDatabase(':memory:');
    const userId = '44444444-4444-4444-8444-444444444444';
    await db.createUser({
      id: userId,
      email: 'rot@example.com',
      authKeyHash: 'd'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    await db.createSession({
      id: 'sess-1',
      userId,
      deviceId: 'dev-1',
      refreshTokenHash: 'hash-v1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await db.createSession({
      id: 'sess-2',
      userId,
      deviceId: 'dev-2',
      refreshTokenHash: 'hash-dev2',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    // Normal rotation
    const r1 = await db.rotateSession({
      presentedTokenHash: 'hash-v1',
      newRefreshTokenHash: 'hash-v2',
      newExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      graceWindowMs: 15_000,
    });
    expect(r1).toMatchObject({ status: 'rotated', userId, deviceId: 'dev-1', withinGraceWindow: false });

    // Concurrent replay of hash-v1 within grace window succeeds
    const rGrace = await db.rotateSession({
      presentedTokenHash: 'hash-v1',
      newRefreshTokenHash: 'hash-v3',
      newExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      graceWindowMs: 15_000,
    });
    expect(rGrace).toMatchObject({ status: 'rotated', userId, deviceId: 'dev-1', withinGraceWindow: true });

    // Replay outside grace window (0ms) revokes all sessions for user
    const rReuse = await db.rotateSession({
      presentedTokenHash: 'hash-v1',
      newRefreshTokenHash: 'hash-v4',
      newExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      graceWindowMs: -1,
    });
    expect(rReuse).toEqual({ status: 'reused', userId });
    expect(await db.getSessionByTokenHash('hash-dev2')).toBeNull();
  });

  it('verifies HMAC-SHA256 authKeyHash and legacy Argon2id hashes, and serves /healthz + /readyz', async () => {
    const sampleHex = 'e'.repeat(64);
    const hmac = hashAuthKey(sampleHex);
    expect(hmac.saltHex).toBe('');
    expect(verifyAuthKey(sampleHex, hmac.hashHex, hmac.saltHex)).toBe(true);
    expect(verifyAuthKey('f'.repeat(64), hmac.hashHex, hmac.saltHex)).toBe(false);

    // Legacy salted Argon2id compatibility
    const legacySalt = '0123456789abcdef0123456789abcdef';
    const legacyHash = uint8ArrayToHex(
      argon2id(sampleHex, legacySalt, { t: 2, m: 19456, p: 1, dkLen: 32 }),
    );
    expect(verifyAuthKey(sampleHex, legacyHash, legacySalt)).toBe(true);

    const db = new TesseraDatabase(':memory:');
    const app = await buildServer({ db, cache: new MemoryCacheStore() });
    const healthRes = await app.inject({ method: 'GET', url: '/healthz' });
    expect(healthRes.statusCode).toBe(200);

    const readyRes = await app.inject({ method: 'GET', url: '/readyz' });
    expect(readyRes.statusCode).toBe(200);
    expect(JSON.parse(readyRes.body)).toEqual({ status: 'ok', db: true });
  });
});
