/**
 * Tessera MV3 Service Worker
 * Stateless across events: every wake-up hydrates from chrome.storage.local + chrome.storage.session
 * and schedules deferred work strictly via chrome.alarms.
 */

import { LocalStoreEngine } from '@tessera/core';

import {
  ALLOWED_BRIDGE_ORIGIN_PATTERNS,
  createTimeoutFetch,
  isAllowedBridgeOrigin,
  parseRuntimeMessage,
  type ExtensionRuntimeMessage,
} from './shared/bridge-protocol.js';
import {
  ExtensionStorageAdapter,
  getExtensionSettings,
  type ExtensionSettings,
} from './shared/storage-adapter.js';
import { findDuplicateBookmark, validateHttpUrl } from './shared/url-match.js';
import {
  clearVaultSessionKey,
  configureSessionStorageAccess,
  readVaultSessionKey,
  savePendingClip,
} from './shared/vault-bridge.js';

export const STORAGE_PREFIX = 'tessera_v1_';
export const SAVE_PAGE_MENU_ID = 'tessera-save-page';
export const SAVE_SELECTION_MENU_ID = 'tessera-save-selection';
export const PERIODIC_SYNC_ALARM = 'tessera-periodic-sync';
export const VAULT_AUTOLOCK_ALARM = 'tessera-vault-autolock';
export const BADGE_RESET_ALARM = 'tessera-badge-reset';

const PERIODIC_SYNC_MINUTES = 5;
const BADGE_RESET_DELAY_MINUTES = 0.05;
const DEFAULT_VAULT_AUTOLOCK_MINUTES = 5;

const BADGE_SAVED_COLOR = '#38bdf8';
const BADGE_ERROR_COLOR = '#ef4444';
const BADGE_AUTH_COLOR = '#f59e0b';

const ALLOWED_TAB_QUERY_PATTERNS = ALLOWED_BRIDGE_ORIGIN_PATTERNS.map((origin) => `${origin}/*`);

export interface BackgroundEngineContext {
  adapter: ExtensionStorageAdapter;
  engine: LocalStoreEngine;
  settings: ExtensionSettings;
}

export async function hydrateBackgroundEngine(
  fetchFn?: typeof fetch,
): Promise<BackgroundEngineContext> {
  const settings = await getExtensionSettings();
  const adapter = await ExtensionStorageAdapter.create(STORAGE_PREFIX);
  const boundGlobalFetch =
    typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
      ? globalThis.fetch.bind(globalThis)
      : undefined;

  const engine = new LocalStoreEngine({
    storage: adapter,
    prefix: STORAGE_PREFIX,
    syncServerUrl: settings.serverUrl,
    fetchFn: createTimeoutFetch(fetchFn ?? boundGlobalFetch),
  });

  const sessionKey = await readVaultSessionKey();
  if (sessionKey && engine.getVaultConfig().isConfigured) {
    engine.restoreVaultSessionKey(sessionKey);
  }

  return { adapter, engine, settings };
}

async function setActionBadge(
  text: string,
  color?: string,
  tabId?: number,
): Promise<void> {
  if (!chrome.action?.setBadgeText) {
    return;
  }
  const validTabId = typeof tabId === 'number' && tabId >= 0 ? tabId : undefined;
  const textDetails: chrome.action.BadgeTextDetails =
    validTabId !== undefined ? { tabId: validTabId, text } : { text };
  await chrome.action.setBadgeText(textDetails);

  if (color && chrome.action.setBadgeBackgroundColor) {
    const colorDetails: chrome.action.BadgeColorDetails =
      validTabId !== undefined ? { tabId: validTabId, color } : { color };
    await chrome.action.setBadgeBackgroundColor(colorDetails);
  }
}

export async function evaluateTabSavedBadge(
  tabId: number,
  rawUrl: string | undefined,
  context?: BackgroundEngineContext,
): Promise<void> {
  const safeUrl = rawUrl ? validateHttpUrl(rawUrl) : null;
  if (!safeUrl) {
    await setActionBadge('', undefined, tabId);
    return;
  }

  let ownedContext: BackgroundEngineContext | null = null;
  try {
    const activeContext = context ?? (ownedContext = await hydrateBackgroundEngine());
    const match = findDuplicateBookmark(
      activeContext.engine.getBookmarks(),
      safeUrl,
      activeContext.engine.isVaultUnlocked(),
    );
    if (match) {
      await setActionBadge('✓', BADGE_SAVED_COLOR, tabId);
    } else {
      await setActionBadge('', undefined, tabId);
    }
  } finally {
    if (ownedContext) {
      ownedContext.engine.destroy();
    }
  }
}

