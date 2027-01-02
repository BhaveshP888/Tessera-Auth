import type { IStorageAdapter } from './engine.js';

export interface IndexedDbStorageAdapterOptions {
  prefix?: string;
  dbName?: string;
  storeName?: string;
  idbFactory?: IDBFactory | null;
  /** Optional callback invoked if an asynchronous IndexedDB write fails (quota, disk full, eviction). */
  onWriteError?: (error: unknown) => void;
  /** Optional localStorage-like legacy source migrated into IndexedDB on first boot. */
  legacyStorage?: {
    length: number;
    key(index: number): string | null;
    getItem(key: string): string | null;
    removeItem(key: string): void;
  } | null;
}

const DEFAULT_DB_NAME = 'tessera-store';
const DEFAULT_STORE_NAME = 'kv';

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/**
 * Synchronous-read / asynchronous-write storage adapter backed by IndexedDB.
 *
 * LocalStoreEngine expects synchronous getItem/setItem. We hydrate the full
 * prefixed key-space into an in-memory cache during `open()` and then flush
 * writes to IndexedDB in order, giving the app durable storage well beyond the
 * ~5 MB localStorage quota while keeping the engine API unchanged.
 */
export class IndexedDbStorageAdapter implements IStorageAdapter {
  private readonly cache = new Map<string, string>();
  private writeChain: Promise<void> = Promise.resolve();
  private closed = false;
  private onWriteError?: (error: unknown) => void;
  private lastWriteError: unknown = null;

  constructor(
    private readonly db: IDBDatabase,
    private readonly storeName: string,
    private readonly prefix: string,
    onWriteError?: (error: unknown) => void,
  ) {
    this.onWriteError = onWriteError;
    // Close cleanly when another tab upgrades the schema so we don't block it.
    this.db.onversionchange = () => {
      this.close();
    };
    this.db.onclose = () => {
      this.closed = true;
    };
  }

  public getLastWriteError(): unknown {
    return this.lastWriteError;
  }

  public setWriteErrorListener(listener: ((error: unknown) => void) | undefined): void {
    this.onWriteError = listener;
  }

  static async open(
    options: IndexedDbStorageAdapterOptions = {},
  ): Promise<IndexedDbStorageAdapter | null> {
    const prefix = options.prefix ?? 'tessera_v1_';
    const dbName = options.dbName ?? DEFAULT_DB_NAME;
    const storeName = options.storeName ?? DEFAULT_STORE_NAME;
    const idb =
      options.idbFactory !== undefined
        ? options.idbFactory
        : typeof indexedDB !== 'undefined'
          ? indexedDB
          : null;

    if (!idb) return null;

    let db: IDBDatabase;
    try {
      db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = idb.open(dbName, 1);
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(storeName)) {
            database.createObjectStore(storeName);
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
        request.onblocked = () => reject(new Error('IndexedDB open blocked'));
      });
    } catch {
      return null;
    }

    const adapter = new IndexedDbStorageAdapter(db, storeName, prefix, options.onWriteError);
    try {
      await adapter.hydrate();
      await adapter.migrateLegacy(options.legacyStorage ?? null);
    } catch {
      adapter.close();
      return null;
    }
    return adapter;
  }

  private async hydrate(): Promise<void> {
    const tx = this.db.transaction(this.storeName, 'readonly');
    const store = tx.objectStore(this.storeName);
    const [keys, values] = await Promise.all([
      requestToPromise(store.getAllKeys()),
      requestToPromise(store.getAll()),
    ]);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (typeof key === 'string' && key.startsWith(this.prefix)) {
        const value = values[i];
        if (typeof value === 'string') {
          this.cache.set(key, value);
        }
      }
    }
    await transactionDone(tx);
  }

  private async migrateLegacy(
    legacy: IndexedDbStorageAdapterOptions['legacyStorage'],
  ): Promise<void> {
    if (!legacy) return;

    const migratedKeyValues: Array<[string, string]> = [];
    const keysToRemove: string[] = [];
    for (let i = 0; i < legacy.length; i++) {
      const key = legacy.key(i);
      if (!key || !key.startsWith(this.prefix)) continue;
      if (this.cache.has(key)) continue;
      const value = legacy.getItem(key);
      if (typeof value !== 'string') continue;
      migratedKeyValues.push([key, value]);
      this.cache.set(key, value);
      keysToRemove.push(key);
    }

    if (migratedKeyValues.length === 0) return;

    const tx = this.db.transaction(this.storeName, 'readwrite');
    const store = tx.objectStore(this.storeName);
    for (const [key, value] of migratedKeyValues) {
      store.put(value, key);
    }
    await transactionDone(tx);

    // Only clear localStorage after the IDB transaction commits.
    for (const key of keysToRemove) {
      try {
        legacy.removeItem(key);
      } catch {
        // Ignore storage removal errors
      }
    }
  }

  private enqueue(task: () => Promise<void>): void {
    this.writeChain = this.writeChain.then(task).catch((err: unknown) => {
      this.lastWriteError = err;
      console.warn('[IndexedDbStorageAdapter] write failed:', err);
      try {
        this.onWriteError?.(err);
      } catch {
        // Isolate listener errors from the storage write chain.
      }
    });
  }

  private runWrite(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => void): void {
    if (this.closed) return;
    this.enqueue(async () => {
      if (this.closed) return;
      const tx = this.db.transaction(this.storeName, mode);
      const store = tx.objectStore(this.storeName);
      fn(store);
      await transactionDone(tx);
    });
  }

  private pendingOps = new Map<string, { type: 'put'; value: string } | { type: 'delete' }>();
  private flushScheduled = false;

  private scheduleBatchFlush(): void {
    if (this.flushScheduled || this.closed) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      if (this.closed || this.pendingOps.size === 0) return;
      const ops = Array.from(this.pendingOps.entries());
      this.pendingOps.clear();
      this.runWrite('readwrite', (store) => {
        for (const [key, op] of ops) {
          if (op.type === 'put') store.put(op.value, key);
          else store.delete(key);
        }
      });
    });
  }

  getItem(key: string): string | null {
    return this.cache.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.cache.set(key, value);
    this.pendingOps.set(key, { type: 'put', value });
    this.scheduleBatchFlush();
  }

  removeItem(key: string): void {
    this.cache.delete(key);
    this.pendingOps.set(key, { type: 'delete' });
    this.scheduleBatchFlush();
  }

  clear(): void {
    const keysToDelete = new Set<string>(this.cache.keys());
    for (const key of this.pendingOps.keys()) keysToDelete.add(key);
    this.cache.clear();
    this.pendingOps.clear();
    if (keysToDelete.size === 0) return;
    this.runWrite('readwrite', (store) => {
      for (const key of keysToDelete) {
        store.delete(key);
      }
    });
  }

  /** Resolves once all queued writes have committed to IndexedDB. */
  async flush(): Promise<void> {
    if (!this.closed && this.pendingOps.size > 0) {
      const ops = Array.from(this.pendingOps.entries());
      this.pendingOps.clear();
      this.runWrite('readwrite', (store) => {
        for (const [key, op] of ops) {
          if (op.type === 'put') store.put(op.value, key);
          else store.delete(key);
        }
      });
    }
    await this.writeChain;
  }

  close(): void {
    this.closed = true;
    try {
      this.db.close();
    } catch {
      // Ignore close errors
    }
  }
}

export async function openIndexedDbStorageAdapter(
  options: IndexedDbStorageAdapterOptions = {},
): Promise<IndexedDbStorageAdapter | null> {
  return IndexedDbStorageAdapter.open(options);
}
