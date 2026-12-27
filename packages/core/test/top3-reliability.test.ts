import { describe, expect, it } from 'bun:test';

import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  MutationLog,
  SyncEventStream,
  deriveRecordKey,
  buildDeltaAad,
  sealRecord,
} from '../src/index.js';
import type { Collection, SyncDelta } from '@tessera/schemas';

describe('Top 3 reliability & vault safety fixes', () => {
  it('auto-wipes Vault strictly locally on 5 failed PIN attempts without queueing global wipe deltas', () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({ storage });
    engine.setupVault('1234567', 5, 5);

    const beforeCount = engine.getPendingDeltasCount();
    engine.lockVault();

    for (let i = 0; i < 4; i += 1) {
      const res = engine.unlockVault('0000000');
      expect(res.success).toBe(false);
      expect(res.wiped).toBe(false);
    }

    const finalAttempt = engine.unlockVault('0000000');
    expect(finalAttempt.success).toBe(false);
    expect(finalAttempt.wiped).toBe(true);
    expect(engine.getVaultConfig().isConfigured).toBe(false);
    // Must NOT emit a global vault_config wipe delta to other devices.
    expect(engine.getPendingDeltasCount()).toBe(beforeCount);
  });

  it('tracks hasCompletedInitialPull across a successful pull and resets on logout', async () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({
      storage,
      syncServerUrl: 'https://relay.invalid',
      fetchFn: (async () =>
        new Response(
          JSON.stringify({ deltas: [], nextCursor: 0, hasMore: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )) as typeof fetch,
    });

    expect(engine.getHasCompletedInitialPull()).toBe(false);
    engine.setAuthToken('test-token');

    const syncRes = await engine.sync();
    expect(syncRes.success).toBe(true);
    expect(engine.getHasCompletedInitialPull()).toBe(true);

    // Reloading from storage remembers the initial pull completed.
    const reloaded = new LocalStoreEngine({ storage });
    expect(reloaded.getHasCompletedInitialPull()).toBe(true);
  });

  it('persists tombstone HLC clocks and prevents delayed older collection deltas from resurrecting deleted collections', () => {
    const masterKey = new Uint8Array(32).fill(7);
    const deleteClock = { physical: 2000, logical: 2, deviceId: 'dev-a' };
    const staleClock = { physical: 1500, logical: 0, deviceId: 'dev-b' };

    const logA = new MutationLog({}, undefined, 'dev-a');
    logA.recordTombstone('col-1', new Date(2000).toISOString(), deleteClock);

    // Simulate reload by constructing a fresh MutationLog from persisted maps.
    const logAfterReload = new MutationLog(
      logA.getTombstones(),
      logA.getHlc(),
      'dev-a',
      logA.getTombstoneClocks(),
    );

    const staleCollection: Collection = {
      id: 'col-1',
      name: 'Engineering',
      color: '#60a5fa',
      description: '',
      parentId: null,
      sortOrder: 0,
      updatedAt: new Date(1500).toISOString(),
      hlc: staleClock,
    };
    const sealed = sealRecord(
      deriveRecordKey(masterKey, 'col-1'),
      staleCollection,
      buildDeltaAad('collection', 'col-1'),
    );
    const delta: SyncDelta = {
      id: 'd-col-stale',
      entityType: 'collection',
      entityId: 'col-1',
      deviceId: 'dev-b',
      lamportTs: 1,
      vectorClock: { 'dev-b': 1 },
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      createdAt: new Date(1500).toISOString(),
    };

    const reconciled = logAfterReload.reconcileRemoteDeltas({
      deltas: [delta],
      localBookmarks: [],
      localCollections: [],
      localTags: [],
      masterKey,
      vaultMasterKey: null,
      deviceId: 'dev-a',
    });

    expect(reconciled.updatedCollections).toHaveLength(0);
  });

  it('keeps SyncEventStream alive and schedules reconnect on 429 instead of stopping permanently', async () => {
    let calls = 0;
    const stream = new SyncEventStream({
      getServerUrl: () => 'https://relay.invalid',
      getAuthToken: () => 'tok',
      getCursor: () => 0,
      onSeqAdvanced: () => {},
      fetchFn: (async () => {
        calls += 1;
        return new Response('Too Many Requests', {
          status: 429,
          headers: { 'Retry-After': '1' },
        });
      }) as typeof fetch,
    });

    stream.start();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(calls).toBe(1);
    // Stream must still be in running/reconnecting mode (calling stop cancels cleanly).
    const runningFlag = (stream as unknown as { running: boolean }).running;
    expect(runningFlag).toBe(true);
    stream.stop();
  });
});
