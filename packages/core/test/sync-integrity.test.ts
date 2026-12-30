import { describe, expect, test } from 'bun:test';
import type { SyncDelta } from '@tessera/schemas';
import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  RelayHttpTransport,
  SyncEventStream,
  type SyncTransport,
  type TransportPullPayload,
  type TransportPullResult,
  type TransportPushPayload,
  type TransportPushResult,
} from '../src/index.js';

class InMemoryRelay {
  public deltas: SyncDelta[] = [];

  public makeTransport(options?: {
    overrideLatestSeq?: () => number | undefined;
    recordPulls?: TransportPullPayload[];
  }): SyncTransport {
    return {
      name: 'InMemoryRelay',
      push: async (payload: TransportPushPayload): Promise<TransportPushResult> => {
        const existing = new Set(this.deltas.map((d) => d.id));
        const fresh = payload.deltas.filter((d) => !existing.has(d.id));
        const startSeq = fresh.length > 0 ? this.deltas.length + 1 : null;
        this.deltas.push(...fresh);
        const endSeq = fresh.length > 0 ? this.deltas.length : null;
        return {
          success: true,
          pushedCount: payload.deltas.length,
          startSeq,
          endSeq,
          latestSeq: this.deltas.length,
          accepted: fresh.length,
          duplicates: payload.deltas.length - fresh.length,
        };
      },
      pull: async (payload: TransportPullPayload): Promise<TransportPullResult> => {
        options?.recordPulls?.push(payload);
        const slice = this.deltas.slice(payload.sinceCursor, payload.sinceCursor + payload.limit);
        const nextCursor = payload.sinceCursor + slice.length;
        const latestSeq =
          options?.overrideLatestSeq !== undefined
            ? options.overrideLatestSeq()
            : this.deltas.length;
        return {
          success: true,
          deltas: slice,
          nextCursor,
          hasMore: nextCursor < this.deltas.length,
          ...(latestSeq !== undefined ? { latestSeq } : {}),
        };
      },
    };
  }
}

