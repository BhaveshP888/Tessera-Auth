import { useMemo } from 'react';
import { create } from 'zustand';
import type {
  AuditEvent,
  Bookmark,
  Collection,
  CollectionFolderKind,
  CreateBookmarkInput,
  CreateFeedSourceInput,
  ExtensionManifest,
  FeedMaxItems,
  FeedRetentionDays,
  FeedSource,
  FullArchiveMeta,
  Tag,
  UpdateBookmarkInput,
  VaultConfig,
  VaultUnlockMode,
} from '@tessera/schemas';
import {
  LocalStoreEngine,
  SyncEventStream,
  bookmarkNeedsMetadataBackfill,
  computeBackfillPatch,
  fuzzyRankItems,
  base64ToUint8Array,
  getEffectiveBookmarkKind,
  type GistConfig,
  type ExportBackupOptions,
  type FullBackupPayload,
  type VaultUnlockResult,
} from '@tessera/core';
import {
  STORAGE_PREFIX,
  createWebEngine,
  getLastStorageWriteError,
  onStorageWriteError,
} from './engine-runtime.js';
import { DEMO_BOOKMARK_PREFIX, createDemoLibraryPayload } from './demo-data.js';
import { registerPreferenceSyncListener, useUIStore } from './useUIStore.js';
import { fetchMetadataHybrid } from '../utils/metadata-proxy.js';
import { SSE_SYNC_ENABLED, UNFURL_PROXY_ENABLED } from '../config/features.js';

const DEMO_DISMISSED_KEY = `${STORAGE_PREFIX}demoDismissed`;

const inFlightEnrichIds = new Set<string>();
const enrichQueue: Bookmark[] = [];
let activeEnrichWorkers = 0;
const MAX_ENRICH_WORKERS = 2;

function drainBackgroundEnrichQueue(): void {
  if (typeof window === 'undefined') return;
  while (activeEnrichWorkers < MAX_ENRICH_WORKERS && enrichQueue.length > 0) {
    const target = enrichQueue.shift();
    if (!target) continue;
    activeEnrichWorkers += 1;
    void (async () => {
      try {
        const useProxy = UNFURL_PROXY_ENABLED && useUIStore.getState().usePreviewProxy;
        const result = await fetchMetadataHybrid(target.url, {
          isVault: Boolean(target.isVault),
          useProxy: !target.isVault && useProxy,
          serverUrl: engine.getSyncServerUrl(),
          authToken: engine.getAuthToken(),
          timeoutMs: 5_000,
        });
        if (result.status !== 'ok') return;

        // Re-read current bookmark state so we never overwrite edits or resurrect trashed items.
        const latest = engine.getBookmarks().find((b) => b.id === target.id);
        if (!latest || latest.deletedAt || latest.isVault) return;
        const patch = computeBackfillPatch(latest, result.metadata);
        if (!patch) return;
        useLibraryStore.getState().updateBookmark(latest.id, patch);
      } catch {
        // Silent best-effort background enrichment.
      } finally {
        inFlightEnrichIds.delete(target.id);
        activeEnrichWorkers -= 1;
        drainBackgroundEnrichQueue();
      }
    })();
  }
}

function enqueueBackgroundEnrich(bookmark: Bookmark): void {
  if (typeof window === 'undefined') return;
  if (bookmark.isVault || bookmark.deletedAt || bookmark.id.startsWith(DEMO_BOOKMARK_PREFIX)) {
    return;
  }
  if (!bookmarkNeedsMetadataBackfill(bookmark)) return;
  if (inFlightEnrichIds.has(bookmark.id)) return;
  inFlightEnrichIds.add(bookmark.id);
  enrichQueue.push(bookmark);
  drainBackgroundEnrichQueue();
}

export type ViewFilter = 'all' | 'archived' | 'trash';
export type SortOption = 'newest' | 'oldest' | 'updated' | 'title_asc' | 'title_desc' | 'domain';

export interface BookmarkFilters {
  pinned: boolean;
  favorites: boolean;
  hasNotes: boolean;
  hasPreview: boolean;
  missingPreview: boolean;
  untagged: boolean;
  uncategorized: boolean;
  onlyNotes: boolean;
  onlyImages: boolean;
  onlyPdfs: boolean;
}

export const DEFAULT_BOOKMARK_FILTERS: BookmarkFilters = {
  pinned: false,
  favorites: false,
  hasNotes: false,
  hasPreview: false,
  missingPreview: false,
  untagged: false,
  uncategorized: false,
  onlyNotes: false,
  onlyImages: false,
  onlyPdfs: false,
};

const getAllEngineBookmarks = (target: LocalStoreEngine): Bookmark[] => [
  ...target.getBookmarks(),
  ...target.getTrashedBookmarks(),
];

const safeJsonParse = <T>(key: string, fallback: T): T => {
  try {
    const item = localStorage.getItem(key);
    if (!item || item === 'undefined' || item === 'null') return fallback;
    return JSON.parse(item) as T;
  } catch {
    return fallback;
  }
};

const getInitialServerUrl = (): string => {
  const envApiUrl = (import.meta as { env?: Record<string, string | undefined> }).env?.['VITE_API_URL'];
  if (envApiUrl && envApiUrl.trim()) {
    return envApiUrl.trim().replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    if (window.location.port === '3000' || window.location.port === '5173') {
      return 'http://localhost:8787';
    }
    return window.location.origin;
  }
  return 'http://localhost:8787';
};

// Singleton engine instance
let engineInstance: LocalStoreEngine | null = null;
export const getEngine = (): LocalStoreEngine => {
  if (!engineInstance) {
    const serverUrl = getInitialServerUrl();
    const boundFetch = typeof window !== 'undefined' ? window.fetch.bind(window) : undefined;
    engineInstance = createWebEngine(serverUrl, boundFetch);
  }
  return engineInstance;
};

const engine = getEngine();

const BRIDGE_CHANNEL = 'tessera-bridge' as const;

function notifyExtensionBridge(): void {
  if (typeof window === 'undefined' || typeof window.postMessage !== 'function') {
    return;
  }
  const origin = window.location.origin;
  if (!origin || origin === 'null') {
    return;
  }
  window.postMessage(
    { channel: BRIDGE_CHANNEL, type: 'TESSERA_WEB_MUTATION' },
    origin,
  );
}

const SYNC_DEBOUNCE_MS = 60;
const SYNC_MAX_WAIT_MS = 250;
const TAB_SYNC_CHANNEL_NAME = 'tessera-state-sync';

