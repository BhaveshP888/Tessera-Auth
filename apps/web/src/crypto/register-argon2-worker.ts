import { setArgon2idAsyncRunner } from '@tessera/core';

let registered = false;
let worker: Worker | null = null;
let nextRequestId = 1;
const pending = new Map<
  number,
  { resolve: (key: Uint8Array) => void; reject: (err: Error) => void }
>();

function getWorker(): Worker | null {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./argon2-worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent<{ id: number; key?: Uint8Array; error?: string }>) => {
      const { id, key, error } = event.data;
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      if (key instanceof Uint8Array) {
        entry.resolve(key);
      } else {
        entry.reject(new Error(error || 'Argon2id worker failed'));
      }
    };
    worker.onerror = (event) => {
      const err = new Error(event.message || 'Argon2id worker crashed');
      for (const entry of pending.values()) {
        entry.reject(err);
      }
      pending.clear();
      worker?.terminate();
      worker = null;
    };
    return worker;
  } catch {
    return null;
  }
}

/**
 * Offloads v2 Vault Argon2id KDF derivations to a dedicated module Web Worker so
 * unlocking the Private Vault never blocks animations or UI interaction.
 */
export function registerArgon2Worker(): void {
  if (registered || typeof window === 'undefined' || typeof Worker === 'undefined') return;
  registered = true;
  setArgon2idAsyncRunner((secret, salt, mode, params) => {
    const activeWorker = getWorker();
    if (!activeWorker) {
      return Promise.reject(new Error('Web Worker unavailable'));
    }
    return new Promise<Uint8Array>((resolve, reject) => {
      const id = nextRequestId++;
      pending.set(id, { resolve, reject });
      const saltCopy = new Uint8Array(salt);
      activeWorker.postMessage({ id, secret, salt: saltCopy, mode, params }, [saltCopy.buffer]);
    });
  });
}