export async function refreshActiveTabBadge(
  context?: BackgroundEngineContext,
): Promise<void> {
  if (!chrome.tabs?.query) {
    return;
  }
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTab && typeof activeTab.id === 'number') {
      await evaluateTabSavedBadge(activeTab.id, activeTab.url, context);
    }
  } catch {
    // Ignore transient tab query errors when no browser window is focused
  }
}

function isTabUrlAllowedBridgeOrigin(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  try {
    return isAllowedBridgeOrigin(new URL(rawUrl).origin);
  } catch {
    return false;
  }
}

export async function broadcastSyncHintToTabs(): Promise<void> {
  if (!chrome.tabs?.query || !chrome.tabs?.sendMessage) {
    return;
  }
  let tabs: chrome.tabs.Tab[] = [];
  try {
    tabs = await chrome.tabs.query({ url: ALLOWED_TAB_QUERY_PATTERNS });
  } catch {
    return;
  }

  await Promise.all(
    tabs.map(async (tab) => {
      if (typeof tab.id !== 'number' || !isTabUrlAllowedBridgeOrigin(tab.url)) {
        return;
      }
      try {
        await chrome.tabs.sendMessage(tab.id, { type: 'TESSERA_SYNC_HINT' });
      } catch {
        // Content script may not be attached yet (e.g., discarded or still loading)
      }
    }),
  );
}

function notifyExtensionViews(message: ExtensionRuntimeMessage): void {
  if (!chrome.runtime?.sendMessage) {
    return;
  }
  try {
    const maybePromise = chrome.runtime.sendMessage(message) as unknown;
    if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
      void (maybePromise as Promise<unknown>).catch(() => {
        // Ignore when no popup or sidepanel view is open
      });
    }
  } catch {
    // Ignore runtime messaging failures when no views are listening
  }
}

function openSidePanelFallback(): Promise<void> {
  if (!chrome.tabs?.create || !chrome.runtime?.getURL) {
    return Promise.resolve();
  }
  return Promise.resolve(
    chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') }),
  ).then(() => undefined);
}

export function openSidePanelPreservingGesture(
  sender?: chrome.runtime.MessageSender,
  windowId?: number,
): Promise<void> {
  const sidePanelApi = chrome.sidePanel;
  if (!sidePanelApi || typeof sidePanelApi.open !== 'function') {
    return openSidePanelFallback();
  }

  const targetWindowId =
    typeof windowId === 'number' && Number.isInteger(windowId) && windowId > 0
      ? windowId
      : sender?.tab?.windowId;

  if (typeof targetWindowId === 'number') {
    try {
      return Promise.resolve(sidePanelApi.open({ windowId: targetWindowId })).catch(() =>
        openSidePanelFallback(),
      );
    } catch {
      return openSidePanelFallback();
    }
  }

  return (async () => {
    try {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const resolvedWindowId = activeTab?.windowId;
      if (typeof resolvedWindowId === 'number') {
        await sidePanelApi.open({ windowId: resolvedWindowId });
        return;
      }
    } catch {
      // Fall through to tab fallback
    }
    await openSidePanelFallback();
  })();
}

export async function ensurePeriodicSyncAlarm(): Promise<void> {
  if (!chrome.alarms?.get || !chrome.alarms?.create) {
    return;
  }
  const existing = await chrome.alarms.get(PERIODIC_SYNC_ALARM);
  if (!existing) {
    await chrome.alarms.create(PERIODIC_SYNC_ALARM, {
      periodInMinutes: PERIODIC_SYNC_MINUTES,
    });
  }
}

export async function setupInstalledState(): Promise<void> {
  await configureSessionStorageAccess();

  if (chrome.contextMenus?.removeAll && chrome.contextMenus?.create) {
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create(
      {
        id: SAVE_PAGE_MENU_ID,
        title: 'Save Page to Tessera',
        contexts: ['page'],
      },
      () => {
        void chrome.runtime?.lastError;
      },
    );
    chrome.contextMenus.create(
      {
        id: SAVE_SELECTION_MENU_ID,
        title: 'Save Selection to Tessera as Note',
        contexts: ['selection'],
      },
      () => {
        void chrome.runtime?.lastError;
      },
    );
  }

  await ensurePeriodicSyncAlarm();
}

