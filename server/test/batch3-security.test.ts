import { afterEach, describe, expect, it } from 'bun:test';
import { generateTotpCode, generateTotpSecret } from '@tessera/core';

import { buildServer } from '../src/app.js';
import { hashAuthKey } from '../src/auth/hash.js';
import { signAccessToken } from '../src/auth/jwt.js';
import { encryptDatabaseSecret } from '../src/auth/secret-crypto.js';
import { MemoryCacheStore } from '../src/cache/redis.js';
import { TesseraDatabase } from '../src/db/sqlite.js';

describe('Batch 3 server security & production hardening', () => {
  const prevNodeEnv = process.env['NODE_ENV'];
  const prevCorsOrigin = process.env['CORS_ORIGIN'];
  const prevJwtSecret = process.env['JWT_SECRET'];
  const prevTotpKey = process.env['TOTP_ENCRYPTION_KEY'];

  afterEach(() => {
    if (prevNodeEnv === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = prevNodeEnv;
    if (prevCorsOrigin === undefined) delete process.env['CORS_ORIGIN'];
    else process.env['CORS_ORIGIN'] = prevCorsOrigin;
    if (prevJwtSecret === undefined) delete process.env['JWT_SECRET'];
    else process.env['JWT_SECRET'] = prevJwtSecret;
    if (prevTotpKey === undefined) delete process.env['TOTP_ENCRYPTION_KEY'];
    else process.env['TOTP_ENCRYPTION_KEY'] = prevTotpKey;
  });

  it('H1: rejects unauthenticated /api/sync/push in onRequest even with malformed/oversized body', async () => {
    const db = new TesseraDatabase(':memory:');
    const app = await buildServer({ db, cache: new MemoryCacheStore() });

    const res = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { 'content-type': 'application/json' },
      payload: '{invalid-json',
    });
    expect(res.statusCode).toBe(401);
  });

  it('CORS & security headers: allows chrome-extension:// and moz-extension:// in production and emits baseline headers', async () => {
    process.env['NODE_ENV'] = 'production';
    process.env['CORS_ORIGIN'] =
      'https://tesserabm.pages.dev,chrome-extension://abcdefghijklmnop,moz-extension://1234-5678';
    process.env['JWT_SECRET'] = 'p'.repeat(64);
    process.env['TOTP_ENCRYPTION_KEY'] = 't'.repeat(64);

    const db = new TesseraDatabase(':memory:');
    const app = await buildServer({ db, cache: new MemoryCacheStore() });

    const chromeRes = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { origin: 'chrome-extension://abcdefghijklmnop' },
    });
    expect(chromeRes.statusCode).toBe(200);
    expect(chromeRes.headers['access-control-allow-origin']).toBe(
      'chrome-extension://abcdefghijklmnop',
    );
    expect(chromeRes.headers['x-content-type-options']).toBe('nosniff');
    expect(chromeRes.headers['x-frame-options']).toBe('DENY');
    expect(chromeRes.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(chromeRes.headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');

    const firefoxRes = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { origin: 'moz-extension://1234-5678' },
    });
    expect(firefoxRes.headers['access-control-allow-origin']).toBe('moz-extension://1234-5678');

    const disallowedRes = await app.inject({
      method: 'GET',
      url: '/healthz',
      headers: { origin: 'https://evil.example' },
    });
    expect(disallowedRes.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('H2: blocks overwriting active 2FA via /api/auth/2fa/enable and bounds backupCodes', async () => {
    const db = new TesseraDatabase(':memory:');
    await db.initTables();
    const userId = '33333333-3333-4333-8333-333333333333';
    const existingSecret = generateTotpSecret();
    const { hashHex, saltHex } = hashAuthKey('a'.repeat(64));
    await db.createUser({
      id: userId,
      email: 'sec@example.com',
      authKeyHash: hashHex,
      authKeySalt: saltHex,
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });
    await db.updateUser(userId, {
      totp_secret: encryptDatabaseSecret(existingSecret),
      totp_enabled: 1,
    });

    const app = await buildServer({ db, cache: new MemoryCacheStore() });
    const token = signAccessToken(userId, 'sec@example.com', 'dev-1');
    const newSecret = generateTotpSecret();

    // Wrong authKeyHash must be rejected with 401.
    const badAuthRes = await app.inject({
      method: 'POST',
      url: '/api/auth/2fa/enable',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        authKeyHash: 'f'.repeat(64),
        secret: newSecret,
        code: generateTotpCode(newSecret),
        backupCodes: ['ABCDEF12'],
      },
    });
    expect(badAuthRes.statusCode).toBe(401);

    // Empty backupCodes must be rejected with 400.
    const emptyRes = await app.inject({
      method: 'POST',
      url: '/api/auth/2fa/enable',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        authKeyHash: 'a'.repeat(64),
        secret: newSecret,
        code: generateTotpCode(newSecret),
        backupCodes: [],
      },
    });
    expect(emptyRes.statusCode).toBe(400);

    // Overwriting an already-enabled 2FA secret must fail with 409.
    const overwriteRes = await app.inject({
      method: 'POST',
      url: '/api/auth/2fa/enable',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        authKeyHash: 'a'.repeat(64),
        secret: newSecret,
        code: generateTotpCode(newSecret),
        backupCodes: ['ABCDEF12'],
      },
    });
    expect(overwriteRes.statusCode).toBe(409);

    // Atomic OTP check verifies once and burns immediately.
    const otpCache = new MemoryCacheStore();
    await otpCache.setJson(
      'otp:test',
      { otpCodeHash: 'hash123', attempts: 0, expiresAtMs: Date.now() + 60_000 },
      60,
    );
    expect(await otpCache.verifyOtpAtomic('otp:test', 'wrong', 2, true, Date.now())).toEqual({
      status: 'invalid',
      attempts: 1,
    });
    expect(await otpCache.verifyOtpAtomic('otp:test', 'hash123', 2, true, Date.now())).toEqual({
      status: 'ok',
    });
    expect(await otpCache.verifyOtpAtomic('otp:test', 'hash123', 2, true, Date.now())).toEqual({
      status: 'missing',
    });
  });

  it('H6: rate-limits repeated 2FA failures on DELETE /api/auth/account', async () => {
    const db = new TesseraDatabase(':memory:');
    await db.initTables();
    const userId = '44444444-4444-4444-8444-444444444444';
    const authKeyHash = 'b'.repeat(64);
    const { hashHex, saltHex } = hashAuthKey(authKeyHash);
    const secret = generateTotpSecret();
    await db.createUser({
      id: userId,
      email: 'del@example.com',
      authKeyHash: hashHex,
      authKeySalt: saltHex,
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });
    await db.updateUser(userId, {
      totp_secret: encryptDatabaseSecret(secret),
      totp_enabled: 1,
    });

    const app = await buildServer({ db, cache: new MemoryCacheStore() });
    const token = signAccessToken(userId, 'del@example.com', 'dev-1');

    for (let i = 0; i < 5; i += 1) {
      const r = await app.inject({
        method: 'DELETE',
        url: '/api/auth/account',
        headers: { authorization: `Bearer ${token}` },
        payload: { authKeyHash, totpCode: '000000' },
      });
      expect(r.statusCode).toBe(401);
    }

    const blocked = await app.inject({
      method: 'DELETE',
      url: '/api/auth/account',
      headers: { authorization: `Bearer ${token}` },
      payload: { authKeyHash, totpCode: '000000' },
    });
    expect(blocked.statusCode).toBe(429);
  });

  it('H7: finalizeBlobGc skips blobs that transitioned to committed mid-GC', async () => {
    const db = new TesseraDatabase(':memory:');
    await db.initTables();
    const userId = '55555555-5555-4555-8555-555555555555';
    await db.createUser({
      id: userId,
      email: 'blob@example.com',
      authKeyHash: 'c'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    const pendingKey = `users/${userId}/blobs/pending-1`;
    const committedKey = `users/${userId}/blobs/committed-1`;
    await db.createPendingBlob({
      blobKey: pendingKey,
      userId,
      sha256: '1'.repeat(64),
      byteLength: 100,
    });
    await db.createPendingBlob({
      blobKey: committedKey,
      userId,
      sha256: '2'.repeat(64),
      byteLength: 200,
    });
    await db.commitBlobs(userId, [committedKey]);

    const removed = await db.finalizeBlobGc([pendingKey, committedKey]);
    expect(removed).toBe(1);

    const remaining = await db.getBlobsByKeys(userId, [pendingKey, committedKey]);
    expect(remaining.map((b) => b.blob_key)).toEqual([committedKey]);
    expect(remaining[0]?.status).toBe('committed');
  });

  it('App returns 503 instead of 400 when blobStorage.headObject fails transiently (returns null)', async () => {
    const db = new TesseraDatabase(':memory:');
    await db.initTables();
    const userId = '66666666-6666-4666-8666-666666666666';
    await db.createUser({
      id: userId,
      email: 'r2@example.com',
      authKeyHash: 'd'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });
    const blobKey = `users/${userId}/blobs/b1`;
    await db.createPendingBlob({
      blobKey,
      userId,
      sha256: '3'.repeat(64),
      byteLength: 100,
    });

    const app = await buildServer({
      db,
      cache: new MemoryCacheStore(),
      blobStorage: {
        isConfigured: true,
        presignPut: async () => ({ url: 'https://r2.invalid', expiresIn: 300 }),
        presignGet: async () => ({ url: 'https://r2.invalid', expiresIn: 300 }),
        headObject: async () => null,
        deleteObject: async () => true,
      },
    });
    const token = signAccessToken(userId, 'r2@example.com', 'dev-1');
    const res = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        deviceId: 'dev-1',
        clientCursor: 0,
        deltas: [
          {
            id: 'd-blob-1',
            entityType: 'bookmark',
            entityId: 'b-1',
            deviceId: 'dev-1',
            lamportTs: 1,
            vectorClock: { 'dev-1': 1 },
            ciphertext: 'U29tZUVuY3J5cHRlZEJsb2I=',
            nonce: 'bm9uY2UxMjM0NTY3ODkwMTI=',
            createdAt: new Date().toISOString(),
            blobKeys: [blobKey],
          },
        ],
      },
    });
    expect(res.statusCode).toBe(503);
  });
});
