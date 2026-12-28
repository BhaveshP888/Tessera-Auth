import { afterEach, describe, expect, it } from 'bun:test';
import {
  base64ToUint8Array,
  deriveAuthAndEncryptionKeysAsync,
  deriveRecordKey,
  generateMasterKey,
  buildDeltaAad,
  sealRecord,
  uint8ArrayToBase64,
  wrapMasterKey,
} from '@tessera/core';
import type { Bookmark, Collection, SyncDelta, User } from '@tessera/schemas';

import {
  DEFAULT_SERVER_URL,
  EXTENSION_SERVER_URL_KEY,
  type ChromeStorageAreaLike,
} from '../src/shared/storage-adapter.js';
import {
  VAULT_SESSION_STORAGE_KEY,
  type ChromeSessionStorageLike,
} from '../src/shared/vault-bridge.js';
import { initExtensionStore, useExtensionStore } from '../src/shared/useExtensionStore.js';

interface MockLocalStorage extends ChromeStorageAreaLike {
  snapshot: () => Record<string, unknown>;
}

interface MockSessionStorage extends ChromeSessionStorageLike {
  snapshot: () => Record<string, unknown>;
}

function createMockLocalStorage(initial: Record<string, unknown> = {}): MockLocalStorage {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
      await Promise.resolve();
      if (keys === undefined || keys === null) {
        return Object.fromEntries(data.entries());
      }
      const keyList = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of keyList) {
        if (data.has(key)) {
          result[key] = data.get(key);
        }
      }
      return result;
    },
    async set(items: Record<string, unknown>): Promise<void> {
      await Promise.resolve();
      for (const [key, value] of Object.entries(items)) {
        data.set(key, value);
      }
    },
    async remove(keys: string | string[]): Promise<void> {
      await Promise.resolve();
      const keyList = Array.isArray(keys) ? keys : [keys];
      for (const key of keyList) {
        data.delete(key);
      }
    },
    snapshot(): Record<string, unknown> {
      return Object.fromEntries(data.entries());
    },
  };
}

