import {
  DEFAULT_VAULT_CONFIG,
  LocalStoreEngine,
  createPasskeyVaultEnvelope,
  type AddHighlightInput,
  type UpdateHighlightInput,
  type VaultUnlockResult,
} from '@tessera/core';
import type {
  Bookmark,
  Collection,
  CreateBookmarkInput,
  LinkHealth,
  Tag,
  UpdateBookmarkInput,
  User,
  VaultConfig,
  VaultUnlockMode,
} from '@tessera/schemas';
import { create } from 'zustand';

import {
  createTimeoutFetch,
  type ExtensionRuntimeMessage,
} from './bridge-protocol.js';
import {
  DEFAULT_SERVER_URL,
  ExtensionStorageAdapter,
  getExtensionSettings,
  setExtensionSettings,
  type ChromeStorageAreaLike,
} from './storage-adapter.js';
import { validateHttpUrl, validateServerUrl } from './url-match.js';
import {
  clearVaultSessionKey,
  configureSessionStorageAccess,
  persistVaultSessionKey,
  readVaultSessionKey,
  type ChromeSessionStorageLike,
} from './vault-bridge.js';

const STORAGE_PREFIX = 'tessera_v1_';
const DEFAULT_DEVICE_NAME = 'Tessera Extension';

const VAULT_LOCKED_SAVE_ERROR = 'Unlock Private Vault before saving to Vault.';
const VAULT_LOCKED_DELETE_ERROR = 'Unlock Private Vault before deleting Vault items.';
const INVALID_BOOKMARK_URL_ERROR = 'Only http:// and https:// URLs are supported.';
const INVALID_SERVER_URL_ERROR = 'Invalid server URL. Only http:// and https:// URLs are supported.';
const NOT_INITIALIZED_ERROR = 'Extension store is not initialized.';

export interface InitExtensionStoreDeps {
  storageArea?: ChromeStorageAreaLike;
  sessionArea?: ChromeSessionStorageLike;
  fetchFn?: typeof fetch;
}

export interface LogoutOptions {
  force?: boolean;
  syncFirst?: boolean;
}

export interface LogoutResult {
  success: boolean;
  requiresConfirmation?: boolean;
  pendingCount?: number;
  hasLocalOnlyVault?: boolean;
  error?: string;
}

export interface BookmarkMutationResult {
  success: boolean;
  bookmark?: Bookmark;
  error?: string;
}

export interface DeleteMutationResult {
  success: boolean;
  error?: string;
}

export interface CollectionMutationResult {
  success: boolean;
  collection?: Collection;
  error?: string;
}

export interface SyncResult {
  success: boolean;
  pulledCount: number;
  pushedCount: number;
  error?: string;
}

export interface LinkHealthResult {
  success: boolean;
  bookmark?: Bookmark;
  linkHealth?: LinkHealth;
  error?: string;
}

export interface DuplicateMergeMutationResult extends BookmarkMutationResult {
  mergedIds?: string[];
}

export interface ExtensionStoreState {
  isInitialized: boolean;
  isAuthenticated: boolean;
  user: User | null;
  isLoading: boolean;
  isSyncing: boolean;
  syncError: string | null;
  lastSyncedAt: string | null;
  pendingDeltasCount: number;
  serverUrl: string;
  requires2FA: boolean;
  challengeToken: string | null;
  bookmarks: Bookmark[];
  collections: Collection[];
  tags: Tag[];
  vaultConfig: VaultConfig;
  isVaultUnlocked: boolean;
  error: string | null;

  setServerUrl: (url: string) => Promise<{ success: boolean; serverUrl?: string; error?: string }>;
  sendRegistrationOtp: (
    email: string,
  ) => Promise<{ success: boolean; message?: string; devOtp?: string; error?: string }>;
  register: (
    email: string,
    password: string,
    otpCode: string,
    deviceName?: string,
  ) => Promise<{ success: boolean; user?: User; error?: string }>;
  login: (
    email: string,
    password: string,
    deviceName?: string,
  ) => Promise<{
    success: boolean;
    requires2FA?: boolean;
    challengeToken?: string;
    user?: User;
    error?: string;
  }>;
  verify2FA: (code: string) => Promise<{ success: boolean; user?: User; error?: string }>;
  resetTwoFactorChallenge: () => void;
  checkSession: () => Promise<{ success: boolean; user?: User; error?: string }>;
  logout: (options?: LogoutOptions) => Promise<LogoutResult>;

  addBookmark: (input: CreateBookmarkInput) => Promise<BookmarkMutationResult>;
  updateBookmark: (
    id: string,
    input: UpdateBookmarkInput,
    options?: { skipSync?: boolean },
  ) => Promise<BookmarkMutationResult>;
  deleteBookmark: (id: string) => Promise<DeleteMutationResult>;
  toggleFavorite: (id: string) => Promise<BookmarkMutationResult>;
  togglePin: (id: string) => Promise<BookmarkMutationResult>;
  toggleArchive: (id: string) => Promise<BookmarkMutationResult>;

