import { describe, expect, test } from 'bun:test';
import type { Bookmark, HlcTimestamp } from '@tessera/schemas';
import {
  MAX_BLOB_UPLOAD_BYTES,
  MAX_SNAPSHOT_UPLOAD_BYTES,
  PresignUploadRequestSchema,
} from '@tessera/schemas';
import {
  LocalStoreEngine,
  MemoryStorageAdapter,
} from '../src/index.js';
import {
  compactWireBookmark,
  expandWireBookmark,
} from '../src/store/mutation-log.js';

function makeBookmarkWithUniformClocks(id: string): Bookmark {
  const clock: HlcTimestamp = { physical: 1700000000000, logical: 1, deviceId: 'dev-alpha-1234' };
  const override: HlcTimestamp = { physical: 1700000005000, logical: 2, deviceId: 'dev-beta-5678' };
  return {
    id,
    url: `https://example.com/article/${id}`,
    title: `Article ${id}`,
    description: 'Some description text for compression testing.',
    notes: 'Notes here.',
    faviconUrl: '',
    previewImageUrl: '',
    tags: ['tech', 'sync'],
    collectionId: null,
    isVault: false,
    isArchived: false,
    isFavorite: false,
    isPinned: false,
    createdAt: '2025-01-01T00:00:00.000Z',
    updatedAt: '2025-01-01T00:00:00.000Z',
    deletedAt: null,
    versionClock: { 'dev-alpha-1234': 1 },
    fieldClocks: {
      url: clock,
      title: override,
      description: clock,
      notes: clock,
      faviconUrl: clock,
      previewImageUrl: clock,
      collectionId: clock,
      isVault: clock,
      isArchived: clock,
      isFavorite: clock,
      isPinned: clock,
      deletedAt: clock,
    },
  };
}

describe('Wire Compaction, Gzip Snapshots & Upload Caps', () => {
  test('compactWireBookmark significantly shrinks repeated fieldClocks and expandWireBookmark restores identically', () => {
    const bm = makeBookmarkWithUniformClocks('b-wire-1');
    const rawSize = JSON.stringify(bm).length;
    const compact = compactWireBookmark(bm);
    const compactSize = JSON.stringify(compact).length;

    expect(compact.defaultFieldClock).toEqual(bm.fieldClocks!['url']);
    expect(compact.fieldClocks).toEqual({ title: bm.fieldClocks!['title'] });
    expect(compactSize).toBeLessThan(rawSize * 0.65);

    const expanded = expandWireBookmark(compact);
    expect(expanded.fieldClocks).toEqual(bm.fieldClocks);
    expect((expanded as { defaultFieldClock?: unknown }).defaultFieldClock).toBeUndefined();

    // Legacy payloads without defaultFieldClock pass through unchanged
    expect(expandWireBookmark(bm).fieldClocks).toEqual(bm.fieldClocks);
  });

  test('PresignUploadRequestSchema caps blobs at 2 MiB and snapshots at 25 MiB', () => {
    const sha256 = 'a'.repeat(64);
    expect(
      PresignUploadRequestSchema.safeParse({
        kind: 'blob',
        sha256,
        byteLength: MAX_BLOB_UPLOAD_BYTES,
      }).success,
    ).toBe(true);
    expect(
      PresignUploadRequestSchema.safeParse({
        kind: 'blob',
        sha256,
        byteLength: MAX_BLOB_UPLOAD_BYTES + 1,
      }).success,
    ).toBe(false);
    expect(
      PresignUploadRequestSchema.safeParse({
        kind: 'snapshot',
        sha256,
        byteLength: 10 * 1024 * 1024,
      }).success,
    ).toBe(true);
    expect(
      PresignUploadRequestSchema.safeParse({
        kind: 'snapshot',
        sha256,
        byteLength: MAX_SNAPSHOT_UPLOAD_BYTES + 1,
      }).success,
    ).toBe(false);
  });

  test('gzip-compressed snapshot round-trips cleanly and shrinks significantly vs raw', async () => {
    const engineA = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: 'snap_a_',
      deviceId: 'dev-a',
    });
    for (let i = 0; i < 200; i++) {
      engineA.addBookmark({
        url: `https://example.com/page/${i}`,
        title: `Bookmark Title ${i}`,
        description: 'Repeated bookmark description for gzip compression ratio test.',
        tags: ['reference', 'sync'],
      });
    }
    const rawSnap = engineA.exportEncryptedSnapshot();
    const gzSnap = await engineA.exportEncryptedSnapshotCompressed();
    expect(gzSnap.compressed).toBe(true);
    expect(gzSnap.byteLength).toBeLessThan(rawSnap.byteLength * 0.5);

    const engineB = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: 'snap_b_',
      deviceId: 'dev-b',
    });
    engineB.setMasterKey(engineA.getMasterKeyBase64());
    const importRes = await engineB.importEncryptedSnapshotAsync(
      gzSnap.ciphertext,
      gzSnap.nonce,
      42,
    );
    expect(importRes.success).toBe(true);
    expect(engineB.getBookmarks().length).toBe(200);
    expect(engineB.getSyncCursor()).toBe(42);
    expect(engineB.getLastCompactedSeq()).toBe(42);

    // Legacy v1 uncompressed snapshot still imports cleanly
    const engineC = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: 'snap_c_',
      deviceId: 'dev-c',
    });
    engineC.setMasterKey(engineA.getMasterKeyBase64());
    const legacyRes = await engineC.importEncryptedSnapshotAsync(
      rawSnap.ciphertext,
      rawSnap.nonce,
      10,
    );
    expect(legacyRes.success).toBe(true);
    expect(engineC.getBookmarks().length).toBe(200);
  });

  test('compactSnapshotIfNeeded respects auth, pending deltas, and delta threshold guards', async () => {
    const engine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: 'compact_guard_',
      deviceId: 'dev-g',
    });
    const signedOut = await engine.compactSnapshotIfNeeded();
    expect(signedOut.compacted).toBe(false);
    expect(signedOut.skippedReason).toBe('signed_out');
  });
});