let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let syncMaxWaitTimer: ReturnType<typeof setTimeout> | null = null;
let lockBusyRetryTimer: ReturnType<typeof setTimeout> | null = null;
let pendingFlushAfterCurrentSync = false;

function clearLockBusyRetry(): void {
  if (lockBusyRetryTimer) {
    clearTimeout(lockBusyRetryTimer);
    lockBusyRetryTimer = null;
  }
}

function scheduleLockBusyRetry(retryFn: () => void): void {
  clearLockBusyRetry();
  lockBusyRetryTimer = setTimeout(() => {
    lockBusyRetryTimer = null;
    if (!engine.getAuthToken()) return;
    if (Date.now() < syncRateLimitUntil) return;
    retryFn();
  }, 1200);
}

const tabSyncChannel: BroadcastChannel | null =
  typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined'
    ? new BroadcastChannel(TAB_SYNC_CHANNEL_NAME)
    : null;

function broadcastTabStateChange(): void {
  try {
    tabSyncChannel?.postMessage({ type: 'SYNC_NOW', at: Date.now() });
  } catch {}
}

let syncRateLimitUntil = 0;

function computePersistentSyncWarning(): string | null {
  const deadCount = engine.getDeadLetterDeltasCount();
  if (deadCount > 0) {
    return `${deadCount} change${deadCount === 1 ? '' : 's'} failed to upload and ${deadCount === 1 ? 'was' : 'were'} skipped. Click Force Sync to re-upload.`;
  }
  const deferredCount = engine.getDeferredDeltasCount();
  const canDecryptAll =
    !engine.getVaultConfig().isConfigured || engine.isVaultUnlocked();
  if (deferredCount > 0 && engine.getHasCompletedInitialPull() && canDecryptAll) {
    return `${deferredCount} synced item${deferredCount === 1 ? '' : 's'} could not be decrypted yet. Verify your Master Key or try Force Sync.`;
  }
  return null;
}

function recordSyncOutcome(res: {
  success: boolean;
  skipped?: boolean;
  statusCode?: number;
  retryAfterMs?: number;
  reason?: string;
  error?: string;
}): void {
  if (res.skipped) return;
  if (res.statusCode === 429) {
    syncRateLimitUntil = Date.now() + Math.min(120_000, Math.max(15_000, res.retryAfterMs ?? 60_000));
  }
  if (res.success) {
    syncRateLimitUntil = 0;
    const persistentWarning = computePersistentSyncWarning();
    if (useLibraryStore.getState().syncError !== persistentWarning) {
      useLibraryStore.setState({ syncError: persistentWarning });
    }
    void engine.compactSnapshotIfNeeded().catch(() => {});
    return;
  }
  const message =
    res.error?.trim() || 'Sync failed. Changes remain saved locally and will retry.';
  useLibraryStore.setState({ syncError: message });
}

function flushScheduledSync(): void {
  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
    syncDebounceTimer = null;
  }
  if (syncMaxWaitTimer) {
    clearTimeout(syncMaxWaitTimer);
    syncMaxWaitTimer = null;
  }
  if (!engine.getAuthToken()) return;

  if (engine.getIsSyncing()) {
    pendingFlushAfterCurrentSync = true;
    return;
  }

  pendingFlushAfterCurrentSync = false;
  clearLockBusyRetry();
  void engine
    .sync(false, { bypassCache: true })
    .then((res) => {
      recordSyncOutcome(res);
      if (res.skipped && res.reason === 'lock_busy') {
        scheduleLockBusyRetry(flushScheduledSync);
        return;
      }
      if (res.success && res.pushedCount > 0) {
        notifyExtensionBridge();
        broadcastTabStateChange();
      }
      if (pendingFlushAfterCurrentSync) {
        pendingFlushAfterCurrentSync = false;
        flushScheduledSync();
      }
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : 'Sync failed.';
      useLibraryStore.setState({ syncError: message });
    });
}

function scheduleSyncAndNotifyBridge(): void {
  broadcastTabStateChange();
  if (!engine.getAuthToken()) return;

  if (syncDebounceTimer) {
    clearTimeout(syncDebounceTimer);
  }
  syncDebounceTimer = setTimeout(flushScheduledSync, SYNC_DEBOUNCE_MS);

  if (!syncMaxWaitTimer) {
    syncMaxWaitTimer = setTimeout(flushScheduledSync, SYNC_MAX_WAIT_MS);
  }
}

const initialInstalledExtensions: ExtensionManifest[] = (() => {
  const raw = safeJsonParse<ExtensionManifest[]>(`${STORAGE_PREFIX}extensions`, []);
  const filtered = raw.filter((e) => e.id !== 'pinboard-import');
  const defaultExts: ExtensionManifest[] = [
    {
      id: 'html-import',
      name: 'Browser HTML Bookmarks',
      version: '2.0.0',
      description:
        'Import and export bookmarks, nested folders, and tags using Netscape HTML (Chrome, Firefox, Safari, Edge, Arc), Raindrop.io CSV, or Pocket HTML/CSV, and export faithful nested HTML.',
      author: 'tessera.community',
      permissions: ['bookmarks.read', 'bookmarks.write', 'tags.write'],
      ui: {
        commands: [
          'import-html-file',
          'export-html-file',
          'import-raindrop-csv',
          'import-pocket',
        ],
      },
    },
    {
      id: 'markdown-export',
      name: 'Markdown Exporter',
      version: '1.0.0',
      description: 'Export all bookmarks grouped by tag into clean Markdown.',
      author: 'tessera.community',
      permissions: ['bookmarks.read', 'tags.read'],
      ui: { commands: ['export-markdown'] },
    },
  ];
  for (const d of defaultExts) {
    if (!filtered.some((e) => e.id === d.id)) {
      filtered.push(d);
    }
  }
  return filtered;
})();

export interface LibraryState {
  // Data State
  bookmarks: Bookmark[];
  tags: Tag[];
  collections: Collection[];
  feedSources: FeedSource[];
  pendingDeltasCount: number;
  deadLetterCount: number;
  deferredDeltasCount: number;
  masterKeyBase64: string;
  isSyncing: boolean;
  syncError: string | null;
  hasCompletedInitialPull: boolean;
  storageWriteError: string | null;
  syncServerUrl: string;
  deviceId: string;
  syncCursor: number;
  serverLatestSeq: number | null;
  lastSyncedAt: string | null;
  isRealtimeConnected: boolean;

