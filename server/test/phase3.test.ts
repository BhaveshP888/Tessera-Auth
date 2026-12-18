import { describe, expect, it } from 'bun:test';
import { LocalStoreEngine, MemoryStorageAdapter } from '@tessera/core';
import type { SyncDelta } from '@tessera/schemas';
import { buildServer } from '../src/app.js';
import { signAccessToken } from '../src/auth/jwt.js';
import { MemoryCacheStore } from '../src/cache/redis.js';
import { TesseraDatabase } from '../src/db/sqlite.js';
import {
  R2BlobStorage,
  runBlobGarbageCollection,
  type IBlobStorage,
} from '../src/storage/r2.js';

function createMockBlobStorage(): IBlobStorage & { deletedKeys: string[] } {
  const deletedKeys: string[] = [];
  return {
    isConfigured: true,
    deletedKeys,
    presignPut({ key, contentLength, sha256Hex }) {
      return {
        url: `https://r2.example.com/bucket/${key}?sig=put`,
        requiredHeaders: {
          'content-length': String(contentLength),
          'x-amz-content-sha256': sha256Hex.toLowerCase(),
        },
      };
    },
    presignGet({ key }) {
      return `https://r2.example.com/bucket/${key}?sig=get`;
    },
    async deleteObject(key) {
      deletedKeys.push(key);
      return true;
    },
  };
}

