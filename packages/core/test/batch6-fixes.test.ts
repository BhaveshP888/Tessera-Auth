import { describe, expect, it } from 'bun:test';

import { buildCollectionTree, LocalStoreEngine, type IStorageAdapter } from '../src/store/engine.js';
import { MutationLog } from '../src/store/mutation-log.js';

import type { Collection } from '@tessera/schemas';

class MemoryStorage implements IStorageAdapter {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

describe('Batch 6 polish — H18 & H19', () => {
  it('H18: retains HLC locally on vaultConfig after setupVault and stamps HLC on collection tombstones', () => {
    const storage = new MemoryStorage();
    const engine = new LocalStoreEngine({ storage });
    engine.setupVault('1234567');

    const storedConfig = JSON.parse(storage.getItem('tessera_v1_vaultConfig') ?? '{}') as {
      hlc?: { physical: number; logical: number; deviceId: string };
      updatedAt?: string;
    };
    expect(storedConfig.hlc).toBeDefined();
    expect(storedConfig.hlc?.physical).toBeGreaterThan(0);
    expect(storedConfig.updatedAt).toBeTruthy();

    const col = engine.addCollection('Work');
    expect(engine.deleteCollection(col.id)).toBe(true);
    const tombstoneClocks = JSON.parse(storage.getItem('tessera_v1_deletedTombstoneClocks') ?? '{}') as Record<
      string,
      { physical: number }
    >;
    expect(tombstoneClocks[col.id]?.physical).toBeGreaterThan(0);
  });

  it('H19: buildCollectionTree surfaces cyclic collections instead of hiding them', () => {
    const now = new Date().toISOString();
    const cyclic: Collection[] = [
      { id: 'c-a', name: 'Alpha', color: '#fff', parentId: 'c-b', sortOrder: 0, createdAt: now, updatedAt: now },
      { id: 'c-b', name: 'Beta', color: '#fff', parentId: 'c-a', sortOrder: 1, createdAt: now, updatedAt: now },
    ];
    const tree = buildCollectionTree(cyclic);
    const seenIds = new Set<string>();
    const walk = (nodes: typeof tree): void => {
      for (const n of nodes) {
        seenIds.add(n.collection.id);
        walk(n.children);
      }
    };
    walk(tree);
    expect(seenIds.has('c-a')).toBe(true);
    expect(seenIds.has('c-b')).toBe(true);
  });

  it('H19: remote collection tombstone deletes strictly by id, not concurrent same-name sibling', () => {
    const masterKey = new Uint8Array(32).fill(7);
    const log = new MutationLog();
    const now = new Date().toISOString();
    const col1: Collection = { id: 'c-1', name: 'Notes', color: '#fff', parentId: null, sortOrder: 0, createdAt: now, updatedAt: now };
    const col2: Collection = { id: 'c-2', name: 'Notes', color: '#000', parentId: null, sortOrder: 1, createdAt: now, updatedAt: now };

    const deleteDelta = log.recordCollectionMutation({
      collection: col1,
      masterKey,
      deviceId: 'dev-remote',
      isDeleted: true,
    });

    const receiver = new MutationLog();
    const result = receiver.reconcileRemoteDeltas({
      deltas: [deleteDelta],
      localBookmarks: [],
      localCollections: [col1, col2],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'dev-local',
    });

    expect(result.updatedCollections.map((c) => c.id)).toEqual(['c-2']);
  });
});
