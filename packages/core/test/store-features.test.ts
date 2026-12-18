import { describe, expect, it } from 'bun:test';
import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  buildCollectionTree,
  getCollectionDescendantIds,
} from '../src/store/engine.js';
import { openIndexedDbStorageAdapter } from '../src/store/indexeddb-adapter.js';

const createEngine = () =>
  new LocalStoreEngine({ storage: new MemoryStorageAdapter(), deviceId: 'feature-node' });

describe('LocalStoreEngine switching features', () => {
  it('soft-deletes bookmarks into Trash, restores them, and purges permanently', () => {
    const engine = createEngine();
    const b1 = engine.addBookmark({ url: 'https://example.com/one', title: 'One' });
    const b2 = engine.addBookmark({ url: 'https://example.com/two', title: 'Two' });

    expect(engine.deleteBookmark(b1.id)).toBe(true);
    expect(engine.deleteBookmark(b1.id)).toBe(false);
    expect(engine.getBookmarks().map((b) => b.id)).toEqual([b2.id]);
    expect(engine.getTrashedBookmarks().map((b) => b.id)).toEqual([b1.id]);
    expect(engine.getTrashedBookmarks()[0]?.deletedAt).toBeTruthy();

    const restored = engine.restoreBookmark(b1.id);
    expect(restored?.deletedAt).toBeNull();
    expect(engine.getBookmarks().map((b) => b.id).sort()).toEqual([b1.id, b2.id].sort());
    expect(engine.getTrashedBookmarks().length).toBe(0);

    // Restoring an already active bookmark is a no-op that returns it.
    expect(engine.restoreBookmark(b1.id)?.id).toBe(b1.id);

    engine.deleteBookmark(b2.id);
    expect(engine.purgeBookmark(b2.id)).toBe(true);
    expect(engine.getTrashedBookmarks().length).toBe(0);
    expect(engine.restoreBookmark(b2.id)).toBeNull();

    // Purging an active bookmark removes it without leaving it in Trash.
    expect(engine.purgeBookmark(b1.id)).toBe(true);
    expect(engine.getBookmarks().length).toBe(0);
    expect(engine.getTrashedBookmarks().length).toBe(0);
  });

  it('supports bulk update, delete, restore, purge, and emptyTrash', () => {
    const engine = createEngine();
    const col = engine.addCollection('Bulk');
    const a = engine.addBookmark({ url: 'https://a.example', title: 'A' });
    const b = engine.addBookmark({ url: 'https://b.example', title: 'B' });
    const c = engine.addBookmark({ url: 'https://c.example', title: 'C' });

    const updated = engine.bulkUpdateBookmarks([a.id, b.id], {
      isFavorite: true,
      isPinned: true,
      collectionId: col.id,
    });
    expect(updated.length).toBe(2);
    expect(engine.getBookmark(a.id)?.isFavorite).toBe(true);
    expect(engine.getBookmark(b.id)?.isPinned).toBe(true);
    expect(engine.getBookmark(b.id)?.collectionId).toBe(col.id);

    expect(engine.bulkDeleteBookmarks([a.id, b.id, 'missing'])).toBe(2);
    expect(engine.getTrashedBookmarks().length).toBe(2);
    expect(engine.bulkRestoreBookmarks([a.id, 'missing']).length).toBe(1);
    expect(engine.getTrashedBookmarks().map((item) => item.id)).toEqual([b.id]);

    engine.deleteBookmark(c.id);
    expect(engine.emptyTrash()).toBe(2);
    expect(engine.getTrashedBookmarks().length).toBe(0);
    expect(engine.getBookmarks().length).toBe(1);

    engine.deleteBookmark(a.id);
    expect(engine.deleteBookmark(b.id)).toBe(false);
    expect(engine.bulkPurgeBookmarks([a.id, b.id])).toBe(1);
    expect(engine.getBookmarks().length).toBe(0);
  });

  it('preserves imported createdAt timestamps on new bookmarks', () => {
    const engine = createEngine();
    const imported = engine.addBookmark({
      url: 'https://imported.example',
      title: 'Imported',
      createdAt: '2019-05-04T03:02:01.000Z',
    } as Parameters<LocalStoreEngine['addBookmark']>[0]);
    expect(imported.createdAt).toBe('2019-05-04T03:02:01.000Z');
  });

  it('builds nested collections with per-parent uniqueness and cycle guards', () => {
    const engine = createEngine();
    const root = engine.addCollection('Root', '#3b82f6');
    const child = engine.addCollection('Child', undefined, root.id);
    const grandchild = engine.addCollection('Grandchild', undefined, child.id, 'Deep folder');
    const duplicate = engine.addCollection('Child', undefined, root.id);
    const otherParentChild = engine.addCollection('Child', undefined, grandchild.id);
    const orphan = engine.addCollection('Orphan', undefined, 'missing-parent');

    expect(root.parentId).toBeNull();
    expect(child.parentId).toBe(root.id);
    expect(grandchild.parentId).toBe(child.id);
    expect(grandchild.description).toBe('Deep folder');
    expect(grandchild.sortOrder).toBe(0);
    expect(duplicate.id).toBe(child.id);
    expect(otherParentChild.id).not.toBe(child.id);
    expect(orphan.parentId).toBeNull();

    expect(getCollectionDescendantIds(engine.getCollections(), root.id).sort()).toEqual(
      [child.id, grandchild.id, otherParentChild.id].sort(),
    );

    // Reparenting a collection beneath its own descendant is rejected.
    expect(engine.updateCollection(root.id, { parentId: grandchild.id })).toBeNull();
    expect(engine.updateCollection(root.id, { parentId: root.id })).toBeNull();
    expect(engine.updateCollection(root.id, { parentId: 'missing' })).toBeNull();
    expect(engine.updateCollection(child.id, { name: '  Renamed  ', color: '#10b981' })).toMatchObject({
      name: 'Renamed',
      color: '#10b981',
    });

    engine.addBookmark({ url: 'https://deep.example', title: 'Deep', collectionId: grandchild.id });
    engine.addBookmark({ url: 'https://root.example', title: 'Root BM', collectionId: root.id });

    expect(engine.deleteCollection(child.id)).toBe(true);
    expect(engine.getCollections().find((c) => c.id === grandchild.id)?.parentId).toBe(root.id);
    expect(engine.getBookmarks().find((b) => b.title === 'Deep')?.collectionId).toBe(grandchild.id);

    expect(engine.deleteCollection(grandchild.id)).toBe(true);
    expect(engine.getBookmarks().find((b) => b.title === 'Deep')?.collectionId).toBeNull();
  });

  it('builds an ordered collection tree and surfaces orphaned collections at root', () => {
    const engine = createEngine();
    const rootB = engine.addCollection('Beta');
    const rootA = engine.addCollection('Alpha');
    const sub = engine.addCollection('Sub', undefined, rootA.id);
    const savedOrder = engine.getCollections().map((c) => ({ ...c }));
    savedOrder.push({
      id: 'c-orphan',
      name: 'Orphan',
      color: '#3b82f6',
      parentId: 'missing',
      sortOrder: 99,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    const tree = buildCollectionTree(savedOrder);
    expect(tree.map((node) => node.collection.name)).toEqual(['Beta', 'Alpha', 'Orphan']);
    const alphaNode = tree.find((node) => node.collection.id === rootA.id);
    expect(alphaNode?.children.map((node) => node.collection.name)).toEqual(['Sub']);
    expect(alphaNode?.children[0]?.depth).toBe(1);
    expect(rootB.parentId).toBeNull();
    expect(sub.parentId).toBe(rootA.id);
  });

  it('returns null from the IndexedDB adapter when IndexedDB is unavailable', async () => {
    const adapter = await openIndexedDbStorageAdapter({ idbFactory: null });
    expect(adapter).toBeNull();
  });

  it('hydrates, migrates legacy localStorage keys, and persists writes with the IndexedDB adapter', async () => {
    const idbData = new Map<string, string>();
    let storeReady = false;

    const createRequest = <T,>(produce: () => T, track?: () => void) => {
      const req: {
        result: T;
        error: Error | null;
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
      } = {
        result: undefined as unknown as T,
        error: null,
        onsuccess: null,
        onerror: null,
      };
      setTimeout(() => {
        try {
          req.result = produce();
          track?.();
          req.onsuccess?.();
        } catch (err) {
          req.error = err as Error;
          req.onerror?.();
        }
      }, 0);
      return req;
    };

    const fakeIdb = {
      open: () => {
        const req: {
          result: unknown;
          error: Error | null;
          onupgradeneeded: (() => void) | null;
          onsuccess: (() => void) | null;
          onerror: (() => void) | null;
          onblocked: (() => void) | null;
        } = {
          result: undefined,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        setTimeout(() => {
          const db = {
            objectStoreNames: { contains: () => storeReady },
            createObjectStore: () => {
              storeReady = true;
            },
            close: () => {},
            transaction: () => {
              let pending = 0;
              let scheduled = false;
              let tx: {
                oncomplete: (() => void) | null;
                onerror: (() => void) | null;
                onabort: (() => void) | null;
                objectStore: () => Record<string, unknown>;
              };
              const scheduleComplete = () => {
                if (scheduled) return;
                scheduled = true;
                setTimeout(function check() {
                  if (pending > 0) {
                    setTimeout(check, 0);
                    return;
                  }
                  tx.oncomplete?.();
                }, 2);
              };
              tx = {
                oncomplete: null,
                onerror: null,
                onabort: null,
                objectStore: () => ({
                  getAllKeys: () => {
                    pending++;
                    return createRequest(() => [...idbData.keys()], () => {
                      pending--;
                      scheduleComplete();
                    });
                  },
                  getAll: () => {
                    pending++;
                    return createRequest(() => [...idbData.values()], () => {
                      pending--;
                      scheduleComplete();
                    });
                  },
                  put: (value: string, key: string) => {
                    pending++;
                    return createRequest(
                      () => {
                        idbData.set(key, value);
                        return key;
                      },
                      () => {
                        pending--;
                        scheduleComplete();
                      },
                    );
                  },
                  delete: (key: string) => {
                    pending++;
                    return createRequest(
                      () => {
                        idbData.delete(key);
                        return undefined;
                      },
                      () => {
                        pending--;
                        scheduleComplete();
                      },
                    );
                  },
                  clear: () => {
                    pending++;
                    return createRequest(
                      () => {
                        idbData.clear();
                        return undefined;
                      },
                      () => {
                        pending--;
                        scheduleComplete();
                      },
                    );
                  },
                }),
              };
              return tx;
            },
          };
          req.result = db;
          req.onupgradeneeded?.();
          req.onsuccess?.();
        }, 0);
        return req;
      },
    };

    const legacyMap = new Map<string, string>([
      ['tessera_v1_bookmarks', '["legacy-bookmark"]'],
      ['tessera_v1_tags', '[]'],
      ['other_key', 'keep-me'],
    ]);
    const legacyStorage = {
      get length() {
        return legacyMap.size;
      },
      key: (index: number) => [...legacyMap.keys()][index] ?? null,
      getItem: (key: string) => legacyMap.get(key) ?? null,
      removeItem: (key: string) => {
        legacyMap.delete(key);
      },
    };

    const adapter = await openIndexedDbStorageAdapter({
      idbFactory: fakeIdb as unknown as IDBFactory,
      legacyStorage,
    });
    expect(adapter).not.toBeNull();

    // Legacy prefixed keys are migrated into memory + IDB and removed only after commit.
    expect(adapter!.getItem('tessera_v1_bookmarks')).toBe('["legacy-bookmark"]');
    expect(adapter!.getItem('other_key')).toBeNull();
    expect(idbData.get('tessera_v1_bookmarks')).toBe('["legacy-bookmark"]');
    expect(legacyMap.has('tessera_v1_bookmarks')).toBe(false);
    expect(legacyMap.get('other_key')).toBe('keep-me');

    adapter!.setItem('tessera_v1_bookmarks', '["updated"]');
    adapter!.setItem('tessera_v1_collections', '[]');
    expect(adapter!.getItem('tessera_v1_bookmarks')).toBe('["updated"]');
    await adapter!.flush();
    expect(idbData.get('tessera_v1_bookmarks')).toBe('["updated"]');
    expect(idbData.get('tessera_v1_collections')).toBe('[]');

    adapter!.removeItem('tessera_v1_collections');
    await adapter!.flush();
    expect(idbData.has('tessera_v1_collections')).toBe(false);
    adapter!.close();
  });
});
