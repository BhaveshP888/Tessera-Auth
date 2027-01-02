import {
  LocalStoreEngine,
  openIndexedDbStorageAdapter,
  type IStorageAdapter,
} from '@tessera/core';
import { registerArgon2Worker } from '../crypto/register-argon2-worker.js';

export const STORAGE_PREFIX = 'tessera_v1_';

let preparedAdapter: IStorageAdapter | null = null;
let storageWriteErrorListener: ((message: string) => void) | null = null;
let lastStorageWriteError: string | null = null;

export function getLastStorageWriteError(): string | null {
  return lastStorageWriteError;
}

export function onStorageWriteError(listener: (message: string) => void): () => void {
  storageWriteErrorListener = listener;
  if (lastStorageWriteError) {
    listener(lastStorageWriteError);
  }
  return () => {
    if (storageWriteErrorListener === listener) {
      storageWriteErrorListener = null;
    }
  };
}

function reportStorageWriteError(err: unknown): void {
  const message =
    err instanceof Error && err.message
      ? err.message
      : 'Local browser storage write failed (quota full or restricted).';
  lastStorageWriteError = message;
  storageWriteErrorListener?.(message);
}

/**
 * Prepares large-scale browser storage before the Zustand stores (and their
 * synchronous LocalStoreEngine singleton) are evaluated.
 *
 * Uses IndexedDB when available, migrating existing `tessera_v1_*` keys out of
 * localStorage on first boot. Falls back to localStorage transparently when
 * IndexedDB is unavailable (private mode, SSR, tests).
 */
export async function prepareWebStorage(): Promise<void> {
  registerArgon2Worker();
  if (preparedAdapter || typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return;
  }
  try {
    const adapter = await openIndexedDbStorageAdapter({
      prefix: STORAGE_PREFIX,
      legacyStorage: typeof localStorage !== 'undefined' ? localStorage : null,
      onWriteError: reportStorageWriteError,
    });
    if (adapter) {
      preparedAdapter = adapter;
      const flush = () => {
        void adapter.flush();
      };
      window.addEventListener('pagehide', flush);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          flush();
        }
      });
    }
  } catch {
    preparedAdapter = null;
  }
}

export function createWebEngine(syncServerUrl: string, fetchFn?: typeof fetch): LocalStoreEngine {
  let engine!: LocalStoreEngine;
  engine = new LocalStoreEngine({
    ...(preparedAdapter ? { storage: preparedAdapter } : {}),
    perRecordBookmarks: true,
    syncServerUrl,
    fetchFn,
    onSnapshotReset: async ({ snapshotKey, snapshotSeq }) => {
      if (!snapshotKey || snapshotSeq === undefined) {
        throw new Error('Server requested a snapshot reset without a snapshot reference.');
      }
      const result = await engine.restoreEncryptedSnapshot(snapshotKey, snapshotSeq);
      if (!result.success) {
        throw new Error(result.error || 'Failed to restore encrypted snapshot.');
      }
    },
  });
  return engine;
}
