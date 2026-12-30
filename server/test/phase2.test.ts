import { afterEach, describe, expect, it } from 'bun:test';
import type { SyncDelta } from '@tessera/schemas';
import { argon2id, uint8ArrayToHex } from '@tessera/core';
import { buildServer } from '../src/app.js';
import { hashAuthKey, verifyAuthKey, hashOtpCode } from '../src/auth/hash.js';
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

    // Batch > 500 deltas is rejected with 400
    const tooMany = Array.from({ length: 501 }, (_, i) => makeDelta(`d-over-${i}`));
    const pushOver = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { deviceId: 'dev-a', clientCursor: 2, deltas: tooMany },
    });
    expect(pushOver.statusCode).toBe(400);
  });

  it('always reads /api/sync/pull directly from DB even when ENABLE_SYNC_SEQ_CACHE=true', async () => {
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
    await cache.advanceSyncLatestSeq(userId, 1, 60);
    let dbPullCalls = 0;
    const origGet = db.getUserDeltasSince.bind(db);
    db.getUserDeltasSince = async (...args) => {
      dbPullCalls += 1;
      return origGet(...args);
    };

    const app = await buildServer({ db, cache });
    const token = signAccessToken(userId, 'cache@example.com', 'dev-1');

    // Push 1 delta (seq=1) and a 2nd delta directly to DB (seq=2) while cache stays stale at 1
    await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-1', clientCursor: 0, deltas: [makeDelta('d-cache-1')] },
    });
    await db.appendUserDeltas(userId, [makeDelta('d-cache-2', 'dev-2', 'b-2')]);

    // Pull at sinceCursor=1 MUST hit DB directly and return d-cache-2 with true X-Sync-Latest-Seq
    const pullFresh = await app.inject({
      method: 'POST',
      url: '/api/sync/pull',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-1', sinceCursor: 1, limit: 100 },
    });
    expect(pullFresh.statusCode).toBe(200);
    expect(pullFresh.headers['x-sync-latest-seq']).toBe('2');
    expect(JSON.parse(pullFresh.body).deltas.map((d: SyncDelta) => d.id)).toEqual(['d-cache-2']);
    expect(dbPullCalls).toBe(1);

    // Pull at sinceCursor=2 also queries user_sync_state (returns empty + true latestSeq)
    const pullCaughtUp = await app.inject({
      method: 'POST',
      url: '/api/sync/pull',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-1', sinceCursor: 2, limit: 100 },
    });
    expect(pullCaughtUp.statusCode).toBe(200);
    expect(pullCaughtUp.headers['x-sync-latest-seq']).toBe('2');
    expect(JSON.parse(pullCaughtUp.body)).toEqual({ deltas: [], nextCursor: 2, hasMore: false });
    expect(dbPullCalls).toBe(2);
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

    // Concurrent replay of hash-v1 within grace window returns grace without overwriting hash-v2
    const rGrace = await db.rotateSession({
      presentedTokenHash: 'hash-v1',
      newRefreshTokenHash: 'hash-v3',
      newExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      graceWindowMs: 15_000,
    });
    expect(rGrace).toEqual({ status: 'grace', userId, deviceId: 'dev-1' });
    expect(await db.getSessionByTokenHash('hash-v2')).not.toBeNull();
    expect(await db.getSessionByTokenHash('hash-v3')).toBeNull();

    // Replay outside grace window revokes ONLY the replayed session, keeping other devices active.
    const rReuse = await db.rotateSession({
      presentedTokenHash: 'hash-v1',
      newRefreshTokenHash: 'hash-v4',
      newExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      graceWindowMs: -1,
    });
    expect(rReuse).toEqual({ status: 'reused', userId });
    expect(await db.getSessionByTokenHash('hash-v2')).toBeNull();
    expect(await db.getSessionByTokenHash('hash-dev2')).not.toBeNull();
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

  it('returns 409 Conflict instead of 500 on concurrent duplicate email registration', async () => {
    const db = new TesseraDatabase(':memory:');
    const otpHash = hashOtpCode('123456');
    await db.upsertEmailOtp(
      'race@example.com',
      otpHash,
      new Date(Date.now() + 10 * 60_000).toISOString(),
    );

    // Simulate another request inserting the same email between getUserByEmail and createUser
    const origCreateUser = db.createUser.bind(db);
    db.createUser = async () => {
      const err = new Error('duplicate key value violates unique constraint "users_email_key"') as Error & {
        code: string;
      };
      err.code = '23505';
      throw err;
    };

    const app = await buildServer({ db, cache: new MemoryCacheStore() });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: {
        email: 'race@example.com',
        authKeyHash: 'a'.repeat(64),
        wrappedMasterKey: 'wmk',
        wrappedMasterKeyNonce: 'nonce',
        deviceId: 'dev-race',
        otpCode: '123456',
      },
    });
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(res.body).error).toContain('already exists');
    db.createUser = origCreateUser;
  });

  it('returns the same rotated token pair during the 15s grace window via cache without invalidating Tab A', async () => {
    const db = new TesseraDatabase(':memory:');
    const userId = '55555555-5555-4555-8555-555555555555';
    await db.createUser({
      id: userId,
      email: 'grace@example.com',
      authKeyHash: 'a'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    const tokenV1 = 'refresh-token-v1';
    const hashV1 = new Bun.CryptoHasher('sha256').update(tokenV1).digest('hex');
    await db.createSession({
      id: 'sess-grace-1',
      userId,
      deviceId: 'dev-1',
      refreshTokenHash: hashV1,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });

    const app = await buildServer({ db, cache: new MemoryCacheStore() });

    const tabA = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      payload: { refreshToken: tokenV1 },
    });
    expect(tabA.statusCode).toBe(200);
    const bodyA = JSON.parse(tabA.body);

    const tabB = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      payload: { refreshToken: tokenV1 },
    });
    expect(tabB.statusCode).toBe(200);
    const bodyB = JSON.parse(tabB.body);

    expect(bodyB.refreshToken).toBe(bodyA.refreshToken);
    expect(bodyB.accessToken).toBe(bodyA.accessToken);

    // Tab A's new token still rotates cleanly afterward
    const nextRefresh = await app.inject({
      method: 'POST',
      url: '/api/auth/refresh',
      payload: { refreshToken: bodyA.refreshToken },
    });
    expect(nextRefresh.statusCode).toBe(200);
  });

  it('enforces strict CORS allowlist in production mode', async () => {
    const prevEnv = process.env['NODE_ENV'];
    const prevCors = process.env['CORS_ORIGIN'];
    process.env['NODE_ENV'] = 'production';
    process.env['CORS_ORIGIN'] = 'https://app.tessera.example';

    try {
      const db = new TesseraDatabase(':memory:');
      const app = await buildServer({ db, cache: new MemoryCacheStore() });

      const allowed = await app.inject({
        method: 'GET',
        url: '/healthz',
        headers: { origin: 'https://app.tessera.example' },
      });
      expect(allowed.statusCode).toBe(200);
      expect(allowed.headers['access-control-allow-origin']).toBe('https://app.tessera.example');

      const evilVercel = await app.inject({
        method: 'GET',
        url: '/healthz',
        headers: { origin: 'https://evil-phishing.vercel.app' },
      });
      expect(evilVercel.headers['access-control-allow-origin']).toBeUndefined();
      expect(evilVercel.statusCode).toBe(200);
    } finally {
      if (prevEnv === undefined) delete process.env['NODE_ENV'];
      else process.env['NODE_ENV'] = prevEnv;
      if (prevCors === undefined) delete process.env['CORS_ORIGIN'];
      else process.env['CORS_ORIGIN'] = prevCors;
    }
  });
});