  addHighlight: (
    bookmarkId: string,
    input: AddHighlightInput,
  ) => Promise<BookmarkMutationResult>;
  updateHighlight: (
    bookmarkId: string,
    highlightId: string,
    input: UpdateHighlightInput,
  ) => Promise<BookmarkMutationResult>;
  removeHighlight: (
    bookmarkId: string,
    highlightId: string,
  ) => Promise<BookmarkMutationResult>;
  captureReader: (bookmarkId: string) => Promise<BookmarkMutationResult>;
  archiveBookmark: (bookmarkId: string) => Promise<BookmarkMutationResult>;
  saveFullArchiveHtml: (
    bookmarkId: string,
    rawHtml: string,
    options: {
      source: 'extension' | 'upload' | 'worker';
      finalUrl?: string;
      title?: string;
      truncatedAssets?: number;
    },
  ) => Promise<{ success: boolean; error?: string }>;
  loadFullArchiveHtml: (
    bookmarkId: string,
  ) => Promise<{ success: boolean; html?: string; error?: string }>;
  deleteFullArchive: (bookmarkId: string) => Promise<{ success: boolean }>;
  checkLinkHealth: (bookmarkId: string) => Promise<LinkHealthResult>;
  mergeDuplicateBookmarks: (
    primaryId: string,
    duplicateIds: string[],
  ) => Promise<DuplicateMergeMutationResult>;

  addCollection: (
    name: string,
    color?: string,
    parentId?: string | null,
    description?: string,
    icon?: string,
  ) => Promise<CollectionMutationResult>;
  updateCollection: (
    id: string,
    updates: Partial<
      Pick<Collection, 'name' | 'color' | 'description' | 'parentId' | 'sortOrder'>
    > & { icon?: string | null },
  ) => Promise<CollectionMutationResult>;
  deleteCollection: (id: string) => Promise<DeleteMutationResult>;

  performSync: (forceFullPush?: boolean) => Promise<SyncResult>;

  setupVault: (
    secret: string,
    wipeAfterAttempts?: number,
    autoLockMinutes?: number,
    options?: { unlockMode?: VaultUnlockMode },
  ) => Promise<{ success: boolean; error?: string }>;
  restoreVaultFromSync: (
    passphrase: string,
    localSecret: string,
    wipeAfterAttempts?: number,
    autoLockMinutes?: number,
    options?: { unlockMode?: VaultUnlockMode },
  ) => Promise<{ success: boolean; error?: string }>;
  unlockVault: (secret: string) => Promise<VaultUnlockResult>;
  lockVault: () => Promise<void>;
  wipeVaultData: () => Promise<void>;
  enablePasskeyUnlock: (params: {
    credentialId: string;
    prfOutput: Uint8Array;
    prfSalt?: string;
    rpId?: string;
    label?: string;
  }) => Promise<{ success: boolean; error?: string }>;
  disablePasskeyUnlock: () => Promise<void>;
  unlockVaultWithPasskey: (prfOutput: Uint8Array) => Promise<VaultUnlockResult>;
  exportRecoveryKit: (
    passphrase: string,
  ) => Promise<{ success: boolean; kit?: string; error?: string }>;
  restoreVaultFromRecoveryKit: (
    kit: string,
    passphrase: string,
    newSecret: string,
    wipeAfterAttempts?: number,
    autoLockMinutes?: number,
    options?: { unlockMode?: VaultUnlockMode },
  ) => Promise<{ success: boolean; error?: string }>;
  enableVaultSync: (
    passphrase: string,
    userSecret: string,
  ) => Promise<{ success: boolean; error?: string }>;
  disableVaultSync: () => Promise<void>;

  reloadFromExternalStorage: () => Promise<void>;
  clearError: () => void;
}

// Non-persisted module closure state; temp credentials never touch Zustand state or chrome.storage.
let adapter: ExtensionStorageAdapter | null = null;
let engine: LocalStoreEngine | null = null;
let unsubscribeEngine: (() => void) | null = null;
let activeStorageArea: ChromeStorageAreaLike | undefined;
let activeSessionArea: ChromeSessionStorageLike | undefined;
let activeFetchFn: typeof fetch = createTimeoutFetch(
  typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
    ? globalThis.fetch.bind(globalThis)
    : undefined,
);
let tempEmail: string | null = null;
let tempPassword: string | null = null;
let tempKdfSalt: string | null = null;
let tempKdfVersion: 1 | 2 | null = null;
let suppressAutoLockSideEffect = false;
let reloadInFlight: Promise<void> | null = null;
let mutationDepth = 0;
let pendingExternalReload = false;

const LAST_ACCOUNT_STORAGE_KEY = 'tessera_ext_last_account';

async function withLifecycleMutation<T>(fn: () => Promise<T>): Promise<T> {
  mutationDepth += 1;
  try {
    return await fn();
  } finally {
    mutationDepth -= 1;
    if (mutationDepth === 0 && pendingExternalReload) {
      pendingExternalReload = false;
      void useExtensionStore.getState().reloadFromExternalStorage();
    }
  }
}

async function getLastAuthenticatedEmail(
  storageArea?: ChromeStorageAreaLike,
): Promise<string | null> {
  const area = storageArea ?? (typeof chrome !== 'undefined' ? chrome.storage?.local : undefined);
  if (!area) return null;
  try {
    const res = await area.get(LAST_ACCOUNT_STORAGE_KEY);
    const val = res[LAST_ACCOUNT_STORAGE_KEY];
    return typeof val === 'string' && val.length > 0 ? val : null;
  } catch {
    return null;
  }
}

async function setLastAuthenticatedEmail(
  email: string,
  storageArea?: ChromeStorageAreaLike,
): Promise<void> {
  const area = storageArea ?? (typeof chrome !== 'undefined' ? chrome.storage?.local : undefined);
  if (!area) return;
  try {
    await area.set({ [LAST_ACCOUNT_STORAGE_KEY]: email.toLowerCase() });
  } catch {
    // Ignore storage write failures
  }
}

async function clearLastAuthenticatedEmail(
  storageArea?: ChromeStorageAreaLike,
): Promise<void> {
  const area = storageArea ?? (typeof chrome !== 'undefined' ? chrome.storage?.local : undefined);
  if (!area) return;
  try {
    await area.remove(LAST_ACCOUNT_STORAGE_KEY);
  } catch {
    // Ignore storage remove failures
  }
}