  // Filter & Section UI State
  searchQuery: string;
  selectedTag: string | null;
  selectedCollectionId: string | null;
  viewFilter: ViewFilter;
  activeFilters: BookmarkFilters;
  sortBy: SortOption;
  activeSection: 'library' | 'vault' | 'mosaics';
  trashToast: { ids: string[]; message: string } | null;

  // Vault State
  vaultConfig: VaultConfig;
  isVaultUnlocked: boolean;

  // Audit Logs & Extensions
  auditLogs: AuditEvent[];
  installedExtensions: ExtensionManifest[];
  gistConfig: GistConfig;

  // Actions
  setSearchQuery: (query: string) => void;
  setSelectedTag: (tag: string | null) => void;
  setSelectedCollectionId: (id: string | null) => void;
  setViewFilter: (filter: ViewFilter) => void;
  toggleBookmarkFilter: (key: keyof BookmarkFilters) => void;
  clearBookmarkFilters: () => void;
  setSortBy: (sort: SortOption) => void;
  setActiveSection: (section: 'library' | 'vault' | 'mosaics') => void;
  setSyncServerUrl: (url: string) => void;
  dismissStorageWriteError: () => void;
  dismissSyncError: () => void;

  addBookmark: (input: CreateBookmarkInput & { id?: string; idempotencyKey?: string }) => Bookmark;
  updateBookmark: (id: string, input: UpdateBookmarkInput) => Bookmark | null;
  deleteBookmark: (id: string) => boolean;
  restoreBookmark: (id: string) => Bookmark | null;
  purgeBookmark: (id: string) => boolean;
  emptyTrash: () => number;
  dismissTrashToast: () => void;
  undoDelete: () => void;
  toggleFavorite: (id: string) => void;
  togglePin: (id: string) => void;
  toggleArchive: (id: string) => void;

  bulkUpdateBookmarks: (ids: string[], input: UpdateBookmarkInput) => void;
  bulkDeleteBookmarks: (ids: string[]) => void;
  bulkRestoreBookmarks: (ids: string[]) => void;
  bulkPurgeBookmarks: (ids: string[]) => void;
  mergeDuplicateBookmarks: (
    primaryId: string,
    duplicateIds: string[],
  ) => { success: boolean; error?: string; removedIds?: string[] };

  addTag: (name: string, color?: string) => void;
  deleteTag: (nameOrId: string) => void;
  addCollection: (
    name: string,
    color?: string,
    parentId?: string | null,
    description?: string,
    icon?: string,
    folderKind?: CollectionFolderKind,
  ) => Collection;
  updateCollection: (
    id: string,
    updates: Partial<
      Pick<Collection, 'name' | 'color' | 'description' | 'parentId' | 'sortOrder' | 'folderKind'>
    > & { icon?: string | null },
  ) => Collection | null;
  deleteCollection: (id: string) => void;

  addFeedSource: (input: CreateFeedSourceInput) => FeedSource;
  updateFeedSource: (
    id: string,
    updates: Partial<{
      url: string;
      title: string;
      siteUrl: string;
      folderId: string | null;
      enabled: boolean;
      retentionDays: FeedRetentionDays;
      maxItems: FeedMaxItems;
      readEntryKeys: string[];
    }>,
  ) => FeedSource | null;
  deleteFeedSource: (id: string) => void;
  setFeedEntryRead: (feedId: string, entryKey: string, isRead: boolean) => void;

  setupVault: (
    secret: string,
    wipeAfterAttempts?: number,
    autoLockMinutes?: number,
    options?: { unlockMode?: VaultUnlockMode },
  ) => { success: boolean; error?: string };
  changeVaultUnlockSecret: (
    currentSecret: string,
    newSecret: string,
    options?: {
      unlockMode?: VaultUnlockMode;
      wipeAfterAttempts?: number;
      autoLockMinutes?: number;
    },
  ) => { success: boolean; error?: string };
  updateVaultPolicies: (policies: {
    wipeAfterAttempts?: number;
    autoLockMinutes?: number;
  }) => { success: boolean; error?: string };
  restoreVaultFromSync: (
    passphrase: string,
    localSecret: string,
    wipeAfterAttempts?: number,
    autoLockMinutes?: number,
    options?: { unlockMode?: VaultUnlockMode },
  ) => { success: boolean; error?: string };
  wipeVaultData: () => void;
  unlockVault: (secret: string) => VaultUnlockResult | Promise<VaultUnlockResult>;
  lockVault: () => void;
  enableVaultSync: (passphrase: string, userSecret: string) => { success: boolean; error?: string };
  disableVaultSync: () => void;

  saveFullArchiveHtml: (
    bookmarkId: string,
    rawHtml: string,
    options: {
      source: FullArchiveMeta['source'];
      finalUrl?: string;
      title?: string;
      truncatedAssets?: number;
      preferCloud?: boolean;
    },
  ) => Promise<{ success: boolean; meta?: FullArchiveMeta; error?: string }>;
  loadFullArchiveHtml: (
    bookmarkId: string,
  ) => Promise<{ success: boolean; html?: string; meta?: FullArchiveMeta; error?: string }>;
  deleteFullArchive: (bookmarkId: string) => Promise<{ success: boolean }>;

  importMasterKey: (b64: string) => { success: boolean; error?: string };
  performSync: (
    forceFullPush?: boolean,
  ) => Promise<{
    success: boolean;
    pulledCount?: number;
    pushedCount?: number;
    skipped?: boolean;
    reason?: 'already_syncing' | 'lock_busy';
    error?: string;
  }>;
  fullRepullFromServer: () => Promise<{
    success: boolean;
    pulledCount?: number;
    pushedCount?: number;
    skipped?: boolean;
    reason?: 'already_syncing' | 'lock_busy';
    error?: string;
  }>;
  exportFullBackup: (options?: ExportBackupOptions) => FullBackupPayload;
  restoreFullBackup: (
    backup: FullBackupPayload,
  ) => Promise<{ success: boolean; restoredCount: number; error?: string }>;
  setGistConfig: (updates: Partial<GistConfig>) => GistConfig | undefined;
  backupToGist: () => Promise<{ success: boolean; gistId?: string; error?: string }>;
  restoreFromGist: (
    gistId?: string,
  ) => Promise<{ success: boolean; restoredCount?: number; error?: string }>;
  clearDemoData: () => number;
  logAudit: (
    type: AuditEvent['type'],
    status: AuditEvent['status'],
    details?: Record<string, unknown>,
    errorMessage?: string,
  ) => void;
}