function createMockSessionStorage(initial: Record<string, unknown> = {}): MockSessionStorage {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
      await Promise.resolve();
      if (keys === undefined || keys === null) {
        return Object.fromEntries(data.entries());
      }
      const keyList = Array.isArray(keys) ? keys : [keys];
      const result: Record<string, unknown> = {};
      for (const key of keyList) {
        if (data.has(key)) {
          result[key] = data.get(key);
        }
      }
      return result;
    },
    async set(items: Record<string, unknown>): Promise<void> {
      await Promise.resolve();
      for (const [key, value] of Object.entries(items)) {
        data.set(key, value);
      }
    },
    async remove(keys: string | string[]): Promise<void> {
      await Promise.resolve();
      const keyList = Array.isArray(keys) ? keys : [keys];
      for (const key of keyList) {
        data.delete(key);
      }
    },
    async setAccessLevel(): Promise<void> {
      await Promise.resolve();
    },
    snapshot(): Record<string, unknown> {
      return Object.fromEntries(data.entries());
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const originalChrome = (globalThis as { chrome?: unknown }).chrome;

afterEach(() => {
  if (originalChrome === undefined) {
    delete (globalThis as { chrome?: unknown }).chrome;
  } else {
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
  }
});

describe('useExtensionStore', () => {
  it('blocks addBookmark and updateBookmark for Vault items when Vault is locked', async () => {
    const localArea = createMockLocalStorage();
    const sessionArea = createMockSessionStorage();
    const mockFetch = (async () => jsonResponse({ error: 'offline' }, 503)) as typeof fetch;

    await initExtensionStore({
      storageArea: localArea,
      sessionArea,
      fetchFn: mockFetch,
    });

    // 1. Fail closed on addBookmark({ isVault: true }) while locked
    const vaultRes = await useExtensionStore.getState().addBookmark({
      url: 'https://secret.example',
      title: 'S',
      isVault: true,
    });

    expect(vaultRes).toEqual({
      success: false,
      error: 'Unlock Private Vault before saving to Vault.',
    });
    expect(useExtensionStore.getState().bookmarks).toHaveLength(0);
    expect(useExtensionStore.getState().pendingDeltasCount).toBe(0);

    const localSnapshot = localArea.snapshot();
    expect(localSnapshot['tessera_v1_bookmarks']).toBeUndefined();
    expect(localSnapshot['tessera_v1_pendingDeltas']).toBeUndefined();

    // 2. Normal library bookmark succeeds, then moving it to Vault while locked fails closed
    const libRes = await useExtensionStore.getState().addBookmark({
      url: 'https://public.example',
      title: 'Public',
    });
    expect(libRes.success).toBe(true);
    expect(libRes.bookmark).toBeDefined();

    const moveRes = await useExtensionStore
      .getState()
      .updateBookmark(libRes.bookmark!.id, { isVault: true });
    expect(moveRes).toEqual({
      success: false,
      error: 'Unlock Private Vault before saving to Vault.',
    });
    expect(useExtensionStore.getState().bookmarks[0]?.isVault).toBe(false);
  });

  it('rejects non-HTTP(S) bookmark URLs and invalid server URLs via validateHttpUrl / validateServerUrl', async () => {
    const localArea = createMockLocalStorage();
    const sessionArea = createMockSessionStorage();
    const mockFetch = (async () => jsonResponse({}, 200)) as typeof fetch;

    await initExtensionStore({
      storageArea: localArea,
      sessionArea,
      fetchFn: mockFetch,
    });

    const jsRes = await useExtensionStore.getState().addBookmark({
      url: 'javascript:alert(1)',
      title: 'Bad',
    });
    expect(jsRes).toEqual({
      success: false,
      error: 'Only http:// and https:// URLs are supported.',
    });

    const dataRes = await useExtensionStore.getState().addBookmark({
      url: 'data:text/html,<script>alert(1)</script>',
      title: 'Data Bad',
    });
    expect(dataRes).toEqual({
      success: false,
      error: 'Only http:// and https:// URLs are supported.',
    });

    expect(useExtensionStore.getState().bookmarks).toHaveLength(0);

    // Valid bookmark can be created, then invalid URL update is rejected
    const okRes = await useExtensionStore.getState().addBookmark({
      url: 'example.com/docs',
      title: 'Docs',
    });
    expect(okRes.success).toBe(true);
    expect(okRes.bookmark?.url).toBe('https://example.com/docs');

    const badUpdate = await useExtensionStore
      .getState()
      .updateBookmark(okRes.bookmark!.id, { url: 'file:///etc/passwd' });
    expect(badUpdate).toEqual({
      success: false,
      error: 'Only http:// and https:// URLs are supported.',
    });
    expect(useExtensionStore.getState().bookmarks[0]?.url).toBe('https://example.com/docs');

    // Server URL validation
    expect(useExtensionStore.getState().serverUrl).toBe(DEFAULT_SERVER_URL);
    const badServer = await useExtensionStore.getState().setServerUrl('javascript:alert(1)');
    expect(badServer.success).toBe(false);
    expect(useExtensionStore.getState().serverUrl).toBe(DEFAULT_SERVER_URL);

    const goodServer = await useExtensionStore.getState().setServerUrl('http://localhost:8787///');
    expect(goodServer).toEqual({ success: true, serverUrl: 'http://localhost:8787' });
    expect(useExtensionStore.getState().serverUrl).toBe('http://localhost:8787');
    expect(localArea.snapshot()[EXTENSION_SERVER_URL_KEY]).toBe('http://localhost:8787');
  });

  it('persists 32-byte Vault key strictly in chrome.storage.session on unlockVault and clears/masks on lockVault', async () => {
    const sentMessages: unknown[] = [];
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        sendMessage(msg: unknown) {
          sentMessages.push(msg);
          return Promise.resolve();
        },
      },
    };

    const localArea = createMockLocalStorage();
    const sessionArea = createMockSessionStorage();
    const mockFetch = (async () => jsonResponse({}, 200)) as typeof fetch;

    await initExtensionStore({
      storageArea: localArea,
      sessionArea,
      fetchFn: mockFetch,
    });

    const setupRes = await useExtensionStore.getState().setupVault('1234567');
    expect(setupRes.success).toBe(true);
    expect(useExtensionStore.getState().isVaultUnlocked).toBe(true);
    expect(sessionArea.snapshot()[VAULT_SESSION_STORAGE_KEY]).toBeDefined();

    // Save a Vault bookmark while unlocked
    const vaultSave = await useExtensionStore.getState().addBookmark({
      url: 'https://vault.secret.example/key',
      title: 'Vault Secret',
      isVault: true,
    });
    expect(vaultSave.success).toBe(true);
    expect(vaultSave.bookmark?.url).toBe('https://vault.secret.example/key');

    // Lock the Vault -> clears session storage and masks in-memory Vault items
    await useExtensionStore.getState().lockVault();
    expect(useExtensionStore.getState().isVaultUnlocked).toBe(false);
    expect(sessionArea.snapshot()).toEqual({});
    expect(useExtensionStore.getState().bookmarks[0]?.title).toBe('Locked Vault Item');
    expect(useExtensionStore.getState().bookmarks[0]?.url).toBe('');
    expect(sentMessages).toContainEqual({ type: 'TESSERA_VAULT_LOCKED' });

    // Editing or deleting locked Vault item fails closed
    const lockedUpdate = await useExtensionStore
      .getState()
      .updateBookmark(vaultSave.bookmark!.id, { title: 'Tamper' });
    expect(lockedUpdate.success).toBe(false);

    // Unlock with valid 7-digit PIN -> writes 32-byte key to session storage ONLY
    const unlockRes = await useExtensionStore.getState().unlockVault('1234567');
    expect(unlockRes).toEqual({ success: true });
    expect(useExtensionStore.getState().isVaultUnlocked).toBe(true);
    expect(useExtensionStore.getState().bookmarks[0]?.url).toBe('https://vault.secret.example/key');
    expect(useExtensionStore.getState().bookmarks[0]?.title).toBe('Vault Secret');
    expect(sentMessages).toContainEqual({ type: 'TESSERA_VAULT_UNLOCKED' });

    const sessionEntry = sessionArea.snapshot()[VAULT_SESSION_STORAGE_KEY] as
      | { keyB64: string; unlockedAt: number }
      | undefined;
    expect(sessionEntry).toBeDefined();
    expect(base64ToUint8Array(sessionEntry!.keyB64).byteLength).toBe(32);

    // Verify chrome.storage.local never stores the session key
    const localSnapshot = localArea.snapshot();
    expect(localSnapshot[VAULT_SESSION_STORAGE_KEY]).toBeUndefined();
    expect(JSON.stringify(localSnapshot)).not.toContain(sessionEntry!.keyB64);
    expect(JSON.stringify(localSnapshot)).not.toContain('https://vault.secret.example/key');

    // Re-hydrating another view while session key is still present restores unlocked Vault
    await initExtensionStore({
      storageArea: localArea,
      sessionArea,
      fetchFn: mockFetch,
    });
    expect(useExtensionStore.getState().isVaultUnlocked).toBe(true);
    expect(useExtensionStore.getState().bookmarks[0]?.url).toBe('https://vault.secret.example/key');

    // Locking again clears session storage and masks Vault items
    await useExtensionStore.getState().lockVault();
    expect(useExtensionStore.getState().isVaultUnlocked).toBe(false);
    expect(sessionArea.snapshot()).toEqual({});
    expect(useExtensionStore.getState().bookmarks[0]?.url).toBe('');
    expect(useExtensionStore.getState().bookmarks[0]?.title).toBe('Locked Vault Item');
  });

  it('guards logout when pendingDeltasCount > 0 or local-only Vault exists and wipes all user keys on force: true', async () => {
    const serverUrl = 'https://tesserabm.vercel.app';
    const localArea = createMockLocalStorage({
      [EXTENSION_SERVER_URL_KEY]: serverUrl,
      tessera_v1_authToken: 'jwt-access-token',
      tessera_v1_refreshToken: 'jwt-refresh-token',
      tessera_v1_authUser: JSON.stringify({
        id: '11111111-1111-4111-8111-111111111111',
        email: 'user@example.com',
        totpEnabled: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    });
    const sessionArea = createMockSessionStorage();

    let pushShouldSucceed = false;
    let logoutCalled = false;
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/sync/push')) {
        if (!pushShouldSucceed) {
          return jsonResponse({ error: 'Relay unavailable' }, 503);
        }
        return jsonResponse({ success: true });
      }
      if (url.endsWith('/api/sync/pull')) {
        return jsonResponse({ deltas: [], nextCursor: 0, hasMore: false });
      }
      if (url.endsWith('/api/auth/logout')) {
        logoutCalled = true;
        return jsonResponse({ success: true });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    await initExtensionStore({
      storageArea: localArea,
      sessionArea,
      fetchFn: mockFetch,
    });

    expect(useExtensionStore.getState().isAuthenticated).toBe(true);

    // Create a bookmark while push fails so pendingDeltasCount === 1
    const addRes = await useExtensionStore.getState().addBookmark({
      url: 'https://unsynced.example',
      title: 'Unsynced',
    });
    expect(addRes.success).toBe(true);
    expect(useExtensionStore.getState().pendingDeltasCount).toBe(1);

    const oldMasterKey = localArea.snapshot()['tessera_v1_masterKey'];
    const oldDeviceId = localArea.snapshot()['tessera_v1_deviceId'];

    // Unforced logout must ask for confirmation
    const guardedRes = await useExtensionStore.getState().logout();
    expect(guardedRes).toEqual({
      success: false,
      requiresConfirmation: true,
      pendingCount: 1,
      hasLocalOnlyVault: false,
    });
    expect(useExtensionStore.getState().isAuthenticated).toBe(true);
    expect(useExtensionStore.getState().bookmarks).toHaveLength(1);

    // Also configure a local-only Vault so session storage is populated
    await useExtensionStore.getState().setupVault('7654321');
    expect(sessionArea.snapshot()[VAULT_SESSION_STORAGE_KEY]).toBeDefined();

    // syncFirst: true when push still fails must NOT wipe data
    const failedSyncLogout = await useExtensionStore.getState().logout({ syncFirst: true });
    expect(failedSyncLogout.success).toBe(false);
    expect(failedSyncLogout.requiresConfirmation).toBe(true);
    expect(useExtensionStore.getState().isAuthenticated).toBe(true);

    // Force logout wipes all user data from chrome.storage.local, clears session storage, and resets store
    const forcedRes = await useExtensionStore.getState().logout({ force: true });
    expect(forcedRes).toEqual({ success: true });
    expect(logoutCalled).toBe(true);
    expect(sessionArea.snapshot()).toEqual({});

    const state = useExtensionStore.getState();
    expect(state.isAuthenticated).toBe(false);
    expect(state.user).toBeNull();
    expect(state.bookmarks).toEqual([]);
    expect(state.collections).toEqual([]);
    expect(state.tags).toEqual([]);
    expect(state.pendingDeltasCount).toBe(0);
    expect(state.isVaultUnlocked).toBe(false);
    expect(state.vaultConfig.isConfigured).toBe(false);

    const wipedSnapshot = localArea.snapshot();
    expect(wipedSnapshot[EXTENSION_SERVER_URL_KEY]).toBe(serverUrl);
    expect(wipedSnapshot['tessera_v1_authToken']).toBeUndefined();
    expect(wipedSnapshot['tessera_v1_authUser']).toBeUndefined();
    expect(wipedSnapshot['tessera_v1_refreshToken']).toBeUndefined();
    expect(wipedSnapshot['tessera_v1_bookmarks']).toBeUndefined();
    expect(wipedSnapshot['tessera_v1_pendingDeltas']).toBeUndefined();
    expect(wipedSnapshot['tessera_v1_vaultConfig']).toBeUndefined();
    expect(wipedSnapshot['tessera_v1_deletedTombstones']).toBeUndefined();
    // Fresh clean LocalStoreEngine generates a brand new masterKey & deviceId
    expect(wipedSnapshot['tessera_v1_masterKey']).not.toBe(oldMasterKey);
    expect(wipedSnapshot['tessera_v1_deviceId']).not.toBe(oldDeviceId);

    // Verify syncFirst: true succeeds when sync pushes cleanly
    await localArea.set({
      tessera_v1_authToken: 'jwt-token-2',
      tessera_v1_authUser: JSON.stringify({
        id: '22222222-2222-4222-8222-222222222222',
        email: 'user2@example.com',
        totpEnabled: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    });
    await initExtensionStore({ storageArea: localArea, sessionArea, fetchFn: mockFetch });
    await useExtensionStore.getState().addBookmark({ url: 'https://pending2.example', title: 'P2' });
    expect(useExtensionStore.getState().pendingDeltasCount).toBe(1);

    pushShouldSucceed = true;
    const syncLogout = await useExtensionStore.getState().logout({ syncFirst: true });
    expect(syncLogout).toEqual({ success: true });
    expect(useExtensionStore.getState().isAuthenticated).toBe(false);
    expect(useExtensionStore.getState().bookmarks).toEqual([]);
  });

  it('handles login + verify2FA by unwrapping Master Key, refreshing synced bookmarks/collections, and wiping closure credentials', async () => {
    const email = 'alice@tessera.example';
    const password = 'CorrectHorseBatteryStaple!99';
    const remoteMasterKey = generateMasterKey();
    const { authKeyHash, encKey } = await deriveAuthAndEncryptionKeysAsync(email, password);
    const wrappedEnvelope = wrapMasterKey(remoteMasterKey, encKey);

    const user: User = {
      id: '33333333-3333-4333-8333-333333333333',
      email,
      totpEnabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const remoteCollection: Collection = {
      id: 'c-work-1',
      name: 'Engineering',
      color: '#38bdf8',
      parentId: null,
      sortOrder: 0,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    };

    const remoteBookmark: Bookmark = {
      id: 'b-remote-1',
      url: 'https://localfirstweb.dev',
      title: 'Local-First Web',
      description: 'Synced from cloud',
      notes: '',
      faviconUrl: 'https://localfirstweb.dev/favicon.ico',
      previewImageUrl: '',
      tags: ['architecture'],
      collectionId: remoteCollection.id,
      isVault: false,
      isArchived: false,
      isFavorite: true,
      isPinned: false,
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
      deletedAt: null,
      versionClock: { 'device-web': 1 },
    };

    const colSealed = sealRecord(
      deriveRecordKey(remoteMasterKey, remoteCollection.id),
      remoteCollection,
      buildDeltaAad('collection', remoteCollection.id),
    );
    const bmSealed = sealRecord(
      deriveRecordKey(remoteMasterKey, remoteBookmark.id),
      remoteBookmark,
      buildDeltaAad('bookmark', remoteBookmark.id),
    );

    const deltas: SyncDelta[] = [
      {
        id: 'delta-col-1',
        entityType: 'collection',
        entityId: remoteCollection.id,
        deviceId: 'device-web',
        lamportTs: 1,
        vectorClock: { 'device-web': 1 },
        ciphertext: colSealed.ciphertext,
        nonce: colSealed.nonce,
        createdAt: '2026-06-01T00:00:00.000Z',
      },
      {
        id: 'delta-bm-1',
        entityType: 'bookmark',
        entityId: remoteBookmark.id,
        deviceId: 'device-web',
        lamportTs: 1,
        vectorClock: { 'device-web': 1 },
        ciphertext: bmSealed.ciphertext,
        nonce: bmSealed.nonce,
        createdAt: '2026-06-01T00:00:00.000Z',
      },
    ];

    const localArea = createMockLocalStorage();
    const sessionArea = createMockSessionStorage();

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

      if (url.endsWith('/api/auth/login')) {
        expect(body['email']).toBe(email);
        expect(body['authKeyHash']).toBe(authKeyHash);
        return jsonResponse({
          requires2FA: true,
          challengeToken: 'challenge-xyz',
        });
      }

      if (url.endsWith('/api/auth/2fa/verify')) {
        expect(body['challengeToken']).toBe('challenge-xyz');
        expect(body['code']).toBe('123456');
        return jsonResponse({
          accessToken: 'access-token-2fa',
          refreshToken: 'refresh-token-2fa',
          expiresIn: 900,
          user,
          wrappedMasterKey: wrappedEnvelope.wrappedMasterKey,
          wrappedMasterKeyNonce: wrappedEnvelope.wrappedMasterKeyNonce,
        });
      }

      if (url.endsWith('/api/sync/pull')) {
        return jsonResponse({
          deltas,
          nextCursor: 2,
          hasMore: false,
        });
      }

      return jsonResponse({}, 404);
    }) as typeof fetch;

    await initExtensionStore({
      storageArea: localArea,
      sessionArea,
      fetchFn: mockFetch,
    });

    const loginRes = await useExtensionStore.getState().login(email, password);
    expect(loginRes).toEqual({
      success: true,
      requires2FA: true,
      challengeToken: 'challenge-xyz',
    });

    const midState = useExtensionStore.getState();
    expect(midState.requires2FA).toBe(true);
    expect(midState.challengeToken).toBe('challenge-xyz');
    expect(midState.isAuthenticated).toBe(false);
    // Ensure password and tempEmail are never stored in Zustand state or chrome.storage
    expect('tempEmail' in midState).toBe(false);
    expect('tempPassword' in midState).toBe(false);
    expect(JSON.stringify(localArea.snapshot())).not.toContain(password);
    expect(JSON.stringify(localArea.snapshot())).not.toContain(email);
    expect(JSON.stringify(sessionArea.snapshot())).not.toContain(password);
    expect(JSON.stringify(sessionArea.snapshot())).not.toContain(email);

    const verifyRes = await useExtensionStore.getState().verify2FA('123456');
    expect(verifyRes.success).toBe(true);
    expect(verifyRes.user).toEqual(user);

    const postState = useExtensionStore.getState();
    expect(postState.isAuthenticated).toBe(true);
    expect(postState.user).toEqual(user);
    expect(postState.requires2FA).toBe(false);
    expect(postState.challengeToken).toBeNull();
    expect(postState.collections).toHaveLength(1);
    expect(postState.collections[0]?.name).toBe('Engineering');
    expect(postState.bookmarks).toHaveLength(1);
    expect(postState.bookmarks[0]?.url).toBe('https://localfirstweb.dev');
    expect(postState.bookmarks[0]?.title).toBe('Local-First Web');
    expect(localArea.snapshot()['tessera_v1_masterKey']).toBe(uint8ArrayToBase64(remoteMasterKey));

    // Verify closure tempEmail/tempPassword were wiped after verify2FA
    const replayRes = await useExtensionStore.getState().verify2FA('123456');
    expect(replayRes.success).toBe(false);

    // Verify resetTwoFactorChallenge wipes closure credentials as well
    const secondLogin = await useExtensionStore.getState().login(email, password);
    expect(secondLogin.requires2FA).toBe(true);
    useExtensionStore.getState().resetTwoFactorChallenge();
    expect(useExtensionStore.getState().requires2FA).toBe(false);
    expect(useExtensionStore.getState().challengeToken).toBeNull();
    const afterResetVerify = await useExtensionStore.getState().verify2FA('123456');
    expect(afterResetVerify.success).toBe(false);
  });

  it('supports toggles, delete, collections, checkSession, and reloadFromExternalStorage', async () => {
    const sentMessages: unknown[] = [];
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        sendMessage(msg: unknown) {
          sentMessages.push(msg);
          return Promise.resolve();
        },
      },
    };

    const user: User = {
      id: '44444444-4444-4444-8444-444444444444',
      email: 'bob@tessera.example',
      totpEnabled: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const localArea = createMockLocalStorage({
      tessera_v1_authToken: 'valid-token',
      tessera_v1_authUser: JSON.stringify(user),
    });
    const sessionArea = createMockSessionStorage();

    let sessionValid = true;
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/auth/me')) {
        return sessionValid ? jsonResponse({ user }) : jsonResponse({ error: 'Unauthorized' }, 401);
      }
      if (url.endsWith('/api/sync/push')) {
        return jsonResponse({ success: true });
      }
      if (url.endsWith('/api/sync/pull')) {
        return jsonResponse({ deltas: [], nextCursor: 0, hasMore: false });
      }
      if (url.endsWith('/api/auth/logout')) {
        return jsonResponse({ success: true });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    await initExtensionStore({
      storageArea: localArea,
      sessionArea,
      fetchFn: mockFetch,
    });

    // Collections & toggles
    const badCol = await useExtensionStore.getState().addCollection('   ');
    expect(badCol.success).toBe(false);

    const colRes = await useExtensionStore.getState().addCollection('Reading');
    expect(colRes.success).toBe(true);
    expect(useExtensionStore.getState().collections).toHaveLength(1);

    const bmRes = await useExtensionStore.getState().addBookmark({
      url: 'https://example.org/post',
      title: 'Post',
      collectionId: colRes.collection!.id,
      faviconUrl: 'javascript:alert(1)',
    });
    expect(bmRes.success).toBe(true);
    expect(bmRes.bookmark?.faviconUrl).toBe('https://example.org/favicon.ico');

    const favRes = await useExtensionStore.getState().toggleFavorite(bmRes.bookmark!.id);
    expect(favRes.success).toBe(true);
    expect(favRes.bookmark?.isFavorite).toBe(true);

    const pinRes = await useExtensionStore.getState().togglePin(bmRes.bookmark!.id);
    expect(pinRes.success).toBe(true);
    expect(pinRes.bookmark?.isPinned).toBe(true);

    const archRes = await useExtensionStore.getState().toggleArchive(bmRes.bookmark!.id);
    expect(archRes.success).toBe(true);
    expect(archRes.bookmark?.isArchived).toBe(true);

    expect(sentMessages).toContainEqual({ type: 'TESSERA_MUTATION_PUSHED' });

    // Setup Vault queues a vault_config sync delta and blocks unforced logout while local-only Vault exists
    await useExtensionStore.getState().setupVault('1122334');
    expect(useExtensionStore.getState().pendingDeltasCount).toBe(1);
    const vaultLogoutGuard = await useExtensionStore.getState().logout();
    expect(vaultLogoutGuard).toEqual({
      success: false,
      requiresConfirmation: true,
      pendingCount: 1,
      hasLocalOnlyVault: true,
    });

    // External session clear + storage mutation is picked up by reloadFromExternalStorage
    await sessionArea.remove(VAULT_SESSION_STORAGE_KEY);
    const currentIndex = JSON.parse(String(localArea.snapshot()['tessera_v1_bm_index'] ?? '[]')) as string[];
    await localArea.set({
      tessera_v1_bm_index: JSON.stringify([...currentIndex, 'ext-bg-1']),
      'tessera_v1_bm_ext-bg-1': JSON.stringify({
        id: 'ext-bg-1',
        url: 'https://bg.example',
        title: 'Saved by SW',
        description: '',
        notes: '',
        faviconUrl: '',
        previewImageUrl: '',
        tags: [],
        collectionId: null,
        isVault: false,
        isArchived: false,
        isFavorite: false,
        isPinned: false,
        createdAt: '2026-06-01T00:00:00.000Z',
        updatedAt: '2026-06-01T00:00:00.000Z',
        deletedAt: null,
        versionClock: {},
      }),
    });

    await useExtensionStore.getState().reloadFromExternalStorage();
    expect(useExtensionStore.getState().isVaultUnlocked).toBe(false);
    expect(useExtensionStore.getState().bookmarks.some((b) => b.id === 'ext-bg-1')).toBe(true);

    // Delete bookmark & collection
    const delBm = await useExtensionStore.getState().deleteBookmark(bmRes.bookmark!.id);
    expect(delBm).toEqual({ success: true });
    const delCol = await useExtensionStore.getState().deleteCollection(colRes.collection!.id);
    expect(delCol).toEqual({ success: true });

    // checkSession: valid then expired
    const validSession = await useExtensionStore.getState().checkSession();
    expect(validSession.success).toBe(true);

    sessionValid = false;
    const expiredSession = await useExtensionStore.getState().checkSession();
    expect(expiredSession.success).toBe(false);
    expect(useExtensionStore.getState().isAuthenticated).toBe(false);
  });

  it('defers reloadFromExternalStorage while performSync is in flight without clobbering engine', async () => {
    const localArea = createMockLocalStorage({
      [EXTENSION_SERVER_URL_KEY]: 'https://tesserabm.vercel.app',
      tessera_v1_authToken: 'jwt-access-token',
      tessera_v1_refreshToken: 'jwt-refresh-token',
      tessera_v1_authUser: JSON.stringify({
        id: '11111111-1111-4111-8111-111111111111',
        email: 'user@example.com',
        totpEnabled: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    });
    const sessionArea = createMockSessionStorage();

    let resolvePull!: (res: Response) => void;
    const pullPromise = new Promise<Response>((resolve) => {
      resolvePull = resolve;
    });

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/sync/pull')) {
        return pullPromise;
      }
      if (url.endsWith('/api/sync/push')) {
        return jsonResponse({ accepted: [], conflicts: [], serverCursor: 1 });
      }
      return jsonResponse({ success: true });
    }) as typeof fetch;

    await initExtensionStore({
      storageArea: localArea,
      sessionArea,
      fetchFn: mockFetch,
    });

    const syncPromise = useExtensionStore.getState().performSync();
    // Simulate self-triggered chrome.storage.onChanged firing mid-performSync
    await useExtensionStore.getState().reloadFromExternalStorage();

    resolvePull(jsonResponse({ deltas: [], nextCursor: 1, hasMore: false }));
    const syncRes = await syncPromise;

    expect(syncRes.success).toBe(true);
    expect(useExtensionStore.getState().isSyncing).toBe(false);
    expect(useExtensionStore.getState().syncError).toBeNull();
  });

  it('refreshes expired access token on 401 inside performSync and retries sync once', async () => {
    const localArea = createMockLocalStorage({
      [EXTENSION_SERVER_URL_KEY]: 'https://tesserabm.vercel.app',
      tessera_v1_authToken: 'jwt-access-token',
      tessera_v1_refreshToken: 'jwt-refresh-token',
      tessera_v1_authUser: JSON.stringify({
        id: '11111111-1111-4111-8111-111111111111',
        email: 'user@example.com',
        totpEnabled: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
    });
    const sessionArea = createMockSessionStorage();

    let pullAttempts = 0;
    let meAttempts = 0;
    let refreshCalled = false;

    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/sync/pull')) {
        pullAttempts += 1;
        if (pullAttempts === 1) {
          return jsonResponse({ error: 'Unauthorized' }, 401);
        }
        return jsonResponse({ deltas: [], nextCursor: 2, hasMore: false });
      }
      if (url.endsWith('/api/auth/refresh')) {
        refreshCalled = true;
        return jsonResponse({ accessToken: 'refreshed-token-123' });
      }
      if (url.endsWith('/api/auth/me') || url.endsWith('/api/auth/session')) {
        meAttempts += 1;
        if (meAttempts === 1) {
          return jsonResponse({ error: 'Unauthorized' }, 401);
        }
        return jsonResponse({
          user: {
            id: '11111111-1111-4111-8111-111111111111',
            email: 'user@example.com',
            totpEnabled: false,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        });
      }
      return jsonResponse({ success: true });
    }) as typeof fetch;

    await initExtensionStore({
      storageArea: localArea,
      sessionArea,
      fetchFn: mockFetch,
    });

    const syncRes = await useExtensionStore.getState().performSync();
    expect(refreshCalled).toBe(true);
    expect(pullAttempts).toBe(2);
    expect(syncRes.success).toBe(true);
  });

  it('wipes prior account local cache when a different account logs in after passive session expiration', async () => {
    const testUser = {
      id: '11111111-1111-4111-8111-111111111111',
      email: 'user@example.com',
      totpEnabled: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const localArea = createMockLocalStorage({
      [EXTENSION_SERVER_URL_KEY]: 'https://tesserabm.vercel.app',
      tessera_v1_authToken: 'jwt-access-token',
      tessera_v1_refreshToken: 'jwt-refresh-token',
      tessera_v1_authUser: JSON.stringify(testUser),
      tessera_ext_last_account: testUser.email.toLowerCase(),
      tessera_v1_bookmarks: JSON.stringify([
        {
          id: 'old-account-bm',
          url: 'https://old-account.example',
          title: 'Old Account Secret',
          description: '',
          notes: '',
          faviconUrl: '',
          previewImageUrl: '',
          tags: [],
          collectionId: null,
          isVault: false,
          isArchived: false,
          isFavorite: false,
          isPinned: false,
          createdAt: '2026-06-01T00:00:00.000Z',
          updatedAt: '2026-06-01T00:00:00.000Z',
          deletedAt: null,
          versionClock: {},
        },
      ]),
    });
    const sessionArea = createMockSessionStorage();

    const otherUser = { ...testUser, id: 'user-other', email: 'other@example.com' };
    const { encKey: otherEncKey } = await deriveAuthAndEncryptionKeysAsync(
      'other@example.com',
      'Password123!',
    );
    const otherWrapped = wrapMasterKey(generateMasterKey(), otherEncKey);
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/auth/login/params')) {
        return jsonResponse({ kdfSalt: 'other@example.com', kdfVersion: 1 });
      }
      if (url.endsWith('/api/auth/login')) {
        return jsonResponse({
          user: otherUser,
          accessToken: 'other-token',
          requires2FA: false,
          wrappedMasterKey: otherWrapped.wrappedMasterKey,
          wrappedMasterKeyNonce: otherWrapped.wrappedMasterKeyNonce,
        });
      }
      if (url.endsWith('/api/sync/pull')) {
        return jsonResponse({ deltas: [], nextCursor: 0, hasMore: false });
      }
      return jsonResponse({ success: true });
    }) as typeof fetch;

    await initExtensionStore({
      storageArea: localArea,
      sessionArea,
      fetchFn: mockFetch,
    });

    const loginRes = await useExtensionStore
      .getState()
      .login('other@example.com', 'Password123!');
    expect(loginRes.success).toBe(true);
    expect(useExtensionStore.getState().bookmarks.some((b) => b.id === 'old-account-bm')).toBe(
      false,
    );
  });

  it('wires local reader capture, archive snapshots, link health, highlights, and duplicate merge through the store', async () => {
    const localArea = createMockLocalStorage();
    const sessionArea = createMockSessionStorage();
    const pageRequests: Array<{ url: string; init?: RequestInit }> = [];
    const articleHtml =
      '<html><head><title>Local Story</title></head><body><article>' +
      '<p>Deep local reading passage for highlight tests.</p>' +
      '<p>Second paragraph about offline archives.</p>' +
      '</article></body></html>';

    const routedFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'HEAD') {
        pageRequests.push({ url, init });
        return new Response('', { status: 404 });
      }
      if (url === 'https://article.example/story') {
        pageRequests.push({ url, init });
        return new Response(articleHtml, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      return jsonResponse({ success: true }, 200);
    }) as typeof fetch;

    await initExtensionStore({
      storageArea: localArea,
      sessionArea,
      fetchFn: routedFetch,
    });

    const add = await useExtensionStore.getState().addBookmark({
      url: 'https://article.example/story',
      title: 'Local Story',
    });
    expect(add.success).toBe(true);
    const bookmarkId = add.bookmark!.id;

    const captured = await useExtensionStore.getState().captureReader(bookmarkId);
    expect(captured.success).toBe(true);
    expect(captured.bookmark?.readerContent?.text).toContain('Deep local reading passage');
    expect(pageRequests[0]?.init?.credentials).toBe('omit');
    expect(pageRequests[0]?.init?.referrerPolicy).toBe('no-referrer');

    const archived = await useExtensionStore.getState().archiveBookmark(bookmarkId);
    expect(archived.success).toBe(true);
    expect(archived.bookmark?.archiveSnapshot?.text).toBe('');
    expect(archived.bookmark?.archiveSnapshot?.paragraphs.join('\n\n')).toContain('offline archives');

    const checked = await useExtensionStore.getState().checkLinkHealth(bookmarkId);
    expect(checked.success).toBe(true);
    expect(checked.linkHealth?.status).toBe('broken');
    expect(checked.linkHealth?.statusCode).toBe(404);
    expect(
      useExtensionStore.getState().bookmarks.find((b) => b.id === bookmarkId)?.linkHealth
        ?.status,
    ).toBe('broken');

    const highlighted = await useExtensionStore.getState().addHighlight(bookmarkId, {
      text: 'Deep local reading passage',
      note: 'key idea',
    });
    expect(highlighted.success).toBe(true);
    const highlightId = highlighted.bookmark!.highlights![0]!.id;
    const updatedHighlight = await useExtensionStore
      .getState()
      .updateHighlight(bookmarkId, highlightId, { note: 'updated key idea' });
    expect(updatedHighlight.bookmark?.highlights?.[0]?.note).toBe('updated key idea');
    const removedHighlight = await useExtensionStore
      .getState()
      .removeHighlight(bookmarkId, highlightId);
    expect(removedHighlight.bookmark?.highlights).toEqual([]);

    const primary = await useExtensionStore.getState().addBookmark({
      url: 'https://example.org/dup?utm_source=newsletter',
      title: 'Primary Copy',
      notes: 'Primary notes',
    });
    const duplicate = await useExtensionStore.getState().addBookmark({
      url: 'https://example.org/dup/',
      title: 'Duplicate Copy',
      description: 'Duplicate description',
      tags: ['merged-tag'],
      isFavorite: true,
    });
    const merged = await useExtensionStore
      .getState()
      .mergeDuplicateBookmarks(primary.bookmark!.id, [duplicate.bookmark!.id]);
    expect(merged.success).toBe(true);
    expect(merged.mergedIds).toEqual([duplicate.bookmark!.id]);
    expect(merged.bookmark?.title).toBe('Primary Copy');
    expect(merged.bookmark?.notes).toBe('Primary notes');
    expect(merged.bookmark?.description).toBe('Duplicate description');
    expect(merged.bookmark?.tags).toContain('merged-tag');
    expect(merged.bookmark?.isFavorite).toBe(true);
    expect(
      useExtensionStore.getState().bookmarks.find((b) => b.id === duplicate.bookmark!.id)
        ?.deletedAt,
    ).not.toBeNull();
  });

  it('enrolls passkey unlock, unlocks via PRF, and restores Vault access from a recovery kit', async () => {
    const sentMessages: unknown[] = [];
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        sendMessage(msg: unknown) {
          sentMessages.push(msg);
          return Promise.resolve();
        },
      },
    };

    const localArea = createMockLocalStorage();
    const sessionArea = createMockSessionStorage();
    const mockFetch = (async () => jsonResponse({ error: 'offline' }, 503)) as typeof fetch;

    await initExtensionStore({
      storageArea: localArea,
      sessionArea,
      fetchFn: mockFetch,
    });

    expect((await useExtensionStore.getState().setupVault('1234567')).success).toBe(true);
    const vaultBookmark = await useExtensionStore.getState().addBookmark({
      url: 'https://vault.secret.example/recovery',
      title: 'Recovery Secret',
      isVault: true,
    });
    expect(vaultBookmark.success).toBe(true);

    const prfOutput = new Uint8Array(32).fill(9);
    const enabled = await useExtensionStore.getState().enablePasskeyUnlock({
      credentialId: 'credential-1',
      prfOutput,
      rpId: 'vault.example',
      label: 'Laptop',
    });
    expect(enabled.success).toBe(true);
    const passkeyConfig = useExtensionStore.getState().vaultConfig.passkeyUnlock;
    expect(passkeyConfig?.credentialId).toBe('credential-1');
    expect(passkeyConfig?.label).toBe('Laptop');
    expect(JSON.stringify(localArea.snapshot())).not.toContain('Recovery Secret');
    expect(JSON.stringify(localArea.snapshot())).not.toContain('"prf"');

    const recoveryPassphrase = 'correct horse battery staple 2026';
    const exported = await useExtensionStore.getState().exportRecoveryKit(recoveryPassphrase);
    expect(exported.success).toBe(true);
    expect(exported.kit).toBeDefined();
    const serializedKit = exported.kit!;
    expect(serializedKit).toContain('tessera-vault-recovery-kit');
    expect(serializedKit).not.toContain('Recovery Secret');
    expect(serializedKit).not.toContain(recoveryPassphrase);

    await useExtensionStore.getState().lockVault();
    expect(useExtensionStore.getState().isVaultUnlocked).toBe(false);
    expect(sessionArea.snapshot()).toEqual({});

    // Locked Vault items reject reader/highlight/archive/link/merge mutations.
    const vaultId = vaultBookmark.bookmark!.id;
    expect((await useExtensionStore.getState().addHighlight(vaultId, { text: 'nope' })).success).toBe(false);
    expect((await useExtensionStore.getState().captureReader(vaultId)).success).toBe(false);
    expect((await useExtensionStore.getState().archiveBookmark(vaultId)).success).toBe(false);
    expect((await useExtensionStore.getState().checkLinkHealth(vaultId)).success).toBe(false);
    expect((await useExtensionStore.getState().mergeDuplicateBookmarks(vaultId, [vaultId])).success).toBe(false);

    const failedPasskey = await useExtensionStore
      .getState()
      .unlockVaultWithPasskey(new Uint8Array(32).fill(8));
    expect(failedPasskey.success).toBe(false);
    expect(failedPasskey.wiped).toBe(false);
    expect(useExtensionStore.getState().vaultConfig.failedAttempts).toBe(0);
    expect(useExtensionStore.getState().isVaultUnlocked).toBe(false);

    const passkeyUnlocked = await useExtensionStore.getState().unlockVaultWithPasskey(prfOutput);
    expect(passkeyUnlocked.success).toBe(true);
    expect(useExtensionStore.getState().isVaultUnlocked).toBe(true);
    expect(useExtensionStore.getState().bookmarks[0]?.title).toBe('Recovery Secret');
    expect(sessionArea.snapshot()[VAULT_SESSION_STORAGE_KEY]).toBeDefined();
    expect(sentMessages).toContainEqual({ type: 'TESSERA_VAULT_UNLOCKED' });

    await useExtensionStore.getState().lockVault();
    const restored = await useExtensionStore
      .getState()
      .restoreVaultFromRecoveryKit(serializedKit, recoveryPassphrase, '7654321');
    expect(restored.success).toBe(true);
    expect(useExtensionStore.getState().isVaultUnlocked).toBe(true);
    expect(useExtensionStore.getState().bookmarks[0]?.title).toBe('Recovery Secret');
    expect(sessionArea.snapshot()[VAULT_SESSION_STORAGE_KEY]).toBeDefined();

    await useExtensionStore.getState().lockVault();
    expect((await useExtensionStore.getState().unlockVault('1234567')).success).toBe(false);
    expect((await useExtensionStore.getState().unlockVault('7654321')).success).toBe(true);
  });
});
