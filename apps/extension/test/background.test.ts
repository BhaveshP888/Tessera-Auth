import { afterEach, describe, expect, it } from 'bun:test';
import {
  deriveRecordKey,
  generateMasterKey,
  sealRecord,
  uint8ArrayToBase64,
} from '@tessera/core';
import type { Bookmark } from '@tessera/schemas';

import {
  BADGE_RESET_ALARM,
  PERIODIC_SYNC_ALARM,
  SAVE_PAGE_MENU_ID,
  SAVE_SELECTION_MENU_ID,
  STORAGE_PREFIX,
  VAULT_AUTOLOCK_ALARM,
  evaluateTabSavedBadge,
  handleAlarm,
  handleContextMenuClick,
  handleRuntimeMessage,
  openSidePanelPreservingGesture,
  setupInstalledState,
} from '../src/background.js';
import { EXTENSION_SERVER_URL_KEY } from '../src/shared/storage-adapter.js';
import {
  PENDING_CLIP_STORAGE_KEY,
  VAULT_SESSION_STORAGE_KEY,
} from '../src/shared/vault-bridge.js';

interface MockChromeOptions {
  localInitial?: Record<string, unknown>;
  sessionInitial?: Record<string, unknown>;
  tabs?: Array<{ id: number; url?: string; title?: string; active?: boolean; windowId?: number }>;
  withSidePanel?: boolean;
}

function createMockStorageArea(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial));
  const accessLevels: string[] = [];

  return {
    data,
    accessLevels,
    async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
      await Promise.resolve();
      if (keys === undefined || keys === null) {
        return Object.fromEntries(data.entries());
      }
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (data.has(k)) {
          out[k] = data.get(k);
        }
      }
      return out;
    },
    async set(items: Record<string, unknown>): Promise<void> {
      await Promise.resolve();
      for (const [k, v] of Object.entries(items)) {
        data.set(k, v);
      }
    },
    async remove(keys: string | string[]): Promise<void> {
      await Promise.resolve();
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        data.delete(k);
      }
    },
    async setAccessLevel(options: { accessLevel: string }): Promise<void> {
      await Promise.resolve();
      accessLevels.push(options.accessLevel);
    },
  };
}

function installMockChrome(options: MockChromeOptions = {}) {
  const local = createMockStorageArea(options.localInitial);
  const session = createMockStorageArea(options.sessionInitial);
  const alarms = new Map<string, { name: string; delayInMinutes?: number; periodInMinutes?: number }>();
  const contextMenusCreated: Array<Record<string, unknown>> = [];
  const badgeHistory: Array<{ tabId?: number; text?: string; color?: string }> = [];
  const tabMessages: Array<{ tabId: number; message: unknown }> = [];
  const runtimeMessages: unknown[] = [];
  const sidePanelOpens: Array<{ windowId?: number }> = [];
  const createdTabs: Array<{ url?: string }> = [];
  let popupOpened = 0;

  const tabs = options.tabs ?? [
    { id: 1, url: 'https://example.com/article', title: 'Example', active: true, windowId: 7 },
  ];

  const mockChrome: Record<string, unknown> = {
    storage: { local, session },
    contextMenus: {
      async removeAll(): Promise<void> {
        contextMenusCreated.length = 0;
      },
      create(props: Record<string, unknown>, cb?: () => void) {
        contextMenusCreated.push(props);
        cb?.();
        return String(props['id'] ?? '');
      },
    },
    alarms: {
      async get(name: string) {
        return alarms.get(name);
      },
      async create(name: string, info: { delayInMinutes?: number; periodInMinutes?: number }) {
        alarms.set(name, { name, ...info });
      },
      async clear(name: string) {
        return alarms.delete(name);
      },
    },
    action: {
      async setBadgeText(details: { tabId?: number; text: string }) {
        badgeHistory.push({ tabId: details.tabId, text: details.text });
      },
      async setBadgeBackgroundColor(details: { tabId?: number; color: string }) {
        badgeHistory.push({ tabId: details.tabId, color: details.color });
      },
      async openPopup() {
        popupOpened += 1;
      },
    },
    tabs: {
      async get(tabId: number) {
        const found = tabs.find((t) => t.id === tabId);
        if (!found) {
          throw new Error('Tab not found');
        }
        return found;
      },
      async query(queryInfo: { active?: boolean; lastFocusedWindow?: boolean; url?: string[] }) {
        if (queryInfo.active) {
          return tabs.filter((t) => t.active);
        }
        if (Array.isArray(queryInfo.url)) {
          return tabs.filter((t) =>
            Boolean(
              t.url &&
                (t.url.startsWith('http://localhost') ||
                  t.url.startsWith('http://127.0.0.1') ||
                  t.url.startsWith('https://tesserabm.vercel.app') ||
                  t.url.startsWith('https://tessera-auth.vercel.app')),
            ),
          );
        }
        return tabs;
      },
      async sendMessage(tabId: number, message: unknown) {
        tabMessages.push({ tabId, message });
      },
      async create(props: { url?: string }) {
        createdTabs.push(props);
        return { id: 99, url: props.url };
      },
    },
    runtime: {
      id: 'tessera-ext-id',
      getURL(path: string) {
        return `chrome-extension://tessera-ext-id/${path}`;
      },
      sendMessage(message: unknown) {
        runtimeMessages.push(message);
        return Promise.resolve();
      },
    },
  };

  if (options.withSidePanel !== false) {
    mockChrome['sidePanel'] = {
      async open(opts: { windowId?: number }) {
        sidePanelOpens.push(opts);
      },
    };
  }

  (globalThis as { chrome?: unknown }).chrome = mockChrome;

  return {
    local,
    session,
    alarms,
    contextMenusCreated,
    badgeHistory,
    tabMessages,
    runtimeMessages,
    sidePanelOpens,
    createdTabs,
    getPopupOpened: () => popupOpened,
  };
}