export const useLibraryStore = create<LibraryState>()((set, get) => ({
  bookmarks: getAllEngineBookmarks(engine),
  tags: engine.getTags(),
  collections: engine.getCollections(),
  feedSources: engine.getFeedSources(),
  pendingDeltasCount: engine.getPendingDeltasCount(),
  deadLetterCount: engine.getDeadLetterDeltasCount(),
  deferredDeltasCount: engine.getDeferredDeltasCount(),
  masterKeyBase64: engine.getMasterKeyBase64(),
  isSyncing: engine.getIsSyncing(),
  syncError: computePersistentSyncWarning(),
  hasCompletedInitialPull: engine.getHasCompletedInitialPull(),
  storageWriteError: getLastStorageWriteError(),
  syncServerUrl: getInitialServerUrl(),
  deviceId: engine.getDeviceId(),
  syncCursor: engine.getSyncCursor(),
  serverLatestSeq: engine.getLastServerLatestSeq(),
  lastSyncedAt: engine.getLastSyncedAt(),
  isRealtimeConnected: false,

  searchQuery: '',
  selectedTag: null,
  selectedCollectionId: null,
  viewFilter: 'all',
  activeFilters: { ...DEFAULT_BOOKMARK_FILTERS },
  sortBy: safeJsonParse<SortOption>(`${STORAGE_PREFIX}sortBy`, 'newest'),
  activeSection: 'library',
  trashToast: null,

  vaultConfig: engine.getVaultConfig(),
  isVaultUnlocked: engine.isVaultUnlocked(),

  auditLogs: safeJsonParse(`${STORAGE_PREFIX}auditLogs`, []),
  installedExtensions: initialInstalledExtensions,
  gistConfig: engine.getGistConfig(),

  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setSelectedTag: (selectedTag) => set({ selectedTag }),
  setSelectedCollectionId: (selectedCollectionId) => set({ selectedCollectionId }),
  setViewFilter: (viewFilter) => set({ viewFilter }),
  toggleBookmarkFilter: (key) =>
    set((state) => ({
      activeFilters: {
        ...state.activeFilters,
        [key]: !state.activeFilters[key],
      },
    })),
  clearBookmarkFilters: () => set({ activeFilters: { ...DEFAULT_BOOKMARK_FILTERS } }),
  setSortBy: (sortBy) => {
    try {
      localStorage.setItem(`${STORAGE_PREFIX}sortBy`, JSON.stringify(sortBy));
    } catch {
      // ignore storage errors
    }
    set({ sortBy });
  },

  setActiveSection: (activeSection) => {
    set({
      activeSection,
      selectedCollectionId: null,
      selectedTag: null,
      searchQuery: '',
    });
  },

  setSyncServerUrl: (url) => {
    set({ syncServerUrl: url });
    engine.setSyncServerUrl(url);
  },
  dismissStorageWriteError: () => set({ storageWriteError: null }),
  dismissSyncError: () => set({ syncError: null }),

  logAudit: (type, status, details = {}, errorMessage) => {
    const entry: AuditEvent = {
      id: crypto.randomUUID(),
      type,
      status,
      timestamp: new Date().toISOString(),
      details,
      errorMessage,
    };
    const next = [entry, ...get().auditLogs].slice(0, 100);
    localStorage.setItem(`${STORAGE_PREFIX}auditLogs`, JSON.stringify(next));
    set({ auditLogs: next });
  },

  setupVault: (secret, wipeAfterAttempts = 5, autoLockMinutes = 5, options) => {
    const res = engine.setupVault(secret, wipeAfterAttempts, autoLockMinutes, options);
    if (res.success) {
      set({ vaultConfig: engine.getVaultConfig(), isVaultUnlocked: true });
      get().logAudit('vault_setup', 'success', { unlockMode: options?.unlockMode ?? 'pin' });
      scheduleSyncAndNotifyBridge();
    } else {
      get().logAudit('vault_setup', 'error', {}, res.error);
    }
    return res;
  },

  changeVaultUnlockSecret: (currentSecret, newSecret, options) => {
    const res = engine.changeVaultUnlockSecret(currentSecret, newSecret, options);
    if (res.success) {
      set({ vaultConfig: engine.getVaultConfig(), isVaultUnlocked: true });
      get().logAudit('vault_setup', 'success', {
        action: 'change_unlock_secret',
        unlockMode: options?.unlockMode ?? 'pin',
      });
      scheduleSyncAndNotifyBridge();
    } else {
      get().logAudit('vault_setup', 'error', { action: 'change_unlock_secret' }, res.error);
    }
    return res;
  },

  updateVaultPolicies: (policies) => {
    const res = engine.updateVaultPolicies(policies);
    if (res.success) {
      set({ vaultConfig: engine.getVaultConfig() });
      scheduleSyncAndNotifyBridge();
    }
    return res;
  },

  restoreVaultFromSync: (passphrase, localSecret, wipeAfterAttempts = 5, autoLockMinutes = 5, options) => {
    const res = engine.restoreVaultFromSync(
      passphrase,
      localSecret,
      wipeAfterAttempts,
      autoLockMinutes,
      options,
    );
    if (res.success) {
      set({ vaultConfig: engine.getVaultConfig(), isVaultUnlocked: true });
      get().logAudit('vault_unlocked', 'success', { source: 'sync_restore' });
      scheduleSyncAndNotifyBridge();
    } else {
      get().logAudit('vault_unlocked', 'error', {}, res.error);
    }
    return res;
  },

  wipeVaultData: () => {
    engine.wipeVault();
    set({
      vaultConfig: engine.getVaultConfig(),
      isVaultUnlocked: false,
      activeSection: 'library',
    });
    get().logAudit('vault_wiped', 'warning', {});
    scheduleSyncAndNotifyBridge();
  },

  unlockVault: (pin) => {
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
      return (async () => {
        const res = await engine.unlockVaultAsync(pin);
        set({
          vaultConfig: engine.getVaultConfig(),
          isVaultUnlocked: engine.isVaultUnlocked(),
          ...(res.success ? { activeSection: 'vault' as const } : {}),
        });
        if (res.success) {
          get().logAudit('vault_unlocked', 'success', {});
        } else if (res.wiped) {
          get().logAudit('vault_wiped', 'error', { reason: 'max_failed_attempts_exceeded' });
        } else {
          get().logAudit('vault_pin_failed', 'warning', {
            remainingAttempts: res.remainingAttempts,
          });
        }
        return res;
      })();
    }
    const res = engine.unlockVault(pin);
    set({
      vaultConfig: engine.getVaultConfig(),
      isVaultUnlocked: engine.isVaultUnlocked(),
      ...(res.success ? { activeSection: 'vault' as const } : {}),
    });
    if (res.success) {
      get().logAudit('vault_unlocked', 'success', {});
    } else if (res.wiped) {
      get().logAudit('vault_wiped', 'error', { reason: 'max_failed_attempts_exceeded' });
    } else {
      get().logAudit('vault_pin_failed', 'warning', {
        remainingAttempts: res.remainingAttempts,
      });
    }
    return res;
  },

  lockVault: () => {
    engine.lockVault();
    set({
      vaultConfig: engine.getVaultConfig(),
      isVaultUnlocked: false,
      activeSection: 'library',
    });
    get().logAudit('vault_locked', 'success', {});
  },

  enableVaultSync: (passphrase, userPin) => {
    const res = engine.enableVaultSync(passphrase, userPin);
    if (res.success) {
      set({ vaultConfig: engine.getVaultConfig() });
      get().logAudit('vault_sync_enabled', 'success', {});
      scheduleSyncAndNotifyBridge();
    } else {
      get().logAudit('vault_sync_enabled', 'error', {}, res.error);
    }
    return res;
  },

  disableVaultSync: () => {
    engine.disableVaultSync();
    set({ vaultConfig: engine.getVaultConfig() });
    get().logAudit('vault_sync_disabled', 'success', {});
    scheduleSyncAndNotifyBridge();
  },

  saveFullArchiveHtml: async (bookmarkId, rawHtml, options) => {
    const res = await engine.saveFullArchiveHtml(bookmarkId, rawHtml, options);
    if (res.success) {
      get().logAudit('sync_push', 'success', {
        action: 'save_full_archive',
        id: bookmarkId,
        storage: res.meta?.storage ?? 'local',
        bytes: res.meta?.byteLength ?? 0,
      });
      scheduleSyncAndNotifyBridge();
    }
    return res;
  },

  loadFullArchiveHtml: async (bookmarkId) => engine.loadFullArchiveHtml(bookmarkId),

  deleteFullArchive: async (bookmarkId) => {
    const res = await engine.deleteFullArchive(bookmarkId);
    if (res.success) {
      scheduleSyncAndNotifyBridge();
    }
    return res;
  },

  addBookmark: (input) => {
    const isVault = input.isVault || get().activeSection === 'vault';
    const created = engine.addBookmark({ ...input, isVault });
    get().logAudit('sync_push', 'success', { action: 'create_bookmark', id: created.id });
    scheduleSyncAndNotifyBridge();
    if (!created.isVault && bookmarkNeedsMetadataBackfill(created)) {
      enqueueBackgroundEnrich(created);
    }
    return created;
  },

  updateBookmark: (id, input) => {
    const updated = engine.updateBookmark(id, input);
    if (updated) {
      get().logAudit('sync_push', 'success', { action: 'update_bookmark', id });
      scheduleSyncAndNotifyBridge();
    }
    return updated;
  },

  toggleFavorite: (id) => {
    const item = engine.getBookmarks().find((b) => b.id === id);
    if (item) {
      get().updateBookmark(id, { isFavorite: !item.isFavorite });
    }
  },

  togglePin: (id) => {
    const item = engine.getBookmarks().find((b) => b.id === id);
    if (item) {
      get().updateBookmark(id, { isPinned: !item.isPinned });
    }
  },

  toggleArchive: (id) => {
    const item = engine.getBookmarks().find((b) => b.id === id);
    if (item) {
      get().updateBookmark(id, { isArchived: !item.isArchived });
    }
  },

  deleteBookmark: (id) => {
    const deleted = engine.deleteBookmark(id);
    if (deleted) {
      get().logAudit('sync_push', 'success', { action: 'delete_bookmark', id });
      set({ trashToast: { ids: [id], message: 'Bookmark moved to Trash' } });
      scheduleSyncAndNotifyBridge();
    }
    return deleted;
  },

  restoreBookmark: (id) => {
    const restored = engine.restoreBookmark(id);
    if (restored) {
      get().logAudit('sync_push', 'success', { action: 'restore_bookmark', id });
      set({
        trashToast:
          get().trashToast?.ids.includes(id)
            ? null
            : get().trashToast,
      });
      scheduleSyncAndNotifyBridge();
    }
    return restored;
  },

  purgeBookmark: (id) => {
    const purged = engine.purgeBookmark(id);
    if (purged) {
      get().logAudit('sync_push', 'success', { action: 'purge_bookmark', id });
      scheduleSyncAndNotifyBridge();
    }
    return purged;
  },

  emptyTrash: () => {
    const count = engine.emptyTrash();
    if (count > 0) {
      get().logAudit('sync_push', 'success', { action: 'empty_trash', count });
      set({ trashToast: null });
      scheduleSyncAndNotifyBridge();
    }
    return count;
  },

  dismissTrashToast: () => set({ trashToast: null }),

  mergeDuplicateBookmarks: (primaryId, duplicateIds) => {
    const res = engine.mergeDuplicateBookmarks(primaryId, duplicateIds);
    if (!res.success) {
      return { success: false, error: res.error };
    }
    const removedIds = res.mergedIds ?? [];
    get().logAudit('sync_push', 'success', {
      action: 'merge_duplicates',
      primaryId,
      removedCount: removedIds.length,
    });
    if (removedIds.length > 0) {
      set({
        trashToast: {
          ids: removedIds,
          message: `Merged duplicates — ${removedIds.length} moved to Trash`,
        },
      });
    }
    scheduleSyncAndNotifyBridge();
    return { success: true, removedIds };
  },

  undoDelete: () => {
    const toast = get().trashToast;
    if (!toast || toast.ids.length === 0) return;
    const restored = engine.bulkRestoreBookmarks(toast.ids);
    if (restored.length > 0) {
      get().logAudit('sync_push', 'success', {
        action: 'restore_bookmark',
        count: restored.length,
      });
      scheduleSyncAndNotifyBridge();
    }
    set({ trashToast: null });
  },

  bulkUpdateBookmarks: (ids, input) => {
    if (ids.length === 0) return;
    const updated = engine.bulkUpdateBookmarks(ids, input);
    if (updated.length > 0) {
      get().logAudit('sync_push', 'success', {
        action: 'bulk_update_bookmarks',
        count: updated.length,
      });
      scheduleSyncAndNotifyBridge();
    }
  },

  bulkDeleteBookmarks: (ids) => {
    if (ids.length === 0) return;
    const count = engine.bulkDeleteBookmarks(ids);
    if (count > 0) {
      get().logAudit('sync_push', 'success', { action: 'bulk_delete_bookmarks', count });
      set({
        trashToast: {
          ids: [...ids],
          message: `${count} bookmark${count === 1 ? '' : 's'} moved to Trash`,
        },
      });
      scheduleSyncAndNotifyBridge();
    }
  },

  bulkRestoreBookmarks: (ids) => {
    if (ids.length === 0) return;
    const restored = engine.bulkRestoreBookmarks(ids);
    if (restored.length > 0) {
      get().logAudit('sync_push', 'success', {
        action: 'bulk_restore_bookmarks',
        count: restored.length,
      });
      scheduleSyncAndNotifyBridge();
    }
  },

  bulkPurgeBookmarks: (ids) => {
    if (ids.length === 0) return;
    const count = engine.bulkPurgeBookmarks(ids);
    if (count > 0) {
      get().logAudit('sync_push', 'success', { action: 'bulk_purge_bookmarks', count });
      scheduleSyncAndNotifyBridge();
    }
  },

  addTag: (name, color) => {
    engine.addTag(name, color);
    scheduleSyncAndNotifyBridge();
  },

  deleteTag: (nameOrId) => {
    const deleted = engine.deleteTag(nameOrId);
    if (deleted) {
      scheduleSyncAndNotifyBridge();
    }
  },

  addCollection: (name, color, parentId = null, description, icon, folderKind) => {
    const created = engine.addCollection(name, color, parentId, description, icon, folderKind);
    get().logAudit('sync_push', 'success', { action: 'create_collection', id: created.id });
    scheduleSyncAndNotifyBridge();
    return created;
  },

  updateCollection: (id, updates) => {
    const updated = engine.updateCollection(id, updates);
    if (updated) {
      get().logAudit('sync_push', 'success', { action: 'update_collection', id });
      scheduleSyncAndNotifyBridge();
    }
    return updated;
  },

  deleteCollection: (id) => {
    const deleted = engine.deleteCollection(id);
    if (deleted) {
      scheduleSyncAndNotifyBridge();
    }
  },

  addFeedSource: (input) => {
    const created = engine.addFeedSource(input);
    scheduleSyncAndNotifyBridge();
    return created;
  },

  updateFeedSource: (id, updates) => {
    const updated = engine.updateFeedSource(id, updates);
    if (updated) {
      scheduleSyncAndNotifyBridge();
    }
    return updated;
  },

  deleteFeedSource: (id) => {
    const deleted = engine.deleteFeedSource(id);
    if (deleted) {
      scheduleSyncAndNotifyBridge();
    }
  },

  setFeedEntryRead: (feedId, entryKey, isRead) => {
    const updated = engine.setFeedEntryRead(feedId, entryKey, isRead);
    if (updated) {
      scheduleSyncAndNotifyBridge();
    }
  },

  importMasterKey: (b64) => {
    const res = engine.setMasterKey(b64);
    if (res.success) {
      get().logAudit('master_key_imported', 'success', {});
      scheduleSyncAndNotifyBridge();
    } else {
      get().logAudit('master_key_imported', 'error', {}, res.error);
    }
    return res;
  },

  performSync: async (forceFullPush = false) => {
    const res = await engine.sync(forceFullPush, { bypassCache: true });
    recordSyncOutcome(res);
    if (res.skipped) {
      if (res.reason === 'already_syncing') {
        pendingFlushAfterCurrentSync = true;
      }
      return res;
    }
    if (res.success) {
      if (res.pulledCount > 0) get().logAudit('sync_pull', 'success', { pulledCount: res.pulledCount });
      if (res.pushedCount > 0) get().logAudit('sync_push', 'success', { pushedCount: res.pushedCount });
    } else {
      get().logAudit('sync_pull', 'error', {}, res.error);
    }
    return res;
  },

  fullRepullFromServer: async () => {
    const res = await engine.fullRepull();
    recordSyncOutcome(res);
    if (res.skipped) {
      if (res.reason === 'already_syncing') {
        pendingFlushAfterCurrentSync = true;
      }
      return res;
    }
    if (res.success) {
      get().logAudit('sync_pull', 'success', {
        action: 'full_repull',
        pulledCount: res.pulledCount,
      });
    } else {
      get().logAudit('sync_pull', 'error', { action: 'full_repull' }, res.error);
    }
    return res;
  },

  exportFullBackup: (options) => {
    return engine.exportBackup(options);
  },

  restoreFullBackup: async (backup) => {
    const res = await engine.restoreBackup(backup);
    if (res.success) {
      set({ vaultConfig: engine.getVaultConfig() });
      get().logAudit('master_key_imported', 'success', { backupRestored: true, count: res.restoredCount });
      broadcastTabStateChange();
      if (engine.getAuthToken()) {
        if (engine.getIsSyncing()) {
          pendingFlushAfterCurrentSync = true;
        } else {
          const syncRes = await engine.sync();
          recordSyncOutcome(syncRes);
          if (syncRes.success) {
            notifyExtensionBridge();
            broadcastTabStateChange();
          }
        }
      }
    }
    return res;
  },

  setGistConfig: (updates) => {
    engine.setGistConfig(updates);
    const cfg = engine.getGistConfig();
    set({ gistConfig: cfg });
    return cfg;
  },

  backupToGist: async () => {
    const res = await engine.backupToGist();
    set({ gistConfig: engine.getGistConfig() });
    if (res.success) {
      get().logAudit('sync_push', 'success', { action: 'gist_backup', gistId: res.gistId });
    } else {
      get().logAudit('sync_push', 'error', { action: 'gist_backup' }, res.error);
    }
    return res;
  },

  restoreFromGist: async (gistId) => {
    const res = await engine.restoreFromGist(gistId);
    set({ gistConfig: engine.getGistConfig(), vaultConfig: engine.getVaultConfig() });
    if (res.success) {
      get().logAudit('master_key_imported', 'success', { action: 'gist_restore', count: res.restoredCount });
      scheduleSyncAndNotifyBridge();
    } else {
      get().logAudit('master_key_imported', 'error', { action: 'gist_restore' }, res.error);
    }
    return res;
  },

  clearDemoData: () => {
    const removed = engine.clearDemoData();
    try {
      localStorage.setItem(DEMO_DISMISSED_KEY, '1');
    } catch {
      // Ignore storage write errors in restricted browsing modes.
    }
    set({
      selectedCollectionId: null,
      selectedTag: null,
    });
    return removed;
  },
}));

