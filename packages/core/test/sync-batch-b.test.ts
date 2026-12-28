import { describe, expect, test } from 'bun:test';
import type { Bookmark, SyncDelta, SyncTransport } from '@tessera/schemas';
import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  RelayHttpTransport,
  SyncEventStream,
  generateMasterKey,
  uint8ArrayToBase64,
} from '../src/index.js';

function makeEngine(options?: {
  syncTransport?: SyncTransport;
  onSnapshotReset?: (info: { snapshotKey?: string; snapshotSeq?: number }) => Promise<void> | void;
}): LocalStoreEngine {
  return new LocalStoreEngine({
    storage: new MemoryStorageAdapter(),
    prefix: `test_${crypto.randomUUID().slice(0, 6)}_`,
    deviceId: 'dev-b-test',
    ...options,
  });
}

describe('Sync Audit Batch B', () => {
  test('B7: SyncEventStream permanently halts on 501/404/405/403 and ignores reconnectNow', async () => {
    for (const status of [403, 404, 405, 501]) {
      let calls = 0;
      const stream = new SyncEventStream({
        getServerUrl: () => 'https://example.com',
        getAuthToken: () => 'tok',
        getCursor: () => 0,
        onSeqAdvanced: () => {},
        fetchFn: (async () => {
          calls++;
          return new Response('nope', { status });
        }) as typeof fetch,
      });
      stream.start();
      await new Promise((r) => setTimeout(r, 25));
      expect(calls).toBe(1);
      stream.reconnectNow();
      await new Promise((r) => setTimeout(r, 25));
      expect(calls).toBe(1);
      stream.stop();
    }
  });

  test('B10: RelayHttpTransport rejects malformed 200 OK push and pull responses', async () => {
    const sampleDelta: SyncDelta = {
      id: 'd-b10',
      entityType: 'bookmark',
      entityId: 'b-b10',
      deviceId: 'dev1',
      lamportTs: 1,
      vectorClock: { dev1: 1 },
      ciphertext: 'ct',
      nonce: 'nn',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const htmlTransport = new RelayHttpTransport(
      'https://relay.example.com',
      (async () => new Response('<html>captive portal</html>', { status: 200 })) as typeof fetch,
    );
    htmlTransport.setAuthToken('tok');
    const pushHtml = await htmlTransport.push({
      deviceId: 'dev1',
      clientCursor: 0,
      deltas: [sampleDelta],
    });
    expect(pushHtml.success).toBe(false);

    const emptyObjTransport = new RelayHttpTransport(
      'https://relay.example.com',
      (async () => new Response(JSON.stringify({}), { status: 200 })) as typeof fetch,
    );
    emptyObjTransport.setAuthToken('tok');
    const pushEmpty = await emptyObjTransport.push({
      deviceId: 'dev1',
      clientCursor: 0,
      deltas: [sampleDelta],
    });
    expect(pushEmpty.success).toBe(false);

    const badPull = await emptyObjTransport.pull({
      deviceId: 'dev1',
      sinceCursor: 0,
      limit: 50,
    });
    expect(badPull.success).toBe(false);
  });

  test('H7: resetRequired snapshot restore continues pulling tail deltas and sets hasCompletedInitialPull', async () => {
    let pullCalls = 0;
    let snapshotCalled = false;

    const engine = makeEngine({
      syncTransport: {
        name: 'TestTailReset',
        async push() {
          return { success: true, pushedCount: 0 };
        },
        async pull(payload) {
          pullCalls++;
          if (pullCalls === 1) {
            return {
              success: true,
              deltas: [],
              nextCursor: 0,
              hasMore: false,
              resetRequired: true,
              snapshotKey: 'snap-1',
              snapshotSeq: 10,
            };
          }
          expect(payload.sinceCursor).toBe(10);
          return {
            success: true,
            deltas: [],
            nextCursor: 12,
            hasMore: false,
          };
        },
      },
      onSnapshotReset: async () => {
        snapshotCalled = true;
      },
    });

    const res = await engine.sync(false);
    expect(res.success).toBe(true);
    expect(snapshotCalled).toBe(true);
    expect(pullCalls).toBe(2);
    expect(engine.getSyncCursor()).toBe(12);
    expect(engine.getHasCompletedInitialPull()).toBe(true);
  });

  test('B9: accountEpoch discards in-flight pull when master key rotates mid-sync', async () => {
    let resolvePull!: () => void;
    const pullGate = new Promise<void>((resolve) => {
      resolvePull = resolve;
    });

    const fakeDelta: SyncDelta = {
      id: 'd-stale',
      entityType: 'bookmark',
      entityId: 'b-stale',
      deviceId: 'other-dev',
      lamportTs: 1,
      vectorClock: { 'other-dev': 1 },
      ciphertext: 'invalid',
      nonce: 'invalid',
      createdAt: new Date().toISOString(),
    };

    const engine = makeEngine({
      syncTransport: {
        name: 'TestEpoch',
        async push() {
          return { success: true, pushedCount: 0 };
        },
        async pull() {
          await pullGate;
          return {
            success: true,
            deltas: [fakeDelta],
            nextCursor: 99,
            hasMore: false,
          };
        },
      },
    });

    const syncPromise = engine.sync(false);
    await new Promise((r) => setTimeout(r, 15));
    engine.setMasterKey(uint8ArrayToBase64(generateMasterKey()));
    resolvePull();

    const res = await syncPromise;
    expect(res.skipped).toBe(true);
    expect(engine.getSyncCursor()).toBe(0);
  });

  test('M: forceFullPush persists generated deltas into pendingDeltas when push fails', async () => {
    const engine = makeEngine({
      syncTransport: {
        name: 'TestOffline',
        async push() {
          return { success: false, pushedCount: 0, error: 'Offline' };
        },
        async pull() {
          return { success: false, deltas: [], nextCursor: 0, error: 'Offline' };
        },
      },
    });
    engine.addBookmark({ url: 'https://persist-me.example.com', title: 'Persist Me' });
    (engine as unknown as { pendingDeltas: SyncDelta[] }).pendingDeltas = [];

    const res = await engine.sync(true);
    expect(res.success).toBe(false);
    expect(engine.getPendingDeltasCount()).toBeGreaterThan(0);
  });

  test('H12: restoreFromPayload never overwrites live vault item with placeholder or active vaultConfig', () => {
    const engine = makeEngine();
    const liveVaultItem: Bookmark = {
      id: 'b-v-live',
      url: 'https://secret.example.com',
      title: 'Live Secret',
      description: '',
      notes: '',
      faviconUrl: '',
      previewImageUrl: '',
      tags: [],
      collectionId: null,
      isVault: true,
      isArchived: false,
      isFavorite: false,
      isPinned: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      deletedAt: null,
      versionClock: { 'dev-b-test': 1 },
      ciphertext: 'real-ct',
      nonce: 'real-nonce',
    } as Bookmark;
    (engine as unknown as { bookmarks: Bookmark[] }).bookmarks = [liveVaultItem];
    (engine as unknown as { vaultConfig: { isConfigured: boolean; enabled: boolean } }).vaultConfig = {
      isConfigured: true,
      enabled: true,
    };

    const res = engine.restoreFromPayload({
      version: 1,
      exportedAt: '2026-01-03T00:00:00.000Z',
      deviceId: 'other',
      masterKey: '',
      bookmarks: [
        {
          ...liveVaultItem,
          url: '',
          title: 'Locked Vault Item',
          ciphertext: 'abc',
          nonce: 'def',
        } as Bookmark,
      ],
      collections: [],
      tags: [],
      tombstones: {},
      vaultConfig: {
        isConfigured: false,
        enabled: false,
        failedAttempts: 0,
        autoLockTimeoutMinutes: 15,
        syncEnabled: false,
        isWiped: false,
      } as unknown as NonNullable<Parameters<LocalStoreEngine['restoreFromPayload']>[0]['vaultConfig']>,
    });

    expect(res.success).toBe(true);
    expect(engine.getBookmarks()[0]?.url).toBe('https://secret.example.com');
    expect(engine.getVaultConfig().isConfigured).toBe(true);
  });
});