export async function handleContextMenuClick(
  info: chrome.contextMenus.OnClickData,
  tab?: chrome.tabs.Tab,
): Promise<void> {
  if (info.menuItemId !== SAVE_PAGE_MENU_ID && info.menuItemId !== SAVE_SELECTION_MENU_ID) {
    return;
  }

  const rawUrl = tab?.url ?? info.pageUrl ?? '';
  const safeUrl = validateHttpUrl(rawUrl);
  if (!safeUrl) {
    return;
  }

  const tabId = typeof tab?.id === 'number' && tab.id >= 0 ? tab.id : undefined;
  const selectionText = typeof info.selectionText === 'string' ? info.selectionText.trim() : '';
  const notes = selectionText ? `"${selectionText}"` : '';
  const title = (typeof tab?.title === 'string' ? tab.title.trim() : '') || safeUrl;

  const { adapter, engine } = await hydrateBackgroundEngine();
  try {
    if (!engine.getAuthToken()) {
      await savePendingClip({ url: safeUrl, title, notes });
      await setActionBadge('AUTH', BADGE_AUTH_COLOR, tabId);
      if (typeof chrome.action?.openPopup === 'function') {
        try {
          await Promise.resolve(chrome.action.openPopup());
        } catch {
          // Ignore openPopup failures
        }
      }
      await adapter.flush();
      return;
    }

    const sessionResult = await engine.checkAuthSession();
    await adapter.flush();

    if (
      !engine.getAuthToken() ||
      (!sessionResult.success &&
        !/network|fetch|offline|abort|timeout/i.test(sessionResult.error ?? ''))
    ) {
      await savePendingClip({ url: safeUrl, title, notes });
      await setActionBadge('AUTH', BADGE_AUTH_COLOR, tabId);
      if (typeof chrome.action?.openPopup === 'function') {
        try {
          await Promise.resolve(chrome.action.openPopup());
        } catch {
          // Ignore openPopup failures
        }
      }
      await adapter.flush();
      return;
    }

    const duplicate = findDuplicateBookmark(
      engine.getBookmarks(),
      safeUrl,
      engine.isVaultUnlocked(),
    );

    if (!duplicate) {
      engine.addBookmark({
        url: safeUrl,
        title,
        notes,
        tags: ['quick-save'],
      });
    } else if (notes) {
      const mergedNotes = duplicate.notes ? `${duplicate.notes}\n\n${notes}` : notes;
      engine.updateBookmark(duplicate.id, { notes: mergedNotes });
    }

    await adapter.flush();

    const hadPending = engine.getPendingDeltasCount() > 0;
    const syncResult = await engine.sync();
    await adapter.flush();

    const syncSucceeded =
      syncResult.success &&
      sessionResult.success &&
      !(hadPending && engine.getPendingDeltasCount() > 0);

    if (syncSucceeded) {
      await setActionBadge('✓', BADGE_SAVED_COLOR, tabId);
      await broadcastSyncHintToTabs();
    } else {
      await setActionBadge('!', BADGE_ERROR_COLOR, tabId);
    }

    if (chrome.alarms?.create) {
      await chrome.alarms.create(BADGE_RESET_ALARM, {
        delayInMinutes: BADGE_RESET_DELAY_MINUTES,
      });
    }
  } finally {
    await adapter.flush();
    engine.destroy();
  }
}

async function runAuthenticatedSyncCycle(broadcastIfChanged: boolean): Promise<void> {
  const context = await hydrateBackgroundEngine();
  try {
    if (context.engine.getAuthToken()) {
      await context.engine.checkAuthSession();
      if (context.engine.getAuthToken()) {
        const syncResult = await context.engine.sync();
        if (
          broadcastIfChanged &&
          syncResult.success &&
          (syncResult.pulledCount > 0 || syncResult.pushedCount > 0)
        ) {
          await broadcastSyncHintToTabs();
        }
      }
      await context.adapter.flush();
    }
    await refreshActiveTabBadge(context);
  } finally {
    await context.adapter.flush();
    context.engine.destroy();
  }
}

export async function handleAlarm(alarm: chrome.alarms.Alarm): Promise<void> {
  if (alarm.name === PERIODIC_SYNC_ALARM) {
    await runAuthenticatedSyncCycle(true);
    return;
  }

  if (alarm.name === VAULT_AUTOLOCK_ALARM) {
    await clearVaultSessionKey();
    notifyExtensionViews({ type: 'TESSERA_VAULT_LOCKED' });
    await refreshActiveTabBadge();
    return;
  }

  if (alarm.name === BADGE_RESET_ALARM) {
    await refreshActiveTabBadge();
  }
}

