import { afterEach, describe, expect, it } from 'bun:test';
import {
  deriveRecordKey,
  generateMasterKey,
  buildDeltaAad,
  sealRecord,
  uint8ArrayToBase64,
} from '@tessera/core';
import type { Bookmark, SyncDelta } from '@tessera/schemas';

import {
  BADGE_RESET_ALARM,
  PERIODIC_SYNC_ALARM,
  SAVE_ALL_TABS_COMMAND,
  SAVE_PAGE_MENU_ID,
  SAVE_SELECTION_MENU_ID,
  STORAGE_PREFIX,
  VAULT_AUTOLOCK_ALARM,
  computeNextSyncDelayMinutes,
  evaluateTabSavedBadge,
  handleAlarm,
  handleCommand,
  handleContextMenuClick,
  handleRuntimeMessage,
  openSidePanelPreservingGesture,
  resetBackgroundThrottleForTests,
  saveAllOpenTabs,
  setupInstalledState,
} from '../src/background.js';
import { ALLOWED_BRIDGE_ORIGIN_PATTERNS } from '../src/shared/bridge-protocol.js';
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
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

const CHROME_MATCH_PATTERN_REGEX = /^(https?|file|ftp|\*):\/\/(\*|\*\.[^/*:]+|[^/*:]+)(\/.*)$/;

function matchesChromeUrlPattern(pattern: string, rawUrl: string): boolean {
  const match = CHROME_MATCH_PATTERN_REGEX.exec(pattern);
  if (!match) {
    throw new Error(`Invalid Chrome URL match pattern: ${pattern}`);
  }
  const [, patternScheme, patternHost, patternPath] = match;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  const scheme = parsed.protocol.replace(/:$/, '');
  if (patternScheme === '*') {
    if (scheme !== 'http' && scheme !== 'https') {
      return false;
    }
  } else if (scheme !== patternScheme) {
    return false;
  }

  if (patternHost !== '*') {
    if (patternHost!.startsWith('*.')) {
      const baseHost = patternHost!.slice(2);
      if (parsed.hostname !== baseHost && !parsed.hostname.endsWith(`.${baseHost}`)) {
        return false;
      }
    } else if (parsed.hostname !== patternHost) {
      return false;
    }
  }

  const escapedPath = patternPath!
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*');
  return new RegExp(`^${escapedPath}$`).test(`${parsed.pathname}${parsed.search}`);
}

function installMockChrome(options: MockChromeOptions = {}) {
  const local = createMockStorageArea(options.localInitial);
  const session = createMockStorageArea(options.sessionInitial);
  const alarms = new Map<string, { name: string; delayInMinutes?: number; periodInMinutes?: number }>();
  const contextMenusCreated: Array<Record<string, unknown>> = [];
  const badgeHistory: Array<{ tabId?: number; text?: string; color?: string }> = [];
  const tabMessages: Array<{ tabId: number; message: unknown }> = [];
  const tabQueryCalls: Array<{
    active?: boolean;
    lastFocusedWindow?: boolean;
    currentWindow?: boolean;
    windowId?: number;
    url?: string[];
  }> = [];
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
      async query(queryInfo: {
        active?: boolean;
        lastFocusedWindow?: boolean;
        currentWindow?: boolean;
        windowId?: number;
        url?: string[];
      }) {
        tabQueryCalls.push(queryInfo);
        const scopedTabs =
          typeof queryInfo.windowId === 'number'
            ? tabs.filter((t) => t.windowId === queryInfo.windowId)
            : tabs;
        if (queryInfo.active) {
          return scopedTabs.filter((t) => t.active);
        }
        if (Array.isArray(queryInfo.url)) {
          const patterns = queryInfo.url;
          for (const pattern of patterns) {
            if (!CHROME_MATCH_PATTERN_REGEX.test(pattern)) {
              throw new Error(`Invalid Chrome URL match pattern: ${pattern}`);
            }
          }
          return scopedTabs.filter(
            (t) =>
              typeof t.url === 'string' &&
              patterns.some((pattern) => matchesChromeUrlPattern(pattern, t.url!)),
          );
        }
        return scopedTabs;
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
    tabQueryCalls,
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

function readStoredBookmarks(data: Map<string, unknown>): Bookmark[] {
  const indexRaw = data.get(`${STORAGE_PREFIX}bm_index`);
  if (typeof indexRaw === 'string') {
    const ids = JSON.parse(indexRaw) as string[];
    return ids
      .map((id) => data.get(`${STORAGE_PREFIX}bm_${id}`))
      .filter((raw): raw is string => typeof raw === 'string')
      .map((raw) => JSON.parse(raw) as Bookmark);
  }
  const legacyRaw = data.get(`${STORAGE_PREFIX}bookmarks`);
  return typeof legacyRaw === 'string' ? (JSON.parse(legacyRaw) as Bookmark[]) : [];
}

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

  it('saveAllOpenTabs saves unique eligible tabs, skips internal/duplicate/already-saved tabs, and syncs once', async () => {
    const env = installMockChrome({
      localInitial: {
        [EXTENSION_SERVER_URL_KEY]: 'https://tesserabm.vercel.app',
        [`${STORAGE_PREFIX}authToken`]: 'jwt-valid',
        [`${STORAGE_PREFIX}authUser`]: JSON.stringify({
          id: 'u-1',
          email: 'user@example.com',
          totpEnabled: false,
        }),
        [`${STORAGE_PREFIX}bookmarks`]: JSON.stringify([
          {
            id: 'existing-1',
            url: 'https://already.example/saved',
            title: 'Already Saved',
            description: '',
            notes: '',
            faviconUrl: 'https://already.example/favicon.ico',
            previewImageUrl: '',
            tags: [],
            collectionId: null,
            isVault: false,
            isArchived: false,
            isFavorite: false,
            isPinned: false,
            createdAt: '2026-12-15T00:00:00.000Z',
            updatedAt: '2026-12-15T00:00:00.000Z',
            deletedAt: null,
            versionClock: {},
          },
        ]),
      },
    });

    globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse({ user: { id: 'u-1', email: 'user@example.com', totpEnabled: false } });
      }
      if (url.endsWith('/api/sync/push')) {
        return jsonResponse({ success: true });
      }
      if (url.endsWith('/api/sync/pull')) {
        return jsonResponse({ success: true, deltas: [], nextCursor: 1 });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    const result = await saveAllOpenTabs([
      { id: 1, url: 'https://one.example/page', title: 'One' },
      { id: 2, url: 'https://one.example/page/', title: 'One duplicate' },
      { id: 3, url: 'chrome://settings', title: 'Settings' },
      { id: 4, url: 'https://already.example/saved', title: 'Already saved' },
      { id: 5, url: 'https://two.example/docs', title: '  ' },
      { id: 6, url: 'javascript:alert(1)', title: 'Bad' },
    ]);

    expect(result).toEqual({ saved: 2, skipped: 4 });
    const saved = readStoredBookmarks(env.local.data);
    expect(saved).toHaveLength(3);
    const urls = saved.map((bookmark) => bookmark.url);
    expect(urls).toContain('https://one.example/page');
    expect(urls).toContain('https://two.example/docs');
    expect(urls.filter((url) => url === 'https://one.example/page')).toHaveLength(1);
    expect(saved.find((b) => b.url === 'https://two.example/docs')?.title).toBe(
      'https://two.example/docs',
    );
    expect(saved.filter((b) => b.tags.includes('quick-save'))).toHaveLength(2);
    expect(env.badgeHistory).toContainEqual({ text: 'SAVED' });
    expect(env.alarms.get(BADGE_RESET_ALARM)).toEqual({
      name: BADGE_RESET_ALARM,
      delayInMinutes: 0.05,
    });
  });

  it('saveAllOpenTabs stores a pending clip and AUTH badge when signed out without writing bookmarks', async () => {
    const env = installMockChrome();
    const result = await saveAllOpenTabs([
      { id: 1, url: 'https://first.example/page', title: 'First' },
      { id: 2, url: 'https://second.example/page', title: 'Second' },
    ]);

    expect(result).toEqual({ saved: 0, skipped: 2, authRequired: true });
    expect(env.session.data.get(PENDING_CLIP_STORAGE_KEY)).toEqual({
      url: 'https://first.example/page',
      title: 'First',
      notes: '',
    });
    expect(env.local.data.get(`${STORAGE_PREFIX}bookmarks`)).toBeUndefined();
    expect(env.badgeHistory).toContainEqual({ text: 'AUTH' });
    expect(env.getPopupOpened()).toBe(1);
  });

  it('save-all-tabs command and runtime message query the right window and save all eligible tabs', async () => {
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
        { id: 1, url: 'https://win7-a.example/', title: 'Win7 A', windowId: 7 },
        { id: 2, url: 'https://win7-b.example/', title: 'Win7 B', windowId: 7 },
        { id: 3, url: 'https://win8-a.example/', title: 'Win8 A', windowId: 8 },
      ],
    });

    globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse({ user: { id: 'u-1', email: 'user@example.com', totpEnabled: false } });
      }
      if (url.endsWith('/api/sync/push')) {
        return jsonResponse({ success: true });
      }
      if (url.endsWith('/api/sync/pull')) {
        return jsonResponse({ success: true, deltas: [], nextCursor: 1 });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    await handleCommand(SAVE_ALL_TABS_COMMAND);
    expect(env.tabQueryCalls).toContainEqual({ currentWindow: true });
    let saved = readStoredBookmarks(env.local.data);
    expect(saved.map((b) => b.url).sort()).toEqual([
      'https://win7-a.example',
      'https://win7-b.example',
      'https://win8-a.example',
    ]);

    for (const key of Array.from(env.local.data.keys())) {
      if (key === `${STORAGE_PREFIX}bm_index` || key.startsWith(`${STORAGE_PREFIX}bm_`) || key === `${STORAGE_PREFIX}bookmarks`) {
        env.local.data.delete(key);
      }
    }
    env.tabQueryCalls.length = 0;
    await handleRuntimeMessage(
      { type: 'TESSERA_SAVE_ALL_TABS' },
      { id: 'tessera-ext-id', tab: { id: 1, windowId: 8 } as chrome.tabs.Tab },
    );
    expect(env.tabQueryCalls).toContainEqual({ windowId: 8 });
    saved = readStoredBookmarks(env.local.data);
    expect(saved.map((b) => b.url)).toEqual(['https://win8-a.example']);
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

    const savedBookmarks = readStoredBookmarks(env.local.data);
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
    const bookmarksAfterDuplicateClick = readStoredBookmarks(env.local.data);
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

    const savedBookmarks = readStoredBookmarks(env.local.data);
    expect(savedBookmarks).toHaveLength(1);
    expect(env.badgeHistory).toContainEqual({ tabId: 1, text: '!' });
    expect(env.alarms.get(BADGE_RESET_ALARM)).toBeDefined();
  });

  it('context menu routes 401 session expiry to pending clip + AUTH badge without writing orphaned bookmarks', async () => {
    const env = installMockChrome();
    env.local.data.set(`${STORAGE_PREFIX}authToken`, 'expired-token');
    env.local.data.set(`${STORAGE_PREFIX}refreshToken`, 'expired-refresh-token');
    env.local.data.set(
      `${STORAGE_PREFIX}authUser`,
      JSON.stringify({ id: 'u1', email: 'u1@example.com', totpEnabled: false }),
    );

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/auth/refresh') || url.endsWith('/api/auth/me') || url.endsWith('/api/auth/session')) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    await handleContextMenuClick(
      {
        menuItemId: SAVE_PAGE_MENU_ID,
        editable: false,
        pageUrl: 'https://expired.example.com/page',
      } as chrome.contextMenus.OnClickData,
      { id: 2, url: 'https://expired.example.com/page', title: 'Expired Page' } as chrome.tabs.Tab,
    );

    const savedBookmarksRaw = env.local.data.get(`${STORAGE_PREFIX}bookmarks`);
    const savedBookmarks = savedBookmarksRaw ? (JSON.parse(String(savedBookmarksRaw)) as Bookmark[]) : [];
    expect(savedBookmarks).toHaveLength(0);
    expect(env.badgeHistory).toContainEqual({ tabId: 2, text: 'AUTH' });
  });

  it('TESSERA_WEB_MUTATION_HINT refreshes expired 401 token and retries sync once', async () => {
    const env = installMockChrome();
    env.local.data.set(`${STORAGE_PREFIX}authToken`, 'expired-token');
    env.local.data.set(`${STORAGE_PREFIX}refreshToken`, 'expired-refresh-token');
    env.local.data.set(
      `${STORAGE_PREFIX}authUser`,
      JSON.stringify({ id: 'u1', email: 'u1@example.com', totpEnabled: false }),
    );

    let pullAttempts = 0;
    let meAttempts = 0;
    let refreshCalled = false;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/sync/pull')) {
        pullAttempts += 1;
        if (pullAttempts === 1) {
          return jsonResponse({ error: 'Unauthorized' }, 401);
        }
        return jsonResponse({ deltas: [], nextCursor: 1, hasMore: false });
      }
      if (url.endsWith('/api/auth/refresh')) {
        refreshCalled = true;
        return jsonResponse({ accessToken: 'fresh-token-456' });
      }
      if (url.endsWith('/api/auth/me') || url.endsWith('/api/auth/session')) {
        meAttempts += 1;
        if (meAttempts === 1) {
          return jsonResponse({ error: 'Unauthorized' }, 401);
        }
        return jsonResponse({ user: { id: 'u1', email: 'u1@example.com' } });
      }
      return jsonResponse({ success: true });
    }) as typeof fetch;

    resetBackgroundThrottleForTests();
    await handleRuntimeMessage(
      { type: 'TESSERA_WEB_MUTATION_HINT' },
      { id: 'tessera-ext-id', tab: { id: 1, url: 'https://tesserabm.vercel.app/' } as chrome.tabs.Tab },
    );

    expect(refreshCalled).toBe(true);
    expect(pullAttempts).toBe(2);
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

    // Periodic sync alarm: checks auth session, pulls remote delta, updates active tab badge, and pings Tessera tabs
    const masterKey = generateMasterKey();
    const pulledBookmark: Bookmark = {
      id: 'b-periodic-1',
      url: 'https://periodic.example.com/saved',
      title: 'Periodic Saved',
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
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
      versionClock: { 'other-device': 1 },
    };
    const sealedDelta = sealRecord(
      deriveRecordKey(masterKey, pulledBookmark.id),
      pulledBookmark,
      buildDeltaAad('bookmark', pulledBookmark.id),
    );
    const remoteDelta: SyncDelta = {
      id: 'd-periodic-1',
      entityType: 'bookmark',
      entityId: pulledBookmark.id,
      ciphertext: sealedDelta.ciphertext,
      nonce: sealedDelta.nonce,
      versionClock: pulledBookmark.versionClock,
      isDeleted: false,
      updatedAt: pulledBookmark.updatedAt,
      deviceId: 'other-device',
    };

    const envPeriodic = installMockChrome({
      localInitial: {
        [EXTENSION_SERVER_URL_KEY]: 'https://tesserabm.vercel.app',
        [`${STORAGE_PREFIX}masterKey`]: uint8ArrayToBase64(masterKey),
        [`${STORAGE_PREFIX}authToken`]: 'jwt-periodic',
        [`${STORAGE_PREFIX}authUser`]: JSON.stringify({
          id: 'u-1',
          email: 'user@example.com',
          totpEnabled: false,
        }),
      },
      tabs: [
        { id: 1, url: 'https://periodic.example.com/saved', title: 'Saved', active: true, windowId: 5 },
        { id: 2, url: 'http://localhost:5173/library', title: 'Local Web', active: false, windowId: 5 },
        { id: 3, url: 'https://localhost.evil.com/library', title: 'Spoof', active: false, windowId: 5 },
      ],
    });

    const periodicFetchCalls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      periodicFetchCalls.push(url);
      if (url.endsWith('/api/auth/me')) {
        return new Response(
          JSON.stringify({ user: { id: 'u-1', email: 'user@example.com', totpEnabled: false } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/sync/pull')) {
        return new Response(
          JSON.stringify({ success: true, deltas: [remoteDelta], nextCursor: 2 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    await handleAlarm({ name: PERIODIC_SYNC_ALARM, scheduledTime: Date.now() });
    expect(periodicFetchCalls).toEqual([
      'https://tesserabm.vercel.app/api/auth/me',
      'https://tesserabm.vercel.app/api/sync/pull',
    ]);
    expect(envPeriodic.badgeHistory).toContainEqual({ tabId: 1, text: '✓' });
    expect(envPeriodic.tabQueryCalls).toContainEqual({
      url: ALLOWED_BRIDGE_ORIGIN_PATTERNS.map((origin) => `${origin}/*`),
    });
    expect(envPeriodic.tabMessages).toEqual([{ tabId: 2, message: { type: 'TESSERA_SYNC_HINT' } }]);
  });

  it('handles runtime messages for side panel (message.windowId, sender.tab.windowId, query fallback, and tab fallback)', async () => {
    // 1. message.windowId takes priority synchronously without sender.tab or chrome.tabs.query
    const envFromMessage = installMockChrome({ withSidePanel: true });
    await handleRuntimeMessage({ type: 'TESSERA_OPEN_SIDE_PANEL', windowId: 99 });
    expect(envFromMessage.sidePanelOpens).toEqual([{ windowId: 99 }]);
    expect(envFromMessage.tabQueryCalls).toEqual([]);

    // 2. sender.tab.windowId works synchronously when message.windowId is omitted
    const envWithSenderTab = installMockChrome({ withSidePanel: true });
    await openSidePanelPreservingGesture({
      tab: { id: 1, windowId: 42 } as chrome.tabs.Tab,
    });
    expect(envWithSenderTab.sidePanelOpens).toEqual([{ windowId: 42 }]);
    expect(envWithSenderTab.tabQueryCalls).toEqual([]);

    // 3. chrome.tabs.query fallback when both message.windowId and sender.tab are absent
    const envQueryFallback = installMockChrome({
      withSidePanel: true,
      tabs: [{ id: 1, url: 'https://example.com', active: true, windowId: 17 }],
    });
    await openSidePanelPreservingGesture();
    expect(envQueryFallback.tabQueryCalls).toEqual([{ active: true, lastFocusedWindow: true }]);
    expect(envQueryFallback.sidePanelOpens).toEqual([{ windowId: 17 }]);

    // 4. Firefox / missing chrome.sidePanel fallback opens sidepanel.html tab
    const envWithoutSidePanel = installMockChrome({ withSidePanel: false });
    await openSidePanelPreservingGesture({
      tab: { id: 1, windowId: 42 } as chrome.tabs.Tab,
    });
    expect(envWithoutSidePanel.createdTabs).toEqual([
      { url: 'chrome-extension://tessera-ext-id/sidepanel.html' },
    ]);
  });

  it('handles vault alarms, mutation broadcasts, TESSERA_SYNC_NOW, and origin-gated web hints', async () => {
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

    installMockChrome({
      localInitial: {
        [`${STORAGE_PREFIX}authToken`]: 'jwt-valid',
      },
    });
    resetBackgroundThrottleForTests();
    await handleRuntimeMessage(
      { type: 'TESSERA_WEB_MUTATION_HINT' },
      { id: 'tessera-ext-id', tab: { id: 10, url: 'https://evil.example.com' } as chrome.tabs.Tab },
    );
    expect(syncCalled).toBe(false);

    // Allowed-origin happy path for TESSERA_WEB_MUTATION_HINT pulls updates and refreshes active tab badge
    const masterKey = generateMasterKey();
    const webBookmark: Bookmark = {
      id: 'b-web-1',
      url: 'https://example.com/article',
      title: 'Web Added',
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
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
      versionClock: { 'web-device': 1 },
    };
    const sealedWeb = sealRecord(
      deriveRecordKey(masterKey, webBookmark.id),
      webBookmark,
      buildDeltaAad('bookmark', webBookmark.id),
    );
    const webDelta: SyncDelta = {
      id: 'd-web-1',
      entityType: 'bookmark',
      entityId: webBookmark.id,
      ciphertext: sealedWeb.ciphertext,
      nonce: sealedWeb.nonce,
      versionClock: webBookmark.versionClock,
      isDeleted: false,
      updatedAt: webBookmark.updatedAt,
      deviceId: 'web-device',
    };

    const envAllowed = installMockChrome({
      localInitial: {
        [EXTENSION_SERVER_URL_KEY]: 'https://tesserabm.vercel.app',
        [`${STORAGE_PREFIX}masterKey`]: uint8ArrayToBase64(masterKey),
        [`${STORAGE_PREFIX}authToken`]: 'jwt-valid',
      },
      tabs: [
        { id: 1, url: 'https://example.com/article', title: 'Article', active: true, windowId: 7 },
        { id: 2, url: 'https://tesserabm.vercel.app/library', title: 'Tessera', active: false, windowId: 7 },
      ],
    });
    const fetchUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      fetchUrls.push(url);
      if (url.endsWith('/api/auth/me')) {
        return new Response(
          JSON.stringify({ user: { id: 'u-1', email: 'user@example.com', totpEnabled: false } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/sync/pull')) {
        return new Response(
          JSON.stringify({ success: true, deltas: [webDelta], nextCursor: 5 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    resetBackgroundThrottleForTests();
    await handleRuntimeMessage(
      { type: 'TESSERA_WEB_MUTATION_HINT' },
      {
        id: 'tessera-ext-id',
        tab: { id: 2, url: 'https://tesserabm.vercel.app/library' } as chrome.tabs.Tab,
      },
    );
    expect(fetchUrls).toEqual(['https://tesserabm.vercel.app/api/sync/pull']);
    expect(envAllowed.badgeHistory).toContainEqual({ tabId: 1, text: '✓' });

    // TESSERA_MUTATION_PUSHED updates active tab badge and broadcasts TESSERA_SYNC_HINT
    await handleRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
    expect(envAllowed.tabMessages).toEqual([{ tabId: 2, message: { type: 'TESSERA_SYNC_HINT' } }]);

    // TESSERA_SYNC_NOW checks auth session, syncs, updates badge, and broadcasts on pulled changes
    fetchUrls.length = 0;
    envAllowed.tabMessages.length = 0;
    await handleRuntimeMessage({ type: 'TESSERA_SYNC_NOW' });
    expect(fetchUrls).toEqual([
      'https://tesserabm.vercel.app/api/auth/me',
      'https://tesserabm.vercel.app/api/sync/pull',
    ]);
    expect(envAllowed.tabMessages).toEqual([{ tabId: 2, message: { type: 'TESSERA_SYNC_HINT' } }]);
  });

  it('computes jittered adaptive polling delays and handles 429 Retry-After + 426 upgrade halt', async () => {
    expect(computeNextSyncDelayMinutes({ statusCode: 426 })).toBeNull();
    expect(
      computeNextSyncDelayMinutes({
        nowMs: 1_000_000,
        lastMutationAtMs: 950_000,
        randomFn: () => 0.5,
      }),
    ).toBe(1);
    expect(
      computeNextSyncDelayMinutes({
        nowMs: 1_000_000,
        lastMutationAtMs: 0,
        randomFn: () => 0,
      }),
    ).toBe(4);
    expect(
      computeNextSyncDelayMinutes({
        statusCode: 429,
        retryAfterMs: 180_000,
        consecutiveFailures: 0,
        randomFn: () => 1,
      }),
    ).toBe(3);

    const env426 = installMockChrome({
      localInitial: {
        [EXTENSION_SERVER_URL_KEY]: 'https://tesserabm.vercel.app',
        [`${STORAGE_PREFIX}authToken`]: 'jwt-426',
        [`${STORAGE_PREFIX}authUser`]: JSON.stringify({
          id: 'u-1',
          email: 'user@example.com',
          totpEnabled: false,
        }),
      },
    });
    env426.alarms.set(PERIODIC_SYNC_ALARM, { name: PERIODIC_SYNC_ALARM, periodInMinutes: 5 });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/auth/me')) {
        return jsonResponse({ user: { id: 'u-1', email: 'user@example.com', totpEnabled: false } });
      }
      if (url.endsWith('/api/sync/pull')) {
        return new Response('Upgrade Required', { status: 426 });
      }
      return jsonResponse({}, 404);
    }) as typeof fetch;

    await handleAlarm({ name: PERIODIC_SYNC_ALARM, scheduledTime: Date.now() });
    expect(env426.alarms.has(PERIODIC_SYNC_ALARM)).toBe(false);
    expect(env426.badgeHistory).toContainEqual({ tabId: undefined, text: 'UPD' });
  });
});
