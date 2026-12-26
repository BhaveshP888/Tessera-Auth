import { describe, expect, it } from 'bun:test';

import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  MutationLog,
  deriveRecordKey,
  sealRecord,
} from '../src/index.js';
import type { Bookmark, SyncDelta } from '@tessera/schemas';

function createRelayPair() {
  const relayLog: Array<{ seq: number; delta: SyncDelta }> = [];
  const makeTransport = () => ({
    async push({ deltas }: { deltas: SyncDelta[] }) {
      const startSeq = relayLog.length + 1;
      for (const delta of deltas) {
        relayLog.push({ seq: relayLog.length + 1, delta });
      }
      return {
        success: true,
        startSeq,
        endSeq: relayLog.length,
        latestSeq: relayLog.length,
        accepted: deltas.length,
        duplicates: 0,
      };
    },
    async pull({ sinceCursor }: { sinceCursor: number }) {
      return {
        success: true,
        deltas: relayLog.filter((e) => e.seq > sinceCursor).map((e) => e.delta),
        nextCursor: relayLog.length,
        hasMore: false,
      };
    },
  });
  return { relayLog, makeTransport };
}

function readPersistedVaultBookmark(
  storage: MemoryStorageAdapter,
  id: string,
): { ciphertext: string; nonce: string } {
  const perRecord = storage.getItem(`tessera_bm_${id}`);
  if (perRecord) {
    return JSON.parse(perRecord) as { ciphertext: string; nonce: string };
  }
  const rawList = storage.getItem('tessera_bookmarks');
  if (!rawList) {
    throw new Error('No persisted bookmarks found in storage');
  }
  const list = JSON.parse(rawList) as Array<{ id: string; ciphertext: string; nonce: string }>;
  const found = list.find((item) => item.id === id);
  if (!found) {
    throw new Error(`Bookmark ${id} not found in persisted storage`);
  }
  return found;
}

