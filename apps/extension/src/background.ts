/**
 * Tessera MV3 Service Worker
 * Stateless across events: every wake-up hydrates from chrome.storage.local + chrome.storage.session
 * and schedules deferred work strictly via chrome.alarms.
 */

import {
  LocalStoreEngine,
  bookmarkNeedsMetadataBackfill,
  parseHtmlMetadata,
  runMetadataBackfill,
} from '@tessera/core';

import {
  ALLOWED_BRIDGE_ORIGIN_PATTERNS,
  createTimeoutFetch,
  isAllowedBridgeOrigin,
  parseRuntimeMessage,
  type ExtensionRuntimeMessage,
} from './shared/bridge-protocol.js';
import { captureActiveTabMetadata } from './shared/dom-metadata.js';
import {
  DEFAULT_SERVER_URL,
  ExtensionStorageAdapter,
  getExtensionSettings,
  type ExtensionSettings,
} from './shared/storage-adapter.js';
import {
  findDuplicateBookmark,
  normalizeComparableUrl,
  validateHttpUrl,
} from './shared/url-match.js';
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
export const PERIODIC_ENRICH_ALARM = 'tessera-periodic-enrich';
export const VAULT_AUTOLOCK_ALARM = 'tessera-vault-autolock';

let lastWebHintSyncMs = 0;
let trailingWebHintTimer: ReturnType<typeof setTimeout> | null = null;
let trailingWebHintPending = false;

export function resetBackgroundThrottleForTests(): void {
  lastWebHintSyncMs = 0;
  trailingWebHintPending = false;
  if (trailingWebHintTimer) {
    clearTimeout(trailingWebHintTimer);
    trailingWebHintTimer = null;
  }
}
export const BADGE_RESET_ALARM = 'tessera-badge-reset';
export const SAVE_PAGE_COMMAND = 'save-current-page';
export const SAVE_ALL_TABS_COMMAND = 'save-all-tabs';
export const OPEN_SIDE_PANEL_COMMAND = 'open-side-panel';

const PERIODIC_SYNC_MINUTES = 5;
const ACTIVE_MUTATION_SYNC_MINUTES = 1;
const ACTIVE_MUTATION_WINDOW_MS = 5 * 60 * 1000;
const MAX_BACKOFF_MINUTES = 30;
const SYNC_SCHEDULER_STATE_KEY = 'tessera_sync_scheduler_state';
const BADGE_RESET_DELAY_MINUTES = 0.05;
const DEFAULT_VAULT_AUTOLOCK_MINUTES = 5;
const BG_ENRICH_COOLDOWN_KEY = 'tessera_bg_enrich_cooldown_v1';
const BG_ENRICH_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const BG_ENRICH_BATCH_LIMIT = 5;
const BG_ENRICH_MAX_TRACKED = 500;

export interface SyncSchedulerState {
  consecutiveFailures: number;
  upgradeRequired: boolean;
  nextAllowedAtMs: number;
  lastMutationAtMs: number;
}

const DEFAULT_SCHEDULER_STATE: SyncSchedulerState = {
  consecutiveFailures: 0,
  upgradeRequired: false,
  nextAllowedAtMs: 0,
  lastMutationAtMs: 0,
};

