import { describe, expect, it } from 'bun:test';

import { TesseraDatabase } from '../src/db/sqlite.js';

describe('Storage optimization — superseded snapshot grace GC', () => {
  it('marks the previous snapshot blob deleted when a newer checkpoint supersedes it', async () => {
    const db = new TesseraDatabase(':memory:');
    await db.initTables();
    const userId = '55555555-5555-4555-8555-555555555555';
    await db.createUser({
      id: userId,
      email: 'gc@example.com',
      authKeyHash: 'a'.repeat(64),
      authKeySalt: 's',
      wrappedMasterKey: 'wmk',
      wrappedMasterKeyNonce: 'nonce',
    });

    await db.appendUserDeltas(userId, [
      {
        id: 'd-1',
        entityType: 'bookmark',
        entityId: 'b-1',
        deviceId: 'dev-1',
        lamportTs: 1,
        vectorClock: { 'dev-1': 1 },
        ciphertext: 'abc',
        nonce: 'def',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'd-2',
        entityType: 'bookmark',
        entityId: 'b-2',
        deviceId: 'dev-1',
        lamportTs: 2,
        vectorClock: { 'dev-1': 2 },
        ciphertext: 'abc',
        nonce: 'def',
        createdAt: new Date().toISOString(),
      },
    ]);

    const snap1 = `users/${userId}/snapshots/snap-1`;
    const snap2 = `users/${userId}/snapshots/snap-2`;
    await db.createPendingBlob({ blobKey: snap1, userId, sha256: '1'.repeat(64), byteLength: 100 });
    await db.commitBlobs(userId, [snap1]);
    await db.createPendingBlob({ blobKey: snap2, userId, sha256: '2'.repeat(64), byteLength: 120 });
    await db.commitBlobs(userId, [snap2]);

    const cp1 = await db.applySyncCheckpoint({ userId, snapshotKey: snap1, snapshotSeq: 1, keepTail: 0 });
    expect(cp1.ok).toBe(true);
    const cp2 = await db.applySyncCheckpoint({ userId, snapshotKey: snap2, snapshotSeq: 2, keepTail: 0 });
    expect(cp2.ok).toBe(true);

    const blobs = await db.getBlobsByKeys(userId, [snap1, snap2]);
    const map = new Map(blobs.map((b) => [b.blob_key, b]));
    expect(map.get(snap1)?.status).toBe('deleted');
    expect(map.get(snap1)?.deleted_at).toBeTruthy();
    expect(map.get(snap2)?.status).toBe('committed');
  });
});