describe('Next reliability fixes (vault cache key, remote Trash, lock skip)', () => {
  it('re-seals vault ciphertext when title, notes, or tags change within the same millisecond', () => {
    const fixedNow = Date.parse('2026-12-26T12:00:00.000Z');
    const realDateNow = Date.now;
    Date.now = () => fixedNow;

    try {
      const storage = new MemoryStorageAdapter();
      const engine = new LocalStoreEngine({ storage, prefix: 'tessera_' });
      engine.setupVault('1234567', 5, 5);

      const created = engine.addBookmark({
        url: 'https://vault.example/secret',
        title: 'Title One',
        notes: 'Note One',
        tags: ['alpha'],
        isVault: true,
      });
      const env1 = readPersistedVaultBookmark(storage, created.id);

      // Force same updatedAt to guarantee we test cache signature sensitivity,
      // not merely clock advancement.
      const updated = engine.updateBookmark(created.id, {
        title: 'Title Two',
        notes: 'Note Two',
        tags: ['beta'],
      });
      expect(updated).not.toBeNull();
      const env2 = readPersistedVaultBookmark(storage, created.id);
      expect(env2.ciphertext).not.toBe(env1.ciphertext);

      // Verify the cache itself does not return env2 if an in-memory record has
      // the same updatedAt string and altered content fields.
      const engineInternals = engine as unknown as {
        bookmarks: Bookmark[];
        serializeBookmarkForStorage: (b: Bookmark, isUnlocked: boolean) => Record<string, unknown>;
      };
      const modifiedSameTs: Bookmark = {
        ...engineInternals.bookmarks.find((b) => b.id === created.id)!,
        updatedAt: created.updatedAt,
        title: 'Title Three',
        notes: 'Note Three',
        tags: ['gamma'],
      };
      const firstSerialized = engineInternals.serializeBookmarkForStorage(modifiedSameTs, true);
      const secondSerialized = engineInternals.serializeBookmarkForStorage(
        { ...modifiedSameTs, title: 'Title Four', notes: 'Note Four' },
        true,
      );
      expect(secondSerialized['ciphertext']).not.toBe(firstSerialized['ciphertext']);

      // Reload with PIN and confirm latest values persisted cleanly.
      const reloaded = new LocalStoreEngine({ storage, prefix: 'tessera_' });
      const unlockRes = reloaded.unlockVault('1234567');
      expect(unlockRes.success).toBe(true);
      const reloadedBm = reloaded.getBookmarks().find((b) => b.id === created.id);
      expect(reloadedBm?.title).toBe('Title Two');
      expect(reloadedBm?.notes).toBe('Note Two');
      expect(reloadedBm?.tags).toEqual(['beta']);
    } finally {
      Date.now = realDateNow;
    }
  });

  it('keeps remote full soft-deletes in Trash across devices and supports cross-device restore', async () => {
    const { makeTransport } = createRelayPair();
    const devA = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'dev-A',
      syncTransport: makeTransport(),
    });
    const devB = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'dev-B',
      syncTransport: makeTransport(),
    });
    devB.setMasterKey(devA.getMasterKeyBase64());

    const created = devA.addBookmark({ url: 'https://trash.example', title: 'Move to Trash' });
    await devA.sync();
    await devB.sync();
    expect(devB.getBookmarks().length).toBe(1);
    expect(devB.getTrashedBookmarks().length).toBe(0);

    // Delete on A -> must land in Trash on B instead of disappearing permanently.
    devA.deleteBookmark(created.id);
    await devA.sync();
    await devB.sync();
    expect(devB.getBookmarks().length).toBe(0);
    expect(devB.getTrashedBookmarks().length).toBe(1);
    expect(devB.getTrashedBookmarks()[0]?.id).toBe(created.id);
    expect(devB.getTrashedBookmarks()[0]?.deletedAt).toBeTruthy();

    // Restore directly on B -> must propagate back to A.
    const restored = devB.restoreBookmark(created.id);
    expect(restored?.deletedAt).toBeNull();
    await devB.sync();
    await devA.sync();
    expect(devA.getBookmarks().length).toBe(1);
    expect(devA.getTrashedBookmarks().length).toBe(0);
  });

  it('keeps remote bookmark_patch soft-deletes in Trash and ignores stale delete deltas after restore', () => {
    const masterKey = new Uint8Array(32).fill(9);
    const createdAt = '2026-12-26T10:00:00.000Z';
    const deletedAt = '2026-12-26T10:01:00.000Z';
    const restoredAt = '2026-12-26T10:02:00.000Z';

    const localBookmark: Bookmark = {
      id: 'bm-patch-trash',
      url: 'https://patch.example',
      title: 'Patch Trash Item',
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
      createdAt,
      updatedAt: createdAt,
      deletedAt: null,
      versionClock: { 'dev-a': 1 },
      fieldClocks: {
        deletedAt: { physical: Date.parse(createdAt), logical: 0, deviceId: 'dev-a' },
      },
    };

    const patchPayload = {
      kind: 'patch' as const,
      id: localBookmark.id,
      updatedAt: deletedAt,
      fields: { deletedAt },
      fieldClocks: {
        deletedAt: { physical: Date.parse(deletedAt), logical: 1, deviceId: 'dev-b' },
      },
      versionClock: { 'dev-b': 2 },
    };
    const recordKey = deriveRecordKey(masterKey, localBookmark.id);
    const sealedPatch = sealRecord(recordKey, patchPayload);
    const patchDelta: SyncDelta = {
      id: 'd-patch-del',
      entityType: 'bookmark_patch',
      entityId: localBookmark.id,
      deviceId: 'dev-b',
      lamportTs: 2,
      vectorClock: { 'dev-b': 2 },
      ciphertext: sealedPatch.ciphertext,
      nonce: sealedPatch.nonce,
      createdAt: deletedAt,
    };

    const log = new MutationLog({}, undefined, 'dev-a');
    const afterPatch = log.reconcileRemoteDeltas({
      deltas: [patchDelta],
      localBookmarks: [localBookmark],
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'dev-a',
    });

    expect(afterPatch.updatedBookmarks.length).toBe(1);
    expect(afterPatch.updatedBookmarks[0]?.deletedAt).toBe(deletedAt);

    // Now simulate a restored bookmark receiving an older full tombstone delta.
    const restoredBookmark: Bookmark = {
      ...localBookmark,
      updatedAt: restoredAt,
      deletedAt: null,
      fieldClocks: {
        deletedAt: { physical: Date.parse(restoredAt), logical: 1, deviceId: 'dev-a' },
      },
    };
    const staleDeletedBookmark: Bookmark = {
      ...localBookmark,
      updatedAt: deletedAt,
      deletedAt,
      fieldClocks: {
        deletedAt: { physical: Date.parse(deletedAt), logical: 0, deviceId: 'dev-b' },
      },
    };
    const sealedStale = sealRecord(recordKey, staleDeletedBookmark);
    const staleDelta: SyncDelta = {
      id: 'd-stale-del',
      entityType: 'tombstone',
      entityId: localBookmark.id,
      deviceId: 'dev-b',
      lamportTs: 1,
      vectorClock: { 'dev-b': 1 },
      ciphertext: sealedStale.ciphertext,
      nonce: sealedStale.nonce,
      createdAt: deletedAt,
    };

    const logRestored = new MutationLog({}, undefined, 'dev-a');
    const afterStale = logRestored.reconcileRemoteDeltas({
      deltas: [staleDelta],
      localBookmarks: [restoredBookmark],
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'dev-a',
    });

    expect(afterStale.updatedBookmarks.length).toBe(1);
    expect(afterStale.updatedBookmarks[0]?.deletedAt).toBeNull();
  });

  it('returns skipped reason lock_busy on Web Lock contention and already_syncing when overlapping', async () => {
    const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        locks: {
          async request(
            _name: string,
            _options: unknown,
            callback: (lock: object | null) => Promise<void>,
          ) {
            // Simulate another tab holding the sync lock.
            await callback(null);
          },
        },
      },
    });

    try {
      const storage = new MemoryStorageAdapter();
      const engine = new LocalStoreEngine({ storage });
      const res = await engine.sync();
      expect(res.success).toBe(false);
      expect(res.skipped).toBe(true);
      expect(res.reason).toBe('lock_busy');
      expect(res.pulledCount).toBe(0);
      expect(res.pushedCount).toBe(0);
    } finally {
      if (originalNavigatorDescriptor) {
        Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>)['navigator'];
      }
    }

    // Verify overlapping in-tab sync reports already_syncing.
    let releasePull!: () => void;
    const blockingPull = new Promise<void>((resolve) => {
      releasePull = resolve;
    });
    const slowEngine = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      syncTransport: {
        async push() {
          return { success: true, startSeq: 0, endSeq: 0, latestSeq: 0, accepted: 0, duplicates: 0 };
        },
        async pull() {
          await blockingPull;
          return { success: true, deltas: [], nextCursor: 0, hasMore: false };
        },
      },
    });

    const first = slowEngine.sync();
    const second = await slowEngine.sync();
    expect(second.success).toBe(false);
    expect(second.skipped).toBe(true);
    expect(second.reason).toBe('already_syncing');

    releasePull();
    const firstResult = await first;
    expect(firstResult.success).toBe(true);
  });
});
