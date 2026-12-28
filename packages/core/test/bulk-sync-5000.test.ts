import { describe, expect, test } from 'bun:test';
import type { Bookmark, Collection, SyncDelta, Tag } from '@tessera/schemas';
import { SyncPullRequestSchema, SyncPushRequestSchema } from '@tessera/schemas';
import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  type FullBackupPayload,
} from '../src/index.js';

describe('Bulk Sync 5000-Bookmark Integrity & Batching', () => {
  test('pushes and pulls 5,000 bookmarks with full attribute parity in minimal batches', async () => {
    const changelog: Array<{ seq: number; delta: SyncDelta }> = [];
    const seenDeltaIds = new Set<string>();
    let seq = 0;
    let pushCalls = 0;
    let pullCalls = 0;

    const makeRelayTransport = () => ({
      name: 'StrictRelay',
      async push(payload: { deviceId: string; clientCursor: number; deltas: SyncDelta[] }) {
        pushCalls++;
        const validated = SyncPushRequestSchema.parse(payload);
        const startSeq = seq + 1;
        let accepted = 0;
        for (const delta of validated.deltas) {
          if (seenDeltaIds.has(delta.id)) continue;
          seenDeltaIds.add(delta.id);
          seq++;
          changelog.push({ seq, delta });
          accepted++;
        }
        return {
          success: true,
          pushedCount: validated.deltas.length,
          startSeq: accepted > 0 ? startSeq : null,
          endSeq: accepted > 0 ? seq : null,
          latestSeq: seq,
          accepted,
          duplicates: validated.deltas.length - accepted,
        };
      },
      async pull(payload: { deviceId: string; sinceCursor: number; limit: number }) {
        pullCalls++;
        const validated = SyncPullRequestSchema.parse(payload);
        const matching = changelog.filter((c) => c.seq > validated.sinceCursor);
        const slice = matching.slice(0, validated.limit);
        const hasMore = matching.length > validated.limit;
        const nextCursor = slice.length > 0 ? slice[slice.length - 1]!.seq : validated.sinceCursor;
        return {
          success: true,
          deltas: slice.map((s) => s.delta),
          nextCursor,
          hasMore,
        };
      },
    });

    const collections: Collection[] = Array.from({ length: 16 }, (_, idx) => ({
      id: `c-${String(10000000 + idx)}`,
      name: `Collection ${idx}`,
      color: '#38bdf8',
      icon: idx % 2 === 0 ? '🚀' : '📚',
      description: idx % 3 === 0 ? `Col desc ${idx}` : undefined,
      parentId: idx > 0 && idx % 4 === 0 ? 'c-10000000' : null,
      sortOrder: idx,
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
    }));

    const tags: Tag[] = Array.from({ length: 25 }, (_, idx) => ({
      id: `t-${String(10000000 + idx)}`,
      name: `tag-${idx}`,
      color: '#0891b2',
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
    }));

    const bookmarks: Bookmark[] = Array.from({ length: 5000 }, (_, i) => {
      const idNum = i + 1;
      const ts = new Date(Date.parse('2025-01-01T00:00:00.000Z') + idNum * 60_000).toISOString();
      return {
        id: `b-bulk-${String(idNum).padStart(5, '0')}`,
        url: `https://example.com/item/${idNum}`,
        title: `Bookmark #${idNum}`,
        description: i % 3 === 0 ? `Description #${idNum}` : '',
        notes: i % 10 === 0 ? `Note #${idNum}` : '',
        faviconUrl: '',
        previewImageUrl: '',
        tags: i % 2 === 0 ? [`tag-${i % 25}`, `tag-${(i + 3) % 25}`] : [],
        collectionId: i % 5 === 0 ? null : collections[i % collections.length]!.id,
        isVault: false,
        isArchived: i % 40 === 0,
        isFavorite: i % 25 === 0,
        isPinned: i % 100 === 0,
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
        versionClock: { 'dev-a': 1 },
      };
    });

    const payload: FullBackupPayload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      deviceId: 'dev-a',
      bookmarks,
      collections,
      tags,
      tombstones: {},
    };

    const storageA = new MemoryStorageAdapter();
    const storageB = new MemoryStorageAdapter();
    const engineA = new LocalStoreEngine({
      storage: storageA,
      deviceId: 'dev-a',
      syncTransport: makeRelayTransport(),
    });
    const engineB = new LocalStoreEngine({
      storage: storageB,
      deviceId: 'dev-b',
      syncTransport: makeRelayTransport(),
    });
    engineB.setMasterKey(engineA.getMasterKeyBase64());

    const restoreRes = engineA.restoreBackup(payload);
    expect(restoreRes.success).toBe(true);
    expect(engineA.getPendingDeltasCount()).toBe(5041);

    const pushStart = Date.now();
    const syncA = await engineA.sync();
    const pushMs = Date.now() - pushStart;
    expect(syncA.success).toBe(true);
    expect(syncA.pushedCount).toBe(5041);
    expect(engineA.getPendingDeltasCount()).toBe(0);
    // 5,041 deltas at up to 500 deltas / 2 MiB per batch must stay far below old 101 POSTs.
    expect(pushCalls).toBeLessThanOrEqual(20);

    const pullStart = Date.now();
    const syncB = await engineB.sync();
    const pullMs = Date.now() - pullStart;
    expect(syncB.success).toBe(true);
    expect(engineB.getBookmarks().length).toBe(5000);
    expect(engineB.getCollections().length).toBe(16);
    expect(engineB.getTags().length).toBe(25);
    expect(pullCalls).toBeLessThanOrEqual(15);

    // Spot-check full attribute parity across every bookmark
    const byIdB = new Map(engineB.getBookmarks().map((b) => [b.id, b]));
    for (const orig of bookmarks) {
      const synced = byIdB.get(orig.id);
      expect(synced).toBeDefined();
      expect(synced!.url).toBe(orig.url);
      expect(synced!.title).toBe(orig.title);
      expect(synced!.description).toBe(orig.description);
      expect(synced!.notes).toBe(orig.notes);
      expect(synced!.collectionId).toBe(orig.collectionId);
      expect(synced!.isPinned).toBe(orig.isPinned);
      expect(synced!.isFavorite).toBe(orig.isFavorite);
      expect(synced!.isArchived).toBe(orig.isArchived);
      expect([...synced!.tags].sort()).toEqual([...orig.tags].sort());
    }

    // Check collection hierarchy & icons preserved
    const colB = engineB.getCollections().find((c) => c.id === 'c-10000004');
    expect(colB?.parentId).toBe('c-10000000');
    expect(colB?.icon).toBe('🚀');

    console.info(
      `[5k Bulk Sync] push=${pushMs}ms (${pushCalls} POSTs), pull=${pullMs}ms (${pullCalls} POSTs)`,
    );
    engineA.destroy();
    engineB.destroy();
  }, 30_000);
});
