import { describe, expect, it } from 'bun:test';

import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  MutationLog,
  deriveRecordKey,
  buildDeltaAad,
  sealRecord,
} from '../src/index.js';
import type { Bookmark, Collection, SyncDelta } from '@tessera/schemas';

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
    const sealedPatch = sealRecord(
      recordKey,
      patchPayload,
      buildDeltaAad('bookmark_patch', localBookmark.id),
    );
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
    const sealedStale = sealRecord(
      recordKey,
      staleDeletedBookmark,
      buildDeltaAad('tombstone', localBookmark.id),
    );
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

  it('resets syncCursor and hasCompletedInitialPull on local vault wipe so the cloud vault is re-pulled', async () => {
    const { makeTransport } = createRelayPair();
    const devA = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'dev-A',
      syncTransport: makeTransport(),
    });
    devA.setupVault('1234567', 5, 5);
    devA.enableVaultSync('strong-sync-passphrase-1', '1234567');
    await devA.sync();
    expect(devA.getHasCompletedInitialPull()).toBe(true);
    expect(devA.getSyncCursor()).toBeGreaterThan(0);

    // Local wipe must NOT overwrite the cloud vault and must force re-pull.
    const pendingBefore = devA.getPendingDeltasCount();
    devA.wipeVault({ scope: 'local' });
    expect(devA.getVaultConfig().isConfigured).toBe(false);
    expect(devA.getHasCompletedInitialPull()).toBe(false);
    expect(devA.getSyncCursor()).toBe(0);
    expect(devA.getPendingDeltasCount()).toBe(pendingBefore);

    // Next sync re-pulls the untouched cloud vault config cleanly.
    const res = await devA.sync();
    expect(res.success).toBe(true);
    expect(devA.getVaultConfig().isConfigured).toBe(true);
    expect(devA.getHasCompletedInitialPull()).toBe(true);
  });

  it('restores the latest self-device vault_config across [t1, t2] on same page and across pull pages', async () => {
    const relayLog: Array<{ seq: number; delta: SyncDelta }> = [];
    let pageSize = 200;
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
        const slice = relayLog.filter((e) => e.seq > sinceCursor).slice(0, pageSize);
        const nextCursor = slice.length > 0 ? slice[slice.length - 1]!.seq : sinceCursor;
        return {
          success: true,
          deltas: slice.map((e) => e.delta),
          nextCursor,
          hasMore: nextCursor < relayLog.length,
        };
      },
    });

    const devA = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'dev-A',
      syncTransport: makeTransport(),
    });
    devA.setupVault('1111111', 5, 5);
    await devA.sync();
    const firstKeyEnvelope = devA.getVaultConfig().encryptedVaultKeyWithPin;
    expect(firstKeyEnvelope).toBeTruthy();

    // Push a second config (t2) with a different PIN via global wipe + re-setup.
    devA.wipeVault({ scope: 'global' });
    await devA.sync();
    devA.setupVault('2222222', 5, 5);
    await devA.sync();
    const latestKeyEnvelope = devA.getVaultConfig().encryptedVaultKeyWithPin;
    expect(latestKeyEnvelope).toBeTruthy();
    expect(latestKeyEnvelope).not.toBe(firstKeyEnvelope);

    // 1. Same-page re-pull after local wipe must land on t2 (2222222), not stale t1 (1111111).
    pageSize = 200;
    devA.wipeVault({ scope: 'local' });
    await devA.sync();
    expect(devA.getVaultConfig().isConfigured).toBe(true);
    expect(devA.getVaultConfig().encryptedVaultKeyWithPin).toBe(latestKeyEnvelope);

    // 2. Cross-page re-pull (1 delta per page) must also land on t2, not stale t1.
    pageSize = 1;
    devA.wipeVault({ scope: 'local' });
    await devA.sync();
    expect(devA.getVaultConfig().isConfigured).toBe(true);
    expect(devA.getVaultConfig().encryptedVaultKeyWithPin).toBe(latestKeyEnvelope);
  });

  it('preserves newer local fieldClocks during remote tombstone merge and skips pulledCount for stale tombstones', () => {
    const masterKey = new Uint8Array(32).fill(11);
    const createdAt = '2026-12-26T10:00:00.000Z';
    const noteUpdatedAt = '2026-12-26T10:03:00.000Z';
    const deletedAt = '2026-12-26T10:04:00.000Z';

    const localNoteClock = { physical: Date.parse(noteUpdatedAt), logical: 2, deviceId: 'dev-a' };
    const staleNoteClock = { physical: Date.parse(createdAt), logical: 0, deviceId: 'dev-b' };
    const deleteClock = { physical: Date.parse(deletedAt), logical: 1, deviceId: 'dev-b' };

    const localBookmark: Bookmark = {
      id: 'bm-clock-keep',
      url: 'https://clocks.example',
      title: 'Clock Keep',
      description: '',
      notes: 'Newer local note',
      faviconUrl: '',
      previewImageUrl: '',
      tags: [],
      collectionId: null,
      isVault: false,
      isArchived: false,
      isFavorite: false,
      isPinned: false,
      createdAt,
      updatedAt: noteUpdatedAt,
      deletedAt: null,
      versionClock: { 'dev-a': 2 },
      fieldClocks: {
        notes: localNoteClock,
        deletedAt: { physical: Date.parse(createdAt), logical: 0, deviceId: 'dev-a' },
      },
    };

    const incomingTombstoneBookmark: Bookmark = {
      ...localBookmark,
      notes: 'Old remote note',
      updatedAt: deletedAt,
      deletedAt,
      fieldClocks: {
        notes: staleNoteClock,
        deletedAt: deleteClock,
      },
    };

    const sealed = sealRecord(
      deriveRecordKey(masterKey, localBookmark.id),
      incomingTombstoneBookmark,
      buildDeltaAad('tombstone', localBookmark.id),
    );
    const delta: SyncDelta = {
      id: 'd-tomb-merge',
      entityType: 'tombstone',
      entityId: localBookmark.id,
      deviceId: 'dev-b',
      lamportTs: 3,
      vectorClock: { 'dev-b': 3 },
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      createdAt: deletedAt,
    };

    const log = new MutationLog({}, undefined, 'dev-a');
    const reconciled = log.reconcileRemoteDeltas({
      deltas: [delta],
      localBookmarks: [localBookmark],
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'dev-a',
    });

    expect(reconciled.pulledCount).toBe(1);
    const merged = reconciled.updatedBookmarks[0]!;
    expect(merged.deletedAt).toBe(deletedAt);
    expect(merged.notes).toBe('Newer local note');
    expect(merged.fieldClocks?.['notes']).toEqual(localNoteClock);
    expect(merged.fieldClocks?.['deletedAt']).toEqual(deleteClock);

    // Replaying an older tombstone must NOT increment pulledCount.
    const olderTombstone: Bookmark = {
      ...incomingTombstoneBookmark,
      deletedAt: createdAt,
      fieldClocks: {
        deletedAt: { physical: Date.parse(createdAt), logical: 0, deviceId: 'dev-b' },
      },
    };
    const sealedOlder = sealRecord(
      deriveRecordKey(masterKey, localBookmark.id),
      olderTombstone,
      buildDeltaAad('tombstone', localBookmark.id),
    );
    const staleDelta: SyncDelta = {
      ...delta,
      id: 'd-tomb-stale',
      ciphertext: sealedOlder.ciphertext,
      nonce: sealedOlder.nonce,
      createdAt,
    };
    const afterStale = log.reconcileRemoteDeltas({
      deltas: [staleDelta],
      localBookmarks: [merged],
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'dev-a',
    });
    expect(afterStale.pulledCount).toBe(0);
    expect(afterStale.updatedBookmarks[0]?.deletedAt).toBe(deletedAt);
  });

  it('ignores stale collection tombstone deltas when a newer local collection exists', () => {
    const masterKey = new Uint8Array(32).fill(13);
    const newerAt = '2026-12-26T12:00:00.000Z';
    const olderDeleteAt = '2026-12-26T11:00:00.000Z';

    const localCol: Collection = {
      id: 'c-keep',
      name: 'Research',
      color: '#60a5fa',
      description: '',
      parentId: null,
      sortOrder: 0,
      updatedAt: newerAt,
      hlc: { physical: Date.parse(newerAt), logical: 1, deviceId: 'dev-a' },
    };
    const staleDeletedCol: Collection = {
      ...localCol,
      updatedAt: olderDeleteAt,
      hlc: { physical: Date.parse(olderDeleteAt), logical: 0, deviceId: 'dev-b' },
    };
    const sealed = sealRecord(
      deriveRecordKey(masterKey, localCol.id),
      staleDeletedCol,
      buildDeltaAad('tombstone', localCol.id),
    );
    const colDeleteDelta: SyncDelta = {
      id: 'd-col-stale-del',
      entityType: 'tombstone',
      entityId: localCol.id,
      deviceId: 'dev-b',
      lamportTs: 1,
      vectorClock: { 'dev-b': 1 },
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      createdAt: olderDeleteAt,
    };

    const log = new MutationLog({}, undefined, 'dev-a');
    const res = log.reconcileRemoteDeltas({
      deltas: [colDeleteDelta],
      localBookmarks: [],
      localCollections: [localCol],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'dev-a',
    });

    expect(res.pulledCount).toBe(0);
    expect(res.updatedCollections.map((c) => c.id)).toEqual(['c-keep']);
  });

  it('persists collection unlinking through persistBookmarks without leaking unlocked vault plaintext', () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({
      storage,
      prefix: 'tessera_',
      perRecordBookmarks: true,
    });
    engine.setupVault('1234567', 5, 5);

    const col = engine.addCollection('Temp Folder', '#60a5fa');
    const normal = engine.addBookmark({
      url: 'https://normal.example',
      title: 'Normal Item',
      collectionId: col.id,
    });
    const secret = engine.addBookmark({
      url: 'https://ultra-secret.example/token',
      title: 'TOP SECRET VAULT TITLE',
      notes: 'SUPER PRIVATE NOTE',
      collectionId: col.id,
      isVault: true,
    });

    expect(engine.deleteCollection(col.id)).toBe(true);

    // Must never write legacy monolithic bookmarks array containing plaintext vault items.
    expect(storage.getItem('tessera_bookmarks')).toBeNull();

    // Per-record normal bookmark must have collectionId cleared.
    const storedNormal = JSON.parse(storage.getItem(`tessera_bm_${normal.id}`)!) as Bookmark;
    expect(storedNormal.collectionId).toBeNull();

    // Per-record vault bookmark must remain sealed with NO plaintext fields.
    const rawSecret = storage.getItem(`tessera_bm_${secret.id}`)!;
    expect(rawSecret).not.toContain('TOP SECRET VAULT TITLE');
    expect(rawSecret).not.toContain('SUPER PRIVATE NOTE');
    expect(rawSecret).not.toContain('ultra-secret.example');
    const storedSecret = JSON.parse(rawSecret) as { ciphertext?: string; collectionId: string | null };
    expect(storedSecret.ciphertext).toBeTruthy();
    expect(storedSecret.collectionId).toBeNull();

    // Reloading from storage confirms unlinked collectionId persists.
    const reloaded = new LocalStoreEngine({
      storage,
      prefix: 'tessera_',
      perRecordBookmarks: true,
    });
    expect(reloaded.getBookmarks().find((b) => b.id === normal.id)?.collectionId).toBeNull();
    expect(reloaded.unlockVault('1234567').success).toBe(true);
    expect(reloaded.getBookmarks().find((b) => b.id === secret.id)?.collectionId).toBeNull();
    expect(reloaded.getBookmarks().find((b) => b.id === secret.id)?.title).toBe(
      'TOP SECRET VAULT TITLE',
    );
  });
});