// Sync engine events directly into Zustand store
engine.subscribe(() => {
  const isUnlocked = engine.isVaultUnlocked();
  useLibraryStore.setState((state) => ({
    bookmarks: getAllEngineBookmarks(engine),
    tags: engine.getTags(),
    collections: engine.getCollections(),
    feedSources: engine.getFeedSources(),
    pendingDeltasCount: engine.getPendingDeltasCount(),
    deadLetterCount: engine.getDeadLetterDeltasCount(),
    deferredDeltasCount: engine.getDeferredDeltasCount(),
    masterKeyBase64: engine.getMasterKeyBase64(),
    isSyncing: engine.getIsSyncing(),
    hasCompletedInitialPull: engine.getHasCompletedInitialPull(),
    syncCursor: engine.getSyncCursor(),
    serverLatestSeq: engine.getLastServerLatestSeq(),
    lastSyncedAt: engine.getLastSyncedAt(),
    isVaultUnlocked: isUnlocked,
    vaultConfig: engine.getVaultConfig(),
    gistConfig: engine.getGistConfig(),
    ...(!isUnlocked && state.activeSection === 'vault' ? { activeSection: 'library' as const } : {}),
  }));
});

if (typeof window !== 'undefined') {
  onStorageWriteError((message) => {
    useLibraryStore.setState({ storageWriteError: message });
  });
}