async function resetEngineForAccountSwitch(serverUrl: string): Promise<void> {
  if (!adapter) return;
  await clearVaultSessionKey(activeSessionArea);
  await adapter.clearPrefix();
  await adapter.flush();
  const cleanEngine = buildEngine(adapter, serverUrl);
  await adapter.flush();
  attachEngine(cleanEngine);
}

function wipeTempCredentials(): void {
  tempEmail = null;
  tempPassword = null;
  tempKdfSalt = null;
  tempKdfVersion = null;
}

function resolveTimeoutFetch(fetchFn?: typeof fetch): typeof fetch {
  if (fetchFn) {
    return createTimeoutFetch(fetchFn);
  }
  const boundGlobalFetch =
    typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
      ? globalThis.fetch.bind(globalThis)
      : undefined;
  return createTimeoutFetch(boundGlobalFetch);
}

function emitRuntimeMessage(message: ExtensionRuntimeMessage): void {
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function') {
      const maybePromise = chrome.runtime.sendMessage(message) as unknown;
      if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
        void (maybePromise as Promise<unknown>).catch(() => {
          // Ignore when no background listener is active
        });
      }
    }
  } catch {
    // Ignore runtime messaging failures in isolated or closing views
  }
}

function getEngineSnapshot(targetEngine: LocalStoreEngine) {
  const user = targetEngine.getAuthUser();
  const isAuthenticated = Boolean(targetEngine.getAuthToken() && user);
  return {
    isAuthenticated,
    user,
    isSyncing: targetEngine.getIsSyncing(),
    pendingDeltasCount: targetEngine.getPendingDeltasCount(),
    bookmarks: targetEngine.getBookmarks(),
    collections: targetEngine.getCollections(),
    tags: targetEngine.getTags(),
    vaultConfig: targetEngine.getVaultConfig(),
    isVaultUnlocked: targetEngine.isVaultUnlocked(),
  };
}

function buildEngine(storageAdapter: ExtensionStorageAdapter, serverUrl: string): LocalStoreEngine {
  let nextEngine!: LocalStoreEngine;
  nextEngine = new LocalStoreEngine({
    storage: storageAdapter,
    prefix: STORAGE_PREFIX,
    syncServerUrl: serverUrl,
    perRecordBookmarks: true,
    fetchFn: activeFetchFn,
    onSnapshotReset: async ({ snapshotKey, snapshotSeq }) => {
      if (!snapshotKey || snapshotSeq === undefined) {
        throw new Error('Server requested a snapshot reset without a snapshot reference.');
      }
      const result = await nextEngine.restoreEncryptedSnapshot(snapshotKey, snapshotSeq);
      if (!result.success) {
        throw new Error(result.error || 'Failed to restore encrypted snapshot.');
      }
    },
  });
  return nextEngine;
}

function attachEngine(nextEngine: LocalStoreEngine): void {
  if (unsubscribeEngine) {
    unsubscribeEngine();
    unsubscribeEngine = null;
  }
  if (engine && engine !== nextEngine) {
    engine.destroy();
  }
  engine = nextEngine;

  let prevVaultUnlocked = nextEngine.isVaultUnlocked();
  unsubscribeEngine = nextEngine.subscribe(() => {
    const nowVaultUnlocked = nextEngine.isVaultUnlocked();
    if (prevVaultUnlocked && !nowVaultUnlocked && !suppressAutoLockSideEffect) {
      void clearVaultSessionKey(activeSessionArea);
      emitRuntimeMessage({ type: 'TESSERA_VAULT_LOCKED' });
    }
    prevVaultUnlocked = nowVaultUnlocked;
    useExtensionStore.setState(getEngineSnapshot(nextEngine));
  });
}

function sanitizeOptionalHttpUrl(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }
  return validateHttpUrl(trimmed) ?? '';
}

async function persistActiveVaultSession(targetEngine: LocalStoreEngine): Promise<void> {
  if (!targetEngine.isVaultUnlocked()) {
    return;
  }
  const vaultKey = targetEngine.vaultSession.getVaultMasterKey();
  if (vaultKey && vaultKey.byteLength === 32) {
    await persistVaultSessionKey(vaultKey, activeSessionArea);
  }
}

async function flushAndSyncState(targetEngine: LocalStoreEngine): Promise<void> {
  if (adapter) {
    await adapter.flush();
  }
  useExtensionStore.setState(getEngineSnapshot(targetEngine));
}

async function finalizeVaultUnlock(
  targetEngine: LocalStoreEngine,
  res: { success: boolean; error?: string },
): Promise<{ success: boolean; error?: string }> {
  if (res.success) {
    await persistActiveVaultSession(targetEngine);
    await flushAndSyncState(targetEngine);
    emitRuntimeMessage({ type: 'TESSERA_VAULT_UNLOCKED' });
  } else {
    await flushAndSyncState(targetEngine);
  }
  return res;
}

async function finalizeBookmarkMutation<T extends { success: boolean; bookmark?: Bookmark }>(
  targetEngine: LocalStoreEngine,
  result: T,
): Promise<T> {
  // Some operations (for example, an archive capture that records link rot)
  // return a failed UI result while still committing a bookmark mutation.
  if (result.success || result.bookmark) {
    await flushAndSyncState(targetEngine);
    if (targetEngine.getAuthToken()) {
      await useExtensionStore.getState().performSync(false);
    }
    emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
  } else {
    await flushAndSyncState(targetEngine);
  }
  return result;
}

