import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'bun:test';
import type { SyncDelta } from '@tessera/schemas';
import { buildServer } from '../src/app.js';
import { signAccessToken } from '../src/auth/jwt.js';
import { TesseraDatabase } from '../src/db/sqlite.js';
import { MemoryCacheStore } from '../src/cache/redis.js';

describe('Server Relay', () => {
  it('returns health check status', async () => {
    const app = await buildServer({ db: new TesseraDatabase(':memory:'), cache: new MemoryCacheStore() });
    const res = await app.inject({
      method: 'GET',
      url: '/api/health',
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.status).toBe('ok');
  });

  it('handles encrypted delta push and cursor-based pull', async () => {
    const db = new TesseraDatabase(':memory:');
    await db.createUser({
      id: 'user-test-relay',
      email: 'test@example.com',
      authKeyHash: 'dummyhash',
      authKeySalt: 'dummysalt',
      wrappedMasterKey: 'dummywrapped',
      wrappedMasterKeyNonce: 'dummynonce',
    });
    const app = await buildServer({ db, cache: new MemoryCacheStore() });

    const sampleDelta: SyncDelta = {
      id: 'd9b2d63d-a23d-4c3e-9f37-123456789abc',
      entityType: 'bookmark',
      entityId: 'b-9999',
      deviceId: 'laptop-primary',
      lamportTs: 1,
      vectorClock: { 'laptop-primary': 1 },
      ciphertext: 'U29tZUVuY3J5cHRlZEJsb2I=',
      nonce: 'bm9uY2UxMjM0NTY3ODkwMTI=',
      createdAt: new Date().toISOString(),
    };

    // 0. Unauthenticated sync push returns 401
    const unauthRes = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      payload: {
        deviceId: 'laptop-primary',
        deltas: [sampleDelta],
        clientCursor: 0,
      },
    });
    expect(unauthRes.statusCode).toBe(401);

    const testToken = signAccessToken('user-test-relay', 'test@example.com', 'laptop-primary');

    // 1. Authenticated Push delta
    const pushRes = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { authorization: `Bearer ${testToken}` },
      payload: {
        deviceId: 'laptop-primary',
        deltas: [sampleDelta],
        clientCursor: 0,
      },
    });

    expect(pushRes.statusCode).toBe(200);
    const pushBody = JSON.parse(pushRes.body);
    expect(pushBody.count).toBe(1);

    // 2. Authenticated Pull delta
    const pullRes = await app.inject({
      method: 'POST',
      url: '/api/sync/pull',
      headers: { authorization: `Bearer ${testToken}` },
      payload: {
        deviceId: 'laptop-primary',
        sinceCursor: 0,
        limit: 10,
      },
    });

    expect(pullRes.statusCode).toBe(200);
    const pullBody = JSON.parse(pullRes.body);
    expect(pullBody.deltas.length).toBeGreaterThanOrEqual(1);
    expect(pullBody.deltas[pullBody.deltas.length - 1].entityId).toBe('b-9999');
  });

  it('lists registered extensions in registry', async () => {
    const app = await buildServer({ db: new TesseraDatabase(':memory:'), cache: new MemoryCacheStore() });
    const res = await app.inject({
      method: 'GET',
      url: '/api/registry/extensions',
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.extensions.length).toBeGreaterThanOrEqual(2);
    expect(body.extensions.map((e: any) => e.id)).toContain('html-import');
  });

  it('does not expose a server-side metadata proxy endpoint', async () => {
    const app = await buildServer({ db: new TesseraDatabase(':memory:'), cache: new MemoryCacheStore() });

    const getRes = await app.inject({
      method: 'GET',
      url: '/api/proxy/metadata?url=https://example.com',
    });
    expect(getRes.statusCode).toBe(404);

    const postRes = await app.inject({
      method: 'POST',
      url: '/api/proxy/metadata',
      payload: { url: 'https://example.com' },
    });
    expect(postRes.statusCode).toBe(404);
  });

  it('serves static JavaScript assets with application/javascript MIME type and not text/html fallback', async () => {
    const assetsDir = path.resolve(process.cwd(), 'apps/web/dist/assets');
    const didExist = fs.existsSync(assetsDir);
    let fixtureCreated = false;
    let fixtureFile = '';

    if (!didExist) {
      fs.mkdirSync(assetsDir, { recursive: true });
      fixtureFile = path.join(assetsDir, 'index-bundle.js');
      fs.writeFileSync(fixtureFile, 'console.log("tessera");', 'utf8');
      fixtureCreated = true;
    }

    try {
      const app = await buildServer({ db: new TesseraDatabase(':memory:'), cache: new MemoryCacheStore() });
      const files = fs.readdirSync(assetsDir);
      const jsFile = files.find((f) => f.endsWith('.js')) || 'index-bundle.js';
      const sampleJsPath = `/assets/${jsFile}`;

      const res = await app.inject({
        method: 'GET',
        url: sampleJsPath,
      });

      expect(res.statusCode).toBe(200);
      const contentType = res.headers['content-type'] || '';
      expect(contentType).toContain('javascript');

      // Missing assets must return 404 and NOT fallback to index.html with text/html
      const missingAssetRes = await app.inject({
        method: 'GET',
        url: '/assets/non-existent-bundle.js',
      });
      expect(missingAssetRes.statusCode).toBe(404);
    } finally {
      if (fixtureCreated) {
        if (fixtureFile && fs.existsSync(fixtureFile)) {
          fs.unlinkSync(fixtureFile);
        }
        if (!didExist && fs.existsSync(path.resolve(process.cwd(), 'apps/web/dist'))) {
          fs.rmSync(path.resolve(process.cwd(), 'apps/web/dist'), { recursive: true, force: true });
        }
      }
    }
  });
});