// Seed curated demo bookmarks for first-time signed-out visitors.
if (typeof window !== 'undefined') {
  const isDismissed = (() => {
    try {
      return localStorage.getItem(DEMO_DISMISSED_KEY) === '1';
    } catch {
      return false;
    }
  })();

  if (
    !engine.getAuthToken() &&
    !isDismissed &&
    engine.getBookmarks().length === 0 &&
    engine.getCollections().length === 0
  ) {
    engine.seedDemoData(createDemoLibraryPayload());
  }

  // Strip demo bookmarks automatically whenever a user becomes authenticated
  // so demo data never mixes into or syncs with a real cloud account.
  // Also hydrate E2EE synced UI preferences on pull/login without echoing mutations back.
  let wasAuthed = Boolean(engine.getAuthToken());
  let lastAppliedPrefsStamp = engine.getUserPreferences().updatedAt ?? '';

  registerPreferenceSyncListener((patch) => {
    if (!engine.getAuthToken()) return;
    const updated = engine.updateUserPreferences(patch);
    if (updated.updatedAt) {
      lastAppliedPrefsStamp = updated.updatedAt;
    }
    scheduleSyncAndNotifyBridge();
  });

  engine.subscribe(() => {
    const isAuthed = Boolean(engine.getAuthToken());
    if (isAuthed && !wasAuthed) {
      const hasDemo = engine.getBookmarks().some((b) => b.id.startsWith(DEMO_BOOKMARK_PREFIX));
      if (hasDemo) {
        engine.clearDemoData();
      }
    }
    const prefs = engine.getUserPreferences();
    if (prefs.updatedAt && prefs.updatedAt !== lastAppliedPrefsStamp) {
      lastAppliedPrefsStamp = prefs.updatedAt;
      useUIStore.getState().hydrateFromSyncedPreferences(prefs);
    }
    wasAuthed = isAuthed;
  });
}

