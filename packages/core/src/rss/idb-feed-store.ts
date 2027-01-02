import type { CachedFeedItem, FeedFetchMeta } from '@tessera/schemas';

/**
 * Dedicated local IndexedDB store for ephemeral RSS/Atom entries and HTTP polling metadata.
 * Intentionally separated from `tessera_v1_*` sync storage and `tessera_archives_v1` so
 * feed articles never touch Postgres, E2EE sync deltas, or app-boot JSON parsing.
 */
export interface IFeedItemStore {
  getItemsByFeed(feedId: string): Promise<CachedFeedItem[]>;
  getAllItems(): Promise<CachedFeedItem[]>;
  replaceFeedItems(feedId: string, items: CachedFeedItem[]): Promise<void>;
  replaceAllItems(items: CachedFeedItem[]): Promise<void>;
  deleteFeed(feedId: string): Promise<void>;
  getMeta(feedId: string): Promise<FeedFetchMeta | null>;
  setMeta(meta: FeedFetchMeta): Promise<void>;
  clear(): Promise<void>;
}

const RSS_DB_NAME = 'tessera_rss_v1';
const RSS_ITEMS_STORE = 'items';
const RSS_META_STORE = 'meta';
const RSS_DB_VERSION = 1;

export class MemoryFeedItemStore implements IFeedItemStore {
  private items = new Map<string, CachedFeedItem>();
  private meta = new Map<string, FeedFetchMeta>();

  private keyOf(feedId: string, entryKey: string): string {
    return `${feedId}\0${entryKey}`;
  }

  public async getItemsByFeed(feedId: string): Promise<CachedFeedItem[]> {
    const out: CachedFeedItem[] = [];
    for (const item of this.items.values()) {
      if (item.feedId === feedId) out.push({ ...item });
    }
    return out;
  }

  public async getAllItems(): Promise<CachedFeedItem[]> {
    return Array.from(this.items.values(), (item) => ({ ...item }));
  }

  public async replaceFeedItems(feedId: string, items: CachedFeedItem[]): Promise<void> {
    for (const key of Array.from(this.items.keys())) {
      if (key.startsWith(`${feedId}\0`)) this.items.delete(key);
    }
    for (const item of items) {
      this.items.set(this.keyOf(feedId, item.entryKey), { ...item, feedId });
    }
  }

  public async replaceAllItems(items: CachedFeedItem[]): Promise<void> {
    this.items.clear();
    for (const item of items) {
      this.items.set(this.keyOf(item.feedId, item.entryKey), { ...item });
    }
  }

  public async deleteFeed(feedId: string): Promise<void> {
    for (const key of Array.from(this.items.keys())) {
      if (key.startsWith(`${feedId}\0`)) this.items.delete(key);
    }
    this.meta.delete(feedId);
  }

  public async getMeta(feedId: string): Promise<FeedFetchMeta | null> {
    const found = this.meta.get(feedId);
    return found ? { ...found } : null;
  }

  public async setMeta(meta: FeedFetchMeta): Promise<void> {
    this.meta.set(meta.feedId, { ...meta });
  }

  public async clear(): Promise<void> {
    this.items.clear();
    this.meta.clear();
  }
}

let cachedRssDbPromise: Promise<IDBDatabase> | null = null;

function openRssDb(): Promise<IDBDatabase> {
  if (cachedRssDbPromise) return cachedRssDbPromise;
  cachedRssDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment.'));
      return;
    }
    const request = indexedDB.open(RSS_DB_NAME, RSS_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(RSS_ITEMS_STORE)) {
        const itemsStore = db.createObjectStore(RSS_ITEMS_STORE, {
          keyPath: ['feedId', 'entryKey'],
        });
        itemsStore.createIndex('feedId', 'feedId', { unique: false });
        itemsStore.createIndex('publishedAt', 'publishedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(RSS_META_STORE)) {
        db.createObjectStore(RSS_META_STORE, { keyPath: 'feedId' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      cachedRssDbPromise = null;
      reject(request.error ?? new Error('Failed to open RSS IndexedDB.'));
    };
  });
  return cachedRssDbPromise;
}