export function computeNextSyncDelayMinutes(params: {
  nowMs?: number;
  statusCode?: number;
  retryAfterMs?: number;
  consecutiveFailures?: number;
  lastMutationAtMs?: number;
  randomFn?: () => number;
}): number | null {
  const nowMs = params.nowMs ?? Date.now();
  const rand = params.randomFn ?? Math.random;

  if (params.statusCode === 426) {
    return null;
  }

  if (params.statusCode === 429 || params.statusCode === 503) {
    const expMinutes = Math.min(
      MAX_BACKOFF_MINUTES,
      Math.pow(2, Math.min(params.consecutiveFailures ?? 0, 5)),
    );
    const retryAfterMinutes =
      typeof params.retryAfterMs === 'number' && params.retryAfterMs > 0
        ? Math.min(MAX_BACKOFF_MINUTES, params.retryAfterMs / 60_000)
        : 0;
    const ceiling = Math.max(expMinutes, retryAfterMinutes);
    // Full jitter in [0.5 * ceiling, ceiling] bounded to >= 0.5 min (30s)
    return Math.max(0.5, ceiling * (0.5 + rand() * 0.5));
  }

  const inActiveWindow =
    typeof params.lastMutationAtMs === 'number' &&
    params.lastMutationAtMs > 0 &&
    nowMs - params.lastMutationAtMs <= ACTIVE_MUTATION_WINDOW_MS;
  const baseMinutes = inActiveWindow ? ACTIVE_MUTATION_SYNC_MINUTES : PERIODIC_SYNC_MINUTES;
  // +/- 20% jitter
  const jitterFactor = 0.8 + rand() * 0.4;
  return Math.max(0.5, Math.round(baseMinutes * jitterFactor * 100) / 100);
}

async function getSyncSchedulerState(): Promise<SyncSchedulerState> {
  if (!chrome.storage?.local) return { ...DEFAULT_SCHEDULER_STATE };
  try {
    const res = await chrome.storage.local.get(SYNC_SCHEDULER_STATE_KEY);
    const raw = res[SYNC_SCHEDULER_STATE_KEY] as Partial<SyncSchedulerState> | undefined;
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_SCHEDULER_STATE };
    return {
      consecutiveFailures: Number(raw.consecutiveFailures) || 0,
      upgradeRequired: Boolean(raw.upgradeRequired),
      nextAllowedAtMs: Number(raw.nextAllowedAtMs) || 0,
      lastMutationAtMs: Number(raw.lastMutationAtMs) || 0,
    };
  } catch {
    return { ...DEFAULT_SCHEDULER_STATE };
  }
}