// Realtime SSE invalidation + adaptive fallback polling (only when signed in)
if (typeof window !== 'undefined') {
  const boundFetch = window.fetch.bind(window);
  let lastStreamToken: string | null = null;

  const syncIfSignedIn = () => {
    if (!engine.getAuthToken()) return;
    if (Date.now() < syncRateLimitUntil) return;
    if (engine.getIsSyncing()) {
      pendingFlushAfterCurrentSync = true;
      return;
    }
    pendingFlushAfterCurrentSync = false;
    clearLockBusyRetry();
    void engine
      .sync(false, { bypassCache: true })
      .then((res) => {
        recordSyncOutcome(res);
        if (res.skipped) {
          if (res.reason === 'lock_busy') {
            scheduleLockBusyRetry(syncIfSignedIn);
          } else if (res.reason === 'already_syncing') {
            pendingFlushAfterCurrentSync = true;
          }
          return;
        }
        // Only ping extension/other tabs when this tab actually pushed new mutations;
        // broadcasting on empty pulls creates a cross-tab/extension 429 feedback loop.
        if (res.success && res.pushedCount > 0) {
          notifyExtensionBridge();
          broadcastTabStateChange();
        }
        if (pendingFlushAfterCurrentSync) {
          pendingFlushAfterCurrentSync = false;
          syncIfSignedIn();
        }
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : 'Sync failed.';
        useLibraryStore.setState({ syncError: message });
      });
  };

  const syncStream = new SyncEventStream({
    getServerUrl: () => engine.getSyncServerUrl(),
    getAuthToken: () => engine.getAuthToken(),
    getCursor: () => engine.getSyncCursor(),
    fetchFn: boundFetch,
    onSeqAdvanced: () => {
      syncIfSignedIn();
    },
    onAuthExpired: () => {
      void engine.checkAuthSession().catch(() => {});
    },
    onConnectionChange: (isConnected) => {
      useLibraryStore.setState({ isRealtimeConnected: isConnected });
    },
  });

  const reconcileStreamLifecycle = () => {
    if (!SSE_SYNC_ENABLED) {
      if (lastStreamToken !== null) {
        lastStreamToken = null;
        syncStream.stop();
      }
      return;
    }
    const token = engine.getAuthToken();
    if (!token) {
      if (lastStreamToken !== null) {
        lastStreamToken = null;
        syncStream.stop();
      }
      if (useLibraryStore.getState().syncError !== null) {
        useLibraryStore.setState({ syncError: null });
      }
      return;
    }
    if (token !== lastStreamToken) {
      lastStreamToken = token;
      syncStream.stop();
      syncStream.start();
    }
  };

  engine.subscribe(reconcileStreamLifecycle);
  reconcileStreamLifecycle();
  syncIfSignedIn();

  window.addEventListener('focus', () => {
    syncIfSignedIn();
    if (engine.getAuthToken()) syncStream.reconnectNow();
  });

  window.addEventListener('online', () => {
    syncIfSignedIn();
    if (engine.getAuthToken()) syncStream.reconnectNow();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && engine.getAuthToken()) {
      syncIfSignedIn();
      syncStream.reconnectNow();
    }
  });

  tabSyncChannel?.addEventListener('message', (event: MessageEvent<unknown>) => {
    const data = event.data;
    if (typeof data === 'object' && data !== null && (data as { type?: unknown }).type === 'SYNC_NOW') {
      syncIfSignedIn();
    }
  });

  // Safety-net fallback poll: 60s while SSE is live, 15s while disconnected.
  // Subtract 1s tolerance so slight setInterval jitter never doubles 15s -> 30s.
  let lastFallbackPollAt = Date.now();
  setInterval(() => {
    if (!engine.getAuthToken()) return;
    const minIntervalMs = syncStream.isConnected() ? 60_000 : 15_000;
    if (Date.now() - lastFallbackPollAt < minIntervalMs - 1000) return;
    lastFallbackPollAt = Date.now();
    syncIfSignedIn();
  }, 15_000);

  window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (event.source !== window || event.origin !== window.location.origin) {
      return;
    }
    const data = event.data;
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return;
    }
    const record = data as Record<string, unknown>;
    if (
      Object.keys(record).length !== 2 ||
      record['channel'] !== BRIDGE_CHANNEL ||
      record['type'] !== 'TESSERA_SYNC_HINT'
    ) {
      return;
    }
    syncIfSignedIn();
  });
}

