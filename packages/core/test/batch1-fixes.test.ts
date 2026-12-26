import { describe, expect, it } from 'bun:test';

import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  unsealRecord,
} from '../src/index.js';
import type { Bookmark, FullBackupPayload, SyncDelta } from '@tessera/schemas';

function createRelayPair() {
  const relayLog: Array<{ seq: number; delta: SyncDelta }> = [];
  const makeTransport = () => ({
    async push({ deltas }: { deltas: SyncDelta[] }) {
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
  return { relayLog, makeTransport };
}

describe('Batch 1 critical data-loss & vault-isolation fixes', () => {
  it('C1: persists every subsequent in-place push to pendingDeltas, tags, and collections', () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({ storage, prefix: 'tessera_' });

    const b1 = engine.addBookmark({ url: 'https://one.example', title: 'One' });
    const b2 = engine.addBookmark({ url: 'https://two.example', title: 'Two' });
    const b3 = engine.addBookmark({ url: 'https://three.example', title: 'Three' });
    engine.addTag('first-tag');
    engine.addTag('second-tag');
    engine.addCollection('First Folder', '#60a5fa');
    engine.addCollection('Second Folder', '#34d399');

    const reloaded = new LocalStoreEngine({ storage, prefix: 'tessera_' });
    expect(reloaded.getBookmarks().map((b) => b.id).sort()).toEqual([b1.id, b2.id, b3.id].sort());
    expect(reloaded.getPendingDeltasCount()).toBe(engine.getPendingDeltasCount());
    expect(reloaded.getTags().map((t) => t.name).sort()).toEqual(['first-tag', 'second-tag']);
    expect(reloaded.getCollections().map((c) => c.name).sort()).toEqual([
      'First Folder',
      'Second Folder',
    ]);
  });

  it('C2: fails closed for locked Vault mutations, skips locked Vault items on forceFullPush, and refuses plaintext vault restore', async () => {
    const { relayLog, makeTransport } = createRelayPair();
    const storageA = new MemoryStorageAdapter();
    const devA = new LocalStoreEngine({
      storage: storageA,
      prefix: 'tessera_',
      deviceId: 'dev-A',
      syncTransport: makeTransport(),
    });
    const devB = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: 'tessera_',
      deviceId: 'dev-B',
      syncTransport: makeTransport(),
    });
    devB.setMasterKey(devA.getMasterKeyBase64());

    devA.setupVault('1234567', 5, 5);
    const secret = devA.addBookmark({
      url: 'https://vault.example/secret-doc',
      title: 'Top Secret Doc',
      notes: 'Confidential',
      isVault: true,
    });
    await devA.sync();
    await devB.sync();
    expect(devB.unlockVault('1234567').success).toBe(true);
    expect(devB.getBookmarks().find((b) => b.id === secret.id)?.title).toBe('Top Secret Doc');

    // Lock A and verify every vault mutation fails closed.
    devA.lockVault();
    expect(() =>
      devA.addBookmark({
        url: 'https://vault.example/blocked',
        title: 'Should Throw',
        isVault: true,
      }),
    ).toThrow();
    expect(devA.updateBookmark(secret.id, { title: 'Tampered', isVault: false })).toBeNull();
    expect(devA.updateBookmark(secret.id, { isPinned: true })).toBeNull();
    expect(devA.deleteBookmark(secret.id)).toBe(false);

    // forceFullPush (sync(true)) while locked must NOT push a 'Locked Vault Item' stub.
    const beforePushLen = relayLog.length;
    const syncRes = await devA.sync(true);
    expect(syncRes.success).toBe(true);
    const pushedDuringLockedFullPush = relayLog.slice(beforePushLen);
    expect(pushedDuringLockedFullPush.some((e) => e.delta.entityId === secret.id)).toBe(false);

    // B must still see the intact decrypted secret bookmark.
    await devB.sync();
    expect(devB.getBookmarks().find((b) => b.id === secret.id)?.title).toBe('Top Secret Doc');

    // restoreFromPayload while locked must skip unsealed plaintext vault items.
    const unsealedPayload: FullBackupPayload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      deviceId: 'backup',
      bookmarks: [
        {
          id: 'bm-plaintext-vault',
          url: 'https://leak.example',
          title: 'PLAINTEXT LEAK',
          description: '',
          notes: '',
          faviconUrl: '',
          previewImageUrl: '',
          tags: [],
          collectionId: null,
          isVault: true,
          isArchived: false,
          isFavorite: false,
          isPinned: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          deletedAt: null,
          versionClock: {},
        },
      ],
      collections: [],
      tags: [],
      tombstones: {},
    };
    const restoreRes = devA.restoreFromPayload(unsealedPayload);
    expect(restoreRes.success).toBe(true);
    expect(restoreRes.restoredCount).toBe(0);
    expect(devA.getBookmarks().find((b) => b.id === 'bm-plaintext-vault')).toBeUndefined();

    // serializeBookmarkForStorage must throw if asked to persist an unsealed vault record without ciphertext.
    const internals = devA as unknown as {
      serializeBookmarkForStorage: (b: Bookmark, unlocked: boolean) => Record<string, unknown>;
    };
    expect(() =>
      internals.serializeBookmarkForStorage(unsealedPayload.bookmarks[0]!, false),
    ).toThrow();
  });

  it('C3: enableVaultSync verifies PIN, re-seals existing items under the synced key, and survives reload + peer restore', async () => {
    const { makeTransport } = createRelayPair();
    const storageA = new MemoryStorageAdapter();
    const devA = new LocalStoreEngine({
      storage: storageA,
      prefix: 'tessera_',
      deviceId: 'dev-A',
      syncTransport: makeTransport(),
    });
    devA.setupVault('1234567', 5, 5);
    const secret = devA.addBookmark({
      url: 'https://pre-sync.example',
      title: 'Pre-Sync Vault Item',
      notes: 'Must survive enableVaultSync',
      isVault: true,
    });

    // Wrong PIN must be rejected without switching the vault key.
    const wrongPinRes = devA.enableVaultSync('strong-vault-passphrase-2026', '0000000');
    expect(wrongPinRes.success).toBe(false);
    expect(devA.getVaultConfig().isSyncEnabled).toBe(false);

    // Correct PIN rotates cleanly and re-seals existing items.
    const okRes = devA.enableVaultSync('strong-vault-passphrase-2026', '1234567');
    expect(okRes.success).toBe(true);
    expect(devA.getVaultConfig().isSyncEnabled).toBe(true);

    // Lock and reload on Device A — item must still decrypt.
    devA.lockVault();
    const reloadedA = new LocalStoreEngine({ storage: storageA, prefix: 'tessera_' });
    expect(reloadedA.unlockVault('1234567').success).toBe(true);
    expect(reloadedA.getBookmarks().find((b) => b.id === secret.id)?.title).toBe(
      'Pre-Sync Vault Item',
    );

    // Sync to a second device restoring via passphrase — item must decrypt there too.
    await devA.sync();
    const devB = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      prefix: 'tessera_',
      deviceId: 'dev-B',
      syncTransport: makeTransport(),
    });
    devB.setMasterKey(devA.getMasterKeyBase64());
    await devB.sync();
    expect(
      devB.restoreVaultFromSync('strong-vault-passphrase-2026', '7654321').success,
    ).toBe(true);
    expect(devB.getBookmarks().find((b) => b.id === secret.id)?.title).toBe('Pre-Sync Vault Item');
  });

  it('C7: keeps Vault bookmarks sealed inside exported snapshots and full backup payloads even while unlocked', () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({ storage, prefix: 'tessera_' });
    engine.setupVault('1234567', 5, 5);
    const secret = engine.addBookmark({
      url: 'https://snapshot-secret.example/key',
      title: 'SNAPSHOT SECRET TITLE',
      notes: 'SNAPSHOT SECRET NOTE',
      isVault: true,
    });

    // Export full backup while unlocked — vault item must remain sealed ciphertext.
    const backup = engine.exportFullBackupPayload();
    const serialized = JSON.stringify(backup.bookmarks);
    expect(serialized).not.toContain('SNAPSHOT SECRET TITLE');
    expect(serialized).not.toContain('SNAPSHOT SECRET NOTE');
    expect(serialized).not.toContain('snapshot-secret.example');
    const vaultBackupEntry = backup.bookmarks.find((b) => b.id === secret.id) as unknown as {
      ciphertext?: string;
      nonce?: string;
    };
    expect(vaultBackupEntry.ciphertext).toBeTruthy();
    expect(vaultBackupEntry.nonce).toBeTruthy();

    // Export encrypted snapshot while unlocked — unsealing with masterKey must NOT expose vault plaintext.
    const snap = engine.exportEncryptedSnapshot();
    const masterKeyBytes = Uint8Array.from(atob(engine.getMasterKeyBase64()), (c) =>
      c.charCodeAt(0),
    );
    const opened = unsealRecord<{ bookmarks: Array<Record<string, unknown>> }>(
      masterKeyBytes,
      snap.ciphertext,
      snap.nonce,
    );
    expect(opened.data).not.toBeNull();
    const snapJson = JSON.stringify(opened.data!.bookmarks);
    expect(snapJson).not.toContain('SNAPSHOT SECRET TITLE');
    expect(snapJson).not.toContain('SNAPSHOT SECRET NOTE');
    expect(snapJson).not.toContain('snapshot-secret.example');

    // Re-importing the snapshot into a fresh engine preserves vault ciphertext + unlocks cleanly.
    const fresh = new LocalStoreEngine({ storage: new MemoryStorageAdapter(), prefix: 'tessera_' });
    fresh.setMasterKey(engine.getMasterKeyBase64());
    expect(fresh.importEncryptedSnapshot(snap.ciphertext, snap.nonce, snap.seq).success).toBe(true);
    expect(fresh.unlockVault('1234567').success).toBe(true);
    expect(fresh.getBookmarks().find((b) => b.id === secret.id)?.title).toBe(
      'SNAPSHOT SECRET TITLE',
    );
  });

  it('H12: rejects overlapping unlockVaultAsync calls and aborts cleanly if vault changes mid-flight', async () => {
    const engine = new LocalStoreEngine({ storage: new MemoryStorageAdapter(), prefix: 'tessera_' });
    engine.setupVault('1234567', 5, 5);
    engine.lockVault();

    const p1 = engine.unlockVaultAsync('0000000');
    const p2 = engine.unlockVaultAsync('0000000');
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r2.success).toBe(false);
    expect(r2.error).toContain('in progress');
    expect(r1.success).toBe(false);
    expect(engine.getVaultConfig().failedAttempts).toBe(1);

    // Wipe mid-flight while unlockVaultAsync is awaiting PBKDF2.
    const inflight = engine.unlockVaultAsync('1234567');
    engine.wipeVault({ scope: 'local' });
    const wipedRes = await inflight;
    expect(wipedRes.success).toBe(false);
    expect(engine.isVaultUnlocked()).toBe(false);
    expect(engine.getVaultConfig().isConfigured).toBe(false);
  });

  it('M6 & M8: preserves deletedAt on locked trashed vault items and respects wipeAfterAttempts: 0', () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({ storage, prefix: 'tessera_' });
    // wipeAfterAttempts: 0 disables auto-wipe.
    engine.setupVault('1234567', 0, 5);
    const trashedVault = engine.addBookmark({
      url: 'https://trashed-vault.example',
      title: 'Trashed Vault Item',
      isVault: true,
    });
    expect(engine.deleteBookmark(trashedVault.id)).toBe(true);
    engine.lockVault();

    // Reload from storage — trashed vault bookmark must stay in Trash (deletedAt != null),
    // and hasCompletedInitialPull must observe loaded vaultConfig.isConfigured.
    const reloaded = new LocalStoreEngine({ storage, prefix: 'tessera_' });
    expect(reloaded.getBookmarks().find((b) => b.id === trashedVault.id)).toBeUndefined();
    expect(reloaded.getTrashedBookmarks().find((b) => b.id === trashedVault.id)).toBeDefined();
    expect(reloaded.getHasCompletedInitialPull()).toBe(true);

    // 6 wrong PIN attempts must NOT wipe when wipeAfterAttempts === 0.
    for (let i = 0; i < 6; i += 1) {
      const attempt = reloaded.unlockVault('0000000');
      expect(attempt.success).toBe(false);
      expect(attempt.wiped).toBe(false);
    }
    expect(reloaded.getVaultConfig().isConfigured).toBe(true);
    expect(reloaded.unlockVault('1234567').success).toBe(true);
  });
});