async function saveSyncSchedulerState(state: SyncSchedulerState): Promise<void> {
  if (!chrome.storage?.local) return;
  try {
    await chrome.storage.local.set({ [SYNC_SCHEDULER_STATE_KEY]: state });
  } catch {
    // Ignore storage errors
  }
}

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

  let engine!: LocalStoreEngine;
  engine = new LocalStoreEngine({
    storage: adapter,
    prefix: STORAGE_PREFIX,
    syncServerUrl: settings.serverUrl,
    perRecordBookmarks: true,
    fetchFn: createTimeoutFetch(fetchFn ?? boundGlobalFetch),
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
    const sidebarAction = (
      chrome as unknown as {
        sidebarAction?: { open?: () => Promise<void> | void };
      }
    ).sidebarAction;
    if (sidebarAction && typeof sidebarAction.open === 'function') {
      try {
        return Promise.resolve(sidebarAction.open()).catch(() => openSidePanelFallback());
      } catch {
        return openSidePanelFallback();
      }
    }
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
  const existingEnrich = await chrome.alarms.get(PERIODIC_ENRICH_ALARM);
  if (!existingEnrich) {
    await chrome.alarms.create(PERIODIC_ENRICH_ALARM, {
      periodInMinutes: 30,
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

export interface SaveBookmarkMetadata {
  description?: string;
  faviconUrl?: string;
  previewImageUrl?: string;
}

export async function saveBookmarkUrl(
  safeUrl: string,
  title: string,
  notes = '',
  tabId?: number,
  metadata?: SaveBookmarkMetadata,
): Promise<void> {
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

    const sessionResult = await engine.checkAuthSession({
      onTokensRotated: () => adapter.flush(),
    });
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
        description: metadata?.description || '',
        faviconUrl: metadata?.faviconUrl || '',
        previewImageUrl: metadata?.previewImageUrl || '',
        tags: ['quick-save'],
      });
    } else if (notes || metadata?.description || metadata?.faviconUrl || metadata?.previewImageUrl) {
      const updates: Record<string, string> = {};
      if (notes) {
        updates['notes'] = duplicate.notes ? `${duplicate.notes}\n\n${notes}` : notes;
      }
      if (!duplicate.description && metadata?.description) {
        updates['description'] = metadata.description;
      }
      if (!duplicate.faviconUrl && metadata?.faviconUrl) {
        updates['faviconUrl'] = metadata.faviconUrl;
      }
      if (!duplicate.previewImageUrl && metadata?.previewImageUrl) {
        updates['previewImageUrl'] = metadata.previewImageUrl;
      }
      if (Object.keys(updates).length > 0) {
        engine.updateBookmark(duplicate.id, updates);
      }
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
  const fallbackTitle = (typeof tab?.title === 'string' ? tab.title.trim() : '') || safeUrl;
  const captured = await captureActiveTabMetadata(tabId, safeUrl, fallbackTitle);
  const selectionText =
    (typeof info.selectionText === 'string' ? info.selectionText.trim() : '') ||
    captured.selectedText;
  const notes = selectionText ? `"${selectionText}"` : '';

  await saveBookmarkUrl(safeUrl, captured.title, notes, tabId, {
    description: captured.description,
    faviconUrl: captured.faviconUrl,
    previewImageUrl: captured.previewImageUrl,
  });
}

async function promptAuthenticationForSave(tabId?: number): Promise<void> {
  await setActionBadge('AUTH', BADGE_AUTH_COLOR, tabId);
  if (typeof chrome.action?.openPopup === 'function') {
    try {
      await Promise.resolve(chrome.action.openPopup());
    } catch {
      // Ignore openPopup failures
    }
  }
}

export async function saveAllOpenTabs(
  tabs: ReadonlyArray<{ id?: number; url?: string; title?: string }>,
): Promise<{ saved: number; skipped: number; authRequired?: boolean }> {
  const candidates: Array<{ url: string; title: string }> = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const tab of tabs) {
    const safeUrl = tab.url ? validateHttpUrl(tab.url) : null;
    if (!safeUrl || seen.has(safeUrl)) {
      skipped += 1;
      continue;
    }
    seen.add(safeUrl);
    const title = (typeof tab.title === 'string' ? tab.title.trim() : '') || safeUrl;
    candidates.push({ url: safeUrl, title });
  }
  if (candidates.length === 0) {
    return { saved: 0, skipped };
  }

  const { adapter, engine } = await hydrateBackgroundEngine();
  try {
    if (!engine.getAuthToken()) {
      await savePendingClip({
        url: candidates[0]!.url,
        title: candidates[0]!.title,
        notes: '',
      });
      await promptAuthenticationForSave();
      await adapter.flush();
      return { saved: 0, skipped: tabs.length, authRequired: true };
    }

    const sessionResult = await engine.checkAuthSession({
      onTokensRotated: () => adapter.flush(),
    });
    await adapter.flush();
    if (
      !engine.getAuthToken() ||
      (!sessionResult.success &&
        !/network|fetch|offline|abort|timeout/i.test(sessionResult.error ?? ''))
    ) {
      await promptAuthenticationForSave();
      await adapter.flush();
      return { saved: 0, skipped: tabs.length, authRequired: true };
    }

    const existingUrlSet = new Set<string>();
    const isVaultUnlocked = engine.isVaultUnlocked();
    for (const existing of engine.getBookmarks()) {
      if (existing.deletedAt) continue;
      if (existing.isVault && !isVaultUnlocked) continue;
      const comparable = normalizeComparableUrl(existing.url);
      if (comparable) existingUrlSet.add(comparable);
    }

    let saved = 0;
    for (const candidate of candidates) {
      const comparable = normalizeComparableUrl(candidate.url);
      if (comparable && existingUrlSet.has(comparable)) {
        skipped += 1;
        continue;
      }
      if (comparable) existingUrlSet.add(comparable);
      engine.addBookmark({
        url: candidate.url,
        title: candidate.title,
        tags: ['quick-save'],
      });
      saved += 1;
    }

    await adapter.flush();
    if (saved > 0) {
      const hadPending = engine.getPendingDeltasCount() > 0;
      const syncResult = await engine.sync();
      await adapter.flush();
      const syncSucceeded =
        syncResult.success &&
        sessionResult.success &&
        !(hadPending && engine.getPendingDeltasCount() > 0);
      if (syncSucceeded) {
        await setActionBadge('SAVED', BADGE_SAVED_COLOR);
        await broadcastSyncHintToTabs();
      } else {
        await setActionBadge('!', BADGE_ERROR_COLOR);
      }
      if (chrome.alarms?.create) {
        await chrome.alarms.create(BADGE_RESET_ALARM, {
          delayInMinutes: BADGE_RESET_DELAY_MINUTES,
        });
      }
    }
    return { saved, skipped };
  } finally {
    await adapter.flush();
    engine.destroy();
  }
}

export async function handleCommand(command: string): Promise<void> {
  if (command === SAVE_ALL_TABS_COMMAND) {
    if (!chrome.tabs?.query) return;
    try {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      await saveAllOpenTabs(tabs);
    } catch {
      // Ignore command failures when no window/tabs are available
    }
    return;
  }

  if (command === SAVE_PAGE_COMMAND) {
    if (!chrome.tabs?.query) return;
    try {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const safeUrl = activeTab?.url ? validateHttpUrl(activeTab.url) : null;
      if (!activeTab || !safeUrl) return;
      const tabId =
        typeof activeTab.id === 'number' && activeTab.id >= 0 ? activeTab.id : undefined;
      const fallbackTitle =
        (typeof activeTab.title === 'string' ? activeTab.title.trim() : '') || safeUrl;
      const captured = await captureActiveTabMetadata(tabId, safeUrl, fallbackTitle);
      const notes = captured.selectedText ? `"${captured.selectedText}"` : '';
      await saveBookmarkUrl(safeUrl, captured.title, notes, tabId, {
        description: captured.description,
        faviconUrl: captured.faviconUrl,
        previewImageUrl: captured.previewImageUrl,
      });
    } catch {
      // Ignore command failures when no active window/tab is available
    }
    return;
  }

  if (command === OPEN_SIDE_PANEL_COMMAND) {
    await openSidePanelPreservingGesture();
  }
}

function normalizeOmniboxUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  const direct = validateHttpUrl(trimmed);
  if (direct) return direct;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed)) {
    return validateHttpUrl(`https://${trimmed}`);
  }
  return null;
}

