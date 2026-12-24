import { describe, expect, it } from 'bun:test';
import {
  LocalStoreEngine,
  MemoryStorageAdapter,
  getCollectionDescendantIds,
} from '../src/store/engine.js';
import {
  formatLucideCollectionIcon,
  getCollectionSelectPrefix,
  normalizeCollectionIcon,
  normalizeHexColor,
  parseCollectionIcon,
  searchCollectionEmojis,
} from '../src/store/collection-icons.js';
import type { SyncDelta } from '@tessera/schemas';

describe('LocalStoreEngine Deep Module', () => {
  it('manages bookmark lifecycle, vector clocks, and tombstones headlessly', () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({ storage, deviceId: 'test-node-1' });

    // 1. Add Bookmark
    const b1 = engine.addBookmark({
      url: 'https://bun.sh',
      title: 'Bun JavaScript Runtime',
      description: 'Fast all-in-one JavaScript runtime',
      tags: ['javascript', 'bun'],
    });

    expect(b1.id).toBeDefined();
    expect(b1.url).toBe('https://bun.sh');
    expect(engine.getBookmarks().length).toBe(1);
    // 1 bookmark delta + 2 tag deltas ('javascript', 'bun')
    expect(engine.getPendingDeltasCount()).toBe(3);

    // 2. Update Bookmark
    const updated = engine.updateBookmark(b1.id, {
      title: 'Bun 1.3 Fast Runtime',
    });
    expect(updated?.title).toBe('Bun 1.3 Fast Runtime');
    expect(engine.getBookmarks()[0]?.title).toBe('Bun 1.3 Fast Runtime');
    expect(engine.getPendingDeltasCount()).toBe(4);

    // 3. Delete Bookmark (creates tombstone)
    const deleted = engine.deleteBookmark(b1.id);
    expect(deleted).toBe(true);
    expect(engine.getBookmarks().length).toBe(0);
    expect(engine.getPendingDeltasCount()).toBe(5);
  });

  it('performs headless peer-to-peer sync simulation between two engines', async () => {
    // In-memory mock relay server changelog
    const globalChangelog: { cursor: number; delta: SyncDelta }[] = [];
    let globalCursor = 0;

    const mockFetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const urlStr = url.toString();
      const body = init?.body ? JSON.parse(init.body as string) : {};

      if (urlStr.includes('/api/sync/push')) {
        const deltas = body.deltas as SyncDelta[];
        for (const delta of deltas) {
          globalCursor++;
          globalChangelog.push({ cursor: globalCursor, delta });
        }
        return new Response(JSON.stringify({ globalCursor, acceptedCount: deltas.length }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (urlStr.includes('/api/sync/pull')) {
        const since = body.sinceCursor || 0;
        const matching = globalChangelog.filter((c) => c.cursor > since);
        const nextCursor = matching.length > 0 ? matching[matching.length - 1]!.cursor : since;

        return new Response(
          JSON.stringify({
            deltas: matching.map((m) => m.delta),
            nextCursor,
            hasMore: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('Not Found', { status: 404 });
    };

    const storage1 = new MemoryStorageAdapter();
    const storage2 = new MemoryStorageAdapter();

    const engine1 = new LocalStoreEngine({
      storage: storage1,
      deviceId: 'device-alice',
      fetchFn: mockFetch as any,
    });

    const engine2 = new LocalStoreEngine({
      storage: storage2,
      deviceId: 'device-bob',
      fetchFn: mockFetch as any,
    });

    // Pair Engine 2 with Alice's Master Key
    engine2.setMasterKey(engine1.getMasterKeyBase64());

    // Alice creates 2 bookmarks
    engine1.addBookmark({ url: 'https://eff.org', title: 'Electronic Frontier Foundation' });
    engine1.addBookmark({ url: 'https://signal.org', title: 'Signal Messenger' });
    expect(engine1.getBookmarks().length).toBe(2);

    // Alice syncs (pushes 2 deltas to mock relay)
    const aliceSync = await engine1.sync();
    expect(aliceSync.success).toBe(true);
    expect(aliceSync.pushedCount).toBe(2);

    // Bob syncs (pulls 2 deltas and decrypts with Alice's master key)
    const bobSync = await engine2.sync();
    expect(bobSync.success).toBe(true);
    expect(bobSync.pulledCount).toBe(2);
    expect(engine2.getBookmarks().length).toBe(2);
    expect(engine2.getBookmarks().some((b) => b.title === 'Signal Messenger')).toBe(true);

    // Alice deletes EFF bookmark
    const effBookmark = engine1.getBookmarks().find((b) => b.url === 'https://eff.org')!;
    engine1.deleteBookmark(effBookmark.id);
    await engine1.sync();

    // Bob syncs -> Bob's EFF bookmark is removed and will not resurface
    await engine2.sync();
    expect(engine2.getBookmarks().length).toBe(1);
    expect(engine2.getBookmarks()[0]!.title).toBe('Signal Messenger');
  });

  it('exports and restores full backup payloads cleanly', async () => {
    const storage1 = new MemoryStorageAdapter();
    const engine1 = new LocalStoreEngine({ storage: storage1 });

    engine1.addBookmark({ url: 'https://kernel.org', title: 'Linux Kernel' });
    engine1.addTag('linux', '#10b981');
    engine1.addCollection('OS Architecture', '#3b82f6');

    const backup = engine1.exportBackup();
    expect(backup.bookmarks.length).toBe(1);
    expect(backup.tags.length).toBe(1);
    expect(backup.collections.length).toBe(1);

    const storage2 = new MemoryStorageAdapter();
    const engine2 = new LocalStoreEngine({ storage: storage2 });
    const res = await engine2.restoreBackup(backup);

    expect(res.success).toBe(true);
    expect(engine2.getBookmarks().length).toBe(1);
    expect(engine2.getBookmarks()[0]!.title).toBe('Linux Kernel');
    expect(engine2.getMasterKeyBase64()).toBe(engine1.getMasterKeyBase64());
  });

  it('preserves active account master key and queues sync deltas when restoring while signed in', async () => {
    const engine1 = new LocalStoreEngine({ storage: new MemoryStorageAdapter() });
    engine1.addCollection('Docs', '#3b82f6');
    engine1.addBookmark({ url: 'https://example.org', title: 'Example Org' });
    const backup = engine1.exportBackup();

    const engine2 = new LocalStoreEngine({ storage: new MemoryStorageAdapter() });
    const accountMasterKey = engine2.getMasterKeyBase64();
    engine2.setAuthToken('test-token');

    const res = engine2.restoreBackup(backup);
    expect(res.success).toBe(true);
    expect(engine2.getMasterKeyBase64()).toBe(accountMasterKey);
    expect(engine2.getMasterKeyBase64()).not.toBe(engine1.getMasterKeyBase64());
    expect(engine2.getPendingDeltasCount()).toBe(2);
  });

  it('restores active bookmarks from an explicit backup even after local deletion tombstones', () => {
    const engine = new LocalStoreEngine({ storage: new MemoryStorageAdapter() });
    const bookmark = engine.addBookmark({ url: 'https://tesserabm.pages.dev', title: 'Tessera' });
    const backup = engine.exportBackup();

    engine.deleteBookmark(bookmark.id);
    engine.emptyTrash();
    expect(engine.getBookmarks().length).toBe(0);

    const res = engine.restoreBackup(backup);
    expect(res.success).toBe(true);
    expect(res.restoredCount).toBe(1);
    expect(engine.getBookmarks().length).toBe(1);
    expect(engine.getBookmarks()[0]!.id).toBe(bookmark.id);
    expect(engine.getPendingDeltasCount()).toBeGreaterThanOrEqual(1);
  });

  it('syncs private vault config, deferred vault bookmarks on unlock, vault wipe, and tags across devices', async () => {
    const relayLog: Array<{ seq: number; delta: any }> = [];
    const createTransport = () => ({
      async push({ deltas }: { deltas: any[] }) {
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
        const slice = relayLog.filter((entry) => entry.seq > sinceCursor).map((entry) => entry.delta);
        return {
          success: true,
          deltas: slice,
          nextCursor: relayLog.length,
          hasMore: false,
        };
      },
    });

    const engineA = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      syncTransport: createTransport(),
    });
    const engineB = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      syncTransport: createTransport(),
    });
    engineB.setMasterKey(engineA.getMasterKeyBase64());

    // 1. Setup Private Vault + add vault bookmark + tag on Device A
    const setupRes = engineA.setupVault('1234567');
    expect(setupRes.success).toBe(true);
    engineA.addBookmark({ url: 'https://secret.example', title: 'Secret Note', isVault: true });
    engineA.addTag('classified');
    await engineA.sync();

    // 2. Device B syncs while vault is locked/unconfigured: gets config + tag, defers vault bookmark
    expect(engineB.getVaultConfig().isConfigured).toBe(false);
    await engineB.sync();
    expect(engineB.getVaultConfig().isConfigured).toBe(true);
    expect(engineB.getTags().some((t) => t.name === 'classified')).toBe(true);

    // 3. Unlocking Device B with the synced PIN immediately replays the deferred vault bookmark
    const unlockRes = await engineB.unlockVaultAsync('1234567');
    expect(unlockRes.success).toBe(true);
    const vaultItems = engineB.getBookmarks().filter((b) => b.isVault);
    expect(vaultItems.length).toBe(1);
    expect(vaultItems[0]!.title).toBe('Secret Note');

    // 4. Tag deletion syncs to Device B
    expect(engineA.deleteTag('classified')).toBe(true);
    await engineA.sync();
    await engineB.sync();
    expect(engineB.getTags().some((t) => t.name === 'classified')).toBe(false);

    // 5. Vault wipe on Device A mirrors onto Device B
    engineA.wipeVault();
    await engineA.sync();
    await engineB.sync();
    expect(engineB.getVaultConfig().isConfigured).toBe(false);
    expect(engineB.getBookmarks().filter((b) => b.isVault).length).toBe(0);
  });

  it('seeds and clears demo data without creating sync deltas or affecting real user items', () => {
    const engine = new LocalStoreEngine({ storage: new MemoryStorageAdapter() });
    const now = new Date().toISOString();

    engine.seedDemoData({
      collections: [
        { id: 'demo-col-1', name: 'Demo', color: '#3b82f6', parentId: null, sortOrder: 0, createdAt: now, updatedAt: now },
      ],
      tags: [
        { id: 'demo-tag-1', name: 'demo', color: '#0891b2', createdAt: now, updatedAt: now },
      ],
      bookmarks: [
        {
          id: 'demo-bm-1',
          url: 'https://example.com',
          title: 'Demo Bookmark',
          description: '',
          notes: '',
          faviconUrl: '',
          previewImageUrl: '',
          tags: ['demo'],
          collectionId: 'demo-col-1',
          isVault: false,
          isArchived: false,
          isFavorite: false,
          isPinned: false,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          versionClock: {},
        },
      ],
    });

    expect(engine.getBookmarks().length).toBe(1);
    expect(engine.getPendingDeltasCount()).toBe(0);

    // User adds a real bookmark alongside demo data, then clears demo items.
    const real = engine.addBookmark({ url: 'https://real.example', title: 'Real Bookmark' });
    expect(engine.clearDemoData()).toBe(1);
    expect(engine.getBookmarks().map((b) => b.id)).toEqual([real.id]);
    expect(engine.getCollections().length).toBe(0);
    expect(engine.getTags().length).toBe(0);
  });

  it('deletes collections and tags safely unlinking bookmarks', () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({ storage });

    const col = engine.addCollection('Research');
    const tag = engine.addTag('academic');

    const b = engine.addBookmark({
      url: 'https://arxiv.org',
      title: 'arXiv',
      collectionId: col.id,
      tags: ['academic', 'papers'],
    });

    expect(b.collectionId).toBe(col.id);
    expect(engine.getCollections().length).toBe(1);

    // Delete Collection
    const colDeleted = engine.deleteCollection(col.id);
    expect(colDeleted).toBe(true);
    expect(engine.getCollections().length).toBe(0);
    // Bookmark remains, collectionId is unlinked
    expect(engine.getBookmarks()[0]!.collectionId).toBe(null);

    // Delete Tag
    const tagDeleted = engine.deleteTag('academic');
    expect(tagDeleted).toBe(true);
    expect(engine.getTags().length).toBe(1);
    expect(engine.getTags()[0]!.name).toBe('papers');
    // Tag unlinked from bookmark
    expect(engine.getBookmarks()[0]!.tags).toEqual(['papers']);
  });

  it('encrypts vault bookmarks at rest in storage and unseals seamlessly upon unlock', () => {
    const storage = new MemoryStorageAdapter();
    const engine1 = new LocalStoreEngine({ storage, deviceId: 'vault-node' });

    // Setup vault with 7-digit PIN directly through engine seam
    const setupRes = engine1.setupVault('1234567');
    expect(setupRes.success).toBe(true);
    expect(engine1.isVaultUnlocked()).toBe(true);
    expect(engine1.getVaultConfig().isConfigured).toBe(true);

    // Add sensitive vault bookmark
    const vb = engine1.addBookmark({
      url: 'https://proton.me/mail/secret',
      title: 'Confidential Mailbox',
      notes: 'Super secret private recovery keys',
      isVault: true,
    });

    expect(vb.url).toBe('https://proton.me/mail/secret');
    expect(vb.title).toBe('Confidential Mailbox');

    // Inspect storage at rest: verify plaintext URL and notes are NOT in storage!
    const rawStorage = storage.getItem('tessera_v1_bookmarks');
    expect(rawStorage).toBeDefined();
    expect(rawStorage!.includes('https://proton.me/mail/secret')).toBe(false);
    expect(rawStorage!.includes('Super secret private recovery keys')).toBe(false);
    expect(rawStorage!.includes('ciphertext')).toBe(true);

    // Verify vaultConfig is persisted in storage
    const rawVaultConfig = storage.getItem('tessera_v1_vaultConfig');
    expect(rawVaultConfig).toBeDefined();
    expect(JSON.parse(rawVaultConfig!).isConfigured).toBe(true);

    // Lock vault
    engine1.lockVault();
    expect(engine1.isVaultUnlocked()).toBe(false);
    expect(engine1.getBookmarks()[0]!.url).toBe('');

    // Re-instantiate engine from storage (simulating page reload while vault is locked)
    const engine2 = new LocalStoreEngine({ storage, deviceId: 'vault-node' });
    expect(engine2.getBookmarks().length).toBe(1);
    expect(engine2.getBookmarks()[0]!.url).toBe('');
    expect(engine2.getBookmarks()[0]!.title).toBe('Locked Vault Item');
    expect(engine2.getVaultConfig().isConfigured).toBe(true);

    // Test incorrect PIN unlocks fail and decrement remaining attempts
    const wrongResult = engine2.unlockVault('0000000');
    expect(wrongResult.success).toBe(false);
    if (!wrongResult.success) {
      expect(wrongResult.remainingAttempts).toBe(4);
      expect(wrongResult.wiped).toBe(false);
    }
    expect(engine2.getVaultConfig().failedAttempts).toBe(1);

    // Unlock engine2 with valid 7-digit PIN (no external config needed!)
    const unlocked = engine2.unlockVault('1234567');
    expect(unlocked.success).toBe(true);
    expect(engine2.isVaultUnlocked()).toBe(true);
    expect(engine2.getVaultConfig().failedAttempts).toBe(0);
    expect(engine2.getBookmarks()[0]!.url).toBe('https://proton.me/mail/secret');
    expect(engine2.getBookmarks()[0]!.title).toBe('Confidential Mailbox');
    expect(engine2.getBookmarks()[0]!.notes).toBe('Super secret private recovery keys');
  });

  it('wipes vault data when max failed unlock attempts is reached', () => {
    const storage = new MemoryStorageAdapter();
    const engine = new LocalStoreEngine({ storage, deviceId: 'vault-wipe-test' });

    engine.setupVault('1234567');
    engine.addBookmark({
      url: 'https://topsecret.org',
      title: 'Top Secret Document',
      isVault: true,
    });
    engine.lockVault();

    // Fail 4 times
    for (let i = 0; i < 4; i++) {
      const res = engine.unlockVault('9999999');
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.wiped).toBe(false);
        expect(res.remainingAttempts).toBe(4 - i);
      }
    }

    // 5th failure triggers auto-wipe
    const wipeRes = engine.unlockVault('9999999');
    expect(wipeRes.success).toBe(false);
    if (!wipeRes.success) {
      expect(wipeRes.wiped).toBe(true);
      expect(wipeRes.remainingAttempts).toBe(0);
    }

    // Vault bookmarks should be removed and vault unconfigured
    expect(engine.getBookmarks().length).toBe(0);
    expect(engine.getVaultConfig().isConfigured).toBe(false);
    expect(engine.isVaultUnlocked()).toBe(false);
  });

  it('normalizes and parses curated Lucide and Unicode emoji collection icons safely', () => {
    expect(normalizeCollectionIcon('lucide:code')).toBe('lucide:code');
    expect(normalizeCollectionIcon(formatLucideCollectionIcon('graduation-cap'))).toBe(
      'lucide:graduation-cap',
    );
    expect(normalizeCollectionIcon('lucide:align-horizontal-distribute-center')).toBe(
      'lucide:align-horizontal-distribute-center',
    );
    expect(parseCollectionIcon('lucide:shield')).toEqual({ kind: 'lucide', name: 'shield' });
    expect(parseCollectionIcon('📚')).toEqual({ kind: 'emoji', value: '📚' });
    expect(getCollectionSelectPrefix('📚')).toBe('📚 ');
    expect(getCollectionSelectPrefix('lucide:book')).toBe('');
    expect(normalizeHexColor('#FF5733')).toBe('#ff5733');
    expect(normalizeHexColor('red')).toBeUndefined();
    expect(searchCollectionEmojis('rocket').some((e) => e.emoji === '🚀')).toBe(true);
    expect(searchCollectionEmojis('', 'Travel & Places').length).toBeGreaterThan(10);

    // Reject malformed keys, URLs, markup, plain identifiers, and oversized values.
    expect(normalizeCollectionIcon('lucide:../../evil')).toBeUndefined();
    expect(normalizeCollectionIcon('lucide:Bad Key!')).toBeUndefined();
    expect(normalizeCollectionIcon('lucide:')).toBeUndefined();
    expect(normalizeCollectionIcon(`lucide:${'a'.repeat(60)}`)).toBeUndefined();
    expect(normalizeCollectionIcon('https://example.com/icon.png')).toBeUndefined();
    expect(normalizeCollectionIcon('data:image/svg+xml,<svg/>')).toBeUndefined();
    expect(normalizeCollectionIcon('folder')).toBeUndefined();
    expect(normalizeCollectionIcon('📚'.repeat(40))).toBeUndefined();
    expect(normalizeCollectionIcon('   ')).toBeUndefined();
  });

  it('creates, updates, clears, and syncs collection icons and nested subcollections', async () => {
    const globalChangelog: { cursor: number; delta: SyncDelta }[] = [];
    let globalCursor = 0;

    const mockFetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const urlStr = url.toString();
      const body = init?.body ? JSON.parse(init.body as string) : {};

      if (urlStr.includes('/api/sync/push')) {
        const deltas = body.deltas as SyncDelta[];
        for (const delta of deltas) {
          globalCursor++;
          globalChangelog.push({ cursor: globalCursor, delta });
        }
        return new Response(JSON.stringify({ globalCursor, acceptedCount: deltas.length }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (urlStr.includes('/api/sync/pull')) {
        const since = body.sinceCursor || 0;
        const matching = globalChangelog.filter((c) => c.cursor > since);
        const nextCursor = matching.length > 0 ? matching[matching.length - 1]!.cursor : since;
        return new Response(
          JSON.stringify({
            deltas: matching.map((m) => m.delta),
            nextCursor,
            hasMore: false,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('Not Found', { status: 404 });
    };

    const engineA = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'device-a',
      fetchFn: mockFetch as typeof fetch,
    });
    const engineB = new LocalStoreEngine({
      storage: new MemoryStorageAdapter(),
      deviceId: 'device-b',
      fetchFn: mockFetch as typeof fetch,
    });
    engineB.setMasterKey(engineA.getMasterKeyBase64());

    const work = engineA.addCollection(
      'Work',
      '#38bdf8',
      null,
      'Job & projects',
      'lucide:briefcase',
      '#f97316',
    );
    const personal = engineA.addCollection('Personal', '#10b981', null, undefined, '🏠');
    const workDocs = engineA.addCollection('Docs', '#6366f1', work.id, undefined, '📄');
    const personalDocs = engineA.addCollection('Docs', '#f59e0b', personal.id, undefined, 'lucide:book');

    expect(work.icon).toBe('lucide:briefcase');
    expect(work.iconColor).toBe('#f97316');
    expect(personal.icon).toBe('🏠');
    expect(workDocs.parentId).toBe(work.id);
    expect(personalDocs.parentId).toBe(personal.id);
    expect(getCollectionDescendantIds(engineA.getCollections(), work.id)).toEqual([workDocs.id]);

    // Prevent circular reparenting (root cannot move under its own child).
    expect(engineA.updateCollection(work.id, { parentId: workDocs.id })).toBeNull();

    // Preserves existing icon and iconColor when renaming/updating description only.
    const renamed = engineA.updateCollection(work.id, { name: 'Engineering' });
    expect(renamed?.name).toBe('Engineering');
    expect(renamed?.icon).toBe('lucide:briefcase');
    expect(renamed?.iconColor).toBe('#f97316');

    // Clears icon and iconColor cleanly when passed empty string or null.
    const cleared = engineA.updateCollection(personalDocs.id, { icon: '', iconColor: null });
    expect(cleared?.icon).toBeUndefined();
    expect(cleared?.iconColor).toBeUndefined();

    // Rejects unsafe URL icons on add/update.
    const unsafe = engineA.addCollection('Unsafe', '#ef4444', null, undefined, 'https://evil.test/x.png');
    expect(unsafe.icon).toBeUndefined();

    await engineA.sync();
    await engineB.sync();

    const syncedCols = engineB.getCollections();
    expect(syncedCols.length).toBe(5);
    expect(syncedCols.find((c) => c.id === work.id)?.icon).toBe('lucide:briefcase');
    expect(syncedCols.find((c) => c.id === work.id)?.iconColor).toBe('#f97316');
    expect(syncedCols.find((c) => c.id === work.id)?.name).toBe('Engineering');
    expect(syncedCols.find((c) => c.id === personal.id)?.icon).toBe('🏠');
    expect(syncedCols.find((c) => c.id === workDocs.id)?.parentId).toBe(work.id);
    expect(syncedCols.find((c) => c.id === personalDocs.id)?.parentId).toBe(personal.id);
    expect(syncedCols.find((c) => c.id === personalDocs.id)?.icon).toBeUndefined();
  });
});
