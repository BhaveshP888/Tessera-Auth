import { describe, expect, it } from 'bun:test';
import type { SyncDelta } from '@tessera/schemas';
import { LocalStoreEngine, MemoryStorageAdapter } from '../src/store/engine.js';
import { MutationLog } from '../src/store/mutation-log.js';
import type {
  SyncTransport,
  TransportPullPayload,
  TransportPullResult,
  TransportPushPayload,
  TransportPushResult,
} from '../src/sync/transport.js';

describe('Phase 1 Client Sync Resilience', () => {
  it('persists syncCursor across restarts and resets on logoutAccount', async () => {
    const sharedStorage = new MemoryStorageAdapter();
    let pullCalls = 0;

    const transport: SyncTransport = {
      name: 'Mock',
      async push(): Promise<TransportPushResult> {
        return { success: true, pushedCount: 0 };
      },
      async pull(payload: TransportPullPayload): Promise<TransportPullResult> {
        pullCalls += 1;
        return {
          success: true,
          deltas: [],
          nextCursor: payload.sinceCursor === 0 ? 42 : payload.sinceCursor,
          hasMore: false,
        };
      },
    };

    const engineA = new LocalStoreEngine({
      storage: sharedStorage,
      deviceId: 'dev-a',
      syncTransport: transport,
    });
    const firstSync = await engineA.sync();
    expect(firstSync.success).toBe(true);
    expect(engineA.getSyncCursor()).toBe(42);
    engineA.destroy();

    // New engine instance on the same storage must resume from cursor 42, not 0
    const engineB = new LocalStoreEngine({
      storage: sharedStorage,
      deviceId: 'dev-a',
      syncTransport: transport,
    });
    expect(engineB.getSyncCursor()).toBe(42);

    const seenSinceCursors: number[] = [];
    const spyTransport: SyncTransport = {
      name: 'Spy',
      async push(): Promise<TransportPushResult> {
        return { success: true, pushedCount: 0 };
      },
      async pull(payload: TransportPullPayload): Promise<TransportPullResult> {
        seenSinceCursors.push(payload.sinceCursor);
        return { success: true, deltas: [], nextCursor: payload.sinceCursor, hasMore: false };
      },
    };

    const engineC = new LocalStoreEngine({
      storage: sharedStorage,
      deviceId: 'dev-a',
      syncTransport: spyTransport,
    });
    await engineC.sync();
    expect(seenSinceCursors).toEqual([42]);
    expect(pullCalls).toBe(1);

    await engineC.logoutAccount();
    expect(engineC.getSyncCursor()).toBe(0);
    engineB.destroy();
    engineC.destroy();
  });

  it('chunks large pushes, preserves live concurrent pendingDeltas, and survives mid-sync chunk failure', async () => {
    const storage = new MemoryStorageAdapter();
    const pushedBatchSizes: number[] = [];
    let failChunkIndex = 2; // fail on 2nd chunk (50 + fail)

    const engine = new LocalStoreEngine({
      storage,
      deviceId: 'dev-chunk',
      syncTransport: {
        name: 'ChunkSpy',
        async push(payload: TransportPushPayload): Promise<TransportPushResult> {
          pushedBatchSizes.push(payload.deltas.length);
          if (failChunkIndex === 2 && pushedBatchSizes.length === 1) {
            // Simulate a user creating a new bookmark while chunk 1 is in flight
            engine.addBookmark({ url: 'https://inflight.example', title: 'In-flight item' });
          }
          if (pushedBatchSizes.length === failChunkIndex) {
            return { success: false, pushedCount: 0, error: 'Temporary failure' };
          }
          return { success: true, pushedCount: payload.deltas.length };
        },
        async pull(payload: TransportPullPayload): Promise<TransportPullResult> {
          return { success: true, deltas: [], nextCursor: payload.sinceCursor, hasMore: false };
        },
      },
    });

    for (let i = 0; i < 520; i++) {
      engine.addBookmark({ url: `https://example.com/${i}`, title: `Bookmark ${i}` });
    }
    expect(engine.getPendingDeltasCount()).toBe(520);

    const res1 = await engine.sync();
    expect(res1.success).toBe(false);
    expect(res1.pushedCount).toBe(500);
    expect(pushedBatchSizes).toEqual([500, 20]);
    // 520 - 500 (chunk 1) + 1 (in-flight item created during chunk 1) = 21 remaining!
    expect(engine.getPendingDeltasCount()).toBe(21);

    // Retry when server recovers: remaining 21 should push in a single chunk
    failChunkIndex = -1;
    pushedBatchSizes.length = 0;
    const res2 = await engine.sync();
    expect(res2.success).toBe(true);
    expect(res2.pushedCount).toBe(21);
    expect(pushedBatchSizes).toEqual([21]);
    expect(engine.getPendingDeltasCount()).toBe(0);
    engine.destroy();
  });

  it('paginates pull while hasMore is true and stops on empty pages', async () => {
    const storage = new MemoryStorageAdapter();
    const remoteEngine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'remote-dev',
    });

    const localEngine = new LocalStoreEngine({
      storage,
      deviceId: 'local-dev',
      syncTransport: {
        name: 'PagedPull',
        async push(): Promise<TransportPushResult> {
          return { success: true, pushedCount: 0 };
        },
        async pull(payload: TransportPullPayload): Promise<TransportPullResult> {
          if (payload.sinceCursor === 0) {
            const { delta } = new MutationLog().recordBookmarkMutation({
              bookmark: {
                id: 'b-page-1',
                url: 'https://page1.example',
                title: 'Page 1',
                description: '',
                notes: '',
                faviconUrl: '',
                previewImageUrl: '',
                tags: [],
                collectionId: null,
                isVault: false,
                isArchived: false,
                isFavorite: false,
                isPinned: false,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                deletedAt: null,
                versionClock: { 'remote-dev': 1 },
              },
              key: new Uint8Array(Buffer.from(localEngine.getMasterKeyBase64(), 'base64')),
              deviceId: 'remote-dev',
            });
            return { success: true, deltas: [delta], nextCursor: 1, hasMore: true };
          }
          if (payload.sinceCursor === 1) {
            const { delta } = new MutationLog().recordBookmarkMutation({
              bookmark: {
                id: 'b-page-2',
                url: 'https://page2.example',
                title: 'Page 2',
                description: '',
                notes: '',
                faviconUrl: '',
                previewImageUrl: '',
                tags: [],
                collectionId: null,
                isVault: false,
                isArchived: false,
                isFavorite: false,
                isPinned: false,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                deletedAt: null,
                versionClock: { 'remote-dev': 2 },
              },
              key: new Uint8Array(Buffer.from(localEngine.getMasterKeyBase64(), 'base64')),
              deviceId: 'remote-dev',
            });
            return { success: true, deltas: [delta], nextCursor: 2, hasMore: true };
          }
          // Inconsistent server returning hasMore: true with empty deltas must terminate cleanly
          return { success: true, deltas: [], nextCursor: 2, hasMore: true };
        },
      },
    });

    const syncRes = await localEngine.sync();
    expect(syncRes.success).toBe(true);
    expect(syncRes.pulledCount).toBe(2);
    expect(localEngine.getSyncCursor()).toBe(2);
    expect(localEngine.getBookmarks().map((b) => b.id).sort()).toEqual(['b-page-1', 'b-page-2']);

    remoteEngine.destroy();
    localEngine.destroy();
  });

  it('fast-forwards cursor only on contiguous startSeq and handles interleaved multi-device race + snapshot reset', async () => {
    const storage = new MemoryStorageAdapter();
    let mode: 'contiguous' | 'interleaved' | 'reset' = 'contiguous';
    const snapshotResetCalls: Array<{ snapshotKey?: string; snapshotSeq?: number }> = [];
    const seenPullSince: number[] = [];

    const engine = new LocalStoreEngine({
      storage,
      deviceId: 'dev-race',
      onSnapshotReset(info) {
        snapshotResetCalls.push(info);
      },
      syncTransport: {
        name: 'RaceTransport',
        async push(payload: TransportPushPayload): Promise<TransportPushResult> {
          if (mode === 'contiguous') {
            return {
              success: true,
              pushedCount: payload.deltas.length,
              startSeq: 1,
              endSeq: 1,
              latestSeq: 1,
            };
          }
          // Interleaved: Device B took seq=2 while we were at cursor=1, so our push gets startSeq=3
          return {
            success: true,
            pushedCount: payload.deltas.length,
            startSeq: 3,
            endSeq: 3,
            latestSeq: 3,
          };
        },
        async pull(payload: TransportPullPayload): Promise<TransportPullResult> {
          seenPullSince.push(payload.sinceCursor);
          if (mode === 'reset') {
            return {
              success: true,
              deltas: [],
              nextCursor: payload.sinceCursor,
              hasMore: false,
              resetRequired: true,
              snapshotKey: 'users/u1/snapshots/100',
              snapshotSeq: 100,
            };
          }
          return {
            success: true,
            deltas: [] as SyncDelta[],
            nextCursor: mode === 'contiguous' ? payload.sinceCursor : 3,
            hasMore: false,
          };
        },
      },
    });

    engine.addBookmark({ url: 'https://one.example', title: 'One' });
    await engine.sync();
    // Contiguous push: startSeq (1) === syncCursor (0) + 1 -> fast-forwarded to 1 before pull!
    expect(seenPullSince[0]).toBe(1);
    expect(engine.getSyncCursor()).toBe(1);

    mode = 'interleaved';
    engine.addBookmark({ url: 'https://two.example', title: 'Two' });
    await engine.sync();
    // Interleaved push: startSeq (3) !== syncCursor (1) + 1 -> pull still started at 1 to catch seq=2!
    expect(seenPullSince[1]).toBe(1);
    expect(engine.getSyncCursor()).toBe(3);

    mode = 'reset';
    await engine.sync();
    expect(snapshotResetCalls).toEqual([
      { snapshotKey: 'users/u1/snapshots/100', snapshotSeq: 100 },
    ]);
    expect(engine.getSyncCursor()).toBe(100);

    engine.destroy();
  });

  it('fails closed without advancing syncCursor when resetRequired has no handler or handler fails', async () => {
    let resetShouldFail = false;
    const makeTransport = (): SyncTransport => ({
      name: 'ResetTransport',
      async push(): Promise<TransportPushResult> {
        return { success: true, pushedCount: 0 };
      },
      async pull(payload: TransportPullPayload): Promise<TransportPullResult> {
        return {
          success: true,
          deltas: [],
          nextCursor: payload.sinceCursor,
          hasMore: false,
          resetRequired: true,
          snapshotKey: 'users/u1/snapshots/500',
          snapshotSeq: 500,
        };
      },
    });

    const noHandlerEngine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'dev-no-handler',
      syncTransport: makeTransport(),
    });
    const noHandlerResult = await noHandlerEngine.sync();
    expect(noHandlerResult.success).toBe(false);
    expect(noHandlerEngine.getSyncCursor()).toBe(0);
    noHandlerEngine.destroy();

    const failingHandlerEngine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'dev-failing-handler',
      onSnapshotReset() {
        if (resetShouldFail) throw new Error('snapshot download failed');
      },
      syncTransport: makeTransport(),
    });
    resetShouldFail = true;
    const failedResult = await failingHandlerEngine.sync();
    expect(failedResult.success).toBe(false);
    expect(failingHandlerEngine.getSyncCursor()).toBe(0);
    failingHandlerEngine.destroy();
  });
});