function escapeOmniboxXml(value: string): string {
  return value
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function handleOmniboxInputChanged(
  text: string,
  suggest: (suggestions: chrome.omnibox.SuggestResult[]) => void,
): void {
  const normalizedUrl = normalizeOmniboxUrl(text);
  if (normalizedUrl) {
    suggest([
      {
        content: normalizedUrl,
        description: `Save <match>${escapeOmniboxXml(normalizedUrl)}</match> to Tessera`,
      },
    ]);
    return;
  }

  const trimmed = text.trim();
  if (trimmed) {
    suggest([
      {
        content: trimmed,
        description: `Open Tessera for <match>${escapeOmniboxXml(trimmed)}</match>`,
      },
    ]);
  } else {
    suggest([]);
  }
}

export async function handleOmniboxEntered(text: string): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return;

  const normalizedUrl = normalizeOmniboxUrl(trimmed);
  if (normalizedUrl) {
    let tabId: number | undefined;
    let title = normalizedUrl;
    try {
      if (chrome.tabs?.query) {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (activeTab) {
          if (typeof activeTab.id === 'number' && activeTab.id >= 0) {
            tabId = activeTab.id;
          }
          const activeUrl = activeTab.url ? validateHttpUrl(activeTab.url) : null;
          if (activeUrl === normalizedUrl && typeof activeTab.title === 'string' && activeTab.title.trim()) {
            title = activeTab.title.trim();
          }
        }
      }
    } catch {
      // Ignore tab query failures
    }
    await saveBookmarkUrl(normalizedUrl, title, '', tabId);
    return;
  }

  const webAppBase = 'https://tesserabm.pages.dev';
  if (chrome.tabs?.create) {
    await chrome.tabs.create({ url: `${webAppBase}/?q=${encodeURIComponent(trimmed)}` });
  }
}

