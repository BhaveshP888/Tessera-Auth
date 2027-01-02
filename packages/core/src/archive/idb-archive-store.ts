/**
 * Dedicated binary IndexedDB store for encrypted full-page HTML snapshots.
 * Intentionally separated from the synchronous `tessera_v1_*` engine cache so
 * multi-megabyte archives never slow down app boot or bloat localStorage.
 */
export interface IArchiveBlobStore {
  put(bookmarkId: string, bytes: Uint8Array): Promise<void>;
  get(bookmarkId: string): Promise<Uint8Array | null>;
  delete(bookmarkId: string): Promise<void>;
  clear(): Promise<void>;
}

const ARCHIVE_DB_NAME = 'tessera_archives_v1';
const ARCHIVE_STORE_NAME = 'snapshots';
const ARCHIVE_DB_VERSION = 1;

export class MemoryArchiveBlobStore implements IArchiveBlobStore {
  private readonly map = new Map<string, Uint8Array>();

  public async put(bookmarkId: string, bytes: Uint8Array): Promise<void> {
    this.map.set(bookmarkId, new Uint8Array(bytes));
  }

  public async get(bookmarkId: string): Promise<Uint8Array | null> {
    const found = this.map.get(bookmarkId);
    return found ? new Uint8Array(found) : null;
  }

  public async delete(bookmarkId: string): Promise<void> {
    this.map.delete(bookmarkId);
  }

  public async clear(): Promise<void> {
    this.map.clear();
  }
}

let cachedDbPromise: Promise<IDBDatabase> | null = null;

function openArchiveDb(): Promise<IDBDatabase> {
  if (cachedDbPromise) return cachedDbPromise;
  cachedDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment.'));
      return;
    }
    const request = indexedDB.open(ARCHIVE_DB_NAME, ARCHIVE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(ARCHIVE_STORE_NAME)) {
        db.createObjectStore(ARCHIVE_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      cachedDbPromise = null;
      reject(request.error ?? new Error('Failed to open archive IndexedDB.'));
    };
  });
  return cachedDbPromise;
}

export class IndexedDbArchiveBlobStore implements IArchiveBlobStore {
  public async put(bookmarkId: string, bytes: Uint8Array): Promise<void> {
    const db = await openArchiveDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ARCHIVE_STORE_NAME, 'readwrite');
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      tx.objectStore(ARCHIVE_STORE_NAME).put(copy, bookmarkId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to write archive snapshot.'));
      tx.onabort = () => reject(tx.error ?? new Error('Archive write aborted.'));
    });
  }

  public async get(bookmarkId: string): Promise<Uint8Array | null> {
    const db = await openArchiveDb();
    return new Promise<Uint8Array | null>((resolve, reject) => {
      const tx = db.transaction(ARCHIVE_STORE_NAME, 'readonly');
      const req = tx.objectStore(ARCHIVE_STORE_NAME).get(bookmarkId);
      req.onsuccess = () => {
        const result = req.result;
        if (result instanceof Uint8Array) {
          resolve(result);
        } else if (result instanceof ArrayBuffer) {
          resolve(new Uint8Array(result));
        } else {
          resolve(null);
        }
      };
      req.onerror = () => reject(req.error ?? new Error('Failed to read archive snapshot.'));
    });
  }

  public async delete(bookmarkId: string): Promise<void> {
    const db = await openArchiveDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ARCHIVE_STORE_NAME, 'readwrite');
      tx.objectStore(ARCHIVE_STORE_NAME).delete(bookmarkId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to delete archive snapshot.'));
      tx.onabort = () => reject(tx.error ?? new Error('Archive delete aborted.'));
    });
  }

  public async clear(): Promise<void> {
    const db = await openArchiveDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(ARCHIVE_STORE_NAME, 'readwrite');
      tx.objectStore(ARCHIVE_STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to clear archive snapshots.'));
      tx.onabort = () => reject(tx.error ?? new Error('Archive clear aborted.'));
    });
  }
}

export function createDefaultArchiveBlobStore(): IArchiveBlobStore {
  return typeof indexedDB !== 'undefined'
    ? new IndexedDbArchiveBlobStore()
    : new MemoryArchiveBlobStore();
}
