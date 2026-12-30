import { describe, expect, test } from 'bun:test';
import type { Bookmark, SyncDelta, SyncTransport } from '@tessera/schemas';
import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  RelayHttpTransport,
  SyncEventStream,
  deriveAuthAndEncryptionKeysWithSaltAsync,
  buildAuthKdfSaltString,
  generateMasterKey,
  uint8ArrayToBase64,
  wrapMasterKey,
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

  test('deadLetterDeltas count persists across reload, clears on forceFullPush and logout', async () => {
    const storage = new MemoryStorageAdapter();
    const prefix = `test_dl_${crypto.randomUUID().slice(0, 6)}_`;
    let rejectWith400 = true;

    const makeTransport = (): SyncTransport => ({
      name: 'TestDeadLetter',
      async push(payload) {
        if (rejectWith400) {
          return { success: false, pushedCount: 0, statusCode: 400, error: 'Schema invalid' };
        }
        return {
          success: true,
          pushedCount: payload.deltas.length,
          startSeq: 1,
          endSeq: payload.deltas.length,
          latestSeq: payload.deltas.length,
        };
      },
      async pull(payload) {
        return { success: true, deltas: [], nextCursor: payload.sinceCursor, hasMore: false };
      },
    });

    const engine = new LocalStoreEngine({
      storage,
      prefix,
      deviceId: 'dev-dl-1',
      syncTransport: makeTransport(),
    });
    engine.addBookmark({ url: 'https://dead-letter.example.com', title: 'Dead Letter' });

    const first = await engine.sync(false);
    expect(first.success).toBe(false);
    expect(engine.getPendingDeltasCount()).toBe(0);
    expect(engine.getDeadLetterDeltasCount()).toBe(1);

    // Reloaded engine sees persisted deadLetterCount
    const reloaded = new LocalStoreEngine({
      storage,
      prefix,
      deviceId: 'dev-dl-1',
      syncTransport: makeTransport(),
    });
    expect(reloaded.getDeadLetterDeltasCount()).toBe(1);

    // Normal empty pull keeps deadLetterCount intact
    const normalPull = await reloaded.sync(false);
    expect(normalPull.success).toBe(true);
    expect(reloaded.getDeadLetterDeltasCount()).toBe(1);

    // Successful forceFullPush clears deadLetterCount
    rejectWith400 = false;
    const forced = await reloaded.sync(true);
    expect(forced.success).toBe(true);
    expect(reloaded.getDeadLetterDeltasCount()).toBe(0);

    // Logout clears any deadLetterDeltas
    rejectWith400 = true;
    reloaded.addBookmark({ url: 'https://dead-letter-2.example.com', title: 'Dead Letter 2' });
    await reloaded.sync(false);
    expect(reloaded.getDeadLetterDeltasCount()).toBe(1);
    await reloaded.logoutAccount();
    expect(reloaded.getDeadLetterDeltasCount()).toBe(0);
  });

  test('loginAccount surfaces initialSyncError and re-encrypts guest-key pending bookmarks', async () => {
    const serverKey = generateMasterKey();
    const kdfSalt = 'aabbccdd00112233445566778899aabb';
    const { encKey } = await deriveAuthAndEncryptionKeysWithSaltAsync(
      buildAuthKdfSaltString(kdfSalt, 2),
      'TestPassword!123',
      1000,
    );
    const wrapped = wrapMasterKey(serverKey, encKey);

    let failSync = true;
    const pushedDeltas: SyncDelta[] = [];

    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/api/auth/login/params')) {
        return new Response(JSON.stringify({ kdfSalt, kdfVersion: 2 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (urlStr.endsWith('/api/auth/login')) {
        return new Response(
          JSON.stringify({
            accessToken: 'jwt-123',
            refreshToken: 'ref-123',
            wrappedMasterKey: wrapped.wrappedMasterKey,
            wrappedMasterKeyNonce: wrapped.wrappedMasterKeyNonce,
            user: {
              id: 'u-1',
              email: 'guest@example.com',
              totpEnabled: false,
              createdAt: '2026-01-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.endsWith('/api/sync/push')) {
        if (failSync) {
          return new Response('boom', { status: 502 });
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as { deltas: SyncDelta[] };
        pushedDeltas.push(...body.deltas);
        return new Response(
          JSON.stringify({
            startSeq: 1,
            endSeq: body.deltas.length,
            latestSeq: body.deltas.length,
            accepted: body.deltas.length,
            duplicates: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (urlStr.endsWith('/api/sync/pull')) {
        if (failSync) {
          return new Response('boom', { status: 502 });
        }
        return new Response(
          JSON.stringify({ deltas: [], nextCursor: pushedDeltas.length, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    // 1. Failing initial sync surfaces initialSyncError instead of swallowing it
    const failEngine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: `test_login_err_${crypto.randomUUID().slice(0, 6)}_`,
      deviceId: 'dev-login-err',
      syncServerUrl: 'https://relay.example.com',
      fetchFn: mockFetch,
    });
    const errRes = await failEngine.loginAccount('guest@example.com', 'TestPassword!123', 'Zen', 1000);
    expect(errRes.success).toBe(true);
    expect(errRes.initialSyncError).toBeTruthy();

    // 2. Guest bookmarks encrypted under a random pre-login key are re-encrypted under serverKey on login
    failSync = false;
    const guestEngine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: `test_guest_${crypto.randomUUID().slice(0, 6)}_`,
      deviceId: 'dev-brave-guest',
      syncServerUrl: 'https://relay.example.com',
      fetchFn: mockFetch,
    });
    guestEngine.addBookmark({ url: 'https://guest-bm.example.com', title: 'Created Before Login' });
    const loginRes = await guestEngine.loginAccount('guest@example.com', 'TestPassword!123', 'Brave', 1000);
    expect(loginRes.success).toBe(true);
    expect(loginRes.initialSyncError).toBeUndefined();
    expect(pushedDeltas.length).toBeGreaterThanOrEqual(1);

    // A fresh device with serverKey MUST be able to decrypt the pushed bookmark (no deferredVaultDeltas)
    const freshDevice = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: `test_zen_${crypto.randomUUID().slice(0, 6)}_`,
      deviceId: 'dev-zen-fresh',
      syncTransport: {
        name: 'SharedServer',
        async push() {
          return { success: true, pushedCount: 0 };
        },
        async pull() {
          return {
            success: true,
            deltas: pushedDeltas,
            nextCursor: pushedDeltas.length,
            hasMore: false,
          };
        },
      },
    });
    freshDevice.setMasterKey(uint8ArrayToBase64(serverKey));
    const pullRes = await freshDevice.sync(false);
    expect(pullRes.success).toBe(true);
    expect(freshDevice.getDeferredDeltasCount()).toBe(0);
    expect(freshDevice.getBookmarks().map((b) => b.url)).toContain('https://guest-bm.example.com');
  });

  test('forceFullPush re-emits purgedClocks and purged items never resurrect into Trash on stale tombstones', async () => {
    const sharedKey = generateMasterKey();
    const sharedKeyB64 = uint8ArrayToBase64(sharedKey);
    const serverDeltas: SyncDelta[] = [];

    const makeTransport = () => ({
      name: 'SharedRelay',
      async push(payload: { deltas: SyncDelta[] }) {
        const startSeq = serverDeltas.length + 1;
        serverDeltas.push(...payload.deltas);
        return {
          success: true,
          pushedCount: payload.deltas.length,
          startSeq,
          endSeq: serverDeltas.length,
          latestSeq: serverDeltas.length,
        };
      },
      async pull(payload: { sinceCursor: number }) {
        const slice = serverDeltas.slice(payload.sinceCursor);
        return {
          success: true,
          deltas: slice,
          nextCursor: serverDeltas.length,
          hasMore: false,
        };
      },
    });

    const brave = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: `test_purge_brave_${crypto.randomUUID().slice(0, 6)}_`,
      deviceId: 'dev-brave',
      syncTransport: makeTransport(),
    });
    brave.setMasterKey(sharedKeyB64);

    const added = brave.addBookmark({ url: 'https://trash-test.example.com', title: 'Trash Test' });
    brave.deleteBookmark(added.id);
    // Push soft-delete tombstone BEFORE purging (simulating a peer that saw Trash first).
    await brave.sync(false);
    const softDeleteSnapshot = [...serverDeltas];

    // Brave empties Trash and flushes, then clicks Force Sync to verify purgedClocks are re-emitted.
    brave.emptyTrash();
    expect(brave.getBookmarks().length).toBe(0);
    await brave.sync(false);
    const countAfterNormalSync = serverDeltas.length;
    await brave.sync(true);
    expect(serverDeltas.length).toBeGreaterThan(countAfterNormalSync);

    // Zen pulls the re-emitted deltas and must end with Trash = 0.
    const zen = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: `test_purge_zen_${crypto.randomUUID().slice(0, 6)}_`,
      deviceId: 'dev-zen',
      syncTransport: makeTransport(),
    });
    zen.setMasterKey(sharedKeyB64);
    await zen.sync(false);
    expect(zen.getBookmarks().length).toBe(0);

    // Even replaying the old soft-delete tombstone must NOT resurrect the purged item into Trash.
    serverDeltas.push(...softDeleteSnapshot.filter((d) => d.entityType === 'tombstone'));
    await zen.sync(false);
    expect(zen.getBookmarks().length).toBe(0);
  });
});