let activeSyncPromise: Promise<void> | null = null;

async function runAuthenticatedSyncCycle(
  broadcastIfChanged: boolean,
  skipPrecheck = false,
): Promise<void> {
  if (activeSyncPromise) {
    return activeSyncPromise;
  }
  const run = async (): Promise<void> => {
  const schedulerState = await getSyncSchedulerState();
  const nowMs = Date.now();
  if (schedulerState.upgradeRequired) {
    await setActionBadge('UPD', BADGE_ERROR_COLOR);
    return;
  }
  if (schedulerState.nextAllowedAtMs > nowMs) {
    return;
  }

  const context = await hydrateBackgroundEngine();
  try {
    if (context.engine.getAuthToken()) {
      if (!skipPrecheck) {
        await context.engine.checkAuthSession({
          onTokensRotated: () => context.adapter.flush(),
        });
      }
      if (context.engine.getAuthToken()) {
        const syncResult = await context.engine.sync();
        if (syncResult.upgradeRequired || syncResult.statusCode === 426) {
          await saveSyncSchedulerState({
            ...schedulerState,
            upgradeRequired: true,
          });
          if (chrome.alarms?.clear) {
            await chrome.alarms.clear(PERIODIC_SYNC_ALARM);
            await chrome.alarms.clear(PERIODIC_ENRICH_ALARM);
          }
          await setActionBadge('UPD', BADGE_ERROR_COLOR);
          return;
        }

        if (syncResult.statusCode === 429 || syncResult.statusCode === 503) {
          const nextFailures = schedulerState.consecutiveFailures + 1;
          const delayMinutes =
            computeNextSyncDelayMinutes({
              nowMs,
              statusCode: syncResult.statusCode,
              retryAfterMs: syncResult.retryAfterMs,
              consecutiveFailures: nextFailures,
            }) ?? PERIODIC_SYNC_MINUTES;
          await saveSyncSchedulerState({
            ...schedulerState,
            consecutiveFailures: nextFailures,
            nextAllowedAtMs: nowMs + delayMinutes * 60_000,
          });
          if (chrome.alarms?.create) {
            await chrome.alarms.create(PERIODIC_SYNC_ALARM, {
              delayInMinutes: delayMinutes,
              periodInMinutes: PERIODIC_SYNC_MINUTES,
            });
          }
        } else if (syncResult.success) {
          if (schedulerState.consecutiveFailures > 0 || schedulerState.nextAllowedAtMs > 0) {
            await saveSyncSchedulerState({
              ...schedulerState,
              consecutiveFailures: 0,
              nextAllowedAtMs: 0,
            });
          }
          if (
            broadcastIfChanged &&
            (syncResult.pulledCount > 0 || syncResult.pushedCount > 0)
          ) {
            await broadcastSyncHintToTabs();
          }
        }
      }
      await context.adapter.flush();
    }
    await refreshActiveTabBadge(context);
  } finally {
    await context.adapter.flush();
    context.engine.destroy();
  }
  };

  activeSyncPromise = run().finally(() => {
    activeSyncPromise = null;
  });
  return activeSyncPromise;
}

/**
 * Zero-knowledge background enrichment inside the extension service worker.
 * Uses the extension's existing HTTPS host permission to bypass CORS
 * without ever routing URLs through Tessera's server. Tracks attempted IDs
 * (opaque IDs only, never URLs) with a 24h cooldown so dead pages aren't retried.
 */