describe('Phase 3 R2 Blobs, Quotas, GC & Compaction', () => {
  it('generates valid AWS SigV4 presigned PUT and GET URLs for R2', () => {
    const r2 = new R2BlobStorage({
      endpoint: 'https://acct123.r2.cloudflarestorage.com',
      bucket: 'tessera-blobs',
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'secret-key-example',
    });

    const put = r2.presignPut({
      key: 'users/u1/blobs/b1',
      contentLength: 1024,
      sha256Hex: 'a'.repeat(64),
      expiresSeconds: 300,
    });
    expect(put.url).toContain('https://acct123.r2.cloudflarestorage.com/tessera-blobs/users/u1/blobs/b1');
    expect(put.url).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(put.url).toContain('X-Amz-SignedHeaders=content-length%3Bhost%3Bx-amz-content-sha256');
    expect(put.url).toContain('X-Amz-Signature=');
    expect(put.requiredHeaders['content-length']).toBe('1024');

    const getUrl = r2.presignGet({ key: 'users/u1/blobs/b1', expiresSeconds: 900 });
    expect(getUrl).toContain('X-Amz-Expires=900');
    expect(getUrl).toContain('X-Amz-Signature=');
  });

  it('enforces quota on presign-upload, commits on push, blocks cross-user download IDOR, and GCs expired blobs', async () => {
    const db = new TesseraDatabase(':memory:');
    const userA = '11111111-1111-4111-8111-111111111111';
    const userB = '22222222-2222-4222-8222-222222222222';
    await db.createUser({
      id: userA,
      email: 'a@example.com',
      authKeyHash: 'a'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });
    await db.createUser({
      id: userB,
      email: 'b@example.com',
      authKeyHash: 'b'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    const mockStorage = createMockBlobStorage();
    const app = await buildServer({ db, cache: new MemoryCacheStore(), blobStorage: mockStorage });
    const tokenA = signAccessToken(userA, 'a@example.com', 'dev-a');
    const tokenB = signAccessToken(userB, 'b@example.com', 'dev-b');

    // Presign upload for user A
    const presignRes = await app.inject({
      method: 'POST',
      url: '/api/blobs/presign-upload',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { kind: 'blob', sha256: 'c'.repeat(64), byteLength: 500_000 },
    });
    expect(presignRes.statusCode).toBe(200);
    const { blobKey } = JSON.parse(presignRes.body);
    expect(blobKey).toStartWith(`users/${userA}/blobs/`);

    // Exceed 10 MB quota (500_000 + 4 * 2_000_000 = 8_500_000; 5th 2MB upload exceeds 10_485_760)
    for (let i = 0; i < 4; i++) {
      await app.inject({
        method: 'POST',
        url: '/api/blobs/presign-upload',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { kind: 'blob', sha256: 'd'.repeat(64), byteLength: 2_000_000 },
      });
    }
    const overQuota = await app.inject({
      method: 'POST',
      url: '/api/blobs/presign-upload',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { kind: 'blob', sha256: 'e'.repeat(64), byteLength: 2_000_000 },
    });
    expect(overQuota.statusCode).toBe(413);

    // Commit first blob via sync push
    const delta: SyncDelta = {
      id: 'blob-delta-1',
      entityType: 'bookmark',
      entityId: 'b-1',
      deviceId: 'dev-a',
      lamportTs: 1,
      vectorClock: { 'dev-a': 1 },
      ciphertext: 'cipher',
      nonce: 'nonce',
      blobKeys: [blobKey],
      createdAt: new Date().toISOString(),
    };
    const pushRes = await app.inject({
      method: 'POST',
      url: '/api/sync/push',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { deviceId: 'dev-a', clientCursor: 0, deltas: [delta] },
    });
    expect(pushRes.statusCode).toBe(200);

    // User A can presign-download; User B gets 403 IDOR block
    const dlA = await app.inject({
      method: 'POST',
      url: '/api/blobs/presign-download',
      headers: { authorization: `Bearer ${tokenA}` },
      payload: { blobKeys: [blobKey] },
    });
    expect(dlA.statusCode).toBe(200);
    expect(JSON.parse(dlA.body).urls[blobKey]).toContain('?sig=get');

    const dlB = await app.inject({
      method: 'POST',
      url: '/api/blobs/presign-download',
      headers: { authorization: `Bearer ${tokenB}` },
      payload: { blobKeys: [blobKey] },
    });
    expect(dlB.statusCode).toBe(403);

    // GC cleans up pending blobs older than 24h
    const gcCount = await runBlobGarbageCollection(
      db,
      mockStorage,
      Date.now() + 25 * 60 * 60 * 1000,
    );
    expect(gcCount).toBe(4);
    expect(mockStorage.deletedKeys).toHaveLength(4);
  });

  it('checkpoints snapshots, prunes old changelog rows, and triggers resetRequired for stale cursors', async () => {
    const db = new TesseraDatabase(':memory:');
    const userId = '33333333-3333-4333-8333-333333333333';
    await db.createUser({
      id: userId,
      email: 'snap@example.com',
      authKeyHash: 'f'.repeat(64),
      authKeySalt: '',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    const app = await buildServer({
      db,
      cache: new MemoryCacheStore(),
      blobStorage: createMockBlobStorage(),
    });
    const token = signAccessToken(userId, 'snap@example.com', 'dev-1');

    // Push 250 deltas (in 3 batches)
    for (let batch = 0; batch < 3; batch++) {
      const count = batch < 2 ? 100 : 50;
      const deltas: SyncDelta[] = Array.from({ length: count }, (_, i) => ({
        id: `d-${batch}-${i}`,
        entityType: 'bookmark',
        entityId: `b-${batch}-${i}`,
        deviceId: 'dev-1',
        lamportTs: i + 1,
        vectorClock: { 'dev-1': i + 1 },
        ciphertext: 'cipher',
        nonce: 'nonce',
        createdAt: new Date().toISOString(),
      }));
      await app.inject({
        method: 'POST',
        url: '/api/sync/push',
        headers: { authorization: `Bearer ${token}` },
        payload: { deviceId: 'dev-1', clientCursor: batch * 100, deltas },
      });
    }

    const cpRes = await app.inject({
      method: 'POST',
      url: '/api/sync/checkpoint',
      headers: { authorization: `Bearer ${token}` },
      payload: { snapshotKey: `users/${userId}/snapshots/250-abc`, snapshotSeq: 250 },
    });
    expect(cpRes.statusCode).toBe(200);
    expect(JSON.parse(cpRes.body)).toEqual({
      ok: true,
      minRetainedSeq: 50,
      prunedCount: 49,
    });

    // Stale device at cursor=10 gets resetRequired
    const stalePull = await app.inject({
      method: 'POST',
      url: '/api/sync/pull',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-old', sinceCursor: 10, limit: 100 },
    });
    expect(stalePull.statusCode).toBe(200);
    expect(JSON.parse(stalePull.body)).toMatchObject({
      deltas: [],
      resetRequired: true,
      snapshotKey: `users/${userId}/snapshots/250-abc`,
      snapshotSeq: 250,
    });

    // Fresh device at cursor=240 pulls normally
    const freshPull = await app.inject({
      method: 'POST',
      url: '/api/sync/pull',
      headers: { authorization: `Bearer ${token}` },
      payload: { deviceId: 'dev-new', sinceCursor: 240, limit: 100 },
    });
    expect(JSON.parse(freshPull.body).deltas).toHaveLength(10);
  });

  it('exports and imports encrypted snapshots while re-applying unpushed local pendingDeltas', () => {
    const engine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'dev-snap',
    });
    engine.addBookmark({ url: 'https://base.example', title: 'Base' });
    const snap = engine.exportEncryptedSnapshot();
    expect(snap.sha256).toHaveLength(64);
    expect(snap.byteLength).toBeGreaterThan(0);

    // Add an unpushed bookmark after snapshot, then restore snapshot at seq=50
    engine.addBookmark({ url: 'https://unpushed.example', title: 'Unpushed' });
    const restored = engine.importEncryptedSnapshot(snap.ciphertext, snap.nonce, 50);
    expect(restored.success).toBe(true);
    expect(engine.getSyncCursor()).toBe(50);
    const urls = engine.getBookmarks().map((b) => b.url).sort();
    expect(urls).toEqual(['https://base.example', 'https://unpushed.example']);
    engine.destroy();
  });
});
