import { describe, expect, it } from 'bun:test';
import type { Bookmark } from '@tessera/schemas';
import {
  compareHlc,
  compareVectorClocks,
  createHlc,
  createVectorClock,
  incrementVectorClock,
  mergeVectorClocks,
  receiveHlc,
  reconcileBookmark,
  resolveFieldLWW,
  tickHlc,
} from '../src/sync/index.js';
import { LocalStoreEngine, MemoryStorageAdapter } from '../src/store/engine.js';

describe('Sync & Vector Clocks', () => {
  it('increments and tracks causality across devices', () => {
    let clockA = createVectorClock();
    clockA = incrementVectorClock(clockA, 'device-A'); // { A: 1 }

    let clockB = { ...clockA };
    clockB = incrementVectorClock(clockB, 'device-B'); // { A: 1, B: 1 }

    expect(compareVectorClocks(clockB, clockA)).toBe('AFTER');
    expect(compareVectorClocks(clockA, clockB)).toBe('BEFORE');

    // Concurrent branch
    let clockC = incrementVectorClock(clockA, 'device-C'); // { A: 1, C: 1 }
    expect(compareVectorClocks(clockB, clockC)).toBe('CONCURRENT');

    // Merged clock
    const merged = mergeVectorClocks(clockB, clockC);
    expect(merged).toEqual({ 'device-A': 1, 'device-B': 1, 'device-C': 1 });
  });

  it('resolves LWW fields with higher timestamp or tie breaker', () => {
    const currentMeta = { lamportTs: 10, deviceId: 'dev-1' };
    const incomingNewer = { lamportTs: 11, deviceId: 'dev-2' };
    const incomingOlder = { lamportTs: 9, deviceId: 'dev-2' };

    const winRes = resolveFieldLWW('old', currentMeta, 'new', incomingNewer);
    expect(winRes.value).toBe('new');
    expect(winRes.changed).toBe(true);

    const loseRes = resolveFieldLWW('old', currentMeta, 'new', incomingOlder);
    expect(loseRes.value).toBe('old');
    expect(loseRes.changed).toBe(false);
  });

  it('reconciles bookmarks and merges tags union and vector clocks', () => {
    const local: Bookmark = {
      id: 'b-1',
      url: 'https://example.com',
      title: 'Local Title',
      description: 'Local desc',
      notes: '',
      faviconUrl: '',
      previewImageUrl: '',
      tags: ['local-tag', 'shared-tag'],
      collectionId: null,
      isArchived: false,
      isFavorite: false,
      isPinned: false,
      createdAt: '2026-08-16T10:00:00Z',
      updatedAt: '2026-08-16T10:00:00Z',
      deletedAt: null,
      versionClock: { 'dev-A': 1 },
    };

    const incoming: Bookmark = {
      ...local,
      title: 'Updated Incoming Title',
      tags: ['incoming-tag', 'shared-tag'],
      updatedAt: '2026-08-16T10:05:00Z',
      versionClock: { 'dev-B': 2 },
    };

    const reconciled = reconcileBookmark(local, incoming, 'dev-A', 'dev-B', 2);
    expect(reconciled.title).toBe('Updated Incoming Title');
    expect(reconciled.tags).toContain('local-tag');
    expect(reconciled.tags).toContain('incoming-tag');
    expect(reconciled.tags).toContain('shared-tag');
    expect(reconciled.versionClock).toEqual({ 'dev-A': 1, 'dev-B': 2 });
  });

  it('orders Hybrid Logical Clocks deterministically under clock skew and same-ms bursts', () => {
    let a = createHlc('dev-A', 1000);
    a = tickHlc(a, 1000); // logical 1
    a = tickHlc(a, 900);  // clock jumped backward -> physical stays 1000, logical 2
    expect(a.physical).toBe(1000);
    expect(a.logical).toBe(2);

    const b = createHlc('dev-B', 5000); // skewed ahead
    const merged = receiveHlc(a, b, 1000);
    expect(merged.physical).toBe(5000);
    expect(merged.logical).toBe(1);
    expect(compareHlc(merged, a)).toBe(1);
    expect(compareHlc(merged, b)).toBe(1);
    // Same physical & logical tie-breaks lexicographically by deviceId
    expect(
      compareHlc(
        { physical: 2000, logical: 0, deviceId: 'dev-B' },
        { physical: 2000, logical: 0, deviceId: 'dev-A' },
      ),
    ).toBe(1);
  });

  it('merges concurrent field edits, preserves tag removals, and restores from Trash across devices', async () => {
    const relayLog: Array<{ seq: number; delta: any }> = [];
    const makeTransport = () => ({
      async push({ deltas }: { deltas: any[] }) {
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

    const devA = new LocalStoreEngine({ storage: new MemoryStorageAdapter(), deviceId: 'dev-A', syncTransport: makeTransport() });
    const devB = new LocalStoreEngine({ storage: new MemoryStorageAdapter(), deviceId: 'dev-B', syncTransport: makeTransport() });
    devB.setMasterKey(devA.getMasterKeyBase64());

    // Initial shared bookmark with 2 tags
    const created = devA.addBookmark({ url: 'https://example.dev', title: 'Initial', tags: ['keep', 'remove-me'] });
    await devA.sync();
    await devB.sync();

    // Concurrent edits to DIFFERENT fields + tag removal on A + note edit on B
    devA.updateBookmark(created.id, { isPinned: true, tags: ['keep'] });
    devB.updateBookmark(created.id, { notes: 'Concurrent note edit', tags: ['keep', 'remove-me', 'added-on-b'] });
    await devA.sync();
    await devB.sync();
    await devA.sync();

    const aAfter = devA.getBookmarks().find((b) => b.id === created.id)!;
    const bAfter = devB.getBookmarks().find((b) => b.id === created.id)!;
    expect(aAfter.isPinned).toBe(true);
    expect(bAfter.isPinned).toBe(true);
    expect(aAfter.notes).toBe('Concurrent note edit');
    expect(bAfter.notes).toBe('Concurrent note edit');
    expect(aAfter.tags).toContain('keep');
    expect(aAfter.tags).toContain('added-on-b');
    expect(aAfter.tags).not.toContain('remove-me');
    expect(bAfter.tags).toEqual(aAfter.tags);

    // Trash + Restore converges cleanly (no stuck deletedAt)
    devA.deleteBookmark(created.id);
    await devA.sync();
    await devB.sync();
    expect(devB.getBookmarks().length).toBe(0);

    devA.restoreBookmark(created.id);
    await devA.sync();
    await devB.sync();
    expect(devB.getBookmarks().length).toBe(1);
    expect(devB.getBookmarks()[0]!.deletedAt).toBeNull();
  });
});