async function enrichMissingBookmarksInBackground(): Promise<void> {
  if (!chrome.storage?.local) return;
  const schedulerState = await getSyncSchedulerState();
  if (schedulerState.upgradeRequired || Date.now() < schedulerState.nextAllowedAtMs) {
    return;
  }

  let cooldownMap: Record<string, number> = {};
  try {
    const raw = await chrome.storage.local.get(BG_ENRICH_COOLDOWN_KEY);
    const loaded = raw[BG_ENRICH_COOLDOWN_KEY];
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
      cooldownMap = loaded as Record<string, number>;
    }
  } catch {
    cooldownMap = {};
  }

  const now = Date.now();
  const prunedCooldown: Record<string, number> = {};
  for (const [id, ts] of Object.entries(cooldownMap)) {
    if (typeof ts === 'number' && now - ts < BG_ENRICH_COOLDOWN_MS) {
      prunedCooldown[id] = ts;
    }
  }

  const context = await hydrateBackgroundEngine();
  try {
    if (!context.engine.getAuthToken()) return;

    const candidates = context.engine
      .getBookmarks()
      .filter(
        (b) =>
          !b.isVault &&
          !b.deletedAt &&
          !prunedCooldown[b.id] &&
          bookmarkNeedsMetadataBackfill(b),
      )
      .slice(0, BG_ENRICH_BATCH_LIMIT);

    if (candidates.length === 0) return;

    for (const candidate of candidates) {
      prunedCooldown[candidate.id] = now;
    }
    const entries = Object.entries(prunedCooldown).slice(-BG_ENRICH_MAX_TRACKED);
    await chrome.storage.local
      .set({ [BG_ENRICH_COOLDOWN_KEY]: Object.fromEntries(entries) })
      .catch(() => {});

    const summary = await runMetadataBackfill(candidates, {
      concurrency: 2,
      timeoutMs: 6_000,
      parseHtml: parseHtmlMetadata,
      cache: null,
      applyPatch: async (bookmark, patch) => {
        const updated = context.engine.updateBookmark(bookmark.id, patch);
        return updated ? { success: true } : { success: false, error: 'Bookmark missing' };
      },
    });

    if (summary.updated > 0) {
      await context.adapter.flush();
      const syncRes = await context.engine.sync();
      await context.adapter.flush();
      if (syncRes.success && syncRes.pushedCount > 0) {
        await broadcastSyncHintToTabs();
      }
    }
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

  if (alarm.name === PERIODIC_ENRICH_ALARM) {
    await enrichMissingBookmarksInBackground().catch(() => {});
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
      const nowMs = Date.now();
      const elapsed = nowMs - lastWebHintSyncMs;
      if (elapsed < 3_000) {
        trailingWebHintPending = true;
        if (!trailingWebHintTimer) {
          const delayMs = Math.max(250, 3_000 - elapsed);
          trailingWebHintTimer = setTimeout(() => {
            trailingWebHintTimer = null;
            if (!trailingWebHintPending) return;
            trailingWebHintPending = false;
            lastWebHintSyncMs = Date.now();
            void runAuthenticatedSyncCycle(false, true);
          }, delayMs);
        }
        return;
      }
      lastWebHintSyncMs = nowMs;
      trailingWebHintPending = false;
      await runAuthenticatedSyncCycle(false, true);
      return;
    }
    case 'TESSERA_SYNC_NOW': {
      await runAuthenticatedSyncCycle(true);
      return;
    }
    case 'TESSERA_SAVE_ALL_TABS': {
      if (!chrome.tabs?.query) return;
      const windowId = sender?.tab?.windowId;
      const tabs =
        typeof windowId === 'number'
          ? await chrome.tabs.query({ windowId })
          : await chrome.tabs.query({ currentWindow: true });
      await saveAllOpenTabs(tabs);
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

  chrome.commands?.onCommand?.addListener((command) => {
    void handleCommand(command);
  });

  chrome.omnibox?.onInputChanged?.addListener((text, suggest) => {
    handleOmniboxInputChanged(text, suggest);
  });

  chrome.omnibox?.onInputEntered?.addListener((text) => {
    void handleOmniboxEntered(text);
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
