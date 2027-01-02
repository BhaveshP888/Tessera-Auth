import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { buildServer } from '../src/app.js';
import { TesseraDatabase } from '../src/db/sqlite.js';
import { MemoryCacheStore } from '../src/cache/redis.js';
import { signAccessToken } from '../src/auth/jwt.js';

const VALID_WEBP =
  'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';

describe('User Avatar API (/api/auth/avatar)', () => {
  let db: TesseraDatabase;
  let app: Awaited<ReturnType<typeof buildServer>>;
  let token = '';

  beforeEach(async () => {
    process.env['JWT_SECRET'] = 'test-jwt-secret-avatar-1234567890abcdef';
    db = new TesseraDatabase(':memory:');
    app = await buildServer({ db, cache: new MemoryCacheStore(), blobStorage: null });
    const user = await db.createUser({
      id: 'user-avatar-1',
      email: 'avatar@example.com',
      authKeyHash: 'hash-a',
      authKeySalt: 'salt-a',
      wrappedMasterKey: 'wmk-a',
      wrappedMasterKeyNonce: 'n-a',
    });
    token = signAccessToken(user.id, user.email, 'dev-avatar');
  });

  afterEach(async () => {
    await app.close();
    db.close();
  });

  test('saves valid raster avatar, exposes via /api/auth/me, and clears on null', async () => {
    const saveRes = await app.inject({
      method: 'PUT',
      url: '/api/auth/avatar',
      headers: { Authorization: `Bearer ${token}` },
      payload: { avatarUrl: VALID_WEBP },
    });
    expect(saveRes.statusCode).toBe(200);
    const saved = saveRes.json() as { success: boolean; user: { avatarUrl: string | null } };
    expect(saved.success).toBe(true);
    expect(saved.user.avatarUrl).toBe(VALID_WEBP);

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect((meRes.json() as { user: { avatarUrl: string | null } }).user.avatarUrl).toBe(VALID_WEBP);

    const clearRes = await app.inject({
      method: 'PUT',
      url: '/api/auth/avatar',
      headers: { Authorization: `Bearer ${token}` },
      payload: { avatarUrl: null },
    });
    expect(clearRes.statusCode).toBe(200);
    expect((clearRes.json() as { user: { avatarUrl: string | null } }).user.avatarUrl).toBeNull();
  });

  test('rejects unauthenticated requests, SVGs, external URLs, and oversized payloads', async () => {
    const unauth = await app.inject({
      method: 'PUT',
      url: '/api/auth/avatar',
      payload: { avatarUrl: VALID_WEBP },
    });
    expect(unauth.statusCode).toBe(401);

    const svg = await app.inject({
      method: 'PUT',
      url: '/api/auth/avatar',
      headers: { Authorization: `Bearer ${token}` },
      payload: { avatarUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
    });
    expect(svg.statusCode).toBe(400);

    const remote = await app.inject({
      method: 'PUT',
      url: '/api/auth/avatar',
      headers: { Authorization: `Bearer ${token}` },
      payload: { avatarUrl: 'https://tracker.example/avatar.png' },
    });
    expect(remote.statusCode).toBe(400);

    const huge = await app.inject({
      method: 'PUT',
      url: '/api/auth/avatar',
      headers: { Authorization: `Bearer ${token}` },
      payload: { avatarUrl: `data:image/png;base64,${'A'.repeat(40_000)}` },
    });
    expect(huge.statusCode).toBe(400);
  });
});