const originalChrome = (globalThis as { chrome?: unknown }).chrome;
const originalFetch = globalThis.fetch;

afterEach(() => {
  if (originalChrome === undefined) {
    delete (globalThis as { chrome?: unknown }).chrome;
  } else {
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
  }
  globalThis.fetch = originalFetch;
});

describe('background MV3 service worker', () => {
  it('setupInstalledState configures TRUSTED_CONTEXTS, context menus, and 5-min periodic sync alarm', async () => {
    const env = installMockChrome();
    await setupInstalledState();

    expect(env.session.accessLevels).toEqual(['TRUSTED_CONTEXTS']);
    expect(env.contextMenusCreated.map((m) => m['id'])).toEqual([
      SAVE_PAGE_MENU_ID,
      SAVE_SELECTION_MENU_ID,
    ]);
    expect(env.alarms.get(PERIODIC_SYNC_ALARM)).toEqual({
      name: PERIODIC_SYNC_ALARM,
      periodInMinutes: 5,
    });
  });

  it('context menu stores pending clip and sets AUTH badge when signed out', async () => {
    const env = installMockChrome();

    await handleContextMenuClick(
      {
        menuItemId: SAVE_SELECTION_MENU_ID,
        editable: false,
        pageUrl: 'https://example.com/post',
        selectionText: 'Key insight',
      } as chrome.contextMenus.OnClickData,
      { id: 1, url: 'https://example.com/post', title: 'Great Post' } as chrome.tabs.Tab,
    );

    expect(env.session.data.get(PENDING_CLIP_STORAGE_KEY)).toEqual({
      url: 'https://example.com/post',
      title: 'Great Post',
      notes: '"Key insight"',
    });
    expect(env.badgeHistory).toContainEqual({ tabId: 1, text: 'AUTH' });
    expect(env.getPopupOpened()).toBe(1);
  });

  it('context menu creates bookmark, avoids duplicates, syncs, flashes badge, schedules reset, and pings Tessera tabs', async () => {
    const env = installMockChrome({
      localInitial: {
        [EXTENSION_SERVER_URL_KEY]: 'https://tesserabm.vercel.app',
        [`${STORAGE_PREFIX}authToken`]: 'jwt-valid',
        [`${STORAGE_PREFIX}authUser`]: JSON.stringify({
          id: 'u-1',
          email: 'user@example.com',
          totpEnabled: false,
        }),
      },
      tabs: [
        { id: 1, url: 'https://docs.example.com/guide', title: 'Guide', active: true, windowId: 3 },
        { id: 2, url: 'https://tesserabm.vercel.app/library', title: 'Tessera', active: false, windowId: 3 },
        { id: 3, url: 'https://other.example.com', title: 'Other', active: false, windowId: 3 },
      ],
    });

    const fetchCalls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchCalls.push(url);
      if (url.endsWith('/api/auth/me')) {
        return new Response(
          JSON.stringify({ user: { id: 'u-1', email: 'user@example.com', totpEnabled: false } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/sync/push')) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/api/sync/pull')) {
        return new Response(JSON.stringify({ success: true, deltas: [], nextCursor: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    await handleContextMenuClick(
      {
        menuItemId: SAVE_PAGE_MENU_ID,
        editable: false,
        pageUrl: 'https://docs.example.com/guide',
      } as chrome.contextMenus.OnClickData,
      { id: 1, url: 'https://docs.example.com/guide', title: 'Guide' } as chrome.tabs.Tab,
    );

    const savedBookmarks = JSON.parse(
      String(env.local.data.get(`${STORAGE_PREFIX}bookmarks`)),
    ) as Bookmark[];
    expect(savedBookmarks).toHaveLength(1);
    expect(savedBookmarks[0]?.url).toBe('https://docs.example.com/guide');

    expect(fetchCalls).toContain('https://tesserabm.vercel.app/api/auth/me');
    expect(fetchCalls).toContain('https://tesserabm.vercel.app/api/sync/push');
    expect(env.badgeHistory).toContainEqual({ tabId: 1, text: '✓' });
    expect(env.alarms.get(BADGE_RESET_ALARM)).toEqual({
      name: BADGE_RESET_ALARM,
      delayInMinutes: 0.05,
    });
    expect(env.tabMessages).toEqual([{ tabId: 2, message: { type: 'TESSERA_SYNC_HINT' } }]);

    // Clicking Save Page again on the same URL must not create a duplicate
    await handleContextMenuClick(
      {
        menuItemId: SAVE_PAGE_MENU_ID,
        editable: false,
        pageUrl: 'https://docs.example.com/guide/',
      } as chrome.contextMenus.OnClickData,
      { id: 1, url: 'https://docs.example.com/guide/', title: 'Guide' } as chrome.tabs.Tab,
    );
    const bookmarksAfterDuplicateClick = JSON.parse(
      String(env.local.data.get(`${STORAGE_PREFIX}bookmarks`)),
    ) as Bookmark[];
    expect(bookmarksAfterDuplicateClick).toHaveLength(1);
  });

  it('context menu saves locally and flashes ! badge when offline', async () => {
    const env = installMockChrome({
      localInitial: {
        [EXTENSION_SERVER_URL_KEY]: 'https://tesserabm.vercel.app',
        [`${STORAGE_PREFIX}authToken`]: 'jwt-valid',
      },
    });

    globalThis.fetch = (async (): Promise<Response> => {
      throw new Error('Network offline');
    }) as typeof fetch;

    await handleContextMenuClick(
      {
        menuItemId: SAVE_PAGE_MENU_ID,
        editable: false,
        pageUrl: 'https://offline.example.com/page',
      } as chrome.contextMenus.OnClickData,
      { id: 1, url: 'https://offline.example.com/page', title: 'Offline Page' } as chrome.tabs.Tab,
    );

    const savedBookmarks = JSON.parse(
      String(env.local.data.get(`${STORAGE_PREFIX}bookmarks`)),
    ) as Bookmark[];
    expect(savedBookmarks).toHaveLength(1);
    expect(env.badgeHistory).toContainEqual({ tabId: 1, text: '!' });
    expect(env.alarms.get(BADGE_RESET_ALARM)).toBeDefined();
  });

  it('evaluateTabSavedBadge never reveals locked Vault items and matches unlocked Vault items via session key', async () => {
    const vaultKey = generateMasterKey();
    const vaultBookmark: Bookmark = {
      id: 'vault-b1',
      url: 'https://secret.example.com/notes',
      title: 'Secret Note',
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
    };
    const sealed = sealRecord(deriveRecordKey(vaultKey, vaultBookmark.id), vaultBookmark);
    const storedVaultPlaceholder = {
      id: vaultBookmark.id,
      isVault: true,
      ciphertext: sealed.ciphertext,
      nonce: sealed.nonce,
      createdAt: vaultBookmark.createdAt,
      updatedAt: vaultBookmark.updatedAt,
      deletedAt: null,
      isPinned: false,
      isFavorite: false,
      isArchived: false,
      collectionId: null,
      versionClock: {},
    };

    const envLocked = installMockChrome({
      localInitial: {
        [`${STORAGE_PREFIX}vaultConfig`]: JSON.stringify({
          isConfigured: true,
          pinSalt: 'salt',
          pinHash: 'hash',
          wipeAfterAttempts: 5,
          failedAttempts: 0,
          isSyncEnabled: false,
          encryptedVaultKeyWithPin: 'enc',
          autoLockTimeoutMinutes: 5,
        }),
        [`${STORAGE_PREFIX}bookmarks`]: JSON.stringify([storedVaultPlaceholder]),
      },
    });

    await evaluateTabSavedBadge(1, 'https://secret.example.com/notes');
    expect(envLocked.badgeHistory).toEqual([{ tabId: 1, text: '' }]);

    const envUnlocked = installMockChrome({
      localInitial: {
        [`${STORAGE_PREFIX}vaultConfig`]: JSON.stringify({
          isConfigured: true,
          pinSalt: 'salt',
          pinHash: 'hash',
          wipeAfterAttempts: 5,
          failedAttempts: 0,
          isSyncEnabled: false,
          encryptedVaultKeyWithPin: 'enc',
          autoLockTimeoutMinutes: 5,
        }),
        [`${STORAGE_PREFIX}bookmarks`]: JSON.stringify([storedVaultPlaceholder]),
      },
      sessionInitial: {
        [VAULT_SESSION_STORAGE_KEY]: {
          keyB64: uint8ArrayToBase64(vaultKey),
          unlockedAt: Date.now(),
        },
      },
    });

    await evaluateTabSavedBadge(1, 'https://secret.example.com/notes');
    expect(envUnlocked.badgeHistory).toContainEqual({ tabId: 1, text: '✓' });
  });

  it('handles alarms for vault autolock, badge reset, and periodic sync', async () => {
    const env = installMockChrome({
      sessionInitial: {
        [VAULT_SESSION_STORAGE_KEY]: {
          keyB64: uint8ArrayToBase64(generateMasterKey()),
          unlockedAt: Date.now(),
        },
      },
    });

    await handleAlarm({ name: VAULT_AUTOLOCK_ALARM, scheduledTime: Date.now() });
    expect(env.session.data.has(VAULT_SESSION_STORAGE_KEY)).toBe(false);
    expect(env.runtimeMessages).toContainEqual({ type: 'TESSERA_VAULT_LOCKED' });

    await handleAlarm({ name: BADGE_RESET_ALARM, scheduledTime: Date.now() });
    expect(env.badgeHistory).toContainEqual({ tabId: 1, text: '' });
  });

  it('handles runtime messages for side panel (native + fallback), vault alarms, and origin-gated sync hints', async () => {
    const envWithSidePanel = installMockChrome({ withSidePanel: true });
    await openSidePanelPreservingGesture({
      tab: { id: 1, windowId: 42 } as chrome.tabs.Tab,
    });
    expect(envWithSidePanel.sidePanelOpens).toEqual([{ windowId: 42 }]);

    const envWithoutSidePanel = installMockChrome({ withSidePanel: false });
    await openSidePanelPreservingGesture({
      tab: { id: 1, windowId: 42 } as chrome.tabs.Tab,
    });
    expect(envWithoutSidePanel.createdTabs).toEqual([
      { url: 'chrome-extension://tessera-ext-id/sidepanel.html' },
    ]);

    const envAlarms = installMockChrome({
      localInitial: {
        [`${STORAGE_PREFIX}vaultConfig`]: JSON.stringify({
          isConfigured: true,
          pinSalt: 's',
          pinHash: 'h',
          wipeAfterAttempts: 5,
          failedAttempts: 0,
          isSyncEnabled: false,
          encryptedVaultKeyWithPin: 'e',
          autoLockTimeoutMinutes: 15,
        }),
      },
    });
    await handleRuntimeMessage({ type: 'TESSERA_VAULT_UNLOCKED' });
    expect(envAlarms.alarms.get(VAULT_AUTOLOCK_ALARM)).toEqual({
      name: VAULT_AUTOLOCK_ALARM,
      delayInMinutes: 15,
    });
    await handleRuntimeMessage({ type: 'TESSERA_VAULT_LOCKED' });
    expect(envAlarms.alarms.has(VAULT_AUTOLOCK_ALARM)).toBe(false);

    // Reject disallowed tab origin on TESSERA_WEB_MUTATION_HINT
    let syncCalled = false;
    globalThis.fetch = (async () => {
      syncCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const envOrigin = installMockChrome({
      localInitial: {
        [`${STORAGE_PREFIX}authToken`]: 'jwt-valid',
      },
    });
    await handleRuntimeMessage(
      { type: 'TESSERA_WEB_MUTATION_HINT' },
      { id: 'tessera-ext-id', tab: { id: 10, url: 'https://evil.example.com' } as chrome.tabs.Tab },
    );
    expect(syncCalled).toBe(false);
    void envOrigin;
  });
});