async function toggleBookmarkFlag(
  id: string,
  flag: 'isFavorite' | 'isPinned' | 'isArchived',
  updateBookmark: (id: string, input: UpdateBookmarkInput) => Promise<BookmarkMutationResult>,
): Promise<BookmarkMutationResult> {
  if (!engine) {
    return { success: false, error: NOT_INITIALIZED_ERROR };
  }
  const existing = engine.getBookmark(id);
  if (!existing) {
    return { success: false, error: 'Bookmark not found.' };
  }
  return updateBookmark(id, { [flag]: !existing[flag] });
}

export function getExtensionAuthToken(): string | null {
  return engine?.getAuthToken() ?? null;
}

export function getExtensionSyncCursor(): number {
  return engine?.getSyncCursor() ?? 0;
}

export async function initExtensionStore(deps?: InitExtensionStoreDeps): Promise<void> {
  activeStorageArea = deps?.storageArea;
  activeSessionArea = deps?.sessionArea;
  activeFetchFn = resolveTimeoutFetch(deps?.fetchFn);
  wipeTempCredentials();

  await configureSessionStorageAccess(activeSessionArea);

  const settings = await getExtensionSettings(activeStorageArea);
  const nextAdapter = await ExtensionStorageAdapter.create(STORAGE_PREFIX, activeStorageArea);
  adapter = nextAdapter;

  const nextEngine = buildEngine(nextAdapter, settings.serverUrl);
  await nextAdapter.flush();
  const sessionKey = await readVaultSessionKey(activeSessionArea);
  if (sessionKey && nextEngine.getVaultConfig().isConfigured) {
    nextEngine.restoreVaultSessionKey(sessionKey);
  }

  attachEngine(nextEngine);

  useExtensionStore.setState({
    isInitialized: true,
    serverUrl: settings.serverUrl,
    isLoading: false,
    syncError: null,
    lastSyncedAt: null,
    requires2FA: false,
    challengeToken: null,
    error: null,
    ...getEngineSnapshot(nextEngine),
  });
}

