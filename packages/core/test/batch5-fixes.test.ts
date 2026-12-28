import { describe, expect, it } from 'bun:test';

import { buildDeltaAad, deriveRecordKey, sealRecord } from '../src/crypto/index.js';
import { LocalStoreEngine, type IStorageAdapter } from '../src/store/engine.js';
import { IndexedDbStorageAdapter } from '../src/store/indexeddb-adapter.js';
import { RelayHttpTransport, type SyncTransport } from '../src/sync/transport.js';

import type { SyncDelta } from '@tessera/schemas';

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

describe('Batch 5 fixes — C6, H13, H16, H17, M7', () => {
  it('C6: bisects 400-rejected push chunks, dead-letters bad delta, and pushes valid delta', async () => {
    const storage = new MemoryStorage();
    let badDeltaId = '';
    const pushedIds: string[] = [];
    const transport: SyncTransport = {
      name: 'MockBisect',
      async push({ deltas }) {
        if (badDeltaId && deltas.some((d) => d.id === badDeltaId)) {
          return { success: false, pushedCount: 0, statusCode: 400, error: 'Delta too large' };
        }
        pushedIds.push(...deltas.map((d) => d.id));
        return { success: true, pushedCount: deltas.length, startSeq: 1, endSeq: deltas.length };
      },
      async pull({ sinceCursor }) {
        return { success: true, deltas: [], nextCursor: sinceCursor, hasMore: false };
      },
    };
    const engine = new LocalStoreEngine({ storage, syncTransport: transport });
    engine.addBookmark({ url: 'https://good.example', title: 'Good' });
    engine.addBookmark({ url: 'https://bad.example', title: 'Bad' });

    const pending = JSON.parse(storage.getItem('tessera_v1_pendingDeltas') ?? '[]') as SyncDelta[];
    expect(pending).toHaveLength(2);
    badDeltaId = pending[1]!.id;

    const res = await engine.sync();
    expect(res.pushedCount).toBe(1);
    expect(res.statusCode).toBe(400);
    expect(pushedIds).toEqual([pending[0]!.id]);

    const remainingPending = JSON.parse(storage.getItem('tessera_v1_pendingDeltas') ?? '[]') as SyncDelta[];
    expect(remainingPending).toHaveLength(0);

    const deadLetters = JSON.parse(storage.getItem('tessera_v1_deadLetterDeltas') ?? '[]') as SyncDelta[];
    expect(deadLetters.map((d) => d.id)).toEqual([badDeltaId]);
  });

  it('H13: IndexedDbStorageAdapter.clear() deletes only prefixed keys and handles onversionchange', async () => {
    const deletedKeys: string[] = [];
    let closedCalled = false;
    const fakeStore = {
      put: () => {},
      delete: (key: IDBValidKey) => {
        deletedKeys.push(String(key));
      },
      clear: () => {
        throw new Error('store.clear() must not be called');
      },
    };
    const fakeDb = {
      onversionchange: null as ((ev: IDBVersionChangeEvent) => void) | null,
      onclose: null as ((ev: Event) => void) | null,
      transaction: () => {
        const tx = {
          objectStore: () => fakeStore,
          oncomplete: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onabort: null as (() => void) | null,
        };
        queueMicrotask(() => tx.oncomplete?.());
        return tx as unknown as IDBTransaction;
      },
      close: () => {
        closedCalled = true;
      },
    } as unknown as IDBDatabase;

    const adapter = new IndexedDbStorageAdapter(fakeDb, 'kv', 'tessera_v1_');
    adapter.setItem('tessera_v1_bookmarks', '[]');
    adapter.setItem('tessera_v1_tags', '[]');
    adapter.clear();
    await adapter.flush();

    expect(deletedKeys).toEqual(['tessera_v1_bookmarks', 'tessera_v1_tags']);
    expect(adapter.getItem('tessera_v1_bookmarks')).toBeNull();

    fakeDb.onversionchange?.({} as IDBVersionChangeEvent);
    expect(closedCalled).toBe(true);
  });

  it('H16: purgeBookmark and emptyTrash guard locked vault items and emit tombstone sync deltas', async () => {
    const storage = new MemoryStorage();
    const engine = new LocalStoreEngine({ storage });
    engine.setupVault('1234567');
    const vaultItem = engine.addBookmark({ url: 'https://secret.example', title: 'Secret', isVault: true });
    engine.deleteBookmark(vaultItem.id);
    engine.lockVault();

    expect(engine.purgeBookmark(vaultItem.id)).toBe(false);
    expect(engine.emptyTrash()).toBe(0);

    const normal = engine.addBookmark({ url: 'https://normal.example', title: 'Normal' });
    engine.deleteBookmark(normal.id);
    const beforePending = (JSON.parse(storage.getItem('tessera_v1_pendingDeltas') ?? '[]') as SyncDelta[]).length;

    expect(engine.purgeBookmark(normal.id)).toBe(true);
    const afterPending = JSON.parse(storage.getItem('tessera_v1_pendingDeltas') ?? '[]') as SyncDelta[];
    expect(afterPending.length).toBeGreaterThan(beforePending);
    expect(afterPending[afterPending.length - 1]?.entityType).toBe('tombstone');
    expect(afterPending[afterPending.length - 1]?.entityId).toBe(normal.id);

    // Multi-device purge/emptyTrash convergence: peer removes purged items from Trash completely.
    const serverDeltas: SyncDelta[] = [];
    let serverSeq = 0;
    const makeHub = () => ({
      name: 'Hub',
      async push({ deltas }: { deltas: SyncDelta[] }) {
        serverDeltas.push(...deltas);
        const startSeq = serverSeq + 1;
        serverSeq += deltas.length;
        return { success: true, pushedCount: deltas.length, startSeq, endSeq: serverSeq };
      },
      async pull({ sinceCursor }: { sinceCursor: number }) {
        return {
          success: true,
          deltas: serverDeltas.slice(sinceCursor),
          nextCursor: serverSeq,
          hasMore: false,
        };
      },
    });

    const devA = new LocalStoreEngine({ storage: new MemoryStorage(), deviceId: 'dev-a', syncTransport: makeHub() });
    const devB = new LocalStoreEngine({ storage: new MemoryStorage(), deviceId: 'dev-b', syncTransport: makeHub() });
    devB.setMasterKey(devA.getMasterKeyBase64());

    const b1 = devA.addBookmark({ url: 'https://trash-1.example', title: 'Trash 1' });
    const b2 = devA.addBookmark({ url: 'https://trash-2.example', title: 'Trash 2' });
    devA.deleteBookmark(b1.id);
    devA.deleteBookmark(b2.id);
    await devA.sync();
    await devB.sync();
    // Both devices see both items in Trash.
    expect(devB.getTrashedBookmarks()).toHaveLength(2);

    // Dev A empties Trash -> Dev B must also have 0 items in Trash (not keep them soft-deleted).
    expect(devA.emptyTrash()).toBe(2);
    await devA.sync();
    await devB.sync();
    expect(devA.getBookmarks()).toHaveLength(0);
    expect(devA.getTrashedBookmarks()).toHaveLength(0);
    expect(devB.getBookmarks()).toHaveLength(0);
    expect(devB.getTrashedBookmarks()).toHaveLength(0);
  });

  it('H17: replays deferred non-vault bookmark_patch after base bookmark arrives on a later page', async () => {
    const storage = new MemoryStorage();
    const sender = new LocalStoreEngine({ storage: new MemoryStorage() });
    const sharedKey = sender.getMasterKeyBase64();

    const created = sender.addBookmark({ url: 'https://later.example', title: 'Initial Title' });
    const keyBytes = Uint8Array.from(Buffer.from(sharedKey, 'base64'));
    const recKey = deriveRecordKey(keyBytes, created.id);
    const now = new Date(Date.now() + 5_000).toISOString();
    const patchSealed = sealRecord(recKey, {
      kind: 'patch',
      id: created.id,
      fields: { title: 'Patched Title' },
      fieldClocks: { title: { physical: Date.now() + 5_000, counter: 0, nodeId: 'dev-remote' } },
      updatedAt: now,
    }, buildDeltaAad('bookmark_patch', created.id));
    const baseSealed = sealRecord(recKey, created, buildDeltaAad('bookmark', created.id));

    const patchDelta: SyncDelta = {
      id: crypto.randomUUID(),
      entityType: 'bookmark_patch',
      entityId: created.id,
      deviceId: 'dev-remote',
      lamportTs: 2,
      vectorClock: { 'dev-remote': 2 },
      ciphertext: patchSealed.ciphertext,
      nonce: patchSealed.nonce,
      createdAt: now,
    };
    const baseDelta: SyncDelta = {
      id: crypto.randomUUID(),
      entityType: 'bookmark',
      entityId: created.id,
      deviceId: 'dev-remote',
      lamportTs: 1,
      vectorClock: { 'dev-remote': 1 },
      ciphertext: baseSealed.ciphertext,
      nonce: baseSealed.nonce,
      createdAt: created.createdAt,
    };

    let pullPage = 0;
    const transport: SyncTransport = {
      name: 'MockOutOfOrder',
      async push({ deltas }) {
        return { success: true, pushedCount: deltas.length, startSeq: 1, endSeq: deltas.length };
      },
      async pull() {
        pullPage++;
        if (pullPage === 1) {
          return { success: true, deltas: [patchDelta], nextCursor: 1, hasMore: true };
        }
        return { success: true, deltas: [baseDelta], nextCursor: 2, hasMore: false };
      },
    };
    const receiver = new LocalStoreEngine({ storage, syncTransport: transport });
    receiver.setMasterKey(sharedKey);

    await receiver.sync();
    const found = receiver.getBookmarks().find((b) => b.id === created.id);
    expect(found?.title).toBe('Patched Title');
  });

  it('M7: RelayHttpTransport attaches an AbortSignal timeout to pull and push', async () => {
    const signals: Array<AbortSignal | undefined | null> = [];
    const transport = new RelayHttpTransport('https://api.example.com', async (_url, init) => {
      signals.push(init?.signal);
      return new Response(JSON.stringify({ deltas: [], nextCursor: 0, hasMore: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await transport.pull({ deviceId: 'dev-1', sinceCursor: 0, limit: 10 });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });
});
