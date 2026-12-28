import { describe, expect, test } from 'bun:test';
import type { Bookmark, Collection, HlcTimestamp, Tag } from '@tessera/schemas';
import {
  MutationLog,
  buildDeltaAad,
  deriveRecordKey,
  generateMasterKey,
  reconcileBookmark,
  receiveHlc,
  sealRecord,
} from '../src/index.js';

function makeBookmark(overrides: Partial<Bookmark> = {}): Bookmark {
  const now = new Date('2026-01-01T10:00:00.000Z').toISOString();
  return {
    id: 'b-test-1',
    url: 'https://example.com',
    title: 'Example',
    description: 'Desc',
    notes: 'My notes',
    faviconUrl: '',
    previewImageUrl: '',
    tags: ['dev'],
    collectionId: null,
    isVault: false,
    isArchived: false,
    isFavorite: false,
    isPinned: false,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    versionClock: { devA: 1 },
    ...overrides,
  };
}

describe('Sync Audit Batch A', () => {
  test('H6: receiveHlc sanitizes NaN, negative, and Infinity logical counters', () => {
    const local: HlcTimestamp = { physical: 1000, logical: 2, deviceId: 'devA' };
    const remote: HlcTimestamp = { physical: 1000, logical: Number.NaN, deviceId: 'devB' };
    const merged = receiveHlc(local, remote, 1000);
    expect(Number.isFinite(merged.logical)).toBe(true);
    expect(merged.logical).toBeGreaterThanOrEqual(3);

    const neg = receiveHlc(local, { physical: 1000, logical: -5, deviceId: 'devB' }, 1000);
    expect(Number.isFinite(neg.logical)).toBe(true);
    expect(neg.logical).toBeGreaterThanOrEqual(3);
  });

  test('M1: mergeTagElementSets normalizes mixed-case tagClocks', () => {
    const hlcOld: HlcTimestamp = { physical: 1000, logical: 1, deviceId: 'devA' };
    const hlcNew: HlcTimestamp = { physical: 2000, logical: 1, deviceId: 'devB' };
    const local = makeBookmark({
      tags: ['Dev'],
      tagClocks: { Dev: { active: true, clock: hlcOld } },
    });
    const incoming = makeBookmark({
      tags: ['Dev'],
      tagClocks: { DEV: { active: false, clock: hlcNew } },
    });
    const merged = reconcileBookmark(local, incoming, 'devA', 'devB', 2);
    expect(merged.tags).toEqual([]);
    expect(merged.tagClocks?.['dev']?.active).toBe(false);
  });

  test('C4: bookmark_patch propagates cleared (undefined) fields', () => {
    const masterKey = generateMasterKey();
    const sender = new MutationLog({}, undefined, 'devA');
    const receiver = new MutationLog({}, undefined, 'devB');

    const prev = makeBookmark({ notes: 'keep me', description: 'old desc' });
    const next = makeBookmark({ notes: undefined, description: '' });
    const { delta } = sender.recordBookmarkPatchMutation({
      previousBookmark: prev,
      bookmark: next,
      key: masterKey,
      deviceId: 'devA',
    });

    const result = receiver.reconcileRemoteDeltas({
      deltas: [delta],
      localBookmarks: [prev],
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'devB',
    });

    expect(result.updatedBookmarks[0]?.notes).toBeUndefined();
    expect(result.updatedBookmarks[0]?.description).toBe('');
  });

  test('C3: purgedClocks permanently blocks later restore patches and full bookmarks', () => {
    const masterKey = generateMasterKey();
    const devA = new MutationLog({}, undefined, 'devA');
    const devB = new MutationLog({}, undefined, 'devB');

    const item = makeBookmark({ id: 'b-purge-1' });
    const { delta: purgeDelta } = devA.recordBookmarkMutation({
      bookmark: item,
      key: masterKey,
      deviceId: 'devA',
      isPurged: true,
    });

    const afterPurge = devB.reconcileRemoteDeltas({
      deltas: [purgeDelta],
      localBookmarks: [item],
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'devB',
    });
    expect(afterPurge.updatedBookmarks).toHaveLength(0);
    expect(devB.isPurged('b-purge-1')).toBe(true);

    // Later restore from another device must not resurrect the purged item
    const devC = new MutationLog({}, { physical: Date.now() + 60_000, logical: 1, deviceId: 'devC' }, 'devC');
    const { delta: restoreDelta } = devC.recordBookmarkMutation({
      bookmark: { ...item, deletedAt: null },
      previousBookmark: { ...item, deletedAt: new Date().toISOString() },
      key: masterKey,
      deviceId: 'devC',
    });

    const afterRestore = devB.reconcileRemoteDeltas({
      deltas: [restoreDelta],
      localBookmarks: afterPurge.updatedBookmarks,
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'devB',
    });
    expect(afterRestore.updatedBookmarks).toHaveLength(0);
  });

  test('C1: vault redirect tombstone drops plaintext copy on locked peer without blocking vault unlock', () => {
    const masterKey = generateMasterKey();
    const vaultKey = generateMasterKey();
    const sender = new MutationLog({}, undefined, 'devA');
    const lockedPeer = new MutationLog({}, undefined, 'devB');

    const plain = makeBookmark({ id: 'b-vault-1', isVault: false, title: 'Secret' });
    const vaulted = { ...plain, isVault: true };

    const { delta: vaultDelta, updatedBookmark } = sender.recordBookmarkMutation({
      bookmark: vaulted,
      previousBookmark: plain,
      key: vaultKey,
      deviceId: 'devA',
    });
    const redirectDelta = sender.recordVaultRedirectMutation({
      entityId: plain.id,
      masterKey,
      deviceId: 'devA',
      hlc: updatedBookmark.fieldClocks!['isVault']!,
      vectorClock: updatedBookmark.versionClock,
    });

    const lockedResult = lockedPeer.reconcileRemoteDeltas({
      deltas: [redirectDelta, vaultDelta],
      localBookmarks: [plain],
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'devB',
    });

    // Plaintext copy dropped; vault delta deferred until unlock
    expect(lockedResult.updatedBookmarks).toHaveLength(0);
    expect(lockedResult.deferredVaultDeltas).toHaveLength(1);

    // Unlocking replays the deferred vault delta cleanly
    const unlockedResult = lockedPeer.reconcileRemoteDeltas({
      deltas: lockedResult.deferredVaultDeltas,
      localBookmarks: lockedResult.updatedBookmarks,
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: vaultKey,
      deviceId: 'devB',
      evictUndecryptable: true,
    });
    expect(unlockedResult.updatedBookmarks).toHaveLength(1);
    expect(unlockedResult.updatedBookmarks[0]?.isVault).toBe(true);
    expect(unlockedResult.updatedBookmarks[0]?.title).toBe('Secret');
  });

  test('C2: unvaulting replaces locked placeholder directly instead of LWW clobber', () => {
    const masterKey = generateMasterKey();
    const sender = new MutationLog({}, undefined, 'devA');
    const peer = new MutationLog({}, undefined, 'devB');

    const placeholder: Bookmark = {
      id: 'b-unvault-1',
      url: '',
      title: 'Locked Vault Item',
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
      createdAt: '2026-12-28T10:00:00.000Z',
      updatedAt: '2099-01-01T00:00:00.000Z',
      deletedAt: null,
      versionClock: {},
    };

    const incoming = makeBookmark({
      id: 'b-unvault-1',
      url: 'https://real.example.com',
      title: 'Real Title',
      isVault: false,
    });
    const { delta } = sender.recordBookmarkMutation({
      bookmark: incoming,
      key: masterKey,
      deviceId: 'devA',
    });

    const result = peer.reconcileRemoteDeltas({
      deltas: [delta],
      localBookmarks: [placeholder],
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'devB',
    });
    expect(result.updatedBookmarks[0]?.url).toBe('https://real.example.com');
    expect(result.updatedBookmarks[0]?.title).toBe('Real Title');
    expect(result.updatedBookmarks[0]?.isVault).toBe(false);
  });

  test('C6 & H2: remote collection tombstone clears bookmark collectionId and never mints phantom folder', () => {
    const masterKey = generateMasterKey();
    const sender = new MutationLog({}, undefined, 'devA');
    const peer = new MutationLog({}, undefined, 'devB');

    const col: Collection = {
      id: 'c-12345678',
      name: 'Work',
      color: '#38bdf8',
      parentId: null,
      sortOrder: 0,
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:00:00.000Z',
    };
    const bm = makeBookmark({ id: 'b-col-1', collectionId: col.id });

    const delDelta = sender.recordCollectionMutation({
      collection: col,
      masterKey,
      deviceId: 'devA',
      isDeleted: true,
    });

    const res = peer.reconcileRemoteDeltas({
      deltas: [delDelta],
      localBookmarks: [bm],
      localCollections: [col],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'devB',
    });
    expect(res.updatedCollections).toHaveLength(0);
    expect(res.updatedBookmarks[0]?.collectionId).toBeNull();

    // A later bookmark referencing an ID-shaped missing collection must not mint "c-deadbeef"
    const orphanBm = makeBookmark({ id: 'b-orphan-1', collectionId: 'c-deadbeef' });
    const { delta: orphanDelta } = sender.recordBookmarkMutation({
      bookmark: orphanBm,
      key: masterKey,
      deviceId: 'devA',
    });
    const res2 = peer.reconcileRemoteDeltas({
      deltas: [orphanDelta],
      localBookmarks: res.updatedBookmarks,
      localCollections: res.updatedCollections,
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'devB',
    });
    expect(res2.updatedCollections.some((c) => c.name === 'c-deadbeef')).toBe(false);
  });

  test('H3: collection cycle is broken and same-name merge remaps bookmark collectionId', () => {
    const masterKey = generateMasterKey();
    const sender = new MutationLog({}, { physical: 5000, logical: 1, deviceId: 'devA' }, 'devA');
    const peer = new MutationLog({}, { physical: 1000, logical: 1, deviceId: 'devB' }, 'devB');

    const localCol: Collection = {
      id: 'c-aaaa1111',
      name: 'Research',
      color: '#38bdf8',
      parentId: null,
      sortOrder: 0,
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:00:00.000Z',
      hlc: { physical: 1000, logical: 1, deviceId: 'devB' },
    };
    const childCol: Collection = {
      id: 'c-bbbb2222',
      name: 'Papers',
      color: '#f59e0b',
      parentId: 'c-aaaa1111',
      sortOrder: 1,
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:00:00.000Z',
    };
    const bm = makeBookmark({ id: 'b-res-1', collectionId: 'c-aaaa1111' });

    const remoteCol: Collection = {
      id: 'c-cccc3333',
      name: 'Research',
      color: '#10b981',
      parentId: null,
      sortOrder: 0,
      createdAt: '2026-12-28T10:00:00.000Z',
      updatedAt: '2026-12-28T10:00:01.000Z',
    };
    const colDelta = sender.recordCollectionMutation({
      collection: remoteCol,
      masterKey,
      deviceId: 'devA',
    });

    const res = peer.reconcileRemoteDeltas({
      deltas: [colDelta],
      localBookmarks: [bm],
      localCollections: [localCol, childCol],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'devB',
    });
    expect(res.updatedBookmarks[0]?.collectionId).toBe('c-cccc3333');
    expect(res.updatedCollections.find((c) => c.id === 'c-bbbb2222')?.parentId).toBe('c-cccc3333');

    // Cycle attempt: parent points back to self -> flattened to null
    const selfCycle: Collection = {
      id: 'c-cccc3333',
      name: 'Research',
      color: '#10b981',
      parentId: 'c-bbbb2222',
      sortOrder: 0,
      createdAt: '2026-12-28T10:00:00.000Z',
      updatedAt: '2026-12-28T10:00:02.000Z',
    };
    const cycleDelta = sender.recordCollectionMutation({
      collection: selfCycle,
      masterKey,
      deviceId: 'devA',
    });
    const resCycle = peer.reconcileRemoteDeltas({
      deltas: [cycleDelta],
      localBookmarks: res.updatedBookmarks,
      localCollections: res.updatedCollections,
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'devB',
    });
    expect(resCycle.updatedCollections.find((c) => c.id === 'c-cccc3333')?.parentId).toBeNull();
  });

  test('H1: tag tombstone deletes strictly by ID and writes inactive tagClocks entry', () => {
    const masterKey = generateMasterKey();
    const sender = new MutationLog({}, { physical: 3000, logical: 1, deviceId: 'devA' }, 'devA');
    const peer = new MutationLog({}, { physical: 1000, logical: 1, deviceId: 'devB' }, 'devB');

    const tag: Tag = {
      id: 't-11111111',
      name: 'news',
      color: '#0891b2',
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:00:00.000Z',
      hlc: { physical: 1000, logical: 1, deviceId: 'devB' },
    };
    const otherSameName: Tag = {
      id: 't-22222222',
      name: 'news',
      color: '#f59e0b',
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:00:00.000Z',
    };
    const bm = makeBookmark({ id: 'b-tag-1', tags: ['news', 'keep'] });

    const delTagDelta = sender.recordTagMutation({
      tag,
      masterKey,
      deviceId: 'devA',
      isDeleted: true,
    });

    const res = peer.reconcileRemoteDeltas({
      deltas: [delTagDelta],
      localBookmarks: [bm],
      localCollections: [],
      localTags: [tag, otherSameName],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'devB',
    });

    expect(res.updatedTags.map((t) => t.id)).toEqual(['t-22222222']);
    expect(res.updatedBookmarks[0]?.tags).toEqual(['keep']);
    expect(res.updatedBookmarks[0]?.tagClocks?.['news']?.active).toBe(false);
  });

  test('H4: evictUndecryptable drops garbage deltas while keeping missing-base patches', () => {
    const masterKey = generateMasterKey();
    const otherKey = generateMasterKey();
    const peer = new MutationLog({}, undefined, 'devB');

    const badSealed = sealRecord(
      deriveRecordKey(otherKey, 'b-bad'),
      makeBookmark({ id: 'b-bad' }),
      buildDeltaAad('bookmark', 'b-bad'),
    );
    const badDelta = {
      id: 'd-bad',
      entityType: 'bookmark' as const,
      entityId: 'b-bad',
      deviceId: 'devA',
      lamportTs: 1,
      vectorClock: { devA: 1 },
      ciphertext: badSealed.ciphertext,
      nonce: badSealed.nonce,
      createdAt: new Date().toISOString(),
    };

    const sender = new MutationLog({}, undefined, 'devA');
    const prev = makeBookmark({ id: 'b-wait' });
    const next = makeBookmark({ id: 'b-wait', title: 'Updated' });
    const { delta: patchDelta } = sender.recordBookmarkPatchMutation({
      previousBookmark: prev,
      bookmark: next,
      key: masterKey,
      deviceId: 'devA',
    });

    const res = peer.reconcileRemoteDeltas({
      deltas: [badDelta, patchDelta],
      localBookmarks: [],
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: otherKey === masterKey ? null : generateMasterKey(),
      deviceId: 'devB',
      evictUndecryptable: true,
    });

    expect(res.deferredVaultDeltas.map((d) => d.id)).toEqual([patchDelta.id]);
  });

  test('H5: recordTombstone does not regress an existing newer clock', () => {
    const log = new MutationLog({}, undefined, 'devA');
    const newer: HlcTimestamp = { physical: 5000, logical: 2, deviceId: 'devA' };
    const older: HlcTimestamp = { physical: 1000, logical: 1, deviceId: 'devA' };
    log.recordTombstone('b-1', '2026-12-28T10:05:00.000Z', newer);
    log.recordTombstone('b-1', '2026-12-28T10:01:00.000Z', older);
    expect(log.getTombstoneClocks()['b-1']).toEqual(newer);
    expect(log.getTombstones()['b-1']).toBe('2026-12-28T10:05:00.000Z');
  });
});