function resolveSenderOrigin(sender?: chrome.runtime.MessageSender): string | null {
  const senderOrigin = (sender as { origin?: string } | undefined)?.origin;
  if (typeof senderOrigin === 'string' && senderOrigin) {
    return senderOrigin;
  }
  const tabUrl = sender?.tab?.url;
  if (typeof tabUrl === 'string' && tabUrl) {
    try {
      return new URL(tabUrl).origin;
    } catch {
      return null;
    }
  }
  return null;
}

export async function handleRuntimeMessage(
  message: ExtensionRuntimeMessage,
  sender?: chrome.runtime.MessageSender,
): Promise<void> {
  if (sender?.id && chrome.runtime?.id && sender.id !== chrome.runtime.id) {
    return;
  }

  switch (message.type) {
    case 'TESSERA_OPEN_SIDE_PANEL': {
      await openSidePanelPreservingGesture(sender, message.windowId);
      return;
    }
    case 'TESSERA_MUTATION_PUSHED': {
      await refreshActiveTabBadge();
      await broadcastSyncHintToTabs();
      return;
    }
    case 'TESSERA_WEB_MUTATION_HINT': {
      if (sender?.tab) {
        const origin = resolveSenderOrigin(sender);
        if (!origin || !isAllowedBridgeOrigin(origin)) {
          return;
        }
      }
      const context = await hydrateBackgroundEngine();
      try {
        if (context.engine.getAuthToken()) {
          let syncResult = await context.engine.sync();
          if (!syncResult.success) {
            const refreshed = await context.engine.checkAuthSession();
            if (refreshed.success && context.engine.getAuthToken()) {
              syncResult = await context.engine.sync();
            }
          }
          await context.adapter.flush();
          if (syncResult.success) {
            await refreshActiveTabBadge(context);
          }
        }
      } finally {
        await context.adapter.flush();
        context.engine.destroy();
      }
      return;
    }
    case 'TESSERA_SYNC_NOW': {
      await runAuthenticatedSyncCycle(true);
      return;
    }
    case 'TESSERA_VAULT_UNLOCKED': {
      const context = await hydrateBackgroundEngine();
      try {
        const timeoutMinutes = Math.max(
          1,
          context.engine.getVaultConfig().autoLockTimeoutMinutes || DEFAULT_VAULT_AUTOLOCK_MINUTES,
        );
        if (chrome.alarms?.create) {
          await chrome.alarms.create(VAULT_AUTOLOCK_ALARM, {
            delayInMinutes: timeoutMinutes,
          });
        }
        await refreshActiveTabBadge(context);
      } finally {
        context.engine.destroy();
      }
      return;
    }
    case 'TESSERA_VAULT_LOCKED': {
      if (chrome.alarms?.clear) {
        await chrome.alarms.clear(VAULT_AUTOLOCK_ALARM);
      }
      await refreshActiveTabBadge();
      return;
    }
  }
}

export function registerBackgroundListeners(): void {
  chrome.runtime.onInstalled.addListener(() => {
    void setupInstalledState();
  });

  chrome.runtime.onStartup?.addListener(() => {
    void (async () => {
      await configureSessionStorageAccess();
      await ensurePeriodicSyncAlarm();
      await refreshActiveTabBadge();
    })();
  });

  chrome.contextMenus?.onClicked.addListener((info, tab) => {
    void handleContextMenuClick(info, tab);
  });

  chrome.alarms?.onAlarm.addListener((alarm) => {
    void handleAlarm(alarm);
  });

  chrome.tabs?.onActivated.addListener((activeInfo) => {
    void (async () => {
      try {
        const tab = await chrome.tabs.get(activeInfo.tabId);
        await evaluateTabSavedBadge(activeInfo.tabId, tab.url);
      } catch {
        // Ignore if tab closed before inspection
      }
    })();
  });

  chrome.tabs?.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (!tab.active) {
      return;
    }
    if (changeInfo.url === undefined && changeInfo.status !== 'complete') {
      return;
    }
    void evaluateTabSavedBadge(tabId, changeInfo.url ?? tab.url);
  });

  chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
    const message = parseRuntimeMessage(rawMessage);
    if (!message) {
      return false;
    }

    if (message.type === 'TESSERA_OPEN_SIDE_PANEL') {
      // Invoke sidePanel.open synchronously before any await when windowId or sender.tab.windowId is known.
      const openPromise = openSidePanelPreservingGesture(sender, message.windowId);
      void openPromise.then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false }),
      );
      return true;
    }

    void handleRuntimeMessage(message, sender).then(
      () => sendResponse({ ok: true }),
      () => sendResponse({ ok: false }),
    );
    return true;
  });
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onInstalled) {
  registerBackgroundListeners();
}