export const useExtensionStore = create<ExtensionStoreState>()((set, get) => ({
  isInitialized: false,
  isAuthenticated: false,
  user: null,
  isLoading: false,
  isSyncing: false,
  syncError: null,
  lastSyncedAt: null,
  pendingDeltasCount: 0,
  serverUrl: DEFAULT_SERVER_URL,
  requires2FA: false,
  challengeToken: null,
  bookmarks: [],
  collections: [],
  tags: [],
  vaultConfig: { ...DEFAULT_VAULT_CONFIG },
  isVaultUnlocked: false,
  error: null,

  setServerUrl: async (url: string) => {
    const normalized = validateServerUrl(url);
    if (!normalized) {
      set({ error: INVALID_SERVER_URL_ERROR });
      return { success: false, error: INVALID_SERVER_URL_ERROR };
    }

    try {
      await setExtensionSettings({ serverUrl: normalized }, activeStorageArea);
      engine?.setSyncServerUrl(normalized);
      set({ serverUrl: normalized, error: null });
      return { success: true, serverUrl: normalized };
    } catch (err) {
      const message = err instanceof Error ? err.message : INVALID_SERVER_URL_ERROR;
      set({ error: message });
      return { success: false, error: message };
    }
  },

  sendRegistrationOtp: async (email: string) => {
    if (!engine) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    set({ isLoading: true, error: null });
    try {
      const result = await engine.sendRegistrationOtp(email);
      set({
        isLoading: false,
        error: result.success ? null : (result.error ?? 'Failed to send verification code.'),
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to send verification code.';
      set({ isLoading: false, error: message });
      return { success: false, error: message };
    }
  },

  register: async (email: string, password: string, otpCode: string, deviceName?: string) => {
    return withLifecycleMutation(async () => {
      if (!engine || !adapter) {
        return { success: false, error: NOT_INITIALIZED_ERROR };
      }
      wipeTempCredentials();
      set({ isLoading: true, error: null });

      try {
        const lastEmail = await getLastAuthenticatedEmail(activeStorageArea);
        if (lastEmail && lastEmail !== email.trim().toLowerCase()) {
          await resetEngineForAccountSwitch(get().serverUrl);
        }

        const result = await engine.registerAccount(
          email,
          password,
          otpCode,
          deviceName ?? DEFAULT_DEVICE_NAME,
        );
        if (!result.success || !result.user) {
          const message = result.error ?? 'Registration failed.';
          set({ isLoading: false, error: message });
          return { success: false, error: message };
        }

        await setLastAuthenticatedEmail(result.user.email, activeStorageArea);
        await flushAndSyncState(engine);
        set({
          isLoading: false,
          error: null,
          requires2FA: false,
          challengeToken: null,
          lastSyncedAt: new Date().toISOString(),
        });
        return { success: true, user: result.user };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Registration failed.';
        set({ isLoading: false, error: message });
        return { success: false, error: message };
      }
    });
  },

  login: async (email: string, password: string, deviceName?: string) => {
    return withLifecycleMutation(async () => {
      if (!engine || !adapter) {
        return { success: false, error: NOT_INITIALIZED_ERROR };
      }
      wipeTempCredentials();
      set({ isLoading: true, error: null });

      try {
        const lastEmail = await getLastAuthenticatedEmail(activeStorageArea);
        if (lastEmail && lastEmail !== email.trim().toLowerCase()) {
          await resetEngineForAccountSwitch(get().serverUrl);
        }

        const result = await engine.loginAccount(
          email,
          password,
          deviceName ?? DEFAULT_DEVICE_NAME,
        );

        if (!result.success) {
          const message = result.error ?? 'Invalid email or password.';
          set({ isLoading: false, error: message });
          return { success: false, error: message };
        }

        if (result.requires2FA && result.challengeToken) {
          // Keep credentials strictly in non-persisted closure memory for the active 2FA step only.
          tempEmail = email;
          tempPassword = password;
          tempKdfSalt = result.kdfSalt ?? null;
          tempKdfVersion = result.kdfVersion ?? null;
          set({
            isLoading: false,
            requires2FA: true,
            challengeToken: result.challengeToken,
            error: null,
          });
          return {
            success: true,
            requires2FA: true,
            challengeToken: result.challengeToken,
          };
        }

        if (result.user) {
          await setLastAuthenticatedEmail(result.user.email, activeStorageArea);
          await flushAndSyncState(engine);
          set({
            isLoading: false,
            error: null,
            requires2FA: false,
            challengeToken: null,
            lastSyncedAt: new Date().toISOString(),
          });
          return { success: true, user: result.user };
        }

        set({ isLoading: false, error: 'Unexpected login response.' });
        return { success: false, error: 'Unexpected login response.' };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Login failed.';
        set({ isLoading: false, error: message });
        return { success: false, error: message };
      }
    });
  },

  verify2FA: async (code: string) => {
    return withLifecycleMutation(async () => {
      if (!engine || !adapter) {
        wipeTempCredentials();
        return { success: false, error: NOT_INITIALIZED_ERROR };
      }

      const { challengeToken } = get();
      if (!challengeToken || !tempEmail || !tempPassword) {
        wipeTempCredentials();
        const message = '2FA session expired. Please enter your credentials again.';
        set({ requires2FA: false, challengeToken: null, error: message });
        return { success: false, error: message };
      }

      set({ isLoading: true, error: null });
      try {
        const lastEmail = await getLastAuthenticatedEmail(activeStorageArea);
        if (lastEmail && lastEmail !== tempEmail.trim().toLowerCase()) {
          await resetEngineForAccountSwitch(get().serverUrl);
        }

        const result = await engine.verify2FALogin(
          challengeToken,
          code,
          tempEmail,
          tempPassword,
          undefined,
          tempKdfSalt && tempKdfVersion
            ? { kdfSalt: tempKdfSalt, kdfVersion: tempKdfVersion }
            : undefined,
        );
        if (!result.success || !result.user) {
          const message = result.error ?? 'Invalid authentication code.';
          set({ isLoading: false, error: message });
          return { success: false, error: message };
        }

        wipeTempCredentials();
        await setLastAuthenticatedEmail(result.user.email, activeStorageArea);
        await flushAndSyncState(engine);
        set({
          isLoading: false,
          error: null,
          requires2FA: false,
          challengeToken: null,
          lastSyncedAt: new Date().toISOString(),
        });
        return { success: true, user: result.user };
      } catch (err) {
        const message = err instanceof Error ? err.message : '2FA verification failed.';
        set({ isLoading: false, error: message });
        return { success: false, error: message };
      }
    });
  },

  resetTwoFactorChallenge: () => {
    wipeTempCredentials();
    set({
      requires2FA: false,
      challengeToken: null,
      error: null,
    });
  },

  checkSession: async () => {
    return withLifecycleMutation(async () => {
      if (!engine || !adapter) {
        return { success: false, error: NOT_INITIALIZED_ERROR };
      }
      if (!engine.getAuthToken()) {
        set({ isAuthenticated: false, user: null });
        return { success: false, error: 'No active session' };
      }

      const result = await engine.checkAuthSession({
        onTokensRotated: () => adapter?.flush(),
      });
      if (!result.success && !engine.getAuthToken()) {
        const vaultConfig = engine.getVaultConfig();
        const hasLocalOnlyVault = Boolean(vaultConfig.isConfigured && !vaultConfig.isSyncEnabled);
        if (engine.getPendingDeltasCount() === 0 && !hasLocalOnlyVault) {
          await resetEngineForAccountSwitch(get().serverUrl);
          emitRuntimeMessage({ type: 'TESSERA_VAULT_LOCKED' });
        }
      } else if (result.success && result.user?.email) {
        await setLastAuthenticatedEmail(result.user.email, activeStorageArea);
      }

      await flushAndSyncState(engine);
      return result;
    });
  },

  logout: async (options?: LogoutOptions): Promise<LogoutResult> => {
    return withLifecycleMutation(async () => {
      if (!engine || !adapter) {
        wipeTempCredentials();
        return { success: false, error: NOT_INITIALIZED_ERROR };
      }

      const force = options?.force === true;
      const syncFirst = options?.syncFirst === true;
      const pendingCount = engine.getPendingDeltasCount();
      const vaultConfig = engine.getVaultConfig();
      const hasLocalOnlyVault = Boolean(vaultConfig.isConfigured && !vaultConfig.isSyncEnabled);

      if (syncFirst) {
        const syncResult = await get().performSync(false);
        if (!syncResult.success && !force) {
          return {
            success: false,
            requiresConfirmation: true,
            pendingCount: engine.getPendingDeltasCount(),
            hasLocalOnlyVault,
            error: syncResult.error ?? 'Failed to sync pending changes before sign out.',
          };
        }
      } else if (!force && (pendingCount > 0 || hasLocalOnlyVault)) {
        return {
          success: false,
          requiresConfirmation: true,
          pendingCount,
          hasLocalOnlyVault,
        };
      }

      const currentServerUrl = get().serverUrl;

      wipeTempCredentials();
      set({ isLoading: true, error: null });

      try {
        suppressAutoLockSideEffect = true;
        try {
          await engine.logoutAccount();
        } finally {
          suppressAutoLockSideEffect = false;
        }

        await clearVaultSessionKey(activeSessionArea);
        await clearLastAuthenticatedEmail(activeStorageArea);
        emitRuntimeMessage({ type: 'TESSERA_VAULT_LOCKED' });

        await adapter.clearPrefix();
        await adapter.flush();

        const cleanEngine = buildEngine(adapter, currentServerUrl);
        await adapter.flush();
        attachEngine(cleanEngine);

        set({
          syncError: null,
          lastSyncedAt: null,
          requires2FA: false,
          challengeToken: null,
          error: null,
          ...getEngineSnapshot(cleanEngine),
        });

        return { success: true };
      } finally {
        set({ isLoading: false });
      }
    });
  },

  addBookmark: async (input: CreateBookmarkInput): Promise<BookmarkMutationResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }

    if (Boolean(input.isVault) && !engine.isVaultUnlocked()) {
      return { success: false, error: VAULT_LOCKED_SAVE_ERROR };
    }

    const safeUrl = validateHttpUrl(input.url ?? '');
    if (!safeUrl) {
      return { success: false, error: INVALID_BOOKMARK_URL_ERROR };
    }

    const sanitizedFavicon = sanitizeOptionalHttpUrl(input.faviconUrl);
    const sanitizedPreview = sanitizeOptionalHttpUrl(input.previewImageUrl);

    const created = engine.addBookmark({
      ...input,
      url: safeUrl,
      ...(sanitizedFavicon !== undefined ? { faviconUrl: sanitizedFavicon } : {}),
      ...(sanitizedPreview !== undefined ? { previewImageUrl: sanitizedPreview } : {}),
    });

    await flushAndSyncState(engine);
    if (engine.getAuthToken()) {
      await get().performSync(false);
    }
    emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });

    return { success: true, bookmark: created };
  },

  updateBookmark: async (
    id: string,
    input: UpdateBookmarkInput,
    options?: { skipSync?: boolean },
  ): Promise<BookmarkMutationResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }

    const existing = engine.getBookmark(id);
    if (!existing) {
      return { success: false, error: 'Bookmark not found.' };
    }

    if ((Boolean(input.isVault) || existing.isVault) && !engine.isVaultUnlocked()) {
      return { success: false, error: VAULT_LOCKED_SAVE_ERROR };
    }

    let safeUrl: string | undefined;
    if (input.url !== undefined) {
      const validated = validateHttpUrl(input.url);
      if (!validated) {
        return { success: false, error: INVALID_BOOKMARK_URL_ERROR };
      }
      safeUrl = validated;
    }

    const sanitizedFavicon = sanitizeOptionalHttpUrl(input.faviconUrl);
    const sanitizedPreview = sanitizeOptionalHttpUrl(input.previewImageUrl);

    const updated = engine.updateBookmark(id, {
      ...input,
      ...(safeUrl !== undefined ? { url: safeUrl } : {}),
      ...(sanitizedFavicon !== undefined ? { faviconUrl: sanitizedFavicon } : {}),
      ...(sanitizedPreview !== undefined ? { previewImageUrl: sanitizedPreview } : {}),
    });

    if (!updated) {
      return { success: false, error: 'Bookmark not found.' };
    }

    await flushAndSyncState(engine);
    if (!options?.skipSync && engine.getAuthToken()) {
      await get().performSync(false);
    }
    if (!options?.skipSync) {
      emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
    }

    return { success: true, bookmark: updated };
  },

  deleteBookmark: async (id: string): Promise<DeleteMutationResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }

    const existing = engine.getBookmark(id);
    if (!existing) {
      return { success: false, error: 'Bookmark not found.' };
    }

    if (existing.isVault && !engine.isVaultUnlocked()) {
      return { success: false, error: VAULT_LOCKED_DELETE_ERROR };
    }

    const deleted = engine.deleteBookmark(id);
    if (!deleted) {
      return { success: false, error: 'Bookmark not found.' };
    }

    await flushAndSyncState(engine);
    if (engine.getAuthToken()) {
      await get().performSync(false);
    }
    emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });

    return { success: true };
  },

  toggleFavorite: (id: string) => toggleBookmarkFlag(id, 'isFavorite', get().updateBookmark),

  togglePin: (id: string) => toggleBookmarkFlag(id, 'isPinned', get().updateBookmark),

  toggleArchive: (id: string) => toggleBookmarkFlag(id, 'isArchived', get().updateBookmark),

  addHighlight: async (
    bookmarkId: string,
    input: AddHighlightInput,
  ): Promise<BookmarkMutationResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    return finalizeBookmarkMutation(engine, engine.addHighlight(bookmarkId, input));
  },

  updateHighlight: async (
    bookmarkId: string,
    highlightId: string,
    input: UpdateHighlightInput,
  ): Promise<BookmarkMutationResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    return finalizeBookmarkMutation(
      engine,
      engine.updateHighlight(bookmarkId, highlightId, input),
    );
  },

  removeHighlight: async (
    bookmarkId: string,
    highlightId: string,
  ): Promise<BookmarkMutationResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    return finalizeBookmarkMutation(engine, engine.removeHighlight(bookmarkId, highlightId));
  },

  captureReader: async (bookmarkId: string): Promise<BookmarkMutationResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    const res = await engine.captureBookmarkReader(bookmarkId, { fetchFn: activeFetchFn });
    return finalizeBookmarkMutation(engine, res);
  },

  archiveBookmark: async (bookmarkId: string): Promise<BookmarkMutationResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    const res = await engine.archiveBookmark(bookmarkId, { fetchFn: activeFetchFn });
    return finalizeBookmarkMutation(engine, res);
  },

  saveFullArchiveHtml: async (bookmarkId, rawHtml, options) => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    const res = await engine.saveFullArchiveHtml(bookmarkId, rawHtml, options);
    if (res.success) {
      await flushAndSyncState(engine);
      emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
    }
    return { success: res.success, error: res.error };
  },

  loadFullArchiveHtml: async (bookmarkId) => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    const res = await engine.loadFullArchiveHtml(bookmarkId);
    return { success: res.success, html: res.html, error: res.error };
  },

  deleteFullArchive: async (bookmarkId) => {
    if (!engine || !adapter) {
      return { success: false };
    }
    const res = await engine.deleteFullArchive(bookmarkId);
    if (res.success) {
      await flushAndSyncState(engine);
      emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
    }
    return res;
  },

  checkLinkHealth: async (bookmarkId: string): Promise<LinkHealthResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    const res = await engine.checkBookmarkLink(bookmarkId, { fetchFn: activeFetchFn });
    return finalizeBookmarkMutation(engine, res);
  },

  mergeDuplicateBookmarks: async (
    primaryId: string,
    duplicateIds: string[],
  ): Promise<DuplicateMergeMutationResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    const res = engine.mergeDuplicateBookmarks(primaryId, duplicateIds);
    return finalizeBookmarkMutation(engine, res);
  },

  addCollection: async (
    name: string,
    color?: string,
    parentId: string | null = null,
    description?: string,
    icon?: string,
  ): Promise<CollectionMutationResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    const trimmed = name.trim();
    if (!trimmed) {
      return { success: false, error: 'Collection name is required.' };
    }

    const collection = engine.addCollection(trimmed, color, parentId, description, icon);
    await flushAndSyncState(engine);
    if (engine.getAuthToken()) {
      await get().performSync(false);
    }
    emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });

    return { success: true, collection };
  },

  updateCollection: async (
    id: string,
    updates: Partial<
      Pick<Collection, 'name' | 'color' | 'description' | 'parentId' | 'sortOrder'>
    > & { icon?: string | null },
  ): Promise<CollectionMutationResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }

    const collection = engine.updateCollection(id, updates);
    if (!collection) {
      return { success: false, error: 'Collection update rejected or not found.' };
    }

    await flushAndSyncState(engine);
    if (engine.getAuthToken()) {
      await get().performSync(false);
    }
    emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });

    return { success: true, collection };
  },

  deleteCollection: async (id: string): Promise<DeleteMutationResult> => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }

    const deleted = engine.deleteCollection(id);
    if (!deleted) {
      return { success: false, error: 'Collection not found.' };
    }

    await flushAndSyncState(engine);
    if (engine.getAuthToken()) {
      await get().performSync(false);
    }
    emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });

    return { success: true };
  },

  performSync: async (forceFullPush = false): Promise<SyncResult> => {
    return withLifecycleMutation(async () => {
      if (!engine || !adapter) {
        return { success: false, pulledCount: 0, pushedCount: 0, error: NOT_INITIALIZED_ERROR };
      }
      if (!engine.getAuthToken()) {
        return { success: false, pulledCount: 0, pushedCount: 0, error: 'Not authenticated.' };
      }
      if (engine.getIsSyncing()) {
        return { success: false, pulledCount: 0, pushedCount: 0, error: 'Sync already in progress.' };
      }

      const hadPending = engine.getPendingDeltasCount() > 0;
      set({ isSyncing: true, syncError: null });

      try {
        let res = await engine.sync(forceFullPush);
        if (!res.success && res.statusCode === 401) {
          const refreshed = await engine.checkAuthSession({
            onTokensRotated: () => adapter?.flush(),
          });
          if (refreshed.success && engine.getAuthToken()) {
            res = await engine.sync(forceFullPush);
          }
        }
        await flushAndSyncState(engine);

        if (!res.success) {
          const error = res.error ?? 'Sync failed.';
          set({ syncError: error });
          return { ...res, error };
        }

        if (hadPending && engine.getPendingDeltasCount() > 0) {
          const error = 'Failed to push pending changes to server.';
          set({ syncError: error });
          return {
            success: false,
            pulledCount: res.pulledCount,
            pushedCount: res.pushedCount,
            error,
          };
        }

        set({
          syncError: null,
          lastSyncedAt: new Date().toISOString(),
        });
        return res;
      } finally {
        set({ isSyncing: false });
      }
    });
  },

  setupVault: async (
    secret: string,
    wipeAfterAttempts = 5,
    autoLockMinutes = 5,
    options?: { unlockMode?: VaultUnlockMode },
  ) => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    return finalizeVaultUnlock(
      engine,
      engine.setupVault(secret, wipeAfterAttempts, autoLockMinutes, options),
    ).then((res) => {
      if (res.success) emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
      return res;
    });
  },

  restoreVaultFromSync: async (
    passphrase: string,
    localSecret: string,
    wipeAfterAttempts = 5,
    autoLockMinutes = 5,
    options?: { unlockMode?: VaultUnlockMode },
  ) => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    return finalizeVaultUnlock(
      engine,
      engine.restoreVaultFromSync(passphrase, localSecret, wipeAfterAttempts, autoLockMinutes, options),
    );
  },

  unlockVault: async (pin: string): Promise<VaultUnlockResult> => {
    if (!engine || !adapter) {
      return {
        success: false,
        error: NOT_INITIALIZED_ERROR,
        remainingAttempts: 0,
        wiped: false,
      };
    }

    const res =
      typeof globalThis !== 'undefined' && globalThis.crypto?.subtle
        ? await engine.unlockVaultAsync(pin)
        : engine.unlockVault(pin);

    if (res.success) {
      await persistActiveVaultSession(engine);
      await flushAndSyncState(engine);
      emitRuntimeMessage({ type: 'TESSERA_VAULT_UNLOCKED' });
    } else {
      if (res.wiped) {
        await clearVaultSessionKey(activeSessionArea);
        emitRuntimeMessage({ type: 'TESSERA_VAULT_LOCKED' });
        emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
      }
      await flushAndSyncState(engine);
    }

    return res;
  },

  lockVault: async (): Promise<void> => {
    if (!engine || !adapter) {
      return;
    }

    suppressAutoLockSideEffect = true;
    try {
      engine.lockVault();
    } finally {
      suppressAutoLockSideEffect = false;
    }

    await clearVaultSessionKey(activeSessionArea);
    await flushAndSyncState(engine);
    emitRuntimeMessage({ type: 'TESSERA_VAULT_LOCKED' });
  },

  wipeVaultData: async (): Promise<void> => {
    if (!engine || !adapter) {
      return;
    }

    suppressAutoLockSideEffect = true;
    try {
      engine.wipeVault();
    } finally {
      suppressAutoLockSideEffect = false;
    }

    await clearVaultSessionKey(activeSessionArea);
    await flushAndSyncState(engine);
    emitRuntimeMessage({ type: 'TESSERA_VAULT_LOCKED' });
    emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
  },

  enablePasskeyUnlock: async (params) => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    if (!engine.isVaultUnlocked()) {
      return {
        success: false,
        error: 'Unlock Private Vault before enabling passkey unlock.',
      };
    }
    const vaultKey = engine.vaultSession.getVaultMasterKey();
    if (!vaultKey) {
      return { success: false, error: 'Vault key is not available.' };
    }
    const envelope = createPasskeyVaultEnvelope({
      vaultMasterKey: vaultKey,
      prfOutput: params.prfOutput,
      credentialId: params.credentialId,
      prfSalt: params.prfSalt,
      rpId: params.rpId,
      label: params.label,
    });
    if (!envelope.success) {
      return { success: false, error: envelope.error };
    }
    const res = engine.enablePasskeyUnlock(envelope.config);
    if (res.success) {
      await flushAndSyncState(engine);
      emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
    }
    return res;
  },

  disablePasskeyUnlock: async (): Promise<void> => {
    if (!engine || !adapter) {
      return;
    }
    engine.disablePasskeyUnlock();
    await flushAndSyncState(engine);
    emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
  },

  unlockVaultWithPasskey: async (prfOutput: Uint8Array): Promise<VaultUnlockResult> => {
    if (!engine || !adapter) {
      return {
        success: false,
        error: NOT_INITIALIZED_ERROR,
        remainingAttempts: 0,
        wiped: false,
      };
    }
    const res = engine.unlockVaultWithPasskey(prfOutput);
    if (res.success) {
      await persistActiveVaultSession(engine);
      await flushAndSyncState(engine);
      emitRuntimeMessage({ type: 'TESSERA_VAULT_UNLOCKED' });
    } else {
      await flushAndSyncState(engine);
    }
    return res;
  },

  exportRecoveryKit: async (passphrase: string) => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    return engine.exportRecoveryKit(passphrase);
  },

  restoreVaultFromRecoveryKit: async (
    kit: string,
    passphrase: string,
    newSecret: string,
    wipeAfterAttempts?: number,
    autoLockMinutes?: number,
    options?: { unlockMode?: VaultUnlockMode },
  ) => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }
    const res = engine.restoreVaultFromRecoveryKit(
      kit,
      passphrase,
      newSecret,
      wipeAfterAttempts,
      autoLockMinutes,
      options,
    );
    const finalized = await finalizeVaultUnlock(engine, res);
    if (finalized.success) {
      emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
    }
    return finalized;
  },

  enableVaultSync: async (passphrase: string, userPin: string) => {
    if (!engine || !adapter) {
      return { success: false, error: NOT_INITIALIZED_ERROR };
    }

    const res = engine.enableVaultSync(passphrase, userPin);
    if (res.success) {
      await persistActiveVaultSession(engine);
      await flushAndSyncState(engine);
      emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
    }
    return res;
  },

  disableVaultSync: async (): Promise<void> => {
    if (!engine || !adapter) {
      return;
    }

    engine.disableVaultSync();
    await flushAndSyncState(engine);
    emitRuntimeMessage({ type: 'TESSERA_MUTATION_PUSHED' });
  },

  reloadFromExternalStorage: async (): Promise<void> => {
    if (!adapter) {
      return;
    }

    if (mutationDepth > 0) {
      pendingExternalReload = true;
      return;
    }

    if (reloadInFlight) {
      await reloadInFlight;
      return;
    }

    const currentAdapter = adapter;
    const runReload = async (): Promise<void> => {
      const settings = await getExtensionSettings(activeStorageArea);
      await currentAdapter.reloadFromStorage();

      const nextEngine = buildEngine(currentAdapter, settings.serverUrl);
      await currentAdapter.flush();
      const sessionKey = await readVaultSessionKey(activeSessionArea);
      if (sessionKey && nextEngine.getVaultConfig().isConfigured) {
        nextEngine.restoreVaultSessionKey(sessionKey);
      }

      attachEngine(nextEngine);
      const snapshot = getEngineSnapshot(nextEngine);
      if (snapshot.isAuthenticated) {
        wipeTempCredentials();
      }

      set({
        serverUrl: settings.serverUrl,
        ...snapshot,
        ...(snapshot.isAuthenticated ? { requires2FA: false, challengeToken: null } : {}),
      });
    };

    reloadInFlight = runReload().finally(() => {
      reloadInFlight = null;
    });
    await reloadInFlight;
  },

  clearError: () => set({ error: null }),
}));