export class IndexedDbFeedItemStore implements IFeedItemStore {
  public async getItemsByFeed(feedId: string): Promise<CachedFeedItem[]> {
    const db = await openRssDb();
    return new Promise<CachedFeedItem[]>((resolve, reject) => {
      const tx = db.transaction(RSS_ITEMS_STORE, 'readonly');
      const index = tx.objectStore(RSS_ITEMS_STORE).index('feedId');
      const req = index.getAll(IDBKeyRange.only(feedId));
      req.onsuccess = () => resolve((req.result as CachedFeedItem[]) || []);
      req.onerror = () => reject(req.error ?? new Error('Failed to load feed items.'));
    });
  }

  public async getAllItems(): Promise<CachedFeedItem[]> {
    const db = await openRssDb();
    return new Promise<CachedFeedItem[]>((resolve, reject) => {
      const tx = db.transaction(RSS_ITEMS_STORE, 'readonly');
      const req = tx.objectStore(RSS_ITEMS_STORE).getAll();
      req.onsuccess = () => resolve((req.result as CachedFeedItem[]) || []);
      req.onerror = () => reject(req.error ?? new Error('Failed to load all feed items.'));
    });
  }

  public async replaceFeedItems(feedId: string, items: CachedFeedItem[]): Promise<void> {
    const db = await openRssDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RSS_ITEMS_STORE, 'readwrite');
      const store = tx.objectStore(RSS_ITEMS_STORE);
      const index = store.index('feedId');
      const keysReq = index.getAllKeys(IDBKeyRange.only(feedId));
      keysReq.onsuccess = () => {
        for (const key of keysReq.result || []) {
          store.delete(key);
        }
        for (const item of items) {
          store.put({ ...item, feedId });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save feed items.'));
      tx.onabort = () => reject(tx.error ?? new Error('Feed items write aborted.'));
    });
  }

  public async replaceAllItems(items: CachedFeedItem[]): Promise<void> {
    const db = await openRssDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RSS_ITEMS_STORE, 'readwrite');
      const store = tx.objectStore(RSS_ITEMS_STORE);
      store.clear();
      for (const item of items) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to prune feed items.'));
      tx.onabort = () => reject(tx.error ?? new Error('Feed items prune aborted.'));
    });
  }

  public async deleteFeed(feedId: string): Promise<void> {
    const db = await openRssDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([RSS_ITEMS_STORE, RSS_META_STORE], 'readwrite');
      const itemsStore = tx.objectStore(RSS_ITEMS_STORE);
      const keysReq = itemsStore.index('feedId').getAllKeys(IDBKeyRange.only(feedId));
      keysReq.onsuccess = () => {
        for (const key of keysReq.result || []) {
          itemsStore.delete(key);
        }
      };
      tx.objectStore(RSS_META_STORE).delete(feedId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to delete feed cache.'));
      tx.onabort = () => reject(tx.error ?? new Error('Feed cache delete aborted.'));
    });
  }

  public async getMeta(feedId: string): Promise<FeedFetchMeta | null> {
    const db = await openRssDb();
    return new Promise<FeedFetchMeta | null>((resolve, reject) => {
      const tx = db.transaction(RSS_META_STORE, 'readonly');
      const req = tx.objectStore(RSS_META_STORE).get(feedId);
      req.onsuccess = () => resolve((req.result as FeedFetchMeta | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('Failed to read feed metadata.'));
    });
  }

  public async setMeta(meta: FeedFetchMeta): Promise<void> {
    const db = await openRssDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(RSS_META_STORE, 'readwrite');
      tx.objectStore(RSS_META_STORE).put(meta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save feed metadata.'));
      tx.onabort = () => reject(tx.error ?? new Error('Feed metadata write aborted.'));
    });
  }

  public async clear(): Promise<void> {
    const db = await openRssDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([RSS_ITEMS_STORE, RSS_META_STORE], 'readwrite');
      tx.objectStore(RSS_ITEMS_STORE).clear();
      tx.objectStore(RSS_META_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear RSS cache.'));
      tx.onabort = () => reject(tx.error ?? new Error('RSS cache clear aborted.'));
    });
  }
}

export function createDefaultFeedItemStore(): IFeedItemStore {
  return typeof indexedDB !== 'undefined' ? new IndexedDbFeedItemStore() : new MemoryFeedItemStore();
}