describe('Sync Integrity & Recovery', () => {
  test('RelayHttpTransport parses X-Sync-Latest-Seq header and forwards bypassCache', async () => {
    let capturedBody: Record<string, unknown> | undefined;
    const transport = new RelayHttpTransport('https://relay.example.com', (async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({ deltas: [], nextCursor: 5, hasMore: false }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-Sync-Latest-Seq': '12',
        },
      });
    }) as typeof fetch);

    const res = await transport.pull({
      deviceId: 'dev-1',
      sinceCursor: 5,
      limit: 100,
      bypassCache: true,
    });

    expect(capturedBody?.['bypassCache']).toBe(true);
    expect(res.success).toBe(true);
    expect(res.latestSeq).toBe(12);
    expect(res.nextCursor).toBe(5);
  });

  test('SyncEventStream pauses on 401 without permanently halting forever', async () => {
    let calls = 0;
    let authExpiredCalls = 0;
    const stream = new SyncEventStream({
      getServerUrl: () => 'https://example.com',
      getAuthToken: () => 'tok',
      getCursor: () => 0,
      onSeqAdvanced: () => {},
      onAuthExpired: () => {
        authExpiredCalls += 1;
      },
      fetchFn: (async () => {
        calls += 1;
        return new Response('unauthorized', { status: 401 });
      }) as typeof fetch,
    });

    stream.start();
    await new Promise((r) => setTimeout(r, 25));
    expect(calls).toBe(1);
    expect(authExpiredCalls).toBe(1);

    // Calling reconnectNow immediately respects the 401 cooldown (no 401 spam).
    stream.reconnectNow();
    await new Promise((r) => setTimeout(r, 25));
    expect(calls).toBe(1);

    // Stopping and restarting (e.g. after token refresh succeeds) reconnects cleanly.
    stream.stop();
    stream.start();
    await new Promise((r) => setTimeout(r, 25));
    expect(calls).toBe(2);
    expect(authExpiredCalls).toBe(2);
    stream.stop();
  });

  test('LocalStoreEngine self-heals when local syncCursor exceeds server latestSeq', async () => {
    const relay = new InMemoryRelay();
    const sharedKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';

    const devA = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: 'a_',
      deviceId: 'dev-a',
      syncTransport: relay.makeTransport(),
    });
    devA.setMasterKey(sharedKey);
    devA.addBookmark({ url: 'https://karakeep.app', title: 'Karakeep' });
    await devA.sync();
    expect(relay.deltas.length).toBe(1);

    // Simulate Device B having a corrupted cursor ahead of server (syncCursor=50 vs latestSeq=1).
    const devBStorage = new MemoryStorageAdapter();
    devBStorage.setItem('b_syncCursor', '50');
    const devB = new LocalStoreEngine({
      storage: devBStorage,
      prefix: 'b_',
      deviceId: 'dev-b',
      syncTransport: relay.makeTransport(),
    });
    devB.setMasterKey(sharedKey);
    devBStorage.setItem('b_syncCursor', '50');
    const devBReloaded = new LocalStoreEngine({
      storage: devBStorage,
      prefix: 'b_',
      deviceId: 'dev-b',
      syncTransport: relay.makeTransport(),
    });
    expect(devBReloaded.getSyncCursor()).toBe(50);

    const res = await devBReloaded.sync();
    expect(res.success).toBe(true);
    expect(res.pulledCount).toBe(1);
    expect(devBReloaded.getSyncCursor()).toBe(1);
    expect(devBReloaded.getLastServerLatestSeq()).toBe(1);
    expect(devBReloaded.getBookmarks().map((b) => b.title)).toEqual(['Karakeep']);
    expect(devBReloaded.getLastSyncedAt()).not.toBeNull();
  });

  test('replayDeferredVaultDeltas persists replayed bookmark_patch across engine reload', async () => {
    const relay = new InMemoryRelay();
    const sharedKey = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=';

    const devA = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: 'a_',
      deviceId: 'dev-a',
      syncTransport: relay.makeTransport(),
    });
    devA.setMasterKey(sharedKey);
    const created = devA.addBookmark({ url: 'https://example.com/1', title: 'Original' });
    await devA.sync();
    devA.updateBookmark(created.id, { title: 'Patched Title' });
    await devA.sync();

    // Deliver the patch BEFORE the base bookmark so it enters deferredVaultDeltas first.
    const [baseDelta, patchDelta] = relay.deltas;
    expect(baseDelta?.entityType).toBe('bookmark');
    expect(patchDelta?.entityType).toBe('bookmark_patch');
    relay.deltas = [patchDelta!, baseDelta!];

    const devBStorage = new MemoryStorageAdapter();
    const devB = new LocalStoreEngine({
      storage: devBStorage,
      prefix: 'b_',
      deviceId: 'dev-b',
      syncTransport: relay.makeTransport(),
      perRecordBookmarks: true,
    });
    devB.setMasterKey(sharedKey);

    const res = await devB.sync();
    expect(res.success).toBe(true);
    expect(devB.getDeferredDeltasCount()).toBe(0);
    expect(devB.getBookmarks()[0]?.title).toBe('Patched Title');

    // Reload from the SAME storage adapter: patched title MUST survive reload.
    const devBAfterReload = new LocalStoreEngine({
      storage: devBStorage,
      prefix: 'b_',
      deviceId: 'dev-b',
      perRecordBookmarks: true,
    });
    expect(devBAfterReload.getBookmarks()[0]?.title).toBe('Patched Title');
    expect(devBAfterReload.getDeferredDeltasCount()).toBe(0);
  });

  test('converges Brave/Zen divergence: 3 new items, collection move, and Empty Trash purge', async () => {
    const relay = new InMemoryRelay();
    const sharedKey = 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC=';

    const braveStorage = new MemoryStorageAdapter();
    const zenStorage = new MemoryStorageAdapter();

    const brave = new LocalStoreEngine({
      storage: braveStorage,
      prefix: 'brave_',
      deviceId: 'dev-brave',
      syncTransport: relay.makeTransport(),
      perRecordBookmarks: true,
    });
    brave.setMasterKey(sharedKey);

    const defense = brave.addCollection('Defense');
    const jobSearch = brave.addCollection('JobSearch');
    const moved = brave.addBookmark({
      url: 'https://example.com/move',
      title: 'Move Me',
      collectionId: defense.id,
    });
    brave.addBookmark({ url: 'https://example.com/keep', title: 'Keep Me', collectionId: jobSearch.id });
    for (let i = 0; i < 6; i++) {
      const t = brave.addBookmark({ url: `https://trash.example/${i}`, title: `Trash ${i}` });
      brave.deleteBookmark(t.id);
    }
    await brave.sync();

    const zen = new LocalStoreEngine({
      storage: zenStorage,
      prefix: 'zen_',
      deviceId: 'dev-zen',
      syncTransport: relay.makeTransport(),
      perRecordBookmarks: true,
    });
    zen.setMasterKey(sharedKey);
    await zen.sync();
    expect(zen.getTrashedBookmarks().length).toBe(6);

    // Divergent offline actions:
    // Brave empties Trash (purges 6) and moves 1 item Defense -> JobSearch.
    brave.emptyTrash();
    brave.updateBookmark(moved.id, { collectionId: jobSearch.id });
    // Zen adds 3 new bookmarks.
    zen.addBookmark({ url: 'https://imgs.search.brave.com/1', title: 'Landscape Wallpaper' });
    zen.addBookmark({ url: 'https://docs.karakeep.com/', title: 'Introduction | Karakeep' });
    zen.addBookmark({ url: 'https://medium.com/claude', title: 'Claude Update' });

    await brave.sync();
    await zen.sync();
    await brave.sync();

    // Reload both engines from storage and assert exact convergence.
    const braveReload = new LocalStoreEngine({
      storage: braveStorage,
      prefix: 'brave_',
      deviceId: 'dev-brave',
      perRecordBookmarks: true,
    });
    const zenReload = new LocalStoreEngine({
      storage: zenStorage,
      prefix: 'zen_',
      deviceId: 'dev-zen',
      perRecordBookmarks: true,
    });

    expect(braveReload.getBookmarks().length).toBe(5);
    expect(zenReload.getBookmarks().length).toBe(5);
    expect(braveReload.getTrashedBookmarks().length).toBe(0);
    expect(zenReload.getTrashedBookmarks().length).toBe(0);
    expect(braveReload.getBookmarks().filter((b) => b.collectionId === defense.id).length).toBe(0);
    expect(zenReload.getBookmarks().filter((b) => b.collectionId === defense.id).length).toBe(0);
    expect(braveReload.getBookmarks().filter((b) => b.collectionId === jobSearch.id).length).toBe(2);
    expect(zenReload.getBookmarks().filter((b) => b.collectionId === jobSearch.id).length).toBe(2);
    expect(braveReload.getBookmarks().map((b) => b.title).sort()).toEqual(
      zenReload.getBookmarks().map((b) => b.title).sort(),
    );

    // fullRepull() remains safe and idempotent.
    const repull = await zen.fullRepull();
    expect(repull.success).toBe(true);
    expect(zen.getBookmarks().length).toBe(5);
    expect(zen.getTrashedBookmarks().length).toBe(0);
  });
});