/**
 * Hook to select and compute filtered bookmarks based on search and active filters
 */
const getBookmarkDomain = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
};

export const useFilteredBookmarks = (): Bookmark[] => {
  const bookmarks = useLibraryStore((s) => s.bookmarks);
  const activeSection = useLibraryStore((s) => s.activeSection);
  const viewFilter = useLibraryStore((s) => s.viewFilter);
  const activeFilters = useLibraryStore((s) => s.activeFilters);
  const sortBy = useLibraryStore((s) => s.sortBy);
  const collections = useLibraryStore((s) => s.collections);
  const selectedCollectionId = useLibraryStore((s) => s.selectedCollectionId);
  const selectedTag = useLibraryStore((s) => s.selectedTag);
  const searchQuery = useLibraryStore((s) => s.searchQuery);
  const isVaultUnlocked = useLibraryStore((s) => s.isVaultUnlocked);

  return useMemo(() => {
    const isViewingVault = activeSection === 'vault';
    if (isViewingVault && !isVaultUnlocked) {
      return [];
    }

    const isTrashView = viewFilter === 'trash';

    const target = bookmarks.filter((b) => {
      if (isTrashView) {
        if (!b.deletedAt) return false;
      } else if (b.deletedAt) {
        return false;
      }
      return isViewingVault ? b.isVault === true : !b.isVault;
    });

    const filtered = target.filter((b) => {
      if (isTrashView) {
        if (searchQuery.trim()) {
          // handled below by fuzzy ranking
        }
        return true;
      }
      if (viewFilter === 'archived' && !b.isArchived) return false;
      if (viewFilter === 'all' && b.isArchived) return false;

      if (activeFilters.pinned && !b.isPinned) return false;
      if (activeFilters.favorites && !b.isFavorite) return false;
      if (activeFilters.hasNotes && !b.notes?.trim()) return false;
      if (activeFilters.hasPreview && !b.previewImageUrl?.trim() && !b.embeddedImage) return false;
      if (activeFilters.missingPreview && (b.previewImageUrl?.trim() || b.embeddedImage)) return false;
      if (activeFilters.untagged && (b.tags?.length ?? 0) > 0) return false;
      if (activeFilters.uncategorized && Boolean(b.collectionId)) return false;
      if (activeFilters.onlyNotes || activeFilters.onlyImages || activeFilters.onlyPdfs) {
        const k = getEffectiveBookmarkKind(b);
        const matchesKind =
          (activeFilters.onlyNotes && k === 'note') ||
          (activeFilters.onlyImages && k === 'image') ||
          (activeFilters.onlyPdfs && k === 'pdf');
        if (!matchesKind) return false;
      }

      if (selectedCollectionId && b.collectionId !== selectedCollectionId) {
        return false;
      }
      if (selectedTag && !(b.tags || []).includes(selectedTag)) return false;

      return true;
    });

    filtered.sort((a, b) => {
      if (!isTrashView && viewFilter === 'all' && !activeFilters.pinned) {
        const pinA = a.isPinned ? 1 : 0;
        const pinB = b.isPinned ? 1 : 0;
        if (pinA !== pinB) return pinB - pinA;
      }

      switch (sortBy) {
        case 'oldest': {
          const aTime = new Date(isTrashView ? a.deletedAt || a.createdAt : a.createdAt || 0).getTime();
          const bTime = new Date(isTrashView ? b.deletedAt || b.createdAt : b.createdAt || 0).getTime();
          return aTime - bTime;
        }
        case 'updated': {
          const aTime = new Date(a.updatedAt || a.createdAt || 0).getTime();
          const bTime = new Date(b.updatedAt || b.createdAt || 0).getTime();
          return bTime - aTime;
        }
        case 'title_asc':
          return (a.title || '').localeCompare(b.title || '');
        case 'title_desc':
          return (b.title || '').localeCompare(a.title || '');
        case 'domain':
          return (
            getBookmarkDomain(a.url).localeCompare(getBookmarkDomain(b.url)) ||
            (a.title || '').localeCompare(b.title || '')
          );
        case 'newest':
        default: {
          const aTime = new Date(isTrashView ? a.deletedAt || a.createdAt : a.createdAt || 0).getTime();
          const bTime = new Date(isTrashView ? b.deletedAt || b.createdAt : b.createdAt || 0).getTime();
          return bTime - aTime;
        }
      }
    });

    if (!searchQuery.trim()) {
      return filtered;
    }

    return fuzzyRankItems(
      filtered,
      searchQuery,
      (b) =>
        `${b.title || ''} ${b.url || ''} ${b.description || ''} ${(b.tags || []).join(' ')} ${b.notes || ''} ${b.noteBody || ''}`,
      0.1,
    ).map((r) => r.item);
  }, [
    bookmarks,
    activeSection,
    viewFilter,
    activeFilters,
    sortBy,
    collections,
    selectedCollectionId,
    selectedTag,
    searchQuery,
    isVaultUnlocked,
  ]);
};

/**
 * Hook to select library counts
 */
export const useBookmarkCounts = () => {
  const bookmarks = useLibraryStore((s) => s.bookmarks);
  return useMemo(() => {
    return {
      allBookmarksCount: bookmarks.filter((b) => !b.deletedAt && !b.isArchived && !b.isVault).length,
      vaultBookmarksCount: bookmarks.filter((b) => !b.deletedAt && b.isVault).length,
      trashedBookmarksCount: bookmarks.filter((b) => Boolean(b.deletedAt) && !b.isVault).length,
    };
  }, [bookmarks]);
};
